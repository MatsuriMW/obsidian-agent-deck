// Agent Deck — project folders.
//
// Projects are inferred from a session's cwd (readers.js); this module is the
// reverse mapping: a project name the user registered, and the folder work for
// that project should run in. Pure functions + fs only, so tests can call it.

import fs from "fs";
import path from "path";
import { extractWikilinkRefs } from "../core/outline.js";
import { isPathInsideDir, isTempPath, normalizeProjectFolder, pathKey, sameFolder, stripWinLongPrefix } from "../infra/platform.js";
import {
  canPickNativeFile as hostCanPickNativeFile,
  canPickNativeFolder as hostCanPickNativeFolder,
  pickNativeFile as hostPickNativeFile,
  pickNativeFolder as hostPickNativeFolder,
} from "../host/host-bridge.js";
import { extractWorktreeRepoHint, isScratchCwd, normalizeProjectRoot, sessionProjectIdentity } from "../host/session-paths.js";
import { isPathExcluded, normalizeProjectKey } from "../core/memory-query-core.js";
import { getAgentCapability } from "../agent-registry.js";
import { formatHostProjectLabel } from "../remote-ssh/host-labels.js";

export { isTempPath, normalizeProjectFolder, sameFolder, stripWinLongPrefix };

export function folderExists(folder) {
  const p = normalizeProjectFolder(folder);
  if (!p) return false;
  try { return fs.statSync(p).isDirectory(); } catch { return false; }
}

export function fileExists(filePath) {
  const p = normalizeProjectFolder(filePath);
  if (!p) return false;
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

/** Create a local project directory on disk (desktop only) with strict root validation. */
export function ensureProjectFolderOnDisk(folder) {
  const norm = normalizeProjectFolder(folder);
  if (!norm || isScratchCwd(norm) || !normalizeProjectRoot(norm)) {
    return { ok: false, error: "INVALID_PATH" };
  }
  if (folderExists(norm)) return { ok: true, path: norm, created: false };
  if (/** @type {string} */ (process.platform) === "mobile" || typeof fs.mkdirSync !== "function") {
    return { ok: false, error: "MOBILE_UNSUPPORTED" };
  }
  try {
    fs.mkdirSync(norm, { recursive: true });
    return { ok: true, path: norm, created: true };
  } catch (err) {
    return { ok: false, error: err?.message || String(err) };
  }
}

export function projectFolderEntries(settings) {
  const raw = settings?.projectFolders;
  if (!raw || typeof raw !== "object") return [];
  const out = [];
  const seen = new Set();
  for (const [name, value] of Object.entries(raw)) {
    const label = String(name || "").trim();
    const folder = normalizeProjectFolder(value);
    if (!label || !folder || seen.has(label.toLowerCase())) continue;
    seen.add(label.toLowerCase());
    out.push({ name: label, path: folder });
  }
  return out.sort((a, b) => a.name.localeCompare(b.name, "zh"));
}

// "Agent Deck" and "agent-deck" name the same project; keep punctuation out of
// the loose match so the two spellings still resolve.
export const projectKey = normalizeProjectKey;

export function registeredProjectRoot(settings, folder, { extraRoots = [] } = {}) {
  const normRoot = normalizeProjectRoot(folder);
  if (!normRoot) return "";
  const candidates = [
    ...projectFolderEntries(settings).map((entry) => entry.path),
    ...(Array.isArray(settings?.ui?.sidebarProjects?.folders) ? settings.ui.sidebarProjects.folders : []),
    ...(Array.isArray(extraRoots) ? extraRoots.map((r) => (typeof r === "string" ? r : r?.cwd)) : []),
  ].map(normalizeProjectFolder).filter(Boolean);
  const matches = candidates.filter((root) => isPathInsideDir(normRoot, root, { allowSame: true }));
  return matches.sort((a, b) => b.length - a.length)[0] || "";
}

/**
 * Normalize raw client-registered project folders: reject temporary/scratch/root paths,
 * deduplicate across path casing/aliases, and preserve optional custom labels + agent list.
 */
export function normalizeClientProjectFolders(rawEntries = [], { checkExists = true } = {}) {
  const byPath = new Map();
  for (const item of rawEntries || []) {
    const rawCwd = typeof item === "string" ? item : item?.cwd;
    const dir = normalizeProjectFolder(rawCwd);
    if (!dir || isTempPath(dir) || isScratchCwd(dir) || !normalizeProjectRoot(dir)) continue;
    if (checkExists && !folderExists(dir)) continue;
    const key = pathKey(dir);
    if (!key) continue;
    const rawBaseName = path.basename(dir.replace(/\\/g, "/")) || dir;
    const rawName = String(typeof item === "string" ? "" : (item?.name || "")).replace(/[\r\n]+/g, " ").trim();
    const customName = rawName && rawName !== rawBaseName ? rawName : "";
    const agent = String(typeof item === "string" ? "" : (item?.agent || "")).trim();
    const prev = byPath.get(key);
    if (!prev) {
      byPath.set(key, {
        cwd: dir,
        name: customName || rawBaseName,
        rawBaseName,
        agents: agent ? [agent] : [],
      });
    } else {
      if (customName && prev.name === prev.rawBaseName) prev.name = customName;
      if (agent && !prev.agents.includes(agent)) prev.agents.push(agent);
    }
  }
  return [...byPath.values()];
}

/** Stable key for a sidebar project row (local path, remote host, or standalone bucket). */
export function sidebarProjectKey(folder = {}) {
  if (folder.remoteHost) return JSON.stringify([folder.remoteHost, folder.cwd || folder.id]);
  const cwd = normalizeProjectRoot(folder.cwd) || normalizeProjectFolder(folder.cwd) || folder.cwd;
  return cwd && !folder.isStandalone ? `path:${pathKey(cwd)}` : `project:${folder.id}`;
}

/** Normalize a persisted `path:` sidebar project key (drive case, slashes, trailing separator). */
export function canonicalSidebarProjectKey(rawKey) {
  const clean = String(rawKey || "");
  if (!clean.startsWith("path:")) return clean;
  const norm = pathKey(clean.slice(5));
  return norm ? `path:${norm}` : clean;
}

export function sidebarProjectKeyVariants(key, folder = {}) {
  const clean = String(key || "");
  const canon = canonicalSidebarProjectKey(clean);
  const keys = [clean];
  if (canon !== clean) keys.push(canon);
  const rawCwd = String(folder?.cwd || (clean.startsWith("path:") ? clean.slice(5) : ""));
  if (!rawCwd || folder?.isStandalone || folder?.remoteHost) return keys;
  const swap = rawCwd.startsWith("/private/var/") || rawCwd.startsWith("/private/tmp/")
    ? rawCwd.slice("/private".length)
    : (rawCwd.startsWith("/var/") || rawCwd.startsWith("/tmp/") ? `/private${rawCwd}` : "");
  if (swap) keys.push(sidebarProjectKey({ ...folder, cwd: swap }));
  return [...new Set(keys)];
}

/** Locate `[storedKey, detail]` inside `sidebarProjects.details`, honoring Windows drive/slash casing and `/private` aliases. */
function findSidebarProjectDetailEntry(key, folder, details = {}) {
  if (!details || typeof details !== "object") return null;
  for (const candidate of sidebarProjectKeyVariants(key, folder)) {
    if (Object.hasOwn(details, candidate) && details[candidate]) return [candidate, details[candidate]];
  }
  const cleanKey = String(key || "");
  const rawPath = cleanKey.startsWith("path:")
    ? cleanKey.slice(5)
    : (!folder?.isStandalone && !folder?.remoteHost ? String(folder?.cwd || "") : "");
  const want = rawPath ? pathKey(rawPath) : "";
  if (want) {
    for (const [k, v] of Object.entries(details)) {
      if (k.startsWith("path:") && v && pathKey(k.slice(5)) === want) return [k, v];
    }
  }
  return null;
}

/** Read a sidebar project detail record with cross-platform path-key normalization. */
export function readSidebarProjectDetail(key, folder, details = {}) {
  return findSidebarProjectDetailEntry(key, folder, details)?.[1] || null;
}

function isEmptyProjectDetail(detail) {
  if (!detail || typeof detail !== "object") return true;
  for (const val of Object.values(detail)) {
    if (val == null || val === false || val === "") continue;
    if (Array.isArray(val) && val.length === 0) continue;
    if (typeof val === "object" && !Array.isArray(val) && Object.keys(val).length === 0) continue;
    return false;
  }
  return true;
}

/** Write/update a sidebar project detail record under its canonical key, migrating any legacy alias key. */
export function patchSidebarProjectDetail(details, key, folder, patch) {
  if (!details || typeof details !== "object") return null;
  const canon = canonicalSidebarProjectKey(key);
  const existing = findSidebarProjectDetailEntry(key, folder, details);
  const prev = existing?.[1] ? { ...existing[1] } : {};
  const next = patch == null ? null : (typeof patch === "function" ? patch(prev) : { ...prev, ...patch });
  const variants = new Set(sidebarProjectKeyVariants(key, folder));
  const cleanKey = String(key || "");
  const rawPath = cleanKey.startsWith("path:")
    ? cleanKey.slice(5)
    : (!folder?.isStandalone && !folder?.remoteHost ? String(folder?.cwd || "") : "");
  const want = rawPath ? pathKey(rawPath) : "";
  for (const k of Object.keys(details)) {
    if (k === canon) continue;
    if (variants.has(k) || (want && k.startsWith("path:") && pathKey(k.slice(5)) === want)) {
      delete details[k];
    }
  }
  if (next == null || isEmptyProjectDetail(next)) {
    delete details[canon];
    return null;
  }
  details[canon] = next;
  return next;
}

/** Whether a hidden sidebar project entry should appear in the restore menu (excludes auto temp tombstones). */
export function isRestorableHiddenProject(key, detail, settings = null) {
  if (!detail?.hidden) return false;
  const raw = String(key || "");
  if (!raw.startsWith("path:")) return true;
  const dir = raw.slice(5);
  if (!isTempPath(dir)) return true;
  const spFolders = Array.isArray(settings?.ui?.sidebarProjects?.folders) ? settings.ui.sidebarProjects.folders : [];
  const explicit = [...projectFolderEntries(settings).map((e) => e.path), ...spFolders];
  return explicit.some((p) => sameFolder(p, dir));
}

export function ensureSidebarProjects(settings) {
  const ui = settings.ui ||= {};
  const state = ui.sidebarProjects ||= {};
  state.version = Math.max(3, state.version || 0);
  state.folders ||= [];
  state.details ||= {};
  state.order ||= {};
  return state;
}

export function uniqueProjectLabelForFolder(projectFolders, dir) {
  const posix = dir.replace(/\\/g, "/").replace(/\/+$/, "");
  const base = path.posix.basename(posix) || posix;
  const parent = path.posix.basename(path.posix.dirname(posix));
  const taken = new Set(Object.keys(projectFolders || {}).map((k) => k.toLowerCase()));
  if (!taken.has(base.toLowerCase())) return base;
  if (parent && parent !== "/" && parent !== ".") {
    const withParent = `${base} (${parent})`;
    if (!taken.has(withParent.toLowerCase())) return withParent;
  }
  for (let i = 2; i < 1000; i++) {
    const cand = `${base}-${i}`;
    if (!taken.has(cand.toLowerCase())) return cand;
  }
  return base;
}

/**
 * Consolidate legacy `sidebarProjects.folders` into `settings.projectFolders`,
 * canonicalize detail/order keys, and prune dead temp tombstones and empty detail shells.
 */
export function hygieneProjectRegistry(settings) {
  const empty = { changed: false, promoted: 0, prunedTombstones: 0, prunedEmptyDetails: 0, dedupedFolders: 0 };
  if (!settings || typeof settings !== "object") return empty;
  const hasSp = Boolean(settings.ui?.sidebarProjects && typeof settings.ui.sidebarProjects === "object");
  const hasPf = Boolean(settings.projectFolders && typeof settings.projectFolders === "object");
  if (!hasSp && !hasPf) return empty;

  const before = JSON.stringify({
    projectFolders: hasPf ? settings.projectFolders : null,
    sidebarProjects: hasSp ? settings.ui.sidebarProjects : null,
  });

  let promoted = 0;
  let prunedTombstones = 0;
  let prunedEmptyDetails = 0;
  let dedupedFolders = 0;

  // 1. Normalize & deduplicate projectFolders
  const nextPf = {};
  const seenPfKeys = new Set();
  for (const [rawName, rawDir] of Object.entries(hasPf ? settings.projectFolders : {})) {
    const name = String(rawName || "").trim();
    const dir = normalizeProjectFolder(rawDir);
    if (!name || !dir) continue;
    const pk = pathKey(dir);
    if (!pk || seenPfKeys.has(pk)) {
      dedupedFolders += 1;
      continue;
    }
    seenPfKeys.add(pk);
    nextPf[name] = dir;
  }
  if (hasPf || Object.keys(nextPf).length) settings.projectFolders = nextPf;

  if (hasSp) {
    const sp = settings.ui.sidebarProjects;
    // 2. Canonicalize detail keys & merge alias entries before promotion/pruning
    const rawDetails = sp.details && typeof sp.details === "object" ? sp.details : {};
    const mergedDetails = {};
    for (const [rawKey, rawVal] of Object.entries(rawDetails)) {
      if (!rawVal || typeof rawVal !== "object") continue;
      const canon = canonicalSidebarProjectKey(rawKey);
      if (mergedDetails[canon]) mergedDetails[canon] = { ...mergedDetails[canon], ...rawVal };
      else mergedDetails[canon] = { ...rawVal };
    }

    // 3. Promote visible manual sidebarProjects.folders into projectFolders and empty legacy list
    const rawFolders = Array.isArray(sp.folders) ? sp.folders : [];
    const keptFolders = [];
    for (const rawDir of rawFolders) {
      const dir = normalizeProjectFolder(rawDir);
      if (!dir) { dedupedFolders += 1; continue; }
      const pk = pathKey(dir);
      const spKey = sidebarProjectKey({ cwd: dir });
      const detail = readSidebarProjectDetail(spKey, { cwd: dir }, mergedDetails);
      if (detail?.hidden) {
        dedupedFolders += 1;
        continue;
      }
      if (pk && !seenPfKeys.has(pk)) {
        const label = uniqueProjectLabelForFolder(settings.projectFolders, dir);
        (settings.projectFolders ||= {})[label] = dir;
        seenPfKeys.add(pk);
        promoted += 1;
      } else {
        dedupedFolders += 1;
      }
    }
    sp.folders = keptFolders;

    // 4. Prune dead temp tombstones and empty detail objects
    const nextDetails = {};
    for (const [key, detail] of Object.entries(mergedDetails)) {
      if (detail?.hidden && !isRestorableHiddenProject(key, detail, settings)) {
        prunedTombstones += 1;
        continue;
      }
      if (isEmptyProjectDetail(detail)) {
        prunedEmptyDetails += 1;
        continue;
      }
      nextDetails[key] = detail;
    }
    sp.details = nextDetails;

    // 5. Canonicalize & deduplicate manual ordering lists
    if (sp.order && typeof sp.order === "object") {
      for (const [group, list] of Object.entries(sp.order)) {
        if (!Array.isArray(list)) { delete sp.order[group]; continue; }
        const seen = new Set();
        const nextList = [];
        for (const rawKey of list) {
          const canon = canonicalSidebarProjectKey(rawKey);
          if (!canon || seen.has(canon)) continue;
          seen.add(canon);
          nextList.push(canon);
        }
        sp.order[group] = nextList;
      }
    }
    sp.version = Math.max(3, Number(sp.version) || 0);
  }

  const after = JSON.stringify({
    projectFolders: settings.projectFolders && typeof settings.projectFolders === "object" ? settings.projectFolders : null,
    sidebarProjects: hasSp ? settings.ui.sidebarProjects : null,
  });
  return {
    changed: after !== before,
    promoted,
    prunedTombstones,
    prunedEmptyDetails,
    dedupedFolders,
  };
}

// Additional roots affect attribution only. Never add them to the dispatch registry.
export function journalFolderLinks(settings) {
  const links = settings?.ui?.sidebarProjects?.journalLinks;
  return Array.isArray(links) ? links.filter(l => l?.source && l.name && l.path) : [];
}

function overlaps(a, b) {
  return isPathInsideDir(a, b, { allowSame: true }) || isPathInsideDir(b, a);
}

export function overlapsJournalLink(settings, source, except = null) {
  return journalFolderLinks(settings).some(other => other !== except && overlaps(source, other.source));
}

export function canLinkJournalFolder(settings, link, entries = projectFolderEntries(settings)) {
  const sidebar = settings?.ui?.sidebarProjects;
  const source = normalizeProjectFolder(link.source);
  const target = normalizeProjectFolder(link.path);
  if (!source || !target || !entries.some(e => e.name === link.name && sameFolder(e.path, target))) return false;
  const details = sidebar?.details || {};
  if (readSidebarProjectDetail(sidebarProjectKey({ cwd: target }), { cwd: target }, details)?.hidden) return false;
  const reserved = [...entries.map(e => e.path), ...(sidebar?.folders || [])];
  for (const [key, detail] of Object.entries(details)) {
    if (key.startsWith("path:") && (detail?.hidden || detail?.notePath || detail?.pinned)) reserved.push(key.slice(5));
  }
  return !reserved.some(root => overlaps(source, root))
    && !overlapsJournalLink(settings, source, link);
}

// Validate once per projection. A renamed/rebound target or later primary
// registration suspends the link instead of silently taking over another folder.
export function journalFolderResolver(settings, entries = projectFolderEntries(settings)) {
  const links = journalFolderLinks(settings).flatMap(link => {
    if (!canLinkJournalFolder(settings, link, entries)) return [];
    const source = normalizeProjectFolder(link.source);
    const entry = entries.find(e => e.name === link.name && sameFolder(e.path, link.path));
    return entry ? [{ ...link, source, path: entry.path }] : [];
  });
  const matches = new Map();
  return session => {
    if (!links.length || !session || session.remoteHost) return null;
    const root = session.assignedProject?.root || session.cwd;
    if (!root) return null;
    if (!matches.has(root)) matches.set(root, links.find(link => isPathInsideDir(root, link.source, { allowSame: true })) || null);
    return matches.get(root);
  };
}

/** Offer only local folders the add-folder dialog can accept. */
export function unregisteredJournalFolders(settings, sessions) {
  const sidebar = settings.ui?.sidebarProjects;
  const known = [...projectFolderEntries(settings).map(entry => entry.path), ...(sidebar?.folders || [])];
  const candidates = new Map();
  const linked = journalFolderResolver(settings);
  for (const session of sessions || []) {
    if (linked(session)) continue;
    if (session.remoteHost || session.childExecution) continue;
    const { root, name, assigned } = sessionProjectIdentity(session);
    const cwd = normalizeProjectFolder(root);
    if (!cwd) continue;
    const key = pathKey(cwd);
    if (candidates.has(key)) {
      if (assigned) candidates.get(key).name = name;
      continue;
    }
    if (readSidebarProjectDetail(sidebarProjectKey({ cwd }), { cwd }, sidebar?.details)?.hidden) continue;
    if (known.some(root => isPathInsideDir(cwd, root, { allowSame: true }))) continue;
    candidates.set(key, { cwd, name });
  }
  return [...candidates.values()];
}

/**
 * A local session working inside a registered project folder belongs to that folder.
 * @param {any} settings
 * @param {{ cwd?: string, remoteHost?: string, assignedProject?: any }} [opts]
 */
export function sessionProjectRoot(settings, { cwd = "", remoteHost = "", assignedProject } = {}) {
  if (!remoteHost && assignedProject?.root) return assignedProject.root;
  return (!remoteHost && registeredProjectRoot(settings, cwd)) || cwd || "";
}

// Resolve against one settings snapshot per view. Never write inferred membership
// into the session, the dispatch registry or the scan cache.
export function sessionProjectResolver(settings, clientProjects = null) {
  const entries = projectFolderEntries(settings);
  const linked = journalFolderResolver(settings, entries);
  const sidebar = settings?.ui?.sidebarProjects;
  const roots = [
    ...entries,
    ...(sidebar?.folders || []).map(path => ({ path: normalizeProjectFolder(path) })),
    ...Object.values(sidebar?.details || {}).filter(d => d?.pinned && d.folder && !d.folder.remoteHost)
      .map(d => ({ path: normalizeProjectFolder(d.folder.cwd) })),
    ...(clientProjects || []).map(item => ({ path: normalizeProjectFolder(item?.cwd), name: item?.name })),
  ].filter(item => item.path).sort((a, b) => b.path.length - a.path.length);
  const matches = new Map();
  return session => {
    const sourceCwd = session?.cwd || "";
    const remoteHost = session?.remoteHost || "";
    const assigned = !remoteHost && session?.assignedProject;
    const cwd = assigned?.root || sourceCwd || session?.parentCwd || "";
    const link = linked({ cwd, remoteHost });
    let target = link;
    let byWorktreeHint = false;
    if (!link && cwd && !remoteHost) {
      const effectiveCwd = assigned?.root ? cwd : (normalizeProjectRoot(cwd) || cwd);
      if (!matches.has(effectiveCwd)) {
        let hit = roots.find(item => isPathInsideDir(effectiveCwd, item.path, { allowSame: true })) || null;
        let hintMatched = false;
        if (!hit && !assigned?.root) {
          const wtHint = extractWorktreeRepoHint(cwd);
          const wtKey = wtHint ? projectKey(wtHint) : "";
          if (wtKey) {
            const byRoot = new Map();
            for (const item of roots) {
              const label = item.name || path.basename(item.path.replace(/\\/g, "/"));
              if (projectKey(label) !== wtKey) continue;
              const rk = pathKey(item.path);
              if (rk && !byRoot.has(rk)) byRoot.set(rk, item);
            }
            if (byRoot.size === 1) {
              hit = [...byRoot.values()][0];
              hintMatched = true;
            }
          }
        }
        matches.set(effectiveCwd, { hit, hintMatched });
      }
      const cached = matches.get(effectiveCwd);
      target = cached?.hit || null;
      byWorktreeHint = Boolean(cached?.hintMatched);
      if (assigned?.root && target && pathKey(target.path) !== pathKey(cwd)) target = null;
    }
    const identity = sessionProjectIdentity({ cwd: target?.path || cwd, remoteHost, assignedProject: assigned });
    const dispatchRoot = target?.path || identity.root;
    const projectName = target?.name || identity.name;
    const projectId = dispatchRoot ? sidebarProjectKey({ cwd: dispatchRoot, remoteHost }) : "";
    const matchedBy = link ? "journal-link" : byWorktreeHint ? "worktree" : target ? "folder" : assigned?.root ? "assigned" : "cwd";
    return { projectId, projectName, dispatchRoot, sourceCwd, matchedBy };
  };
}

/**
 * Project label shown before an auto title (`[[Project]] -> title`): the registered
 * project name, host-prefixed for remote sessions; agents without a project
 * concept may fall back to their title.
 * @param {any} settings
 * @param {{ cwd?: string, remoteHost?: string, agent?: string, title?: string, assignedProject?: any }} [opts]
 * @param {any} [clientProjects]
 */
export function sessionProjectLabel(settings, { cwd = "", remoteHost = "", agent = "", title = "", assignedProject } = {}, clientProjects) {
  const { projectName: project } = sessionProjectResolver(settings, clientProjects)({ cwd, remoteHost, assignedProject });
  if (project) return formatHostProjectLabel(remoteHost, project, settings);
  const fallback = getAgentCapability(agent).allowTitleFallbackOnNoProject ? String(title || "").trim() : "";
  return formatHostProjectLabel(remoteHost, fallback, settings);
}

export function projectNameForFolder(settings, folder) {
  const hit = projectFolderEntries(settings).find((e) => sameFolder(e.path, folder));
  return hit ? hit.name : "";
}

export function projectFolderForName(settings, name) {
  const hit = matchEntry(projectFolderEntries(settings), name);
  return hit ? hit.path : "";
}

export function rememberProjectFolder(settings, name, folder) {
  const label = String(name || "").trim();
  const dir = normalizeProjectFolder(folder);
  if (!settings || !label || !dir) return false;
  settings.projectFolders ||= {};
  const entries = projectFolderEntries(settings);
  const same = entries.find((e) => sameFolder(e.path, dir));
  if (same && same.name === label) return false;
  // One folder keeps one name; a renamed project replaces the old entry.
  for (const [key, value] of Object.entries(settings.projectFolders)) {
    if (key !== label && sameFolder(value, dir)) delete settings.projectFolders[key];
  }
  settings.projectFolders[label] = dir;
  return true;
}

function matchEntry(entries, label) {
  const raw = String(label || "").trim();
  if (!raw) return null;
  const exact = entries.find((e) => e.name.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  const key = projectKey(raw);
  if (!key) return null;
  const loose = entries.filter((e) => projectKey(e.name) === key);
  return loose.length === 1 ? loose[0] : null;
}

function titlePrefix(blockText) {
  const first = String(blockText || "").split("\n")[0]
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\s*(?:TODOFORAI|TODO4AI|TODO2AI|TODOTOAI|TODO|DOING|LATER|NOW|PAUSED|TOREVIEW|HITLIMIT|NEEDOK|QUEUED|ERRORED|DELEGATED|WAITING|WAIT|SUSPENDED|IN-PROGRESS|DONE|CANCELED|CANCELLED|FAILED)\s+/i, "")
    .replace(/^\s*(?:\*\*\d{1,2}[:：]\d{2}\*\*\s*)?/, "")
    .replace(/^(?:\*\*|🤖|\s)+/, "");
  const m = /^(.{1,60}?)\s*(?:->|→)\s+/.exec(first);
  return m ? m[1].trim() : "";
}

/**
 * Which registered project folder should a task run in?
 * Order is deliberate: explicit links win over the note's own path, and a
 * generated "Project -> title" prefix is the weakest signal.
 * @param {{ settings?: any, notePath?: string, contextLines?: any[], blockText?: string }} [opts]
 */
export function resolveProjectForTask({ settings, notePath = "", contextLines = [], blockText = "" } = {}) {
  // A registered folder that moved or was deleted must not send a task there.
  const entries = projectFolderEntries(settings).filter((e) => folderExists(e.path));
  if (!entries.length) return null;

  for (const ref of extractWikilinkRefs([...contextLines, String(blockText || "")])) {
    const target = String(ref.target || "").replace(/\\/g, "/");
    const base = target.split("/").pop().replace(/\.md$/i, "");
    const hit = matchEntry(entries, base) || matchEntry(entries, target);
    if (hit) return { name: hit.name, path: hit.path, source: "link" };
  }

  // A task-level "Project -> …" prefix is more specific than the note's own
  // path, so it outranks it (e.g. a task about wuxi inside Agent Deck.md).
  const titleHit = matchEntry(entries, titlePrefix(blockText));
  if (titleHit) return { name: titleHit.name, path: titleHit.path, source: "title" };

  const segments = String(notePath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (segments.length) {
    segments[segments.length - 1] = segments[segments.length - 1].replace(/\.md$/i, "");
    for (const segment of [...segments].reverse()) {
      const hit = matchEntry(entries, segment);
      if (hit) return { name: hit.name, path: hit.path, source: "path" };
    }
  }
  return null;
}

/**
 * The folder and project name a dispatch should use.
 * An explicit cwd wins, then the note's project (when autoProjectFolder is on).
 * The per-agent default cwd is a fallback, not a task intent, so it only
 * applies when the note names no project; the vault root is the last resort.
 * @param {{ settings?: any, explicitCwd?: string, explicitVault?: boolean, agentCwd?: string, vaultPath?: string, notePath?: string, contextLines?: any[], blockText?: string, explicitName?: string }} [opts]
 */
export function resolveDispatchFolder({
  settings,
  explicitCwd = "",
  explicitVault = false,
  agentCwd = "",
  vaultPath = "",
  notePath = "",
  contextLines = [],
  blockText = "",
  explicitName = "",
} = {}) {
  const explicit = normalizeProjectFolder(explicitCwd);
  if (explicitVault && !explicit) {
    return { folder: vaultPath, projectName: "", auto: null, explicit: "", explicitVault: true };
  }
  let auto = null;
  let folder = explicit;
  if (!folder && settings?.autoProjectFolder !== false) {
    auto = resolveProjectForTask({ settings, notePath, contextLines, blockText });
    if (auto) folder = auto.path;
  }
  if (!folder) folder = normalizeProjectFolder(agentCwd);
  folder = folder || vaultPath;
  const projectName = explicit
    ? (explicitName || projectNameForFolder(settings, explicit) || path.basename(explicit))
    : (auto?.name || projectNameForFolder(settings, folder) || "");
  return { folder, projectName, auto, explicit, explicitVault: false };
}

/** Candidate project names mentioned by a task, in signal order. */
export function projectCandidatesFromTask({ notePath = "", contextLines = [], blockText = "" } = {}) {
  const out = [];
  const push = (value) => {
    const name = String(value || "").trim();
    if (name) out.push(name);
  };
  for (const ref of extractWikilinkRefs([...contextLines, String(blockText || "")])) {
    const target = String(ref.target || "").replace(/\\/g, "/");
    push(target.split("/").pop().replace(/\.md$/i, ""));
  }
  const segments = String(notePath || "").replace(/\\/g, "/").split("/").filter(Boolean);
  if (segments.length) {
    push(segments[segments.length - 1].replace(/\.md$/i, ""));
    for (const segment of segments.slice(0, -1)) push(segment);
  }
  push(titlePrefix(blockText));
  return [...new Set(out)];
}

/** Recent real project folders seen in tracked sessions, newest first. */
export function recentProjectFolders(meta, { limit = 12 } = {}) {
  const byRoot = new Map();
  for (const item of meta?.values?.() || []) {
    if (item?.remoteHost) continue;
    const { root, name, assigned } = sessionProjectIdentity(item);
    if (!root || !folderExists(root) || (!assigned && !sameFolder(item.cwd, root) && !folderExists(item.cwd))) continue;
    const key = pathKey(root);
    const lastAt = Number(item.lastAt) || 0;
    const prev = byRoot.get(key);
    if (!prev) byRoot.set(key, { name, path: root, lastAt });
    else {
      prev.lastAt = Math.max(prev.lastAt, lastAt);
      if (assigned) prev.name = name;
    }
  }
  return [...byRoot.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, Math.max(1, limit));
}

export function canPickNativeFolder(opts = {}) {
  return hostCanPickNativeFolder(opts);
}

export async function pickNativeFolder(defaultPath = "", opts = {}) {
  return hostPickNativeFolder(defaultPath, {
    ...opts,
    normalize: normalizeProjectFolder,
    exists: folderExists,
  });
}

export function canPickNativeFile(opts = {}) {
  return hostCanPickNativeFile(opts);
}

export async function pickNativeFile(defaultPath = "", opts = {}) {
  return hostPickNativeFile(defaultPath, {
    ...opts,
    normalize: normalizeProjectFolder,
    exists: folderExists,
  });
}

export function resolveProjectNote(app, settings, { cwd = "", project = "", excludePath = "", registeredOnly = false } = {}) {
  const regByCwd = cwd ? projectNameForFolder(settings, cwd) : "";
  const entries = projectFolderEntries(settings);
  const rawProj = String(project || "").trim();
  const matchedEntry = !regByCwd && rawProj
    ? (entries.find((e) => e.name.toLowerCase() === rawProj.toLowerCase()) || null)
    : null;
  const regByName = matchedEntry?.name || "";
  const targetName = regByCwd || regByName || (registeredOnly ? "" : rawProj);
  if (!targetName) return null;

  const isUsableNote = (dest) => {
    if (!dest || dest.extension !== "md" || dest.path === excludePath) return false;
    if (isPathExcluded(dest.path, settings?.delegate?.excludedDirs)) return false;
    if (app?.metadataCache?.getFileCache?.(dest)?.frontmatter?.private === true) return false;
    return true;
  };

  const boundCwd = normalizeProjectFolder(cwd || matchedEntry?.path || "");
  const spDetails = settings?.ui?.sidebarProjects?.details;
  if (spDetails && typeof spDetails === "object") {
    const folderProbe = boundCwd ? { cwd: boundCwd, id: targetName } : { id: targetName };
    const detail = readSidebarProjectDetail(sidebarProjectKey(folderProbe), folderProbe, spDetails);
    const boundPath = String(detail?.notePath || "").replace(/\\/g, "/").trim();
    if (boundPath) {
      const boundDest = app?.vault?.getAbstractFileByPath?.(boundPath)
        || app?.metadataCache?.getFirstLinkpathDest?.(boundPath.replace(/\.md$/i, ""), "");
      if (isUsableNote(boundDest)) return boundDest;
    }
  }

  const dest = app?.metadataCache?.getFirstLinkpathDest?.(targetName, "");
  return isUsableNote(dest) ? dest : null;
}

export function resolveRegisteredProjectNote(app, settings, opts = {}) {
  return resolveProjectNote(app, settings, { ...opts, registeredOnly: true });
}

/**
 * A project the note names, which is not registered yet but was recently seen
 * in a tracked session. Suggestions only; never dispatched without the user.
 * @param {{ settings?: any, recent?: any[], notePath?: string, contextLines?: any[], blockText?: string }} [opts]
 */
export function suggestProjectForTask({ settings, recent = [], notePath = "", contextLines = [], blockText = "" } = {}) {
  if (!recent.length) return null;
  const registered = projectFolderEntries(settings);
  for (const candidate of projectCandidatesFromTask({ notePath, contextLines, blockText })) {
    if (matchEntry(registered, candidate)) continue;
    const hit = matchEntry(recent, candidate);
    if (hit && folderExists(hit.path) && !isScratchCwd(hit.path)) return { ...hit, candidate };
  }
  return null;
}
