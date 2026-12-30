// Board state initialization, navigation history, quick-add/log/status actions, and search/timeline controls.
import { truncate } from "../../constants.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { BOARD_VIEW_MODES } from "../../projects/attention-model.js";
import { updateBoardCard } from "./project-board-cards.js";
import { jumpBoardToKey, jumpBoardToTimelineEvent } from "./project-board-ruler-bridge.js";
import { TodoProjectPickerModal, addBoardTodoForProject } from "../modals/project-todo-modal.js";
import { patchText } from "../../core/ui-reactive.js";

export const DONE_PAGE_SIZE = 30;

// Board state shared by the workspace view and the embedded panel.
export function initBoardState(board, plugin, { selection = {}, viewMode = "board", embedded = false } = {}) {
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
  board._searchQuery = "";
  board._searchHitIndex = 0;
  board._searchOrderedHits = [];
  board._searchHitEventMap = new Map();
  board._searchHitKeys = new Set();
  board._timelineCollector = null;
  board._timelineExtras = { btw: [], memories: [] };
  board._timelineExtrasSig = "";
  board._timelineReqKey = "";
  board._timelineLoadSeq = 0;
  board._bucketCycle = null;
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

export function syncBoardNavButtons(board) {
  if (board._navBackBtn) board._navBackBtn.disabled = board._navIndex <= 0;
  if (board._navFwdBtn) board._navFwdBtn.disabled = board._navIndex < 0 || board._navIndex >= board._navHistory.length - 1;
}

export function pushBoardNavSnapshot(board) {
  if (board._replayingNav) return;
  const entry = {
    project: board._selection?.project || "",
    cwd: board._selection?.cwd || "",
    notePath: board._selection?.notePath || "",
    viewMode: board._viewMode,
    agentFilter: board._agentFilter,
    focusKey: board._focusKey,
  };
  const cur = board._navHistory[board._navIndex];
  if (cur && JSON.stringify(cur) === JSON.stringify(entry)) {
    syncBoardNavButtons(board);
    return;
  }
  board._navHistory = board._navHistory.slice(0, board._navIndex + 1);
  board._navHistory.push(entry);
  if (board._navHistory.length > 30) board._navHistory.shift();
  board._navIndex = board._navHistory.length - 1;
  syncBoardNavButtons(board);
}

export async function stepBoardNav(board, delta) {
  const nextIdx = board._navIndex + delta;
  if (nextIdx < 0 || nextIdx >= board._navHistory.length) return;
  const entry = board._navHistory[nextIdx];
  board._navIndex = nextIdx;
  board._replayingNav = true;
  try {
    const projChanged = (entry.project || "") !== (board._selection?.project || "");
    board._selection = { project: entry.project, cwd: entry.cwd, notePath: entry.notePath };
    board._viewMode = entry.viewMode || "board";
    board._agentFilter = entry.agentFilter || "all";
    board._focusKey = entry.focusKey || "";
    board._frozenOrder = null;
    syncBoardNavButtons(board);
    if (projChanged) await board.refresh();
    else if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
  } finally {
    board._replayingNav = false;
  }
}

export function setBoardAltitude(board, level) {
  const next = [0, 1, 2].includes(level) ? level : 0;
  if (board._selectedKeys.size > 0) {
    for (const key of board._selectedKeys) {
      board._cardAltitude.set(key, next);
      board._manualCollapsed.delete(key);
    }
    board._lastRenderSig = "";
    if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    return;
  }
  board._manualCollapsed.clear();
  board._lastRenderSig = "";
  if (board._projectLayoutOverride) {
    board._projectLayoutOverride.altitude = next;
    if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot, { force: true });
    return;
  }
  board._mutateBoardSettings((pb) => { pb.altitude = next; }, { rerender: true });
}

export function moveBoardSelection(board, delta) {
  const keys = [...board._cardEls.keys()];
  if (!keys.length) return;
  const cur = board._focusedCardKey || (board._selectedKeys.size === 1 ? [...board._selectedKeys][0] : "");
  const curIdx = keys.indexOf(cur);
  const nextIdx = curIdx < 0
    ? (delta > 0 ? 0 : keys.length - 1)
    : Math.max(0, Math.min(keys.length - 1, curIdx + delta));
  const nextKey = keys[nextIdx];
  if (!nextKey) return;
  board._focusedCardKey = nextKey;
  board._selectedBarKey = nextKey;
  const card = board._cardEls.get(nextKey);
  card?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });
  if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
}

export function resolveBoardWritableProject(board, explicitId = "") {
  const cur = board._lastSnapshot?.project;
  if (cur && !cur.isAll) return cur;
  const list = board._lastSnapshot?.projects || [];
  if (explicitId) return list.find((p) => p.id === explicitId) || null;
  return list[0] || null;
}

export function canBoardQuickAddTodo(board) {
  if (typeof board._index?.addTodo !== "function") return false;
  const snap = board._lastSnapshot;
  if (!snap?.project) return false;
  if (snap.project.isAll && (snap.projects || []).length > 1) return true;
  return Boolean(board._resolveWritableProject());
}

export async function submitBoardQuickTodo(board) {
  const input = board._addTodoEl;
  if (!input || input.disabled || typeof board._index?.addTodo !== "function") return false;
  const val = input.value.trim();
  if (!val) return false;
  const curSnapshot = board._lastSnapshot;
  const allProjects = curSnapshot?.projects || [];
  if (curSnapshot?.project?.isAll && allProjects.length > 1) {
    new TodoProjectPickerModal(board.app, allProjects, (pickedProj) => {
      if (!pickedProj || !board._addTodoEl) return;
      const latestVal = board._addTodoEl.value.trim() || val;
      board._addTodoEl.disabled = true;
      void addBoardTodoForProject(board, pickedProj, latestVal, {
        onCommitted: () => { if (board._addTodoEl) board._addTodoEl.value = ""; },
      }).catch((error) => {
        patchText(board._errorEl, error?.message || String(error));
        board._errorEl.hidden = false;
      }).finally(() => {
        if (board._addTodoEl) board._addTodoEl.disabled = !board._canQuickAddTodo();
      });
    }).open();
    return false;
  }
  const curProj = curSnapshot?.project ? board._resolveWritableProject() : null;
  if (!curProj) return false;
  input.disabled = true;
  try {
    return await addBoardTodoForProject(board, curProj, val, {
      onCommitted: () => { input.value = ""; },
    });
  } catch (error) {
    patchText(board._errorEl, error?.message || String(error));
    board._errorEl.hidden = false;
    return false;
  } finally {
    if (board._addTodoEl) board._addTodoEl.disabled = !board._canQuickAddTodo();
  }
}

export async function createBoardProjectLog(board) {
  const proj = board._lastSnapshot?.project;
  if (!proj || proj.isAll || typeof board._index?.createProjectLog !== "function" || !board._newLogBtn) return;
  board._newLogBtn.disabled = true;
  try {
    await board._index.createProjectLog(proj);
    patchText(board._errorEl, "");
    board._errorEl.hidden = true;
    if (!board._closed) await board.refresh();
  } catch (error) {
    patchText(board._errorEl, error?.message || String(error));
    board._errorEl.hidden = false;
  } finally {
    board._newLogBtn.disabled = false;
  }
}

export function setBoardSearchQuery(board, query = "") {
  const next = String(query ?? "");
  if (board._searchQuery === next) return;
  board._searchQuery = next;
  board._searchHitIndex = 0;
  board._bucketCycle = null;
  board._frozenOrder = null;
  board._lastRenderSig = "";
  board._searchBar?.sync?.(next);
  if (board._lastSnapshot) {
    void ensureBoardTimelineExtras(board, board._lastSnapshot);
    board._renderSnapshot(board._lastSnapshot);
  }
}

export function stepBoardSearchHit(board, delta = 1) {
  const hits = board._searchOrderedHits || [];
  if (!hits.length) return false;
  const step = Number(delta) < 0 ? -1 : 1;
  const nextIdx = (((Number(board._searchHitIndex) || 0) + step) % hits.length + hits.length) % hits.length;
  board._searchHitIndex = nextIdx;
  const key = hits[nextIdx];
  board._selectedBarKey = key;
  board._lastRenderSig = "";
  const ev = board._searchHitEventMap?.get?.(key);
  if (ev) return jumpBoardToTimelineEvent(board, ev);
  return jumpBoardToKey(board, key);
}

export async function ensureBoardTimelineExtras(board, snapshot = board._lastSnapshot, pbOverride = null) {
  if (board._closed || !snapshot?.project || !board._timelineCollector) return;
  const rawPb = pbOverride || board._boardSettings();
  const eff = board._effectiveLayout(rawPb);
  const rulerMode = eff.rulerMode === "time" ? "time" : "status";
  const query = String(board._searchQuery || "").trim();
  if (rulerMode === "status" && !query) return;
  const layers = eff.rulerLayers || { btw: true, memories: true };
  const reqKey = JSON.stringify([
    snapshot.project.id,
    board._index?.revision || 0,
    (snapshot.tasks || []).length,
    rulerMode,
    Boolean(query),
    Boolean(layers.btw),
    Boolean(layers.memories),
  ]);
  if (board._timelineReqKey === reqKey) return;
  board._timelineReqKey = reqKey;
  const seq = ++board._timelineLoadSeq;
  try {
    const res = await board._timelineCollector.collect(snapshot.project, {
      projects: snapshot.projects || [],
      tasks: snapshot.tasks || [],
      rulerMode,
      searchQuery: query,
      includeBtw: rulerMode === "time" ? Boolean(layers.btw) : true,
      includeMemories: rulerMode === "time" ? Boolean(layers.memories) : true,
    });
    if (board._closed || seq !== board._timelineLoadSeq || res?.skipped) return;
    const btw = Array.isArray(res?.btw) ? res.btw : [];
    const memories = Array.isArray(res?.memories) ? res.memories : [];
    const sig = `${btw.map((x) => `${x.key}:${x.ts}`).join(",")}|${memories.map((x) => `${x.key}:${x.ts}`).join(",")}`;
    board._timelineExtras = { btw, memories };
    if (sig !== board._timelineExtrasSig) {
      board._timelineExtrasSig = sig;
      board._lastRenderSig = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    }
  } catch { /* best-effort timeline overlays never block core board */ }
}

export function zoomBoardIntoCard(board, key) {
  if (!key) return;
  if (!board._focusStack.includes(key)) board._focusStack.push(key);
  else board._focusStack = board._focusStack.slice(0, board._focusStack.indexOf(key) + 1);
  board._focusKey = key;
  board._focusExpandedSteps?.clear?.();
  board._focusExpandedSubtasks?.clear?.();
  board._lastRenderSig = "";
  pushBoardNavSnapshot(board);
  if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
}

export function exitBoardZoomFocus(board, targetIdx = -1) {
  if (targetIdx >= 0 && targetIdx < board._focusStack.length) {
    board._focusStack = board._focusStack.slice(0, targetIdx + 1);
    board._focusKey = board._focusStack.at(-1) || "";
  } else if (board._focusStack.length > 1) {
    board._focusStack.pop();
    board._focusKey = board._focusStack.at(-1) || "";
  } else {
    board._focusStack = [];
    board._focusKey = "";
  }
  board._focusExpandedSteps?.clear?.();
  board._focusExpandedSubtasks?.clear?.();
  board._lastRenderSig = "";
  pushBoardNavSnapshot(board);
  if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
}

export async function undoBoardDecisionRecord(board, rec) {
  const snap = board._lastSnapshot;
  const all = [...(snap?.tasks || []), ...(snap?.externalSessions || [])];
  const target = all.find((t0) => (rec.blockId && t0.blockId === rec.blockId && t0.sourcePath === rec.sourcePath)
    || t0.key === rec.key
    || (t0.sourcePath === rec.sourcePath && t0.title === rec.title));
  if (!target || target.kind === "session") return;
  board._sessionDecided = board._sessionDecided.filter((x) => x.id !== rec.id);
  const card = board._cardEls.get(target.key) || { _task: target, _statusEl: { value: rec.prevKw } };
  await setBoardCardStatus(board, card, rec.prevKw);
}

export async function openBoardCardSource(board, card) {
  const task = card._task;
  if (task?.kind === "session") {
    if (task.session) resolveKernelContext(board.plugin).delegation?.openConversation?.(task.session);
    return;
  }
  try {
    const targetLeaf = await board._index.openSource(task);
    board._recordJumpBack({ targetLeaf, cardKey: task.key, cardTitle: task.title });
    board._taskErrors.delete(task.key);
  } catch (error) {
    board._taskErrors.set(task.key, t("打开任务来源失败：{error}", { error: error?.message || String(error) }));
  }
  if (!board._closed && board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
}

export async function setBoardCardStatus(board, card, forcedKeyword = "") {
  const task = card._task;
  if (!task || task.kind === "session") return false;
  const keyword = forcedKeyword || card._statusEl.value;
  if (task.conflict || board._saving.has(task.key) || keyword === task.kw) return false;
  board._saving.add(task.key);
  board._taskErrors.delete(task.key);
  const pb = board._boardSettings();
  if (card?._crumbEl && card?._statusEl && board._lastSnapshot) {
    updateBoardCard(card, task, board._buildCardContext(task, board._buildProfiles([task], pb), pb));
  }
  let succeeded = false;
  try {
    await board._index.setStatus(task, keyword);
    succeeded = true;
  } catch (error) {
    board._taskErrors.set(task.key, t("更新任务状态失败：{error}", { error: error?.message || String(error) }));
  } finally {
    board._saving.delete(task.key);
    if (!board._closed) {
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      await board.refresh();
    }
  }
  return succeeded;
}

export async function commitBoardCardStatus(board, card, keyword, { undoable = true } = {}) {
  const task = card?._task;
  if (!task) return false;
  if (task.kind === "session") {
    const proj = resolveBoardWritableProject(board, task.projectId || "");
    if (!proj) {
      patchText(board._errorEl, t("请先选择一个可写入的项目，再将外部会话记入任务"));
      board._errorEl.hidden = false;
      return false;
    }
    const cleanTitle = task.title || task.sid || t("未命名会话");
    const sid = task.sid || task.session?.sid || "";
    const ok = await board._index.addTodo(proj, cleanTitle, { keyword, agent: task.agent || "", sid });
    if (!ok) return false;
    patchText(board._errorEl, "");
    board._errorEl.hidden = true;
    if (!board._closed) await board.refresh();
    if (undoable) {
      board._showUndoToast(t("已将「{title}」记入任务并设为 {kw}", { title: truncate(cleanTitle, 20), kw: keyword }));
    }
    return true;
  }
  const prevKw = task.kw;
  const ok = await setBoardCardStatus(board, card, keyword);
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
  board._sessionDecided.push(rec);
  if (undoable) {
    board._showUndoToast(
      t("已将「{title}」设为 {kw}", { title: truncate(task.title, 20), kw: keyword }),
      () => undoBoardDecisionRecord(board, rec),
    );
  }
  return true;
}
