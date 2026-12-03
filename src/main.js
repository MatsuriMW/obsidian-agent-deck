// Agent Deck — Obsidian plugin entry.
//
// Extracted from Nautilus Spiral's human–agent tracking, then extended with a
// second primary agent, DeepSeek Harness sessions, deeplinks, inline delegation
// and a layered model picker.

import path from "path";
import { Plugin, MarkdownRenderChild, editorInfoField } from "obsidian";
import { AGENTS, normalizeLoadedSettings } from "./constants.js";
import { agentDeckHomeDir } from "./platform.js";
import { hostManagesPluginUpdates, isDesktopHost, vaultBasePath, vaultConfigDir } from "./host-bridge.js";
import { PLUGIN_API_VERSION, createClientBridge } from "./client-bridge.js";
import {
  AgentUsage, UsageStore, SUMMARY_VERSION,
  cursorHooksStatus, isCursorRunning,
  traeHooksStatus, isTraeRunning,
} from "./readers.js";
import { contextCore } from "./context-core/index.js";
import { Delegator } from "./delegation.js";
import { AgentDeckView, VIEW_TYPE } from "./view.js";
import { DashboardView, DASHBOARD_TYPE } from "./dashboard.js";
import { AgentDeckSettingsTab } from "./settings.js";
import { resolveDispatchFolder, sameFolder } from "./project-folders.js";
import { createEditorExtension } from "./editor.js";
import { keywordMarksExtension, keywordIconsExtension, keywordPostProcessor } from "./keyword-style.js";
import { recordIconsExtension, recordIconsPostProcessor } from "./record-icons.js";
import { MenuBarBridge } from "./menubar.js";
import { SessionTitleManager } from "./session-titles.js";
import { integrateRecordFolding } from "./fold-integration.js";
import { renderAIRecords } from "./record-display.js";
import { aiRecordGroups } from "./ai-records.js";
import { AutoLog } from "./autolog.js";
import { setJournalApiConsent } from "./llm.js";
import { JournalSync } from "./sync.js";
import { JournalOrganizer } from "./journal-organizer.js";
import { AttentionTracker } from "./attention.js";
import * as J from "./journal.js";
import { mentionOptions, stripTaskMention, mentionSuggestions, taskMention } from "./task-mentions.js";
import { Dreaming } from "./dream.js";
import { MEMORY_BOARD_TYPE, MemoryBoardView } from "./memory-board.js";
import { MEMORY_GRAPH_TYPE, MemoryGraphView } from "./memory-graph-view.js";
import { registerContextResolver } from "./harness.js";
import { applyHarnessDetection, HARNESS_DETECTION_VERSION } from "./harness-detect.js";
import { registerTaskAgentSuggest } from "./mention-suggest.js";
import { t } from "./i18n.js";
import { UPDATE_CHECK_POLL_MS } from "./update-check.js";
import { registerTaskStatusMenu } from "./task-status.js";
import { ManagedTimers, CircuitBreaker, safeRun } from "./runtime-guard.js";
import { ReplyInboxView, REPLY_INBOX_TYPE } from "./reply-inbox-view.js";
import { renderTaskBoards } from "./fractal-board.js";
import {
  menuBarSessionTitle as menuBarSessionTitleHelper,
  setMenuBarSessionPinned as setMenuBarSessionPinnedHelper,
  buildMenuBarState as buildMenuBarStateHelper,
} from "./menubar-state.js";
import { loadUsageCacheSqlite, saveUsageCacheSqlite } from "./usage-cache.js";
import { ScanWorkerClient } from "./scan-worker-client.js";
import * as watchers from "./agent-watchers.js";
import * as scanCoord from "./scan-coordinator.js";
import * as memCmds from "./memory-commands.js";
import * as waveCmds from "./workbench-waves.js";
import * as noteSessions from "./note-sessions.js";
import * as noteDelegation from "./note-delegation.js";
import * as replyActions from "./reply-actions.js";
import * as journalActions from "./journal-actions.js";
import * as pluginDiag from "./plugin-diagnostics.js";
import { registerPluginMenus, registerPluginCommands, registerPluginProtocol } from "./plugin-commands.js";

export default class AgentDeckPlugin extends Plugin {
  async onload() {
    const hostTracking = this.app?.localTracking;
    this._localTrackingEnabled = typeof hostTracking?.isEnabled === "function" ? Boolean(hostTracking.isEnabled()) : true;
    if (typeof hostTracking?.onChange === "function") {
      this.register(hostTracking.onChange((enabled) => this.setLocalTrackingEnabled(enabled)));
    }
    const data = await this.loadData();
    let { settings, needsSave } = normalizeLoadedSettings(data);
    this.settings = settings;
    this.vaultPath = vaultBasePath(this.app);
    scanCoord.initLocalStateDb(this, data);
    this.syncCustomAcpAgents();
    this.syncCustomTrackingAgents();
    this.settings.primaryAgents = (Array.isArray(this.settings.primaryAgents) ? this.settings.primaryAgents : []).filter((x) => AGENTS[x]).slice(0, 3);
    this.jobs = this.settings.jobs;
    this._standaloneDayCutoff = this.settings.dayCutoff;
    this.syncJournalCutoff();
    this._scannedDayCutoff = this.settings.dayCutoff;
    if (this._localTrackingEnabled) {
      if (!data?.harnessesDetected) {
        applyHarnessDetection(this.settings, {
          mode: data?.agents ? "migrate" : "initial",
          detection: this.detectedHarnesses(),
        });
        needsSave = true;
      } else if (!(Number(data.harnessesDetected.version) >= HARNESS_DETECTION_VERSION)) {
        // 探测规则升级过（比如补了某个 Agent 的探测）：按新规则重跑一次，
        // 否则用户会一直停在旧判定上，出现“明明装了却没出现/卸载了还在”的错觉。
        applyHarnessDetection(this.settings, { mode: "redetect", detection: this.detectedHarnesses() });
        needsSave = true;
      }
    }
    if (needsSave) this.saveSettings().catch(() => {});
    this.attentionTracker = new AttentionTracker();
    this.attentionAlerts = new Map();
    this.extState = { perm: new Map(), queue: new Map(), sig: "" };
    this.views = new Set();
    this._lineMaps = {};
    this._timers = new ManagedTimers();
    this._faultBreakers = {
      autoLog: new CircuitBreaker({ threshold: 3, cooldownMs: 5 * 60000 }),
      dreaming: new CircuitBreaker({ threshold: 3, cooldownMs: 10 * 60000 }),
      externalState: new CircuitBreaker({ threshold: 5, cooldownMs: 60000 }),
    };
    this.agentShortNames = Object.fromEntries(Object.entries(AGENTS).map(([id, a]) => [id, a.short || a.name || id]));
    this.manifestDir = this.manifest.dir || `${vaultConfigDir(this.app)}/plugins/${this.manifest.id}`;
    this.pluginDir = path.join(this.vaultPath, this.manifestDir);
    try { memCmds.installRuntimeMemoryScripts(this); }
    catch (error) { console.error("[agent-deck] 安装记忆脚本失败", error); }
    this.usageFile = path.join(this.pluginDir, "usage.json");
    this.contextCore = contextCore;
    this.reloadLocales();

    this.store = new UsageStore(this, this.settings);
    this.usage = new AgentUsage({ cfg: this.settings, settings: this.settings });
    this.usageCacheFile = path.join(agentDeckHomeDir(), "usage-cache.json.gz");
    this.scanWorker = new ScanWorkerClient({ homeDir: agentDeckHomeDir() });
    this.editorInfoField = editorInfoField;
    this._launchingWaves = new Set();
    this._finalizingWaves = new Set();
    this.delegator = new Delegator(this);
    this.delegator.harness?.use?.({
      afterResult: ({ job }) => this.onWorkbenchJobSettled(job),
      onError: ({ job }) => this.onWorkbenchJobSettled(job),
      onCancel: ({ job }) => this.onWorkbenchJobSettled(job),
    });
    this.menubar = new MenuBarBridge(this);
    this.sessionTitles = new SessionTitleManager(this);
    this.autoLog = new AutoLog(this);
    // API 会算钱：自动整理 / 润色真要调用 API 前先问一句，没人应答就按「不用」处理。
    setJournalApiConsent((info) => this.confirmApiCall(info));
    this.dreaming = new Dreaming(this);
    // 派发时按任务与任务域挑出相关长期记忆；开关见设置 → Dreaming →「派发时注入相关记忆」。
    this._offMemoryContext = registerContextResolver({
      name: "dream-memory",
      resolve: async (context) => {
        const task = [context.block?.text || "", ...(context.contextLines || [])].join("\n");
        const o = context.opts || {};
        const dispatch = resolveDispatchFolder({
          settings: this.settings,
          explicitCwd: o.cwd || "",
          explicitVault: Boolean(o.explicitVault),
          explicitName: o.projectName || "",
          agentCwd: this.settings?.delegate?.[o.agent]?.cwd || "",
          vaultPath: this.vaultPath,
          notePath: context.file?.path || "",
          contextLines: context.contextLines || [],
          blockText: context.block?.text || "",
        });
        const proj = o.memoryProjectName ?? (o.projectName || dispatch.projectName || "");
        const isCodeProject = Boolean(
          proj || (dispatch.folder && this.vaultPath && !sameFolder(dispatch.folder, this.vaultPath)),
        );
        const { section, staticSection, picked, staticPicked } = await this.dreaming.pickContext(task, {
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
    this.journalSync = new JournalSync(this);
    this.journalOrganizer = new JournalOrganizer(this);
    this.clientBridge = createClientBridge(this);
    this.api = Object.freeze({
      version: PLUGIN_API_VERSION,
      taskMention,
      mentionOptions,
      stripTaskMention,
      mentionSuggestions,
      aiRecordGroups,
      makeBlockId: J.makeBlockId,
      readableSlug: J.readableSlug,
      delegate: (opts) => this.delegator.delegate(opts),
      getSessions: (opts) => this.clientBridge.getSessions(opts),
      getSnapshot: (opts) => this.clientBridge.snapshot(opts),
      applyCommand: (cmd) => this.clientBridge.applyCommand(cmd),
      subscribe: (fn) => this.clientBridge.subscribe(fn),
      setPinned: (sid, pinned) => this.setMenuBarSessionPinned(sid, pinned),
      setNowGroupBy: (mode) => this.clientBridge.applyCommand({ action: "setNowGroupBy", mode }),
      isLocalTrackingEnabled: () => this.isLocalTrackingEnabled(),
      setLocalTrackingEnabled: (enabled) => this.setLocalTrackingEnabled(enabled),
      openSession: (agent, sid, app, session) => this.openSession(agent, sid, app, session),
      resolveMirrorLine: (rawLine, sourcePath) => this.resolveMirrorLine(rawLine, sourcePath),
      updateMirrorBlock: (mirrorRef, mutateLine) => this.updateMirrorBlock(mirrorRef, mutateLine),
      contextCore: this.contextCore,
      clientBridge: this.clientBridge,
    });
    if (this.app.workspace.on) {
      this.registerEvent(this.app.workspace.on("nautilus-spiral:day-cutoff-changed", () => this.scanNow(false)));
      this.registerEvent(this.app.workspace.on("shared:journal-policy-changed", (payload) => {
        if (payload && payload.from !== "agent-deck" && payload.policy) {
          this.applySharedJournalPolicy(payload.policy, { from: payload.from });
        }
      }));
    }

    this.registerView(VIEW_TYPE, (leaf) => new AgentDeckView(leaf, this));
    this.registerView(MEMORY_BOARD_TYPE, (leaf) => new MemoryBoardView(leaf, this));
    this.registerView(MEMORY_GRAPH_TYPE, (leaf) => new MemoryGraphView(leaf, this));
    this.registerView(REPLY_INBOX_TYPE, (leaf) => new ReplyInboxView(leaf, this));
    this.addRibbonIcon("message-square-dot", t("回复信箱"), () => this.openReplyInbox({ focus: true }));
    this.registerView(DASHBOARD_TYPE, (leaf) => new DashboardView(leaf, this));
    this.settingTab = new AgentDeckSettingsTab(this.app, this);
    this.addSettingTab(this.settingTab);
    this.registerEditorExtension([...(createEditorExtension(this) || []), keywordMarksExtension(this), keywordIconsExtension(this), recordIconsExtension(this)]);
    registerTaskAgentSuggest(this);
    registerTaskStatusMenu(this);
    registerPluginMenus(this);
    this.registerMarkdownPostProcessor((el, ctx) => {
      const child = new MarkdownRenderChild(el);
      const cleanupRecords = renderAIRecords(el, this, ctx);
      const cleanupBoards = renderTaskBoards(el, this, ctx);
      child.onunload = () => {
        cleanupRecords?.();
        cleanupBoards?.();
      };
      ctx.addChild(child);
    });

    // 关键词配色与完成态文字：TODOseq 不在管的时候由这边渲染（编辑器和阅读视图一致）
    this.registerMarkdownPostProcessor(keywordPostProcessor(this));
    // AI 日志轮次圆圈数字 icon 与 Agent 官方桌面小图标（放在 keywordPostProcessor 之后，保留 🤖 供完成态判定）
    this.registerMarkdownPostProcessor(recordIconsPostProcessor(this));

    this.setupRibbon();
    registerPluginCommands(this);
    registerPluginProtocol(this);

    // Register immediately; disk history must not delay Obsidian's layout restore.
    this._usageReady = new Promise((resolve) => this.app.workspace.onLayoutReady(resolve)).then(async () => {
      if (this._unloaded) return;
      await this.store.load(this.usageFile);
      if (this._unloaded) return;
      if (this.isLocalTrackingEnabled()) {
        let loaded = this.localStateDb?.isOpen?.() ? loadUsageCacheSqlite(this.usage, this.localStateDb) : false;
        if (!loaded) {
          loaded = await this.usage.loadCache(this.usageCacheFile);
          if (loaded && !this._unloaded && this.localStateDb?.isOpen?.()) {
            saveUsageCacheSqlite(this.usage, this.localStateDb);
          }
        }
        if (this._unloaded) return;
        if (this.store.summary !== SUMMARY_VERSION) this.store.rebuild(this.usage);
      }
      this.refreshUI();
    });
    this.app.workspace.onLayoutReady(async () => {
      await this._usageReady;
      if (this._unloaded) return;
      integrateRecordFolding(this);
      if (this.settings.openDashboardOnStartup) this.activateView();
      else { try { this.openPanelOnce(); } catch (e) { console.error("[agent-deck] panel", e); } }
      if (this.isLocalTrackingEnabled() && this.settings.showMenuBar !== false) this.menubar.start().catch((e) => console.error("[agent-deck] menubar", e));
      if (process.platform === "darwin" && !isDesktopHost(this.app) && this.settings.menuBarHideNautilus !== false) this.defer(() => this.hideNautilusAgentBar().catch(() => {}), 2500);
      this.scheduleScan();
      this.startStewardWatch();
      this.refreshAgentWatchers();
      this.watchMemoryFolder();
      this.refreshStagedQueue().catch(() => {});
      if (this.app?.vault?.on) {
        for (const ev of ["modify", "create", "delete"]) {
          this.registerEvent(this.app.vault.on(ev, (f) => noteDelegation.scheduleStagedQueueRefresh(this, f)));
        }
      }
      if (this.app?.workspace?.on) {
        this.registerEvent(this.app.workspace.on("active-leaf-change", () => noteDelegation.scheduleStagedQueueRefresh(this)));
      }
      this.registerInterval(window.setInterval(() => safeRun("autoLog:tick", () => { if (this.isLocalTrackingEnabled()) return this.autoLog.tick(); }, { breaker: this._faultBreakers?.autoLog }), 60 * 1000));
      this.registerInterval(window.setInterval(() => safeRun("dream:tick", () => this.dreaming.tick(), { breaker: this._faultBreakers?.dreaming }), 60 * 1000));
      this.registerInterval(window.setInterval(() => safeRun("externalState:poll", () => this.pollExternalState(), { breaker: this._faultBreakers?.externalState }), 10 * 1000));
      this.defer(() => this.scanNow(false), 1200);
      if (this.isLocalTrackingEnabled() && this.settings.importNautilus !== false && !this.store.imported?.nautilus) {
        this.defer(() => this.importNautilus(false).catch(() => {}), 3500);
      }
      this.defer(() => this.recoverJobs(), 4000);
      this.getJournalPolicy();
      this.defer(() => this.maybeOpenWelcomeShowcase().catch((e) => console.error("[agent-deck] showcase", e)), 600);
      if (!hostManagesPluginUpdates(this.app)) {
        this.defer(() => this.checkForUpdates({ manual: false }).catch(() => {}), 12000);
        this.registerInterval(window.setInterval(
          () => safeRun("updateCheck:poll", () => this.checkForUpdates({ manual: false }).catch(() => {})),
          UPDATE_CHECK_POLL_MS,
        ));
      }
    });
  }

  onunload() {
    this._unloaded = true;
    clearTimeout(this._stagedTimer);
    this._dragCleanup?.();
    this._offMemoryContext?.();
    this.conversationModal?.close();
    this._cursorPromptNotice?.hide();
    this._cursorPromptNotice = null;
    this._traePromptNotice?.hide();
    this._traePromptNotice = null;
    for (const alert of this.attentionAlerts?.values() || []) { alert.notice?.hide(); alert.system?.close(); }
    this.settingTab?.hide();
    if (this.journalSync) this.journalSync._stopped = true;
    if (this.isLocalTrackingEnabled() && this.store) { clearTimeout(this.store.saveTimer); if (this.store.dirty || this.store.saving) this.store.saveSync(); }
    else if (this.store) clearTimeout(this.store.saveTimer);
    if (this.isLocalTrackingEnabled() && this.usage && (this.usage.dirty || this.usage.saving)) {
      if (this.localStateDb?.isOpen?.()) saveUsageCacheSqlite(this.usage, this.localStateDb);
      else this.usage.saveCacheSync(this.usageCacheFile);
    }
    if (this.localStateDb?.isOpen?.()) {
      try { scanCoord.saveRuntimeState(this); } catch { /* ignore */ }
      this.localStateDb.close();
    }
    this._timers?.dispose?.();
    clearInterval(this._scanTimer);
    clearTimeout(this._refreshTimer);
    this._scanTimer = null;
    this._refreshTimer = null;
    this.closeAllAgentWatchers();
    this.scanWorker?.dispose?.();
    this.menubar?.stop();
    this.clientBridge?.dispose?.();
    for (const runner of this.delegator?.runners?.values?.() || []) {
      try { if (runner.constructor && ["AcpRunner", "CodexDesktopRunner", "QoderRunner", "T3CodeRunner"].includes(runner.constructor.name)) runner.cancel(); } catch { /* already gone */ }
    }
    // 面板不在这里 detach：固定在侧栏的位置要留着，重载 / 更新插件后原地回来
    try { this.ribbonEl?.remove(); } catch { /* gone */ }
  }

  defer(callback, delay) {
    const timer = setTimeout(() => { if (!this._unloaded) callback(); }, delay);
    this.register(() => clearTimeout(timer));
  }

  // ---------- setup / UI / locales / diagnostics ----------
  setupRibbon() { return pluginDiag.setupRibbon(this); }
  applyUiSettings() { return pluginDiag.applyUiSettings(this); }
  openPanelOnce() { return pluginDiag.openPanelOnce(this); }
  maybeOpenWelcomeShowcase() { return pluginDiag.maybeOpenWelcomeShowcase(this); }
  openWelcomeShowcase(opts) { return pluginDiag.openWelcomeShowcase(this, opts); }
  activateView() { return pluginDiag.activateView(this); }
  setExperimentalDashboard(enabled) { return pluginDiag.setExperimentalDashboard(this, enabled); }
  activateDashboard() { return pluginDiag.activateDashboard(this); }
  openSettings(tab) { return pluginDiag.openSettings(this, tab); }
  customLocaleDirs() { return pluginDiag.customLocaleDirs(this); }
  reloadLocales() { return pluginDiag.reloadLocales(this); }
  setUiLanguage(lang) { return pluginDiag.setUiLanguage(this, lang); }
  exportLocaleTemplateFile() { return pluginDiag.exportLocaleTemplateFile(this); }
  refreshEditorsNow() { return pluginDiag.refreshEditorsNow(this); }
  refreshUI() { return pluginDiag.refreshUI(this); }
  checkAttention() { return pluginDiag.checkAttention(this); }
  notice(msg, ms) { return pluginDiag.notice(this, msg, ms); }
  confirmApiCall(opts) { return pluginDiag.confirmApiCall(this, opts); }
  systemConfirm(message, allowLabel, seconds) { return pluginDiag.systemConfirm(message, allowLabel, seconds); }
  openExternal(url) { return pluginDiag.openExternal(this, url); }
  checkForUpdates(opts) { return pluginDiag.checkForUpdates(this, opts); }
  promptUpdate(info) { return pluginDiag.promptUpdate(this, info); }
  readNote(notePath) { return pluginDiag.readNote(this, notePath); }
  writeNote(notePath, text) { return pluginDiag.writeNote(this, notePath, text); }
  syncCustomAcpAgents() { return pluginDiag.syncCustomAcpAgents(this); }
  syncCustomTrackingAgents() { return pluginDiag.syncCustomTrackingAgents(this); }
  checkBinary(kind) { return pluginDiag.checkBinary(this, kind); }
  openTerminalAt(cwd, cmd) { return pluginDiag.openTerminalAt(this, cwd, cmd); }
  openPluginDir() { return pluginDiag.openPluginDir(this); }
  canAutoApproveToolCall(toolCall, runner) { return pluginDiag.canAutoApproveToolCall(this, toolCall, runner); }
  exportDiagnostics() { return pluginDiag.exportDiagnostics(this); }
  runSecurityAuditReport(opts) { return pluginDiag.runSecurityAuditReport(this, opts); }

  // ---------- scan & local tracking ----------
  isLocalTrackingEnabled() { return this._localTrackingEnabled !== false; }
  setLocalTrackingEnabled(enabled) { return scanCoord.setLocalTrackingEnabled(this, enabled); }
  scheduleScan() { return scanCoord.scheduleScan(this); }
  _closeAgentWatcher(key) { return watchers.closeAgentWatcher(this, key); }
  _watchAgentDir(key, dir, agent) { return watchers.watchAgentDir(this, key, dir, agent); }
  watchCursorEvents() { return watchers.watchCursorEvents(this); }
  closeCursorWatcher() { return watchers.closeCursorWatcher(this); }
  watchTraeEvents() { return watchers.watchTraeEvents(this); }
  closeTraeWatcher() { return watchers.closeTraeWatcher(this); }
  watchGrokBotPersistence() { return watchers.watchGrokBotPersistence(this); }
  closeGrokBotWatcher() { return watchers.closeGrokBotWatcher(this); }
  watchMuseCache() { return watchers.watchMuseCache(this); }
  closeMuseWatcher() { return watchers.closeMuseWatcher(this); }
  refreshAgentWatchers(opts) { return watchers.refreshAgentWatchers(this, opts); }
  closeAllAgentWatchers() { return watchers.closeAllAgentWatchers(this); }
  traeHooksStatus() { return traeHooksStatus(); }
  installTraeHooks() { return watchers.installTraeHooks(this); }
  uninstallTraeHooks() { return watchers.uninstallTraeHooks(this); }
  isTraeRunning() { return isTraeRunning(); }
  maybePromptTraeHooks(env) { return watchers.maybePromptTraeHooks(this, env); }
  cursorHooksStatus() { return cursorHooksStatus(); }
  installCursorHooks() { return watchers.installCursorHooks(this); }
  uninstallCursorHooks() { return watchers.uninstallCursorHooks(this); }
  isCursorRunning() { return isCursorRunning(); }
  maybePromptCursorHooks(env) { return watchers.maybePromptCursorHooks(this, env); }
  initializePrimaryAgents(opts) { return scanCoord.initializePrimaryAgents(this, opts); }
  scanNow(force, opts) { return scanCoord.scanNow(this, force, opts); }
  rebuildUsage() { return scanCoord.rebuildUsage(this); }
  rescanAndLog() { return scanCoord.rescanAndLog(this); }
  importNautilus(manual) { return scanCoord.importNautilus(this, manual); }
  recoverJobs() { return scanCoord.recoverJobs(this); }
  cleanJobs() { return scanCoord.cleanJobs(this); }

  // ---------- settings / models / agents ----------
  spiralJournalCutoff() { return scanCoord.spiralJournalCutoff(this); }
  syncJournalCutoff() { return scanCoord.syncJournalCutoff(this); }
  setStandaloneDayCutoff(value) { return scanCoord.setStandaloneDayCutoff(this, value); }
  notifySpiral() { return scanCoord.notifySpiral(this); }
  saveSettings() { return scanCoord.savePluginSettings(this); }
  saveRuntimeState(keys) { return scanCoord.saveRuntimeState(this, keys); }
  saveJobs() { return scanCoord.savePluginJobs(this); }
  allModels(custom) { return scanCoord.allModels(this, custom); }
  modelsFor(agent) { return scanCoord.modelsFor(this, agent); }
  modelById(id) { return scanCoord.modelById(this, id); }
  modelEnabled(id) { return scanCoord.modelEnabled(this, id); }
  modelLabel(id) { return scanCoord.modelLabel(this, id); }
  primaryAgents() { return scanCoord.primaryAgents(this); }
  isPrimary(agent) { return scanCoord.isPrimary(this, agent); }
  agentEnabled(agent) { return scanCoord.agentEnabled(this, agent); }
  agentCatalog() { return scanCoord.agentCatalog(); }
  spiralUsageSnapshot(format) { return scanCoord.spiralUsageSnapshot(this, format); }
  defaultTarget() { return scanCoord.defaultTarget(this); }
  detectedHarnesses(opts) { return scanCoord.detectedHarnesses(this, opts); }
  redetectHarnesses(opts) { return scanCoord.redetectHarnesses(this, opts); }
  defaultModel(agent) { return scanCoord.defaultModel(this, agent); }
  togglePrimary(agent) { return scanCoord.togglePrimary(this, agent); }
  setAgentEnabled(agent, on) { return scanCoord.setAgentEnabled(this, agent, on); }

  // ---------- external state & sessions ----------
  extStateSig(perm, queue) { return scanCoord.extStateSig(perm, queue); }
  refreshExternalState() { return scanCoord.refreshExternalState(this); }
  pollExternalState() { return scanCoord.pollExternalState(this); }
  applyExternalState(session, now) { return scanCoord.applyExternalState(this, session, now); }
  lineProgressInfo(text, lines, lineIndex, session, job) { return scanCoord.lineProgressInfo(this, text, lines, lineIndex, session, job); }
  liveSessions(opts) { return scanCoord.liveSessions(this, opts); }
  recentSessions(opts) { return scanCoord.recentSessions(this, opts); }

  // ---------- memory / tasks / workbench ----------
  migrateMemoryToFiles() { return memCmds.migrateMemoryToFiles(this); }
  auditMemory() { return memCmds.auditMemory(this); }
  reanchorMemory() { return memCmds.reanchorMemory(this); }
  consolidateMemories() { return memCmds.consolidateMemories(this); }
  backfillMemoryOkf(opts) { return memCmds.backfillMemoryOkf(this, opts); }
  applyMemoryGraphPreset(preset) { return memCmds.applyMemoryGraphPreset(this, preset); }
  archiveDeprecatedMemories() { return memCmds.archiveDeprecatedMemories(this); }
  restoreCurrentArchivedMemory() { return memCmds.restoreCurrentArchivedMemory(this); }
  polishMemoryShortTitles() { return memCmds.polishMemoryShortTitles(this); }
  resolveMcpPaths() { return memCmds.resolveMcpPaths(this); }
  copyMcpConfig(format, opts) { return memCmds.copyMcpConfig(this, format, opts); }
  anchorSourceLines() { return memCmds.anchorSourceLines(this); }
  backlinkSourceLines() { return memCmds.backlinkSourceLines(this); }
  planTask() { return memCmds.planTask(this); }
  toggleBoardFile() { return memCmds.toggleBoardFile(this); }
  openMemoryBase() { return memCmds.openMemoryBase(this); }
  openMemoryRules() { return memCmds.openMemoryRules(this); }
  openMemoryProfile() { return memCmds.openMemoryProfile(this); }
  openMemoryBoard() { return memCmds.openMemoryBoard(this); }
  openMemoryGraph(opts) { return memCmds.openMemoryGraph(this, opts); }
  refreshMemoryBoards() { return memCmds.refreshMemoryBoards(this); }
  openMemoryCreate(onCreated) { return memCmds.openMemoryCreate(this, onCreated); }
  deleteMemoryFile(filePath) { return memCmds.deleteMemoryFile(this, filePath); }
  deleteCurrentMemory() { return memCmds.deleteCurrentMemory(this); }
  watchMemoryFolder() { return memCmds.watchMemoryFolder(this); }
  openMemoryImport(initialDocs, opts) { return memCmds.openMemoryImport(this, initialDocs, opts); }
  importVaultTargetToMemory(target) { return memCmds.importVaultTargetToMemory(this, target); }
  refreshWorkbenchNote() { return memCmds.refreshWorkbenchNote(this); }
  archivePayloads(opts) { return memCmds.archivePayloads(this, opts); }
  listEditedPayloads() { return memCmds.listEditedPayloads(this); }
  makeDispatchDraft() { return memCmds.makeDispatchDraft(this); }
  refreshSkillCards() { return memCmds.refreshSkillCards(this); }
  confirmUserLogMemories(entries) { return memCmds.confirmUserLogMemories(this, entries); }
  reviewMemories(opts) { return memCmds.reviewMemories(this, opts); }
  openGlossaryCorrection(project) { return memCmds.openGlossaryCorrection(this, project); }
  markMemory(state) { return memCmds.markMemory(this, state); }

  writeWorkbenchTasks(opts) { return waveCmds.writeWorkbenchTasks(this, opts); }
  dispatchWorkbenchTasks(opts) { return waveCmds.dispatchWorkbenchTasks(this, opts); }
  dispatchBoardGroup(pathStr, parentLine, opts) { return waveCmds.dispatchBoardGroup(this, pathStr, parentLine, opts); }
  onWorkbenchJobSettled(job) { return waveCmds.onWorkbenchJobSettled(this, job); }
  syncWorkbenchWaves() { return waveCmds.syncWorkbenchWaves(this); }
  completeWaveWithoutSteward(wave) { return waveCmds.completeWaveWithoutSteward(this, wave); }
  advanceWaveToNextStage(waveId, opts) { return waveCmds.advanceWaveToNextStage(this, waveId, opts); }
  startStewardWatch() { return waveCmds.startStewardWatch(this); }
  stewardWatchTick() { return waveCmds.stewardWatchTick(this); }
  writeStewardStuckLine(wave, finding) { return waveCmds.writeStewardStuckLine(this, wave, finding); }
  launchStewardForWave(waveId, opts) { return waveCmds.launchStewardForWave(this, waveId, opts); }
  finalizeStewardWave(wave, stewardJob) { return waveCmds.finalizeStewardWave(this, wave, stewardJob); }
  runStewardWaveNow(waveId) { return this.launchStewardForWave(waveId, { force: true }); }
  retryStewardWave(waveId, opts) { return waveCmds.retryStewardWave(this, waveId, opts); }
  cancelWorkbenchWave(waveId) { return waveCmds.cancelWorkbenchWave(this, waveId); }
  retryFailedWaveWorkers(waveId) { return waveCmds.retryFailedWaveWorkers(this, waveId); }
  dismissWorkbenchWave(waveId) { return waveCmds.dismissWorkbenchWave(this, waveId); }

  // ---------- note sessions & mirrors ----------
  openConversation(session) { return noteSessions.openConversation(this, session); }
  refreshDshModels() { return noteSessions.refreshDshModels(this); }
  refreshAcpModels(agent) { return noteSessions.refreshAcpModels(this, agent); }
  conversationForEditor(editor, view) { return noteSessions.conversationForEditor(this, editor, view); }
  requestAcpPermission(info, runner) { return noteSessions.requestAcpPermission(this, info, runner); }
  openSession(agent, sid, app, session) { return noteSessions.openSession(this, agent, sid, app, session); }
  openSessionBySid(sid, agent) { return noteSessions.openSessionBySid(this, sid, agent); }
  nautilusOwnsLine(text, session, requireTokens) { return noteSessions.nautilusOwnsLine(this, text, session, requireTokens); }
  redundantSessionLink(group, lines) { return noteSessions.redundantSessionLink(this, group, lines); }
  openJob(jobId, sid) { return noteSessions.openJob(this, jobId, sid); }
  sessionProgressText(session, job) { return noteSessions.sessionProgressText(this, session, job); }
  jobProgress(job, session) { return noteSessions.jobProgress(this, job, session); }
  pillTitle(info) { return noteSessions.pillTitle(this, info); }
  lineMap(notePath, doc) { return noteSessions.lineMap(this, notePath, doc); }
  jobAtLine(notePath, line, text) { return noteSessions.jobAtLine(this, notePath, line, text); }
  viewForPath(notePath) { return noteSessions.viewForPath(this, notePath); }
  sourceViewForPath(notePath) { return noteSessions.sourceViewForPath(this, notePath); }
  sessionsAtTask(notePath, line, lines) { return noteSessions.sessionsAtTask(this, notePath, line, lines); }
  openClientSession(session) { return noteSessions.openClientSession(this, session); }
  primeMirrorCache(refs, sourcePath) { return noteSessions.primeMirrorCache(this, refs, sourcePath); }
  openMirrorSource(targetPath, line) { return noteSessions.openMirrorSource(this, targetPath, line); }
  resolveMirrorLine(rawLine, sourcePath) { return noteSessions.resolveMirrorLine(this, rawLine, sourcePath); }
  updateMirrorBlock(mirrorRef, mutateLine) { return noteSessions.updateMirrorBlock(this, mirrorRef, mutateLine); }
  projectFolderSuggestions(limit) { return noteSessions.projectFolderSuggestions(this, limit); }
  openProjectFolder(dirPath) { return noteSessions.openProjectFolder(this, dirPath); }

  // ---------- note delegation & editor actions ----------
  markBound(sid, blockId, key, extra) { return noteDelegation.markBound(this, sid, blockId, key, extra); }
  toggleRecordPin(notePath, lineIndex, opts) { return noteDelegation.toggleRecordPin(this, notePath, lineIndex, opts); }
  parentTimelineLine(lines, line) { return noteDelegation.parentTimelineLine(lines, line); }
  recordSessionAt(lines, parentLine) { return noteDelegation.recordSessionAt(this, lines, parentLine); }
  copyRecordLine(line, mode) { return noteDelegation.copyRecordLine(this, line, mode); }
  deleteRecordBlock(editor, line) { return noteDelegation.deleteRecordBlock(this, editor, line); }
  taskBlockId(seed, agent, title) { return noteDelegation.taskBlockId(this, seed, agent, title); }
  bindSessionAt(cm, line, data, opts) { return noteDelegation.bindSessionAt(this, cm, line, data, opts); }
  mergeTaskLines(cmOrView, srcLine, dstLine, srcLineText) { return noteDelegation.mergeTaskLines(this, cmOrView, srcLine, dstLine, srcLineText); }
  nestTaskLines(cmOrView, srcLine, dstLine, srcLineText) { return noteDelegation.nestTaskLines(this, cmOrView, srcLine, dstLine, srcLineText); }
  openMergeTaskForEditor(editor, view, event) { return noteDelegation.openMergeTaskForEditor(this, editor, view, event); }
  noteDragItem(src) { return noteDelegation.noteDragItem(this, src); }
  acceptsItemDrag(e) { return noteDelegation.acceptsItemDrag(this, e); }
  readItemDrag(e) { return noteDelegation.readItemDrag(this, e); }
  delegateTarget(item, opts) { return noteDelegation.delegateTarget(this, item, opts); }
  delegateDrop(agent, item, fromEl, opts) { return noteDelegation.delegateDrop(this, agent, item, fromEl, opts); }
  gripSend(item) { return noteDelegation.gripSend(this, item); }
  canContinueSession(session, opts) { return noteDelegation.canContinueSession(this, session, opts); }
  dispatchToTeleagent(notePath, line, lines) { return noteDelegation.dispatchToTeleagent(this, notePath, line, lines); }
  taskActions(notePath, line, event) { return noteDelegation.taskActions(this, notePath, line, event); }
  setRecordViewIcon(el, viewMode) { return noteDelegation.setRecordViewIcon(el, viewMode); }
  populateRecordExportMenu(sub, opts) { return noteDelegation.populateRecordExportMenu(this, sub, opts); }
  openRecordViewMenu(event, opts) { return noteDelegation.openRecordViewMenu(this, event, opts); }
  openRecordLink(href, sourcePath) { return noteDelegation.openRecordLink(this, href, sourcePath); }
  gripPick(item, e) { return noteDelegation.gripPick(this, item, e); }
  bindItemToSession(item, data, opts) { return noteDelegation.bindItemToSession(this, item, data, opts); }
  flyFromAgent(job) { return noteDelegation.flyFromAgent(this, job); }
  openAgentApp(agent) { return noteDelegation.openAgentApp(this, agent); }
  delegateAtLine(notePath, line, extraOpts) { return noteDelegation.delegateAtLine(this, notePath, line, extraOpts); }
  openDelegateModal(notePath, line) { return noteDelegation.openDelegateModal(this, notePath, line); }
  recordRowMenu(event, opts) { return noteDelegation.recordRowMenu(this, event, opts); }
  delegateModelLabel(id) { return noteDelegation.delegateModelLabel(this, id); }
  addDelegateMenuItems(menu, notePath, line, addItem) { return noteDelegation.addDelegateMenuItems(this, menu, notePath, line, addItem); }
  recordMenuModels() { return noteDelegation.recordMenuModels(this); }
  delegateViewRow(notePath, line, agent, model) { return noteDelegation.delegateViewRow(this, notePath, line, agent, model); }
  getStagedQueueItems() { return noteDelegation.getStagedQueueItems(this); }
  refreshStagedQueue(opts) { return noteDelegation.refreshStagedQueue(this, opts); }
  markTaskAsTodo4Ai(notePath, line) { return noteDelegation.markTaskAsTodo4Ai(this, notePath, line); }
  stageActiveEditorTask() { return noteDelegation.stageActiveEditorTask(this); }
  dispatchStagedItem(item, opts) { return noteDelegation.dispatchStagedItem(this, item, opts); }
  dispatchNextStaged() { return noteDelegation.dispatchNextStaged(this); }
  openBatchStagedModal(items) { return noteDelegation.openBatchStagedModal(this, items); }
  setSessionAmbient(s, ambient) { return noteDelegation.setSessionAmbient(this, s, ambient); }
  openQuickCaptureModal() { return noteDelegation.openQuickCaptureModal(this); }
  captureToTodayJournal(content, opts) { return noteDelegation.captureToTodayJournal(this, content, opts); }

  // ---------- reply protocol ----------
  threadAt(lines, line) { return replyActions.threadAt(lines, line); }
  insertReplySlot(editor) { return replyActions.insertReplySlot(this, editor); }
  replyToQuestion(notePath, editor, opts) { return replyActions.replyToQuestion(this, notePath, editor, opts); }
  anchorThread(notePath, editor) { return replyActions.anchorThread(this, notePath, editor); }
  openReplyInbox(opts) { return replyActions.openReplyInbox(this, opts); }
  refreshReplyInbox() { return replyActions.refreshReplyInbox(this); }
  openReplySource(item) { return replyActions.openReplySource(this, item); }
  submitInboxReply(item, answer, opts) { return replyActions.submitInboxReply(this, item, answer, opts); }
  copyQuestionRef(notePath, thread) { return replyActions.copyQuestionRef(this, notePath, thread); }
  applyReply(notePath, atLine, opts) { return replyActions.applyReply(this, notePath, atLine, opts); }
  continueAfterReply(notePath, atLine, answer) { return replyActions.continueAfterReply(this, notePath, atLine, answer); }
  submitWrittenReply(notePath, editor, opts) { return replyActions.submitWrittenReply(this, notePath, editor, opts); }
  workspaceLabelFor(session) { return replyActions.workspaceLabelFor(this, session); }
  openFollowUp(session, opts) { return replyActions.openFollowUp(this, session, opts); }

  // ---------- journal & outline actions ----------
  journalTarget() { return journalActions.journalTarget(this); }
  journalPlan(file, base) { return journalActions.journalPlan(this, file, base); }
  writeJournal(file, base, next) { return journalActions.writeJournal(this, file, base, next); }
  autoHealJournalMarkers(base) { return journalActions.autoHealJournalMarkers(this, base); }
  organizeJournal(file) { return journalActions.organizeJournal(this, file); }
  repairJournalMarkers(file, base, opts) { return journalActions.repairJournalMarkers(this, file, base, opts); }
  logNowWithMarkerGuard(options) { return journalActions.logNowWithMarkerGuard(this, options); }
  brokenJournals() { return journalActions.brokenJournals(this); }
  archiveCompletedJournal() { return journalActions.archiveCompletedJournal(this); }
  markDoneAndArchive(editor, view) { return journalActions.markDoneAndArchive(this, editor, view); }
  archiveJournalTo(file, base, plan, target) { return journalActions.archiveJournalTo(this, file, base, plan, target); }
  jumpRunningProject() { return journalActions.jumpRunningProject(this); }
  openSessionForEditor(editor, view) { return journalActions.openSessionForEditor(this, editor, view); }
  cancelJob(id) { return journalActions.cancelJob(this, id); }
  cancelProjectJobs(projectId, jobIds) { return journalActions.cancelProjectJobs(this, projectId, jobIds); }
  openProjectWorkbench(opts) { return journalActions.openProjectWorkbench(this, opts); }
  toggleTaskBoardAt(editor, view) { return journalActions.toggleTaskBoardAt(this, editor, view); }
  goToAncestor(cmView, top) { return journalActions.goToAncestor(this, cmView, top); }
  groupRows(cmView) { return journalActions.groupRows(this, cmView); }
  openBatchStatusAt(editor) { return journalActions.openBatchStatusAt(this, editor); }
  writeVaultFile(targetPath, content) { return journalActions.writeVaultFile(this, targetPath, content); }
  ensureNoteFile(targetPath, content) { return journalActions.ensureNoteFile(this, targetPath, content); }
  restoreNautilusAgentBar() { return journalActions.restoreNautilusAgentBar(this); }
  hideNautilusAgentBar() { return journalActions.hideNautilusAgentBar(this); }
  getOwnJournalPolicy() { return journalActions.getOwnJournalPolicy(this); }
  getJournalPolicy() { return journalActions.getJournalPolicy(this); }
  applySharedJournalPolicy(policy, opts) { return journalActions.applySharedJournalPolicy(this, policy, opts); }
  updateJournalPolicy(patch) { return journalActions.updateJournalPolicy(this, patch); }
  promptJournalPolicyIfNeeded(opts) { return journalActions.promptJournalPolicyIfNeeded(this, opts); }

  // ---------- macOS menu bar ----------
  menuBarSessionTitle(s) { return menuBarSessionTitleHelper(this, s); }
  setMenuBarSessionPinned(sid, pinned) { return setMenuBarSessionPinnedHelper(this, sid, pinned); }
  buildMenuBarState(opts) { return buildMenuBarStateHelper(this, opts); }
}
