// Shared Attention Ruler equal-time axis view (ui-shared):
// renders calendar bands (<= 40 DOM nodes), keyed vertical ticks, axis landmarks,
// and populates the shared ruler hover tooltip without fabricating clock times for day-only items.

import { patchAttr, patchClass, patchStyleVar, patchText, reconcileKeyed } from "../../core/ui-reactive.js";
import { t } from "../../i18n.js";

function pad2(n) {
  return String(n).padStart(2, "0");
}

function formatHonestBucketTime(bucket) {
  const primary = bucket?.primaryEvent;
  if (bucket?.precision === "day") {
    if (primary?.day) return String(primary.day);
    const ts = Number(primary?.ts || bucket?.startMs || 0);
    if (ts > 0) {
      const dt = new Date(ts);
      return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
    }
    return "";
  }
  const ts = Number(primary?.ts || bucket?.startMs || 0);
  if (!(ts > 0)) return "";
  const dt = new Date(ts);
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())} ${pad2(dt.getHours())}:${pad2(dt.getMinutes())}`;
}

function defaultEventBadge(ev) {
  if (ev?.stateLabel) return String(ev.stateLabel);
  if (ev?.kind === "btw") return "/btw";
  if (ev?.kind === "memory") return t("记忆");
  if (ev?.kind === "session") return t("会话");
  return String(ev?.kw || ev?.tone || "");
}

/**
 * Populate the shared `.ad-ruler__tip` element for a hovered equal-time bucket.
 * Never fabricates `12:00` clock times for day-only events.
 */
export function fillTimeBucketTip(tipEl, bucket, host) {
  if (!tipEl || !bucket) return;
  tipEl.empty();
  const timeText = formatHonestBucketTime(bucket);
  const search = host?._rulerSearch || null;
  const searchActive = Boolean(search?.active);

  const headEl = tipEl.createDiv({ cls: "ad-ruler__tip-head" });
  if (timeText) headEl.createSpan({ cls: "ad-ruler__tip-time", text: timeText });
  headEl.createSpan({ cls: "ad-ruler__tip-meta", text: t("{n} 条", { n: bucket.count || bucket.events?.length || 0 }) });
  if (searchActive && bucket.hitCount > 0) {
    headEl.createSpan({ cls: "ad-ruler__tip-hitbadge", text: t("{n} 命中", { n: bucket.hitCount }) });
  }
  if (host?._bucketCycle?.key === bucket.key && (bucket.events?.length || 0) > 1) {
    const cycleList = searchActive && bucket.matchedEvents?.length ? bucket.matchedEvents : bucket.events;
    if (cycleList.length > 1) {
      const pos = ((Number(host._bucketCycle.idx) || 0) % cycleList.length) + 1;
      headEl.createSpan({ cls: "ad-ruler__tip-meta", text: `(${pos}/${cycleList.length})` });
    }
  }

  const listEl = tipEl.createDiv({ cls: "ad-ruler__tip-list" });
  const events = Array.isArray(bucket.events) ? bucket.events : [];
  const visible = events.slice(0, 4);
  let hasProject = false;
  let hasDetail = false;

  for (const ev of visible) {
    const row = listEl.createDiv({ cls: "ad-ruler__tip-row" });
    const isHit = Boolean(searchActive && search?.hitKeys?.has?.(ev.key));
    if (isHit) patchClass(row, "is-search-hit", true);

    const rowHead = row.createDiv({ cls: "ad-ruler__tip-rowhead" });
    const badgeText = defaultEventBadge(ev);
    if (badgeText) {
      const badge = rowHead.createSpan({ cls: "ad-ruler__tip-state", text: badgeText });
      badge.dataset.tone = ev.tone || "todo";
      badge.dataset.color = ev.colorTone || ev.tone || "todo";
    }
    const projText = typeof host?._describeProject === "function"
      ? String(host._describeProject(ev) || "").trim()
      : "";
    if (projText) {
      hasProject = true;
      rowHead.createSpan({ cls: "ad-ruler__tip-project", text: projText });
    }
    rowHead.createSpan({ cls: "ad-ruler__tip-title", text: String(ev.title || ev.key || "").trim() });

    const snippet = searchActive ? String(search?.snippetsByKey?.get?.(ev.key) || "").trim() : "";
    const detail = snippet || String(ev.detail || "").trim();
    if (detail) {
      hasDetail = true;
      row.createDiv({ cls: "ad-ruler__tip-detail", text: detail });
    }
  }

  if (events.length > visible.length) {
    tipEl.createDiv({
      cls: "ad-ruler__tip-more",
      text: t("+{n} 更多", { n: events.length - visible.length }),
    });
  }
  patchClass(tipEl, "has-project", hasProject);
  patchClass(tipEl, "has-detail", hasDetail);
}

function ensureTimeAxisDom(host, onHoverTick) {
  if (host._timeEl) return host._timeEl;
  const wrap = host.createDiv({ cls: "ad-ruler-time" });
  const track = wrap.createDiv({ cls: "ad-ruler-time__track" });
  const bands = track.createDiv({ cls: "ad-ruler-time__bands", attr: { "aria-hidden": "true" } });
  const ticks = track.createDiv({ cls: "ad-ruler-time__ticks" });
  const empty = track.createDiv({ cls: "ad-ruler-time__empty" });
  empty.hidden = true;
  const axis = wrap.createDiv({ cls: "ad-ruler-time__axis", attr: { "aria-hidden": "true" } });
  ticks.addEventListener?.("mouseleave", () => onHoverTick?.(null));

  wrap._trackEl = track;
  wrap._bandsEl = bands;
  wrap._ticksEl = ticks;
  wrap._emptyEl = empty;
  wrap._axisEl = axis;
  host._timeEl = wrap;
  return wrap;
}

/**
 * Hide and clear the time-axis track when switched back to status mode or hidden.
 */
export function hideRulerTimeAxis(host) {
  if (!host?._timeEl) return;
  host._timeEl.hidden = true;
  reconcileKeyed(host._timeEl._bandsEl, [], { keyOf: () => "" });
  reconcileKeyed(host._timeEl._ticksEl, [], { keyOf: () => "" });
  reconcileKeyed(host._timeEl._axisEl, [], { keyOf: () => "" });
  host._rulerTickEls = [];
}

/**
 * Render the equal-time axis track (day/weekend/month bands, keyed ticks, date landmarks).
 */
export function renderRulerTimeAxis(host, state = {}, { onHoverTick } = {}) {
  const wrap = ensureTimeAxisDom(host, onHoverTick);
  wrap.hidden = false;
  const timeAxis = state.timeAxis || {};
  const bands = Array.isArray(timeAxis.bands) ? timeAxis.bands : [];
  const buckets = Array.isArray(timeAxis.buckets) ? timeAxis.buckets : [];
  const labels = Array.isArray(timeAxis.labels) ? timeAxis.labels : [];
  const search = state.search || null;
  const searchActive = Boolean(search?.active);
  const selectedKey = String(state.selectedKey || "");
  const currentHitKey = String(search?.currentHitKey || "");

  // 1. Calendar bands (<= 40 DOM nodes)
  const updateBand = (el, band) => {
    patchStyleVar(el, "--ad-band-x", `${Number(band.startPct || 0).toFixed(3)}%`);
    patchStyleVar(el, "--ad-band-w", `${Number(band.widthPct || 0).toFixed(3)}%`);
    patchClass(el, "is-weekend", Boolean(band.isWeekend));
    patchClass(el, "is-week-start", Boolean(band.isWeekStart));
    patchClass(el, "is-month-start", Boolean(band.isMonthStart));
    patchClass(el, "is-month-band", Boolean(band.isMonthBand));
  };
  reconcileKeyed(wrap._bandsEl, bands, {
    keyOf: (b) => b.key,
    create: (b) => {
      const el = wrap._bandsEl.createSpan({ cls: "ad-ruler-time__band" });
      updateBand(el, b);
      return el;
    },
    update: updateBand,
  });

  // 2. Keyed vertical ticks (48..160 max)
  const tickEls = [];
  const updateTick = (btn, bucket) => {
    btn._bucket = bucket;
    btn.draggable = false;
    btn.dataset.bucketKey = bucket.key;
    btn.dataset.tone = bucket.dominantTone || "todo";
    btn.dataset.color = bucket.dominantColorTone || bucket.dominantTone || "todo";
    btn.dataset.kind = bucket.dominantKind || "task";
    btn.dataset.count = String(bucket.count || 0);

    const isSelected = Boolean(selectedKey && bucket.events?.some?.((ev) => ev.key === selectedKey));
    const isHit = Boolean(searchActive && bucket.hitCount > 0);
    const isCurrent = Boolean(searchActive && currentHitKey && bucket.events?.some?.((ev) => ev.key === currentHitKey));

    if (!btn._srEl) btn._srEl = btn.createSpan({ cls: "ad-sr-only" });
    patchText(btn._srEl, `${formatHonestBucketTime(bucket)} ${bucket.primaryEvent?.title || ""}`.trim());
    patchAttr(btn, "aria-pressed", isSelected ? "true" : "false");
    patchStyleVar(btn, "--ad-tick-x", `${Number(bucket.xPct || 0).toFixed(3)}%`);
    patchStyleVar(btn, "--ad-bar-h", `${Number(bucket.height) || 40}%`);

    patchClass(btn, "is-selected", isSelected);
    patchClass(btn, "is-multi", (bucket.count || 0) > 1);
    patchClass(btn, "has-btw", Boolean(bucket.hasBtw));
    patchClass(btn, "has-memory", Boolean(bucket.hasMemory));
    patchClass(btn, "is-search-hit", isHit);
    patchClass(btn, "is-search-dim", searchActive && !isHit);
    patchClass(btn, "is-search-current", isCurrent);

    const capKind = isHit ? "hit" : (bucket.hasBtw ? "btw" : (bucket.hasMemory ? "memory" : ""));
    if (btn._capEl) {
      btn._capEl.hidden = !capKind;
      if (capKind) btn._capEl.dataset.cap = capKind;
      else delete btn._capEl.dataset.cap;
    }
    tickEls.push(btn);
  };

  reconcileKeyed(wrap._ticksEl, buckets, {
    keyOf: (b) => b.key,
    create: (b) => {
      const btn = wrap._ticksEl.createEl("button", {
        cls: "ad-ruler-time__tick",
        attr: { type: "button" },
      });
      btn._srEl = btn.createSpan({ cls: "ad-sr-only" });
      btn._capEl = btn.createSpan({ cls: "ad-ruler-time__cap" });
      btn._capEl.hidden = true;
      btn._stemEl = btn.createSpan({ cls: "ad-ruler-time__stem" });
      btn.addEventListener?.("mouseenter", () => onHoverTick?.(btn));
      btn.addEventListener?.("focus", () => onHoverTick?.(btn));
      btn.addEventListener?.("blur", () => onHoverTick?.(null));
      btn.addEventListener?.("click", (event) => {
        event?.stopPropagation?.();
        if (btn._bucket) host._callbacks?.onSelectBucket?.(btn._bucket, event);
        if (event?.pointerType === "touch" || (typeof window !== "undefined" && window.matchMedia?.("(hover: none)")?.matches)) {
          onHoverTick?.(null);
        }
      });
      updateTick(btn, b);
      return btn;
    },
    update: updateTick,
  });
  host._rulerTickEls = tickEls;

  // 3. Honest empty-axis notice when no dated items exist in the selected window
  wrap._emptyEl.hidden = buckets.length > 0;
  if (buckets.length === 0) {
    patchText(wrap._emptyEl, t("当前时间窗内无带日期记录"));
  }

  // 4. Date landmark labels (<= 8)
  const updateLabel = (el, lbl) => {
    patchText(el, lbl.text || "");
    patchStyleVar(el, "--ad-lbl-x", `${Number(lbl.xPct || 0).toFixed(2)}%`);
    patchClass(el, "is-edge-start", lbl.edge === "start");
    patchClass(el, "is-edge-end", lbl.edge === "end");
  };
  reconcileKeyed(wrap._axisEl, labels, {
    keyOf: (l) => l.key,
    create: (l) => {
      const el = wrap._axisEl.createSpan({ cls: "ad-ruler-time__label" });
      updateLabel(el, l);
      return el;
    },
    update: updateLabel,
  });
}
