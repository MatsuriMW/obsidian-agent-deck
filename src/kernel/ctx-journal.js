// Journal bounded context: daily notes, auto-log, marker self-healing, archives, and shared journal policy.

import * as journalActions from "../journal-actions.js";
import { openJournalMore } from "../ui/modals/dialog.js";
import { buildDomainSurface } from "./resolve-context.js";

export function createJournalContext(plugin) {
  return buildDomainSurface(plugin, {
    get autoLog() { return plugin.autoLog; },
    set autoLog(v) { plugin.autoLog = v; },
    get journalSync() { return plugin.journalSync; },
    set journalSync(v) { plugin.journalSync = v; },
    get journalOrganizer() { return plugin.journalOrganizer; },
    set journalOrganizer(v) { plugin.journalOrganizer = v; },
  }, {
    journalTarget: () => journalActions.journalTarget(plugin),
    openJournalMore: (event) => openJournalMore(plugin, event),
    journalPlan: (file, base, taskStatuses) => journalActions.journalPlan(plugin, file, base, taskStatuses),
    writeJournal: (file, base, next) => journalActions.writeJournal(plugin, file, base, next),
    autoHealJournalMarkers: (base) => journalActions.autoHealJournalMarkers(plugin, base),
    organizeJournal: (file) => journalActions.organizeJournal(plugin, file),
    repairJournalMarkers: (file, base, opts) => journalActions.repairJournalMarkers(plugin, file, base, opts),
    logNowWithMarkerGuard: (options) => journalActions.logNowWithMarkerGuard(plugin, options),
    brokenJournals: () => journalActions.brokenJournals(plugin),
    archiveCompletedJournal: (file, opts) => journalActions.archiveCompletedJournal(plugin, file, opts),
    markDoneAndArchive: (editor, view) => journalActions.markDoneAndArchive(plugin, editor, view),
    archiveJournalTo: (file, base, plan, target) => journalActions.archiveJournalTo(plugin, file, base, plan, target),
    jumpRunningProject: () => journalActions.jumpRunningProject(plugin),
    openSessionForEditor: (editor, view) => journalActions.openSessionForEditor(plugin, editor, view),
    cancelJob: (id) => journalActions.cancelJob(plugin, id),
    cancelProjectJobs: (projectId, jobIds) => journalActions.cancelProjectJobs(plugin, projectId, jobIds),
    openProjectWorkbench: (opts) => journalActions.openProjectWorkbench(plugin, opts),
    toggleTaskBoardAt: (editor, view) => journalActions.toggleTaskBoardAt(plugin, editor, view),
    goToAncestor: (cmView, top) => journalActions.goToAncestor(plugin, cmView, top),
    groupRows: (cmView) => journalActions.groupRows(plugin, cmView),
    openBatchStatusAt: (editor) => journalActions.openBatchStatusAt(plugin, editor),
    writeVaultFile: (targetPath, content) => journalActions.writeVaultFile(plugin, targetPath, content),
    ensureNoteFile: (targetPath, content) => journalActions.ensureNoteFile(plugin, targetPath, content),
    restoreNautilusAgentBar: () => journalActions.restoreNautilusAgentBar(plugin),
    hideNautilusAgentBar: () => journalActions.hideNautilusAgentBar(plugin),
    getOwnJournalPolicy: () => journalActions.getOwnJournalPolicy(plugin),
    getJournalPolicy: () => journalActions.getJournalPolicy(plugin),
    applySharedJournalPolicy: (policy, opts) => journalActions.applySharedJournalPolicy(plugin, policy, opts),
    updateJournalPolicy: (patch) => journalActions.updateJournalPolicy(plugin, patch),
    promptJournalPolicyIfNeeded: (opts) => journalActions.promptJournalPolicyIfNeeded(plugin, opts),
  });
}
