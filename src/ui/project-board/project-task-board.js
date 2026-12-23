// Cross-note project command workbench. Markdown remains the only task store.
import { Component, ItemView } from "obsidian";
import { truncate } from "../../constants.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import {
  BOARD_VIEW_MODES,
  normalizeProjectBoardSettings,
  taskAttentionProfile,
} from "../../project-attention-model.js";
import {
  createBoardCard,
  createBoardColumnGroup,
  updateBoardCard,
} from "./project-board-cards.js";
import { buildBoardCardHandlers } from "./project-board-actions.js";
import {
  applyBoardColumnOrder,
  bindBoardKeyboard,
  buildBoardHeader,
  clearBoardProjectLayout,
  computeBoardRenderSig,
  getBoardColumns,
  hasVisibleProjectTaskBoard,
  jumpBoardToKey,
  openBoardOverflowForBoard,
  rebuildBoardTabBar,
  recordBoardJumpBack,
  renderBoardProjectOptions,
  renderBoardRulerSection,
  reorderBoardColumnsForBoard,
  resolveBoardProjectSelection,
  restoreBoardProjectLayout,
  runBoardStatusRefresh,
  saveBoardProjectLayout,
  showUndoToast,
  syncBoardProjectLayout,
  syncBoardSnapshotMetaAndBulk,
  syncProjectLayoutButton,
  syncSidebarProjectHighlight,
} from "./project-board-chrome.js";
import {
  buildBoardFocusReviewArgs,
  mountAltitudeControl,
  renderFocusReview,
} from "./project-board-focus.js";
import {
  renderAgentBar,
  renderAgentsStage,
  renderDecisionStage,
  renderEstimateStage,
  renderProgressStage,
  renderPublishStage,
} from "./project-board-stages.js";
import { openCreateProjectModal } from "./project-create-modal.js";
import { openProjectMetaForProject } from "./project-meta-modal.js";
import { addBoardTodoForProject } from "./project-todo-modal.js";
import { ProjectTaskIndex } from "../../project-task-index.js";
import { ManagedTimers } from "../../core/runtime-guard.js";
import { resolveWipLimit } from "../../staged-queue.js";
import { patchAttr, patchClass, patchText, reconcileKeyed } from "../../core/ui-reactive.js";
import { canOpenClient } from "../../workflow.js";

export const PROJECT_TASK_BOARD_TYPE = "agent-deck-project-task-board";

const COLUMN_TARGET_KW = { todo: "TODO", doing: "DOING", review: "NEEDOK", done: "DONE", paused: "PAUSED" };
const DONE_PAGE_SIZE = 30;
const projectSelection = resolveBoardProjectSelection;
const boardColumns = getBoardColumns;

// Board state shared by the workspace view and the embedded panel.
function initBoardState(board, plugin, { selection = {}, viewMode = "board", embedded = false } = {}) {
  board.plugin = plugin;
  board._selection = selection;
  board._closed = true;
  board._revision = 0;
  board._saving = new Set();
  board._taskErrors = new Map();
  board._expanded = new Set();
  board._manualCollapsed = new Set();
  board._inPlaceExpanded = new Set();
  board._replyDrafts = new Map();
  board._replySaving = new Set();
  board._selectedKeys = new Set();
  board._cardAltitude = new Map();
  board._barHeights = new Map();
  board._sessionDecided = [];
  board._frozenOrder = null;
  board._frozenViewKey = "";
  board._selectedBarKey = "";
  board._focusedCardKey = "";
  board._focusKey = "";
  board._focusStack = [];
  board._focusExpandedSteps = new Set();
  board._focusExpandedSubtasks = new Set();
  board._timelineOrder = "";
  board._timelineFilter = "all";
  board._selectedStepId = "";
  board._viewMode = BOARD_VIEW_MODES.includes(viewMode) ? viewMode : "board";
  board._explicitViewMode = false;
  board._activeLayoutProjectKey = "";
  board._projectLayoutOverride = null;
  board._boardSnapshotCache = new Map();
  board._lastRenderSig = "";
  board._refreshingStatus = false;
  board._agentFilter = "all";
  board._sourceFilter = "all";
  board._includeExternal = true;
  board._doneLimit = DONE_PAGE_SIZE;
  board._lastSnapshot = null;
  board._draggingCard = null;
  board._draggingColumn = "";
  board._appliedColumnOrder = "";
  board._draggingTab = "";
  board._embedded = embedded;
  board._navHistory = [];
  board._navIndex = -1;
  board._replayingNav = false;
  board._cardEls = new Map();
  board._publishDraft = { title: "", agent: "", keyword: "TODO", projectId: "" };
  board._agentsSettledOpen = new Set();
  board._focusSplitRatio = 50;
  board._keyCleanup = null;
  board._focusController = null;
  board._altitudeController = null;
}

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
        const cached = !force ? this._boardSnapshotCache?.get?.(cacheKey) : null;
        if (cached && project) {
          this._renderSnapshot({ ...cached, project, projects });
        } else {
          this._renderSnapshot({ project, projects, tasks: [], externalSessions: [], logNotes: [], unreadable: 0 });
          if (project) patchText(this._summaryEl, t("正在读取项目任务…"));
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
      this._renderSnapshot(snapshot, { force });
      patchText(this._errorEl, "");
      this._errorEl.hidden = true;
    } catch (error) {
      if (this._closed || revision !== this._revision) return;
      patchText(this._errorEl, t("读取项目任务失败：{error}", { error: error?.message || String(error) }));
      this._errorEl.hidden = false;
    } finally {
      if (!this._closed && revision === this._revision) patchAttr(this._columnsEl, "aria-busy", "false");
    }
  }

  _pushNavSnapshot() {
    if (this._replayingNav) return;
    const entry = {
      project: this._selection?.project || "",
      cwd: this._selection?.cwd || "",
      notePath: this._selection?.notePath || "",
      viewMode: this._viewMode,
      agentFilter: this._agentFilter,
      focusKey: this._focusKey,
    };
    const cur = this._navHistory[this._navIndex];
    if (cur && JSON.stringify(cur) === JSON.stringify(entry)) {
      this._syncNavButtons();
      return;
    }
    this._navHistory = this._navHistory.slice(0, this._navIndex + 1);
    this._navHistory.push(entry);
    if (this._navHistory.length > 30) this._navHistory.shift();
    this._navIndex = this._navHistory.length - 1;
    this._syncNavButtons();
  }

  _syncNavButtons() {
    if (this._navBackBtn) this._navBackBtn.disabled = this._navIndex <= 0;
    if (this._navFwdBtn) this._navFwdBtn.disabled = this._navIndex < 0 || this._navIndex >= this._navHistory.length - 1;
  }

  async _stepNav(delta) {
    const nextIdx = this._navIndex + delta;
    if (nextIdx < 0 || nextIdx >= this._navHistory.length) return;
    const entry = this._navHistory[nextIdx];
    this._navIndex = nextIdx;
    this._replayingNav = true;
    try {
      const projChanged = (entry.project || "") !== (this._selection?.project || "");
      this._selection = { project: entry.project, cwd: entry.cwd, notePath: entry.notePath };
      this._viewMode = entry.viewMode || "board";
      this._agentFilter = entry.agentFilter || "all";
      this._focusKey = entry.focusKey || "";
      this._frozenOrder = null;
      this._syncNavButtons();
      if (projChanged) await this.refresh();
      else if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
    } finally {
      this._replayingNav = false;
    }
  }

  _createLayout() {
    const root = this.contentEl;
    root.empty();
    root.addClass("ad-view", "ad-project-task-board");
    if (this._embedded) root.addClass("is-embedded");

    const sticky = root.createDiv({ cls: "ad-ptb-sticky" });
    buildBoardHeader(this, sticky, { donePageSize: DONE_PAGE_SIZE });

    const navRow = sticky.createDiv({ cls: "ad-ptb-tabs-row" });
    this._tabBarEl = navRow.createDiv({ cls: "ad-ptb-tabs", attr: { role: "tablist", "aria-label": t("视图") } });
    this._tabBtns = new Map();
    this._rebuildTabBar();
    this._boardModeBtn = this._tabBtns.get("board");
    this._listModeBtn = this._tabBtns.get("list");

    const filters = sticky.createDiv({ cls: "ad-project-task-board__filters" });
    this._addTodoEl = filters.createEl("input", {
      cls: "ad-input ad-project-task-board__quickadd",
      attr: { type: "text", placeholder: t("添加 TODO 到项目笔记（回车）…") },
    });
    this._addTodoEl.hidden = typeof this._index?.addTodo !== "function";
    this._addTodoEl.addEventListener("keydown", async (e) => {
      if (e.key !== "Enter" || e.isComposing) return;
      if (!this._addTodoEl.value.trim()) return;
      e?.preventDefault?.();
      await this._submitQuickTodo();
    });

    this._sourceFilterEl = filters.createEl("select", { cls: "ad-select ad-select--xs" });
    for (const [val, text] of [
      ["all", t("全部来源")],
      ["project", t("仅项目笔记")],
      ["journal", t("仅日记与关联笔记")],
      ["session", t("仅外部会话")],
    ]) {
      this._sourceFilterEl.createEl("option", { text, value: val });
    }
    this._sourceFilterEl.value = this._sourceFilter;
    this._sourceFilterEl.addEventListener("change", () => {
      this._sourceFilter = this._sourceFilterEl.value || "all";
      if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
    });

    const extLabel = filters.createEl("label", { cls: "ad-project-task-board__toggle" });
    this._extToggleEl = extLabel.createEl("input", { attr: { type: "checkbox" } });
    this._extToggleEl.checked = this._includeExternal;
    this._extToggleEl.addEventListener("change", () => {
      this._includeExternal = Boolean(this._extToggleEl.checked);
      void this.refresh();
    });
    extLabel.createSpan({ text: t("含外部会话") });

    this._agentBarEl = sticky.createDiv({ cls: "ad-ptb-agentbar" });
    this._agentBarEl.hidden = true;

    this._rulerWrap = sticky.createDiv({ cls: "ad-ptb-ruler-wrap" });
    this._rulerWrap.hidden = true;
    this._stepRulerEl = sticky.createDiv({ cls: "ad-ptb-step-ruler" });
    this._stepRulerEl.hidden = true;
    this._pinDockWrap = sticky.createDiv({ cls: "ad-pin-dock" });
    this._pinDockWrap.hidden = true;
    this._logsEl = sticky.createDiv({ cls: "ad-project-task-board__logs" });
    this._logsEl.hidden = true;
    this._bulkBarEl = sticky.createDiv({ cls: "ad-ptb-bulk" });
    this._bulkBarEl.hidden = true;

    this._summaryEl = root.createDiv({
      cls: "ad-project-task-board__summary",
      text: t("正在读取项目任务…"),
      attr: { role: "status", "aria-live": "polite" },
    });
    this._warningEl = root.createDiv({ cls: "ad-project-task-board__warning", attr: { role: "status" } });
    this._warningEl.hidden = true;
    this._errorEl = root.createDiv({ cls: "ad-project-task-board__error", attr: { role: "alert" } });
    this._errorEl.hidden = true;

    this._columnsEl = root.createDiv({ cls: "ad-project-task-board__columns", attr: { "aria-label": t("项目任务看板"), "data-ad-scroll": "x" } });
    this._listEl = root.createDiv({ cls: "ad-project-task-board__list", attr: { "aria-label": t("项目任务列表"), "data-ad-scroll": "y" } });
    this._listEl.hidden = true;
    this._stageEl = root.createDiv({ cls: "ad-ptb-stage", attr: { "data-ad-scroll": "y" } });
    this._stageEl.hidden = true;
    this._toastEl = root.createDiv({ cls: "ad-ptb-toast", attr: { role: "status", "aria-live": "polite" } });
    this._toastEl.hidden = true;

    this._columns = new Map();
    this._listGroups = new Map();

    const initialCols = this._boardSettings().columnOrder;
    this._appliedColumnOrder = initialCols.join(",");
    const buildGroup = (host, column, sectionCls, titleCls, orientation) => createBoardColumnGroup(host, column, {
      sectionCls,
      titleCls,
      orientation,
      getDraggingCard: () => this._draggingCard,
      clearDraggingCard: () => { this._draggingCard = null; },
      onDropColumn: async (card, colId) => {
        const targetKw = COLUMN_TARGET_KW[colId];
        if (targetKw) await this._commitStatus(card, targetKw, { undoable: true });
      },
      getDraggingColumn: () => this._draggingColumn,
      setDraggingColumn: (id) => { this._draggingColumn = id || ""; },
      onReorderColumn: (src, dst, after) => this._reorderColumn(src, dst, after),
      onShowMore: () => {
        this._doneLimit += DONE_PAGE_SIZE;
        if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
      },
    });

    for (const column of boardColumns(initialCols)) {
      this._columns.set(column.id, buildGroup(this._columnsEl, column, "ad-project-task-board__column", "ad-project-task-board__column-title", "horizontal"));
      this._listGroups.set(column.id, buildGroup(this._listEl, column, "ad-project-task-board__list-group", "ad-project-task-board__list-title", "vertical"));
    }
    this._altitudeController = mountAltitudeControl({
      root,
      inlineHost: this._inlineAltitudeEl,
      embedded: this._embedded,
      getState: () => {
        const pb = this._boardSettings();
        const scopeKeys = [...this._selectedKeys];
        return {
          altitude: scopeKeys.length ? this._effectiveAltitude(scopeKeys[0]) : this._effectiveLayout(pb).altitude,
          scopeCount: scopeKeys.length,
          collapsed: Boolean(pb.altitudeDock?.collapsed),
          viewMode: this._focusKey ? "focus" : this._viewMode,
        };
      },
      onChangeAltitude: (level) => this._setAltitude(level),
      onToggleCollapse: () => this._mutateBoardSettings((pb) => {
        pb.altitudeDock.collapsed = !pb.altitudeDock.collapsed;
      }, { rerender: true }),
      onClearScope: () => {
        this._selectedKeys.clear();
        this._selectedBarKey = "";
        if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
      },
    });
    this._keyCleanup = bindBoardKeyboard(root, {
      onSetAltitude: (level) => this._setAltitude(level),
      onMoveSelection: (delta) => this._moveSelection(delta),
      onFocusSelected: () => {
        if (this._focusKey) return false;
        const targetKey = this._selectedKeys.size === 1
          ? [...this._selectedKeys][0]
          : (this._focusedCardKey && this._cardEls.has(this._focusedCardKey) ? this._focusedCardKey : "");
        if (!targetKey) return false;
        this._focusKey = targetKey;
        this._pushNavSnapshot();
        if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
        return true;
      },
      onEscape: () => {
        if (this._focusKey) {
          this._focusKey = "";
          this._pushNavSnapshot();
          if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
          return true;
        }
        if (this._selectedKeys.size > 0 || this._focusedCardKey) {
          this._selectedKeys.clear();
          this._focusedCardKey = "";
          this._selectedBarKey = "";
          if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
          return true;
        }
        return false;
      },
    });
    root.addEventListener("click", (e) => {
      if (!this._selectedKeys.size) return;
      if (e?.target?.closest?.(".ad-ptb-card, .ad-altitude-dock, .ad-ptb-inline-alt, .ad-ruler, button, input, select, textarea, a")) return;
      this._selectedKeys.clear();
      this._selectedBarKey = "";
      if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
    });
    this._syncNavButtons();
  }

  _setAltitude(level) {
    const next = [0, 1, 2].includes(level) ? level : 0;
    if (this._selectedKeys.size > 0) {
      for (const key of this._selectedKeys) {
        this._cardAltitude.set(key, next);
        this._manualCollapsed.delete(key);
      }
      this._lastRenderSig = "";
      if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
      return;
    }
    this._manualCollapsed.clear();
    this._lastRenderSig = "";
    if (this._projectLayoutOverride) {
      this._projectLayoutOverride.altitude = next;
      if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot, { force: true });
      return;
    }
    this._mutateBoardSettings((pb) => { pb.altitude = next; }, { rerender: true });
  }

  _moveSelection(delta) {
    const keys = [...this._cardEls.keys()];
    if (!keys.length) return;
    const cur = this._focusedCardKey || (this._selectedKeys.size === 1 ? [...this._selectedKeys][0] : "");
    const curIdx = keys.indexOf(cur);
    const nextIdx = curIdx < 0
      ? (delta > 0 ? 0 : keys.length - 1)
      : Math.max(0, Math.min(keys.length - 1, curIdx + delta));
    const nextKey = keys[nextIdx];
    if (!nextKey) return;
    this._focusedCardKey = nextKey;
    this._selectedBarKey = nextKey;
    const card = this._cardEls.get(nextKey);
    card?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
    if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
  }

  _syncAltitudeController() {
    this._altitudeController?.sync?.();
  }

  _rebuildTabBar() { rebuildBoardTabBar(this); }
  _openOverflowMenu(event) { openBoardOverflowForBoard(this, event); }
  _reorderColumn(sourceId, targetId, after = false) { reorderBoardColumnsForBoard(this, sourceId, targetId, after); }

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

  _resolveWritableProject(explicitId = "") {
    const cur = this._lastSnapshot?.project;
    if (cur && !cur.isAll) return cur;
    const list = this._lastSnapshot?.projects || [];
    if (explicitId) return list.find((p) => p.id === explicitId) || null;
    return list[0] || null;
  }

  async _submitQuickTodo() {
    const input = this._addTodoEl;
    if (!input || input.disabled || typeof this._index?.addTodo !== "function") return false;
    const val = input.value.trim();
    if (!val) return false;
    const curProj = this._lastSnapshot?.project ? this._resolveWritableProject() : null;
    if (!curProj) return false;
    input.disabled = true;
    try {
      return await addBoardTodoForProject(this, curProj, val, {
        onCommitted: () => { input.value = ""; },
      });
    } catch (error) {
      patchText(this._errorEl, error?.message || String(error));
      this._errorEl.hidden = false;
      return false;
    } finally {
      if (this._addTodoEl) {
        this._addTodoEl.disabled = typeof this._index?.addTodo !== "function"
          || !(this._lastSnapshot?.project && this._resolveWritableProject());
      }
    }
  }

  async _createLog() {
    const proj = this._lastSnapshot?.project;
    if (!proj || proj.isAll || typeof this._index?.createProjectLog !== "function" || !this._newLogBtn) return;
    this._newLogBtn.disabled = true;
    try {
      await this._index.createProjectLog(proj);
      patchText(this._errorEl, "");
      this._errorEl.hidden = true;
      if (!this._closed) await this.refresh();
    } catch (error) {
      patchText(this._errorEl, error?.message || String(error));
      this._errorEl.hidden = false;
    } finally {
      this._newLogBtn.disabled = false;
    }
  }

  _renderProjects(projects, project) { renderBoardProjectOptions(this, projects, project); }

  _filteredItems(snapshot, { ignoreAgent = false } = {}) {
    const tasks = snapshot.tasks || [];
    const ext = this._includeExternal ? (snapshot.externalSessions || []) : [];
    const all = [...tasks, ...ext];
    return all.filter((item) => {
      if (!ignoreAgent && this._agentFilter !== "all" && item.agent !== this._agentFilter) return false;
      if (this._sourceFilter !== "all") {
        const src = item.kind === "session" ? "session" : (item.sourceType || "journal");
        if (src !== this._sourceFilter) return false;
      }
      return true;
    });
  }

  _buildProfiles(items, pb) {
    const pinnedSet = new Set(pb.pinnedTasks || []);
    const projectName = (!this._lastSnapshot?.project?.isAll && this._lastSnapshot?.project?.name) || "";
    const ctx = resolveKernelContext(this.plugin);
    const usage = ctx.tracking.usage;
    const autoTitles = ctx.host.settings?.menuBarAutoTitles;
    const map = new Map();
    for (const item of items) {
      map.set(item.key, taskAttentionProfile(item, {
        pinnedKeys: pinnedSet,
        projectName,
        usage,
        autoTitles,
      }));
    }
    return map;
  }

  _cardHandlers() {
    if (!this._cachedHandlers) {
      this._cachedHandlers = buildBoardCardHandlers(this, () => resolveKernelContext(this.plugin).delegation);
    }
    return this._cachedHandlers;
  }

  _isRecordsExpanded(key) {
    if (this._expanded.has(key)) return true;
    const alt = this._effectiveAltitude(key);
    return alt >= 1 && !this._manualCollapsed.has(key);
  }

  _buildCardContext(task, profilesByKey, pb) {
    const delCtx = resolveKernelContext(this.plugin).delegation;
    const canContinue = Boolean(task.session && typeof delCtx?.canContinueSession === "function" && delCtx.canContinueSession(task.session));
    const canContinueClient = Boolean(
      !canContinue
      && task.session
      && canOpenClient(task.session)
      && typeof delCtx?.openClientSession === "function",
    );
    const canDispatch = Boolean(task.kind !== "session" && !task.sid && !task.session && typeof delCtx?.gripSend === "function");
    const canOpenConv = Boolean(task.session && typeof delCtx?.openConversation === "function");
    const canReassign = Boolean(task.kind !== "session" && (typeof delCtx?.openDelegateModal === "function" || typeof delCtx?.gripSend === "function"));
    const currentProjectName = (!this._lastSnapshot?.project?.isAll && this._lastSnapshot?.project?.name) || "";
    return {
      plugin: this.plugin,
      app: this.app,
      mdComponent: this._mdComponent,
      cardMeta: pb.cardMeta?.[task.key] || null,
      viewMode: this._focusKey ? "focus" : this._viewMode,
      altitude: this._effectiveAltitude(task.key),
      profile: profilesByKey.get(task.key) || taskAttentionProfile(task, {
        projectName: currentProjectName,
        usage: resolveKernelContext(this.plugin).tracking.usage,
        autoTitles: resolveKernelContext(this.plugin).host.settings?.menuBarAutoTitles,
      }),
      showProjectCrumb: Boolean(this._lastSnapshot?.project?.isAll),
      currentProjectName,
      recordsExpanded: this._isRecordsExpanded(task.key),
      manualCollapsed: this._manualCollapsed.has(task.key),
      inPlaceExpanded: this._inPlaceExpanded.has(task.key),
      isPinned: (pb.pinnedTasks || []).includes(task.key),
      selected: this._selectedKeys.has(task.key),
      selectedBar: this._selectedBarKey === task.key,
      saving: this._saving.has(task.key),
      replySaving: this._replySaving.has(task.key),
      replyDraft: this._replyDrafts.get(task.key) || "",
      error: this._taskErrors.get(task.key) || "",
      stepDesc: this._viewMode !== "focus",
      canContinue,
      canContinueClient,
      canDispatch,
      canOpenConv,
      canReassign,
    };
  }

  _renderAgentBar(itemsAllNoAgent, profilesByKey) {
    const show = Boolean(this._lastSnapshot?.project && (this._viewMode === "agents" || itemsAllNoAgent.some((it) => it.agent)));
    this._agentFilter = renderAgentBar(this._agentBarEl, itemsAllNoAgent, profilesByKey, {
      show,
      agentFilter: this._agentFilter,
      onSelect: (id) => {
        this._agentFilter = id;
        this._frozenOrder = null;
        if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
      },
    });
  }

  _renderRulerAndPins(project, itemsScoped, profilesByKey, pb) {
    renderBoardRulerSection(this, project, itemsScoped, profilesByKey, pb);
  }

  _jumpToCard(key) {
    return jumpBoardToKey(this, key);
  }

  _renderStageView(project, projects, itemsAll, profilesByKey, pb) {
    const buildCardContext = (item, opts) => this._buildCardContext(item, profilesByKey, pb, opts);
    const handlers = this._cardHandlers();
    if (this._focusKey && typeof this._renderFocusStage === "function") {
      this._renderFocusStage(itemsAll, profilesByKey, pb);
      return;
    }
    if (this._viewMode === "decision") {
      renderDecisionStage(this._stageEl, {
        itemsScoped: itemsAll,
        profilesByKey,
        pb,
        frozenOrder: this._frozenOrder,
        cardEls: this._cardEls,
        handlers,
        buildCardContext,
        sessionDecided: this._sessionDecided,
        onUndoDecision: (rec) => void this._undoDecisionRecord(rec),
      });
    } else if (this._viewMode === "progress") {
      renderProgressStage(this._stageEl, {
        itemsScoped: itemsAll,
        wipLimit: resolveWipLimit(resolveKernelContext(this.plugin).host?.settings || {}),
        altitude: this._effectiveAltitude(),
        cardEls: this._cardEls,
        handlers,
        buildCardContext,
      });
    } else if (this._viewMode === "publish") {
      renderPublishStage(this._stageEl, {
        project,
        projects,
        itemsScoped: itemsAll,
        publishDraft: this._publishDraft,
        resolveWritableProject: (id) => this._resolveWritableProject(id),
        onAddTodo: async (targetProj, val, opts) => addBoardTodoForProject(this, targetProj, val, opts),
        openWorkbench: resolveKernelContext(this.plugin).journal?.openProjectWorkbench,
        onError: (error) => {
          patchText(this._errorEl, error?.message || String(error));
          this._errorEl.hidden = false;
        },
        cardEls: this._cardEls,
        handlers,
        buildCardContext,
      });
    } else if (this._viewMode === "agents") {
      renderAgentsStage(this._stageEl, {
        itemsScoped: itemsAll,
        profilesByKey,
        settledOpenSet: this._agentsSettledOpen,
        onToggleSettled: (id) => {
          if (this._agentsSettledOpen.has(id)) this._agentsSettledOpen.delete(id);
          else this._agentsSettledOpen.add(id);
          if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
        },
        cardEls: this._cardEls,
        handlers,
        buildCardContext,
      });
    } else if (this._viewMode === "estimate") {
      renderEstimateStage(this._stageEl, {
        itemsScoped: itemsAll,
        cardMeta: pb.cardMeta || {},
        cardEls: this._cardEls,
        handlers,
        buildCardContext,
        createCard: createBoardCard,
        updateCard: updateBoardCard,
        onQuickEstimate: (item, mins) => this._setCardEstimate(item, mins),
      });
    }
  }

  _zoomIntoCard(key) {
    if (!key) return;
    if (!this._focusStack.includes(key)) this._focusStack.push(key);
    else this._focusStack = this._focusStack.slice(0, this._focusStack.indexOf(key) + 1);
    this._focusKey = key;
    this._focusExpandedSteps?.clear?.();
    this._focusExpandedSubtasks?.clear?.();
    this._lastRenderSig = "";
    this._pushNavSnapshot();
    if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
  }

  _exitZoomFocus(targetIdx = -1) {
    if (targetIdx >= 0 && targetIdx < this._focusStack.length) {
      this._focusStack = this._focusStack.slice(0, targetIdx + 1);
      this._focusKey = this._focusStack.at(-1) || "";
    } else if (this._focusStack.length > 1) {
      this._focusStack.pop();
      this._focusKey = this._focusStack.at(-1) || "";
    } else {
      this._focusStack = [];
      this._focusKey = "";
    }
    this._focusExpandedSteps?.clear?.();
    this._focusExpandedSubtasks?.clear?.();
    this._lastRenderSig = "";
    this._pushNavSnapshot();
    if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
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

  _renderFocusStage(itemsAll, profilesByKey, pb) {
    const task = itemsAll.find((it) => it.key === this._focusKey);
    if (!task) {
      this._focusKey = "";
      this._focusStack = [];
      if (this._stepRulerEl) this._stepRulerEl.hidden = true;
      if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
      return;
    }
    const { card, refreshBtn, refreshIcon } = renderFocusReview(
      this._stageEl,
      this._stepRulerEl,
      buildBoardFocusReviewArgs(this, task, itemsAll, profilesByKey, pb),
    );
    this._focusRefreshBtn = refreshBtn || null;
    this._focusRefreshIcon = refreshIcon || null;
    if (card) this._cardEls.set(task.key, card);
  }

  _renderSnapshot(snapshot, { force = false } = {}) {
    const rawPb = this._boardSettings();
    const effLayout = this._effectiveLayout(rawPb);
    const pb = this._projectLayoutOverride ? { ...rawPb, ...effLayout } : rawPb;
    const renderSig = computeBoardRenderSig(this, snapshot, pb);
    if (!force && this._lastSnapshot && renderSig === this._lastRenderSig) {
      this._lastSnapshot = snapshot;
      this._syncAltitudeController?.();
      return;
    }
    this._lastRenderSig = renderSig;
    this._lastSnapshot = snapshot;
    const { project, projects, unreadable, logNotes = [] } = snapshot;
    this._renderProjects(projects, project);
    this._displayedProjectId = project?.id || "";
    const isAll = Boolean(project?.isAll);
    if (!this._embedded) syncSidebarProjectHighlight(this.plugin, project, { boardVisible: true });
    syncProjectLayoutButton(this, project, rawPb);

    if (this._openNoteBtn) this._openNoteBtn.hidden = this._embedded || !project?.notePath || isAll;
    if (this._newLogBtn) this._newLogBtn.hidden = !project?.notePath || isAll || typeof this._index?.createProjectLog !== "function";
    if (this._metaBtn) this._metaBtn.hidden = !project || isAll;
    if (this._teamBtn) this._teamBtn.hidden = typeof resolveKernelContext(this.plugin).journal?.openProjectWorkbench !== "function";
    if (this._headSepEl) {
      this._headSepEl.hidden = Boolean(
        this._metaBtn?.hidden && this._openNoteBtn?.hidden && this._newLogBtn?.hidden && this._teamBtn?.hidden,
      );
    }

    applyBoardColumnOrder(this, pb.columnOrder);
    const activeView = this._focusKey ? "focus" : this._viewMode;
    for (const v of BOARD_VIEW_MODES) patchClass(this.contentEl, `is-view-${v}`, activeView === v);
    patchClass(this.contentEl, "is-view-focus", activeView === "focus");
    patchClass(this.contentEl, "is-multiselect", this._selectedKeys.size > 0);
    patchClass(this._overflowBtn, "is-active", activeView === "estimate");
    this.contentEl.dataset.altitude = String(pb.altitude);

    const itemsAllNoAgent = this._filteredItems(snapshot, { ignoreAgent: true });
    const allProfiles = this._buildProfiles(itemsAllNoAgent, pb);
    this._renderAgentBar(itemsAllNoAgent, allProfiles);

    const itemsAll = this._filteredItems(snapshot);
    const profilesByKey = this._buildProfiles(itemsAll, pb);

    // Update view tab counts & active state
    const decisionCount = itemsAll.filter((it) => profilesByKey.get(it.key)?.segment === "attention").length;
    const progressCount = itemsAll.filter((it) => it.column === "doing").length;
    const publishCount = itemsAll.filter((it) => it.column === "todo").length;
    const tabCounts = { decision: decisionCount, progress: progressCount, publish: publishCount };
    for (const [id, btn] of this._tabBtns) {
      const isAct = this._viewMode === id && !this._focusKey;
      patchClass(btn, "is-active", isAct);
      patchAttr(btn, "aria-selected", isAct ? "true" : "false");
      const cnt = tabCounts[id];
      if (cnt > 0) {
        patchText(btn._badgeEl, String(cnt));
        btn._badgeEl.hidden = false;
      } else {
        btn._badgeEl.hidden = true;
      }
    }

    patchText(this._summaryEl, project
      ? (isAll
        ? t("全部项目 · 共 {n} 个任务", { n: itemsAll.length })
        : t("共 {n} 个任务 · 汇总全部日期", { n: itemsAll.length }))
      : t("选择一个项目，查看日记与笔记中的全部关联任务。"));
    const unreadableCount = Array.isArray(unreadable) ? unreadable.length : (Number(unreadable) || 0);
    patchText(this._warningEl, unreadableCount
      ? t("{n} 个笔记未能读取，任务列表可能不完整。", { n: unreadableCount })
      : "");
    this._warningEl.hidden = !unreadableCount;

    this._renderRulerAndPins(project, itemsAll, profilesByKey, pb);
    syncBoardSnapshotMetaAndBulk(this, { project, logNotes, itemsAll, profilesByKey, pb });

    const isBoard = Boolean(project && !this._focusKey && this._viewMode === "board");
    const isList = Boolean(project && !this._focusKey && this._viewMode === "list");
    const isStage = Boolean(project && (this._focusKey || (!isBoard && !isList)));

    this._columnsEl.hidden = !isBoard;
    if (this._listEl) this._listEl.hidden = !isList;
    if (this._stageEl) this._stageEl.hidden = !isStage;

    this._cardEls.clear();
    const handlers = this._cardHandlers();

    if (isBoard || isList) {
      const activeMap = isList ? this._listGroups : this._columns;
      const inactiveMap = isList ? this._columns : this._listGroups;
      for (const [id, activeGroup] of activeMap) {
        const colItems = itemsAll.filter((item) => item.column === id);
        if (id === "done") colItems.sort((a, b) => (Number(b.sortTs) || 0) - (Number(a.sortTs) || 0));
        const visible = id === "done" ? colItems.slice(0, this._doneLimit) : colItems;
        const inactiveGroup = inactiveMap?.get(id);
        if (inactiveGroup) inactiveGroup.cards.empty();

        patchText(activeGroup.count, colItems.length);
        activeGroup.empty.hidden = visible.length > 0;
        if (activeGroup.moreBtn) {
          const remaining = colItems.length - visible.length;
          activeGroup.moreBtn.hidden = remaining <= 0;
          if (remaining > 0) patchText(activeGroup.moreBtn, t("显示更多（还有 {n} 条）", { n: remaining }));
        }
        reconcileKeyed(activeGroup.cards, visible, {
          keyOf: (task) => task.key,
          create: (task) => {
            const card = createBoardCard(activeGroup.cards, handlers);
            this._cardEls.set(task.key, card);
            updateBoardCard(card, task, this._buildCardContext(task, profilesByKey, pb));
            return card;
          },
          update: (card, task) => {
            this._cardEls.set(task.key, card);
            updateBoardCard(card, task, this._buildCardContext(task, profilesByKey, pb));
          },
        });
      }
    } else if (isStage) {
      for (const grp of [...this._columns.values(), ...this._listGroups.values()]) grp.cards.empty();
      this._renderStageView(project, projects, itemsAll, profilesByKey, pb);
    } else {
      for (const grp of [...this._columns.values(), ...this._listGroups.values()]) grp.cards.empty();
      this._stageEl?.empty?.();
    }

    this._syncAltitudeController?.();
  }

  _showUndoToast(message, onUndo) {
    this._toastTimer = showUndoToast(this._toastEl, this._timers, this._toastTimer, { message, onUndo });
  }

  async _undoDecisionRecord(rec) {
    const snap = this._lastSnapshot;
    const all = [...(snap?.tasks || []), ...(snap?.externalSessions || [])];
    const target = all.find((t0) => (rec.blockId && t0.blockId === rec.blockId && t0.sourcePath === rec.sourcePath)
      || t0.key === rec.key
      || (t0.sourcePath === rec.sourcePath && t0.title === rec.title));
    if (!target || target.kind === "session") return;
    this._sessionDecided = this._sessionDecided.filter((x) => x.id !== rec.id);
    const card = this._cardEls.get(target.key) || { _task: target, _statusEl: { value: rec.prevKw } };
    await this._setStatus(card, rec.prevKw);
  }

  async _openSource(card) {
    const task = card._task;
    if (task?.kind === "session") {
      if (task.session) resolveKernelContext(this.plugin).delegation?.openConversation?.(task.session);
      return;
    }
    try {
      const targetLeaf = await this._index.openSource(task);
      recordBoardJumpBack(this.plugin, {
        boardLeaf: this.leaf,
        targetLeaf,
        projectId: this._lastSnapshot?.project?.id || "",
        viewMode: this._viewMode,
        cardKey: task.key,
        cardTitle: task.title,
      });
      this._taskErrors.delete(task.key);
    } catch (error) {
      this._taskErrors.set(task.key, t("打开任务来源失败：{error}", { error: error?.message || String(error) }));
    }
    if (!this._closed && this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
  }

  async _setStatus(card, forcedKeyword = "") {
    const task = card._task;
    if (!task || task.kind === "session") return false;
    const keyword = forcedKeyword || card._statusEl.value;
    if (task.conflict || this._saving.has(task.key) || keyword === task.kw) return false;
    this._saving.add(task.key);
    this._taskErrors.delete(task.key);
    const pb = this._boardSettings();
    if (card?._crumbEl && card?._statusEl && this._lastSnapshot) {
      updateBoardCard(card, task, this._buildCardContext(task, this._buildProfiles([task], pb), pb));
    }
    let succeeded = false;
    try {
      await this._index.setStatus(task, keyword);
      succeeded = true;
    } catch (error) {
      this._taskErrors.set(task.key, t("更新任务状态失败：{error}", { error: error?.message || String(error) }));
    } finally {
      this._saving.delete(task.key);
      if (!this._closed) {
        if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
        await this.refresh();
      }
    }
    return succeeded;
  }

  async _commitStatus(card, keyword, { undoable = true } = {}) {
    const task = card?._task;
    if (!task) return false;
    if (task.kind === "session") {
      const proj = this._resolveWritableProject(task.projectId || "");
      if (!proj) {
        patchText(this._errorEl, t("请先选择一个可写入的项目，再将外部会话记入任务"));
        this._errorEl.hidden = false;
        return false;
      }
      const cleanTitle = task.title || task.sid || t("未命名会话");
      const sid = task.sid || task.session?.sid || "";
      const ok = await this._index.addTodo(proj, cleanTitle, { keyword, agent: task.agent || "", sid });
      if (!ok) return false;
      patchText(this._errorEl, "");
      this._errorEl.hidden = true;
      if (!this._closed) await this.refresh();
      if (undoable) {
        this._showUndoToast(t("已将「{title}」记入任务并设为 {kw}", { title: truncate(cleanTitle, 20), kw: keyword }));
      }
      return true;
    }
    const prevKw = task.kw;
    const ok = await this._setStatus(card, keyword);
    if (!ok) return false;
    const rec = {
      id: `${Date.now()}-${Math.random()}`,
      key: task.key,
      title: task.title,
      sourcePath: task.sourcePath,
      blockId: task.blockId,
      prevKw,
      nextKw: keyword,
      at: Date.now(),
    };
    this._sessionDecided.push(rec);
    if (undoable) {
      this._showUndoToast(
        t("已将「{title}」设为 {kw}", { title: truncate(task.title, 20), kw: keyword }),
        () => this._undoDecisionRecord(rec),
      );
    }
    return true;
  }
}

export async function syncOpenProjectTaskBoard(plugin, { project = "", cwd = "", notePath = "", viewMode = "" } = {}) {
  const leaf = plugin?.app?.workspace?.getLeavesOfType?.(PROJECT_TASK_BOARD_TYPE)?.[0];
  if (!leaf?.view?.setState) return null;
  await leaf.view.setState({ project, cwd, notePath, ...(BOARD_VIEW_MODES.includes(viewMode) ? { viewMode } : {}) });
  return leaf;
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
