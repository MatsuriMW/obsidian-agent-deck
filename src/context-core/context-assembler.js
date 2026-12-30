// Shared Context Assembler for MCP v2 (`context_brief`), CLI, and Direct Recall Hooks.
// Pure Node module: zero Obsidian / Electron / i18n / `vault-ops.js` coupling (uses callback injection).
// Single source of truth for scope resolution, L2+L3 context packing, budget enforcement, and zero-hit recovery.

import { cx, resolveContextLang } from "./lang.js";
import fs from "node:fs";
import { normalizeLinkName } from "../memory/graph.js";
import { isPathContainedIn, readPluginConfig, realPathSafe } from "./config.js";
import { mergeHitStats, readExternalHitStats } from "./mcp-telemetry.js";
import {
  DATE_RE,
  activeMemories,
  buildIndexes,
  buildMemoryProfile,
  countArchivedMemories,
  deriveTrustLevel,
  formatEntry,
  formatIndex,
  formatProfile,
  formatStats,
  inDateRange,
  isMemoryStale,
  loadMemories,
  neighborsOf,
  recentMemories,
  searchMemories,
  sourceLink,
  visibleMemories,
  withBudget,
} from "./memory-ops.js";
import {
  formatGlossaryHistory,
  formatProjectGlossary,
  loadProjectDomain,
  loadProjectGlossary,
  matchGlossary,
  withGlossaryAliases,
} from "./project-glossary.js";
import {
  formatHandoffSection,
  inspectGitWorktree,
  listHandoffProposals,
  normalizeCanonicalTaskId,
  parseTaskHandoff,
  verifyDeliverables,
} from "./task-handoff.js";

const DEFAULT_BRIEF_BUDGET = 4800;
const MIN_BRIEF_BUDGET = 400;
const MAX_BRIEF_BUDGET = 12000;

export function clampBudgetChars(value, fallback = DEFAULT_BRIEF_BUDGET) {
  if (value === undefined || value === null || value === "") return fallback;
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(MIN_BRIEF_BUDGET, Math.min(MAX_BRIEF_BUDGET, Math.floor(n)));
}

/**
 * Infer project name and code-project flag from `cwd` using plugin `projectFolders`.
 * @param {string} vault
 * @param {string} [cwd]
 * @param {{ configDir?: string }} [opts]
 */
function inferProjectFromCwd(vault, cwd = "", { configDir = "" } = {}) {
  const cwdClean = String(cwd || "").trim();
  if (!cwdClean) return { projectName: "", isCodeProject: null, insideVault: false };
  const realCwd = realPathSafe(cwdClean);
  const realVault = vault ? realPathSafe(vault) : "";
  const cfg = vault ? readPluginConfig(vault, { configDir }) : {};
  const folders = cfg?.projectFolders && typeof cfg.projectFolders === "object" ? cfg.projectFolders : {};
  const caseInsensitive = process.platform === "win32";
  let bestName = "";
  let bestLen = -1;
  for (const [proj, folder] of Object.entries(folders)) {
    if (!proj || !folder) continue;
    const realProj = realPathSafe(String(folder));
    if (isPathContainedIn(realProj, realCwd, { caseInsensitive }) && realProj.length > bestLen) {
      bestName = proj;
      bestLen = realProj.length;
    }
  }
  const insideVault = Boolean(realVault && isPathContainedIn(realVault, realCwd, { caseInsensitive }));
  if (bestName) return { projectName: bestName, isCodeProject: true, insideVault };
  if (!realVault) return { projectName: "", isCodeProject: null, insideVault: false };
  return { projectName: "", isCodeProject: !insideVault, insideVault };
}

/**
 * Resolve unified context scope from `cwd`, `project`, `taskRef`, and `scope`.
 * @param {string} vault
 * @param {{ cwd?: string, project?: string, taskRef?: string, configDir?: string, scope?: string, defaultScope?: string }} [opts]
 */
export function resolveContextScope(vault, {
  cwd = "",
  project = "",
  taskRef = "",
  configDir = "",
  scope = "",
  defaultScope = "all",
} = {}) {
  const pinnedShared = String(defaultScope || "").trim().toLowerCase() === "shared";
  /** @type {"all" | "shared"} */
  const vaultScope = pinnedShared || String(scope || "").trim().toLowerCase() === "shared" ? "shared" : "all";
  const inferred = inferProjectFromCwd(vault, cwd, { configDir });
  const projectName = String(project || "").trim() || inferred.projectName || "";
  const isCodeProject = typeof inferred.isCodeProject === "boolean"
    ? inferred.isCodeProject
    : (projectName ? Boolean(loadProjectDomain(vault, projectName, { configDir })) : null);
  const domainName = projectName ? loadProjectDomain(vault, projectName, { configDir }) : "";
  const identity = normalizeCanonicalTaskId(taskRef);
  return {
    projectName,
    isCodeProject,
    domainName,
    taskId: identity.canonicalTaskId,
    canonicalTaskRef: identity.canonicalTaskId,
    vaultScope,
    insideVault: inferred.insideVault,
  };
}

function collectTopConcepts(entries = [], limit = 10) {
  const counts = new Map();
  for (const e of entries) {
    const seen = new Set();
    for (const raw of [...(e.concepts || []), ...(e.projectLink ? [e.projectLink] : [])]) {
      const name = normalizeLinkName(raw);
      const lk = name.toLowerCase();
      if (!name || seen.has(lk)) continue;
      seen.add(lk);
      counts.set(name, (counts.get(name) || 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, limit);
}

/**
 * Build actionable Zero-Hit recovery hints (relaxed filter counts + concepts + optional vault pointers).
 * @param {{
 *   query: string,
 *   entries?: any[],
 *   pool?: any[],
 *   filters?: Record<string, any>,
 *   aliasMap?: any,
 *   hitStats?: any,
 *   findVaultNotes?: ((query: string, k: number) => any) | null,
 *   toolsMode?: string,
 *   lang?: string,
 *   nowMs?: number,
 * }} opts
 */
export function buildZeroHitRecovery({
  query,
  entries = [],
  pool = [],
  filters = {},
  aliasMap = null,
  hitStats = null,
  findVaultNotes = null,
  toolsMode = "all",
  lang = "zh",
  nowMs = Date.now(),
}) {
  const relaxedCounts = {};
  const countWith = (override) => {
    const opts = {
      kind: filters.kind || "",
      project: filters.project || "",
      domain: filters.domain || "",
      domainName: filters.domainName || "",
      isCodeProject: filters.isCodeProject ?? null,
      verifiedOnly: Boolean(filters.verifiedOnly),
      trust: filters.trust || "",
      includeStale: Boolean(filters.includeStale),
      includeInactive: Boolean(filters.includeInactive),
      includeProposed: Boolean(filters.includeProposed),
      aliasMap,
      hitStats,
      nowMs,
      ...override,
    };
    const base = (override.useAllEntries || override.project === "" || override.kind === "" || override.domain === "")
      ? entries.filter((e) => (
        !e.private
        && (opts.includeProposed || String(e.status || "").trim().toLowerCase() !== "proposed")
        && inDateRange(e, { since: filters.since || "", until: filters.until || "" })
      ))
      : pool;
    return searchMemories(base, query, 20, opts).length;
  };

  if (filters.project) relaxedCounts.dropProject = countWith({ project: "" });
  if (filters.kind) relaxedCounts.dropKind = countWith({ kind: "" });
  if (filters.domain) relaxedCounts.dropDomain = countWith({ domain: "" });
  if (filters.verifiedOnly || filters.trust) relaxedCounts.dropTrust = countWith({ verifiedOnly: false, trust: "" });
  if (!filters.includeStale) relaxedCounts.includeStale = countWith({ includeStale: true });
  if (!filters.includeInactive) relaxedCounts.includeInactive = countWith({ includeInactive: true, includeStale: true, useAllEntries: true });
  if (!filters.includeProposed) relaxedCounts.includeProposed = countWith({ includeProposed: true, useAllEntries: true });

  const topConcepts = collectTopConcepts(activeMemories(entries), 8);
  let vaultHints = [];
  if (toolsMode !== "memory-only" && typeof findVaultNotes === "function" && String(query || "").trim()) {
    try {
      const vRes = findVaultNotes(query, 3);
      if (Array.isArray(vRes?.items)) {
        vaultHints = vRes.items.slice(0, 3).map((it) => ({ name: it.name, path: it.path }));
      }
    } catch { /* vault fallback is best-effort */ }
  }

  const t = (zh, en) => cx(lang, zh, en);
  const lines = [t(
    `没有匹配「${query}」的记忆（当前筛选池 ${pool.length} 条）。`,
    `No memories matched "${query}" (${pool.length} in current filter pool).`,
  )];
  const relaxLabels = {
    dropProject: t("去掉 project 过滤", "drop project filter"),
    dropKind: t("去掉 kind 过滤", "drop kind filter"),
    dropDomain: t("去掉 domain 过滤", "drop domain filter"),
    dropTrust: t("放宽 trust/verified_only", "relax trust/verified_only"),
    includeStale: t("包含过复核期 (include_stale: true)", "include stale entries (include_stale: true)"),
    includeInactive: t("包含历史已替代/归档 (include_inactive: true)", "include superseded/archived entries (include_inactive: true)"),
    includeProposed: t("包含待审提案 (include_proposed: true)", "include proposed entries (include_proposed: true)"),
  };
  const helpfulRelax = Object.entries(relaxedCounts).filter(([, n]) => n > 0);
  if (helpfulRelax.length) {
    lines.push(t("可放宽条件召回：", "Relax filters to recover:"));
    for (const [key, n] of helpfulRelax) lines.push(t(`- ${relaxLabels[key] || key} → ${n} 条`, `- ${relaxLabels[key] || key} → ${n}`));
  }
  if (topConcepts.length) {
    lines.push(t(
      `高频概念：${topConcepts.map(([c, n]) => `[[${c}]](${n})`).join(" · ")}`,
      `Top concepts: ${topConcepts.map(([c, n]) => `[[${c}]](${n})`).join(" · ")}`,
    ));
  }
  if (vaultHints.length) {
    lines.push(t(
      `全库笔记线索（可改用 vault_read）：${vaultHints.map((v) => `[[${v.name}]] (${v.path})`).join("、")}`,
      `Related vault notes (try vault_read): ${vaultHints.map((v) => `[[${v.name}]] (${v.path})`).join(", ")}`,
    ));
  } else if (toolsMode !== "memory-only") {
    lines.push(t(
      "提示：可尝试改写关键词、查 `context_brief(mode=\"index\")`，或用 `vault_find` 搜手写笔记原文。",
      "Tip: try different keywords, call `context_brief(mode=\"index\")`, or search user notes with `vault_find`.",
    ));
  } else {
    lines.push(t(
      "提示：可尝试改写关键词或调用 `context_brief(mode=\"index\")` 查看全部主题。",
      "Tip: try different keywords or call `context_brief(mode=\"index\")` to browse all topics.",
    ));
  }

  return { text: lines.join("\n"), relaxedCounts, topConcepts, vaultHints };
}

function compactBullet(entry, { why = [], lang = "zh" } = {}) {
  const isEn = lang === "en";
  const proj = entry.project ? ` [${entry.project}]` : "";
  const badge = entry.verified ? (isEn ? " (verified)" : "（已确认）") : "";
  const src = (entry.sources || []).map(sourceLink).find(Boolean);
  const srcHint = src ? (isEn ? ` · source: ${src}` : ` · 来源：${src}`) : "";
  const whyHint = why.length ? (isEn ? ` (matched: ${why.slice(0, 3).join(", ")})` : `（命中：${why.slice(0, 3).join("、")}）`) : "";
  const kindLbl = isEn ? (entry.kind || entry.type) : (entry.type || entry.kind);
  return isEn
    ? `- ${kindLbl}${badge}${proj}: ${entry.text}${whyHint}${srcHint} (${entry.id})`
    : `- ${kindLbl}${badge}${proj}：${entry.text}${whyHint}${srcHint} (${entry.id})`;
}

/**
 * Resolve L2 task checkpoint state (exact task_id match or matching cwd).
 * @param {string} vault
 * @param {{ taskRef?: string, cwd?: string, configDir?: string, lang?: string }} [opts]
 */
function loadLatestTaskState(vault, { taskRef = "", cwd = "", configDir = "", lang = "zh" } = {}) {
  let proposals = [];
  if (taskRef) {
    proposals = listHandoffProposals(vault, { taskRef, configDir });
  } else if (cwd) {
    const realCwd = realPathSafe(cwd);
    const caseInsensitive = process.platform === "win32";
    proposals = listHandoffProposals(vault, { configDir }).filter((p) => {
      if (!p.cwd) return false;
      const realPCwd = realPathSafe(p.cwd);
      return isPathContainedIn(realPCwd, realCwd, { caseInsensitive }) || isPathContainedIn(realCwd, realPCwd, { caseInsensitive });
    });
  }
  const latest = proposals[0] || null;
  if (!latest) return { text: "", checkpoint: null, gitState: null };
  const parsed = parseTaskHandoff(latest.body || "");
  if (!parsed.cwd && latest.cwd) parsed.cwd = latest.cwd;
  if (!parsed.version && latest.version) parsed.version = latest.version;
  if (!parsed.constraints?.length && latest.constraints?.length) parsed.constraints = latest.constraints;
  if (!parsed.rejectedApproaches?.length && latest.rejectedApproaches?.length) parsed.rejectedApproaches = latest.rejectedApproaches;
  const effectiveCwd = parsed.cwd || cwd || "";
  const verified = verifyDeliverables(parsed.deliverables, { cwd: effectiveCwd, vaultPath: vault });
  const realVault = realPathSafe(vault);
  const gitState = effectiveCwd && !isPathContainedIn(realVault, realPathSafe(effectiveCwd), { caseInsensitive: process.platform === "win32" })
    ? inspectGitWorktree(effectiveCwd)
    : null;
  const header = cx(
    lang,
    `当前任务检查点：\`${latest.taskId || latest.taskRef}\`（revision=${latest.revision} · status=${latest.status} · ${latest.relPath}）`,
    `Current task checkpoint: \`${latest.taskId || latest.taskRef}\` (revision=${latest.revision} · status=${latest.status} · ${latest.relPath})`,
  );
  const body = formatHandoffSection(parsed, {
    verified,
    prevAgent: latest.agent || "",
    prevCwd: effectiveCwd,
    gitState,
    lang,
  });
  return { text: [header, body].filter(Boolean).join("\n"), checkpoint: latest, gitState };
}

function packSectionsWithBudget(sections, budgetChars, lang = "zh") {
  const out = [];
  let used = 0;
  let truncated = false;
  let omittedCount = 0;
  for (let i = 0; i < sections.length; i++) {
    const sec = sections[i];
    if (!sec) continue;
    const cost = sec.length + (out.length ? 2 : 0);
    if (used + cost <= budgetChars) {
      out.push(sec);
      used += cost;
      continue;
    }
    truncated = true;
    const remaining = budgetChars - used - (out.length ? 2 : 0) - 42;
    if (remaining >= 120) {
      out.push(sec.slice(0, remaining).trimEnd() + cx(lang, "\n…（已按 budget_chars 截断）", "\n…(truncated by budget_chars)"));
      used = budgetChars;
      omittedCount += sections.length - i - 1;
    } else {
      omittedCount += sections.length - i;
    }
    break;
  }
  if (truncated && omittedCount > 0) {
    out.push(`（受预算限制，已省略 ${omittedCount} 段；可增大 budget_chars 或按需调用 memory_search / memory_inspect）`);
  }
  return { text: out.join("\n\n"), truncated, omittedCount };
}

/**
 * Assemble a unified `context_brief` response across L2 task state + L3 long-term memories.
 * @param {string} vault
 * @param {{
 *   cwd?: string,
 *   project?: string,
 *   taskRef?: string,
 *   query?: string,
 *   mode?: string,
 *   scope?: string,
 *   defaultScope?: string,
 *   kind?: string,
 *   trust?: string,
 *   verifiedOnly?: boolean,
 *   since?: string,
 *   until?: string,
 *   limit?: number,
 *   maxStatic?: number,
 *   maxDynamic?: number,
 *   includeStale?: boolean,
 *   includeProposed?: boolean,
 *   includeInactive?: boolean,
 *   history?: boolean,
 *   budgetChars?: number,
 *   configDir?: string,
 *   indexDir?: string,
 *   indexOpts?: Record<string, any>,
 *   aliasMapLoader?: (() => any) | null,
 *   findVaultNotes?: ((query: string, k: number) => any) | null,
 *   toolsMode?: string,
 *   lang?: string,
 *   hitStats?: Record<string, any> | null,
 *   nowMs?: number,
 * }} [opts]
 */
export function assembleContextBrief(vault, opts = {}) {
  const modeRaw = String(opts.mode || "bootstrap").trim().toLowerCase();
  const mode = ["bootstrap", "index", "recent", "glossary"].includes(modeRaw) ? modeRaw : "bootstrap";
  const budgetChars = clampBudgetChars(opts.budgetChars, DEFAULT_BRIEF_BUDGET);
  const nowMs = opts.nowMs || Date.now();
  const configDir = opts.configDir || "";
  const cfgForLang = vault && fs.existsSync(vault) ? readPluginConfig(vault, { configDir }) : null;
  const lang = resolveContextLang({ lang: opts.lang || "", config: cfgForLang, env: process.env });
  const t = (zh, en) => cx(lang, zh, en);
  const scopeInfo = resolveContextScope(vault, {
    cwd: opts.cwd || "",
    project: opts.project || "",
    taskRef: opts.taskRef || "",
    configDir,
    scope: opts.scope || "",
    defaultScope: opts.defaultScope || "all",
  });

  if (!vault || !fs.existsSync(vault)) {
    return {
      ok: false,
      error: `找不到 Vault 根目录：${vault || "(未指定)"}`,
      scope: scopeInfo,
      text: "",
      truncated: false,
      omittedCount: 0,
      hitIds: [],
      zeroHit: false,
      sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" },
      stats: { cacheHits: 0, cacheMisses: 0, resultCount: 0 },
    };
  }

  const since = String(opts.since || "");
  const until = String(opts.until || "");
  for (const [label, val] of [["since", since], ["until", until]]) {
    if (val && !DATE_RE.test(val)) {
      return {
        ok: false,
        code: "INVALID_ARGUMENT",
        error: `${label} 格式需为 YYYY-MM-DD，收到：${val}`,
        scope: scopeInfo,
        text: "",
        truncated: false,
        omittedCount: 0,
        hitIds: [],
        zeroHit: false,
        sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" },
        stats: { cacheHits: 0, cacheMisses: 0, resultCount: 0 },
      };
    }
  }

  const includeProposed = Boolean(opts.includeProposed);
  const includeInactive = Boolean(opts.includeInactive);
  const includeArchived = scopeInfo.vaultScope !== "shared" && includeInactive;
  const { entries, cacheStats } = loadMemories(vault, { includeArchived, scope: scopeInfo.vaultScope, configDir });
  const visible = visibleMemories(entries, { includeProposed });
  const active = activeMemories(entries, { includeProposed });
  const basePool = includeInactive ? visible : active;
  const pool = basePool.filter((e) => inDateRange(e, { since, until }));

  // Build single index once per call when extras are needed
  const indexes = (mode === "recent") ? buildIndexes(visible) : null;
  const activeIdx = (mode === "recent") ? buildIndexes(active) : null;

  const baseStats = opts.hitStats ?? (readPluginConfig(vault, { configDir })?.dream?.hitStats || null);
  const mergedHitStats = mergeHitStats(baseStats, readExternalHitStats(vault, { indexDir: opts.indexDir || "" }));

  if (mode === "glossary") {
    const project = scopeInfo.projectName;
    if (!project) {
      return {
        ok: false,
        code: "INVALID_ARGUMENT",
        error: "glossary 模式需要指定 project 或可推导项目的 cwd",
        scope: scopeInfo,
        text: "",
        truncated: false,
        omittedCount: 0,
        hitIds: [],
        zeroHit: false,
        sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" },
        stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: 0 },
      };
    }
    const glossary = loadProjectGlossary(vault, project, { configDir });
    const rawText = opts.history
      ? formatGlossaryHistory(glossary, entries, opts.query || "")
      : formatProjectGlossary(glossary, matchGlossary(glossary, opts.query || ""), { maxChars: budgetChars, limit: Number(opts.limit) || 30, lang });
    const text = rawText || t("这个项目没有匹配的可读术语。", "No matching readable glossary terms for this project.");
    const clipped = text.length > budgetChars ? text.slice(0, budgetChars - 18) + t("\n…（已按 budget_chars 截断）", "\n…(truncated by budget_chars)") : text;
    return {
      ok: true,
      scope: scopeInfo,
      text: clipped,
      truncated: clipped.length < text.length,
      omittedCount: 0,
      hitIds: [],
      zeroHit: !rawText,
      sections: { handoff: "", profile: "", glossary: clipped, memories: "", topicMap: "" },
      stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: rawText ? 1 : 0 },
    };
  }

  if (mode === "index") {
    const archivedCount = scopeInfo.vaultScope === "shared" ? 0 : countArchivedMemories(vault, { configDir });
    const idxText = formatIndex(active, {
      kind: opts.kind || "",
      project: scopeInfo.projectName,
      limit: Number(opts.limit) || 30,
      lang,
    });
    const statText = formatStats(entries, { vault, archivedCount, lang });
    const combined = withBudget([idxText, "", statText], budgetChars);
    return {
      ok: true,
      scope: scopeInfo,
      text: combined,
      truncated: combined.length < (idxText.length + statText.length + 2),
      omittedCount: 0,
      hitIds: [],
      zeroHit: active.length === 0,
      sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: combined },
      stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: active.length },
    };
  }

  if (mode === "recent") {
    const list = recentMemories(pool, Number(opts.limit) || 10, {
      kind: opts.kind || "",
      project: scopeInfo.projectName,
      verifiedOnly: Boolean(opts.verifiedOnly),
      trust: opts.trust || "",
      includeStale: opts.includeStale !== false || includeInactive,
      includeProposed,
      nowMs,
    });
    if (!list.length) {
      return {
        ok: true,
        scope: scopeInfo,
        text: t("记忆库当前没有符合条件的条目。", "No matching entries in memory."),
        truncated: false,
        omittedCount: 0,
        hitIds: [],
        zeroHit: true,
        sections: { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" },
        stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: 0 },
      };
    }
    const blocks = list.map((e, i) => `${i + 1}. ${formatEntry(e, [], {
      supersedes: (e.supersedes || []).map((id) => indexes?.resolveRef(id) || id),
      supersededBy: indexes?.supersededBy.get(e.id) || indexes?.supersededBy.get(e.name) || [],
      extendsList: (e.extends || []).map((id) => indexes?.resolveRef(id) || id),
      extendedBy: activeIdx?.extendedBy?.get(e.id) || activeIdx?.extendedBy?.get(e.name) || [],
      neighbors: neighborsOf(pool, e, { vault, limit: 2, indexes: activeIdx, includeProposed }),
    })}`);
    const text = withBudget(blocks, budgetChars);
    return {
      ok: true,
      scope: scopeInfo,
      text,
      truncated: text.includes("已省略"),
      omittedCount: 0,
      hitIds: list.map((e) => e.id).filter(Boolean),
      zeroHit: false,
      sections: { handoff: "", profile: "", glossary: "", memories: text, topicMap: "" },
      stats: { cacheHits: cacheStats?.hits || 0, cacheMisses: cacheStats?.misses || 0, resultCount: list.length },
    };
  }

  // mode === "bootstrap": 1-round context pack (L2 task state + L3 profile + glossary + query matches + topic map)
  const hitIds = [];
  const sections = { handoff: "", profile: "", glossary: "", memories: "", topicMap: "" };
  const orderedBlocks = [];

  if ((opts.taskRef || opts.cwd) && scopeInfo.vaultScope !== "shared" && (opts.toolsMode || "all") !== "memory-only") {
    const taskState = loadLatestTaskState(vault, { taskRef: opts.taskRef || "", cwd: opts.cwd || "", configDir, lang });
    if (taskState.text) {
      sections.handoff = taskState.text;
      orderedBlocks.push(taskState.text);
    }
  }

  const profile = buildMemoryProfile(active, {
    projectName: scopeInfo.projectName,
    projectScopedDynamic: Boolean(scopeInfo.domainName),
    isCodeProject: scopeInfo.isCodeProject,
    maxStatic: Number(opts.maxStatic) || 6,
    maxDynamic: opts.maxDynamic !== undefined ? Number(opts.maxDynamic) : 4,
    maxChars: Math.min(1200, Math.floor(budgetChars * 0.45)),
    hitStats: mergedHitStats,
    nowMs,
  });
  if (profile.staticEntries.length || profile.dynamicEntries.length) {
    const profText = formatProfile(profile, { projectName: scopeInfo.projectName, lang });
    sections.profile = profText;
    orderedBlocks.push(profText);
    for (const id of [...profile.staticIds, ...profile.dynamicIds]) {
      if (id && !hitIds.includes(id)) hitIds.push(id);
    }
  }

  const glossary = scopeInfo.projectName ? loadProjectGlossary(vault, scopeInfo.projectName, { configDir }) : null;
  if (glossary?.entries?.length) {
    const matched = matchGlossary(glossary, opts.query || "");
    const gText = formatProjectGlossary(glossary, matched, { maxChars: Math.min(700, Math.floor(budgetChars * 0.25)), limit: 6, lang });
    if (gText) {
      sections.glossary = gText;
      orderedBlocks.push(gText);
    }
  }

  let zeroHit = false;
  let queryResultCount = 0;
  if (String(opts.query || "").trim()) {
    let aliasMap = null;
    if (typeof opts.aliasMapLoader === "function") {
      try { aliasMap = opts.aliasMapLoader(); } catch { aliasMap = null; }
    }
    aliasMap = withGlossaryAliases(aliasMap, glossary);
    const hits = searchMemories(pool, String(opts.query).trim(), Number(opts.limit) || 5, {
      kind: opts.kind || "",
      project: scopeInfo.projectName,
      domainName: scopeInfo.domainName,
      isCodeProject: scopeInfo.isCodeProject,
      verifiedOnly: Boolean(opts.verifiedOnly),
      trust: opts.trust || "",
      includeStale: Boolean(opts.includeStale || includeInactive),
      includeInactive,
      includeProposed,
      aliasMap,
      excludeIds: hitIds,
      hitStats: mergedHitStats,
      nowMs,
    });
    if (hits.length) {
      queryResultCount = hits.length;
      const mLines = [
        t(`相关长期记忆（${hits.length} 条）：`, `Relevant memories (${hits.length}):`),
        ...hits.map((h) => compactBullet(h.entry, { why: h.why, lang })),
      ];
      sections.memories = mLines.join("\n");
      orderedBlocks.push(sections.memories);
      for (const h of hits) {
        if (h.entry?.id && !hitIds.includes(h.entry.id)) hitIds.push(h.entry.id);
      }
    } else {
      zeroHit = true;
      const recovery = buildZeroHitRecovery({
        query: String(opts.query).trim(),
        entries,
        pool,
        filters: {
          kind: opts.kind || "",
          project: scopeInfo.projectName,
          domainName: scopeInfo.domainName,
          isCodeProject: scopeInfo.isCodeProject,
          verifiedOnly: Boolean(opts.verifiedOnly),
          trust: opts.trust || "",
          includeStale: Boolean(opts.includeStale || includeInactive),
          includeInactive,
          includeProposed,
          since: opts.since || "",
          until: opts.until || "",
        },
        aliasMap,
        hitStats: mergedHitStats,
        findVaultNotes: opts.findVaultNotes || null,
        toolsMode: opts.toolsMode || "all",
        lang,
        nowMs,
      });
      sections.memories = recovery.text;
      orderedBlocks.push(recovery.text);
    }
  }

  const verifiedCount = active.filter((e) => deriveTrustLevel(e) === "human-reviewed").length;
  const staleCount = active.filter((e) => isMemoryStale(e, nowMs)).length;
  const topConcepts = collectTopConcepts(active, 10);
  const mapLines = [
    t(
      `记忆地图：共 ${active.length} 条有效记忆（已人工确认 ${verifiedCount} 条${staleCount ? `，过复核期 ${staleCount} 条` : ""}）${scopeInfo.projectName ? ` · 当前项目：${scopeInfo.projectName}` : ""}${scopeInfo.domainName ? ` · 领域：${scopeInfo.domainName}` : ""}`,
      `Memory map: ${active.length} active (${verifiedCount} verified${staleCount ? `, ${staleCount} stale` : ""})${scopeInfo.projectName ? ` · project: ${scopeInfo.projectName}` : ""}${scopeInfo.domainName ? ` · domain: ${scopeInfo.domainName}` : ""}`,
    ),
  ];
  if (topConcepts.length) {
    mapLines.push(t(
      `可查主题：${topConcepts.map(([c, n]) => `[[${c}]](${n})`).join(" · ")}`,
      `Topics: ${topConcepts.map(([c, n]) => `[[${c}]](${n})`).join(" · ")}`,
    ));
  }
  sections.topicMap = mapLines.join("\n");
  orderedBlocks.push(sections.topicMap);

  const packed = packSectionsWithBudget(orderedBlocks, budgetChars, lang);
  return {
    ok: true,
    scope: scopeInfo,
    text: packed.text,
    truncated: packed.truncated,
    omittedCount: packed.omittedCount,
    hitIds,
    zeroHit,
    sections,
    stats: {
      cacheHits: cacheStats?.hits || 0,
      cacheMisses: cacheStats?.misses || 0,
      resultCount: hitIds.length || queryResultCount,
    },
  };
}
