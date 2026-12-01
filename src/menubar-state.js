// Agent Deck — macOS menu bar & sidebar snapshot builder + journal link parser.

import {
  AGENTS, AGENT_ORDER, dayKey, dayKeyToday, fmtMin, fmtTok, timeAgo, truncate, visibleMenuAgents,
} from "./constants.js";
import { projectName } from "./readers.js";
import { sessionDeepLink, isCliSession, isCodexDesktop } from "./delegation.js";
import { usesDeckSessionLink } from "./agent-registry.js";
import { t } from "./i18n.js";
import * as J from "./journal.js";
import {
  resolveSessionProject, isWaitingSession, isActiveNowSession,
  buildProjectGroups, buildNowStatusGroups, mergeSessionsWithJobs, orderNowSessions,
} from "./project-workbench.js";
import { isAmbientSession } from "./staged-queue.js";

export function menuStateLabel(state) {
  return t(({ run: "在跑", wait: "等你", quiet: "安静", "needs-approval": "等你允许", queued: "排队续跑", error: "出错", limit: "限额", recent: "最近", done: "完成", idle: "空闲" })[state] || "空闲");
}

// The menu bar speaks TODOseq's keyword language instead of a separate status
// vocabulary: DOING / WAITING / NEEDOK? / HITLIMIT! map onto the same colours
// the todo panel uses.
export function menuKeyword(state) {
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

export function menuRank(state) {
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
  const native = s?.clientTitle ? s.title : (plugin.usage?.hasClientTitle?.(s?.sid) ? (plugin.usage.titles.get(s.sid) || s.title) : "");
  const fallbackModel = plugin.sessionTitles?.cachedTitle(s?.sid) || plugin.settings?.menuBarAutoTitles?.[s?.sid]?.title || "";
  const raw = native || fallbackModel || s?.title || (s?.text || "").split(" / ")[0] || s?.step || s?.sid || "";
  return (s?.parentSid ? "↳ " : "") + truncate(String(raw).replace(/\s+/g, " ").trim(), 84);
}

export function setMenuBarSessionPinned(plugin, sid, pinned = null) {
  const id = String(sid || "").trim();
  if (!id) return false;
  const list = Array.isArray(plugin.settings.menuBarPinnedSids) ? [...plugin.settings.menuBarPinnedSids] : [];
  const idx = list.indexOf(id);
  const want = pinned === null ? idx < 0 : Boolean(pinned);
  if (want && idx >= 0) return false;
  if (!want && idx < 0) return false;
  if (want) list.unshift(id);
  else list.splice(idx, 1);
  plugin.settings.menuBarPinnedSids = list.slice(0, 24);
  plugin.saveSettings().catch(() => {});
  return true;
}

export function buildMenuBarState(plugin, opts = {}) {
  const cfg = plugin.settings || {};
  const now = Date.now();
  const hours = Number(opts?.hours) || 6;
  const todayKey = dayKeyToday(cfg);
  const today = plugin.store?.get?.(todayKey);
  const live = plugin.isLocalTrackingEnabled?.() !== false ? plugin.liveSessions({ hours }) : [];
  const primaries = plugin.primaryAgents();
  const nowHidden = cfg.nowHidden || {};
  const nowGroupBy = ["project", "status", "flat"].includes(cfg.ui?.nowGroupBy) ? cfg.ui.nowGroupBy : "project";
  const pinnedList = Array.isArray(cfg.menuBarPinnedSids) ? cfg.menuBarPinnedSids : [];
  const pinnedIndex = new Map(pinnedList.map((sid, idx) => [sid, idx]));
  const agentEnabledFn = (id) => plugin.agentEnabled(id);
  const titleCandidates = [];
  const seenTitle = new Set();

  const toMenuSession = (s, projectOverride = "") => {
    const agent = AGENTS[s.agent] ? s.agent : "claude";
    const a = AGENTS[agent];
    const state = s.state || "idle";
    const kw = menuKeyword(state);
    const acp = agent === "antigravity" && (s.job?.transport === "cli" || s.job?.transport === "acp");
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
    const where = s.isPendingJob ? t("待认领") : (whereByAgent[agent] || t("桌面版"));
    const openUrl = s.isPendingJob
      ? (s.job?.path ? `obsidian://open?file=${encodeURIComponent(s.job.path)}` : "obsidian://agent-deck")
      : (acp || usesDeckSessionLink(agent) || (isCliSession(agent, s.app) && cfg.cliOpen !== "desktop"))
        ? J.deckSessionUrl(agent, s.sid)
        : sessionDeepLink(agent, s.sid);
    const copyByAgent = { codex: `codex resume ${s.sid}`, hermes: `hermes --resume ${s.sid}`, minimax: s.app === "cli" ? `mcode --session ${s.sid}` : s.sid };
    const copy = s.isPendingJob ? "" : ((["dsh", "antigravity", "opencode", "qoder", "teleagent"].includes(agent) || AGENTS[agent].trackingOnly) ? s.sid : (copyByAgent[agent] || ""));
    const prog = plugin.sessionProgressText(s, s.job);
    const stepStr = [prog, s.step ? truncate(s.step, 30) : ""].filter(Boolean).join(" · ");
    const pinIdx = pinnedIndex.has(s.sid) ? pinnedIndex.get(s.sid) : -1;
    const isPinned = pinIdx >= 0;
    const projLabel = projectOverride || resolveSessionProject(s) || projectName(s.cwd);
    if (!s.isPendingJob && s.sid && !seenTitle.has(s.sid)) {
      seenTitle.add(s.sid);
      titleCandidates.push({
        sid: s.sid,
        clientTitle: Boolean(s.clientTitle || plugin.usage?.hasClientTitle?.(s.sid)),
        text: s.text || "",
        lastText: s.lastText || "",
        rounds: s.rounds || [],
        project: projectName(s.cwd),
      });
    }
    const resolvedTitle = plugin.menuBarSessionTitle ? plugin.menuBarSessionTitle(s) : menuBarSessionTitle(plugin, s);
    return {
      id: `${agent}:${s.sid}`,
      sid: s.sid,
      pinned: isPinned,
      agent, agentName: a.name, agentShort: a.short, color: a.color, glyph: a.glyph,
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
  };

  const activeLive = orderNowSessions(live.filter((x) => isActiveNowSession(x, now)), cfg);
  const mergedNow = mergeSessionsWithJobs(activeLive, plugin.jobs || {}, agentEnabledFn).filter((s) => !nowHidden[s.sid]);
  const pinnedBackfill = [];
  if (pinnedList.length) {
    const present = new Set(mergedNow.map((s) => s.sid));
    const rec = typeof plugin.recentSessions === "function" ? plugin.recentSessions({ days: 7, limit: 300 }) : [];
    const recBySid = new Map(rec.map((s) => [s.sid, s]));
    for (const sid of pinnedList) {
      if (present.has(sid) || nowHidden[sid] || plugin.usage?.hidden?.(sid)) continue;
      const hit = recBySid.get(sid);
      if (hit && agentEnabledFn(hit.agent)) {
        pinnedBackfill.push(hit);
        present.add(sid);
      }
    }
  }

  const projectGroups = buildProjectGroups(activeLive, {
    jobs: plugin.jobs || {},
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
    jobs: plugin.jobs || {},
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
    const aa = isAmbientSession(cfg, a, plugin.jobs) ? 1 : 0;
    const ab = isAmbientSession(cfg, b, plugin.jobs) ? 1 : 0;
    if (aa !== ab) return aa - ab;
    return menuRank(a.state) - menuRank(b.state) || (b.lastAt || 0) - (a.lastAt || 0);
  }).map((s) => toMenuSession(s));

  const running = mergedNow.filter((x) => ["run", "starting", "running", "busy"].includes(x.state)).length;
  const waiting = mergedNow.filter((x) => isWaitingSession(x, now)).length;
  plugin.sessionTitles?.maybeQueue?.(titleCandidates);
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
    for (let i = 1; i <= 7; i++) { const d = plugin.store.get(dayKey(Date.now() - i * 864e5, cfg)); if (d && d.wall) prev.push(d.wall); }
    if (prev.length >= 3) {
      const pct = Math.round((today.wall / (prev.reduce((a, b) => a + b, 0) / prev.length) - 1) * 100);
      stats.push({ label: t("较 7 日均"), value: `${pct >= 0 ? "+" : ""}${pct}%` });
    }
  }
  const agents = AGENT_ORDER.filter((x) => plugin.agentEnabled(x)).map((x) => {
    const rows = live.filter((s) => s.agent === x);
    const mine = today && today.by && today.by[x];
    return {
      id: x, short: AGENTS[x].short, name: AGENTS[x].name, color: AGENTS[x].color, glyph: AGENTS[x].glyph,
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
