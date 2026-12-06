// Pure configuration, path/cache resolution, and unified host filter helpers
// for read-only SSH remote agent tracking.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AGENTS } from "./constants.js";
import { agentDeckHomeDir, expandHome, isPathInsideDir, normPath, pathKey, rmWithRetrySync, splitLines, splitShellArgs, stripBom, stripWinLongPrefix } from "./platform.js";

const REMOTE_HOST_ID_RE = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const UNSAFE_SSH_HOST_RE = /[\s;&|`$'"\\<>(){}[\]*?!~]/;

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
  if (!s || s.length > 512) return false;
  if (hasControlChar(s) || s.includes("\\")) return false;
  if (s.startsWith("/") || /^[a-zA-Z]:/.test(s)) return false;
  const parts = s.split("/");
  return parts.every((seg) => seg && seg !== "." && seg !== "..");
}

/** Validate a remote host ID used as a local cache directory name. */
export function normalizeRemoteHostId(raw) {
  const id = String(raw || "").trim().toLowerCase();
  if (!id || id === "all" || id === "local" || id.includes("..")) return "";
  return REMOTE_HOST_ID_RE.test(id) ? id : "";
}

/** Suggest a valid remote host ID from a free-form host alias or label. */
export function suggestRemoteHostId(raw) {
  const clean = String(raw || "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, "-")
    .replace(/\.{2,}/g, ".")
    .replace(/^[._-]+|[._-]+$/g, "")
    .slice(0, 32);
  return normalizeRemoteHostId(clean);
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
  const id = normalizeRemoteHostId(raw.id) || suggestRemoteHostId(host);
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
    if (!base) continue;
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
    if (base) out.push(path.join(base, "codex"));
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

/** Return SQLite mirror DB paths (`[dbPath, agent, entry]`) for enabled remote hosts. */
export function remoteHostDatabases(settings, opts = {}) {
  const out = [];
  for (const entry of listRemoteHosts(settings)) {
    if (!entry.enabled) continue;
    const base = remoteHostCacheDir(entry.id, opts);
    if (!base) continue;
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
    if (base) out.push(path.join(base, "gemini"));
  }
  return out;
}

/** Return cached remote Kimi dir pairs (`[codeDir, cliDir]`) per enabled host. */
export function remoteKimiCodeDirGroups(settings, opts = {}) {
  const out = [];
  for (const entry of listRemoteHosts(settings)) {
    if (!entry.enabled || !entry.agents.includes("kimicode")) continue;
    const base = remoteHostCacheDir(entry.id, opts);
    if (base) out.push([path.join(base, "kimicode", "code"), path.join(base, "kimicode", "cli")]);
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
