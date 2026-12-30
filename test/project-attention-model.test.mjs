// Consolidated test suite: project-attention-model.test.mjs

// --- merged from project-attention-model.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { BOARD_COLUMN_IDS,
  ALL_PROJECTS_ID,
  MAX_PINNED_ITEMS,
  PRIMARY_BOARD_TABS,
  PROJECT_BOARD_UI_VERSION,
  cleanDisplayTaskTitle,
  collectAgentSummaries,
  extractConciseSummary,
  extractTaskHoverDetail,
  diffEscalations,
  formatDisplaySummary,
  groupRulerBars,
  isTaskUnread,
  boardLayoutEquals,
  normalizeBoardColumnOrder,
  normalizePriority,
  normalizeProjectBoardLayout,
  normalizeProjectBoardSettings,
  paginateSummaryList,
  partitionProgressItems,
  projectAttentionProfile,
  reorderBoardColumns,
  resolveSemanticColorTone,
  sessionAttentionProfile,
  taskAttentionProfile,
  taskReadDigest } = await import('../src/projects/attention-model.js');

test("normalizePriority maps A/B/C and P0-P3 consistently", () => {
  assert.deepEqual(normalizePriority("A"), { code: "A", tier: "p0", rank: 3 });
  assert.deepEqual(normalizePriority("p0"), { code: "A", tier: "p0", rank: 3 });
  assert.deepEqual(normalizePriority("B"), { code: "B", tier: "p1", rank: 2 });
  assert.deepEqual(normalizePriority("P1"), { code: "B", tier: "p1", rank: 2 });
  assert.deepEqual(normalizePriority("c"), { code: "C", tier: "p2", rank: 1 });
  assert.deepEqual(normalizePriority("P3"), { code: "", tier: "", rank: 0 });
  assert.deepEqual(normalizePriority(""), { code: "", tier: "", rank: 0 });
});

test("taskAttentionProfile computes asymmetric tones, heights, shingle tiers, and read digests", () => {
  const errTask = {
    key: "k-err", title: "Build failed", kw: "ERRORED", column: "paused",
    hasPendingQuestion: false, recordLines: ["err1", "err2", "err3"], sortTs: 20,
    projectPriority: "A",
  };
  const errProf = taskAttentionProfile(errTask);
  assert.equal(errProf.tone, "failed");
  assert.equal(errProf.height, 100);
  assert.equal(errProf.segment, "attention");
  assert.equal(errProf.tier, 2);
  assert.equal(errProf.priority.tier, "p0");

  const qTask = {
    key: "k-q", title: "Choose DB", kw: "DOING", column: "doing",
    hasPendingQuestion: true, recordLines: ["r1"], sortTs: 30,
  };
  const qProf = taskAttentionProfile(qTask);
  assert.equal(qProf.tone, "review");
  assert.equal(qProf.height, 100);
  assert.equal(qProf.segment, "attention");
  assert.equal(qProf.tier, 2);

  const runTask = {
    key: "k-run", title: "Indexing", kw: "DOING", column: "doing",
    recordLines: ["step 1"], sortTs: 15,
  };
  assert.equal(isTaskUnread(runTask), true);
  assert.equal(taskAttentionProfile(runTask).height, 68);
  const readDigests = { "k-run": taskReadDigest(runTask) };
  assert.equal(isTaskUnread(runTask, readDigests), false);
  const readProf = taskAttentionProfile(runTask, { readDigests });
  assert.equal(readProf.height, 40);
  assert.equal(readProf.tier, 0);

  const doneTask = {
    key: "k-done", title: "Shipped", kw: "DONE", column: "done",
    recordLines: ["a", "b", "c"], sortTs: 50,
  };
  const doneProf = taskAttentionProfile(doneTask);
  assert.equal(doneProf.tone, "done");
  assert.equal(doneProf.height, 40);
  assert.equal(doneProf.segment, "settled");
  assert.equal(doneProf.tier, 0);
});

test("projectAttentionProfile and diffEscalations track sidebar project states", () => {
  const f1 = projectAttentionProfile(
    { id: "p1", name: "Alpha", latestAt: 100, agents: ["claude"], counts: { running: 1, waiting: 0, attention: 0, error: 0, limit: 0 } },
    { priority: "B", pinned: true },
  );
  assert.equal(f1.tone, "doing");
  assert.equal(f1.height, 68);
  assert.equal(f1.tier, 1);
  assert.equal(f1.priority.tier, "p1");
  assert.equal(f1.activityClass, "is-attention");

  const f1Escalated = { ...f1, tone: "review", height: 100, segment: "attention" };
  const prevHeights = new Map([["p1", 68], ["p2", 100]]);
  const { escalating, nextHeights } = diffEscalations(prevHeights, [f1Escalated, { key: "p2", height: 100 }]);
  assert.equal(escalating.get("p1"), 68);
  assert.equal(escalating.has("p2"), false);
  assert.equal(nextHeights.get("p1"), 100);
});

test("groupRulerBars respects frozenOrder, manualOrder, deferred ordering, and progress split", () => {
  const p1 = { key: "t1", segment: "attention", height: 100, tier: 1, deferred: true, priority: normalizePriority("A"), sortTs: 100 };
  const p2 = { key: "t2", segment: "attention", height: 100, tier: 0, deferred: false, priority: normalizePriority("B"), sortTs: 50 };
  const p3 = { key: "t3", segment: "active", height: 68, tier: 1, deferred: false, priority: normalizePriority(""), sortTs: 90 };
  const p4 = { key: "t4", segment: "settled", height: 40, tier: 0, deferred: false, priority: normalizePriority(""), sortTs: 120 };

  const groups = groupRulerBars([p1, p2, p3, p4]);
  assert.deepEqual(groups.map((g) => g.key), ["attention", "active", "settled"]);
  assert.deepEqual(groups[0].bars.map((b) => b.key), ["t2", "t1"], "deferred cards sort after active attention");

  const reordered = groupRulerBars([p1, p2], { manualOrder: { attention: ["t1", "t2"] } });
  assert.deepEqual(reordered[0].bars.map((b) => b.key), ["t1", "t2"]);

  const frozen = groupRulerBars([p1, p2], { frozenOrder: ["t1", "t2"], manualOrder: { attention: ["t2", "t1"] } });
  assert.deepEqual(frozen[0].bars.map((b) => b.key), ["t1", "t2"], "frozen snapshot overrides manual order until cleared");

  const prog = groupRulerBars([{ ...p3, unread: true }, { ...p3, key: "t3b", unread: false }], { groupBy: "progress" });
  assert.deepEqual(prog.map((g) => g.key), ["run_unread", "run_read"]);

  assert.deepEqual(normalizeBoardColumnOrder(["paused", "done", "bogus", "done"]), ["paused", "done", "todo", "doing", "review"]);
  assert.deepEqual(reorderBoardColumns(BOARD_COLUMN_IDS, "paused", "todo", false), ["paused", "todo", "doing", "review", "done"]);
  assert.deepEqual(reorderBoardColumns(BOARD_COLUMN_IDS, "todo", "review", true), ["doing", "review", "todo", "done", "paused"]);
  assert.deepEqual(reorderBoardColumns(BOARD_COLUMN_IDS, "todo", "todo", false), [...BOARD_COLUMN_IDS]);

  const colGroups = groupRulerBars([
    { ...p4, column: "done" },
    { ...p1, column: "paused" },
    { ...p3, column: "doing" },
  ], { groupBy: "columns", columnOrder: ["paused", "done", "todo", "doing", "review"] });
  assert.deepEqual(colGroups.map((g) => g.key), ["col:paused", "col:done", "col:doing"]);
  assert.deepEqual(colGroups[0].bars.map((b) => b.key), ["t1"]);
});

test("collectAgentSummaries, partitionProgressItems, paginateSummaryList, and settings normalization", () => {
  const items = [
    { key: "1", agent: "codex", column: "doing", kw: "DOING", recordLines: ["a"] },
    { key: "2", agent: "codex", column: "paused", kw: "ERRORED" },
    { key: "3", agent: "claude", column: "doing", kw: "DOING" },
  ];
  const profs = new Map(items.map((it) => [it.key, taskAttentionProfile(it, { readDigests: { "3": taskReadDigest(it) } })]));
  const summary = collectAgentSummaries(items, profs);
  assert.equal(summary.total, 3);
  assert.equal(summary.failed, 1);
  assert.deepEqual(summary.unassigned, { total: 0, attention: 0, running: 0, failed: 0 });
  assert.equal(summary.agents[0].id, "codex");
  assert.equal(summary.agents[0].failed, 1);

  const mixedItems = [
    ...items,
    { key: "4", agent: "", column: "review", kw: "NEEDOK" },
    { key: "5", agent: "", column: "todo", kw: "TODO" },
  ];
  const mixedProfs = new Map(mixedItems.map((it) => [it.key, taskAttentionProfile(it)]));
  const mixedSummary = collectAgentSummaries(mixedItems, mixedProfs);
  const sumTotal = mixedSummary.agents.reduce((n, a) => n + a.total, 0) + mixedSummary.unassigned.total;
  const sumAtt = mixedSummary.agents.reduce((n, a) => n + a.attention, 0) + mixedSummary.unassigned.attention;
  assert.equal(sumTotal, mixedSummary.total);
  assert.equal(sumAtt, mixedSummary.attention);
  assert.equal(mixedSummary.unassigned.total, 2);
  assert.equal(mixedSummary.unassigned.attention, 1);
  assert.equal(mixedSummary.failed, 1);

  const part = partitionProgressItems([items[0], items[2]], profs, { wipLimit: 1 });
  assert.equal(part.unread.length, 1);
  assert.equal(part.read.length, 1);
  assert.equal(part.executing.length, 1);

  const page = paginateSummaryList([1, 2, 3, 4, 5, 6, 7], { maxVisible: 5, expanded: false });
  assert.equal(page.truncated, true);
  assert.equal(page.hiddenCount, 2);
  assert.deepEqual(page.segments.map((s) => (s.type === "more" ? `...${s.count}` : s.item)), [1, "...2", 4, 5, 6, 7]);

  const settings = normalizeProjectBoardSettings({
    altitude: 2,
    pinnedTasks: ["a", "b", "c", "d", "e", "f"],
    tabOrder: ["agents", "decision"],
    bannerCollapsed: true,
    cardMeta: { "t1": { importance: "high", estimateMinutes: 45 }, "bad": { importance: "invalid", estimateMinutes: -5 } },
  });
  assert.equal(ALL_PROJECTS_ID, "__all__");
  assert.equal(PROJECT_BOARD_UI_VERSION, 4);
  assert.deepEqual(PRIMARY_BOARD_TABS, ["decision", "progress", "publish", "agents", "board", "list"]);
  assert.equal(settings.version, 4);
  assert.equal(settings.rulerMode, "status");
  assert.equal(settings.rulerWindow, "30d");
  assert.deepEqual(settings.rulerLayers, { tasks: true, sessions: true, btw: true, memories: true });
  assert.equal(settings.altitude, 2);
  assert.equal(settings.pinnedTasks.length, MAX_PINNED_ITEMS);
  assert.equal(settings.tabOrder[0], "agents");
  assert.equal(settings.tabOrder.length, 6);
  assert.deepEqual(settings.columnOrder, ["todo", "doing", "review", "done", "paused"]);
  assert.equal(Object.hasOwn(settings, "bannerCollapsed"), false);
  assert.deepEqual(settings.cardMeta, { t1: { importance: "high", estimateMinutes: 45 } });
  assert.deepEqual(settings.projectLayouts, {});

  // v2 custom tabOrder survives upgrade to v3; projectLayouts are normalized
  const v2Upgraded = normalizeProjectBoardSettings({
    version: 2,
    tabOrder: ["decision", "progress", "board", "list", "publish", "agents"],
    projectLayouts: {
      "path:/work/alpha": { viewMode: "list", columnOrder: ["paused", "todo"], altitude: 2, sourceFilter: "project", focusSplitRatio: 99, savedAt: 1234 },
      bad: "ignore-me",
    },
  });
  assert.deepEqual(v2Upgraded.tabOrder, ["decision", "progress", "board", "list", "publish", "agents"]);
  assert.equal(Object.hasOwn(v2Upgraded.projectLayouts, "bad"), false);
  assert.deepEqual(v2Upgraded.projectLayouts["path:/work/alpha"], {
    viewMode: "list",
    columnOrder: ["paused", "todo", "doing", "review", "done"],
    tabOrder: ["decision", "progress", "publish", "agents", "board", "list"],
    altitude: 2,
    timelineOrder: "asc",
    focusSplitRatio: 70,
    includeExternal: true,
    sourceFilter: "project",
    agentFilter: "all",
    rulerMode: "status",
    rulerWindow: "30d",
    rulerLayers: { tasks: true, sessions: true, btw: true, memories: true },
    savedAt: 1234,
  });
  const v3Upgraded = normalizeProjectBoardSettings({
    version: 3,
    rulerMode: "time",
    rulerWindow: "90d",
    rulerLayers: { btw: false, memories: false },
  });
  assert.equal(v3Upgraded.version, 4);
  assert.equal(v3Upgraded.rulerMode, "time");
  assert.equal(v3Upgraded.rulerWindow, "90d");
  assert.deepEqual(v3Upgraded.rulerLayers, { tasks: true, sessions: true, btw: false, memories: false });
  const l1 = normalizeProjectBoardLayout({ viewMode: "list", altitude: 1, rulerMode: "time", rulerWindow: "7d", savedAt: 10 });
  const l2 = normalizeProjectBoardLayout({ viewMode: "list", altitude: 1, rulerMode: "time", rulerWindow: "7d", savedAt: 999 });
  assert.equal(boardLayoutEquals(l1, l2), true);
  assert.equal(boardLayoutEquals(l1, { ...l2, altitude: 2 }), false);
  assert.equal(boardLayoutEquals(l1, { ...l2, rulerMode: "status" }), false);
  assert.equal(boardLayoutEquals(l1, { ...l2, rulerWindow: "30d" }), false);
  assert.equal(boardLayoutEquals(l1, { ...l2, rulerLayers: { btw: false } }), false);

  const customCols = normalizeProjectBoardSettings({ columnOrder: ["review", "doing"] });
  assert.deepEqual(customCols.columnOrder, ["review", "doing", "todo", "done", "paused"]);

  const migrated = normalizeProjectBoardSettings({
    version: 1,
    tabOrder: ["decision", "progress", "board", "list", "publish", "agents", "estimate"],
  });
  assert.deepEqual(migrated.tabOrder, ["decision", "progress", "publish", "agents", "board", "list"]);

  const errSess = sessionAttentionProfile({ sid: "s1", agent: "codex", state: "error", title: "Oops", lastAt: 200 });
  assert.equal(errSess.tone, "failed");
  assert.equal(errSess.height, 100);
  assert.equal(errSess.segment, "attention");
  const runSess = sessionAttentionProfile({ sid: "s2", agent: "claude", state: "running", title: "Go", lastAt: 100 });
  assert.equal(runSess.tone, "doing");
  assert.equal(runSess.height, 68);
  assert.equal(runSess.segment, "active");
  const idleSess = sessionAttentionProfile({ sid: "s3", agent: "claude", state: "idle", title: "Done", lastAt: 50 });
  assert.equal(idleSess.tone, "done");
  assert.equal(idleSess.height, 40);
  assert.equal(idleSess.segment, "settled");

  assert.deepEqual(normalizeProjectBoardSettings({ altitudeDock: { x: null, y: null } }).altitudeDock, {
    x: null,
    y: null,
    collapsed: false,
  });
  assert.deepEqual(normalizeProjectBoardSettings({ altitudeDock: { x: "", y: undefined } }).altitudeDock, {
    x: null,
    y: null,
    collapsed: false,
  });
  assert.deepEqual(normalizeProjectBoardSettings({ altitudeDock: { x: 0, y: 120, collapsed: true } }).altitudeDock, {
    x: 0,
    y: 120,
    collapsed: true,
  });
});

test("formatDisplaySummary and cleanDisplayTaskTitle strip raw markdown and redundant prefixes", () => {
  assert.equal(
    formatDisplaySummary("**结论**：`python3` [🔗](file:///tmp/a.py) [Spec](file:///tmp/spec.md)"),
    "结论：python3 Spec",
  );
  assert.equal(
    cleanDisplayTaskTitle("P1 card-walk -> Fix crash", { projectName: "card-walk", hasPriorityBadge: true }),
    "Fix crash",
  );
  assert.equal(
    cleanDisplayTaskTitle("[[agent-deck]] -> Confirm PR", { projectName: "agent-deck", hasPriorityBadge: false }),
    "Confirm PR",
  );
  assert.equal(cleanDisplayTaskTitle("card-walk", { projectName: "card-walk", hasPriorityBadge: false }), "card-walk");
  assert.equal(
    cleanDisplayTaskTitle("🤖 06:06-07:35 **[[nautilus-spiral]] -> Vercel Visualization F**", {
      projectName: "螺旋日志",
      stripAutoPrefix: true,
    }),
    "Vercel Visualization F",
  );
  assert.equal(
    extractConciseSummary("任务：先实现方案；结论：已完成 `lint` 并等待验收"),
    "已完成 lint 并等待验收",
  );
  assert.equal(extractConciseSummary("任务：核对最新 PR 变更"), "核对最新 PR 变更");
});

test("resolveSemanticColorTone and profile colorTone align fine-grained semantics with keyword.css", () => {
  const cases = [
    [{ kw: "ERRORED" }, "failed"],
    [{ kw: "FAILED" }, "failed"],
    [{ runtimeState: "error" }, "failed"],
    [{ kw: "HITLIMIT" }, "hitlimit"],
    [{ runtimeState: "limit" }, "hitlimit"],
    [{ kw: "NEEDOK" }, "needok"],
    [{ kw: "DOING", hasPendingQuestion: true }, "needok"],
    [{ runtimeState: "needs-approval" }, "needok"],
    [{ kw: "TOREVIEW" }, "toreview"],
    [{ kw: "WAITING" }, "waiting"],
    [{ kw: "WAIT" }, "waiting"],
    [{ kw: "MAYBE" }, "waiting"],
    [{ runtimeState: "wait" }, "waiting"],
    [{ runtimeState: "quiet" }, "waiting"],
    [{ kw: "DELEGATED" }, "delegated"],
    [{ kw: "QUEUED" }, "queued"],
    [{ runtimeState: "queued" }, "queued"],
    [{ kw: "DOING" }, "doing"],
    [{ kw: "NOW" }, "doing"],
    [{ kw: "IN-PROGRESS" }, "doing"],
    [{ runtimeState: "running" }, "doing"],
    [{ kw: "PAUSED" }, "paused"],
    [{ kw: "SUSPENDED" }, "suspended"],
    [{ kw: "todo4AI" }, "todo4ai"],
    [{ kw: "TODO" }, "todo"],
    [{ kw: "LATER" }, "todo"],
    [{ kw: "DONE" }, "done"],
    [{ kw: "YES" }, "done"],
    [{ runtimeState: "settled" }, "done"],
    [{ kw: "CANCELLED" }, "cancelled"],
    [{ kw: "CANCELED" }, "cancelled"],
    [{ kw: "NO" }, "cancelled"],
  ];
  for (const [input, expected] of cases) {
    assert.equal(resolveSemanticColorTone(input), expected, JSON.stringify(input));
  }

  const waitingTask = taskAttentionProfile({ key: "k-w", title: "Wait CI", kw: "WAITING" });
  assert.equal(waitingTask.tone, "review");
  assert.equal(waitingTask.colorTone, "waiting");

  const delegatedTask = taskAttentionProfile({ key: "k-d", title: "Run Codex", kw: "DELEGATED" });
  assert.equal(delegatedTask.tone, "doing");
  assert.equal(delegatedTask.colorTone, "delegated");

  const cancelledTask = taskAttentionProfile({ key: "k-c", title: "Drop", kw: "CANCELLED", column: "done" });
  assert.equal(cancelledTask.tone, "done");
  assert.equal(cancelledTask.colorTone, "cancelled");

  const t4aTask = taskAttentionProfile({ key: "k-ai", title: "Queue AI", kw: "todo4AI" });
  assert.equal(t4aTask.tone, "todo");
  assert.equal(t4aTask.colorTone, "todo4ai");

  const projLimit = projectAttentionProfile({ id: "p-lim", name: "Lim", counts: { limit: 1 } });
  assert.equal(projLimit.tone, "failed");
  assert.equal(projLimit.colorTone, "hitlimit");

  const projWait = projectAttentionProfile({ id: "p-wait", name: "Wait", counts: { waiting: 2 } });
  assert.equal(projWait.tone, "review");
  assert.equal(projWait.colorTone, "waiting");

  const sessQueued = sessionAttentionProfile({ sid: "s-q", agent: "codex", state: "queued" });
  assert.equal(sessQueued.tone, "doing");
  assert.equal(sessQueued.colorTone, "queued");
});

test("taskAttentionProfile cleans project prefixes and extractTaskHoverDetail captures full context without redundancy", () => {
  const withPrefix = taskAttentionProfile({
    key: "p1",
    title: "P1 [[agent-deck]] -> 修复登录态过期",
    parentTitle: "agent-deck -> 鉴权改造",
    projectName: "agent-deck",
    priority: "A",
    kw: "DOING",
    excerpt: "**任务**：完整说明登录态过期排查；**结论**：已修复并待复测",
  });
  assert.equal(withPrefix.title, "修复登录态过期");
  assert.equal(withPrefix.parentTitle, "鉴权改造");
  assert.equal(withPrefix.detail, "任务：完整说明登录态过期排查；结论：已修复并待复测");

  const withFallbackProj = taskAttentionProfile({
    key: "p2",
    title: "🤖 07:10-07:25 **[[custom-proj]] -> 完成测试**",
    kw: "DONE",
    recordLines: ["⏱ 07:10-07:25 · 1k", "🔗 [Session](codex://threads/s1)", "第1轮：已通过全部单测 <!-- ad-turn:s1:1 -->", "- 补全边界用例 ^ad-1"],
  }, { projectName: "custom-proj" });
  assert.equal(withFallbackProj.title, "完成测试");
  assert.equal(withFallbackProj.detail, "已通过全部单测\n- 补全边界用例");

  // Pending question wins over excerpt and suppresses exact duplicate
  assert.equal(
    extractTaskHoverDetail({
      hasPendingQuestion: true,
      pendingQuestion: "是否保留旧接口?",
      excerpt: "旧结论",
    }, { title: "上线检查" }),
    "❓ 是否保留旧接口?",
  );
  assert.equal(
    extractTaskHoverDetail({
      hasPendingQuestion: true,
      pendingQuestion: "上线检查",
      excerpt: "等待灰度放量观察 2 小时",
    }, { title: "上线检查" }),
    "等待灰度放量观察 2 小时",
  );

  // Longer full prompt containing short auto-title is retained
  assert.equal(
    extractTaskHoverDetail({
      session: { title: "修复 hover 信息展示：非全部项目不显示项目名且不显示 Agent 信息" },
    }, { title: "修复 hover 信息展示" }),
    "修复 hover 信息展示：非全部项目不显示项目名且不显示 Agent 信息",
  );
  // Exact/shorter duplicate is suppressed
  assert.equal(
    extractTaskHoverDetail({
      excerpt: "修复 hover",
      session: { step: "修复 hover 信息展示" },
    }, { title: "修复 hover 信息展示" }),
    "",
  );

  // Unified session-title-core resolution across attention ruler and task hover
  const revUsage = {
    titles: new Map([["sid-rev", "修订后新标题"]]),
    clientTitles: new Set(["sid-rev"]),
    customTitles: new Set(),
    hasClientTitle: (sid) => sid === "sid-rev",
    meta: new Map([["sid-rev", { title: "修订后新标题", clientTitle: true }]]),
  };
  assert.equal(
    sessionAttentionProfile({
      sid: "sid-rev",
      agent: "workbuddy",
      state: "wait",
      title: "旧标题",
    }, { usage: revUsage, autoTitles: { "sid-rev": { title: "旧缓存" } } }).title,
    "修订后新标题",
  );
  assert.equal(
    sessionAttentionProfile({
      sid: "sid-path",
      agent: "cursor",
      state: "run",
      text: "@C:\\Users\\Thinkpad\\Desktop\\doc.md 排查问题",
    }).title,
    "排查问题",
  );
  assert.equal(
    sessionAttentionProfile({
      sid: "sid-cached",
      agent: "antigravity",
      state: "wait",
      text: "C:\\Users\\Thinkpad\\.cursor\\projects\\c-Users-Thinkpad-2026-售前工厂",
    }, { autoTitles: { "sid-cached": { title: "自动命名标题" } } }).title,
    "自动命名标题",
  );
  assert.equal(
    extractTaskHoverDetail({
      session: {
        sid: "sid-hover",
        text: "C:\\Users\\Thinkpad\\.cursor\\projects\\c-Users-Thinkpad-2026-售前工厂",
        step: "正在验证标题一致性",
      },
    }, { title: "其他任务", autoTitles: { "sid-hover": { title: "统一悬停标题" } } }),
    "统一悬停标题",
  );
});

}

// --- merged from project-attention-ruler.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: path } = await import('node:path');
const { test } = await import('node:test');
const { createFakeElement, loadPluginBundle } = await import('./helpers/load-plugin.mjs');

const {
  flashRulerTarget,
  hideAttentionRuler,
  renderAttentionRuler,
  renderPinDock,
  renderStepRuler,
  runRulerJump,
  setLanguage,
} = await loadPluginBundle(`
  export * from "./src/ui/attention-ruler/attention-ruler.js";
  export { setLanguage } from "./src/i18n.js";
`);
setLanguage("en");

function element(tag = "div", opts = {}) {
  const el = createFakeElement(tag, opts);
  el.style = {
    vars: {},
    setProperty(k, v) { this.vars[k] = v; },
  };
  el.createEl = (childTag, o = {}) => el.appendChild(element(childTag, o));
  el.createDiv = (o = {}) => el.createEl("div", o);
  el.createSpan = (o = {}) => el.createEl("span", o);
  el.appendChild = (child) => el.insertBefore(child, null);
  el.insertBefore = (child, before) => {
    if (child === before) return child;
    child.parent?.removeChild?.(child);
    const idx = before ? el.children.indexOf(before) : el.children.length;
    el.children.splice(idx >= 0 ? idx : el.children.length, 0, child);
    child.parent = el;
    return child;
  };
  el.removeChild = (child) => {
    const idx = el.children.indexOf(child);
    if (idx >= 0) el.children.splice(idx, 1);
    child.parent = null;
    return child;
  };
  el.remove = () => el.parent?.removeChild?.(el);
  Object.defineProperties(el, {
    parentNode: { get: () => el.parent },
    firstChild: { get: () => el.children[0] || null },
    nextSibling: { get: () => el.parent?.children[el.parent.children.indexOf(el) + 1] || null },
  });
  return el;
}

test("renderAttentionRuler builds segments, shingles, bottom priority, escalation, hover tip, and drag reorder", () => {
  const host = element();
  const clicks = [];
  const reorders = [];
  const groups = [
    {
      key: "attention",
      bars: [
        { key: "t1", title: "Fix auth", tone: "failed", height: 100, tier: 2, pinned: true, priority: { tier: "p0" }, stateLabel: "ERRORED", projectName: "Alpha", agent: "codex" },
        { key: "t2", title: "Review PR", tone: "review", height: 100, tier: 1, priority: { tier: "p1" }, stateLabel: "NEEDOK" },
      ],
    },
    {
      key: "settled",
      bars: [
        { key: "t3", title: "Done task", tone: "done", height: 40, tier: 0, priority: { tier: "" } },
      ],
    },
  ];
  renderAttentionRuler(host, {
    groups,
    selectedKey: "t2",
    escalating: new Map([["t2", 68]]),
  }, {
    onSelect: (bar) => clicks.push(bar.key),
    onReorder: (g, src, dst, after) => reorders.push([g, src, dst, after]),
  });

  assert.equal(host.hidden, false);
  const barsEl = host._barsEl;
  assert.equal(barsEl.children.length, 4, "2 attention bars + 1 separator + 1 settled bar");
  assert.equal(barsEl.children[2].classList.contains("ad-ruler__sep"), true);

  const b1 = barsEl.children[0];
  const b2 = barsEl.children[1];
  assert.equal(b1.dataset.tone, "failed");
  assert.equal(b1.dataset.prio, "p0");
  assert.equal(b1.getAttribute("aria-label"), undefined, "bar must not set aria-label so Obsidian does not render duplicate native tooltip");
  assert.equal(b1._srEl.textContent, "Fix auth");
  assert.equal(b1.classList.contains("is-pinned"), true);
  assert.equal(b1.classList.contains("has-shingles"), true);
  assert.equal(b1._colEl.classList.contains("ad-ruler__col"), true);
  assert.equal(b1._baseEl.parentNode, b1._colEl);
  assert.equal(b1._shingleEls[0].parentNode, b1._colEl);
  assert.equal(b1._shingleEls.length, 2);
  assert.equal(b2.classList.contains("is-selected"), true);
  assert.equal(b2.classList.contains("is-escalating"), true);
  assert.equal(b2.style.vars["--ad-from-h"], "68%");

  host.getBoundingClientRect = () => ({ left: 0, width: 320 });
  host._tipEl.getBoundingClientRect = () => ({ width: 220 });
  b1.getBoundingClientRect = () => ({ left: 4, width: 14 });
  b1.events.mouseenter();
  assert.equal(b1.classList.contains("is-dock-hover"), true);
  assert.equal(b2.classList.contains("is-dock-near"), true);
  assert.equal(host._tipEl.hidden, false);
  assert.equal(host._tipEl.style.vars["--ad-tip-x"], "0px", "left-edge tooltip clamps to 0px without overflowing container left");
  const lastBar = barsEl.children[3];
  lastBar.getBoundingClientRect = () => ({ left: 300, width: 14 });
  lastBar.events.mouseenter();
  assert.equal(host._tipEl.style.vars["--ad-tip-x"], "100px", "right-edge tooltip clamps cleanly within host width");
  barsEl.events.mouseleave();
  assert.equal(host._tipEl.hidden, true);

  b1.events.click({ stopPropagation() {} });
  assert.deepEqual(clicks, ["t1"]);

  b1.events.dragstart({ dataTransfer: { setData() {} } });
  b2.events.dragover({ preventDefault() {}, clientX: 90, dataTransfer: {} });
  assert.equal(b2.classList.contains("is-drop-after"), true);
  b2.events.drop({ preventDefault() {}, stopPropagation() {} });
  assert.deepEqual(reorders, [["attention", "t1", "t2", true]]);
});

test("renderPinDock caps at 5 items and supports select + unpin", () => {
  const host = element();
  const selected = [];
  const unpinned = [];
  const items = Array.from({ length: 7 }, (_, i) => ({
    key: `p${i}`, title: `Proj ${i}`, tone: i === 0 ? "failed" : "doing", badge: i === 0 ? "1" : "",
  }));
  renderPinDock(host, items, {
    onSelect: (it) => selected.push(it.key),
    onUnpin: (it) => unpinned.push(it.key),
  });
  assert.equal(host.hidden, false);
  assert.equal(host._listEl.children.length, 5);
  host._listEl.children[0].events.click({ stopPropagation() {} });
  host._listEl.children[1]._unpinEl.events.click({ stopPropagation() {} });
  assert.deepEqual(selected, ["p0"]);
  assert.deepEqual(unpinned, ["p1"]);

  renderPinDock(host, []);
  assert.equal(host.hidden, true);
});

test("renderStepRuler renders chronological steps and dispatches selection", () => {
  const host = element();
  const picked = [];
  renderStepRuler(host, [
    { id: "s1", tone: "doing", resolved: true, label: "Step 1" },
    { id: "s2", tone: "review", resolved: false, label: "Step 2" },
  ], {
    selectedId: "s2",
    onSelect: (s) => picked.push(s.id),
  });
  assert.equal(host.hidden, false);
  assert.equal(host.children.length, 2);
  assert.equal(host.children[0]._fillEl.classList.contains("is-resolved"), true);
  assert.equal(host.children[1].getAttribute("aria-pressed"), "true");
  host.children[0].events.click();
  assert.deepEqual(picked, ["s1"]);
});

test("flashRulerTarget, hideAttentionRuler, and runRulerJump handle non-Array HTMLCollection siblings and fallback chain", () => {
  const parent = element();
  const c1 = parent.createDiv();
  const c2 = parent.createDiv();
  c1.classList.add("is-selected-bar");
  let scrolled = null;
  c2.scrollIntoView = (opts) => { scrolled = opts; };
  // Simulate browser HTMLCollection (iterable without Array.prototype.find)
  const htmlCollection = {
    0: c1,
    1: c2,
    length: 2,
    [Symbol.iterator]: function* () {
      yield c1;
      yield c2;
    },
  };

  assert.equal(flashRulerTarget(c2, { block: "center", siblings: htmlCollection }), true);
  assert.deepEqual(scrolled, { block: "center", inline: "nearest", behavior: "auto" });
  assert.equal(c1.classList.contains("is-selected-bar"), false);
  assert.equal(c2.classList.contains("is-selected-bar"), true);
  assert.equal(c2.classList.contains("is-flash"), true);
  c2.events.animationend();
  assert.equal(c2.classList.contains("is-flash"), false);

  // Repeat click re-adds .is-flash cleanly
  assert.equal(flashRulerTarget(c2, { block: "start", siblings: htmlCollection }), true);
  assert.equal(c2.classList.contains("is-flash"), true);
  assert.equal(flashRulerTarget(null), false);

  const tried = [];
  assert.equal(runRulerJump([
    () => { tried.push("first"); return false; },
    () => { tried.push("second"); return true; },
    () => { tried.push("third"); return true; },
  ]), true);
  assert.deepEqual(tried, ["first", "second"]);
  assert.equal(runRulerJump([() => false]), false);

  const host = element();
  renderAttentionRuler(host, { groups: [{ key: "a", bars: [{ key: "b1", title: "One" }] }] });
  assert.equal(host.hidden, false);
  assert.equal(host._rulerBarEls.length, 1);
  hideAttentionRuler(host);
  assert.equal(host.hidden, true);
  assert.equal(host._barsEl.children.length, 0);
  assert.deepEqual(host._rulerBarEls, []);
});

test("flashRulerTarget pins target card strictly flush to scroller top with dynamic --ad-jump-pad runway and horizontal scroll", () => {
  const columnsScroller = element("div", { cls: "ad-project-task-board__columns", attr: { "data-ad-scroll": "x" } });
  columnsScroller.scrollLeft = 0;
  columnsScroller.clientWidth = 400;
  columnsScroller.scrollWidth = 900;
  columnsScroller.getBoundingClientRect = () => ({ left: 100, right: 500, top: 80, bottom: 700, width: 400, height: 620 });
  const hScrollCalls = [];
  columnsScroller.scrollTo = (opts) => hScrollCalls.push(opts);

  const col = columnsScroller.createDiv({ cls: "ad-project-task-board__column" });
  const vScroller = col.createDiv({ cls: "ad-project-task-board__cards", attr: { "data-ad-scroll": "y" } });
  vScroller.scrollTop = 40;
  vScroller.clientTop = 2;
  vScroller.clientHeight = 300;
  vScroller.scrollHeight = 520;
  vScroller.getBoundingClientRect = () => ({ left: 520, right: 740, top: 120, bottom: 422, width: 220, height: 302 });
  const vScrollCalls = [];
  vScroller.scrollTo = (opts) => vScrollCalls.push(opts);

  const topCard = vScroller.createDiv({ cls: "ad-ptb-card" });
  topCard.getBoundingClientRect = () => ({ left: 522, right: 738, top: 82, bottom: 160, width: 216, height: 78 });

  const bottomCard = vScroller.createDiv({ cls: "ad-ptb-card" });
  bottomCard.getBoundingClientRect = () => ({ left: 522, right: 738, top: 480, bottom: 580, width: 216, height: 100 });

  // Jump to bottom card inside an off-screen column
  assert.equal(flashRulerTarget(bottomCard, { block: "start", inline: "center" }), true);
  // H-scroll: (522 - 100) - (400 - 216)/2 = 422 - 92 = 330
  assert.deepEqual(hScrollCalls, [{ left: 330, behavior: "auto" }]);
  // V-scroll targetTop = 40 + (480 - (120 + 2)) = 398
  // neededPad = 398 + 300 - 520 = 178
  assert.equal(vScroller.style.vars["--ad-jump-pad"], "178px");
  assert.deepEqual(vScrollCalls, [{ top: 398, behavior: "auto" }]);

  // Next jump to top card clears temporary bottom runway
  vScroller.scrollTop = 398;
  vScroller.scrollHeight = 520 + 178;
  topCard.getBoundingClientRect = () => ({ left: 522, right: 738, top: -276, bottom: -198, width: 216, height: 78 });
  assert.equal(flashRulerTarget(topCard, { block: "start", inline: "nearest" }), true);
  assert.equal(vScroller.style.vars["--ad-jump-pad"], "0px");
  assert.equal(vScrollCalls[1].top, 0);

  // Switching to another scroller clears previous scroller's padding
  const listScroller = element("div", { cls: "ad-project-task-board__list", attr: { "data-ad-scroll": "y" } });
  listScroller.scrollTop = 0;
  listScroller.clientHeight = 300;
  listScroller.scrollHeight = 400;
  listScroller.getBoundingClientRect = () => ({ left: 0, right: 500, top: 100, bottom: 400, width: 500, height: 300 });
  listScroller.scrollTo = () => {};
  const listGroup = listScroller.createDiv({ cls: "ad-project-task-board__list-group" });
  const listCards = listGroup.createDiv({ cls: "ad-project-task-board__cards" });
  const listCard = listCards.createDiv({ cls: "ad-ptb-card" });
  listCard.getBoundingClientRect = () => ({ left: 20, right: 480, top: 280, bottom: 360, width: 460, height: 80 });

  assert.equal(flashRulerTarget(bottomCard, { block: "start", inline: "center" }), true);
  assert.ok(Number.parseInt(vScroller.style.vars["--ad-jump-pad"], 10) > 0);
  assert.equal(flashRulerTarget(listCard, { block: "start" }), true);
  assert.equal(vScroller.style.vars["--ad-jump-pad"], "0px");
  assert.equal(listScroller.style.vars["--ad-jump-pad"], "80px");
});

test("ruler, pin dock, and step ruler propagate data-color and tokens.css matches keyword.css hexes", () => {
  const host = element();
  renderAttentionRuler(host, {
    groups: [
      {
        key: "attention",
        bars: [
          { key: "k1", title: "Need confirm", tone: "review", colorTone: "needok", height: 100, segment: "attention", stateLabel: "等你" },
          { key: "k2", title: "Run agent", tone: "doing", colorTone: "delegated", height: 68, segment: "active", stateLabel: "委派" },
        ],
      },
    ],
  });
  const [b1, b2] = host._barsEl.children;
  assert.equal(b1.dataset.tone, "review");
  assert.equal(b1.dataset.color, "needok");
  assert.equal(b2.dataset.tone, "doing");
  assert.equal(b2.dataset.color, "delegated");

  b1.events.mouseenter();
  const tipState = host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-state"))[0];
  assert.equal(tipState?.dataset.tone, "review");
  assert.equal(tipState?.dataset.color, "needok");

  const pinHost = element();
  renderPinDock(pinHost, [{ key: "k1", title: "Need confirm", tone: "review", colorTone: "waiting" }]);
  assert.equal(pinHost._listEl.children[0]._dotEl.dataset.tone, "review");
  assert.equal(pinHost._listEl.children[0]._dotEl.dataset.color, "waiting");

  const stepHost = element();
  renderStepRuler(stepHost, [{ id: "st1", tone: "doing", colorTone: "queued", resolved: false }]);
  assert.equal(stepHost.children[0]._fillEl.dataset.tone, "doing");
  assert.equal(stepHost.children[0]._fillEl.dataset.color, "queued");

  const tokensCss = fs.readFileSync(path.resolve("src/styles/base/tokens.css"), "utf8");
  const keywordCss = fs.readFileSync(path.resolve("src/styles/views/keyword.css"), "utf8");
  const tokenVal = (name) => tokensCss.match(new RegExp(`${name}:\\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
  const kwVal = (kw) => {
    const k = kw.toUpperCase();
    const toHex = keywordCss.match(new RegExp(`\\[data-task-keyword='${k}'\\]\\s*\\{[^}]*--tsq-kw-to:\\s*(#[0-9a-fA-F]{6})`))?.[1];
    if (toHex) return toHex.toLowerCase();
    return keywordCss.match(new RegExp(`\\[data-task-keyword='${k}'\\][^{]*\\{[^}]*--tsq-kw:\\s*(#[0-9a-fA-F]{6})`))?.[1]?.toLowerCase();
  };

  assert.equal(tokenVal("--ad-ruler-failed"), kwVal("FAILED"));
  assert.equal(tokenVal("--ad-ruler-hitlimit"), kwVal("HITLIMIT"));
  assert.equal(tokenVal("--ad-ruler-toreview"), kwVal("TOREVIEW"));
  assert.equal(tokenVal("--ad-ruler-review"), kwVal("TOREVIEW"));
  assert.equal(tokenVal("--ad-ruler-needok"), kwVal("NEEDOK"));
  assert.equal(tokenVal("--ad-ruler-waiting"), kwVal("WAITING"));
  assert.equal(tokenVal("--ad-ruler-doing"), kwVal("DOING"));
  assert.equal(tokenVal("--ad-ruler-delegated"), kwVal("DELEGATED"));
  assert.equal(tokenVal("--ad-ruler-queued"), kwVal("QUEUED"));
  assert.equal(tokenVal("--ad-ruler-paused"), kwVal("PAUSED"));
  assert.equal(tokenVal("--ad-ruler-suspended"), kwVal("SUSPENDED"));
  assert.equal(tokenVal("--ad-ruler-todo"), kwVal("TODO"));
  assert.equal(tokenVal("--ad-ruler-todo4ai"), kwVal("todo4AI"));
  assert.equal(tokenVal("--ad-ruler-done"), kwVal("DONE"));
  assert.equal(tokenVal("--ad-ruler-cancelled"), kwVal("CANCELLED"));
});

test("renderAttentionRuler never falls back to project or agent metadata, and supports structured project/parent/detail", () => {
  const host = element();
  renderAttentionRuler(host, {
    groups: [
      {
        key: "attention",
        bars: [
          {
            key: "t-plain",
            title: "Verify hover tooltip",
            parentTitle: "Workbench polish",
            detail: "Full task context line 1\nLine 2",
            tone: "doing",
            stateLabel: "DOING",
            projectName: "SecretProj",
            agent: "antigravity",
          },
          {
            key: "t-all",
            title: "Cross project item",
            detail: "Needs confirmation",
            tone: "review",
            stateLabel: "NEEDOK",
            projectName: "Alpha",
            agent: "codex",
          },
        ],
      },
    ],
  });

  const [bPlain, bAll] = host._barsEl.children;
  bPlain.events.mouseenter();
  assert.equal(host._tipEl.classList.contains("has-project"), false);
  assert.equal(host._tipEl.classList.contains("has-detail"), true);
  assert.equal(host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-project")).length, 0);
  assert.equal(host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-meta")).length, 0);
  assert.equal(
    host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-title"))[0]?.textContent,
    "Workbench polish / Verify hover tooltip",
  );
  assert.equal(
    host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-detail"))[0]?.textContent,
    "Full task context line 1\nLine 2",
  );
  assert.equal(host._tipEl.textContent.includes("SecretProj"), false);
  assert.equal(host._tipEl.textContent.includes("antigravity"), false);

  // Re-render with describeProject enabled (All Projects mode)
  renderAttentionRuler(host, {
    groups: [{ key: "attention", bars: [bAll._bar] }],
  }, {
    describeProject: (bar) => bar.projectName || "",
    describeMeta: () => "",
  });
  host._barsEl.children[0].events.mouseenter();
  assert.equal(host._tipEl.classList.contains("has-project"), true);
  const headEl = host._tipEl.children[0];
  assert.equal(headEl.classList.contains("ad-ruler__tip-head"), true);
  assert.equal(headEl.findAll((c) => c.classList?.contains("ad-ruler__tip-project"))[0]?.textContent, "Alpha");
  assert.equal(headEl.findAll((c) => c.classList?.contains("ad-ruler__tip-title")).length, 0);
  assert.equal(host._tipEl.children[1]?.classList?.contains("ad-ruler__tip-title"), true);
  assert.equal(host._tipEl.children[1]?.textContent, "Cross project item");
  assert.equal(host._tipEl.textContent.includes("codex"), false);
});

test("renderAttentionRuler supports time-axis mode, honest day-only hover tooltip without fake 12:00, and dual-mode search states", () => {
  const host = element();
  const modeClicks = [];
  const winClicks = [];
  const layerClicks = [];
  const undatedClicks = [];
  const bucketClicks = [];
  const stepClicks = [];

  const dayBucket = {
    key: "slot:10",
    xPct: 20,
    height: 68,
    count: 1,
    hitCount: 1,
    dominantTone: "memory",
    dominantColorTone: "memory",
    dominantKind: "memory",
    hasBtw: false,
    hasMemory: true,
    precision: "day",
    primaryEvent: {
      key: "memory:m1",
      kind: "memory",
      title: "Cache invalidation rule",
      day: "2026-12-20",
      ts: new Date(2026, 11, 20, 12, 0, 0, 0).getTime(),
      tsPrecision: "day",
      tone: "memory",
      colorTone: "memory",
      stateLabel: "Memory",
    },
    events: [{
      key: "memory:m1",
      kind: "memory",
      title: "Cache invalidation rule",
      day: "2026-12-20",
      ts: new Date(2026, 11, 20, 12, 0, 0, 0).getTime(),
      tsPrecision: "day",
      tone: "memory",
      colorTone: "memory",
      stateLabel: "Memory",
    }],
    matchedEvents: [{ key: "memory:m1" }],
  };
  const dimBucket = {
    key: "slot:50",
    xPct: 80,
    height: 40,
    count: 1,
    hitCount: 0,
    dominantTone: "done",
    dominantColorTone: "done",
    dominantKind: "task",
    hasBtw: false,
    hasMemory: false,
    precision: "exact",
    primaryEvent: {
      key: "t-old",
      kind: "task",
      title: "Old done task",
      ts: new Date(2026, 11, 25, 14, 30, 0, 0).getTime(),
      tsPrecision: "exact",
      tone: "done",
      colorTone: "done",
      stateLabel: "DONE",
    },
    events: [{ key: "t-old", kind: "task", title: "Old done task", tone: "done", colorTone: "done", stateLabel: "DONE" }],
    matchedEvents: [],
  };

  renderAttentionRuler(host, {
    mode: "time",
    modeToggle: true,
    windowPreset: "30d",
    layers: { tasks: true, sessions: true, btw: true, memories: true },
    undatedCount: 3,
    timeAxis: {
      bands: [{ key: "wk:2026-12-19", startPct: 10, widthPct: 10, isWeekend: true }],
      labels: [{ key: "lbl:0", xPct: 0, text: "12/01", edge: "start" }, { key: "lbl:1", xPct: 100, text: "12/30", edge: "end" }],
      buckets: [dayBucket, dimBucket],
    },
    search: {
      active: true,
      hitKeys: new Set(["memory:m1"]),
      snippetsByKey: new Map([["memory:m1", "Matched cache snippet"]]),
      hitTotal: 1,
      hitIndex: 0,
      currentHitKey: "memory:m1",
    },
  }, {
    onModeChange: (m) => modeClicks.push(m),
    onWindowChange: (w) => winClicks.push(w),
    onToggleLayer: (l) => layerClicks.push(l),
    onSelectUndated: () => undatedClicks.push(true),
    onSelectBucket: (b) => bucketClicks.push(b.key),
    onStepSearchHit: (d) => stepClicks.push(d),
  });

  assert.equal(host.classList.contains("is-time-mode"), true);
  assert.equal(host._barsEl.hidden, true);
  assert.equal(host._timeEl.hidden, false);
  assert.equal(host._headEl._undatedBtn.hidden, false);
  assert.match(host._headEl._undatedBtn.textContent, /3/);

  const ticks = host._rulerTickEls;
  assert.equal(ticks.length, 2);
  assert.equal(ticks[0].classList.contains("is-search-hit"), true);
  assert.equal(ticks[0].classList.contains("is-search-current"), true);
  assert.equal(ticks[1].classList.contains("is-search-dim"), true);
  assert.equal(ticks[0].draggable, false);

  // Day-precision bucket hover shows YYYY-MM-DD and NEVER fabricates 12:00
  ticks[0].events.mouseenter();
  assert.equal(host._tipEl.hidden, false);
  const tipTime = host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-time"))[0]?.textContent;
  assert.equal(tipTime, "2026-12-20");
  assert.equal(tipTime.includes("12:00"), false);
  assert.equal(host._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-detail"))[0]?.textContent, "Matched cache snippet");

  ticks[0].events.click({ stopPropagation() {} });
  host._headEl._modeBtns.get("status").events.click({ stopPropagation() {} });
  host._headEl._winBtns.get("7d").events.click({ stopPropagation() {} });
  host._headEl._layerBtns.get("btw").events.click({ stopPropagation() {} });
  host._headEl._undatedBtn.events.click({ stopPropagation() {} });
  host._headEl._nextBtn.events.click({ stopPropagation() {} });
  assert.deepEqual(bucketClicks, ["slot:10"]);
  assert.deepEqual(modeClicks, ["status"]);
  assert.deepEqual(winClicks, ["7d"]);
  assert.deepEqual(layerClicks, ["btw"]);
  assert.equal(undatedClicks.length, 1);
  assert.deepEqual(stepClicks, [1]);

  // Status mode with search active applies hit/dim/current classes cleanly
  renderAttentionRuler(host, {
    mode: "status",
    modeToggle: true,
    groups: [{
      key: "col:todo",
      bars: [
        { key: "k-hit", title: "Hit task", tone: "todo", height: 40 },
        { key: "k-miss", title: "Other task", tone: "todo", height: 40 },
      ],
    }],
    search: {
      active: true,
      hitKeys: new Set(["k-hit"]),
      snippetsByKey: new Map([["k-hit", "Snippet hit"]]),
      hitTotal: 1,
      hitIndex: 0,
      currentHitKey: "k-hit",
    },
  });
  assert.equal(host._timeEl.hidden, true);
  assert.equal(host._barsEl.hidden, false);
  assert.equal(host._rulerBarEls[0].classList.contains("is-search-hit"), true);
  assert.equal(host._rulerBarEls[0].classList.contains("is-search-current"), true);
  assert.equal(host._rulerBarEls[1].classList.contains("is-search-dim"), true);
});

}
