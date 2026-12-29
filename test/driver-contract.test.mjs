import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { register } from "node:module";
import { DatabaseSync } from "node:sqlite";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s,c,n){if(s==='obsidian')return {url:'data:text/javascript,export class Notice{};export class Modal{};export class MarkdownView{};',shortCircuit:true};return n(s,c)}`,
    ),
);

const { AGENTS, AGENT_ORDER } = await import("../src/constants.js");
const { getAgentCapability } = await import("../src/agent-registry.js");
const {
  defineAgentDriver,
  createJsonlDriver,
  createSqliteDriver,
  createHookDriver,
  createAcpDriver,
} = await import("../src/drivers/driver-contract.js");
const { getDriver, hasDriver, listDrivers, listDriversByKind } = await import("../src/drivers/index.js");
const { desktopSessions, desktopMessages } = await import("../src/tracking/desktop-sessions.js");
const { detectInstalledHarnesses } = await import("../src/delegation/harness-detect.js");
const { conversationMessages } = await import("../src/delegation/conversation.js");
const { hermesDbPaths, hermesDbPathsAsync } = await import("../src/drivers/hermes.js");

const PERSONAL_USER_RE = /\/Users\/chenchen\b/i;

test("AgentDriver contract factories validate required fields and freeze descriptors", () => {
  assert.throws(() => defineAgentDriver(null), /object/);
  assert.throws(() => defineAgentDriver({ id: "", kind: "jsonl" }), /missing valid id/);
  assert.throws(() => defineAgentDriver({ id: "x", kind: "unknown" }), /unsupported kind/);
  assert.throws(() => createJsonlDriver({ id: "x", meta: { id: "x", name: "X", short: "X" }, capabilities: {}, detection: { spec: () => ({}) }, discovery: {} }), /dataDirs/);
  assert.throws(() => createSqliteDriver({ id: "x", meta: { id: "x", name: "X", short: "X" }, capabilities: {}, detection: { spec: () => ({}) }, sqlite: {} }), /dbPaths/);
  assert.throws(() => createHookDriver({ id: "x", meta: { id: "x", name: "X", short: "X" }, capabilities: {}, detection: { spec: () => ({}) }, hooks: {} }), /eventsDir/);

  const base = createJsonlDriver({
    id: "sample",
    meta: { id: "sample", name: "Sample", short: "Sample" },
    capabilities: { acp: true },
    detection: { spec: () => ({ binNames: [], binPaths: [], apps: [], dataPaths: [] }) },
    discovery: { dataDirs: () => [], discover: () => ({ sessions: [] }) },
    parser: { parseSession: () => ({ entries: [], usages: [] }) },
  });
  const enhanced = createAcpDriver(base, { args: ["acp"], defaultModel: "sample-m", autoApprove: true });
  assert.equal(base.acp, undefined, "createAcpDriver does not mutate original driver");
  assert.equal(enhanced.acp.enabled, true);
  assert.equal(enhanced.acp.defaultModel, "sample-m");
  assert.ok(Object.isFrozen(enhanced.meta));
  assert.ok(Object.isFrozen(enhanced.capabilities));
});

test("All 22 built-in drivers are registered in AGENT_ORDER and obey universal metadata/detection/resilience invariants", async () => {
  const drivers = listDrivers();
  assert.equal(drivers.length, 22, "all 22 built-in agents must be registered in src/drivers/index.js");
  assert.deepEqual(drivers.map((d) => d.id), AGENT_ORDER);
  assert.deepEqual(
    listDriversByKind("jsonl").map((d) => d.id),
    ["claude", "codex", "workbuddy", "dsh", "antigravity", "qwenwork", "grokbot", "muse", "kimicode", "doubaowork", "gemini", "chatcut"],
  );
  assert.deepEqual(
    listDriversByKind("sqlite").map((d) => d.id),
    ["opencode", "qoder", "hermes", "minimax", "teleagent", "t3code", "cindy", "orca"],
  );
  assert.deepEqual(listDriversByKind("hook").map((d) => d.id), ["cursor", "trae"]);
  assert.equal(hasDriver("kimicode"), true);
  assert.equal(hasDriver("missing-agent"), false);
  assert.equal(getDriver("missing-agent"), null);

  const emptyHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-drv-empty-"));
  try {
    for (const driver of drivers) {
      assert.ok(AGENT_ORDER.includes(driver.id), `${driver.id} must be in AGENT_ORDER`);
      assert.deepEqual(driver.meta, AGENTS[driver.id], `${driver.id} meta parity with AGENTS`);
      const caps = getAgentCapability(driver.id);
      assert.deepEqual(driver.capabilities, caps, `${driver.id} capabilities parity with agent-registry`);
      assert.equal(Boolean(driver.acp?.enabled), Boolean(caps.acp), `${driver.id} ACP parity`);

      for (const platform of ["darwin", "win32", "linux"]) {
        const spec = driver.detection.spec({ homeDir: emptyHome, platform, env: {} });
        assert.ok(Array.isArray(spec.binNames), `${driver.id}@${platform} binNames array`);
        assert.ok(Array.isArray(spec.binPaths), `${driver.id}@${platform} binPaths array`);
        assert.ok(Array.isArray(spec.apps), `${driver.id}@${platform} apps array`);
        assert.ok(Array.isArray(spec.dataPaths), `${driver.id}@${platform} dataPaths array`);
        for (const p of [...spec.binPaths, ...spec.dataPaths]) {
          assert.equal(PERSONAL_USER_RE.test(String(p)), false, `${driver.id} must not hardcode personal path`);
        }
        if (driver.kind === "hook") {
          for (const p of spec.dataPaths) {
            assert.equal(/(?:cursor-events|trae-events)|hooks\.json/i.test(String(p)), false, `${driver.id} detection excludes plugin-owned files`);
          }
        }
      }

      // Empty home resilience: must never throw on missing data dirs.
      const dirs = driver.discovery.dataDirs({ homeDir: emptyHome, env: {} });
      assert.ok(Array.isArray(dirs));
      if (driver.kind === "jsonl") {
        assert.deepEqual(driver.discovery.discover({ homeDir: emptyHome, env: {} }).sessions, []);
        assert.deepEqual((await driver.discovery.discoverAsync({ homeDir: emptyHome, env: {} })).sessions, []);
        const emptyParse = driver.parser.parseSession("not-json\n{}\n");
        assert.deepEqual(emptyParse.entries, []);
        assert.deepEqual(emptyParse.usages, []);
      } else if (driver.kind === "hook") {
        const st = driver.hooks.status({ homeDir: emptyHome, platform: "darwin" });
        assert.equal(st.installed, false);
        const fc = { path: path.join(emptyHome, "empty.jsonl"), agent: driver.id, sid: "s-empty", days: new Map(), msgs: new Map(), titles: new Map(), rounds: { seen: new Set(), list: [] } };
        driver.hooks.ingestEvent({ usage: { noteMeta() {} }, startRound() {}, finishRound() {}, stepText: () => "", dayKey: () => "2026-12-04" }, null, fc, new Set());
      } else if (driver.kind === "sqlite") {
        assert.equal(typeof driver.sqlite.sessions, "function", `${driver.id} sqlite.sessions required`);
        assert.equal(typeof driver.sqlite.messages, "function", `${driver.id} sqlite.messages required`);
      }
    }
  } finally {
    fs.rmSync(emptyHome, { recursive: true, force: true });
  }
});

test("JSONL pilot driver (kimicode): discovers wire.jsonl, deduplicates usage, preserves honest zero usage, and matches conversationMessages", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-drv-kimi-"));
  try {
    const sessDir = path.join(home, ".kimi-code", "sessions", "ws-hash", "kimi-s1");
    fs.mkdirSync(path.join(sessDir, "agents", "main"), { recursive: true });
    fs.writeFileSync(
      path.join(sessDir, "state.json"),
      JSON.stringify({ workspaceDir: "/tmp/proj-kimi", title: "Kimi Refactor" }),
    );
    const wirePath = path.join(sessDir, "agents", "main", "wire.jsonl");
    const wireLines = [
      "{broken-json",
      JSON.stringify({ type: "turn.prompt", time: 1700000000000, origin: { kind: "user" }, input: "Audit driver contract" }),
      JSON.stringify({ type: "step.begin", time: 1700000001000, uuid: "st-1" }),
      JSON.stringify({ type: "content.part", time: 1700000001500, stepUuid: "st-1", part: { type: "text", text: "All checks pass." } }),
      JSON.stringify({ type: "usage.record", time: 1700000002000, usage: { inputOther: 10, inputCacheRead: 5, output: 20 } }),
      JSON.stringify({ type: "step.end", time: 1700000002200, uuid: "st-1", messageId: "m-1", usage: { inputOther: 10, inputCacheRead: 5, output: 20 } }),
    ].join("\n");
    fs.writeFileSync(wirePath, wireLines);

    const driver = getDriver("kimicode");
    const found = await driver.discovery.discoverAsync({ homeDir: home, env: {} });
    assert.equal(found.sessions.length, 1);
    assert.equal(found.sessions[0].cwd, "/tmp/proj-kimi");

    const parsed = driver.parser.parseSession(wireLines, found.sessions[0].meta, found.sessions[0]);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.usages.length, 1, "deduplicates usage.record paired with step.end");
    assert.equal(parsed.usages[0].out, 20);

    // Zero estimation when usage absent
    const noUsageParsed = driver.parser.parseSession(
      JSON.stringify({ type: "turn.prompt", time: 1700000000000, origin: { kind: "user" }, input: "Hello" }),
      {},
      { id: "no-usage" },
    );
    assert.deepEqual(noUsageParsed.usages, []);

    assert.deepEqual(driver.conversation.fromSource(wirePath), conversationMessages("kimicode", wirePath));
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("SQLite pilot driver (hermes): discovers root+profile state.db, filters hidden rows, and matches desktopSessions/Messages", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-drv-hermes-"));
  const hermesHome = path.join(home, ".hermes");
  const profileDir = path.join(hermesHome, "profiles", "work");
  fs.mkdirSync(profileDir, { recursive: true });
  const dbPath = path.join(hermesHome, "state.db");
  const profDbPath = path.join(profileDir, "state.db");

  const db = new DatabaseSync(dbPath);
  try {
    db.exec(`
      CREATE TABLE sessions (
        id TEXT PRIMARY KEY, title TEXT, cwd TEXT, parent_session_id TEXT, model TEXT, source TEXT,
        started_at INTEGER, ended_at INTEGER, end_reason TEXT, last_activity_at INTEGER,
        archived INTEGER, hidden INTEGER, message_count INTEGER,
        input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER
      );
      CREATE TABLE messages (
        id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT, role TEXT, content TEXT,
        tool_calls TEXT, tool_name TEXT, timestamp INTEGER, finish_reason TEXT, active INTEGER, compacted INTEGER
      );
      INSERT INTO sessions VALUES ('h-1', 'Visible Hermes', '/tmp/h', '', 'hermes-m', 'acp', 1700000000, 1700000060, 'completed', 1700000060, 0, 0, 2, 100, 45, 30, 15);
      INSERT INTO sessions VALUES ('h-hidden', 'Hidden Hermes', '/tmp/h', '', 'hermes-m', 'cli', 1700000000, 1700000060, 'completed', 1700000060, 0, 1, 1, 99, 99, 0, 0);
      INSERT INTO messages (session_id, role, content, tool_calls, tool_name, timestamp, finish_reason, active, compacted)
        VALUES ('h-1', 'user', 'Run check', '[]', '', 1700000001, '', 1, 0),
               ('h-1', 'assistant', 'Done.', '[]', '', 1700000050, 'stop', 1, 0),
               ('h-1', 'assistant', 'Dropped', '[]', '', 1700000055, 'stop', 0, 0);
    `);
  } finally {
    db.close();
  }
  fs.writeFileSync(profDbPath, "");

  try {
    const driver = getDriver("hermes");
    assert.deepEqual(hermesDbPaths({ homeDir: home, env: {} }), [dbPath, profDbPath]);
    assert.deepEqual(await hermesDbPathsAsync({ homeDir: home, env: {} }), [dbPath, profDbPath]);

    const drvRows = await driver.sqlite.sessions(dbPath, 0, new Set());
    const facadeRows = await desktopSessions(dbPath, "hermes", 0);
    assert.equal(drvRows.length, 1, "skips hidden=1 rows");
    assert.equal(drvRows[0].app, "acp");
    assert.equal(drvRows[0].fresh, 115);
    assert.equal(drvRows[0].out, 45);
    assert.equal(drvRows[0].cached, 30);
    assert.deepEqual(drvRows, facadeRows);

    const drvMsgs = await driver.sqlite.messages(dbPath, "h-1");
    const facadeMsgs = await desktopMessages(dbPath, "hermes", "h-1");
    assert.equal(drvMsgs.length, 2, "only active=1 OR compacted=1 messages");
    assert.deepEqual(drvMsgs, facadeMsgs);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Hook pilot driver (cursor) & harness detection integration parity", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-drv-cursor-"));
  try {
    fs.mkdirSync(path.join(home, ".cursor"), { recursive: true });
    fs.mkdirSync(path.join(home, ".hermes"), { recursive: true });
    fs.mkdirSync(path.join(home, ".kimi-code"), { recursive: true });

    const driver = getDriver("cursor");
    const events = [
      JSON.stringify({ v: 2, at: 1700000000000, event: "beforeSubmitPrompt", sid: "c-1", cwd: "/tmp/c", prompt: "Inspect UI" }),
      JSON.stringify({ v: 2, at: 1700000005000, event: "afterAgentResponse", sid: "c-1", text: "UI is responsive." }),
      JSON.stringify({ v: 2, at: 1700000006000, event: "stop", sid: "c-1", status: "completed" }),
    ].join("\n");
    assert.deepEqual(driver.conversation.fromSource(events), conversationMessages("cursor", events));

    const detection = detectInstalledHarnesses({ homeDir: home, platform: "darwin", env: {}, appDirs: [] });
    assert.equal(Boolean(detection.detected.cursor), true, "cursor detected via driver spec");
    assert.equal(Boolean(detection.detected.hermes), true, "hermes detected via driver spec");
    assert.equal(Boolean(detection.detected.kimicode), true, "kimicode detected via driver spec");
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test("Hardcoded per-agent tables in harness-detect / desktop-sessions / conversation delegate to vertical drivers", () => {
  const detectSrc = fs.readFileSync(path.resolve("src/delegation/harness-detect.js"), "utf8");
  assert.ok(detectSrc.includes("listDrivers()"), "harness-detect iterates registered drivers");
  assert.equal(/qwenWorkHome|grokBotPersistenceDir|doubaoWorkIndexedDbDir/.test(detectSrc), false, "harness-detect has no per-agent adapter imports");

  const desktopSrc = fs.readFileSync(path.resolve("src/tracking/desktop-sessions.js"), "utf8");
  assert.ok(desktopSrc.includes("getDriver(") && desktopSrc.includes("listDrivers()"), "desktop-sessions dispatches via driver registry");
  assert.equal(/SELECT\s+session_id\s+AS\s+sid.*chat_sessions/.test(desktopSrc), false, "qoder SQL moved out of desktop-sessions facade");

  const convSrc = fs.readFileSync(path.resolve("src/delegation/conversation.js"), "utf8");
  assert.equal(/buildTraeConversation|buildGrokBotConversation|buildMuseConversation/.test(convSrc), false, "conversation dispatches via driver conversation hooks");
});
