// Cross-note project command workbench DOM layout builder.

import { t } from "../../i18n.js";
import { createBoardSearchBar } from "./project-board-search-bar.js";

export function buildBoardLayout(board, {
  columnTargetKw,
  donePageSize,
  buildBoardHeader,
  createBoardColumnGroup,
  getBoardColumns,
  mountAltitudeControl,
  bindBoardKeyboard,
}) {
  const root = board.contentEl;
  root.empty();
  root.addClass("ad-view", "ad-project-task-board");
  if (board._embedded) root.addClass("is-embedded");

  const sticky = root.createDiv({ cls: "ad-ptb-sticky" });
  buildBoardHeader(board, sticky, { donePageSize });

  const navRow = sticky.createDiv({ cls: "ad-ptb-tabs-row" });
  board._tabBarEl = navRow.createDiv({ cls: "ad-ptb-tabs", attr: { role: "tablist", "aria-label": t("视图") } });
  board._tabBtns = new Map();
  board._rebuildTabBar();
  board._boardModeBtn = board._tabBtns.get("board");
  board._listModeBtn = board._tabBtns.get("list");

  const filters = sticky.createDiv({ cls: "ad-project-task-board__filters" });
  board._addTodoEl = filters.createEl("input", {
    cls: "ad-input ad-project-task-board__quickadd",
    attr: { type: "text", placeholder: t("添加 TODO 到项目笔记（回车）…") },
  });
  board._addTodoEl.hidden = typeof board._index?.addTodo !== "function";
  board._addTodoEl.addEventListener("keydown", async (e) => {
    if (e.key !== "Enter" || e.isComposing) return;
    if (!board._addTodoEl.value.trim()) return;
    e?.preventDefault?.();
    await board._submitQuickTodo();
  });

  board._searchBar = createBoardSearchBar(filters, {
    timers: board._timers,
    initialValue: board._searchQuery || "",
    onQueryChange: (q) => board._setSearchQuery(q),
    onStepHit: (delta) => board._stepSearchHit(delta),
  });
  board._searchInputEl = board._searchBar.input;

  board._sourceFilterEl = filters.createEl("select", { cls: "ad-select ad-select--xs" });
  for (const [val, text] of [
    ["all", t("全部来源")],
    ["project", t("仅项目笔记")],
    ["journal", t("仅日记与关联笔记")],
    ["session", t("仅外部会话")],
  ]) {
    board._sourceFilterEl.createEl("option", { text, value: val });
  }
  board._sourceFilterEl.value = board._sourceFilter;
  board._sourceFilterEl.addEventListener("change", () => {
    board._sourceFilter = board._sourceFilterEl.value || "all";
    if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
  });

  const extLabel = filters.createEl("label", { cls: "ad-project-task-board__toggle" });
  board._extToggleEl = extLabel.createEl("input", { attr: { type: "checkbox" } });
  board._extToggleEl.checked = board._includeExternal;
  board._extToggleEl.addEventListener("change", () => {
    board._includeExternal = Boolean(board._extToggleEl.checked);
    void board.refresh();
  });
  extLabel.createSpan({ text: t("含外部会话") });

  board._agentBarEl = sticky.createDiv({ cls: "ad-ptb-agentbar" });
  board._agentBarEl.hidden = true;

  board._rulerWrap = sticky.createDiv({ cls: "ad-ptb-ruler-wrap" });
  board._rulerWrap.hidden = true;
  board._stepRulerEl = sticky.createDiv({ cls: "ad-ptb-step-ruler" });
  board._stepRulerEl.hidden = true;
  board._pinDockWrap = sticky.createDiv({ cls: "ad-pin-dock" });
  board._pinDockWrap.hidden = true;
  board._logsEl = sticky.createDiv({ cls: "ad-project-task-board__logs" });
  board._logsEl.hidden = true;
  board._bulkBarEl = sticky.createDiv({ cls: "ad-ptb-bulk" });
  board._bulkBarEl.hidden = true;

  board._summaryEl = root.createDiv({
    cls: "ad-project-task-board__summary",
    text: t("正在读取项目任务…"),
    attr: { role: "status", "aria-live": "polite" },
  });
  board._warningEl = root.createDiv({ cls: "ad-project-task-board__warning", attr: { role: "status" } });
  board._warningEl.hidden = true;
  board._errorEl = root.createDiv({ cls: "ad-project-task-board__error", attr: { role: "alert" } });
  board._errorEl.hidden = true;
  board._searchEmptyEl = root.createDiv({ cls: "ad-ptb-search-empty" });
  board._searchEmptyEl.hidden = true;
  board._searchEmptyTextEl = board._searchEmptyEl.createSpan({ cls: "ad-ptb-search-empty__text" });
  const clearSearchBtn = board._searchEmptyEl.createEl("button", {
    cls: "ad-btn ad-btn--xs",
    text: t("清空搜索"),
    attr: { type: "button" },
  });
  clearSearchBtn.addEventListener("click", () => board._setSearchQuery(""));

  board._columnsEl = root.createDiv({ cls: "ad-project-task-board__columns", attr: { "aria-label": t("项目任务看板"), "data-ad-scroll": "x" } });
  board._listEl = root.createDiv({ cls: "ad-project-task-board__list", attr: { "aria-label": t("项目任务列表"), "data-ad-scroll": "y" } });
  board._listEl.hidden = true;
  board._stageEl = root.createDiv({ cls: "ad-ptb-stage", attr: { "data-ad-scroll": "y" } });
  board._stageEl.hidden = true;
  board._toastEl = root.createDiv({ cls: "ad-ptb-toast", attr: { role: "status", "aria-live": "polite" } });
  board._toastEl.hidden = true;

  board._columns = new Map();
  board._listGroups = new Map();

  const initialCols = board._boardSettings().columnOrder;
  board._appliedColumnOrder = initialCols.join(",");
  const buildGroup = (host, column, sectionCls, titleCls, orientation) => createBoardColumnGroup(host, column, {
    sectionCls,
    titleCls,
    orientation,
    getDraggingCard: () => board._draggingCard,
    clearDraggingCard: () => { board._draggingCard = null; },
    onDropColumn: async (card, colId) => {
      const targetKw = columnTargetKw[colId];
      if (targetKw) await board._commitStatus(card, targetKw, { undoable: true });
    },
    getDraggingColumn: () => board._draggingColumn,
    setDraggingColumn: (id) => { board._draggingColumn = id || ""; },
    onReorderColumn: (src, dst, after) => board._reorderColumn(src, dst, after),
    onShowMore: () => {
      board._doneLimit += donePageSize;
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
  });

  for (const column of getBoardColumns(initialCols)) {
    board._columns.set(column.id, buildGroup(board._columnsEl, column, "ad-project-task-board__column", "ad-project-task-board__column-title", "horizontal"));
    board._listGroups.set(column.id, buildGroup(board._listEl, column, "ad-project-task-board__list-group", "ad-project-task-board__list-title", "vertical"));
  }
  board._altitudeController = mountAltitudeControl({
    root,
    inlineHost: board._inlineAltitudeEl,
    embedded: board._embedded,
    getState: () => {
      const pb = board._boardSettings();
      const scopeKeys = [...board._selectedKeys];
      return {
        altitude: scopeKeys.length ? board._effectiveAltitude(scopeKeys[0]) : board._effectiveLayout(pb).altitude,
        scopeCount: scopeKeys.length,
        collapsed: Boolean(pb.altitudeDock?.collapsed),
        viewMode: board._focusKey ? "focus" : board._viewMode,
      };
    },
    onChangeAltitude: (level) => board._setAltitude(level),
    onToggleCollapse: () => board._mutateBoardSettings((pb) => {
      pb.altitudeDock.collapsed = !pb.altitudeDock.collapsed;
    }, { rerender: true }),
    onClearScope: () => {
      board._selectedKeys.clear();
      board._selectedBarKey = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
  });
  board._keyCleanup = bindBoardKeyboard(root, {
    onFocusSearch: () => board._searchBar?.focus?.(),
    onSetAltitude: (level) => board._setAltitude(level),
    onMoveSelection: (delta) => board._moveSelection(delta),
    onFocusSelected: () => {
      if (board._focusKey) return false;
      const targetKey = board._selectedKeys.size === 1
        ? [...board._selectedKeys][0]
        : (board._focusedCardKey && board._cardEls.has(board._focusedCardKey) ? board._focusedCardKey : "");
      if (!targetKey) return false;
      board._focusKey = targetKey;
      board._pushNavSnapshot();
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      return true;
    },
    onEscape: () => {
      if (board._focusKey) {
        board._focusKey = "";
        board._pushNavSnapshot();
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
        return true;
      }
      if (board._searchQuery) {
        board._setSearchQuery("");
        return true;
      }
      if (board._selectedKeys.size > 0 || board._focusedCardKey) {
        board._selectedKeys.clear();
        board._focusedCardKey = "";
        board._selectedBarKey = "";
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
        return true;
      }
      return false;
    },
  });
  root.addEventListener("click", (e) => {
    if (!board._selectedKeys.size) return;
    if (e?.target?.closest?.(".ad-ptb-card, .ad-altitude-dock, .ad-ptb-inline-alt, .ad-ruler, button, input, select, textarea, a")) return;
    board._selectedKeys.clear();
    board._selectedBarKey = "";
    if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
  });
  board._syncNavButtons();
}
