// Pure equal-time bucketing, window bounds, and calendar band geometry for the Attention Ruler Time Texture mode.
// L0 pure leaf: zero internal src/ imports, zero regex lookbehind, O(N) bucketing, <= 40 band DOM nodes.

export const TIME_AXIS_WINDOWS = Object.freeze(["7d", "30d", "90d", "all"]);
export const DEFAULT_TIME_AXIS_LAYERS = Object.freeze({
  tasks: true,
  sessions: true,
  btw: true,
  memories: true,
});

const DAY_MS = 86_400_000;
const MAX_BAND_NODES = 40;

const TONE_PRIORITY = Object.freeze({
  failed: 100,
  hitlimit: 95,
  needok: 90,
  review: 85,
  toreview: 85,
  waiting: 80,
  doing: 70,
  delegated: 68,
  queued: 66,
  paused: 60,
  suspended: 58,
  btw: 50,
  memory: 45,
  todo4ai: 40,
  done: 30,
  todo: 20,
  cancelled: 10,
});

function pad2(n) {
  return String(n).padStart(2, "0");
}

function normalizeCutoffMs(dayCutoffHours = 0) {
  const h = Number(dayCutoffHours);
  return Number.isFinite(h) && h > 0 && h < 24 ? Math.round(h * 3_600_000) : 0;
}

function startOfBizDayMs(ts, cutoffMs) {
  const shifted = new Date(ts - cutoffMs);
  const start = new Date(shifted.getFullYear(), shifted.getMonth(), shifted.getDate(), 0, 0, 0, 0);
  return start.getTime() + cutoffMs;
}

function formatDayKey(dt) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`;
}

/**
 * Normalize a persisted time-axis window preset.
 * @param {string} [raw]
 * @returns {"7d" | "30d" | "90d" | "all"}
 */
export function normalizeTimeAxisWindow(raw = "30d") {
  return TIME_AXIS_WINDOWS.includes(raw) ? /** @type {any} */ (raw) : "30d";
}

/**
 * Normalize persisted time-axis layer toggles.
 * @param {Record<string, any>} [raw]
 * @param {Record<string, any>} [fallback]
 * @returns {{ tasks: boolean, sessions: boolean, btw: boolean, memories: boolean }}
 */
export function normalizeTimeAxisLayers(raw = {}, fallback = DEFAULT_TIME_AXIS_LAYERS) {
  const src = raw && typeof raw === "object" ? raw : {};
  const fb = fallback && typeof fallback === "object" ? fallback : DEFAULT_TIME_AXIS_LAYERS;
  const pick = (k) => (typeof src[k] === "boolean" ? src[k] : (typeof fb[k] === "boolean" ? fb[k] : true));
  return {
    tasks: pick("tasks"),
    sessions: pick("sessions"),
    btw: pick("btw"),
    memories: pick("memories"),
  };
}

/**
 * Clamp equal-time slot count to `[48, 160]` based on track pixel width, with deterministic headless fallback.
 * @param {number} [trackWidthPx]
 * @param {number} [fallback]
 * @returns {number}
 */
export function clampSlotCount(trackWidthPx = 0, fallback = 96) {
  const w = Number(trackWidthPx);
  const raw = Number.isFinite(w) && w > 0 ? Math.floor(w / 6) : Math.round(Number(fallback) || 96);
  return Math.max(48, Math.min(160, raw));
}

/**
 * Separate enabled-layer events into genuinely dated events and undated backlog items.
 * Never fabricates timestamps for undated entries.
 * @param {readonly Record<string, any>[]} [events]
 * @param {{ layers?: Record<string, boolean> }} [opts]
 */
export function splitDatedAndUndated(events = [], { layers = DEFAULT_TIME_AXIS_LAYERS } = {}) {
  const active = normalizeTimeAxisLayers(layers);
  const dated = [];
  const undated = [];
  for (const ev of events || []) {
    if (!ev) continue;
    const layer = ev.layer || (ev.kind === "session" ? "sessions" : ev.kind === "btw" ? "btw" : ev.kind === "memory" ? "memories" : "tasks");
    if (!active[layer]) continue;
    const ts = Number(ev.ts ?? ev.eventTs ?? 0);
    if (Number.isFinite(ts) && ts > 0 && ev.tsPrecision !== "none") {
      dated.push(ev.ts === ts ? ev : { ...ev, ts });
    } else {
      undated.push(ev);
    }
  }
  return { dated, undated };
}

/**
 * Resolve equal-time axis window boundaries (`7d | 30d | 90d | all`), guarding degenerate spans.
 * @param {readonly Record<string, any>[]} [events]
 * @param {{ windowPreset?: string, now?: number, dayCutoffHours?: number }} [opts]
 */
export function resolveWindowBounds(events = [], { windowPreset = "30d", now = Date.now(), dayCutoffHours = 0 } = {}) {
  const preset = normalizeTimeAxisWindow(windowPreset);
  const cutoffMs = normalizeCutoffMs(dayCutoffHours);
  const safeNow = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const endOfToday = startOfBizDayMs(safeNow, cutoffMs) + DAY_MS;

  if (preset !== "all") {
    const days = preset === "7d" ? 7 : preset === "90d" ? 90 : 30;
    const endMs = endOfToday;
    const startMs = endMs - days * DAY_MS;
    return { startMs, endMs, spanMs: endMs - startMs, spanDays: days, preset };
  }

  let minTs = Infinity;
  let maxTs = -Infinity;
  for (const ev of events || []) {
    const ts = Number(ev?.ts ?? ev?.eventTs ?? 0);
    if (Number.isFinite(ts) && ts > 0 && ev?.tsPrecision !== "none") {
      if (ts < minTs) minTs = ts;
      if (ts > maxTs) maxTs = ts;
    }
  }
  if (!Number.isFinite(minTs)) {
    const startMs = endOfToday - 7 * DAY_MS;
    return { startMs, endMs: endOfToday, spanMs: endOfToday - startMs, spanDays: 7, preset };
  }

  const startMs = startOfBizDayMs(minTs, cutoffMs);
  let endMs = startOfBizDayMs(Math.max(maxTs, safeNow), cutoffMs) + DAY_MS;
  if (endMs - startMs < DAY_MS) endMs = startMs + DAY_MS;
  const spanMs = endMs - startMs;
  return {
    startMs,
    endMs,
    spanMs,
    spanDays: Math.max(1, Math.round(spanMs / DAY_MS)),
    preset,
  };
}

/**
 * Build weekend/week/month calendar bands (strictly capped at <= 40 DOM nodes) and <= maxLabels axis labels.
 * @param {number} startMs
 * @param {number} endMs
 * @param {{ dayCutoffHours?: number, maxLabels?: number }} [opts]
 */
export function buildDayBands(startMs, endMs, { dayCutoffHours = 0, maxLabels = 8 } = {}) {
  const spanMs = endMs - startMs;
  if (!(spanMs > 0)) return { bands: [], labels: [] };
  const cutoffMs = normalizeCutoffMs(dayCutoffHours);
  const spanDays = Math.max(1, Math.ceil(spanMs / DAY_MS));
  const pctOf = (ms) => Math.max(0, Math.min(100, ((ms - startMs) / spanMs) * 100));

  const bands = [];
  if (spanDays <= 14) {
    let cursor = startOfBizDayMs(startMs, cutoffMs);
    while (cursor < endMs && bands.length < MAX_BAND_NODES) {
      const next = cursor + DAY_MS;
      const dt = new Date(cursor - cutoffMs);
      const dow = dt.getDay();
      const sPct = pctOf(Math.max(cursor, startMs));
      const ePct = pctOf(Math.min(next, endMs));
      if (ePct > sPct) {
        bands.push({
          key: `day:${formatDayKey(dt)}`,
          startPct: sPct,
          widthPct: ePct - sPct,
          isWeekend: dow === 0 || dow === 6,
          isWeekStart: dow === 1,
          isMonthStart: dt.getDate() === 1,
          isMonthBand: false,
        });
      }
      cursor = next;
    }
  } else if (spanDays <= 180) {
    // Merge contiguous Sat+Sun into one weekend band (~26 max) + month-start boundary markers (<= 6) => always <= 40.
    let cursor = startOfBizDayMs(startMs, cutoffMs);
    let wkStart = null;
    let wkKey = "";
    const flushWeekend = (wkEnd) => {
      if (wkStart == null) return;
      const sPct = pctOf(Math.max(wkStart, startMs));
      const ePct = pctOf(Math.min(wkEnd, endMs));
      if (ePct > sPct && bands.length < MAX_BAND_NODES) {
        bands.push({
          key: `wk:${wkKey}`,
          startPct: sPct,
          widthPct: ePct - sPct,
          isWeekend: true,
          isWeekStart: false,
          isMonthStart: false,
          isMonthBand: false,
        });
      }
      wkStart = null;
      wkKey = "";
    };
    while (cursor < endMs) {
      const next = cursor + DAY_MS;
      const dt = new Date(cursor - cutoffMs);
      const dow = dt.getDay();
      if (dow === 0 || dow === 6) {
        if (wkStart == null) {
          wkStart = cursor;
          wkKey = formatDayKey(dt);
        }
      } else {
        flushWeekend(cursor);
      }
      if (dt.getDate() === 1 && cursor > startMs && bands.length < MAX_BAND_NODES) {
        const sPct = pctOf(cursor);
        bands.push({
          key: `m:${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`,
          startPct: sPct,
          widthPct: 0,
          isWeekend: false,
          isWeekStart: false,
          isMonthStart: true,
          isMonthBand: false,
        });
      }
      cursor = next;
    }
    flushWeekend(cursor);
  } else {
    // Long multi-month / multi-year span: alternating month bands stepped to guarantee <= 40 nodes.
    const startDt = new Date(startMs - cutoffMs);
    const endDt = new Date(endMs - cutoffMs);
    const totalMonths = (endDt.getFullYear() - startDt.getFullYear()) * 12 + (endDt.getMonth() - startDt.getMonth()) + 1;
    const monthStride = Math.max(1, Math.ceil(totalMonths / MAX_BAND_NODES));
    let mIdx = 0;
    let y = startDt.getFullYear();
    let m = startDt.getMonth();
    while (bands.length < MAX_BAND_NODES) {
      const mStart = new Date(y, m, 1, 0, 0, 0, 0).getTime() + cutoffMs;
      if (mStart >= endMs) break;
      const nextM = m + monthStride;
      const ny = y + Math.floor(nextM / 12);
      const nm = nextM % 12;
      const mEnd = new Date(ny, nm, 1, 0, 0, 0, 0).getTime() + cutoffMs;
      const sPct = pctOf(Math.max(mStart, startMs));
      const ePct = pctOf(Math.min(mEnd, endMs));
      if (ePct > sPct) {
        bands.push({
          key: `mb:${y}-${pad2(m + 1)}`,
          startPct: sPct,
          widthPct: ePct - sPct,
          isWeekend: false,
          isWeekStart: false,
          isMonthStart: mStart > startMs,
          isMonthBand: mIdx % 2 === 1,
        });
      }
      y = ny;
      m = nm;
      mIdx += 1;
    }
  }

  // Non-overlapping date landmark labels (<= maxLabels)
  const cap = Math.max(2, Math.min(8, Number(maxLabels) || 8));
  const labelCount = spanDays <= 1 ? 3 : Math.min(cap, Math.max(2, Math.min(spanDays, 6)));
  const labels = [];
  const seenText = new Set();
  for (let i = 0; i < labelCount; i += 1) {
    const frac = labelCount === 1 ? 0 : i / (labelCount - 1);
    const ts = startMs + frac * spanMs;
    const dt = new Date(ts - cutoffMs);
    const text = spanDays > 180
      ? `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}`
      : `${pad2(dt.getMonth() + 1)}/${pad2(dt.getDate())}`;
    if (seenText.has(text) && i > 0 && i < labelCount - 1) continue;
    seenText.add(text);
    labels.push({
      key: `lbl:${i}:${text}`,
      xPct: frac * 100,
      text,
      edge: i === 0 ? "start" : (i === labelCount - 1 ? "end" : "mid"),
    });
  }

  return { bands: bands.slice(0, MAX_BAND_NODES), labels };
}

function eventSeverity(ev) {
  const color = String(ev?.colorTone || ev?.tone || "todo").toLowerCase();
  return TONE_PRIORITY[color] ?? TONE_PRIORITY[String(ev?.tone || "todo").toLowerCase()] ?? 20;
}

/**
 * Bucket dated events in O(N) into equal-time slots `[0, slotCount)`.
 * Empty time gaps stay empty so true temporal texture is preserved.
 * @param {readonly Record<string, any>[]} [events]
 * @param {{
 *   startMs?: number,
 *   endMs?: number,
 *   slotCount?: number,
 *   searchActive?: boolean,
 *   searchHitIds?: Set<string> | null,
 * }} [opts]
 */
export function bucketTimeAxisEvents(events = [], {
  startMs = 0,
  endMs = 0,
  slotCount = 96,
  searchActive = false,
  searchHitIds = null,
} = {}) {
  const span = endMs - startMs;
  if (!(span > 0)) return [];
  const slots = Math.max(1, Math.min(160, Math.round(Number(slotCount) || 96)));
  const hitSet = searchActive && searchHitIds instanceof Set ? searchHitIds : null;
  const bySlot = new Map();

  for (const ev of events || []) {
    const ts = Number(ev?.ts ?? ev?.eventTs ?? 0);
    if (!Number.isFinite(ts) || ts <= 0 || ev?.tsPrecision === "none") continue;
    if (ts < startMs || ts > endMs) continue;
    const rawIdx = Math.floor(((ts - startMs) / span) * slots);
    const idx = Math.min(slots - 1, Math.max(0, rawIdx));
    let list = bySlot.get(idx);
    if (!list) {
      list = [];
      bySlot.set(idx, list);
    }
    list.push(ev);
  }

  const indices = [...bySlot.keys()].sort((a, b) => a - b);
  const buckets = [];

  for (const idx of indices) {
    const rawEvents = bySlot.get(idx);
    const sorted = [...rawEvents].sort((a, b) => {
      const ha = hitSet?.has(a.key) ? 1 : 0;
      const hb = hitSet?.has(b.key) ? 1 : 0;
      if (hb !== ha) return hb - ha;
      const sa = eventSeverity(a);
      const sb = eventSeverity(b);
      if (sb !== sa) return sb - sa;
      const ta = Number(a.ts ?? a.eventTs) || 0;
      const tb = Number(b.ts ?? b.eventTs) || 0;
      if (tb !== ta) return tb - ta;
      return String(a.key || "").localeCompare(String(b.key || ""));
    });

    let dominantTone = "todo";
    let dominantColorTone = "todo";
    let bestSev = -1;
    let hasAttention = false;
    let hasBtw = false;
    let hasMemory = false;
    let hasExact = false;
    const kindSet = new Set();
    const matchedEvents = [];

    for (const ev of sorted) {
      const kind = ev.kind || "task";
      kindSet.add(kind);
      if (ev.layer === "btw" || kind === "btw") hasBtw = true;
      if (ev.layer === "memories" || kind === "memory") hasMemory = true;
      if (ev.tsPrecision === "exact") hasExact = true;
      if (ev.tone === "failed" || ev.tone === "review" || ev.hasPendingQuestion) hasAttention = true;
      if (hitSet?.has(ev.key)) matchedEvents.push(ev);
      const sev = eventSeverity(ev);
      if (sev > bestSev) {
        bestSev = sev;
        dominantTone = ev.tone || "todo";
        dominantColorTone = ev.colorTone || ev.tone || "todo";
      }
    }

    const count = sorted.length;
    const hitCount = matchedEvents.length;
    let height = 40;
    if (hasAttention || count >= 4) height = 100;
    else if (count >= 2 || dominantTone === "doing" || hasBtw || hasMemory) height = 68;
    if (searchActive && hitCount > 0) {
      height = Math.max(height, hitCount >= 2 ? 100 : 68);
    }

    const kinds = [...kindSet];
    const xPct = Math.max(0.5, Math.min(99.5, ((idx + 0.5) / slots) * 100));
    buckets.push({
      index: idx,
      key: `slot:${idx}`,
      xPct,
      startMs: startMs + (idx / slots) * span,
      endMs: startMs + ((idx + 1) / slots) * span,
      events: sorted,
      count,
      hitCount,
      matchedEvents,
      dominantTone,
      dominantColorTone,
      dominantKind: kinds.length > 1 ? "mixed" : (kinds[0] || "task"),
      kinds,
      height,
      hasAttention,
      hasBtw,
      hasMemory,
      precision: hasExact ? "exact" : "day",
      primaryEvent: matchedEvents[0] || sorted[0],
    });
  }

  return buckets;
}
