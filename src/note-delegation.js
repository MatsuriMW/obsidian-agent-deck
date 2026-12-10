import fs from "fs";
import path from "path";
import { Menu } from "obsidian";
import { semanticTaskId } from "./task-id.js";
import { defaultDestination, activeJob, canOpenClient } from "./workflow.js";
import { AGENTS, AGENT_ORDER, ITEM_MIME, dayKeyToday, truncate, resolveRecordRules } from "./constants.js";
import { getAgentCapability } from "./agent-registry.js";
import { openExternal, openLocalPath, writeClipboard, isMarkdownView } from "./host-bridge.js";
import { blockAt, paragraphBlock, delegationText, findDraftLink, findLink, owningSessionTask } from "./delegation-payload.js";
import { openAgentApp as openAgentAppRaw } from "./session-launcher.js";
import { freshTaskText, stripInternalIdentifiers } from "./harness.js";
import { detectEol, normalizeEol, writeAtomicSync } from "./platform.js";
import {
  extractDirtyDeliverables,
  formatGitVersionTag,
  formatHandoffSection,
  formatPortableHandoffPack,
  inspectGitWorktree,
  listHandoffProposals,
  parseTaskHandoff,
  renderHandoffTemplate,
  verifyDeliverables,
} from "./context-core/task-handoff.js";
import { isHandoffHeaderLine } from "./context-core/note-hygiene.js";
import { ancestorLines } from "./outline.js";
import { folderExists, resolveProjectForTask, sameFolder } from "./project-folders.js";
import { projectNameForSelection, resolveTaskProjectState } from "./project-folder-picker.js";
import { DelegateOptionsModal, ConfirmSendModal, defaultWorkMode } from "./dialog.js";
import { agentIcon, setLucide } from "./icons.js";
import { blockSessionMap } from "./ai-records.js";
import { parentTimelineLine as findParentTimelineLine, recordCopyText, recordDeleteRange } from "./record-menu.js";
import * as J from "./journal.js";
import { mentionOptions, mentionTrigger, taskMention } from "./task-mentions.js";
import { t } from "./i18n.js";
import {
  copyTaskMarkdown, copyTaskMarkdownTable, copyTaskPlainText, copyTaskJson,
  exportTaskToPdf, exportTaskToHtml, exportTaskToMarkdown, exportTaskToJson, exportTaskToCsv,
  saveTaskAsFile,
} from "./task-export.js";
import { hasAgentCapability, canContinueSession as canContinueSessionHelper, canDelegateDrop } from "./agent-registry.js";
import { updateNote } from "./note-updates.js";
import { QUESTION_RE, pendingQuestion, latestWrittenAnswer } from "./thread-replies.js";
import { isActiveNowSession } from "./project-workbench.js";
import { countFocusActive, resolveWipLimit } from "./staged-queue.js";
import {
  getStagedQueueItems,
  refreshStagedQueue,
  scheduleStagedQueueRefresh,
  markTaskAsTodo4Ai,
  stageActiveEditorTask,
  dispatchStagedItem,
  dispatchNextStaged,
  openBatchStagedModal,
  captureToTodayJournal,
  openQuickCaptureModal,
  setSessionAmbient,
} from "./staged-queue-controller.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { sessionProjectName } from "./session-paths.js";
import { registeredProjectRoot } from "./project-folders.js";
import { formatHostProjectLabel } from "./remote-ssh-config.js";
export {
  getStagedQueueItems,
  refreshStagedQueue,
  scheduleStagedQueueRefresh,
  markTaskAsTodo4Ai,
  stageActiveEditorTask,
  dispatchStagedItem,
  dispatchNextStaged,
  openBatchStagedModal,
  captureToTodayJournal,
  openQuickCaptureModal,
  setSessionAmbient,
};

// ---------- drag and drop ----------
// 一个会话绑到了日记里（拖拽、委派、归档收尾）：告诉自动记日记别再替它新写一行
export function markBound(plugin, sid, blockId = "", key = "", extra = null) {
  if (!sid) return;
  const day = dayKeyToday(resolveKernelContext(plugin).host.settings);
  const st = ((resolveKernelContext(plugin).host.settings.autoLogState ||= {})[day] ||= {});
  const prev = st[sid] || {};
  st[sid] = {
    ...prev,
    skip: true,
    bound: true,
    ...(blockId ? { blockId } : {}),
    ...(key ? { key } : {}),
    ...(extra && typeof extra === "object" ? extra : {}),
  };
  resolveKernelContext(plugin).host.saveSettings().catch(() => {});
}

export async function toggleRecordPin(plugin, path, lineIndex, { editor = null } = {}) {
  if (!path || !Number.isInteger(lineIndex) || lineIndex < 0) return false;
  let nowPinned = false;
  if (editor?.cm?.state?.doc && lineIndex < editor.cm.state.doc.lines) {
    const lineObj = editor.cm.state.doc.line(lineIndex + 1);
    const next = J.togglePinMarker(lineObj.text);
    nowPinned = J.hasPinMarker(next);
    if (next !== lineObj.text) {
      editor.cm.dispatch({ changes: { from: lineObj.from, to: lineObj.to, insert: next } });
    }
    resolveKernelContext(plugin).host.notice(nowPinned ? t("已 Pin 关键记录") : t("已取消 Pin"), 3000);
    return nowPinned;
  }
  await updateNote(plugin, path, (text) => {
    const lines = text.split("\n");
    if (lineIndex >= lines.length) return text;
    const next = J.togglePinMarker(lines[lineIndex]);
    nowPinned = J.hasPinMarker(next);
    lines[lineIndex] = next;
    return lines.join("\n");
  });
  resolveKernelContext(plugin).host.notice(nowPinned ? t("已 Pin 关键记录") : t("已取消 Pin"), 3000);
  return nowPinned;
}

export function parentTimelineLine(lines, line) {
  return findParentTimelineLine(lines, line);
}

export function recordSessionAt(plugin, lines, parentLine) {
  const bid = J.blockIdOf(lines[parentLine] || "");
  if (!bid) return null;
  const sids = blockSessionMap(plugin).get(bid);
  if (!sids || !sids.size) return null;
  return [...sids]
    .map((sid) => resolveKernelContext(plugin).tracking.usage.meta.get(sid))
    .filter(Boolean)
    .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))[0] || null;
}

export async function copyRecordLine(plugin, line, mode = "all") {
  const out = recordCopyText(line, mode);
  const copied = writeClipboard(out, { app: resolveKernelContext(plugin).host.app });
  resolveKernelContext(plugin).host.notice(copied ? t("已复制这一轮记录") : t("复制失败，请手动选择文本"), 3000);
}

export function deleteRecordBlock(plugin, editor, line) {
  const lines = editor.getValue().split("\n");
  const range = recordDeleteRange(lines, line);
  if (!range) return false;
  editor.replaceRange("", range.from, range.to);
  resolveKernelContext(plugin).host.notice(t("已删除这一轮记录"), 3000);
  return true;
}

export function taskBlockId(plugin, seed, agent, title) {
  return semanticTaskId(plugin, seed, agent, title);
}

function sessionProjectLabel(plugin, { agent, title, meta, live }) {
  const rules = resolveRecordRules(plugin.settings);
  if (!rules.projectPrefix) return "";
  const cwd = live?.cwd || meta.cwd || "";
  const remoteHost = live?.remoteHost || meta.remoteHost || "";
  const project = sessionProjectName((!remoteHost && registeredProjectRoot(plugin.settings, cwd)) || cwd);
  if (project) return formatHostProjectLabel(remoteHost, project, plugin.settings);
  const agentId = agent || meta.agent || live?.agent || "claude";
  if (getAgentCapability(agentId).allowTitleFallbackOnNoProject) {
    return formatHostProjectLabel(remoteHost, String(meta.title || live?.title || title || "").trim(), plugin.settings);
  }
  return formatHostProjectLabel(remoteHost, "", plugin.settings);
}

// 面板里的会话卡片拖到了笔记第 line 行上（默认挂为子块；按住 ⌥ 直接绑定这一项）
export async function bindSessionAt(plugin, cm, line, data, { below = false, direct = false } = {}) {
  let view = null;
  resolveKernelContext(plugin).host.app.workspace.iterateAllLeaves((leaf) => { const v = leaf.view; if (!view && isMarkdownView(v) && v.editor && v.editor.cm === cm) view = v; });
  if (!view || !data || !data.sid) return;
  const sid = data.sid;
  const meta = resolveKernelContext(plugin).tracking.usage.meta.get(sid) || {};
  const live = resolveKernelContext(plugin).tracking.liveSessions({ hours: 24 }).find((x) => x.sid === sid);
  const day = dayKeyToday(resolveKernelContext(plugin).host.settings);
  const rec = ((resolveKernelContext(plugin).host.settings.autoLogState || {})[day] || {})[sid];
  const daySess = ((resolveKernelContext(plugin).tracking.usage.summary(day) || {}).list || []).find((x) => x.sid === sid);
  const { start: since, end: until } = J.sessionRecordSpan({
    segs: daySess?.segs, meta: live || meta, kw: J.kwForState(live?.state || meta.state),
    idleMinutes: Math.max(5, resolveKernelContext(plugin).host.settings.autoLogIdle || 10),
  });
  const before = cm.state.doc.toString(), lines = before.split(/\r?\n/), notePath = view.file.path;
  const agent = data.agent || meta.agent || "claude";
  const title = data.title || meta.title || (meta.text || "").split(" / ")[0] || sid.slice(0, 8);
  const rules = resolveRecordRules(plugin.settings);
  const project = sessionProjectLabel(plugin, { agent, title, meta, live });
  const autoTitle = J.formatProjectAutoTitle(title, project, rules.titleMax, { wikiLink: rules.projectWikiLink });
  const bound = plugin.settings.taskBindings?.[sid];
  const todayPath = resolveKernelContext(plugin).journal.autoLog?.journalPath?.(day);
  const trackedId = bound?.path === notePath ? bound.blockId
    : (rec?.path || todayPath) === notePath ? rec?.blockId : "";
  const drop = J.dropKind(lines, line, below, true);
  const targetLine = drop?.kind === "bind" ? drop.line : -1;
  const targetBlock = J.blockIdOf(lines[targetLine] || "");
  const hasSessionId = (id) => Boolean(id && (id === trackedId
    || (J.isDeckBlockId(id) && id.endsWith(`-${J.shortSessionId(sid)}`))));
  const sameSessionDrop = targetLine >= 0 && (hasSessionId(targetBlock)
    || J.linkUnder(lines, targetLine)?.sid === sid || J.ownedBySession(lines, sid) === targetLine);
  if (sameSessionDrop) line = targetLine;
  const anchor = lines[line];
  const targetTitle = J.splitTask(lines[targetLine] || "");
  const unprefixed = J.formatProjectAutoTitle(title, "", rules.titleMax);
  const retitleAuto = sameSessionDrop && targetTitle?.auto && Boolean(project)
    && J.stripInlineTitleMarkup(targetTitle.title) === unprefixed;
  const existingId = trackedId && J.uniqueTaskLine(lines, trackedId) >= 0 ? trackedId : "";
  const bindDirect = direct || sameSessionDrop;
  let blockId = (sameSessionDrop && targetBlock) || existingId || (bindDirect && !below && J.blockIdOf(anchor));
  if (!blockId && resolveKernelContext(plugin).delegation.taskBlockId) {
    blockId = await resolveKernelContext(plugin).delegation.taskBlockId(sid, agent, title);
    if (resolveKernelContext(plugin).host._unloaded || view.file?.path !== notePath || view.editor.cm !== cm) return;
    const current = cm.state.doc.toString();
    if (current !== before) {
      const matches = current.split("\n").flatMap((raw, n) => raw === anchor ? [n] : []);
      if (matches.length !== 1) return resolveKernelContext(plugin).host.notice(t("笔记在拖的时候变了，再拖一次"));
      line = matches[0];
    }
  }
  const text = cm.state.doc.toString();
  const res = J.bindInto(text, line, {
    sid, agent, title, autoTitle,
    state: (live && live.state) || meta.state || "idle", since, until,
    segs: daySess?.segs, tok: (daySess?.out || 0) + (daySess?.fresh || 0),
    dropKey: null,
    blockId: blockId || "", preserveKeyword: sameSessionDrop, retitleAuto,
  }, { below, direct: bindDirect, ensureBlockId: true, rules: resolveKernelContext(plugin).host.settings.recordRules });
  if (res.error) return resolveKernelContext(plugin).host.notice(res.error, 6000);
  const change = J.diffLines(text, res.text);
  if (change) view.editor.transaction({ changes: [change] });
  const boundRaw = res.line != null ? (res.text.split("\n")[res.line] || "") : "";
  const key = boundRaw ? J.workKey(J.kwLine(boundRaw)?.body || boundRaw) : "";
  (resolveKernelContext(plugin).host.settings.taskBindings ||= {})[sid] = { sid, agent: data.agent || meta.agent || "claude", path: view.file.path, blockId: res.blockId || "", key };
  resolveKernelContext(plugin).delegation.markBound(sid, res.blockId || "", key);
  const a = AGENTS[data.agent] || AGENTS.claude;
  const msg = res.kind === "child"
    ? t("🔗 已挂为子块：{agent} 会话会作为这条日注的子项持续更新，不改动原文", { agent: a.short })
    : res.kind === "bind"
    ? t("🔗 已绑定：{agent} 会话的每轮 💬、❓、⏱ 和状态都会跟着这一项走", { agent: a.short })
    : t("🔗 新建了一项并绑上 {agent} 会话", { agent: a.short });
  resolveKernelContext(plugin).host.notice(msg, 5000);
  setTimeout(() => resolveKernelContext(plugin).journal.journalSync.run({ force: true }).catch(() => {}), 300);
  resolveKernelContext(plugin).ui.refreshUI();
}

function applyTaskLineTreeOp(plugin, cmOrView, srcLine, srcLineText, runOp) {
  let view = isMarkdownView(cmOrView) ? cmOrView : null;
  if (!view) {
    resolveKernelContext(plugin).host.app.workspace.iterateAllLeaves((leaf) => {
      const v = leaf.view;
      if (!view && isMarkdownView(v) && v.editor && v.editor.cm === cmOrView) view = v;
    });
  }
  if (!view || !view.editor) return null;
  const text = view.editor.getValue();
  const lines = text.split("\n");
  let sLine = srcLine;
  if (srcLineText && lines[sLine] !== srcLineText) {
    const idx = lines.indexOf(srcLineText);
    if (idx >= 0) sLine = idx;
  }
  const out = runOp({ text, sLine, view });
  if (!out) return null;
  if (out.error) { resolveKernelContext(plugin).host.notice(out.error, 6000); return null; }
  const change = J.diffLines(text, out.text);
  if (change) view.editor.transaction({ changes: [change] });
  const afterLines = out.text.split("\n");
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs)) {
    if (view.file && job.path === view.file.path && out.matchesJob(job, sLine)) {
      job.line = out.line;
      if (out.updateJobBlockId) job.blockId = out.blockId;
      job.lineText = afterLines[out.line] || job.lineText;
    }
  }
  resolveKernelContext(plugin).host.saveSettings().catch(() => {});
  resolveKernelContext(plugin).host.notice(out.notice, 5000);
  setTimeout(() => resolveKernelContext(plugin).journal.journalSync.run({ force: true }).catch(() => {}), 300);
  resolveKernelContext(plugin).ui.refreshUI();
  return out;
}

// 把笔记里的第 srcLine 条任务合并/绑定到第 dstLine 条任务上（不管是 🤖 自动记的还是人写的）
export function mergeTaskLines(plugin, cmOrView, srcLine, dstLine, srcLineText = "") {
  applyTaskLineTreeOp(plugin, cmOrView, srcLine, srcLineText, ({ text, sLine }) => {
    const res = J.mergeTasks(text, sLine, dstLine, { showTimeRange: resolveRecordRules(resolveKernelContext(plugin).host.settings).showTimeRange });
    if (res.error) return { error: res.error };
    for (const daySt of Object.values(resolveKernelContext(plugin).host.settings.autoLogState || {})) {
      if (!daySt || typeof daySt !== "object") continue;
      for (const rec of Object.values(daySt)) {
        if (!rec || typeof rec !== "object") continue;
        if ((res.srcKey && rec.key === res.srcKey) || (res.srcBlockId && rec.blockId === res.srcBlockId) || (res.dstKey && rec.key === res.dstKey)) {
          rec.key = res.key;
          rec.label = res.body;
          rec.blockId = res.blockId;
          rec.created = false;
        }
      }
    }
    return {
      ...res,
      updateJobBlockId: true,
      matchesJob: (job, sl) => job.line === sl || job.line === dstLine || Boolean(res.srcBlockId && job.blockId === res.srcBlockId),
      notice: t("🔗 已合并条目：会话记录与结论已归入「{title}」", { title: truncate(res.body, 28) }),
    };
  });
}

// 把笔记里的第 srcLine 条任务整块挂为第 dstLine 条任务的子块（不动母块原文）
export function nestTaskLines(plugin, cmOrView, srcLine, dstLine, srcLineText = "") {
  applyTaskLineTreeOp(plugin, cmOrView, srcLine, srcLineText, ({ text, sLine }) => {
    const res = J.nestTask(text, sLine, dstLine);
    if (res.error) return { error: res.error };
    return {
      ...res,
      updateJobBlockId: false,
      matchesJob: (job, sl) => job.line === sl || Boolean(res.blockId && job.blockId === res.blockId),
      notice: t("🔗 已挂为「{title}」的子块", { title: truncate(res.dstBody || "", 28) }),
    };
  });
}

export function openMergeTaskForEditor(plugin, editor, view, event = null) {
  if (!view || !view.file) return;
  const line = editor.getCursor().line;
  const lines = editor.getValue().split("\n");
  let taskLine = line;
  if (!J.kwLine(lines[taskLine])) {
    const owner = J.markOwner(lines, taskLine);
    if (owner >= 0 && J.kwLine(lines[owner])) taskLine = owner;
    else return resolveKernelContext(plugin).host.notice(t("先把光标放在一条任务行上"));
  }
  const candidates = J.taskItems(lines.join("\n")).filter((item) => item.line !== taskLine);
  if (!candidates.length) return resolveKernelContext(plugin).host.notice(t("当前笔记里没有别的任务条目可合并"));
  const menu = new Menu();
  for (const c of candidates.slice(0, 20)) {
    menu.addItem((mi) => {
      const tag = c.auto ? "🤖 " : "";
      mi.setTitle(t("合并到：{title}", { title: `${tag}${truncate(c.body.replace(/^🤖\s*/, ""), 36)}` }));
      mi.setIcon("git-merge");
      mi.onClick(() => resolveKernelContext(plugin).delegation.mergeTaskLines(view, taskLine, c.line, lines[taskLine]));
    });
  }
  if (event) menu.showAtMouseEvent(event);
  else {
    const coords = editor.cm && editor.cm.coordsAtPos ? editor.cm.coordsAtPos(editor.posToOffset(editor.getCursor())) : null;
    if (coords) menu.showAtPosition({ x: coords.left, y: coords.bottom });
    else {
      const w = typeof window !== "undefined" ? window.innerWidth : 800;
      const h = typeof window !== "undefined" ? window.innerHeight : 600;
      menu.showAtPosition({ x: w / 2, y: h / 3 });
    }
  }
}

// 编辑器里开始拖一项（把手或选中的文字）：记下来源，拖到 Agent 卡片上时用
export function noteDragItem(plugin, src, { doc = typeof document !== "undefined" ? document : null, timerSetTimeout = setTimeout } = {}) {
  resolveKernelContext(plugin).ui._dragCleanup?.();
  const item = resolveKernelContext(plugin).ui._dragItem = { ...src, at: Date.now() };
  if (!doc) return;
  doc.body.classList.add("ad-dragging-item");
  const off = (e) => {
    resolveKernelContext(plugin).ui._dragCleanup = null;
    doc.body.classList.remove("ad-dragging-item");
    for (const el of doc.querySelectorAll(".ad-agentcard, .ad-sess")) {
      el.classList.remove("is-drop", "is-cli", "is-drop-blocked");
      if (el.dataset) delete el.dataset.adHoverMeta;
      if (el.dataset?.dropHintDefault) el.setAttribute("data-drop-hint", el.dataset.dropHintDefault);
    }
    doc.removeEventListener("dragend", off, true);
    doc.removeEventListener("drop", off, true);
    // drop 先于卡片自己的 drop 处理（捕获阶段），来源要留给它读；drop/dragend 结束后清 _dragItem 并补画拖放期间延后的侧栏视图
    if (e && (e.type === "dragend" || e.type === "drop")) {
      timerSetTimeout(() => {
        if (resolveKernelContext(plugin).ui._dragItem && resolveKernelContext(plugin).ui._dragItem.at === item.at) resolveKernelContext(plugin).ui._dragItem = null;
        if (!doc.body.classList.contains("ad-dragging-item")) {
          for (const v of resolveKernelContext(plugin).ui.views || []) if (v._pendingRender) v.render();
        }
      }, 0);
    }
  };
  resolveKernelContext(plugin).ui._dragCleanup = off;
  doc.addEventListener("dragend", off, true);
  doc.addEventListener("drop", off, true);
}

export function acceptsItemDrag(plugin, e) {
  const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
  if (types.includes(ITEM_MIME)) return true;
  return types.includes("text/plain") && resolveKernelContext(plugin).ui._dragItem && Date.now() - resolveKernelContext(plugin).ui._dragItem.at < 120000;
}

export function readItemDrag(plugin, e) {
  try { const raw = e.dataTransfer.getData(ITEM_MIME); if (raw) return JSON.parse(raw); } catch { /* fall back */ }
  return resolveKernelContext(plugin).ui._dragItem && Date.now() - resolveKernelContext(plugin).ui._dragItem.at < 120000 ? resolveKernelContext(plugin).ui._dragItem : null;
}

// 笔记里的一项拖到了某个 Agent 卡片上：Claude / DSH 后台直接跑，Codex / WorkBuddy 打开客户端交接
// 这一项能不能委派：能就给出笔记、行和整块，不能就给出原因
export async function delegateTarget(plugin, item, { newSession = false } = {}) {
  if (!item || !item.path) return { error: t("没认出拖的是哪一项") };
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(item.path);
  if (!file) return { error: t("找不到这篇笔记") };
  const view = resolveKernelContext(plugin).host.viewForPath(item.path);
  const lines = (view && (!view.getMode || view.getMode() === "source") ? view.editor.getValue() : await resolveKernelContext(plugin).host.app.vault.read(file)).split(/\r?\n/);
  const line = lines[item.line] === item.lineText ? item.line : lines.indexOf(item.lineText);
  if (line < 0) return { error: t("这一行刚改过，重新来一次") };
  // 自动记录也可以作为任务；只有这一块自己的绑定才阻止重复发送。
  // 不带列表标记的普通段落没有子块，就把这一行当成一项。
  const block = blockAt(lines, line) || paragraphBlock(lines, line);
  if (!newSession && block && findLink(lines, block)) return { error: t("已经绑着会话，不委派") };
  return { file, lines, line, block };
}

export async function delegateDrop(plugin, agent, item, fromEl, { cli = false, destination, permission, cwd = "", explicitVault = false, preferredCwd = "", projectName = "", fromDialog = false, newSession = false, confirmed = false, expectedText, boardContext = "", model = "", explicitAgent = false, excludeMemoryIds = null, ambient = false, handoffMeta = null } = {}) {
  resolveKernelContext(plugin).ui._dragItem = null;
  if (!canDelegateDrop(agent)) return;
  const target = await resolveKernelContext(plugin).delegation.delegateTarget(item, { newSession });
  if (target.error) return resolveKernelContext(plugin).host.notice(target.error);
  if (confirmed && expectedText !== undefined && delegationText(target.lines, target.block, { newSession }) !== expectedText) return resolveKernelContext(plugin).host.notice(t("任务内容已变化，请重新预览后发送"));
  try {
    let ignoreMention = newSession;
    if (explicitAgent && !ignoreMention) {
      try {
        const headLine = target.block?.text?.split("\n")[0] || "";
        const m = taskMention(headLine, mentionTrigger(plugin));
        if (m && m.agent !== agent) ignoreMention = true;
      } catch {
        ignoreMention = true;
      }
    }
    const opts = mentionOptions(plugin, { ...target, agent, ignoreMention });
    // 右键菜单里点名的模型：只在这一项确实按那个 Agent 走时生效，别盖掉正文里的 @agent。
    if (model && opts.agent === agent) opts.model = model;
    agent = opts.agent;
    destination ||= cli && hasAgentCapability(agent, "terminalHandoff") ? "terminal" : defaultDestination(plugin, agent);
    if (!confirmed) {
      const mode = permission || defaultWorkMode(agent, resolveKernelContext(plugin).host.settings);
      const draftLink = findDraftLink(target.lines, target.block);
      const draft = draftLink && resolveKernelContext(plugin).delegation.delegator?.readDraft ? await resolveKernelContext(plugin).delegation.delegator.readDraft(draftLink, null, { consume: false }) : null;
      const blockHandoff = parseTaskHandoff(target.block?.text || "");
      const handoffCwd = blockHandoff.cwd && folderExists(blockHandoff.cwd) ? blockHandoff.cwd : "";
      const initCwd = preferredCwd || handoffCwd || (draft?.cwd && folderExists(draft.cwd) ? draft.cwd : "");
      const projectState = resolveTaskProjectState(plugin, item.path, target.lines, target.block, { preferredCwd: initCwd });
      const previewModel = opts.model !== undefined && opts.model !== "" ? opts.model : resolveKernelContext(plugin).tracking.defaultModel(agent);
      const ctxLines = ancestorLines(target.lines, target.block.start);
      const combinedPreviewText = [target.block.text, ...ctxLines].join("\n");
      const previewRefs = [...combinedPreviewText.matchAll(/\[\[([^\]]+)\]\]/g)]
        .map((m) => String(m[1] || "").split("|")[0].split("#")[0].trim())
        .filter(Boolean);
      const loadPreviewMemories = async (selState) => {
        if (draft || resolveKernelContext(plugin).host.settings.dream?.inject === false || typeof resolveKernelContext(plugin).memory.dreaming?.previewContext !== "function") return [];
        const selProj = projectNameForSelection(plugin, selState, selState.cwd);
        const selIsCode = Boolean(selProj || (selState.cwd && resolveKernelContext(plugin).host.vaultPath && !sameFolder(selState.cwd, resolveKernelContext(plugin).host.vaultPath)));
        return resolveKernelContext(plugin).memory.dreaming.previewContext(combinedPreviewText, {
          projectName: selProj,
          isCodeProject: selIsCode,
          refs: previewRefs,
        });
      };
      const previewMemories = await loadPreviewMemories(projectState);
      const wipLimit = resolveWipLimit(resolveKernelContext(plugin).host.settings);
      const liveNow = (resolveKernelContext(plugin).tracking.liveSessions?.({ hours: 6 }) || []).filter((x) => isActiveNowSession(x));
      const focusActive = countFocusActive(liveNow, resolveKernelContext(plugin).host.settings, { jobs: resolveKernelContext(plugin).delegation.jobs });
      const alreadyStaged = J.kwLine(target.lines[target.block.start])?.kw === "TODO4AI";
      const wipInfo = !newSession && !alreadyStaged && wipLimit > 0 ? { active: focusActive, limit: wipLimit } : null;
      new ConfirmSendModal(resolveKernelContext(plugin).host.app, {
        agent, text: stripInternalIdentifiers(newSession ? freshTaskText(target.block.text) : target.block.text), path: item.path,
        context: ctxLines.map((l) => stripInternalIdentifiers(l)),
        where: `${resolveKernelContext(plugin).tracking.modelLabel(previewModel) || t("客户端模型")} · ${opts.effort || resolveKernelContext(plugin).host.settings.delegate[agent]?.effort || t("客户端强度")}`,
        destination, permission: mode, newSession, draft, plugin, projectState, memories: previewMemories,
        previewMemoryLoader: loadPreviewMemories,
        skillPreviewLoader: (dest) => resolveKernelContext(plugin).delegation.delegator.skillCardPreview?.({
          file: { path: item.path }, block: target.block, contextLines: ctxLines, opts: { agent, destination: dest },
        }, draft?.raw || ""),
        wipInfo,
        onStage: () => markTaskAsTodo4Ai(plugin, item.path, target.block.start),
      }, (chosen, chosenMode, chosenProject, extra) => resolveKernelContext(plugin).delegation.delegateDrop(agent, item, null, {
        destination: chosen,
        permission: chosenMode,
        cwd: chosenProject?.cwd || "",
        explicitVault: Boolean(chosenProject?.explicitVault),
        projectName: chosenProject?.projectName || "",
        fromDialog: !!chosenProject,
        newSession,
        confirmed: true,
        expectedText: delegationText(target.lines, target.block, { newSession }),
        boardContext,
        model,
        explicitAgent,
        excludeMemoryIds: extra?.excludeMemoryIds || null,
        ambient,
        handoffMeta,
      })).open();
      return;
    }
    await resolveKernelContext(plugin).delegation.delegator.delegate({
      ...opts,
      destination,
      permission: permission || opts.permission || "",
      ...(cwd ? { cwd } : (preferredCwd ? { preferredCwd } : {})),
      ...(explicitVault ? { explicitVault: true } : {}),
      ...(projectName ? { projectName } : {}),
      ...(fromDialog ? { fromDialog: true } : {}),
      ...(excludeMemoryIds?.length ? { excludeMemoryIds } : {}),
      newSession,
      ...(boardContext ? { boardContext } : {}),
      ...(ambient ? { ambient: true } : {}),
      ...(handoffMeta ? { handoffMeta } : {}),
    });
    if (item?.path) scheduleStagedQueueRefresh(plugin, { path: item.path });
  } catch (e) { resolveKernelContext(plugin).host.notice(String(e.message || e), 8000); }
  resolveKernelContext(plugin).ui.refreshUI();
}

export async function gripSend(plugin, item) {
  const file = item?.path ? resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(item.path) : null;
  if (file) {
    const lines = (await resolveKernelContext(plugin).host.readNote(item.path)).split(/\r?\n/);
    const line = lines[item.line] === item.lineText ? item.line : (item.lineText ? lines.indexOf(item.lineText) : item.line);
    if (line >= 0 && resolveKernelContext(plugin).delegation.sessionsAtTask(item.path, line, lines).length) return resolveKernelContext(plugin).delegation.taskActions(item.path, line);
  }
  return resolveKernelContext(plugin).delegation.delegateDrop(resolveKernelContext(plugin).tracking.defaultTarget(), item);
}

export function canContinueSession(plugin, session, opts) {
  return canContinueSessionHelper(session, resolveKernelContext(plugin).delegation.jobs, opts);
}

// 人在场的一键派发：把这一行任务交给 TeleAgent 的 UI Automation 通道，自动建任务、填词并点「运行」。
// 项目名从任务上下文里解析（wikilink / 标题前缀 / 笔记路径），解析不到就明确拒绝——
// 猜错项目会把任务派进别的代码库，比不派发更糟。
export async function dispatchToTeleagent(plugin, path, line, lines) {
  // 复用拖拽入口的解析：它会把笔记文件对象、整篇行数组和块结构都补齐，
  // handoff 里的 resolveBlockContext 要的就是 file/lines/block，只给 path/line 会报“没有当前笔记”。
  const target = await resolveKernelContext(plugin).delegation.delegateTarget({ path, line, lineText: lines[line] }, { newSession: true });
  if (target.error) {
    resolveKernelContext(plugin).host.notice(target.error, 6000);
    return;
  }
  const blockText = String(target.lines[target.line] || "");
  const context = target.lines.slice(Math.max(0, target.line - 4), target.line + 1);
  const resolved = resolveProjectForTask({ settings: resolveKernelContext(plugin).host.settings, notePath: path, contextLines: context, blockText });
  const project = String(resolved?.name || "").trim();
  if (!project) {
    resolveKernelContext(plugin).host.notice(t("这个任务没有登记过项目目录，先在设置里登记项目文件夹"), 8000);
    return;
  }
  await resolveKernelContext(plugin).delegation.delegator.handoff({
    agent: "teleagent",
    file: target.file,
    lines: target.lines,
    line: target.line,
    block: target.block,
    projectName: project,
    autoSend: true,
  });
}

function populateTaskSessionItems(plugin, add, {
  path,
  lines,
  block,
  sessions,
  sourceView = null,
  skipViewSids = null,
  compactRedelegate = false,
  menu = null,
  questionLine = -1,
}) {
  const ctx = resolveKernelContext(plugin);
  const blockId = J.blockIdOf(lines[block.start]);
  const thread = ctx.delegation.threadAt(lines, block.start);
  if (thread?.question && pendingQuestion(thread.parsed)) {
    const exactQ = QUESTION_RE.test(lines[questionLine] || "")
      ? thread.parsed.questions.find((q) => q.line === questionLine && q.answerLine < 0)
      : null;
    const targetQ = exactQ || thread.question;
    add((mi) => mi.setTitle(t("✍️ 回复这一问…")).onClick(() => {
      if (sourceView?.editor) sourceView.editor.setCursor({ line: targetQ.line, ch: 0 });
      ctx.delegation.replyToQuestion(path, sourceView?.editor, { line: targetQ.line });
    }));
    if (!compactRedelegate) {
      add((mi) => mi.setTitle(t("复制这一问的块引用（[[笔记#^块号]]）")).onClick(() => ctx.delegation.copyQuestionRef(path, { ...thread, question: targetQ })));
      menu?.addSeparator?.();
    }
  } else {
    const written = latestWrittenAnswer(lines, block);
    if (written && written.question && !written.hasResultAfter && sessions.some((s) => ctx.delegation.canContinueSession(s))) {
      add((mi) => mi.setTitle(t("发送已写回答并继续")).setIcon("send").onClick(() => ctx.delegation.submitWrittenReply(path, sourceView?.editor, { line: block.start })));
      if (!compactRedelegate) menu?.addSeparator?.();
    }
  }
  for (const [index, session] of sessions.entries()) {
    const title = `${AGENTS[session.agent]?.name || session.agent} · ${t("会话 {n}", { n: index + 1 })}`;
    if (ctx.delegation.canContinueSession(session, { requireSid: false })) {
      add((mi) => mi.setTitle(t("继续对话（追问）· {title}", { title })).setIcon("message-square-plus").setDisabled(!session.sid || activeJob(session)).onClick(() => ctx.delegation.openFollowUp(session, { path, line: block.start, blockId, title: session.title || session.name || "" })));
    }
    if (!(skipViewSids && session.sid && skipViewSids.has(session.sid))) {
      add((mi) => mi.setTitle(t("查看正文与保存对话 · {title}", { title })).setDisabled(!session.sid).onClick(() => ctx.delegation.openConversation(session)));
    }
    if (canOpenClient(session)) add((mi) => mi.setTitle(t("在客户端打开 · {title}", { title })).setDisabled(!session.sid || (hasAgentCapability(session.agent, "waitDesktopUntilDone") && activeJob(session))).onClick(() => ctx.delegation.openClientSession(session)));
    if (activeJob(session) && ctx.delegation.delegator.runners.has(session.id)) add((mi) => mi.setTitle(t("停止执行 · {title}", { title })).onClick(() => ctx.journal.cancelJob(session.id)));
    else if (session.handoff && !session.sid && activeJob(session)) add((mi) => mi.setTitle(t("取消交接 · {title}", { title })).onClick(() => ctx.journal.cancelJob(session.id)));
    if (!compactRedelegate) menu?.addSeparator?.();
  }
  const prevCwd = sessions.find((s) => s?.cwd && folderExists(s.cwd))?.cwd || "";
  const lastSession = sessions.at(-1);
  const handoffMeta = {
    prevAgent: lastSession?.agent || "",
    prevCwd,
    prevState: lastSession?.state || "",
  };
  const enabledAgents = AGENT_ORDER.filter((a) => ctx.tracking.agentEnabled(a) && canDelegateDrop(a));
  if (compactRedelegate) {
    if (enabledAgents.length) {
      add((mi) => {
        mi.setTitle(t("重新委派（新会话）")).setIcon("refresh-cw");
        const sub = typeof mi.setSubmenu === "function" ? mi.setSubmenu() : null;
        if (!sub) {
          mi.onClick(() => ctx.delegation.taskActions(path, block.start));
          return;
        }
        for (const agent of enabledAgents) {
          sub.addItem((entry) => entry
            .setTitle(AGENTS[agent].name)
            .onClick(() => ctx.delegation.delegateDrop(agent, { path, line: block.start, lineText: lines[block.start] }, null, { newSession: true, ...(prevCwd ? { preferredCwd: prevCwd } : {}), handoffMeta })));
        }
      });
    }
  } else {
    for (const agent of enabledAgents) {
      add((mi) => mi.setTitle(t("重新委派（新会话）· {agent}", { agent: AGENTS[agent].name })).onClick(() => ctx.delegation.delegateDrop(agent, { path, line: block.start, lineText: lines[block.start] }, null, { newSession: true, ...(prevCwd ? { preferredCwd: prevCwd } : {}), handoffMeta })));
    }
  }
}

export async function taskActions(plugin, path, line, event) {
  const ctx = resolveKernelContext(plugin);
  const sourceView = ctx.host.sourceViewForPath(path);
  let text;
  if (sourceView?.editor) {
    text = sourceView.editor.getValue();
  } else {
    try { text = await ctx.host.readNote(path); } catch { return; }
  }
  const lines = text.split(/\r?\n/);
  const owned = owningSessionTask(plugin, path, lines, line, { includeRecords: true });
  const targetLine = owned ? owned.line : line;
  const block = owned?.block || blockAt(lines, targetLine);
  if (!block) return;
  const view = sourceView || ctx.host.viewForPath(path);
  const sessions = owned ? owned.sessions : ctx.delegation.sessionsAtTask(path, block.start, lines);
  const menu = new Menu();
  populateTaskSessionItems(plugin, (build) => menu.addItem(build), {
    path,
    lines,
    block,
    sessions,
    sourceView,
    compactRedelegate: false,
    menu,
    questionLine: line,
  });
  if ((process.platform === "win32" || process.platform === "linux") && resolveKernelContext(plugin).tracking.agentEnabled("teleagent")) {
    // Linux 后端目前只做到“填入 + 提示手动提交”，菜单文案不能承诺自动发送。
    const dispatchLabel = process.platform === "linux"
      ? t("派发到 TeleAgent（自动填写，需手动点运行）")
      : t("派发到 TeleAgent（自动填写并发送）");
    menu.addItem(mi => mi.setTitle(dispatchLabel).setIcon("send").onClick(() => resolveKernelContext(plugin).delegation.dispatchToTeleagent(path, block.start, lines)));
  }
  menu.addSeparator();
  menu.addItem(mi => mi.setTitle(t("复制交接包（粘贴到任意客户端）")).setIcon("clipboard-copy").onClick(() => resolveKernelContext(plugin).delegation.copyTaskHandoffPack(path, block.start, { editor: sourceView?.editor })));
  menu.addItem(mi => mi.setTitle(t("插入交接记录（自动预填）")).setIcon("repeat").onClick(() => resolveKernelContext(plugin).delegation.insertTaskHandoffTemplate(path, block.start, { editor: sourceView?.editor })));
  menu.addItem(mi => mi.setTitle(t("在项目工作台拆解并分配小队")).setIcon("folder-kanban").onClick(() => resolveKernelContext(plugin).journal.openProjectWorkbench({ path, line: block.start })));
  if (sourceView?.editor) {
    menu.addItem(mi => mi.setTitle(t("绑定或合并到其他任务")).onClick(() => { sourceView.editor.setCursor({ line: block.start, ch: 0 }); resolveKernelContext(plugin).delegation.openMergeTaskForEditor(sourceView.editor, sourceView); }));
  }
  if (event) menu.showAtMouseEvent(event);
  else {
    const rect = view?.containerEl?.getBoundingClientRect?.();
    if (rect) menu.showAtPosition({ x: rect.left + 100, y: rect.top + 100 });
    else {
      const w = typeof window !== "undefined" ? window.innerWidth : 800;
      const h = typeof window !== "undefined" ? window.innerHeight : 600;
      menu.showAtPosition({ x: w / 2, y: h / 3 });
    }
  }
  return menu;
}

export function setRecordViewIcon(el, viewMode) {
  const icons = { outline: "list-tree", table: "table", cards: "layout-grid", timeline: "history" };
  setLucide(el, icons[viewMode] || "list-tree");
}

export function populateRecordExportMenu(plugin, sub, { path = "", line = 0, viewMode = "outline" } = {}) {
  const viewLabels = {
    outline: t("大纲"),
    table: t("表格"),
    cards: t("卡片"),
    timeline: t("时间线"),
  };
  const activeViewLabel = viewLabels[viewMode] || viewLabels.outline;
  sub.addItem((si) => si
    .setTitle(t("导出为 PDF（{view}）", { view: activeViewLabel }))
    .setIcon("file-text")
    .onClick(() => exportTaskToPdf(plugin, path, line, { viewMode })));
  sub.addItem((si) => si
    .setTitle(t("导出为 HTML（{view}）", { view: activeViewLabel }))
    .setIcon("globe")
    .onClick(() => exportTaskToHtml(plugin, path, line, { viewMode })));
  sub.addItem((si) => si
    .setTitle(t("导出为 Markdown (.md)"))
    .setIcon("file-code")
    .onClick(() => exportTaskToMarkdown(plugin, path, line)));
  sub.addItem((si) => si
    .setTitle(t("导出为 JSON (.json)"))
    .setIcon("braces")
    .onClick(() => exportTaskToJson(plugin, path, line, { viewMode })));
  sub.addItem((si) => si
    .setTitle(t("导出为 CSV (.csv)"))
    .setIcon("table")
    .onClick(() => exportTaskToCsv(plugin, path, line)));

  sub.addSeparator();
  sub.addItem((si) => si
    .setTitle(t("复制为 Markdown"))
    .setIcon("clipboard-copy")
    .onClick(() => copyTaskMarkdown(plugin, path, line)));
  sub.addItem((si) => si
    .setTitle(t("复制为 Markdown 表格"))
    .setIcon("table")
    .onClick(() => copyTaskMarkdownTable(plugin, path, line)));
  sub.addItem((si) => si
    .setTitle(t("复制为纯文本"))
    .setIcon("align-left")
    .onClick(() => copyTaskPlainText(plugin, path, line)));
  sub.addItem((si) => si
    .setTitle(t("复制为 JSON"))
    .setIcon("copy")
    .onClick(() => copyTaskJson(plugin, path, line, { viewMode })));

  sub.addSeparator();
  sub.addItem((si) => si
    .setTitle(t("另存为并移出原文…"))
    .setIcon("folder-output")
    .onClick(() => saveTaskAsFile(plugin, path, line)));
}

export function openRecordViewMenu(plugin, event, { path = "", line = 0, viewMode = "outline", onSelect } = {}) {
  const menu = new Menu();
  const views = [
    ["outline", t("大纲"), "list-tree"],
    ["table", t("表格"), "table"],
    ["cards", t("卡片"), "layout-grid"],
    ["timeline", t("时间线"), "history"],
  ];
  for (const [id, label, icon] of views) {
    menu.addItem((mi) => {
      mi.setTitle(label).setIcon(icon).setChecked(viewMode === id).onClick(() => onSelect?.(id));
    });
  }
  if (path) {
    menu.addSeparator();
    const opts = { path, line, viewMode };
    menu.addItem((mi) => {
      mi.setTitle(t("导出")).setIcon("download");
      if (typeof mi.setSubmenu === "function") {
        resolveKernelContext(plugin).delegation.populateRecordExportMenu(mi.setSubmenu(), opts);
      } else {
        mi.onClick(() => {
          const sub = new Menu();
          resolveKernelContext(plugin).delegation.populateRecordExportMenu(sub, opts);
          if (event) sub.showAtMouseEvent(event);
        });
      }
    });
  }
  if (event) menu.showAtMouseEvent(event);
  return menu;
}

export function openRecordLink(plugin, href, sourcePath = "") {
  if (!href) return;
  if (href.startsWith("/") || /^[a-z]:[\\/]/i.test(href)) {
    openLocalPath(href, { app: resolveKernelContext(plugin).host.app });
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    openExternal(href, { app: resolveKernelContext(plugin).host.app });
    return;
  }
  let target = href;
  try { target = decodeURI(href); } catch { /* keep raw href */ }
  resolveKernelContext(plugin).host.app.workspace.openLinkText(target, sourcePath || "", false);
}

// 把手双击：在把手旁边列出开着的 Agent，选哪个就发给哪个，和拖到那张卡片上一样；同时提供「合并到已有条目」
export async function gripPick(plugin, item, e) {
  if (item?.path) {
    const lines = (await resolveKernelContext(plugin).host.readNote(item.path).catch(() => "")).split(/\r?\n/);
    const line = lines[item.line] === item.lineText ? item.line : (item.lineText ? lines.indexOf(item.lineText) : item.line);
    if (line >= 0 && resolveKernelContext(plugin).delegation.sessionsAtTask(item.path, line, lines).length) return resolveKernelContext(plugin).delegation.taskActions(item.path, line, e);
  }
  const main = resolveKernelContext(plugin).tracking.defaultTarget();
  const menu = new Menu();
  for (const id of AGENT_ORDER.filter((x) => resolveKernelContext(plugin).tracking.agentEnabled(x) && canDelegateDrop(x))) {
    menu.addItem((mi) => {
      mi.setTitle(AGENTS[id].name + (id === main ? " · " + t("主力") : ""));
      mi.setIcon("bot");
      if (mi.iconEl) agentIcon(mi.iconEl, id);
      mi.onClick(() => resolveKernelContext(plugin).delegation.delegateDrop(id, item, null, { explicitAgent: true }));
    });
  }
  const view = item && item.path ? resolveKernelContext(plugin).host.sourceViewForPath(item.path) : null;
  if (view) {
    const candidates = J.taskItems(view.editor.getValue()).filter((c) => c.line !== item.line);
    if (candidates.length) {
      menu.addSeparator();
      for (const c of candidates.slice(0, 10)) {
        menu.addItem((mi) => {
          const tag = c.auto ? "🤖 " : "";
          mi.setTitle(t("合并到：{title}", { title: `${tag}${truncate(c.body.replace(/^🤖\s*/, ""), 32)}` }));
          mi.setIcon("git-merge");
          mi.onClick(() => resolveKernelContext(plugin).delegation.mergeTaskLines(view, item.line, c.line, item.lineText));
        });
      }
    }
  }
  menu.showAtMouseEvent(e);
}

// 笔记里的一项拖到面板的会话卡片上：把这个会话绑给它（和卡片拖到条目上一样，不委派）
export async function bindItemToSession(plugin, item, data, opts = {}) {
  resolveKernelContext(plugin).ui._dragItem = null;
  if (!item || !item.path || !data || !data.sid) return;
  const view = resolveKernelContext(plugin).host.sourceViewForPath(item.path);
  if (view) {
    const lines = view.editor.getValue().split("\n");
    const line = lines[item.line] === item.lineText ? item.line : lines.indexOf(item.lineText);
    if (line < 0) return resolveKernelContext(plugin).host.notice(t("这一行刚改过，重新拖一次"));
    return resolveKernelContext(plugin).delegation.bindSessionAt(view.editor.cm, line, data, opts);
  }
  resolveKernelContext(plugin).host.notice(t("先把这篇笔记打开再拖"));
}

// 委派出去的会话有了会话号（客户端里能打开了）：下一次画面板时，卡片从 Agents 飞进「现在」
export function flyFromAgent(plugin, job) {
  if (!job || !job.sessionId) return;
  resolveKernelContext(plugin).ui._fly = { agent: job.agent, sid: job.sessionId, at: Date.now() };
  resolveKernelContext(plugin).ui.refreshUI();
}

export function openAgentApp(plugin, agent) {
  return openAgentAppRaw(agent).then((ok) => {
    if (!ok) resolveKernelContext(plugin).host.notice(t("没打开 {agent}：本机好像没装", { agent: AGENTS[agent]?.name || agent }));
  });
}

// ---------- editor actions ----------
export async function delegateAtLine(plugin, path, line, extraOpts = {}) {
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(path);
  if (!file) return resolveKernelContext(plugin).host.notice(t("找不到这篇笔记"));
  const lines = (await resolveKernelContext(plugin).host.readNote(path)).split(/\r?\n/);
  const agent = extraOpts.agent || resolveKernelContext(plugin).tracking.defaultTarget();
  return resolveKernelContext(plugin).delegation.delegateDrop(agent, { path, line, lineText: lines[line] }, null, extraOpts);
}

export function openDelegateModal(plugin, path, line) {
  new DelegateOptionsModal(resolveKernelContext(plugin).host.app, plugin, path, line).open();
}

// 四视图（表格 / 卡片 / 时间线）和阅读视图的行右键菜单：Pin 与委派都收在这里。
export async function recordRowMenu(plugin, event, { path, line } = {}) {
  if (!path || !Number.isInteger(line) || line < 0) return null;
  let text;
  try { text = await resolveKernelContext(plugin).host.readNote(path); } catch { return null; }
  const lines = text.split("\n");
  const raw = lines[line];
  if (raw === undefined) return null;
  const menu = new Menu();
  if (J.CONTEXT_RECORD_RE.test(raw)) {
    const pinned = J.hasPinMarker(raw);
    menu.addItem((item) => item
      .setTitle(pinned ? t("取消 Pin（恢复常规折叠）") : t("Pin 为关键记录（折叠不隐藏 · Dreaming 优先）"))
      .onClick(() => resolveKernelContext(plugin).delegation.toggleRecordPin(path, line)));
    menu.addSeparator();
  }
  resolveKernelContext(plugin).delegation.addDelegateMenuItems(menu, path, line, null, { lines });
  menu.showAtMouseEvent(event);
  return menu;
}

// 右键菜单里的委派两项：直接走默认 Agent + 默认模型，或展开二级菜单按 Agent 选模型。
// 四视图 / 阅读视图的行和编辑器源码行共用这一份，标题里写清楚会用谁。
// 菜单里用的模型名：`*-default` 这类「不传模型参数」的占位符收成短写法，
// 免得标题变成「委派（DSH · 不指定（使用 DSH 当前默认模型））」这种括号套括号。
export function delegateModelLabel(plugin, id = "") {
  const model = resolveKernelContext(plugin).tracking.modelById(id);
  if (!model) return id || t("客户端模型");
  return model.value === "" ? t("CLI 默认") : model.name;
}

export function addDelegateMenuItems(plugin, menu, path, line, addItem = null, opts = {}) {
  const ctx = resolveKernelContext(plugin);
  const add = addItem || ((build) => menu.addItem(build));
  if (Array.isArray(opts?.lines)) {
    const owned = owningSessionTask(plugin, path, opts.lines, line, { includeRecords: true });
    if (owned) {
      const sourceView = opts.editor ? { editor: opts.editor } : ctx.host.sourceViewForPath(path);
      populateTaskSessionItems(plugin, add, {
        path,
        lines: opts.lines,
        block: owned.block,
        sessions: owned.sessions,
        sourceView,
        skipViewSids: opts.skipViewSids || null,
        compactRedelegate: true,
        menu,
        questionLine: line,
      });
      return;
    }
  }
  const primary = ctx.tracking.defaultTarget();
  const modelName = resolveKernelContext(plugin).delegation.delegateModelLabel(resolveKernelContext(plugin).tracking.defaultModel(primary));
  add((item) => item
    .setTitle(t("委派（{agent} · {model}）", { agent: AGENTS[primary]?.short || primary, model: modelName }))
    .setIcon("send")
    .onClick(() => resolveKernelContext(plugin).delegation.delegateViewRow(path, line)));
  const choices = resolveKernelContext(plugin).delegation.recordMenuModels();
  add((item) => {
    item.setTitle(t("委派并选择模型")).setIcon("bot");
    const sub = typeof item.setSubmenu === "function" ? item.setSubmenu() : null;
    if (!sub || !choices.length) {
      item.onClick(() => resolveKernelContext(plugin).delegation.delegateViewRow(path, line));
      return;
    }
    for (const { agent, model } of choices) {
      sub.addItem((entry) => entry
        .setTitle(`${AGENTS[agent]?.short || agent} · ${resolveKernelContext(plugin).delegation.delegateModelLabel(model.id)}`)
        .onClick(() => resolveKernelContext(plugin).delegation.delegateViewRow(path, line, agent, model.id)));
    }
  });
}

// 二级菜单里列哪些模型：只看已启用、能委派的 Agent 的启用模型。
export function recordMenuModels(plugin) {
  const out = [];
  for (const agent of AGENT_ORDER) {
    if (!resolveKernelContext(plugin).tracking.agentEnabled(agent) || !canDelegateDrop(agent)) continue;
    for (const model of resolveKernelContext(plugin).tracking.modelsFor(agent)) if (resolveKernelContext(plugin).tracking.modelEnabled(model.id)) out.push({ agent, model });
  }
  return out;
}

export function delegateViewRow(plugin, path, line, agent = "", model = "") {
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(path);
  if (!file) return resolveKernelContext(plugin).host.notice(t("找不到这篇笔记"));
  return resolveKernelContext(plugin).host.readNote(path).then((text) => {
    const lines = text.split(/\r?\n/);
    if (!(line >= 0 && line < lines.length)) return undefined;
    return resolveKernelContext(plugin).delegation.delegateDrop(agent || resolveKernelContext(plugin).tracking.defaultTarget(), { path, line, lineText: lines[line] }, null, { model });
  });
}

function childIndentForBlock(lines, block) {
  const baseLead = /^(\s*)/.exec(lines[block.start] || "")?.[1] || "";
  for (let i = block.start + 1; i <= block.end; i++) {
    if (!String(lines[i] || "").trim()) continue;
    const m = /^(\s*)/.exec(lines[i]);
    if (m && m[1].length > baseLead.length) return m[1];
  }
  return baseLead.includes("\t") ? `${baseLead}\t` : `${baseLead}  `;
}

function resolveTargetTaskBlock(lines, line) {
  let targetLine = Number(line);
  if (targetLine >= 0 && targetLine < lines.length && !J.kwLine(lines[targetLine])?.kw) {
    const owner = J.taskLineAt(lines, targetLine);
    if (owner >= 0) targetLine = owner;
  }
  return blockAt(lines, targetLine) || paragraphBlock(lines, targetLine);
}

function latestConclusionForBlock(lines, block, sessions = []) {
  for (let i = sessions.length - 1; i >= 0; i--) {
    const s = sessions[i];
    const cand = s?.rounds?.at(-1)?.said || s?.result || s?.lastText || "";
    const cleaned = stripInternalIdentifiers(String(cand || "")).replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, 160);
  }
  for (let i = block.end; i > block.start; i--) {
    const rawLine = lines[i] || "";
    let body = "";
    const rm = /^\s*[-*+]\s+(?:💬\s+)?(?:第\d+轮|Round\s+\d+)[：:]\s*(.+)$/i.exec(rawLine);
    if (rm) {
      if (/^累计总结[：:]/.test(rm[1])) continue;
      body = rm[1];
    } else if (J.RESULT_RE.test(rawLine)) {
      body = rawLine.replace(/^\s*[-*+]\s+💬\s*/, "");
    }
    if (!body) continue;
    if (/^\s*📄\s*\[\[Agent Deck\/Answers\/[^\]]+\]\]/.test(body.trim())) continue;
    const cleaned = stripInternalIdentifiers(body).replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, 160);
  }
  return "";
}

function resolveHandoffCwd(plugin, notePath, lines, block, sessions = [], parsedHandoff = null) {
  const host = resolveKernelContext(plugin).host;
  let cwd = parsedHandoff?.cwd && folderExists(parsedHandoff.cwd) ? parsedHandoff.cwd : "";
  if (!cwd) {
    for (let i = sessions.length - 1; i >= 0; i--) {
      if (sessions[i]?.cwd && folderExists(sessions[i].cwd)) {
        cwd = sessions[i].cwd;
        break;
      }
    }
  }
  if (!cwd) {
    cwd = resolveTaskProjectState(plugin, notePath, lines, block).cwd || "";
  }
  if (!cwd || (host.vaultPath && sameFolder(cwd, host.vaultPath))) return "";
  return cwd;
}

export async function insertTaskHandoffTemplate(plugin, notePath, line, { editor = null } = {}) {
  const host = resolveKernelContext(plugin).host;
  if (!notePath) return false;
  const raw = editor?.getValue ? editor.getValue() : await host.readNote(notePath);
  const lines = normalizeEol(raw).split("\n");
  const block = resolveTargetTaskBlock(lines, line);
  if (!block) {
    host.notice(t("光标要放在一个任务列表项里"));
    return false;
  }
  const existingIdx = lines.slice(block.start, block.end + 1).findIndex((l) => isHandoffHeaderLine(l));
  if (existingIdx >= 0 || parseTaskHandoff(block.text).hasHandoff) {
    if (existingIdx >= 0 && editor?.setCursor) {
      editor.setCursor({ line: block.start + existingIdx, ch: 0 });
    }
    host.notice(t("这一块下面已有交接记录"));
    return false;
  }
  const sessions = resolveKernelContext(plugin).delegation.sessionsAtTask?.(notePath, block.start, lines) || [];
  const cwd = resolveHandoffCwd(plugin, notePath, lines, block, sessions);
  const gitState = cwd ? inspectGitWorktree(cwd, { maxFiles: 12 }) : null;
  const version = formatGitVersionTag(gitState);
  const deliverables = extractDirtyDeliverables(gitState, { maxItems: 10 });
  const latestDone = latestConclusionForBlock(lines, block, sessions);
  const indent = childIndentForBlock(lines, block);
  const templateLines = renderHandoffTemplate({
    indent,
    cwd,
    version,
    deliverables,
    done: latestDone ? [latestDone] : [],
    agent: sessions.at(-1)?.agent || "",
  }).split("\n");
  await updateNote(plugin, notePath, (text) => {
    const eol = detectEol(text);
    const curLines = normalizeEol(text).split("\n");
    const curBlock = blockAt(curLines, block.start) || paragraphBlock(curLines, block.start);
    if (!curBlock) return text;
    if (parseTaskHandoff(curBlock.text).hasHandoff) return text;
    let insertAt = curBlock.end + 1;
    while (insertAt > curBlock.start + 1 && !String(curLines[insertAt - 1] || "").trim()) insertAt--;
    curLines.splice(insertAt, 0, ...templateLines);
    return curLines.join(eol);
  });
  host.notice(
    version || deliverables.length || latestDone
      ? t("已插入交接记录（已自动预填上下文，请核对并补充待办）")
      : t("已插入任务交接模板（可填写产物、验证与待办）"),
  );
  return true;
}

export async function copyTaskHandoffPack(plugin, notePath, line, { editor = null } = {}) {
  const host = resolveKernelContext(plugin).host;
  if (!notePath) return "";
  const raw = editor?.getValue ? editor.getValue() : await host.readNote(notePath);
  const lines = normalizeEol(raw).split("\n");
  const block = resolveTargetTaskBlock(lines, line);
  if (!block) {
    host.notice(t("光标要放在一个任务列表项里"));
    return "";
  }
  const sessions = resolveKernelContext(plugin).delegation.sessionsAtTask?.(notePath, block.start, lines) || [];
  const parsed = parseTaskHandoff(block.text);
  const cwd = resolveHandoffCwd(plugin, notePath, lines, block, sessions, parsed);
  const gitState = cwd ? inspectGitWorktree(cwd) : null;
  const verified = verifyDeliverables(parsed.deliverables, { cwd, vaultPath: host.vaultPath || "" });
  const latestConclusion = latestConclusionForBlock(lines, block, sessions);
  const answerRefs = (parsed.answers || []).map((rel) => {
    const clean = rel.toLowerCase().endsWith(".md") ? rel : `${rel}.md`;
    const abs = host.vaultPath ? path.join(host.vaultPath, ...clean.split("/")) : clean;
    return fs.existsSync(abs) ? abs : clean;
  });
  const lastSession = sessions.at(-1);
  const prevAgent = lastSession?.agent ? (AGENTS[lastSession.agent]?.name || lastSession.agent) : "";
  const prevState = J.kwLine(lines[block.start])?.kw || lastSession?.state || "";
  const handoffSection = formatHandoffSection(parsed, {
    verified,
    prevAgent,
    prevCwd: cwd,
    prevState,
    latestConclusion,
    answerRefs,
    gitState,
  });
  const ancestors = ancestorLines(lines, block.start)
    .map((l) => stripInternalIdentifiers(l).trim())
    .filter(Boolean);
  const taskBody = stripInternalIdentifiers(freshTaskText(block.text)).trim();
  const title = J.kwLine(lines[block.start])?.body?.replace(/^🤖\s*/, "").trim()
    || stripInternalIdentifiers(lines[block.start]).replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
  const pack = stripInternalIdentifiers(formatPortableHandoffPack({
    title,
    notePath,
    ancestors,
    taskBody,
    handoffSection,
  }));
  writeClipboard(pack, { app: host.app });
  host.notice(t("已复制任务交接包（可直接粘贴到 Orca / 网页端等任意客户端）"));
  return pack;
}

export async function applyTaskHandoffProposals(plugin, notePath, line) {
  const host = resolveKernelContext(plugin).host;
  if (!host.vaultPath || !notePath) return 0;
  const raw = await host.readNote(notePath);
  const lines = normalizeEol(raw).split("\n");
  const block = blockAt(lines, line) || paragraphBlock(lines, line);
  if (!block) {
    host.notice(t("光标要放在一个任务列表项里"));
    return 0;
  }
  const blockId = J.blockIdOf(lines[block.start]);
  const noteStem = notePath.replace(/\.md$/i, "");
  const allProposals = listHandoffProposals(host.vaultPath);
  const matching = allProposals.filter((p) => {
    const ref = p.taskRef;
    if (!ref) return false;
    if (blockId && ref.includes(`#^${blockId}`)) return true;
    return ref === notePath || ref === noteStem || ref === `[[${noteStem}]]`;
  });
  if (!matching.length) {
    host.notice(t("没有找到关联当前任务的待审交接提案"));
    return 0;
  }
  const indent = childIndentForBlock(lines, block);
  const importedBlocks = [];
  for (const p of matching) {
    const bodyLines = String(p.body || "").split(/\r?\n/).filter((l) => l.trim());
    for (const bl of bodyLines) importedBlocks.push(`${indent}${bl}`);
  }
  if (!importedBlocks.length) return 0;
  await updateNote(plugin, notePath, (text) => {
    const eol = detectEol(text);
    const curLines = normalizeEol(text).split("\n");
    const curBlock = blockAt(curLines, block.start) || paragraphBlock(curLines, block.start);
    if (!curBlock) return text;
    let insertAt = curBlock.end + 1;
    while (insertAt > curBlock.start + 1 && !String(curLines[insertAt - 1] || "").trim()) insertAt--;
    curLines.splice(insertAt, 0, ...importedBlocks);
    return curLines.join(eol);
  });
  for (const p of matching) {
    const nextRaw = p.raw.replace(/^status:\s*proposed\s*$/m, "status: applied");
    if (nextRaw !== p.raw) writeAtomicSync(p.absPath, nextRaw);
  }
  host.notice(t("已导入 {n} 条交接提案到当前任务块", { n: matching.length }));
  return matching.length;
}
