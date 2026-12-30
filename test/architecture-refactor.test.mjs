import test from "node:test";
import assert from "node:assert/strict";

import { ManagedTimers, CircuitBreaker, safeRun, bindConnectedInterval } from "../src/core/runtime-guard.js";
import {
  registerAgentCapability,
  getAgentCapability,
  hasAgentCapability,
  delegateAgents,
  acpAgents,
  cliHandoffAgents,
  canContinueInApp,
  archiveCapableAgents,
  permissionCapableAgents,
} from "../src/agent-registry.js";
import {
  extractWikilinkRefs,
  registerContextResolver,
  clearCustomContextResolvers,
  resolveDelegationContext,
  buildDelegationPayload,
  createDelegationRunner,
  HarnessPipeline,
} from "../src/delegation/harness.js";
import {
  fencedLines, frontmatterEnd, ignoredMarkdownLines, ownersOf, subtreeEnd, ancestorLines,
  itemLineFor, parentItem, contentSpan, blockLinesForRange, groupRowsEdit, collectSelectedRootLines,
} from "../src/core/outline.js";
import { registerAgentIngestor, getAgentIngestor, ingestAgentLine } from "../src/tracking/agent-ingestors.js";
import { registerRunnerClass, getRunnerClasses } from "../src/delegation/runners.js";

test("ManagedTimers tracks and disposes all timers and ignores new ones after dispose", () => {
  let nextId = 1;
  const activeIntervals = new Set();
  const activeTimeouts = new Set();
  const host = {
    setInterval: (_fn) => { const id = nextId++; activeIntervals.add(id); return id; },
    clearInterval: (id) => activeIntervals.delete(id),
    setTimeout: (_fn) => { const id = nextId++; activeTimeouts.add(id); return id; },
    clearTimeout: (id) => activeTimeouts.delete(id),
  };
  const timers = new ManagedTimers(host);
  const i1 = timers.setInterval(() => {}, 1000);
  const t1 = timers.setTimeout(() => {}, 1000);
  assert.equal(timers.size, 2);
  timers.clear(t1);
  assert.equal(activeTimeouts.size, 0);
  assert.equal(timers.size, 1);
  timers.dispose();
  assert.equal(activeIntervals.size, 0);
  assert.equal(timers.size, 0);
  assert.equal(timers.setInterval(() => {}, 1000), null);
  assert.notEqual(i1, null);

  const nodeTimers = new ManagedTimers();
  const nodeTimeout = nodeTimers.setTimeout(() => {}, 5000);
  assert.notEqual(nodeTimeout, null);
  assert.equal(nodeTimers.size, 1);
  nodeTimers.dispose();
  assert.equal(nodeTimers.size, 0);
});

test("bindConnectedInterval self-cleans when DOM widget disconnects", () => {
  let savedFn = null;
  let cleared = 0;
  const host = {
    setInterval: (fn) => { savedFn = fn; return 77; },
    clearInterval: (id) => { if (id === 77) cleared++; },
  };
  const el = { isConnected: true };
  let ticks = 0;
  bindConnectedInterval(el, "_adTimer", () => { ticks++; }, 500, host);
  savedFn();
  assert.equal(ticks, 1);
  el.isConnected = false;
  savedFn();
  assert.equal(ticks, 1);
  assert.equal(cleared, 1);
  assert.equal(el._adTimer, null);
});

test("bindConnectedInterval defaults to el.ownerDocument.defaultView for popout windows", () => {
  let savedFn = null;
  let cleared = 0;
  const popoutView = {
    setInterval: (fn) => { savedFn = fn; return 88; },
    clearInterval: (id) => { if (id === 88) cleared++; },
  };
  const el = {
    isConnected: true,
    ownerDocument: { defaultView: popoutView },
  };
  let ticks = 0;
  bindConnectedInterval(el, "_adTimer", () => { ticks++; }, 500);
  assert.equal(el._adTimer, 88);
  savedFn();
  assert.equal(ticks, 1);
  el.isConnected = false;
  savedFn();
  assert.equal(ticks, 1);
  assert.equal(cleared, 1);
  assert.equal(el._adTimer, null);
});

test("CircuitBreaker isolates recurring failures and resets cleanly after cooldown success", async () => {
  const breaker = new CircuitBreaker({ threshold: 2, cooldownMs: 5000 });
  const errors = [];
  const r1 = await safeRun("job", () => { throw new Error("boom 1"); }, { breaker, now: 1000, onError: (e) => errors.push(e.message) });
  assert.equal(r1.ok, false);
  assert.equal(breaker.snapshot(1000).state, "closed");

  const r2 = await safeRun("job", async () => { throw new Error("boom 2"); }, { breaker, now: 2000, onError: (e) => errors.push(e.message) });
  assert.equal(r2.ok, false);
  assert.equal(breaker.snapshot(2000).state, "open");

  const skipped = await safeRun("job", () => "should skip", { breaker, now: 3000 });
  assert.equal(skipped.skipped, true);

  assert.equal(breaker.snapshot(7000).state, "half-open");
  const recovered = await safeRun("job", async () => "ok", { breaker, now: 7000 });
  assert.equal(recovered.ok, true);
  assert.equal(recovered.value, "ok");
  assert.equal(breaker.snapshot(7000).state, "closed");
  assert.deepEqual(errors, ["boom 1", "boom 2"]);
});

test("agent-registry supports declarative capability queries and Open-Closed registration", () => {
  assert.ok(delegateAgents().includes("claude"));
  assert.ok(delegateAgents().includes("cursor"));
  assert.ok(delegateAgents().includes("trae"));
  assert.ok(!delegateAgents().includes("grokbot"));
  assert.deepEqual(acpAgents(), ["workbuddy", "dsh", "opencode", "hermes", "minimax", "cursor", "trae", "kimicode", "gemini"]);
  assert.ok(cliHandoffAgents().includes("workbuddy"));
  assert.equal(canContinueInApp("dsh"), true);
  assert.equal(canContinueInApp("claude"), true);
  assert.equal(canContinueInApp("codex"), true);
  assert.equal(canContinueInApp("workbuddy"), true, "ACP sessions started via CodeBuddy CLI can be resumed");
  assert.deepEqual(archiveCapableAgents(), ["claude", "codex", "hermes", "minimax", "t3code", "cindy", "orca", "kimicode"]);
  assert.deepEqual(permissionCapableAgents(), ["claude", "qoder"]);

  registerAgentCapability("custom-ext-agent", {
    delegate: true,
    runnerKind: "acp",
    acp: true,
    continueInApp: true,
  });
  assert.equal(hasAgentCapability("custom-ext-agent", "delegate"), true);
  assert.equal(getAgentCapability("custom-ext-agent").runnerKind, "acp");
  assert.ok(delegateAgents().includes("custom-ext-agent"));
});

test("harness extracts outline/wikilink context, runs extensible resolvers, hooks, and runner factory", async () => {
  clearCustomContextResolvers();
  const lines = [
    "- 模块重构计划 [[架构文档#分工|架构]]",
    "\t- TODO 完成 [[Harness规范]] 核心管道 ^ad-test",
  ];
  const block = { start: 1, end: 1, text: lines[1] };
  assert.deepEqual(extractWikilinkRefs(lines), [
    { target: "架构文档", subpath: "分工", alias: "架构" },
    { target: "Harness规范", subpath: "", alias: "" },
  ]);

  const disposeResolver = registerContextResolver({
    name: "linked-notes",
    resolve: (ctx) => ({
      section: `关联文档：${ctx.refs.map((r) => r.target).join(", ")}`,
    }),
  });

  try {
    const fakePlugin = { settings: { delegate: { confirmFirst: false } } };
    const ctx = await resolveDelegationContext({ lines, block });
    assert.equal(ctx.refs.length, 2);
    assert.match(ctx.extraSections[0], /关联文档：架构文档, Harness规范/);

    const payload = await buildDelegationPayload({ plugin: fakePlugin, file: { path: "daily/2026-11-16.md" }, lines, block });
    assert.match(payload.prompt, /模块重构计划/);
    assert.match(payload.prompt, /关联文档：架构文档, Harness规范/);
    assert.match(payload.prompt, /来自 Obsidian：daily\/2026-11-16\.md/);
  } finally {
    disposeResolver();
    clearCustomContextResolvers();
  }

  const events = [];
  const pipe = new HarnessPipeline();
  pipe.use({ beforeDelegate: (p) => events.push(`before:${p.name}`), afterResult: () => events.push("after") });
  await pipe.run("beforeDelegate", { name: "task-1" });
  await pipe.run("afterResult", {});
  assert.deepEqual(events, ["before:task-1", "after"]);

  class FakeAcp { constructor(d, j) { this.d = d; this.j = j; } }
  const runner = createDelegationRunner("opencode", { id: "del" }, { id: "job" }, { acp: FakeAcp });
  assert.ok(runner instanceof FakeAcp);
});

test("outline, agent-ingestors, and delegation-runners extension points work without cycles", () => {
  const md = ["---", "date: 2026-11-16", "---", "- Root", "  ```md", "  - Inside fence", "  ```", "  - Child", "    - Grandchild", "- Sibling"];
  assert.equal(frontmatterEnd(md), 3);
  const fenced = fencedLines(md);
  assert.ok(fenced.has(4) && fenced.has(5) && fenced.has(6));
  const owners = ownersOf(md, fenced);
  assert.equal(owners[7], 3);
  assert.equal(owners[8], 7);
  assert.equal(subtreeEnd(md, 3), 9);
  assert.deepEqual(ancestorLines(md, 8, fenced), ["- Root", "  ```md", "  - Inside fence", "  ```", "  - Child"]);

  registerAgentIngestor("custom-ingest-agent", (ctx, entry) => {
    if (entry.msg) ctx.text.add(entry.msg);
    return true;
  });
  assert.equal(typeof getAgentIngestor("custom-ingest-agent"), "function");
  const textSeen = [];
  const handled = ingestAgentLine("custom-ingest-agent", {
    text: { add: (s) => textSeen.push(s) },
  }, { msg: "hello world" });
  assert.equal(handled, true);
  assert.deepEqual(textSeen, ["hello world"]);

  class DummyRunner {}
  registerRunnerClass("customRunner", DummyRunner);
  assert.equal(getRunnerClasses().customRunner, DummyRunner);
});

test("outline navigation, groupRowsEdit, and multi-block selection helpers", () => {
  const doc = [
    "- 顶级母块 ^ad-root",
    "\t- DOING 子任务一",
    "\t  续行说明",
    "\t\t- 孙任务",
    "\t- TODO 子任务二 ^ad-c2",
    "- 顶级兄弟",
    "普通段落",
  ];
  assert.equal(itemLineFor(doc, 2), 1, "continuation line resolves to owning list item");
  assert.equal(itemLineFor(doc, 6), -1, "plain top-level paragraph is not in a list");
  assert.equal(parentItem(doc, 3), 1);
  assert.equal(parentItem(doc, 1), 0);
  assert.equal(parentItem(doc, 0), -1);

  const span = contentSpan("- [ ] TODO 标题文字 ^ad-123  ");
  assert.equal("- [ ] TODO 标题文字 ^ad-123  ".slice(span.from, span.to), "TODO 标题文字");

  assert.deepEqual(blockLinesForRange(doc, 1, 4), { start: 1, end: 4 });

  // Group rows wraps selected sibling blocks under a new empty parent at their shallowest indent.
  const grouped = groupRowsEdit(doc, [{ fromLine: 1, toLine: 4 }], "\t");
  assert.equal(grouped.startLine, 1);
  assert.equal(grouped.endLine, 4);
  assert.equal(grouped.cursorOffset, 3);
  assert.equal(grouped.insertText, [
    "\t- ",
    "\t\t- DOING 子任务一",
    "\t\t  续行说明",
    "\t\t\t- 孙任务",
    "\t\t- TODO 子任务二 ^ad-c2",
  ].join("\n"));

  // Contiguous mixed-depth selection keeps shallowest root items; multi-cursor keeps each cursor's item.
  assert.deepEqual(collectSelectedRootLines(doc, [{ fromLine: 1, toLine: 4 }]), [1, 4]);
  assert.deepEqual(collectSelectedRootLines(doc, [{ fromLine: 0, toLine: 3 }]), [0]);
  assert.deepEqual(collectSelectedRootLines(doc, [{ fromLine: 1, toLine: 1 }, { fromLine: 5, toLine: 5 }]), [1, 5]);
});

test("all 22 agents stay synced across constants, journal block IDs, and note-hygiene filters", async () => {
  const { AGENT_ORDER, DEFAULTS, agentBlockPrefix } = await import("../src/constants.js");
  const { makeBlockId, isDeckBlockId, agentFromBlockId } = await import("../src/journal/index.js");
  const { INTERNAL_BLOCK_ID_RE, isInternalTaskBlockId, aiGeneratedLineIndices } = await import("../src/context-core/note-hygiene.js");

  for (const id of AGENT_ORDER) {
    assert.equal(Object.hasOwn(DEFAULTS.agents, id), true, `DEFAULTS.agents missing ${id}`);
    assert.equal(Object.hasOwn(DEFAULTS.autoLogAgents, id), true, `DEFAULTS.autoLogAgents missing ${id}`);
    const bid = makeBlockId(`seed-${id}`, id, "check");
    assert.equal(bid.startsWith(`${agentBlockPrefix(id)}-`), true, `makeBlockId prefix mismatch for ${id}: ${bid}`);
    assert.equal(isDeckBlockId(bid), true, `isDeckBlockId rejected ${id}: ${bid}`);
    assert.equal(agentFromBlockId(bid), id, `agentFromBlockId failed for ${id}: ${bid}`);
    assert.equal(INTERNAL_BLOCK_ID_RE.test(bid), true, `INTERNAL_BLOCK_ID_RE rejected ${id}: ${bid}`);
    assert.equal(isInternalTaskBlockId(bid), true, `isInternalTaskBlockId rejected ${id}: ${bid}`);
  }
  const { AGENTS } = await import("../src/constants.js");
  const realLinkLines = AGENT_ORDER.map((id) => `- 🔗 [${AGENTS[id].short}：demo](${AGENTS[id].deep}://open)`);
  const idx = aiGeneratedLineIndices(realLinkLines);
  assert.equal(idx.size, AGENT_ORDER.length, `AI_LINK_RE must match every agent in AGENT_ORDER`);

  const mdLines = [
    "---",
    "title: demo",
    "---",
    "<!--",
    "hidden html",
    "-->",
    "%%",
    "hidden obsidian",
    "%%",
    "```md",
    "in fence",
    "```",
    "- visible line",
  ];
  const ignored = ignoredMarkdownLines(mdLines, frontmatterEnd(mdLines));
  assert.deepEqual([...ignored].sort((a, b) => a - b), [4, 5, 7, 8, 9, 10, 11]);

  assert.deepEqual(
    [...ignoredMarkdownLines(["<!--", "```", "-->", "- TODO visible"])].sort((a, b) => a - b),
    [1, 2],
    "backticks inside HTML comment never swallow comment closer or following tasks",
  );
  assert.deepEqual(
    [...ignoredMarkdownLines(["%%", "```js", "%%", "- TODO visible"])].sort((a, b) => a - b),
    [1, 2],
    "backticks inside Obsidian comment never swallow comment closer or following tasks",
  );
  assert.deepEqual(
    [...ignoredMarkdownLines(["```md", "<!--", "```", "- TODO visible"])].sort((a, b) => a - b),
    [0, 1, 2],
    "comment opener inside fenced code block stays ignored inside fence",
  );
  assert.deepEqual(
    [...ignoredMarkdownLines(["- 💬 test \\<!-- unclosed", "- DOING visible"])],
    [],
    "escaped \\<!-- from resultText never opens an HTML comment",
  );
  assert.equal(
    frontmatterEnd(["---", "## 正在做", "- DOING x", "---", "## 还要做"]),
    0,
    "top horizontal rule above a Markdown heading is never treated as YAML frontmatter",
  );
  assert.equal(
    frontmatterEnd(["---", "## 正在做", "- DOING 14:09 备注: test", "---", "## 还要做"]),
    0,
    "top divider section containing colons after a heading is not treated as YAML frontmatter",
  );
  assert.equal(
    frontmatterEnd(["---", "date: 2026-12-15", "tags:", "- a", "---", "body"], { requireClosed: true, requireKey: true }),
    5,
    "valid closed YAML frontmatter with unindented list value is still recognized",
  );
  assert.equal(
    frontmatterEnd(["---", "type: 笔记", "broken_line_without_colon", "---", "body"]),
    4,
    "tolerant YAML frontmatter preserves block when an isolated malformed line follows valid keys",
  );
  assert.equal(
    frontmatterEnd(["---", "# Daily note", "date: 2026-12-15", "---", "body"]),
    4,
    "leading YAML comment before valid key still parses as frontmatter",
  );
  assert.equal(
    frontmatterEnd(["---", "# 2026-12-15", "---", "body"]),
    0,
    "standalone H1 heading between horizontal rules is not treated as frontmatter",
  );
  assert.equal(
    frontmatterEnd(["---", "注意: 今天安排", "## 正在做", "- DOING x", "---", "## 还要做"]),
    0,
    "top rule section with prose colon followed by Markdown heading/task is not treated as frontmatter",
  );
});

test("Batch 1 regressions: idle pill fallback, ad-btw hidden range, declarative runner unload, capability-driven todo/usage, and CRLF pin toggle", async () => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const {
    idlePillMetaText,
    Delegator,
    sessionProgressText,
    jobProgress,
    toggleRecordPin,
  } = await loadPluginBundle(`
    export { idlePillMetaText } from "./src/ui/editor/editor.js";
    export { Delegator } from "./src/delegation/delegation.js";
    export { sessionProgressText, jobProgress } from "./src/notes/sessions.js";
    export { toggleRecordPin } from "./src/notes/delegation.js";
  `);
  assert.equal(idlePillMetaText("codex", ""), "Codex");
  assert.equal(idlePillMetaText("antigravity", ""), "Antigravity");
  assert.equal(idlePillMetaText("dsh", ""), "DSH");
  assert.equal(idlePillMetaText("codex", "GPT-6.1 Sol"), "GPT-6.1 Sol");

  const { adBlockIdRanges, redirectHiddenTailTransaction } = await import("../src/journal/ai-records.js");
  const btwLine = "  - 💡 旁问：为什么慢 → 因为没走索引 <!-- ad-btw:sid12345:9a0b1c2d -->";
  const ranges = adBlockIdRanges(btwLine);
  assert.equal(ranges.length, 1, "ad-btw provenance comment must be hidden in editor");
  assert.equal(btwLine.slice(0, ranges[0].from), "  - 💡 旁问：为什么慢 → 因为没走索引");
  const redir = redirectHiddenTailTransaction(btwLine, new Set(), { nextHead: btwLine.length - 3 });
  assert.deepEqual(redir, { head: ranges[0].from });

  const { AntigravityRunner, ClaudeRunner, QoderRunner, T3CodeRunner } = await import("../src/delegation/runners.js");
  const { AcpRunner } = await import("../src/delegation/acp-runner.js");
  const { CodexDesktopRunner } = await import("../src/adapters/codex-desktop.js");
  const fakePlugin = { jobs: {}, settings: { delegate: {} }, vaultPath: "/tmp", saveSettings: async () => {}, refreshUI: () => {} };
  const delegator = new Delegator(fakePlugin);
  assert.equal(new AntigravityRunner(delegator, { agent: "antigravity" }).cancelOnUnload, true);
  assert.equal(new QoderRunner(delegator, { agent: "qoder" }).cancelOnUnload, true);
  assert.equal(new T3CodeRunner(delegator, { agent: "t3code" }).cancelOnUnload, true);
  assert.equal(new AcpRunner(delegator, { agent: "dsh" }).cancelOnUnload, true);
  assert.equal(new CodexDesktopRunner(delegator, { agent: "codex" }).cancelOnUnload, true);
  assert.equal(new ClaudeRunner(delegator, { agent: "claude" }).cancelOnUnload, false);

  const cancelled = [];
  delegator.runners.set("j-agy", { cancelOnUnload: true, cancel: () => cancelled.push("agy") });
  delegator.runners.set("j-claude", { cancelOnUnload: false, cancel: () => cancelled.push("claude") });
  delegator.dispose();
  assert.deepEqual(cancelled, ["agy"]);

  const codexMeta = new Map([["s-codex", { agent: "codex", todo: { done: 2, total: 5, cur: "跑单测" }, turns: 3 }]]);
  const pTodo = { usage: { meta: codexMeta } };
  assert.equal(sessionProgressText(pTodo, { sid: "s-codex", agent: "codex" }, null), "2/5 · 跑单测");
  assert.deepEqual(jobProgress(pTodo, { sessionId: "s-codex", agent: "codex" }, null), { done: 2, total: 5, cur: "跑单测" });
  assert.equal(hasAgentCapability("grokbot", "noLocalTokenUsage"), true);
  assert.equal(hasAgentCapability("muse", "noLocalTokenUsage"), true);
  assert.equal(hasAgentCapability("doubaowork", "noLocalTokenUsage"), true);
  assert.equal(hasAgentCapability("workbuddy", "openJobViaClientSession"), true);

  let savedNote = "- DOING 任务 ^ad-1\r\n  - 💬 第1轮：结论 <!-- ad-turn:sid1:1 -->\r\n";
  const crlfPlugin = {
    app: {
      vault: {
        getAbstractFileByPath: (p) => ({ path: p, extension: "md" }),
        process: async (_f, fn) => { savedNote = fn(savedNote); return savedNote; },
      },
      workspace: { iterateAllLeaves: () => {} },
    },
    viewForPath: () => null,
    sourceViewForPath: () => null,
    notice: () => {},
  };
  const pinned = await toggleRecordPin(crlfPlugin, "daily/2026-12-10.md", 1);
  assert.equal(pinned, true);
  assert.equal(savedNote.includes("\r\n"), true, "toggleRecordPin must preserve CRLF line endings");
  assert.equal(savedNote.split("\r\n")[1].endsWith("<!-- ad-pin -->"), true);
});

test("Batch 2 regressions: L0 outline/platform unified primitives and disambiguated domain helpers", async () => {
  const O = await import("../src/core/outline.js");
  const JText = await import("../src/journal/text.js");
  const SPaths = await import("../src/host/session-paths.js");
  const TitleCore = await import("../src/core/session-title-core.js");
  const P = await import("../src/infra/platform.js");
  const { BUILTIN_AGENT_SET, CUSTOM_AGENT_ID_RE } = await import("../src/constants.js");
  const { PROPOSAL_ONLY_RE } = await import("../src/core/memory-query-core.js");
  const { findVerbatimQuoteMatch } = await import("../src/dream/parser.js");
  const { writeLinuxDispatchClipboard } = await import("../src/delegation/teleagent-dispatch-linux.js");
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const viewCardsBundle = await loadPluginBundle(`
    export { fallbackSessionPromptTitle } from "./src/ui/sidebar/view-cards.js";
    export { fallbackSessionPromptTitle as coreFallback } from "./src/core/session-title-core.js";
  `);

  assert.equal(O.blockIdOf, JText.blockIdOf, "journal-text must reuse L0 outline blockIdOf");
  assert.equal(O.togglePinMarker, JText.togglePinMarker, "journal-text must reuse L0 outline togglePinMarker");
  assert.equal(TitleCore.isPlaceholderClientTitle, SPaths.isPlaceholderClientTitle, "session-paths must reuse L0 session-title-core isPlaceholderClientTitle");
  assert.equal(TitleCore.isNoisePathBase, JText.isNoisePathBase, "journal-text must reuse L0 session-title-core isNoisePathBase");
  assert.equal(viewCardsBundle.fallbackSessionPromptTitle, viewCardsBundle.coreFallback, "view-cards must reuse L0 session-title-core fallbackSessionPromptTitle");
  assert.equal(O.yamlStr('hello "world"\nline2'), '"hello \\"world\\"\\nline2"');
  assert.equal(O.safeDecodeUri("%E6%97%A5%E8%AE%B0"), "日记");
  assert.equal(O.safeDecodeUri("%ZZ-malformed"), "%ZZ-malformed");
  assert.equal(O.RECORD_PROVENANCE_TEST_RE.test("  - 💬 结论 <!-- ad-btw:sid1:abcd1234 -->"), true);
  assert.equal(O.HIDDEN_AD_COMMENT_RE.test("  - 💬 结论 <!-- ad-pin -->"), true);
  assert.equal(
    [..."<!-- agent-deck:section:active:heading -->".matchAll(O.LAYOUT_MARKER_TOKEN_RE)][0]?.[1],
    "<!-- agent-deck:section:active:heading -->",
  );

  assert.equal(P.expandPath("~/notes", "/mock/home"), P.expandHome("~/notes", "/mock/home"));
  assert.equal(P.shellQuote("a'b"), `'a'"'"'b'`);
  assert.equal(P.quoteWinCmdArg('hello "world"'), '"hello \\"world\\""');
  assert.match(P.temporaryFile("/tmp/demo.json"), /^\/tmp\/demo\.json\.[0-9a-f-]+\.tmp$/);

  assert.equal(BUILTIN_AGENT_SET.has("claude"), true);
  assert.equal(CUSTOM_AGENT_ID_RE.test("custom-my-agent"), true);
  assert.equal(PROPOSAL_ONLY_RE.test("该方案尚未实施，仍待实机验证"), true);
  assert.equal(typeof findVerbatimQuoteMatch, "function");
  assert.equal(typeof writeLinuxDispatchClipboard, "function");
});

test("Batch 3 regressions: split modules stay pure/cycle-free and journal-session-state unifies archive & mirror keepIds", async () => {
  const { parseMarkdownToMemories } = await import("../src/memory/import-parser.js");
  const {
    isSessionArchived,
    collectArchivedSids,
    collectMirroredKeepIds,
  } = await import("../src/journal/session-state.js");
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");

  const parsedMemories = parseMarkdownToMemories([
    { name: "架构笔记.md", content: "## 核心偏好\n- 始终保持零循环依赖与单向分层架构。\n" },
  ]);
  assert.equal(parsedMemories.length, 1);
  assert.match(parsedMemories[0].text, /零循环依赖/);

  const usage = {
    archivedClaude: new Set(["s-claude"]),
    archived: new Set(["s-codex"]),
    meta: new Map([["s-meta", { archived: true }], ["s-live", { archived: false }]]),
  };
  assert.equal(isSessionArchived(usage, { autoLogArchiveDone: true }, "s-claude"), true);
  assert.equal(isSessionArchived(usage, { autoLogArchiveDone: false }, "s-claude"), false);
  assert.deepEqual([...collectArchivedSids(usage, { autoLogArchiveDone: true })].sort(), ["s-claude", "s-codex", "s-meta"]);

  const keepIds = collectMirroredKeepIds({
    cfg: {
      autoLogState: {
        "2026-12-09": { s1: { crossDayLinked: true, blockId: "cdx-cross-111111" } },
        "2026-12-10": { s2: { projectMirrored: "Projects/Deck.md", blockId: "cld-proj-222222" } },
      },
    },
    jobs: { j1: { mirrored: true, blockId: "agy-job-333333" } },
    todayText: "- ![[2026-12-08#^dsh-ref-444444]]\n```\n- ![[2026-12-08#^ignored-555555]]\n```",
  });
  assert.deepEqual(
    [...keepIds].sort(),
    ["agy-job-333333", "cdx-cross-111111", "cld-proj-222222", "dsh-ref-444444"],
  );

  const facade = await loadPluginBundle(`
    export { insertTaskHandoffTemplate, toggleRecordPin } from "./src/notes/delegation.js";
    export { insertTaskHandoffTemplate as directHandoff } from "./src/notes/handoff.js";
    export { toggleRecordPin as directPin } from "./src/notes/record-actions.js";
    export { refreshUI } from "./src/plugin/diagnostics.js";
    export { refreshUI as directRefreshUI } from "./src/plugin/ui-lifecycle.js";
  `);
  assert.equal(facade.insertTaskHandoffTemplate, facade.directHandoff);
  assert.equal(facade.toggleRecordPin, facade.directPin);
  assert.equal(facade.refreshUI, facade.directRefreshUI);
});

test("Batch 4 regressions: SQLite discovery, stream roots/walkDepth, and Hook specs route through src/drivers/index.js", async () => {
  const {
    getDriver,
    listSqliteDrivers,
    listStreamRootDrivers,
    listPostScanDrivers,
    listHookDrivers,
  } = await import("../src/drivers/index.js");
  const { desktopDatabases, desktopDatabasesAsync } = await import("../src/tracking/usage-adapters.js");
  const { AgentUsage } = await import("../src/tracking/readers.js");

  assert.deepEqual(
    listSqliteDrivers().map((d) => d.id),
    ["opencode", "qoder", "hermes", "minimax", "qwenwork", "teleagent", "t3code", "cindy", "orca"],
  );
  assert.deepEqual(
    listStreamRootDrivers().map((d) => d.id),
    ["claude", "codex", "workbuddy", "dsh", "antigravity", "qoder", "qwenwork", "cursor", "trae"],
  );
  assert.equal(listPostScanDrivers().map((d) => d.id).includes("codex"), true);
  assert.deepEqual(listHookDrivers().map((d) => d.id), ["cursor", "trae"]);

  const syncDbs = desktopDatabases({});
  const asyncDbs = await desktopDatabasesAsync({});
  const syncAgents = new Set(syncDbs.map(([, agent]) => agent));
  const asyncAgents = new Set(asyncDbs.map(([, agent]) => agent));
  for (const mustHave of ["opencode", "minimax", "t3code"]) {
    assert.equal(syncAgents.has(mustHave), true, `desktopDatabases missing ${mustHave}`);
    assert.equal(asyncAgents.has(mustHave), true, `desktopDatabasesAsync missing ${mustHave}`);
  }

  const usage = new AgentUsage({ agents: {}, fullHistoryDays: 7 });
  const rootAgents = new Set(usage.roots().map(([, agent]) => agent));
  for (const id of listStreamRootDrivers().map((d) => d.id)) {
    assert.equal(rootAgents.has(id), true, `AgentUsage.roots() must include stream driver ${id}`);
  }
  assert.equal(usage.walkDepth("dsh"), getDriver("dsh").stream.walkDepth);
  assert.equal(usage.walkDepth("antigravity"), getDriver("antigravity").stream.walkDepth);
  assert.equal(usage.walkDepth("claude"), getDriver("claude").stream.walkDepth);
});

test("Batch 5 regressions: 6 non-streaming sessionBatch drivers and pure L0 settings-migrations parity", async () => {
  const { getDriver, listSessionBatchDrivers } = await import("../src/drivers/index.js");
  const { runSessionBatchDriver } = await import("../src/tracking/usage-adapters.js");
  const { AgentUsage } = await import("../src/tracking/readers.js");
  const {
    LEGACY_DSH_PRESETS,
    deepMerge: rawDeepMerge,
    createSettingsMigrator,
    runSettingsMigrations,
  } = await import("../src/core/settings-migrations.js");
  const {
    STORE_VERSION,
    DEFAULTS,
    AGENTS,
    MODEL_CATALOG,
    deepMerge: constDeepMerge,
    normalizeLoadedSettings,
    defaultModelFor,
  } = await import("../src/constants.js");

  assert.deepEqual(
    listSessionBatchDrivers().map((d) => d.id),
    ["grokbot", "muse", "kimicode", "doubaowork", "gemini", "chatcut"],
  );
  for (const drv of listSessionBatchDrivers()) {
    assert.equal(typeof drv.sessionBatch.scan, "function", `${drv.id} must define sessionBatch.scan`);
  }

  // Disabled or empty-tracked sessionBatch driver cleanly prunes stale sessions via shared engine
  const usage = new AgentUsage({ agents: { grokbot: true }, grokBotTrackedBotIds: [], fullHistoryDays: 7 });
  usage.files.set("/mock/grok#stale-bot", { agent: "grokbot", sid: "stale-bot", days: new Map([["2026-12-10", {}]]) });
  usage.meta.set("stale-bot", { agent: "grokbot", sid: "stale-bot" });
  const touched = new Set();
  await runSessionBatchDriver(usage, getDriver("grokbot"), { touched });
  assert.equal(usage.files.has("/mock/grok#stale-bot"), false);
  assert.equal(usage.meta.has("stale-bot"), false);
  assert.equal(touched.has("2026-12-10"), true);

  // Pure settings-migrations module matches constants.js facade 1-to-1
  assert.equal(rawDeepMerge, constDeepMerge);
  assert.equal(LEGACY_DSH_PRESETS.has("deepseek-v4-pro"), true);
  const legacyRaw = {
    version: 1,
    resultMax: 240,
    journalFolder: "日记",
    journalAutoCreate: false,
    aiPrimary: "codex",
    models: {
      enabled: ["claude-sonnet-4-6"],
      defaultByAgent: { dsh: "deepseek-v4-pro", codex: "gpt-5.3-codex" },
    },
  };
  const migrator = createSettingsMigrator({
    storeVersion: STORE_VERSION,
    defaults: DEFAULTS,
    agents: AGENTS,
    modelCatalog: MODEL_CATALOG,
  });
  const fromFacade = normalizeLoadedSettings(legacyRaw);
  const fromEngine = migrator.normalizeLoadedSettings(legacyRaw);
  const fromDirect = runSettingsMigrations(legacyRaw, {
    storeVersion: STORE_VERSION,
    defaults: DEFAULTS,
    agents: AGENTS,
    modelCatalog: MODEL_CATALOG,
  });
  assert.deepEqual(fromFacade, fromEngine);
  assert.deepEqual(fromFacade, fromDirect);
  assert.equal(fromFacade.needsSave, true);
  assert.equal(fromFacade.settings.version, STORE_VERSION);
  assert.equal(fromFacade.settings.resultMax, DEFAULTS.resultMax);
  assert.equal(fromFacade.settings.journalFolder, "");
  assert.equal(fromFacade.settings.journalPolicy.mode, "manual");
  assert.deepEqual(fromFacade.settings.primaryAgents, ["codex"]);
  assert.equal(fromFacade.settings.delegate.dsh.model, "dsh-default");
  assert.equal(defaultModelFor(fromFacade.settings, "codex"), "gpt-5.3-codex");
  assert.equal(fromFacade.settings.autoLog, true);
  assert.equal(fromFacade.settings.pollSeconds, 30);
});
