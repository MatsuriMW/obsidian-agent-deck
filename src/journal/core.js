// Agent Deck — core journal line grammar, identifiers, links, and clocks.

import { createHash } from "crypto";
import { AGENTS, AGENT_ORDER, agentBlockPrefix, pad, fmtTok, fmtClock, unionSegs } from "../constants.js";
import { t } from "../i18n.js";
import { detectEol, normalizeEol } from "../infra/platform.js";
import { LIST_RE, TASK_KWS, width, fencedLines, frontmatterEnd, ignoredMarkdownLines, ownersOf, markOwner, subtreeEnd, subtreeLastLine, parseMirrorRef, safeDecodeUri } from "../core/outline.js";
import {
  TIME_RANGE_PREFIX_RE,
  TIME_SPAN_PREFIX_RE,
  blockIdOf,
  stripBlockId,
  stripInlineTitleMarkup,
  stripTaskKeyword,
  RECORD_PROVENANCE_RE,
  RECORD_PROVENANCE_TEST_RE,
  summarizeAutoTitle,
  boldAutoTitle,
} from "./text.js";

export { LIST_RE, width, fencedLines, ownersOf, markOwner, subtreeEnd, subtreeLastLine, parseMirrorRef, TASK_KWS };
const STAMP_RE = /^\*\*(\d{1,2})[:：](\d{2})\*\*\s*/;
const CHECKBOX_RE = /^\[([^\r\n])\](?=[ \t]|$)[ \t]*/u;
const CHECKBOX_KEYWORDS = new Map([
  [" ", "TODO"], ["/", "DOING"], ["x", "DONE"], ["X", "DONE"], ["-", "CANCELLED"],
]);
const TASKS_TYPE_KEYWORDS = new Map([
  ["TODO", "TODO"], ["IN_PROGRESS", "DOING"], ["ON_HOLD", "WAITING"],
  ["DONE", "DONE"], ["CANCELLED", "CANCELLED"], ["NON_TASK", ""],
]);

function checkboxKeyword(symbol, taskStatuses) {
  return TASKS_TYPE_KEYWORDS.get(taskStatuses?.get(symbol)?.type) ?? CHECKBOX_KEYWORDS.get(symbol) ?? "";
}

function completedCheckboxSymbol(symbol, taskStatuses) {
  const next = taskStatuses?.get(symbol)?.nextStatusSymbol;
  if (checkboxKeyword(next, taskStatuses) === "DONE") return next;
  if (checkboxKeyword("x", taskStatuses) === "DONE") return "x";
  for (const [mark, status] of taskStatuses) if (status.type === "DONE") return mark;
  return "";
}
// 任务关键词，长的在前（TODOFORAI 在 TODO 前、WAITING 在 WAIT 前），并要求词边界且只匹配全大写或全小写
export const TASK_KWS_RE_SRC = `${TASK_KWS}|${TASK_KWS.toLowerCase()}|todo4AI`;
const KEYWORD_RE = new RegExp(`^(${TASK_KWS_RE_SRC})(?=\\s|$)\\s*`);
const KW_WORD_RE = KEYWORD_RE;

// TOREVIEW / NEEDOK / … are the states an agent session switches a line through.
// A line only flips between DOING and these; anything else is the user's.
export const AGENT_KWS = ["TOREVIEW", "NEEDOK", "ERRORED", "HITLIMIT", "QUEUED", "DELEGATED"];
export const AGENT_KW_RE = /^(TOREVIEW|HITLIMIT|NEEDOK|QUEUED|ERRORED|DELEGATED)$/;
export const OPEN_KWS = ["TODO", "LATER", "NOW", "WAITING", "WAIT", "TODOFORAI", "TODO4AI", "TODO2AI", "TODOTOAI"];
export const DONE_KWS = ["DONE", "CANCELED", "CANCELLED", "FAILED"];

// A choice made in the task-state menu remains manual until explicitly released.
export function isManualTask(settings, raw) {
  return !!settings?.manualTaskStates?.[blockIdOf(raw)];
}

export const LINK_RE = /^\s*[-*+]\s+🔗/;
export const RESULT_RE = /^\s*[-*+]\s+(?:💬|(?:第\d+轮|Round\s+\d+)[：:])/;
export const CLOCK_RE = /^\s*[-*+]\s+⏱/;
export const QUESTION_RE = /^\s*[-*+]\s+❓/;
export const BTW_RE = /^\s*[-*+]\s+💡\s*(?:旁问|Side Q)[：:]/;
export const CONTEXT_RECORD_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:(?:💬|❓|📋)\s|(?:第\d+轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:])/;
export const RECORD_ICON_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:(?:💬|❓|📋|⏱|🔗)\s|(?:第\d+轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:])/;
// 本插件写下的记录行（和 ai-records.js 的 AI_RECORD_RE 一致），⏱ 也在其中
export const RECORD_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:(?:💬|❓|📋|⏱|🔗)\s|(?:第\d+轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:]|(?:TODO|todo)\s+🤖\s)/;
const GENERATED_OUTPUT_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s+📄\s+\[\[[^\]|\n]*(?:\/(?:归档\/对话|流转\/派发|派发|Answers|Conversations)\/)[^\]|\n]+(?:\|[^\]\n]*)?\]\]/;
export function isGeneratedOutputLine(line) {
  return GENERATED_OUTPUT_LINE_RE.test(String(line || ""));
}
export const MARKER_RE = /^\s*[-*+]\s+(?:🔗|⏱|💬|❓|📋|(?:第\d+轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:])/;

export function stripBoundSessionSuffix(line, link = parseLink(line)) {
  const s = String(line || "");
  if (!link?.sid) return s;
  const suffix = /[ \t]+`([^`]+)`[ \t]*$/.exec(s);
  return suffix?.[1] === link.sid ? s.slice(0, suffix.index).trimEnd() : s;
}
const KID_LINK_RE = /^\s*[-*+]\s+🔗\s*(子代理|side chat)\s*`(?:pid\s*)?([0-9a-z]+)`/;
export const AUTO_MARK = "🤖 ";

const AGENT_ID_PREFIX = Object.fromEntries(AGENT_ORDER.map((id) => [id, agentBlockPrefix(id)]));
const BLOCK_ID_AGENT = Object.fromEntries(Object.entries(AGENT_ID_PREFIX).map(([agent, prefix]) => [prefix, agent]));
export function agentFromBlockId(id) {
  const m = /^([a-z0-9]+)-/i.exec(String(id || "").trim());
  return m ? (BLOCK_ID_AGENT[m[1].toLowerCase()] || "") : "";
}
const DECK_PREFIX_SRC = [...new Set(Object.values(AGENT_ID_PREFIX))].join("|");
const DECK_BLOCK_ID_RE = new RegExp(`^(?:ad-[a-z0-9-]+|(?:${DECK_PREFIX_SRC})-(?:[a-z][a-z0-9]{0,15}-){0,2}[a-z0-9]{10})$`, "i");
export const isDeckBlockId = id => DECK_BLOCK_ID_RE.test(id || "");

export function normalizeTaskSlug(value) {
  const slug = String(value || "").trim().toLowerCase().replace(/\s+/g, "-");
  return /^[a-z][a-z0-9]{0,15}(?:-[a-z][a-z0-9]{0,15})?$/.test(slug) ? slug : "";
}
// 块号里"人能看懂的那部分"：优先用标题里的英文关键词，没有英文就退到日期（如 d1118）。
// 尾部随机码只负责唯一性；至少让扫源码的人能看出这是哪天、哪个主题。
export function readableSlug(title, now = Date.now()) {
  const slug = normalizeTaskSlug(title);
  if (slug) return slug;
  const d = new Date(now);
  return `d${String(d.getMonth() + 1).padStart(2, "0")}${String(d.getDate()).padStart(2, "0")}`;
}

export const isLegacyBlockId = id => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id || "");
export const shortSessionId = seed => BigInt("0x" + createHash("sha256").update(String(seed)).digest("hex").slice(0, 12)).toString(36).padStart(10, "0");
export const sessionMarker = (kind, sid, round) => `<!-- ad-${kind}:${shortSessionId(sid)}:${round} -->`;
// A continuation has a journal-wide number but retains its original session and round in the marker.
export function displayedRound(line) {
  const match = /^\s*(?:[-*+]|\d+[.)])?\s*(?:[💬❓📋]\s*)?(?:第(\d+)轮|Round\s+(\d+))[：:]/u.exec(line)
    || /<!-- ad-turn:[^:]+:(\d+) -->/.exec(line);
  return match ? Number(match[1] || match[2]) : null;
}
export const turnMarker = (sid, round) => sessionMarker("turn", sid, round);
export const btwMarker = (sid, key) => `<!-- ad-btw:${shortSessionId(sid)}:${clockHash(String(key || "").replace(/\s+/g, " ").trim().toLowerCase())} -->`;
export const hasRecordedTurn = (text, sid, round) => text.includes(turnMarker(sid, round)) || text.includes(`<!-- ad-turn:${sid}:${round} -->`);

export function makeBlockId(seed = "", agent = "", slug = "") {
  const task = normalizeTaskSlug(slug);
  const prefix = (AGENT_ID_PREFIX[agent] || "ad") + (task ? "-" + task : "");
  if (seed) return prefix + "-" + shortSessionId(seed);
  let h = "";
  const chars = "0123456789abcdefghijklmnopqrstuvwxyz";
  for (let i = 0; i < 10; i++) h += chars[Math.floor(Math.random() * 36)];
  return prefix + "-" + h;
}

export const DONE_CLEANUP_GRACE_MS = 10 * 60 * 1000;

/** Record a 10-minute grace-period timestamp before completed AI identifiers are stripped. */
export function markDoneCleanupPending(cfg, ids = [], now = Date.now(), graceMs = DONE_CLEANUP_GRACE_MS) {
  if (!cfg || typeof cfg !== "object") return;
  const map = (cfg.doneCleanupAt ||= {});
  for (const id of Array.isArray(ids) ? ids : [ids]) if (typeof id === "string" && id) map[id] = now;
  const retainMs = Math.max(graceMs * 6, 60 * 60 * 1000);
  for (const [k, ts] of Object.entries(map)) if (!(Number(ts) > 0) || now - Number(ts) >= retainMs) delete map[k];
}

/** Clear pending cleanup grace timers when a completed task reopens or switches back to active. */
export function clearDoneCleanupPending(cfg, ids = []) {
  const map = cfg?.doneCleanupAt;
  if (!map || typeof map !== "object") return;
  for (const id of Array.isArray(ids) ? ids : [ids]) if (typeof id === "string" && id) delete map[id];
}

/**
 * Collect block/session IDs whose DONE transition is still within the cleanup grace window.
 * @param {{ cfg?: Record<string, any>, now?: number, graceMs?: number }} [opts]
 */
export function collectDeferredCleanupIds({ cfg, now = Date.now(), graceMs = DONE_CLEANUP_GRACE_MS } = {}) {
  const out = new Set();
  if (!cfg || typeof cfg !== "object" || !(graceMs > 0)) return out;
  for (const [id, ts] of Object.entries(cfg.doneCleanupAt || {})) if (id && Number(ts) > 0 && now - Number(ts) < graceMs) out.add(id);
  for (const daySt of Object.values(cfg.autoLogState || {})) {
    if (!daySt || typeof daySt !== "object") continue;
    for (const [sid, rec] of Object.entries(daySt)) {
      if (rec?.status === "done" && Number(rec.doneMarkedAt) > 0 && now - Number(rec.doneMarkedAt) < graceMs) {
        if (rec.blockId) out.add(rec.blockId);
        if (sid) out.add(sid);
      }
    }
  }
  return out;
}

/**
 * Collect block/session IDs known to this machine so background cleanup never strips
 * another device's newly-completed DONE markers before its grace window expires.
 */
export function collectOwnedCleanupIds({ cfg = null, usage = null, jobs = null } = {}) {
  const out = new Set();
  if (cfg && typeof cfg === "object") {
    for (const daySt of Object.values(cfg.autoLogState || {})) {
      if (!daySt || typeof daySt !== "object") continue;
      for (const [sid, rec] of Object.entries(daySt)) {
        if (sid) out.add(sid);
        if (rec?.blockId) out.add(rec.blockId);
      }
    }
    for (const id of Object.keys(cfg.doneCleanupAt || {})) if (id) out.add(id);
    for (const bid of Object.keys(cfg.taskBindings || {})) if (bid) out.add(bid);
  }
  if (usage?.meta && typeof usage.meta.keys === "function") {
    for (const sid of usage.meta.keys()) if (sid) out.add(sid);
  }
  if (jobs && typeof jobs === "object") {
    for (const job of Object.values(jobs)) {
      if (job?.sessionId) out.add(job.sessionId);
      if (job?.blockId) out.add(job.blockId);
    }
  }
  return out;
}

// A custom checkbox can also resolve to DONE. Let kwLine decide all candidates.
const MAY_HAVE_DONE = new RegExp(`(?:${DONE_KWS.join("|")})(?=\\s|$)|\\[[^\\r\\n]\\]`, "iu");

// Only generated identifiers in completed AI tasks are removed. Links and user
// blocks remain usable; active nested tasks and fenced examples keep their IDs.
export function cleanCompletedIdentifiers(text, trackedIds = new Set(), keepIds = null, taskStatuses, { deferIds = null, onlyOwnedIds = null } = {}) {
  const eol = detectEol(text);
  const norm = normalizeEol(text);
  if (!MAY_HAVE_DONE.test(norm)) return eol === "\n" ? norm : norm.replace(/\n/g, eol);
  const lines = norm.split("\n"), fenced = fencedLines(lines), owners = ownersOf(lines), ai = new Set();
  const keywords = new Map();
  const deferredParents = deferIds?.size ? new Set() : null;
  const checkOwned = onlyOwnedIds instanceof Set;
  const ownedParents = checkOwned ? new Set() : null;
  const ownedShorts = checkOwned ? new Set([...onlyOwnedIds].map((id) => shortSessionId(id)).filter(Boolean)) : null;
  const matchesOwnedBlockId = (id) => {
    if (!id || !checkOwned) return false;
    if (onlyOwnedIds.has(id)) return true;
    const tail = String(id).split("-").pop();
    return Boolean(tail && ownedShorts?.has(tail));
  };
  const record = raw => RECORD_LINE_RE.test(raw) || /^\s*[-*+]\s+⏳\s/.test(raw);
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const k = LIST_RE.test(lines[i]) && kwLine(lines[i], taskStatuses);
    if (k) keywords.set(i, k.kw);
    if (k && (k.body.startsWith("🤖") || isDeckBlockId(k.blockId) || trackedIds.has(k.blockId))) ai.add(i);
    if (deferredParents && k && deferIds.has(k.blockId)) deferredParents.add(i);
    if (ownedParents && k && matchesOwnedBlockId(k.blockId)) ownedParents.add(i);
    const link = parseLink(lines[i]);
    if ((link || (record(lines[i]) && RECORD_PROVENANCE_TEST_RE.test(lines[i]))) && owners[i] >= 0) {
      ai.add(owners[i]);
      if (deferredParents && link && deferIds.has(link.sid)) deferredParents.add(owners[i]);
      if (ownedParents && link && onlyOwnedIds.has(link.sid)) ownedParents.add(owners[i]);
    }
  }
  const stack = [];
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i) || !lines[i].trim()) continue;
    while (stack.length && width(lines[stack.at(-1)]) >= width(lines[i])) stack.pop();
    const kw = keywords.get(i);
    if (kw !== undefined && (kw || ai.has(i)) && !record(lines[i])) stack.push(i);
    const parent = stack.at(-1);
    if (parent === undefined || !ai.has(parent) || !DONE_KWS.includes(keywords.get(parent)) || deferredParents?.has(parent)) continue;
    if (ownedParents && !ownedParents.has(parent)) continue;
    if (i !== parent && !record(lines[i])) continue;
    const id = blockIdOf(lines[i]);
    if (!keepIds?.has(id) && (isDeckBlockId(id) || (i === parent && isLegacyBlockId(id)))) {
      lines[i] = stripBlockId(lines[i]);
      // The block ID may have been the parent's entire body.
      if (i === parent) keywords.set(i, kwLine(lines[i], taskStatuses)?.kw);
    }
    if (record(lines[i])) lines[i] = lines[i].replace(RECORD_PROVENANCE_RE, "");
  }
  return lines.join(eol);
}

export function permanentBlockId(seed = "", text = "") {
  const h = shortSessionId(seed || String(Date.now())) + "012345";
  for (let i = 0; i <= h.length - 6; i++) { const id = h.slice(i, i + 6); if (!text.includes(`^${id}`)) return id; }
  return h.slice(0, 6);
}

export function ensureBlockId(line, preferId = "") {
  const raw = String(line || "").trimEnd();
  const existing = blockIdOf(raw);
  if (existing) return { line: raw, blockId: existing };
  const id = preferId || makeBlockId();
  return { line: `${raw} ^${id}`, blockId: id };
}

// 会话时段存的是「从日记分界（设置里的 dayCutoff，默认早上 8 点）起算的分钟数」，写成钟点要把分界加回来。
// 插件加载、改设置时 setDayOffset(dayCutoff * 60)；测试里不设就是 0，从零点算
let DAY_OFFSET = 0;
export const setDayOffset = (min) => { DAY_OFFSET = Number(min) || 0; };
export const dayOffset = () => DAY_OFFSET;
export const clock = (t) => { const m = Math.round(t + DAY_OFFSET); return `${pad(Math.floor(((m % 1440) + 1440) % 1440 / 60))}:${pad(((m % 60) + 60) % 60)}`; };
// 与螺旋日程（AI_IDLE = 5 分钟）同一套会话活动切段规则：把分钟时间戳切分为活跃时段并求并集。
export function tsToActiveSegs(tsList = [], idleMin = 5) {
  const sorted = (tsList || []).filter((n) => typeof n === "number" && Number.isFinite(n)).sort((a, b) => a - b);
  if (!sorted.length) return [];
  const out = [];
  let a = sorted[0], b = a + 1;
  for (let i = 1; i < sorted.length; i++) {
    const t = sorted[i];
    if (t - b <= idleMin) b = Math.max(b, t);
    else { out.push([a, b]); a = t; b = t + 1; }
  }
  out.push([a, b]);
  return unionSegs(out);
}

// 合并并格式化活动时段（间隔 <= 10 分钟并成一段，供 ⏱ 行与跨天续聊引用共用）
export function formatClockSegs(segs, { max = 8, ellipsis = false } = {}) {
  const valid = (segs || []).filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1]) && s[1] >= s[0]);
  const merged = unionSegs(valid);
  const shown = [];
  for (const [a, b] of merged) {
    const prev = shown[shown.length - 1];
    if (prev && a - prev[1] <= 10) prev[1] = Math.max(prev[1], b);
    else shown.push([a, b]);
  }
  const text = `${ellipsis && shown.length > max ? "… " : ""}${shown.slice(-max).map(([a, b]) => `${clock(a)}–${clock(b)}`).join("、")}`;
  return { merged, shown, text };
}

// ⏱ 行：交叠时段先按 unionSegs 去重，间隔不超过 10 分钟并成一段写最后 8 段，后面是真实净用时、token、哪个 Agent
export function clockLine(indent, segs, who, tok = 0, ellipsis = false) {
  const { merged, text } = formatClockSegs(segs, { max: 8, ellipsis });
  const total = Math.round(merged.reduce((n, [a, b]) => n + Math.max(0, b - a), 0));
  const line = `${indent}- ⏱ ${text} · 共 ${durTag(total)}${tok ? ` · ${fmtTok(tok)} tok` : ""}${who ? " · " + who : ""}`;
  return `${line} <!-- ad-clock:${clockHash(line)} -->`;
}

function stripCrossDayAliasPrefixes(raw) {
  let s = String(raw || "").trim();
  for (let i = 0; i < 8; i++) {
    const next = stripTaskKeyword(s, { allowBullet: true })
      .replace(/^\[#[ABC]\]\s*/i, "")
      .replace(TIME_SPAN_PREFIX_RE, "")
      .replace(/^🤖\s*/u, "")
      .trim();
    if (next === s) break;
    s = next;
  }
  return s;
}

/** Single-source sanitizer for cross-day continuation wikilink aliases (no robot icon, priority tag, time span, or block ID). */
export function formatCrossDayAlias(rawTitle = "") {
  const pre = stripCrossDayAliasPrefixes(stripBlockId(String(rawTitle || "")));
  const cleanAlias = stripCrossDayAliasPrefixes(stripInlineTitleMarkup(pre))
    .replace(/\|/g, "·")
    .replace(/[\r\n[\]]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(cleanAlias).slice(0, 48).join("").trim();
}

// 跨天续聊在当天日记留一条轻量引用，指向起始日条目并带署名与防手改签名。
export function crossDayRefLine({ sid, originBase, blockId = "", title = "", segs = [], agent = "", rounds = null }) {
  const link = blockId ? `${originBase}#^${blockId}` : originBase;
  const alias = formatCrossDayAlias(title);
  const target = alias ? `[[${link}|${alias}]]` : `[[${link}]]`;
  const { text: span } = formatClockSegs(segs, { max: 4, ellipsis: true });
  const roundTag = rounds?.from > 0
    ? (rounds.to > rounds.from ? t("第 {from}–{to} 轮", { from: rounds.from, to: rounds.to }) : t("第 {n} 轮", { n: rounds.from }))
    : "";
  const meta = [span, roundTag, agent].filter(Boolean).join(" · ");
  const body = meta ? t("- 📎 续聊 {target} · {meta}", { target, meta }) : t("- 📎 续聊 {target}", { target });
  return `${body} <!-- ad-cont:${shortSessionId(sid)}:${clockHash(body)} -->`;
}

// 在当天日记里幂等插入或原地更新跨天续聊引用；若用户手动改过或加了子项/块号，保持原样不覆盖。
export function upsertCrossDayRef(text, sid, line, placeFn) {
  const eol = detectEol(text);
  const lines = normalizeEol(text).split("\n");
  const fenced = fencedLines(lines);
  const short = shortSessionId(sid);
  const re = new RegExp(`^(.*?) <!-- ad-cont:${short}:([a-f0-9]+) -->\\s*$`);
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const m = re.exec(lines[i]);
    if (!m) continue;
    if (lines[i] === line) return { text, changed: false, inserted: false };
    if (clockHash(m[1]) !== m[2] || blockIdOf(lines[i]) || hasDescendants(lines, i)) {
      return { text, changed: false, inserted: false };
    }
    lines[i] = line;
    return { text: lines.join(eol), changed: true, inserted: false };
  }
  const next = typeof placeFn === "function" ? placeFn(text, [line]) : `${String(text || "").replace(/\n*$/, "")}\n${line}\n`;
  return { text: next, changed: next !== text, inserted: next !== text };
}

export function clockHash(line) {
  let hash = 5381;
  for (const char of line.trim()) hash = Math.imul(hash, 33) ^ char.codePointAt(0);
  return (hash >>> 0).toString(16);
}

// 无原始签名的旧记录按用户内容保留；已修改、加块号或子块的记录也不再更新。
function mutableClock(lines, n) {
  const marker = /^(.*?) <!-- ad-clock:([a-f0-9]+) -->\s*$/.exec(lines[n]);
  return !!marker && clockHash(marker[1]) === marker[2] && !blockIdOf(lines[n]) && !hasDescendants(lines, n);
}

// 区分 Agent Deck 写入/维护的 ⏱ 行与螺旋日程番茄钟等外部手写 ⏱ 行，避免互相覆盖或阻塞。
export function isAgentClockLine(raw, who = "") {
  const s = String(raw || "");
  if (!CLOCK_RE.test(s)) return false;
  if (/ <!-- ad-clock:[a-f0-9]+ -->\s*$/.test(s)) return true;
  if (who && stripBlockId(s).trimEnd().endsWith(` · ${who}`)) return true;
  return false;
}

// 在任务子树下新增或原地更新未手改的 Agent Deck ⏱ 行；外部 ⏱（如螺旋日程番茄钟）原样跳过不干涉。
export function upsertClockLine(lines, ownerLine, segs, who, tok = 0, ellipsis = true) {
  if (!Array.isArray(lines) || ownerLine < 0 || ownerLine >= lines.length || !segs?.length) return false;
  const line = clockLine(childIndent(lines, ownerLine), segs, who, tok, ellipsis);
  const bare = line.replace(/ <!-- ad-clock:[a-f0-9]+ -->$/, "");
  const base = width(lines[ownerLine]);
  let end = ownerLine, fenced;
  for (let i = ownerLine + 1; i < lines.length; i++) {
    if (lines[i].trim() && width(lines[i]) <= base) break;
    if (lines[i].trim()) end = i;
    if (CLOCK_RE.test(lines[i]) && markOwner(lines, i) === ownerLine) {
      if (!isAgentClockLine(lines[i], who) || (fenced ??= fencedLines(lines)).has(i)) continue;
      if (lines[i] === line || lines[i] === bare) return false;
      if (!mutableClock(lines, i)) return false;
      lines[i] = line;
      return true;
    }
  }
  lines.splice(end + 1, 0, line);
  return true;
}
export const durTag = (m) => (m >= 60 ? `${Math.floor(m / 60)}h${m % 60 ? (m % 60) + "m" : ""}` : `${Math.max(1, Math.round(m))}m`);

export const workKey = (label) => stripBlockId(String(label || "")).replace(/\s*←\s*\S+\s*$/, "").trim();

const TIME_SPAN_LOCAL_RE = /^(\d{1,2})[:：](\d{2})(?:\s*[-–~～到至]\s*(\d{1,2})[:：](\d{2}))?\s*/;

// 统一生成 AI 自动记录标题行：任务状态 + 🤖 + 会话时段 + 文字标题 (+ ^blockId)
export function formatAutoTaskLine({ prefix = "- ", kw = "DOING", start = "", end = "", span = "", title = "", blockId = "", summarize = false, preserveTitle = false, boldTitle = true, showTimeRange = true } = {}) {
  const existingId = blockId || blockIdOf(title);
  let cleanTitle = preserveTitle ? String(title || "") : stripBlockId(String(title || ""))
    .replace(/^🤖\s*/, "")
    .replace(TIME_SPAN_LOCAL_RE, "")
    .replace(/^🤖\s*/, "")
    .replace(TIME_SPAN_LOCAL_RE, "")
    .trim();
  if (!preserveTitle && (summarize || !cleanTitle)) cleanTitle = summarizeAutoTitle(cleanTitle || title);
  if (!preserveTitle && boldTitle && cleanTitle) cleanTitle = boldAutoTitle(cleanTitle);
  let timeRange = "";
  if (showTimeRange) {
    if (span) {
      const m = /^(\d{1,2})[:：](\d{2})(?:\s*[-–~～到至]\s*(\d{1,2})[:：](\d{2}))?$/.exec(span.trim());
      if (m) {
        const s = `${pad(+m[1])}:${m[2]}`;
        const e = m[3] ? `${pad(+m[3])}:${m[4]}` : s;
        timeRange = `${s}-${e}`;
      } else {
        timeRange = span.trim();
      }
    } else if (start || end) {
      const s = start || end;
      const e = end || start;
      timeRange = `${s}-${e}`;
    }
  }
  const raw = `${prefix}${kw ? kw + " " : ""}${AUTO_MARK}${timeRange ? timeRange + " " : ""}${cleanTitle}`;
  const head = (preserveTitle ? raw : raw.replace(/ {2,}/g, " ")).trimEnd();
  return existingId ? `${head} ^${existingId}` : head;
}

// 从任务块下面的 ⏱ 行提取「开始对话时间 - 最后一次对话时间」
export function clockSpanFromLines(lines, ownerLine) {
  if (!Array.isArray(lines) || ownerLine < 0 || ownerLine >= lines.length) return null;
  const base = width(lines[ownerLine] || "");
  for (let i = ownerLine + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (width(lines[i]) <= base) break;
    if (CLOCK_RE.test(lines[i]) && markOwner(lines, i) === ownerLine) {
      const matches = [...lines[i].matchAll(/(\d{1,2})[:：](\d{2})\s*[–—~～-]\s*(\d{1,2})[:：](\d{2})/g)];
      if (matches.length) {
        const first = matches[0];
        const last = matches[matches.length - 1];
        return {
          start: `${pad(+first[1])}:${first[2]}`,
          end: `${pad(+last[3])}:${last[4]}`,
        };
      }
    }
  }
  return null;
}

// The live endpoint belongs to the title only. Measured activity segments are never extended,
// and user DONE / archive timestamps are never treated as session end time.
/** @param {{ segs?: any[], meta?: Record<string, any>, saved?: any, clockSpan?: any, kw?: string, now?: number, idleMinutes?: number, startAt?: any }} opts */
export function sessionRecordSpan({ segs = [], meta = {}, saved = null, clockSpan = null, kw, now = Date.now(), idleMinutes = 10, startAt }) {
  const validSegs = Array.isArray(segs) && segs.length ? unionSegs(segs.filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1]) && s[1] >= s[0])) : [];
  const first = validSegs[0]?.[0], last = validSegs.at(-1)?.[1];
  const roundFirstAt = meta.rounds?.[0]?.at;
  const roundLastAt = meta.rounds?.reduce((latest, round) => Math.max(latest, round?.doneAt || round?.at || 0), 0);
  const firstAt = startAt ?? (first == null ? (roundFirstAt || meta.startedAt || meta.firstAt) : 0);
  const lastEventMs = Math.max(meta.lastAt || 0, roundLastAt || 0);
  const lastAt = last == null ? lastEventMs : 0;
  const observedEnd = last != null ? clock(last) : (lastAt ? fmtClock(lastAt) : "");
  const start = first != null ? clock(first) : (firstAt ? fmtClock(firstAt) : saved?.since || clockSpan?.start || observedEnd);
  const running = (kw === "DOING" || kw === "DELEGATED") && ["run", "running"].includes(meta.state)
    && lastEventMs > 0 && now >= lastEventMs && now - lastEventMs <= idleMinutes * 60000;
  const behindLast = running && last != null ? (((Math.round(last + DAY_OFFSET) - (new Date(now).getHours() * 60 + new Date(now).getMinutes())) % 1440) + 1440) % 1440 : 0;
  const end = running ? (behindLast > 0 && behindLast <= 2 ? observedEnd : fmtClock(now)) : observedEnd || clockSpan?.end || saved?.until || start;
  return { start, end };
}

export function formatSessionTaskLine(task, { kw, start, end, showTimeRange }) {
  if (task.rawCustomCheckboxLine) return task.rawCustomCheckboxLine;
  if (task.auto && !task.cb) {
    return formatAutoTaskLine({
      prefix: task.prefix, kw, start, end, title: task.title, preserveTitle: true,
      showTimeRange: showTimeRange === false ? false : (showTimeRange || Boolean(task.since || task.until)), blockId: task.blockId,
    });
  }
  if (showTimeRange) {
    const s = start || task.since || "";
    const e = end || task.until || "";
    const time = s ? (e && e !== s ? `${s}-${e} ` : `${s} `) : "";
    return `${task.prefix}${kw} ${time}${task.rest}`.trimEnd();
  }
  // 子块 ⏱ 模式：保留人工日注原本的预估/预约或间歇式时间戳，绝不覆盖母块。
  const kept = task.since ? (task.until ? `${task.since}-${task.until} ` : `${task.since} `) : "";
  return `${task.prefix}${kw} ${kept}${task.rest}`.trimEnd();
}

// 这一行是什么任务：{ prefix, rest, since, until, span, auto, title, kw, cb, blockId, body }；不是列表项返回 null
export function splitTask(raw) {
  const cleanRaw = String(raw ?? "").replace(/\r+$/, "");
  const m = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/.exec(cleanRaw);
  if (!m) return null;
  let [, prefix, rest] = m;
  const st = STAMP_RE.exec(rest);
  if (st) { prefix += st[0]; rest = rest.slice(st[0].length); }
  const cb = CHECKBOX_RE.exec(rest);
  if (cb) rest = rest.slice(cb[0].length);
  const customCheckbox = cb && !CHECKBOX_KEYWORDS.has(cb[1]);
  const kw = !customCheckbox && KEYWORD_RE.exec(rest);
  if (kw) rest = rest.slice(kw[0].length);
  const pr = kw && /^\[#[ABC]\]\s*/.exec(rest);
  if (pr) rest = rest.slice(pr[0].length);
  let since = null;
  let until = null;
  const rangeBeforeTitle = kw && /^(\d{1,2})[:：](\d{2})\s*[-–~～到至]\s*(\d{1,2})[:：](\d{2})\s+/.exec(rest);
  if (rangeBeforeTitle) {
    since = `${pad(+rangeBeforeTitle[1])}:${rangeBeforeTitle[2]}`;
    until = `${pad(+rangeBeforeTitle[3])}:${rangeBeforeTitle[4]}`;
    rest = rest.slice(rangeBeforeTitle[0].length);
  } else {
    const t = kw && /^(\d{1,2})[:：](\d{2})(?![\d:：]|\s*[-–~～到至])\s*/.exec(rest);
    if (t) { since = `${pad(+t[1])}:${t[2]}`; rest = rest.slice(t[0].length); }
  }
  const autoMatch = /^🤖\s*/.exec(rest);
  const auto = !customCheckbox && Boolean(autoMatch) && !(!kw && /^🤖\s*(?:子代理|side chat)/.test(rest));
  let title = "";
  if (auto) {
    let afterRobot = rest.slice(autoMatch[0].length);
    const tm = TIME_RANGE_PREFIX_RE.exec(afterRobot);
    if (tm) {
      since = `${pad(+tm[1])}:${tm[2]}`;
      until = `${pad(+tm[3])}:${tm[4]}`;
      afterRobot = afterRobot.slice(tm[0].length);
    } else if (since && !until) {
      until = since;
    }
    const bid = blockIdOf(afterRobot);
    title = stripBlockId(afterRobot).trim();
    rest = `${AUTO_MARK}${title}${bid ? ` ^${bid}` : ""}`;
  }
  if (pr) rest = `${pr[0].trim()} ${rest}`;
  const blockId = blockIdOf(rest);
  const body = stripBlockId(rest);
  if (!auto) title = body;
  const span = since ? `${since}-${until || since}` : null;
  const task = { prefix, rest, body, title, auto, blockId, since, until, span, kw: kw ? kw[1].toUpperCase() : null, cb: cb ? cb[1] : null };
  if (customCheckbox) task.rawCustomCheckboxLine = cleanRaw;
  return task;
}

// ⌘⇧D：把一行任务改成做完的样子。缩进、短横 -、复选框和时间戳都留着，
// 只换状态；checkbox 任务改成 [x]，其它任务换成 DONE。已经做完的返回 null。
export function flipToDone(raw, taskStatuses) {
  const cleanRaw = String(raw ?? "").replace(/\r+$/, "");
  const part = splitTask(cleanRaw);
  if (!part) return null;
  if (isDoneLine(cleanRaw, taskStatuses)) return null;
  if (part.rawCustomCheckboxLine || taskStatuses?.has(part.cb)) {
    const symbol = completedCheckboxSymbol(part.cb, taskStatuses);
    return symbol ? `${part.prefix}[${symbol}]${cleanRaw.slice(part.prefix.length + part.cb.length + 2)}` : null;
  }
  if (part.auto && !part.cb) {
    return formatAutoTaskLine({
      prefix: part.prefix,
      kw: 'DONE',
      start: part.since || '',
      end: part.until || part.since || '',
      title: part.title, preserveTitle: true,
      blockId: part.blockId,
    });
  }
  const box = part.cb ? (part.cb === ' ' || part.cb === '/' ? '[x]' : `[${part.cb}]`) : '';
  const since = part.since ? `${part.until ? part.span : part.since} ` : '';
  const head = box
    ? `${part.prefix}${box} ${since}${part.rest}`
    : `${part.prefix}DONE ${since}${part.rest}`;
  return head.trimEnd();
}

// 一行任务是不是已经做完：关键词（DONE / CANCELLED / FAILED）或复选框 [x] 都算。
export const isDoneLine = (raw, taskStatuses) => DONE_KWS.includes(kwLine(raw, taskStatuses)?.kw || '');

const PAUSED_KWS = ["PAUSED", "SUSPENDED", "WAITING", "WAIT"];
export const isPausedLine = (raw, taskStatuses) => PAUSED_KWS.includes(kwLine(raw, taskStatuses)?.kw || "");

const STATUS_REWRITE_TOKEN_RE = /^(todo4AI|[A-Z][A-Z0-9_-]*|[a-z][a-z0-9_-]*)(?=\s|$)(\s+)?/;
const BUILTIN_TASK_KW_SET = new Set(TASK_KWS.split("|"));

function checkboxMarkForKeyword(keyword) {
  const upper = String(keyword || "").toUpperCase();
  if (!upper) return " ";
  if (DONE_KWS.includes(upper)) return upper.startsWith("CANCEL") ? "-" : "x";
  if (upper === "DOING" || upper === "DELEGATED") return "/";
  return " ";
}

function tasksTypeForKeyword(keyword) {
  const upper = String(keyword || "").toUpperCase();
  if (!upper) return "";
  if (upper.startsWith("CANCEL")) return "CANCELLED";
  if (DONE_KWS.includes(upper)) return "DONE";
  if (["DOING", "NOW", "IN-PROGRESS", "DELEGATED"].includes(upper)) return "IN_PROGRESS";
  if (PAUSED_KWS.includes(upper)) return "ON_HOLD";
  if (OPEN_KWS.includes(upper)) return "TODO";
  return "";
}

function checkboxSymbolForKeyword(keyword, taskStatuses, currentSymbol = "") {
  const std = checkboxMarkForKeyword(keyword);
  const desiredType = tasksTypeForKeyword(keyword);
  if (!taskStatuses || !desiredType) return { symbol: std, exactType: false };
  if (desiredType === "DONE") {
    const doneSym = completedCheckboxSymbol(currentSymbol, taskStatuses);
    if (doneSym) return { symbol: doneSym, exactType: true };
  }
  if (taskStatuses.get(std)?.type === desiredType) return { symbol: std, exactType: true };
  if (currentSymbol && taskStatuses.get(currentSymbol)?.type === desiredType) {
    return { symbol: currentSymbol, exactType: true };
  }
  for (const [mark, status] of taskStatuses) {
    if (status?.type === desiredType) return { symbol: mark, exactType: true };
  }
  return { symbol: std, exactType: false };
}

/** Extract the leading status keyword token from a task line (supporting stamp-before-checkbox and checkbox-before-stamp). */
export function extractTaskStatusToken(raw) {
  const m = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/.exec(String(raw || "").replace(/\r+$/, ""));
  if (!m) return "";
  let rest = m[2];
  const st1 = STAMP_RE.exec(rest);
  if (st1) rest = rest.slice(st1[0].length);
  const cb = CHECKBOX_RE.exec(rest);
  if (cb && !CHECKBOX_KEYWORDS.has(cb[1])) return "";
  if (cb) rest = rest.slice(cb[0].length);
  if (!st1) {
    const st2 = STAMP_RE.exec(rest);
    if (st2) rest = rest.slice(st2[0].length);
  }
  const tok = STATUS_REWRITE_TOKEN_RE.exec(rest);
  return tok ? tok[1] : "";
}

/**
 * Rewrite or clear a task line's status keyword and sync its checkbox mark if present.
 * @param {string} raw
 * @param {string} keyword
 * @param {{ keepCheckboxOnly?: boolean, requireExistingKeyword?: boolean, knownKeywords?: any, onlyIfKeywords?: any, taskStatuses?: any }} [opts]
 */
export function rewriteTaskLineStatus(
  raw,
  keyword,
  { keepCheckboxOnly = false, requireExistingKeyword = false, knownKeywords = null, onlyIfKeywords = null, taskStatuses } = {},
) {
  const cleanRaw = String(raw || "").replace(/\r+$/, "");
  const m = /^(\s*(?:[-*+]|\d+[.)])\s+)(.*)$/.exec(cleanRaw);
  if (!m) return null;
  let lead = m[1];
  let rest = m[2];
  const st1 = STAMP_RE.exec(rest);
  if (st1) { lead += st1[0]; rest = rest.slice(st1[0].length); }
  const cb = CHECKBOX_RE.exec(rest);
  let cbConfiguredExact = false;
  if (cb) {
    const isCustom = !CHECKBOX_KEYWORDS.has(cb[1]);
    if (isCustom && (!taskStatuses?.has(cb[1]) || taskStatuses.get(cb[1])?.type === "NON_TASK") && keyword !== "DONE") {
      return null;
    }
    if (keyword === "DONE" && (isCustom || taskStatuses?.has(cb[1]))) {
      const current = checkboxKeyword(cb[1], taskStatuses);
      if (onlyIfKeywords?.length && !onlyIfKeywords.some((k) => String(k).toUpperCase() === current)) return null;
      return flipToDone(raw, taskStatuses);
    }
    const targetCb = checkboxSymbolForKeyword(keyword, taskStatuses, cb[1]);
    cbConfiguredExact = Boolean(taskStatuses?.has(cb[1]) && targetCb.exactType);
    lead += `[${targetCb.symbol}] `;
    rest = rest.slice(cb[0].length);
  }
  if (!st1) {
    const st2 = STAMP_RE.exec(rest);
    if (st2) { lead += st2[0]; rest = rest.slice(st2[0].length); }
  }

  const known = knownKeywords || BUILTIN_TASK_KW_SET;
  const tok = STATUS_REWRITE_TOKEN_RE.exec(rest);
  const tokenWord = tok ? tok[1] : "";
  const tokenUpper = tokenWord.toUpperCase();
  if (Array.isArray(onlyIfKeywords) && onlyIfKeywords.length) {
    const cur = tokenWord && known.has(tokenUpper) ? tokenUpper : "";
    if (!onlyIfKeywords.some((k) => String(k).toUpperCase() === cur)) return null;
  }

  if (requireExistingKeyword) {
    if (!tokenWord) return null;
    if (/^[a-z]/.test(tokenWord) && tokenWord !== "todo4AI" && !known.has(tokenUpper)) return null;
    return `${lead}${keyword}${rest.slice(tokenWord.length)}`;
  }

  const hasKnown = Boolean(tokenWord && known.has(tokenUpper));
  if (hasKnown) {
    const tail = rest.slice(tok[0].length);
    if (cbConfiguredExact) return `${lead}${tail}`.trimEnd();
    return (keyword ? `${lead}${keyword}${tail ? " " + tail : ""}` : `${lead}${tail}`).trimEnd();
  }
  if (!keyword) return null;
  if ((keepCheckboxOnly || cbConfiguredExact) && cb) return `${lead}${rest}`.trimEnd();
  return `${lead}${keyword}${rest ? " " + rest : ""}`.trimEnd();
}

// 日记里的任务正文和状态（跳过 🔗 / ⏱ / 💬 / ❓ / 📋 / 🤖 记号行）
export function kwLine(raw, taskStatuses) {
  if (typeof raw === "string" && !raw.includes("^") && RECORD_ICON_RE.test(raw)) return null;
  let s = String(raw || "").replace(/\r+$/, "").replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\s+/, "").replace(STAMP_RE, "");
  let kw = "";
  const cb = CHECKBOX_RE.exec(s);
  const customCheckbox = Boolean(cb && !CHECKBOX_KEYWORDS.has(cb[1]));
  if (cb) { kw = checkboxKeyword(cb[1], taskStatuses); s = s.slice(cb[0].length); }
  const m = !customCheckbox && KW_WORD_RE.exec(s);
  if (m) {
    const explicit = m[1].toUpperCase();
    if (kw !== "DONE" || DONE_KWS.includes(explicit)) { kw = explicit; s = s.slice(m[0].length); }
  }
  const blockId = blockIdOf(s);
  s = stripBlockId(s)
    .replace(/^\[#[ABC]\]\s*/, "")
    .replace(/^\d{1,2}[:：]\d{2}(?:\s*[-–~～到至]\s*\d{1,2}[:：]\d{2})?\s*/, "")
    .replace(/^\[#[ABC]\]\s*/, "")
    .replace(/^🤖\s*\d{1,2}[:：]\d{2}(?:\s*[-–~～到至]\s*\d{1,2}[:：]\d{2})?\s*/, "🤖 ")
    .trim();
  if (!s || s.startsWith("⏱") || s.startsWith("🔗") || ((!kw && !blockId) && /^(?:💬|❓|📋|(?:第\d+轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:])/.test(s)) || (!kw && /^🤖\s*(?:子代理|side chat)/.test(s))) return null;
  return customCheckbox ? { kw, body: s, blockId, customCheckbox } : { kw, body: s, blockId };
}

const TRACKED_LABEL_NAMES = [...new Set(
  [...Object.values(AGENTS).flatMap((a) => [a?.name, a?.short]), "QwenWork"].filter(Boolean),
)].sort((a, b) => b.length - a.length);
const ESCAPE_RE = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const TRACKED_LINK_RE = /^\s*[-*+]\s+🔗\s*\[([^\]]*)\]\(obsidian:\/\/agent-deck\?do=open&agent=([a-z][a-z0-9_-]{1,31})&sid=([^)]*)\)/;
const TRACKED_LABEL_PREFIX_RE = new RegExp(`^(?:${TRACKED_LABEL_NAMES.map(ESCAPE_RE).join("|")})：`);
const SESSION_LINK_RE = /^\s*[-*+]\s+🔗\s*(?:\[([^\]]+)\])?\(?(claude|codex|workbuddy|dsh|antigravity):\/\/[^)]*?session=([0-9a-f-]{36})/;
const THREAD_LINK_RE = /^\s*[-*+]\s+🔗\s*(?:\[([^\]]+)\])?\(?(codex):\/\/threads\/([0-9a-f-]{36})|^\s*[-*+]\s+🔗\s*(?:\[([^\]]+)\])?\(?(workbuddy):\/\/chat\/([0-9A-Za-z_-]{8,})/;
const BACKTICK_LINK_RE = /^\s*[-*+]\s+🔗.*`((?:session-)?[0-9a-f-]{36})`/;
const CUSTOM_LINK_AGENTS = new Set(["claude", "codex", "workbuddy", "dsh", "antigravity"]);
const OBSIDIAN_LINK_LABELS = Object.fromEntries(
  AGENT_ORDER
    .filter((id) => !CUSTOM_LINK_AGENTS.has(id) && AGENTS[id]?.short)
    .map((id) => [id, AGENTS[id].short]),
);

export function parseLink(line) {
  if (!line || !line.includes("🔗")) return null;
  const tracked = TRACKED_LINK_RE.exec(line);
  if (tracked) {
    const agent = tracked[2];
    let title = tracked[1].replace(TRACKED_LABEL_PREFIX_RE, "");
    const customName = (AGENTS[agent]?.customAcp || AGENTS[agent]?.customTracking) ? AGENTS[agent]?.name : "";
    if (customName && title.startsWith(`${customName}：`)) title = title.slice(customName.length + 1);
    return { agent, sid: safeDecodeUri(tracked[3]), title };
  }
  const m = SESSION_LINK_RE.exec(line);
  if (m) return { agent: m[2], sid: m[3], title: m[1] || "" };
  const d = THREAD_LINK_RE.exec(line);
  if (d) return d[2] ? { agent: "codex", sid: d[3], title: d[1] || "" } : { agent: "workbuddy", sid: safeDecodeUri(d[6]), title: d[4] || "" };
  const b = BACKTICK_LINK_RE.exec(line);
  if (!b) return null;
  const agent = /DeepSeek Harness|dsh:\/\//.test(line) ? "dsh" : /Antigravity|antigravity:\/\//i.test(line) ? "antigravity" : /Codex[：:]/.test(line) ? "codex" : /WorkBuddy[：:]/.test(line) ? "workbuddy" : "claude";
  return { agent, sid: b[1], title: "" };
}

export const deckSessionUrl = (agent, sid) => `obsidian://agent-deck?do=open&agent=${encodeURIComponent(agent)}&sid=${encodeURIComponent(sid)}`;

export function linkLine(indent, agent, title, sid) {
  const safe = String(title || "").replace(/[[\]()`]+/g, " ").trim();
  if (OBSIDIAN_LINK_LABELS[agent]) {
    return `${indent}- 🔗 [${OBSIDIAN_LINK_LABELS[agent]}：${safe}](${deckSessionUrl(agent, sid)})`;
  }
  if (AGENTS[agent]?.customAcp || AGENTS[agent]?.customTracking) {
    return `${indent}- 🔗 [${AGENTS[agent].name}：${safe}](${deckSessionUrl(agent, sid)})`;
  }
  if (agent === "claude") return `${indent}- 🔗 [Claude：${safe}](claude://resume?session=${sid})`;
  if (agent === "dsh") return `${indent}- 🔗 [DeepSeek Harness：${safe}](dsh://open) \`${sid}\``;
  if (agent === "antigravity") return `${indent}- 🔗 [Antigravity：${safe}](antigravity://open) \`${sid}\``;
  if (agent === "codex") return `${indent}- 🔗 [Codex：${safe}](codex://threads/${sid})`;
  if (agent === "workbuddy") return `${indent}- 🔗 [WorkBuddy：${safe}](workbuddy://chat/${encodeURIComponent(sid)})`;
  return `${indent}- 🔗 ${agent}：${safe} \`${sid}\``;
}

export function childMark(lines, n, pick) {
  const base = width(lines[n]);
  for (let i = n + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (width(lines[i]) <= base) break;
    const l = pick(lines[i]);
    if (l) return { line: i, ...l };
  }
  return null;
}

export function hasDescendants(lines, n) {
  for (let i = n + 1; i < lines.length; i++) {
    if (lines[i].trim()) return width(lines[i]) > width(lines[n]);
  }
  return false;
}

export const linkUnder = (lines, n) => childMark(lines, n, parseLink);

// 这一项的子项用多深的缩进：已经有子项就跟着它，没有就用 tab（和委派写 🔗 的习惯一样）
export function childIndent(lines, n) {
  const base = width(lines[n]);
  for (let i = n + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (width(lines[i]) > base) return (/^\s*/.exec(lines[i]) || [""])[0];
    break;
  }
  const lead = (/^\s*/.exec(lines[n]) || [""])[0];
  return lead + (lead && !lead.includes("\t") ? "    " : "\t");
}

// 前后两份文字不一样的那一段，换成一次按行改动
export function diffLines(before, after) {
  const a = normalizeEol(before ?? "").split("\n"), b = normalizeEol(after ?? "").split("\n");
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length, eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) { ea--; eb--; }
  if (s === ea && s === eb) return null;
  const mid = b.slice(s, eb);
  if (ea < a.length) return { from: { line: s, ch: 0 }, to: { line: ea, ch: 0 }, text: mid.map((l) => l + "\n").join("") };
  const end = { line: a.length - 1, ch: a[a.length - 1].length };
  if (s > 0) return { from: { line: s - 1, ch: a[s - 1].length }, to: end, text: mid.map((l) => "\n" + l).join("") };
  return { from: { line: 0, ch: 0 }, to: end, text: mid.join("\n") };
}

// 一篇日记里所有的任务行：[{ line, kw, body, key, blockId, indent, state }]
// state = done / doing / paused / open；🔗 / ⏱ / 💬 / ❓ / 📋 记号行不算
// The outermost task block that contains `at`, or -1. Used by the
// "mark DONE and archive" command so the cursor can sit anywhere in a block.
export function taskLineAt(lines, at) {
  if (at < 0 || at >= lines.length || !lines[at].trim()) return -1;
  const fenced = fencedLines(lines);
  if (fenced.has(at)) return -1;   // a code sample is not a task
  for (let i = 0; i <= at; i++) {
    if (fenced.has(i) || !LIST_RE.test(lines[i]) || !kwLine(lines[i])) continue;
    if (at < subtreeEnd(lines, i)) return i;
  }
  return -1;
}

function taskItemAt(lines, fenced, line) {
  const raw = lines[line];
  if (fenced.has(line) || !LIST_RE.test(raw)) return null;
  const k = kwLine(raw);
  if (!k) return null;
  const state = DONE_KWS.includes(k.kw) ? "done"
    : /^(DOING|NOW|IN-PROGRESS)$/.test(k.kw) || AGENT_KW_RE.test(k.kw) ? "doing"
    : PAUSED_KWS.includes(k.kw) ? "paused" : "open";
  return { line, kw: k.kw, body: k.body, key: workKey(k.body), auto: k.body.startsWith(AUTO_MARK.trim()), blockId: k.blockId || "", indent: width(raw), state };
}

function collectTaskItems(lines, fenced) {
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    const item = taskItemAt(lines, fenced, i);
    if (item) out.push(item);
  }
  return out;
}

export function taskItems(text) {
  const lines = String(text || "").split(/\r?\n/);
  return collectTaskItems(lines, fencedLines(lines));
}

export function findTaskByBlockId(text, blockId) {
  if (!blockId) return null;
  return findTask(text, "", blockId);
}

export function uniqueTaskLine(lines, blockId, originalLine = "") {
  if (!blockId && !originalLine) return -1;
  const start = frontmatterEnd(lines, { requireClosed: true, requireKey: true });
  const ignored = ignoredMarkdownLines(lines, start);
  let found = -1;
  for (let i = start; i < lines.length; i++) {
    if (ignored.has(i) || (blockId ? blockIdOf(lines[i]) !== blockId : lines[i] !== originalLine)) continue;
    if (found >= 0 || !LIST_RE.test(lines[i])) return -1;
    if (blockId && /^\s*(?:[-*+]|\d+[.)])\s+(?:❓|✍️|⏳|🔗|⏱)/.test(lines[i])) return -1;
    found = i;
  }
  return found;
}

// 这一块是不是这个会话的：🔗 链接，或者子行里留下的 ad-turn / ad-summary 注释（DSH 没有深链）。
export const ownedBySession = (lines, sid, { linkOnly = false, fenced = fencedLines(lines) } = {}) => {
  if (!sid) return -1;
  const short = shortSessionId(sid);
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const link = parseLink(lines[i]);
    if (link && (link.sid === sid || link.sid === short)) return markOwner(lines, i);
    if (linkOnly) continue;
    const marker = /<!-- ad-(?:turn|summary|btw):([A-Za-z0-9_-]+):[a-z0-9]+ -->/.exec(lines[i]);
    if (marker && (marker[1] === sid || marker[1] === short)) return markOwner(lines, i);
  }
  return -1;
};

// 只按会话认领，不猜标题：已经建过这一项的会话（哪怕标题被改、块号被清）也认得回来。
export function findSessionTask(text, sid = "") {
  if (!sid) return null;
  const raw = String(text || "");
  // An encoded link can own a task without containing either literal ID.
  if (!raw.includes("%") && !raw.includes(String(sid)) && !raw.includes(shortSessionId(sid))) return null;
  const lines = raw.split(/\r?\n/);
  return sessionTaskAt(lines, fencedLines(lines), sid, false);
}

function sessionTaskAt(lines, fenced, sid, linkOnly) {
  const owner = ownedBySession(lines, sid, { linkOnly, fenced });
  return owner >= 0 ? taskItemAt(lines, fenced, owner) : null;
}

// 这一行现在是什么状态（优先按显式 🔗 sid，其次按 ^blockId，再按轮次/摘要注释，最后按 key）；找不到返回 null
export function findTask(text, key, blockId = "", sid = "") {
  const raw = String(text || "");
  const lines = raw.split(/\r?\n/);
  const fenced = fencedLines(lines);
  if (sid && raw.includes("🔗")) {
    const hit = sessionTaskAt(lines, fenced, sid, true);
    if (hit) return hit;
  }
  if (blockId && raw.includes("^" + blockId)) {
    const token = "^" + blockId;
    for (let i = 0; i < lines.length; i++) {
      if (!lines[i].includes(token)) continue;
      const item = taskItemAt(lines, fenced, i);
      if (item?.blockId === blockId) return item;
    }
  }
  if (sid && (raw.includes(sid) || raw.includes("🔗") || raw.includes("<!-- ad-"))) {
    const hit = sessionTaskAt(lines, fenced, sid, false);
    if (hit) return hit;
  }
  if (!key) return null;
  const k = workKey(key);
  const hits = collectTaskItems(lines, fenced).filter((i) => i.key === k);
  return hits.find((i) => i.state === "open") || hits.find((i) => i.state === "doing") || hits[0] || null;
}

// 还没做完的任务行，给模型看
export function openTasks(text) {
  return taskItems(text).filter((i) => i.state !== "done").map((i) => ({
    label: i.body,
    doing: i.state === "doing",
    paused: i.kw === "PAUSED" || i.kw === "SUSPENDED",
    line: i.line,
  }));
}

// 一段文字里所有 🔗 绑着的会话：Map(sid → 任务名)
export function linkMap(text) {
  const out = new Map();
  const lines = String(text || "").split(/\r?\n/);
  const owners = ownersOf(lines, fencedLines(lines));
  for (let i = 0; i < lines.length; i++) {
    const l = parseLink(lines[i]);
    if (!l) continue;
    const n = owners[i];
    const k = n >= 0 ? kwLine(lines[n]) : null;
    if (k) out.set(l.sid, workKey(k.body));
  }
  return out;
}

// subagent / side chat 的子块：子块下面一行「🔗 子代理 `a7de3cf8`」「🔗 side chat `pid 40948`」认它是谁；
// 跑完换成 ⏱ 行，末尾的「子代理 `…`」还认得
export function parseKid(line) {
  const m = KID_LINK_RE.exec(line);
  return m ? { kind: m[1] === "子代理" ? "sub" : "side", id: m[2] } : null;
}
export function kidUnder(lines, n) { return childMark(lines, n, parseKid); }
export function kidIdent(line) {
  const c = parseKid(line);
  if (c) return { ...c, open: true };
  const m = /^\s*[-*+]\s+⏱.*·\s*(子代理|side chat)\s*`(?:pid\s*)?([0-9a-z]+)`\s*$/.exec(line);
  return m ? { kind: m[1] === "子代理" ? "sub" : "side", id: m[2], open: false } : null;
}
const KID_NORM_RE = new RegExp(`^\\s*(?:\\d+[.)、]\\s*)?(?:(?:${TASK_KWS_RE_SRC})\\s+)?(?:\\d{1,2}[:：]\\d{2}(?:\\s*[-–~～到至]\\s*\\d{1,2}[:：]\\d{2})?\\s*)?`);
const kidNorm = (s) => String(s || "").replace(/🤖/g, "").replace(KID_NORM_RE, "").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
export function kidMatch(body, desc) {
  const a = kidNorm(body), d = kidNorm(desc);
  if (a.length < 4 || d.length < 4) return false;
  return a.startsWith(d) || d.startsWith(a) || (a.length >= 8 && d.length >= 8 && a.slice(0, 8) === d.slice(0, 8));
}

// 会话停下来的几种状态 → 任务行上的关键词；回写（sync.js）只认这几种，idle 不写
export const STATE_KW = { wait: "TOREVIEW", quiet: "TOREVIEW", "needs-approval": "NEEDOK", error: "ERRORED", limit: "HITLIMIT", queued: "QUEUED" };
// 会话现在的状态 → 任务行上的关键词（和回写那一半同一套）
export function kwForState(state) {
  return ({ run: "DOING", running: "DOING", starting: "DOING", idle: "TOREVIEW", ...STATE_KW })[state] || "DOING";
}

// 找出今天日记里实际在运行的任务，等待回复的会话不算正在运行。
export function runningTaskLines(text, sessionByParent, jobs = []) {
  const lines = String(text || "").split(/\r?\n/);
  return taskItems(text).filter((task) => {
    if (task.state === "done") return false;
    if (sessionByParent.get(task.line)?.state === "run") return true;
    return jobs.some((job) => ["starting", "running"].includes(job.state) &&
      ((task.blockId && job.blockId === task.blockId) || job.lineText === lines[task.line]));
  });
}

export function isManualTaskState(cfg, lineText, blockId = "") {
  return Boolean(isManualTask(cfg, lineText) || (blockId && cfg?.manualTaskStates?.[blockId]));
}

export function markRecordDone(rec, { archived = false, doneAtMin = undefined, meta = null, now = Date.now() } = {}) {
  rec.status = "done";
  rec.doneMarkedAt = now;
  if (doneAtMin !== undefined && Number.isFinite(doneAtMin)) rec.doneAtMin = doneAtMin;
  rec.doneEndMs = meta?.lastAt || (meta?.rounds?.at(-1)?.doneAt || 0) || rec.lastAtMs || now;
  rec.doneRounds = Array.isArray(meta?.rounds) ? meta.rounds.length : (rec.lastRounds ?? 0);
  if (archived) rec.archivedDone = true;
  else delete rec.archivedDone;
  delete rec.fresh;
  delete rec.parkedAt;
  delete rec.hold;
  delete rec.autoPaused;
  delete rec.autoKw;
  delete rec.doneHint;
}

export function reopenArchivedRecord(rec, kw) {
  delete rec.archivedDone;
  delete rec.doneMarkedAt;
  delete rec.doneEndMs;
  delete rec.doneRounds;
  rec.status = kw === "DOING" ? "doing" : "paused";
}
