// Shared read-only Markdown outline & wikilink primitives.
// Pure functions only: zero dependency on Obsidian, DOM, or note writers.

export const LIST_RE = /^(\s*)(?:[-*+]|\d+[.)])\s+([^\r]*)\r?$/;
export const TASK_KWS = "TODOFORAI|TODO4AI|TODO2AI|TODOTOAI|TODO|DOING|LATER|NOW|PAUSED|TOREVIEW|HITLIMIT|NEEDOK|QUEUED|ERRORED|DELEGATED|WAITING|WAIT|SUSPENDED|IN-PROGRESS|DONE|CANCELED|CANCELLED|FAILED";
const WIKILINK_RE = /(?<!!)\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g;
// 与 WIKILINK_RE 相同，但包含 `![[...]]` 嵌入引用；上下文解析用，统计/归档仍按 WIKILINK_RE 排除镜像。
const EMBED_WIKILINK_RE = /!?\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/g;
const MIRROR_LINE_RE = new RegExp(`^\\s*(?:[-*+]|\\d+[.)])\\s+(?:\\[[^\\]]\\]\\s+)?(?:(?:${TASK_KWS})\\s+)?(!?\\[\\[([^\\]|#]+)#\\^([A-Za-z0-9-]+)(?:\\|([^\\]]+))?\\]\\])\\s*$`, "i");

export function parseMirrorRef(line) {
  const m = MIRROR_LINE_RE.exec(String(line || ""));
  if (!m) return null;
  return {
    raw: m[1],
    target: String(m[2] || "").trim(),
    blockId: String(m[3] || "").trim(),
    alias: String(m[4] || "").trim(),
  };
}

export function width(line) {
  let w = 0;
  for (const c of (/^\s*/.exec(line) || [""])[0]) w += c === "\t" ? 4 : 1;
  return w;
}

export function fencedLines(lines) {
  const out = new Set();
  let fence = "";
  let size = 0;
  for (let n = 0; n < lines.length; n++) {
    const m = /^\s*(`{3,}|~{3,})([^\r]*)\r?$/.exec(lines[n]);
    if (fence || m) out.add(n);
    if (m && !fence) {
      fence = m[1][0];
      size = m[1].length;
    } else if (m && m[1][0] === fence && m[1].length >= size && !m[2].trim()) {
      fence = "";
    }
  }
  return out;
}

/** Replace inline backtick code spans with spaces (preserving string length) so comment scans ignore literal tokens inside code. */
export function stripInlineCodeSpans(line) {
  const s = String(line || "");
  if (!s.includes("`")) return s;
  const out = [...s];
  let i = 0;
  while (i < out.length) {
    if (out[i] !== "`") { i++; continue; }
    let n = 1;
    while (i + n < out.length && out[i + n] === "`") n++;
    let close = -1;
    let j = i + n;
    while (j < out.length) {
      if (out[j] === "`") {
        let m = 1;
        while (j + m < out.length && out[j + m] === "`") m++;
        if (m === n) { close = j + m; break; }
        j += m;
      } else {
        j++;
      }
    }
    if (close > 0) {
      for (let k = i; k < close; k++) out[k] = " ";
      i = close;
    } else {
      i += n;
    }
  }
  return out.join("");
}

/** Collect line indices inside fenced code blocks or `<!-- -->` / `%% %%` comments. */
export function ignoredMarkdownLines(lines, bodyStart = 0) {
  const ignored = new Set();
  let fence = "";
  let size = 0;
  let close = "";
  for (let at = Math.max(0, bodyStart); at < lines.length; at++) {
    const line = String(lines[at] || "");
    if (!close) {
      const m = /^\s*(`{3,}|~{3,})([^\r]*)\r?$/.exec(line);
      if (fence || m) {
        ignored.add(at);
        if (m && !fence) {
          fence = m[1][0];
          size = m[1].length;
        } else if (m && m[1][0] === fence && m[1].length >= size && !m[2].trim()) {
          fence = "";
        }
        continue;
      }
    }
    if (close) ignored.add(at);
    const stripped = stripInlineCodeSpans(line);
    for (const match of stripped.matchAll(/<!--|-->|%%/g)) {
      const token = match[0];
      let bs = 0;
      for (let k = match.index - 1; k >= 0 && stripped[k] === "\\"; k--) bs++;
      if (bs % 2 === 1) continue;
      if (close) {
        if (token === close) close = "";
      } else if (token === "<!--" || token === "%%") {
        close = token === "<!--" ? "-->" : "%%";
      }
    }
  }
  return ignored;
}

/** Collect 4-space/tab indented code block line indices outside list containers. */
export function indentedCodeBlockLines(lines, bodyStart = 0, ignored = null) {
  const out = new Set();
  let inList = false;
  let listBaseIndent = -1;
  let prevBlank = true;
  let inIndented = false;
  for (let at = Math.max(0, bodyStart); at < lines.length; at++) {
    if (ignored?.has(at)) {
      prevBlank = false;
      inIndented = false;
      continue;
    }
    const line = String(lines[at] || "");
    if (!line.trim()) {
      prevBlank = true;
      continue;
    }
    const w = width(line);
    if (inIndented) {
      if (w >= 4) {
        out.add(at);
        prevBlank = false;
        continue;
      }
      inIndented = false;
    }
    if (LIST_RE.test(line)) {
      if (!inList && prevBlank && w >= 4) {
        inIndented = true;
        out.add(at);
        prevBlank = false;
        continue;
      }
      inList = true;
      listBaseIndent = listBaseIndent < 0 ? w : Math.min(listBaseIndent, w);
      prevBlank = false;
      continue;
    }
    if (w >= 4 && prevBlank && (!inList || w < listBaseIndent)) {
      inIndented = true;
      inList = false;
      listBaseIndent = -1;
      out.add(at);
      prevBlank = false;
      continue;
    }
    if (w < 4 && !/^\s*>/.test(line) && (prevBlank || !inList)) {
      inList = false;
      listBaseIndent = -1;
    }
    prevBlank = false;
  }
  return out;
}

const YAML_KEY_LINE_RE = /^(?:["'][^"'\n]+["']|[^\s:#\-?*!&|>%@`[\]{},][^\n:]*?)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
const MD_NON_YAML_LINE_RE = /^(?:<!--|`{3,}|~{3,}|>(?:\s|$)|[*+]\s|\d+[.)]\s)/;

function isValidFrontmatterBody(bodyLines, { requireKey = false } = {}) {
  let hasKey = false;
  let openKey = false;
  let sawComment = false;
  for (const rawLine of bodyLines) {
    const line = String(rawLine ?? "").replace(/\r$/, "");
    if (!line.trim()) continue;
    if (/^\s/.test(line)) {
      if (!hasKey) return false;
      continue;
    }
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) {
      if (/^#{2,6}\s/.test(trimmed)) return false;
      sawComment = true;
      continue;
    }
    if (MD_NON_YAML_LINE_RE.test(line)) return false;
    const m = YAML_KEY_LINE_RE.exec(line);
    if (m) {
      hasKey = true;
      const val = String(m[1] ?? "").trim();
      openKey = !val || /^[|>][+-]?\d*$/.test(val);
      continue;
    }
    if (/^-(?:\s|$)/.test(line)) {
      if (!openKey) return false;
      continue;
    }
    if (!hasKey) return false;
    openKey = false;
  }
  if (requireKey) return hasKey;
  return hasKey || !sawComment;
}

export function frontmatterEnd(lines, { requireClosed = false, requireKey = false } = {}) {
  if (!Array.isArray(lines) || String(lines[0] ?? "").replace(/^\uFEFF/, "").trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() !== "---") continue;
    if (!isValidFrontmatterBody(lines.slice(1, i), { requireKey })) return 0;
    return i + 1;
  }
  if (requireClosed) return 0;
  return isValidFrontmatterBody(lines.slice(1), { requireKey }) ? lines.length : 0;
}

/** Unquote a single- or double-quoted YAML scalar string. */
export function unYamlStr(value) {
  const text = String(value ?? "").trim();
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) {
    try { return JSON.parse(text); }
    catch { return text.slice(1, -1).replace(/\\(["\\])/g, "$1"); }
  }
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) {
    return text.slice(1, -1).replace(/''/g, "'");
  }
  return text;
}

/** Quote a value as a double-quoted YAML scalar string. */
export function yamlStr(value) {
  return JSON.stringify(String(value ?? "")).replace(/[\u007f-\u009f\u2028\u2029\ufffe\uffff]/g,
    (ch) => `\\u${ch.charCodeAt(0).toString(16).padStart(4, "0")}`);
}

/** Decode a URI component, returning the original string on malformed percent sequences. */
export function safeDecodeUri(raw) {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

export const BLOCK_ID_RE = /\s+\^([A-Za-z0-9-]+)\s*$/;
export function blockIdOf(line) {
  const m = BLOCK_ID_RE.exec(String(line || ""));
  return m ? m[1] : "";
}
export function stripBlockId(s) {
  return String(s || "").replace(BLOCK_ID_RE, "").trimEnd();
}

export const PIN_MARKER = "<!-- ad-pin -->";
export const PIN_MARKER_RE = /(?:^|[ \t]+)<!--\s*ad-pin\s*-->/i;
export const PIN_MARKER_STRIP_RE = /[ \t]*<!--\s*ad-pin\s*-->[ \t]*/gi;
export function hasPinMarker(line) { return PIN_MARKER_RE.test(String(line || "")); }
export function stripPinMarker(line) {
  return String(line || "").replace(PIN_MARKER_STRIP_RE, " ").replace(/[ \t]+(\^[A-Za-z0-9-]+\s*)$/, " $1").trimEnd();
}
export function togglePinMarker(line) {
  const s = String(line || "");
  if (hasPinMarker(s)) return stripPinMarker(s);
  const m = BLOCK_ID_RE.exec(s);
  return m ? `${s.slice(0, m.index).trimEnd()} ${PIN_MARKER} ^${m[1]}` : `${s.trimEnd()} ${PIN_MARKER}`;
}

export const RECORD_PROVENANCE_RE = /[ \t]+<!-- ad-(?:(?:turn|summary(?:-pending)?):[A-Za-z0-9_-]+:\d+|clock:[a-f0-9]+|(?:cont|btw):[A-Za-z0-9_-]+:[a-f0-9]+) -->/g;
export const RECORD_PROVENANCE_LINE_RE = /[ \t]+<!-- ad-(?:(?:turn|summary(?:-pending)?):[A-Za-z0-9_-]+:\d+|clock:[a-f0-9]+|(?:cont|btw):[A-Za-z0-9_-]+:[a-f0-9]+) -->[ \t]*\r?$/;
export const RECORD_PROVENANCE_TEST_RE = /[ \t]+<!-- ad-(?:(?:turn|summary(?:-pending)?):[A-Za-z0-9_-]+:\d+|clock:[a-f0-9]+|(?:cont|btw):[A-Za-z0-9_-]+:[a-f0-9]+) -->/;
export const HIDDEN_AD_COMMENT_RE = /[ \t]+<!-- ad-(?:(?:turn|summary(?:-pending)?):[A-Za-z0-9_-]+:\d+|clock:[a-f0-9]+|(?:cont|btw):[A-Za-z0-9_-]+:[a-f0-9]+|pin) -->/g;

export const LAYOUT_MARKER_TOKEN_RE = /(<!-- agent-deck:(?:layout:(?:start|end)|section:(?:done|active|todo|notes):(?:heading|plain|end)) -->)/g;
export const LAYOUT_MARKER_EXACT_RE = /^<!-- agent-deck:(?:layout:(?:start|end)|section:(?:done|active|todo|notes):(?:heading|plain|end)) -->$/;
export const LAYOUT_MARKER_LOOSE_RE = /^\s*<!--\s*agent-deck:(?:layout|section):[^>]+-->\s*$/i;
export const JOURNAL_PROJECT_MARKER = "<!-- ad-journal-project -->";
export const JOURNAL_PROJECT_HEADING_RE = new RegExp(`^(### .+?) ${JOURNAL_PROJECT_MARKER}[ \\t]*$`);
export const CONT_REF_MARKER_RE = /<!-- ad-cont:([A-Za-z0-9_-]+):[a-f0-9]+ -->/;
const CONT_REF_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s+📎.*?\[\[[^|\]]+#\^([\w-]+)(?:\|[^\]]*)?\]\].*?<!-- ad-cont:([a-z0-9]+):[a-f0-9]+ -->\s*$/u;
export function hasCrossDayRefMarker(line) { return CONT_REF_MARKER_RE.test(String(line || "")); }
export function parseCrossDayRefLine(line) {
  const s = String(line || "");
  if (!s.includes("ad-cont:")) return null;
  const m = CONT_REF_LINE_RE.exec(s);
  return m ? { block: m[1], key: m[2] } : null;
}

/** Split raw Markdown text into normalized frontmatter and body line slices without altering original content. */
export function sliceFrontmatter(raw) {
  const text = String(raw ?? "").replace(/\r\n/g, "\n");
  const lines = text.split("\n");
  if (lines[0]?.trim() !== "---") return { text, lines, fmLines: null, bodyLines: lines, end: -1 };
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return { text, lines, fmLines: null, bodyLines: lines, end: -1 };
  return { text, lines, fmLines: lines.slice(1, end), bodyLines: lines.slice(end + 1), end };
}

/** Parse a scalar or inline/YAML array value into trimmed unquoted strings. */
export function parseYamlListValue(raw) {
  if (Array.isArray(raw)) return raw.map((x) => unYamlStr(x).trim()).filter(Boolean);
  const s = String(raw || "").trim();
  if (!s) return [];
  if (s.startsWith("[") && s.endsWith("]")) {
    return s.slice(1, -1).split(/[,，]/).map((x) => unYamlStr(x).trim()).filter(Boolean);
  }
  return s.split(/[,，]/).map((x) => unYamlStr(x).trim()).filter(Boolean);
}

/** Parse YAML frontmatter key/value pairs from normalized lines into `{ fmEnd, meta }`. */
export function parseFrontmatterBlock(lines = []) {
  const fmEnd = frontmatterEnd(lines);
  if (fmEnd <= 1 || lines[fmEnd - 1]?.trim() !== "---") {
    return { fmEnd: 0, meta: {} };
  }
  const meta = {};
  let activeKey = "";
  for (const rawLine of lines.slice(1, fmEnd - 1)) {
    const line = String(rawLine || "").replace(/\r$/, "");
    const m = /^([A-Za-z_][\w-]*):(?:\s*(.*))?$/.exec(line);
    if (m) {
      const key = m[1].toLowerCase();
      const val = String(m[2] ?? "").trim();
      if (val) {
        activeKey = "";
        meta[key] = val.startsWith("[") && val.endsWith("]") ? parseYamlListValue(val) : unYamlStr(val);
      } else {
        activeKey = key;
        meta[key] = [];
      }
      continue;
    }
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item && activeKey && Array.isArray(meta[activeKey])) {
      const v = unYamlStr(item[1]).trim();
      if (v) meta[activeKey].push(v);
    }
  }
  return { fmEnd, meta };
}

export function ownersOf(lines, fenced = null) {
  const out = new Int32Array(lines.length).fill(-1);
  const stack = [];
  for (let i = 0; i < lines.length; i++) {
    if (fenced?.has(i) || !lines[i].trim()) continue;
    const w = width(lines[i]);
    while (stack.length && stack[stack.length - 1][0] >= w) stack.pop();
    if (stack.length) out[i] = stack[stack.length - 1][1];
    if (LIST_RE.test(lines[i])) stack.push([w, i]);
  }
  return out;
}

export function markOwner(lines, i) {
  const ind = width(lines[i]);
  for (let j = i - 1; j >= 0; j--) {
    if (lines[j].trim() && LIST_RE.test(lines[j]) && width(lines[j]) < ind) return j;
  }
  return -1;
}

export function subtreeEnd(lines, startLine, maxEnd = lines.length) {
  const indent = width(lines[startLine] || "");
  let end = startLine + 1;
  const limit = Math.min(maxEnd, lines.length);
  while (end < limit && (!lines[end].trim() || width(lines[end]) > indent)) end++;
  return end;
}

/** Last inclusive non-blank line index belonging to the subtree rooted at `startLine`. */
export function subtreeLastLine(lines, startLine, maxEnd = lines.length - 1) {
  const indent = width(lines[startLine] || "");
  const limit = Math.min(maxEnd, lines.length - 1);
  let last = startLine;
  for (let i = startLine + 1; i <= limit; i++) {
    if (!lines[i].trim()) continue;
    if (width(lines[i]) <= indent) break;
    last = i;
  }
  return last;
}

// 从最外层到直接母项，保留母项正文与续行，不带兄弟分支。
export function ancestorLines(lines, at, fenced = fencedLines(lines)) {
  if (at < 0 || at >= lines.length) return [];
  const stack = [];
  for (let i = 0; i <= at; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const w = width(line);
    while (stack.length && stack.at(-1).width >= w) stack.pop();
    if (i === at) break;
    if (!fenced.has(i) && LIST_RE.test(line)) stack.push({ width: w, body: [line] });
    else if (stack.length) stack.at(-1).body.push(line);
  }
  return stack.flatMap((item) => item.body);
}

export function extractWikilinkRefs(lines = [], { embeds = false } = {}) {
  const refs = [];
  const seen = new Set();
  const re = embeds ? EMBED_WIKILINK_RE : WIKILINK_RE;
  // 多行块文本按行展开；代码块内的示例链接不算上下文引用。
  const flat = lines.flatMap((line) => String(line ?? "").split(/\r?\n/));
  const fenced = fencedLines(flat);
  for (let i = 0; i < flat.length; i++) {
    if (fenced.has(i)) continue;
    const line = flat[i].replace(/`[^`]*`/g, "");
    for (const m of line.matchAll(re)) {
      const target = String(m[1] || "").trim();
      if (!target) continue;
      const subpath = String(m[2] || "").trim();
      const alias = String(m[3] || "").trim();
      const key = `${target}#${subpath}`;
      if (seen.has(key)) continue;
      seen.add(key);
      refs.push({ target, subpath, alias });
    }
  }
  return refs;
}

const CHECKBOX_PREFIX_RE = /^[ \t]*(?:[-*+]|\d+[.)])[ \t]*(?:\[.\][ \t]+)?/;

/** Resolve the list item line index owning `line` (or -1 if blank or non-list). */
export function itemLineFor(lines, line) {
  if (!Array.isArray(lines) || line < 0 || line >= lines.length) return -1;
  const first = lines[line];
  if (!first || !first.trim()) return -1;
  if (LIST_RE.test(first)) return line;
  const w = width(first);
  if (w === 0) return -1;
  for (let i = line - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l || !l.trim()) continue;
    if (LIST_RE.test(l) && width(l) < w) return i;
    if (width(l) === 0 && !LIST_RE.test(l)) return -1;
  }
  return -1;
}

/** Find the direct parent list item of `item`, or -1 if already top-level. */
export function parentItem(lines, item) {
  if (!Array.isArray(lines) || item < 0 || item >= lines.length) return -1;
  const w = width(lines[item]);
  if (w === 0) return -1;
  for (let i = item - 1; i >= 0; i--) {
    const l = lines[i];
    if (!l || !l.trim() || width(l) >= w) continue;
    if (LIST_RE.test(l)) return i;
    if (width(l) === 0 || /^\s*#{1,6}\s/.test(l)) return -1;
  }
  return -1;
}

/** Character range [from, to] of a list item's text content, excluding trailing ^blockId. */
export function contentSpan(line) {
  const s = String(line || "");
  const m = CHECKBOX_PREFIX_RE.exec(s);
  const from = m ? m[0].length : 0;
  return { from, to: Math.max(from, s.replace(/\s+\^[\w-]+\s*$/, "").replace(/\s+$/, "").length) };
}

/** Inclusive { start, end } list block span covering fromLine..toLine, or null if not in a list. */
export function blockLinesForRange(lines, fromLine, toLine = fromLine) {
  const start = itemLineFor(lines, fromLine);
  if (start < 0) return null;
  let end = subtreeEnd(lines, start) - 1;
  if (toLine > end) {
    const last = itemLineFor(lines, toLine);
    end = Math.max(end, toLine, last >= 0 ? subtreeEnd(lines, last) - 1 : toLine);
  }
  return { start, end };
}

/** Build a Group rows transformation: indent covered blocks by one level under a new empty parent bullet. */
export function groupRowsEdit(lines, ranges = [], indentUnit = "\t") {
  const bounds = [];
  for (const r of ranges) {
    const b = blockLinesForRange(lines, r.fromLine, r.toLine);
    if (b) bounds.push(b);
  }
  if (!bounds.length) return null;
  const startLine = Math.min(...bounds.map((b) => b.start));
  const endLine = Math.max(...bounds.map((b) => b.end));
  const slice = lines.slice(startLine, endLine + 1);
  let baseLine = null;
  for (const l of slice) {
    if (l.trim() && (baseLine === null || width(l) < width(baseLine))) baseLine = l;
  }
  if (baseLine === null) return null;
  const baseIndent = (/^[ \t]*/.exec(baseLine) || [""])[0];
  const head = `${baseIndent}- `;
  const body = slice.map((l) => (l.trim() ? indentUnit + l : l)).join("\n");
  return {
    startLine,
    endLine,
    insertText: `${head}\n${body}`,
    cursorOffset: head.length,
  };
}

/** Collect unique root list item line indices covered by one or more selection ranges. */
export function collectSelectedRootLines(lines, ranges = [], { fenced = null, skipLine = null } = {}) {
  const fenceSet = fenced || fencedLines(lines);
  const picked = new Set();
  for (const r of ranges) {
    const fromLine = Math.max(0, r.fromLine);
    const toLine = Math.min(lines.length - 1, Math.max(fromLine, r.toLine));
    const items = [];
    for (let i = fromLine; i <= toLine; i++) {
      if (fenceSet.has(i) || !lines[i]?.trim()) continue;
      if (skipLine && skipLine(lines[i], i)) continue;
      const it = itemLineFor(lines, i);
      if (it < 0 || fenceSet.has(it)) continue;
      if (skipLine && skipLine(lines[it], it)) continue;
      if (it === i || i === fromLine) items.push(it);
    }
    if (!items.length) continue;
    const minW = Math.min(...items.map((l) => width(lines[l])));
    for (let l of items) {
      while (width(lines[l]) > minW) {
        const p = parentItem(lines, l);
        if (p < 0) break;
        l = p;
      }
      if (width(lines[l]) === minW) picked.add(l);
    }
  }
  return [...picked].sort((a, b) => a - b);
}
