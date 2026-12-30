// Snapshot filtering, profile projection, stage/focus dispatch, and DOM reconciliation for Project Task Board.
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { BOARD_VIEW_MODES, taskAttentionProfile } from "../../projects/attention-model.js";
import { createBoardCard, updateBoardCard } from "./project-board-cards.js";
import { syncSidebarProjectHighlight } from "./board-jump-bridge.js";
import { applyBoardColumnOrder, syncProjectLayoutButton } from "./board-layout-persistence.js";
import { computeBoardSearchState } from "./project-board-ruler-bridge.js";
import { addBoardTodoForProject } from "../modals/project-todo-modal.js";
import { resolveWipLimit } from "../../delegation/staged-queue.js";
import { patchAttr, patchClass, patchText, reconcileKeyed } from "../../core/ui-reactive.js";
import { canOpenClient } from "../../delegation/workflow.js";

export function filterBoardItems(board, snapshot, { ignoreAgent = false } = {}) {
  const tasks = snapshot.tasks || [];
  const ext = board._includeExternal ? (snapshot.externalSessions || []) : [];
  const all = [...tasks, ...ext];
  return all.filter((item) => {
    if (!ignoreAgent && board._agentFilter !== "all") {
      if (board._agentFilter === "__unassigned__") {
        if (item.agent) return false;
      } else if (item.agent !== board._agentFilter) {
        return false;
      }
    }
    if (board._sourceFilter !== "all") {
      const src = item.kind === "session" ? "session" : (item.sourceType || "journal");
      if (src !== board._sourceFilter) return false;
    }
    return true;
  });
}

export function buildBoardItemProfiles(board, items, pb) {
  const pinnedSet = new Set(pb.pinnedTasks || []);
  const projectName = (!board._lastSnapshot?.project?.isAll && board._lastSnapshot?.project?.name) || "";
  const ctx = resolveKernelContext(board.plugin);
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

export function isBoardRecordsExpanded(board, key) {
  if (board._expanded.has(key)) return true;
  const alt = board._effectiveAltitude(key);
  return alt >= 1 && !board._manualCollapsed.has(key);
}

export function buildBoardCardContext(board, task, profilesByKey, pb) {
  const delCtx = resolveKernelContext(board.plugin).delegation;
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
  const currentProjectName = (!board._lastSnapshot?.project?.isAll && board._lastSnapshot?.project?.name) || "";
  return {
    plugin: board.plugin,
    app: board.app,
    mdComponent: board._mdComponent,
    cardMeta: pb.cardMeta?.[task.key] || null,
    viewMode: board._focusKey ? "focus" : board._viewMode,
    altitude: board._effectiveAltitude(task.key),
    profile: profilesByKey.get(task.key) || taskAttentionProfile(task, {
      projectName: currentProjectName,
      usage: resolveKernelContext(board.plugin).tracking.usage,
      autoTitles: resolveKernelContext(board.plugin).host.settings?.menuBarAutoTitles,
    }),
    showProjectCrumb: Boolean(board._lastSnapshot?.project?.isAll),
    currentProjectName,
    recordsExpanded: isBoardRecordsExpanded(board, task.key),
    manualCollapsed: board._manualCollapsed.has(task.key),
    inPlaceExpanded: board._inPlaceExpanded.has(task.key),
    isPinned: (pb.pinnedTasks || []).includes(task.key),
    selected: board._selectedKeys.has(task.key),
    selectedBar: board._selectedBarKey === task.key,
    saving: board._saving.has(task.key),
    replySaving: board._replySaving.has(task.key),
    replyDraft: board._replyDrafts.get(task.key) || "",
    error: board._taskErrors.get(task.key) || "",
    stepDesc: board._viewMode !== "focus",
    canContinue,
    canContinueClient,
    canDispatch,
    canOpenConv,
    canReassign,
  };
}

export function renderBoardAgentBar(board, itemsAllNoAgent, profilesByKey, { renderAgentBar } = {}) {
  const show = Boolean(board._lastSnapshot?.project && (board._viewMode === "agents" || itemsAllNoAgent.some((it) => it.agent)));
  board._agentFilter = renderAgentBar(board._agentBarEl, itemsAllNoAgent, profilesByKey, {
    show,
    agentFilter: board._agentFilter,
    onSelect: (id) => {
      board._agentFilter = id;
      board._frozenOrder = null;
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
  });
}

export function renderBoardFocusStage(board, itemsAll, profilesByKey, pb, { buildBoardFocusReviewArgs, renderFocusReview } = {}) {
  const task = itemsAll.find((it) => it.key === board._focusKey);
  if (!task) {
    board._focusKey = "";
    board._focusStack = [];
    if (board._stepRulerEl) board._stepRulerEl.hidden = true;
    if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    return;
  }
  const { card, refreshBtn, refreshIcon } = renderFocusReview(
    board._stageEl,
    board._stepRulerEl,
    buildBoardFocusReviewArgs(board, task, itemsAll, profilesByKey, pb),
  );
  board._focusRefreshBtn = refreshBtn || null;
  board._focusRefreshIcon = refreshIcon || null;
  if (card) board._cardEls.set(task.key, card);
}

export function renderBoardStageView(board, project, projects, itemsAll, profilesByKey, pb, stages = {}) {
  const {
    renderDecisionStage,
    renderProgressStage,
    renderPublishStage,
    renderAgentsStage,
    renderEstimateStage,
  } = stages;
  const buildCardContext = (item, opts) => buildBoardCardContext(board, item, profilesByKey, pb, opts);
  const handlers = board._cardHandlers();
  if (board._focusKey && typeof board._renderFocusStage === "function") {
    board._renderFocusStage(itemsAll, profilesByKey, pb);
    return;
  }
  if (board._viewMode === "decision") {
    renderDecisionStage(board._stageEl, {
      itemsScoped: itemsAll,
      profilesByKey,
      pb,
      frozenOrder: board._frozenOrder,
      cardEls: board._cardEls,
      handlers,
      buildCardContext,
      sessionDecided: board._sessionDecided,
      onUndoDecision: (rec) => void board._undoDecisionRecord(rec),
    });
  } else if (board._viewMode === "progress") {
    renderProgressStage(board._stageEl, {
      itemsScoped: itemsAll,
      wipLimit: resolveWipLimit(resolveKernelContext(board.plugin).host?.settings || {}),
      altitude: board._effectiveAltitude(),
      cardEls: board._cardEls,
      handlers,
      buildCardContext,
    });
  } else if (board._viewMode === "publish") {
    renderPublishStage(board._stageEl, {
      project,
      projects,
      itemsScoped: itemsAll,
      publishDraft: board._publishDraft,
      resolveWritableProject: (id) => board._resolveWritableProject(id),
      onAddTodo: async (targetProj, val, opts) => addBoardTodoForProject(board, targetProj, val, opts),
      openWorkbench: resolveKernelContext(board.plugin).journal?.openProjectWorkbench,
      onError: (error) => {
        patchText(board._errorEl, error?.message || String(error));
        board._errorEl.hidden = false;
      },
      cardEls: board._cardEls,
      handlers,
      buildCardContext,
    });
  } else if (board._viewMode === "agents") {
    renderAgentsStage(board._stageEl, {
      itemsScoped: itemsAll,
      profilesByKey,
      settledOpenSet: board._agentsSettledOpen,
      onToggleSettled: (id) => {
        if (board._agentsSettledOpen.has(id)) board._agentsSettledOpen.delete(id);
        else board._agentsSettledOpen.add(id);
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      },
      cardEls: board._cardEls,
      handlers,
      buildCardContext,
    });
  } else if (board._viewMode === "estimate") {
    renderEstimateStage(board._stageEl, {
      itemsScoped: itemsAll,
      cardMeta: pb.cardMeta || {},
      cardEls: board._cardEls,
      handlers,
      buildCardContext,
      createCard: createBoardCard,
      updateCard: updateBoardCard,
      onQuickEstimate: (item, mins) => board._setCardEstimate(item, mins),
    });
  }
}

export function renderBoardSnapshot(board, snapshot, { force = false, computeBoardRenderSig, syncBoardSnapshotMetaAndBulk } = {}) {
  const rawPb = board._boardSettings();
  const effLayout = board._effectiveLayout(rawPb);
  const pb = board._projectLayoutOverride ? { ...rawPb, ...effLayout } : rawPb;
  const renderSig = computeBoardRenderSig(board, snapshot, pb);
  if (!force && board._lastSnapshot && renderSig === board._lastRenderSig) {
    board._lastSnapshot = snapshot;
    board._syncAltitudeController?.();
    return;
  }
  board._lastRenderSig = renderSig;
  board._lastSnapshot = snapshot;
  const { project, projects, unreadable, logNotes = [] } = snapshot;
  board._renderProjects(projects, project);
  board._displayedProjectId = project?.id || "";
  const isAll = Boolean(project?.isAll);
  if (!board._embedded) syncSidebarProjectHighlight(board.plugin, project, { boardVisible: true });
  syncProjectLayoutButton(board, project, rawPb);

  if (board._openNoteBtn) board._openNoteBtn.hidden = board._embedded || !project?.notePath || isAll;
  if (board._newLogBtn) board._newLogBtn.hidden = !project?.notePath || isAll || typeof board._index?.createProjectLog !== "function";
  if (board._metaBtn) board._metaBtn.hidden = !project || isAll;
  if (board._teamBtn) board._teamBtn.hidden = typeof resolveKernelContext(board.plugin).journal?.openProjectWorkbench !== "function";
  if (board._headSepEl) {
    board._headSepEl.hidden = Boolean(
      board._metaBtn?.hidden && board._openNoteBtn?.hidden && board._newLogBtn?.hidden && board._teamBtn?.hidden,
    );
  }

  applyBoardColumnOrder(board, pb.columnOrder);
  const activeView = board._focusKey ? "focus" : board._viewMode;
  for (const v of BOARD_VIEW_MODES) patchClass(board.contentEl, `is-view-${v}`, activeView === v);
  patchClass(board.contentEl, "is-view-focus", activeView === "focus");
  patchClass(board.contentEl, "is-multiselect", board._selectedKeys.size > 0);
  patchClass(board._overflowBtn, "is-active", activeView === "estimate");
  board.contentEl.dataset.altitude = String(pb.altitude);

  const itemsAllNoAgent = board._filteredItems(snapshot, { ignoreAgent: true });
  const allProfiles = board._buildProfiles(itemsAllNoAgent, pb);
  board._renderAgentBar(itemsAllNoAgent, allProfiles);

  const itemsAll = board._filteredItems(snapshot);
  const profilesByKey = board._buildProfiles(itemsAll, pb);
  if (!snapshot.loading) void board._ensureTimelineExtras(snapshot, pb);
  const searchState = computeBoardSearchState(itemsAll, board._timelineExtras, board._searchQuery);
  const displayItems = searchState.active
    ? itemsAll.filter((it) => searchState.hitKeys.has(it.key))
    : itemsAll;

  // Update view tab counts & active state
  const decisionCount = displayItems.filter((it) => profilesByKey.get(it.key)?.segment === "attention").length;
  const progressCount = displayItems.filter((it) => it.column === "doing").length;
  const publishCount = displayItems.filter((it) => it.column === "todo").length;
  const tabCounts = { decision: decisionCount, progress: progressCount, publish: publishCount };
  for (const [id, btn] of board._tabBtns) {
    const isAct = board._viewMode === id && !board._focusKey;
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

  patchText(board._summaryEl, project
    ? (snapshot.loading
      ? t("正在读取项目任务…")
      : (searchState.active
        ? t("命中 {m} / 共 {n} 个任务", { m: displayItems.length, n: itemsAll.length })
        : (isAll
          ? t("全部项目 · 共 {n} 个任务", { n: itemsAll.length })
          : t("共 {n} 个任务 · 汇总全部日期", { n: itemsAll.length }))))
    : t("选择一个项目，查看日记与笔记中的全部关联任务。"));
  const unreadableCount = Array.isArray(unreadable) ? unreadable.length : (Number(unreadable) || 0);
  patchText(board._warningEl, unreadableCount
    ? t("{n} 个笔记未能读取，任务列表可能不完整。", { n: unreadableCount })
    : "");
  board._warningEl.hidden = !unreadableCount;
  if (board._searchEmptyEl) {
    const showSearchEmpty = Boolean(project && !board._focusKey && !snapshot.loading && searchState.active && displayItems.length === 0);
    board._searchEmptyEl.hidden = !showSearchEmpty;
    if (showSearchEmpty) {
      patchText(board._searchEmptyTextEl, t("没有匹配「{q}」的任务", { q: searchState.query }));
    }
  }

  board._renderRulerAndPins(project, itemsAll, profilesByKey, pb, searchState);
  syncBoardSnapshotMetaAndBulk(board, { project, logNotes, itemsAll: displayItems, profilesByKey, pb });

  const isBoard = Boolean(project && !board._focusKey && board._viewMode === "board");
  const isList = Boolean(project && !board._focusKey && board._viewMode === "list");
  const isStage = Boolean(project && (board._focusKey || (!isBoard && !isList)));

  board._columnsEl.hidden = !isBoard;
  if (board._listEl) board._listEl.hidden = !isList;
  if (board._stageEl) board._stageEl.hidden = !isStage;

  board._cardEls.clear();
  const handlers = board._cardHandlers();

  if (isBoard || isList) {
    const activeMap = isList ? board._listGroups : board._columns;
    const inactiveMap = isList ? board._columns : board._listGroups;
    for (const [id, activeGroup] of activeMap) {
      const colItems = displayItems.filter((item) => item.column === id);
      if (id === "done") colItems.sort((a, b) => (Number(b.sortTs) || 0) - (Number(a.sortTs) || 0));
      const visible = id === "done" ? colItems.slice(0, board._doneLimit) : colItems;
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
          board._cardEls.set(task.key, card);
          updateBoardCard(card, task, buildBoardCardContext(board, task, profilesByKey, pb));
          return card;
        },
        update: (card, task) => {
          board._cardEls.set(task.key, card);
          updateBoardCard(card, task, buildBoardCardContext(board, task, profilesByKey, pb));
        },
      });
    }
  } else if (isStage) {
    for (const grp of [...board._columns.values(), ...board._listGroups.values()]) grp.cards.empty();
    board._renderStageView(project, projects, board._focusKey ? itemsAll : displayItems, profilesByKey, pb);
  } else {
    for (const grp of [...board._columns.values(), ...board._listGroups.values()]) grp.cards.empty();
    board._stageEl?.empty?.();
  }

  board._syncAltitudeController?.();
}
