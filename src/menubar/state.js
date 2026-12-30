// Agent Deck — macOS menu bar & sidebar snapshot builder + journal link parser.

import {
  AGENTS, AGENT_ORDER, dayKey, dayKeyToday, fmtMin, fmtTok, timeAgo, truncate, visibleMenuAgents,
} from "../constants.js";
import { projectName } from "../host/session-paths.js";
import { resolveSessionDisplayTitle } from "../core/session-title-core.js";
import { sessionDeepLink, isCliSession, isCodexDesktop } from "../delegation/session-launcher.js";
import { getAgentCapability, usesDeckSessionLink } from "../agent-registry.js";
import { t } from "../i18n.js";
import * as J from "../journal/index.js";
import {
  resolveSessionProject, isWaitingSession, isActiveNowSession,
  buildProjectGroups, buildNowStatusGroups, mergeSessionsWithJobs, orderNowSessions,
} from "../projects/workbench.js";
import { isAmbientSession } from "../delegation/staged-queue.js";
import { remoteHostLabel } from "../remote-ssh/host-labels.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import { withEffectiveDayCutoff } from "../journal/spiral-compat.js";

function menuStateLabel(state) {
  return t(({ run: "在跑", wait: "等你", quiet: "安静", "needs-approval": "等你允许", queued: "排队续跑", error: "出错", limit: "限额", recent: "最近", done: "完成", idle: "空闲" })[state] || "空闲");
}

// The menu bar speaks TODOseq's keyword language instead of a separate status
// vocabulary: DOING / WAITING / NEEDOK? / HITLIMIT! map onto the same colours
// the todo panel uses.
function menuKeyword(state) {
  return ({
    run: { id: "DOING", zh: "在跑" },
    wait: { id: "WAITING", zh: "等你" },
    quiet: { id: "PAUSED", zh: "安静" },
    "needs-approval": { id: "NEEDOK", zh: "等你" },
    queued: { id: "QUEUED", zh: "排队" },
    error: { id: "ERRORED", zh: "出错" },
    limit: { id: "HITLIMIT", zh: "限额" },
    done: { id: "DONE", zh: "完成" },
    recent: { id: "LATER", zh: "最近" },
    idle: { id: "TODO", zh: "空闲" },
  })[state] || { id: "TODO", zh: "空闲" };
}

function menuRank(state) {
  return ({ run: 0, "needs-approval": 1, wait: 2, quiet: 3, queued: 4, error: 4, limit: 4, recent: 5, done: 6, idle: 7 })[state] ?? 7;
}

export function parseLinkLine(line) {
  const parsed = J.parseLink(line);
  if (parsed && parsed.sid) return parsed;
  let agent = "claude";
  let sid = "";
  let m = /claude:\/\/resume\?session=([0-9a-f-]{20,})/i.exec(line);
  if (m) { sid = m[1]; agent = "claude"; }
  else if ((m = /workbuddy:\/\/chat\/([^\s)\]]+)/i.exec(line))) { sid = decodeURIComponent(m[1]); agent = "workbuddy"; }
  else if ((m = /codex:\/\/threads\/([0-9a-f-]{36})/i.exec(line))) { sid = m[1]; agent = "codex"; }
  else if ((m = /`(session-[0-9a-f-]{20,}|[0-9a-f]{8}-[0-9a-f-]{27})`/i.exec(line))) { sid = m[1]; agent = /antigravity/i.test(line) ? "antigravity" : /dsh|deepseek|harness/i.test(line) ? "dsh" : "claude"; }
  else if ((m = /`([0-9a-f]{8}-[0-9a-f-]{27})`/i.exec(line))) { sid = m[1]; agent = /antigravity/i.test(line) ? "antigravity" : "dsh"; }
  else if ((m = /codex\s+resume\s+([0-9a-f-]{20,})/i.exec(line))) { sid = m[1]; agent = "codex"; }
  if (/Antigravity/i.test(line)) agent = "antigravity";
  else if (/DeepSeek Harness|DSH/i.test(line) && !/claude:\/\//i.test(line)) agent = "dsh";
  return { agent, sid };
}

export function menuBarSessionTitle(plugin, s) {
  const ctx = resolveKernelContext(plugin);
  const raw = resolveSessionDisplayTitle(s, {
    usage: ctx.tracking.usage,
    cachedTitle: ctx.tracking.sessionTitles?.cachedTitle?.(s?.sid) || "",
    autoTitles: ctx.host.settings?.menuBarAutoTitles,
    fallback: s?.sid || "",
    max: 84,
  });
  return (s?.parentSid ? "↳ " : "") + raw;
}

export function setMenuBarSessionPinned(plugin, sid, pinned = null) {
  const id = String(sid || "").trim();
  if (!id) return false;
  const list = Array.isArray(resolveKernelContext(plugin).host.settings.menuBarPinnedSids) ? [...resolveKernelContext(plugin).host.settings.menuBarPinnedSids] : [];
  const idx = list.indexOf(id);
  const want = pinned === null ? idx < 0 : Boolean(pinned);
  if (want && idx >= 0) return false;
  if (!want && idx < 0) return false;
  if (want) list.unshift(id);
  else list.splice(idx, 1);
  resolveKernelContext(plugin).host.settings.menuBarPinnedSids = list.slice(0, 24);
  resolveKernelContext(plugin).host.saveSettings().catch(() => {});
  return true;
}

export function buildMenuBarState(plugin, opts = {}) {
  const ctx = resolveKernelContext(plugin);
  const cfg = withEffectiveDayCutoff(ctx.host?.app, ctx.host?.settings, ctx.tracking?._standaloneDayCutoff);
  const now = Date.now();
  const hours = Number(opts?.hours) || 6;
  const todayKey = dayKeyToday(cfg);
  const today = resolveKernelContext(plugin).tracking.store?.get?.(todayKey);
  const live = resolveKernelContext(plugin).tracking.isLocalTrackingEnabled?.() !== false ? resolveKernelContext(plugin).tracking.liveSessions({ hours }) : [];
  const primaries = resolveKernelContext(plugin).tracking.primaryAgents();
  const nowHidden = cfg.nowHidden || {};
  const nowGroupBy = ["project", "status", "flat"].includes(cfg.ui?.nowGroupBy) ? cfg.ui.nowGroupBy : "project";
  const pinnedList = Array.isArray(cfg.menuBarPinnedSids) ? cfg.menuBarPinnedSids : [];
  const pinnedIndex = new Map(pinnedList.map((sid, idx) => [sid, idx]));
  const agentEnabledFn = (id) => resolveKernelContext(plugin).tracking.agentEnabled(id);
  const titleCandidates = [];
  const seenTitle = new Set();
  const formattedCache = new Map();

  const toMenuSession = (s, projectOverride = "") => {
    const cacheKey = `${s?.agent || ""}:${s?.sid || ""}|${projectOverride}|${s?.isPendingJob ? 1 : 0}`;
    if (s?.sid && formattedCache.has(cacheKey)) return formattedCache.get(cacheKey);
    const agent = AGENTS[s.agent] ? s.agent : "claude";
    const a = AGENTS[agent];
    const state = s.state || "idle";
    const kw = menuKeyword(state);
    const acp = usesDeckSessionLink(agent, { transport: s.job?.transport }) && !usesDeckSessionLink(agent);
    const cap = getAgentCapability(agent);
    const whereByAgent = {
      claude: s.app === "cli" ? t("终端") : t("桌面版"),
      qoder: s.app === "cli" ? t("终端") : t("桌面版"),
      workbuddy: s.app === "cli" ? t("终端") : t("桌面版"),
      codex: isCodexDesktop(s.app) ? t("桌面版") : "CLI",
      hermes: s.app === "acp" ? t("后台执行") : "CLI",
      minimax: s.app === "acp" ? t("后台执行") : s.app === "cli" ? t("终端") : t("桌面版"),
      antigravity: acp ? t("后台执行") : s.app === "cli" ? "CLI" : "IDE",
      dsh: "Harness",
    };
    const remoteHost = String(s.remoteHost || "").trim();
    const where = remoteHost
      ? remoteHostLabel(remoteHost, cfg)
      : s.isPendingJob ? t("待认领") : (whereByAgent[agent] || t("桌面版"));
    const openUrl = remoteHost
      ? J.deckSessionUrl(agent, s.sid)
      : s.isPendingJob
        ? (s.job?.path ? `obsidian://open?file=${encodeURIComponent(s.job.path)}` : "obsidian://agent-deck")
        : (acp || usesDeckSessionLink(agent) || (isCliSession(agent, s.app) && cfg.cliOpen !== "desktop"))
          ? J.deckSessionUrl(agent, s.sid)
          : sessionDeepLink(agent, s.sid);
    const copy = remoteHost
      ? s.sid
      : s.isPendingJob
        ? ""
        : (cap.copySidOnOpen || a.trackingOnly)
          ? s.sid
          : (typeof cap.copyResumeCmd === "function" ? cap.copyResumeCmd(s.sid, s.app) : "");
    const prog = resolveKernelContext(plugin).delegation.sessionProgressText(s, s.job);
    const stepStr = [prog, s.step ? truncate(s.step, 30) : ""].filter(Boolean).join(" · ");
    const pinIdx = pinnedIndex.has(s.sid) ? pinnedIndex.get(s.sid) : -1;
    const isPinned = pinIdx >= 0;
    const projLabel = projectOverride || resolveSessionProject(s) || projectName(s.cwd);
    if (!s.isPendingJob && s.sid && !seenTitle.has(s.sid)) {
      seenTitle.add(s.sid);
      titleCandidates.push({
        sid: s.sid,
        clientTitle: Boolean(s.clientTitle || resolveKernelContext(plugin).tracking.usage?.hasClientTitle?.(s.sid)),
        text: s.text || "",
        lastText: s.lastText || "",
        rounds: s.rounds || [],
        project: projectName(s.cwd),
      });
    }
    const resolvedTitle = resolveKernelContext(plugin).ui.menuBarSessionTitle ? resolveKernelContext(plugin).ui.menuBarSessionTitle(s) : menuBarSessionTitle(plugin, s);
    const formatted = {
      id: `${agent}:${s.sid}`,
      sid: s.sid,
      pinned: isPinned,
      agent, agentName: a.name, agentShort: a.short, color: a.color, glyph: a.glyph || "•",
      title: s.isPendingJob ? truncate(String(s.title || a.name).replace(/\s+/g, " ").trim(), 84) : resolvedTitle,
      detail: `${a.short} ${where} · ${projLabel}${stepStr ? " · " + stepStr : ""}${s.sideChats ? " · side chat ×" + s.sideChats : ""} · ${timeAgo(s.lastAt)}`,
      project: projLabel,
      path: String(s.job?.path || s.path || ""),
      line: Number.isInteger(s.job?.line) ? s.job.line : (Number.isInteger(s.line) ? s.line : -1),
      blockId: String(s.job?.blockId || s.blockId || ""),
      cwd: String(s.cwd || ""),
      lastAt: Number(s.lastAt || 0),
      step: stepStr ? truncate(stepStr, 42) : "",
      ago: timeAgo(s.lastAt),
      keyword: kw.id, keywordLabel: t(kw.zh),
      state, stateLabel: menuStateLabel(state), primary: primaries.includes(agent),
      url: openUrl,
      copy,
    };
    if (s?.sid) formattedCache.set(cacheKey, formatted);
    return formatted;
  };

  const activeLive = orderNowSessions(live.filter((x) => isActiveNowSession(x, now)), cfg);
  const mergedNow = mergeSessionsWithJobs(activeLive, resolveKernelContext(plugin).delegation.jobs || {}, agentEnabledFn).filter((s) => !nowHidden[s.sid]);
  const pinnedBackfill = [];
  if (pinnedList.length) {
    const present = new Set(mergedNow.map((s) => s.sid));
    const rec = typeof resolveKernelContext(plugin).tracking.recentSessions === "function" ? resolveKernelContext(plugin).tracking.recentSessions({ days: 7, limit: 300 }) : [];
    const recBySid = new Map(rec.map((s) => [s.sid, s]));
    for (const sid of pinnedList) {
      if (present.has(sid) || nowHidden[sid] || resolveKernelContext(plugin).tracking.usage?.hidden?.(sid)) continue;
      const hit = recBySid.get(sid);
      if (hit && agentEnabledFn(hit.agent)) {
        pinnedBackfill.push(hit);
        present.add(sid);
      }
    }
  }

  const projectGroups = buildProjectGroups(activeLive, {
    jobs: resolveKernelContext(plugin).delegation.jobs || {},
    agentEnabled: agentEnabledFn,
    now,
  })
    .map((g) => ({ ...g, sessions: g.sessions.filter((s) => !nowHidden[s.sid]) }))
    .filter((g) => g.sessions.length > 0)
    .map((g) => ({
      id: g.id,
      name: g.name,
      tone: null,
      attention: g.counts.attention > 0,
      running: g.counts.running,
      waiting: g.counts.waiting,
      issue: g.counts.error + g.counts.limit,
      agents: g.agents.slice(0, 4),
      sessions: g.sessions.map((s) => toMenuSession(s, g.name)),
    }));

  const statusGroups = buildNowStatusGroups(activeLive, {
    jobs: resolveKernelContext(plugin).delegation.jobs || {},
    agentEnabled: agentEnabledFn,
    now,
  })
    .map((g) => ({ ...g, sessions: g.sessions.filter((s) => !nowHidden[s.sid]) }))
    .filter((g) => g.sessions.length > 0)
    .map((g) => ({
      id: g.id,
      name: t(g.label),
      tone: g.tone,
      attention: Boolean(g.attention),
      running: 0,
      waiting: 0,
      issue: 0,
      agents: [],
      sessions: g.sessions.map((s) => toMenuSession(s)),
    }));

  const flatSessions = [...mergedNow, ...pinnedBackfill].sort((a, b) => {
    const pa = pinnedIndex.has(a.sid) ? pinnedIndex.get(a.sid) : -1;
    const pb = pinnedIndex.has(b.sid) ? pinnedIndex.get(b.sid) : -1;
    if ((pb >= 0 ? 1 : 0) !== (pa >= 0 ? 1 : 0)) return (pb >= 0 ? 1 : 0) - (pa >= 0 ? 1 : 0);
    if (pa >= 0 && pb >= 0 && pa !== pb) return pa - pb;
    const aa = isAmbientSession(cfg, a, resolveKernelContext(plugin).delegation.jobs) ? 1 : 0;
    const ab = isAmbientSession(cfg, b, resolveKernelContext(plugin).delegation.jobs) ? 1 : 0;
    if (aa !== ab) return aa - ab;
    return menuRank(a.state) - menuRank(b.state) || (b.lastAt || 0) - (a.lastAt || 0);
  }).map((s) => toMenuSession(s));

  const running = mergedNow.filter((x) => ["run", "starting", "running", "busy"].includes(x.state)).length;
  const waiting = mergedNow.filter((x) => isWaitingSession(x, now)).length;
  resolveKernelContext(plugin).tracking.sessionTitles?.maybeQueue?.(titleCandidates);
  const short = running && waiting
    ? t("{run} 跑 · {wait} 等", { run: running, wait: waiting })
    : running ? t("{n} 在跑", { n: running }) : waiting ? t("{n} 等你", { n: waiting }) : t("空闲");
  const summary = [];
  if (today) summary.push(t("今天 {time} · {tok} tok", { time: fmtMin(today.wall), tok: fmtTok(today.out) }));
  summary.push(t("{n} 个在跑", { n: running }));
  if (waiting) summary.push(t("{n} 个等你", { n: waiting }));
  const usage = today
    ? t("今天 {time} · {tok} tok", { time: fmtMin(today.wall), tok: fmtTok(today.out) })
    : t("今天还没有用量记录");
  // 面板页头的几项数字：今天的协作时长、产出、会话数，再加一项「比前 7 天有用量的日子平均多还是少」
  const stats = [];
  if (today) {
    stats.push({ label: t("协作"), value: fmtMin(today.wall) }, { label: t("产出"), value: `${fmtTok(today.out)} tok` }, { label: t("会话数"), value: String(today.sessions || 0) });
    const prev = [];
    for (let i = 1; i <= 7; i++) { const d = resolveKernelContext(plugin).tracking.store.get(dayKey(Date.now() - i * 864e5, cfg)); if (d && d.wall) prev.push(d.wall); }
    if (prev.length >= 3) {
      const pct = Math.round((today.wall / (prev.reduce((a, b) => a + b, 0) / prev.length) - 1) * 100);
      stats.push({ label: t("较 7 日均"), value: `${pct >= 0 ? "+" : ""}${pct}%` });
    }
  }
  const agents = AGENT_ORDER.filter((x) => resolveKernelContext(plugin).tracking.agentEnabled(x)).map((x) => {
    const rows = live.filter((s) => s.agent === x);
    const mine = today && today.by && today.by[x];
    return {
      id: x, short: AGENTS[x].short, name: AGENTS[x].name, color: AGENTS[x].color, glyph: AGENTS[x].glyph || "•",
      running: rows.filter((s) => s.state === "run").length,
      waiting: rows.filter((s) => isWaitingSession(s, now)).length,
      primary: primaries.includes(x),
      today: mine && mine.wall ? fmtMin(mine.wall) : "",
    };
  });
  return {
    updatedAt: Date.now(), today: todayKey, short, summary: summary.join(" · "), usage,
    hotkey: cfg.menuBarHotkey || "control+option+command+D",
    running, waiting, stats, agents: visibleMenuAgents(agents, cfg.menuBarAgentScope),
    nowGroupBy, projectGroups, statusGroups, sessions: flatSessions,
  };
}
