import { Notice } from "obsidian";
import { resolveDataPaths } from "../data-paths.js";
import { archiveCompletedTo, archiveDate } from "./archive.js";
import { planJournal, renderJournal, ACTIVE_HEADING, LEGACY_HEADINGS, hasBoundedJournalFrame, orderMorningSleep } from "./organize.js";
import { readJournalLayout, configuredJournalLayout, healJournalLayout, stripJournalLayout, JOURNAL_LAYOUT_INCOMPLETE, isJournalLayoutIncompleteError } from "./layout.js";
import {
  DEFAULT_JOURNAL_POLICY,
  canAutoAdoptObsidianTemplate,
  detectObsidianDailyTemplate,
  hasAiPlaceholder,
  normalizeJournalPolicy,
  resolveVaultTemplateFile,
  shouldAskBeforeCreatingJournal,
} from "./policy.js";
import { openSharedJournalSetupModal } from "../ui/modals/journal-setup-modal.js";
import { activeJob } from "../delegation/workflow.js";
import { dayKeyToday, journalPath, resolveRecordRules } from "../constants.js";
import { isDesktopHost, readObsidianTasksStatuses } from "../host/host-bridge.js";
import { blockSessionMap } from "./ai-records.js";
import { readSpiralJournalPolicy, pushSpiralJournalPolicy, setSpiralAgentBarVisible } from "./spiral-compat.js";
import { normalizeProjectRoot } from "../tracking/readers.js";
import { buildJournalOrdering } from "./ordering.js";
import { ArchiveTargetModal, askJournalMarkerRepair } from "../ui/modals/dialog.js";
import * as J from "./index.js";
import { mentionTrigger } from "../delegation/task-mentions.js";
import { t } from "../i18n.js";
import {
  openBatchStatusMenu, itemLineFor, parentItem, contentSpan, selectionLineRanges, groupRowsEdit,
} from "../ui/keyword/task-status.js";
import { ProjectWorkbenchModal } from "../ui/workbench/workbench-modal.js";
import { extractTaskBoardGroups, resolveSessionProject, STANDALONE_PROJECT_ID } from "../projects/workbench.js";
import { setTaskBoardEffect, taskBoardMode } from "../ui/fractal-board/fractal-board.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

// Which journal the two commands act on: the note you are looking at when it
// sits next to today's journal, otherwise today's journal.
export function journalTarget(plugin) {
  const current = resolveKernelContext(plugin).host.app.workspace.getActiveFile(), today = resolveKernelContext(plugin).journal.journalSync.todayJournal();
  return current?.parent?.path === today?.parent?.path ? current : today;
}

export async function journalPlan(plugin, file, base, taskStatuses = null) {
  taskStatuses ??= await readObsidianTasksStatuses(resolveKernelContext(plugin).host.app);
  const tracked = blockSessionMap(plugin, { filePath: file.path, excludeSkipped: true, includeUnboundBlock: true });
  const turns = new Map(Object.entries(resolveKernelContext(plugin).host.settings.archiveTaskTurns || {}));
  for (const [sid, meta] of resolveKernelContext(plugin).tracking.usage.meta) turns.set(sid, Math.max(meta.turns || 0, meta.rounds?.length || 0));
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs)) if (job.sessionId) turns.set(job.sessionId, Math.max(turns.get(job.sessionId) || 0, job.conversation?.filter(m => m.role === "user").length || 0));
  const ctx = resolveKernelContext(plugin);
  return planJournal(base, {
    tracked,
    ordering: buildJournalOrdering({
      app: ctx.host.app, settings: ctx.host.settings, meta: ctx.tracking.usage.meta,
      clientProjects: ctx.tracking.usage.clientProjectFolders?.(),
      filePath: file.path, ungroupedLabel: t("未归项目"),
    }),
    archived: resolveKernelContext(plugin).journal.autoLog.archived(),
    turns,
    layout: configuredJournalLayout(resolveKernelContext(plugin).host.settings),
    showTimeRange: resolveRecordRules(resolveKernelContext(plugin).host.settings).showTimeRange,
    placementPolicy: resolveKernelContext(plugin).journal.getJournalPolicy(),
    taskStatuses,
    deferIds: J.collectDeferredCleanupIds({ cfg: ctx.host.settings }),
  });
}

export async function writeJournal(plugin, file, base, next) {
  const view = resolveKernelContext(plugin).host.viewForPath(file.path);
  if (view?.editor?.cm) {
    if (view.editor.getValue() !== base || view.editor.cm.composing) return false;
    const change = J.diffLines(base, next);
    view.editor.cm.dispatch({ changes: { from: view.editor.posToOffset(change.from), to: view.editor.posToOffset(change.to), insert: change.text }, userEvent: "agent-deck.organize" });
    return true;
  }
  return resolveKernelContext(plugin).journal.autoLog.write(file, base, next, { cleanup: false });
}

// 确定性无损自愈：先最小补齐标记；补不齐但可见 ## 标题与 --- 框架完整时，剥掉残余坏标记交给标题边界接管。
export function autoHealJournalMarkers(plugin, base) {
  return healJournalLayout(base, configuredJournalLayout(resolveKernelContext(plugin).host.settings), {
    canStripFallback: hasBoundedJournalFrame,
  })?.text || null;
}

// Rebuild only the bounded task sections; outside notes remain untouched.
export async function organizeJournal(plugin, file = resolveKernelContext(plugin).journal.journalTarget()) {
  if (!file) return resolveKernelContext(plugin).host.notice(t("请先打开日记"));
  await resolveKernelContext(plugin).tracking.usage?.readCodexTitles?.({ force: true });
  await resolveKernelContext(plugin).tracking.usage?.readCodexArchived?.({ force: true });
  const base = await resolveKernelContext(plugin).host.readNote(file.path);
  let plan;
  try {
    plan = await resolveKernelContext(plugin).journal.journalPlan(file, base);
  } catch (e) {
    if (!isJournalLayoutIncompleteError(e)) throw e;
    const healed = resolveKernelContext(plugin).journal.autoHealJournalMarkers(base);
    if (healed) {
      plan = await resolveKernelContext(plugin).journal.journalPlan(file, healed);
    } else {
      return resolveKernelContext(plugin).journal.repairJournalMarkers(file, base);
    }
  }
  const next = orderMorningSleep(plugin, renderJournal(plan));
  if (next !== base && !await resolveKernelContext(plugin).journal.writeJournal(file, base, next)) return resolveKernelContext(plugin).host.notice(t("日记刚有变化，请再整理一次"));
  let stateChanged = false;
  const today = dayKeyToday(resolveKernelContext(plugin).host.settings);
  for (const entry of plan.done || []) {
    if (!entry.archivedDone) continue;
    const sids = new Set(Array.isArray(entry.sid) ? entry.sid : []);
    const marked = new Set();
    for (const daySt of Object.values(resolveKernelContext(plugin).host.settings.autoLogState || {})) {
      for (const [sid, rec] of Object.entries(daySt || {})) {
        if (!rec || rec.gone) continue;
        if (!sids.has(sid) && !(entry.blockId && rec.blockId === entry.blockId)) continue;
        const meta = resolveKernelContext(plugin).tracking.usage?.meta?.get?.(sid);
        rec.status = "done";
        rec.archivedDone = true;
        if (rec.doneEndMs == null) rec.doneEndMs = meta?.lastAt || Date.now();
        if (rec.doneRounds == null) rec.doneRounds = Array.isArray(meta?.rounds) ? meta.rounds.length : 0;
        marked.add(sid);
        stateChanged = true;
      }
    }
    for (const sid of sids) {
      if (marked.has(sid)) continue;
      const meta = resolveKernelContext(plugin).tracking.usage?.meta?.get?.(sid);
      const st = ((resolveKernelContext(plugin).host.settings.autoLogState ||= {})[today] ||= {});
      st[sid] = {
        ...(st[sid] || {}),
        skip: true,
        bound: true,
        ...(entry.blockId ? { blockId: entry.blockId } : {}),
        status: "done",
        archivedDone: true,
        doneEndMs: meta?.lastAt || Date.now(),
        doneRounds: Array.isArray(meta?.rounds) ? meta.rounds.length : 0,
      };
      stateChanged = true;
    }
  }
  if (stateChanged) await resolveKernelContext(plugin).host.saveSettings();
  resolveKernelContext(plugin).ui.refreshUI();
  resolveKernelContext(plugin).host.notice(plan.count.total ? t("已整理 {count} 个任务", { count: plan.count.total }) : t("已建立日志分区，区外笔记保持原样"));
}

// 分区标记被删掉且无法无损自愈时先问一句：点头才重建，不点头一个字都不动。
export async function repairJournalMarkers(plugin, file, base, { retry } = {}) {
  const fixed = healJournalLayout(base, configuredJournalLayout(resolveKernelContext(plugin).host.settings))?.text;
  const mode = fixed ? "repair" : "rebuild";
  const firstTime = !resolveKernelContext(plugin).host.settings.journalMarkerIntroShown;
  const go = await askJournalMarkerRepair(resolveKernelContext(plugin).host.app, { mode, firstTime, notes: [file.path] });
  if (firstTime) { resolveKernelContext(plugin).host.settings.journalMarkerIntroShown = true; await resolveKernelContext(plugin).host.saveSettings(); }
  if (!go) return resolveKernelContext(plugin).host.notice(t("分区标记没动；补上分区标记和 --- 分割线后再整理"));
  const next = fixed || stripJournalLayout(base);
  if (!await resolveKernelContext(plugin).journal.writeJournal(file, base, next)) return resolveKernelContext(plugin).host.notice(t("日记刚有变化，请再整理一次"));
  return retry ? retry() : resolveKernelContext(plugin).journal.organizeJournal(file);
}

// 「现在整理一次」遇到分区标记坏了：能无损自愈的直接修，其余列出坏掉的日记问一次，修好再重跑。
export async function logNowWithMarkerGuard(plugin, options) {
  const r = await resolveKernelContext(plugin).journal.autoLog.logNow(options);
  if (!r?.error || !(r.errorCode === JOURNAL_LAYOUT_INCOMPLETE || isJournalLayoutIncompleteError(r.error))) return r;
  const broken = await resolveKernelContext(plugin).journal.brokenJournals();
  if (!broken.length) return r;
  const needAsk = [];
  for (const item of broken) {
    const healed = resolveKernelContext(plugin).journal.autoHealJournalMarkers(item.base);
    if (healed) await resolveKernelContext(plugin).journal.writeJournal(item.file, item.base, healed);
    else needAsk.push(item);
  }
  if (!needAsk.length) return resolveKernelContext(plugin).journal.autoLog.logNow(options);
  const firstTime = !resolveKernelContext(plugin).host.settings.journalMarkerIntroShown;
  const go = await askJournalMarkerRepair(resolveKernelContext(plugin).host.app, { mode: "rebuild", firstTime, notes: needAsk.map((x) => x.file.path) });
  if (firstTime) { resolveKernelContext(plugin).host.settings.journalMarkerIntroShown = true; await resolveKernelContext(plugin).host.saveSettings(); }
  if (!go) { resolveKernelContext(plugin).host.notice(t("分区标记没动；补上分区标记和 --- 分割线后再整理")); return r; }
  for (const { file, base } of needAsk) {
    const next = healJournalLayout(base, configuredJournalLayout(resolveKernelContext(plugin).host.settings))?.text || stripJournalLayout(base);
    await resolveKernelContext(plugin).journal.writeJournal(file, base, next);
  }
  return resolveKernelContext(plugin).journal.autoLog.logNow(options);
}

// 最近这些天的日记里，分区标记坏掉的那几篇。
export async function brokenJournals(plugin) {
  const days = new Set([dayKeyToday(resolveKernelContext(plugin).host.settings), ...Object.keys(resolveKernelContext(plugin).host.settings.autoLogState || {})]);
  const out = [];
  for (const day of [...days].sort().slice(-14)) {
    const file = resolveKernelContext(plugin).journal.autoLog.journalFile(day);
    if (!file) continue;
    const base = await resolveKernelContext(plugin).host.readNote(file.path);
    try { readJournalLayout(base); } catch { out.push({ file, base }); }
  }
  return out;
}

function showInteractiveNotice(message, actions = [], ms = 8000, fallbackNotice = null) {
  if (typeof document === "undefined" || typeof document.createDocumentFragment !== "function") {
    fallbackNotice?.(message, ms);
    return null;
  }
  const frag = document.createDocumentFragment();
  const row = document.createElement("div");
  row.className = "ad-notice-row";
  const text = document.createElement("span");
  text.textContent = message;
  row.appendChild(text);
  const btns = document.createElement("span");
  btns.className = "ad-notice-actions";
  let noticeRef = null;
  for (const act of actions) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "ad-btn ad-btn--xs";
    b.textContent = act.label;
    b.onclick = async () => {
      noticeRef?.hide?.();
      await act.onClick?.();
    };
    btns.appendChild(b);
  }
  row.appendChild(btns);
  frag.appendChild(row);
  noticeRef = new Notice(frag, ms);
  return noticeRef;
}

// Move finished AI blocks into an archive note (direct one-click with undo, or modal picker).
export async function archiveCompletedJournal(plugin, targetFile = null, { direct = false } = {}) {
  const ctx = resolveKernelContext(plugin);
  const file = targetFile || ctx.journal.journalTarget();
  if (!file) return ctx.host.notice(t("请先打开日记"));
  const base = await ctx.host.readNote(file.path);
  const plan = await ctx.journal.journalPlan(file, base);
  if (!plan.done.some((entry) => entry.ai)) return ctx.host.notice(t("没有可归档的 AI 任务"));
  if (!direct) {
    new ArchiveTargetModal(ctx.host.app, plugin, file, base, plan).open();
    return;
  }
  const blocks = (plan.done || []).filter((entry) => entry.ai);
  const targetPath = resolveDataPaths(ctx.host.settings).doneArchive;
  const vault = ctx.host.app?.vault;
  const existingTarget = vault?.getAbstractFileByPath?.(targetPath) || null;
  const beforeArchive = existingTarget ? await ctx.host.readNote(targetPath) : null;
  const date = archiveDate(file);
  const archivedBlockIds = new Set(blocks.map((b) => b.blockId).filter(Boolean));
  const archivedSids = new Set(blocks.flatMap((b) => Array.isArray(b.sid) ? b.sid : []));
  const beforeRecords = [];
  for (const [day, daySt] of Object.entries(ctx.host.settings.autoLogState || {})) {
    const source = ctx.journal.autoLog.journalPath?.(day);
    if (source ? source !== file.path : day.replace(/_/g, "-") !== date) continue;
    for (const [sid, rec] of Object.entries(daySt || {})) {
      if (!rec || !(rec.blockId ? archivedBlockIds.has(rec.blockId) : archivedSids.has(sid))) continue;
      beforeRecords.push({ day, sid, prev: JSON.parse(JSON.stringify(rec)) });
    }
  }
  const hasTurnsBefore = ctx.host.settings.archiveTaskTurns !== undefined;
  const beforeTurnsSnapshot = hasTurnsBefore ? { ...ctx.host.settings.archiveTaskTurns } : {};
  const beforeDonePath = ctx.host.settings.doneArchivePath;
  const result = await archiveCompletedTo(plugin, file, base, plan, { path: targetPath, order: ctx.host.settings.archiveOrder || "prepend" });
  const afterTurns = ctx.host.settings.archiveTaskTurns || {};
  const changedTurnKeys = Object.keys(afterTurns).filter((k) => afterTurns[k] !== beforeTurnsSnapshot[k]);
  const afterJournal = await ctx.host.readNote(file.path);
  const afterArchive = result.target ? await ctx.host.readNote(result.target.path) : null;
  ctx.ui.refreshUI();
  const baseName = targetPath.split("/").pop() || targetPath;
  const undo = async () => {
    const curJournal = await ctx.host.readNote(file.path);
    if (curJournal !== afterJournal) {
      ctx.host.notice(t("日记刚有其他修改，为避免覆盖未自动撤销，请手动核对"));
      return false;
    }
    if (result.target) {
      const curArchive = await ctx.host.readNote(result.target.path);
      if (curArchive !== afterArchive) {
        ctx.host.notice(t("归档文件刚有其他修改，为避免覆盖未自动撤销，请手动核对"));
        return false;
      }
    }
    const restoredJournal = await ctx.journal.autoLog.write(file, curJournal, base, { cleanup: false });
    if (!restoredJournal) {
      ctx.host.notice(t("日记刚有其他修改，为避免覆盖未自动撤销，请手动核对"));
      return false;
    }
    if (existingTarget && beforeArchive !== null) {
      const restoredArchive = await ctx.journal.autoLog.write(result.target, afterArchive, beforeArchive, { cleanup: false });
      if (!restoredArchive) {
        await ctx.journal.autoLog.write(file, base, afterJournal, { cleanup: false });
        ctx.host.notice(t("归档文件刚有其他修改，为避免覆盖未自动撤销，请手动核对"));
        return false;
      }
    } else if (!existingTarget && result.target && typeof vault?.trash === "function") {
      await vault.trash(result.target, false);
    }
    if (beforeRecords.length) {
      const state = (ctx.host.settings.autoLogState ||= {});
      for (const { day, sid, prev } of beforeRecords) {
        (state[day] ||= {})[sid] = prev;
      }
    }
    if (changedTurnKeys.length && ctx.host.settings.archiveTaskTurns) {
      for (const k of changedTurnKeys) {
        if (Object.prototype.hasOwnProperty.call(beforeTurnsSnapshot, k)) {
          ctx.host.settings.archiveTaskTurns[k] = beforeTurnsSnapshot[k];
        } else {
          delete ctx.host.settings.archiveTaskTurns[k];
        }
      }
      if (!hasTurnsBefore && !Object.keys(ctx.host.settings.archiveTaskTurns).length) {
        delete ctx.host.settings.archiveTaskTurns;
      }
    }
    if (ctx.host.settings.doneArchivePath === targetPath) {
      if (beforeDonePath === undefined) delete ctx.host.settings.doneArchivePath;
      else ctx.host.settings.doneArchivePath = beforeDonePath;
    }
    await ctx.host.saveSettings?.();
    ctx.ui.refreshUI();
    ctx.host.notice(t("已撤销归档"));
    return true;
  };
  const msg = t("已归档 {count} 个任务到 {name}", { count: result.moved, name: baseName });
  showInteractiveNotice(msg, [
    {
      label: t("打开查看"),
      onClick: () => result.target && ctx.host.app?.workspace?.getLeaf?.(false)?.openFile?.(result.target),
    },
    { label: t("撤销"), onClick: undo },
    {
      label: t("修改归档路径"),
      onClick: async () => {
        const curBase = await ctx.host.readNote(file.path);
        const curPlan = await ctx.journal.journalPlan(file, curBase);
        new ArchiveTargetModal(ctx.host.app, plugin, file, curBase, curPlan).open();
      },
    },
  ], 8000, (m, ms) => ctx.host.notice(m, ms));
  return { ...result, undo };
}

// ⌘⇧D: flip the block under the cursor to DONE and move it into the finished
// band at the top of the journal, in one undoable edit.
export async function markDoneAndArchive(plugin, editor, view) {
  const file = view?.file;
  if (!file) return;
  const base = editor.getValue();
  const lines = base.split("\n");
  const at = J.taskLineAt(lines, editor.getCursor().line);
  if (at < 0) return resolveKernelContext(plugin).host.notice(t("光标要放在一个列表项里"));
  const part = J.splitTask(lines[at]);
  if (!part) return resolveKernelContext(plugin).host.notice(t("光标要放在一个列表项里"));

  // Journals can live at the vault root, where the parent path is "/" and the
  // computed path has no folder part at all.
  const target = journalPath(resolveKernelContext(plugin).host.app, resolveKernelContext(plugin).journal.journalSync.cfg);
  const folder = target.includes("/") ? target.slice(0, target.lastIndexOf("/")) : "";
  const parent = file.parent?.path === "/" ? "" : (file.parent?.path || "");
  if (parent !== folder) return resolveKernelContext(plugin).host.notice(t("这个快捷键只在日记里用"));

  const taskStatuses = part.cb ? await readObsidianTasksStatuses(resolveKernelContext(plugin).host.app) : undefined;
  if (J.isDoneLine(lines[at], taskStatuses)) return resolveKernelContext(plugin).host.notice(t("这一条已经是 DONE 了"));
  const head = J.flipToDone(lines[at], taskStatuses);
  if (!head) return resolveKernelContext(plugin).host.notice(t("Tasks 中没有可用的完成状态"));
  const ctx = resolveKernelContext(plugin);
  const doneIds = [J.blockIdOf(lines[at]), J.linkUnder(lines, at)?.sid];
  J.markDoneCleanupPending(ctx.host.settings, doneIds);
  const editedLines = [...lines.slice(0, at), head, ...lines.slice(at + 1)];
  ctx.journal.journalSync?.finalizeTaskClock?.(editedLines, at);
  const edited = editedLines.join("\n");

  const plan = await ctx.journal.journalPlan(file, edited, taskStatuses);
  // When the layout has nothing to move, the flip itself is still the edit, so
  // `next` falls back to `edited`; writeJournal diffs against the editor text,
  // not against the intermediate string.
  const next = renderJournal(plan);
  const nextText = next === edited ? edited : next;
  if (!await ctx.journal.writeJournal(file, base, nextText)) return ctx.host.notice(t("日记刚有变化，请重试"));
  ctx.host.saveSettings?.().catch?.(() => {});
  const moved = nextText.split("\n").findIndex((line) => J.stripBlockId(line).trim() === J.stripBlockId(head).trim());
  if (moved >= 0) editor.setCursor({ line: moved, ch: 0 });
  ctx.ui.refreshUI();
}

export async function archiveJournalTo(plugin, file, base, plan, target) {
  try {
    const result = await archiveCompletedTo(plugin, file, base, plan, { path: target, order: resolveKernelContext(plugin).host.settings.archiveOrder || "prepend" });
    resolveKernelContext(plugin).ui.refreshUI();
    resolveKernelContext(plugin).host.notice(t("已归档 {count} 个 AI 任务到 {path}", { count: result.moved, path: result.target.path }));
  } catch (e) {
    resolveKernelContext(plugin).host.notice(e.message);
  }
}

export async function jumpRunningProject(plugin) {
  const file = resolveKernelContext(plugin).journal.journalSync.todayJournal();
  if (!file) return resolveKernelContext(plugin).host.notice(t("今天的日记还没有创建"));
  const text = await resolveKernelContext(plugin).host.readNote(file.path);
  const custom = readJournalLayout(text);
  const heading = custom ? custom.sections.active.start - 1 : text.split("\n").findIndex(line => [ACTIVE_HEADING, ...LEGACY_HEADINGS].includes(line.trim()));
  const map = resolveKernelContext(plugin).delegation.lineMap(file.path, text);
  const tasks = J.runningTaskLines(text, map.sessionByParent, Object.values(resolveKernelContext(plugin).delegation.jobs).filter(job => job.path === file.path));
  const line = heading >= 0 ? heading : tasks[0]?.line;
  if (line === undefined) return resolveKernelContext(plugin).host.notice(t("今天日记里还没有正在做的区域或运行中的 AI 任务"));
  const target = { line };
  const leaf = resolveKernelContext(plugin).host.app.workspace.getLeaf(false);
  await leaf.openFile(file, { active: true, eState: { line: target.line } });
  leaf.view.setEphemeralState?.({ line: target.line, focus: true });
  const editor = leaf.view.editor;
  if (editor) {
    editor.setCursor({ line: target.line, ch: 0 });
    editor.scrollIntoView({ from: { line: target.line, ch: 0 }, to: { line: target.line, ch: 0 } }, true);
    editor.focus();
  }
}

export function openSessionForEditor(plugin, editor, view) {
  if (!view || !view.file) return;
  const filePath = view.file.path, line = editor.getCursor().line;
  const map = resolveKernelContext(plugin).delegation.lineMap(filePath, editor.cm.state.doc);
  const s = map.sessionByParent.get(line);
  if (!s) {
    const text = editor.getLine(line);
    const job = resolveKernelContext(plugin).delegation.jobAtLine(filePath, line, text);
    if (job) return resolveKernelContext(plugin).delegation.openJob(job.id);
  }
  if (!s) return resolveKernelContext(plugin).host.notice(t("这一行下面没有 🔗 绑定"));
  return resolveKernelContext(plugin).delegation.openSession(s.agent, s.sid, s.app, s);
}

export function cancelJob(plugin, id) {
  if (!id) return;
  resolveKernelContext(plugin).delegation.delegator.cancel(id);
  resolveKernelContext(plugin).ui.refreshUI();
}

export function cancelProjectJobs(plugin, projectId, jobIds = []) {
  const ids = new Set(jobIds || []);
  if (!ids.size) {
    for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs || {})) {
      if (!activeJob(job)) continue;
      const proj = resolveSessionProject({ cwd: job.cwd }) || STANDALONE_PROJECT_ID;
      const root = normalizeProjectRoot(job.cwd);
      if (proj === projectId || (root && root === projectId)) ids.add(job.id);
    }
  }
  let stopped = 0;
  for (const id of ids) {
    if (resolveKernelContext(plugin).delegation.delegator.runners.has(id) || activeJob(resolveKernelContext(plugin).delegation.jobs[id])) {
      resolveKernelContext(plugin).delegation.delegator.cancel(id);
      stopped += 1;
    }
  }
  if (stopped) resolveKernelContext(plugin).host.notice(t("已停止该项目的 {n} 个活跃任务", { n: stopped }));
  else resolveKernelContext(plugin).host.notice(t("该项目没有可停止的活跃任务"));
  resolveKernelContext(plugin).ui.refreshUI();
}

export function openProjectWorkbench(plugin, opts = {}) {
  new ProjectWorkbenchModal(resolveKernelContext(plugin).host.app, plugin, opts).open();
}

export function toggleTaskBoardAt(plugin, editor, view) {
  if (!view?.file || !editor?.cm) return;
  const text = editor.getValue();
  const cursorLine = editor.getCursor().line;
  const groups = extractTaskBoardGroups(text, {
    trackedIds: resolveKernelContext(plugin).tracking.recordTrackedIds ? resolveKernelContext(plugin).tracking.recordTrackedIds() : new Set(),
    trigger: mentionTrigger(plugin),
    fileBoard: Boolean(resolveKernelContext(plugin).host.settings?.taskBoardFiles?.[view.file.path]),
  });
  const hit = groups.find((g) => g.line === cursorLine)
    || groups.find((g) => cursorLine >= g.line && cursorLine <= g.endLine);
  if (!hit) return resolveKernelContext(plugin).host.notice(t("请把光标放在包含 2 个以上子任务的父任务上"));
  const next = taskBoardMode(resolveKernelContext(plugin).host.settings, hit) === "board" ? "outline" : "board";
  editor.cm.dispatch({ effects: setTaskBoardEffect.of({ key: hit.key, mode: next }) });
}

export function goToAncestor(plugin, cmView, top = false) {
  if (!cmView) return false;
  const doc = cmView.state.doc;
  const lines = doc.toString().split("\n");
  const headLine = doc.lineAt(cmView.state.selection.main.head).number - 1;
  const from = itemLineFor(lines, headLine);
  if (from < 0) {
    resolveKernelContext(plugin).host.notice(t("不在列表里"));
    return false;
  }
  let target = parentItem(lines, from);
  if (target < 0) {
    resolveKernelContext(plugin).host.notice(t("已经是顶层"));
    return false;
  }
  if (top) {
    for (let p = parentItem(lines, target); p >= 0; p = parentItem(lines, p)) target = p;
  }
  const line = doc.line(target + 1);
  const span = contentSpan(line.text);
  cmView.dispatch({
    selection: { anchor: line.from + span.to },
    scrollIntoView: true,
  });
  cmView.focus?.();
  return true;
}

export function groupRows(plugin, cmView) {
  if (!cmView) return false;
  const doc = cmView.state.doc;
  const lines = doc.toString().split("\n");
  const ranges = selectionLineRanges(doc, cmView.state.selection);
  const useTab = resolveKernelContext(plugin).host.app?.vault?.getConfig?.("useTab") !== false;
  const tabSize = Number(resolveKernelContext(plugin).host.app?.vault?.getConfig?.("tabSize")) || 4;
  const unit = useTab ? "\t" : " ".repeat(tabSize);
  const edit = groupRowsEdit(lines, ranges, unit);
  if (!edit) {
    resolveKernelContext(plugin).host.notice(t("不在列表里"));
    return false;
  }
  const from = doc.line(edit.startLine + 1).from;
  const to = doc.line(edit.endLine + 1).to;
  cmView.dispatch({
    changes: { from, to, insert: edit.insertText },
    selection: { anchor: from + edit.cursorOffset },
    scrollIntoView: true,
  });
  cmView.focus?.();
  return true;
}

export function openBatchStatusAt(plugin, editor) {
  if (!editor?.cm) return null;
  return openBatchStatusMenu(plugin, editor);
}

export async function writeVaultFile(plugin, targetPath, content) {
  const { path: pathStr, file } = await resolveKernelContext(plugin).journal.ensureNoteFile(targetPath, content);
  if (file && resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(pathStr)) {
    const cur = await resolveKernelContext(plugin).host.app.vault.read(file).catch(() => null);
    if (cur !== content) await resolveKernelContext(plugin).host.app.vault.modify(file, content);
  }
  return { path: pathStr, file };
}

export async function ensureNoteFile(plugin, targetPath, content = "") {
  const raw = String(targetPath || "").trim().replace(/\\/g, "/");
  const pathStr = raw ? (/\.md$/i.test(raw) ? raw : `${raw}.md`) : journalPath(resolveKernelContext(plugin).host.app, resolveKernelContext(plugin).host.settings);
  let file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(pathStr);
  if (file) return { path: pathStr, file };
  const rel = String(pathStr || "").replace(/\\/g, "/");
  const parts = rel.split("/");
  parts.pop();
  let dir = "";
  for (const part of parts) {
    if (!part) continue;
    dir = dir ? `${dir}/${part}` : part;
    if (!resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(dir)) await resolveKernelContext(plugin).host.app.vault.createFolder(dir);
  }
  file = await resolveKernelContext(plugin).host.app.vault.create(rel, content);
  return { path: rel, file };
}

export async function restoreNautilusAgentBar(plugin) {
  await setSpiralAgentBarVisible(plugin, true, { backup: false });
  resolveKernelContext(plugin).host.notice(t("已恢复螺旋日程右下角的 Agent 汇总"), 6000);
}

export async function hideNautilusAgentBar(plugin) {
  if (process.platform !== "darwin" || isDesktopHost(resolveKernelContext(plugin).host.app) || resolveKernelContext(plugin).host.settings.menuBarHideNautilus === false) return;
  const { changed } = await setSpiralAgentBarVisible(plugin, false, { backup: true });
  if (changed && !resolveKernelContext(plugin).host.settings.menuBarMigrated) {
    resolveKernelContext(plugin).host.settings.menuBarMigrated = true;
    await resolveKernelContext(plugin).host.saveSettings();
    resolveKernelContext(plugin).host.notice(t("已把右下角的 Agent 汇总移到 macOS 菜单栏；螺旋日程的 Agent 汇总也已关闭。"), 9000);
  } else if (!resolveKernelContext(plugin).host.settings.menuBarMigrated) {
    resolveKernelContext(plugin).host.settings.menuBarMigrated = true;
    await resolveKernelContext(plugin).host.saveSettings();
  }
}

export function getOwnJournalPolicy(plugin) {
  return normalizeJournalPolicy(resolveKernelContext(plugin).host.settings.journalPolicy);
}

export function getJournalPolicy(plugin) {
  const own = resolveKernelContext(plugin).journal.getOwnJournalPolicy();
  const peerRaw = readSpiralJournalPolicy(resolveKernelContext(plugin).host.app);
  if (!peerRaw) return own;
  const peer = normalizeJournalPolicy(peerRaw);
  const peerWins = (peer.configured && !own.configured)
    || (peer.updatedAt > own.updatedAt && (peer.configured || !own.configured));
  if (peerWins) {
    resolveKernelContext(plugin).host.settings.journalPolicy = { ...peer };
    resolveKernelContext(plugin).host.saveSettings().catch(() => {});
    return peer;
  }
  return own;
}

export async function applySharedJournalPolicy(plugin, policy, { from = "" } = {}) {
  if (from === "agent-deck" || !policy) return;
  const incoming = normalizeJournalPolicy(policy);
  const own = resolveKernelContext(plugin).journal.getOwnJournalPolicy();
  if (own.configured && incoming.updatedAt > 0 && own.updatedAt > incoming.updatedAt) return;
  const same = own.configured === incoming.configured
    && own.mode === incoming.mode
    && own.templateSource === incoming.templateSource
    && own.templatePath === incoming.templatePath
    && own.templateText === incoming.templateText
    && own.aiPlacement === incoming.aiPlacement
    && own.aiAnchorHeading === incoming.aiAnchorHeading
    && own.updatedAt === incoming.updatedAt;
  if (same) return;
  resolveKernelContext(plugin).host.settings.journalPolicy = { ...incoming };
  await resolveKernelContext(plugin).host.saveSettings();
  if (resolveKernelContext(plugin).ui.settingTab && resolveKernelContext(plugin).host.app.setting?.activeTab === resolveKernelContext(plugin).ui.settingTab && resolveKernelContext(plugin).ui.settingTab.containerEl?.isConnected) {
    resolveKernelContext(plugin).ui.settingTab.display();
  }
}

export async function updateJournalPolicy(plugin, patch = {}) {
  const cur = resolveKernelContext(plugin).journal.getJournalPolicy();
  const next = normalizeJournalPolicy({
    ...DEFAULT_JOURNAL_POLICY,
    ...cur,
    ...patch,
    configured: patch.configured ?? true,
    updatedAt: Number(patch.updatedAt) || Date.now(),
  });
  resolveKernelContext(plugin).host.settings.journalPolicy = { ...next };
  if (next.configured && resolveKernelContext(plugin).host.settings.ui?.deferJournalSetupPrompt) {
    delete resolveKernelContext(plugin).host.settings.ui.deferJournalSetupPrompt;
  }
  await resolveKernelContext(plugin).host.saveSettings();
  await pushSpiralJournalPolicy(resolveKernelContext(plugin).host.app, next, { from: "agent-deck" });
  try { resolveKernelContext(plugin).host.app?.workspace?.trigger?.("shared:journal-policy-changed", { from: "agent-deck", policy: next }); } catch { /* ignore */ }
  return next;
}

export async function promptJournalPolicyIfNeeded(plugin, { day = "", targetPath = "", caller = "agent-deck", manualTrigger = false } = {}) {
  const ctx = resolveKernelContext(plugin);
  const policy = ctx.journal.getJournalPolicy();
  if (policy.configured && !manualTrigger) return { saved: true, policy };
  const dayStr = day || dayKeyToday(ctx.host.settings);
  const pathStr = targetPath || journalPath(ctx.host.app, ctx.host.settings, dayStr);
  if (!policy.configured && caller !== "settings" && !shouldAskBeforeCreatingJournal(ctx.host.app)) {
    const next = await ctx.journal.updateJournalPolicy({
      ...policy,
      mode: policy.mode || "auto",
      templateSource: policy.templateSource || "obsidian",
      aiPlacement: policy.aiPlacement || "bottom",
      configured: true,
    });
    showInteractiveNotice(
      t("已自动配置今日日记（{path}），后续 AI 记录会自动写入", { path: pathStr }),
      [{
        label: t("修改规则"),
        onClick: () => openSharedJournalSetupModal(plugin, { day: dayStr, targetPath: pathStr, caller: "notice", manualTrigger: true }),
      }],
      8000,
      (m, ms) => ctx.host.notice(m, ms),
    );
    return { saved: true, policy: next, autoConfigured: true };
  }
  // Auto-adopt plain non-Templater Obsidian daily templates instead of ambushing users.
  if (!policy.configured && caller !== "settings" && canAutoAdoptObsidianTemplate(ctx.host.app)) {
    const tplPath = detectObsidianDailyTemplate(ctx.host.app);
    const tplFile = tplPath ? resolveVaultTemplateFile(ctx.host.app, tplPath) : null;
    if (tplFile) {
      let raw = "";
      let readOk = false;
      try {
        raw = await ctx.host.app.vault.read(tplFile);
        readOk = typeof raw === "string";
      } catch {
        readOk = false;
      }
      if (readOk && canAutoAdoptObsidianTemplate(ctx.host.app, raw)) {
        const next = await ctx.journal.updateJournalPolicy({
          ...policy,
          mode: "auto",
          templateSource: "obsidian",
          aiPlacement: hasAiPlaceholder(raw) ? "placeholder" : (policy.aiPlacement || "bottom"),
          configured: true,
        });
        showInteractiveNotice(
          t("已沿用你的 Obsidian 日记模板（{path}）", { path: tplPath }),
          [{
            label: t("修改规则"),
            onClick: () => openSharedJournalSetupModal(plugin, { day: dayStr, targetPath: pathStr, caller: "notice", manualTrigger: true }),
          }],
          8000,
          (m, ms) => ctx.host.notice(m, ms),
        );
        return { saved: true, policy: next, autoConfigured: true, adoptedTemplate: tplPath };
      }
    }
  }
  return openSharedJournalSetupModal(plugin, {
    day: dayStr,
    targetPath: pathStr,
    caller,
    manualTrigger,
  });
}
