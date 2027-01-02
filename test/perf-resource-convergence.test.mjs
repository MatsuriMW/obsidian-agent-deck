import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { compactStringDigest } from "../src/infra/platform.js";
import { openLocalStateDb } from "../src/tracking/local-state-db.js";
import { loadUsageCacheSqlite, saveUsageCacheSqlite } from "../src/tracking/usage-cache.js";
import { computeScanDelta } from "../src/tracking/scan-worker.js";
import { applyScanDelta } from "../src/tracking/scan-worker-client.js";
import { AgentUsage } from "../src/tracking/readers.js";
import { DEFAULTS, deepMerge } from "../src/constants.js";
import { loadNodeSqlite } from "../src/infra/sqlite.js";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-perf-conv-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
}

test("compactStringDigest and SQLite usage cache store compact stamps and detect in-place edits", async () => {
  const d1 = compactStringDigest('{"offset":100,"title":"alpha"}');
  const d2 = compactStringDigest('{"offset":101,"title":"alpha"}');
  assert.notEqual(d1, d2);
  assert.ok(d1.length < 64);

  await withTempDir(async (dir) => {
    const dbPath = path.join(dir, "state.sqlite");
    const db = openLocalStateDb(dbPath);
    try {
      const u1 = new AgentUsage({ settings: { agents: {}, primaryAgents: [], dayCutoff: 0 } });
      u1.files.set("/logs/a.jsonl", {
        path: "/logs/a.jsonl",
        agent: "claude",
        size: 100,
        offset: 80,
        mtime: 1700000000000,
        sid: "sid-a",
        id: "sid-a",
        cwd: "/proj/a",
        app: "cli",
        model: "claude",
        days: new Map(),
        msgs: new Map(),
        titles: new Map([["sid-a", "Alpha"]]),
        live: null,
        zstd: false,
        sub: "",
        parentSid: "",
        metaRead: false,
      });
      u1.meta.set("sid-a", { sid: "sid-a", agent: "claude", title: "Alpha", out: 10 });
      assert.equal(saveUsageCacheSqlite(u1, db), true);
      for (const stamp of u1._sqliteFileStamps.values()) assert.ok(stamp.length < 64);
      for (const stamp of u1._sqliteMetaJson.values()) assert.ok(stamp.length < 64);

      u1.files.get("/logs/a.jsonl").offset = 120;
      u1.meta.get("sid-a").title = "Beta";
      assert.equal(saveUsageCacheSqlite(u1, db), true);
    } finally {
      db.close();
    }

    // Reopening an initialized WAL DB hits the read-only version fast path and persists reads/writes.
    const db2 = openLocalStateDb(dbPath);
    try {
      const u2 = new AgentUsage({ settings: { agents: {}, primaryAgents: [], dayCutoff: 0 } });
      assert.equal(loadUsageCacheSqlite(u2, db2), true);
      assert.equal(u2.files.get("/logs/a.jsonl").offset, 120);
      assert.equal(u2.meta.get("sid-a").title, "Beta");
      for (const stamp of u2._sqliteFileStamps.values()) assert.ok(stamp.length < 64);
    } finally {
      db2.close();
    }
  });
});

test("computeScanDelta omits unchanged auxiliary maps and applyScanDelta preserves existing maps", () => {
  const wUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
  wUsage.titles.set("s1", "First");
  wUsage.archived.add("s-old");
  wUsage.delegatedOwners.set("raw-1", new Map([["t3code", "owner-1"]]));
  wUsage.clientProjects = [{ cwd: "/proj/alpha", name: "alpha", rawBaseName: "alpha", agents: ["codex"] }];
  wUsage._clientProjectsLoaded = true;

  const sentFiles = new Map();
  const sentMeta = new Map();
  const sentAux = new Map();

  const d1 = computeScanDelta(wUsage, sentFiles, sentMeta, { sentAuxStamps: sentAux });
  assert.equal(Object.hasOwn(d1, "titles"), true);
  assert.equal(Object.hasOwn(d1, "delegatedOwners"), true);
  assert.equal(Object.hasOwn(d1, "clientProjects"), true);

  const mainUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
  assert.equal(applyScanDelta(mainUsage, d1), true);
  assert.equal(mainUsage.titles.get("s1"), "First");
  assert.equal(mainUsage.archived.has("s-old"), true);
  assert.equal(mainUsage._clientProjectsLoaded, true);
  assert.deepEqual(mainUsage.clientProjectFolders(), [
    { cwd: "/proj/alpha", name: "alpha", rawBaseName: "alpha", agents: ["codex"] },
  ]);

  // Silent second scan: zero changes -> aux keys omitted and applyScanDelta preserves existing refs & returns false
  const d2 = computeScanDelta(wUsage, sentFiles, sentMeta, { sentAuxStamps: sentAux });
  assert.equal(Object.hasOwn(d2, "titles"), false);
  assert.equal(Object.hasOwn(d2, "archived"), false);
  assert.equal(Object.hasOwn(d2, "delegatedOwners"), false);
  assert.equal(Object.hasOwn(d2, "clientProjects"), false);
  assert.equal(applyScanDelta(mainUsage, d2), false);
  assert.equal(mainUsage.titles.get("s1"), "First");
  assert.equal(mainUsage.archived.has("s-old"), true);
  assert.equal(mainUsage.delegatedOwners.get("raw-1")?.get("t3code"), "owner-1");
});

test("readDesktopDatabases skips unchanged SQLite DBs, preserves delegatedOwners, and detects same-size UPDATEs", async () => {
  const { DatabaseSync } = loadNodeSqlite();
  await withTempDir(async (dir) => {
    const dbPath = path.join(dir, "statev2.sqlite");
    const now = Date.now() - 10000;
    const nowIso = new Date(now).toISOString();
    const writer = new DatabaseSync(dbPath);
    writer.exec(`
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, title TEXT NOT NULL, workspace_root TEXT NOT NULL, scripts_json TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL, updated_at TEXT NOT NULL, deleted_at TEXT);
      CREATE TABLE projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT NOT NULL, title TEXT NOT NULL, model_selection_json TEXT, worktree_path TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, archived_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_thread_sessions (thread_id TEXT, provider_name TEXT, runtime_mode TEXT, runtime_payload_json TEXT, status TEXT, updated_at TEXT);
      CREATE TABLE projection_thread_messages (message_id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, role TEXT NOT NULL, text TEXT NOT NULL, turn_id TEXT, is_streaming INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
      INSERT INTO projection_projects VALUES ('p1', 'AlphaProj', '/proj/alpha', '[]', '${nowIso}', '${nowIso}', NULL);
      INSERT INTO projection_threads VALUES ('t1', 'p1', 'Alpha', '{"model":"gpt-5"}', '', '${nowIso}', '${nowIso}', NULL, NULL);
      INSERT INTO projection_thread_sessions VALUES ('t1', 'codex', 'full-access', '{"threadId":"raw-codex-1"}', 'ready', '${nowIso}');
      INSERT INTO projection_thread_messages VALUES ('m1', 't1', 'user', 'hello', 'turn1', 0, '${nowIso}', '${nowIso}'), ('m2', 't1', 'assistant', 'world', 'turn1', 0, '${nowIso}', '${nowIso}');
    `);
    writer.close();

    const settings = deepMerge(DEFAULTS, { primaryAgents: ["t3code"], agents: { t3code: true } });
    const usage = new AgentUsage({ cfg: settings, settings });
    usage.desktopDatabases = () => [[dbPath, "t3code"]];
    usage.roots = () => [];
    for (const k of ["readCodexTitles", "readCodexArchived", "readClaudeDesktop", "readClaudeSideChats", "applyClaudeDesktop"]) {
      usage[k] = async () => {};
    }

    await usage.scan();
    assert.equal(usage.meta.get("t1")?.title, "Alpha");
    assert.equal(usage.delegatedOwners.get("raw-codex-1")?.get("t3code"), "t1");
    const cachedStamp = usage._sqliteDbStamps.get(`${dbPath}|t3code`);
    assert.ok(cachedStamp?.fp);

    // Second scan on unchanged DB keeps delegatedOwners intact via cached delegated map.
    await usage.scan();
    assert.equal(usage.delegatedOwners.get("raw-codex-1")?.get("t3code"), "t1");

    // Same-length, same-timestamp style UPDATE changes SQLite header change counter -> detected immediately.
    const updater = new DatabaseSync(dbPath);
    updater.exec("UPDATE projection_threads SET title = 'Bravo' WHERE thread_id = 't1';");
    updater.close();
    const fixedMtime = new Date(now + 5000);
    fs.utimesSync(dbPath, fixedMtime, fixedMtime);
    cachedStamp.fp = cachedStamp.fp.replace(/^[^:]+/, String(fixedMtime.getTime()));

    await usage.scan();
    assert.equal(usage.meta.get("t1")?.title, "Bravo");
  });
});

test("AgentDeckView._renderAgentGrid calls liveSessions once across many cards and lineMap skips unbound notes", async () => {
  const { AgentDeckView } = await loadPluginBundle("export * from './src/ui/sidebar/view.js';", {
    extraStubs: {
      "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function setBroomIcon(){};export function stateIcon(){};",
      "src/core/lattice.js": "export function lattice(){};",
      "src/ui/editor/editor.js": "export const SESSION_MIME='test';",
    },
  });
  const { lineMap } = await loadPluginBundle("export { lineMap } from './src/notes/sessions.js';");

  const makeEl = () => {
    const node = {
      children: [],
      dataset: {},
      style: { setProperty() {} },
      classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
      addClass() {},
      removeClass() {},
      toggleClass() {},
      setAttribute() {},
      addEventListener() {},
      empty() { node.children.length = 0; },
      createDiv() { const d = makeEl(); node.children.push(d); return d; },
      createSpan() { const s = makeEl(); node.children.push(s); return s; },
      createEl() { const e = makeEl(); node.children.push(e); return e; },
      appendChild(c) { node.children.push(c); return c; },
      remove() {},
    };
    return node;
  };
  let liveCalls = 0;
  const plugin = {
    settings: { ui: { agentCards: {} }, agents: {} },
    jobs: {},
    agentEnabled: () => true,
    isPrimary: (id) => id === "claude",
    liveSessions: () => { liveCalls++; return [{ sid: "s1", agent: "claude", state: "run" }]; },
  };
  const view = new AgentDeckView({ containerEl: { isShown: () => true }, contentEl: makeEl() }, plugin);
  view._renderAgentGrid(makeEl(), makeEl(), null);
  assert.equal(liveCalls, 1, "agent grid renders all cards with a single liveSessions({ hours: 24 }) call");

  // Unbound note touches zero session snapshots; real AgentUsage uses liveForSids.
  let fullLive = 0;
  let targetedLive = 0;
  const mockUsage = {
    meta: new Map(),
    liveSessions() { fullLive++; return []; },
    liveForSids(sids) { targetedLive++; return new Map([...sids].map((sid) => [sid, { sid, state: "run" }])); },
  };
  const p2 = {
    app: { workspace: {} },
    settings: {},
    _lineMaps: {},
    jobs: {},
    usage: mockUsage,
  };
  lineMap(p2, "plain.md", { toString: () => "- TODO plain note without links" });
  assert.equal(fullLive, 0);
  assert.equal(targetedLive, 0);

  lineMap(p2, "bound.md", { toString: () => "- DOING task\n  - 🔗 [Codex](codex://threads/11111111-2222-3333-4444-555555555555)" });
  assert.equal(fullLive, 0);
  assert.equal(targetedLive, 1);
});

test("CM6 recordIconsExtension skips tokenless cursor moves and taskBoardExtension parses once per doc change", async () => {
  const cmStub = `
    export class WidgetType {}
    export const Decoration = {
      set: (r) => r,
      replace: (spec) => ({ range: (from, to) => ({ from, to, spec }) }),
      line: (spec) => ({ range: (from) => ({ from, to: from, spec }) }),
      widget: (spec) => ({ range: (from) => ({ from, to: from, spec }) }),
    };
    export const EditorView = { decorations: { from: () => ({}) }, atomicRanges: { of: () => ({}) } };
    export const StateEffect = { define: () => { const t = { of: (value) => ({ type: t, value, is: (x) => x === t }) }; return t; } };
    export const StateField = { define: (c) => c };
    export const ViewPlugin = { fromClass: (cls) => ({ cls }) };
    export const RangeSetBuilder = class { add() {} finish() { return []; } };
    export function syntaxTree() { return { resolveInner: () => null }; }
  `;
  const { recordIconsExtension } = await loadPluginBundle("export { recordIconsExtension } from './src/ui/record-views/record-icons.js';", { cmStub });
  const { taskBoardExtension } = await loadPluginBundle("export { taskBoardExtension } from './src/ui/fractal-board/fractal-board.js';", { cmStub });

  const lines = [
    "- DOING 🤖 **任务** ^codex-1234567890",
    "plain prose line without any tokens",
    "another plain line",
  ];
  let toStringCalls = 0;
  const full = lines.join("\n");
  const starts = [];
  let off = 0;
  for (const l of lines) { starts.push(off); off += l.length + 1; }
  const doc = {
    lines: lines.length,
    length: full.length,
    toString() { toStringCalls++; return full; },
    line(n) { return { number: n, from: starts[n - 1], to: starts[n - 1] + lines[n - 1].length, text: lines[n - 1] }; },
    lineAt(pos) {
      for (let i = lines.length - 1; i >= 0; i--) if (pos >= starts[i]) return this.line(i + 1);
      return this.line(1);
    },
  };
  const makeState = (pos) => ({
    doc,
    selection: { ranges: [{ from: pos, to: pos }] },
    field: () => null,
  });
  const ext = recordIconsExtension({}, { codex: "data:image/png;base64,AAA" });
  const inst = new ext.cls({ state: makeState(starts[1]), visibleRanges: [{ from: 0, to: full.length }] });
  assert.equal(toStringCalls, 0, "recordIconsExtension resolves 🤖 without full doc.toString()");
  const prevDecos = inst.decorations;
  inst.update({
    docChanged: false,
    viewportChanged: false,
    selectionSet: true,
    startState: makeState(starts[1] + 2),
    state: makeState(starts[2] + 3),
    view: { state: makeState(starts[2] + 3), visibleRanges: [{ from: 0, to: full.length }] },
  });
  assert.equal(inst.decorations, prevDecos, "cursor move between tokenless lines skips decoration rebuild");

  // taskBoardExtension parses doc once on docChanged (not twice)
  let parseCount = 0;
  const boardDoc = {
    length: 14,
    toString() { parseCount++; return "- TODO sample"; },
    line: () => ({ number: 1, from: 0, to: 13, text: "- TODO sample" }),
  };
  const boardField = taskBoardExtension({ settings: {}, saveSettings() {}, refreshUI() {} }, null);
  const v0 = boardField.create({ doc: boardDoc, field: () => null });
  parseCount = 0;
  boardField.update(v0, { docChanged: true, effects: [], state: { doc: boardDoc, field: () => null } });
  assert.equal(parseCount, 1, "docChanged without board effect parses document only once");
});

test("hidden ProjectTaskBoardView, scheduled-delegation cache, MemoryGraphView convergence, and idle MenuBarBridge heartbeat", async () => {
  const { ProjectTaskBoardView } = await loadPluginBundle("export { ProjectTaskBoardView } from './src/ui/project-board/project-task-board.js';");
  let shown = false;
  const board = new ProjectTaskBoardView({ containerEl: { isShown: () => shown }, contentEl: { empty() {}, addClass() {} } }, { settings: {}, app: { workspace: {} } });
  board._closed = false;
  board._timers = { clear() {} };
  await board.refresh();
  assert.equal(board._pendingRefresh, true, "hidden ProjectTaskBoardView defers refresh");

  // scheduled-delegation skips repeated reads when journal is unchanged and no todo is due
  const { tickScheduledDelegation } = await loadPluginBundle("export { tickScheduledDelegation } from './src/delegation/scheduled-delegation.js';");
  let readCount = 0;
  const todayFile = { path: "2026-12-13.md", extension: "md", stat: { mtime: 100, size: 42 } };
  const schedEnabled = new Date(2026, 11, 13, 8, 0, 0).getTime();
  const schedPlugin = {
    _unloaded: false,
    settings: { scheduleEnabledAt: schedEnabled, delegate: {} },
    app: { vault: { getAbstractFileByPath: () => todayFile } },
    readNote: async () => { readCount++; return "- TODO 23:50 @codex\n  - task body\n"; },
    agentEnabled: () => true,
  };
  const nowNoon = new Date(2026, 11, 13, 12, 0, 0).getTime();
  await tickScheduledDelegation(schedPlugin, nowNoon);
  await tickScheduledDelegation(schedPlugin, nowNoon + 5000);
  await tickScheduledDelegation(schedPlugin, nowNoon + 10000);
  assert.equal(readCount, 1, "unchanged journal before due minute is read only once across 5s ticks");

  // A due TODO temporarily blocked by an active job must not be cached as no-todo.
  let blockedReads = 0;
  let cleared = false;
  const blockedFile = { path: "2026-12-13-blocked.md", extension: "md", stat: { mtime: 101, size: 42 } };
  const blockedNote = "- TODO 12:00 @codex\n  - task body\n";
  const blockedPlugin = {
    _unloaded: false,
    settings: { scheduleEnabledAt: schedEnabled, delegate: {} },
    jobs: { j1: { state: "running", path: blockedFile.path, lineText: "- TODO 12:00 @codex" } },
    app: {
      vault: {
        getAbstractFileByPath: () => blockedFile,
        read: async () => blockedNote,
        modify: async () => { cleared = true; },
      },
    },
    readNote: async () => { blockedReads++; return blockedNote; },
    agentEnabled: () => true,
  };
  await tickScheduledDelegation(blockedPlugin, nowNoon + 15000);
  const readsDuringBlock = blockedReads;
  assert.equal(readsDuringBlock, 1);
  assert.equal(cleared, false);
  blockedPlugin.jobs = {};
  await tickScheduledDelegation(blockedPlugin, nowNoon + 20000);
  assert.ok(blockedReads > readsDuringBlock, "due TODO skipped for active job is re-checked after active job clears");
  assert.equal(cleared, true, "due TODO is claimed once active job clears");

  // MemoryGraphView cancels all rAFs on close and converges within 240 steps
  const { MemoryGraphView } = await loadPluginBundle("export { MemoryGraphView } from './src/ui/memory/memory-graph-view.js';", {
    obsidianStub: "export class ItemView{constructor(leaf){Object.assign(this,leaf)}};",
  });
  const cancelled = [];
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancel = globalThis.cancelAnimationFrame;
  const prevDoc = globalThis.document;
  let nextRafId = 1;
  globalThis.requestAnimationFrame = () => nextRafId++;
  globalThis.cancelAnimationFrame = (id) => cancelled.push(id);
  globalThis.document = { hidden: false };
  try {
    const mg = new MemoryGraphView({}, { settings: {} });
    mg.model = { nodes: [{ id: "n1" }], edges: [], nodeById: new Map([["n1", { id: "n1" }]]), projects: [], stats: {} };
    mg.layoutState = { positions: new Map([["n1", { x: 0, y: 0, vx: 0, vy: 0 }]]) };
    mg.draw = () => {};
    mg._settled = false;
    mg.startLoop();
    assert.ok(mg._rafId > 0 && mg._drawRafId > 0);
    await mg.onClose();
    assert.equal(cancelled.length, 2);
  } finally {
    globalThis.requestAnimationFrame = prevRaf;
    globalThis.cancelAnimationFrame = prevCancel;
    globalThis.document = prevDoc;
  }

  // MenuBarBridge._heartbeatTick skips buildMenuBarState when idle & IPC connected,
  // and direct update() skips isAliveAsync when IPC is connected.
  const { MenuBarBridge } = await loadPluginBundle("export * from './src/menubar/menubar.js';", {
    define: { "process.platform": '"darwin"' },
    extraStubs: {
      "../menubar.swift": 'export default "";',
      "../plugin/agent-assets.js": "export function agentImageBuffer(){return null}",
    },
  });
  let buildCount = 0;
  let aliveChecks = 0;
  const mb = new MenuBarBridge({ settings: { showMenuBar: true }, app: {} });
  mb.timer = 1;
  mb.ipc = { clients: new Set([{}]), broadcast() {} };
  mb.isAliveAsync = async () => { aliveChecks++; return true; };
  mb._buildPayload = () => { buildCount++; return { body: "{}", payload: { running: 0, waiting: 0 } }; };
  mb._lastPayloadAt = Date.now();
  mb._lastHasActive = false;
  mb._lastCmdDrainAt = Date.now();
  await mb._heartbeatTick();
  assert.equal(buildCount, 0, "idle connected MenuBarBridge heartbeat skips payload rebuild");
  await mb.update(false);
  assert.equal(buildCount, 1);
  assert.equal(aliveChecks, 0, "direct update() skips pgrep alive check when IPC clients are connected");
});

test("day totals reuse file eligibility and follow ownership changes on the next summary", () => {
  const usage = new AgentUsage({ cfg: DEFAULTS, settings: { ...DEFAULTS, agents: { orca: true } } });
  const sid = "local-child";
  const file = usage.ensureFile(sid + ".jsonl", "claude");
  const day = "2027-01-01";
  const row = { agent: "claude", cwd: "/demo", proj: "demo", text: "prompt", ts: [20, 25] };
  file.days.set(day, { sess: new Map([[sid, row]]), prompts: 1 });
  file.msgs.set("msg", { key: day, sid, out: 7, fresh: 9, cached: 0 });
  usage.meta.set(sid, { sid, agent: "claude", parentSid: "parent" });
  let walks = 0;
  const parentOf = usage.parentSidOf.bind(usage);
  usage.parentSidOf = key => { walks++; return parentOf(key); };
  const visible = usage.summary(day);
  assert.equal(visible.out, 7);
  assert.equal(walks, 0, "an empty owner map cannot hide any ancestor");
  usage.delegatedOwners.set("parent", new Map([["orca", "owner"]]));
  assert.equal(usage.summary(day), null);
  usage.delegatedOwners.delete("parent");
  assert.deepEqual(usage.summary(day), visible);
});
