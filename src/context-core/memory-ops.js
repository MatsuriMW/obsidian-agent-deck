// Shared Memory operations for CLI, MCP, and runtime contexts.
// Reuses memory-query-core, memory-store, and memory-graph as the single source of truth.

import { loadPublishedEntries } from "./shared-memory.js";
import { cx } from "./lang.js";
import fs from "node:fs";
import path from "node:path";
import { writeAtomicSync } from "../infra/platform.js";
import {
  STOP_LATIN,
  STOP_CJK,
  rawTerms,
  terms,
  isPrivateFrontmatter,
  isPathExcluded,
  deriveTrustLevel,
  effectiveMemoryDate,
  isMemoryStale,
  isProposedMemory,
  computeIdfMap,
  scoreMemoryEntry,
  expandQueryWithAliases,
  selectMemoryProfile,
  normalizeProjectKey,
  memoryDomainKey,
  isMemoryVisible,
  isMemoryCurrent,
  memoryInProject,
  memoryProjectKey,
  memorySimilarity,
  projectScopeTerms,
} from "../core/memory-query-core.js";
import {
  MEMORY_DIR_DEFAULT,
  MEMORY_LOG_FILE,
  MEMORY_RULES_FILE,
  MEMORY_ARCHIVE_SUBDIR,
  MEMORY_KINDS,
  KIND_BY_LABEL,
  STATE_TO_STATUS,
  appendMemoryLogContent,
  deriveProvenance,
  isMemoryEntryFile,
  memoryIdOf,
  parseMemoryFile,
  projectMemoryRevisions,
  serializeMemoryFile,
  classifyAnchorStatus,
} from "../memory-store.js";
import { MEMORY_ID_RE, deriveShortMemoryTitle, expandExtendsMemories, normalizeLinkName } from "../memory-graph.js";
export { MEMORY_ID_RE };
import {
  resolveVault,
  readPluginConfig,
  memoryDirOf,
  sharedMemoryDirOf,
  excludedDirsOf,
  isCaseInsensitiveFs,
  isPathContainedIn,
  normalizeRelPath,
  readVaultFileStrict,
  realPathSafe,
} from "./config.js";

export {
  MEMORY_DIR_DEFAULT,
  MEMORY_LOG_FILE,
  MEMORY_RULES_FILE,
  MEMORY_ARCHIVE_SUBDIR,
  STOP_LATIN,
  STOP_CJK,
  rawTerms,
  terms,
  deriveProvenance,
  deriveTrustLevel,
  effectiveMemoryDate,
  isMemoryStale,
  classifyAnchorStatus,
  resolveVault,
  readPluginConfig,
  memoryDirOf,
  sharedMemoryDirOf,
  excludedDirsOf,
};

export const MAX_OUTPUT = 6000;
export const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const LABEL_BY_KIND = MEMORY_KINDS;
const TRUST_ALIASES = {
  human: "human-reviewed",
  "human-reviewed": "human-reviewed",
  machine: "machine-confirmed",
  "machine-confirmed": "machine-confirmed",
  user: "user-authored",
  "user-authored": "user-authored",
  ai: "ai-derived",
  "ai-derived": "ai-derived",
};

const normProject = normalizeProjectKey;
const stripLink = (raw) => normalizeLinkName(raw);
export const sourceLink = (raw) => (/^\[\[[^\]]+\]\]/.exec(String(raw || "").trim()) || [])[0] || "";
export const linkTarget = (link) => String(link || "").replace(/^\[\[|\]\]$/g, "").split("#")[0].trim();

export function parseMemory(content) {
  const parsed = parseMemoryFile(content);
  if (!parsed) return null;
  if (!parsed.sourceNotes?.length && parsed.sources?.length) {
    parsed.sourceNotes = parsed.sources.map(sourceLink).filter(Boolean);
  }
  return parsed;
}

export function countArchivedMemories(vault, opts = {}) {
  const archiveDir = path.join(memoryDirOf(vault, opts), MEMORY_ARCHIVE_SUBDIR);
  try {
    return fs.readdirSync(archiveDir).filter((n) => /\.md$/i.test(n)).length;
  } catch {
    return 0;
  }
}

const MEM_CACHE = new Map();

export function clearMemoryCache() {
  MEM_CACHE.clear();
}

export { isProposedMemory };

/**
 * @param {string} vault
 * @param {{ includeArchived?: boolean, scope?: string, configDir?: string, bypassCache?: boolean }} [opts]
 */
export function loadMemories(vault, { includeArchived = false, scope = "all", configDir = "", bypassCache = false } = {}) {
  /** @type {"all" | "shared"} */
  const normScope = String(scope || "").trim().toLowerCase() === "shared" ? "shared" : "all";
  const dir = normScope === "shared"
    ? sharedMemoryDirOf(vault, { configDir })
    : memoryDirOf(vault, { configDir });
  const realVault = realPathSafe(vault);
  const realDir = realPathSafe(dir);
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  if (!isPathContainedIn(realVault, realDir, { caseInsensitive })) {
    return { dir, entries: [] };
  }
  const relDir = normalizeRelPath(path.relative(realVault, realDir));

  const excluded = excludedDirsOf(vault, { configDir });
  if (isPathExcluded(relDir, excluded, { caseInsensitive })) return { dir, entries: [] };
  if (normScope === "shared") return { dir, entries: projectMemoryRevisions(loadPublishedEntries(dir)) };
  let names = [];
  try {
    const dirLst = fs.lstatSync(dir);
    if (dirLst.isSymbolicLink() || !dirLst.isDirectory()) return { dir, entries: [] };
    names = fs.readdirSync(dir).filter(isMemoryEntryFile);
  } catch {
    return { dir, entries: [] };
  }

  const cacheKey = `${realVault}|${realDir}|${normScope}|${includeArchived ? 1 : 0}`;
  const prevCache = !bypassCache ? MEM_CACHE.get(cacheKey)?.files : null;
  const nextFiles = new Map();
  let cacheHits = 0;
  let cacheMisses = 0;

  const loadFolder = (folderAbs, folderRel, archived = false, fileNames = []) => {
    const out = [];
    for (const name of [...fileNames].sort()) {
      const abs = path.join(folderAbs, name);
      try {
        const lst = fs.lstatSync(abs);
        if (lst.isSymbolicLink() || !lst.isFile()) continue;
        const relPath = folderRel ? `${folderRel}/${name}` : name;
        // Sync clients may preserve both size and mtime across a privacy change.
        const raw = readVaultFileStrict(vault, relPath, { realVault });
        const cached = prevCache?.get(abs);
        if (cached?.raw === raw) {
          cacheHits++;
          nextFiles.set(abs, cached);
          out.push(cached.entry);
          continue;
        }
        cacheMisses++;
        if (isPrivateFrontmatter(raw)) continue;
        const parsed = parseMemory(raw);
        if (!parsed || parsed.private) continue;
        const entry = { ...parsed, name: name.replace(/\.md$/i, ""), path: abs, ...(archived ? { archived: true } : {}) };
        nextFiles.set(abs, { raw, entry });
        out.push(entry);
      } catch { /* skip unreadable, symlink, or out-of-vault entry */ }
    }
    return out;
  };

  const entries = loadFolder(dir, relDir, false, names);
  if (includeArchived) {
    const archiveDir = path.join(dir, MEMORY_ARCHIVE_SUBDIR);
    let archNames = [];
    try {
      const archLst = fs.lstatSync(archiveDir);
      if (!archLst.isSymbolicLink() && archLst.isDirectory() && isPathContainedIn(realDir, realPathSafe(archiveDir), { caseInsensitive })) {
        archNames = fs.readdirSync(archiveDir).filter((n) => /\.md$/i.test(n));
      }
    } catch {
      archNames = [];
    }
    if (archNames.length) {
      const archRel = relDir ? `${relDir}/${MEMORY_ARCHIVE_SUBDIR}` : MEMORY_ARCHIVE_SUBDIR;
      entries.push(...loadFolder(archiveDir, archRel, true, archNames));
    }
  }

  if (MEM_CACHE.size >= 32 && !MEM_CACHE.has(cacheKey)) MEM_CACHE.clear();
  MEM_CACHE.set(cacheKey, { files: nextFiles });
  return { dir, entries: projectMemoryRevisions(entries), cacheStats: { hits: cacheHits, misses: cacheMisses, total: cacheHits + cacheMisses } };
}

export const visibleMemories = (entries, opts) => entries.filter((e) => isMemoryVisible(e, opts));
export const activeMemories = (entries, opts) => entries.filter((e) => isMemoryCurrent(e, { ...opts, includeStale: true }));

export function buildMemoryProfile(entries = [], {
  projectName = "",
  projectScopedDynamic = false,
  isCodeProject = null,
  maxStatic = 6,
  maxDynamic = 4,
  maxChars = 900,
  dynamicWindowDays = 14,
  hitStats = null,
  nowMs = Date.now(),
} = {}) {
  return selectMemoryProfile(entries, {
    projectName,
    projectScopedDynamic,
    isCodeProject,
    maxStatic,
    maxDynamic,
    maxChars,
    dynamicWindowDays,
    hitStats,
    nowMs,
  });
}

export function formatProfile(profile = {}, { projectName = "", lang = "zh" } = {}) {
  const isEn = lang === "en";
  const t = (zh, en) => cx(lang, zh, en);
  const statics = Array.isArray(profile.staticEntries) ? profile.staticEntries : [];
  const dynamics = Array.isArray(profile.dynamicEntries) ? profile.dynamicEntries : [];
  const head = projectName
    ? t(`用户记忆画像（项目作用域：${projectName}）`, `User Memory Profile (project scope: ${projectName})`)
    : t("用户记忆画像", "User Memory Profile");
  if (!statics.length && !dynamics.length) {
    return `${head}\n${t("（暂无已标记 always_inject 且已确认的常驻条目，且近 14 天暂无活跃记忆；可在记忆审阅或 frontmatter 添加 always_inject: true）", "(No confirmed always_inject static entries and no active memories in the last 14 days; add always_inject: true in memory review or frontmatter.)")}`;
  }
  const rows = [head];
  if (statics.length) {
    rows.push("", t(`常驻偏好与原则（Static · ${statics.length} 条）：`, `Static Preferences & Principles (${statics.length}):`));
    for (const e of statics) {
      const proj = e.project ? ` [${e.project}]` : "";
      const kindLbl = isEn ? (e.kind || e.type) : (e.type || e.kind);
      rows.push(`- [${kindLbl}]${proj} ${e.text} (${e.id})`);
    }
  }
  if (dynamics.length) {
    rows.push("", t(`近期活跃上下文（Dynamic · 近 14 天 · ${dynamics.length} 条）：`, `Recent Active Context (last 14 days · ${dynamics.length}):`));
    for (const e of dynamics) {
      const proj = e.project ? ` [${e.project}]` : "";
      const kindLbl = isEn ? (e.kind || e.type) : (e.type || e.kind);
      rows.push(`- ${e.date || ""} [${kindLbl}]${e.verified ? " ✓" : ""}${proj} ${e.text} (${e.id})`);
    }
  }
  return rows.join("\n");
}

export function searchMemories(entries, query, k = 5, { kind = "", project = "", domain = "", domainName = "", isCodeProject = null, verifiedOnly = false, includeStale = false, includeInactive = false, includeProposed = false, trust = "", aliasMap = null, excludeIds = null, hitStats = null, nowMs = Date.now(), automatic = false } = {}) {
  const { baseWanted: wanted, aliasWanted, aliasHits } = expandQueryWithAliases(query, aliasMap);
  if (!wanted.size && !aliasWanted.size) return [];
  const wantKind = KIND_BY_LABEL[kind] || kind;
  const wantProj = normProject(project);
  const wantDomain = memoryDomainKey(domain);
  const wantTrust = TRUST_ALIASES[String(trust || "").trim().toLowerCase()] || "";
  const excluded = excludeIds instanceof Set ? excludeIds : new Set(Array.isArray(excludeIds) ? excludeIds : []);
  const pool = entries.filter((e) => {
    if (!isMemoryCurrent(e, { includeProposed, includeInactive, includeStale, nowMs }) || excluded.has(e.id)) return false;
    if (wantKind && e.kind !== wantKind) return false;
    if (wantDomain && memoryDomainKey(e.domain) !== wantDomain) return false;
    if (verifiedOnly && !e.verified) return false;
    if (wantTrust && (e.trust || deriveTrustLevel(e)) !== wantTrust) return false;
    if ((automatic || wantProj) && !memoryInProject(e, project)) return false;
    return true;
  });
  if (!pool.length) return [];
  const idf = pool.length >= 6 ? computeIdfMap(pool) : null;
  const singleTokenQuery = wanted.size === 1;
  const shortCjkQuery = wanted.size <= 2 && [...wanted].every((w) => /^[\u4e00-\u9fff]{2}$/.test(w));
  const allowSingleToken = singleTokenQuery || shortCjkQuery;
  const lowQuery = String(query || "").toLowerCase();
  const scopeTerms = wantProj ? projectScopeTerms(project) : null;
  const hasTaskTokens = Boolean(scopeTerms?.size && [...wanted].some((w) => !scopeTerms.has(w)));
  const graphHits = new Map();
  for (const entry of pool) {
    const entryConceptLabels = [
      ...(entry.concepts || []).map(stripLink),
      ...(entry.projectLink ? [stripLink(entry.projectLink)] : []),
    ].filter(Boolean);
    const conceptMatch = entryConceptLabels.find((c) => {
      if (hasTaskTokens && (normProject(c) === wantProj || scopeTerms?.has(c.toLowerCase()))) return false;
      const lc = c.toLowerCase();
      return lc.length >= 2 && (/^[a-z0-9_.-]+$/.test(lc)
        ? new RegExp(`(?:^|[^a-z0-9])${lc.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![a-z0-9])`, "i").test(lowQuery)
        : lowQuery.includes(lc));
    });
    if (conceptMatch) graphHits.set(entry.id, { hop: 1, explicitRef: true, bonus: 3.0, via: conceptMatch });
  }
  const score = (entry) => {
    const detail = scoreMemoryEntry(entry, wanted, {
      idf,
      projectName: project,
      domainName,
      isCodeProject,
      nowMs,
      includeStale,
      includeInactive,
      includeProposed,
      allowSingleToken,
      universalPenalty: Boolean(wantProj),
      aliasWanted,
      aliasHits,
      hitStats,
      graphHit: graphHits.get(entry.id),
    });
    return { entry, why: detail.why, score: detail.score };
  };
  const rank = (a, b) => b.score - a.score
    || effectiveMemoryDate(b.entry).localeCompare(effectiveMemoryDate(a.entry))
    || String(a.entry.name || a.entry.id).localeCompare(String(b.entry.name || b.entry.id));
  const limit = Math.max(1, Math.min(20, Number(k) || 5));
  const seeds = pool.map(score).filter((hit) => hit.score > 0).sort(rank).slice(0, limit);
  const before = graphHits.size;
  expandExtendsMemories(pool, graphHits, { seedEntryIds: seeds.map(({ entry }) => entry.id), limit: 4 });
  const ranked = graphHits.size > before ? pool.map(score).filter((hit) => hit.score > 0).sort(rank) : seeds;
  return ranked.slice(0, limit).map(({ entry, why }) => ({ entry, why }));
}

export const inDateRange = (entry, { since = "", until = "" } = {}) => {
  if (!since && !until) return true;
  const day = effectiveMemoryDate(entry);
  if (!day) return false;
  if (since && day < since) return false;
  if (until && day > until) return false;
  return true;
};

const conceptsOfEntry = (e) => [...new Set([...(e?.concepts || []).map(stripLink), ...(e?.projectLink ? [stripLink(e.projectLink)] : [])].filter(Boolean))];
const sourceTargetsOfEntry = (e) => [...new Set((e?.sourceNotes?.length ? e.sourceNotes : (e?.sources || []).map(sourceLink)).map(linkTarget).filter(Boolean))];

export function buildIndexes(entries = []) {
  const byId = new Map();
  const byName = new Map();
  const supersededBy = new Map();
  const extendedBy = new Map();
  const byConcept = new Map();
  const byConceptNorm = new Map();
  const bySourceNote = new Map();
  const addBucket = (map, key, item) => {
    if (!key) return;
    let bucket = map.get(key);
    if (!bucket) { bucket = []; map.set(key, bucket); }
    if (!bucket.includes(item)) bucket.push(item);
  };
  const resolveRef = (raw) => {
    const clean = stripLink(raw);
    if (!clean) return null;
    if (MEMORY_ID_RE.test(clean) && byId.has(clean)) return byId.get(clean);
    const base = clean.split(/[\\/]/).pop();
    return byId.get(clean) || byName.get(base) || null;
  };
  for (const e of entries) {
    if (!e) continue;
    if (e.id) byId.set(e.id, e);
    if (e.name) byName.set(e.name, e);
    for (const c of conceptsOfEntry(e)) {
      addBucket(byConcept, c, e);
      addBucket(byConceptNorm, normProject(c), e);
    }
    for (const src of sourceTargetsOfEntry(e)) {
      addBucket(bySourceNote, src, e);
    }
  }
  const addSupersededBy = (oldKey, cur) => {
    if (!oldKey || !cur) return;
    if (!supersededBy.has(oldKey)) supersededBy.set(oldKey, []);
    if (!supersededBy.get(oldKey).includes(cur)) supersededBy.get(oldKey).push(cur);
  };
  for (const e of entries) {
    for (const old of e.supersedes || []) {
      const target = resolveRef(old);
      if (target) {
        addSupersededBy(target.id, e);
        addSupersededBy(target.name, e);
      } else {
        addSupersededBy(old, e);
      }
    }
    if (e.id && e.supersededBy) {
      const repl = resolveRef(e.supersededBy);
      if (repl) {
        addSupersededBy(e.id, repl);
        if (e.name) addSupersededBy(e.name, repl);
      }
    }
    for (const ext of e.extends || []) {
      const parent = resolveRef(ext);
      if (parent) {
        addBucket(extendedBy, parent.id, e);
        addBucket(extendedBy, parent.name, e);
      } else {
        addBucket(extendedBy, ext, e);
      }
    }
  }
  return { byId, byName, resolveRef, supersededBy, extendedBy, byConcept, byConceptNorm, bySourceNote };
}

export function notePathOf(vault, target) {
  const rel = String(target || "").trim().replace(/\\/g, "/").replace(/^\/+/, "");
  if (!vault || !rel || rel.split("/").includes("..")) return "";
  const excluded = excludedDirsOf(vault);
  const realVault = realPathSafe(vault);
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const candidates = rel.toLowerCase().endsWith(".md") ? [rel] : [`${rel}.md`, rel];
  for (const candidate of candidates) {
    if (isPathExcluded(candidate, excluded, { caseInsensitive })) return "";
    try {
      const raw = readVaultFileStrict(vault, candidate, { realVault });
      if (isPrivateFrontmatter(raw)) return "";
      return path.join(realVault, ...candidate.split("/").filter(Boolean));
    } catch { /* ignore */ }
  }
  return "";
}

export function neighborsOf(entries = [], entry = null, { vault = "", limit = 2, indexes = null, includeProposed = false } = {}) {
  if (!entry) return { coConcept: [], coCitation: [], notes: [] };
  const allowed = new Set(entries);
  const idx = indexes || buildIndexes(entries);
  const mineConcepts = new Set(conceptsOfEntry(entry));
  const coConceptMap = new Map();
  for (const c of mineConcepts) {
    for (const other of idx.byConcept.get(c) || []) {
      if (other === entry || other.name === entry.name || !allowed.has(other)) continue;
      if (!includeProposed && isProposedMemory(other)) continue;
      let shared = coConceptMap.get(other);
      if (!shared) { shared = []; coConceptMap.set(other, shared); }
      if (!shared.includes(c)) shared.push(c);
    }
  }
  const coConcept = [...coConceptMap.entries()]
    .map(([other, shared]) => ({ entry: other, shared }))
    .sort((a, b) => b.shared.length - a.shared.length || String(b.entry.date).localeCompare(String(a.entry.date)))
    .slice(0, limit);

  const mine = new Set(sourceTargetsOfEntry(entry));
  const coCitationMap = new Map();
  for (const src of mine) {
    for (const other of idx.bySourceNote.get(src) || []) {
      if (other === entry || other.name === entry.name || !allowed.has(other)) continue;
      if (!includeProposed && isProposedMemory(other)) continue;
      let shared = coCitationMap.get(other);
      if (!shared) { shared = []; coCitationMap.set(other, shared); }
      if (!shared.includes(src)) shared.push(src);
    }
  }
  const coCitation = [...coCitationMap.entries()]
    .map(([other, shared]) => ({ entry: other, shared }))
    .sort((a, b) => b.shared.length - a.shared.length || String(b.entry.date).localeCompare(String(a.entry.date)))
    .slice(0, limit);

  const notes = [...mine].map((t) => notePathOf(vault, t)).filter(Boolean).slice(0, limit);
  const extendsParents = (entry.extends || [])
    .map((raw) => idx.resolveRef(raw))
    .filter((parent) => parent && allowed.has(parent) && (includeProposed || !isProposedMemory(parent)))
    .slice(0, limit);
  const extendedByChildren = (idx.extendedBy?.get(entry.id) || idx.extendedBy?.get(entry.name) || [])
    .filter((child) => child && allowed.has(child) && (includeProposed || !isProposedMemory(child)))
    .slice(0, limit);
  return { coConcept, coCitation, extendsParents, extendedByChildren, notes };
}

export function graphOf(entries = [], ref = "", { vault = "", depth = 2, includeProposed = false } = {}) {
  const clean = stripLink(ref);
  if (!clean) return null;
  const visibleEntries = visibleMemories(entries, { includeProposed });
  const activePool = activeMemories(visibleEntries, { includeProposed });
  const indexes = buildIndexes(visibleEntries);
  const activeIdx = buildIndexes(activePool);
  const seedEntry = indexes.resolveRef(clean) || visibleEntries.find((e) => e.name === clean) || null;
  if (seedEntry) {
    const near = neighborsOf(activePool, seedEntry, { vault, limit: 6, indexes: activeIdx, includeProposed });
    const seedConcepts = conceptsOfEntry(seedEntry);
    const seedConceptSet = new Set(seedConcepts);
    const hop2 = [];
    if (depth >= 2 && seedConcepts.length) {
      const seenNames = new Set([
        seedEntry.name,
        ...near.coConcept.map((x) => x.entry.name),
        ...near.extendsParents.map((x) => x.name),
        ...near.extendedByChildren.map((x) => x.name),
      ]);
      for (const c of near.coConcept) {
        for (const cName of conceptsOfEntry(c.entry)) {
          if (seedConceptSet.has(cName)) continue;
          for (const other of activeIdx.byConcept.get(cName) || []) {
            if (seenNames.has(other.name)) continue;
            seenNames.add(other.name);
            hop2.push({ entry: other, via: `${c.shared[0]} → ${cName}` });
            if (hop2.length >= 6) break;
          }
          if (hop2.length >= 6) break;
        }
        if (hop2.length >= 6) break;
      }
    }
    return {
      mode: "memory",
      target: seedEntry,
      concepts: seedConcepts,
      supersedes: (seedEntry.supersedes || []).map((id) => indexes.resolveRef(id) || id),
      supersededBy: indexes.supersededBy.get(seedEntry.id) || indexes.supersededBy.get(seedEntry.name) || [],
      extendsList: (seedEntry.extends || []).map((id) => indexes.resolveRef(id) || id),
      extendedBy: activeIdx.extendedBy.get(seedEntry.id) || activeIdx.extendedBy.get(seedEntry.name) || [],
      conflicts: (seedEntry.conflictsWith || []).map((c) => indexes.resolveRef(c) || c),
      near,
      hop2,
    };
  }
  const want = normProject(clean);
  const hop1 = (activeIdx.byConceptNorm.get(want) || []).slice();
  if (!hop1.length) return { mode: "concept", concept: clean, hop1: [], hop2: [], notePath: notePathOf(vault, clean) };
  const hop2 = [];
  if (depth >= 2) {
    const seen = new Set(hop1.map((e) => e.name));
    const bridgeConcepts = new Set();
    for (const e of hop1) for (const c of conceptsOfEntry(e)) if (normProject(c) !== want) bridgeConcepts.add(c);
    for (const bc of bridgeConcepts) {
      for (const e of activeIdx.byConcept.get(bc) || []) {
        if (seen.has(e.name)) continue;
        seen.add(e.name);
        hop2.push({ entry: e, via: `${clean} → ${bc}` });
        if (hop2.length >= 6) break;
      }
      if (hop2.length >= 6) break;
    }
  }
  return { mode: "concept", concept: clean, hop1, hop2, notePath: notePathOf(vault, clean) };
}

export function formatGraph(g) {
  if (!g) return "缺少查询目标（记忆文件名、id 或概念名）";
  if (g.mode === "concept") {
    if (!g.hop1.length) return `图谱中暂无连接到「${g.concept}」的记忆${g.notePath ? `（概念文件：${g.notePath}）` : ""}。`;
    const rows = [`概念图谱：[[${g.concept}]]${g.notePath ? `（${g.notePath}）` : ""}`];
    rows.push(`一跳关联记忆（${g.hop1.length} 条）：`);
    for (const e of g.hop1.slice(0, 10)) rows.push(`- [[${e.name}]] [${e.type || e.kind}] ${e.text}`);
    if (g.hop2.length) {
      rows.push(`二跳扩展记忆（${g.hop2.length} 条）：`);
      for (const item of g.hop2) rows.push(`- [[${item.entry.name}]]（经由 ${item.via}）${item.entry.text}`);
    }
    return rows.join("\n");
  }
  const e = g.target;
  const rows = [`记忆图谱：[[${e.name}]] [${e.type || e.kind}] ${e.text}`];
  if (g.concepts.length) rows.push(`概念锚点：${g.concepts.map((c) => `[[${c}]]`).join("、")}`);
  if (e.projectLink) rows.push(`项目节点：${e.projectLink}`);
  if (g.supersedes.length) rows.push(`取代：${g.supersedes.map((x) => (typeof x === "string" ? x : `[[${x.name}]]`)).join("、")}`);
  if (g.supersededBy.length) rows.push(`已被取代：${g.supersededBy.map((x) => `[[${x.name}]]`).join("、")}`);
  if (g.extendsList?.length) rows.push(`延伸自：${g.extendsList.map((x) => (typeof x === "string" ? x : `[[${x.name}]]：${x.text}`)).join("；")}`);
  if (g.extendedBy?.length) rows.push(`补充细则：${g.extendedBy.map((x) => `[[${x.name}]]：${x.text}`).join("；")}`);
  if (g.conflicts.length) rows.push(`冲突边：${g.conflicts.map((x) => (typeof x === "string" ? x : `[[${x.name}]]`)).join("、")}`);
  if (g.near.coConcept.length) {
    rows.push("同概念记忆（1 跳）：");
    for (const c of g.near.coConcept) rows.push(`- [[${c.entry.name}]]（共享 ${c.shared.map((s) => `[[${s}]]`).join("、")}）：${c.entry.text}`);
  }
  if (g.near.coCitation.length) {
    rows.push("同源记忆（1 跳）：");
    for (const c of g.near.coCitation) rows.push(`- [[${c.entry.name}]]（同引 ${c.shared[0]}）：${c.entry.text}`);
  }
  if (g.hop2.length) {
    rows.push("二跳扩散记忆：");
    for (const item of g.hop2) rows.push(`- [[${item.entry.name}]]（经由 ${item.via}）：${item.entry.text}`);
  }
  if (g.near.notes.length) rows.push(`原文笔记：${g.near.notes.join("、")}`);
  return rows.join("\n");
}

export function recentMemories(entries, n = 10, { kind = "", project = "", verifiedOnly = false, includeStale = true, includeProposed = false, trust = "", nowMs = Date.now() } = {}) {
  const wantKind = KIND_BY_LABEL[kind] || kind;
  const wantProj = normProject(project);
  const wantTrust = TRUST_ALIASES[String(trust || "").trim().toLowerCase()] || "";
  return [...entries]
    .filter((e) => {
      if (!isMemoryVisible(e, { includeProposed })) return false;
      if (wantKind && e.kind !== wantKind) return false;
      if (verifiedOnly && !e.verified) return false;
      if (wantTrust && (e.trust || deriveTrustLevel(e)) !== wantTrust) return false;
      if (!includeStale && isMemoryStale(e, nowMs)) return false;
      if (wantProj && memoryProjectKey(e) !== wantProj) return false;
      return true;
    })
    .sort((a, b) => String(b.date).localeCompare(String(a.date)) || a.name.localeCompare(b.name))
    .slice(0, Math.max(1, n));
}

export function findMemory(entries, dir, ref, { includeProposed = false } = {}) {
  entries = visibleMemories(entries, { includeProposed });
  const raw = String(ref || "").trim().replace(/\\/g, "/");
  if (!raw) return null;
  if (MEMORY_ID_RE.test(raw)) {
    const byId = entries.find((e) => e.id === raw);
    if (byId) return byId;
  }
  const want = raw.replace(/^\[\[|\]\]$/g, "").split("|")[0].trim().replace(/\.md$/i, "");
  if (!want || want.split("/").includes("..")) return null;
  const caseInsensitive = isCaseInsensitiveFs(dir);
  const key = s => caseInsensitive ? s.toLowerCase() : s;
  const dirNorm = key(String(dir || "").replace(/\\/g, "/").replace(/\/+$/, ""));
  let relWant = want;
  const segs = want.split("/").filter(Boolean);
  for (let i = segs.length - 1; i >= 1; i--) {
    const prefix = key(segs.slice(0, i).join("/"));
    if (dirNorm.endsWith(`/${prefix}`) || dirNorm === prefix) {
      relWant = segs.slice(i).join("/");
      break;
    }
  }
  const abs = path.resolve(dir, `${relWant}.md`);
  const absArchive = path.resolve(dir, MEMORY_ARCHIVE_SUBDIR, `${path.basename(relWant)}.md`);
  const insideMain = key(abs) === key(path.resolve(dir, path.basename(abs)));
  const insideArchive = key(abs) === key(absArchive);
  if (!insideMain && !insideArchive) return null;
  const exact = entries.find((e) => key(path.resolve(e.path).replace(/\.md$/i, ".md")) === key(abs));
  if (exact) return exact;
  if (relWant.includes("/")) return null;
  return entries.find((e) => key(e.name) === key(path.basename(relWant))) || null;
}

export const formatEntry = (entry, why = [], extra = {}) => {
  const tLevel = entry.trust || deriveTrustLevel(entry);
  const staleBadge = isMemoryStale(entry) ? " [已过复核期]" : "";
  const archBadge = entry.archived ? " [已归档]" : "";
  const verifiedBadge = tLevel === "human-reviewed" ? (entry.alwaysInject ? " ✓ [常驻]" : " ✓") : tLevel === "machine-confirmed" ? " [机器核验]" : tLevel === "ai-derived" ? " [AI提炼·未确认]" : "";
  const projBadge = entry.project ? ` [${entry.project}]` : "";
  const rows = [
    `${entry.date || "无日期"}${entry.eventDate && entry.eventDate !== entry.date ? `（发生 ${entry.eventDate}）` : ""} [${entry.type || entry.kind}]${projBadge}${verifiedBadge}${staleBadge}${archBadge} ${entry.text}`,
    `   ${entry.id ? `ID：${entry.id}  ` : ""}文件：${entry.path}`,
  ];
  if (entry.description) rows.push(`   描述：${entry.description}`);
  if (entry.concepts?.length) rows.push(`   概念：${entry.concepts.join("、")}`);
  if (entry.projectLink) rows.push(`   项目链：${entry.projectLink}`);
  if (entry.conflictsWith?.length) rows.push(`   冲突：${entry.conflictsWith.join("、")}`);
  if (why.length) rows.push(`   命中：${why.join("、")}`);
  const links = entry.sources.map(sourceLink).filter(Boolean);
  if (links.length) rows.push(`   来源：${links.join("、")}`);
  const replaced = (extra.supersedes || []).map((old) => (typeof old === "string" ? old : `[[${old.name}]]（${old.date || "无日期"}）`));
  if (replaced.length) rows.push(`   取代：${replaced.join("、")}`);
  const supersededBy = (extra.supersededBy || []).map((cur) => `[[${cur.name}]]（${cur.date || "无日期"}）`);
  if (!supersededBy.length && entry.supersededBy) supersededBy.push(entry.supersededBy);
  if (supersededBy.length) rows.push(`   已被取代：${supersededBy.join("、")}`);
  const extendsList = (extra.extendsList || entry.extends || []).map((p) => (typeof p === "string" ? p : `[[${p.name}]]`));
  if (extendsList.length) rows.push(`   延伸自：${extendsList.join("、")}`);
  const extendedBy = (extra.extendedBy || []).map((c) => `[[${c.name}]]`);
  if (extendedBy.length) rows.push(`   补充细则：${extendedBy.join("、")}`);
  const near = extra.neighbors || {};
  const nearBits = [];
  for (const c of near.coConcept || []) nearBits.push(`同概念 [[${c.entry.name}]]（${c.shared.join("、")}）`);
  for (const c of near.coCitation || []) nearBits.push(`同源 [[${c.entry.name}]]${c.shared?.length ? `（同引 ${c.shared[0]}）` : ""}`);
  for (const p of near.extendsParents || []) nearBits.push(`延伸自 [[${p.name}]]`);
  for (const ch of near.extendedByChildren || []) nearBits.push(`补充细则 [[${ch.name}]]`);
  for (const note of near.notes || []) nearBits.push(`原文 ${note}`);
  if (nearBits.length) rows.push(`   邻接：${nearBits.join("；")}`);
  if (extra.sourceExcerpt) rows.push(`   原文摘录：${extra.sourceExcerpt}`);
  return rows.join("\n");
};

export function formatRead(entry, { verification = "" } = {}) {
  const tLevel = entry.trust || deriveTrustLevel(entry);
  const rows = [
    `记忆：${entry.text}`,
    `文件：${entry.path}`,
    `类型：${entry.type || entry.kind}  状态：${entry.state}（${entry.status || STATE_TO_STATUS[entry.state] || "active"}）  可信度：${tLevel}  日期：${entry.date || "无"}${entry.eventDate ? `  发生日期：${entry.eventDate}` : ""}${entry.project ? `  项目：${entry.project}` : ""}${entry.verified ? "  已验证" : tLevel === "machine-confirmed" ? "  机器核验" : ""}${entry.alwaysInject ? "  常驻画像" : ""}`,
  ];
  if (entry.description) rows.push(`描述：${entry.description}`);
  if (entry.tags?.length) rows.push(`标签：${entry.tags.join("、")}`);
  if (entry.staleAfter || entry.validUntil) rows.push(`复核截止：${entry.staleAfter || entry.validUntil}`);
  if (entry.supersedes.length) rows.push(`替代：${entry.supersedes.join("；")}`);
  if (entry.supersededBy) rows.push(`被取代：${entry.supersededBy}`);
  if (entry.extends?.length) rows.push(`延伸自：${entry.extends.join("；")}`);
  if (entry.conflictsWith?.length) rows.push(`冲突：${entry.conflictsWith.join("、")}`);
  const links = entry.sources.map(sourceLink).filter(Boolean);
  if (links.length) rows.push("来源：", ...links.map((l) => `- ${l}`));
  if (entry.footnotes?.length) rows.push("脚注：", ...entry.footnotes.map((fn) => `- [^${fn.id}]: ${fn.raw}`));
  rows.push("正文：", entry.text);
  if (entry.evidence.length) rows.push("证据：", ...entry.evidence.map((e) => `- ${e}`));
  if (verification) rows.push(`证据核验：${verification}`);
  return rows.join("\n");
}

export function withBudget(blocks, maxOutput = MAX_OUTPUT) {
  const out = [];
  let size = 0;
  for (let i = 0; i < blocks.length; i++) {
    if (size + blocks[i].length + 1 > maxOutput) {
      out.push(`（已省略 ${blocks.length - i} 条，用 --k 缩小范围或直接 read 具体文件）`);
      return out.join("\n");
    }
    out.push(blocks[i]);
    size += blocks[i].length + 1;
  }
  return out.join("\n");
}

export function formatIndex(entries = [], { kind = "", project = "", limit = 30, lang = "zh" } = {}) {
  const isEn = lang === "en";
  const t = (zh, en) => cx(lang, zh, en);
  const wantKind = KIND_BY_LABEL[kind] || kind;
  const wantProj = normProject(project);
  const filtered = activeMemories(entries).filter((e) => {
    if (wantKind && e.kind !== wantKind) return false;
    if (wantProj && memoryProjectKey(e) !== wantProj) return false;
    return true;
  });
  const byKind = { lesson: 0, preference: 0, fact: 0, pattern: 0 };
  const projects = new Map();
  const conceptCounts = new Map();
  let verified = 0;
  for (const e of filtered) {
    if (Object.hasOwn(byKind, e.kind)) byKind[e.kind]++;
    if (e.verified) verified++;
    if (e.project) projects.set(e.project, (projects.get(e.project) || 0) + 1);
    const seenConcept = new Set();
    for (const raw of [...(e.concepts || []), ...(e.projectLink ? [e.projectLink] : [])]) {
      const name = stripLink(raw);
      const lk = name.toLowerCase();
      if (!name || seenConcept.has(lk)) continue;
      seenConcept.add(lk);
      conceptCounts.set(name, (conceptCounts.get(name) || 0) + 1);
    }
  }
  const head = [
    t(`共 ${filtered.length} 条有效记忆（已确认 ${verified} 条）`, `${filtered.length} active memories (${verified} verified)`),
    t(
      `分布：项目经验 ${byKind.lesson} · 偏好 ${byKind.preference} · 事实 ${byKind.fact} · 待验证规律 ${byKind.pattern}`,
      `By kind: lesson ${byKind.lesson} · preference ${byKind.preference} · fact ${byKind.fact} · pattern ${byKind.pattern}`,
    ),
  ];
  if (projects.size) {
    head.push(t(
      `项目：${[...projects.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([p, c]) => `${p}(${c})`).join("、")}`,
      `Projects: ${[...projects.entries()].sort((a, b) => b[1] - a[1]).slice(0, 12).map(([p, c]) => `${p}(${c})`).join(", ")}`,
    ));
  }
  if (conceptCounts.size) {
    head.push(t(
      `高频概念：${[...conceptCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 15).map(([c, n]) => `[[${c}]](${n})`).join(" · ")}`,
      `Top concepts: ${[...conceptCounts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 15).map(([c, n]) => `[[${c}]](${n})`).join(" · ")}`,
    ));
  }
  const sorted = [...filtered].sort((a, b) => (b.verified ? 1 : 0) - (a.verified ? 1 : 0) || String(b.date).localeCompare(String(a.date)));
  const rows = sorted.slice(0, Math.max(1, limit)).map((e) => {
    const tLevel = e.trust || deriveTrustLevel(e);
    const mark = isMemoryStale(e) ? "⚠ " : tLevel === "human-reviewed" ? "✓ " : tLevel === "machine-confirmed" ? (isEn ? "[M] " : "[机] ") : tLevel === "ai-derived" ? "[AI] " : "";
    const proj = e.project ? `[${e.project}] ` : "";
    const kindLbl = isEn ? (e.kind || e.type) : (e.type || e.kind);
    return `- ${e.date || "—"} [${kindLbl}] ${mark}${proj}${e.text} (${e.name})`;
  });
  if (sorted.length > rows.length) {
    const more = sorted.length - rows.length;
    rows.push(t(`（已省略 ${more} 条，用 search 关键词或 --project/--kind 缩小范围）`, `(${more} omitted; narrow with search query or --project/--kind)`));
  }
  return withBudget([...head, "", ...rows]);
}

export function formatStats(entries = [], { vault = "", archivedCount = 0, lang = "zh" } = {}) {
  const t = (zh, en) => cx(lang, zh, en);
  const byState = { 有效: 0, 已拒绝: 0, 已被替代: 0 };
  const byKind = { lesson: 0, preference: 0, fact: 0, pattern: 0 };
  const byProv = { user: 0, ai: 0, mixed: 0, other: 0 };
  const existsInVault = vault
    ? (target) => {
      const clean = String(target || "").replace(/\\/g, "/").replace(/^\/+/, "");
      if (!clean || clean.includes("..")) return false;
      return fs.existsSync(path.join(vault, `${clean}.md`)) || fs.existsSync(path.join(vault, clean));
    }
    : null;
  let verified = 0, unanchoredVault = 0, externalImport = 0, staleCount = 0, proposedCount = 0;
  for (const e of entries) {
    if (Object.hasOwn(byState, e.state)) byState[e.state]++;
    if (e.state === "有效") {
      if (isProposedMemory(e)) proposedCount++;
      if (Object.hasOwn(byKind, e.kind)) byKind[e.kind]++;
      if (e.verified) verified++;
      if (isMemoryStale(e)) staleCount++;
      const ast = classifyAnchorStatus(e, { existsInVault });
      if (ast.unanchoredVault) unanchoredVault++;
      else if (ast.externalImportOnly) externalImport++;
      const prov = e.provenance || deriveProvenance(e.sources);
      if (prov === "user-log") byProv.user++;
      else if (prov === "ai-log") byProv.ai++;
      else if (prov === "mixed") byProv.mixed++;
      else byProv.other++;
    }
  }
  const archPart = archivedCount ? t(` · 已归档 ${archivedCount} 条`, ` · archived ${archivedCount}`) : "";
  const propPart = proposedCount ? t(`（含待审提案 ${proposedCount}）`, ` (${proposedCount} proposed)`) : "";
  return [
    t(`记忆库统计：共 ${entries.length} 条`, `Memory stats: ${entries.length} total`),
    t(
      `状态：有效 ${byState.有效}${propPart} · 已拒绝 ${byState.已拒绝} · 已被替代 ${byState.已被替代}`,
      `Status: active ${byState.有效}${propPart} · rejected ${byState.已拒绝} · superseded ${byState.已被替代}`,
    ),
    t(
      `有效分类：项目经验 ${byKind.lesson} · 偏好 ${byKind.preference} · 事实 ${byKind.fact} · 待验证规律 ${byKind.pattern}`,
      `Active kinds: lesson ${byKind.lesson} · preference ${byKind.preference} · fact ${byKind.fact} · pattern ${byKind.pattern}`,
    ),
    t(
      `来源分布：用户日志 ${byProv.user} · AI 提炼 ${byProv.ai} · 混合 ${byProv.mixed} · 导入/手动 ${byProv.other}`,
      `Provenance: user ${byProv.user} · ai ${byProv.ai} · mixed ${byProv.mixed} · import/manual ${byProv.other}`,
    ),
    t(
      `质量：已确认 ${verified}/${byState.有效} · 过复核期 ${staleCount} 条 · 库内可补锚 ${unanchoredVault} 条 · 外部导入免补锚 ${externalImport} 条${archPart}`,
      `Quality: verified ${verified}/${byState.有效} · stale ${staleCount} · unanchored ${unanchoredVault} · external ${externalImport}${archPart}`,
    ),
  ].join("\n");
}

/**
 * @param {string} vault
 * @param {{ text?: string, kind?: string, shortTitle?: string, description?: string, domain?: string, project?: string, projectLink?: string, concepts?: string[], extends?: string[], supersedes?: string[], conflictsWith?: string[], conflicts_with?: string[], eventDate?: string, tags?: string[], source?: string, force?: boolean, configDir?: string }} [opts]
 */
export function proposeMemory(vault, { text, kind = "fact", shortTitle = "", description = "", domain = "", project = "", projectLink = "", concepts = [], extends: extendsArgs = [], supersedes = [], conflictsWith = [], conflicts_with = [], eventDate = "", tags = [], source = "agent-mcp", force = false, configDir = "" } = {}) {
  const clean = String(text || "").replace(/[\r\n]+/g, " ").trim();
  if (!clean || clean.length < 4 || clean.length > 500 || /[<>]/.test(clean)) {
    throw new Error("记忆正文需为 4–500 字的单行纯文本，且不能包含 <>");
  }
  const cleanKind = KIND_BY_LABEL[kind] || kind;
  if (!Object.hasOwn(LABEL_BY_KIND, cleanKind)) throw new Error(`未知记忆类型：${kind}`);
  const { dir, entries } = loadMemories(vault, { includeArchived: true, configDir });
  const id = memoryIdOf(clean);
  const existing = entries.find((e) => e.id === id);
  if (existing) return { created: false, duplicate: true, rejected: existing.state === "已拒绝", entry: existing };
  if (!force) {
    const similar = [];
    for (const candidate of entries) {
      if (!candidate || candidate.private || candidate.state === "已被替代") continue;
      const sim = memorySimilarity(clean, candidate.text);
      if (sim.jaccard >= 0.55 || sim.containment >= 0.72) {
        similar.push({
          id: candidate.id,
          name: candidate.name,
          state: candidate.state,
          text: candidate.text,
          jaccard: Number(sim.jaccard.toFixed(3)),
          containment: Number(sim.containment.toFixed(3)),
          score: Math.max(sim.jaccard, sim.containment),
        });
      }
    }
    if (similar.length) {
      similar.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
      return {
        created: false,
        duplicate: false,
        similarWarning: true,
        rejected: similar.some((s) => s.state === "已拒绝"),
        candidates: similar.slice(0, 3),
      };
    }
  }
  fs.mkdirSync(dir, { recursive: true });
  const date = new Date().toISOString().slice(0, 10);
  const nameBase = shortTitle
    ? String(shortTitle).replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim().slice(0, 24).replace(/[，。、；：！？,.;:!?（(【「《\s]+$/u, "") || "记忆"
    : deriveShortMemoryTitle(clean, 22);
  const taken = new Set(fs.readdirSync(dir).filter((n) => /\.md$/i.test(n)).map((n) => n.slice(0, -3)));
  const cleanDesc = String(description || "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 160);
  const cleanDomain = String(domain || "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 40);
  const cleanProj = String(project || "").replace(/[\r\n<>]+/g, " ").trim().slice(0, 60);
  const cleanSingleLineLink = (raw) => stripLink(String(raw || "").replace(/[\r\n]+/g, " ")).replace(/[\r\n]+/g, " ").trim();
  const normalizeRefLinks = (arr) => [...new Set((Array.isArray(arr) ? arr : [])
    .map((x) => cleanSingleLineLink(x))
    .filter(Boolean)
    .map((c) => (MEMORY_ID_RE.test(c) ? c : `[[${c}]]`)))].slice(0, 4);
  const rawProjLink = cleanSingleLineLink(projectLink);
  const cleanProjLink = rawProjLink ? `[[${rawProjLink}]]` : "";
  const cleanConcepts = [...new Set((Array.isArray(concepts) ? concepts : [])
    .map((x) => cleanSingleLineLink(x))
    .filter(Boolean)
    .map((c) => `[[${c}]]`))].slice(0, 5);
  const cleanExtends = normalizeRefLinks(extendsArgs);
  const cleanSupersedes = normalizeRefLinks(supersedes);
  const rawConflicts = Array.isArray(conflictsWith) && conflictsWith.length ? conflictsWith : conflicts_with;
  const cleanConflicts = normalizeRefLinks(rawConflicts);
  const cleanEventDate = DATE_RE.test(String(eventDate || "").trim()) ? String(eventDate).trim() : "";
  const cleanTags = (Array.isArray(tags) ? tags : []).map((x) => String(x || "").replace(/[\r\n<>]+/g, " ").trim()).filter(Boolean).slice(0, 5);
  const srcLine = String(source || "agent-mcp").replace(/[\r\n]+/g, " ").trim();
  const srcLinks = [sourceLink(srcLine)].filter(Boolean);
  const md = serializeMemoryFile({
    id,
    kind: cleanKind,
    text: clean,
    description: cleanDesc,
    state: "有效",
    status: "proposed",
    date,
    eventDate: cleanEventDate,
    sources: [srcLine],
    sourceNotes: srcLinks,
    concepts: cleanConcepts,
    extends: cleanExtends,
    supersedes: cleanSupersedes,
    conflictsWith: cleanConflicts,
    projectLink: cleanProjLink,
    project: cleanProj,
    domain: cleanDomain,
    tags: cleanTags,
    provenance: "ai-log",
    generatedBy: "mcp",
    verified: false,
    verdict: cleanKind === "pattern" ? "pending" : "",
  });

  const candidates = [nameBase, ...Array.from({ length: 98 }, (_, i) => `${nameBase}-${i + 2}`)];
  let filePath = "";
  let name = "";
  for (const cand of candidates) {
    if (taken.has(cand)) continue;
    const tryPath = path.join(dir, `${cand}.md`);
    try {
      fs.writeFileSync(tryPath, md, { encoding: "utf8", flag: "wx" });
      filePath = tryPath;
      name = cand;
      break;
    } catch (err) {
      if (err?.code === "EEXIST") continue;
      throw err;
    }
  }
  if (!filePath) throw new Error(`记忆文件名已用尽（${nameBase}）`);

  try {
    const logPath = path.join(dir, MEMORY_LOG_FILE);
    let prevLog = "";
    try { prevLog = fs.readFileSync(logPath, "utf8"); } catch { /* ignore new log */ }
    const nextLog = appendMemoryLogContent(prevLog, {
      date,
      action: "MCP-Propose",
      summary: `外部 Agent 提交待审提案 1 条：${name}`,
      items: [`[[${name}]] (${id}) — ${clean.slice(0, 60)}`],
    });
    if (nextLog && nextLog !== prevLog) writeAtomicSync(logPath, nextLog);
  } catch { /* log append is best-effort */ }
  clearMemoryCache();
  return { created: true, duplicate: false, path: filePath, id, name };
}
