import assert from "node:assert/strict";
import test from "node:test";
import {
  collectWorklog,
  composeWorklog,
  listJournalDays,
  updateDailyWorklog,
  updateWorklog,
  wikifyJournalProjects,
  worklogDayFromFile,
  worklogInstruction,
  worklogLabel,
} from "../src/journal/daily-worklog.js";
import { formatProjectAutoTitle, wikifyAutoLogProjects } from "../src/journal/text.js";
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
  const destination = "Agent Deck/归档/工作日志/2026-12-06.md";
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

test("工作日志使用统一的多级目录，日记位置保持独立", async () => {
  const vault = fakeVault(new Map([["Journal/2026-12-06.md", diary]]));
  const plugin = fakePlugin(vault, { dataDir: "资料/助理" });
  const report = await updateDailyWorklog(plugin, { day: "2026-12-06", runModel: async () => "日志" });
  assert.equal(report.path, "资料/助理/归档/工作日志/2026-12-06.md");
  assert(!vault.folders.has("Agent Deck"));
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
  const destination = "Agent Deck/归档/工作日志/2025-01-02.md";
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
    assert.match(worklogInstruction({}, "weekly"), /weekly summary/);
    assert.match(worklogInstruction({}, "monthly"), /monthly summary/);
  } finally {
    delete process.env.AGENT_DECK_LANG;
    resetLanguage();
  }
  assert.match(worklogInstruction({}, "weekly"), /周报短文/);
  assert.match(worklogInstruction({}, "monthly"), /月报短文/);
});

test("worklogLabel matches the user's journal format across daily, weekly and monthly reports", () => {
  const app = { vault: { getMarkdownFiles: () => [] } };
  assert.equal(worklogLabel(app, { journalFormat: "YYYY_MM_DD" }, { kind: "daily", day: "2026_12_06" }), "2026_12_06");
  assert.equal(worklogLabel(app, { journalFormat: "YYYY_MM_DD" }, { kind: "weekly", day: "2026_12_06" }), "2026_W49");
  assert.equal(worklogLabel(app, { journalFormat: "YYYY_MM_DD" }, { kind: "monthly", year: 2026, month: 12 }), "2026_12");

  assert.equal(worklogLabel(app, { journalFormat: "YYYY-MM-DD" }, { kind: "daily", day: "2026_12_06" }), "2026-12-06");
  assert.equal(worklogLabel(app, { journalFormat: "YYYY-MM-DD" }, { kind: "weekly", day: "2026_12_06" }), "2026-W49");
  assert.equal(worklogLabel(app, { journalFormat: "YYYY-MM-DD" }, { kind: "monthly", year: 2026, month: 12 }), "2026-12");

  assert.equal(worklogLabel(app, { journalFormat: "YYYY.MM.DD" }, { kind: "weekly", day: "2026_12_06" }), "2026.W49");
  assert.equal(worklogLabel(app, { journalFormat: "YYYY年MM月DD日" }, { kind: "daily", day: "2026_12_06" }), "2026年12月06日");
  assert.equal(worklogLabel(app, { journalFormat: "YYYY年MM月DD日" }, { kind: "weekly", day: "2026_12_06" }), "2026年第49周");
  assert.equal(worklogLabel(app, { journalFormat: "YYYY年MM月DD日" }, { kind: "monthly", year: 2026, month: 12 }), "2026年12月");
});

test("updateWorklog generates weekly and monthly reports using the user's journal format", async () => {
  const now = new Date(2026, 11, 6, 18, 0).getTime();
  const vault = fakeVault(new Map([
    ["Journal/2026_12_01.md", "- DONE 10:00 完成架构设计"],
    ["Journal/2026_12_03.md", "---\nprivate: true\n---\n- DONE 11:00 私密任务"],
    ["Journal/2026_12_05.md", "- DONE 15:00 实现双链补齐"],
  ]));
  const plugin = fakePlugin(vault, { journalFormat: "YYYY_MM_DD" });
  const prompts = [];
  const runModel = async (prompt) => {
    prompts.push(prompt);
    return "本周期完成了架构设计与双链补齐。";
  };

  const weekly = await updateWorklog(plugin, { kind: "weekly", now, day: "2026_12_06", runModel });
  assert.equal(weekly.path, "Agent Deck/归档/工作日志/2026_W49.md");
  const weeklyText = vault.files.get(weekly.path);
  assert.match(weeklyText, /# 工作周报 2026_W49/);
  assert.match(weeklyText, /\[\[Journal\/2026_12_01\]\] · \[\[Journal\/2026_12_05\]\]/);
  assert.doesNotMatch(weeklyText, /2026_12_03/);
  assert.match(prompts[0], /周报短文/);
  assert.match(prompts[0], /"date":"2026_12_01"/);
  assert.match(prompts[0], /"date":"2026_12_05"/);
  assert.doesNotMatch(prompts[0], /私密任务/);

  const monthly = await updateWorklog(plugin, { kind: "monthly", now, month: "2026-12", runModel });
  assert.equal(monthly.path, "Agent Deck/归档/工作日志/2026_12.md");
  const monthlyText = vault.files.get(monthly.path);
  assert.match(monthlyText, /# 工作月报 2026_12/);
  assert.match(prompts[1], /月报短文/);
});

test("formatProjectAutoTitle and wikifyAutoLogProjects wrap project prefixes in [[Wiki]] cleanly", () => {
  assert.equal(
    formatProjectAutoTitle("修复缓存问题", "agent-deck", 22, { wikiLink: true }),
    "[[agent-deck]] -> 修复缓存问题",
  );
  assert.equal(
    formatProjectAutoTitle("**[[agent-deck]] -> 修复缓存问题**", "agent-deck", 22, { wikiLink: true }),
    "[[agent-deck]] -> 修复缓存问题",
  );
  assert.equal(
    formatProjectAutoTitle("转写视频", "index.html?id=1", 22, { wikiLink: true }),
    "index.html?id=1 -> 转写视频",
  );

  const sample = [
    "---",
    "tags: [daily]",
    "---",
    "- DOING 🤖 **agent-deck -> 修复双链格式** ^ad-abc123",
    "- DONE 🤖 09:00-09:30 my-app -> 发布新版本",
    "- DONE 01:15 🤖 23:11-00:15 **agent-deck -> 分形看板长度限制**",
    "- DONE 22:17-22:17 🤖 15:18-17:11 agent-deck -> 提交本地改动",
    "- DONE **02:00** 🤖 **agent-deck -> 自动切换语言**",
    "- DONE 🤖 **[[already-linked]] -> 不重复包裹**",
    "- DONE 🤖 13:33-13:54 **index.html?id=123 -> 非法文件名链接跳过**",
    "- DONE 🤖 16:14-22:18 **#advice -> 井号前缀跳过**",
    "- TODO 手写行 -> 不应被改写",
    "```md",
    "- DOING 🤖 **code-block -> 不应被改写**",
    "```",
  ].join("\n");

  const res = wikifyAutoLogProjects(sample);
  assert.equal(res.changed, true);
  assert.equal(res.count, 5);
  assert.match(res.text, /- DOING 🤖 \*\*\[\[agent-deck\]\] -> 修复双链格式\*\* \^ad-abc123/);
  assert.match(res.text, /- DONE 🤖 09:00-09:30 \[\[my-app\]\] -> 发布新版本/);
  assert.match(res.text, /- DONE 01:15 🤖 23:11-00:15 \*\*\[\[agent-deck\]\] -> 分形看板长度限制\*\*/);
  assert.match(res.text, /- DONE 22:17-22:17 🤖 15:18-17:11 \[\[agent-deck\]\] -> 提交本地改动/);
  assert.match(res.text, /- DONE \*\*02:00\*\* 🤖 \*\*\[\[agent-deck\]\] -> 自动切换语言\*\*/);
  assert.match(res.text, /- DONE 🤖 \*\*\[\[already-linked\]\] -> 不重复包裹\*\*/);
  assert.match(res.text, /- DONE 🤖 13:33-13:54 \*\*index\.html\?id=123 -> 非法文件名链接跳过\*\*/);
  assert.match(res.text, /- DONE 🤖 16:14-22:18 \*\*#advice -> 井号前缀跳过\*\*/);
  assert.match(res.text, /- TODO 手写行 -> 不应被改写/);
  assert.match(res.text, /- DOING 🤖 \*\*code-block -> 不应被改写\*\*/);
  assert.equal(wikifyAutoLogProjects(res.text).changed, false);
});

test("wikifyJournalProjects backfills selected past journals and skips private notes", async () => {
  const files = new Map([
    ["Journal/2026_12_05.md", "- DONE 🤖 **agent-deck -> 历史任务一**"],
    ["Journal/2026_12_06.md", "- DOING 🤖 **agent-deck -> 今日任务**"],
    ["Journal/2026_12_04.md", "---\nprivate: true\n---\n- DONE 🤖 **secret -> 跳过**"],
  ]);
  const vault = fakeVault(files);
  vault.getMarkdownFiles = () => [...files.keys()].map((path) => ({
    path,
    basename: path.split("/").pop().replace(/\.md$/, ""),
    extension: "md",
  }));
  const plugin = fakePlugin(vault, { journalFormat: "YYYY_MM_DD" });

  const listed = listJournalDays(plugin.app, plugin.settings);
  assert.deepEqual(listed.map((x) => x.day), ["2026_12_06", "2026_12_05", "2026_12_04"]);

  const res = await wikifyJournalProjects(plugin, { days: ["2026_12_06", "2026_12_05", "2026_12_04"] });
  assert.deepEqual(res, { scanned: 2, updatedFiles: 2, updatedLines: 2, skippedPrivate: 1 });
  assert.equal(files.get("Journal/2026_12_05.md"), "- DONE 🤖 **[[agent-deck]] -> 历史任务一**");
  assert.equal(files.get("Journal/2026_12_06.md"), "- DOING 🤖 **[[agent-deck]] -> 今日任务**");
  assert.match(files.get("Journal/2026_12_04.md"), /\*\*secret -> 跳过\*\*/);
});

test("worklogLabel sanitizes Windows-illegal filename characters from Periodic Notes patterns", () => {
  const app = {
    plugins: {
      plugins: {
        "periodic-notes": {
          settings: {
            weekly: { enabled: true, format: "gggg:[W]WW*" },
            monthly: { enabled: true, format: "YYYY:MM?" },
          },
        },
      },
    },
  };
  const weekly = worklogLabel(app, { journalFormat: "YYYY_MM_DD" }, { kind: "weekly", day: "2026_12_06" });
  const monthly = worklogLabel(app, { journalFormat: "YYYY_MM_DD" }, { kind: "monthly", day: "2026_12_06" });
  assert.equal(/[<>:"/\\|?*]/.test(weekly), false);
  assert.equal(/[<>:"/\\|?*]/.test(monthly), false);
  assert.equal(weekly, "2026-W49-");
  assert.equal(monthly, "2026-12-");
});

test("模型返回前切换目录，旧日报任务不会重建原目录或覆盖新报告", async () => {
  const vault = fakeVault(new Map([["Journal/2026-12-06.md", diary],["新/工作日志/2026-12-06.md","手写"]]));
  const plugin = fakePlugin(vault);
  const result=await updateDailyWorklog(plugin,{now:new Date(2026,11,6,18).getTime(),runModel:async()=>{
    plugin.settings.dataDir="新";
    return "过期结果";
  }});
  assert.equal(result,null);
  assert(!vault.files.has("Agent Deck/工作日志/2026-12-06.md"));
  assert.equal(vault.files.get("新/工作日志/2026-12-06.md"),"手写");
});
