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
} from "../src/local-state-db.js";
import {
  USAGE_CACHE_VERSION,
  usageCacheKey,
  loadUsageCacheSqlite,
  saveUsageCacheSqlite,
} from "../src/usage-cache.js";
import { AgentUsage } from "../src/readers.js";
import { AGENT_ORDER, DEFAULTS, deepMerge } from "../src/constants.js";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { loadNodeSqlite } from "../src/sqlite.js";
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
} from "../src/scan-worker-client.js";
import { computeScanDelta } from "../src/scan-worker.js";

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-state-db-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
}

test("LocalStateDb opens WAL DB, persists runtime state, recovers corrupt files, and degrades when SQLite is absent", async () => {
  assert.equal(openLocalStateDb("/tmp/unused.sqlite", { loadSqlite: () => null }), null);
  assert.equal(LOCAL_STATE_DB_VERSION, 1);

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

test("data.json config vs runtime state separation and legacy one-time migration", async () => {
  const {
    initLocalStateDb,
    savePluginJobs,
    savePluginSettings,
    saveRuntimeState,
  } = await loadPluginBundle("export { initLocalStateDb, savePluginJobs, savePluginSettings, saveRuntimeState } from './src/scan-coordinator.js';");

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

    // Bundle real src/scan-worker.js and run a real node:worker_threads scan
    const workerFile = path.join(dir, "real-worker.cjs");
    await esbuild.build({
      entryPoints: [path.resolve(import.meta.dirname, "../src/scan-worker.js")],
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
      "export { scanNow } from './src/scan-coordinator.js'; export { AgentUsage } from './src/readers.js';",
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
      usageCacheFile: "",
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
      entryPoints: [path.resolve(import.meta.dirname, "../src/scan-worker.js")],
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
  const { scheduleScan } = await loadPluginBundle("export { scheduleScan } from './src/scan-coordinator.js';");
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
    assert.equal(busyLocked, null);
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
