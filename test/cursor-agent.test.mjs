// Consolidated test suite: cursor-agent.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from cursor-sessions.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { execFileSync } = await import('node:child_process');
const { test } = await import('node:test');



const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cursor-test-"));
const origHome = process.env.HOME;
process.env.HOME = tmpRoot;
// Windows 的 os.homedir() 读 USERPROFILE（不认 HOME），Cursor 状态库默认又落在 APPDATA；
// 不一起改，夹具会被写进真实用户的 Cursor 库。
const origUserProfile = process.env.USERPROFILE;
const origAppData = process.env.APPDATA;
if (process.platform === "win32") {
  process.env.USERPROFILE = tmpRoot;
  delete process.env.APPDATA;
}

const CS = await import("../src/adapters/cursor-sessions.js");
const { resolveSqliteBinary } = await import("../src/infra/sqlite.js");
const { AgentUsage, USAGE_CACHE_VERSION } = await import("../src/tracking/readers.js");
const { JournalSync } = await import("../src/journal/sync.js");
const { conversationMessages, conversationMarkdown, readConversation, archiveConversation } = await import("../src/delegation/conversation.js");
const J = await import("../src/journal/index.js");
const { AGENTS, DEFAULTS } = await import("../src/constants.js");

function runSql(dbFile, sql) {
  fs.mkdirSync(path.dirname(dbFile), { recursive: true });
  execFileSync(resolveSqliteBinary(), [dbFile, sql], { stdio: "pipe" });
}

function runHook(scriptPath, event, payload, homeDir) {
  const out = execFileSync(process.execPath, [scriptPath, event], {
    input: JSON.stringify(payload),
    // Windows 上 os.homedir() 读 USERPROFILE，只改 HOME 不足以把夹具关进 homeDir。
    env: { ...process.env, HOME: homeDir, ...(process.platform === "win32" ? { USERPROFILE: homeDir } : {}) },
    encoding: "utf8",
  });
  return JSON.parse(out.trim());
}

test("cursor constants, cache version and defaults are wired", () => {
  assert.ok(!AGENTS.cursor.trackingOnly);
  assert.equal(AGENTS.cursor.desktopOnly, false);
  assert.equal(DEFAULTS.agents.cursor, true);
  assert.equal(DEFAULTS.autoLogAgents.cursor, true);
  assert.equal(DEFAULTS.delegate.cursor.model, "cursor-default");
  assert.ok(USAGE_CACHE_VERSION >= 7);
});

test("cursorHooksStatus, installCursorHooks and uninstallCursorHooks merge and clean safely", () => {
  const homeDir = path.join(tmpRoot, "hooks-home");
  const hooksJson = CS.cursorHooksJsonPath(homeDir);
  fs.mkdirSync(path.dirname(hooksJson), { recursive: true });
  fs.writeFileSync(
    hooksJson,
    JSON.stringify({ version: 1, hooks: { stop: [{ command: "/usr/local/bin/user-custom-hook" }] } }, null, 2),
  );

  let status = CS.cursorHooksStatus({ homeDir });
  assert.equal(status.installed, false);
  assert.equal(status.outdated, false);

  const installed = CS.installCursorHooks({ homeDir, nodePath: process.execPath });
  assert.ok(fs.existsSync(installed.scriptPath));
  assert.ok(fs.existsSync(installed.eventsDir));

  status = CS.cursorHooksStatus({ homeDir });
  assert.equal(status.installed, true);
  assert.equal(status.outdated, false);
  assert.equal(status.matchedEvents, CS.CURSOR_HOOK_EVENTS.length);

  // User hook in stop must still be present alongside Agent Deck entry.
  const parsed = JSON.parse(fs.readFileSync(hooksJson, "utf8"));
  assert.equal(parsed.hooks.stop.length, 2);
  assert.equal(parsed.hooks.stop[0].command, "/usr/local/bin/user-custom-hook");

  // Re-installing updates in place without duplicating Agent Deck entries.
  CS.installCursorHooks({ homeDir, nodePath: process.execPath });
  const reparsed = JSON.parse(fs.readFileSync(hooksJson, "utf8"));
  assert.equal(reparsed.hooks.stop.length, 2);

  // Outdated script banner triggers outdated flag.
  fs.writeFileSync(installed.scriptPath, `// ${CS.CURSOR_HOOK_MARKER} v0\n`);
  status = CS.cursorHooksStatus({ homeDir });
  assert.equal(status.outdated, true);

  CS.uninstallCursorHooks({ homeDir });
  status = CS.cursorHooksStatus({ homeDir });
  assert.equal(status.installed, false);
  assert.equal(status.matchedEvents, 0);
  const afterUninstall = JSON.parse(fs.readFileSync(hooksJson, "utf8"));
  assert.deepEqual(afterUninstall.hooks.stop, [{ command: "/usr/local/bin/user-custom-hook" }]);
});

test("cursor-hook.mjs returns valid responses without followup loops and caps huge tool output", () => {
  const homeDir = path.join(tmpRoot, "exec-home");
  const { scriptPath } = CS.installCursorHooks({ homeDir, nodePath: process.execPath });
  const sid = "11111111-2222-3333-4444-555555555555";
  const gen = "gen-1";

  const r1 = runHook(
    scriptPath,
    "sessionStart",
    {
      hook_event_name: "sessionStart",
      conversation_id: sid,
      cursor_version: "3.30.14",
      workspace_roots: ["/tmp/proj"],
    },
    homeDir,
  );
  assert.deepEqual(r1, { continue: true });

  const r2 = runHook(
    scriptPath,
    "beforeSubmitPrompt",
    {
      hook_event_name: "beforeSubmitPrompt",
      conversation_id: sid,
      generation_id: gen,
      cursor_version: "3.30.14",
      prompt: "<user_query>Fix Cursor tracking</user_query>",
    },
    homeDir,
  );
  assert.deepEqual(r2, { continue: true });

  const hugeOut = "x".repeat(70000);
  const r3 = runHook(
    scriptPath,
    "postToolUse",
    {
      hook_event_name: "postToolUse",
      conversation_id: sid,
      generation_id: gen,
      cursor_version: "3.30.14",
      tool_name: "read_file",
      tool_use_id: "call-huge",
      tool_input: { path: "big.log" },
      tool_output: hugeOut,
      duration_ms: 42,
    },
    homeDir,
  );
  assert.deepEqual(r3, {});

  const r4 = runHook(
    scriptPath,
    "stop",
    {
      hook_event_name: "stop",
      conversation_id: sid,
      generation_id: gen,
      cursor_version: "3.30.14",
      status: "completed",
      loop_count: 0,
    },
    homeDir,
  );
  assert.deepEqual(r4, {});
  assert.equal("followup_message" in r4, false);

  const evFile = path.join(CS.cursorEventsDir(homeDir), `${sid}.jsonl`);
  const lines = fs.readFileSync(evFile, "utf8").trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(lines.length, 4);
  const toolEv = lines.find((l) => l.callId === "call-huge");
  assert.equal(toolEv.outputTruncated, true);
  assert.equal(toolEv.outputLength, 70000);
  assert.ok(toolEv.output.length < 70000);
  assert.equal(toolEv.durationMs, 42);
});

test("Cursor < 3.30.14 events and unhooked legacy DB sessions are excluded from tracking", async () => {
  const sidLegacy = "aaaaaaaa-0000-0000-0000-000000000001";
  const sidOldVer = "bbbbbbbb-0000-0000-0000-000000000002";

  // Seed Cursor DB with a legacy session that has NO hook events.
  const trackDb = CS.cursorTrackingDbPath(tmpRoot);
  runSql(
    trackDb,
    `CREATE TABLE IF NOT EXISTS conversation_summaries (conversationId TEXT PRIMARY KEY, title TEXT, model TEXT);
     INSERT OR REPLACE INTO conversation_summaries VALUES ('${sidLegacy}', 'Legacy Unhooked Title', 'claude-4.5');`,
  );

  // Write an old-version hook event (< 3.30.14).
  const evDir = CS.cursorEventsDir(tmpRoot);
  fs.mkdirSync(evDir, { recursive: true });
  fs.writeFileSync(
    path.join(evDir, `${sidOldVer}.jsonl`),
    JSON.stringify({
      event: "beforeSubmitPrompt",
      sid: sidOldVer,
      gen: "g0",
      at: Date.now(),
      version: "3.29.0",
      prompt: "old cursor version",
    }) + "\n",
  );

  const usage = new AgentUsage({ cfg: { dayCutoff: 4 }, settings: { agents: { cursor: true } } });
  await usage.scan({ since: 0 });
  assert.equal(usage.meta.has(sidLegacy), false, "legacy DB session without hook events must not be discovered");
  assert.equal(usage.meta.has(sidOldVer), false, "Cursor < 3.30.14 events must be ignored");
  assert.equal(buildMessagesLen(path.join(evDir, `${sidOldVer}.jsonl`)), 0);
});

function buildMessagesLen(file) {
  return conversationMessages("cursor", fs.readFileSync(file, "utf8")).length;
}

test("AgentUsage incrementally tracks Cursor lifecycle, WAL metadata, subagents, cache and missing tokens", async () => {
  const sid = "22222222-3333-4444-5555-666666666666";
  const sidArchived = "33333333-3333-4444-5555-666666666666";
  const evDir = CS.cursorEventsDir(tmpRoot);
  const evFile = path.join(evDir, `${sid}.jsonl`);
  const evArch = path.join(evDir, `${sidArchived}.jsonl`);
  fs.mkdirSync(evDir, { recursive: true });

  const now = Date.now() - 2000;
  const rows1 = [
    { event: "sessionStart", sid, at: now, version: "3.30.14", roots: ["/tmp/my-app"] },
    { event: "beforeSubmitPrompt", sid, gen: "g1", at: now + 50, version: "3.30.14", prompt: "<user_query>Add Cursor support</user_query>" },
    { event: "preToolUse", sid, gen: "g1", callId: "c1", at: now + 100, version: "3.30.14", tool: "Shell", input: { command: "npm test" } },
    { event: "postToolUseFailure", sid, gen: "g1", callId: "c1", at: now + 150, version: "3.30.14", tool: "Shell", error: "exit 1", failureType: "error", durationMs: 50 },
    { event: "subagentStart", sid, subId: "sub-1", task: "Inspect DB", subType: "explore", at: now + 160, version: "3.30.14" },
  ];
  fs.writeFileSync(evFile, rows1.map((r) => JSON.stringify(r)).join("\n") + "\n");

  const stateDb = CS.cursorStateDbPath(tmpRoot, process.platform, process.env);
  runSql(
    stateDb,
    `PRAGMA journal_mode=WAL;
     CREATE TABLE IF NOT EXISTS cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
     INSERT OR REPLACE INTO cursorDiskKV VALUES ('composerData:${sid}', '${JSON.stringify({
       name: "Cursor Meta Title",
       isArchived: false,
       workspaceIdentifier: { uri: { fsPath: "/tmp/my-app" } },
       modelConfig: { modelName: "composer-1.5" },
     }).replaceAll("'", "''")}');
     INSERT OR REPLACE INTO cursorDiskKV VALUES ('composerData:${sidArchived}', '${JSON.stringify({
       name: "Done Composer",
       isArchived: true,
       workspaceIdentifier: { uri: { fsPath: "/tmp/my-app" } },
     }).replaceAll("'", "''")}');`,
  );

  // Verify live running state + tool failure doesn't falsely error the turn.
  const usage = new AgentUsage({ cfg: { dayCutoff: 4 }, settings: { agents: { cursor: true }, hideArchived: true } });
  await usage.scan({ since: 0 });

  let meta = usage.meta.get(sid);
  assert.ok(meta);
  assert.equal(meta.agent, "cursor");
  assert.equal(meta.state, "run", "postToolUseFailure in middle of turn must remain run");
  assert.equal(meta.title, "Cursor Meta Title");
  assert.equal(meta.cwd, "/tmp/my-app");
  assert.equal(meta.model, "composer-1.5");
  assert.equal(meta.out, 0, "missing tokens must stay 0");
  assert.equal(meta.fresh, 0, "missing tokens must stay 0");
  assert.equal(usage.subs.get(sid)?.get("sub-1")?.state, "run");

  // Append duplicate preToolUse, recovery response with real tokens, subagentStop, and completed stop.
  const rows2 = [
    { event: "preToolUse", sid, gen: "g1", callId: "c1", at: now + 100, version: "3.30.14", tool: "Shell", input: { command: "npm test" } },
    { event: "subagentStop", sid, subId: "sub-1", status: "completed", summary: "Found tables", at: now + 220, version: "3.30.14" },
    {
      event: "afterAgentResponse", sid, gen: "g1", at: now + 300, version: "3.30.14",
      text: "Recovered and passed tests.", inTok: 100, outTok: 40, cacheRead: 25, cacheWrite: 10,
    },
    { event: "stop", sid, gen: "g1", at: now + 350, version: "3.30.14", status: "completed", loopCount: 0 },
  ];
  fs.appendFileSync(evFile, rows2.map((r) => JSON.stringify(r)).join("\n") + "\n");

  // Also add archived session with hook events so WAL isArchived filtering is verified.
  fs.writeFileSync(
    evArch,
    [
      { event: "beforeSubmitPrompt", sid: sidArchived, gen: "g9", at: now + 10, version: "3.30.14", prompt: "Archived task" },
      { event: "stop", sid: sidArchived, gen: "g9", at: now + 40, version: "3.30.14", status: "completed" },
    ]
      .map((r) => JSON.stringify(r))
      .join("\n") + "\n",
  );

  await usage.scan({ since: 0 });
  meta = usage.meta.get(sid);
  assert.equal(meta.state, "wait");
  assert.equal(meta.out, 40);
  assert.equal(meta.fresh, 110);
  assert.equal(meta.cached, 25);
  assert.equal(meta.turns, 1);
  assert.equal(usage.subs.get(sid)?.get("sub-1")?.state, "done");
  assert.equal(usage.hidden(sidArchived), true, "archived Cursor session is hidden when hideArchived != false");

  // Cache save + reload preserves dedup state and totals without double counting on repeat scan.
  const cachePath = path.join(tmpRoot, "usage-cache.json.gz");
  await usage.saveCache(cachePath);
  const usage2 = new AgentUsage({ cfg: { dayCutoff: 4 }, settings: { agents: { cursor: true }, hideArchived: true } });
  const loaded = await usage2.loadCache(cachePath);
  assert.equal(loaded, true);
  await usage2.scan({ since: 0 });
  const meta2 = usage2.meta.get(sid);
  assert.equal(meta2.out, 40);
  assert.equal(meta2.fresh, 110);
  assert.equal(meta2.turns, 1);
});

test("Conversation tool timeline pairs tools, marks missing results, folds long outputs, aligns resumed turns and protects edits", async () => {
  const sid = "44444444-5555-6666-7777-888888888888";
  const trFile = path.join(tmpRoot, "transcripts", `${sid}.jsonl`);
  fs.mkdirSync(path.dirname(trFile), { recursive: true });
  // Resumed session: turn 1 happened BEFORE Hooks, turn 2 happened AFTER Hooks and missed afterAgentResponse.
  fs.writeFileSync(
    trFile,
    [
      { role: "user", message: { content: [{ type: "text", text: "<user_query>Legacy turn 1</user_query>" }] } },
      { role: "assistant", message: { content: [{ type: "text", text: "Legacy reply 1" }] } },
      { role: "user", message: { content: [{ type: "text", text: "<user_query>Post-hook turn 2</user_query>" }] } },
      { role: "assistant", message: { content: [{ type: "text", text: "Supplemented reply 2" }] } },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n") + "\n",
  );

  const longOutput = Array.from({ length: 12 }, (_, i) => `line ${i + 1}: output payload`).join("\n");
  const evFile = path.join(CS.cursorEventsDir(tmpRoot), `${sid}.jsonl`);
  const t0 = Date.now() - 1000;
  fs.writeFileSync(
    evFile,
    [
      { event: "beforeSubmitPrompt", sid, gen: "g2", at: t0, version: "3.30.14", prompt: "Post-hook turn 2", transcript: trFile },
      // Deliberately out-of-order postToolUse before preToolUse for c_oo
      { event: "postToolUse", sid, gen: "g2", callId: "c_oo", at: t0 + 80, version: "3.30.14", tool: "read_file", output: longOutput, outputLength: longOutput.length, durationMs: 60 },
      { event: "preToolUse", sid, gen: "g2", callId: "c_oo", at: t0 + 20, version: "3.30.14", tool: "read_file", input: { path: "src/main.js" } },
      // Missing result tool
      { event: "preToolUse", sid, gen: "g2", callId: "c_miss", at: t0 + 90, version: "3.30.14", tool: "grep", input: { pattern: "cursor" } },
      { event: "stop", sid, gen: "g2", at: t0 + 120, version: "3.30.14", status: "completed" },
    ]
      .map((x) => JSON.stringify(x))
      .join("\n") + "\n",
  );

  const mockPlugin = {
    jobs: {},
    usage: { files: new Map([[evFile, { path: evFile, agent: "cursor", sid, sub: "", cursor: { transcript: trFile } }]]) },
    app: { vault: new MockVault() },
    readNote: null,
    writeNote: null,
  };

  const msgs = await readConversation(mockPlugin, { agent: "cursor", sid });
  assert.equal(msgs.length, 2, "must not backfill pre-Hook turn 1");
  assert.equal(msgs[0].role, "user");
  assert.equal(msgs[0].text, "Post-hook turn 2");
  assert.equal(msgs[1].role, "assistant");
  assert.equal(msgs[1].text, "Supplemented reply 2");
  assert.equal(msgs[1].tools.length, 2);
  assert.equal(msgs[1].tools[0].status, "success");
  assert.equal(msgs[1].tools[1].missingResult, true);

  const md = conversationMarkdown({ agent: "cursor", sid, title: "Cursor Demo" }, msgs);
  assert.ok(md.includes("### 工具时间线"));
  assert.ok(md.includes("<details>\n<summary>展开完整工具结果"));
  assert.ok(md.includes("_未采集到工具结果_"));

  const file = await archiveConversation(mockPlugin, { agent: "cursor", sid, title: "Cursor Demo" });
  const stored = mockPlugin.app.vault.files.get(file.path);
  assert.ok(stored.includes("### 工具时间线"));

  // Editing archived body manually prevents silent overwrite.
  mockPlugin.app.vault.files.set(file.path, stored + "\nHandwritten note");
  //Wait: check edit outside comment vs inside comment:
  mockPlugin.app.vault.files.set(file.path, stored.replace("Supplemented reply 2", "User edited reply"));
  await assert.rejects(() => archiveConversation(mockPlugin, { agent: "cursor", sid, title: "Cursor Demo" }), /手工修改/);
});

test("Journal links and cleanup support Cursor sessions", () => {
  const sid = "55555555-6666-7777-8888-999999999999";
  const line = J.linkLine("  ", "cursor", "修复状态刷新", sid).trimEnd();
  assert.ok(line.includes("agent=cursor"));
  const parsed = J.parseLink(line);
  assert.equal(parsed.agent, "cursor");
  assert.equal(parsed.sid, sid);
  assert.ok(J.isDeckBlockId(`ad-cursor-${sid.slice(0, 8)}`));
});

test("isCursorRunning detects Cursor main executable across platforms without false positives", async () => {
  const fakeExec = (out, err = null) => (_cmd, _args, _opts, cb) => cb(err, out);
  assert.equal(
    await CS.isCursorRunning({
      platform: "darwin",
      exec: fakeExec("/System/Library/PrivateFrameworks/TextInputUIMacHelper.framework/Versions/A/XPCServices/CursorUIViewService.xpc/Contents/MacOS/CursorUIViewService\n/Applications/Cursor.app/Contents/Frameworks/Electron Framework.framework/Helpers/chrome_crashpad_handler\n"),
    }),
    false,
  );
  assert.equal(
    await CS.isCursorRunning({
      platform: "darwin",
      exec: fakeExec("/Applications/Cursor.app/Contents/MacOS/Cursor\n"),
    }),
    true,
  );
  assert.equal(
    await CS.isCursorRunning({
      platform: "darwin",
      exec: fakeExec("/Applications/Grok Build.app/Contents/MacOS/Cursor\n"),
    }),
    true,
  );
  assert.equal(
    await CS.isCursorRunning({
      platform: "darwin",
      exec: fakeExec("/Applications/Grok Build.app/Contents/MacOS/Grok Build\n"),
    }),
    true,
  );
  assert.equal(
    await CS.isCursorRunning({
      platform: "darwin",
      exec: fakeExec("/Applications/Grok Build.app/Contents/Frameworks/Grok Build Helper.app/Contents/MacOS/Grok Build Helper\n"),
    }),
    false,
  );
  assert.equal(await CS.isCursorRunning({ platform: "win32", exec: fakeExec('"Cursor.exe","1234","Console","1","120,000 K"\r\n') }), true);
  assert.equal(await CS.isCursorRunning({ platform: "win32", exec: fakeExec('"Grok Build.exe","1234","Console","1","120,000 K"\r\n') }), true);
  assert.equal(await CS.isCursorRunning({ platform: "win32", exec: fakeExec('"grokbuild.exe","1234","Console","1","120,000 K"\r\n') }), true);
  assert.equal(await CS.isCursorRunning({ platform: "win32", exec: fakeExec('"grok-build.exe","1234","Console","1","120,000 K"\r\n') }), true);
  assert.equal(await CS.isCursorRunning({ platform: "win32", exec: fakeExec('"Other.exe","1234","Console","1","120,000 K"\r\n') }), false);
  assert.equal(await CS.isCursorRunning({ platform: "win32", exec: fakeExec("INFO: No tasks are running which match the specified criteria.\r\n") }), false);
  assert.equal(await CS.isCursorRunning({ platform: "linux", exec: fakeExec("/usr/share/cursor/cursor\n") }), true);
  assert.equal(await CS.isCursorRunning({ platform: "linux", exec: fakeExec("/usr/bin/grokbuild\n") }), true);
  assert.equal(await CS.isCursorRunning({ platform: "linux", exec: fakeExec("/opt/grok-build/grok-build\n") }), true);
  assert.equal(await CS.isCursorRunning({ platform: "linux", exec: fakeExec("/tmp/grokbuild.appimage\n") }), true);
  assert.equal(await CS.isCursorRunning({ platform: "darwin", exec: fakeExec("", new Error("ps failed")) }), false);
});

const { maybePromptCursorHooks } = await import("../src/tracking/agent-watchers.js");

test("maybePromptCursorHooks asks once when Cursor opens and installs hooks on click", async () => {
  function makeEl(tag, opts = {}) {
    const el = {
      tagName: tag.toUpperCase(),
      cls: opts.cls || "",
      text: opts.text || "",
      children: [],
      createDiv(o) { const d = makeEl("div", o); el.children.push(d); return d; },
      createEl(t, o) { const c = makeEl(t, o); el.children.push(c); return c; },
    };
    return el;
  }

  const notices = [];
  class FakeNotice {
    constructor(content, duration) { this.content = content; this.duration = duration; this.hidden = false; notices.push(this); }
    hide() { this.hidden = true; }
  }

  let running = false;
  let installedCalls = 0;
  let savedCalls = 0;
  const promptEnv = { NoticeClass: FakeNotice, doc: { createDocumentFragment: () => makeEl("fragment") } };
  const plugin = {
    _unloaded: false,
    settings: { ...DEFAULTS, cursorHooksPrompted: false },
    agentEnabled: (id) => id === "cursor",
    cursorHooksStatus: () => ({ installed: installedCalls > 0, outdated: false }),
    isCursorRunning: async () => running,
    saveSettings: async () => { savedCalls++; },
    installCursorHooks: () => { installedCalls++; },
    notice: () => {},
    maybePromptCursorHooks() { return maybePromptCursorHooks(this, promptEnv); },
  };

  // Closed: does not prompt or mark prompted
  assert.equal(await plugin.maybePromptCursorHooks(), false);
  assert.equal(notices.length, 0);
  assert.equal(plugin.settings.cursorHooksPrompted, false);

  // Opens: prompts once and persists cursorHooksPrompted
  running = true;
  assert.equal(await plugin.maybePromptCursorHooks(), true);
  assert.equal(notices.length, 1);
  assert.equal(notices[0].duration, 0);
  assert.equal(plugin.settings.cursorHooksPrompted, true);
  assert.equal(savedCalls, 1);
  const msgText = notices[0].content.children[0].text;
  assert.ok(msgText.includes("Grok Build") && msgText.includes("自动追踪对话"));

  // Subsequent scan while open does not nag again
  assert.equal(await plugin.maybePromptCursorHooks(), false);
  assert.equal(notices.length, 1);

  // Clicking install button installs hooks and hides notice
  const buttons = notices[0].content.children[1].children;
  buttons[0].onclick();
  assert.equal(installedCalls, 1);
  assert.equal(notices[0].hidden, true);
});

class MockVault {
  constructor() {
    this.files = new Map();
    this.folders = new Set();
  }
  getAbstractFileByPath(p) {
    if (this.files.has(p)) return { path: p };
    if (this.folders.has(p)) return { path: p, children: [] };
    return null;
  }
  async createFolder(p) { this.folders.add(p); }
  async create(p, content) { this.files.set(p, content); return { path: p }; }
  async read(f) { return this.files.get(f.path) || ""; }
  async modify(f, content) { this.files.set(f.path, content); }
  async process(f, fn) {
    const next = fn(this.files.get(f.path) || "");
    this.files.set(f.path, next);
    return next;
  }
}

test("Cursor sessionEnd/sessionStart and Codex trailing turns preserve exact last conversation end time", async () => {
  const sidCursor = "66666666-7777-8888-9999-000000000001";
  const evFile = path.join(CS.cursorEventsDir(tmpRoot), `${sidCursor}.jsonl`);
  const turnStart = Date.now() - 3 * 3600 * 1000;
  const turnEnd = turnStart + 15 * 60 * 1000;
  const archiveClick = Date.now() - 1000;
  fs.mkdirSync(path.dirname(evFile), { recursive: true });
  fs.writeFileSync(evFile, [
    { event: "sessionStart", sid: sidCursor, at: turnStart, version: "3.30.14", cwd: "/tmp/proj" },
    { event: "beforeSubmitPrompt", sid: sidCursor, gen: "g1", at: turnStart, version: "3.30.14", prompt: "Fix bug" },
    { event: "stop", sid: sidCursor, gen: "g1", at: turnEnd, status: "completed", version: "3.30.14" },
    { event: "sessionStart", sid: sidCursor, at: archiveClick - 200, version: "3.30.14" },
    { event: "preCompact", sid: sidCursor, at: archiveClick - 100, version: "3.30.14" },
    { event: "sessionEnd", sid: sidCursor, at: archiveClick, version: "3.30.14" },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");

  const codexSid = "77777777-8888-9999-0000-000000000002";
  const codexDir = path.join(tmpRoot, ".codex", "sessions", "2026", "11", "16");
  fs.mkdirSync(codexDir, { recursive: true });
  const codexFile = path.join(codexDir, `rollout-${codexSid}.jsonl`);
  const t1 = new Date(turnStart).toISOString();
  const t2 = new Date(turnEnd).toISOString();
  fs.writeFileSync(codexFile, [
    { type: "session_meta", payload: { id: codexSid, cwd: "/tmp/proj", originator: "codex" } },
    { timestamp: t1, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "Check logs" }] } },
    { timestamp: t1, type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 0, output_tokens: 20 } } } },
    { timestamp: t2, type: "response_item", payload: { type: "message", role: "assistant", content: [{ type: "output_text", text: "Done." }] } },
    { timestamp: t2, type: "event_msg", payload: { type: "task_complete" } },
  ].map((r) => JSON.stringify(r)).join("\n") + "\n");

  const usage = new AgentUsage({ cfg: { dayCutoff: 4 }, settings: { agents: { cursor: true, codex: true }, primaryAgents: ["cursor", "codex"] } });
  await usage.scan({ since: 0 });
  const cm = usage.meta.get(sidCursor);
  assert.equal(cm.lastAt, turnEnd, "Cursor sessionStart/preCompact/sessionEnd must not overwrite last conversation end time");
  assert.equal(usage.meta.get(codexSid)?.lastAt, turnEnd, "Codex task_complete without trailing token_count updates lastAt");
});

test("JournalSync.kidState maps failed/error subagents to FAILED and done subagents to DONE", () => {
  const sync = new JournalSync({ settings: {}, usage: {} });
  const now = Date.now();
  assert.deepEqual(sync.kidState({ state: "done", at: now, start: now }, true), { st: "done", kw: "DONE" });
  assert.deepEqual(sync.kidState({ state: "error", end: "boom", at: now, start: now }, true), { st: "fail", kw: "FAILED" });
  assert.deepEqual(sync.kidState({ state: "fail", end: "failed", at: now, start: now }, true), { st: "fail", kw: "FAILED" });
  assert.deepEqual(sync.kidState({ state: "fail", end: "cancelled", at: now, start: now }, true), { st: "fail", kw: "CANCELLED" });
});

test("Cursor readCursorDbMeta/readCursorMeta clears archived when isArchived key is omitted and falls back to workspaceStorage", async () => {
  const homeDir = path.join(tmpRoot, "cursor-arch-home");
  const prevHome = process.env.HOME;
  const prevUp = process.env.USERPROFILE;
  const prevAppData = process.env.APPDATA;
  const prevXdg = process.env.XDG_CONFIG_HOME;
  try {
    process.env.HOME = homeDir;
    if (process.platform === "win32") {
      process.env.USERPROFILE = homeDir;
      process.env.APPDATA = path.join(homeDir, "AppData", "Roaming");
    }
    if (process.platform === "linux") process.env.XDG_CONFIG_HOME = path.join(homeDir, ".config");

    const sidGlobal = "aaaa1111-2222-4333-8444-555555555501";
    const sidWs = "bbbb1111-2222-4333-8444-555555555502";
    const stateDb = CS.cursorStateDbPath(homeDir);
    const wsDb = path.join(path.dirname(path.dirname(stateDb)), "workspaceStorage", "ws-1", "state.vscdb");
    const evDir = CS.cursorEventsDir(homeDir);
    fs.mkdirSync(evDir, { recursive: true });
    const now = Date.now();
    for (const [sid, prompt] of [[sidGlobal, "Global prompt"], [sidWs, "Workspace prompt"]]) {
      fs.writeFileSync(path.join(evDir, `${sid}.jsonl`), [
        { event: "sessionStart", sid, at: now - 5000, version: "3.30.14", cwd: "/tmp/proj" },
        { event: "beforeSubmitPrompt", sid, gen: "g1", at: now - 4000, version: "3.30.14", prompt },
        { event: "stop", sid, gen: "g1", at: now - 1000, status: "completed", version: "3.30.14" },
      ].map((x) => JSON.stringify(x)).join("\n") + "\n");
    }

    runSql(stateDb, `
      CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO cursorDiskKV VALUES ('composerData:${sidGlobal}', '${JSON.stringify({ name: "Global Archived", isArchived: true }).replace(/'/g, "''")}');
    `);
    runSql(wsDb, `
      CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO ItemTable VALUES ('composer.composerData', '${JSON.stringify({ allComposers: [{ composerId: sidWs, name: "Workspace Title", isArchived: true }] }).replace(/'/g, "''")}');
    `);

    const usage = new AgentUsage({ cfg: { dayCutoff: 0 }, settings: { agents: { cursor: true }, primaryAgents: ["cursor"] } });
    await usage.scan({ force: true });
    assert.equal(usage.isArchived(sidGlobal), true);
    assert.equal(usage.meta.get(sidGlobal)?.archived, true);
    assert.equal(usage.titles.get(sidGlobal), "Global Archived");
    assert.equal(usage.isArchived(sidWs), true);
    assert.equal(usage.meta.get(sidWs)?.archived, true);
    assert.equal(usage.titles.get(sidWs), "Workspace Title");

    // Unarchive by OMITTING isArchived key in globalStorage and setting false in workspaceStorage
    usage.dirty = false;
    runSql(stateDb, `UPDATE cursorDiskKV SET value = '${JSON.stringify({ name: "Global Unarchived" }).replace(/'/g, "''")}' WHERE key = 'composerData:${sidGlobal}';`);
    runSql(wsDb, `UPDATE ItemTable SET value = '${JSON.stringify({ allComposers: [{ composerId: sidWs, name: "Workspace Title", isArchived: false }] }).replace(/'/g, "''")}' WHERE key = 'composer.composerData';`);
    await usage.readCursorMeta();
    assert.equal(usage.isArchived(sidGlobal), false, "omitted isArchived key in globalStorage must clear archived state");
    assert.equal(usage.meta.get(sidGlobal)?.archived, false);
    assert.equal(usage.titles.get(sidGlobal), "Global Unarchived");
    assert.equal(usage.isArchived(sidWs), false);
    assert.equal(usage.meta.get(sidWs)?.archived, false);
    assert.equal(usage.dirty, true);
  } finally {
    process.env.HOME = prevHome;
    if (prevUp === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUp;
    if (prevAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = prevAppData;
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevXdg;
  }
});

test("Grok Build hook payload (3.33.34 and grok_build_version 1.x), composerHeaders table, and Grok Build DB precedence", async () => {
  const homeDir = path.join(tmpRoot, "grok-build-home");
  const prevHome = process.env.HOME;
  const prevUp = process.env.USERPROFILE;
  const prevAppData = process.env.APPDATA;
  const prevXdg = process.env.XDG_CONFIG_HOME;
  try {
    process.env.HOME = homeDir;
    if (process.platform === "win32") {
      process.env.USERPROFILE = homeDir;
      process.env.APPDATA = path.join(homeDir, "AppData", "Roaming");
    }
    if (process.platform === "linux") process.env.XDG_CONFIG_HOME = path.join(homeDir, ".config");

    const { scriptPath } = CS.installCursorHooks({ homeDir, nodePath: process.execPath });
    const sid33 = "cccc1111-2222-4333-8444-555555555501";
    const sidGrok = "dddd1111-2222-4333-8444-555555555502";
    const sidOld = "eeee1111-2222-4333-8444-555555555503";

    runHook(scriptPath, "beforeSubmitPrompt", {
      hook_event_name: "beforeSubmitPrompt",
      conversation_id: sid33,
      generation_id: "g33",
      cursor_version: "3.33.34",
      prompt: "Run Grok Build 3.33.34",
    }, homeDir);
    runHook(scriptPath, "stop", {
      hook_event_name: "stop",
      conversation_id: sid33,
      generation_id: "g33",
      cursor_version: "3.33.34",
      status: "completed",
      output_tokens: 12,
      input_tokens: 34,
    }, homeDir);

    runHook(scriptPath, "beforeSubmitPrompt", {
      hook_event_name: "beforeSubmitPrompt",
      conversation_id: sidGrok,
      generation_id: "ggb",
      grok_build_version: "1.0.80",
      prompt: "Run Grok Build 1.x",
    }, homeDir);
    runHook(scriptPath, "stop", {
      hook_event_name: "stop",
      conversation_id: sidGrok,
      generation_id: "ggb",
      grok_build_version: "1.0.80",
      status: "completed",
      output_tokens: 21,
      input_tokens: 43,
    }, homeDir);

    runHook(scriptPath, "beforeSubmitPrompt", {
      hook_event_name: "beforeSubmitPrompt",
      conversation_id: sidOld,
      generation_id: "gold",
      cursor_version: "3.29.0",
      prompt: "Legacy old cursor",
    }, homeDir);

    const grokEvents = fs.readFileSync(path.join(CS.cursorEventsDir(homeDir), `${sidGrok}.jsonl`), "utf8")
      .trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(grokEvents[0].brand, "grok-build");
    assert.equal(grokEvents[0].version, "1.0.80");
    assert.equal(fs.existsSync(path.join(CS.cursorEventsDir(homeDir), `${sidOld}.jsonl`)), false);

    const [grokStateDb, cursorStateDb] = CS.cursorStateDbPaths(homeDir);
    runSql(cursorStateDb, `
      CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, isArchived INTEGER, value TEXT);
      INSERT INTO composerHeaders VALUES ('${sid33}', 0, '${JSON.stringify({ name: "Old Cursor Title", workspaceIdentifier: { uri: { fsPath: "/tmp/old-ws" } } }).replace(/'/g, "''")}');
    `);
    runSql(grokStateDb, `
      CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, isArchived INTEGER, value TEXT);
      INSERT INTO composerHeaders VALUES ('${sid33}', 0, '${JSON.stringify({ name: "Grok Build 3.33 Title", workspaceIdentifier: { uri: { fsPath: "/tmp/gb-ws" } }, modelConfig: { modelName: "grok-4.7" } }).replace(/'/g, "''")}');
      INSERT INTO composerHeaders VALUES ('${sidGrok}', 1, '${JSON.stringify({ name: "Grok 1.0 Header", workspaceIdentifier: { uri: { fsPath: "/tmp/gb-1" } } }).replace(/'/g, "''")}');
    `);

    const usage = new AgentUsage({ cfg: { dayCutoff: 0 }, settings: { agents: { cursor: true }, primaryAgents: ["cursor"] } });
    await usage.scan({ force: true });
    assert.equal(usage.meta.get(sid33)?.title, "Grok Build 3.33 Title");
    assert.equal(usage.meta.get(sid33)?.cwd, "/tmp/gb-ws");
    assert.equal(usage.meta.get(sid33)?.model, "grok-4.7");
    assert.equal(usage.meta.get(sid33)?.out, 12);
    assert.equal(usage.meta.get(sidGrok)?.title, "Grok 1.0 Header");
    assert.equal(usage.isArchived(sidGrok), true);
    assert.equal(usage.meta.get(sidGrok)?.out, 21);

    const msgs = conversationMessages("cursor", fs.readFileSync(path.join(CS.cursorEventsDir(homeDir), `${sidGrok}.jsonl`), "utf8"));
    assert.equal(msgs.length, 1);
    assert.equal(msgs[0].text, "Run Grok Build 1.x");
  } finally {
    process.env.HOME = prevHome;
    if (prevUp === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = prevUp;
    if (prevAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = prevAppData;
    if (prevXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevXdg;
  }
});

test("Windows Grok Build: BOM stdin, combined grok_build_version + cursor_version, conditional .grokbuild hooks.json, BLOB DB & workspace.json", async () => {
  const homeDir = path.join(tmpRoot, "win-grok-home");
  const prevAppData = process.env.APPDATA;
  const appDataDir = path.join(homeDir, "AppData", "Roaming");
  process.env.APPDATA = appDataDir;

  try {
    CS.installCursorHooks({ homeDir, nodePath: process.execPath });
    assert.equal(fs.existsSync(path.join(homeDir, ".grokbuild")), false, "never create .grokbuild when absent");

    fs.mkdirSync(path.join(homeDir, ".grokbuild"), { recursive: true });
    assert.equal(CS.cursorHooksStatus({ homeDir }).outdated, true);
    const installed = CS.installCursorHooks({ homeDir, nodePath: process.execPath });
    assert.ok(fs.existsSync(path.join(homeDir, ".grokbuild", "hooks.json")));
    assert.equal(CS.cursorHooksStatus({ homeDir }).outdated, false);

    const sidWin = "4444aaaa-2222-4333-8444-555555555504";
    const payload = {
      hook_event_name: "beforeSubmitPrompt",
      conversation_id: sidWin,
      cursor_version: "1.0.80",
      grok_build_version: "1.0.80",
      cwd: "\\\\?\\C:\\Users\\Thinkpad\\2026-售前工厂",
      prompt: "检查 Windows 追踪",
    };
    const out = execFileSync(process.execPath, [installed.scriptPath, "beforeSubmitPrompt"], {
      input: "\uFEFF" + JSON.stringify(payload),
      env: {
        ...process.env,
        HOME: homeDir,
        ...(process.platform === "win32" ? { USERPROFILE: homeDir } : {}),
        AGENT_DECK_CURSOR_EVENTS_DIR: CS.cursorEventsDir(homeDir),
      },
      encoding: "utf8",
    });
    assert.deepEqual(JSON.parse(out.trim()), { continue: true });
    const evRows = fs.readFileSync(path.join(CS.cursorEventsDir(homeDir), `${sidWin}.jsonl`), "utf8").trim().split("\n").map((l) => JSON.parse(l));
    assert.equal(evRows[0].brand, "grok-build");
    assert.equal(evRows[0].cwd, "C:\\Users\\Thinkpad\\2026-售前工厂");

    const gbDb = CS.cursorStateDbPaths(homeDir, "win32", { APPDATA: appDataDir })[2];
    const hexComposer = Buffer.from(JSON.stringify({ title: "Windows Header Title" }), "utf8").toString("hex");
    runSql(gbDb, `
      CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, isArchived INTEGER, value BLOB);
      INSERT INTO composerHeaders VALUES ('${sidWin}', 0, X'${hexComposer}');
    `);
    const wsDir = path.join(path.dirname(path.dirname(gbDb)), "workspaceStorage", "ws-win-1");
    runSql(path.join(wsDir, "state.vscdb"), `
      CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);
      INSERT INTO ItemTable VALUES ('composer.composerData', '${JSON.stringify({ allComposers: [{ composerId: sidWin, name: "Fallback WS Title" }] }).replace(/'/g, "''")}');
    `);
    fs.writeFileSync(path.join(wsDir, "workspace.json"), JSON.stringify({ folder: "file:///c%3A/Users/Thinkpad/2026-%E5%94%AE%E5%89%8D%E5%B7%A5%E5%8E%82" }));

    const meta = await CS.readCursorDbMeta([sidWin], { homeDir, platform: "win32", env: { APPDATA: appDataDir } });
    assert.equal(meta.get(sidWin)?.title, "Windows Header Title");
    assert.equal(meta.get(sidWin)?.cwd, "c:/Users/Thinkpad/2026-售前工厂");

    CS.uninstallCursorHooks({ homeDir });
    assert.equal(CS.cursorHooksStatus({ homeDir }).installed, false);
  } finally {
    if (prevAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = prevAppData;
  }
});

test.after(() => {
  process.env.HOME = origHome;
  if (process.platform === "win32") {
    if (origUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = origUserProfile;
    if (origAppData === undefined) delete process.env.APPDATA; else process.env.APPDATA = origAppData;
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

}

// --- merged from cursor-delegation.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { writeMockNodeBin } = await import('./helpers/mock-cli.mjs');



const { DEFAULTS, deepMerge } = await import("../src/constants.js");
const { Delegator } = await import("../src/delegation/delegation.js");
const { resolveInstalledAgentBinary, parseScutilProxy, cleanEnv, resetSystemProxyCache } = await import("../src/delegation/runners.js");
const { canContinueSession, hasAgentCapability } = await import("../src/agent-registry.js");
const { ingestCursorEvent } = await import("../src/adapters/cursor-sessions.js");
const { AutoLog } = await import("../src/journal/autolog.js");
const { AgentUsage } = await import("../src/tracking/readers.js");
const { ingestCodexLine, ingestDshLine } = await import("../src/tracking/agent-ingestors.js");
const { JournalSync } = await import("../src/journal/sync.js");
const { destinations, defaultDestination } = await import("../src/delegation/workflow.js");

function makeDelegation(vault, delegateCursor = {}) {
  const settings = deepMerge(DEFAULTS, {
    delegate: { cursor: { path: "", ...delegateCursor } },
    dispatchSnapshot: false,
  });
  let noteText = "- TODO Fix Windows delegation\n";
  const file = { path: "2026_11_23.md", basename: "2026_11_23" };
  const notices = [];
  const plugin = {
    settings,
    jobs: {},
    app: {
      vault: {
        adapter: { basePath: vault },
        getAbstractFileByPath: (p) => (p === file.path ? file : null),
        read: async () => noteText,
        process: async (_f, fn) => { noteText = fn(noteText); },
      },
      workspace: { getActiveViewOfType: () => null },
    },
    readNote: async () => noteText,
    saveJobs: () => {},
    saveJobsSoon: () => {},
    saveSettings: () => {},
    refreshUI: () => {},
    notice: (msg) => notices.push(msg),
    usage: { meta: new Map() },
    modelById: () => null,
    modelsFor: () => [],
  };
  return { d: new Delegator(plugin), plugin, notices, file };
}

test("Cursor delegation uses ACP (`agent acp`) when CLI is installed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cursor-acp-"));
  const argsFile = path.join(dir, "args.json");
  const mockAcp = writeMockNodeBin(dir, "agent", `
    const fs = require("fs");
    const readline = require("readline");
    fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      if (msg.method === "initialize") {
        send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      } else if (msg.method === "session/new") {
        send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cur-acp-1", configOptions: [] } });
      } else if (msg.method === "session/prompt") {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "cur-acp-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Done via Cursor ACP" } } } });
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        process.exit(0);
      }
    });
  `);
  try {
    assert.equal(hasAgentCapability("cursor", "delegate"), true);
    assert.equal(hasAgentCapability("cursor", "acp"), true);
    assert.equal(resolveInstalledAgentBinary("cursor", mockAcp), mockAcp);
    const { d, file } = makeDelegation(dir, { path: mockAcp });
    const job = await d.delegate({ agent: "cursor", file, line: 0, lineText: "- TODO Fix Windows delegation" });
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const poll = () => {
        if (job.state === "done" || job.state === "error") return resolve();
        if (Date.now() > deadline) return reject(new Error(`timeout in state ${job.state}`));
        setTimeout(poll, 30);
      };
      poll();
    });
    assert.equal(job.state, "done", job.error || "");
    assert.equal(job.transport, "acp");
    assert.equal(job.sessionId, "cur-acp-1");
    assert.match(job.result, /Done via Cursor ACP/);
    assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, "utf8")), ["acp"]);
    assert.equal(canContinueSession({ agent: "cursor", sid: "cur-acp-1", transport: "acp" }), true);
    assert.equal(canContinueSession({ agent: "cursor", sid: "cur-desk-1" }), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Cursor delegation falls back to desktop handoff when CLI is not installed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cursor-handoff-"));
  const missingBin = path.join(dir, "nonexistent-cursor-agent");
  try {
    assert.equal(resolveInstalledAgentBinary("cursor", missingBin), "");
    const { d, file } = makeDelegation(dir, { path: missingBin });
    let copied = "";
    let opened = "";
    d.copyText = (txt) => { copied = txt; return true; };
    d.openAgentApp = async (agent) => { opened = agent; return true; };
    const job = await d.delegate({ agent: "cursor", file, line: 0, lineText: "- TODO Fix Windows delegation" });
    assert.equal(job.handoff, true);
    assert.equal(job.agent, "cursor");
    assert.equal(opened, "cursor");
    assert.match(copied, /Fix Windows delegation/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("Cursor subagent child conversation gets parentSid and AutoLog skips it as a standalone journal task", async () => {
  const settings = deepMerge(DEFAULTS, { autoLogMinMinutes: 0 });
  const usage = new AgentUsage({ settings, cfg: settings });
  const now = Date.now();
  const touched = new Set();
  const childFc = { path: "child.jsonl", agent: "cursor", sid: "cur-child-1", id: "cur-child-1", cwd: "/repo", app: "desktop", model: "", size: 0, offset: 0, mtime: now, days: new Map(), msgs: new Map(), titles: new Map(), live: null };
  const parentFc = { path: "parent.jsonl", agent: "cursor", sid: "cur-parent-1", id: "cur-parent-1", cwd: "/repo", app: "desktop", model: "", size: 0, offset: 0, mtime: now, days: new Map(), msgs: new Map(), titles: new Map(), live: null };

  // Child event scanned before parent's subagentStop
  const ctx = { usage, cfg: settings, startRound: () => {}, finishRound: () => {} };
  ingestCursorEvent(ctx, { event: "beforeSubmitPrompt", sid: "cur-child-1", at: now - 120000, prompt: "Inspect subagent files" }, childFc, touched);
  ingestCursorEvent(ctx, { event: "beforeSubmitPrompt", sid: "cur-parent-1", at: now - 180000, prompt: "Main user task" }, parentFc, touched);
  ingestCursorEvent(ctx, { event: "subagentStop", sid: "cur-parent-1", at: now - 60000, subId: "sub-1", childSid: "cur-child-1", status: "done", summary: "Subagent finished" }, parentFc, touched);

  assert.equal(usage.meta.get("cur-child-1")?.parentSid, "cur-parent-1");

  const askedIds = [];
  const file = { path: "2026_11_23.md", basename: "2026_11_23" };
  const plugin = {
    settings,
    usage,
    jobs: {},
    agentEnabled: () => true,
    saveSettings: async () => {},
    app: {
      vault: { read: async () => "", process: async () => {} },
      workspace: { iterateAllLeaves: () => {} },
    },
  };
  const al = new AutoLog(plugin);
  al.ask = async (items) => {
    for (const it of items) askedIds.push(it.x.sid);
    return new Map();
  };
  await al.processDay(
    "2026-11-23",
    file,
    [
      { sid: "cur-parent-1", agent: "cursor", segs: [[600, 610]], min: 10 },
      { sid: "cur-child-1", agent: "cursor", segs: [[602, 608]], min: 6 },
    ],
    "2026-11-23",
    new Set(),
    { dry: true },
    { asked: 0 },
  );
  assert.deepEqual(askedIds, ["cur-parent-1"]);
});

test("Subagent exclusion applies universally across all agents, AutoLog.runOnce/processDay, and JournalSync", async () => {
  const settings = deepMerge(DEFAULTS, { autoLogMinMinutes: 0 });
  const usage = new AgentUsage({ settings, cfg: settings });
  const now = Date.now();
  const touched = new Set();
  const ctx = { usage, cfg: settings, startRound: () => {}, finishRound: () => {} };

  // 1. Codex subagent without parent_thread_id (e.g. review subagent)
  const codexSubFc = { path: "codex-sub.jsonl", agent: "codex", sid: "codex-sub-1", id: "codex-sub-1", cwd: "/repo", app: "codex", model: "", size: 0, offset: 0, mtime: now, days: new Map(), msgs: new Map(), titles: new Map(), live: null };
  ingestCodexLine(ctx, JSON.stringify({ type: "session_meta", payload: { id: "codex-sub-1", cwd: "/repo", source: { subagent: "review" } } }), codexSubFc, touched);
  usage.files.set(codexSubFc.path, codexSubFc);
  assert.equal(usage.isSubagentSession("codex-sub-1"), true);

  // 2. DSH subagent via delegationDepth > 0 even without parentSession
  const dshSubFc = { path: "dsh-sub.jsonl", agent: "dsh", sid: "dsh-sub-1", id: "dsh-sub-1", cwd: "/repo", app: "dsh", model: "", size: 0, offset: 0, mtime: now, days: new Map(), msgs: new Map(), titles: new Map(), live: null };
  ingestDshLine(ctx, JSON.stringify({ type: "session", id: "dsh-sub-1", cwd: "/repo", delegationDepth: 1, createdAt: now }), dshSubFc, touched);
  usage.files.set(dshSubFc.path, dshSubFc);
  assert.equal(usage.isSubagentSession("dsh-sub-1"), true);

  // 3. Claude Desktop side chat via deskBySid
  usage.deskBySid.set("claude-side-1", { sid: "claude-side-1", parentSid: "claude-main-1" });
  assert.equal(usage.isSubagentSession("claude-side-1"), true);

  // 4. OpenCode / Qoder / T3 Code / Hermes / MiniMax subagent via meta.parentSid
  usage.meta.set("opencode-sub-1", { sid: "opencode-sub-1", agent: "opencode", parentSid: "opencode-main-1" });
  usage.meta.set("main-1", { sid: "main-1", agent: "claude", parentSid: "" });
  assert.equal(usage.isSubagentSession("opencode-sub-1"), true);
  assert.equal(usage.isSubagentSession("main-1"), false);

  // 5. AutoLog.runOnce skips all subagent sessions before today/cross-day splitting
  const askedIds = [];
  const file = { path: "2026_11_23.md", basename: "2026_11_23" };
  usage.summary = () => ({
    list: [
      { sid: "main-1", agent: "claude", segs: [[600, 610]], min: 10 },
      { sid: "codex-sub-1", agent: "codex", segs: [[601, 605]], min: 4 },
      { sid: "dsh-sub-1", agent: "dsh", segs: [[601, 605]], min: 4 },
      { sid: "claude-side-1", agent: "claude", segs: [[601, 605]], min: 4 },
      { sid: "opencode-sub-1", agent: "opencode", segs: [[601, 605]], min: 4 },
    ],
  });
  const plugin = {
    settings,
    usage,
    jobs: {},
    agentEnabled: () => true,
    saveSettings: async () => {},
    app: {
      vault: {
        getAbstractFileByPath: () => file,
        read: async () => "",
        process: async () => {},
      },
      workspace: { iterateAllLeaves: () => {} },
    },
  };
  const al = new AutoLog(plugin);
  al.dayKey = () => "2026-11-23";
  al.journalFile = () => file;
  al.ask = async (items) => {
    for (const it of items) askedIds.push(it.x.sid);
    return new Map();
  };
  await al.runOnce({ dry: true });
  assert.deepEqual(askedIds, ["main-1"]);

  // 6. JournalSync.autoKeywords skips stale autoLogState entries that are subagents
  settings.autoLogState = {
    [new Date().toISOString().slice(0, 10)]: {
      "codex-sub-1": { key: "Review subagent", blockId: "ad-sub", status: "doing" },
    },
  };
  usage.meta.get("codex-sub-1").state = "wait";
  const js = new JournalSync(plugin);
  const note = "- DOING Review subagent ^ad-sub\n";
  assert.equal(js.autoKeywords(note, () => null), note);
});

test("Claude Code parent session with subagents/agent-*.jsonl in usage.files is NOT falsely treated as a subagent", async () => {
  const settings = deepMerge(DEFAULTS, { autoLogMinMinutes: 0 });
  const usage = new AgentUsage({ settings, cfg: settings });
  const parentSid = "11111111-2222-3333-4444-555555555555";
  const now = Date.now();
  const parentFc = usage.ensureFile(`/tmp/projects/${parentSid}.jsonl`, "claude");
  const subFc = usage.ensureFile(`/tmp/projects/${parentSid}/subagents/agent-abc123.jsonl`, "claude");
  usage.noteMeta(parentFc, parentSid, { title: "Main Claude Task", lastAt: now });
  usage.noteMeta(subFc, parentSid, { lastAt: now });
  assert.equal(usage.isSubagentSession(parentSid), false);

  const askedIds = [];
  const file = { path: "2026_11_23.md", basename: "2026_11_23" };
  usage.summary = () => ({ list: [{ sid: parentSid, agent: "claude", segs: [[600, 610]], min: 10 }] });
  const plugin = {
    settings,
    usage,
    jobs: {},
    agentEnabled: () => true,
    saveSettings: async () => {},
    app: {
      vault: { getAbstractFileByPath: () => file, read: async () => "", process: async () => {} },
      workspace: { iterateAllLeaves: () => {} },
    },
  };
  const al = new AutoLog(plugin);
  al.dayKey = () => "2026-11-23";
  al.journalFile = () => file;
  al.ask = async (items) => {
    for (const it of items) askedIds.push(it.x.sid);
    return new Map();
  };
  await al.runOnce({ dry: true });
  assert.deepEqual(askedIds, [parentSid]);
});

test("Cursor & Gemini destinations/defaultDestination work and explicit desktop destination triggers handoff even with CLI installed", async () => {
  assert.deepEqual(destinations("cursor").map((d) => d.id), ["background", "desktop"]);
  assert.deepEqual(destinations("gemini").map((d) => d.id), ["background", "terminal"]);
  assert.equal(defaultDestination({}, "gemini"), "background");

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cursor-desk-"));
  const mockCli = writeMockNodeBin(dir, "agent", "process.exit(0);\n");
  assert.equal(defaultDestination({ settings: { delegate: { cursor: { path: mockCli } } } }, "cursor"), "background");
  assert.equal(defaultDestination({ settings: { delegate: { cursor: { path: path.join(dir, "missing-agent") } } } }, "cursor"), "desktop");
  try {
    const { d, file } = makeDelegation(dir, { path: mockCli });
    let copied = "";
    let opened = "";
    d.copyText = (txt) => { copied = txt; return true; };
    d.openAgentApp = async (agent) => { opened = agent; return true; };
    const job = await d.delegate({ agent: "cursor", destination: "desktop", file, line: 0, lineText: "- TODO Fix Windows delegation" });
    assert.equal(job.handoff, true);
    assert.equal(opened, "cursor");
    assert.match(copied, /Fix Windows delegation/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test("parseScutilProxy extracts HTTP/HTTPS/SOCKS/NO_PROXY and cleanEnv respects explicit overrides", () => {
  const sample = `<dictionary> {
  ExceptionsList : <array> {
    0 : 127.0.0.1
    1 : 192.168.0.0/16
    2 : *.local
    3 : <local>
  }
  HTTPEnable : 1
  HTTPPort : 7897
  HTTPProxy : 127.0.0.1
  HTTPSEnable : 1
  HTTPSPort : 7897
  HTTPSProxy : 127.0.0.1
  SOCKSEnable : 1
  SOCKSPort : 7897
  SOCKSProxy : 127.0.0.1
}`;
  const parsed = parseScutilProxy(sample);
  assert.equal(parsed.HTTP_PROXY, "http://127.0.0.1:7897");
  assert.equal(parsed.http_proxy, "http://127.0.0.1:7897");
  assert.equal(parsed.HTTPS_PROXY, "http://127.0.0.1:7897");
  assert.equal(parsed.https_proxy, "http://127.0.0.1:7897");
  assert.equal(parsed.ALL_PROXY, "socks5://127.0.0.1:7897");
  assert.equal(parsed.all_proxy, "socks5://127.0.0.1:7897");
  assert.ok(parsed.NO_PROXY.includes("192.168.0.0/16"));
  assert.ok(parsed.NO_PROXY.includes("*.local"));
  assert.ok(parsed.NO_PROXY.includes("localhost"));
  assert.ok(parsed.NO_PROXY.includes("::1"));
  assert.equal(parsed.NO_PROXY.includes("<local>"), false);

  assert.deepEqual(parseScutilProxy("<dictionary> {\n  HTTPEnable : 0\n}"), {});

  resetSystemProxyCache();
  const custom = cleanEnv({ HTTP_PROXY: "http://10.0.0.2:9000", HTTPS_PROXY: "http://10.0.0.2:9000", ALL_PROXY: "" });
  assert.equal(custom.HTTP_PROXY, "http://10.0.0.2:9000");
  assert.equal(custom.HTTPS_PROXY, "http://10.0.0.2:9000");
  assert.equal(custom.ALL_PROXY, "");
});

test("ingestCursorEvent preserves parentSid and isSubagent across sessionStart and token-bearing stop early returns", () => {
  const settings = deepMerge(DEFAULTS, {});
  const usage = new AgentUsage({ settings, cfg: settings });
  const ctx = {
    usage,
    startRound: () => {},
    finishRound: () => {},
    stepText: () => "",
  };
  const touched = new Set();
  const now = Date.now();

  const fcStart = usage.ensureFile("/tmp/cur-sub-start.jsonl", "cursor");
  ingestCursorEvent(ctx, {
    v: 2,
    at: now,
    event: "sessionStart",
    sid: "cur-child-start",
    parentSid: "cur-parent-1",
    isSubagent: true,
    cwd: "/tmp/proj",
  }, fcStart, touched);
  assert.equal(usage.isSubagentSession("cur-child-start"), true);
  assert.equal(usage.meta.get("cur-child-start")?.parentSid, "cur-parent-1");
  assert.equal(usage.meta.get("cur-child-start")?.isSubagent, true);

  const fcStop = usage.ensureFile("/tmp/cur-sub-stop.jsonl", "cursor");
  ingestCursorEvent(ctx, {
    v: 2,
    at: now + 5000,
    event: "stop",
    sid: "cur-child-stop",
    parentSid: "cur-parent-1",
    isSubagent: true,
    cwd: "/tmp/proj",
    outTok: 50,
    inTok: 100,
  }, fcStop, touched);
  assert.equal(usage.isSubagentSession("cur-child-stop"), true);
  assert.equal(usage.meta.get("cur-child-stop")?.parentSid, "cur-parent-1");
  assert.equal(usage.meta.get("cur-child-stop")?.isSubagent, true);
});

test("resolveInstalledAgentBinary falls back to bundled worker cursor-agent and prefers Grok Build over Cursor", () => {
  const prevHome = process.env.HOME;
  const prevPath = process.env.PATH;
  const prevAppData = process.env.APPDATA;
  const prevUserProfile = process.env.USERPROFILE;
  const prevXdgConfig = process.env.XDG_CONFIG_HOME;
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cursor-worker-"));
  try {
    process.env.HOME = tmpHome;
    process.env.USERPROFILE = tmpHome;
    process.env.PATH = "";
    const appBase = process.platform === "darwin"
      ? path.join(tmpHome, "Library", "Application Support")
      : process.platform === "win32"
        ? (process.env.APPDATA = path.join(tmpHome, "AppData", "Roaming"))
        : (process.env.XDG_CONFIG_HOME = path.join(tmpHome, ".config"));
    const binName = process.platform === "win32" ? "cursor-agent.cmd" : "cursor-agent";
    const mkWorker = (app) => {
      const p = path.join(appBase, app, "User", "globalStorage", "anysphere.cursor-agent-worker", "agent-cli", ".local", "bin", binName);
      fs.mkdirSync(path.dirname(p), { recursive: true });
      fs.writeFileSync(p, process.platform === "win32" ? "@echo off\r\n" : "#!/bin/sh\nexit 0\n");
      if (process.platform !== "win32") fs.chmodSync(p, 0o755);
      return p;
    };
    const cursorBin = mkWorker("Cursor");
    assert.equal(resolveInstalledAgentBinary("cursor"), cursorBin);
    const grokBin = mkWorker("Grok Build");
    assert.equal(resolveInstalledAgentBinary("cursor"), grokBin);
  } finally {
    process.env.HOME = prevHome;
    process.env.PATH = prevPath;
    if (prevAppData === undefined) delete process.env.APPDATA;
    else process.env.APPDATA = prevAppData;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME;
    else process.env.XDG_CONFIG_HOME = prevXdgConfig;
    fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

}
