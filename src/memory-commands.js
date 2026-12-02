// Agent Deck — memory vault workspace, planner, skills, payload archive & MCP helper commands.

import fs from "fs";
import path from "path";
import { gunzipSync } from "node:zlib";
import { MarkdownView, Modal } from "obsidian";
import { dayKeyToday } from "./constants.js";
import { isPathExcluded, isPrivateFrontmatter } from "./memory-query-core.js";
import { collectLearningProposals } from "./dream-entries.js";
import runtimeScriptPayload from "./memory-script-payload.js";
import { writeAtomicSync } from "./platform.js";
import { isPathContainedIn } from "./context-core/config.js";
import { vaultConfigDir, writeClipboard } from "./host-bridge.js";
import { resolvePluginScriptsDir, resolveNodeBinary, buildMcpArgs } from "./context-core/index.js";
import { serializeNote } from "./note-updates.js";
import { MEMORY_PROFILE_FILE, MEMORY_RULES_FILE, MEMORY_RULES_TEMPLATE, formatSourceLine, memoryAnchorId, memoryBase, orderForReview } from "./memory-store.js";
import { recommendedGraphSettings } from "./memory-graph.js";
import { MEMORY_BOARD_TYPE } from "./memory-board.js";
import { MEMORY_GRAPH_TYPE } from "./memory-graph-view.js";
import { MemoryReviewModal } from "./memory-review.js";
import { MemoryCreateModal, MemoryImportModal } from "./memory-import.js";
export {
  planTask,
  toggleBoardFile,
  refreshWorkbenchNote,
  archivePayloads,
  listEditedPayloads,
  makeDispatchDraft,
  refreshSkillCards,
} from "./workspace-commands.js";
import { t } from "./i18n.js";

export async function migrateMemoryToFiles(plugin) {
  try {
    const count = await plugin.dreaming.migrateToStore();
    await plugin.dreaming.syncOverview();
    const basePath = `${plugin.dreaming.dir}.base`;
    if (!plugin.app.vault.getAbstractFileByPath(basePath)) await plugin.app.vault.create(basePath, memoryBase(plugin.dreaming.dir));
    plugin.notice(t("已把 {count} 条记忆迁到记忆库：{dir}（每条约一个文件，可用 Base 视图查看）", { count, dir: plugin.dreaming.dir }), 9000);
  } catch (e) { plugin.notice(t("迁移未完成：{error}", { error: e.message }), 9000); }
}

export async function auditMemory(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const text = await plugin.dreaming.healthReport();
    const target = `${plugin.dreaming.dir}-体检.md`;
    await plugin.writeVaultFile(target, text);
    await plugin.app.workspace.openLinkText(target, "", false);
    plugin.notice(t("记忆体检已生成：{path}", { path: target }), 8000);
  } catch (e) { plugin.notice(t("体检没跑成：{error}", { error: e.message }), 8000); }
}

export async function reanchorMemory(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const dry = await plugin.dreaming.verifySources({ write: false });
    if (!dry.drift.length && !dry.missing.length && !dry.edited.length) return plugin.notice(t("检查了 {n} 条记忆：来源全部对得上", { n: dry.checked }), 6000);
    const done = await plugin.dreaming.verifySources({ write: true });
    await plugin.dreaming.syncOverview();
    plugin.notice(t("已重新锚定 {fixed} 条；{changed} 条原文被改过、{gap} 条找不到，都需人工核对", { fixed: done.fixedFiles.length, changed: done.edited.length, gap: done.missing.length }), 9000);
  } catch (e) { plugin.notice(t("重新锚定没跑成：{error}", { error: e.message }), 9000); }
}

export async function consolidateMemories(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const res = await plugin.dreaming.consolidate({ manual: true });
    if (res && (res.merged || res.deprecated)) await plugin.refreshMemoryBoards();
    return res;
  } catch (e) {
    plugin.notice(t("记忆巩固未完成：{error}", { error: e.message }), 8000);
  }
}

export async function backfillMemoryOkf(plugin, { renameShort = false } = {}) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const res = await plugin.dreaming.backfillOkfMetadata({ dryRun: false, renameShort, relinkGraph: true });
    if (res.updated > 0 || res.renamed > 0) await plugin.refreshMemoryBoards();
    plugin.notice(t("OKF 与图谱升级完成：检查 {checked} 条，更新 {updated} 条（概念边 +{concepts}，源链 +{sources}，短命名 {renamed}）", {
      checked: res.checked,
      updated: res.updated,
      concepts: res.linkedConcepts || 0,
      sources: res.linkedSources || 0,
      renamed: res.renamed || 0,
    }), 9000);
    return res;
  } catch (e) {
    plugin.notice(t("OKF 补齐未完成：{error}", { error: e.message }), 8000);
  }
}

export async function applyMemoryGraphPreset(plugin, preset) {
  if (!plugin.vaultPath) return plugin.notice(t("未检测到 Vault 路径"));
  try {
    const mode = preset === "trust" || preset === "kind" ? preset : (plugin.settings.dream?.graphPreset === "trust" ? "trust" : "kind");
    const graphPath = path.join(plugin.vaultPath, vaultConfigDir(plugin.app), "graph.json");
    let current = {};
    try { current = JSON.parse(fs.readFileSync(graphPath, "utf8")); } catch { /* empty */ }
    const next = recommendedGraphSettings(current, { memoryDir: plugin.dreaming.dir, preset: mode });
    fs.mkdirSync(path.dirname(graphPath), { recursive: true });
    fs.writeFileSync(graphPath, JSON.stringify(next, null, 2) + "\n", "utf8");
    plugin.settings.dream.graphPreset = mode;
    await plugin.saveSettings();
    const modeLabel = mode === "trust" ? t("OKF 信任热力") : t("类型与核验");
    plugin.notice(t("已应用关系图谱预设（{mode}）：开启方向箭头、配色分组与索引过滤（重开关系图谱标签页生效）", { mode: modeLabel }), 8000);
    return next;
  } catch (e) {
    plugin.notice(t("应用图谱预设失败：{error}", { error: e.message }), 8000);
  }
}

export async function archiveDeprecatedMemories(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const res = await plugin.dreaming.archiveDeprecated({ dryRun: false });
    if (res.archived > 0) {
      await plugin.refreshMemoryBoards();
      plugin.notice(t("已归档 {n} 条超期失效记忆到 {dir}", { n: res.archived, dir: plugin.dreaming.archiveDir }), 8000);
    } else {
      plugin.notice(t("检查了 {n} 条记忆：暂无超过归档阈值的失效条目", { n: res.checked }), 6000);
    }
    return res;
  } catch (e) {
    plugin.notice(t("归档失效记忆未完成：{error}", { error: e.message }), 8000);
  }
}

export async function restoreCurrentArchivedMemory(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const file = plugin.app.workspace.getActiveFile();
  if (!file || !file.path.startsWith(`${plugin.dreaming.archiveDir}/`)) {
    return plugin.notice(t("请先打开 archive/ 目录中的一条已归档记忆"));
  }
  try {
    const res = await plugin.dreaming.restoreArchivedEntry(file.path, { reactivate: true });
    await plugin.refreshMemoryBoards();
    await plugin.app.workspace.openLinkText(res.to, "", false);
    plugin.notice(t("已恢复归档记忆：{path}", { path: res.to }), 7000);
    return res;
  } catch (e) {
    plugin.notice(t("恢复归档记忆未完成：{error}", { error: e.message }), 8000);
  }
}

export async function polishMemoryShortTitles(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const res = await plugin.dreaming.polishShortTitles({ manual: true });
    if (res?.renamed > 0) await plugin.refreshMemoryBoards();
    return res;
  } catch (e) {
    plugin.notice(t("短命题润色未完成：{error}", { error: e.message }), 8000);
  }
}

export function installRuntimeMemoryScripts(plugin, payload = runtimeScriptPayload) {
  if (!payload || !plugin.vaultPath || !plugin.pluginDir || !fs.existsSync(plugin.pluginDir)) return;
  const vault = fs.realpathSync(plugin.vaultPath);
  const pluginDir = fs.realpathSync(plugin.pluginDir);
  const scriptsDir = path.join(pluginDir, "scripts");
  if (!isPathContainedIn(vault, pluginDir) || fs.lstatSync(scriptsDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("Agent Deck runtime scripts directory must be inside the vault");
  }
  const scripts = JSON.parse(gunzipSync(Buffer.from(payload, "base64")).toString("utf8"));
  for (const [i, name] of ["memory-query.mjs", "memory-mcp.mjs"].entries()) {
    const file = path.join(scriptsDir, name);
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && fs.readFileSync(file, "utf8") === scripts[i]) continue;
    writeAtomicSync(file, scripts[i], 0o755);
  }
}

export function resolveMcpPaths(plugin) {
  const scriptsDir = resolvePluginScriptsDir(plugin.vaultPath, {
    configDir: plugin.app?.vault?.configDir || "",
    fallbackDir: plugin.manifest?._sourceDir ? path.join(plugin.manifest._sourceDir, "scripts") : "",
  });
  return {
    scriptsDir,
    mcpScript: path.join(scriptsDir, "memory-mcp.mjs"),
    mqScript: path.join(scriptsDir, "memory-query.mjs"),
  };
}

export async function copyMcpConfig(plugin, format = "json", { allowWrite = false } = {}) {
  const { mcpScript, mqScript } = plugin.resolveMcpPaths();
  const nodeCmd = resolveNodeBinary() || "node";
  const cfgDir = plugin.app?.vault?.configDir || "";
  const args = buildMcpArgs(mcpScript, plugin.vaultPath, Boolean(allowWrite), cfgDir);
  const extraCfg = args.includes("--config-dir") ? ` --config-dir "${args[args.indexOf("--config-dir") + 1]}"` : "";
  let text = "";
  if (format === "claude") {
    text = `claude mcp add agent-deck-memory -- node "${mcpScript}" --vault "${plugin.vaultPath}"${extraCfg}${allowWrite ? " --allow-write" : ""}`;
  } else if (format === "cli") {
    text = `node "${mqScript}" search "关键词" --vault "${plugin.vaultPath}"${extraCfg}`;
  } else {
    text = JSON.stringify({
      mcpServers: {
        "agent-deck-memory": {
          command: nodeCmd,
          args,
        },
      },
    }, null, 2);
  }
  try { writeClipboard(text, { app: plugin.app }); } catch { /* clipboard optional */ }
  plugin.notice(t("已复制外部 Agent 记忆接入配置"), 5000);
  return text;
}

export async function anchorSourceLines(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const dry = await plugin.dreaming.ensureSourceAnchors({ write: false });
    if (!dry.added && !dry.failed.length) return plugin.notice(t("检查了 {n} 处来源：都已经有块号", { n: dry.checked }), 6000);
    const done = await plugin.dreaming.ensureSourceAnchors({ write: true });
    await plugin.dreaming.syncOverview();
    plugin.notice(t("已给 {added} 处原文补块号、改写 {rewritten} 条记忆；{gap} 处找不到原文需人工核对", { added: done.added, rewritten: done.rewritten, gap: done.failed.length }), 10000);
  } catch (e) { plugin.notice(t("加块号没跑成：{error}", { error: e.message }), 9000); }
}

export async function backlinkSourceLines(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const dry = await plugin.dreaming.ensureReverseLinks({ write: false });
    if (!dry.linked) return plugin.notice(t("检查了 {n} 处来源：{already} 处已有回链，{skipped} 处在段落里（跳过）", { n: dry.checked, already: dry.already, skipped: dry.skipped }), 7000);
    const done = await plugin.dreaming.ensureReverseLinks({ write: true });
    plugin.notice(t("已在 {linked} 个列表项下加回链；{skipped} 处原文是段落、未改动；{gap} 处找不到", { linked: done.linked, skipped: done.skipped, gap: done.failed.length }), 10000);
  } catch (e) { plugin.notice(t("加回链没跑成：{error}", { error: e.message }), 9000); }
}

// 主入口用 Obsidian 原生 Base（只读表格：筛选/排序/统计）；看板作为"要改状态时"的可选增强。
export async function openMemoryBase(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const basePath = `${plugin.dreaming.dir}.base`;
  if (!plugin.app.vault.getAbstractFileByPath(basePath)) await plugin.app.vault.create(basePath, memoryBase(plugin.dreaming.dir));
  await plugin.app.workspace.openLinkText(basePath, "", false);
}

export async function openMemoryRules(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const target = `${plugin.dreaming.dir}/${MEMORY_RULES_FILE}`;
  if (!plugin.app.vault.getAbstractFileByPath(target)) {
    await plugin.writeVaultFile(target, MEMORY_RULES_TEMPLATE);
  }
  await plugin.app.workspace.openLinkText(target, "", false);
  return target;
}

export async function openMemoryProfile(plugin) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  await plugin.dreaming.syncOverview();
  const target = `${plugin.dreaming.dir}/${MEMORY_PROFILE_FILE}`;
  await plugin.app.workspace.openLinkText(target, "", false);
  return target;
}

export async function openMemoryBoard(plugin) {
  const existing = plugin.app.workspace.getLeavesOfType(MEMORY_BOARD_TYPE)[0];
  const leaf = existing || plugin.app.workspace.getRightLeaf(false);
  if (!existing) await leaf.setViewState({ type: MEMORY_BOARD_TYPE, active: true });
  plugin.app.workspace.revealLeaf(leaf);
  return leaf.view?.refresh?.();
}

export async function openMemoryGraph(plugin, opts = {}) {
  const active = plugin.app.workspace.getActiveFile?.()?.path;
  const path = opts.path || (!opts.project && active?.startsWith(`${plugin.dreaming.dir}/`) ? active : "");
  const scope = path || opts.project ? { path, project: opts.project } : null;
  const existing = plugin.app.workspace.getLeavesOfType(MEMORY_GRAPH_TYPE)[0];
  const leaf = existing || plugin.app.workspace.getLeaf(false);
  if (!existing) await leaf.setViewState({ type: MEMORY_GRAPH_TYPE, active: true });
  plugin.app.workspace.revealLeaf(leaf);
  return leaf.view?.refresh?.({ fit: true, scope });
}

export async function refreshMemoryBoards(plugin) {
  for (const type of [MEMORY_BOARD_TYPE, MEMORY_GRAPH_TYPE]) {
    for (const leaf of plugin.app.workspace.getLeavesOfType(type)) {
      await leaf.view?.refresh?.();
    }
  }
}

export function openMemoryCreate(plugin, onCreated) {
  new MemoryCreateModal(plugin, {
    onCreated: async (res) => {
      await onCreated?.(res);
      await plugin.refreshMemoryBoards();
    },
  }).open();
}

export async function deleteMemoryFile(plugin, filePath) {
  if (!plugin.dreaming.isEntryPath(filePath)) return false;
  const file = plugin.app.vault.getAbstractFileByPath(filePath);
  if (!file) return false;
  await plugin.app.vault.trash(file, true);
  plugin.dreaming.invalidateContextCache();
  await plugin.dreaming.clearConflictEdgesFor(filePath);
  await plugin.dreaming.syncOverview();
  if (plugin.dreaming.cfg?.backlinked?.length) {
    await plugin.dreaming.ensureReverseLinks({ write: true });
  }
  await plugin.refreshMemoryBoards();
  plugin.notice(t("已删除记忆：{path}", { path: filePath }));
  return true;
}

export async function deleteCurrentMemory(plugin) {
  const file = plugin.app.workspace.getActiveFile();
  if (!file || !plugin.dreaming.isEntryPath(file.path)) return plugin.notice(t("请先打开要删除的记忆文件"));
  return plugin.deleteMemoryFile(file.path);
}

export function watchMemoryFolder(plugin) {
  if (plugin._watchingMemoryFolder || typeof plugin.app.vault?.on !== "function") return;
  plugin._watchingMemoryFolder = true;
  let syncTimer = null;
  let deletedSeen = false;
  plugin.register(() => clearTimeout(syncTimer));
  const flushSync = () => {
    plugin.dreaming.invalidateContextCache();
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      const cleanBacklinks = deletedSeen;
      deletedSeen = false;
      if (plugin._unloaded || !plugin.dreaming.storeMode) return;
      try {
        plugin.dreaming.invalidateContextCache();
        await plugin.dreaming.syncOverview();
        if (cleanBacklinks && plugin.dreaming.cfg?.backlinked?.length) {
          await plugin.dreaming.ensureReverseLinks({ write: true });
        }
        await plugin.refreshMemoryBoards();
      } catch (e) { console.error("[agent-deck] 记忆库同步失败", e); }
    }, 300);
  };
  if (plugin.dreaming.storeMode && plugin.app.vault.getAbstractFileByPath?.(`${plugin.dreaming.dir}/索引.md`)) flushSync();
  const onTouch = async (file) => {
    if (plugin._unloaded || !plugin.dreaming.storeMode || plugin.dreaming._suppressWatch) return;
    plugin.dreaming.invalidateContextCache();
    if (!plugin.dreaming.isEntryPath(file?.path)) return;
    try { await plugin.dreaming.reconcileFile(file); } catch (e) { console.error("[agent-deck] 规范化记忆文件失败", e); }
    flushSync();
  };
  if (typeof plugin.app.metadataCache?.on === "function") {
    plugin.registerEvent(plugin.app.metadataCache.on("changed", () => plugin.dreaming.invalidateContextCache()));
  }
  plugin.registerEvent(plugin.app.vault.on("create", onTouch));
  plugin.registerEvent(plugin.app.vault.on("modify", onTouch));
  plugin.registerEvent(plugin.app.vault.on("delete", (file) => {
    if (plugin._unloaded || !plugin.dreaming.storeMode || plugin.dreaming._suppressWatch || !plugin.dreaming.isEntryPath(file?.path)) return;
    deletedSeen = true;
    flushSync();
  }));
  plugin.registerEvent(plugin.app.vault.on("rename", (file, oldPath) => {
    if (plugin._unloaded || !plugin.dreaming.storeMode || plugin.dreaming._suppressWatch) return;
    if (plugin.dreaming.isEntryPath(file?.path) || plugin.dreaming.isEntryPath(oldPath)) {
      if (plugin.dreaming.isEntryPath(oldPath) && !plugin.dreaming.isEntryPath(file?.path)) deletedSeen = true;
      flushSync();
    }
  }));
}

export function openMemoryImport(plugin, initialDocs = [], opts = {}) {
  new MemoryImportModal(plugin, initialDocs, {
    ...opts,
    onImported: async (res) => {
      await opts.onImported?.(res);
      await plugin.refreshMemoryBoards();
    },
  }).open();
}

export async function importVaultTargetToMemory(plugin, target) {
  const docs = [];
  const collect = async (node) => {
    if (!node?.path || node.path.startsWith(`${plugin.dreaming.dir}/`)) return;
    if (Array.isArray(node.children)) {
      for (const child of node.children) await collect(child);
      return;
    }
    if (!/\.(?:md|json)$/i.test(node.path)) return;
    const content = await plugin.app.vault.read(node);
    const date = node.stat?.mtime ? new Date(node.stat.mtime).toISOString().slice(0, 10) : "";
    if (content && content.trim()) docs.push({ name: node.name || node.path.split("/").pop(), path: node.path, content, date });
  };
  await collect(target);
  if (!docs.length) return plugin.notice(t("所选位置没有可导入的 Markdown / JSON 文件"));
  plugin.openMemoryImport(docs);
}

export async function confirmUserLogMemories(plugin, entries = []) {
  if (!plugin.dreaming.storeMode || !Array.isArray(entries) || !entries.length) return 0;
  let confirmed = 0;
  const logItems = [];
  plugin.dreaming._suppressWatch = true;
  try {
    for (const entry of entries) {
      if (!entry?.path || entry.verified || entry.scopePending || entry.state !== "有效" || entry.glossaryTerm || entry.revisionTargets?.length) continue;
      if (await plugin.dreaming.setEntryState(entry.path, "有效")) {
        confirmed++;
        logItems.push(`${entry.id}: ${entry.text.slice(0, 48)}`);
      }
    }
    if (confirmed > 0) {
      await plugin.dreaming.syncOverview();
      await plugin.dreaming.appendLog({
        action: "Batch-Verify",
        summary: `批量确认 ${confirmed} 条本人日志记忆`,
        items: logItems,
      });
    }
  } finally {
    plugin.dreaming._suppressWatch = false;
  }
  if (confirmed > 0) {
    await plugin.refreshMemoryBoards();
    plugin.notice(t("已批量确认 {n} 条本人日志记忆", { n: confirmed }), 6000);
  }
  return confirmed;
}

// Reuse the same deterministic proposal as the scheduled Dream pass.
export async function stageGlossaryCorrection(plugin, glossary, term, definition) {
  const { dreaming: dream, app: { vault } } = plugin;
  const name = String(term || "").trim();
  const text = String(definition || "").trim();
  const project = glossary?.project;
  if (!dream.storeMode || !project || !name || name.length > 72 || text.length < 2 || text.length > 320
    || /[<>\r\n=＝]/.test(name) || /[<>\r\n]/.test(text)) return null;

  const target = glossary.path.replace(/\.md$/i, "") + "-更正.md";
  if (isPathExcluded(target, plugin.settings?.delegate?.excludedDirs)) return null;
  return serializeNote(plugin, target, async () => {
    const date = dayKeyToday(plugin.settings).replace(/_/g, "-");
    const quote = `术语更正：${name} = ${text}`;
    const source = { kind: "user", project, text: quote, date };
    const [proposal] = collectLearningProposals(dream, new Map([["S1", source]]));
    if (!proposal || proposal.glossaryPath !== glossary.path) return null;
    const existing = (await dream.loadEntries()).find((entry) => entry.id === proposal.id);
    if (existing) return existing.status === "proposed" ? existing.path : null;
    const anchor = memoryAnchorId(target, proposal.id);
    const stanza = `- [[${project}]] ${date}\n  - ✍️ 答：${quote} ^${anchor}`;
    let line = 0;
    const append = (raw) => {
      if (isPrivateFrontmatter(raw)) return raw;
      const lines = raw.split("\n");
      const at = lines.findIndex((row) => row.trimEnd().endsWith(` ^${anchor}`));
      if (at >= 0) { line = at + 1; return raw; }
      const prefix = raw.endsWith("\n") ? raw + "\n" : raw + "\n\n";
      line = prefix.split("\n").length + 1;
      return prefix + stanza + "\n";
    };
    const file = vault.getAbstractFileByPath(target);
    if (file) await vault.process(file, append);
    else await vault.create(target, append("# 项目术语更正\n"));
    if (!line) return null;
    const proof = formatSourceLine({ target: target.replace(/\.md$/i, ""), blockId: anchor, kind: "用户日志", from: line, to: line, quote });
    return dream.writeEntry({ ...proposal, status: "proposed", generatedBy: "dream-learning" }, [proof]);
  });
}

export function openGlossaryCorrection(plugin, project) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const glossary = plugin.dreaming.projectGlossary(project);
  if (!glossary) return plugin.notice(t("请先打开或创建项目术语表"));
  const modal = new Modal(plugin.app);
  modal.setTitle(t("更正项目术语"));
  const root = modal.contentEl;
  root.addClass("ad-modal");
  const term = root.createEl("label", { cls: "ad-field" });
  term.createSpan({ text: t("术语或别名") });
  const name = term.createEl("input", { cls: "ad-input ad-input--wide", attr: { maxlength: "72" } });
  const def = root.createEl("label", { cls: "ad-field" });
  def.createSpan({ text: t("新定义") });
  const definition = def.createEl("textarea", { cls: "ad-textarea", attr: { rows: "3", maxlength: "320" } });
  const actions = root.createDiv({ cls: "ad-modalfoot" });
  const submit = actions.createEl("button", { cls: "ad-btn ad-btn--cta", text: t("生成提案并审阅") });
  submit.addEventListener("click", async () => {
    submit.disabled = true;
    try {
      const path = await stageGlossaryCorrection(plugin, glossary, name.value, definition.value);
      if (!path) return plugin.notice(t("请填写可辨认的术语和不同的新定义"));
      modal.close();
      await reviewMemories(plugin, { path });
    } catch (error) {
      plugin.notice(t("无法保存术语更正：{error}", { error: error.message }));
    } finally { submit.disabled = false; }
  });
  modal.open();
}

export async function reviewMemories(plugin, { path = "", proposalsOnly = false } = {}) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const entries = await plugin.dreaming.loadEntries();
  if (!entries.length) return plugin.notice(t("记忆库里还没有条目"));
  // 优先只聚焦待确认/冲突条目；若都已审过则允许浏览全部。光标在记忆或回链行上则优先从该条起（哪怕已确认也保留在队首）。
  const view = plugin.app.workspace.getActiveViewOfType(MarkdownView);
  const active = view?.file || plugin.app.workspace.getActiveFile();
  const line = view?.editor ? view.editor.getLine(view.editor.getCursor().line) : "";
  const cursorOrderedAll = orderForReview(entries, { path: active?.path || "", line: line || "", dir: plugin.dreaming.dir });
  const cursorMatch = (active?.path || "").startsWith(`${plugin.dreaming.dir}/`)
    ? entries.find((e) => e.path === active.path)
    : (cursorOrderedAll[0] && String(line || "").includes(cursorOrderedAll[0].path.replace(/\.md$/i, "")) ? cursorOrderedAll[0] : null);
  const needReview = entries.filter((e) => e.state === "有效" && (!e.verified || (e.conflictsWith || []).length > 0));
  const pool = path ? entries.filter((entry) => entry.path === path)
    : proposalsOnly ? needReview.filter((entry) => entry.status === "proposed")
      : needReview.length ? [...needReview] : [...entries];
  if (!pool.length) return plugin.notice(t("记忆库里还没有条目"));
  if (!path && !proposalsOnly && cursorMatch && !pool.some((e) => e.path === cursorMatch.path)) pool.unshift(cursorMatch);
  const rank = (e) => {
    if (e.state === "有效" && (e.conflictsWith || []).length > 0) return 0;
    if (e.state === "有效" && !e.verified) {
      return (e.provenance === "user-log" || e.provenance === "manual") ? 2 : 1;
    }
    return e.state === "有效" ? 3 : 4;
  };
  const sorted = [...pool].sort((a, b) => rank(a) - rank(b) || String(b.date || "").localeCompare(String(a.date || "")));
  const queue = orderForReview(sorted, { path: active?.path || "", line: line || "", dir: plugin.dreaming.dir });
  const findPeer = (target) => {
    const clean = String(target || "").replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
    const short = clean.split("/").pop();
    return entries.find((e) => e.path.replace(/\.md$/i, "") === clean || e.path.replace(/\.md$/i, "").split("/").pop() === short);
  };
  plugin._memoryReviewModal?.close();
  const modal = new MemoryReviewModal(
    plugin.app,
    queue,
    async (entry, state) => {
      if (!await plugin.dreaming.setEntryState(entry.path, state, { expected: entry })) {
        plugin.notice(t("记忆或来源版本已变化，请重新打开审阅"));
        return false;
      }
      if (path && entry.glossaryTerm && state === "有效") plugin.notice(t("术语表已更新"));
      return true;
    },
    async () => {
      if (plugin._memoryReviewModal === modal) plugin._memoryReviewModal = null;
      try { await plugin.dreaming.syncOverview(); } catch (e) { console.error("[agent-deck] 重建记忆概览失败", e); }
      await plugin.refreshMemoryBoards();
    },
    {
      allEntries: entries,
      closeOnSave: Boolean(path),
      onUpdate: (entry, patch) => plugin.dreaming.updateEntry(entry.path, { ...patch, expected: entry }),
      onOpenSource: (target) => plugin.app.workspace.openLinkText(target, "", false),
      onOpenLocalGraph: (entry) => plugin.openMemoryGraph({ path: entry.path }),
      onResolveConflict: async (entry, peerTarget, action) => {
        const peer = findPeer(peerTarget);
        if (action === "keep-current") {
          if (!await plugin.dreaming.setEntryState(entry.path, "有效", { expected: entry })) return;
          if (peer) {
            await plugin.dreaming.setEntryState(peer.path, "已被替代", { supersededBy: `[[${entry.path.replace(/\.md$/i, "")}]]` });
          } else {
            await plugin.dreaming.clearConflictEdgesFor(peerTarget, [entry.path]);
          }
        } else if (action === "dismiss") {
          await plugin.dreaming.clearConflictEdgesFor(peerTarget, [entry.path]);
          if (peer) await plugin.dreaming.clearConflictEdgesFor(entry.path, [peer.path]);
        }
      },
    },
  );
  plugin._memoryReviewModal = modal;
  modal.open();
}

export async function markMemory(plugin, state) {
  if (!plugin.dreaming.storeMode) return plugin.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const file = plugin.app.workspace.getActiveFile();
  if (!file || !file.path.startsWith(`${plugin.dreaming.dir}/`)) return plugin.notice(t("请先打开一条记忆文件"));
  const ok = await plugin.dreaming.setEntryState(file.path, state);
  if (!ok) return plugin.notice(t("这条记忆没有可写的状态字段"));
  try { await plugin.dreaming.syncOverview(); } catch (e) { console.error("[agent-deck] 重建记忆概览失败", e); }
  plugin.notice(state === "有效" ? t("已确认这条记忆") : t("已拒绝这条记忆"));
}
