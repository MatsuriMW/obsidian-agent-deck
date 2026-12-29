// Pure-Node cross-platform path normalization, OS user-data directory discovery,
// and Agent Deck home resolution. Zero Obsidian / Electron / i18n dependencies.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";

// Vault paths always use slashes, including when the host runs on Windows.
export function normalizeVaultPath(value) {
  return String(value ?? "").trim().replace(/[\\/]+/g, "/").replace(/^\/+|\/+$/g, "").trim();
}

export function normalizeDataDir(value) {
  const raw = String(value ?? "").trim();
  if (!raw || /^[\\/]/.test(raw)) return "";
  const dir = normalizeVaultPath(raw);
  if (!dir || /[<>:"|?*#^[\]']/.test(dir) || stripControlChars(dir) !== dir) return "";
  return dir.split("/").every(part => part && !part.startsWith(".") && guardWinReservedFilename(part) === part) ? dir : "";
}

const VALID_UNC_POSIX_RE = /^\/\/(?!\.{1,2}(?:\/|$))[^/]+\/(?!\.{1,2}(?:\/|$))[^/]+/;

/** Normalize a vault-relative override path, rejecting leading slashes, traversal, drive/illegal chars, dotfiles, and Windows reserved names. */
export function normalizeSafeVaultPath(value) {
  const raw = String(value ?? "").trim();
  if (!raw || /^[\\/]/.test(raw)) return "";
  const clean = normalizeVaultPath(raw);
  if (!clean || /[<>:"|?*]/.test(clean) || stripControlChars(clean) !== clean) return "";
  return clean.split("/").every(part => part && part !== "." && part !== ".." && !part.startsWith(".") && guardWinReservedFilename(part) === part) ? clean : "";
}

// Desktop Obsidian's adapter.rmdir(dir, false) uses fs.rm, which rejects even empty directories.
export async function removeEmptyVaultDir(base, dir, adapter, { maxRetries = 4, delayMs = 25, rmdir = fs.promises?.rmdir } = {}) {
  if (!base || typeof rmdir !== "function") return adapter?.rmdir?.(dir, false);
  const target = path.join(base, dir);
  if (!isPathInsideDir(target, base)) return;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      await rmdir(target);
      return;
    } catch (err) {
      if (!err || !WIN_RETRY_CODES.has(err.code) || attempt === maxRetries) throw err;
      await new Promise((resolve) => setTimeout(resolve, delayMs * (attempt + 1)));
    }
  }
}

/** Strip a leading UTF-8 BOM if present. */
export function stripBom(text) {
  return String(text ?? "").replace(/^\uFEFF/, "");
}

/** Detect the dominant line ending (`\r\n` or `\n`) in text. */
export function detectEol(text) {
  return String(text ?? "").includes("\r\n") ? "\r\n" : "\n";
}

/** Normalize CRLF line endings to LF without altering standalone CR or content. */
export function normalizeEol(text) {
  return String(text ?? "").replace(/\r\n/g, "\n");
}

/** Split text into lines across CRLF and LF endings. */
export function splitLines(text) {
  return normalizeEol(text).split("\n");
}

/** Restore EOL style (`\r\n` vs `\n`) from an explicit EOL string or original template text without doubling `\r`. */
export function restoreEol(normText, eolOrTemplate = "\n") {
  const s = String(normText ?? "");
  return (eolOrTemplate === "\r\n" || String(eolOrTemplate ?? "").includes("\r\n"))
    ? s.replace(/\r?\n/g, "\r\n")
    : s;
}

/** Transform text with LF line endings while preserving original EOL on output. */
export function transformPreservingEol(raw, fn) {
  const text = String(raw ?? "");
  const norm = normalizeEol(text);
  const out = fn(norm);
  return out === norm ? raw : restoreEol(out, text);
}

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

/** Strip surrounding double quotes on a Windows path/env entry after trimming. */
export function unquoteWinPath(raw, platform = process.platform) {
  const s = String(raw ?? "").trim();
  return platform === "win32" ? s.replace(/^"(.*)"$/, "$1") : s;
}

/** Split an environment `PATH` string cleanly across POSIX and quoted Windows entries. */
export function splitEnvPath(rawPath, platform = process.platform) {
  const sep = platform === "win32" ? ";" : ":";
  return String(rawPath || "")
    .split(sep)
    .map((entry) => (platform === "win32" ? unquoteWinPath(entry, platform) : entry.trim()))
    .filter(Boolean);
}

function safePercentDecode(text) {
  return String(text || "").replace(/(?:%[0-9a-fA-F]{2})+/g, (m) => {
    try { return decodeURIComponent(m); } catch { return m; }
  });
}

/** Normalize `file://` URIs, `/C:/...` slash prefixes, and `\\?\` long prefixes into a clean filesystem path. */
export function normalizeFsPath(raw, { uncStyle = "preserve" } = {}) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const decodedPath = safePercentDecode(u.pathname || "");
      s = u.hostname && u.hostname.toLowerCase() !== "localhost"
        ? `//${u.hostname}${decodedPath}`
        : decodedPath;
    } catch {
      s = safePercentDecode(s.replace(/^file:\/\//i, ""));
    }
  }
  if (/^\/[A-Za-z]:(?:[\\/]|$)/.test(s)) s = s.slice(1);
  let out = stripWinLongPrefix(s, { trim: true, uncStyle });
  if (uncStyle === "native" && /^(?:\/\/|\\\\)[^/\\]/.test(out)) {
    out = "\\\\" + out.slice(2).replace(/\//g, "\\");
  } else if (uncStyle === "posix" && /^(?:\/\/|\\\\)[^/\\]/.test(out)) {
    out = "//" + out.slice(2).replace(/\\/g, "/");
  }
  return out;
}

/** Convert an OS path to native Windows backslash form when running on `win32` (no-op for non-`file:` URLs). */
export function toWinNativePath(raw, platform = process.platform) {
  const s = String(raw || "").trim();
  if (!s || platform !== "win32") return s;
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(s) && !/^file:\/\//i.test(s)) return s;
  return normalizeFsPath(s, { uncStyle: "native" }).replace(/\//g, "\\");
}

export const posixCwd = () => normPath(process.cwd()).replace(/^(?!\/)/, "/");
const posixHome = () => normPath(os.homedir()).replace(/^(?!\/)/, "/");

// The CLI and MCP receive OS paths here, never Vault-relative note names.
export function resolveVaultRoot(raw, platform = process.platform) {
  const input = String(raw ?? "").trim();
  if (!input) return "";
  const root = expandHome(
    normalizeFsPath(unquoteWinPath(input, platform), { uncStyle: platform === "win32" ? "native" : "preserve" }),
    platform === "win32" ? os.homedir() : posixHome(),
  );
  if (!root || /^[a-z]:(?![\\/])/i.test(root)) return "";
  const uncCheck = root.replace(/\\/g, "/");
  if (uncCheck.startsWith("//") && !VALID_UNC_POSIX_RE.test(uncCheck)) return "";
  return platform === "win32" ? path.win32.resolve(root) : path.posix.resolve(posixCwd(), normPath(root));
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
export function homeDir() {
  return os.homedir();
}

export function expandHome(raw, home = os.homedir()) {
  const s = String(raw || "");
  if (!s || !home) return s;
  return s.replace(/^~(?=[\\/]|$)/, home);
}

/** Strip Windows extended-length prefixes and expand leading `~` against `home`. */
export function expandPath(raw, home = os.homedir()) {
  return expandHome(stripWinLongPrefix(raw), home);
}

/** Quote a value safely for POSIX single-quoted shell tokens. */
export function shellQuote(s) {
  return "'" + String(s ?? "").replace(/'/g, "'\"'\"'") + "'";
}

/** Quote an argument safely for Windows `cmd.exe` (`.cmd`/`.bat` shims), preserving trailing backslashes. */
export function quoteWinCmdArg(value) {
  const str = String(value ?? "").replace(/[\r\n\0]+/g, " ");
  if (str === "" || /[\s"&|<>^()%!;,=]/.test(str)) {
    return `"${str.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, "$1$1")}"`;
  }
  return str;
}

/**
 * Resolve real path safely, keeping Windows `\\?\` during the syscall for >260-char paths and stripping it on return.
 */
export function realPathSafe(p) {
  const raw = String(p ?? "");
  const clean = stripWinPrefix(raw);
  const fn = fs.realpathSync.native || fs.realpathSync;
  try {
    return stripWinPrefix(fn(raw));
  } catch {
    try {
      return stripWinPrefix(fn(clean));
    } catch {
      return path.resolve(clean);
    }
  }
}

function winLongSyscallPath(p) {
  if (process.platform !== "win32" || !p || p.length < 248 || /^(?:\\\\\?\\|\/\/\?\/)/.test(p)) return p;
  if (p.startsWith("\\\\")) return `\\\\?\\UNC\\${p.slice(2)}`;
  if (/^[A-Za-z]:\\/.test(p)) return `\\\\?\\${p}`;
  return p;
}

/**
 * Resolve the nearest existing ancestor via `realpathSync.native` (preserving `\\?\` on syscall),
 * following dangling symlinks (bounded hops), then re-append missing trailing segments for safe containment checks.
 */
export function resolveNearestRealPath(p) {
  const raw = String(p ?? "");
  if (!raw.trim()) return "";
  const fn = fs.realpathSync.native || fs.realpathSync;
  if (/^(?:\\\\\?\\|\/\/\?\/)/.test(raw)) {
    try { return stripWinPrefix(fn(raw)); } catch { /* fall through to ancestor walk */ }
  }
  const clean = path.resolve(stripWinPrefix(raw));
  const tail = [];
  let cur = clean;
  let hops = 0;
  while (true) {
    const probe = winLongSyscallPath(cur);
    try {
      const real = stripWinPrefix(fn(probe));
      return tail.length ? path.join(real, ...tail.reverse()) : real;
    } catch {
      let isSym = false;
      try { isSym = Boolean(fs.lstatSync(probe, { throwIfNoEntry: false })?.isSymbolicLink()); } catch { /* unreadable */ }
      if (isSym) {
        if (hops >= 40) return "";
        try {
          const target = fs.readlinkSync(probe);
          const realDir = stripWinPrefix(fn(winLongSyscallPath(path.dirname(cur))));
          const nextBase = path.resolve(realDir, stripWinPrefix(target));
          cur = tail.length ? path.join(nextBase, ...tail.reverse()) : nextBase;
          tail.length = 0;
          hops++;
          continue;
        } catch {
          return "";
        }
      }
      const parent = path.dirname(cur);
      if (parent === cur) return clean;
      tail.push(path.basename(cur));
      cur = parent;
    }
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

function retryWinSync(fn, { maxRetries = 8, delayMs = 25, sleepSync = null } = {}) {
  const sleep = typeof sleepSync === "function" ? sleepSync : defaultSleepSync;
  let lastErr = null;
  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      return fn();
    } catch (err) {
      lastErr = err;
      if (!err || !WIN_RETRY_CODES.has(err.code) || attempt === maxRetries) break;
      sleep(delayMs * (attempt + 1));
    }
  }
  throw lastErr;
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
  return retryWinSync(() => renameSync(src, dst), { maxRetries, delayMs, sleepSync });
}

/**
 * Append `data` to `filePath` synchronously with short backoff retries for Windows file-lock contention (`EPERM`/`EBUSY`).
 */
export function appendFileWithRetrySync(filePath, data, {
  maxRetries = 6,
  delayMs = 25,
  appendFileSync = fs.appendFileSync,
  sleepSync = null,
} = {}) {
  return retryWinSync(() => appendFileSync(filePath, data), { maxRetries, delayMs, sleepSync });
}

/**
 * Remove a file or directory tree synchronously using Node's built-in Windows retry backoff.
 */
export function rmWithRetrySync(targetPath, {
  recursive = true,
  force = true,
  maxRetries = 6,
  retryDelay = 50,
} = {}) {
  fs.rmSync(targetPath, { recursive, force, maxRetries, retryDelay });
}

/** Replace ASCII control characters (< 0x20) without triggering ESLint `no-control-regex`. */
export function stripControlChars(raw, replacement = " ") {
  const rep = String(replacement ?? "");
  return Array.from(String(raw ?? ""), (ch) => (ch.charCodeAt(0) < 32 ? rep : ch)).join("");
}

const WIN_RESERVED_DEVICE_RE = /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/i;

/** Return true if `name` (before its first dot) is a Windows reserved DOS device name. */
export function isWinReservedFilename(name = "") {
  const s = String(name || "").replace(/[. ]+$/g, "").trim();
  if (!s) return false;
  const dot = s.indexOf(".");
  const base = (dot >= 0 ? s.slice(0, dot) : s).replace(/ +$/g, "");
  return WIN_RESERVED_DEVICE_RE.test(base);
}

/**
 * Neutralize Windows reserved device filenames (`CON`, `PRN`, `AUX`, `NUL`, `COM1`-`COM9`, `LPT1`-`LPT9`,
 * including superscript `¹`/`²`/`³` and names with extensions like `CON.txt`) and strip trailing dots/spaces.
 */
export function guardWinReservedFilename(stem = "") {
  const s = String(stem || "").replace(/[. ]+$/g, "").trim();
  if (!s) return "";
  const dot = s.indexOf(".");
  const base = (dot >= 0 ? s.slice(0, dot) : s).replace(/ +$/g, "");
  if (!WIN_RESERVED_DEVICE_RE.test(base)) return s;
  return dot >= 0 ? `${base}_${s.slice(dot)}` : `${base}_`;
}

/** Sanitize an arbitrary remote/log path segment for safe storage on Windows NTFS/exFAT. */
export function sanitizeWinPathSegment(seg, { fallback = "_", replacement = "_" } = {}) {
  const rep = String(replacement ?? "_");
  const clean = stripControlChars(seg, rep).replace(/[<>:"|?*]/g, rep).replace(/[. ]+$/g, "").trim();
  return guardWinReservedFilename(clean) || fallback;
}

/**
 * Sanitize an arbitrary title into a Windows/macOS/Linux-safe filename stem (no `.md`).
 */
export function sanitizeFilename(name, { fallback = "untitled", maxLen = 80, replacement = "-" } = {}) {
  const cleanCtrl = stripControlChars(name, " ");
  const rep = String(replacement ?? "-");
  const stripped = cleanCtrl.replace(/[\\/:*?"<>|[\]#^]+/g, rep).replace(/\s+/g, " ").replace(/[. ]+$/g, "").trim();
  const sliced = [...stripped].slice(0, maxLen).join("").replace(/[. ]+$/g, "").trim();
  const guarded = guardWinReservedFilename(sliced);
  return guarded || fallback;
}

function isWinPathStyle(raw) {
  return /^(?:[a-z]:[\\/]|\/\/|\\\\)/i.test(normalizeFsPath(raw, { uncStyle: "posix" }));
}

/**
 * Normalize a filesystem path into a deduplication/comparison key, stripping Windows long prefixes and folding case on `win32`.
 */
export function pathKey(p, platform = process.platform) {
  const clean = normalizeFsPath(p, { uncStyle: "posix" });
  if (!clean || /^[a-z]:(?![\\/])/i.test(clean)) return "";
  if (clean.startsWith("//") && !VALID_UNC_POSIX_RE.test(clean)) return "";
  const isWinClean = /^(?:[a-z]:[\\/]|\/\/|\\\\)/i.test(clean);
  const isPosixClean = clean.startsWith("/") && !clean.startsWith("//");
  const winLike = isWinClean || (platform === "win32" && !isPosixClean);
  const resolved = isPosixClean
    ? path.posix.normalize(clean)
    : winLike && !isWinClean
      ? path.win32.resolve(clean)
      : winLike
        ? path.win32.normalize(clean)
        : path.posix.resolve(posixCwd(), clean);
  let s = normPath(resolved);
  if (/^[a-z]:\/+$/i.test(s)) s = s.slice(0, 3);
  else if (s !== "/") s = s.replace(/\/+$/, "");
  return winLike || /^(?:[a-z]:\/|\/\/)/i.test(s) ? s.toLowerCase() : s;
}

/**
 * Verify that `targetPath` resolves inside `rootDir`, normalizing symlinks and Windows case/long prefixes.
 */
export function isPathInsideDir(targetPath, rootDir, { allowSame = false, platform = process.platform } = {}) {
  if (!targetPath || !rootDir) return false;
  const targetWin = isWinPathStyle(targetPath);
  const rootWin = isWinPathStyle(rootDir);
  if (platform !== "win32" && targetWin !== rootWin) return false;
  const effectivePlatform = platform === "win32" || (targetWin && rootWin) ? "win32" : platform;
  const resolveNorm = (p) => pathKey(
    effectivePlatform === process.platform ? resolveNearestRealPath(p) : p,
    effectivePlatform,
  );
  const targetNorm = resolveNorm(targetPath);
  const rootNorm = resolveNorm(rootDir);
  if (!targetNorm || !rootNorm) return false;
  const rel = path.posix.relative(rootNorm, targetNorm);
  return rel === "" ? Boolean(allowSame) : (rel !== ".." && !rel.startsWith("../") && !path.posix.isAbsolute(rel));
}

/**
 * Atomically write string or Buffer data via a sibling temp file and retry-safe rename.
 */
/** Generate a unique sibling `.tmp` file path for atomic file writes. */
export function temporaryFile(filePath) {
  return `${filePath}.${randomUUID()}.tmp`;
}

export function writeAtomicSync(filePath, data, modeOrOpts) {
  const mode = typeof modeOrOpts === "number" ? modeOrOpts : modeOrOpts?.mode;
  const tmp = temporaryFile(filePath);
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
export function uniqResolved(dirs, platform = process.platform) {
  const seen = new Set();
  const out = [];
  for (const dir of dirs || []) {
    const trimmed = String(dir || "").trim();
    if (!trimmed) continue;
    const isWinStyle = /^(?:[a-z]:[\\/]|\\\\)/i.test(trimmed);
    const resolved = platform === "win32"
      ? (process.platform === "win32"
        ? path.win32.resolve(trimmed)
        : (isWinStyle ? path.win32.normalize(stripWinPrefix(trimmed)) : path.win32.resolve(trimmed)))
      : path.posix.resolve(posixCwd(), normPath(trimmed));
    const key = platform === "win32" ? pathKey(resolved, platform).toLowerCase() : pathKey(resolved, platform);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(resolved);
  }
  return out;
}

const WIN_ABS_BACKSLASH_RE = /^(?:[a-zA-Z]:\\|\\\\)/;

function pickPathApi(filePath, platform = process.platform) {
  return platform === "win32" || WIN_ABS_BACKSLASH_RE.test(String(filePath || "")) ? path.win32 : path.posix;
}

export function platformBasename(filePath, platform = process.platform) {
  const s = String(filePath || "");
  return pickPathApi(s, platform).basename(s);
}

export function platformExtname(filePath, platform = process.platform) {
  const s = String(filePath || "");
  return pickPathApi(s, platform).extname(s);
}

export function platformIsAbsolute(filePath, platform = process.platform) {
  const s = String(filePath || "");
  return pickPathApi(s, platform).isAbsolute(s);
}

export function isNodeBinaryFile(filePath, platform = process.platform) {
  if (!filePath) return false;
  const base = platformBasename(filePath, platform).toLowerCase();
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
 * Read `PATH` from an environment object, matching Windows case-insensitively (`Path`/`PATH`).
 */
export function readEnvPath(env = process.env, platform = process.platform) {
  if (!env || typeof env !== "object") return "";
  if (platform !== "win32") return String(env.PATH || "");
  let value = "";
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path" && env[key]) value = String(env[key]);
  }
  return value || String(env.PATH || "");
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
  for (const dir of splitEnvPath(readEnvPath(env, platform), platform)) {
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
    const appData = osUserDataDir({ homeDir: home, platform: "win32", env });
    if (env?.NVM_SYMLINK) pushUnique(path.join(env.NVM_SYMLINK, exe));
    if (env?.ProgramFiles) pushUnique(path.join(env.ProgramFiles, "nodejs", exe));
    if (env?.["ProgramFiles(x86)"]) pushUnique(path.join(env["ProgramFiles(x86)"], "nodejs", exe));
    if (env?.LOCALAPPDATA) pushUnique(path.join(env.LOCALAPPDATA, "Programs", "nodejs", exe));
    pushUnique(path.join(localAppData, "Programs", "nodejs", exe));
    pushUnique(path.join(localAppData, "Volta", "bin", exe));
    pushUnique(path.join(localAppData, "Microsoft", "WinGet", "Links", exe));
    pushUnique(path.join(env?.ProgramData || "C:\\ProgramData", "chocolatey", "bin", exe));
    pushUnique(path.join(home, "scoop", "shims", exe));
    for (const nvmDir of [env?.NVM_HOME, path.join(appData, "nvm")].filter(Boolean)) {
      try {
        const vers = fs.readdirSync(nvmDir)
          .map((n) => ({ name: n, semver: parseSemverTuple(n) }))
          .filter((x) => x.semver)
          .sort((a, b) => (b.semver[0] - a.semver[0]) || (b.semver[1] - a.semver[1]) || (b.semver[2] - a.semver[2]));
        for (const v of vers) pushUnique(path.join(nvmDir, v.name, exe));
      } catch { /* no nvm-windows */ }
    }
    try {
      const fnmDir = path.join(appData, "fnm", "node-versions");
      const vers = fs.readdirSync(fnmDir)
        .map((n) => ({ name: n, semver: parseSemverTuple(n) }))
        .filter((x) => x.semver)
        .sort((a, b) => (b.semver[0] - a.semver[0]) || (b.semver[1] - a.semver[1]) || (b.semver[2] - a.semver[2]));
      for (const v of vers) pushUnique(path.join(fnmDir, v.name, "installation", exe));
    } catch { /* no fnm */ }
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
      if (ch === "\\" && quote === '"' && text[i + 1] === '"') cur += text[++i];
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
  const realP = realFolder(stripWinLongPrefix(raw)).toLowerCase();
  const rawTmp = os.tmpdir();
  const tmpRoots = new Set(
    [rawTmp, realFolder(rawTmp)]
      .map((d) => stripWinLongPrefix(d).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase())
      .filter(Boolean),
  );
  for (const sysTmp of tmpRoots) {
    if (p === sysTmp || p.startsWith(`${sysTmp}/`) || (realP && (realP === sysTmp || realP.startsWith(`${sysTmp}/`)))) {
      return true;
    }
  }
  return false;
}

/** Normalizes a project folder path while rejecting home, drive roots, or scratch paths. */
export function normalizeProjectFolder(raw) {
  let p = expandHome(normalizeFsPath(raw, { uncStyle: "posix" }), os.homedir()).replace(/\\/g, "/");
  if (!p) return "";
  if (p.startsWith("//") && !VALID_UNC_POSIX_RE.test(p)) return "";
  if (/^[a-z]:\//i.test(p) || p.startsWith("//")) p = normPath(path.win32.normalize(p));
  else if (path.isAbsolute(p)) p = path.posix.normalize(p);
  const isUnc = p.startsWith("//");
  p = isUnc ? ("//" + p.slice(2).replace(/\/+$/, "")) : p.replace(/\/+$/, "");
  if (/^[a-z]:(?:\/|$)/i.test(p)) p = p[0].toUpperCase() + p.slice(1);
  if (!p || p === "~" || p === "/" || p === "//" || /^[A-Za-z]:$/.test(p)) return "";
  const homeRaw = stripWinLongPrefix(os.homedir()).replace(/\\/g, "/").replace(/\/+$/, "");
  const homePath = /^[a-z]:(?:\/|$)/i.test(homeRaw) ? homeRaw[0].toUpperCase() + homeRaw.slice(1) : homeRaw;
  const winLike = process.platform === "win32" || /^[A-Z]:(?:\/|$)/.test(p) || isUnc;
  if (homePath) {
    const fold = (v) => (winLike ? v.toLowerCase() : v);
    const homes = new Set([fold(homePath), fold(realFolder(homePath))].filter(Boolean));
    const pFold = fold(p);
    if (homes.has(pFold) || homes.has(fold(realFolder(p)))) return "";
  }
  if (/^[A-Z]:\/.+/.test(p) || VALID_UNC_POSIX_RE.test(p)) return p;
  if (process.platform !== "win32" && path.isAbsolute(p)) return p;
  return "";
}

function realFolder(p) {
  const s = String(p ?? "");
  if (!s || !isAbsPath(s)) return s;
  if (process.platform !== "win32" && /^(?:[a-z]:[\\/]|\/\/|\\\\)/i.test(s)) return s;
  const rawResolved = resolveNearestRealPath(s);
  if (!rawResolved) return s;
  const resolved = stripWinLongPrefix(rawResolved).replace(/\\/g, "/");
  const trimmed = resolved.startsWith("//") ? ("//" + resolved.slice(2).replace(/\/+$/, "")) : resolved.replace(/\/+$/, "");
  return /^[a-z]:(?:\/|$)/i.test(trimmed) ? trimmed[0].toUpperCase() + trimmed.slice(1) : trimmed;
}

function normalizePosixFolder(raw) {
  const s = String(raw || "").trim();
  if (!s || s.startsWith("~") || s.startsWith("//") || s.includes("\\")) return "";
  const clean = path.posix.normalize(s).replace(/\/+$/, "");
  return /^\/[^/]+/.test(clean) ? clean : "";
}

/** Compares two project folder paths across symlinks and platform case conventions. */
export function sameFolder(a, b) {
  const x = normalizeProjectFolder(a);
  const y = normalizeProjectFolder(b);
  if (x && y) {
    const rx = realFolder(x);
    const ry = realFolder(y);
    const winPair = process.platform === "win32" || (/^(?:[A-Za-z]:\/|\/\/)/.test(rx) && /^(?:[A-Za-z]:\/|\/\/)/.test(ry));
    return winPair ? rx.toLowerCase() === ry.toLowerCase() : rx === ry;
  }
  if (process.platform === "win32" && !x && !y) {
    const px = normalizePosixFolder(a);
    const py = normalizePosixFolder(b);
    return Boolean(px && py && px === py);
  }
  return false;
}

/** Derive a deterministic 16-hex vault partition key (case-insensitive on Windows). */
export function vaultStateKey(vaultPath = "", platform = process.platform) {
  const raw = String(vaultPath || "").trim();
  if (!raw) return "default";
  const clean = stripWinPrefix(raw).trim();
  if (!clean) return "default";
  const resolved = platform === "win32"
    ? path.win32.resolve(clean).toLowerCase()
    : path.posix.resolve(posixCwd(), clean);
  return createHash("sha256").update(resolved).digest("hex").slice(0, 16);
}

/** Fast zero-allocation 128-bit string digest for in-memory change detection without retaining full JSON payloads. */
export function compactStringDigest(str) {
  const s = typeof str === "string" ? str : String(str ?? "");
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  let h3 = 0x85ebca6b;
  let h4 = 0xc2b2ae35;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 0x01000193);
    h2 = Math.imul(h2 ^ ((c << 5) | (c >>> 11)), 0x85ebca77);
    h3 = Math.imul(h3 ^ (c + i), 0xc2b2ae3d);
    h4 = Math.imul(h4 ^ (c ^ (i >>> 3)), 0x27d4eb2f);
  }
  return `${s.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}:${(h3 >>> 0).toString(36)}:${(h4 >>> 0).toString(36)}`;
}
