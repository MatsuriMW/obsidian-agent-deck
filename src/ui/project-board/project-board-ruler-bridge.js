// Project Task Board ruler bridge: dual-mode (Status | Time Texture) rendering,
// live search hit projection, hit stepping, and multi-target jump routing.

import { Menu } from "obsidian";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { resolveEffectiveDayCutoff } from "../../journal/spiral-compat.js";
import {
  bucketTimeAxisEvents,
  buildDayBands,
  clampSlotCount,
  normalizeTimeAxisLayers,
  normalizeTimeAxisWindow,
  resolveWindowBounds,
  splitDatedAndUndated,
} from "../../core/attention-time-axis.js";
import { matchBoardSearchItem, tokenizeBoardQuery } from "../../core/board-search-matcher.js";
import {
  MAX_PINNED_ITEMS,
  diffEscalations,
  groupRulerBars,
} from "../../projects/attention-model.js";
import {
  flashRulerTarget,
  hideAttentionRuler,
  renderAttentionRuler,
  renderPinDock,
  runRulerJump,
} from "../attention-ruler/attention-ruler.js";
import { enableMenuSafeTriangle } from "../ui-primitives.js";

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
 * Jump from an Attention Ruler bar, Time-Axis tick, or Pin Dock chip to its matching card/list/conversation.
 */
export function jumpBoardToKey(board, key, { clearSearchIfHidden = false } = {}) {
  const snap = board?._lastSnapshot;
  if (!snap || !key) return false;
  const target = [...(snap.tasks || []), ...(snap.externalSessions || [])].find((it) => it.key === key) || null;
  board._selectedBarKey = key;
  board._focusedCardKey = key;
  if (board._focusKey) {
    board._focusKey = "";
    board._focusStack = [];
  }
  if (clearSearchIfHidden && board._searchQuery && !board._searchHitKeys?.has?.(key)) {
    board._searchQuery = "";
    board._searchHitIndex = 0;
    board._searchBar?.sync?.("");
    board._lastRenderSig = "";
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
 * Jump to any Time-Axis event: board task, external session, `/btw` side-question, or confirmed Dream memory.
 */
export function jumpBoardToTimelineEvent(board, ev) {
  if (!board || !ev) return false;
  if (ev.kind === "task" || ev.kind === "session") {
    return jumpBoardToKey(board, ev.key, { clearSearchIfHidden: true });
  }
  const selectAndRefresh = () => {
    board._selectedBarKey = ev.key || "";
    if (board._lastSnapshot) board._renderSnapshot?.(board._lastSnapshot);
    return true;
  };
  if (ev.kind === "btw") {
    if (ev.taskKey) return jumpBoardToKey(board, ev.taskKey, { clearSearchIfHidden: true });
    if (ev.session) {
      resolveKernelContext(board.plugin).delegation?.openConversation?.(ev.session);
      return selectAndRefresh();
    }
    if (ev.sourcePath) {
      const targetLeaf = board.app?.workspace?.openLinkText?.(ev.sourcePath, "", false);
      Promise.resolve(targetLeaf).then((leaf) => {
        board._recordJumpBack?.({ targetLeaf: leaf, cardKey: ev.key, cardTitle: ev.title });
      }).catch(() => {});
      return selectAndRefresh();
    }
    return false;
  }
  if (ev.kind === "memory" && ev.sourcePath) {
    const targetLeaf = board.app?.workspace?.openLinkText?.(ev.sourcePath, "", false);
    Promise.resolve(targetLeaf).then((leaf) => {
      board._recordJumpBack?.({ targetLeaf: leaf, cardKey: ev.key, cardTitle: ev.title });
    }).catch(() => {});
    return selectAndRefresh();
  }
  return false;
}

/**
 * Evaluate live board search across scoped items and optional timeline extras (/btw + Dream memories).
 */
export function computeBoardSearchState(itemsScoped = [], timelineExtras = null, rawQuery = "") {
  const query = String(rawQuery || "").trim();
  const tokens = tokenizeBoardQuery(query);
  if (!tokens.length) {
    return {
      active: false,
      query: "",
      tokens: [],
      hitKeys: new Set(),
      snippetsByKey: new Map(),
      itemHitCount: 0,
      extraHitCount: 0,
    };
  }
  const hitKeys = new Set();
  const snippetsByKey = new Map();
  let itemHitCount = 0;
  let extraHitCount = 0;

  for (const item of itemsScoped || []) {
    const res = matchBoardSearchItem(item, tokens);
    if (!res.matched) continue;
    hitKeys.add(item.key);
    itemHitCount += 1;
    if (res.snippet) snippetsByKey.set(item.key, res.snippet);
  }
  const extras = [...(timelineExtras?.btw || []), ...(timelineExtras?.memories || [])];
  for (const ev of extras) {
    const res = matchBoardSearchItem(ev, tokens);
    if (!res.matched) continue;
    hitKeys.add(ev.key);
    extraHitCount += 1;
    if (res.snippet) snippetsByKey.set(ev.key, res.snippet);
  }
  return {
    active: true,
    query,
    tokens,
    hitKeys,
    snippetsByKey,
    itemHitCount,
    extraHitCount,
  };
}

function buildBoardTimeEvents(itemsScoped, profilesByKey, timelineExtras) {
  const out = [];
  for (const item of itemsScoped || []) {
    const prof = profilesByKey.get(item.key);
    const ts = Number(item.eventTs ?? item.sortTs) || 0;
    const precision = item.tsPrecision || (ts > 0 ? (item.kind === "session" ? "exact" : "day") : "none");
    out.push({
      key: item.key,
      kind: item.kind === "session" ? "session" : "task",
      layer: item.kind === "session" ? "sessions" : "tasks",
      title: prof?.title || item.title || item.key,
      detail: prof?.detail || item.excerpt || "",
      kw: item.kw || "",
      tone: prof?.tone || "todo",
      colorTone: prof?.colorTone || prof?.tone || "todo",
      stateLabel: prof?.stateLabel || item.runtimeLabel || item.kw || "",
      hasPendingQuestion: Boolean(item.hasPendingQuestion),
      projectName: item.projectName || prof?.projectName || "",
      sourcePath: item.sourcePath || "",
      day: item.day || "",
      ts: precision === "none" ? 0 : ts,
      eventTs: precision === "none" ? 0 : ts,
      tsPrecision: precision,
    });
  }
  for (const ev of timelineExtras?.btw || []) out.push(ev);
  for (const ev of timelineExtras?.memories || []) out.push(ev);
  return out;
}

function updateRulerSetting(board, mutate) {
  board._frozenOrder = null;
  board._lastRenderSig = "";
  if (board._projectLayoutOverride) {
    mutate(board._projectLayoutOverride);
    if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot, { force: true });
  } else {
    board._mutateBoardSettings((s) => mutate(s), { rerender: true });
  }
}

/**
 * Render the Project Task Board Attention Ruler (Status 1:1 or Equal-Time Texture) and Pin Dock.
 */
export function renderBoardRulerSection(board, project, itemsScoped, profilesByKey, pb, searchState = null) {
  const activeView = board._focusKey ? "focus" : board._viewMode;
  if (!project || activeView === "focus") {
    hideAttentionRuler(board._rulerWrap);
    if (board._pinDockWrap && !project) board._pinDockWrap.hidden = true;
    if (!project && board._stepRulerEl) board._stepRulerEl.hidden = true;
    board._searchOrderedHits = [];
    board._searchHitEventMap = new Map();
    board._searchHitKeys = new Set();
    return;
  }
  if (board._stepRulerEl) board._stepRulerEl.hidden = true;

  const isAll = Boolean(project?.isAll);
  const itemByKey = new Map(itemsScoped.map((it) => [it.key, it]));
  const rulerMode = pb.rulerMode === "time" ? "time" : "status";
  const rulerWindow = normalizeTimeAxisWindow(pb.rulerWindow);
  const rulerLayers = normalizeTimeAxisLayers(pb.rulerLayers);
  const searchActive = Boolean(searchState?.active);
  board._searchHitKeys = searchActive ? searchState.hitKeys : new Set();

  const sharedCallbacks = {
    describeProject: isAll ? (bar) => bar.projectName || "" : () => "",
    describeMeta: () => "",
    onModeChange: (nextMode) => {
      if (nextMode !== "status" && nextMode !== "time") return;
      if (rulerMode === nextMode) return;
      board._bucketCycle = null;
      updateRulerSetting(board, (s) => { s.rulerMode = nextMode; });
      if (nextMode === "time") void board._ensureTimelineExtras?.(board._lastSnapshot);
    },
    onWindowChange: (nextWin) => {
      const norm = normalizeTimeAxisWindow(nextWin);
      if (norm === rulerWindow) return;
      board._bucketCycle = null;
      updateRulerSetting(board, (s) => { s.rulerWindow = norm; });
    },
    onToggleLayer: (layerId) => {
      if (!["tasks", "sessions", "btw", "memories"].includes(layerId)) return;
      board._bucketCycle = null;
      const nextLayers = { ...rulerLayers, [layerId]: !rulerLayers[layerId] };
      updateRulerSetting(board, (s) => { s.rulerLayers = nextLayers; });
      if ((layerId === "btw" || layerId === "memories") && nextLayers[layerId]) {
        void board._ensureTimelineExtras?.(board._lastSnapshot);
      }
    },
    onStepSearchHit: (delta) => board._stepSearchHit?.(delta),
  };

  if (rulerMode === "time") {
    const ctx = resolveKernelContext(board.plugin);
    const dayCutoffHours = resolveEffectiveDayCutoff(ctx.host?.app, ctx.host?.settings, ctx.tracking?._standaloneDayCutoff);
    const allEvents = buildBoardTimeEvents(itemsScoped, profilesByKey, board._timelineExtras);
    const { dated, undated } = splitDatedAndUndated(allEvents, { layers: rulerLayers });
    const bounds = resolveWindowBounds(dated, { windowPreset: rulerWindow, dayCutoffHours });
    const { bands, labels } = buildDayBands(bounds.startMs, bounds.endMs, { dayCutoffHours });
    const slotCount = clampSlotCount(board._rulerWrap?.clientWidth || 0);
    const buckets = bucketTimeAxisEvents(dated, {
      startMs: bounds.startMs,
      endMs: bounds.endMs,
      slotCount,
      searchActive,
      searchHitIds: searchActive ? searchState.hitKeys : null,
    });

    const hitEventMap = new Map();
    const orderedHits = [];
    if (searchActive) {
      for (const bucket of buckets) {
        for (const ev of bucket.matchedEvents || []) {
          if (!hitEventMap.has(ev.key)) {
            hitEventMap.set(ev.key, ev);
            orderedHits.push(ev.key);
          }
        }
      }
    }
    board._searchOrderedHits = orderedHits;
    board._searchHitEventMap = hitEventMap;
    const hitIdx = orderedHits.length
      ? ((Number(board._searchHitIndex) || 0) % orderedHits.length + orderedHits.length) % orderedHits.length
      : 0;
    board._searchHitIndex = hitIdx;

    renderAttentionRuler(board._rulerWrap, {
      mode: "time",
      modeToggle: true,
      windowPreset: rulerWindow,
      layers: rulerLayers,
      undatedCount: undated.length,
      selectedKey: board._selectedBarKey,
      bucketCycle: board._bucketCycle,
      timeAxis: { bounds, bands, labels, buckets, undated },
      search: searchActive ? {
        active: true,
        hitKeys: searchState.hitKeys,
        snippetsByKey: searchState.snippetsByKey,
        hitTotal: orderedHits.length,
        hitIndex: hitIdx,
        currentHitKey: orderedHits[hitIdx] || "",
      } : null,
    }, {
      ...sharedCallbacks,
      onSelectBucket: (bucket) => {
        const pool = (searchActive && bucket.matchedEvents?.length) ? bucket.matchedEvents : (bucket.events || []);
        if (!pool.length) return;
        let idx = 0;
        if (pool.length > 1) {
          if (board._bucketCycle?.key === bucket.key) {
            idx = (board._bucketCycle.idx + 1) % pool.length;
          }
          board._bucketCycle = { key: bucket.key, idx };
        } else {
          board._bucketCycle = null;
        }
        jumpBoardToTimelineEvent(board, pool[idx]);
      },
      onSelectUndated: () => {
        const firstTask = undated.find((ev) => ev.kind === "task" || ev.kind === "session");
        board._bucketCycle = null;
        updateRulerSetting(board, (s) => { s.rulerMode = "status"; });
        if (firstTask) jumpBoardToKey(board, firstTask.key, { clearSearchIfHidden: true });
      },
    });
  } else {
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

    const orderedHits = searchActive
      ? groups.flatMap((g) => g.bars).filter((b) => searchState.hitKeys.has(b.key)).map((b) => b.key)
      : [];
    const hitEventMap = new Map();
    for (const k of orderedHits) {
      const it = itemByKey.get(k);
      if (it) hitEventMap.set(k, { key: k, kind: it.kind === "session" ? "session" : "task" });
    }
    board._searchOrderedHits = orderedHits;
    board._searchHitEventMap = hitEventMap;
    const hitIdx = orderedHits.length
      ? ((Number(board._searchHitIndex) || 0) % orderedHits.length + orderedHits.length) % orderedHits.length
      : 0;
    board._searchHitIndex = hitIdx;

    renderAttentionRuler(board._rulerWrap, {
      mode: "status",
      modeToggle: true,
      groups,
      selectedKey: board._selectedBarKey,
      escalating,
      search: searchActive ? {
        active: true,
        hitKeys: searchState.hitKeys,
        snippetsByKey: searchState.snippetsByKey,
        hitTotal: orderedHits.length,
        hitIndex: hitIdx,
        currentHitKey: orderedHits[hitIdx] || "",
      } : null,
    }, {
      ...sharedCallbacks,
      onSelect: (bar) => jumpBoardToKey(board, bar.key, { clearSearchIfHidden: true }),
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
  }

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
    onSelect: (item) => jumpBoardToKey(board, item.key, { clearSearchIfHidden: true }),
    onUnpin: (item) => board._mutateBoardSettings((s) => {
      s.pinnedTasks = s.pinnedTasks.filter((k) => k !== item.key);
    }, { rerender: true }),
  });
}
