// Local mirror cache directory resolution, source verification, and purge helpers
// for read-only SSH remote agent tracking.

import fs from "node:fs";
import path from "node:path";
import { isPathInsideDir, normPath, rmWithRetrySync, stripWinLongPrefix } from "../infra/platform.js";
import {
  REMOTE_AGENT_SPECS,
  inspectDirPresence,
  listRemoteHosts,
  normalizeRemoteHostId,
  remoteCacheRoot,
  remoteHostSourceSignature,
} from "./config.js";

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
