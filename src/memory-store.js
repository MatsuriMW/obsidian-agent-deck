// Memory store: one Markdown file per Dreaming entry, so Bases can show a row per memory.
// Pure text <-> entry helpers only; all vault IO stays in dream.js.
import { createHash } from "crypto";
import { inflateRawSync } from "zlib";
import { sliceFrontmatter, unYamlStr } from "./outline.js";
import { guardWinReservedFilename, stripControlChars } from "./platform.js";
import { deriveShortMemoryTitle, extractSourceNotes, normalizeLinkName } from "./memory-graph.js";
import { deriveTrustLevel, isMemoryStale, isProposedMemory, memoryProjectKey, selectMemoryProfile } from "./memory-query-core.js";

export { deriveTrustLevel, isMemoryStale };

export const MEMORY_DIR_DEFAULT = "Agent Deck/记忆";
export const SHARED_MEMORY_DIR_DEFAULT = "Agent Deck/共享记忆";
export const MEMORY_INDEX_FILE = "索引.md";
export const MEMORY_LOG_FILE = "log.md";
export const MEMORY_RULES_FILE = "提取规则.md";
export const MEMORY_PROFILE_FILE = "常驻画像.md";
export const MEMORY_PUBLISHED_FILE = "_published.md";
export const MEMORY_BTW_FEED_FILE = "_btw-feed.md";
export const MEMORY_ARCHIVE_SUBDIR = "archive";
export const MEMORY_RULES_TEMPLATE = [
  "# Dreaming 记忆提取规则",
  "",
  "<!-- 修改此文件后立即在下次 Dreaming 提炼时生效，不会被当成记忆条目。 -->",
  "",
  "## 重点提炼",
  "- 跨会话仍成立的工程原则、架构约定与个人偏好",
  "",
  "## 始终跳过",
  "- 一次性调试日志、临时状态与尚未实测的猜想",
  "",
  "## 按项目规则",
  "- 例：`agent-deck` 重点保留跨平台兼容与契约边界",
  "",
].join("\n");

export function isReservedMemoryFile(nameOrPath = "") {
  const base = String(nameOrPath || "").trim().replace(/\\/g, "/").split("/").pop();
  return base === MEMORY_INDEX_FILE || base === MEMORY_LOG_FILE || base === MEMORY_RULES_FILE || base === MEMORY_PROFILE_FILE || base === MEMORY_PUBLISHED_FILE || base === MEMORY_BTW_FEED_FILE;
}

function locateFrontmatterKey(fmLines, key) {
  let keyStart = -1;
  let keyEnd = -1;
  let scalarVal = "";
  const existing = [];
  for (let i = 0; i < fmLines.length; i++) {
    const m = /^([A-Za-z_][\w-]*):(?:\s*(.*))?$/.exec(fmLines[i]);
    if (!m || m[1] !== key) continue;
    keyStart = i;
    if (m[2]) {
      scalarVal = unYamlStr(m[2]);
      if (scalarVal) existing.push(scalarVal);
      keyEnd = i + 1;
      break;
    }
    keyEnd = i + 1;
    while (keyEnd < fmLines.length && /^\s+-\s+/.test(fmLines[keyEnd])) {
      const itemVal = unYamlStr(fmLines[keyEnd].replace(/^\s+-\s+/, ""));
      if (itemVal) existing.push(itemVal);
      keyEnd++;
    }
    break;
  }
  return { keyStart, keyEnd, scalarVal, existing };
}

// 清洗用户维护的提取规则文档：剥离 YAML frontmatter、Obsidian/HTML 注释，保留纯净指引并限长。
export function extractMemoryRules(raw = "", maxChars = 1500) {
  const { text, lines, end } = sliceFrontmatter(raw);
  if (!text.trim()) return "";
  const bodyStart = end > 0 ? end + 1 : 0;
  const cleaned = lines
    .slice(bodyStart)
    .join("\n")
    .replace(/<!--[\s\S]*?-->/g, "")
    .replace(/%%[\s\S]*?%%/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
  if (!cleaned) return "";
  return maxChars > 0 && cleaned.length > maxChars ? cleaned.slice(0, maxChars).trimEnd() : cleaned;
}
export const OVERVIEW_START = "<!-- ad:memory:start -->";
export const OVERVIEW_END = "<!-- ad:memory:end -->";
const MEMORY_STATES = ["有效", "已拒绝", "已被替代"];
export const MEMORY_KINDS = { fact: "事实", preference: "偏好", pattern: "待验证规律", lesson: "项目经验" };
export { MEMORY_KINDS as MEMORY_LABELS };
export const KIND_BY_LABEL = Object.fromEntries(Object.entries(MEMORY_KINDS).map(([k, v]) => [v, k]));
export const STATE_TO_STATUS = { 有效: "active", 已被替代: "deprecated", 已拒绝: "rejected" };
const STATUS_TO_STATE = { active: "有效", proposed: "有效", stable: "有效", confirmed: "有效", deprecated: "已被替代", superseded: "已被替代", rejected: "已拒绝" };
const VALID_PROVENANCE = new Set(["user-log", "ai-log", "mixed", "import", "manual", "consolidated"]);
const VALID_VERDICTS = new Set(["pending", "confirmed", "refuted"]);

export function deriveProvenance(sources = [], explicit = "") {
  const clean = String(explicit || "").trim().toLowerCase();
  if (VALID_PROVENANCE.has(clean)) return clean;
  const list = Array.isArray(sources) ? sources : [];
  if (!list.length) return "manual";
  let hasUser = false, hasAi = false, hasImport = false, hasLink = false;
  for (const raw of list) {
    const s = String(raw || "");
    if (s.includes("用户日志")) hasUser = true;
    if (s.includes("AI 记录")) hasAi = true;
    if (s.includes("Claude 记忆导出") || s.includes("导入")) hasImport = true;
    if (/^\[\[/.test(s)) hasLink = true;
  }
  if (hasUser && hasAi) return "mixed";
  if (hasUser) return "user-log";
  if (hasAi) return "ai-log";
  if (hasImport) return "import";
  if (hasLink) return "user-log";
  return "manual";
}

export function appendMemoryLogContent(current = "", { date = "", action = "Update", summary = "", items = [] } = {}) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? String(date) : new Date().toISOString().slice(0, 10);
  const heading = `## ${day}`;
  const cleanSummary = oneLine(summary);
  if (!cleanSummary) return String(current || "");
  const bullets = (Array.isArray(items) ? items : []).map(oneLine).filter(Boolean).slice(0, 8).map((x) => `  - ${x}`);
  const block = [`- **${oneLine(action) || "Update"}**：${cleanSummary}`, ...bullets].join("\n");
  const base = String(current || "").trim() ? String(current).replace(/\r\n/g, "\n").trimEnd() : "# 记忆变更日志\n\n按日期记录 Dreaming 提炼、睡眠合并、OKF 元信息补齐与人工审阅变更。";
  const idx = base.indexOf(heading);
  if (idx >= 0) {
    const afterHead = idx + heading.length;
    return `${base.slice(0, afterHead)}\n${block}${base.slice(afterHead)}\n`;
  }
  const firstSection = base.indexOf("\n## ");
  if (firstSection >= 0) {
    return `${base.slice(0, firstSection)}\n\n${heading}\n${block}\n${base.slice(firstSection + 1)}\n`;
  }
  return `${base}\n\n${heading}\n${block}\n`;
}

const hash = (text) => createHash("sha256").update(text).digest("hex").slice(0, 24);
export const memoryIdOf = (text) => "m-" + hash(String(text || "").toLowerCase().replace(/[\s\p{P}\p{S}]/gu, ""));

// File names are for humans; identity is the `id` in frontmatter, so renaming never breaks anything.
export function memorySlug(text, max = 40) {
  // 不按标点硬切（会把"在RAG系统中，设置拒答门槛"砍成"在RAG系统中"），只截长度、保留单词间单空格并清掉结尾悬挂标点。
  const clean = stripControlChars(text, " ").replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
  const cut = [...clean].slice(0, max).join("").replace(/[，。、；：！？,.;:!?（(【「《\s]+$/u, "");
  return guardWinReservedFilename(cut) || "记忆";
}

export function memoryFileName({ date, text, shortTitle = "", preferShort = false, taken = new Set() }) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(String(date || "")) ? date : new Date().toISOString().slice(0, 10);
  const rawBase = (shortTitle || preferShort)
    ? (shortTitle ? memorySlug(shortTitle, 24) : deriveShortMemoryTitle(text, 22))
    : `${day}-${memorySlug(text)}`;
  const base = guardWinReservedFilename(rawBase) || "记忆";
  const takenLower = new Set(Array.from(taken || [], (x) => String(x || "").toLowerCase()));
  for (let n = 1; n < 100; n++) {
    const name = n === 1 ? base : `${base}-${n}`;
    if (!takenLower.has(name.toLowerCase())) return name;
  }
  return `${base}-${Date.now()}`;
}

// `[[双链]]` 裸写进 YAML 会被当成嵌套数组，整段 frontmatter 解析失败，所以列表项一律加引号。
export function yamlStr(value) {
  return `"${String(value ?? "").replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

function oneLine(value) {
  return String(value ?? "").replace(/[\r\n]+/g, " ").trim();
}

function yamlScalar(value) {
  const v = oneLine(value);
  if (!v) return "";
  if (/[:#\r\n]/.test(v) || /^[\s[\]{}*&!|>'"%@`]/.test(v)) return yamlStr(v);
  return v;
}

export function serializeMemoryFile({
  id,
  kind,
  text,
  state = "有效",
  status = "",
  statusAt = "",
  date = "",
  eventDate = "",
  description = "",
  sources = [],
  sourceNotes = null,
  concepts = [],
  extends: extendsLinks = [],
  projectLink = "",
  conflictsWith = [],
  supersedes = [],
  supersededBy = "",
  revisionTargets = [],
  revisionAppliedAt = "",
  glossaryTerm = "",
  glossaryPath = "",
  glossaryBefore = "",
  evidence: _evidence = [],
  project = "",
  appliesTo = "",
  domain = "",
  tags = [],
  provenance = "",
  generatedBy = "",
  verified = false,
  verifiedBy = "",
  verifiedAt = "",
  verifiedRecords = [],
  alwaysInject = false,
  scopePending = false,
  verdict = "",
  validFrom = "",
  validUntil = "",
  staleAfter = "",
  private: isPrivate = false,
  scope = "",
  audience = [],
}) {
  const rawRecords = Array.isArray(verifiedRecords) && verifiedRecords.length
    ? verifiedRecords
    : (Array.isArray(verified) ? verified : []);
  const cleanVerifiedRecords = rawRecords
    .map((rec) => (typeof rec === "string" ? { by: oneLine(rec), at: "" } : { by: oneLine(rec?.by), at: oneLine(rec?.at) }))
    .filter((rec) => rec.by);
  const isHumanVerified = cleanVerifiedRecords.length
    ? cleanVerifiedRecords.some((rec) => rec.by.toLowerCase().startsWith("human:"))
    : (verified === true && !/^(?:machine|ai|tool):/i.test(oneLine(verifiedBy)));
  const hasAnyVerified = cleanVerifiedRecords.length > 0 || verified === true;
  const rawStatus = oneLine(status).toLowerCase();
  const cleanState = MEMORY_STATES.includes(state) ? state : (STATUS_TO_STATE[rawStatus] || "有效");
  const cleanStatus = (cleanState === "有效" && !isHumanVerified && rawStatus === "proposed")
    ? "proposed"
    : (STATE_TO_STATUS[cleanState] || "active");
  const cleanProv = deriveProvenance(sources, provenance);
  const cleanVerdict = VALID_VERDICTS.has(oneLine(verdict).toLowerCase())
    ? oneLine(verdict).toLowerCase()
    : (kind === "pattern" ? (hasAnyVerified ? "confirmed" : "pending") : "");
  const cleanConcepts = (Array.isArray(concepts) ? concepts : []).map(oneLine).filter(Boolean);
  const cleanExtends = (Array.isArray(extendsLinks) ? extendsLinks : []).map(oneLine).filter(Boolean);
  const cleanConflicts = (Array.isArray(conflictsWith) ? conflictsWith : []).map(oneLine).filter(Boolean);
  const cleanEventDate = /^\d{4}-\d{2}-\d{2}/.exec(oneLine(eventDate))?.[0] || "";
  const resolvedSourceNotes = Array.isArray(sourceNotes) ? sourceNotes.map(oneLine).filter(Boolean) : extractSourceNotes(sources);
  const lines = [
    "---",
    `id: ${oneLine(id) || memoryIdOf(text)}`,
    `title: ${yamlStr(oneLine(text))}`,
    `kind: ${oneLine(kind)}`,
    `type: ${MEMORY_KINDS[kind] || oneLine(kind)}`,
    `state: ${cleanState}`,
    `status: ${cleanStatus}`,
    ...(oneLine(statusAt) ? [`status_at: ${oneLine(statusAt)}`] : []),
    `date: ${oneLine(date)}`,
    ...(cleanEventDate ? [`event_date: ${cleanEventDate}`] : []),
  ];
  if (glossaryTerm) lines.push(`glossary_term: ${yamlStr(glossaryTerm)}`, `glossary_path: ${yamlStr(glossaryPath)}`,
    `glossary_before: ${yamlStr(glossaryBefore)}`);
  if (revisionAppliedAt) lines.push(`revision_applied_at: ${yamlStr(revisionAppliedAt)}`);
  if (revisionTargets.length) lines.push("revision_targets:", ...revisionTargets.map((target) => `  - ${yamlStr(target)}`));
  if (oneLine(description)) lines.push(`description: ${yamlStr(oneLine(description).slice(0, 160))}`);
  if (oneLine(project)) lines.push(`project: ${yamlScalar(project)}`);
  if (oneLine(projectLink)) lines.push(`project_link: ${yamlStr(oneLine(projectLink))}`);
  if (oneLine(appliesTo) && oneLine(appliesTo) !== oneLine(project)) lines.push(`applies_to: ${yamlScalar(appliesTo)}`);
  if (oneLine(domain)) lines.push(`domain: ${yamlScalar(domain)}`);
  if (scopePending === true) lines.push("scope_pending: true");
  if (cleanConcepts.length) lines.push("concepts:", ...cleanConcepts.map((c) => `  - ${yamlStr(c)}`));
  const cleanTags = (Array.isArray(tags) ? tags : []).map(oneLine).filter(Boolean);
  if (cleanTags.length) lines.push("tags:", ...cleanTags.map((tg) => `  - ${yamlStr(tg)}`));
  if (cleanProv) lines.push(`provenance: ${cleanProv}`);
  if (oneLine(generatedBy)) lines.push(`generated_by: ${yamlScalar(generatedBy)}`);
  if (cleanVerifiedRecords.length) {
    lines.push("verified:");
    for (const rec of cleanVerifiedRecords) {
      lines.push(`  - by: ${yamlScalar(rec.by)}`);
      if (rec.at) lines.push(`    at: ${yamlScalar(rec.at)}`);
    }
  } else if (verified === true) {
    lines.push("verified: true");
    if (oneLine(verifiedBy)) lines.push(`verified_by: ${yamlScalar(verifiedBy)}`);
    if (oneLine(verifiedAt)) lines.push(`verified_at: ${yamlScalar(verifiedAt)}`);
  }
  if (alwaysInject === true) lines.push("always_inject: true");
  if (cleanVerdict) lines.push(`verdict: ${cleanVerdict}`);
  if (oneLine(validFrom)) lines.push(`valid_from: ${oneLine(validFrom)}`);
  if (oneLine(validUntil)) lines.push(`valid_until: ${oneLine(validUntil)}`);
  if (oneLine(staleAfter)) lines.push(`stale_after: ${oneLine(staleAfter)}`);
  if (isPrivate === true) lines.push("private: true");
  if (oneLine(scope).toLowerCase() === "shared") lines.push("scope: shared");
  const cleanAudience = (Array.isArray(audience) ? audience : []).map(oneLine).filter(Boolean);
  if (cleanAudience.length) lines.push("audience:", ...cleanAudience.map((a) => `  - ${yamlStr(a)}`));
  if (supersedes.length) lines.push("supersedes:", ...supersedes.map((s) => `  - ${yamlStr(s)}`));
  if (oneLine(supersededBy)) lines.push(`superseded_by: ${yamlStr(supersededBy)}`);
  if (cleanExtends.length) lines.push("extends:", ...cleanExtends.map((x) => `  - ${yamlStr(x)}`));
  if (cleanConflicts.length) lines.push("conflicts_with:", ...cleanConflicts.map((c) => `  - ${yamlStr(c)}`));
  if (resolvedSourceNotes.length) lines.push("source_notes:", ...resolvedSourceNotes.map((s) => `  - ${yamlStr(s)}`));
  if (sources.length) lines.push("sources:", ...sources.map((s) => `  - ${yamlStr(s)}`));
  lines.push("---", "", oneLine(text), "");
  return lines.join("\n");
}

function parseInlineObject(raw) {
  const s = oneLine(raw);
  if (!s.startsWith("{") || !s.endsWith("}")) return null;
  const out = {};
  for (const part of s.slice(1, -1).split(",")) {
    const m = /^([A-Za-z_][\w-]*)\s*:\s*(.+)$/.exec(part.trim());
    if (m) out[m[1]] = unYamlStr(m[2]);
  }
  return out;
}

function parseInlineArrayObjects(raw) {
  const s = oneLine(raw);
  if (!s.startsWith("[") || !s.endsWith("]")) return null;
  const inner = s.slice(1, -1).trim();
  if (!inner) return [];
  const items = [];
  for (const part of inner.match(/\{[^}]*\}|[^,]+/g) || []) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const obj = parseInlineObject(trimmed);
    if (obj?.by) items.push({ by: oneLine(obj.by), at: oneLine(obj.at) });
    else if (!trimmed.startsWith("{")) items.push({ by: unYamlStr(trimmed), at: "" });
  }
  return items;
}

function parseVerifiedRecords(meta, verifiedRawList = []) {
  const out = [];
  const seen = new Set();
  const push = (by, at = "") => {
    const cleanBy = oneLine(by);
    const cleanAt = oneLine(at);
    if (!cleanBy || cleanBy === "true" || cleanBy === "false") return;
    const k = `${cleanBy.toLowerCase()}|${cleanAt}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ by: cleanBy, at: cleanAt });
  };
  if (typeof meta.verified === "string") {
    const arr = parseInlineArrayObjects(meta.verified);
    if (arr) for (const r of arr) push(r.by, r.at);
    const obj = parseInlineObject(meta.verified);
    if (obj?.by) push(obj.by, obj.at);
    if (/^(?:human|machine|ai|tool):/i.test(meta.verified.trim())) push(meta.verified, meta.verified_at);
  }
  for (const row of verifiedRawList) {
    const raw = oneLine(row?.raw);
    const obj = parseInlineObject(raw);
    if (obj?.by) { push(obj.by, obj.at || row?.sub?.at); continue; }
    const byMatch = /^by:\s*(.+)$/.exec(raw);
    if (byMatch) { push(unYamlStr(byMatch[1]), row?.sub?.at || ""); continue; }
    if (row?.sub?.by) { push(row.sub.by, row.sub.at || ""); continue; }
    if (raw && !raw.includes(": ")) push(unYamlStr(raw), row?.sub?.at || "");
    else if (/^(?:human|machine|ai|tool):/i.test(raw)) push(raw, row?.sub?.at || "");
  }
  if (!out.length && (meta.verified_by || meta.verified_by_child)) {
    push(meta.verified_by || meta.verified_by_child, meta.verified_at || meta.verified_at_child);
  }
  return out;
}

function parseFootnotes(bodyLines = []) {
  const out = [];
  let inFence = false;
  for (const line of bodyLines || []) {
    const trimmed = String(line || "").trim();
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) { inFence = !inFence; continue; }
    if (inFence) continue;
    const m = /^\[\^([A-Za-z0-9_-]+)\]:\s*(.+)$/.exec(trimmed);
    if (!m) continue;
    const raw = m[2].trim();
    const linkMatch = /^\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/.exec(raw);
    const ref = linkMatch ? linkMatch[1].trim() : "";
    const hashIdx = ref.indexOf("#");
    const target = (hashIdx >= 0 ? ref.slice(0, hashIdx) : ref).trim();
    const blockId = /#\^([A-Za-z0-9-]+)$/.exec(ref)?.[1] || "";
    let rest = linkMatch ? raw.slice(linkMatch[0].length).trim() : raw;
    let quote = "";
    const legacyQuote = /(?:^|[；;])原文：([\s\S]+)$/.exec(rest);
    if (legacyQuote) {
      quote = legacyQuote[1].trim();
    } else {
      rest = rest.replace(/^（[^）]*）\s*/, "").replace(/^[\s—–\-:：,，;；]+/, "").trim();
      const qm = /^["'“「『]([\s\S]*?)["'”」』]$/.exec(rest);
      quote = qm ? qm[1].trim() : rest;
    }
    out.push({ id: m[1], raw, ref, target, blockId, quote });
  }
  return out;
}

function normalizeQuoteText(text, { compact = false } = {}) {
  const s = String(text || "").normalize("NFKC")
    .replace(/<!--[\s\S]*?-->/g, " ")
    .replace(/%%[\s\S]*?%%/g, " ")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/gm, " ")
    .replace(/\s+\^[A-Za-z0-9-]+(?=\r?\n|$)/g, "")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[`*~]|__(?=\S)|(?<=\S)__|(?<![a-z0-9])_|_(?![a-z0-9])/gi, "")
    .replace(/[“”「」『』]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[，,]/g, ",")
    .replace(/[。．.]/g, ".")
    .replace(/[：:]/g, ":")
    .replace(/[；;]/g, ";")
    .replace(/[！!]/g, "!")
    .replace(/[？?]/g, "?")
    .replace(/[（(]/g, "(")
    .replace(/[）)]/g, ")")
    .replace(/^[….\s"'`]+|[….\s"'`]+$/g, "")
    .toLowerCase();
  if (compact) return s.replace(/[\s\p{P}\p{S}]+/gu, "");
  return s.replace(/\s+/g, " ").trim();
}

export function matchVerbatimQuote(quote, sourceText) {
  const compactQuote = normalizeQuoteText(quote, { compact: true });
  if (compactQuote.length < 2) return false;
  const normQuote = normalizeQuoteText(quote);
  const normSource = normalizeQuoteText(sourceText);
  if (!normQuote || !normSource) return false;
  if (normSource.includes(normQuote)) return true;
  if (compactQuote.length < 4) return false;
  return normalizeQuoteText(sourceText, { compact: true }).includes(compactQuote);
}

function parseTagsValue(raw) {
  if (Array.isArray(raw)) return raw.map(oneLine).filter(Boolean);
  const s = oneLine(raw);
  if (!s) return [];
  return s.replace(/^\[|\]$/g, "").split(/[,，]/).map((x) => unYamlStr(x).trim()).filter(Boolean);
}

export function memoryRevision(entry, { evidence = false } = {}) {
  return `${entry.id}:${createHash("sha256").update(JSON.stringify([
    entry.text, entry.kind, entry.project, entry.projectLink, entry.appliesTo,
    entry.state, entry.status, Boolean(entry.verified), ...(evidence ? [entry.sources || [], entry.domain || "", Boolean(entry.scopePending)] : []),
    entry.validFrom, entry.validUntil, entry.staleAfter, entry.verdict, entry.revisionTargets || [],
    entry.glossaryTerm || "", entry.glossaryPath || "", entry.glossaryBefore || "",
  ])).digest("hex").slice(0, 24)}`;
}

// A reviewed revision publishes its predecessor links with one Markdown write.
export function projectMemoryRevisions(entries) {
  const retired = new Map();
  for (const entry of entries) {
    if (!entry.revisionAppliedAt || entry.private || !entry.revisionTargets?.length) continue;
    for (const target of entry.revisionTargets) retired.set(target, entry);
  }
  if (!retired.size) return entries;
  return entries.map((entry) => {
    const successor = retired.get(memoryRevision(entry));
    if (!successor || successor.id === entry.id || entry.private || memoryProjectKey(entry) !== memoryProjectKey(successor)) return entry;
    return { ...entry, state: "已被替代", status: "deprecated", statusAt: successor.revisionAppliedAt.slice(0, 10),
      supersededBy: successor.path ? `[[${successor.path.replace(/\.md$/i, "")}]]` : successor.id };
  });
}

// Tolerant of user-added frontmatter, OKF v0.2 nested/inline attributes & Base-created rows.
export function parseMemoryFile(content) {
  const { fmLines, bodyLines } = sliceFrontmatter(content);
  if (!fmLines) return null;
  const meta = {};
  const verifiedRawList = [];
  let list = "";
  for (const line of fmLines) {
    const m = /^([A-Za-z_][\w-]*):(?:\s*(.*))?$/.exec(line);
    if (m) { const key = m[1]; list = m[2] ? "" : key; meta[key] = m[2] ? unYamlStr(m[2]) : []; continue; }
    const item = /^\s+-\s*(.*)$/.exec(line);
    if (item && Array.isArray(meta[list])) {
      const val = unYamlStr(item[1]);
      meta[list].push(val);
      if (list === "verified") verifiedRawList.push({ raw: val, sub: {} });
      continue;
    }
    const sub = /^\s+([A-Za-z_][\w-]*):\s*(.+)$/.exec(line);
    if (sub && Array.isArray(meta[list])) {
      if (list === "verified" && verifiedRawList.length) {
        verifiedRawList[verifiedRawList.length - 1].sub[sub[1]] = unYamlStr(sub[2]);
      } else if (!meta[list].length) {
        meta[`${list}_${sub[1]}`] = unYamlStr(sub[2]);
      }
    }
  }
  const str = (v) => (typeof v === "string" ? v.trim() : "");
  const body = bodyLines;
  const bodyText = body.find((l) => l.trim() && l.trim() !== "## 证据" && !/^\[\^[^\]]+\]:/.test(l.trim()))?.trim() || "";
  const title = str(meta.title);
  const typeRaw = str(meta.type);
  const kindRaw = str(meta.kind);
  const stateRaw = str(meta.state);
  const statusRaw = str(meta.status).toLowerCase();
  const idRaw = str(meta.id);
  const text = bodyText || title;
  const kind = MEMORY_KINDS[kindRaw]
    ? kindRaw
    : KIND_BY_LABEL[typeRaw] || (text && (stateRaw || statusRaw || idRaw) ? inferMemoryKind(text) : "");
  if (!kind || !text) return null;

  const genObj = parseInlineObject(meta.generated);
  const verifiedRecords = parseVerifiedRecords(meta, verifiedRawList);
  const humanRecord = verifiedRecords.find((r) => r.by.toLowerCase().startsWith("human:")) || null;
  const firstRecord = verifiedRecords[0] || null;
  const verObj = parseInlineObject(meta.verified);
  const verFirst = Array.isArray(meta.verified) ? String(meta.verified[0] || "") : "";
  const verifiedBy = humanRecord?.by || firstRecord?.by || str(meta.verified_by) || str(verObj?.by) || str(meta.verified_by_child) || (/^by:\s*(.+)$/.exec(verFirst)?.[1] ? unYamlStr(/^by:\s*(.+)$/.exec(verFirst)[1]) : "");
  const verifiedAt = humanRecord?.at || firstRecord?.at || str(meta.verified_at) || str(verObj?.at) || str(meta.verified_at_child);
  const verified = Boolean(humanRecord) || (str(meta.verified).toLowerCase() === "true" && verifiedRecords.length === 0);
  const state = MEMORY_STATES.includes(stateRaw) ? stateRaw : (STATUS_TO_STATE[statusRaw] || "有效");
  const status = statusRaw || STATE_TO_STATUS[state] || "active";
  const sources = Array.isArray(meta.sources) ? meta.sources.filter(Boolean) : [];
  const provenance = deriveProvenance(sources, str(meta.provenance));
  const verdictRaw = str(meta.verdict).toLowerCase();
  const verdict = VALID_VERDICTS.has(verdictRaw) ? verdictRaw : (kind === "pattern" ? (verified || verifiedRecords.length > 0 ? "confirmed" : "pending") : "");
  const footnotes = parseFootnotes(body);
  const entry = {
    id: idRaw || memoryIdOf(text),
    kind,
    title,
    type: typeRaw || MEMORY_KINDS[kind] || "",
    text,
    description: str(meta.description) || str(meta.def),
    state,
    status,
    statusAt: str(meta.status_at),
    revisionTargets: Array.isArray(meta.revision_targets) ? meta.revision_targets.filter(Boolean) : [],
    revisionAppliedAt: str(meta.revision_applied_at),
    glossaryTerm: str(meta.glossary_term),
    glossaryPath: str(meta.glossary_path),
    glossaryBefore: str(meta.glossary_before),
    verified,
    verifiedBy,
    verifiedAt,
    verifiedRecords,
    alwaysInject: str(meta.always_inject).toLowerCase() === "true",
    provenance,
    generatedBy: str(meta.generated_by) || str(genObj?.by) || str(meta.generated_by_child),
    verdict,
    validFrom: str(meta.valid_from),
    validUntil: str(meta.valid_until),
    staleAfter: str(meta.stale_after),
    private: str(meta.private).toLowerCase() === "true",
    scope: str(meta.scope).toLowerCase() === "shared" ? "shared" : "private",
    audience: Array.isArray(meta.audience) ? meta.audience.filter(Boolean) : parseTagsValue(meta.audience),
    project: str(meta.project),
    projectLink: str(meta.project_link),
    concepts: Array.isArray(meta.concepts) ? meta.concepts.filter(Boolean) : parseTagsValue(meta.concepts),
    sourceNotes: Array.isArray(meta.source_notes) ? meta.source_notes.filter(Boolean) : [],
    conflictsWith: Array.isArray(meta.conflicts_with) ? meta.conflicts_with.filter(Boolean) : [],
    appliesTo: str(meta.applies_to),
    domain: str(meta.domain) || str(meta.category),
    scopePending: str(meta.scope_pending).toLowerCase() === "true",
    tags: parseTagsValue(meta.tags),
    date: str(meta.date),
    eventDate: /^\d{4}-\d{2}-\d{2}/.exec(str(meta.event_date))?.[0] || "",
    sources,
    supersedes: Array.isArray(meta.supersedes) ? meta.supersedes.filter(Boolean) : [],
    supersededBy: str(meta.superseded_by),
    extends: Array.isArray(meta.extends) ? meta.extends.filter(Boolean) : [],
    footnotes,
    evidence: [],
  };
  const ev = body.findIndex((l) => l.trim() === "## 证据");
  if (ev >= 0) for (const line of body.slice(ev + 1)) { const m = /^-\s+(.*)$/.exec(line); if (m) entry.evidence.push(m[1].trim()); }
  entry.trust = deriveTrustLevel(entry);
  return entry;
}

// 兼容 Obsidian Bases 行内新建/编辑：补齐缺失的 state/date/type/kind/id，并保持 title 与正文同步。
export function reconcileMemoryFile(content, { today = "" } = {}) {
  const { text: raw, lines, fmLines: slicedFm, bodyLines: slicedBody } = sliceFrontmatter(content);
  const day = /^\d{4}-\d{2}-\d{2}$/.test(today) ? today : new Date().toISOString().slice(0, 10);

  let fmLines = [], bodyLines = lines;
  const meta = {}, keyOrder = [], listValues = new Map();
  if (lines[0]?.trim() === "---") {
    if (!slicedFm) return null;
    fmLines = slicedFm;
    bodyLines = slicedBody;
    let activeList = "";
    for (const line of fmLines) {
      const m = /^([A-Za-z_][\w-]*):(?:\s*(.*))?$/.exec(line);
      if (m) {
        const key = m[1];
        keyOrder.push(key);
        if (m[2]) { meta[key] = unYamlStr(m[2]); activeList = ""; }
        else { meta[key] = ""; listValues.set(key, []); activeList = key; }
        continue;
      }
      const item = /^\s+-\s*(.*)$/.exec(line);
      if (item && activeList) listValues.get(activeList).push(unYamlStr(item[1]));
    }
    const isMemoryNote = !raw.trim() || "kind" in meta || "state" in meta || "id" in meta || "type" in meta || "title" in meta;
    if (!isMemoryNote) return null;
  } else if (raw.trim()) {
    return null;
  }

  const title = oneLine(meta.title);
  const firstBodyIdx = bodyLines.findIndex((l) => l.trim() && l.trim() !== "## 证据" && !/^\[\^[^\]]+\]:/.test(l.trim()));
  const bodyText = firstBodyIdx >= 0 ? oneLine(bodyLines[firstBodyIdx]) : "";
  const idNow = oneLine(meta.id);
  let text = bodyText || title;
  if (title && bodyText && title !== bodyText) {
    if (idNow && memoryIdOf(title) !== idNow && memoryIdOf(bodyText) === idNow) text = title;
    else if (idNow && memoryIdOf(bodyText) !== idNow && memoryIdOf(title) === idNow) text = bodyText;
  }

  const typeRaw = oneLine(meta.type);
  const kindRaw = oneLine(meta.kind);
  let kind = MEMORY_KINDS[kindRaw] ? kindRaw : KIND_BY_LABEL[typeRaw] || "";
  if (KIND_BY_LABEL[typeRaw] && KIND_BY_LABEL[typeRaw] !== kind) kind = KIND_BY_LABEL[typeRaw];
  if (!kind) kind = text ? inferMemoryKind(text) : "fact";
  const type = MEMORY_KINDS[kind] || typeRaw || "事实";
  const rawStatus = oneLine(meta.status).toLowerCase();
  const state = MEMORY_STATES.includes(oneLine(meta.state))
    ? oneLine(meta.state)
    : (STATUS_TO_STATE[rawStatus] || "有效");
  const verifiedTrue = oneLine(meta.verified).toLowerCase() === "true";
  const status = (state === "有效" && !verifiedTrue && rawStatus === "proposed")
    ? "proposed"
    : (STATE_TO_STATUS[state] || "active");
  const date = /^\d{4}-\d{2}-\d{2}/.exec(oneLine(meta.date))?.[0] || day;
  const id = text ? memoryIdOf(text) : idNow;

  /** @type {Record<string, any>} */
  const nextMeta = { ...meta, id, title: text, kind, type, state, status, date };
  const coreKeys = ["id", "title", "kind", "type", "state", "status", "date"];
  const extraKeys = keyOrder.filter((k) => !coreKeys.includes(k));
  if (oneLine(meta.verified).toLowerCase() === "true") {
    if (kind === "pattern" && oneLine(meta.verdict).toLowerCase() !== "confirmed") {
      nextMeta.verdict = "confirmed";
      if (!extraKeys.includes("verdict")) extraKeys.push("verdict");
    }
    if (!oneLine(meta.verified_by)) {
      nextMeta.verified_by = "human:user";
      if (!extraKeys.includes("verified_by")) extraKeys.push("verified_by");
    }
    if (!oneLine(meta.verified_at)) {
      nextMeta.verified_at = day;
      if (!extraKeys.includes("verified_at")) extraKeys.push("verified_at");
    }
  }
  const outFm = ["---"];
  for (const key of [...coreKeys, ...extraKeys]) {
    if (listValues.has(key) && listValues.get(key).length) {
      outFm.push(`${key}:`, ...listValues.get(key).map((v) => `  - ${yamlStr(v)}`));
    } else if (key === "title") {
      outFm.push(`title: ${text ? yamlStr(text) : ""}`);
    } else if (key === "id" && !id) {
      continue;
    } else {
      const v = nextMeta[key];
      if (v === undefined || v === "") outFm.push(`${key}:`);
      else if (typeof v === "string") outFm.push(`${key}: ${yamlScalar(v)}`);
      else outFm.push(`${key}: ${v}`);
    }
  }
  outFm.push("---");

  let nextBody = bodyLines.slice();
  if (text) {
    if (firstBodyIdx >= 0) nextBody[firstBodyIdx] = text;
    else nextBody = ["", text, ""];
  } else if (!nextBody.length) {
    nextBody = [""];
  }
  const out = [...outFm, ...nextBody].join("\n").replace(/\n*$/, "\n");
  if (out === raw || out === `${raw}\n`) return null;
  return out;
}

// Same list shape the old single note used, so activeMemory / sharedMemory / injection keep working unchanged.
// Skip private: true entries so confidential notes never enter overview, shared snapshot, or Companion profile.
export function renderMemoryList(entries = []) {
  return entries
    .filter((e) => e.text && !e.private && !e.glossaryTerm && !isProposedMemory(e))
    .map((e) => {
      const anchor = `^dream-${String(e.id || memoryIdOf(e.text)).replace(/^m-/, "")}`;
      const head = `- **${MEMORY_KINDS[e.kind] || e.type || "记忆"}**：${oneLine(e.text)} ${anchor}`;
      const rows = [`  - 状态：${e.state || "有效"}`];
      for (const source of e.sources || []) rows.push(`  - 来源：${source}`);
      return [head, ...rows].join("\n");
    })
    .join("\n");
}

// The overview note keeps whatever the user wrote outside the markers; only the block is generated.
export function renderOverview(current = "", entries = []) {
  const block = `${OVERVIEW_START}\n${renderMemoryList(entries)}\n${OVERVIEW_END}`;
  const start = current.indexOf(OVERVIEW_START), end = current.indexOf(OVERVIEW_END);
  const broken = (start < 0) !== (end < 0) || (start >= 0 && (end < start || current.indexOf(OVERVIEW_START, start + 1) >= 0 || current.indexOf(OVERVIEW_END, end + 1) >= 0));
  if (broken) return null;
  if (start < 0) return `${current.trimEnd() || "# Agent Deck 长期记忆"}\n\n${block}\n`;
  return current.slice(0, start) + block + current.slice(end + OVERVIEW_END.length);
}

// Bases 视图：一行就是一条记忆；支持直接新建、改行内属性与删除文件。
export function memoryBase(dir = MEMORY_DIR_DEFAULT) {
  return [
    "filters:",
    "  and:",
    `    - 'file.inFolder("${dir}")'`,
    `    - '!file.inFolder("${dir}/${MEMORY_ARCHIVE_SUBDIR}")'`,
    '    - file.ext == "md"',
    `    - 'file.path != "${dir}/${MEMORY_INDEX_FILE}"'`,
    `    - 'file.path != "${dir}/${MEMORY_LOG_FILE}"'`,
    `    - 'file.path != "${dir}/${MEMORY_RULES_FILE}"'`,
    `    - 'file.path != "${dir}/${MEMORY_PROFILE_FILE}"'`,
    "",
    "views:",
    "  - type: table",
    "    name: 全部记忆",
    "    order: [title, type, project, project_link, domain, concepts, extends, state, status, verified, always_inject, event_date, date]",
    "  - type: table",
    "    name: 按项目",
    "    groupBy: { property: note.project, direction: ASC }",
    "    order: [title, project, domain, state, verified, date]",
    "  - type: table",
    "    name: 按领域",
    "    groupBy: { property: note.domain, direction: ASC }",
    "    order: [title, domain, project, state, verified, date]",
    "  - type: table",
    "    name: 常驻画像",
    "    filters:",
    "      and:",
    '        - state == "有效"',
    '        - verified == true',
    '        - always_inject == true',
    "    order: [title, type, project, date]",
    "  - type: table",
    "    name: 待确认",
    "    filters:",
    "      and:",
    '        - state == "有效"',
    '        - verified != true',
    "    order: [title, type, project, domain, scope_pending, provenance, date]",
    "  - type: table",
    "    name: 已失效",
    "    filters:",
    "      and:",
    '        - state != "有效"',
    "    order: [title, type, state, status, superseded_by, date]",
    "",
  ].join("\n");
}

// 来源行：`[[笔记#^块号]]（用户日志，第 3—5 行）；原文：…`
export function parseSourceLine(raw) {
  const s = String(raw || "");
  const m = /^\[\[([^\]|#]+)(?:#\^([^\]|]+))?\]\]（([^，]+)，第 (\d+)—(\d+) 行）；原文：([\s\S]*)$/.exec(s);
  if (!m) return { raw: s, target: (/^\[\[([^\]|#]+)/.exec(s) || [])[1] || "", quoted: false };
  return { raw: s, target: m[1], blockId: m[2] || "", kind: m[3], from: Number(m[4]), to: Number(m[5]), quote: m[6], quoted: true };
}

export function formatSourceLine({ target, blockId, kind, from, to, quote }) {
  return `[[${target}${blockId ? "#^" + blockId : ""}]]（${kind}，第 ${from}—${to} 行）；原文：${quote}`;
}

// 来源原文的块号。前缀刻意不用 ad-/agy- 等任务号，避免被当成任务块或内部标识清理掉。
export function memoryAnchorId(target, text) {
  return "mem-" + createHash("sha256").update(`${target}\n${String(text || "").trim()}`).digest("hex").slice(0, 8);
}

// 审阅队列的起点：优先用户光标所在的记忆（或光标所在行里的记忆回链），否则从第一条开始。
export function orderForReview(entries = [], { path = "", line = "", dir = "" } = {}) {
  const normPath = String(path || "").replace(/\\/g, "/");
  const normDir = String(dir || "").replace(/\\/g, "/").replace(/\/+$/, "");
  const prefix = normDir ? `${normDir}/` : "";
  let start = -1;
  if (normPath && prefix && normPath.startsWith(prefix)) start = entries.findIndex((e) => String(e.path || "").replace(/\\/g, "/") === normPath);
  if (start < 0 && line) start = entries.findIndex((e) => line.includes(`[[${String(e.path || "").replace(/\\/g, "/").replace(/\.md$/i, "")}`));
  if (start <= 0) return entries.slice();
  return [...entries.slice(start), ...entries.slice(0, start)];
}

export function summarizeMemoryIndex(entries = []) {
  const visible = entries.filter((e) => e && !e.private && !e.glossaryTerm && !isProposedMemory(e) && (!e.state || e.state === "有效"));
  const conceptCounts = new Map();
  for (const e of visible) {
    const seen = new Set();
    for (const raw of [...(e.concepts || []), ...(e.projectLink ? [e.projectLink] : [])]) {
      const name = String(raw || "").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim();
      const key = name.toLowerCase();
      if (!name || seen.has(key)) continue;
      seen.add(key);
      conceptCounts.set(name, (conceptCounts.get(name) || 0) + 1);
    }
  }
  const topConcepts = [...conceptCounts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 15);
  return { visible, topConcepts };
}

// 记忆索引：一个文件装下全部有效非私密条目的标题，AI 一次 cat/grep 就能看到所有记忆，
// 不依赖文件名长度（文件名有 255 字节上限，中文约 85 字就会截断）。
export function renderMemoryIndex(entries = [], at = "") {
  const stamp = at || new Date().toISOString().slice(0, 16).replace("T", " ");
  const { visible, topConcepts } = summarizeMemoryIndex(entries);
  const byKind = { lesson: 0, preference: 0, fact: 0, pattern: 0 };
  let verifiedCount = 0;
  const projects = new Set();
  for (const e of visible) {
    if (e.kind && Object.hasOwn(byKind, e.kind)) byKind[e.kind]++;
    if (e.verified) verifiedCount++;
    if (e.project) projects.add(e.project);
  }
  const rows = [...visible]
    .sort((a, b) => String(b.date || "").localeCompare(String(a.date || "")) || String(a.title || a.text).localeCompare(String(b.title || b.text)))
    .map((e) => {
      const proj = e.project ? `[${e.project}] ` : "";
      const trust = deriveTrustLevel(e);
      const stale = isMemoryStale(e);
      const mark = stale ? "⚠过期 " : trust === "human-reviewed" ? (e.alwaysInject ? "✓★ " : "✓ ") : trust === "machine-confirmed" ? "[机器核验] " : trust === "ai-derived" ? "[AI未确认] " : "";
      const conceptLabels = (Array.isArray(e.concepts) ? e.concepts : [])
        .map((c) => String(c || "").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim())
        .filter(Boolean);
      const conceptTail = conceptLabels.length ? ` · ${conceptLabels.join(" / ")}` : "";
      return `- ${e.date || "—"} · ${MEMORY_KINDS[e.kind] || e.type || "记忆"} · ${mark}${proj}${e.title || e.text}${conceptTail} → [[${String(e.path || "").replace(/\.md$/, "")}]]`;
    });
  const statsParts = [
    `项目经验 ${byKind.lesson}`,
    `偏好 ${byKind.preference}`,
    `事实 ${byKind.fact}`,
    `待验证规律 ${byKind.pattern}`,
    `已确认 ${verifiedCount}`,
  ];
  const projectLine = projects.size ? `涉及项目：${[...projects].slice(0, 12).join("、")}${projects.size > 12 ? "…" : ""}` : "";
  const conceptLine = topConcepts.length ? `高频概念：${topConcepts.map(([name, n]) => `[[${name}]](${n})`).join(" · ")}` : "";
  return [
    "# 记忆索引",
    "",
    `共 ${visible.length} 条有效非私密记忆 · 由插件生成（${stamp}）。这里只有标题，正文在各自文件里。`,
    `分布：${statsParts.join(" · ")}${projectLine ? `｜${projectLine}` : ""}`,
    ...(conceptLine ? [conceptLine] : []),
    "AI 用法：直接读这个文件，或用 `memory-query.mjs` / MCP 检索。",
    "",
    ...(rows.length ? rows : ["- （还没有记忆）"]),
    "",
  ].join("\n");
}

// 0-Token 筛选尚未置顶但适合进入常驻画像的跨会话稳定偏好/身份事实。
export function suggestProfileCandidates(entries = [], { max = 8, nowMs = Date.now() } = {}) {
  return (entries || [])
    .filter((e) => {
      if (!e || e.private || isProposedMemory(e) || (e.state && e.state !== "有效")) return false;
      if (e.alwaysInject && e.verified) return false;
      const st = String(e.status || "").trim().toLowerCase();
      if (st === "deprecated" || st === "rejected" || String(e.verdict || "").trim().toLowerCase() === "refuted") return false;
      if (isMemoryStale(e, nowMs)) return false;
      if (e.provenance === "ai-log") return false;
      return e.kind === "preference" || e.kind === "fact";
    })
    .sort((a, b) => {
      const aGlobal = a.project || a.projectLink ? 0 : 1;
      const bGlobal = b.project || b.projectLink ? 0 : 1;
      const aPref = a.kind === "preference" ? 1 : 0;
      const bPref = b.kind === "preference" ? 1 : 0;
      return (bGlobal - aGlobal)
        || (bPref - aPref)
        || (Number(Boolean(b.verified)) - Number(Boolean(a.verified)))
        || String(b.date || "").localeCompare(String(a.date || ""))
        || String(a.title || a.text || "").localeCompare(String(b.title || b.text || ""));
    })
    .slice(0, Math.max(0, max));
}

function profileEntryMarkdown(entry) {
  const link = `[[${String(entry.path || "").replace(/\.md$/i, "")}]]`;
  const kindLabel = MEMORY_KINDS[entry.kind] || entry.type || "记忆";
  const proj = entry.project ? ` [${entry.project}]` : "";
  const day = entry.eventDate || entry.date || "—";
  return `- ${day} · **${kindLabel}**${proj}：${entry.text} → ${link}`;
}

// 原生 Markdown 常驻画像投影：汇总 Static 常驻画像、近 14 天 Dynamic 上下文与可置顶候选。
export function renderMemoryProfileNote(entries = [], { at = "", hitStats = null, nowMs = Date.now() } = {}) {
  const stamp = at || new Date().toISOString().slice(0, 16).replace("T", " ");
  const profile = selectMemoryProfile(entries, {
    maxStatic: 12,
    maxDynamic: 6,
    maxChars: 2400,
    hitStats,
    nowMs,
  });
  const candidates = suggestProfileCandidates(entries, { max: 8, nowMs });
  return [
    "# 常驻画像",
    "",
    `Static ${profile.staticEntries.length} 条 · Dynamic ${profile.dynamicEntries.length} 条 · 候选建议 ${candidates.length} 条 · 由插件生成（${stamp}）。`,
    "每次派发与 DeepSeek Harness Hook 首轮自动注入 Static（稳定 KV Cache 前缀）；可在记忆看板点击 `★` 或在卡片 frontmatter 设置 `always_inject: true` 与 `verified: true`。",
    "",
    "## 常驻画像（Static · 每次对话稳定注入）",
    "",
    ...(profile.staticEntries.length
      ? profile.staticEntries.map(profileEntryMarkdown)
      : ["- （暂无已确认的常驻条目；可从下方候选或记忆看板点选 `★` 置顶）"]),
    "",
    "## 近期活跃上下文（Dynamic · 近 14 天）",
    "",
    ...(profile.dynamicEntries.length
      ? profile.dynamicEntries.map(profileEntryMarkdown)
      : ["- （近 14 天暂无活跃记忆）"]),
    "",
    "## 常驻画像候选建议（尚未置顶）",
    "",
    ...(candidates.length
      ? candidates.map(profileEntryMarkdown)
      : ["- （暂无额外候选）"]),
    "",
  ].join("\n");
}

function inferMemoryKind(text = "", hint = "") {
  const h = String(hint || "").trim().toLowerCase();
  if (MEMORY_KINDS[h]) return h;
  if (KIND_BY_LABEL[hint]) return KIND_BY_LABEL[hint];
  const s = String(text || "");
  if (/（待验证|待验证推断|待验证）|\b(?:hypothesis|unverified)\b/i.test(s) || /^(?:用户)?推断[，：:\s]/.test(s)) return "pattern";
  if (/偏好|喜欢|不喜欢|反感|倾向|习惯|要求|严禁|不买|宁可|优先|\b(?:prefer|prefers|wants|always|never)\b/i.test(s)) return "preference";
  if (/经验|教训|踩坑|必须|应当|切忌|避免|方案|架构|系统中|在\s*[A-Za-z\u4e00-\u9fff]+\s*中[，,]/i.test(s)) return "lesson";
  return "fact";
}

// 兼容直接扔进 Claude 导出的 memories-*.json（展开里面的 memory_files）或普通 Markdown 文档。
export function expandImportedDocs(docs = []) {
  const out = [];
  for (const doc of docs || []) {
    if (!doc || typeof doc.content !== "string") continue;
    const name = String(doc.name || doc.path || "未命名.md");
    if (name.toLowerCase().endsWith(".json")) {
      try {
        const data = JSON.parse(doc.content);
        if (Array.isArray(data?.memory_files)) {
          for (const mf of data.memory_files) {
            if (mf && typeof mf.content === "string" && mf.content.trim()) {
              const date = /^\d{4}-\d{2}-\d{2}/.exec(String(mf.updated_at || ""))?.[0] || doc.date || "";
              out.push({ name: String(mf.path || name).replace(/^\/+/, ""), path: String(mf.path || name).replace(/^\/+/, ""), content: mf.content, date });
            }
          }
          continue;
        }
      } catch { /* 非 JSON 或结构不同则按普通文本回退 */ }
    }
    out.push({ name, path: String(doc.path || name), content: doc.content, date: doc.date || "" });
  }
  return out;
}

// 解析标准 ZIP（如 Claude 导出的 memories-000.zip）内的 .md / .json / .txt 文本，无需外部命令或第三方库。
export function unzipTextEntries(bytes) {
  const buf = Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);
  const out = [];
  let offset = 0;
  while (offset + 30 <= buf.length && buf.readUInt32LE(offset) === 0x04034b50) {
    const flags = buf.readUInt16LE(offset + 6);
    const method = buf.readUInt16LE(offset + 8);
    const compSize = buf.readUInt32LE(offset + 18);
    const nameLen = buf.readUInt16LE(offset + 26);
    const extraLen = buf.readUInt16LE(offset + 28);
    const dataStart = offset + 30 + nameLen + extraLen;
    if ((flags & 0x08) !== 0 || dataStart + compSize > buf.length) break;
    const rawName = buf.subarray(offset + 30, offset + 30 + nameLen).toString("utf8");
    const name = rawName.replace(/\\/g, "/");
    const raw = buf.subarray(dataStart, dataStart + compSize);
    offset = dataStart + compSize;
    if (!name || name.endsWith("/") || !/\.(?:md|markdown|txt|json)$/i.test(name)) continue;
    try {
      const content = (method === 0 ? raw : method === 8 ? inflateRawSync(raw) : null)?.toString("utf8");
      if (content && content.trim()) out.push({ name, path: name, content });
    } catch { /* 跳过损坏条目 */ }
  }
  return out;
}

export async function readDroppedBrowserFiles(fileList) {
  const docs = [];
  for (const file of Array.from(fileList || [])) {
    if (!file) continue;
    const name = String(file.name || "未命名.md");
    const date = file.lastModified ? new Date(file.lastModified).toISOString().slice(0, 10) : "";
    if (/\.zip$/i.test(name) && typeof file.arrayBuffer === "function") {
      for (const entry of unzipTextEntries(await file.arrayBuffer())) {
        docs.push({ ...entry, date });
      }
      continue;
    }
    if (!/\.(?:md|markdown|txt|json)$/i.test(name) || typeof file.text !== "function") continue;
    const content = await file.text();
    if (content && content.trim()) docs.push({ name, path: name, content, date });
  }
  return expandImportedDocs(docs);
}

// 模式 A（0 Token 规则拆条）：支持单条记忆文件、旧版长列表、Claude [stated] 导出与普通 Markdown 列表。
export function parseMarkdownToMemories(docs = [], { defaultDate = "" } = {}) {
  const fallbackDay = /^\d{4}-\d{2}-\d{2}$/.test(defaultDate) ? defaultDate : new Date().toISOString().slice(0, 10);
  const expanded = expandImportedDocs(docs);
  const out = [], seen = new Set();
  const push = (item) => {
    const text = oneLine(item.text);
    if (!text || text.length < 4 || text.length > 500) return;
    const id = item.id || memoryIdOf(text);
    if (seen.has(id) || seen.has(memoryIdOf(text))) return;
    seen.add(id);
    seen.add(memoryIdOf(text));
    const kind = MEMORY_KINDS[item.kind] ? item.kind : inferMemoryKind(text, item.kind);
    const date = /^\d{4}-\d{2}-\d{2}/.exec(String(item.date || ""))?.[0] || fallbackDay;
    out.push({
      id,
      kind,
      type: MEMORY_KINDS[kind],
      text,
      state: MEMORY_STATES.includes(item.state) ? item.state : "有效",
      date,
      sources: Array.isArray(item.sources) && item.sources.length ? item.sources : item.source ? [item.source] : [],
    });
  };

  for (const doc of expanded) {
    const raw = String(doc.content || "");
    const single = parseMemoryFile(raw);
    if (single) {
      push({ ...single, date: single.date || doc.date });
      continue;
    }
    const { lines, fmLines, end } = sliceFrontmatter(raw);
    let bodyStart = 0, fmDate = doc.date || "";
    if (fmLines && end > 0) {
      bodyStart = end + 1;
      for (const l of fmLines) {
        const m = /^(?:date|updated_at|created_at|synced_at):\s*"?(\d{4}-\d{2}-\d{2})/.exec(l.trim());
        if (m) { fmDate = m[1]; break; }
      }
    }
    const label = String(doc.path || doc.name || "外部导入").replace(/\\/g, "/").replace(/\.md$/i, "");
    const srcRef = label.includes("/") && !label.startsWith("http") ? `[[${label}]]` : label;
    let inFence = false, extractedFromDoc = 0;

    for (let i = bodyStart; i < lines.length; i++) {
      const line = lines[i];
      if (/^\s*(?:`{3,}|~{3,})/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      if (/^\s+-\s+(?:状态|来源)：/.test(line)) continue;
      const legacy = /^- \*\*(事实|偏好|待验证规律|项目经验)\*\*：(.+?)(?: \^dream-[a-f0-9]+)?$/.exec(line.trim());
      if (legacy) {
        let j = i + 1, state = "有效";
        const sources = [];
        while (j < lines.length && /^\s+\S/.test(lines[j])) {
          const st = /^\s+-\s+状态：(有效|已拒绝|已被替代)/.exec(lines[j]);
          const sr = /^\s+-\s+来源：(.*)$/.exec(lines[j]);
          if (st) state = st[1];
          if (sr && sr[1].trim()) sources.push(sr[1].trim());
          j++;
        }
        push({ kind: KIND_BY_LABEL[legacy[1]] || "fact", text: legacy[2], state, date: fmDate, sources: sources.length ? sources : [`${srcRef}（第 ${i + 1} 行）；原文：${oneLine(legacy[2])}`] });
        extractedFromDoc++;
        i = j - 1;
        continue;
      }
      const bullet = /^\s*(?:[-*+]|\d+[.)])\s+(.+)$/.exec(line);
      if (!bullet) continue;
      let text = bullet[1].trim().replace(/\s+\^[A-Za-z0-9-]+$/, "").trim();
      if (!text || /^[-_*]{3,}$/.test(text) || /^⤴\s+\[\[/.test(text)) continue;
      let hint = "";
      const tagMatch = /^\[([A-Za-z_\u4e00-\u9fff-]+)\]\s*(.+)$/.exec(text);
      if (tagMatch) {
        hint = tagMatch[1];
        text = tagMatch[2].trim();
      }
      const boldKind = /^\*\*(事实|偏好|待验证规律|项目经验)\*\*[：:]\s*(.+)$/.exec(text);
      if (boldKind) {
        hint = boldKind[1];
        text = boldKind[2].trim();
      }
      if (text.length < 6) continue;
      push({
        kind: inferMemoryKind(text, hint),
        text,
        date: fmDate,
        source: `${srcRef}（第 ${i + 1} 行）；原文：${oneLine(text).slice(0, 240)}`,
      });
      extractedFromDoc++;
    }

    if (!extractedFromDoc) {
      const paragraphs = lines
        .slice(bodyStart)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#") && !l.startsWith("<!--") && !/^[-_*]{3,}$/.test(l));
      if (paragraphs.length === 1 && paragraphs[0].length >= 6 && paragraphs[0].length <= 400) {
        push({
          kind: inferMemoryKind(paragraphs[0]),
          text: paragraphs[0],
          date: fmDate,
          source: `${srcRef}；原文：${oneLine(paragraphs[0]).slice(0, 240)}`,
        });
      }
    }
  }
  return out;
}

// 就地向 YAML frontmatter 列表字段追加去重后的双链（自动加引号），保留其它字段与正文不变。
export function appendFrontmatterLinks(raw, key, links = []) {
  const cleanLinks = (Array.isArray(links) ? links : [links]).map(oneLine).filter(Boolean);
  if (!cleanLinks.length) return null;
  const { text, fmLines, bodyLines } = sliceFrontmatter(raw);
  if (!fmLines) return null;

  const { keyStart, keyEnd, scalarVal, existing } = locateFrontmatterKey(fmLines, key);
  const seen = new Set(existing.map((v) => (normalizeLinkName(v) || oneLine(v)).toLowerCase()).filter(Boolean));
  const toAdd = [];
  for (const link of cleanLinks) {
    const norm = (normalizeLinkName(link) || link).toLowerCase();
    if (!norm || seen.has(norm)) continue;
    seen.add(norm);
    toAdd.push(link);
  }
  if (!toAdd.length) return null;

  const nextFm = fmLines.slice();
  if (keyStart >= 0) {
    if (scalarVal && keyEnd === keyStart + 1) {
      const merged = [scalarVal, ...toAdd].map((v) => `  - ${yamlStr(v)}`);
      nextFm.splice(keyStart, 1, `${key}:`, ...merged);
    } else {
      nextFm.splice(keyEnd, 0, ...toAdd.map((v) => `  - ${yamlStr(v)}`));
    }
  } else {
    nextFm.push(`${key}:`, ...toAdd.map((v) => `  - ${yamlStr(v)}`));
  }

  const out = ["---", ...nextFm, "---", ...bodyLines].join("\n");
  return out === text ? null : out;
}

export function removeFrontmatterLinks(raw, key, targets = []) {
  const cleanTargets = new Set(
    (Array.isArray(targets) ? targets : [])
      .map((l) => (normalizeLinkName(l) || oneLine(l)).toLowerCase())
      .filter(Boolean),
  );
  if (!cleanTargets.size) return null;
  const { text, fmLines, bodyLines } = sliceFrontmatter(raw);
  if (!fmLines) return null;

  const { keyStart, keyEnd, existing } = locateFrontmatterKey(fmLines, key);
  if (keyStart < 0) return null;
  const kept = existing.filter((v) => !cleanTargets.has((normalizeLinkName(v) || oneLine(v)).toLowerCase()));
  if (kept.length === existing.length) return null;
  const nextFm = fmLines.slice();
  if (!kept.length) {
    nextFm.splice(keyStart, keyEnd - keyStart);
  } else {
    nextFm.splice(keyStart, keyEnd - keyStart, `${key}:`, ...kept.map((v) => `  - ${yamlStr(v)}`));
  }
  const out = ["---", ...nextFm, "---", ...bodyLines].join("\n");
  return out === text ? null : out;
}

// 区分「库内日记/笔记可补 ^mem-* 锚点」与「外部导入/MCP 无库内原文免补锚」。
export function classifyAnchorStatus(entry = {}, { existsInVault = null } = {}) {
  const sources = Array.isArray(entry?.sources)
    ? entry.sources.map((s) => String(s || "").trim()).filter(Boolean)
    : [];
  if (!sources.length) {
    return { hasSources: false, anchored: false, unanchoredVault: false, externalImportOnly: false };
  }
  let anchoredCount = 0;
  let unanchoredVaultCount = 0;
  let externalCount = 0;
  for (const s of sources) {
    if (/^\[\[[^\]|#]+#\^[A-Za-z0-9-]+\]\]/.test(s)) {
      anchoredCount++;
      continue;
    }
    const m = /^\[\[([^\]|#]+)\]\]/.exec(s);
    if (m) {
      const target = m[1].trim();
      let anchorable = false;
      if (entry?.provenance === "import") {
        anchorable = typeof existsInVault === "function" && Boolean(existsInVault(target));
      } else if (typeof existsInVault === "function") {
        anchorable = Boolean(existsInVault(target)) || s.includes("用户日志") || s.includes("AI 记录");
      } else {
        anchorable = true;
      }
      if (anchorable) unanchoredVaultCount++;
      else externalCount++;
    } else {
      externalCount++;
    }
  }
  return {
    hasSources: true,
    anchored: unanchoredVaultCount === 0 && anchoredCount > 0,
    unanchoredVault: unanchoredVaultCount > 0,
    externalImportOnly: unanchoredVaultCount === 0 && anchoredCount === 0 && externalCount > 0,
  };
}
