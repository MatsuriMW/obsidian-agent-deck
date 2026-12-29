import { AGENTS, fmtTok, truncate, journalPath } from "../constants.js";
import { openLocalPath, isMarkdownView } from "../host/host-bridge.js";
import { computeTaskMetrics } from "../delegation/task-metrics.js";
import { blockAt } from "../delegation/payload.js";
import { openSession as openSessionRaw } from "../delegation/session-launcher.js";
import { pickPermissionOption } from "../delegation/acp-runner.js";
import { canOpenClient, activeJob } from "../delegation/workflow.js";
import { isTempPath, recentProjectFolders, sameFolder } from "../projects/folders.js";
import { dispatchRefresh } from "../ui/editor/editor-refresh.js";
import * as J from "../journal/index.js";
import { parseCrossDayRefLine, ignoredMarkdownLines } from "../core/outline.js";
import { AcpPermissionModal, ConversationModal } from "../ui/conversation/conversation-modal.js";
import { t } from "../i18n.js";
import { getAgentCapability, hasAgentCapability, usesDeckSessionLink } from "../agent-registry.js";
import { updateNote } from "./updates.js";
import { cleanBoardCardTitleMarkdown, classifyTaskStatusColumn } from "../projects/workbench.js";
import { parseLinkLine } from "../menubar/state.js";
import { canSpiralRenderProgress, readSpiralLineStatus } from "../journal/spiral-compat.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import { resolveSessionDisplayTitle } from "../core/session-title-core.js";
export { resolveThreadBlockLine, owningSessionTask } from "../delegation/payload.js";

// 螺旋日程画进度行的那些行（照抄它的 AGENT_LINE_RE）
const NAUTILUS_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:\*\*\d{1,2}[:：]\d{2}\*\*\s*)?(?:\[\/\]\s|(?:DOING|NOW|IN-PROGRESS|TOREVIEW|HITLIMIT|NEEDOK|QUEUED|ERRORED|DELEGATED)(?=\s|$))/;

export function openConversation(plugin, session) {
  const job = Object.values(resolveKernelContext(plugin).delegation.jobs).find(j => j.agent === session.agent && j.sessionId === (session.sid || session.sessionId));
  session = { ...job, ...session, sid: session.sid || session.sessionId, transport: job?.transport || session.transport };
  resolveKernelContext(plugin).delegation.conversationModal?.close();
  resolveKernelContext(plugin).delegation.conversationModal = new ConversationModal(resolveKernelContext(plugin).host.app, plugin, session);
  resolveKernelContext(plugin).delegation.conversationModal.open();
}

export function refreshDshModels(plugin) {
  return resolveKernelContext(plugin).delegation.refreshAcpModels("dsh");
}

export async function refreshAcpModels(plugin, agent) {
  const models = await resolveKernelContext(plugin).delegation.delegator.refreshAcpModels(agent);
  for (const model of models) if (!resolveKernelContext(plugin).host.settings.models.enabled.includes(model.id)) resolveKernelContext(plugin).host.settings.models.enabled.push(model.id);
  await resolveKernelContext(plugin).host.saveSettings();
  return models;
}

export function conversationForEditor(plugin, editor, view) {
  if (!view?.file) return;
  const line = editor.getCursor().line;
  const map = resolveKernelContext(plugin).delegation.lineMap(view.file.path, editor.cm.state.doc);
  let session = map.sessionByParent.get(line);
  if (!session) {
    const job = resolveKernelContext(plugin).delegation.jobAtLine(view.file.path, line, editor.getLine(line));
    if (job?.sessionId) session = { ...job, sid: job.sessionId };
  }
  if (!session) return resolveKernelContext(plugin).host.notice(t("请把光标放在已绑定会话的任务行上"));
  resolveKernelContext(plugin).delegation.openConversation(session);
}

export function requestAcpPermission(plugin, info, runner, { PermissionModal = AcpPermissionModal } = {}) {
  const options = info?.options || [];
  const runNow = () => {
    if (runner?.finished) return Promise.resolve(undefined);
    const autoApprove = !info?.escalated && resolveKernelContext(plugin).host.settings.delegate?.[info.agent]?.autoApprove === true;
    const policyAllowed = autoApprove && (typeof resolveKernelContext(plugin).ui.canAutoApproveToolCall !== "function" || resolveKernelContext(plugin).ui.canAutoApproveToolCall(info?.toolCall, runner));
    if (policyAllowed) {
      return Promise.resolve(pickPermissionOption(options, true)?.optionId);
    }
    return new Promise((resolve) => {
      const modal = new PermissionModal(resolveKernelContext(plugin).host.app, {
        ...info,
        onAutoApprove: async () => {
          const cfg = (resolveKernelContext(plugin).host.settings.delegate ||= {})[info.agent] ||= {};
          cfg.autoApprove = true;
          await resolveKernelContext(plugin).host.saveSettings();
          resolveKernelContext(plugin).host.notice(t("已开启 {agent} 自动允许工具调用（可在设置或委派弹窗中关闭）", { agent: AGENTS[info.agent]?.name || info.agent }), 5000);
        },
      }, (choice) => {
        runner?.permissionModals?.delete(modal);
        if (runner && runner.permissionModal === modal) runner.permissionModal = null;
        resolve(choice);
      });
      if (runner) {
        runner.permissionModals ||= new Set();
        runner.permissionModals.add(modal);
        runner.permissionModal = modal;
      }
      modal.open();
    });
  };
  if (!runner) return runNow();
  const promise = runner._permChain
    ? Promise.resolve(runner._permChain).catch(() => {}).then(runNow)
    : runNow();
  const tail = promise.catch(() => {}).finally(() => { if (runner._permChain === tail) runner._permChain = null; });
  runner._permChain = tail;
  return promise;
}

export function openSession(plugin, agent, sid, app, session) {
  if (AGENTS[agent]?.customTracking || hasAgentCapability(agent, "customTracking")) {
    if (!sid) {
      resolveKernelContext(plugin).host.notice(t("这个会话还没有会话号，稍等一秒再点"));
      return false;
    }
    const meta = resolveKernelContext(plugin).tracking.usage?.meta?.get(sid) || {};
    resolveKernelContext(plugin).delegation.openConversation({ ...meta, ...session, agent, sid });
    return true;
  }
  const job = Object.values(resolveKernelContext(plugin).delegation.jobs).find((j) => j.agent === agent && j.sessionId === sid);
  if (usesDeckSessionLink(agent, { transport: job?.transport }) && hasAgentCapability(agent, "continueInApp") && job?.transport) {
    return resolveKernelContext(plugin).delegation.openConversation({ ...job, sid });
  }
  if (job && (hasAgentCapability(agent, "waitDesktopUntilDone") || hasAgentCapability(agent, "openJobViaClientSession"))) {
    return resolveKernelContext(plugin).delegation.openClientSession({ ...job, ...session, sid, agent });
  }
  return openSessionRaw(plugin, agent, sid, app, session);
}

// 给别的插件用（螺旋日程的进度行）：只给会话号，按 Agent Deck 的规矩打开——命令行会话切到它的终端标签
export function openSessionBySid(plugin, sid, agent = "") {
  const m = (sid && (resolveKernelContext(plugin).tracking.usage.meta.get(sid) || resolveKernelContext(plugin).tracking._rescanMeta?.get(sid))) || {};
  return resolveKernelContext(plugin).delegation.openSession(m.agent || agent || "claude", sid, m.app || "", m);
}

// 螺旋日程接管进度显示时不重复画 pill；链接去重另核对具体会话。
export function nautilusOwnsLine(plugin, text, session = null, requireTokens = true) {
  if (resolveKernelContext(plugin).host.settings.yieldToNautilus === false || !canSpiralRenderProgress(resolveKernelContext(plugin).host.app)) return false;
  if (!NAUTILUS_LINE_RE.test(text)) return false;
  if (session?.sid) {
    const shown = readSpiralLineStatus(resolveKernelContext(plugin).host.app, text);
    return shown?.sid === session.sid && (!requireTokens || !session.tokens || shown.tok > 0);
  }
  return true;
}

// Hide a binding only when Nautilus can open that exact session from its progress row.
export function redundantSessionLink(plugin, group, lines) {
  const links = group.records.filter(n => /^\s*(?:[-*+]|\d+[.)])\s+🔗/.test(lines[n]));
  if (links.length !== 1) return -1; // Multiple sessions need their individual entrances.
  const n = links[0], raw = lines[group.line], link = J.parseLink(lines[n]);
  if (!link || !resolveKernelContext(plugin).delegation.nautilusOwnsLine(raw) || raw.length >= 2000 || n - group.line > 12) return -1;
  return readSpiralLineStatus(resolveKernelContext(plugin).host.app, raw, link)?.sid === link.sid ? n : -1;
}

export function openJob(plugin, jobId, sid) {
  const job = jobId ? resolveKernelContext(plugin).delegation.jobs[jobId] : null;
  const sessionId = (job && job.sessionId) || sid;
  if (!sessionId) { resolveKernelContext(plugin).host.notice(t("会话还没有会话号，稍等一秒再点")); return; }
  const meta = resolveKernelContext(plugin).tracking.usage.meta.get(sessionId) || null;
  const agent = job ? job.agent : (meta && meta.agent) || "claude";
  return resolveKernelContext(plugin).delegation.openSession(agent, sessionId, (job && job.app) || (meta && meta.app) || "", meta);
}

export function sessionProgressText(plugin, session, job) {
  const sid = (session && session.sid) || (job && job.sessionId) || "";
  const meta = (sid && resolveKernelContext(plugin).tracking.usage.meta.get(sid)) || session || {};
  const agent = (session && session.agent) || (job && job.agent) || meta.agent || "claude";
  if (hasAgentCapability(agent, "supportsTaskTodo")) {
    const todo = (session && session.todo) || meta.todo;
    if (todo && todo.total > 0) {
      return `${todo.done}/${todo.total}${todo.cur ? " · " + truncate(todo.cur, 20) : ""}`;
    }
  }
  const turns = (session && session.turns) || meta.turns || 0;
  if (turns > 0) return t("第 {turns} 轮", { turns });
  return "";
}

export function jobProgress(plugin, job, session) {
  const sid = (job && job.sessionId) || (session && session.sid) || "";
  if (!sid) return null;
  const meta = resolveKernelContext(plugin).tracking.usage.meta.get(sid) || session;
  const agent = (job && job.agent) || (session && session.agent) || (meta && meta.agent) || "claude";
  if (!hasAgentCapability(agent, "supportsTaskTodo")) return null;
  const todo = meta && meta.todo;
  return todo && todo.total ? { done: todo.done, total: todo.total, cur: todo.cur || "" } : null;
}

export function pillTitle(plugin, info) {
  if (!info) return "";
  if (info.kind === "idle") return "";
  const job = info.job, s = info.session;
  const parts = [];
  if (job) { parts.push(`${AGENTS[job.agent]?.name || job.agent} · ${job.name}`); if (job.step) parts.push(job.step); if (job.error) parts.push(job.error); }
  const prog = resolveKernelContext(plugin).delegation.sessionProgressText(s, job);
  if (prog) parts.push(t("进度：{progress}", { progress: prog }));
  if (s) {
    const ctx = resolveKernelContext(plugin);
    const title = resolveSessionDisplayTitle(s, {
      usage: ctx.tracking.usage,
      cachedTitle: ctx.tracking.sessionTitles?.cachedTitle?.(s?.sid) || "",
      autoTitles: ctx.host.settings?.menuBarAutoTitles,
      fallback: t("未命名会话"),
      max: 60,
    });
    parts.push(title);
    if (s.tokens) parts.push(`${fmtTok(s.tokens)} tok`);
  }
  return parts.filter(Boolean).join("\n");
}

// ---------- note line map ----------
// doc 缓存仅保留静态文档结构（lines / links / linkByLine / blockIds），
// session / job / externalState 每次即时拼装，避免文档未改时读到过期状态。
export function lineMap(plugin, path, doc) {
  let cached = resolveKernelContext(plugin).delegation._lineMaps[path];
  if (!cached || cached.doc !== doc) {
    const lines = doc.toString().split("\n");
    const owners = J.ownersOf(lines), fenced = J.fencedLines(lines);
    const links = [];
    const linkByLine = new Map();
    const blockIds = new Map();
    const refs = [];
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (fenced.has(i)) continue;
      const ref = parseCrossDayRefLine(line);
      if (ref) refs.push({ line: i, ...ref });
      const bid = J.blockIdOf(line);
      if (bid && !blockIds.has(bid)) blockIds.set(bid, i);
      if (!/^\s*(?:[-*+]|\d+[.)])\s+🔗/.test(line)) continue;
      const parent = owners[i];
      if (parent < 0) continue;
      const parsed = parseLinkLine(line);
      if (!parsed.sid) continue;
      const entry = { ...parsed, parent };
      linkByLine.set(i, entry);
      links.push(entry);
    }
    const linksByParent = new Map();
    for (const link of links) {
      let arr = linksByParent.get(link.parent);
      if (!arr) linksByParent.set(link.parent, arr = []);
      arr.push(link);
    }
    cached = { doc, lines, links, linksByParent, linkByLine, blockIds, refs };
    resolveKernelContext(plugin).delegation._lineMaps[path] = cached;
  }
  if (!cached.links.length && !cached.blockIds.size && !cached.refs.length) {
    return { doc, lines: cached.lines, sessionByParent: new Map(), progressByRef: new Map(), linkByLine: cached.linkByLine };
  }
  const sessionByParent = new Map();
  const { app, settings } = resolveKernelContext(plugin).host;
  const todayRefs = cached.refs.length && path === journalPath(app, settings) ? cached.refs : [];
  const refsByBlock = new Map();
  for (const ref of todayRefs) {
    let arr = refsByBlock.get(ref.block);
    if (!arr) refsByBlock.set(ref.block, arr = []);
    arr.push(ref);
  }
  const byDay = (cached.blockIds.size || refsByBlock.size) ? (settings.autoLogState || {}) : null;
  const tracking = resolveKernelContext(plugin).tracking;
  const usage = tracking.usage;
  let liveBySid;
  let neededSids = null;
  const ensureLiveBySid = () => {
    if (liveBySid) return liveBySid;
    const since = Date.now() - 86400000;
    if (typeof usage?.liveForSids === "function") {
      if (!neededSids) {
        neededSids = new Set();
        for (const arr of cached.linksByParent.values()) {
          const last = arr[arr.length - 1];
          if (last?.sid) neededSids.add(last.sid);
        }
        if (byDay) {
          for (const dayState of Object.values(byDay)) {
            for (const [sid, rec] of Object.entries(dayState || {})) {
              if (!rec?.blockId || rec.skip || rec.gone) continue;
              if (cached.blockIds.has(rec.blockId) || (rec.crossDayLinked && refsByBlock.has(rec.blockId))) {
                neededSids.add(sid);
              }
            }
          }
        }
      }
      liveBySid = usage.liveForSids(neededSids, { since });
    } else {
      liveBySid = new Map(usage.liveSessions({ since, limit: 200 }).map((x) => [x.sid, x]));
    }
    return liveBySid;
  };
  const liveFor = (sid) => ensureLiveBySid().get(sid);
  const jobsBySid = new Map();
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs)) if (!jobsBySid.has(job.sessionId)) jobsBySid.set(job.sessionId, job);
  const bind = (line, sid, agent, allLinks = null, target = sessionByParent, extra = null) => {
    const meta = usage.meta.get(sid) || tracking._rescanMeta?.get(sid) || {};
    const live = liveFor(sid);
    const taskLinks = Array.isArray(allLinks) && allLinks.length ? allLinks : [{ sid, agent: agent || live?.agent || meta.agent || "claude" }];
    const taskMetrics = typeof computeTaskMetrics === "function" ? computeTaskMetrics(taskLinks, usage) : null;
    const singleTokens = live?.tokens ?? meta.tokens ?? ((meta.out || 0) + (meta.fresh || 0));
    const tokens = taskMetrics && taskMetrics.sessionCount > 1 ? Math.max(taskMetrics.tokens, singleTokens) : singleTokens;
    const rawSession = {
      state: "idle",
      ...meta,
      ...live,
      tokens,
      taskMetrics,
      sid,
      agent: agent || live?.agent || meta.agent || "claude",
      job: jobsBySid.get(sid),
      ...(extra || {}),
    };
    target.set(line, tracking.applyExternalState ? tracking.applyExternalState(rawSession) : rawSession);
  };
  for (const [parent, arr] of cached.linksByParent) {
    const last = arr[arr.length - 1];
    bind(parent, last.sid, last.agent, arr);
  }
  // References are read-only. Keep them out of task commands and writeback.
  const progressByRef = new Map();
  if (byDay) {
    for (const day of Object.keys(byDay).sort().reverse()) {
      for (const [sid, rec] of Object.entries(byDay[day] || {})) {
        if (!rec?.blockId || rec.skip || rec.gone) continue;
        const matchingRefs = rec.crossDayLinked ? refsByBlock.get(rec.blockId) : null;
        if (matchingRefs?.length) {
          const short = J.shortSessionId(sid);
          for (const ref of matchingRefs) {
            if (progressByRef.has(ref.line) || short !== ref.key) continue;
            if (!usage.meta.has(sid) && !tracking._rescanMeta?.has(sid) && !liveFor(sid) && !jobsBySid.has(sid)) continue;
            bind(ref.line, sid, rec.agent, null, progressByRef, { continuation: true });
          }
        }
        const line = cached.blockIds.get(rec.blockId);
        if (line !== undefined && !sessionByParent.has(line)) bind(line, sid, rec.agent);
      }
    }
  }
  return { doc, lines: cached.lines, sessionByParent, progressByRef, linkByLine: cached.linkByLine };
}

export function jobAtLine(plugin, path, line, text) {
  const jobs = Object.values(resolveKernelContext(plugin).delegation.jobs).filter((j) => j.path === path);
  const bid = J.blockIdOf(text);
  let best = null;
  for (const j of jobs) {
    if ((bid && j.blockId === bid) || j.lineText === text || (j.line === line && j.lineText === text)) best = j;
  }
  return best;
}

// 编辑器里找打开着这篇笔记的那个 MarkdownView（不一定是当前激活的：拖拽时焦点常在面板上）
export function viewForPath(plugin, path) {
  let found = null;
  resolveKernelContext(plugin).host.app.workspace.iterateAllLeaves((leaf) => {
    const v = leaf.view;
    if (!found && isMarkdownView(v) && v.file && v.file.path === path && v.editor) found = v;
  });
  return found;
}

// Hidden editors in Obsidian Reading ("preview") view go stale after background
// vault writes; only use an open editor directly when it is in editing mode.
export function sourceViewForPath(plugin, path) {
  const host = resolveKernelContext(plugin).host;
  const direct = host.viewForPath ? host.viewForPath(path) : viewForPath(plugin, path);
  if (direct && (!direct.getMode || direct.getMode() === "source")) return direct;
  let found = null;
  host.app?.workspace?.iterateAllLeaves?.((leaf) => {
    const v = leaf?.view;
    if (!found && isMarkdownView(v) && v.file && v.file.path === path && v.editor && (!v.getMode || v.getMode() === "source")) {
      found = v;
    }
  });
  return found;
}

export function sessionsAtTask(plugin, path, line, lines) {
  const block = blockAt(lines, line);
  if (!block) return [];
  const bid = J.blockIdOf(lines[block.start]);
  const found = new Map();
  const ignored = ignoredMarkdownLines(lines);
  const width = s => (s.match(/^[ \t]*/)?.[0] || "").replace(/\t/g, "    ").length;
  for (let n = block.start + 1; n <= block.end; n++) {
    if (ignored.has(n)) continue;
    const link = J.parseLink(lines[n]);
    if (!link) continue;
    let owner = n - 1;
    while (owner > block.start && (!lines[owner].trim() || width(lines[owner]) >= width(lines[n]))) owner--;
    if (owner !== block.start) continue;
    const cap = getAgentCapability(link.agent);
    const transport = cap.deckLinkLineRe?.test(lines[n]) ? "cli" : "";
    found.set(`${link.agent}:${link.sid}`, { ...resolveKernelContext(plugin).tracking.usage.meta.get(link.sid), ...link, ...(transport ? { transport } : {}) });
  }
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs)) {
    if (job.path !== path || !(job.blockId ? job.blockId === bid : job.lineText === lines[block.start])) continue;
    found.set(`${job.agent}:${job.sessionId || job.id}`, { ...resolveKernelContext(plugin).tracking.usage.meta.get(job.sessionId), ...job, sid: job.sessionId });
  }
  return [...found.values()];
}

export function openClientSession(plugin, session) {
  const owned = Object.values(resolveKernelContext(plugin).delegation.jobs).find(j => j.agent === session.agent && j.sessionId === session.sid);
  session = { ...owned, ...session, transport: owned?.transport || session.transport };
  if (!canOpenClient(session)) return resolveKernelContext(plugin).host.notice(t("此 {agent} 会话可查看和归档正文，暂不支持转到桌面端", { agent: AGENTS[session.agent]?.name || session.agent }));
  if (!session.sid) return resolveKernelContext(plugin).host.notice(t("正在建立会话，请稍后再打开"));
  const job = Object.values(resolveKernelContext(plugin).delegation.jobs).find(j => j.agent === session.agent && j.sessionId === session.sid);
  if (hasAgentCapability(session.agent, "waitDesktopUntilDone") && activeJob(job)) return resolveKernelContext(plugin).host.notice(t("首轮仍在执行，结束后再打开桌面中的同一会话"));
  return openSessionRaw(plugin, session.agent, session.sid, session.app, session);
}

export function primeMirrorCache(plugin, refs = [], sourcePath = "") {
  if (!refs.length || resolveKernelContext(plugin).delegation._primingMirrors) return;
  resolveKernelContext(plugin).ui._mirrorBoardCache ||= new Map();
  const pending = refs.filter((r) => r?.target && r?.blockId);
  if (!pending.length) return;
  resolveKernelContext(plugin).delegation._primingMirrors = true;
  Promise.resolve().then(async () => {
    let changed = false;
    for (const ref of pending) {
      const key = `${ref.target}#${ref.blockId}`;
      const dest = resolveKernelContext(plugin).host.app.metadataCache?.getFirstLinkpathDest?.(ref.target, sourcePath || "");
      if (!dest?.path) continue;
      try {
        const text = await resolveKernelContext(plugin).host.readNote(dest.path);
        const task = J.findTaskByBlockId(text, ref.blockId);
        if (!task) continue;
        const lines = text.split("\n");
        const block = blockAt(lines, task.line);
        let link = null;
        let latestConclusion = "";
        if (block) {
          for (let m = block.start + 1; m <= block.end; m++) {
            if (!link) link = J.parseLink(lines[m]);
            if (/^\s*[-*+]\s+(?:💬\s|(?:第\d+轮|Round\s+\d+)[：:])/.test(lines[m])) {
              latestConclusion = J.stripPinMarker(lines[m].trim().replace(/^[-*+]\s+(?:💬\s+(?:(?:第\d+轮|Round\s+\d+)[：:])?|(?:第\d+轮|Round\s+\d+)[：:])\s*/, "").replace(J.RECORD_PROVENANCE_RE, "")).trim();
            }
          }
        }
        const titleMarkdown = cleanBoardCardTitleMarkdown(task.body);
        const next = {
          title: J.stripInlineTitleMarkup(J.stripBlockId(task.body).replace(/^🤖\s*/u, "")),
          titleMarkdown,
          kw: task.kw || "TODO",
          column: classifyTaskStatusColumn(task.kw || "TODO"),
          agent: link?.agent || "",
          sid: link?.sid || "",
          hasLink: Boolean(link),
          latestConclusion,
          mirrorTarget: { path: dest.path, line: task.line, blockId: ref.blockId },
        };
        const prev = resolveKernelContext(plugin).ui._mirrorBoardCache.get(key);
        if (JSON.stringify(prev) !== JSON.stringify(next)) {
          resolveKernelContext(plugin).ui._mirrorBoardCache.set(key, next);
          changed = true;
        }
      } catch { /* ignore unreadable target */ }
    }
    if (changed) dispatchRefresh(plugin);
  }).finally(() => { resolveKernelContext(plugin).delegation._primingMirrors = false; });
}

export async function openMirrorSource(plugin, targetPath, line = 0) {
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(targetPath);
  if (!file) return resolveKernelContext(plugin).host.notice(t("找不到笔记：{path}", { path: targetPath }));
  const leaf = resolveKernelContext(plugin).host.app.workspace.getLeaf(false);
  await leaf.openFile(file, { eState: { line: Math.max(0, line) } });
}

/** Resolve an Obsidian mirror embed line (`- ![[note#^blockId]]`) against its source note. */
export async function resolveMirrorLine(plugin, rawLine, sourcePath = "") {
  const ref = J.parseMirrorRef(rawLine);
  if (!ref) return null;
  const dest = resolveKernelContext(plugin).host.app?.metadataCache?.getFirstLinkpathDest?.(ref.target, sourcePath || "");
  if (!dest?.path) return null;
  let text = "";
  try {
    text = typeof resolveKernelContext(plugin).host.readNote === "function"
      ? await resolveKernelContext(plugin).host.readNote(dest.path)
      : await resolveKernelContext(plugin).host.app?.vault?.cachedRead?.(dest);
  } catch {
    return null;
  }
  if (typeof text !== "string" || !text) return null;
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const task = J.findTaskByBlockId(text, ref.blockId);
  let idx = task ? task.line : -1;
  if (idx < 0) {
    const fenced = J.fencedLines(lines);
    idx = lines.findIndex((line, i) => !fenced.has(i) && J.blockIdOf(line) === ref.blockId);
  }
  if (idx < 0 || idx >= lines.length) return null;
  const parsedKw = J.kwLine(lines[idx]);
  return {
    path: dest.path,
    line: idx,
    blockId: ref.blockId,
    rawLine: lines[idx],
    kw: parsedKw?.kw || task?.kw || "",
    body: parsedKw?.body || task?.body || "",
    target: ref.target,
    alias: ref.alias || "",
  };
}

/** Mutate the source block line referenced by `mirrorRef` (`{ path, blockId }`), idempotently. */
export async function updateMirrorBlock(plugin, mirrorRef, mutateLine) {
  if (!mirrorRef?.path || !mirrorRef?.blockId || typeof mutateLine !== "function") {
    return { ok: false, changed: false };
  }
  const result = { ok: false, changed: false, path: mirrorRef.path, line: -1, before: "", after: "" };
  await updateNote(plugin, mirrorRef.path, (text) => {
    const crlf = /\r\n/.test(text);
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    const task = J.findTaskByBlockId(text, mirrorRef.blockId);
    let idx = task ? task.line : -1;
    if (idx < 0) {
      const fenced = J.fencedLines(lines);
      idx = lines.findIndex((line, i) => !fenced.has(i) && J.blockIdOf(line) === mirrorRef.blockId);
    }
    if (idx < 0 || idx >= lines.length) return text;
    const before = lines[idx];
    const next = mutateLine(before, idx, lines);
    result.ok = true;
    result.line = idx;
    result.before = before;
    result.after = typeof next === "string" ? next : before;
    if (typeof next !== "string" || next === before) return text;
    lines[idx] = next;
    result.changed = true;
    return lines.join(crlf ? "\r\n" : "\n");
  });
  return result;
}

export function projectFolderSuggestions(plugin, limit = 8) {
  return recentProjectFolders(resolveKernelContext(plugin).tracking.usage?.meta, { limit: limit * 2 })
    .filter((item) => !sameFolder(item.path, resolveKernelContext(plugin).host.vaultPath) && !isTempPath(item.path))
    .slice(0, limit);
}

export function openProjectFolder(plugin, dirPath) {
  if (!dirPath) return;
  openLocalPath(dirPath, { app: resolveKernelContext(plugin).host.app });
}
