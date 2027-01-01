// Agent Deck — journal session-entry writeback, round ordering, and mirror embeds.

import { detailForRound } from "../core/log-detail.js";
import { condenseUserPrompt, parseBtwPrompt } from "../core/prompt-text.js";
import { detectEol, normalizeEol, restoreEol } from "../infra/platform.js";
import { LIST_RE, width, fencedLines, ownersOf, markOwner, subtreeLastLine, parseMirrorRef } from "../core/outline.js";
import {
  blockIdOf,
  stripBlockId,
  hasPinMarker,
  stripPinMarker,
  RECORD_PROVENANCE_RE,
  resultText,
  summaryText,
  isReplyMetadataLine,
  stripReplyMetadata,
  conclusionKind,
  conclusionSentence,
  answerConclusion,
  detailExcerpt,
  tailSentence,
  recordSentence,
} from "./text.js";
import {
  AUTO_MARK,
  BTW_RE,
  CLOCK_RE,
  CONTEXT_RECORD_RE,
  QUESTION_RE,
  RESULT_RE,
  btwMarker,
  childIndent,
  displayedRound,
  childMark,
  cleanCompletedIdentifiers,
  ensureBlockId,
  findTask,
  hasDescendants,
  isDoneLine,
  kwLine,
  makeBlockId,
  parseLink,
  sessionMarker,
  shortSessionId,
  turnMarker,
  uniqueTaskLine,
} from "./core.js";

const resultUnder = (lines, n) => childMark(lines, n, (l) => (RESULT_RE.test(l) ? {} : null));

// 把会话最后说的话写到它绑着的那件任务下面；已有 💬 就换掉，没有就接在 🔗 后面（支持通过 ^blockId 或 sid 定位）
export function resultInto(text, sid, said, { blockId = "", key = "", ensureId = false } = {}) {
  if (!said) return text;
  const raw = String(text || "");
  const eol = detectEol(raw);
  const norm = normalizeEol(raw);
  const lines = norm.split("\n");
  let at = -1, n = -1;
  if (sid && norm.includes(sid)) {
    at = lines.findIndex((l) => { const k = parseLink(l); return k && k.sid === sid; });
    if (at >= 0) n = markOwner(lines, at);
  }
  if (n < 0 && blockId) {
    n = lines.findIndex((l) => blockIdOf(l) === blockId && LIST_RE.test(l));
  }
  if (n < 0 && key) {
    const found = findTask(norm, key);
    if (found) n = found.line;
  }
  if (n < 0) return text;
  if (ensureId) {
    const eb = ensureBlockId(lines[n], blockId || makeBlockId(sid));
    lines[n] = eb.line;
  }
  const indent = at >= 0 ? (/^\s*/.exec(lines[at])[0]) : childIndent(lines, n);
  const line = `${indent}- 💬 ${said}`;
  const had = resultUnder(lines, n);
  if (had) { if (lines[had.line] === line) return lines.join(eol); lines[had.line] = line; }
  else lines.splice((at >= 0 ? at : n) + 1, 0, line);
  return lines.join(eol);
}

// 把同一个窗口会话（session）里的多轮问答、每轮一句话结论、待拍板问题和 TaskCreate 进度都挂在同一个 ^xxxxx 任务条目下
function sortRecordedRounds(lines, parent) {
  const base = width(lines[parent]), child = width(childIndent(lines, parent));
  const fences = fencedLines(lines), slots = [], records = [];
  for (let i = parent + 1; i < lines.length; i++) {
    if (!lines[i].trim()) continue;
    if (width(lines[i]) <= base) break;
    if (fences.has(i) || width(lines[i]) !== child || !CONTEXT_RECORD_RE.test(lines[i]) || /💬\s+累计总结[：:]/.test(lines[i]) || blockIdOf(lines[i])) continue;
    const number = displayedRound(lines[i]);
    if (!number && !RESULT_RE.test(lines[i])) continue;
    let end = i + 1;
    while (end < lines.length && (!lines[end].trim() || width(lines[end]) > child)) end++;
    slots.push([i, end]);
    records.push({ n: number || 1, rank: QUESTION_RE.test(lines[i]) ? 0 : RESULT_RE.test(lines[i]) ? 1 : 2, lines: lines.slice(i, end) });
    i = end - 1;
  }
  records.sort((a, b) => b.n - a.n || a.rank - b.rank);
  for (let i = slots.length - 1; i >= 0; i--) lines.splice(slots[i][0], slots[i][1] - slots[i][0], ...records[i].lines);
}

export function syncSessionEntry(text, { sid = "", agent = "", blockId = "", key = "", said = "", rounds = [], sideBtw = [], todos = [], taskTodo = null, ensureId = true, detail = "brief", detailHistory = [], granularity = "", compact = null, codeMax = 65, qaMax = 160, strictBlockId = false, originalLine = "", keepIds = null, deferIds = null } = {}) {
  const raw = String(text || "");
  const eol = detectEol(raw);
  const norm = normalizeEol(raw);
  const lines = norm.split("\n"), fenced = fencedLines(lines);
  let n = -1, linkAt = -1;
  if (strictBlockId) {
    n = uniqueTaskLine(lines, blockId, originalLine);
    if (n < 0) return { text, line: -1, blockId };
  } else if (blockId) n = lines.findIndex((l, i) => !fenced.has(i) && blockIdOf(l) === blockId && LIST_RE.test(l));
  if (sid && norm.includes(sid)) {
    linkAt = lines.findIndex((l, i) => !fenced.has(i) && parseLink(l)?.sid === sid);
    if (linkAt >= 0) {
      const owner = ownersOf(lines, fenced)[linkAt];
      if (!strictBlockId) n = owner;
      else if (owner !== n) linkAt = -1;
    }
  }
  if (n < 0 && key) {
    const found = findTask(norm, key);
    if (found) n = found.line;
  }
  if (n < 0) return { text, line: -1, blockId: blockId || "" };
  let activeBlockId = blockIdOf(lines[n]);
  // A cleaned completed record is final. Re-scans cannot reconstruct per-session
  // ownership after provenance is removed, so keep its saved results intact.
  if (isDoneLine(lines[n]) && !activeBlockId && resultUnder(lines, n)) {
    const cleaned = cleanCompletedIdentifiers(norm, new Set(), keepIds, undefined, { deferIds });
    return { text: restoreEol(cleaned, eol), line: n, blockId: "" };
  }
  if (ensureId || blockId) {
    const eb = ensureBlockId(lines[n], activeBlockId || blockId || makeBlockId(sid, agent || (linkAt >= 0 && parseLink(lines[linkAt])?.agent)));
    lines[n] = eb.line;
    activeBlockId = eb.blockId;
  }
  const mode = ["standard", "detailed"].includes(detail) ? detail : "brief";
  // A merged summary is the visible line; the rounds behind it stay in the note
  // so the “更多” toggle can show them, whatever the granularity setting is.
  const roundLog = Boolean(compact?.text) || (granularity ? granularity === "round" : mode !== "brief");
  const ind = linkAt >= 0 ? (/^\s*/.exec(lines[linkAt])[0]) : childIndent(lines, n);
  const childWidth = width(ind);
  const childSpan = () => subtreeLastLine(lines, n);
  // Completed records are append-only: changing detail never rewrites saved rounds.
  const recorded = new Set();
  const rawRounds = Array.isArray(rounds) ? rounds : [];
  const mainRounds = rawRounds.filter(r => r && !r.isBtw);
  const inlineBtw = rawRounds.filter(r => r && r.isBtw && (r.ask || r.said || r.summary) && (r.said || r.summary || r.aborted || r.quota));
  const sources = new Map();
  for (const r of mainRounds) {
    if (r.sourceSid) sources.set(turnMarker(r.sourceSid, r.sourceRound.n), r);
  }
  const sourceTurn = raw => /<!-- ad-turn:([A-Za-z0-9_-]+):(\d+) -->/.exec(raw);
  const legacyOwner = lines.slice(n + 1, childSpan() + 1).map(parseLink).find(Boolean)?.sid || sid;
  const owner = shortSessionId(sid);
  const sourceRounds = new Map(mainRounds.map((r, i) => [r.n || i + 1, r]));
  let lastNumber = 0;
  const recordedEnd = childSpan();
  for (let i = n + 1; i <= recordedEnd; i++) {
    if (fenced.has(i) || width(lines[i]) !== childWidth) continue;
    const marker = sourceTurn(lines[i]);
    const source = marker && sources.get(marker[0]);
    if (sources.size && marker) lastNumber = Math.max(lastNumber, displayedRound(lines[i]) || 0);
    if (!source && (marker ? marker[1] !== sid && marker[1] !== owner : legacyOwner !== sid)) continue;
    const number = source?.n || (marker && +marker[2]);
    // Repair only the known generated task field, keeping the saved conclusion
    // and any user-owned record or subtree untouched.
    if (marker && RESULT_RE.test(lines[i]) && !blockIdOf(lines[i]) && !hasDescendants(lines, i)) {
      const brokenTask = /(\*\*任务\*\*|任务)：\\?<send_user_message_question_reply>[^；]*(?=；(?:\*\*结论\*\*|结论)：)/;
      if (brokenTask.test(lines[i])) {
        const round = sourceRounds.get(number);
        const task = condenseUserPrompt(round?.taskSummary || round?.ask);
        if (task) lines[i] = lines[i].replace(brokenTask, (_, label) => `${label}：${summaryText(task, 45)}`);
      }
      const result = /^(\s*[-*+]\s+(?:💬\s+)?(?:第(\d+)轮|Round\s+(\d+))[：:]\s*)/.exec(lines[i]);
      const payload = result ? stripPinMarker(lines[i].slice(result[1].length, marker.index)).trim() : "";
      if (result && (source || +(result[2] || result[3]) === +marker[2]) && isReplyMetadataLine(payload)) {
        const round = sourceRounds.get(number);
        if (round) {
          const kind = round.kind || conclusionKind(round.ask, round.said);
          const clean = kind === "qa" ? answerConclusion(round.said, qaMax) : conclusionSentence(round.said, codeMax);
          if (clean) lines[i] = lines[i].replace(payload, () => clean);
        }
      }
    }
    const match = /^\s*[-*+]\s+(?:(?:💬\s+)?(?:第(\d+)轮|Round\s+(\d+))[：:]|💬\s+((?!累计总结[：:]).))/.exec(lines[i]);
    if (marker || match) recorded.add(marker ? number : (match[1] || match[2]) ? +(match[1] || match[2]) : 1);
  }
  let validRounds = mainRounds.filter(r => r.replyText !== undefined || r.aborted || r.quota
    || [r.said, r.summary, r.journalSummary].some(value => stripReplyMetadata(value).trim()));
  if (!validRounds.length && !inlineBtw.length && !recorded.size) {
    const reply = stripReplyMetadata(said).trim();
    if (reply) validRounds = [{ n: 1, said: reply }];
  }
  if (!roundLog) validRounds = validRounds.slice(-1);
  const fresh = validRounds.filter((r, index) => !recorded.has(r.n || index + 1));
  // Latest progress limits new additions; saved records always remain untouched.
  const append = line => {
    let at = childSpan() + 1;
    for (let i = n + 1; i < at; i++) if (width(lines[i]) === childWidth && CLOCK_RE.test(lines[i])) { at = i; break; }
    lines.splice(at, 0, ...line.split("\n"));
  };
  if (compact?.text) {
    const summary = `${ind}- 💬 累计总结：${summaryText(compact.text, 170)}`;
    const marker = sid ? ` ${sessionMarker("summary", sid, compact.through || 0)}` : "";
    const legacyMarker = ` <!-- ad-summary:${sid}:${compact.through || 0} -->`;
    const saved = lines.slice(n + 1, childSpan() + 1).some(raw => width(raw) === childWidth &&
      (raw === summary || (marker && (raw.includes(marker) || raw.includes(legacyMarker)))));
    if (!saved) append(summary + marker);
  }
  for (const [index, r] of fresh.entries()) {
    const rn = Math.max(r.n || index + 1, lastNumber + 1);
    if (r.sourceSid) lastNumber = rn;
    const provenance = sid ? ` ${turnMarker(r.sourceSid || sid, r.sourceRound?.n || rn)}` : "";
    const level = detailForRound(mode, detailHistory, r);
    const userAsk = condenseUserPrompt(r.ask);
    if (level !== "brief" && userAsk) {
      const ask = level === "detailed" ? detailExcerpt(userAsk, 1000) : recordSentence(userAsk, 90);
      append(`${ind}- ❓ 第${rn}轮：${ask}${provenance}`);
    }
    const raw = level === "detailed" ? (r.said || r.summary) : (r.summary || r.said);
    const task = condenseUserPrompt(r.taskSummary || r.ask) || kwLine(lines[n])?.body?.replace(/^🤖\s*/, "") || key;
    // 模型判过就听模型的；本地只在润色没跑成时兜底，判不清按 coding（短）。
    const kind = r.kind === "qa" || r.kind === "code" ? r.kind : conclusionKind(r.ask, r.said);
    const conclusion = kind === "qa" ? answerConclusion(r.said, qaMax) : conclusionSentence(r.said, codeMax);
    // 整轮被中断 / 额度断掉：没有正文也要在日记里留一句为什么。
    const missing = !stripReplyMetadata(r.said).trim() && !stripReplyMetadata(r.summary).trim();
    const fallbackLine = missing ? (r.quota ? "额度不足，本轮未完成。" : r.aborted ? "本轮被中断，没有结论。" : "") : "";
    const stdCap = kind === "qa" ? Math.max(40, Number(qaMax) || 160) : Math.max(20, Number(codeMax) || 65);
    // 模型偶尔把 kind 当结论写回来（"qa" 这种），当它没给，用本地规则。
    const givenSummary = stripReplyMetadata(r.summary).trim();
    const polished = [...givenSummary].length >= 4 && !/^(?:code|qa|json)$/i.test(givenSummary);
    const message = fallbackLine
      ? (level === "brief" ? `**任务**：${summaryText(task, 45)}；**结论**：${fallbackLine}` : fallbackLine)
      : r.replyText !== undefined ? stripReplyMetadata(r.replyText) : r.journalSummary ? summaryText(r.journalSummary, [...r.journalSummary].length) : level === "detailed" ? detailExcerpt(raw, 3000) : level === "brief"
      ? `**任务**：${summaryText(task, 45)}；**结论**：${polished ? summaryText(givenSummary, kind === "qa" ? qaMax : codeMax) : conclusion}`
      : polished ? summaryText(givenSummary, stdCap) : tailSentence(kind === "qa" ? answerConclusion(r.said, stdCap) : conclusionSentence(r.said, stdCap), stdCap);
    if (!String(message || "").trim()) continue;
    // Always include the round prefix (including round 1) so the circle-number badge renders cleanly without 💬.
    const prefix = `第${rn}轮：`;
    if (r.replyText !== undefined) {
      const [first, ...rest] = String(message || "").split(/\r?\n/);
      append([`${ind}- ${prefix}${first}${provenance}`, ...rest.map(line => `${ind}  ${line}`)].join("\n"));
    } else append(`${ind}- ${prefix}${message}${provenance}`);
    if (level === "detailed" && r === validRounds.at(-1) && taskTodo?.total > 0) {
      append(`${ind}- 📋 第${rn}轮：步骤 ${taskTodo.done}/${taskTodo.total}${taskTodo.cur ? ` · ${resultText(taskTodo.cur, 90)}` : ""}`);
    }
  }

  // 2.5) 母会话下的旁问 /btw 精简记录（内联 isBtw 与独立旁问子会话/旁路汇总）
  const btwInputs = [...inlineBtw, ...(Array.isArray(sideBtw) ? sideBtw : [])];
  if (btwInputs.length) {
    const normBtwKey = (s) => String(s || "").replace(/\s+/g, " ").trim().toLowerCase();
    const ansCap = Math.min(120, Math.max(60, Math.floor((Number(qaMax) || 160) * 0.7)));
    const entriesByKey = new Map();
    for (const item of btwInputs) {
      if (!item) continue;
      const rawAsk = parseBtwPrompt(item.ask || "").text || String(item.ask || "");
      const askText = summaryText(condenseUserPrompt(rawAsk) || rawAsk, 60).replace(/\s*→\s*/g, " -> ").trim();
      if (!askText) continue;
      const rawSaid = String(item.summary || item.said || "").trim();
      const ansText = rawSaid ? (answerConclusion(rawSaid, ansCap) || summaryText(rawSaid, ansCap)).trim() : "";
      const btwKey = normBtwKey(askText);
      const prev = entriesByKey.get(btwKey);
      if (!prev || (!prev.ansText && ansText)) entriesByKey.set(btwKey, { askText, ansText, btwKey });
    }
    if (entriesByKey.size) {
      const existingByMarker = new Map();
      const existingByKey = new Map();
      const end = childSpan();
      for (let i = n + 1; i <= end; i++) {
        if (fenced.has(i) || width(lines[i]) !== childWidth || !BTW_RE.test(lines[i])) continue;
        const m = /<!-- ad-btw:[A-Za-z0-9_-]+:[a-f0-9]+ -->/.exec(lines[i]);
        const visible = stripBlockId(stripPinMarker(lines[i].replace(RECORD_PROVENANCE_RE, "")))
          .replace(/^\s*[-*+]\s+💡\s*(?:旁问|Side Q)[：:]\s*/, "")
          .trim();
        const arrow = visible.indexOf(" → ");
        const askPart = arrow >= 0 ? visible.slice(0, arrow).trim() : visible;
        const info = { line: i, hasAnswer: arrow >= 0 && Boolean(visible.slice(arrow + 3).trim()) };
        if (m) existingByMarker.set(m[0], info);
        if (askPart) existingByKey.set(normBtwKey(askPart), info);
      }
      for (const { askText, ansText, btwKey } of entriesByKey.values()) {
        const markerStr = sid ? btwMarker(sid, btwKey) : "";
        const body = ansText ? `${ind}- 💡 旁问：${askText} → ${ansText}` : `${ind}- 💡 旁问：${askText}`;
        const fullLine = markerStr ? `${body} ${markerStr}` : body;
        const existing = (markerStr && existingByMarker.get(markerStr)) || existingByKey.get(btwKey);
        if (existing) {
          if (!existing.hasAnswer && ansText && !blockIdOf(lines[existing.line]) && !hasPinMarker(lines[existing.line]) && !hasDescendants(lines, existing.line)) {
            lines[existing.line] = fullLine;
            existing.hasAnswer = true;
          }
          continue;
        }
        append(fullLine);
      }
    }
  }

  // 3) 会话里需要用户拍板/确认的问题（作为子项挂在同一个任务条目下，不另起顶层条目）
  if (Array.isArray(todos) && todos.length) {
    const end = childSpan();
    const existing = lines.slice(n + 1, end + 1).join("\n");
    for (const t of todos) {
      if (!t || existing.includes(t)) continue;
      lines.splice(childSpan() + 1, 0, `${ind}- TODO ${AUTO_MARK}${t}`);
    }
  }

  sortRecordedRounds(lines, n);
  const cleaned = cleanCompletedIdentifiers(lines.join("\n"), new Set(), keepIds, undefined, { deferIds });
  return { text: restoreEol(cleaned, eol), line: n, blockId: activeBlockId };
}

// 幂等写入一行镜像嵌入（`- ![[target#^blockId]]`），严格匹配螺旋日程 MIRROR_EMBED_RE（行尾不挂注释）。
export function insertMirrorLine(text = "", { target = "", blockId = "", sectionHeading = "", insertAt = -1 } = {}) {
  const raw = String(text || "");
  const cleanTarget = String(target || "").replace(/\\/g, "/").replace(/\.md$/i, "").trim();
  const bid = String(blockId || "").trim();
  if (!cleanTarget || !bid) return { text: raw, changed: false, line: -1 };
  const eol = detectEol(raw);
  const norm = normalizeEol(raw);
  const lines = norm.split("\n");
  const fenced = fencedLines(lines);
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const ref = parseMirrorRef(lines[i]);
    if (ref?.blockId === bid) return { text: raw, changed: false, line: i };
  }
  const mirrorLine = `- ![[${cleanTarget}#^${bid}]]`;
  if (sectionHeading) {
    const headIdx = lines.findIndex((l, i) => !fenced.has(i) && /^\s*##\s+(?:AI 会话|AI Sessions)\s*$/.test(l));
    if (headIdx >= 0) {
      let end = headIdx + 1;
      while (end < lines.length && (fenced.has(end) || (!/^\s*#{1,6}\s/.test(lines[end]) && !/^\s*---+\s*$/.test(lines[end])))) end++;
      while (end > headIdx + 1 && !lines[end - 1].trim()) end--;
      lines.splice(end, 0, mirrorLine);
      return { text: restoreEol(lines.join("\n"), eol), changed: true, line: end };
    }
    const base = norm.replace(/\n+$/, "");
    const next = base ? `${base}\n\n${sectionHeading}\n${mirrorLine}` : `${sectionHeading}\n${mirrorLine}`;
    return { text: restoreEol(norm.endsWith("\n") || !norm ? `${next}\n` : next, eol), changed: true, line: next.split("\n").length - 1 };
  }
  if (Number.isInteger(insertAt) && insertAt >= 0 && insertAt <= lines.length) {
    lines.splice(insertAt, 0, mirrorLine);
    return { text: restoreEol(lines.join("\n"), eol), changed: true, line: insertAt };
  }
  const base = norm.replace(/\n+$/, "");
  const next = base ? `${base}\n${mirrorLine}` : mirrorLine;
  return { text: restoreEol(norm.endsWith("\n") || !norm ? `${next}\n` : next, eol), changed: true, line: next.split("\n").length - 1 };
}
