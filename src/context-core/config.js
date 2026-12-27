// Dual-host Vault config, path normalization, and script discovery.
// Zero Obsidian / Electron / i18n dependencies.

import { resolveDataPaths } from "../memory-store.js";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { normalizeExcludedDirs } from "../core/memory-query-core.js";
import { normalizeRelPath } from "./note-hygiene.js";
import { agentDeckHomeDir, normalizeFsPath, stripBom, stripWinPrefix, realPathSafe, resolveNearestRealPath, resolveVaultRoot, vaultStateKey } from "../infra/platform.js";
import { loadNodeSqlite } from "../infra/sqlite.js";

export { normalizeRelPath, stripWinPrefix, realPathSafe };
export const CONFIG_DIRS = [".outline-journal", ".obsidian"];
const PLUGIN_REL_PARTS = ["plugins", "agent-deck"];

const VALID_UNC_POSIX_RE = /^\/\/(?!\.{1,2}(?:\/|$))[^/]+\/(?!\.{1,2}(?:\/|$))[^/]+/;

export function isPathContainedIn(rootReal, targetReal, { caseInsensitive = process.platform === "win32" } = {}) {
  const parse = (s) => {
    const raw = normalizeFsPath(s, { uncStyle: "posix" }).replace(/\\/g, "/");
    if (!raw || /^[a-z]:(?![\\/])/i.test(raw)) return null;
    if (raw.startsWith("//") && !VALID_UNC_POSIX_RE.test(raw)) return null;
    const isWin = /^[a-z]:(?:\/|$)/i.test(raw) || raw.startsWith("//");
    const clean = (isWin ? path.win32.normalize(raw) : path.posix.normalize(raw)).replace(/\\/g, "/").replace(/\/+$/, "");
    if (!clean && raw === "/") return { key: "/", isWin: false };
    const key = (caseInsensitive || process.platform === "win32" || isWin) ? clean.toLowerCase() : clean;
    return key ? { key, isWin } : null;
  };
  const r = parse(rootReal);
  const t = parse(targetReal);
  if (!r || !t || r.isWin !== t.isWin) return false;
  if (r.key === "/") return t.key.startsWith("/");
  return t.key === r.key || t.key.startsWith(`${r.key}/`);
}

const FS_CASE_CACHE = new Map();

export function isCaseInsensitiveFs(dirPath) {
  const clean = stripWinPrefix(dirPath || "");
  if (!clean || !fs.existsSync(clean)) return process.platform === "win32" || process.platform === "darwin";
  const key = realPathSafe(clean);
  if (FS_CASE_CACHE.has(key)) return FS_CASE_CACHE.get(key);
  let insensitive = process.platform === "win32" || process.platform === "darwin";
  try {
    let probePath = key;
    const base = path.basename(key);
    let swappedBase = /[a-z]/.test(base) ? base.replace(/[a-z]/, (c) => c.toUpperCase())
      : /[A-Z]/.test(base) ? base.replace(/[A-Z]/, (c) => c.toLowerCase()) : "";
    let probeCandidate = swappedBase ? path.join(path.dirname(key), swappedBase) : "";
    if (!swappedBase) {
      const firstAscii = fs.readdirSync(key).find((n) => /[A-Za-z]/.test(n));
      if (firstAscii) {
        probePath = path.join(key, firstAscii);
        swappedBase = /[a-z]/.test(firstAscii)
          ? firstAscii.replace(/[a-z]/, (c) => c.toUpperCase())
          : firstAscii.replace(/[A-Z]/, (c) => c.toLowerCase());
        probeCandidate = path.join(key, swappedBase);
      }
    }
    if (probeCandidate && probeCandidate !== probePath) {
      const stOrig = fs.statSync(probePath);
      try {
        const stFlip = fs.statSync(probeCandidate);
        insensitive = stOrig.dev === stFlip.dev && stOrig.ino === stFlip.ino;
      } catch {
        insensitive = false;
      }
    }
  } catch { /* fallback to platform default */ }
  FS_CASE_CACHE.set(key, insensitive);
  return insensitive;
}

export function readVaultFileStrict(vaultRoot, relPath, { realVault = "" } = {}) {
  const rootReal = realVault || realPathSafe(vaultRoot);
  const parts = String(relPath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  let cur = rootReal;
  for (const seg of parts) {
    if (seg === "." || seg === "..") throw new Error(`非法路径段：${relPath}`);
    cur = path.join(cur, seg);
    const lst = fs.lstatSync(cur);
    if (lst.isSymbolicLink()) throw new Error(`拒绝读取符号链接路径：${relPath}`);
  }
  const actualReal = realPathSafe(cur);
  if (!isPathContainedIn(rootReal, actualReal, { caseInsensitive: isCaseInsensitiveFs(rootReal) })) {
    throw new Error(`目标路径越界（超出 Vault 根目录）：${relPath}`);
  }
  const flags = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0);
  const fd = fs.openSync(cur, flags);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new Error(`目标不是常规文件：${relPath}`);
    return fs.readFileSync(fd, "utf8");
  } finally {
    fs.closeSync(fd);
  }
}

function hasHostConfigDir(dir) {
  return CONFIG_DIRS.some((cfg) => fs.existsSync(path.join(dir, cfg)));
}

// Walk upward from start (or invoked script location) to locate a Vault root containing `.obsidian` or `.outline-journal`.
export function resolveVault(start) {
  const candidates = [];
  if (start) {
    const root = resolveVaultRoot(start);
    if (root) candidates.push(root, realPathSafe(root));
  } else {
    if (process.argv[1]) {
      const argDir = path.dirname(path.resolve(process.argv[1]));
      candidates.push(argDir, realPathSafe(argDir));
    }
    try {
      const selfDir = path.dirname(fileURLToPath(import.meta.url));
      candidates.push(selfDir, realPathSafe(selfDir));
    } catch { /* bundled or non-file URL */ }
  }
  const seen = new Set();
  for (const root of candidates) {
    if (!root || seen.has(root)) continue;
    seen.add(root);
    let cur = root;
    for (;;) {
      if (hasHostConfigDir(cur)) return cur;
      const up = path.dirname(cur);
      if (up === cur) break;
      cur = up;
    }
  }
  return "";
}

function parsePluginConfigFile(filePath) {
  try {
    const raw = fs.readFileSync(filePath, "utf8");
    const parsed = JSON.parse(stripBom(raw));
    if (parsed?.settings && typeof parsed.settings === "object" && (parsed.settings.dream || parsed.settings.delegate || parsed.settings.dataDir)) {
      return parsed.settings;
    }
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return null;
  }
}

/** @returns {{ projectFolders?: Record<string, any>, resolvedUiLanguage?: string } | null} */
function readLocalConfigOverlay(vault, { stateDbPath = "" } = {}) {
  const dbPath = String(stateDbPath || "").trim() || path.join(agentDeckHomeDir(), "state.sqlite");
  if (!dbPath || !fs.existsSync(dbPath)) return null;
  const sqlite = loadNodeSqlite();
  if (!sqlite?.DatabaseSync) return null;
  let db = null;
  try {
    db = new sqlite.DatabaseSync(dbPath, { readOnly: true });
    db.exec("PRAGMA busy_timeout = 1000;");
    const rows = db.prepare("SELECT key, value_json FROM local_config WHERE vault_key = ? AND key IN ('projectFolders', 'resolvedUiLanguage')")
      .all(vaultStateKey(vault));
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
    try { db?.close(); } catch { /* already closed */ }
  }
}

// Supports `.outline-journal`, `.obsidian`, and plain Markdown folders (returns `{}`).
export function readPluginConfig(vault, { configDir = "", stateDbPath = "", skipLocalOverlay = false } = {}) {
  const cleanVault = String(vault || "").trim();
  if (!cleanVault) return {};
  let cfg = {};
  if (configDir) {
    const cleanDir = normalizeRelPath(configDir);
    if (cleanDir) {
      const target = path.join(cleanVault, cleanDir, ...PLUGIN_REL_PARTS, "data.json");
      cfg = parsePluginConfigFile(target) || {};
    }
  } else {
    const found = [];
    for (const dirName of CONFIG_DIRS) {
      const target = path.join(cleanVault, dirName, ...PLUGIN_REL_PARTS, "data.json");
      try {
        const st = fs.statSync(target);
        if (st.isFile()) found.push({ target, mtimeMs: st.mtimeMs || 0 });
      } catch { /* missing */ }
    }
    if (found.length) {
      found.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const item of found) {
        const parsed = parsePluginConfigFile(item.target);
        if (parsed) { cfg = parsed; break; }
      }
    }
  }
  if (!skipLocalOverlay) {
    const overlay = readLocalConfigOverlay(cleanVault, { stateDbPath });
    if (overlay) {
      /** @type {Record<string, any>} */
      const next = { ...cfg };
      if (overlay.projectFolders) {
        const sharedFolders = cfg.projectFolders && typeof cfg.projectFolders === "object" && !Array.isArray(cfg.projectFolders)
          ? cfg.projectFolders
          : {};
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

export function memoryDirOf(vault, opts = {}) {
  const cfg = readPluginConfig(vault, opts);
  const dir = normalizeRelPath(resolveDataPaths(cfg).memoryDir);
  const candidate = path.join(vault, ...dir.split("/"));
  const realVault = realPathSafe(vault);
  const realCand = resolveNearestRealPath(candidate);
  if (!isPathContainedIn(realVault, realCand, { caseInsensitive: isCaseInsensitiveFs(realVault) })) {
    throw new Error(`记忆目录越界（指向 Vault 外）：${candidate}`);
  }
  return candidate;
}

export function sharedMemoryDirOf(vault, opts = {}) {
  const cfg = readPluginConfig(vault, opts);
  const dir = normalizeRelPath(resolveDataPaths(cfg).sharedDir);
  const candidate = path.join(vault, ...dir.split("/"));
  const realVault = realPathSafe(vault);
  const realCand = resolveNearestRealPath(candidate);
  if (!isPathContainedIn(realVault, realCand, { caseInsensitive: isCaseInsensitiveFs(realVault) })) {
    throw new Error(`共享记忆目录越界（指向 Vault 外）：${candidate}`);
  }
  return candidate;
}

export function excludedDirsOf(vault, opts = {}) {
  return normalizeExcludedDirs(readPluginConfig(vault, opts)?.delegate?.excludedDirs || []);
}

export function mcpSettingsOf(vault, opts = {}) {
  const raw = readPluginConfig(vault, opts)?.dream?.mcp || {};
  return {
    toolsMode: raw.toolsMode === "memory-only" ? "memory-only" : "all",
    allowWrite: Boolean(raw.allowWrite),
    excludeAiLogs: raw.excludeAiLogs !== false,
    agentPrompt: typeof raw.agentPrompt === "string" ? raw.agentPrompt : "",
  };
}

function hasAnyRuntimeScript(dir) {
  if (!dir) return false;
  return fs.existsSync(path.join(dir, "memory-query.mjs")) || fs.existsSync(path.join(dir, "memory-mcp.mjs"));
}

export function resolvePluginScriptsDir(vault, { configDir = "", fallbackDir = "" } = {}) {
  const cleanVault = String(vault || "").trim();
  const cleanCfg = normalizeRelPath(configDir);
  const candidates = [];
  if (cleanVault && cleanCfg) candidates.push(path.join(cleanVault, cleanCfg, ...PLUGIN_REL_PARTS, "scripts"));
  if (cleanVault) {
    for (const dirName of [".obsidian", ".outline-journal"]) {
      const cand = path.join(cleanVault, dirName, ...PLUGIN_REL_PARTS, "scripts");
      if (!candidates.includes(cand)) candidates.push(cand);
    }
  }
  if (fallbackDir && !candidates.includes(fallbackDir)) candidates.push(fallbackDir);

  for (const dir of candidates) {
    if (hasAnyRuntimeScript(dir)) return dir;
  }
  if (cleanVault) {
    return path.join(cleanVault, cleanCfg || ".obsidian", ...PLUGIN_REL_PARTS, "scripts");
  }
  return fallbackDir || "";
}

/** Determine whether `import.meta.url` is the executed CLI entrypoint (resolving symlinks & Windows paths). */
export function isMainModule(metaUrl) {
  try {
    if (!process.argv[1]) return false;
    const real = (p) => {
      let s;
      try { s = (fs.realpathSync.native || fs.realpathSync)(p); } catch { s = path.resolve(p); }
      s = stripWinPrefix(s).replace(/\\/g, "/");
      return process.platform === "win32" ? s.toLowerCase() : s;
    };
    return real(process.argv[1]) === real(fileURLToPath(metaUrl));
  } catch {
    return false;
  }
}
