import test from "node:test";
import assert from "node:assert/strict";
import { parseScheduledTask, tickScheduledDelegation } from "../src/scheduled-delegation.js";
import { syncSessionEntry } from "../src/journal.js";
import { taskMention } from "../src/task-mentions.js";

const time = (day, hour, minute, second = 0) => new Date(2026, 11, day, hour, minute, second).getTime();

function fixture(notes, enabledAt = time(5, 18, 0)) {
  const sent = [];
  const plugin = {
    settings: { scheduleEnabledAt: enabledAt, journalFolder: "Journal", journalFormat: "YYYY-MM-DD" },
    app: {
      vault: {
        getAbstractFileByPath: (path) => notes.has(path) ? { path, extension: "md" } : null,
        process: async (file, transform) => { notes.set(file.path, transform(notes.get(file.path))); },
      },
    },
    readNote: async (path) => notes.get(path),
    jobs: {},
    agentEnabled: () => true,
    delegator: { delegate: async (opts) => { sent.push(opts); } },
    notice() {},
  };
  return { plugin, sent };
}

test("the appointment has a valid 24-hour time and a known agent", () => {
  assert.deepEqual(parseScheduledTask("- todo 09:00 @codex核对数据 ^abcdef"), {
    status: "TODO", hour: 9, minute: 0, agent: "codex", body: "核对数据",
  });
  assert.equal(parseScheduledTask("  - TODO 23:59 @claude 审核")?.agent, "claude");
  assert.equal(parseScheduledTask("- TODO 09:00 @codex")?.body, "");
  assert.equal(parseScheduledTask("- TODO A 09:00 @codex")?.body, "");
  assert.equal(parseScheduledTask("- TODO [#C] 09:00 @codex 审核")?.body, "审核");
  assert.equal(taskMention("- PAUSED A 09:00 @codex核对数据")?.agent, "codex");
  for (const line of [
    "- todo 24:00 @codex 核对", "- todo 09:60 @codex 核对", "- TODO 09:00 @codexer 核对",
    "- TODO4AI 09:00 @codex 核对", "- TODO 09:00 看文档 @codex",
  ]) assert.equal(parseScheduledTask(line), null, line);
});

test("a priority appointment can take its instructions from a child; an empty task never launches", async () => {
  const path = "Journal/2026-12-06.md";
  const notes = new Map([[path, "- TODO A 09:00 @codex ^abcdef\r\n  - 审核这份数据\r\n- TODO 09:00 @claude\r\n"]]);
  const { plugin, sent } = fixture(notes);
  await tickScheduledDelegation(plugin, time(6, 9, 0, 1));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].block.text, "  - 审核这份数据");
  assert.match(notes.get(path), /^- QUEUED A 09:00 @codex \^abcdef\r\n/);
  assert.match(notes.get(path), /- ERRORED 09:00 @claude\r\n/);
});

test("scheduled results require the original unique block even when a similar title or session link still exists", () => {
  const sid = "11111111-2222-4333-8444-555555555555";
  const note = "- DELEGATED 核对 ^other\n  - 🔗 [Codex](codex://threads/" + sid + ")\n";
  const opts = { sid, blockId: "abcdef", key: "核对", strictBlockId: true, said: "已核对" };
  assert.equal(syncSessionEntry(note, opts).text, note);
  const original = note + "- DELEGATED 核对 ^abcdef\n";
  const result = syncSessionEntry(original, opts);
  assert.equal(result.line, 2);
  assert.match(result.text.split("\n").slice(2).join("\n"), /已核对/);
});

test("tomorrow's appointment dispatches once at the scheduled minute from the original block", async () => {
  const path = "Journal/2026-12-06.md";
  const notes = new Map([[path, "- todo 09:00 @codex核对数据 ^abcdef\n  - 使用 [[数据]]\n- TODO 09:00 给人看的提醒\n"]]);
  const { plugin, sent } = fixture(notes);
  await tickScheduledDelegation(plugin, time(5, 18, 30));
  await tickScheduledDelegation(plugin, time(6, 8, 59, 59));
  assert.equal(sent.length, 0);
  await Promise.all([tickScheduledDelegation(plugin, time(6, 9, 0, 4)), tickScheduledDelegation(plugin, time(6, 9, 0, 6))]);
  await tickScheduledDelegation(plugin, time(6, 9, 0, 12));
  assert.equal(sent.length, 1);
  const [opts] = sent;
  assert.equal(opts.file.path, path);
  assert.equal(opts.agent, "codex");
  assert.equal(opts.destination, "background");
  assert.equal(opts.block.text.trimEnd(), "- 核对数据\n  - 使用 [[数据]]");
  assert.equal(notes.get(path).split("\n")[0], "- QUEUED 09:00 @codex核对数据 ^abcdef");
  assert.match(notes.get(path), /- TODO 09:00 给人看的提醒/);
  const restarted = fixture(notes);
  await tickScheduledDelegation(restarted.plugin, time(6, 9, 0, 14));
  assert.equal(restarted.sent.length, 0);
});

test("missed minutes across midnight are marked once and never catch up", async () => {
  const path = "Journal/2026-12-05.md";
  const today = "Journal/2026-12-06.md";
  const notes = new Map([[path, "- todo 23:59 @codex核对\n"], [today, "- todo 00:03 @claude 看笔记\n"]]);
  const { plugin, sent } = fixture(notes);
  await tickScheduledDelegation(plugin, time(5, 23, 58));
  await tickScheduledDelegation(plugin, time(6, 0, 4));
  await tickScheduledDelegation(plugin, time(6, 0, 5));
  for (const note of [path, today]) {
    assert.match(notes.get(note), /^- PAUSED /);
    assert.equal((notes.get(note).match(/⏰/g) || []).length, 1);
  }
  assert.equal(sent.length, 0);
});

test("examples in YAML, Markdown comments and code fences cannot dispatch", async () => {
  const path = "Journal/2026-12-06.md";
  const task = "- TODO 09:00 @codex 这行是示例";
  const note = ["---", "sample:", "  " + task, "---", "<!--", task, "-->", "%%", task, "%%",
    "~~~md", task, "~~~", "- TODO 09:00 @codex 只运行这一行"].join("\n");
  const notes = new Map([[path, note]]);
  const { plugin, sent } = fixture(notes);
  await tickScheduledDelegation(plugin, time(6, 9, 0, 1));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].block.text, "- 只运行这一行");
  assert.ok(notes.get(path).startsWith(note.replace(/- TODO 09:00 @codex 只运行这一行$/, "")));
});

test("mixed CRLF and LF lines in the same note parse and dispatch accurately", async () => {
  const path = "Journal/2026-12-06.md";
  const mixed = "---\r\ntitle: mixed\n---\r\n- TODO 09:00 @codex 检查CRLF\n  - 子行\r\n- TODO 10:00 @claude 尚未到点\r\n";
  const notes = new Map([[path, mixed]]);
  const { plugin, sent } = fixture(notes);
  await tickScheduledDelegation(plugin, time(6, 9, 0, 5));
  assert.equal(sent.length, 1);
  assert.equal(sent[0].block.text.replace(/\r\n/g, "\n"), "- 检查CRLF\n  - 子行");
  assert.match(notes.get(path), /- QUEUED 09:00 @codex 检查CRLF \^/);
});

test("领取后关闭或重开预约，尚未启动的任务不会自动补跑", async () => {
  const path = "Journal/2026-12-06.md";
  for (const reopen of [false, true]) {
    const notes = new Map([[path, "- TODO 09:00 @codex 核对 ^abcdef"]]);
    const { plugin, sent } = fixture(notes);
    const read = plugin.readNote;
    let reads = 0;
    plugin.readNote = async path => {
      if (++reads === 2) plugin.settings.scheduleEnabledAt = reopen ? time(6, 9, 0, 2) : 0;
      return read(path);
    };
    await tickScheduledDelegation(plugin, time(6, 9, 0, 1));
    plugin.settings.scheduleEnabledAt = time(6, 9, 0, 3);
    await tickScheduledDelegation(plugin, time(6, 9, 0, 4));
    assert.equal(sent.length, 0);
    assert.match(notes.get(path), /^- PAUSED 09:00 @codex 核对 \^abcdef/);
  }
});

test("准备派发时关闭预约，启动前不登记任务、不调用执行器", async () => {
  const { Delegator } = await import("../src/delegation.js");
  const path = "Journal/2026-12-06.md";
  const notes = new Map([[path, "- TODO 09:00 @claude 核对 ^abcdef"]]);
  const { plugin } = fixture(notes);
  plugin.vaultPath = process.cwd();
  plugin.saveJobs = () => { throw new Error("unexpected job creation"); };
  const d = plugin.delegator = new Delegator(plugin);
  d.resolveBlockContext = async opts => ({ ...opts, name: "核对", prompt: "核对" });
  d.readLinkedDraft = d.payloadSnapshot = async () => null;
  let prepared = false;
  d.harness.use({ beforeDelegate() { prepared = true; plugin.settings.scheduleEnabledAt = 0; } });
  await tickScheduledDelegation(plugin, time(6, 9, 0, 1));
  assert.equal(prepared, true);
  assert.deepEqual(plugin.jobs, {});
  assert.match(notes.get(path), /^- PAUSED /);
});
