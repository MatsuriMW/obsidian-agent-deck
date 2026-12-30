// Per-project board layout persistence, restore/clear lifecycle, and column order application.
import { t } from "../../i18n.js";
import { patchAttr, patchClass } from "../../core/ui-reactive.js";
import {
  ALL_PROJECTS_ID,
  BOARD_COLUMN_IDS,
  boardLayoutEquals,
  normalizeBoardColumnOrder,
  normalizeProjectBoardLayout,
  reorderBoardColumns,
} from "../../projects/attention-model.js";
import { sidebarProjectKey } from "../../projects/folders.js";

/** Resolve canonical persistence key for a project's saved board layout. */
function resolveProjectLayoutKey(project) {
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
function captureBoardLayout(board, pb) {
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
    rulerMode: eff.rulerMode,
    rulerWindow: eff.rulerWindow,
    rulerLayers: eff.rulerLayers,
    savedAt: Date.now(),
  }, pb);
}

/** Apply a layout snapshot to live board controls & state without persisting global defaults. */
function applyBoardLayoutState(board, layout, { preserveViewMode = false } = {}) {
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
