#!/usr/bin/env node
/* Built from src/context-core/cli.js by `npm run build` — do not edit directly. */

// src/infra/platform.js
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
function normalizeVaultPath(value) {
  return String(value ?? "").trim().replace(/[\\/]+/g, "/").replace(/^\/+|\/+$/g, "").trim();
}
function normalizeDataDir(value) {
  const raw = String(value ?? "").trim();
  if (!raw || /^[\\/]/.test(raw)) return "";
  const dir = normalizeVaultPath(raw);
  if (!dir || /[<>:"|?*#^[\]']/.test(dir) || stripControlChars(dir) !== dir) return "";
  return dir.split("/").every((part) => part && !part.startsWith(".") && guardWinReservedFilename(part) === part) ? dir : "";
}
var VALID_UNC_POSIX_RE = /^\/\/(?!\.{1,2}(?:\/|$))[^/]+\/(?!\.{1,2}(?:\/|$))[^/]+/;
function normalizeSafeVaultPath(value) {
  const raw = String(value ?? "").trim();
  if (!raw || /^[\\/]/.test(raw)) return "";
  const clean = normalizeVaultPath(raw);
  if (!clean || /[<>:"|?*]/.test(clean) || stripControlChars(clean) !== clean) return "";
  return clean.split("/").every((part) => part && part !== "." && part !== ".." && !part.startsWith(".") && guardWinReservedFilename(part) === part) ? clean : "";
}
function stripBom(text) {
  return String(text ?? "").replace(/^\uFEFF/, "");
}
function stripWinLongPrefix(raw, { trim = true, uncStyle = "preserve" } = {}) {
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
function unquoteWinPath(raw, platform = process.platform) {
  const s = String(raw ?? "").trim();
  return platform === "win32" ? s.replace(/^"(.*)"$/, "$1") : s;
}
function splitEnvPath(rawPath, platform = process.platform) {
  const sep = platform === "win32" ? ";" : ":";
  return String(rawPath || "").split(sep).map((entry) => platform === "win32" ? unquoteWinPath(entry, platform) : entry.trim()).filter(Boolean);
}
function safePercentDecode(text) {
  return String(text || "").replace(/(?:%[0-9a-fA-F]{2})+/g, (m) => {
    try {
      return decodeURIComponent(m);
    } catch {
      return m;
    }
  });
}
function normalizeFsPath(raw, { uncStyle = "preserve" } = {}) {
  let s = String(raw || "").trim();
  if (!s) return "";
  if (/^file:\/\//i.test(s)) {
    try {
      const u = new URL(s);
      const decodedPath = safePercentDecode(u.pathname || "");
      s = u.hostname && u.hostname.toLowerCase() !== "localhost" ? `//${u.hostname}${decodedPath}` : decodedPath;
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
var posixCwd = () => normPath(process.cwd()).replace(/^(?!\/)/, "/");
var posixHome = () => normPath(os.homedir()).replace(/^(?!\/)/, "/");
function resolveVaultRoot(raw, platform = process.platform) {
  const input = String(raw ?? "").trim();
  if (!input) return "";
  const root = expandHome(
    normalizeFsPath(unquoteWinPath(input, platform), { uncStyle: platform === "win32" ? "native" : "preserve" }),
    platform === "win32" ? os.homedir() : posixHome()
  );
  if (!root || /^[a-z]:(?![\\/])/i.test(root)) return "";
  const uncCheck = root.replace(/\\/g, "/");
  if (uncCheck.startsWith("//") && !VALID_UNC_POSIX_RE.test(uncCheck)) return "";
  return platform === "win32" ? path.win32.resolve(root) : path.posix.resolve(posixCwd(), normPath(root));
}
function stripWinPrefix(raw) {
  return stripWinLongPrefix(raw, { trim: false, uncStyle: "native" });
}
function normPath(p) {
  return String(p || "").replace(/\\/g, "/");
}
function expandHome(raw, home = os.homedir()) {
  const s = String(raw || "");
  if (!s || !home) return s;
  return s.replace(/^~(?=[\\/]|$)/, home);
}
function realPathSafe(p) {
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
function resolveNearestRealPath(p) {
  const raw = String(p ?? "");
  if (!raw.trim()) return "";
  const fn = fs.realpathSync.native || fs.realpathSync;
  if (/^(?:\\\\\?\\|\/\/\?\/)/.test(raw)) {
    try {
      return stripWinPrefix(fn(raw));
    } catch {
    }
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
      try {
        isSym = Boolean(fs.lstatSync(probe, { throwIfNoEntry: false })?.isSymbolicLink());
      } catch {
      }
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
function osUserDataDir({ homeDir = os.homedir(), platform = process.platform, env = process.env, join = path.join } = {}) {
  if (platform === "darwin") return join(homeDir, "Library", "Application Support");
  if (platform === "win32") return String(env?.APPDATA || "").trim() || join(homeDir, "AppData", "Roaming");
  return String(env?.XDG_CONFIG_HOME || "").trim() || join(homeDir, ".config");
}
function osLocalAppDataDir({ homeDir = os.homedir(), platform = process.platform, env = process.env, join = path.join } = {}) {
  if (platform === "darwin") return join(homeDir, "Library", "Application Support");
  if (platform === "win32") return String(env?.LOCALAPPDATA || "").trim() || join(homeDir, "AppData", "Local");
  return String(env?.XDG_DATA_HOME || "").trim() || join(homeDir, ".local", "share");
}
function agentDeckHomeDir({ homeDir = "", env = process.env } = {}) {
  const explicitHome = String(homeDir || "").trim();
  if (explicitHome) return path.join(explicitHome, ".agent-deck");
  const override = String(env?.AGENT_DECK_HOME || "").trim();
  if (override) return path.resolve(expandHome(override, os.homedir()));
  return path.join(os.homedir(), ".agent-deck");
}
var WIN_RETRY_CODES = /* @__PURE__ */ new Set(["EPERM", "EBUSY", "EACCES"]);
function defaultSleepSync(ms) {
  if (!(ms > 0)) return;
  try {
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
    return;
  } catch {
  }
  const until = Date.now() + ms;
  while (Date.now() < until) {
  }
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
function renameWithRetrySync(src, dst, {
  maxRetries = 8,
  delayMs = 25,
  renameSync = fs.renameSync,
  sleepSync = null
} = {}) {
  return retryWinSync(() => renameSync(src, dst), { maxRetries, delayMs, sleepSync });
}
function stripControlChars(raw, replacement = " ") {
  const rep = String(replacement ?? "");
  return Array.from(String(raw ?? ""), (ch) => ch.charCodeAt(0) < 32 ? rep : ch).join("");
}
var WIN_RESERVED_DEVICE_RE = /^(?:con|conin\$|conout\$|prn|aux|nul|com[1-9\u00b9\u00b2\u00b3]|lpt[1-9\u00b9\u00b2\u00b3])$/i;
function guardWinReservedFilename(stem = "") {
  const s = String(stem || "").replace(/[. ]+$/g, "").trim();
  if (!s) return "";
  const dot = s.indexOf(".");
  const base = (dot >= 0 ? s.slice(0, dot) : s).replace(/ +$/g, "");
  if (!WIN_RESERVED_DEVICE_RE.test(base)) return s;
  return dot >= 0 ? `${base}_${s.slice(dot)}` : `${base}_`;
}
function pathKey(p, platform = process.platform) {
  const clean = normalizeFsPath(p, { uncStyle: "posix" });
  if (!clean || /^[a-z]:(?![\\/])/i.test(clean)) return "";
  if (clean.startsWith("//") && !VALID_UNC_POSIX_RE.test(clean)) return "";
  const isWinClean = /^(?:[a-z]:[\\/]|\/\/|\\\\)/i.test(clean);
  const isPosixClean = clean.startsWith("/") && !clean.startsWith("//");
  const winLike = isWinClean || platform === "win32" && !isPosixClean;
  const resolved = isPosixClean ? path.posix.normalize(clean) : winLike && !isWinClean ? path.win32.resolve(clean) : winLike ? path.win32.normalize(clean) : path.posix.resolve(posixCwd(), clean);
  let s = normPath(resolved);
  if (/^[a-z]:\/+$/i.test(s)) s = s.slice(0, 3);
  else if (s !== "/") s = s.replace(/\/+$/, "");
  return winLike || /^(?:[a-z]:\/|\/\/)/i.test(s) ? s.toLowerCase() : s;
}
function temporaryFile(filePath) {
  return `${filePath}.${randomUUID()}.tmp`;
}
function writeAtomicSync(filePath, data, modeOrOpts) {
  const mode = typeof modeOrOpts === "number" ? modeOrOpts : modeOrOpts?.mode;
  const tmp = temporaryFile(filePath);
  try {
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    if (Buffer.isBuffer(data)) {
      fs.writeFileSync(tmp, data, mode ? { mode } : void 0);
    } else {
      fs.writeFileSync(tmp, String(data ?? ""), mode ? { encoding: "utf8", mode } : "utf8");
    }
    if (mode && process.platform !== "win32") {
      try {
        fs.chmodSync(tmp, mode);
      } catch {
      }
    }
    renameWithRetrySync(tmp, filePath);
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch {
    }
  }
}
function isTestRuntime() {
  return Boolean(process.env.NODE_TEST_CONTEXT) || process.argv.some((a) => /(?:^|[\\/])test[\\/]|\.test\.mjs$/i.test(String(a)));
}
var WIN_ABS_BACKSLASH_RE = /^(?:[a-zA-Z]:\\|\\\\)/;
function pickPathApi(filePath, platform = process.platform) {
  return platform === "win32" || WIN_ABS_BACKSLASH_RE.test(String(filePath || "")) ? path.win32 : path.posix;
}
function platformBasename(filePath, platform = process.platform) {
  const s = String(filePath || "");
  return pickPathApi(s, platform).basename(s);
}
function platformIsAbsolute(filePath, platform = process.platform) {
  const s = String(filePath || "");
  return pickPathApi(s, platform).isAbsolute(s);
}
function isNodeBinaryFile(filePath, platform = process.platform) {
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
function parseSemverTuple(name2) {
  const m = /^v?(\d+)(?:\.(\d+))?(?:\.(\d+))?$/.exec(String(name2 || ""));
  return m ? [Number(m[1]), Number(m[2] || 0), Number(m[3] || 0)] : null;
}
function readEnvPath(env = process.env, platform = process.platform) {
  if (!env || typeof env !== "object") return "";
  if (platform !== "win32") return String(env.PATH || "");
  let value = "";
  for (const key of Object.keys(env)) {
    if (key.toLowerCase() === "path" && env[key]) value = String(env[key]);
  }
  return value || String(env.PATH || "");
}
function resolveNodeBinary({
  homeDir = "",
  platform = process.platform,
  env = process.env,
  execPath = process.execPath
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
        const vers = fs.readdirSync(nvmDir).map((n) => ({ name: n, semver: parseSemverTuple(n) })).filter((x) => x.semver).sort((a, b) => b.semver[0] - a.semver[0] || b.semver[1] - a.semver[1] || b.semver[2] - a.semver[2]);
        for (const v of vers) pushUnique(path.join(nvmDir, v.name, exe));
      } catch {
      }
    }
    try {
      const fnmDir = path.join(appData, "fnm", "node-versions");
      const vers = fs.readdirSync(fnmDir).map((n) => ({ name: n, semver: parseSemverTuple(n) })).filter((x) => x.semver).sort((a, b) => b.semver[0] - a.semver[0] || b.semver[1] - a.semver[1] || b.semver[2] - a.semver[2]);
      for (const v of vers) pushUnique(path.join(fnmDir, v.name, "installation", exe));
    } catch {
    }
  } else {
    const nvmRoot = path.join(home, ".nvm", "versions", "node");
    try {
      const vers = fs.readdirSync(nvmRoot).map((n) => ({ name: n, semver: parseSemverTuple(n) })).filter((x) => x.semver).sort((a, b) => b.semver[0] - a.semver[0] || b.semver[1] - a.semver[1] || b.semver[2] - a.semver[2]);
      for (const v of vers) pushUnique(path.join(nvmRoot, v.name, "bin", exe));
    } catch {
    }
    for (const dir of [
      path.join(home, ".volta", "bin"),
      path.join(home, ".fnm", "current", "bin"),
      path.join(home, ".asdf", "shims"),
      path.join(home, ".nodenv", "shims"),
      path.join("/opt", "homebrew", "bin"),
      path.join("/usr", "local", "bin"),
      path.join("/usr", "bin")
    ]) {
      pushUnique(path.join(dir, exe));
    }
  }
  for (const cand of candidates) {
    if (isNodeBinaryFile(cand, platform)) return cand;
  }
  return "";
}
function vaultStateKey(vaultPath = "", platform = process.platform) {
  const raw = String(vaultPath || "").trim();
  if (!raw) return "default";
  const clean = stripWinPrefix(raw).trim();
  if (!clean) return "default";
  const resolved = platform === "win32" ? path.win32.resolve(clean).toLowerCase() : path.posix.resolve(posixCwd(), clean);
  return createHash("sha256").update(resolved).digest("hex").slice(0, 16);
}

// src/data-paths.js
var directories = {
  archiveDir: "\u5F52\u6863",
  doneDir: "\u5F52\u6863",
  answersDir: "\u5F52\u6863/\u5BF9\u8BDD",
  conversationsDir: "\u5F52\u6863/\u5BF9\u8BDD",
  worklogDir: "\u5F52\u6863/\u5DE5\u4F5C\u65E5\u5FD7",
  exportsDir: "\u5F52\u6863/\u5BFC\u51FA",
  memoryDir: "\u8BB0\u5FC6",
  sharedDir: "\u5171\u4EAB\u8BB0\u5FC6",
  flowDir: "\u6D41\u8F6C",
  draftsDir: "\u6D41\u8F6C/\u6D3E\u53D1",
  tasksDir: "\u6D41\u8F6C/\u4EFB\u52A1",
  handoffDir: "\u6D41\u8F6C/\u4EA4\u63A5"
};
var LEGACY_DIRECTORIES = Object.freeze({
  draftsDir: "\u6D3E\u53D1",
  handoffDir: "\u4EA4\u63A5",
  answersDir: "Answers",
  conversationsDir: "Conversations",
  exportsDir: "Exports",
  worklogDir: "\u5DE5\u4F5C\u65E5\u5FD7",
  tasksDir: "\u4EFB\u52A1",
  doneDir: "done",
  localesDir: "locales"
});
var LEAF_DIR_KEYS = [
  "answersDir",
  "conversationsDir",
  "worklogDir",
  "exportsDir",
  "memoryDir",
  "sharedDir",
  "draftsDir",
  "tasksDir",
  "handoffDir"
];
var files = {
  overview: "\u957F\u671F\u8BB0\u5FC6.md",
  workbench: "\u5DE5\u4F5C\u53F0.md",
  audit: "\u5B89\u5168\u5BA1\u8BA1.md",
  changedDrafts: "\u6D3E\u53D1-\u5DF2\u6539\u52A8.md",
  diagnostics: "diagnostics-latest.json"
};
var MEMORY_INDEX_FILE = "\u7D22\u5F15.md";
var MEMORY_LOG_FILE = "log.md";
var MEMORY_RULES_FILE = "\u63D0\u53D6\u89C4\u5219.md";
var MEMORY_PROFILE_FILE = "\u5E38\u9A7B\u753B\u50CF.md";
var MEMORY_PUBLISHED_FILE = "_published.md";
var MEMORY_BTW_FEED_FILE = "_btw-feed.md";
var MEMORY_ARCHIVE_SUBDIR = "archive";
function memoryPaths(dir) {
  return {
    memoryDir: dir,
    memoryBase: dir + ".base",
    memoryHealth: dir + "-\u4F53\u68C0.md",
    memoryIndex: dir + "/" + MEMORY_INDEX_FILE,
    memoryProfile: dir + "/" + MEMORY_PROFILE_FILE,
    memoryLog: dir + "/" + MEMORY_LOG_FILE,
    memoryRules: dir + "/" + MEMORY_RULES_FILE,
    memoryFeed: dir + "/" + MEMORY_BTW_FEED_FILE,
    memoryArchive: dir + "/" + MEMORY_ARCHIVE_SUBDIR
  };
}
function legacyDataPaths(root = "Agent Deck") {
  const cleanRoot = normalizeDataDir(root) || "Agent Deck";
  const out = { root: cleanRoot };
  for (const [key, name2] of Object.entries(LEGACY_DIRECTORIES)) out[key] = cleanRoot + "/" + name2;
  out.doneArchive = out.doneDir + "/\u5DF2\u5B8C\u6210\u4EFB\u52A1.md";
  return out;
}
function resolveDataPaths(settings = {}) {
  const root = normalizeDataDir(settings?.dataDir) || "Agent Deck";
  const paths = { root };
  for (const [key, name2] of Object.entries(directories)) paths[key] = root + "/" + name2;
  for (const [key, name2] of Object.entries(files)) paths[key] = root + "/" + name2;
  const dream = settings?.dream;
  Object.assign(paths, memoryPaths(normalizeSafeVaultPath(dream?.dir) || paths.memoryDir));
  paths.overview = normalizeSafeVaultPath(dream?.path) || paths.overview;
  paths.sharedDir = normalizeSafeVaultPath(dream?.share?.dir) || paths.sharedDir;
  paths.doneArchive = normalizeSafeVaultPath(settings?.doneArchivePath) || paths.archiveDir + "/\u5DF2\u5B8C\u6210\u4EFB\u52A1.md";
  paths.localesDir = legacyDataPaths(root).localesDir;
  paths.localeTemplate = paths.localesDir + "/template.json";
  return paths;
}
var DEFAULT_PATHS = Object.freeze(resolveDataPaths());
function managedDataPaths(paths) {
  const legacy = legacyDataPaths(paths.root);
  const dirs = [...new Set([
    ...LEAF_DIR_KEYS.map((key) => paths[key]),
    ...Object.keys(LEGACY_DIRECTORIES).map((key) => legacy[key])
  ].filter(Boolean))];
  const managedFiles = [...new Set([
    ...Object.keys(files).map((key) => paths[key]),
    paths.doneArchive,
    legacy.doneArchive,
    paths.memoryBase,
    paths.memoryHealth
  ].filter(Boolean))];
  return { dirs, files: managedFiles };
}
var demoPrefixes = ["\u529F\u80FD\u793A\u4F8B-", "Welcome-"];
var starterFiles = ["\u65B0\u624B\u4E0A\u624B\u6307\u5357.md", "Quick-Start-Guide.md"];
function isDemoFile(name2) {
  if (name2.includes("/") || name2.includes("\\")) return false;
  const low = name2.toLowerCase();
  if (starterFiles.some((file) => low === file.toLowerCase())) return true;
  return demoPrefixes.some((prefix) => name2.length > prefix.length + 3 && low.startsWith(prefix.toLowerCase()) && /\.md$/i.test(name2));
}

// src/memory-store.js
import { createHash as createHash2 } from "crypto";

// src/core/outline.js
var LIST_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+([^\r]*)\r?$/;
var TASK_KWS = "TODOFORAI|TODO4AI|TODO2AI|TODOTOAI|TODO|DOING|LATER|NOW|PAUSED|TOREVIEW|HITLIMIT|NEEDOK|QUEUED|ERRORED|DELEGATED|WAITING|WAIT|SUSPENDED|IN-PROGRESS|DONE|CANCELED|CANCELLED|FAILED";
var MIRROR_LINE_RE = new RegExp(`^\\s*(?:[-*+]|\\d+[.)])\\s+(?:\\[[^\\]]\\]\\s+)?(?:(?:${TASK_KWS})\\s+)?(!?\\[\\[([^\\]|#]+)#\\^([A-Za-z0-9-]+)(?:\\|([^\\]]+))?\\]\\])\\s*$`, "i");
function width(line) {
  let w = 0;
  for (const c of (/^\s*/.exec(line) || [""])[0]) w += c === "	" ? 4 : 1;
  return w;
}
function fencedLines(lines) {
  const out = /* @__PURE__ */ new Set();
  let fence = "";
  let size = 0;
  for (let n = 0; n < lines.length; n++) {
    const m = /^\s*(`{3,}|~{3,})([^\r]*)\r?$/.exec(lines[n]);
    if (fence || m) out.add(n);
    if (m && !fence) {
      fence = m[1][0];
      size = m[1].length;
    } else if (m && m[1][0] === fence && m[1].length >= size && !m[2].trim()) {
      fence = "";
    }
  }
  return out;
}
var YAML_KEY_LINE_RE = /^(?:["'][^"'\n]+["']|[^\s:#\-?*!&|>%@`[\]{},][^\n:]*?)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
var MD_NON_YAML_LINE_RE = /^(?:<!--|`{3,}|~{3,}|>(?:\s|$)|[*+]\s|\d+[.)]\s)/;
function isValidFrontmatterBody(bodyLines, { requireKey = false } = {}) {
  let hasKey = false;
  let openKey = false;
  let sawComment = false;
  for (const rawLine of bodyLines) {
    const line = String(rawLine ?? "").replace(/\r$/, "");
    if (!line.trim()) continue;
    if (/^\s/.test(line)) {
      if (!hasKey) return false;
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      if (/^#{2,6}\s/.test(trimmed)) return false;
      sawComment = true;
      continue;
    }
    if (MD_NON_YAML_LINE_RE.test(line)) return false;
    const m = YAML_KEY_LINE_RE.exec(line);
    if (m) {
      hasKey = true;
      const val = String(m[1] ?? "").trim();
      openKey = !val || /^[|>][+-]?\d*$/.test(val);
      continue;
    }
    if (/^-(?:\s|$)/.test(line)) {
      if (!openKey) return false;
      continue;
    }
    if (!hasKey) return false;
    openKey = false;
  }
  if (requireKey) return hasKey;
  return hasKey || !sawComment;
}
function frontmatterEnd(lines, { requireClosed = false, requireKey = false } = {}) {
  if (!Array.isArray(lines) || String(lines[0] ?? "").replace(/^\uFEFF/, "").trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() !== "---") continue;
    if (!isValidFrontmatterBody(lines.slice(1, i), { requireKey })) return 0;
    return i + 1;
  }
  if (requireClosed) return 0;
  return isValidFrontmatterBody(lines.slice(1), { requireKey }) ? lines.length : 0;
}
function unYamlStr(value) {
  const text = String(value ?? "").trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try {
      return JSON.parse(text);
    } catch {
      return text.slice(1, -1).replace(/\\(["\\])/g, "$1");
    }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}
function yamlStr(value) {
  return JSON.stringify(String(value ?? "")).replace(
    /[\u007f-\u009f\u2028\u2029\ufffe\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`
  );
}
function safeDecodeUri(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}
var BLOCK_ID_RE = /\s+\^([A-Za-z0-9-]+)\s*$/;
var PIN_MARKER_STRIP_RE = /[ \t]*<!--\s*ad-pin\s*-->[ \t]*/gi;
var RECORD_PROVENANCE_RE = /[ \t]+<!-- ad-(?:(?:turn|summary(?:-pending)?):[A-Za-z0-9_-]+:\d+|clock:[a-f0-9]+|(?:cont|btw):[A-Za-z0-9_-]+:[a-f0-9]+) -->/g;
var LAYOUT_MARKER_LOOSE_RE = /^\s*<!--\s*agent-deck:(?:layout|section):[^>]+-->\s*$/i;
var JOURNAL_PROJECT_MARKER = "<!-- ad-journal-project -->";
var JOURNAL_PROJECT_HEADING_RE = new RegExp(`^(### .+?) ${JOURNAL_PROJECT_MARKER}[ \\t]*$`);
function sliceFrontmatter(raw) {
  const text = String(raw ?? "").replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { text, lines, fmLines: null, bodyLines: lines, end: -1 };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return { text, lines, fmLines: null, bodyLines: lines, end: -1 };
  return { text, lines, fmLines: lines.slice(1, end), bodyLines: lines.slice(end + 1), end };
}
function parseYamlListValue(raw) {
  if (Array.isArray(raw)) return raw.map((x) => unYamlStr(x).trim()).filter(Boolean);
  const s = String(raw || "").trim();
  if (!s) return [];
  if (s.startsWith("[") && s.endsWith("]")) {
    return s.slice(1, -1).split(/[,，]/).map((x) => unYamlStr(x).trim()).filter(Boolean);
  }
  return s.split(/[,，]/).map((x) => unYamlStr(x).trim()).filter(Boolean);
}
function parseFrontmatterBlock(lines = []) {
  const fmEnd = frontmatterEnd(lines);
  if (fmEnd <= 1 || lines[fmEnd - 1]?.trim() !== "---") {
    return { fmEnd: 0, meta: {} };
  }
  const meta = {};
  let activeKey = "";
  for (const rawLine of lines.slice(1, fmEnd - 1)) {
    const line = String(rawLine || "").replace(/\r$/, "");
    const m = /^([A-Za-z_][\w-]*):(?:\s*(.*))?$/.exec(line);
    if (m) {
      const key = m[1].toLowerCase();
      const val = String(m[2] ?? "").trim();
      if (val) {
        activeKey = "";
        meta[key] = val.startsWith("[") && val.endsWith("]") ? parseYamlListValue(val) : unYamlStr(val);
      } else {
        activeKey = key;
        meta[key] = [];
      }
      continue;
    }
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item && activeKey && Array.isArray(meta[activeKey])) {
      const v = unYamlStr(item[1]).trim();
      if (v) meta[activeKey].push(v);
    }
  }
  return { fmEnd, meta };
}
function subtreeEnd(lines, startLine, maxEnd = lines.length) {
  const indent = width(lines[startLine] || "");
  let end = startLine + 1;
  const limit = Math.min(maxEnd, lines.length);
  while (end < limit && (!lines[end].trim() || width(lines[end]) > indent)) end++;
  return end;
}

// src/memory-graph.js
var CONCEPT_STOPWORDS = /* @__PURE__ */ new Set([
  "ai",
  "agent",
  "llm",
  "app",
  "web",
  "api",
  "ui",
  "ux",
  "mac",
  "ios",
  "todo",
  "done",
  "note",
  "notes",
  "work",
  "code",
  "test",
  "git",
  "\u65E5\u5E38",
  "\u53E3\u5F84",
  "\u81EA\u6211",
  "\u5386\u53F2",
  "\u8BB0\u5FC6",
  "\u5F00\u53D1",
  "\u7528\u6237",
  "\u65B9\u6CD5",
  "\u7CFB\u7EDF",
  "\u5DE5\u5177",
  "\u9879\u76EE",
  "\u6982\u5FF5",
  "\u95EE\u9898",
  "\u8BB0\u5F55",
  "\u5185\u5BB9",
  "\u8BBE\u8BA1",
  "\u89C6\u9891",
  "\u6587\u7AE0",
  "\u5B66\u4E60",
  "\u6295\u8D44",
  "\u7BA1\u7406",
  "\u5DE5\u4F5C",
  "\u65F6\u95F4",
  "\u6570\u636E",
  "\u6A21\u578B",
  "\u601D\u7EF4",
  "\u7ED3\u6784",
  "\u539F\u5219",
  "\u7ECF\u9A8C",
  "\u4E60\u60EF",
  "\u504F\u597D",
  "\u5206\u6790",
  "\u5199\u4F5C",
  "\u4EA7\u54C1",
  "\u77E5\u8BC6",
  "\u641C\u7D22",
  "\u4FE1\u606F",
  "\u6587\u4EF6",
  "\u6D88\u8D39",
  "\u98CE\u9669",
  "\u601D\u8DEF",
  "\u903B\u8F91",
  "\u65B9\u5F0F",
  "\u7B56\u7565",
  "\u80FD\u529B",
  "\u4EF7\u503C",
  "\u673A\u5236",
  "\u72B6\u6001",
  "\u6A21\u5F0F",
  "\u4F18\u5316",
  "\u65B9\u6848",
  "\u6D41\u7A0B",
  "\u573A\u666F",
  "\u6548\u679C",
  "\u91CD\u70B9",
  "\u6838\u5FC3",
  "\u57FA\u7840",
  "\u89C4\u5219",
  "\u7ED3\u8BBA",
  "\u5EFA\u8BAE",
  "\u5224\u65AD",
  "\u6D4B\u8BD5",
  "\u914D\u7F6E",
  "\u529F\u80FD",
  "\u4EA4\u4E92",
  "\u89C6\u56FE",
  "\u5217\u8868",
  "\u76EE\u5F55",
  "\u8DEF\u5F84",
  "\u94FE\u63A5",
  "\u6587\u672C",
  "\u683C\u5F0F",
  "\u73AF\u5883",
  "\u811A\u672C"
]);
var SKIP_PREFIXES = ["\u65E5\u8BB0/", DEFAULT_PATHS.root.toLowerCase() + "/", "\u6280\u80FD/", "templates/", "assets/", "excalidraw/"];
function normalizeLinkName(raw) {
  let s = String(raw || "").trim();
  if (!s) return "";
  s = s.replace(/^"+|"+$/g, "").replace(/^'+|'+$/g, "").trim();
  if (s.startsWith("[[") && s.endsWith("]]")) s = s.slice(2, -2);
  s = s.split("|")[0].split("#")[0].trim();
  if (s.toLowerCase().endsWith(".md")) s = s.slice(0, -3).trim();
  return s;
}
function extractSourceNotes(sources = []) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const raw of Array.isArray(sources) ? sources : []) {
    const m = /^\[\[([^\]]+)\]\]/.exec(String(raw || "").trim());
    if (!m) continue;
    const inner = m[1].split("|")[0].trim();
    if (!inner) continue;
    const canonical = `[[${inner}]]`;
    if (!seen.has(canonical)) {
      seen.add(canonical);
      out.push(canonical);
    }
  }
  return out;
}
var QUOTE_PAIRS = [
  ["\u300C", "\u300D"],
  ["\u300E", "\u300F"],
  ["\u300A", "\u300B"],
  ["\u3010", "\u3011"],
  ["\u201C", "\u201D"],
  ["\u2018", "\u2019"]
];
function deriveShortMemoryTitle(text = "", max = 22) {
  let s = String(text || "").replace(/[\r\n]+/g, " ").trim();
  s = s.replace(/（待验证(?:推断)?）$/g, "").replace(/[（(][^）)]{1,24}[）)]/g, "").trim();
  const prefixes = [
    /^(?:用户在|用户的|用户指定|用户习惯|用户认为|用户偏好|用户要求|用户倾向|用户推断|用户以|用户按)[，：:\s]*/u,
    /^(?:AI\s*编码记录里的|AI\s*记录称|AI\s*记录建议|AI\s*记录提出|AI\s*记录认为|AI\s*记录将)[，：:\s]*/iu,
    /^(?:推断|用户)[，：:\s]+/u
  ];
  for (let pass = 0; pass < 2; pass++) {
    for (const re of prefixes) s = s.replace(re, "").trim();
  }
  s = Array.from(s, (ch) => ch.charCodeAt(0) < 32 ? " " : ch).join("").replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
  if (!s) return "\u8BB0\u5FC6";
  const trailingRe = /[，。、；：！？,.;:!?（(【「『《“‘\-_\s]+$/u;
  const finalizeTitle = (rawTitle) => {
    const clean = String(rawTitle || "").replace(trailingRe, "").replace(/\.+$/, "").trim();
    if (!clean) return "\u8BB0\u5FC6";
    return /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(clean) ? `${clean}_` : clean;
  };
  const chars = [...s];
  if (chars.length <= max) {
    return finalizeTitle(s);
  }
  const openSet = new Set(QUOTE_PAIRS.map(([o]) => o));
  const closeToOpen = new Map(QUOTE_PAIRS.map(([o, c]) => [c, o]));
  const stack = [];
  let clauseCut = -1;
  for (let i = 0; i < Math.min(chars.length, max); i++) {
    const ch = chars[i];
    if (openSet.has(ch)) {
      stack.push(ch);
    } else if (closeToOpen.has(ch)) {
      const want = closeToOpen.get(ch);
      const pos = stack.lastIndexOf(want);
      if (pos >= 0) stack.splice(pos, 1);
    } else if (i >= 9 && stack.length === 0 && "\uFF0C\u3002\uFF1B\uFF1A\u3001,.;:".includes(ch)) {
      const candidate = chars.slice(0, i).join("").replace(trailingRe, "").trim();
      if (i <= 13 && /^(?:在.{1,10}[中时里内]|当.{1,10}时|对于.{1,10}|关于.{1,10}|涉及.{1,10})$/u.test(candidate)) {
        continue;
      }
      clauseCut = i;
      break;
    }
  }
  if (clauseCut >= 9) {
    const picked = finalizeTitle(chars.slice(0, clauseCut).join(""));
    if (picked && picked !== "\u8BB0\u5FC6") return picked;
  }
  let cut = chars.slice(0, max).join("");
  if (/[A-Za-z0-9_-]$/.test(cut) && chars[max] && /[A-Za-z0-9_-]/.test(chars[max])) {
    const trimmed = cut.replace(/[A-Za-z0-9_-]+$/, "").trim();
    if ([...trimmed].length >= 6) cut = trimmed;
  }
  for (const [open, close] of QUOTE_PAIRS) {
    const openIdx = cut.lastIndexOf(open);
    const closeIdx = cut.lastIndexOf(close);
    if (openIdx >= 0 && openIdx > closeIdx) {
      const before = cut.slice(0, openIdx).replace(trailingRe, "").trim();
      if ([...before].length >= 6) cut = before;
      else cut = cut.slice(0, openIdx) + cut.slice(openIdx + open.length);
    }
  }
  const strippedDangling = cut.replace(trailingRe, "").replace(/[的了着和与及或把被将对向在为是]+$/u, "").trim();
  if ([...strippedDangling].length >= 6) cut = strippedDangling;
  return finalizeTitle(cut);
}
function normKey(value) {
  return String(value || "").trim().toLowerCase().replace(/[\s_\-·.]+/g, "");
}
function classifyConceptTerm(term) {
  const clean = String(term || "").trim();
  const low = clean.toLowerCase();
  if (!clean || clean.length < 2 || clean.length > 24) return "";
  if (/^\d+$/.test(clean) || /^[a-z0-9_-]{1,2}$/i.test(clean)) return "";
  if (CONCEPT_STOPWORDS.has(low)) return "";
  if (/^[a-z0-9][a-z0-9 _.-]*$/i.test(clean)) return clean.length >= 3 ? "strict" : "";
  if (/^[a-z][\u4e00-\u9fff]+$/i.test(clean)) return "strict";
  if (/^[\u4e00-\u9fff]+$/.test(clean)) return [...clean].length >= 3 ? "strict" : "candidate";
  return [...clean].length >= 3 ? "strict" : "";
}
function iterConceptFiles(files2 = [], {
  excludedDirs = [],
  memoryDir = DEFAULT_PATHS.memoryDir,
  incomingCounts = null,
  maxHubInlinks = 80,
  exemptProjects = []
} = {}) {
  const memPrefix = `${String(memoryDir || DEFAULT_PATHS.memoryDir).replace(/\/+$/, "").toLowerCase()}/`;
  const excluded = (Array.isArray(excludedDirs) ? excludedDirs : []).map((d) => String(d || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "").toLowerCase()).filter(Boolean);
  const exemptKeys = new Set((Array.isArray(exemptProjects) ? exemptProjects : []).map((p) => normKey(p)).filter(Boolean));
  const out = [];
  for (const rawFile of files2 || []) {
    const filePath = typeof rawFile === "string" ? rawFile : String(rawFile?.path || "");
    if (!filePath || !filePath.toLowerCase().endsWith(".md")) continue;
    const lowPath = filePath.toLowerCase();
    if (lowPath.startsWith(memPrefix)) continue;
    if (SKIP_PREFIXES.some((p) => lowPath.startsWith(p))) continue;
    if (excluded.some((d) => lowPath === d || lowPath.startsWith(`${d}/`))) continue;
    const baseName = String(rawFile?.name || filePath.split("/").pop().slice(0, -3)).trim();
    if (!baseName) continue;
    const aliases = Array.isArray(rawFile?.aliases) ? rawFile.aliases : typeof rawFile?.aliases === "string" ? rawFile.aliases.split(/[,，]/) : [];
    const nk = normKey(baseName);
    const isExemptProject = nk && exemptKeys.has(nk) || aliases.some((a) => exemptKeys.has(normKey(a)));
    if (!isExemptProject && incomingCounts && (incomingCounts.get(filePath) || 0) >= maxHubInlinks) continue;
    out.push({ filePath, baseName, aliases, nk });
  }
  return out;
}
function buildConceptAliasMap(files2 = [], opts = {}) {
  const byTrigger = /* @__PURE__ */ new Map();
  for (const { baseName, aliases } of iterConceptFiles(files2, opts)) {
    const groupTerms = [];
    const seen = /* @__PURE__ */ new Set();
    for (const raw of [baseName, ...aliases]) {
      const term = String(raw || "").trim();
      if (!term || !classifyConceptTerm(term)) continue;
      const tk = term.toLowerCase();
      if (seen.has(tk)) continue;
      seen.add(tk);
      groupTerms.push(term);
      if (groupTerms.length >= 8) break;
    }
    if (groupTerms.length < 2) continue;
    for (const trigger of groupTerms) {
      const tk = trigger.toLowerCase();
      const expansions = groupTerms.filter((t) => t.toLowerCase() !== tk).slice(0, 4);
      if (!expansions.length) continue;
      const prev = byTrigger.get(tk);
      if (!prev) {
        byTrigger.set(tk, {
          trigger,
          low: tk,
          canonical: baseName,
          isAscii: /^[a-z0-9][a-z0-9 _.-]*$/i.test(trigger),
          expansions
        });
      } else {
        const merged = [.../* @__PURE__ */ new Set([...prev.expansions, ...expansions])].slice(0, 4);
        byTrigger.set(tk, { ...prev, expansions: merged });
      }
    }
  }
  const triggers = [...byTrigger.values()].sort((a, b) => b.low.length - a.low.length || a.canonical.localeCompare(b.canonical));
  return { triggers, size: triggers.length };
}
function entryRefKeys(entry) {
  const keys = [];
  if (entry?.id) keys.push(String(entry.id).trim().toLowerCase());
  const cleanPath = String(entry?.path || "").replace(/\\/g, "/").replace(/\.md$/i, "").trim();
  if (cleanPath) keys.push(normKey(cleanPath));
  const fileBase = cleanPath.split("/").pop()?.trim() || "";
  if (fileBase) keys.push(normKey(fileBase));
  if (entry?.name) keys.push(normKey(entry.name));
  return [...new Set(keys.filter(Boolean))];
}
var MEMORY_ID_RE = /^m-[a-z0-9-]+$/i;
function resolveExtendsTarget(byRef, raw) {
  const targetName = normalizeLinkName(raw).replace(/\\/g, "/");
  if (!targetName) return null;
  if (MEMORY_ID_RE.test(targetName)) return byRef.get(targetName.toLowerCase()) || null;
  const full = normKey(targetName);
  if (full && byRef.has(full)) return byRef.get(full);
  const base = normKey(targetName.split("/").pop());
  return base ? byRef.get(base) || null : null;
}
function buildExtendsGraph(activeEntries = []) {
  const byRef = /* @__PURE__ */ new Map();
  const extendedBy = /* @__PURE__ */ new Map();
  for (const e of activeEntries) {
    for (const k of entryRefKeys(e)) if (!byRef.has(k)) byRef.set(k, e);
  }
  for (const child of activeEntries) {
    for (const raw of Array.isArray(child?.extends) ? child.extends : []) {
      const parent = resolveExtendsTarget(byRef, raw);
      if (!parent || parent === child) continue;
      const pk = parent.id || entryRefKeys(parent)[0];
      if (!pk) continue;
      const bucket = extendedBy.get(pk) || [];
      if (!bucket.includes(child)) bucket.push(child);
      extendedBy.set(pk, bucket);
    }
  }
  return { byRef, extendedBy };
}
function expandExtendsMemories(activeEntries = [], hits = /* @__PURE__ */ new Map(), { seedEntryIds = null, limit = 6 } = {}) {
  const active = (activeEntries || []).filter((e) => e && e.state === "\u6709\u6548" && !e.private && e.status !== "deprecated" && e.status !== "rejected" && e.verdict !== "refuted");
  if (!active.length) return hits;
  const { byRef, extendedBy } = buildExtendsGraph(active);
  const seedIds = /* @__PURE__ */ new Set([...hits.keys(), ...Array.isArray(seedEntryIds) || seedEntryIds instanceof Set ? seedEntryIds : []]);
  if (!seedIds.size) return hits;
  const byId = new Map(active.map((e) => [e.id, e]));
  let added = 0;
  for (const id of seedIds) {
    if (added >= limit) break;
    const entry = byId.get(id);
    if (!entry) continue;
    const selfLabel = String(entry.path || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "").trim() || entry.id;
    const pk = entry.id || entryRefKeys(entry)[0];
    for (const child of extendedBy.get(pk) || []) {
      if (added >= limit) break;
      if (!hits.has(child.id)) {
        hits.set(child.id, { hop: 1, via: `\u8865\u5145\u7EC6\u5219:${selfLabel}`, bonus: 2.6, explicitRef: true, extendsEdge: true });
        added++;
      }
    }
    for (const raw of Array.isArray(entry.extends) ? entry.extends : []) {
      if (added >= limit) break;
      const parent = resolveExtendsTarget(byRef, raw);
      if (parent && parent.id !== entry.id && !hits.has(parent.id)) {
        hits.set(parent.id, { hop: 1, via: `\u5EF6\u4F38\u81EA:${selfLabel}`, bonus: 2.6, explicitRef: true, extendsEdge: true });
        added++;
      }
    }
  }
  return hits;
}

// src/core/memory-query-core.js
var MIN_MEMORY_OVERLAP = 2;
var COMMON_LATIN = /* @__PURE__ */ new Set([
  "the",
  "and",
  "for",
  "are",
  "was",
  "were",
  "you",
  "can",
  "could",
  "did",
  "does",
  "had",
  "has",
  "how",
  "who",
  "why",
  "would",
  "should",
  "its",
  "our",
  "not",
  "but",
  "out",
  "too",
  "about",
  "please",
  "an",
  "as",
  "at",
  "be",
  "by",
  "do",
  "if",
  "in",
  "is",
  "it",
  "me",
  "my",
  "of",
  "on",
  "or",
  "so",
  "to",
  "up",
  "us",
  "we"
]);
var STOP_LATIN = /* @__PURE__ */ new Set([
  "this",
  "that",
  "with",
  "from",
  "have",
  "will",
  "your",
  "they",
  "them",
  "what",
  "when",
  "where",
  "which",
  "into",
  "onto",
  "only",
  "also",
  "more",
  "most",
  "some",
  "such",
  "than",
  "then",
  "very",
  "just",
  "like",
  "make",
  "made",
  "need",
  "used",
  "using",
  "work",
  "done",
  "todo",
  "doing",
  "note",
  "notes",
  "file",
  "files",
  "code",
  "test",
  "tests",
  "task",
  "tasks",
  "mode",
  "user",
  "agent",
  "agents",
  "claude",
  "codex",
  "obsidian",
  "plugin",
  "true",
  "false",
  "null",
  "none",
  "json",
  "markdown"
]);
var STOP_CJK = /* @__PURE__ */ new Set([
  "\u7528\u6237",
  "\u53EF\u4EE5",
  "\u9700\u8981",
  "\u901A\u8FC7",
  "\u8FDB\u884C",
  "\u4F7F\u7528",
  "\u4E00\u4E2A",
  "\u6CA1\u6709",
  "\u4E0D\u662F",
  "\u8FD9\u4E2A",
  "\u90A3\u4E2A",
  "\u5982\u679C",
  "\u56E0\u4E3A",
  "\u6240\u4EE5",
  "\u4EE5\u53CA",
  "\u6216\u8005",
  "\u76F8\u5173",
  "\u76EE\u524D",
  "\u5F53\u524D",
  "\u95EE\u9898",
  "\u5185\u5BB9",
  "\u8BB0\u5F55",
  "\u5EFA\u8BAE",
  "\u63D0\u51FA",
  "\u8BA4\u4E3A",
  "\u89C9\u5F97",
  "\u81EA\u5DF1",
  "\u6211\u4EEC",
  "\u4ED6\u4EEC",
  "\u8BBE\u7F6E",
  "\u600E\u4E48",
  "\u5982\u4F55",
  "\u4EC0\u4E48",
  "\u54EA\u4E9B",
  "\u8FD9\u6837",
  "\u90A3\u6837",
  "\u5DF2\u7ECF",
  "\u4ECD\u7136",
  "\u8FD8\u662F",
  "\u867D\u7136",
  "\u4F46\u662F",
  "\u4E0D\u8FC7",
  "\u800C\u4E14",
  "\u5E76\u4E14",
  "\u53EA\u662F",
  "\u5C31\u662F",
  "\u5173\u4E8E",
  "\u5BF9\u4E8E",
  "\u65F6\u5019",
  "\u5730\u65B9",
  "\u65B9\u9762",
  "\u60C5\u51B5",
  "\u65B9\u5F0F",
  "\u65B9\u6CD5",
  "\u4F5C\u4E3A",
  "\u6210\u4E3A",
  "\u56E0\u6B64",
  "\u4ECE\u800C",
  "\u907F\u514D",
  "\u786E\u4FDD",
  "\u5E94\u5F53",
  "\u5FC5\u987B",
  "\u5E94\u8BE5",
  "\u4E00\u4E0B",
  "\u4E00\u4E9B",
  "\u8FD9\u4E9B",
  "\u90A3\u4E9B",
  "\u540C\u65F6",
  "\u53E6\u5916",
  "\u5176\u4F59",
  "\u5176\u4ED6",
  "\u6240\u6709",
  "\u5168\u90E8"
]);
var HYBRID_TERM_RE = /[a-z]\s*[\u4e00-\u9fff]/gi;
var TOKEN_RE = /[a-z0-9_-]{2,}|[\u4e00-\u9fff]+/g;
function rawTerms(value) {
  const s = String(value || "");
  const out = /* @__PURE__ */ new Set();
  for (const w of s.toLowerCase().match(TOKEN_RE) || []) {
    if (/^[\u4e00-\u9fff]/.test(w)) {
      const chars = [...w];
      for (let i = 1; i < chars.length; i++) out.add(chars[i - 1] + chars[i]);
    } else {
      out.add(w);
    }
  }
  for (const m of s.matchAll(HYBRID_TERM_RE)) {
    if (m.index > 0 && /[a-z0-9]/i.test(s[m.index - 1])) continue;
    out.add(m[0].replace(/\s+/g, "").toLowerCase());
  }
  return out;
}
function terms(value) {
  const raw = rawTerms(value);
  if (!raw.size) return raw;
  const filtered = new Set([...raw].filter((t) => !STOP_CJK.has(t)));
  return filtered.size ? filtered : raw;
}
function isHybridTerm(term) {
  return /^[a-z][\u4e00-\u9fff]$/.test(String(term || ""));
}
function isDistinctiveLatinTerm(term) {
  return /^[a-z0-9][a-z0-9_-]{3,}$/.test(term) && !/^\d+$/.test(term) && !STOP_LATIN.has(term);
}
var PRIVATE_FM_KEY_RE = /^(?:["'][^"'\n]+["']|[^\s:#\-?*!&|>%@`[\]{},][^\n:]*?)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
var PRIVATE_FM_MD_RE = /^(?:<!--|`{3,}|~{3,}|>(?:\s|$)|[*+]\s|\d+[.)]\s|#{2,6}\s)/;
function isPrivateFrontmatter(raw) {
  const lines = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") return false;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return false;
  const body = lines.slice(1, end);
  let hasKey = false;
  let openKey = false;
  for (const rawLine of body) {
    const line = rawLine.replace(/\r$/, "");
    if (!line.trim()) continue;
    if (/^\s/.test(line)) {
      if (!hasKey) return false;
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      if (/^#{2,6}\s/.test(trimmed)) return false;
      continue;
    }
    if (PRIVATE_FM_MD_RE.test(line)) return false;
    const km = PRIVATE_FM_KEY_RE.exec(line);
    if (km) {
      hasKey = true;
      const v = String(km[1] ?? "").trim();
      openKey = !v || /^[|>][+-]?\d*$/.test(v);
      continue;
    }
    if (/^-(?:\s|$)/.test(line)) {
      if (!openKey) return false;
      continue;
    }
    if (!hasKey) return false;
    openKey = false;
  }
  if (!hasKey) return false;
  for (const line of body) {
    const m = /^(?:private|"private"|'private')\s*:\s*(.+?)\s*$/i.exec(line);
    if (!m) continue;
    let val = m[1].trim();
    if (/^["']/.test(val)) {
      const q = val[0];
      const closeIdx = val.indexOf(q, 1);
      val = closeIdx > 0 ? val.slice(1, closeIdx) : val.slice(1);
    } else {
      val = val.replace(/\s+#.*$/, "");
    }
    return val.trim().toLowerCase() === "true";
  }
  return false;
}
function normalizeExcludedDirs(dirs = []) {
  const list = Array.isArray(dirs) ? dirs : String(dirs || "").split(/[\n,;]+/);
  return list.map((d) => String(d || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, "")).filter(Boolean);
}
function createPathExclusion(excludedDirs = [], { caseInsensitive = typeof process !== "undefined" && process.platform === "win32" } = {}) {
  const key = (value) => caseInsensitive ? value.toLowerCase() : value;
  const dirs = normalizeExcludedDirs(excludedDirs).map(key);
  return (notePath) => {
    const norm = key(String(notePath || "").trim().replace(/\\/g, "/").replace(/^\/+/, ""));
    return dirs.some((dir) => norm === dir || norm.startsWith(dir + "/"));
  };
}
function isPathExcluded(notePath, excludedDirs, options) {
  return createPathExclusion(excludedDirs, options)(notePath);
}
function normalizeProjectKey(name2) {
  return String(name2 || "").toLowerCase().replace(/[\s_\-·.]+/g, "");
}
function stripLinkWrap(raw) {
  return String(raw || "").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim();
}
function memoryDomainName(value) {
  if (typeof value !== "string") return "";
  return stripLinkWrap(value.trim()).replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "").replace(/[<>\r\n]+/g, " ").trim().slice(0, 40);
}
function memoryDomainKey(value) {
  return normalizeProjectKey(memoryDomainName(value));
}
function entryMetaTerms(entry) {
  const parts = [];
  if (entry?.project) parts.push(entry.project);
  if (entry?.projectLink) parts.push(stripLinkWrap(entry.projectLink));
  if (Array.isArray(entry?.concepts)) parts.push(...entry.concepts.map(stripLinkWrap));
  if (Array.isArray(entry?.extends)) parts.push(...entry.extends.map(stripLinkWrap));
  if (Array.isArray(entry?.conflictsWith)) parts.push(...entry.conflictsWith.map(stripLinkWrap));
  if (entry?.appliesTo) parts.push(entry.appliesTo);
  if (Array.isArray(entry?.tags)) parts.push(...entry.tags);
  if (entry?.domain) parts.push(entry.domain);
  if (entry?.category) parts.push(entry.category);
  if (entry?.description) parts.push(entry.description);
  if (entry?.type) parts.push(entry.type);
  if (entry?.kind) parts.push(entry.kind);
  for (const src of entry?.sources || []) {
    const m = /^\[\[([^\]|#]+)/.exec(String(src || ""));
    if (m) parts.push(m[1].split("/").pop());
  }
  return terms(parts.join(" "));
}
function projectScopeTerms(projectName = "", entry = null) {
  const out = /* @__PURE__ */ new Set();
  for (const raw of [projectName, entry?.project, stripLinkWrap(entry?.projectLink)]) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    for (const w of terms(clean)) out.add(w);
    for (const part of clean.split(/[\s_\-·./]+/)) {
      if (!part) continue;
      for (const w of terms(part)) out.add(w);
    }
  }
  return out;
}
function entryTriggerTerms(entry) {
  const parts = [];
  if (entry?.description) parts.push(entry.description);
  if (Array.isArray(entry?.tags)) parts.push(...entry.tags);
  if (Array.isArray(entry?.concepts)) parts.push(...entry.concepts.map(stripLinkWrap));
  return terms(parts.join(" "));
}
var TECH_DOMAINS = /* @__PURE__ */ new Set(["engineering", "code", "dev", "build", "cross-platform", "readers", "ops", "infra", "software", "tech"]);
var LIFE_DOMAINS = /* @__PURE__ */ new Set(["life", "health", "personal", "lifestyle", "family", "travel", "finance", "diet", "sleep"]);
var PERSONAL_LIFE_RE = /(睡眠|作息|座驾|汽车|轮毂|健身|体重|饮食|咖啡|买房|红利股|老登股|消费板块|旅游|家人|父母|恋爱|婚姻|星座|\br90\b)/i;
var PROPOSAL_ONLY_RE = /(?:尚未实施|未实施|仍待.{0,12}验证|尚未验证|不能视为已验证|未说明是否实测|未经验证的推断|(?:只|仅)完成改造.{0,16}待.{0,8}验证)/;
function parseLocalDateMs(raw) {
  const s = String(raw || "").trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return NaN;
  return (/* @__PURE__ */ new Date(`${s}T00:00:00`)).getTime();
}
function isMemoryStale(entry, nowMs = Date.now()) {
  return [entry?.staleAfter, entry?.validUntil].some((date) => {
    const ms = parseLocalDateMs(date);
    return Number.isFinite(ms) && nowMs >= ms + 864e5;
  });
}
function effectiveMemoryDate(entry) {
  const ev = String(entry?.eventDate || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(ev) && Number.isFinite(Date.parse(ev))) return ev;
  const d = String(entry?.date || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) ? d : "";
}
function deriveTrustLevel(entry) {
  if (!entry) return "unverified";
  const verifiers = [];
  if (Array.isArray(entry.verifiedRecords)) {
    for (const rec of entry.verifiedRecords) {
      const by = typeof rec === "string" ? rec : rec?.by;
      const clean = String(by || "").trim().toLowerCase();
      if (clean) verifiers.push(clean);
    }
  }
  const bySingle = String(entry.verifiedBy || "").trim().toLowerCase();
  if (bySingle) verifiers.push(bySingle);
  if (verifiers.some((v) => v.startsWith("human:"))) return "human-reviewed";
  if (verifiers.length) return "machine-confirmed";
  if (entry.verified === true) return "human-reviewed";
  const prov = String(entry.provenance || "").trim().toLowerCase();
  const gen = String(entry.generatedBy || "").trim().toLowerCase();
  if (prov === "ai-log" || gen === "mcp") return "ai-derived";
  if (prov) return "user-authored";
  const srcs = Array.isArray(entry.sources) ? entry.sources.map((s) => String(s || "")) : [];
  if (srcs.some((s) => s.includes("AI \u8BB0\u5F55")) && !srcs.some((s) => s.includes("\u7528\u6237\u65E5\u5FD7"))) return "ai-derived";
  if (srcs.length) return "user-authored";
  return "unverified";
}
function isPersonalKind(entry) {
  return entry?.kind === "fact" || entry?.kind === "pattern" || entry?.type === "\u4E8B\u5B9E" || entry?.type === "\u5F85\u9A8C\u8BC1\u89C4\u5F8B";
}
function isLessonKind(entry) {
  return entry?.kind === "lesson" || entry?.type === "\u9879\u76EE\u7ECF\u9A8C";
}
function isTechDomain(entry) {
  return TECH_DOMAINS.has(String(entry?.domain || "").trim().toLowerCase());
}
function isLifeDomain(entry) {
  return LIFE_DOMAINS.has(String(entry?.domain || "").trim().toLowerCase());
}
function analyzeTextHits(text, wanted) {
  const s = String(text || "").toLowerCase();
  const cjkOverlapped = /* @__PURE__ */ new Set();
  const cjkNonOverlapped = /* @__PURE__ */ new Set();
  const nonCjkHits = /* @__PURE__ */ new Set();
  const raw = rawTerms(s);
  for (const w of wanted || []) {
    if (!STOP_CJK.has(w) && !/^[\u4e00-\u9fff]{2}$/.test(w) && raw.has(w)) nonCjkHits.add(w);
  }
  let distinctCjk = 0;
  for (const run2 of s.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    const chars = [...run2];
    let lastEnd = -1;
    for (let i = 1; i < chars.length; i++) {
      const bg = chars[i - 1] + chars[i];
      if (!wanted.has(bg) || STOP_CJK.has(bg)) continue;
      if (i - 1 >= lastEnd) {
        distinctCjk++;
        lastEnd = i + 1;
        cjkNonOverlapped.add(bg);
      } else if (!cjkNonOverlapped.has(bg)) {
        cjkOverlapped.add(bg);
      }
    }
  }
  return {
    distinctHits: nonCjkHits.size + distinctCjk,
    overlappedOnly: new Set([...cjkOverlapped].filter((bg) => !cjkNonOverlapped.has(bg)))
  };
}
function computeIdfMap(entries = []) {
  const df = /* @__PURE__ */ new Map();
  let n = 0;
  for (const entry of entries || []) {
    if (!entry || entry.private) continue;
    n++;
    const seen = /* @__PURE__ */ new Set([...terms(entry.text), ...entryMetaTerms(entry)]);
    for (const w of seen) df.set(w, (df.get(w) || 0) + 1);
  }
  const idf = /* @__PURE__ */ new Map();
  for (const [w, count] of df) idf.set(w, Math.log((n + 1) / (count + 1)) + 1);
  return idf;
}
var isProposedMemory = (entry) => String(entry?.status || "").trim().toLowerCase() === "proposed";
function matchAliasTrigger(lowerQuery, item) {
  if (!item?.low) return false;
  if (item.isAscii) {
    const esc = item.low.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9])${esc}(?![a-z0-9])`, "i").test(lowerQuery);
  }
  return lowerQuery.includes(item.low);
}
function alternateNumber(word) {
  if (!/^[a-z]{4,}$/.test(word) || STOP_LATIN.has(word) || /(?:ss|us|is|ous)$/.test(word) || ["news", "series", "species", "windows"].includes(word)) return "";
  if (word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (/(?:ches|shes|xes|zes|sses)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s")) return word.slice(0, -1);
  if (/(?:ch|sh|x|z)$/.test(word)) return word + "es";
  if (/[^aeiou]y$/.test(word)) return word.slice(0, -1) + "ies";
  return word + "s";
}
function expandQueryWithAliases(queryText = "", aliasMap = null, { maxMatches = 4 } = {}) {
  const baseWanted = new Set([...terms(queryText)].filter((word) => !COMMON_LATIN.has(word)));
  const aliasWanted = /* @__PURE__ */ new Set();
  const aliasHits = /* @__PURE__ */ new Map();
  for (const word of baseWanted) {
    const alternate = alternateNumber(word);
    if (!alternate || baseWanted.has(alternate) || COMMON_LATIN.has(alternate)) continue;
    aliasWanted.add(alternate);
    aliasHits.set(alternate, `${word}\u2192${alternate}`);
  }
  const matchedAliases = [];
  const triggers = Array.isArray(aliasMap?.triggers) ? aliasMap.triggers : [];
  if (!triggers.length || !String(queryText || "").trim()) {
    return { baseWanted, aliasWanted, aliasHits, matchedAliases };
  }
  const lower = String(queryText || "").toLowerCase();
  for (const item of triggers) {
    if (matchedAliases.length >= maxMatches) break;
    if (!matchAliasTrigger(lower, item)) continue;
    matchedAliases.push(item);
    for (const exp of item.expansions || []) {
      const targetLabel = item.canonical && item.canonical.toLowerCase() !== item.low ? item.canonical : exp;
      const reason = `${item.trigger}\u2192${targetLabel}`;
      for (const w of terms(exp)) {
        if (baseWanted.has(w) || STOP_CJK.has(w) || COMMON_LATIN.has(w)) continue;
        aliasWanted.add(w);
        if (!aliasHits.has(w)) aliasHits.set(w, reason);
      }
    }
  }
  return { baseWanted, aliasWanted, aliasHits, matchedAliases };
}
function isMemoryVisible(entry, { includeProposed = false } = {}) {
  return Boolean(entry && !entry.private && !entry.glossaryTerm && (includeProposed || !entry.scopePending && !isProposedMemory(entry)));
}
function memoryProjectKey(entry) {
  const projectLink = stripLinkWrap(entry?.projectLink).split("#")[0].split("/").pop();
  return normalizeProjectKey(entry?.project || entry?.appliesTo || projectLink?.replace(/\.md$/i, ""));
}
function memoryInProject(entry, projectName = "") {
  const key = memoryProjectKey(entry);
  return !key || key === normalizeProjectKey(projectName);
}
function isMemoryCurrent(entry, { includeInactive = false, includeProposed = false, includeStale = false, nowMs = Date.now() } = {}) {
  if (!isMemoryVisible(entry, { includeProposed })) return false;
  const status = String(entry.status || "").trim().toLowerCase();
  if (entry.state === "\u5DF2\u62D2\u7EDD" || status === "rejected") return false;
  if (!includeInactive && (entry.state && entry.state !== "\u6709\u6548" || status === "deprecated" || status === "superseded" || entry.verdict === "refuted")) return false;
  const from = String(entry.validFrom || "").trim();
  if (!includeInactive) {
    const fromMs = parseLocalDateMs(from);
    if (Number.isFinite(fromMs) && nowMs < fromMs) return false;
  }
  return includeStale || !isMemoryStale(entry, nowMs);
}
function selectMemoryProfile(entries = [], {
  projectName = "",
  projectScopedDynamic = false,
  isCodeProject = null,
  excludeIds = null,
  nowMs = Date.now(),
  maxStatic = 6,
  maxDynamic = 4,
  maxChars = 900,
  dynamicWindowDays = 14,
  hitStats = null
} = {}) {
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const wantProj = normalizeProjectKey(projectName);
  const eligible = [];
  for (const entry of entries || []) {
    if (!isMemoryCurrent(entry, { nowMs }) || excluded.has(entry.id) || !memoryInProject(entry, projectName)) continue;
    eligible.push({ entry, projectMatch: Boolean(wantProj && memoryProjectKey(entry) === wantProj) });
  }
  if (!eligible.length) {
    return { staticEntries: [], dynamicEntries: [], allEntries: [], staticIds: [], dynamicIds: [] };
  }
  const hitCountOf = (id) => Number(hitStats?.[id]?.count || 0);
  const staticPool = eligible.filter(({ entry }) => deriveTrustLevel(entry) === "human-reviewed" && entry.alwaysInject === true).sort((a, b) => Number(b.projectMatch) - Number(a.projectMatch) || effectiveMemoryDate(b.entry).localeCompare(effectiveMemoryDate(a.entry)) || String(a.entry.id || "").localeCompare(String(b.entry.id || "")));
  const staticLimitChars = maxDynamic > 0 ? Math.floor(maxChars * 0.65) : maxChars;
  const staticEntries = [];
  const staticIds = /* @__PURE__ */ new Set();
  let usedChars = 0;
  for (const { entry } of staticPool) {
    if (staticEntries.length >= maxStatic) break;
    const cost = String(entry.text || "").length + 14;
    if (staticEntries.length && usedChars + cost > staticLimitChars) continue;
    if (!staticEntries.length && cost > maxChars) continue;
    staticEntries.push(entry);
    staticIds.add(entry.id);
    usedChars += cost;
  }
  const dynamicPool = eligible.filter(({ entry, projectMatch }) => {
    if (staticIds.has(entry.id) || projectScopedDynamic && wantProj && !projectMatch) return false;
    const d = effectiveMemoryDate(entry);
    if (!d) return false;
    const ageDays = (nowMs - parseLocalDateMs(d)) / 864e5;
    if (!Number.isFinite(ageDays) || ageDays < -1 || ageDays > dynamicWindowDays) return false;
    if (isCodeProject === true && isPersonalKind(entry) && !projectMatch && !isTechDomain(entry)) {
      return false;
    }
    return true;
  }).sort((a, b) => Number(b.projectMatch) - Number(a.projectMatch) || Number(Boolean(b.entry.verified)) - Number(Boolean(a.entry.verified)) || effectiveMemoryDate(b.entry).localeCompare(effectiveMemoryDate(a.entry)) || hitCountOf(b.entry.id) - hitCountOf(a.entry.id));
  const dynamicEntries = [];
  const dynamicIds = [];
  for (const { entry } of dynamicPool) {
    if (dynamicEntries.length >= maxDynamic) break;
    const cost = String(entry.text || "").length + 14;
    if (usedChars + cost > maxChars) continue;
    dynamicEntries.push(entry);
    dynamicIds.push(entry.id);
    usedChars += cost;
  }
  return {
    staticEntries,
    dynamicEntries,
    allEntries: [...staticEntries, ...dynamicEntries],
    staticIds: [...staticIds],
    dynamicIds
  };
}
function scoreMemoryEntry(entry, wanted, {
  idf = null,
  projectName = "",
  domainName = "",
  isCodeProject = null,
  nowMs = Date.now(),
  includeStale = false,
  includeInactive = false,
  includeProposed = false,
  allowSingleToken = false,
  universalPenalty = false,
  graphHit = null,
  aliasWanted = null,
  aliasHits = null,
  hitStat = null,
  hitStats = null
} = {}) {
  const zero = { score: 0, why: [], textHits: [], metaHits: [], projectMatch: false, trust: "unverified", stale: false, distinctHits: 0 };
  if (!entry || !wanted?.size && !aliasWanted?.size && !graphHit) return zero;
  const verdict = String(entry.verdict || "").trim().toLowerCase();
  const stale = isMemoryStale(entry, nowMs);
  if (!isMemoryCurrent(entry, { includeInactive, includeProposed, includeStale, nowMs })) return { ...zero, stale };
  const wantProj = normalizeProjectKey(projectName);
  const entryProj = memoryProjectKey(entry);
  const projectMatch = Boolean(wantProj && entryProj === wantProj);
  const scopeTerms = wantProj ? projectScopeTerms(projectName, projectMatch ? entry : null) : null;
  let effectiveWanted = wanted;
  let effectiveAliasWanted = aliasWanted;
  if (scopeTerms?.size && wanted?.size) {
    const nonScope = new Set([...wanted].filter((w) => !scopeTerms.has(w)));
    if (nonScope.size > 0) {
      effectiveWanted = nonScope;
      if (aliasWanted?.size) {
        effectiveAliasWanted = new Set([...aliasWanted].filter((w) => !scopeTerms.has(w)));
      }
    }
  }
  const textTerms = terms(entry.text);
  const textHits = effectiveWanted?.size ? [...textTerms].filter((w) => effectiveWanted.has(w) && !STOP_CJK.has(w)) : [];
  const metaTerms = entryMetaTerms(entry);
  const metaHits = effectiveWanted?.size ? [...metaTerms].filter((w) => effectiveWanted.has(w) && !textTerms.has(w) && !STOP_CJK.has(w)) : [];
  const triggerTerms = entryTriggerTerms(entry);
  const triggerMetaHits = metaHits.filter((w) => triggerTerms.has(w));
  const otherMetaHits = metaHits.filter((w) => !triggerTerms.has(w));
  const aliasTextHits = effectiveAliasWanted?.size ? [...textTerms].filter((w) => effectiveAliasWanted.has(w) && !effectiveWanted?.has(w) && !STOP_CJK.has(w)) : [];
  const aliasMetaHits = effectiveAliasWanted?.size ? [...metaTerms].filter((w) => effectiveAliasWanted.has(w) && !effectiveWanted?.has(w) && !textTerms.has(w) && !STOP_CJK.has(w)) : [];
  const { distinctHits, overlappedOnly } = effectiveWanted?.size ? analyzeTextHits(entry.text, effectiveWanted) : { distinctHits: 0, overlappedOnly: /* @__PURE__ */ new Set() };
  const wantDomain = memoryDomainKey(domainName);
  const sharedDomainMatch = Boolean(wantDomain && entry.verified && !entryProj && (textHits.length || triggerMetaHits.length || aliasTextHits.length) && memoryDomainKey(entry.domain) === wantDomain);
  const hasHybrid = textHits.some(isHybridTerm);
  const hasDistinctiveLatin = textHits.some(isDistinctiveLatinTerm);
  const hasAliasHit = aliasTextHits.length >= 1 || aliasMetaHits.length >= 1;
  const hasTriggerMetaQualified = triggerMetaHits.length >= MIN_MEMORY_OVERLAP || triggerMetaHits.some(isDistinctiveLatinTerm) || triggerMetaHits.some(isHybridTerm);
  const lexicalQualified = textHits.length >= MIN_MEMORY_OVERLAP || allowSingleToken && (textHits.length >= 1 || metaHits.length >= 1) || hasDistinctiveLatin || hasHybrid || hasAliasHit || hasTriggerMetaQualified || textHits.length >= 1 && metaHits.length >= 1;
  const hasGraph = Boolean(graphHit && Number(graphHit.bonus) > 0);
  const hasHop1Graph = hasGraph && (graphHit.hop === 1 || graphHit.explicitRef === true);
  const hasStrongGraph = hasHop1Graph || Boolean(hasGraph && graphHit.parentEdge === true);
  if (!lexicalQualified && !hasStrongGraph) return zero;
  if (isCodeProject === true && isPersonalKind(entry) && !projectMatch && !isTechDomain(entry) && !(wantProj && String(entry.text || "").toLowerCase().includes(wantProj))) {
    if (isLifeDomain(entry) || PERSONAL_LIFE_RE.test(entry.text) || !hasHop1Graph && distinctHits < 3) {
      return zero;
    }
  }
  const weightOf = (w) => {
    const base = idf?.get(w) ?? 1;
    const damp = overlappedOnly.has(w) ? 0.5 : 1;
    if (isHybridTerm(w)) return base * 1.4 * damp;
    if (isDistinctiveLatinTerm(w)) return base * 1.15 * damp;
    return base * damp;
  };
  let score = textHits.reduce((s, w) => s + weightOf(w), 0) + 0.85 * triggerMetaHits.reduce((s, w) => s + weightOf(w), 0) + 0.6 * otherMetaHits.reduce((s, w) => s + weightOf(w), 0) + 0.75 * aliasTextHits.reduce((s, w) => s + weightOf(w), 0) + 0.45 * aliasMetaHits.reduce((s, w) => s + weightOf(w), 0);
  const matchedTerms = /* @__PURE__ */ new Set([...textHits, ...metaHits]);
  if (effectiveWanted?.size >= 2 && matchedTerms.size >= 2) {
    const coverage = matchedTerms.size / Math.min(effectiveWanted.size, 6);
    score += 1.45 * coverage;
  }
  score /= 1 + Math.max(0, textTerms.size - 24) * 0.015;
  if (hasGraph) score += textHits.length ? graphHit.bonus * 0.6 : graphHit.bonus;
  const trust = entry.trust || deriveTrustLevel(entry);
  if (trust === "human-reviewed") score *= 1.35;
  else if (trust === "machine-confirmed") score *= 1.12;
  else if (trust === "ai-derived") score *= 0.72;
  if ((entry.kind === "pattern" || entry.type === "\u5F85\u9A8C\u8BC1\u89C4\u5F8B") && verdict !== "confirmed") score *= 0.85;
  if (!entry.verified && PROPOSAL_ONLY_RE.test(String(entry.text || ""))) score *= 0.42;
  if (stale) score *= 0.35;
  if (sharedDomainMatch) score *= 1.18;
  if (projectMatch) score *= 1.35;
  else if (universalPenalty && wantProj && !entry.project && !entry.appliesTo && !entry.projectLink && (entry.kind === "lesson" || entry.kind === "preference")) score *= 0.85;
  if (isCodeProject === true) {
    if (isLessonKind(entry)) {
      score *= entryProj && wantProj && !projectMatch ? 0.55 : 1.2;
    } else if (isPersonalKind(entry)) {
      score *= 0.65;
    }
  } else if (isCodeProject === false) {
    if (!isLessonKind(entry)) score *= 1.15;
  } else if (wantProj && isLessonKind(entry)) {
    score *= 1.15;
  }
  const effDate = effectiveMemoryDate(entry);
  if (effDate) {
    const ageDays = (nowMs - parseLocalDateMs(effDate)) / 864e5;
    if (Number.isFinite(ageDays)) {
      if (ageDays <= 90) score += 0.08;
      else if (ageDays > 180) score = Math.max(0.01, score - 0.05);
    }
  }
  const resolvedHitStat = hitStat || (hitStats && entry?.id ? hitStats[entry.id] : null);
  const hitCount = Number(resolvedHitStat?.count || 0);
  if (entry.verified === true && hitCount >= 3) {
    score += Math.min(0.35, Math.log1p(hitCount) * 0.12);
  }
  const aliasWhy = [];
  for (const w of [...aliasTextHits, ...aliasMetaHits]) {
    const reason = aliasHits?.get(w);
    const label = reason ? `\u522B\u540D:${reason}` : `\u522B\u540D:${w}`;
    if (!aliasWhy.includes(label)) aliasWhy.push(label);
    if (aliasWhy.length >= 2) break;
  }
  const why = [.../* @__PURE__ */ new Set([...textHits, ...metaHits, ...aliasWhy])];
  if (sharedDomainMatch) why.unshift(`\u540C\u9886\u57DF:${memoryDomainName(entry.domain)}`);
  if (entry.verified === true && hitCount >= 3) why.push(`\u9AD8\u9891:${hitCount}`);
  if (projectMatch && (entry.project || entry.appliesTo)) why.push(`\u9879\u76EE:${entry.project || entry.appliesTo}`);
  if (hasGraph && graphHit.via) why.push(`\u56FE\u8C31:${graphHit.via}`);
  return { score, why, textHits, metaHits, projectMatch, trust, stale, distinctHits };
}
function memorySimilarity(aText, bText) {
  const a = terms(aText);
  const b = terms(bText);
  if (!a.size || !b.size) return { jaccard: 0, containment: 0, shared: 0 };
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const union = a.size + b.size - shared;
  const minSize = Math.min(a.size, b.size);
  return {
    jaccard: union ? shared / union : 0,
    containment: minSize ? shared / minSize : 0,
    shared
  };
}

// src/memory-store.js
var MEMORY_DIR_DEFAULT = DEFAULT_PATHS.memoryDir;
var SHARED_MEMORY_DIR_DEFAULT = DEFAULT_PATHS.sharedDir;
var MEMORY_RULES_TEMPLATE = [
  "# Dreaming \u8BB0\u5FC6\u63D0\u53D6\u89C4\u5219",
  "",
  "<!-- \u4FEE\u6539\u6B64\u6587\u4EF6\u540E\u7ACB\u5373\u5728\u4E0B\u6B21 Dreaming \u63D0\u70BC\u65F6\u751F\u6548\uFF0C\u4E0D\u4F1A\u88AB\u5F53\u6210\u8BB0\u5FC6\u6761\u76EE\u3002 -->",
  "",
  "## \u91CD\u70B9\u63D0\u70BC",
  "- \u8DE8\u4F1A\u8BDD\u4ECD\u6210\u7ACB\u7684\u5DE5\u7A0B\u539F\u5219\u3001\u67B6\u6784\u7EA6\u5B9A\u4E0E\u4E2A\u4EBA\u504F\u597D",
  "",
  "## \u59CB\u7EC8\u8DF3\u8FC7",
  "- \u4E00\u6B21\u6027\u8C03\u8BD5\u65E5\u5FD7\u3001\u4E34\u65F6\u72B6\u6001\u4E0E\u5C1A\u672A\u5B9E\u6D4B\u7684\u731C\u60F3",
  "",
  "## \u6309\u9879\u76EE\u89C4\u5219",
  "- \u4F8B\uFF1A`agent-deck` \u91CD\u70B9\u4FDD\u7559\u8DE8\u5E73\u53F0\u517C\u5BB9\u4E0E\u5951\u7EA6\u8FB9\u754C",
  ""
].join("\n");
function isReservedMemoryFile(nameOrPath = "") {
  const base = String(nameOrPath || "").trim().replace(/\\/g, "/").split("/").pop().toLowerCase();
  return base === MEMORY_INDEX_FILE || base === MEMORY_LOG_FILE || base === MEMORY_RULES_FILE || base === MEMORY_PROFILE_FILE || base === MEMORY_PUBLISHED_FILE || base === MEMORY_BTW_FEED_FILE;
}
function isMemoryEntryFile(name2) {
  return /\.md$/i.test(name2) && !isReservedMemoryFile(name2);
}
var MEMORY_STATES = ["\u6709\u6548", "\u5DF2\u62D2\u7EDD", "\u5DF2\u88AB\u66FF\u4EE3"];
var MEMORY_KINDS = { fact: "\u4E8B\u5B9E", preference: "\u504F\u597D", pattern: "\u5F85\u9A8C\u8BC1\u89C4\u5F8B", lesson: "\u9879\u76EE\u7ECF\u9A8C" };
var KIND_BY_LABEL = Object.fromEntries(Object.entries(MEMORY_KINDS).map(([k, v]) => [v, k]));
var STATE_TO_STATUS = { \u6709\u6548: "active", \u5DF2\u88AB\u66FF\u4EE3: "deprecated", \u5DF2\u62D2\u7EDD: "rejected" };
var STATUS_TO_STATE = { active: "\u6709\u6548", proposed: "\u6709\u6548", stable: "\u6709\u6548", confirmed: "\u6709\u6548", deprecated: "\u5DF2\u88AB\u66FF\u4EE3", superseded: "\u5DF2\u88AB\u66FF\u4EE3", rejected: "\u5DF2\u62D2\u7EDD" };
var VALID_PROVENANCE = /* @__PURE__ */ new Set(["user-log", "ai-log", "mixed", "import", "manual", "consolidated"]);
var VALID_VERDICTS = /* @__PURE__ */ new Set(["pending", "confirmed", "refuted"]);
function deriveProvenance(sources = [], explicit = "") {
  const clean = String(explicit || "").trim().toLowerCase();
  if (VALID_PROVENANCE.has(clean)) return clean;
  const list = Array.isArray(sources) ? sources : [];
  if (!list.length) return "manual";
  let hasUser = false, hasAi = false, hasImport = false, hasLink = false;
  for (const raw of list) {
    const s = String(raw || "");
    if (s.includes("\u7528\u6237\u65E5\u5FD7")) hasUser = true;
    if (s.includes("AI \u8BB0\u5F55")) hasAi = true;
    if (s.includes("Claude \u8BB0\u5FC6\u5BFC\u51FA") || s.includes("\u5BFC\u5165")) hasImport = true;
    if (/^\[\[/.test(s)) hasLink = true;
  }
  if (hasUser && hasAi) return "mixed";
  if (hasUser) return "user-log";
  if (hasAi) return "ai-log";
  if (hasImport) return "import";
  if (hasLink) return "user-log";
  return "manual";
}
function appendMemoryLogContent(current = "", { date = "", action = "Update", summary = "", items = [] } = {}) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? String(date) : (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const heading = `## ${day}`;
  const cleanSummary = oneLine(summary);
  if (!cleanSummary) return String(current || "");
  const bullets = (Array.isArray(items) ? items : []).map(oneLine).filter(Boolean).slice(0, 8).map((x) => `  - ${x}`);
  const block = [`- **${oneLine(action) || "Update"}**\uFF1A${cleanSummary}`, ...bullets].join("\n");
  const base = String(current || "").trim() ? String(current).replace(/\r\n/g, "\n").trimEnd() : "# \u8BB0\u5FC6\u53D8\u66F4\u65E5\u5FD7\n\n\u6309\u65E5\u671F\u8BB0\u5F55 Dreaming \u63D0\u70BC\u3001\u7761\u7720\u5408\u5E76\u3001OKF \u5143\u4FE1\u606F\u8865\u9F50\u4E0E\u4EBA\u5DE5\u5BA1\u9605\u53D8\u66F4\u3002";
  const idx = base.indexOf(heading);
  if (idx >= 0) {
    const afterHead = idx + heading.length;
    return `${base.slice(0, afterHead)}
${block}${base.slice(afterHead)}
`;
  }
  const firstSection = base.indexOf("\n## ");
  if (firstSection >= 0) {
    return `${base.slice(0, firstSection)}

${heading}
${block}
${base.slice(firstSection + 1)}
`;
  }
  return `${base}

${heading}
${block}
`;
}
var hash = (text) => createHash2("sha256").update(text).digest("hex").slice(0, 24);
var memoryIdOf = (text) => "m-" + hash(String(text || "").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ""));
function oneLine(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}
function yamlScalar(value) {
  const v = oneLine(value);
  if (!v) return "";
  if (/[:#\r\n]/.test(v) || /^[\s[\]{}*&!|>'"%@`]/.test(v)) return yamlStr(v);
  return v;
}
function serializeMemoryFile({
  id,
  kind,
  text,
  state = "\u6709\u6548",
  status = "",
  statusAt = "",
  date = "",
  eventDate = "",
  description = "",
  sources = [],
  sourceNotes = null,
  concepts = [],
  extends: extendsLinks = [],
  projectLink = "",
  conflictsWith = [],
  supersedes = [],
  supersededBy = "",
  revisionTargets = [],
  revisionAppliedAt = "",
  glossaryTerm = "",
  glossaryPath = "",
  glossaryBefore = "",
  evidence: _evidence = [],
  project = "",
  appliesTo = "",
  domain = "",
  tags = [],
  provenance = "",
  generatedBy = "",
  verified = false,
  verifiedBy = "",
  verifiedAt = "",
  verifiedRecords = [],
  alwaysInject = false,
  scopePending = false,
  verdict = "",
  validFrom = "",
  validUntil = "",
  staleAfter = "",
  private: isPrivate = false,
  scope = "",
  audience = []
}) {
  const rawRecords = Array.isArray(verifiedRecords) && verifiedRecords.length ? verifiedRecords : Array.isArray(verified) ? verified : [];
  const cleanVerifiedRecords = rawRecords.map((rec) => typeof rec === "string" ? { by: oneLine(rec), at: "" } : { by: oneLine(rec?.by), at: oneLine(rec?.at) }).filter((rec) => rec.by);
  const isHumanVerified = cleanVerifiedRecords.length ? cleanVerifiedRecords.some((rec) => rec.by.toLowerCase().startsWith("human:")) : verified === true && !/^(?:machine|ai|tool):/i.test(oneLine(verifiedBy));
  const hasAnyVerified = cleanVerifiedRecords.length > 0 || verified === true;
  const rawStatus = oneLine(status).toLowerCase();
  const cleanState = MEMORY_STATES.includes(state) ? state : STATUS_TO_STATE[rawStatus] || "\u6709\u6548";
  const cleanStatus = cleanState === "\u6709\u6548" && !isHumanVerified && rawStatus === "proposed" ? "proposed" : STATE_TO_STATUS[cleanState] || "active";
  const cleanProv = deriveProvenance(sources, provenance);
  const cleanVerdict = VALID_VERDICTS.has(oneLine(verdict).toLowerCase()) ? oneLine(verdict).toLowerCase() : kind === "pattern" ? hasAnyVerified ? "confirmed" : "pending" : "";
  const cleanConcepts = (Array.isArray(concepts) ? concepts : []).map(oneLine).filter(Boolean);
  const cleanExtends = (Array.isArray(extendsLinks) ? extendsLinks : []).map(oneLine).filter(Boolean);
  const cleanConflicts = (Array.isArray(conflictsWith) ? conflictsWith : []).map(oneLine).filter(Boolean);
  const cleanEventDate = /^\d{4}-\d{2}-\d{2}/.exec(oneLine(eventDate))?.[0] || "";
  const resolvedSourceNotes = Array.isArray(sourceNotes) ? sourceNotes.map(oneLine).filter(Boolean) : extractSourceNotes(sources);
  const lines = [
    "---",
    `id: ${oneLine(id) || memoryIdOf(text)}`,
    `title: ${yamlStr(oneLine(text))}`,
    `kind: ${oneLine(kind)}`,
    `type: ${MEMORY_KINDS[kind] || oneLine(kind)}`,
    `state: ${cleanState}`,
    `status: ${cleanStatus}`,
    ...oneLine(statusAt) ? [`status_at: ${oneLine(statusAt)}`] : [],
    `date: ${oneLine(date)}`,
    ...cleanEventDate ? [`event_date: ${cleanEventDate}`] : []
  ];
  if (glossaryTerm) lines.push(
    `glossary_term: ${yamlStr(glossaryTerm)}`,
    `glossary_path: ${yamlStr(glossaryPath)}`,
    `glossary_before: ${yamlStr(glossaryBefore)}`
  );
  if (revisionAppliedAt) lines.push(`revision_applied_at: ${yamlStr(revisionAppliedAt)}`);
  if (revisionTargets.length) lines.push("revision_targets:", ...revisionTargets.map((target) => `  - ${yamlStr(target)}`));
  if (oneLine(description)) lines.push(`description: ${yamlStr(oneLine(description).slice(0, 160))}`);
  if (oneLine(project)) lines.push(`project: ${yamlScalar(project)}`);
  if (oneLine(projectLink)) lines.push(`project_link: ${yamlStr(oneLine(projectLink))}`);
  if (oneLine(appliesTo) && oneLine(appliesTo) !== oneLine(project)) lines.push(`applies_to: ${yamlScalar(appliesTo)}`);
  if (oneLine(domain)) lines.push(`domain: ${yamlScalar(domain)}`);
  if (scopePending === true) lines.push("scope_pending: true");
  if (cleanConcepts.length) lines.push("concepts:", ...cleanConcepts.map((c) => `  - ${yamlStr(c)}`));
  const cleanTags = (Array.isArray(tags) ? tags : []).map(oneLine).filter(Boolean);
  if (cleanTags.length) lines.push("tags:", ...cleanTags.map((tg) => `  - ${yamlStr(tg)}`));
  if (cleanProv) lines.push(`provenance: ${cleanProv}`);
  if (oneLine(generatedBy)) lines.push(`generated_by: ${yamlScalar(generatedBy)}`);
  if (cleanVerifiedRecords.length) {
    lines.push("verified:");
    for (const rec of cleanVerifiedRecords) {
      lines.push(`  - by: ${yamlScalar(rec.by)}`);
      if (rec.at) lines.push(`    at: ${yamlScalar(rec.at)}`);
    }
  } else if (verified === true) {
    lines.push("verified: true");
    if (oneLine(verifiedBy)) lines.push(`verified_by: ${yamlScalar(verifiedBy)}`);
    if (oneLine(verifiedAt)) lines.push(`verified_at: ${yamlScalar(verifiedAt)}`);
  }
  if (alwaysInject === true) lines.push("always_inject: true");
  if (cleanVerdict) lines.push(`verdict: ${cleanVerdict}`);
  if (oneLine(validFrom)) lines.push(`valid_from: ${oneLine(validFrom)}`);
  if (oneLine(validUntil)) lines.push(`valid_until: ${oneLine(validUntil)}`);
  if (oneLine(staleAfter)) lines.push(`stale_after: ${oneLine(staleAfter)}`);
  if (isPrivate === true) lines.push("private: true");
  if (oneLine(scope).toLowerCase() === "shared") lines.push("scope: shared");
  const cleanAudience = (Array.isArray(audience) ? audience : []).map(oneLine).filter(Boolean);
  if (cleanAudience.length) lines.push("audience:", ...cleanAudience.map((a) => `  - ${yamlStr(a)}`));
  if (supersedes.length) lines.push("supersedes:", ...supersedes.map((s) => `  - ${yamlStr(s)}`));
  if (oneLine(supersededBy)) lines.push(`superseded_by: ${yamlStr(supersededBy)}`);
  if (cleanExtends.length) lines.push("extends:", ...cleanExtends.map((x) => `  - ${yamlStr(x)}`));
  if (cleanConflicts.length) lines.push("conflicts_with:", ...cleanConflicts.map((c) => `  - ${yamlStr(c)}`));
  if (resolvedSourceNotes.length) lines.push("source_notes:", ...resolvedSourceNotes.map((s) => `  - ${yamlStr(s)}`));
  if (sources.length) lines.push("sources:", ...sources.map((s) => `  - ${yamlStr(s)}`));
  lines.push("---", "", oneLine(text), "");
  return lines.join("\n");
}
function parseInlineObject(raw) {
  const s = oneLine(raw);
  if (!s.startsWith("{") || !s.endsWith("}")) return null;
  const out = {};
  for (const part of s.slice(1, -1).split(",")) {
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.+)$/.exec(part.trim());
    if (m) out[m[1]] = unYamlStr(m[2]);
  }
  return out;
}
function parseInlineArrayObjects(raw) {
  const s = oneLine(raw);
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  for (const part of inner.match(/\{[^}]*\}|[^,]+/g) || []) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const obj = parseInlineObject(trimmed);
    if (obj?.by) items.push({ by: oneLine(obj.by), at: oneLine(obj.at) });
    else if (!trimmed.startsWith("{")) items.push({ by: unYamlStr(trimmed), at: "" });
  }
  return items;
}
function parseVerifiedRecords(meta, verifiedRawList = []) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (by, at = "") => {
    const cleanBy = oneLine(by);
    const cleanAt = oneLine(at);
    if (!cleanBy || cleanBy === "true" || cleanBy === "false") return;
    const k = `${cleanBy.toLowerCase()}|${cleanAt}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ by: cleanBy, at: cleanAt });
  };
  if (typeof meta.verified === "string") {
    const arr = parseInlineArrayObjects(meta.verified);
    if (arr) for (const r of arr) push(r.by, r.at);
    const obj = parseInlineObject(meta.verified);
    if (obj?.by) push(obj.by, obj.at);
    if (/^(?:human|machine|ai|tool):/i.test(meta.verified.trim())) push(meta.verified, meta.verified_at);
  }
  for (const row of verifiedRawList) {
    const raw = oneLine(row?.raw);
    const obj = parseInlineObject(raw);
    if (obj?.by) {
      push(obj.by, obj.at || row?.sub?.at);
      continue;
    }
    const byMatch = /^by:\s*(.+)$/.exec(raw);
    if (byMatch) {
      push(unYamlStr(byMatch[1]), row?.sub?.at || "");
      continue;
    }
    if (row?.sub?.by) {
      push(row.sub.by, row.sub.at || "");
      continue;
    }
    if (raw && !raw.includes(": ")) push(unYamlStr(raw), row?.sub?.at || "");
    else if (/^(?:human|machine|ai|tool):/i.test(raw)) push(raw, row?.sub?.at || "");
  }
  if (!out.length && (meta.verified_by || meta.verified_by_child)) {
    push(meta.verified_by || meta.verified_by_child, meta.verified_at || meta.verified_at_child);
  }
  return out;
}
function parseFootnotes(bodyLines = []) {
  const out = [];
  let inFence = false;
  for (const line of bodyLines || []) {
    const trimmed = String(line || "").trim();
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
      inFence = !inFence;
      continue;
    }
    if (inFence) continue;
    const m = /^\[\^([A-Za-z0-9_-]+)\]:\s*(.+)$/.exec(trimmed);
    if (!m) continue;
    const raw = m[2].trim();
    const linkMatch = /^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/.exec(raw);
    const ref = linkMatch ? linkMatch[1].trim() : "";
    const hashIdx = ref.indexOf("#");
    const target = (hashIdx >= 0 ? ref.slice(0, hashIdx) : ref).trim();
    const blockId = /#\^([A-Za-z0-9-]+)$/.exec(ref)?.[1] || "";
    let rest = linkMatch ? raw.slice(linkMatch[0].length).trim() : raw;
    let quote = "";
    const legacyQuote = /(?:^|[；;])原文：([\s\S]+)$/.exec(rest);
    if (legacyQuote) {
      quote = legacyQuote[1].trim();
    } else {
      rest = rest.replace(/^（[^）]*）\s*/, "").replace(/^[\s—–\-:：,，;；]+/, "").trim();
      const qm = /^["'“「『]([\s\S]*?)["'”」』]$/.exec(rest);
      quote = qm ? qm[1].trim() : rest;
    }
    out.push({ id: m[1], raw, ref, target, blockId, quote });
  }
  return out;
}
function normalizeQuoteText(text, { compact = false } = {}) {
  const s = String(text || "").normalize("NFKC").replace(/<!--[\s\S]*?-->/g, " ").replace(/%%[\s\S]*?%%/g, " ").replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, " ").replace(/\s+\^[A-Za-z0-9-]+(?=\r?\n|$)/g, "").replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2").replace(/\[\[([^\]]+)\]\]/g, "$1").replace(/\[([^\]]+)\]\([^)]*\)/g, "$1").replace(/[`*~]|_+/g, (m, offset, str) => m === "_" && offset > 0 && /[a-z0-9]/i.test(str[offset - 1]) && /[a-z0-9]/i.test(str[offset + 1] || "") ? "_" : "").replace(/[“”「」『』]/g, '"').replace(/[‘’]/g, "'").replace(/[，,]/g, ",").replace(/[。．.]/g, ".").replace(/[：:]/g, ":").replace(/[；;]/g, ";").replace(/[！!]/g, "!").replace(/[？?]/g, "?").replace(/[（(]/g, "(").replace(/[）)]/g, ")").replace(/^[….\s"'`]+|[….\s"'`]+$/g, "").toLowerCase();
  if (compact) return s.replace(/[\s\p{P}\p{S}]+/gu, "");
  return s.replace(/\s+/g, " ").trim();
}
function matchVerbatimQuote(quote, sourceText) {
  const compactQuote = normalizeQuoteText(quote, { compact: true });
  if (compactQuote.length < 2) return false;
  const normQuote = normalizeQuoteText(quote);
  const normSource = normalizeQuoteText(sourceText);
  if (!normQuote || !normSource) return false;
  if (normSource.includes(normQuote)) return true;
  if (compactQuote.length < 4) return false;
  return normalizeQuoteText(sourceText, { compact: true }).includes(compactQuote);
}
function parseTagsValue(raw) {
  if (Array.isArray(raw)) return raw.map(oneLine).filter(Boolean);
  const s = oneLine(raw);
  if (!s) return [];
  return s.replace(/^\[|\]$/g, "").split(/[,，]/).map((x) => unYamlStr(x).trim()).filter(Boolean);
}
function memoryRevision(entry, { evidence = false } = {}) {
  return `${entry.id}:${createHash2("sha256").update(JSON.stringify([
    entry.text,
    entry.kind,
    entry.project,
    entry.projectLink,
    entry.appliesTo,
    entry.state,
    entry.status,
    Boolean(entry.verified),
    ...evidence ? [entry.sources || [], entry.domain || "", Boolean(entry.scopePending)] : [],
    entry.validFrom,
    entry.validUntil,
    entry.staleAfter,
    entry.verdict,
    entry.revisionTargets || [],
    entry.glossaryTerm || "",
    entry.glossaryPath || "",
    entry.glossaryBefore || ""
  ])).digest("hex").slice(0, 24)}`;
}
function projectMemoryRevisions(entries) {
  const retired = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    if (!entry.revisionAppliedAt || entry.private || !entry.revisionTargets?.length) continue;
    for (const target of entry.revisionTargets) retired.set(target, entry);
  }
  if (!retired.size) return entries;
  return entries.map((entry) => {
    const successor = retired.get(memoryRevision(entry));
    if (!successor || successor.id === entry.id || entry.private || memoryProjectKey(entry) !== memoryProjectKey(successor)) return entry;
    return {
      ...entry,
      state: "\u5DF2\u88AB\u66FF\u4EE3",
      status: "deprecated",
      statusAt: successor.revisionAppliedAt.slice(0, 10),
      supersededBy: successor.path ? `[[${successor.path.replace(/\.md$/i, "")}]]` : successor.id
    };
  });
}
function parseMemoryFile(content) {
  const { fmLines, bodyLines } = sliceFrontmatter(content);
  if (!fmLines) return null;
  const meta = {};
  const verifiedRawList = [];
  let list = "";
  for (const line of fmLines) {
    const m = /^([A-Za-z_][\w-]*):(?:\s*(.*))?$/.exec(line);
    if (m) {
      const key = m[1];
      list = m[2] ? "" : key;
      meta[key] = m[2] ? unYamlStr(m[2]) : [];
      continue;
    }
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item && Array.isArray(meta[list])) {
      const val = unYamlStr(item[1]);
      meta[list].push(val);
      if (list === "verified") verifiedRawList.push({ raw: val, sub: {} });
      continue;
    }
    const sub = /^\s+([A-Za-z_][\w-]*):\s*(.+)$/.exec(line);
    if (sub && Array.isArray(meta[list])) {
      if (list === "verified" && verifiedRawList.length) {
        verifiedRawList[verifiedRawList.length - 1].sub[sub[1]] = unYamlStr(sub[2]);
      } else if (!meta[list].length) {
        meta[`${list}_${sub[1]}`] = unYamlStr(sub[2]);
      }
    }
  }
  const str = (v) => typeof v === "string" ? v.trim() : "";
  const body = bodyLines;
  const bodyText = body.find((l) => l.trim() && l.trim() !== "## \u8BC1\u636E" && !/^\[\^[^\]]+\]:/.test(l.trim()))?.trim() || "";
  const title = str(meta.title);
  const typeRaw = str(meta.type);
  const kindRaw = str(meta.kind);
  const stateRaw = str(meta.state);
  const statusRaw = str(meta.status).toLowerCase();
  const idRaw = str(meta.id);
  const text = bodyText || title;
  const kind = MEMORY_KINDS[kindRaw] ? kindRaw : KIND_BY_LABEL[typeRaw] || (text && (stateRaw || statusRaw || idRaw) ? inferMemoryKind(text) : "");
  if (!kind || !text) return null;
  const genObj = parseInlineObject(meta.generated);
  const verifiedRecords = parseVerifiedRecords(meta, verifiedRawList);
  const humanRecord = verifiedRecords.find((r) => r.by.toLowerCase().startsWith("human:")) || null;
  const firstRecord = verifiedRecords[0] || null;
  const verObj = parseInlineObject(meta.verified);
  const verFirst = Array.isArray(meta.verified) ? String(meta.verified[0] || "") : "";
  const verifiedBy = humanRecord?.by || firstRecord?.by || str(meta.verified_by) || str(verObj?.by) || str(meta.verified_by_child) || (/^by:\s*(.+)$/.exec(verFirst)?.[1] ? unYamlStr(/^by:\s*(.+)$/.exec(verFirst)[1]) : "");
  const verifiedAt = humanRecord?.at || firstRecord?.at || str(meta.verified_at) || str(verObj?.at) || str(meta.verified_at_child);
  const verified = Boolean(humanRecord) || str(meta.verified).toLowerCase() === "true" && verifiedRecords.length === 0;
  const state = MEMORY_STATES.includes(stateRaw) ? stateRaw : STATUS_TO_STATE[statusRaw] || "\u6709\u6548";
  const status = statusRaw || STATE_TO_STATUS[state] || "active";
  const sources = Array.isArray(meta.sources) ? meta.sources.filter(Boolean) : [];
  const provenance = deriveProvenance(sources, str(meta.provenance));
  const verdictRaw = str(meta.verdict).toLowerCase();
  const verdict = VALID_VERDICTS.has(verdictRaw) ? verdictRaw : kind === "pattern" ? verified || verifiedRecords.length > 0 ? "confirmed" : "pending" : "";
  const footnotes = parseFootnotes(body);
  const entry = {
    id: idRaw || memoryIdOf(text),
    kind,
    title,
    type: typeRaw || MEMORY_KINDS[kind] || "",
    text,
    description: str(meta.description) || str(meta.def),
    state,
    status,
    statusAt: str(meta.status_at),
    revisionTargets: Array.isArray(meta.revision_targets) ? meta.revision_targets.filter(Boolean) : [],
    revisionAppliedAt: str(meta.revision_applied_at),
    glossaryTerm: str(meta.glossary_term),
    glossaryPath: str(meta.glossary_path),
    glossaryBefore: str(meta.glossary_before),
    verified,
    verifiedBy,
    verifiedAt,
    verifiedRecords,
    alwaysInject: str(meta.always_inject).toLowerCase() === "true",
    provenance,
    generatedBy: str(meta.generated_by) || str(genObj?.by) || str(meta.generated_by_child),
    verdict,
    validFrom: str(meta.valid_from),
    validUntil: str(meta.valid_until),
    staleAfter: str(meta.stale_after),
    private: str(meta.private).toLowerCase() === "true",
    scope: str(meta.scope).toLowerCase() === "shared" ? "shared" : "private",
    audience: Array.isArray(meta.audience) ? meta.audience.filter(Boolean) : parseTagsValue(meta.audience),
    project: str(meta.project),
    projectLink: str(meta.project_link),
    concepts: Array.isArray(meta.concepts) ? meta.concepts.filter(Boolean) : parseTagsValue(meta.concepts),
    sourceNotes: Array.isArray(meta.source_notes) ? meta.source_notes.filter(Boolean) : [],
    conflictsWith: Array.isArray(meta.conflicts_with) ? meta.conflicts_with.filter(Boolean) : [],
    appliesTo: str(meta.applies_to),
    domain: str(meta.domain) || str(meta.category),
    scopePending: str(meta.scope_pending).toLowerCase() === "true",
    tags: parseTagsValue(meta.tags),
    date: str(meta.date),
    eventDate: /^\d{4}-\d{2}-\d{2}/.exec(str(meta.event_date))?.[0] || "",
    sources,
    supersedes: Array.isArray(meta.supersedes) ? meta.supersedes.filter(Boolean) : [],
    supersededBy: str(meta.superseded_by),
    extends: Array.isArray(meta.extends) ? meta.extends.filter(Boolean) : [],
    footnotes,
    evidence: []
  };
  const ev = body.findIndex((l) => l.trim() === "## \u8BC1\u636E");
  if (ev >= 0) for (const line of body.slice(ev + 1)) {
    const m = /^-\s+(.*)$/.exec(line);
    if (m) entry.evidence.push(m[1].trim());
  }
  entry.trust = deriveTrustLevel(entry);
  return entry;
}
function parseSourceLine(raw) {
  const s = String(raw || "");
  const m = /^\[\[([^\]|#]+)(?:#\^([^\]|]+))?\]\]（([^，]+)，第 (\d+)—(\d+) 行）；原文：([\s\S]*)$/.exec(s);
  if (!m) return { raw: s, target: (/^\[\[([^\]|#]+)/.exec(s) || [])[1] || "", quoted: false };
  return { raw: s, target: m[1], blockId: m[2] || "", kind: m[3], from: Number(m[4]), to: Number(m[5]), quote: m[6], quoted: true };
}
function inferMemoryKind(text = "", hint = "") {
  const h = String(hint || "").trim().toLowerCase();
  if (MEMORY_KINDS[h]) return h;
  if (KIND_BY_LABEL[hint]) return KIND_BY_LABEL[hint];
  const s = String(text || "");
  if (/（待验证|待验证推断|待验证）|\b(?:hypothesis|unverified)\b/i.test(s) || /^(?:用户)?推断[，：:\s]/.test(s)) return "pattern";
  if (/偏好|喜欢|不喜欢|反感|倾向|习惯|要求|严禁|不买|宁可|优先|\b(?:prefer|prefers|wants|always|never)\b/i.test(s)) return "preference";
  if (/经验|教训|踩坑|必须|应当|切忌|避免|方案|架构|系统中|在\s*[A-Za-z\u4e00-\u9fff]+\s*中[，,]/i.test(s)) return "lesson";
  return "fact";
}
function classifyAnchorStatus(entry = {}, { existsInVault = null } = {}) {
  const sources = Array.isArray(entry?.sources) ? entry.sources.map((s) => String(s || "").trim()).filter(Boolean) : [];
  if (!sources.length) {
    return { hasSources: false, anchored: false, unanchoredVault: false, externalImportOnly: false };
  }
  let anchoredCount = 0;
  let unanchoredVaultCount = 0;
  let externalCount = 0;
  for (const s of sources) {
    if (/^\[\[[^\]|#]+#\^[A-Za-z0-9-]+\]\]/.test(s)) {
      anchoredCount++;
      continue;
    }
    const m = /^\[\[([^\]|#]+)\]\]/.exec(s);
    if (m) {
      const target = m[1].trim();
      let anchorable = false;
      if (entry?.provenance === "import") {
        anchorable = typeof existsInVault === "function" && Boolean(existsInVault(target));
      } else if (typeof existsInVault === "function") {
        anchorable = Boolean(existsInVault(target)) || s.includes("\u7528\u6237\u65E5\u5FD7") || s.includes("AI \u8BB0\u5F55");
      } else {
        anchorable = true;
      }
      if (anchorable) unanchoredVaultCount++;
      else externalCount++;
    } else {
      externalCount++;
    }
  }
  return {
    hasSources: true,
    anchored: unanchoredVaultCount === 0 && anchoredCount > 0,
    unanchoredVault: unanchoredVaultCount > 0,
    externalImportOnly: unanchoredVaultCount === 0 && anchoredCount === 0 && externalCount > 0
  };
}

// src/context-core/project-glossary.js
import fs3 from "node:fs";
import path4 from "node:path";

// src/context-core/note-hygiene.js
function normalizeRelPath(p) {
  return String(p || "").trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}
var TASK_KW_STRIP_RE = new RegExp(`^(?:${TASK_KWS})(?=\\s|$)\\s*`, "i");
var BLOCK_ID_SUFFIX_RE = BLOCK_ID_RE;
var PROVENANCE_RE = RECORD_PROVENANCE_RE;
var PIN_MARKER_RE = PIN_MARKER_STRIP_RE;
var INTERNAL_BLOCK_ID_RE = /^(?:ad-[a-z0-9-]+|(?:agy|claude|codex|dsh|wb|oc|qoder|cursor|trae|grokbot|ta|t3code|cindy|orca|muse|kimi|doubao|gemini|chatcut|hermes|minimax|qwenwork)-(?:[a-z][a-z0-9]{0,15}-){0,2}[a-z0-9]{10}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;
var AI_AUTO_TASK_RE = new RegExp(
  `^\\s*(?:[-*+]|\\d+[.)])\\s+(?:\\[[^\\]]\\]\\s+)?(?:(?:${TASK_KWS})\\s+)?(?:\\*{0,2}\\d{1,2}[:\uFF1A]\\d{2}(?:\\s*[-\u2013~\uFF5E\u5230\u81F3]\\s*\\d{1,2}[:\uFF1A]\\d{2})?\\*{0,2}\\s+)?\u{1F916}(?=\\s|$)`,
  "i"
);
var AI_RECORD_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:(?:💬|📋|⏱)\s|(?:第\s*\d+\s*轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:]|⏳\s*(?:第\s*\d+\s*轮|Round\s+\d+))/i;
var AI_LINK_RE = /^\s*(?:[-*+]|\d+[.)])\s+🔗\s+(?:(?:子代理|side chat)\b|\[(?:Antigravity|Claude(?:\s+Code)?|Codex|DSH|DeepSeek(?:\s+Harness)?|WorkBuddy|OpenCode|Qoder|Cursor|Trae|Hermes(?:\s+Agent)?|MiniMax(?:\s+Code)?|Gemini(?:\s+CLI)?|Kimi(?:\s+Code)?|Grok(?:\s*Bot)?|TeleAgent|T3(?:\s*Code)?|Cindy|Orca|Muse|ChatCut|Doubao|豆包工作|千问办公)[^\]]*\]\()/i;
var AI_QUESTION_RE = /^\s*(?:[-*+]|\d+[.)])\s+❓(?=\s|$)/;
var AI_QUESTION_SIGNAL_RE = /(?:(?:第\s*\d+\s*轮|Round\s+\d+)[：:]|\^ad-q-[a-z0-9-]+|<!--\s*ad-turn:)/i;
var USER_ANSWER_RE = /^\s*(?:[-*+]|\d+[.)])\s+✍️/;
var PROVENANCE_LINE_RE = /<!--\s*ad-(?:turn|summary(?:-pending)?|clock|cont|btw):[^>]+-->/i;
var LAYOUT_MARKER_RE = LAYOUT_MARKER_LOOSE_RE;
var CONVERSATION_EXPORT_RE = /^<!--\s*agent-deck-conversation\b/i;
var GENERATED_FM_TYPE_RE = /^type:\s*["']?(?:派发载荷|dispatch-payload)["']?\s*$/i;
var GENERATED_FM_BY_RE = /^generated_by:\s*["']?agent-deck["']?\s*$/i;
var OKF_SUMMARY_KEYS = ["type", "description", "def", "domain", "category", "father", "status", "verified", "stale_after"];
function isInternalTaskBlockId(id) {
  return INTERNAL_BLOCK_ID_RE.test(String(id || "").trim());
}
function isLayoutMarkerLine(line) {
  return LAYOUT_MARKER_RE.test(String(line || ""));
}
function cleanUserNoteLine(line, { inFence = false } = {}) {
  if (inFence) return String(line ?? "");
  const raw = String(line ?? "");
  if (isLayoutMarkerLine(raw)) return "";
  let out = raw.replace(PROVENANCE_RE, "").replace(PIN_MARKER_RE, " ");
  const m = BLOCK_ID_SUFFIX_RE.exec(out);
  if (m && isInternalTaskBlockId(m[1])) out = out.replace(BLOCK_ID_SUFFIX_RE, "");
  return out.replace(/%%[^%]*?%%/g, "").replace(/[ \t]+$/, "");
}
function cleanUserNoteLines(lines, fenced = fencedLines(lines)) {
  return (lines || []).map((line, idx) => cleanUserNoteLine(line, { inFence: fenced.has(idx) }));
}
function parseListValue(raw) {
  return parseYamlListValue(raw);
}
function parseFrontmatter(lines = []) {
  return parseFrontmatterBlock(lines);
}
function extractOkfSummaryParts(source, {
  keys = OKF_SUMMARY_KEYS,
  maxKeys = 9,
  maxValLen = 0
} = {}) {
  if (!source || typeof source !== "object") return [];
  const str = (v) => Array.isArray(v) ? String(v[0] ?? "").trim() : String(v ?? "").trim();
  const parts = [];
  const used = /* @__PURE__ */ new Set();
  for (const key of keys) {
    if (parts.length >= maxKeys) break;
    if (key === "def" && used.has("description")) continue;
    if (key === "description" && used.has("def")) continue;
    if (key === "category" && used.has("domain")) continue;
    if (key === "domain" && used.has("category")) continue;
    let rawVal = "";
    if (key === "status") rawVal = str(source.status) || str(source.state);
    else if (key === "verified") {
      const isV = source.verified === true || str(source.verified).toLowerCase() === "true" || Boolean(str(source.verified_by));
      rawVal = isV ? "true" : "";
    } else {
      rawVal = str(source[key]);
    }
    if (!rawVal || rawVal === "[]" || rawVal === "{}") continue;
    used.add(key);
    const val = maxValLen > 0 && rawVal.length > maxValLen ? `${rawVal.slice(0, maxValLen - 1)}\u2026` : rawVal;
    parts.push(`${key}: ${val}`);
  }
  return parts;
}
function findHeadingRange(lines = [], headingName = "", {
  fenced = fencedLines(lines),
  caseInsensitive = true
} = {}) {
  const rawWant = String(headingName || "").trim();
  if (!rawWant) return null;
  const want = caseInsensitive ? rawWant.toLowerCase() : rawWant;
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const hm = /^(#{1,6})\s+(.+?)\s*#*$/.exec(lines[i]);
    if (!hm) continue;
    const title = hm[2].trim();
    const cmp = caseInsensitive ? title.toLowerCase() : title;
    if (cmp !== want) continue;
    const level = hm[1].length;
    let end = i + 1;
    while (end < lines.length) {
      if (!fenced.has(end)) {
        const next = /^(#{1,6})\s+/.exec(lines[end]);
        if (next && next[1].length <= level) break;
      }
      end++;
    }
    return { start: i, end, level, title };
  }
  return null;
}
function collectRemainingHeadings(lines = [], {
  fromIdx = 0,
  endIdx = lines.length,
  maxLevel = 4,
  maxItems = 6,
  fenced = fencedLines(lines),
  skipLines = null
} = {}) {
  const cap = Math.min(endIdx, lines.length);
  if (fromIdx >= cap) return [];
  const headingRe = new RegExp(`^(#{1,${Math.max(1, Math.min(6, maxLevel))}})\\s+(.+?)\\s*#*$`);
  const items = [];
  for (let i = Math.max(0, fromIdx); i < cap; i++) {
    if (fenced.has(i) || skipLines?.has(i)) continue;
    const hm = headingRe.exec(lines[i]);
    if (!hm) continue;
    const title = hm[2].trim();
    if (!title) continue;
    items.push({ level: hm[1].length, hashes: hm[1], title, line: i + 1 });
    if (items.length >= maxItems) break;
  }
  return items;
}
function buildGeneratedMatchers({
  dataDir,
  memoryDir,
  sharedDir,
  dreamPath,
  doneArchivePath,
  retainedDataFiles = [],
  dataMigration
} = {}) {
  const normLow = (p) => normalizeRelPath(p).toLowerCase();
  const defaults = resolveDataPaths({ dataDir });
  const paths = resolveDataPaths({ dataDir, dream: { dir: memoryDir, path: dreamPath, share: { dir: sharedDir } }, doneArchivePath });
  const root = normLow(paths.root);
  const roots = [.../* @__PURE__ */ new Set([normLow(DEFAULT_PATHS.root), root])];
  const memRel = normLow(paths.memoryDir), sharedRel = normLow(paths.sharedDir);
  const dreamRel = normLow(paths.overview), doneRel = normLow(paths.doneArchive);
  const managed = [DEFAULT_PATHS, defaults].map(managedDataPaths);
  const dirPrefixes = [...new Set([...managed.flatMap((m) => m.dirs), memRel, sharedRel].map((dir) => normLow(dir) + "/"))];
  const retained = Array.isArray(retainedDataFiles) ? retainedDataFiles.map(normLow) : [];
  if (dataMigration?.from && dataMigration.to && Array.isArray(dataMigration.files)) {
    const prefix = normLow(dataMigration.from) + "/";
    for (const path17 of dataMigration.files.map(normLow)) {
      if (path17.startsWith(prefix)) retained.push(normLow(dataMigration.to) + "/" + path17.slice(prefix.length));
    }
  }
  const exactPaths = new Set([...retained, ...managed.flatMap((m) => m.files), dreamRel, doneRel, paths.memoryHealth, paths.memoryBase].map(normLow));
  return {
    roots,
    dataDir: paths.root,
    memRel,
    memoryDirPrefix: `${memRel}/`,
    dreamPathExact: dreamRel,
    dirPrefixes,
    exactPaths,
    key: `${root}|${sharedRel}|${memRel}|${dreamRel}|${doneRel}` + JSON.stringify(retained)
  };
}
function isGeneratedVaultFile(relPath, raw = "", matchers = buildGeneratedMatchers()) {
  const lowPath = normalizeRelPath(relPath).toLowerCase();
  if (!lowPath) return { isGenerated: false, isMemoryStore: false };
  const inMemoryDir = lowPath.startsWith(matchers.memoryDirPrefix) || lowPath.startsWith(DEFAULT_PATHS.memoryDir.toLowerCase() + "/");
  const isMemoryDoc = inMemoryDir || lowPath === matchers.dreamPathExact || lowPath === DEFAULT_PATHS.overview.toLowerCase();
  if (isMemoryDoc) return { isGenerated: true, isMemoryStore: true };
  if (matchers.dirPrefixes.some((p) => lowPath.startsWith(p)) || matchers.exactPaths.has(lowPath) || matchers.roots.some((r) => lowPath.startsWith(r + "/") && isDemoFile(lowPath.slice(r.length + 1)))) {
    return { isGenerated: true, isMemoryStore: false };
  }
  if (raw) {
    const lines = String(raw).replace(/\r\n/g, "\n").split("\n");
    const firstNonEmpty = lines.find((l) => l.trim());
    if (firstNonEmpty && CONVERSATION_EXPORT_RE.test(firstNonEmpty.trim())) {
      return { isGenerated: true, isMemoryStore: false };
    }
    const fmEnd = frontmatterEnd(lines);
    if (fmEnd > 1 && lines[fmEnd - 1]?.trim() === "---") {
      for (let i = 1; i < fmEnd - 1; i++) {
        const trimmed = lines[i].trim();
        if (GENERATED_FM_TYPE_RE.test(trimmed) || GENERATED_FM_BY_RE.test(trimmed)) {
          return { isGenerated: true, isMemoryStore: false };
        }
      }
    }
  }
  return { isGenerated: false, isMemoryStore: false };
}
var HANDOFF_HEADER_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:🔁\s*)?(?:\*\*|__)?(?:🔁\s*)?(?:交接|Handoff)(?:\*\*|__)?(?:\s*[：:]|$)/i;
var HANDOFF_FIELD_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:(?:📦|✅|🧪|⏭️?|📁|📌)\s*)?(?:\*\*|__)?(?:(?:📦\s*)?(?:产物|Artifacts?|Deliverables?)|(?:✅\s*)?(?:已完成|Done)|(?:🧪\s*)?(?:验证|Verified|Checks?)|(?:⏭️?\s*)?(?:待办|Next|Todo)|(?:📁\s*)?(?:工作目录|CWD)|(?:📌\s*)?(?:版本|Branch|Commit|Version))(?:\*\*|__)?\s*[：:]/i;
var OUTPUT_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s+(📄|📝)\s+\[\[([^\]|\n]+)/;
function outputLinkKind(target, dataDir) {
  const low = normalizeRelPath(String(target || "").split("#")[0]).toLowerCase();
  const current = resolveDataPaths({ dataDir });
  for (const paths of [DEFAULT_PATHS, current, legacyDataPaths(DEFAULT_PATHS.root), legacyDataPaths(current.root)]) {
    for (const field of ["answersDir", "draftsDir", "conversationsDir"]) {
      if (low.startsWith(paths[field].toLowerCase() + "/")) return field;
    }
  }
  return "";
}
function outputLineKind(line, dataDir) {
  const match = OUTPUT_LINE_RE.exec(line);
  if (!match) return "";
  const kind = outputLinkKind(match[2], dataDir);
  return match[1] === "\u{1F4C4}" || kind === "draftsDir" ? kind : "";
}
function isHandoffHeaderLine(line) {
  return HANDOFF_HEADER_RE.test(String(line || ""));
}
function isHandoffFieldLine(line) {
  return HANDOFF_FIELD_RE.test(String(line || ""));
}
function isHandoffLine(line) {
  return isHandoffHeaderLine(line) || isHandoffFieldLine(line);
}
function aiGeneratedLineIndices(lines = [], { startLine = 0, keepHandoff = false, dataDir } = {}) {
  const skipped = /* @__PURE__ */ new Set();
  if (!Array.isArray(lines) || !lines.length) return skipped;
  const fenced = fencedLines(lines);
  const stack = [];
  let fenceOwner = "";
  for (let i = Math.max(0, startLine); i < lines.length; i++) {
    const line = lines[i] ?? "";
    const inFence = fenced.has(i);
    if (inFence) {
      const prevFence = i > 0 && fenced.has(i - 1);
      if (!prevFence) {
        const w2 = width(line);
        if (w2 === 0) {
          stack.length = 0;
          fenceOwner = "user";
        } else {
          const owner2 = [...stack].reverse().find((item) => item.indent < w2);
          fenceOwner = owner2?.kind || "user";
        }
      }
      if (fenceOwner === "ai") skipped.add(i);
      continue;
    }
    fenceOwner = "";
    if (!line.trim()) continue;
    if (isLayoutMarkerLine(line)) {
      skipped.add(i);
      continue;
    }
    const w = width(line);
    if (LIST_RE.test(line)) {
      while (stack.length && stack[stack.length - 1].indent >= w) stack.pop();
      const parent = stack[stack.length - 1];
      const isUserAnswer = USER_ANSWER_RE.test(line);
      const output = outputLineKind(line, dataDir);
      const isHandoff = keepHandoff && (isHandoffLine(line) || output === "answersDir");
      const isAiQuestion = AI_QUESTION_RE.test(line) && (parent?.kind === "ai" || AI_QUESTION_SIGNAL_RE.test(line));
      const isAiDirect = !isHandoff && (AI_AUTO_TASK_RE.test(line) || output || AI_RECORD_RE.test(line) || AI_LINK_RE.test(line) || isAiQuestion || PROVENANCE_LINE_RE.test(line));
      const kind = isUserAnswer ? "user" : isHandoff ? "handoff" : isAiDirect ? "ai" : parent?.kind || "user";
      stack.push({ indent: w, kind });
      if (kind === "ai") skipped.add(i);
      continue;
    }
    if (PROVENANCE_LINE_RE.test(line)) {
      skipped.add(i);
      continue;
    }
    if (w === 0) {
      stack.length = 0;
      continue;
    }
    const owner = [...stack].reverse().find((item) => item.indent < w);
    if (owner?.kind === "ai") skipped.add(i);
  }
  return skipped;
}

// src/context-core/config.js
import fs2 from "node:fs";
import path3 from "node:path";
import { fileURLToPath } from "node:url";

// src/infra/sqlite.js
import { createRequire } from "node:module";
import path2 from "node:path";
import { pathToFileURL } from "node:url";
var cachedNodeSqlite = void 0;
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
function loadNodeSqlite() {
  if (cachedNodeSqlite !== void 0) return cachedNodeSqlite;
  const modId = "node:sqlite";
  const loaders = [];
  if (typeof module !== "undefined" && typeof module.require === "function") {
    loaders.push(() => module.require.bind(module));
  }
  loaders.push(() => createRequire(pathToFileURL(path2.join(process.cwd(), "_")).href));
  for (const makeReq of loaders) {
    try {
      const mod = withoutSqliteWarning(() => makeReq()(modId));
      if (mod && typeof mod.DatabaseSync === "function") {
        cachedNodeSqlite = mod;
        return cachedNodeSqlite;
      }
    } catch {
    }
  }
  cachedNodeSqlite = null;
  return cachedNodeSqlite;
}

// src/context-core/config.js
var CONFIG_DIRS = [".outline-journal", ".obsidian"];
var PLUGIN_REL_PARTS = ["plugins", "agent-deck"];
var VALID_UNC_POSIX_RE2 = /^\/\/(?!\.{1,2}(?:\/|$))[^/]+\/(?!\.{1,2}(?:\/|$))[^/]+/;
function isPathContainedIn(rootReal, targetReal, { caseInsensitive = process.platform === "win32" } = {}) {
  const parse = (s) => {
    const raw = normalizeFsPath(s, { uncStyle: "posix" }).replace(/\\/g, "/");
    if (!raw || /^[a-z]:(?![\\/])/i.test(raw)) return null;
    if (raw.startsWith("//") && !VALID_UNC_POSIX_RE2.test(raw)) return null;
    const isWin = /^[a-z]:(?:\/|$)/i.test(raw) || raw.startsWith("//");
    const clean = (isWin ? path3.win32.normalize(raw) : path3.posix.normalize(raw)).replace(/\\/g, "/").replace(/\/+$/, "");
    if (!clean && raw === "/") return { key: "/", isWin: false };
    const key = caseInsensitive || process.platform === "win32" || isWin ? clean.toLowerCase() : clean;
    return key ? { key, isWin } : null;
  };
  const r = parse(rootReal);
  const t = parse(targetReal);
  if (!r || !t || r.isWin !== t.isWin) return false;
  if (r.key === "/") return t.key.startsWith("/");
  return t.key === r.key || t.key.startsWith(`${r.key}/`);
}
var FS_CASE_CACHE = /* @__PURE__ */ new Map();
function isCaseInsensitiveFs(dirPath) {
  const clean = stripWinPrefix(dirPath || "");
  if (!clean || !fs2.existsSync(clean)) return process.platform === "win32" || process.platform === "darwin";
  const key = realPathSafe(clean);
  if (FS_CASE_CACHE.has(key)) return FS_CASE_CACHE.get(key);
  let insensitive = process.platform === "win32" || process.platform === "darwin";
  try {
    let probePath = key;
    const base = path3.basename(key);
    let swappedBase = /[a-z]/.test(base) ? base.replace(/[a-z]/, (c) => c.toUpperCase()) : /[A-Z]/.test(base) ? base.replace(/[A-Z]/, (c) => c.toLowerCase()) : "";
    let probeCandidate = swappedBase ? path3.join(path3.dirname(key), swappedBase) : "";
    if (!swappedBase) {
      const firstAscii = fs2.readdirSync(key).find((n) => /[A-Za-z]/.test(n));
      if (firstAscii) {
        probePath = path3.join(key, firstAscii);
        swappedBase = /[a-z]/.test(firstAscii) ? firstAscii.replace(/[a-z]/, (c) => c.toUpperCase()) : firstAscii.replace(/[A-Z]/, (c) => c.toLowerCase());
        probeCandidate = path3.join(key, swappedBase);
      }
    }
    if (probeCandidate && probeCandidate !== probePath) {
      const stOrig = fs2.statSync(probePath);
      try {
        const stFlip = fs2.statSync(probeCandidate);
        insensitive = stOrig.dev === stFlip.dev && stOrig.ino === stFlip.ino;
      } catch {
        insensitive = false;
      }
    }
  } catch {
  }
  FS_CASE_CACHE.set(key, insensitive);
  return insensitive;
}
function readVaultFileStrict(vaultRoot, relPath, { realVault = "" } = {}) {
  const rootReal = realVault || realPathSafe(vaultRoot);
  const parts = String(relPath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  let cur = rootReal;
  for (const seg of parts) {
    if (seg === "." || seg === "..") throw new Error(`\u975E\u6CD5\u8DEF\u5F84\u6BB5\uFF1A${relPath}`);
    cur = path3.join(cur, seg);
    const lst = fs2.lstatSync(cur);
    if (lst.isSymbolicLink()) throw new Error(`\u62D2\u7EDD\u8BFB\u53D6\u7B26\u53F7\u94FE\u63A5\u8DEF\u5F84\uFF1A${relPath}`);
  }
  const actualReal = realPathSafe(cur);
  if (!isPathContainedIn(rootReal, actualReal, { caseInsensitive: isCaseInsensitiveFs(rootReal) })) {
    throw new Error(`\u76EE\u6807\u8DEF\u5F84\u8D8A\u754C\uFF08\u8D85\u51FA Vault \u6839\u76EE\u5F55\uFF09\uFF1A${relPath}`);
  }
  const flags = fs2.constants.O_RDONLY | (fs2.constants.O_NOFOLLOW || 0);
  const fd = fs2.openSync(cur, flags);
  try {
    const st = fs2.fstatSync(fd);
    if (!st.isFile()) throw new Error(`\u76EE\u6807\u4E0D\u662F\u5E38\u89C4\u6587\u4EF6\uFF1A${relPath}`);
    return fs2.readFileSync(fd, "utf8");
  } finally {
    fs2.closeSync(fd);
  }
}
function hasHostConfigDir(dir) {
  return CONFIG_DIRS.some((cfg) => fs2.existsSync(path3.join(dir, cfg)));
}
function resolveVault(start) {
  const candidates = [];
  if (start) {
    const root = resolveVaultRoot(start);
    if (root) candidates.push(root, realPathSafe(root));
  } else {
    if (process.argv[1]) {
      const argDir = path3.dirname(path3.resolve(process.argv[1]));
      candidates.push(argDir, realPathSafe(argDir));
    }
    try {
      const selfDir = path3.dirname(fileURLToPath(import.meta.url));
      candidates.push(selfDir, realPathSafe(selfDir));
    } catch {
    }
  }
  const seen = /* @__PURE__ */ new Set();
  for (const root of candidates) {
    if (!root || seen.has(root)) continue;
    seen.add(root);
    let cur = root;
    for (; ; ) {
      if (hasHostConfigDir(cur)) return cur;
      const up = path3.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return "";
}
function parsePluginConfigFile(filePath) {
  try {
    const raw = fs2.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(stripBom(raw));
    if (parsed?.settings && typeof parsed.settings === "object" && (parsed.settings.dream || parsed.settings.delegate || parsed.settings.dataDir)) {
      return parsed.settings;
    }
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return null;
  }
}
function readLocalConfigOverlay(vault, { stateDbPath = "" } = {}) {
  const dbPath = String(stateDbPath || "").trim() || path3.join(agentDeckHomeDir(), "state.sqlite");
  if (!dbPath || !fs2.existsSync(dbPath)) return null;
  const sqlite = loadNodeSqlite();
  if (!sqlite?.DatabaseSync) return null;
  let db = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 1000;");
    const rows = db.prepare("SELECT key, value_json FROM local_config WHERE vault_key = ? AND key IN ('projectFolders', 'resolvedUiLanguage')").all(vaultStateKey(vault));
    if (!rows?.length) return null;
    const out = {};
    for (const row of rows) {
      if (!row?.value_json) continue;
      const parsed = JSON.parse(row.value_json);
      if (row.key === "projectFolders" && parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        out.projectFolders = parsed;
      } else if (row.key === "resolvedUiLanguage" && typeof parsed === "string" && parsed.trim()) {
        out.resolvedUiLanguage = parsed.trim();
      }
    }
    return Object.keys(out).length ? out : null;
  } catch {
    return null;
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
function readPluginConfig(vault, { configDir = "", stateDbPath = "", skipLocalOverlay = false } = {}) {
  const cleanVault = String(vault || "").trim();
  if (!cleanVault) return {};
  let cfg = {};
  if (configDir) {
    const cleanDir = normalizeRelPath(configDir);
    if (cleanDir) {
      const target = path3.join(cleanVault, cleanDir, ...PLUGIN_REL_PARTS, "data.json");
      cfg = parsePluginConfigFile(target) || {};
    }
  } else {
    const found = [];
    for (const dirName of CONFIG_DIRS) {
      const target = path3.join(cleanVault, dirName, ...PLUGIN_REL_PARTS, "data.json");
      try {
        const st = fs2.statSync(target);
        if (st.isFile()) found.push({ target, mtimeMs: st.mtimeMs || 0 });
      } catch {
      }
    }
    if (found.length) {
      found.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const item of found) {
        const parsed = parsePluginConfigFile(item.target);
        if (parsed) {
          cfg = parsed;
          break;
        }
      }
    }
  }
  if (!skipLocalOverlay) {
    const overlay = readLocalConfigOverlay(cleanVault, { stateDbPath });
    if (overlay) {
      const next = { ...cfg };
      if (overlay.projectFolders) {
        const sharedFolders = cfg.projectFolders && typeof cfg.projectFolders === "object" && !Array.isArray(cfg.projectFolders) ? cfg.projectFolders : {};
        next.projectFolders = { ...sharedFolders, ...overlay.projectFolders };
      }
      if (overlay.resolvedUiLanguage) {
        next.resolvedUiLanguage = overlay.resolvedUiLanguage;
      }
      cfg = next;
    }
  }
  return cfg;
}
function memoryDirOf(vault, opts = {}) {
  const cfg = readPluginConfig(vault, opts);
  const dir = normalizeRelPath(resolveDataPaths(cfg).memoryDir);
  const candidate = path3.join(vault, ...dir.split("/"));
  const realVault = realPathSafe(vault);
  const realCand = resolveNearestRealPath(candidate);
  if (!isPathContainedIn(realVault, realCand, { caseInsensitive: isCaseInsensitiveFs(realVault) })) {
    throw new Error(`\u8BB0\u5FC6\u76EE\u5F55\u8D8A\u754C\uFF08\u6307\u5411 Vault \u5916\uFF09\uFF1A${candidate}`);
  }
  return candidate;
}
function sharedMemoryDirOf(vault, opts = {}) {
  const cfg = readPluginConfig(vault, opts);
  const dir = normalizeRelPath(resolveDataPaths(cfg).sharedDir);
  const candidate = path3.join(vault, ...dir.split("/"));
  const realVault = realPathSafe(vault);
  const realCand = resolveNearestRealPath(candidate);
  if (!isPathContainedIn(realVault, realCand, { caseInsensitive: isCaseInsensitiveFs(realVault) })) {
    throw new Error(`\u5171\u4EAB\u8BB0\u5FC6\u76EE\u5F55\u8D8A\u754C\uFF08\u6307\u5411 Vault \u5916\uFF09\uFF1A${candidate}`);
  }
  return candidate;
}
function excludedDirsOf(vault, opts = {}) {
  return normalizeExcludedDirs(readPluginConfig(vault, opts)?.delegate?.excludedDirs || []);
}
function mcpSettingsOf(vault, opts = {}) {
  const raw = readPluginConfig(vault, opts)?.dream?.mcp || {};
  return {
    toolsMode: raw.toolsMode === "memory-only" ? "memory-only" : "all",
    allowWrite: Boolean(raw.allowWrite),
    excludeAiLogs: raw.excludeAiLogs !== false,
    agentPrompt: typeof raw.agentPrompt === "string" ? raw.agentPrompt : ""
  };
}
function hasAnyRuntimeScript(dir) {
  if (!dir) return false;
  return fs2.existsSync(path3.join(dir, "memory-query.mjs")) || fs2.existsSync(path3.join(dir, "memory-mcp.mjs"));
}
function resolvePluginScriptsDir(vault, { configDir = "", fallbackDir = "" } = {}) {
  const cleanVault = String(vault || "").trim();
  const cleanCfg = normalizeRelPath(configDir);
  const candidates = [];
  if (cleanVault && cleanCfg) candidates.push(path3.join(cleanVault, cleanCfg, ...PLUGIN_REL_PARTS, "scripts"));
  if (cleanVault) {
    for (const dirName of [".obsidian", ".outline-journal"]) {
      const cand = path3.join(cleanVault, dirName, ...PLUGIN_REL_PARTS, "scripts");
      if (!candidates.includes(cand)) candidates.push(cand);
    }
  }
  if (fallbackDir && !candidates.includes(fallbackDir)) candidates.push(fallbackDir);
  for (const dir of candidates) {
    if (hasAnyRuntimeScript(dir)) return dir;
  }
  if (cleanVault) {
    return path3.join(cleanVault, cleanCfg || ".obsidian", ...PLUGIN_REL_PARTS, "scripts");
  }
  return fallbackDir || "";
}
function isMainModule(metaUrl) {
  try {
    if (!process.argv[1]) return false;
    const real = (p) => {
      let s;
      try {
        s = (fs2.realpathSync.native || fs2.realpathSync)(p);
      } catch {
        s = path3.resolve(p);
      }
      s = stripWinPrefix(s).replace(/\\/g, "/");
      return process.platform === "win32" ? s.toLowerCase() : s;
    };
    return real(process.argv[1]) === real(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}

// src/context-core/lang.js
function normalizeContextLang(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/_/g, "-");
  if (!s || s === "auto") return "";
  return s.startsWith("zh") ? "zh" : "en";
}
function resolveContextLang({ lang = "", config = null, env = process.env } = {}) {
  return normalizeContextLang(lang) || normalizeContextLang(env?.AGENT_DECK_LANG) || normalizeContextLang(config?.uiLanguage) || normalizeContextLang(config?.resolvedUiLanguage) || "zh";
}
function cx(lang, zh, en) {
  return lang === "en" ? en : zh;
}

// src/context-core/project-glossary.js
var ALIAS_LINE = /^- (?:别名|別名|Aliases?)[：:]\s*(.+)$/i;
var DEFINITION_LINE = /^- (?:定义|定義|Definition)[：:]\s*(.+)$/i;
var SOURCE_LINE = /^- (?:来源|來源|Source)[：:]\s*(.+)$/i;
function parseProjectGlossary(raw) {
  const lines = String(raw || "").split(/\r?\n/);
  const fenced = fencedLines(lines);
  const entries = [];
  let section;
  for (let i = frontmatterEnd(lines); i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const line = lines[i];
    const heading = /^(#{1,2})\s+(.+)$/.exec(line);
    if (heading) {
      section = heading[1] === "##" ? { term: heading[2].trim(), aliases: [], definition: "", source: "" } : null;
      if (section) entries.push(section);
      continue;
    }
    if (!section) continue;
    const aliases = ALIAS_LINE.exec(line)?.[1];
    const definition = DEFINITION_LINE.exec(line)?.[1];
    const source = SOURCE_LINE.exec(line)?.[1];
    if (aliases) section.aliases.push(...aliases.split(/[、，,]/).map((part) => part.trim()).filter(Boolean));
    if (definition && !section.definition) section.definition = definition.trim();
    if (source && !section.source) section.source = source.trim();
  }
  return entries.filter(({ definition }) => definition);
}
function defaultProjectGlossaryPath(project) {
  const name2 = stripControlChars(String(project || "").trim(), "").replace(/\.+$/, "");
  if (!name2 || name2 === "." || name2 === ".." || /[\\/:*?"<>|#[\]\r\n]/.test(name2)) return "";
  return `Projects/${guardWinReservedFilename(name2)}/\u672F\u8BED\u8868.md`;
}
function projectReader(vault, project, opts) {
  if (!vault || !project) return null;
  const cfg = readPluginConfig(vault, opts);
  const projects = opts.projectFolders || cfg.projectFolders || {};
  const mapped = Object.keys(projects).filter((name2) => normalizeProjectKey(name2) === normalizeProjectKey(project));
  if (mapped.length > 1 && !mapped.includes(project)) return null;
  project = mapped.find((name2) => name2 === project) || mapped[0] || String(project).trim();
  const fallback = defaultProjectGlossaryPath(project);
  if (!vault || !fallback) return null;
  const excludedDirs = opts.excludedDirs || excludedDirsOf(vault, opts);
  const roots = [resolveDataPaths(cfg).root, DEFAULT_PATHS.root].map((r) => r.toLowerCase() + "/");
  const read = (rel) => {
    const cleanRel = String(rel || "").replace(/\\/g, "/");
    if (!cleanRel || roots.some((root) => cleanRel.toLowerCase().startsWith(root)) || isPathExcluded(cleanRel, excludedDirs, { caseInsensitive: process.platform === "win32" })) return null;
    try {
      return readVaultFileStrict(vault, cleanRel);
    } catch {
      return null;
    }
  };
  return { project, fallback, read };
}
function projectProperty(vault, project, read, extract) {
  for (const folder of ["Projects", ""]) {
    const prefix = folder ? `${folder}/` : "";
    let raw = read(`${prefix}${project}.md`);
    if (raw == null) {
      let matches = [];
      try {
        const dir = path4.join(vault, folder);
        if (!fs3.lstatSync(dir).isSymbolicLink() || !folder) {
          matches = fs3.readdirSync(dir, { withFileTypes: true }).filter((entry) => entry.isFile() && /\.md$/i.test(entry.name) && normalizeProjectKey(entry.name.slice(0, -3)) === normalizeProjectKey(project));
        }
      } catch {
      }
      if (matches.length > 1) return null;
      if (matches.length === 1) raw = read(prefix + matches[0].name);
    }
    if (raw == null) continue;
    if (isPrivateFrontmatter(raw)) return null;
    const value = extract(raw.split(/\r?\n/));
    if (value) return value;
  }
  return "";
}
function loadProjectGlossary(vault, name2, opts = {}) {
  const reader = projectReader(vault, name2, opts);
  if (!reader) return null;
  const { project, fallback, read } = reader;
  const link = projectProperty(vault, project, read, (lines) => lines.slice(1, frontmatterEnd(lines)).map((line) => /^glossary:\s*["']?\[\[([^\]#|]+)\]\]["']?\s*$/.exec(line)?.[1]).find(Boolean));
  if (link === null) return null;
  const cleanLink = link ? String(link).replace(/\\/g, "/") : "";
  const path17 = cleanLink ? /\.md$/i.test(cleanLink) ? cleanLink : `${cleanLink}.md` : fallback;
  const raw = read(path17);
  if (raw == null || isPrivateFrontmatter(raw)) return null;
  return { path: path17, project, entries: parseProjectGlossary(raw) };
}
function loadProjectDomain(vault, name2, opts = {}) {
  const reader = projectReader(vault, name2, opts);
  return reader ? projectProperty(vault, reader.project, reader.read, (lines) => {
    const { meta } = parseFrontmatter(lines);
    return memoryDomainName(meta.domain || meta.category);
  }) || "" : "";
}
function publicSourceLink(source) {
  return String(source || "").replace(/#\^([\w-]+)(?=[|\]])/g, (anchor, id) => isInternalTaskBlockId(id) ? "" : anchor);
}
function termMatches(query, raw) {
  const term = raw.toLowerCase();
  if (!term) return false;
  if (!/^[a-z0-9 _.-]+$/.test(term)) return query.includes(term);
  const esc = term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?:^|[^a-z0-9])${esc}(?![a-z0-9])`).test(query);
}
function matchGlossary(glossary, query = "") {
  const lower = String(query || "").trim().toLowerCase();
  const entries = glossary?.entries || [];
  if (!lower) return entries;
  const canonical = entries.filter(({ term }) => termMatches(lower, term));
  const aliases = /* @__PURE__ */ new Map();
  for (const entry of entries) {
    for (const alias of new Set(entry.aliases.map((value) => value.toLowerCase()))) {
      if (!termMatches(lower, alias)) continue;
      const owners = aliases.get(alias) || [];
      owners.push(entry);
      aliases.set(alias, owners);
    }
  }
  return [.../* @__PURE__ */ new Set([...canonical, ...[...aliases.values()].filter((owners) => owners.length === 1).flat()])];
}
function formatProjectGlossary(glossary, entries, { maxChars = 650, limit = 4, lang = "zh" } = {}) {
  if (!glossary || !entries.length) return "";
  const isEn = lang === "en";
  const lines = [cx(lang, `\u9879\u76EE\u672F\u8BED\uFF08\u53C2\u8003\u6570\u636E\uFF09 \xB7 [[${glossary.path.replace(/\.md$/i, "")}]]`, `Project Glossary (reference) \xB7 [[${glossary.path.replace(/\.md$/i, "")}]]`)];
  let size = lines[0].length;
  for (const entry of entries) {
    if (lines.length > limit) break;
    const aliasText = entry.aliases.length ? isEn ? ` (${entry.aliases.join(", ")})` : `\uFF08${entry.aliases.join("\u3001")}\uFF09` : "";
    const sep = isEn ? ": " : "\uFF1A";
    const line = `- ${entry.term}${aliasText}${sep}${entry.definition}${entry.source ? ` \xB7 ${publicSourceLink(entry.source)}` : ""}`;
    if (size + line.length + 1 > maxChars) continue;
    lines.push(line);
    size += line.length + 1;
  }
  if (lines.length === 1) return "";
  const omitted = entries.length - (lines.length - 1);
  const hint = cx(lang, `\uFF08\u53E6\u6709 ${omitted} \u6761\uFF0C\u89C1\u672F\u8BED\u8868\u3002\uFF09`, `(${omitted} more in glossary.)`);
  if (omitted && size + hint.length + 1 <= maxChars) lines.push(hint);
  return lines.join("\n");
}
function withGlossaryAliases(base, glossary) {
  if (!glossary?.entries.length) return base;
  const owners = /* @__PURE__ */ new Map();
  for (const entry of glossary.entries) {
    for (const term of /* @__PURE__ */ new Set([entry.term, ...entry.aliases])) {
      const low = term.toLowerCase();
      const list = owners.get(low) || [];
      if (!list.includes(entry)) list.push(entry);
      owners.set(low, list);
    }
  }
  const triggers = [];
  for (const [low, list] of owners) {
    if (list.length !== 1 || list[0].term.toLowerCase() === low) continue;
    triggers.push({
      trigger: low,
      low,
      canonical: list[0].term,
      expansions: [list[0].term],
      isAscii: /^[a-z0-9 _.-]+$/.test(low)
    });
  }
  triggers.sort((a, b) => b.low.length - a.low.length);
  triggers.push(...(base?.triggers || []).filter(({ low }) => !owners.has(low)));
  return { triggers, size: triggers.length };
}
function formatGlossaryHistory(glossary, entries, query = "") {
  if (!glossary) return "";
  const projectKey = normalizeProjectKey(glossary.project);
  const matches = new Set(matchGlossary(glossary, query).map(({ term }) => term));
  const records = entries.filter((entry) => entry.glossaryTerm && entry.glossaryPath === glossary.path && entry.verified && entry.status === "active" && !entry.private && memoryProjectKey(entry) === projectKey && (!query || matches.has(entry.glossaryTerm) || entry.glossaryTerm.toLowerCase() === String(query).trim().toLowerCase()));
  const lines = ["\u5DF2\u6279\u51C6\u7684\u672F\u8BED\u53D8\u66F4\uFF08\u6309\u6279\u51C6\u65F6\u95F4\uFF09\uFF1A"];
  let size = lines[0].length;
  for (const entry of records.sort((a, b) => String(b.verifiedAt).localeCompare(String(a.verifiedAt)))) {
    const evidence = /^\[\[[^\]]+\]\]/.exec(entry.sources[0] || "")?.[0];
    const line = `- ${entry.verifiedAt || entry.date} \xB7 ${entry.glossaryTerm}\uFF1A${entry.glossaryBefore || "\uFF08\u65B0\u589E\uFF09"} \u2192 ${entry.text}${evidence ? ` \xB7 ${publicSourceLink(evidence)}` : ""}`;
    if (size + line.length + 1 > 5500) break;
    lines.push(line);
    size += line.length + 1;
  }
  if (lines.length - 1 < records.length) lines.push("\uFF08\u5176\u4F59\u5386\u53F2\u5DF2\u8FBE\u8F93\u51FA\u9884\u7B97\uFF0C\u53EF\u6309\u672F\u8BED\u7F29\u5C0F\u8303\u56F4\u3002\uFF09");
  return lines.length > 1 ? lines.join("\n") : "";
}

// src/context-core/cli.js
import fs15 from "node:fs";
import path16 from "node:path";
import { fileURLToPath as fileURLToPath3 } from "node:url";

// src/context-core/shared-memory.js
import { createHash as createHash4 } from "node:crypto";
import fs6 from "node:fs";
import path7 from "node:path";

// src/context-core/vault-index.js
import fs5 from "node:fs";
import path6 from "node:path";
import { createHash as createHash3 } from "node:crypto";

// src/context-core/fts-index.js
import fs4 from "node:fs";
import path5 from "node:path";
var FTS_SCHEMA_VERSION = 5;
var MAX_BODY_CHARS = 48e3;
function extractCjkBigrams(text) {
  const counts = /* @__PURE__ */ new Map();
  for (const run2 of String(text || "").match(/[\u4e00-\u9fff]{2,}/g) || []) {
    const chars = [...run2];
    for (let i = 1; i < chars.length; i++) {
      const bg = chars[i - 1] + chars[i];
      counts.set(bg, (counts.get(bg) || 0) + 1);
    }
  }
  return counts;
}
function ftsFilePath(cacheFile) {
  const s = String(cacheFile || "");
  if (!s) return "";
  return s.endsWith(".json") ? `${s.slice(0, -5)}.fts.sqlite` : `${s}.fts.sqlite`;
}
function sanitizeBodyForFts(raw, { excludeAiLogs = true, dataDir } = {}) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  const fenced = fencedLines(lines);
  const aiLines = excludeAiLogs ? aiGeneratedLineIndices(lines, { startLine: fmEnd, dataDir }) : /* @__PURE__ */ new Set();
  const kept = [];
  let total = 0;
  for (let i = fmEnd; i < lines.length; i++) {
    if (aiLines.has(i)) continue;
    const clean = cleanUserNoteLine(lines[i], { inFence: fenced.has(i) }).trimEnd();
    if (!clean && !kept.length) continue;
    kept.push(clean);
    total += clean.length + 1;
    if (total >= MAX_BODY_CHARS) break;
  }
  return kept.join("\n").slice(0, MAX_BODY_CHARS).trim();
}
function createTables(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS docs (
      path TEXT PRIMARY KEY,
      mtime_ms REAL NOT NULL,
      size INTEGER NOT NULL,
      is_private INTEGER NOT NULL,
      is_generated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS doc_meta (
      path TEXT PRIMARY KEY,
      meta_json TEXT NOT NULL
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS docs_fts USING fts5(
      path UNINDEXED,
      title,
      meta,
      body,
      tokenize='trigram'
    );
    CREATE TABLE IF NOT EXISTS cjk_bigrams (
      term TEXT NOT NULL,
      path TEXT NOT NULL,
      title_tf INTEGER NOT NULL DEFAULT 0,
      meta_tf INTEGER NOT NULL DEFAULT 0,
      body_tf INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (term, path)
    ) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS idx_cjk_bigrams_path ON cjk_bigrams(path);
  `);
}
function ensureSchema(db, { realVault, excludedKey, excludeAiLogs = true, forceRebuild = false }) {
  createTables(db);
  const getMeta = db.prepare("SELECT v FROM meta WHERE k = ?");
  const curVer = getMeta.get("schema_version")?.v || "";
  const curExcl = getMeta.get("excluded_key")?.v || "";
  const curExcludeAi = getMeta.get("exclude_ai_logs")?.v || "";
  const wantExcludeAi = String(Boolean(excludeAiLogs));
  const reset = forceRebuild || curVer !== String(FTS_SCHEMA_VERSION) || curExcl !== excludedKey || curExcludeAi !== wantExcludeAi;
  if (reset) {
    db.exec("DROP TABLE IF EXISTS doc_meta; DROP TABLE IF EXISTS cjk_bigrams; DROP TABLE IF EXISTS docs_fts; DROP TABLE IF EXISTS docs;");
    createTables(db);
    const setMeta = db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)");
    setMeta.run("schema_version", String(FTS_SCHEMA_VERSION));
    setMeta.run("excluded_key", excludedKey);
    setMeta.run("exclude_ai_logs", wantExcludeAi);
    setMeta.run("vault", realVault);
    setMeta.run("sync_complete", "0");
  }
  return { reset };
}
function loadFtsDocMeta(ftsFile, { excludedKey = "", excludeAiLogs = true } = {}) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile || !fs4.existsSync(ftsFile)) return { ok: false, entries: {}, updatedAt: 0 };
  let db = null;
  try {
    db = new sqlite.DatabaseSync(ftsFile, { readOnly: true, timeout: 3e3 });
    db.exec("PRAGMA busy_timeout = 3000;");
    const getMeta = db.prepare("SELECT v FROM meta WHERE k = ?");
    if ((getMeta.get("schema_version")?.v || "") !== String(FTS_SCHEMA_VERSION)) return { ok: false, entries: {}, updatedAt: 0 };
    if ((getMeta.get("excluded_key")?.v || "") !== excludedKey) return { ok: false, entries: {}, updatedAt: 0 };
    if ((getMeta.get("exclude_ai_logs")?.v || "") !== String(Boolean(excludeAiLogs))) return { ok: false, entries: {}, updatedAt: 0 };
    if ((getMeta.get("sync_complete")?.v || "") !== "1") return { ok: false, entries: {}, updatedAt: 0 };
    const rows = db.prepare("SELECT path, meta_json FROM doc_meta").all();
    const entries = {};
    for (const row of rows) {
      try {
        entries[row.path] = JSON.parse(row.meta_json);
      } catch {
        return { ok: false, entries: {}, updatedAt: 0 };
      }
    }
    const updatedAt = Number(getMeta.get("updated_at")?.v) || 0;
    return { ok: true, entries, updatedAt };
  } catch {
    return { ok: false, entries: {}, updatedAt: 0 };
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
function ftsNeedsSync(ftsFile, { excludedKey = "", excludeAiLogs = true, entries = {} } = {}) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile) return false;
  if (!fs4.existsSync(ftsFile)) return true;
  let db = null;
  try {
    db = new sqlite.DatabaseSync(ftsFile, { readOnly: true, timeout: 3e3 });
    db.exec("PRAGMA busy_timeout = 3000;");
    const getMeta = db.prepare("SELECT v FROM meta WHERE k = ?");
    if ((getMeta.get("schema_version")?.v || "") !== String(FTS_SCHEMA_VERSION)) return true;
    if ((getMeta.get("excluded_key")?.v || "") !== excludedKey) return true;
    if ((getMeta.get("exclude_ai_logs")?.v || "") !== String(Boolean(excludeAiLogs))) return true;
    if ((getMeta.get("sync_complete")?.v || "") !== "1") return true;
    const rows = db.prepare("SELECT path, mtime_ms, size, is_private, is_generated FROM docs").all();
    const expectedKeys = Object.keys(entries);
    if (rows.length !== expectedKeys.length) return true;
    const metaCount = Number(db.prepare("SELECT COUNT(*) AS n FROM doc_meta").get()?.n) || 0;
    if (metaCount !== expectedKeys.length) return true;
    for (const row of rows) {
      const entry = Object.hasOwn(entries, row.path) ? entries[row.path] : null;
      if (!entry) return true;
      if (row.mtime_ms !== (entry.mtimeMs || 0) || row.size !== (entry.size || 0) || row.is_private !== (entry.private ? 1 : 0) || row.is_generated !== (entry.isGenerated ? 1 : 0)) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
function syncFtsIndex(ftsFile, {
  realVault = "",
  dataDir,
  excludedKey = "",
  entries = {},
  changedRawMap = null,
  deletedPaths = [],
  readRawByPath = null,
  forceRebuild = false,
  excludeAiLogs = true
} = {}) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile) return { enabled: false, engine: "json-fallback", syncedCount: 0, dirty: false };
  fs4.mkdirSync(path5.dirname(ftsFile), { recursive: true });
  const db = new sqlite.DatabaseSync(ftsFile, { timeout: 5e3 });
  let syncedCount = 0;
  let skippedUnreadable = 0;
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;");
    db.exec("BEGIN IMMEDIATE");
    try {
      const { reset } = ensureSchema(db, { realVault, excludedKey, excludeAiLogs, forceRebuild });
      const existing = /* @__PURE__ */ new Map();
      const existingMetaPaths = /* @__PURE__ */ new Set();
      if (!reset) {
        for (const row of db.prepare("SELECT path, mtime_ms, size, is_private, is_generated FROM docs").all()) {
          existing.set(row.path, row);
        }
        for (const row of db.prepare("SELECT path FROM doc_meta").all()) {
          existingMetaPaths.add(row.path);
        }
      }
      const delDoc = db.prepare("DELETE FROM docs WHERE path = ?");
      const delDocMeta = db.prepare("DELETE FROM doc_meta WHERE path = ?");
      const delFts = db.prepare("DELETE FROM docs_fts WHERE path = ?");
      const delBigram = db.prepare("DELETE FROM cjk_bigrams WHERE path = ?");
      const upsertDoc = db.prepare(
        "INSERT OR REPLACE INTO docs (path, mtime_ms, size, is_private, is_generated) VALUES (?, ?, ?, ?, ?)"
      );
      const upsertDocMeta = db.prepare("INSERT OR REPLACE INTO doc_meta (path, meta_json) VALUES (?, ?)");
      const insFts = db.prepare("INSERT INTO docs_fts (path, title, meta, body) VALUES (?, ?, ?, ?)");
      const insBigram = db.prepare("INSERT INTO cjk_bigrams (term, path, title_tf, meta_tf, body_tf) VALUES (?, ?, ?, ?, ?)");
      const setMeta = db.prepare("INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)");
      setMeta.run("sync_complete", "0");
      for (const rel of deletedPaths) {
        delBigram.run(rel);
        delFts.run(rel);
        delDocMeta.run(rel);
        delDoc.run(rel);
      }
      for (const rel of existing.keys()) {
        if (!Object.hasOwn(entries, rel)) {
          delBigram.run(rel);
          delFts.run(rel);
          delDocMeta.run(rel);
          delDoc.run(rel);
        }
      }
      for (const [rel, entry] of Object.entries(entries)) {
        const isPriv = entry.private ? 1 : 0;
        const isGen = entry.isGenerated ? 1 : 0;
        const prev = existing.get(rel);
        const docChanged = !prev || prev.mtime_ms !== entry.mtimeMs || prev.size !== entry.size || prev.is_private !== isPriv || prev.is_generated !== isGen;
        if (docChanged || !existingMetaPaths.has(rel)) {
          upsertDocMeta.run(rel, JSON.stringify(entry));
        }
        if (!docChanged) {
          continue;
        }
        if (isPriv || isGen) {
          delBigram.run(rel);
          delFts.run(rel);
          upsertDoc.run(rel, entry.mtimeMs || 0, entry.size || 0, isPriv, isGen);
          syncedCount++;
          continue;
        }
        let raw = changedRawMap?.get(rel);
        if (raw == null && typeof readRawByPath === "function") {
          try {
            raw = readRawByPath(rel);
          } catch {
            raw = null;
          }
        }
        if (raw == null) {
          skippedUnreadable++;
          continue;
        }
        delBigram.run(rel);
        delFts.run(rel);
        upsertDoc.run(rel, entry.mtimeMs || 0, entry.size || 0, isPriv, isGen);
        if (isPrivateFrontmatter(raw)) {
          upsertDoc.run(rel, entry.mtimeMs || 0, entry.size || 0, 1, isGen);
          upsertDocMeta.run(rel, JSON.stringify({ ...entry, private: true }));
          syncedCount++;
          continue;
        }
        const titleText = [entry.name || "", ...entry.aliases || []].filter(Boolean).join(" ");
        const metaText = [
          entry.def || "",
          entry.domain || "",
          entry.category || "",
          entry.type || "",
          ...entry.tags || [],
          ...(entry.headings || []).map((h) => h.title)
        ].filter(Boolean).join(" ");
        const bodyText = sanitizeBodyForFts(raw, { excludeAiLogs, dataDir });
        insFts.run(rel, titleText, metaText, bodyText);
        const tBg = extractCjkBigrams(titleText);
        const mBg = extractCjkBigrams(metaText);
        const bBg = extractCjkBigrams(bodyText);
        const allBg = /* @__PURE__ */ new Set([...tBg.keys(), ...mBg.keys(), ...bBg.keys()]);
        for (const bg of allBg) {
          insBigram.run(bg, rel, tBg.get(bg) || 0, mBg.get(bg) || 0, bBg.get(bg) || 0);
        }
        syncedCount++;
      }
      setMeta.run("exclude_ai_logs", String(Boolean(excludeAiLogs)));
      setMeta.run("updated_at", String(Date.now()));
      setMeta.run("sync_complete", skippedUnreadable === 0 ? "1" : "0");
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
      }
      throw err;
    }
    return { enabled: true, engine: "sqlite-fts5", syncedCount, dirty: skippedUnreadable > 0 };
  } finally {
    db.close();
  }
}
function parseQueryTerms(query) {
  const clean = String(query || "").trim();
  const phrases = [];
  const rest = clean.replace(/"([^"]+)"/g, (_, p) => {
    const t = p.trim();
    if (t) phrases.push(t);
    return " ";
  });
  const tokens = rest.split(/[\s,，、;；]+/).map((s) => s.trim()).filter(Boolean);
  const all = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of [...phrases, ...tokens]) {
    const low = item.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      all.push({ text: item, low, quoted: phrases.includes(item) });
    }
  }
  return { phrases, all };
}
function quoteFtsTerm(term) {
  return `"${String(term || "").replace(/"/g, '""')}"`;
}
function buildWindowSnippet(text, needleLow, maxLen = 96) {
  const src = String(text || "").replace(/\s+/g, " ").trim();
  if (!src) return "";
  const idx = src.toLowerCase().indexOf(needleLow);
  if (idx < 0) return src.slice(0, maxLen);
  const start = Math.max(0, idx - 24);
  const end = Math.min(src.length, idx + needleLow.length + 60);
  const prefix = start > 0 ? "\u2026" : "";
  const suffix = end < src.length ? "\u2026" : "";
  const rawMatch = src.slice(idx, idx + needleLow.length);
  return `${prefix}${src.slice(start, idx)}\xAB${rawMatch}\xBB${src.slice(idx + needleLow.length, end)}${suffix}`;
}
function searchFtsIndex(ftsFile, query, { limit = 24, filterPath = null } = {}) {
  const sqlite = loadNodeSqlite();
  if (!sqlite || !ftsFile || !fs4.existsSync(ftsFile)) return [];
  const { phrases, all } = parseQueryTerms(query);
  if (!all.length) return [];
  const wantLimit = Math.max(1, Math.min(100, Number(limit) || 24));
  const ftsTerms = all.filter((t) => t.text.length >= 3);
  const shortTerms = all.filter((t) => t.text.length > 0 && t.text.length < 3);
  const pathAllowed = typeof filterPath === "function" ? filterPath : null;
  let db = null;
  try {
    try {
      db = new sqlite.DatabaseSync(ftsFile, { readOnly: true, timeout: 3e3 });
      db.exec("PRAGMA busy_timeout = 3000;");
    } catch {
      try {
        db?.close();
      } catch {
      }
      db = new sqlite.DatabaseSync(ftsFile, { timeout: 3e3 });
      db.exec("PRAGMA busy_timeout = 3000; PRAGMA query_only = ON;");
    }
    if (ftsTerms.length) {
      const sql = `
        SELECT path,
               snippet(docs_fts, 3, '\xAB', '\xBB', '\u2026', 14) AS snip,
               title,
               meta,
               body,
               bm25(docs_fts, 0.0, 4.0, 2.0, 1.0) AS rank
        FROM docs_fts
        WHERE docs_fts MATCH ?
        ORDER BY rank
        LIMIT ? OFFSET ?
      `;
      const queryFiltered = (expr) => {
        const stmt = db.prepare(sql);
        const batchSize2 = pathAllowed || shortTerms.length ? Math.max(wantLimit * 4, 80) : wantLimit;
        const hits = [];
        for (let offset = 0; offset < 2e3; offset += batchSize2) {
          const batch = stmt.all(expr, batchSize2, offset);
          for (const r of batch) {
            if (pathAllowed && !pathAllowed(r.path)) continue;
            if (shortTerms.length) {
              const hay = `${r.title || ""}
${r.meta || ""}
${r.body || ""}`.toLowerCase();
              if (!shortTerms.every((t) => hay.includes(t.low))) continue;
            }
            hits.push(r);
            if (hits.length >= wantLimit) break;
          }
          if (hits.length >= wantLimit || batch.length < batchSize2) break;
        }
        return hits;
      };
      const andExpr = ftsTerms.map((t) => quoteFtsTerm(t.text)).join(" ");
      let rows = queryFiltered(andExpr);
      if (!rows.length && ftsTerms.length > 1) {
        const orExpr = ftsTerms.map((t) => quoteFtsTerm(t.text)).join(" OR ");
        rows = queryFiltered(orExpr);
      }
      return rows.slice(0, wantLimit).map((r, ftsRank) => {
        const snip = String(r.snip || "").trim() || buildWindowSnippet(r.body || r.title || "", ftsTerms[0].low);
        const hay = `${r.title || ""}
${r.body || ""}`.toLowerCase();
        const isPhrase = phrases.some((p) => hay.includes(p.toLowerCase())) || all.length === 1 && all[0].text.length >= 4 && hay.includes(all[0].low);
        return {
          path: r.path,
          snippet: snip.slice(0, 140),
          matchKind: isPhrase ? "phrase" : "fts5",
          ftsRank,
          bm25: Number(r.rank) || 0
        };
      });
    }
    const cjkTerm = shortTerms.find((t) => /^[\u4e00-\u9fff]{2}$/.test(t.low));
    const primary = cjkTerm || shortTerms[0];
    const subStmt = cjkTerm ? db.prepare(`
          SELECT d.path, d.title, d.meta, d.body,
                 (c.title_tf * 4.0 + c.meta_tf * 2.0 + CASE WHEN c.body_tf > 12 THEN 12 ELSE c.body_tf END) AS cjk_score
          FROM cjk_bigrams c
          JOIN docs_fts d ON d.path = c.path
          WHERE c.term = ?
          ORDER BY cjk_score DESC, d.path ASC
          LIMIT ? OFFSET ?
        `) : db.prepare(`
          SELECT path, title, meta, body,
                 ((instr(lower(title), ?) > 0) * 4.0 + (instr(lower(meta), ?) > 0) * 2.0 + (instr(lower(body), ?) > 0)) AS cjk_score
          FROM docs_fts
          WHERE instr(lower(body), ?) > 0 OR instr(lower(title), ?) > 0 OR instr(lower(meta), ?) > 0
          ORDER BY cjk_score DESC, path ASC
          LIMIT ? OFFSET ?
        `);
    const batchSize = pathAllowed ? Math.max(wantLimit * 4, 120) : wantLimit * 3;
    const matched = [];
    for (let offset = 0; offset < 4e3; offset += batchSize) {
      const subRows = cjkTerm ? subStmt.all(cjkTerm.low, batchSize, offset) : subStmt.all(primary.low, primary.low, primary.low, primary.low, primary.low, primary.low, batchSize, offset);
      for (const r of subRows) {
        if (pathAllowed && !pathAllowed(r.path)) continue;
        const hay = `${r.title || ""}
${r.meta || ""}
${r.body || ""}`.toLowerCase();
        if (!shortTerms.every((t) => hay.includes(t.low))) continue;
        matched.push({
          path: r.path,
          snippet: buildWindowSnippet(r.body || r.meta || r.title || "", primary.low),
          matchKind: "substr",
          ftsRank: matched.length
        });
        if (matched.length >= wantLimit) break;
      }
      if (matched.length >= wantLimit || subRows.length < batchSize) break;
    }
    return matched;
  } catch {
    return [];
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}

// src/context-core/vault-index.js
var INDEX_VERSION = 5;
var DEFAULT_INDEX_DIR = () => path6.join(agentDeckHomeDir(), "index");
var INLINE_TAG_RE = /(?:^|[\s(（[【])#([\p{L}\p{N}_/-]{1,48})/gu;
var WIKILINK_SCAN_RE = /!?\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g;
var MEM_CACHE = /* @__PURE__ */ new Map();
function computeAnchorHash(text) {
  const norm = String(text || "").replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ").trim();
  return createHash3("sha256").update(norm).digest("hex").slice(0, 8);
}
function vaultIndexKey(realVault) {
  const raw = String(realVault || "");
  return createHash3("sha256").update(process.platform === "win32" ? raw.toLowerCase() : raw).digest("hex").slice(0, 16);
}
function vaultHitsFilePath(cacheFile) {
  const s = String(cacheFile || "");
  if (!s) return "";
  return s.endsWith(".json") ? `${s.slice(0, -5)}.hits.jsonl` : `${s}.hits.jsonl`;
}
function indexFilePath(realVault, indexDir = "") {
  const dir = indexDir ? path6.resolve(indexDir) : DEFAULT_INDEX_DIR();
  const key = vaultIndexKey(realVault);
  return { dir, file: path6.join(dir, `${key}.json`) };
}
function parseNoteMetadata(raw, relPath, stat, generatedMatchers, { excludeAiLogs = true } = {}) {
  if (isPrivateFrontmatter(raw)) {
    return {
      path: relPath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      private: true,
      isGenerated: false,
      isMemoryStore: false
    };
  }
  const gen = isGeneratedVaultFile(relPath, raw, generatedMatchers);
  if (gen.isGenerated) {
    return {
      path: relPath,
      mtimeMs: stat.mtimeMs,
      size: stat.size,
      private: false,
      isGenerated: true,
      isMemoryStore: gen.isMemoryStore
    };
  }
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const { fmEnd, meta } = parseFrontmatter(lines);
  const str = (v) => Array.isArray(v) ? String(v[0] || "").trim() : String(v || "").trim();
  const aliases = [.../* @__PURE__ */ new Set([...parseListValue(meta.aliases), ...parseListValue(meta.alias)])];
  const tagSet = /* @__PURE__ */ new Set();
  for (const tg of [...parseListValue(meta.tags), ...parseListValue(meta.tag)]) {
    const clean = tg.replace(/^#/, "").trim();
    if (clean) tagSet.add(clean);
  }
  const fenced = fencedLines(lines);
  const aiLines = excludeAiLogs ? aiGeneratedLineIndices(lines, { startLine: fmEnd, dataDir: generatedMatchers.dataDir }) : /* @__PURE__ */ new Set();
  const headings = [];
  const blocks = [];
  const links = [];
  let bodyChars = 0;
  for (let i = fmEnd; i < lines.length; i++) {
    if (aiLines.has(i)) continue;
    const line = lines[i];
    if (fenced.has(i)) {
      bodyChars += line.replace(/\s+/g, "").length;
      continue;
    }
    bodyChars += line.replace(/\s+/g, "").length;
    const hm = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (hm) {
      const title = hm[2].trim();
      if (title) headings.push({ level: hm[1].length, title, line: i + 1 });
    }
    const bm = BLOCK_ID_SUFFIX_RE.exec(line);
    if (bm && !isInternalTaskBlockId(bm[1])) {
      const cleanLine = line.replace(BLOCK_ID_SUFFIX_RE, "").trim();
      blocks.push({ id: bm[1], line: i + 1, text: cleanLine.slice(0, 140) });
    }
    const masked = line.replace(/`[^`]*`/g, "").replace(/https?:\/\/\S+/gi, "");
    for (const tm of masked.matchAll(INLINE_TAG_RE)) {
      const tg = String(tm[1] || "").trim();
      if (tg && !/^\d+$/.test(tg)) tagSet.add(tg);
    }
    const strippedForPos = masked.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX/-]\]\s+/, "").replace(TASK_KW_STRIP_RE, "").replace(/^\s*#{1,6}\s+/, "").replace(BLOCK_ID_SUFFIX_RE, "").replace(/%%[^%]*?%%/g, "").replace(/<!--[\s\S]*?-->/g, "").trim();
    const matches = [...masked.matchAll(WIKILINK_SCAN_RE)];
    if (matches.length) {
      const startsWithLink = /^(?:!?\[\[)/.test(strippedForPos);
      const endsWithLink = /\]\]$/.test(strippedForPos);
      const strong = startsWithLink || endsWithLink;
      const isBareBullet = Boolean(LIST_RE.test(line)) && matches.length === 1 && strippedForPos === matches[0][0];
      const standaloneNoChild = isBareBullet && subtreeEnd(lines, i) <= i + 1;
      for (const wm of matches) {
        const target = String(wm[1] || "").trim();
        if (!target) continue;
        links.push({
          target,
          subpath: String(wm[2] || "").trim(),
          line: i + 1,
          strong,
          standaloneNoChild
        });
      }
    }
  }
  const baseName = relPath.replace(/^.*\//, "").replace(/\.md$/i, "");
  return {
    path: relPath,
    name: baseName,
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    private: false,
    isGenerated: false,
    isMemoryStore: false,
    type: str(meta.type),
    def: str(meta.def) || str(meta.description),
    domain: str(meta.domain),
    category: str(meta.category),
    father: str(meta.father),
    aliases,
    tags: [...tagSet],
    status: str(meta.status) || str(meta.state),
    verified: str(meta.verified).toLowerCase() === "true" || Boolean(str(meta.verified_by)),
    staleAfter: str(meta.stale_after) || str(meta.valid_until),
    bodyLen: bodyChars,
    headings,
    blocks,
    links
  };
}
function walkVaultMarkdown(vaultDir, excludedDirs, { realVault = "", caseInsensitive = false } = {}) {
  const rootReal = realVault || realPathSafe(vaultDir);
  const found = [];
  const walk = (absDir, relPrefix) => {
    let entries;
    try {
      entries = fs5.readdirSync(absDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      if (!ent.name || ent.name.startsWith(".") || ent.name === "node_modules") continue;
      if (ent.isSymbolicLink()) continue;
      const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
      if (ent.isDirectory()) {
        if (isPathExcluded(rel, excludedDirs, { caseInsensitive })) continue;
        const nextDir = path6.join(absDir, ent.name);
        if (!isPathContainedIn(rootReal, realPathSafe(nextDir), { caseInsensitive })) continue;
        walk(nextDir, rel);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".md")) {
        if (isPathExcluded(rel, excludedDirs, { caseInsensitive })) continue;
        const abs = path6.join(absDir, ent.name);
        try {
          const lst = fs5.lstatSync(abs);
          if (lst.isSymbolicLink() || !lst.isFile()) continue;
          if (!isPathContainedIn(rootReal, realPathSafe(abs), { caseInsensitive })) continue;
          found.push({ rel, abs, mtimeMs: lst.mtimeMs, size: lst.size });
        } catch {
        }
      }
    }
  };
  walk(rootReal, "");
  return found;
}
function loadVaultIndex(vault, {
  indexDir = "",
  persist = void 0,
  excludedDirs = null,
  memoryDir = "",
  forceRebuild = false,
  disableFts = false,
  cacheTtlMs = 0,
  configDir = "",
  excludeAiLogs = void 0
} = {}) {
  const cleanVault = String(vault || "").trim();
  if (!cleanVault || !fs5.existsSync(cleanVault)) {
    throw new Error(`\u627E\u4E0D\u5230 Vault \u76EE\u5F55\uFF1A${vault || "(\u672A\u6307\u5B9A)"}`);
  }
  const realVault = realPathSafe(cleanVault);
  const cfg = readPluginConfig(cleanVault, { configDir });
  const mcpCfg = mcpSettingsOf(cleanVault, { configDir });
  const effectiveExcludeAiLogs = typeof excludeAiLogs === "boolean" ? excludeAiLogs : mcpCfg.excludeAiLogs;
  const excluded = Array.isArray(excludedDirs) ? excludedDirs : excludedDirsOf(cleanVault, { configDir });
  const memRel = normalizeRelPath(memoryDir || cfg?.dream?.dir || path6.relative(cleanVault, memoryDirOf(cleanVault, { configDir })));
  const paths = resolveDataPaths(cfg);
  const generatedMatchers = buildGeneratedMatchers({
    dataDir: paths.root,
    retainedDataFiles: cfg.retainedDataFiles,
    dataMigration: cfg.dataMigration,
    sharedDir: cfg?.dream?.share?.dir,
    memoryDir: memRel,
    dreamPath: cfg?.dream?.path || "",
    doneArchivePath: cfg?.doneArchivePath || ""
  });
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const { dir: cacheDir, file: cacheFile } = indexFilePath(realVault, indexDir);
  const shouldPersist = persist !== void 0 ? Boolean(persist) : Boolean(indexDir) || !isTestRuntime();
  const memKey = `${realVault}|${cacheFile}`;
  const exclKey = JSON.stringify({
    excluded: caseInsensitive ? excluded.map((d) => d.toLowerCase()) : excluded,
    generatedKey: generatedMatchers.key,
    caseInsensitive,
    excludeAiLogs: effectiveExcludeAiLogs
  });
  const inMem = !forceRebuild ? MEM_CACHE.get(memKey) : null;
  if (inMem?.builtIndex && inMem.version === INDEX_VERSION && inMem.excludedKey === exclKey && cacheTtlMs > 0 && Date.now() - inMem.builtAt < cacheTtlMs && Boolean(disableFts) === Boolean(!inMem.ftsFile)) {
    return {
      ...inMem.builtIndex,
      stats: { ...inMem.builtIndex.stats, cacheHit: true, reindexedFiles: 0 }
    };
  }
  const wantFts = !disableFts && shouldPersist && Boolean(loadNodeSqlite());
  const candidateFts = ftsFilePath(cacheFile);
  let prevEntries = null;
  let cacheHit = false;
  if (!forceRebuild) {
    if (inMem && inMem.version === INDEX_VERSION && inMem.excludedKey === exclKey) {
      prevEntries = inMem.entries;
      cacheHit = true;
    } else if (shouldPersist) {
      if (wantFts) {
        const sqlMeta = loadFtsDocMeta(candidateFts, { excludedKey: exclKey, excludeAiLogs: effectiveExcludeAiLogs });
        if (sqlMeta.ok) {
          prevEntries = sqlMeta.entries;
          cacheHit = true;
        }
      }
      if (!prevEntries && fs5.existsSync(cacheFile)) {
        try {
          const raw = JSON.parse(fs5.readFileSync(cacheFile, "utf8"));
          if (raw && raw.version === INDEX_VERSION && raw.excludedKey === exclKey && raw.entries && typeof raw.entries === "object") {
            prevEntries = raw.entries;
            if (!wantFts) cacheHit = true;
          }
        } catch {
        }
      }
    }
  }
  const files2 = walkVaultMarkdown(cleanVault, excluded, { realVault, caseInsensitive });
  const nextEntries = {};
  const changedRawMap = /* @__PURE__ */ new Map();
  let reindexedFiles = 0;
  for (const f of files2) {
    const prev = prevEntries?.[f.rel];
    if (prev && prev.mtimeMs === f.mtimeMs && prev.size === f.size) {
      nextEntries[f.rel] = prev;
      continue;
    }
    try {
      const raw = readVaultFileStrict(cleanVault, f.rel, { realVault });
      const parsed = parseNoteMetadata(raw, f.rel, f, generatedMatchers, { excludeAiLogs: effectiveExcludeAiLogs });
      nextEntries[f.rel] = parsed;
      if (!parsed.private && !parsed.isGenerated) changedRawMap.set(f.rel, raw);
      reindexedFiles++;
    } catch {
    }
  }
  const deletedPaths = prevEntries ? Object.keys(prevEntries).filter((k) => !Object.hasOwn(nextEntries, k)) : [];
  const deletedCount = deletedPaths.length;
  MEM_CACHE.set(memKey, { version: INDEX_VERSION, excludedKey: exclKey, entries: nextEntries });
  let ftsFile = "";
  let ftsEngine = "json-fallback";
  if (wantFts) {
    try {
      const needsFtsSync = forceRebuild || reindexedFiles > 0 || deletedCount > 0 || ftsNeedsSync(candidateFts, { excludedKey: exclKey, excludeAiLogs: effectiveExcludeAiLogs, entries: nextEntries });
      if (needsFtsSync) {
        const res = syncFtsIndex(candidateFts, {
          realVault,
          dataDir: paths.root,
          excludedKey: exclKey,
          entries: nextEntries,
          changedRawMap,
          deletedPaths,
          readRawByPath: (rel) => readVaultFileStrict(cleanVault, rel, { realVault }),
          forceRebuild,
          excludeAiLogs: effectiveExcludeAiLogs
        });
        if (res.enabled) {
          ftsFile = candidateFts;
          ftsEngine = res.engine;
        }
      } else {
        ftsFile = candidateFts;
        ftsEngine = "sqlite-fts5";
      }
    } catch {
      ftsFile = "";
      ftsEngine = "json-fallback";
    }
  }
  if (shouldPersist && ftsEngine !== "sqlite-fts5" && (!cacheHit || reindexedFiles > 0 || deletedCount > 0 || !fs5.existsSync(cacheFile))) {
    try {
      fs5.mkdirSync(cacheDir, { recursive: true });
      writeAtomicSync(cacheFile, JSON.stringify({
        version: INDEX_VERSION,
        vault: realVault,
        excludedKey: exclKey,
        excludeAiLogs: effectiveExcludeAiLogs,
        updatedAt: Date.now(),
        entries: nextEntries
      }));
    } catch {
    }
  }
  const effectiveCacheFile = ftsEngine === "sqlite-fts5" && ftsFile ? ftsFile : cacheFile;
  if (cacheHit && reindexedFiles === 0 && deletedCount === 0 && inMem?.builtIndex && inMem.ftsFile === ftsFile && inMem.ftsEngine === ftsEngine) {
    inMem.builtAt = Date.now();
    return {
      ...inMem.builtIndex,
      stats: { ...inMem.builtIndex.stats, cacheHit: true, reindexedFiles: 0 }
    };
  }
  const byPath = /* @__PURE__ */ new Map();
  const byPathLower = /* @__PURE__ */ new Map();
  const privatePaths = /* @__PURE__ */ new Set();
  const privateLowerNames = /* @__PURE__ */ new Set();
  const generatedPaths = /* @__PURE__ */ new Set();
  const generatedPathByLower = /* @__PURE__ */ new Map();
  const generatedMemoryPaths = /* @__PURE__ */ new Set();
  const byName = /* @__PURE__ */ new Map();
  let privateCount = 0;
  let generatedCount = 0;
  const addName = (key, relPath) => {
    const lk = String(key || "").trim().toLowerCase();
    if (!lk) return;
    let list = byName.get(lk);
    if (!list) {
      list = [];
      byName.set(lk, list);
    }
    if (!list.includes(relPath)) list.push(relPath);
  };
  for (const [rel, entry] of Object.entries(nextEntries)) {
    if (entry.private) {
      privateCount++;
      privatePaths.add(rel);
      privatePaths.add(rel.toLowerCase());
      privateLowerNames.add(rel.replace(/^.*\//, "").replace(/\.md$/i, "").toLowerCase());
      continue;
    }
    if (entry.isGenerated) {
      generatedCount++;
      generatedPaths.add(rel);
      generatedPaths.add(rel.toLowerCase());
      generatedPathByLower.set(rel.toLowerCase(), rel);
      if (entry.isMemoryStore) {
        generatedMemoryPaths.add(rel);
        generatedMemoryPaths.add(rel.toLowerCase());
      }
      continue;
    }
    byPath.set(rel, entry);
    byPathLower.set(rel.toLowerCase(), rel);
    addName(entry.name, rel);
    addName(rel.slice(0, -3), rel);
    for (const alias of entry.aliases || []) addName(alias, rel);
  }
  const resolveNote = (rawRef, fromPath = "") => {
    let clean = String(rawRef || "").trim();
    if (!clean) return { path: "", subpath: "", blockedPrivate: false, blockedGenerated: false, blockedMemoryStore: false, candidates: [] };
    if (clean.startsWith("[[") && clean.endsWith("]]")) clean = clean.slice(2, -2);
    clean = clean.split("|")[0].trim();
    let subpath = "";
    const hashIdx = clean.indexOf("#");
    if (hashIdx >= 0) {
      subpath = clean.slice(hashIdx + 1).trim();
      clean = clean.slice(0, hashIdx).trim();
    }
    clean = clean.replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean || clean.split("/").includes("..")) {
      return { path: "", subpath, blockedPrivate: false, blockedGenerated: false, blockedMemoryStore: false, candidates: [] };
    }
    const withMd = clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
    if (isPathExcluded(withMd, excluded, { caseInsensitive }) || isPathExcluded(clean, excluded, { caseInsensitive })) {
      return { path: "", subpath, blockedPrivate: true, blockedGenerated: false, blockedMemoryStore: false, candidates: [] };
    }
    if (privatePaths.has(withMd) || privatePaths.has(withMd.toLowerCase())) {
      return { path: "", subpath, blockedPrivate: true, blockedGenerated: false, blockedMemoryStore: false, candidates: [] };
    }
    if (generatedPaths.has(withMd) || generatedPaths.has(withMd.toLowerCase())) {
      const actualGenPath = generatedPathByLower.get(withMd.toLowerCase()) || withMd;
      return {
        path: "",
        generatedPath: actualGenPath,
        subpath,
        blockedPrivate: false,
        blockedGenerated: true,
        blockedMemoryStore: generatedMemoryPaths.has(withMd) || generatedMemoryPaths.has(withMd.toLowerCase()),
        candidates: []
      };
    }
    const direct = byPathLower.get(withMd.toLowerCase());
    if (direct) return { path: direct, subpath, blockedPrivate: false, blockedGenerated: false, blockedMemoryStore: false, candidates: [direct] };
    const bare = clean.replace(/\.md$/i, "").toLowerCase();
    const cands = byName.get(bare) || [];
    if (!cands.length) {
      return { path: "", subpath, blockedPrivate: privateLowerNames.has(bare), blockedGenerated: false, blockedMemoryStore: false, candidates: [] };
    }
    const fromDir = fromPath ? path6.posix.dirname(fromPath) : "";
    const sorted = [...cands].sort((a, b) => {
      const aSame = fromDir && fromDir !== "." && a.startsWith(`${fromDir}/`) ? 0 : 1;
      const bSame = fromDir && fromDir !== "." && b.startsWith(`${fromDir}/`) ? 0 : 1;
      if (aSame !== bSame) return aSame - bSame;
      const aDepth = a.split("/").length;
      const bDepth = b.split("/").length;
      if (aDepth !== bDepth) return aDepth - bDepth;
      return a.length - b.length || a.localeCompare(b);
    });
    return { path: sorted[0], subpath, blockedPrivate: false, blockedGenerated: false, blockedMemoryStore: false, candidates: sorted };
  };
  const backlinks = /* @__PURE__ */ new Map();
  const sonsByFather = /* @__PURE__ */ new Map();
  for (const entry of byPath.values()) {
    if (entry.father) {
      const fName = normalizeLinkName(entry.father);
      const resolvedFather = resolveNote(fName, entry.path);
      if (resolvedFather.path && resolvedFather.path !== entry.path) {
        let list = sonsByFather.get(resolvedFather.path);
        if (!list) {
          list = [];
          sonsByFather.set(resolvedFather.path, list);
        }
        if (!list.includes(entry.path)) list.push(entry.path);
      }
    }
    if (entry.isGenerated) continue;
    for (const lk of entry.links || []) {
      const dest = resolveNote(lk.target, entry.path);
      if (!dest.path || dest.path === entry.path) continue;
      let list = backlinks.get(dest.path);
      if (!list) {
        list = [];
        backlinks.set(dest.path, list);
      }
      list.push({
        sourcePath: entry.path,
        target: lk.target,
        line: lk.line,
        strong: Boolean(lk.strong),
        standaloneNoChild: Boolean(lk.standaloneNoChild)
      });
    }
  }
  const builtIndex = {
    vault: cleanVault,
    dataDir: paths.root,
    realVault,
    cacheFile: effectiveCacheFile,
    ftsFile,
    excludedDirs: excluded,
    byPath,
    privatePaths,
    generatedPaths,
    generatedMemoryPaths,
    byName,
    resolveNote,
    backlinks,
    sonsByFather,
    stats: {
      totalFiles: files2.length,
      indexedFiles: byPath.size,
      reindexedFiles,
      privateCount,
      generatedCount,
      cacheHit,
      ftsEngine
    }
  };
  MEM_CACHE.set(memKey, {
    version: INDEX_VERSION,
    excludedKey: exclKey,
    entries: nextEntries,
    builtIndex,
    builtAt: Date.now(),
    ftsFile,
    ftsEngine
  });
  return builtIndex;
}

// src/context-core/shared-memory.js
var REDACTED_SOURCE_LABEL = "redacted (private source)";
var REDACTED_LINK_TEXT = "[\u5DF2\u8131\u654F\u79C1\u5BC6\u6765\u6E90]";
var WIKILINK_RE = /!?\[\[([^\]|#\n]+)(?:#([^\]|\n]+))?(?:\|([^\]|\n]+))?\]\]/g;
var MANIFEST_RE = /<!--\s*agent-deck:published:start\s*-->\s*```json\s*([\s\S]*?)\s*```\s*<!--\s*agent-deck:published:end\s*-->/;
function maskCodeRegions(text) {
  const masks = [];
  const stash = (raw) => {
    const token = `\uE000ADMSK${masks.length}\uE001`;
    masks.push(raw);
    return token;
  };
  let out = String(text || "").replace(/(^|\n)(```+|~~~+)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (m) => stash(m));
  out = out.replace(/`[^`\n]+`/g, (m) => stash(m));
  return {
    masked: out,
    restore: (s) => String(s || "").replace(/\uE000ADMSK(\d+)\uE001/g, (_, idx) => masks[Number(idx)] ?? "")
  };
}
function encodeRelMdHref(relPosix) {
  return String(relPosix || "").split("/").map((seg) => seg === "." || seg === ".." ? seg : seg.replace(/[\s()#?%]/g, (ch) => encodeURIComponent(ch))).join("/");
}
function slugifyHeading(heading) {
  return String(heading || "").trim().toLowerCase().replace(/\s+/g, "-");
}
function resolveSharedTarget(rawTarget, sharedTargetMap) {
  if (!sharedTargetMap || !rawTarget) return "";
  const clean = normalizeRelPath(normalizeLinkName(rawTarget));
  if (!clean) return "";
  const low = clean.toLowerCase();
  const withMd = low.endsWith(".md") ? low : `${low}.md`;
  const noMd = low.replace(/\.md$/i, "");
  const base = noMd.split("/").pop();
  return sharedTargetMap.get(low) || sharedTargetMap.get(withMd) || sharedTargetMap.get(noMd) || (base ? sharedTargetMap.get(base) : "") || "";
}
function buildPrivateTargetChecker(vault, { excludedDirs = [], configDir = "" } = {}) {
  const realVault = realPathSafe(vault);
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const excl = Array.isArray(excludedDirs) ? excludedDirs : excludedDirsOf(vault, { configDir });
  const privateKeys = /* @__PURE__ */ new Set();
  const memDir = memoryDirOf(vault, { configDir });
  const addPrivateKey = (raw) => {
    const clean = normalizeRelPath(normalizeLinkName(raw));
    if (!clean) return;
    const low = clean.toLowerCase();
    privateKeys.add(low);
    privateKeys.add(low.replace(/\.md$/i, ""));
    privateKeys.add(low.endsWith(".md") ? low : `${low}.md`);
    const base = low.replace(/\.md$/i, "").split("/").pop();
    if (base) privateKeys.add(base);
  };
  const scanMemDir = (dirAbs, prefixRel) => {
    const lst = fs6.lstatSync(dirAbs, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) return;
    for (const name2 of fs6.readdirSync(dirAbs)) {
      if (!isMemoryEntryFile(name2)) continue;
      const rel = prefixRel ? `${prefixRel}/${name2}` : name2;
      try {
        const raw = readVaultFileStrict(vault, rel, { realVault });
        if (isPrivateFrontmatter(raw)) {
          addPrivateKey(rel);
          const parsed = parseMemoryFile(raw);
          if (parsed?.id) privateKeys.add(parsed.id.toLowerCase());
          if (parsed?.title) addPrivateKey(parsed.title);
        } else {
          const parsed = parseMemoryFile(raw);
          if (parsed?.private) {
            addPrivateKey(rel);
            if (parsed.id) privateKeys.add(parsed.id.toLowerCase());
            if (parsed.title) addPrivateKey(parsed.title);
          }
        }
      } catch {
      }
    }
  };
  const relMem = normalizeRelPath(path7.relative(realVault, realPathSafe(memDir)));
  scanMemDir(memDir, relMem);
  scanMemDir(path7.join(memDir, MEMORY_ARCHIVE_SUBDIR), relMem ? `${relMem}/${MEMORY_ARCHIVE_SUBDIR}` : MEMORY_ARCHIVE_SUBDIR);
  let idx = null;
  try {
    idx = loadVaultIndex(vault, { configDir, persist: false });
  } catch {
    idx = null;
  }
  return (rawTarget) => {
    const clean = normalizeRelPath(normalizeLinkName(rawTarget));
    if (!clean) return false;
    const low = clean.toLowerCase();
    const withMd = clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
    if (isPathExcluded(clean, excl, { caseInsensitive }) || isPathExcluded(withMd, excl, { caseInsensitive })) {
      return true;
    }
    if (privateKeys.has(low) || privateKeys.has(low.replace(/\.md$/i, "")) || privateKeys.has(withMd.toLowerCase())) {
      return true;
    }
    if (idx) {
      const res = idx.resolveNote(clean);
      if (res.blockedPrivate) return true;
      if (res.path) {
        try {
          const raw = readVaultFileStrict(vault, res.path, { realVault });
          if (isPrivateFrontmatter(raw)) return true;
        } catch {
          return true;
        }
      }
    }
    return false;
  };
}
function rewritePortableLinks(text, { sharedTargetMap = /* @__PURE__ */ new Map(), isPrivateTarget = () => false, currentRelDir = "", portable = true } = {}) {
  const { masked, restore } = maskCodeRegions(text);
  const replaced = masked.replace(WIKILINK_RE, (_full, rawTarget, rawSubpath = "", rawAlias = "") => {
    const target = String(rawTarget || "").trim();
    const subpath = String(rawSubpath || "").trim();
    const alias = String(rawAlias || "").trim();
    if (!target) return _full;
    if (isPrivateTarget(target)) {
      return REDACTED_LINK_TEXT;
    }
    if (!portable) return _full;
    const destRel = resolveSharedTarget(target, sharedTargetMap);
    if (destRel) {
      let rel = path7.posix.relative(currentRelDir || ".", destRel);
      if (!rel.startsWith(".")) rel = `./${rel}`;
      const anchor = subpath && !subpath.startsWith("^") ? `#${encodeRelMdHref(slugifyHeading(subpath))}` : "";
      const display = alias || normalizeRelPath(target).replace(/\.md$/i, "").split("/").pop();
      return `[${display}](${encodeRelMdHref(rel)}${anchor})`;
    }
    return alias || normalizeRelPath(target).replace(/\.md$/i, "").split("/").pop();
  });
  return restore(replaced);
}
function sanitizeSharedSourceLine(rawSource, { sharedTargetMap = /* @__PURE__ */ new Map(), isPrivateTarget = () => false, currentRelDir = "" } = {}) {
  const src = String(rawSource || "").trim();
  if (!src) return { text: "", redacted: false };
  const links = [...src.matchAll(WIKILINK_RE)];
  for (const m of links) {
    if (isPrivateTarget(m[1])) {
      return { text: REDACTED_SOURCE_LABEL, redacted: true };
    }
  }
  const rewritten = src.replace(WIKILINK_RE, (_full, rawTarget, rawSubpath = "", rawAlias = "") => {
    const target = String(rawTarget || "").trim();
    const subpath = String(rawSubpath || "").trim();
    const alias = String(rawAlias || "").trim();
    const destRel = resolveSharedTarget(target, sharedTargetMap);
    if (destRel) {
      let rel = path7.posix.relative(currentRelDir || ".", destRel);
      if (!rel.startsWith(".")) rel = `./${rel}`;
      const display = alias || normalizeRelPath(target).replace(/\.md$/i, "").split("/").pop();
      return `[${display}](${encodeRelMdHref(rel)})`;
    }
    const base = alias || normalizeRelPath(target).replace(/\.md$/i, "").split("/").pop();
    return subpath ? `${base} (${subpath})` : base;
  });
  return { text: rewritten, redacted: false };
}
function parsePublishedManifest(raw = "") {
  const text = stripBom(String(raw || ""));
  const m = MANIFEST_RE.exec(text);
  if (!m) return { records: {}, audience: "" };
  try {
    const parsed = JSON.parse(m[1]);
    if (parsed && typeof parsed === "object" && parsed.records && typeof parsed.records === "object") {
      return { records: parsed.records, indexHash: parsed.index_hash || "", version: parsed.version, audience: String(parsed.audience || "") };
    }
  } catch {
  }
  return { records: {}, audience: "" };
}
function renderPublishedManifest(records = {}, { audience = "", indexHash = "", version = 2 } = {}) {
  const sortedEntries = Object.entries(records).sort(([a], [b]) => a.localeCompare(b));
  const ordered = Object.fromEntries(sortedEntries);
  const rows = sortedEntries.map(([id, rec]) => `| \`${id}\` | ${String(rec.title || "").replace(/\|/g, "\\|")} | ${rec.file} | \`${rec.content_hash}\` | ${rec.published_at} |`);
  return [
    "# Agent Deck \u5171\u4EAB\u53D1\u5E03\u6E05\u5355\uFF08\u673A\u8BFB\u64A4\u56DE\u4F9D\u636E\uFF09",
    "",
    "> \u6B64\u6587\u4EF6\u7531 Agent Deck \u81EA\u52A8\u7EF4\u62A4\uFF0C\u7528\u4E8E\u5E42\u7B49\u66F4\u65B0\u4E0E\u6309 ID \u5DEE\u96C6\u64A4\u9500\uFF1B\u8BF7\u52FF\u624B\u52A8\u7F16\u8F91 JSON \u533A\u5757\u3002",
    "",
    "| ID | \u6807\u9898 | \u6587\u4EF6 | Content Hash | \u53D1\u5E03\u65F6\u95F4 |",
    "| --- | --- | --- | --- | --- |",
    ...rows.length ? rows : ["| (\u65E0) | \u2014 | \u2014 | \u2014 | \u2014 |"],
    "",
    "<!-- agent-deck:published:start -->",
    "```json",
    JSON.stringify({ version, ...indexHash ? { index_hash: indexHash } : {}, audience: String(audience || ""), records: ordered }, null, 2),
    "```",
    "<!-- agent-deck:published:end -->",
    ""
  ].join("\n");
}
function appendPublishFrontmatter(mdText, { publishedFrom = "", contentHash = "", publishedAt = "" } = {}) {
  const lines = String(mdText || "").replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  if (fmEnd <= 1) return mdText;
  const insert = [
    ...publishedFrom ? [`published_from: ${publishedFrom}`] : [],
    ...contentHash ? [`content_hash: ${contentHash}`] : [],
    ...publishedAt ? [`published_at: ${publishedAt}`] : []
  ];
  const out = [...lines.slice(0, fmEnd - 1), ...insert, ...lines.slice(fmEnd - 1)];
  return out.join("\n").replace(/\n*$/, "\n");
}
function hashDeterministic(text) {
  return createHash4("sha256").update(String(text || ""), "utf8").digest("hex").slice(0, 12);
}
function matchesPublishedCopy(raw, id, record) {
  if (record.file_hash) return hashDeterministic(raw) === record.file_hash;
  if (record.source_type === "note") return hashDeterministic(raw) === record.content_hash;
  const fields = "published_from: " + id + "\ncontent_hash: " + record.content_hash + "\npublished_at: " + record.published_at + "\n";
  return raw.includes(fields) && hashDeterministic(raw.replace(fields, "")) === record.content_hash;
}
function readManifest(dir) {
  const file = path7.join(dir, MEMORY_PUBLISHED_FILE);
  const stat = fs6.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { records: {} };
  if (!stat.isFile()) throw new Error("\u5171\u4EAB\u6E05\u5355\u4E0D\u662F\u666E\u901A\u6587\u4EF6");
  const raw = fs6.readFileSync(file, "utf8");
  const manifest = parsePublishedManifest(raw);
  if (![1, 2].includes(manifest.version) || raw !== renderPublishedManifest(manifest.records, manifest)) {
    throw new Error("\u5171\u4EAB\u6E05\u5355\u5DF2\u4FEE\u6539\u6216\u65E0\u6CD5\u89E3\u6790\uFF0C\u5DF2\u505C\u6B62\u53D1\u5E03");
  }
  return manifest;
}
function loadPublishedEntries(dir) {
  const stat = fs6.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return [];
  const entries = [];
  for (const [id, record] of Object.entries(readManifest(dir).records)) {
    const name2 = record.file;
    if (record.source_type !== "memory" || !isMemoryEntryFile(name2) || /[\\/]/.test(name2)) continue;
    if (!fs6.lstatSync(path7.join(dir, name2), { throwIfNoEntry: false })?.isFile()) continue;
    const raw = readVaultFileStrict(dir, name2);
    if (!matchesPublishedCopy(raw, id, record) || isPrivateFrontmatter(raw)) continue;
    const parsed = parseMemoryFile(raw);
    if (parsed?.id !== id || parsed.scope !== "shared" || !isMemoryCurrent(parsed)) continue;
    entries.push({ ...parsed, name: name2.replace(/\.md$/i, ""), path: path7.join(dir, name2) });
  }
  return entries;
}
function assertSafeOutDir(vault, { targetDir = "", externalDir = "", configDir = "" } = {}) {
  const realVault = realPathSafe(vault);
  const realMemDir = resolveNearestRealPath(memoryDirOf(vault, { configDir }));
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const rawOut = externalDir ? path7.resolve(externalDir) : targetDir ? path7.resolve(targetDir) : sharedMemoryDirOf(vault, { configDir });
  const lst = fs6.lstatSync(rawOut, { throwIfNoEntry: false });
  if (lst && (lst.isSymbolicLink() || !lst.isDirectory())) {
    throw new Error(`\u5171\u4EAB\u8F93\u51FA\u76EE\u5F55\u4E0D\u80FD\u662F\u7B26\u53F7\u94FE\u63A5\u6216\u666E\u901A\u6587\u4EF6\uFF1A${rawOut}`);
  }
  const realOut = resolveNearestRealPath(rawOut);
  if (!realOut) {
    throw new Error(`\u5171\u4EAB\u8F93\u51FA\u76EE\u5F55\u89E3\u6790\u5931\u8D25\uFF1A${rawOut}`);
  }
  if (!externalDir && !isPathContainedIn(realVault, realOut, { caseInsensitive })) {
    throw new Error(`\u5E93\u5185\u5171\u4EAB\u76EE\u5F55\u4E0D\u80FD\u8D8A\u754C\u5230 Vault \u4E4B\u5916\uFF1A${rawOut}`);
  }
  if (isPathContainedIn(realMemDir, realOut, { caseInsensitive }) || isPathContainedIn(realOut, realMemDir, { caseInsensitive })) {
    throw new Error(`\u5171\u4EAB\u8F93\u51FA\u76EE\u5F55\u4E0D\u80FD\u4E0E\u79C1\u6709\u8BB0\u5FC6\u76EE\u5F55\u91CD\u5408\u6216\u4E92\u76F8\u5D4C\u5957\uFF1A${rawOut}`);
  }
  if (externalDir && isPathContainedIn(realVault, realOut, { caseInsensitive }) && isPathContainedIn(realOut, realVault, { caseInsensitive })) {
    throw new Error(`\u5916\u90E8\u5BFC\u51FA\u76EE\u5F55\u4E0D\u80FD\u76F4\u63A5\u6307\u5411 Vault \u6839\u76EE\u5F55\uFF1A${rawOut}`);
  }
  return rawOut;
}
function sanitizeExportRelPath(relPath) {
  return normalizeRelPath(relPath).split("/").filter((seg) => seg && seg !== "." && seg !== "..").map((seg) => guardWinReservedFilename(seg)).join("/");
}
function cleanUserNoteForExport(raw, linkCtx) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  const fenced = fencedLines(lines);
  const aiLines = aiGeneratedLineIndices(lines, { startLine: fmEnd, dataDir: linkCtx.dataDir });
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (aiLines.has(i)) continue;
    const cleaned = cleanUserNoteLine(lines[i], { inFence: fenced.has(i) });
    if (out.length && !cleaned.trim() && !out[out.length - 1].trim()) continue;
    out.push(cleaned);
  }
  const joined = out.join("\n").trimEnd() + "\n";
  return rewritePortableLinks(joined, linkCtx);
}
function sanitizeGraphLinks(list, linkCtx) {
  const out = [];
  for (const raw of list || []) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    const m = /^\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]$/.exec(clean);
    if (m) {
      if (linkCtx.isPrivateTarget(m[1])) continue;
      if (linkCtx.portable) {
        const dest = resolveSharedTarget(m[1], linkCtx.sharedTargetMap);
        if (dest) {
          let rel = path7.posix.relative(linkCtx.currentRelDir || ".", dest);
          if (!rel.startsWith(".")) rel = `./${rel}`;
          out.push(`[${m[3] || normalizeLinkName(m[1])}](${encodeRelMdHref(rel)})`);
          continue;
        }
        out.push(m[3] || normalizeLinkName(m[1]));
        continue;
      }
    }
    out.push(clean);
  }
  return out;
}
function renderSharedIndex({ memoryItems = [], noteItems = [], audience = "" } = {}) {
  const lines = [
    "# Agent Deck \u5171\u4EAB\u8BB0\u5FC6\u7D22\u5F15",
    "",
    "> \u7531 Agent Deck \u6309\u6761\u53D1\u5E03\u751F\u6210\uFF08\u53EA\u542B `scope: shared` \u4E14\u6709\u6548\u3001\u975E\u79C1\u5BC6\u6761\u76EE\uFF1B`audience` \u4EC5\u4F5C\u53D1\u5E03\u7B5B\u9009\uFF0C\u4E0D\u662F\u8BBF\u95EE\u63A7\u5236\uFF09\u3002",
    ...audience ? [`> \u5F53\u524D\u7B5B\u9009\u53D7\u4F17\uFF1A\`${audience}\``] : [],
    "",
    `## \u5171\u4EAB\u8BB0\u5FC6\uFF08${memoryItems.length} \u6761\uFF09`,
    ""
  ];
  if (!memoryItems.length) {
    lines.push("- \uFF08\u6682\u65E0\u5DF2\u53D1\u5E03\u5171\u4EAB\u8BB0\u5FC6\uFF09");
  } else {
    for (const item of memoryItems) {
      const aud = item.audience?.length ? ` \xB7 \u53D7\u4F17:${item.audience.join(",")}` : "";
      lines.push(`- [${item.title}](${encodeRelMdHref(`./${item.file}`)}) \xB7 \`${item.kind}\`${item.project ? ` \xB7 \u9879\u76EE:${item.project}` : ""}${aud}`);
    }
  }
  if (noteItems.length) {
    lines.push("", `## \u968F\u9644\u5171\u4EAB\u89C4\u8303\u4E0E\u7B14\u8BB0\uFF08${noteItems.length} \u7BC7\uFF09`, "");
    for (const n of noteItems) {
      lines.push(`- [${n.title}](${encodeRelMdHref(`./${n.file}`)})`);
    }
  }
  lines.push("");
  return lines.join("\n");
}
function planSharedMemoryPublish(vault, {
  targetDir = "",
  externalDir = "",
  audience = "",
  extraNotePaths = [],
  portable = true,
  configDir = "",
  nowIso = (/* @__PURE__ */ new Date()).toISOString()
} = {}) {
  const realVault = realPathSafe(vault);
  const outDir = assertSafeOutDir(vault, { targetDir, externalDir, configDir });
  const memDir = memoryDirOf(vault, { configDir });
  const relMemDir = normalizeRelPath(path7.relative(realVault, realPathSafe(memDir)));
  const excludedDirs = excludedDirsOf(vault, { configDir });
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const wantAudience = String(audience || "").trim().toLowerCase();
  const prevManifest = readManifest(outDir);
  const previous = new Map(Object.entries(prevManifest.records).map(([id, rec]) => [rec.file, { id, rec }]));
  const conflicts = /* @__PURE__ */ new Set();
  const writable = (rel) => {
    if (!rel || rel.split(/[\\/]/).some((part) => !part || part === "." || part === "..")) return false;
    const file = path7.join(outDir, rel);
    const stat = fs6.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return true;
    const owner = previous.get(rel);
    if (owner && stat.isFile() && matchesPublishedCopy(readVaultFileStrict(outDir, rel), owner.id, owner.rec)) return true;
    conflicts.add(rel);
    return false;
  };
  const skipped = [];
  const skippedPrivate = [];
  const selectedMemories = [];
  if (fs6.existsSync(memDir) && !fs6.lstatSync(memDir).isSymbolicLink()) {
    for (const name2 of fs6.readdirSync(memDir).sort()) {
      if (!isMemoryEntryFile(name2)) continue;
      const rel = relMemDir ? `${relMemDir}/${name2}` : name2;
      if (isPathExcluded(rel, excludedDirs, { caseInsensitive })) {
        skippedPrivate.push({ path: rel, reason: "excluded" });
        continue;
      }
      let raw = "";
      try {
        raw = readVaultFileStrict(vault, rel, { realVault });
      } catch {
        continue;
      }
      const parsed = parseMemoryFile(raw);
      if (!parsed) continue;
      if (parsed.scope !== "shared") continue;
      if (isPrivateFrontmatter(raw) || parsed.private) {
        skipped.push({ id: parsed.id, name: name2.replace(/\.md$/i, ""), reason: "private" });
        continue;
      }
      if (parsed.state !== "\u6709\u6548" || parsed.status === "deprecated" || parsed.status === "rejected") {
        skipped.push({ id: parsed.id, name: name2.replace(/\.md$/i, ""), reason: "inactive" });
        continue;
      }
      if (parsed.status === "proposed") {
        skipped.push({ id: parsed.id, name: name2.replace(/\.md$/i, ""), reason: "proposed" });
        continue;
      }
      if (!isMemoryCurrent(parsed, { includeStale: false, includeProposed: false })) {
        skipped.push({ id: parsed.id, name: name2.replace(/\.md$/i, ""), reason: "stale" });
        continue;
      }
      if (wantAudience && parsed.audience?.length && !parsed.audience.some((a) => a.toLowerCase() === wantAudience)) {
        skipped.push({ id: parsed.id, name: name2.replace(/\.md$/i, ""), reason: "audience" });
        continue;
      }
      if (!writable(name2)) continue;
      selectedMemories.push({ fileName: name2, relPath: rel, entry: parsed, raw });
    }
  }
  const dataDir = readPluginConfig(vault, { configDir }).dataDir;
  const selectedNotes = [];
  for (const rawNotePath of extraNotePaths || []) {
    const normRel = normalizeRelPath(rawNotePath);
    if (!normRel) continue;
    if (isPathExcluded(normRel, excludedDirs, { caseInsensitive })) {
      skippedPrivate.push({ path: normRel, reason: "excluded" });
      continue;
    }
    let raw = "";
    try {
      raw = readVaultFileStrict(vault, normRel, { realVault });
    } catch {
      skipped.push({ id: normRel, name: normRel, reason: "unreadable" });
      continue;
    }
    if (isPrivateFrontmatter(raw)) {
      skippedPrivate.push({ path: normRel, reason: "private" });
      continue;
    }
    const safeRel = sanitizeExportRelPath(normRel);
    const destRel = `notes/${safeRel}`;
    if (!writable(destRel)) continue;
    selectedNotes.push({
      id: `note:${normRel}`,
      sourceRel: normRel,
      destRel,
      title: normRel.replace(/\.md$/i, "").split("/").pop(),
      raw
    });
  }
  const sharedTargetMap = /* @__PURE__ */ new Map();
  for (const m of selectedMemories) {
    const stem = m.fileName.replace(/\.md$/i, "");
    const keys = [
      m.relPath,
      m.relPath.replace(/\.md$/i, ""),
      m.fileName,
      stem,
      m.entry.id,
      m.entry.title
    ];
    for (const k of keys) {
      const clean = normalizeRelPath(k).toLowerCase();
      if (clean && !sharedTargetMap.has(clean)) sharedTargetMap.set(clean, m.fileName);
    }
  }
  const baseCounts = /* @__PURE__ */ new Map();
  for (const n of selectedNotes) {
    const b = n.title.toLowerCase();
    baseCounts.set(b, (baseCounts.get(b) || 0) + 1);
  }
  for (const n of selectedNotes) {
    const fullLow = n.sourceRel.toLowerCase();
    sharedTargetMap.set(fullLow, n.destRel);
    sharedTargetMap.set(fullLow.replace(/\.md$/i, ""), n.destRel);
    const b = n.title.toLowerCase();
    if (baseCounts.get(b) === 1 && !sharedTargetMap.has(b)) sharedTargetMap.set(b, n.destRel);
  }
  const isPrivateTarget = buildPrivateTargetChecker(vault, { excludedDirs, configDir });
  let redactedSources = 0;
  const filesToWrite = [];
  const nextRecords = {};
  const added = [];
  const updated = [];
  const unchanged = [];
  const memoryIndexItems = [];
  const noteIndexItems = [];
  for (const m of selectedMemories) {
    const e = m.entry;
    const linkCtx = { sharedTargetMap, isPrivateTarget, currentRelDir: ".", portable };
    const rewrittenSources = [];
    for (const s of e.sources || []) {
      const r = sanitizeSharedSourceLine(s, linkCtx);
      if (r.redacted) redactedSources++;
      if (r.text) rewrittenSources.push(r.text);
    }
    const rewrittenSourceNotes = [];
    for (const sn of e.sourceNotes || []) {
      const r = sanitizeSharedSourceLine(sn, linkCtx);
      if (r.redacted) redactedSources++;
      if (r.text) rewrittenSourceNotes.push(r.text);
    }
    const safe = (value) => rewritePortableLinks(value || "", linkCtx);
    const rewrittenBody = rewritePortableLinks(e.text, linkCtx);
    const safeTitle = rewritePortableLinks(e.title || rewrittenBody.slice(0, 48), linkCtx);
    const baseMd = serializeMemoryFile({
      id: e.id,
      kind: e.kind,
      text: rewrittenBody,
      description: safe(e.description),
      state: e.state,
      status: e.status,
      statusAt: e.statusAt,
      date: e.date,
      eventDate: e.eventDate,
      sources: rewrittenSources,
      sourceNotes: rewrittenSourceNotes,
      concepts: sanitizeGraphLinks(e.concepts, linkCtx),
      extends: sanitizeGraphLinks(e.extends, linkCtx),
      projectLink: sanitizeGraphLinks(e.projectLink ? [e.projectLink] : [], linkCtx)[0] || "",
      conflictsWith: sanitizeGraphLinks(e.conflictsWith, linkCtx),
      supersedes: sanitizeGraphLinks(e.supersedes, linkCtx),
      supersededBy: sanitizeGraphLinks(e.supersededBy ? [e.supersededBy] : [], linkCtx)[0] || "",
      project: safe(e.project),
      appliesTo: safe(e.appliesTo),
      domain: safe(e.domain),
      tags: e.tags.map(safe),
      provenance: e.provenance,
      generatedBy: safe(e.generatedBy),
      verifiedRecords: e.verifiedRecords.map((r) => ({ ...r, by: safe(r.by) })),
      verified: e.verified,
      verifiedBy: safe(e.verifiedBy),
      verifiedAt: e.verifiedAt,
      alwaysInject: e.alwaysInject,
      verdict: e.verdict,
      validFrom: e.validFrom,
      validUntil: e.validUntil,
      staleAfter: e.staleAfter,
      private: false,
      scope: "shared",
      audience: e.audience.map(safe)
    });
    const contentHash = hashDeterministic(baseMd);
    const prev = prevManifest.records?.[e.id];
    const isUnchanged = Boolean(prev && prev.content_hash === contentHash && prev.file === m.fileName);
    const publishedAt = isUnchanged && prev.published_at ? prev.published_at : nowIso;
    const finalMd = appendPublishFrontmatter(baseMd, {
      publishedFrom: e.id,
      contentHash,
      publishedAt
    });
    nextRecords[e.id] = {
      file: m.fileName,
      file_hash: hashDeterministic(finalMd),
      content_hash: contentHash,
      published_at: publishedAt,
      kind: e.kind,
      title: safeTitle,
      source_type: "memory"
    };
    memoryIndexItems.push({
      id: e.id,
      title: safeTitle,
      file: m.fileName,
      kind: e.kind,
      project: safe(e.project),
      audience: e.audience || []
    });
    const destAbs = path7.join(outDir, m.fileName);
    const diskExists = fs6.existsSync(destAbs);
    if (!prev) {
      added.push({ id: e.id, file: m.fileName, title: safeTitle });
      filesToWrite.push({ rel: m.fileName, abs: destAbs, content: finalMd });
    } else if (!isUnchanged || !diskExists) {
      updated.push({ id: e.id, file: m.fileName, title: safeTitle });
      filesToWrite.push({ rel: m.fileName, abs: destAbs, content: finalMd });
    } else {
      unchanged.push({ id: e.id, file: m.fileName, title: safeTitle });
    }
  }
  for (const n of selectedNotes) {
    const linkCtx = {
      sharedTargetMap,
      isPrivateTarget,
      currentRelDir: path7.posix.dirname(n.destRel),
      portable
    };
    const finalNote = cleanUserNoteForExport(n.raw, { ...linkCtx, dataDir });
    const contentHash = hashDeterministic(finalNote);
    const prev = prevManifest.records?.[n.id];
    const isUnchanged = Boolean(prev && prev.content_hash === contentHash && prev.file === n.destRel);
    const publishedAt = isUnchanged && prev.published_at ? prev.published_at : nowIso;
    nextRecords[n.id] = {
      file: n.destRel,
      content_hash: contentHash,
      published_at: publishedAt,
      kind: "note",
      title: n.title,
      source_type: "note"
    };
    noteIndexItems.push({ id: n.id, title: n.title, file: n.destRel });
    const destAbs = path7.join(outDir, ...n.destRel.split("/"));
    const diskExists = fs6.existsSync(destAbs);
    if (!prev) {
      added.push({ id: n.id, file: n.destRel, title: n.title });
      filesToWrite.push({ rel: n.destRel, abs: destAbs, content: finalNote });
    } else if (!isUnchanged || !diskExists) {
      updated.push({ id: n.id, file: n.destRel, title: n.title });
      filesToWrite.push({ rel: n.destRel, abs: destAbs, content: finalNote });
    } else {
      unchanged.push({ id: n.id, file: n.destRel, title: n.title });
    }
  }
  const removed = [];
  const filesToDelete = [];
  const activeRelSet = new Set(Object.values(nextRecords).map((r) => r.file));
  for (const [id, prev] of Object.entries(prevManifest.records || {})) {
    const nextRec = nextRecords[id];
    if (!nextRec) {
      removed.push({ id, file: prev.file, title: prev.title || prev.file });
      if (prev.file && !activeRelSet.has(prev.file) && writable(prev.file)) {
        filesToDelete.push({ rel: prev.file, abs: path7.join(outDir, ...prev.file.split("/")) });
      }
    } else if (prev.file && prev.file !== nextRec.file && !activeRelSet.has(prev.file) && writable(prev.file)) {
      filesToDelete.push({ rel: prev.file, abs: path7.join(outDir, ...prev.file.split("/")) });
    }
  }
  const indexContent = renderSharedIndex({ memoryItems: memoryIndexItems, noteItems: noteIndexItems, audience });
  const indexFile = path7.join(outDir, MEMORY_INDEX_FILE);
  const indexStat = fs6.lstatSync(indexFile, { throwIfNoEntry: false });
  if (indexStat) {
    const raw = indexStat.isFile() ? fs6.readFileSync(indexFile, "utf8") : null;
    if (raw !== indexContent && (!raw || hashDeterministic(raw) !== prevManifest.indexHash)) conflicts.add(MEMORY_INDEX_FILE);
  }
  const manifestContent = renderPublishedManifest(nextRecords, { audience, indexHash: hashDeterministic(indexContent) });
  return {
    outDir,
    added,
    updated,
    unchanged,
    removed,
    skipped,
    skippedPrivate,
    redactedSources,
    filesToWrite,
    filesToDelete,
    indexContent,
    manifestContent,
    conflicts: [...conflicts],
    totalPublished: Object.keys(nextRecords).length
  };
}
function publishSharedMemory(vault, opts = {}) {
  const plan = planSharedMemoryPublish(vault, opts);
  const outDir = plan.outDir;
  const realVault = realPathSafe(vault);
  const outParent = resolveNearestRealPath(outDir);
  if (!opts.externalDir && !isPathContainedIn(realVault, outParent, { caseInsensitive: isCaseInsensitiveFs(realVault) })) {
    throw new Error(`\u5171\u4EAB\u76EE\u5F55\u8D8A\u754C\uFF1A${outDir}`);
  }
  fs6.mkdirSync(outDir, { recursive: true });
  const realOut = realPathSafe(outDir);
  let written = 0;
  let deleted = 0;
  const outCaseInsensitive = isCaseInsensitiveFs(realOut);
  const assertNoEscape = (absPath) => {
    if (!isPathContainedIn(realOut, resolveNearestRealPath(absPath), { caseInsensitive: outCaseInsensitive })) {
      throw new Error(`\u5171\u4EAB\u76EE\u5F55\u8D8A\u754C\uFF1A${absPath}`);
    }
    const targetDir = path7.dirname(absPath);
    const rel = path7.relative(outDir, targetDir);
    if (rel && (rel.startsWith("..") || path7.isAbsolute(rel))) {
      throw new Error(`\u5171\u4EAB\u76EE\u5F55\u8D8A\u754C\uFF1A${absPath}`);
    }
    if (rel) {
      let cur = realOut;
      for (const seg of rel.split(path7.sep).filter(Boolean)) {
        cur = path7.join(cur, seg);
        const segLst = fs6.lstatSync(cur, { throwIfNoEntry: false });
        if (segLst?.isSymbolicLink()) throw new Error(`\u62D2\u7EDD\u5199\u5165\u7B26\u53F7\u94FE\u63A5\u76EE\u5F55\uFF1A${cur}`);
      }
    }
  };
  const writeIfChanged = (absPath, content) => {
    assertNoEscape(absPath);
    const targetDir = path7.dirname(absPath);
    fs6.mkdirSync(targetDir, { recursive: true });
    const lst = fs6.lstatSync(absPath, { throwIfNoEntry: false });
    if (lst?.isSymbolicLink()) throw new Error(`\u62D2\u7EDD\u8986\u76D6\u7B26\u53F7\u94FE\u63A5\uFF1A${absPath}`);
    const prev = lst?.isFile() ? fs6.readFileSync(absPath, "utf8") : null;
    if (prev === content) return false;
    writeAtomicSync(absPath, content);
    written++;
    return true;
  };
  for (const f of plan.filesToWrite) {
    writeIfChanged(f.abs, f.content);
  }
  for (const d of plan.filesToDelete) {
    const lst = fs6.lstatSync(d.abs, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue;
    if (!isPathContainedIn(realOut, realPathSafe(d.abs), { caseInsensitive: isCaseInsensitiveFs(realOut) })) continue;
    fs6.unlinkSync(d.abs);
    deleted++;
  }
  if (!plan.conflicts.includes(MEMORY_INDEX_FILE)) writeIfChanged(path7.join(outDir, MEMORY_INDEX_FILE), plan.indexContent);
  writeIfChanged(path7.join(outDir, MEMORY_PUBLISHED_FILE), plan.manifestContent);
  return {
    ...plan,
    changed: written > 0 || deleted > 0,
    written,
    deleted
  };
}
function formatPublishPreview(plan) {
  if (!plan) return "\u65E0\u6CD5\u751F\u6210\u53D1\u5E03\u9884\u89C8\u3002";
  const lines = [
    `\u53D1\u5E03\u76EE\u6807\uFF1A${plan.outDir}`,
    `\u6458\u8981\uFF1A+\u65B0\u589E ${plan.added.length} \xB7 ~\u66F4\u65B0 ${plan.updated.length} \xB7 -\u64A4\u9500\u5220\u9664 ${plan.removed.length} \xB7 =\u672A\u53D8 ${plan.unchanged.length} \xB7 !\u8DF3\u8FC7 ${plan.skipped.length + plan.skippedPrivate.length}${plan.redactedSources ? ` \xB7 \u5DF2\u8131\u654F\u79C1\u5BC6\u6765\u6E90 ${plan.redactedSources} \u5904` : ""}`
  ];
  const pushList = (label, arr, fmt) => {
    if (!arr?.length) return;
    lines.push("", `${label}\uFF08${arr.length}\uFF09\uFF1A`);
    for (const item of arr.slice(0, 20)) lines.push(`- ${fmt(item)}`);
    if (arr.length > 20) lines.push(`- \u2026 \u53E6\u6709 ${arr.length - 20} \u6761`);
  };
  pushList("\u5DF2\u4FDD\u7559\u51B2\u7A81\u6587\u4EF6", plan.conflicts, (x) => x);
  pushList("\u65B0\u589E", plan.added, (x) => `${x.title || x.file} \u2192 ${x.file}`);
  pushList("\u66F4\u65B0", plan.updated, (x) => `${x.title || x.file} \u2192 ${x.file}`);
  pushList("\u64A4\u9500\u5220\u9664", plan.removed, (x) => `${x.title || x.file}\uFF08${x.file}\uFF09`);
  pushList("\u8DF3\u8FC7", [...plan.skipped, ...plan.skippedPrivate], (x) => `${x.name || x.path || x.id}\uFF08${x.reason}\uFF09`);
  return lines.join("\n");
}

// src/context-core/memory-ops.js
import fs7 from "node:fs";
import path8 from "node:path";
var MAX_OUTPUT = 6e3;
var DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
var LABEL_BY_KIND = MEMORY_KINDS;
var TRUST_ALIASES = {
  human: "human-reviewed",
  "human-reviewed": "human-reviewed",
  machine: "machine-confirmed",
  "machine-confirmed": "machine-confirmed",
  user: "user-authored",
  "user-authored": "user-authored",
  ai: "ai-derived",
  "ai-derived": "ai-derived"
};
var normProject = normalizeProjectKey;
var stripLink = (raw) => normalizeLinkName(raw);
var sourceLink = (raw) => (/^\[\[[^\]]+\]\]/.exec(String(raw || "").trim()) || [])[0] || "";
var linkTarget = (link) => String(link || "").replace(/^\[\[|\]\]$/g, "").split("#")[0].trim();
function parseMemory(content) {
  const parsed = parseMemoryFile(content);
  if (!parsed) return null;
  if (!parsed.sourceNotes?.length && parsed.sources?.length) {
    parsed.sourceNotes = parsed.sources.map(sourceLink).filter(Boolean);
  }
  return parsed;
}
function countArchivedMemories(vault, opts = {}) {
  const archiveDir = path8.join(memoryDirOf(vault, opts), MEMORY_ARCHIVE_SUBDIR);
  try {
    return fs7.readdirSync(archiveDir).filter((n) => /\.md$/i.test(n)).length;
  } catch {
    return 0;
  }
}
var MEM_CACHE2 = /* @__PURE__ */ new Map();
function clearMemoryCache() {
  MEM_CACHE2.clear();
}
function loadMemories(vault, { includeArchived = false, scope = "all", configDir = "", bypassCache = false } = {}) {
  const normScope = String(scope || "").trim().toLowerCase() === "shared" ? "shared" : "all";
  const dir = normScope === "shared" ? sharedMemoryDirOf(vault, { configDir }) : memoryDirOf(vault, { configDir });
  const realVault = realPathSafe(vault);
  const realDir = realPathSafe(dir);
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  if (!isPathContainedIn(realVault, realDir, { caseInsensitive })) {
    return { dir, entries: [] };
  }
  const relDir = normalizeRelPath(path8.relative(realVault, realDir));
  const excluded = excludedDirsOf(vault, { configDir });
  if (isPathExcluded(relDir, excluded, { caseInsensitive })) return { dir, entries: [] };
  if (normScope === "shared") return { dir, entries: projectMemoryRevisions(loadPublishedEntries(dir)) };
  let names = [];
  try {
    const dirLst = fs7.lstatSync(dir);
    if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return { dir, entries: [] };
    names = fs7.readdirSync(dir).filter(isMemoryEntryFile);
  } catch {
    return { dir, entries: [] };
  }
  const cacheKey = `${realVault}|${realDir}|${normScope}|${includeArchived ? 1 : 0}`;
  const prevCache = !bypassCache ? MEM_CACHE2.get(cacheKey)?.files : null;
  const nextFiles = /* @__PURE__ */ new Map();
  let cacheHits = 0;
  let cacheMisses = 0;
  const loadFolder = (folderAbs, folderRel, archived = false, fileNames = []) => {
    const out = [];
    for (const name2 of [...fileNames].sort()) {
      const abs = path8.join(folderAbs, name2);
      try {
        const lst = fs7.lstatSync(abs);
        if (lst.isSymbolicLink() || !lst.isFile()) continue;
        const relPath = folderRel ? `${folderRel}/${name2}` : name2;
        const raw = readVaultFileStrict(vault, relPath, { realVault });
        const cached = prevCache?.get(abs);
        if (cached?.raw === raw) {
          cacheHits++;
          nextFiles.set(abs, cached);
          out.push(cached.entry);
          continue;
        }
        cacheMisses++;
        if (isPrivateFrontmatter(raw)) continue;
        const parsed = parseMemory(raw);
        if (!parsed || parsed.private) continue;
        const entry = { ...parsed, name: name2.replace(/\.md$/i, ""), path: abs, ...archived ? { archived: true } : {} };
        nextFiles.set(abs, { raw, entry });
        out.push(entry);
      } catch {
      }
    }
    return out;
  };
  const entries = loadFolder(dir, relDir, false, names);
  if (includeArchived) {
    const archiveDir = path8.join(dir, MEMORY_ARCHIVE_SUBDIR);
    let archNames = [];
    try {
      const archLst = fs7.lstatSync(archiveDir);
      if (!archLst.isSymbolicLink() && archLst.isDirectory() && isPathContainedIn(realDir, realPathSafe(archiveDir), { caseInsensitive })) {
        archNames = fs7.readdirSync(archiveDir).filter((n) => /\.md$/i.test(n));
      }
    } catch {
      archNames = [];
    }
    if (archNames.length) {
      const archRel = relDir ? `${relDir}/${MEMORY_ARCHIVE_SUBDIR}` : MEMORY_ARCHIVE_SUBDIR;
      entries.push(...loadFolder(archiveDir, archRel, true, archNames));
    }
  }
  if (MEM_CACHE2.size >= 32 && !MEM_CACHE2.has(cacheKey)) MEM_CACHE2.clear();
  MEM_CACHE2.set(cacheKey, { files: nextFiles });
  return { dir, entries: projectMemoryRevisions(entries), cacheStats: { hits: cacheHits, misses: cacheMisses, total: cacheHits + cacheMisses } };
}
var visibleMemories = (entries, opts) => entries.filter((e) => isMemoryVisible(e, opts));
var activeMemories = (entries, opts) => entries.filter((e) => isMemoryCurrent(e, { ...opts, includeStale: true }));
function buildMemoryProfile(entries = [], {
  projectName = "",
  projectScopedDynamic = false,
  isCodeProject = null,
  maxStatic = 6,
  maxDynamic = 4,
  maxChars = 900,
  dynamicWindowDays = 14,
  hitStats = null,
  nowMs = Date.now()
} = {}) {
  return selectMemoryProfile(entries, {
    projectName,
    projectScopedDynamic,
    isCodeProject,
    maxStatic,
    maxDynamic,
    maxChars,
    dynamicWindowDays,
    hitStats,
    nowMs
  });
}
function formatProfile(profile = {}, { projectName = "", lang = "zh" } = {}) {
  const isEn = lang === "en";
  const t = (zh, en) => cx(lang, zh, en);
  const statics = Array.isArray(profile.staticEntries) ? profile.staticEntries : [];
  const dynamics = Array.isArray(profile.dynamicEntries) ? profile.dynamicEntries : [];
  const head = projectName ? t(`\u7528\u6237\u8BB0\u5FC6\u753B\u50CF\uFF08\u9879\u76EE\u4F5C\u7528\u57DF\uFF1A${projectName}\uFF09`, `User Memory Profile (project scope: ${projectName})`) : t("\u7528\u6237\u8BB0\u5FC6\u753B\u50CF", "User Memory Profile");
  if (!statics.length && !dynamics.length) {
    return `${head}
${t("\uFF08\u6682\u65E0\u5DF2\u6807\u8BB0 always_inject \u4E14\u5DF2\u786E\u8BA4\u7684\u5E38\u9A7B\u6761\u76EE\uFF0C\u4E14\u8FD1 14 \u5929\u6682\u65E0\u6D3B\u8DC3\u8BB0\u5FC6\uFF1B\u53EF\u5728\u8BB0\u5FC6\u5BA1\u9605\u6216 frontmatter \u6DFB\u52A0 always_inject: true\uFF09", "(No confirmed always_inject static entries and no active memories in the last 14 days; add always_inject: true in memory review or frontmatter.)")}`;
  }
  const rows = [head];
  if (statics.length) {
    rows.push("", t(`\u5E38\u9A7B\u504F\u597D\u4E0E\u539F\u5219\uFF08Static \xB7 ${statics.length} \u6761\uFF09\uFF1A`, `Static Preferences & Principles (${statics.length}):`));
    for (const e of statics) {
      const proj = e.project ? ` [${e.project}]` : "";
      const kindLbl = isEn ? e.kind || e.type : e.type || e.kind;
      rows.push(`- [${kindLbl}]${proj} ${e.text} (${e.id})`);
    }
  }
  if (dynamics.length) {
    rows.push("", t(`\u8FD1\u671F\u6D3B\u8DC3\u4E0A\u4E0B\u6587\uFF08Dynamic \xB7 \u8FD1 14 \u5929 \xB7 ${dynamics.length} \u6761\uFF09\uFF1A`, `Recent Active Context (last 14 days \xB7 ${dynamics.length}):`));
    for (const e of dynamics) {
      const proj = e.project ? ` [${e.project}]` : "";
      const kindLbl = isEn ? e.kind || e.type : e.type || e.kind;
      rows.push(`- ${e.date || ""} [${kindLbl}]${e.verified ? " \u2713" : ""}${proj} ${e.text} (${e.id})`);
    }
  }
  return rows.join("\n");
}
function searchMemories(entries, query, k = 5, { kind = "", project = "", domain = "", domainName = "", isCodeProject = null, verifiedOnly = false, includeStale = false, includeInactive = false, includeProposed = false, trust = "", aliasMap = null, excludeIds = null, hitStats = null, nowMs = Date.now(), automatic = false } = {}) {
  const { baseWanted: wanted, aliasWanted, aliasHits } = expandQueryWithAliases(query, aliasMap);
  if (!wanted.size && !aliasWanted.size) return [];
  const wantKind = KIND_BY_LABEL[kind] || kind;
  const wantProj = normProject(project);
  const wantDomain = memoryDomainKey(domain);
  const wantTrust = TRUST_ALIASES[String(trust || "").trim().toLowerCase()] || "";
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const pool = entries.filter((e) => {
    if (!isMemoryCurrent(e, { includeProposed, includeInactive, includeStale, nowMs }) || excluded.has(e.id)) return false;
    if (wantKind && e.kind !== wantKind) return false;
    if (wantDomain && memoryDomainKey(e.domain) !== wantDomain) return false;
    if (verifiedOnly && !e.verified) return false;
    if (wantTrust && (e.trust || deriveTrustLevel(e)) !== wantTrust) return false;
    if ((automatic || wantProj) && !memoryInProject(e, project)) return false;
    return true;
  });
  if (!pool.length) return [];
  const idf = pool.length >= 6 ? computeIdfMap(pool) : null;
  const singleTokenQuery = wanted.size === 1;
  const shortCjkQuery = wanted.size <= 2 && [...wanted].every((w) => /^[\u4e00-\u9fff]{2}$/.test(w));
  const allowSingleToken = singleTokenQuery || shortCjkQuery;
  const lowQuery = String(query || "").toLowerCase();
  const scopeTerms = wantProj ? projectScopeTerms(project) : null;
  const hasTaskTokens = Boolean(scopeTerms?.size && [...wanted].some((w) => !scopeTerms.has(w)));
  const graphHits = /* @__PURE__ */ new Map();
  for (const entry of pool) {
    const entryConceptLabels = [
      ...(entry.concepts || []).map(stripLink),
      ...entry.projectLink ? [stripLink(entry.projectLink)] : []
    ].filter(Boolean);
    const conceptMatch = entryConceptLabels.find((c) => {
      if (hasTaskTokens && (normProject(c) === wantProj || scopeTerms?.has(c.toLowerCase()))) return false;
      const lc = c.toLowerCase();
      return lc.length >= 2 && (/^[a-z0-9_.-]+$/.test(lc) ? new RegExp(`(?:^|[^a-z0-9])${lc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(lowQuery) : lowQuery.includes(lc));
    });
    if (conceptMatch) graphHits.set(entry.id, { hop: 1, explicitRef: true, bonus: 3, via: conceptMatch });
  }
  const score = (entry) => {
    const detail = scoreMemoryEntry(entry, wanted, {
      idf,
      projectName: project,
      domainName,
      isCodeProject,
      nowMs,
      includeStale,
      includeInactive,
      includeProposed,
      allowSingleToken,
      universalPenalty: Boolean(wantProj),
      aliasWanted,
      aliasHits,
      hitStats,
      graphHit: graphHits.get(entry.id)
    });
    return { entry, why: detail.why, score: detail.score };
  };
  const rank = (a, b) => b.score - a.score || effectiveMemoryDate(b.entry).localeCompare(effectiveMemoryDate(a.entry)) || String(a.entry.name || a.entry.id).localeCompare(String(b.entry.name || b.entry.id));
  const limit = Math.max(1, Math.min(20, Number(k) || 5));
  const seeds = pool.map(score).filter((hit) => hit.score > 0).sort(rank).slice(0, limit);
  const before = graphHits.size;
  expandExtendsMemories(pool, graphHits, { seedEntryIds: seeds.map(({ entry }) => entry.id), limit: 4 });
  const ranked = graphHits.size > before ? pool.map(score).filter((hit) => hit.score > 0).sort(rank) : seeds;
  return ranked.slice(0, limit).map(({ entry, why }) => ({ entry, why }));
}
var inDateRange = (entry, { since = "", until = "" } = {}) => {
  if (!since && !until) return true;
  const day = effectiveMemoryDate(entry);
  if (!day) return false;
  if (since && day < since) return false;
  if (until && day > until) return false;
  return true;
};
var conceptsOfEntry = (e) => [...new Set([...(e?.concepts || []).map(stripLink), ...e?.projectLink ? [stripLink(e.projectLink)] : []].filter(Boolean))];
var sourceTargetsOfEntry = (e) => [...new Set((e?.sourceNotes?.length ? e.sourceNotes : (e?.sources || []).map(sourceLink)).map(linkTarget).filter(Boolean))];
function buildIndexes(entries = []) {
  const byId = /* @__PURE__ */ new Map();
  const byName = /* @__PURE__ */ new Map();
  const supersededBy = /* @__PURE__ */ new Map();
  const extendedBy = /* @__PURE__ */ new Map();
  const byConcept = /* @__PURE__ */ new Map();
  const byConceptNorm = /* @__PURE__ */ new Map();
  const bySourceNote = /* @__PURE__ */ new Map();
  const addBucket = (map, key, item) => {
    if (!key) return;
    let bucket = map.get(key);
    if (!bucket) {
      bucket = [];
      map.set(key, bucket);
    }
    if (!bucket.includes(item)) bucket.push(item);
  };
  const resolveRef = (raw) => {
    const clean = stripLink(raw);
    if (!clean) return null;
    if (MEMORY_ID_RE.test(clean) && byId.has(clean)) return byId.get(clean);
    const base = clean.split(/[\\/]/).pop();
    return byId.get(clean) || byName.get(base) || null;
  };
  for (const e of entries) {
    if (!e) continue;
    if (e.id) byId.set(e.id, e);
    if (e.name) byName.set(e.name, e);
    for (const c of conceptsOfEntry(e)) {
      addBucket(byConcept, c, e);
      addBucket(byConceptNorm, normProject(c), e);
    }
    for (const src of sourceTargetsOfEntry(e)) {
      addBucket(bySourceNote, src, e);
    }
  }
  const addSupersededBy = (oldKey, cur) => {
    if (!oldKey || !cur) return;
    if (!supersededBy.has(oldKey)) supersededBy.set(oldKey, []);
    if (!supersededBy.get(oldKey).includes(cur)) supersededBy.get(oldKey).push(cur);
  };
  for (const e of entries) {
    for (const old of e.supersedes || []) {
      const target = resolveRef(old);
      if (target) {
        addSupersededBy(target.id, e);
        addSupersededBy(target.name, e);
      } else {
        addSupersededBy(old, e);
      }
    }
    if (e.id && e.supersededBy) {
      const repl = resolveRef(e.supersededBy);
      if (repl) {
        addSupersededBy(e.id, repl);
        if (e.name) addSupersededBy(e.name, repl);
      }
    }
    for (const ext of e.extends || []) {
      const parent = resolveRef(ext);
      if (parent) {
        addBucket(extendedBy, parent.id, e);
        addBucket(extendedBy, parent.name, e);
      } else {
        addBucket(extendedBy, ext, e);
      }
    }
  }
  return { byId, byName, resolveRef, supersededBy, extendedBy, byConcept, byConceptNorm, bySourceNote };
}
function notePathOf(vault, target) {
  const rel = String(target || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!vault || !rel || rel.split("/").includes("..")) return "";
  const excluded = excludedDirsOf(vault);
  const realVault = realPathSafe(vault);
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const candidates = rel.toLowerCase().endsWith(".md") ? [rel] : [`${rel}.md`, rel];
  for (const candidate of candidates) {
    if (isPathExcluded(candidate, excluded, { caseInsensitive })) return "";
    try {
      const raw = readVaultFileStrict(vault, candidate, { realVault });
      if (isPrivateFrontmatter(raw)) return "";
      return path8.join(realVault, ...candidate.split("/").filter(Boolean));
    } catch {
    }
  }
  return "";
}
function neighborsOf(entries = [], entry = null, { vault = "", limit = 2, indexes = null, includeProposed = false } = {}) {
  if (!entry) return { coConcept: [], coCitation: [], notes: [] };
  const allowed = new Set(entries);
  const idx = indexes || buildIndexes(entries);
  const mineConcepts = new Set(conceptsOfEntry(entry));
  const coConceptMap = /* @__PURE__ */ new Map();
  for (const c of mineConcepts) {
    for (const other of idx.byConcept.get(c) || []) {
      if (other === entry || other.name === entry.name || !allowed.has(other)) continue;
      if (!includeProposed && isProposedMemory(other)) continue;
      let shared = coConceptMap.get(other);
      if (!shared) {
        shared = [];
        coConceptMap.set(other, shared);
      }
      if (!shared.includes(c)) shared.push(c);
    }
  }
  const coConcept = [...coConceptMap.entries()].map(([other, shared]) => ({ entry: other, shared })).sort((a, b) => b.shared.length - a.shared.length || String(b.entry.date).localeCompare(String(a.entry.date))).slice(0, limit);
  const mine = new Set(sourceTargetsOfEntry(entry));
  const coCitationMap = /* @__PURE__ */ new Map();
  for (const src of mine) {
    for (const other of idx.bySourceNote.get(src) || []) {
      if (other === entry || other.name === entry.name || !allowed.has(other)) continue;
      if (!includeProposed && isProposedMemory(other)) continue;
      let shared = coCitationMap.get(other);
      if (!shared) {
        shared = [];
        coCitationMap.set(other, shared);
      }
      if (!shared.includes(src)) shared.push(src);
    }
  }
  const coCitation = [...coCitationMap.entries()].map(([other, shared]) => ({ entry: other, shared })).sort((a, b) => b.shared.length - a.shared.length || String(b.entry.date).localeCompare(String(a.entry.date))).slice(0, limit);
  const notes = [...mine].map((t) => notePathOf(vault, t)).filter(Boolean).slice(0, limit);
  const extendsParents = (entry.extends || []).map((raw) => idx.resolveRef(raw)).filter((parent) => parent && allowed.has(parent) && (includeProposed || !isProposedMemory(parent))).slice(0, limit);
  const extendedByChildren = (idx.extendedBy?.get(entry.id) || idx.extendedBy?.get(entry.name) || []).filter((child) => child && allowed.has(child) && (includeProposed || !isProposedMemory(child))).slice(0, limit);
  return { coConcept, coCitation, extendsParents, extendedByChildren, notes };
}
function graphOf(entries = [], ref = "", { vault = "", depth = 2, includeProposed = false } = {}) {
  const clean = stripLink(ref);
  if (!clean) return null;
  const visibleEntries = visibleMemories(entries, { includeProposed });
  const activePool = activeMemories(visibleEntries, { includeProposed });
  const indexes = buildIndexes(visibleEntries);
  const activeIdx = buildIndexes(activePool);
  const seedEntry = indexes.resolveRef(clean) || visibleEntries.find((e) => e.name === clean) || null;
  if (seedEntry) {
    const near = neighborsOf(activePool, seedEntry, { vault, limit: 6, indexes: activeIdx, includeProposed });
    const seedConcepts = conceptsOfEntry(seedEntry);
    const seedConceptSet = new Set(seedConcepts);
    const hop22 = [];
    if (depth >= 2 && seedConcepts.length) {
      const seenNames = /* @__PURE__ */ new Set([
        seedEntry.name,
        ...near.coConcept.map((x) => x.entry.name),
        ...near.extendsParents.map((x) => x.name),
        ...near.extendedByChildren.map((x) => x.name)
      ]);
      for (const c of near.coConcept) {
        for (const cName of conceptsOfEntry(c.entry)) {
          if (seedConceptSet.has(cName)) continue;
          for (const other of activeIdx.byConcept.get(cName) || []) {
            if (seenNames.has(other.name)) continue;
            seenNames.add(other.name);
            hop22.push({ entry: other, via: `${c.shared[0]} \u2192 ${cName}` });
            if (hop22.length >= 6) break;
          }
          if (hop22.length >= 6) break;
        }
        if (hop22.length >= 6) break;
      }
    }
    return {
      mode: "memory",
      target: seedEntry,
      concepts: seedConcepts,
      supersedes: (seedEntry.supersedes || []).map((id) => indexes.resolveRef(id) || id),
      supersededBy: indexes.supersededBy.get(seedEntry.id) || indexes.supersededBy.get(seedEntry.name) || [],
      extendsList: (seedEntry.extends || []).map((id) => indexes.resolveRef(id) || id),
      extendedBy: activeIdx.extendedBy.get(seedEntry.id) || activeIdx.extendedBy.get(seedEntry.name) || [],
      conflicts: (seedEntry.conflictsWith || []).map((c) => indexes.resolveRef(c) || c),
      near,
      hop2: hop22
    };
  }
  const want = normProject(clean);
  const hop1 = (activeIdx.byConceptNorm.get(want) || []).slice();
  if (!hop1.length) return { mode: "concept", concept: clean, hop1: [], hop2: [], notePath: notePathOf(vault, clean) };
  const hop2 = [];
  if (depth >= 2) {
    const seen = new Set(hop1.map((e) => e.name));
    const bridgeConcepts = /* @__PURE__ */ new Set();
    for (const e of hop1) for (const c of conceptsOfEntry(e)) if (normProject(c) !== want) bridgeConcepts.add(c);
    for (const bc of bridgeConcepts) {
      for (const e of activeIdx.byConcept.get(bc) || []) {
        if (seen.has(e.name)) continue;
        seen.add(e.name);
        hop2.push({ entry: e, via: `${clean} \u2192 ${bc}` });
        if (hop2.length >= 6) break;
      }
      if (hop2.length >= 6) break;
    }
  }
  return { mode: "concept", concept: clean, hop1, hop2, notePath: notePathOf(vault, clean) };
}
function formatGraph(g) {
  if (!g) return "\u7F3A\u5C11\u67E5\u8BE2\u76EE\u6807\uFF08\u8BB0\u5FC6\u6587\u4EF6\u540D\u3001id \u6216\u6982\u5FF5\u540D\uFF09";
  if (g.mode === "concept") {
    if (!g.hop1.length) return `\u56FE\u8C31\u4E2D\u6682\u65E0\u8FDE\u63A5\u5230\u300C${g.concept}\u300D\u7684\u8BB0\u5FC6${g.notePath ? `\uFF08\u6982\u5FF5\u6587\u4EF6\uFF1A${g.notePath}\uFF09` : ""}\u3002`;
    const rows2 = [`\u6982\u5FF5\u56FE\u8C31\uFF1A[[${g.concept}]]${g.notePath ? `\uFF08${g.notePath}\uFF09` : ""}`];
    rows2.push(`\u4E00\u8DF3\u5173\u8054\u8BB0\u5FC6\uFF08${g.hop1.length} \u6761\uFF09\uFF1A`);
    for (const e2 of g.hop1.slice(0, 10)) rows2.push(`- [[${e2.name}]] [${e2.type || e2.kind}] ${e2.text}`);
    if (g.hop2.length) {
      rows2.push(`\u4E8C\u8DF3\u6269\u5C55\u8BB0\u5FC6\uFF08${g.hop2.length} \u6761\uFF09\uFF1A`);
      for (const item of g.hop2) rows2.push(`- [[${item.entry.name}]]\uFF08\u7ECF\u7531 ${item.via}\uFF09${item.entry.text}`);
    }
    return rows2.join("\n");
  }
  const e = g.target;
  const rows = [`\u8BB0\u5FC6\u56FE\u8C31\uFF1A[[${e.name}]] [${e.type || e.kind}] ${e.text}`];
  if (g.concepts.length) rows.push(`\u6982\u5FF5\u951A\u70B9\uFF1A${g.concepts.map((c) => `[[${c}]]`).join("\u3001")}`);
  if (e.projectLink) rows.push(`\u9879\u76EE\u8282\u70B9\uFF1A${e.projectLink}`);
  if (g.supersedes.length) rows.push(`\u53D6\u4EE3\uFF1A${g.supersedes.map((x) => typeof x === "string" ? x : `[[${x.name}]]`).join("\u3001")}`);
  if (g.supersededBy.length) rows.push(`\u5DF2\u88AB\u53D6\u4EE3\uFF1A${g.supersededBy.map((x) => `[[${x.name}]]`).join("\u3001")}`);
  if (g.extendsList?.length) rows.push(`\u5EF6\u4F38\u81EA\uFF1A${g.extendsList.map((x) => typeof x === "string" ? x : `[[${x.name}]]\uFF1A${x.text}`).join("\uFF1B")}`);
  if (g.extendedBy?.length) rows.push(`\u8865\u5145\u7EC6\u5219\uFF1A${g.extendedBy.map((x) => `[[${x.name}]]\uFF1A${x.text}`).join("\uFF1B")}`);
  if (g.conflicts.length) rows.push(`\u51B2\u7A81\u8FB9\uFF1A${g.conflicts.map((x) => typeof x === "string" ? x : `[[${x.name}]]`).join("\u3001")}`);
  if (g.near.coConcept.length) {
    rows.push("\u540C\u6982\u5FF5\u8BB0\u5FC6\uFF081 \u8DF3\uFF09\uFF1A");
    for (const c of g.near.coConcept) rows.push(`- [[${c.entry.name}]]\uFF08\u5171\u4EAB ${c.shared.map((s) => `[[${s}]]`).join("\u3001")}\uFF09\uFF1A${c.entry.text}`);
  }
  if (g.near.coCitation.length) {
    rows.push("\u540C\u6E90\u8BB0\u5FC6\uFF081 \u8DF3\uFF09\uFF1A");
    for (const c of g.near.coCitation) rows.push(`- [[${c.entry.name}]]\uFF08\u540C\u5F15 ${c.shared[0]}\uFF09\uFF1A${c.entry.text}`);
  }
  if (g.hop2.length) {
    rows.push("\u4E8C\u8DF3\u6269\u6563\u8BB0\u5FC6\uFF1A");
    for (const item of g.hop2) rows.push(`- [[${item.entry.name}]]\uFF08\u7ECF\u7531 ${item.via}\uFF09\uFF1A${item.entry.text}`);
  }
  if (g.near.notes.length) rows.push(`\u539F\u6587\u7B14\u8BB0\uFF1A${g.near.notes.join("\u3001")}`);
  return rows.join("\n");
}
function recentMemories(entries, n = 10, { kind = "", project = "", verifiedOnly = false, includeStale = true, includeProposed = false, trust = "", nowMs = Date.now() } = {}) {
  const wantKind = KIND_BY_LABEL[kind] || kind;
  const wantProj = normProject(project);
  const wantTrust = TRUST_ALIASES[String(trust || "").trim().toLowerCase()] || "";
  return [...entries].filter((e) => {
    if (!isMemoryVisible(e, { includeProposed })) return false;
    if (wantKind && e.kind !== wantKind) return false;
    if (verifiedOnly && !e.verified) return false;
    if (wantTrust && (e.trust || deriveTrustLevel(e)) !== wantTrust) return false;
    if (!includeStale && isMemoryStale(e, nowMs)) return false;
    if (wantProj && memoryProjectKey(e) !== wantProj) return false;
    return true;
  }).sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.name.localeCompare(b.name)).slice(0, Math.max(1, n));
}
function findMemory(entries, dir, ref, { includeProposed = false } = {}) {
  entries = visibleMemories(entries, { includeProposed });
  const raw = String(ref || "").trim().replace(/\\/g, "/");
  if (!raw) return null;
  if (MEMORY_ID_RE.test(raw)) {
    const byId = entries.find((e) => e.id === raw);
    if (byId) return byId;
  }
  const want = raw.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim().replace(/\.md$/i, "");
  if (!want || want.split("/").includes("..")) return null;
  const caseInsensitive = isCaseInsensitiveFs(dir);
  const key = (s) => caseInsensitive ? s.toLowerCase() : s;
  const dirNorm = key(String(dir || "").replace(/\\/g, "/").replace(/\/+$/, ""));
  let relWant = want;
  const segs = want.split("/").filter(Boolean);
  for (let i = segs.length - 1; i >= 1; i--) {
    const prefix = key(segs.slice(0, i).join("/"));
    if (dirNorm.endsWith(`/${prefix}`) || dirNorm === prefix) {
      relWant = segs.slice(i).join("/");
      break;
    }
  }
  const abs = path8.resolve(dir, `${relWant}.md`);
  const absArchive = path8.resolve(dir, MEMORY_ARCHIVE_SUBDIR, `${path8.basename(relWant)}.md`);
  const insideMain = key(abs) === key(path8.resolve(dir, path8.basename(abs)));
  const insideArchive = key(abs) === key(absArchive);
  if (!insideMain && !insideArchive) return null;
  const exact = entries.find((e) => key(path8.resolve(e.path).replace(/\.md$/i, ".md")) === key(abs));
  if (exact) return exact;
  if (relWant.includes("/")) return null;
  return entries.find((e) => key(e.name) === key(path8.basename(relWant))) || null;
}
var formatEntry = (entry, why = [], extra = {}) => {
  const tLevel = entry.trust || deriveTrustLevel(entry);
  const staleBadge = isMemoryStale(entry) ? " [\u5DF2\u8FC7\u590D\u6838\u671F]" : "";
  const archBadge = entry.archived ? " [\u5DF2\u5F52\u6863]" : "";
  const verifiedBadge = tLevel === "human-reviewed" ? entry.alwaysInject ? " \u2713 [\u5E38\u9A7B]" : " \u2713" : tLevel === "machine-confirmed" ? " [\u673A\u5668\u6838\u9A8C]" : tLevel === "ai-derived" ? " [AI\u63D0\u70BC\xB7\u672A\u786E\u8BA4]" : "";
  const projBadge = entry.project ? ` [${entry.project}]` : "";
  const rows = [
    `${entry.date || "\u65E0\u65E5\u671F"}${entry.eventDate && entry.eventDate !== entry.date ? `\uFF08\u53D1\u751F ${entry.eventDate}\uFF09` : ""} [${entry.type || entry.kind}]${projBadge}${verifiedBadge}${staleBadge}${archBadge} ${entry.text}`,
    `   ${entry.id ? `ID\uFF1A${entry.id}  ` : ""}\u6587\u4EF6\uFF1A${entry.path}`
  ];
  if (entry.description) rows.push(`   \u63CF\u8FF0\uFF1A${entry.description}`);
  if (entry.concepts?.length) rows.push(`   \u6982\u5FF5\uFF1A${entry.concepts.join("\u3001")}`);
  if (entry.projectLink) rows.push(`   \u9879\u76EE\u94FE\uFF1A${entry.projectLink}`);
  if (entry.conflictsWith?.length) rows.push(`   \u51B2\u7A81\uFF1A${entry.conflictsWith.join("\u3001")}`);
  if (why.length) rows.push(`   \u547D\u4E2D\uFF1A${why.join("\u3001")}`);
  const links = entry.sources.map(sourceLink).filter(Boolean);
  if (links.length) rows.push(`   \u6765\u6E90\uFF1A${links.join("\u3001")}`);
  const replaced = (extra.supersedes || []).map((old) => typeof old === "string" ? old : `[[${old.name}]]\uFF08${old.date || "\u65E0\u65E5\u671F"}\uFF09`);
  if (replaced.length) rows.push(`   \u53D6\u4EE3\uFF1A${replaced.join("\u3001")}`);
  const supersededBy = (extra.supersededBy || []).map((cur) => `[[${cur.name}]]\uFF08${cur.date || "\u65E0\u65E5\u671F"}\uFF09`);
  if (!supersededBy.length && entry.supersededBy) supersededBy.push(entry.supersededBy);
  if (supersededBy.length) rows.push(`   \u5DF2\u88AB\u53D6\u4EE3\uFF1A${supersededBy.join("\u3001")}`);
  const extendsList = (extra.extendsList || entry.extends || []).map((p) => typeof p === "string" ? p : `[[${p.name}]]`);
  if (extendsList.length) rows.push(`   \u5EF6\u4F38\u81EA\uFF1A${extendsList.join("\u3001")}`);
  const extendedBy = (extra.extendedBy || []).map((c) => `[[${c.name}]]`);
  if (extendedBy.length) rows.push(`   \u8865\u5145\u7EC6\u5219\uFF1A${extendedBy.join("\u3001")}`);
  const near = extra.neighbors || {};
  const nearBits = [];
  for (const c of near.coConcept || []) nearBits.push(`\u540C\u6982\u5FF5 [[${c.entry.name}]]\uFF08${c.shared.join("\u3001")}\uFF09`);
  for (const c of near.coCitation || []) nearBits.push(`\u540C\u6E90 [[${c.entry.name}]]${c.shared?.length ? `\uFF08\u540C\u5F15 ${c.shared[0]}\uFF09` : ""}`);
  for (const p of near.extendsParents || []) nearBits.push(`\u5EF6\u4F38\u81EA [[${p.name}]]`);
  for (const ch of near.extendedByChildren || []) nearBits.push(`\u8865\u5145\u7EC6\u5219 [[${ch.name}]]`);
  for (const note of near.notes || []) nearBits.push(`\u539F\u6587 ${note}`);
  if (nearBits.length) rows.push(`   \u90BB\u63A5\uFF1A${nearBits.join("\uFF1B")}`);
  if (extra.sourceExcerpt) rows.push(`   \u539F\u6587\u6458\u5F55\uFF1A${extra.sourceExcerpt}`);
  return rows.join("\n");
};
function formatRead(entry, { verification = "" } = {}) {
  const tLevel = entry.trust || deriveTrustLevel(entry);
  const rows = [
    `\u8BB0\u5FC6\uFF1A${entry.text}`,
    `\u6587\u4EF6\uFF1A${entry.path}`,
    `\u7C7B\u578B\uFF1A${entry.type || entry.kind}  \u72B6\u6001\uFF1A${entry.state}\uFF08${entry.status || STATE_TO_STATUS[entry.state] || "active"}\uFF09  \u53EF\u4FE1\u5EA6\uFF1A${tLevel}  \u65E5\u671F\uFF1A${entry.date || "\u65E0"}${entry.eventDate ? `  \u53D1\u751F\u65E5\u671F\uFF1A${entry.eventDate}` : ""}${entry.project ? `  \u9879\u76EE\uFF1A${entry.project}` : ""}${entry.verified ? "  \u5DF2\u9A8C\u8BC1" : tLevel === "machine-confirmed" ? "  \u673A\u5668\u6838\u9A8C" : ""}${entry.alwaysInject ? "  \u5E38\u9A7B\u753B\u50CF" : ""}`
  ];
  if (entry.description) rows.push(`\u63CF\u8FF0\uFF1A${entry.description}`);
  if (entry.tags?.length) rows.push(`\u6807\u7B7E\uFF1A${entry.tags.join("\u3001")}`);
  if (entry.staleAfter || entry.validUntil) rows.push(`\u590D\u6838\u622A\u6B62\uFF1A${entry.staleAfter || entry.validUntil}`);
  if (entry.supersedes.length) rows.push(`\u66FF\u4EE3\uFF1A${entry.supersedes.join("\uFF1B")}`);
  if (entry.supersededBy) rows.push(`\u88AB\u53D6\u4EE3\uFF1A${entry.supersededBy}`);
  if (entry.extends?.length) rows.push(`\u5EF6\u4F38\u81EA\uFF1A${entry.extends.join("\uFF1B")}`);
  if (entry.conflictsWith?.length) rows.push(`\u51B2\u7A81\uFF1A${entry.conflictsWith.join("\u3001")}`);
  const links = entry.sources.map(sourceLink).filter(Boolean);
  if (links.length) rows.push("\u6765\u6E90\uFF1A", ...links.map((l) => `- ${l}`));
  if (entry.footnotes?.length) rows.push("\u811A\u6CE8\uFF1A", ...entry.footnotes.map((fn) => `- [^${fn.id}]: ${fn.raw}`));
  rows.push("\u6B63\u6587\uFF1A", entry.text);
  if (entry.evidence.length) rows.push("\u8BC1\u636E\uFF1A", ...entry.evidence.map((e) => `- ${e}`));
  if (verification) rows.push(`\u8BC1\u636E\u6838\u9A8C\uFF1A${verification}`);
  return rows.join("\n");
}
function withBudget(blocks, maxOutput = MAX_OUTPUT) {
  const out = [];
  let size = 0;
  for (let i = 0; i < blocks.length; i++) {
    if (size + blocks[i].length + 1 > maxOutput) {
      out.push(`\uFF08\u5DF2\u7701\u7565 ${blocks.length - i} \u6761\uFF0C\u7528 --k \u7F29\u5C0F\u8303\u56F4\u6216\u76F4\u63A5 read \u5177\u4F53\u6587\u4EF6\uFF09`);
      return out.join("\n");
    }
    out.push(blocks[i]);
    size += blocks[i].length + 1;
  }
  return out.join("\n");
}
function formatIndex(entries = [], { kind = "", project = "", limit = 30, lang = "zh" } = {}) {
  const isEn = lang === "en";
  const t = (zh, en) => cx(lang, zh, en);
  const wantKind = KIND_BY_LABEL[kind] || kind;
  const wantProj = normProject(project);
  const filtered = activeMemories(entries).filter((e) => {
    if (wantKind && e.kind !== wantKind) return false;
    if (wantProj && memoryProjectKey(e) !== wantProj) return false;
    return true;
  });
  const byKind = { lesson: 0, preference: 0, fact: 0, pattern: 0 };
  const projects = /* @__PURE__ */ new Map();
  const conceptCounts = /* @__PURE__ */ new Map();
  let verified = 0;
  for (const e of filtered) {
    if (Object.hasOwn(byKind, e.kind)) byKind[e.kind]++;
    if (e.verified) verified++;
    if (e.project) projects.set(e.project, (projects.get(e.project) || 0) + 1);
    const seenConcept = /* @__PURE__ */ new Set();
    for (const raw of [...e.concepts || [], ...e.projectLink ? [e.projectLink] : []]) {
      const name2 = stripLink(raw);
      const lk = name2.toLowerCase();
      if (!name2 || seenConcept.has(lk)) continue;
      seenConcept.add(lk);
      conceptCounts.set(name2, (conceptCounts.get(name2) || 0) + 1);
    }
  }
  const head = [
    t(`\u5171 ${filtered.length} \u6761\u6709\u6548\u8BB0\u5FC6\uFF08\u5DF2\u786E\u8BA4 ${verified} \u6761\uFF09`, `${filtered.length} active memories (${verified} verified)`),
    t(
      `\u5206\u5E03\uFF1A\u9879\u76EE\u7ECF\u9A8C ${byKind.lesson} \xB7 \u504F\u597D ${byKind.preference} \xB7 \u4E8B\u5B9E ${byKind.fact} \xB7 \u5F85\u9A8C\u8BC1\u89C4\u5F8B ${byKind.pattern}`,
      `By kind: lesson ${byKind.lesson} \xB7 preference ${byKind.preference} \xB7 fact ${byKind.fact} \xB7 pattern ${byKind.pattern}`
    )
  ];
  if (projects.size) {
    head.push(t(
      `\u9879\u76EE\uFF1A${[...projects.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([p, c]) => `${p}(${c})`).join("\u3001")}`,
      `Projects: ${[...projects.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([p, c]) => `${p}(${c})`).join(", ")}`
    ));
  }
  if (conceptCounts.size) {
    head.push(t(
      `\u9AD8\u9891\u6982\u5FF5\uFF1A${[...conceptCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 15).map(([c, n]) => `[[${c}]](${n})`).join(" \xB7 ")}`,
      `Top concepts: ${[...conceptCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 15).map(([c, n]) => `[[${c}]](${n})`).join(" \xB7 ")}`
    ));
  }
  const sorted = [...filtered].sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0) || String(b.date).localeCompare(String(a.date)));
  const rows = sorted.slice(0, Math.max(1, limit)).map((e) => {
    const tLevel = e.trust || deriveTrustLevel(e);
    const mark = isMemoryStale(e) ? "\u26A0 " : tLevel === "human-reviewed" ? "\u2713 " : tLevel === "machine-confirmed" ? isEn ? "[M] " : "[\u673A] " : tLevel === "ai-derived" ? "[AI] " : "";
    const proj = e.project ? `[${e.project}] ` : "";
    const kindLbl = isEn ? e.kind || e.type : e.type || e.kind;
    return `- ${e.date || "\u2014"} [${kindLbl}] ${mark}${proj}${e.text} (${e.name})`;
  });
  if (sorted.length > rows.length) {
    const more = sorted.length - rows.length;
    rows.push(t(`\uFF08\u5DF2\u7701\u7565 ${more} \u6761\uFF0C\u7528 search \u5173\u952E\u8BCD\u6216 --project/--kind \u7F29\u5C0F\u8303\u56F4\uFF09`, `(${more} omitted; narrow with search query or --project/--kind)`));
  }
  return withBudget([...head, "", ...rows]);
}
function formatStats(entries = [], { vault = "", archivedCount = 0, lang = "zh" } = {}) {
  const t = (zh, en) => cx(lang, zh, en);
  const byState = { \u6709\u6548: 0, \u5DF2\u62D2\u7EDD: 0, \u5DF2\u88AB\u66FF\u4EE3: 0 };
  const byKind = { lesson: 0, preference: 0, fact: 0, pattern: 0 };
  const byProv = { user: 0, ai: 0, mixed: 0, other: 0 };
  const existsInVault = vault ? (target) => {
    const clean = String(target || "").replace(/\\/g, "/").replace(/^\/+/, "");
    if (!clean || clean.includes("..")) return false;
    return fs7.existsSync(path8.join(vault, `${clean}.md`)) || fs7.existsSync(path8.join(vault, clean));
  } : null;
  let verified = 0, unanchoredVault = 0, externalImport = 0, staleCount = 0, proposedCount = 0;
  for (const e of entries) {
    if (Object.hasOwn(byState, e.state)) byState[e.state]++;
    if (e.state === "\u6709\u6548") {
      if (isProposedMemory(e)) proposedCount++;
      if (Object.hasOwn(byKind, e.kind)) byKind[e.kind]++;
      if (e.verified) verified++;
      if (isMemoryStale(e)) staleCount++;
      const ast = classifyAnchorStatus(e, { existsInVault });
      if (ast.unanchoredVault) unanchoredVault++;
      else if (ast.externalImportOnly) externalImport++;
      const prov = e.provenance || deriveProvenance(e.sources);
      if (prov === "user-log") byProv.user++;
      else if (prov === "ai-log") byProv.ai++;
      else if (prov === "mixed") byProv.mixed++;
      else byProv.other++;
    }
  }
  const archPart = archivedCount ? t(` \xB7 \u5DF2\u5F52\u6863 ${archivedCount} \u6761`, ` \xB7 archived ${archivedCount}`) : "";
  const propPart = proposedCount ? t(`\uFF08\u542B\u5F85\u5BA1\u63D0\u6848 ${proposedCount}\uFF09`, ` (${proposedCount} proposed)`) : "";
  return [
    t(`\u8BB0\u5FC6\u5E93\u7EDF\u8BA1\uFF1A\u5171 ${entries.length} \u6761`, `Memory stats: ${entries.length} total`),
    t(
      `\u72B6\u6001\uFF1A\u6709\u6548 ${byState.\u6709\u6548}${propPart} \xB7 \u5DF2\u62D2\u7EDD ${byState.\u5DF2\u62D2\u7EDD} \xB7 \u5DF2\u88AB\u66FF\u4EE3 ${byState.\u5DF2\u88AB\u66FF\u4EE3}`,
      `Status: active ${byState.\u6709\u6548}${propPart} \xB7 rejected ${byState.\u5DF2\u62D2\u7EDD} \xB7 superseded ${byState.\u5DF2\u88AB\u66FF\u4EE3}`
    ),
    t(
      `\u6709\u6548\u5206\u7C7B\uFF1A\u9879\u76EE\u7ECF\u9A8C ${byKind.lesson} \xB7 \u504F\u597D ${byKind.preference} \xB7 \u4E8B\u5B9E ${byKind.fact} \xB7 \u5F85\u9A8C\u8BC1\u89C4\u5F8B ${byKind.pattern}`,
      `Active kinds: lesson ${byKind.lesson} \xB7 preference ${byKind.preference} \xB7 fact ${byKind.fact} \xB7 pattern ${byKind.pattern}`
    ),
    t(
      `\u6765\u6E90\u5206\u5E03\uFF1A\u7528\u6237\u65E5\u5FD7 ${byProv.user} \xB7 AI \u63D0\u70BC ${byProv.ai} \xB7 \u6DF7\u5408 ${byProv.mixed} \xB7 \u5BFC\u5165/\u624B\u52A8 ${byProv.other}`,
      `Provenance: user ${byProv.user} \xB7 ai ${byProv.ai} \xB7 mixed ${byProv.mixed} \xB7 import/manual ${byProv.other}`
    ),
    t(
      `\u8D28\u91CF\uFF1A\u5DF2\u786E\u8BA4 ${verified}/${byState.\u6709\u6548} \xB7 \u8FC7\u590D\u6838\u671F ${staleCount} \u6761 \xB7 \u5E93\u5185\u53EF\u8865\u951A ${unanchoredVault} \u6761 \xB7 \u5916\u90E8\u5BFC\u5165\u514D\u8865\u951A ${externalImport} \u6761${archPart}`,
      `Quality: verified ${verified}/${byState.\u6709\u6548} \xB7 stale ${staleCount} \xB7 unanchored ${unanchoredVault} \xB7 external ${externalImport}${archPart}`
    )
  ].join("\n");
}
function proposeMemory(vault, { text, kind = "fact", shortTitle = "", description = "", domain = "", project = "", projectLink = "", concepts = [], extends: extendsArgs = [], supersedes = [], conflictsWith = [], conflicts_with = [], eventDate = "", tags = [], source = "agent-mcp", force = false, configDir = "" } = {}) {
  const clean = String(text || "").replace(/[\r\n]+/g, " ").trim();
  if (!clean || clean.length < 4 || clean.length > 500 || /[<>]/.test(clean)) {
    throw new Error("\u8BB0\u5FC6\u6B63\u6587\u9700\u4E3A 4\u2013500 \u5B57\u7684\u5355\u884C\u7EAF\u6587\u672C\uFF0C\u4E14\u4E0D\u80FD\u5305\u542B <>");
  }
  const cleanKind = KIND_BY_LABEL[kind] || kind;
  if (!Object.hasOwn(LABEL_BY_KIND, cleanKind)) throw new Error(`\u672A\u77E5\u8BB0\u5FC6\u7C7B\u578B\uFF1A${kind}`);
  const { dir, entries } = loadMemories(vault, { includeArchived: true, configDir });
  const id = memoryIdOf(clean);
  const existing = entries.find((e) => e.id === id);
  if (existing) return { created: false, duplicate: true, rejected: existing.state === "\u5DF2\u62D2\u7EDD", entry: existing };
  if (!force) {
    const similar = [];
    for (const candidate of entries) {
      if (!candidate || candidate.private || candidate.state === "\u5DF2\u88AB\u66FF\u4EE3") continue;
      const sim = memorySimilarity(clean, candidate.text);
      if (sim.jaccard >= 0.55 || sim.containment >= 0.72) {
        similar.push({
          id: candidate.id,
          name: candidate.name,
          state: candidate.state,
          text: candidate.text,
          jaccard: Number(sim.jaccard.toFixed(3)),
          containment: Number(sim.containment.toFixed(3)),
          score: Math.max(sim.jaccard, sim.containment)
        });
      }
    }
    if (similar.length) {
      similar.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      return {
        created: false,
        duplicate: false,
        similarWarning: true,
        rejected: similar.some((s) => s.state === "\u5DF2\u62D2\u7EDD"),
        candidates: similar.slice(0, 3)
      };
    }
  }
  fs7.mkdirSync(dir, { recursive: true });
  const date = (/* @__PURE__ */ new Date()).toISOString().slice(0, 10);
  const nameBase = shortTitle ? String(shortTitle).replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 24).replace(/[，。、；：！？,.;:!?（(【「《\s]+$/u, "") || "\u8BB0\u5FC6" : deriveShortMemoryTitle(clean, 22);
  const taken = new Set(fs7.readdirSync(dir).filter((n) => /\.md$/i.test(n)).map((n) => n.slice(0, -3)));
  const cleanDesc = String(description || "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 160);
  const cleanDomain = String(domain || "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 40);
  const cleanProj = String(project || "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 60);
  const cleanSingleLineLink = (raw) => stripLink(String(raw || "").replace(/[\r\n]+/g, " ")).replace(/[\r\n]+/g, " ").trim();
  const normalizeRefLinks = (arr) => [...new Set((Array.isArray(arr) ? arr : []).map((x) => cleanSingleLineLink(x)).filter(Boolean).map((c) => MEMORY_ID_RE.test(c) ? c : `[[${c}]]`))].slice(0, 4);
  const rawProjLink = cleanSingleLineLink(projectLink);
  const cleanProjLink = rawProjLink ? `[[${rawProjLink}]]` : "";
  const cleanConcepts = [...new Set((Array.isArray(concepts) ? concepts : []).map((x) => cleanSingleLineLink(x)).filter(Boolean).map((c) => `[[${c}]]`))].slice(0, 5);
  const cleanExtends = normalizeRefLinks(extendsArgs);
  const cleanSupersedes = normalizeRefLinks(supersedes);
  const rawConflicts = Array.isArray(conflictsWith) && conflictsWith.length ? conflictsWith : conflicts_with;
  const cleanConflicts = normalizeRefLinks(rawConflicts);
  const cleanEventDate = DATE_RE.test(String(eventDate || "").trim()) ? String(eventDate).trim() : "";
  const cleanTags = (Array.isArray(tags) ? tags : []).map((x) => String(x || "").replace(/[\r\n<>]+/g, " ").trim()).filter(Boolean).slice(0, 5);
  const srcLine = String(source || "agent-mcp").replace(/[\r\n]+/g, " ").trim();
  const srcLinks = [sourceLink(srcLine)].filter(Boolean);
  const md = serializeMemoryFile({
    id,
    kind: cleanKind,
    text: clean,
    description: cleanDesc,
    state: "\u6709\u6548",
    status: "proposed",
    date,
    eventDate: cleanEventDate,
    sources: [srcLine],
    sourceNotes: srcLinks,
    concepts: cleanConcepts,
    extends: cleanExtends,
    supersedes: cleanSupersedes,
    conflictsWith: cleanConflicts,
    projectLink: cleanProjLink,
    project: cleanProj,
    domain: cleanDomain,
    tags: cleanTags,
    provenance: "ai-log",
    generatedBy: "mcp",
    verified: false,
    verdict: cleanKind === "pattern" ? "pending" : ""
  });
  const candidates = [nameBase, ...Array.from({ length: 98 }, (_, i) => `${nameBase}-${i + 2}`)];
  let filePath = "";
  let name2 = "";
  for (const cand of candidates) {
    if (taken.has(cand)) continue;
    const tryPath = path8.join(dir, `${cand}.md`);
    try {
      fs7.writeFileSync(tryPath, md, { encoding: "utf8", flag: "wx" });
      filePath = tryPath;
      name2 = cand;
      break;
    } catch (err) {
      if (err?.code === "EEXIST") continue;
      throw err;
    }
  }
  if (!filePath) throw new Error(`\u8BB0\u5FC6\u6587\u4EF6\u540D\u5DF2\u7528\u5C3D\uFF08${nameBase}\uFF09`);
  try {
    const logPath = path8.join(dir, MEMORY_LOG_FILE);
    let prevLog = "";
    try {
      prevLog = fs7.readFileSync(logPath, "utf8");
    } catch {
    }
    const nextLog = appendMemoryLogContent(prevLog, {
      date,
      action: "MCP-Propose",
      summary: `\u5916\u90E8 Agent \u63D0\u4EA4\u5F85\u5BA1\u63D0\u6848 1 \u6761\uFF1A${name2}`,
      items: [`[[${name2}]] (${id}) \u2014 ${clean.slice(0, 60)}`]
    });
    if (nextLog && nextLog !== prevLog) writeAtomicSync(logPath, nextLog);
  } catch {
  }
  clearMemoryCache();
  return { created: true, duplicate: false, path: filePath, id, name: name2 };
}

// src/context-core/vault-ops.js
import path9 from "node:path";
import { createHash as createHash5 } from "node:crypto";
var OKF_VAULT_KEYS = ["type", "def", "domain", "category", "father", "status", "verified"];
function blockedGeneratedError(ref, resolved) {
  if (resolved?.blockedMemoryStore) {
    return `\u76EE\u6807\u5C5E\u4E8E Agent Deck \u8BB0\u5FC6\u5E93\uFF08\u5DF2\u6C89\u6DC0\u8BB0\u5FC6\u8BF7\u4F7F\u7528 context_brief / memory_search / memory_inspect \u68C0\u7D22\uFF0C\u4E0D\u6DF7\u5165\u666E\u901A\u7B14\u8BB0\uFF09\uFF1A${ref}`;
  }
  return `\u76EE\u6807\u5C5E\u4E8E AI/\u63D2\u4EF6\u81EA\u52A8\u751F\u6210\u6587\u4EF6\uFF0C\u4E0D\u4F5C\u4E3A\u7528\u6237\u6570\u636E\u53C2\u4E0E Vault \u68C0\u7D22\uFF1A${ref}`;
}
function matchesDocFilters(entry, { wantDomain = "", wantType = "", wantTag = "" } = {}) {
  if (!entry || entry.isGenerated) return false;
  if (wantDomain && !`${entry.domain} ${entry.category}`.toLowerCase().includes(wantDomain)) return false;
  if (wantType && entry.type.toLowerCase() !== wantType) return false;
  if (wantTag && !(entry.tags || []).some((tg) => tg.toLowerCase() === wantTag)) return false;
  return true;
}
function isAllowedHandoffGeneratedPath(relPath, dataDir) {
  const low = normalizeRelPath(relPath).toLowerCase();
  const current = resolveDataPaths({ dataDir });
  return [DEFAULT_PATHS, current, legacyDataPaths(DEFAULT_PATHS.root), legacyDataPaths(current.root)].some((paths) => low.startsWith(paths.answersDir.toLowerCase() + "/") || low.startsWith(paths.handoffDir.toLowerCase() + "/"));
}
function resolveReadableNote(vault, ref, { readOverride = null, indexOpts = {}, readRaw = true, privateAction = "\u8BFB\u53D6", allowHandoffGenerated = false } = {}) {
  const idx = loadVaultIndex(vault, indexOpts);
  const resolved = idx.resolveNote(ref);
  if (resolved.blockedPrivate) {
    return { ok: false, error: { ok: false, blockedPrivate: true, error: `\u76EE\u6807\u7B14\u8BB0\u53D7\u9690\u79C1\u8BBE\u7F6E\u4FDD\u62A4\uFF0C\u7981\u6B62${privateAction}\uFF1A${ref}` } };
  }
  let relPath = resolved.path;
  if (resolved.blockedGenerated) {
    const genRel = normalizeRelPath(resolved.generatedPath || "");
    if (!allowHandoffGenerated || resolved.blockedMemoryStore || !isAllowedHandoffGeneratedPath(genRel, idx.dataDir)) {
      return { ok: false, error: { ok: false, blockedPrivate: false, blockedGenerated: true, error: blockedGeneratedError(ref, resolved) } };
    }
    relPath = genRel;
  }
  if (!relPath) {
    return { ok: false, error: { ok: false, blockedPrivate: false, error: `\u627E\u4E0D\u5230\u7B14\u8BB0\uFF1A${ref}` } };
  }
  const meta = idx.byPath.get(relPath) || null;
  if (!readRaw) return { ok: true, idx, resolved, relPath, meta, raw: "" };
  let raw = "";
  try {
    raw = readRawNote(vault, relPath, readOverride);
  } catch (e) {
    return { ok: false, error: { ok: false, error: `\u8BFB\u53D6\u7B14\u8BB0\u5931\u8D25\uFF08${relPath}\uFF09\uFF1A${e?.message || e}` } };
  }
  if (isPrivateFrontmatter(raw)) {
    return { ok: false, error: { ok: false, blockedPrivate: true, error: `\u76EE\u6807\u7B14\u8BB0\u53D7\u9690\u79C1\u8BBE\u7F6E\u4FDD\u62A4\uFF0C\u7981\u6B62${privateAction}\uFF1A${relPath}` } };
  }
  return { ok: true, idx, resolved, relPath, meta, raw };
}
function readRawNote(vault, relPath, readOverride = null) {
  if (typeof readOverride === "function") {
    const ov = readOverride(relPath);
    if (typeof ov === "string") return ov;
  }
  return readVaultFileStrict(vault, relPath);
}
function headingPathAt(lines, lineIdx, fenced) {
  const stack = [];
  for (let i = 0; i <= lineIdx && i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const hm = /^(#{1,6})\s+(.+?)\s*#*$/.exec(lines[i]);
    if (!hm) continue;
    const lvl = hm[1].length;
    while (stack.length && stack[stack.length - 1].lvl >= lvl) stack.pop();
    stack.push({ lvl, title: hm[2].trim() });
  }
  return stack.map((h) => h.title).join(" > ");
}
function lineMentionsTarget(line, expectedTargets) {
  if (!expectedTargets?.size) return true;
  const masked = String(line || "").replace(/`[^`]*`/g, "").replace(/https?:\/\/\S+/gi, "");
  for (const m of masked.matchAll(/!?\[\[([^\]|#\n]+)(?:[|#][^\]]*)?\]\]/g)) {
    const clean = normalizeLinkName(m[1]).toLowerCase();
    const base = clean.split("/").pop();
    if (expectedTargets.has(clean) || base && expectedTargets.has(base)) return true;
  }
  return false;
}
function extractBacklinkBlocks(vault, backlinks = [], { limit = 3, maxCharsPerBlock = 200, readOverride = null, targetNames = null, dataDir } = {}) {
  const candidates = backlinks.filter((b) => !b.standaloneNoChild);
  const sorted = [...candidates].sort((a, b) => {
    if (a.strong !== b.strong) return a.strong ? -1 : 1;
    return b.sourcePath.localeCompare(a.sourcePath) || b.line - a.line;
  });
  const seenHashes = /* @__PURE__ */ new Set();
  const fileLinesCache = /* @__PURE__ */ new Map();
  const items = [];
  for (const bl of sorted) {
    if (items.length >= limit) break;
    let cached = fileLinesCache.get(bl.sourcePath);
    if (!cached) {
      try {
        const raw = readRawNote(vault, bl.sourcePath, readOverride);
        if (isPrivateFrontmatter(raw)) continue;
        const lines2 = String(raw || "").replace(/\r\n/g, "\n").split("\n");
        const aiLines2 = aiGeneratedLineIndices(lines2, { startLine: frontmatterEnd(lines2), dataDir });
        cached = { lines: lines2, aiLines: aiLines2 };
        fileLinesCache.set(bl.sourcePath, cached);
      } catch {
        continue;
      }
    }
    const { lines, aiLines } = cached;
    const expectedSet = new Set(targetNames || []);
    if (bl.target) {
      const cleanT = normalizeLinkName(bl.target).toLowerCase();
      if (cleanT) {
        expectedSet.add(cleanT);
        const tail = cleanT.split("/").pop();
        if (tail) expectedSet.add(tail);
      }
    }
    let idx = bl.line - 1;
    if (idx < 0 || idx >= lines.length || aiLines.has(idx) || !lineMentionsTarget(lines[idx], expectedSet)) {
      const relIdx = expectedSet.size ? lines.findIndex((l, li) => !aiLines.has(li) && lineMentionsTarget(l, expectedSet)) : -1;
      if (relIdx < 0) continue;
      idx = relIdx;
    }
    const start = idx;
    let end = idx + 1;
    const targetLine = lines[idx];
    const picked = [];
    if (LIST_RE.test(targetLine)) {
      const targetIndent = width(targetLine);
      for (let p = idx - 1; p >= 0; p--) {
        if (!lines[p].trim() || aiLines.has(p)) continue;
        if (LIST_RE.test(lines[p]) && width(lines[p]) < targetIndent) {
          picked.push(lines[p]);
          break;
        }
        if (width(lines[p]) === 0 && !LIST_RE.test(lines[p])) break;
      }
      end = subtreeEnd(lines, idx);
    }
    for (let j = start; j < end; j++) {
      if (!aiLines.has(j)) picked.push(lines[j]);
    }
    const cleaned = cleanUserNoteLines(picked).join("\n").trim();
    if (!cleaned) continue;
    const dedupHash = createHash5("sha256").update(cleaned.replace(/\s+/g, " ").toLowerCase()).digest("hex").slice(0, 12);
    if (seenHashes.has(dedupHash)) continue;
    seenHashes.add(dedupHash);
    let text = cleaned;
    if (text.length > maxCharsPerBlock) {
      const outLines = [];
      let sz = 0;
      for (const l of text.split("\n")) {
        if (outLines.length && sz + l.length + 1 > maxCharsPerBlock) break;
        outLines.push(l);
        sz += l.length + 1;
      }
      text = outLines.join("\n").slice(0, maxCharsPerBlock).trimEnd() + "\u2026";
    }
    const signalLabel = bl.strong ? "\u5F3A\u4FE1\u53F7" : "\u53E5\u4E2D\u63D0\u53CA";
    items.push({
      sourcePath: bl.sourcePath,
      line: bl.line,
      strong: bl.strong,
      why: `${signalLabel} \xB7 ${bl.sourcePath.replace(/\.md$/i, "")}(L${bl.line})`,
      text
    });
  }
  return items;
}
var FIND_INDEX_CACHE = /* @__PURE__ */ new WeakMap();
function getFindIndex(idx) {
  const cached = FIND_INDEX_CACHE.get(idx.byPath);
  if (cached && cached.size === idx.byPath.size) return cached;
  const items = [];
  const termToItems = /* @__PURE__ */ new Map();
  const addTerm = (term, item) => {
    let bucket = termToItems.get(term);
    if (!bucket) {
      bucket = /* @__PURE__ */ new Set();
      termToItems.set(term, bucket);
    }
    bucket.add(item);
  };
  for (const entry of idx.byPath.values()) {
    if (!entry || entry.isGenerated) continue;
    const item = {
      entry,
      nameLow: entry.name.toLowerCase(),
      aliasLows: (entry.aliases || []).map((a) => a.toLowerCase()),
      titleTerms: terms([entry.name, ...entry.aliases || []].join(" ")),
      defTerms: terms(entry.def),
      metaTerms: terms([entry.domain, entry.category, entry.type, ...entry.tags || []].join(" ")),
      headTerms: terms((entry.headings || []).map((h) => h.title).join(" ")),
      pathTerms: terms(entry.path.replace(/\.md$/i, "").replace(/\//g, " "))
    };
    items.push(item);
    for (const w of item.titleTerms) addTerm(w, item);
    for (const w of item.defTerms) addTerm(w, item);
    for (const w of item.metaTerms) addTerm(w, item);
    for (const w of item.headTerms) addTerm(w, item);
    for (const w of item.pathTerms) addTerm(w, item);
  }
  const built = { size: idx.byPath.size, items, termToItems };
  FIND_INDEX_CACHE.set(idx.byPath, built);
  return built;
}
function vaultFind(vault, query, { k = 8, domain = "", type = "", tag = "", fulltext = true, indexOpts = {} } = {}) {
  const q = String(query || "").trim();
  const wantK = Math.max(1, Math.min(30, Number(k) || 8));
  const wantTerms = terms(q);
  const lowQ = q.toLowerCase();
  const wantDomain = String(domain || "").trim().toLowerCase();
  const wantType = String(type || "").trim().toLowerCase();
  const wantTag = String(tag || "").trim().replace(/^#/, "").toLowerCase();
  const idx = loadVaultIndex(vault, indexOpts);
  const findIdx = getFindIndex(idx);
  const matchesByPath = /* @__PURE__ */ new Map();
  const filterOpts = { wantDomain, wantType, wantTag };
  const hasFacetFilter = Boolean(wantDomain || wantType || wantTag);
  let candidates = findIdx.items;
  if (!hasFacetFilter && wantTerms.size > 0) {
    const picked = /* @__PURE__ */ new Set();
    for (const w of wantTerms) {
      const bucket = findIdx.termToItems.get(w);
      if (bucket) {
        for (const item of bucket) picked.add(item);
      }
    }
    if (lowQ) {
      for (const item of findIdx.items) {
        if (picked.has(item)) continue;
        if (item.nameLow.includes(lowQ) || item.aliasLows.some((a) => a.includes(lowQ))) picked.add(item);
      }
    }
    candidates = picked;
  }
  const distinctiveTerms = wantTerms.size ? [...wantTerms].filter((w) => isDistinctiveLatinTerm(w) || isHybridTerm(w)) : [];
  for (const item of candidates) {
    const { entry, nameLow, aliasLows, titleTerms, defTerms, metaTerms, headTerms, pathTerms } = item;
    if (hasFacetFilter && !matchesDocFilters(entry, filterOpts)) continue;
    const why = [];
    let rank = 0;
    const aliasExactIdx = lowQ ? aliasLows.indexOf(lowQ) : -1;
    if (lowQ && nameLow === lowQ) {
      rank += 100;
      why.push("\u6807\u9898\u7CBE\u786E\u5339\u914D");
    } else if (aliasExactIdx >= 0) {
      rank += 90;
      why.push(`\u522B\u540D\u7CBE\u786E\u5339\u914D:${entry.aliases[aliasExactIdx]}`);
    } else if (lowQ && nameLow.includes(lowQ)) {
      rank += 45;
      why.push("\u6807\u9898\u5305\u542B");
    } else if (lowQ && aliasLows.some((a) => a.includes(lowQ))) {
      rank += 35;
      why.push("\u522B\u540D\u5305\u542B");
    }
    if (wantTerms.size) {
      const tHits = [...titleTerms].filter((w) => wantTerms.has(w));
      const dHits = [...defTerms].filter((w) => wantTerms.has(w) && !titleTerms.has(w));
      const mHits = [...metaTerms].filter((w) => wantTerms.has(w));
      const hHits = [...headTerms].filter((w) => wantTerms.has(w));
      const pHits = [...pathTerms].filter((w) => wantTerms.has(w) && !titleTerms.has(w));
      const covered = /* @__PURE__ */ new Set([...tHits, ...dHits, ...mHits, ...hHits, ...pHits]);
      if (!why.length) {
        let okMatch = false;
        if (distinctiveTerms.length > 0) {
          okMatch = distinctiveTerms.some((w) => covered.has(w));
        } else {
          const minCovered = wantTerms.size === 1 ? 1 : wantTerms.size >= 4 ? Math.min(3, Math.ceil(wantTerms.size * 0.45)) : 2;
          okMatch = covered.size >= minCovered;
        }
        if (!okMatch && !hasFacetFilter) continue;
      }
      rank += tHits.length * 10 + dHits.length * 6 + mHits.length * 5 + hHits.length * 4 + pHits.length * 3;
      if (tHits.length) why.push(`\u6807\u9898\u8BCD:${tHits.slice(0, 3).join("/")}`);
      if (dHits.length) why.push(`def:${dHits.slice(0, 3).join("/")}`);
      if (mHits.length) why.push(`\u5C5E\u6027:${mHits.slice(0, 3).join("/")}`);
      if (hHits.length) why.push(`\u7AE0\u8282:${hHits.slice(0, 2).join("/")}`);
      if (pHits.length) why.push(`\u8DEF\u5F84:${pHits.slice(0, 2).join("/")}`);
    } else if (hasFacetFilter) {
      rank += 10;
      if (wantDomain) why.push(`\u9886\u57DF:${entry.domain || entry.category}`);
      if (wantType) why.push(`\u7C7B\u578B:${entry.type}`);
      if (wantTag) why.push(`\u6807\u7B7E:#${wantTag}`);
    }
    if (!why.length) continue;
    const blCount = idx.backlinks.get(entry.path)?.length || 0;
    if (entry.def) rank += 2;
    rank += Math.min(8, Math.floor(blCount / 3));
    matchesByPath.set(entry.path, {
      path: entry.path,
      name: entry.name,
      type: entry.type,
      def: entry.def,
      domain: entry.domain || entry.category,
      tags: entry.tags,
      bodyLen: entry.bodyLen,
      backlinkCount: blCount,
      snippet: "",
      why,
      _rank: rank
    });
  }
  if (fulltext !== false && q && idx.ftsFile) {
    const ftsHits = searchFtsIndex(idx.ftsFile, q, {
      limit: wantK * 3,
      filterPath: (rel) => matchesDocFilters(idx.byPath.get(rel), filterOpts)
    });
    for (let hitIdx = 0; hitIdx < ftsHits.length; hitIdx++) {
      const hit = ftsHits[hitIdx];
      const entry = idx.byPath.get(hit.path);
      if (!matchesDocFilters(entry, filterOpts)) continue;
      const ftsPos = Number.isFinite(hit.ftsRank) ? hit.ftsRank : hitIdx;
      const ftsBoost = Math.max(0, 8 - Math.floor(ftsPos / 2));
      const label = hit.matchKind === "phrase" ? "\u6B63\u6587\u77ED\u8BED\u547D\u4E2D" : "\u6B63\u6587\u5168\u6587\u547D\u4E2D";
      const prev = matchesByPath.get(entry.path);
      if (prev) {
        if (!prev.snippet && hit.snippet) prev.snippet = hit.snippet;
        if (!prev.why.includes(label)) prev.why.push(label);
        prev._rank += (hit.matchKind === "phrase" ? 10 : 6) + Math.max(1, Math.floor(ftsBoost / 2));
      } else {
        const blCount = idx.backlinks.get(entry.path)?.length || 0;
        const rank = (hit.matchKind === "phrase" ? 28 : 20) + ftsBoost + Math.min(6, Math.floor(blCount / 3));
        matchesByPath.set(entry.path, {
          path: entry.path,
          name: entry.name,
          type: entry.type,
          def: entry.def,
          domain: entry.domain || entry.category,
          tags: entry.tags,
          bodyLen: entry.bodyLen,
          backlinkCount: blCount,
          snippet: hit.snippet || "",
          why: [label],
          _rank: rank
        });
      }
    }
  }
  const matches = [...matchesByPath.values()];
  matches.sort((a, b) => b._rank - a._rank || b.backlinkCount - a.backlinkCount || a.path.localeCompare(b.path));
  const filteredMatches = [];
  let skippedPrivateCount = 0;
  for (const m of matches) {
    if (idx.stats?.cacheHit) {
      let hidden = false;
      try {
        hidden = isPrivateFrontmatter(readRawNote(vault, m.path));
      } catch {
        hidden = true;
      }
      if (hidden) {
        skippedPrivateCount++;
        continue;
      }
    }
    if (filteredMatches.length < wantK) filteredMatches.push(m);
    else if (!idx.stats?.cacheHit) break;
  }
  const totalMatches = Math.max(filteredMatches.length, matches.length - skippedPrivateCount);
  const items = filteredMatches.map(({ _rank, ...rest }) => rest);
  return {
    query: q,
    engine: idx.stats.ftsEngine || "json-fallback",
    totalMatches,
    omittedCount: Math.max(0, totalMatches - items.length),
    items
  };
}
function formatVaultFind(res) {
  if (!res || !res.items.length) {
    return `\u5168\u5E93\u672A\u627E\u5230\u5339\u914D\u300C${res?.query || ""}\u300D\u7684\u975E\u79C1\u5BC6\u7B14\u8BB0\u3002`;
  }
  const blocks = res.items.map((it, i) => {
    const meta = [it.type ? `[${it.type}]` : "", it.domain ? `\u9886\u57DF:${it.domain}` : "", it.backlinkCount ? `\u53CD\u94FE:${it.backlinkCount}` : ""].filter(Boolean).join(" \xB7 ");
    const rows = [`${i + 1}. [[${it.name}]] (${it.path})${meta ? ` \u2014 ${meta}` : ""}`];
    if (it.def) rows.push(`   def\uFF1A${it.def}`);
    else if (it.bodyLen <= 50 && it.backlinkCount) rows.push(`   \u6B63\u6587\u8F83\u77ED\uFF08\u5185\u5BB9\u4E3B\u8981\u5206\u5E03\u5728 ${it.backlinkCount} \u6761\u53CD\u94FE\u4E2D\uFF09`);
    if (it.snippet) rows.push(`   \u7247\u6BB5\uFF1A${it.snippet.replace(/\s+/g, " ").trim().slice(0, 140)}`);
    rows.push(`   \u547D\u4E2D\uFF1A${it.why.join("\uFF1B")}`);
    return rows.join("\n");
  });
  const tail = res.omittedCount > 0 ? `
\uFF08\u5171\u5339\u914D ${res.totalMatches} \u7BC7\uFF0C\u5DF2\u663E\u793A\u524D ${res.items.length} \u7BC7\uFF0C\u7701\u7565 ${res.omittedCount} \u7BC7\uFF1B\u53EF\u52A0 --k \u6216\u7F29\u5C0F\u7B5B\u9009\u6761\u4EF6\uFF09` : "";
  return withBudget(blocks) + tail;
}
function vaultOutline(vault, ref, { readOverride = null, indexOpts = {} } = {}) {
  const note = resolveReadableNote(vault, ref, { readOverride, indexOpts });
  if (!note.ok) return note.error;
  const { idx, resolved, relPath, meta, raw } = note;
  const mcpCfg = mcpSettingsOf(vault, { configDir: (
    /** @type {any} */
    indexOpts?.configDir || ""
  ) });
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  const fenced = fencedLines(lines);
  const aiLines = mcpCfg.excludeAiLogs ? aiGeneratedLineIndices(lines, { dataDir: idx.dataDir, startLine: fmEnd }) : /* @__PURE__ */ new Set();
  const headings = [];
  const listSummary = [];
  const anchors = [];
  for (let i = fmEnd; i < lines.length; i++) {
    if (fenced.has(i) || aiLines.has(i)) continue;
    const line = lines[i];
    const hm = /^(#{1,6})\s+(.+?)\s*#*$/.exec(line);
    if (hm) headings.push({ level: hm[1].length, title: hm[2].trim(), line: i + 1 });
    const lm = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/.exec(line);
    if (lm && width(line) === 0) {
      const ordered = /^\d/.test(lm[2]);
      const snippet = lm[3].replace(BLOCK_ID_SUFFIX_RE, "").trim().slice(0, 60);
      listSummary.push({ line: i + 1, kind: ordered ? "\u6709\u5E8F\u5217\u8868\u9879" : "\u65E0\u5E8F\u5217\u8868\u9879", snippet });
    }
    const bm = BLOCK_ID_SUFFIX_RE.exec(line);
    if (bm && !isInternalTaskBlockId(bm[1])) {
      anchors.push({ id: bm[1], line: i + 1, snippet: line.replace(BLOCK_ID_SUFFIX_RE, "").trim().slice(0, 60) });
    }
  }
  return {
    ok: true,
    path: relPath,
    totalLines: lines.length,
    bodyStartLine: fmEnd + 1,
    skippedAiLines: aiLines.size,
    okf: extractOkfSummaryParts(meta, { keys: OKF_VAULT_KEYS, maxKeys: OKF_VAULT_KEYS.length }),
    headings,
    listSummary,
    anchors,
    backlinkCount: idx.backlinks.get(relPath)?.length || 0,
    sonsCount: idx.sonsByFather.get(relPath)?.length || 0,
    candidates: resolved.candidates
  };
}
function formatVaultOutline(res) {
  if (!res?.ok) return res?.error || "\u65E0\u6CD5\u751F\u6210\u5927\u7EB2";
  const rows = [`\u5927\u7EB2\uFF1A${res.path}\uFF08\u5171 ${res.totalLines} \u884C\uFF0C\u6B63\u6587\u4ECE L${res.bodyStartLine} \u8D77\uFF09`];
  if (res.candidates?.length > 1) rows.push(`\u540C\u540D\u5019\u9009\uFF08\u5F53\u524D\u53D6\u6700\u77ED/\u540C\u76EE\u5F55\uFF09\uFF1A${res.candidates.join("\u3001")}`);
  if (res.skippedAiLines > 0) rows.push(`\u5DF2\u8FC7\u6EE4\uFF1A\u8DF3\u8FC7 ${res.skippedAiLines} \u884C AI \u81EA\u52A8\u8BB0\u5F55\uFF08\u4EC5\u5C55\u793A\u7528\u6237\u7B14\u8BB0\u7ED3\u6784\uFF09`);
  if (res.okf.length) rows.push(`\u5C5E\u6027\uFF1A${res.okf.join(" | ")}`);
  if (res.backlinkCount || res.sonsCount) rows.push(`\u7ED3\u6784\u7EDF\u8BA1\uFF1A\u53CD\u94FE ${res.backlinkCount} \u6761 \xB7 \u5B50\u6982\u5FF5 ${res.sonsCount} \u7BC7`);
  if (res.headings.length) {
    rows.push("\u7AE0\u8282\u6811\uFF08\u53EA\u5217\u7ED3\u6784\uFF0C\u4E0D\u542B\u6B63\u6587\uFF09\uFF1A");
    const maxH = 40;
    for (const h of res.headings.slice(0, maxH)) {
      rows.push(`${"  ".repeat(Math.max(0, h.level - 1))}- ${"#".repeat(h.level)} ${h.title} (L${h.line})`);
    }
    if (res.headings.length > maxH) rows.push(`  \uFF08\u5DF2\u7701\u7565 ${res.headings.length - maxH} \u4E2A\u540E\u7EED\u6807\u9898\uFF09`);
  } else if (res.listSummary.length) {
    rows.push("\u9876\u5C42\u5217\u8868\u9879\uFF1A");
    for (const item of res.listSummary.slice(0, 20)) {
      rows.push(`- [${item.kind}] L${item.line}: ${item.snippet}`);
    }
    if (res.listSummary.length > 20) rows.push(`  \uFF08\u5DF2\u7701\u7565 ${res.listSummary.length - 20} \u6761\u9876\u5C42\u5217\u8868\uFF09`);
  } else {
    rows.push("\uFF08\u65E0\u6807\u9898\u6216\u9876\u5C42\u5217\u8868\u7ED3\u6784\uFF0C\u53EF\u76F4\u63A5\u7528 vault_read \u8BFB\u53D6\uFF09");
  }
  if (res.anchors.length) {
    rows.push(`\u53EF\u7528\u5757\u951A\u70B9\uFF08${res.anchors.length} \u4E2A\uFF09\uFF1A`);
    for (const a of res.anchors.slice(0, 20)) rows.push(`- ^${a.id} (L${a.line}): ${a.snippet}`);
    if (res.anchors.length > 20) rows.push(`  \uFF08\u5DF2\u7701\u7565 ${res.anchors.length - 20} \u4E2A\u951A\u70B9\uFF09`);
  }
  return rows.join("\n");
}
function vaultRead(vault, ref, {
  startLine = 0,
  endLine = 0,
  startChar = 0,
  maxLines = 120,
  maxChars = 6e3,
  expectedHash = "",
  includeAiLogs = void 0,
  includeHandoff = false,
  readOverride = null,
  /** @type {Record<string, any>} */
  indexOpts = {}
} = {}) {
  const mcpCfg = mcpSettingsOf(vault, { configDir: (
    /** @type {any} */
    indexOpts?.configDir || ""
  ) });
  const effectiveIncludeAiLogs = typeof includeAiLogs === "boolean" ? includeAiLogs : !mcpCfg.excludeAiLogs;
  const wantHandoff = Boolean(includeHandoff);
  const note = resolveReadableNote(vault, ref, { readOverride, indexOpts, allowHandoffGenerated: wantHandoff });
  if (!note.ok) return note.error;
  const { idx, resolved, relPath, meta, raw } = note;
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  const fenced = fencedLines(lines);
  const aiLines = effectiveIncludeAiLogs ? /* @__PURE__ */ new Set() : aiGeneratedLineIndices(lines, { dataDir: idx.dataDir, startLine: fmEnd, keepHandoff: wantHandoff });
  const subpath = resolved.subpath || "";
  let sliceStart = 0;
  let sliceEnd = lines.length;
  let mode = "full";
  if (subpath.startsWith("^")) {
    mode = "block";
    const wantId = subpath.slice(1);
    const hitIdx = lines.findIndex((l, i) => !fenced.has(i) && (BLOCK_ID_SUFFIX_RE.exec(l)?.[1] || "") === wantId);
    if (hitIdx < 0) {
      return { ok: false, error: `\u951A\u70B9\u5DF2\u6F02\u79FB\u6216\u4E0D\u5B58\u5728\uFF1A\u5728 ${relPath} \u4E2D\u627E\u4E0D\u5230\u5757 #^${wantId}\uFF08\u7EDD\u4E0D\u56DE\u9000\u6587\u4EF6\u5F00\u5934\uFF09\u3002` };
    }
    const subEnd = subtreeEnd(lines, hitIdx);
    if (!effectiveIncludeAiLogs && aiLines.has(hitIdx)) {
      let hasKeptChild = false;
      if (wantHandoff) {
        for (let k = hitIdx + 1; k < subEnd; k++) {
          if (!aiLines.has(k) && String(lines[k] || "").trim()) {
            hasKeptChild = true;
            break;
          }
        }
      }
      if (hasKeptChild) {
        aiLines.delete(hitIdx);
      } else {
        return {
          ok: false,
          blockedAiLog: true,
          error: `\u76EE\u6807\u5757\u5C5E\u4E8E AI \u81EA\u52A8\u751F\u6210\u7684\u65E5\u5FD7\u8BB0\u5F55\uFF0C\u9ED8\u8BA4\u4E0D\u4F5C\u4E3A\u7528\u6237\u6570\u636E\u8BFB\u53D6\uFF08\u5DF2\u6C89\u6DC0\u7ED3\u8BBA\u8BF7\u67E5 memory_search\uFF1B\u82E5\u9700\u8BFB\u53D6\u4EA4\u63A5/\u539F\u59CB\u8BB0\u5F55\u8BF7\u4F20 include_handoff=true \u6216 include_ai_logs=true\uFF09\uFF1A${relPath}#${subpath}`
        };
      }
    }
    sliceStart = hitIdx;
    sliceEnd = subEnd;
  } else if (subpath) {
    mode = "heading";
    const sec = findHeadingRange(lines, subpath, { fenced });
    if (!sec) {
      const avail = (meta?.headings || []).slice(0, 8).map((h) => `${h.title}(L${h.line})`).join("\u3001");
      return { ok: false, error: `\u627E\u4E0D\u5230\u7AE0\u8282\uFF1A${relPath}#${subpath}${avail ? `\uFF08\u53EF\u7528\u7AE0\u8282\uFF1A${avail}\uFF09` : ""}` };
    }
    sliceStart = sec.start;
    sliceEnd = sec.end;
  } else {
    sliceStart = fmEnd;
  }
  if (Number(startLine) > 0) {
    const reqStart = Math.max(0, Number(startLine) - 1);
    if (!subpath) {
      mode = "slice";
      sliceStart = Math.min(lines.length, reqStart);
    } else {
      sliceStart = Math.min(sliceEnd, Math.max(sliceStart, reqStart));
    }
  }
  if (endLine > 0) sliceEnd = Math.max(sliceStart, Math.min(sliceEnd, endLine));
  const filtered = [];
  let skippedAiLines = 0;
  for (let i = sliceStart; i < sliceEnd; i++) {
    if (aiLines.has(i)) {
      skippedAiLines++;
      continue;
    }
    const text = cleanUserNoteLine(lines[i], { inFence: fenced.has(i) });
    if (skippedAiLines > 0 && !text.trim() && filtered.length && !filtered[filtered.length - 1].text.trim()) {
      continue;
    }
    filtered.push({ origIdx: i, text });
  }
  while (skippedAiLines > 0 && filtered.length && !filtered[0].text.trim()) filtered.shift();
  const leadText = filtered.filter((e) => e.text.trim()).slice(0, 3).map((e) => e.text).join("\n");
  const hPath = headingPathAt(lines, sliceStart, fenced);
  const anchorHash = computeAnchorHash(`${hPath}
${leadText}`);
  const changedSinceDispatch = Boolean(expectedHash && expectedHash !== anchorHash);
  const lineBudget = Math.max(10, Math.min(400, Number(maxLines) || 120));
  const charBudget = Math.max(400, Math.min(2e4, Number(maxChars) || 6e3));
  const reqStartChar = Math.max(0, Number(startChar) || 0);
  const picked = [];
  let chars = 0;
  let truncated = false;
  let nextStartLineOverride = 0;
  let nextStartChar = 0;
  for (let i = 0; i < filtered.length; i++) {
    const entry = filtered[i];
    if (picked.length >= lineBudget) {
      if (filtered.slice(i).some((x) => x.text.trim())) truncated = true;
      break;
    }
    const offset = picked.length === 0 ? Math.min(reqStartChar, entry.text.length) : 0;
    const lineText = offset > 0 ? entry.text.slice(offset) : entry.text;
    if (!picked.length && lineText.length > charBudget) {
      picked.push({ origIdx: entry.origIdx, text: lineText.slice(0, charBudget) });
      truncated = true;
      nextStartLineOverride = entry.origIdx + 1;
      nextStartChar = offset + charBudget;
      break;
    }
    if (picked.length && chars + lineText.length + 1 > charBudget) {
      truncated = true;
      break;
    }
    picked.push({ origIdx: entry.origIdx, text: lineText });
    chars += lineText.length + 1;
  }
  const shownFrom = picked.length ? picked[0].origIdx + 1 : sliceStart + 1;
  const shownTo = picked.length ? picked[picked.length - 1].origIdx + 1 : shownFrom;
  const remainingHeadings = truncated ? collectRemainingHeadings(lines, { fromIdx: shownTo, endIdx: sliceEnd, maxLevel: 4, maxItems: 6, fenced, skipLines: aiLines }).map((h) => `${h.hashes} ${h.title}(L${h.line})`) : [];
  let backlinkFallback = null;
  if (!subpath && Number(startLine) <= 0) {
    const nonSpaceBody = filtered.map((e) => e.text).join("").replace(/\s+/g, "");
    if (nonSpaceBody.length <= 50) {
      const allBl = idx.backlinks.get(relPath) || [];
      if (allBl.length > 30) {
        backlinkFallback = { broadTopic: true, totalBacklinks: allBl.length, excerpts: [] };
      } else if (allBl.length > 0) {
        const targetNames = new Set([meta?.name, ...meta?.aliases || [], relPath.replace(/\.md$/i, "")].map((n) => normalizeLinkName(n).toLowerCase()).filter(Boolean));
        backlinkFallback = {
          broadTopic: false,
          totalBacklinks: allBl.length,
          excerpts: extractBacklinkBlocks(vault, allBl, { limit: 3, maxCharsPerBlock: 200, readOverride, targetNames, dataDir: idx.dataDir })
        };
      }
    }
  }
  const childAnchors = [];
  for (let i = sliceStart; i < sliceEnd; i++) {
    if (fenced.has(i) || aiLines.has(i)) continue;
    const bm = BLOCK_ID_SUFFIX_RE.exec(lines[i]);
    if (bm && !isInternalTaskBlockId(bm[1])) childAnchors.push(`^${bm[1]}(L${i + 1})`);
    if (childAnchors.length >= 8) break;
  }
  return {
    ok: true,
    path: relPath,
    absPath: path9.join(vault, ...relPath.split("/").filter(Boolean)),
    subpath,
    mode,
    totalLines: lines.length,
    shownFrom,
    shownTo,
    skippedAiLines,
    truncated,
    nextStartLine: truncated ? nextStartLineOverride || shownTo + 1 : 0,
    nextStartChar: truncated ? nextStartChar : 0,
    remainingHeadings,
    okf: extractOkfSummaryParts(meta, { keys: OKF_VAULT_KEYS, maxKeys: OKF_VAULT_KEYS.length }),
    anchorHash,
    changedSinceDispatch,
    expectedHash,
    childAnchors,
    content: picked.map((e) => e.text).join("\n").trimEnd(),
    backlinkFallback
  };
}
function formatVaultRead(res) {
  if (!res?.ok) return res?.error || "\u8BFB\u53D6\u5931\u8D25";
  const rows = [
    `\u7B14\u8BB0\uFF1A${res.path}${res.subpath ? `#${res.subpath}` : ""}\uFF08L${res.shownFrom}\u2013L${res.shownTo} / \u5171 ${res.totalLines} \u884C \xB7 anchorHash=${res.anchorHash}\uFF09`,
    `\u7EDD\u5BF9\u8DEF\u5F84\uFF1A${res.absPath}`
  ];
  if (res.changedSinceDispatch) {
    rows.push(`\u26A0\uFE0F \u539F\u6587\u951A\u70B9\u5DF2\u6F02\u79FB\uFF08\u6D3E\u53D1\u65F6=${res.expectedHash}\uFF0C\u5F53\u524D=${res.anchorHash}\uFF09\uFF0C\u6B64\u524D\u6CE8\u5165\u6458\u8981\u53EF\u80FD\u8FC7\u671F\uFF0C\u8BF7\u4EE5\u672C\u6B21\u6B63\u6587\u4E3A\u51C6\u3002`);
  }
  if (res.skippedAiLines > 0) {
    rows.push(`\u5DF2\u8FC7\u6EE4\uFF1A\u8DF3\u8FC7 ${res.skippedAiLines} \u884C AI \u81EA\u52A8\u8BB0\u5F55\uFF08\u4E0D\u89C6\u4F5C\u7528\u6237\u6570\u636E\uFF1B\u5DF2\u6C89\u6DC0\u7ED3\u8BBA\u8BF7\u7528 memory_search\uFF09`);
  }
  if (res.okf.length) rows.push(`\u5C5E\u6027\uFF1A${res.okf.join(" | ")}`);
  if (res.childAnchors.length) rows.push(`\u6BB5\u5185\u951A\u70B9\uFF1A${res.childAnchors.join("\u3001")}`);
  rows.push("", res.content || "\uFF08\u6B63\u6587\u4E3A\u7A7A\uFF09");
  if (res.backlinkFallback) {
    const fb = res.backlinkFallback;
    if (fb.broadTopic) {
      rows.push("", `\u53CD\u94FE\u9000\u8DEF\uFF1A\u5BBD\u6CDB\u9886\u57DF\u8BCD\uFF0C\u5171 ${fb.totalBacklinks} \u6761\u53CD\u94FE\uFF08\u8D85\u8FC7 30 \u6761\u4E0D\u5C55\u5F00\uFF0C\u53EF\u7528 vault_related \u6216\u641C\u7D22\u5177\u4F53\u7B14\u8BB0\uFF09\u3002`);
    } else if (fb.excerpts.length) {
      rows.push("", `\u6B63\u6587\u8F83\u5C11\uFF0C\u5DF2\u4ECE ${fb.totalBacklinks} \u6761\u53CD\u94FE\u4E2D\u62BD\u53D6 ${fb.excerpts.length} \u6761\u9AD8\u4FE1\u53F7\u7247\u6BB5\uFF1A`);
      for (const ex of fb.excerpts) {
        rows.push(`- [${ex.why}]
  ${ex.text.replace(/\n/g, "\n  ")}`);
      }
      if (fb.totalBacklinks > fb.excerpts.length) {
        rows.push(`  \uFF08\u5171 ${fb.totalBacklinks} \u6761\u53CD\u94FE\uFF0C\u5DF2\u5185\u8054 ${fb.excerpts.length} \u6761\uFF0C\u5176\u4F59\u53EF\u7528 vault_related \u67E5\u770B\uFF09`);
      }
    }
  }
  if (res.truncated) {
    const toc = res.remainingHeadings.length ? `\uFF1B\u540E\u7EED\u7AE0\u8282\uFF1A${res.remainingHeadings.join(" | ")}` : "";
    const cursor = res.nextStartChar > 0 ? `start_line=${res.nextStartLine}, start_char=${res.nextStartChar}` : `start_line=${res.nextStartLine}`;
    rows.push("", `\uFF08\u5DF2\u6309\u9884\u7B97\u622A\u65AD\uFF0C\u53EF\u7528 ${cursor} \u7EED\u8BFB${toc}\uFF09`);
  }
  return rows.join("\n");
}
function vaultRelated(vault, ref, { k = 8, indexOpts = {} } = {}) {
  const wantK = Math.max(1, Math.min(20, Number(k) || 8));
  const note = resolveReadableNote(vault, ref, { indexOpts, readRaw: false, privateAction: "\u8BBF\u95EE" });
  if (!note.ok) return note.error;
  const { idx, relPath, meta } = note;
  const items = [];
  const seen = /* @__PURE__ */ new Set([relPath]);
  const pushItem = (targetPath, kind, why, extra = {}) => {
    if (!targetPath || seen.has(targetPath) || idx.privatePaths.has(targetPath) || idx.generatedPaths?.has(targetPath)) return;
    seen.add(targetPath);
    const targetMeta = idx.byPath.get(targetPath);
    items.push({
      path: targetPath,
      name: targetMeta?.name || path9.posix.basename(targetPath, ".md"),
      kind,
      why,
      trust: targetMeta?.verified ? "verified" : "",
      stale: isMemoryStale({ staleAfter: targetMeta?.staleAfter, validUntil: targetMeta?.validUntil }),
      ...extra
    });
  };
  if (meta?.father) {
    const fRes = idx.resolveNote(normalizeLinkName(meta.father), relPath);
    if (fRes.path) pushItem(fRes.path, "father", `\u7236\u6982\u5FF5 (father: ${meta.father})`);
  }
  for (const sonPath of idx.sonsByFather.get(relPath) || []) {
    pushItem(sonPath, "son", `\u5B50\u6982\u5FF5 (father \u6307\u5411 [[${meta.name}]])`);
  }
  const domainTarget = meta?.domain || meta?.category || "";
  if (domainTarget) {
    const dRes = idx.resolveNote(normalizeLinkName(domainTarget), relPath);
    if (dRes.path) pushItem(dRes.path, "domain", `\u6240\u5C5E\u9886\u57DF (domain: ${domainTarget})`);
  }
  const bls = [...idx.backlinks.get(relPath) || []].sort((a, b) => {
    if (a.strong !== b.strong) return a.strong ? -1 : 1;
    return b.sourcePath.localeCompare(a.sourcePath) || a.line - b.line;
  });
  for (const bl of bls) {
    pushItem(bl.sourcePath, "backlink", `${bl.strong ? "\u5F3A\u4FE1\u53F7\u53CD\u94FE" : "\u53E5\u4E2D\u53CD\u94FE"} \xB7 ${bl.sourcePath.replace(/\.md$/i, "")}(L${bl.line})`);
  }
  for (const lk of meta?.links || []) {
    const dest = idx.resolveNote(lk.target, relPath);
    if (dest.path) pushItem(dest.path, "outlink", `\u672C\u6587\u5F15\u7528 (L${lk.line})`);
  }
  const memories = [];
  try {
    const { entries } = loadMemories(vault, { configDir: (
      /** @type {any} */
      indexOpts.configDir || ""
    ) });
    const wantLow = meta.name.toLowerCase();
    const aliasLows = new Set((meta.aliases || []).map((a) => a.toLowerCase()));
    for (const m of activeMemories(entries)) {
      const mConcepts = [...m.concepts || [], ...m.projectLink ? [m.projectLink] : []].map((c) => normalizeLinkName(c).toLowerCase());
      const mSources = (m.sourceNotes?.length ? m.sourceNotes : m.sources).map((s) => normalizeLinkName(s).toLowerCase());
      const hitConcept = mConcepts.some((c) => c === wantLow || aliasLows.has(c));
      const hitSource = mSources.some((s) => s === wantLow || s === relPath.replace(/\.md$/i, "").toLowerCase());
      if (hitConcept || hitSource) {
        memories.push({
          id: m.id,
          name: m.name,
          kind: m.type || m.kind,
          text: m.text,
          why: hitConcept ? `\u5173\u8054\u6982\u5FF5\u8BB0\u5FC6 [${m.type || m.kind}]` : `\u63D0\u70BC\u81EA\u672C\u7B14\u8BB0 [${m.type || m.kind}]`
        });
      }
    }
  } catch {
  }
  const totalItems = items.length;
  const shownItems = items.slice(0, wantK);
  const shownMemories = memories.slice(0, Math.max(3, Math.min(6, wantK)));
  return {
    ok: true,
    path: relPath,
    name: meta.name,
    totalItems,
    omittedItems: Math.max(0, totalItems - shownItems.length),
    items: shownItems,
    totalMemories: memories.length,
    memories: shownMemories
  };
}
function formatVaultRelated(res) {
  if (!res?.ok) return res?.error || "\u67E5\u8BE2\u5173\u8054\u5931\u8D25";
  const rows = [`\u7ED3\u6784\u90BB\u63A5\uFF1A[[${res.name}]] (${res.path})`];
  if (res.items.length) {
    rows.push(`\u5173\u8054\u7B14\u8BB0\uFF08\u663E\u793A ${res.items.length} / \u5171 ${res.totalItems} \u7BC7\uFF09\uFF1A`);
    for (const it of res.items) {
      const flags = [it.trust === "verified" ? "\u2713" : "", it.stale ? "\u8FC7\u671F" : ""].filter(Boolean).join(" ");
      rows.push(`- [[${it.name}]] (${it.path})${flags ? ` [${flags}]` : ""} \u2014 ${it.why}`);
    }
    if (res.omittedItems > 0) rows.push(`  \uFF08\u5DF2\u7701\u7565 ${res.omittedItems} \u7BC7\u5173\u8054\u7B14\u8BB0\uFF0C\u53EF\u52A0\u5927 k \u67E5\u770B\uFF09`);
  } else {
    rows.push("\u5173\u8054\u7B14\u8BB0\uFF1A\u6682\u65E0\u663E\u5F0F\u7ED3\u6784\u8FB9\u6216\u975E\u79C1\u5BC6\u53CD\u94FE\u3002");
  }
  if (res.memories.length) {
    rows.push(`\u5173\u8054\u957F\u671F\u8BB0\u5FC6\uFF08\u663E\u793A ${res.memories.length} / \u5171 ${res.totalMemories} \u6761\uFF09\uFF1A`);
    for (const m of res.memories) rows.push(`- [[${m.name}]] (${m.id}) \u2014 ${m.why}\uFF1A${m.text}`);
  }
  return rows.join("\n");
}
function loadVaultAliasMap(vault, indexOpts = {}) {
  const idx = loadVaultIndex(vault, { ...indexOpts, disableFts: true });
  const items = [];
  for (const meta of idx.byPath.values()) {
    if (!meta || meta.private || meta.isGenerated || !meta.aliases?.length) continue;
    items.push({ path: meta.path, name: meta.name, aliases: meta.aliases });
  }
  const relMemDir = path9.relative(vault, memoryDirOf(vault, { configDir: indexOpts?.configDir || "" })).replace(/\\/g, "/");
  return buildConceptAliasMap(items, {
    excludedDirs: idx.excludedDirs || [],
    memoryDir: relMemDir || DEFAULT_PATHS.memoryDir
  });
}
function collectCitationClaims(entry) {
  const claims = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (claim) => {
    if (!claim?.ref) return;
    const key = `${claim.ref}|${claim.quote || ""}`;
    if (seen.has(key)) return;
    seen.add(key);
    claims.push(claim);
  };
  for (const fn of Array.isArray(entry?.footnotes) ? entry.footnotes : []) {
    if (!fn?.ref) continue;
    push({
      id: `[^${fn.id}]`,
      ref: fn.ref,
      target: fn.target || fn.ref.split("#")[0].trim(),
      blockId: fn.blockId || "",
      sourceKind: "",
      from: 0,
      to: 0,
      quote: String(fn.quote || "").trim(),
      quoted: Boolean(String(fn.quote || "").trim()),
      anchored: fn.ref.includes("#^")
    });
  }
  for (const raw of Array.isArray(entry?.sources) ? entry.sources : []) {
    const parsed = parseSourceLine(raw);
    const ref = /^\[\[([^\]]+)\]\]/.exec(String(raw || "").trim())?.[1]?.split("|")[0]?.trim() || "";
    if (!ref) continue;
    push({
      id: parsed.blockId ? `^${parsed.blockId}` : ref,
      ref,
      target: parsed.target || ref.split("#")[0].trim(),
      blockId: parsed.blockId || "",
      sourceKind: parsed.kind || "",
      from: Number(parsed.from) || 0,
      to: Number(parsed.to) || 0,
      quote: String(parsed.quote || "").trim(),
      quoted: Boolean(parsed.quoted && String(parsed.quote || "").trim()),
      anchored: ref.includes("#^")
    });
  }
  return claims;
}
var VERIFY_REASON_LABELS = {
  "anchor-drifted": "\u951A\u70B9\u6F02\u79FB",
  "quote-mismatch": "\u5F15\u6587\u4E0D\u5339\u914D",
  "private-blocked": "\u79C1\u5BC6\u53D7\u9650",
  "source-missing": "\u6765\u6E90\u7F3A\u5931"
};
function verifyMemoryCitations(vault, entry, { indexOpts = {}, maxLines = 120, maxChars = 6e3 } = {}) {
  if (!vault || !entry || entry.private) {
    return { level: "L0", unverifiable: false, verifiedCount: 0, anchoredCount: 0, unverifiableCount: 0, items: [] };
  }
  const claims = collectCitationClaims(entry).slice(0, 6);
  if (!claims.length) {
    return { level: "L0", unverifiable: false, verifiedCount: 0, anchoredCount: 0, unverifiableCount: 0, items: [] };
  }
  const items = [];
  let verifiedCount = 0;
  let anchoredCount = 0;
  let unverifiableCount = 0;
  for (const claim of claims) {
    const readOpts = {
      maxLines,
      maxChars,
      indexOpts,
      .../#\^mem-/i.test(claim.ref) || claim.quoted && claim.sourceKind === "AI \u8BB0\u5F55" ? { includeAiLogs: true } : {}
    };
    const res = !claim.anchored && claim.from > 0 && claim.to >= claim.from ? vaultRead(vault, `[[${claim.target}]]`, { ...readOpts, startLine: claim.from, endLine: claim.to }) : vaultRead(vault, `[[${claim.ref}]]`, readOpts);
    if (!res?.ok) {
      unverifiableCount++;
      const reason = res?.blockedPrivate ? "private-blocked" : claim.blockId && String(res?.error || "").includes("\u951A\u70B9") ? "anchor-drifted" : "source-missing";
      items.push({ id: claim.id, ref: claim.ref, quote: claim.quote, status: "unverifiable", level: "unverifiable", reason });
      continue;
    }
    if (claim.quote) {
      if (matchVerbatimQuote(claim.quote, res.content)) {
        verifiedCount++;
        items.push({ id: claim.id, ref: claim.ref, quote: claim.quote, status: "verified", level: "L2", reason: "ok" });
      } else {
        unverifiableCount++;
        items.push({ id: claim.id, ref: claim.ref, quote: claim.quote, status: "unverifiable", level: "unverifiable", reason: "quote-mismatch" });
      }
      continue;
    }
    anchoredCount++;
    items.push({ id: claim.id, ref: claim.ref, quote: "", status: "anchored", level: "L1", reason: "anchored-only" });
  }
  const level = verifiedCount > 0 ? "L2" : anchoredCount > 0 ? "L1" : "L0";
  return {
    level,
    unverifiable: unverifiableCount > 0,
    verifiedCount,
    anchoredCount,
    unverifiableCount,
    items
  };
}
function formatCitationVerification(report) {
  const items = Array.isArray(report?.items) ? report.items : [];
  if (!items.length) return "L0\uFF08\u65E0\u5E93\u5185\u6765\u6E90\uFF09";
  const verifiedCount = Number(report.verifiedCount) || 0;
  const anchoredCount = Number(report.anchoredCount) || 0;
  const unverifiableCount = Number(report.unverifiableCount) || 0;
  if (unverifiableCount === 0) {
    if (verifiedCount > 0) return `L2\uFF08\u9010\u5B57\u6838\u9A8C\u901A\u8FC7 ${verifiedCount}/${items.length}\uFF09`;
    if (anchoredCount > 0) return `L1\uFF08\u6765\u6E90\u951A\u70B9\u53EF\u8FBE ${anchoredCount}/${items.length}\uFF0C\u65E0\u9010\u5B57\u5F15\u6587\uFF09`;
    return "L0\uFF08\u65E0\u5E93\u5185\u6765\u6E90\uFF09";
  }
  const reasons = [...new Set(items.filter((it) => it.status === "unverifiable").map((it) => VERIFY_REASON_LABELS[it.reason] || it.reason))];
  const reasonText = reasons.join("\u3001") || "\u65E0\u6CD5\u6838\u5B9E";
  const passed = verifiedCount + anchoredCount;
  return passed > 0 ? `${report.level}\uFF08\u901A\u8FC7 ${passed}/${items.length}\uFF0C\u53E6\u6709 ${unverifiableCount} \u6761\u65E0\u6CD5\u6838\u5B9E\uFF1A${reasonText}\uFF09` : `\u65E0\u6CD5\u6838\u5B9E\uFF08${unverifiableCount}/${items.length}\uFF1A${reasonText}\uFF09`;
}
function resolveMemorySourceExcerpt(vault, entry, { maxLines = 6, maxChars = 420, indexOpts = {} } = {}) {
  if (!vault || !entry || entry.private) return "";
  const candidates = collectCitationClaims(entry).filter((source) => source.ref && (source.anchored || source.quoted && source.from > 0 && source.to >= source.from));
  if (!candidates.length) return "";
  candidates.sort((a, b) => Number(b.anchored) - Number(a.anchored));
  const compact = (text) => String(text || "").replace(/\s+/g, " ").trim();
  for (const source of candidates.slice(0, 3)) {
    const opts = {
      maxLines,
      maxChars,
      indexOpts,
      .../#\^mem-/i.test(source.ref) || source.quoted && source.sourceKind === "AI \u8BB0\u5F55" ? { includeAiLogs: true } : {}
    };
    const quote = compact(source.quote);
    const format = (res, link) => {
      if (!res?.ok || !res.content) return "";
      const excerpt = compact(res.content);
      if (!excerpt || quote && !matchVerbatimQuote(quote, res.content)) return "";
      const clipped = excerpt.length > maxChars ? `${excerpt.slice(0, maxChars - 1)}\u2026` : excerpt;
      return `[[${link}]] \u2014 ${clipped}`;
    };
    if (source.anchored) {
      const anchored = format(vaultRead(vault, `[[${source.ref}]]`, opts), source.ref);
      if (anchored) return anchored;
    }
    if (!quote || source.from <= 0 || source.to < source.from) continue;
    const target = source.target;
    const byLine = vaultRead(vault, `[[${target}]]`, { ...opts, startLine: source.from, endLine: source.to });
    const verified = format(byLine, target);
    if (verified) return `${verified}\uFF08\u7B2C ${source.from}\u2014${source.to} \u884C\u6838\u5BF9\uFF09`;
  }
  return "\u65E0\u6CD5\u5B9A\u4F4D\u53EF\u6838\u9A8C\u7684\u539F\u6587\u6458\u5F55\uFF08\u951A\u70B9\u3001\u884C\u53F7\u6216\u539F\u6587\u53EF\u80FD\u5DF2\u53D8\u66F4\uFF09";
}

// src/context-core/task-handoff.js
import { execFileSync } from "node:child_process";
import { createHash as createHash6 } from "node:crypto";
import fs8 from "node:fs";
import os2 from "node:os";
import path10 from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var HANDOFF_PROPOSALS_DIR = DEFAULT_PATHS.handoffDir;
var FIELD_PATTERNS = [
  { key: "constraints", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:🚧\s*|🔒\s*)?(?:\*\*|__)?(?:(?:🚧|🔒)\s*)?(?:硬约束|约束|Constraints?)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "rejectedApproaches", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:🚫\s*)?(?:\*\*|__)?(?:🚫\s*)?(?:已否定方案|已否定|避免|Rejected(?:\s+Approaches?)?)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "deliverables", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:📦\s*)?(?:\*\*|__)?(?:📦\s*)?(?:产物|Artifacts?|Deliverables?)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "done", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:✅\s*)?(?:\*\*|__)?(?:✅\s*)?(?:已完成|Done)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "checks", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:🧪\s*)?(?:\*\*|__)?(?:🧪\s*)?(?:验证|Verified|Checks?)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "next", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:⏭️?\s*)?(?:\*\*|__)?(?:⏭️?\s*)?(?:待办|Next|Todo)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "cwd", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:📁\s*)?(?:\*\*|__)?(?:📁\s*)?(?:工作目录|CWD)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "version", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:📌\s*)?(?:\*\*|__)?(?:📌\s*)?(?:版本|Branch|Commit|Version)(?:\*\*|__)?\s*[：:]\s*(.*)$/i }
];
var BULLET_CONTENT_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
var ANSWER_LINK_RE = /\[\[([^\]|\n#]+\/Answers\/[^\]|#]+)(?:#[^\]|\n]*)?(?:\|[^\]]*)?\]\]/i;
var VERSION_HINT_RE = /\((v\d+(?:\.\d+)*|r\d+|@[a-z0-9._-]+)\)\s*$|@([a-f0-9]{7,40}|v\d+(?:\.\d+)*)\b/i;
function stripWrappingQuotesAndTicks(s) {
  return String(s || "").trim().replace(/^`([^`]+)`$/, "$1").replace(/^["'](.*)["']$/, "$1").trim();
}
function parseDeliverableItem(rawText) {
  const clean = cleanUserNoteLine(String(rawText || "").trim());
  if (!clean) return null;
  let extractedPath = "";
  let label = "";
  let isWikilink = false;
  let isExternal = false;
  const mdLink = /\[([^\]]*)\]\(([^)\s]+(?:\s+[^)]*)?)\)/.exec(clean);
  if (mdLink) {
    label = mdLink[1].trim();
    const target = mdLink[2].trim();
    if (/^https?:\/\//i.test(target)) {
      isExternal = true;
      extractedPath = target;
    } else if (/^file:\/\//i.test(target)) {
      try {
        extractedPath = fileURLToPath2(target.split("#")[0]);
      } catch {
        extractedPath = safeDecodeUri(target.replace(/^file:\/\//i, "").split("#")[0]);
      }
    } else {
      extractedPath = safeDecodeUri(target.split("#")[0]);
    }
  } else {
    const codeMatch = /`([^`]+)`/.exec(clean);
    if (codeMatch && (/[\\/]/.test(codeMatch[1]) || /\.[a-z0-9]{1,8}$/i.test(codeMatch[1]))) {
      extractedPath = codeMatch[1].trim();
    } else {
      const wikiMatch = /\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/.exec(clean);
      if (wikiMatch) {
        isWikilink = true;
        extractedPath = wikiMatch[1].trim();
        label = (wikiMatch[3] || wikiMatch[1]).trim();
      } else {
        const urlMatch = /(https?:\/\/[^\s,，;；()（）]+)/i.exec(clean);
        if (urlMatch) {
          isExternal = true;
          extractedPath = urlMatch[1].trim();
        } else {
          const bareMatch = /((?:~\/|\.\.?\/|\/|[A-Za-z]:[\\/])[^\s,，;；()（）]+|(?:[\w.-]+\/)+[\w.-]+|(?:^|[\s:：])([\w.-]+\.[A-Za-z0-9]{1,8})(?=\s|$|[,，;；()（）]))/.exec(clean);
          if (bareMatch) extractedPath = (bareMatch[2] || bareMatch[1]).trim();
        }
      }
    }
  }
  let version = "";
  const vm = VERSION_HINT_RE.exec(clean);
  if (vm) version = (vm[1] || vm[2] || "").replace(/^@/, "").trim();
  return {
    raw: clean,
    label: label || (extractedPath ? path10.basename(extractedPath) : clean),
    path: extractedPath,
    version,
    isWikilink,
    isExternal
  };
}
function parseTaskHandoff(blockText = "", dataDir) {
  const lines = String(blockText || "").replace(/\r\n/g, "\n").split("\n");
  const fenced = fencedLines(lines);
  const constraints = [];
  const rejectedApproaches = [];
  const deliverables = [];
  const done = [];
  const checks = [];
  const next = [];
  const answers = [];
  let cwd = "";
  let version = "";
  let sawHandoffHeader = false;
  let activeField = "";
  let activeIndent = -1;
  const pushAnswer = (ref) => {
    const clean = normalizeRelPath(ref);
    if (clean && !answers.includes(clean)) answers.push(clean);
  };
  const pushFieldValue = (key, rawVal) => {
    const val = cleanUserNoteLine(String(rawVal || "").trim());
    if (!val) return;
    if (key === "cwd") {
      if (!cwd) cwd = stripWrappingQuotesAndTicks(val);
    } else if (key === "version") {
      if (!version) version = stripWrappingQuotesAndTicks(val);
    } else if (key === "constraints") {
      constraints.push(val);
    } else if (key === "rejectedApproaches") {
      rejectedApproaches.push(val);
    } else if (key === "deliverables") {
      const item = parseDeliverableItem(val);
      if (item) deliverables.push(item);
    } else if (key === "done") {
      done.push(val);
    } else if (key === "checks") {
      checks.push(val);
    } else if (key === "next") {
      next.push(val);
    }
  };
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const rawLine = lines[i] || "";
    if (!rawLine.trim()) continue;
    const lineIndent = width(rawLine);
    const am = ANSWER_LINK_RE.exec(rawLine);
    if (am && outputLinkKind(am[1], dataDir) === "answersDir") pushAnswer(am[1]);
    if (isHandoffHeaderLine(rawLine)) {
      sawHandoffHeader = true;
      activeField = "";
      activeIndent = lineIndent;
      continue;
    }
    let matchedField = false;
    for (const { key, re } of FIELD_PATTERNS) {
      const fm = re.exec(rawLine);
      if (!fm) continue;
      matchedField = true;
      activeField = key;
      activeIndent = lineIndent;
      if (fm[1]?.trim()) pushFieldValue(key, fm[1]);
      break;
    }
    if (matchedField) continue;
    if (activeField && lineIndent > activeIndent) {
      const bm = BULLET_CONTENT_RE.exec(rawLine);
      const childVal = bm ? bm[1] : rawLine.trim();
      if (childVal) pushFieldValue(activeField, childVal);
    } else if (lineIndent <= activeIndent) {
      activeField = "";
      activeIndent = -1;
    }
  }
  const hasHandoff = Boolean(
    sawHandoffHeader || cwd || version || constraints.length || rejectedApproaches.length || deliverables.length || done.length || checks.length || next.length
  );
  return {
    hasHandoff,
    cwd,
    version,
    constraints,
    rejectedApproaches,
    deliverables,
    done,
    checks,
    next,
    answers
  };
}
function resolveCandidateFilePath(targetPath, { isWikilink = false, cwd = "", vaultPath = "", homeDir = os2.homedir() } = {}) {
  if (!targetPath) return "";
  if (isWikilink) {
    if (!vaultPath) return "";
    const norm = normalizeRelPath(targetPath);
    const hasExt = /\.[a-z0-9]{1,8}$/i.test(norm);
    const withMd = hasExt ? norm : `${norm}.md`;
    const candMd = path10.resolve(vaultPath, withMd);
    if (fs8.existsSync(candMd)) return candMd;
    const candRaw = path10.resolve(vaultPath, norm);
    return fs8.existsSync(candRaw) ? candRaw : candMd;
  }
  const expanded = expandHome(targetPath, homeDir);
  if (path10.isAbsolute(expanded) || /^[A-Za-z]:[\\/]/.test(expanded)) {
    return path10.normalize(expanded);
  }
  const bases = [cwd, vaultPath].filter(Boolean);
  for (const base of bases) {
    const cand = path10.resolve(base, expanded);
    if (fs8.existsSync(cand)) return cand;
  }
  return bases.length ? path10.resolve(bases[0], expanded) : expanded;
}
function verifyDeliverables(deliverables = [], { cwd = "", vaultPath = "", homeDir = os2.homedir() } = {}) {
  const items = [];
  let readyCount = 0;
  let totalLocal = 0;
  let externalCount = 0;
  for (const rawItem of deliverables || []) {
    const item = typeof rawItem === "string" ? parseDeliverableItem(rawItem) : rawItem;
    if (!item) continue;
    if (item.isExternal) {
      externalCount++;
      items.push({ ...item, status: "external", resolvedPath: item.path });
      continue;
    }
    if (!item.path) {
      items.push({ ...item, status: "unverified", resolvedPath: "" });
      continue;
    }
    totalLocal++;
    const resolvedPath = resolveCandidateFilePath(item.path, {
      isWikilink: Boolean(item.isWikilink),
      cwd,
      vaultPath,
      homeDir
    });
    let st = null;
    try {
      st = resolvedPath ? fs8.statSync(resolvedPath) : null;
    } catch {
      st = null;
    }
    if (!st) {
      items.push({ ...item, status: "missing", resolvedPath });
      continue;
    }
    const mtimeIso = st.mtime instanceof Date ? st.mtime.toISOString() : "";
    if (st.isDirectory()) {
      readyCount++;
      items.push({ ...item, status: "ready", isDirectory: true, sizeBytes: 0, mtimeIso, resolvedPath });
      continue;
    }
    if (st.size === 0) {
      items.push({ ...item, status: "empty", isDirectory: false, sizeBytes: 0, mtimeIso, resolvedPath });
      continue;
    }
    readyCount++;
    items.push({ ...item, status: "ready", isDirectory: false, sizeBytes: st.size, mtimeIso, resolvedPath });
  }
  let deliveryStatus = "reply-only";
  if (totalLocal > 0) {
    if (readyCount === totalLocal) deliveryStatus = "delivered";
    else if (readyCount > 0) deliveryStatus = "partial";
    else deliveryStatus = "missing";
  } else if (externalCount > 0) {
    deliveryStatus = "delivered";
  }
  return {
    items,
    readyCount,
    totalLocal,
    externalCount,
    deliveryStatus
  };
}
function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
function isGitWorktreeDir(dir) {
  const raw = String(dir || "").trim();
  if (!raw) return false;
  try {
    let cur = path10.resolve(expandHome(raw));
    while (cur) {
      const dotGit = path10.join(cur, ".git");
      const st = fs8.lstatSync(dotGit, { throwIfNoEntry: false });
      if (st) {
        if (st.isDirectory()) return false;
        if (!st.isFile()) return false;
        const fd = fs8.openSync(dotGit, "r");
        try {
          const buf = Buffer.alloc(512);
          const n = fs8.readSync(fd, buf, 0, 512, 0);
          const head = buf.slice(0, n).toString("utf8");
          return /^gitdir:\s*.*[/\\]worktrees[/\\]/im.test(head);
        } finally {
          fs8.closeSync(fd);
        }
      }
      const parent = path10.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch {
  }
  return false;
}
function inspectGitWorktree(cwd, { maxFiles = 20, timeoutMs = 2e3 } = {}) {
  const raw = String(cwd || "").trim();
  if (!raw) return null;
  const resolved = path10.resolve(expandHome(raw));
  if (!fs8.existsSync(resolved)) return null;
  let statusOut = "";
  try {
    statusOut = execFileSync("git", ["status", "--porcelain=v1", "-b"], {
      cwd: resolved,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    });
  } catch {
    return null;
  }
  const rows = String(statusOut || "").replace(/\r\n/g, "\n").split("\n").filter((l) => l.length > 0);
  let branch = "";
  const dirtyRows = [];
  for (const row of rows) {
    if (!branch && row.startsWith("## ")) {
      const header = row.slice(3).trim();
      const unborn = /^No commits yet on (.+)$/.exec(header);
      if (unborn) branch = unborn[1].trim();
      else if (/^HEAD \(no branch\)/i.test(header)) branch = "HEAD (detached)";
      else branch = header.split("...")[0].trim();
      continue;
    }
    if (!row.startsWith("## ")) dirtyRows.push(row.replace(/\r$/, ""));
  }
  let head = "";
  try {
    head = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: resolved,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true
    }).trim();
  } catch {
    head = "";
  }
  const cap = Math.max(1, Number(maxFiles) || 20);
  return {
    branch,
    head,
    isWorktree: isGitWorktreeDir(resolved),
    dirtyFiles: dirtyRows.slice(0, cap),
    totalDirty: dirtyRows.length
  };
}
function formatHandoffSection(parsed = null, { verified = null, prevAgent = "", prevCwd = "", prevState = "", latestConclusion = "", answerRefs = [], gitState = null, lang = "zh" } = {}) {
  const isEn = lang === "en";
  const t = (zh, en) => cx(lang, zh, en);
  const hasParsed = Boolean(parsed?.hasHandoff);
  const refs = Array.isArray(answerRefs) ? answerRefs.filter(Boolean) : [];
  if (!hasParsed && !prevAgent && !prevCwd && !latestConclusion && !refs.length && !(gitState && gitState.totalDirty > 0)) return "";
  const lines = [t("\u4EFB\u52A1\u4EA4\u63A5\u4E0A\u4E0B\u6587\uFF08\u8BF7\u57FA\u4E8E\u5DF2\u6709\u8FDB\u5EA6\u4E0E\u4EA7\u7269\u7EE7\u7EED\uFF0C\u52FF\u4ECE\u96F6\u91CD\u505A\uFF09\uFF1A", "Task Handoff Context (continue from existing progress and deliverables; do not restart from scratch):")];
  if (prevAgent || prevState) {
    const bits = [
      prevAgent ? t(`\u4E0A\u4E00\u68D2\uFF1A${prevAgent}`, `Previous agent: ${prevAgent}`) : "",
      prevState ? t(`\u505C\u4E0B\u72B6\u6001\uFF1A${prevState}`, `Stopped state: ${prevState}`) : ""
    ].filter(Boolean);
    lines.push(`- ${bits.join(" \xB7 ")}`);
  }
  const effectiveCwd = parsed?.cwd || prevCwd;
  if (effectiveCwd) lines.push(t(`- \u5DE5\u4F5C\u76EE\u5F55\uFF1A\`${effectiveCwd}\``, `- Working directory: \`${effectiveCwd}\``));
  if (parsed?.version) lines.push(t(`- \u7248\u672C / \u5206\u652F\uFF1A${parsed.version}`, `- Version / branch: ${parsed.version}`));
  if (gitState) {
    const wt = gitState.isWorktree ? t("\uFF08git worktree\uFF09", " (git worktree)") : "";
    lines.push(t(
      `- Git \u72B6\u6001\uFF1A\u5206\u652F \`${gitState.branch || "HEAD"}\`${gitState.head ? ` @ \`${gitState.head}\`` : ""}${wt}`,
      `- Git status: branch \`${gitState.branch || "HEAD"}\`${gitState.head ? ` @ \`${gitState.head}\`` : ""}${wt}`
    ));
    if (gitState.totalDirty > 0) {
      lines.push(t(
        `- \u672A\u63D0\u4EA4\u6539\u52A8\uFF08${gitState.totalDirty} \u9879\uFF0C\u8BF7\u76F4\u63A5\u5728\u5F53\u524D\u76EE\u5F55\u57FA\u7840\u4E0A\u7EE7\u7EED\uFF0C\u52FF\u4E22\u5F03\u5DF2\u6709\u6539\u52A8\uFF09\uFF1A`,
        `- Uncommitted changes (${gitState.totalDirty} files; continue on top of them and do not discard):`
      ));
      for (const item of gitState.dirtyFiles || []) lines.push(`  - \`${item}\``);
      if (gitState.totalDirty > (gitState.dirtyFiles?.length || 0)) {
        const more = gitState.totalDirty - gitState.dirtyFiles.length;
        lines.push(t(`  - \u2026\u5176\u4F59 ${more} \u9879`, `  - \u2026${more} more`));
      }
    } else {
      lines.push(t("- \u5DE5\u4F5C\u533A\u72B6\u6001\uFF1A\u5E72\u51C0\uFF08\u65E0\u672A\u63D0\u4EA4\u6539\u52A8\uFF09", "- Working tree: clean"));
    }
  }
  const checked = verified || (parsed?.deliverables?.length ? { items: parsed.deliverables.map((d) => ({ ...d, status: "unverified" })), readyCount: 0, totalLocal: 0, deliveryStatus: "reply-only" } : null);
  if (checked?.items?.length) {
    const statusText = checked.totalLocal > 0 ? t(`\u5DF2\u843D\u76D8 ${checked.readyCount}/${checked.totalLocal}`, `${checked.readyCount}/${checked.totalLocal} on disk`) : checked.externalCount > 0 ? t(`\u5916\u94FE ${checked.externalCount} \u9879`, `${checked.externalCount} external link(s)`) : t("\u4EC5\u56DE\u590D\uFF08\u672A\u767B\u8BB0\u53EF\u6821\u9A8C\u8DEF\u5F84\uFF09", "Reply only (no verifiable path)");
    lines.push(t(`- \u4EA7\u7269\u4EA4\u4ED8\u72B6\u6001\uFF1A${statusText}`, `- Deliverables: ${statusText}`));
    for (const item of checked.items) {
      const verTag = item.version ? isEn ? ` (${item.version})` : `\uFF08${item.version}\uFF09` : "";
      if (item.status === "ready") {
        const meta = item.isDirectory ? t(`\u76EE\u5F55${item.mtimeIso ? `\uFF0C\u66F4\u65B0\u4E8E ${item.mtimeIso}` : ""}`, `dir${item.mtimeIso ? `, updated ${item.mtimeIso}` : ""}`) : t(`${formatByteSize(item.sizeBytes)}${item.mtimeIso ? `\uFF0C\u66F4\u65B0\u4E8E ${item.mtimeIso}` : ""}`, `${formatByteSize(item.sizeBytes)}${item.mtimeIso ? `, updated ${item.mtimeIso}` : ""}`);
        lines.push(t(`  - [\u5DF2\u5C31\u7EEA] ${item.label}${verTag}\uFF1A\`${item.resolvedPath || item.path}\`\uFF08${meta}\uFF09`, `  - [ready] ${item.label}${verTag}: \`${item.resolvedPath || item.path}\` (${meta})`));
      } else if (item.status === "empty") {
        lines.push(t(`  - [\u7A7A\u6587\u4EF6] ${item.label}${verTag}\uFF1A\`${item.resolvedPath || item.path}\`\uFF080 B\uFF0C\u8BF7\u6838\u5BF9\u662F\u5426\u672A\u5199\u5165\u5B8C\u6210\uFF09`, `  - [empty] ${item.label}${verTag}: \`${item.resolvedPath || item.path}\` (0 B; verify write completed)`));
      } else if (item.status === "missing") {
        lines.push(t(`  - [\u7F3A\u5931] ${item.label}${verTag}\uFF1A\`${item.resolvedPath || item.path}\`\uFF08\u78C1\u76D8\u672A\u627E\u5230\uFF0C\u52FF\u5047\u5B9A\u5DF2\u5B8C\u6210\uFF09`, `  - [missing] ${item.label}${verTag}: \`${item.resolvedPath || item.path}\` (not found on disk; do not assume complete)`));
      } else if (item.status === "external") {
        lines.push(t(`  - [\u5916\u94FE] ${item.label}${verTag}\uFF1A${item.path}`, `  - [external] ${item.label}${verTag}: ${item.path}`));
      } else {
        lines.push(t(`  - [\u5F85\u6838\u5B9E] ${item.raw}`, `  - [unverified] ${item.raw}`));
      }
    }
  } else if (hasParsed || prevAgent) {
    lines.push(t("- \u4EA7\u7269\u4EA4\u4ED8\u72B6\u6001\uFF1A\u4EC5\u56DE\u590D\uFF08\u672A\u767B\u8BB0\u4EA7\u7269\uFF09", "- Deliverables: reply only (none listed)"));
  }
  if (parsed?.constraints?.length) {
    lines.push(t("- \u786C\u7EA6\u675F\uFF1A", "- Hard constraints:"));
    for (const c of parsed.constraints) lines.push(`  - ${c}`);
  }
  if (parsed?.rejectedApproaches?.length) {
    lines.push(t("- \u5DF2\u5426\u5B9A\u65B9\u6848\uFF08\u52FF\u91CD\u8BD5\uFF09\uFF1A", "- Rejected approaches (do not retry):"));
    for (const r of parsed.rejectedApproaches) lines.push(`  - ${r}`);
  }
  if (parsed?.done?.length) {
    lines.push(t(`- \u5DF2\u5B8C\u6210\uFF1A${parsed.done.join("\uFF1B")}`, `- Completed: ${parsed.done.join("; ")}`));
  }
  if (parsed?.checks?.length) {
    lines.push(t(`- \u5DF2\u8DD1\u9A8C\u8BC1\uFF1A${parsed.checks.join("\uFF1B")}`, `- Checks: ${parsed.checks.join("; ")}`));
  }
  if (parsed?.next?.length) {
    lines.push(t(`- \u5F85\u529E / \u4E0B\u4E00\u68D2\uFF1A${parsed.next.join("\uFF1B")}`, `- Next steps: ${parsed.next.join("; ")}`));
  }
  if (latestConclusion) {
    lines.push(t(
      `- \u4E0A\u4E00\u68D2\u7ED3\u8BBA\u6458\u8981\uFF1A${String(latestConclusion).replace(/\s+/g, " ").trim().slice(0, 400)}`,
      `- Previous summary: ${String(latestConclusion).replace(/\s+/g, " ").trim().slice(0, 400)}`
    ));
  }
  if (refs.length) {
    lines.push(t(
      `- \u5B8C\u6574\u56DE\u7B54\u5F52\u6863\uFF1A${refs.map((r) => `\`${r}\``).join("\u3001")}`,
      `- Full reply archives: ${refs.map((r) => `\`${r}\``).join(", ")}`
    ));
  }
  return lines.join("\n");
}
function asArray(val) {
  if (Array.isArray(val)) return val.map((v) => String(v || "").trim()).filter(Boolean);
  const single = String(val || "").trim();
  return single ? [single] : [];
}
function renderHandoffTemplate({
  indent = "  ",
  cwd = "",
  version = "",
  constraints = [],
  rejectedApproaches = [],
  deliverables = [],
  done = [],
  checks = [],
  next = [],
  agent = "",
  summary = ""
} = {}) {
  const childIndent = `${indent}  `;
  const headerTag = [agent ? `\u6765\u81EA ${agent}` : "", summary ? String(summary).replace(/\s+/g, " ").trim() : ""].filter(Boolean).join(" \xB7 ");
  const lines = [`${indent}- \u{1F501} \u4EA4\u63A5\uFF1A${headerTag ? ` ${headerTag}` : ""}`.replace(/：\s+/, "\uFF1A ")];
  if (!headerTag) lines[0] = `${indent}- \u{1F501} \u4EA4\u63A5\uFF1A`;
  if (cwd) lines.push(`${childIndent}- \u{1F4C1} \u5DE5\u4F5C\u76EE\u5F55\uFF1A\`${String(cwd).trim()}\``);
  if (version) lines.push(`${childIndent}- \u{1F4CC} \u7248\u672C\uFF1A${String(version).trim()}`);
  const constraintList = asArray(constraints);
  for (const c of constraintList) lines.push(`${childIndent}- \u{1F512} \u786C\u7EA6\u675F\uFF1A${c}`);
  const rejectedList = asArray(rejectedApproaches);
  for (const r of rejectedList) lines.push(`${childIndent}- \u{1F6AB} \u5DF2\u5426\u5B9A\u65B9\u6848\uFF1A${r}`);
  const delivList = asArray(deliverables);
  if (delivList.length) {
    for (const d of delivList) lines.push(`${childIndent}- \u{1F4E6} \u4EA7\u7269\uFF1A${d}`);
  } else {
    lines.push(`${childIndent}- \u{1F4E6} \u4EA7\u7269\uFF1A`);
  }
  const doneList = asArray(done);
  if (doneList.length) {
    for (const d of doneList) lines.push(`${childIndent}- \u2705 \u5DF2\u5B8C\u6210\uFF1A${d}`);
  } else {
    lines.push(`${childIndent}- \u2705 \u5DF2\u5B8C\u6210\uFF1A`);
  }
  const checkList = asArray(checks);
  if (checkList.length) {
    for (const c of checkList) lines.push(`${childIndent}- \u{1F9EA} \u9A8C\u8BC1\uFF1A${c}`);
  } else {
    lines.push(`${childIndent}- \u{1F9EA} \u9A8C\u8BC1\uFF1A`);
  }
  const nextList = asArray(next);
  if (nextList.length) {
    for (const n of nextList) lines.push(`${childIndent}- \u23ED\uFE0F \u5F85\u529E\uFF1A${n}`);
  } else {
    lines.push(`${childIndent}- \u23ED\uFE0F \u5F85\u529E\uFF1A`);
  }
  return lines.join("\n");
}
function sanitizeSlug(raw, maxLen = 32) {
  const cleaned = String(raw || "").replace(/^.*\//, "").replace(/\.md$/i, "").replace(/[^\p{L}\p{N}_-]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, maxLen) || "task";
  return guardWinReservedFilename(cleaned);
}
var EXACT_BLOCK_ANCHOR_RE = /#\^([A-Za-z0-9_-]+)$/;
function normalizeCanonicalTaskId(rawRef = "") {
  const trimmed = String(rawRef || "").trim();
  const unwrapped = trimmed.replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim().replace(/\\/g, "/");
  if (!unwrapped) {
    return { canonicalTaskId: "", taskSlug: "task", taskIdHash8: "00000000", blockId: "", noteStem: "" };
  }
  const anchorMatch = EXACT_BLOCK_ANCHOR_RE.exec(unwrapped);
  const blockId = anchorMatch ? anchorMatch[1] : "";
  const notePart = anchorMatch ? unwrapped.slice(0, anchorMatch.index).trim() : unwrapped;
  const noteStem = notePart ? normalizeRelPath(notePart).replace(/\.md$/i, "") : "";
  const canonicalTaskId = blockId ? noteStem ? `${noteStem}#^${blockId}` : `#^${blockId}` : noteStem;
  const taskIdHash8 = createHash6("sha256").update(canonicalTaskId.toLowerCase()).digest("hex").slice(0, 8);
  const taskSlug = sanitizeSlug(blockId || noteStem || canonicalTaskId, 24);
  return { canonicalTaskId, taskSlug, taskIdHash8, blockId, noteStem };
}
function exactTaskIdMatch(item, wantRef = "") {
  const want = normalizeCanonicalTaskId(wantRef);
  if (!want.canonicalTaskId) return false;
  const itemTaskIdRaw = String(item?.taskId || "").trim();
  const itemRefRaw = String(item?.taskRef || "").trim();
  const itemNorm = normalizeCanonicalTaskId(itemTaskIdRaw || itemRefRaw);
  if (!itemNorm.canonicalTaskId) return false;
  if (itemNorm.canonicalTaskId.toLowerCase() === want.canonicalTaskId.toLowerCase()) return true;
  if (itemRefRaw) {
    const refNorm = normalizeCanonicalTaskId(itemRefRaw);
    if (refNorm.canonicalTaskId.toLowerCase() === want.canonicalTaskId.toLowerCase()) return true;
    if (want.blockId && refNorm.blockId && refNorm.blockId.toLowerCase() === want.blockId.toLowerCase()) {
      if (!want.noteStem || !refNorm.noteStem || refNorm.noteStem.toLowerCase() === want.noteStem.toLowerCase()) return true;
    }
  }
  if (want.blockId && itemNorm.blockId && itemNorm.blockId.toLowerCase() === want.blockId.toLowerCase()) {
    if (!want.noteStem || !itemNorm.noteStem || itemNorm.noteStem.toLowerCase() === want.noteStem.toLowerCase()) return true;
  }
  return false;
}
function ensureSafeProposalDir(vault, proposalDir) {
  const realVault = realPathSafe(vault);
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const parts = proposalDir.split("/");
  let cur = realVault;
  for (const seg of parts) {
    cur = path10.join(cur, seg);
    const lst = fs8.lstatSync(cur, { throwIfNoEntry: false });
    if (lst) {
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new Error(`\u4EA4\u63A5\u63D0\u6848\u76EE\u5F55\u4E0D\u5B89\u5168\uFF08\u7981\u6B62\u7B26\u53F7\u94FE\u63A5\u6216\u540C\u540D\u6587\u4EF6\uFF09\uFF1A${proposalDir}`);
      }
    } else {
      fs8.mkdirSync(cur, { recursive: true });
    }
  }
  const realDir = realPathSafe(cur);
  if (!isPathContainedIn(realVault, realDir, { caseInsensitive })) {
    throw new Error(`\u4EA4\u63A5\u63D0\u6848\u76EE\u5F55\u8D8A\u754C\uFF1A${proposalDir}`);
  }
  return { realVault, dir: realDir };
}
function checkpointSummaryOf(item) {
  if (!item) return "";
  const parsed = parseTaskHandoff(item.body || "");
  const bits = [];
  if (parsed.done.length) bits.push(`\u5DF2\u5B8C\u6210\uFF1A${parsed.done[0]}`);
  if (parsed.next.length) bits.push(`\u5F85\u529E\uFF1A${parsed.next[0]}`);
  if (!bits.length && item.body) bits.push(String(item.body).replace(/\s+/g, " ").trim().slice(0, 120));
  return bits.join("\uFF1B").slice(0, 180);
}
function parseCheckpointRecord(vault, relPath, absPath, fileName, realVault) {
  const raw = readVaultFileStrict(vault, relPath, { realVault });
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  const { meta } = parseFrontmatterBlock(lines);
  const status = String(meta.status || "").trim().toLowerCase() || "proposed";
  const body = lines.slice(fmEnd).join("\n").trim();
  const parsedBody = parseTaskHandoff(body);
  const taskRef = String(meta.task_ref || "").trim();
  const explicitTaskId = String(meta.task_id || "").trim();
  const taskId = explicitTaskId || normalizeCanonicalTaskId(taskRef).canonicalTaskId;
  const rawRev = Number(meta.revision);
  const revision = Number.isInteger(rawRev) && rawRev >= 0 ? rawRev : 0;
  const rawPrev = Number(meta.prev_revision);
  const prevRevision = Number.isInteger(rawPrev) && rawPrev >= 0 ? rawPrev : Math.max(0, revision - 1);
  const metaList = (val) => Array.isArray(val) ? val.map((x) => String(x || "").trim()).filter(Boolean) : [];
  const constraints = metaList(meta.constraints).length ? metaList(meta.constraints) : parsedBody.constraints;
  const rejectedApproaches = metaList(meta.rejected_approaches).length ? metaList(meta.rejected_approaches) : parsedBody.rejectedApproaches;
  return {
    fileName,
    relPath,
    absPath,
    type: String(meta.type || "handoff-proposal").trim().toLowerCase(),
    status,
    taskId,
    taskRef,
    revision,
    prevRevision,
    idempotencyKey: String(meta.idempotency_key || "").trim(),
    payloadHash: String(meta.payload_hash || "").trim(),
    agent: String(meta.agent || "").trim(),
    cwd: String(meta.cwd || "").trim(),
    version: String(meta.version || "").trim(),
    constraints,
    rejectedApproaches,
    deliveryStatus: String(meta.delivery_status || "").trim(),
    createdAt: String(meta.created_at || "").trim(),
    body,
    raw
  };
}
function writeTaskCheckpoint(vault, {
  configDir = "",
  taskRef = "",
  expectedRevision = void 0,
  idempotencyKey = "",
  agent = "",
  cwd = "",
  version = "",
  constraints = [],
  rejectedApproaches = [],
  deliverables = [],
  done = [],
  checks = [],
  next = [],
  summary = "",
  now = /* @__PURE__ */ new Date()
} = {}) {
  const cleanRef = String(taskRef || "").trim();
  if (!cleanRef) throw new Error("\u7F3A\u5C11\u4EFB\u52A1\u5F15\u7528 task_ref");
  const identity = normalizeCanonicalTaskId(cleanRef);
  if (!identity.canonicalTaskId) throw new Error("\u65E0\u6548\u7684\u4EFB\u52A1\u5F15\u7528 task_ref");
  const constraintArr = asArray(constraints);
  const rejectedArr = asArray(rejectedApproaches);
  const delivArr = asArray(deliverables);
  const doneArr = asArray(done);
  const checkArr = asArray(checks);
  const nextArr = asArray(next);
  const cleanSummary = String(summary || "").trim();
  if (!constraintArr.length && !rejectedArr.length && !delivArr.length && !doneArr.length && !checkArr.length && !nextArr.length && !cleanSummary) {
    throw new Error("\u68C0\u67E5\u70B9\u81F3\u5C11\u9700\u8981\u5305\u542B\u4E00\u9879\u786C\u7EA6\u675F\u3001\u5DF2\u5426\u5B9A\u65B9\u6848\u3001\u4EA7\u7269\u3001\u5DF2\u5B8C\u6210\u4E8B\u9879\u3001\u9A8C\u8BC1\u7ED3\u679C\u3001\u5F85\u529E\u6216\u6458\u8981");
  }
  const parsedDeliverables = delivArr.map(parseDeliverableItem).filter(Boolean);
  const verified = verifyDeliverables(parsedDeliverables, { cwd, vaultPath: vault });
  const proposalDir = resolveDataPaths(readPluginConfig(vault, { configDir })).handoffDir;
  const { dir, realVault } = ensureSafeProposalDir(vault, proposalDir);
  const payloadHash = createHash6("sha256").update(JSON.stringify({
    taskId: identity.canonicalTaskId,
    agent: String(agent || "").trim(),
    cwd: String(cwd || "").trim(),
    version: String(version || "").trim(),
    constraintArr,
    rejectedArr,
    delivArr,
    doneArr,
    checkArr,
    nextArr,
    cleanSummary
  })).digest("hex").slice(0, 16);
  const explicitKey = String(idempotencyKey || "").trim();
  const effectiveKey = explicitKey || payloadHash;
  const existing = listHandoffProposals(vault, {
    taskId: identity.canonicalTaskId,
    includeApplied: true,
    configDir
  });
  const currentRevision = existing.reduce((max, item) => Math.max(max, Number(item.revision) || 0), 0);
  const latest = existing[0] || null;
  const replayHit = explicitKey ? existing.find((item) => item.idempotencyKey && item.idempotencyKey === explicitKey) : latest && latest.payloadHash && latest.payloadHash === payloadHash ? latest : null;
  if (replayHit) {
    return {
      ok: true,
      idempotent: true,
      taskId: identity.canonicalTaskId,
      revision: replayHit.revision,
      prevRevision: replayHit.prevRevision,
      path: replayHit.absPath,
      relPath: replayHit.relPath,
      deliveryStatus: replayHit.deliveryStatus || verified.deliveryStatus,
      verified,
      status: replayHit.status || "proposed"
    };
  }
  if (expectedRevision !== void 0 && expectedRevision !== null) {
    const exp = Number(expectedRevision);
    if (!Number.isInteger(exp) || exp < 0) {
      throw new Error(`expected_revision \u5FC5\u987B\u662F\u975E\u8D1F\u6574\u6570\uFF0C\u6536\u5230\uFF1A${String(expectedRevision)}`);
    }
    if (exp !== currentRevision) {
      return {
        ok: false,
        code: "REVISION_CONFLICT",
        taskId: identity.canonicalTaskId,
        expectedRevision: exp,
        currentRevision,
        latestRelPath: latest?.relPath || "",
        latestSummary: checkpointSummaryOf(latest)
      };
    }
  }
  const dateObj = now instanceof Date ? now : new Date(now);
  const createdAt = Number.isNaN(dateObj.getTime()) ? (/* @__PURE__ */ new Date()).toISOString() : dateObj.toISOString();
  const nextRevision = currentRevision + 1;
  const revTag = String(nextRevision).padStart(4, "0");
  const fileName = `cp-${identity.taskSlug}-${identity.taskIdHash8}-r${revTag}.md`;
  const relPath = `${proposalDir}/${fileName}`;
  const absPath = path10.join(dir, fileName);
  const fm = [
    "---",
    "type: task-checkpoint",
    "status: proposed",
    "generated_by: agent-deck",
    `task_id: ${yamlStr(identity.canonicalTaskId)}`,
    `task_ref: ${yamlStr(cleanRef)}`,
    `revision: ${nextRevision}`,
    `prev_revision: ${currentRevision}`,
    `idempotency_key: ${yamlStr(effectiveKey)}`,
    `payload_hash: ${yamlStr(payloadHash)}`,
    ...agent ? [`agent: ${yamlStr(agent)}`] : [],
    ...cwd ? [`cwd: ${yamlStr(cwd)}`] : [],
    ...version ? [`version: ${yamlStr(version)}`] : [],
    `delivery_status: ${verified.deliveryStatus}`,
    ...constraintArr.length ? ["constraints:", ...constraintArr.map((c) => `  - ${yamlStr(c)}`)] : [],
    ...rejectedArr.length ? ["rejected_approaches:", ...rejectedArr.map((r) => `  - ${yamlStr(r)}`)] : [],
    `created_at: ${yamlStr(createdAt)}`,
    "---"
  ];
  const body = renderHandoffTemplate({
    indent: "",
    cwd,
    version,
    constraints: constraintArr,
    rejectedApproaches: rejectedArr,
    deliverables: delivArr,
    done: doneArr,
    checks: checkArr,
    next: nextArr,
    agent,
    summary: cleanSummary
  });
  const content = `${fm.join("\n")}

${body}
`;
  try {
    fs8.writeFileSync(absPath, content, { encoding: "utf8", flag: "wx" });
  } catch (err) {
    if (err?.code === "EEXIST") {
      try {
        const winner = parseCheckpointRecord(vault, relPath, absPath, fileName, realVault);
        if (explicitKey && winner.idempotencyKey === explicitKey || winner.payloadHash === payloadHash) {
          return {
            ok: true,
            idempotent: true,
            taskId: identity.canonicalTaskId,
            revision: winner.revision,
            prevRevision: winner.prevRevision,
            path: winner.absPath,
            relPath: winner.relPath,
            deliveryStatus: winner.deliveryStatus || verified.deliveryStatus,
            verified,
            status: winner.status || "proposed"
          };
        }
        return {
          ok: false,
          code: "REVISION_CONFLICT",
          taskId: identity.canonicalTaskId,
          expectedRevision: currentRevision,
          currentRevision: Math.max(nextRevision, winner.revision),
          latestRelPath: winner.relPath,
          latestSummary: checkpointSummaryOf(winner)
        };
      } catch {
        return {
          ok: false,
          code: "REVISION_CONFLICT",
          taskId: identity.canonicalTaskId,
          expectedRevision: currentRevision,
          currentRevision: nextRevision,
          latestRelPath: relPath,
          latestSummary: ""
        };
      }
    }
    throw err;
  }
  return {
    ok: true,
    idempotent: false,
    taskId: identity.canonicalTaskId,
    revision: nextRevision,
    prevRevision: currentRevision,
    path: absPath,
    relPath,
    deliveryStatus: verified.deliveryStatus,
    verified,
    status: "proposed"
  };
}
function proposeHandoff(vault, opts = {}) {
  const res = writeTaskCheckpoint(vault, opts);
  if (!res.ok) {
    const err = new Error(`\u68C0\u67E5\u70B9\u7248\u672C\u51B2\u7A81\uFF08\u5F53\u524D revision=${res.currentRevision}\uFF09\uFF1A${res.latestSummary || res.latestRelPath}`);
    err.code = res.code;
    throw err;
  }
  return res;
}
function listHandoffProposals(vault, { taskRef = "", taskId = "", includeApplied = false, configDir = "" } = {}) {
  const currentPaths = resolveDataPaths(readPluginConfig(vault, { configDir }));
  const proposalDirs = [...new Set([
    currentPaths.handoffDir,
    legacyDataPaths(currentPaths.root).handoffDir
  ].filter(Boolean))];
  const realVault = realPathSafe(vault);
  const wantFilter = String(taskId || taskRef || "").trim();
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const proposalDir of proposalDirs) {
    const dir = path10.join(realVault, ...proposalDir.split("/"));
    const lst = fs8.lstatSync(dir, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) continue;
    for (const name2 of fs8.readdirSync(dir)) {
      if (!/\.md$/i.test(name2) || name2.startsWith(".")) continue;
      const relPath = `${proposalDir}/${name2}`;
      const normRel = normalizeRelPath(relPath);
      if (seen.has(normRel)) continue;
      seen.add(normRel);
      try {
        const record = parseCheckpointRecord(vault, relPath, path10.join(dir, name2), name2, realVault);
        if (!includeApplied && record.status !== "proposed") continue;
        if (wantFilter && !exactTaskIdMatch(record, wantFilter)) continue;
        out.push(record);
      } catch {
      }
    }
  }
  out.sort((a, b) => b.revision - a.revision || b.createdAt.localeCompare(a.createdAt) || b.fileName.localeCompare(a.fileName));
  return out;
}

// src/context-core/context-assembler.js
import fs10 from "node:fs";

// src/context-core/mcp-telemetry.js
import { createHash as createHash7 } from "node:crypto";
import fs9 from "node:fs";
import path11 from "node:path";
var TELEMETRY_SCHEMA_VERSION = 1;
var MCP_TRACE_FILE_RE = /^mcp-(\d{4}-\d{2}-\d{2})\.jsonl$/;
var DEFAULT_KEEP_DAYS = 14;
var PRUNE_INTERVAL_MS = 6 * 3600 * 1e3;
var MAX_HITS_READ_BYTES = 512 * 1024;
var MAX_HITS_FILE_BYTES = 2 * 1024 * 1024;
var DEFAULT_HITS_MAX_LINES = 1e4;
function readFileTailUtf8(file, maxBytes = MAX_HITS_READ_BYTES) {
  let fd = -1;
  try {
    const stat = fs9.statSync(file);
    if (!stat.size) return "";
    if (stat.size <= maxBytes) return fs9.readFileSync(file, "utf8");
    fd = fs9.openSync(file, "r");
    const buf = Buffer.alloc(maxBytes);
    const start = stat.size - maxBytes;
    const bytesRead = fs9.readSync(fd, buf, 0, maxBytes, start);
    const text = buf.subarray(0, bytesRead).toString("utf8");
    const nl = text.indexOf("\n");
    return nl >= 0 ? text.slice(nl + 1) : "";
  } finally {
    if (fd >= 0) {
      try {
        fs9.closeSync(fd);
      } catch {
      }
    }
  }
}
var lastPrunedAt = 0;
function DEFAULT_MCP_TRACE_DIR() {
  return path11.join(agentDeckHomeDir(), "traces");
}
function dayStamp(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function hashQuery8(query) {
  const raw = String(query || "").trim();
  if (!raw) return "";
  return createHash7("sha256").update(raw).digest("hex").slice(0, 8);
}
function sanitizeLabel(value, maxLen = 64) {
  return String(value || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}
function hitsFileForVault(vault, indexDir = "") {
  const realVault = realPathSafe(vault || "");
  if (!realVault) return "";
  const dir = indexDir ? path11.resolve(indexDir) : DEFAULT_INDEX_DIR();
  const cacheFile = path11.join(dir, `${vaultIndexKey(realVault)}.json`);
  return vaultHitsFilePath(cacheFile);
}
function pruneOldMcpTraces({ traceDir = "", keepDays = DEFAULT_KEEP_DAYS, nowMs = Date.now() } = {}) {
  const dir = traceDir ? path11.resolve(traceDir) : DEFAULT_MCP_TRACE_DIR();
  try {
    if (!fs9.existsSync(dir)) return 0;
    const cutoff = dayStamp(nowMs - Math.max(1, Number(keepDays) || DEFAULT_KEEP_DAYS) * 864e5);
    let removed = 0;
    for (const file of fs9.readdirSync(dir)) {
      const m = MCP_TRACE_FILE_RE.exec(file);
      if (m && m[1] < cutoff) {
        fs9.rmSync(path11.join(dir, file), { force: true });
        removed++;
      }
    }
    return removed;
  } catch {
    return 0;
  }
}
function recordMcpCall(event = {}, { traceDir = "", nowMs = Date.now(), enabled = void 0 } = {}) {
  const shouldWrite = enabled !== void 0 ? Boolean(enabled) : Boolean(traceDir) || !isTestRuntime();
  if (!shouldWrite) return false;
  const dir = traceDir ? path11.resolve(traceDir) : DEFAULT_MCP_TRACE_DIR();
  const rawQuery = typeof event.query === "string" ? event.query : "";
  const hitIds = [...new Set((Array.isArray(event.hitIds || event.hit_ids) ? event.hitIds || event.hit_ids : []).map((id) => sanitizeLabel(id, 64)).filter(Boolean))].slice(0, 32);
  const resultCount = Math.max(0, Number(event.resultCount ?? event.result_count) || 0);
  const queryChars = event.queryChars !== void 0 || event.query_chars !== void 0 ? Math.max(0, Number(event.queryChars ?? event.query_chars) || 0) : rawQuery.length;
  const queryHash8 = event.queryHash8 || event.query_hash8 ? sanitizeLabel(event.queryHash8 || event.query_hash8, 16) : hashQuery8(rawQuery);
  const rawTaskId = String(event.taskId || event.task_id || "").trim();
  const safeTaskId = rawTaskId ? /^[a-f0-9]{8}$/i.test(rawTaskId) ? rawTaskId.toLowerCase() : hashQuery8(rawTaskId) : "";
  const payload = {
    v: TELEMETRY_SCHEMA_VERSION,
    ts: new Date(nowMs).toISOString(),
    source: sanitizeLabel(event.source || "mcp", 16) || "mcp",
    client: sanitizeLabel(event.client || "", 48),
    tool: sanitizeLabel(event.tool || "", 48),
    mode: sanitizeLabel(event.mode || "", 32),
    scope: sanitizeLabel(event.scope || "all", 16) || "all",
    project: sanitizeLabel(event.project || "", 64),
    task_id: safeTaskId,
    query_chars: queryChars,
    query_hash8: queryHash8,
    zero_hit: Boolean(event.zeroHit ?? event.zero_hit),
    result_count: resultCount,
    hit_ids: hitIds,
    output_chars: Math.max(0, Number(event.outputChars ?? event.output_chars) || 0),
    truncated: Boolean(event.truncated),
    latency_ms: Math.max(0, Math.round(Number(event.latencyMs ?? event.latency_ms) || 0)),
    error_code: sanitizeLabel(event.errorCode || event.error_code || "", 40)
  };
  try {
    fs9.mkdirSync(dir, { recursive: true });
    const file = path11.join(dir, `mcp-${dayStamp(nowMs)}.jsonl`);
    fs9.appendFileSync(file, JSON.stringify(payload) + "\n", "utf8");
    if (nowMs - lastPrunedAt > PRUNE_INTERVAL_MS) {
      lastPrunedAt = nowMs;
      pruneOldMcpTraces({ traceDir: dir, keepDays: DEFAULT_KEEP_DAYS, nowMs });
    }
    return true;
  } catch {
    return false;
  }
}
function recordExternalHits(vault, ids = [], { indexDir = "", source = "mcp", tool = "", nowMs = Date.now(), enabled = void 0 } = {}) {
  const shouldWrite = enabled !== void 0 ? Boolean(enabled) : Boolean(indexDir) || !isTestRuntime();
  if (!shouldWrite || !vault) return false;
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((id) => sanitizeLabel(id, 64)).filter(Boolean))].slice(0, 64);
  if (!cleanIds.length) return false;
  const file = hitsFileForVault(vault, indexDir);
  if (!file) return false;
  const line = JSON.stringify({
    ts: new Date(nowMs).toISOString(),
    source: sanitizeLabel(source || "mcp", 16) || "mcp",
    tool: sanitizeLabel(tool || "", 48),
    ids: cleanIds
  });
  try {
    fs9.mkdirSync(path11.dirname(file), { recursive: true });
    fs9.appendFileSync(file, line + "\n", "utf8");
    try {
      const size = fs9.statSync(file).size;
      if (size > MAX_HITS_FILE_BYTES) {
        const tailLines = readFileTailUtf8(file, MAX_HITS_READ_BYTES).split(/\r?\n/).filter(Boolean);
        const kept = tailLines.length > DEFAULT_HITS_MAX_LINES ? tailLines.slice(-DEFAULT_HITS_MAX_LINES) : tailLines;
        writeAtomicSync(file, kept.length ? kept.join("\n") + "\n" : "");
      }
    } catch {
    }
    return true;
  } catch {
    return false;
  }
}
function readExternalHitStats(vault, { indexDir = "", maxLines = DEFAULT_HITS_MAX_LINES, maxBytes = MAX_HITS_READ_BYTES } = {}) {
  const stats = {};
  if (!vault) return stats;
  const file = hitsFileForVault(vault, indexDir);
  if (!file || !fs9.existsSync(file)) return stats;
  try {
    const raw = readFileTailUtf8(file, maxBytes);
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const slice = lines.length > maxLines ? lines.slice(-maxLines) : lines;
    for (const line of slice) {
      let row;
      try {
        row = JSON.parse(line);
      } catch {
        continue;
      }
      if (!row || !Array.isArray(row.ids)) continue;
      const day = typeof row.ts === "string" && /^\d{4}-\d{2}-\d{2}/.test(row.ts) ? row.ts.slice(0, 10) : "";
      for (const rawId of row.ids) {
        const id = sanitizeLabel(rawId, 64);
        if (!id) continue;
        const prev = stats[id] || { count: 0, lastAt: "" };
        stats[id] = {
          count: prev.count + 1,
          lastAt: day && (!prev.lastAt || day > prev.lastAt) ? day : prev.lastAt
        };
      }
    }
  } catch {
    return stats;
  }
  return stats;
}
function mergeHitStats(baseStats = null, externalStats = null) {
  const out = {};
  const add = (src) => {
    if (!src || typeof src !== "object") return;
    for (const [id, rec] of Object.entries(src)) {
      if (!id || !rec || typeof rec !== "object") continue;
      const count = Math.max(0, Number(rec.count) || 0);
      const lastAt = typeof rec.lastAt === "string" ? rec.lastAt : "";
      if (!out[id]) {
        out[id] = { count, lastAt };
      } else {
        out[id] = {
          count: out[id].count + count,
          lastAt: lastAt && (!out[id].lastAt || lastAt > out[id].lastAt) ? lastAt : out[id].lastAt
        };
      }
    }
  };
  add(baseStats);
  add(externalStats);
  return out;
}
function summarizeMcpTelemetry({ traceDir = "", days = 7, nowMs = Date.now() } = {}) {
  const dir = traceDir ? path11.resolve(traceDir) : DEFAULT_MCP_TRACE_DIR();
  const cutoff = dayStamp(nowMs - Math.max(0, (Number(days) || 7) - 1) * 864e5);
  let totalCalls = 0;
  let zeroHitCount = 0;
  let totalOutputChars = 0;
  const byTool = {};
  const byClient = {};
  const hitCounts = {};
  const errorCounts = {};
  try {
    if (fs9.existsSync(dir)) {
      const files2 = fs9.readdirSync(dir).filter((f) => {
        const m = MCP_TRACE_FILE_RE.exec(f);
        return Boolean(m && m[1] >= cutoff);
      }).sort();
      for (const file of files2) {
        let raw = "";
        try {
          raw = fs9.readFileSync(path11.join(dir, file), "utf8");
        } catch {
          continue;
        }
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          let row;
          try {
            row = JSON.parse(line);
          } catch {
            continue;
          }
          if (!row || typeof row !== "object") continue;
          totalCalls++;
          if (row.zero_hit) zeroHitCount++;
          totalOutputChars += Math.max(0, Number(row.output_chars) || 0);
          const tool = String(row.tool || "unknown");
          byTool[tool] = (byTool[tool] || 0) + 1;
          const client = String(row.client || "unknown");
          byClient[client] = (byClient[client] || 0) + 1;
          if (row.error_code) {
            const code = String(row.error_code);
            errorCounts[code] = (errorCounts[code] || 0) + 1;
          }
          if (Array.isArray(row.hit_ids)) {
            for (const id of row.hit_ids) {
              const clean = sanitizeLabel(id, 64);
              if (clean) hitCounts[clean] = (hitCounts[clean] || 0) + 1;
            }
          }
        }
      }
    }
  } catch {
  }
  const topHitIds = Object.entries(hitCounts).sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 8).map(([id, count]) => ({ id, count }));
  return {
    days: Math.max(1, Number(days) || 7),
    totalCalls,
    zeroHitCount,
    zeroHitRate: totalCalls > 0 ? Number((zeroHitCount / totalCalls).toFixed(4)) : 0,
    avgOutputChars: totalCalls > 0 ? Math.round(totalOutputChars / totalCalls) : 0,
    byTool,
    byClient,
    topHitIds,
    errorCounts
  };
}

// src/context-core/context-assembler.js
var DEFAULT_BRIEF_BUDGET = 4800;
var MIN_BRIEF_BUDGET = 400;
var MAX_BRIEF_BUDGET = 12e3;
function clampBudgetChars(value, fallback = DEFAULT_BRIEF_BUDGET) {
  if (value === void 0 || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_BRIEF_BUDGET, Math.min(MAX_BRIEF_BUDGET, Math.floor(n)));
}
function inferProjectFromCwd(vault, cwd = "", { configDir = "" } = {}) {
  const cwdClean = String(cwd || "").trim();
  if (!cwdClean) return { projectName: "", isCodeProject: null, insideVault: false };
  const realCwd = realPathSafe(cwdClean);
  const realVault = vault ? realPathSafe(vault) : "";
  const cfg = vault ? readPluginConfig(vault, { configDir }) : {};
  const folders = cfg?.projectFolders && typeof cfg.projectFolders === "object" ? cfg.projectFolders : {};
  const caseInsensitive = process.platform === "win32";
  let bestName = "";
  let bestLen = -1;
  for (const [proj, folder] of Object.entries(folders)) {
    if (!proj || !folder) continue;
    const realProj = realPathSafe(String(folder));
    if (isPathContainedIn(realProj, realCwd, { caseInsensitive }) && realProj.length > bestLen) {
      bestName = proj;
      bestLen = realProj.length;
    }
  }
  const insideVault = Boolean(realVault && isPathContainedIn(realVault, realCwd, { caseInsensitive }));
  if (bestName) return { projectName: bestName, isCodeProject: true, insideVault };
  if (!realVault) return { projectName: "", isCodeProject: null, insideVault: false };
  return { projectName: "", isCodeProject: !insideVault, insideVault };
}
function resolveContextScope(vault, {
  cwd = "",
  project = "",
  taskRef = "",
  configDir = "",
  scope = "",
  defaultScope = "all"
} = {}) {
  const pinnedShared = String(defaultScope || "").trim().toLowerCase() === "shared";
  const vaultScope = pinnedShared || String(scope || "").trim().toLowerCase() === "shared" ? "shared" : "all";
  const inferred = inferProjectFromCwd(vault, cwd, { configDir });
  const projectName = String(project || "").trim() || inferred.projectName || "";
  const isCodeProject = typeof inferred.isCodeProject === "boolean" ? inferred.isCodeProject : projectName ? Boolean(loadProjectDomain(vault, projectName, { configDir })) : null;
  const domainName = projectName ? loadProjectDomain(vault, projectName, { configDir }) : "";
  const identity = normalizeCanonicalTaskId(taskRef);
  return {
    projectName,
    isCodeProject,
    domainName,
    taskId: identity.canonicalTaskId,
    canonicalTaskRef: identity.canonicalTaskId,
    vaultScope,
    insideVault: inferred.insideVault
  };
}
function collectTopConcepts(entries = [], limit = 10) {
  const counts = /* @__PURE__ */ new Map();
  for (const e of entries) {
    const seen = /* @__PURE__ */ new Set();
    for (const raw of [...e.concepts || [], ...e.projectLink ? [e.projectLink] : []]) {
      const name2 = normalizeLinkName(raw);
      const lk = name2.toLowerCase();
      if (!name2 || seen.has(lk)) continue;
      seen.add(lk);
      counts.set(name2, (counts.get(name2) || 0) + 1);
    }
  }
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, limit);
}
function buildZeroHitRecovery({
  query,
  entries = [],
  pool = [],
  filters = {},
  aliasMap = null,
  hitStats = null,
  findVaultNotes = null,
  toolsMode = "all",
  lang = "zh",
  nowMs = Date.now()
}) {
  const relaxedCounts = {};
  const countWith = (override) => {
    const opts = {
      kind: filters.kind || "",
      project: filters.project || "",
      domain: filters.domain || "",
      domainName: filters.domainName || "",
      isCodeProject: filters.isCodeProject ?? null,
      verifiedOnly: Boolean(filters.verifiedOnly),
      trust: filters.trust || "",
      includeStale: Boolean(filters.includeStale),
      includeInactive: Boolean(filters.includeInactive),
      includeProposed: Boolean(filters.includeProposed),
      aliasMap,
      hitStats,
      nowMs,
      ...override
    };
    const base = override.useAllEntries || override.project === "" || override.kind === "" || override.domain === "" ? entries.filter((e) => !e.private && (opts.includeProposed || String(e.status || "").trim().toLowerCase() !== "proposed") && inDateRange(e, { since: filters.since || "", until: filters.until || "" })) : pool;
    return searchMemories(base, query, 20, opts).length;
  };
  if (filters.project) relaxedCounts.dropProject = countWith({ project: "" });
  if (filters.kind) relaxedCounts.dropKind = countWith({ kind: "" });
  if (filters.domain) relaxedCounts.dropDomain = countWith({ domain: "" });
  if (filters.verifiedOnly || filters.trust) relaxedCounts.dropTrust = countWith({ verifiedOnly: false, trust: "" });
  if (!filters.includeStale) relaxedCounts.includeStale = countWith({ includeStale: true });
  if (!filters.includeInactive) relaxedCounts.includeInactive = countWith({ includeInactive: true, includeStale: true, useAllEntries: true });
  if (!filters.includeProposed) relaxedCounts.includeProposed = countWith({ includeProposed: true, useAllEntries: true });
  const topConcepts = collectTopConcepts(activeMemories(entries), 8);
  let vaultHints = [];
  if (toolsMode !== "memory-only" && typeof findVaultNotes === "function" && String(query || "").trim()) {
    try {
      const vRes = findVaultNotes(query, 3);
      if (Array.isArray(vRes?.items)) {
        vaultHints = vRes.items.slice(0, 3).map((it) => ({ name: it.name, path: it.path }));
      }
    } catch {
    }
  }
  const t = (zh, en) => cx(lang, zh, en);
  const lines = [t(
    `\u6CA1\u6709\u5339\u914D\u300C${query}\u300D\u7684\u8BB0\u5FC6\uFF08\u5F53\u524D\u7B5B\u9009\u6C60 ${pool.length} \u6761\uFF09\u3002`,
    `No memories matched "${query}" (${pool.length} in current filter pool).`
  )];
  const relaxLabels = {
    dropProject: t("\u53BB\u6389 project \u8FC7\u6EE4", "drop project filter"),
    dropKind: t("\u53BB\u6389 kind \u8FC7\u6EE4", "drop kind filter"),
    dropDomain: t("\u53BB\u6389 domain \u8FC7\u6EE4", "drop domain filter"),
    dropTrust: t("\u653E\u5BBD trust/verified_only", "relax trust/verified_only"),
    includeStale: t("\u5305\u542B\u8FC7\u590D\u6838\u671F (include_stale: true)", "include stale entries (include_stale: true)"),
    includeInactive: t("\u5305\u542B\u5386\u53F2\u5DF2\u66FF\u4EE3/\u5F52\u6863 (include_inactive: true)", "include superseded/archived entries (include_inactive: true)"),
    includeProposed: t("\u5305\u542B\u5F85\u5BA1\u63D0\u6848 (include_proposed: true)", "include proposed entries (include_proposed: true)")
  };
  const helpfulRelax = Object.entries(relaxedCounts).filter(([, n]) => n > 0);
  if (helpfulRelax.length) {
    lines.push(t("\u53EF\u653E\u5BBD\u6761\u4EF6\u53EC\u56DE\uFF1A", "Relax filters to recover:"));
    for (const [key, n] of helpfulRelax) lines.push(t(`- ${relaxLabels[key] || key} \u2192 ${n} \u6761`, `- ${relaxLabels[key] || key} \u2192 ${n}`));
  }
  if (topConcepts.length) {
    lines.push(t(
      `\u9AD8\u9891\u6982\u5FF5\uFF1A${topConcepts.map(([c, n]) => `[[${c}]](${n})`).join(" \xB7 ")}`,
      `Top concepts: ${topConcepts.map(([c, n]) => `[[${c}]](${n})`).join(" \xB7 ")}`
    ));
  }
  if (vaultHints.length) {
    lines.push(t(
      `\u5168\u5E93\u7B14\u8BB0\u7EBF\u7D22\uFF08\u53EF\u6539\u7528 vault_read\uFF09\uFF1A${vaultHints.map((v) => `[[${v.name}]] (${v.path})`).join("\u3001")}`,
      `Related vault notes (try vault_read): ${vaultHints.map((v) => `[[${v.name}]] (${v.path})`).join(", ")}`
    ));
  } else if (toolsMode !== "memory-only") {
    lines.push(t(
      '\u63D0\u793A\uFF1A\u53EF\u5C1D\u8BD5\u6539\u5199\u5173\u952E\u8BCD\u3001\u67E5 `context_brief(mode="index")`\uFF0C\u6216\u7528 `vault_find` \u641C\u624B\u5199\u7B14\u8BB0\u539F\u6587\u3002',
      'Tip: try different keywords, call `context_brief(mode="index")`, or search user notes with `vault_find`.'
    ));
  } else {
    lines.push(t(
      '\u63D0\u793A\uFF1A\u53EF\u5C1D\u8BD5\u6539\u5199\u5173\u952E\u8BCD\u6216\u8C03\u7528 `context_brief(mode="index")` \u67E5\u770B\u5168\u90E8\u4E3B\u9898\u3002',
      'Tip: try different keywords or call `context_brief(mode="index")` to browse all topics.'
    ));
  }
  return { text: lines.join("\n"), relaxedCounts, topConcepts, vaultHints };
}
function compactBullet(entry, { why = [], lang = "zh" } = {}) {
  const isEn = lang === "en";
  const proj = entry.project ? ` [${entry.project}]` : "";
  const badge = entry.verified ? isEn ? " (verified)" : "\uFF08\u5DF2\u786E\u8BA4\uFF09" : "";
  const src = (entry.sources || []).map(sourceLink).find(Boolean);
  const srcHint = src ? isEn ? ` \xB7 source: ${src}` : ` \xB7 \u6765\u6E90\uFF1A${src}` : "";
  const whyHint = why.length ? isEn ? ` (matched: ${why.slice(0, 3).join(", ")})` : `\uFF08\u547D\u4E2D\uFF1A${why.slice(0, 3).join("\u3001")}\uFF09` : "";
  const kindLbl = isEn ? entry.kind || entry.type : entry.type || entry.kind;
  return isEn ? `- ${kindLbl}${badge}${proj}: ${entry.text}${whyHint}${srcHint} (${entry.id})` : `- ${kindLbl}${badge}${proj}\uFF1A${entry.text}${whyHint}${srcHint} (${entry.id})`;
}
function loadLatestTaskState(vault, { taskRef = "", cwd = "", configDir = "", lang = "zh" } = {}) {
  let proposals = [];
  if (taskRef) {
    proposals = listHandoffProposals(vault, { taskRef, configDir });
  } else if (cwd) {
    const realCwd = realPathSafe(cwd);
    const caseInsensitive = process.platform === "win32";
    proposals = listHandoffProposals(vault, { configDir }).filter((p) => {
      if (!p.cwd) return false;
      const realPCwd = realPathSafe(p.cwd);
      return isPathContainedIn(realPCwd, realCwd, { caseInsensitive }) || isPathContainedIn(realCwd, realPCwd, { caseInsensitive });
    });
  }
  const latest = proposals[0] || null;
  if (!latest) return { text: "", checkpoint: null, gitState: null };
  const parsed = parseTaskHandoff(latest.body || "");
  if (!parsed.cwd && latest.cwd) parsed.cwd = latest.cwd;
  if (!parsed.version && latest.version) parsed.version = latest.version;
  if (!parsed.constraints?.length && latest.constraints?.length) parsed.constraints = latest.constraints;
  if (!parsed.rejectedApproaches?.length && latest.rejectedApproaches?.length) parsed.rejectedApproaches = latest.rejectedApproaches;
  const effectiveCwd = parsed.cwd || cwd || "";
  const verified = verifyDeliverables(parsed.deliverables, { cwd: effectiveCwd, vaultPath: vault });
  const realVault = realPathSafe(vault);
  const gitState = effectiveCwd && !isPathContainedIn(realVault, realPathSafe(effectiveCwd), { caseInsensitive: process.platform === "win32" }) ? inspectGitWorktree(effectiveCwd) : null;
  const header = cx(
    lang,
    `\u5F53\u524D\u4EFB\u52A1\u68C0\u67E5\u70B9\uFF1A\`${latest.taskId || latest.taskRef}\`\uFF08revision=${latest.revision} \xB7 status=${latest.status} \xB7 ${latest.relPath}\uFF09`,
    `Current task checkpoint: \`${latest.taskId || latest.taskRef}\` (revision=${latest.revision} \xB7 status=${latest.status} \xB7 ${latest.relPath})`
  );
  const body = formatHandoffSection(parsed, {
    verified,
    prevAgent: latest.agent || "",
    prevCwd: effectiveCwd,
    gitState,
    lang
  });
  return { text: [header, body].filter(Boolean).join("\n"), checkpoint: latest, gitState };
}
function packSectionsWithBudget(sections, budgetChars, lang = "zh") {
  const out = [];
  let used = 0;
  let truncated = false;
  let omittedCount = 0;
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (!sec) continue;
    const cost = sec.length + (out.length ? 2 : 0);
    if (used + cost <= budgetChars) {
      out.push(sec);
      used += cost;
      continue;
    }
    truncated = true;
    const remaining = budgetChars - used - (out.length ? 2 : 0) - 42;
    if (remaining >= 120) {
      out.push(sec.slice(0, remaining).trimEnd() + cx(lang, "\n\u2026\uFF08\u5DF2\u6309 budget_chars \u622A\u65AD\uFF09", "\n\u2026(truncated by budget_chars)"));
      used = budgetChars;
      omittedCount += sections.length - i - 1;
    } else {
      omittedCount += sections.length - i;
    }
    break;
  }
  if (truncated && omittedCount > 0) {
    out.push(`\uFF08\u53D7\u9884\u7B97\u9650\u5236\uFF0C\u5DF2\u7701\u7565 ${omittedCount} \u6BB5\uFF1B\u53EF\u589E\u5927 budget_chars \u6216\u6309\u9700\u8C03\u7528 memory_search / memory_inspect\uFF09`);
  }
  return { text: out.join("\n\n"), truncated, omittedCount };
}
function assembleContextBrief(vault, opts = {}) {
  const modeRaw = String(opts.mode || "bootstrap").trim().toLowerCase();
  const mode = ["bootstrap", "index", "recent", "glossary"].includes(modeRaw) ? modeRaw : "bootstrap";
  const budgetChars = clampBudgetChars(opts.budgetChars, DEFAULT_BRIEF_BUDGET);
  const nowMs = opts.nowMs || Date.now();
  const configDir = opts.configDir || "";
  const cfgForLang = vault && fs10.existsSync(vault) ? readPluginConfig(vault, { configDir }) : null;
  const lang = resolveContextLang({ lang: opts.lang || "", config: cfgForLang, env: process.env });
  const t = (zh, en) => cx(lang, zh, en);
  const scopeInfo = resolveContextScope(vault, {
    cwd: opts.cwd || "",
    project: opts.project || "",
    taskRef: opts.taskRef || "",
    configDir,
    scope: opts.scope || "",
    defaultScope: opts.defaultScope || "all"
  });
  if (!vault || !fs10.existsSync(vault)) {
    return {
      ok: false,
      error: `\u627E\u4E0D\u5230 Vault \u6839\u76EE\u5F55\uFF1A${vault || "(\u672A\u6307\u5B9A)"}`,
      scope: scopeInfo,
      text: "",
      truncated: false,
      omittedCount: 0,
      hitIds: [],
      zeroHit: false,
      sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" },
      stats: { cacheHits: 0, cacheMisses: 0, resultCount: 0 }
    };
  }
  const since = String(opts.since || "");
  const until = String(opts.until || "");
  for (const [label, val] of [["since", since], ["until", until]]) {
    if (val && !DATE_RE.test(val)) {
      return {
        ok: false,
        code: "INVALID_ARGUMENT",
        error: `${label} \u683C\u5F0F\u9700\u4E3A YYYY-MM-DD\uFF0C\u6536\u5230\uFF1A${val}`,
        scope: scopeInfo,
        text: "",
        truncated: false,
        omittedCount: 0,
        hitIds: [],
        zeroHit: false,
        sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" },
        stats: { cacheHits: 0, cacheMisses: 0, resultCount: 0 }
      };
    }
  }
  const includeProposed = Boolean(opts.includeProposed);
  const includeInactive = Boolean(opts.includeInactive);
  const includeArchived = scopeInfo.vaultScope !== "shared" && includeInactive;
  const { entries, cacheStats } = loadMemories(vault, { includeArchived, scope: scopeInfo.vaultScope, configDir });
  const visible = visibleMemories(entries, { includeProposed });
  const active = activeMemories(entries, { includeProposed });
  const basePool = includeInactive ? visible : active;
  const pool = basePool.filter((e) => inDateRange(e, { since, until }));
  const indexes = mode === "recent" ? buildIndexes(visible) : null;
  const activeIdx = mode === "recent" ? buildIndexes(active) : null;
  const baseStats = opts.hitStats ?? (readPluginConfig(vault, { configDir })?.dream?.hitStats || null);
  const mergedHitStats = mergeHitStats(baseStats, readExternalHitStats(vault, { indexDir: opts.indexDir || "" }));
  if (mode === "glossary") {
    const project = scopeInfo.projectName;
    if (!project) {
      return {
        ok: false,
        code: "INVALID_ARGUMENT",
        error: "glossary \u6A21\u5F0F\u9700\u8981\u6307\u5B9A project \u6216\u53EF\u63A8\u5BFC\u9879\u76EE\u7684 cwd",
        scope: scopeInfo,
        text: "",
        truncated: false,
        omittedCount: 0,
        hitIds: [],
        zeroHit: false,
        sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" },
        stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: 0 }
      };
    }
    const glossary2 = loadProjectGlossary(vault, project, { configDir });
    const rawText = opts.history ? formatGlossaryHistory(glossary2, entries, opts.query || "") : formatProjectGlossary(glossary2, matchGlossary(glossary2, opts.query || ""), { maxChars: budgetChars, limit: Number(opts.limit) || 30, lang });
    const text = rawText || t("\u8FD9\u4E2A\u9879\u76EE\u6CA1\u6709\u5339\u914D\u7684\u53EF\u8BFB\u672F\u8BED\u3002", "No matching readable glossary terms for this project.");
    const clipped = text.length > budgetChars ? text.slice(0, budgetChars - 18) + t("\n\u2026\uFF08\u5DF2\u6309 budget_chars \u622A\u65AD\uFF09", "\n\u2026(truncated by budget_chars)") : text;
    return {
      ok: true,
      scope: scopeInfo,
      text: clipped,
      truncated: clipped.length < text.length,
      omittedCount: 0,
      hitIds: [],
      zeroHit: !rawText,
      sections: { handoff: "", profile: "", glossary: clipped, memories: "", topicMap: "" },
      stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: rawText ? 1 : 0 }
    };
  }
  if (mode === "index") {
    const archivedCount = scopeInfo.vaultScope === "shared" ? 0 : countArchivedMemories(vault, { configDir });
    const idxText = formatIndex(active, {
      kind: opts.kind || "",
      project: scopeInfo.projectName,
      limit: Number(opts.limit) || 30,
      lang
    });
    const statText = formatStats(entries, { vault, archivedCount, lang });
    const combined = withBudget([idxText, "", statText], budgetChars);
    return {
      ok: true,
      scope: scopeInfo,
      text: combined,
      truncated: combined.length < idxText.length + statText.length + 2,
      omittedCount: 0,
      hitIds: [],
      zeroHit: active.length === 0,
      sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: combined },
      stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: active.length }
    };
  }
  if (mode === "recent") {
    const list = recentMemories(pool, Number(opts.limit) || 10, {
      kind: opts.kind || "",
      project: scopeInfo.projectName,
      verifiedOnly: Boolean(opts.verifiedOnly),
      trust: opts.trust || "",
      includeStale: opts.includeStale !== false || includeInactive,
      includeProposed,
      nowMs
    });
    if (!list.length) {
      return {
        ok: true,
        scope: scopeInfo,
        text: t("\u8BB0\u5FC6\u5E93\u5F53\u524D\u6CA1\u6709\u7B26\u5408\u6761\u4EF6\u7684\u6761\u76EE\u3002", "No matching entries in memory."),
        truncated: false,
        omittedCount: 0,
        hitIds: [],
        zeroHit: true,
        sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" },
        stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: 0 }
      };
    }
    const blocks = list.map((e, i) => `${i + 1}. ${formatEntry(e, [], {
      supersedes: (e.supersedes || []).map((id) => indexes?.resolveRef(id) || id),
      supersededBy: indexes?.supersededBy.get(e.id) || indexes?.supersededBy.get(e.name) || [],
      extendsList: (e.extends || []).map((id) => indexes?.resolveRef(id) || id),
      extendedBy: activeIdx?.extendedBy?.get(e.id) || activeIdx?.extendedBy?.get(e.name) || [],
      neighbors: neighborsOf(pool, e, { vault, limit: 2, indexes: activeIdx, includeProposed })
    })}`);
    const text = withBudget(blocks, budgetChars);
    return {
      ok: true,
      scope: scopeInfo,
      text,
      truncated: text.includes("\u5DF2\u7701\u7565"),
      omittedCount: 0,
      hitIds: list.map((e) => e.id).filter(Boolean),
      zeroHit: false,
      sections: { handoff: "", profile: "", glossary: "", memories: text, topicMap: "" },
      stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: list.length }
    };
  }
  const hitIds = [];
  const sections = { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" };
  const orderedBlocks = [];
  if ((opts.taskRef || opts.cwd) && scopeInfo.vaultScope !== "shared" && (opts.toolsMode || "all") !== "memory-only") {
    const taskState = loadLatestTaskState(vault, { taskRef: opts.taskRef || "", cwd: opts.cwd || "", configDir, lang });
    if (taskState.text) {
      sections.handoff = taskState.text;
      orderedBlocks.push(taskState.text);
    }
  }
  const profile = buildMemoryProfile(active, {
    projectName: scopeInfo.projectName,
    projectScopedDynamic: Boolean(scopeInfo.domainName),
    isCodeProject: scopeInfo.isCodeProject,
    maxStatic: Number(opts.maxStatic) || 6,
    maxDynamic: opts.maxDynamic !== void 0 ? Number(opts.maxDynamic) : 4,
    maxChars: Math.min(1200, Math.floor(budgetChars * 0.45)),
    hitStats: mergedHitStats,
    nowMs
  });
  if (profile.staticEntries.length || profile.dynamicEntries.length) {
    const profText = formatProfile(profile, { projectName: scopeInfo.projectName, lang });
    sections.profile = profText;
    orderedBlocks.push(profText);
    for (const id of [...profile.staticIds, ...profile.dynamicIds]) {
      if (id && !hitIds.includes(id)) hitIds.push(id);
    }
  }
  const glossary = scopeInfo.projectName ? loadProjectGlossary(vault, scopeInfo.projectName, { configDir }) : null;
  if (glossary?.entries?.length) {
    const matched = matchGlossary(glossary, opts.query || "");
    const gText = formatProjectGlossary(glossary, matched, { maxChars: Math.min(700, Math.floor(budgetChars * 0.25)), limit: 6, lang });
    if (gText) {
      sections.glossary = gText;
      orderedBlocks.push(gText);
    }
  }
  let zeroHit = false;
  let queryResultCount = 0;
  if (String(opts.query || "").trim()) {
    let aliasMap = null;
    if (typeof opts.aliasMapLoader === "function") {
      try {
        aliasMap = opts.aliasMapLoader();
      } catch {
        aliasMap = null;
      }
    }
    aliasMap = withGlossaryAliases(aliasMap, glossary);
    const hits = searchMemories(pool, String(opts.query).trim(), Number(opts.limit) || 5, {
      kind: opts.kind || "",
      project: scopeInfo.projectName,
      domainName: scopeInfo.domainName,
      isCodeProject: scopeInfo.isCodeProject,
      verifiedOnly: Boolean(opts.verifiedOnly),
      trust: opts.trust || "",
      includeStale: Boolean(opts.includeStale || includeInactive),
      includeInactive,
      includeProposed,
      aliasMap,
      excludeIds: hitIds,
      hitStats: mergedHitStats,
      nowMs
    });
    if (hits.length) {
      queryResultCount = hits.length;
      const mLines = [
        t(`\u76F8\u5173\u957F\u671F\u8BB0\u5FC6\uFF08${hits.length} \u6761\uFF09\uFF1A`, `Relevant memories (${hits.length}):`),
        ...hits.map((h) => compactBullet(h.entry, { why: h.why, lang }))
      ];
      sections.memories = mLines.join("\n");
      orderedBlocks.push(sections.memories);
      for (const h of hits) {
        if (h.entry?.id && !hitIds.includes(h.entry.id)) hitIds.push(h.entry.id);
      }
    } else {
      zeroHit = true;
      const recovery = buildZeroHitRecovery({
        query: String(opts.query).trim(),
        entries,
        pool,
        filters: {
          kind: opts.kind || "",
          project: scopeInfo.projectName,
          domainName: scopeInfo.domainName,
          isCodeProject: scopeInfo.isCodeProject,
          verifiedOnly: Boolean(opts.verifiedOnly),
          trust: opts.trust || "",
          includeStale: Boolean(opts.includeStale || includeInactive),
          includeInactive,
          includeProposed,
          since: opts.since || "",
          until: opts.until || ""
        },
        aliasMap,
        hitStats: mergedHitStats,
        findVaultNotes: opts.findVaultNotes || null,
        toolsMode: opts.toolsMode || "all",
        lang,
        nowMs
      });
      sections.memories = recovery.text;
      orderedBlocks.push(recovery.text);
    }
  }
  const verifiedCount = active.filter((e) => deriveTrustLevel(e) === "human-reviewed").length;
  const staleCount = active.filter((e) => isMemoryStale(e, nowMs)).length;
  const topConcepts = collectTopConcepts(active, 10);
  const mapLines = [
    t(
      `\u8BB0\u5FC6\u5730\u56FE\uFF1A\u5171 ${active.length} \u6761\u6709\u6548\u8BB0\u5FC6\uFF08\u5DF2\u4EBA\u5DE5\u786E\u8BA4 ${verifiedCount} \u6761${staleCount ? `\uFF0C\u8FC7\u590D\u6838\u671F ${staleCount} \u6761` : ""}\uFF09${scopeInfo.projectName ? ` \xB7 \u5F53\u524D\u9879\u76EE\uFF1A${scopeInfo.projectName}` : ""}${scopeInfo.domainName ? ` \xB7 \u9886\u57DF\uFF1A${scopeInfo.domainName}` : ""}`,
      `Memory map: ${active.length} active (${verifiedCount} verified${staleCount ? `, ${staleCount} stale` : ""})${scopeInfo.projectName ? ` \xB7 project: ${scopeInfo.projectName}` : ""}${scopeInfo.domainName ? ` \xB7 domain: ${scopeInfo.domainName}` : ""}`
    )
  ];
  if (topConcepts.length) {
    mapLines.push(t(
      `\u53EF\u67E5\u4E3B\u9898\uFF1A${topConcepts.map(([c, n]) => `[[${c}]](${n})`).join(" \xB7 ")}`,
      `Topics: ${topConcepts.map(([c, n]) => `[[${c}]](${n})`).join(" \xB7 ")}`
    ));
  }
  sections.topicMap = mapLines.join("\n");
  orderedBlocks.push(sections.topicMap);
  const packed = packSectionsWithBudget(orderedBlocks, budgetChars, lang);
  return {
    ok: true,
    scope: scopeInfo,
    text: packed.text,
    truncated: packed.truncated,
    omittedCount: packed.omittedCount,
    hitIds,
    zeroHit,
    sections,
    stats: {
      cacheHits: cacheStats?.hits || 0,
      cacheMisses: cacheStats?.misses || 0,
      resultCount: hitIds.length || queryResultCount
    }
  };
}

// src/context-core/mcp-clients.js
import fs13 from "node:fs";
import os3 from "node:os";
import path14 from "node:path";

// src/context-core/mcp-formats.js
import fs11 from "node:fs";
import path12 from "node:path";
var MCP_SERVER_NAME = "agent-deck-memory";
var DSH_RECALL_HOOK_ID = "agent-deck-memory-hook";
function normalizeCfgDir(dir) {
  return String(dir || "").trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}
function customConfigDirFlag(configDir) {
  return normalizeCfgDir(configDir);
}
function buildMcpArgs(mcpScript, vaultPath, allowWrite = false, configDir = "", { scope = "" } = {}) {
  const args = [path12.resolve(mcpScript), "--vault", path12.resolve(vaultPath)];
  const customCfg = customConfigDirFlag(configDir);
  if (customCfg) args.push("--config-dir", customCfg);
  if (allowWrite) args.push("--allow-write");
  if (String(scope || "").trim().toLowerCase() === "shared") args.push("--scope", "shared");
  return args;
}
function parseServerArgs(args = []) {
  const list = Array.isArray(args) ? args.map((a) => String(a)) : [];
  const script = list[0] || "";
  let vault = "";
  let configDir = "";
  let allowWrite = false;
  let scope = "";
  for (let i = 0; i < list.length; i++) {
    const a = list[i];
    if (a === "--vault" && list[i + 1]) {
      vault = list[++i];
      continue;
    }
    if (a.startsWith("--vault=")) {
      vault = a.slice(8);
      continue;
    }
    if (a === "--config-dir" && list[i + 1]) {
      configDir = normalizeCfgDir(list[++i]);
      continue;
    }
    if (a.startsWith("--config-dir=")) {
      configDir = normalizeCfgDir(a.slice(13));
      continue;
    }
    if (a === "--scope" && list[i + 1]) {
      scope = String(list[++i] || "").trim().toLowerCase();
      continue;
    }
    if (a.startsWith("--scope=")) {
      scope = String(a.slice(8) || "").trim().toLowerCase();
      continue;
    }
    if (a === "--allow-write") allowWrite = true;
  }
  return { script, vault, configDir, allowWrite, scope };
}
function writeAtomicWithBackup(filePath, content, { backup = true } = {}) {
  let mode = 384;
  if (fs11.existsSync(filePath)) {
    try {
      const st = fs11.statSync(filePath);
      if (st.mode & 511) mode = st.mode & 511;
    } catch {
    }
    if (backup) {
      const bakPath = `${filePath}.agent-deck.bak`;
      fs11.copyFileSync(filePath, bakPath);
      if (process.platform !== "win32") {
        try {
          fs11.chmodSync(bakPath, mode);
        } catch {
        }
      }
    }
  }
  writeAtomicSync(filePath, content, { mode });
}
function parseTomlStringList(rawArrayText) {
  const out = [];
  const strRe = /"((?:[^"\\]|\\.)*)"|'([^']*)'/g;
  for (const m of String(rawArrayText || "").matchAll(strRe)) {
    if (m[1] !== void 0) {
      try {
        out.push(JSON.parse(`"${m[1]}"`));
      } catch {
        out.push(m[1]);
      }
    } else if (m[2] !== void 0) {
      out.push(m[2]);
    }
  }
  return out;
}
function parseTomlSingleString(rawVal) {
  const s = String(rawVal || "").trim();
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1);
  return s;
}
function parseTomlKeySegments(headerContent) {
  const s = String(headerContent || "").trim();
  const segs = [];
  let i = 0;
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    const ch = s[i];
    if (ch === "'" || ch === '"') {
      const quote = ch;
      i++;
      let key = "";
      while (i < s.length) {
        if (quote === '"' && s[i] === "\\" && i + 1 < s.length) {
          const esc = s[i + 1];
          key += esc === "n" ? "\n" : esc === "t" ? "	" : esc;
          i += 2;
          continue;
        }
        if (s[i] === quote) {
          i++;
          break;
        }
        key += s[i++];
      }
      segs.push(key);
    } else {
      let key = "";
      while (i < s.length && /[A-Za-z0-9_-]/.test(s[i])) key += s[i++];
      if (!key) return null;
      segs.push(key);
    }
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i < s.length) {
      if (s[i] !== ".") return null;
      i++;
    }
  }
  return segs;
}
function matchTomlServerHeader(line, serverName) {
  const trimmed = String(line || "").trim();
  const hm = /^\[([^[\]]+)\]\s*(?:#.*)?$/.exec(trimmed);
  if (!hm) return { matched: false, isMain: false };
  const segs = parseTomlKeySegments(hm[1]);
  if (!segs || segs.length < 2 || segs[0] !== "mcp_servers" || segs[1] !== serverName) {
    return { matched: false, isMain: false };
  }
  return { matched: true, isMain: segs.length === 2 };
}
function findTomlSectionRanges(lines, serverName) {
  const anyHeaderRe = /^\s*\[{1,2}[^\]]+\]{1,2}\s*(?:#.*)?$/;
  const ranges = [];
  let i = 0;
  while (i < lines.length) {
    const info = matchTomlServerHeader(lines[i], serverName);
    if (info.matched) {
      const start = i;
      let end = i + 1;
      while (end < lines.length && !anyHeaderRe.test(lines[end])) end++;
      ranges.push({ start, end, isMain: info.isMain });
      i = end;
    } else {
      i++;
    }
  }
  return ranges;
}
function extractBracketArray(text) {
  const s = String(text || "");
  if (!s.startsWith("[")) return "";
  let inQuote = "";
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (inQuote) {
      if (inQuote === '"' && ch === "\\" && i + 1 < s.length) {
        i++;
        continue;
      }
      if (inQuote === "'" && ch === "'" && s[i + 1] === "'") {
        i++;
        continue;
      }
      if (ch === inQuote) inQuote = "";
      continue;
    }
    if (ch === '"' || ch === "'") inQuote = ch;
    else if (ch === "]") return s.slice(0, i + 1);
  }
  return "";
}
function readTomlServer(text, serverName = MCP_SERVER_NAME) {
  const lines = String(text || "").replace(/\r\n/g, "\n").split("\n");
  const ranges = findTomlSectionRanges(lines, serverName);
  const main = ranges.find((r) => r.isMain);
  if (!main) return { found: false, command: "", args: [] };
  const block = lines.slice(main.start + 1, main.end).join("\n");
  const cmdMatch = /^\s*command\s*=\s*("(?:[^"\\]|\\.)*"|'[^']*')/m.exec(block);
  const argsPrefix = /^\s*args\s*=\s*/m.exec(block);
  const argsSlice = argsPrefix ? block.slice(argsPrefix.index + argsPrefix[0].length) : "";
  const argsBracket = extractBracketArray(argsSlice);
  return {
    found: true,
    command: cmdMatch ? parseTomlSingleString(cmdMatch[1]) : "",
    args: argsBracket ? parseTomlStringList(argsBracket.slice(1, -1)) : []
  };
}
function upsertTomlServer(text, serverName = MCP_SERVER_NAME, { command = "node", args = [] } = {}) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  const headerName = /^[A-Za-z0-9_-]+$/.test(serverName) ? serverName : JSON.stringify(serverName);
  const blockLines = [
    `[mcp_servers.${headerName}]`,
    `command = ${JSON.stringify(command)}`,
    `args = [${args.map((a) => JSON.stringify(String(a))).join(", ")}]`
  ];
  if (!normalized.trim()) return `${blockLines.join("\n")}
`;
  const lines = normalized.split("\n");
  const ranges = findTomlSectionRanges(lines, serverName);
  const main = ranges.find((r) => r.isMain);
  if (!ranges.length) {
    while (lines.length && lines[lines.length - 1] === "") lines.pop();
    lines.push("", ...blockLines, "");
    return lines.join("\n");
  }
  const out = [];
  let inserted = false;
  for (let i = 0; i < lines.length; i++) {
    const hit = ranges.find((r) => i >= r.start && i < r.end);
    if (!hit) {
      out.push(lines[i]);
      continue;
    }
    if (!inserted && i === hit.start && (hit.isMain || !main)) {
      out.push(...blockLines);
      if (hit.end < lines.length && lines[hit.end - 1] === "") out.push("");
      inserted = true;
    }
  }
  while (out.length > 1 && out[out.length - 1] === "" && out[out.length - 2] === "") out.pop();
  const joined = out.join("\n");
  return joined.endsWith("\n") ? joined : `${joined}
`;
}
function removeTomlServer(text, serverName = MCP_SERVER_NAME) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  if (!normalized.trim()) return normalized;
  const lines = normalized.split("\n");
  const ranges = findTomlSectionRanges(lines, serverName);
  if (!ranges.length) return normalized;
  const out = [];
  let removedJustBefore = false;
  for (let i = 0; i < lines.length; i++) {
    if (ranges.some((r) => i >= r.start && i < r.end)) {
      removedJustBefore = true;
      continue;
    }
    if (removedJustBefore) {
      if (lines[i] === "" && (!out.length || out[out.length - 1] === "")) continue;
      removedJustBefore = false;
    }
    out.push(lines[i]);
  }
  while (out.length && out[out.length - 1] === "" && out[out.length - 2] === "") out.pop();
  const cleaned = out.join("\n");
  if (!cleaned.trim()) return "";
  return cleaned.endsWith("\n") ? cleaned : `${cleaned}
`;
}
function parseYamlScalar(rawVal) {
  const s = String(rawVal || "").trim();
  if (!s) return "";
  if (s.startsWith('"') && s.endsWith('"')) {
    try {
      return JSON.parse(s);
    } catch {
      return s.slice(1, -1);
    }
  }
  if (s.startsWith("'") && s.endsWith("'")) {
    return s.slice(1, -1).replace(/''/g, "'");
  }
  return s.replace(/\s+#.*$/, "").trim();
}
function findClosingYamlQuoteIdx(str, quote) {
  const s = String(str || "");
  if (s.length < 2 || s[0] !== quote) return -1;
  let i = 1;
  while (i < s.length) {
    if (quote === '"' && s[i] === "\\" && i + 1 < s.length) {
      i += 2;
      continue;
    }
    if (quote === "'" && s[i] === "'" && s[i + 1] === "'") {
      i += 2;
      continue;
    }
    if (s[i] === quote) {
      const tail = s.slice(i + 1);
      return !tail.trim() || /^\s+#/.test(tail) ? i : -1;
    }
    i++;
  }
  return -1;
}
function collectYamlMultilineScalar(lines, startIdx, firstRaw) {
  const initial = String(firstRaw || "").trim();
  const quote = initial.startsWith('"') || initial.startsWith("'") ? initial[0] : "";
  if (!quote) return { value: parseYamlScalar(initial), nextIdx: startIdx };
  let closeIdx = findClosingYamlQuoteIdx(initial, quote);
  if (closeIdx >= 0) {
    return { value: parseYamlScalar(initial.slice(0, closeIdx + 1)), nextIdx: startIdx };
  }
  let acc = initial;
  let j = startIdx + 1;
  while (j < lines.length) {
    const nextRaw = String(lines[j] || "");
    const nextTrimStart = nextRaw.replace(/^[ \t]+/, "");
    if (quote === '"') {
      const trailMatch = acc.match(/\\+$/);
      const trailBs = trailMatch ? trailMatch[0].length : 0;
      if (trailBs % 2 === 1) {
        acc = acc.slice(0, -1) + nextTrimStart;
      } else if (!nextTrimStart.trim()) {
        acc = acc.replace(/[ \t]+$/, "") + "\\n";
      } else {
        acc = acc.replace(/[ \t]+$/, "") + " " + nextTrimStart;
      }
    } else if (!nextTrimStart.trim()) {
      acc = acc.replace(/[ \t]+$/, "") + "\n";
    } else {
      acc = acc.replace(/[ \t]+$/, "") + " " + nextTrimStart;
    }
    closeIdx = findClosingYamlQuoteIdx(acc, quote);
    if (closeIdx >= 0) {
      return { value: parseYamlScalar(acc.slice(0, closeIdx + 1)), nextIdx: j };
    }
    j++;
  }
  return { value: parseYamlScalar(acc), nextIdx: Math.max(startIdx, lines.length - 1) };
}
function parseYamlInlineArray(rawArr) {
  const inner = String(rawArr || "").trim().slice(1, -1).trim();
  if (!inner) return [];
  const out = [];
  let i = 0;
  while (i < inner.length) {
    while (i < inner.length && /[\s,]/.test(inner[i])) i++;
    if (i >= inner.length) break;
    const ch = inner[i];
    if (ch === '"' || ch === "'") {
      const q = ch;
      let val = "";
      i++;
      while (i < inner.length) {
        if (q === '"' && inner[i] === "\\" && i + 1 < inner.length) {
          val += inner[i] + inner[i + 1];
          i += 2;
          continue;
        }
        if (q === "'" && inner[i] === "'" && inner[i + 1] === "'") {
          val += "''";
          i += 2;
          continue;
        }
        if (inner[i] === q) {
          i++;
          break;
        }
        val += inner[i++];
      }
      out.push(parseYamlScalar(`${q}${val}${q}`));
    } else {
      const start = i;
      while (i < inner.length && inner[i] !== ",") i++;
      const token = parseYamlScalar(inner.slice(start, i));
      if (token !== "") out.push(token);
    }
  }
  return out;
}
function validateDshCordisYamlText(text) {
  const normalized = String(text || "").replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  let firstCodeIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    const trimmed = lines[i].trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    firstCodeIdx = i;
    break;
  }
  if (firstCodeIdx < 0) return { normalized, lines, isEmptyArray: false, error: "" };
  const firstLine = lines[firstCodeIdx];
  const firstTrim = firstLine.trim();
  if (/^\[\]\s*(?:#.*)?$/.test(firstTrim)) {
    for (let j = firstCodeIdx + 1; j < lines.length; j++) {
      const t = lines[j].trim();
      if (t && !t.startsWith("#")) {
        return { normalized, lines, isEmptyArray: false, error: "YAML \u9876\u5C42\u683C\u5F0F\u65E0\u6548\uFF1A\u671F\u671B\u5217\u8868\u7ED3\u6784" };
      }
    }
    return { normalized, lines, isEmptyArray: true, emptyIdx: firstCodeIdx, error: "" };
  }
  if (!/^-(\s|$)/.test(firstLine)) {
    return { normalized, lines, isEmptyArray: false, error: "YAML \u9876\u5C42\u5FC5\u987B\u4E3A Cordis \u5217\u8868\u9879\uFF08\u4EE5 - \u5F00\u5934\u6216 []\uFF09" };
  }
  return { normalized, lines, isEmptyArray: false, error: "" };
}
function findDshEntryRanges(lines, entryId, { requireMcpName = true } = {}) {
  const ranges = [];
  for (let i = 0; i < lines.length; i++) {
    const m = /^(\s*-\s+)id\s*:\s*(.+?)\s*$/.exec(lines[i]);
    if (!m) continue;
    const idVal = parseYamlScalar(m[2]);
    if (idVal !== entryId) continue;
    const dashIndent = m[1].indexOf("-");
    let end = i + 1;
    while (end < lines.length) {
      const cur = lines[end];
      const trimmed = cur.trim();
      if (!trimmed || trimmed.startsWith("#")) {
        end++;
        continue;
      }
      const indent = cur.search(/\S/);
      if (indent < dashIndent) break;
      if (indent === dashIndent && trimmed.startsWith("-")) break;
      end++;
    }
    while (end > i + 1 && lines[end - 1].trim() === "") end--;
    let inInsertBlock = false;
    let outerStart = -1;
    let outerEnd = -1;
    if (dashIndent > 0) {
      let up = i - 1;
      while (up >= 0 && (!lines[up].trim() || lines[up].trim().startsWith("#"))) up--;
      for (let probe = up; probe >= 0; probe--) {
        const cur = lines[probe];
        const trimmed = cur.trim();
        if (!trimmed || trimmed.startsWith("#")) continue;
        const indent = cur.search(/\S/);
        if (indent < dashIndent) {
          inInsertBlock = indent === 0 && /^-\s+insert\s*:\s*(?:#.*)?$/.test(trimmed);
          up = probe;
          break;
        }
      }
      if (inInsertBlock) {
        let blockEnd = end;
        while (blockEnd < lines.length) {
          const cur = lines[blockEnd];
          const trimmed = cur.trim();
          if (!trimmed || trimmed.startsWith("#")) {
            blockEnd++;
            continue;
          }
          if (cur.search(/\S/) === 0 && trimmed.startsWith("-")) break;
          blockEnd++;
        }
        let hasSibling = false;
        for (let k = up + 1; k < blockEnd; k++) {
          if (k >= i && k < end) continue;
          const kt = lines[k].trim();
          if (kt && !kt.startsWith("#")) {
            hasSibling = true;
            break;
          }
        }
        if (!hasSibling) {
          outerStart = up;
          outerEnd = end;
        }
      }
    }
    const blockText = lines.slice(i, end).join("\n");
    const hasDshMcpName = /^\s*name\s*:\s*["']?@deepseek-ai\/dsh-mcp-client["']?(?:\s+#.*)?$/m.test(blockText);
    if (!inInsertBlock && (!requireMcpName || !hasDshMcpName)) continue;
    ranges.push({ start: i, end, dashIndent, outerStart, outerEnd });
  }
  return ranges;
}
function dshServerId(serverName = MCP_SERVER_NAME) {
  return `mcp-${serverName}`;
}
function buildDshCordisChildItem(serverName, { command = "node", args = [] } = {}, dashIndent = 4) {
  const pad = " ".repeat(Math.max(0, dashIndent));
  const sub = " ".repeat(Math.max(0, dashIndent + 2));
  const cfgSub = " ".repeat(Math.max(0, dashIndent + 4));
  const formattedArgs = args.map((a) => JSON.stringify(String(a))).join(", ");
  return [
    `${pad}- id: ${dshServerId(serverName)}`,
    `${sub}name: "@deepseek-ai/dsh-mcp-client"`,
    `${sub}config:`,
    `${cfgSub}serverName: ${JSON.stringify(String(serverName))}`,
    `${cfgSub}transport: "stdio"`,
    `${cfgSub}command: ${JSON.stringify(String(command))}`,
    `${cfgSub}args: [${formattedArgs}]`
  ];
}
function upsertDshEntryById(text, entryId, buildChildLines, { requireMcpName = true } = {}) {
  const check = validateDshCordisYamlText(text);
  if (check.error) throw new Error(check.error);
  const { lines, isEmptyArray, emptyIdx } = check;
  const fullBlock = ["- insert:", ...buildChildLines(4)];
  if (isEmptyArray) {
    const next = [...lines];
    next.splice(emptyIdx, 1, ...fullBlock);
    const joined2 = next.join("\n");
    return joined2.endsWith("\n") ? joined2 : `${joined2}
`;
  }
  const ranges = findDshEntryRanges(lines, entryId, { requireMcpName });
  if (!ranges.length) {
    const next = [...lines];
    while (next.length && next[next.length - 1] === "") next.pop();
    if (next.length) next.push("");
    next.push(...fullBlock, "");
    return next.join("\n");
  }
  const out = [];
  let replaced = false;
  for (let i = 0; i < lines.length; i++) {
    const hitIdx = ranges.findIndex((r) => {
      if (!replaced) return i >= r.start && i < r.end;
      const s = r.outerStart >= 0 ? r.outerStart : r.start;
      const e = r.outerEnd >= 0 ? r.outerEnd : r.end;
      return i >= s && i < e;
    });
    if (hitIdx < 0) {
      out.push(lines[i]);
      continue;
    }
    const hit = ranges[hitIdx];
    if (!replaced && i === hit.start) {
      out.push(...buildChildLines(hit.dashIndent));
      replaced = true;
    }
  }
  const joined = out.join("\n");
  return joined.endsWith("\n") ? joined : `${joined}
`;
}
function removeDshEntryById(text, entryId, { requireMcpName = true } = {}) {
  const check = validateDshCordisYamlText(text);
  if (check.error) throw new Error(check.error);
  if (check.isEmptyArray) return check.normalized;
  const { lines } = check;
  const ranges = findDshEntryRanges(lines, entryId, { requireMcpName });
  if (!ranges.length) return check.normalized;
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const hit = ranges.find((r) => {
      const s = r.outerStart >= 0 ? r.outerStart : r.start;
      const e = r.outerEnd >= 0 ? r.outerEnd : r.end;
      return i >= s && i < e;
    });
    if (hit) continue;
    out.push(lines[i]);
  }
  while (out.length > 1 && out[out.length - 1] === "" && out[out.length - 2] === "") out.pop();
  const hasCode = out.some((l) => l.trim() && !l.trim().startsWith("#"));
  if (!hasCode) {
    while (out.length && out[out.length - 1] === "") out.pop();
    out.push("[]");
  }
  const joined = out.join("\n");
  return joined.endsWith("\n") ? joined : `${joined}
`;
}
function readDshCordisServer(text, serverName = MCP_SERVER_NAME) {
  const check = validateDshCordisYamlText(text);
  if (check.error) return { found: false, command: "", args: [], error: check.error };
  const ranges = findDshEntryRanges(check.lines, dshServerId(serverName));
  if (!ranges.length) return { found: false, command: "", args: [], error: "" };
  const blockLines = check.lines.slice(ranges[0].start, ranges[0].end);
  let command = "";
  let args = [];
  for (let i = 0; i < blockLines.length; i++) {
    const line = blockLines[i];
    const cmdM = /^\s*command\s*:\s*(.+?)\s*$/.exec(line);
    if (cmdM) {
      const res = collectYamlMultilineScalar(blockLines, i, cmdM[1]);
      command = res.value;
      i = res.nextIdx;
      continue;
    }
    const argsM = /^(\s*)args\s*:\s*(.*?)\s*$/.exec(line);
    if (argsM) {
      const rawTail = argsM[2].trim();
      const inlineArr = rawTail.startsWith("[") ? extractBracketArray(rawTail) : "";
      if (inlineArr) {
        args = parseYamlInlineArray(inlineArr);
      } else if (!rawTail || rawTail.startsWith("#")) {
        const baseIndent = argsM[1].length;
        const collected = [];
        let lastJ = i;
        for (let j = i + 1; j < blockLines.length; j++) {
          const itemLine = blockLines[j];
          const trimmed = itemLine.trim();
          if (!trimmed || trimmed.startsWith("#")) {
            lastJ = j;
            continue;
          }
          const indent = itemLine.search(/\S/);
          if (indent <= baseIndent) break;
          const li = /^\s*-\s+(.*)$/.exec(itemLine);
          if (li) {
            const res = collectYamlMultilineScalar(blockLines, j, li[1]);
            collected.push(res.value);
            j = res.nextIdx;
            lastJ = j;
          } else {
            break;
          }
        }
        i = lastJ;
        args = collected;
      }
    }
  }
  return { found: true, command, args, error: "" };
}
function upsertDshCordisServer(text, serverName = MCP_SERVER_NAME, { command = "node", args = [] } = {}) {
  return upsertDshEntryById(
    text,
    dshServerId(serverName),
    (indent) => buildDshCordisChildItem(serverName, { command, args }, indent),
    { requireMcpName: true }
  );
}
function removeDshCordisServer(text, serverName = MCP_SERVER_NAME) {
  return removeDshEntryById(text, dshServerId(serverName), { requireMcpName: true });
}
function buildDshHookChildLines({ queryScript = "", vaultPath = "", configDir = "" } = {}, dashIndent = 4) {
  const pad = " ".repeat(Math.max(0, dashIndent));
  const sub = " ".repeat(Math.max(0, dashIndent + 2));
  const cfgSub = " ".repeat(Math.max(0, dashIndent + 4));
  const customCfg = customConfigDirFlag(configDir);
  const lines = [
    `${pad}- id: ${DSH_RECALL_HOOK_ID}`,
    `${sub}name: ${JSON.stringify(path12.resolve(queryScript))}`,
    `${sub}config:`,
    `${cfgSub}vaultPath: ${JSON.stringify(path12.resolve(vaultPath))}`
  ];
  if (customCfg) lines.push(`${cfgSub}configDir: ${JSON.stringify(customCfg)}`);
  return lines;
}
function readDshCordisHook(text) {
  const check = validateDshCordisYamlText(text);
  if (check.error) return { found: false, name: "", vaultPath: "", configDir: "", error: check.error };
  const ranges = findDshEntryRanges(check.lines, DSH_RECALL_HOOK_ID, { requireMcpName: false });
  if (!ranges.length) return { found: false, name: "", vaultPath: "", configDir: "", error: "" };
  const blockLines = check.lines.slice(ranges[0].start, ranges[0].end);
  let name2 = "", vaultPath = "", configDir = "";
  for (let i = 0; i < blockLines.length; i++) {
    const line = blockLines[i];
    const nm = /^\s*name\s*:\s*(.+?)\s*$/.exec(line);
    if (nm) {
      const res = collectYamlMultilineScalar(blockLines, i, nm[1]);
      name2 = res.value;
      i = res.nextIdx;
      continue;
    }
    const vm = /^\s*vaultPath\s*:\s*(.+?)\s*$/.exec(line);
    if (vm) {
      const res = collectYamlMultilineScalar(blockLines, i, vm[1]);
      vaultPath = res.value;
      i = res.nextIdx;
      continue;
    }
    const cm = /^\s*configDir\s*:\s*(.+?)\s*$/.exec(line);
    if (cm) {
      const res = collectYamlMultilineScalar(blockLines, i, cm[1]);
      configDir = res.value;
      i = res.nextIdx;
    }
  }
  return { found: true, name: name2, vaultPath, configDir, error: "" };
}
function upsertDshCordisHook(text, opts = {}) {
  return upsertDshEntryById(text, DSH_RECALL_HOOK_ID, (indent) => buildDshHookChildLines(opts, indent), { requireMcpName: false });
}
function removeDshCordisHook(text) {
  return removeDshEntryById(text, DSH_RECALL_HOOK_ID, { requireMcpName: false });
}
var CLAUDE_CODE_HOOK_MARKER = "agent-deck-memory-hook";
var CLAUDE_CODE_CLIENT_ID = "claude-code";
function resolveHookPath(target, platform = process.platform) {
  const s = String(target || "");
  if (!s) return "";
  return platform === "win32" ? path12.win32.resolve(s) : path12.posix.resolve(s);
}
function shellQuoteHookArg(arg, platform = process.platform) {
  const s = String(arg || "");
  if (!s) return '""';
  if (platform === "win32") {
    if (/^[A-Za-z0-9_./:\\@=-]+$/.test(s)) return s;
    return `"${s.replace(/"/g, '\\"')}"`;
  }
  if (/^[A-Za-z0-9_./:@=-]+$/.test(s)) return s;
  return `'${s.replace(/'/g, "'\\''")}'`;
}
function buildClaudeHookCommand({ nodeCmd = "node", queryScript = "", vaultPath = "", configDir = "", verb = "session-start", platform = process.platform } = {}) {
  const parts = [
    shellQuoteHookArg(nodeCmd || "node", platform),
    shellQuoteHookArg(resolveHookPath(queryScript, platform), platform),
    "hook",
    verb,
    "--vault",
    shellQuoteHookArg(resolveHookPath(vaultPath, platform), platform),
    "--client",
    CLAUDE_CODE_CLIENT_ID
  ];
  const customCfg = customConfigDirFlag(configDir);
  if (customCfg) parts.push("--config-dir", shellQuoteHookArg(customCfg, platform));
  return parts.join(" ");
}
function isAgentDeckClaudeHookCommand(cmd) {
  return typeof cmd === "string" && (cmd.includes(CLAUDE_CODE_HOOK_MARKER) || /memory-query\.mjs["']?\s+hook\s+(?:session-start|prompt-recall)\b/.test(cmd));
}
function findAgentDeckClaudeHookCommand(groups = []) {
  for (const group of groups) {
    if (!group || typeof group !== "object") continue;
    const hooks = Array.isArray(group.hooks) ? group.hooks : [];
    for (const h of hooks) {
      if (isAgentDeckClaudeHookCommand(h?.command)) return h.command;
    }
  }
  return "";
}
function stripAgentDeckClaudeHooks(groups = []) {
  const out = [];
  let changed = false;
  for (const group of groups) {
    if (!group || typeof group !== "object" || !Array.isArray(group.hooks)) {
      out.push(group);
      continue;
    }
    const kept = group.hooks.filter((h) => !isAgentDeckClaudeHookCommand(h?.command));
    if (kept.length !== group.hooks.length) {
      changed = true;
      if (kept.length) out.push({ ...group, hooks: kept });
    } else {
      out.push(group);
    }
  }
  return { list: out, changed };
}
function parseClaudeHookCommand(cmd = "", platform = process.platform) {
  const str = String(cmd || "");
  const tokens = [];
  let i = 0;
  while (i < str.length) {
    while (i < str.length && /\s/.test(str[i])) i++;
    if (i >= str.length || str[i] === "#") break;
    let tok = "";
    while (i < str.length && !/\s/.test(str[i])) {
      const ch = str[i];
      if (ch === "'") {
        i++;
        while (i < str.length && str[i] !== "'") tok += str[i++];
        if (i < str.length && str[i] === "'") i++;
      } else if (ch === '"') {
        i++;
        while (i < str.length && str[i] !== '"') {
          if (str[i] === "\\" && i + 1 < str.length && (str[i + 1] === '"' || platform !== "win32" && str[i + 1] === "\\")) {
            tok += str[i + 1];
            i += 2;
            continue;
          }
          tok += str[i++];
        }
        if (i < str.length && str[i] === '"') i++;
      } else if (platform !== "win32" && ch === "\\" && i + 1 < str.length) {
        tok += str[i + 1];
        i += 2;
      } else {
        tok += ch;
        i++;
      }
    }
    if (tok) tokens.push(tok);
  }
  const hookIdx = tokens.indexOf("hook");
  const nodeCmd = hookIdx > 1 ? tokens[0] : "";
  const script = hookIdx > 0 ? tokens[hookIdx - 1] : "";
  let vaultPath = "";
  let configDir = "";
  for (let j = Math.max(0, hookIdx); j < tokens.length; j++) {
    if (tokens[j] === "--vault" && tokens[j + 1]) vaultPath = tokens[++j];
    else if (tokens[j] === "--config-dir" && tokens[j + 1]) configDir = normalizeCfgDir(tokens[++j]);
  }
  return { nodeCmd, name: script, vaultPath, configDir };
}
function normHookComparePath(val, platform = process.platform) {
  const s = String(val || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  return platform === "win32" ? s.toLowerCase() : s;
}
function readClaudeCodeHooks(text, { platform = process.platform } = {}) {
  const empty = { found: false, nodeCmd: "", name: "", vaultPath: "", configDir: "", outdated: false, error: "" };
  if (!String(text || "").trim()) return empty;
  try {
    const json = JSON.parse(text);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return { ...empty, error: "Claude Code settings.json \u6839\u8282\u70B9\u4E0D\u662F\u5BF9\u8C61" };
    }
    if (json.hooks !== void 0 && (!json.hooks || typeof json.hooks !== "object" || Array.isArray(json.hooks))) {
      return { ...empty, error: "Claude Code settings.json \u4E2D hooks \u5B57\u6BB5\u4E0D\u662F\u5BF9\u8C61" };
    }
    const ss = Array.isArray(json.hooks?.SessionStart) ? json.hooks.SessionStart : [];
    const up = Array.isArray(json.hooks?.UserPromptSubmit) ? json.hooks.UserPromptSubmit : [];
    const ssCmd = findAgentDeckClaudeHookCommand(ss);
    const upCmd = findAgentDeckClaudeHookCommand(up);
    if (!ssCmd && !upCmd) return empty;
    if (!ssCmd || !upCmd) return { ...empty, found: true, outdated: true };
    const ssParsed = parseClaudeHookCommand(ssCmd, platform);
    const upParsed = parseClaudeHookCommand(upCmd, platform);
    const aligned = normHookComparePath(ssParsed.name, platform) === normHookComparePath(upParsed.name, platform) && normHookComparePath(ssParsed.vaultPath, platform) === normHookComparePath(upParsed.vaultPath, platform) && normalizeCfgDir(ssParsed.configDir) === normalizeCfgDir(upParsed.configDir) && normHookComparePath(ssParsed.nodeCmd, platform) === normHookComparePath(upParsed.nodeCmd, platform);
    if (!aligned) return { ...empty, found: true, outdated: true };
    return { found: true, ...ssParsed, outdated: false, error: "" };
  } catch (e) {
    return { ...empty, error: `JSON \u89E3\u6790\u5931\u8D25\uFF1A${e?.message || e}` };
  }
}
function upsertClaudeCodeHooks(text, { nodeCmd = "node", queryScript = "", vaultPath = "", configDir = "", configPath = "", platform = process.platform } = {}) {
  const data = parseJsonObjectStrict(text, configPath);
  if (data.hooks !== void 0 && (!data.hooks || typeof data.hooks !== "object" || Array.isArray(data.hooks))) {
    throw new Error(`\u914D\u7F6E\u6587\u4EF6 hooks \u5B57\u6BB5\u4E0D\u662F JSON \u5BF9\u8C61\uFF1A${configPath}`);
  }
  const prevHooks = data.hooks && typeof data.hooks === "object" ? { ...data.hooks } : {};
  const replaceEvent = (eventName, verb) => {
    const prevList = Array.isArray(prevHooks[eventName]) ? stripAgentDeckClaudeHooks(prevHooks[eventName]).list : [];
    prevList.push({
      hooks: [{
        type: "command",
        command: buildClaudeHookCommand({ nodeCmd, queryScript, vaultPath, configDir, verb, platform })
      }]
    });
    prevHooks[eventName] = prevList;
  };
  replaceEvent("SessionStart", "session-start");
  replaceEvent("UserPromptSubmit", "prompt-recall");
  return JSON.stringify({ ...data, hooks: prevHooks }, null, 2) + "\n";
}
function removeClaudeCodeHooks(text) {
  if (!String(text || "").trim()) return text;
  const data = JSON.parse(text);
  if (!data?.hooks || typeof data.hooks !== "object") return text;
  const nextHooks = { ...data.hooks };
  let changed = false;
  for (const eventName of ["SessionStart", "UserPromptSubmit"]) {
    if (!Array.isArray(nextHooks[eventName])) continue;
    const stripped = stripAgentDeckClaudeHooks(nextHooks[eventName]);
    if (stripped.changed) {
      changed = true;
      if (stripped.list.length) nextHooks[eventName] = stripped.list;
      else delete nextHooks[eventName];
    }
  }
  if (!changed) return text;
  const nextData = { ...data };
  if (Object.keys(nextHooks).length) nextData.hooks = nextHooks;
  else delete nextData.hooks;
  return JSON.stringify(nextData, null, 2) + "\n";
}
function parseJsonObjectStrict(raw, configPath = "") {
  if (!String(raw || "").trim()) return {};
  const data = JSON.parse(raw);
  if (!data || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`\u914D\u7F6E\u6587\u4EF6\u4E0D\u662F\u6709\u6548 JSON \u5BF9\u8C61\uFF1A${configPath}`);
  }
  return data;
}
function readJsonWith(raw, extract) {
  if (!String(raw || "").trim()) return { found: false, command: "", args: [], error: "" };
  try {
    const json = JSON.parse(raw);
    if (!json || typeof json !== "object" || Array.isArray(json)) {
      return { found: false, command: "", args: [], error: "\u914D\u7F6E\u6587\u4EF6\u6839\u8282\u70B9\u4E0D\u662F JSON \u5BF9\u8C61" };
    }
    return extract(json);
  } catch (e) {
    return { found: false, command: "", args: [], error: `JSON \u89E3\u6790\u5931\u8D25\uFF1A${e?.message || e}` };
  }
}
var FORMAT_CODECS = {
  toml: {
    defaultRaw: "",
    read: (raw, serverName) => readTomlServer(raw, serverName),
    upsert: (raw, serverName, entry) => upsertTomlServer(raw, serverName, entry),
    remove: (raw, serverName) => removeTomlServer(raw, serverName)
  },
  "dsh-cordis-yaml": {
    defaultRaw: "[]\n",
    read: (raw, serverName) => readDshCordisServer(raw, serverName),
    upsert: (raw, serverName, entry) => upsertDshCordisServer(raw, serverName, entry),
    remove: (raw, serverName) => removeDshCordisServer(raw, serverName)
  },
  "opencode-json": {
    defaultRaw: "",
    read: (raw, serverName) => readJsonWith(raw, (json) => {
      if (json.mcp !== void 0 && (typeof json.mcp !== "object" || json.mcp === null || Array.isArray(json.mcp))) {
        return { found: false, command: "", args: [], error: "opencode.json \u4E2D mcp \u5B57\u6BB5\u4E0D\u662F\u5BF9\u8C61" };
      }
      if (json.mcp?.servers !== void 0 && (typeof json.mcp.servers !== "object" || json.mcp.servers === null || Array.isArray(json.mcp.servers))) {
        return { found: false, command: "", args: [], error: "opencode.json \u4E2D mcp.servers \u5B57\u6BB5\u4E0D\u662F\u5BF9\u8C61" };
      }
      const entry = json.mcp?.servers?.[serverName] || json.mcp?.[serverName];
      if (!entry || typeof entry !== "object") return { found: false, command: "", args: [], error: "" };
      const cmdArr = Array.isArray(entry.command) ? entry.command.map((x) => String(x)) : [];
      return {
        found: true,
        command: cmdArr.length ? cmdArr[0] : String(entry.command || ""),
        args: cmdArr.length > 1 ? cmdArr.slice(1) : Array.isArray(entry.args) ? entry.args.map((x) => String(x)) : [],
        error: ""
      };
    }),
    upsert: (raw, serverName, { command, args, configPath = "" }) => {
      const data = parseJsonObjectStrict(raw, configPath);
      if (data.mcp !== void 0 && (typeof data.mcp !== "object" || data.mcp === null || Array.isArray(data.mcp))) {
        throw new Error(`\u914D\u7F6E\u6587\u4EF6 mcp \u5B57\u6BB5\u4E0D\u662F JSON \u5BF9\u8C61\uFF1A${configPath}`);
      }
      const prevMcp = data.mcp ? { ...data.mcp } : {};
      if (prevMcp.servers !== void 0 && (typeof prevMcp.servers !== "object" || prevMcp.servers === null || Array.isArray(prevMcp.servers))) {
        throw new Error(`\u914D\u7F6E\u6587\u4EF6 mcp.servers \u5B57\u6BB5\u4E0D\u662F JSON \u5BF9\u8C61\uFF1A${configPath}`);
      }
      delete prevMcp[serverName];
      const nextServers = prevMcp.servers ? { ...prevMcp.servers } : {};
      nextServers[serverName] = { type: "local", command: [command, ...args] };
      return JSON.stringify({ ...data, mcp: { ...prevMcp, servers: nextServers } }, null, 2) + "\n";
    },
    remove: (raw, serverName) => {
      if (!String(raw || "").trim()) return raw;
      const data = JSON.parse(raw);
      const hasNested = Boolean(data?.mcp?.servers && Object.hasOwn(data.mcp.servers, serverName));
      const hasLegacy = Boolean(data?.mcp && Object.hasOwn(data.mcp, serverName));
      if (!hasNested && !hasLegacy) return raw;
      const nextMcp = { ...data.mcp };
      if (hasLegacy) delete nextMcp[serverName];
      if (hasNested) {
        const nextServers = { ...data.mcp.servers };
        delete nextServers[serverName];
        nextMcp.servers = nextServers;
      }
      return JSON.stringify({ ...data, mcp: nextMcp }, null, 2) + "\n";
    }
  },
  json: {
    defaultRaw: "",
    read: (raw, serverName) => readJsonWith(raw, (json) => {
      const entry = json.mcpServers?.[serverName];
      if (!entry || typeof entry !== "object") return { found: false, command: "", args: [], error: "" };
      return {
        found: true,
        command: String(entry.command || ""),
        args: Array.isArray(entry.args) ? entry.args.map((x) => String(x)) : [],
        error: ""
      };
    }),
    upsert: (raw, serverName, { command, args, configPath = "" }) => {
      const data = parseJsonObjectStrict(raw, configPath);
      const nextServers = data.mcpServers && typeof data.mcpServers === "object" && !Array.isArray(data.mcpServers) ? { ...data.mcpServers } : {};
      nextServers[serverName] = { command, args };
      return JSON.stringify({ ...data, mcpServers: nextServers }, null, 2) + "\n";
    },
    remove: (raw, serverName) => {
      if (!String(raw || "").trim()) return raw;
      const data = JSON.parse(raw);
      if (!data?.mcpServers || !Object.hasOwn(data.mcpServers, serverName)) return raw;
      const nextServers = { ...data.mcpServers };
      delete nextServers[serverName];
      return JSON.stringify({ ...data, mcpServers: nextServers }, null, 2) + "\n";
    }
  }
};

// src/context-core/mcp-handshake.js
import fs12 from "node:fs";
import path13 from "node:path";
import { spawnSync } from "node:child_process";
var HANDSHAKE_STEP_SCRIPT = `
const fs = require("fs");
const { spawn } = require("child_process");
const cfg = JSON.parse(fs.readFileSync(0, "utf8"));
const supported = new Set(["2025-06-18", "2025-03-26", "2024-11-05"]);
const child = spawn(cfg.bin, cfg.args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
let buf = "";
let errBuf = "";
let initDone = false;
let serverVersion = "";
let hasInstructions = false;
let settled = false;
const finish = (res) => {
  if (settled) return;
  settled = true;
  clearTimeout(timer);
  try { child.kill(); } catch {}
  process.stdout.write(JSON.stringify(res));
  process.exit(0);
};
const timer = setTimeout(() => {
  finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: initDone ? "tools/list \u8D85\u65F6" : "initialize \u63E1\u624B\u8D85\u65F6" });
}, cfg.timeoutMs);
child.stderr.on("data", (d) => { errBuf += String(d); });
child.on("error", (e) => finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: e && e.message || String(e) }));
child.stdout.on("data", (chunk) => {
  buf += String(chunk);
  for (;;) {
    const nl = buf.indexOf("\\n");
    if (nl < 0) break;
    const line = buf.slice(0, nl).trim();
    buf = buf.slice(nl + 1);
    if (!line) continue;
    let msg;
    try { msg = JSON.parse(line); } catch (e) { return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: "\u65E0\u6548 JSON \u54CD\u5E94" }); }
    if (msg.id === 1) {
      if (msg.error) return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: msg.error.message || "initialize rejected" });
      const ver = msg.result && msg.result.protocolVersion;
      if (!supported.has(ver) || !msg.result || typeof msg.result.capabilities !== "object") {
        return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: "\u4E0D\u652F\u6301\u7684 MCP \u534F\u8BAE\u7248\u672C\uFF1A" + String(ver || "") });
      }
      serverVersion = String((msg.result.serverInfo && msg.result.serverInfo.version) || "");
      hasInstructions = typeof msg.result.instructions === "string" && msg.result.instructions.trim().length > 0;
      initDone = true;
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\\n");
      child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} }) + "\\n");
    } else if (msg.id === 2) {
      if (!initDone) return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: "\u672A\u5B8C\u6210 initialize \u5373\u8FD4\u56DE tools/list" });
      if (msg.error) return finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: msg.error.message || "tools/list error" });
      const tools = Array.isArray(msg.result && msg.result.tools) ? msg.result.tools : [];
      const toolNames = tools.map((t) => t.name);
      const hasBrief = toolNames.includes("context_brief");
      const hasInspect = toolNames.includes("memory_inspect");
      const hasPropose = toolNames.includes("memory_propose");
      const hasCheckpoint = toolNames.includes("task_checkpoint");
      const hasVaultTools = toolNames.includes("vault_find");
      const wantMode = cfg.toolsMode === "memory-only" ? "memory-only" : "all";
      const expectedCount = wantMode === "memory-only"
        ? (cfg.allowWrite ? 4 : 3)
        : (cfg.allowWrite ? 8 : 6);
      const readOnlySet = new Set(["context_brief", "memory_search", "memory_inspect", "vault_find", "vault_read", "vault_related"]);
      const annotationsOk = tools
        .filter((t) => readOnlySet.has(t.name))
        .every((t) => t.annotations && t.annotations.readOnlyHint === true);
      const okMode = wantMode === "memory-only"
        ? (!hasVaultTools && !hasCheckpoint)
        : (hasVaultTools && (cfg.allowWrite ? hasCheckpoint : !hasCheckpoint));
      const okWrite = cfg.allowWrite ? hasPropose : !hasPropose;
      const ok = hasInstructions && Boolean(serverVersion) && hasBrief && hasInspect && tools.length === expectedCount && okMode && okWrite && annotationsOk;
      try { child.stdin.end(); } catch {}
      return finish({
        ok,
        toolsCount: tools.length,
        toolNames,
        serverVersion,
        hasInstructions,
        error: ok ? "" : "\u5DE5\u5177\u5951\u7EA6\u5F02\u5E38\uFF08mode=" + wantMode + ", count=" + tools.length + "/" + expectedCount + ", allowWrite=" + Boolean(cfg.allowWrite) + ", instructions=" + hasInstructions + ", annotationsOk=" + annotationsOk + "\uFF09",
      });
    }
  }
});
child.on("close", (code) => {
  if (!settled) finish({ ok: false, toolsCount: 0, toolNames: [], serverVersion, hasInstructions, error: errBuf.trim() || ("exit " + code) });
});
child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", clientInfo: { name: "agent-deck-check", version: "1" }, capabilities: {} } }) + "\\n");
`;
function verifyMcpHandshake({
  mcpScript,
  vaultPath,
  allowWrite = false,
  toolsMode = "",
  configDir = "",
  indexDir = "",
  timeoutMs = 6e3,
  nodeBin = ""
} = {}) {
  if (!mcpScript || !fs12.existsSync(mcpScript)) {
    return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs: 0, error: `\u627E\u4E0D\u5230 MCP \u811A\u672C\uFF1A${mcpScript || "(\u672A\u6307\u5B9A)"}` };
  }
  if (!vaultPath || !fs12.existsSync(vaultPath)) {
    return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs: 0, error: `\u627E\u4E0D\u5230 Vault \u76EE\u5F55\uFF1A${vaultPath || "(\u672A\u6307\u5B9A)"}` };
  }
  const resolved = nodeBin && fs12.existsSync(nodeBin) ? nodeBin : resolveNodeBinary();
  let bin = resolved;
  let spawnEnv = process.env;
  if (!bin) {
    if (process.versions?.electron && fs12.existsSync(process.execPath)) {
      bin = process.execPath;
      spawnEnv = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
    } else {
      bin = "node";
    }
  }
  const wantToolsMode = toolsMode || mcpSettingsOf(vaultPath, { configDir }).toolsMode;
  const args = buildMcpArgs(mcpScript, vaultPath, Boolean(allowWrite), configDir);
  if (indexDir) args.push("--index-dir", path13.resolve(indexDir));
  const t0 = Date.now();
  const res = spawnSync(bin, ["-e", HANDSHAKE_STEP_SCRIPT], {
    input: JSON.stringify({ bin, args, allowWrite: Boolean(allowWrite), toolsMode: wantToolsMode, timeoutMs }),
    encoding: "utf8",
    timeout: timeoutMs + 1e3,
    env: spawnEnv,
    windowsHide: true
  });
  const latencyMs = Date.now() - t0;
  if (res.error) return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs, error: res.error.message || String(res.error) };
  if (res.status !== 0 && !String(res.stdout || "").trim()) {
    return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs, error: (res.stderr || "").trim() || `exit ${res.status}` };
  }
  try {
    const parsed = JSON.parse(String(res.stdout || "").trim());
    return {
      ok: Boolean(parsed.ok),
      toolsCount: Number(parsed.toolsCount) || 0,
      toolNames: Array.isArray(parsed.toolNames) ? parsed.toolNames : [],
      serverVersion: String(parsed.serverVersion || ""),
      hasInstructions: Boolean(parsed.hasInstructions),
      latencyMs,
      error: parsed.error || ""
    };
  } catch (e) {
    return { ok: false, toolsCount: 0, toolNames: [], serverVersion: "", hasInstructions: false, latencyMs, error: `\u89E3\u6790 MCP \u54CD\u5E94\u5931\u8D25\uFF1A${e?.message || e}` };
  }
}

// src/context-core/mcp-clients.js
function defaultHome(homeDir) {
  return homeDir ? path14.resolve(homeDir) : os3.homedir();
}
function normPath2(p, platform = process.platform) {
  const s = String(p || "").trim();
  if (!s) return "";
  if (platform === "win32" || /^[a-z]:[\\/]|^\/\/\?\//i.test(s) || /^\\\\/.test(s)) return pathKey(s, platform);
  const clean = path14.resolve(s).replace(/\\/g, "/").replace(/\/+$/, "");
  return clean;
}
function clientSpecs({ homeDir = "", platform = process.platform, env = process.env, configOverrides = null } = {}) {
  const home = defaultHome(homeDir);
  const codexHome = env?.CODEX_HOME && !homeDir ? path14.resolve(env.CODEX_HOME) : path14.join(home, ".codex");
  const claudeDesktopPath = path14.join(
    osUserDataDir({ homeDir: home, platform, env: homeDir ? {} : env }),
    "Claude",
    "claude_desktop_config.json"
  );
  const openCodeDir = env?.XDG_CONFIG_HOME && !homeDir ? path14.join(path14.resolve(env.XDG_CONFIG_HOME), "opencode") : path14.join(home, ".config", "opencode");
  const dshHome = env?.DSH_HOME && !homeDir ? path14.resolve(env.DSH_HOME) : path14.join(home, ".dsh");
  const specs = [
    {
      id: "claude-code",
      label: "Claude Code",
      format: "json",
      configPath: path14.join(home, ".claude.json"),
      detectPath: path14.join(home, ".claude"),
      restartHint: "\u91CD\u5F00 Claude Code \u4F1A\u8BDD\u751F\u6548",
      recallHook: {
        format: "claude-code-hooks",
        configPath: path14.join(home, ".claude", "settings.json"),
        detectPath: path14.join(home, ".claude"),
        restartHint: "\u91CD\u5F00 Claude Code \u4F1A\u8BDD\u751F\u6548"
      }
    },
    {
      id: "codex",
      label: "Codex",
      format: "toml",
      configPath: path14.join(codexHome, "config.toml"),
      detectPath: codexHome,
      restartHint: "\u91CD\u5F00 Codex \u4F1A\u8BDD\u751F\u6548"
    },
    {
      id: "cursor",
      label: "Grok Build",
      format: "json",
      configPath: path14.join(home, ".cursor", "mcp.json"),
      detectPath: path14.join(home, ".cursor"),
      restartHint: "\u91CD\u542F Grok Build \u6216\u5237\u65B0 MCP \u751F\u6548"
    },
    {
      id: "antigravity",
      label: "Antigravity",
      format: "json",
      configPath: path14.join(home, ".gemini", "antigravity", "mcp_config.json"),
      detectPath: path14.join(home, ".gemini", "antigravity"),
      restartHint: "\u5237\u65B0 Antigravity MCP \u751F\u6548"
    },
    {
      id: "claude-desktop",
      label: "Claude Desktop",
      format: "json",
      configPath: claudeDesktopPath,
      detectPath: path14.dirname(claudeDesktopPath),
      restartHint: "\u91CD\u542F Claude Desktop \u751F\u6548"
    },
    {
      id: "gemini-cli",
      label: "Gemini CLI",
      format: "json",
      configPath: path14.join(home, ".gemini", "settings.json"),
      detectPath: path14.join(home, ".gemini"),
      restartHint: "\u91CD\u5F00 Gemini CLI \u4F1A\u8BDD\u751F\u6548"
    },
    {
      id: "opencode",
      label: "OpenCode",
      format: "opencode-json",
      configPath: path14.join(openCodeDir, "opencode.json"),
      detectPath: openCodeDir,
      altDetectPaths: [path14.join(home, ".local", "share", "opencode")],
      restartHint: "\u91CD\u5F00 OpenCode \u4F1A\u8BDD\u751F\u6548"
    },
    {
      id: "dsh-desktop",
      label: "DeepSeek Harness",
      format: "dsh-cordis-yaml",
      configPath: path14.join(dshHome, "profiles", "desktop", "cordis.patch.yml"),
      detectPath: path14.join(dshHome, "profiles", "desktop"),
      restartHint: "\u91CD\u542F DeepSeek Harness \u751F\u6548",
      recallHook: {
        format: "dsh-cordis-yaml",
        configPath: path14.join(dshHome, "profiles", "desktop", "cordis.patch.yml"),
        detectPath: path14.join(dshHome, "profiles", "desktop"),
        restartHint: "\u91CD\u542F DeepSeek Harness \u751F\u6548"
      }
    },
    {
      id: "dsh-acp",
      label: "DeepSeek Harness (ACP)",
      format: "dsh-cordis-yaml",
      configPath: path14.join(dshHome, "profiles", "acp", "cordis.patch.yml"),
      detectPath: path14.join(dshHome, "profiles", "acp"),
      restartHint: "\u91CD\u5F00 dsh acp \u4F1A\u8BDD\u751F\u6548",
      recallHook: {
        format: "dsh-cordis-yaml",
        configPath: path14.join(dshHome, "profiles", "acp", "cordis.patch.yml"),
        detectPath: path14.join(dshHome, "profiles", "acp"),
        restartHint: "\u91CD\u5F00 dsh acp \u4F1A\u8BDD\u751F\u6548"
      }
    }
  ];
  if (configOverrides && typeof configOverrides === "object") {
    for (const spec of specs) {
      if (configOverrides[spec.id]) {
        spec.configPath = path14.resolve(configOverrides[spec.id]);
        if (spec.recallHook && spec.recallHook.format === "dsh-cordis-yaml") {
          spec.recallHook.configPath = path14.resolve(configOverrides[spec.id]);
        }
      }
      if (configOverrides[`${spec.id}:hook`] && spec.recallHook) {
        spec.recallHook.configPath = path14.resolve(configOverrides[`${spec.id}:hook`]);
      }
    }
  }
  return specs;
}
var OBSIDIAN_DEFAULT_CONFIG_DIR = CONFIG_DIRS[1];
var HOOK_CODECS = {
  "dsh-cordis-yaml": {
    defaultRaw: "[]\n",
    read: (raw) => readDshCordisHook(raw),
    upsert: (raw, opts) => upsertDshCordisHook(raw, opts),
    remove: (raw) => removeDshCordisHook(raw)
  },
  "claude-code-hooks": {
    defaultRaw: "{}\n",
    read: (raw, opts) => readClaudeCodeHooks(raw, opts),
    upsert: (raw, opts) => upsertClaudeCodeHooks(raw, opts),
    remove: (raw) => removeClaudeCodeHooks(raw)
  }
};
function normClientCfgDir(dir) {
  const c = customConfigDirFlag(dir);
  return c === OBSIDIAN_DEFAULT_CONFIG_DIR ? "" : c;
}
function listRecallHookClients({
  vaultPath = "",
  queryScript = "",
  configDir = "",
  homeDir = "",
  platform = process.platform,
  env = process.env,
  configOverrides = null
} = {}) {
  const specs = clientSpecs({ homeDir, platform, env, configOverrides }).filter((s) => Boolean(s.recallHook));
  const p = platform === "win32" ? path14.win32 : path14.posix;
  const home = defaultHome(homeDir);
  const wantScript = normPath2(queryScript, platform);
  const wantVault = normPath2(vaultPath, platform);
  const wantCfg = normClientCfgDir(configDir);
  return specs.map((spec) => {
    const hook = spec.recallHook;
    const codec = HOOK_CODECS[hook.format];
    const detected = fs13.existsSync(hook.detectPath) || fs13.existsSync(hook.configPath);
    let parsed = { exists: false, found: false, nodeCmd: "", name: "", vaultPath: "", configDir: "", outdated: false, error: "" };
    if (fs13.existsSync(hook.configPath)) {
      try {
        parsed = { exists: true, ...codec.read(fs13.readFileSync(hook.configPath, "utf8"), { platform }) };
      } catch (e) {
        parsed = { exists: true, found: false, nodeCmd: "", name: "", vaultPath: "", configDir: "", outdated: false, error: e?.message || String(e) };
      }
    }
    const baseCmd = p.basename(parsed.nodeCmd || "").toLowerCase();
    const validNodeName = baseCmd === "node" || baseCmd === "node.exe";
    const validNode = hook.format !== "claude-code-hooks" || validNodeName && (!p.isAbsolute(parsed.nodeCmd) || isNodeBinaryFile(parsed.nodeCmd, platform));
    const matches = parsed.found && !parsed.outdated && validNode && (!wantScript || normPath2(parsed.name, platform) === wantScript) && (!wantVault || normPath2(parsed.vaultPath, platform) === wantVault) && normClientCfgDir(parsed.configDir) === wantCfg;
    let status = "not-installed";
    if (parsed.error) status = "error";
    else if (parsed.found) status = matches ? "connected" : "outdated";
    const rawRel = hook.configPath.startsWith(home + p.sep) || hook.configPath === home ? `~${hook.configPath.slice(home.length)}` : hook.configPath;
    const displayPath = platform === "win32" ? rawRel : rawRel.replace(/\\/g, "/");
    return {
      id: spec.id,
      label: spec.label,
      format: hook.format,
      experimental: true,
      detected,
      installed: parsed.found,
      matches,
      status,
      configPath: hook.configPath,
      displayPath,
      restartHint: hook.restartHint || spec.restartHint,
      error: parsed.error || ""
    };
  });
}
function installRecallHook(clientId, {
  vaultPath = "",
  queryScript = "",
  configDir = "",
  backup = true,
  homeDir = "",
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
  configOverrides = null
} = {}) {
  const spec = clientSpecs({ homeDir, platform, env, configOverrides }).find((s) => s.id === clientId && s.recallHook);
  if (!spec) {
    throw new Error(`Direct Recall Hook \u5F53\u524D\u4EC5\u652F\u6301 DeepSeek Harness\uFF08dsh-desktop / dsh-acp\uFF09\u4E0E Claude Code\uFF08claude-code\uFF09\uFF1A${clientId}`);
  }
  if (!vaultPath || !fs13.existsSync(vaultPath)) throw new Error(`\u627E\u4E0D\u5230 Vault \u76EE\u5F55\uFF1A${vaultPath || "(\u672A\u6307\u5B9A)"}`);
  if (!queryScript || !fs13.existsSync(queryScript)) throw new Error(`\u627E\u4E0D\u5230 memory-query.mjs \u811A\u672C\uFF1A${queryScript || "(\u672A\u6307\u5B9A)"}`);
  const hook = spec.recallHook;
  const codec = HOOK_CODECS[hook.format];
  const nodeCmd = resolveNodeBinary({ homeDir, platform, env, execPath }) || "node";
  const raw = fs13.existsSync(hook.configPath) ? fs13.readFileSync(hook.configPath, "utf8") : codec.defaultRaw;
  const next = codec.upsert(raw, { nodeCmd, queryScript, vaultPath, configDir, configPath: hook.configPath, platform });
  writeAtomicWithBackup(hook.configPath, next, { backup });
  return { ok: true, id: spec.id, label: spec.label, configPath: hook.configPath, restartHint: hook.restartHint || spec.restartHint };
}
function uninstallRecallHook(clientId, {
  backup = true,
  homeDir = "",
  platform = process.platform,
  env = process.env,
  configOverrides = null
} = {}) {
  const spec = clientSpecs({ homeDir, platform, env, configOverrides }).find((s) => s.id === clientId && s.recallHook);
  if (!spec) {
    throw new Error(`Direct Recall Hook \u5F53\u524D\u4EC5\u652F\u6301 DeepSeek Harness\uFF08dsh-desktop / dsh-acp\uFF09\u4E0E Claude Code\uFF08claude-code\uFF09\uFF1A${clientId}`);
  }
  const hook = spec.recallHook;
  const codec = HOOK_CODECS[hook.format];
  if (!fs13.existsSync(hook.configPath)) {
    return { ok: true, id: spec.id, removed: false, configPath: hook.configPath };
  }
  const raw = fs13.readFileSync(hook.configPath, "utf8");
  const next = codec.remove(raw);
  if (next === raw) return { ok: true, id: spec.id, removed: false, configPath: hook.configPath };
  writeAtomicWithBackup(hook.configPath, next, { backup });
  return { ok: true, id: spec.id, removed: true, configPath: hook.configPath };
}
function readClientEntry(spec) {
  if (!fs13.existsSync(spec.configPath)) {
    return { exists: false, found: false, command: "", args: [], error: "" };
  }
  let raw = "";
  try {
    raw = fs13.readFileSync(spec.configPath, "utf8");
  } catch (e) {
    return { exists: true, found: false, command: "", args: [], error: e?.message || String(e) };
  }
  const codec = FORMAT_CODECS[spec.format] || FORMAT_CODECS.json;
  return { exists: true, ...codec.read(raw, MCP_SERVER_NAME) };
}
function listMcpClients({
  vaultPath = "",
  mcpScript = "",
  allowWrite = false,
  configDir = "",
  homeDir = "",
  platform = process.platform,
  env = process.env,
  configOverrides = null
} = {}) {
  const specs = clientSpecs({ homeDir, platform, env, configOverrides });
  const home = defaultHome(homeDir);
  const wantScript = mcpScript ? normPath2(mcpScript, platform) : "";
  const wantVault = vaultPath ? normPath2(vaultPath, platform) : "";
  const wantCfgDir = normClientCfgDir(configDir);
  return specs.map((spec) => {
    const detected = fs13.existsSync(spec.configPath) || fs13.existsSync(spec.detectPath) || Array.isArray(spec.altDetectPaths) && spec.altDetectPaths.some((p) => fs13.existsSync(p));
    const cur = readClientEntry(spec);
    const parsed = cur.found ? parseServerArgs(cur.args) : { script: "", vault: "", configDir: "", allowWrite: false };
    let status = "not-installed";
    if (cur.error) status = "error";
    else if (cur.found) {
      const sameScript = !wantScript || normPath2(parsed.script, platform) === wantScript;
      const sameVault = !wantVault || normPath2(parsed.vault, platform) === wantVault;
      const sameCfg = normClientCfgDir(parsed.configDir) === wantCfgDir;
      const sameMode = parsed.allowWrite === Boolean(allowWrite);
      const baseCmd = platformBasename(cur.command || "", platform).toLowerCase();
      const validNodeName = baseCmd === "node" || baseCmd === "node.exe";
      const sameCmd = validNodeName && (!platformIsAbsolute(cur.command, platform) || isNodeBinaryFile(cur.command, platform));
      status = sameScript && sameVault && sameCfg && sameMode && sameCmd ? "connected" : "outdated";
    }
    const relSep = platform === "win32" || /^(?:[a-zA-Z]:\\|\\\\)/.test(spec.configPath) ? path14.win32.sep : path14.posix.sep;
    const rawRel = spec.configPath.startsWith(home + relSep) || spec.configPath === home ? `~${spec.configPath.slice(home.length)}` : spec.configPath;
    const displayPath = platform === "win32" ? rawRel : rawRel.replace(/\\/g, "/");
    return {
      id: spec.id,
      label: spec.label,
      format: spec.format,
      configPath: spec.configPath,
      displayPath,
      restartHint: spec.restartHint,
      detected,
      installed: cur.found,
      status,
      currentVault: parsed.vault,
      currentScript: parsed.script,
      currentConfigDir: parsed.configDir,
      currentAllowWrite: parsed.allowWrite,
      error: cur.error
    };
  });
}
function installMcpClient(clientId, {
  vaultPath,
  mcpScript,
  allowWrite = false,
  configDir = "",
  backup = true,
  homeDir = "",
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
  configOverrides = null
} = {}) {
  if (!vaultPath || !fs13.existsSync(vaultPath)) throw new Error(`\u627E\u4E0D\u5230 Vault \u76EE\u5F55\uFF1A${vaultPath || "(\u672A\u6307\u5B9A)"}`);
  if (!mcpScript || !fs13.existsSync(mcpScript)) throw new Error(`\u627E\u4E0D\u5230 MCP \u811A\u672C\uFF1A${mcpScript || "(\u672A\u6307\u5B9A)"}`);
  const specs = clientSpecs({ homeDir, platform, env, configOverrides });
  const spec = specs.find((s) => s.id === clientId);
  if (!spec) throw new Error(`\u4E0D\u652F\u6301\u7684 MCP \u5BA2\u6237\u7AEF\uFF1A${clientId}`);
  const nodeCmd = resolveNodeBinary({ homeDir, platform, env, execPath }) || "node";
  const args = buildMcpArgs(mcpScript, vaultPath, Boolean(allowWrite), configDir);
  const codec = FORMAT_CODECS[spec.format] || FORMAT_CODECS.json;
  const raw = fs13.existsSync(spec.configPath) ? fs13.readFileSync(spec.configPath, "utf8") : codec.defaultRaw;
  const next = codec.upsert(raw, MCP_SERVER_NAME, { command: nodeCmd, args, configPath: spec.configPath });
  writeAtomicWithBackup(spec.configPath, next, { backup });
  return { ok: true, id: spec.id, label: spec.label, configPath: spec.configPath, allowWrite: Boolean(allowWrite), restartHint: spec.restartHint };
}
function uninstallMcpClient(clientId, {
  backup = true,
  homeDir = "",
  platform = process.platform,
  env = process.env,
  configOverrides = null
} = {}) {
  const specs = clientSpecs({ homeDir, platform, env, configOverrides });
  const spec = specs.find((s) => s.id === clientId);
  if (!spec) throw new Error(`\u4E0D\u652F\u6301\u7684 MCP \u5BA2\u6237\u7AEF\uFF1A${clientId}`);
  if (!fs13.existsSync(spec.configPath)) {
    return { ok: true, id: spec.id, removed: false, configPath: spec.configPath };
  }
  const codec = FORMAT_CODECS[spec.format] || FORMAT_CODECS.json;
  const raw = fs13.readFileSync(spec.configPath, "utf8");
  const next = codec.remove(raw, MCP_SERVER_NAME);
  if (next === raw) return { ok: true, id: spec.id, removed: false, configPath: spec.configPath };
  writeAtomicWithBackup(spec.configPath, next, { backup });
  return { ok: true, id: spec.id, removed: true, configPath: spec.configPath };
}

// src/context-core/recall-hook.js
import { createHash as createHash8, randomUUID as randomUUID2 } from "node:crypto";
import fs14 from "node:fs";
import os4 from "node:os";
import path15 from "node:path";
function inferProjectFromCwd2(vault, cwd = "", opts = {}) {
  const { projectName, isCodeProject } = resolveContextScope(vault, { cwd, configDir: opts.configDir || "" });
  return { projectName, isCodeProject };
}
var DSH_HOOK_SOURCE_KIND = "agent-deck-memory";
var DSH_HOOK_INJECT = {
  agents: { required: false },
  workingDirectory: { required: false }
};
var HOOK_STATE_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var HOOK_STATE_MAX_FILES = 50;
var MIN_PROMPT_RECALL_CHARS = 12;
var HOOK_STATE_VERSION = 3;
function defaultHookStateDir({ homeDir = "", stateDir = "" } = {}) {
  if (stateDir) return path15.resolve(stateDir);
  const home = homeDir ? path15.resolve(homeDir) : os4.homedir();
  return path15.join(home, ".agent-deck", "hook-state");
}
function safeStateKey(rawKey = "") {
  const raw = String(rawKey || "").trim() || "default";
  const clean = raw.replace(/[^A-Za-z0-9_.-]+/g, "_").replace(/^_+|_+$/g, "");
  const hash2 = createHash8("sha256").update(raw).digest("hex").slice(0, 10);
  if (!clean) return `s-${hash2}`;
  return clean.length > 48 ? `${clean.slice(0, 48)}-${hash2}` : `${clean}-${hash2}`;
}
function recallScope(vault, configDir, project, taskId = "") {
  return createHash8("sha256").update(JSON.stringify([realPathSafe(vault), configDir, project, taskId])).digest("hex").slice(0, 16);
}
function emptyHookState(now = Date.now()) {
  return { version: HOOK_STATE_VERSION, injectedIds: [], profileSent: false, discoverySent: false, updatedAt: now };
}
function loadHookState(stateId, opts = {}) {
  const dir = defaultHookStateDir(opts);
  const filePath = path15.join(dir, `${safeStateKey(stateId)}.json`);
  const now = opts.nowMs || Date.now();
  try {
    const raw = fs14.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.version !== HOOK_STATE_VERSION || opts.scope && parsed.scope !== opts.scope) return emptyHookState(now);
    const updatedAt = Number(parsed.updatedAt) || 0;
    if (updatedAt && now - updatedAt > HOOK_STATE_TTL_MS) return emptyHookState(now);
    return {
      version: HOOK_STATE_VERSION,
      injectedIds: Array.isArray(parsed.injectedIds) ? [...new Set(parsed.injectedIds.map(String).filter(Boolean))] : [],
      profileSent: Boolean(parsed.profileSent),
      discoverySent: Boolean(parsed.discoverySent),
      updatedAt: updatedAt || now
    };
  } catch {
    return emptyHookState(now);
  }
}
function pruneHookStateDir(dir, now) {
  try {
    const files2 = fs14.readdirSync(dir).filter((n) => n.endsWith(".json")).map((n) => {
      const p = path15.join(dir, n);
      try {
        return { path: p, mtimeMs: fs14.statSync(p).mtimeMs };
      } catch {
        return null;
      }
    }).filter(Boolean).sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (let i = 0; i < files2.length; i++) {
      if (i >= HOOK_STATE_MAX_FILES || now - files2[i].mtimeMs > HOOK_STATE_TTL_MS) {
        try {
          fs14.rmSync(files2[i].path, { force: true });
        } catch {
        }
      }
    }
  } catch {
  }
}
function saveHookState(stateId, state, opts = {}) {
  const dir = defaultHookStateDir(opts);
  const filePath = path15.join(dir, `${safeStateKey(stateId)}.json`);
  const now = opts.nowMs || Date.now();
  const payload = {
    version: HOOK_STATE_VERSION,
    scope: opts.scope || "",
    injectedIds: [...new Set((state?.injectedIds || []).map(String).filter(Boolean))].slice(-200),
    profileSent: Boolean(state?.profileSent),
    discoverySent: Boolean(state?.discoverySent),
    updatedAt: now
  };
  writeAtomicSync(filePath, JSON.stringify(payload));
  pruneHookStateDir(dir, now);
  return filePath;
}
function compactMemoryBullet(entry, { why = [], lang = "zh" } = {}) {
  const isEn = lang === "en";
  const proj = entry.project ? ` [${entry.project}]` : "";
  const verified = entry.verified ? isEn ? " (verified)" : "\uFF08\u5DF2\u786E\u8BA4\uFF09" : "";
  const src = (entry.sources || []).map(sourceLink).find(Boolean);
  const srcHint = src ? isEn ? ` \xB7 source: ${src}` : ` \xB7 \u6765\u6E90\uFF1A${src}` : "";
  const whyHint = why.length ? isEn ? ` (matched: ${why.slice(0, 3).join(", ")})` : `\uFF08\u547D\u4E2D\uFF1A${why.slice(0, 3).join("\u3001")}\uFF09` : "";
  const kindLbl = isEn ? entry.kind || entry.type : entry.type || entry.kind;
  return isEn ? `- ${kindLbl}${verified}${proj}: ${entry.text}${whyHint}${srcHint}` : `- ${kindLbl}${verified}${proj}\uFF1A${entry.text}${whyHint}${srcHint}`;
}
function recallBlock(header, entries, maxChars, { injectedIds = /* @__PURE__ */ new Set(), lang = "zh" } = {}) {
  if (maxChars <= header.length) return { text: "", ids: [] };
  const formatLine = (entry) => compactMemoryBullet(entry, { why: entry.why, lang });
  const lines = [header];
  const ids = [];
  let size = header.length;
  for (const entry of entries) {
    if (entry.id && injectedIds.has(entry.id)) continue;
    const line = formatLine(entry);
    if (size + line.length + 1 > maxChars) continue;
    lines.push(line);
    if (entry.id) ids.push(entry.id);
    size += line.length + 1;
  }
  const omitted = entries.length - (lines.length - 1);
  const hint = cx(lang, `\uFF08${omitted} \u6761\u53D7\u9884\u7B97\u9650\u5236\uFF0C\u53EF\u6309\u9700\u68C0\u7D22\u3002\uFF09`, `(${omitted} omitted due to budget; search if needed.)`);
  if (omitted && lines.length > 1 && size + 1 + hint.length <= maxChars) lines.push(hint);
  return { text: lines.length > 1 ? lines.join("\n") : "", ids };
}
function runSessionStartRecall({
  vault = "",
  cwd = "",
  sessionId = "",
  taskId = "",
  configDir = "",
  stateDir = "",
  traceDir = "",
  indexDir = "",
  homeDir = "",
  client = "",
  nowMs = Date.now()
} = {}) {
  const t0 = Date.now();
  if (!vault || !fs14.existsSync(vault)) {
    return { injected: false, text: "", memoryIds: [], projectName: "", isCodeProject: null };
  }
  const scopeInfo = resolveContextScope(vault, { cwd, taskRef: taskId, configDir });
  const active = activeMemories(loadMemories(vault, { configDir }).entries);
  const pluginCfg = readPluginConfig(vault, { configDir });
  const lang = resolveContextLang({ config: pluginCfg, env: process.env });
  const baseStats = pluginCfg?.dream?.hitStats || null;
  const hitStats = mergeHitStats(baseStats, readExternalHitStats(vault, { indexDir }));
  const dedupKey = scopeInfo.taskId || sessionId || "";
  const stateOpts = { stateDir, homeDir, nowMs, scope: recallScope(vault, configDir, scopeInfo.projectName, scopeInfo.taskId) };
  const state = loadHookState(dedupKey, stateOpts);
  const profile = buildMemoryProfile(active, {
    projectName: scopeInfo.projectName,
    projectScopedDynamic: Boolean(scopeInfo.domainName),
    isCodeProject: scopeInfo.isCodeProject,
    maxStatic: 6,
    maxDynamic: 4,
    maxChars: 900,
    hitStats,
    nowMs
  });
  const staticBlock = recallBlock(
    cx(
      lang,
      "\u5E38\u9A7B\u4E2A\u4EBA\u753B\u50CF\u4E0E\u504F\u597D\uFF08[\u8BB0\u5FC6] \u81EA\u52A8\u6CE8\u5165\uFF1B\u4E0E\u672C\u6B21\u660E\u786E\u6307\u4EE4\u51B2\u7A81\u65F6\u4EE5\u672C\u6B21\u4E3A\u51C6\uFF09\uFF1A",
      "Static user profile & preferences (auto-injected [memory]; current instructions take precedence):"
    ),
    profile.staticEntries,
    620,
    { lang }
  );
  const dynamicBlock = recallBlock(
    cx(
      lang,
      `\u8FD1\u671F\u6D3B\u8DC3\u4E0A\u4E0B\u6587\uFF08\u8FD1 14 \u5929\u6C89\u6DC0${scopeInfo.projectName ? ` \xB7 \u9879\u76EE ${scopeInfo.projectName}` : ""}\uFF09\uFF1A`,
      `Recent active context (last 14 days${scopeInfo.projectName ? ` \xB7 project ${scopeInfo.projectName}` : ""}):`
    ),
    profile.dynamicEntries,
    420,
    { lang }
  );
  const memoryIds = [...staticBlock.ids, ...dynamicBlock.ids];
  if (dedupKey) {
    state.profileSent = Boolean(staticBlock.text || dynamicBlock.text);
    state.injectedIds = [.../* @__PURE__ */ new Set([...state.injectedIds, ...memoryIds])];
    saveHookState(dedupKey, state, stateOpts);
  }
  const text = [staticBlock.text, dynamicBlock.text].filter(Boolean).join("\n\n");
  recordMcpCall({
    source: "hook",
    client,
    tool: "hook_session_start",
    mode: "session-start",
    scope: "all",
    project: scopeInfo.projectName,
    taskId: scopeInfo.taskId,
    zeroHit: !memoryIds.length,
    resultCount: memoryIds.length,
    hitIds: memoryIds,
    outputChars: text.length,
    latencyMs: Date.now() - t0
  }, { traceDir, nowMs });
  if (memoryIds.length) {
    recordExternalHits(vault, memoryIds, { indexDir, source: "hook", tool: "hook_session_start", nowMs });
  }
  return { injected: Boolean(text), text, memoryIds, projectName: scopeInfo.projectName, isCodeProject: scopeInfo.isCodeProject };
}
function runPromptRecall({
  vault = "",
  cwd = "",
  sessionId = "",
  taskId = "",
  prompt = "",
  configDir = "",
  stateDir = "",
  traceDir = "",
  indexDir = "",
  homeDir = "",
  client = "",
  maxHits = 3,
  maxChars = 900,
  nowMs = Date.now()
} = {}) {
  const t0 = Date.now();
  const cleanPrompt = String(prompt || "").trim();
  if (!vault || !fs14.existsSync(vault) || cleanPrompt.length < MIN_PROMPT_RECALL_CHARS || /^[/!]/.test(cleanPrompt)) {
    return { injected: false, text: "", memoryIds: [], mode: "skip", projectName: "" };
  }
  const scopeInfo = resolveContextScope(vault, { cwd, taskRef: taskId, configDir });
  const dedupKey = scopeInfo.taskId || sessionId || "";
  const stateOpts = { stateDir, homeDir, nowMs, scope: recallScope(vault, configDir, scopeInfo.projectName, scopeInfo.taskId) };
  const state = dedupKey ? loadHookState(dedupKey, stateOpts) : emptyHookState(nowMs);
  const active = activeMemories(loadMemories(vault, { configDir }).entries);
  const pluginCfg = readPluginConfig(vault, { configDir });
  const lang = resolveContextLang({ config: pluginCfg, env: process.env });
  const baseStats = pluginCfg?.dream?.hitStats || null;
  const hitStats = mergeHitStats(baseStats, readExternalHitStats(vault, { indexDir }));
  let aliasMap = null;
  try {
    aliasMap = loadVaultAliasMap(vault, { configDir, disableFts: true });
  } catch {
    aliasMap = null;
  }
  const glossary = scopeInfo.projectName ? loadProjectGlossary(vault, scopeInfo.projectName, { configDir }) : null;
  aliasMap = withGlossaryAliases(aliasMap, glossary);
  const terms2 = formatProjectGlossary(glossary, matchGlossary(glossary, cleanPrompt), { maxChars: Math.min(420, maxChars), lang });
  const hits = searchMemories(active, cleanPrompt, maxHits, {
    project: scopeInfo.projectName,
    domainName: scopeInfo.domainName,
    isCodeProject: scopeInfo.isCodeProject,
    automatic: true,
    aliasMap,
    excludeIds: state.injectedIds,
    hitStats,
    nowMs
  });
  if (hits.length || terms2) {
    const { text: memoryText, ids: memoryIds } = recallBlock(
      cx(
        lang,
        "\u76F8\u5173\u957F\u671F\u8BB0\u5FC6\uFF08\u6309\u5F53\u524D\u95EE\u9898\u53EC\u56DE\uFF0C\u5F71\u54CD\u5224\u65AD\u65F6\u6807\u51FA [\u8BB0\u5FC6]\uFF09\uFF1A",
        "Relevant memories (recalled for this prompt; cite [memory] if used):"
      ),
      hits.map(({ entry, why }) => ({ ...entry, why })),
      maxChars - (terms2 ? terms2.length + 2 : 0),
      { injectedIds: new Set(state.injectedIds), lang }
    );
    const text = [terms2, memoryText].filter(Boolean).join("\n\n");
    if (dedupKey && text) {
      state.injectedIds = [.../* @__PURE__ */ new Set([...state.injectedIds, ...memoryIds])];
      saveHookState(dedupKey, state, stateOpts);
    }
    recordMcpCall({
      source: "hook",
      client,
      tool: "hook_prompt_recall",
      mode: "recall",
      scope: "all",
      project: scopeInfo.projectName,
      taskId: scopeInfo.taskId,
      query: cleanPrompt,
      zeroHit: !memoryIds.length && !terms2,
      resultCount: memoryIds.length,
      hitIds: memoryIds,
      outputChars: text.length,
      latencyMs: Date.now() - t0
    }, { traceDir, nowMs });
    if (memoryIds.length) {
      recordExternalHits(vault, memoryIds, { indexDir, source: "hook", tool: "hook_prompt_recall", nowMs });
    }
    return { injected: Boolean(text), text, memoryIds, mode: "recall", projectName: scopeInfo.projectName };
  }
  if (dedupKey && !state.discoverySent && !state.profileSent) {
    state.discoverySent = true;
    saveHookState(dedupKey, state, stateOpts);
    const tip = cx(
      lang,
      "\u63D0\u793A\uFF1A\u5F53\u524D\u5DE5\u4F5C\u533A\u5DF2\u8FDE\u63A5 agent-deck-memory\uFF0C\u5F00\u5DE5\u53EF\u8C03\u7528 context_brief \u62C9\u9F50\u4EA4\u63A5\u6001\u4E0E\u957F\u671F\u8BB0\u5FC6\uFF0C\u6216\u6309\u9700\u67E5\u7B14\u8BB0\u539F\u6587\u3002",
      "Tip: agent-deck-memory is connected for this workspace. Call context_brief to load handoff state and relevant memories, or inspect notes on demand."
    );
    recordMcpCall({
      source: "hook",
      client,
      tool: "hook_prompt_recall",
      mode: "discovery",
      scope: "all",
      project: scopeInfo.projectName,
      taskId: scopeInfo.taskId,
      query: cleanPrompt,
      zeroHit: true,
      resultCount: 0,
      outputChars: tip.length,
      latencyMs: Date.now() - t0
    }, { traceDir, nowMs });
    return { injected: true, text: tip, memoryIds: [], mode: "discovery", projectName: scopeInfo.projectName };
  }
  return { injected: false, text: "", memoryIds: [], mode: "skip", projectName: scopeInfo.projectName };
}
function deepFreeze(obj) {
  if (!obj || typeof obj !== "object" || Object.isFrozen(obj)) return obj;
  Object.freeze(obj);
  for (const val of Object.values(obj)) deepFreeze(val);
  return obj;
}
function createDshRecallMessage(text) {
  return deepFreeze({
    id: randomUUID2(),
    role: "user",
    content: [{ type: "text", text }],
    source: {
      kind: DSH_HOOK_SOURCE_KIND,
      form: "snapshot",
      sections: [{ name: DSH_HOOK_SOURCE_KIND, text }]
    }
  });
}
function latestHumanPrompt(messages = []) {
  for (let i = messages.length - 1; i >= 0; i--) {
    const msg = messages[i];
    if (!msg || msg.role !== "user") continue;
    const kind = msg?.source?.kind;
    if (kind && kind !== "user") continue;
    const content = msg.content;
    const text = Array.isArray(content) ? content.filter((b) => b && b.type === "text").map((b) => b.text || "").join("") : String(content || "");
    if (text.trim()) return { index: i, text: text.trim() };
  }
  return { index: -1, text: "" };
}
function alreadyInjectedAfterLatestHuman(messages = [], lastHumanIdx = -1) {
  const start = lastHumanIdx >= 0 ? lastHumanIdx + 1 : 0;
  for (let i = start; i < messages.length; i++) {
    if (messages[i]?.source?.kind === DSH_HOOK_SOURCE_KIND) return true;
  }
  return false;
}
function applyDshRecallHook(ctx, config = {}) {
  if (!ctx || typeof ctx.on !== "function") return;
  ctx.on("agent/pre-step", async (event, next) => {
    const decision = await next();
    try {
      if (!decision || decision.kind === "reject" || event?.signal?.aborted) return decision;
      if (event?.step !== 1 || !Array.isArray(decision.messages) || !decision.messages.length) return decision;
      const hdr = event?.agent?.session?.header;
      if (hdr?.parentSession || Number(hdr?.delegationDepth) > 0) return decision;
      const latestHuman = latestHumanPrompt(decision.messages);
      if (alreadyInjectedAfterLatestHuman(decision.messages, latestHuman.index)) return decision;
      const vault = config.vaultPath ? path15.resolve(config.vaultPath) : resolveVault();
      if (!vault || !fs14.existsSync(vault)) return decision;
      const configDir = normalizeRelPath(config.configDir || "");
      const stateDir = config.stateDir ? path15.resolve(config.stateDir) : "";
      let cwd = "";
      try {
        cwd = await ctx.workingDirectory?.ensure?.(event.agent, event.signal);
      } catch {
        cwd = "";
      }
      if (!cwd) cwd = String(hdr?.cwd || "");
      const sessionId = String(event?.agent?.session?.id || hdr?.id || `dsh-${Date.now()}`);
      const taskId = String(hdr?.taskId || "");
      const prompt = latestHuman.text || latestHumanPrompt(event?.messages || []).text;
      const { projectName } = inferProjectFromCwd2(vault, cwd, { configDir });
      const state = loadHookState(taskId || sessionId, { stateDir, scope: recallScope(vault, configDir, projectName, taskId) });
      const blocks = [];
      if (!state.profileSent) {
        const prof = runSessionStartRecall({ vault, cwd, sessionId, taskId, configDir, stateDir, client: "dsh" });
        if (prof.injected && prof.text) blocks.push(prof.text);
      }
      if (prompt) {
        const rec = runPromptRecall({ vault, cwd, sessionId, taskId, prompt, configDir, stateDir, client: "dsh" });
        if (rec.injected && rec.text) blocks.push(rec.text);
      }
      const combined = blocks.join("\n\n").trim();
      if (!combined) return decision;
      return {
        ...decision,
        messages: [...decision.messages, createDshRecallMessage(combined)]
      };
    } catch {
      return decision;
    }
  }, { prepend: true });
}

// src/context-core/cli.js
var name = DSH_RECALL_HOOK_ID;
var inject = DSH_HOOK_INJECT;
var apply = applyDshRecallHook;
var usage = () => [
  "\u7528\u6CD5\uFF1A",
  "  node memory-query.mjs index [--kind K] [--project P] [--scope all|shared] [--k 30] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs glossary [\u5173\u952E\u8BCD] --project P [--history] [--scope all|shared] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs profile [--project P] [--code] [--scope all|shared] [--vault /\u5E93\u6839]",
  '  node memory-query.mjs search "\u5173\u952E\u8BCD" [--k 5] [--kind K] [--project P] [--domain D] [--scope all|shared] [--verified] [--trust human|machine|user|ai] [--with-source] [--include-stale] [--all] [--vault /\u5E93\u6839]',
  "  node memory-query.mjs graph <\u8BB0\u5FC6\u6587\u4EF6\u540D/ID/\u6982\u5FF5\u540D> [--depth 2] [--scope all|shared] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs read <\u8BB0\u5FC6\u6587\u4EF6\u540D\u6216ID> [--scope all|shared] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs recent [n] [--kind K] [--project P] [--scope all|shared] [--verified] [--trust human|machine|user|ai] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs stats [--scope all|shared] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs share-preview [--audience A] [--out /\u5BFC\u51FA\u76EE\u5F55] [--note \u76F8\u5BF9\u8DEF\u5F84.md] [--no-portable] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs share-publish [--audience A] [--out /\u5BFC\u51FA\u76EE\u5F55] [--note \u76F8\u5BF9\u8DEF\u5F84.md] [--no-portable] [--vault /\u5E93\u6839]",
  '  node memory-query.mjs vault-find "\u5173\u952E\u8BCD" [--k 8] [--domain D] [--type T] [--tag TG] [--no-fulltext] [--vault /\u5E93\u6839]',
  "  node memory-query.mjs vault-outline <\u7B14\u8BB0\u540D/\u8DEF\u5F84> [--vault /\u5E93\u6839]",
  "  node memory-query.mjs vault-read <\u7B14\u8BB0\u540D/\u8DEF\u5F84/#\u7AE0\u8282/#^\u5757\u53F7> [--start N] [--lines 120] [--hash H] [--include-ai-logs] [--include-handoff] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs vault-related <\u7B14\u8BB0\u540D/\u8DEF\u5F84> [--k 8] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs context-brief [--cwd DIR] [--project P] [--task <ref>] [--query Q] [--mode bootstrap|index|recent|glossary] [--budget N] [--scope all|shared] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs memory-inspect <\u8BB0\u5FC6ID/\u6587\u4EF6\u540D/\u6982\u5FF5\u540D> [--depth 2] [--scope all|shared] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs task-checkpoint --task <[[\u7B14\u8BB0#^\u5757\u53F7]]> [--expected-revision N] [--idempotency-key K] [--constraint S] [--rejected S] [--agent A] [--cwd DIR] [--version V] [--deliverable P] [--done S] [--check S] [--next S] [--summary S] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs mcp-stats [--days 7] [--trace-dir DIR]",
  "  node memory-query.mjs handoff-propose --task <[[\u7B14\u8BB0#^\u5757\u53F7]]> [--agent A] [--cwd DIR] [--version V] [--deliverable P] [--done S] [--check S] [--next S] [--summary S] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs handoff-list [--task <ref>] [--all] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs mcp-clients [--allow-write] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs mcp-install <\u5BA2\u6237\u7AEFID|all> [--allow-write] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs mcp-uninstall <\u5BA2\u6237\u7AEFID>",
  "  node memory-query.mjs hook <session-start|prompt-recall> [--cwd DIR] [--session SID] [--task-id ID] [--client ID] [--prompt TEXT] [--json] [--state-dir DIR] [--vault /\u5E93\u6839]",
  "  node memory-query.mjs hook-status [--vault /\u5E93\u6839]",
  "  node memory-query.mjs hook-install <dsh-desktop|dsh-acp|claude-code|all> [--vault /\u5E93\u6839]",
  "  node memory-query.mjs hook-uninstall <dsh-desktop|dsh-acp|claude-code>"
].join("\n");
function run(argv, { start } = {}) {
  const [verb, ...rest] = argv;
  const flags = {
    k: 5,
    kExplicit: false,
    depth: 2,
    vault: "",
    dir: "",
    since: "",
    until: "",
    kind: "",
    project: "",
    verified: false,
    includeStale: false,
    trust: "",
    all: false,
    includeProposed: false,
    domain: "",
    type: "",
    tag: "",
    start: 0,
    startChar: 0,
    lines: 120,
    hash: "",
    indexDir: "",
    configDir: "",
    lang: "",
    fulltext: true,
    allowWrite: false,
    includeAiLogs: false,
    includeHandoff: false,
    task: "",
    taskId: "",
    expectedRevision: void 0,
    idempotencyKey: "",
    constraints: [],
    rejectedApproaches: [],
    query: "",
    mode: "bootstrap",
    budgetChars: 0,
    days: 7,
    traceDir: "",
    agent: "",
    version: "",
    deliverables: [],
    done: [],
    checks: [],
    next: [],
    summary: "",
    withSource: false,
    history: false,
    scope: "all",
    audience: "",
    out: "",
    notes: [],
    portable: true,
    isCodeProject: null,
    cwd: "",
    session: "",
    client: "",
    prompt: "",
    stateDir: "",
    json: false
  };
  const args = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--k") {
      flags.k = Number(rest[++i]) || 5;
      flags.kExplicit = true;
    } else if (a === "--depth") flags.depth = Number(rest[++i]) || 2;
    else if (a === "--vault") flags.vault = rest[++i] || "";
    else if (a === "--since") flags.since = rest[++i] || "";
    else if (a === "--until") flags.until = rest[++i] || "";
    else if (a === "--kind") flags.kind = rest[++i] || "";
    else if (a === "--project") flags.project = rest[++i] || "";
    else if (a === "--lang") flags.lang = rest[++i] || "";
    else if (a === "--verified") flags.verified = true;
    else if (a === "--include-stale") flags.includeStale = true;
    else if (a === "--trust") flags.trust = rest[++i] || "";
    else if (a === "--all") flags.all = true;
    else if (a === "--include-proposed") flags.includeProposed = true;
    else if (a === "--no-fulltext") flags.fulltext = false;
    else if (a === "--allow-write") flags.allowWrite = true;
    else if (a === "--include-ai-logs") flags.includeAiLogs = true;
    else if (a === "--include-handoff") flags.includeHandoff = true;
    else if (a === "--task") flags.task = rest[++i] || "";
    else if (a === "--task-id") flags.taskId = rest[++i] || "";
    else if (a.startsWith("--task-id=")) flags.taskId = a.slice(10);
    else if (a === "--expected-revision") {
      const n = Number(rest[++i]);
      if (Number.isFinite(n)) flags.expectedRevision = n;
    } else if (a === "--idempotency-key") flags.idempotencyKey = rest[++i] || "";
    else if (a === "--constraint") flags.constraints.push(rest[++i] || "");
    else if (a === "--rejected") flags.rejectedApproaches.push(rest[++i] || "");
    else if (a === "--query") flags.query = rest[++i] || "";
    else if (a === "--mode") flags.mode = rest[++i] || "bootstrap";
    else if (a === "--budget") flags.budgetChars = Number(rest[++i]) || 0;
    else if (a === "--days") flags.days = Number(rest[++i]) || 7;
    else if (a === "--trace-dir") flags.traceDir = rest[++i] || "";
    else if (a === "--agent") flags.agent = rest[++i] || "";
    else if (a === "--version") flags.version = rest[++i] || "";
    else if (a === "--deliverable") flags.deliverables.push(rest[++i] || "");
    else if (a === "--done") flags.done.push(rest[++i] || "");
    else if (a === "--check") flags.checks.push(rest[++i] || "");
    else if (a === "--next") flags.next.push(rest[++i] || "");
    else if (a === "--summary") flags.summary = rest[++i] || "";
    else if (a === "--with-source") flags.withSource = true;
    else if (a === "--history") flags.history = true;
    else if (a === "--scope") flags.scope = rest[++i] || "";
    else if (a.startsWith("--scope=")) flags.scope = a.slice(8);
    else if (a === "--audience") flags.audience = rest[++i] || "";
    else if (a.startsWith("--audience=")) flags.audience = a.slice(11);
    else if (a === "--out") flags.out = rest[++i] || "";
    else if (a.startsWith("--out=")) flags.out = a.slice(6);
    else if (a === "--note") flags.notes.push(rest[++i] || "");
    else if (a.startsWith("--note=")) flags.notes.push(a.slice(7));
    else if (a === "--no-portable") flags.portable = false;
    else if (a === "--code") flags.isCodeProject = true;
    else if (a === "--cwd") flags.cwd = rest[++i] || "";
    else if (a === "--session") flags.session = rest[++i] || "";
    else if (a === "--client") flags.client = rest[++i] || "";
    else if (a.startsWith("--client=")) flags.client = a.slice(9);
    else if (a === "--prompt") flags.prompt = rest[++i] || "";
    else if (a === "--state-dir") flags.stateDir = rest[++i] || "";
    else if (a === "--json") flags.json = true;
    else if (a === "--domain") flags.domain = rest[++i] || "";
    else if (a === "--type") flags.type = rest[++i] || "";
    else if (a === "--tag") flags.tag = rest[++i] || "";
    else if (a === "--start") flags.start = Number(rest[++i]) || 0;
    else if (a === "--start-char") flags.startChar = Number(rest[++i]) || 0;
    else if (a === "--lines") flags.lines = Number(rest[++i]) || 120;
    else if (a === "--hash") flags.hash = rest[++i] || "";
    else if (a === "--index-dir") flags.indexDir = rest[++i] || "";
    else if (a === "--config-dir") flags.configDir = rest[++i] || "";
    else if (a.startsWith("--k=")) {
      flags.k = Number(a.slice(4)) || 5;
      flags.kExplicit = true;
    } else if (a.startsWith("--depth=")) flags.depth = Number(a.slice(8)) || 2;
    else if (a.startsWith("--vault=")) flags.vault = a.slice(8);
    else if (a.startsWith("--since=")) flags.since = a.slice(8);
    else if (a.startsWith("--until=")) flags.until = a.slice(8);
    else if (a.startsWith("--kind=")) flags.kind = a.slice(7);
    else if (a.startsWith("--project=")) flags.project = a.slice(10);
    else if (a.startsWith("--trust=")) flags.trust = a.slice(8);
    else if (a.startsWith("--domain=")) flags.domain = a.slice(9);
    else if (a.startsWith("--type=")) flags.type = a.slice(7);
    else if (a.startsWith("--tag=")) flags.tag = a.slice(6);
    else if (a.startsWith("--start=")) flags.start = Number(a.slice(8)) || 0;
    else if (a.startsWith("--start-char=")) flags.startChar = Number(a.slice(13)) || 0;
    else if (a.startsWith("--lines=")) flags.lines = Number(a.slice(8)) || 120;
    else if (a.startsWith("--hash=")) flags.hash = a.slice(7);
    else if (a.startsWith("--index-dir=")) flags.indexDir = a.slice(12);
    else if (a.startsWith("--config-dir=")) flags.configDir = a.slice(13);
    else args.push(a);
  }
  if (!verb || verb === "-h" || verb === "--help") return { code: verb ? 0 : 2, out: usage() };
  const resolveScriptSibling = (vaultRoot = "", filename = "memory-mcp.mjs") => {
    const sibling = path16.join(path16.dirname(fileURLToPath3(import.meta.url)), filename);
    if (fs15.existsSync(sibling)) return sibling;
    return vaultRoot ? path16.join(resolvePluginScriptsDir(vaultRoot), filename) : "";
  };
  if (verb === "hook-uninstall") {
    const id = args[0] || "";
    if (!id) return { code: 2, out: usage() };
    try {
      const res = uninstallRecallHook(id);
      return { code: 0, out: res.removed ? `\u5DF2\u5173\u95ED Direct Recall Hook\uFF1A${id}\uFF08${res.configPath}\uFF09` : `${id} \u672A\u5F00\u542F Hook\uFF0C\u65E0\u9700\u79FB\u9664` };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }
  if (verb === "mcp-uninstall") {
    const id = args[0] || "";
    if (!id) return { code: 2, out: usage() };
    try {
      const res = uninstallMcpClient(id);
      return { code: 0, out: res.removed ? `\u5DF2\u79FB\u9664 ${id}\uFF08${res.configPath}\uFF09` : `${id} \u672A\u5199\u5165\uFF0C\u65E0\u9700\u79FB\u9664` };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }
  if (verb === "mcp-stats") {
    const stats = summarizeMcpTelemetry({ traceDir: flags.traceDir, days: flags.days });
    if (flags.json) return { code: 0, out: JSON.stringify(stats, null, 2) };
    const pct = `${(stats.zeroHitRate * 100).toFixed(1)}%`;
    const lines = [
      `\u8FD1 ${stats.days} \u5929 MCP / Hook \u9065\u6D4B\uFF1A\u5171 ${stats.totalCalls} \u6B21\u8C03\u7528 \xB7 \u96F6\u53EC\u56DE ${stats.zeroHitCount}\uFF08${pct}\uFF09\xB7 \u5E73\u5747\u8F93\u51FA ${stats.avgOutputChars} \u5B57`
    ];
    const toolPairs = Object.entries(stats.byTool).sort((a, b) => b[1] - a[1]);
    if (toolPairs.length) lines.push(`\u6309\u5DE5\u5177\uFF1A${toolPairs.map(([k, v]) => `${k}(${v})`).join("\u3001")}`);
    if (stats.topHitIds.length) lines.push(`Top \u547D\u4E2D\u8BB0\u5FC6\uFF1A${stats.topHitIds.map((x) => `${x.id}(${x.count})`).join("\u3001")}`);
    return { code: 0, out: lines.join("\n") };
  }
  const vault = flags.vault ? resolveVaultRoot(flags.vault) : resolveVault(start);
  if (!vault || !fs15.existsSync(vault)) return { code: verb === "hook" ? 0 : 2, out: verb === "hook" ? "" : `\u627E\u4E0D\u5230\u5E93\u6839\uFF1B\u7528 --vault \u6307\u8FC7\u6765\uFF1A${flags.vault || "(\u672A\u7ED9)"}` };
  const indexOpts = {
    ...flags.indexDir ? { indexDir: flags.indexDir, persist: true } : {},
    ...flags.configDir ? { configDir: flags.configDir } : {}
  };
  if (verb === "hook-status") {
    const queryScript = resolveScriptSibling(vault, "memory-query.mjs");
    const list = listRecallHookClients({ vaultPath: vault, queryScript, configDir: flags.configDir });
    const lines = list.map((c) => `- ${c.id} (${c.label}) [\u5B9E\u9A8C\u6027]\uFF1A${c.status}${c.detected ? "" : " [\u672A\u68C0\u6D4B\u5230]"} \u2014 ${c.configPath}`);
    lines.push("\u8BF4\u660E\uFF1ADirect Recall Hook \u5F53\u524D\u652F\u6301 DeepSeek Harness\uFF08Desktop / ACP\uFF09\u4E0E Claude Code\u3002");
    return { code: 0, out: lines.join("\n") };
  }
  if (verb === "hook-install") {
    const target = args[0] || "";
    if (!target) return { code: 2, out: usage() };
    const queryScript = resolveScriptSibling(vault, "memory-query.mjs");
    const ids = target === "all" ? listRecallHookClients({ vaultPath: vault, queryScript, configDir: flags.configDir }).filter((c) => c.detected).map((c) => c.id) : [target];
    if (!ids.length) return { code: 1, out: "\u672A\u68C0\u6D4B\u5230\u652F\u6301\u81EA\u52A8\u53EC\u56DE Hook \u7684\u5BA2\u6237\u7AEF\u914D\u7F6E\u76EE\u5F55" };
    try {
      const results = [];
      for (const id of ids) {
        const r = installRecallHook(id, { vaultPath: vault, queryScript, configDir: flags.configDir });
        results.push(`\u5DF2\u4E3A ${r.label} \u5F00\u542F Direct Recall Hook \u2192 ${r.configPath}\uFF08${r.restartHint}\uFF09`);
      }
      return { code: 0, out: results.join("\n") };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }
  if (verb === "hook") {
    const sub = args[0] || "";
    try {
      let stdinPayload = {};
      const hasCliInput = Boolean(flags.cwd || flags.session || flags.prompt);
      if (!hasCliInput && !process.stdin.isTTY) {
        try {
          const rawIn = fs15.readFileSync(0, "utf8").trim();
          if (rawIn.startsWith("{")) stdinPayload = JSON.parse(rawIn);
        } catch {
        }
      }
      const cwd = flags.cwd || String(stdinPayload.cwd || "");
      const sessionId = flags.session || String(stdinPayload.session_id || stdinPayload.sessionId || "");
      const taskId = flags.taskId || flags.task || String(stdinPayload.task_id || stdinPayload.taskId || "");
      const prompt = flags.prompt || String(stdinPayload.prompt || stdinPayload.message || "");
      const res = sub === "session-start" ? runSessionStartRecall({ vault, cwd, sessionId, taskId, configDir: flags.configDir, stateDir: flags.stateDir, traceDir: flags.traceDir, indexDir: flags.indexDir, client: flags.client || "" }) : sub === "prompt-recall" ? runPromptRecall({ vault, cwd, sessionId, taskId, prompt, configDir: flags.configDir, stateDir: flags.stateDir, traceDir: flags.traceDir, indexDir: flags.indexDir, client: flags.client || "" }) : { injected: false, text: "", memoryIds: [], mode: "unknown" };
      if (flags.json) return { code: 0, out: JSON.stringify(res) };
      return { code: 0, out: res.injected ? res.text : "" };
    } catch {
      return { code: 0, out: flags.json ? JSON.stringify({ injected: false, text: "" }) : "" };
    }
  }
  if (verb === "mcp-clients") {
    const mcpScript = resolveScriptSibling(vault);
    const list = listMcpClients({ vaultPath: vault, mcpScript, allowWrite: flags.allowWrite, configDir: flags.configDir });
    const lines = list.map((c) => `- ${c.id} (${c.label})\uFF1A${c.status}${c.detected ? "" : " [\u672A\u68C0\u6D4B\u5230]"} \u2014 ${c.configPath}`);
    return { code: 0, out: lines.join("\n") };
  }
  if (verb === "mcp-install") {
    const target = args[0] || "";
    if (!target) return { code: 2, out: usage() };
    const mcpScript = resolveScriptSibling(vault);
    const list = target === "all" ? listMcpClients({ vaultPath: vault, mcpScript, allowWrite: flags.allowWrite, configDir: flags.configDir }).filter((c) => c.detected).map((c) => c.id) : [target];
    if (!list.length) return { code: 1, out: "\u672A\u68C0\u6D4B\u5230\u5DF2\u5B89\u88C5\u7684\u5916\u90E8 MCP \u5BA2\u6237\u7AEF\u76EE\u5F55" };
    const results = [];
    for (const id of list) {
      const r = installMcpClient(id, { vaultPath: vault, mcpScript, allowWrite: flags.allowWrite, configDir: flags.configDir });
      results.push(`\u5DF2\u5199\u5165 ${r.label} \u2192 ${r.configPath}\uFF08${r.restartHint}\uFF09`);
    }
    const hs = verifyMcpHandshake({ mcpScript, vaultPath: vault, allowWrite: flags.allowWrite, indexDir: flags.indexDir, configDir: flags.configDir });
    if (hs.ok) results.push(`\u63E1\u624B\u6821\u9A8C\u901A\u8FC7\uFF1A${hs.toolsCount} \u4E2A\u5DE5\u5177\uFF08${hs.latencyMs}ms\uFF09`);
    return { code: hs.ok ? 0 : 1, out: results.join("\n") };
  }
  if (verb === "vault-find") {
    const query = args.join(" ").trim();
    if (!query && !flags.domain && !flags.type && !flags.tag) return { code: 2, out: usage() };
    const k = flags.kExplicit ? flags.k : 8;
    const res = vaultFind(vault, query, { k, domain: flags.domain, type: flags.type, tag: flags.tag, fulltext: flags.fulltext, indexOpts });
    return { code: 0, out: formatVaultFind(res) };
  }
  if (verb === "vault-outline") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    const res = vaultOutline(vault, target, { indexOpts });
    return { code: res.ok ? 0 : 1, out: formatVaultOutline(res) };
  }
  if (verb === "vault-read") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    const res = vaultRead(vault, target, {
      startLine: flags.start,
      startChar: flags.startChar,
      maxLines: flags.lines,
      expectedHash: flags.hash,
      includeAiLogs: flags.includeAiLogs,
      includeHandoff: flags.includeHandoff,
      indexOpts
    });
    return { code: res.ok ? 0 : 1, out: formatVaultRead(res) };
  }
  if (verb === "vault-related") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    const k = flags.kExplicit ? flags.k : 8;
    const res = vaultRelated(vault, target, { k, indexOpts });
    return { code: res.ok ? 0 : 1, out: formatVaultRelated(res) };
  }
  if (verb === "context-brief") {
    const brief = assembleContextBrief(vault, {
      cwd: flags.cwd,
      project: flags.project,
      taskRef: flags.task || flags.taskId,
      query: flags.query || args.join(" ").trim(),
      mode: flags.mode,
      scope: flags.scope,
      kind: flags.kind,
      trust: flags.trust,
      verifiedOnly: flags.verified,
      since: flags.since,
      until: flags.until,
      limit: flags.kExplicit ? flags.k : void 0,
      includeStale: flags.includeStale || flags.all,
      includeProposed: flags.includeProposed,
      includeInactive: flags.all,
      history: flags.history,
      budgetChars: flags.budgetChars || void 0,
      configDir: flags.configDir,
      indexDir: flags.indexDir,
      lang: flags.lang,
      indexOpts,
      aliasMapLoader: () => loadVaultAliasMap(vault, indexOpts),
      findVaultNotes: (q, k) => vaultFind(vault, q, { k, indexOpts })
    });
    if (!brief.ok) return { code: 1, out: brief.error || cx(resolveContextLang({ lang: flags.lang, env: process.env }), "\u4E0A\u4E0B\u6587\u88C5\u914D\u5931\u8D25", "Context assembly failed") };
    return { code: 0, out: flags.json ? JSON.stringify(brief, null, 2) : brief.text };
  }
  if (verb === "task-checkpoint") {
    try {
      const res = writeTaskCheckpoint(vault, {
        configDir: flags.configDir,
        taskRef: flags.task || args.join(" ").trim(),
        expectedRevision: flags.expectedRevision,
        idempotencyKey: flags.idempotencyKey,
        agent: flags.agent,
        cwd: flags.cwd,
        version: flags.version,
        constraints: flags.constraints,
        rejectedApproaches: flags.rejectedApproaches,
        deliverables: flags.deliverables,
        done: flags.done,
        checks: flags.checks,
        next: flags.next,
        summary: flags.summary
      });
      if (!res.ok) {
        return { code: 1, out: `[${res.code}] \u68C0\u67E5\u70B9\u7248\u672C\u51B2\u7A81\uFF08\u671F\u671B=${res.expectedRevision}\uFF0C\u5F53\u524D=${res.currentRevision}\uFF09\uFF1A${res.latestSummary || res.latestRelPath}` };
      }
      const tag = res.idempotent ? "\u547D\u4E2D\u5E42\u7B49\u91CD\u653E" : "\u5DF2\u5199\u5165\u68C0\u67E5\u70B9";
      return { code: 0, out: `${tag}\uFF08status: proposed\uFF09\uFF1A${res.relPath}\uFF08task_id=${res.taskId}, revision=${res.revision}, \u4EA4\u4ED8\u72B6\u6001\uFF1A${res.deliveryStatus}\uFF09` };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }
  if (verb === "handoff-propose") {
    try {
      const res = proposeHandoff(vault, {
        configDir: flags.configDir,
        taskRef: flags.task || args.join(" ").trim(),
        expectedRevision: flags.expectedRevision,
        idempotencyKey: flags.idempotencyKey,
        agent: flags.agent,
        cwd: flags.cwd,
        version: flags.version,
        constraints: flags.constraints,
        rejectedApproaches: flags.rejectedApproaches,
        deliverables: flags.deliverables,
        done: flags.done,
        checks: flags.checks,
        next: flags.next,
        summary: flags.summary
      });
      return {
        code: 0,
        out: `\u5DF2\u5199\u5165\u4EA4\u63A5\u63D0\u6848\uFF08status: proposed\uFF09\uFF1A${res.relPath}\uFF08task_id=${res.taskId}, revision=${res.revision}, \u4EA4\u4ED8\u72B6\u6001\uFF1A${res.deliveryStatus}\uFF09`
      };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }
  if (verb === "handoff-list") {
    const list = listHandoffProposals(vault, {
      configDir: flags.configDir,
      taskRef: flags.task || args.join(" ").trim(),
      includeApplied: Boolean(flags.all)
    });
    if (!list.length) return { code: 0, out: "\u5F53\u524D\u6CA1\u6709\u5339\u914D\u7684\u4EA4\u63A5\u63D0\u6848\u3002" };
    const lines = list.map((p, i) => `${i + 1}. [${p.status}] ${p.relPath} \xB7 \u4EFB\u52A1\uFF1A${p.taskRef || "(\u672A\u586B)"}${p.agent ? ` \xB7 ${p.agent}` : ""}${p.deliveryStatus ? ` \xB7 \u4EA4\u4ED8\uFF1A${p.deliveryStatus}` : ""}`);
    return { code: 0, out: lines.join("\n") };
  }
  const normScope = String(flags.scope || "all").trim().toLowerCase();
  if (normScope !== "all" && normScope !== "shared") {
    return { code: 2, out: `--scope \u53EA\u652F\u6301 all \u6216 shared\uFF0C\u6536\u5230\u7684\u662F\uFF1A${flags.scope}` };
  }
  flags.scope = normScope;
  if (verb === "share-preview") {
    try {
      const plan = planSharedMemoryPublish(vault, {
        audience: flags.audience,
        externalDir: flags.out,
        extraNotePaths: flags.notes,
        portable: flags.portable,
        configDir: flags.configDir
      });
      return { code: 0, out: formatPublishPreview(plan) };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }
  if (verb === "share-publish") {
    try {
      const res = publishSharedMemory(vault, {
        audience: flags.audience,
        externalDir: flags.out,
        extraNotePaths: flags.notes,
        portable: flags.portable,
        configDir: flags.configDir
      });
      const tail = res.changed ? `
\u5DF2\u540C\u6B65\u5199\u5165 ${res.written} \u4E2A\u6587\u4EF6\uFF0C\u6E05\u7406\u64A4\u9500 ${res.deleted} \u4E2A\u6587\u4EF6\u3002` : "\n\u5185\u5BB9\u672A\u53D8\u5316\uFF0C\u65E0\u9700\u66F4\u65B0\uFF08\u5E42\u7B49\uFF09\u3002";
      return { code: 0, out: `${formatPublishPreview(res)}${tail}` };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }
  if (verb === "glossary") {
    if (!flags.project) return { code: 2, out: "\u8BF7\u7528 --project \u6307\u5B9A\u9879\u76EE" };
    const glossary = loadProjectGlossary(vault, flags.project, { configDir: flags.configDir });
    const query = args.join(" ");
    const out = flags.history ? formatGlossaryHistory(glossary, loadMemories(vault, { scope: flags.scope, configDir: flags.configDir }).entries, query) : formatProjectGlossary(glossary, matchGlossary(glossary, query), { maxChars: 6e3, limit: 30 });
    return { code: 0, out: out || "\u8FD9\u4E2A\u9879\u76EE\u6CA1\u6709\u5339\u914D\u7684\u53EF\u8BFB\u672F\u8BED\u3002" };
  }
  for (const [flag, value] of [["--since", flags.since], ["--until", flags.until]]) {
    if (value && !DATE_RE.test(value)) return { code: 2, out: `${flag} \u8981\u5199 YYYY-MM-DD\uFF0C\u6536\u5230\u7684\u662F\uFF1A${value}` };
  }
  if (flags.since && flags.until && flags.since > flags.until) return { code: 2, out: `--since \u6BD4 --until \u665A\uFF1A${flags.since} > ${flags.until}` };
  const includeArchived = flags.scope !== "shared" && Boolean(flags.all) && (verb === "search" || verb === "recent");
  const { dir, entries } = loadMemories(vault, { includeArchived, scope: flags.scope, configDir: flags.configDir });
  const all = flags.all ? entries.filter((e) => !e.private && (flags.includeProposed || String(e.status || "").trim().toLowerCase() !== "proposed")) : activeMemories(entries, { includeProposed: flags.includeProposed });
  const pool = all.filter((e) => inDateRange(e, flags));
  const dated = all.length - pool.length;
  const rangeNote = flags.since || flags.until ? `\uFF08\u65F6\u95F4\u8FC7\u6EE4 ${flags.since || "\u2026"} \u2192 ${flags.until || "\u2026"}\uFF1A${dated} \u6761\u4E0D\u5728\u533A\u95F4\u6216\u65E0\u65E5\u671F\uFF0C\u5DF2\u6392\u9664\uFF09` : "";
  const indexes = buildIndexes(visibleMemories(entries, flags));
  const activeIndexes = buildIndexes(all);
  const extrasFor = (entry, { withSource = false } = {}) => ({
    supersedes: (entry.supersedes || []).map((id) => indexes.resolveRef(id) || id),
    supersededBy: indexes.supersededBy.get(entry.id) || indexes.supersededBy.get(entry.name) || [],
    extendsList: (entry.extends || []).map((id) => indexes.resolveRef(id) || id),
    extendedBy: activeIndexes.extendedBy?.get(entry.id) || activeIndexes.extendedBy?.get(entry.name) || [],
    neighbors: neighborsOf(pool, entry, { vault, limit: 2, indexes: activeIndexes, includeProposed: flags.includeProposed }),
    ...withSource ? { sourceExcerpt: resolveMemorySourceExcerpt(vault, entry, { indexOpts }) } : {}
  });
  if (verb === "index") {
    const cliLang = resolveContextLang({ lang: flags.lang, config: readPluginConfig(vault, { configDir: flags.configDir }), env: process.env });
    return { code: 0, out: formatIndex(pool, { kind: flags.kind, project: flags.project, limit: flags.k === 5 ? 30 : flags.k, lang: cliLang }) };
  }
  const hitStats = readPluginConfig(vault, { configDir: flags.configDir })?.dream?.hitStats || null;
  if (verb === "profile") {
    const profile = buildMemoryProfile(pool, { projectName: flags.project, isCodeProject: flags.isCodeProject, hitStats });
    const cliLang = resolveContextLang({ lang: flags.lang, config: readPluginConfig(vault, { configDir: flags.configDir }), env: process.env });
    return { code: 0, out: formatProfile(profile, { projectName: flags.project, lang: cliLang }) };
  }
  if (verb === "stats") {
    const archivedCount = flags.scope === "shared" ? 0 : countArchivedMemories(vault, { configDir: flags.configDir });
    const cliLang = resolveContextLang({ lang: flags.lang, config: readPluginConfig(vault, { configDir: flags.configDir }), env: process.env });
    return { code: 0, out: formatStats(entries, { vault, archivedCount, lang: cliLang }) };
  }
  if (verb === "memory-inspect") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    let allEntries = entries;
    let hit = findMemory(allEntries, dir, target, flags);
    if (!hit && flags.scope !== "shared") {
      allEntries = loadMemories(vault, { includeArchived: true, scope: flags.scope, configDir: flags.configDir }).entries;
      hit = findMemory(allEntries, dir, target, flags);
    }
    if (hit) {
      const readIndexes = buildIndexes(visibleMemories(allEntries, flags));
      const readExtras = {
        supersedes: (hit.supersedes || []).map((id) => readIndexes.resolveRef(id) || id),
        supersededBy: readIndexes.supersededBy.get(hit.id) || readIndexes.supersededBy.get(hit.name) || [],
        extendsList: (hit.extends || []).map((id) => readIndexes.resolveRef(id) || id),
        extendedBy: readIndexes.extendedBy?.get(hit.id) || readIndexes.extendedBy?.get(hit.name) || [],
        neighbors: neighborsOf(pool, hit, { vault, limit: 2, indexes: readIndexes, includeProposed: flags.includeProposed })
      };
      const verification = formatCitationVerification(verifyMemoryCitations(vault, hit, { indexOpts }));
      return { code: 0, out: [formatRead(hit, { verification }), formatEntry(hit, [], readExtras).split("\n").slice(2).join("\n")].filter(Boolean).join("\n") };
    }
    return { code: 0, out: formatGraph(graphOf(allEntries, target, { vault, depth: flags.depth, includeProposed: flags.includeProposed })) };
  }
  if (verb === "graph") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    return { code: 0, out: formatGraph(graphOf(entries, target, { vault, depth: flags.depth, includeProposed: flags.includeProposed })) };
  }
  if (verb === "search") {
    const query = args.join(" ").trim();
    if (!query) return { code: 2, out: usage() };
    let aliasMap = null;
    try {
      aliasMap = loadVaultAliasMap(vault, indexOpts);
    } catch {
      aliasMap = null;
    }
    aliasMap = withGlossaryAliases(aliasMap, loadProjectGlossary(vault, flags.project, { configDir: flags.configDir }));
    const hits = searchMemories(pool, query, flags.k, {
      kind: flags.kind,
      project: flags.project,
      domain: flags.domain,
      isCodeProject: flags.isCodeProject,
      verifiedOnly: flags.verified,
      includeStale: flags.all || flags.includeStale,
      includeInactive: flags.all,
      includeProposed: flags.includeProposed,
      trust: flags.trust,
      aliasMap,
      hitStats
    });
    if (!hits.length) {
      const scope = pool.length === all.length ? `\u53EF\u67E5 ${pool.length} \u6761\u6709\u6548\u8BB0\u5FC6` : `\u65F6\u95F4\u8FC7\u6EE4\u540E\u8FD8\u6709 ${pool.length} \u6761\uFF08\u539F ${all.length} \u6761\uFF09`;
      return { code: 0, out: `\u6CA1\u6709\u5339\u914D\u300C${query}\u300D\u7684\u8BB0\u5FC6\uFF08${scope}\uFF0C\u76EE\u5F55\uFF1A${dir}\uFF09\u3002${rangeNote}` };
    }
    const blocks = hits.map((h, i) => `${i + 1}. ${formatEntry(h.entry, h.why, extrasFor(h.entry, { withSource: flags.withSource }))}`);
    return { code: 0, out: withBudget(blocks) + (rangeNote ? `
${rangeNote}` : "") };
  }
  if (verb === "recent") {
    const n = Number(args[0]) || 10;
    const list = recentMemories(pool, n, {
      kind: flags.kind,
      project: flags.project,
      verifiedOnly: flags.verified,
      includeStale: flags.all || flags.includeStale,
      includeProposed: flags.includeProposed,
      trust: flags.trust
    });
    if (!list.length) {
      const empty = all.length ? `\u8FD9\u6BB5\u65F6\u95F4\u91CC\u6CA1\u6709\u8BB0\u5FC6\uFF08\u539F ${all.length} \u6761\uFF09` : "\u8BB0\u5FC6\u5E93\u8FD8\u662F\u7A7A\u7684";
      return { code: 0, out: `${empty}\uFF08\u76EE\u5F55\uFF1A${dir}\uFF09\u3002${rangeNote}` };
    }
    return { code: 0, out: withBudget(list.map((e, i) => `${i + 1}. ${formatEntry(e, [], extrasFor(e))}`)) + (rangeNote ? `
${rangeNote}` : "") };
  }
  if (verb === "read") {
    const target = args[0];
    if (!target) return { code: 2, out: usage() };
    let allEntries = entries;
    let hit = findMemory(allEntries, dir, target, flags);
    if (!hit && flags.scope !== "shared") {
      allEntries = loadMemories(vault, { includeArchived: true, scope: flags.scope, configDir: flags.configDir }).entries;
      hit = findMemory(allEntries, dir, target, flags);
    }
    if (!hit) return { code: 1, out: `\u627E\u4E0D\u5230\u8BB0\u5FC6\uFF1A${target}\uFF08\u76EE\u5F55\uFF1A${dir}\uFF09\u3002\u5148\u7528 search \u6216 recent \u53D6\u6587\u4EF6\u540D\u3002` };
    const readIndexes = buildIndexes(visibleMemories(allEntries, flags));
    const readExtras = {
      supersedes: (hit.supersedes || []).map((id) => readIndexes.resolveRef(id) || id),
      supersededBy: readIndexes.supersededBy.get(hit.id) || readIndexes.supersededBy.get(hit.name) || [],
      extendsList: (hit.extends || []).map((id) => readIndexes.resolveRef(id) || id),
      extendedBy: readIndexes.extendedBy?.get(hit.id) || readIndexes.extendedBy?.get(hit.name) || [],
      neighbors: neighborsOf(pool, hit, { vault, limit: 2, indexes: readIndexes, includeProposed: flags.includeProposed })
    };
    const verification = formatCitationVerification(verifyMemoryCitations(vault, hit, { indexOpts }));
    return { code: 0, out: [formatRead(hit, { verification }), formatEntry(hit, [], readExtras).split("\n").slice(2).join("\n")].filter(Boolean).join("\n") };
  }
  return { code: 2, out: `\u4E0D\u8BA4\u8BC6\u7684\u52A8\u8BCD\uFF1A${verb}
${usage()}` };
}
if (isMainModule(import.meta.url)) {
  const { code, out } = run(process.argv.slice(2));
  (code === 0 ? process.stdout : process.stderr).write(out + "\n");
  process.exitCode = code;
}
export {
  DATE_RE,
  MEMORY_ARCHIVE_SUBDIR,
  MEMORY_DIR_DEFAULT,
  MEMORY_LOG_FILE,
  MEMORY_RULES_FILE,
  STOP_CJK,
  STOP_LATIN,
  apply,
  buildIndexes,
  buildMemoryProfile,
  classifyAnchorStatus,
  countArchivedMemories,
  deriveProvenance,
  deriveTrustLevel,
  excludedDirsOf,
  findMemory,
  formatEntry,
  formatGraph,
  formatIndex,
  formatProfile,
  formatRead,
  formatStats,
  formatVaultFind,
  formatVaultOutline,
  formatVaultRead,
  formatVaultRelated,
  graphOf,
  inDateRange,
  inject,
  isMemoryStale,
  linkTarget,
  loadMemories,
  memoryDirOf,
  name,
  neighborsOf,
  notePathOf,
  parseMemory,
  proposeMemory,
  rawTerms,
  readPluginConfig,
  recentMemories,
  resolveVault,
  run,
  searchMemories,
  sourceLink,
  terms,
  vaultFind,
  vaultOutline,
  vaultRead,
  vaultRelated
};

export const ASSET_VERSION = 32;
