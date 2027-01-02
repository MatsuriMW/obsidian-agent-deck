// node test/autolog.test.mjs —— 自动记日记（非日记发起的会话）的配置项与触发门槛
import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";
register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === "obsidian") return { url: "data:text/javascript,export class Notice{constructor(){}};export class MarkdownView{}", shortCircuit: true };
  return next(spec, ctx);
}`));
const { DEFAULTS, deepMerge, dayKey, dayKeyToday, dayMinute, fmtClock, trackedRounds, startOfDay } = await import("../src/constants.js");
const { readJournalLayout } = await import("../src/journal/layout.js");
const { AutoLog } = await import("../src/journal/autolog.js");
const { resolveCliModel, codexCliArgs } = await import("../src/delegation/delegation.js");
const { JournalSync } = await import("../src/journal/sync.js");
const J = await import("../src/journal/index.js");

test("AutoLog journal rules, layout sections, thresholds, and cross-day continuity", async () => {
let fail = 0;
const check = (name, ok, out) => { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) { fail++; console.log(out); } };

// 假插件：日记文件放在内存里，会话列表和 meta 由测试给
// opts.missingJournal 让今天的日记一开始不存在；opts.template 给「日记」核心插件的模板
function fakePlugin(journal, list, meta = {}, cfg = {}, opts = {}) {
  const settings = deepMerge(DEFAULTS, cfg);
  const day = dayKeyToday(settings);
  const file = { path: `日记/${day}.md`, extension: "md" };
  const tpl = opts.template ? { path: opts.template.path, extension: "md" } : null;
  const files = new Map();
  if (!opts.missingJournal) files.set(file.path, file);
  const p = {
    settings, journal, day, files,
    app: {
      vault: {
        getAbstractFileByPath: (path) => files.get(path) || (tpl && path === tpl.path ? tpl : null),
        read: async (f) => (f === tpl ? opts.template.text : p.journal),
        process: async (_f, fn) => { p.journal = fn(p.journal); },
        createFolder: async (path) => { files.set(path, { path }); },
        create: async (path, content) => { const f = { path, extension: "md" }; files.set(path, f); p.journal = content; return f; },
      },
      workspace: { iterateAllLeaves() {} },
      plugins: { plugins: {} },
      internalPlugins: tpl ? {
        getPluginById: (id) => (id === "daily-notes"
          ? { enabled: true, instance: { options: { folder: "日记", format: "YYYY_MM_DD", template: tpl.path } } }
          : id === "templates" ? { enabled: true, instance: { options: { dateFormat: "YYYY-MM-DD", timeFormat: "HH:mm" } } } : null),
      } : undefined,
    },
    ensureNoteFile: async (path, content = "") => {
      const f = p.app.vault.getAbstractFileByPath(path) || await p.app.vault.create(path, content);
      return { path, file: f };
    },
    usage: { summary: () => ({ list }), meta: new Map(Object.entries(meta)), archived: new Set(), archivedClaude: new Set() },
    saveSettings: async () => {},
    refreshUI() {},
    scanNow: async () => {},
  };
  return p;
}
const nowSegs = (min) => { const m = dayMinute(Date.now(), DEFAULTS); return [[m - min, m]]; };

{
  const { AgentUsage } = await import("../src/tracking/readers.js");
  const p = fakePlugin("手写备注 [[保留]]\n", [], {}, { autoLogGranularity: "round", autoLogDetail: "detailed", autoLogProvider: "api", autoLogApiUrl: "" });
  const u = p.usage = new AgentUsage({ cfg: p.settings, settings: p.settings });
  const start = startOfDay(Date.now(), p.settings) + 60 * 60000;
  const ingest = (sid, row) => u.ingestJsonl(JSON.stringify({ sessionId: sid, ...row }), u.ensureFile(sid + ".jsonl", "claude"), new Set());
  function turn(sid, n, parent = "") {
    const timestamp = new Date(start + n * 60000).toISOString();
    ingest(sid, { type: "user", uuid: "u" + n, timestamp, message: { content: "请求" + n },
      ...(parent && { forkedFrom: { sessionId: parent, messageUuid: "origin" } }) });
    ingest(sid, { type: "assistant", timestamp, message: { id: "a" + n, stop_reason: "end_turn",
      usage: { output_tokens: 7 }, content: [{ type: "text", text: "回答" + n }] } });
  }
  turn("leaf", 35);
  ingest("leaf", { type: "derived-from", v: 1, sessions: [{ type: "claude_code_session", id: "middle", via: "fork" }] });
  turn("middle", 1, "root");
  turn("middle", 15, "root");
  turn("root", 1);
  u.applyClaudeDesktop();
  const al = new AutoLog(p);
  al.nowMin = () => 96;
  await al.run({ fallback: true });
  assert.deepEqual(Object.keys(p.settings.autoLogState[p.day]), ["root"], p.journal);
  assert.match(p.journal, /DOING/);
  assert.deepEqual(p.journal.match(/回答\d+/g), ["回答35", "回答15", "回答1"]);
  assert.equal(u.summary(p.day).out, 21);
  assert.equal(u.meta.get("root").rounds.length, 1);
  const sync = new JournalSync(p);
  assert.deepEqual(sync.daySegmentsForSession("root").segs, [[61, 62], [75, 76], [95, 96]]);
  turn("leaf", 36);
  p.journal = sync.results(p.journal);
  assert.match(p.journal, /第4轮：回答36/);
  await al.run({ fallback: true });
  assert.deepEqual(p.journal.match(/回答\d+/g), ["回答36", "回答35", "回答15", "回答1"]);
  turn("late", 23, "middle");
  await al.run({ fallback: true });
  p.journal = sync.results(p.journal);
  assert.deepEqual(p.journal.match(/回答\d+/g)?.sort(), ["回答1", "回答15", "回答23", "回答35", "回答36"]);
  assert.ok(p.journal.includes(J.turnMarker("leaf", 2)));
  assert.ok(p.journal.includes("手写备注 [[保留]]"));
  const { buildGroupTableRows } = await import("../src/journal/ai-records.js");
  const lines = p.journal.split("\n");
  const line = lines.findIndex(s => s.includes("回答36"));
  const [record] = buildGroupTableRows({ line: lines.findIndex(s => s.includes("DOING")), records: [line] },
    [{ line, children: [] }], lines, p, { includeTime: true });
  assert.equal(record.round, 4);
  assert.equal(record.startedAt, start + 36 * 60000);
  const { journalSessions } = await import("../src/journal/session-state.js");
  turn("missing", 37, "orphan");
  turn("cycle1", 38, "cycle2");
  turn("cycle2", 39, "cycle1");
  turn("remote", 40, "root");
  u.meta.get("remote").remoteHost = "remote";
  turn("background", 41, "root");
  p.jobs = { job: { sessionId: "background", destination: "background" } };
  const rows = journalSessions(p).list(p.day);
  assert.deepEqual(rows.map(r => r.sid).sort(), ["background", "cycle1", "cycle2", "missing", "remote", "root"]);
  assert.equal(rows.find(r => r.sid === "root").out, 35);
  const stale = p.journal.replace("回答36", "</oai-mem-citation>");
  assert.ok(sync.results(stale).includes("第4轮：回答36"), "repair by source, even when the visible and original round differ");
  u.archived.add("root");
  assert.equal(sync.archived("root"), false);
  assert.equal(al.archived().has("root"), false);
  await al.run({ fallback: true });
  assert.notEqual(p.settings.autoLogState[p.day].root.status, "done");
  assert.doesNotMatch(sync.keywords(p.journal), /- DONE 🤖/);
  for (const id of ["middle", "leaf", "late"]) u.archived.add(id);
  assert.ok(sync.archived("root"));
  assert.ok(al.archived().has("root"));
  await al.run({ fallback: true });
  assert.equal(p.settings.autoLogState[p.day].root.status, "done");

  turn("delegate", 42);
  u.meta.get("delegate").isSubagent = true;
  turn("from-delegate", 43, "delegate");
  turn("side", 44);
  u.meta.get("side").isSideQuestion = true;
  turn("from-side", 45, "side");
  turn("undated", 46, "missing");
  delete u.meta.get("undated").rounds[0].at;
  const view = journalSessions(p);
  assert.equal(view.roots.has("from-delegate"), false);
  assert.equal(view.roots.has("from-side"), false);
  assert.deepEqual(view.meta.get("missing").rounds.map(r => r.ask), ["请求46", "请求37"]);
}

for (const wiki of [false, true]) {
  const prefix = name => wiki ? `[[${name}]]` : name;
  const clock = wiki ? "10:00-10:15 " : "";
  const line = name => `- DOING 🤖 ${clock}**${prefix(name)} -> 写稿** ^codex-move\n\t- 手写备注\n`;
  const row = { sid: "moved", agent: "codex", cwd: "D:/workspace/old", assignedProject: { root: "D:/workspace/new", name: "Editorial" } };
  const p = fakePlugin(line("old"), [row], { moved: row }, { recordRules: { projectWikiLink: wiki } });
  const label = J.kwLine(p.journal.split("\n")[0]).body;
  const rec = { blockId: "codex-move", created: true, label, key: J.workKey(label), proj: "old" };
  p.settings.autoLogState = { [p.day]: { moved: rec } };
  const al = new AutoLog(p);
  const sync = () => al.reconcileExecutions(p.day, p.files.values().next().value);
  await sync();
  assert.equal(p.journal, line("Editorial"));
  assert.equal(await sync(), false);
  delete row.assignedProject;
  await sync();
  assert.equal(p.journal, line("old"));
  assert.equal(rec.proj, "old");
  row.assignedProject = { root: "D:/workspace/new", name: "Editorial" };
  p.journal = line("old").replace("写稿", "手改标题");
  rec.key = J.workKey(J.kwLine(p.journal.split("\n")[0]).body);
  assert.equal(await sync(), false);
}

{ // kidBlocks: false 仅关闭子执行折叠，不影响 Codex 移动项目后的标题前缀校正
  const line = (name) => `- DOING 🤖 **${name} -> 写稿** ^codex-move-nokid\n`;
  const row = { sid: "moved-nokid", agent: "codex", cwd: "D:/workspace/old", assignedProject: { root: "D:/workspace/new", name: "Editorial" } };
  const childSid = "child-nokid";
  const p = fakePlugin(
    `${line("old")}- DOING 🤖 **Parent** ^agy-parent-nokid\n`,
    [row, { sid: childSid, agent: "antigravity", title: "Child", segs: nowSegs(2) }],
    { moved: row, "moved-nokid": row, [childSid]: { agent: "antigravity", parentSid: "parent-nokid" } },
    { kidBlocks: false, recordRules: { projectWikiLink: false } },
  );
  const label = J.kwLine(p.journal.split("\n")[0]).body;
  const rec = { blockId: "codex-move-nokid", created: true, label, key: J.workKey(label), proj: "old" };
  p.settings.autoLogState = {
    [p.day]: {
      "moved-nokid": rec,
      "parent-nokid": { blockId: "agy-parent-nokid" },
    },
  };
  const al = new AutoLog(p);
  const file = p.files.values().next().value;
  assert.equal(await al.reconcileExecutions(p.day, file), true);
  assert.ok(p.journal.includes(line("Editorial")), "assigned project prefix updates even with kidBlocks: false");
  assert.equal(p.journal.includes(`<!-- ad-child:${childSid} -->`), false, "child folding stays disabled when kidBlocks: false");
  delete row.assignedProject;
  assert.equal(await al.reconcileExecutions(p.day, file), true);
  assert.ok(p.journal.includes(line("old")), "prefix reverts cleanly with kidBlocks: false");
}

{ // 归并子执行时，既有镜像仍指向完成任务的原块号
  const sid = "child-execution";
  const mirrored = J.makeBlockId("mirrored", "antigravity");
  const p = fakePlugin(`- DOING 🤖 **Parent** ^agy-parent
- DONE 🤖 **Mirrored** ^${mirrored}
`, [{ sid, agent: "antigravity", title: "Child", segs: nowSegs(2) }], {
    [sid]: { agent: "antigravity", parentSid: "parent" },
  });
  p.settings.autoLogState = { [p.day]: {
    parent: { blockId: "agy-parent" },
    mirrored: { blockId: mirrored, projectMirrored: true },
  } };
  const al = new AutoLog(p);
  const file = p.files.values().next().value;
  assert.equal(await al.reconcileExecutions(p.day, file), true);
  assert.ok(p.journal.includes(`<!-- ad-child:${sid} -->`));
  assert.ok(p.journal.includes(`**Mirrored** ^${mirrored}`));
}

{ // 核心日记设置优先于旧文件名，修改后下一次写入就使用新路径
  const p = fakePlugin("", []);
  const dailyNotes = { enabled: true, instance: { options: {} } };
  const day = "2026_11_21";
  p.app.internalPlugins = { getPluginById: (id) => id === "daily-notes" ? dailyNotes : null };
  p.app.plugins.plugins["periodic-notes"] = { settings: { daily: { enabled: true, folder: "周期笔记", format: "YYYYMMDD" } } };
  p.app.vault.getMarkdownFiles = () => [...p.files.values()];
  const al = new AutoLog(p);
  const file = await al.createJournal(day);
  check("core Daily notes defaults create YYYY-MM-DD in the vault root", file?.path === "2026-11-21.md", file);
  dailyNotes.instance.options = { folder: "日记", format: "YYYY_MM_DD" };
  check("changed core settings take effect on the next lookup", al.journalPath(day) === "日记/2026_11_21.md", al.journalPath(day));
  p.settings.journalFormat = "YYYY/MM/DD";
  check("manual format still overrides core format and uses the core folder", al.journalPath(day) === "日记/2026/11/21.md", al.journalPath(day));
  p.settings.journalFormat = "";
  dailyNotes.enabled = false;
  check("disabled core Daily notes falls back to Periodic Notes", al.journalPath(day) === "周期笔记/20261121.md", al.journalPath(day));
}

{ // 门槛 ①：新会话活跃时长门槛可调；没勾的 Agent 不记
  const list = [
    { sid: "a-short", agent: "antigravity", min: 2, segs: nowSegs(2), title: "短会话" },
    { sid: "c-off", agent: "codex", min: 10, segs: nowSegs(10), title: "Codex 会话" },
  ];
  const p = fakePlugin("- TODO 别的\n", list, {}, { autoLogMinMinutes: 1, autoLogAgents: { codex: false } });
  const al = new AutoLog(p);
  let asked = [];
  al.ask = async (items) => { asked = items.map((i) => i.x.sid); return new Map(items.map(({ x }) => [x.sid, { label: "整理会话", summary: "", matchKey: null, done: false, todos: [], skip: false }])); };
  await al.run();
  check("minMinutes=1 lets 2-minute session in; disabled agent skipped", asked.join() === "a-short", asked);
  check("auto item written for antigravity session", /DOING 🤖 \*\*整理会话\*\* \^agy-/.test(p.journal) && p.journal.includes("\t- ⏱ "), p.journal);
}
{ // 默认 1 分钟门槛
  const p = fakePlugin("", [
    { sid: "a-zero", agent: "antigravity", min: 0, segs: nowSegs(0) },
    { sid: "a-one", agent: "antigravity", min: 1, segs: nowSegs(1) },
  ]);
  const al = new AutoLog(p);
  let asked = [];
  al.ask = async (items) => { asked = items.map((i) => i.x.sid); return new Map(); };
  await al.run();
  check("default 1-minute threshold", al.minMinutes === 1 && asked.join() === "a-one", { min: al.minMinutes, asked });
}
{ // 一轮最多问几个会话可调
  const list = [1, 2, 3].map((i) => ({ sid: `s${i}`, agent: "claude", min: 5, segs: nowSegs(5) }));
  const p = fakePlugin("", list, {}, { autoLogBatch: 2 });
  const al = new AutoLog(p);
  let n = 0;
  al.ask = async (items) => { n = items.length; return new Map(); };
  await al.run();
  check("autoLogBatch limits asked sessions", n === 2, n);
}
{ // 门槛 ①：启动后按 autoLogStartDelay 先跑一次；门槛 ②：后台整理也带 fallback
  const p = fakePlugin("", [], {}, { autoLog: true, autoLogStartDelay: 1, autoLogEvery: 20 });
  const al = new AutoLog(p);
  const calls = [];
  al.run = async (o) => { calls.push(o); return { changes: [], asked: 0 }; };
  al.tick();
  check("no run before start delay", calls.length === 0, calls);
  al._born = Date.now() - 61e3;
  al.tick();
  await new Promise((r) => setTimeout(r, 10));
  check("first run after start delay, with fallback", calls.length === 1 && calls[0].fallback === true, calls);
  al.tick();
  await new Promise((r) => setTimeout(r, 10));
  check("then waits a full interval", calls.length === 1, calls);
  p.settings.autoLogFallback = false;
  al._at = Date.now() - 21 * 60e3;
  al.tick();
  await new Promise((r) => setTimeout(r, 10));
  check("fallback follows autoLogFallback", calls.length === 2 && calls[1].fallback === false, calls);
}
{ // 门槛 ③：自动建的条目（无 🔗）也跟着会话切 TOREVIEW / DOING；PAUSED 不动
  const sid = "abcdef12-0000-0000-0000-000000000000";
  const sid2 = "99999999-0000-0000-0000-000000000000";
  const text = "- DOING 10:00 🤖 写测试 ^ad-aaaaaa\n- PAUSED 🤖 另一件 ^ad-bbbbbb\n";
  const p = fakePlugin(text, [], { [sid]: { state: "wait" }, [sid2]: { state: "run" } });
  p.settings.autoLogState = { [p.day]: {
    [sid]: { key: "🤖 写测试", label: "🤖 写测试", blockId: "ad-aaaaaa", status: "doing" },
    [sid2]: { key: "🤖 另一件", label: "🤖 另一件", blockId: "ad-bbbbbb", status: "paused" },
  } };
  const js = new JournalSync(p);
  let out = js.keywords(text);
  check("auto item DOING → TOREVIEW when session waits", out.startsWith("- TOREVIEW 🤖 写测试 ^ad-aaaaaa\n"), out);
  check("PAUSED auto item untouched", out.includes("- PAUSED 🤖 另一件 ^ad-bbbbbb"), out);
  p.usage.meta.get(sid).state = "run";
  out = js.keywords(out);
  check("auto item TOREVIEW → DOING when session runs again", out.startsWith("- DOING 🤖 写测试 ^ad-aaaaaa\n"), out);
  p.settings.autoLogKw = false;
  p.usage.meta.get(sid).state = "wait";
  check("autoLogKw=false leaves it alone", js.keywords(out) === out, js.keywords(out));
}
{ // 完成后保留非 Claude 会话的 🔗 链接
  const sid = "cccccccc-1111-2222-3333-444444444444";
  const p = fakePlugin("", []);
  const al = new AutoLog(p);
  const text = `- DONE 11:00 做事 ^ad-cccccc\n\t- 🔗 Codex：做事 \`${sid}\`\n`;
  const out = al.autoClock(text, "做事", [[60, 120]], "Codex", 0, sid, "ad-cccccc");
  check("completed Codex keeps its session link beside the clock", out.includes("🔗") && out.includes("⏱"), out);
}

{
  const realNow = Date.now;
  const now = new Date(2026, 10, 28, 12, 30, 20).getTime();
  Date.now = () => now;
  try {
    const sid = "11111111-2222-4333-8444-555555555555";
    const cfg = { dayCutoff: 0 };
    const startAt = now - 20 * 60000, lastAt = now - 2 * 60000;
    const startMin = dayMinute(startAt, cfg), lastMin = dayMinute(lastAt, cfg);
    const start = J.clock(startMin), observed = J.clock(lastMin);
    const current = fmtClock(now);
    const x = { sid, agent: "codex", segs: [[startMin, lastMin]] };
    const p = fakePlugin("", [x], { [sid]: { agent: "codex", state: "run", startedAt: startAt, lastAt } }, cfg);
    const al = new AutoLog(p);
    const sync = new JournalSync(p);
    const rec = { key: "沿用原有任务", blockId: "ad-adopted" };
    const raw = `- DOING ${start} 沿用原有任务 ^ad-adopted`;
    const linked = raw + "\n" + J.linkLine("  ", "codex", "沿用原有任务", sid);
    const auto = `- DOING 🤖 ${start}-${observed} 自动记录 ^ad-auto`;
    // Default child scheme (showTimeRange=false): preserves parent clock & writes child - ⏱
    const adopted = al.autoLine(raw, rec, x, "doing").text;
    check("running manual task keeps original timestamp", adopted.startsWith(`- DOING ${start} 沿用原有任务`), adopted);
    const fromLink = sync.keywords(linked);
    check("running linked manual task preserves parent clock and writes clock child",
      fromLink.startsWith(adopted + "\n") && fromLink.includes(`⏱ ${start}–${observed}`), fromLink);
    // Legacy inline scheme (showTimeRange=true): restores inline HH:MM-HH:MM on both auto and manual linked lines
    p.settings.recordRules = { ...p.settings.recordRules, showTimeRange: true };
    const adoptedInline = al.autoLine(raw, rec, x, "doing").text;
    check("legacy inline mode writes start-current on running manual task", adoptedInline.startsWith(`- DOING ${start}-${current} 沿用原有任务`), adoptedInline);
    const running = al.autoLine(auto, { key: "自动记录", blockId: "ad-auto" }, x, "doing").text;
    check("running automatic task advances to the refresh time when showTimeRange=true", running.includes(`🤖 ${start}-${current}`), running);
    p.usage.meta.get(sid).state = "wait";
    const stopped = sync.keywords(fromLink);
    check("legacy inline mode writes last actual event range when stopped",
      stopped.startsWith(`- TOREVIEW ${start}-${observed} 沿用原有任务`), stopped);
    p.settings.autoLogState = { [p.day]: { [sid]: { key: "🤖 自动记录", blockId: "ad-auto", label: "🤖 自动记录", status: "doing" } } };
    p.journal = sync.keywords(running);
    await al.run();
    check("manual logging preserves a recently stopped record and its observed time range",
      p.journal.startsWith(`- TOREVIEW 🤖 ${start}-${observed} 自动记录`), p.journal);
  } finally {
    Date.now = realNow;
  }
}


{ // 已有相同的完成时段行时，保留会话链接且不重复追加时段
  const al = new AutoLog(fakePlugin("", []));
  const sid = "cccccccc-1111-2222-3333-444444444444";
  const first = al.autoClock(`- DONE 做事 ^ad-cccccc\n\t- 🔗 Codex：做事 \`${sid}\`\n`, "做事", [[60, 120]], "Codex", 0, sid, "ad-cccccc");
  const again = al.autoClock(first + `\t- 🔗 Codex：做事 \`${sid}\`\n`, "做事", [[60, 120]], "Codex", 0, sid, "ad-cccccc");
  check("unchanged completed clock preserves the session link", again.includes("🔗") && (again.match(/⏱/g) || []).length === 1, again);
}


{ // 自定义模型传 CLI 别名，不把内部 ID 传过去
  const plugin = { settings: deepMerge(DEFAULTS, {}), modelById: (id) => id === "custom-test" ? { cli: "real-alias" } : null };
  check("custom Claude model resolves CLI alias", resolveCliModel(plugin, "claude", "custom-test") === "real-alias");
  const args = codexCliArgs(plugin, {model:"custom-test",effort:"medium"});
  check("Codex delegation uses chosen custom model, effort and sandbox", args.includes("real-alias") && args.includes('model_reasoning_effort="medium"') && args.includes("workspace-write"), args);
}
{ // 不是只测试 tick 的参数：实际启动失败时也要兜底建项
  const x = {sid:"fallback-test",agent:"codex",min:5,segs:nowSegs(5),title:"修复配置"};
  const p = fakePlugin("", [x], {}, {autoLogProvider:"codex",autoLogPath:"/nonexistent/agent-deck-test-cli"});
  const al = new AutoLog(p);
  const r = await al.run({fallback:true});
  check("CLI failure falls back to title and reports error", /- DOING 🤖 \*\*修复配置\*\*/.test(p.journal) && p.journal.includes("\t- ⏱ ") && !!r.error, {journal:p.journal,error:r.error});
}
{ // 归档时长不足也建项，并且最终直接 DONE
  const x = {sid:"archive-short",agent:"antigravity",min:1,segs:nowSegs(1)};
  const p = fakePlugin("", [x]); p.usage.archived.add(x.sid);
  const al = new AutoLog(p);
  al.ask = async () => new Map([[x.sid,{label:"归档测试",todos:[]}]]);
  await al.run();
  check("archived short session bypasses threshold and records DONE", /- DONE 🤖 \*\*归档测试\*\*/.test(p.journal) && p.journal.includes("⏱"), p.journal);
}
{ // 今天的日记还没有：按「日记」核心插件的模板建一篇，再照常写入；新默认值也跟着走
  check("automatic session recording is on by default", DEFAULTS.autoLog === true, DEFAULTS.autoLog);
  check("scan interval defaults to 30 seconds", DEFAULTS.pollSeconds === 30, DEFAULTS.pollSeconds);
  const tpl = { path: "模板/日记模板.md", text: "# {{title}}\n\n日期：{{date:YYYY/MM/DD}} {{time:HH:mm}}\n" };
  const x = { sid: "create-journal", agent: "codex", min: 6, segs: nowSegs(6), title: "建日记" };
  const p = fakePlugin("", [x], {}, {}, { missingJournal: true, template: tpl });
  const al = new AutoLog(p);
  al.ask = async (items) => new Map(items.map(({ x: s }) => [s.sid, { label: "新建日记", todos: [] }]));
  const r = await al.run();
  const created = p.files.get(`日记/${p.day}.md`);
  check("missing journal is created as a note", !!created, [...p.files.keys()]);
  check("created journal carries the daily-note template with variables filled in",
    p.journal.startsWith(`# ${p.day}\n\n日期：`) && /^日期：\d{4}\/\d\d\/\d\d \d\d:\d\d$/m.test(p.journal) && !p.journal.includes("{{"), p.journal);
  check("created journal then receives the session block", /DOING 🤖 \*\*新建日记\*\*/.test(p.journal) && p.journal.includes("\t- ⏱ ") && !r.error, { journal: p.journal, error: r.error });
}
{ // 没配日记模板时建空笔记，分区骨架由 placeBlock 生成
  const x = { sid: "create-empty", agent: "codex", min: 6, segs: nowSegs(6), title: "空模板" };
  const p = fakePlugin("", [x], {}, {}, { missingJournal: true });
  const al = new AutoLog(p);
  al.ask = async (items) => new Map(items.map(({ x: s }) => [s.sid, { label: "空模板建日记", todos: [] }]));
  const r = await al.run();
  check("journal created without a template gets the built-in layout and the record",
    p.journal.includes("## 正在做") && /DOING 🤖 .*空模板建日记/.test(p.journal) && !r.error, { journal: p.journal.slice(0, 400), error: r.error });
}
{ // 轮次窗口：第一次接入只取最近 N 轮，之后只取当天产生的轮次
  const now = Date.now(), old = now - 3 * 86400e3;
  const r = (n, at) => ({ n, at, ask: `问${n}`, said: `答${n}` });
  const rounds = [r(1, old), r(2, old), r(3, now)];
  check("first sight keeps only the latest N rounds", trackedRounds(rounds, { first: true, max: 2 }).map((x) => x.n).join() === "2,3");
  const since = startOfDay(Date.now(), DEFAULTS);
  check("afterwards only rounds produced today are tracked", trackedRounds(rounds, { since }).map((x) => x.n).join() === "3");
  check("rounds without a timestamp survive the day filter", trackedRounds([{ n: 1 }, r(2, old)], { since }).length === 1);
}
{ // 第一次接入一个有很多历史的会话：只补最近 autoLogFirstRounds 轮；之后再跑只追加当天的
  const now = Date.now(), old = now - 3 * 86400e3;
  const rounds = [];
  for (let i = 1; i <= 25; i++) rounds.push({ n: i, at: i <= 15 ? old : now, ask: `需求${i}`, said: `结论${i}` });
  const x = { sid: "window-first", agent: "codex", min: 30, segs: nowSegs(30), title: "老会话" };
  const p = fakePlugin("", [x], { "window-first": { agent: "codex", state: "wait", rounds, lastText: "结论25" } });
  const al = new AutoLog(p);
  al.ask = async (items) => new Map(items.map(({ x: s }) => [s.sid, { label: "历史会话", todos: [] }]));
  await al.run();
  const marks = (text) => [...text.matchAll(/<!-- ad-turn:[^:]+:(\d+) -->/g)].map((m) => +m[1]);
  check("first sight backfills only the latest 10 rounds", marks(p.journal).length === 10 && Math.min(...marks(p.journal)) === 16 && Math.max(...marks(p.journal)) === 25, marks(p.journal));
  check("first sight is remembered per session", !!p.settings.autoLogSeen["window-first"], p.settings.autoLogSeen);
  p.usage.meta.get("window-first").rounds.push({ n: 26, at: Date.now(), ask: "需求26", said: "结论26" });
  await al.run();
  check("later passes only add today's new round", marks(p.journal).length === 11 && marks(p.journal).includes(26) && !marks(p.journal).includes(15), marks(p.journal));
}
{ // 🔗 绑定的会话遵守同一窗口：见过之后旧轮次不再写进来
  const now = Date.now(), old = now - 2 * 86400e3;
  const rounds = Array.from({ length: 12 }, (_, i) => ({ n: i + 1, at: i < 8 ? old : now, ask: `问${i + 1}`, said: `答${i + 1}` }));
  const sid = "11111111-2222-3333-4444-555555555555";
  const make = (list = rounds) => fakePlugin("", [], { [sid]: { agent: "codex", state: "wait", rounds: list } });
  const text = `- TOREVIEW 任务\n\t- 🔗 [Codex](codex://threads/${sid})\n`;
  const marks = (out) => [...out.matchAll(/<!-- ad-turn:[^:]+:(\d+) -->/g)].map((m) => +m[1]);
  const p1 = make();
  const js1 = new JournalSync(p1);
  const first = js1.results(text);
  check("linked session on first sight keeps the latest 10 rounds", marks(first).length === 10 && Math.min(...marks(first)) === 3, marks(first));
  p1.usage.meta.get(sid).rounds.push({ n: 13, at: Date.now(), ask: "问13", said: "答13" });
  const again = js1.results(first);
  check("linked session afterwards appends today's new round only", marks(again).length === 11 && marks(again).includes(13) && !marks(again).includes(2), marks(again));
  const p2 = make(rounds.slice(0, 12));
  p2.settings.autoLogSeen = { [sid]: Date.now() };
  const seen = new JournalSync(p2).results(text);
  check("a seen linked session gets today's rounds only", marks(seen).sort((a, b) => a - b).join() === "9,10,11,12", marks(seen));
}
{ // 没有会话可记时不去建当天的日记
  const p = fakePlugin("", [], {}, {}, { missingJournal: true });
  const r = await new AutoLog(p).run();
  check("no sessions means no journal is created", p.files.size === 0 && !r.error, [...p.files.keys()]);
}
{
  const sid = "record-kept-after-cutoff-change";
  const p = fakePlugin("", []);
  p.settings.autoLogState = { "2026_11_21": { [sid]: { key: "已经写好的记录" } } };
  const al = new AutoLog(p);
  check("a cutoff change keeps an existing session on its original note in either direction",
    al.originDayOf({ sid, agent: "codex" }, "2026_11_20") === "2026_11_21", p.settings.autoLogState);
}
{ // 强制格式校验：DOING / PAUSED / DONE 均保持「状态 + 🤖 + 开始时间-最后时间 + 总结标题」，并自动浓缩路径/链接前缀
  const fs = await import("node:fs");
  const manifest = JSON.parse(fs.readFileSync(new URL("../manifest.json", import.meta.url), "utf8"));
  check("manifest description obeys Obsidian review rules (no 'Obsidian', <=250 chars, ends with '.')", !/obsidian/i.test(manifest.description) && manifest.description.endsWith(".") && manifest.description.length <= 250, manifest.description);
  const x = { sid: "fmt-check", agent: "codex", min: 8, segs: [[600, 625]], title: "请帮我克隆 https://github.com/Anarcadia/chuanhugpt，位置在 /Users/chenchen/claude" };
  const p = fakePlugin("", [x], {}, { autoLogProvider: "codex", autoLogPath: "/nonexistent/agent-deck-test-cli" });
  const al = new AutoLog(p);
  al.nowMin = () => 700;
  await al.run({ fallback: true });
  check("PAUSED auto record includes 🤖 + ⏱ child clock + summarized title", /- PAUSED 🤖 \*\*克隆 chuanhugpt\*\* \^codex-/.test(p.journal) && p.journal.includes("\t- ⏱ 10:00–10:25"), p.journal);
}


{ // 后台实时写回同样使用所选详细程度，不能只在首次建项生效
  const sid = "detail-sync";
  const p = fakePlugin("",[],{[sid]:{agent:"codex",state:"wait",rounds:[{n:1,ask:"最初要求",said:"完成基础功能。"},{n:2,ask:"追加的用户要求",said:"完成新增配置。"}]}});
  p.settings.autoLogState={[p.day]:{[sid]:{key:"任务",blockId:"ad-detail",status:"doing"}}};
  const js = new JournalSync(p);
  const text = "- DOING 任务 ^ad-detail\n";
  let out = js.results(text);
  // 默认每轮保存结论，简略模式只保留最近提问；显示策略不影响写回。
  check("default live sync combines each task and conclusion", out.includes("**任务**：追加的用户要求；**结论**：完成新增配置。") && !out.includes("❓") && out.includes("最初要求") && (out.match(/^\t- 第\d+轮：/gm)||[]).length===2,out);
  p.settings.autoLogDetail="detailed"; p.settings.autoLogGranularity="round";
  out=js.results(text);
  check("live sync honors detailed setting", out.includes("❓ 第2轮：追加的用户要求"),out);
}


{ // 总开关关闭后所有后台写入停止，手动整理保留。
  const x={sid:"master-switch",agent:"codex",min:5,segs:nowSegs(5),title:"总开关测试"};
  const p=fakePlugin("",[x],{}, {autoLog:true,journalAutoWrite:false});
  const al=new AutoLog(p); let asked=0;
  al.ask=async()=>{asked++;return new Map([[x.sid,{label:"验证手动整理",todos:[]}]]);};
  await al.run();
  check("master off prevents automatic naming and journal writes",asked===0&&p.journal==="");
  al._born=Date.now()-10*60e3;al.tick();
  check("master off also prevents the timer",asked===0);
  const js=new JournalSync(p);let viewed=0;js.openViews=()=>{viewed++;return [];};
  await js.run({force:true});
  check("master off stops live result and keyword synchronization",viewed===0);
  await al.logNow();
  check("explicit manual organize still works when automatic writing is disabled",asked===1&&p.journal.includes("验证手动整理"),p.journal);
}


{ // 每轮记录和详细程度互相独立；停止模式等到暂停才写。
  const sid="grain-sync", rounds=[{n:1,ask:"用户要求一",said:"完成基础功能。"},{n:2,ask:"用户要求二",said:"完成新增配置。"}];
  const p=fakePlugin("",[],{[sid]:{agent:"codex",state:"wait",rounds}},{autoLogGranularity:"round"});
  p.settings.autoLogState={[p.day]:{[sid]:{key:"任务",blockId:"ad-grain",status:"doing"}}};
  const js=new JournalSync(p), text="- DOING 任务 ^ad-grain\n";
  let out=js.results(text);
  check("round granularity keeps each task and conclusion in one paragraph",(out.match(/^\t- 第\d+轮：/gm)||[]).length===2&&!out.includes("❓")&&out.includes("**任务**：用户要求一；**结论**：完成基础功能。"),out);
  p.settings.autoLogGranularity="paused";
  check("paused granularity does not write while merely waiting for user",js.results(text)===text);
  p.settings.autoLogState[p.day][sid].status="paused";
  check("paused granularity writes after inactivity pause",js.results(text).includes("完成新增配置"));
}

{ // 只有够数量才调用模型，成功后保存滚动总结；失败不删原记录。
  const fs=await import("node:fs"), os=await import("node:os"), path=await import("node:path");
  const { writeMockNodeBin } = await import("./helpers/mock-cli.mjs");
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),"ad-merge-test-")), bin=writeMockNodeBin(dir,"model",`process.stdin.resume();process.stdin.on("end",()=>console.log(JSON.stringify({result:"完成基础功能，新增配置；发布仍待验证。"})));\n`);
  try {
    const p=fakePlugin("手写内容",[],{},{autoLogGranularity:"round",autoLogMerge:true,autoLogMergeThreshold:2,autoLogPath:bin});
    const js=new JournalSync(p);let refreshed=0;js.run=async()=>{refreshed++;};
    const rounds=[{n:1,said:"完成基础功能。",doneAt:Date.now()},{n:2,said:"新增配置，待发布。",doneAt:Date.now()}];
    await js.queueMerge("merge",rounds.slice(0,1));
    check("merge below threshold does not call or store summary",refreshed===0&&!p.settings.autoLogSummaries[p.day]);
    await js.queueMerge("merge",rounds);
    const summary=p.settings.autoLogSummaries[p.day]?.merge;
    check("merge stores successful summary and refreshes journal",summary?.through===2&&summary.text.includes("待验证")&&refreshed===1,summary);
    js._mergeAt.clear();await js.queueMerge("merge",rounds);
    check("already summarized rounds do not trigger another merge",refreshed===1);
    js._mergeAt.clear();await js.queueMerge("merge",[...rounds,{n:3,said:"验证完成。"},{n:4,said:"发布完成。"}]);
    check("subsequent merge rolls prior summary forward",p.settings.autoLogSummaries[p.day].merge.through===4&&refreshed===2);
    p.settings.autoLogPath=path.join(dir,"missing");
    await js.queueMerge("failed",rounds);
    check("failed merge preserves journal and does not save replacement",!p.settings.autoLogSummaries[p.day].failed&&p.journal==="手写内容");
    p.settings.journalAutoWrite=false;
    await js.queueMerge("off",rounds);
    check("master off also stops automatic merging",!p.settings.autoLogSummaries[p.day].off&&refreshed===2);
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
}

{ // 合并保留本任务 AI 轮次，保留待办、手写内容与更深层子任务。
  const J=await import("../src/journal/index.js");
  const text="- DOING 任务 ^ad-merge1\n\t- 💬 完成第一轮。\n\t- 💬 第2轮：完成第二轮。\n\t- ❓ 第2轮：用户追问\n\t- TODO 手动待办\n\t- 手写备注\n\t- 子任务\n\t\t- 💬 第2轮：子任务自己的记录\n";
  const args={blockId:"ad-merge1",detail:"brief",granularity:"round",compact:{through:2,text:"完成基础功能，新增配置；发布仍待验证。"},rounds:[{n:1,said:"完成第一轮。"},{n:2,said:"完成第二轮。"},{n:3,said:"完成第三轮。"}]};
  const out=J.syncSessionEntry(text,args).text;
  check("compaction retains summary, later turns and manual content",out.includes("累计总结：完成基础功能，新增配置；发布仍待验证。")&&out.includes("第3轮：**任务**：任务；**结论**：完成第三轮。")&&out.includes("完成第二轮")&&out.includes("用户追问")&&out.includes("TODO 手动待办")&&out.includes("手写备注")&&out.includes("子任务自己的记录"),out);
  check("compaction is idempotent",J.syncSessionEntry(out,args).text===out);
}

{ // 客户端归档是明确完成动作；多会话须全部归档。
  const sid = "11111111-2222-3333-4444-555555555555", other = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
  const link = id => `\t- 🔗 [Codex](codex://threads/${id})`;
  const p = fakePlugin("", [], {}); p.usage.archived.add(sid);
  const sync = new JournalSync(p);
  check("archived manually paused task becomes DONE", sync.keywords(`- PAUSED 任务 ^ad-done\n${link(sid)}`).startsWith("- DONE"));
  check("one archived session cannot complete a multi-session task", !sync.keywords(`- DOING 任务 ^ad-multi\n${link(sid)}\n${link(other)}`).startsWith("- DONE"));
  const al = new AutoLog(p), st = { [sid]: {blockId:"ad-multi"}, [other]:{blockId:"ad-multi"} };
  check("automatic log also waits for all sessions to archive", !al.allArchived(st,sid,st[sid],p.usage.archived));
  p.usage.archived.add(other);
  check("all archived sessions complete their shared task", sync.keywords(`- PAUSED 任务 ^ad-multi\n${link(sid)}\n${link(other)}`).startsWith("- DONE") && al.allArchived(st,sid,st[sid],p.usage.archived));
}

{ // 新记录落进 AI 区域之内，不会跑到用户笔记下面
  const region = ['---', '', '## 进行中', '### DOING', '- DOING 老记录 ^ad-a', '', '---', '', '我的笔记', ''].join('\n');
  const p = fakePlugin(region, []);
  const out = new AutoLog(p).placeBlock(region, ['- DOING 🤖 新记录 ^ad-b']);
  check('a new auto record lands inside the AI region', out.indexOf('新记录') < out.indexOf('我的笔记') && out.indexOf('## 进行中') < out.indexOf('新记录'), out);
  check('and stays attached to the band', readJournalLayout(out).sections.active.text.includes('- DOING 老记录 ^ad-a\n- DOING 🤖 新记录 ^ad-b'), out);

  // 还没有区域时，顺手在末尾开一个区域：用户写在上面，记录在里面
  const plain = '- TODO 手写\n';
  const opened = new AutoLog(fakePlugin(plain, [])).placeBlock(plain, ['- DOING 🤖 新记录 ^ad-b']);
  check('without a region one is opened around the record', opened.startsWith(plain) && readJournalLayout(opened).sections.active.text.includes('新记录') && !readJournalLayout(opened).sections.todo.text.includes('手写'), opened);

  // 区域里只有「已完成」时，先补一个「进行中」，别把 DOING 记到已完成下面
  const doneOnly = ['---', '', '## 已完成', '- DONE 旧的 ^ad-old', '', '---', '', '我的笔记', ''].join('\n');
  const withActive = new AutoLog(fakePlugin(doneOnly, [])).placeBlock(doneOnly, ['- DOING 🤖 新记录 ^ad-b']);
  check('a finished-only region gains an active band', withActive.indexOf('## 正在做') < withActive.indexOf('## 已完成') && withActive.indexOf('新记录') < withActive.indexOf('我的笔记'), withActive);

  // 有区域时不再把放置交给 done-to-top：它的分区在区域上面，会把记录放到框外
  const framed = ['---', '', '## 进行中', '### DOING', '- DOING 老记录 ^ad-a', '', '---', '', '我的笔记', ''].join('\n');
  const p2 = fakePlugin(framed, []);
  let asked = false;
  p2.app.plugins.plugins = { 'done-to-top': { core: { addBlock: (text) => { asked = true; return '- DOING 新记录 ^ad-b\n' + text; } } } };
  const out2 = new AutoLog(p2).placeBlock(framed, ['- DOING 新记录 ^ad-b']);
  check('a framed journal never hands placement to done-to-top', !asked && out2.indexOf('## 进行中') < out2.indexOf('新记录') && out2.indexOf('新记录') < out2.indexOf('我的笔记'), out2);

  // 没有区域时建立自有分区，避免新记录落到框外
  const bare = '- DONE 旧的 ^ad-old\n';
  const p3 = fakePlugin(bare, []);
  p3.app.plugins.plugins = { 'done-to-top': { core: { addBlock: (text) => '- DOING 新记录 ^ad-b\n' + text } } };
  const initialized = new AutoLog(p3).placeBlock(bare, ['- DOING 新记录 ^ad-b']);
  check('without a region new records use an owned frame', initialized.startsWith(bare) && readJournalLayout(initialized).sections.active.text.includes('新记录'));
}

{ // 没有分割线时，自动记录顺手把「进行中」上的分割线补上
  const unframed = '## 进行中\n- DOING 老记录 ^ad-a\n';
  const out = new AutoLog(fakePlugin(unframed, [])).placeBlock(unframed, ['- DOING 🤖 新记录 ^ad-b']);
  check('auto logging keeps unbounded notes outside the new frame', out.startsWith(unframed) && readJournalLayout(out).sections.active.text.includes('新记录') && !readJournalLayout(out).sections.active.text.includes('老记录'), out);
}

{
  const { planJournal, renderJournal } = await import('../src/journal/organize.js');
  const { readJournalLayout } = await import('../src/journal/layout.js');
  const layout={order:['notes','done','active'],titles:{done:'Completed',active:'In progress',notes:'Personal notes'}};
  const base=renderJournal(planJournal('- DONE Existing ^ad-done\n- DOING Running ^ad-running\n\nPersonal text\n',{layout}));
  const next=new AutoLog(fakePlugin(base,[])).placeBlock(base,['- DOING New task ^ad-new','  - 💬 Keep this result']);
  const parsed=readJournalLayout(next);
  check('new auto logs stay inside the custom active section',parsed.sections.active.text.includes('New task')&&!parsed.sections.notes.text.includes('New task'));
  check('custom headings survive auto logging',!next.includes('## 进行中')&&next.includes('## In progress'));
  check('custom auto logging preserves personal notes',parsed.sections.notes.text==='Personal text');
  check('custom auto logging remains organizeable',renderJournal(planJournal(renderJournal(planJournal(next))))===renderJournal(planJournal(next)));
}

{ // 模型仍在运行时，用户和另一个 Agent 的新内容必须保留。
  const x = { sid: "model-wait", agent: "codex", min: 5, segs: nowSegs(5), title: "异步整理" };
  const p = fakePlugin("- TODO 手写原文\n", [x]);
  const al = new AutoLog(p);
  al.ask = async () => {
    p.journal += "- TODO 用户刚输入的日记\n- DOING 另一个 Agent ^ad-other\n\t- 💬 另一个 Agent 刚回传\n";
    return new Map([[x.sid, { label: "异步整理", summary: "完成", todos: [], skip: false }]]);
  };
  await al.run();
  check("model waits preserve new user input and other agents' records", p.journal.includes("用户刚输入的日记") && p.journal.includes("另一个 Agent 刚回传") && p.journal.includes("异步整理"), p.journal);
}

{ // 自动整理也不能打断中文输入法组字。
  const p = fakePlugin("- TODO 原文\n", []);
  const al = new AutoLog(p);
  al.viewFor = () => ({ editor: { cm: { composing: true }, getValue: () => p.journal, transaction() { throw new Error("must not interrupt IME"); } } });
  check("AI organization skips writes while IME is composing", await al.write({}, p.journal, p.journal + "- AI 记录\n") === false);
}


{ // 命名调用同时给出英文短名，新 ID 使用语义短名，之后改标题不换号。
  const x={sid:'semantic-auto',agent:'antigravity',min:5,segs:nowSegs(5),title:'整理日志'};
  const p=fakePlugin('',[x]);const al=new AutoLog(p);
  al.ask=async()=>new Map([[x.sid,{label:'整理日志',slug:'journal-cleanup',summary:'',matchKey:null,skip:false}]]);
  await al.run();
  const {makeBlockId}=await import('../src/journal/index.js');
  const id=makeBlockId(x.sid,x.agent,'journal-cleanup');
  check('auto naming produces an agent/task/suffix ID',p.journal.includes('^'+id),p.journal);
  p.journal=p.journal.replace('整理日志','改过的标题');await al.run();
  check('renaming an automatic entry preserves its ID',p.journal.includes('^'+id),p.journal);
}

{
  const base = '- DONE 区外的 AI 条目 ^ad-outside\n\n';
  const next = base + '---\n## 正在做\n---\n';
  const p = fakePlugin(base, []);
  const al = new AutoLog(p);
  await al.write({ path: 'journal.md' }, base, next, { cleanup: false });
  check('prepared layout writes preserve outside identifiers and whitespace', p.journal === next, p.journal);
}
{ // 归档触发 DONE 时，结束时间按最后一次对话结束时间为准（不是归档操作时间）
  const sid1 = "11111111-1111-1111-1111-111111111111";
  const sid2 = "22222222-2222-2222-2222-222222222222";
  const baseDate = new Date();
  baseDate.setHours(10, 0, 0, 0);
  const tEnd1 = baseDate.getTime() + 12 * 60000; // 10:12
  const tEnd2 = baseDate.getTime() + 28 * 60000; // 10:28
  const p = fakePlugin("", [
    { sid: sid1, agent: "claude", segs: [[600, 612]] },
    { sid: sid2, agent: "codex", segs: [[612, 628]] },
  ], {
    [sid1]: { agent: "claude", state: "wait", lastAt: tEnd1 },
    [sid2]: { agent: "codex", state: "wait", lastAt: tEnd2 },
  }, { dayCutoff: 0 });
  p.usage.archivedClaude.add(sid1);
  p.usage.archived.add(sid2);
  const js = new JournalSync(p);
  const multiNote = `- DOING 🤖 10:00-10:12 联合任务 ^ad-multi\n\t- 🔗 [Codex](codex://threads/${sid2})\n\t- 🔗 [Claude](claude://resume?session=${sid1})\n`;
  const multiOut = js.keywords(multiNote);
  check("multi-session archive uses latest conversation end time instead of bottom link or archive time", multiOut.includes("- DONE 🤖 联合任务") && multiOut.includes("\t- ⏱ 10:00–10:28"), multiOut);

  p.settings.recordRules = { ...p.settings.recordRules, showTimeRange: true };
  const al = new AutoLog(p);
  const pastNote = "- PAUSED 🤖 10:00-10:05 跨天归档 ^ad-past\n";
  const res = al.autoLine(pastNote, { key: "跨天归档", blockId: "ad-past", slug: "past" }, { sid: sid1, agent: "claude", segs: [] }, "done");
  check("autolog archive falls back to meta lastAt instead of stale p.until", res.text.startsWith("- DONE 🤖 10:00-10:12 跨天归档 ^ad-past"), res.text);
}

{ // 与螺旋日程同一套会话计时：真实会话分段与多会话并集决定 ⏱，绝不因用户标 DONE 或延后归档拉长时长
  const sidA = "aaaa1111-1111-1111-1111-111111111111";
  const sidB = "bbbb2222-2222-2222-2222-222222222222";
  const p = fakePlugin("", [
    { sid: sidA, agent: "claude", min: 20, segs: [[600, 620]], out: 1000, fresh: 200 }, // 10:00-10:20
    { sid: sidB, agent: "codex", min: 20, segs: [[610, 630]], out: 500, fresh: 0 },    // 10:10-10:30 (10m overlap -> 30m union)
  ], {
    // 模拟 5 小时后才归档/点 DONE（lastAt 被外部刷新到 15:40），仍应只记 10:00–10:30 · 共 30m
    [sidA]: { agent: "claude", state: "wait", lastAt: Date.now() },
    [sidB]: { agent: "codex", state: "wait", lastAt: Date.now() },
  }, { dayCutoff: 0 });
  p.usage.archivedClaude.add(sidA);
  p.usage.archived.add(sidB);
  const js = new JournalSync(p);
  const note = `- DOING 🤖 统一计时 ^ad-u1\n\t- 🔗 [Claude](claude://resume?session=${sidA})\n\t- 🔗 [Codex](codex://threads/${sidB})\n`;
  const tFinish = Date.now();
  const finished = js.keywords(note, null, { now: tFinish });
  const finishedCleaned = js.keywords(finished, null, { now: tFinish + J.DONE_CLEANUP_GRACE_MS + 1000 });
  check("finish unions multi-session segs and ignores late archive time",
    finished.includes("- DONE 🤖 统一计时 ^ad-u1\n")
      && finishedCleaned.includes("- DONE 🤖 统一计时\n")
      && finished.includes("⏱ 10:00–10:30 · 共 30m · 2k tok · Claude / Codex"),
    finished
  );

  // 用户手动标 DONE 的 AutoLog 条目同样写出按 AI_IDLE=5 汇总的 ⏱
  const sidM = "manual-done-seg";
  const pm = fakePlugin("- DONE **手动点完成** ^codex-mandone\n", [{ sid: sidM, agent: "codex", min: 15, segs: [[660, 675]], out: 400, fresh: 0 }], {
    [sidM]: { agent: "codex", state: "wait", lastAt: Date.now() },
  }, { dayCutoff: 0 });
  pm.settings.autoLogState = { [pm.day]: { [sidM]: { key: "**手动点完成**", label: "**手动点完成**", blockId: "codex-mandone", agent: "codex", status: "doing" } } };
  await new AutoLog(pm).run();
  check("manual DONE AutoLog entry keeps DONE keyword and writes exact session segs to ⏱",
    pm.journal.includes("- DONE **手动点完成**") && pm.journal.includes("\t- ⏱ 11:00–11:15 · 共 15m · 400 tok · Codex"),
    pm.journal
  );
}

{ // 口语过滤 & 跨零点会话保留在前一天位置，过了零点的新会话去新一天
  const { condenseUserPrompt } = await import("../src/core/prompt-text.js");
  const { dayKey } = await import("../src/constants.js");
  const condensed = condenseUserPrompt("那个，就是说麻烦你帮我看一下，嗯，为什么 npm run build 会报错，谢谢！");
  check("condenseUserPrompt strips spoken filler while keeping core task", !/那个|就是说|谢谢|麻烦你/.test(condensed) && condensed.includes("npm run build"), condensed);

  const cfg = deepMerge(DEFAULTS, { dayCutoff: 0 });
  const midnight = startOfDay(Date.now(), cfg);
  const now = midnight + 20 * 60000;
  const yMs = midnight - 20 * 60000;
  const today = dayKey(now, cfg), yesterday = dayKey(yMs, cfg);
  const files = { [`日记/${today}.md`]: "", [`日记/${yesterday}.md`]: "- DOING 🤖 23:40-23:55 跨夜任务 ^ad-cross\n" };
  const crossSid = "cross-midnight-1", freshSid = "after-midnight-2";
  const meta = new Map([
    [crossSid, { agent: "codex", startedAt: yMs, lastAt: midnight + 10 * 60000, state: "wait", rounds: [{ n: 1, ask: "昨天开始" }, { n: 2, ask: "嗯，那个继续排查构建", said: "已完成跨夜构建验证。" }] }],
    [freshSid, { agent: "codex", startedAt: midnight + 15 * 60000, lastAt: now, state: "run" }],
  ]);
  const summaryMap = {
    [yesterday]: { list: [{ sid: crossSid, agent: "codex", min: 15, segs: [[1420, 1435]], title: "跨夜任务" }] },
    [today]: { list: [
      { sid: crossSid, agent: "codex", min: 10, segs: [[0, 10]], title: "跨夜任务" },
      { sid: freshSid, agent: "codex", min: 5, segs: [[15, 20]], title: "新的一天任务" },
    ] },
  };
  const p = {
    settings: cfg,
    app: {
      vault: {
        getAbstractFileByPath: (path) => (Object.hasOwn(files, path) ? { path, extension: "md" } : null),
        read: async (f) => files[f.path],
        process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
      },
      workspace: { iterateAllLeaves() {} },
      plugins: { plugins: {} },
    },
    usage: { summary: (d) => summaryMap[d] || { list: [] }, meta, archived: new Set(), archivedClaude: new Set() },
    saveSettings: async () => {}, refreshUI() {}, scanNow: async () => {},
  };
  cfg.autoLogState = { [yesterday]: { [crossSid]: { key: "🤖 跨夜任务", label: "🤖 跨夜任务", blockId: "ad-cross", status: "doing" } } };
  const al = new AutoLog(p);
  al.nowMin = () => 20;
  al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, { label: x.title, slug: "new-day", summary: "", matchKey: null, done: false, todos: [], skip: false }]));
  await al.run();
  check("cross-day conversation stays in yesterday's journal and leaves a continuation ref in today's journal",
    !files[`日记/${today}.md`].includes(`- DOING 🤖 00:00`)
    && files[`日记/${today}.md`].includes(`- 📎 续聊 [[${yesterday}#^ad-cross|跨夜任务]] · 00:00–00:10 · Codex`)
    && files[`日记/${today}.md`].includes("<!-- ad-cont:")
    && files[`日记/${today}.md`].includes("新的一天任务")
    && files[`日记/${yesterday}.md`].includes("跨夜任务")
    && files[`日记/${yesterday}.md`].includes("⏱ 23:40–00:10")
    && files[`日记/${yesterday}.md`].includes("继续排查构建"),
    files);
}
{ // 自动记录区分阻塞态（NEEDOK / ERRORED / HITLIMIT / QUEUED）与 model done→TOREVIEW；正常停顿仍为 PAUSED
  const list = [
    { sid: "blk-perm", agent: "claude", min: 5, segs: [[600, 605]], title: "需授权操作" },
    { sid: "blk-err", agent: "codex", min: 5, segs: [[610, 615]], title: "编译报错" },
    { sid: "blk-lim", agent: "codex", min: 5, segs: [[620, 625]], title: "额度用尽" },
    { sid: "blk-que", agent: "claude", min: 5, segs: [[630, 635]], title: "排队等待" },
    { sid: "done-rev", agent: "dsh", min: 6, segs: [[640, 646]], title: "整件事已完成" },
    { sid: "norm-pause", agent: "dsh", min: 6, segs: [[650, 656]], title: "中途暂歇" },
  ];
  const meta = {
    "blk-perm": { state: "needs-approval" },
    "blk-err": { state: "error" },
    "blk-lim": { state: "limit" },
    "blk-que": { state: "queued" },
    "done-rev": { state: "wait" },
    "norm-pause": { state: "wait" },
  };
  const p = fakePlugin("", list, meta);
  const al = new AutoLog(p);
  al.nowMin = () => 700;
  al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, {
    label: x.title,
    summary: "",
    matchKey: null,
    done: x.sid === "done-rev",
    todos: [],
    skip: false,
  }]));
  await al.run();
  check("blocked sessions record NEEDOK/ERRORED/HITLIMIT/QUEUED instead of PAUSED",
    p.journal.includes("- NEEDOK 🤖 **需授权操作**")
    && p.journal.includes("- ERRORED 🤖 **编译报错**")
    && p.journal.includes("- HITLIMIT 🤖 **额度用尽**")
    && p.journal.includes("- QUEUED 🤖 **排队等待**"),
    p.journal);
  check("model done=true inactive session moves to TOREVIEW while normal wait stays PAUSED",
    p.journal.includes("- TOREVIEW 🤖 **整件事已完成**")
    && p.journal.includes("- PAUSED 🤖 **中途暂歇**"),
    p.journal);
  // Second pass with no changes keeps TOREVIEW and NEEDOK intact without flipping to DOING.
  await al.run();
  check("second pass preserves TOREVIEW and NEEDOK without false user-edit hold",
    p.journal.includes("- TOREVIEW 🤖 **整件事已完成**")
    && p.journal.includes("- NEEDOK 🤖 **需授权操作**"),
    p.journal);
  // Resuming blk-perm and done-rev switches them back to DOING.
  p.usage.meta.get("blk-perm").state = "run";
  p.usage.meta.get("done-rev").state = "run";
  list[0].segs = [[600, 700]];
  list[4].segs = [[640, 700]];
  await al.run();
  check("resumed blocked and TOREVIEW items switch back to DOING",
    p.journal.includes("- DOING 🤖 **需授权操作**")
    && p.journal.includes("- DOING 🤖 **整件事已完成**")
    && p.journal.includes("\t- ⏱ 10:00–11:40")
    && p.journal.includes("\t- ⏱ 10:40–11:40"),
    p.journal);
}
{ // 同一个会话被模型换了标题：按会话认领已有条目，不能再建第二个
  const { turnMarker } = await import('../src/journal/index.js');
  const sid = '11111111-2222-3333-4444-555555555555';
  const journal = [
    '- DONE 🤖 18:15-18:18 **agent-deck -> 旧标题**',
    `\t- 💬 第2轮：任务：问；结论：答2 ${turnMarker(sid, 2)}`,
    `\t- 💬 第1轮：任务：问；结论：答1 ${turnMarker(sid, 1)}`,
    '\t- ⏱ 18:15–18:18 · 共 3m',
    '- TODO 别的事情',
  ].join('\n');
  const list = [{ sid, agent: 'dsh', min: 20, segs: nowSegs(20), title: '新标题' }];
  const meta = { [sid]: { rounds: [{ n: 1, said: '答1', doneAt: 0 }, { n: 2, said: '答2', doneAt: 0 }], lastText: '答2', state: 'wait', title: '新标题' } };
  const p = fakePlugin(journal, list, meta);
  const al = new AutoLog(p);
  al.ask = async () => new Map([[sid, { label: 'agent-deck -> 完全不同的新标题', proj: '', summary: '答2', kind: 'code', matchKey: null, done: false, todos: [], skip: false }]]);
  await al.run({ manual: true, fallback: true });
  check('renamed session reuses its recorded entry instead of duplicating it',
    !p.journal.includes('完全不同的新标题') && (p.journal.match(/agent-deck ->/g) || []).length === 1, p.journal);
}
{ // journalPolicy.mode: "manual" 不抢先新建空白日记；手动存在后照常写入；Periodic Notes 模板回退
  const list = [{ sid: "no-create-1", agent: "claude", min: 5, segs: nowSegs(5), title: "不要抢建" }];
  const p = fakePlugin("", list, {}, { journalPolicy: { mode: "manual" } }, { missingJournal: true });
  const al = new AutoLog(p);
  al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, { label: "不要抢建", summary: "完成", kind: "code", matchKey: null, done: false, todos: [], skip: false }]));
  const bgReport = await al.runOnce({ fallback: true, manual: false });
  check("journalPolicy.mode=manual does not create missing journal on background run and omits error",
    !p.files.has(`日记/${p.day}.md`) && !bgReport.error, { has: p.files.has(`日记/${p.day}.md`), bgReport });
  const manReport = await al.runOnce({ fallback: true, manual: true });
  check("journalPolicy.mode=manual reports missing journal on manual run without creating file",
    !p.files.has(`日记/${p.day}.md`) && manReport.error.includes("还没建"), manReport);

  await p.ensureNoteFile(`日记/${p.day}.md`, "---\ntags: [daily]\n---\n- TODO 手动建的\n");
  await al.runOnce({ fallback: true, manual: false });
  check("once user creates the journal manually, AutoLog writes into it without overwriting frontmatter",
    p.journal.includes("tags: [daily]") && p.journal.includes("不要抢建"), p.journal);

  const pPn = fakePlugin("", [], {});
  const pnTpl = { path: "Templates/PN-Daily.md", extension: "md" };
  pPn.files.set(pnTpl.path, pnTpl);
  pPn.app.vault.read = async (f) => (f === pnTpl ? "---\nsource: periodic\ndate: {{date:YYYY-MM-DD}}\ntitle: {{title}}\n---\n" : pPn.journal);
  pPn.app.plugins.plugins["periodic-notes"] = { settings: { daily: { enabled: true, folder: "日记", format: "YYYY_MM_DD", template: pnTpl.path } } };
  const alPn = new AutoLog(pPn);
  const renderedTpl = await alPn.journalTemplate(`日记/${pPn.day}.md`);
  check("journalTemplate falls back to Periodic Notes template when core Daily notes is disabled",
    renderedTpl.includes("source: periodic") && renderedTpl.includes(`title: ${pPn.day}`), renderedTpl);
}
{ // AutoLog.ask 透传自定义字数上限、summaryPrompt 与头尾双段采样，且不误触发 safeLabel 22 字标题截断
  const fs = await import("node:fs");
  const os = await import("node:os");
  const path = await import("node:path");
  const { writeMockNodeBin } = await import("./helpers/mock-cli.mjs");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-autolog-ask-"));
  try {
    const promptDump = path.join(dir, "ask-prompt.txt");
    const longCodeSummary = "修改设置页和提示词参数配置，保留头尾双段采样并验证单测通过待发布";
    const bin = writeMockNodeBin(dir, "ask-cli", `
      let input = '';
      process.stdin.on('data', d => input += d);
      process.stdin.on('end', () => {
        require('fs').writeFileSync(${JSON.stringify(promptDump)}, input);
        console.log(JSON.stringify({ result: JSON.stringify([{
          id: 's1',
          label: '优化总结提示词',
          slug: 'summary-prompt',
          kind: 'code',
          summary: ${JSON.stringify(longCodeSummary)},
          match: null,
          done: false,
          todos: [],
          skip: false
        }]) }));
      });
    `);
    const sid = "ask-prompt-sid";
    const longLast = "开头结论：根因在字数截断。" + "中间步骤。".repeat(120) + "结尾落点：全部验证通过。";
    const p = fakePlugin("", [{ sid, agent: "claude", min: 5, segs: nowSegs(5), title: "测试", text: "修一下总结" }],
      { [sid]: { lastText: longLast, title: "测试", rounds: [] } },
      { autoLogPath: bin, conclusionMaxCode: 30, conclusionMaxQA: 210, summaryPrompt: "保留具体改动点" });
    const al = new AutoLog(p);
    const res = await al.ask([{ x: { sid, agent: "claude", min: 5, segs: nowSegs(5), title: "测试", text: "修一下总结" }, active: true }], []);
    const dump = fs.readFileSync(promptDump, "utf8");
    const entry = res.get(sid);
    check("AutoLog.ask forwards custom limits, summaryPrompt, and head+tail reply",
      dump.includes("不超过 30 个字") && dump.includes("不超过 210 个字") && dump.includes("保留具体改动点")
      && dump.includes("开头结论：根因在字数截断") && dump.includes("结尾落点：全部验证通过"),
      dump);
    check("AutoLog.ask caps summary at configured 30 chars without safeLabel 22-char title collapse",
      entry && [...entry.summary].length > 25 && [...entry.summary].length <= 32, entry);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
// AutoLog 写入新会话时遇到实时预览导致的 :end 溢出手写待办，自动无损修回原分区而不卡死
{
  const layoutJournal = [
    "---",
    "journal: 每日",
    "---",
    "<!-- agent-deck:layout:start -->",
    "",
    "---",
    "<!-- agent-deck:section:done:heading -->",
    "## 已完成",
    "<!-- agent-deck:section:done:end -->",
    "",
    "---",
    "<!-- agent-deck:section:active:heading -->",
    "## 正在做",
    "<!-- agent-deck:section:active:end -->",
    "",
    "---",
    "<!-- agent-deck:section:todo:heading -->",
    "## 还要做",
    "<!-- agent-deck:section:todo:end -->",
    "- TODO 手写待办在 :end 外",
    "\t- 子项不丢",
    "---",
    "<!-- agent-deck:layout:end -->",
    "",
  ].join("\n");
  const sid = "autolog-heal-spill-1";
  const p = fakePlugin(layoutJournal, [{ sid, agent: "antigravity", min: 5, segs: nowSegs(5), title: "修日记分区" }], { [sid]: { title: "修日记分区", lastText: "已修好", rounds: [] } });
  const al = new AutoLog(p);
  al.ask = async () => new Map([[sid, { label: "修日记分区", proj: "", summary: "已修好", kind: "code", matchKey: null, done: false, todos: [], skip: false }]]);
  const r = await al.runOnce({ fallback: true, manual: true, notify: false });
  const out = p.journal;
  check("AutoLog auto-heals section:todo:end spill without error", !r.error && out.includes("修日记分区"), { r, out });
  check("AutoLog preserves user todo items inside ## 还要做 when healing",
    out.indexOf("- TODO 手写待办在 :end 外") > out.indexOf("## 还要做")
    && out.indexOf("\t- 子项不丢") < out.indexOf("<!-- agent-deck:section:todo:end -->"),
    out);
}
{ // JournalSync 30 秒轮询路径下，客户端归档的 AutoLog 🤖 条目（DOING / PAUSED / TOREVIEW）立即翻 DONE、补 ⏱ 并写 archivedDone；取消归档后再重开
  const sidRun = "sync-instant-done-1";
  const sidPaused = "sync-instant-done-2";
  const sidReview = "sync-instant-done-3";
  const sidManual = "sync-instant-manual-4";
  const sidMultiA = "sync-instant-multi-a";
  const sidMultiB = "sync-instant-multi-b";
  const segs = nowSegs(12);
  const startClock = J.clock(segs[0][0]);
  const idRun = J.makeBlockId(sidRun, "antigravity", "run");
  const idPaused = J.makeBlockId(sidPaused, "antigravity", "pause");
  const idReview = J.makeBlockId(sidReview, "antigravity", "rev");
  const idMan = J.makeBlockId(sidManual, "antigravity", "man");
  const idMulti = J.makeBlockId(sidMultiA, "antigravity", "multi");
  const note = [
    `- DOING 🤖 ${startClock} **进行中归档** ^${idRun}`,
    `- PAUSED 🤖 ${startClock} **暂停中归档** ^${idPaused}`,
    `- TOREVIEW 🤖 ${startClock} **待复核归档** ^${idReview}`,
    `- PAUSED 🤖 ${startClock} **手动锁定暂停** ^${idMan}`,
    `- DOING 🤖 ${startClock} **多会话共享任务** ^${idMulti}`,
  ].join("\n");
  const p = fakePlugin(
    note,
    [
      { sid: sidRun, agent: "antigravity", min: 12, segs },
      { sid: sidPaused, agent: "antigravity", min: 12, segs },
      { sid: sidReview, agent: "antigravity", min: 12, segs },
      { sid: sidManual, agent: "antigravity", min: 12, segs },
      { sid: sidMultiA, agent: "antigravity", min: 12, segs },
      { sid: sidMultiB, agent: "claude", min: 12, segs },
    ],
    {
      [sidRun]: { agent: "antigravity", state: "wait", lastAt: Date.now() },
      [sidPaused]: { agent: "antigravity", state: "wait", lastAt: Date.now() },
      [sidReview]: { agent: "antigravity", state: "wait", lastAt: Date.now() },
      [sidManual]: { agent: "antigravity", state: "wait", lastAt: Date.now() },
      [sidMultiA]: { agent: "antigravity", state: "wait", lastAt: Date.now() },
      [sidMultiB]: { agent: "claude", state: "wait", lastAt: Date.now() },
    },
    {
      manualTaskStates: { [idMan]: true },
      autoLogState: {
        [dayKeyToday({ dayCutoff: 0 })]: {
          [sidRun]: { key: "🤖 **进行中归档**", label: "🤖 **进行中归档**", blockId: idRun, status: "doing", agent: "antigravity" },
          [sidPaused]: { key: "🤖 **暂停中归档**", label: "🤖 **暂停中归档**", blockId: idPaused, status: "paused", agent: "antigravity" },
          [sidReview]: { key: "🤖 **待复核归档**", label: "🤖 **待复核归档**", blockId: idReview, status: "paused", agent: "antigravity" },
          [sidManual]: { key: "🤖 **手动锁定暂停**", label: "🤖 **手动锁定暂停**", blockId: idMan, status: "paused", agent: "antigravity" },
          [sidMultiA]: { key: "🤖 **多会话共享任务**", label: "🤖 **多会话共享任务**", blockId: idMulti, status: "doing", agent: "antigravity" },
          [sidMultiB]: { key: "🤖 **多会话共享任务**", label: "🤖 **多会话共享任务**", blockId: idMulti, status: "doing", agent: "claude" },
        },
      },
    },
  );
  p.usage.archived.add(sidRun);
  p.usage.archived.add(sidPaused);
  p.usage.archived.add(sidReview);
  p.usage.archived.add(sidManual);
  p.usage.archived.add(sidMultiA);
  const sync = new JournalSync(p);
  const day = dayKeyToday(p.settings);
  const daySt = p.settings.autoLogState[day];

  let out = J.cleanCompletedIdentifiers(sync.keywords(note));
  check("JournalSync flips DOING/PAUSED/TOREVIEW archived AutoLog entries immediately to DONE",
    /^- DONE .*进行中归档\*\*$/m.test(out)
    && /^- DONE .*暂停中归档\*\*$/m.test(out)
    && /^- DONE .*待复核归档\*\*$/m.test(out)
    && out.includes("⏱"),
    out);
  check("JournalSync marks archivedDone on completed AutoLog state",
    daySt[sidRun].archivedDone === true && daySt[sidRun].status === "done", daySt[sidRun]);
  check("JournalSync respects manualTaskStates on archived AutoLog entry",
    out.includes("- PAUSED 🤖") && out.includes(`^${idMan}`), out);
  check("JournalSync waits until all sibling sessions on shared blockId are archived",
    out.includes(`**多会话共享任务** ^${idMulti}`) && !/- DONE .*多会话共享任务/m.test(out), out);

  // 第二个同任务会话也归档后，立即翻成 DONE
  p.usage.archived.add(sidMultiB);
  out = J.cleanCompletedIdentifiers(sync.keywords(out));
  check("JournalSync flips multi-session AutoLog entry to DONE once last session archives",
    /^- DONE .*多会话共享任务\*\*$/m.test(out) && daySt[sidMultiA].archivedDone === true && daySt[sidMultiB].archivedDone === true,
    out);

  // 取消归档后立即重新打开并恢复 blockId
  p.usage.archived.delete(sidRun);
  p.usage.meta.get(sidRun).state = "run";
  out = J.cleanCompletedIdentifiers(sync.keywords(out));
  check("JournalSync reopens unarchived AutoLog entry and restores blockId",
    out.includes(`**进行中归档** ^${idRun}`) && daySt[sidRun].archivedDone === undefined,
    out);

  // autoLogArchiveDone=false 时不自动翻 DONE
  p.settings.autoLogArchiveDone = false;
  p.usage.archived.add(sidRun);
  const untouched = sync.keywords(out);
  check("JournalSync skips instant archive DONE when autoLogArchiveDone is false",
    !/- DONE .*进行中归档/m.test(untouched), untouched);
}
{ // autoPaused 的 PAUSED 条目在会话重新进入 run 时应立即恢复为 DOING 并清理 autoPaused；空闲 wait 及手动 PAUSED 保持不动
  const day = dayKeyToday(DEFAULTS);
  const sidResume = "77f52b28-6deb-4aa9-9f0f-1350b63a0d01";
  const sidIdle = "77f52b28-6deb-4aa9-9f0f-1350b63a0d02";
  const sidManual = "77f52b28-6deb-4aa9-9f0f-1350b63a0d03";
  const idResume = J.makeBlockId(sidResume, "antigravity", "resume");
  const idIdle = J.makeBlockId(sidIdle, "claude", "idle");
  const idManual = J.makeBlockId(sidManual, "codex", "manual");
  const titleResume = "🤖 **自动暂停恢复任务**";
  const titleIdle = "🤖 **仍空闲自动暂停任务**";
  const titleManual = "🤖 **手动暂停任务**";
  const note = [
    `- PAUSED ${titleResume} ^${idResume}`,
    `- PAUSED ${titleIdle} ^${idIdle}`,
    `- PAUSED ${titleManual} ^${idManual}`,
  ].join("\n");
  const p = fakePlugin(note, [], {
    [sidResume]: { agent: "antigravity", state: "run", lastAt: Date.now() },
    [sidIdle]: { agent: "claude", state: "wait", lastAt: Date.now() },
    [sidManual]: { agent: "codex", state: "run", lastAt: Date.now() },
  }, {
    autoLogState: {
      [day]: {
        [sidResume]: { key: titleResume, blockId: idResume, status: "paused", autoPaused: true, autoKw: "PAUSED", parkedAt: 1000, agent: "antigravity" },
        [sidIdle]: { key: titleIdle, blockId: idIdle, status: "paused", autoPaused: true, autoKw: "PAUSED", parkedAt: 1000, agent: "claude" },
        [sidManual]: { key: titleManual, blockId: idManual, status: "paused", agent: "codex" },
      },
    },
  });
  const sync = new JournalSync(p);
  const res = sync.transformNoteText(note);
  const recResume = p.settings.autoLogState[day][sidResume];
  check("JournalSync flips autoPaused PAUSED entry back to DOING immediately on run",
    new RegExp(`^- DOING .*\\*\\*自动暂停恢复任务\\*\\* \\^${idResume}$`, "m").test(res.next),
    res.next);
  check("JournalSync clears autoPaused/parkedAt and marks stateDirty when resuming PAUSED",
    res.stateDirty === true && recResume.status === "doing" && recResume.autoPaused === undefined && recResume.autoKw === undefined && recResume.parkedAt === undefined,
    JSON.stringify(recResume));
  check("JournalSync keeps autoPaused PAUSED entry as PAUSED while still wait",
    new RegExp(`^- PAUSED .*\\*\\*仍空闲自动暂停任务\\*\\* \\^${idIdle}$`, "m").test(res.next),
    res.next);
  check("JournalSync respects manual PAUSED entry even when session is run",
    new RegExp(`^- PAUSED .*\\*\\*手动暂停任务\\*\\* \\^${idManual}$`, "m").test(res.next),
    res.next);
}
{ // 混合自动记录与显式链接，两条会话都归档后才完成。
  const auto = "67f52b28-6deb-4aa9-9f0f-1350b63a0c01";
  const linked = "67f52b28-6deb-4aa9-9f0f-1350b63a0c02";
  const id = J.makeBlockId(auto, "claude", "mixed");
  const title = "🤖 **混合绑定**";
  const note = `- DOING ${title} ^${id}\n${J.linkLine("\t", "claude", "另一会话", linked)}`;
  const p = fakePlugin(note, [], {
    [auto]: { agent: "claude", state: "run", lastAt: Date.now() },
    [linked]: { agent: "claude", state: "run", lastAt: Date.now() },
  }, { autoLogState: { [dayKeyToday(DEFAULTS)]: { [auto]: { key: title, blockId: id, status: "doing", agent: "claude" } } } });
  const log = new AutoLog(p);
  const current = p.settings.autoLogState[p.day];
  p.usage.summary = () => ({ list: [{ sid: auto, agent: "claude", min: 4, segs: nowSegs(4) }] });
  p.usage.archived = new Set([auto]);
  await log.runOnce({ fallback: true, manual: true, notify: false });
  check("自动整理也保留尚有显式会话的任务", !p.journal.includes("- DONE") && p.journal.includes(linked), p.journal);
  const pastDay = "2000_01_01";
  p.settings.autoLogState[pastDay] = current;
  p.files.set(log.journalPath(pastDay), { path: log.journalPath(pastDay), extension: "md" });
  await log.archivePast(p.usage.archived, p.day);
  check("补归档历史日记也保留尚有显式会话的任务", !p.journal.includes("- DONE"), p.journal);
  delete p.settings.autoLogState[pastDay];
  p.usage.summary = () => ({ list: [] });
  const sync = new JournalSync(p);
  for (const sid of [auto, linked]) {
    p.usage.archived = new Set([sid]);
    const next = sync.keywords(note);
    check(`混合绑定只归档 ${sid} 时保持进行中`, !next.includes("- DONE") && next.includes(linked), next);
  }
  p.usage.archived = new Set([linked]);
  const otherTask = note.replace(`^${id}`, "^ad-unrelated-same-title");
  check("显式绑定归档时，不把有不同块号的同名自动任务当成另一个会话",
    sync.keywords(otherTask).startsWith("- DONE"), otherTask);
  p.usage.archived = new Set([auto, linked]);
  const done = sync.keywords(note);
  check("全部会话归档后完成并保留链接", done.startsWith("- DONE") && done.includes(linked), done);
  check("缺少活动时段时不补写耗时", !done.includes("⏱"), done);
  check("归档后同步标记自动记录", p.settings.autoLogState[p.day][auto].archivedDone === true, done);
}
{
  const sleep = "- 02:46–09:42 😴 睡觉 ^sleep-note";
  const meeting = "- 10:00–11:00 上午会议";
  const manual = "- TODO 检查睡眠报告";
  const note = ["## 固定事件", meeting, "", sleep, "", "## 待办", manual, ""].join("\n");
  const sid = "sleep-related-session";
  const p = fakePlugin(note, [{ sid, agent: "claude", min: 5, segs: nowSegs(5) }]);
  p.app.plugins.plugins["nautilus-spiral"] = { api: { parseJournal: text => text.split(/\r?\n/).flatMap((line, index) =>
    line === meeting ? [{ kind: "event", line: index }] : line === sleep ? [{ kind: "event", line: index, morningSleep: true }] : [],
  ) } };
  const log = new AutoLog(p);
  let candidates = [];
  log.ask = async (_items, open) => {
    candidates = open.map(item => item.label);
    return new Map([[sid, { label: "核对睡眠报告", matchKey: J.workKey("😴 睡觉"), todos: [] }]]);
  };
  await log.runOnce({ fallback: true, manual: false, notify: false });
  check("自动归类保护凌晨睡眠并先于同组固定事件", p.journal.includes(sleep + "\n") && p.journal.indexOf(sleep) < p.journal.indexOf(meeting), p.journal);
  check("自动归类不把凌晨睡眠当作待办或会话目标", !candidates.some(label => label.includes("😴 睡觉")) && candidates.includes("检查睡眠报告") && p.journal.includes("🤖 **核对睡眠报告**"), { candidates, journal: p.journal });
}
{ // archivePast sets archivedDone/doneEndMs/doneRounds for archived sessions, skips archivedDone for grokIdleDone, and respects manualTaskStates
  const pastDay = "2000_01_02";
  const sidArch = "11111111-2222-3333-4444-555555555501";
  const sidManual = "11111111-2222-3333-4444-555555555502";
  const sidGrok = "past-grok-idle-1";
  const idArch = "ad-pastarch01";
  const idManual = "ad-pastman001";
  const idGrok = "ad-pastgrok1";
  const pastNote = [
    `- DOING 🤖 **昨日归档任务** ^${idArch}`,
    `- DOING 🤖 **昨日锁定任务** ^${idManual}`,
    `- DOING 🤖 **昨日 Grok 任务** ^${idGrok}`,
    "",
  ].join("\n");
  const p = fakePlugin(pastNote, [], {
    [sidArch]: { agent: "claude", state: "wait", lastAt: Date.now() - 86400e3, rounds: [{ n: 1, said: "ok" }] },
    [sidManual]: { agent: "claude", state: "wait", lastAt: Date.now() - 86400e3 },
    [sidGrok]: { agent: "grokbot", state: "wait", lastAt: Date.now() - 86400e3 },
  }, {
    autoLogGrokBotDoneMinutes: 60,
    manualTaskStates: { [idManual]: "DOING" },
    autoLogState: {
      [pastDay]: {
        [sidArch]: { key: "🤖 昨日归档任务", label: "🤖 昨日归档任务", blockId: idArch, agent: "claude", status: "doing" },
        [sidManual]: { key: "🤖 昨日锁定任务", label: "🤖 昨日锁定任务", blockId: idManual, agent: "claude", status: "doing" },
        [sidGrok]: { key: "🤖 昨日 Grok 任务", label: "🤖 昨日 Grok 任务", blockId: idGrok, agent: "grokbot", status: "doing" },
      },
    },
  });
  const log = new AutoLog(p);
  const pastPath = log.journalPath(pastDay);
  p.files.set(pastPath, { path: pastPath, extension: "md" });
  p.usage.summary = (d) => (d === pastDay ? { list: [{ sid: sidGrok, agent: "grokbot", min: 5, segs: [[60, 65]] }] } : { list: [] });
  p.usage.archived = new Set([sidArch, sidManual]);
  await log.archivePast(p.usage.archived, p.day);
  const stPast = p.settings.autoLogState[pastDay];
  check("archivePast marks archivedDone, doneEndMs and doneRounds",
    p.journal.includes("- DONE 🤖 **昨日归档任务**")
    && stPast[sidArch].status === "done"
    && stPast[sidArch].archivedDone === true
    && Number.isFinite(stPast[sidArch].doneEndMs)
    && stPast[sidArch].doneRounds === 1,
    { rec: stPast[sidArch], journal: p.journal });
  check("archivePast respects manualTaskStates[blockId]",
    p.journal.includes(`- DOING 🤖 **昨日锁定任务** ^${idManual}`) && stPast[sidManual].status === "doing",
    { rec: stPast[sidManual], journal: p.journal });
  check("archivePast does not set archivedDone for grokIdleDone",
    p.journal.includes("- DONE 🤖 **昨日 Grok 任务**") && stPast[sidGrok].status === "done" && stPast[sidGrok].archivedDone === undefined,
    stPast[sidGrok]);
  // Unarchiving past-day session allows JournalSync to reopen a linked DONE entry via archivedDoneRec(sidArch)
  p.usage.archived = new Set();
  p.usage.meta.set(sidArch, { agent: "claude", state: "run", lastAt: Date.now() });
  const sync = new JournalSync(p);
  const linkedToday = `- DONE 延续昨日任务\n${J.linkLine("\t", "claude", "延续昨日任务", sidArch)}\n`;
  const reopened = sync.keywords(linkedToday);
  check("JournalSync reopens archivePast-completed entry on unarchive",
    reopened.includes("- DOING 延续昨日任务") && stPast[sidArch].archivedDone === undefined && stPast[sidArch].status === "doing",
    { rec: stPast[sidArch], reopened });
}
{ // placeBlock uses healJournalLayout strip-bounded fallback when markers are shattered but headings+rules remain
  const p = fakePlugin([
    "# 随笔",
    "",
    "---",
    "<!-- agent-deck:section:done:end -->## 已完成",
    "",
    "---",
    "## 进行中",
    "- TODO 手写进行中",
    "",
    "---",
    "## 还要做",
    "",
    "---",
    "区外保留笔记",
    "",
  ].join("\n"), []);
  const log = new AutoLog(p);
  const placed = log.placeBlock(p.journal, ["- DOING 🤖 **新会话** ^ad-heal01"]);
  const parsed = readJournalLayout(placed);
  check("placeBlock strip-bounded heal rebuilds valid markers and preserves outside notes",
    parsed.sections.active.text.includes("- DOING 🤖 **新会话**")
    && parsed.sections.active.text.includes("- TODO 手写进行中")
    && placed.includes("区外保留笔记"),
    placed);
}
{ // Mixed-bound line without ^blockId in text keeps manualTaskStates protection, and archivePast preserves lastAtMs/lastRounds when meta is evicted
  const sidLink = "11111111-2222-3333-4444-555555555601";
  const sidAuto = "11111111-2222-3333-4444-555555555602";
  const lockedId = "ad-mixlock01";
  const mixedNote = `- DOING 🤖 混合锁定任务\n${J.linkLine("\t", "claude", "混合锁定任务", sidLink)}\n`;
  const p = fakePlugin(mixedNote, [], {
    [sidLink]: { agent: "claude", state: "wait", lastAt: Date.now() },
    [sidAuto]: { agent: "claude", state: "run", lastAt: Date.now() },
  }, {
    manualTaskStates: { [lockedId]: "DOING" },
    autoLogState: {
      [dayKeyToday(DEFAULTS)]: {
        [sidAuto]: { key: "🤖 混合锁定任务", label: "🤖 混合锁定任务", blockId: lockedId, agent: "claude", status: "doing" },
      },
    },
  });
  p.usage.archived = new Set([sidLink, sidAuto]);
  const sync = new JournalSync(p);
  const out = sync.keywords(mixedNote);
  check("JournalSync keeps mixed-bound line with manualTaskStates[rec.blockId] protected even without ^blockId in text",
    out.startsWith("- DOING 🤖 混合锁定任务"), out);

  // archivePast preserves lastAtMs / lastRounds when session was evicted from usage.meta
  const pastDay = "2000_01_03";
  const sidEvicted = "11111111-2222-3333-4444-555555555603";
  const evictedEnd = 1700000000000;
  const p2 = fakePlugin("- DOING 🤖 **已驱逐元数据任务** ^ad-evict01\n", [], {}, {
    autoLogState: {
      [pastDay]: {
        [sidEvicted]: { key: "🤖 已驱逐元数据任务", label: "🤖 已驱逐元数据任务", blockId: "ad-evict01", agent: "claude", status: "doing", lastAtMs: evictedEnd, lastRounds: 4 },
      },
    },
  });
  const log2 = new AutoLog(p2);
  p2.files.set(log2.journalPath(pastDay), { path: log2.journalPath(pastDay), extension: "md" });
  p2.usage.archived = new Set([sidEvicted]);
  await log2.archivePast(p2.usage.archived, p2.day);
  const rec2 = p2.settings.autoLogState[pastDay][sidEvicted];
  check("archivePast preserves lastAtMs and lastRounds when usage.meta is absent",
    rec2.status === "done" && rec2.archivedDone === true && rec2.doneEndMs === evictedEnd && rec2.doneRounds === 4,
    rec2);
}
{ // Issue #14: cross-day continuation reference in today's journal (idempotent update, hand-edit protection, no-blockId fallback, organize/hygiene)
  const { dayKey } = await import("../src/constants.js");
  const { planJournal, renderJournal } = await import("../src/journal/organize.js");
  const { stripInternalIdentifiers } = await import("../src/delegation/harness.js");
  const { cleanUserNoteLine, aiGeneratedLineIndices } = await import("../src/context-core/note-hygiene.js");

  const cfg = deepMerge(DEFAULTS, { dayCutoff: 0 });
  const midnight = startOfDay(Date.now(), cfg);
  const now = midnight + 120 * 60000;
  const yMs = midnight - 30 * 60000;
  const today = dayKey(now, cfg), yesterday = dayKey(yMs, cfg);
  const sid1 = "cross-ref-sid-1";
  const sidSkip = "cross-ref-skip-2";
  const sidOff = "cross-ref-off-3";
  const sidDoneNoId = "cross-ref-noid-4";

  const files = {
    [`日记/${today}.md`]: "",
    [`日记/${yesterday}.md`]: [
      "- DOING 🤖 **昨天排查** ^claude-cross-ref01",
      "\t- ⏱ 23:30–23:50 · 共 20m · Claude",
      "- DOING 🤖 **无块号旧项** ^ad-noid01",
      `\t- 第1轮：**任务**：修完；**结论**：已解决。 ${J.turnMarker(sidDoneNoId, 1)}`,
    ].join("\n") + "\n",
  };

  const todayList = [
    { sid: sid1, agent: "claude", min: 5, segs: [[60, 65]], title: "昨天排查" },
    { sid: sidSkip, agent: "claude", min: 5, segs: [[70, 75]], title: "被跳过会话" },
    { sid: sidOff, agent: "codex", min: 5, segs: [[80, 85]], title: "关闭Agent会话" },
    { sid: sidDoneNoId, agent: "claude", min: 5, segs: [[90, 95]], title: "无块号旧项" },
  ];
  const summaryMap = {
    [yesterday]: {
      list: [
        { sid: sid1, agent: "claude", min: 20, segs: [[1410, 1430]], title: "昨天排查" },
        { sid: sidDoneNoId, agent: "claude", min: 10, segs: [[1300, 1310]], title: "无块号旧项" },
      ],
    },
    [today]: { list: todayList },
  };
  const meta = new Map([
    [sid1, {
      agent: "claude",
      startedAt: yMs,
      lastAt: midnight + 65 * 60000,
      state: "wait",
      rounds: [
        { n: 33, at: yMs, ask: "昨天问题" },
        { n: 34, at: midnight + 61 * 60000, ask: "今天继续", said: "定位了。" },
      ],
    }],
    [sidSkip, { agent: "claude", startedAt: yMs, lastAt: midnight + 75 * 60000, state: "wait" }],
    [sidOff, { agent: "codex", startedAt: yMs, lastAt: midnight + 85 * 60000, state: "wait" }],
    [sidDoneNoId, { agent: "claude", startedAt: yMs, lastAt: midnight + 95 * 60000, state: "wait", rounds: [{ n: 1, at: yMs }] }],
  ]);

  cfg.autoLogAgents = { ...cfg.autoLogAgents, codex: false };
  cfg.autoLogState = {
    [yesterday]: {
      [sid1]: { key: "🤖 **昨天排查**", label: "🤖 **昨天排查**", blockId: "claude-cross-ref01", agent: "claude", status: "doing" },
      [sidSkip]: { skip: true },
      [sidOff]: { key: "🤖 **关闭Agent会话**", label: "🤖 **关闭Agent会话**", blockId: "codex-off01", agent: "codex", status: "doing" },
      [sidDoneNoId]: { key: "🤖 **无块号旧项**", label: "🤖 **无块号旧项**", blockId: "ad-noid01", agent: "claude", status: "doing" },
    },
  };

  const p = {
    settings: cfg,
    jobs: {},
    app: {
      vault: {
        getAbstractFileByPath: (path) => (Object.hasOwn(files, path) ? { path, extension: "md" } : null),
        read: async (f) => files[f.path],
        process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
      },
      workspace: { iterateAllLeaves() {} },
      plugins: { plugins: {} },
    },
    usage: { summary: (d) => summaryMap[d] || { list: [] }, meta, archived: new Set([sidDoneNoId]), archivedClaude: new Set() },
    saveSettings: async () => {}, refreshUI() {}, scanNow: async () => {},
  };

  // Scenario 3: Today has ONLY cross-day sessions (todayList empty) -> AI layout + ref still created; filtered sessions omitted
  const al = new AutoLog(p);
  al.nowMin = () => 120;
  al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, { label: x.title, summary: "", matchKey: null, done: false, todos: [], skip: false }]));
  await al.run();

  const todayNote1 = files[`日记/${today}.md`];
  const yAfter = files[`日记/${yesterday}.md`];
  const noIdPerm = J.permanentBlockId(sidDoneNoId, "");
  check("cross-day ref created even when today has no new sessions",
    todayNote1.includes(`- 📎 续聊 [[${yesterday}#^claude-cross-ref01|昨天排查]] · 01:00–01:05 · 第 34 轮 · Claude <!-- ad-cont:`)
    && !todayNote1.includes("被跳过会话")
    && !todayNote1.includes("关闭Agent会话"),
    todayNote1);
  check("DONE origin entry preserves active anchor via crossDayKeepIds during grace period and permanent anchor handles bare DONE lines",
    yAfter.includes("**无块号旧项** ^ad-noid01")
    && todayNote1.includes(`[[${yesterday}#^ad-noid01|无块号旧项]]`)
    && J.cleanCompletedIdentifiers(yAfter, new Set(), al.crossDayKeepIds(yesterday)).includes("^ad-noid01")
    && J.permanentBlockId(sidDoneNoId, "**无块号旧项**").length === 6
    && Boolean(noIdPerm),
    { yAfter, todayNote1 });
  // Verify ensureOriginAnchor also mints permanent 6-char ID when origin DONE line truly has no blockId
  const strippedYPath = files[`日记/${yesterday}.md`];
  files[`日记/${yesterday}.md`] = files[`日记/${yesterday}.md`].replace(" ^ad-noid01", "");
  const ensuredBare = await al.ensureOriginAnchor({ path: `日记/${yesterday}.md`, basename: yesterday }, null, sidDoneNoId);
  check("DONE origin entry missing blockId automatically receives a permanent 6-char anchor for reliable jumping",
    ensuredBare?.blockId === noIdPerm
    && files[`日记/${yesterday}.md`].includes(`**无块号旧项** ^${noIdPerm}`)
    && J.cleanCompletedIdentifiers(files[`日记/${yesterday}.md`]).includes(`^${noIdPerm}`),
    { yBareAfter: files[`日记/${yesterday}.md`], ensuredBare });
  files[`日记/${yesterday}.md`] = strippedYPath;
  check("crossDayRefLine falls back cleanly to [[origin|alias]] when blockId is empty",
    J.crossDayRefLine({ sid: sidDoneNoId, originBase: yesterday, blockId: "", title: "无块号旧项", segs: [[90, 95]], agent: "Claude" })
      .includes(`- 📎 续聊 [[${yesterday}|无块号旧项]] · 01:30–01:35 · Claude <!-- ad-cont:`));

  // Scenario 1: Idempotent in-place update when today segments & rounds advance
  todayList[0].segs = [[60, 65], [100, 115]];
  meta.get(sid1).rounds.push(
    { n: 35, at: midnight + 102 * 60000, ask: "第二段" },
    { n: 36, at: midnight + 114 * 60000, ask: "第三段" },
  );
  await al.run();
  const todayNote2 = files[`日记/${today}.md`];
  const refMatches = todayNote2.match(/^- 📎 .*claude-cross-ref01/gm) || [];
  check("cross-day ref updates in place with extended span and round range without duplicates",
    refMatches.length === 1
    && todayNote2.includes(`- 📎 续聊 [[${yesterday}#^claude-cross-ref01|昨天排查]] · 01:00–01:05、01:40–01:55 · 第 34–36 轮 · Claude <!-- ad-cont:`),
    todayNote2);

  // Scenario 6: organizeJournal (planJournal + renderJournal) preserves the continuation ref inside active band
  const organized = renderJournal(planJournal(todayNote2));
  const orgMatches = organized.match(/^- 📎 .*claude-cross-ref01/gm) || [];
  check("organizeJournal preserves cross-day continuation ref without duplicating or dropping it",
    orgMatches.length === 1 && organized.includes("<!-- ad-cont:"),
    organized);

  // Scenario 7: stripInternalIdentifiers & note-hygiene handle <!-- ad-cont:... --> cleanly
  const sampleRefLine = todayNote2.split("\n").find((l) => l.includes("claude-cross-ref01")) || "";
  check("stripInternalIdentifiers strips <!-- ad-cont:... -->",
    !stripInternalIdentifiers(sampleRefLine).includes("<!-- ad-cont:")
    && stripInternalIdentifiers(sampleRefLine).includes(`[[${yesterday}#^claude-cross-ref01|昨天排查]]`),
    stripInternalIdentifiers(sampleRefLine));
  check("note-hygiene cleans ad-cont and marks the line as AI-generated",
    !cleanUserNoteLine(sampleRefLine).includes("<!-- ad-cont:")
    && aiGeneratedLineIndices([sampleRefLine]).has(0),
    sampleRefLine);

  // Scenario 2: Hand-edited continuation ref is preserved untouched
  files[`日记/${today}.md`] = todayNote2.replace("01:00–01:05、01:40–01:55 · 第 34–36 轮", "手动备注续聊");
  todayList[0].segs = [[60, 65], [100, 120]];
  await al.run();
  check("hand-edited cross-day ref is never overwritten",
    files[`日记/${today}.md`].includes("手动备注续聊")
    && !files[`日记/${today}.md`].includes("01:40–02:00"),
    files[`日记/${today}.md`]);

  // Scenario 8: Existing untouched ad-cont ref whose origin finished & stripped blockId self-heals on run
  const sidSettled = "cross-settled-legacy-5";
  const settledOriginRec = { key: "🤖 **已结算原任务**", label: "🤖 **已结算原任务**", blockId: "claude-settled05", agent: "claude", status: "doing" };
  cfg.autoLogState[yesterday][sidSettled] = settledOriginRec;
  files[`日记/${yesterday}.md`] += `- DONE 🤖 23:00-23:45 **已结算原任务**\n\t- ⏱ 23:00–23:45 · 共 45m · Claude\n`;
  const initialLine = J.crossDayRefLine({ sid: sidSettled, originBase: yesterday, blockId: "claude-settled05", title: "已结算原任务", segs: [[10, 25]], agent: "Claude", rounds: { from: 5, to: 5 } });
  files[`日记/${today}.md`] = files[`日记/${today}.md`].replace("<!-- agent-deck:section:active:end -->", `${initialLine}\n<!-- agent-deck:section:active:end -->`);
  settledOriginRec.status = "done";
  settledOriginRec.archivedDone = true;
  (cfg.autoLogState[today] ||= {})[sidSettled] = { key: "🤖 **今日新条目**", label: "🤖 **今日新条目**", blockId: "claude-today05", agent: "claude", status: "done", archivedDone: true };
  todayList.push({ sid: sidSettled, agent: "claude", min: 15, segs: [[10, 25]], title: "已结算原任务" });
  meta.set(sidSettled, { agent: "claude", startedAt: yMs, lastAt: midnight + 25 * 60000, state: "wait", rounds: [{ n: 5, at: midnight + 12 * 60000 }] });
  await al.run();
  const permSettled = J.permanentBlockId(sidSettled, "");
  check("existing untouched ad-cont ref self-heals origin permanent anchor even after session settled",
    files[`日记/${yesterday}.md`].includes(`**已结算原任务** ^${permSettled}`)
    && files[`日记/${today}.md`].includes(`[[${yesterday}#^${permSettled}|已结算原任务]]`),
    { y: files[`日记/${yesterday}.md`], t: files[`日记/${today}.md`] });
}

{ // AutoLog obeys user's chosen journalTaskOrder="newest" and journalGroupByProject=true across runs
  const olderSid = "autolog-order-old";
  const newerSid = "autolog-order-new";
  const otherSid = "autolog-order-beta";
  const projAlpha = "/workspace/alpha";
  const projBeta = "/workspace/beta";
  const list = [
    { sid: olderSid, agent: "codex", min: 15, segs: [[480, 495]], out: 100, cwd: projAlpha, title: "较早任务" },
    { sid: newerSid, agent: "codex", min: 20, segs: [[600, 620]], out: 200, cwd: projAlpha, title: "较新任务" },
  ];
  const meta = {
    [olderSid]: { agent: "codex", cwd: projAlpha, lastAt: startOfDay(Date.now(), DEFAULTS) + 495 * 60000, title: "较早任务", state: "wait", rounds: [{ n: 1, ask: "早", said: "完" }] },
    [newerSid]: { agent: "codex", cwd: projAlpha, lastAt: startOfDay(Date.now(), DEFAULTS) + 620 * 60000, title: "较新任务", state: "wait", rounds: [{ n: 1, ask: "新", said: "完" }] },
    [otherSid]: { agent: "codex", cwd: projBeta, lastAt: startOfDay(Date.now(), DEFAULTS) + 550 * 60000, title: "Beta 任务", state: "wait", rounds: [{ n: 1, ask: "b", said: "完" }] },
  };
  const p = fakePlugin("---\njournal: 每日\n---\n\n- 手写笔记\n", list, meta, {
    journalTaskOrder: "newest",
    journalGroupByProject: true,
    recordRules: { projectWikiLink: false },
  });
  const al = new AutoLog(p);
  al.ask = async (askList) => new Map(askList.map(({ x }) => [x.sid, { label: x.title, proj: x.cwd.split("/").pop(), summary: "完成", kind: "code", matchKey: null, done: false, todos: [], skip: false }]));
  await al.runOnce({ fallback: true, manual: true, notify: false });
  check("AutoLog creates project group headings and puts newest session first",
    p.journal.includes("### alpha <!-- ad-journal-project -->")
    && p.journal.indexOf("较新任务") > 0
    && p.journal.indexOf("较新任务") < p.journal.indexOf("较早任务"),
    p.journal);

  list.push({ sid: otherSid, agent: "codex", min: 10, segs: [[540, 550]], out: 50, cwd: projBeta, title: "Beta 任务" });
  list[0].segs = [[480, 495], [660, 675]];
  meta[olderSid].lastAt = startOfDay(Date.now(), DEFAULTS) + 675 * 60000;
  await al.runOnce({ fallback: true, manual: true, notify: false });
  check("AutoLog maintains newest ordering and multi-project grouping on subsequent runs",
    p.journal.includes("### beta <!-- ad-journal-project -->")
    && p.journal.indexOf("### alpha") < p.journal.indexOf("### beta")
    && p.journal.indexOf("较早任务") < p.journal.indexOf("较新任务"),
    p.journal);
}

{ // Client title revision sync: same-day JournalSync & AutoLog, protections, LLM preservation, legacy catch-up
  const sidWb = "wb-retitle-1";
  const sidWiki = "claude-wiki-retitle";
  const sidLlm = "llm-preserve-1";
  const sidHand = "hand-edited-1";
  const sidMatched = "matched-user-1";
  const sidMergeA = "merge-a-1";
  const sidMergeB = "merge-b-1";
  const sidDone = "done-locked-1";
  const sidLegacy = "legacy-rec-1";

  const todayMs = startOfDay(Date.now(), DEFAULTS) + 600 * 60000;
  const list = [
    { sid: sidWb, agent: "workbuddy", min: 12, segs: [[600, 612]], out: 800, title: "了解开源软件许可种类和基本要求" },
    { sid: sidWiki, agent: "claude", min: 10, segs: [[615, 625]], out: 500, cwd: "/ws/2026-售前工厂", title: "初始标题" },
    { sid: sidLlm, agent: "codex", min: 8, segs: [[630, 638]], out: 300, title: "初始原生标题" },
    { sid: sidHand, agent: "claude", min: 8, segs: [[640, 648]], out: 300, title: "旧标题" },
    { sid: sidMatched, agent: "claude", min: 8, segs: [[650, 658]], out: 300, title: "手写匹配任务" },
    { sidMergeA, agent: "codex", min: 6, segs: [[660, 666]], out: 200, title: "合并任务A" },
    { sidMergeB, agent: "codex", min: 6, segs: [[666, 672]], out: 200, title: "合并任务B" },
    { sid: sidDone, agent: "claude", min: 6, segs: [[675, 681]], out: 200, title: "已完成初稿" },
    { sidLegacy, agent: "workbuddy", min: 6, segs: [[685, 691]], out: 200, title: "旧记录缺clientTitle" },
  ];
  const meta = {
    [sidWb]: { agent: "workbuddy", state: "wait", lastAt: todayMs, title: "开源软件许可传染性", clientTitle: true, rounds: [{ n: 1, at: todayMs, ask: "开源", said: "完" }] },
    [sidWiki]: { agent: "claude", cwd: "/ws/2026-售前工厂", state: "run", lastAt: todayMs, title: "知识库安装和使用", clientTitle: true, rounds: [{ n: 1, at: todayMs }] },
    [sidLlm]: { agent: "codex", state: "wait", lastAt: todayMs, title: "初始原生标题", clientTitle: true, rounds: [{ n: 1, at: todayMs }] },
    [sidHand]: { agent: "claude", state: "wait", lastAt: todayMs, title: "用户改过不能覆盖", clientTitle: true, customTitle: true, rounds: [{ n: 1, at: todayMs }] },
    [sidMatched]: { agent: "claude", state: "wait", lastAt: todayMs, title: "新客户端标题不覆盖绑定项", clientTitle: true, rounds: [{ n: 1, at: todayMs }] },
    [sidMergeA]: { agent: "codex", state: "wait", lastAt: todayMs, title: "合并新标题A", clientTitle: true, rounds: [{ n: 1, at: todayMs }] },
    [sidMergeB]: { agent: "codex", state: "wait", lastAt: todayMs, title: "合并任务B", clientTitle: true, rounds: [{ n: 1, at: todayMs }] },
    [sidDone]: { agent: "claude", state: "wait", lastAt: todayMs, title: "已完成新标题", clientTitle: true, rounds: [{ n: 1, at: todayMs }] },
    [sidLegacy]: { agent: "workbuddy", state: "wait", lastAt: todayMs, title: "补同步的旧记录新名", clientTitle: true, rounds: [{ n: 1, at: todayMs }] },
  };
  const initialJournal = [
    "- DOING 开源软件研究",
    "\t- TOREVIEW 🤖 **了解开源软件许可种类和基本要求** ^wb-1",
    "- DOING 🤖 **[[2026-售前工厂|售前工厂]] -> 初始标题** ^cl-wiki1",
    "- DOING 🤖 **用户自己改过的标题** ^cl-hand1",
    "- DOING 手写匹配任务 ^usr-match1",
    "- DOING 🤖 **合并共享条目** ^cx-merge1",
    "- DONE 🤖 **已完成初稿** ^cl-done1",
    "- PAUSED 🤖 **旧记录缺clientTitle** ^wb-leg1",
  ].join("\n");

  const p = fakePlugin(initialJournal, list, meta, { recordRules: { projectWikiLink: true } });
  const day = p.day;
  p.settings.autoLogState = {
    [day]: {
      [sidWb]: { key: "🤖 **了解开源软件许可种类和基本要求**", label: "🤖 **了解开源软件许可种类和基本要求**", blockId: "wb-1", agent: "workbuddy", status: "paused", created: true, clientTitle: "了解开源软件许可种类和基本要求" },
      [sidWiki]: { key: "🤖 **[[2026-售前工厂|售前工厂]] -> 初始标题**", label: "🤖 **[[2026-售前工厂|售前工厂]] -> 初始标题**", blockId: "cl-wiki1", agent: "claude", proj: "2026-售前工厂", status: "doing", created: true, clientTitle: "初始标题" },
      [sidHand]: { key: "🤖 **旧标题**", label: "🤖 **旧标题**", blockId: "cl-hand1", agent: "claude", status: "paused", created: true, clientTitle: "旧标题" },
      [sidMatched]: { key: "手写匹配任务", label: "手写匹配任务", blockId: "usr-match1", agent: "claude", status: "doing", created: false, clientTitle: "手写匹配任务" },
      [sidMergeA]: { key: "🤖 **合并共享条目**", label: "🤖 **合并共享条目**", blockId: "cx-merge1", agent: "codex", status: "doing", created: true, clientTitle: "合并任务A" },
      [sidMergeB]: { key: "🤖 **合并共享条目**", label: "🤖 **合并共享条目**", blockId: "cx-merge1", agent: "codex", status: "doing", created: true, clientTitle: "合并任务B" },
      [sidDone]: { key: "🤖 **已完成初稿**", label: "🤖 **已完成初稿**", blockId: "cl-done1", agent: "claude", status: "done", created: true, clientTitle: "已完成初稿" },
      [sidLegacy]: { key: "🤖 **旧记录缺clientTitle**", label: "🤖 **旧记录缺clientTitle**", blockId: "wb-leg1", agent: "workbuddy", status: "paused", created: true },
    },
  };
  p.settings.workLog = { [day]: { "🤖 **了解开源软件许可种类和基本要求**": [[600, 612]] } };
  p.usage.titles = new Map(Object.entries(meta).map(([k, v]) => [k, v.title]));
  p.usage.clientTitles = new Set(Object.keys(meta));
  p.usage.customTitles = new Set([sidHand]);
  p.usage.hasClientTitle = (sid) => p.usage.clientTitles.has(sid);

  const js = new JournalSync(p);
  await js.run({ force: true });

  check("JournalSync retitles indented TOREVIEW WorkBuddy, wiki-linked item, and legacy record while preserving hand-edited/matched/merged/DONE",
    p.journal.includes("\t- TOREVIEW 🤖 **开源软件许可传染性** ^wb-1")
    && p.journal.includes("- DOING 🤖 **[[2026-售前工厂|售前工厂]] -> 知识库安装和使用** ^cl-wiki1")
    && p.journal.includes("- PAUSED 🤖 **补同步的旧记录新名** ^wb-leg1")
    && p.journal.includes("- TOREVIEW 🤖 **用户自己改过的标题** ^cl-hand1")
    && p.journal.includes("- TOREVIEW 手写匹配任务 ^usr-match1")
    && p.journal.includes("- TOREVIEW 🤖 **合并共享条目** ^cx-merge1")
    && !p.journal.includes("合并新标题A")
    && !p.journal.includes("用户改过不能覆盖")
    && p.journal.includes("- DONE 🤖 **已完成初稿** ^cl-done1"),
    p.journal);
  check("workLog key migrates cleanly when auto-created line retitles",
    !Object.hasOwn(p.settings.workLog[day], "🤖 **了解开源软件许可种类和基本要求**")
    && Array.isArray(p.settings.workLog[day]["🤖 **开源软件许可传染性**"]),
    p.settings.workLog[day]);

  const journalAfterFirst = p.journal;
  await js.run({ force: true });
  check("JournalSync client title sync is idempotent on repeat run",
    p.journal === journalAfterFirst && p.settings.autoLogState[day][sidLegacy].clientTitle === "补同步的旧记录新名",
    { journal: p.journal, rec: p.settings.autoLogState[day][sidLegacy] });

  // New session with native clientTitle aligns immediately on creation and updates when clientTitle revises
  const pLlm = fakePlugin("", [list[2]], { [sidLlm]: meta[sidLlm] });
  pLlm.usage.titles = new Map([[sidLlm, "初始原生标题"]]);
  pLlm.usage.clientTitles = new Set([sidLlm]);
  pLlm.usage.customTitles = new Set();
  pLlm.usage.hasClientTitle = (sid) => pLlm.usage.clientTitles.has(sid);
  const alLlm = new AutoLog(pLlm);
  alLlm.nowMin = () => 642;
  alLlm.ask = async () => new Map([[sidLlm, { label: "模型总结任务名", slug: "llm-task", summary: "ok", matchKey: null, done: false, todos: [], skip: false, fromLlm: true }]]);
  await alLlm.runOnce({ fallback: true, manual: true, notify: false });
  check("AutoLog aligns newly created line with native clientTitle immediately",
    pLlm.journal.includes("**初始原生标题**") && pLlm.settings.autoLogState[pLlm.day][sidLlm].clientTitle === "初始原生标题",
    { j: pLlm.journal, rec: pLlm.settings.autoLogState[pLlm.day][sidLlm] });

  pLlm.usage.titles.set(sidLlm, "客户端后来修订的新名字");
  pLlm.usage.meta.get(sidLlm).title = "客户端后来修订的新名字";
  await alLlm.runOnce({ fallback: true, manual: true, notify: false });
  check("AutoLog updates line once clientTitle later revises",
    pLlm.journal.includes("**客户端后来修订的新名字**") && pLlm.settings.autoLogState[pLlm.day][sidLlm].clientTitle === "客户端后来修订的新名字",
    pLlm.journal);

  // New session WITHOUT native clientTitle uses LLM summary, seeds menuBarAutoTitles, and upgrades if clientTitle arrives later
  const sidAuto = "auto-seed-1";
  const pAuto = fakePlugin("", [{ sid: sidAuto, agent: "antigravity", min: 8, segs: [[630, 638]], out: 300, title: "原始提示词" }], {
    [sidAuto]: { agent: "antigravity", state: "wait", lastAt: todayMs, title: "原始提示词", rounds: [{ n: 1, at: todayMs }] },
  });
  pAuto.usage.titles = new Map();
  pAuto.usage.clientTitles = new Set();
  pAuto.usage.customTitles = new Set();
  pAuto.usage.hasClientTitle = (sid) => pAuto.usage.clientTitles.has(sid);
  const alAuto = new AutoLog(pAuto);
  alAuto.nowMin = () => 642;
  alAuto.ask = async () => new Map([[sidAuto, { label: "模型生成一致标题", slug: "auto-seed", summary: "ok", matchKey: null, done: false, todos: [], skip: false, fromLlm: true }]]);
  await alAuto.runOnce({ fallback: true, manual: true, notify: false });
  check("AutoLog seeds menuBarAutoTitles from LLM summary when session has no native clientTitle",
    pAuto.journal.includes("**模型生成一致标题**")
    && pAuto.settings.menuBarAutoTitles?.[sidAuto]?.title === "模型生成一致标题"
    && pAuto.settings.autoLogState[pAuto.day][sidAuto].autoTitle === "模型生成一致标题",
    { j: pAuto.journal, autoTitles: pAuto.settings.menuBarAutoTitles, rec: pAuto.settings.autoLogState[pAuto.day][sidAuto] });

  pAuto.usage.titles.set(sidAuto, "客户端补齐的新标题");
  pAuto.usage.clientTitles.add(sidAuto);
  pAuto.usage.meta.get(sidAuto).title = "客户端补齐的新标题";
  pAuto.usage.meta.get(sidAuto).clientTitle = true;
  await alAuto.runOnce({ fallback: true, manual: true, notify: false });
  check("AutoLog upgrades seeded autoTitle to native clientTitle once client provides one",
    pAuto.journal.includes("**客户端补齐的新标题**")
    && pAuto.settings.autoLogState[pAuto.day][sidAuto].clientTitle === "客户端补齐的新标题"
    && pAuto.settings.autoLogState[pAuto.day][sidAuto].autoTitle === undefined,
    { j: pAuto.journal, rec: pAuto.settings.autoLogState[pAuto.day][sidAuto] });
}

{ // Cross-day client title revision updates both origin day line and today's ad-cont alias via JournalSync & AutoLog
  const cfg = deepMerge(DEFAULTS, { journalFormat: "YYYY_MM_DD", journalFolder: "日记" });
  const today = dayKeyToday(cfg);
  const midnight = startOfDay(Date.now(), cfg);
  const yesterday = dayKey(midnight - 12 * 3600e3, cfg);
  const sidCrossAuto = "cross-retitle-auto-1";
  const sidCrossSync = "cross-retitle-sync-1";
  const sidCrossHand = "cross-retitle-hand-1";

  const files = {
    [`日记/${yesterday}.md`]: [
      "- PAUSED 🤖 **旧跨天任务A** ^cl-cr1",
      "\t- ⏱ 23:10–23:30 · 共 20m · Claude",
      "- PAUSED 🤖 **旧跨天任务B** ^wb-cr2",
      "\t- ⏱ 23:35–23:50 · 共 15m · WorkBuddy",
      "- PAUSED 🤖 **手改续聊原任务** ^cl-cr3",
      "\t- ⏱ 23:50–23:55 · 共 5m · Claude",
    ].join("\n") + "\n",
    [`日记/${today}.md`]: [
      J.crossDayRefLine({ sid: sidCrossSync, originBase: yesterday, blockId: "wb-cr2", title: "旧跨天任务B", segs: [[30, 45]], agent: "WorkBuddy", rounds: { from: 11, to: 14 } }),
      "- 📎 续聊 [[" + yesterday + "#^cl-cr3|手改过别动我]] · 手写备注 · Claude <!-- ad-cont:" + J.shortSessionId(sidCrossHand) + ":00000000 -->",
    ].join("\n") + "\n",
  };
  const summaryMap = {
    [yesterday]: { list: [] },
    [today]: { list: [{ sid: sidCrossAuto, agent: "claude", min: 15, segs: [[60, 75]], title: "修订后跨天任务A" }] },
  };
  const meta = new Map([
    [sidCrossAuto, { agent: "claude", state: "wait", startedAt: midnight - 3600e3, lastAt: midnight + 75 * 60000, title: "修订后跨天任务A", clientTitle: true, rounds: [{ n: 10, at: midnight + 65 * 60000 }] }],
    [sidCrossSync, { agent: "workbuddy", state: "wait", startedAt: midnight - 3600e3, lastAt: midnight + 45 * 60000, title: "修订后跨天任务B", clientTitle: true, customTitle: true, rounds: [{ n: 14, at: midnight + 45 * 60000 }] }],
    [sidCrossHand, { agent: "claude", state: "wait", startedAt: midnight - 3600e3, lastAt: midnight + 15 * 60000, title: "修订后任务C", clientTitle: true, rounds: [{ n: 2, at: midnight + 15 * 60000 }] }],
  ]);
  cfg.autoLogState = {
    [yesterday]: {
      [sidCrossAuto]: { key: "🤖 **旧跨天任务A**", label: "🤖 **旧跨天任务A**", blockId: "cl-cr1", agent: "claude", status: "paused", created: true, clientTitle: "旧跨天任务A" },
      [sidCrossSync]: { key: "🤖 **旧跨天任务B**", label: "🤖 **旧跨天任务B**", blockId: "wb-cr2", agent: "workbuddy", status: "paused", created: true, clientTitle: "旧跨天任务B" },
      [sidCrossHand]: { key: "🤖 **手改续聊原任务**", label: "🤖 **手改续聊原任务**", blockId: "cl-cr3", agent: "claude", status: "paused", created: true, clientTitle: "手改续聊原任务" },
    },
  };
  const clientTitles = new Set([sidCrossAuto, sidCrossSync, sidCrossHand]);
  const customTitles = new Set([sidCrossSync]);
  const titles = new Map([[sidCrossAuto, "修订后跨天任务A"], [sidCrossSync, "修订后跨天任务B"], [sidCrossHand, "修订后任务C"]]);
  const p = {
    settings: cfg,
    jobs: {},
    app: {
      vault: {
        getAbstractFileByPath: (path) => (Object.hasOwn(files, path) ? { path, extension: "md" } : null),
        read: async (f) => files[f.path],
        process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
      },
      workspace: { iterateAllLeaves() {} },
      plugins: { plugins: {} },
    },
    usage: {
      summary: (d) => summaryMap[d] || { list: [] },
      meta,
      titles,
      clientTitles,
      customTitles,
      hasClientTitle: (sid) => clientTitles.has(sid),
      archived: new Set(),
      archivedClaude: new Set(),
    },
    saveSettings: async () => {},
    refreshUI() {},
    scanNow: async () => {},
  };

  // First verify JournalSync.syncNotes updates cross-day origin & today's untouched ad-cont ref while keeping hand-edited ad-cont intact
  const js = new JournalSync(p);
  await js.run({ force: true });
  check("JournalSync syncCrossDayClientTitles updates origin day and today's ad-cont alias while preserving hand-edited ad-cont",
    files[`日记/${yesterday}.md`].includes("- PAUSED 🤖 **修订后跨天任务B** ^wb-cr2")
    && files[`日记/${today}.md`].includes(`[[${yesterday}#^wb-cr2|修订后跨天任务B]]`)
    && files[`日记/${yesterday}.md`].includes("- PAUSED 🤖 **修订后任务C** ^cl-cr3")
    && files[`日记/${today}.md`].includes(`[[${yesterday}#^cl-cr3|手改过别动我]] · 手写备注`),
    { y: files[`日记/${yesterday}.md`], t: files[`日记/${today}.md`] });

  // Then verify AutoLog.run updates cross-day active origin & today's ad-cont alias too
  const al = new AutoLog(p);
  al.nowMin = () => 90;
  await al.run();
  check("AutoLog updates active cross-day origin title and propagates new alias into today's ad-cont ref",
    files[`日记/${yesterday}.md`].includes("**修订后跨天任务A** ^cl-cr1")
    && files[`日记/${today}.md`].includes(`[[${yesterday}#^cl-cr1|修订后跨天任务A]]`),
    { y: files[`日记/${yesterday}.md`], t: files[`日记/${today}.md`] });
}
{ // Cross-day alias single-source sanitization, self-heal, and manual origin edit preservation (no ping-pong)
  check("formatCrossDayAlias strips robot mark, bold wrapper, priority tag, time span, wikilink, and blockId",
    typeof J.formatCrossDayAlias === "function"
    && J.formatCrossDayAlias("🤖 **[[proj]] -> 标题**") === "proj -> 标题"
    && J.formatCrossDayAlias("[#A] 🤖 12:08-12:11 [[proj]] -> 标题 ^cl-abc123") === "proj -> 标题"
    && J.crossDayRefLine({
      sid: "alias-clean-1",
      originBase: "2026_12_25",
      blockId: "agy-r1",
      title: "[#A] 🤖 12:08-12:11 **[[proj]] -> 标题** ^agy-r1",
      segs: [[10, 20]],
      agent: "Antigravity",
    }).includes("[[2026_12_25#^agy-r1|proj -> 标题]]"));

  const cfg = deepMerge(DEFAULTS, { journalFormat: "YYYY_MM_DD", journalFolder: "日记" });
  const today = dayKeyToday(cfg);
  const midnight = startOfDay(Date.now(), cfg);
  const yesterday = dayKey(midnight - 12 * 3600e3, cfg);
  const sidClean = "cont-stay-clean-1";
  const sidDirty = "cont-self-heal-1";
  const sidEdited = "cont-manual-origin-1";
  const dirtyBody = `- 📎 续聊 [[${yesterday}#^agy-r2|🤖 nautilus-spiral-app -> 把review loop加强确定性]] · 01:00–01:20 · 第 33 轮 · Antigravity`;
  const dirtyLine = `${dirtyBody} <!-- ad-cont:${J.shortSessionId(sidDirty)}:${J.clockHash(dirtyBody)} -->`;

  const files = {
    [`日记/${yesterday}.md`]: [
      "- PAUSED 🤖 **[[nautilus-spiral-app]] -> 保持干净不污染** ^agy-r1",
      "\t- ⏱ 23:10–23:30 · 共 20m · Antigravity",
      "- PAUSED 🤖 **[[nautilus-spiral-app]] -> 把review loop加强确定性** ^agy-r2",
      "\t- ⏱ 23:35–23:50 · 共 15m · Antigravity",
      "- PAUSED 🤖 **手改过的昨日标题** ^cl-r3",
      "\t- ⏱ 23:50–23:55 · 共 5m · Claude",
    ].join("\n") + "\n",
    [`日记/${today}.md`]: [
      J.crossDayRefLine({ sid: sidClean, originBase: yesterday, blockId: "agy-r1", title: "nautilus-spiral-app -> 保持干净不污染", segs: [[10, 20]], agent: "Antigravity", rounds: { from: 10, to: 12 } }),
      dirtyLine,
      J.crossDayRefLine({ sid: sidEdited, originBase: yesterday, blockId: "cl-r3", title: "手改过的昨日标题", segs: [[25, 30]], agent: "Claude", rounds: { from: 2, to: 3 } }),
    ].join("\n") + "\n",
  };
  const meta = new Map([
    [sidClean, { agent: "antigravity", state: "wait", startedAt: midnight - 3600e3, lastAt: midnight + 20 * 60000, title: "保持干净不污染", clientTitle: true, rounds: [{ n: 12, at: midnight + 20 * 60000 }] }],
    [sidDirty, { agent: "antigravity", state: "wait", startedAt: midnight - 3600e3, lastAt: midnight + 30 * 60000, title: "把review loop加强确定性", clientTitle: true, rounds: [{ n: 33, at: midnight + 30 * 60000 }] }],
    [sidEdited, { agent: "claude", state: "wait", startedAt: midnight - 3600e3, lastAt: midnight + 30 * 60000, title: "旧标题", clientTitle: true, rounds: [{ n: 3, at: midnight + 30 * 60000 }] }],
  ]);
  cfg.autoLogState = {
    [yesterday]: {
      [sidClean]: { key: "🤖 **[[nautilus-spiral-app]] -> 保持干净不污染**", label: "🤖 **[[nautilus-spiral-app]] -> 保持干净不污染**", blockId: "agy-r1", agent: "antigravity", status: "paused", created: true, clientTitle: "保持干净不污染" },
      [sidDirty]: { key: "🤖 **[[nautilus-spiral-app]] -> 把review loop加强确定性**", label: "🤖 **[[nautilus-spiral-app]] -> 把review loop加强确定性**", blockId: "agy-r2", agent: "antigravity", status: "paused", created: true, clientTitle: "把review loop加强确定性" },
      [sidEdited]: { key: "🤖 **旧标题**", label: "🤖 **旧标题**", blockId: "cl-r3", agent: "claude", status: "paused", created: true, clientTitle: "旧标题" },
    },
  };
  const clientTitles = new Set([sidClean, sidDirty, sidEdited]);
  const titles = new Map([[sidClean, "保持干净不污染"], [sidDirty, "把review loop加强确定性"], [sidEdited, "旧标题"]]);
  const p = {
    settings: cfg,
    jobs: {},
    app: {
      vault: {
        getAbstractFileByPath: (path) => (Object.hasOwn(files, path) ? { path, extension: "md" } : null),
        read: async (f) => files[f.path],
        process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
      },
      workspace: { iterateAllLeaves() {} },
      plugins: { plugins: {} },
    },
    usage: {
      summary: () => ({ list: [] }),
      meta,
      titles,
      clientTitles,
      customTitles: new Set(),
      hasClientTitle: (sid) => clientTitles.has(sid),
      archived: new Set(),
      archivedClaude: new Set(),
    },
    saveSettings: async () => {},
    refreshUI() {},
    scanNow: async () => {},
  };

  const js = new JournalSync(p);
  await js.run({ force: true });
  const todayOut = files[`日记/${today}.md`];
  check("syncCrossDayClientTitles keeps clean alias clean, self-heals 🤖 alias, and preserves manually edited origin title",
    todayOut.includes(`[[${yesterday}#^agy-r1|nautilus-spiral-app -> 保持干净不污染]]`)
    && !todayOut.includes("🤖 nautilus-spiral-app -> 保持干净不污染")
    && todayOut.includes(`[[${yesterday}#^agy-r2|nautilus-spiral-app -> 把review loop加强确定性]]`)
    && !todayOut.includes("🤖 nautilus-spiral-app -> 把review loop加强确定性")
    && todayOut.includes(`[[${yesterday}#^cl-r3|手改过的昨日标题]]`),
    { todayOut });
}
{ // 跨层时间追踪修复回归：sessionRecordSpan 末轮未收尾、跨午夜 originDay 时段、TOREVIEW 同步 ⏱ 及 AutoLog 假编辑 hold
  const baseDay = new Date();
  baseDay.setHours(0, 0, 0, 0);
  const t0941 = baseDay.getTime() + 9 * 3600e3 + 41 * 60e3;
  const t0946 = baseDay.getTime() + 9 * 3600e3 + 46 * 60e3;
  const oldOff = J.dayOffset();
  J.setDayOffset(0);
  try {
    const span = J.sessionRecordSpan({
      segs: [],
      meta: { state: "wait", lastAt: t0946, rounds: [{ n: 1, at: t0941, doneAt: 0 }] },
      kw: "DOING",
      now: t0946 + 60e3,
    });
    check("sessionRecordSpan uses Math.max(meta.lastAt, roundLastAt) when round has no doneAt",
      span.start === "09:41" && span.end === "09:46", span);
  } finally {
    J.setDayOffset(oldOff);
  }

  const today = dayKeyToday({ dayCutoff: 0 });
  const yesterday = dayKey(Date.now() - 86400e3, { dayCutoff: 0 });
  const sidAutoCross = "cross-mid-auto-1";
  const sidLinkedCross = "cross-mid-link-1";
  const sidYesterdayOnly = "cross-yest-only-1";
  const sidSplitToday = "cross-split-today-1";
  const files = {
    [`日记/${yesterday}.md`]: [
      "---",
      "## 正在做",
      `- DOING 🤖 22:48-23:55 **跨午夜自动** ^agy-cm1`,
      `- DOING 🤖 22:52-23:58 **跨午夜手绑** ^agy-cm2`,
      `\t- 🔗 [Antigravity：跨午夜手绑](obsidian://agent-deck?do=open&agent=antigravity&sid=${sidLinkedCross})`,
      `- DOING 🤖 09:41-09:41 **昨日已停** ^agy-cm3`,
      `- DOING 🤖 23:10-23:50 **已拆分次日** ^agy-cm4`,
      "---",
    ].join("\n") + "\n",
    [`日记/${today}.md`]: "---\n## 正在做\n- DOING 🤖 00:00-00:20 **已拆分次日新条** ^agy-cm5\n---\n",
  };
  const summaryMap = {
    [yesterday]: {
      list: [
        { sid: sidAutoCross, agent: "antigravity", segs: [[22 * 60 + 48, 24 * 60]], out: 100, fresh: 200 },
        { sid: sidLinkedCross, agent: "antigravity", segs: [[22 * 60 + 52, 24 * 60]], out: 100, fresh: 200 },
        { sid: sidYesterdayOnly, agent: "antigravity", segs: [[9 * 60 + 42, 9 * 60 + 47]], out: 50, fresh: 50 },
        { sid: sidSplitToday, agent: "antigravity", segs: [[23 * 60 + 10, 23 * 60 + 50]], out: 80, fresh: 80 },
      ],
    },
    [today]: {
      list: [
        { sid: sidAutoCross, agent: "antigravity", segs: [[1, 25]], out: 50, fresh: 100 },
        { sid: sidLinkedCross, agent: "antigravity", segs: [[0, 25]], out: 50, fresh: 100 },
        { sid: sidSplitToday, agent: "antigravity", segs: [[0, 20]], out: 40, fresh: 40 },
      ],
    },
  };
  const cfg = deepMerge(DEFAULTS, {
    dayCutoff: 0,
    recordRules: { showTimeRange: true },
    autoLogState: {
      [yesterday]: {
        [sidAutoCross]: { key: "🤖 **跨午夜自动**", label: "🤖 **跨午夜自动**", blockId: "agy-cm1", agent: "antigravity", status: "doing" },
        [sidYesterdayOnly]: { key: "🤖 **昨日已停**", label: "🤖 **昨日已停**", blockId: "agy-cm3", agent: "antigravity", status: "doing" },
        [sidSplitToday]: { key: "🤖 **已拆分次日**", label: "🤖 **已拆分次日**", blockId: "agy-cm4", agent: "antigravity", status: "doing" },
      },
      [today]: {
        [sidSplitToday]: { key: "🤖 **已拆分次日新条**", label: "🤖 **已拆分次日新条**", blockId: "agy-cm5", agent: "antigravity", status: "doing" },
      },
    },
  });
  const meta = new Map([
    [sidAutoCross, { sid: sidAutoCross, agent: "antigravity", state: "wait", lastAt: baseDay.getTime() + 25 * 60e3 }],
    [sidLinkedCross, { sid: sidLinkedCross, agent: "antigravity", state: "wait", lastAt: baseDay.getTime() + 25 * 60e3 }],
    [sidYesterdayOnly, { sid: sidYesterdayOnly, agent: "antigravity", state: "wait", lastAt: t0946 - 86400e3 }],
    [sidSplitToday, { sid: sidSplitToday, agent: "antigravity", state: "wait", lastAt: baseDay.getTime() + 20 * 60e3 }],
  ]);
  const p = {
    settings: cfg,
    jobs: {},
    app: {
      vault: {
        getAbstractFileByPath: (path) => (Object.hasOwn(files, path) ? { path, extension: "md" } : null),
        read: async (f) => files[f.path],
        process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
      },
      workspace: { iterateAllLeaves() {} },
      plugins: { plugins: {} },
    },
    usage: { summary: (d) => summaryMap[d] || { list: [] }, meta, archived: new Set(), archivedClaude: new Set() },
    saveSettings: async () => {},
    refreshUI() {},
    scanNow: async () => {},
  };
  const js = new JournalSync(p);
  files[`日记/${yesterday}.md`] = js.transformNoteText(files[`日记/${yesterday}.md`], new Map(), { isJournal: false, noteDay: yesterday }).next;
  check("JournalSync keeps 22:48 origin start and writes ⏱ on TOREVIEW under showTimeRange=true (auto)",
    files[`日记/${yesterday}.md`].includes("- TOREVIEW 🤖 22:48-00:25 **跨午夜自动** ^agy-cm1")
    && files[`日记/${yesterday}.md`].includes("\t- ⏱ 22:48–00:25 · 共 1h36m"),
    files[`日记/${yesterday}.md`]);
  check("JournalSync keeps 22:52 origin start and writes ⏱ on TOREVIEW under showTimeRange=true (linked)",
    files[`日记/${yesterday}.md`].includes("- TOREVIEW 🤖 22:52-00:25 **跨午夜手绑** ^agy-cm2")
    && files[`日记/${yesterday}.md`].includes("\t- ⏱ 22:52–00:25 · 共 1h33m"),
    files[`日记/${yesterday}.md`]);
  check("JournalSync recovers yesterday-only session segments instead of keeping stale 09:41-09:41",
    files[`日记/${yesterday}.md`].includes("- TOREVIEW 🤖 09:42-09:47 **昨日已停** ^agy-cm3"),
    files[`日记/${yesterday}.md`]);
  check("JournalSync does not merge split today entry back into yesterday entry",
    files[`日记/${yesterday}.md`].includes("- TOREVIEW 🤖 23:10-23:50 **已拆分次日** ^agy-cm4"),
    files[`日记/${yesterday}.md`]);

  // AutoLog second pass on TOREVIEW/NEEDOK must not set false rec.hold, and still ensures ⏱ if JournalSync flipped TOREVIEW first
  const sidRace = "race-toreview-1";
  const racePlugin = fakePlugin(
    "---\n## 正在做\n- DOING 🤖 10:00-10:10 **竞态条** ^agy-race1\n---\n",
    [{ sid: sidRace, agent: "antigravity", min: 15, segs: [[600, 615]], out: 100, fresh: 50 }],
    { [sidRace]: { sid: sidRace, agent: "antigravity", state: "wait", lastAt: baseDay.getTime() + 10 * 3600e3 + 15 * 60e3 } },
    { dayCutoff: 0, recordRules: { showTimeRange: true }, autoLogState: { [today]: { [sidRace]: { key: "🤖 **竞态条**", label: "🤖 **竞态条**", blockId: "agy-race1", agent: "antigravity", status: "doing" } } } },
  );
  // First JournalSync flips DOING -> TOREVIEW and writes ⏱
  const raceJs = new JournalSync(racePlugin);
  racePlugin.journal = raceJs.keywords(racePlugin.journal, null, { noteDay: today });
  // Simulate an existing TOREVIEW line missing its ⏱ before AutoLog sees doneHint
  racePlugin.journal = racePlugin.journal.replace(/\n\t- ⏱[^\n]*/, "");
  racePlugin.settings.autoLogState[today][sidRace].doneHint = true;
  const raceAl = new AutoLog(racePlugin);
  raceAl.nowMin = () => 700;
  await raceAl.run();
  check("AutoLog writes ⏱ even when JournalSync already flipped line to TOREVIEW, and sets no false hold on next pass",
    racePlugin.journal.includes("- TOREVIEW 🤖 10:00-10:15 **竞态条**")
    && racePlugin.journal.includes("\t- ⏱ 10:00–10:15 · 共 15m"),
    racePlugin.journal);
  await raceAl.run();
  const raceRec = racePlugin.settings.autoLogState[today][sidRace];
  check("AutoLog second pass on TOREVIEW keeps autoKw without false user-edit hold",
    raceRec.autoKw === "TOREVIEW" && !raceRec.hold,
    raceRec);

  // archivePastDays merges yesterday + shifted today segments into yesterday DONE & ⏱
  p.usage.archived.add(sidAutoCross);
  const archAl = new AutoLog(p);
  const archived = await archAl.archivePast(p.usage.archived, today);
  check("archivePastDays merges cross-midnight segments into yesterday DONE and ⏱",
    archived.length > 0
    && files[`日记/${yesterday}.md`].includes("- DONE 🤖 22:48-00:25 **跨午夜自动**")
    && files[`日记/${yesterday}.md`].includes("\t- ⏱ 22:48–00:25 · 共 1h36m"),
    { archived, y: files[`日记/${yesterday}.md`] });
}
assert.equal(fail, 0, `${fail} AutoLog check(s) failed`);
});

test("journal lookup keeps link, block, turn and title priority across fenced and duplicate lines", () => {
  const sid = "11111111-2222-3333-4444-555555555555";
  const link = J.linkLine("  ", "codex", "显式绑定", sid);
  const note = [
    "~~~", "- TODO 示例 ^target", link, "~~~",
    "- PAUSED 同名", "  - 第1轮：记录 " + J.turnMarker(sid, 1),
    "- TODO 前缀 ^target-more", "- ⏱ 手写 ^target",
    "- DOING 手改标题 ^target", "- TODO 同名 ^target",
    "- PAUSED 显式绑定",
  ].join("\r\n");
  const linked = note + "\r\n" + link;
  assert.equal(J.findTask(linked, "同名", "target", sid).line, 10);
  assert.equal(J.findTask(note, "同名", "target", sid).line, 8);
  assert.equal(J.findTaskByBlockId(note, "target").line, 8);
  assert.equal(J.findTask(note, "同名", "missing", sid).line, 4);
  assert.equal(J.findSessionTask(note, sid).line, 4);
  const encoded = "- DOING 手写标题\n  - 🔗 [会话](obsidian://agent-deck?do=open&agent=claude&sid=a%2Fb)";
  assert.equal(J.findSessionTask(encoded, "a/b").line, 0);
  const marked = "- DOING 手写标题\n  - 回复 " + J.turnMarker(sid, 2);
  assert.equal(J.findSessionTask(marked, sid).line, 0);
  assert.equal(J.findSessionTask(marked, "absent"), null);
  assert.equal(J.findTask(note, "同名").line, 9);
  assert.equal(J.kwLine("- 第1轮：用户块 ^123456").blockId, "123456");
  assert.equal(J.kwLine("- 第1轮：自动记录"), null);
});

test("cleanup recognizes every done form and leaves active, deferred and fenced identifiers intact", () => {
  const id = J.makeBlockId("end");
  const child = J.makeBlockId("active");
  const marker = J.turnMarker("end", 1);
  const statuses = new Map([["✅", { type: "DONE" }]]);
  for (const kw of [...J.DONE_KWS, "done", "[x]", "[-]", "[✅]"]) {
    const line = `- ${kw} 🤖 收尾 ^${id}`;
    const rest = [`  - DOING 继续 ^${child}`, "~~~", line, "~~~"];
    const note = [line, "  - 第1轮：记录 " + marker, ...rest].join("\r\n");
    const cleaned = J.cleanCompletedIdentifiers(note, new Set(), null, statuses);
    assert.equal(cleaned, [`- ${kw} 🤖 收尾`, "  - 第1轮：记录", ...rest].join("\r\n"));
    assert.equal(J.cleanCompletedIdentifiers(note, new Set(), null, statuses, { deferIds: new Set([id]) }), note);
  }
  assert.equal(J.cleanCompletedIdentifiers("a\nb\r\nc"), "a\r\nb\r\nc");
});

test("a completed parent with no title stops owning records after its last identifier is stripped", () => {
  const child = "  - 📋 手写 " + J.turnMarker("child", 1);
  assert.equal(J.cleanCompletedIdentifiers("- CANCELED ^ad-old\n" + child), "- CANCELED\n" + child);
});
