// Cross-note project command workbench. Markdown remains the only task store.
import { Component, ItemView } from "obsidian";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import {
  BOARD_VIEW_MODES,
  PROJECT_TASK_BOARD_TYPE,
  normalizeProjectBoardSettings,
} from "../../projects/attention-model.js";
import { hasVisibleProjectTaskBoard } from "../attention-ruler/attention-ruler.js";
import { createBoardColumnGroup } from "./project-board-cards.js";
import { buildBoardCardHandlers } from "./project-board-actions.js";
import {
  bindBoardKeyboard,
  buildBoardHeader,
  computeBoardRenderSig,
  getBoardColumns,
  openBoardOverflowForBoard,
  rebuildBoardTabBar,
  renderBoardProjectOptions,
  resolveBoardProjectSelection,
  runBoardStatusRefresh,
  showUndoToast,
  syncBoardSnapshotMetaAndBulk,
} from "./project-board-chrome.js";
import { recordBoardJumpBack, syncSidebarProjectHighlight } from "./board-jump-bridge.js";
import {
  clearBoardProjectLayout,
  reorderBoardColumnsForBoard,
  restoreBoardProjectLayout,
  saveBoardProjectLayout,
  syncBoardProjectLayout,
} from "./board-layout-persistence.js";
import {
  DONE_PAGE_SIZE,
  canBoardQuickAddTodo,
  commitBoardCardStatus,
  createBoardProjectLog,
  ensureBoardTimelineExtras,
  exitBoardZoomFocus,
  initBoardState,
  moveBoardSelection,
  openBoardCardSource,
  pushBoardNavSnapshot,
  resolveBoardWritableProject,
  setBoardAltitude,
  setBoardCardStatus,
  setBoardSearchQuery,
  stepBoardNav,
  stepBoardSearchHit,
  submitBoardQuickTodo,
  syncBoardNavButtons,
  undoBoardDecisionRecord,
  zoomBoardIntoCard,
} from "./board-controller.js";
import {
  buildBoardCardContext,
  buildBoardItemProfiles,
  filterBoardItems,
  isBoardRecordsExpanded,
  renderBoardAgentBar,
  renderBoardFocusStage,
  renderBoardSnapshot,
  renderBoardStageView,
} from "./board-snapshot-renderer.js";
import { jumpBoardToKey, renderBoardRulerSection } from "./project-board-ruler-bridge.js";
import { ProjectTimelineCollector } from "../../host/project-timeline-collector.js";
import { buildBoardFocusReviewArgs, mountAltitudeControl, renderFocusReview } from "./project-board-focus.js";
import {
  renderAgentBar,
  renderAgentsStage,
  renderDecisionStage,
  renderEstimateStage,
  renderProgressStage,
  renderPublishStage,
} from "./project-board-stages.js";
import { buildBoardLayout } from "./project-board-layout.js";
import { openCreateProjectModal } from "../modals/project-create-modal.js";
import { openProjectMetaForProject } from "../modals/project-rules-modal.js";
import { ProjectTaskIndex } from "../../projects/task-index.js";
import { ManagedTimers } from "../../core/runtime-guard.js";
import { patchAttr, patchText } from "../../core/ui-reactive.js";

export { PROJECT_TASK_BOARD_TYPE };

const COLUMN_TARGET_KW = { todo: "TODO", doing: "DOING", review: "NEEDOK", done: "DONE", paused: "PAUSED" };
const projectSelection = resolveBoardProjectSelection;

export class ProjectTaskBoardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    initBoardState(this, plugin);
  }

  getViewType() { return PROJECT_TASK_BOARD_TYPE; }
  getDisplayText() { return t("项目任务看板"); }
  getIcon() { return "kanban"; }

  getState() {
    return { ...super.getState?.(), ...this._selection, viewMode: this._viewMode };
  }

  async setState(state, result) {
    this._selection = { project: state?.project || "", cwd: state?.cwd || "", notePath: state?.notePath || "" };
    const hasExplicitMode = BOARD_VIEW_MODES.includes(state?.viewMode);
    this._viewMode = hasExplicitMode ? state.viewMode : "board";
    this._explicitViewMode = hasExplicitMode;
    this._clearFocusState();
    this._frozenOrder = null;
    this._lastRenderSig = "";
    this._doneLimit = DONE_PAGE_SIZE;
    if (!this._closed) await this.refresh();
    await super.setState?.(state, result);
  }

  _clearFocusState() {
    this._focusKey = "";
    this._focusStack = [];
    this._focusExpandedSteps?.clear?.();
    this._focusExpandedSubtasks?.clear?.();
  }

  _boardSettings() {
    const ctx = resolveKernelContext(this.plugin);
    return normalizeProjectBoardSettings(ctx.host?.settings?.ui?.projectBoard);
  }

  _mutateBoardSettings(change, { rerender = false } = {}) {
    const ctx = resolveKernelContext(this.plugin);
    const settings = ctx.host?.settings;
    if (settings) {
      const ui = (settings.ui ||= {});
      const cur = normalizeProjectBoardSettings(ui.projectBoard);
      change(cur);
      ui.projectBoard = cur;
      ctx.host.saveSettings?.();
    }
    this._lastRenderSig = "";
    if (rerender && this._lastSnapshot) this._renderSnapshot(this._lastSnapshot, { force: true });
  }

  _effectiveLayout(pb = this._boardSettings()) {
    const ov = this._projectLayoutOverride;
    return {
      columnOrder: ov?.columnOrder || pb.columnOrder,
      tabOrder: ov?.tabOrder || pb.tabOrder,
      altitude: (ov && [0, 1, 2].includes(ov.altitude)) ? ov.altitude : pb.altitude,
      timelineOrder: ov?.timelineOrder || pb.timelineOrder || "asc",
      rulerMode: ov?.rulerMode || pb.rulerMode || "status",
      rulerWindow: ov?.rulerWindow || pb.rulerWindow || "30d",
      rulerLayers: ov?.rulerLayers || pb.rulerLayers,
    };
  }

  _effectiveAltitude(key = "") {
    if (key && this._cardAltitude.has(key)) return this._cardAltitude.get(key);
    return this._effectiveLayout().altitude;
  }

  refreshStatus() { return runBoardStatusRefresh(this); }
  _saveProjectLayout() { saveBoardProjectLayout(this); }
  _restoreProjectLayout() { restoreBoardProjectLayout(this); }
  _clearProjectLayout() { clearBoardProjectLayout(this); }

  _openCreateProjectModal() {
    openCreateProjectModal(this.app, this.plugin, {
      index: this._index,
      onCreated: async (res) => {
        if (!res || this._closed) return;
        this._selection = { project: res.id, cwd: res.cwd || "", notePath: res.notePath || "" };
        this._clearFocusState();
        this._frozenOrder = null;
        this._lastRenderSig = "";
        if (!this._embedded) this._mutateBoardSettings((pb) => { pb.lastProject = res.id; });
        this._pushNavSnapshot();
        await this.refresh({ force: true });
        this._showUndoToast(t("已新建项目：{name}", { name: res.name }));
      },
    });
  }

  async onOpen() {
    this._closed = false;
    this._timers = new ManagedTimers(this.contentEl.ownerDocument?.defaultView);
    this._mdComponent = new Component();
    this._mdComponent.load?.();
    this._index = new ProjectTaskIndex(this.plugin);
    this._timelineCollector = new ProjectTimelineCollector(this.plugin);
    if (!Object.keys(this._selection).length) {
      const activePath = this.app.workspace.getActiveFile?.()?.path || "";
      const pb = this._boardSettings();
      const projects = activePath ? await this._index.projects() : [];
      const matched = activePath ? projectSelection(projects, { notePath: activePath }) : null;
      if (matched) {
        this._selection = { notePath: activePath };
      } else if (!this._embedded && pb.lastProject) {
        this._selection = { project: pb.lastProject };
        if (pb.lastViewMode) this._viewMode = pb.lastViewMode;
      } else {
        this._selection = { notePath: activePath };
      }
    }
    this._createLayout();
    this._pushNavSnapshot();
    const syncVisibility = () => {
      if (!this._embedded) {
        const shown = !this._closed && (typeof this.containerEl?.isShown === "function" ? this.containerEl.isShown() : true);
        if (shown) {
          if (this._pendingRefresh) this.refresh();
          else if (this._lastSnapshot) {
            syncSidebarProjectHighlight(this.plugin, this._lastSnapshot.project, { boardVisible: true });
          }
        } else if (!hasVisibleProjectTaskBoard(this.app, this)) {
          syncSidebarProjectHighlight(this.plugin, null, { boardVisible: false });
        }
      } else if (this._pendingRefresh) {
        this.refresh();
      }
    };
    this.registerEvent?.(this.app?.workspace?.on?.("layout-change", syncVisibility));
    this.registerEvent?.(this.app?.workspace?.on?.("active-leaf-change", syncVisibility));
    this._index.start(() => this.scheduleRefresh());
    await this.refresh();
  }

  onResize() { if (this._pendingRefresh) this.refresh(); }

  async onClose() {
    this._closed = true;
    this._revision += 1;
    this._draggingCard = null;
    this._keyCleanup?.();
    this._keyCleanup = null;
    this._altitudeController?.dispose?.();
    this._altitudeController = null;
    this._searchBar?.dispose?.();
    this._searchBar = null;
    this._timelineCollector?.dispose?.();
    this._timelineCollector = null;
    this._timelineExtras = { btw: [], memories: [] };
    this._timelineExtrasSig = "";
    this._timelineReqKey = "";
    this._timers?.dispose();
    this._mdComponent?.unload?.();
    this._mdComponent = null;
    this._index?.dispose();
    const ui = resolveKernelContext(this.plugin).ui;
    if (ui && !this._embedded && !hasVisibleProjectTaskBoard(this.app, this)) {
      syncSidebarProjectHighlight(this.plugin, null, { boardVisible: false });
    }
    this._saving.clear();
    this._taskErrors.clear();
    this._boardSnapshotCache?.clear?.();
    this._lastRenderSig = "";
  }

  scheduleRefresh() {
    if (this._closed) return;
    this._revision += 1;
    this._timers.clear(this._refreshTimer);
    this._refreshTimer = this._timers.setTimeout(() => this.refresh(), 180);
  }

  async refresh({ force = false } = {}) {
    if (this._closed) return;
    if (!this._embedded && this.containerEl?.isShown && !this.containerEl.isShown()) { this._pendingRefresh = true; return; }
    this._pendingRefresh = false;
    this._timers.clear(this._refreshTimer);
    if (force) {
      this._boardSnapshotCache?.clear?.();
      this._lastRenderSig = "";
      this._timelineCollector?.invalidate?.();
      this._timelineReqKey = "";
    }
    const revision = ++this._revision;
    patchAttr(this._columnsEl, "aria-busy", "true");
    try {
      const projects = await this._index.projects();
      if (this._closed || revision !== this._revision) return;
      const project = projectSelection(projects, this._selection);
      this._renderProjects(projects, project);
      syncBoardProjectLayout(this, project, this._boardSettings());
      const cacheKey = `${project?.id || ""}|${this._includeExternal ? 1 : 0}`;
      if ((project?.id || "") !== this._displayedProjectId) {
        this._doneLimit = DONE_PAGE_SIZE;
        this._frozenOrder = null;
        this._lastRenderSig = "";
        this._timelineExtras = { btw: [], memories: [] };
        this._timelineExtrasSig = "";
        this._timelineReqKey = "";
        this._bucketCycle = null;
        const cached = !force ? this._boardSnapshotCache?.get?.(cacheKey) : null;
        if (cached && project) {
          this._renderSnapshot({ ...cached, project, projects });
        } else {
          this._renderSnapshot({ project, projects, tasks: [], externalSessions: [], logNotes: [], unreadable: 0, loading: Boolean(project) });
        }
      }
      const snapshot = project
        ? await this._index.snapshot(project.id, { includeExternalSessions: this._includeExternal, prefetchedProjects: projects, force })
        : { project: null, projects, tasks: [], externalSessions: [], logNotes: [], unreadable: 0 };
      if (this._closed || revision !== this._revision) return;
      if (snapshot.stale) {
        this.scheduleRefresh();
        return;
      }
      if (project) {
        if (this._boardSnapshotCache.size >= 16) this._boardSnapshotCache.delete(this._boardSnapshotCache.keys().next().value);
        this._boardSnapshotCache.set(cacheKey, snapshot);
      }
      this._timelineReqKey = "";
      this._renderSnapshot(snapshot, { force });
      patchText(this._errorEl, "");
      this._errorEl.hidden = true;
    } catch (error) {
      if (this._closed || revision !== this._revision) return;
      if (this._lastSnapshot?.loading) {
        this._renderSnapshot({ ...this._lastSnapshot, loading: false }, { force: true });
      }
      patchText(this._errorEl, t("读取项目任务失败：{error}", { error: error?.message || String(error) }));
      this._errorEl.hidden = false;
    } finally {
      if (!this._closed && revision === this._revision) patchAttr(this._columnsEl, "aria-busy", "false");
    }
  }

  _createLayout() {
    return buildBoardLayout(this, {
      columnTargetKw: COLUMN_TARGET_KW,
      donePageSize: DONE_PAGE_SIZE,
      buildBoardHeader,
      createBoardColumnGroup,
      getBoardColumns,
      mountAltitudeControl,
      bindBoardKeyboard,
    });
  }

  _setViewMode(mode) {
    const next = BOARD_VIEW_MODES.includes(mode) ? mode : "board";
    if (this._viewMode === next && !this._focusKey) return;
    this._viewMode = next;
    this._focusKey = "";
    this._frozenOrder = null;
    if (!this._embedded && !this._projectLayoutOverride) this._mutateBoardSettings((pb) => { pb.lastViewMode = next; });
    this._pushNavSnapshot();
    this.app?.workspace?.requestSaveLayout?.();
    if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
  }

  _cardHandlers() {
    if (!this._cachedHandlers) {
      this._cachedHandlers = buildBoardCardHandlers(this, () => resolveKernelContext(this.plugin).delegation);
    }
    return this._cachedHandlers;
  }

  _setCardImportance(key, val) {
    if (!key) return;
    this._mutateBoardSettings((pb) => {
      const cur = pb.cardMeta[key] || {};
      const next = { ...cur, importance: val || "" };
      if (!next.importance && !next.estimateMinutes) delete pb.cardMeta[key];
      else pb.cardMeta[key] = next;
    }, { rerender: true });
  }

  async _mutateTaskField(task, fn) {
    try {
      await fn();
      if (!this._closed) await this.refresh();
    } catch (error) {
      patchText(this._errorEl, error?.message || String(error));
      this._errorEl.hidden = false;
    }
  }

  _setCardPriority(task, level) { return this._mutateTaskField(task, () => this._index.setPriority(task, level)); }
  _setCardEstimate(task, mins) { return this._mutateTaskField(task, () => this._index.setEstimate(task, mins)); }
  _editCardTitle(task, title) { return this._mutateTaskField(task, () => this._index.editTitle(task, title)); }

  _openProjectMetaModal() {
    openProjectMetaForProject(this.app, this.plugin, this._lastSnapshot?.project, () => {
      if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
    });
  }

  _syncAltitudeController() { this._altitudeController?.sync?.(); }
  _rebuildTabBar() { rebuildBoardTabBar(this); }
  _openOverflowMenu(event) { openBoardOverflowForBoard(this, event); }
  _reorderColumn(sourceId, targetId, after = false) { reorderBoardColumnsForBoard(this, sourceId, targetId, after); }
  _renderProjects(projects, project) { renderBoardProjectOptions(this, projects, project); }
  _renderRulerAndPins(project, itemsScoped, profilesByKey, pb, searchState = null) {
    renderBoardRulerSection(this, project, itemsScoped, profilesByKey, pb, searchState);
  }
  _jumpToCard(key) { return jumpBoardToKey(this, key, { clearSearchIfHidden: true }); }
  _showUndoToast(message, onUndo) {
    this._toastTimer = showUndoToast(this._toastEl, this._timers, this._toastTimer, { message, onUndo });
  }
  _recordJumpBack({ targetLeaf, cardKey = "", cardTitle = "" } = {}) {
    recordBoardJumpBack(this.plugin, {
      boardLeaf: this.leaf,
      targetLeaf: targetLeaf || this.app?.workspace?.getMostRecentLeaf?.(),
      projectId: this._lastSnapshot?.project?.id || "",
      viewMode: this._viewMode,
      cardKey,
      cardTitle,
    });
  }

  _pushNavSnapshot() { pushBoardNavSnapshot(this); }
  _syncNavButtons() { syncBoardNavButtons(this); }
  _stepNav(delta) { return stepBoardNav(this, delta); }
  _setAltitude(level) { setBoardAltitude(this, level); }
  _moveSelection(delta) { moveBoardSelection(this, delta); }
  _resolveWritableProject(explicitId = "") { return resolveBoardWritableProject(this, explicitId); }
  _canQuickAddTodo() { return canBoardQuickAddTodo(this); }
  _submitQuickTodo() { return submitBoardQuickTodo(this); }
  _createLog() { return createBoardProjectLog(this); }
  _setSearchQuery(query = "") { setBoardSearchQuery(this, query); }
  _stepSearchHit(delta = 1) { return stepBoardSearchHit(this, delta); }
  _ensureTimelineExtras(snapshot = this._lastSnapshot, pbOverride = null) {
    return ensureBoardTimelineExtras(this, snapshot, pbOverride);
  }
  _zoomIntoCard(key) { zoomBoardIntoCard(this, key); }
  _exitZoomFocus(targetIdx = -1) { exitBoardZoomFocus(this, targetIdx); }
  _undoDecisionRecord(rec) { return undoBoardDecisionRecord(this, rec); }
  _openSource(card) { return openBoardCardSource(this, card); }
  _setStatus(card, forcedKeyword = "") { return setBoardCardStatus(this, card, forcedKeyword); }
  _commitStatus(card, keyword, opts) { return commitBoardCardStatus(this, card, keyword, opts); }

  _filteredItems(snapshot, opts) { return filterBoardItems(this, snapshot, opts); }
  _buildProfiles(items, pb) { return buildBoardItemProfiles(this, items, pb); }
  _isRecordsExpanded(key) { return isBoardRecordsExpanded(this, key); }
  _buildCardContext(task, profilesByKey, pb) { return buildBoardCardContext(this, task, profilesByKey, pb); }
  _renderAgentBar(itemsAllNoAgent, profilesByKey) {
    renderBoardAgentBar(this, itemsAllNoAgent, profilesByKey, { renderAgentBar });
  }
  _renderFocusStage(itemsAll, profilesByKey, pb) {
    renderBoardFocusStage(this, itemsAll, profilesByKey, pb, { buildBoardFocusReviewArgs, renderFocusReview });
  }
  _renderStageView(project, projects, itemsAll, profilesByKey, pb) {
    renderBoardStageView(this, project, projects, itemsAll, profilesByKey, pb, {
      renderDecisionStage,
      renderProgressStage,
      renderPublishStage,
      renderAgentsStage,
      renderEstimateStage,
    });
  }
  _renderSnapshot(snapshot, opts) {
    renderBoardSnapshot(this, snapshot, { ...opts, computeBoardRenderSig, syncBoardSnapshotMetaAndBulk });
  }
}

export async function openProjectTaskBoard(plugin, { project = "", cwd = "", notePath = "", viewMode = "" } = {}) {
  const workspace = plugin.app.workspace;
  const selection = {
    project,
    cwd,
    notePath: notePath || (!project && !cwd ? workspace.getActiveFile?.()?.path || "" : ""),
    ...(BOARD_VIEW_MODES.includes(viewMode) ? { viewMode } : {}),
  };
  const leaf = workspace.getLeavesOfType(PROJECT_TASK_BOARD_TYPE)[0] || workspace.getLeaf("tab");
  await leaf.setViewState({ type: PROJECT_TASK_BOARD_TYPE, active: true, state: selection });
  await workspace.revealLeaf(leaf);
  return leaf;
}

export async function createBoardProject(plugin, opts) {
  const index = new ProjectTaskIndex(plugin);
  try { return await index.createProject(opts); } finally { index.dispose(); }
}

/**
 * Mount the standalone project task board inside another Obsidian-rendered container.
 */
export function mountProjectTaskBoard(plugin, containerEl, { project = "", cwd = "", notePath = "", viewMode = "board" } = {}) {
  const panel = Object.create(ProjectTaskBoardView.prototype);
  panel.app = plugin.app;
  panel.contentEl = containerEl;
  initBoardState(panel, plugin, { selection: { project, cwd, notePath }, viewMode, embedded: true });
  const ready = panel.onOpen();
  return {
    element: containerEl,
    ready,
    refresh: (opts) => panel.refresh(opts),
    refreshStatus: () => panel.refreshStatus(),
    close: () => {
      if (!panel._closed) panel.onClose();
    },
  };
}
