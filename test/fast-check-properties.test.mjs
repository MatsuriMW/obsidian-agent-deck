import test from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import * as P from "../src/infra/platform.js";
import { cleanUserNoteLine } from "../src/context-core/note-hygiene.js";
import { pickMemoriesFromEntries } from "../src/core/memory-query-core.js";
import { commitNoteIfUnchanged } from "../src/note-updates.js";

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
