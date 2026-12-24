// Canonical note grammar, line cleaning, YAML frontmatter/OKF mapping, heading navigation,
// and AI-generated log / generated-file filtering.
// Pure Node leaf module: zero Obsidian / Electron / i18n dependencies.

import { DEFAULT_PATHS, legacyDataPaths, resolveDataPaths, managedDataPaths, isDemoFile } from "../memory-store.js";
import {
  BLOCK_ID_RE,
  LAYOUT_MARKER_LOOSE_RE,
  LIST_RE,
  PIN_MARKER_STRIP_RE,
  RECORD_PROVENANCE_RE,
  TASK_KWS,
  fencedLines,
  frontmatterEnd,
  parseFrontmatterBlock,
  parseYamlListValue,
  unYamlStr,
  width,
} from "../core/outline.js";

/** Normalize a Vault-relative POSIX path without leading or trailing slashes. */
export function normalizeRelPath(p) {
  return String(p || "").trim().replace(/\\/g, "/").replace(/\/+/g, "/").replace(/^\/+|\/+$/g, "");
}

export { TASK_KWS, unYamlStr };
export const TASK_KW_STRIP_RE = new RegExp(`^(?:${TASK_KWS})(?=\\s|$)\\s*`, "i");
export const BLOCK_ID_SUFFIX_RE = BLOCK_ID_RE;
const PROVENANCE_RE = RECORD_PROVENANCE_RE;
export const PIN_MARKER_RE = PIN_MARKER_STRIP_RE;
export const INTERNAL_BLOCK_ID_RE = /^(?:ad-[a-z0-9-]+|(?:agy|claude|codex|dsh|wb|oc|qoder|cursor|trae|grokbot|ta|t3code|cindy|orca|muse|kimi|doubao|gemini|chatcut|hermes|minimax|qwenwork)-(?:[a-z][a-z0-9]{0,15}-){0,2}[a-z0-9]{10}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/i;

const AI_AUTO_TASK_RE = new RegExp(
  `^\\s*(?:[-*+]|\\d+[.)])\\s+(?:\\[[^\\]]\\]\\s+)?(?:(?:${TASK_KWS})\\s+)?(?:\\*{0,2}\\d{1,2}[:：]\\d{2}(?:\\s*[-–~～到至]\\s*\\d{1,2}[:：]\\d{2})?\\*{0,2}\\s+)?🤖(?=\\s|$)`,
  "i",
);
const AI_RECORD_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:(?:💬|📋|⏱)\s|(?:第\s*\d+\s*轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:]|⏳\s*(?:第\s*\d+\s*轮|Round\s+\d+))/i;
const AI_LINK_RE = /^\s*(?:[-*+]|\d+[.)])\s+🔗\s+(?:(?:子代理|side chat)\b|\[(?:Antigravity|Claude(?:\s+Code)?|Codex|DSH|DeepSeek(?:\s+Harness)?|WorkBuddy|OpenCode|Qoder|Cursor|Trae|Hermes(?:\s+Agent)?|MiniMax(?:\s+Code)?|Gemini(?:\s+CLI)?|Kimi(?:\s+Code)?|Grok(?:\s*Bot)?|TeleAgent|T3(?:\s*Code)?|Cindy|Orca|Muse|ChatCut|Doubao|豆包工作|千问办公)[^\]]*\]\()/i;
const AI_QUESTION_RE = /^\s*(?:[-*+]|\d+[.)])\s+❓(?=\s|$)/;
const AI_QUESTION_SIGNAL_RE = /(?:(?:第\s*\d+\s*轮|Round\s+\d+)[：:]|\^ad-q-[a-z0-9-]+|<!--\s*ad-turn:)/i;
const USER_ANSWER_RE = /^\s*(?:[-*+]|\d+[.)])\s+✍️/;
const PROVENANCE_LINE_RE = /<!--\s*ad-(?:turn|summary(?:-pending)?|clock|cont|btw):[^>]+-->/i;
const LAYOUT_MARKER_RE = LAYOUT_MARKER_LOOSE_RE;
const CONVERSATION_EXPORT_RE = /^<!--\s*agent-deck-conversation\b/i;
const GENERATED_FM_TYPE_RE = /^type:\s*["']?(?:派发载荷|dispatch-payload)["']?\s*$/i;
const GENERATED_FM_BY_RE = /^generated_by:\s*["']?agent-deck["']?\s*$/i;

const OKF_SUMMARY_KEYS = ["type", "description", "def", "domain", "category", "father", "status", "verified", "stale_after"];

export function isInternalTaskBlockId(id) {
  return INTERNAL_BLOCK_ID_RE.test(String(id || "").trim());
}

function isLayoutMarkerLine(line) {
  return LAYOUT_MARKER_RE.test(String(line || ""));
}

export function cleanUserNoteLine(line, { inFence = false } = {}) {
  if (inFence) return String(line ?? "");
  const raw = String(line ?? "");
  if (isLayoutMarkerLine(raw)) return "";
  let out = raw.replace(PROVENANCE_RE, "").replace(PIN_MARKER_RE, " ");
  const m = BLOCK_ID_SUFFIX_RE.exec(out);
  if (m && isInternalTaskBlockId(m[1])) out = out.replace(BLOCK_ID_SUFFIX_RE, "");
  return out.replace(/%%[^%]*?%%/g, "").replace(/[ \t]+$/, "");
}

export function cleanUserNoteLines(lines, fenced = fencedLines(lines)) {
  return (lines || []).map((line, idx) => cleanUserNoteLine(line, { inFence: fenced.has(idx) }));
}

export function parseListValue(raw) {
  return parseYamlListValue(raw);
}

export function parseFrontmatter(lines = []) {
  return parseFrontmatterBlock(lines);
}

export function extractOkfSummaryParts(source, {
  keys = OKF_SUMMARY_KEYS,
  maxKeys = 9,
  maxValLen = 0,
} = {}) {
  if (!source || typeof source !== "object") return [];
  const str = (v) => (Array.isArray(v) ? String(v[0] ?? "").trim() : String(v ?? "").trim());
  const parts = [];
  const used = new Set();

  for (const key of keys) {
    if (parts.length >= maxKeys) break;
    if (key === "def" && used.has("description")) continue;
    if (key === "description" && used.has("def")) continue;
    if (key === "category" && used.has("domain")) continue;
    if (key === "domain" && used.has("category")) continue;

    let rawVal = "";
    if (key === "status") rawVal = str(source.status) || str(source.state);
    else if (key === "verified") {
      const isV = source.verified === true || str(source.verified).toLowerCase() === "true" || Boolean(str(source.verified_by));
      rawVal = isV ? "true" : "";
    } else {
      rawVal = str(source[key]);
    }
    if (!rawVal || rawVal === "[]" || rawVal === "{}") continue;
    used.add(key);
    const val = maxValLen > 0 && rawVal.length > maxValLen ? `${rawVal.slice(0, maxValLen - 1)}…` : rawVal;
    parts.push(`${key}: ${val}`);
  }
  return parts;
}

export function findHeadingRange(lines = [], headingName = "", {
  fenced = fencedLines(lines),
  caseInsensitive = true,
} = {}) {
  const rawWant = String(headingName || "").trim();
  if (!rawWant) return null;
  const want = caseInsensitive ? rawWant.toLowerCase() : rawWant;
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const hm = /^(#{1,6})\s+(.+?)\s*#*$/.exec(lines[i]);
    if (!hm) continue;
    const title = hm[2].trim();
    const cmp = caseInsensitive ? title.toLowerCase() : title;
    if (cmp !== want) continue;
    const level = hm[1].length;
    let end = i + 1;
    while (end < lines.length) {
      if (!fenced.has(end)) {
        const next = /^(#{1,6})\s+/.exec(lines[end]);
        if (next && next[1].length <= level) break;
      }
      end++;
    }
    return { start: i, end, level, title };
  }
  return null;
}

export function collectRemainingHeadings(lines = [], {
  fromIdx = 0,
  endIdx = lines.length,
  maxLevel = 4,
  maxItems = 6,
  fenced = fencedLines(lines),
  skipLines = null,
} = {}) {
  const cap = Math.min(endIdx, lines.length);
  if (fromIdx >= cap) return [];
  const headingRe = new RegExp(`^(#{1,${Math.max(1, Math.min(6, maxLevel))}})\\s+(.+?)\\s*#*$`);
  const items = [];
  for (let i = Math.max(0, fromIdx); i < cap; i++) {
    if (fenced.has(i) || skipLines?.has(i)) continue;
    const hm = headingRe.exec(lines[i]);
    if (!hm) continue;
    const title = hm[2].trim();
    if (!title) continue;
    items.push({ level: hm[1].length, hashes: hm[1], title, line: i + 1 });
    if (items.length >= maxItems) break;
  }
  return items;
}

/**
 * @param {{ dataDir?: string, memoryDir?: string, sharedDir?: string, dreamPath?: string, doneArchivePath?: string, retainedDataFiles?: string[], dataMigration?: any }} [opts]
 */
export function buildGeneratedMatchers({
  dataDir, memoryDir, sharedDir, dreamPath, doneArchivePath, retainedDataFiles = [], dataMigration,
} = {}) {
  const normLow = (p) => normalizeRelPath(p).toLowerCase();
  const defaults = resolveDataPaths({ dataDir });
  const paths = resolveDataPaths({ dataDir, dream: { dir: memoryDir, path: dreamPath, share: { dir: sharedDir } }, doneArchivePath });
  const root = normLow(paths.root);
  const roots = [...new Set([normLow(DEFAULT_PATHS.root), root])];
  const memRel = normLow(paths.memoryDir), sharedRel = normLow(paths.sharedDir);
  const dreamRel = normLow(paths.overview), doneRel = normLow(paths.doneArchive);
  const managed = [DEFAULT_PATHS, defaults].map(managedDataPaths);
  const dirPrefixes = [...new Set([...managed.flatMap(m => m.dirs), memRel, sharedRel].map(dir => normLow(dir) + "/"))];
  const retained = Array.isArray(retainedDataFiles) ? retainedDataFiles.map(normLow) : [];
  if (dataMigration?.from && dataMigration.to && Array.isArray(dataMigration.files)) {
    const prefix = normLow(dataMigration.from) + "/";
    for (const path of dataMigration.files.map(normLow)) {
      if (path.startsWith(prefix)) retained.push(normLow(dataMigration.to) + "/" + path.slice(prefix.length));
    }
  }
  const exactPaths = new Set([...retained, ...managed.flatMap(m => m.files), dreamRel, doneRel, paths.memoryHealth, paths.memoryBase].map(normLow));

  return {
    roots,
    dataDir: paths.root,
    memRel,
    memoryDirPrefix: `${memRel}/`,
    dreamPathExact: dreamRel,
    dirPrefixes,
    exactPaths,
    key: `${root}|${sharedRel}|${memRel}|${dreamRel}|${doneRel}` + JSON.stringify(retained),
  };
}

export function isGeneratedVaultFile(relPath, raw = "", matchers = buildGeneratedMatchers()) {
  const lowPath = normalizeRelPath(relPath).toLowerCase();
  if (!lowPath) return { isGenerated: false, isMemoryStore: false };

  const inMemoryDir = lowPath.startsWith(matchers.memoryDirPrefix) || lowPath.startsWith(DEFAULT_PATHS.memoryDir.toLowerCase() + "/");
  const isMemoryDoc = inMemoryDir || lowPath === matchers.dreamPathExact || lowPath === DEFAULT_PATHS.overview.toLowerCase();
  if (isMemoryDoc) return { isGenerated: true, isMemoryStore: true };

  if (
    matchers.dirPrefixes.some((p) => lowPath.startsWith(p))
    || matchers.exactPaths.has(lowPath)
    || matchers.roots.some(r => lowPath.startsWith(r + "/") && isDemoFile(lowPath.slice(r.length + 1)))
  ) {
    return { isGenerated: true, isMemoryStore: false };
  }

  if (raw) {
    const lines = String(raw).replace(/\r\n/g, "\n").split("\n");
    const firstNonEmpty = lines.find((l) => l.trim());
    if (firstNonEmpty && CONVERSATION_EXPORT_RE.test(firstNonEmpty.trim())) {
      return { isGenerated: true, isMemoryStore: false };
    }
    const fmEnd = frontmatterEnd(lines);
    if (fmEnd > 1 && lines[fmEnd - 1]?.trim() === "---") {
      for (let i = 1; i < fmEnd - 1; i++) {
        const trimmed = lines[i].trim();
        if (GENERATED_FM_TYPE_RE.test(trimmed) || GENERATED_FM_BY_RE.test(trimmed)) {
          return { isGenerated: true, isMemoryStore: false };
        }
      }
    }
  }

  return { isGenerated: false, isMemoryStore: false };
}

const HANDOFF_HEADER_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:🔁\s*)?(?:\*\*|__)?(?:🔁\s*)?(?:交接|Handoff)(?:\*\*|__)?(?:\s*[：:]|$)/i;
const HANDOFF_FIELD_RE = /^\s*(?:[-*+]|\d+[.)])\s+(?:(?:📦|✅|🧪|⏭️?|📁|📌)\s*)?(?:\*\*|__)?(?:(?:📦\s*)?(?:产物|Artifacts?|Deliverables?)|(?:✅\s*)?(?:已完成|Done)|(?:🧪\s*)?(?:验证|Verified|Checks?)|(?:⏭️?\s*)?(?:待办|Next|Todo)|(?:📁\s*)?(?:工作目录|CWD)|(?:📌\s*)?(?:版本|Branch|Commit|Version))(?:\*\*|__)?\s*[：:]/i;
const OUTPUT_LINE_RE = /^\s*(?:[-*+]|\d+[.)])\s+(📄|📝)\s+\[\[([^\]|\n]+)/;

export function outputLinkKind(target, dataDir) {
  const low = normalizeRelPath(String(target || "").split("#")[0]).toLowerCase();
  const current = resolveDataPaths({ dataDir });
  for (const paths of [DEFAULT_PATHS, current, legacyDataPaths(DEFAULT_PATHS.root), legacyDataPaths(current.root)]) {
    for (const field of ["answersDir", "draftsDir", "conversationsDir"]) {
      if (low.startsWith(paths[field].toLowerCase() + "/")) return field;
    }
  }
  return "";
}

function outputLineKind(line, dataDir) {
  const match = OUTPUT_LINE_RE.exec(line);
  if (!match) return "";
  const kind = outputLinkKind(match[2], dataDir);
  return match[1] === "📄" || kind === "draftsDir" ? kind : "";
}

export function isHandoffHeaderLine(line) {
  return HANDOFF_HEADER_RE.test(String(line || ""));
}

export function isHandoffFieldLine(line) {
  return HANDOFF_FIELD_RE.test(String(line || ""));
}

export function isAnswerArchiveLine(line, dataDir) {
  if (outputLineKind(line, dataDir) === "answersDir") return true;
  const s = String(line || "");
  for (const m of s.matchAll(/📄\s+\[\[([^\]|\n]+)/g)) {
    if (outputLinkKind(m[1], dataDir) === "answersDir") return true;
  }
  return false;
}

export function isHandoffLine(line) {
  return isHandoffHeaderLine(line) || isHandoffFieldLine(line);
}

/**
 * Return 0-based line indices belonging to AI auto-generated logs/subtrees or layout comments.
 * @param {string[]} [lines]
 * @param {{ startLine?: number, keepHandoff?: boolean, dataDir?: string }} [opts]
 */
export function aiGeneratedLineIndices(lines = [], { startLine = 0, keepHandoff = false, dataDir } = {}) {
  const skipped = new Set();
  if (!Array.isArray(lines) || !lines.length) return skipped;

  const fenced = fencedLines(lines);
  const stack = [];
  let fenceOwner = "";

  for (let i = Math.max(0, startLine); i < lines.length; i++) {
    const line = lines[i] ?? "";
    const inFence = fenced.has(i);
    if (inFence) {
      const prevFence = i > 0 && fenced.has(i - 1);
      if (!prevFence) {
        const w = width(line);
        if (w === 0) {
          stack.length = 0;
          fenceOwner = "user";
        } else {
          const owner = [...stack].reverse().find((item) => item.indent < w);
          fenceOwner = owner?.kind || "user";
        }
      }
      if (fenceOwner === "ai") skipped.add(i);
      continue;
    }
    fenceOwner = "";

    if (!line.trim()) continue;
    if (isLayoutMarkerLine(line)) {
      skipped.add(i);
      continue;
    }

    const w = width(line);
    if (LIST_RE.test(line)) {
      while (stack.length && stack[stack.length - 1].indent >= w) stack.pop();
      const parent = stack[stack.length - 1];
      const isUserAnswer = USER_ANSWER_RE.test(line);
      const output = outputLineKind(line, dataDir);
      const isHandoff = keepHandoff && (isHandoffLine(line) || output === "answersDir");
      const isAiQuestion = AI_QUESTION_RE.test(line) && (parent?.kind === "ai" || AI_QUESTION_SIGNAL_RE.test(line));
      const isAiDirect = !isHandoff && (
        AI_AUTO_TASK_RE.test(line)
        || output
        || AI_RECORD_RE.test(line)
        || AI_LINK_RE.test(line)
        || isAiQuestion
        || PROVENANCE_LINE_RE.test(line)
      );
      const kind = isUserAnswer ? "user" : isHandoff ? "handoff" : isAiDirect ? "ai" : (parent?.kind || "user");
      stack.push({ indent: w, kind });
      if (kind === "ai") skipped.add(i);
      continue;
    }

    if (PROVENANCE_LINE_RE.test(line)) {
      skipped.add(i);
      continue;
    }
    if (w === 0) {
      stack.length = 0;
      continue;
    }
    const owner = [...stack].reverse().find((item) => item.indent < w);
    if (owner?.kind === "ai") skipped.add(i);
  }

  return skipped;
}
