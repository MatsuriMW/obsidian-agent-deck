// Pure memory tokenization, scoring, domain-routing, and privacy-gate helpers.
// Zero Obsidian/DOM/IO dependencies so core logic is testable and reusable.

export const MIN_MEMORY_OVERLAP = 2;

const COMMON_LATIN = new Set([
  "the", "and", "for", "are", "was", "were", "you", "can", "could", "did", "does", "had", "has", "how",
  "who", "why", "would", "should", "its", "our", "not", "but", "out", "too", "about", "please",
  "an", "as", "at", "be", "by", "do", "if", "in", "is", "it", "me", "my", "of", "on", "or", "so", "to", "up", "us", "we",
]);

export const STOP_LATIN = new Set([
  "this", "that", "with", "from", "have", "will", "your", "they", "them", "what", "when", "where", "which",
  "into", "onto", "only", "also", "more", "most", "some", "such", "than", "then", "very", "just", "like",
  "make", "made", "need", "used", "using", "work", "done", "todo", "doing", "note", "notes", "file", "files",
  "code", "test", "tests", "task", "tasks", "mode", "user", "agent", "agents", "claude", "codex", "obsidian",
  "plugin", "true", "false", "null", "none", "json", "markdown",
]);

export const STOP_CJK = new Set([
  "用户", "可以", "需要", "通过", "进行", "使用", "一个", "没有", "不是", "这个", "那个", "如果", "因为",
  "所以", "以及", "或者", "相关", "目前", "当前", "问题", "内容", "记录", "建议", "提出", "认为", "觉得",
  "自己", "我们", "他们", "设置", "怎么", "如何", "什么", "哪些", "这样", "那样", "已经", "仍然", "还是",
  "虽然", "但是", "不过", "而且", "并且", "只是", "就是", "关于", "对于", "时候", "地方", "方面", "情况",
  "方式", "方法", "作为", "成为", "因此", "从而", "避免", "确保", "应当", "必须", "应该", "一下", "一些",
  "这些", "那些", "同时", "另外", "其余", "其他", "所有", "全部",
]);

const HYBRID_TERM_RE = /[a-z]\s*[\u4e00-\u9fff]/gi;
const TOKEN_RE = /[a-z0-9_-]{2,}|[\u4e00-\u9fff]+/g;

// 提取原始词元：中文按二元组，拉丁词按 >=2 字符，另保留「单字母+中文」（如 A股 / B站 / C端）。
export function rawTerms(value) {
  const s = String(value || "");
  const out = new Set();
  for (const w of s.toLowerCase().match(TOKEN_RE) || []) {
    if (/^[\u4e00-\u9fff]/.test(w)) {
      const chars = [...w];
      for (let i = 1; i < chars.length; i++) out.add(chars[i - 1] + chars[i]);
    } else {
      out.add(w);
    }
  }
  for (const m of s.matchAll(HYBRID_TERM_RE)) {
    if (m.index > 0 && /[a-z0-9]/i.test(s[m.index - 1])) continue;
    out.add(m[0].replace(/\s+/g, "").toLowerCase());
  }
  return out;
}

// 过滤高频虚词，避免跨记忆噪音命中；若全被过滤则回退保留原词。
export function terms(value) {
  const raw = rawTerms(value);
  if (!raw.size) return raw;
  const filtered = new Set([...raw].filter((t) => !STOP_CJK.has(t)));
  return filtered.size ? filtered : raw;
}

export function isHybridTerm(term) {
  return /^[a-z][\u4e00-\u9fff]$/.test(String(term || ""));
}

// 单独一个中文二元词太容易误配（如「设置」「一次」）；
// 但像 esbuild / windows / sqlite 这类 ≥4 字符的非停用英文词元，或「1 个正文词 + 元数据/来源命中」应能召回。
export function isDistinctiveLatinTerm(term) {
  return /^[a-z0-9][a-z0-9_-]{3,}$/.test(term) && !/^\d+$/.test(term) && !STOP_LATIN.has(term);
}

const PRIVATE_FM_KEY_RE = /^(?:["'][^"'\n]+["']|[^\s:#\-?*!&|>%@`[\]{},][^\n:]*?)[ \t]*:(?:[ \t]+(.*)|[ \t]*)$/;
const PRIVATE_FM_MD_RE = /^(?:<!--|`{3,}|~{3,}|>(?:\s|$)|[*+]\s|\d+[.)]\s|#{2,6}\s)/;

export function isPrivateFrontmatter(raw) {
  const lines = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").split("\n");
  if (lines[0]?.trim() !== "---") return false;
  const end = lines.findIndex((l, i) => i > 0 && l.trim() === "---");
  if (end < 0) return false;
  const body = lines.slice(1, end);
  let hasKey = false;
  let openKey = false;
  for (const rawLine of body) {
    const line = rawLine.replace(/\r$/, "");
    if (!line.trim()) continue;
    if (/^\s/.test(line)) { if (!hasKey) return false; continue; }
    const trimmed = line.trim();
    if (trimmed.startsWith("#")) { if (/^#{2,6}\s/.test(trimmed)) return false; continue; }
    if (PRIVATE_FM_MD_RE.test(line)) return false;
    const km = PRIVATE_FM_KEY_RE.exec(line);
    if (km) {
      hasKey = true;
      const v = String(km[1] ?? "").trim();
      openKey = !v || /^[|>][+-]?\d*$/.test(v);
      continue;
    }
    if (/^-(?:\s|$)/.test(line)) { if (!openKey) return false; continue; }
    if (!hasKey) return false;
    openKey = false;
  }
  if (!hasKey) return false;
  for (const line of body) {
    const m = /^(?:private|"private"|'private')\s*:\s*(.+?)\s*$/i.exec(line);
    if (!m) continue;
    let val = m[1].trim();
    if (/^["']/.test(val)) {
      const q = val[0];
      const closeIdx = val.indexOf(q, 1);
      val = closeIdx > 0 ? val.slice(1, closeIdx) : val.slice(1);
    } else {
      val = val.replace(/\s+#.*$/, "");
    }
    return val.trim().toLowerCase() === "true";
  }
  return false;
}

export function normalizeExcludedDirs(dirs = []) {
  const list = Array.isArray(dirs) ? dirs : String(dirs || "").split(/[\n,;]+/);
  return list
    .map((d) => String(d || "").trim().replace(/\\/g, "/").replace(/^\/+|\/+$/g, ""))
    .filter(Boolean);
}

export function createPathExclusion(excludedDirs = [], { caseInsensitive = typeof process !== "undefined" && process.platform === "win32" } = {}) {
  const key = value => caseInsensitive ? value.toLowerCase() : value;
  const dirs = normalizeExcludedDirs(excludedDirs).map(key);
  return notePath => {
    const norm = key(String(notePath || "").trim().replace(/\\/g, "/").replace(/^\/+/, ""));
    return dirs.some(dir => norm === dir || norm.startsWith(dir + "/"));
  };
}

export function isPathExcluded(notePath, excludedDirs, options) {
  return createPathExclusion(excludedDirs, options)(notePath);
}

export function normalizeProjectKey(name) {
  return String(name || "").toLowerCase().replace(/[\s_\-·.]+/g, "");
}

function stripLinkWrap(raw) {
  return String(raw || "").replace(/^\[\[|\]\]$/g, "").split("|")[0].split("#")[0].trim();
}

export function memoryDomainName(value) {
  if (typeof value !== "string") return "";
  return stripLinkWrap(value.trim()).replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "")
    .replace(/[<>\r\n]+/g, " ").trim().slice(0, 40);
}

export function memoryDomainKey(value) {
  return normalizeProjectKey(memoryDomainName(value));
}

function entryMetaTerms(entry) {
  const parts = [];
  if (entry?.project) parts.push(entry.project);
  if (entry?.projectLink) parts.push(stripLinkWrap(entry.projectLink));
  if (Array.isArray(entry?.concepts)) parts.push(...entry.concepts.map(stripLinkWrap));
  if (Array.isArray(entry?.extends)) parts.push(...entry.extends.map(stripLinkWrap));
  if (Array.isArray(entry?.conflictsWith)) parts.push(...entry.conflictsWith.map(stripLinkWrap));
  if (entry?.appliesTo) parts.push(entry.appliesTo);
  if (Array.isArray(entry?.tags)) parts.push(...entry.tags);
  if (entry?.domain) parts.push(entry.domain);
  if (entry?.category) parts.push(entry.category);
  if (entry?.description) parts.push(entry.description);
  if (entry?.type) parts.push(entry.type);
  if (entry?.kind) parts.push(entry.kind);
  for (const src of entry?.sources || []) {
    const m = /^\[\[([^\]|#]+)/.exec(String(src || ""));
    if (m) parts.push(m[1].split("/").pop());
  }
  return terms(parts.join(" "));
}

export function projectScopeTerms(projectName = "", entry = null) {
  const out = new Set();
  for (const raw of [projectName, entry?.project, stripLinkWrap(entry?.projectLink)]) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    for (const w of terms(clean)) out.add(w);
    for (const part of clean.split(/[\s_\-·./]+/)) {
      if (!part) continue;
      for (const w of terms(part)) out.add(w);
    }
  }
  return out;
}

function entryTriggerTerms(entry) {
  const parts = [];
  if (entry?.description) parts.push(entry.description);
  if (Array.isArray(entry?.tags)) parts.push(...entry.tags);
  if (Array.isArray(entry?.concepts)) parts.push(...entry.concepts.map(stripLinkWrap));
  return terms(parts.join(" "));
}

const TECH_DOMAINS = new Set(["engineering", "code", "dev", "build", "cross-platform", "readers", "ops", "infra", "software", "tech"]);
const LIFE_DOMAINS = new Set(["life", "health", "personal", "lifestyle", "family", "travel", "finance", "diet", "sleep"]);
const PERSONAL_LIFE_RE = /(睡眠|作息|座驾|汽车|轮毂|健身|体重|饮食|咖啡|买房|红利股|老登股|消费板块|旅游|家人|父母|恋爱|婚姻|星座|\br90\b)/i;
export const PROPOSAL_ONLY_RE = /(?:尚未实施|未实施|仍待.{0,12}验证|尚未验证|不能视为已验证|未说明是否实测|未经验证的推断|(?:只|仅)完成改造.{0,16}待.{0,8}验证)/;

export function isMemoryStale(entry, nowMs = Date.now()) {
  return [entry?.staleAfter, entry?.validUntil].some((date) => {
    const raw = String(date || "").trim();
    return /^\d{4}-\d{2}-\d{2}$/.test(raw) && nowMs >= Date.parse(raw) + 86400000;
  });
}

// 有效事件时间轴：优先取合法事件实际发生日期 eventDate，缺省或非法日期时安全回退入库 date。
export function effectiveMemoryDate(entry) {
  const ev = String(entry?.eventDate || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(ev) && Number.isFinite(Date.parse(ev))) return ev;
  const d = String(entry?.date || "").trim();
  return /^\d{4}-\d{2}-\d{2}$/.test(d) && Number.isFinite(Date.parse(d)) ? d : "";
}

export function deriveTrustLevel(entry) {
  if (!entry) return "unverified";
  const verifiers = [];
  if (Array.isArray(entry.verifiedRecords)) {
    for (const rec of entry.verifiedRecords) {
      const by = typeof rec === "string" ? rec : rec?.by;
      const clean = String(by || "").trim().toLowerCase();
      if (clean) verifiers.push(clean);
    }
  }
  const bySingle = String(entry.verifiedBy || "").trim().toLowerCase();
  if (bySingle) verifiers.push(bySingle);
  if (verifiers.some((v) => v.startsWith("human:"))) return "human-reviewed";
  if (verifiers.length) return "machine-confirmed";
  if (entry.verified === true) return "human-reviewed";
  const prov = String(entry.provenance || "").trim().toLowerCase();
  const gen = String(entry.generatedBy || "").trim().toLowerCase();
  if (prov === "ai-log" || gen === "mcp") return "ai-derived";
  if (prov) return "user-authored";
  const srcs = Array.isArray(entry.sources) ? entry.sources.map((s) => String(s || "")) : [];
  if (srcs.some((s) => s.includes("AI 记录")) && !srcs.some((s) => s.includes("用户日志"))) return "ai-derived";
  if (srcs.length) return "user-authored";
  return "unverified";
}

function isPersonalKind(entry) {
  return entry?.kind === "fact" || entry?.kind === "pattern" || entry?.type === "事实" || entry?.type === "待验证规律";
}

function isLessonKind(entry) {
  return entry?.kind === "lesson" || entry?.type === "项目经验";
}

function isTechDomain(entry) {
  return TECH_DOMAINS.has(String(entry?.domain || "").trim().toLowerCase());
}

function isLifeDomain(entry) {
  return LIFE_DOMAINS.has(String(entry?.domain || "").trim().toLowerCase());
}

// 统计独立语义命中数并标记连续重叠中文二元词，避免单一长词拆分霸占多词计数。
function analyzeTextHits(text, wanted) {
  const s = String(text || "").toLowerCase();
  const cjkOverlapped = new Set();
  const cjkNonOverlapped = new Set();
  const nonCjkHits = new Set();
  const raw = rawTerms(s);
  for (const w of wanted || []) {
    if (!STOP_CJK.has(w) && !/^[\u4e00-\u9fff]{2}$/.test(w) && raw.has(w)) nonCjkHits.add(w);
  }
  let distinctCjk = 0;
  for (const run of s.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    const chars = [...run];
    let lastEnd = -1;
    for (let i = 1; i < chars.length; i++) {
      const bg = chars[i - 1] + chars[i];
      if (!wanted.has(bg) || STOP_CJK.has(bg)) continue;
      if (i - 1 >= lastEnd) {
        distinctCjk++;
        lastEnd = i + 1;
        cjkNonOverlapped.add(bg);
      } else if (!cjkNonOverlapped.has(bg)) {
        cjkOverlapped.add(bg);
      }
    }
  }
  return {
    distinctHits: nonCjkHits.size + distinctCjk,
    overlappedOnly: new Set([...cjkOverlapped].filter((bg) => !cjkNonOverlapped.has(bg))),
  };
}

// 计算逆文档频率（IDF），抑制高频模板词在大量记忆中霸榜。
export function computeIdfMap(entries = []) {
  const df = new Map();
  let n = 0;
  for (const entry of entries || []) {
    if (!entry || entry.private) continue;
    n++;
    const seen = new Set([...terms(entry.text), ...entryMetaTerms(entry)]);
    for (const w of seen) df.set(w, (df.get(w) || 0) + 1);
  }
  const idf = new Map();
  for (const [w, count] of df) idf.set(w, Math.log((n + 1) / (count + 1)) + 1);
  return idf;
}

export const isProposedMemory = (entry) => String(entry?.status || "").trim().toLowerCase() === "proposed";

function matchAliasTrigger(lowerQuery, item) {
  if (!item?.low) return false;
  if (item.isAscii) {
    const esc = item.low.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return new RegExp(`(?:^|[^a-z0-9])${esc}(?![a-z0-9])`, "i").test(lowerQuery);
  }
  return lowerQuery.includes(item.low);
}

// Regular English singular/plural forms supplement exact matches at the existing alias weight.
function alternateNumber(word) {
  if (!/^[a-z]{4,}$/.test(word) || STOP_LATIN.has(word) || /(?:ss|us|is|ous)$/.test(word)
    || ["news", "series", "species", "windows"].includes(word)) return "";
  if (word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (/(?:ches|shes|xes|zes|sses)$/.test(word)) return word.slice(0, -2);
  if (word.endsWith("s")) return word.slice(0, -1);
  if (/(?:ch|sh|x|z)$/.test(word)) return word + "es";
  if (/[^aeiou]y$/.test(word)) return word.slice(0, -1) + "ies";
  return word + "s";
}

// 0-Token 别名查询扩展：命中概念别名时将规范名与同义词元并入补充集合，并保留「触发词→目标概念」归因。
export function expandQueryWithAliases(queryText = "", aliasMap = null, { maxMatches = 4 } = {}) {
  const baseWanted = new Set([...terms(queryText)].filter((word) => !COMMON_LATIN.has(word)));
  const aliasWanted = new Set();
  const aliasHits = new Map();
  for (const word of baseWanted) {
    const alternate = alternateNumber(word);
    if (!alternate || baseWanted.has(alternate) || COMMON_LATIN.has(alternate)) continue;
    aliasWanted.add(alternate);
    aliasHits.set(alternate, `${word}→${alternate}`);
  }
  const matchedAliases = [];
  const triggers = Array.isArray(aliasMap?.triggers) ? aliasMap.triggers : [];
  if (!triggers.length || !String(queryText || "").trim()) {
    return { baseWanted, aliasWanted, aliasHits, matchedAliases };
  }
  const lower = String(queryText || "").toLowerCase();
  for (const item of triggers) {
    if (matchedAliases.length >= maxMatches) break;
    if (!matchAliasTrigger(lower, item)) continue;
    matchedAliases.push(item);
    for (const exp of item.expansions || []) {
      const targetLabel = item.canonical && item.canonical.toLowerCase() !== item.low ? item.canonical : exp;
      const reason = `${item.trigger}→${targetLabel}`;
      for (const w of terms(exp)) {
        if (baseWanted.has(w) || STOP_CJK.has(w) || COMMON_LATIN.has(w)) continue;
        aliasWanted.add(w);
        if (!aliasHits.has(w)) aliasHits.set(w, reason);
      }
    }
  }
  return { baseWanted, aliasWanted, aliasHits, matchedAliases };
}

export function isMemoryVisible(entry, { includeProposed = false } = {}) {
  return Boolean(entry && !entry.private && !entry.glossaryTerm && (includeProposed || (!entry.scopePending && !isProposedMemory(entry))));
}

export function memoryProjectKey(entry) {
  const projectLink = stripLinkWrap(entry?.projectLink).split("#")[0].split("/").pop();
  return normalizeProjectKey(entry?.project || entry?.appliesTo || projectLink?.replace(/\.md$/i, ""));
}

export function memoryInProject(entry, projectName = "") {
  const key = memoryProjectKey(entry);
  return !key || key === normalizeProjectKey(projectName);
}

export function isMemoryCurrent(entry, { includeInactive = false, includeProposed = false, includeStale = false, nowMs = Date.now() } = {}) {
  if (!isMemoryVisible(entry, { includeProposed })) return false;
  const status = String(entry.status || "").trim().toLowerCase();
  if (entry.state === "已拒绝" || status === "rejected") return false;
  if (!includeInactive && ((entry.state && entry.state !== "有效") || status === "deprecated" || status === "superseded" || entry.verdict === "refuted")) return false;
  const from = String(entry.validFrom || "").trim();
  if (!includeInactive && /^\d{4}-\d{2}-\d{2}$/.test(from)) {
    const fromMs = new Date(`${from}T00:00:00`).getTime();
    if (Number.isFinite(fromMs) && nowMs < fromMs) return false;
  }
  return includeStale || !isMemoryStale(entry, nowMs);
}

// 常驻画像选择器：Static 严格限于已人工确认且标记 always_inject 的全局/同项目条目；Dynamic 取近 14 天活跃记忆。
export function selectMemoryProfile(entries = [], {
  projectName = "",
  projectScopedDynamic = false,
  isCodeProject = null,
  excludeIds = null,
  nowMs = Date.now(),
  maxStatic = 6,
  maxDynamic = 4,
  maxChars = 900,
  dynamicWindowDays = 14,
  hitStats = null,
} = {}) {
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const wantProj = normalizeProjectKey(projectName);
  const eligible = [];
  for (const entry of entries || []) {
    if (!isMemoryCurrent(entry, { nowMs }) || excluded.has(entry.id) || !memoryInProject(entry, projectName)) continue;
    eligible.push({ entry, projectMatch: Boolean(wantProj && memoryProjectKey(entry) === wantProj) });
  }
  if (!eligible.length) {
    return { staticEntries: [], dynamicEntries: [], allEntries: [], staticIds: [], dynamicIds: [] };
  }

  const hitCountOf = (id) => Number(hitStats?.[id]?.count || 0);
  const staticPool = eligible
    .filter(({ entry }) => deriveTrustLevel(entry) === "human-reviewed" && entry.alwaysInject === true)
    .sort((a, b) =>
      Number(b.projectMatch) - Number(a.projectMatch)
      || effectiveMemoryDate(b.entry).localeCompare(effectiveMemoryDate(a.entry))
      || String(a.entry.id || "").localeCompare(String(b.entry.id || "")));

  const staticLimitChars = maxDynamic > 0 ? Math.floor(maxChars * 0.65) : maxChars;
  const staticEntries = [];
  const staticIds = new Set();
  let usedChars = 0;
  for (const { entry } of staticPool) {
    if (staticEntries.length >= maxStatic) break;
    const cost = String(entry.text || "").length + 14;
    if (staticEntries.length && usedChars + cost > staticLimitChars) continue;
    if (!staticEntries.length && cost > maxChars) continue;
    staticEntries.push(entry);
    staticIds.add(entry.id);
    usedChars += cost;
  }

  const dynamicPool = eligible
    .filter(({ entry, projectMatch }) => {
      if (staticIds.has(entry.id) || (projectScopedDynamic && wantProj && !projectMatch)) return false;
      const d = effectiveMemoryDate(entry);
      if (!d) return false;
      const ageDays = (nowMs - Date.parse(d)) / 86400000;
      if (!Number.isFinite(ageDays) || ageDays < -1 || ageDays > dynamicWindowDays) return false;
      if (isCodeProject === true && isPersonalKind(entry) && !projectMatch && !isTechDomain(entry)) {
        return false;
      }
      return true;
    })
    .sort((a, b) =>
      Number(b.projectMatch) - Number(a.projectMatch)
      || Number(Boolean(b.entry.verified)) - Number(Boolean(a.entry.verified))
      || effectiveMemoryDate(b.entry).localeCompare(effectiveMemoryDate(a.entry))
      || hitCountOf(b.entry.id) - hitCountOf(a.entry.id));

  const dynamicEntries = [];
  const dynamicIds = [];
  for (const { entry } of dynamicPool) {
    if (dynamicEntries.length >= maxDynamic) break;
    const cost = String(entry.text || "").length + 14;
    if (usedChars + cost > maxChars) continue;
    dynamicEntries.push(entry);
    dynamicIds.push(entry.id);
    usedChars += cost;
  }

  return {
    staticEntries,
    dynamicEntries,
    allEntries: [...staticEntries, ...dynamicEntries],
    staticIds: [...staticIds],
    dynamicIds,
  };
}

export function scoreMemoryEntry(entry, wanted, {
  idf = null,
  projectName = "",
  domainName = "",
  isCodeProject = null,
  nowMs = Date.now(),
  includeStale = false,
  includeInactive = false,
  includeProposed = false,
  allowSingleToken = false,
  universalPenalty = false,
  graphHit = null,
  aliasWanted = null,
  aliasHits = null,
  hitStat = null,
  hitStats = null,
} = {}) {
  const zero = { score: 0, why: [], textHits: [], metaHits: [], projectMatch: false, trust: "unverified", stale: false, distinctHits: 0 };
  if (!entry || (!wanted?.size && !aliasWanted?.size && !graphHit)) return zero;
  const verdict = String(entry.verdict || "").trim().toLowerCase();
  const stale = isMemoryStale(entry, nowMs);
  if (!isMemoryCurrent(entry, { includeInactive, includeProposed, includeStale, nowMs })) return { ...zero, stale };

  const wantProj = normalizeProjectKey(projectName);
  const entryProj = memoryProjectKey(entry);
  const projectMatch = Boolean(wantProj && entryProj === wantProj);
  const scopeTerms = wantProj ? projectScopeTerms(projectName, projectMatch ? entry : null) : null;
  let effectiveWanted = wanted;
  let effectiveAliasWanted = aliasWanted;
  if (scopeTerms?.size && wanted?.size) {
    const nonScope = new Set([...wanted].filter((w) => !scopeTerms.has(w)));
    if (nonScope.size > 0) {
      effectiveWanted = nonScope;
      if (aliasWanted?.size) {
        effectiveAliasWanted = new Set([...aliasWanted].filter((w) => !scopeTerms.has(w)));
      }
    }
  }

  const textTerms = terms(entry.text);
  const textHits = effectiveWanted?.size ? [...textTerms].filter((w) => effectiveWanted.has(w) && !STOP_CJK.has(w)) : [];
  const metaTerms = entryMetaTerms(entry);
  const metaHits = effectiveWanted?.size ? [...metaTerms].filter((w) => effectiveWanted.has(w) && !textTerms.has(w) && !STOP_CJK.has(w)) : [];
  const triggerTerms = entryTriggerTerms(entry);
  const triggerMetaHits = metaHits.filter((w) => triggerTerms.has(w));
  const otherMetaHits = metaHits.filter((w) => !triggerTerms.has(w));
  const aliasTextHits = effectiveAliasWanted?.size ? [...textTerms].filter((w) => effectiveAliasWanted.has(w) && !effectiveWanted?.has(w) && !STOP_CJK.has(w)) : [];
  const aliasMetaHits = effectiveAliasWanted?.size ? [...metaTerms].filter((w) => effectiveAliasWanted.has(w) && !effectiveWanted?.has(w) && !textTerms.has(w) && !STOP_CJK.has(w)) : [];
  const { distinctHits, overlappedOnly } = effectiveWanted?.size ? analyzeTextHits(entry.text, effectiveWanted) : { distinctHits: 0, overlappedOnly: new Set() };

  const wantDomain = memoryDomainKey(domainName);
  const sharedDomainMatch = Boolean(wantDomain && entry.verified && !entryProj
    && (textHits.length || triggerMetaHits.length || aliasTextHits.length) && memoryDomainKey(entry.domain) === wantDomain);

  const hasHybrid = textHits.some(isHybridTerm);
  const hasDistinctiveLatin = textHits.some(isDistinctiveLatinTerm);
  const hasAliasHit = aliasTextHits.length >= 1 || aliasMetaHits.length >= 1;
  const hasTriggerMetaQualified =
    triggerMetaHits.length >= MIN_MEMORY_OVERLAP ||
    triggerMetaHits.some(isDistinctiveLatinTerm) ||
    triggerMetaHits.some(isHybridTerm);
  const lexicalQualified =
    textHits.length >= MIN_MEMORY_OVERLAP ||
    (allowSingleToken && (textHits.length >= 1 || metaHits.length >= 1)) ||
    hasDistinctiveLatin ||
    hasHybrid ||
    hasAliasHit ||
    hasTriggerMetaQualified ||
    (textHits.length >= 1 && metaHits.length >= 1);
  const hasGraph = Boolean(graphHit && Number(graphHit.bonus) > 0);
  const hasHop1Graph = hasGraph && (graphHit.hop === 1 || graphHit.explicitRef === true);
  const hasStrongGraph = hasHop1Graph || Boolean(hasGraph && graphHit.parentEdge === true);
  if (!lexicalQualified && !hasStrongGraph) return zero;

  // 代码项目任务域分流：过滤与代码项目无关的个人生活事实/低重叠私人规律，保留技术设计与 ≥3 独立命中（或一跳图谱连通）的工程设计事实。
  if (isCodeProject === true && isPersonalKind(entry) && !projectMatch && !isTechDomain(entry) && !(wantProj && String(entry.text || "").toLowerCase().includes(wantProj))) {
    if (isLifeDomain(entry) || PERSONAL_LIFE_RE.test(entry.text) || (!hasHop1Graph && distinctHits < 3)) {
      return zero;
    }
  }

  const weightOf = (w) => {
    const base = idf?.get(w) ?? 1;
    const damp = overlappedOnly.has(w) ? 0.5 : 1;
    if (isHybridTerm(w)) return base * 1.4 * damp;
    if (isDistinctiveLatinTerm(w)) return base * 1.15 * damp;
    return base * damp;
  };
  let score =
    textHits.reduce((s, w) => s + weightOf(w), 0)
    + 0.85 * triggerMetaHits.reduce((s, w) => s + weightOf(w), 0)
    + 0.6 * otherMetaHits.reduce((s, w) => s + weightOf(w), 0)
    + 0.75 * aliasTextHits.reduce((s, w) => s + weightOf(w), 0)
    + 0.45 * aliasMetaHits.reduce((s, w) => s + weightOf(w), 0);

  // 多词覆盖加分：防止单高频泛词（如"路径"/"默认"）盖过同时命中多关键词的经验/规则。
  const matchedTerms = new Set([...textHits, ...metaHits]);
  if (effectiveWanted?.size >= 2 && matchedTerms.size >= 2) {
    const coverage = matchedTerms.size / Math.min(effectiveWanted.size, 6);
    score += 1.45 * coverage;
  }

  // 轻度长度归一化，防止长废话条目压过精炼规则。
  score /= 1 + Math.max(0, textTerms.size - 24) * 0.015;
  if (hasGraph) score += textHits.length ? graphHit.bonus * 0.6 : graphHit.bonus;

  const trust = entry.trust || deriveTrustLevel(entry);
  if (trust === "human-reviewed") score *= 1.35;
  else if (trust === "machine-confirmed") score *= 1.12;
  else if (trust === "ai-derived") score *= 0.72;
  if ((entry.kind === "pattern" || entry.type === "待验证规律") && verdict !== "confirmed") score *= 0.85;
  if (!entry.verified && PROPOSAL_ONLY_RE.test(String(entry.text || ""))) score *= 0.42;
  if (stale) score *= 0.35;
  if (sharedDomainMatch) score *= 1.18;
  if (projectMatch) score *= 1.35;
  else if (universalPenalty && wantProj && !entry.project && !entry.appliesTo && !entry.projectLink && (entry.kind === "lesson" || entry.kind === "preference")) score *= 0.85;

  if (isCodeProject === true) {
    if (isLessonKind(entry)) {
      score *= (entryProj && wantProj && !projectMatch) ? 0.55 : 1.2;
    } else if (isPersonalKind(entry)) {
      score *= 0.65;
    }
  } else if (isCodeProject === false) {
    if (!isLessonKind(entry)) score *= 1.15;
  } else if (wantProj && isLessonKind(entry)) {
    score *= 1.15;
  }

  const effDate = effectiveMemoryDate(entry);
  if (effDate) {
    const ageDays = (nowMs - Date.parse(effDate)) / 86400000;
    if (Number.isFinite(ageDays)) {
      if (ageDays <= 90) score += 0.08;
      else if (ageDays > 180) score = Math.max(0.01, score - 0.05);
    }
  }

  const resolvedHitStat = hitStat || (hitStats && entry?.id ? hitStats[entry.id] : null);
  const hitCount = Number(resolvedHitStat?.count || 0);
  if (entry.verified === true && hitCount >= 3) {
    score += Math.min(0.35, Math.log1p(hitCount) * 0.12);
  }

  const aliasWhy = [];
  for (const w of [...aliasTextHits, ...aliasMetaHits]) {
    const reason = aliasHits?.get(w);
    const label = reason ? `别名:${reason}` : `别名:${w}`;
    if (!aliasWhy.includes(label)) aliasWhy.push(label);
    if (aliasWhy.length >= 2) break;
  }
  const why = [...new Set([...textHits, ...metaHits, ...aliasWhy])];
  if (sharedDomainMatch) why.unshift(`同领域:${memoryDomainName(entry.domain)}`);
  if (entry.verified === true && hitCount >= 3) why.push(`高频:${hitCount}`);
  if (projectMatch && (entry.project || entry.appliesTo)) why.push(`项目:${entry.project || entry.appliesTo}`);
  if (hasGraph && graphHit.via) why.push(`图谱:${graphHit.via}`);
  return { score, why, textHits, metaHits, projectMatch, trust, stale, distinctHits };
}

export function scoreMemoryRelevance(entry, wanted, opts = {}) {
  return scoreMemoryEntry(entry, wanted, opts).score;
}

export function pickMemoriesFromEntries(entries = [], text = "", {
  limit = 5,
  maxChars = 1200,
  formatLine = (e) => `- ${e.type || e.kind || ""}：${e.text}`,
  projectName = "",
  domainName = "",
  isCodeProject = null,
  excludeIds = null,
  includeStale = false,
  includeProposed = false,
  nowMs = Date.now(),
  graphHits = null,
  aliasMap = null,
  hitStats = null,
  returnDetails = false,
} = {}) {
  const { baseWanted: wanted, aliasWanted, aliasHits } = expandQueryWithAliases(text, aliasMap);
  const gMap = graphHits instanceof Map ? graphHits : null;
  if (!wanted.size && !aliasWanted.size && !(gMap && gMap.size)) return [];
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const eligible = (entries || []).filter((e) => {
    return isMemoryCurrent(e, { includeProposed, includeStale, nowMs })
      && e.kind && !excluded.has(e.id) && memoryInProject(e, projectName);
  });
  if (!eligible.length) return [];
  const idf = eligible.length >= 6 ? computeIdfMap(eligible) : null;
  const scored = eligible
    .map((entry, index) => {
      const detail = scoreMemoryEntry(entry, wanted, {
        idf,
        projectName,
        domainName,
        isCodeProject,
        includeStale,
        includeProposed,
        nowMs,
        graphHit: gMap ? (gMap.get(entry.id) || null) : null,
        aliasWanted,
        aliasHits,
        hitStats,
      });
      const source = /^\[\[([^\]|]+)\]/.exec(entry.sources?.[0] || "")?.[1] || "";
      return { entry, cost: formatLine(entry).length + 1, source, ...detail, index, used: false };
    })
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || b.index - a.index);
  const out = [];
  const selectedItems = [];
  const sourceCounts = new Map();
  let size = 0;
  let topScore = 0;
  while (out.length < limit) {
    let chosen = null;
    let bestPriority = 0;
    for (const item of scored) {
      if (item.used) continue;
      if (out.length >= 1 && topScore >= 8 && item.score < topScore * 0.22
        && item.distinctHits < 2 && !item.metaHits.length && !gMap?.get(item.entry.id)) {
        item.used = true;
        continue;
      }
      // A second item from the same citation needs stronger evidence than an independent one.
      const sameSourceCount = sourceCounts.get(item.source) || 0;
      const priority = item.score / (1 + 0.25 * sameSourceCount);
      if (priority <= bestPriority) continue;
      const { entry, cost } = item;
      if (size + cost > maxChars) continue;
      const text = String(entry.text || "").trim();
      const termCount = terms(text).size;
      const duplicate = text.length >= 16 && termCount >= 6 && selectedItems.some((prev) => {
        if (prev.text.length < 16 || prev.termCount < 6) return false;
        const sim = memorySimilarity(prev.text, text);
        return sim.containment >= 0.65 || sim.jaccard >= 0.55;
      });
      if (duplicate) { item.used = true; continue; }
      chosen = { item, entry, cost, text, termCount };
      bestPriority = priority;
    }
    if (!chosen) break;
    const { item, entry, cost, text, termCount } = chosen;
    if (!out.length) topScore = item.score;
    item.used = true;
    out.push(returnDetails ? { entry, score: item.score, why: item.why, projectMatch: item.projectMatch, trust: item.trust, stale: item.stale } : entry);
    selectedItems.push({ text, termCount });
    if (item.source) sourceCounts.set(item.source, (sourceCounts.get(item.source) || 0) + 1);
    size += cost;
  }
  return out;
}

// 两条记忆的词面相似度，供体检与巩固去重分组用。
export function memorySimilarity(aText, bText) {
  const a = terms(aText);
  const b = terms(bText);
  if (!a.size || !b.size) return { jaccard: 0, containment: 0, shared: 0 };
  let shared = 0;
  for (const w of a) if (b.has(w)) shared++;
  const union = a.size + b.size - shared;
  const minSize = Math.min(a.size, b.size);
  return {
    jaccard: union ? shared / union : 0,
    containment: minSize ? shared / minSize : 0,
    shared,
  };
}
