// Pure whitespace-tokenized AND search matcher and snippet extractor shared by
// Project Task Board (status + time-axis modes) and sidebar search surfaces.
// L0 pure leaf: zero internal src/ imports, zero regex lookbehind.

/**
 * Split a raw search query into normalized lowercase whitespace-separated tokens.
 * @param {string} [raw]
 * @returns {string[]}
 */
export function tokenizeBoardQuery(raw = "") {
  return String(raw || "").trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/**
 * Return true when every token appears case-insensitively in `haystack`.
 * @param {string | readonly string[]} haystack
 * @param {readonly string[]} tokens
 * @returns {boolean}
 */
export function matchSearchTokens(haystack, tokens) {
  if (!Array.isArray(tokens) || !tokens.length) return true;
  const text = Array.isArray(haystack)
    ? haystack.filter(Boolean).join("\n").toLowerCase()
    : String(haystack || "").toLowerCase();
  if (!text) return false;
  for (let i = 0; i < tokens.length; i += 1) {
    if (!text.includes(tokens[i])) return false;
  }
  return true;
}

function cleanSnippetLine(raw = "") {
  return String(raw || "")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/\s+\^[A-Za-z0-9-]+\s*$/, "")
    .replace(/\s+/g, " ")
    .trim();
}

function clipAroundMatch(line, tokens, maxLen) {
  const chars = [...line];
  if (chars.length <= maxLen) return line;
  const lower = line.toLowerCase();
  let firstCodeUnit = -1;
  for (const tok of tokens) {
    const idx = lower.indexOf(tok);
    if (idx >= 0 && (firstCodeUnit < 0 || idx < firstCodeUnit)) firstCodeUnit = idx;
  }
  if (firstCodeUnit < 0) return `${chars.slice(0, Math.max(1, maxLen - 1)).join("").trimEnd()}…`;
  const charPos = [...line.slice(0, firstCodeUnit)].length;
  const lead = Math.floor(maxLen * 0.35);
  let start = Math.max(0, charPos - lead);
  let end = start + maxLen;
  if (end > chars.length) {
    end = chars.length;
    start = Math.max(0, end - maxLen);
  }
  const core = chars.slice(start, end).join("").trim();
  const prefix = start > 0 ? "…" : "";
  const suffix = end < chars.length ? "…" : "";
  return `${prefix}${core}${suffix}`;
}

/**
 * Extract the best matching snippet line centered around the earliest hit token.
 * @param {string | readonly string[]} lines
 * @param {readonly string[]} tokens
 * @param {number} [maxLen]
 * @returns {string}
 */
export function extractMatchSnippet(lines, tokens, maxLen = 96) {
  if (!Array.isArray(tokens) || !tokens.length) return "";
  const rawList = Array.isArray(lines) ? lines : String(lines || "").split(/\r?\n/);
  let bestLine = "";
  let bestScore = 0;
  for (const raw of rawList) {
    const cleaned = cleanSnippetLine(raw);
    if (!cleaned) continue;
    const lower = cleaned.toLowerCase();
    let score = 0;
    for (let i = 0; i < tokens.length; i += 1) {
      if (lower.includes(tokens[i])) score += 1;
    }
    if (score > bestScore) {
      bestScore = score;
      bestLine = cleaned;
      if (score === tokens.length) break;
    }
  }
  if (!bestLine) return "";
  const cap = Math.max(16, Number(maxLen) || 96);
  return clipAroundMatch(bestLine, tokens, cap);
}

/**
 * Collect searchable text fields from a board task, external session, /btw entry, or Dream memory.
 * @param {Record<string, any>} [item]
 * @returns {string[]}
 */
export function buildItemSearchHaystack(item = {}) {
  const out = [];
  const push = (v) => {
    const s = String(v || "").trim();
    if (s) out.push(s);
  };
  push(item?.title);
  push(item?.parentTitle);
  push(item?.pendingQuestion);
  push(item?.excerpt);
  push(item?.detail);
  push(item?.ask);
  push(item?.said);
  push(item?.text);
  push(item?.description);
  if (Array.isArray(item?.recordLines)) {
    for (const line of item.recordLines) push(line);
  }
  if (Array.isArray(item?.tags)) {
    for (const tg of item.tags) push(tg);
  }
  if (Array.isArray(item?.concepts)) {
    for (const c of item.concepts) push(c);
  }
  push(item?.projectName);
  push(item?.agent);
  push(item?.kw);
  push(item?.sourceLabel);
  push(item?.sourcePath);
  push(item?.sid);
  push(item?.day);
  return out;
}

/**
 * Match a single board/timeline item against tokenized search terms and return a snippet when hit.
 * @param {Record<string, any>} item
 * @param {readonly string[]} tokens
 * @param {{ maxSnippetLen?: number }} [opts]
 * @returns {{ matched: boolean, snippet: string }}
 */
export function matchBoardSearchItem(item, tokens, { maxSnippetLen = 96 } = {}) {
  if (!Array.isArray(tokens) || !tokens.length) return { matched: true, snippet: "" };
  const haystack = buildItemSearchHaystack(item);
  if (!matchSearchTokens(haystack, tokens)) return { matched: false, snippet: "" };
  const snippetPool = [
    item?.pendingQuestion,
    item?.excerpt,
    ...(Array.isArray(item?.recordLines) ? item.recordLines : []),
    item?.ask,
    item?.said,
    item?.description,
    item?.text,
    item?.detail,
    item?.title,
  ].filter(Boolean);
  return {
    matched: true,
    snippet: extractMatchSnippet(snippetPool, tokens, maxSnippetLen),
  };
}
