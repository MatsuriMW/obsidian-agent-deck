// Pure domain logic for cross-project / cross-Agent attention modeling, ruler bars,
// view grouping, priority normalization, read-digest staging, and 6-dot pagination.

import { fallbackSessionPromptTitle, resolveSessionDisplayTitle } from "../core/session-title-core.js";
import {
  DEFAULT_TIME_AXIS_LAYERS,
  TIME_AXIS_WINDOWS,
  normalizeTimeAxisLayers,
  normalizeTimeAxisWindow,
} from "../core/attention-time-axis.js";

export const ALL_PROJECTS_ID = "__all__";
export const PROJECT_TASK_BOARD_TYPE = "agent-deck-project-task-board";
export const MAX_PINNED_ITEMS = 5;
export const PROJECT_BOARD_UI_VERSION = 4;
export const PRIMARY_BOARD_TABS = Object.freeze([
  "decision",
  "progress",
  "publish",
  "agents",
  "board",
  "list",
]);
export const BOARD_VIEW_MODES = Object.freeze([
  ...PRIMARY_BOARD_TABS,
  "estimate",
]);
export const BOARD_COLUMN_IDS = Object.freeze([
  "todo",
  "doing",
  "review",
  "done",
  "paused",
]);

/**
 * Normalize persisted column order: keep valid known IDs without duplicates and append missing columns in default order.
 * @param {readonly string[]} [raw]
 */
export function normalizeBoardColumnOrder(raw = []) {
  const valid = new Set(BOARD_COLUMN_IDS);
  const picked = Array.isArray(raw) ? raw.filter((id) => valid.has(id)) : [];
  return [...new Set([...picked, ...BOARD_COLUMN_IDS])];
}

/**
 * Move `sourceId` before or after `targetId` within the board column list.
 * @param {readonly string[]} [order]
 */
export function reorderBoardColumns(order = BOARD_COLUMN_IDS, sourceId = "", targetId = "", after = false) {
  const norm = normalizeBoardColumnOrder(order);
  if (!sourceId || !targetId || sourceId === targetId) return norm;
  if (!norm.includes(sourceId) || !norm.includes(targetId)) return norm;
  const next = norm.filter((id) => id !== sourceId);
  const targetIdx = next.indexOf(targetId);
  next.splice(targetIdx + (after ? 1 : 0), 0, sourceId);
  return next;
}

const LEGACY_V1_TABS_6 = "decision,progress,board,list,publish,agents";
const LEGACY_V1_TABS_7 = "decision,progress,board,list,publish,agents,estimate";

export const ALTITUDE_LEVELS = Object.freeze([
  { level: 0, id: "concise", short: "简洁" },
  { level: 1, id: "detail", short: "详情" },
  { level: 2, id: "tech", short: "技术" },
]);

const PRIORITY_MAP = Object.freeze({
  A: { code: "A", tier: "p0", rank: 3 },
  P0: { code: "A", tier: "p0", rank: 3 },
  B: { code: "B", tier: "p1", rank: 2 },
  P1: { code: "B", tier: "p1", rank: 2 },
  C: { code: "C", tier: "p2", rank: 1 },
  P2: { code: "C", tier: "p2", rank: 1 },
});

const EMPTY_PRIORITY = Object.freeze({ code: "", tier: "", rank: 0 });
const FAILED_KWS = new Set(["ERRORED", "HITLIMIT", "FAILED"]);
const REVIEW_KWS = new Set(["NEEDOK", "TOREVIEW", "WAITING", "WAIT"]);
const DOING_KWS = new Set(["DOING", "NOW", "IN-PROGRESS", "DELEGATED", "QUEUED"]);
const RUNNING_STATES = new Set(["run", "starting", "running", "busy", "wait", "quiet", "queued"]);
const SETTLED_KWS = new Set(["DONE", "CANCELLED", "CANCELED"]);

/**
 * 将任务关键字或运行时状态映射为与 keyword.css 一致的细粒度语义色调名。
 * @param {{ kw?: string, runtimeState?: string, tone?: string, hasPendingQuestion?: boolean }} [input]
 * @returns {string}
 */
export function resolveSemanticColorTone({ kw = "", runtimeState = "", tone = "todo", hasPendingQuestion = false } = {}) {
  const upperKw = String(kw || "").trim().toUpperCase();
  const rt = String(runtimeState || "").trim().toLowerCase();
  const baseTone = String(tone || "todo").trim().toLowerCase() || "todo";

  if (baseTone === "done") {
    return (upperKw === "CANCELLED" || upperKw === "CANCELED" || upperKw === "NO") ? "cancelled" : "done";
  }
  if (upperKw === "CANCELLED" || upperKw === "CANCELED" || upperKw === "NO") return "cancelled";
  if (upperKw === "DONE" || upperKw === "YES") return "done";
  if (upperKw === "HITLIMIT" || rt === "limit") return "hitlimit";
  if (upperKw === "FAILED" || upperKw === "ERRORED" || rt === "error") return "failed";
  if (upperKw === "NEEDOK" || rt === "needs-approval" || hasPendingQuestion) return "needok";
  if (upperKw === "TOREVIEW") return "toreview";
  if (upperKw === "WAITING" || upperKw === "WAIT" || upperKw === "MAYBE" || rt === "wait" || rt === "quiet") return "waiting";
  if (upperKw === "DELEGATED") return "delegated";
  if (upperKw === "QUEUED" || rt === "queued") return "queued";
  if (upperKw === "DOING" || upperKw === "NOW" || upperKw === "IN-PROGRESS" || rt === "run" || rt === "starting" || rt === "running" || rt === "busy") return "doing";
  if (upperKw === "PAUSED") return "paused";
  if (upperKw === "SUSPENDED") return "suspended";
  if (upperKw === "TODO4AI" || upperKw === "TODOFORAI" || upperKw === "TODO2AI" || upperKw === "TODOTOAI") return "todo4ai";
  if (upperKw === "TODO" || upperKw === "LATER") return "todo";
  if (rt === "settled") return "done";
  return baseTone;
}

/** Clean raw Markdown markers and link syntax for readable UI display without altering disk files. */
export function formatDisplaySummary(raw = "") {
  const s = String(raw || "");
  if (!s) return "";
  return s
    .replace(/\[([^\]]*)\]\([^)]+\)/g, (_, label) => (/^\s*🔗\s*$/.test(label) ? "" : label.trim()))
    .replace(/\*\*([^*\n]+)\*\*/g, "$1")
    .replace(/__([^_\n]+)__/g, "$1")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/([：:])\s+/g, "$1 ")
    .trim();
}

/** Extract concise single-concept summary (preferring conclusion over echoed task prompt) for calm cards. */
export function extractConciseSummary(raw = "") {
  const s = formatDisplaySummary(raw);
  if (!s) return "";
  const conclMatch = /(?:^|[；;]\s*)结论[：:]\s*(.+)$/u.exec(s);
  if (conclMatch && conclMatch[1].trim()) return conclMatch[1].trim();
  return s.replace(/^任务[：:]\s*/u, "").trim();
}

/** Strip redundant project prefix, auto-log robot/clock wrapper, or priority marker already shown by badges. */
export function cleanDisplayTaskTitle(title = "", { projectName = "", hasPriorityBadge = false, stripAutoPrefix = false } = {}) {
  let out = String(title || "").trim();
  if (!out) return "";
  const stripPrio = (val) => val.replace(/^\s*(?:\[#[ABC]\]|P[0-3])(?:\s+|$)/i, "").trim();
  if (hasPriorityBadge) {
    const next = stripPrio(out);
    if (next) out = next;
  }
  const shouldStripAuto = stripAutoPrefix || /^🤖/u.test(out);
  if (shouldStripAuto) {
    let cleaned = out
      .replace(/^🤖\s*/u, "")
      .replace(/^\d{1,2}[:：]\d{2}(?:\s*[–—-]\s*\d{1,2}[:：]\d{2})?\s*/, "")
      .trim();
    if (/^\*\*.*\*\*$/u.test(cleaned)) cleaned = cleaned.slice(2, -2).trim();
    else cleaned = cleaned.replace(/^\*\*|\*\*$/g, "").trim();
    if (cleaned) out = cleaned;
  }
  const proj = String(projectName || "").trim();
  if (proj) {
    const esc = proj.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(`^(?:\\*\\*)?(?:\\[\\[)?${esc}(?:\\]\\])?\\s*(?:->|→)\\s*`, "i");
    let stripped = out.replace(re, "").trim();
    if (stripped === out) {
      stripped = out.replace(/^(?:\*\*)?(?:\[\[[^\]\n]+\]\]|[a-z0-9][a-z0-9._/-]*)\s*(?:->|→)\s*/i, "").trim();
    }
    if (stripped) out = stripped.replace(/\*\*$/g, "").trim();
  }
  if (hasPriorityBadge) {
    const next = stripPrio(out);
    if (next) out = next;
  }
  return out;
}

/** Normalize project or inline task priority (`A/B/C` and `P0/P1/P2/P3`) into a unified descriptor. */
export function normalizePriority(raw = "") {
  const key = String(raw || "").trim().toUpperCase();
  return PRIORITY_MAP[key] || EMPTY_PRIORITY;
}

/** Deterministic digest used for refresh-deferred `[✓✓]` mark-read tracking. */
export function taskReadDigest(item = {}) {
  const recLen = Array.isArray(item.recordLines) ? item.recordLines.length : 0;
  const sortTs = Number(item.sortTs) || 0;
  const hasQ = item.hasPendingQuestion ? 1 : 0;
  const kw = String(item.kw || "").toUpperCase();
  const rt = String(item.runtimeState || "");
  const exLen = String(item.excerpt || "").length;
  return `${recLen}:${sortTs}:${hasQ}:${kw}:${rt}:${exLen}`;
}

/** True when a task/session carries unreviewed activity or requires attention. */
export function isTaskUnread(item = {}, readDigests = {}) {
  const upperKw = String(item?.kw || "").toUpperCase();
  if (SETTLED_KWS.has(upperKw) || item?.column === "done" || item?.runtimeState === "settled") {
    return false;
  }
  if (item?.key && readDigests && readDigests[item.key] === taskReadDigest(item)) {
    return false;
  }
  const recLen = Array.isArray(item?.recordLines) ? item.recordLines.length : 0;
  return Boolean(
    item?.hasPendingQuestion
    || item?.column === "review"
    || item?.column === "paused"
    || item?.runtimeState === "needs-approval"
    || item?.runtimeState === "error"
    || item?.runtimeState === "limit"
    || recLen > 0
    || item?.excerpt
    || item?.column === "doing",
  );
}

/** Normalize a task title or detail snippet for redundancy comparison. */
function normTaskSnippet(raw = "") {
  return formatDisplaySummary(raw)
    .replace(/^(?:❓|💬|📋|💡|✍️?)\s*/gu, "")
    .replace(/^(?:第\d+轮|Round\s+\d+)[：:]\s*/iu, "")
    .replace(/^(?:任务|结论|答|Task|Conclusion|Answer)[：:]\s*/iu, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

function isRedundantText(candidate = "", titleText = "") {
  const c = normTaskSnippet(candidate);
  if (!c) return true;
  const t = normTaskSnippet(titleText);
  return Boolean(t && (c === t || (t.length >= 6 && t.includes(c))));
}

function clipHoverText(text = "", max = 240) {
  const s = String(text || "").trim();
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : s;
}

/** Extract concise non-redundant task context for attention-ruler hover tooltips. */
export function extractTaskHoverDetail(item = {}, { title = "", projectName = "", usage = null, autoTitles = null } = {}) {
  const effectiveProj = String(item?.projectName || projectName || "").trim();
  if (item?.hasPendingQuestion && item?.pendingQuestion) {
    const q = formatDisplaySummary(item.pendingQuestion);
    if (q && !isRedundantText(q, title)) return clipHoverText(`❓ ${q}`, 240);
  }
  if (item?.excerpt) {
    const ex = formatDisplaySummary(item.excerpt);
    if (ex && !isRedundantText(ex, title)) return clipHoverText(ex, 240);
  }
  if (Array.isArray(item?.recordLines) && item.recordLines.length) {
    const picked = [];
    for (const rawLine of item.recordLines) {
      const trimmed = String(rawLine || "").trim();
      if (!trimmed || /^[⏱🔗]/u.test(trimmed)) continue;
      const cleaned = formatDisplaySummary(
        trimmed.replace(/<!--[\s\S]*?-->/g, "").replace(/\s+\^[A-Za-z0-9-]+\s*$/, ""),
      ).replace(/^((?:❓|💬|📋|💡|✍️?)\s*)?(?:第\d+轮|Round\s+\d+)[：:]\s*/iu, "$1").trim();
      if (!cleaned || isRedundantText(cleaned, title)) continue;
      if (picked.some((prev) => isRedundantText(cleaned, prev))) continue;
      picked.push(cleaned);
      if (picked.length >= 2) break;
    }
    if (picked.length) return clipHoverText(picked.join("\n"), 240);
  }
  const sessionTitle = resolveSessionDisplayTitle(item?.session, { usage, autoTitles, max: 80 });
  const sessionCandidates = [
    cleanDisplayTaskTitle(sessionTitle, { projectName: effectiveProj, stripAutoPrefix: true }),
    formatDisplaySummary(item?.session?.step || ""),
    formatDisplaySummary(fallbackSessionPromptTitle(item?.session?.text || "", { max: 80 })),
  ];
  for (const cand of sessionCandidates) {
    if (cand && !isRedundantText(cand, title)) return clipHoverText(cand, 240);
  }
  return "";
}

/** Compute asymmetric attention ruler bar profile for a task or external session card. */
export function taskAttentionProfile(
  item = {},
  { readDigests = {}, deferredKeys = new Set(), pinnedKeys = new Set(), projectName = "", usage = null, autoTitles = null } = {},
) {
  const upperKw = String(item?.kw || "").toUpperCase();
  const rt = String(item?.runtimeState || "");
  const col = String(item?.column || "todo");
  const unread = isTaskUnread(item, readDigests);
  const deferred = Boolean(item?.key && deferredKeys?.has?.(item.key));
  const pinned = Boolean(item?.key && pinnedKeys?.has?.(item.key));
  const priority = normalizePriority(item?.priority || item?.projectPriority || "");

  let tone = "todo";
  let height = 40;
  let segment = "active";

  if (col === "done" || SETTLED_KWS.has(upperKw)) {
    tone = "done";
    height = 40;
    segment = "settled";
  } else if (FAILED_KWS.has(upperKw) || rt === "error" || rt === "limit") {
    tone = "failed";
    height = 100;
    segment = "attention";
  } else if (col === "review" || REVIEW_KWS.has(upperKw) || item?.hasPendingQuestion || rt === "needs-approval") {
    tone = "review";
    height = 100;
    segment = "attention";
  } else if (col === "doing" || DOING_KWS.has(upperKw) || RUNNING_STATES.has(rt)) {
    tone = "doing";
    height = unread ? 68 : 40;
    segment = "active";
  } else if (col === "paused" || upperKw === "PAUSED" || upperKw === "SUSPENDED") {
    tone = "paused";
    height = unread ? 68 : 40;
    segment = "active";
  } else if (rt === "settled") {
    tone = "done";
    height = 40;
    segment = "settled";
  } else {
    tone = "todo";
    height = upperKw === "TODO4AI" ? 68 : 40;
    segment = "active";
  }

  let tier = 0;
  if (segment !== "settled") {
    const recLen = Array.isArray(item?.recordLines) ? item.recordLines.length : 0;
    const signal = (item?.hasPendingQuestion ? 2 : 0)
      + (rt === "needs-approval" ? 2 : 0)
      + (unread ? Math.min(3, recLen || (item?.excerpt ? 1 : 0)) : 0)
      + ((Array.isArray(item?.sids) ? item.sids.length : 0) > 1 ? 1 : 0);
    tier = signal >= 3 ? 2 : signal >= 1 ? 1 : 0;
  }

  const stateLabel = item?.hasPendingQuestion
    ? "❓"
    : (item?.runtimeLabel || upperKw || col);

  const colorTone = resolveSemanticColorTone({
    kw: item?.kw,
    runtimeState: item?.runtimeState,
    tone,
    hasPendingQuestion: Boolean(item?.hasPendingQuestion),
  });
  const effectiveProjectName = String(item?.projectName || projectName || "").trim();
  const sessionFallback = resolveSessionDisplayTitle(item?.session, { usage, autoTitles, max: 80 });
  const cleanedTitle = cleanDisplayTaskTitle(item?.title || "", {
    projectName: effectiveProjectName,
    hasPriorityBadge: Boolean(priority?.code),
    stripAutoPrefix: true,
  }) || formatDisplaySummary(sessionFallback) || String(item?.title || "").trim();
  const cleanedParent = cleanDisplayTaskTitle(item?.parentTitle || "", {
    projectName: effectiveProjectName,
    hasPriorityBadge: false,
    stripAutoPrefix: true,
  });
  const parentTitle = cleanedParent && !isRedundantText(cleanedParent, cleanedTitle) ? cleanedParent : "";
  const detail = extractTaskHoverDetail(item, { title: cleanedTitle, projectName: effectiveProjectName, usage, autoTitles });

  return {
    key: item?.key || "",
    title: cleanedTitle,
    parentTitle,
    detail,
    column: BOARD_COLUMN_IDS.includes(col) ? col : "todo",
    tone,
    colorTone,
    height,
    tier,
    segment,
    unread,
    deferred,
    pinned,
    priority,
    agent: item?.agent || "",
    projectName: item?.projectName || "",
    stateLabel,
    sortTs: Number(item?.sortTs) || 0,
  };
}

/** Compute asymmetric attention ruler bar profile for a sidebar project folder card. */
export function projectAttentionProfile(folder = {}, detail = {}, { key = "" } = {}) {
  const counts = folder?.counts || {};
  const hasError = (Number(counts.error) || 0) + (Number(counts.limit) || 0) > 0;
  const hasReview = (Number(counts.attention) || 0) > 0 || (Number(counts.waiting) || 0) > 0;
  const hasRun = (Number(counts.running) || 0) > 0 || (Number(counts.queued) || 0) > 0;

  const tone = hasError ? "failed" : hasReview ? "review" : hasRun ? "doing" : "done";
  const height = hasError || hasReview ? 100 : hasRun ? 68 : 40;
  const segment = hasError || hasReview ? "attention" : hasRun ? "active" : "settled";
  const load = (Number(counts.error) || 0)
    + (Number(counts.limit) || 0)
    + (Number(counts.attention) || 0)
    + (Number(counts.waiting) || 0)
    + (Number(counts.running) || 0);
  const tier = load >= 3 ? 2 : load >= 1 ? 1 : 0;
  const priority = normalizePriority(detail?.priority || "");
  const pinned = Boolean(detail?.pinned);
  const activityClass = hasError || hasReview || pinned
    ? "is-attention"
    : hasRun
      ? "is-active"
      : "is-quiet";

  const colorTone = (Number(counts.error) || 0) > 0 ? "failed"
    : (Number(counts.limit) || 0) > 0 ? "hitlimit"
    : (Number(counts.attention) || 0) > 0 ? "needok"
    : (Number(counts.waiting) || 0) > 0 ? "waiting"
    : (Number(counts.running) || 0) > 0 ? "doing"
    : (Number(counts.queued) || 0) > 0 ? "queued"
    : "done";
  return {
    key: key || folder?.id || "",
    title: folder?.name || "",
    tone,
    colorTone,
    height,
    tier,
    segment,
    unread: hasError || hasReview || hasRun,
    deferred: false,
    pinned,
    priority,
    agent: Array.isArray(folder?.agents) ? folder.agents[0] || "" : "",
    projectName: folder?.name || "",
    stateLabel: hasError ? "异常" : hasReview ? "等你" : hasRun ? "在跑" : "",
    sortTs: Number(folder?.latestAt) || 0,
    activityClass,
  };
}

/** Compute asymmetric attention ruler bar profile for a single Agent session. */
export function sessionAttentionProfile(session = {}, { key = "", usage = null, autoTitles = null } = {}) {
  const st = String(session?.state || "");
  const isError = st === "error" || st === "limit";
  const isReview = st === "wait" || st === "needs-approval" || st === "quiet";
  const isRun = st === "run" || st === "starting" || st === "running" || st === "busy" || st === "queued";

  const tone = isError ? "failed" : isReview ? "review" : isRun ? "doing" : "done";
  const height = isError || isReview ? 100 : isRun ? 68 : 40;
  const segment = isError || isReview ? "attention" : isRun ? "active" : "settled";
  const tier = segment !== "settled" ? 1 : 0;
  const stateLabel = isError ? "异常" : isReview ? "等你" : isRun ? "在跑" : "";

  const colorTone = resolveSemanticColorTone({ runtimeState: st, tone });
  return {
    key: key || `${session?.agent || ""}:${session?.sid || ""}`,
    title: resolveSessionDisplayTitle(session, { usage, autoTitles, fallback: session?.sid || "", max: 80 }),
    tone,
    colorTone,
    height,
    tier,
    segment,
    unread: segment !== "settled",
    deferred: false,
    pinned: false,
    priority: EMPTY_PRIORITY,
    agent: session?.agent || "",
    projectName: "",
    stateLabel,
    sortTs: Number(session?.lastAt || session?.at) || 0,
  };
}

/** Detect bars that just escalated from `< 100` to `100` so the ruler can animate them rising. */
export function diffEscalations(prevHeights = new Map(), bars = []) {
  const escalating = new Map();
  const nextHeights = new Map();
  for (const bar of bars || []) {
    if (!bar?.key) continue;
    const h = Number(bar.height) || 40;
    nextHeights.set(bar.key, h);
    if (prevHeights?.has?.(bar.key)) {
      const prev = Number(prevHeights.get(bar.key)) || 40;
      if (prev < 100 && h === 100) escalating.set(bar.key, prev);
    }
  }
  return { escalating, nextHeights };
}

function defaultCompareProfiles(a, b) {
  if (a.deferred !== b.deferred) return a.deferred ? 1 : -1;
  if (a.segment === "attention" || b.segment === "attention") {
    const prioDiff = (b.priority?.rank || 0) - (a.priority?.rank || 0);
    if (prioDiff) return prioDiff;
  }
  if (b.height !== a.height) return b.height - a.height;
  if (b.tier !== a.tier) return b.tier - a.tier;
  if (b.sortTs !== a.sortTs) return b.sortTs - a.sortTs;
  return String(a.key).localeCompare(String(b.key));
}

function applySavedOrder(items, orderList = [], frozenPos = null) {
  if (frozenPos && frozenPos.size) {
    return [...items].sort((a, b) => {
      const fa = frozenPos.has(a.key) ? frozenPos.get(a.key) : Number.MAX_SAFE_INTEGER;
      const fb = frozenPos.has(b.key) ? frozenPos.get(b.key) : Number.MAX_SAFE_INTEGER;
      return fa - fb || defaultCompareProfiles(a, b);
    });
  }
  if (!Array.isArray(orderList) || !orderList.length) {
    return [...items].sort(defaultCompareProfiles);
  }
  const pos = new Map(orderList.map((k, idx) => [k, idx]));
  return [...items].sort((a, b) => {
    const pa = pos.has(a.key) ? pos.get(a.key) : Number.MAX_SAFE_INTEGER;
    const pb = pos.has(b.key) ? pos.get(b.key) : Number.MAX_SAFE_INTEGER;
    return pa - pb || defaultCompareProfiles(a, b);
  });
}

/**
 * Group ruler profiles into visual segments (`attention | active | settled`,
 * `run_unread | run_read`, `columns`, or single group) respecting frozen/manual ordering.
 * @param {any[]} [profiles]
 * @param {{ manualOrder?: Record<string, any>, frozenOrder?: any[] | null, groupBy?: string, columnOrder?: readonly string[] }} [opts]
 */
export function groupRulerBars(
  profiles = [],
  { manualOrder = {}, frozenOrder = null, groupBy = "lifecycle", columnOrder = BOARD_COLUMN_IDS } = {},
) {
  const frozenPos = Array.isArray(frozenOrder) && frozenOrder.length
    ? new Map(frozenOrder.map((k, idx) => [k, idx]))
    : null;

  if (groupBy === "single") {
    if (!profiles.length) return [];
    return [{ key: "single", bars: applySavedOrder(profiles, manualOrder.single, frozenPos) }];
  }

  if (groupBy === "columns") {
    const normCols = normalizeBoardColumnOrder(columnOrder);
    const byCol = new Map(normCols.map((id) => [id, []]));
    for (const prof of profiles) {
      const colId = byCol.has(prof?.column) ? prof.column : "todo";
      byCol.get(colId).push(prof);
    }
    const groups = [];
    for (const colId of normCols) {
      const list = byCol.get(colId);
      if (!list?.length) continue;
      const groupKey = `col:${colId}`;
      groups.push({
        key: groupKey,
        columnId: colId,
        bars: applySavedOrder(list, manualOrder[groupKey], frozenPos),
      });
    }
    return groups;
  }

  if (groupBy === "progress") {
    const unread = profiles.filter((p) => p.unread);
    const read = profiles.filter((p) => !p.unread);
    const out = [];
    if (unread.length) out.push({ key: "run_unread", bars: applySavedOrder(unread, manualOrder.run_unread, frozenPos) });
    if (read.length) out.push({ key: "run_read", bars: applySavedOrder(read, manualOrder.run_read, frozenPos) });
    return out;
  }

  /** @type {Array<[string, any[]]>} */
  const buckets = [
    ["attention", []],
    ["active", []],
    ["settled", []],
  ];
  const bySeg = new Map(buckets);
  for (const prof of profiles) {
    const seg = bySeg.has(prof.segment) ? prof.segment : "active";
    bySeg.get(seg).push(prof);
  }
  const groups = [];
  for (const [seg, list] of buckets) {
    if (!list.length) continue;
    groups.push({ key: seg, bars: applySavedOrder(list, manualOrder[seg], frozenPos) });
  }
  return groups;
}

/** Aggregate cross-Agent summary counts for the Agents filter bar & view. */
export function collectAgentSummaries(items = [], profilesByKey = new Map()) {
  const map = new Map();
  let attention = 0;
  let running = 0;
  let failed = 0;
  const unassigned = { total: 0, attention: 0, running: 0, failed: 0 };
  for (const item of items || []) {
    const agent = item?.agent || "";
    const prof = profilesByKey.get(item.key) || taskAttentionProfile(item);
    const isAtt = prof.segment === "attention";
    const isRun = prof.tone === "doing" && prof.segment !== "settled";
    const isFail = prof.tone === "failed";
    if (isAtt) attention += 1;
    if (isRun) running += 1;
    if (isFail) failed += 1;
    if (!agent) {
      unassigned.total += 1;
      if (isAtt) unassigned.attention += 1;
      if (isRun) unassigned.running += 1;
      if (isFail) unassigned.failed += 1;
      continue;
    }
    let entry = map.get(agent);
    if (!entry) {
      entry = { id: agent, total: 0, attention: 0, running: 0, failed: 0 };
      map.set(agent, entry);
    }
    entry.total += 1;
    if (isAtt) entry.attention += 1;
    if (isRun) entry.running += 1;
    if (isFail) entry.failed += 1;
  }
  const agents = [...map.values()].sort(
    (a, b) => (b.failed - a.failed) || (b.attention - a.attention) || (b.running - a.running) || (b.total - a.total) || a.id.localeCompare(b.id),
  );
  return { total: (items || []).length, attention, running, failed, unassigned, agents };
}

/** Partition `doing` items into unread/read and optional WIP executing vs queued slots. */
export function partitionProgressItems(items = [], profilesByKey = new Map(), { wipLimit = 0 } = {}) {
  const unread = [];
  const read = [];
  const executing = [];
  const queued = [];
  for (const item of items || []) {
    const prof = profilesByKey.get(item.key) || taskAttentionProfile(item);
    if (prof.unread) unread.push(item);
    else read.push(item);
  }
  const limit = Number(wipLimit) > 0 ? Number(wipLimit) : 0;
  if (limit > 0) {
    let activeUsed = 0;
    for (const item of unread) {
      if (item.runtimeState === "queued" || activeUsed >= limit) queued.push(item);
      else {
        executing.push(item);
        activeUsed += 1;
      }
    }
  }
  return { unread, read, executing, queued };
}

/**
 * Summarize lists longer than `maxVisible` (default 5) keeping the oldest anchor
 * and newest items visible while collapsing the middle into a 6-dot `…… N 项` marker.
 */
export function paginateSummaryList(items = [], { maxVisible = 5, expanded = false, desc = false } = {}) {
  const list = Array.isArray(items) ? items : [];
  if (!list.length) return { truncated: false, hiddenCount: 0, segments: [] };
  const ordered = desc ? [...list].reverse() : [...list];
  if (expanded || ordered.length <= maxVisible) {
    return {
      truncated: false,
      hiddenCount: 0,
      segments: ordered.map((item, idx) => ({ type: "item", item, index: idx })),
    };
  }
  const keepIndices = new Set([0, ordered.length - 1]);
  if (desc) {
    for (let i = 1; i < ordered.length - 1 && keepIndices.size < maxVisible; i += 1) {
      keepIndices.add(i);
    }
  } else {
    for (let i = ordered.length - 2; i > 0 && keepIndices.size < maxVisible; i -= 1) {
      keepIndices.add(i);
    }
  }
  const segments = [];
  let hiddenRun = 0;
  let hiddenCount = 0;
  for (let i = 0; i < ordered.length; i += 1) {
    if (keepIndices.has(i)) {
      if (hiddenRun > 0) {
        segments.push({ type: "more", count: hiddenRun });
        hiddenRun = 0;
      }
      segments.push({ type: "item", item: ordered[i], index: i });
    } else {
      hiddenRun += 1;
      hiddenCount += 1;
    }
  }
  if (hiddenRun > 0) segments.push({ type: "more", count: hiddenRun });
  return { truncated: hiddenCount > 0, hiddenCount, segments };
}

/** Normalize persisted primary tab order without duplicates. */
function normalizeBoardTabOrder(raw = []) {
  const validPrimary = new Set(PRIMARY_BOARD_TABS);
  const picked = Array.isArray(raw) ? raw.filter((id) => validPrimary.has(id)) : [];
  return [...new Set([...picked, ...PRIMARY_BOARD_TABS])];
}

function clampFocusSplitRatio(val, fallback = 50) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(30, Math.min(70, Math.round(n)));
}

function normalizeRulerMode(raw, fallback = "status") {
  if (raw === "time" || raw === "status") return raw;
  return fallback === "time" ? "time" : "status";
}

function rulerLayersEqual(a, b) {
  const la = normalizeTimeAxisLayers(a);
  const lb = normalizeTimeAxisLayers(b);
  return la.tasks === lb.tasks
    && la.sessions === lb.sessions
    && la.btw === lb.btw
    && la.memories === lb.memories;
}

/**
 * Normalize a single saved project-level board layout snapshot.
 * @param {Record<string, any>} [raw]
 * @param {Record<string, any>} [fallback]
 */
export function normalizeProjectBoardLayout(raw = {}, fallback = {}) {
  /** @type {Record<string, any>} */
  const src = raw && typeof raw === "object" ? raw : {};
  /** @type {Record<string, any>} */
  const fb = fallback && typeof fallback === "object" ? fallback : {};
  const validModes = new Set(BOARD_VIEW_MODES);
  const validSources = new Set(["all", "project", "journal", "session"]);
  const altRaw = Number(src.altitude);
  const fbAlt = Number(fb.altitude);
  const fbWindow = normalizeTimeAxisWindow(fb.rulerWindow);
  const fbLayers = normalizeTimeAxisLayers(fb.rulerLayers, DEFAULT_TIME_AXIS_LAYERS);
  return {
    viewMode: validModes.has(src.viewMode) ? src.viewMode : (validModes.has(fb.viewMode) ? fb.viewMode : "board"),
    columnOrder: normalizeBoardColumnOrder(Array.isArray(src.columnOrder) ? src.columnOrder : fb.columnOrder),
    tabOrder: normalizeBoardTabOrder(Array.isArray(src.tabOrder) ? src.tabOrder : fb.tabOrder),
    altitude: (altRaw === 0 || altRaw === 1 || altRaw === 2) ? altRaw : ((fbAlt === 0 || fbAlt === 1 || fbAlt === 2) ? fbAlt : 0),
    timelineOrder: src.timelineOrder === "desc" ? "desc" : (src.timelineOrder === "asc" ? "asc" : (fb.timelineOrder === "desc" ? "desc" : "asc")),
    focusSplitRatio: clampFocusSplitRatio(src.focusSplitRatio, clampFocusSplitRatio(fb.focusSplitRatio, 50)),
    includeExternal: typeof src.includeExternal === "boolean" ? src.includeExternal : (typeof fb.includeExternal === "boolean" ? fb.includeExternal : true),
    sourceFilter: validSources.has(src.sourceFilter) ? src.sourceFilter : (validSources.has(fb.sourceFilter) ? fb.sourceFilter : "all"),
    agentFilter: typeof src.agentFilter === "string" && src.agentFilter ? src.agentFilter : (typeof fb.agentFilter === "string" && fb.agentFilter ? fb.agentFilter : "all"),
    rulerMode: normalizeRulerMode(src.rulerMode, normalizeRulerMode(fb.rulerMode, "status")),
    rulerWindow: TIME_AXIS_WINDOWS.includes(src.rulerWindow) ? src.rulerWindow : fbWindow,
    rulerLayers: normalizeTimeAxisLayers(src.rulerLayers, fbLayers),
    savedAt: Number.isFinite(Number(src.savedAt)) && Number(src.savedAt) > 0 ? Math.round(Number(src.savedAt)) : 0,
  };
}

/** Compare two board layout objects ignoring `savedAt`. */
export function boardLayoutEquals(a, b) {
  if (!a || !b) return false;
  const la = normalizeProjectBoardLayout(a);
  const lb = normalizeProjectBoardLayout(b);
  return la.viewMode === lb.viewMode
    && la.columnOrder.join(",") === lb.columnOrder.join(",")
    && la.tabOrder.join(",") === lb.tabOrder.join(",")
    && la.altitude === lb.altitude
    && la.timelineOrder === lb.timelineOrder
    && la.focusSplitRatio === lb.focusSplitRatio
    && la.includeExternal === lb.includeExternal
    && la.sourceFilter === lb.sourceFilter
    && la.agentFilter === lb.agentFilter
    && la.rulerMode === lb.rulerMode
    && la.rulerWindow === lb.rulerWindow
    && rulerLayersEqual(la.rulerLayers, lb.rulerLayers);
}

/**
 * Safe accessor for `settings.ui.projectBoard` defaults.
 * @param {Record<string, any>} [raw]
 */
export function normalizeProjectBoardSettings(raw = {}) {
  /** @type {Record<string, any>} */
  const src = raw && typeof raw === "object" ? raw : {};
  const validPrimary = new Set(PRIMARY_BOARD_TABS);
  const validModes = new Set(BOARD_VIEW_MODES);
  const rawList = Array.isArray(src.tabOrder) ? src.tabOrder.filter((id) => validModes.has(id)) : [];
  const rawJoined = rawList.join(",");
  const isLegacyDefault = Number(src.version || 0) < 2
    && (!rawList.length || rawJoined === LEGACY_V1_TABS_6 || rawJoined === LEGACY_V1_TABS_7);
  const tabOrder = isLegacyDefault
    ? [...PRIMARY_BOARD_TABS]
    : [...new Set([...rawList.filter((id) => validPrimary.has(id)), ...PRIMARY_BOARD_TABS])];
  const alt = Number(src.altitude);
  const dock = src.altitudeDock && typeof src.altitudeDock === "object" ? src.altitudeDock : {};
  const rawMeta = src.cardMeta && typeof src.cardMeta === "object" ? src.cardMeta : {};
  const cardMeta = {};
  for (const [k, v] of Object.entries(rawMeta)) {
    if (!k || !v || typeof v !== "object") continue;
    const imp = ["high", "med", "low"].includes(v.importance) ? v.importance : "";
    const est = Number.isFinite(Number(v.estimateMinutes)) && Number(v.estimateMinutes) > 0 ? Math.round(Number(v.estimateMinutes)) : null;
    if (imp || est) cardMeta[k] = { importance: imp, estimateMinutes: est };
  }
  const rawLayouts = src.projectLayouts && typeof src.projectLayouts === "object" ? src.projectLayouts : {};
  const projectLayouts = {};
  for (const [k, v] of Object.entries(rawLayouts)) {
    if (!k || !v || typeof v !== "object" || Array.isArray(v)) continue;
    projectLayouts[k] = normalizeProjectBoardLayout(v);
  }
  return {
    version: PROJECT_BOARD_UI_VERSION,
    tabOrder,
    columnOrder: normalizeBoardColumnOrder(src.columnOrder),
    altitude: alt === 0 || alt === 1 || alt === 2 ? alt : 0,
    altitudeDock: {
      x: dock.x != null && dock.x !== "" && Number.isFinite(Number(dock.x)) ? Number(dock.x) : null,
      y: dock.y != null && dock.y !== "" && Number.isFinite(Number(dock.y)) ? Number(dock.y) : null,
      collapsed: Boolean(dock.collapsed),
    },
    pinnedTasks: Array.isArray(src.pinnedTasks) ? src.pinnedTasks.filter(Boolean).slice(0, MAX_PINNED_ITEMS) : [],
    manualOrder: src.manualOrder && typeof src.manualOrder === "object" ? { ...src.manualOrder } : {},
    readDigests: src.readDigests && typeof src.readDigests === "object" ? { ...src.readDigests } : {},
    timelineOrder: src.timelineOrder === "desc" ? "desc" : "asc",
    rulerMode: normalizeRulerMode(src.rulerMode, "status"),
    rulerWindow: normalizeTimeAxisWindow(src.rulerWindow),
    rulerLayers: normalizeTimeAxisLayers(src.rulerLayers, DEFAULT_TIME_AXIS_LAYERS),
    lastProject: typeof src.lastProject === "string" ? src.lastProject : "",
    lastViewMode: validModes.has(src.lastViewMode) ? src.lastViewMode : "",
    cardMeta,
    projectLayouts,
  };
}
