// Staged `todo4AI` queue refresh, quick capture, batch dispatch, and ambient toggle controller.

import { AGENT_ORDER, dayKeyToday, journalPath } from "./constants.js";
import { blockAt, paragraphBlock, findLink } from "./delegation.js";
import { defaultDestination } from "./workflow.js";
import { projectNameForSelection, resolveTaskProjectState } from "./dialog.js";
import { mentionTrigger } from "./task-mentions.js";
import { canDelegateDrop } from "./agent-registry.js";
import { updateNote } from "./note-updates.js";
import { setTaskLineStatus } from "./task-status.js";
import { appendCaptureToJournal, extractStagedTasks, setAmbientSession, stagedQueueSignature } from "./staged-queue.js";
import { BatchStagedModal, QuickCaptureModal } from "./staged-queue-ui.js";
import { t } from "./i18n.js";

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
