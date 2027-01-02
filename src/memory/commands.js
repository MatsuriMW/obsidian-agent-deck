// Agent Deck — memory vault workspace, planner, skills, payload archive & MCP helper commands.

import { memoryPaths } from "../data-paths.js";
import fs from "fs";
import path from "path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import { MarkdownView, Modal, Notice } from "obsidian";
import { dayKeyToday } from "../constants.js";
import { isMemoryCurrent, isPathExcluded, isPrivateFrontmatter } from "../core/memory-query-core.js";
import { collectLearningProposals } from "../dream/entries.js";
import runtimeScriptPayload from "./memory-script-payload.js";
import { quoteHookArg, realPathSafe, stripBom, writeAtomicSync } from "../infra/platform.js";
import { isPathContainedIn } from "../context-core/config.js";
import { canPickNativeFolder, pickNativeFolder, vaultConfigDir, vaultEntry, writeClipboard } from "../host/host-bridge.js";
import { resolvePluginScriptsDir, resolveNodeBinary, buildMcpArgs } from "../context-core/index.js";
import { formatPublishPreview, planSharedMemoryPublish, publishSharedMemory } from "../context-core/shared-memory.js";
import { serializeNote } from "../notes/updates.js";
import { MEMORY_RULES_TEMPLATE, formatSourceLine, memoryAnchorId, memoryBase, orderForReview, parseMemoryFile } from "./store.js";
import { recommendedGraphSettings } from "./graph.js";
import { MEMORY_BOARD_TYPE } from "../ui/memory/memory-board.js";
import { MEMORY_GRAPH_TYPE } from "../ui/memory/memory-graph-view.js";
import { MemoryReviewModal } from "../ui/memory/memory-review.js";
import { MemoryCreateModal, MemoryImportModal } from "../ui/memory/memory-import.js";
export {
  planTask,
  toggleBoardFile,
  refreshWorkbenchNote,
  archivePayloads,
  listEditedPayloads,
  makeDispatchDraft,
  refreshSkillCards,
} from "./workspace-commands.js";
import { t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export async function migrateMemoryToFiles(plugin) {
  try {
    const count = await resolveKernelContext(plugin).memory.dreaming.migrateToStore();
    await resolveKernelContext(plugin).memory.dreaming.syncOverview();
    const basePath = memoryPaths(resolveKernelContext(plugin).memory.dreaming.dir).memoryBase;
    if (!vaultEntry(resolveKernelContext(plugin).host.app.vault, basePath)) await resolveKernelContext(plugin).host.app.vault.create(basePath, memoryBase(resolveKernelContext(plugin).memory.dreaming.dir));
    resolveKernelContext(plugin).host.notice(t("已把 {count} 条记忆迁到记忆库：{dir}（每条约一个文件，可用 Base 视图查看）", { count, dir: resolveKernelContext(plugin).memory.dreaming.dir }), 9000);
  } catch (e) { resolveKernelContext(plugin).host.notice(t("迁移未完成：{error}", { error: e.message }), 9000); }
}

export async function auditMemory(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const text = await resolveKernelContext(plugin).memory.dreaming.healthReport();
    const target = memoryPaths(resolveKernelContext(plugin).memory.dreaming.dir).memoryHealth;
    await resolveKernelContext(plugin).journal.writeVaultFile(target, text);
    await resolveKernelContext(plugin).host.app.workspace.openLinkText(target, "", false);
    resolveKernelContext(plugin).host.notice(t("记忆体检已生成：{path}", { path: target }), 8000);
  } catch (e) { resolveKernelContext(plugin).host.notice(t("体检没跑成：{error}", { error: e.message }), 8000); }
}

export async function reanchorMemory(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const dry = await resolveKernelContext(plugin).memory.dreaming.verifySources({ write: false });
    if (!dry.drift.length && !dry.missing.length && !dry.edited.length) return resolveKernelContext(plugin).host.notice(t("检查了 {n} 条记忆：来源全部对得上", { n: dry.checked }), 6000);
    const done = await resolveKernelContext(plugin).memory.dreaming.verifySources({ write: true });
    await resolveKernelContext(plugin).memory.dreaming.syncOverview();
    resolveKernelContext(plugin).host.notice(t("已重新锚定 {fixed} 条；{changed} 条原文被改过、{gap} 条找不到，都需人工核对", { fixed: done.fixedFiles.length, changed: done.edited.length, gap: done.missing.length }), 9000);
  } catch (e) { resolveKernelContext(plugin).host.notice(t("重新锚定没跑成：{error}", { error: e.message }), 9000); }
}

export async function consolidateMemories(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const res = await resolveKernelContext(plugin).memory.dreaming.consolidate({ manual: true });
    if (res && (res.merged || res.deprecated)) await resolveKernelContext(plugin).memory.refreshMemoryBoards();
    return res;
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("记忆巩固未完成：{error}", { error: e.message }), 8000);
  }
}

export async function backfillMemoryOkf(plugin, { renameShort = false } = {}) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const res = await resolveKernelContext(plugin).memory.dreaming.backfillOkfMetadata({ dryRun: false, renameShort, relinkGraph: true });
    if (res.updated > 0 || res.renamed > 0) await resolveKernelContext(plugin).memory.refreshMemoryBoards();
    resolveKernelContext(plugin).host.notice(t("OKF 与图谱升级完成：检查 {checked} 条，更新 {updated} 条（概念边 +{concepts}，源链 +{sources}，短命名 {renamed}）", {
      checked: res.checked,
      updated: res.updated,
      concepts: res.linkedConcepts || 0,
      sources: res.linkedSources || 0,
      renamed: res.renamed || 0,
    }), 9000);
    return res;
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("OKF 补齐未完成：{error}", { error: e.message }), 8000);
  }
}

export async function applyMemoryGraphPreset(plugin, preset) {
  if (!resolveKernelContext(plugin).host.vaultPath) return resolveKernelContext(plugin).host.notice(t("未检测到 Vault 路径"));
  try {
    const mode = preset === "trust" || preset === "kind" ? preset : (resolveKernelContext(plugin).host.settings.dream?.graphPreset === "trust" ? "trust" : "kind");
    const graphPath = path.join(resolveKernelContext(plugin).host.vaultPath, vaultConfigDir(resolveKernelContext(plugin).host.app), "graph.json");
    let current = {};
    try { current = JSON.parse(stripBom(fs.readFileSync(graphPath, "utf8"))); } catch { /* empty */ }
    const next = recommendedGraphSettings(current, { memoryDir: resolveKernelContext(plugin).memory.dreaming.dir, preset: mode });
    fs.mkdirSync(path.dirname(graphPath), { recursive: true });
    writeAtomicSync(graphPath, JSON.stringify(next, null, 2) + "\n");
    resolveKernelContext(plugin).host.settings.dream.graphPreset = mode;
    await resolveKernelContext(plugin).host.saveSettings();
    const modeLabel = mode === "trust" ? t("OKF 信任热力") : t("类型与核验");
    resolveKernelContext(plugin).host.notice(t("已应用关系图谱预设（{mode}）：开启方向箭头、配色分组与索引过滤（重开关系图谱标签页生效）", { mode: modeLabel }), 8000);
    return next;
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("应用图谱预设失败：{error}", { error: e.message }), 8000);
  }
}

export async function archiveDeprecatedMemories(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const res = await resolveKernelContext(plugin).memory.dreaming.archiveDeprecated({ dryRun: false });
    if (res.archived > 0) {
      await resolveKernelContext(plugin).memory.refreshMemoryBoards();
      resolveKernelContext(plugin).host.notice(t("已归档 {n} 条超期失效记忆到 {dir}", { n: res.archived, dir: resolveKernelContext(plugin).memory.dreaming.archiveDir }), 8000);
    } else {
      resolveKernelContext(plugin).host.notice(t("检查了 {n} 条记忆：暂无超过归档阈值的失效条目", { n: res.checked }), 6000);
    }
    return res;
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("归档失效记忆未完成：{error}", { error: e.message }), 8000);
  }
}

export async function restoreCurrentArchivedMemory(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const file = resolveKernelContext(plugin).host.app.workspace.getActiveFile();
  if (!file || !file.path.startsWith(`${resolveKernelContext(plugin).memory.dreaming.archiveDir}/`)) {
    return resolveKernelContext(plugin).host.notice(t("请先打开 archive/ 目录中的一条已归档记忆"));
  }
  try {
    const res = await resolveKernelContext(plugin).memory.dreaming.restoreArchivedEntry(file.path, { reactivate: true });
    await resolveKernelContext(plugin).memory.refreshMemoryBoards();
    await resolveKernelContext(plugin).host.app.workspace.openLinkText(res.to, "", false);
    resolveKernelContext(plugin).host.notice(t("已恢复归档记忆：{path}", { path: res.to }), 7000);
    return res;
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("恢复归档记忆未完成：{error}", { error: e.message }), 8000);
  }
}

export async function polishMemoryShortTitles(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const res = await resolveKernelContext(plugin).memory.dreaming.polishShortTitles({ manual: true });
    if (res?.renamed > 0) await resolveKernelContext(plugin).memory.refreshMemoryBoards();
    return res;
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("短命题润色未完成：{error}", { error: e.message }), 8000);
  }
}

export function installRuntimeMemoryScripts(plugin, payload = runtimeScriptPayload) {
  if (!payload || !resolveKernelContext(plugin).host.vaultPath || !resolveKernelContext(plugin).host.pluginDir || !fs.existsSync(resolveKernelContext(plugin).host.pluginDir)) return;
  const vault = realPathSafe(resolveKernelContext(plugin).host.vaultPath);
  const pluginDir = realPathSafe(resolveKernelContext(plugin).host.pluginDir);
  const scriptsDir = path.join(pluginDir, "scripts");
  if (!isPathContainedIn(vault, pluginDir, { caseInsensitive: process.platform === "win32" }) || fs.lstatSync(scriptsDir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new Error("Agent Deck runtime scripts directory must be inside the vault");
  }
  let scripts;
  for (const [i, name] of ["memory-query.mjs", "memory-mcp.mjs"].entries()) {
    const file = path.join(scriptsDir, name);
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() && createHash("sha256").update(fs.readFileSync(file)).digest("hex") === payload.hashes[i]) continue;
    scripts ??= JSON.parse(gunzipSync(Buffer.from(payload.compressed, "base64")).toString("utf8"));
    writeAtomicSync(file, scripts[i], 0o755);
  }
}

export function resolveMcpPaths(plugin) {
  const scriptsDir = resolvePluginScriptsDir(resolveKernelContext(plugin).host.vaultPath, {
    configDir: resolveKernelContext(plugin).host.app?.vault?.configDir || "",
    fallbackDir: resolveKernelContext(plugin).host.manifest?._sourceDir ? path.join(resolveKernelContext(plugin).host.manifest._sourceDir, "scripts") : "",
  });
  return {
    scriptsDir,
    mcpScript: path.join(scriptsDir, "memory-mcp.mjs"),
    mqScript: path.join(scriptsDir, "memory-query.mjs"),
  };
}

export async function copyMcpConfig(plugin, format = "json", { allowWrite = false, scope = "" } = {}) {
  const { mcpScript, mqScript } = resolveKernelContext(plugin).memory.resolveMcpPaths();
  const nodeCmd = resolveNodeBinary() || "node";
  const cfgDir = resolveKernelContext(plugin).host.app?.vault?.configDir || "";
  const vaultPath = resolveKernelContext(plugin).host.vaultPath;
  const cleanScope = String(scope || "").trim().toLowerCase() === "shared" ? "shared" : "";
  const args = buildMcpArgs(mcpScript, vaultPath, Boolean(allowWrite), cfgDir, cleanScope ? { scope: cleanScope } : {});
  const extraCfg = args.includes("--config-dir") ? ` --config-dir ${quoteHookArg(args[args.indexOf("--config-dir") + 1])}` : "";
  const scopeFlag = cleanScope ? ` --scope ${cleanScope}` : "";
  let text = "";
  if (format === "claude") {
    text = `claude mcp add agent-deck-memory -- ${quoteHookArg(nodeCmd)} ${quoteHookArg(mcpScript)} --vault ${quoteHookArg(vaultPath)}${extraCfg}${allowWrite ? " --allow-write" : ""}${scopeFlag}`;
  } else if (format === "cli") {
    text = `${quoteHookArg(nodeCmd)} ${quoteHookArg(mqScript)} search "${t("关键词")}" --vault ${quoteHookArg(vaultPath)}${extraCfg}${scopeFlag}`;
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
  try { writeClipboard(text, { app: resolveKernelContext(plugin).host.app }); } catch { /* clipboard optional */ }
  resolveKernelContext(plugin).host.notice(
    cleanScope === "shared" ? t("已复制只读共享记忆 MCP 配置") : t("已复制外部 Agent 记忆接入配置"),
    5000,
  );
  return text;
}

export async function anchorSourceLines(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const dry = await resolveKernelContext(plugin).memory.dreaming.ensureSourceAnchors({ write: false });
    if (!dry.added && !dry.failed.length) return resolveKernelContext(plugin).host.notice(t("检查了 {n} 处来源：都已经有块号", { n: dry.checked }), 6000);
    const done = await resolveKernelContext(plugin).memory.dreaming.ensureSourceAnchors({ write: true });
    await resolveKernelContext(plugin).memory.dreaming.syncOverview();
    resolveKernelContext(plugin).host.notice(t("已给 {added} 处原文补块号、改写 {rewritten} 条记忆；{gap} 处找不到原文需人工核对", { added: done.added, rewritten: done.rewritten, gap: done.failed.length }), 10000);
  } catch (e) { resolveKernelContext(plugin).host.notice(t("加块号没跑成：{error}", { error: e.message }), 9000); }
}

export async function backlinkSourceLines(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  try {
    const dry = await resolveKernelContext(plugin).memory.dreaming.ensureReverseLinks({ write: false });
    if (!dry.linked) return resolveKernelContext(plugin).host.notice(t("检查了 {n} 处来源：{already} 处已有回链，{skipped} 处在段落里（跳过）", { n: dry.checked, already: dry.already, skipped: dry.skipped }), 7000);
    const done = await resolveKernelContext(plugin).memory.dreaming.ensureReverseLinks({ write: true });
    resolveKernelContext(plugin).host.notice(t("已在 {linked} 个列表项下加回链；{skipped} 处原文是段落、未改动；{gap} 处找不到", { linked: done.linked, skipped: done.skipped, gap: done.failed.length }), 10000);
  } catch (e) { resolveKernelContext(plugin).host.notice(t("加回链没跑成：{error}", { error: e.message }), 9000); }
}

// 主入口用 Obsidian 原生 Base（只读表格：筛选/排序/统计）；看板作为"要改状态时"的可选增强。
export async function openMemoryBase(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const basePath = memoryPaths(resolveKernelContext(plugin).memory.dreaming.dir).memoryBase;
  if (!vaultEntry(resolveKernelContext(plugin).host.app.vault, basePath)) await resolveKernelContext(plugin).host.app.vault.create(basePath, memoryBase(resolveKernelContext(plugin).memory.dreaming.dir));
  await resolveKernelContext(plugin).host.app.workspace.openLinkText(basePath, "", false);
}

export async function openMemoryRules(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const target = memoryPaths(resolveKernelContext(plugin).memory.dreaming.dir).memoryRules;
  if (!vaultEntry(resolveKernelContext(plugin).host.app.vault, target)) {
    await resolveKernelContext(plugin).journal.writeVaultFile(target, MEMORY_RULES_TEMPLATE);
  }
  await resolveKernelContext(plugin).host.app.workspace.openLinkText(target, "", false);
  return target;
}

export async function openMemoryProfile(plugin) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  await resolveKernelContext(plugin).memory.dreaming.syncOverview();
  const target = memoryPaths(resolveKernelContext(plugin).memory.dreaming.dir).memoryProfile;
  await resolveKernelContext(plugin).host.app.workspace.openLinkText(target, "", false);
  return target;
}

export async function openMemoryBoard(plugin) {
  const ws = resolveKernelContext(plugin).host.app.workspace;
  const existing = ws.getLeavesOfType(MEMORY_BOARD_TYPE)[0];
  const leaf = existing || ws.getRightLeaf(false) || ws.getLeaf?.("tab") || ws.getLeaf?.(false);
  if (!leaf) return;
  if (!existing) await leaf.setViewState({ type: MEMORY_BOARD_TYPE, active: true });
  ws.revealLeaf(leaf);
  return leaf.view?.refresh?.();
}

export async function openMemoryGraph(plugin, opts = {}) {
  const ws = resolveKernelContext(plugin).host.app.workspace;
  const active = ws.getActiveFile?.()?.path;
  const path = opts.path || (!opts.project && active?.startsWith(`${resolveKernelContext(plugin).memory.dreaming.dir}/`) ? active : "");
  const scope = path || opts.project ? { path, project: opts.project } : null;
  const existing = ws.getLeavesOfType(MEMORY_GRAPH_TYPE)[0];
  const leaf = existing || ws.getLeaf?.(false) || ws.getLeaf?.("tab");
  if (!leaf) return;
  if (!existing) await leaf.setViewState({ type: MEMORY_GRAPH_TYPE, active: true });
  ws.revealLeaf(leaf);
  return leaf.view?.refresh?.({ fit: true, scope });
}

export async function refreshMemoryBoards(plugin) {
  for (const type of [MEMORY_BOARD_TYPE, MEMORY_GRAPH_TYPE]) {
    for (const leaf of resolveKernelContext(plugin).host.app.workspace.getLeavesOfType(type)) {
      await leaf.view?.refresh?.();
    }
  }
}

export function openMemoryCreate(plugin, onCreated) {
  new MemoryCreateModal(plugin, {
    onCreated: async (res) => {
      await onCreated?.(res);
      await resolveKernelContext(plugin).memory.refreshMemoryBoards();
    },
  }).open();
}

export async function deleteMemoryFile(plugin, filePath) {
  if (!resolveKernelContext(plugin).memory.dreaming.isEntryPath(filePath)) return false;
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(filePath);
  if (!file) return false;
  await resolveKernelContext(plugin).host.app.vault.trash(file, true);
  resolveKernelContext(plugin).memory.dreaming.invalidateContextCache();
  await resolveKernelContext(plugin).memory.dreaming.clearConflictEdgesFor(filePath);
  await resolveKernelContext(plugin).memory.dreaming.syncOverview();
  if (resolveKernelContext(plugin).memory.dreaming.cfg?.backlinked?.length) {
    await resolveKernelContext(plugin).memory.dreaming.ensureReverseLinks({ write: true });
  }
  await resolveKernelContext(plugin).memory.refreshMemoryBoards();
  resolveKernelContext(plugin).host.notice(t("已删除记忆：{path}", { path: filePath }));
  return true;
}

export async function deleteCurrentMemory(plugin) {
  const file = resolveKernelContext(plugin).host.app.workspace.getActiveFile();
  if (!file || !resolveKernelContext(plugin).memory.dreaming.isEntryPath(file.path)) return resolveKernelContext(plugin).host.notice(t("请先打开要删除的记忆文件"));
  return resolveKernelContext(plugin).memory.deleteMemoryFile(file.path);
}

export function watchMemoryFolder(plugin) {
  if (resolveKernelContext(plugin).memory._watchingMemoryFolder || typeof resolveKernelContext(plugin).host.app.vault?.on !== "function") return;
  resolveKernelContext(plugin).memory._watchingMemoryFolder = true;
  let syncTimer = null;
  let deletedSeen = false;
  resolveKernelContext(plugin).host.register(() => clearTimeout(syncTimer));
  const flushSync = () => {
    resolveKernelContext(plugin).memory.dreaming.invalidateContextCache();
    clearTimeout(syncTimer);
    syncTimer = setTimeout(async () => {
      const cleanBacklinks = deletedSeen;
      deletedSeen = false;
      if (resolveKernelContext(plugin).host._unloaded || !resolveKernelContext(plugin).memory.dreaming.storeMode || resolveKernelContext(plugin).memory.dreaming._suppressWatch) return;
      try {
        resolveKernelContext(plugin).memory.dreaming.invalidateContextCache();
        await resolveKernelContext(plugin).memory.dreaming.syncOverview();
        if (cleanBacklinks && resolveKernelContext(plugin).memory.dreaming.cfg?.backlinked?.length) {
          await resolveKernelContext(plugin).memory.dreaming.ensureReverseLinks({ write: true });
        }
        await resolveKernelContext(plugin).memory.refreshMemoryBoards();
      } catch (e) { console.error("[agent-deck] 记忆库同步失败", e); }
    }, 300);
  };
  if (resolveKernelContext(plugin).memory.dreaming.storeMode && resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath?.(memoryPaths(resolveKernelContext(plugin).memory.dreaming.dir).memoryIndex)) flushSync();
  const onTouch = async (file) => {
    if (resolveKernelContext(plugin).host._unloaded || !resolveKernelContext(plugin).memory.dreaming.storeMode || resolveKernelContext(plugin).memory.dreaming._suppressWatch) return;
    resolveKernelContext(plugin).memory.dreaming.invalidateContextCache();
    if (!resolveKernelContext(plugin).memory.dreaming.isEntryPath(file?.path)) return;
    try { await resolveKernelContext(plugin).memory.dreaming.reconcileFile(file); } catch (e) { console.error("[agent-deck] 规范化记忆文件失败", e); }
    flushSync();
  };
  if (typeof resolveKernelContext(plugin).host.app.metadataCache?.on === "function") {
    resolveKernelContext(plugin).host.registerEvent(resolveKernelContext(plugin).host.app.metadataCache.on("changed", () => resolveKernelContext(plugin).memory.dreaming.invalidateContextCache()));
  }
  resolveKernelContext(plugin).host.registerEvent(resolveKernelContext(plugin).host.app.vault.on("create", onTouch));
  resolveKernelContext(plugin).host.registerEvent(resolveKernelContext(plugin).host.app.vault.on("modify", onTouch));
  resolveKernelContext(plugin).host.registerEvent(resolveKernelContext(plugin).host.app.vault.on("delete", (file) => {
    if (resolveKernelContext(plugin).host._unloaded || !resolveKernelContext(plugin).memory.dreaming.storeMode || resolveKernelContext(plugin).memory.dreaming._suppressWatch || !resolveKernelContext(plugin).memory.dreaming.isEntryPath(file?.path)) return;
    deletedSeen = true;
    flushSync();
  }));
  resolveKernelContext(plugin).host.registerEvent(resolveKernelContext(plugin).host.app.vault.on("rename", (file, oldPath) => {
    if (resolveKernelContext(plugin).host._unloaded || !resolveKernelContext(plugin).memory.dreaming.storeMode || resolveKernelContext(plugin).memory.dreaming._suppressWatch) return;
    if (resolveKernelContext(plugin).memory.dreaming.isEntryPath(file?.path) || resolveKernelContext(plugin).memory.dreaming.isEntryPath(oldPath)) {
      if (resolveKernelContext(plugin).memory.dreaming.isEntryPath(oldPath) && !resolveKernelContext(plugin).memory.dreaming.isEntryPath(file?.path)) deletedSeen = true;
      flushSync();
    }
  }));
}

export function openMemoryImport(plugin, initialDocs = [], opts = {}) {
  new MemoryImportModal(plugin, initialDocs, {
    ...opts,
    onImported: async (res) => {
      await opts.onImported?.(res);
      await resolveKernelContext(plugin).memory.refreshMemoryBoards();
    },
  }).open();
}

export async function importVaultTargetToMemory(plugin, target) {
  const docs = [];
  const collect = async (node) => {
    if (!node?.path || node.path.startsWith(`${resolveKernelContext(plugin).memory.dreaming.dir}/`)) return;
    if (Array.isArray(node.children)) {
      for (const child of node.children) await collect(child);
      return;
    }
    if (!/\.(?:md|json)$/i.test(node.path)) return;
    const content = await resolveKernelContext(plugin).host.app.vault.read(node);
    const date = node.stat?.mtime ? new Date(node.stat.mtime).toISOString().slice(0, 10) : "";
    if (content && content.trim()) docs.push({ name: node.name || node.path.split("/").pop(), path: node.path, content, date });
  };
  await collect(target);
  if (!docs.length) return resolveKernelContext(plugin).host.notice(t("所选位置没有可导入的 Markdown / JSON 文件"));
  resolveKernelContext(plugin).memory.openMemoryImport(docs);
}

export async function confirmUserLogMemories(plugin, entries = []) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode || !Array.isArray(entries) || !entries.length) return 0;
  let confirmed = 0;
  const logItems = [];
  resolveKernelContext(plugin).memory.dreaming._suppressWatch = true;
  try {
    for (const entry of entries) {
      if (!entry?.path || entry.verified || entry.scopePending || entry.state !== "有效" || entry.glossaryTerm || entry.revisionTargets?.length) continue;
      if (await resolveKernelContext(plugin).memory.dreaming.setEntryState(entry.path, "有效")) {
        confirmed++;
        logItems.push(`${entry.id}: ${entry.text.slice(0, 48)}`);
      }
    }
    if (confirmed > 0) {
      await resolveKernelContext(plugin).memory.dreaming.syncOverview();
      await resolveKernelContext(plugin).memory.dreaming.appendLog({
        action: "Batch-Verify",
        summary: `批量确认 ${confirmed} 条本人日志记忆`,
        items: logItems,
      });
    }
  } finally {
    resolveKernelContext(plugin).memory.dreaming._suppressWatch = false;
  }
  if (confirmed > 0) {
    await resolveKernelContext(plugin).memory.refreshMemoryBoards();
    resolveKernelContext(plugin).host.notice(t("已批量确认 {n} 条本人日志记忆", { n: confirmed }), 6000);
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
  if (isPathExcluded(target, resolveKernelContext(plugin).host.settings?.delegate?.excludedDirs)) return null;
  return serializeNote(plugin, target, async () => {
    const date = dayKeyToday(resolveKernelContext(plugin).host.settings).replace(/_/g, "-");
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
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const glossary = resolveKernelContext(plugin).memory.dreaming.projectGlossary(project);
  if (!glossary) return resolveKernelContext(plugin).host.notice(t("请先打开或创建项目术语表"));
  const modal = new Modal(resolveKernelContext(plugin).host.app);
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
      if (!path) return resolveKernelContext(plugin).host.notice(t("请填写可辨认的术语和不同的新定义"));
      modal.close();
      await reviewMemories(plugin, { path });
    } catch (error) {
      resolveKernelContext(plugin).host.notice(t("无法保存术语更正：{error}", { error: error.message }));
    } finally { submit.disabled = false; }
  });
  modal.open();
}

export async function reviewMemories(plugin, { path = "", proposalsOnly = false } = {}) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const entries = await resolveKernelContext(plugin).memory.dreaming.loadEntries();
  if (!entries.length) return resolveKernelContext(plugin).host.notice(t("记忆库里还没有条目"));
  // 优先只聚焦待确认/冲突条目；若都已审过则允许浏览全部。光标在记忆或回链行上则优先从该条起（哪怕已确认也保留在队首）。
  const view = resolveKernelContext(plugin).host.app.workspace.getActiveViewOfType(MarkdownView);
  const active = view?.file || resolveKernelContext(plugin).host.app.workspace.getActiveFile();
  const line = view?.editor ? view.editor.getLine(view.editor.getCursor().line) : "";
  const cursorOrderedAll = orderForReview(entries, { path: active?.path || "", line: line || "", dir: resolveKernelContext(plugin).memory.dreaming.dir });
  const cursorMatch = (active?.path || "").startsWith(`${resolveKernelContext(plugin).memory.dreaming.dir}/`)
    ? entries.find((e) => e.path === active.path)
    : (cursorOrderedAll[0] && String(line || "").includes(cursorOrderedAll[0].path.replace(/\.md$/i, "")) ? cursorOrderedAll[0] : null);
  const needReview = entries.filter((e) => e.state === "有效" && (!e.verified || (e.conflictsWith || []).length > 0));
  const pool = path ? entries.filter((entry) => entry.path === path)
    : proposalsOnly ? needReview.filter((entry) => entry.status === "proposed")
      : needReview.length ? [...needReview] : [...entries];
  if (!pool.length) return resolveKernelContext(plugin).host.notice(t("记忆库里还没有条目"));
  if (!path && !proposalsOnly && cursorMatch && !pool.some((e) => e.path === cursorMatch.path)) pool.unshift(cursorMatch);
  const rank = (e) => {
    if (e.state === "有效" && (e.conflictsWith || []).length > 0) return 0;
    if (e.state === "有效" && !e.verified) {
      return (e.provenance === "user-log" || e.provenance === "manual") ? 2 : 1;
    }
    return e.state === "有效" ? 3 : 4;
  };
  const sorted = [...pool].sort((a, b) => rank(a) - rank(b) || String(b.date || "").localeCompare(String(a.date || "")));
  const queue = orderForReview(sorted, { path: active?.path || "", line: line || "", dir: resolveKernelContext(plugin).memory.dreaming.dir });
  const findPeer = (target) => {
    const clean = String(target || "").replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
    const short = clean.split("/").pop();
    return entries.find((e) => e.path.replace(/\.md$/i, "") === clean || e.path.replace(/\.md$/i, "").split("/").pop() === short);
  };
  resolveKernelContext(plugin).memory._memoryReviewModal?.close();
  let shareScopeChanged = 0;
  const modal = new MemoryReviewModal(
    resolveKernelContext(plugin).host.app,
    queue,
    async (entry, state) => {
      if (!await resolveKernelContext(plugin).memory.dreaming.setEntryState(entry.path, state, { expected: entry })) {
        resolveKernelContext(plugin).host.notice(t("记忆或来源版本已变化，请重新打开审阅"));
        return false;
      }
      if (path && entry.glossaryTerm && state === "有效") resolveKernelContext(plugin).host.notice(t("术语表已更新"));
      return true;
    },
    async () => {
      if (resolveKernelContext(plugin).memory._memoryReviewModal === modal) resolveKernelContext(plugin).memory._memoryReviewModal = null;
      try { await resolveKernelContext(plugin).memory.dreaming.syncOverview(); } catch (e) { console.error("[agent-deck] 重建记忆概览失败", e); }
      await resolveKernelContext(plugin).memory.refreshMemoryBoards();
      if (shareScopeChanged > 0) {
        await notifyOrRepublishAfterScopeChange(
          plugin,
          t("已更新 {n} 条记忆的共享状态，发布后同步到共享目录", { n: shareScopeChanged }),
        );
      }
    },
    {
      allEntries: entries,
      closeOnSave: Boolean(path),
      onUpdate: async (entry, patch) => {
        const prevScope = entry.scope === "shared" ? "shared" : "private";
        const saved = await resolveKernelContext(plugin).memory.dreaming.updateEntry(entry.path, { ...patch, expected: entry });
        if (saved && patch?.scope !== undefined) {
          const nextScope = patch.scope === "shared" ? "shared" : "private";
          if (nextScope !== prevScope) shareScopeChanged++;
        }
        return saved;
      },
      onOpenSource: (target) => resolveKernelContext(plugin).host.app.workspace.openLinkText(target, "", false),
      onOpenLocalGraph: (entry) => resolveKernelContext(plugin).memory.openMemoryGraph({ path: entry.path }),
      onResolveConflict: async (entry, peerTarget, action) => {
        const peer = findPeer(peerTarget);
        if (action === "keep-current") {
          if (!await resolveKernelContext(plugin).memory.dreaming.setEntryState(entry.path, "有效", { expected: entry })) return;
          if (peer) {
            await resolveKernelContext(plugin).memory.dreaming.setEntryState(peer.path, "已被替代", { supersededBy: `[[${entry.path.replace(/\.md$/i, "")}]]` });
          } else {
            await resolveKernelContext(plugin).memory.dreaming.clearConflictEdgesFor(peerTarget, [entry.path]);
          }
        } else if (action === "dismiss") {
          await resolveKernelContext(plugin).memory.dreaming.clearConflictEdgesFor(peerTarget, [entry.path]);
          if (peer) await resolveKernelContext(plugin).memory.dreaming.clearConflictEdgesFor(entry.path, [peer.path]);
        }
      },
    },
  );
  resolveKernelContext(plugin).memory._memoryReviewModal = modal;
  modal.open();
}

export async function markMemory(plugin, state) {
  if (!resolveKernelContext(plugin).memory.dreaming.storeMode) return resolveKernelContext(plugin).host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const file = resolveKernelContext(plugin).host.app.workspace.getActiveFile();
  if (!file || !file.path.startsWith(`${resolveKernelContext(plugin).memory.dreaming.dir}/`)) return resolveKernelContext(plugin).host.notice(t("请先打开一条记忆文件"));
  const ok = await resolveKernelContext(plugin).memory.dreaming.setEntryState(file.path, state);
  if (!ok) return resolveKernelContext(plugin).host.notice(t("这条记忆没有可写的状态字段"));
  try { await resolveKernelContext(plugin).memory.dreaming.syncOverview(); } catch (e) { console.error("[agent-deck] 重建记忆概览失败", e); }
  resolveKernelContext(plugin).host.notice(state === "有效" ? t("已确认这条记忆") : t("已拒绝这条记忆"));
}

class SharedMemoryPublishPreviewModal extends Modal {
  constructor(app, plan, onConfirm) {
    super(app);
    this.plan = plan;
    this.onConfirm = onConfirm;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ad-modal");
    contentEl.createEl("h3", { text: t("共享记忆发布预览") });
    contentEl.createDiv({
      cls: "ad-hint",
      text: t("仅发布已确认、有效且标有 scope: shared 的条目。"),
    });
    const preview = contentEl.createDiv({ cls: "ad-preview" });
    preview.createEl("pre", { cls: "ad-preview__text", text: formatPublishPreview(this.plan) });
    const btns = contentEl.createDiv({ cls: "ad-modalfoot" });
    btns.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消") }).onclick = () => this.close();
    btns.createEl("button", { cls: "ad-btn ad-btn--cta mod-cta", text: t("确认发布") }).onclick = async () => {
      this.close();
      await this.onConfirm();
    };
  }
}

function normalizeMemoryProjectName(raw) {
  const s = String(raw || "").replace(/^\[\[|\]\]$/g, "").split("|")[0].trim();
  return s;
}

export function filterProjectShareCandidates(entries, project, scope = "shared", { nowMs = Date.now() } = {}) {
  const want = normalizeMemoryProjectName(project).toLowerCase();
  if (!want) return [];
  const nextScope = scope === "shared" ? "shared" : "private";
  return (entries || []).filter((e) => {
    if (!e || normalizeMemoryProjectName(e.project).toLowerCase() !== want) return false;
    if (nextScope === "private") return e.scope === "shared";
    if (e.private || e.scopePending || e.scope === "shared") return false;
    if (e.state !== "有效" || e.verified !== true) return false;
    if (e.status === "proposed" || e.status === "deprecated" || e.status === "rejected") return false;
    return isMemoryCurrent(e, { includeStale: false, includeProposed: false, nowMs });
  });
}

export function summarizeProjectShareStats(entries, { nowMs = Date.now() } = {}) {
  const byKey = new Map();
  for (const e of entries || []) {
    const label = normalizeMemoryProjectName(e?.project);
    if (!label) continue;
    const key = label.toLowerCase();
    let bucket = byKey.get(key);
    if (!bucket) {
      bucket = { project: label, items: [] };
      byKey.set(key, bucket);
    }
    bucket.items.push(e);
  }
  const rows = [];
  for (const { project, items } of byKey.values()) {
    const shareable = filterProjectShareCandidates(items, project, "shared", { nowMs }).length;
    const shared = filterProjectShareCandidates(items, project, "private", { nowMs }).length;
    rows.push({ project, shareable, shared, total: items.length });
  }
  return rows.sort((a, b) => a.project.localeCompare(b.project));
}

async function notifyOrRepublishAfterScopeChange(plugin, message) {
  const ctx = resolveKernelContext(plugin);
  if (ctx.host.settings?.dream?.share?.autoPublish && ctx.host.vaultPath) {
    return { republished: Boolean(await publishSharedMemories(plugin)) };
  }
  if (typeof document !== "undefined" && typeof document.createDocumentFragment === "function") {
    const frag = document.createDocumentFragment();
    if (typeof frag.createEl === "function") {
      frag.createEl("div", { text: message });
      const pubBtn = frag.createEl("button", { text: t("立即发布") });
      const prevBtn = frag.createEl("button", { text: t("预览") });
      const notice = new Notice(frag, 8000);
      pubBtn.onclick = () => { notice.hide?.(); publishSharedMemories(plugin); };
      prevBtn.onclick = () => { notice.hide?.(); previewPublishSharedMemory(plugin); };
      return { republished: false };
    }
  }
  ctx.host.notice(message, 7000);
  return { republished: false };
}

class ProjectShareBatchModal extends Modal {
  constructor(app, plugin, stats) {
    super(app);
    this.plugin = plugin;
    this.stats = stats;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ad-modal");
    contentEl.createEl("h3", { text: t("按项目批量共享记忆") });
    contentEl.createDiv({
      cls: "ad-hint",
      text: t("仅将该项目下有效、已确认且非私密的记忆设为 scope: shared；private: true、待审与未确认条目会自动跳过。"),
    });
    const field = contentEl.createEl("label", { cls: "ad-field" });
    field.createSpan({ text: t("选择项目") });
    const sel = field.createEl("select", { cls: "ad-select" });
    this.stats.forEach((s, idx) => {
      sel.createEl("option", {
        value: String(idx),
        text: `${s.project} (${t("可共享 {shareable} · 已共享 {shared}", { shareable: s.shareable, shared: s.shared })})`,
      });
    });
    const btns = contentEl.createDiv({ cls: "ad-modalfoot" });
    const cancelBtn = btns.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    const revokeBtn = btns.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("撤销该项目共享"), attr: { type: "button" } });
    const shareBtn = btns.createEl("button", { cls: "ad-btn ad-btn--cta mod-cta", text: t("设为共享并发布"), attr: { type: "button" } });

    const syncButtons = () => {
      const cur = this.stats[Number(sel.value)] || this.stats[0];
      if (!cur) return;
      revokeBtn.disabled = cur.shared === 0;
      shareBtn.disabled = cur.shareable === 0;
    };
    sel.onchange = syncButtons;
    syncButtons();

    const runAction = async (scope) => {
      const cur = this.stats[Number(sel.value)] || this.stats[0];
      if (!cur) return;
      this.close();
      const autoPublish = Boolean(resolveKernelContext(this.plugin).host.settings?.dream?.share?.autoPublish);
      await setProjectMemoryScope(this.plugin, cur.project, scope, { publishMode: autoPublish ? "publish" : "preview" });
    };
    cancelBtn.onclick = () => this.close();
    revokeBtn.onclick = () => runAction("private");
    shareBtn.onclick = () => runAction("shared");
  }
}

export async function setCurrentMemoryScope(plugin, scope = "shared") {
  const ctx = resolveKernelContext(plugin);
  if (!ctx.memory.dreaming.storeMode) return ctx.host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const file = ctx.host.app.workspace.getActiveFile();
  if (!file || !file.path.startsWith(`${ctx.memory.dreaming.dir}/`)) return ctx.host.notice(t("请先打开一条记忆文件"));
  const raw = await ctx.host.app.vault.read(file);
  const parsed = parseMemoryFile(raw);
  if (scope === "shared" && (parsed?.private || isPrivateFrontmatter(raw))) {
    return ctx.host.notice(t("这条记忆标有 private: true，不能设为可共享"));
  }
  const nextScope = scope === "shared" ? "shared" : "private";
  const ok = await ctx.memory.dreaming.updateEntry(file.path, { scope: nextScope });
  if (!ok) return ctx.host.notice(t("这条记忆的共享状态未变化"));
  await ctx.memory.refreshMemoryBoards?.();
  await notifyOrRepublishAfterScopeChange(
    plugin,
    nextScope === "shared"
      ? t("已将当前记忆设为可共享（scope: shared）；运行「发布共享记忆」后生效")
      : t("已撤销当前记忆的共享（改回 private）；运行「发布共享记忆」以清理副本"),
  );
  return true;
}

export async function setProjectMemoryScope(plugin, project, scope = "shared", { publishMode = "auto" } = {}) {
  const ctx = resolveKernelContext(plugin);
  if (!ctx.memory.dreaming.storeMode) {
    ctx.host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
    return { updated: 0, skippedPrivate: 0, skippedChanged: 0, published: false };
  }
  const cleanProject = normalizeMemoryProjectName(project);
  if (!cleanProject) return { updated: 0, skippedPrivate: 0, skippedChanged: 0, published: false };
  const nextScope = scope === "shared" ? "shared" : "private";
  const entries = await ctx.memory.dreaming.loadEntries();
  const candidates = filterProjectShareCandidates(entries, cleanProject, nextScope);
  if (!candidates.length) {
    ctx.host.notice(
      nextScope === "shared"
        ? t("项目「{project}」没有可新增共享的已确认记忆", { project: cleanProject })
        : t("项目「{project}」当前没有已共享记忆", { project: cleanProject }),
    );
    return { updated: 0, skippedPrivate: 0, skippedChanged: 0, published: false };
  }
  let updated = 0;
  let skippedPrivate = 0;
  let skippedChanged = 0;
  for (const entry of candidates) {
    if (nextScope === "shared") {
      const file = ctx.host.app?.vault?.getAbstractFileByPath?.(entry.path);
      if (file) {
        const raw = await ctx.host.app.vault.read(file);
        if (isPrivateFrontmatter(raw)) {
          skippedPrivate++;
          continue;
        }
      }
    }
    const ok = await ctx.memory.dreaming.updateEntry(entry.path, { scope: nextScope, expected: entry });
    if (ok) updated++;
    else skippedChanged++;
  }
  let published = false;
  if (updated > 0) {
    try { await ctx.memory.dreaming.syncOverview?.(); } catch (e) { console.error("[agent-deck] 重建记忆概览失败", e); }
    await ctx.memory.refreshMemoryBoards?.();
    const msg = nextScope === "shared"
      ? t("已将项目「{project}」的 {n} 条已确认记忆设为可共享", { project: cleanProject, n: updated })
      : t("已撤销项目「{project}」的 {n} 条共享记忆", { project: cleanProject, n: updated });
    const autoPublish = Boolean(ctx.host.settings?.dream?.share?.autoPublish);
    if (publishMode === "publish" || (publishMode === "auto" && autoPublish)) {
      published = Boolean(await publishSharedMemories(plugin));
    } else if (publishMode === "preview") {
      ctx.host.notice(msg, 5000);
      await previewPublishSharedMemory(plugin);
    } else {
      await notifyOrRepublishAfterScopeChange(plugin, msg);
    }
  } else {
    ctx.host.notice(t("没有可更新的记忆（可能包含私密条目或文件已变化）"));
  }
  return { updated, skippedPrivate, skippedChanged, published };
}

export async function openProjectShareModal(plugin) {
  const ctx = resolveKernelContext(plugin);
  if (!ctx.memory.dreaming.storeMode) return ctx.host.notice(t("请先运行「记忆：把长期记忆迁移到记忆库」"));
  const entries = await ctx.memory.dreaming.loadEntries();
  const stats = summarizeProjectShareStats(entries);
  if (!stats.length) return ctx.host.notice(t("记忆库里还没有带项目归属的条目"));
  new ProjectShareBatchModal(ctx.host.app, plugin, stats).open();
  return stats;
}

function parseExtraNotesSetting(raw) {
  return String(raw || "")
    .split(/[,，\r\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function mergeSharePublishOpts(ctx, opts = {}) {
  const shareCfg = ctx.host.settings?.dream?.share || {};
  const audience = opts.audience !== undefined ? String(opts.audience || "").trim() : String(shareCfg.audience || "").trim();
  const extraNotePaths = opts.extraNotePaths !== undefined ? opts.extraNotePaths : parseExtraNotesSetting(shareCfg.extraNotes);
  return { ...opts, audience, extraNotePaths };
}

export async function publishSharedMemories(plugin, opts = {}) {
  const ctx = resolveKernelContext(plugin);
  if (!ctx.host.vaultPath) {
    ctx.host.notice(t("未检测到 Vault 路径"));
    return null;
  }
  try {
    const configDir = ctx.host.app?.vault?.configDir || "";
    const merged = mergeSharePublishOpts(ctx, opts);
    const res = publishSharedMemory(ctx.host.vaultPath, { ...merged, configDir });
    const shareCfg = ctx.host.settings?.dream?.share;
    if (!opts.externalDir && shareCfg?.enabled && shareCfg?.path) {
      await ctx.memory.dreaming.sharing.sync(false);
    }
    const base = t("已发布共享记忆（+{added} / ~{updated} / -{removed} / ={unchanged}）", {
      added: res.added.length,
      updated: res.updated.length,
      removed: res.removed.length,
      unchanged: res.unchanged.length,
    });
    const extra = res.redactedSources > 0
      ? t("；已脱敏 {n} 处私密来源", { n: res.redactedSources })
      : "";
    ctx.host.notice(`${base}${extra}`, 7000);
    if (res.conflicts.length) ctx.host.notice(t("文件已修改或无法确认归属，已保留原文：{paths}", { paths: res.conflicts.join("、") }), 0);
    return res;
  } catch (e) {
    ctx.host.notice(t("发布共享记忆失败：{error}", { error: e?.message || e }), 8000);
    return null;
  }
}

export async function previewPublishSharedMemory(plugin, opts = {}) {
  const ctx = resolveKernelContext(plugin);
  if (!ctx.host.vaultPath) return ctx.host.notice(t("未检测到 Vault 路径"));
  try {
    const configDir = ctx.host.app?.vault?.configDir || "";
    const merged = mergeSharePublishOpts(ctx, opts);
    const plan = planSharedMemoryPublish(ctx.host.vaultPath, { ...merged, configDir });
    new SharedMemoryPublishPreviewModal(ctx.host.app, plan, () => publishSharedMemories(plugin, merged)).open();
    return plan;
  } catch (e) {
    ctx.host.notice(t("生成共享发布预览失败：{error}", { error: e?.message || e }), 8000);
    return null;
  }
}

export async function exportSharedMemoryDirectory(plugin) {
  const ctx = resolveKernelContext(plugin);
  if (!ctx.host.vaultPath) return ctx.host.notice(t("未检测到 Vault 路径"));
  if (!canPickNativeFolder({ app: ctx.host.app })) {
    return ctx.host.notice(t("当前宿主不支持文件夹选择器，请改用命令行 share-publish --out <目录>"));
  }
  const picked = await pickNativeFolder("", { app: ctx.host.app });
  if (!picked) return null;
  return previewPublishSharedMemory(plugin, { externalDir: picked });
}
