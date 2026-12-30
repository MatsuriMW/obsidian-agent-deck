// Staged `todo4AI` queue refresh, quick capture, batch dispatch, and ambient toggle controller.

import { vaultIgnoresCase } from "../host/host-bridge.js";
import { isDraftPath } from "../data-paths.js";
import { AGENT_ORDER, dayKeyToday, journalPath } from "../constants.js";
import { blockAt, paragraphBlock, findLink } from "./payload.js";
import { defaultDestination } from "./workflow.js";
import { projectNameForSelection, resolveTaskProjectState } from "../projects/task-attribution.js";
import { mentionTrigger } from "./task-mentions.js";
import { canDelegateDrop } from "../agent-registry.js";
import { pickBackgroundDelegateTarget } from "./harness-detect.js";
import { updateNote } from "../notes/updates.js";
import { setTaskLineStatus } from "../ui/keyword/task-status.js";
import { appendCaptureToJournal, extractStagedTasks, setAmbientSession, stagedQueueSignature } from "./staged-queue.js";
import { BatchStagedModal, QuickCaptureModal } from "../ui/sidebar/staged-queue-ui.js";
import { recordOnboardingAction } from "../core/onboarding-model.js";
import { t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export function getStagedQueueItems(plugin) {
  return resolveKernelContext(plugin).delegation?._stagedQueue?.items || [];
}

export async function refreshStagedQueue(plugin, { force = false } = {}) {
  if (!plugin || resolveKernelContext(plugin).host._unloaded) return [];
  let path = "";
  try { path = journalPath(resolveKernelContext(plugin).host.app, resolveKernelContext(plugin).host.settings); } catch { path = ""; }
  const readOne = async (file) => {
    const view = resolveKernelContext(plugin).host.sourceViewForPath?.(file.path) || resolveKernelContext(plugin).host.viewForPath?.(file.path);
    const text = view?.editor ? view.editor.getValue() : await resolveKernelContext(plugin).host.app.vault.cachedRead(file).catch(() => "");
    return extractStagedTasks(text, {
      path: file.path,
      jobs: resolveKernelContext(plugin).delegation.jobs || {},
      trigger: mentionTrigger(plugin),
      defaultAgent: resolveKernelContext(plugin).tracking.defaultTarget?.() || "claude",
    });
  };
  const items = [];
  const seen = new Set();
  const todayFile = path ? resolveKernelContext(plugin).host.app?.vault?.getAbstractFileByPath?.(path) : null;
  if (todayFile) {
    for (const item of await readOne(todayFile)) {
      seen.add(item.key);
      items.push({ ...item, fromToday: true, sourceLabel: "" });
    }
  }
  const activeFile = resolveKernelContext(plugin).host.app?.workspace?.getActiveFile?.();
  if (activeFile?.extension === "md" && activeFile.path !== path && !isDraftPath(activeFile.path, resolveKernelContext(plugin).host.settings, vaultIgnoresCase(resolveKernelContext(plugin).host.app.vault))) {
    const label = activeFile.basename || activeFile.path.replace(/\.md$/, "").split("/").pop() || activeFile.path;
    for (const item of await readOne(activeFile)) {
      if (seen.has(item.key)) continue;
      seen.add(item.key);
      items.push({ ...item, fromToday: false, sourceLabel: label });
    }
  }
  const activePath = activeFile?.path || "";
  const sig = stagedQueueSignature(items);
  const changed = resolveKernelContext(plugin).delegation._stagedQueue?.sig !== sig || resolveKernelContext(plugin).delegation._stagedQueue?.path !== path || resolveKernelContext(plugin).delegation._stagedQueue?.activePath !== activePath;
  resolveKernelContext(plugin).delegation._stagedQueue = { path, activePath, sig, items, at: Date.now() };
  if (changed || force) resolveKernelContext(plugin).ui.refreshUI?.();
  return items;
}

export function scheduleStagedQueueRefresh(plugin, file = null) {
  if (!plugin || resolveKernelContext(plugin).host._unloaded) return;
  let today = "";
  try { today = journalPath(resolveKernelContext(plugin).host.app, resolveKernelContext(plugin).host.settings); } catch { today = ""; }
  const activePath = resolveKernelContext(plugin).host.app?.workspace?.getActiveFile?.()?.path || "";
  if (file?.path && today && file.path !== today && file.path !== activePath) return;
  clearTimeout(resolveKernelContext(plugin).delegation._stagedTimer);
  resolveKernelContext(plugin).delegation._stagedTimer = setTimeout(() => {
    if (!resolveKernelContext(plugin).host._unloaded) refreshStagedQueue(plugin).catch(() => {});
  }, 250);
}

export async function markTaskAsTodo4Ai(plugin, filePath, lineIndex) {
  if (!filePath || !Number.isInteger(lineIndex) || lineIndex < 0) return false;
  let updated = false;
  await updateNote(plugin, filePath, (text) => {
    const lines = text.split(/\r?\n/);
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
    resolveKernelContext(plugin).host.notice(t("当前行无法标为待派发任务"));
    return false;
  }
  resolveKernelContext(plugin).host.notice(t("已标为待派发任务"), 3000);
  await refreshStagedQueue(plugin, { force: true });
  return true;
}

export async function stageActiveEditorTask(plugin) {
  const file = resolveKernelContext(plugin).host.app?.workspace?.getActiveFile?.();
  const view = file ? resolveKernelContext(plugin).host.sourceViewForPath?.(file.path) : null;
  if (!file || !view?.editor) return resolveKernelContext(plugin).host.notice(t("请先打开笔记，把光标放在要派发的那一条上"));
  const lines = view.editor.getValue().split(/\r?\n/);
  const cursor = view.editor.getCursor().line;
  const block = blockAt(lines, cursor);
  if (!block) return resolveKernelContext(plugin).host.notice(t("光标要放在一个列表项里"));
  return markTaskAsTodo4Ai(plugin, file.path, block.start);
}

export async function dispatchStagedItem(plugin, item, { ambient = false } = {}) {
  if (!item?.path) return;
  return resolveKernelContext(plugin).delegation.delegateDrop(
    item.agent || resolveKernelContext(plugin).tracking.defaultTarget?.() || "claude",
    { path: item.path, line: item.line, lineText: item.lineText },
    null,
    { ambient, explicitAgent: item.hasExplicitAgent, model: item.model || "" },
  );
}

export async function dispatchNextStaged(plugin) {
  const items = await refreshStagedQueue(plugin);
  if (!items.length) return resolveKernelContext(plugin).host.notice(t("暂无待派发任务"));
  return dispatchStagedItem(plugin, items[0]);
}

export async function openBatchStagedModal(plugin, providedItems = null) {
  const items = Array.isArray(providedItems) && providedItems.length ? providedItems : await refreshStagedQueue(plugin);
  if (!items.length) return resolveKernelContext(plugin).host.notice(t("暂无待派发任务"));
  const byPath = new Map();
  for (const item of items) {
    if (!item?.path || byPath.has(item.path)) continue;
    try { byPath.set(item.path, (await resolveKernelContext(plugin).host.readNote(item.path)).split(/\r?\n/)); } catch { byPath.set(item.path, []); }
  }
  const entries = [];
  for (const item of items) {
    const lines = byPath.get(item.path) || [];
    const lineIdx = lines[item.line] === item.lineText ? item.line : lines.indexOf(item.lineText);
    const block = lineIdx >= 0 ? (blockAt(lines, lineIdx) || paragraphBlock(lines, lineIdx)) : null;
    // 批量派发不逐条确认：没点名 Agent 的条目按「能后台执行」规则选目标，避免一次复制交接多条。
    const agent = item.hasExplicitAgent
      ? item.agent
      : pickBackgroundDelegateTarget(resolveKernelContext(plugin).host.settings, item.agent || resolveKernelContext(plugin).tracking.defaultTarget?.() || "");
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
  const availableAgents = AGENT_ORDER.filter((id) => resolveKernelContext(plugin).tracking.agentEnabled?.(id) && canDelegateDrop(id));
  new BatchStagedModal(resolveKernelContext(plugin).host.app, plugin, entries, async (selected, { ambient }) => {
    const freshByPath = new Map();
    const results = await Promise.allSettled(selected.map(async (entry) => {
      const p = entry.item.path;
      const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(p);
      if (!file) throw new Error(t("找不到这篇笔记"));
      if (!freshByPath.has(p)) freshByPath.set(p, (await resolveKernelContext(plugin).host.readNote(p)).split(/\r?\n/));
      const lines = freshByPath.get(p);
      const lineIdx = lines[entry.item.line] === entry.item.lineText ? entry.item.line : lines.indexOf(entry.item.lineText);
      const block = lineIdx >= 0 ? (blockAt(lines, lineIdx) || paragraphBlock(lines, lineIdx)) : null;
      if (!block || findLink(lines, block)) return null;
      return resolveKernelContext(plugin).delegation.delegator.delegate({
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
    if (okCount) resolveKernelContext(plugin).host.notice(t("已批量派发 {n} 条任务", { n: okCount }), 5000);
    if (failed.length) {
      resolveKernelContext(plugin).host.notice(t("{n} 条待派发任务派发失败：{err}", { n: failed.length, err: failed[0].reason?.message || String(failed[0].reason || "") }), 8000);
    }
    await refreshStagedQueue(plugin, { force: true });
    resolveKernelContext(plugin).ui.refreshUI?.();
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
  try { today = journalPath(resolveKernelContext(plugin).host.app, resolveKernelContext(plugin).host.settings); } catch { today = ""; }
  if (!today) return false;
  let file = resolveKernelContext(plugin).host.app?.vault?.getAbstractFileByPath?.(today);
  if (!file) {
    const policy = resolveKernelContext(plugin).journal.getJournalPolicy?.();
    if (policy?.mode === "manual") {
      resolveKernelContext(plugin).host.notice(t("今日日记尚未创建，请先新建今日日记"), 5000);
      return false;
    }
    file = await resolveKernelContext(plugin).journal.autoLog?.createJournal?.(dayKeyToday(resolveKernelContext(plugin).host.settings));
    if (!file && resolveKernelContext(plugin).journal.ensureNoteFile) {
      file = (await resolveKernelContext(plugin).journal.ensureNoteFile(today))?.file || null;
    }
    if (!file) return false;
  }
  await updateNote(plugin, today, (text) => appendCaptureToJournal(text, { content, asTodo4Ai }));
  const hostSettings = resolveKernelContext(plugin).host?.settings;
  if (hostSettings?.ui?.onboarding && !hostSettings.ui.onboarding.dismissed) {
    const ob = recordOnboardingAction(hostSettings.ui.onboarding, asTodo4Ai ? "staged_task" : "captured_task");
    if (ob.changed && ob.next) {
      hostSettings.ui.onboarding = ob.next;
      resolveKernelContext(plugin).host.saveSettings?.()?.catch?.(() => {});
      resolveKernelContext(plugin).ui?.refreshUI?.();
    }
  }
  if (asTodo4Ai) {
    await refreshStagedQueue(plugin, { force: true });
    resolveKernelContext(plugin).host.notice(t("已加入待派发队列"), 3500);
  } else {
    resolveKernelContext(plugin).host.notice(t("已静默记入今日日记"), 3000);
  }
  return true;
}

export function openQuickCaptureModal(plugin) {
  if (!resolveKernelContext(plugin).host?.app) return;
  new QuickCaptureModal(resolveKernelContext(plugin).host.app, plugin, (content, opts) => captureToTodayJournal(plugin, content, opts)).open();
}

export function setSessionAmbient(plugin, sessionOrId, ambient) {
  if (!resolveKernelContext(plugin).host?.settings) return false;
  const ids = typeof sessionOrId === "object" && sessionOrId
    ? [sessionOrId.sid, sessionOrId.sessionId, sessionOrId.id, sessionOrId.job?.id, sessionOrId.job?.sessionId]
    : [sessionOrId];
  const changed = setAmbientSession(resolveKernelContext(plugin).host.settings, ids, Boolean(ambient));
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs || {})) {
    if (!job) continue;
    if (ids.includes(job.id) || (job.sessionId && ids.includes(job.sessionId))) {
      job.ambient = Boolean(ambient);
    }
  }
  resolveKernelContext(plugin).host.saveSettings?.().catch?.(() => {});
  resolveKernelContext(plugin).ui.checkAttention?.();
  resolveKernelContext(plugin).ui.refreshUI?.();
  resolveKernelContext(plugin).host.notice(ambient ? t("已降为辅助并发（静默不抢主线通知）") : t("已升为主线会话"), 3000);
  return changed;
}
