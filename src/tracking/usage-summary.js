// Agent Deck — per-day summary aggregation and live/recent session views.

import { unionSegs } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { pathKey } from "../infra/platform.js";
import { formatHostProjectLabel } from "../remote-ssh/host-labels.js";
import {
  disambiguateProjectLabels,
  isPlaceholderClientTitle,
  isScratchCwd,
  normalizeProjectRoot,
  projectName,
  sessionProjectIdentity,
} from "../host/session-paths.js";
import { resolveSessionDisplayTitle } from "../core/session-title-core.js";

export const AI_IDLE = 5;            // minutes between two events still counted as one working span
const LIVE_STALE = 90 * 1000; // a running session with no new event for this long reads as quiet
const CLAUDE_RUN_STALE = 20 * 60 * 1000;
const CLAUDE_RUNNING = new Set(["run", "running", "starting", "busy"]);

function claudeSessionState(usage, sid, state, at, now, timeout = CLAUDE_RUN_STALE) {
  if (!CLAUDE_RUNNING.has(state)) return state;
  if (usage.isArchived(sid)) return "done";
  const transcriptAt = usage.claudeLogActivity?.get(sid);
  const desktopAt = usage.deskBySid?.get(sid)?.active || 0;
  if (transcriptAt === null || now - Math.max(at, transcriptAt || 0, desktopAt) >= timeout) return "quiet";
  return state;
}

function cleanLive(v, now = Date.now()) {
  if (!v) return v;
  if (v.state === "run" && now - (v.at || 0) > LIVE_STALE) v.quiet = true;
  else v.quiet = false;
  return v;
}

export function resolveParentInfo(usage, meta) {
  let parentTitle = meta?.parentTitle || "";
  let parentCwd = "";
  let curSid = meta?.parentSid || meta?.sideParentSid || "";
  const seen = new Set(meta?.sid ? [meta.sid] : []);
  for (let depth = 0; depth < 4 && curSid && !seen.has(curSid); depth++) {
    seen.add(curSid);
    const pm = usage.meta.get(curSid);
    if (!pm) break;
    if (!parentTitle) parentTitle = pm.title || usage.titles.get(pm.sid) || "";
    if (!parentCwd && normalizeProjectRoot(pm.cwd)) parentCwd = pm.cwd;
    if (parentTitle && parentCwd) break;
    curSid = pm.parentSid || pm.sideParentSid || "";
  }
  return { parentTitle, parentCwd };
}

// Child executions of agents that nest them are shown under their parent only.
const isNestedChild = (usage, agent, sid) =>
  Boolean(getAgentCapability(agent).nestChildExecutions && usage.isSubagentSession?.(sid));

/** Index `usage.files` by `sid` (covering both `fc.sid` and `fc.lives`) in a single O(N) pass. */
export function buildFilesBySid(files) {
  const bySid = new Map();
  if (!(files instanceof Map)) return bySid;
  const add = (sid, fc) => {
    if (!sid) return;
    let arr = bySid.get(sid);
    if (!arr) {
      arr = [fc];
      bySid.set(sid, arr);
    } else if (arr[arr.length - 1] !== fc) {
      arr.push(fc);
    }
  };
  for (const fc of files.values()) {
    if (!fc) continue;
    if (fc.sid) add(fc.sid, fc);
    if (fc.lives instanceof Map) {
      for (const sid of fc.lives.keys()) add(sid, fc);
    }
  }
  return bySid;
}

// Titles may belong to a different file or day. Resolve them in discovery
// order even when the caller only needs a subset of days.
function collectDayFiles(usage, keys) {
  const byDay = new Map();
  for (const key of keys) byDay.set(key, []);
  for (const fc of usage.files.values()) {
    if (!fc.lives?.size && fc.sid && usage.delegatedOwnerOf(fc.sid, fc.agent)) continue;
    for (const [sid, title] of fc.titles) {
      if (usage.clientTitles.has(sid) && !usage.titles.has(sid) && !usage.customTitles.has(sid) && title && !isPlaceholderClientTitle(title)) {
        usage.titles.set(sid, title);
      }
    }
    if (byDay.size < fc.days.size) {
      for (const [key, files] of byDay) if (fc.days.has(key)) files.push(fc);
    } else {
      for (const key of fc.days.keys()) byDay.get(key)?.push(fc);
    }
  }
  return byDay;
}

export function summarizeDay(usage, key, batch = null) {
  const sessions = new Map();
  const files = batch ? (batch.files ??= collectDayFiles(usage, batch.keys)) : collectDayFiles(usage, new Set([key]));
  const dayFiles = files.get(key) || [];
  const asked = {};
  let prompts = 0;
  for (const fc of dayFiles) {
    const day = fc.days.get(key);
    let fileHasVisible = false;
    for (const [sid, s] of day.sess) {
      if (usage.delegatedOwnerOf(sid, s.agent || fc.agent)) continue;
      fileHasVisible = true;
      const cur = sessions.get(sid);
      if (cur) {
        cur.ts.push(...s.ts);
        if (cur.text.length < 300 && s.text) cur.text += (cur.text ? " / " : "") + s.text;
        if (!cur.remoteHost && (s.remoteHost || fc.remoteHost)) cur.remoteHost = s.remoteHost || fc.remoteHost;
      } else {
        const rh = s.remoteHost || fc.remoteHost || "";
        sessions.set(sid, { sid, proj: s.proj, cwd: s.cwd, app: s.app, agent: s.agent, ...(rh ? { remoteHost: rh } : {}), ts: [...s.ts], text: s.text, min: 0, out: 0, fresh: 0, cached: 0, segs: [] });
      }
    }
    if (fileHasVisible) {
      prompts += day.prompts;
      asked[fc.agent] = (asked[fc.agent] || 0) + day.prompts;
    }
  }
  if (!sessions.size) return null;
  const res = { wall: 0, agent: 0, sessions: sessions.size, prompts, calls: 0, out: 0, fresh: 0, cached: 0, segs: [], proj: Object.create(null), models: {}, list: [], by: {} };
  const spans = [];
  const projEntries = new Map();
  const projectsByCwd = batch?.projects || new Map();
  for (const s of sessions.values()) {
    const meta = usage.meta.get(s.sid);
    const { parentCwd } = meta ? usage._resolveParentInfo(meta) : { parentCwd: "" };
    const remoteHost = s.remoteHost || meta?.remoteHost || "";
    let identity = !meta?.assignedProject && projectsByCwd.get(s.cwd);
    if (!identity) {
      identity = sessionProjectIdentity({ cwd: s.cwd, remoteHost, assignedProject: meta?.assignedProject });
      if (!meta?.assignedProject) projectsByCwd.set(s.cwd, identity);
    }
    const { root: ownRoot, name, assigned } = identity;
    const effCwd = assigned ? ownRoot : (ownRoot ? s.cwd : parentCwd || s.cwd);
    const effRoot = ownRoot || normalizeProjectRoot(parentCwd);
    s._effCwd = effCwd;
    s._effRoot = effRoot;
    s.remoteHost = remoteHost;
    const baseLabel = name || (effRoot ? projectName(effRoot) : s.proj);
    s.label = formatHostProjectLabel(remoteHost, baseLabel, usage.settings);
    if (!effRoot && isScratchCwd(s.cwd)) {
      const title = resolveSessionDisplayTitle({ sid: s.sid, text: s.text }, {
        usage,
        meta,
        autoTitles: usage.settings?.menuBarAutoTitles,
        max: 24,
        preferUsage: true,
      });
      if (title) s.label = formatHostProjectLabel(remoteHost, title, usage.settings);
    }
    const rootKey = effRoot ? pathKey(effRoot) : "";
    const disambigKey = rootKey ? (remoteHost ? `${remoteHost}:${rootKey}` : rootKey) : "";
    s._disambigKey = disambigKey;
    if (disambigKey && (assigned || !projEntries.has(disambigKey))) {
      projEntries.set(disambigKey, { key: disambigKey, baseName: s.label, root: effRoot });
    }
  }
  const disambiguated = disambiguateProjectLabels([...projEntries.values()]);
  for (const s of sessions.values()) {
    if (s._disambigKey && disambiguated.has(s._disambigKey)) s.label = disambiguated.get(s._disambigKey);
    s.ts.sort((a, b) => a - b);
    let a = s.ts[0], b = a + 1;
    const g = (res.by[s.agent] ||= { wall: 0, agent: 0, out: 0, fresh: 0, cached: 0, segs: [], calls: 0, prompts: asked[s.agent] || 0, models: {} });
    const push = () => {
      spans.push([a, b]); s.segs.push([a, b]); s.min += b - a; res.agent += b - a; g.agent += b - a; g.segs.push([a, b]);
      const pj = (res.proj[s.label] ||= { min: 0, out: 0, cwd: s._effCwd || s.cwd, ...(s.remoteHost ? { remoteHost: s.remoteHost } : {}), agents: {} });
      pj.min += b - a; pj.agents[s.agent] = (pj.agents[s.agent] || 0) + b - a;
    };
    for (const tm of s.ts.slice(1)) {
      if (tm - b <= AI_IDLE) b = Math.max(b, tm);
      else { push(); a = tm; b = tm + 1; }
    }
    push();
  }
  res.segs = unionSegs(spans);
  res.wall = Math.round(res.segs.reduce((n, [a, b]) => n + b - a, 0));
  const seen = new Set();
  for (const fc of dayFiles) {
    for (const [id, m] of fc.msgs) {
      if (m.key !== key || seen.has(id) || usage.delegatedOwnerOf(m.sid, fc.agent)) continue;
      seen.add(id);
      const nCalls = Math.max(1, Number(m.calls) || 1);
      res.calls += nCalls; res.out += m.out; res.fresh += m.fresh; res.cached += m.cached;
      (res.proj[sessions.get(m.sid)?.label || m.proj] ||= { min: 0, out: 0, agents: {} }).out += m.out;
      const liveModel = m.model && m.model !== "<synthetic>";
      if (sessions.has(m.sid)) {
        const ss = sessions.get(m.sid);
        const g = res.by[ss.agent];
        ss.out += m.out; ss.fresh += m.fresh; ss.cached += m.cached;
        g.out += m.out; g.calls += nCalls; g.fresh += m.fresh; g.cached += m.cached;
        if (liveModel) g.models[m.model] = (g.models[m.model] || 0) + m.out;
      }
      if (liveModel) res.models[m.model] = (res.models[m.model] || 0) + m.out;
    }
  }
  for (const g of Object.values(res.by)) {
    g.segs = unionSegs(g.segs);
    g.wall = Math.round(g.segs.reduce((n, [a, b]) => n + b - a, 0));
    g.agent = Math.round(g.agent);
  }
  for (const s of sessions.values()) {
    if (usage.isSideQuestionSession?.(s.sid)) continue;
    const m = usage.meta.get(s.sid) || {};
    res.list.push({
      ...(m.isSubagent && getAgentCapability(s.agent).nestChildExecutions ? { childExecution: true } : {}),
      ...(!s.remoteHost && m.assignedProject ? { assignedProject: m.assignedProject } : {}),
      sid: s.sid, agent: s.agent, dir: s.proj, cwd: s.cwd || m.cwd || "", app: s.app,
      ...(s.remoteHost ? { remoteHost: s.remoteHost } : {}),
      title: usage.titles.get(s.sid) || m.title || "", text: s.text.slice(0, 300),
      min: Math.round(s.min), out: s.out, fresh: s.fresh, cached: s.cached,
      turns: m.turns || 0, todo: m.todo || null,
      segs: s.segs.map(([a, b]) => [Math.round(a), Math.round(b)]),
    });
  }
  res.sessions = res.list.length;
  for (const x of res.list) if (res.by[x.agent]) res.by[x.agent].sessions = (res.by[x.agent].sessions || 0) + 1;
  res.wall = Math.round(res.wall); res.agent = Math.round(res.agent);
  res.segs = res.segs.map(([a, b]) => [Math.round(a), Math.round(b)]);
  for (const p of Object.values(res.proj)) { p.min = Math.round(p.min); p.out = Math.round(p.out); for (const k in p.agents || {}) p.agents[k] = Math.round(p.agents[k]); }
  res.list.sort((a, b) => (b.segs[b.segs.length - 1]?.[1] || 0) - (a.segs[a.segs.length - 1]?.[1] || 0));
  return res;
}

export function buildLiveSessions(usage, { since = 0, limit = 50, includeSideQuestions = false } = {}) {
  const out = [];
  const seen = new Set();
  const now = Date.now();
  const processLive = (fc, v) => {
    if (!v || !v.at || v.at < since) return;
    const sid = v.sid || fc.sid;
    if (seen.has(sid) || usage.delegatedOwnerOf(sid, fc.agent)) return;
    if (!includeSideQuestions && usage.isSideQuestionSession?.(sid)) return;
    if (isNestedChild(usage, fc.agent, sid)) return;
    const claude = fc.agent === "claude";
    if (claude && (usage.hidden(sid) || usage.claudeLogActivity?.get(sid) === null)) return;
    const meta = usage.meta.get(sid) || {};
    const live = { ...v };
    if (claude) {
      live.state = claudeSessionState(usage, sid, v.state, v.at, now, LIVE_STALE);
      live.quiet = live.state === "quiet";
      if (live.state !== v.state) live.step = "";
    } else {
      cleanLive(live, now);
      if (live.quiet && live.state === "run") live.state = "quiet";
      if (usage.hidden(sid) && !["run", "running", "starting"].includes(live.state)) return;
    }
    seen.add(sid);
    if (meta.parentSid) {
      const { parentTitle, parentCwd } = usage._resolveParentInfo(meta);
      if (parentTitle && !meta.parentTitle) meta.parentTitle = parentTitle;
      if (parentCwd && !meta.parentCwd) meta.parentCwd = parentCwd;
    }
    const remoteHost = meta.remoteHost || fc.remoteHost || "";
    out.push({
      ...meta,
      ...live,
      sid,
      agent: fc.agent,
      ...(remoteHost ? { remoteHost } : {}),
      cwd: v.cwd || (fc.lives?.size ? "" : fc.cwd),
      app: v.app || fc.app,
      title: usage.titles.get(sid) || v.title || meta.title || "",
      clientTitle: usage.hasClientTitle(sid),
      model: v.model || meta.model || "",
      tokens: (meta.out || 0) + (meta.fresh || 0),
      lastAt: v.at,
    });
  };
  for (const fc of usage.files.values()) {
    if (fc.lives?.size) {
      for (const v of fc.lives.values()) processLive(fc, v);
    } else if (fc.live) {
      processLive(fc, fc.live);
    }
  }
  return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, limit);
}

/** Resolve live session snapshots only for a targeted set of `sids`, avoiding full-history allocation. */
export function buildLiveForSids(usage, sids, { since = 0, includeSideQuestions = false } = {}) {
  const bySid = new Map();
  if (!(sids instanceof Set) || !sids.size) return bySid;
  const now = Date.now();
  const visit = (fc, v) => {
    if (!v || !v.at || v.at < since) return;
    const sid = v.sid || fc.sid;
    if (!sids.has(sid) || bySid.has(sid) || usage.delegatedOwnerOf(sid, fc.agent)) return;
    if (!includeSideQuestions && usage.isSideQuestionSession?.(sid)) return;
    if (isNestedChild(usage, fc.agent, sid)) return;
    const claude = fc.agent === "claude";
    if (claude && (usage.hidden(sid) || usage.claudeLogActivity?.get(sid) === null)) return;
    const meta = usage.meta.get(sid) || {};
    const live = { ...v };
    if (claude) {
      live.state = claudeSessionState(usage, sid, v.state, v.at, now, LIVE_STALE);
      live.quiet = live.state === "quiet";
      if (live.state !== v.state) live.step = "";
    } else {
      cleanLive(live, now);
      if (live.quiet && live.state === "run") live.state = "quiet";
      if (usage.hidden(sid) && !["run", "running", "starting"].includes(live.state)) return;
    }
    if (meta.parentSid) {
      const { parentTitle, parentCwd } = usage._resolveParentInfo(meta);
      if (parentTitle && !meta.parentTitle) meta.parentTitle = parentTitle;
      if (parentCwd && !meta.parentCwd) meta.parentCwd = parentCwd;
    }
    const remoteHost = meta.remoteHost || fc.remoteHost || "";
    bySid.set(sid, {
      ...meta,
      ...live,
      sid,
      agent: fc.agent,
      ...(remoteHost ? { remoteHost } : {}),
      cwd: v.cwd || (fc.lives?.size ? "" : fc.cwd),
      app: v.app || fc.app,
      title: usage.titles.get(sid) || v.title || meta.title || "",
      clientTitle: usage.hasClientTitle(sid),
      model: v.model || meta.model || "",
      tokens: (meta.out || 0) + (meta.fresh || 0),
      lastAt: v.at,
    });
  };
  for (const fc of usage.files.values()) {
    if (fc.lives?.size) {
      for (const v of fc.lives.values()) visit(fc, v);
    } else if (fc.live) {
      visit(fc, fc.live);
    }
  }
  return bySid;
}

export function buildRecentSessions(usage, { since = 0, limit = 100, agent = "", includeSideQuestions = false } = {}) {
  const out = [];
  const now = Date.now();
  for (const m of usage.meta.values()) {
    if (!m.lastAt || m.lastAt < since) continue;
    if (agent && m.agent !== agent) continue;
    if (usage.delegatedOwnerOf(m.sid, m.agent)) continue;
    if (!includeSideQuestions && usage.isSideQuestionSession?.(m.sid)) continue;
    if (isNestedChild(usage, m.agent, m.sid)) continue;
    const claude = m.agent === "claude";
    if (usage.hidden(m.sid) && (claude || !["run", "running", "starting"].includes(m.state))) continue;
    const state = claude
      ? claudeSessionState(usage, m.sid, m.state, m.lastAt, now)
      : (CLAUDE_RUNNING.has(m.state) && now - m.lastAt >= CLAUDE_RUN_STALE ? "quiet" : m.state);
    if (m.parentSid) {
      const { parentTitle, parentCwd } = usage._resolveParentInfo(m);
      if (parentTitle && !m.parentTitle) m.parentTitle = parentTitle;
      if (parentCwd && !m.parentCwd) m.parentCwd = parentCwd;
    }
    out.push({
      ...m,
      state,
      step: state === m.state ? m.step : "",
      title: usage.titles.get(m.sid) || m.title || "",
      clientTitle: usage.hasClientTitle(m.sid),
      tokens: (m.out || 0) + (m.fresh || 0),
    });
  }
  return out.sort((a, b) => b.lastAt - a.lastAt).slice(0, limit);
}
