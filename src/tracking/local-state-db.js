// Unified local WAL-mode SQLite store (~/.agent-deck/state.sqlite) for volatile
// plugin runtime state and incremental session parse caches.
// All tables are derived or local-only; Markdown remains the sole source of truth.

import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { renameWithRetrySync, rmWithRetrySync, vaultStateKey } from "../infra/platform.js";
import { loadNodeSqlite } from "../infra/sqlite.js";

export { vaultStateKey };
export const LOCAL_STATE_DB_VERSION = 2;
export const RUNTIME_STATE_KEYS = Object.freeze([
  "jobs",
  "autoLogState",
  "autoLogSeen",
  "workbenchWaves",
  "lastScan",
  "workLog",
  "menuBarAutoTitles",
  "menuBarPinnedSids",
  "ambientSids",
  "autoLogSummaries",
  "autoLogDetailHistory",
  "noteDispatchSessions",
  "journalOrganizePrompt",
  "harnessesDetected",
  "cursorHooksPrompted",
  "traeHooksPrompted",
  "menuBarMigrated",
  "viewOpened",
  "welcomeShowcaseVersion",
  "updateCheckLastAt",
  "updateLatestVersion",
  "updateLatestUrl",
  "scheduleEnabledAt",
  "doneCleanupAt",
]);

export const LOCAL_CONFIG_KEYS = Object.freeze([
  "projectFolders",
  "delegateLocalPaths",
  "cliTerminal",
  "cliOpen",
  "showMenuBar",
  "menuBarHotkey",
  "menuBarHideNautilus",
  "customTrackingAgents",
  "customAcpAgents",
  "lastTaskExportDir",
  "dreamLocal",
  "sidebarProjectsLocal",
]);

export const LOCAL_CONFIG_DERIVED_KEYS = Object.freeze([
  "resolvedUiLanguage",
]);

function createSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (
      k TEXT PRIMARY KEY,
      v TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS runtime_state (
      vault_key TEXT NOT NULL,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (vault_key, key)
    );
    CREATE TABLE IF NOT EXISTS local_config (
      vault_key TEXT NOT NULL,
      key TEXT NOT NULL,
      value_json TEXT NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (vault_key, key)
    );
    CREATE TABLE IF NOT EXISTS usage_files (
      cache_key TEXT NOT NULL,
      path TEXT NOT NULL,
      agent TEXT NOT NULL,
      mtime REAL NOT NULL,
      size INTEGER NOT NULL,
      offset INTEGER NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (cache_key, path)
    );
    CREATE TABLE IF NOT EXISTS usage_meta (
      cache_key TEXT NOT NULL,
      sid TEXT NOT NULL,
      payload_json TEXT NOT NULL,
      PRIMARY KEY (cache_key, sid)
    );
    CREATE TABLE IF NOT EXISTS usage_kv (
      cache_key TEXT NOT NULL,
      k TEXT NOT NULL,
      value_json TEXT NOT NULL,
      PRIMARY KEY (cache_key, k)
    );
  `);
}

function initDatabase(DatabaseSync, dbPath) {
  const db = new DatabaseSync(dbPath);
  let inTx = false;
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;");
    try {
      const curVer = db.prepare("SELECT v FROM meta WHERE k = ?").get("schema_version")?.v || "";
      if (curVer === String(LOCAL_STATE_DB_VERSION)) {
        const jm = String(db.prepare("PRAGMA journal_mode").get()?.journal_mode || "").toLowerCase();
        if (jm !== "wal") db.exec("PRAGMA journal_mode = WAL;");
        return db;
      }
    } catch { /* fresh or uninitialized schema; create below */ }
    db.exec("PRAGMA journal_mode = WAL;");
    db.exec("BEGIN IMMEDIATE");
    inTx = true;
    createSchema(db);
    const getMeta = db.prepare("SELECT v FROM meta WHERE k = ?");
    const curVer = getMeta.get("schema_version")?.v || "";
    if (curVer === "1") {
      // Lossless v1 -> v2 upgrade: add local_config without dropping existing runtime_state or usage cache tables.
      db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)").run("schema_version", String(LOCAL_STATE_DB_VERSION));
    } else if (curVer !== String(LOCAL_STATE_DB_VERSION)) {
      db.exec("DROP TABLE IF EXISTS usage_files; DROP TABLE IF EXISTS usage_meta; DROP TABLE IF EXISTS usage_kv;");
      createSchema(db);
      db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)").run("schema_version", String(LOCAL_STATE_DB_VERSION));
    }
    db.exec("COMMIT");
    inTx = false;
    return db;
  } catch (err) {
    if (inTx) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
    }
    try { db.close(); } catch { /* ignore */ }
    throw err;
  }
}

function isCorruptDbError(err) {
  if (!err) return false;
  const code = Number(err.errcode);
  if (code === 11 || code === 26) return true;
  const msg = `${err.errstr || ""} ${err.message || ""}`;
  return /\b(?:sqlite_corrupt|sqlite_notadb)\b|not a database|malformed|corrupt/i.test(msg);
}

function isTransientLockError(err) {
  if (!err) return false;
  const code = Number(err.errcode);
  if (code === 5 || code === 6) return true;
  if (err.code === "EBUSY" || err.code === "EPERM" || err.code === "EACCES") return true;
  const msg = `${err.errstr || ""} ${err.message || ""}`;
  return /\b(?:sqlite_busy|sqlite_locked)\b|database is locked|database table is locked/i.test(msg);
}

function sleepBriefSync(ms) {
  if (!(ms > 0)) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    return;
  } catch { /* SharedArrayBuffer unavailable */ }
  const until = Date.now() + ms;
  while (Date.now() < until) { /* bounded fallback spin */ }
}

function quarantineCorruptDb(dbPath) {
  const stamp = Date.now();
  for (const suffix of ["", "-wal", "-shm"]) {
    const file = `${dbPath}${suffix}`;
    try {
      if (!fs.existsSync(file)) continue;
      if (suffix) rmWithRetrySync(file, { recursive: false, force: true });
      else renameWithRetrySync(file, `${file}.corrupt-${stamp}`);
    } catch {
      try { rmWithRetrySync(file, { recursive: false, force: true }); } catch { /* ignore */ }
    }
  }
}

/**
 * Open or initialize the unified local SQLite state/cache database.
 * Returns `null` when `node:sqlite` is unavailable so callers can degrade cleanly.
 */
export function openLocalStateDb(dbPath, { loadSqlite = loadNodeSqlite, maxLockRetries = 3, retryDelayMs = 40, sleepSync = null } = {}) {
  const cleanPath = String(dbPath || "").trim();
  if (!cleanPath) return null;
  const sqlite = loadSqlite();
  if (!sqlite?.DatabaseSync) return null;

  const sleep = typeof sleepSync === "function" ? sleepSync : sleepBriefSync;
  fs.mkdirSync(path.dirname(cleanPath), { recursive: true });
  let db;
  for (let attempt = 0; ; attempt++) {
    try {
      db = initDatabase(sqlite.DatabaseSync, cleanPath);
      break;
    } catch (err) {
      if (isTransientLockError(err) && attempt < maxLockRetries) {
        sleep(retryDelayMs * (attempt + 1));
        continue;
      }
      if (isCorruptDbError(err)) {
        try {
          quarantineCorruptDb(cleanPath);
          db = initDatabase(sqlite.DatabaseSync, cleanPath);
          break;
        } catch {
          return null;
        }
      }
      return null;
    }
  }

  let closed = false;
  const isOpen = () => !closed && Boolean(db);

  const getRuntimeState = (vaultKey, keys = RUNTIME_STATE_KEYS) => {
    const values = {};
    const presentKeys = new Set();
    if (!isOpen()) return { values, presentKeys };
    const vk = String(vaultKey || "default");
    const want = new Set(Array.isArray(keys) ? keys : RUNTIME_STATE_KEYS);
    const rows = db.prepare("SELECT key, value_json FROM runtime_state WHERE vault_key = ?").all(vk);
    for (const row of rows) {
      if (!want.has(row.key)) continue;
      try {
        values[row.key] = JSON.parse(row.value_json);
        presentKeys.add(row.key);
      } catch { /* ignore corrupt entry */ }
    }
    return { values, presentKeys };
  };

  const setRuntimeState = (vaultKey, entries = {}) => {
    if (!isOpen() || !entries || typeof entries !== "object") return false;
    const pairs = Object.entries(entries).filter(([k, v]) => k && v !== undefined);
    if (!pairs.length) return true;
    const vk = String(vaultKey || "default");
    const now = Date.now();
    const upsert = db.prepare(
      "INSERT OR REPLACE INTO runtime_state (vault_key, key, value_json, updated_at) VALUES (?, ?, ?, ?)",
    );
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const [k, v] of pairs) {
        upsert.run(vk, k, JSON.stringify(v), now);
      }
      db.exec("COMMIT");
      return true;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
  };

  const getLocalConfig = (vaultKey, keys = LOCAL_CONFIG_KEYS) => {
    const values = {};
    const presentKeys = new Set();
    if (!isOpen()) return { values, presentKeys };
    const vk = String(vaultKey || "default");
    const want = new Set(Array.isArray(keys) ? keys : LOCAL_CONFIG_KEYS);
    const rows = db.prepare("SELECT key, value_json FROM local_config WHERE vault_key = ?").all(vk);
    for (const row of rows) {
      if (!want.has(row.key)) continue;
      try {
        values[row.key] = JSON.parse(row.value_json);
        presentKeys.add(row.key);
      } catch { /* ignore corrupt entry */ }
    }
    return { values, presentKeys };
  };

  const setLocalConfig = (vaultKey, entries = {}) => {
    if (!isOpen() || !entries || typeof entries !== "object") return false;
    const pairs = Object.entries(entries).filter(([k, v]) => k && v !== undefined);
    if (!pairs.length) return true;
    const vk = String(vaultKey || "default");
    const now = Date.now();
    const upsert = db.prepare(
      "INSERT OR REPLACE INTO local_config (vault_key, key, value_json, updated_at) VALUES (?, ?, ?, ?)",
    );
    const del = db.prepare("DELETE FROM local_config WHERE vault_key = ? AND key = ?");
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const [k, v] of pairs) {
        if (v === null) del.run(vk, k);
        else upsert.run(vk, k, JSON.stringify(v), now);
      }
      db.exec("COMMIT");
      return true;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
  };

  const getOrCreateDeviceId = () => {
    if (!isOpen()) return "";
    const existing = String(db.prepare("SELECT v FROM meta WHERE k = ?").get("device_id")?.v || "").trim();
    if (/^[0-9a-f]{8,}$/i.test(existing)) return existing.toLowerCase();
    const created = randomBytes(4).toString("hex");
    db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)").run("device_id", created);
    return created;
  };

  const loadUsageCache = (cacheKey) => {
    if (!isOpen()) return null;
    const ck = String(cacheKey || "cutoff:0");
    const kvRows = db.prepare("SELECT k, value_json FROM usage_kv WHERE cache_key = ?").all(ck);
    if (!kvRows.length) return null;
    const kv = {};
    for (const row of kvRows) {
      try { kv[row.k] = JSON.parse(row.value_json); } catch { return null; }
    }
    if (kv.v === undefined) return null;
    const fileRows = db.prepare("SELECT path, payload_json FROM usage_files WHERE cache_key = ?").all(ck);
    const metaRows = db.prepare("SELECT sid, payload_json FROM usage_meta WHERE cache_key = ?").all(ck);
    const files = [];
    for (const row of fileRows) {
      try {
        files.push({ path: row.path, payloadJson: row.payload_json, entry: JSON.parse(row.payload_json) });
      } catch { /* skip corrupt row */ }
    }
    const meta = [];
    for (const row of metaRows) {
      try {
        meta.push({ sid: row.sid, payloadJson: row.payload_json, entry: JSON.parse(row.payload_json) });
      } catch { /* skip corrupt row */ }
    }
    return { kv, files, meta };
  };

  const WAL_CHECKPOINT_THRESHOLD_BYTES = 8 * 1024 * 1024;
  const AUTO_VACUUM_FREELIST_BYTES = 16 * 1024 * 1024;

  const checkpoint = ({ mode = "TRUNCATE", vacuumIfFreedBytes = 0 } = {}) => {
    if (!isOpen()) return false;
    const upper = String(mode || "TRUNCATE").toUpperCase();
    const safeMode = ["PASSIVE", "FULL", "RESTART", "TRUNCATE"].includes(upper) ? upper : "TRUNCATE";
    try {
      db.exec(`PRAGMA wal_checkpoint(${safeMode});`);
      if (vacuumIfFreedBytes > 0) {
        const pageSize = Number(db.prepare("PRAGMA page_size").get()?.page_size) || 0;
        const pageCount = Number(db.prepare("PRAGMA page_count").get()?.page_count) || 0;
        const freelistCount = Number(db.prepare("PRAGMA freelist_count").get()?.freelist_count) || 0;
        const freelistBytes = freelistCount * pageSize;
        if (pageSize > 0 && freelistBytes >= vacuumIfFreedBytes && (freelistCount * 5 >= pageCount || freelistBytes >= 32 * 1024 * 1024)) {
          db.exec("VACUUM;");
          db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
        }
      }
      return true;
    } catch {
      return false;
    }
  };

  const syncUsageCache = (cacheKey, {
    kv = {},
    upsertedFiles = [],
    deletedFilePaths = [],
    upsertedMeta = [],
    deletedMetaSids = [],
    reset = false,
  } = {}) => {
    if (!isOpen()) return false;
    const ck = String(cacheKey || "cutoff:0");
    const delFile = db.prepare("DELETE FROM usage_files WHERE cache_key = ? AND path = ?");
    const upsertFile = db.prepare(
      "INSERT OR REPLACE INTO usage_files (cache_key, path, agent, mtime, size, offset, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
    );
    const delMeta = db.prepare("DELETE FROM usage_meta WHERE cache_key = ? AND sid = ?");
    const upsertMeta = db.prepare(
      "INSERT OR REPLACE INTO usage_meta (cache_key, sid, payload_json) VALUES (?, ?, ?)",
    );
    const upsertKv = db.prepare(
      "INSERT OR REPLACE INTO usage_kv (cache_key, k, value_json) VALUES (?, ?, ?)",
    );

    db.exec("BEGIN IMMEDIATE");
    try {
      if (reset) {
        db.prepare("DELETE FROM usage_files WHERE cache_key = ?").run(ck);
        db.prepare("DELETE FROM usage_meta WHERE cache_key = ?").run(ck);
        db.prepare("DELETE FROM usage_kv WHERE cache_key = ?").run(ck);
      }
      for (const p of deletedFilePaths) delFile.run(ck, p);
      for (const f of upsertedFiles) {
        upsertFile.run(
          ck,
          f.path,
          String(f.agent || ""),
          Number(f.mtime) || 0,
          Number(f.size) || 0,
          Number(f.offset) || 0,
          f.payloadJson,
        );
      }
      for (const sid of deletedMetaSids) delMeta.run(ck, sid);
      for (const m of upsertedMeta) upsertMeta.run(ck, m.sid, m.payloadJson);
      for (const [k, v] of Object.entries(kv || {})) {
        if (v !== undefined) upsertKv.run(ck, k, JSON.stringify(v));
      }
      db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }

    const totalChanges = upsertedFiles.length + deletedFilePaths.length + upsertedMeta.length + deletedMetaSids.length;
    let walLarge = false;
    try {
      walLarge = fs.statSync(`${cleanPath}-wal`).size >= WAL_CHECKPOINT_THRESHOLD_BYTES;
    } catch { /* no wal file */ }
    if (reset || totalChanges >= 100 || walLarge) {
      checkpoint({ mode: "TRUNCATE", vacuumIfFreedBytes: AUTO_VACUUM_FREELIST_BYTES });
    }
    return true;
  };

  const clearUsageCache = (cacheKey = null) => {
    if (!isOpen()) return false;
    db.exec("BEGIN IMMEDIATE");
    try {
      if (cacheKey) {
        const ck = String(cacheKey);
        db.prepare("DELETE FROM usage_files WHERE cache_key = ?").run(ck);
        db.prepare("DELETE FROM usage_meta WHERE cache_key = ?").run(ck);
        db.prepare("DELETE FROM usage_kv WHERE cache_key = ?").run(ck);
      } else {
        db.exec("DELETE FROM usage_files; DELETE FROM usage_meta; DELETE FROM usage_kv;");
      }
      db.exec("COMMIT");
      return true;
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
  };

  const pruneStaleUsageCaches = ({ keepKeys = [], staleAgeMs = 30 * 86400000, now = Date.now() } = {}) => {
    if (!isOpen()) return { prunedKeys: [] };
    const keep = new Set((Array.isArray(keepKeys) ? keepKeys : []).map((k) => String(k || "")).filter(Boolean));
    const keyRows = db.prepare(`
      SELECT DISTINCT cache_key FROM usage_kv
      UNION SELECT DISTINCT cache_key FROM usage_files
      UNION SELECT DISTINCT cache_key FROM usage_meta
    `).all();
    const countKv = db.prepare("SELECT COUNT(*) AS n FROM usage_kv WHERE cache_key = ?");
    const getLastScan = db.prepare("SELECT value_json FROM usage_kv WHERE cache_key = ? AND k = 'lastScan'");
    const prunedKeys = [];
    for (const row of keyRows) {
      const ck = String(row?.cache_key || "");
      if (!ck || keep.has(ck)) continue;
      const kvCount = Number(countKv.get(ck)?.n) || 0;
      if (kvCount === 0) {
        prunedKeys.push(ck);
        continue;
      }
      const rawScan = getLastScan.get(ck)?.value_json;
      let lastScan = 0;
      if (rawScan !== undefined) {
        try { lastScan = Number(JSON.parse(rawScan)) || 0; } catch { lastScan = 0; }
      }
      if (lastScan > 0 && now - lastScan > staleAgeMs) {
        prunedKeys.push(ck);
      }
    }
    if (!prunedKeys.length) return { prunedKeys };
    const delFiles = db.prepare("DELETE FROM usage_files WHERE cache_key = ?");
    const delMeta = db.prepare("DELETE FROM usage_meta WHERE cache_key = ?");
    const delKv = db.prepare("DELETE FROM usage_kv WHERE cache_key = ?");
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const ck of prunedKeys) {
        delFiles.run(ck);
        delMeta.run(ck);
        delKv.run(ck);
      }
      db.exec("COMMIT");
    } catch (err) {
      try { db.exec("ROLLBACK"); } catch { /* ignore */ }
      throw err;
    }
    checkpoint({ mode: "TRUNCATE", vacuumIfFreedBytes: AUTO_VACUUM_FREELIST_BYTES });
    return { prunedKeys };
  };

  const close = () => {
    if (closed) return;
    try { db?.exec("PRAGMA wal_checkpoint(TRUNCATE);"); } catch { /* ignore */ }
    closed = true;
    try { db?.close(); } catch { /* already closed */ }
    db = null;
  };

  return {
    dbPath: cleanPath,
    isOpen,
    getRuntimeState,
    setRuntimeState,
    getLocalConfig,
    setLocalConfig,
    getOrCreateDeviceId,
    loadUsageCache,
    syncUsageCache,
    clearUsageCache,
    pruneStaleUsageCaches,
    checkpoint,
    close,
  };
}
