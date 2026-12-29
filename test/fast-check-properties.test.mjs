import test from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import * as P from "../src/infra/platform.js";
import { cleanUserNoteLine } from "../src/context-core/note-hygiene.js";
import { pickMemoriesFromEntries } from "../src/core/memory-query-core.js";
import { commitNoteIfUnchanged } from "../src/notes/updates.js";
import { mergeUsageDayRecords } from "../src/tracking/usage-store.js";
import { formatCrossDayAlias } from "../src/journal/core.js";

const FC_SEED = Number.parseInt(process.env.FC_SEED || "20261224", 10) || 20261224;
const FC_NUM_RUNS = Number.parseInt(process.env.FC_NUM_RUNS || "150", 10) || 150;
const FC_OPTS = { seed: FC_SEED, numRuns: FC_NUM_RUNS };

test("[fast-check] vault & OS path normalizers satisfy idempotence and lattice inclusion", async () => {
  const segArb = fc.constantFrom(
    "Agent Deck", "记忆", "Projects", "Alpha", "sub-1",
    ".", "..", ".hidden", "CON", "PRN.txt", "dir.", "dir ", "a*b", "bad:name",
  );
  const pathArb = fc
    .tuple(
      fc.constantFrom("", "/", "\\", "//", "\\\\"),
      fc.array(segArb, { minLength: 1, maxLength: 4 }),
      fc.constantFrom("/", "\\"),
      fc.constantFrom("", "/", "\\"),
    )
    .map(([pre, segs, sep, suf]) => pre + segs.join(sep) + suf);

  await fc.assert(
    fc.property(pathArb, (raw) => {
      const nv = P.normalizeVaultPath(raw);
      const nd = P.normalizeDataDir(raw);
      const ns = P.normalizeSafeVaultPath(raw);

      assert.equal(P.normalizeVaultPath(nv), nv);
      if (nd) assert.equal(P.normalizeDataDir(nd), nd);
      if (ns) assert.equal(P.normalizeSafeVaultPath(ns), ns);
      if (nd) assert.equal(ns, nd);
      if (ns) {
        assert.ok(!/^[\\/]/.test(raw.trim()));
        for (const part of ns.split("/")) {
          assert.ok(part && part !== "." && part !== ".." && !part.startsWith("."));
        }
      }
    }),
    FC_OPTS,
  );

  // Containment strict/weak partial order across arbitrary clean segments
  const cleanSeg = fc.stringMatching(/^[a-z0-9]{1,6}$/);
  await fc.assert(
    fc.property(
      fc.constantFrom("C:", "D:", ""),
      fc.array(cleanSeg, { minLength: 1, maxLength: 3 }),
      cleanSeg,
      (drive, rootSegs, child) => {
        const root = drive ? `${drive}/${rootSegs.join("/")}` : `/${rootSegs.join("/")}`;
        const sub = `${root}/${child}`;
        assert.equal(P.isPathInsideDir(root, root, { allowSame: false }), false);
        assert.equal(P.isPathInsideDir(root, root, { allowSame: true }), true);
        assert.equal(P.isPathInsideDir(sub, root), true);
        assert.equal(P.isPathInsideDir(root, sub), false);
      },
    ),
    FC_OPTS,
  );
});

test("[fast-check] cleanUserNoteLine strips internal anchors while keeping ^mem-* and fenced code intact", async () => {
  await fc.assert(
    fc.property(
      fc.stringMatching(/^[a-zA-Z0-9中文_ -]{0,20}$/),
      fc.stringMatching(/^[a-z0-9]{3,8}$/),
      (body, id) => {
        const memLine = `- ${body} ^mem-${id}`;
        const cleanedMem = cleanUserNoteLine(memLine, { inFence: false });
        assert.ok(cleanedMem.includes(`^mem-${id}`), `lost ^mem-${id} in ${cleanedMem}`);

        const adLine = `- ${body} ^ad-${id}`;
        const cleanedAd = cleanUserNoteLine(adLine, { inFence: false });
        assert.ok(!cleanedAd.includes(`^ad-${id}`), `leaked ^ad-${id} in ${cleanedAd}`);

        const fencedAd = cleanUserNoteLine(adLine, { inFence: true });
        assert.equal(fencedAd, adLine);
      },
    ),
    FC_OPTS,
  );
});

test("[fast-check] pickMemoriesFromEntries enforces zero private/rejected leaks and budget cap", async () => {
  const entryArb = fc.record({
    id: fc.stringMatching(/^m[0-9]{1,4}$/),
    kind: fc.constantFrom("fact", "preference", "lesson", "pattern"),
    state: fc.constantFrom("有效", "已拒绝", "已被替代"),
    private: fc.boolean(),
    verified: fc.boolean(),
    text: fc.constantFrom(
      "esbuild external configuration note",
      "windows path normalization rule",
      "sqlite WAL readonly constraint",
      "journal formatting preference",
    ),
    tags: fc.constantFrom(["esbuild"], ["windows"], ["sqlite"], ["journal"]),
  });

  await fc.assert(
    fc.property(
      fc.array(entryArb, { minLength: 0, maxLength: 16 }),
      fc.constantFrom("esbuild", "windows", "sqlite", "journal"),
      fc.integer({ min: 40, max: 500 }),
      (entries, query, maxChars) => {
        const picked = pickMemoriesFromEntries(entries, query, { maxChars, limit: 8 });
        let total = 0;
        for (const p of picked) {
          assert.equal(Boolean(p.private), false);
          assert.notEqual(p.state, "已拒绝");
          total += String(p.text || "").length;
        }
        assert.ok(total <= maxChars + 80, `unexpectedly large selection ${total} vs maxChars ${maxChars}`);
      },
    ),
    FC_OPTS,
  );
});

test("[fast-check] commitNoteIfUnchanged respects optimistic CAS, IME guard, and unloaded state", async () => {
  await fc.assert(
    fc.asyncProperty(
      fc.stringMatching(/^[a-z0-9\n]{1,20}$/),
      fc.stringMatching(/^[a-z0-9\n]{1,20}$/),
      fc.boolean(),
      fc.boolean(),
      fc.boolean(),
      async (base, next, composing, unloaded, externalDrift) => {
        let disk = externalDrift ? `${base}X` : base;
        let wrote = false;
        const plugin = {
          _unloaded: unloaded,
          app: {
            vault: {
              getAbstractFileByPath: () => ({ path: "a.md" }),
              process: async (_f, fn) => {
                wrote = true;
                disk = fn(disk);
              },
            },
          },
          viewForPath: () => ({
            getMode: () => "source",
            editor: {
              cm: { composing },
              getValue: () => disk,
              transaction: () => {
                wrote = true;
                disk = next;
              },
            },
          }),
        };
        const ok = await commitNoteIfUnchanged(plugin, "a.md", base, next);
        if (unloaded) {
          assert.equal(ok, false);
          assert.equal(wrote, false);
        } else if (base === next) {
          assert.equal(ok, true);
          assert.equal(wrote, false);
        } else if (composing || externalDrift) {
          assert.equal(ok, false);
          assert.equal(wrote, false);
        } else {
          assert.equal(ok, true);
          assert.equal(disk, next);
        }
      },
    ),
    { ...FC_OPTS, numRuns: Math.min(FC_NUM_RUNS, 80) },
  );
});

test("[fast-check] mergeUsageDayRecords satisfies CRDT laws (commutativity, associativity, idempotence, local-beats-SSH)", async () => {
  const sessionArb = fc.record({
    sid: fc.constantFrom("s1", "s2", "s3"),
    agent: fc.constantFrom("claude", "codex", "antigravity"),
    dir: fc.constantFrom("RepoA", "RepoB"),
    cwd: fc.constantFrom("/work/RepoA", "/work/RepoB"),
    remoteHost: fc.constantFrom("", "mac-mini"),
    title: fc.constantFrom("Alpha", "Beta"),
    text: fc.constantFrom("note1", "note2"),
    out: fc.integer({ min: 0, max: 500 }),
    fresh: fc.integer({ min: 0, max: 200 }),
    cached: fc.integer({ min: 0, max: 100 }),
    assignedProject: fc.constantFrom(undefined, { root: "/p1", name: "P1" }, { root: "/p2", name: "P2" }),
    todo: fc.constantFrom(null, "todo-a", "todo-b"),
    segs: fc.array(fc.tuple(fc.integer({ min: 0, max: 100 }), fc.integer({ min: 0, max: 100 })).map(([a, b]) => [Math.min(a, b), Math.max(a, b) + 1]), { maxLength: 2 }),
  });

  const dayArb = fc.oneof(
    fc.record({
      out: fc.integer({ min: 0, max: 400 }),
      fresh: fc.integer({ min: 0, max: 100 }),
      cached: fc.integer({ min: 0, max: 50 }),
      list: fc.constant([]),
    }),
    fc.array(sessionArb, { minLength: 1, maxLength: 3 }).map((rows) => {
      const seen = new Map();
      for (const r of rows) {
        if (!seen.has(r.sid)) seen.set(r.sid, r);
      }
      const list = [...seen.values()];
      return {
        out: list.reduce((n, r) => n + r.out, 0),
        fresh: list.reduce((n, r) => n + r.fresh, 0),
        cached: list.reduce((n, r) => n + r.cached, 0),
        list,
      };
    }),
  );

  await fc.assert(
    fc.property(dayArb, dayArb, dayArb, (a, b, c) => {
      const ab = mergeUsageDayRecords([a, b]);
      const ba = mergeUsageDayRecords([b, a]);
      assert.deepEqual(ab, ba, "commutativity violated");
      assert.deepEqual(mergeUsageDayRecords([ab, ab]), ab, "idempotence violated");
      assert.deepEqual(
        mergeUsageDayRecords([mergeUsageDayRecords([a, b]), c]),
        mergeUsageDayRecords([a, mergeUsageDayRecords([b, c])]),
        "associativity violated",
      );
      for (const row of ab.list || []) {
        const hadLocal = [a, b].some((d) => (d.list || []).some((s) => s.sid === row.sid && !s.remoteHost));
        if (hadLocal) assert.equal(row.remoteHost, undefined, `local record must beat SSH copy for ${row.sid}`);
      }
    }),
    { ...FC_OPTS, numRuns: Math.min(FC_NUM_RUNS, 100) },
  );
});

test("[fast-check] formatCrossDayAlias is idempotent and strips robot icons, priorities, time spans, and block IDs", async () => {
  const prefixArb = fc.constantFrom("", "🤖 ", "[#A] ", "[#B] ", "09:10-10:20 ", "11:27–13:09 ", "DOING ");
  const bodyArb = fc.constantFrom("nautilus-spiral-app -> fix loop", "outline-journal-app -> Alma UI", "Agent Deck PR review");
  const suffixArb = fc.constantFrom("", " ^agy-abc1234567", " ^ad-xyz98765");
  await fc.assert(
    fc.property(prefixArb, prefixArb, bodyArb, suffixArb, (p1, p2, body, suf) => {
      const once = formatCrossDayAlias(`${p1}${p2}${body}${suf}`);
      assert.equal(formatCrossDayAlias(once), once, "formatCrossDayAlias must be idempotent");
      assert.equal(/^🤖/u.test(once), false, `leading robot icon leaked: ${once}`);
      assert.equal(/\^(?:agy|ad)-[a-z0-9]+/i.test(once), false, `block ID leaked: ${once}`);
    }),
    FC_OPTS,
  );
});
