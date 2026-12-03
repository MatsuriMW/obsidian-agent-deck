// Memory & planning bounded context: Dreaming, OKF graph/boards, MCP config scripts, and skill cards.

import * as memCmds from "../memory-commands.js";
import { buildDomainSurface } from "./resolve-context.js";

export function createMemoryContext(plugin) {
  return buildDomainSurface(plugin, {
    get dreaming() { return plugin.dreaming; },
    set dreaming(v) { plugin.dreaming = v; },
    get contextCore() { return plugin.contextCore; },
    get _watchingMemoryFolder() { return plugin._watchingMemoryFolder; },
    set _watchingMemoryFolder(v) { plugin._watchingMemoryFolder = v; },
    get _memoryReviewModal() { return plugin._memoryReviewModal; },
    set _memoryReviewModal(v) { plugin._memoryReviewModal = v; },
  }, {
    installRuntimeMemoryScripts: () => memCmds.installRuntimeMemoryScripts(plugin),
    migrateMemoryToFiles: () => memCmds.migrateMemoryToFiles(plugin),
    auditMemory: () => memCmds.auditMemory(plugin),
    reanchorMemory: () => memCmds.reanchorMemory(plugin),
    consolidateMemories: () => memCmds.consolidateMemories(plugin),
    backfillMemoryOkf: (opts) => memCmds.backfillMemoryOkf(plugin, opts),
    applyMemoryGraphPreset: (preset) => memCmds.applyMemoryGraphPreset(plugin, preset),
    archiveDeprecatedMemories: () => memCmds.archiveDeprecatedMemories(plugin),
    restoreCurrentArchivedMemory: () => memCmds.restoreCurrentArchivedMemory(plugin),
    polishMemoryShortTitles: () => memCmds.polishMemoryShortTitles(plugin),
    resolveMcpPaths: () => memCmds.resolveMcpPaths(plugin),
    copyMcpConfig: (format, opts) => memCmds.copyMcpConfig(plugin, format, opts),
    anchorSourceLines: () => memCmds.anchorSourceLines(plugin),
    backlinkSourceLines: () => memCmds.backlinkSourceLines(plugin),
    planTask: () => memCmds.planTask(plugin),
    toggleBoardFile: () => memCmds.toggleBoardFile(plugin),
    openMemoryBase: () => memCmds.openMemoryBase(plugin),
    openMemoryRules: () => memCmds.openMemoryRules(plugin),
    openMemoryProfile: () => memCmds.openMemoryProfile(plugin),
    openMemoryBoard: () => memCmds.openMemoryBoard(plugin),
    openMemoryGraph: (opts) => memCmds.openMemoryGraph(plugin, opts),
    refreshMemoryBoards: () => memCmds.refreshMemoryBoards(plugin),
    openMemoryCreate: (onCreated) => memCmds.openMemoryCreate(plugin, onCreated),
    deleteMemoryFile: (filePath) => memCmds.deleteMemoryFile(plugin, filePath),
    deleteCurrentMemory: () => memCmds.deleteCurrentMemory(plugin),
    watchMemoryFolder: () => memCmds.watchMemoryFolder(plugin),
    openMemoryImport: (initialDocs, opts) => memCmds.openMemoryImport(plugin, initialDocs, opts),
    importVaultTargetToMemory: (target) => memCmds.importVaultTargetToMemory(plugin, target),
    refreshWorkbenchNote: () => memCmds.refreshWorkbenchNote(plugin),
    archivePayloads: (opts) => memCmds.archivePayloads(plugin, opts),
    listEditedPayloads: () => memCmds.listEditedPayloads(plugin),
    makeDispatchDraft: () => memCmds.makeDispatchDraft(plugin),
    refreshSkillCards: () => memCmds.refreshSkillCards(plugin),
    confirmUserLogMemories: (entries) => memCmds.confirmUserLogMemories(plugin, entries),
    reviewMemories: (opts) => memCmds.reviewMemories(plugin, opts),
    openGlossaryCorrection: (project) => memCmds.openGlossaryCorrection(plugin, project),
    markMemory: (state) => memCmds.markMemory(plugin, state),
  });
}
