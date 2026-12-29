// Session grouping, live status bucketing, project identity attribution, and role-agent selection.

import { AGENTS, AGENT_ORDER } from "../constants.js";
import { t } from "../i18n.js";
import { isTempPath, normalizeProjectFolder, pathKey } from "../infra/platform.js";
import { sessionProjectIdentity, sessionProjectName, normalizeProjectRoot, disambiguateProjectLabels } from "../host/session-paths.js";
import { canonicalSidebarProjectKey, readSidebarProjectDetail, sessionProjectResolver, sidebarProjectKey, sidebarProjectKeyVariants } from "./folders.js";
import { activeJob } from "../delegation/workflow.js";

export const STANDALONE_PROJECT_ID = "__standalone__";

const RUNNING_STATES = new Set(["run", "starting", "running", "busy"]);
const ATTENTION_STATES = new Set(["needs-approval", "error", "limit"]);
export const WAIT_ACTIVE_MS = 30 * 60e3;

export function normalizeJobState(job) {
  if (!job) return "idle";
  if (job.state === "needs-approval") return "needs-approval";
  if (job.state === "starting" || job.state === "running") return "run";
  return job.state || "idle";
}

export function isWaitingSession(session, now = Date.now(), { maxWaitAgeMs = WAIT_ACTIVE_MS } = {}) {
  if (!session) return false;
  const st = session.state || "idle";
  if (st === "needs-approval" || st === "queued") return true;
  if (st !== "wait" && st !== "quiet") return false;
  if (session.job && activeJob(session.job)) return true;
  if (session.parentSid) return false;
  if (!session.lastAt) return true;
  return now - session.lastAt <= maxWaitAgeMs;
}

export function isActiveNowSession(session, now = Date.now(), opts = {}) {
  if (!session) return false;
  const st = session.state || "idle";
  if (RUNNING_STATES.has(st) || ATTENTION_STATES.has(st)) return true;
  return isWaitingSession(session, now, opts);
}

function stateRank(state) {
  if (state === "needs-approval") return 0;
  if (RUNNING_STATES.has(state)) return 1;
  if (state === "error" || state === "limit") return 2;
  if (state === "wait" || state === "quiet") return 3;
  if (state === "queued") return 4;
  if (state === "done" || state === "cancelled") return 6;
  return 5;
}

/** 「现在」按状态分组的固定顺序、徽章颜色与是否算「要你处理」。 */
const NOW_STATUS_BUCKETS = [
  { id: "waiting", label: "等你", tone: "wait", attention: true },
  { id: "pending", label: "⏳ 待认领", tone: "wait", attention: false },
  { id: "running", label: "在跑", tone: "live", attention: false },
  { id: "error", label: "异常", tone: "error", attention: true },
];

/**
 * Which status bucket a live row belongs to. Pending jobs (dispatched but no
 * session claimed them yet) are checked first: their job state reads
 * "starting" and would otherwise look like a running session.
 */
export function nowStatusOf(session, now = Date.now()) {
  if (!session) return "";
  if (session.isPendingJob) return "pending";
  const st = session.state || "idle";
  if (st === "error" || st === "limit") return "error";
  if (RUNNING_STATES.has(st)) return "running";
  if (isWaitingSession(session, now)) return "waiting";
  return "";
}

/** Group live sessions and active jobs into the 「现在」 status buckets, empty ones dropped. */
export function buildNowStatusGroups(sessions = [], { jobs = {}, agentEnabled = () => true, now = Date.now() } = {}) {
  const merged = mergeSessionsWithJobs(sessions, jobs, agentEnabled);
  const buckets = new Map(NOW_STATUS_BUCKETS.map((b) => [b.id, { ...b, sessions: [] }]));
  for (const s of merged) {
    const id = nowStatusOf(s, now);
    if (id) buckets.get(id).sessions.push(s);
  }
  const out = [];
  for (const g of buckets.values()) {
    if (!g.sessions.length) continue;
    g.sessions.sort((a, b) => stateRank(a.state) - stateRank(b.state) || (b.lastAt || 0) - (a.lastAt || 0));
    out.push(g);
  }
  return out;
}

function resolveDirectProjectIdentity(session) {
  const identity = sessionProjectIdentity(session);
  if (identity.root) return identity;
  const raw = String(session?.project || "").trim();
  if (raw && raw !== "?" && raw !== "~") return { name: raw, root: "" };
  return { name: "", root: "" };
}

function resolveProjectIdentity(session, bySid = null) {
  const direct = resolveDirectProjectIdentity(session);
  if (direct.name) return direct;
  let curSid = session?.parentSid || "";
  const seen = new Set(session?.sid ? [session.sid] : []);
  for (let depth = 0; depth < 4 && curSid && !seen.has(curSid); depth++) {
    seen.add(curSid);
    const parent = bySid?.get?.(curSid);
    if (!parent) break;
    const found = resolveDirectProjectIdentity(parent);
    if (found.name) return found;
    curSid = parent.parentSid || "";
  }
  const pRoot = normalizeProjectRoot(session?.parentCwd || "");
  if (pRoot) return { name: sessionProjectName(pRoot), root: pRoot };
  return { name: "", root: "" };
}

export function resolveSessionProject(session, bySid = null) {
  return resolveProjectIdentity(session, bySid).name;
}

/** @param {any[]} [sessions] @param {any} [jobs] @param {(agent: string) => boolean} [agentEnabled] */
export function mergeSessionsWithJobs(sessions = [], jobs = {}, agentEnabled = () => true) {
  const out = [];
  const seenKey = new Set();
  const jobBySid = new Map();
  for (const job of Object.values(jobs || {})) {
    if (!job || !agentEnabled(job.agent)) continue;
    if (job.sessionId) jobBySid.set(`${job.agent}:${job.sessionId}`, job);
  }
  for (const s of sessions || []) {
    if (!s || !agentEnabled(s.agent)) continue;
    const key = `${s.agent}:${s.sid}`;
    const job = s.job || jobBySid.get(key) || null;
    const state = job && activeJob(job) ? normalizeJobState(job) : (s.state || "idle");
    out.push({ ...s, state, job: job || s.job || null });
    seenKey.add(key);
  }
  for (const job of Object.values(jobs || {})) {
    if (!job || !agentEnabled(job.agent)) continue;
    if (!activeJob(job)) continue;
    const sid = job.sessionId || job.id;
    const key = `${job.agent}:${sid}`;
    if (seenKey.has(key)) continue;
    seenKey.add(key);
    out.push({
      sid,
      agent: job.agent,
      title: job.name || AGENTS[job.agent]?.name || job.agent,
      text: job.blockText || job.question || "",
      cwd: job.cwd || "",
      remoteHost: job.remoteHost || "",
      ...(job.assignedProject ? { assignedProject: job.assignedProject } : {}),
      app: job.app || "",
      state: normalizeJobState(job),
      step: job.step || (job.handoff ? t("等你在客户端发出") : t("正在启动会话…")),
      lastAt: job.endedAt || job.startedAt || Date.now(),
      tokens: job.tokens || 0,
      model: job.model || "",
      job,
      isPendingJob: true,
    });
  }
  return out;
}

export function orderNowSessions(items = [], settings = {}) {
  const hidden = settings?.nowHidden || {};
  const order = settings?.nowOrder || [];
  return (items || [])
    .filter((x) => x && !hidden[x.sid])
    .map((x, i) => ({ x, i, k: order.indexOf(x.sid) }))
    .sort((a, b) => {
      if (a.k < 0 && b.k < 0) return a.i - b.i;
      if (a.k < 0) return -1;
      if (b.k < 0) return 1;
      return a.k - b.k;
    })
    .map((o) => o.x);
}

/**
 * Group live/recent sessions and active jobs by workspace project for P0 process management.
 * @param {any[]} [sessions]
 * @param {{ jobs?: any, agentEnabled?: any, now?: number, projectFolders?: Record<string, any>, settings?: Record<string, any>, clientProjects?: any, resolve?: any }} [opts]
 */
export function buildProjectGroups(sessions = [], {
  jobs = {}, agentEnabled = () => true, now = Date.now(), projectFolders = {},
  settings = { projectFolders }, clientProjects, resolve = sessionProjectResolver(settings, clientProjects),
} = {}) {
  const merged = mergeSessionsWithJobs(sessions, jobs, agentEnabled);
  const bySid = new Map(merged.map((s) => [s.sid, s]));
  const byProj = new Map();
  for (const s of merged) {
    const result = resolve(s);
    const fallback = result.projectName ? null : resolveProjectIdentity(s, bySid);
    const rawBase = result.projectName || fallback.name;
    const root = result.dispatchRoot || fallback?.root || "";
    const assigned = result.matchedBy === "assigned";
    const baseName = s.remoteHost && rawBase ? `${s.remoteHost}:${rawBase}` : rawBase;
    const key = result.projectId || (root ? sidebarProjectKey({ cwd: root, remoteHost: s.remoteHost })
      : baseName ? `name:${baseName}` : (s.remoteHost ? `${STANDALONE_PROJECT_ID}:${s.remoteHost}` : STANDALONE_PROJECT_ID));
    let g = byProj.get(key);
    if (!g) {
      g = {
        id: baseName || (s.remoteHost ? `${STANDALONE_PROJECT_ID}:${s.remoteHost}` : STANDALONE_PROJECT_ID),
        name: baseName || t("独立会话"),
        baseName,
        rawBaseName: rawBase,
        root,
        key,
        remoteHost: s.remoteHost || "",
        isStandalone: !baseName,
        cwds: [],
        agents: [],
        sessions: [],
        activeJobIds: [],
        latestAt: 0,
        counts: { running: 0, waiting: 0, attention: 0, error: 0, limit: 0, queued: 0, total: 0 },
      };
      byProj.set(key, g);
    } else if (assigned && !s.remoteHost) {
      g.baseName = baseName;
      g.rawBaseName = rawBase;
    }
    g.sessions.push(s);
    if (root && !g.cwds.some((c) => pathKey(c) === pathKey(root))) g.cwds.push(root);
    if (s.agent && !g.agents.includes(s.agent)) g.agents.push(s.agent);
    if (s.job && activeJob(s.job) && !g.activeJobIds.includes(s.job.id)) g.activeJobIds.push(s.job.id);
    if ((s.lastAt || 0) > g.latestAt) g.latestAt = s.lastAt || 0;
    const st = s.state || "idle";
    g.counts.total += 1;
    if (RUNNING_STATES.has(st)) g.counts.running += 1;
    if (isWaitingSession(s, now)) g.counts.waiting += 1;
    if (ATTENTION_STATES.has(st)) g.counts.attention += 1;
    if (st === "error") g.counts.error += 1;
    if (st === "limit") g.counts.limit += 1;
    if (st === "queued") g.counts.queued += 1;
  }

  const groups = [...byProj.values()];
  const namedBuckets = groups.filter((g) => !g.isStandalone);
  const nameCounts = new Map();
  for (const g of namedBuckets) nameCounts.set(g.baseName, (nameCounts.get(g.baseName) || 0) + 1);
  const labels = disambiguateProjectLabels(namedBuckets);
  for (const g of namedBuckets) {
    if ((nameCounts.get(g.baseName) || 0) > 1) {
      g.id = g.root || g.key;
      g.name = labels.get(g.key) || g.baseName;
    } else {
      g.id = g.baseName;
      g.name = g.baseName;
    }
  }
  for (const g of groups) {
    delete g.baseName;
    delete g.root;
    delete g.key;
    g.agents.sort((a, b) => AGENT_ORDER.indexOf(a) - AGENT_ORDER.indexOf(b));
    g.sessions.sort((a, b) => stateRank(a.state) - stateRank(b.state) || (b.lastAt || 0) - (a.lastAt || 0));
  }
  groups.sort((a, b) => {
    const att = (b.counts.attention > 0 ? 1 : 0) - (a.counts.attention > 0 ? 1 : 0);
    if (att) return att;
    const run = (b.counts.running > 0 ? 1 : 0) - (a.counts.running > 0 ? 1 : 0);
    if (run) return run;
    if (a.isStandalone !== b.isStandalone) return a.isStandalone ? 1 : -1;
    const wait = (b.counts.waiting > 0 ? 1 : 0) - (a.counts.waiting > 0 ? 1 : 0);
    if (wait) return wait;
    return (b.latestAt || 0) - (a.latestAt || 0) || a.name.localeCompare(b.name);
  });
  return groups;
}

/**
 * Plan collapsed/expanded recent session cards grouped by project under a strict card cap.
 * @param {any[]} [rows]
 * @param {{ expanded?: Set<any>, maxCards?: number, jobs?: any, settings?: Record<string, any>, clientProjects?: any, agentEnabled?: any }} [opts]
 */
export function planRecentProjectDisplay(rows = [], { expanded = new Set(), maxCards = 30, jobs = {}, settings = {}, clientProjects, agentEnabled = () => true } = {}) {
  const groups = buildProjectGroups(rows, { jobs, settings, clientProjects, agentEnabled }).slice(0, maxCards);
  let extraBudget = Math.max(0, maxCards - groups.length);
  let renderedCount = 0;
  const planned = groups.map((g) => {
    const isSingle = g.sessions.length === 1;
    const isExpanded = !isSingle && expanded.has(g.id);
    const extra = isExpanded ? Math.min(g.sessions.length - 1, extraBudget) : 0;
    extraBudget -= extra;
    const visibleItems = g.sessions.slice(0, 1 + extra);
    renderedCount += visibleItems.length;
    return {
      ...g,
      items: g.sessions,
      visibleItems,
      expanded: isExpanded,
      stacked: !isSingle && !isExpanded,
      unshownCount: Math.max(0, g.sessions.length - visibleItems.length),
    };
  });
  return {
    mode: "project",
    total: rows.length,
    renderedCount,
    hiddenCount: Math.max(0, rows.length - renderedCount),
    groups: planned,
  };
}

/**
 * Build a Codex-Desktop-style project folder tree merging live, recent, active jobs,
 * and registered `projectFolders` (including 0-session and 1-session folders).
 * @param {any[]} [liveSessions]
 * @param {any[]} [recentSessions]
 * @param {{ jobs?: any, projectFolders?: Record<string, any>, resolve?: any, agentEnabled?: any, now?: number, defaultLimit?: number }} [opts]
 */
export function buildProjectFolderTree(liveSessions = [], recentSessions = [], {
  jobs = {},
  projectFolders = {},
  resolve,
  agentEnabled = () => true,
  now = Date.now(),
  defaultLimit = 8,
} = {}) {
  const byKey = new Map();
  const addRow = (s) => {
    if (!s || !s.sid) return;
    const key = `${s.agent || ""}:${s.sid}`;
    const prev = byKey.get(key);
    byKey.set(key, prev ? { ...prev, ...s } : s);
  };
  for (const s of recentSessions || []) addRow(s);
  for (const s of liveSessions || []) addRow(s);

  const groups = buildProjectGroups([...byKey.values()], { jobs, agentEnabled, now, projectFolders, resolve });
  const byPathKey = new Map();
  for (const g of groups) {
    if (g.isStandalone || g.remoteHost) continue;
    for (const c of g.cwds || []) {
      const root = normalizeProjectRoot(c) || c;
      const pk = root ? pathKey(root) : "";
      if (pk && !byPathKey.has(pk)) byPathKey.set(pk, g);
    }
  }

  for (const [rawName, rawFolder] of Object.entries(projectFolders || {})) {
    const name = String(rawName || "").trim();
    const folder = normalizeProjectFolder(rawFolder);
    if (!name || !folder) continue;
    const normRoot = normalizeProjectRoot(folder) || folder;
    const pk = normRoot ? pathKey(normRoot) : "";
    const hit = byPathKey.get(pk);
    if (hit) {
      hit.registered = true;
      hit.cwd = folder;
    } else {
      // Reserve the registered name even when only its namesake has sessions.
      const namesake = groups.find(g => !g.registered && g.id === name && g.cwds.length);
      if (namesake) namesake.id = namesake.cwds[0];
      groups.push({
        id: name,
        name,
        rawBaseName: name,
        remoteHost: "",
        isStandalone: false,
        cwd: folder,
        cwds: [folder],
        agents: [],
        sessions: [],
        activeJobIds: [],
        latestAt: 0,
        registered: true,
        counts: { running: 0, waiting: 0, attention: 0, error: 0, limit: 0, queued: 0, total: 0 },
      });
    }
  }

  for (const g of groups) {
    g.cwd = g.cwd || g.cwds[0] || "";
    g.totalCount = g.sessions.length;
    g.defaultLimit = defaultLimit;
    g.registered = Boolean(g.registered);
  }

  groups.sort((a, b) => {
    if (a.isStandalone !== b.isStandalone) return a.isStandalone ? 1 : -1;
    const att = (b.counts.attention > 0 ? 1 : 0) - (a.counts.attention > 0 ? 1 : 0);
    if (att) return att;
    const run = (b.counts.running > 0 ? 1 : 0) - (a.counts.running > 0 ? 1 : 0);
    if (run) return run;
    const wait = (b.counts.waiting > 0 ? 1 : 0) - (a.counts.waiting > 0 ? 1 : 0);
    if (wait) return wait;
    const has = (b.sessions.length > 0 ? 1 : 0) - (a.sessions.length > 0 ? 1 : 0);
    if (has) return has;
    return (b.latestAt || 0) - (a.latestAt || 0) || a.name.localeCompare(b.name, "zh");
  });
  return groups;
}

export const RECENT_DAY_OPTIONS = [7, 30, 120];
export const SIDEBAR_PRIORITIES = ["A", "B", "C", ""];

/** Resolve validated day-window option (`7 | 30 | 120`) from plugin settings. */
export function resolveRecentDays(settings) {
  const v = Number(settings?.ui?.recentDays);
  return RECENT_DAY_OPTIONS.includes(v) ? v : 7;
}

/** Resolve validated day-window option (`7 | 30 | 120`) for sidebar Project Folders (defaults to 7). */
export function resolveProjectsDays(settings) {
  const v = Number(settings?.ui?.projectsDays);
  return RECENT_DAY_OPTIONS.includes(v) ? v : 7;
}

/** Hide a session from sidebar Now & Project Folders with retention >= 30 days (or active projectsDays window). */
export function dismissSidebarSession(settings, sid, now = Date.now()) {
  if (!settings || !sid) return false;
  const retentionDays = Math.max(30, resolveProjectsDays(settings));
  const cutoff = now - retentionDays * 86400000;
  const hidden = Object.fromEntries(Object.entries(settings.nowHidden || {}).filter(([, at]) => at > cutoff));
  hidden[sid] = now;
  settings.nowHidden = hidden;
  settings.nowOrder = (settings.nowOrder || []).filter((x) => x !== sid);
  return true;
}

function emptyProjectFolder({ id, name, rawBaseName = "", cwd, remoteHost = "", fromClient = false }) {
  return {
    id,
    name,
    rawBaseName: rawBaseName || name,
    cwd,
    remoteHost,
    counts: {},
    totalCount: 0,
    latestAt: 0,
    sessions: [],
    ...(fromClient ? { fromClient: true } : {}),
  };
}

/** Look up sidebar project detail metadata, accounting for macOS `/var` ↔ `/private/var` aliases and Windows drive casing. */
export function resolveSidebarProjectDetail(key, folder, details = {}) {
  return readSidebarProjectDetail(key, folder, details);
}

/** Determine whether a project is explicitly hidden in the sidebar Projects panel. */
export function isSidebarProjectHidden(folder, details = {}) {
  if (!folder || folder.isStandalone) return false;
  const key = sidebarProjectKey(folder);
  return Boolean(resolveSidebarProjectDetail(key, folder, details)?.hidden);
}

/**
 * Shared project-catalog builder consumed by both Sidebar Projects panel and Project Task Board,
 * merging live/recent session folders, registered `projectFolders`, user-added folders, pinned
 * placeholders, hidden exclusions, priority/pin buckets, and manual ordering.
 * @param {any[]} [liveSessions]
 * @param {any[]} [recentSessions]
 * @param {{ settings?: Record<string, any>, jobs?: any, agentEnabled?: any, now?: number, matches?: any, clientProjects?: any, excludeTempFolders?: boolean }} [opts]
 */
export function buildVisibleProjectRows(liveSessions = [], recentSessions = [], {
  settings = {},
  jobs = {},
  agentEnabled = () => true,
  now = Date.now(),
  matches = () => true,
  clientProjects = null,
  excludeTempFolders = true,
} = {}) {
  const sp = settings?.ui?.sidebarProjects || {};
  const details = sp.details && typeof sp.details === "object" ? sp.details : {};
  const order = sp.order && typeof sp.order === "object" ? sp.order : {};
  const manual = Array.isArray(sp.folders) ? sp.folders : [];
  const nowHidden = settings?.nowHidden && typeof settings.nowHidden === "object" ? settings.nowHidden : null;

  const clientProjectList = Array.isArray(clientProjects) ? clientProjects : null;
  const restrictToKnown = Boolean(clientProjectList && clientProjectList.length > 0);
  const resolve = sessionProjectResolver(settings, clientProjectList);
  const visibleSession = s => {
    if (s.remoteHost || !s.cwd || s.assignedProject?.root) return s;
    const resolved = resolve(s);
    if ((restrictToKnown || (excludeTempFolders && isTempPath(resolved.dispatchRoot || s.cwd))) && resolved.matchedBy === "cwd") {
      return { ...s, cwd: "", project: "", parentCwd: "" };
    }
    return s;
  };

  const keepSession = (s) => Boolean(s && !nowHidden?.[s.sid] && matches(s));
  const visibleJobs = [];
  for (const [jid, job] of Object.entries(jobs || {})) {
    const sid = job?.sessionId || job?.id || jid;
    if (nowHidden?.[sid] || nowHidden?.[jid]) continue;
    visibleJobs.push(job);
  }

  const folders = buildProjectFolderTree(
    (liveSessions || []).filter(keepSession).map(visibleSession),
    (recentSessions || []).filter(keepSession).map(visibleSession),
    {
      jobs: visibleJobs,
      resolve,
      projectFolders: settings?.projectFolders || {},
      agentEnabled,
      now,
    },
  ).filter(matches);

  const byKey = new Map();
  const hasVariantKey = (key, folder) => sidebarProjectKeyVariants(key, folder).some((k) => byKey.has(k));
  for (const folder of folders) {
    const key = sidebarProjectKey(folder);
    if (!hasVariantKey(key, folder)) byKey.set(key, folder);
  }

  if (matches({})) {
    const usedIds = new Set([...byKey.values()].map((f) => String(f.id || "")));
    for (const cwd of manual) {
      if (!cwd) continue;
      const folder = { id: cwd, name: "", cwd };
      const key = sidebarProjectKey(folder);
      if (hasVariantKey(key, folder)) continue;
      const base = cwd.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || cwd;
      const id = usedIds.has(base) ? cwd : base;
      usedIds.add(id);
      byKey.set(key, emptyProjectFolder({ id, name: base, rawBaseName: base, cwd }));
    }
    for (const cp of clientProjectList || []) {
      const cwd = normalizeProjectFolder(cp?.cwd);
      if (!cwd || resolve({ cwd }).matchedBy === "journal-link") continue;
      const rawBaseName = cp.rawBaseName || cwd.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || cwd;
      const name = cp.name || rawBaseName;
      const probe = { id: name, name, rawBaseName, cwd };
      const key = sidebarProjectKey(probe);
      if (hasVariantKey(key, probe)) continue;
      const id = usedIds.has(name) ? cwd : name;
      usedIds.add(id);
      byKey.set(key, emptyProjectFolder({ id, name, rawBaseName, cwd, fromClient: true }));
    }
  }

  for (const [key, detail] of Object.entries(details)) {
    if (detail?.pinned && detail.folder && matches(detail.folder)) {
      const normKey = sidebarProjectKey(detail.folder);
      if (!hasVariantKey(key, detail.folder) && !hasVariantKey(normKey, detail.folder)) {
        byKey.set(normKey, emptyProjectFolder(detail.folder));
      }
    }
  }

  const groups = Array.from({ length: 9 }, () => []);
  for (const [key, folder] of byKey) {
    const detail = resolveSidebarProjectDetail(key, folder, details) || {};
    if (detail.hidden) continue;
    const priority = SIDEBAR_PRIORITIES.includes(detail.priority) ? detail.priority : "";
    const group = folder.isStandalone ? 8 : (detail.pinned ? 0 : 4) + SIDEBAR_PRIORITIES.indexOf(priority);
    groups[group].push({ folder, key, group, priority, detail });
  }

  for (const [group, items] of groups.entries()) {
    const position = new Map();
    for (const [index, rawKey] of (order[group] || []).entries()) {
      if (!position.has(rawKey)) position.set(rawKey, index);
      const canon = canonicalSidebarProjectKey(rawKey);
      if (canon && !position.has(canon)) position.set(canon, index);
    }
    const orderIdx = (item) => {
      for (const k of sidebarProjectKeyVariants(item.key, item.folder)) {
        if (position.has(k)) return position.get(k);
        const canon = canonicalSidebarProjectKey(k);
        if (position.has(canon)) return position.get(canon);
      }
      return Number.MAX_SAFE_INTEGER;
    };
    items.sort((a, b) => orderIdx(a) - orderIdx(b)
      || (b.folder.latestAt || 0) - (a.folder.latestAt || 0)
      || a.folder.name.localeCompare(b.folder.name));
  }

  return { rows: groups.flat(), groups, byKey, details, order };
}

export function resolveRoleAgent(
  preferredAgent,
  { availableAgents = [], limitAgents = new Set(), uninstalledAgents = new Set(), usageCounts = null, fallbackAgent = "" } = {},
) {
  const pool = availableAgents.length ? availableAgents : ["claude"];
  const isHealthy = (id) => Boolean(id && pool.includes(id) && !uninstalledAgents.has(id) && !limitAgents.has(id));
  if (isHealthy(preferredAgent)) {
    return { agent: preferredAgent, fallbackFrom: "", limited: false, uninstalled: false };
  }
  const healthy = pool.filter((id) => isHealthy(id));
  if (healthy.length) {
    let pick = healthy[0];
    if (usageCounts instanceof Map) {
      let minUse = Infinity;
      for (const id of healthy) {
        const count = usageCounts.get(id) || 0;
        if (count < minUse) { minUse = count; pick = id; }
      }
    }
    return {
      agent: pick,
      fallbackFrom: preferredAgent && preferredAgent !== pick ? preferredAgent : "",
      limited: Boolean(preferredAgent && limitAgents.has(preferredAgent)),
      uninstalled: Boolean(preferredAgent && uninstalledAgents.has(preferredAgent)),
    };
  }
  const installed = pool.filter((id) => !uninstalledAgents.has(id));
  const installedPick = installed.includes(preferredAgent) ? preferredAgent : (installed[0] || "");
  if (installedPick) {
    return {
      agent: installedPick,
      fallbackFrom: preferredAgent && preferredAgent !== installedPick ? preferredAgent : "",
      limited: limitAgents.has(installedPick) || Boolean(preferredAgent && limitAgents.has(preferredAgent)),
      uninstalled: Boolean(preferredAgent && uninstalledAgents.has(preferredAgent)),
    };
  }
  const kept = preferredAgent && pool.includes(preferredAgent)
    ? preferredAgent
    : (fallbackAgent && pool.includes(fallbackAgent) ? fallbackAgent : pool[0]);
  return {
    agent: kept,
    fallbackFrom: preferredAgent && preferredAgent !== kept ? preferredAgent : "",
    limited: limitAgents.has(kept),
    uninstalled: uninstalledAgents.has(kept),
  };
}
