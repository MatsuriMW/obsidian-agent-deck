// Pure configuration, path/cache resolution, and unified host filter helpers
// for read-only SSH remote agent tracking.

import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENTS } from "./constants.js";
import {
  agentDeckHomeDir,
  expandHome,
  guardWinReservedFilename,
  isPathInsideDir,
  isWinReservedFilename,
  normPath,
  pathKey,
  rmWithRetrySync,
  sanitizeWinPathSegment,
  splitLines,
  splitShellArgs,
  stripBom,
  stripWinLongPrefix,
} from "./platform.js";

const REMOTE_HOST_ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const UNSAFE_SSH_HOST_RE = /[\s;&|`$'"\\<>(){}[\]*?!~]/;
const MAX_SAFE_REL_LEN = 512;

export const REMOTE_MANIFEST_VERSION = 2;
export const REMOTE_SSH_PROTOCOL_VERSION = 2;
export const REJECTED_RETRY_STEPS_MS = Object.freeze([
  5 * 60_000,
  15 * 60_000,
  60 * 60_000,
  4 * 60 * 60_000,
]);

export const REMOTE_AGENT_SPECS = Object.freeze([
  {
    id: "claude",
    sqlite: false,
    overrideKey: "claudeDir",
    shortLabel: "Claude",
    localRoots: (base) => [[path.join(base, "claude"), "claude"]],
    localDbs: () => [],
  },
  {
    id: "codex",
    sqlite: false,
    overrideKey: "codexHome",
    shortLabel: "Codex",
    localRoots: (base) => [
      [path.join(base, "codex", "sessions"), "codex"],
      [path.join(base, "codex", "archived_sessions"), "codex"],
    ],
    localDbs: () => [],
  },
  {
    id: "opencode",
    sqlite: true,
    overrideKey: "opencodeDb",
    shortLabel: "OpenCode",
    localRoots: () => [],
    localDbs: (base) => [[path.join(base, "opencode", "opencode.db"), "opencode"]],
  },
  {
    id: "antigravity",
    sqlite: false,
    overrideKey: "",
    shortLabel: "Antigravity",
    localRoots: (base) => [
      [path.join(base, "antigravity", "ide", "brain"), "antigravity"],
      [path.join(base, "antigravity", "cli", "brain"), "antigravity"],
    ],
    localDbs: () => [],
  },
  {
    id: "gemini",
    sqlite: false,
    overrideKey: "geminiHome",
    shortLabel: "Gemini",
    localRoots: () => [],
    localDbs: () => [],
  },
  {
    id: "hermes",
    sqlite: true,
    overrideKey: "hermesHome",
    shortLabel: "Hermes",
    localRoots: () => [],
    localDbs: (base) => {
      const out = [[path.join(base, "hermes", "state.db"), "hermes"]];
      const profDir = path.join(base, "hermes", "profiles");
      try {
        for (const ent of fs.readdirSync(profDir, { withFileTypes: true })) {
          if (ent.isDirectory()) out.push([path.join(profDir, ent.name, "state.db"), "hermes"]);
        }
      } catch { /* no remote hermes profiles dir */ }
      return out;
    },
  },
  {
    id: "kimicode",
    sqlite: false,
    overrideKey: "kimiHome",
    shortLabel: "Kimi",
    localRoots: () => [],
    localDbs: () => [],
  },
  {
    id: "dsh",
    sqlite: false,
    overrideKey: "",
    shortLabel: "DSH",
    localRoots: (base) => [[path.join(base, "dsh", "sessions"), "dsh"]],
    localDbs: () => [],
  },
]);

export const REMOTE_TRACKING_AGENTS = Object.freeze(REMOTE_AGENT_SPECS.map((s) => s.id));
export const REMOTE_AGENT_SET = new Set(REMOTE_TRACKING_AGENTS);
export const REMOTE_SQLITE_AGENTS = new Set(REMOTE_AGENT_SPECS.filter((s) => s.sqlite).map((s) => s.id));
export const REMOTE_OVERRIDE_KEYS = Object.freeze(
  REMOTE_AGENT_SPECS.map((s) => s.overrideKey).filter(Boolean),
);

/** Deterministic JSON fingerprint of a remote host's SSH target and agent path overrides. */
export function remoteHostSourceSignature(entry) {
  const rec = { host: String(entry?.host || "").trim() };
  for (const key of REMOTE_OVERRIDE_KEYS) {
    rec[key] = cleanRemoteOverridePath(entry?.[key]);
  }
  return JSON.stringify(rec);
}

/** Return the display label for a supported remote tracking agent ID. */
export function remoteAgentLabel(id) {
  const spec = REMOTE_AGENT_SPECS.find((s) => s.id === id);
  return AGENTS[id]?.name || spec?.shortLabel || id;
}

export function hasControlChar(str) {
  for (let i = 0; i < str.length; i++) {
    const code = str.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

export function cleanRemoteOverridePath(raw) {
  const s = String(raw || "").trim();
  if (!s || hasControlChar(s)) return "";
  return s;
}

export function isSafeRelPath(relPath) {
  const s = String(relPath || "");
  if (!s || s.length > MAX_SAFE_REL_LEN) return false;
  if (hasControlChar(s) || s.includes("\\")) return false;
  if (s.startsWith("/") || /^[a-zA-Z]:/.test(s)) return false;
  const parts = s.split("/");
  return parts.every((seg) => seg && seg !== "." && seg !== "..");
}

/** Validate a remote host ID used as a local cache directory name. */
export function normalizeRemoteHostId(raw) {
  const id = String(raw || "").trim().toLowerCase();
  if (!id || id === "all" || id === "local" || id.includes("..") || id.endsWith(".")) return "";
  if (!REMOTE_HOST_ID_RE.test(id)) return "";
  if (isWinReservedFilename(id)) return "";
  return id;
}

/** Suggest a valid remote host ID from a free-form host alias or label. */
export function suggestRemoteHostId(raw) {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 32)
    .replace(/\.+$/, "");
  if (!clean) return "";
  const guarded = isWinReservedFilename(clean)
    ? guardWinReservedFilename(clean).slice(0, 32).replace(/\.+$/, "")
    : clean;
  return normalizeRemoteHostId(guarded);
}

/** Validate an SSH host alias / target while blocking SSH option injection and shell metacharacters. */
export function validateSshHost(raw) {
  const host = String(raw || "").trim();
  if (!host || host.length > 128) return "";
  if (host.startsWith("-")) return "";
  if (hasControlChar(host) || UNSAFE_SSH_HOST_RE.test(host)) return "";
  return host;
}

/** Normalize a remote SSH host configuration entry; returns null when invalid. */
export function normalizeRemoteHostEntry(raw, { reservedIds = null } = {}) {
  if (!raw || typeof raw !== "object") return null;
  const host = validateSshHost(raw.host);
  if (!host) return null;
  const hasExplicitId = raw.id !== undefined && raw.id !== null && String(raw.id).trim() !== "";
  const id = hasExplicitId ? normalizeRemoteHostId(raw.id) : suggestRemoteHostId(host);
  if (!id) return null;
  if (reservedIds && reservedIds.has(id)) return null;
  const label = String(raw.label || "").trim() || host;
  const rawAgents = Array.isArray(raw.agents) ? raw.agents : REMOTE_TRACKING_AGENTS;
  const agents = [];
  const seenAgents = new Set();
  for (const a of rawAgents) {
    const clean = String(a || "").trim().toLowerCase();
    if (REMOTE_AGENT_SET.has(clean) && !seenAgents.has(clean)) {
      seenAgents.add(clean);
      agents.push(clean);
    }
  }
  const intervalRaw = Number(raw.syncIntervalSec);
  const syncIntervalSec = Number.isFinite(intervalRaw) && intervalRaw > 0
    ? Math.max(15, Math.min(3600, Math.round(intervalRaw)))
    : 60;
  return {
    id,
    host,
    label,
    enabled: raw.enabled !== false,
    agents,
    claudeDir: cleanRemoteOverridePath(raw.claudeDir),
    codexHome: cleanRemoteOverridePath(raw.codexHome),
    opencodeDb: cleanRemoteOverridePath(raw.opencodeDb),
    hermesHome: cleanRemoteOverridePath(raw.hermesHome),
    geminiHome: cleanRemoteOverridePath(raw.geminiHome),
    kimiHome: cleanRemoteOverridePath(raw.kimiHome),
    syncIntervalSec,
  };
}

/** Return deduplicated, normalized remote host entries from settings. */
export function listRemoteHosts(settings) {
  const raw = Array.isArray(settings?.remoteHosts) ? settings.remoteHosts : [];
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const norm = normalizeRemoteHostEntry(item);
    if (!norm || seen.has(norm.id)) continue;
    seen.add(norm.id);
    out.push(norm);
  }
  return out;
}

function isLegacyCacheDirId(rawId) {
  const id = String(rawId || "").trim().toLowerCase();
  if (!id || id === "all" || id === "local" || id.includes("..")) return false;
  if (!REMOTE_HOST_ID_RE.test(id)) return false;
  return id.endsWith(".") || isWinReservedFilename(id);
}

function isLegacyHostFallbackId(rawId) {
  const id = String(rawId || "").trim().toLowerCase();
  if (!id || id === "all" || id === "local" || normalizeRemoteHostId(id) || isLegacyCacheDirId(id)) return false;
  return !id.includes("..") && !id.includes("/") && !id.includes("\\") && !hasControlChar(id);
}

function allocateMigratedHostId(base, usedIds) {
  let nextId = !usedIds.has(base) && normalizeRemoteHostId(base) ? base : "";
  for (let n = 2; !nextId; n += 1) {
    const suffix = `_${n}`;
    const stem = base.slice(0, 32 - suffix.length).replace(/\.+$/, "") || "h";
    const cand = normalizeRemoteHostId(`${stem}${suffix}`);
    if (cand && !usedIds.has(cand)) nextId = cand;
  }
  usedIds.add(nextId);
  return nextId;
}

/** Migrate legacy saved host IDs (host-fallback IDs, Windows reserved names, or trailing dots) to safe unique IDs. */
export function migrateLegacyRemoteHostIds(settings, { homeDir = "", fsOps = fs, platform = process.platform } = {}) {
  const rawList = settings?.remoteHosts;
  if (!Array.isArray(rawList) || !rawList.length) return { changed: false, migrations: [] };

  const usedIds = new Set();
  for (const item of rawList) {
    if (!item || typeof item !== "object") continue;
    const explicitValid = normalizeRemoteHostId(item.id);
    if (explicitValid) usedIds.add(explicitValid);
    const norm = normalizeRemoteHostEntry(item);
    if (norm?.id) usedIds.add(norm.id);
  }

  const migrations = [];
  const cacheRoot = remoteCacheRoot(homeDir ? { homeDir } : {});
  for (const pass of ["fallback", "cachedir"]) {
    for (const item of rawList) {
      if (!item || typeof item !== "object") continue;
      const host = validateSshHost(item.host);
      if (!host) continue;
      const rawId = String(item.id || "").trim().toLowerCase();
      if (!rawId || normalizeRemoteHostId(rawId)) continue;
      if (pass === "fallback" ? !isLegacyHostFallbackId(rawId) : !isLegacyCacheDirId(rawId)) continue;

      const base = pass === "fallback"
        ? suggestRemoteHostId(host)
        : (suggestRemoteHostId(rawId) || suggestRemoteHostId(host) || "host");
      if (!base) continue;
      const nextId = allocateMigratedHostId(base, usedIds);
      item.id = nextId;

      let cache = "none";
      if (pass === "cachedir" && platform !== "win32") {
        const oldDir = path.join(cacheRoot, rawId);
        const newDir = path.join(cacheRoot, nextId);
        if (isPathInsideDir(oldDir, cacheRoot) && isPathInsideDir(newDir, cacheRoot)) {
          let st = null;
          try { st = fsOps.lstatSync(oldDir); } catch { st = null; }
          if (st && st.isDirectory()) {
            if (!fsOps.existsSync(newDir)) {
              try {
                fsOps.renameSync(oldDir, newDir);
                cache = "moved";
              } catch { /* fall through to purge */ }
            }
            if (cache !== "moved") {
              try {
                if (fsOps !== fs && typeof fsOps.rmSync === "function") fsOps.rmSync(oldDir, { recursive: true, force: true });
                else rmWithRetrySync(oldDir, { recursive: true, force: true });
              } catch { /* ignore */ }
              cache = fsOps.existsSync(oldDir) ? "failed" : "purged";
            }
          }
        }
      }
      migrations.push({ from: rawId, to: nextId, cache });
    }
  }
  return { changed: migrations.length > 0, migrations };
}

function expandIncludeGlob(rawTarget, platform = process.platform) {
  const dir = path.dirname(rawTarget);
  const pat = path.basename(rawTarget);
  if (!dir || dir.includes("*") || dir.includes("?")) return [];
  const re = new RegExp(`^${pat.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, platform === "win32" ? "i" : "");
  try {
    return fs.readdirSync(dir, { withFileTypes: true })
      .filter((ent) => ent.isFile() && (pat.startsWith(".") || !ent.name.startsWith(".")) && re.test(ent.name))
      .map((ent) => path.join(dir, ent.name))
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

/** Parse concrete Host aliases from ~/.ssh/config and Include files (including UTF-8 BOM and single-level glob Includes). */
export function parseSshConfigHosts(configPath = path.join(os.homedir(), ".ssh", "config"), { homeDir = os.homedir(), platform = process.platform } = {}) {
  const hosts = new Set();
  const visited = new Set();
  const visit = (filePath, depth = 0) => {
    if (depth > 2 || !filePath) return;
    const resolved = path.resolve(expandHome(filePath, homeDir));
    const seenKey = pathKey(resolved, platform);
    if (visited.has(seenKey)) return;
    visited.add(seenKey);
    let raw = "";
    try {
      raw = stripBom(fs.readFileSync(resolved, "utf8"));
    } catch {
      return;
    }
    const baseDir = path.dirname(resolved);
    for (const line of splitLines(raw)) {
      const noComment = line.replace(/#.*$/, "").trim();
      if (!noComment) continue;
      const inc = /^Include\s+(.+)$/i.exec(noComment);
      if (inc) {
        for (const rawTok of splitShellArgs(inc[1].trim())) {
          const token = rawTok.replace(/^["']|["']$/g, "");
          if (!token) continue;
          const expanded = expandHome(token, homeDir);
          const nextPath = path.isAbsolute(expanded) ? expanded : path.resolve(baseDir, expanded);
          if (nextPath.includes("*") || nextPath.includes("?")) {
            for (const matched of expandIncludeGlob(nextPath, platform)) visit(matched, depth + 1);
          } else {
            visit(nextPath, depth + 1);
          }
        }
        continue;
      }
      const match = /^Host\s+(.+)$/i.exec(noComment);
      if (!match) continue;
      for (const token of match[1].trim().split(/\s+/)) {
        if (!token || token.startsWith("!") || token.includes("*") || token.includes("?")) continue;
        const valid = validateSshHost(token);
        if (valid) hosts.add(valid);
      }
    }
  };
  visit(configPath, 0);
  return [...hosts].sort((a, b) => a.localeCompare(b));
}

/** Return the local cache root directory for remote SSH agent mirrors. */
export function remoteCacheRoot(opts = {}) {
  return path.join(agentDeckHomeDir(opts), "remote-cache");
}

/** Return the local cache directory for a specific remote host ID. */
export function remoteHostCacheDir(hostId, opts = {}) {
  const cleanId = normalizeRemoteHostId(hostId);
  if (!cleanId) return "";
  return path.join(remoteCacheRoot(opts), cleanId);
}

/** Return JSONL mirror roots (`[dir, agent, entry]`) for enabled remote hosts. */
export function remoteHostRoots(settings, opts = {}) {
  const out = [];
  for (const entry of listRemoteHosts(settings)) {
    if (!entry.enabled) continue;
    const base = remoteHostCacheDir(entry.id, opts);
    if (!base || !isRemoteCacheSourceMatched(entry, base)) continue;
    for (const spec of REMOTE_AGENT_SPECS) {
      if (!entry.agents.includes(spec.id)) continue;
      for (const [dir, agent] of spec.localRoots(base)) out.push([dir, agent, entry]);
    }
  }
  return out;
}

/** Return cached remote Codex directories (`~/.agent-deck/remote-cache/<host>/codex`) for enabled hosts. */
export function remoteCodexDirs(settings, opts = {}) {
  const out = [];
  for (const entry of listRemoteHosts(settings)) {
    if (!entry.enabled || !entry.agents.includes("codex")) continue;
    const base = remoteHostCacheDir(entry.id, opts);
    if (base && isRemoteCacheSourceMatched(entry, base)) out.push(path.join(base, "codex"));
  }
  return out;
}

/** Remove a remote host's local mirror cache directory safely (with Windows lock retries). */
export function purgeRemoteHostCache(hostId, opts = {}) {
  const target = remoteHostCacheDir(hostId, opts);
  const root = remoteCacheRoot(opts);
  if (!target || !isPathInsideDir(target, root)) return false;
  try {
    rmWithRetrySync(target);
    return true;
  } catch {
    return false;
  }
}

/** Purge a remote host's mirror cache and confirm its directory no longer exists. */
export function ensureRemoteHostCachePurged(hostId, opts = {}) {
  const dir = remoteHostCacheDir(hostId, opts);
  if (!dir) return false;
  const ok = purgeRemoteHostCache(hostId, opts);
  return Boolean(ok && !fs.existsSync(dir));
}

/** Return SQLite mirror DB paths (`[dbPath, agent, entry]`) for enabled remote hosts. */
export function remoteHostDatabases(settings, opts = {}) {
  const out = [];
  for (const entry of listRemoteHosts(settings)) {
    if (!entry.enabled) continue;
    const base = remoteHostCacheDir(entry.id, opts);
    if (!base || !isRemoteCacheSourceMatched(entry, base)) continue;
    for (const spec of REMOTE_AGENT_SPECS) {
      if (!entry.agents.includes(spec.id)) continue;
      for (const [db, agent] of spec.localDbs(base)) out.push([db, agent, entry]);
    }
  }
  return out;
}

/** Return cached remote Gemini CLI base directories for enabled hosts. */
export function remoteGeminiDirs(settings, opts = {}) {
  const out = [];
  for (const entry of listRemoteHosts(settings)) {
    if (!entry.enabled || !entry.agents.includes("gemini")) continue;
    const base = remoteHostCacheDir(entry.id, opts);
    if (base && isRemoteCacheSourceMatched(entry, base)) out.push(path.join(base, "gemini"));
  }
  return out;
}

/** Return cached remote Kimi dir pairs (`[codeDir, cliDir]`) per enabled host. */
export function remoteKimiCodeDirGroups(settings, opts = {}) {
  const out = [];
  for (const entry of listRemoteHosts(settings)) {
    if (!entry.enabled || !entry.agents.includes("kimicode")) continue;
    const base = remoteHostCacheDir(entry.id, opts);
    if (base && isRemoteCacheSourceMatched(entry, base)) out.push([path.join(base, "kimicode", "code"), path.join(base, "kimicode", "cli")]);
  }
  return out;
}

/** Resolve the remote host ID if `filePath` resides inside the remote cache root, else `""`. */
export function resolveRemoteHostForPath(filePath, settings = null, opts = {}) {
  const raw = String(filePath || "").trim();
  if (!raw) return "";
  const root = normPath(stripWinLongPrefix(remoteCacheRoot(opts), { uncStyle: "posix" })).replace(/\/+$/, "") + "/";
  const flat = normPath(stripWinLongPrefix(raw, { uncStyle: "posix" }));
  const caseFold = process.platform === "win32" || /^[a-z]:\//i.test(flat);
  const prefixMatches = caseFold
    ? flat.toLowerCase().startsWith(root.toLowerCase())
    : flat.startsWith(root);
  if (!prefixMatches) return "";
  const rest = flat.slice(root.length);
  const seg = rest.split("/")[0] || "";
  const cleanId = normalizeRemoteHostId(seg);
  if (!cleanId) return "";
  const configured = listRemoteHosts(settings).find((h) => h.id === cleanId);
  return configured ? configured.id : cleanId;
}

/** Resolve human-readable display label for a remote host ID. */
export function remoteHostLabel(hostId, settings = null) {
  const clean = normalizeRemoteHostId(hostId);
  if (!clean) return "";
  const hit = listRemoteHosts(settings).find((h) => h.id === clean);
  return hit?.label || hit?.host || clean;
}

/** Match an item/session/row against a host filter (`null`/`"all"` = all, `""`/`"local"` = local only, else exact `hostId`). */
export function matchesHostFilter(item, filter) {
  if (filter === null || filter === undefined || filter === "all") return true;
  const rh = item?.remoteHost || "";
  if (filter === "" || filter === "local") return !rh;
  return rh === filter;
}

/** Collect deduplicated remote host IDs from configured settings and observed data items. */
export function collectHostChoices(settings, items = []) {
  const seen = new Set();
  const out = [];
  for (const h of listRemoteHosts(settings)) {
    if (!seen.has(h.id)) {
      seen.add(h.id);
      out.push(h.id);
    }
  }
  for (const item of items || []) {
    const id = item?.remoteHost;
    if (id && !seen.has(id)) {
      seen.add(id);
      out.push(id);
    }
  }
  return out;
}

/** Format a project label with `<Host>:` prefix when backed by a remote host. */
export function formatHostProjectLabel(hostId, projectName, settings = null) {
  const base = String(projectName || "");
  if (!hostId) return base;
  const prefix = remoteHostLabel(hostId, settings);
  return prefix && base ? `${prefix}:${base}` : (prefix || base);
}

function inspectDirPresence(dir) {
  try {
    return fs.readdirSync(dir).length > 0 ? { state: "non-empty", code: "" } : { state: "empty", code: "" };
  } catch (err) {
    return err?.code === "ENOENT"
      ? { state: "missing", code: "ENOENT" }
      : { state: "unreadable", code: String(err?.code || "ERR") };
  }
}

/** Return false when `baseDir/.sync-manifest.json` records a different SSH source signature than `entry`. */
export function isRemoteCacheSourceMatched(entry, baseDir) {
  if (!entry || !baseDir) return false;
  const manifestFile = path.join(baseDir, ".sync-manifest.json");
  let raw = "";
  try {
    raw = fs.readFileSync(manifestFile, "utf8");
  } catch (err) {
    if (err?.code !== "ENOENT") return false;
    const { state } = inspectDirPresence(baseDir);
    return state === "missing" || state === "empty";
  }
  try {
    const parsed = JSON.parse(raw);
    const saved = typeof parsed?.source === "string" ? parsed.source : "";
    if (!saved) return false;
    return saved === remoteHostSourceSignature(entry);
  } catch {
    return false;
  }
}

const CASE_INSENSITIVE_CACHE = new Map();

/** Detect whether the filesystem backing `dir` folds filename case (Windows, default macOS APFS/HFS+, etc.). */
export function isCaseInsensitiveDir(dir, platform = process.platform) {
  if (platform === "win32") return true;
  let probeDir = dir ? path.resolve(dir) : os.tmpdir();
  let st = null;
  while (probeDir) {
    try {
      st = fs.statSync(probeDir);
      if (st.isDirectory()) break;
    } catch { /* walk up */ }
    const parent = path.dirname(probeDir);
    if (parent === probeDir) break;
    probeDir = parent;
  }
  if (!st || !st.isDirectory()) return platform === "darwin";
  const cacheKey = `${st.dev}:${probeDir}`;
  if (CASE_INSENSITIVE_CACHE.has(cacheKey)) return CASE_INSENSITIVE_CACHE.get(cacheKey);
  const rand = crypto.randomBytes(4).toString("hex");
  const lower = path.join(probeDir, `.ad-case-${process.pid}-${rand}-a`);
  const upper = path.join(probeDir, `.ad-case-${process.pid}-${rand}-A`);
  let result = platform === "darwin";
  let created = false;
  try {
    fs.writeFileSync(lower, "");
    created = true;
    const stL = fs.lstatSync(lower);
    let stU = null;
    try { stU = fs.lstatSync(upper); } catch { stU = null; }
    result = Boolean(stU && stL.dev === stU.dev && stL.ino === stU.ino);
    if (CASE_INSENSITIVE_CACHE.size >= 64) CASE_INSENSITIVE_CACHE.clear();
    CASE_INSENSITIVE_CACHE.set(cacheKey, result);
  } catch {
    result = platform === "darwin";
  } finally {
    if (created) {
      try { fs.unlinkSync(lower); } catch { /* ignore */ }
    }
  }
  return result;
}

export function splitManifestKey(key, validAgents = REMOTE_AGENT_SET) {
  const sep = key.indexOf(":");
  if (sep <= 0) return null;
  const agent = key.slice(0, sep);
  const relPath = key.slice(sep + 1);
  if (!validAgents.has(agent) || !isSafeRelPath(relPath)) return null;
  return { agent, relPath };
}

export function normalizeFileCursor(raw) {
  if (Number.isInteger(raw) && raw >= 0) return { remoteOffset: raw, localSize: raw };
  if (raw && typeof raw === "object") {
    const remoteOffset = Number(raw.remoteOffset);
    const localSize = Number(raw.localSize);
    if (Number.isInteger(remoteOffset) && remoteOffset >= 0 && Number.isInteger(localSize) && localSize >= 0) {
      return { remoteOffset, localSize };
    }
  }
  return null;
}

export function winSafeRelParts(relPath, platform = process.platform) {
  const parts = String(relPath || "").split("/");
  if (platform !== "win32") return parts;
  return parts.map((seg) => sanitizeWinPathSegment(seg));
}

export function defaultLocalRel(relPath, platform = process.platform) {
  return winSafeRelParts(relPath, platform).join("/");
}

export function mirrorKeyNorm(agent, localRel, caseInsensitive = false, unicodeNormalize = false) {
  let full = `${agent}/${localRel}`;
  if (unicodeNormalize) full = full.normalize("NFD");
  if (caseInsensitive) full = full.toLowerCase();
  if (unicodeNormalize && caseInsensitive) full = full.normalize("NFD");
  return full;
}

export function resolveSavedMirrorRel(manifest, key, relPath, platform = process.platform) {
  const saved = manifest.localPaths?.[key];
  if (typeof saved === "string" && isSafeRelPath(saved)) return saved;
  return defaultLocalRel(relPath, platform);
}

export function emptyRejected() {
  return { files: {}, stamps: {}, sqlite: {} };
}

export function normalizeRejectedMap(raw) {
  const out = emptyRejected();
  if (!raw || typeof raw !== "object") return out;
  for (const [bucketName, validAgents, isFile] of [
    ["files", REMOTE_AGENT_SET, true],
    ["stamps", REMOTE_AGENT_SET, false],
    ["sqlite", REMOTE_SQLITE_AGENTS, false],
  ]) {
    const src = raw[bucketName];
    if (!src || typeof src !== "object") continue;
    for (const [k, rawRec] of Object.entries(src)) {
      if (!splitManifestKey(k, validAgents)) continue;
      if (!rawRec || typeof rawRec !== "object") continue;
      let val = null;
      if (isFile) {
        const n = Number(rawRec.value);
        if (!Number.isInteger(n) || n < 0 || n > Number.MAX_SAFE_INTEGER) continue;
        val = n;
      } else {
        const s = String(rawRec.value || "").replace(/[\t\r\n]/g, "").trim();
        if (!s) continue;
        val = s;
      }
      const attempts = Math.max(1, Math.round(Number(rawRec.attempts) || 1));
      const nextRetryRaw = Number(rawRec.nextRetryAt);
      const nextRetryAt = Number.isFinite(nextRetryRaw) && nextRetryRaw >= 0 ? nextRetryRaw : 0;
      const err = typeof rawRec.error === "string" && rawRec.error.trim()
        ? rawRec.error.trim().slice(0, 160)
        : "";
      out[bucketName][k] = {
        value: val,
        attempts,
        nextRetryAt,
        ...(err ? { error: err } : {}),
      };
    }
  }
  return out;
}

export function hasRejectedEntries(rejected) {
  if (!rejected || typeof rejected !== "object") return false;
  return ["files", "stamps", "sqlite"].some((b) => Object.keys(rejected[b] || {}).length > 0);
}

/** Pick the single oldest due rejected entry across active agents for independent retry. */
export function selectDueRejectedKey(rejected, activeAgents, now, { skipRetry = false } = {}) {
  if (skipRetry || !rejected || typeof rejected !== "object") return null;
  let best = null;
  for (const [bucketName, validAgents] of [
    ["files", REMOTE_AGENT_SET],
    ["stamps", REMOTE_AGENT_SET],
    ["sqlite", REMOTE_SQLITE_AGENTS],
  ]) {
    const bucket = rejected[bucketName];
    if (!bucket || typeof bucket !== "object") continue;
    for (const [key, rec] of Object.entries(bucket)) {
      const parts = splitManifestKey(key, validAgents);
      if (!parts || (activeAgents && !activeAgents.has(parts.agent))) continue;
      if (!rec || Number(rec.nextRetryAt || 0) > now) continue;
      const retryAt = Number(rec.nextRetryAt || 0);
      const rank = `${bucketName}:${key}`;
      if (!best || retryAt < best.retryAt || (retryAt === best.retryAt && rank < best.rank)) {
        best = { bucket: bucketName, key, agent: parts.agent, rec, retryAt, rank };
      }
    }
  }
  return best ? { bucket: best.bucket, key: best.key, agent: best.agent, rec: best.rec } : null;
}

/** Overlay persisted `rejected` skips + current-run `sessionSkip` onto the wire manifest, unmasking at most `dueRetry`. */
export function buildWireManifestWithRejected(manifest, sessionSkip, dueRetry = null) {
  const wireManifest = {
    files: { ...(manifest?.files || {}) },
    stamps: { ...(manifest?.stamps || {}) },
    sqlite: { ...(manifest?.sqlite || {}) },
  };
  const skippedFiles = new Map();
  for (const bucketName of ["files", "stamps", "sqlite"]) {
    const pers = manifest?.rejected?.[bucketName];
    if (pers && typeof pers === "object") {
      for (const [k, rec] of Object.entries(pers)) {
        if (dueRetry && dueRetry.bucket === bucketName && dueRetry.key === k) continue;
        wireManifest[bucketName][k] = rec.value;
        if (bucketName === "files") skippedFiles.set(k, rec.value);
      }
    }
    const sess = sessionSkip?.[bucketName];
    if (sess && typeof sess === "object") {
      for (const [k, val] of Object.entries(sess)) {
        wireManifest[bucketName][k] = val;
        if (bucketName === "files") skippedFiles.set(k, val);
      }
    }
  }
  return { wireManifest, skippedFiles };
}

export function recordRejectedUpdates(manifest, sessionSkip, appliedRejected, now) {
  let newlyRejected = 0;
  let dirty = false;
  manifest.rejected ||= emptyRejected();
  for (const bucketName of ["files", "stamps", "sqlite"]) {
    for (const [k, info] of Object.entries(appliedRejected?.[bucketName] || {})) {
      if (sessionSkip[bucketName][k] !== info.value) {
        sessionSkip[bucketName][k] = info.value;
        newlyRejected += 1;
      }
      const prevRec = manifest.rejected[bucketName][k];
      if (info.keepBackoff && prevRec) {
        manifest.rejected[bucketName][k] = { ...prevRec, value: info.value };
      } else {
        const attempts = (prevRec?.attempts || 0) + 1;
        const step = REJECTED_RETRY_STEPS_MS[Math.min(attempts - 1, REJECTED_RETRY_STEPS_MS.length - 1)];
        manifest.rejected[bucketName][k] = {
          value: info.value,
          attempts,
          nextRetryAt: now + step,
          ...(info.error ? { error: info.error.slice(0, 160) } : {}),
        };
      }
      dirty = true;
    }
  }
  return { newlyRejected, dirty };
}

export function bumpRejectedBackoff(manifest, dueRetry, now) {
  if (!dueRetry || !manifest?.rejected?.[dueRetry.bucket]?.[dueRetry.key]) return false;
  const prevRec = manifest.rejected[dueRetry.bucket][dueRetry.key];
  const attempts = (prevRec.attempts || 0) + 1;
  const step = REJECTED_RETRY_STEPS_MS[Math.min(attempts - 1, REJECTED_RETRY_STEPS_MS.length - 1)];
  manifest.rejected[dueRetry.bucket][dueRetry.key] = { ...prevRec, attempts, nextRetryAt: now + step };
  return true;
}

export function markPendingRejectedAgents(manifest, activeAgentSet, failedAgents, allErrors) {
  for (const [bucketName, validAgents] of [
    ["files", REMOTE_AGENT_SET],
    ["stamps", REMOTE_AGENT_SET],
    ["sqlite", REMOTE_SQLITE_AGENTS],
  ]) {
    for (const [k, rec] of Object.entries(manifest.rejected?.[bucketName] || {})) {
      const parts = splitManifestKey(k, validAgents);
      if (!parts || !activeAgentSet.has(parts.agent)) continue;
      failedAgents.add(parts.agent);
      if (!allErrors.length) {
        allErrors.push(rec?.error || `Deferred retry for previously rejected remote file ${k}`);
      }
    }
  }
}

export function prioritizeDeferredHosts(hosts, stateMap) {
  return hosts
    .map((h, i) => ({ h, i, deferredAt: Number(stateMap?.get?.(h.id)?.deferredAt) || 0 }))
    .sort((a, b) => {
      const ad = a.deferredAt > 0 ? 0 : 1;
      const bd = b.deferredAt > 0 ? 0 : 1;
      if (ad !== bd) return ad - bd;
      if (a.deferredAt !== b.deferredAt) return a.deferredAt - b.deferredAt;
      return a.i - b.i;
    })
    .map((x) => x.h);
}

export function resolveRemoteHostSyncOutcome({
  entry, agents, onlyAgent, prevState, sourceChanged, manifest, failedAgents, hasUnattributedError, allErrors, now,
}) {
  const enabledAgents = Array.isArray(entry?.agents) ? entry.agents : agents;
  const activeSet = new Set(agents);
  const basePrev = sourceChanged ? null : prevState;
  const runFailed = new Set(failedAgents);
  const runErrors = [...allErrors];
  markPendingRejectedAgents(manifest, activeSet, runFailed, runErrors);
  if (hasUnattributedError) for (const ag of agents) runFailed.add(ag);
  const outsideSet = new Set(enabledAgents.filter((ag) => !activeSet.has(ag)));
  const carryFailed = new Set((Array.isArray(basePrev?.failedAgents) ? basePrev.failedAgents : []).filter((ag) => outsideSet.has(ag)));
  const carryErrors = [];
  if (outsideSet.size) markPendingRejectedAgents(manifest, outsideSet, carryFailed, carryErrors);
  const allFailed = new Set([...runFailed, ...carryFailed]);
  const failedList = enabledAgents.filter((ag) => allFailed.has(ag));
  const runFailedList = agents.filter((ag) => runFailed.has(ag));
  const runSucceeded = agents.filter((ag) => !runFailed.has(ag));
  const nextAgentSyncAt = { ...(basePrev?.agentSyncAt || {}) };
  for (const ag of runSucceeded) nextAgentSyncAt[ag] = now;
  for (const ag of failedList) delete nextAgentSyncAt[ag];
  return {
    offline: runFailedList.length > 0 && runSucceeded.length === 0,
    failedList,
    nextAgentSyncAt,
    lastError: runErrors[0] || (carryFailed.size ? (carryErrors[0] || basePrev?.lastError || `Pending remote sync failure for ${[...carryFailed].join(", ")}`) : ""),
    nextFullSyncAt: !onlyAgent && failedList.length === 0 ? now : (basePrev?.lastFullSyncAt || 0),
  };
}

function sliceSafeUtf16(str, maxLen) {
  if (maxLen <= 0) return "";
  if (str.length <= maxLen) return str;
  const code = str.charCodeAt(maxLen - 1);
  return code >= 0xd800 && code <= 0xdbff ? str.slice(0, maxLen - 1) : str.slice(0, maxLen);
}

function disambiguateSegment(seg, seed, isFilename, attempt, maxSegLen = Infinity) {
  const hash = crypto.createHash("sha256").update(seed).digest("hex").slice(0, 8);
  const tag = attempt > 0 ? `__${hash}_${attempt}` : `__${hash}`;
  if (maxSegLen < tag.length) return "";
  if (isFilename) {
    const m = /^(.*?)(\.jsonl(?:\.zstd|\.zst)?|\.[^./]+)$/i.exec(seg);
    if (m) {
      const stem = m[1] || "file";
      const ext = m[2];
      if (stem.length + tag.length + ext.length <= maxSegLen) return `${stem}${tag}${ext}`;
      return tag.length + ext.length <= maxSegLen ? `${sliceSafeUtf16(stem, maxSegLen - tag.length - ext.length)}${tag}${ext}` : "";
    }
  }
  return seg.length + tag.length <= maxSegLen ? `${seg}${tag}` : `${sliceSafeUtf16(seg, maxSegLen - tag.length)}${tag}`;
}

function registerUsedTarget(usedTargets, agent, localRel, key, relPath, caseInsensitive, unicodeNormalize = false) {
  const parts = String(localRel || "").split("/");
  const rawParts = String(relPath || "").split("/");
  usedTargets.files.set(mirrorKeyNorm(agent, localRel, caseInsensitive, unicodeNormalize), { key, relPath });
  for (let i = 0; i < parts.length - 1; i += 1) {
    const dirNorm = mirrorKeyNorm(agent, parts.slice(0, i + 1).join("/"), caseInsensitive, unicodeNormalize);
    const rawPrefix = rawParts.slice(0, i + 1).join("/");
    let entry = usedTargets.dirs.get(dirNorm);
    if (!entry) {
      entry = { keys: new Set(), rawPrefix, first: { key, relPath } };
      usedTargets.dirs.set(dirNorm, entry);
    }
    entry.keys.add(key);
  }
}

function findTargetConflict(usedTargets, agent, localParts, rawParts, key, caseInsensitive, unicodeNormalize = false) {
  for (let i = 0; i < localParts.length - 1; i += 1) {
    const dirNorm = mirrorKeyNorm(agent, localParts.slice(0, i + 1).join("/"), caseInsensitive, unicodeNormalize);
    const owner = usedTargets.files.get(dirNorm);
    if (owner && owner.key !== key) return { owner, conflictIdx: i };
    const dirOwner = usedTargets.dirs.get(dirNorm);
    const rawPrefix = rawParts.slice(0, i + 1).join("/");
    if (dirOwner && dirOwner.rawPrefix !== rawPrefix && (dirOwner.keys.size > 1 || !dirOwner.keys.has(key))) {
      return { owner: dirOwner.first, conflictIdx: i };
    }
  }
  const fullNorm = mirrorKeyNorm(agent, localParts.join("/"), caseInsensitive, unicodeNormalize);
  const fileOwner = usedTargets.files.get(fullNorm);
  if (fileOwner && fileOwner.key !== key) return { owner: fileOwner, conflictIdx: localParts.length - 1 };
  const dirOwner = usedTargets.dirs.get(fullNorm);
  if (dirOwner && (dirOwner.keys.size > 1 || !dirOwner.keys.has(key))) {
    return { owner: dirOwner.first, conflictIdx: localParts.length - 1 };
  }
  return null;
}

export function buildUsedTargetMap(
  manifest,
  platform = process.platform,
  caseInsensitive = platform === "win32",
  unicodeNormalize = platform === "darwin",
) {
  const usedTargets = { files: new Map(), dirs: new Map() };
  const buckets = [
    [manifest.files, REMOTE_AGENT_SET],
    [manifest.stamps, REMOTE_AGENT_SET],
    [manifest.sqlite, REMOTE_SQLITE_AGENTS],
  ];
  for (const [bucket, validAgents] of buckets) {
    for (const key of Object.keys(bucket || {})) {
      const parts = splitManifestKey(key, validAgents);
      if (!parts) continue;
      const localRel = resolveSavedMirrorRel(manifest, key, parts.relPath, platform);
      registerUsedTarget(usedTargets, parts.agent, localRel, key, parts.relPath, caseInsensitive, unicodeNormalize);
    }
  }
  return usedTargets;
}

export function resolveMirrorRelPath(
  manifest,
  usedTargets,
  agent,
  relPath,
  platform = process.platform,
  caseInsensitive = platform === "win32",
  unicodeNormalize = platform === "darwin",
) {
  const key = `${agent}:${relPath}`;
  const rawParts = relPath.split("/");
  const saved = manifest.localPaths?.[key];
  if (typeof saved === "string" && isSafeRelPath(saved)) {
    const savedParts = saved.split("/");
    if (!findTargetConflict(usedTargets, agent, savedParts, rawParts, key, caseInsensitive, unicodeNormalize)) {
      registerUsedTarget(usedTargets, agent, saved, key, relPath, caseInsensitive, unicodeNormalize);
      return saved;
    }
  }

  const baseParts = winSafeRelParts(relPath, platform);
  const curParts = [...baseParts];
  let conflict = findTargetConflict(usedTargets, agent, curParts, rawParts, key, caseInsensitive, unicodeNormalize);
  if (!conflict) {
    const candidate = curParts.join("/");
    if (candidate !== relPath) manifest.localPaths[key] = candidate;
    else delete manifest.localPaths[key];
    registerUsedTarget(usedTargets, agent, candidate, key, relPath, caseInsensitive, unicodeNormalize);
    return candidate;
  }

  for (let pass = 0; pass < curParts.length && conflict; pass += 1) {
    const ownerParts = String(conflict.owner?.relPath || "").split("/");
    let diffIdx = conflict.conflictIdx;
    const searchLimit = Math.min(rawParts.length, ownerParts.length, conflict.conflictIdx + 1);
    for (let i = 0; i < searchLimit; i += 1) {
      if (rawParts[i] !== ownerParts[i]) {
        diffIdx = i;
        break;
      }
    }
    const isFilename = diffIdx === curParts.length - 1;
    const seed = isFilename ? key : `${agent}:${rawParts.slice(0, diffIdx + 1).join("/")}`;
    const origSeg = curParts[diffIdx];
    const otherLen = curParts.reduce((sum, p, i) => sum + (i === diffIdx ? 0 : p.length), 0) + (curParts.length - 1);
    const maxSegLen = MAX_SAFE_REL_LEN - otherLen;
    let resolvedSeg = "";
    for (let attempt = 0; attempt < 16; attempt++) {
      const nextParts = [...curParts];
      nextParts[diffIdx] = disambiguateSegment(origSeg, seed, isFilename, attempt, maxSegLen);
      const nextRel = nextParts.join("/");
      if (!isSafeRelPath(nextRel)) continue;
      const nextConflict = findTargetConflict(usedTargets, agent, nextParts, rawParts, key, caseInsensitive, unicodeNormalize);
      if (!nextConflict || nextConflict.conflictIdx > diffIdx) {
        resolvedSeg = nextParts[diffIdx];
        conflict = nextConflict;
        break;
      }
    }
    if (!resolvedSeg) return "";
    curParts[diffIdx] = resolvedSeg;
  }
  if (conflict) return "";

  const nextRel = curParts.join("/");
  manifest.localPaths[key] = nextRel;
  registerUsedTarget(usedTargets, agent, nextRel, key, relPath, caseInsensitive, unicodeNormalize);
  return nextRel;
}

export function readSyncManifest(manifestFile, hostDir = "", { platform = process.platform, expectedSource = "", caseInsensitive, unicodeNormalize } = {}) {
  let manifest = { source: expectedSource, files: {}, stamps: {}, sqlite: {}, localPaths: {}, rejected: emptyRejected() };
  let raw = null;
  try {
    raw = fs.readFileSync(manifestFile, "utf8");
  } catch (err) {
    if (err?.code === "EISDIR") return { manifest, sourceChanged: Boolean(expectedSource), verifyError: "" };
    if (err?.code !== "ENOENT") return { manifest, sourceChanged: false, verifyError: `Cannot verify remote sync manifest (${err?.code || "ERR"})` };
    if (!expectedSource || !hostDir) return { manifest, sourceChanged: false, verifyError: "" };
    const { state, code } = inspectDirPresence(hostDir);
    if (state === "unreadable") return { manifest, sourceChanged: false, verifyError: `Cannot verify remote mirror cache directory (${code})` };
    return { manifest, sourceChanged: state === "non-empty", verifyError: "" };
  }
  try {
    const parsed = JSON.parse(raw);
    const savedSource = typeof parsed?.source === "string" ? parsed.source : "";
    if (expectedSource && savedSource !== expectedSource) {
      return { manifest, sourceChanged: true };
    }
    if (typeof parsed?.version === "number" && parsed.version > REMOTE_MANIFEST_VERSION) {
      return {
        manifest: {
          source: expectedSource || savedSource,
          files: {},
          stamps: {},
          sqlite: {},
          localPaths: {},
          rejected: emptyRejected(),
        },
        sourceChanged: false,
        verifyError: "",
      };
    }
    const rawSqlite = parsed?.sqlite && typeof parsed.sqlite === "object" ? { ...parsed.sqlite } : {};
    if (typeof rawSqlite.opencode === "string") {
      rawSqlite["opencode:opencode.db"] = rawSqlite.opencode;
      delete rawSqlite.opencode;
    }
    const rawLocalPaths = parsed?.localPaths && typeof parsed.localPaths === "object" ? parsed.localPaths : {};
    const localPaths = {};
    for (const [k, v] of Object.entries(rawLocalPaths)) {
      if (typeof v === "string" && isSafeRelPath(v)) localPaths[k] = v;
    }
    manifest = {
      source: expectedSource || savedSource,
      files: parsed?.files && typeof parsed.files === "object" ? { ...parsed.files } : {},
      stamps: parsed?.stamps && typeof parsed.stamps === "object" ? { ...parsed.stamps } : {},
      sqlite: rawSqlite,
      localPaths,
      rejected: normalizeRejectedMap(parsed?.rejected),
    };
  } catch {
    return { manifest, sourceChanged: Boolean(expectedSource), verifyError: "" };
  }
  if (!hostDir) return { manifest, sourceChanged: false, verifyError: "" };

  const fold = typeof caseInsensitive === "boolean" ? caseInsensitive : isCaseInsensitiveDir(hostDir, platform);
  const normUnicode = typeof unicodeNormalize === "boolean" ? unicodeNormalize : platform === "darwin";
  const seenFiles = new Map();
  const seenDirs = new Map();
  const aliasedFiles = new Set();
  const aliasedDirs = new Set();
  const recordTarget = (bucket, key, agent, localRel, relPath) => {
    const norm = mirrorKeyNorm(agent, localRel, fold, normUnicode);
    const parts = localRel.split("/");
    const rawParts = String(relPath || "").split("/");
    const dirNorms = [];
    for (let i = 0; i < parts.length - 1; i += 1) {
      dirNorms.push([
        mirrorKeyNorm(agent, parts.slice(0, i + 1).join("/"), fold, normUnicode),
        rawParts.slice(0, i + 1).join("/"),
      ]);
    }

    let conflicted = aliasedFiles.has(norm) || aliasedDirs.has(norm);
    const prevFile = seenFiles.get(norm);
    if (prevFile) {
      aliasedFiles.add(norm);
      delete prevFile.bucket[prevFile.key];
      seenFiles.delete(norm);
      conflicted = true;
    }
    const prevDirs = seenDirs.get(norm);
    if (prevDirs) {
      aliasedDirs.add(norm);
      aliasedFiles.add(norm);
      for (const prev of prevDirs.entries) delete prev.bucket[prev.key];
      seenDirs.delete(norm);
      conflicted = true;
    }
    for (const [dirNorm, rawPrefix] of dirNorms) {
      if (aliasedFiles.has(dirNorm) || aliasedDirs.has(dirNorm)) {
        conflicted = true;
      }
      const blocker = seenFiles.get(dirNorm);
      if (blocker) {
        aliasedFiles.add(dirNorm);
        aliasedDirs.add(dirNorm);
        delete blocker.bucket[blocker.key];
        seenFiles.delete(dirNorm);
        conflicted = true;
      }
      const existingDir = seenDirs.get(dirNorm);
      if (existingDir && existingDir.rawPrefix !== rawPrefix) {
        aliasedDirs.add(dirNorm);
        for (const prev of existingDir.entries) delete prev.bucket[prev.key];
        seenDirs.delete(dirNorm);
        conflicted = true;
      }
    }
    if (conflicted) {
      delete bucket[key];
      return;
    }

    seenFiles.set(norm, { bucket, key });
    for (const [dirNorm, rawPrefix] of dirNorms) {
      let rec = seenDirs.get(dirNorm);
      if (!rec) {
        rec = { rawPrefix, entries: [] };
        seenDirs.set(dirNorm, rec);
      }
      rec.entries.push({ bucket, key });
    }
  };

  for (const [key, rawCursor] of Object.entries(manifest.files)) {
    const parts = splitManifestKey(key);
    const cursor = normalizeFileCursor(rawCursor);
    if (!parts || !cursor) { delete manifest.files[key]; continue; }
    const localRel = resolveSavedMirrorRel(manifest, key, parts.relPath, platform);
    const target = path.join(hostDir, parts.agent, ...localRel.split("/"));
    if (!isPathInsideDir(target, hostDir)) { delete manifest.files[key]; continue; }
    try {
      const st = fs.statSync(target);
      if (!st.isFile() || st.size !== cursor.localSize) { delete manifest.files[key]; continue; }
    } catch {
      delete manifest.files[key];
      continue;
    }
    recordTarget(manifest.files, key, parts.agent, localRel, parts.relPath);
  }
  for (const bucketName of ["stamps", "sqlite"]) {
    const valid = bucketName === "sqlite" ? REMOTE_SQLITE_AGENTS : REMOTE_AGENT_SET;
    const bucket = manifest[bucketName];
    for (const key of Object.keys(bucket)) {
      const parts = splitManifestKey(key, valid);
      if (!parts) { delete bucket[key]; continue; }
      const localRel = resolveSavedMirrorRel(manifest, key, parts.relPath, platform);
      const target = path.join(hostDir, parts.agent, ...localRel.split("/"));
      let isFile = false;
      try { isFile = isPathInsideDir(target, hostDir) && fs.statSync(target).isFile(); } catch { isFile = false; }
      if (!isFile) { delete bucket[key]; continue; }
      recordTarget(bucket, key, parts.agent, localRel, parts.relPath);
    }
  }
  for (const key of Object.keys(manifest.localPaths)) {
    if (!(key in manifest.files) && !(key in manifest.stamps) && !(key in manifest.sqlite)) {
      delete manifest.localPaths[key];
    }
  }
  for (const [key, rec] of Object.entries(manifest.rejected.files)) {
    if (normalizeFileCursor(manifest.files[key])?.remoteOffset === rec.value) {
      delete manifest.rejected.files[key];
    }
  }
  for (const bucketName of ["stamps", "sqlite"]) {
    for (const [key, rec] of Object.entries(manifest.rejected[bucketName])) {
      if (manifest[bucketName][key] === rec.value) {
        delete manifest.rejected[bucketName][key];
      }
    }
  }
  return { manifest, sourceChanged: false, verifyError: "" };
}

export function serializeManifestInput(manifest) {
  const lines = [];
  for (const [key, rawCursor] of Object.entries(manifest.files || {})) {
    const parts = splitManifestKey(key);
    const cursor = normalizeFileCursor(rawCursor);
    if (!parts || !cursor) continue;
    lines.push(`J\t${parts.agent}\t${parts.relPath}\t${cursor.remoteOffset}`);
  }
  for (const [key, stamp] of Object.entries(manifest.stamps || {})) {
    const parts = splitManifestKey(key);
    if (!parts || !stamp) continue;
    lines.push(`W\t${parts.agent}\t${parts.relPath}\t${String(stamp).replace(/[\t\r\n]/g, "")}`);
  }
  for (const [key, stamp] of Object.entries(manifest.sqlite || {})) {
    const parts = splitManifestKey(key, REMOTE_SQLITE_AGENTS);
    if (!parts || !stamp) continue;
    lines.push(`S\t${parts.agent}\t${parts.relPath}\t${String(stamp).replace(/[\t\r\n]/g, "")}`);
  }
  return lines.join("\n") + (lines.length ? "\n" : "");
}

export function serializeManifestForDisk(manifest) {
  const out = {
    version: REMOTE_MANIFEST_VERSION,
    ...(manifest.source ? { source: manifest.source } : {}),
    files: manifest.files || {},
    stamps: manifest.stamps || {},
    sqlite: manifest.sqlite || {},
  };
  if (manifest.localPaths && Object.keys(manifest.localPaths).length) {
    out.localPaths = manifest.localPaths;
  }
  if (hasRejectedEntries(manifest.rejected)) {
    out.rejected = manifest.rejected;
  }
  return JSON.stringify(out);
}
