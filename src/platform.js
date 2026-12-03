// Pure-Node cross-platform path normalization, OS user-data directory discovery,
// and Agent Deck home resolution. Zero Obsidian / Electron / i18n dependencies.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

/**
 * Strip Windows extended-length path prefixes (`\\?\`, `\\?\UNC\`, `//?/`, `//?/UNC/`).
 */
export function stripWinLongPrefix(raw, { trim = true, uncStyle = "preserve" } = {}) {
  let s = String(raw || "");
  if (trim) s = s.trim();
  if (!s) return "";
  if (/^\\\\\?\\UNC\\/i.test(s)) {
    const prefix = uncStyle === "posix" ? "//" : "\\\\";
    return prefix + s.slice(8);
  }
  if (/^\/\/\?\/UNC\//i.test(s)) {
    const prefix = uncStyle === "native" ? "\\\\" : "//";
    return prefix + s.slice(8);
  }
  return s.replace(/^(?:\\\\\?\\|\/\/\?\/)/, "");
}

/**
 * Strip Windows extended-length prefixes without trimming, converting UNC prefixes to native `\\`.
 */
export function stripWinPrefix(raw) {
  return stripWinLongPrefix(raw, { trim: false, uncStyle: "native" });
}

/**
 * Convert backslashes to forward slashes without modifying drive letters or trailing slashes.
 */
export function normPath(p) {
  return String(p || "").replace(/\\/g, "/");
}

/**
 * Extract the final path segment from POSIX or Windows paths.
 */
export function pathBase(p) {
  return normPath(p).replace(/\/+$/, "").split("/").pop() || "";
}

/**
 * Determine whether a path is absolute on POSIX, Windows drive, or UNC share.
 */
export function isAbsPath(p) {
  return /^(?:\/|[a-zA-Z]:[\\/]|\\\\)/.test(stripWinLongPrefix(p));
}

/**
 * Expand a leading `~`, `~/`, or `~\` against `homeDir`.
 */
export function expandHome(raw, homeDir = os.homedir()) {
  const s = String(raw || "");
  if (!s || !homeDir) return s;
  return s.replace(/^~(?=[\\/]|$)/, homeDir);
}

/**
 * Resolve real path safely with Windows long-prefix stripping, falling back to `path.resolve`.
 */
export function realPathSafe(p) {
  const clean = stripWinPrefix(p);
  try {
    return stripWinPrefix((fs.realpathSync.native || fs.realpathSync)(clean));
  } catch {
    return path.resolve(clean);
  }
}

/**
 * Convert a local filesystem path into a properly encoded `file://` URL.
 */
export function toFileUrl(filePath) {
  const clean = stripWinLongPrefix(filePath, { uncStyle: "native" });
  if (!clean) return "";
  return pathToFileURL(path.resolve(clean)).href;
}

/**
 * Resolve OS standard user-data / config directory (`Application Support`, `APPDATA`, `XDG_CONFIG_HOME`).
 */
export function osUserDataDir({ homeDir = os.homedir(), platform = process.platform, env = process.env, join = path.join } = {}) {
  if (platform === "darwin") return join(homeDir, "Library", "Application Support");
  if (platform === "win32") return String(env?.APPDATA || "").trim() || join(homeDir, "AppData", "Roaming");
  return String(env?.XDG_CONFIG_HOME || "").trim() || join(homeDir, ".config");
}

/**
 * Resolve OS local application data directory (`Application Support`, `LOCALAPPDATA`, `XDG_DATA_HOME`).
 */
export function osLocalAppDataDir({ homeDir = os.homedir(), platform = process.platform, env = process.env, join = path.join } = {}) {
  if (platform === "darwin") return join(homeDir, "Library", "Application Support");
  if (platform === "win32") return String(env?.LOCALAPPDATA || "").trim() || join(homeDir, "AppData", "Local");
  return String(env?.XDG_DATA_HOME || "").trim() || join(homeDir, ".local", "share");
}

/**
 * Resolve OS cache directory (`Library/Caches`, `LOCALAPPDATA`, `XDG_CACHE_HOME`).
 */
export function osCacheDir({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  if (platform === "darwin") return path.join(homeDir, "Library", "Caches");
  if (platform === "win32") return String(env?.LOCALAPPDATA || "").trim() || path.join(homeDir, "AppData", "Local");
  return String(env?.XDG_CACHE_HOME || "").trim() || path.join(homeDir, ".cache");
}

/**
 * Resolve Agent Deck's machine-local root (`~/.agent-deck`, or `$AGENT_DECK_HOME` when `homeDir` is not explicitly pinned).
 */
export function agentDeckHomeDir({ homeDir = "", env = process.env } = {}) {
  const explicitHome = String(homeDir || "").trim();
  if (explicitHome) return path.join(explicitHome, ".agent-deck");
  const override = String(env?.AGENT_DECK_HOME || "").trim();
  if (override) return path.resolve(expandHome(override, os.homedir()));
  return path.join(os.homedir(), ".agent-deck");
}

/**
 * Join sub-paths under the resolved Agent Deck home directory.
 */
export function agentDeckPath(...segments) {
  return path.join(agentDeckHomeDir(), ...segments);
}

const WIN_RETRY_CODES = new Set(["EPERM", "EBUSY", "EACCES"]);

function defaultSleepSync(ms) {
  if (!(ms > 0)) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    return;
  } catch { /* SharedArrayBuffer unavailable */ }
  const until = Date.now() + ms;
  while (Date.now() < until) { /* bounded fallback spin */ }
}

/**
 * Rename `src` to `dst` synchronously with short backoff retries for Windows file-lock contention (`EPERM`/`EBUSY`).
 * Throws if all retries fail so the previously committed destination file is preserved untouched.
 */
export function renameWithRetrySync(src, dst, {
  maxRetries = 8,
  delayMs = 25,
  renameSync = fs.renameSync,
  sleepSync = null,
} = {}) {
  const sleep = typeof sleepSync === "function" ? sleepSync : defaultSleepSync;
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      renameSync(src, dst);
      return;
    } catch (err) {
      lastErr = err;
      if (!err || !WIN_RETRY_CODES.has(err.code) || attempt === maxRetries) break;
      sleep(delayMs * (attempt + 1));
    }
  }
  throw lastErr;
}

/**
 * Atomically write string or Buffer data via a sibling temp file and retry-safe rename.
 */
export function writeAtomicSync(filePath, data, modeOrOpts) {
  const mode = typeof modeOrOpts === "number" ? modeOrOpts : modeOrOpts?.mode;
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (Buffer.isBuffer(data)) {
      fs.writeFileSync(tmp, data, mode ? { mode } : undefined);
    } else {
      fs.writeFileSync(tmp, String(data ?? ""), mode ? { encoding: "utf8", mode } : "utf8");
    }
    if (mode && process.platform !== "win32") {
      try { fs.chmodSync(tmp, mode); } catch { /* ignore on win32 */ }
    }
    renameWithRetrySync(tmp, filePath);
  } finally {
    try { fs.unlinkSync(tmp); } catch { /* committed or absent */ }
  }
}

/**
 * Detect whether the current process is running under Node's test runner or a `test/*.test.mjs` script.
 */
export function isTestRuntime() {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.argv.some((a) => /(?:^|[\\/])test[\\/]|\.test\.mjs$/i.test(String(a)));
}

/**
 * Resolve and deduplicate non-empty directory paths while preserving first-seen order.
 */
export function uniqResolved(dirs) {
  const seen = new Set();
  const out = [];
  for (const dir of dirs || []) {
    const trimmed = String(dir || "").trim();
    if (!trimmed) continue;
    const resolved = path.resolve(trimmed);
    if (seen.has(resolved)) continue;
    seen.add(resolved);
    out.push(resolved);
  }
  return out;
}

export function isNodeBinaryFile(filePath, platform = process.platform) {
  if (!filePath) return false;
  const base = path.basename(filePath).toLowerCase();
  if (base !== "node" && base !== "node.exe") return false;
  try {
    if (!fs.statSync(filePath).isFile()) return false;
    if (platform !== "win32") fs.accessSync(filePath, fs.constants.X_OK);
    return true;
  } catch {
    return false;
  }
}

function parseSemverTuple(name) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(name || ""));
  return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : null;
}

/**
 * Locate an executable `node` / `node.exe` binary across PATH and platform-specific Node managers.
 */
export function resolveNodeBinary({
  homeDir = "",
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
} = {}) {
  if (isNodeBinaryFile(execPath, platform)) return execPath;
  const exe = platform === "win32" ? "node.exe" : "node";
  const delim = platform === "win32" ? ";" : ":";
  for (const rawDir of String(env?.PATH || "").split(delim)) {
    const dir = platform === "win32" ? rawDir.trim().replace(/^"(.*)"$/, "$1") : rawDir.trim();
    if (!dir) continue;
    const cand = path.join(dir, exe);
    if (isNodeBinaryFile(cand, platform)) return cand;
  }
  const home = homeDir ? path.resolve(homeDir) : os.homedir();
  const candidates = [];
  const pushUnique = (cand) => {
    if (cand && !candidates.includes(cand)) candidates.push(cand);
  };
  if (platform === "win32") {
    const localAppData = osLocalAppDataDir({ homeDir: home, platform: "win32", env });
    if (env?.NVM_SYMLINK) pushUnique(path.join(env.NVM_SYMLINK, exe));
    if (env?.ProgramFiles) pushUnique(path.join(env.ProgramFiles, "nodejs", exe));
    if (env?.LOCALAPPDATA) pushUnique(path.join(env.LOCALAPPDATA, "Programs", "nodejs", exe));
    pushUnique(path.join(localAppData, "Programs", "nodejs", exe));
    pushUnique(path.join(localAppData, "Volta", "bin", exe));
    pushUnique(path.join(home, "scoop", "shims", exe));
  } else {
    const nvmRoot = path.join(home, ".nvm", "versions", "node");
    try {
      const vers = fs.readdirSync(nvmRoot)
        .map((n) => ({ name: n, semver: parseSemverTuple(n) }))
        .filter((x) => x.semver)
        .sort((a, b) => (b.semver[0] - a.semver[0]) || (b.semver[1] - a.semver[1]) || (b.semver[2] - a.semver[2]));
      for (const v of vers) pushUnique(path.join(nvmRoot, v.name, "bin", exe));
    } catch { /* no nvm */ }
    for (const dir of [
      path.join(home, ".volta", "bin"),
      path.join(home, ".fnm", "current", "bin"),
      path.join(home, ".asdf", "shims"),
      path.join(home, ".nodenv", "shims"),
      path.join("/opt", "homebrew", "bin"),
      path.join("/usr", "local", "bin"),
      path.join("/usr", "bin"),
    ]) {
      pushUnique(path.join(dir, exe));
    }
  }
  for (const cand of candidates) {
    if (isNodeBinaryFile(cand, platform)) return cand;
  }
  return "";
}

/**
 * Quote a CLI executable or file path argument for shell-backed Hook config entries without mangling Windows backslashes.
 */
export function quoteHookArg(value, platform = process.platform) {
  const s = String(value || "");
  if (platform === "win32") {
    return `"${s.replace(/(\\*)"/g, "$1$1\\\"").replace(/(\\+)$/, "$1$1")}"`;
  }
  return `"${s.replace(/(["\\$`])/g, "\\$1")}"`;
}

/**
 * Detect whether a Windows hook command contains double-escaped path backslashes written by older versions.
 */
export function hasCorruptedWinHookPath(cmd, platform = process.platform) {
  return platform === "win32" && /(?:[a-zA-Z]:\\\\|[^"\\]\\\\)/.test(String(cmd || ""));
}

/**
 * Best-effort recursive temp directory removal with retries for transient Windows child-process file locks.
 */
export function rmTempDirSync(dir, { fsMod = fs, maxRetries = 20, retryDelay = 50 } = {}) {
  if (!dir) return;
  try {
    fsMod.rmSync(dir, { recursive: true, force: true, maxRetries, retryDelay });
  } catch { /* best-effort temp cleanup */ }
}

/**
 * Normalize Unix seconds, Unix milliseconds, numeric strings, or ISO date strings into epoch milliseconds.
 */
export function toEpochMs(value) {
  if (value == null || value === "") return 0;
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return 0;
    return value < 1e12 ? Math.round(value * 1000) : Math.round(value);
  }
  const s = String(value).trim();
  if (!s) return 0;
  if (/^\d+(?:\.\d+)?$/.test(s)) {
    const n = Number(s);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return n < 1e12 ? Math.round(n * 1000) : Math.round(n);
  }
  const parsed = Date.parse(s);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/** Parses a CLI extra-args string or array into individual shell tokens. */
export function splitShellArgs(raw) {
  if (Array.isArray(raw)) return raw.map((x) => String(x || "").trim()).filter(Boolean);
  const text = String(raw || "").trim();
  if (!text) return [];
  const out = [];
  let cur = "";
  let quote = "";
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < text.length) cur += text[++i];
      else if (ch === quote) quote = "";
      else cur += ch;
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (cur) { out.push(cur); cur = ""; }
    } else {
      cur += ch;
    }
  }
  if (cur) out.push(cur);
  return out;
}

/** Checks whether a raw path points inside an OS temporary directory. */
export function isTempPath(raw) {
  const p = stripWinLongPrefix(raw).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (!p) return false;
  if (/^\/(?:private\/)?(?:tmp|var)(?:\/|$)/.test(p)) return true;
  if (/(?:\/appdata\/local\/temp|^[a-z]:\/windows\/temp)(?:\/|$)/i.test(p)) return true;
  const sysTmp = stripWinLongPrefix(os.tmpdir()).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  return Boolean(sysTmp && (p === sysTmp || p.startsWith(`${sysTmp}/`)));
}

/** Normalizes a project folder path while rejecting home, drive roots, or scratch paths. */
export function normalizeProjectFolder(raw) {
  let p = expandHome(stripWinLongPrefix(raw), os.homedir()).replace(/\\/g, "/");
  if (!p) return "";
  const isUnc = p.startsWith("//");
  p = isUnc ? ("//" + p.slice(2).replace(/\/+$/, "")) : p.replace(/\/+$/, "");
  if (/^[a-z]:(?:\/|$)/i.test(p)) p = p[0].toUpperCase() + p.slice(1);
  const homeRaw = stripWinLongPrefix(os.homedir()).replace(/\\/g, "/").replace(/\/+$/, "");
  const homePath = /^[a-z]:(?:\/|$)/i.test(homeRaw) ? homeRaw[0].toUpperCase() + homeRaw.slice(1) : homeRaw;
  const winLike = process.platform === "win32" || /^[A-Z]:(?:\/|$)/.test(p) || isUnc;
  const isHome = Boolean(homePath && (winLike ? p.toLowerCase() === homePath.toLowerCase() : p === homePath));
  if (!p || p === "~" || p === "/" || p === "//" || /^[A-Za-z]:$/.test(p) || isHome) return "";
  if (/^[A-Z]:\/.+/.test(p) || /^\/\/[^/]+\/[^/]+/.test(p)) return p;
  if (process.platform !== "win32" && path.isAbsolute(p)) return p;
  return "";
}

function realFolder(p) {
  try {
    const fn = fs.realpathSync?.native || fs.realpathSync;
    const resolved = stripWinLongPrefix(fn(p)).replace(/\\/g, "/");
    const trimmed = resolved.startsWith("//") ? ("//" + resolved.slice(2).replace(/\/+$/, "")) : resolved.replace(/\/+$/, "");
    return /^[a-z]:(?:\/|$)/i.test(trimmed) ? trimmed[0].toUpperCase() + trimmed.slice(1) : trimmed;
  } catch {
    return p;
  }
}

/** Compares two project folder paths across symlinks and platform case conventions. */
export function sameFolder(a, b) {
  const x = normalizeProjectFolder(a);
  const y = normalizeProjectFolder(b);
  if (!x || !y) return false;
  const rx = realFolder(x);
  const ry = realFolder(y);
  const winPair = process.platform === "win32" || (/^(?:[A-Za-z]:\/|\/\/)/.test(rx) && /^(?:[A-Za-z]:\/|\/\/)/.test(ry));
  return winPair ? rx.toLowerCase() === ry.toLowerCase() : rx === ry;
}
