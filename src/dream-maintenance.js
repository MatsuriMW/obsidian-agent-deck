// Dreaming health audit, metadata backfill, short-title polishing, and source anchoring.
import { LIST_RE, frontmatterEnd, parentItem, subtreeEnd, unYamlStr } from "./core/outline.js";
import { PROPOSAL_ONLY_AUDIT_RE, callJsonModelWithRetry, extractDreamJson } from "./dream-parser.js";
import { mergeHitStats, readExternalHitStats } from "./context-core/mcp-telemetry.js";
import { collectDecayCandidates, collectProfilePromotionHints, dreamModelConfig, ensureMemoryBase, formatHealthReport, memoryId } from "./dream-entries.js";
import { STATE_TO_STATUS, classifyAnchorStatus, deriveTrustLevel, formatSourceLine, isMemoryStale, memoryAnchorId, memoryFileName, memorySlug, parseMemoryFile, parseSourceLine, yamlStr } from "./memory-store.js";
import { matchConceptLinks, suggestConceptPromotions } from "./memory-graph.js";
import { memorySimilarity, parseLocalDateMs } from "./core/memory-query-core.js";
import { t } from "./i18n.js";
import { detectEol, normalizeEol, splitLines } from "./infra/platform.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

/** Locate a quoted source line by block id first (when given) or verbatim substring match. */
function locateSourceQuote(lines, rawQuote, blockId = "", { allowLoose = false } = {}) {
  const quote = String(rawQuote || "").replace(/[\r\n]+/g, " ").trim();
  if (blockId) {
    const escaped = String(blockId).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const byId = lines.findIndex((l) => new RegExp(`\\^${escaped}\\s*$`).test(l));
    if (byId >= 0) return { index: byId, looseIndex: -1 };
  }
  if (!quote) return { index: -1, looseIndex: -1 };
  const exact = lines.findIndex((l) => l.includes(quote));
  if (exact >= 0) return { index: exact, looseIndex: -1 };
  const looseIndex = allowLoose
    ? lines.findIndex((l) => l.includes(quote.slice(0, Math.min(8, quote.length))))
    : -1;
  return { index: -1, looseIndex };
}

// 0 Token 补齐 OKF 元信息 + 挂接 Obsidian 图谱边（concepts / project_link / source_notes / supersedes 双链）+ 可选短命题重命名。
export async function runBackfillOkfMetadata(dream, { dryRun = false, renameShort = false, relinkGraph = true } = {}) {
  if (!dream.storeMode) throw new Error(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const catalog = relinkGraph ? dream.buildConceptCatalog() : null;
  const loaded = await dream.loadEntries();
  const idToLink = new Map(loaded.map((e) => [e.id, `[[${e.path.replace(/\.md$/, "")}]]`]));
  const taken = new Set(loaded.map((e) => e.path.split("/").pop().replace(/\.md$/, "")));
  let checked = 0, updated = 0, repairedState = 0, inferredProject = 0, linkedConcepts = 0, linkedSources = 0, renamed = 0;
  const changedItems = [];
  if (!dryRun) dream._suppressWatch = true;
  try {
    for (const p of await dream.listEntryPaths()) {
      const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(p);
      if (!file) continue;
      const raw = await resolveKernelContext(dream.plugin).host.app.vault.read(file);
      const cur = parseMemoryFile(raw);
      if (!cur) continue;
      checked++;
      const lines = normalizeEol(raw).split("\n");
      const afterFm = frontmatterEnd(lines, { requireClosed: true });
      if (!afterFm) continue;
      const origFm = lines.slice(1, afterFm - 1);
      const hadEmptyState = origFm.some((l) => /^state:\s*$/.test(l));
      const hasStatus = origFm.some((l) => /^status:\s*\S+/.test(l));
      const hasProv = origFm.some((l) => /^provenance:\s*\S+/.test(l));
      const hasVerdict = origFm.some((l) => /^verdict:\s*\S+/.test(l));
      const hasProject = origFm.some((l) => /^project:\s*\S+/.test(l));
      const hasValidFrom = origFm.some((l) => /^valid_from:\s*\S+/.test(l));
      const hasConceptsKey = origFm.some((l) => /^concepts:/.test(l));
      const hasProjLinkKey = origFm.some((l) => /^project_link:\s*\S+/.test(l));

      const nextProject = cur.project || dream.inferProjectName(cur.text, cur.sources);
      const graphAuto = (relinkGraph && catalog)
        ? matchConceptLinks(cur.text, catalog, { max: 3, strictAuto: true, projectName: nextProject })
        : { concepts: [], projectLink: "" };
      const autoSrcNotes = relinkGraph ? dream.resolveSourceNotes(cur.sources) : [];

      const needProject = !hasProject && Boolean(nextProject);
      const needVerdict = cur.kind === "pattern" && !hasVerdict;
      const needValidFrom = cur.kind === "preference" && !hasValidFrom && /^\d{4}-\d{2}-\d{2}$/.test(cur.date || "");
      const needConcepts = !hasConceptsKey && graphAuto.concepts.length > 0;
      const needProjLink = !hasProjLinkKey && Boolean(graphAuto.projectLink);
      const sameArr = (a = [], b = []) => a.length === b.length && a.every((v, i) => v === b[i]);
      const needSrcNotes = relinkGraph && !sameArr(cur.sourceNotes || [], autoSrcNotes);

      // Also convert bare m-... IDs in supersedes / superseded_by to [[...]] wikilinks if targets exist.
      let needLinkSupersedes = false;
      const mappedFm = [];
      let activeList = "";
      for (const l of origFm) {
        if (/^state:\s*$/.test(l)) { mappedFm.push(`state: ${cur.state}`); activeList = ""; continue; }
        const km = /^([A-Za-z_][\w-]*):(?:\s*(.*))?$/.exec(l);
        if (km) {
          activeList = km[2] ? "" : km[1];
          if (km[1] === "superseded_by" && km[2]) {
            const rawVal = km[2].trim().replace(/^"+|"+$/g, "");
            if (idToLink.has(rawVal)) { mappedFm.push(`superseded_by: ${yamlStr(idToLink.get(rawVal))}`); needLinkSupersedes = true; continue; }
          }
          if (needSrcNotes && km[1] === "source_notes") continue;
          mappedFm.push(l);
          continue;
        }
        const im = /^(\s+-\s*)(.*)$/.exec(l);
        if (im && needSrcNotes && activeList === "source_notes") continue;
        if (im && activeList === "supersedes") {
          const rawVal = im[2].trim().replace(/^"+|"+$/g, "");
          if (idToLink.has(rawVal)) { mappedFm.push(`${im[1]}${yamlStr(idToLink.get(rawVal))}`); needLinkSupersedes = true; continue; }
        }
        mappedFm.push(l);
      }

      const metaChanged = hadEmptyState || !hasStatus || !hasProv || needVerdict || needProject || needValidFrom || needConcepts || needProjLink || needSrcNotes || needLinkSupersedes;
      if (metaChanged) {
        if (!hasStatus) mappedFm.push(`status: ${STATE_TO_STATUS[cur.state] || "active"}`);
        if (!hasProv) mappedFm.push(`provenance: ${cur.provenance}`);
        if (needProject) { mappedFm.push(`project: ${nextProject}`); inferredProject++; }
        if (needProjLink) mappedFm.push(`project_link: ${yamlStr(graphAuto.projectLink)}`);
        if (needConcepts) { mappedFm.push("concepts:", ...graphAuto.concepts.map((c) => `  - ${yamlStr(c)}`)); linkedConcepts += graphAuto.concepts.length; }
        if (needVerdict) mappedFm.push(`verdict: ${cur.verified ? "confirmed" : "pending"}`);
        if (needValidFrom) mappedFm.push(`valid_from: ${cur.date}`);
        if (needSrcNotes && autoSrcNotes.length > 0) { mappedFm.push("source_notes:", ...autoSrcNotes.map((s) => `  - ${yamlStr(s)}`)); linkedSources += autoSrcNotes.length; }
        if (hadEmptyState) repairedState++;
        const out = ["---", ...mappedFm, "---", ...lines.slice(afterFm)].join("\n");
        if (out !== raw) {
          updated++;
          changedItems.push(`${cur.id}: ${cur.text.slice(0, 48)}`);
          if (!dryRun) await resolveKernelContext(dream.plugin).host.app.vault.modify(file, out);
        }
      }

      if (renameShort) {
        const curBase = p.split("/").pop().replace(/\.md$/, "");
        taken.delete(curBase);
        const nextBase = memoryFileName({ date: cur.date, text: cur.text, preferShort: true, taken });
        taken.add(nextBase);
        if (nextBase && nextBase !== curBase) {
          renamed++;
          const nextPath = `${dream.dir}/${nextBase}.md`;
          if (!dryRun) await dream.moveVaultFile(file, nextPath);
        }
      }
    }
    if (!dryRun && (updated > 0 || renamed > 0)) {
      dream.invalidateContextCache();
      if (relinkGraph) await ensureMemoryBase(dream);
      await dream.syncOverview();
      await dream.appendLog({
        action: renameShort ? "OKF-Graph-Upgrade" : "OKF-Backfill",
        summary: `0 Token 补齐 ${updated} 条 OKF/图谱元信息（修空状态 ${repairedState}、项目 ${inferredProject}、概念边 +${linkedConcepts}、源链 +${linkedSources}、短命名 ${renamed}）`,
        items: changedItems,
      });
    }
    return { checked, updated, repairedState, inferredProject, linkedConcepts, linkedSources, renamed, dryRun };
  } finally {
    if (!dryRun) dream._suppressWatch = false;
  }
}

export async function runPolishShortTitles(dream, { limit = 25, dryRun = false, manual = true } = {}) {
  if (!dream.storeMode) throw new Error(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  if (dream.busy) { if (manual) resolveKernelContext(dream.plugin).host.notice(t("Dreaming 正在整理")); return null; }
  dream.busy = true;
  dream.progress = { phase: "collect", message: t("正在筛选待润色短命题文件名…"), startedAt: Date.now(), endedAt: 0 };
  try {
    const entries = await dream.loadEntries();
    const active = entries.filter((e) => e.state === "有效" && !e.private);
    const candidates = active.filter((e) => {
      const base = e.path.split("/").pop().replace(/\.md$/, "");
      if (/^\d{4}-\d{2}-\d{2}-/.test(base)) return true;
      if (/[的了着和与及或把被将对向在为是，、；：（([【「『《“‘-]$/u.test(base)) return true;
      const hasUnclosed = [["「", "」"], ["『", "』"], ["《", "》"], ["【", "】"], ["（", "）"], ["(", ")"]].some(([o, c]) => {
        const oi = base.lastIndexOf(o);
        const ci = base.lastIndexOf(c);
        return oi >= 0 && oi > ci;
      });
      if (hasUnclosed) return true;
      const cleanText = String(e.text || "").replace(/[\\/:*?"<>|#^[\]]/g, " ").replace(/\s+/g, " ").trim();
      return [...base].length >= 22 && base !== cleanText;
    }).slice(0, Math.max(1, Number(limit) || 25));
    if (!candidates.length) {
      dream.setProgress("done", t("短命题命名已足够精炼，无需润色"));
      if (manual) resolveKernelContext(dream.plugin).host.notice(t("短命题命名已足够精炼，无需润色"));
      return { checked: entries.length, renamed: 0, changes: [], dryRun };
    }
    dream.setProgress("model", t("正在为 {count} 条记忆生成自然短命题文件名…", { count: candidates.length }));
    const modelCfg = dreamModelConfig(resolveKernelContext(dream.plugin).host.settings);
    const prompt = `为以下长期记忆生成更自然精炼的 Obsidian 关系图谱短命题文件名（8–18 个汉字或等宽短词，不含日期、不截断引号、不要括号后缀，保留核心主体与动作）。只输出 JSON {"titles":[{"id":"m-...","short_title":"短命题"}]}。\n\n条目：\n${JSON.stringify(candidates.map((e) => ({ id: e.id, current: e.path.split("/").pop().replace(/\.md$/, ""), text: e.text })))}`;
    const data = await callJsonModelWithRetry(dream.model, prompt, modelCfg, {
      automatic: !manual,
      buildFixPrompt: (rawReply) => `你刚才的输出不是合法 JSON。请严格只输出 JSON {"titles":[{"id":"m-...","short_title":"短命题"}]}。\n\n上一次输出：\n${String(rawReply || "").slice(0, 2000)}`,
      parse: extractDreamJson,
    });
    const proposed = new Map();
    for (const item of Array.isArray(data?.titles) ? data.titles : []) {
      if (!item || typeof item.id !== "string" || typeof item.short_title !== "string") continue;
      const slug = memorySlug(item.short_title, 20);
      if ([...slug].length >= 3) proposed.set(item.id, slug);
    }
    const taken = new Set(entries.map((e) => e.path.split("/").pop().replace(/\.md$/, "")));
    const changes = [];
    if (!dryRun) dream._suppressWatch = true;
    try {
      for (const entry of candidates) {
        const nextRaw = proposed.get(entry.id);
        if (!nextRaw) continue;
        const curBase = entry.path.split("/").pop().replace(/\.md$/, "");
        if (nextRaw === curBase) continue;
        taken.delete(curBase);
        let nextBase = nextRaw;
        for (let n = 2; taken.has(nextBase); n++) nextBase = `${nextRaw}-${n}`;
        taken.add(nextBase);
        if (nextBase === curBase) continue;
        const nextPath = `${dream.dir}/${nextBase}.md`;
        if (!dryRun) {
          const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(entry.path);
          if (!file) continue;
          await dream.moveVaultFile(file, nextPath);
        }
        changes.push({ id: entry.id, from: entry.path, to: nextPath });
      }
      if (!dryRun && changes.length > 0) {
        dream.invalidateContextCache();
        await dream.syncOverview();
        await dream.appendLog({
          action: "Short-Title-Polish",
          summary: `模型润色 ${changes.length} 条图谱短命题文件名`,
          items: changes.map((c) => `${c.id}: ${c.from} → ${c.to}`),
        });
      }
    } finally {
      if (!dryRun) dream._suppressWatch = false;
    }
    dream.setProgress("done", t("短命题润色完成：重命名 {renamed} 条", { renamed: changes.length }));
    if (manual) resolveKernelContext(dream.plugin).host.notice(t("短命题润色完成：重命名 {renamed} 条", { renamed: changes.length }), 7000);
    return { checked: candidates.length, renamed: changes.length, changes, dryRun };
  } catch (e) {
    dream.setProgress("error", t("短命题润色失败：{error}", { error: e.message }));
    if (manual) resolveKernelContext(dream.plugin).host.notice(t("短命题润色未完成：{error}", { error: e.message }), 8000);
    throw e;
  } finally {
    dream.busy = false;
    dream.progress.endedAt = Date.now();
  }
}

// ---- 体检：来源密度、待审队列、重复、近似重复、同源冲突候选、待复核（B4 / B1 / B7）----
export async function runAudit(dream) {
  const entries = await dream.loadEntries();
  const seen = new Map(), duplicates = [];
  for (const e of entries) {
    const key = memoryId(e.text);
    if (seen.has(key)) duplicates.push([seen.get(key), e]); else seen.set(key, e);
  }
  const active = entries.filter((e) => e.state === "有效" && !e.private);
  const nearDuplicates = [];
  const sameSourcePairs = [];
  const srcKeyOf = (raw) => {
    const ref = parseSourceLine(raw);
    return ref.target ? `${ref.target}#${ref.blockId || ref.from || ""}` : "";
  };
  const activeSrcSets = active.map((e) => new Set((e.sources || []).map(srcKeyOf).filter(Boolean)));
  for (let i = 0; i < active.length; i++) {
    for (let j = i + 1; j < active.length; j++) {
      if (memoryId(active[i].text) === memoryId(active[j].text)) continue;
      const sim = memorySimilarity(active[i].text, active[j].text);
      if (sim.jaccard >= 0.45 || sim.containment >= 0.78) {
        nearDuplicates.push([active[i], active[j], sim]);
      } else if (activeSrcSets[i].size && activeSrcSets[j].size) {
        const shared = [...activeSrcSets[i]].filter((k) => activeSrcSets[j].has(k));
        if (shared.length) sameSourcePairs.push([active[i], active[j], shared]);
      }
    }
  }
  const byKind = { fact: 0, preference: 0, pattern: 0, lesson: 0 };
  for (const e of active) if (Object.hasOwn(byKind, e.kind)) byKind[e.kind]++;
  const cache = resolveKernelContext(dream.plugin).host?.app?.metadataCache;
  const existsInVault = typeof cache?.getFirstLinkpathDest === "function"
    ? (target) => Boolean(cache.getFirstLinkpathDest(target, ""))
    : null;
  let unanchoredVaultSources = 0;
  let externalImportSources = 0;
  for (const e of active) {
    const st = classifyAnchorStatus(e, { existsInVault });
    if (st.unanchoredVault) unanchoredVaultSources++;
    else if (st.externalImportOnly) externalImportSources++;
  }
  const conflicting = active.filter((e) => (e.conflictsWith || []).length > 0);
  const archivedPaths = await dream.listArchivedPaths();
  const archivable = (await dream.archiveDeprecated({ dryRun: true })).archived;
  const mdFiles = resolveKernelContext(dream.plugin).host?.app?.vault?.getMarkdownFiles?.() || [];
  const memPrefix = `${dream.dir}/`.toLowerCase();
  const existingNotes = mdFiles
    .map((f) => String(f?.path || ""))
    .filter((p) => p && !p.toLowerCase().startsWith(memPrefix) && !p.toLowerCase().startsWith("日记/"));
  const conceptPromotions = suggestConceptPromotions(active, {
    existingNotes: existingNotes.length ? existingNotes : null,
    minCount: 5,
  });
  const cutoff = Date.now() - 180 * 86400000;
  const hitStats = mergeHitStats(
    dream.cfg?.hitStats && typeof dream.cfg.hitStats === "object" ? dream.cfg.hitStats : {},
    readExternalHitStats(resolveKernelContext(dream.plugin).host.vaultPath),
  );
  const hitEntries = active.map((e) => ({ entry: e, hits: Number(hitStats[e.id]?.count || 0) }));
  const hitActiveCount = hitEntries.filter((x) => x.hits > 0).length;
  const topHits = hitEntries.filter((x) => x.hits > 0).sort((a, b) => b.hits - a.hits).slice(0, 5);
  const zeroHitActiveCount = hitEntries.filter((x) => x.hits === 0).length;
  const decayCandidates = collectDecayCandidates(active, hitStats);
  const profilePromotions = collectProfilePromotionHints(active, hitStats);
  const proposalOnlyCount = active.filter((e) => !e.verified && PROPOSAL_ONLY_AUDIT_RE.test(e.text)).length;
  return {
    entries,
    activeCount: active.length,
    verifiedCount: active.filter((e) => e.verified).length,
    aiDerivedUnverifiedCount: active.filter((e) => deriveTrustLevel(e) === "ai-derived").length,
    proposalOnlyCount,
    hitActiveCount,
    topHits,
    zeroHitActiveCount,
    decayCandidates,
    profilePromotions,
    unanchoredCount: unanchoredVaultSources,
    unanchoredVaultSources,
    externalImportSources,
    graphEdgesCount: active.reduce((sum, e) => sum + (e.concepts?.length || 0) + (e.projectLink ? 1 : 0) + (e.sourceNotes?.length || 0), 0),
    isolatedCount: active.filter((e) => !(e.concepts?.length) && !e.projectLink && !(e.sourceNotes?.length)).length,
    conflicting,
    archivedCount: archivedPaths.length,
    archivableCount: archivable,
    conceptPromotions,
    byKind,
    noSource: entries.filter((e) => !e.sources.length),
    unverified: entries.filter((e) => e.state === "有效" && !e.verified),
    stale: entries.filter((e) => e.state === "有效" && ((e.date && parseLocalDateMs(e.date) < cutoff) || isMemoryStale(e))),
    staleByDate: entries.filter((e) => e.state === "有效" && isMemoryStale(e)),
    duplicates,
    nearDuplicates,
    sameSourcePairs,
  };
}

export async function runHealthReport(dream) {
  const a = await runAudit(dream);
  return formatHealthReport(a, { archiveDir: dream.archiveDir });
}

export async function rewriteDreamSources(dream, path, sources) {
  const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(path);
  if (!file) return false;
  const raw = String(await resolveKernelContext(dream.plugin).host.app.vault.read(file));
  const eol = detectEol(raw);
  const lines = normalizeEol(raw).split("\n");
  const start = lines.indexOf("sources:");
  if (start < 0) return false;
  let end = start + 1;
  while (end < lines.length && /^\s+- /.test(lines[end])) end++;
  await resolveKernelContext(dream.plugin).host.app.vault.modify(file, [...lines.slice(0, start), "sources:", ...sources.map((x) => `  - ${yamlStr(unYamlStr(x))}`), ...lines.slice(end)].join(eol));
  return true;
}

// 行号会随笔记整理漂移：用存下的原文反查当前位置，能拿到块号就顺手升级成锚点。
export async function runVerifySources(dream, { write = false } = {}) {
  const entries = await dream.loadEntries();
  const drift = [], edited = [], missing = [], fixedFiles = [];
  for (const entry of entries) {
    let changed = false;
    const fixed = [];
    for (const raw of entry.sources) {
      const ref = parseSourceLine(raw);
      if (!ref.quoted || !ref.quote) { fixed.push(raw); continue; }
      const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(`${ref.target}.md`);
      if (!file) { missing.push({ entry, raw }); fixed.push(raw); continue; }
      const lines = splitLines(await resolveKernelContext(dream.plugin).host.app.vault.read(file));
      const { index: idx, looseIndex } = locateSourceQuote(lines, ref.quote, "", { allowLoose: true });
      if (idx < 0) {
        // 原文被编辑过：能定位到大致位置就只报告，不按新行号改，也不改原话。
        if (looseIndex >= 0) { edited.push({ entry, raw, line: looseIndex + 1 }); fixed.push(raw); continue; }
        missing.push({ entry, raw }); fixed.push(raw); continue;
      }
      const line = lines[idx], bid = /\^([A-Za-z0-9-]+)\s*$/.exec(line)?.[1] || "";
      if (idx + 1 !== ref.from || (bid && bid !== ref.blockId)) {
        drift.push({ entry, from: ref.from, to: idx + 1, blockId: bid });
        if (write) {
          fixed.push(formatSourceLine({ target: ref.target, blockId: bid || ref.blockId, kind: ref.kind, from: idx + 1, to: idx + 1, quote: ref.quote }));
          changed = true;
        } else fixed.push(raw);
      } else fixed.push(raw);
    }
    if (write && changed && (await rewriteDreamSources(dream, entry.path, fixed))) fixedFiles.push(entry.path);
  }
  return { checked: entries.length, drift, edited, missing, fixedFiles };
}

// 给被提炼的原文行补块号，把"行号锚点"升级成"块号锚点"，同时支持从原笔记跳回记忆。
export async function runEnsureSourceAnchors(dream, { write = false } = {}) {
  const entries = await dream.loadEntries();
  const report = { checked: 0, anchored: 0, added: 0, rewritten: 0, failed: [] };
  const files = new Map(), plans = [];
  for (const entry of entries) {
    const next = [];
    let changed = false;
    for (const raw of entry.sources) {
      const ref = parseSourceLine(raw);
      report.checked++;
      if (!ref.quoted || !ref.quote) { next.push(raw); continue; }
      if (ref.blockId) { report.anchored++; next.push(raw); continue; }
      const target = `${ref.target}.md`;
      if (target.startsWith(`${dream.dir}/`)) { next.push(raw); continue; }
      const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(target);
      if (!file) { report.failed.push({ entry, raw, why: "文件不存在" }); next.push(raw); continue; }
      if (!files.has(target)) {
        const raw = String(await resolveKernelContext(dream.plugin).host.app.vault.read(file));
        const eol = detectEol(raw);
        files.set(target, { file, eol, lines: normalizeEol(raw).split("\n") });
      }
      const rec = files.get(target);
      const { index: idx } = locateSourceQuote(rec.lines, ref.quote);
      if (idx < 0) { report.failed.push({ entry, raw, why: "原文找不到" }); next.push(raw); continue; }
      const existing = /\^([A-Za-z0-9-]+)\s*$/.exec(rec.lines[idx])?.[1] || "";
      const anchor = existing || memoryAnchorId(target, rec.lines[idx]);
      // 只追加，不规范化原行（连行尾空格也保留），保证是纯追加。
      if (!existing) { rec.lines[idx] = `${rec.lines[idx]} ^${anchor}`; report.added++; }
      else report.anchored++;
      next.push(formatSourceLine({ target: ref.target, blockId: anchor, kind: ref.kind, from: idx + 1, to: idx + 1, quote: ref.quote }));
      changed = true;
    }
    if (changed) plans.push({ entry, sources: next });
  }
  if (!write) return report;
  for (const { file, eol, lines } of files.values()) await resolveKernelContext(dream.plugin).host.app.vault.modify(file, lines.join(eol));
  for (const plan of plans) if (await rewriteDreamSources(dream, plan.entry.path, plan.sources)) report.rewritten++;
  return report;
}

// 反向跳转：在被提炼的列表项下面补一行回链。段落不碰（往段落里插行会打断渲染）；
// 同一个顶层块里多条来源只加一次，避免相邻几行重复插同一行。
export async function runEnsureReverseLinks(dream, { write = false } = {}) {
  const entries = await dream.loadEntries();
  const report = { checked: 0, linked: 0, already: 0, skipped: 0, failed: [] };
  const esc = (s) => String(s || "").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const files = new Map(), seen = new Set(), ours = new RegExp(`^\\s*- ⤴ \\[\\[${esc(dream.dir)}/[^\\]]+\\]\\]\\s*$`);
  // 以前加过回链的文件也要读一遍：记忆被删掉后，它的来源文件不会再出现在当前来源里，
  // 只靠"当前来源"去清理会留下孤儿回链。
  for (const path of Array.isArray(dream.cfg.backlinked) ? dream.cfg.backlinked : []) {
    const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(path);
    if (!file) continue;
    const rawText = String(await resolveKernelContext(dream.plugin).host.app.vault.read(file));
    const eol = detectEol(rawText);
    files.set(path, { file, eol, original: rawText, lines: normalizeEol(rawText).split("\n").filter((l) => !ours.test(l)), inserts: [] });
  }
  for (const entry of entries) {
    const link = `[[${entry.path.replace(/\.md$/, "")}]]`;
    for (const raw of entry.sources) {
      const ref = parseSourceLine(raw);
      if (!ref.quoted) continue;
      report.checked++;
      const target = `${ref.target}.md`;
      if (target.startsWith(`${dream.dir}/`)) continue;
      const file = resolveKernelContext(dream.plugin).host.app.vault.getAbstractFileByPath(target);
      if (!file) { report.failed.push({ entry, raw, why: "文件不存在" }); continue; }
      if (!files.has(target)) {
        // 每次先清掉自己以前加的回链，保证重复运行结果一致、也不会越加越多。
        const rawText = String(await resolveKernelContext(dream.plugin).host.app.vault.read(file));
        const eol = detectEol(rawText);
        files.set(target, { file, eol, original: rawText, lines: normalizeEol(rawText).split("\n").filter((l) => !ours.test(l)), inserts: [] });
      }
      const rec = files.get(target);
      const { index: idx } = locateSourceQuote(rec.lines, ref.quote, ref.blockId);
      if (idx < 0) { report.failed.push({ entry, raw, why: "原文找不到" }); continue; }
      if (!LIST_RE.test(rec.lines[idx])) { report.skipped++; continue; }
      let outer = idx;
      for (let parent = parentItem(rec.lines, outer); parent >= 0; parent = parentItem(rec.lines, parent)) outer = parent;
      const key = `${target}|${outer}|${link}`;
      if (seen.has(key)) { report.already++; continue; }
      seen.add(key);
      // 被用户改过、因而不匹配"纯回链形状"的行会留在 rec.lines 里：
      // 子树里已经有这条链接就不再插第二行，免得留一行重复。
      const end0 = subtreeEnd(rec.lines, outer);
      if (rec.lines.slice(outer, end0).some((l) => l.includes(link))) { report.already++; continue; }
      let end = end0;
      while (end > outer + 1 && !rec.lines[end - 1].trim()) end--;
      const indent = ((/^[ \t]*/.exec(rec.lines[outer]) || [""])[0]) + "\t";
      rec.inserts.push({ at: end, line: `${indent}- ⤴ ${link}` });
    }
  }
  const pending = [...files.values()].reduce((n, r) => n + r.inserts.length, 0);
  if (!write) { report.linked = pending; return report; }
  for (const rec of files.values()) {
    rec.inserts.sort((a, b) => b.at - a.at);
    for (const ins of rec.inserts) rec.lines.splice(ins.at, 0, ins.line);
    const next = rec.lines.join(rec.eol || "\n");
    if (next !== rec.original) await resolveKernelContext(dream.plugin).host.app.vault.modify(rec.file, next);
    report.linked += rec.inserts.length;
  }
  dream.cfg.backlinked = [...files.entries()].filter(([, rec]) => rec.inserts.length).map(([path]) => path);
  await resolveKernelContext(dream.plugin).host.saveSettings();
  return report;
}
