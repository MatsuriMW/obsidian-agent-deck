// Consolidated test suite: staged-queue.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from staged-queue.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { DEFAULT_WIP_LIMIT,
  AMBIENT_TTL_MS,
  resolveWipLimit,
  pruneAmbientMap,
  isAmbientSession,
  setAmbientSession,
  splitFocusAndAmbient,
  countFocusActive,
  extractStagedTasks,
  stagedQueueSignature,
  shouldNudgeSlotPull,
  formatCaptureBlock,
  appendCaptureToJournal } = await import('../src/delegation/staged-queue.js');
const { inboxSorted } = await import('../src/notes/reply-inbox.js');

test("extractStagedTasks detects todo4AI/TODO4AI/todo4ai and unbound drafts while skipping bound/fenced/child lines", () => {
  const md = [
    "# 今日日记",
    "- todo4AI 调研新方案 @claude/sonnet",
    "  - 待派发子项 1",
    "  - 待派发子项 2",
    "    - todo4AI 嵌套子块不应重复计入",
    "- TODO4AI 已经派发的任务 ^ad-bound-1",
    "  - 🔗 [Codex](codex://threads/11111111-2222-3333-4444-555555555555)",
    "- TODO 挂了派发草稿的任务 ^ad-draft-1",
    "  - 📝 [[Agent Deck/派发/draft-1.md|派发草稿]]",
    "  - 补充细节",
    "- QUEUED 排队续跑中（不应算待派发）",
    "- todo4ai 正在启动的任务 ^ad-active-job",
    "```markdown",
    "- todo4AI 代码块示例不应算待派发",
    "```",
  ].join("\n");

  const items = extractStagedTasks(md, {
    path: "日记/2026-12-02.md",
    jobs: {
      j1: { id: "j1", path: "日记/2026-12-02.md", blockId: "ad-active-job", state: "running" },
    },
    defaultAgent: "codex",
  });

  assert.equal(items.length, 2);
  assert.equal(items[0].title, "调研新方案");
  assert.equal(items[0].agent, "claude");
  assert.equal(items[0].hasExplicitAgent, true);
  assert.equal(items[0].model, "sonnet");
  assert.equal(items[0].childCount, 3);
  assert.equal(items[0].reason, "todo4AI");

  assert.equal(items[1].title, "挂了派发草稿的任务");
  assert.equal(items[1].agent, "codex");
  assert.equal(items[1].hasExplicitAgent, false);
  assert.equal(items[1].draftPath, "Agent Deck/派发/draft-1.md");
  assert.equal(items[1].childCount, 1);
  assert.equal(items[1].reason, "draft");

  const sig1 = stagedQueueSignature(items);
  const sig2 = stagedQueueSignature([...items]);
  assert.equal(sig1, sig2);
});

test("WIP limit, focus count, ambient TTL pruning, and focus/ambient splitting", () => {
  assert.equal(resolveWipLimit({}), DEFAULT_WIP_LIMIT);
  assert.equal(resolveWipLimit({ ui: { wipLimit: 0 } }), 0);
  assert.equal(resolveWipLimit({ ui: { wipLimit: 5 } }), 5);

  const now = 1_700_000_000_000;
  const settings = {
    nowHidden: { "s-hidden": now },
    ambientSids: {
      "s-expired": now - AMBIENT_TTL_MS - 10,
      "s-amb": now - 1000,
    },
  };
  const pruned = pruneAmbientMap(settings.ambientSids, now);
  assert.deepEqual(Object.keys(pruned), ["s-amb"]);

  const jobs = {
    "job-amb": { id: "job-amb", sessionId: "s-job-sid", ambient: true, state: "running" },
  };
  assert.equal(isAmbientSession(settings, { sid: "s-amb" }, jobs, now), true);
  assert.equal(isAmbientSession(settings, { sid: "s-job-sid" }, jobs, now), true);
  assert.equal(isAmbientSession(settings, { sid: "s-expired" }, jobs, now), false);
  assert.equal(isAmbientSession(settings, { sid: "s-focus" }, jobs, now), false);

  const sessions = [
    { agent: "claude", sid: "s-focus-1", state: "run" },
    { agent: "claude", sid: "s-focus-1", state: "run" }, // dup
    { agent: "codex", sid: "s-focus-2", state: "wait" },
    { agent: "codex", sid: "s-sub", parentSid: "s-focus-2", state: "run" },
    { agent: "dsh", sid: "s-hidden", state: "run" },
    { agent: "antigravity", sid: "s-amb", state: "run" },
    { agent: "claude", sid: "s-job-sid", state: "wait" },
  ];
  assert.equal(countFocusActive(sessions, settings, { jobs, now }), 2);

  const split = splitFocusAndAmbient(sessions, settings, jobs, now);
  assert.equal(split.focus.length, 5);
  assert.deepEqual(split.ambient.map((s) => s.sid), ["s-amb", "s-job-sid"]);

  assert.equal(setAmbientSession(settings, ["s-focus-1", "job-1"], true, now), true);
  assert.equal(isAmbientSession(settings, "s-focus-1", jobs, now), true);
  assert.equal(setAmbientSession(settings, "s-focus-1", false, now), true);
  assert.equal(isAmbientSession(settings, "s-focus-1", jobs, now), false);
});

test("inboxSorted places focus questions ahead of ambient questions", () => {
  const list = [
    { path: "a.md", question: "ambient newer", sid: "s-amb", at: 300 },
    { path: "b.md", question: "focus older", sid: "s-focus", at: 100 },
    { path: "c.md", question: "focus newer", sid: "s-focus-2", at: 200 },
  ];
  const sorted = inboxSorted(list, { isAmbient: (x) => x.sid === "s-amb" });
  assert.deepEqual(sorted.map((x) => x.question), ["focus newer", "focus older", "ambient newer"]);
});

test("shouldNudgeSlotPull triggers only on drop below wipLimit with staged tasks and respects cooldown", () => {
  const t0 = 1_700_000_000_000;
  assert.equal(shouldNudgeSlotPull({ prevFocus: undefined, nextFocus: 2, wipLimit: 3, stagedCount: 2, now: t0 }), false);
  assert.equal(shouldNudgeSlotPull({ prevFocus: 2, nextFocus: 1, wipLimit: 3, stagedCount: 2, now: t0 }), false);
  assert.equal(shouldNudgeSlotPull({ prevFocus: 3, nextFocus: 2, wipLimit: 0, stagedCount: 2, now: t0 }), false);
  assert.equal(shouldNudgeSlotPull({ prevFocus: 3, nextFocus: 2, wipLimit: 3, stagedCount: 0, now: t0 }), false);
  assert.equal(shouldNudgeSlotPull({ prevFocus: 3, nextFocus: 2, wipLimit: 3, stagedCount: 2, lastNudgeAt: t0 - 60_000, now: t0 }), false);
  assert.equal(shouldNudgeSlotPull({ prevFocus: 3, nextFocus: 2, wipLimit: 3, stagedCount: 2, lastNudgeAt: t0 - 5 * 60_000, now: t0 }), true);
});

test("formatCaptureBlock and appendCaptureToJournal place captures in handwritten section cleanly", () => {
  assert.equal(formatCaptureBlock("  \n\n "), "");
  assert.equal(
    formatCaptureBlock("重构缓存层\n补单测\n- 检查日志"),
    "- 重构缓存层\n\t- 补单测\n\t- 检查日志",
  );
  assert.equal(
    formatCaptureBlock("- todo4AI 调研 MCP @claude", { asTodo4Ai: true }),
    "- todo4AI 调研 MCP @claude",
  );
  assert.equal(
    formatCaptureBlock("调研 MCP @claude\n补对比", { asTodo4Ai: true }),
    "- todo4AI 调研 MCP @claude\n\t- 补对比",
  );

  // Plain note
  assert.equal(
    appendCaptureToJournal("# 2026-12-02\n\n- 上午想法\n", { content: "新想法" }),
    "# 2026-12-02\n\n- 上午想法\n\n- 新想法\n",
  );

  // Bottom bounded AI frame: insert into handwritten zone right before opening ---
  const bottomFrame = [
    "---",
    "date: 2026-12-02",
    "---",
    "- 手写计划",
    "",
    "---",
    "## 正在做",
    "- DOING 🤖 任务",
    "---",
  ].join("\n");
  assert.equal(
    appendCaptureToJournal(bottomFrame, { content: "新增待派发任务", asTodo4Ai: true }),
    [
      "---",
      "date: 2026-12-02",
      "---",
      "- 手写计划",
      "",
      "- todo4AI 新增待派发任务",
      "",
      "---",
      "## 正在做",
      "- DOING 🤖 任务",
      "---",
    ].join("\n"),
  );

  // Top bounded AI frame with handwritten notes below: append at end below closing ---
  const topFrame = [
    "---",
    "date: 2026-12-02",
    "---",
    "---",
    "## 正在做",
    "- DOING 🤖 任务",
    "---",
    "",
    "- 下午手写笔记",
  ].join("\n");
  assert.equal(
    appendCaptureToJournal(topFrame, { content: "浮动想法" }),
    [
      "---",
      "date: 2026-12-02",
      "---",
      "---",
      "## 正在做",
      "- DOING 🤖 任务",
      "---",
      "",
      "- 下午手写笔记",
      "",
      "- 浮动想法",
      "",
    ].join("\n"),
  );

  // CRLF preserved
  assert.equal(
    appendCaptureToJournal("- 原记录\r\n", { content: "新记录" }),
    "- 原记录\r\n\r\n- 新记录\r\n",
  );
});

}

// --- merged from scheduled-delegation.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { parseScheduledTask, tickScheduledDelegation } = await import('../src/delegation/scheduled-delegation.js');
const { syncSessionEntry } = await import('../src/journal/index.js');
const { taskMention } = await import('../src/delegation/task-mentions.js');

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
  const { Delegator } = await import("../src/delegation/delegation.js");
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

}

// --- merged from steward-watch.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { judgeWave, newFindings, syncSeen, STEWARD_STUCK_MS } = await import('../src/delegation/steward-watch.js');

const NOW = 1_800_000_000_000;
const MIN = 60 * 1000;

const wave = (workers) => ({ id: "w1", state: "waiting", path: "", workers, watchSeen: {} });
const worker = (jobId, extra = {}) => ({ jobId, blockId: "ad-x", title: "写首页", state: "running", ...extra });
const job = (state, extra = {}) => ({ id: "j1", name: "写首页", state, sessionId: "sid-1", ...extra });

test("卡住：运行中且超过阈值没有输出才报", () => {
  const w = wave([worker("j1")]);
  const slow = judgeWave(w, { jobs: { j1: job("running") }, metaMap: new Map([["sid-1", { lastAt: NOW - 20 * MIN }]]), now: NOW });
  assert.equal(slow.length, 1);
  assert.equal(slow[0].kind, "stuck");
  assert.equal(slow[0].minutes, 20);
  assert.equal(slow[0].title, "写首页");

  const fresh = judgeWave(w, { jobs: { j1: job("running") }, metaMap: new Map([["sid-1", { lastAt: NOW - 2 * MIN }]]), now: NOW });
  assert.deepEqual(fresh, [], "刚有动静的不算卡住");

  const threshold = judgeWave(w, { jobs: { j1: job("running") }, metaMap: new Map([["sid-1", { lastAt: NOW - STEWARD_STUCK_MS }]]), now: NOW });
  assert.equal(threshold.length, 1, "正好到阈值也算");
});

test("结束状态不报警，没起会话的 worker 跳过", () => {
  const w = wave([worker("j1"), worker("j2"), worker("j3")]);
  const jobs = { j1: job("done"), j2: job("cancelled") };
  const out = judgeWave(w, { jobs, metaMap: new Map(), now: NOW });
  assert.deepEqual(out, [], "done / cancelled / 没有 job 都不在判定范围");
});

test("出错与等授权各自有主：只分类，交给看板关键字与 attention 去提醒", () => {
  const w = wave([worker("j1"), worker("j2"), worker("j3")]);
  const jobs = {
    j1: job("error", { error: "boom" }),
    j2: job("needs-approval"),
    j3: job("wait", { result: "请确认是否继续？" }),
  };
  const out = judgeWave(w, { jobs, metaMap: new Map(), now: NOW });
  assert.deepEqual(out.map((f) => [f.kind, f.handledBy]).sort(), [["approval", "attention"], ["error", "board"], ["approval", "attention"]].sort());
  assert.ok(out.every((f) => f.kind !== "stuck"));
});

test("错误里带「首轮需要审批」的也算等授权（沿用 attention.js 的口径）", () => {
  const w = wave([worker("j1")]);
  const out = judgeWave(w, { jobs: { j1: job("error", { error: "首轮需要审批或交互" }) }, metaMap: new Map(), now: NOW });
  assert.equal(out[0].kind, "approval");
});

test("同一条件只提醒一次；条件消失后复发可以再提醒", () => {
  const w = wave([worker("j1")]);
  const opts = { jobs: { j1: job("running") }, metaMap: new Map([["sid-1", { lastAt: NOW - 30 * MIN }]]), now: NOW };
  const first = judgeWave(w, opts);
  assert.equal(newFindings(w, first).length, 1, "第一次要提醒");
  syncSeen(w, first, NOW);
  assert.equal(newFindings(w, judgeWave(w, opts)).length, 0, "同一条件不重复提醒");

  // 恢复了（不再卡住）→ 键被清掉
  syncSeen(w, [], NOW + MIN);
  assert.deepEqual(w.watchSeen, {});
  assert.equal(newFindings(w, judgeWave(w, opts)).length, 1, "再次卡住能重新提醒");
});

test("两个 worker 各自记各自的键，不互相吞掉", () => {
  const w = wave([worker("j1"), worker("j2")]);
  const jobs = { j1: job("running"), j2: job("running", { sessionId: "sid-2" }) };
  const metaMap = new Map([["sid-1", { lastAt: NOW - 30 * MIN }], ["sid-2", { lastAt: NOW - 30 * MIN }]]);
  const out = judgeWave(w, { jobs, metaMap, now: NOW });
  assert.equal(out.length, 2);
  syncSeen(w, out, NOW);
  assert.equal(newFindings(w, judgeWave(w, { jobs, metaMap, now: NOW })).length, 0);
});

test("管家自身卡住（wave.state === 'running'）也能被巡检发现", () => {
  const w = {
    id: "w-stw",
    state: "running",
    path: "a.md",
    parentBlockId: "ad-parent",
    parentTitle: "发布工作流",
    steward: { enabled: true, jobId: "j-stw", blockId: "ad-stw" },
    workers: [{ jobId: "j1", blockId: "ad-1", title: "子任务", state: "done" }],
    watchSeen: {},
  };
  const jobs = {
    j1: { id: "j1", name: "子任务", state: "done", sessionId: "sid-1" },
    "j-stw": { id: "j-stw", name: "管家汇总", state: "running", sessionId: "sid-stw", startedAt: NOW - 25 * MIN },
  };
  const out = judgeWave(w, { jobs, metaMap: new Map([["sid-stw", { lastAt: NOW - 20 * MIN }]]), now: NOW });
  assert.equal(out.length, 1);
  assert.equal(out[0].kind, "stuck");
  assert.equal(out[0].worker.jobId, "j-stw");
  assert.equal(out[0].minutes, 20);
});

}

// --- merged from background-output.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { writeMockNodeBin, cleanupDelegatorDir } = await import('./helpers/mock-cli.mjs');

const J = await import('../src/journal/index.js');
const { Delegator, isCliSession } = await import('../src/delegation/delegation.js');
const { cleanBackgroundText, clearBackgroundPending, backgroundQuestion, backgroundRounds } = await import('../src/delegation/background-output.js');
const { JournalSync } = await import('../src/journal/sync.js');
const { DEFAULTS, deepMerge } = await import('../src/constants.js');
const longReply = '# 原文\n\n' + '中文内容🙂 保留全部空格与代码。\n'.repeat(400) + '\n```js\nconst text = "末尾 END";\n```\n';
function fixture(note) {
  const files = new Map([['journal.md', { path: 'journal.md', text: note }]]);
  const p = { settings: deepMerge(DEFAULTS, {}), jobs: {}, vaultPath: '/tmp', usage: { meta: new Map() },
    app: { vault: { getAbstractFileByPath: path => files.get(path),
      createFolder: async path => { assert.ok(!files.has(path)); await new Promise(r => setTimeout(r, 1)); files.set(path, { path }); },
      create: async (path, text) => { const file = { path, text }; files.set(path, file); return file; },
      read: async file => file.text,
      process: async (file, fn) => { await new Promise(r => setTimeout(r, 1)); file.text = fn(file.text); } } },
    readNote: async path => files.get(path).text,
    writeNote: async (path, next) => { await new Promise(r => setTimeout(r, 2)); files.get(path).text = next; },
    saveJobs() {}, saveSettings() {}, refreshUI() {}, notice() {}, note: () => files.get('journal.md').text, files };
  p.settings.autoLogDetail = 'brief'; p.settings.autoLogGranularity = 'latest';
  return p;
}
test('1200 characters stay inline verbatim, 1201 characters become a clean full Q&A file', async () => {
  for (const size of [1200, 1201]) {
    const p = fixture('- DOING 任务 ^ad-length\n');
    const reply = '🙂'.repeat(size);
    const job = { id: 'length', agent: 'claude', name: '任务', question: '- TODO 完整问题 ^ad-question', blockId: 'ad-length',
      path: 'journal.md', sessionId: 'length-session', destination: 'background', state: 'done', result: reply };
    p.jobs.length = job;
    const d = new Delegator(p);
    await d.writeResult(job);
    if (size === 1200) {
      assert.ok(p.note().includes(reply));
      assert.equal([...p.files.keys()].filter(path => path.endsWith('.md')).length, 1, 'short answers create no file');
    } else {
      const file = p.files.get(job.backgroundFiles[1].path);
      assert.ok(file.text.includes('## 第 1 轮\n\n### 问题\n\n完整问题'));
      assert.ok(file.text.includes(reply));
      assert.ok(!/agent-deck|ad-question|length-session|sha256|<!--/.test(file.text));
      assert.ok(p.note().includes(`[[${job.backgroundFiles[1].path}#第 1 轮|完整回答]]`));
      assert.ok(p.note().includes('完整回答'));
    }
    const once = p.note(); await d.writeResult(job); assert.equal(p.note(), once);
  }
});
test('short Markdown, code and commands remain complete rather than being summarized', async () => {
  const p = fixture('- DOING 任务 ^ad-code\n');
  const reply = '# 标题\n\n1. 先检查\n2. 再执行\n\n```sh\nprintf "a  b"\n```\n最后核对 12345678901234567890。';
  const job = { id: 'code', agent: 'codex', name: '任务', blockId: 'ad-code', path: 'journal.md', sessionId: 'code-session', destination: 'background', state: 'done', result: reply };
  p.jobs.code = job;
  await new Delegator(p).writeResult(job);
  for (const line of reply.split('\n').filter(Boolean)) assert.ok(p.note().includes(line), line);
  assert.ok(J.hasRecordedTurn(p.note(), job.sessionId, 1));
});
test('simultaneous background results preserve each file, result and binding', async () => {
  const p = fixture('- DOING 任务 ^ad-race\n');
  const d = new Delegator(p);
  const jobs = ['a-session', 'b-session', 'c-session'].map((sid, i) => ({ id: sid, agent: 'dsh', name: '任务', question: '完整问题 ' + i,
    path: 'journal.md', blockId: 'ad-race', sessionId: sid, destination: 'background', startedAt: 1, state: 'done', result: longReply + i, linkWritten: true }));
  Object.assign(p.jobs, Object.fromEntries(jobs.map(job => [job.id, job])));
  await Promise.all([...jobs.map(j => d.writeResult(j)), d.writeLink({ agent: 'dsh', name: '任务', path: 'journal.md', blockId: 'ad-race' }, 'new-session')]);
  for (const [i, job] of jobs.entries()) {
    const path = job.backgroundFiles[1].path;
    assert.ok(p.files.get(path).text.includes(longReply + i));
    assert.ok(p.files.get(path).text.includes('完整问题 ' + i));
    assert.ok(J.hasRecordedTurn(p.note(),job.sessionId,1));
    assert.ok(p.note().includes(`[[${path}#第 1 轮|`));
    assert.equal(job.resultWritten, true);
  }
  assert.ok(p.note().includes('new-session')); assert.ok(p.note().length < 1800);
  const before = p.note(); await Promise.all(jobs.map(j => d.writeResult(j))); assert.equal(p.note(), before);
});
test('scans use the same file policy and avoid the polish/merge paths', async () => {
  const sid = 'session-11111111-2222-4333-8444-555555555555';
  const p = fixture('- DOING 任务 ^ad-task\n' + J.linkLine('\t', 'dsh', '任务', sid));
  p.jobs.one = { id: 'one', path: 'journal.md', name: '任务', blockId: 'ad-task', agent: 'dsh', sessionId: sid, destination: 'background', state: 'done' };
  p.usage.meta.set(sid, { agent: 'dsh', state: 'wait', lastText: longReply, rounds: [{ n: 1, ask: '原始问题', said: longReply, summary: '旧摘要' }] });
  const d = new Delegator(p); let pending;
  p.delegator = { writeResult: (...args) => (pending = d.writeResult(...args)) };
  const sync = new JournalSync(p);
  sync.queueRefineTurn = () => assert.fail('no polish calls'); sync.queueMerge = () => assert.fail('no merges');
  sync.results(p.note()); await pending;
  assert.ok(p.note().includes('完整回答')); assert.ok(!p.note().includes('旧摘要'));
  assert.ok(p.files.get(p.jobs.one.backgroundFiles[1].path).text.includes('原始问题'));
});
test('Claude background subprocess drains complete UTF-8 output and automatically saves a full transcript', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-output-'));
  const jsBody = `const bytes=Buffer.from(${JSON.stringify(longReply)});let n=0;function send(){if(n===bytes.length)return;process.stdout.write(bytes.subarray(n,n+101));n=Math.min(n+101,bytes.length);setImmediate(send)}send();`;
  const bin = writeMockNodeBin(dir, 'claude', jsBody);
  const p = fixture('- TODO 原文测试 ^ad-stream\n'); p.vaultPath = dir;
  Object.assign(p.settings.delegate.claude, { path: bin, cwd: dir, autoTrustedCwd: false });
  const d = new Delegator(p);
  try {
    const job = await d.delegate({ agent: 'claude', destination: 'background', file: { path: 'journal.md' }, line: 0 });
    for (let n = 0; n < 300 && !job.resultWritten; n++) await new Promise(r => setTimeout(r, 10));
    assert.equal(job.result, longReply); assert.equal(job.state, 'done'); assert.equal(job.resultWritten, true);
    assert.ok(p.files.get(job.backgroundFiles[1].path).text.includes(longReply)); assert.ok(p.note().length < 1000);
  } finally { cleanupDelegatorDir(d, dir); }
});
test('WorkBuddy terminal sessions are recognized separately from desktop sessions', () => {
  assert.equal(isCliSession('workbuddy', 'cli'), true);
  assert.equal(isCliSession('workbuddy', 'workbuddy'), false);
});

test('file failures do not commit a turn and can be retried without losing concurrent notes', async () => {
  const p = fixture('- DOING 任务 ^ad-retry\n');
  const job = { id: 'retry', agent: 'claude', name: '任务', blockId: 'ad-retry', path: 'journal.md', sessionId: 'retry-session', destination: 'background', state: 'done', result: longReply };
  p.jobs.retry = job;
  const create = p.app.vault.create;
  p.app.vault.create = async () => { throw new Error('disk full'); };
  const d = new Delegator(p);
  await assert.rejects(d.writeResult(job), /disk full/);
  assert.ok(!J.hasRecordedTurn(p.note(), job.sessionId, 1)); assert.ok(!job.resultWritten);
  p.files.get('journal.md').text += '\n等待期间用户写的文字';
  p.app.vault.create = create;
  await d.retryBackgroundResults();
  assert.ok(job.resultWritten); assert.ok(p.note().includes('等待期间用户写的文字'));
  assert.ok(p.files.get(job.backgroundFiles[1].path).text.includes(longReply));
});
test('later rounds use their own question and complete answer', async () => {
  const p = fixture('- DOING 任务 ^ad-later\n');
  const job = { id: 'later', agent: 'claude', name: '任务', question: '第一轮问题', blockId: 'ad-later', path: 'journal.md', sessionId: 'later-session', destination: 'background', state: 'done', result: '第一轮短回答' };
  p.jobs.later = job;
  const d = new Delegator(p); await d.writeResult(job);
  const second = '第二轮过程。'.repeat(200) + '最终未完成：生产发布与 Windows 验证';
  await d.writeResult(job, { rounds: [{ n: 1, ask: '第一轮问题', said: job.result }, { n: 2, ask: '第二轮完整问题', said: second }] });
  const body = p.files.get(job.backgroundFiles[2].path).text;
  assert.ok(body.includes('第二轮完整问题') && body.includes(second));
  assert.ok(!body.includes('第一轮短回答')); assert.ok(p.note().includes('第一轮短回答'));
  const file = p.files.get(job.backgroundFiles[2].path); file.text += '\n用户补充';
  // A retry of the same saved result never overwrites the user's file edits.
  await d.writeResult(job, { rounds: [{ n: 2, ask: '第二轮完整问题', said: second }] });
  assert.ok(file.text.endsWith('用户补充'));
});

test('scanned follow-up files recover the full question and answer from conversation messages', async () => {
  const p = fixture('- DOING 任务 ^ad-full\n');
  const question = '完整问题。'.repeat(1800) + '\n最后的条件不能丢';
  const answer = longReply + '完整回答结尾';
  const job = { id: 'full', agent: 'dsh', name: '任务', blockId: 'ad-full', path: 'journal.md', sessionId: 'full-session', destination: 'background', state: 'done',
    conversation: [{ role: 'user', text: '第一问' }, { role: 'assistant', text: '第一答' }, { role: 'user', text: question }, { role: 'assistant', text: answer }] };
  p.jobs.full = job;
  await new Delegator(p).writeResult(job, { rounds: [{ n: 2, ask: question.slice(0,1000), said: answer.slice(0,100) }] });
  const file = p.files.get(job.backgroundFiles[2].path).text;
  assert.ok(file.includes(question) && file.includes(answer), 'file uses full source messages, not truncated scanner previews');
});

test('background follow-up turn writes round 2 conclusion without scannedRounds', async () => {
  const p = fixture('- DELEGATED @antigravity 测试追问 ^ad-follow\n');
  const d = new Delegator(p);
  const job = {
    id: 'follow', agent: 'antigravity', name: '测试追问', blockId: 'ad-follow',
    path: 'journal.md', sessionId: 'follow-session', destination: 'background',
    state: 'done', result: '第1轮答复：请选择方案 A 或 B？',
    conversation: [
      { role: 'user', text: '第1轮提问' },
      { role: 'assistant', text: '第1轮答复：请选择方案 A 或 B？' },
    ],
  };
  p.jobs.follow = job;
  await d.writeResult(job);
  assert.ok(J.hasRecordedTurn(p.note(), job.sessionId, 1));

  // Simulate continueSession Turn 2 completion without scanner metadata or scannedRounds.
  job.resultWritten = false;
  job.result = '采用方案 A：保留严格阈值拒答。';
  job.conversation.push({ role: 'user', text: '我对上一问的回答：选 A' });
  job.conversation.push({ role: 'assistant', text: job.result });
  await d.writeResult(job);

  assert.ok(J.hasRecordedTurn(p.note(), job.sessionId, 2), 'round 2 marker is recorded');
  assert.ok(p.note().includes('第2轮：采用方案 A：保留严格阈值拒答。'), 'round 2 reply is appended to note');
});

test('export removes plugin IDs, locators, tracking comments and binding rows', () => {
  const sid = '11111111-2222-4333-8444-555555555555';
  const raw = ['# 回答', '- DONE 结果 ^codex-export-cleanup-0123456789', '会话：' + sid, 'blockId: ad-question',
    '<!-- ad-turn:somehash:1 -->', '<!-- agent-deck-conversation sha256:abcdef -->', '<!-- /agent-deck-conversation -->',
    '- 🔗 [Codex](codex://threads/' + sid + ')', '结果保留。'].join('\n');
  const out = cleanBackgroundText(raw, { sessionId: sid, blockId: 'ad-question' });
  assert.ok(out.includes('结果保留。'));
  assert.ok(!/ad-turn|agent-deck|sha256|ad-question|codex-export|11111111|codex:\/\//.test(out), out);
});

test('code examples, business identifiers and readable links remain usable while note locators are removed', () => {
  const code = '```md\n- TODO 示例 ^ad-example\n<!-- ad-turn:example:1 -->\n```';
  const text = '业务编号 12345678901234567890；网址 [文档](https://example.com/docs?q=original)\n- 手写引用 ^my-reference\n' + code;
  assert.equal(cleanBackgroundText(text), text.replace(' ^my-reference', ''));
});

test('full questions are kept instead of the truncated title or source metadata', () => {
  const question = '- TODO ' + '完整提问。'.repeat(1800) + ' ^ad-source\n  - 保留补充条件';
  const result = backgroundQuestion({ name: '短标题', question }, { n: 1 });
  assert.ok(result.startsWith('完整提问。') && result.endsWith('  - 保留补充条件'));
  assert.ok(!result.includes('^ad-source'));
  assert.ok(result.length > 6000);
});

test('full conversation rounds pair all assistant parts with their question', () => {
  const rounds = backgroundRounds([{ role: 'user', text: '第一问' }, { role: 'assistant', text: '第一部分' },
    { role: 'assistant', text: '第二部分' }, { role: 'user', text: '下一问' }, { role: 'assistant', text: '下一答' }]);
  assert.deepEqual(rounds, [{ n: 1, ask: '第一问', said: '第一部分\n\n第二部分' }, { n: 2, ask: '下一问', said: '下一答' }]);
});

test('Windows CRLF pending lines clear cleanly and reserved filenames like CON are neutralized', async () => {
  const pendingLine = `  - ⏳ 第1轮：总结暂未生成 <!-- ad-summary-pending:win-sid:1 -->`;
  const crlf = `- DOING 任务\r\n${pendingLine}\r\n  - 💬 正文\r\n`;
  const cleared = clearBackgroundPending(crlf, { sessionId: 'win-sid' }, 1);
  assert.equal(cleared, '- DOING 任务\r\n  - 💬 正文\r\n');

  const p = fixture('- DOING CON\n');
  const job = { id: 'win-res', agent: 'claude', name: 'CON.', blockId: 'ad-con', path: 'journal.md', sessionId: 'win-res-sid', destination: 'background', state: 'done', result: longReply };
  p.jobs['win-res'] = job;
  await new Delegator(p).writeResult(job);
  assert.match(job.backgroundFiles[1].path, /^Agent Deck\/归档\/对话\/\d{4}-\d{2}\/\d{4}-\d{2}-\d{2}-CON_\.md$/);
});

test('legacy single-file Answers are not duplicated on re-entry and round 2 uses new monthly path', async () => {
  const { saveBackgroundAnswer } = await import('../src/delegation/background-output.js');
  const p = fixture('- DOING 旧任务 ^ad-legacy\n');
  const legacyPath = 'Agent Deck/Answers/2026-11-01-旧任务-1.md';
  const legacyBody = '# 旧任务\n\n## 问题\n\n旧问题\n\n## 回答\n\n' + longReply + '\n';
  p.files.set(legacyPath, { path: legacyPath, text: legacyBody });
  const job = {
    id: 'legacy-1',
    agent: 'claude',
    name: '旧任务',
    blockId: 'ad-legacy',
    path: 'journal.md',
    sessionId: 'legacy-sid',
    destination: 'background',
    state: 'done',
    backgroundFiles: { 1: { path: legacyPath, hash: 'deadbeef' } },
  };
  const r1 = await saveBackgroundAnswer(p, job, { n: 1, ask: '旧问题', said: longReply });
  assert.equal(p.files.get(legacyPath).text, legacyBody, 'legacy round 1 file stays byte-for-byte untouched');
  assert.ok(r1.includes(`[[${legacyPath}|完整回答]]`), 'legacy link omits #第 1 轮 anchor');

  await saveBackgroundAnswer(p, job, { n: 2, ask: '新问题', said: longReply + '第二轮' });
  assert.equal(p.files.get(legacyPath).text, legacyBody, 'round 2 does not append into legacy -1.md');
  assert.match(job.backgroundFiles[2].path, /^Agent Deck\/归档\/对话\/\d{4}-\d{2}\/\d{4}-\d{2}-\d{2}-旧任务\.md$/);

  // If user renames/deletes ## 第 2 轮 heading, re-entering round 2 does not duplicate content.
  const newPath = job.backgroundFiles[2].path;
  const edited = p.files.get(newPath).text.replace('## 第 2 轮', '## 我的笔记标题');
  p.files.set(newPath, { path: newPath, text: edited });
  await saveBackgroundAnswer(p, job, { n: 2, ask: '新问题', said: longReply + '第二轮' });
  assert.equal(p.files.get(newPath).text, edited, 'renamed round heading is not re-appended');
});

test('派发写回只接受唯一有效块号，无块号时仅接受唯一原行', async () => {
  const original = '- TODO 核对';
  for (const [id, note, ok] of [
    ['abcdef', '- 手写\n- TODO 改过标题 ^abcdef', true],
    ['abcdef', '- TODO 核对 ^ghijkl', false],
    ['abcdef', '正文 ^abcdef\n- TODO 核对 ^abcdef', false],
    ['abcdef', '- ❓ 核对 ^abcdef', false],
    ['abcdef', '---\nexample: |\n  - TODO 核对 ^abcdef\n---', false],
    ['abcdef', '- TODO 其他 ^abcdef\n- TODO 核对 ^abcdef', false],
    ['abcdef', '```md\n- TODO 核对 ^abcdef\n```', false],
    ['abcdef', '<!--\n- TODO 核对 ^abcdef\n-->', false],
    ['', original + '\n' + original, false],
    ['', original + '附件', false],
    ['', '%%\n' + original + '\n%%', false],
    ['', '- 手写\n' + original, true],
  ]) {
    const p = fixture(note);
    const d = new Delegator(p);
    const job = { agent: 'codex', path: 'journal.md', name: '核对', blockId: id,
      lineText: original + (id ? ' ^' + id : ''), sessionId: 'session-a', result: '保留的回答' };
    await d.writeLink(job, job.sessionId);
    if (ok) {
      assert.ok(p.note().includes(job.sessionId));
      assert.ok(job.blockId);
    } else {
      assert.equal(p.note(), note);
      assert.ok(!job.linkWritten);
      assert.equal(job.result, '保留的回答');
    }
  }
});

test('派发绑定后目标失效，前后台都不能向同名任务写入回答或提问', async () => {
  for (const destination of ['background', 'desktop']) {
    const note = '- DOING 核对 ^ghijkl';
    const p = fixture(note);
    const d = new Delegator(p);
    const job = { path: 'journal.md', blockId: 'abcdef', name: '核对', agent: 'codex',
      destination, linkWritten: true, sessionId: 's', result: '要继续吗？' };
    await d.writeResult(job);
    assert.equal(p.note(), note);
    assert.ok(!job.resultWritten);
  }
});

test('派发回调只有在任务绑定成功后登记，重复通知只写一次', async () => {
  const note = '- TODO 核对 ^ghijkl';
  const p = fixture(note);
  const bound = [];
  p.markBound = (...args) => bound.push(args);
  const d = new Delegator(p);
  const job = { agent: 'codex', path: 'journal.md', blockId: 'abcdef', name: '核对', lineText: '- TODO 核对 ^abcdef' };
  const sid = '11111111-2222-4333-8444-555555555509';
  d.onSession(job, sid);
  await job._linkPromise;
  assert.deepEqual(bound, []);
  assert.equal(p.note(), note);
  p.files.get(job.path).text += '\n' + job.lineText;
  d.onSession(job, sid);
  d.onSession(job, sid);
  await job._linkPromise;
  assert.equal(bound.length, 1);
  assert.equal(bound[0][1], job.blockId);
  assert.equal(p.note().split(sid).length, 2);
});

test('后台结果仅消费原任务的占位行，不清理其他已完成条目', async () => {
  const pending = '  - ⏳ 第1轮：总结暂未生成 <!-- ad-summary-pending:win-sid:1 -->';
  const other = '- DONE 别的任务 ^ad-old\n' + pending;
  const p = fixture(other + '\n- DOING 核对 ^abcdef\n' + pending);
  const d = new Delegator(p);
  await d.writeResult({ path: 'journal.md', blockId: 'abcdef', name: '核对', agent: 'codex',
    destination: 'background', sessionId: 'win-sid', result: '核对完成' });
  assert.ok(p.note().startsWith(other));
  assert.equal(p.note().split(pending).length, 2);
  assert.ok(p.note().includes('核对完成'));
});

}
