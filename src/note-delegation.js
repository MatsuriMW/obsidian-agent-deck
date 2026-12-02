import { Menu } from "obsidian";
import { semanticTaskId } from "./task-id.js";
import { defaultDestination, activeJob, canOpenClient } from "./workflow.js";
import { AGENTS, AGENT_ORDER, dayKeyToday, journalPath, truncate, resolveRecordRules } from "./constants.js";
import { openExternal, openLocalPath, writeClipboard, isMarkdownView } from "./host-bridge.js";
import { blockAt, paragraphBlock, freshTaskText, stripInternalIdentifiers, ancestorLines, delegationText, findDraftLink, findLink, openAgentApp as openAgentAppRaw } from "./delegation.js";
import { folderExists, resolveProjectForTask, sameFolder } from "./project-folders.js";
import { DelegateOptionsModal, ConfirmSendModal, defaultWorkMode, projectNameForSelection, resolveTaskProjectState } from "./dialog.js";
import { agentIcon, setLucide } from "./icons.js";
import { ITEM_MIME } from "./editor.js";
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
import { pendingQuestion, latestWrittenAnswer } from "./thread-replies.js";
import { setTaskLineStatus } from "./task-status.js";
import { isActiveNowSession } from "./project-workbench.js";
import {
  appendCaptureToJournal, countFocusActive, extractStagedTasks, resolveWipLimit,
  setAmbientSession, stagedQueueSignature,
} from "./staged-queue.js";
import { BatchStagedModal, QuickCaptureModal } from "./staged-queue-ui.js";

// ---------- drag and drop ----------
// 一个会话绑到了日记里（拖拽、委派、归档收尾）：告诉自动记日记别再替它新写一行
export function markBound(plugin, sid, blockId = "", key = "", extra = null) {
  if (!sid) return;
  const day = dayKeyToday(plugin.settings);
  const st = ((plugin.settings.autoLogState ||= {})[day] ||= {});
  const prev = st[sid] || {};
  st[sid] = {
    ...prev,
    skip: true,
    bound: true,
    ...(blockId ? { blockId } : {}),
    ...(key ? { key } : {}),
    ...(extra && typeof extra === "object" ? extra : {}),
  };
  plugin.saveSettings().catch(() => {});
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
    plugin.notice(nowPinned ? t("已 Pin 关键记录") : t("已取消 Pin"), 3000);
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
  plugin.notice(nowPinned ? t("已 Pin 关键记录") : t("已取消 Pin"), 3000);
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
    .map((sid) => plugin.usage.meta.get(sid))
    .filter(Boolean)
    .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))[0] || null;
}

export async function copyRecordLine(plugin, line, mode = "all") {
  const out = recordCopyText(line, mode);
  const copied = writeClipboard(out, { app: plugin.app });
  plugin.notice(copied ? t("已复制这一轮记录") : t("复制失败，请手动选择文本"), 3000);
}

export function deleteRecordBlock(plugin, editor, line) {
  const lines = editor.getValue().split("\n");
  const range = recordDeleteRange(lines, line);
  if (!range) return false;
  editor.replaceRange("", range.from, range.to);
  plugin.notice(t("已删除这一轮记录"), 3000);
  return true;
}

export function taskBlockId(plugin, seed, agent, title) {
  return semanticTaskId(plugin, seed, agent, title);
}

// 面板里的会话卡片拖到了笔记第 line 行上（默认挂为子块；按住 ⌥ 直接绑定这一项）
export async function bindSessionAt(plugin, cm, line, data, { below = false, direct = false } = {}) {
  let view = null;
  plugin.app.workspace.iterateAllLeaves((leaf) => { const v = leaf.view; if (!view && isMarkdownView(v) && v.editor && v.editor.cm === cm) view = v; });
  if (!view || !data || !data.sid) return;
  const sid = data.sid;
  const meta = plugin.usage.meta.get(sid) || {};
  const live = plugin.liveSessions({ hours: 24 }).find((x) => x.sid === sid);
  const day = dayKeyToday(plugin.settings);
  const rec = ((plugin.settings.autoLogState || {})[day] || {})[sid];
  const daySess = ((plugin.usage.summary(day) || {}).list || []).find((x) => x.sid === sid);
  const { start: since, end: until } = J.sessionRecordSpan({
    segs: daySess?.segs, meta: live || meta, kw: J.kwForState(live?.state || meta.state),
    idleMinutes: Math.max(5, plugin.settings.autoLogIdle || 10),
  });
  const before = cm.state.doc.toString(), anchor = before.split("\n")[line], notePath = view.file.path;
  const agent = data.agent || meta.agent || "claude";
  const title = data.title || meta.title || (meta.text || "").split(" / ")[0] || sid.slice(0, 8);
  let blockId = (rec && rec.blockId) || (direct && !below && J.blockIdOf(anchor));
  if (!blockId && plugin.taskBlockId) {
    blockId = await plugin.taskBlockId(sid, agent, title);
    if (plugin._unloaded || view.file?.path !== notePath || view.editor.cm !== cm) return;
    const current = cm.state.doc.toString();
    if (current !== before) {
      const matches = current.split("\n").flatMap((raw, n) => raw === anchor ? [n] : []);
      if (matches.length !== 1) return plugin.notice(t("笔记在拖的时候变了，再拖一次"));
      line = matches[0];
    }
  }
  const text = cm.state.doc.toString();
  const res = J.bindInto(text, line, {
    sid, agent, title,
    state: (live && live.state) || meta.state || "idle", since, until,
    segs: daySess?.segs, tok: (daySess?.out || 0) + (daySess?.fresh || 0),
    dropKey: rec && rec.created && rec.key ? rec.key : null,
    blockId: blockId || "",
  }, { below, direct, ensureBlockId: true, rules: plugin.settings.recordRules });
  if (res.error) return plugin.notice(res.error, 6000);
  const change = J.diffLines(text, res.text);
  if (change) view.editor.transaction({ changes: [change] });
  const boundRaw = res.line != null ? (res.text.split("\n")[res.line] || "") : "";
  const key = boundRaw ? J.workKey(J.kwLine(boundRaw)?.body || boundRaw) : "";
  (plugin.settings.taskBindings ||= {})[sid] = { sid, agent: data.agent || meta.agent || "claude", path: view.file.path, blockId: res.blockId || "", key };
  plugin.markBound(sid, res.blockId || "", key);
  const a = AGENTS[data.agent] || AGENTS.claude;
  const msg = res.kind === "child"
    ? t("🔗 已挂为子块：{agent} 会话会作为这条日注的子项持续更新，不改动原文", { agent: a.short })
    : res.kind === "bind"
    ? t("🔗 已绑定：{agent} 会话的每轮 💬、❓、⏱ 和状态都会跟着这一项走", { agent: a.short })
    : t("🔗 新建了一项并绑上 {agent} 会话", { agent: a.short });
  plugin.notice(msg, 5000);
  setTimeout(() => plugin.journalSync.run({ force: true }).catch(() => {}), 300);
  plugin.refreshUI();
}

// 把笔记里的第 srcLine 条任务合并/绑定到第 dstLine 条任务上（不管是 🤖 自动记的还是人写的）
export function mergeTaskLines(plugin, cmOrView, srcLine, dstLine, srcLineText = "") {
  let view = isMarkdownView(cmOrView) ? cmOrView : null;
  if (!view) {
    plugin.app.workspace.iterateAllLeaves((leaf) => { const v = leaf.view; if (!view && isMarkdownView(v) && v.editor && v.editor.cm === cmOrView) view = v; });
  }
  if (!view || !view.editor) return;
  const text = view.editor.getValue();
  const lines = text.split("\n");
  let sLine = srcLine;
  if (srcLineText && lines[sLine] !== srcLineText) {
    const idx = lines.indexOf(srcLineText);
    if (idx >= 0) sLine = idx;
  }
  const res = J.mergeTasks(text, sLine, dstLine, { showTimeRange: resolveRecordRules(plugin.settings).showTimeRange });
  if (res.error) return plugin.notice(res.error, 6000);
  const change = J.diffLines(text, res.text);
  if (change) view.editor.transaction({ changes: [change] });
  for (const daySt of Object.values(plugin.settings.autoLogState || {})) {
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
  const afterLines = res.text.split("\n");
  for (const job of Object.values(plugin.jobs)) {
    if (view.file && job.path === view.file.path && (job.line === sLine || job.line === dstLine || (res.srcBlockId && job.blockId === res.srcBlockId))) {
      job.line = res.line;
      job.blockId = res.blockId;
      job.lineText = afterLines[res.line] || job.lineText;
    }
  }
  plugin.saveSettings().catch(() => {});
  plugin.notice(t("🔗 已合并条目：会话记录与结论已归入「{title}」", { title: truncate(res.body, 28) }), 5000);
  setTimeout(() => plugin.journalSync.run({ force: true }).catch(() => {}), 300);
  plugin.refreshUI();
}

// 把笔记里的第 srcLine 条任务整块挂为第 dstLine 条任务的子块（不动母块原文）
export function nestTaskLines(plugin, cmOrView, srcLine, dstLine, srcLineText = "") {
  let view = isMarkdownView(cmOrView) ? cmOrView : null;
  if (!view) {
    plugin.app.workspace.iterateAllLeaves((leaf) => { const v = leaf.view; if (!view && isMarkdownView(v) && v.editor && v.editor.cm === cmOrView) view = v; });
  }
  if (!view || !view.editor) return;
  const text = view.editor.getValue();
  const lines = text.split("\n");
  let sLine = srcLine;
  if (srcLineText && lines[sLine] !== srcLineText) {
    const idx = lines.indexOf(srcLineText);
    if (idx >= 0) sLine = idx;
  }
  const res = J.nestTask(text, sLine, dstLine);
  if (res.error) return plugin.notice(res.error, 6000);
  const change = J.diffLines(text, res.text);
  if (change) view.editor.transaction({ changes: [change] });
  const afterLines = res.text.split("\n");
  for (const job of Object.values(plugin.jobs)) {
    if (view.file && job.path === view.file.path && (job.line === sLine || (res.blockId && job.blockId === res.blockId))) {
      job.line = res.line;
      job.lineText = afterLines[res.line] || job.lineText;
    }
  }
  plugin.saveSettings().catch(() => {});
  plugin.notice(t("🔗 已挂为「{title}」的子块", { title: truncate(res.dstBody || "", 28) }), 5000);
  setTimeout(() => plugin.journalSync.run({ force: true }).catch(() => {}), 300);
  plugin.refreshUI();
}

export function openMergeTaskForEditor(plugin, editor, view, event = null) {
  if (!view || !view.file) return;
  const line = editor.getCursor().line;
  const lines = editor.getValue().split("\n");
  let taskLine = line;
  if (!J.kwLine(lines[taskLine])) {
    const owner = J.markOwner(lines, taskLine);
    if (owner >= 0 && J.kwLine(lines[owner])) taskLine = owner;
    else return plugin.notice(t("先把光标放在一条任务行上"));
  }
  const candidates = J.taskItems(lines.join("\n")).filter((item) => item.line !== taskLine);
  if (!candidates.length) return plugin.notice(t("当前笔记里没有别的任务条目可合并"));
  const menu = new Menu();
  for (const c of candidates.slice(0, 20)) {
    menu.addItem((mi) => {
      const tag = c.auto ? "🤖 " : "";
      mi.setTitle(t("合并到：{title}", { title: `${tag}${truncate(c.body.replace(/^🤖\s*/, ""), 36)}` }));
      mi.setIcon("git-merge");
      mi.onClick(() => plugin.mergeTaskLines(view, taskLine, c.line, lines[taskLine]));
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
  plugin._dragCleanup?.();
  const item = plugin._dragItem = { ...src, at: Date.now() };
  if (!doc) return;
  doc.body.classList.add("ad-dragging-item");
  const off = (e) => {
    plugin._dragCleanup = null;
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
        if (plugin._dragItem && plugin._dragItem.at === item.at) plugin._dragItem = null;
        if (!doc.body.classList.contains("ad-dragging-item")) {
          for (const v of plugin.views || []) if (v._pendingRender) v.render();
        }
      }, 0);
    }
  };
  plugin._dragCleanup = off;
  doc.addEventListener("dragend", off, true);
  doc.addEventListener("drop", off, true);
}

export function acceptsItemDrag(plugin, e) {
  const types = e.dataTransfer ? [...e.dataTransfer.types] : [];
  if (types.includes(ITEM_MIME)) return true;
  return types.includes("text/plain") && plugin._dragItem && Date.now() - plugin._dragItem.at < 120000;
}

export function readItemDrag(plugin, e) {
  try { const raw = e.dataTransfer.getData(ITEM_MIME); if (raw) return JSON.parse(raw); } catch { /* fall back */ }
  return plugin._dragItem && Date.now() - plugin._dragItem.at < 120000 ? plugin._dragItem : null;
}

// 笔记里的一项拖到了某个 Agent 卡片上：Claude / DSH 后台直接跑，Codex / WorkBuddy 打开客户端交接
// 这一项能不能委派：能就给出笔记、行和整块，不能就给出原因
export async function delegateTarget(plugin, item, { newSession = false } = {}) {
  if (!item || !item.path) return { error: t("没认出拖的是哪一项") };
  const file = plugin.app.vault.getAbstractFileByPath(item.path);
  if (!file) return { error: t("找不到这篇笔记") };
  const view = plugin.viewForPath(item.path);
  const lines = (view && (!view.getMode || view.getMode() === "source") ? view.editor.getValue() : await plugin.app.vault.read(file)).split("\n");
  const line = lines[item.line] === item.lineText ? item.line : lines.indexOf(item.lineText);
  if (line < 0) return { error: t("这一行刚改过，重新来一次") };
  // 自动记录也可以作为任务；只有这一块自己的绑定才阻止重复发送。
  // 不带列表标记的普通段落没有子块，就把这一行当成一项。
  const block = blockAt(lines, line) || paragraphBlock(lines, line);
  if (!newSession && block && findLink(lines, block)) return { error: t("已经绑着会话，不委派") };
  return { file, lines, line, block };
}

export async function delegateDrop(plugin, agent, item, fromEl, { cli = false, destination, permission, cwd = "", explicitVault = false, preferredCwd = "", projectName = "", fromDialog = false, newSession = false, confirmed = false, expectedText, boardContext = "", model = "", explicitAgent = false, excludeMemoryIds = null, ambient = false } = {}) {
  plugin._dragItem = null;
  if (!canDelegateDrop(agent)) return;
  const target = await plugin.delegateTarget(item, { newSession });
  if (target.error) return plugin.notice(target.error);
  if (confirmed && expectedText !== undefined && delegationText(target.lines, target.block, { newSession }) !== expectedText) return plugin.notice(t("任务内容已变化，请重新预览后发送"));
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
      const mode = permission || defaultWorkMode(agent, plugin.settings);
      const draftLink = findDraftLink(target.lines, target.block);
      const draft = draftLink && plugin.delegator?.readDraft ? await plugin.delegator.readDraft(draftLink, null, { consume: false }) : null;
      const initCwd = preferredCwd || (draft?.cwd && folderExists(draft.cwd) ? draft.cwd : "");
      const projectState = resolveTaskProjectState(plugin, item.path, target.lines, target.block, { preferredCwd: initCwd });
      const previewModel = opts.model !== undefined && opts.model !== "" ? opts.model : plugin.defaultModel(agent);
      const ctxLines = ancestorLines(target.lines, target.block.start);
      const combinedPreviewText = [target.block.text, ...ctxLines].join("\n");
      const previewRefs = [...combinedPreviewText.matchAll(/\[\[([^\]]+)\]\]/g)]
        .map((m) => String(m[1] || "").split("|")[0].split("#")[0].trim())
        .filter(Boolean);
      const loadPreviewMemories = async (selState) => {
        if (draft || plugin.settings.dream?.inject === false || typeof plugin.dreaming?.previewContext !== "function") return [];
        const selProj = projectNameForSelection(plugin, selState, selState.cwd);
        const selIsCode = Boolean(selProj || (selState.cwd && plugin.vaultPath && !sameFolder(selState.cwd, plugin.vaultPath)));
        return plugin.dreaming.previewContext(combinedPreviewText, {
          projectName: selProj,
          isCodeProject: selIsCode,
          refs: previewRefs,
        });
      };
      const previewMemories = await loadPreviewMemories(projectState);
      const wipLimit = resolveWipLimit(plugin.settings);
      const liveNow = (plugin.liveSessions?.({ hours: 6 }) || []).filter((x) => isActiveNowSession(x));
      const focusActive = countFocusActive(liveNow, plugin.settings, { jobs: plugin.jobs });
      const alreadyStaged = J.kwLine(target.lines[target.block.start])?.kw === "TODO4AI";
      const wipInfo = !newSession && !alreadyStaged && wipLimit > 0 ? { active: focusActive, limit: wipLimit } : null;
      new ConfirmSendModal(plugin.app, {
        agent, text: stripInternalIdentifiers(newSession ? freshTaskText(target.block.text) : target.block.text), path: item.path,
        context: ctxLines.map((l) => stripInternalIdentifiers(l)),
        where: `${plugin.modelLabel(previewModel) || t("客户端模型")} · ${opts.effort || plugin.settings.delegate[agent]?.effort || t("客户端强度")}`,
        destination, permission: mode, newSession, draft, plugin, projectState, memories: previewMemories,
        previewMemoryLoader: loadPreviewMemories,
        skillPreviewLoader: (dest) => plugin.delegator.skillCardPreview?.({
          file: { path: item.path }, block: target.block, contextLines: ctxLines, opts: { agent, destination: dest },
        }, draft?.raw || ""),
        wipInfo,
        onStage: () => markTaskAsTodo4Ai(plugin, item.path, target.block.start),
      }, (chosen, chosenMode, chosenProject, extra) => plugin.delegateDrop(agent, item, null, {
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
      })).open();
      return;
    }
    await plugin.delegator.delegate({
      ...opts,
      destination,
      permission: permission || opts.permission || "",
      ...(cwd ? { cwd } : {}),
      ...(explicitVault ? { explicitVault: true } : {}),
      ...(projectName ? { projectName } : {}),
      ...(fromDialog ? { fromDialog: true } : {}),
      ...(excludeMemoryIds?.length ? { excludeMemoryIds } : {}),
      newSession,
      ...(boardContext ? { boardContext } : {}),
      ...(ambient ? { ambient: true } : {}),
    });
    if (item?.path) scheduleStagedQueueRefresh(plugin, { path: item.path });
  } catch (e) { plugin.notice(String(e.message || e), 8000); }
  plugin.refreshUI();
}

export async function gripSend(plugin, item) {
  const file = item?.path ? plugin.app.vault.getAbstractFileByPath(item.path) : null;
  if (file) {
    const lines = (await plugin.readNote(item.path)).split("\n");
    const line = lines[item.line] === item.lineText ? item.line : (item.lineText ? lines.indexOf(item.lineText) : item.line);
    if (line >= 0 && plugin.sessionsAtTask(item.path, line, lines).length) return plugin.taskActions(item.path, line);
  }
  return plugin.delegateDrop(plugin.defaultTarget(), item);
}

export function canContinueSession(plugin, session, opts) {
  return canContinueSessionHelper(session, plugin.jobs, opts);
}

// 人在场的一键派发：把这一行任务交给 TeleAgent 的 UI Automation 通道，自动建任务、填词并点「运行」。
// 项目名从任务上下文里解析（wikilink / 标题前缀 / 笔记路径），解析不到就明确拒绝——
// 猜错项目会把任务派进别的代码库，比不派发更糟。
export async function dispatchToTeleagent(plugin, path, line, lines) {
  // 复用拖拽入口的解析：它会把笔记文件对象、整篇行数组和块结构都补齐，
  // handoff 里的 resolveBlockContext 要的就是 file/lines/block，只给 path/line 会报“没有当前笔记”。
  const target = await plugin.delegateTarget({ path, line, lineText: lines[line] }, { newSession: true });
  if (target.error) {
    plugin.notice(target.error, 6000);
    return;
  }
  const blockText = String(target.lines[target.line] || "");
  const context = target.lines.slice(Math.max(0, target.line - 4), target.line + 1);
  const resolved = resolveProjectForTask({ settings: plugin.settings, notePath: path, contextLines: context, blockText });
  const project = String(resolved?.name || "").trim();
  if (!project) {
    plugin.notice(t("这个任务没有登记过项目目录，先在设置里登记项目文件夹"), 8000);
    return;
  }
  await plugin.delegator.handoff({
    agent: "teleagent",
    file: target.file,
    lines: target.lines,
    line: target.line,
    block: target.block,
    projectName: project,
    autoSend: true,
  });
}

export async function taskActions(plugin, path, line, event) {
  let text;
  try { text = await plugin.readNote(path); } catch { return; }
  const lines = text.split("\n"), block = blockAt(lines, line);
  if (!block) return;
  const sourceView = plugin.sourceViewForPath(path);
  const view = sourceView || plugin.viewForPath(path);
  const sessions = plugin.sessionsAtTask(path, line, lines);
  const menu = new Menu();
  const thread = plugin.threadAt(lines, line);
  const blockId = J.blockIdOf(lines[block.start]);
  if (thread?.question && pendingQuestion(thread.parsed)) {
    menu.addItem(mi => mi.setTitle(t("✍️ 回复这一问…")).onClick(() => {
      if (sourceView?.editor) sourceView.editor.setCursor({ line: thread.question.line, ch: 0 });
      plugin.replyToQuestion(path, sourceView?.editor, { line: thread.question.line });
    }));
    menu.addItem(mi => mi.setTitle(t("复制这一问的块引用（[[笔记#^块号]]）")).onClick(() => plugin.copyQuestionRef(path, thread)));
    menu.addSeparator();
  } else {
    const written = latestWrittenAnswer(lines, block);
    if (written && !written.hasResultAfter && sessions.some((s) => plugin.canContinueSession(s))) {
      menu.addItem(mi => mi.setTitle(t("把已写好的 ✍️ 答 发给会话继续")).setIcon("send").onClick(() => plugin.submitWrittenReply(path, sourceView?.editor, { line: block.start })));
      menu.addSeparator();
    }
  }
  for (const [index, session] of sessions.entries()) {
    const title = `${AGENTS[session.agent]?.name || session.agent} · ${t("会话 {n}", { n: index + 1 })}`;
    if (plugin.canContinueSession(session, { requireSid: false })) {
      menu.addItem(mi => mi.setTitle(t("继续对话（追问）· {title}", { title })).setIcon("message-square-plus").setDisabled(!session.sid || activeJob(session)).onClick(() => plugin.openFollowUp(session, { path, line: block.start, blockId, title: session.title || session.name || "" })));
    }
    menu.addItem(mi => mi.setTitle(t("查看正文与保存对话 · {title}", { title })).setDisabled(!session.sid).onClick(() => plugin.openConversation(session)));
    if (canOpenClient(session)) menu.addItem(mi => mi.setTitle(t("在客户端打开 · {title}", { title })).setDisabled(!session.sid || (hasAgentCapability(session.agent, "waitDesktopUntilDone") && activeJob(session))).onClick(() => plugin.openClientSession(session)));
    if (activeJob(session) && plugin.delegator.runners.has(session.id)) menu.addItem(mi => mi.setTitle(t("停止执行 · {title}", { title })).onClick(() => plugin.cancelJob(session.id)));
    else if (session.handoff && !session.sid && activeJob(session)) menu.addItem(mi => mi.setTitle(t("取消交接 · {title}", { title })).onClick(() => plugin.cancelJob(session.id)));
    menu.addSeparator();
  }
  const prevCwd = sessions.find((s) => s?.cwd && folderExists(s.cwd))?.cwd || "";
  for (const agent of AGENT_ORDER.filter(a => plugin.agentEnabled(a) && canDelegateDrop(a))) menu.addItem(mi => mi.setTitle(t("重新委派（新会话）· {agent}", { agent: AGENTS[agent].name })).onClick(() => plugin.delegateDrop(agent, { path, line: block.start, lineText: lines[block.start] }, null, { newSession: true, ...(prevCwd ? { preferredCwd: prevCwd } : {}) })));
  if ((process.platform === "win32" || process.platform === "linux") && plugin.agentEnabled("teleagent")) {
    // Linux 后端目前只做到“填入 + 提示手动提交”，菜单文案不能承诺自动发送。
    const dispatchLabel = process.platform === "linux"
      ? t("派发到 TeleAgent（自动填写，需手动点运行）")
      : t("派发到 TeleAgent（自动填写并发送）");
    menu.addItem(mi => mi.setTitle(dispatchLabel).setIcon("send").onClick(() => plugin.dispatchToTeleagent(path, block.start, lines)));
  }
  menu.addSeparator();
  menu.addItem(mi => mi.setTitle(t("在项目工作台拆解并分配小队")).setIcon("folder-kanban").onClick(() => plugin.openProjectWorkbench({ path, line: block.start })));
  if (sourceView?.editor) {
    menu.addItem(mi => mi.setTitle(t("绑定或合并到其他任务")).onClick(() => { sourceView.editor.setCursor({ line: block.start, ch: 0 }); plugin.openMergeTaskForEditor(sourceView.editor, sourceView); }));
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
        plugin.populateRecordExportMenu(mi.setSubmenu(), opts);
      } else {
        mi.onClick(() => {
          const sub = new Menu();
          plugin.populateRecordExportMenu(sub, opts);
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
    openLocalPath(href, { app: plugin.app });
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    openExternal(href, { app: plugin.app });
    return;
  }
  let target = href;
  try { target = decodeURI(href); } catch { /* keep raw href */ }
  plugin.app.workspace.openLinkText(target, sourcePath || "", false);
}

// 把手双击：在把手旁边列出开着的 Agent，选哪个就发给哪个，和拖到那张卡片上一样；同时提供「合并到已有条目」
export async function gripPick(plugin, item, e) {
  if (item?.path) {
    const lines = (await plugin.readNote(item.path).catch(() => "")).split("\n");
    const line = lines[item.line] === item.lineText ? item.line : (item.lineText ? lines.indexOf(item.lineText) : item.line);
    if (line >= 0 && plugin.sessionsAtTask(item.path, line, lines).length) return plugin.taskActions(item.path, line, e);
  }
  const main = plugin.defaultTarget();
  const menu = new Menu();
  for (const id of AGENT_ORDER.filter((x) => plugin.agentEnabled(x) && canDelegateDrop(x))) {
    menu.addItem((mi) => {
      mi.setTitle(AGENTS[id].name + (id === main ? " · " + t("主力") : ""));
      mi.setIcon("bot");
      if (mi.iconEl) agentIcon(mi.iconEl, id);
      mi.onClick(() => plugin.delegateDrop(id, item, null, { explicitAgent: true }));
    });
  }
  const view = item && item.path ? plugin.sourceViewForPath(item.path) : null;
  if (view) {
    const candidates = J.taskItems(view.editor.getValue()).filter((c) => c.line !== item.line);
    if (candidates.length) {
      menu.addSeparator();
      for (const c of candidates.slice(0, 10)) {
        menu.addItem((mi) => {
          const tag = c.auto ? "🤖 " : "";
          mi.setTitle(t("合并到：{title}", { title: `${tag}${truncate(c.body.replace(/^🤖\s*/, ""), 32)}` }));
          mi.setIcon("git-merge");
          mi.onClick(() => plugin.mergeTaskLines(view, item.line, c.line, item.lineText));
        });
      }
    }
  }
  menu.showAtMouseEvent(e);
}

// 笔记里的一项拖到面板的会话卡片上：把这个会话绑给它（和卡片拖到条目上一样，不委派）
export async function bindItemToSession(plugin, item, data, opts = {}) {
  plugin._dragItem = null;
  if (!item || !item.path || !data || !data.sid) return;
  const view = plugin.sourceViewForPath(item.path);
  if (view) {
    const lines = view.editor.getValue().split("\n");
    const line = lines[item.line] === item.lineText ? item.line : lines.indexOf(item.lineText);
    if (line < 0) return plugin.notice(t("这一行刚改过，重新拖一次"));
    return plugin.bindSessionAt(view.editor.cm, line, data, opts);
  }
  plugin.notice(t("先把这篇笔记打开再拖"));
}

// 委派出去的会话有了会话号（客户端里能打开了）：下一次画面板时，卡片从 Agents 飞进「现在」
export function flyFromAgent(plugin, job) {
  if (!job || !job.sessionId) return;
  plugin._fly = { agent: job.agent, sid: job.sessionId, at: Date.now() };
  plugin.refreshUI();
}

export function openAgentApp(plugin, agent) {
  return openAgentAppRaw(agent).then((ok) => {
    if (!ok) plugin.notice(t("没打开 {agent}：本机好像没装", { agent: AGENTS[agent]?.name || agent }));
  });
}

// ---------- editor actions ----------
export async function delegateAtLine(plugin, path, line, extraOpts = {}) {
  const file = plugin.app.vault.getAbstractFileByPath(path);
  if (!file) return plugin.notice(t("找不到这篇笔记"));
  const lines = (await plugin.readNote(path)).split("\n");
  const agent = extraOpts.agent || plugin.defaultTarget();
  return plugin.delegateDrop(agent, { path, line, lineText: lines[line] }, null, extraOpts);
}

export function openDelegateModal(plugin, path, line) {
  new DelegateOptionsModal(plugin.app, plugin, path, line).open();
}

// 四视图（表格 / 卡片 / 时间线）和阅读视图的行右键菜单：Pin 与委派都收在这里。
export async function recordRowMenu(plugin, event, { path, line } = {}) {
  if (!path || !Number.isInteger(line) || line < 0) return null;
  let text;
  try { text = await plugin.readNote(path); } catch { return null; }
  const lines = text.split("\n");
  const raw = lines[line];
  if (raw === undefined) return null;
  const menu = new Menu();
  if (J.CONTEXT_RECORD_RE.test(raw)) {
    const pinned = J.hasPinMarker(raw);
    menu.addItem((item) => item
      .setTitle(pinned ? t("取消 Pin（恢复常规折叠）") : t("Pin 为关键记录（折叠不隐藏 · Dreaming 优先）"))
      .onClick(() => plugin.toggleRecordPin(path, line)));
    menu.addSeparator();
  }
  plugin.addDelegateMenuItems(menu, path, line);
  menu.showAtMouseEvent(event);
  return menu;
}

// 右键菜单里的委派两项：直接走默认 Agent + 默认模型，或展开二级菜单按 Agent 选模型。
// 四视图 / 阅读视图的行和编辑器源码行共用这一份，标题里写清楚会用谁。
// 菜单里用的模型名：`*-default` 这类「不传模型参数」的占位符收成短写法，
// 免得标题变成「委派（DSH · 不指定（使用 DSH 当前默认模型））」这种括号套括号。
export function delegateModelLabel(plugin, id = "") {
  const model = plugin.modelById(id);
  if (!model) return id || t("客户端模型");
  return model.value === "" ? t("CLI 默认") : model.name;
}

export function addDelegateMenuItems(plugin, menu, path, line, addItem = null) {
  const add = addItem || ((build) => menu.addItem(build));
  const primary = plugin.defaultTarget();
  const modelName = plugin.delegateModelLabel(plugin.defaultModel(primary));
  add((item) => item
    .setTitle(t("委派（{agent} · {model}）", { agent: AGENTS[primary]?.short || primary, model: modelName }))
    .setIcon("send")
    .onClick(() => plugin.delegateViewRow(path, line)));
  const choices = plugin.recordMenuModels();
  add((item) => {
    item.setTitle(t("委派并选择模型")).setIcon("bot");
    const sub = typeof item.setSubmenu === "function" ? item.setSubmenu() : null;
    if (!sub || !choices.length) {
      item.onClick(() => plugin.delegateViewRow(path, line));
      return;
    }
    for (const { agent, model } of choices) {
      sub.addItem((entry) => entry
        .setTitle(`${AGENTS[agent]?.short || agent} · ${plugin.delegateModelLabel(model.id)}`)
        .onClick(() => plugin.delegateViewRow(path, line, agent, model.id)));
    }
  });
}

// 二级菜单里列哪些模型：只看已启用、能委派的 Agent 的启用模型。
export function recordMenuModels(plugin) {
  const out = [];
  for (const agent of AGENT_ORDER) {
    if (!plugin.agentEnabled(agent) || !canDelegateDrop(agent)) continue;
    for (const model of plugin.modelsFor(agent)) if (plugin.modelEnabled(model.id)) out.push({ agent, model });
  }
  return out;
}

export async function delegateViewRow(plugin, path, line, agent = "", model = "") {
  const file = plugin.app.vault.getAbstractFileByPath(path);
  if (!file) return plugin.notice(t("找不到这篇笔记"));
  const lines = (await plugin.readNote(path)).split("\n");
  if (!(line >= 0 && line < lines.length)) return;
  return plugin.delegateDrop(agent || plugin.defaultTarget(), { path, line, lineText: lines[line] }, null, { model });
}

export function getStagedQueueItems(plugin) {
  return plugin?._stagedQueue?.items || [];
}

export async function refreshStagedQueue(plugin, { force = false } = {}) {
  if (!plugin || plugin._unloaded) return [];
  let path = "";
  try { path = journalPath(plugin.app, plugin.settings); } catch { path = ""; }
  const readOne = async (file) => {
    const view = plugin.sourceViewForPath?.(file.path) || plugin.viewForPath?.(file.path);
    const text = view?.editor ? view.editor.getValue() : await plugin.app.vault.cachedRead(file).catch(() => "");
    return extractStagedTasks(text, {
      path: file.path,
      jobs: plugin.jobs || {},
      trigger: mentionTrigger(plugin),
      defaultAgent: plugin.defaultTarget?.() || "claude",
    });
  };
  const items = [];
  const seen = new Set();
  const todayFile = path ? plugin.app?.vault?.getAbstractFileByPath?.(path) : null;
  if (todayFile) {
    for (const item of await readOne(todayFile)) {
      seen.add(item.key);
      items.push({ ...item, fromToday: true, sourceLabel: "" });
    }
  }
  const activeFile = plugin.app?.workspace?.getActiveFile?.();
  if (activeFile?.extension === "md" && activeFile.path !== path && !activeFile.path.startsWith("Agent Deck/派发/")) {
    const label = activeFile.basename || activeFile.path.replace(/\.md$/, "").split("/").pop() || activeFile.path;
    for (const item of await readOne(activeFile)) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      items.push({ ...item, fromToday: false, sourceLabel: label });
    }
  }
  const activePath = activeFile?.path || "";
  const sig = stagedQueueSignature(items);
  const changed = plugin._stagedQueue?.sig !== sig || plugin._stagedQueue?.path !== path || plugin._stagedQueue?.activePath !== activePath;
  plugin._stagedQueue = { path, activePath, sig, items, at: Date.now() };
  if (changed || force) plugin.refreshUI?.();
  return items;
}

export function scheduleStagedQueueRefresh(plugin, file = null) {
  if (!plugin || plugin._unloaded) return;
  let today = "";
  try { today = journalPath(plugin.app, plugin.settings); } catch { today = ""; }
  const activePath = plugin.app?.workspace?.getActiveFile?.()?.path || "";
  if (file?.path && today && file.path !== today && file.path !== activePath) return;
  clearTimeout(plugin._stagedTimer);
  plugin._stagedTimer = setTimeout(() => {
    if (!plugin._unloaded) refreshStagedQueue(plugin).catch(() => {});
  }, 250);
}

export async function markTaskAsTodo4Ai(plugin, filePath, lineIndex) {
  if (!filePath || !Number.isInteger(lineIndex) || lineIndex < 0) return false;
  let updated = false;
  await updateNote(plugin, filePath, (text) => {
    const lines = text.split("\n");
    if (lineIndex >= lines.length) return text;
    const next = setTaskLineStatus(lines[lineIndex], "todo4AI");
    if (!next || next === lines[lineIndex]) {
      updated = next === lines[lineIndex];
      return text;
    }
    lines[lineIndex] = next;
    updated = true;
    return lines.join("\n");
  });
  if (!updated) {
    plugin.notice(t("当前行无法标为 todo4AI 待派发任务"));
    return false;
  }
  plugin.notice(t("已标为 todo4AI 待派发任务"), 3000);
  await refreshStagedQueue(plugin, { force: true });
  return true;
}

export async function stageActiveEditorTask(plugin) {
  const file = plugin.app?.workspace?.getActiveFile?.();
  const view = file ? plugin.sourceViewForPath?.(file.path) : null;
  if (!file || !view?.editor) return plugin.notice(t("请先打开笔记，把光标放在要派发的那一条上"));
  const lines = view.editor.getValue().split("\n");
  const cursor = view.editor.getCursor().line;
  const block = blockAt(lines, cursor);
  if (!block) return plugin.notice(t("光标要放在一个列表项里"));
  return markTaskAsTodo4Ai(plugin, file.path, block.start);
}

export async function dispatchStagedItem(plugin, item, { ambient = false } = {}) {
  if (!item?.path) return;
  return plugin.delegateDrop(
    item.agent || plugin.defaultTarget?.() || "claude",
    { path: item.path, line: item.line, lineText: item.lineText },
    null,
    { ambient, explicitAgent: item.hasExplicitAgent, model: item.model || "" },
  );
}

export async function dispatchNextStaged(plugin) {
  const items = await refreshStagedQueue(plugin);
  if (!items.length) return plugin.notice(t("暂无待派发任务（用 todo4AI 标记任务即可加入队列）"));
  return dispatchStagedItem(plugin, items[0]);
}

export async function openBatchStagedModal(plugin, providedItems = null) {
  const items = Array.isArray(providedItems) && providedItems.length ? providedItems : await refreshStagedQueue(plugin);
  if (!items.length) return plugin.notice(t("暂无待派发任务（用 todo4AI 标记任务即可加入队列）"));
  const byPath = new Map();
  for (const item of items) {
    if (!item?.path || byPath.has(item.path)) continue;
    try { byPath.set(item.path, (await plugin.readNote(item.path)).split("\n")); } catch { byPath.set(item.path, []); }
  }
  const entries = [];
  for (const item of items) {
    const lines = byPath.get(item.path) || [];
    const lineIdx = lines[item.line] === item.lineText ? item.line : lines.indexOf(item.lineText);
    const block = lineIdx >= 0 ? (blockAt(lines, lineIdx) || paragraphBlock(lines, lineIdx)) : null;
    const agent = item.agent || plugin.defaultTarget?.() || "claude";
    const destination = defaultDestination(plugin, agent);
    const ps = block ? resolveTaskProjectState(plugin, item.path, lines, block) : null;
    const cwd = ps?.cwd || "";
    const projectName = cwd ? projectNameForSelection(plugin, ps, cwd) : "";
    entries.push({
      item: lineIdx >= 0 ? { ...item, line: lineIdx } : item,
      agent,
      destination,
      cwd,
      projectName,
      projectConflict: Boolean(ps?.projectConflict),
      explicitVault: !cwd,
      checked: true,
    });
  }
  const availableAgents = AGENT_ORDER.filter((id) => plugin.agentEnabled?.(id) && canDelegateDrop(id));
  new BatchStagedModal(plugin.app, plugin, entries, async (selected, { ambient }) => {
    const freshByPath = new Map();
    const results = await Promise.allSettled(selected.map(async (entry) => {
      const p = entry.item.path;
      const file = plugin.app.vault.getAbstractFileByPath(p);
      if (!file) throw new Error(t("找不到这篇笔记"));
      if (!freshByPath.has(p)) freshByPath.set(p, (await plugin.readNote(p)).split("\n"));
      const lines = freshByPath.get(p);
      const lineIdx = lines[entry.item.line] === entry.item.lineText ? entry.item.line : lines.indexOf(entry.item.lineText);
      const block = lineIdx >= 0 ? (blockAt(lines, lineIdx) || paragraphBlock(lines, lineIdx)) : null;
      if (!block || findLink(lines, block)) return null;
      return plugin.delegator.delegate({
        agent: entry.agent,
        file,
        lines,
        block,
        destination: entry.destination,
        ignoreMention: true,
        model: entry.item.model || undefined,
        effort: entry.item.effort || undefined,
        cwd: entry.cwd || undefined,
        explicitVault: entry.explicitVault,
        projectName: entry.projectName || undefined,
        fromDialog: true,
        ambient: Boolean(ambient),
      });
    }));
    const okCount = results.filter((r) => r.status === "fulfilled" && r.value).length;
    const failed = results.filter((r) => r.status === "rejected");
    if (okCount) plugin.notice(t("已批量派发 {n} 条任务", { n: okCount }), 5000);
    if (failed.length) {
      plugin.notice(t("{n} 条待派发任务派发失败：{err}", { n: failed.length, err: failed[0].reason?.message || String(failed[0].reason || "") }), 8000);
    }
    await refreshStagedQueue(plugin, { force: true });
    plugin.refreshUI?.();
  }, {
    availableAgents,
    onAgentChange: (entry, nextAgent) => {
      entry.agent = nextAgent;
      entry.destination = defaultDestination(plugin, nextAgent);
    },
  }).open();
}

export async function captureToTodayJournal(plugin, content, { asTodo4Ai = false } = {}) {
  if (!String(content || "").trim()) return false;
  let today = "";
  try { today = journalPath(plugin.app, plugin.settings); } catch { today = ""; }
  if (!today) return false;
  let file = plugin.app?.vault?.getAbstractFileByPath?.(today);
  if (!file) {
    const policy = plugin.getJournalPolicy?.();
    if (policy?.mode === "manual") {
      plugin.notice(t("今日日记尚未创建，请先新建今日日记"), 5000);
      return false;
    }
    file = await plugin.autoLog?.createJournal?.(dayKeyToday(plugin.settings));
    if (!file && plugin.ensureNoteFile) {
      file = (await plugin.ensureNoteFile(today))?.file || null;
    }
    if (!file) return false;
  }
  await updateNote(plugin, today, (text) => appendCaptureToJournal(text, { content, asTodo4Ai }));
  if (asTodo4Ai) {
    await refreshStagedQueue(plugin, { force: true });
    plugin.notice(t("已加入待派发队列 (todo4AI)"), 3500);
  } else {
    plugin.notice(t("已静默记入今日日记"), 3000);
  }
  return true;
}

export function openQuickCaptureModal(plugin) {
  if (!plugin?.app) return;
  new QuickCaptureModal(plugin.app, plugin, (content, opts) => captureToTodayJournal(plugin, content, opts)).open();
}

export function setSessionAmbient(plugin, sessionOrId, ambient) {
  if (!plugin?.settings) return false;
  const ids = typeof sessionOrId === "object" && sessionOrId
    ? [sessionOrId.sid, sessionOrId.sessionId, sessionOrId.id, sessionOrId.job?.id, sessionOrId.job?.sessionId]
    : [sessionOrId];
  const changed = setAmbientSession(plugin.settings, ids, Boolean(ambient));
  for (const job of Object.values(plugin.jobs || {})) {
    if (!job) continue;
    if (ids.includes(job.id) || (job.sessionId && ids.includes(job.sessionId))) {
      job.ambient = Boolean(ambient);
    }
  }
  plugin.saveSettings?.().catch?.(() => {});
  plugin.checkAttention?.();
  plugin.refreshUI?.();
  plugin.notice(ambient ? t("已降为辅助并发（静默不抢主线通知）") : t("已升为主线会话"), 3000);
  return changed;
}
