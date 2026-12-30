// Reusable Asymmetric Attention Ruler (status & time-axis facade), Pin Dock (max 5), and Focus Step Ruler.
import { setLucide } from "../icons.js";
import { MAX_PINNED_ITEMS, PROJECT_TASK_BOARD_TYPE } from "../../projects/attention-model.js";
import { t } from "../../i18n.js";
import { patchAttr, patchClass, patchStyleVar, patchText, reconcileKeyed } from "../../core/ui-reactive.js";
import { hideRulerHeader, renderRulerHeader } from "./ruler-header-controls.js";
import { fillTimeBucketTip, hideRulerTimeAxis, renderRulerTimeAxis } from "./ruler-time-axis-view.js";

function clearDropState(barsEl) {
  const cur = barsEl?._adDropEl;
  if (cur) {
    patchClass(cur, "is-drop-before", false);
    patchClass(cur, "is-drop-after", false);
    barsEl._adDropEl = null;
  }
}

function clampTipToHost(host, tipEl, anchorEl) {
  patchStyleVar(tipEl, "--ad-tip-x", "0px");
  if (typeof host.getBoundingClientRect !== "function" || typeof anchorEl.getBoundingClientRect !== "function") return;
  const hostRect = host.getBoundingClientRect();
  const barRect = anchorEl.getBoundingClientRect();
  const hostW = Number(hostRect?.width) || Number(host.clientWidth) || 0;
  if (!(hostW > 40)) return;
  const tipRect = typeof tipEl.getBoundingClientRect === "function" ? tipEl.getBoundingClientRect() : null;
  const tipW = Number(tipRect?.width) || Number(tipEl.offsetWidth) || 0;
  const center = (Number(barRect?.left) || 0) - (Number(hostRect?.left) || 0) + (Number(barRect?.width) || 0) / 2;
  if (tipW > 0) {
    const maxLeft = Math.max(0, hostW - tipW);
    const clampedLeft = Math.max(0, Math.min(maxLeft, Math.round(center - tipW / 2)));
    patchStyleVar(tipEl, "--ad-tip-x", `${clampedLeft}px`);
  } else {
    const halfFallback = Math.min(110, Math.round(hostW / 2));
    const clampedLeft = Math.max(0, Math.min(Math.max(0, hostW - halfFallback * 2), Math.round(center - halfFallback)));
    patchStyleVar(tipEl, "--ad-tip-x", `${clampedLeft}px`);
  }
}

function fillStatusBarTip(tipEl, bar, host) {
  tipEl.empty();
  const projectText = typeof host._describeProject === "function"
    ? String(host._describeProject(bar) || "").trim()
    : "";
  const metaText = typeof host._describeMeta === "function"
    ? String(host._describeMeta(bar) || "").trim()
    : "";
  const searchSnippet = host._rulerSearch?.active
    ? String(host._rulerSearch?.snippetsByKey?.get?.(bar.key) || "").trim()
    : "";
  const rawDetail = typeof host._describeDetail === "function"
    ? String(host._describeDetail(bar) || "").trim()
    : String(bar.detail || "").trim();
  const detailText = searchSnippet && (!rawDetail || !rawDetail.includes(searchSnippet))
    ? (rawDetail ? `${searchSnippet}\n${rawDetail}` : searchSnippet)
    : rawDetail;
  const parentText = String(bar.parentTitle || "").trim();
  const baseTitle = String(bar.title || bar.key || "").trim();
  const titleText = parentText ? `${parentText} / ${baseTitle}` : baseTitle;

  const headEl = tipEl.createDiv({ cls: "ad-ruler__tip-head" });
  if (bar.stateLabel) {
    const tag = headEl.createSpan({ cls: "ad-ruler__tip-state", text: bar.stateLabel });
    tag.dataset.tone = bar.tone || "todo";
    tag.dataset.color = bar.colorTone || bar.tone || "todo";
  }
  if (projectText) {
    headEl.createSpan({ cls: "ad-ruler__tip-project", text: projectText });
    if (metaText) headEl.createSpan({ cls: "ad-ruler__tip-meta", text: metaText });
    tipEl.createDiv({ cls: "ad-ruler__tip-title", text: titleText });
  } else {
    headEl.createSpan({ cls: "ad-ruler__tip-title", text: titleText });
    if (metaText) headEl.createSpan({ cls: "ad-ruler__tip-meta", text: metaText });
  }
  if (detailText) tipEl.createDiv({ cls: "ad-ruler__tip-detail", text: detailText });
  patchClass(tipEl, "has-project", Boolean(projectText));
  patchClass(tipEl, "has-detail", Boolean(detailText));
}

function updateDockHover(host, hoveredEl) {
  const isTimeTick = Boolean(hoveredEl?._bucket);
  const flat = isTimeTick ? (host._rulerTickEls || []) : (host._rulerBarEls || []);
  const idx = hoveredEl ? flat.indexOf(hoveredEl) : -1;

  for (let i = 0; i < (host._rulerBarEls || []).length; i += 1) {
    const el = host._rulerBarEls[i];
    patchClass(el, "is-dock-hover", !isTimeTick && idx >= 0 && i === idx);
    patchClass(el, "is-dock-near", !isTimeTick && idx >= 0 && Math.abs(i - idx) === 1);
  }
  for (let i = 0; i < (host._rulerTickEls || []).length; i += 1) {
    const el = host._rulerTickEls[i];
    patchClass(el, "is-dock-hover", isTimeTick && idx >= 0 && i === idx);
  }

  const tipEl = host._tipEl;
  if (!tipEl) return;
  if (idx < 0 || (!hoveredEl?._bar && !hoveredEl?._bucket)) {
    tipEl.hidden = true;
    return;
  }
  if (isTimeTick) fillTimeBucketTip(tipEl, hoveredEl._bucket, host);
  else fillStatusBarTip(tipEl, hoveredEl._bar, host);
  tipEl.hidden = false;
  clampTipToHost(host, tipEl, hoveredEl);
}

function syncBarShingles(el, bar) {
  const wantShingles = Math.max(0, Math.min(2, Number(bar.tier) || 0));
  if (!el._colEl) el._colEl = el.createSpan({ cls: "ad-ruler__col" });
  if (!el._baseEl) el._baseEl = el._colEl.createSpan({ cls: "ad-ruler__base" });
  el._shingleEls ||= [];
  while (el._shingleEls.length > wantShingles) {
    const old = el._shingleEls.pop();
    old?.remove?.();
  }
  while (el._shingleEls.length < wantShingles) {
    const i = el._shingleEls.length;
    const s = el._colEl.createSpan({ cls: "ad-ruler__shingle" });
    patchStyleVar(s, "--ad-i", String(i));
    el._shingleEls.push(s);
  }
}

/**
 * Hide an attention ruler host and clear rendered bar/tick nodes so inactive panels stay light.
 */
export function hideAttentionRuler(host) {
  if (!host) return;
  host.hidden = true;
  hideRulerHeader(host);
  hideRulerTimeAxis(host);
  if (host._barsEl) reconcileKeyed(host._barsEl, [], { keyOf: () => "" });
  if (host._tipEl) host._tipEl.hidden = true;
  host._rulerBarEls = [];
  host._rulerTickEls = [];
}

/**
 * Return true when any non-closed Project Task Board view is currently visible in the workspace.
 */
export function hasVisibleProjectTaskBoard(app, excludeView = null) {
  const leaves = app?.workspace?.getLeavesOfType?.(PROJECT_TASK_BOARD_TYPE) || [];
  return leaves.some((leaf) => {
    const view = leaf?.view;
    if (!view || view === excludeView || view._closed) return false;
    return typeof view.containerEl?.isShown === "function" ? Boolean(view.containerEl.isShown()) : true;
  });
}

let lastJumpScroller = null;
const isScrollableOverflow = (val) => val === "auto" || val === "scroll";

function findVerticalScroller(el) {
  const doc = el?.ownerDocument;
  const win = doc?.defaultView;
  let cur = el?.parentNode || el?.parentElement;
  while (cur && cur !== doc?.body && cur !== doc?.documentElement) {
    if (typeof win?.getComputedStyle === "function") {
      if (isScrollableOverflow(win.getComputedStyle(cur)?.overflowY)) return cur;
    } else if ((cur.dataset?.adScroll ?? cur.getAttribute?.("data-ad-scroll")) === "y") {
      return cur;
    }
    cur = cur.parentNode || cur.parentElement;
  }
  return null;
}

function findHorizontalScroller(el) {
  const doc = el?.ownerDocument;
  const win = doc?.defaultView;
  let cur = el?.parentNode || el?.parentElement;
  while (cur && cur !== doc?.body && cur !== doc?.documentElement) {
    if ((Number(cur.scrollWidth) || 0) > (Number(cur.clientWidth) || 0)) {
      if (typeof win?.getComputedStyle === "function") {
        if (isScrollableOverflow(win.getComputedStyle(cur)?.overflowX)) return cur;
      } else if ((cur.dataset?.adScroll ?? cur.getAttribute?.("data-ad-scroll")) === "x") {
        return cur;
      }
    }
    cur = cur.parentNode || cur.parentElement;
  }
  return null;
}

function alignTargetFlushTop(el, { inline = "nearest" } = {}) {
  if (typeof el.getBoundingClientRect !== "function") return false;
  const hScroller = findHorizontalScroller(el);
  if (hScroller && typeof hScroller.getBoundingClientRect === "function" && typeof hScroller.scrollTo === "function") {
    const elRect = el.getBoundingClientRect();
    const hRect = hScroller.getBoundingClientRect();
    const curLeft = Number(hScroller.scrollLeft) || 0;
    const hWidth = Number(hScroller.clientWidth) || (Number(hRect.width) || 0);
    if (inline === "center") {
      const targetLeft = curLeft + (Number(elRect.left) - Number(hRect.left)) - Math.max(0, (hWidth - (Number(elRect.width) || 0)) / 2);
      hScroller.scrollTo({ left: Math.max(0, Math.round(targetLeft)), behavior: "auto" });
    } else if (Number(elRect.left) < Number(hRect.left)) {
      hScroller.scrollTo({ left: Math.max(0, Math.round(curLeft + (Number(elRect.left) - Number(hRect.left)))), behavior: "auto" });
    } else if (Number(elRect.right) > Number(hRect.right)) {
      hScroller.scrollTo({ left: Math.max(0, Math.round(curLeft + (Number(elRect.right) - Number(hRect.right)))), behavior: "auto" });
    }
  }

  const vScroller = findVerticalScroller(el);
  if (!vScroller || typeof vScroller.getBoundingClientRect !== "function" || typeof vScroller.scrollTo !== "function") return false;
  if (lastJumpScroller && lastJumpScroller !== vScroller) {
    lastJumpScroller._adJumpPad = 0;
    patchStyleVar(lastJumpScroller, "--ad-jump-pad", "0px");
    lastJumpScroller = null;
  }
  const elRect = el.getBoundingClientRect();
  const scRect = vScroller.getBoundingClientRect();
  const targetTop = Math.max(0, Math.round((Number(vScroller.scrollTop) || 0) + (Number(elRect.top) - (Number(scRect.top) + (Number(vScroller.clientTop) || 0)))));
  const naturalHeight = Math.max(0, (Number(vScroller.scrollHeight) || 0) - (Number(vScroller._adJumpPad) || 0));
  const clientH = Number(vScroller.clientHeight) || 0;
  const neededPad = clientH > 0 ? Math.max(0, Math.ceil(targetTop + clientH - naturalHeight)) : 0;
  vScroller._adJumpPad = neededPad;
  patchStyleVar(vScroller, "--ad-jump-pad", neededPad > 0 ? `${neededPad}px` : "0px");
  lastJumpScroller = neededPad > 0 ? vScroller : null;
  vScroller.scrollTo({ top: targetTop, behavior: "auto" });
  return true;
}

/**
 * Scroll a target card/folder/step into view, toggle active highlight, and replay flash animation.
 */
export function flashRulerTarget(el, {
  block = "start",
  inline = "nearest",
  selectedClass = "is-selected-bar",
  siblings = null,
} = {}) {
  if (!el) return false;
  if (selectedClass) {
    const peers = siblings ? Array.from(siblings) : Array.from(el.parentNode?.children || []);
    for (const peer of peers) if (peer && peer !== el) patchClass(peer, selectedClass, false);
    patchClass(el, selectedClass, true);
  }
  const aligned = block === "start" ? alignTargetFlushTop(el, { inline }) : false;
  if (!aligned) el.scrollIntoView?.({ block, inline, behavior: "auto" });
  patchClass(el, "is-flash", false);
  void el.offsetWidth;
  patchClass(el, "is-flash", true);
  if (!el._adFlashBound) {
    el._adFlashBound = true;
    el.addEventListener?.("animationend", () => patchClass(el, "is-flash", false));
  }
  return true;
}

/**
 * Execute ordered ruler-jump fallback strategies until one lands cleanly.
 */
export function runRulerJump(strategies = []) {
  for (const fn of strategies) if (typeof fn === "function" && fn()) return true;
  return false;
}

/**
 * Render an asymmetric attention ruler in either 1:1 Status mode or equal-time Time Texture mode.
 */
export function renderAttentionRuler(host, state = {}, callbacks = {}) {
  if (!host) return;
  const mode = state.mode === "time" ? "time" : "status";
  const groups = Array.isArray(state.groups) ? state.groups.filter((g) => g?.bars?.length) : [];
  const totalBars = groups.reduce((sum, g) => sum + g.bars.length, 0);
  if (mode === "status" && !totalBars && !state.modeToggle) {
    hideAttentionRuler(host);
    if (state.showEmpty) host.hidden = false;
    return;
  }

  host.hidden = false;
  patchClass(host, "ad-ruler", true);
  patchClass(host, "is-time-mode", mode === "time");
  host._callbacks = callbacks;
  host._describeProject = callbacks.describeProject;
  host._describeMeta = callbacks.describeMeta;
  host._describeDetail = callbacks.describeDetail;
  host._rulerSearch = state.search || null;
  host._bucketCycle = state.bucketCycle || null;

  renderRulerHeader(host, state);

  if (!host._barsEl) {
    host._barsEl = host.createDiv({ cls: "ad-ruler__bars" });
    host._barsEl.addEventListener?.("mouseleave", () => updateDockHover(host, null));
  }
  if (!host._tipEl) {
    host._tipEl = host.createDiv({ cls: "ad-ruler__tip" });
    host._tipEl.hidden = true;
  }

  if (mode === "time") {
    host._barsEl.hidden = true;
    reconcileKeyed(host._barsEl, [], { keyOf: () => "" });
    host._rulerBarEls = [];
    renderRulerTimeAxis(host, state, { onHoverTick: (tickEl) => updateDockHover(host, tickEl) });
    return;
  }

  hideRulerTimeAxis(host);
  host._barsEl.hidden = totalBars === 0;

  const flatEntries = [];
  for (let gi = 0; gi < groups.length; gi += 1) {
    const grp = groups[gi];
    if (gi > 0) flatEntries.push({ isSep: true, key: `sep:${gi}:${grp.key}` });
    for (const bar of grp.bars) flatEntries.push({ isSep: false, key: `bar:${bar.key}`, groupKey: grp.key, bar });
  }

  const barEls = [];
  const escalating = state.escalating instanceof Map ? state.escalating : new Map();
  const canReorder = typeof callbacks.onReorder === "function";
  const searchActive = Boolean(state.search?.active);
  const hitKeys = searchActive && state.search?.hitKeys instanceof Set ? state.search.hitKeys : null;
  const currentHitKey = searchActive ? String(state.search?.currentHitKey || "") : "";

  const createEntryEl = (entry) => {
    if (entry.isSep) return host._barsEl.createSpan({ cls: "ad-ruler__sep", attr: { "aria-hidden": "true" } });
    const btn = host._barsEl.createEl("button", { cls: "ad-ruler__bar", attr: { type: "button" } });
    btn._srEl = btn.createSpan({ cls: "ad-sr-only" });
    btn.addEventListener?.("mouseenter", () => updateDockHover(host, btn));
    btn.addEventListener?.("focus", () => updateDockHover(host, btn));
    btn.addEventListener?.("blur", () => updateDockHover(host, null));
    btn.addEventListener?.("click", (event) => {
      event?.stopPropagation?.();
      if (btn._bar) host._callbacks?.onSelect?.(btn._bar, event);
      if (event?.pointerType === "touch" || (typeof window !== "undefined" && window.matchMedia?.("(hover: none)")?.matches)) {
        updateDockHover(host, null);
      }
    });
    btn.addEventListener?.("contextmenu", (event) => {
      event?.preventDefault?.();
      event?.stopPropagation?.();
      if (btn._bar) host._callbacks?.onContextMenu?.(btn._bar, event);
    });
    btn.addEventListener?.("animationend", () => {
      patchClass(btn, "is-escalating", false);
      patchStyleVar(btn, "--ad-from-h", "");
    });
    btn.addEventListener?.("dragstart", (event) => {
      if (!btn._bar || !host._callbacks?.onReorder) return;
      host._barsEl._adDrag = { key: btn._bar.key, groupKey: btn._groupKey };
      patchClass(btn, "is-dragging", true);
      event?.dataTransfer?.setData?.("text/plain", btn._bar.key);
      if (event?.dataTransfer) event.dataTransfer.effectAllowed = "move";
    });
    btn.addEventListener?.("dragend", () => {
      host._barsEl._adDrag = null;
      patchClass(btn, "is-dragging", false);
      clearDropState(host._barsEl);
    });
    btn.addEventListener?.("dragover", (event) => {
      const drag = host._barsEl._adDrag;
      if (!drag || !btn._bar || drag.key === btn._bar.key || drag.groupKey !== btn._groupKey) return;
      event?.preventDefault?.();
      if (event?.dataTransfer) event.dataTransfer.dropEffect = "move";
      clearDropState(host._barsEl);
      host._barsEl._adDropEl = btn;
      let after = false;
      if (typeof btn.getBoundingClientRect === "function" && typeof event?.clientX === "number") {
        const rect = btn.getBoundingClientRect();
        after = event.clientX > (Number(rect.left) || 0) + (Number(rect.width) || 0) / 2;
      }
      patchClass(btn, "is-drop-before", !after);
      patchClass(btn, "is-drop-after", after);
    });
    btn.addEventListener?.("drop", (event) => {
      const drag = host._barsEl._adDrag;
      const isAfter = btn.classList?.contains?.("is-drop-after");
      clearDropState(host._barsEl);
      if (!drag || !btn._bar || drag.key === btn._bar.key || drag.groupKey !== btn._groupKey) return;
      event?.preventDefault?.();
      event?.stopPropagation?.();
      host._callbacks?.onReorder?.(btn._groupKey, drag.key, btn._bar.key, Boolean(isAfter));
    });
    updateEntryEl(btn, entry);
    return btn;
  };

  const updateEntryEl = (el, entry) => {
    if (entry.isSep) return;
    const bar = entry.bar;
    el._bar = bar;
    el._groupKey = entry.groupKey;
    el.draggable = canReorder;
    el.dataset.rulerKey = bar.key;
    el.dataset.rulerGroup = entry.groupKey;
    el.dataset.tone = bar.tone || "todo";
    el.dataset.color = bar.colorTone || bar.tone || "todo";
    if (bar.priority?.tier) el.dataset.prio = bar.priority.tier;
    else delete el.dataset.prio;

    const fromH = escalating.get(bar.key);
    const isSelected = Boolean(state.selectedKey && state.selectedKey === bar.key);
    const isHit = Boolean(hitKeys?.has(bar.key));
    if (!el._srEl) el._srEl = el.createSpan({ cls: "ad-sr-only" });
    patchText(el._srEl, bar.title || bar.key);
    patchAttr(el, "aria-pressed", isSelected ? "true" : "false");
    patchClass(el, "is-selected", isSelected);
    patchClass(el, "is-pinned", Boolean(bar.pinned));
    patchClass(el, "is-deferred", Boolean(bar.deferred));
    patchClass(el, "has-shingles", (Number(bar.tier) || 0) > 0);
    patchClass(el, "is-escalating", typeof fromH === "number");
    patchClass(el, "is-search-hit", searchActive && isHit);
    patchClass(el, "is-search-dim", searchActive && !isHit);
    patchClass(el, "is-search-current", Boolean(currentHitKey && currentHitKey === bar.key));
    patchStyleVar(el, "--ad-bar-h", `${Number(bar.height) || 40}%`);
    patchStyleVar(el, "--ad-tier", String(Number(bar.tier) || 0));
    patchStyleVar(el, "--ad-from-h", typeof fromH === "number" ? `${fromH}%` : "");
    syncBarShingles(el, bar);
    barEls.push(el);
  };

  reconcileKeyed(host._barsEl, flatEntries, {
    keyOf: (entry) => entry.key,
    create: createEntryEl,
    update: updateEntryEl,
  });
  host._rulerBarEls = barEls;
}

/**
 * Render up to 5 pinned quick-jump chips below the ruler without disturbing group sort order.
 */
export function renderPinDock(host, pinnedItems = [], { onSelect, onUnpin, label = "" } = {}) {
  if (!host) return;
  const list = (Array.isArray(pinnedItems) ? pinnedItems : []).slice(0, MAX_PINNED_ITEMS);
  if (!list.length) {
    host.hidden = true;
    if (host._listEl) reconcileKeyed(host._listEl, [], { keyOf: () => "" });
    return;
  }
  host.hidden = false;
  patchClass(host, "ad-pin-dock", true);
  if (!host._labelEl) {
    host._labelEl = host.createSpan({ cls: "ad-pin-dock__label" });
    setLucide(host._labelEl.createSpan({ cls: "ad-pin-dock__ico" }), "pin");
    host._labelTextEl = host._labelEl.createSpan();
  }
  patchText(host._labelTextEl, label || t("置顶"));
  if (!host._listEl) host._listEl = host.createDiv({ cls: "ad-pin-dock__list" });
  host._onSelect = onSelect;
  host._onUnpin = onUnpin;

  const createChip = (item) => {
    const chip = host._listEl.createEl("button", { cls: "ad-pin-chip", attr: { type: "button" } });
    chip._dotEl = chip.createSpan({ cls: "ad-pin-chip__dot" });
    chip._titleEl = chip.createSpan({ cls: "ad-pin-chip__title" });
    chip._metaEl = chip.createSpan({ cls: "ad-pin-chip__meta" });
    chip._unpinEl = chip.createSpan({ cls: "ad-pin-chip__x", text: "×", attr: { role: "button", title: t("取消置顶") } });
    chip.addEventListener?.("click", (e) => {
      e?.stopPropagation?.();
      if (chip._item) host._onSelect?.(chip._item);
    });
    chip.addEventListener?.("contextmenu", (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      if (chip._item) host._onUnpin?.(chip._item);
    });
    chip._unpinEl.addEventListener?.("click", (e) => {
      e?.stopPropagation?.();
      if (chip._item) host._onUnpin?.(chip._item);
    });
    updateChip(chip, item);
    return chip;
  };

  const updateChip = (chip, item) => {
    chip._item = item;
    chip._dotEl.dataset.tone = item.tone || "todo";
    chip._dotEl.dataset.color = item.colorTone || item.tone || "todo";
    patchText(chip._titleEl, item.title || item.key);
    patchAttr(chip, "title", item.title || item.key);
    patchText(chip._metaEl, item.badge || "");
    chip._metaEl.hidden = !item.badge;
  };

  reconcileKeyed(host._listEl, list, {
    keyOf: (item) => item.key,
    create: createChip,
    update: updateChip,
  });
}

/**
 * Render horizontal step timeline ruler when Focus Review split-pane is open.
 */
export function renderStepRuler(host, steps = [], { selectedId = "", onSelect } = {}) {
  if (!host) return;
  const list = Array.isArray(steps) ? steps : [];
  if (!list.length) {
    host.hidden = true;
    reconcileKeyed(host, [], { keyOf: () => "" });
    return;
  }
  host.hidden = false;
  patchClass(host, "ad-step-ruler", true);
  host._onSelect = onSelect;

  const createStep = (step, idx) => {
    const btn = host.createEl("button", { cls: "ad-step-ruler__step", attr: { type: "button" } });
    btn._fillEl = btn.createSpan({ cls: "ad-step-ruler__fill" });
    btn._numEl = btn.createSpan({ cls: "ad-step-ruler__num" });
    btn.addEventListener?.("click", () => {
      if (btn._step) host._onSelect?.(btn._step);
    });
    updateStep(btn, step, idx);
    return btn;
  };

  const updateStep = (btn, step, idx) => {
    btn._step = step;
    btn._fillEl.dataset.tone = step.tone || "todo";
    btn._fillEl.dataset.color = step.colorTone || step.tone || "todo";
    patchClass(btn._fillEl, "is-resolved", Boolean(step.resolved));
    patchAttr(btn, "aria-pressed", step.id === selectedId ? "true" : "false");
    patchAttr(btn, "title", step.label || `#${idx + 1}`);
    patchText(btn._numEl, `#${idx + 1}`);
  };

  reconcileKeyed(host, list, {
    keyOf: (s, i) => s.id || String(i),
    create: createStep,
    update: updateStep,
  });
}
