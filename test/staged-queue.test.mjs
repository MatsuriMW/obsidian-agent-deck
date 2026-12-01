import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_WIP_LIMIT,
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
  appendCaptureToJournal,
} from "../src/staged-queue.js";
import { inboxSorted } from "../src/reply-inbox.js";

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
