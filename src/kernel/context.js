// Micro-kernel assembler: binds TypedEventBus and all 5 bounded contexts onto AgentDeckPlugin.

import { TypedEventBus } from "./event-bus.js";
import { createHostSurface, registerKernelFactory, resolveKernelContext } from "./resolve-context.js";
import { createTrackingContext } from "./ctx-tracking.js";
import { createDelegationContext } from "./ctx-delegation.js";
import { createJournalContext } from "./ctx-journal.js";
import { createMemoryContext } from "./ctx-memory.js";
import { createUiContext } from "./ctx-ui.js";

const TRACKING_FACADE_METHODS = [
  "isLocalTrackingEnabled", "setLocalTrackingEnabled", "scheduleScan",
  "_closeAgentWatcher", "_watchAgentDir",
  "watchCursorEvents", "closeCursorWatcher", "watchTraeEvents", "closeTraeWatcher",
  "watchGrokBotPersistence", "closeGrokBotWatcher", "watchMuseCache", "closeMuseWatcher",
  "refreshAgentWatchers", "closeAllAgentWatchers",
  "traeHooksStatus", "installTraeHooks", "uninstallTraeHooks", "isTraeRunning", "maybePromptTraeHooks",
  "cursorHooksStatus", "installCursorHooks", "uninstallCursorHooks", "isCursorRunning", "maybePromptCursorHooks",
  "initializePrimaryAgents", "maybePromptHistoryScopes", "openHistoryScopeModal", "setAgentHistoryScope", "scanNow", "rebuildUsage", "rescanAndLog", "importNautilus", "recoverJobs", "cleanJobs",
  "spiralJournalCutoff", "syncJournalCutoff", "handleDayCutoffChanged", "setStandaloneDayCutoff", "notifySpiral",
  "saveSettings", "saveRuntimeState", "saveJobs",
  "allModels", "modelsFor", "modelById", "modelEnabled", "modelLabel",
  "primaryAgents", "isPrimary", "agentEnabled", "agentCatalog", "spiralUsageSnapshot", "spiralProjectSnapshot",
  "defaultTarget", "detectedHarnesses", "redetectHarnesses", "defaultModel", "togglePrimary", "setAgentEnabled",
  "extStateSig", "refreshExternalState", "pollExternalState", "applyExternalState",
  "lineProgressInfo", "liveSessions", "recentSessions",
];

const DELEGATION_FACADE_METHODS = [
  "openConversation", "refreshDshModels", "refreshAcpModels", "conversationForEditor",
  "requestAcpPermission", "openSession", "openSessionBySid", "nautilusOwnsLine",
  "redundantSessionLink", "openJob", "sessionProgressText", "jobProgress", "pillTitle",
  "lineMap", "jobAtLine", "viewForPath", "sourceViewForPath", "sessionsAtTask",
  "openClientSession", "primeMirrorCache", "openMirrorSource", "resolveMirrorLine",
  "updateMirrorBlock", "projectFolderSuggestions", "openProjectFolder",
  "markBound", "toggleRecordPin", "parentTimelineLine", "recordSessionAt",
  "copyRecordLine", "deleteRecordBlock", "taskBlockId", "bindSessionAt",
  "mergeTaskLines", "nestTaskLines", "openMergeTaskForEditor", "noteDragItem",
  "acceptsItemDrag", "readItemDrag", "delegateTarget", "delegateDrop", "gripSend",
  "canContinueSession", "dispatchToTeleagent", "taskActions", "setRecordViewIcon",
  "populateRecordExportMenu", "openRecordViewMenu", "openRecordLink", "gripPick",
  "bindItemToSession", "flyFromAgent", "openAgentApp", "delegateAtLine",
  "openDelegateModal", "recordRowMenu", "delegateModelLabel", "addDelegateMenuItems",
  "recordMenuModels", "delegateViewRow", "insertTaskHandoffTemplate", "applyTaskHandoffProposals", "copyTaskHandoffPack", "getStagedQueueItems", "refreshStagedQueue",
  "markTaskAsTodo4Ai", "stageActiveEditorTask", "dispatchStagedItem", "dispatchNextStaged",
  "openBatchStagedModal", "setSessionAmbient", "openQuickCaptureModal", "captureToTodayJournal",
  "writeWorkbenchTasks", "dispatchWorkbenchTasks", "dispatchBoardGroup", "onWorkbenchJobSettled",
  "syncWorkbenchWaves", "completeWaveWithoutSteward", "advanceWaveToNextStage",
  "startStewardWatch", "stewardWatchTick", "writeStewardStuckLine", "launchStewardForWave",
  "finalizeStewardWave", "runStewardWaveNow", "retryStewardWave", "cancelWorkbenchWave",
  "retryFailedWaveWorkers", "dismissWorkbenchWave",
  "threadAt", "insertReplySlot", "replyToQuestion", "anchorThread", "openReplyInbox",
  "refreshReplyInbox", "openReplySource", "submitInboxReply", "copyQuestionRef",
  "applyReply", "continueAfterReply", "submitWrittenReply", "workspaceLabelFor", "openFollowUp",
];

const JOURNAL_FACADE_METHODS = [
  "journalTarget", "journalPlan", "writeJournal", "autoHealJournalMarkers", "organizeJournal",
  "repairJournalMarkers", "logNowWithMarkerGuard", "brokenJournals", "archiveCompletedJournal",
  "markDoneAndArchive", "archiveJournalTo", "jumpRunningProject", "openSessionForEditor",
  "cancelJob", "cancelProjectJobs", "openProjectWorkbench", "toggleTaskBoardAt", "goToAncestor",
  "groupRows", "openBatchStatusAt", "writeVaultFile", "ensureNoteFile",
  "restoreNautilusAgentBar", "hideNautilusAgentBar", "getOwnJournalPolicy", "getJournalPolicy",
  "applySharedJournalPolicy", "updateJournalPolicy", "promptJournalPolicyIfNeeded",
];

const MEMORY_FACADE_METHODS = [
  "migrateMemoryToFiles", "auditMemory", "reanchorMemory", "consolidateMemories",
  "backfillMemoryOkf", "applyMemoryGraphPreset", "archiveDeprecatedMemories",
  "restoreCurrentArchivedMemory", "polishMemoryShortTitles", "resolveMcpPaths",
  "copyMcpConfig", "anchorSourceLines", "backlinkSourceLines", "planTask", "toggleBoardFile",
  "openMemoryBase", "openMemoryRules", "openMemoryProfile", "openMemoryBoard",
  "openMemoryGraph", "refreshMemoryBoards", "openMemoryCreate", "deleteMemoryFile",
  "deleteCurrentMemory", "watchMemoryFolder", "openMemoryImport", "importVaultTargetToMemory",
  "refreshWorkbenchNote", "archivePayloads", "listEditedPayloads", "makeDispatchDraft",
  "refreshSkillCards", "confirmUserLogMemories", "reviewMemories", "openGlossaryCorrection", "markMemory",
];

const UI_FACADE_METHODS = [
  "setupRibbon", "applyUiSettings", "openPanelOnce", "maybeOpenWelcomeShowcase",
  "openWelcomeShowcase", "openStarterGuide", "activateView", "openProjectTaskBoard", "setExperimentalDashboard", "activateDashboard",
  "openSettings", "customLocaleDirs", "reloadLocales", "setUiLanguage",
  "exportLocaleTemplateFile", "refreshEditorsNow", "refreshUI", "checkAttention", "notice",
  "confirmApiCall", "systemConfirm", "openExternal", "checkForUpdates", "promptUpdate",
  "readNote", "writeNote", "syncCustomAcpAgents", "syncCustomTrackingAgents", "checkBinary",
  "openTerminalAt", "openPluginDir", "canAutoApproveToolCall", "exportDiagnostics",
  "runSecurityAuditReport", "menuBarSessionTitle", "setMenuBarSessionPinned", "buildMenuBarState",
];

const DOMAIN_METHOD_GROUPS = [
  ["tracking", TRACKING_FACADE_METHODS],
  ["delegation", DELEGATION_FACADE_METHODS],
  ["journal", JOURNAL_FACADE_METHODS],
  ["memory", MEMORY_FACADE_METHODS],
  ["ui", UI_FACADE_METHODS],
];

/** Instantiates a fresh Micro-Kernel context (bus + host + 5 bounded contexts) bound to `plugin`. */
export function createKernelContext(plugin) {
  if (plugin?.kernel && plugin?.bus) return plugin.kernel;
  const bus = new TypedEventBus();
  const host = createHostSurface(plugin);
  const kernel = Object.freeze({
    plugin,
    bus,
    host,
    tracking: createTrackingContext(plugin, bus),
    delegation: createDelegationContext(plugin, bus),
    journal: createJournalContext(plugin, bus),
    memory: createMemoryContext(plugin, bus),
    ui: createUiContext(plugin, bus),
  });
  if (plugin && typeof plugin === "object") {
    plugin.kernel = kernel;
    plugin.bus = bus;
  }
  return kernel;
}

registerKernelFactory(createKernelContext);

/**
 * Dynamically binds bounded-context facade methods onto `target` (typically `AgentDeckPlugin.prototype`),
 * replacing manual one-line forwarding stubs in `src/main.js`.
 */
export function bindContextFacade(target) {
  if (!target || typeof target !== "object") return target;
  for (const [domain, names] of DOMAIN_METHOD_GROUPS) {
    for (const name of names) {
      if (Object.prototype.hasOwnProperty.call(target, name)) continue;
      const facadeMethod = function (...args) {
        const ctx = resolveKernelContext(this);
        const fn = ctx?.[domain]?.[name];
        if (typeof fn === "function" && !fn.__adFacade) return fn(...args);
        return createKernelContext(this)[domain][name](...args);
      };
      facadeMethod.__adFacade = true;
      Object.defineProperty(target, name, {
        configurable: true,
        writable: true,
        value: facadeMethod,
      });
    }
  }
  return target;
}
