import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

import {
  stripWinLongPrefix,
  stripWinPrefix,
  normPath,
  pathBase,
  isAbsPath,
  expandHome,
  toFileUrl,
  osUserDataDir,
  osLocalAppDataDir,
  osCacheDir,
  agentDeckHomeDir,
  renameWithRetrySync,
  writeAtomicSync,
  rmTempDirSync,
  isTestRuntime,
  uniqResolved,
  resolveNodeBinary,
  readEnvPath,
  splitShellArgs,
  quoteHookArg,
  hasCorruptedWinHookPath,
  pathKey,
  isPathInsideDir,
  appendFileWithRetrySync,
  guardWinReservedFilename,
  sanitizeFilename,
} from "../src/infra/platform.js";
import { execCli, quoteWinCmdArg } from "../src/security.js";
import { cleanEnv, expandedPathEntries, findInPathDirs, normalizeEnvPath, readPathEnv } from "../src/delegation/cli-env.js";
import {
  findNodeBinary,
  cursorEventsDir,
  cursorHooksJsonPath,
  cursorHooksStatus,
  installCursorHooks,
  isCursorRunning,
  uninstallCursorHooks,
} from "../src/adapters/cursor-sessions.js";
import {
  traeEventsDir,
  traeHooksStatus,
  installTraeHooks,
  isTraeRunning,
  uninstallTraeHooks,
} from "../src/adapters/trae-sessions.js";
import {
  hostManagesPluginUpdates,
  isDesktopHost,
  isPrimaryMod,
  readObsidianTasksStatuses,
  vaultConfigDir,
  vaultBasePath,
  openExternal,
  openExternalAsync,
  openLocalPath,
  winOpenExternalSpec,
  writeClipboard,
  canPickNativeFolder,
  pickNativeFolder,
  showSaveDialog,
} from "../src/host/host-bridge.js";
import { collectWorklog } from "../src/journal/daily-worklog.js";
import {
  CLIENT_BRIDGE_SCHEMA_VERSION,
  PLUGIN_API_VERSION,
  applyClientCommand,
  drainCommandDir,
  buildClientSessions,
  createClientBridge,
} from "../src/plugin/client-bridge.js";
import { qoderDesktopDbPaths, inferWorkspaceRoot } from "../src/tracking/readers.js";
import { stepText } from "../src/tracking/agent-ingestors.js";
import { buildProjectGroups } from "../src/projects/session-groups.js";
import { recentProjectFolders } from "../src/projects/folders.js";
import { resetSqliteBinaryCache, resolveSqliteBinary, toSqliteUriPath } from "../src/infra/sqlite.js";

test("platform.js normalizes Windows long/UNC paths, tilde expansion, file URLs, and OS directories", () => {
  assert.equal(stripWinLongPrefix("  \\\\?\\C:\\Users\\alice\\repo  "), "C:\\Users\\alice\\repo");
  assert.equal(stripWinLongPrefix("\\\\?\\UNC\\srv\\share\\dir"), "\\\\srv\\share\\dir");
  assert.equal(stripWinLongPrefix("\\\\?\\UNC\\srv\\share\\dir", { uncStyle: "posix" }), "//srv\\share\\dir");
  assert.equal(stripWinLongPrefix("//?/UNC/srv/share/dir"), "//srv/share/dir");
  assert.equal(stripWinLongPrefix("//?/UNC/srv/share/dir", { uncStyle: "native" }), "\\\\srv/share/dir");
  assert.equal(stripWinPrefix(" \\\\?\\C:\\x"), " \\\\?\\C:\\x");
  assert.equal(stripWinPrefix("\\\\?\\C:\\x"), "C:\\x");

  assert.equal(normPath("C:\\Users\\alice\\proj"), "C:/Users/alice/proj");
  assert.equal(pathBase("C:\\a\\b\\file.md\\"), "file.md");
  assert.equal(isAbsPath("/tmp/a"), true);
  assert.equal(isAbsPath("C:\\work\\proj"), true);
  assert.equal(isAbsPath("\\\\server\\share\\dir"), true);
  assert.equal(isAbsPath("relative/path"), false);

  assert.equal(expandHome("~/notes", "/Users/a"), "/Users/a/notes");
  assert.equal(expandHome("~\\notes", "C:\\Users\\a"), "C:\\Users\\a\\notes");
  assert.equal(expandHome("~", "/Users/a"), "/Users/a");
  assert.equal(expandHome("/abs/path", "/Users/a"), "/abs/path");

  const encodedUrl = toFileUrl("/tmp/dir with space/笔记 #1?.md");
  assert.ok(encodedUrl.startsWith("file:///"));
  assert.ok(encodedUrl.includes("%20"));
  assert.ok(encodedUrl.includes("%23"));
  assert.ok(encodedUrl.includes("%3F"));

  assert.equal(
    osUserDataDir({ homeDir: "/Users/a", platform: "darwin", env: {} }),
    path.join("/Users/a", "Library", "Application Support"),
  );
  assert.equal(
    osUserDataDir({ homeDir: "/home/a", platform: "win32", env: { APPDATA: "/win/roaming" } }),
    "/win/roaming",
  );
  assert.equal(
    osUserDataDir({ homeDir: "C:\\Users\\a", platform: "win32", env: {}, join: path.win32.join }),
    "C:\\Users\\a\\AppData\\Roaming",
  );
  assert.equal(
    osLocalAppDataDir({ homeDir: "C:\\Users\\a", platform: "win32", env: {}, join: path.win32.join }),
    "C:\\Users\\a\\AppData\\Local",
  );
  assert.equal(
    osUserDataDir({ homeDir: "/home/a", platform: "win32", env: {} }),
    path.join("/home/a", "AppData", "Roaming"),
  );
  assert.equal(
    osUserDataDir({ homeDir: "/home/a", platform: "linux", env: { XDG_CONFIG_HOME: "/xdg/cfg" } }),
    "/xdg/cfg",
  );
  assert.equal(
    osLocalAppDataDir({ homeDir: "/home/a", platform: "win32", env: {} }),
    path.join("/home/a", "AppData", "Local"),
  );
  assert.equal(
    osCacheDir({ homeDir: "/Users/a", platform: "darwin", env: {} }),
    path.join("/Users/a", "Library", "Caches"),
  );
  assert.equal(
    osCacheDir({ homeDir: "/home/a", platform: "linux", env: { XDG_CACHE_HOME: "/xdg/cache" } }),
    "/xdg/cache",
  );

  assert.equal(
    agentDeckHomeDir({ env: {} }),
    path.join(os.homedir(), ".agent-deck"),
  );
  assert.equal(
    agentDeckHomeDir({ env: { AGENT_DECK_HOME: "~/custom-ad" } }),
    path.resolve(path.join(os.homedir(), "custom-ad")),
  );
  assert.equal(
    agentDeckHomeDir({ homeDir: "/tmp/isolated-home", env: { AGENT_DECK_HOME: "/should/not/leak" } }),
    path.join("/tmp/isolated-home", ".agent-deck"),
  );

  const macQoder = qoderDesktopDbPaths({ homeDir: "/Users/a", platform: "darwin", env: {} });
  assert.deepEqual(macQoder, [path.join("/Users/a", "Library", "Application Support", "com.qoder.app.stable", "main.sqlite")]);
  const winQoder = qoderDesktopDbPaths({ homeDir: "/h", platform: "win32", env: { APPDATA: "/win/roaming" } });
  assert.ok(winQoder.some((p) => p.endsWith(path.join("Qoder", "main.sqlite"))));
  const linuxQoder = qoderDesktopDbPaths({ homeDir: "/home/a", platform: "linux", env: { XDG_CONFIG_HOME: "/xdg/cfg" } });
  assert.ok(linuxQoder.some((p) => p.startsWith(path.join("/xdg/cfg"))));
});

test("host-bridge delegates to app.hostBridge overrides and resolves vault configDir/basePath", async () => {
  const calls = [];
  const fakeApp = {
    isDesktopHost: true,
    vault: {
      configDir: "/.outline-journal/",
      adapter: { getBasePath: () => "/vault/root" },
    },
    hostBridge: {
      openPath: (p) => { calls.push(["openPath", p]); return true; },
      openExternal: (u) => { calls.push(["openExternal", u]); return true; },
      writeClipboard: (t) => { calls.push(["clipboard", t]); },
      pickFolder: async ({ defaultPath }) => { calls.push(["pickFolder", defaultPath]); return "/picked/dir/"; },
      showSaveDialog: async (opts) => { calls.push(["saveDialog", opts.title]); return { canceled: false, filePath: "/out/a.md" }; },
    },
  };

  assert.equal(isDesktopHost(fakeApp), true);
  assert.equal(isDesktopHost({}), false);
  assert.equal(hostManagesPluginUpdates({ hostBridge: { managesPluginUpdates: true } }), true);
  assert.equal(hostManagesPluginUpdates({ hostBridge: { managesPluginUpdates: false } }), false);
  assert.equal(hostManagesPluginUpdates({ hostBridge: { managesPluginUpdates: "yes" } }), false);
  assert.equal(hostManagesPluginUpdates({}), false);
  assert.equal(hostManagesPluginUpdates(null), false);
  assert.equal(vaultConfigDir(fakeApp), ".outline-journal");
  assert.equal(vaultConfigDir({}), ".obsidian");
  assert.equal(vaultBasePath(fakeApp), "/vault/root");

  assert.equal(openLocalPath("/tmp/project", { app: fakeApp }), true);
  assert.equal(writeClipboard("hello", { app: fakeApp }), true);
  assert.equal(canPickNativeFolder({ app: fakeApp }), true);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hb-"));
  try {
    const picked = await pickNativeFolder(tmpDir, {
      app: fakeApp,
      normalize: (p) => String(p || "").replace(/\/+$/, ""),
      exists: (p) => fs.existsSync(p),
    });
    assert.equal(picked, "/picked/dir");
    const saved = await showSaveDialog({ title: "Save Test" }, { app: fakeApp });
    assert.deepEqual(saved, { canceled: false, filePath: "/out/a.md" });
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  assert.deepEqual(calls, [
    ["openPath", process.platform === "win32" ? "\\tmp\\project" : "/tmp/project"],
    ["clipboard", "hello"],
    ["pickFolder", tmpDir],
    ["saveDialog", "Save Test"],
  ]);
});

test("MenuBarBridge yields when app.isDesktopHost is true or local tracking is disabled on darwin", async () => {
  const { MenuBarBridge } = await loadPluginBundle("export * from './src/menubar/menubar.js';", {
    define: { "process.platform": '"darwin"' },
    extraStubs: {
      "../menubar.swift": 'export default "swift";',
      "../plugin/agent-assets.js": "export function agentImageBuffer(){ return null; }",
    },
  });
  const desktopHostBridge = new MenuBarBridge({
    app: { isDesktopHost: true },
    settings: { showMenuBar: true },
    isLocalTrackingEnabled: () => true,
  });
  assert.equal(desktopHostBridge.enabled, false);

  const disabledTrackingBridge = new MenuBarBridge({
    app: { isDesktopHost: false },
    settings: { showMenuBar: true },
    isLocalTrackingEnabled: () => false,
  });
  assert.equal(disabledTrackingBridge.enabled, false);

  const normalBridge = new MenuBarBridge({
    app: { isDesktopHost: false },
    settings: { showMenuBar: true },
    isLocalTrackingEnabled: () => true,
  });
  assert.equal(normalBridge.enabled, true);
});

test("client-bridge snapshot dedupe, atomic write, command inbox, subscribe, and job filtering", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cb-"));
  try {
    let savedCount = 0;
    let refreshedCount = 0;
    let tracking = true;
    const pinned = new Set();
    const runnerMap = new Map([["job-live", {}]]);

    const fakePlugin = {
      manifest: { version: "1.13.40" },
      vaultPath: "/vault/demo",
      app: { vault: { getName: () => "DemoVault", configDir: ".outline-journal" } },
      settings: {
        dayCutoff: 4,
        ui: { nowGroupBy: "project" },
        menuBarPinnedSids: [],
      },
      delegator: { runners: runnerMap },
      jobs: {
        "job-live": { id: "job-live", sessionId: "ses-live", agent: "codex", state: "running", path: "日记/2026-11-28.md", line: 12, blockId: "ad-1", name: "Live job", cwd: "/proj/a", startedAt: 1000 },
        "job-stale": { id: "job-stale", sessionId: "ses-stale", agent: "claude", state: "running", path: "日记/2026-11-28.md", line: 20, blockId: "ad-2", name: "Restart leftover", cwd: "/proj/a", startedAt: 900 },
      },
      isLocalTrackingEnabled: () => tracking,
      setLocalTrackingEnabled: (v) => { tracking = Boolean(v); return tracking; },
      liveSessions: () => [
        { sid: "ses-live", agent: "codex", state: "run", title: "Live job", cwd: "/proj/a", lastAt: 2000, job: { path: "日记/2026-11-28.md", line: 12, blockId: "ad-1" } },
      ],
      setMenuBarSessionPinned: (sid, want) => {
        if (want) pinned.add(sid); else pinned.delete(sid);
        fakePlugin.settings.menuBarPinnedSids = [...pinned];
        return true;
      },
      saveSettings: () => { savedCount += 1; },
      refreshUI: () => { refreshedCount += 1; },
      buildMenuBarState: () => ({
        updatedAt: Date.now(),
        short: "1 在跑",
        sessions: [{
          sid: "ses-live",
          agent: "codex",
          path: "日记/2026-11-28.md",
          line: 12,
          blockId: "ad-1",
          cwd: "/proj/a",
          lastAt: 2000,
        }],
      }),
    };

    const bridge = createClientBridge(fakePlugin, { homeDir: tmpDir });
    assert.equal(bridge.schemaVersion, CLIENT_BRIDGE_SCHEMA_VERSION);
    assert.equal(bridge.dataDir(), path.join(tmpDir, ".agent-deck"));
    assert.equal(bridge.cacheDir(), path.join(tmpDir, ".agent-deck", "index"));
    assert.equal(bridge.inboxDir(), path.join(tmpDir, ".agent-deck", "cmds"));

    // Zombie job without active runner must NOT report as running
    const sessions = buildClientSessions(fakePlugin);
    const liveEntry = sessions.find((s) => s.sid === "ses-live");
    const staleEntry = sessions.find((s) => s.sid === "ses-stale");
    assert.equal(liveEntry.liveState, "run");
    assert.equal(liveEntry._liveEphemeral, true);
    assert.equal(liveEntry.path, "日记/2026-11-28.md");
    assert.equal(liveEntry.line, 12);
    assert.equal(staleEntry.liveState, "idle");
    assert.equal(staleEntry.state, "idle");
    assert.equal(staleEntry._liveEphemeral, false);

    // Snapshot stability when includeLive === false
    const stableA = bridge.snapshot({ includeLive: false });
    const stableB = bridge.snapshot({ includeLive: false });
    assert.equal("updatedAt" in stableA, false);
    assert.equal("generatedAt" in stableA, false);
    assert.equal(stableA.schemaVersion, 1);
    assert.equal(stableA.configDir, ".outline-journal");
    assert.equal(stableA.vault, "DemoVault");
    assert.deepEqual(stableA, stableB);

    const liveSnap = bridge.snapshot({ includeLive: true });
    assert.equal(typeof liveSnap.generatedAt, "number");
    assert.equal(typeof liveSnap.updatedAt, "number");

    // Atomic snapshot write deduplicates identical payload
    const firstWrite = bridge.writeSnapshot();
    const secondWrite = bridge.writeSnapshot();
    assert.equal(firstWrite.written, true);
    assert.equal(secondWrite.written, false);

    // Subscribe & fault-isolated notify
    const seen = [];
    const off = bridge.subscribe((snap) => seen.push(snap.short));
    bridge.subscribe(() => { throw new Error("boom listener"); });
    const prevErr = console.error;
    console.error = () => {};
    try {
      bridge.notify();
      assert.deepEqual(seen, ["1 在跑"]);
      off();
      bridge.notify();
      assert.deepEqual(seen, ["1 在跑"]);
    } finally {
      console.error = prevErr;
    }

    // Commands & inbox dir draining
    assert.equal(applyClientCommand(fakePlugin, { action: "unknown" }).ok, false);
    assert.equal(applyClientCommand(fakePlugin, { action: "setNowGroupBy", mode: "bad" }).ok, false);
    assert.equal(applyClientCommand(fakePlugin, { action: "setNowGroupBy", mode: "status" }).changed, true);
    assert.equal(fakePlugin.settings.ui.nowGroupBy, "status");
    assert.equal(savedCount, 1);
    assert.equal(refreshedCount, 1);

    const cmdDir = bridge.inboxDir();
    fs.mkdirSync(cmdDir, { recursive: true });
    fs.writeFileSync(path.join(cmdDir, "01.json"), JSON.stringify({ action: "togglePin", sid: "ses-live", pinned: true }));
    fs.writeFileSync(path.join(cmdDir, "02.json"), JSON.stringify({ action: "setLocalTracking", enabled: false }));
    assert.equal(drainCommandDir(cmdDir, fakePlugin), true);
    assert.deepEqual(fakePlugin.settings.menuBarPinnedSids, ["ses-live"]);
    assert.equal(tracking, false);
    assert.equal(fs.readdirSync(cmdDir).length, 0);
    assert.equal(applyClientCommand(fakePlugin, { action: "scan" }).reason, "local-tracking-disabled");
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("AgentDeckPlugin exposes plugin.api v1, clientBridge, and native localTracking control", { timeout: 15000 }, async () => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { AgentDeckPlugin } = await loadPluginBundle("export { default as AgentDeckPlugin } from './src/main.js';");

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-plugin-api-"));
  const hadWindow = Object.hasOwn(globalThis, "window");
  const prevWindow = globalThis.window;
  globalThis.window = { setTimeout, clearTimeout, setInterval, clearInterval };
  let loaded = false;
  const plugin = new AgentDeckPlugin();
  try {
    let trackingListener = null;
    const layouts = [];
    plugin.app = {
      isDesktopHost: true,
      localTracking: {
        isEnabled: () => false,
        onChange: (fn) => {
          trackingListener = fn;
          return () => { trackingListener = null; };
        },
      },
      vault: {
        configDir: ".outline-journal",
        getName: () => "HostVault",
        adapter: { getBasePath: () => tmpDir },
        on() {},
      },
      workspace: { onLayoutReady(fn) { layouts.push(fn); }, on() {} },
    };
    plugin.manifest = { id: "agent-deck", version: "1.13.40" };
    plugin.loadData = async () => ({ showMenuBar: false, importNautilus: false, agents: {} });
    plugin.saveData = async () => {};
    plugin.setupRibbon = () => {};
    plugin.refreshUI = () => {};

    await plugin.onload();
    loaded = true;
    plugin.delegator = { delegate: async () => ({ ok: true }) };
    layouts[0]?.();
    await plugin._usageReady;
    assert.ok(plugin.clientBridge);
    assert.equal(plugin.clientBridge.schemaVersion, 1);
    assert.ok(plugin.api);
    assert.equal(plugin.api.version, PLUGIN_API_VERSION);
    for (const key of [
      "taskMention",
      "mentionOptions",
      "stripTaskMention",
      "mentionSuggestions",
      "aiRecordGroups",
      "makeBlockId",
      "readableSlug",
      "delegate",
      "getSessions",
      "getSnapshot",
      "applyCommand",
      "subscribe",
      "isLocalTrackingEnabled",
      "setLocalTrackingEnabled",
      "clientBridge",
    ]) {
      assert.notEqual(plugin.api[key], undefined, `plugin.api must expose ${key}`);
    }

    assert.equal(plugin.isLocalTrackingEnabled(), false);
    assert.equal(plugin.manifestDir, ".outline-journal/plugins/agent-deck");
    const snap = plugin.clientBridge.snapshot({ includeLive: false });
    assert.equal(typeof snap.today, "string");
    assert.ok(snap.today.length > 0);
    const scanWhenDisabled = await plugin.scanNow(false);
    assert.deepEqual(scanWhenDisabled, { files: 0, days: 0 });
    assert.deepEqual(await plugin.api.delegate({ text: "hello" }), { ok: true });

    // Host flips localTracking on, then off: persisted store.days must survive on disk and reload on re-enable
    const usageFile = path.join(tmpDir, "usage.json");
    fs.writeFileSync(usageFile, JSON.stringify({ version: 1, summary: 0, days: { "2026_11_01": { wall: 42 } }, imported: {} }));
    plugin.usageFile = usageFile;
    plugin.store.file = usageFile;

    let cacheLoadCalls = 0;
    plugin.usage.loadCache = async () => { cacheLoadCalls += 1; return false; };
    const restoreTracking = async () => {
      const ready = Promise.withResolvers();
      plugin.scanNow = async () => {
        ready.resolve();
        return { files: 1, days: 1 };
      };
      trackingListener(true);
      await ready.promise;
    };
    await restoreTracking();
    assert.equal(plugin.isLocalTrackingEnabled(), true);
    assert.equal(cacheLoadCalls, 1);
    assert.deepEqual(plugin.store.days["2026_11_01"], { wall: 42 });

    // Queue a pending save, then immediately disable tracking: cleared days must NOT overwrite usage.json
    plugin.store.dirty = true;
    plugin.store.queueSave();
    await plugin.setLocalTrackingEnabled(false);
    assert.equal(plugin.isLocalTrackingEnabled(), false);
    plugin.store.saveSync();
    await plugin.store.save();
    const persistedAfterDisable = JSON.parse(fs.readFileSync(usageFile, "utf8"));
    assert.deepEqual(persistedAfterDisable.days["2026_11_01"], { wall: 42 });

    // Re-enabling restores persisted days before scanning
    await restoreTracking();
    assert.deepEqual(plugin.store.days["2026_11_01"], { wall: 42 });

    plugin.onunload();
    loaded = false;
    for (const fn of plugin.cleanups) fn();
    assert.equal(trackingListener, null);
  } finally {
    if (loaded) {
      plugin.onunload();
      for (const fn of plugin.cleanups) fn();
    }
    if (hadWindow) globalThis.window = prevWindow;
    else delete globalThis.window;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("renameWithRetrySync retries transient EPERM/EBUSY and preserves destination when locked", () => {
  let attempts = 0;
  renameWithRetrySync("a", "b", {
    maxRetries: 3,
    delayMs: 1,
    sleepSync: () => {},
    renameSync: () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error("busy");
        err.code = "EBUSY";
        throw err;
      }
    },
  });
  assert.equal(attempts, 3);

  let lockAttempts = 0;
  assert.throws(() => renameWithRetrySync("src.tmp", "dst.json", {
    maxRetries: 2,
    delayMs: 1,
    sleepSync: () => {},
    renameSync: () => {
      lockAttempts += 1;
      const err = new Error("locked");
      err.code = "EPERM";
      throw err;
    },
  }), { code: "EPERM" });
  assert.equal(lockAttempts, 3);

  assert.throws(() => renameWithRetrySync("x", "y", {
    maxRetries: 2,
    sleepSync: () => {},
    renameSync: () => {
      const err = new Error("missing");
      err.code = "ENOENT";
      throw err;
    },
  }), { code: "ENOENT" });
});

test("writeAtomicSync and rmTempDirSync manage files safely without leaving temp debris", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-atomic-"));
  try {
    const txtFile = path.join(dir, "nested", "data.json");
    writeAtomicSync(txtFile, "{\"ok\":true}\n");
    assert.equal(fs.readFileSync(txtFile, "utf8"), "{\"ok\":true}\n");

    const binFile = path.join(dir, "nested", "data.bin");
    const buf = Buffer.from([1, 2, 3, 255]);
    writeAtomicSync(binFile, buf);
    assert.deepEqual(fs.readFileSync(binFile), buf);

    const files = fs.readdirSync(path.join(dir, "nested"));
    assert.deepEqual(files.sort(), ["data.bin", "data.json"]);

    const tempSub = path.join(dir, "scratch-tmp");
    fs.mkdirSync(tempSub, { recursive: true });
    fs.writeFileSync(path.join(tempSub, "a.txt"), "hi");
    rmTempDirSync(tempSub);
    assert.equal(fs.existsSync(tempSub), false);
    rmTempDirSync("", {});
    rmTempDirSync(path.join(dir, "locked"), {
      fsMod: { rmSync() { throw new Error("EPERM"); } },
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("quoteHookArg preserves Windows backslashes and POSIX shell escapes", () => {
  assert.equal(
    quoteHookArg("C:\\Users\\alice\\.agent-deck\\cursor-hook.mjs", "win32"),
    '"C:\\Users\\alice\\.agent-deck\\cursor-hook.mjs"',
  );
  assert.equal(
    quoteHookArg('C:\\My Docs\\say "hi"\\', "win32"),
    '"C:\\My Docs\\say \\"hi\\"\\\\"',
  );
  assert.equal(
    quoteHookArg('/Users/alice/$HOME/`test`/"a"', "darwin"),
    '"/Users/alice/\\$HOME/\\`test\\`/\\"a\\""',
  );
});

test("resolveNodeBinary, installCursorHooks, installTraeHooks, and running checks work on simulated win32", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-win-hooks-"));
  try {
    const fakeHome = path.join(dir, "home");
    const nvmDir = path.join(dir, "nvm-win");
    const scoopDir = path.join(fakeHome, "scoop", "shims");
    fs.mkdirSync(nvmDir, { recursive: true });
    fs.mkdirSync(scoopDir, { recursive: true });
    const nvmNode = path.join(nvmDir, "node.exe");
    const scoopNode = path.join(scoopDir, "node.exe");
    fs.writeFileSync(nvmNode, "");
    fs.writeFileSync(scoopNode, "");

    assert.equal(
      resolveNodeBinary({
        homeDir: fakeHome,
        platform: "win32",
        execPath: "C:\\Program Files\\Obsidian\\Obsidian.exe",
        env: { PATH: "", NVM_SYMLINK: nvmDir },
      }),
      nvmNode,
    );
    assert.equal(
      findNodeBinary(fakeHome, {
        platform: "win32",
        execPath: "Obsidian.exe",
        env: { PATH: "" },
      }),
      scoopNode,
    );

    const cursorRes = installCursorHooks({
      homeDir: fakeHome,
      platform: "win32",
      execPath: "Obsidian.exe",
      env: { PATH: "", NVM_SYMLINK: nvmDir },
    });
    const cursorCfg = JSON.parse(fs.readFileSync(cursorRes.hooksPath, "utf8"));
    const cursorCmd = cursorCfg.hooks.sessionStart[0].command;
    assert.ok(cursorCmd.startsWith(`"${nvmNode}" `));
    assert.ok(!cursorCmd.includes("\\\\"), `win32 hook command must not double backslashes: ${cursorCmd}`);
    assert.equal(cursorHooksStatus({ homeDir: fakeHome, platform: "win32" }).outdated, false);

    // Corrupted legacy Windows backslash hooks mark status outdated and self-heal on reinstall
    assert.equal(hasCorruptedWinHookPath('"C:\\\\Users\\\\a\\\\cursor-hook.mjs" stop', "win32"), true);
    assert.equal(hasCorruptedWinHookPath('"C:\\Users\\a\\cursor-hook.mjs" stop', "win32"), false);
    cursorCfg.hooks.sessionStart[0].command = '"C:\\\\Program Files\\\\nodejs\\\\node.exe" "C:\\\\Users\\\\a\\\\.agent-deck\\\\hooks\\\\cursor-hook.mjs" sessionStart';
    fs.writeFileSync(cursorRes.hooksPath, JSON.stringify(cursorCfg, null, 2));
    assert.equal(cursorHooksStatus({ homeDir: fakeHome, platform: "win32" }).outdated, true);
    installCursorHooks({ homeDir: fakeHome, platform: "win32", nodePath: nvmNode });
    assert.equal(cursorHooksStatus({ homeDir: fakeHome, platform: "win32" }).outdated, false);

    const traeRes = installTraeHooks({
      homeDir: fakeHome,
      platform: "win32",
      execPath: "Obsidian.exe",
      env: { PATH: "", NVM_SYMLINK: nvmDir },
    });
    const traeCfg = JSON.parse(fs.readFileSync(traeRes.hooksPath, "utf8"));
    const traeCmd = traeCfg.hooks.SessionStart[0].hooks[0].command;
    assert.ok(traeCmd.startsWith(`"${nvmNode}" `));
    assert.ok(!traeCmd.includes("\\\\"), `win32 hook command must not double backslashes: ${traeCmd}`);
    assert.equal(traeHooksStatus({ homeDir: fakeHome, platform: "win32" }).outdated, false);

    traeCfg.hooks.SessionStart[0].hooks[0].command = '"C:\\\\Program Files\\\\nodejs\\\\node.exe" "C:\\\\Users\\\\a\\\\.agent-deck\\\\hooks\\\\trae-hook.mjs" SessionStart';
    fs.writeFileSync(traeRes.hooksPath, JSON.stringify(traeCfg, null, 2));
    assert.equal(traeHooksStatus({ homeDir: fakeHome, platform: "win32" }).outdated, true);
    installTraeHooks({ homeDir: fakeHome, platform: "win32", nodePath: nvmNode });
    assert.equal(traeHooksStatus({ homeDir: fakeHome, platform: "win32" }).outdated, false);

    // Default AGENT_DECK_HOME keeps hook installer, hook execution, and watcher aligned
    const prevAdHome = process.env.AGENT_DECK_HOME;
    const prevHome = process.env.HOME;
    const prevUserProfile = process.env.USERPROFILE;
    const prevCursorDirEnv = process.env.AGENT_DECK_CURSOR_EVENTS_DIR;
    const prevTraeDirEnv = process.env.AGENT_DECK_TRAE_EVENTS_DIR;
    const adOverride = path.join(dir, "ad-override");
    const harnessHome = path.join(dir, "harness-home");
    fs.mkdirSync(harnessHome, { recursive: true });
    process.env.AGENT_DECK_HOME = adOverride;
    process.env.HOME = harnessHome;
    if (process.platform === "win32") process.env.USERPROFILE = harnessHome;
    delete process.env.AGENT_DECK_CURSOR_EVENTS_DIR;
    delete process.env.AGENT_DECK_TRAE_EVENTS_DIR;
    try {
      const cDefault = installCursorHooks({ nodePath: process.execPath });
      const tDefault = installTraeHooks({ nodePath: process.execPath });
      assert.equal(cDefault.eventsDir, cursorEventsDir());
      assert.equal(tDefault.eventsDir, traeEventsDir());
      assert.equal(cDefault.hooksPath, cursorHooksJsonPath(harnessHome));

      // Execute generated hook script even without AGENT_DECK_HOME in hook env
      const hookEnv = { ...process.env, HOME: harnessHome };
      delete hookEnv.AGENT_DECK_HOME;
      execFileSync(process.execPath, [cDefault.scriptPath, "sessionStart"], {
        input: JSON.stringify({ conversation_id: "cur-sid-1" }),
        env: hookEnv,
        encoding: "utf8",
      });
      execFileSync(process.execPath, [tDefault.scriptPath, "SessionStart"], {
        input: JSON.stringify({ session_id: "trae-sid-1" }),
        env: hookEnv,
        encoding: "utf8",
      });
      assert.ok(fs.existsSync(path.join(cDefault.eventsDir, "cur-sid-1.jsonl")));
      assert.ok(fs.existsSync(path.join(tDefault.eventsDir, "trae-sid-1.jsonl")));
      uninstallCursorHooks();
      uninstallTraeHooks();
    } finally {
      if (prevAdHome === undefined) delete process.env.AGENT_DECK_HOME;
      else process.env.AGENT_DECK_HOME = prevAdHome;
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
      if (prevUserProfile === undefined) delete process.env.USERPROFILE;
      else process.env.USERPROFILE = prevUserProfile;
      if (prevCursorDirEnv === undefined) delete process.env.AGENT_DECK_CURSOR_EVENTS_DIR;
      else process.env.AGENT_DECK_CURSOR_EVENTS_DIR = prevCursorDirEnv;
      if (prevTraeDirEnv === undefined) delete process.env.AGENT_DECK_TRAE_EVENTS_DIR;
      else process.env.AGENT_DECK_TRAE_EVENTS_DIR = prevTraeDirEnv;
    }

    let cursorOpts = null;
    await isCursorRunning({
      platform: "win32",
      exec: (_cmd, _args, opts, cb) => { cursorOpts = opts; cb(null, '"Cursor.exe","1"\r\n'); },
    });
    assert.equal(cursorOpts?.windowsHide, true);

    let traeOpts = null;
    await isTraeRunning({
      platform: "win32",
      exec: (_cmd, _args, opts, cb) => { traeOpts = opts; cb(null, '"Trae.exe","1"\r\n'); },
    });
    assert.equal(traeOpts?.windowsHide, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("execCli, isTestRuntime, uniqResolved, and win32 CLI PATH discovery behave deterministically", async () => {
  const okRes = await execCli(process.execPath, ["-e", "process.stdout.write('ok-out'); process.stderr.write('ok-err');"]);
  assert.equal(okRes.ok, true);
  assert.equal(okRes.code, 0);
  assert.equal(okRes.stdout, "ok-out");
  assert.equal(okRes.stderr, "ok-err");

  const missRes = await execCli("/definitely/missing/agent-deck-binary-xyz", []);
  assert.equal(missRes.ok, false);
  assert.ok(missRes.error);

  const toRes = await execCli(process.execPath, ["-e", "setTimeout(() => {}, 5000)"], { timeout: 60 });
  assert.equal(toRes.ok, false);
  assert.equal(toRes.timedOut, true);

  // SIGTERM-ignoring child must still resolve within bounded escalation
  if (process.platform !== "win32") {
    const trapRes = await execCli(
      process.execPath,
      ["-e", "process.on('SIGTERM', () => {}); process.stdout.write('trapped'); setTimeout(() => {}, 10000);"],
      { timeout: 60 },
    );
    assert.equal(trapRes.ok, false);
    assert.equal(trapRes.timedOut, true);
  }

  assert.equal(isTestRuntime(), true);
  assert.deepEqual(
    uniqResolved(["  /tmp/alpha  ", "/tmp/beta/../alpha", "", "/tmp/gamma"]),
    [path.resolve("/tmp/alpha"), path.resolve("/tmp/gamma")],
  );

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-win-path-"));
  try {
    const fakeHome = path.join(dir, "home");
    const appData = path.join(dir, "roaming");
    const npmDir = path.join(appData, "npm");
    const scoopDir = path.join(fakeHome, "scoop", "shims");
    fs.mkdirSync(npmDir, { recursive: true });
    fs.mkdirSync(scoopDir, { recursive: true });
    const agyCmd = path.join(npmDir, "agy.cmd");
    const codexExe = path.join(scoopDir, "codex.exe");
    fs.writeFileSync(agyCmd, "@echo off\r\n");
    fs.writeFileSync(codexExe, "");

    const env = { PATH: `"${npmDir}"`, APPDATA: appData, PATHEXT: ".com;.exe;.bat;.cmd" };
    const entries = expandedPathEntries(env.PATH, fakeHome, { platform: "win32", env });
    assert.ok(entries.includes(scoopDir));
    assert.equal(findInPathDirs("agy", entries, { platform: "win32", env }), agyCmd);
    assert.equal(findInPathDirs("codex", entries, { platform: "win32", env }), codexExe);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("cleanEnv and normalizeEnvPath handle Windows Path/PATH case variants without dropping system PATH", () => {
  const fakeHome = "C:\\Users\\demo";
  const sysDir = "C:\\Windows\\System32";
  const psDir = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\";
  const appData = "C:\\Users\\demo\\AppData\\Roaming";

  // 1. Windows GUI baseEnv with only mixed-case Path + APPDATA
  const guiRes = cleanEnv({}, {
    baseEnv: { Path: `${sysDir};${psDir}`, APPDATA: appData },
    platform: "win32",
    homeDir: fakeHome,
  });
  assert.deepEqual(Object.keys(guiRes).filter((k) => k.toLowerCase() === "path"), ["PATH"]);
  const guiParts = guiRes.PATH.split(";");
  assert.ok(guiParts.includes(sysDir));
  assert.ok(guiParts.includes(psDir));
  assert.ok(guiParts.includes(path.join(appData, "npm")));
  assert.ok(guiParts.includes(path.join(fakeHome, "scoop", "shims")));

  // 2. extra.PATH must override baseEnv even when baseEnv has ["PATH", "Path"]
  const overrideUpper = cleanEnv(
    { PATH: "C:\\Custom" },
    { baseEnv: { PATH: "C:\\Old1", Path: "C:\\Old2" }, platform: "win32", homeDir: fakeHome },
  );
  assert.deepEqual(Object.keys(overrideUpper).filter((k) => k.toLowerCase() === "path"), ["PATH"]);
  assert.ok(overrideUpper.PATH.startsWith("C:\\Custom"));
  assert.equal(overrideUpper.PATH.includes("C:\\Old1"), false);
  assert.equal(overrideUpper.PATH.includes("C:\\Old2"), false);

  // 3. extra.Path (mixed case) overrides baseEnv.Path
  const overrideMixed = cleanEnv(
    { Path: "C:\\ExtraLower" },
    { baseEnv: { Path: "C:\\Sys" }, platform: "win32", homeDir: fakeHome },
  );
  assert.deepEqual(Object.keys(overrideMixed).filter((k) => k.toLowerCase() === "path"), ["PATH"]);
  assert.ok(overrideMixed.PATH.startsWith("C:\\ExtraLower"));
  assert.equal(overrideMixed.PATH.includes("C:\\Sys"), false);

  // 4. Explicit empty extra.PATH clears baseEnv.Path
  const overrideEmpty = cleanEnv(
    { PATH: "" },
    { baseEnv: { Path: "C:\\Sys" }, platform: "win32", homeDir: fakeHome },
  );
  assert.deepEqual(Object.keys(overrideEmpty).filter((k) => k.toLowerCase() === "path"), ["PATH"]);
  assert.equal(overrideEmpty.PATH.includes("C:\\Sys"), false);

  // 5. normalizeEnvPath + readPathEnv directly on plain Windows env object
  const plainWinEnv = { Path: sysDir };
  const normWin = normalizeEnvPath(plainWinEnv, readPathEnv(plainWinEnv, "win32"), {
    platform: "win32",
    homeDir: fakeHome,
  });
  assert.deepEqual(Object.keys(normWin).filter((k) => k.toLowerCase() === "path"), ["PATH"]);
  const normParts = normWin.PATH.split(";");
  assert.ok(normParts.includes(sysDir));
  assert.ok(normParts.includes(path.join(fakeHome, "scoop", "shims")));

  // 6. Non-Windows preserves Path untouched and uses PATH
  const macRes = cleanEnv({}, {
    baseEnv: { Path: "/unrelated", PATH: "/custom/bin" },
    platform: "darwin",
    homeDir: "/Users/demo",
  });
  assert.equal(macRes.Path, "/unrelated");
  assert.ok(macRes.PATH.split(":").includes("/custom/bin"));
});

test("pathKey, isPathInsideDir, and appendFileWithRetrySync handle Windows prefixes, case folding, traversal, and EBUSY retries", () => {
  assert.equal(
    pathKey("\\\\?\\C:\\Users\\Alice\\Work\\..\\Docs\\", "win32"),
    "c:/users/alice/docs",
  );
  assert.equal(
    pathKey("c:/Users/Alice/Docs/", "win32"),
    "c:/users/alice/docs",
  );
  assert.equal(
    isPathInsideDir("\\\\?\\C:\\Cache\\Host\\file.db", "c:\\cache", { platform: "win32" }),
    true,
  );
  assert.equal(
    isPathInsideDir("C:\\Cache\\..\\Secret\\file.db", "C:\\Cache", { platform: "win32" }),
    false,
  );
  assert.equal(isPathInsideDir("C:\\Cache", "C:\\Cache", { platform: "win32" }), false);
  assert.equal(isPathInsideDir("C:\\Cache", "C:\\Cache", { allowSame: true, platform: "win32" }), true);
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-inside-"));
  try {
    assert.equal(isPathInsideDir(path.join(tmpRoot, "nested", "new-file.jsonl"), tmpRoot), true);
    assert.equal(isPathInsideDir(path.join(tmpRoot, "..notes"), tmpRoot), true);
    assert.equal(isPathInsideDir(path.join(tmpRoot, "..", "outside"), tmpRoot), false);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  let attempts = 0;
  let written = "";
  appendFileWithRetrySync("/tmp/ignored.jsonl", "line\n", {
    maxRetries: 4,
    delayMs: 1,
    sleepSync: () => {},
    appendFileSync: (_p, data) => {
      attempts += 1;
      if (attempts < 3) throw Object.assign(new Error("busy"), { code: "EBUSY" });
      written += data;
    },
  });
  assert.equal(attempts, 3);
  assert.equal(written, "line\n");
});

test("readObsidianTasksStatuses integrates custom status symbols across applyStatusChoice and collectWorklog with safe fallback", async () => {
  assert.equal(await readObsidianTasksStatuses(null), undefined);
  assert.equal(await readObsidianTasksStatuses({ plugins: { plugins: {} } }), undefined);
  assert.equal(
    await readObsidianTasksStatuses({ plugins: { plugins: { "obsidian-tasks-plugin": { loadData: async () => { throw new Error("corrupt"); } } } } }),
    undefined,
  );

  const mockApp = {
    plugins: {
      plugins: {
        "obsidian-tasks-plugin": {
          loadData: async () => ({
            statusSettings: {
              coreStatuses: [
                { symbol: " ", type: "TODO", nextStatusSymbol: "x" },
                { symbol: "x", type: "DONE", nextStatusSymbol: " " },
              ],
              customStatuses: [
                { symbol: "i", type: "IN_PROGRESS", nextStatusSymbol: "v" },
                { symbol: "n", type: "NON_TASK", nextStatusSymbol: "n" },
                { symbol: "v", type: "DONE", nextStatusSymbol: " " },
                { symbol: "bad\n", type: "DONE" },
                { symbol: "i", type: "DONE" }, // duplicate symbol skipped: first wins
              ],
            },
          }),
        },
      },
    },
  };

  const statuses = await readObsidianTasksStatuses(mockApp);
  assert.equal(statuses?.get("i")?.type, "IN_PROGRESS");
  assert.equal(statuses?.get("i")?.nextStatusSymbol, "v");
  assert.equal(statuses?.get("n")?.type, "NON_TASK");
  assert.equal(statuses?.has("bad\n"), false);

  // collectWorklog uses fetched statuses: [n] is skipped, [v] counted done, [i] counted open
  const diaryMd = [
    "- [i] 进行中的 Tasks 自定义任务 📅 2026-12-10 🔁 every week ^t-inprog",
    "- [v] 完成的 Tasks 自定义任务",
    "- [n] 非任务备忘",
  ].join("\n");
  const rows = collectWorklog(diaryMd, { taskStatuses: statuses });
  assert.equal(rows.some((r) => /非任务备忘/.test(r.title)), false, "NON_TASK [n] excluded from worklog");
  assert.equal(rows.find((r) => /进行中的 Tasks/.test(r.title))?.status, "DOING");
  assert.equal(rows.find((r) => /完成的 Tasks/.test(r.title))?.status, "DONE");

  // applyStatusChoice + applyBatchStatusChoice read custom Obsidian Tasks statuses on DONE transition
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { applyStatusChoice, applyBatchStatusChoice } = await loadPluginBundle(
    "export { applyStatusChoice, applyBatchStatusChoice } from './src/ui/keyword/task-status.js';",
  );
  const { cleanCompletedIdentifiers, collectDeferredCleanupIds, DONE_CLEANUP_GRACE_MS } = await import("../src/journal/core.js");
  const t0 = 1_700_000_000_000;
  let noteText = "- [i] 跟进回归 📅 2026-12-10 🔁 every week ^ad-tasks-1\n";
  const plugin = {
    settings: { manualTaskStates: {} },
    usage: { meta: new Map(), archived: new Set(), archivedClaude: new Set(), summary: () => null },
    viewForPath: () => null,
    readNote: async () => noteText,
    saveSettings: async () => {},
    refreshUI() {},
    app: {
      ...mockApp,
      vault: {
        getAbstractFileByPath: () => ({ path: "daily.md" }),
        async process(_f, fn) { noteText = fn(noteText); },
      },
    },
  };
  await applyStatusChoice(plugin, { path: "daily.md", raw: noteText.trimEnd() }, "DONE", { now: t0 });
  assert.equal(noteText.trimEnd(), "- [v] 跟进回归 📅 2026-12-10 🔁 every week ^ad-tasks-1");
  const afterGrace = cleanCompletedIdentifiers(noteText, undefined, null, statuses, {
    deferIds: collectDeferredCleanupIds({ cfg: plugin.settings, now: t0 + DONE_CLEANUP_GRACE_MS + 1000 }),
  });
  assert.equal(afterGrace.trimEnd(), "- [v] 跟进回归 📅 2026-12-10 🔁 every week");

  // When Tasks loadData fails, batch DONE falls back cleanly to standard [x] without throwing
  let fallbackText = "- [ ] 普通复选框任务\n- [i] 失败回退任务\n";
  const makeDoc = (src) => {
    const arr = src.split("\n");
    const starts = [];
    let off = 0;
    for (const l of arr) { starts.push(off); off += l.length + 1; }
    return {
      length: src.length,
      toString: () => src,
      lines: arr.length,
      line(n) { const from = starts[n - 1]; return { number: n, from, to: from + arr[n - 1].length, text: arr[n - 1] }; },
    };
  };
  let doc = makeDoc(fallbackText);
  const fakeEditor = {
    getValue: () => fallbackText,
    transaction({ changes }) {
      for (const c of changes) {
        const ls = fallbackText.split("\n");
        const fromOff = ls.slice(0, c.from.line).reduce((s, l) => s + l.length + 1, 0) + c.from.ch;
        const toOff = ls.slice(0, c.to.line).reduce((s, l) => s + l.length + 1, 0) + c.to.ch;
        fallbackText = fallbackText.slice(0, fromOff) + c.text + fallbackText.slice(toOff);
        doc = makeDoc(fallbackText);
      }
    },
    cm: { state: { get doc() { return doc; } } },
  };
  const fallbackPlugin = {
    settings: { manualTaskStates: {} },
    usage: plugin.usage,
    saveSettings: async () => {},
    refreshUI() {},
    app: {
      plugins: { plugins: { "obsidian-tasks-plugin": { loadData: async () => { throw new Error("read err"); } } } },
    },
  };
  const nChanged = await applyBatchStatusChoice(fallbackPlugin, fakeEditor, [0, 1], "DONE");
  assert.equal(nChanged, 2);
  assert.equal(fallbackText, "- [x] DONE 普通复选框任务\n- [x] 失败回退任务\n");
});

test("Windows Obsidian hardening: isPrimaryMod, winOpenExternalSpec, sanitizeFilename, quoteWinCmdArg, and fs.watch error guard", async () => {
  // 1. Cross-platform modifier detection (Cmd on darwin, Ctrl/Meta on win32/linux)
  assert.equal(isPrimaryMod({ metaKey: true, ctrlKey: false }, "darwin"), true);
  assert.equal(isPrimaryMod({ metaKey: false, ctrlKey: true }, "darwin"), false);
  assert.equal(isPrimaryMod({ metaKey: false, ctrlKey: true }, "win32"), true);
  assert.equal(isPrimaryMod({ metaKey: false, ctrlKey: true }, "linux"), true);
  assert.equal(isPrimaryMod({ metaKey: true, ctrlKey: false }, "win32"), true);
  assert.equal(isPrimaryMod(null, "win32"), false);

  // 2. Windows openExternal / openExternalAsync avoid cmd.exe '&' URL splitting
  const urlWithAmp = "claude://resume?session=abc&cwd=C:\\My Work";
  const spec = winOpenExternalSpec(urlWithAmp, { PATH: "C:\\Windows" });
  assert.equal(spec.file, "powershell.exe");
  assert.equal(spec.options.env.AD_OPEN_URL, urlWithAmp);
  assert.equal(spec.options.windowsHide, true);
  const calls = [];
  const fakeExec = (file, args, opts, cb) => {
    calls.push({ file, args, opts });
    if (typeof opts === "function") opts(null);
    else cb?.(null);
  };
  assert.equal(openExternal(urlWithAmp, { platform: "win32", execFileFn: fakeExec }), true);
  assert.equal(await openExternalAsync(urlWithAmp, { platform: "win32", execFileFn: fakeExec }), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0].file, "powershell.exe");
  assert.equal(calls[0].opts.env.AD_OPEN_URL, urlWithAmp);

  // 2b. hostBridge.openExternal rejection/false falls back to OS launcher
  const fallbackAppReject = { hostBridge: { openExternal: () => Promise.reject(new Error("blocked")) } };
  const fallbackAppFalse = { hostBridge: { openExternal: () => Promise.resolve(false) } };
  assert.equal(openExternal("https://example.com", { app: fallbackAppReject, platform: "darwin", execFileFn: fakeExec }), true);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.length, 3);
  assert.equal(calls[2].file, "/usr/bin/open");
  assert.equal(await openExternalAsync("https://example.com", { app: fallbackAppFalse, platform: "darwin", execFileFn: fakeExec }), true);
  assert.equal(calls.length, 4);
  assert.equal(calls[3].file, "/usr/bin/open");

  // 3. Windows NTFS reserved names, trailing dots/spaces, and control chars
  assert.equal(guardWinReservedFilename("CON"), "CON_");
  assert.equal(guardWinReservedFilename("nul. "), "nul_");
  assert.equal(guardWinReservedFilename("COM1"), "COM1_");
  assert.equal(sanitizeFilename("LPT9.. "), "LPT9_");
  assert.equal(sanitizeFilename("bad\x01:name?. ", { fallback: "x" }), "bad -name-");

  // 4. Windows .cmd/.bat argv quoting preserves trailing backslashes and flattens newlines
  assert.equal(quoteWinCmdArg("C:\\Users\\Alice\\proj\\"), "C:\\Users\\Alice\\proj\\");
  assert.equal(quoteWinCmdArg("C:\\Users\\Alice Smith\\proj\\"), '"C:\\Users\\Alice Smith\\proj\\\\"');
  assert.equal(quoteWinCmdArg('say "hi"'), '"say \\"hi\\""');
  assert.equal(quoteWinCmdArg("line1\r\nline2"), '"line1 line2"');
  assert.equal(quoteWinCmdArg(""), '""');

  // 5. fs.watch async error events on deleted Windows folders never crash the plugin
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { watchAgentDir } = await loadPluginBundle("export { watchAgentDir } from './src/tracking/agent-watchers.js';");
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-watch-err-"));
  try {
    let errHandler = null;
    let closed = false;
    const fakeWatcher = {
      on(ev, fn) { if (ev === "error") errHandler = fn; return this; },
      close() { closed = true; },
    };
    const fakePlugin = { _unloaded: false, settings: {}, app: {} };
    watchAgentDir(fakePlugin, "cursor", tmpDir, "cursor", { watch: () => fakeWatcher });
    assert.equal(typeof errHandler, "function", "attaches async error listener to FSWatcher");
    errHandler(Object.assign(new Error("EPERM"), { code: "EPERM" }));
    assert.equal(closed, true);
    assert.equal(fakePlugin._cursorWatcher, null);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Windows path hardening across CLI args, env Path, stepText, project grouping, workspace inference, and SQLite URIs", () => {
  // #2 splitShellArgs keeps Windows backslashes inside double quotes while still unescaping \"
  assert.deepEqual(
    splitShellArgs('--config "C:\\Users\\Alice\\my config.json" --unc "\\\\server\\share\\dir" --msg "say \\"hi\\""'),
    ["--config", "C:\\Users\\Alice\\my config.json", "--unc", "\\\\server\\share\\dir", "--msg", 'say "hi"'],
  );

  // #11 readEnvPath + resolveNodeBinary / resolveSqliteBinary respect Windows `Path` key
  assert.equal(readEnvPath({ Path: "C:\\Tools;C:\\Node" }, "win32"), "C:\\Tools;C:\\Node");
  const binDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-win-envpath-"));
  try {
    const fakeNode = path.join(binDir, "node.exe");
    const fakeSqlite = path.join(binDir, "sqlite3.exe");
    fs.writeFileSync(fakeNode, "");
    fs.writeFileSync(fakeSqlite, "");
    assert.equal(
      resolveNodeBinary({ homeDir: binDir, platform: "win32", env: { Path: binDir }, execPath: "" }),
      fakeNode,
    );
    resetSqliteBinaryCache();
    assert.equal(
      resolveSqliteBinary({ homeDir: binDir, platform: "win32", env: { Path: binDir } }),
      fakeSqlite,
    );
  } finally {
    resetSqliteBinaryCache();
    fs.rmSync(binDir, { recursive: true, force: true });
  }

  // #1 stepText extracts Windows basename instead of truncating full backslash path
  assert.equal(stepText("edit_file", { TargetFile: "C:\\Users\\Alice\\proj\\src\\app.js" }), "改 app.js");
  assert.equal(stepText("read_file", { AbsolutePath: "D:\\Docs\\notes.md" }), "读 notes.md");

  // #4 buildProjectGroups + recentProjectFolders merge Windows case variants of the same folder
  const groups = buildProjectGroups([
    { sid: "s1", agent: "claude", state: "run", cwd: "C:\\Users\\Alice\\MyApp", lastAt: 1000 },
    { sid: "s2", agent: "codex", state: "idle", cwd: "c:\\users\\alice\\myapp", lastAt: 2000 },
  ]);
  assert.equal(groups.length, 1);
  assert.equal(groups[0].sessions.length, 2);

  const tmpRecent = fs.mkdtempSync(path.join(os.tmpdir(), "ad-recent-case-"));
  try {
    const folderA = path.join(tmpRecent, "App");
    fs.mkdirSync(folderA, { recursive: true });
    const recent = recentProjectFolders(new Map([
      ["s1", { cwd: folderA, lastAt: 100 }],
      ["s2", { cwd: `${folderA}/`, lastAt: 200 }],
    ]));
    assert.equal(recent.length, 1);
    assert.equal(recent[0].lastAt, 200);
    assert.equal(pathKey("C:\\Users\\Alice\\MyApp"), pathKey("c:\\users\\alice\\myapp"));
  } finally {
    fs.rmSync(tmpRecent, { recursive: true, force: true });
  }

  // #5 inferWorkspaceRoot stops at homeDir even when separators/case differ on Windows paths
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-infer-home-"));
  try {
    fs.mkdirSync(path.join(rootDir, ".git"));
    const fakeHome = path.join(rootDir, "Users", "Alice");
    const childFile = path.join(fakeHome, "notes", "todo.md");
    fs.mkdirSync(path.dirname(childFile), { recursive: true });
    fs.writeFileSync(childFile, "");
    assert.equal(inferWorkspaceRoot(childFile, { homeDir: `${fakeHome}/` }), path.join(fakeHome, "notes"));
  } finally {
    fs.rmSync(rootDir, { recursive: true, force: true });
  }
  assert.equal(inferWorkspaceRoot("C:/Users/Alice/sub/a.js", { homeDir: "C:\\Users\\Alice" }), "C:/Users/Alice/sub");

  // #6 toSqliteUriPath strips \\?\ and UNC prefixes cleanly
  assert.equal(
    toSqliteUriPath("\\\\?\\C:\\Users\\Alice\\a #1%2.sqlite"),
    "file:///C:/Users/Alice/a%20%231%252.sqlite?immutable=1",
  );
  assert.equal(
    toSqliteUriPath("\\\\?\\UNC\\srv\\share\\dir\\a #1.sqlite"),
    "file://srv/share/dir/a%20%231.sqlite?immutable=1",
  );
});
