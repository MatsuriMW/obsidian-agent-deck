import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import esbuild from "esbuild";

import {
  LOCAL_STATE_DB_VERSION,
  RUNTIME_STATE_KEYS,
  openLocalStateDb,
  vaultStateKey,
} from "../src/tracking/local-state-db.js";
import {
  USAGE_CACHE_VERSION,
  usageCacheKey,
  usageCachePath,
  loadUsageCacheSqlite,
  compactSettledUsage,
  restoreUsageCacheSqlite,
  saveUsageCacheSqlite,
} from "../src/tracking/usage-cache.js";
import { AgentUsage } from "../src/tracking/readers.js";
import { JournalSync } from "../src/journal/sync.js";
import { canWriteSession } from "../src/journal/session-state.js";
import { AGENT_ORDER, DEFAULTS, dayKey, deepMerge } from "../src/constants.js";
import { HISTORY_SCOPE_VERSION } from "../src/tracking/history-scope.js";
import { sidebarProjectKey } from "../src/projects/folders.js";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { loadNodeSqlite } from "../src/infra/sqlite.js";
import { FTS_SCHEMA_VERSION } from "../src/context-core/fts-index.js";
import {
  clearVaultIndexCache,
  loadVaultIndex,
  peekVaultIndexStatus,
} from "../src/context-core/vault-index.js";
import {
  ScanWorkerClient,
  applyScanDelta,
  materializeWorkerScript,
} from "../src/tracking/scan-worker-client.js";
import { computeScanDelta } from "../src/tracking/scan-worker.js";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-state-db-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
}

test("LocalStateDb opens WAL DB, persists runtime state, recovers corrupt files, and degrades when SQLite is absent", async () => {
  assert.equal(openLocalStateDb("/tmp/unused.sqlite", { loadSqlite: () => null }), null);
  assert.equal(LOCAL_STATE_DB_VERSION, 2);

  await withTempDir(async (dir) => {
    const dbPath = path.join(dir, "state.sqlite");
    const db = openLocalStateDb(dbPath);
    assert.ok(db && db.isOpen());

    const vk = vaultStateKey(path.join(dir, "vault"));
    db.setRuntimeState(vk, {
      jobs: { "j-1": { id: "j-1", state: "done" } },
      autoLogState: { "2026_12_04": { s1: { key: "k1", status: "doing" } } },
    });
    const read1 = db.getRuntimeState(vk, RUNTIME_STATE_KEYS);
    assert.equal(read1.presentKeys.has("jobs"), true);
    assert.equal(read1.presentKeys.has("autoLogState"), true);
    assert.equal(read1.presentKeys.has("workbenchWaves"), false);
    assert.equal(read1.values.jobs["j-1"].state, "done");
    db.close();
    assert.equal(db.isOpen(), false);

    // Reopen existing DB
    const reopened = openLocalStateDb(dbPath);
    assert.equal(reopened.getRuntimeState(vk).values.autoLogState["2026_12_04"].s1.key, "k1");
    reopened.close();

    // Corrupt file recovery
    fs.writeFileSync(dbPath, "not a sqlite file at all");
    const recovered = openLocalStateDb(dbPath);
    assert.ok(recovered && recovered.isOpen());
    recovered.setRuntimeState(vk, { lastScan: 42 });
    assert.equal(recovered.getRuntimeState(vk).values.lastScan, 42);
    recovered.close();
  });
});

test("LocalStateDb v1 -> v2 upgrade preserves runtime_state and usage cache tables while adding local_config and device_id", async () => {
  await withTempDir(async (dir) => {
    const dbPath = path.join(dir, "v1-state.sqlite");
    const sqlite = loadNodeSqlite();
    assert.ok(sqlite?.DatabaseSync);
    const vk = vaultStateKey(path.join(dir, "vault"));
    const legacyDb = new sqlite.DatabaseSync(dbPath);
    legacyDb.exec(`
      CREATE TABLE meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
      CREATE TABLE runtime_state (vault_key TEXT NOT NULL, key TEXT NOT NULL, value_json TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY (vault_key, key));
      CREATE TABLE usage_files (cache_key TEXT NOT NULL, path TEXT NOT NULL, agent TEXT NOT NULL, mtime REAL NOT NULL, size INTEGER NOT NULL, offset INTEGER NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY (cache_key, path));
      CREATE TABLE usage_meta (cache_key TEXT NOT NULL, sid TEXT NOT NULL, payload_json TEXT NOT NULL, PRIMARY KEY (cache_key, sid));
      CREATE TABLE usage_kv (cache_key TEXT NOT NULL, k TEXT NOT NULL, value_json TEXT NOT NULL, PRIMARY KEY (cache_key, k));
      INSERT INTO meta (k, v) VALUES ('schema_version', '1');
      INSERT INTO runtime_state (vault_key, key, value_json, updated_at) VALUES ('${vk}', 'lastScan', '123456', 1);
      INSERT INTO usage_kv (cache_key, k, value_json) VALUES ('cutoff:0', 'v', '48');
    `);
    legacyDb.close();

    const upgraded = openLocalStateDb(dbPath);
    assert.ok(upgraded && upgraded.isOpen());
    try {
      assert.equal(upgraded.getRuntimeState(vk, ["lastScan"]).values.lastScan, 123456);
      assert.equal(upgraded.loadUsageCache("cutoff:0")?.kv?.v, 48);
      upgraded.setLocalConfig(vk, { projectFolders: { Demo: "/work/demo" } });
      assert.deepEqual(upgraded.getLocalConfig(vk, ["projectFolders"]).values.projectFolders, { Demo: "/work/demo" });
      const devId1 = upgraded.getOrCreateDeviceId();
      const devId2 = upgraded.getOrCreateDeviceId();
      assert.match(devId1, /^[0-9a-f]{8}$/);
      assert.equal(devId1, devId2);
    } finally {
      upgraded.close();
    }
  });
});

test("data.json config vs runtime state separation and legacy one-time migration", async () => {
  const {
    initLocalStateDb,
    savePluginJobs,
    savePluginSettings,
    saveRuntimeState,
  } = await loadPluginBundle("export { initLocalStateDb, savePluginJobs, savePluginSettings, saveRuntimeState } from './src/host/scan-coordinator.js';");

  await withTempDir(async (dir) => {
    const dbPath = path.join(dir, "state.sqlite");
    const vaultPath = path.join(dir, "vault");
    fs.mkdirSync(vaultPath, { recursive: true });

    const savedPayloads = [];
    const legacyRaw = {
      pollSeconds: 45,
      jobs: { j1: { id: "j1", state: "running" } },
      autoLogState: { "2026_12_04": { s1: { key: "task-1" } } },
      autoLogSeen: { s1: 12345 },
      workbenchWaves: { w1: { id: "w1", state: "done" } },
      lastScan: 99999,
    };

    const plugin = {
      vaultPath,
      _stateDbPath: dbPath,
      settings: deepMerge(DEFAULTS, legacyRaw),
      jobs: {},
      agentEnabled: () => true,
      saveData: async (payload) => { savedPayloads.push(payload); },
    };
    plugin.saveSettings = () => savePluginSettings(plugin);

    const db = initLocalStateDb(plugin, legacyRaw);
    assert.ok(db && db.isOpen());
    try {
      assert.equal(plugin.jobs.j1.state, "running");

      // saveRuntimeState & savePluginJobs must NOT touch saveData (data.json)
      plugin.jobs.j2 = { id: "j2", state: "done" };
      await saveRuntimeState(plugin, ["jobs"]);
      savePluginJobs(plugin);
      assert.equal(savedPayloads.length, 0);

      // savePluginSettings writes config ONLY and strips all RUNTIME_STATE_KEYS
      plugin.settings.pollSeconds = 60;
      await savePluginSettings(plugin);
      assert.equal(savedPayloads.length, 1);
      const writtenConfig = savedPayloads[0];
      assert.equal(writtenConfig.pollSeconds, 60);
      for (const k of RUNTIME_STATE_KEYS) {
        assert.equal(Object.hasOwn(writtenConfig, k), false, `data.json must omit runtime key ${k}`);
      }
    } finally {
      db.close();
    }

    // Fresh reload with clean config-only data.json restores runtime state from SQLite
    const plugin2 = {
      vaultPath,
      _stateDbPath: dbPath,
      settings: deepMerge(DEFAULTS, { pollSeconds: 60 }),
      jobs: {},
    };
    const db2 = initLocalStateDb(plugin2, { pollSeconds: 60 });
    try {
      assert.equal(plugin2.jobs.j1.state, "running");
      assert.equal(plugin2.jobs.j2.state, "done");
      assert.equal(plugin2.settings.autoLogState["2026_12_04"].s1.key, "task-1");
      assert.equal(plugin2.settings.workbenchWaves.w1.state, "done");
      assert.equal(plugin2.settings.lastScan, 99999);
    } finally {
      db2.close();
    }

    // Terminal job state stored in SQLite must never revert to stale 'running' in legacy data.json on reload.
    const plugin3 = {
      vaultPath,
      _stateDbPath: dbPath,
      settings: deepMerge(DEFAULTS, { pollSeconds: 60 }),
      jobs: {},
      saveData: async () => {},
    };
    const db3 = initLocalStateDb(plugin3, { pollSeconds: 60 });
    try {
      plugin3.jobs.j1 = { id: "j1", state: "cancelled" };
      await saveRuntimeState(plugin3, ["jobs"]);
    } finally {
      db3.close();
    }

    const plugin4 = {
      vaultPath,
      _stateDbPath: dbPath,
      settings: deepMerge(DEFAULTS, { pollSeconds: 60, jobs: { j1: { id: "j1", state: "running" } } }),
      jobs: {},
    };
    const db4 = initLocalStateDb(plugin4, { pollSeconds: 60, jobs: { j1: { id: "j1", state: "running" } } });
    try {
      assert.equal(plugin4.jobs.j1.state, "cancelled");
    } finally {
      db4.close();
    }
  });
});

test("incremental SQLite usage-cache round-trips Map/Set structures and syncs diffs", async () => {
  await withTempDir(async (dir) => {
    const db = openLocalStateDb(path.join(dir, "state.sqlite"));
    try {
      const u1 = new AgentUsage({ settings: { agents: {}, primaryAgents: [], dayCutoff: 0 } });
      for (let i = 0; i < 4; i++) {
        const p = `/logs/s-${i}.jsonl`;
        u1.files.set(p, {
          path: p,
          agent: "claude",
          size: 100 + i,
          offset: 90 + i,
          mtime: 1700000000000 + i,
          sid: `sid-${i}`,
          id: `sid-${i}`,
          cwd: `/proj/${i}`,
          app: "cli",
          model: "claude",
          days: new Map([["2026_12_04", {
            sess: new Map([[`sid-${i}`, { proj: `/proj/${i}`, cwd: `/proj/${i}`, app: "cli", agent: "claude", ts: [60, 70], text: "hi" }]]),
            prompts: 1,
            out: 10 + i,
            fresh: 5,
            cached: 0,
            calls: 1,
            wall: 10,
          }]]),
          msgs: new Map([["m1", { out: 10 + i, fresh: 5, cached: 0 }]]),
          titles: new Map([[`sid-${i}`, `Title ${i}`]]),
          tasks: { seq: 1, seen: new Set(["t1"]), map: new Map([["t1", { done: 0 }]]) },
          rounds: { seen: new Set([1]), list: [{ n: 1, at: 1000, said: "q" }] },
          live: null,
          zstd: false,
          sub: "",
          parentSid: "",
          metaRead: false,
        });
        u1.meta.set(`sid-${i}`, { sid: `sid-${i}`, agent: "claude", title: `Title ${i}`, out: 10 + i, segs: [[60, 70]] });
      }
      u1.clientTitles.add("sid-0");
      u1.customTitles.add("sid-1");
      u1.cursorParents.set("child-1", "sid-0");
      u1.delegatedOwners.set("raw-1", new Map([["t3code", "owner-1"]]));
      u1.lastScan = 1700000005555;

      assert.equal(saveUsageCacheSqlite(u1, db), true);

      // Mutate 1 file and delete 1 file -> incremental diff sync
      u1.files.delete("/logs/s-3.jsonl");
      u1.meta.delete("sid-3");
      u1.files.get("/logs/s-1.jsonl").offset = 999;
      u1.meta.get("sid-1").title = "Updated Title 1";
      assert.equal(saveUsageCacheSqlite(u1, db), true);

      const u2 = new AgentUsage({ settings: { agents: {}, primaryAgents: [], dayCutoff: 0 } });
      assert.equal(loadUsageCacheSqlite(u2, db), true);
      assert.equal(u2.files.size, 3);
      assert.equal(u2.files.has("/logs/s-3.jsonl"), false);
      assert.equal(u2.files.get("/logs/s-1.jsonl").offset, 999);
      assert.equal(u2.meta.get("sid-1").title, "Updated Title 1");
      assert.ok(u2.files.get("/logs/s-0.jsonl").days.get("2026_12_04").sess instanceof Map);
      assert.ok(u2.files.get("/logs/s-0.jsonl").tasks.seen instanceof Set);
      assert.equal(u2.delegatedOwners.get("raw-1")?.get("t3code"), "owner-1");
      assert.equal(u2.cursorParents.get("child-1"), "sid-0");
      assert.equal(u2.lastScan, 1700000005555);
      assert.equal(USAGE_CACHE_VERSION >= 34, true);
    } finally {
      db.close();
    }
  });
});

test("unified Vault + FTS5 SQLite index stores doc_meta inside *.fts.sqlite without writing *.json", async () => {
  const sqlite = loadNodeSqlite();
  assert.ok(sqlite, "node:sqlite is required for unified Vault+FTS5 test");
  assert.equal(FTS_SCHEMA_VERSION, 5);

  await withTempDir(async (dir) => {
    const vault = path.join(dir, "vault");
    const indexDir = path.join(dir, "idx");
    fs.mkdirSync(path.join(vault, ".obsidian"), { recursive: true });
    fs.writeFileSync(path.join(vault, "NoteOne.md"), "---\ntype: 概念\ndef: 统一索引测试\n---\n\n# 架构\nSQLite 统一元数据。\n");

    const cold = loadVaultIndex(vault, { indexDir, persist: true });
    assert.equal(cold.stats.ftsEngine, "sqlite-fts5");
    assert.equal(cold.cacheFile, cold.ftsFile);
    assert.ok(cold.ftsFile.endsWith(".fts.sqlite"));
    assert.equal(fs.existsSync(cold.ftsFile), true);
    assert.equal(fs.existsSync(cold.ftsFile.replace(/\.fts\.sqlite$/, ".json")), false);

    const db = new sqlite.DatabaseSync(cold.ftsFile, { readOnly: true });
    const row = db.prepare("SELECT meta_json FROM doc_meta WHERE path = ?").get("NoteOne.md");
    db.close();
    assert.equal(JSON.parse(row.meta_json).def, "统一索引测试");

    const status = peekVaultIndexStatus(vault, { indexDir });
    assert.equal(status.exists, true);
    assert.equal(status.ftsEngine, "sqlite-fts5");
    assert.equal(status.indexedFiles, 1);

    const warm = loadVaultIndex(vault, { indexDir, persist: true });
    assert.equal(warm.stats.cacheHit, true);
    assert.equal(warm.stats.reindexedFiles, 0);

    clearVaultIndexCache(vault, { indexDir });
    assert.equal(fs.existsSync(cold.ftsFile), false);
  });
});

test("ScanWorkerClient materializes script, executes off-main-thread scan, and falls back gracefully", async () => {
  await withTempDir(async (dir) => {
    // Graceful fallback when unavailable
    const noPayloadClient = new ScanWorkerClient({ payloadB64: "", homeDir: dir });
    assert.equal(await noPayloadClient.scan({}), null);
    noPayloadClient.dispose();

    // Materialize dedup + stale cleanup
    const stale = path.join(dir, "scan-worker.0000000000000000.cjs");
    fs.writeFileSync(stale, "// stale");
    const b64 = gzipSync(Buffer.from("console.log('ok');", "utf8")).toString("base64");
    const matPath = materializeWorkerScript({ dir, payloadB64: b64 });
    assert.ok(matPath && fs.existsSync(matPath));
    assert.equal(fs.existsSync(stale), false);

    // Bundle real src/tracking/scan-worker.js and run a real node:worker_threads scan
    const workerFile = path.join(dir, "real-worker.cjs");
    await esbuild.build({
      entryPoints: [path.resolve(import.meta.dirname, "../src/tracking/scan-worker.js")],
      bundle: true,
      outfile: workerFile,
      format: "cjs",
      platform: "node",
      target: "node20",
      plugins: [{
        name: "stub-worker-locales",
        setup(build) {
          build.onLoad({ filter: /[/\\]src[/\\]locales[/\\](?:en|zh-TW)\.js$/ }, () => ({
            contents: "export default {};",
            loader: "js",
          }));
        },
      }],
    });

    const logDir = path.join(dir, "custom-logs");
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, "session.jsonl");
    const nowIso = new Date().toISOString();
    fs.writeFileSync(
      logFile,
      [
        JSON.stringify({ type: "user", timestamp: nowIso, sessionId: "worker-s1", cwd: dir, message: { content: "hello worker" } }),
        JSON.stringify({ type: "assistant", timestamp: nowIso, sessionId: "worker-s1", message: { content: "done from worker" } }),
      ].join("\n") + "\n",
    );

    const agentsDisabled = Object.fromEntries(AGENT_ORDER.map((id) => [id, false]));
    const settings = {
      ...deepMerge(DEFAULTS, {
        agents: { ...agentsDisabled, "custom-worker-test": true },
        primaryAgents: [],
        customTrackingAgents: [
          { id: "custom-worker-test", name: "WorkerTest", format: "generic-jsonl", path: logFile, enabled: true },
        ],
      }),
    };
    const dbPath = path.join(dir, "worker-state.sqlite");
    const client = new ScanWorkerClient({ workerScriptPath: workerFile, timeoutMs: 15000 });
    try {
      const res = await client.scan({
        cfg: settings,
        settings,
        historyAgents: [],
        scanOpts: { since: 0, force: true },
        dbPath,
        cutoffChanged: false,
      });
      assert.equal(res.ok, true);
      assert.equal(res.persistedInWorker, true);
      assert.ok(res.delta.upsertedFiles.length >= 1);

      const usage = new AgentUsage({ cfg: settings, settings });
      applyScanDelta(usage, res.delta);
      assert.ok(usage.files.has(logFile));
      assert.equal(usage.meta.get("worker-s1")?.agent, "custom-worker-test");

      // Worker also persisted parse cache directly into SQLite
      const db = openLocalStateDb(dbPath);
      try {
        const reloaded = new AgentUsage({ cfg: settings, settings });
        assert.equal(loadUsageCacheSqlite(reloaded, db), true);
        assert.ok(reloaded.files.has(logFile));
      } finally {
        db.close();
      }
    } finally {
      await client.dispose();
    }
  });
});

test("ScanWorkerClient handles missing script, crash, timeout, dispose, remoteHostStatus delta sync, and scanNow fallback", async () => {
  await withTempDir(async (dir) => {
    // 1. Missing workerScriptPath degrades to unavailable/null
    const missingClient = new ScanWorkerClient({ workerScriptPath: path.join(dir, "missing.cjs") });
    assert.equal(await missingClient.scan({}), null);
    assert.equal(missingClient._unavailable, true);

    // 2. Worker crash rejects pending request and clears _worker
    const crashScript = path.join(dir, "crash-worker.cjs");
    fs.writeFileSync(crashScript, 'const { parentPort } = require("node:worker_threads"); parentPort.on("message", () => process.exit(1));');
    const crashClient = new ScanWorkerClient({ workerScriptPath: crashScript, timeoutMs: 5000 });
    await assert.rejects(() => crashClient.scan({}), /exited/i);
    assert.equal(crashClient._worker, null);
    await crashClient.dispose();

    // 3. Worker timeout terminates hung thread and clears _worker
    const hangScript = path.join(dir, "hang-worker.cjs");
    fs.writeFileSync(hangScript, 'const { parentPort } = require("node:worker_threads"); parentPort.on("message", () => {});');
    const hangClient = new ScanWorkerClient({ workerScriptPath: hangScript, timeoutMs: 100 });
    await assert.rejects(() => hangClient.scan({}), /timed out after 100ms/);
    assert.equal(hangClient._worker, null);
    await hangClient.dispose();

    // 4. dispose() rejects in-flight pending calls promptly
    const waitClient = new ScanWorkerClient({ workerScriptPath: hangScript, timeoutMs: 5000 });
    await waitClient._ensureWorker();
    const pending = waitClient.scan({});
    await new Promise((r) => setTimeout(r, 10));
    const assertion = assert.rejects(pending, /disposed/i);
    await waitClient.dispose();
    await assertion;

    // 5. computeScanDelta + applyScanDelta round-trip & clear remoteHostStatus
    const wUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
    wUsage.remoteHostStatus.set("gpu-01", { status: "ok", lastSyncAt: 1000 });
    wUsage.remoteHostStatus.set("gpu-02", { status: "offline", lastError: "timeout" });
    const sentF = new Map();
    const sentM = new Map();
    const d1 = computeScanDelta(wUsage, sentF, sentM);
    const mainUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
    applyScanDelta(mainUsage, d1);
    assert.equal(mainUsage.remoteHostStatus.get("gpu-01")?.status, "ok");
    assert.equal(mainUsage.remoteHostStatus.get("gpu-02")?.status, "offline");

    wUsage.remoteHostStatus.delete("gpu-02");
    const d2 = computeScanDelta(wUsage, sentF, sentM);
    applyScanDelta(mainUsage, d2);
    assert.equal(mainUsage.remoteHostStatus.has("gpu-02"), false);

    // 6. scanNow falls back to in-process AgentUsage.prototype.scan when scanWorker rejects
    const { scanNow, AgentUsage: BundledAgentUsage } = await loadPluginBundle(
      "export { scanNow } from './src/host/scan-coordinator.js'; export { AgentUsage } from './src/tracking/readers.js';",
    );
    const agentsOff = Object.fromEntries(AGENT_ORDER.map((id) => [id, false]));
    const settings = deepMerge(DEFAULTS, {
      agents: agentsOff,
      primaryAgents: [],
      primaryAgentsInitialized: true,
    });
    const usage = new BundledAgentUsage({ cfg: settings, settings });
    const fakePlugin = {
      app: { vault: { on: () => {} } },
      settings,
      usage,
      usageCacheFile: path.join(dir, "fallback.gz"),
      _enableScanWorker: true,
      scanWorker: { scan: async () => { throw new Error("worker boom"); } },
      localStateDb: null,
      _timers: null,
      _unloaded: false,
      store: { cfg: settings, merge() {}, prune() {} },
      delegator: { resolveHandoffs() {}, retryBackgroundResults() {} },
      journalSync: { run: async () => {} },
      notice() {},
      agentEnabled: () => false,
      isLocalTrackingEnabled: () => true,
      syncJournalCutoff() {},
      refreshUI() {},
      updateExtState: async () => {},
      sync() {},
      saveUsageSoon() {},
      applyAutoLog: async () => {},
      applyStagedQueue: async () => {},
      applyScheduledDelegations: async () => {},
    };
    const origWarn = console.warn;
    const warnings = [];
    console.warn = (...a) => warnings.push(a.join(" "));
    try {
      await scanNow(fakePlugin, false);
      await usage._cacheWrite;
    } finally {
      console.warn = origWarn;
    }
    assert.ok(warnings.some((w) => w.includes("worker boom")));
    assert.ok(usage.lastScan > 0, "in-process fallback scan ran after worker rejection");
  });
});

test("vaultStateKey normalizes Windows \\\\?\\ prefix, trailing slashes, and case variants to one key", () => {
  const k1 = vaultStateKey("C:\\Users\\Alice\\Vault", "win32");
  const k2 = vaultStateKey("C:\\Users\\Alice\\Vault\\", "win32");
  const k3 = vaultStateKey("c:\\users\\alice\\vault", "win32");
  const k4 = vaultStateKey("\\\\?\\C:\\Users\\Alice\\Vault", "win32");
  assert.equal(k2, k1);
  assert.equal(k3, k1);
  assert.equal(k4, k1);
});

test("LocalStateDb checkpoint truncates WAL and shrinks freed database pages on vacuum threshold", async () => {
  await withTempDir(async (dir) => {
    const dbPath = path.join(dir, "state.sqlite");
    const db = openLocalStateDb(dbPath);
    assert.ok(db && db.isOpen());
    try {
      const bulkFiles = Array.from({ length: 120 }, (_, i) => ({
        path: `/logs/bulk-${i}.jsonl`,
        agent: "codex",
        mtime: 1700000000000,
        size: 1024,
        offset: 1024,
        payloadJson: JSON.stringify({ p: `/logs/bulk-${i}.jsonl`, blob: "x".repeat(400) }),
      }));
      db.syncUsageCache("cutoff:0", { kv: { v: 44 }, upsertedFiles: bulkFiles, reset: true });
      const sizeAfterInsert = fs.statSync(dbPath).size;
      const walAfterBulk = fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0;
      assert.equal(walAfterBulk, 0, "syncUsageCache auto-checkpoints WAL when >= 100 rows change");

      // Delete all bulk rows so > 1/5 pages become free, then checkpoint with low vacuum threshold
      db.syncUsageCache("cutoff:0", {
        kv: { v: 44 },
        deletedFilePaths: bulkFiles.map((f) => f.path),
      });
      assert.equal(db.checkpoint({ mode: "TRUNCATE", vacuumIfFreedBytes: 1 }), true);
      assert.ok(fs.statSync(dbPath).size < sizeAfterInsert, "VACUUM reclaims freed SQLite pages");
      assert.equal(fs.existsSync(`${dbPath}-wal`) ? fs.statSync(`${dbPath}-wal`).size : 0, 0);
    } finally {
      db.close();
    }
  });
});

test("LocalStateDb pruneStaleUsageCaches removes stale/orphan partitions while preserving keepKeys and active sibling caches", async () => {
  await withTempDir(async (dir) => {
    const now = 1_800_000_000_000;
    const dbPath = path.join(dir, "state.sqlite");
    const db = openLocalStateDb(dbPath);
    try {
      const sampleFile = (suffix) => ({
        path: `/logs/${suffix}.jsonl`,
        agent: "codex",
        mtime: now,
        size: 10,
        offset: 10,
        payloadJson: JSON.stringify({ p: `/logs/${suffix}.jsonl` }),
      });
      db.syncUsageCache("cutoff:0", { kv: { v: 44, lastScan: now }, upsertedFiles: [sampleFile("keep")], reset: true });
      db.syncUsageCache("cutoff:2", { kv: { v: 44, lastScan: now - 5 * 86400000 }, upsertedFiles: [sampleFile("active-sibling")], reset: true });
      db.syncUsageCache("cutoff:4", { kv: { v: 44, lastScan: now - 45 * 86400000 }, upsertedFiles: [sampleFile("stale")], reset: true });
      db.syncUsageCache("cutoff:orphan", { kv: {}, upsertedFiles: [sampleFile("orphan")], reset: true });

      const { prunedKeys } = db.pruneStaleUsageCaches({ keepKeys: ["cutoff:0"], staleAgeMs: 30 * 86400000, now });
      assert.deepEqual(prunedKeys.sort(), ["cutoff:4", "cutoff:orphan"]);
      assert.ok(db.loadUsageCache("cutoff:0"), "keepKeys partition preserved");
      assert.ok(db.loadUsageCache("cutoff:2"), "active sibling <30d partition preserved");
      assert.equal(db.loadUsageCache("cutoff:4"), null, "stale >30d partition pruned");
      assert.equal(db.loadUsageCache("cutoff:orphan"), null, "orphan partition without kv pruned");
    } finally {
      db.close();
    }
  });
});

test("ScanWorkerClient idle recycle terminates worker and next scan seeds file/meta stamps with zero redundant clone", async () => {
  await withTempDir(async (dir) => {
    const workerFile = path.join(dir, "real-worker.cjs");
    await esbuild.build({
      entryPoints: [path.resolve(import.meta.dirname, "../src/tracking/scan-worker.js")],
      bundle: true,
      outfile: workerFile,
      format: "cjs",
      platform: "node",
      target: "node20",
      plugins: [{
        name: "stub-worker-locales",
        setup(build) {
          build.onLoad({ filter: /[/\\]src[/\\]locales[/\\](?:en|zh-TW)\.js$/ }, () => ({
            contents: "export default {};",
            loader: "js",
          }));
        },
      }],
    });

    const logDir = path.join(dir, "custom-logs");
    fs.mkdirSync(logDir, { recursive: true });
    const logFile = path.join(logDir, "session.jsonl");
    const nowIso = new Date().toISOString();
    fs.writeFileSync(
      logFile,
      [
        JSON.stringify({ type: "user", timestamp: nowIso, sessionId: "seed-s1", cwd: dir, message: { content: "q1" } }),
        JSON.stringify({ type: "assistant", timestamp: nowIso, sessionId: "seed-s1", message: { content: "a1" } }),
      ].join("\n") + "\n",
    );

    const agentsDisabled = Object.fromEntries(AGENT_ORDER.map((id) => [id, false]));
    const settings = {
      ...deepMerge(DEFAULTS, {
        agents: { ...agentsDisabled, "custom-seed-test": true },
        primaryAgents: [],
        customTrackingAgents: [
          { id: "custom-seed-test", name: "SeedTest", format: "generic-jsonl", path: logFile, enabled: true },
        ],
      }),
    };
    const dbPath = path.join(dir, "seed-state.sqlite");
    const client = new ScanWorkerClient({ workerScriptPath: workerFile, timeoutMs: 15000, idleTimeoutMs: 60 });
    try {
      const first = await client.scan({
        cfg: settings,
        settings,
        historyAgents: [],
        scanOpts: { since: 0, force: true },
        dbPath,
        cutoffChanged: false,
      });
      assert.equal(first.ok, true);
      assert.equal(client.isWarm, true);
      assert.ok(first.delta.fileStamps.length >= 1);
      assert.ok(first.delta.metaStamps.length >= 1);

      const mainUsage = new AgentUsage({ cfg: settings, settings });
      const db = openLocalStateDb(dbPath);
      try {
        assert.equal(loadUsageCacheSqlite(mainUsage, db), true);
      } finally {
        db.close();
      }
      assert.ok(mainUsage._sqliteFileStamps.size >= 1);

      await new Promise((r) => setTimeout(r, 150));
      assert.equal(client.isWarm, false, "idle timeout terminates worker isolate automatically");

      const second = await client.scan({
        cfg: settings,
        settings,
        historyAgents: [],
        scanOpts: { since: 0, force: false },
        dbPath,
        cutoffChanged: false,
        seedFileStamps: [...mainUsage._sqliteFileStamps],
        seedMetaStamps: [...mainUsage._sqliteMetaJson],
      });
      assert.equal(second.ok, true);
      assert.equal(second.delta.upsertedFiles.length, 0, "seeded stamps avoid re-cloning unchanged files after idle respawn");
      assert.equal(second.delta.upsertedMeta.length, 0, "seeded stamps avoid re-cloning unchanged meta after idle respawn");
    } finally {
      await client.dispose();
    }
  });
});

test("scheduleScan skips idle background ticks when document is hidden and runs when active or visible", async () => {
  const { scheduleScan } = await loadPluginBundle("export { scheduleScan } from './src/host/scan-coordinator.js';");
  const origDoc = globalThis.document;
  const listeners = new Map();
  let intervalCb = null;
  let cleared = 0;
  let scanCalls = 0;
  const cleanups = [];
  const docStub = {
    hidden: true,
    addEventListener(type, fn) { listeners.set(type, fn); },
    removeEventListener(type, fn) { if (listeners.get(type) === fn) listeners.delete(type); },
  };
  globalThis.document = docStub;
  try {
    const plugin = {
      settings: { pollSeconds: 10 },
      usage: { lastScan: Date.now() - 10_000 },
      _hadRunningSessionOrJob: false,
      _timers: {
        setInterval(fn) { intervalCb = fn; return 101; },
        clear() { cleared += 1; },
      },
      isLocalTrackingEnabled: () => true,
      register(fn) { cleanups.push(fn); },
      scanNow() { scanCalls += 1; },
    };

    scheduleScan(plugin);
    assert.ok(typeof intervalCb === "function");
    assert.ok(listeners.has("visibilitychange"));

    // Hidden & idle & recently scanned (<5m): periodic tick is skipped
    intervalCb();
    assert.equal(scanCalls, 0);

    // Hidden & running session: periodic tick executes
    plugin._hadRunningSessionOrJob = true;
    intervalCb();
    assert.equal(scanCalls, 1);

    // Visible again after >= pollSeconds: visibilitychange triggers immediate catch-up scan
    plugin._hadRunningSessionOrJob = false;
    plugin.usage.lastScan = Date.now() - 15_000;
    docStub.hidden = false;
    listeners.get("visibilitychange")();
    assert.equal(scanCalls, 2);

    plugin._visCleanup?.();
    assert.equal(listeners.has("visibilitychange"), false);
    assert.ok(cleanups.length >= 1);
    assert.ok(cleared >= 1);
  } finally {
    if (origDoc === undefined) delete globalThis.document;
    else globalThis.document = origDoc;
  }
});

test("LocalStateDb retries transient lock errors without quarantining live DB, and only quarantines real corruption", async () => {
  await withTempDir(async (dir) => {
    const dbPath = path.join(dir, "state.sqlite");
    const db = openLocalStateDb(dbPath);
    assert.ok(db && db.isOpen());
    db.setRuntimeState("vk-lock", { lastScan: 1234 });
    db.close();

    // Create sidecar -wal/-shm sentinels to verify lock contention never deletes or renames live files
    const walPath = `${dbPath}-wal`;
    const shmPath = `${dbPath}-shm`;
    fs.writeFileSync(walPath, "wal-bytes");
    fs.writeFileSync(shmPath, "shm-bytes");

    let attempts = 0;
    const sleepCalls = [];
    const busyLocked = openLocalStateDb(dbPath, {
      maxLockRetries: 2,
      retryDelayMs: 5,
      sleepSync: (ms) => sleepCalls.push(ms),
      loadSqlite: () => ({
        DatabaseSync: class BusyMock {
          constructor() {
            attempts += 1;
            const err = new Error("database is locked");
            err.errcode = 5;
            err.errstr = "SQLITE_BUSY";
            throw err;
          }
        },
      }),
    });
    try {
      assert.equal(busyLocked, null);
    } finally {
      busyLocked?.close?.();
    }
    assert.equal(attempts, 3, "initial try plus 2 bounded retries");
    assert.deepEqual(sleepCalls, [5, 10]);
    assert.equal(fs.existsSync(dbPath), true);
    assert.equal(fs.existsSync(walPath), true);
    assert.equal(fs.existsSync(shmPath), true);
    assert.equal(fs.readdirSync(dir).some((n) => n.includes(".corrupt-")), false);

    // Succeeds if transient lock clears on retry
    let openTry = 0;
    const realSqlite = loadNodeSqlite();
    const recoveredOnRetry = openLocalStateDb(dbPath, {
      maxLockRetries: 2,
      retryDelayMs: 1,
      sleepSync: () => {},
      loadSqlite: () => ({
        DatabaseSync: class FlakyOnce {
          constructor(p) {
            openTry += 1;
            if (openTry === 1) {
              const err = new Error("EBUSY: resource busy or locked");
              err.code = "EBUSY";
              throw err;
            }
            return new realSqlite.DatabaseSync(p);
          }
        },
      }),
    });
    assert.ok(recoveredOnRetry && recoveredOnRetry.isOpen());
    assert.equal(recoveredOnRetry.getRuntimeState("vk-lock").values.lastScan, 1234);
    recoveredOnRetry.close();
  });
});

test("usage partitions distinguish scan inputs, not vault presentation or key ordering", () => {
  const key = (patch = {}) => usageCacheKey(new AgentUsage({ cfg: { dayCutoff: 4 }, settings: patch }));
  const a = key({ agents: { claude: false, codex: true }, agentHistory: { codex: 7, claude: 30 } });
  assert.notEqual(a, "cutoff:4");
  assert.equal(a, key({ agents: { codex: true, claude: false }, agentHistory: { claude: 30, codex: 7 }, uiLanguage: "en" }));
  for (const patch of [
    { agents: { codex: false } }, { agentHistory: { codex: 7 } }, { primaryAgents: ["codex"] },
    { customTrackingAgents: [{ id: "one", path: "/secret/source", format: "codex-jsonl" }] },
    { remoteHosts: [{ id: "r", host: "example", codexHome: "/secret" }] },
    { museTrackedIds: ["one"] }, { grokBotTrackedBotIds: ["two"] },
  ]) {
    assert.notEqual(key(patch), key());
    assert.ok(!key(patch).includes("secret"));
  }
});

test("上一版分区升级只复用相同扫描范围的 SQLite 和 gzip，不覆盖旧分区", async () => {
  await withTempDir(async dir => {
    const db = openLocalStateDb(path.join(dir, "state.sqlite"));
    try {
      const seed = new AgentUsage();
      seed.ensureFile("one", "claude").sid = "kept";
      seed.ensureFile(path.join(dir, "missing.jsonl"), "codex").sid = "missing";
      seed.meta.set("missing", { agent: "codex", state: "wait" });
      const oldKey = usageCacheKey(seed).replace(/^usage-v\d+-/, "usage-v47-");
      assert.notEqual(usageCacheKey(seed), oldKey);
      assert.ok(saveUsageCacheSqlite(seed, db, oldKey));
      db.syncUsageCache(oldKey, { kv: { v: 47 } });
      const oldFile = path.join(dir, oldKey + ".json.gz");
      fs.writeFileSync(oldFile, gzipSync(JSON.stringify({ ...JSON.parse(seed.cacheJSON()), v: 47 })));
      for (const sqlite of [true, false]) {
        const load = u => sqlite ? loadUsageCacheSqlite(u, db, undefined, {}) : u.loadCache(usageCachePath(u, dir), {});
        assert.equal(await load(new AgentUsage({ settings: { agentHistory: { codex: 3 } } })), false);
        const current = new AgentUsage();
        assert.ok(await load(current));
        assert.equal(current.files.get("one").sid, "kept");
        assert.ok(current.pendingReplaySids.has("missing"));
        assert.equal(current.meta.has("missing"), false);
        assert.ok(current.dirty);
        if (sqlite) assert.ok(saveUsageCacheSqlite(current, db));
        else assert.ok(await current.saveCache(usageCachePath(current, dir)));
      }
      assert.equal(db.loadUsageCache(oldKey).kv.v, 47);
      assert.ok(fs.existsSync(oldFile));
    } finally { db.close(); }
  });
});

test("legacy SQLite migration copies unchanged rows once and survives a concurrent old writer", async () => {
  await withTempDir(async dir => {
    const db = openLocalStateDb(path.join(dir, "cache.sqlite"));
    try {
      const seed = new AgentUsage();
      seed.ensureFile("one", "codex").sid = "kept";
      seed.meta.set("kept", { agent: "codex", sid: "kept" });
      seed.meta.set("ghost", { agent: "codex", sid: "ghost" });
      assert.ok(saveUsageCacheSqlite(seed, db, "cutoff:0"));
      db.syncUsageCache("cutoff:0", { kv: { v: 46 } });
      const migrated = new AgentUsage();
      assert.ok(loadUsageCacheSqlite(migrated, db));
      assert.ok(migrated.dirty);
      assert.ok(!migrated.meta.has("ghost"));
      assert.ok(saveUsageCacheSqlite(migrated, db));
      assert.equal(db.loadUsageCache("cutoff:0").kv.v, 46);
      db.syncUsageCache("cutoff:0", { kv: { v: 44 }, reset: true });
      const current = new AgentUsage();
      assert.ok(loadUsageCacheSqlite(current, db));
      assert.equal(current.files.get("one").sid, "kept");
      assert.ok(current.meta.has("kept"));
      assert.equal(db.loadUsageCache(usageCacheKey(current)).kv.v, USAGE_CACHE_VERSION);
      assert.equal(db.loadUsageCache("cutoff:0").kv.v, 44);
    } finally { db.close(); }
  });
});

test("cutoff-only legacy rows from a different vault do not seed an unrelated scope", async () => {
  await withTempDir(async dir => {
    const db = openLocalStateDb(path.join(dir, "old.sqlite"));
    try {
      const u = new AgentUsage();
      for (const id of ["mine", "unrelated"]) {
        u.ensureFile(id, "codex").sid = id;
        u.meta.set(id, { sid: id, agent: "codex" });
      }
      u.clientTitles = new Set(["mine", "unrelated"]);
      u.customTitles.add("unrelated");
      u.cursorParents.set("unrelated", "other");
      u.delegatedOwners.set("unrelated", new Map([["codex", "other"]]));
      u.delegatedOwners.set("hidden", new Map([["codex", "mine"]]));
      saveUsageCacheSqlite(u, db, "cutoff:0");
      db.syncUsageCache("cutoff:0", { kv: { v: 46 } });
      const next = new AgentUsage();
      assert.ok(loadUsageCacheSqlite(next, db, undefined, { today: { list: [{ sid: "mine" }] } }));
      assert.deepEqual([...next.meta.keys()], ["mine"]);
      assert.deepEqual([...next.files.keys()], ["mine"]);
      assert.deepEqual([...next.clientTitles], ["mine"]);
      assert.equal(next.customTitles.size, 0);
      assert.equal(next.cursorParents.size, 0);
      assert.equal(next.subagentSids.size, 0);
      assert.deepEqual([...next.delegatedOwners.keys()], ["hidden"]);
      assert.equal(loadUsageCacheSqlite(new AgentUsage(), db, undefined, {}), false);
    } finally { db.close(); }
  });
});

for (const mode of ["SQLite", "gzip"]) test(`Codex 最后一份有效日志换 ID 后增量扫描、Worker 合并和 ${mode} 恢复都暂停旧会话写回`, async t => {
  await withTempDir(async dir => {
    const oldHome = process.env.CODEX_HOME;
    process.env.CODEX_HOME = dir;
    t.after(() => { if (oldHome === undefined) delete process.env.CODEX_HOME; else process.env.CODEX_HOME = oldHome; });
    const db = mode === "SQLite" ? openLocalStateDb(path.join(dir, "state.sqlite")) : null;
    if (mode === "SQLite") assert.ok(db?.isOpen());
    const cache = path.join(dir, "cache.gz");
    const save = u => db ? saveUsageCacheSqlite(u, db) : u.saveCache(cache);
    const load = u => db ? loadUsageCacheSqlite(u, db) : u.loadCache(cache);
    const old = "11111111-2222-4333-8444-555555555555", next = "66666666-2222-4333-8444-555555555555";
    const a = path.join(dir, "a.jsonl"), b = path.join(dir, "b.jsonl");
    const timestamp = new Date().toISOString();
    const log = (id, text) => JSON.stringify({ timestamp, type: "session_meta", payload: { id, cwd: dir } }) + "\n"
      + JSON.stringify({ timestamp, type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text }] } }) + "\n";
    const note = `- DOING 共享任务 ^ad-shared\n\t- 🔗 [Codex](codex://threads/${old})\n\t- 手写 [[保留]]`;
    const update = usage => {
      usage.archived.add(old);
      return new JournalSync({ usage, settings: {}, jobs: {} }).keywords(note);
    };
    try {
      const seed = new AgentUsage();
      for (const file of [a, b]) {
        fs.writeFileSync(file, log(old, path.basename(file)));
        await seed.readJsonl(file, "codex", fs.statSync(file), new Set());
      }
      const [day] = seed.files.get(a).days.keys();
      assert.ok(await save(seed));
      fs.unlinkSync(a);
      const worker = new AgentUsage(), host = new AgentUsage(), restored = new AgentUsage();
      assert.ok(await load(worker));
      worker.roots = () => [[dir, "codex"]];
      const files = new Map(), meta = new Map();
      const merge = () => applyScanDelta(host, computeScanDelta(worker, files, meta));
      merge();
      assert.match(update(host), /^- DONE/, "仍有有效日志时允许归档");
      fs.writeFileSync(b, log(next, "新会话"));
      await worker.scan({ agent: "codex" });
      merge();
      assert.ok(await save(worker));
      assert.ok(await load(restored));
      const paths = [worker, host, restored];
      assert.deepEqual(paths.map(update), [note, note, note], "增量、Worker 合并、缓存恢复均不得归档旧任务");
      for (const usage of paths) {
        assert.equal(canWriteSession(usage, old), false);
        assert.equal(usage.meta.has(old), false);
        assert.equal(canWriteSession(usage, next), true);
        assert.ok(usage.meta.has(next));
        assert.equal(usage.summary(day).prompts, 2);
      }
      fs.writeFileSync(a, log(old, "a.jsonl"));
      await worker.scan({ agent: "codex" });
      merge();
      assert.match(update(host), /^- DONE/, "原日志恢复后重新放行");
      assert.equal(host.summary(day).prompts, 2);
    } finally { db?.close(); }
  });
});

test("Codex 同一日志在增量、恢复、Worker 重启和降级后保持归属、用量与日记一致", async t => {
  const { scanNow, AgentUsage, JournalSync, canWriteSession, sessionProjectResolver } = await loadPluginBundle(`
    export { scanNow } from "./src/host/scan-coordinator.js";
    export { AgentUsage } from "./src/tracking/readers.js";
    export { JournalSync } from "./src/journal/sync.js";
    export { canWriteSession } from "./src/journal/session-state.js";
    export { sessionProjectResolver } from "./src/projects/folders.js";
  `);
  await withTempDir(async home => {
    const codex = path.join(home, ".codex");
    for (const [key, value] of Object.entries({ HOME: home, USERPROFILE: home, CODEX_HOME: codex })) {
      const old = process.env[key];
      t.after(() => { if (old === undefined) delete process.env[key]; else process.env[key] = old; });
      process.env[key] = value;
    }
    const sid = "11111111-2222-4333-8444-555555555555";
    const file = path.join(codex, "sessions", `rollout-${sid}.jsonl`);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const root = path.join(home, "primary").replaceAll("\\", "/");
    const source = path.join(home, "secondary").replaceAll("\\", "/");
    const cwd = source + "/src";
    const settings = deepMerge(DEFAULTS, {
      dayCutoff: 0, agents: Object.fromEntries(AGENT_ORDER.map(id => [id, id === "codex"])),
      primaryAgents: ["codex"], agentHistory: { codex: 30 }, historyScopeVersion: HISTORY_SCOPE_VERSION,
      projectFolders: { Alpha: root },
      ui: { sidebarProjects: { journalLinks: [{ source, name: "Alpha", path: root }] } },
    });
    const start = new Date().setHours(12, 0, 0, 0);
    const day = dayKey(start, settings);
    const line = (min, type, payload) => JSON.stringify({ timestamp: new Date(start + min * 60000).toISOString(), type, payload }) + "\n";
    const turn = (min, n) => line(min, "response_item", {
      type: "message", role: "user", content: [{ type: "input_text", text: "问题 " + n }],
    }) + line(min + 2, "event_msg", { type: "token_count", info: { total_token_usage: {
      input_tokens: 20 * n, cached_input_tokens: 5 * n, output_tokens: 8 * n,
    } } }) + line(min + 2, "event_msg", { type: "task_complete" });
    const first = line(0, "session_meta", { id: sid, cwd }) + turn(0, 1);
    // Ancestor headers can be replayed mid-file. Never adopt their identity or directory.
    const append = line(3, "session_meta", { id: "ancestor", cwd: root }) + turn(3, 2);
    const link = `[Codex](codex://threads/${sid})`;
    const original = `- DOING 🤖 **主任务** ^ad-replay\n\t- 🔗 ${link}`;
    let syncedNote;

    for (const mode of ["SQLite + Worker", "无 SQLite", "无 Worker"]) {
      const db = mode === "无 SQLite" ? null : openLocalStateDb(path.join(home, mode + ".sqlite"));
      if (mode !== "无 SQLite") assert.ok(db?.isOpen(), mode);
      const newWorker = () => mode === "无 Worker" ? null : new ScanWorkerClient({
        workerScriptPath: path.resolve(import.meta.dirname, "../src/tracking/scan-worker.js"), timeoutMs: 15000,
      });
      const freshUsage = () => new AgentUsage({ cfg: settings, settings });
      const plugin = {
        settings, usage: freshUsage(), localStateDb: db, usageCacheFile: path.join(home, mode + ".gz"),
        scanWorker: newWorker(), _enableScanWorker: true, store: { merge() {}, prune() {} },
        delegator: { resolveHandoffs() {} }, refreshUI() {}, notice: assert.fail,
      };
      let note = original;
      const check = (stage, n, pending = false) => {
        const label = mode + " / " + stage;
        const { usage } = plugin;
        const summary = usage.summary(day);
        assert.deepEqual(usage.errors, [], label);
        assert.deepEqual(summary?.list.map(s => [s.sid, s.cwd]), [[sid, cwd]], label);
        const project = sessionProjectResolver(settings)(summary.list[0]);
        assert.deepEqual(project, {
          projectId: sidebarProjectKey({ cwd: root }), projectName: "Alpha", dispatchRoot: root, sourceCwd: cwd, matchedBy: "journal-link",
        }, label);
        assert.deepEqual([...usage.meta.keys()], pending ? [] : [sid], label);
        assert.equal(usage.isSubagentSession(sid), false, label);
        assert.equal(canWriteSession(usage, sid), !pending, label);
        const minutes = n === 1 ? 2 : 5;
        assert.deepEqual([summary.prompts, summary.calls, summary.fresh, summary.cached, summary.out, summary.wall],
          [n, n, 15 * n, 5 * n, 8 * n, minutes], label);
        const sync = new JournalSync(plugin);
        const update = text => sync.keywords(text, null, { noteDay: day });
        if (pending) {
          assert.equal(update(original), original, label);
          assert.equal(update(note), note, label);
          return;
        }
        const meta = usage.meta.get(sid);
        assert.deepEqual([meta.cwd, meta.turns, meta.fresh, meta.cached, meta.out], [cwd, n, 15 * n, 5 * n, 8 * n], label);
        const next = update(note);
        assert.match(next, /^- TOREVIEW /, label);
        assert.match(next, new RegExp(`共 ${minutes}m`), label);
        assert.equal(next.match(/^- /gm)?.length, 1, label + " / 任务数");
        assert.equal(next.split(link).length - 1, 1, label + " / 会话链接");
        assert.equal(next.split("⏱").length - 1, 1, label + " / 计时行");
        assert.equal(update(next), next, label);
        if (n === 2) {
          syncedNote ??= next;
          assert.equal(next, syncedNote, label);
        }
        note = next;
      };
      const scan = async (stage, n, { pending = false, force = false } = {}) => {
        const result = await scanNow(plugin, force, { manual: true });
        await plugin.usage._cacheWrite;
        assert.equal(result.files, 1, mode + " / " + stage);
        if (plugin.scanWorker) assert.ok(plugin.scanWorker.isWarm, mode + " / " + stage);
        check(stage, n, pending);
      };
      try {
        fs.writeFileSync(file, first);
        await scan("首次", 1);
        fs.appendFileSync(file, append);
        plugin.usage.savedAt = 0; // Make the incremental save eligible without waiting for the throttle.
        await scan("增量", 2);
        await scan("重复", 2);
        await plugin.scanWorker?.dispose();
        plugin.usage = freshUsage();
        assert.ok(db ? loadUsageCacheSqlite(plugin.usage, db) : await plugin.usage.loadCache(plugin.usageCacheFile), mode + " / 缓存恢复");
        check("缓存恢复", 2);
        plugin.scanWorker = newWorker();
        const restart = plugin.scanWorker && t.mock.method(plugin.scanWorker, "scan");
        await scan("重启", 2);
        if (restart) {
          const call = restart.mock.calls[0];
          assert.ok((await call.result).ok, mode + " / 冷启动不能静默回退");
          if (db) assert.equal(call.arguments[0].seedFileStamps.length, 1, "从 SQLite 恢复后带入文件指纹");
          restart.mock.restore();
        }

        if (db && plugin.scanWorker) {
          const failed = t.mock.method(plugin.scanWorker, "scan", async () => { throw new Error("worker offline"); }, { times: 1 });
          await scan("Worker 异常后主线程全量重放", 2, { force: true });
          assert.equal(failed.mock.callCount(), 1);
        }

        // Current caches must also suspend writes when the only source disappears.
        await plugin.scanWorker?.dispose();
        fs.unlinkSync(file);
        plugin.usage = freshUsage();
        assert.ok(db ? loadUsageCacheSqlite(plugin.usage, db) : await plugin.usage.loadCache(plugin.usageCacheFile), mode);
        check("普通缓存缺源", 2, true);
        plugin.scanWorker = newWorker();
        await scan("缺源重启", 2, { pending: true });
        fs.writeFileSync(file, turn(0, 1));
        await scan("普通缓存缺头", 2, { pending: true });
        fs.writeFileSync(file, first + append);
        await scan("普通缓存恢复原日志", 2);

        // A pre-header-validation cache retains usage, but must not grant write access.
        await plugin.scanWorker?.dispose();
        const legacy = JSON.parse(plugin.usage.cacheJSON());
        legacy.v = 45;
        fs.writeFileSync(plugin.usageCacheFile, gzipSync(JSON.stringify(legacy)));
        plugin.usage = freshUsage();
        assert.ok(await plugin.usage.loadCache(plugin.usageCacheFile), mode);
        if (db) assert.ok(saveUsageCacheSqlite(plugin.usage, db), mode);
        check("旧缓存待核验", 2, true);
        plugin.scanWorker = newWorker();
        fs.writeFileSync(file, turn(0, 1));
        await scan("缺头回放失败", 2, { pending: true });
        fs.writeFileSync(file, first + append);
        await scan("恢复原日志", 2);
        await scan("重复回放", 2, { force: true });
      } finally {
        await plugin.scanWorker?.dispose();
        db?.close();
      }
    }
  });
});

test("启动压缩只重编码过期轮次，落盘与全量同步一致，后续修改仍被识别", async () => {
  await withTempDir(async dir => {
    const db = openLocalStateDb(path.join(dir, "state.sqlite"));
    try {
      const u = new AgentUsage();
      const now = Date.now();
      for (const sid of ["parent", "fork"]) {
        const fc = u.ensureFile(path.join(dir, sid + ".jsonl"), "claude");
        fc.mtime = now;
        u.meta.set(sid, { sid, agent: "claude", rounds: [{ ask: sid }], out: 23,
          ...(sid === "fork" ? { continuationOf: "parent", lastAt: now } : { lastAt: 1 }) });
      }
      assert.ok(saveUsageCacheSqlite(u, db));
      const reference = new AgentUsage();
      assert.ok(loadUsageCacheSqlite(reference, db));
      compactSettledUsage(reference);
      const restored = new AgentUsage();
      const key = usageCacheKey(u);
      assert.ok(restoreUsageCacheSqlite(restored, db, {}));
      const actual = db.loadUsageCache(key);
      assert.deepEqual(restored.meta, reference.meta);
      assert.equal(restored.dirty, false);
      assert.ok(saveUsageCacheSqlite(reference, db));
      assert.deepEqual(actual, db.loadUsageCache(key));
      assert.deepEqual(restored._sqliteFileStamps, reference._sqliteFileStamps);
      assert.deepEqual(restored._sqliteMetaJson, reference._sqliteMetaJson);
      const parent = restored.files.get(path.join(dir, "parent.jsonl"));
      parent.offset = 42;
      restored.meta.get("fork").out++;
      assert.ok(saveUsageCacheSqlite(restored, db));
      assert.ok(loadUsageCacheSqlite(reference, db));
      assert.equal(reference.files.get(parent.path).offset, 42);
      assert.equal(reference.meta.get("fork").out, 24);
      assert.equal(reference.meta.get("fork").continuationOf, "parent");

      parent.mtime = 1;
      parent.rounds = { list: [{ ask: "保留最近一轮" }], seen: new Set(["a"]) };
      restored.meta.get("parent").lastAt = now;
      restored.meta.get("fork").lastAt = 1;
      assert.ok(saveUsageCacheSqlite(restored, db));
      const before = db.loadUsageCache(key);
      const pending = new AgentUsage();
      pending._invalidatedDays.add("2026_12_01");
      assert.ok(restoreUsageCacheSqlite(pending, db, {}));
      assert.equal(pending.dirty, true);
      assert.deepEqual(db.loadUsageCache(key), before);
      assert.ok(restoreUsageCacheSqlite(new AgentUsage(), db, {}));
      const reloaded = new AgentUsage();
      assert.ok(loadUsageCacheSqlite(reloaded, db));
      assert.ok(reloaded.files.get(parent.path).compacted);
      assert.deepEqual(reloaded.meta.get("parent").rounds, parent.rounds.list);
      assert.equal(reloaded.meta.get("fork").rounds, undefined);
      assert.equal(reloaded.meta.get("fork").turns, 1);
      assert.equal(reloaded.meta.get("fork").continuationOf, "parent");
    } finally { db.close(); }
  });
});
