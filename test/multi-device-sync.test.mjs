import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import { DEFAULTS, deepMerge, normalizeLoadedSettings } from "../src/constants.js";
import { openLocalStateDb, RUNTIME_STATE_KEYS, vaultStateKey } from "../src/tracking/local-state-db.js";
import { readPluginConfig } from "../src/context-core/config.js";
import { UsageStore, mergeUsageDayRecords } from "../src/tracking/usage-store.js";
import { cleanCompletedIdentifiers, collectOwnedCleanupIds, makeBlockId } from "../src/journal/core.js";
import { sidebarProjectKey } from "../src/projects/folders.js";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-multi-dev-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
}

test("settings stratification isolates local paths/runtime keys, writes pre-split backup, skips redundant saveData, and projects sharedByName cross-platform", async () => {
  const {
    initLocalStateDb,
    savePluginSettings,
    applyExternalSettingsChange,
  } = await loadPluginBundle("export { initLocalStateDb, savePluginSettings, applyExternalSettingsChange } from './src/plugin/persistence.js';");

  await withTempDir(async (dir) => {
    const vaultPath = path.join(dir, "vault");
    const macDbPath = path.join(dir, "mac-state.sqlite");
    const winDbPath = path.join(dir, "win-state.sqlite");
    fs.mkdirSync(vaultPath, { recursive: true });

    let sharedDisk = {
      pollSeconds: 30,
      projectFolders: { "Agent Deck": "/Users/mac/claude/agent-deck" },
      workLog: { "2026_12_26": { task1: [[10, 20]] } },
      doneCleanupAt: { "local-sid": 1700000000000 },
      menuBarAutoTitles: { s1: { title: "Mac Title" } },
      harnessesDetected: { version: 8, claude: true },
      cliTerminal: "ghostty",
      customTrackingAgents: [{ id: "internal-mac", name: "Internal" }],
      delegate: {
        target: "claude",
        claude: { model: "claude-opus-5-5", effort: "high", path: "/opt/homebrew/bin/claude", cwd: "/Users/mac/work" },
        cursor: { model: "auto", availableModels: [{ id: "auto", label: "Auto" }] },
      },
      dream: {
        enabled: true,
        lastRun: 11111,
        share: { enabled: true, path: "/Users/mac/shared-mem", intervalHours: 24, lastAttempt: 100, lastSuccess: 200, lastError: "boom" },
      },
      ui: {
        sidebarProjects: {
          version: 3,
          folders: ["/Users/mac/manual"],
          journalLinks: [{ source: "/Users/mac/wt", name: "Agent Deck", path: "/Users/mac/claude/agent-deck" }],
          order: { default: ["path:/Users/mac/claude/agent-deck", "project:solo"] },
          details: {
            "path:/Users/mac/claude/agent-deck": {
              priority: "A",
              notePath: "Projects/Agent Deck.md",
              remark: "Shared note",
              refNotes: ["Specs/Arch.md"],
              refFiles: ["/Users/mac/secret-local.pdf"],
              refFolders: ["/Users/mac/local-docs"],
            },
            "project:solo": { priority: "B", remark: "Standalone" },
          },
        },
      },
    };

    const macWrites = [];
    const macPlugin = {
      vaultPath,
      _stateDbPath: macDbPath,
      settings: normalizeLoadedSettings(sharedDisk).settings,
      jobs: {},
      agentEnabled: () => true,
      loadData: async () => JSON.parse(JSON.stringify(sharedDisk)),
      saveData: async (payload) => {
        macWrites.push(payload);
        sharedDisk = JSON.parse(JSON.stringify(payload));
      },
    };
    const macDb = initLocalStateDb(macPlugin, sharedDisk);
    try {
      // Pre-split recovery snapshot exists beside state.sqlite
      const backupFile = path.join(dir, "backups", `data-pre-split-${vaultStateKey(vaultPath)}.json`);
      assert.equal(fs.existsSync(backupFile), true, "one-time pre-split backup should be created");
      assert.equal(macPlugin._needsSharedSave, true, "legacy rawData should trigger one-time shared flush");

      // First save strips local paths & runtime keys and writes sharedByName
      await savePluginSettings(macPlugin);
      assert.equal(macWrites.length, 1);
      assert.equal(Object.hasOwn(sharedDisk, "projectFolders"), false);
      assert.equal(Object.hasOwn(sharedDisk, "cliTerminal"), false);
      assert.equal(Object.hasOwn(sharedDisk, "customTrackingAgents"), false);
      assert.equal(Object.hasOwn(sharedDisk, "doneCleanupAt"), false);
      assert.equal(Object.hasOwn(sharedDisk.delegate.claude, "path"), false);
      assert.equal(Object.hasOwn(sharedDisk.delegate.claude, "cwd"), false);
      assert.equal(Object.hasOwn(sharedDisk.delegate.cursor, "availableModels"), false);
      assert.equal(Object.hasOwn(sharedDisk.dream, "lastRun"), false);
      assert.equal(Object.hasOwn(sharedDisk.dream.share, "path"), false);
      assert.equal(Object.hasOwn(sharedDisk.dream.share, "lastAttempt"), false);
      assert.equal(Object.hasOwn(sharedDisk.dream.share, "lastSuccess"), false);
      assert.equal(Object.hasOwn(sharedDisk.dream.share, "lastError"), false);
      // Reloading clean shared data.json with already-migrated SQLite does not re-trigger _needsSharedSave
      const cleanReload = { vaultPath, _stateDbPath: macDbPath, settings: normalizeLoadedSettings(sharedDisk).settings, jobs: {} };
      const cleanDb = initLocalStateDb(cleanReload, sharedDisk);
      try {
        assert.equal(cleanReload._needsSharedSave, false, "already-split data.json must not request shared rewrite");
        assert.deepEqual(cleanReload.settings.doneCleanupAt, { "local-sid": 1700000000000 });
        assert.deepEqual(cleanReload.settings.delegate.cursor.availableModels, [{ id: "auto", label: "Auto" }]);
        assert.equal(cleanReload.settings.dream.share.lastAttempt, 100);
        assert.equal(cleanReload.settings.dream.share.lastSuccess, 200);
        assert.equal(cleanReload.settings.dream.share.lastError, "boom");
      } finally {
        cleanDb?.close?.();
      }
      for (const k of RUNTIME_STATE_KEYS) {
        assert.equal(Object.hasOwn(sharedDisk, k), false, `shared data.json must omit ${k}`);
      }
      assert.deepEqual(sharedDisk.ui.sidebarProjects.folders, undefined);
      assert.deepEqual(sharedDisk.ui.sidebarProjects.journalLinks, undefined);
      assert.equal(sharedDisk.ui.sidebarProjects.sharedByName["agentdeck"].priority, "A");
      assert.equal(sharedDisk.ui.sidebarProjects.sharedByName["agentdeck"].notePath, "Projects/Agent Deck.md");
      assert.equal(Object.hasOwn(sharedDisk.ui.sidebarProjects.sharedByName["agentdeck"], "refFiles"), false);
      assert.equal(sharedDisk.ui.sidebarProjects.details["project:solo"].priority, "B");

      // Local-only mutations skip redundant saveData writes
      macPlugin.settings.projectFolders["NewLocal"] = "/Users/mac/new-local";
      macPlugin.settings.workLog["2026_12_26"].task2 = [[30, 40]];
      macPlugin.settings.delegate.claude.path = "/custom/claude";
      await savePluginSettings(macPlugin);
      assert.equal(macWrites.length, 1, "local-only changes must not dirty data.json");

      // Device 2 (Windows) loads the synced shared data.json with its own local projectFolders
      const winDb = openLocalStateDb(winDbPath);
      const winVaultKey = vaultStateKey(vaultPath);
      winDb.setLocalConfig(winVaultKey, {
        projectFolders: { "Agent Deck": "D:\\work\\agent-deck" },
        delegateLocalPaths: { claude: { path: "C:\\npm\\claude.cmd" } },
      });
      winDb.close();

      const winPlugin = {
        vaultPath,
        _stateDbPath: winDbPath,
        settings: normalizeLoadedSettings(sharedDisk).settings,
        jobs: {},
        agentEnabled: () => true,
        loadData: async () => JSON.parse(JSON.stringify(sharedDisk)),
        saveData: async (payload) => { sharedDisk = JSON.parse(JSON.stringify(payload)); },
      };
      const winDbOpen = initLocalStateDb(winPlugin, sharedDisk);
      try {
        assert.equal(winPlugin.settings.projectFolders["Agent Deck"], "D:\\work\\agent-deck");
        assert.equal(winPlugin.settings.delegate.claude.path, "C:\\npm\\claude.cmd");
        const winKey = sidebarProjectKey({ cwd: "D:\\work\\agent-deck" });
        assert.equal(winPlugin.settings.ui.sidebarProjects.details[winKey].priority, "A");
        assert.equal(winPlugin.settings.ui.sidebarProjects.details[winKey].notePath, "Projects/Agent Deck.md");
        assert.equal(winPlugin.settings.ui.sidebarProjects.details[winKey].refFiles, undefined);

        // External sync update reloads shared config in place without breaking references or losing local state
        const cfgRef = winPlugin.settings;
        const fakeStore = { cfg: winPlugin.settings };
        const fakeUsage = { cfg: winPlugin.settings };
        winPlugin.settings.jobs = { jWin: { id: "jWin", state: "running" } };
        sharedDisk.pollSeconds = 90;
        sharedDisk.ui.sidebarProjects.sharedByName["agentdeck"].remark = "Updated from Mac";

        const reloaded = await applyExternalSettingsChange(winPlugin);
        assert.equal(reloaded, true);
        assert.equal(winPlugin.settings, cfgRef, "settings object identity must be preserved");
        assert.equal(fakeStore.cfg, winPlugin.settings);
        assert.equal(fakeUsage.cfg, winPlugin.settings);
        assert.equal(winPlugin.settings.pollSeconds, 90);
        assert.equal(winPlugin.settings.projectFolders["Agent Deck"], "D:\\work\\agent-deck");
        assert.equal(winPlugin.settings.delegate.claude.path, "C:\\npm\\claude.cmd");
        assert.equal(winPlugin.settings.ui.sidebarProjects.details[winKey].remark, "Updated from Mac");

        // Self-write echo is ignored
        const noOp = await applyExternalSettingsChange(winPlugin);
        assert.equal(noOp, false);

        // Clearing shared portable fields propagates deletion and survives restart without resurrecting
        winPlugin.settings.ui.sidebarProjects.details[winKey].refFiles = ["C:\\local\\spec.pdf"];
        await savePluginSettings(winPlugin);
        delete sharedDisk.ui.sidebarProjects.sharedByName["agentdeck"].priority;
        delete sharedDisk.ui.sidebarProjects.sharedByName["agentdeck"].remark;
        const clearedReload = await applyExternalSettingsChange(winPlugin);
        assert.equal(clearedReload, true);
        assert.equal(winPlugin.settings.ui.sidebarProjects.details[winKey].priority, undefined);
        assert.equal(winPlugin.settings.ui.sidebarProjects.details[winKey].remark, undefined);
        assert.equal(winPlugin.settings.ui.sidebarProjects.details[winKey].notePath, "Projects/Agent Deck.md");
        assert.deepEqual(winPlugin.settings.ui.sidebarProjects.details[winKey].refFiles, ["C:\\local\\spec.pdf"]);
      } finally {
        winDbOpen.close();
      }

      // Restart Windows plugin with same SQLite DB & synced sharedDisk -> cleared fields must stay deleted
      const winPluginRestart = {
        vaultPath,
        _stateDbPath: winDbPath,
        settings: normalizeLoadedSettings(sharedDisk).settings,
        jobs: {},
        agentEnabled: () => true,
        loadData: async () => JSON.parse(JSON.stringify(sharedDisk)),
        saveData: async (payload) => { sharedDisk = JSON.parse(JSON.stringify(payload)); },
      };
      const winDbRestart = initLocalStateDb(winPluginRestart, sharedDisk);
      try {
        const winKey = sidebarProjectKey({ cwd: "D:\\work\\agent-deck" });
        assert.equal(winPluginRestart.settings.ui.sidebarProjects.details[winKey].priority, undefined, "cleared priority must not resurrect on restart");
        assert.equal(winPluginRestart.settings.ui.sidebarProjects.details[winKey].remark, undefined, "cleared remark must not resurrect on restart");
        assert.equal(winPluginRestart.settings.ui.sidebarProjects.details[winKey].notePath, "Projects/Agent Deck.md");
        assert.deepEqual(winPluginRestart.settings.ui.sidebarProjects.details[winKey].refFiles, ["C:\\local\\spec.pdf"]);
      } finally {
        winDbRestart.close();
      }
    } finally {
      macDb.close();
    }
  });
});

test("context-core readPluginConfig overlays local projectFolders from state.sqlite after split", async () => {
  await withTempDir(async (dir) => {
    const vaultPath = path.join(dir, "vault");
    const pluginDir = path.join(vaultPath, ".obsidian", "plugins", "agent-deck");
    fs.mkdirSync(pluginDir, { recursive: true });
    fs.writeFileSync(path.join(pluginDir, "data.json"), JSON.stringify({ dataDir: "Agent Deck", pollSeconds: 30 }));

    const dbPath = path.join(dir, "state.sqlite");
    const db = openLocalStateDb(dbPath);
    try {
      db.setLocalConfig(vaultStateKey(vaultPath), {
        projectFolders: {
          "Agent Deck": path.join(dir, "agent-deck"),
          "Spiral": path.join(dir, "nautilus-spiral"),
        },
      });
    } finally {
      db.close();
    }

    const cfg = readPluginConfig(vaultPath, { stateDbPath: dbPath });
    assert.equal(cfg.projectFolders["Agent Deck"], path.join(dir, "agent-deck"));
    assert.equal(cfg.projectFolders["Spiral"], path.join(dir, "nautilus-spiral"));

    const rawOnly = readPluginConfig(vaultPath, { stateDbPath: dbPath, skipLocalOverlay: true });
    assert.equal(rawOnly.projectFolders, undefined);
  });
});

test("UsageStore writes per-device shards, merges legacy + peer shards on desktop & mobile, and deduplicates SSH copies with CRDT laws", async () => {
  const dayA = {
    wall: 20,
    agent: 20,
    sessions: 2,
    prompts: 3,
    calls: 5,
    out: 1500,
    fresh: 500,
    cached: 100,
    segs: [[60, 70], [100, 110]],
    models: { "claude-opus": 1000, "gpt-5": 500 },
    by: {
      claude: { wall: 10, agent: 10, out: 1000, fresh: 300, cached: 50, segs: [[60, 70]], calls: 3, prompts: 2, models: { "claude-opus": 1000 }, sessions: 1 },
      codex: { wall: 10, agent: 10, out: 500, fresh: 200, cached: 50, segs: [[100, 110]], calls: 2, prompts: 1, models: { "gpt-5": 500 }, sessions: 1 },
    },
    proj: { RepoA: { min: 20, out: 1500, cwd: "/Users/mac/repoA", agents: { claude: 10, codex: 10 } } },
    list: [
      { sid: "s-shared", agent: "claude", dir: "RepoA", cwd: "/Users/mac/repoA", title: "Local Title", text: "local", min: 10, out: 1000, fresh: 300, cached: 50, turns: 4, segs: [[60, 70]] },
      { sid: "s-mac", agent: "codex", dir: "RepoA", cwd: "/Users/mac/repoA", title: "Mac Only", text: "mac", min: 10, out: 500, fresh: 200, cached: 50, turns: 2, segs: [[100, 110]] },
    ],
  };
  const dayB = {
    wall: 25,
    agent: 25,
    sessions: 2,
    prompts: 4,
    calls: 6,
    out: 2200,
    fresh: 600,
    cached: 200,
    segs: [[65, 75], [200, 215]],
    models: { "claude-opus": 1000, "gemini-3": 1200 },
    by: {
      claude: { wall: 10, agent: 10, out: 1000, fresh: 300, cached: 50, segs: [[65, 75]], calls: 3, prompts: 2, models: { "claude-opus": 1000 }, sessions: 1 },
      antigravity: { wall: 15, agent: 15, out: 1200, fresh: 300, cached: 150, segs: [[200, 215]], calls: 3, prompts: 2, models: { "gemini-3": 1200 }, sessions: 1 },
    },
    proj: { "home:RepoA": { min: 10, out: 1000, agents: { claude: 10 } }, RepoB: { min: 15, out: 1200, agents: { antigravity: 15 } } },
    list: [
      { sid: "s-shared", agent: "claude", dir: "RepoA", cwd: "/home/mac/repoA", remoteHost: "home", title: "SSH Copy", text: "ssh", min: 10, out: 1000, fresh: 300, cached: 50, turns: 4, segs: [[65, 75]] },
      { sid: "s-win", agent: "antigravity", dir: "RepoB", cwd: "D:\\work\\repoB", title: "Win Only", text: "win", min: 15, out: 1200, fresh: 300, cached: 150, turns: 3, segs: [[200, 215]] },
    ],
  };
  const dayC = {
    wall: 5,
    agent: 5,
    sessions: 1,
    prompts: 1,
    calls: 1,
    out: 300,
    fresh: 100,
    cached: 0,
    segs: [[300, 305]],
    models: { "gpt-5": 300 },
    by: { codex: { wall: 5, agent: 5, out: 300, fresh: 100, cached: 0, segs: [[300, 305]], calls: 1, prompts: 1, models: { "gpt-5": 300 }, sessions: 1 } },
    proj: { RepoC: { min: 5, out: 300, agents: { codex: 5 } } },
    list: [
      { sid: "s-laptop", agent: "codex", dir: "RepoC", cwd: "/Users/laptop/repoC", title: "Laptop", text: "lap", min: 5, out: 300, fresh: 100, cached: 0, turns: 1, segs: [[300, 305]] },
    ],
  };

  // Deduplication: local s-shared beats SSH copy; tokens are NOT double-counted
  const ab = mergeUsageDayRecords([dayA, dayB]);
  const ba = mergeUsageDayRecords([dayB, dayA]);
  assert.deepEqual(ab, ba, "mergeUsageDayRecords must be commutative");
  assert.equal(ab.sessions, 3);
  assert.equal(ab.out, 2700);
  const sharedRow = ab.list.find((s) => s.sid === "s-shared");
  assert.equal(sharedRow.remoteHost, undefined);
  assert.equal(sharedRow.title, "Local Title");
  assert.deepEqual(sharedRow.segs, [[60, 75]]);

  // Idempotence & associativity
  assert.deepEqual(mergeUsageDayRecords([ab, ab]), ab, "mergeUsageDayRecords must be idempotent");
  assert.deepEqual(
    mergeUsageDayRecords([mergeUsageDayRecords([dayA, dayB]), dayC]),
    mergeUsageDayRecords([dayA, mergeUsageDayRecords([dayB, dayC])]),
    "mergeUsageDayRecords must be associative",
  );

  // Strict commutativity when two devices share the same sid with identical out but differing dir/cwd/title/assignedProject/todo
  const eqOutA = {
    list: [{ sid: "s-tie", agent: "codex", dir: "RepoA", cwd: "/a/RepoA", app: "codex", title: "Alpha", text: "t1", out: 500, segs: [[1, 5]] }],
  };
  const eqOutB = {
    list: [{ sid: "s-tie", agent: "codex", dir: "RepoB", cwd: "/b/RepoB", app: "codex", title: "Beta", text: "t1", out: 500, segs: [[1, 5]] }],
  };
  assert.deepEqual(mergeUsageDayRecords([eqOutA, eqOutB]), mergeUsageDayRecords([eqOutB, eqOutA]), "equal-out sessions must merge commutatively");
  const eqMetaA = {
    list: [{ sid: "s-tie2", agent: "codex", dir: "Same", cwd: "/same", app: "codex", title: "Same", text: "t1", assignedProject: { root: "/p1", name: "P1" }, todo: "todo-a", out: 500, segs: [[1, 5]] }],
  };
  const eqMetaB = {
    list: [{ sid: "s-tie2", agent: "codex", dir: "Same", cwd: "/same", app: "codex", title: "Same", text: "t1", assignedProject: { root: "/p2", name: "P2" }, todo: "todo-b", out: 500, segs: [[1, 5]] }],
  };
  assert.deepEqual(mergeUsageDayRecords([eqMetaA, eqMetaB]), mergeUsageDayRecords([eqMetaB, eqMetaA]), "equal-out sessions differing only in assignedProject/todo must merge commutatively");

  // Desktop single-writer shard I/O + Mobile adapter.list merge
  await withTempDir(async (dir) => {
    const usageFile = path.join(dir, "usage.json");
    const shardsDir = path.join(dir, "usage-devices");
    fs.mkdirSync(shardsDir, { recursive: true });
    fs.writeFileSync(usageFile, JSON.stringify({ version: 1, summary: 6, days: { "2026_12_25": dayC } }));
    fs.writeFileSync(path.join(shardsDir, "bbbb2222.json"), JSON.stringify({ version: 2, deviceId: "bbbb2222", summary: 6, days: { "2026_12_26": dayB } }));

    const store = new UsageStore({ _deviceId: "aaaa1111" }, { dayCutoff: 0 });
    store.deviceId = "aaaa1111";
    await store.load(usageFile);
    store._localDays["2026_12_26"] = dayA;
    store._recomputeDays(["2026_12_26"]);
    await store.save();

    assert.equal(fs.existsSync(path.join(shardsDir, "aaaa1111.json")), true);
    assert.equal(JSON.parse(fs.readFileSync(usageFile, "utf8")).days["2026_12_26"], undefined, "legacy usage.json stays untouched");
    assert.equal(JSON.parse(fs.readFileSync(path.join(shardsDir, "bbbb2222.json"), "utf8")).days["2026_12_26"].out, 2200, "peer shard stays untouched");
    assert.equal(store.get("2026_12_26").out, 2700);
    assert.equal(store.get("2026_12_25").out, 300);

    // Peer update picked up via refreshPeerShards
    fs.writeFileSync(path.join(shardsDir, "bbbb2222.json"), JSON.stringify({ version: 2, deviceId: "bbbb2222", summary: 6, days: { "2026_12_26": dayB, "2026_12_27": dayC } }));
    assert.equal(await store.refreshPeerShards(), true);
    assert.equal(store.get("2026_12_27").out, 300);

    // Mobile reads legacy + shards via vault.adapter.list
    const mobileStore = new UsageStore({
      isMobile: true,
      manifest: { id: "agent-deck", dir: ".obsidian/plugins/agent-deck" },
      manifestDir: ".obsidian/plugins/agent-deck",
      app: {
        vault: {
          adapter: {
            list: async (d) => d.endsWith("usage-devices")
              ? { files: [".obsidian/plugins/agent-deck/usage-devices/aaaa1111.json", ".obsidian/plugins/agent-deck/usage-devices/bbbb2222.json"], folders: [] }
              : { files: [], folders: [] },
            read: async (rel) => {
              if (rel.endsWith("/usage.json")) return fs.readFileSync(usageFile, "utf8");
              return fs.readFileSync(path.join(shardsDir, path.basename(rel)), "utf8");
            },
          },
        },
      },
    }, { dayCutoff: 0 });
    await mobileStore.load(".obsidian/plugins/agent-deck/usage.json");
    assert.equal(mobileStore.get("2026_12_26").out, 2700);
    assert.equal(mobileStore.get("2026_12_25").out, 300);
  });
});

test("collectOwnedCleanupIds + cleanCompletedIdentifiers only strips locally owned DONE tasks", () => {
  const localBid = makeBlockId("local-own1", "claude", "own");
  const foreignBid = makeBlockId("other-dev9", "claude", "other");
  const note = [
    `- DONE 🤖 **本机任务** ^${localBid}`,
    "\t- 🔗 `claude://local-own1`",
    `- DONE 🤖 **他机任务** ^${foreignBid}`,
    "\t- 🔗 `claude://other-dev9`",
  ].join("\n");
  const owned = collectOwnedCleanupIds({
    cfg: { autoLogState: { "2026_12_26": { "local-own1": { blockId: localBid, status: "done" } } } },
  });
  const cleaned = cleanCompletedIdentifiers(note, new Set(), null, undefined, { onlyOwnedIds: owned });
  assert.equal(cleaned.includes(`^${localBid}`), false, "owned DONE task is cleaned");
  assert.equal(cleaned.includes(`^${foreignBid}`), true, "foreign device DONE marker is preserved");
});

test("AutoLog.processDay rolls back autoLogSeen when optimistic note write fails on sync conflict", async () => {
  const { AutoLog } = await loadPluginBundle("export { AutoLog } from './src/journal/autolog.js';");
  const { dayKeyToday } = await import("../src/constants.js");
  const cfg = deepMerge(DEFAULTS, { journalFormat: "YYYY_MM_DD", journalFolder: "日记", autoLogFallback: true });
  const day = dayKeyToday(cfg);
  const sid = "conflict-seen-sid-1";
  const filePath = `日记/${day}.md`;
  let disk = "# 2026-12-26\n\n";
  const p = {
    settings: cfg,
    jobs: {},
    app: {
      vault: {
        getAbstractFileByPath: (fp) => (fp === filePath ? { path: fp, extension: "md", basename: day } : null),
        read: async () => disk,
        process: async () => { disk += "- user edit concurrently\n"; },
      },
      workspace: { iterateAllLeaves() {} },
      plugins: { plugins: {} },
    },
    usage: {
      summary: () => ({ list: [{ sid, agent: "claude", min: 5, segs: [[10, 15]], title: "冲突会话" }] }),
      meta: new Map([[sid, { agent: "claude", state: "wait", lastAt: Date.now(), rounds: [{ n: 1, at: Date.now(), said: "done" }] }]]),
      titles: new Map([[sid, "冲突会话"]]),
      clientTitles: new Set([sid]),
      customTitles: new Set(),
      archived: new Set(),
      archivedClaude: new Set(),
    },
    saveSettings: async () => {},
    saveRuntimeState: async () => true,
    refreshUI() {},
    scanNow: async () => {},
  };

  const al = new AutoLog(p);
  al.write = async () => false;
  al.nowMin = () => 60;
  const report = { changes: [], asked: 0, error: "" };
  await al.processDay(day, { path: filePath, extension: "md", basename: day }, [{ sid, agent: "claude", min: 5, segs: [[10, 15]], title: "冲突会话" }], day, new Set(), { fallback: true, notify: false }, report);
  assert.equal(cfg.autoLogSeen?.[sid], undefined, "autoLogSeen must be rolled back when write fails");
  assert.equal(cfg.autoLogState?.[day]?.[sid], undefined, "autoLogState must be rolled back when write fails");
});

test("hasLegacyLocalPaths detects legacy sidebarProjects folders and path: keys without projectFolders", async () => {
  const { initLocalStateDb } = await loadPluginBundle("export { initLocalStateDb } from './src/plugin/persistence.js';");
  for (const [label, sp] of [
    ["folders", { version: 3, folders: ["/Users/mac/old-dir"] }],
    ["details path:", { version: 3, details: { "path:/Users/mac/old-dir": { priority: "A" } } }],
    ["order path:", { version: 3, order: { default: ["path:/Users/mac/old-dir"] } }],
  ]) {
    await withTempDir(async (dir) => {
      const vaultPath = path.join(dir, "vault");
      const dbPath = path.join(dir, "state.sqlite");
      fs.mkdirSync(vaultPath, { recursive: true });
      const rawData = { ui: { sidebarProjects: sp } };
      const plugin = { vaultPath, _stateDbPath: dbPath, settings: normalizeLoadedSettings(rawData).settings, jobs: {} };
      const db = initLocalStateDb(plugin, rawData);
      try {
        const backupFile = path.join(dir, "backups", `data-pre-split-${vaultStateKey(vaultPath)}.json`);
        assert.equal(fs.existsSync(backupFile), true, `${label} should trigger pre-split backup`);
        assert.equal(plugin._needsSharedSave, true, `${label} should trigger one-time shared flush`);
      } finally {
        db?.close?.();
      }
    });
  }
});

test("mergeUsageDayRecords preserves mixed listless + list-bearing semilattice associativity and temp vaults skip global state.sqlite", async () => {
  const legacyListless = { out: 100, fresh: 40, cached: 10, calls: 1, prompts: 1, list: [] };
  const devA = { out: 200, fresh: 80, cached: 20, list: [{ sid: "s1", agent: "claude", dir: "RepoA", out: 200, fresh: 80, cached: 20, segs: [[10, 20]] }] };
  const devB = { out: 300, fresh: 120, cached: 30, list: [{ sid: "s2", agent: "codex", dir: "RepoB", out: 300, fresh: 120, cached: 30, segs: [[30, 40]] }] };

  const left = mergeUsageDayRecords([mergeUsageDayRecords([legacyListless, devA]), devB]);
  const right = mergeUsageDayRecords([legacyListless, mergeUsageDayRecords([devA, devB])]);
  assert.deepEqual(left, right, "mixed listless + list-bearing merge must be associative");
  assert.equal(left.out, 600);
  assert.equal(left.fresh, 240);
  assert.equal(left.cached, 60);

  const { initLocalStateDb } = await loadPluginBundle("export { initLocalStateDb } from './src/plugin/persistence.js';");
  await withTempDir(async (dir) => {
    const db = initLocalStateDb({ vaultPath: dir, settings: normalizeLoadedSettings({}).settings, jobs: {} }, {});
    try {
      assert.equal(db, null, "temp vault without explicit _stateDbPath must never open global state.sqlite");
    } finally {
      db?.close?.();
    }
  });
});
