import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { isPromptText, normalizeMultiline, parseBtwPrompt } from "../src/core/prompt-text.js";
import {
  ingestAntigravityLine,
  ingestClaudeLine,
  ingestCodexLine,
  ingestDshLine,
  recordSideBtw,
  finishSideBtw,
} from "../src/tracking/agent-ingestors.js";
import { AgentUsage, USAGE_CACHE_VERSION } from "../src/tracking/readers.js";
import { packFile, unpackFile } from "../src/tracking/usage-cache.js";
import { parseAntigravityParentRefHex } from "../src/tracking/aux-session-meta.js";
import { buildLiveSessions, buildRecentSessions, summarizeDay } from "../src/tracking/usage-summary.js";
import { SessionTitleManager } from "../src/tracking/session-titles.js";
import { isReservedMemoryFile } from "../src/memory/store.js";
import { applyScanDelta } from "../src/tracking/scan-worker-client.js";
import { buildRecentQuestions, buildSessionBtwList, syncBtwFeedToVault } from "../src/notes/recent-questions.js";
import {
  BTW_RE,
  RECORD_LINE_RE,
  btwMarker,
  cleanCompletedIdentifiers,
  kwLine,
  syncSessionEntry,
} from "../src/journal/index.js";
import { aiRecordGroups, buildTableModel, parseAiRecordRow, recordBadgeLabel } from "../src/journal/ai-records.js";
import { aiGeneratedLineIndices, cleanUserNoteLine } from "../src/context-core/note-hygiene.js";

function makeCtx(usage) {
  return {
    usage,
    dayKey: (ms) => new Date(ms).toISOString().slice(0, 10),
    projectName: (cwd) => path.basename(cwd || "") || "~",
    inferWorkspaceRoot: () => "",
  };
}

function makeFc(agent, sid, filePath = `/tmp/${sid}.jsonl`, cwd = "/work/proj") {
  return {
    path: filePath,
    agent,
    sid,
    id: sid,
    cwd,
    app: agent,
    days: new Map(),
    msgs: new Map(),
    titles: new Map(),
    live: null,
    lives: null,
  };
}

test("parseBtwPrompt and isPromptText detect literal /btw, Claude XML /btw, and DSH btw prefixes", () => {
  const lit = parseBtwPrompt("/btw 什么是幂等性？");
  assert.deepEqual(lit, { isBtw: true, text: "什么是幂等性？", origin: "slash-btw" });
  assert.equal(isPromptText("/btw 什么是幂等性？"), true);

  const litColon = parseBtwPrompt("/btw：为什么要用 HSETNX");
  assert.deepEqual(litColon, { isBtw: true, text: "为什么要用 HSETNX", origin: "slash-btw" });

  assert.equal(isPromptText("/btw"), false);
  assert.equal(parseBtwPrompt("/btwsomething").isBtw, false);

  const xml = parseBtwPrompt("<command-name>/btw</command-name>\n<command-message>btw</command-message>\n<command-args>解释一下 tail-call</command-args>");
  assert.deepEqual(xml, { isBtw: true, text: "解释一下 tail-call", origin: "slash-btw" });
  assert.equal(isPromptText("<command-name>/btw</command-name><command-args>解释一下 tail-call</command-args>"), true);
  assert.equal(isPromptText("<command-name>/login</command-name><command-args></command-args>"), false);

  const dshZh = parseBtwPrompt("你是专注解答旁问的独立专家。以下是用户针对当前上下文提出的问题，请直接给出专注、准确的回答；先前回话历史（包括任何工具调用及其结果）仅作为只读理解背景的参考，当前没有任何可用工具，严禁尝试发起工具调用或输出 <tool_call> 等调用标记，请直接使用纯文本或 Markdown 给出最终回答。不要在回答中重复无关的主会话内容。\n\n为什么要用 WeakMap？");
  assert.deepEqual(dshZh, { isBtw: true, text: "为什么要用 WeakMap？", origin: "dsh-btw" });

  const dshEn = parseBtwPrompt("You are a focused side-question expert. Answer the following question directly and specifically based on the context. Prior conversation history (including tool calls and results) is strictly read-only background context. You have no tools available. Do not attempt to invoke tools or output tool-call tags/blocks like <tool_call>. Answer directly in plain text or Markdown. Do not include unrelated main-session content.\n\nWhat is a phantom read?");
  assert.deepEqual(dshEn, { isBtw: true, text: "What is a phantom read?", origin: "dsh-btw" });
});

test("Antigravity fork side-Q&A detection separates pure side-Q&A from forked coding tasks", () => {
  const usage = new AgentUsage({ settings: { agents: {}, primaryAgents: ["antigravity"] } });
  const ctx = makeCtx(usage);
  const now = Date.now();
  const iso1 = new Date(now - 5000).toISOString();
  const iso2 = new Date(now - 3000).toISOString();

  // 1) Pure Antigravity side-Q&A (step0 > 0, no tools, <= 3 turns)
  const sideFc = makeFc("antigravity", "side-1", "/tmp/side-1.jsonl", "~");
  ingestAntigravityLine(ctx, JSON.stringify({
    step_index: 509,
    type: "USER_INPUT",
    created_at: iso1,
    content: "<USER_REQUEST>\n高信号问题是什么\n</USER_REQUEST>",
  }), sideFc, new Set());
  ingestAntigravityLine(ctx, JSON.stringify({
    step_index: 510,
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: iso2,
    content: "高信号问题是指直接影响正确性或架构的关键问题。",
  }), sideFc, new Set());

  assert.equal(sideFc.isSideQuestion, true);
  assert.equal(usage.isSideQuestionSession("side-1"), true);
  assert.equal(usage.meta.get("side-1")?.isSideQuestion, true);

  // 2) Forked coding task (step0 > 0, uses GENERIC / tool_calls) -> must NOT stay isSideQuestion
  const taskFc = makeFc("antigravity", "fork-task-1", "/tmp/fork-task-1.jsonl", "~");
  ingestAntigravityLine(ctx, JSON.stringify({
    step_index: 31,
    type: "USER_INPUT",
    created_at: iso1,
    content: "<USER_REQUEST>\n更新 DBS Skill 至最新版\n</USER_REQUEST>",
  }), taskFc, new Set());
  assert.equal(taskFc.isSideQuestion, true);
  ingestAntigravityLine(ctx, JSON.stringify({
    step_index: 32,
    type: "GENERIC",
    created_at: iso2,
    content: "tool execution",
  }), taskFc, new Set());
  assert.equal(taskFc.isSideQuestion, false);
  assert.equal(usage.isSideQuestionSession("fork-task-1"), false);
  assert.equal(usage.meta.get("fork-task-1")?.isSideQuestion, false);

  // 3) Reaching turn 4 without tools also turns off isSideQuestion
  const longFc = makeFc("antigravity", "long-chat-1", "/tmp/long-chat-1.jsonl", "~");
  for (let i = 0; i < 4; i++) {
    ingestAntigravityLine(ctx, JSON.stringify({
      step_index: 100 + i * 2,
      type: "USER_INPUT",
      created_at: new Date(now - (4000 - i * 500)).toISOString(),
      content: `<USER_REQUEST>\n问题 ${i + 1}\n</USER_REQUEST>`,
    }), longFc, new Set());
  }
  assert.equal(longFc.isSideQuestion, false);
  assert.equal(usage.isSideQuestionSession("long-chat-1"), false);
});

test("Claude inline/local_command /btw, DSH btw, and Codex /btw preserve parent & side metadata", () => {
  const usage = new AgentUsage({ settings: { agents: {}, primaryAgents: ["claude", "dsh", "codex"] } });
  const ctx = makeCtx(usage);
  const now = Date.now();
  const iso = (d) => new Date(now + d).toISOString();

  // Claude session with normal coding turn + local_command /btw + sidechain /btw
  const cFc = makeFc("claude", "claude-main", "/tmp/claude-main.jsonl", "/work/card-walk");
  ingestClaudeLine(ctx, JSON.stringify({
    type: "user",
    uuid: "u1",
    sessionId: "claude-main",
    cwd: "/work/card-walk",
    timestamp: iso(-9000),
    message: { role: "user", content: "修复 audio gain 问题" },
  }), cFc, new Set());
  ingestClaudeLine(ctx, JSON.stringify({
    type: "assistant",
    uuid: "a1",
    sessionId: "claude-main",
    cwd: "/work/card-walk",
    timestamp: iso(-8000),
    message: {
      id: "m1",
      role: "assistant",
      model: "claude-sonnet",
      stop_reason: "end_turn",
      content: [
        { type: "tool_use", id: "t1", name: "edit_file", input: { path: "src/audio-fx.js" } },
        { type: "text", text: "已修复 GainNode 旁路问题。" },
      ],
      usage: { input_tokens: 100, output_tokens: 50 },
    },
  }), cFc, new Set());
  ingestClaudeLine(ctx, JSON.stringify({
    type: "system",
    subtype: "local_command",
    uuid: "cmd1",
    sessionId: "claude-main",
    timestamp: iso(-6000),
    content: "<command-name>/btw</command-name><command-args>0 dBFS 是什么意思？</command-args>",
  }), cFc, new Set());
  ingestClaudeLine(ctx, JSON.stringify({
    type: "user",
    isSidechain: true,
    uuid: "sc1",
    sessionId: "claude-main",
    timestamp: iso(-5000),
    message: { role: "user", content: "/btw GainNode 的线性增益范围是多少？" },
  }), cFc, new Set());

  assert.equal(usage.isSideQuestionSession("claude-main"), false);
  assert.equal(cFc.sideBtw.length, 2);
  assert.equal(cFc.sideBtw[0].ask, "0 dBFS 是什么意思？");
  assert.equal(cFc.sideBtw[1].ask, "GainNode 的线性增益范围是多少？");

  // DSH btw forked session (subagent + pure btw)
  const dFc = makeFc("dsh", "dsh-btw-1", "/tmp/dsh-btw-1.jsonl", "/work/card-walk");
  ingestDshLine(ctx, JSON.stringify({
    type: "session",
    id: "dsh-btw-1",
    cwd: "/work/card-walk",
    parentSession: "dsh-parent-1",
    delegationDepth: 1,
    createdAt: now - 4000,
  }), dFc, new Set());
  ingestDshLine(ctx, JSON.stringify({
    type: "user/message",
    seq: 1,
    time: now - 3500,
    data: {
      source: { kind: "user" },
      content: [{
        type: "text",
        text: "You are a focused side-question expert. Answer the following question directly and specifically based on the context. Prior conversation history (including tool calls and results) is strictly read-only background context. You have no tools available. Do not attempt to invoke tools or output tool-call tags/blocks like <tool_call>. Answer directly in plain text or Markdown. Do not include unrelated main-session content.\n\n什么是 Web Audio GainNode？",
      }],
    },
  }), dFc, new Set());
  ingestDshLine(ctx, JSON.stringify({
    type: "assistant/message",
    seq: 2,
    time: now - 3000,
    data: { message: { role: "assistant", content: [{ type: "text", text: "用于控制音频流增益衰减的节点。" }] } },
  }), dFc, new Set());
  ingestDshLine(ctx, JSON.stringify({
    type: "turn/end",
    seq: 3,
    time: now - 2500,
    data: { reason: { kind: "done" } },
  }), dFc, new Set());

  assert.equal(dFc.isSideQuestion, true);
  assert.equal(dFc.rounds.list[0].isBtw, true);
  assert.equal(dFc.rounds.list[0].btwOrigin, "dsh-btw");
  assert.equal(dFc.rounds.list[0].ask, "什么是 Web Audio GainNode？");

  // Codex /btw session
  const xFc = makeFc("codex", "codex-btw-1", "/tmp/codex-btw-1.jsonl", "/work/card-walk");
  ingestCodexLine(ctx, JSON.stringify({ type: "session_meta", payload: { id: "codex-btw-1", cwd: "/work/card-walk" } }), xFc, new Set());
  ingestCodexLine(ctx, JSON.stringify({
    type: "response_item",
    timestamp: iso(-2000),
    payload: { type: "message", role: "user", content: [{ type: "input_text", text: "/btw WeakMap 为什么不会阻止垃圾回收？" }] },
  }), xFc, new Set());
  assert.equal(xFc.isSideQuestion, true);
  assert.equal(xFc.rounds.list[0].isBtw, true);
});

test("parseAntigravityParentRefHex extracts field-6 parent cascade UUID", () => {
  const realHex = "0A2431656137643363312D613662332D346135342D396236332D39396430326261313239373210FB0318042084012802322437363066373463362D373336302D346663652D616530392D343534303636393639376364";
  const parent = parseAntigravityParentRefHex(realHex, "af9b36c7-4984-4ed6-8d08-e0e6fcf59317");
  assert.equal(parent, "760f74c6-7360-4fce-ae09-4540669697cd");
  assert.equal(parseAntigravityParentRefHex("", "abc"), "");
});

test("packFile / unpackFile round-trips side-question fields at USAGE_CACHE_VERSION >= 40", () => {
  assert.ok(USAGE_CACHE_VERSION >= 40);
  const packed = packFile({
    path: "/tmp/a.jsonl",
    agent: "antigravity",
    size: 100,
    offset: 100,
    mtime: 1000,
    id: "sid-1",
    sid: "sid-1",
    cwd: "~",
    app: "antigravity",
    model: "gemini",
    days: new Map(),
    msgs: new Map(),
    titles: new Map(),
    live: null,
    zstd: false,
    sub: "",
    parentSid: "",
    metaRead: false,
    firstStepIndex: 509,
    hasToolCalls: false,
    isSideQuestion: true,
    sideBtw: [{ at: 1000, ask: "高信号问题是什么", said: "", isBtw: true, btwOrigin: "slash-btw" }],
  });
  const unpacked = unpackFile(packed);
  assert.equal(unpacked.firstStepIndex, 509);
  assert.equal(unpacked.hasToolCalls, false);
  assert.equal(unpacked.isSideQuestion, true);
  assert.equal(unpacked.sideBtw.length, 1);
  assert.equal(unpacked.sideBtw[0].ask, "高信号问题是什么");
});

test("summarizeDay, live/recent sessions, SessionTitleManager, and buildRecentQuestions isolate side-questions and expose /btw", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-btw-q-"));
  try {
    fs.mkdirSync(path.join(tmpHome, ".claude"), { recursive: true });
    const now = Date.now();
    const todayKey = new Date(now).toISOString().slice(0, 10).replace(/-/g, "_");
    fs.writeFileSync(path.join(tmpHome, ".claude", "history.jsonl"), [
      JSON.stringify({ display: "/btw MinerU 有 RAG 吗？", timestamp: now - 1500, project: "/work/card-walk", sessionId: "hist-1" }),
      JSON.stringify({ display: "/btw sk-secret1234567890abcdef 是什么", timestamp: now - 1200, project: "/work/card-walk", sessionId: "hist-2" }),
      JSON.stringify({ display: "普通问题不算 btw history", timestamp: now - 1000, project: "/work/card-walk", sessionId: "hist-3" }),
    ].join("\n") + "\n", "utf8");

    const usage = new AgentUsage({ settings: { agents: {}, primaryAgents: ["antigravity", "claude", "dsh"] } });
    const mainFc = makeFc("antigravity", "main-1", "/tmp/main-1.jsonl", "/work/card-walk");
    mainFc.days.set(todayKey, {
      sess: new Map([["main-1", { proj: "card-walk", cwd: "/work/card-walk", app: "antigravity", agent: "antigravity", ts: [600, 610], text: "主会话" }]]),
      prompts: 1,
    });
    mainFc.msgs.set("m1", { key: todayKey, sid: "main-1", proj: "card-walk", model: "gemini", out: 120, fresh: 300, cached: 50, at: now - 5000 });
    usage.files.set(mainFc.path, mainFc);
    usage.meta.set("main-1", {
      sid: "main-1",
      agent: "antigravity",
      title: "主会话",
      cwd: "/work/card-walk",
      lastAt: now - 4000,
      state: "wait",
      out: 120,
      fresh: 300,
      rounds: [{ n: 1, at: now - 4000, ask: "主会话任务", said: "已完成" }],
    });

    const sideFc = makeFc("antigravity", "side-1", "/tmp/side-1.jsonl", "~");
    sideFc.isSideQuestion = true;
    sideFc.days.set(todayKey, {
      sess: new Map([["side-1", { proj: "~", cwd: "~", app: "antigravity", agent: "antigravity", ts: [605], text: "旁问" }]]),
      prompts: 1,
    });
    sideFc.msgs.set("m2", { key: todayKey, sid: "side-1", proj: "~", model: "gemini", out: 40, fresh: 100, cached: 0, at: now - 3000 });
    sideFc.live = { sid: "side-1", at: now - 3000, state: "wait", cwd: "~", app: "antigravity" };
    usage.files.set(sideFc.path, sideFc);
    usage.markSideQuestion("side-1", true);
    usage.meta.set("side-1", {
      sid: "side-1",
      agent: "antigravity",
      title: "",
      cwd: "~",
      sideParentSid: "main-1",
      isSideQuestion: true,
      lastAt: now - 3000,
      state: "wait",
      out: 40,
      fresh: 100,
      rounds: [{ n: 1, at: now - 3000, ask: "高信号问题是什么", said: "高信号即关键问题", isBtw: true, btwOrigin: "slash-btw" }],
    });

    // Internal worker subagent (must NOT leak into buildRecentQuestions)
    usage.meta.set("worker-1", {
      sid: "worker-1",
      agent: "claude",
      cwd: "/work/card-walk",
      isSubagent: true,
      parentSid: "main-1",
      lastAt: now - 2000,
      rounds: [{ n: 1, at: now - 2000, ask: "子代理内部指令", said: "done" }],
    });

    const summary = summarizeDay(usage, todayKey);
    assert.equal(summary.sessions, 1);
    assert.equal(summary.list.length, 1);
    assert.equal(summary.list[0].sid, "main-1");
    assert.equal(summary.out, 160, "side-question token totals are still preserved");

    const liveDefault = buildLiveSessions(usage, { since: now - 60000 });
    assert.equal(liveDefault.some((x) => x.sid === "side-1"), false);
    const liveAll = buildLiveSessions(usage, { since: now - 60000, includeSideQuestions: true });
    assert.equal(liveAll.some((x) => x.sid === "side-1"), true);

    const recentDefault = buildRecentSessions(usage, { since: now - 60000 });
    assert.equal(recentDefault.some((x) => x.sid === "side-1"), false);
    const recentAll = buildRecentSessions(usage, { since: now - 60000, includeSideQuestions: true });
    assert.equal(recentAll.some((x) => x.sid === "side-1"), true);

    let titleCalls = 0;
    const mgr = new SessionTitleManager({ settings: { autoLogProvider: "auto" } }, {
      detect: () => ({ available: [{ id: "claude" }] }),
      model: async () => { titleCalls++; return '{"title":"x"}'; },
    });
    mgr.maybeQueue([{ sid: "side-1", isSideQuestion: true, text: "高信号问题是什么", lastText: "回答" }]);
    assert.equal(titleCalls, 0);

    const plugin = {
      settings: { dayCutoff: 0, agents: {}, primaryAgents: ["antigravity", "claude"] },
      usage,
      isLocalTrackingEnabled: () => true,
      agentEnabled: () => true,
    };
    const qs = await buildRecentQuestions(plugin, { days: 1, homeDir: tmpHome });
    assert.equal(qs.some((q) => q.sid === "worker-1"), false);
    const agySide = qs.find((q) => q.sid === "side-1");
    assert.ok(agySide);
    assert.equal(agySide.isBtw, true);
    assert.equal(agySide.isSideQuestion, true);
    assert.equal(agySide.project, "card-walk", "sideParentSid inherits parent project");
    assert.equal(agySide.src, "agy:side-1#R1");

    const histRedacted = qs.find((q) => q.sid === "hist-2");
    assert.ok(histRedacted);
    assert.equal(histRedacted.ask.includes("sk-secret"), false);
    assert.equal(histRedacted.ask.includes("[REDACTED]"), true);
    assert.equal(qs.some((q) => q.sid === "hist-3"), false);
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
});

test("buildRecentQuestions reserves slots for older /btw under limit, aligns days to business-day start, and captures pre-user local_command sid", async () => {
  const usage = new AgentUsage({ settings: { agents: {}, primaryAgents: ["claude", "codex"] } });
  const now = Date.now();
  const dtNow = new Date(now);
  const startToday = new Date(dtNow.getFullYear(), dtNow.getMonth(), dtNow.getDate(), 0, 0, 0, 0).getTime();
  const baseAt = Math.max(startToday + 60000, now - 3600000);

  // Older /btw inside window
  usage.meta.set("btw-old-1", {
    sid: "btw-old-1", agent: "codex", cwd: "/work/p", isSideQuestion: true, lastAt: baseAt + 1000,
    rounds: [{ n: 1, at: baseAt + 1000, ask: "什么是零拷贝？", said: "减少内核态拷贝", isBtw: true, btwOrigin: "slash-btw" }],
  });
  usage.meta.set("btw-old-2", {
    sid: "btw-old-2", agent: "codex", cwd: "/work/p", isSideQuestion: true, lastAt: baseAt + 2000,
    rounds: [{ n: 1, at: baseAt + 2000, ask: "什么是 COW？", said: "写时复制", isBtw: true, btwOrigin: "slash-btw" }],
  });
  // 15 newer normal rounds
  const normRounds = Array.from({ length: 15 }, (_, i) => ({
    n: i + 1, at: baseAt + 10000 + i * 1000, ask: `普通问题 ${i + 1} 是什么`, said: "ok",
  }));
  usage.meta.set("norm-many", {
    sid: "norm-many", agent: "codex", cwd: "/work/p", lastAt: baseAt + 25000, rounds: normRounds,
  });

  // Pre-user local_command /btw sets fc.sid
  const lcFc = makeFc("claude", "", "/tmp/lc-first.jsonl", "/work/card-walk");
  ingestClaudeLine(makeCtx(usage), JSON.stringify({
    type: "system", subtype: "local_command", uuid: "lc-1", sessionId: "lc-sess-99",
    timestamp: new Date(baseAt + 30000).toISOString(),
    content: "<command-name>/btw</command-name><command-args>什么是幂等性？</command-args>",
  }), lcFc, new Set());
  assert.equal(lcFc.sid, "lc-sess-99");
  usage.files.set(lcFc.path, lcFc);

  const plugin = {
    settings: { dayCutoff: 0, agents: {}, primaryAgents: ["claude", "codex"] },
    usage,
    isLocalTrackingEnabled: () => true,
    agentEnabled: () => true,
  };
  const capped = await buildRecentQuestions(plugin, { days: 1, limit: 5, homeDir: "/nonexistent-home-dir" });
  assert.equal(capped.length, 5);
  assert.equal(capped.filter((q) => q.isBtw).length, 3, "all 3 /btw items survive limit=5 despite 15 newer normal turns");
  assert.ok(capped.some((q) => q.src === "claude:lc-sess-99#B1"));
  assert.ok(capped[0].at >= capped[4].at, "result sorted desc by timestamp");

  // dayCutoff & since override check
  const yesterdayLate = new Date(dtNow.getFullYear(), dtNow.getMonth(), dtNow.getDate(), 1, 0, 0, 0).getTime();
  usage.meta.set("cutoff-hit", {
    sid: "cutoff-hit", agent: "codex", cwd: "/work/p", lastAt: yesterdayLate,
    rounds: [{ n: 1, at: yesterdayLate, ask: "cutoff 问题是什么", said: "" }],
  });
  const sinceOverride = await buildRecentQuestions(plugin, { since: baseAt + 15000, limit: 20, homeDir: "/nonexistent-home-dir" });
  assert.equal(sinceOverride.some((q) => q.sid === "btw-old-1"), false);
  assert.equal(sinceOverride.some((q) => q.src === "claude:lc-sess-99#B1"), true);
});

test("preserve newlines, recover Claude /btw answers (sidechain/stdout/subLine), link parentTitle, and sync _btw-feed.md", async () => {
  assert.equal(normalizeMultiline("行一   很多空格\r\n\r\n\r\n- 列表一\n- 列表二  "), "行一 很多空格\n\n- 列表一\n- 列表二");
  assert.equal(isReservedMemoryFile("Agent Deck/记忆/_btw-feed.md"), true);

  const usage = new AgentUsage({ settings: { agents: {}, primaryAgents: ["claude", "codex", "antigravity"] } });
  const ctx = makeCtx(usage);
  const now = Date.now();
  const iso = (d) => new Date(now + d).toISOString();

  // 1) Claude session: main turn + local_command with <local-command-stdout> + sidechain /btw with assistant reply
  const cFc = makeFc("claude", "claude-p1", "/tmp/claude-p1.jsonl", "/work/card-walk");
  ingestClaudeLine(ctx, JSON.stringify({
    type: "user", uuid: "u1", sessionId: "claude-p1", cwd: "/work/card-walk", timestamp: iso(-20000),
    message: { role: "user", content: "重构 Harvest 界面\n\n- 保留圆角\n- 修按钮对比度" },
  }), cFc, new Set());
  ingestClaudeLine(ctx, JSON.stringify({
    type: "assistant", uuid: "a1", sessionId: "claude-p1", cwd: "/work/card-walk", timestamp: iso(-18000),
    message: { id: "m1", role: "assistant", model: "claude-sonnet", stop_reason: "end_turn", content: [{ type: "text", text: "主会话已完成样式修改。" }], usage: { input_tokens: 10, output_tokens: 10 } },
  }), cFc, new Set());
  ingestClaudeLine(ctx, JSON.stringify({
    type: "system", subtype: "local_command", uuid: "cmd1", sessionId: "claude-p1", timestamp: iso(-15000),
    content: "<command-name>/btw</command-name><command-args>什么是层叠上下文？\n请举 1 个例子</command-args>",
  }), cFc, new Set());
  ingestClaudeLine(ctx, JSON.stringify({
    type: "user", uuid: "cmd1-out", parentUuid: "cmd1", sessionId: "claude-p1", timestamp: iso(-14500),
    message: { role: "user", content: "<local-command-stdout>层叠上下文（stacking context）决定 z-index 的比较边界。\n\n例如 backdrop-filter 会建立新上下文。</local-command-stdout>" },
  }), cFc, new Set());
  ingestClaudeLine(ctx, JSON.stringify({
    type: "user", isSidechain: true, uuid: "sc-u1", sessionId: "claude-p1", timestamp: iso(-12000),
    message: { role: "user", content: "/btw CSS color-mix 的百分比怎么算？" },
  }), cFc, new Set());
  ingestClaudeLine(ctx, JSON.stringify({
    type: "assistant", isSidechain: true, uuid: "sc-a1", parentUuid: "sc-u1", sessionId: "claude-p1", timestamp: iso(-11500),
    message: { id: "m-sc", role: "assistant", model: "claude-sonnet", stop_reason: "end_turn", content: [{ type: "text", text: "按加权比例插值，总和不足 100% 时其余由透明补足。" }] },
  }), cFc, new Set());
  usage.files.set(cFc.path, cFc);

  assert.equal(cFc.rounds.list[0].ask, "重构 Harvest 界面\n\n- 保留圆角\n- 修按钮对比度");
  assert.equal(cFc.rounds.list[0].said, "主会话已完成样式修改。", "sidechain assistant reply must not overwrite main round said");
  assert.equal(cFc.live.state, "wait", "sidechain assistant turn must not flip main session state");
  assert.equal(cFc.live.lastText, "主会话已完成样式修改。");
  assert.equal(cFc.sideBtw[0].ask, "什么是层叠上下文？\n请举 1 个例子");
  assert.ok(cFc.sideBtw[0].said.includes("z-index") && cFc.sideBtw[0].said.includes("\n\n"));
  assert.equal(cFc.sideBtw[1].said, "按加权比例插值，总和不足 100% 时其余由透明补足。");

  // 2) Subagent file subLine records sidechain /btw + answer and attaches parentSid
  const subFc = { ...makeFc("claude", "claude-p1", "/tmp/sub-agent-1.jsonl", "/work/card-walk"), sub: "agent-sub1", parentSid: "claude-p1" };
  usage.subLine(subFc, JSON.stringify({
    type: "user", isSidechain: true, uuid: "sub-u1", timestamp: iso(-9000),
    message: { role: "user", content: "/btw 什么是零拷贝？" },
  }));
  usage.subLine(subFc, JSON.stringify({
    type: "assistant", isSidechain: true, uuid: "sub-a1", parentUuid: "sub-u1", timestamp: iso(-8500),
    message: { id: "m-sub", role: "assistant", content: [{ type: "text", text: "避免内核态与用户态之间的冗余内存拷贝。" }] },
  }));
  usage.files.set(subFc.path, subFc);
  assert.equal(subFc.sideBtw[0].parentSid, "claude-p1");
  assert.equal(subFc.sideBtw[0].said, "避免内核态与用户态之间的冗余内存拷贝。");

  // Duplicate in history.jsonl for same session should be suppressed by answerful subLine item
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-btw-v2-"));
  try {
    fs.mkdirSync(path.join(tmpHome, ".claude"), { recursive: true });
    const fakeKey = ["sk", "proj", "secretvalue123456789"].join("-");
    fs.writeFileSync(path.join(tmpHome, ".claude", "history.jsonl"), [
      JSON.stringify({ display: "/btw 什么是零拷贝？", timestamp: now - 8900, project: "/work/card-walk", sessionId: "claude-p1" }),
      JSON.stringify({ display: `/btw Bearer ${fakeKey} 是什么`, timestamp: now - 7000, project: "/work/card-walk", sessionId: "claude-p1" }),
    ].join("\n") + "\n", "utf8");

    const vaultFiles = new Map();
    const dirs = new Set();
    const plugin = {
      settings: { dayCutoff: 0, agents: {}, primaryAgents: ["claude"], dream: { dir: "Agent Deck/记忆" } },
      usage,
      isLocalTrackingEnabled: () => true,
      agentEnabled: () => true,
      app: {
        vault: {
          getAbstractFileByPath: (p) => (vaultFiles.has(p) ? { path: p } : dirs.has(p) ? { path: p } : null),
          createFolder: async (p) => { dirs.add(p); },
          cachedRead: async (f) => vaultFiles.get(f.path),
          create: async (p, content) => { vaultFiles.set(p, content); return { path: p }; },
          process: async (f, fn) => { const next = fn(vaultFiles.get(f.path)); vaultFiles.set(f.path, next); return next; },
        },
      },
    };

    const qs = await buildRecentQuestions(plugin, { days: 1, limit: 20, homeDir: tmpHome });
    const zcMatches = qs.filter((q) => q.ask === "什么是零拷贝？");
    assert.equal(zcMatches.length, 1, "subagent sidechain /btw with answer deduplicates history.jsonl duplicate");
    assert.equal(zcMatches[0].said, "避免内核态与用户态之间的冗余内存拷贝。");
    assert.equal(zcMatches[0].parentTitle, "重构 Harvest 界面");

    const histParent = qs.find((q) => q.btwOrigin === "claude-history");
    assert.ok(histParent);
    assert.equal(histParent.parentSid, "claude-p1");
    assert.equal(histParent.parentTitle, "重构 Harvest 界面");
    assert.equal(histParent.ask.includes(fakeKey), false, "secret scrubbed in history btw");

    const stacked = qs.find((q) => q.ask.includes("什么是层叠上下文？"));
    assert.equal(stacked.ask, "什么是层叠上下文？\n请举 1 个例子");
    assert.equal(stacked.parentTitle, "重构 Harvest 界面");

    const btwList = buildSessionBtwList(plugin, { sid: "claude-p1" });
    assert.equal(btwList.length, 3);
    assert.ok(btwList[0].at <= btwList[1].at && btwList[1].at <= btwList[2].at);

    // Worker scan delta preserves sideQuestionSids
    const deltaTarget = new AgentUsage({ settings: { agents: {}, primaryAgents: ["antigravity"] } });
    applyScanDelta(deltaTarget, { sideQuestionSids: ["sq-99"] });
    assert.equal(deltaTarget.isSideQuestionSession("sq-99"), true);

    // Empty /btw feed must not create _btw-feed.md
    const emptyPlugin = { ...plugin, usage: new AgentUsage({ settings: { agents: {}, primaryAgents: ["claude"] } }) };
    assert.equal(await syncBtwFeedToVault(emptyPlugin, { days: 1, force: true, homeDir: "/nonexistent-home-dir" }), false);
    assert.equal(vaultFiles.has("Agent Deck/记忆/_btw-feed.md"), false);

    // Vault _btw-feed.md sync writes private: true + JSON fence, redacts secrets, and is idempotent
    assert.equal(await syncBtwFeedToVault(plugin, { days: 1, force: true, homeDir: tmpHome }), true);
    const feedBody = vaultFiles.get("Agent Deck/记忆/_btw-feed.md");
    assert.ok(feedBody && feedBody.startsWith("---\nprivate: true\nagent-deck-btw-feed: 1\n---"));
    assert.ok(feedBody.includes('"parentTitle": "重构 Harvest 界面"'));
    assert.equal(feedBody.includes(fakeKey), false);
    assert.ok(feedBody.includes("[REDACTED]"));
    assert.equal(await syncBtwFeedToVault(plugin, { days: 1, force: true, homeDir: tmpHome }), false, "unchanged feed skips rewrite");
  } finally {
    fs.rmSync(tmpHome, { recursive: true, force: true });
  }
  assert.equal(typeof recordSideBtw, "function");
  assert.equal(typeof finishSideBtw, "function");
});

test("syncSessionEntry writes inline/side /btw concisely under parent, upgrades answers in-place, and preserves user ideas", () => {
  const sid = "sess-parent-btw-1";
  const base = [
    "- DOING 🤖 优化记账脚本 ^ad-btw-parent1",
    "\t- ⏱ 10:00–10:15 · 共 15m · 1.2k tok · Claude",
  ].join("\n");

  const rounds = [
    { n: 1, at: 1000, ask: "帮我优化脚本", said: "已完成基础重构。" },
    { n: 2, at: 2000, isBtw: true, btwOrigin: "slash-btw", ask: "/btw 什么是幂等性？", said: "幂等性指多次执行与一次执行结果一致。" },
    { n: 3, at: 3000, ask: "补充边界测试", said: "全部测试已通过。" },
  ];
  const sideBtw = [
    { sid: "side-sub-1", at: 2500, ask: "Zero-copy 是什么？", said: "避免内核态与用户态之间的冗余内存拷贝。" },
    { sid: "hist-only-1", at: 2600, ask: "先记下这个问题稍后看", said: "" },
  ];

  const firstPass = syncSessionEntry(base, {
    sid,
    agent: "claude",
    blockId: "ad-btw-parent1",
    rounds,
    sideBtw,
    granularity: "round",
    detail: "brief",
    ensureId: false,
  }).text;

  // Inline /btw must NOT occupy 第N轮, while main round numbers (1 & 3) stay preserved
  assert.ok(firstPass.includes("第1轮："));
  assert.equal(/第2轮[：:]/.test(firstPass), false);
  assert.ok(firstPass.includes("第3轮："));
  assert.ok(firstPass.includes(`- 💡 旁问：什么是幂等性？ → 幂等性指多次执行与一次执行结果一致。 ${btwMarker(sid, "什么是幂等性？")}`));
  assert.ok(firstPass.includes("- 💡 旁问：Zero-copy 是什么？ → 避免内核态与用户态之间的冗余内存拷贝。"));
  assert.ok(firstPass.includes("- 💡 旁问：先记下这个问题稍后看 <!-- ad-btw:"));
  assert.ok(firstPass.indexOf("- 💡 旁问：") < firstPass.indexOf("- ⏱ "), "⏱ stays last after btw records");

  // Repeat sync is strictly idempotent
  assert.equal(syncSessionEntry(firstPass, {
    sid,
    agent: "claude",
    blockId: "ad-btw-parent1",
    rounds,
    sideBtw,
    granularity: "round",
    detail: "brief",
    ensureId: false,
  }).text, firstPass);

  // Answer arriving later upgrades question-only line in place without duplicating; pinned lines are untouched
  const pinLine = "\t- 💡 旁问：保持手动置顶 <!-- ad-pin -->";
  const withPin = firstPass.replace("\t- ⏱ ", `${pinLine}\n\t- ⏱ `);
  const upgraded = syncSessionEntry(withPin, {
    sid,
    agent: "claude",
    blockId: "ad-btw-parent1",
    rounds,
    sideBtw: [
      ...sideBtw.slice(0, 1),
      { sid: "hist-only-1", at: 2600, ask: "先记下这个问题稍后看", said: "就是先记录后补充。" },
      { sid: "pin-1", at: 2700, ask: "保持手动置顶", said: "不应覆盖已 Pin 行。" },
    ],
    granularity: "round",
    detail: "brief",
    ensureId: false,
  }).text;
  assert.ok(upgraded.includes("- 💡 旁问：先记下这个问题稍后看 → 就是先记录后补充。"));
  assert.equal(upgraded.match(/先记下这个问题稍后看/g).length, 1);
  assert.ok(upgraded.includes(pinLine));
  assert.equal(upgraded.includes("不应覆盖已 Pin 行"), false);

  // cleanCompletedIdentifiers strips ad-btw markers on DONE tasks, and repeat sync with blockId still dedupes visibly
  const doneText = upgraded.replace("- DOING 🤖", "- DONE 🤖");
  const cleanedDone = cleanCompletedIdentifiers(doneText);
  assert.equal(cleanedDone.includes("<!-- ad-btw:"), false);
  const reAddedDone = cleanedDone.replace("- DONE 🤖 优化记账脚本", "- DOING 🤖 优化记账脚本 ^ad-btw-parent1");
  const reSynced = syncSessionEntry(reAddedDone, {
    sid,
    agent: "claude",
    blockId: "ad-btw-parent1",
    rounds,
    sideBtw: [{ sid: "hist-only-1", at: 2600, ask: "先记下这个问题稍后看", said: "就是先记录后补充。" }],
    granularity: "round",
    detail: "brief",
    ensureId: false,
  }).text;
  assert.equal(reSynced.match(/什么是幂等性？/g).length, 1);
  assert.equal(reSynced.match(/先记下这个问题稍后看/g).length, 1);
});

test("btw journal records integrate with ai-records/note-hygiene while leaving user 💡 bullets untouched, and settledOnly filters pending btw", () => {
  const userIdea = "- 💡 今天的灵感：要不要做个独立插件";
  assert.equal(BTW_RE.test(userIdea), false);
  assert.equal(RECORD_LINE_RE.test(userIdea), false);
  assert.ok(kwLine(userIdea), "user 💡 line remains a normal list item");

  const btwQa = "\t- 💡 旁问：什么是幂等性？ → 多次执行与一次执行结果一致 <!-- ad-btw:abc1234567:deadbeef -->";
  const btwQOnly = "\t- 💡 旁问：待查问题 <!-- ad-btw:abc1234567:1234abcd -->";
  assert.equal(BTW_RE.test(btwQa), true);
  assert.equal(RECORD_LINE_RE.test(btwQa), true);
  assert.equal(kwLine(btwQa), null);

  assert.equal(cleanUserNoteLine(btwQa), "\t- 💡 旁问：什么是幂等性？ → 多次执行与一次执行结果一致");
  const lines = [
    "- DOING 🤖 优化记账脚本 ^ad-1",
    btwQa,
    btwQOnly,
    userIdea,
  ];
  const aiLines = aiGeneratedLineIndices(lines);
  assert.equal(aiLines.has(1), true);
  assert.equal(aiLines.has(2), true);
  assert.equal(aiLines.has(3), false, "top-level user 💡 idea must not be flagged as AI generated");

  const doc = [
    "- DONE 🤖 优化记账脚本",
    btwQa,
    btwQOnly,
  ].join("\n");
  const groups = aiRecordGroups(doc);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].records.length, 2);

  const parsedQa = parseAiRecordRow(btwQa);
  assert.equal(parsedQa.kind, "btw");
  assert.equal(parsedQa.task, "什么是幂等性？");
  assert.equal(parsedQa.conclusion, "多次执行与一次执行结果一致");
  const parsedQOnly = parseAiRecordRow(btwQOnly);
  assert.equal(parsedQOnly.kind, "btw");
  assert.equal(parsedQOnly.conclusion, "");

  const table = buildTableModel([
    { ...parsedQa, line: 1, sig: "1" },
    { ...parsedQOnly, line: 2, sig: "2" },
  ]);
  assert.equal(table.rows[0].type, "round");
  assert.equal(table.rows[0].badgeKind, "btw");
  assert.equal(table.rows[0].prompt, "什么是幂等性？");
  assert.equal(table.rows[0].conclusion, "多次执行与一次执行结果一致");
  assert.equal(table.rows[1].type, "span");
  assert.equal(table.rows[1].badgeKind, "btw");
  assert.equal(recordBadgeLabel("btw"), "旁问");

  // settledOnly + sinceMs filtering in buildSessionBtwList
  const usage = new AgentUsage({ settings: { agents: {}, primaryAgents: ["claude", "antigravity"] } });
  const now = 1_700_000_000_000;
  usage.meta.set("parent-x", {
    sid: "parent-x",
    agent: "claude",
    state: "run",
    lastAt: now,
    rounds: [
      { n: 1, at: now - 5000, isBtw: true, ask: "/btw 旧问题", said: "旧回答" },
      { n: 2, at: now - 1000, isBtw: true, ask: "/btw 刚刚发出的未完成问题", said: "" },
      { n: 3, at: now - 500, isBtw: true, ask: "/btw 已回答的新问题", said: "已有回答" },
    ],
  });
  usage.files.set("/tmp/parent-x.jsonl", {
    ...makeFc("claude", "parent-x"),
    sideBtw: [
      { sid: "parent-x", at: now - 1000, ask: "刚记录还没回复", said: "" },
      { sid: "parent-x", at: now - 40_000, ask: "超时的纯旁问", said: "" },
    ],
  });
  const plugin = { usage };
  const all = buildSessionBtwList(plugin, "parent-x");
  assert.equal(all.length, 5);
  const settled = buildSessionBtwList(plugin, "parent-x", { settledOnly: true, sinceMs: now - 3000, now });
  assert.deepEqual(settled.map((x) => x.ask), ["/btw 已回答的新问题"]);
});
