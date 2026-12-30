import assert from "node:assert/strict";
import test from "node:test";
import { sliceFrontmatter, parseFrontmatterBlock, parseYamlListValue, fencedLines } from "../src/core/outline.js";
import { cleanUserNoteLines, aiGeneratedLineIndices, isInternalTaskBlockId } from "../src/context-core/note-hygiene.js";
import { planJournal, renderJournal } from "../src/journal/organize.js";
import * as J from "../src/journal/index.js";
import { updateNote, commitNoteIfUnchanged } from "../src/notes/updates.js";

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(rng, arr) {
  return arr[Math.floor(rng() * arr.length)];
}

function buildFuzzedMarkdown(rng) {
  const eol = rng() < 0.35 ? "\r\n" : "\n";
  const lines = [];
  const fenceLinesExpected = [];
  const manualKeepLines = [];
  const answerKeepLines = [];
  const outsideKeepLines = [];

  if (rng() < 0.65) {
    lines.push("---");
    lines.push(`type: ${pick(rng, ["项目", "笔记", '"待办, 计划"', "'quoted: value'"])}`);
    lines.push(`domain: ${pick(rng, ["[[Engineering]]", "工程", "个人"])}`);
    if (rng() < 0.5) {
      lines.push("tags: [alpha, 中文标签, \"x\"]");
    } else {
      lines.push("tags:");
      lines.push("  - beta");
      lines.push("  - \"gamma\"");
    }
    if (rng() < 0.2) lines.push("broken_line_without_colon");
    lines.push("---");
  } else if (rng() < 0.1) {
    lines.push("---", "unclosed: true");
  }

  const topNote = `随手记录 ${Math.floor(rng() * 10000)} ^mem-keep1`;
  lines.push(topNote);
  outsideKeepLines.push(topNote);
  manualKeepLines.push(topNote);

  const count = 4 + Math.floor(rng() * 10);
  for (let i = 0; i < count; i++) {
    const kind = Math.floor(rng() * 6);
    if (kind === 0) {
      const task = `- TODO 手写任务 ${i} ^mem-u${i}`;
      lines.push(task);
      manualKeepLines.push(task);
    } else if (kind === 1) {
      const done = `- DONE 已完成手写 ${i} ^k9x2a${i}`;
      lines.push(done);
      manualKeepLines.push(done);
    } else if (kind === 2) {
      const delim = rng() < 0.5 ? "```" : "~~~";
      const open = `${delim}md`;
      const inside1 = `- TODO fake inside fence ^ad-fake${i}`;
      const inside2 = `- 🔗 [Codex](codex://threads/fake-${i}) <!-- ad-turn:abc:1 -->`;
      const close = delim;
      lines.push(open, inside1, inside2, close);
      fenceLinesExpected.push(open, inside1, inside2, close);
    } else if (kind === 3) {
      lines.push(`> [!note] 提示块 ${i}`);
      const cLine = `> 引用内容 ${i}`;
      lines.push(cLine);
      manualKeepLines.push(cLine);
    } else if (kind === 4) {
      const agent = pick(rng, ["Claude", "Codex", "DSH", "Cursor"]);
      lines.push(`- DOING **09:10–09:20** 🤖 自动任务 ${i} ^ad-task-${i}`);
      lines.push(`\t- 🔗 [${agent}：会话 ${i}](claude://resume?session=s${i}) <!-- ad-turn:s${i}:1 -->`);
      lines.push(`\t- ❓ 有什么需要确认？ ^ad-q-${i}`);
      const ans = `\t- ✍️ 答：保留这条手写回答 ${i}`;
      lines.push(ans);
      answerKeepLines.push(ans);
    } else {
      const nested = `\t- 嵌套说明 ${i} [[参考笔记]] ^ad-sub-${i}`;
      lines.push(nested);
    }
  }

  return {
    raw: lines.join(eol),
    eol,
    fenceLinesExpected,
    manualKeepLines,
    answerKeepLines,
    outsideKeepLines,
  };
}

test("deterministic fuzz (500 docs): frontmatter, cleanUserNoteLines, and journal organizer preserve invariants", () => {
  const rng = mulberry32(0x5eed2026);
  for (let i = 0; i < 500; i++) {
    const doc = buildFuzzedMarkdown(rng);

    // 1. Frontmatter IR never throws and round-trips normalized lines.
    const sliced = sliceFrontmatter(doc.raw);
    const parsed = parseFrontmatterBlock(sliced.lines);
    assert.equal(typeof parsed.fmEnd, "number");
    assert.equal(typeof parsed.meta, "object");
    if (sliced.end > 0) {
      assert.equal(parsed.fmEnd, sliced.end + 1);
      if (parsed.meta.tags) {
        assert.ok(Array.isArray(parsed.meta.tags));
        assert.ok(parseYamlListValue(parsed.meta.tags).length >= 1);
      }
    }

    // 2. cleanUserNoteLines + aiGeneratedLineIndices invariants.
    const normLines = sliced.lines;
    const fenced = fencedLines(normLines);
    const aiIdx = aiGeneratedLineIndices(normLines, { startLine: parsed.fmEnd });
    const cleanedOnce = cleanUserNoteLines(normLines, fenced);
    const cleanedTwice = cleanUserNoteLines(cleanedOnce, fencedLines(cleanedOnce));
    assert.deepEqual(cleanedTwice, cleanedOnce, `cleanUserNoteLines must be idempotent (case ${i})`);

    // Fenced code blocks must stay 100% verbatim and never marked as AI lines.
    for (let ln = 0; ln < normLines.length; ln++) {
      if (fenced.has(ln)) {
        assert.equal(cleanedOnce[ln], normLines[ln], `fenced line ${ln} mutated (case ${i})`);
        assert.equal(aiIdx.has(ln), false, `fenced line ${ln} flagged as AI line (case ${i})`);
      }
    }

    // Handwritten user lines & ✍️ replies must never be dropped into aiIdx.
    const keptBody = normLines.filter((_, idx) => !aiIdx.has(idx)).join("\n");
    for (const userLine of doc.manualKeepLines) {
      assert.ok(keptBody.includes(userLine), `manual line lost from keptBody: ${userLine} (case ${i})`);
    }
    for (const ans of doc.answerKeepLines) {
      assert.ok(keptBody.includes(ans), `user reply lost from keptBody: ${ans} (case ${i})`);
    }

    // Internal ^ad-* suffix outside fences must be stripped; ^mem-* and 6-char IDs stay.
    for (let ln = 0; ln < cleanedOnce.length; ln++) {
      if (fenced.has(ln)) continue;
      const m = /\s+\^([A-Za-z0-9-]+)\s*$/.exec(cleanedOnce[ln]);
      if (m) assert.equal(isInternalTaskBlockId(m[1]), false, `internal block id leaked: ${m[1]}`);
    }

    // 3. planJournal + renderJournal + cleanCompletedIdentifiers invariants.
    const pass1 = J.cleanCompletedIdentifiers(renderJournal(planJournal(doc.raw)));
    const pass2 = J.cleanCompletedIdentifiers(renderJournal(planJournal(pass1)));
    assert.equal(pass2, pass1, `journal layout/clean must be idempotent (case ${i})`);
    if (doc.eol === "\r\n") {
      assert.ok(pass1.includes("\r\n"), `CRLF must be preserved (case ${i})`);
    }
    for (const fl of doc.fenceLinesExpected) {
      assert.ok(pass1.includes(fl), `fenced code altered by journal organize: ${fl} (case ${i})`);
    }
    for (const out of doc.outsideKeepLines) {
      assert.ok(pass1.includes(out), `outside handwritten text dropped: ${out} (case ${i})`);
    }
  }
});

test("updateNote + commitNoteIfUnchanged concurrency, CAS conflict rejection, IME wait, and deleted-file safety", async () => {
  const rng = mulberry32(0xcafe1234);
  let note = "- TODO 初始手写\n";
  const plugin = {
    readNote: async () => note,
    writeNote: async (_p, next) => {
      await new Promise((r) => setTimeout(r, Math.floor(rng() * 3)));
      note = next;
    },
  };
  await Promise.all(
    Array.from({ length: 50 }, (_, idx) => updateNote(plugin, "daily.md", (cur) => `${cur}- entry-${idx}\n`)),
  );
  assert.equal(note.split("\n").length, 52);
  assert.ok(note.startsWith("- TODO 初始手写\n"));

  // CAS conflict: base mismatches current Vault content -> reject cleanly without clobbering.
  let disk = "user edited concurrently";
  const casPlugin = {
    app: {
      vault: {
        getAbstractFileByPath: (p) => ({ path: p }),
        process: async (_file, fn) => {
          disk = fn(disk);
        },
      },
    },
  };
  assert.equal(await commitNoteIfUnchanged(casPlugin, "daily.md", "stale base", "overwrite"), false);
  assert.equal(disk, "user edited concurrently");
  assert.equal(await commitNoteIfUnchanged(casPlugin, "daily.md", "user edited concurrently", "clean update"), true);
  assert.equal(disk, "clean update");

  // IME composing blocks commitNoteIfUnchanged safely.
  let editorText = "hello";
  const view = {
    getMode: () => "source",
    editor: {
      cm: { composing: true },
      getValue: () => editorText,
      transaction: () => { editorText = "clobbered"; },
    },
  };
  assert.equal(await commitNoteIfUnchanged({ viewForPath: () => view }, "daily.md", "hello", "next"), false);
  assert.equal(editorText, "hello");

  // Deleted file never commits.
  let wroteDeleted = false;
  assert.equal(
    await commitNoteIfUnchanged(
      {
        app: { vault: { getAbstractFileByPath: () => null } },
        writeNote: async () => { wroteDeleted = true; },
      },
      "gone.md",
      "a",
      "b",
    ),
    false,
  );
  assert.equal(wroteDeleted, false);
});
