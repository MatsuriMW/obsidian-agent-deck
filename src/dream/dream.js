// Consolidate written evidence into portable Markdown; never rewrite user sections.
import { resolveDataPaths } from "../data-paths.js";
import { vaultEntry } from "../host/host-bridge.js";
import { dayKey, journalPath } from "../constants.js";
import { ensureVaultFolder } from "../notes/updates.js";
import { buildGeneratedMatchers, isGeneratedVaultFile } from "../context-core/note-hygiene.js";
import { collectDreamEvidence, evidenceBlocks } from "./evidence.js";
import { runJournalModel } from "../llm.js";
import { MEMORY_LABELS as LABELS, activeMemory, assignMemoryScope, buildConsolidationPrompt, buildExtractionPrompt, collectLearningProposals, dreamModelConfig, ensureMemoryBase, memoryEntries, memoryId, notePath, prepareMemoryScopes, reconcileDreamEntries as reconcile, relatedMemories } from "./entries.js";
import { deriveTrustLevel, extractMemoryRules, isReservedMemoryFile, memoryRevision } from "../memory/store.js";
import { expandImportedDocs } from "../memory/import-parser.js";
import { buildConceptAliasMap, buildVaultConceptCatalog, expandExtendsMemories, expandGraphMemories, matchConceptLinks, normalizeLinkName } from "../memory/graph.js";
import { isMemoryCurrent, isPathExcluded, memoryInProject, memoryProjectKey, normalizeProjectKey, pickMemoriesFromEntries, selectMemoryProfile } from "../core/memory-query-core.js";
import { formatProjectGlossary, loadProjectDomain, loadProjectGlossary, matchGlossary, withGlossaryAliases } from "../context-core/project-glossary.js";
import { mergeHitStats, readExternalHitStats } from "../context-core/mcp-telemetry.js";
import { DreamSharing } from "./sharing.js";
import { PROFILE_DYNAMIC_CAVEAT, PROFILE_STATIC_CAVEAT, callJsonModelWithRetry, formatMemoryBlock, memoryLine, memorySection, parseConsolidationPlan, parseMemories, pickMemories } from "./parser.js";
import { addDreamEntryLinks, appendDreamLog, clearDreamConflictEdges, inferDreamProjectName, listDreamArchivedPaths, listDreamEntryPaths, loadDreamArchivedEntries, loadDreamEntries, moveDreamVaultFile, readDreamFile, reconcileDreamEntryFile, resolveDreamSourceNotes, setDreamEntryState, syncDreamOverview, updateDreamEntry, writeDreamEntry, writeDreamFile } from "./store.js";
import { archiveDeprecatedDreamEntries, importDreamEntries, migrateDreamToStore, restoreArchivedDreamEntry } from "./archive.js";
import { rewriteDreamSources, runAudit, runBackfillOkfMetadata, runEnsureReverseLinks, runEnsureSourceAnchors, runHealthReport, runPolishShortTitles, runVerifySources } from "./maintenance.js";
import { registerContextResolver } from "../delegation/harness.js";
import { resolveDispatchFolder, sameFolder } from "../projects/folders.js";
import { t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export { notePath, memoryEntries, evidenceBlocks, dreamModelConfig, activeMemory, relatedMemories };
export { parseMemories, parseConsolidationPlan, pickMemories, memorySection };

export function registerDreamContextResolver(plugin) {
  return registerContextResolver({
    name: "dream-memory",
    resolve: async (context) => {
      const host = resolveKernelContext(plugin).host;
      const dreaming = resolveKernelContext(plugin).memory.dreaming;
      if (!dreaming) return null;
      const task = [context.block?.text || "", ...(context.contextLines || [])].join("\n");
      const o = context.opts || {};
      const dispatch = resolveDispatchFolder({
        settings: host.settings,
        explicitCwd: o.cwd || "",
        explicitVault: Boolean(o.explicitVault),
        explicitName: o.projectName || "",
        agentCwd: host.settings?.delegate?.[o.agent]?.cwd || "",
        vaultPath: host.vaultPath,
        notePath: context.file?.path || "",
        contextLines: context.contextLines || [],
        blockText: context.block?.text || "",
      });
      const proj = o.memoryProjectName ?? (o.projectName || dispatch.projectName || "");
      const isCodeProject = Boolean(
        proj || (dispatch.folder && host.vaultPath && !sameFolder(dispatch.folder, host.vaultPath)),
      );
      const { section, staticSection, picked, staticPicked } = await dreaming.pickContext(task, {
        projectName: proj,
        isCodeProject,
        refs: (context.refs || []).map((r) => r.target),
        excludeIds: o.excludeMemoryIds || null,
      });
      const allPicked = [...(staticPicked || []), ...(picked || [])];
      const allIds = [...new Set(allPicked.map((e) => e.id).filter(Boolean))];
      return (staticSection || section)
        ? { ...(staticSection ? { prefixSection: staticSection } : {}), ...(section ? { section } : {}), memoryIds: allIds }
        : null;
    },
  });
}

export function companionInstalled(app) {
  const plugins = app.plugins;
  return !!(plugins?.manifests?.["telegram-companion"] || plugins?.getPlugin?.("telegram-companion") || plugins?.plugins?.["telegram-companion"]);
}

export const DREAM_START = "<!-- agent-deck:dream:start -->";
export const DREAM_END = "<!-- agent-deck:dream:end -->";
export function profileWithDream(profile, memory) {
  const section = `${DREAM_START}\n## Agent Deck · Dreaming 长期记忆\n\n${memory.trim()}\n${DREAM_END}`;
  const start = profile.indexOf(DREAM_START), end = profile.indexOf(DREAM_END);
  if ((start < 0) !== (end < 0) || (start >= 0 && (end < start || profile.indexOf(DREAM_START, start + 1) >= 0 || profile.indexOf(DREAM_END, end + 1) >= 0))) throw new Error(t("陪伴档案中的 Dreaming 区段不完整，请先修复标记"));
  return start < 0 ? profile.trimEnd() + "\n\n" + section + "\n" : profile.slice(0, start) + section + profile.slice(end + DREAM_END.length);
}

export class Dreaming {
  constructor(plugin, model = runJournalModel) {
    this.plugin = plugin;
    this.model = model;
    this.supportsStreaming = model === runJournalModel;
    this.busy = false;
    this.progress = { phase: "idle", message: t("尚未开始"), startedAt: 0, endedAt: 0 };
    this.sharing = new DreamSharing(plugin, () => resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(this.memoryPath) ? this.read(this.memoryPath) : null);
  }
  modelStream(prompt, cfg = {}, opts = {}) {
    return this.model(prompt, cfg, opts);
  }
  setProgress(phase, message) { this.progress = { ...this.progress, phase, message }; }
  get cfg() { return resolveKernelContext(this.plugin).host.settings.dream; }
  get paths() { return resolveDataPaths(resolveKernelContext(this.plugin).host.settings); }
  get memoryPath() {
    const path = notePath(this.paths.overview);
    return vaultEntry(resolveKernelContext(this.plugin).host.app?.vault, path)?.path || path;
  }
  read(p) { return readDreamFile(this, p); }
  write(p, text) { return writeDreamFile(this, p, text); }

  _generatedMatchers() {
    const settings = resolveKernelContext(this.plugin).host.settings;
    return buildGeneratedMatchers({
      dataDir: resolveDataPaths(settings).root, memoryDir: this.dir, dreamPath: this.cfg.path,
      retainedDataFiles: settings.retainedDataFiles, dataMigration: settings.dataMigration,
      sharedDir: this.cfg.share?.dir, doneArchivePath: settings.doneArchivePath,
    });
  }

  _conceptCatalogOpts() {
    const vault = resolveKernelContext(this.plugin).host?.app?.vault;
    const mc = resolveKernelContext(this.plugin).host?.app?.metadataCache;
    const mdFiles = vault?.getMarkdownFiles?.() || [];
    if (!mdFiles.length) return null;
    const matchers = this._generatedMatchers();
    const publicFiles = mdFiles.flatMap((f) => {
      if (isGeneratedVaultFile(f.path, "", matchers).isGenerated) return [];
      const fm = mc?.getFileCache?.(f)?.frontmatter;
      if (String(fm?.private).toLowerCase() === "true" || isPathExcluded(f.path, resolveKernelContext(this.plugin).host.settings?.delegate?.excludedDirs)) return [];
      return [{ path: f.path, aliases: fm?.aliases }];
    });
    const publicPaths = new Set(publicFiles.map((f) => f.path));
    const incomingCounts = new Map();
    const memPrefix = `${this.dir}/`.toLowerCase();
    if (mc?.resolvedLinks) {
      for (const [srcPath, dsts] of Object.entries(mc.resolvedLinks)) {
        if (!publicPaths.has(srcPath) || srcPath.toLowerCase().startsWith(memPrefix)) continue;
        for (const dst of Object.keys(dsts || {})) {
          incomingCounts.set(dst, (incomingCounts.get(dst) || 0) + 1);
        }
      }
    }
    return {
      items: publicFiles,
      opts: {
        excludedDirs: resolveKernelContext(this.plugin).host.settings?.delegate?.excludedDirs || [],
        memoryDir: this.dir,
        incomingCounts: incomingCounts.size ? incomingCounts : null,
        exemptProjects: Object.keys(resolveKernelContext(this.plugin).host.settings?.projectFolders || {}),
      },
    };
  }
  buildConceptCatalog() {
    const data = this._conceptCatalogOpts();
    return data ? buildVaultConceptCatalog(data.items, data.opts) : null;
  }
  buildAliasMap() {
    const data = this._conceptCatalogOpts();
    return data ? buildConceptAliasMap(data.items, data.opts) : null;
  }

  buildConceptParents() {
    const parents = new Map();
    const vault = resolveKernelContext(this.plugin).host?.app?.vault;
    const mc = resolveKernelContext(this.plugin).host?.app?.metadataCache;
    const mdFiles = vault?.getMarkdownFiles?.() || [];
    if (!mdFiles.length || !mc?.getFileCache) return parents;
    const memPrefix = `${this.dir}/`.toLowerCase();
    for (const f of mdFiles) {
      const lp = String(f.path || "").toLowerCase();
      if (lp.startsWith(memPrefix) || lp.startsWith("日记/")) continue;
      const fm = mc.getFileCache(f)?.frontmatter;
      if (!fm || String(fm.private).toLowerCase() === "true" || isPathExcluded(f.path, resolveKernelContext(this.plugin).host.settings?.delegate?.excludedDirs)) continue;
      const list = [];
      for (const field of [fm.father, fm.domain]) {
        for (const item of Array.isArray(field) ? field : [field]) {
          const name = normalizeLinkName(item);
          if (name) list.push(name);
        }
      }
      if (list.length) {
        const base = f.path.split("/").pop().replace(/\.md$/i, "");
        parents.set(normalizeProjectKey(base), [...new Set(list)]);
      }
    }
    return parents;
  }

  recordHits(ids = []) {
    const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((id) => String(id || "").trim()).filter(Boolean))];
    if (!cleanIds.length || !resolveKernelContext(this.plugin).host?.settings) return false;
    const dreamCfg = (resolveKernelContext(this.plugin).host.settings.dream ||= {});
    const stats = (dreamCfg.hitStats && typeof dreamCfg.hitStats === "object") ? dreamCfg.hitStats : (dreamCfg.hitStats = {});
    const now = new Date().toISOString().slice(0, 10);
    for (const id of cleanIds) {
      const prev = stats[id] && typeof stats[id] === "object" ? stats[id] : { count: 0, lastAt: "" };
      stats[id] = { count: (Number(prev.count) || 0) + 1, lastAt: now };
    }
    const keys = Object.keys(stats);
    if (keys.length > 400) {
      const drop = keys
        .sort((a, b) => String(stats[a]?.lastAt || "").localeCompare(String(stats[b]?.lastAt || "")) || (stats[a]?.count || 0) - (stats[b]?.count || 0))
        .slice(0, keys.length - 400);
      for (const k of drop) delete stats[k];
    }
    if (typeof resolveKernelContext(this.plugin).host.saveSettingsSoon === "function") resolveKernelContext(this.plugin).host.saveSettingsSoon();
    else resolveKernelContext(this.plugin).host.saveSettings?.();
    return true;
  }

  invalidateContextCache() {
    this._ctxCache = null;
  }

  // 派发上下文用：按任务文本与任务域/图谱边挑出相关记忆段落，并合成常驻画像（static）与近期活跃上下文（dynamic）。
  async pickContext(text, { projectName = "", isCodeProject = null, excludeIds = null, refs = [], limit = 5, maxChars = 1200 } = {}) {
    const empty = { section: "", staticSection: "", picked: [], staticPicked: [], dynamicPicked: [], details: [] };
    if (this.cfg?.inject === false) return empty;
    if (!String(text || "").trim()) return empty;
    try {
      const now = Date.now();
      let entries, catalog, conceptParents, aliasMap;
      if (this.storeMode && this._ctxCache && (now - this._ctxCache.at) < 15000 && this._ctxCache.dir === this.dir) {
        ({ entries, catalog, conceptParents, aliasMap } = this._ctxCache);
      } else {
        entries = this.storeMode ? await this.loadEntries() : memoryEntries(await this.read(this.memoryPath));
        catalog = this.buildConceptCatalog();
        conceptParents = this.buildConceptParents();
        aliasMap = this.buildAliasMap();
        if (this.storeMode) {
          this._ctxCache = { at: now, dir: this.dir, entries, catalog, conceptParents, aliasMap };
        }
      }
      const glossary = this.projectGlossary(projectName);
      const glossarySection = formatProjectGlossary(glossary, matchGlossary(glossary, text));
      const domainName = loadProjectDomain(resolveKernelContext(this.plugin).host.vaultPath, projectName, { configDir: resolveKernelContext(this.plugin).host.app.vault?.configDir, excludedDirs: resolveKernelContext(this.plugin).host.settings?.delegate?.excludedDirs, projectFolders: resolveKernelContext(this.plugin).host.settings?.projectFolders });
      const mergedHitStats = mergeHitStats(
        this.cfg?.hitStats,
        readExternalHitStats(resolveKernelContext(this.plugin).host.vaultPath),
      );
      const profile = selectMemoryProfile(entries, {
        projectName, projectScopedDynamic: Boolean(domainName),
        isCodeProject,
        excludeIds,
        nowMs: now,
        hitStats: mergedHitStats,
      });
      const excludedWithStatic = new Set([
        ...(excludeIds instanceof Set ? excludeIds : (Array.isArray(excludeIds) ? excludeIds : [])),
        ...profile.staticIds,
      ]);
      const candidates = entries.filter((entry) => isMemoryCurrent(entry, { nowMs: now }) && memoryInProject(entry, projectName));
      const graphHits = expandGraphMemories(candidates, text, { seedRefs: refs, projectName, catalog, conceptParents });
      const pickOpts = {
        limit,
        maxChars,
        formatLine: memoryLine,
        projectName,
        domainName,
        isCodeProject,
        excludeIds: excludedWithStatic,
        graphHits,
        aliasMap: withGlossaryAliases(aliasMap, glossary),
        hitStats: mergedHitStats,
        returnDetails: true,
      };
      let queryDetails = pickMemoriesFromEntries(candidates, text, pickOpts);
      const before = graphHits.size;
      expandExtendsMemories(candidates, graphHits, { seedEntryIds: queryDetails.map(({ entry }) => entry.id), limit: 4 });
      if (graphHits.size > before) queryDetails = pickMemoriesFromEntries(candidates, text, pickOpts);
      const queryPicked = queryDetails.map((d) => d.entry);
      const queryPickedIds = new Set(queryPicked.map((e) => e.id));
      const dynamicPicked = profile.dynamicEntries.filter((e) => !queryPickedIds.has(e.id));
      const staticSection = formatMemoryBlock(PROFILE_STATIC_CAVEAT, profile.staticEntries);
      const dynamicSection = formatMemoryBlock(PROFILE_DYNAMIC_CAVEAT, dynamicPicked);
      const querySection = memorySection(queryPicked);
      const section = [glossarySection, dynamicSection, querySection].filter(Boolean).join("\n\n");
      const details = [
        ...profile.staticEntries.map((entry) => ({ entry, score: 0, why: [t("常驻画像")], projectMatch: false, trust: entry.trust || deriveTrustLevel(entry), stale: false })),
        ...dynamicPicked.map((entry) => ({ entry, score: 0, why: [t("近期动态")], projectMatch: false, trust: entry.trust || deriveTrustLevel(entry), stale: false })),
        ...queryDetails,
      ];
      return {
        section,
        staticSection,
        glossarySection,
        picked: [...dynamicPicked, ...queryPicked],
        staticPicked: profile.staticEntries,
        dynamicPicked,
        details,
      };
    } catch (e) { console.error("[agent-deck] 读取长期记忆失败", e); return empty; }
  }

  projectGlossary(project) {
    return loadProjectGlossary(resolveKernelContext(this.plugin).host.vaultPath, project, {
      configDir: resolveKernelContext(this.plugin).host.app.vault?.configDir,
      excludedDirs: resolveKernelContext(this.plugin).host.settings?.delegate?.excludedDirs,
      projectFolders: resolveKernelContext(this.plugin).host.settings?.projectFolders,
    });
  }

  async previewContext(text, opts = {}) {
    return (await this.pickContext(text, opts)).details;
  }

  // 派发上下文用：按任务文本挑出相关记忆段落；开关关闭或没有相关条目时返回空串。
  async contextSection(text, opts = {}) {
    return (await this.pickContext(text, opts)).section;
  }

  // ---- 记忆库（一文一条）----
  get storeMode() { return this.cfg?.store === "files"; }
  get dir() {
    const dir = this.paths.memoryDir;
    return vaultEntry(resolveKernelContext(this.plugin).host.app?.vault, dir)?.path || dir;
  }
  get archiveDir() { return this.paths.memoryArchive; }

  ensureFolder(dirPath) { return ensureVaultFolder(resolveKernelContext(this.plugin).host.app, dirPath); }
  moveVaultFile(file, nextPath) { return moveDreamVaultFile(this, file, nextPath); }
  listEntryPaths() { return listDreamEntryPaths(this); }
  listArchivedPaths() { return listDreamArchivedPaths(this); }
  loadEntries() { return loadDreamEntries(this); }
  loadArchivedEntries() { return loadDreamArchivedEntries(this); }
  resolveSourceNotes(sources = [], evidence = []) { return resolveDreamSourceNotes(this, sources, evidence); }
  inferProjectName(text = "", evidence = []) { return inferDreamProjectName(this, text, evidence); }
  writeEntry(memory, evidence = [], state = "有效") { return writeDreamEntry(this, memory, evidence, state); }

  isEntryPath(path) {
    const p = String(path || "").replace(/\\/g, "/");
    const prefix = `${this.dir}/`;
    return p.startsWith(prefix) && /\.md$/i.test(p) && !isReservedMemoryFile(p) && !p.slice(prefix.length).includes("/");
  }

  async readExtractionRules() {
    if (!this.storeMode) return "";
    return extractMemoryRules(await this.read(this.paths.memoryRules), 1500);
  }

  reconcileFile(file) { return reconcileDreamEntryFile(this, file); }

  async createEntry({ text, kind = "fact", date = "", state = "有效", sources = [] }) {
    const clean = String(text || "").replace(/[\r\n]+/g, " ").trim();
    if (!clean) throw new Error(t("记忆内容不能为空"));
    if (!this.storeMode) await this.migrateToStore();
    const id = memoryId(clean);
    const path = await this.writeEntry({ id, kind, text: clean, date }, sources, state);
    await this.syncOverview();
    await ensureMemoryBase(this);
    return { path, id };
  }

  importEntries(entries = []) { return importDreamEntries(this, entries); }

  // 模式 B：按文档分批交给 Dreaming 模型提炼为候选记忆条目（不直接改原文档，避免多文档挤在同一 12 条上限内）。
  /** @param {any[]} [docs] @param {{ onProgress?: any }} [opts] */
  async extractFromDocs(docs = [], { onProgress } = {}) {
    const expanded = expandImportedDocs(docs);
    const docGroups = expanded
      .map((doc) => ({
        doc,
        blocks: evidenceBlocks(doc.content, doc.path || doc.name, { aiOnly: false }).map((b) => ({
          ...b,
          kind: "user",
          date: doc.date || "",
        })),
      }))
      .filter((g) => g.blocks.length);
    const total = docGroups.reduce((n, g) => n + g.blocks.length, 0);
    if (!total) return [];
    const existing = this.storeMode ? await this.loadEntries() : memoryEntries(await this.read(this.memoryPath));
    const known = new Set(existing.map((e) => e.id));
    const modelCfg = dreamModelConfig(resolveKernelContext(this.plugin).host.settings);
    const catalog = this.buildConceptCatalog();
    const rulesText = await this.readExtractionRules();
    const rulesHint = rulesText ? `\n\n用户自定义提取规则（优先遵守）：\n${rulesText}` : "";
    const results = [], seen = new Set();
    let done = 0, seq = 0;

    for (const { doc, blocks } of docGroups) {
      let cursor = 0;
      while (cursor < blocks.length) {
        const sources = new Map();
        let budget = 48000;
        while (cursor < blocks.length) {
          const id = `S${++seq}`;
          const s = blocks[cursor];
          const cost = JSON.stringify({ id, ...s }).length + 1;
          if (sources.size && cost > budget) { seq--; break; }
          sources.set(id, s);
          budget -= cost;
          cursor++;
          done++;
        }
        onProgress?.({ done, total, batchSize: sources.size, doc: doc.name });
        const batchText = [...sources.values()].map((s) => s.text).join("\n");
        const candidates = catalog ? matchConceptLinks(batchText, catalog, { max: 12, strictAuto: false }).candidateNames : [];
        const allowedConcepts = candidates.length ? new Set(candidates) : null;
        const candHint = candidates.length
          ? `\n库内真实概念候选（concepts 仅可从中选 0-3 个，禁止编造）：${JSON.stringify(candidates)}`
          : "";
        const scope = await prepareMemoryScopes(this, sources, existing);
        const prompt = buildExtractionPrompt({
          allowedDomains: scope.allowed,
          candHint,
          rulesHint,
          existingJson: relatedMemories([...existing, ...results], sources),
          sourcesJson: JSON.stringify([...sources].map(([id, s]) => ({ id, path: s.path, kind: s.kind, line: s.line, endLine: s.endLine, text: s.text }))),
          mode: "docs",
        });
        const extracted = await callJsonModelWithRetry(this.model, prompt, modelCfg, {
          automatic: false,
          buildFixPrompt: (rawReply) => `你刚才的输出不是合法 JSON。请严格只输出 JSON {"memories":[...]}，不要代码块或解释。无可保存记忆时输出 {"memories":[]}。\n\n上一次输出：\n${String(rawReply || "").slice(0, 2000)}`,
          parse: (raw) => parseMemories(raw, sources, existing, { strict: false, allowedConcepts }),
        });
        for (const m of extracted.map((memory) => assignMemoryScope(memory, scope))) {
          if (known.has(m.id) || seen.has(m.id)) continue;
          seen.add(m.id);
          const firstSrc = sources.get(m.sources[0]);
          const date = m.date || /^\d{4}-\d{2}-\d{2}/.exec(String(firstSrc?.date || ""))?.[0] || new Date().toISOString().slice(0, 10);
          const srcLines = (m.quotes || []).map((q) => {
            const s = sources.get(q.source);
            if (!s) return "";
            const label = String(s.path || "外部文档").replace(/\.md$/i, "");
            const ref = label.includes("/") && !label.startsWith("http") ? `[[${label}]]` : label;
            return `${ref}（第 ${s.line}—${s.endLine} 行）；原文：${String(q.text).replace(/[\r\n]+/g, " ")}`;
          }).filter(Boolean);
          results.push({
            id: m.id,
            kind: m.kind,
            type: LABELS[m.kind] || m.kind,
            text: m.text,
            state: "有效",
            date,
            sources: srcLines,
            generatedBy: "dream-import",
            ...(m.scopePending ? { scopePending: true, status: "proposed" } : {}),
            ...(m.shortTitle ? { shortTitle: m.shortTitle } : {}),
            ...(m.description ? { description: m.description } : {}),
            ...(m.project ? { project: m.project } : {}),
            ...(m.domain ? { domain: m.domain } : {}),
            ...(m.concepts?.length ? { concepts: m.concepts } : {}),
            ...(m.tags?.length ? { tags: m.tags } : {}),
            ...(m.staleAfter ? { staleAfter: m.staleAfter } : {}),
          });
        }
      }
    }
    return results;
  }

  async setEntryState(path, state, opts = {}) {
    const pending = this._stateWrite = Promise.resolve(this._stateWrite).catch(() => {})
      .then(() => setDreamEntryState(this, path, state, opts));
    try { return await pending; } finally { if (this._stateWrite === pending) this._stateWrite = null; }
  }

  _setEntryState(path, state, opts = {}) { return setDreamEntryState(this, path, state, opts); }
  appendLog(opts = {}) { return appendDreamLog(this, opts); }
  backfillOkfMetadata(opts = {}) { return runBackfillOkfMetadata(this, opts); }
  addEntryExtends(path, links = []) { return addDreamEntryLinks(this, path, "extends", links); }
  addEntryConflicts(path, links = []) { return addDreamEntryLinks(this, path, "conflicts_with", links); }
  clearConflictEdgesFor(targetPath, peerPaths = null) { return clearDreamConflictEdges(this, targetPath, peerPaths); }
  archiveDeprecated(opts = {}) { return archiveDeprecatedDreamEntries(this, opts); }
  restoreArchivedEntry(archivePath, opts = {}) { return restoreArchivedDreamEntry(this, archivePath, opts); }
  polishShortTitles(opts = {}) { return runPolishShortTitles(this, opts); }
  updateEntry(path, patch = {}) { return updateDreamEntry(this, path, patch); }
  syncOverview() { return syncDreamOverview(this); }
  audit() { return runAudit(this); }
  healthReport() { return runHealthReport(this); }
  verifySources(opts = {}) { return runVerifySources(this, opts); }
  rewriteSources(path, sources) { return rewriteDreamSources(this, path, sources); }
  ensureSourceAnchors(opts = {}) { return runEnsureSourceAnchors(this, opts); }
  ensureReverseLinks(opts = {}) { return runEnsureReverseLinks(this, opts); }
  migrateToStore() { return migrateDreamToStore(this); }

  async collect() {
    const p = this.plugin, candidates = new Set();
    const aiOnly = this.cfg?.scope === "ai-records";
    for (let i = 0; i < 14; i++) candidates.add(journalPath(p.app, p.settings, dayKey(Date.now() - i * 86400000, p.settings)));
    for (const job of Object.values(p.jobs || {}).sort((a, b) => b.startedAt - a.startedAt).slice(0, 14)) if (job.path) candidates.add(job.path);
    const plugins = p.app.plugins, companion = plugins?.getPlugin?.("telegram-companion") || plugins?.plugins?.["telegram-companion"];
    const matchers = this._generatedMatchers();
    for (const path of candidates) if (isGeneratedVaultFile(path, "", matchers).isGenerated) candidates.delete(path);
    candidates.delete(companion?.companion?.cfg?.profilePath);
    return collectDreamEvidence(candidates, path => this.read(path), {
      aiOnly,
      excludedDirs: p.settings.delegate?.excludedDirs,
    });
  }
  async tick() {
    const interval = this.cfg.lastError ? 3600000 : this.cfg.coverage?.pending ? 60000 : 86400000;
    if (this.busy || resolveKernelContext(this.plugin).host.settings.dataMigration) return;
    if (!this.storeMode || !this.cfg.enabled || Date.now() - (this.cfg.lastAttempt || 0) < interval) { await this.sharing.tick(); return; }
    await this.run(false);
  }
  async analyzeMemoryBatchDetailed(sources, { entries, rejected, modelCfg, automatic }) {
    const scope = await prepareMemoryScopes(this, sources, entries);
    const batchText = [...sources.values()].map((s) => s.text).join("\n");
    const catalog = this.buildConceptCatalog();
    const candidates = catalog ? matchConceptLinks(batchText, catalog, { max: 12, strictAuto: false }).candidateNames : [];
    const allowedConcepts = candidates.length ? new Set(candidates) : null;
    const candHint = candidates.length
      ? `\n库内真实概念候选（concepts 仅可从中选 0-3 个，禁止编造）：${JSON.stringify(candidates)}`
      : "";
    const rulesText = await this.readExtractionRules();
    const rulesHint = rulesText ? `\n\n用户自定义提取规则（优先遵守）：\n${rulesText}` : "";
    const prompt = buildExtractionPrompt({
      candHint,
      rulesHint,
      allowedDomains: scope.allowed,
      existingJson: relatedMemories(entries, sources),
      rejectedJson: relatedMemories(rejected, sources, 8000),
      sourcesJson: JSON.stringify([...sources].map(([id, s]) => ({ id, ...s }))),
      mode: "journal",
    });
    const dropped = [];
    const memories = await callJsonModelWithRetry(this.model, prompt, modelCfg, {
      automatic,
      onRetry: () => { dropped.length = 0; },
      buildFixPrompt: (rawReply) => `你刚才的输出不是合法 JSON。请严格只输出 JSON {"memories":[...]}，不要代码块或解释。无可保存记忆时输出 {"memories":[]}。\n\n上一次输出：\n${String(rawReply || "").slice(0, 2000)}`,
      parse: (raw) => parseMemories(raw, sources, entries, { strict: false, report: dropped, allowedConcepts }),
    });
    return { memories: memories.map((memory) => assignMemoryScope(memory, scope)), dropped };
  }

  async analyzeMemoryBatch(sources, opts) {
    return (await this.analyzeMemoryBatchDetailed(sources, opts)).memories;
  }

  // Sleep-Time Consolidation：定期整理记忆库（合并近似重复、淘汰明显过期的未确认条目、标出互斥冲突待人审）。
  async consolidate({ manual = true, dryRun = false } = {}) {
    if (!this.storeMode) throw new Error(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
    if (this.busy) { if (manual) resolveKernelContext(this.plugin).host.notice(t("Dreaming 正在整理")); return null; }
    this.busy = true;
    const p = this.plugin;
    this.progress = { phase: "collect", message: t("正在检查记忆库重复与冲突…"), startedAt: Date.now(), endedAt: 0 };
    try {
      const a = await this.audit();
      const active = (a.entries || []).filter((e) => isMemoryCurrent(e));
      if (active.length < 2) {
        const res = { merged: 0, deprecated: 0, conflicts: [], dryRun, plan: { merges: [], deprecate: [], conflicts: [] } };
        this.setProgress("done", t("记忆巩固完成：暂无可合并条目"));
        if (manual) p.notice(t("记忆巩固完成：暂无可合并条目"));
        return res;
      }
      // 优先挑选近似重复、同源对与 >90 天零命中未确认 AI 衰减候选进巩固窗口，受 32000 字符上限保护。
      const decayIds = new Set((a.decayCandidates || []).map((e) => e.id));
      const hitStats = this.cfg?.hitStats && typeof this.cfg.hitStats === "object" ? this.cfg.hitStats : {};
      const priorityIds = new Set(decayIds);
      for (const [x, y] of a.nearDuplicates) { priorityIds.add(x.id); priorityIds.add(y.id); }
      for (const [x, y] of a.sameSourcePairs) { priorityIds.add(x.id); priorityIds.add(y.id); }
      const ordered = [...active].sort((x, y) => {
        const px = priorityIds.has(x.id) ? 1 : 0, py = priorityIds.has(y.id) ? 1 : 0;
        if (px !== py) return py - px;
        return String(y.date || "").localeCompare(String(x.date || ""));
      });
      const batch = [];
      let budget = 32000;
      for (const e of ordered) {
        if (batch.length >= 60) break;
        const hits = Number(hitStats[e.id]?.count || 0);
        const item = { id: e.id, kind: e.kind, text: e.text, date: e.date, project: e.project || "", concepts: e.concepts || [], tags: e.tags || [], verified: Boolean(e.verified), hits, ...(decayIds.has(e.id) ? { zeroHit90dAi: true } : {}), sources: (e.sources || []).slice(0, 2) };
        const cost = JSON.stringify(item).length + 1;
        if (batch.length && cost > budget) break;
        batch.push(item);
        budget -= cost;
      }
      this.setProgress("model", t("正在分析 {count} 条记忆的合并与去重…", { count: batch.length }));
      const modelCfg = dreamModelConfig(p.settings);
      const prompt = buildConsolidationPrompt(JSON.stringify(batch));
      const planEntries = batch.map(({ id }) => active.find((entry) => entry.id === id));
      const plan = await callJsonModelWithRetry(this.model, prompt, modelCfg, {
        automatic: !manual,
        buildFixPrompt: (rawReply) => `你刚才的输出不是合法 JSON。请严格只输出 JSON {"merges":[],"deprecate":[],"conflicts":[]}。\n\n上一次输出：\n${String(rawReply || "").slice(0, 2000)}`,
        parse: (raw) => parseConsolidationPlan(raw, planEntries),
      });
      let merged = 0, conflictsMarked = 0;
      const deprecated = 0;
      let archRes = { archived: 0, paths: [] };
      if (!dryRun) {
        this.setProgress("write", t("正在写入巩固结果…"));
        const current = await this.loadEntries();
        const versionById = new Map(current.map((entry) => [entry.id, memoryRevision(entry)]));
        const byId = new Map(active.filter((e) => versionById.get(e.id) === memoryRevision(e)).map((e) => [e.id, e]));
        const today = new Date().toISOString().slice(0, 10);
        const consolidatedItems = [];
        const existingIds = new Set(current.map((entry) => entry.id));
        for (const m of plan.merges) {
          const fromEntries = m.fromIds.map((id) => byId.get(id)).filter(Boolean);
          if (fromEntries.length < 2) continue;
          const sources = [...new Set(fromEntries.flatMap((e) => e.sources || []))];
          const tags = m.tags.length ? m.tags : [...new Set(fromEntries.flatMap((e) => e.tags || []))].slice(0, 5);
          const project = m.project || fromEntries.find((e) => e.project)?.project || "";
          const concepts = [...new Set(fromEntries.flatMap((e) => e.concepts || []))].slice(0, 4);
          const projectLink = fromEntries.find((e) => e.projectLink)?.projectLink || "";
          const domain = fromEntries.find((e) => e.domain)?.domain || "";
          const description = m.description || fromEntries.find((e) => e.description)?.description || "";
          const latestDate = fromEntries.map((e) => e.date).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1) || today;
          const newId = memoryId(m.keepText);
          if (existingIds.has(newId)) continue;
          await this.writeEntry({
            id: newId,
            status: "proposed",
            revisionTargets: fromEntries.map(memoryRevision),
            kind: m.kind,
            text: m.keepText,
            shortTitle: m.shortTitle || "",
            description,
            date: latestDate,
            eventDate: fromEntries.map((e) => e.eventDate).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().at(-1) || "",
            project,
            projectLink,
            domain,
            concepts,
            extends: [...new Set(fromEntries.flatMap((e) => e.extends || []))].slice(0, 4),
            tags,
            provenance: "consolidated",
            generatedBy: "dream-consolidate",
            supersedes: fromEntries.map((old) => (old.path ? `[[${old.path.replace(/\.md$/, "")}]]` : old.id)),
          }, sources, "有效");
          existingIds.add(newId);
          consolidatedItems.push(`${newId} ← ${m.fromIds.join(", ")}`);
          merged++;
        }
        for (const suggestion of plan.deprecate) consolidatedItems.push(`复核建议 ${suggestion.id}: ${suggestion.reason}`);
        for (const c of plan.conflicts) {
          const seenPaths = new Set();
          const group = [];
          for (const rawId of c.ids || []) {
            const target = byId.get(rawId);
            if (!target || !target.path || seenPaths.has(target.path)) continue;
            seenPaths.add(target.path);
            group.push(target);
          }
          if (group.length < 2) continue;
          let groupUpdated = false;
          for (const entry of group) {
            const peerLinks = group.filter((other) => other.path !== entry.path).map((other) => `[[${other.path.replace(/\.md$/, "")}]]`);
            if (await this.addEntryConflicts(entry.path, peerLinks)) groupUpdated = true;
          }
          if (groupUpdated) {
            conflictsMarked++;
            consolidatedItems.push(`conflict: ${group.map((e) => e.id).join(" ↔ ")}${c.reason ? `（${c.reason}）` : ""}`);
          }
        }
        for (const ex of plan.extends || []) {
          const child = byId.get(ex.childId);
          const parent = byId.get(ex.parentId);
          if (!child?.path || !parent?.path || memoryProjectKey(child) !== memoryProjectKey(parent)) continue;
          const parentLink = `[[${parent.path.replace(/\.md$/, "")}]]`;
          if (await this.addEntryExtends(child.path, [parentLink])) {
            consolidatedItems.push(`extends: ${child.id} → ${parent.id}`);
          }
        }
        if (this.cfg?.autoArchive !== false) {
          archRes = await this.archiveDeprecated({ dryRun: false });
        }
        if ((merged || deprecated) && !archRes.archived) {
          await this.syncOverview();
        }
        if (consolidatedItems.length) {
          await this.appendLog({
            action: "Consolidation",
            summary: `睡眠巩固合并 ${merged} 组、淘汰 ${deprecated} 条、标记冲突 ${conflictsMarked} 组（冲突待审 ${plan.conflicts.length} 组）`,
            items: consolidatedItems,
          });
        }
        this.cfg.lastConsolidate = { at: Date.now(), merged, deprecated, conflicts: plan.conflicts, conflictsMarked, archived: archRes.archived };
        await p.saveSettings();
      }
      this.setProgress("done", t("巩固完成：合并 {merged} 组、淘汰 {deprecated} 条、待裁决冲突 {conflicts} 组", { merged, deprecated, conflicts: plan.conflicts.length }));
      if (manual) p.notice(t("记忆巩固完成：合并 {merged} 组、淘汰 {deprecated} 条、待裁决冲突 {conflicts} 组", { merged, deprecated, conflicts: plan.conflicts.length }), 8000);
      return { merged, deprecated, conflicts: plan.conflicts, conflictsMarked, archived: archRes.archived, dryRun, plan };
    } catch (e) {
      this.setProgress("error", t("记忆巩固失败：{error}", { error: e.message }));
      if (manual) p.notice(t("记忆巩固未完成：{error}", { error: e.message }), 8000);
      throw e;
    } finally {
      this.busy = false;
      this.progress.endedAt = Date.now();
    }
  }

  async run(manual = true, { drain = false } = {}) {
    const pending = resolveKernelContext(this.plugin).host.settings.dataMigration;
    if (pending) {
      if (manual) resolveKernelContext(this.plugin).host.notice(t("数据迁移未完成，请在记录设置中继续迁移到 {dir}", { dir: pending.to }));
      return;
    }
    if (!manual && !this.storeMode) return;
    if (this.busy) { if (manual) resolveKernelContext(this.plugin).host.notice(t("Dreaming 正在整理")); return; }
    this.busy = true;
    const aiOnly = this.cfg?.scope === "ai-records";
    this.progress = { phase: "collect", message: aiOnly ? t("正在采集含 AI 自动记录的条目…") : t("正在采集用户日志与 AI 记录…"), startedAt: Date.now(), endedAt: 0 };
    const p = this.plugin;
    try {
      this.cfg.lastAttempt = Date.now();
      await p.saveSettings();
      const memoryPath = this.memoryPath;
      this.cfg.states ||= {};
      const state = this.cfg.states[memoryPath] ||= { processed: [], index: {}, rejected: [] };
      const all = await this.collect(), processed = new Set(state.processed);
      const modelCfg = dreamModelConfig(p.settings);
      let latestText = await this.read(memoryPath), totalAdded = 0, totalDropped = 0, pending = 0;
      const droppedReasons = new Set();
      const maxBatches = drain ? 30 : 1;
      for (let batch = 0; batch < maxBatches; batch++) {
        // 文件库模式下先按文件重建概览，用户直接改记忆文件也能被这一轮看到。
        const previous = this.storeMode ? await this.syncOverview() : latestText;
        const preLoaded = this.storeMode ? await this.loadEntries() : null;
        const entries = reconcile(previous, state, { loaded: preLoaded });
        const sources = new Map();
        let budget = 48000;
        pending = 0;
        const ordered = [...all].sort((a, b) => (b[1].pinned ? 1 : 0) - (a[1].pinned ? 1 : 0));
        for (const [id, s] of ordered) {
          if (processed.has(s.key)) continue;
          const cost = JSON.stringify({ id, ...s }).length + 1;
          if (cost > budget) { pending++; continue; }
          sources.set(id, s); budget -= cost;
        }
        const learning = this.storeMode ? collectLearningProposals(this, sources) : [];
        const directIds = new Set(learning.map(({ source }) => source));
        const modelSources = new Map([...sources].filter(([id]) => !directIds.has(id)));
        let memories = [];
        if (modelSources.size) {
          this.setProgress("model", t("正在整理 {count} 块材料（共 {total} 块），等待模型返回…", { count: sources.size, total: all.size }));
          const res = await this.analyzeMemoryBatchDetailed(modelSources, {
            entries, rejected: state.rejected, modelCfg, automatic: !manual,
          });
          memories = res.memories;
          totalDropped += res.dropped.length;
          for (const reason of res.dropped) if (droppedReasons.size < 5) droppedReasons.add(reason);
        }
        this.setProgress("write", t("正在校验并写入长期记忆…"));
        let text = previous, added = 0;
        // 同一套筛选规则供两条写入路径共用：单文件（迁移前）与文件库（迁移后）。
        const plan = (current, loadedNow = null) => {
          const existing = reconcile(current, state, { loaded: loadedNow }), rejected = new Set(state.rejected.flatMap(e => [e.id, memoryId(e.text)]));
          const known = new Set(existing.map(e => memoryId(e.text)));
          const fresh = memories.filter(m => !known.has(m.id) && !rejected.has(m.id) && m.replaces.every(id => {
            const before = entries.find(e => e.id === id), now = existing.find(e => e.id === id);
            return before && now?.state === "有效" && before.text === now.text;
          }));
          return { existing, fresh, replaced: new Set(fresh.flatMap(m => m.replaces)) };
        };
        const sourceLine = (q) => {
          const s = sources.get(q.source);
          if (!s) return "";
          const anchor = /\^([a-zA-Z0-9-]+)\s*$/m.exec(s.text)?.[1];
          return `[[${s.path.replace(/\.md$/, "")}${anchor ? "#^" + anchor : ""}]]（${s.kind === "ai" ? "AI 记录" : "用户日志"}，第 ${s.line}—${s.endLine} 行）；原文：${String(q.text).replace(/[\r\n]+/g, " ")}`;
        };
        const merge = (current) => {
          const { existing, fresh, replaced } = plan(current);
          const lines = current.split(/\r?\n/);
          for (const e of [...existing].reverse()) if (e.state === "有效" && replaced.has(e.id)) {
            const updated = e.body.replace(/\n {2}- 状态：有效/, "");
            lines.splice(e.line, e.end - e.line, ...updated.split("\n"), "  - 状态：已被替代");
          }
          text = lines.join("\n");
          if (fresh.length) {
            const body = fresh.map(m => `- **${LABELS[m.kind]}**：${m.text} ^dream-${m.id.slice(2)}\n  - 状态：有效\n${m.quotes.map(q => `  - 来源：${sourceLine(q)}`).join("\n")}`).join("\n");
            text = `${text.trimEnd() || "# Agent Deck 长期记忆\n\n可直接修改。将条目状态改为「已拒绝」或删除整条，后续不会主动恢复。待验证规律不等同于事实。"}\n\n## ${new Date().toISOString()}\n\n${body}\n`;
          }
          added = fresh.length;
          reconcile(text, state);
          return text;
        };
        // 文件库模式：新记忆写成文件，被替代的旧条目改状态，概览笔记重新生成。
        const mergeStore = async (current) => {
          const loaded = await this.loadEntries();
          const { fresh } = plan(current, loaded);
          const logItems = [];
          for (const m of fresh) {
            const firstSrc = sources.get(m.sources?.[0]);
            const date = m.date || firstSrc?.date || new Date().toISOString().slice(0, 10);
            const project = m.project || "";
            const evLines = (m.quotes || []).map(sourceLine).filter(Boolean);
            const targets = m.scopePending ? [] : m.replaces.map((id) => loaded.find((entry) => entry.id === id));
            if (targets.some((target) => !isMemoryCurrent(target) || memoryProjectKey(target) !== normalizeProjectKey(project))) continue;
            const repLinks = targets.map((entry) => `[[${entry.path.replace(/\.md$/, "")}]]`);
            const extLinks = (m.scopePending ? [] : (m.extendsIds || [])).map((eid) => {
              const baseRec = loaded.find((e) => e.id === eid);
              return baseRec?.path && isMemoryCurrent(baseRec) && memoryInProject(baseRec, project) ? `[[${baseRec.path.replace(/\.md$/, "")}]]` : "";
            });
            await this.writeEntry({ ...m, supersedes: repLinks, revisionTargets: targets.map(memoryRevision),
              extends: extLinks.filter(Boolean), date, project, status: "proposed", generatedBy: "dream" }, evLines);
            logItems.push(`${m.id}: ${m.text.slice(0, 48)}`);
          }
          const existingIds = new Set(loaded.map(({ id }) => id));
          for (const { source, quote, ...proposal } of learning) {
            if (existingIds.has(proposal.id) || state.rejected.some(({ id }) => id === proposal.id)) continue;
            await this.writeEntry({ ...proposal, status: "proposed", generatedBy: "dream-learning" }, [sourceLine({ source, text: quote })]);
            existingIds.add(proposal.id);
            logItems.push(`${proposal.id}: ${proposal.text.slice(0, 48)}`);
          }
          added = logItems.length;
          text = await this.syncOverview();
          reconcile(text, state, { loaded: await this.loadEntries() });
          if (added > 0) await this.appendLog({ action: "Creation", summary: `Dreaming 新提炼 ${added} 条记忆`, items: logItems });
          return text;
        };
        if (this.storeMode) text = await mergeStore(previous);
        else {
          // 单文件模式仍走 Obsidian 的原子读改写。
          const file = p.app.vault.getAbstractFileByPath(memoryPath);
          if (file) await p.app.vault.process(file, merge);
          else { merge(""); if (text.trim()) await this.write(memoryPath, text); }
        }
        latestText = text;
        totalAdded += added;
        for (const s of sources.values()) processed.add(s.key);
        const currentKeys = new Set([...all.values()].map(s => s.key));
        const historical = (state.processed || []).filter(k => !currentKeys.has(k));
        const activeDone = [...all.values()].filter(s => processed.has(s.key)).map(s => s.key);
        state.processed = [...historical, ...activeDone].slice(-5000);
        this.cfg.coverage = {
          files: new Set([...all.values()].map(s => s.path)).size,
          total: all.size,
          processed: activeDone.length,
          pending,
          dropped: totalDropped,
          droppedReasons: [...droppedReasons],
        };
        // Persist extraction independently of profile sync, so sync errors don't re-extract.
        await p.saveSettings();
        if (!pending || !sources.size) break;
      }
      if (this.storeMode && totalAdded > 0 && this.cfg.autoAnchor !== false) {
        try { await this.ensureSourceAnchors({ write: true }); }
        catch (e) { console.error("[agent-deck] 自动补来源块号失败", e); }
      }
      this.setProgress("sync", t("正在同步长期记忆…"));
      let sync, profileError;
      try { sync = await this.syncProfile(latestText); } catch (e) { profileError = e; }
      if (this.cfg.share.enabled) {
        if (this.sharing.busy) await this.sharing.task;
        await this.sharing.sync(false);
      }
      if (profileError) throw profileError;
      this.cfg.lastRun = Date.now(); this.cfg.lastError = "";
      await p.saveSettings();
      const doneCount = this.cfg.coverage?.processed ?? 0;
      const dropNote = totalDropped ? t("；忽略未过核验 {n} 条", { n: totalDropped }) : "";
      this.setProgress("done", t("整理完成：新增 {added} 条记忆；已处理 {done}/{total} 块，待处理 {pending} 块", { added: totalAdded, done: doneCount, total: all.size, pending }) + dropNote + (this.cfg.share.enabled ? "；" + this.sharing.status : ""));
      if (manual) p.notice(t("Dreaming 新增 {added} 条记忆；已处理 {done}/{total} 块，待处理 {pending} 块；{sync}", { added: totalAdded, done: doneCount, total: all.size, pending, sync }) + dropNote, 7000);
    } catch (e) {
      this.cfg.lastError = e.message;
      this.setProgress("error", t("整理失败：{error}", { error: e.message }));
      await p.saveSettings();
      p.notice(t("Dreaming 未完成：{error}", { error: e.message }), 8000);
    } finally { this.busy = false; this.progress.endedAt = Date.now(); }
  }
  async syncProfile(memory) {
    if (!this.cfg.syncProfile) return t("未开启陪伴档案同步");
    const plugins = resolveKernelContext(this.plugin).host.app.plugins;
    const companion = plugins?.getPlugin?.("telegram-companion") || plugins?.plugins?.["telegram-companion"];
    const target = companion?.companion?.cfg?.profilePath;
    if (!target) return t("Telegram Companion 未启用，记忆已保留，稍后可重试同步");
    const p = notePath(target);
    if (p === this.memoryPath) throw new Error(t("陪伴档案不能与长期记忆使用同一个文件"));
    const vault = resolveKernelContext(this.plugin).host.app.vault, file = vault.getAbstractFileByPath(p);
    if (!file) return t("陪伴档案尚未创建，记忆已保留");
    await vault.process(file, current => profileWithDream(current, activeMemory(memory)));
    return t("已同步当前有效记忆到陪伴档案（最多 6000 字）");
  }
  async exportMemory() {
    try {
      const text = await this.read(this.memoryPath);
      if (!text.trim()) return resolveKernelContext(this.plugin).host.notice(t("还没有长期记忆，请先运行 Dreaming"));
      const name = `${this.paths.exportsDir}/dream-${new Date().toISOString().replace(/[:.]/g, "-")}.md`;
      await this.write(name, text);
      await resolveKernelContext(this.plugin).host.app.workspace.openLinkText(name, "", false);
      resolveKernelContext(this.plugin).host.notice(t("已导出 Markdown 副本：{path}", { path: name }), 7000);
      return name;
    } catch (e) { resolveKernelContext(this.plugin).host.notice(t("导出未完成：{error}", { error: e.message })); }
  }
}
