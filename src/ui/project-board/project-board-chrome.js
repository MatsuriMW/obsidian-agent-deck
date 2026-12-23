// Workbench chrome: sticky header, tabs, overflow menu, keyboard nav, toast, ruler section, jump-back & project sync.
import { Menu } from "obsidian";
import { truncate } from "../../constants.js";
import { t } from "../../i18n.js";
import { setLucide } from "../icons.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { normalizeProjectFolder, pathKey } from "../../infra/platform.js";
import {
  ALL_PROJECTS_ID,
  BOARD_COLUMN_IDS,
  MAX_PINNED_ITEMS,
  boardLayoutEquals,
  diffEscalations,
  groupRulerBars,
  normalizeBoardColumnOrder,
  normalizeProjectBoardLayout,
  reorderBoardColumns,
} from "../../project-attention-model.js";
import {
  flashRulerTarget,
  hasVisibleProjectTaskBoard,
  hideAttentionRuler,
  renderAttentionRuler,
  renderPinDock,
  runRulerJump,
} from "../project-attention-ruler.js";
import { batchDispatchBoardTasks, renderBoardBulkBar } from "./project-board-actions.js";
import { sidebarProjectKey } from "../../project-folders.js";
import { normalizeProjectRoot } from "../../host/session-paths.js";
import { openKeywordStatusMenu } from "../keyword/task-status.js";
import { enableMenuSafeTriangle } from "../ui-primitives.js";
import { patchAttr, patchClass, patchText, reconcileKeyed } from "../../core/ui-reactive.js";

export { hasVisibleProjectTaskBoard };

/**
 * Record source jump context and show a compact floating return bar on the opened note leaf.
 */
export function recordBoardJumpBack(plugin, { boardLeaf = null, targetLeaf = null, projectId = "", viewMode = "", cardKey = "", cardTitle = "" } = {}) {
  const ui = resolveKernelContext(plugin).ui;
  if (!ui) return;
  if (ui._jumpBackEl?.remove) {
    try { ui._jumpBackEl.remove(); } catch { /* ignore */ }
    ui._jumpBackEl = null;
  }
  ui._boardJumpBack = { boardLeaf, projectId, viewMode, cardKey, cardTitle };
  const container = targetLeaf?.view?.containerEl;
  if (!container || typeof container.createDiv !== "function") return;
  const bar = container.createDiv({ cls: "ad-ptb-jumpback" });
  const backBtn = bar.createEl("button", {
    cls: "ad-ptb-jumpback__btn",
    text: cardTitle ? t("← 返回看板：{title}", { title: truncate(cardTitle, 22) }) : t("← 返回项目看板"),
    attr: { type: "button" },
  });
  backBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    void jumpBackToBoard(plugin);
  });
  const closeBtn = bar.createEl("button", {
    cls: "ad-ptb-jumpback__close",
    text: "×",
    attr: { type: "button", title: t("关闭"), "aria-label": t("关闭") },
  });
  closeBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    bar.remove?.();
    if (ui._jumpBackEl === bar) ui._jumpBackEl = null;
  });
  ui._jumpBackEl = bar;
}

export async function jumpBackToBoard(plugin) {
  const ctx = resolveKernelContext(plugin);
  const info = ctx.ui?._boardJumpBack;
  const app = ctx.host?.app;
  if (!info || !app?.workspace) return false;
  if (ctx.ui?._jumpBackEl?.remove) {
    try { ctx.ui._jumpBackEl.remove(); } catch { /* ignore */ }
    ctx.ui._jumpBackEl = null;
  }
  const leaves = app.workspace.getLeavesOfType?.("agent-deck-project-task-board") || [];
  const leaf = (info.boardLeaf && leaves.includes(info.boardLeaf)) ? info.boardLeaf : leaves[0];
  if (leaf) {
    await app.workspace.revealLeaf?.(leaf);
    if (leaf.view && typeof leaf.view._jumpToCard === "function" && info.cardKey) {
      if (info.viewMode && leaf.view._viewMode !== info.viewMode && typeof leaf.view._setViewMode === "function") {
        leaf.view._setViewMode(info.viewMode);
      }
      leaf.view._jumpToCard(info.cardKey);
    }
    return true;
  }
  if (typeof ctx.ui?.openProjectTaskBoard === "function") {
    await ctx.ui.openProjectTaskBoard({ project: info.projectId || "", viewMode: info.viewMode || "board" });
    return true;
  }
  return false;
}

/**
 * Show a 4-second undo toast via ManagedTimers.
 */
export function showUndoToast(toastEl, timers, prevTimerId, { message, onUndo, durationMs = 4000 } = {}) {
  if (!toastEl) return null;
  if (prevTimerId) timers?.clear(prevTimerId);
  toastEl.empty();
  toastEl.createSpan({ cls: "ad-ptb-toast__msg", text: message || "" });
  if (typeof onUndo === "function") {
    const btn = toastEl.createEl("button", { cls: "ad-btn ad-btn--xs ad-ptb-toast__undo", text: t("撤回"), attr: { type: "button" } });
    btn.addEventListener("click", async () => {
      timers?.clear(nextId);
      toastEl.hidden = true;
      toastEl.empty?.();
      await onUndo();
    });
  }
  toastEl.hidden = false;
  const nextId = timers?.setTimeout(() => {
    if (toastEl) {
      toastEl.hidden = true;
      toastEl.empty?.();
    }
  }, durationMs);
  return nextId;
}

/**
 * Render draggable 6-view tab strip.
 */
export function buildBoardTabBar(tabBarEl, {
  order,
  getMeta,
  tabDragMime = "application/x-agent-deck-board-tab",
  onSelect,
  onReorder,
} = {}) {
  const btns = new Map();
  if (!tabBarEl) return btns;
  tabBarEl.empty();
  let draggingId = "";
  for (const id of order) {
    const meta = getMeta(id);
    const btn = tabBarEl.createEl("button", {
      cls: "ad-ptb-tab",
      attr: { type: "button", role: "tab", draggable: "true", "data-view-id": id },
    });
    btn._labelEl = btn.createSpan({ text: meta.label });
    btn._badgeEl = btn.createSpan({ cls: "ad-ptb-tab__badge" });
    btn._badgeEl.hidden = true;
    btn.addEventListener("click", () => onSelect?.(id));
    btn.addEventListener("dragstart", (e) => {
      draggingId = id;
      patchClass(btn, "is-dragging", true);
      e?.dataTransfer?.setData?.(tabDragMime, id);
    });
    btn.addEventListener("dragend", () => {
      draggingId = "";
      patchClass(btn, "is-dragging", false);
    });
    btn.addEventListener("dragover", (e) => {
      if (!draggingId || draggingId === id) return;
      e?.preventDefault?.();
      patchClass(btn, "is-drop-before", true);
    });
    btn.addEventListener("dragleave", () => patchClass(btn, "is-drop-before", false));
    btn.addEventListener("drop", (e) => {
      patchClass(btn, "is-drop-before", false);
      const src = draggingId;
      draggingId = "";
      if (!src || src === id) return;
      e?.preventDefault?.();
      onReorder?.(src, id);
    });
    btns.set(id, btn);
  }
  return btns;
}

/**
 * Open overflow menu for view-level secondary controls.
 */
export function openBoardOverflowMenu(event, {
  viewMode = "",
  onSelectEstimate,
  includeExternal = true,
  onToggleExternal,
  openReplyInbox,
  onResetManualOrder,
  onResetColumnOrder,
  hasProject = false,
  hasSavedLayout = false,
  onSaveProjectLayout,
  onRestoreProjectLayout,
  onClearProjectLayout,
} = {}) {
  const menu = new Menu();
  menu.setUseNativeMenu?.(false);
  enableMenuSafeTriangle(menu);
  if (typeof onSelectEstimate === "function") {
    menu.addItem((it) => it
      .setTitle(t("预估时间"))
      .setIcon("clock")
      .setChecked?.(viewMode === "estimate")
      .onClick(() => onSelectEstimate()));
    menu.addSeparator();
  }
  if (hasProject && typeof onSaveProjectLayout === "function") {
    menu.addItem((it) => it.setTitle(t("保存当前项目布局")).setIcon("bookmark-check").onClick(() => onSaveProjectLayout()));
    if (hasSavedLayout && typeof onRestoreProjectLayout === "function") {
      menu.addItem((it) => it.setTitle(t("恢复已保存的项目布局")).setIcon("history").onClick(() => onRestoreProjectLayout()));
    }
    if (hasSavedLayout && typeof onClearProjectLayout === "function") {
      menu.addItem((it) => it.setTitle(t("清除该项目已保存布局")).setIcon("trash-2").onClick(() => onClearProjectLayout()));
    }
    menu.addSeparator();
  }
  menu.addItem((it) => it
    .setTitle(t("含外部会话"))
    .setChecked?.(includeExternal)
    .onClick(() => onToggleExternal?.()));
  if (typeof openReplyInbox === "function") {
    menu.addItem((it) => it.setTitle(t("打开回复信箱")).setIcon("message-square-dot").onClick(() => openReplyInbox({ focus: true })));
  }
  if (typeof onResetColumnOrder === "function") {
    menu.addItem((it) => it.setTitle(t("重置看板列顺序")).setIcon("columns-3").onClick(() => onResetColumnOrder()));
  }
  menu.addItem((it) => it.setTitle(t("重置刻度尺手动排序")).setIcon("rotate-ccw").onClick(() => onResetManualOrder?.()));
  menu.showAtMouseEvent(event);
}

/** Resolve canonical persistence key for a project's saved board layout. */
export function resolveProjectLayoutKey(project) {
  if (!project) return "";
  if (project.isAll || project.id === ALL_PROJECTS_ID) return ALL_PROJECTS_ID;
  if (project.cwd) return sidebarProjectKey({ cwd: project.cwd, id: project.id, name: project.name });
  if (project.notePath) return `note:${project.notePath}`;
  return project.id ? `id:${project.id}` : "";
}

/** Look up a project's saved board layout with legacy id fallback. */
export function findSavedProjectLayout(pb, project) {
  const layouts = pb?.projectLayouts;
  if (!layouts || !project) return null;
  const key = resolveProjectLayoutKey(project);
  if (key && layouts[key]) return normalizeProjectBoardLayout(layouts[key], pb);
  if (project.id && layouts[`id:${project.id}`]) return normalizeProjectBoardLayout(layouts[`id:${project.id}`], pb);
  if (project.id && layouts[project.id]) return normalizeProjectBoardLayout(layouts[project.id], pb);
  return null;
}

/** Capture current active board layout state for saving on the current project. */
export function captureBoardLayout(board, pb) {
  const eff = typeof board._effectiveLayout === "function" ? board._effectiveLayout(pb) : pb;
  return normalizeProjectBoardLayout({
    viewMode: board._viewMode,
    columnOrder: eff.columnOrder,
    tabOrder: eff.tabOrder,
    altitude: eff.altitude,
    timelineOrder: board._timelineOrder || eff.timelineOrder || pb.timelineOrder,
    focusSplitRatio: board._focusSplitRatio,
    includeExternal: board._includeExternal,
    sourceFilter: board._sourceFilter,
    agentFilter: board._agentFilter,
    savedAt: Date.now(),
  }, pb);
}

/** Apply a layout snapshot to live board controls & state without persisting global defaults. */
export function applyBoardLayoutState(board, layout, { preserveViewMode = false } = {}) {
  const norm = normalizeProjectBoardLayout(layout);
  if (!preserveViewMode) board._viewMode = norm.viewMode;
  board._timelineOrder = norm.timelineOrder;
  board._focusSplitRatio = norm.focusSplitRatio;
  board._includeExternal = norm.includeExternal;
  if (board._extToggleEl) board._extToggleEl.checked = norm.includeExternal;
  board._sourceFilter = norm.sourceFilter;
  if (board._sourceFilterEl) board._sourceFilterEl.value = norm.sourceFilter;
  board._agentFilter = norm.agentFilter;
  applyBoardColumnOrder(board, norm.columnOrder);
  board._rebuildTabBar?.();
  board._boardModeBtn = board._tabBtns?.get?.("board");
  board._listModeBtn = board._tabBtns?.get?.("list");
}

/** Sync header layout save button visibility & saved/dirty indicator. */
export function syncProjectLayoutButton(board, project, pb) {
  const btn = board._saveLayoutBtn;
  if (!btn) return;
  btn.hidden = !project;
  if (!project) return;
  const saved = findSavedProjectLayout(pb, project);
  const current = captureBoardLayout(board, pb);
  const isDirty = Boolean(saved && !boardLayoutEquals(saved, current));
  patchClass(btn, "is-saved", Boolean(saved));
  patchClass(btn, "is-dirty", isDirty);
  const tip = saved
    ? (isDirty ? t("保存当前项目布局（有未保存调整）") : t("已保存当前项目布局（点击覆盖）"))
    : t("保存当前项目布局");
  patchAttr(btn, "title", tip);
  patchAttr(btn, "aria-label", tip);
}

/** Sync busy state on both header and focus refresh buttons. */
export function syncBoardRefreshBusyUI(board, busy) {
  for (const [btn, icon] of [
    [board._refreshStatusBtn, board._refreshStatusIcon],
    [board._focusRefreshBtn, board._focusRefreshIcon],
  ]) {
    if (!btn) continue;
    btn.disabled = Boolean(busy);
    patchClass(btn, "is-busy", Boolean(busy));
    if (icon) patchClass(icon, "ad-spin", Boolean(busy));
  }
}

/** Build a full board render signature so no-op refreshes skip DOM rewrites. */
export function computeBoardRenderSig(board, snapshot, pb) {
  const eff = typeof board._effectiveLayout === "function" ? board._effectiveLayout(pb) : pb;
  const tasks = snapshot?.tasks || [];
  const ext = snapshot?.externalSessions || [];
  const logs = snapshot?.logNotes || [];
  return JSON.stringify([
    snapshot?.project?.id || "",
    snapshot?.project?.notePath || "",
    snapshot?.project?.name || "",
    (snapshot?.projects || []).map((p) => `${p.id}:${p.name}:${p.notePath || ""}`),
    snapshot?.unreadable || 0,
    tasks.map((x) => `${x.key}|${x.column}|${x.kw}|${x.title}|${x.runtimeState}|${x.runtimeLabel}|${x.excerpt}|${(x.recordLines || []).length}|${x.rounds}|${x.tokens}|${x.hasPendingQuestion ? 1 : 0}|${x.pendingQuestion || ""}|${x.priority || ""}|${x.estimateMinutes || 0}|${x.conflict ? 1 : 0}`),
    ext.map((x) => `${x.key}|${x.column}|${x.runtimeState}|${x.runtimeLabel}|${x.title}|${x.excerpt || ""}|${x.rounds || 0}`),
    logs.map((l) => `${l.path}|${l.title}`),
    board._viewMode, board._focusKey, [...(board._focusStack || [])],
    [...(board._focusExpandedSteps || [])], [...(board._focusExpandedSubtasks || [])],
    board._timelineOrder, board._timelineFilter, board._selectedStepId, board._focusSplitRatio,
    board._agentFilter, board._sourceFilter, board._searchQuery || "", board._includeExternal, board._doneLimit,
    board._selectedBarKey, board._focusedCardKey, board._refreshingStatus,
    [...(board._selectedKeys || [])], [...(board._expanded || [])], [...(board._manualCollapsed || [])],
    [...(board._inPlaceExpanded || [])], [...(board._saving || [])], [...(board._replySaving || [])],
    [...(board._agentsSettledOpen || [])],
    [...(board._taskErrors?.entries?.() || [])],
    [...(board._replyDrafts?.entries?.() || [])],
    [...(board._cardAltitude?.entries?.() || [])],
    (board._sessionDecided || []).length,
    eff.columnOrder, eff.tabOrder, eff.altitude, eff.timelineOrder,
    Boolean(pb?.altitudeDock?.collapsed), pb?.pinnedTasks || [], pb?.manualOrder || {}, pb?.cardMeta || {},
    Boolean(findSavedProjectLayout(pb, snapshot?.project)),
  ]);
}

/** Sync active project's saved layout when switching projects. Returns true if `includeExternal` changed. */
export function syncBoardProjectLayout(board, project, pb) {
  const nextKey = resolveProjectLayoutKey(project);
  if (nextKey === board._activeLayoutProjectKey) {
    board._explicitViewMode = false;
    return false;
  }
  const prevExt = board._includeExternal;
  const hadOverride = Boolean(board._projectLayoutOverride);
  board._activeLayoutProjectKey = nextKey;
  const saved = findSavedProjectLayout(pb, project);
  if (saved) {
    board._projectLayoutOverride = { ...saved };
    applyBoardLayoutState(board, saved, { preserveViewMode: board._explicitViewMode });
  } else {
    board._projectLayoutOverride = null;
    if (hadOverride) {
      board._sourceFilter = "all";
      if (board._sourceFilterEl) board._sourceFilterEl.value = "all";
      board._agentFilter = "all";
      board._includeExternal = true;
      if (board._extToggleEl) board._extToggleEl.checked = true;
      board._focusSplitRatio = 50;
      if (!board._explicitViewMode) board._viewMode = pb.lastViewMode || "board";
    }
    applyBoardColumnOrder(board, pb.columnOrder);
    board._timelineOrder = "";
    board._rebuildTabBar?.();
    board._boardModeBtn = board._tabBtns?.get?.("board");
    board._listModeBtn = board._tabBtns?.get?.("list");
  }
  board._explicitViewMode = false;
  board._lastRenderSig = "";
  return board._includeExternal !== prevExt;
}

/** Save current board layout under the active project key. */
export function saveBoardProjectLayout(board) {
  const project = board._lastSnapshot?.project;
  const key = resolveProjectLayoutKey(project);
  if (!key) return;
  const pb = board._boardSettings();
  const captured = captureBoardLayout(board, pb);
  board._projectLayoutOverride = { ...captured };
  board._lastRenderSig = "";
  board._mutateBoardSettings((s) => {
    s.projectLayouts = { ...(s.projectLayouts || {}), [key]: captured };
  }, { rerender: true });
  board._showUndoToast?.(t("已保存项目「{name}」的布局", { name: project.name || key }));
}

/** Restore the active project's saved layout snapshot. */
export function restoreBoardProjectLayout(board) {
  const project = board._lastSnapshot?.project;
  const pb = board._boardSettings();
  const saved = findSavedProjectLayout(pb, project);
  if (!saved) return;
  board._projectLayoutOverride = { ...saved };
  board._lastRenderSig = "";
  applyBoardLayoutState(board, saved, { preserveViewMode: false });
  syncProjectLayoutButton(board, project, pb);
  void board.refresh();
  board._showUndoToast?.(t("已恢复项目布局"));
}

/** Clear the active project's saved layout and revert to global defaults. */
export function clearBoardProjectLayout(board) {
  const project = board._lastSnapshot?.project;
  const key = resolveProjectLayoutKey(project);
  if (!key) return;
  const prevExt = board._includeExternal;
  board._projectLayoutOverride = null;
  board._lastRenderSig = "";
  board._mutateBoardSettings((s) => {
    const next = { ...(s.projectLayouts || {}) };
    delete next[key];
    if (project?.id) {
      delete next[`id:${project.id}`];
      delete next[project.id];
    }
    s.projectLayouts = next;
  });
  const pb = board._boardSettings();
  board._sourceFilter = "all";
  if (board._sourceFilterEl) board._sourceFilterEl.value = "all";
  board._agentFilter = "all";
  board._includeExternal = true;
  if (board._extToggleEl) board._extToggleEl.checked = true;
  board._focusSplitRatio = 50;
  applyBoardColumnOrder(board, pb.columnOrder);
  board._timelineOrder = "";
  board._rebuildTabBar?.();
  board._boardModeBtn = board._tabBtns?.get?.("board");
  board._listModeBtn = board._tabBtns?.get?.("list");
  syncProjectLayoutButton(board, project, pb);
  if (board._includeExternal !== prevExt) void board.refresh();
  else if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot, { force: true });
  board._showUndoToast?.(t("已清除项目已保存布局"));
}

/** Rebuild the draggable primary view tab bar from effective layout order. */
export function rebuildBoardTabBar(board) {
  board._tabBtns = buildBoardTabBar(board._tabBarEl, {
    order: board._effectiveLayout().tabOrder,
    getMeta: getBoardViewTabMeta,
    onSelect: (id) => board._setViewMode(id),
    onReorder: (src, target) => {
      const applyTabMove = (list) => {
        const next = list.filter((x) => x !== src);
        next.splice(next.indexOf(target), 0, src);
        return next;
      };
      if (board._projectLayoutOverride) {
        board._projectLayoutOverride.tabOrder = applyTabMove(board._projectLayoutOverride.tabOrder || board._boardSettings().tabOrder);
      } else {
        board._mutateBoardSettings((pb) => { pb.tabOrder = applyTabMove(pb.tabOrder); });
      }
      board._lastRenderSig = "";
      rebuildBoardTabBar(board);
      board._boardModeBtn = board._tabBtns.get("board");
      board._listModeBtn = board._tabBtns.get("list");
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot, { force: true });
    },
  });
}

/** Open the board overflow menu with project-level layout controls. */
export function openBoardOverflowForBoard(board, event) {
  const project = board._lastSnapshot?.project;
  openBoardOverflowMenu(event, {
    viewMode: board._viewMode,
    onSelectEstimate: () => board._setViewMode("estimate"),
    includeExternal: board._includeExternal,
    onToggleExternal: () => {
      board._includeExternal = !board._includeExternal;
      if (board._extToggleEl) board._extToggleEl.checked = board._includeExternal;
      void board.refresh();
    },
    openReplyInbox: resolveKernelContext(board.plugin).delegation?.openReplyInbox,
    hasProject: Boolean(project),
    hasSavedLayout: Boolean(findSavedProjectLayout(board._boardSettings(), project)),
    onSaveProjectLayout: () => board._saveProjectLayout(),
    onRestoreProjectLayout: () => board._restoreProjectLayout(),
    onClearProjectLayout: () => board._clearProjectLayout(),
    onResetColumnOrder: () => {
      board._frozenOrder = null;
      board._lastRenderSig = "";
      if (board._projectLayoutOverride) {
        board._projectLayoutOverride.columnOrder = [...BOARD_COLUMN_IDS];
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot, { force: true });
      } else {
        board._mutateBoardSettings((pb) => { pb.columnOrder = [...BOARD_COLUMN_IDS]; }, { rerender: true });
      }
    },
    onResetManualOrder: () => {
      board._frozenOrder = null;
      board._lastRenderSig = "";
      board._mutateBoardSettings((pb) => { pb.manualOrder = {}; }, { rerender: true });
    },
  });
}

/** Reorder board columns in either active project layout override or global settings. */
export function reorderBoardColumnsForBoard(board, sourceId, targetId, after = false) {
  const next = reorderBoardColumns(board._effectiveLayout().columnOrder, sourceId, targetId, after);
  board._frozenOrder = null;
  board._lastRenderSig = "";
  if (board._projectLayoutOverride) {
    board._projectLayoutOverride.columnOrder = next;
    if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot, { force: true });
  } else {
    board._mutateBoardSettings((pb) => { pb.columnOrder = next; }, { rerender: true });
  }
}

/** Reconcile the header project switcher `<select>` options and active selection. */
export function renderBoardProjectOptions(board, projects, project) {
  if (board._embedded) {
    if (project) board._selection = { project: project.id, cwd: project.cwd, notePath: project.notePath };
    return;
  }
  const entries = [
    { id: "", name: t("选择项目") },
    ...(projects.length ? [{ id: ALL_PROJECTS_ID, name: t("全部项目") }] : []),
    ...projects,
  ];
  reconcileKeyed(board._projectEl, entries, {
    keyOf: (entry) => entry.id,
    create: (entry) => board._projectEl.createEl("option", { text: entry.name, value: entry.id }),
    update: (option, entry) => patchText(option, entry.name),
  });
  board._projectEl.value = project?.id || "";
  if (project) {
    board._selection = { project: project.id, cwd: project.cwd, notePath: project.notePath };
  }
}

/** Refresh live agent session status (desktop) and force-refresh the board task snapshot. */
export async function runBoardStatusRefresh(board) {
  if (!board || board._closed || board._refreshingStatus) return false;
  board._refreshingStatus = true;
  syncBoardRefreshBusyUI(board, true);
  try {
    board._frozenOrder = null;
    board._boardSnapshotCache?.clear?.();
    board._lastRenderSig = "";
    board._index?.invalidate?.();
    const ctx = resolveKernelContext(board.plugin);
    if (!ctx.host?.isMobile) {
      if (typeof ctx.tracking?.refreshExternalState === "function") {
        await Promise.resolve(ctx.tracking.refreshExternalState()).catch(() => {});
      }
      if (ctx.tracking?._scanning || ctx.tracking?._manualRescan) {
        if (ctx.tracking?._scanDone) await Promise.resolve(ctx.tracking._scanDone).catch(() => {});
      } else if (typeof ctx.tracking?.rescanAndLog === "function") {
        await Promise.resolve(ctx.tracking.rescanAndLog()).catch(() => {});
      } else if (typeof ctx.tracking?.scanNow === "function") {
        await Promise.resolve(ctx.tracking.scanNow(true, { manual: true })).catch(() => {});
      }
    }
    if (!board._closed) {
      board._index?.invalidate?.();
      await board.refresh({ force: true });
      board._showUndoToast?.(t("状态已刷新"));
    }
    return true;
  } finally {
    board._refreshingStatus = false;
    syncBoardRefreshBusyUI(board, false);
  }
}

/**
 * Bind keyboard navigation (`1/2/3`, `ArrowUp/ArrowDown`, `Enter`, `Escape`) on the board root.
 */
export function bindBoardKeyboard(rootEl, handlers) {
  if (!rootEl) return () => {};
  if (rootEl.tabIndex == null || rootEl.tabIndex < 0) rootEl.tabIndex = -1;
  const onKeyDown = (e) => {
    if (!e || e.isComposing || e.metaKey || e.ctrlKey || e.altKey) return;
    const tag = String(e.target?.tagName || "").toUpperCase();
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || e.target?.isContentEditable) return;
    if (e.key === "1" || e.key === "2" || e.key === "3") {
      e.preventDefault?.();
      handlers?.onSetAltitude?.(Number(e.key) - 1);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault?.();
      handlers?.onMoveSelection?.(e.key === "ArrowDown" ? 1 : -1);
    } else if (e.key === "Enter") {
      if (handlers?.onFocusSelected?.()) e.preventDefault?.();
    } else if (e.key === "Escape") {
      if (handlers?.onEscape?.()) e.preventDefault?.();
    }
  };
  rootEl.addEventListener("keydown", onKeyDown);
  return () => rootEl.removeEventListener?.("keydown", onKeyDown);
}

function findSidebarSessionEl(plugin, { agent = "", sid = "" } = {}) {
  if (!sid) return null;
  for (const view of resolveKernelContext(plugin).ui?.views || []) {
    const slots = view?._shell?.projectsSlots || view?.projectsSlots;
    for (const cardEl of slots?.cardEls?.values?.() || []) {
      const children = Array.from(cardEl?._body?.children || []);
      const sessEl = children.find((el) => el?.dataset?.sid === sid
        && (!agent || !el.dataset?.agent || el.dataset.agent === agent));
      if (sessEl) return { sessEl, siblings: children };
    }
  }
  return null;
}

function ensureDoneVisible(board, snap, key) {
  const doneItems = board._filteredItems(snap)
    .filter((it) => it.column === "done")
    .sort((a, b) => (Number(b.sortTs) || 0) - (Number(a.sortTs) || 0));
  const idx = doneItems.findIndex((it) => it.key === key);
  if (idx >= board._doneLimit) {
    board._doneLimit = Math.max(board._doneLimit, idx + 12);
  }
}

/**
 * Jump from an Attention Ruler bar or Pin Dock chip to its matching card/list/conversation.
 */
export function jumpBoardToKey(board, key) {
  const snap = board?._lastSnapshot;
  if (!snap || !key) return false;
  const target = [...(snap.tasks || []), ...(snap.externalSessions || [])].find((it) => it.key === key) || null;
  board._selectedBarKey = key;
  board._focusedCardKey = key;
  if (board._focusKey) {
    board._focusKey = "";
    board._focusStack = [];
  }

  return runRulerJump([
    () => {
      if (board._viewMode === "agents" && target) {
        board._agentsSettledOpen?.add?.(target.agent || "__unassigned__");
      } else if ((board._viewMode === "list" || board._viewMode === "board") && target?.column === "done") {
        ensureDoneVisible(board, snap, key);
      }
      board._renderSnapshot(snap);
      const card = board._cardEls?.get(key);
      return flashRulerTarget(card, {
        block: "start",
        inline: board._viewMode === "board" ? "center" : "nearest",
        siblings: board._cardEls?.values?.(),
      });
    },
    () => {
      if (!board._filteredItems(snap).some((it) => it.key === key)) {
        if (target?.kind === "session" && !board._includeExternal) board._includeExternal = true;
        if (board._agentFilter !== "all" && target && target.agent !== board._agentFilter) board._agentFilter = "all";
        if (board._sourceFilter !== "all" && target) {
          const src = target.kind === "session" ? "session" : (target.sourceType || "journal");
          if (src !== board._sourceFilter) {
            board._sourceFilter = "all";
            if (board._sourceFilterEl) board._sourceFilterEl.value = "all";
          }
        }
      }
      board._viewMode = "list";
      board._frozenOrder = null;
      board._pushNavSnapshot?.();
      if (target?.column === "done") ensureDoneVisible(board, snap, key);
      board._renderSnapshot(snap);
      const card = board._cardEls?.get(key);
      return flashRulerTarget(card, {
        block: "start",
        inline: "nearest",
        siblings: board._cardEls?.values?.(),
      });
    },
    () => {
      const sid = target?.sid || target?.session?.sid || target?.sids?.[0] || "";
      const agent = target?.agent || target?.session?.agent || "";
      const found = findSidebarSessionEl(board.plugin, { agent, sid });
      return found ? flashRulerTarget(found.sessEl, { block: "start", siblings: found.siblings }) : false;
    },
    () => {
      if (target?.session) {
        resolveKernelContext(board.plugin).delegation?.openConversation?.(target.session);
        return true;
      }
      if (target?.sourcePath && typeof board._openSource === "function") {
        void board._openSource({ _task: target });
        return true;
      }
      return false;
    },
  ]);
}

/**
 * Render the project or cross-project asymmetric attention ruler and Pin Dock.
 */
export function renderBoardRulerSection(board, project, itemsScoped, profilesByKey, pb) {
  const activeView = board._focusKey ? "focus" : board._viewMode;
  if (!project || activeView === "focus") {
    hideAttentionRuler(board._rulerWrap);
    if (board._pinDockWrap && !project) board._pinDockWrap.hidden = true;
    if (!project && board._stepRulerEl) board._stepRulerEl.hidden = true;
    return;
  }
  if (board._stepRulerEl) board._stepRulerEl.hidden = true;

  let rulerItems = itemsScoped;
  let groupBy = "lifecycle";
  if (activeView === "board" || activeView === "list") {
    groupBy = "columns";
  } else if (activeView === "decision") {
    rulerItems = itemsScoped.filter((it) => profilesByKey.get(it.key)?.segment === "attention");
    groupBy = "single";
  } else if (activeView === "progress") {
    rulerItems = itemsScoped.filter((it) => it.column === "doing");
    groupBy = "single";
  } else if (activeView === "publish") {
    rulerItems = itemsScoped.filter((it) => it.column === "todo");
    groupBy = "single";
  }

  const profiles = rulerItems.map((it) => profilesByKey.get(it.key)).filter(Boolean);
  const { escalating, nextHeights } = diffEscalations(board._barHeights, profiles);
  board._barHeights = nextHeights;

  const colSig = groupBy === "columns" ? `|${(pb.columnOrder || []).join(",")}` : "";
  const freezeKey = `${project.id}|${activeView}|${board._agentFilter}${colSig}`;
  if (board._frozenViewKey !== freezeKey) {
    board._frozenOrder = null;
    board._frozenViewKey = freezeKey;
  }
  const groups = groupRulerBars(profiles, {
    manualOrder: pb.manualOrder || {},
    frozenOrder: (activeView === "list" || activeView === "decision") ? board._frozenOrder : null,
    groupBy,
    columnOrder: pb.columnOrder,
  });
  if ((activeView === "list" || activeView === "decision") && !board._frozenOrder && groups.length) {
    board._frozenOrder = groups.flatMap((g) => g.bars.map((b) => b.key));
  }

  const itemByKey = new Map(itemsScoped.map((it) => [it.key, it]));
  const isAll = Boolean(project?.isAll);
  renderAttentionRuler(board._rulerWrap, {
    groups,
    selectedKey: board._selectedBarKey,
    escalating,
  }, {
    describeProject: isAll ? (bar) => bar.projectName || "" : () => "",
    describeMeta: () => "",
    onSelect: (bar) => board._jumpToCard(bar.key),
    onReorder: (groupKey, sourceKey, targetKey, after) => {
      const grp = groups.find((g) => g.key === groupKey);
      if (!grp) return;
      const ids = grp.bars.map((b) => b.key).filter((k) => k !== sourceKey);
      ids.splice(ids.indexOf(targetKey) + Number(after), 0, sourceKey);
      board._frozenOrder = null;
      board._mutateBoardSettings((s) => { s.manualOrder[groupKey] = ids; }, { rerender: true });
    },
    onContextMenu: (bar, event) => {
      const task = itemByKey.get(bar.key);
      if (!task) return;
      const menu = new Menu();
      menu.setUseNativeMenu?.(false);
      enableMenuSafeTriangle(menu);
      const isPinned = (pb.pinnedTasks || []).includes(task.key);
      menu.addItem((it) => it.setTitle(isPinned ? t("取消置顶") : t("置顶到快捷槽")).setIcon(isPinned ? "pin-off" : "pin").onClick(() => {
        board._mutateBoardSettings((s) => {
          s.pinnedTasks = isPinned ? s.pinnedTasks.filter((k) => k !== task.key) : [task.key, ...s.pinnedTasks].slice(0, MAX_PINNED_ITEMS);
        }, { rerender: true });
      }));
      menu.addItem((it) => it.setTitle(t("专注批阅")).setIcon("panel-right-open").onClick(() => {
        board._focusKey = task.key;
        board._pushNavSnapshot();
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      }));
      if (task.kind !== "session") {
        menu.addItem((it) => it.setTitle(t("标记为 DONE")).setIcon("check").onClick(() => {
          const card = board._cardEls.get(task.key);
          if (card) void board._commitStatus(card, "DONE", { undoable: true });
        }));
        menu.addItem((it) => it.setTitle(t("打开来源笔记")).setIcon("file-text").onClick(() => void board._index.openSource(task)));
      }
      menu.showAtMouseEvent(event);
    },
  });

  const pinnedItems = (pb.pinnedTasks || [])
    .map((k) => itemByKey.get(k))
    .filter(Boolean)
    .map((it) => {
      const prof = profilesByKey.get(it.key);
      return {
        key: it.key,
        title: prof?.title || it.title,
        tone: prof?.tone || "todo",
        colorTone: prof?.colorTone || prof?.tone || "todo",
        badge: prof?.segment === "attention" ? "●" : "",
      };
    });
  renderPinDock(board._pinDockWrap, pinnedItems, {
    onSelect: (item) => board._jumpToCard(item.key),
    onUnpin: (item) => board._mutateBoardSettings((s) => {
      s.pinnedTasks = s.pinnedTasks.filter((k) => k !== item.key);
    }, { rerender: true }),
  });
}

export function renderBoardLogsStrip(logsEl, app, logNotes = [], show = false) {
  if (!logsEl) return;
  logsEl.empty();
  if (show && logNotes.length) {
    logsEl.createSpan({ cls: "ad-project-task-board__logs-label", text: t("项目日志 ({n})", { n: logNotes.length }) });
    for (const note of logNotes) {
      const btn = logsEl.createEl("button", {
        cls: "ad-project-task-board__logchip",
        text: note.title || note.path,
        attr: { type: "button", title: note.path },
      });
      btn.addEventListener("click", () => app?.workspace?.openLinkText?.(note.path, "", false));
    }
    logsEl.hidden = false;
  } else {
    logsEl.hidden = true;
  }
}

function boardProjectSig(p) {
  if (!p) return "";
  return `${p.key || ""}|${p.id || ""}|${p.name || ""}|${p.cwd || ""}|${p.notePath || ""}`;
}

export function syncSidebarProjectHighlight(plugin, project, { boardVisible } = {}) {
  const ctx = resolveKernelContext(plugin);
  const ui = ctx.ui;
  if (!ui) return;
  const activeKey = project && !project.isAll
    ? sidebarProjectKey({ cwd: project.cwd || "", id: project.id, name: project.name })
    : "";
  const next = project && !project.isAll
    ? {
      id: project.id,
      name: project.name,
      cwd: project.cwd || "",
      notePath: project.notePath || "",
      key: activeKey,
    }
    : null;
  const nextVisible = typeof boardVisible === "boolean"
    ? boardVisible
    : Boolean(project || hasVisibleProjectTaskBoard(plugin?.app));
  const changed = boardProjectSig(ui.activeBoardProject) !== boardProjectSig(next)
    || Boolean(ui.boardVisible) !== nextVisible;
  ui.activeBoardProject = next;
  ui.boardVisible = nextVisible;
  for (const view of ui.views || []) {
    const els = view?._shell?.projectsSlots?.cardEls || view?.projectsSlots?.cardEls;
    if (els) {
      for (const [key, cardEl] of els.entries()) {
        cardEl?.classList?.toggle?.("is-board-linked", Boolean(activeKey && key === activeKey));
      }
    }
    if (changed) view.render?.();
  }
}

function rootPathKey(dir = "") {
  const norm = normalizeProjectFolder(dir);
  return norm ? pathKey(normalizeProjectRoot(norm) || norm) : "";
}

export function resolveBoardProjectSelection(projects, { project = "", cwd = "", notePath = "" } = {}) {
  if (project === ALL_PROJECTS_ID) return { id: ALL_PROJECTS_ID, name: t("全部项目"), isAll: true, notePath: "", cwd: "" };
  const exact = projects.find((entry) => project && entry.id === project);
  if (exact) return exact;
  const uniqueMatch = (predicate) => {
    const matches = projects.filter(predicate);
    return matches.length === 1 ? matches[0] : null;
  };
  const wantRoot = rootPathKey(cwd);
  return uniqueMatch((entry) => project && entry.name === project)
    || uniqueMatch((entry) => notePath && (entry.notePath === notePath || entry.notePaths?.includes(notePath)))
    || uniqueMatch((entry) => wantRoot && rootPathKey(entry.cwd) === wantRoot);
}

export function getBoardColumns(order = BOARD_COLUMN_IDS) {
  const labels = {
    todo: t("待办"),
    doing: t("进行中"),
    review: t("待确认"),
    done: t("已完成"),
    paused: t("暂停 / 异常"),
  };
  return normalizeBoardColumnOrder(order).map((id) => ({ id, label: labels[id] || id }));
}

export function applyBoardColumnOrder(board, order = BOARD_COLUMN_IDS) {
  const norm = normalizeBoardColumnOrder(order);
  const sig = norm.join(",");
  if (board._appliedColumnOrder === sig) return;
  board._appliedColumnOrder = sig;
  for (const [host, map] of [[board._columnsEl, board._columns], [board._listEl, board._listGroups]]) {
    const entries = norm.map((id) => [id, map?.get(id)]).filter(([, g]) => Boolean(g));
    map?.clear();
    for (const [id, g] of entries) {
      map.set(id, g);
      if (g.el) host?.appendChild?.(g.el);
    }
  }
}

export function getBoardViewTabMeta(id) {
  switch (id) {
    case "decision": return { id, label: t("待决策") };
    case "progress": return { id, label: t("进行中") };
    case "board": return { id, label: t("看板") };
    case "list": return { id, label: t("全部") };
    case "publish": return { id, label: t("待派发") };
    case "agents": return { id, label: t("智能体") };
    case "estimate": return { id, label: t("预估时间") };
    default: return { id: "board", label: t("看板") };
  }
}

export function syncBoardSnapshotMetaAndBulk(board, { project, logNotes, itemsAll, profilesByKey, pb }) {
  const isAll = Boolean(project?.isAll);
  renderBoardLogsStrip(board._logsEl, board.app, logNotes, Boolean(project && !isAll));
  if (board._addTodoEl) {
    const canAdd = typeof board._index?.addTodo === "function";
    const writableProj = project ? board._resolveWritableProject() : null;
    const addPlaceholder = writableProj
      ? (isAll
        ? (writableProj.notePath
          ? t("添加 TODO 到「{name}」项目笔记（回车）…", { name: writableProj.name })
          : t("添加 TODO 到「{name}」（未绑定项目笔记，回车选择）…", { name: writableProj.name }))
        : (writableProj.notePath
          ? t("添加 TODO 到项目笔记（回车）…")
          : t("添加 TODO 到项目笔记（未绑定，回车选择）…")))
      : t("添加 TODO 到项目笔记（回车）…");
    board._addTodoEl.hidden = !canAdd;
    board._addTodoEl.disabled = !canAdd || !writableProj;
    board._addTodoEl.placeholder = addPlaceholder;
    if (board._addTodoEl.getAttribute?.("aria-label") !== addPlaceholder) {
      board._addTodoEl.setAttribute?.("aria-label", addPlaceholder);
    }
  }
  const byKey = new Map(itemsAll.map((it) => [it.key, it]));
  const selectedTasks = [...board._selectedKeys].map((k) => byKey.get(k)).filter(Boolean);
  renderBoardBulkBar(board._bulkBarEl, selectedTasks, {
    onBatchDispatch: (noteTasks) => void batchDispatchBoardTasks(board.plugin, noteTasks),
    onBatchStatus: (noteTasks, event) => openKeywordStatusMenu(board.plugin, {
      event,
      onChoose: async (kw) => {
        if (!kw) return;
        for (const t0 of noteTasks) await board._index.setStatus(t0, kw);
        if (!board._closed) await board.refresh();
      },
    }),
    onPinSelected: (tasks) => board._mutateBoardSettings((s) => {
      s.pinnedTasks = [...new Set([...tasks.map((x) => x.key), ...s.pinnedTasks])].slice(0, MAX_PINNED_ITEMS);
    }, { rerender: true }),
    onClear: () => {
      board._selectedKeys.clear();
      board._selectedBarKey = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
  });
  void profilesByKey;
  void pb;
}

/**
 * Render Row 1 of the Project Task Board sticky bar: left-anchored nav + fixed-width project switcher,
 * right-aligned project context ghost buttons + divider + utility icons.
 */
export function buildBoardHeader(board, sticky, { donePageSize = 30 } = {}) {
  const head = sticky.createDiv({ cls: "ad-project-task-board__head" });
  const lead = head.createDiv({ cls: "ad-ptb-head__lead" });
  const navGroup = lead.createDiv({ cls: "ad-ptb-navhist", attr: { role: "group", "aria-label": t("历史导航") } });
  board._navBackBtn = navGroup.createEl("button", { cls: "ad-iconbtn ad-iconbtn--xs", attr: { type: "button", title: t("后退"), "aria-label": t("后退") } });
  setLucide(board._navBackBtn.createSpan({ cls: "ad-iconbtn__icon" }), "chevron-left");
  board._navBackBtn.addEventListener("click", () => void board._stepNav(-1));
  board._navFwdBtn = navGroup.createEl("button", { cls: "ad-iconbtn ad-iconbtn--xs", attr: { type: "button", title: t("前进"), "aria-label": t("前进") } });
  setLucide(board._navFwdBtn.createSpan({ cls: "ad-iconbtn__icon" }), "chevron-right");
  board._navFwdBtn.addEventListener("click", () => void board._stepNav(1));

  const picker = lead.createEl("label", { cls: "ad-select-shell ad-project-task-board__picker" });
  picker.hidden = board._embedded;
  setLucide(picker.createSpan({ cls: "ad-select-shell__ico", attr: { "aria-hidden": "true" } }), "folder");
  board._projectEl = picker.createEl("select", { cls: "ad-select ad-select-shell__input", attr: { "aria-label": t("选择项目") } });
  board._projectEl.addEventListener("change", () => {
    board._selection = { project: board._projectEl.value };
    board._focusKey = "";
    board._focusStack = [];
    board._focusExpandedSteps?.clear?.();
    board._focusExpandedSubtasks?.clear?.();
    board._frozenOrder = null;
    board._doneLimit = donePageSize;
    if (!board._embedded) board._mutateBoardSettings((pb) => { pb.lastProject = board._projectEl.value || ""; });
    board._pushNavSnapshot();
    board.app?.workspace?.requestSaveLayout?.();
    void board.refresh();
  });

  board._newProjectBtn = lead.createEl("button", {
    cls: "ad-iconbtn ad-iconbtn--xs",
    attr: { type: "button", title: t("新建项目"), "aria-label": t("新建项目") },
  });
  board._newProjectBtn.hidden = board._embedded;
  setLucide(board._newProjectBtn.createSpan({ cls: "ad-iconbtn__icon" }), "folder-plus");
  board._newProjectBtn.addEventListener("click", () => board._openCreateProjectModal?.());

  const controls = head.createDiv({ cls: "ad-project-task-board__controls" });
  const actGroup = controls.createDiv({ cls: "ad-ptb-head__actions" });
  const makeHeadBtn = (icon, labelText, titleText = labelText) => {
    const btn = actGroup.createEl("button", { cls: "ad-toolbtn", attr: { type: "button", title: titleText } });
    setLucide(btn.createSpan({ cls: "ad-toolbtn__ico", attr: { "aria-hidden": "true" } }), icon);
    btn.createSpan({ cls: "ad-toolbtn__lbl", text: labelText });
    return btn;
  };

  board._metaBtn = makeHeadBtn("file-code", t("项目规则"), t("项目规则（AGENTS.md / CLAUDE.md）与参考资料"));
  board._metaBtn.hidden = true;
  board._metaBtn.addEventListener("click", () => board._openProjectMetaModal());

  board._openNoteBtn = makeHeadBtn("file-text", t("项目笔记"), t("打开项目笔记"));
  board._openNoteBtn.hidden = true;
  board._openNoteBtn.addEventListener("click", () => {
    const notePath = board._lastSnapshot?.project?.notePath;
    if (notePath) board.app?.workspace?.openLinkText?.(notePath, "", false);
  });

  board._newLogBtn = makeHeadBtn("file-plus", t("梳理日志"), t("新建梳理日志"));
  board._newLogBtn.hidden = true;
  board._newLogBtn.addEventListener("click", () => board._createLog());

  board._teamBtn = makeHeadBtn("users", t("小队拆解"));
  board._teamBtn.hidden = typeof resolveKernelContext(board.plugin).journal?.openProjectWorkbench !== "function";
  board._teamBtn.addEventListener("click", () => {
    const proj = board._lastSnapshot?.project;
    resolveKernelContext(board.plugin).journal?.openProjectWorkbench?.({
      projectName: proj && !proj.isAll ? proj.name : "",
      cwd: proj && !proj.isAll ? proj.cwd : "",
      path: proj && !proj.isAll ? proj.notePath : "",
    });
  });

  board._headSepEl = controls.createSpan({ cls: "ad-toolbar-sep", attr: { "aria-hidden": "true" } });
  const utilGroup = controls.createDiv({ cls: "ad-ptb-head__utils" });
  board._inlineAltitudeEl = utilGroup.createDiv({ cls: "ad-ptb-inline-alt" });
  board._inlineAltitudeEl.hidden = true;

  board._saveLayoutBtn = utilGroup.createEl("button", {
    cls: "ad-iconbtn ad-iconbtn--xs ad-ptb-layout-btn",
    attr: { type: "button", title: t("保存当前项目布局"), "aria-label": t("保存当前项目布局") },
  });
  setLucide(board._saveLayoutBtn.createSpan({ cls: "ad-iconbtn__icon" }), "bookmark");
  board._saveLayoutBtn.addEventListener("click", () => board._saveProjectLayout?.());

  board._refreshStatusBtn = utilGroup.createEl("button", {
    cls: "ad-toolbtn ad-ptb-refresh-btn",
    attr: { type: "button", title: t("重新扫描会话运行状态并刷新看板"), "aria-label": t("刷新状态") },
  });
  board._refreshStatusIcon = board._refreshStatusBtn.createSpan({ cls: "ad-toolbtn__ico", attr: { "aria-hidden": "true" } });
  setLucide(board._refreshStatusIcon, "refresh-cw");
  board._refreshStatusBtn.createSpan({ cls: "ad-toolbtn__lbl", text: t("刷新状态") });
  board._refreshStatusBtn.addEventListener("click", () => { void board.refreshStatus(); });

  board._overflowBtn = utilGroup.createEl("button", {
    cls: "ad-iconbtn ad-iconbtn--xs ad-ptb-tabs__more",
    attr: { type: "button", title: t("更多视图与操作"), "aria-label": t("更多视图与操作") },
  });
  setLucide(board._overflowBtn.createSpan({ cls: "ad-iconbtn__icon" }), "ellipsis");
  board._overflowBtn.addEventListener("click", (e) => board._openOverflowMenu(e));
}
