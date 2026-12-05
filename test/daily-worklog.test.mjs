import assert from "node:assert/strict";
import test from "node:test";
import { collectWorklog, composeWorklog, updateDailyWorklog, worklogDayFromFile, worklogInstruction } from "../src/daily-worklog.js";
import { resetLanguage } from "../src/i18n.js";

const diary = [
  "- TODO A 14:00 @codex 核对订单 ^order",
  "  - ⏱ 11:15–11:45 · Codex",
  "  - 第2轮：发现两处异常 <!-- ad-turn:fixture:2 -->",
  "  - 第1轮：开始核对 <!-- ad-turn:fixture:1 -->",
  "- DONE 09:00 整理资料",
  "- TODO 无时间事项",
  "~~~md",
  "- DONE 07:00 围栏示例",
  "~~~",
].join("\n");

function fakeVault(files) {
  const folders = new Set();
  return {
    files,
    folders,
    getAbstractFileByPath: (path) => files.has(path) ? { path, extension: "md" } : folders.has(path) ? { path, children: [] } : null,
    createFolder: async (path) => folders.add(path),
    create: async (path, text) => { files.set(path, text); return { path, extension: "md" }; },
    process: async (file, fn) => { files.set(file.path, fn(files.get(file.path))); },
  };
}

function fakePlugin(vault, settings = {}) {
  return {
    app: { vault }, settings: { journalFolder: "Journal", journalFormat: "YYYY-MM-DD", dailyWorklog: { provider: "claude" }, ...settings },
    readNote: async (path) => vault.files.get(path),
  };
}

test("worklog collects tasks with recorded clocks and sorts them without inventing time", () => {
  const rows = collectWorklog(diary);
  assert.deepEqual(rows.map(({ title, time, status }) => [title, time, status]), [
    ["整理资料", "09:00", "DONE"],
    ["核对订单", "11:15–11:45", "TODO"],
    ["无时间事项", "", "TODO"],
  ]);
  assert.equal(rows[1].outcome, "开始核对\n发现两处异常"); // 多轮结论按轮次全部保留，不是只取最后一轮
});

test("compose rewrites the article, drops comment markers and keeps a hand-written section", () => {
  const head = "---\ngenerated_by: agent-deck\n---\n\n# 工作日志 2026-12-05\n\n[[日记/2026_12_05]]\n\n";
  const existing = `${head}旧正文 <!-- ad-worklog:x -->\n\n## 手写补充\n我自己的复盘\n`;
  const out = composeWorklog(existing, head, "今天先核对了订单，又整理了资料。 <!-- ad-worklog:y -->");
  assert.match(out, /今天先核对了订单，又整理了资料。/);
  assert.doesNotMatch(out, /旧正文/);
  assert.doesNotMatch(out, /ad-worklog/);
  assert.doesNotMatch(out, /<!--/);
  assert.match(out, /## 手写补充\n我自己的复盘/);
});

test("update writes the model prose as the report body and sends no block ids", async () => {
  const at = new Date(2026, 11, 6, 18, 0).getTime();
  const source = "Journal/2026-12-06.md";
  const destination = "Agent Deck/工作日志/2026-12-06.md";
  const annotated = diary.replace("核对订单", "核对订单 ^inline-id")
    .replace("发现两处异常", "发现两处异常 [[订单#^manual-anchor|订单记录]] ^ad-outcome");
  const vault = fakeVault(new Map([[source, annotated]]));
  const plugin = fakePlugin(vault);
  const prompts = [];
  const runModel = async (prompt) => {
    prompts.push(prompt);
    assert.ok(!/\^[a-z0-9-]+|ad-turn/.test(prompt));
    assert.ok(prompt.includes("[[订单|订单记录]]"));
    return "今天核对了订单，发现两处异常，并把资料整理完。 <!-- ad-worklog:should-be-removed -->";
  };
  const file = await updateDailyWorklog(plugin, { now: at, runModel });
  assert.equal(file.path, destination);
  const written = vault.files.get(destination);
  assert.match(written, /# 工作日志 2026-12-06/);
  assert.match(written, /\[\[Journal\/2026-12-06\]\]/);
  assert.match(written, /今天核对了订单，发现两处异常/);
  assert.doesNotMatch(written, /ad-worklog|<!--/);
  assert.equal(vault.files.get(source), annotated);
  await assert.rejects(updateDailyWorklog(plugin, { now: at, runModel: async () => "   " }), /没有返回正文/);
});

test("worklog day follows the opened daily note and ignores other notes", () => {
  const app = { vault: { getMarkdownFiles: () => [] } };
  const cfg = { journalFolder: "Journal", journalFormat: "YYYY-MM-DD" };
  assert.equal(worklogDayFromFile(app, cfg, { path: "Journal/2026-12-05.md", basename: "2026-12-05" }), "2026_12_05");
  assert.equal(worklogDayFromFile(app, cfg, { path: "Notes/2026-12-05.md", basename: "2026-12-05" }), "");
  assert.equal(worklogDayFromFile(app, cfg, { path: "Journal/随手记.md", basename: "随手记" }), "");
  assert.equal(worklogDayFromFile(app, cfg, null), "");
});

test("an explicit day generates that day's report from that day's journal", async () => {
  const source = "Journal/2025-01-02.md";
  const destination = "Agent Deck/工作日志/2025-01-02.md";
  const vault = fakeVault(new Map([[source, diary]]));
  const plugin = fakePlugin(vault);
  const prompts = [];
  const runModel = async (prompt) => { prompts.push(prompt); return "那天先整理资料，再核对订单。"; };
  const file = await updateDailyWorklog(plugin, { day: "2025_01_02", runModel });
  assert.equal(file.path, destination);
  assert.match(vault.files.get(destination), /# 工作日志 2025-01-02/);
  assert.match(vault.files.get(destination), /那天先整理资料，再核对订单。/);
  assert.match(prompts[0], /^把下面的工作记录写成一篇连贯的中文短文/);
  assert.match(prompts[0], /\n\[\{"task":/);
});

test("worklog instruction follows the UI language and a user override", () => {
  assert.match(worklogInstruction({}), /连贯的中文短文/);
  assert.equal(worklogInstruction({ worklogPrompt: "  只写做了什么  " }), "只写做了什么");
  process.env.AGENT_DECK_LANG = "en";
  resetLanguage();
  try {
    assert.match(worklogInstruction({}), /coherent short article/);
  } finally {
    delete process.env.AGENT_DECK_LANG;
    resetLanguage();
  }
});
