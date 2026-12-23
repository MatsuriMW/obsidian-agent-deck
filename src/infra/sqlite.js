// Cross-platform SQLite discovery and read-only query helpers.

import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { execFile, execFileSync } from "node:child_process";
import { pathToFileURL } from "node:url";

let cachedBin = null;
let cachedNodeSqlite = undefined;

function withoutSqliteWarning(fn) {
  const orig = process.emitWarning;
  process.emitWarning = function filteredWarning(warning, ...rest) {
    const msg = typeof warning === "string" ? warning : warning?.message || "";
    if (msg.includes("SQLite is an experimental feature")) return;
    return orig.call(this, warning, ...rest);
  };
  try {
    return fn();
  } finally {
    process.emitWarning = orig;
  }
}

/** Load built-in `node:sqlite` if the runtime exposes `DatabaseSync`, else `null`. */
export function loadNodeSqlite() {
  if (cachedNodeSqlite !== undefined) return cachedNodeSqlite;
  const modId = "node:" + "sqlite";
  const loaders = [];
  if (typeof module !== "undefined" && typeof module.require === "function") {
    loaders.push(() => module.require.bind(module));
  }
  loaders.push(() => createRequire(pathToFileURL(path.join(process.cwd(), "_")).href));
  for (const makeReq of loaders) {
    try {
      const mod = withoutSqliteWarning(() => makeReq()(modId));
      if (mod && typeof mod.DatabaseSync === "function") {
        cachedNodeSqlite = mod;
        return cachedNodeSqlite;
      }
    } catch { /* try next loader */ }
  }
  cachedNodeSqlite = null;
  return cachedNodeSqlite;
}

export function resetNodeSqliteCache() {
  cachedNodeSqlite = undefined;
}

export function hasNonEmptyWal(dbPath) {
  const candidates = [dbPath];
  try {
    const real = fs.realpathSync(dbPath);
    if (real && real !== dbPath) candidates.push(real);
  } catch { /* keep original path */ }
  for (const base of candidates) {
    try {
      if (fs.statSync(`${base}-wal`).size > 0) return true;
    } catch { /* no wal sidecar */ }
  }
  return false;
}

function stripWinLongPrefixPosix(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  if (/^(?:\\\\\?\\UNC\\|\/\/\?\/UNC\/)/i.test(s)) return "//" + s.slice(8);
  return s.replace(/^(?:\\\\\?\\|\/\/\?\/)/, "");
}

function readSqliteEnvPath(env = process.env, platform = process.platform) {
  if (!env || typeof env !== "object") return "";
  if (platform !== "win32") return String(env.PATH || "");
  let value = "";
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path" && env[key]) value = String(env[key]);
  }
  return value || String(env.PATH || "");
}

export function toSqliteUriPath(dbPath) {
  const raw = String(dbPath || "").trim();
  const isWinLiteral = /^(?:\\\\\?\\|\/\/\?\/|[a-z]:[\\/]|\\\\)/i.test(raw);
  let real = raw;
  try { real = fs.realpathSync(raw); } catch { real = isWinLiteral ? raw : path.resolve(raw); }
  const normalized = stripWinLongPrefixPosix(real).replace(/\\/g, "/");
  const isUnc = normalized.startsWith("//");
  const uriTarget = isUnc
    ? normalized.slice(2)
    : (normalized.startsWith("/") ? normalized : `/${normalized}`);
  const encoded = uriTarget
    .replace(/%/g, "%25")
    .replace(/\?/g, "%3F")
    .replace(/#/g, "%23")
    .replace(/ /g, "%20");
  return `file://${encoded}?immutable=1`;
}

const quoteWinCmdArg = (arg) => {
  const s = String(arg ?? "");
  return /[\s"&|<>^()%!]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function resolveSqliteBinary({ env = process.env, platform = process.platform, homeDir = os.homedir() } = {}) {
  if (cachedBin && fs.existsSync(cachedBin)) return cachedBin;
  const names = platform === "win32" ? ["sqlite3.exe", "sqlite3.cmd", "sqlite3"] : ["sqlite3"];
  const dirs = [];
  if (platform !== "win32") dirs.push("/usr/bin", "/opt/homebrew/bin", "/usr/local/bin");
  const delim = platform === "win32" ? ";" : ":";
  for (const entry of readSqliteEnvPath(env, platform).split(delim).filter(Boolean)) {
    dirs.push(platform === "win32" ? entry.trim().replace(/^"(.*)"$/, "$1") : entry);
  }
  if (platform === "win32") {
    dirs.push(
      path.join(env.ProgramData || "C:\\ProgramData", "chocolatey", "bin"),
      path.join(homeDir, "scoop", "shims"),
      path.join(env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local"), "Programs", "sqlite3"),
      path.join(env.LOCALAPPDATA || path.join(homeDir, "AppData", "Local"), "Microsoft", "WinGet", "Links"),
    );
  }
  for (const name of names) {
    for (const dir of dirs) {
      const candidate = path.join(dir, name);
      try {
        if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
          cachedBin = candidate;
          return candidate;
        }
      } catch { /* next candidate */ }
    }
  }
  return platform === "win32" ? "sqlite3.exe" : "sqlite3";
}

export function resetSqliteBinaryCache() {
  cachedBin = null;
}

function openNodeSqliteReadOnly(DatabaseSync, dbPath, busyTimeout) {
  try {
    return new DatabaseSync(dbPath, { readOnly: true, timeout: busyTimeout });
  } catch {
    if (!hasNonEmptyWal(dbPath)) {
      return new DatabaseSync(toSqliteUriPath(dbPath), { readOnly: true, timeout: busyTimeout });
    }
    const db = new DatabaseSync(dbPath, { timeout: busyTimeout });
    try {
      db.exec("PRAGMA query_only = ON;");
      return db;
    } catch (err) {
      try { db.close(); } catch { /* ignore */ }
      throw err;
    }
  }
}

function execSqliteCliArgs(bin, args, { timeout, maxBuffer }) {
  const isWinCmd = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(String(bin || ""));
  const cmdBin = isWinCmd ? quoteWinCmdArg(bin) : bin;
  const cmdArgs = isWinCmd ? args.map(quoteWinCmdArg) : args;
  return new Promise((resolve, reject) => {
    execFile(cmdBin, cmdArgs, { timeout, maxBuffer, shell: isWinCmd, windowsHide: true }, (err, out) => {
      if (err) return reject(err);
      try {
        const parsed = JSON.parse(String(out || "").replace(/^\uFEFF/, "").trim() || "[]");
        resolve(Array.isArray(parsed) ? parsed : []);
      } catch (e) {
        reject(e);
      }
    });
  });
}

async function queryViaSqliteCli(dbPath, sql, { timeout, maxBuffer, sqliteBin, transaction }) {
  const bin = sqliteBin || resolveSqliteBinary();
  const stmt = transaction ? `BEGIN; ${sql}; COMMIT;` : sql;
  const busyMs = Math.max(50, Math.min(Number(timeout) || 2000, 2000));
  const walActive = hasNonEmptyWal(dbPath);
  if (!walActive) {
    try {
      return await execSqliteCliArgs(bin, ["-readonly", "-json", "-cmd", `.timeout ${busyMs}`, toSqliteUriPath(dbPath), stmt], { timeout, maxBuffer });
    } catch { /* fall through to standard read-only open */ }
  }
  try {
    return await execSqliteCliArgs(bin, ["-readonly", "-json", "-cmd", `.timeout ${busyMs}`, dbPath, stmt], { timeout, maxBuffer });
  } catch (err) {
    if (!walActive) throw err;
    return execSqliteCliArgs(bin, ["-json", "-cmd", `.timeout ${busyMs}`, "-cmd", "PRAGMA query_only = ON;", dbPath, stmt], { timeout, maxBuffer });
  }
}

/**
 * Run a strict read-only SELECT query, rethrowing SQL errors (`[]` when DB file is missing).
 * Uses built-in `node:sqlite` first so Windows works without `sqlite3.exe`, with CLI fallback.
 * @param {string} dbPath
 * @param {string} sql
 * @param {{ timeout?: number, maxBuffer?: number, useNodeSqlite?: boolean, sqliteBin?: string, transaction?: boolean }} [opts]
 */
export async function querySqliteRowsStrict(dbPath, sql, { timeout = 10000, maxBuffer = 64 * 1024 * 1024, useNodeSqlite = true, sqliteBin, transaction = false } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return [];
  const sqlite = useNodeSqlite ? loadNodeSqlite() : null;
  if (sqlite) {
    const db = openNodeSqliteReadOnly(sqlite.DatabaseSync, dbPath, Math.min(timeout, 2000));
    try {
      return db.prepare(sql).all().map((row) => ({ ...row }));
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }
  return queryViaSqliteCli(dbPath, sql, { timeout, maxBuffer, sqliteBin, transaction });
}

/**
 * Run a read-only SELECT query and return plain row objects (`[]` on missing DB or error).
 * Prefers built-in `node:sqlite` (works on Windows without `sqlite3.exe`) and falls back to the `sqlite3` CLI.
 * @param {string} dbPath
 * @param {string} sql
 * @param {{ timeout?: number, maxBuffer?: number, useNodeSqlite?: boolean, sqliteBin?: string }} [opts]
 */
export async function querySqliteRows(dbPath, sql, { timeout = 5000, maxBuffer = 4 * 1024 * 1024, useNodeSqlite = true, sqliteBin } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return [];
  if (useNodeSqlite) {
    try {
      return await querySqliteRowsStrict(dbPath, sql, { timeout, maxBuffer, useNodeSqlite: true, sqliteBin });
    } catch { /* fall through to sqlite3 CLI */ }
  }
  try {
    return await queryViaSqliteCli(dbPath, sql, { timeout, maxBuffer, sqliteBin, transaction: false });
  } catch {
    return [];
  }
}

/**
 * Synchronous read-only SELECT helper for callers like TeleAgent dispatch verification.
 * @param {string} dbPath
 * @param {string} sql
 * @param {{ timeout?: number, useNodeSqlite?: boolean, sqliteBin?: string, throwOnError?: boolean }} [opts]
 */
export function querySqliteRowsSync(dbPath, sql, { timeout = 5000, useNodeSqlite = true, sqliteBin, throwOnError = false } = {}) {
  if (!dbPath || !fs.existsSync(dbPath)) return [];
  const sqlite = useNodeSqlite ? loadNodeSqlite() : null;
  if (sqlite) {
    const db = openNodeSqliteReadOnly(sqlite.DatabaseSync, dbPath, Math.min(timeout, 2000));
    try {
      return db.prepare(sql).all().map((row) => ({ ...row }));
    } finally {
      try { db.close(); } catch { /* already closed */ }
    }
  }
  try {
    const bin = sqliteBin || resolveSqliteBinary();
    const isWinCmd = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(String(bin || ""));
    const args = ["-json", "-cmd", ".timeout 2000", dbPath, `PRAGMA query_only = ON; ${sql}`];
    const out = execFileSync(
      isWinCmd ? quoteWinCmdArg(bin) : bin,
      isWinCmd ? args.map(quoteWinCmdArg) : args,
      { encoding: "utf8", timeout, shell: isWinCmd, windowsHide: true },
    );
    const parsed = JSON.parse(String(out || "").replace(/^\uFEFF/, "").trim() || "[]");
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    if (throwOnError) throw err;
    return [];
  }
}
