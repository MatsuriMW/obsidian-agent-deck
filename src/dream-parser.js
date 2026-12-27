// Dreaming extraction, consolidation, and prompt-injection parsers/formatters.
import { MEMORY_LABELS as LABELS, memoryId } from "./dream-entries.js";
import { deriveTrustLevel } from "./memory-store.js";
import { normalizeLinkName } from "./memory-graph.js";
import { PROPOSAL_ONLY_RE, isMemoryCurrent, memoryProjectKey, pickMemoriesFromEntries } from "./core/memory-query-core.js";
import { currentLanguage, t } from "./i18n.js";

const AI_EPHEMERAL_STATUS_RE = /(?:尚未实施|不能视为已验证|未说明是否实测|仍待.{0,12}验证|(?:只|仅)完成改造.{0,16}待.{0,8}验证)/;
export const PROPOSAL_ONLY_AUDIT_RE = PROPOSAL_ONLY_RE;

const MEMORY_CAVEAT = "长期记忆（Dreaming 整理，按本次任务挑出相关条目；标「待验证推断」的是推断而不是事实，与用户本次明确表达冲突时以本次为准；若某条记忆直接影响了你的判断，请自然标出 [记忆]）：";
export const PROFILE_STATIC_CAVEAT = "常驻个人画像与偏好（已人工确认，始终生效；与本次明确指令冲突时以本次为准）：";
export const PROFILE_DYNAMIC_CAVEAT = "近期活跃上下文（近 14 天沉淀）：";

export function extractDreamJson(answer) {
  const stripped = String(answer || "").trim().replace(/^```(?:json)?\s*|\s*```$/g, "");
  try { return JSON.parse(stripped); } catch { /* fall through to brace extraction */ }
  const start = stripped.indexOf("{"), end = stripped.lastIndexOf("}");
  if (start >= 0 && end > start) return JSON.parse(stripped.slice(start, end + 1));
  throw new Error(t("Dreaming 返回的记忆格式不正确"));
}

/**
 * Invoke a JSON-returning model call and retry once with a repair prompt on parse failure.
 * @param {any} modelFn
 * @param {string} prompt
 * @param {any} modelCfg
 * @param {{ automatic?: boolean, buildFixPrompt?: any, parse?: any, onRetry?: any }} [opts]
 */
export async function callJsonModelWithRetry(modelFn, prompt, modelCfg, { automatic = false, buildFixPrompt, parse, onRetry } = {}) {
  const raw = await modelFn(prompt, modelCfg, { automatic });
  try {
    return parse(raw);
  } catch {
    onRetry?.();
    const fixed = await modelFn(buildFixPrompt(raw), modelCfg, { automatic });
    return parse(fixed);
  }
}

export function findVerbatimQuoteMatch(sourceText, quote) {
  if (typeof quote !== "string" || quote.trim().length < 2 || quote.length > 300) return "";
  if (sourceText.includes(quote)) return quote;
  const trimmed = quote.trim();
  if (trimmed.length >= 2 && sourceText.includes(trimmed)) return trimmed;
  const parts = trimmed.split(/\s+/).filter(Boolean).map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!parts.length) return "";
  const hit = new RegExp(parts.join("\\s+")).exec(sourceText);
  return hit && hit[0].length <= 300 ? hit[0] : "";
}

export function parseMemories(answer, sources, entries = [], { strict = true, report = null, allowedConcepts = null } = {}) {
  const data = strict
    ? JSON.parse(answer.trim().replace(/^```(?:json)?\s*|\s*```$/g, ""))
    : extractDreamJson(answer);
  if (!data || !Array.isArray(data.memories) || (strict && data.memories.length > 12)) throw new Error(t("Dreaming 返回的记忆格式不正确"));
  const seen = new Set(), active = new Set(entries.filter((entry) => isMemoryCurrent(entry)).map((entry) => entry.id));
  const rawList = strict ? data.memories : data.memories.slice(0, 12);
  const out = [];
  for (const m of rawList) {
    const fail = (msg) => {
      if (strict) throw new Error(msg);
      if (report) report.push(msg);
      return null;
    };
    if (!m || typeof m.text !== "string" || !m.text.trim() || m.text.length > 500 || /[\r\n<>]/.test(m.text) || !Object.hasOwn(LABELS, m.kind) || !Array.isArray(m.sources) || !m.sources.length || m.sources.some(id => !sources.has(id))) { fail(t("Dreaming 记忆缺少有效原文来源")); continue; }
    if (m.kind !== "lesson" && m.sources.every(id => sources.get(id).kind === "ai")) { fail(t("用户画像不能仅以 AI 记录为依据")); continue; }
    if (!strict && m.sources.every((id) => sources.get(id)?.kind === "ai") && AI_EPHEMERAL_STATUS_RE.test(m.text)) {
      fail(t("AI 提炼的未验证过渡状态不写入长期记忆"));
      continue;
    }
    if (!Array.isArray(m.quotes)) { fail(t("Dreaming 记忆缺少可核对的原文摘录")); continue; }
    let matchedQuotes = m.quotes;
    if (strict) {
      if (m.sources.some(id => !m.quotes.some(q => q?.source === id && typeof q.text === "string" && q.text.trim().length >= 2 && q.text.length <= 300 && sources.get(id).text.includes(q.text)))) { fail(t("Dreaming 记忆缺少可核对的原文摘录")); continue; }
      if (m.quotes.some(q => !m.sources.includes(q.source) || typeof q.text !== "string" || q.text.trim().length < 2 || q.text.length > 300 || !sources.get(q.source)?.text.includes(q.text))) { fail(t("Dreaming 原文摘录与来源不符")); continue; }
    } else {
      matchedQuotes = [];
      let badQuote = false;
      for (const q of m.quotes) {
        if (!q || !m.sources.includes(q.source)) { badQuote = true; break; }
        const matched = findVerbatimQuoteMatch(sources.get(q.source)?.text || "", q.text);
        if (!matched) { badQuote = true; break; }
        matchedQuotes.push({ source: q.source, text: matched });
      }
      if (badQuote || m.sources.some(id => !matchedQuotes.some(q => q.source === id))) { fail(t("Dreaming 记忆缺少可核对的原文摘录")); continue; }
    }
    const replaces = m.replaces || [];
    if (!Array.isArray(replaces) || replaces.some(id => !active.has(id))) { fail(t("Dreaming 要替代的记忆不存在或已失效")); continue; }
    const text = m.text.trim(), id = memoryId(text);
    if (seen.has(id)) continue;
    seen.add(id);
    const project = typeof m.project === "string" ? m.project.replace(/[\r\n<>]+/g, " ").trim().slice(0, 60) : "";
    const shortTitle = typeof m.short_title === "string" ? m.short_title.replace(/[\r\n<>]+/g, " ").trim().slice(0, 24) : "";
    const description = typeof m.description === "string" ? m.description.replace(/[\r\n<>]+/g, " ").trim().slice(0, 160) : "";
    const domain = typeof m.domain === "string" ? m.domain.replace(/[\r\n<>]+/g, " ").trim().slice(0, 40) : "";
    const allowSet = allowedConcepts instanceof Set && allowedConcepts.size
      ? new Set([...allowedConcepts].map((c) => normalizeLinkName(c).toLowerCase()).filter(Boolean))
      : null;
    const concepts = Array.isArray(m.concepts)
      ? [...new Set(m.concepts
        .map((c) => normalizeLinkName(c))
        .filter((c) => c && (!allowSet || allowSet.has(c.toLowerCase())))
        .map((c) => `[[${c}]]`))].slice(0, 4)
      : [];
    const tags = Array.isArray(m.tags)
      ? m.tags.map((x) => String(x || "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 30)).filter(Boolean).slice(0, 5)
      : [];
    const date = typeof m.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.date.trim()) ? m.date.trim() : "";
    const eventDate = typeof m.event_date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.event_date.trim()) ? m.event_date.trim() : "";
    const staleAfter = typeof m.stale_after === "string" && /^\d{4}-\d{2}-\d{2}$/.test(m.stale_after.trim()) ? m.stale_after.trim() : "";
    const extendsIds = Array.isArray(m.extends)
      ? [...new Set(m.extends.filter((eid) => typeof eid === "string" && active.has(eid) && eid !== id))].slice(0, 4)
      : [];
    out.push({
      text,
      id,
      kind: m.kind,
      sources: [...new Set(m.sources)],
      quotes: matchedQuotes,
      replaces: [...new Set(replaces)],
      ...(extendsIds.length ? { extendsIds } : {}),
      ...(shortTitle ? { shortTitle } : {}),
      ...(description ? { description } : {}),
      ...(domain ? { domain } : {}),
      ...(project ? { project } : {}),
      ...(concepts.length ? { concepts } : {}),
      ...(tags.length ? { tags } : {}),
      ...(date ? { date } : {}),
      ...(eventDate ? { eventDate } : {}),
      ...(staleAfter ? { staleAfter } : {}),
    });
  }
  return out;
}

export function parseConsolidationPlan(rawReply, activeEntries = []) {
  const data = extractDreamJson(rawReply);
  if (!data || typeof data !== "object") throw new Error(t("记忆巩固返回格式不正确"));
  const activeMap = new Map((activeEntries || []).filter((e) => e && e.state === "有效" && e.id).map((e) => [e.id, e]));
  const merges = [];
  const consumed = new Set();
  for (const m of Array.isArray(data.merges) ? data.merges.slice(0, 12) : []) {
    if (!m || typeof m.keepText !== "string") continue;
    const text = m.keepText.replace(/[\r\n]+/g, " ").trim();
    if (!text || text.length > 500 || /[<>]/.test(text)) continue;
    const kind = Object.hasOwn(LABELS, m.kind) ? m.kind : "";
    if (!kind) continue;
    const fromIds = [...new Set(Array.isArray(m.fromIds) ? m.fromIds.filter((id) => activeMap.has(id)) : [])];
    const group = fromIds.map((id) => activeMap.get(id));
    const scope = memoryProjectKey(group[0]);
    if (group.length < 2 || group.some((e) => e.kind !== kind || memoryProjectKey(e) !== scope || consumed.has(e.id))) continue;
    for (const id of fromIds) consumed.add(id);
    const shortTitle = typeof m.short_title === "string" ? m.short_title.replace(/[\r\n<>]+/g, " ").trim().slice(0, 24) : "";
    const description = typeof m.description === "string" ? m.description.replace(/[\r\n<>]+/g, " ").trim().slice(0, 160) : "";
    const project = group[0].project || group[0].appliesTo || "";
    const tags = Array.isArray(m.tags)
      ? m.tags.map((x) => String(x || "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 30)).filter(Boolean).slice(0, 5)
      : [];
    merges.push({ keepText: text, kind, fromIds, project, tags, ...(shortTitle ? { shortTitle } : {}), ...(description ? { description } : {}) });
  }
  const mergedAway = new Set(merges.flatMap((m) => m.fromIds));
  const deprecate = [];
  for (const d of Array.isArray(data.deprecate) ? data.deprecate.slice(0, 20) : []) {
    const id = typeof d === "string" ? d : d?.id;
    const entry = id ? activeMap.get(id) : null;
    if (!entry || entry.verified || mergedAway.has(id)) continue;
    const reason = typeof d?.reason === "string" ? d.reason.replace(/[\r\n]+/g, " ").trim().slice(0, 120) : "";
    deprecate.push({ id, reason });
  }
  const conflicts = [];
  for (const c of Array.isArray(data.conflicts) ? data.conflicts.slice(0, 12) : []) {
    const ids = [...new Set(Array.isArray(c?.ids) ? c.ids.filter((id) => activeMap.has(id)) : [])];
    if (ids.length < 2) continue;
    const reason = typeof c?.reason === "string" ? c.reason.replace(/[\r\n]+/g, " ").trim().slice(0, 200) : "";
    conflicts.push({ ids, reason });
  }
  const extendsPairs = [];
  for (const ex of Array.isArray(data.extends) ? data.extends.slice(0, 12) : []) {
    const childId = typeof ex?.childId === "string" ? ex.childId.trim() : "";
    const parentId = typeof ex?.parentId === "string" ? ex.parentId.trim() : "";
    if (!childId || !parentId || childId === parentId) continue;
    if (!activeMap.has(childId) || !activeMap.has(parentId) || mergedAway.has(childId) || mergedAway.has(parentId)) continue;
    extendsPairs.push({ childId, parentId });
  }
  return { merges, deprecate, conflicts, extends: extendsPairs };
}

// 给 AI 看的形态：去掉加粗等纯排版符号，按 OKF 信任度/类型/项目补充极简标注（不额外占词数时保持纯净）。
export function memoryLine(entry) {
  const isEn = currentLanguage() === "en";
  const label = t(LABELS[entry.kind] || entry.type || "");
  const cues = [];
  if (entry.kind === "pattern" && entry.verdict !== "confirmed") cues.push(t("待验证推断"));
  const trust = entry.trust || deriveTrustLevel(entry);
  if (trust === "human-reviewed") cues.push(t("已确认"));
  else if (trust === "ai-derived") cues.push(t("AI提炼·未确认"));
  if (entry.project) cues.push(entry.project);
  const mark = cues.length ? (isEn ? ` (${cues.join(" · ")})` : `（${cues.join(" · ")}）`) : "";
  return isEn ? `- ${label}${mark}: ${entry.text}` : `- ${label}${mark}：${entry.text}`;
}

// 派发时按任务文本挑相关记忆：只取有效条目（跳过 private: true）；重合词不足时宁可不注入，避免把无关记忆塞进每次 prompt。
export function pickMemories(entries = [], text = "", { limit = 5, maxChars = 1200 } = {}) {
  return pickMemoriesFromEntries(entries, text, { limit, maxChars, formatLine: memoryLine });
}

// 来源收成文末一行，避免每条都挂一串块号把语义稀释掉。
function sourceLinks(entries) {
  const out = [];
  for (const entry of entries) {
    for (const raw of entry.sources || []) {
      const link = (/^\[\[[^\]]+\]\]/.exec(String(raw)) || [])[0];
      if (link && !out.includes(link)) out.push(link);
    }
  }
  return out;
}

export function formatMemoryBlock(caveat, picked = []) {
  if (!picked.length) return "";
  const isEn = currentLanguage() === "en";
  const links = sourceLinks(picked);
  const tail = links.length ? (isEn ? `\n${t("来源")}: ${links.join(", ")}` : `\n${t("来源")}：${links.join("、")}`) : "";
  return `${t(caveat)}\n${picked.map(memoryLine).join("\n")}${tail}`;
}

export function memorySection(picked = []) {
  return formatMemoryBlock(MEMORY_CAVEAT, picked);
}
