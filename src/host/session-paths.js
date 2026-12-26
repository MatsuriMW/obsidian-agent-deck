// Agent Deck — pure path, workspace, and client-title helpers for session logs.

import fs from "fs";
import path from "path";
import os from "os";
import { expandHome, normalizeFsPath, normPath, osUserDataDir, pathBase, pathKey, toEpochMs } from "../infra/platform.js";
import { isPlaceholderClientTitle } from "../core/session-title-core.js";

const home = () => os.homedir();
const norm = (p) => expandHome(p, home());
const CINDY_DIALOGUE_RE = /\/(?:Cindy|CindyGlobal|xdt-maker)\/owners\/[^/]+\/dialogues(?:\/|$)/i;
const URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const GEMINI_INTERNAL_RE = /\/\.gemini\/(?:antigravity(?:-cli)?|config|tmp)(?:\/|$)/i;
const WORKSPACE_MARKERS = [".git", "package.json", "pnpm-workspace.yaml", "pyproject.toml", "Cargo.toml", "go.mod", ".hg", ".obsidian"];
const WORKTREE_CACHE_TTL_MS = 15_000;
const WORKTREE_CACHE_MAX = 512;
const EPHEMERAL_WORKTREE_RE = /\/(?:\.local\/state\/[^/]+|\.agent-deck)\/worktrees(?:\/|$)/i;
const _worktreeRootCache = new Map();
const _bareMirrorHintCache = new Map();

export function clearWorktreeRootCache() {
  _worktreeRootCache.clear();
  _bareMirrorHintCache.clear();
}

function isWinPathTarget(p) {
  return /^[a-z]:[\\/]|^(?:\\\\|\/\/)/i.test(String(p || ""));
}

function isBareRootPath(p) {
  const s = normPath(p);
  if (!s || /^[a-z]:\/*$/i.test(s) || /^\/+$/.test(s)) return true;
  if (s.startsWith("//") && !VALID_UNC_POSIX_RE.test(s)) return true;
  return /^\/\/[^/]+\/[^/]+\/?$/.test(s);
}

function cacheWorktreeRoot(key, value) {
  if (_worktreeRootCache.size >= WORKTREE_CACHE_MAX) {
    const oldest = _worktreeRootCache.keys().next().value;
    if (oldest !== undefined) _worktreeRootCache.delete(oldest);
  }
  _worktreeRootCache.set(key, { value, at: Date.now() });
  return value;
}

function cacheBareMirrorHint(key, value) {
  if (_bareMirrorHintCache.size >= WORKTREE_CACHE_MAX) {
    const oldest = _bareMirrorHintCache.keys().next().value;
    if (oldest !== undefined) _bareMirrorHintCache.delete(oldest);
  }
  _bareMirrorHintCache.set(key, { value, at: Date.now() });
  return value;
}

function parseMirrorRepoSlug(rawSlug) {
  let s = String(rawSlug || "").trim().replace(/[\\/]+$/, "").replace(/\.git$/i, "");
  if (!s) return "";
  const ownerRepo = /^[A-Za-z0-9._-]+__([A-Za-z0-9._-]+)$/.exec(s);
  if (ownerRepo?.[1]) s = ownerRepo[1];
  s = s
    .replace(/-(?:pr|mr|issue)\d+(?:-[0-9a-f]{4,40})*$/i, "")
    .replace(/-(?:[0-9a-f]{7,40})(?:-[0-9a-f]{6,40})?$/i, "")
    .replace(/\.git$/i, "")
    .trim();
  if (!s || /^[0-9]+$/.test(s) || /^[0-9a-f]{8,}$/i.test(s)) return "";
  return s;
}

function parseGitRemoteRepoName(configText) {
  const lines = String(configText || "").split(/\r?\n/);
  let inOrigin = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith(";")) continue;
    if (line.startsWith("[")) {
      inOrigin = /^\[\s*remote\s+"origin"\s*\]$/i.test(line);
      continue;
    }
    if (!inOrigin) continue;
    const m = /^url\s*=\s*(.+)$/i.exec(line);
    if (!m?.[1]) continue;
    const cleaned = m[1].trim().replace(/[?#].*$/, "").replace(/[\\/]+$/, "").replace(/\.git$/i, "");
    const seg = cleaned.split(/[/:]/).pop() || "";
    const repo = seg.trim();
    if (repo && repo !== "." && repo !== "..") return repo;
  }
  return "";
}

function resolveBareMirrorWorktreeHint(cwd, { homeDir = home() } = {}) {
  if (/** @type {string} */ (process.platform) === "mobile" || typeof fs.statSync !== "function" || typeof fs.readFileSync !== "function") return "";
  let raw = cleanCwdPrefix(cwd);
  if (!raw || URI_SCHEME_RE.test(raw) || /^[a-z]:(?![\\/])/i.test(raw)) return "";
  const isWinTarget = isWinPathTarget(raw);
  if ((isWinTarget && process.platform !== "win32") || (!isWinTarget && process.platform === "win32")) return "";
  if (isBareRootPath(raw)) return "";
  if (isWinTarget) {
    raw = (raw.includes("\\") && !raw.startsWith("//"))
      ? path.win32.normalize(raw)
      : normPath(path.win32.normalize(raw));
  } else if (path.isAbsolute(raw)) {
    raw = path.posix.normalize(raw);
  } else {
    return "";
  }
  const clean = raw.replace(/[\\/]+$/, "");
  if (isBareRootPath(clean)) return "";

  const cacheKey = `${pathKey(clean)}|${homeDir ? pathKey(homeDir) : ""}`;
  const cached = _bareMirrorHintCache.get(cacheKey);
  if (cached && (Date.now() - cached.at) < WORKTREE_CACHE_TTL_MS) return cached.value;

  const dirnameOf = (p) => (isWinPathTarget(p) ? path.win32.dirname(p) : path.dirname(p));
  const homeNorm = cleanCwdPrefix(homeDir).replace(/\\/g, "/").replace(/\/+$/, "");
  const homeKey = homeNorm ? pathKey(homeNorm) : "";

  let cur = clean;
  for (let depth = 0; depth < 8 && cur && cur !== dirnameOf(cur) && (!homeKey || pathKey(cur) !== homeKey); depth++) {
    const dotGit = path.join(cur, ".git");
    let st;
    try {
      st = fs.statSync(dotGit, { throwIfNoEntry: false });
    } catch {
      st = null;
    }
    if (st?.isDirectory?.()) return cacheBareMirrorHint(cacheKey, "");
    if (st?.isFile?.() && st.size <= 4096) {
      let content = "";
      try { content = fs.readFileSync(dotGit, "utf8"); } catch { return cacheBareMirrorHint(cacheKey, ""); }
      const m = /^gitdir:\s*(.+)$/im.exec(content);
      if (!m?.[1]) return cacheBareMirrorHint(cacheKey, "");
      const rawGitDir = m[1].trim();
      const resolvedGitDir = (path.isAbsolute(rawGitDir) || isWinPathTarget(rawGitDir))
        ? rawGitDir
        : path.resolve(cur, rawGitDir);
      const gitDirPosix = resolvedGitDir.replace(/\\/g, "/");
      if (/\/modules\//i.test(gitDirPosix)) return cacheBareMirrorHint(cacheKey, "");
      if (!/\/worktrees(?:\/|$)/i.test(gitDirPosix)) return cacheBareMirrorHint(cacheKey, "");

      let commonGitDir = "";
      const commonFile = path.join(resolvedGitDir, "commondir");
      try {
        const cst = fs.statSync(commonFile, { throwIfNoEntry: false });
        if (cst?.isFile?.() && cst.size <= 4096) {
          const relCommon = fs.readFileSync(commonFile, "utf8").trim();
          if (relCommon) {
            commonGitDir = (path.isAbsolute(relCommon) || isWinPathTarget(relCommon))
              ? relCommon
              : path.resolve(resolvedGitDir, relCommon);
          }
        }
      } catch { /* fall through */ }
      if (!commonGitDir) {
        const parentMatch = /^(.*)\/worktrees(?:\/[^/]+)?\/?$/i.exec(gitDirPosix);
        if (parentMatch?.[1]) commonGitDir = parentMatch[1];
      }
      if (!commonGitDir) return cacheBareMirrorHint(cacheKey, "");
      const commonPosix = commonGitDir.replace(/\\/g, "/").replace(/\/+$/, "");
      const commonBase = path.posix.basename(commonPosix);
      if (!commonBase.toLowerCase().endsWith(".git") || commonBase.toLowerCase() === ".git") {
        return cacheBareMirrorHint(cacheKey, "");
      }
      const cfgFile = path.join(commonGitDir, "config");
      try {
        const cfgStat = fs.statSync(cfgFile, { throwIfNoEntry: false });
        if (cfgStat?.isFile?.() && cfgStat.size <= 16384) {
          const fromRemote = parseGitRemoteRepoName(fs.readFileSync(cfgFile, "utf8"));
          if (fromRemote) return cacheBareMirrorHint(cacheKey, fromRemote);
        }
      } catch { /* ignore unreadable config */ }
      return cacheBareMirrorHint(cacheKey, parseMirrorRepoSlug(commonBase));
    }
    const parent = dirnameOf(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cacheBareMirrorHint(cacheKey, "");
}

/** Repo hint for Cursor/Grok Build/Codex, bare-mirror, or ephemeral daemon worktree paths. */
export function extractWorktreeRepoHint(cwd) {
  const p = cleanCwdPrefix(cwd).replace(/\\/g, "/");
  if (!p) return "";
  const cursorMatch = /\/(?:\.cursor|\.grokbuild|\.grok-build)\/worktrees\/([^/]+)(?:\/|$)/i.exec(p);
  if (cursorMatch?.[1]) return cursorMatch[1];
  const codexMatch = /\/\.codex\/worktrees\/[^/]+\/([^/]+)(?:\/|$)/i.exec(p);
  if (codexMatch?.[1]) return codexMatch[1];
  const bareHint = resolveBareMirrorWorktreeHint(cwd);
  if (bareHint) return bareHint;
  const ephMatch = /\/(?:\.local\/state\/[^/]+|\.agent-deck)\/worktrees\/([^/]+)(?:\/|$)/i.exec(p);
  if (ephMatch?.[1]) return parseMirrorRepoSlug(ephMatch[1]);
  const mirrorSlugMatch = /\/worktrees\/([A-Za-z0-9._-]+__[A-Za-z0-9._-]+)(?:\/|$)/i.exec(p);
  if (mirrorSlugMatch?.[1]) return parseMirrorRepoSlug(mirrorSlugMatch[1]);
  return "";
}

/** Resolve a linked git worktree path back to its main repository root (never submodules). */
export function resolveGitWorktreeMainRoot(cwd, { homeDir = home() } = {}) {
  if (/** @type {string} */ (process.platform) === "mobile" || typeof fs.statSync !== "function" || typeof fs.readFileSync !== "function") return "";
  let raw = cleanCwdPrefix(cwd);
  if (!raw || URI_SCHEME_RE.test(raw) || /^[a-z]:(?![\\/])/i.test(raw)) return "";
  const isWinTarget = isWinPathTarget(raw);
  if ((isWinTarget && process.platform !== "win32") || (!isWinTarget && process.platform === "win32")) return "";
  if (isBareRootPath(raw)) return "";
  if (isWinTarget) {
    raw = (raw.includes("\\") && !raw.startsWith("//"))
      ? path.win32.normalize(raw)
      : normPath(path.win32.normalize(raw));
  } else if (path.isAbsolute(raw)) {
    raw = path.posix.normalize(raw);
  } else {
    return "";
  }
  if (isBareRootPath(raw)) return "";
  const clean = raw.replace(/[\\/]+$/, "");
  if (isBareRootPath(clean)) return "";

  const cacheKey = `${pathKey(clean)}|${homeDir ? pathKey(homeDir) : ""}`;
  const cached = _worktreeRootCache.get(cacheKey);
  if (cached && (Date.now() - cached.at) < WORKTREE_CACHE_TTL_MS) return cached.value;

  const dirnameOf = (p) => (isWinPathTarget(p) ? path.win32.dirname(p) : path.dirname(p));
  const homeNorm = cleanCwdPrefix(homeDir).replace(/\\/g, "/").replace(/\/+$/, "");
  const homeKey = homeNorm ? pathKey(homeNorm) : "";
  const normalizeMainCandidate = (candidate) => {
    let out = cleanCwdPrefix(candidate).replace(/\\/g, "/");
    if (!out || URI_SCHEME_RE.test(out) || /^[a-z]:(?![\\/])/i.test(out)) return "";
    if (isWinPathTarget(out)) out = normPath(path.win32.normalize(out));
    else if (path.isAbsolute(out)) out = path.posix.normalize(out);
    else return "";
    out = out.startsWith("//") ? ("//" + out.slice(2).replace(/\/+$/, "")) : out.replace(/\/+$/, "");
    if (!out || isBareRootPath(out)) return "";
    if (/^[a-z]:(?:\/|$)/i.test(out)) out = out[0].toUpperCase() + out.slice(1);
    if (homeKey && pathKey(out) === homeKey) return "";
    return out;
  };

  let cur = clean;
  for (let depth = 0; depth < 8 && cur && cur !== dirnameOf(cur) && (!homeKey || pathKey(cur) !== homeKey); depth++) {
    const dotGit = path.join(cur, ".git");
    let st;
    try {
      st = fs.statSync(dotGit, { throwIfNoEntry: false });
    } catch {
      st = null;
    }
    if (st?.isDirectory?.()) return cacheWorktreeRoot(cacheKey, "");
    if (st?.isFile?.() && st.size <= 4096) {
      let content = "";
      try { content = fs.readFileSync(dotGit, "utf8"); } catch { return cacheWorktreeRoot(cacheKey, ""); }
      const m = /^gitdir:\s*(.+)$/im.exec(content);
      if (!m?.[1]) return cacheWorktreeRoot(cacheKey, "");
      const rawGitDir = m[1].trim();
      const resolvedGitDir = (path.isAbsolute(rawGitDir) || isWinPathTarget(rawGitDir))
        ? rawGitDir
        : path.resolve(cur, rawGitDir);
      const gitDirPosix = resolvedGitDir.replace(/\\/g, "/");
      if (/\/\.git\/modules(?:\/|$)/i.test(gitDirPosix)) return cacheWorktreeRoot(cacheKey, "");
      if (/\/modules\//i.test(gitDirPosix) && !/\/worktrees(?:\/|$)/i.test(gitDirPosix)) return cacheWorktreeRoot(cacheKey, "");
      const directMatch = /^(.*)\/\.git\/worktrees(?:\/[^/]+)?\/?$/i.exec(gitDirPosix);
      if (directMatch?.[1]) {
        return cacheWorktreeRoot(cacheKey, normalizeMainCandidate(directMatch[1]));
      }
      if (/\/worktrees(?:\/|$)/i.test(gitDirPosix)) {
        const commonFile = path.join(resolvedGitDir, "commondir");
        try {
          const cst = fs.statSync(commonFile, { throwIfNoEntry: false });
          if (cst?.isFile?.() && cst.size <= 4096) {
            const relCommon = fs.readFileSync(commonFile, "utf8").trim();
            if (relCommon) {
              const commonGitDir = (path.isAbsolute(relCommon) || isWinPathTarget(relCommon))
                ? relCommon
                : path.resolve(resolvedGitDir, relCommon);
              const commonPosix = commonGitDir.replace(/\\/g, "/").replace(/\/+$/, "");
              if (path.posix.basename(commonPosix).toLowerCase() === ".git") {
                return cacheWorktreeRoot(cacheKey, normalizeMainCandidate(path.posix.dirname(commonPosix)));
              }
            }
          }
        } catch { /* fall through */ }
      }
      return cacheWorktreeRoot(cacheKey, "");
    }
    const parent = dirnameOf(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return cacheWorktreeRoot(cacheKey, "");
}

function cleanCwdPrefix(cwd) {
  return expandHome(normalizeFsPath(cwd, { uncStyle: "posix" }), home());
}

export function isScratchCwd(cwd) {
  const p = cleanCwdPrefix(cwd).replace(/\\/g, "/").replace(/\/+$/, "");
  if (!p) return false;
  if (URI_SCHEME_RE.test(p) || GEMINI_INTERNAL_RE.test(p)) return true;
  const leaf = p.split("/").pop() || "";
  if (/^\d+-[0-9a-f-]{16,}$/i.test(leaf) || /^[0-9a-f]{8}-[0-9a-f-]{27}$/i.test(leaf)) return true;
  if (/^[a-z]$/i.test(leaf)) return true;
  if (/^[a-z]{1,3}-[a-z]{1,3}$/i.test(leaf)) return true;
  if (leaf === "default-workspace") return true;
  const homeNorm = cleanCwdPrefix(home()).replace(/\\/g, "/").replace(/\/+$/, "");
  const isHome = process.platform === "win32" || /^[a-z]:\//i.test(p)
    ? p.toLowerCase() === homeNorm.toLowerCase()
    : p === homeNorm;
  if (isHome) return true;
  if (/\/Codex\/\d{4}-\d{2}-\d{2}(?:\/|$)/i.test(p)) return true;
  if (CINDY_DIALOGUE_RE.test(p)) return true;
  if (EPHEMERAL_WORKTREE_RE.test(p)) return true;
  return false;
}

export function projectName(cwd) {
  if (!cwd) return "?";
  const normCwd = cleanCwdPrefix(cwd).replace(/\\/g, "/");
  if (URI_SCHEME_RE.test(normCwd)) return "?";
  if (/\/WorkBuddy\/\d{4}-\d\d-\d\d/i.test(normCwd)) return "WorkBuddy";
  if (/\/\.dsh\/sessions\//i.test(normCwd)) return "DSH";
  if (GEMINI_INTERNAL_RE.test(normCwd)) return "Antigravity";
  if (/\/\.qwenworkcn\/workspace\//i.test(normCwd)) return "QwenWork";
  if (CINDY_DIALOGUE_RE.test(normCwd)) return "Cindy";
  let p = normCwd.split(/\/\.claude\/worktrees\//i)[0].replace(/\/+$/, "");
  const wtMain = resolveGitWorktreeMainRoot(p);
  if (wtMain) p = wtMain;
  else {
    const wtHint = extractWorktreeRepoHint(normCwd);
    if (wtHint) return wtHint;
  }
  const homeNorm = cleanCwdPrefix(home()).replace(/\\/g, "/").replace(/\/+$/, "");
  const isHome = process.platform === "win32" || /^[a-z]:\//i.test(p)
    ? p.toLowerCase() === homeNorm.toLowerCase()
    : p === homeNorm;
  return isHome ? "~" : (p.split("/").pop() || p);
}

const VALID_UNC_POSIX_RE = /^\/\/(?!\.{1,2}(?:\/|$))[^/]+\/(?!\.{1,2}(?:\/|$))[^/]+/;

/** Walk upward from a touched path to find the enclosing repository/workspace root. */
export function inferWorkspaceRoot(target, { homeDir: homeOverride = home() } = {}) {
  let raw = cleanCwdPrefix(target);
  if (!raw || URI_SCHEME_RE.test(raw) || GEMINI_INTERNAL_RE.test(raw.replace(/\\/g, "/"))) return "";
  if (/^[a-z]:(?![\\/])/i.test(raw)) return "";
  const isBareRoot = (p) => {
    const s = normPath(p);
    if (!s || /^[a-z]:\/*$/i.test(s) || /^\/+$/.test(s)) return true;
    if (s.startsWith("//") && !VALID_UNC_POSIX_RE.test(s)) return true;
    return /^\/\/[^/]+\/[^/]+\/?$/.test(s);
  };
  if (isBareRoot(raw)) return "";
  const isWinTarget = /^[a-z]:[\\/]|^(?:\\\\|\/\/)/i.test(raw);
  if (isWinTarget) {
    raw = (raw.includes("\\") && !raw.startsWith("//"))
      ? path.win32.normalize(raw)
      : normPath(path.win32.normalize(raw));
  } else if (path.isAbsolute(raw)) {
    raw = path.posix.normalize(raw);
  }
  if (isBareRoot(raw)) return "";
  const clean = raw.replace(/[\\/]+$/, "");
  if (isBareRoot(clean)) return "";
  const dirnameOf = (p) => (/^[a-z]:[\\/]|^(?:\\\\|\/\/)/i.test(p) ? path.win32.dirname(p) : path.dirname(p));
  let dir = clean;
  try {
    if (fs.existsSync(clean) && !fs.statSync(clean).isDirectory()) dir = dirnameOf(clean);
    else if (!fs.existsSync(clean) && /\.[a-z0-9]{1,8}$/i.test(pathBase(clean))) dir = dirnameOf(clean);
  } catch { /* keep dir */ }
  if (isBareRoot(dir)) return "";
  const homeDir = String(homeOverride || "").replace(/[\\/]+$/, "");
  const homeKey = homeDir ? pathKey(homeDir) : "";
  let cur = dir;
  for (let depth = 0; depth < 8 && cur && cur !== dirnameOf(cur) && (!homeKey || pathKey(cur) !== homeKey); depth++) {
    try {
      if (WORKSPACE_MARKERS.some((m) => fs.existsSync(path.join(cur, m)))) return cur;
    } catch { /* unreadable */ }
    const parent = dirnameOf(cur);
    if (!parent || parent === cur) break;
    cur = parent;
  }
  return isBareRoot(dir) ? "" : dir;
}

export function normalizeProjectRoot(cwd) {
  let raw = cleanCwdPrefix(cwd).replace(/\\/g, "/");
  if (!raw || raw === "~" || raw === "/" || raw === "//" || /^[A-Za-z]:(?![\\/])/.test(raw) || /^[A-Za-z]:\/?$/.test(raw)) return "";
  if (raw.startsWith("//") && !VALID_UNC_POSIX_RE.test(raw)) return "";
  if (URI_SCHEME_RE.test(raw)) return "";
  if (/^[a-z]:\//i.test(raw) || raw.startsWith("//")) raw = normPath(path.win32.normalize(raw));
  else if (path.isAbsolute(raw)) raw = path.posix.normalize(raw);
  if (/\/WorkBuddy\/\d{4}-\d\d-\d\d/i.test(raw) || /\/\.dsh\/sessions\//i.test(raw) || GEMINI_INTERNAL_RE.test(raw) || /\/\.qwenworkcn\/workspace\//i.test(raw)) return "";
  let stripped = raw.split(/\/\.claude\/worktrees\//i)[0];
  const wtMain = resolveGitWorktreeMainRoot(stripped);
  if (wtMain) stripped = wtMain;
  stripped = stripped.startsWith("//") ? ("//" + stripped.slice(2).replace(/\/+$/, "")) : stripped.replace(/\/+$/, "");
  if (/^[a-z]:(?:\/|$)/i.test(stripped)) stripped = stripped[0].toUpperCase() + stripped.slice(1);
  if (!stripped || stripped === "/" || stripped === "//" || /^[A-Za-z]:\/?$/.test(stripped)) return "";
  if (stripped.startsWith("//") && !VALID_UNC_POSIX_RE.test(stripped)) return "";
  if (isScratchCwd(stripped)) return "";
  const homeNorm = cleanCwdPrefix(home()).replace(/\\/g, "/").replace(/\/+$/, "");
  const isHome = process.platform === "win32" || /^[A-Z]:\//.test(stripped)
    ? stripped.toLowerCase() === homeNorm.toLowerCase()
    : stripped === homeNorm;
  if (isHome) return "";
  const name = projectName(stripped);
  return !name || name === "?" || name === "~" ? "" : stripped;
}

/** Explicit local membership overrides cwd inference without changing the launch directory. */
export function sessionProjectIdentity(session) {
  const assigned = !session?.remoteHost && session?.assignedProject;
  if (assigned?.root && assigned.name) return { root: assigned.root, name: assigned.name, assigned: true };
  const root = normalizeProjectRoot(session?.cwd);
  return { root, name: root ? projectName(root) : "", assigned: false };
}

export function sessionProjectName(cwd) {
  const root = normalizeProjectRoot(cwd);
  if (!root) return "";
  const name = projectName(root);
  return !name || name === "?" || name === "~" ? "" : name;
}

/** Disambiguate project display names only when two distinct roots share the same leaf folder name. */
export function disambiguateProjectLabels(entries = []) {
  const byName = new Map();
  for (const e of entries) {
    if (!e || !e.baseName) continue;
    let list = byName.get(e.baseName);
    if (!list) byName.set(e.baseName, list = []);
    list.push(e);
  }
  const out = new Map();
  for (const [baseName, list] of byName) {
    if (list.length <= 1) {
      if (list[0]) out.set(list[0].key, baseName);
      continue;
    }
    const parentsOf = list.map((e) => {
      const segs = String(e.root || "").replace(/\\/g, "/").replace(/\/+$/, "").split("/").filter(Boolean);
      return segs.slice(0, -1);
    });
    const isWinList = list.some((e) => process.platform === "win32" || /^[a-z]:[\\/]/i.test(String(e.root || "")) || /^\\\\/.test(String(e.root || "")));
    const maxDepth = Math.max(1, ...parentsOf.map((p) => p.length));
    const resolved = new Array(list.length).fill("");
    for (let depth = 1; depth <= maxDepth; depth++) {
      const counts = new Map();
      const candidates = list.map((_, idx) => {
        if (resolved[idx]) return "";
        const segs = parentsOf[idx];
        const ctx = segs.length ? segs.slice(-depth).join("/") : "";
        const key = isWinList ? ctx.toLowerCase() : ctx;
        if (ctx) counts.set(key, (counts.get(key) || 0) + 1);
        return ctx;
      });
      for (let idx = 0; idx < list.length; idx++) {
        if (resolved[idx] || !candidates[idx]) continue;
        const key = isWinList ? candidates[idx].toLowerCase() : candidates[idx];
        if (counts.get(key) === 1 || depth === maxDepth) resolved[idx] = candidates[idx];
      }
      if (resolved.every(Boolean)) break;
    }
    for (let idx = 0; idx < list.length; idx++) {
      out.set(list[idx].key, resolved[idx] ? `${baseName} (${resolved[idx]})` : baseName);
    }
  }
  return out;
}

export function qoderDesktopDbPaths({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const userData = osUserDataDir({ homeDir, platform, env });
  if (platform === "darwin") return [path.join(userData, "com.qoder.app.stable", "main.sqlite")];
  return [
    path.join(userData, "Qoder", "main.sqlite"),
    path.join(userData, "com.qoder.app.stable", "main.sqlite"),
  ];
}

export function codexStateFiles(names) {
  return (Array.isArray(names) ? names : [])
    .filter((f) => /^state_(\d+)\.sqlite$/.test(f))
    .sort((a, b) => Number(/^state_(\d+)\.sqlite$/.exec(a)[1]) - Number(/^state_(\d+)\.sqlite$/.exec(b)[1]));
}

export function normCodexTitle(s) {
  return String(s || "").replace(/\s+/g, " ").trim();
}

export { isPlaceholderClientTitle };

export function isPromptMirrorTitle(title, firstUserMessage) {
  const t = normCodexTitle(title);
  const f = normCodexTitle(firstUserMessage);
  return Boolean(t && f && (t === f || f.startsWith(t) || t.startsWith(f)));
}

export function isCodexPromptMirror(title, firstUserMessage) {
  return isPromptMirrorTitle(title, firstUserMessage);
}

export function pickCodexThreadTitle(row, { hasName = false, hasTitle = false, hasFirstUserMsg = false } = {}) {
  if (!row || typeof row !== "object") return null;
  if (hasName) {
    const name = normCodexTitle(row.name);
    if (name) return { title: name, source: "name" };
  }
  if (hasTitle) {
    const t = normCodexTitle(row.title);
    if (!t) return null;
    if (hasFirstUserMsg && isCodexPromptMirror(t, row.first_user_message)) return null;
    return { title: t, source: hasFirstUserMsg ? "title" : "legacy-title" };
  }
  return null;
}

export function parseCodexTimestampMs(val) {
  return toEpochMs(val);
}

export { norm };
