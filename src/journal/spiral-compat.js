// Agent Deck — optional runtime compatibility adapter for Nautilus Spiral (`nautilus-spiral`).

import fs from "node:fs";
import path from "node:path";
import { AGENT_ORDER, dayKey, isDelegatedSession, unionSegs } from "../constants.js";
import { agentCatalog } from "../agent-registry.js";
import { shortSessionId } from "./core.js";
import { resolveSessionDisplayTitle } from "../core/session-title-core.js";
import { SUMMARY_VERSION } from "../tracking/usage-store.js";
import { vaultConfigDir } from "../host/host-bridge.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import { isTempPath, normalizeProjectFolder, pathKey } from "../infra/platform.js";
import { extractConciseSummary } from "../projects/attention-model.js";
import { canLinkJournalFolder, journalFolderLinks, projectFolderEntries, projectNameForFolder, sameFolder, sidebarProjectKey } from "../projects/folders.js";
import { resolveEffectiveProjectMeta } from "../projects/rules.js";
import { buildVisibleProjectRows, isSidebarProjectHidden, resolveSidebarProjectDetail } from "../projects/session-groups.js";
import { normalizeProjectRoot } from "../host/session-paths.js";
import { activeJob } from "../delegation/workflow.js";

const fsp = fs.promises;

const SPIRAL_PLUGIN_ID = "nautilus-spiral";

function getSpiralPlugin(app) {
  return app?.plugins?.plugins?.[SPIRAL_PLUGIN_ID] || null;
}

export function isSpiralInstalled(app) {
  return Boolean(getSpiralPlugin(app));
}

export function readSpiralDayCutoff(app) {
  const spiral = getSpiralPlugin(app);
  if (!spiral) return null;
  let cutoff = spiral?.api?.dayCutoff?.() ?? spiral?.journalDayCutoff?.() ?? spiral?.settings?.dayCutoff;
  if (cutoff == null && Number(spiral?.settings?.dayEnd) > 24) {
    cutoff = Math.max(0, Number(spiral.settings.dayEnd) - 24);
  }
  const n = Number(cutoff);
  return cutoff != null && Number.isFinite(n) && n >= 0 && n < 24 ? n : null;
}

export function readSpiralSchedule(app) {
  const spiral = getSpiralPlugin(app);
  if (!spiral) return null;
  const s = spiral.settings || {};
  const dayCutoff = readSpiralDayCutoff(app) ?? 0;
  const rawStart = Number(s.dayStart);
  const rawEnd = Number(s.dayEnd);
  return {
    dayCutoff,
    dayStart: Number.isFinite(rawStart) ? rawStart : 7,
    dayEnd: Number.isFinite(rawEnd) ? rawEnd : 24,
  };
}

export function resolveEffectiveDayCutoff(app, settings = null, standaloneFallback = undefined) {
  const raw = readSpiralDayCutoff(app) ?? standaloneFallback ?? settings?.dayCutoff;
  const n = Number(raw);
  return raw != null && Number.isFinite(n) && n >= 0 && n < 24 ? n : 0;
}

export function spiralJournalCutoff(plugin) {
  return readSpiralDayCutoff(resolveKernelContext(plugin).host.app);
}

export function effectiveDayCutoff(plugin) {
  const ctx = resolveKernelContext(plugin);
  return resolveEffectiveDayCutoff(ctx.host.app, ctx.host.settings, ctx.tracking._standaloneDayCutoff);
}

export function withEffectiveDayCutoff(app, settings = null, standaloneFallback = undefined) {
  const dayCutoff = resolveEffectiveDayCutoff(app, settings, standaloneFallback);
  if (settings && Number(settings.dayCutoff) === dayCutoff) return settings;
  return { ...(settings || {}), dayCutoff };
}

export function parseSpiralFixedEvents(app, text) {
  const spiral = getSpiralPlugin(app);
  try {
    const items = spiral?.api?.parseJournal?.(text);
    return Array.isArray(items) ? items.filter((item) => item?.kind === "event") : [];
  } catch {
    return [];
  }
}

export function canSpiralRenderProgress(app) {
  const spiral = getSpiralPlugin(app);
  return Boolean(
    spiral
    && spiral.settings
    && typeof spiral.lineStatus === "function"
    && spiral.settings.lineProgress !== false
    && spiral.settings.showAi !== false,
  );
}

export function readSpiralLineStatus(app, rawLine, link = undefined) {
  const spiral = getSpiralPlugin(app);
  try {
    return link === undefined ? spiral?.lineStatus?.(rawLine) ?? null : spiral?.lineStatus?.(rawLine, link) ?? null;
  } catch {
    return null;
  }
}

export function readSpiralJournalPolicy(app) {
  const spiral = getSpiralPlugin(app);
  return typeof spiral?.getOwnJournalPolicy === "function" ? spiral.getOwnJournalPolicy() : null;
}

export async function pushSpiralJournalPolicy(app, policy, { from = "agent-deck" } = {}) {
  const spiral = getSpiralPlugin(app);
  try {
    await spiral?.applySharedJournalPolicy?.(policy, { from });
  } catch { /* peer sync best-effort */ }
}

export async function setSpiralAgentBarVisible(plugin, visible, { backup = false } = {}) {
  let changed = false;
  if (resolveKernelContext(plugin).host?.vaultPath) {
    const dataPath = path.join(resolveKernelContext(plugin).host.vaultPath, vaultConfigDir(resolveKernelContext(plugin).host.app), "plugins", SPIRAL_PLUGIN_ID, "data.json");
    let data = null;
    try { data = JSON.parse(await fsp.readFile(dataPath, "utf8")); } catch { /* not installed */ }
    if (data && data.agentStatus !== visible) {
      if (backup) {
        try { await fsp.copyFile(dataPath, `${dataPath}.agent-deck-backup-${Date.now()}`); } catch { /* best-effort */ }
      }
      data.agentStatus = visible;
      try {
        await fsp.writeFile(dataPath, JSON.stringify(data, null, 1), "utf8");
        changed = true;
      } catch { /* keep going */ }
    }
  }
  const naut = getSpiralPlugin(resolveKernelContext(plugin).host?.app);
  if (naut?.settings) {
    if (naut.settings.agentStatus !== visible) changed = true;
    naut.settings.agentStatus = visible;
    try { await naut.saveData?.(naut.settings); } catch { /* best-effort */ }
    try { naut.tickAgents?.(); } catch { /* the bar may not be built yet */ }
  }
  return { changed };
}

function shiftSegs(segs, offsetMin) {
  if (!Array.isArray(segs)) return segs;
  return segs.map((seg) => (
    Array.isArray(seg) && seg.length >= 2 && Number.isFinite(seg[0]) && Number.isFinite(seg[1])
      ? [seg[0] + offsetMin, seg[1] + offsetMin]
      : seg
  ));
}

export function projectSpiralActivity(day) {
  if (!day?.list?.some((row) => row.childExecution)) return day;
  const list = day.list.filter((row) => !row.childExecution);
  const by = Object.fromEntries(Object.entries(day.by || {}).map(([agent, row]) => [
    agent,
    { ...row, segs: unionSegs(list.filter((item) => item.agent === agent).flatMap((item) => item.segs || [])),
      sessions: list.filter((item) => item.agent === agent).length },
  ]));
  return { ...day, list, by, sessions: list.length, segs: unionSegs(list.flatMap((row) => row.segs || [])) };
}

function shiftDayForSpiral(day, offsetMin) {
  if (!day || !offsetMin || day.imported === "nautilus") return day;
  const by = day.by && typeof day.by === "object"
    ? Object.fromEntries(Object.entries(day.by).map(([id, row]) => [
        id,
        row && typeof row === "object" ? { ...row, segs: shiftSegs(row.segs, offsetMin) } : row,
      ]))
    : day.by;
  const list = Array.isArray(day.list)
    ? day.list.map((row) => (row && typeof row === "object" ? { ...row, segs: shiftSegs(row.segs, offsetMin) } : row))
    : day.list;
  return {
    ...day,
    segs: shiftSegs(day.segs, offsetMin),
    ...(by !== undefined ? { by } : {}),
    ...(list !== undefined ? { list } : {}),
  };
}

export function spiralUsageSnapshot(plugin, format = "YYYY_MM_DD") {
  const ctx = resolveKernelContext(plugin);
  if (ctx.host._unloaded || !ctx.host.settings) return null;
  const fmt = String(format || "YYYY_MM_DD");
  const mapKey = (k) => {
    const m = /^(\d{4})_(\d{2})_(\d{2})$/.exec(String(k || ""));
    return m ? fmt.replace("YYYY", m[1]).replace("MM", m[2]).replace("DD", m[3]) : String(k || "");
  };
  const effectiveCutoff = effectiveDayCutoff(plugin);
  const offsetMin = Math.round(effectiveCutoff * 60);
  const usage = ctx.tracking.usage;
  const autoTitles = ctx.host.settings?.menuBarAutoTitles;
  const alignTitles = (day) => {
    if (!day || !Array.isArray(day.list) || !day.list.length) return day;
    const list = day.list.map((row) => {
      if (!row || typeof row !== "object") return row;
      const title = resolveSessionDisplayTitle(row, {
        usage,
        autoTitles,
        fallback: row.title || "",
        max: 120,
        preferUsage: true,
      });
      return title === row.title ? row : { ...row, title };
    });
    return { ...day, list };
  };
  const days = {};
  for (const [k, raw] of Object.entries(ctx.tracking.store?.days || {})) {
    if (raw) days[mapKey(k)] = shiftDayForSpiral(alignTitles(projectSpiralActivity(raw)), offsetMin);
  }
  const today = dayKey(Date.now(), { ...ctx.host.settings, dayCutoff: effectiveCutoff });
  const liveToday = usage?.summary?.(today);
  if (liveToday) days[mapKey(today)] = shiftDayForSpiral(alignTitles(projectSpiralActivity(liveToday)), offsetMin);
  const sidDayCounts = new Map();
  for (const dayObj of Object.values(days)) {
    if (!Array.isArray(dayObj?.list) || !dayObj.list.length) continue;
    const seen = new Set();
    for (const row of dayObj.list) {
      if (!row?.sid || seen.has(row.sid)) continue;
      seen.add(row.sid);
      sidDayCounts.set(row.sid, (sidDayCounts.get(row.sid) || 0) + 1);
    }
  }
  const shortSids = {};
  for (const [sid, count] of sidDayCounts.entries()) {
    if (count >= 2) shortSids[sid] = shortSessionId(sid);
  }
  return {
    source: "agent-deck",
    agents: agentCatalog(),
    enabledAgents: AGENT_ORDER.filter((id) => ctx.tracking.agentEnabled(id)),
    dayCutoff: effectiveCutoff,
    days,
    shortSids,
    ver: ctx.tracking.store?.summary || SUMMARY_VERSION,
  };
}

function addMacPathAliases(rawPath, outSet) {
  const s = normalizeProjectFolder(rawPath) || String(rawPath || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
  if (!s) return;
  outSet.add(s);
  if (s.startsWith("/private/var/") || s.startsWith("/private/tmp/")) {
    outSet.add(s.slice("/private".length));
  } else if (s.startsWith("/var/") || s.startsWith("/tmp/")) {
    outSet.add(`/private${s}`);
  }
}

function sanitizeSessionHighlightExcerpt(raw = "") {
  const pre = String(raw || "")
    .replace(/::[a-z0-9_-]+\{[^}]*\}/gi, " ")
    .replace(/\r/g, "");
  const beforeHeading = pre.split(/\n\s*(?:#{1,6}(?:\s|$)|[-*_]{3,}\s*$)/)[0] || pre;
  const cleaned = beforeHeading
    .replace(/^\s*#{1,6}\s+/gm, "")
    .replace(/\s+#{1,6}\s*$/gm, "")
    .replace(/\n+/g, " ")
    .trim();
  if (!cleaned) return "";
  const summary = extractConciseSummary(cleaned)
    .replace(/^\s*#{1,6}\s+/, "")
    .replace(/\s+#{1,6}\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
  if (!summary || /^[\p{P}\p{S}\s]+$/u.test(summary)) return "";
  return summary.length > 140 ? `${summary.slice(0, 139).trimEnd()}…` : summary;
}

/**
 * Assemble a read-only, pure-JSON project & session-highlight snapshot for Nautilus Spiral.
 * Never mutates settings, notes, or session stores.
 */
export function buildSpiralProjectSnapshot(plugin, { days = 45, now = Date.now() } = {}) {
  const ctx = resolveKernelContext(plugin);
  const settings = ctx.host?.settings;
  if (!plugin || ctx.host?._unloaded || !settings) return null;

  const trk = ctx.tracking;
  const usage = trk?.usage;
  const live = typeof trk?.liveSessions === "function" ? trk.liveSessions({ hours: 6 }) : [];
  const rawRecent = typeof trk?.recentSessions === "function" ? trk.recentSessions({ days: Math.max(Number(days) || 45, 30), limit: 1000 }) : [];
  const liveCutoff = now - 86400000;
  const seenRecentRoots = new Set();
  const recent = [];
  for (const s of rawRecent || []) {
    if (!s || s.remoteHost) continue;
    const rawRoot = normalizeProjectFolder(s.assignedProject?.root || s.cwd || "") || "";
    const rootKey = rawRoot ? pathKey(rawRoot) : "";
    if (Number(s.lastAt) >= liveCutoff || activeJob(s.job)) {
      if (rootKey) seenRecentRoots.add(rootKey);
      recent.push(s);
    } else if (rootKey && !seenRecentRoots.has(rootKey)) {
      seenRecentRoots.add(rootKey);
      recent.push(s);
    }
  }
  const clientProjects = typeof usage?.clientProjectFolders === "function" ? usage.clientProjectFolders() : null;
  const jobs = ctx.delegation?.jobs || {};
  const agentEnabled = (id) => (typeof trk?.agentEnabled === "function" ? trk.agentEnabled(id) : true);

  const { rows, details } = buildVisibleProjectRows(live, recent, {
    settings,
    jobs,
    agentEnabled,
    now,
    clientProjects,
  });

  const spDetails = details && typeof details === "object" ? details : (settings.ui?.sidebarProjects?.details || {});
  const app = ctx.host?.app;
  const resolveBoundNotePath = (key, folder) => {
    const detail = resolveSidebarProjectDetail(key, folder, spDetails);
    const notePath = String(detail?.notePath || "").replace(/\\/g, "/").trim();
    if (notePath) return notePath;
    const lookupName = folder.rawBaseName || folder.name;
    const cand = lookupName ? app?.metadataCache?.getFirstLinkpathDest?.(lookupName, "") : null;
    if (cand?.extension === "md") {
      const fm = app?.metadataCache?.getFileCache?.(cand)?.frontmatter;
      if (fm?.private !== true) return cand.path;
    }
    return "";
  };

  const entryMap = new Map();
  const byNotePath = new Map();
  const byRootKey = new Map();
  for (const row of rows || []) {
    const folder = row?.folder;
    if (!folder || folder.isStandalone || folder.remoteHost) continue;
    const cwd = normalizeProjectFolder(folder.cwd || "") || "";
    const detail = row.detail || resolveSidebarProjectDetail(row.key, folder, spDetails) || {};
    const notePath = resolveBoundNotePath(row.key, folder);
    const id = folder.id || folder.name;
    const regName = cwd ? projectNameForFolder(settings, cwd) : "";
    const entryName = regName || folder.name || folder.rawBaseName || id;
    const entry = {
      id,
      name: entryName,
      cwd,
      notePath,
      priority: String(detail.priority || "").trim(),
      pinned: Boolean(detail.pinned),
      hidden: false,
      detail,
      sessions: Array.isArray(folder.sessions) ? folder.sessions : [],
    };
    entryMap.set(entry.name.toLowerCase(), entry);
    if (notePath) byNotePath.set(notePath, entry);
    const rk = cwd ? pathKey(normalizeProjectRoot(cwd) || cwd) : "";
    if (rk) byRootKey.set(rk, entry);
  }

  for (const file of app?.vault?.getMarkdownFiles?.() || []) {
    const fm = app?.metadataCache?.getFileCache?.(file)?.frontmatter;
    if (!fm || fm.private === true || String(fm.type || "").trim().toLowerCase() !== "project") continue;
    const rawCwd = normalizeProjectFolder(fm["project-folder"] || fm.cwd || "") || "";
    const name = String(fm["project-name"] || "").trim() || file.basename || "";
    const rk = rawCwd ? pathKey(normalizeProjectRoot(rawCwd) || rawCwd) : "";
    const existing = byNotePath.get(file.path) || (rk && byRootKey.get(rk)) || (name && entryMap.get(name.toLowerCase())) || null;
    if (existing) {
      if (!existing.notePath) existing.notePath = file.path;
      byNotePath.set(file.path, existing);
      continue;
    }
    if (rawCwd && isTempPath(rawCwd)) continue;
    const stub = { id: `note:${file.path}`, name: name || file.basename, cwd: rawCwd, notePath: file.path };
    if (isSidebarProjectHidden(stub, spDetails)) continue;
    const detail = resolveSidebarProjectDetail(sidebarProjectKey(stub), stub, spDetails) || {};
    const entry = {
      ...stub,
      priority: String(detail.priority || "").trim(),
      pinned: Boolean(detail.pinned),
      hidden: false,
      detail,
      sessions: [],
    };
    entryMap.set(entry.name.toLowerCase(), entry);
    byNotePath.set(file.path, entry);
    if (rk) byRootKey.set(rk, entry);
  }

  const blockerStates = new Set(["error", "limit", "needs-approval"]);
  const activeJobList = Object.values(jobs || {}).filter((j) => j && activeJob(j));
  const projects = [];
  const visibleNameLower = new Set();
  for (const entry of entryMap.values()) {
    const meta = resolveEffectiveProjectMeta(entry.detail, entry.cwd);
    const rk = entry.cwd ? pathKey(normalizeProjectRoot(entry.cwd) || entry.cwd) : "";
    const hasSessionBlocker = entry.sessions.some((s) => blockerStates.has(String(s?.state || "")) && ((Number(s?.lastAt) || 0) >= liveCutoff || activeJob(s?.job)));
    const hasJobBlocker = activeJobList.some((j) => {
      if (j.state !== "needs-approval") return false;
      const jk = j.cwd ? pathKey(normalizeProjectRoot(j.cwd) || j.cwd) : "";
      if (rk && jk && (jk === rk || jk.startsWith(`${rk}/`))) return true;
      return Boolean(j.project && String(j.project).trim().toLowerCase() === entry.name.toLowerCase());
    });
    visibleNameLower.add(entry.name.toLowerCase());
    projects.push({
      id: entry.id,
      name: entry.name,
      cwd: entry.cwd,
      notePath: entry.notePath,
      priority: entry.priority,
      pinned: entry.pinned,
      hidden: false,
      ruleFile: meta.ruleFile || "",
      goals: String(meta.goalsPreview || "").slice(0, 240),
      nonGoals: String(meta.nonGoalsPreview || "").slice(0, 200),
      ruleSummary: String(meta.ruleSummary || "").slice(0, 160),
      hasLiveBlocker: Boolean(hasSessionBlocker || hasJobBlocker),
    });
  }

  const hiddenPathSet = new Set();
  const hiddenNameSet = new Set();
  for (const [dKey, detail] of Object.entries(spDetails || {})) {
    if (!detail?.hidden) continue;
    const keyCwd = dKey.startsWith("path:") ? dKey.slice(5) : "";
    const rawHidden = String(detail.folder?.cwd || keyCwd || "").trim().replace(/\\/g, "/").replace(/\/+$/, "");
    const hCwd = normalizeProjectFolder(rawHidden) || (rawHidden.startsWith("/") ? rawHidden : "");
    if (hCwd) addMacPathAliases(hCwd, hiddenPathSet);
    const candidates = [
      detail.folder?.name,
      typeof detail.hidden === "string" ? detail.hidden : "",
      dKey.startsWith("project:") ? dKey.slice(8) : "",
    ];
    for (const c of candidates) {
      const clean = String(c || "").replace(/\s*\([^)]*\)\s*$/, "").trim();
      if (clean && !visibleNameLower.has(clean.toLowerCase())) hiddenNameSet.add(clean);
    }
  }

  const metaCutoff = now - Math.max(Number(days) || 45, 7) * 86400000;
  const assignedBySid = {};
  const highlightCandidates = [];
  for (const [sid, m] of usage?.meta?.entries?.() || []) {
    if (!m || !sid || m.parentSid || m.isSubagent || m.isSideQuestion || isDelegatedSession(usage, sid, m.agent)) continue;
    const lastAt = Number(m.lastAt) || 0;
    if (lastAt && lastAt < metaCutoff) continue;
    if (m.assignedProject && (m.assignedProject.root || m.assignedProject.name)) {
      assignedBySid[sid] = {
        name: String(m.assignedProject.name || "").trim(),
        root: normalizeProjectFolder(m.assignedProject.root || "") || "",
      };
    }
    highlightCandidates.push({ sid, m, lastAt });
  }
  if (highlightCandidates.length > 1500) {
    highlightCandidates.sort((a, b) => b.lastAt - a.lastAt);
    highlightCandidates.length = 1500;
  }
  const sessionHighlights = {};
  for (const { sid, m, lastAt } of highlightCandidates) {
    const rounds = Array.isArray(m.rounds) ? m.rounds : [];
    const lastRound = [...rounds].reverse().find((r) => r && !r.isBtw && r.said);
    const excerpt = sanitizeSessionHighlightExcerpt(lastRound?.said || m.lastText || "");
    const model = String(m.model || "").trim();
    const err = Boolean(m.state === "error" || m.err);
    const limit = m.state === "limit";
    const liveBlocker = Boolean(lastAt >= liveCutoff && blockerStates.has(String(m.state || "")));
    if (excerpt || model || err || limit || liveBlocker) {
      sessionHighlights[sid] = {
        ...(excerpt ? { excerpt } : {}),
        ...(model ? { model } : {}),
        ...(err ? { err: true } : {}),
        ...(limit ? { limit: true } : {}),
        ...(liveBlocker ? { liveBlocker: true } : {}),
      };
    }
  }

  const folderEntries = projectFolderEntries(settings);
  const journalLinks = journalFolderLinks(settings)
    .flatMap((link) => {
      if (!canLinkJournalFolder(settings, link, folderEntries)) return [];
      const source = normalizeProjectFolder(link.source);
      const entry = folderEntries.find((e) => e.name === link.name && sameFolder(e.path, link.path));
      return source && entry ? [{ source, name: entry.name, path: entry.path }] : [];
    })
    .sort((a, b) => b.source.length - a.source.length || pathKey(a.source).localeCompare(pathKey(b.source)));

  const hiddenPaths = [...hiddenPathSet].sort();
  const hiddenNames = [...hiddenNameSet].sort();
  const sigParts = projects
    .map((p) => `${p.name}|${pathKey(p.cwd)}|${p.priority}|${p.pinned ? 1 : 0}|0`)
    .sort();
  const jlSig = journalLinks.length
    ? `jl:${journalLinks.map((l) => `${pathKey(l.source)}=>${l.name}|${pathKey(l.path)}`).sort().join(",")}`
    : "";
  const sig = [...sigParts, `hp:${hiddenPaths.join(",")}`, `hn:${hiddenNames.join(",")}`, ...(jlSig ? [jlSig] : [])].join(";");

  return {
    schemaVersion: 1,
    generatedAt: now,
    projects,
    hiddenPaths,
    hiddenNames,
    assignedBySid,
    sessionHighlights,
    journalLinks,
    sig,
  };
}
