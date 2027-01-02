// Agent Deck — Obsidian plugin entry.
//
// Extracted from Nautilus Spiral's human–agent tracking, then extended with a
// second primary agent, DeepSeek Harness sessions, deeplinks, inline delegation
// and a layered model picker.

import path from "path";
import { Plugin, MarkdownRenderChild, editorInfoField } from "obsidian";
import * as obsidianNs from "obsidian";
import { AGENTS, normalizeLoadedSettings } from "./constants.js";
import { agentDeckHomeDir } from "./infra/platform.js";
import { hostManagesPluginUpdates, isDesktopHost, vaultBasePath, vaultConfigDir } from "./host/host-bridge.js";
import { PLUGIN_API_VERSION, createClientBridge } from "./plugin/client-bridge.js";
import { AgentUsage, UsageStore, SUMMARY_VERSION } from "./tracking/readers.js";
import { contextCore } from "./context-core/index.js";
import { Delegator } from "./delegation/delegation.js";
import { AgentDeckView, VIEW_TYPE } from "./ui/sidebar/view.js";
import { DashboardView, DASHBOARD_TYPE } from "./ui/review/review-view.js";
import { AgentDeckSettingsTab } from "./ui/settings/settings.js";
import { createEditorExtension } from "./ui/editor/editor.js";
import { keywordMarksExtension, keywordIconsExtension, keywordPostProcessor } from "./ui/keyword/keyword-style.js";
import { recordIconsExtension, recordIconsPostProcessor } from "./ui/record-views/record-icons.js";
import { MenuBarBridge } from "./menubar/menubar.js";
import { SessionTitleManager } from "./tracking/session-titles.js";
import { integrateRecordFolding } from "./ui/editor/fold-integration.js";
import { renderAIRecords } from "./ui/record-views/record-display.js";
import { aiRecordGroups } from "./journal/ai-records.js";
import { AutoLog } from "./journal/autolog.js";
import { setJournalApiConsent, setMobileHttpRequest } from "./llm.js";
import { JournalSync } from "./journal/sync.js";
import { JournalOrganizer } from "./journal/organizer.js";
import { AttentionTracker } from "./core/attention.js";
import * as J from "./journal/index.js";
import { mentionOptions, stripTaskMention, mentionSuggestions, taskMention } from "./delegation/task-mentions.js";
import { Dreaming, registerDreamContextResolver } from "./dream/dream.js";
import { MEMORY_BOARD_TYPE, MemoryBoardView } from "./ui/memory/memory-board.js";
import { PROJECT_TASK_BOARD_TYPE, ProjectTaskBoardView, mountProjectTaskBoard } from "./ui/project-board/project-task-board.js";
import { journalSortExtension, renderJournalSortControls } from "./ui/editor/journal-sort-controls.js";
import { MEMORY_GRAPH_TYPE, MemoryGraphView } from "./ui/memory/memory-graph-view.js";
import { applyHarnessDetection, HARNESS_DETECTION_VERSION } from "./delegation/harness-detect.js";
import { registerTaskAgentSuggest } from "./ui/editor/mention-suggest.js";
import { t, preloadActiveLocale, setHostLanguageDetector } from "./i18n.js";
import { UPDATE_CHECK_POLL_MS } from "./core/update-check.js";
import { registerTaskStatusMenu } from "./ui/keyword/task-status.js";
import { ManagedTimers, CircuitBreaker, safeRun } from "./core/runtime-guard.js";
import { ReplyInboxView, REPLY_INBOX_TYPE } from "./ui/reply-inbox/reply-inbox-view.js";
import { renderTaskBoards } from "./ui/fractal-board/fractal-board.js";
import { compactSettledUsage, restoreUsageCacheSqlite, saveUsageCacheSqlite, usageCacheKey, usageCachePath } from "./tracking/usage-cache.js";
import { migrateLegacyRemoteHostIds } from "./remote-ssh/config.js";
import { hygieneProjectRegistry } from "./projects/folders.js";
import { ScanWorkerClient } from "./tracking/scan-worker-client.js";
import { createKernelContext, bindContextFacade } from "./kernel/context.js";
import { registerPluginMenus, registerPluginCommands, registerPluginProtocol } from "./plugin/commands.js";
import { applyExternalSettingsChange } from "./plugin/persistence.js";

setHostLanguageDetector(() => obsidianNs.getLanguage?.() || obsidianNs.moment?.locale?.() || "");

export default class AgentDeckPlugin extends Plugin {
  async onload() {
    this.kernel = createKernelContext(this);
    this.bus = this.kernel.bus;
    const hostTracking = this.app?.localTracking;
    this.isMobile = Boolean(obsidianNs.Platform?.isMobile || obsidianNs.Platform?.isDesktopApp === false || this.app?.isMobile || process.platform === "mobile");
    this._localTrackingEnabled = this.isMobile ? false : (typeof hostTracking?.isEnabled === "function" ? Boolean(hostTracking.isEnabled()) : true);
    if (!this.isMobile && typeof hostTracking?.onChange === "function") {
      this.register(hostTracking.onChange((enabled) => this.setLocalTrackingEnabled(enabled)));
    }
    const data = await this.loadData();
    let { settings, needsSave } = normalizeLoadedSettings(data);
    this.settings = settings;
    if (migrateLegacyRemoteHostIds(this.settings).changed) needsSave = true;
    this.vaultPath = this.isMobile ? "" : vaultBasePath(this.app);
    if (!this.isMobile) {
      this.kernel.tracking.initLocalStateDb(data);
      if (this.kernel.tracking._needsSharedSave) {
        needsSave = true;
        this.kernel.tracking._needsSharedSave = false;
      }
    }
    if (hygieneProjectRegistry(this.settings).changed) needsSave = true;
    this.syncCustomAcpAgents();
    this.syncCustomTrackingAgents();
    this.settings.primaryAgents = (Array.isArray(this.settings.primaryAgents) ? this.settings.primaryAgents : []).filter((x) => AGENTS[x]).slice(0, 3);
    this.jobs = this.settings.jobs;
    this._standaloneDayCutoff = this.settings.dayCutoff;
    this.syncJournalCutoff();
    this._scannedDayCutoff = this.settings.dayCutoff;
    if (this._localTrackingEnabled) {
      if (!this.settings.harnessesDetected) {
        applyHarnessDetection(this.settings, {
          mode: data?.agents ? "migrate" : "initial",
          detection: this.detectedHarnesses(),
        });
        needsSave = true;
      } else if (!(Number(this.settings.harnessesDetected.version) >= HARNESS_DETECTION_VERSION)) {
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
    this.pluginDir = this.vaultPath ? path.join(this.vaultPath, this.manifestDir) : this.manifestDir;
    this.usageFile = this.vaultPath ? path.join(this.pluginDir, "usage.json") : `${this.manifestDir}/usage.json`;
    this.contextCore = contextCore;
    this.reloadLocales();
    await preloadActiveLocale().catch(() => {});

    this.store = new UsageStore(this, this.settings);
    this.usage = new AgentUsage({ cfg: this.settings, settings: this.settings });
    this.scanWorker = this.isMobile ? null : new ScanWorkerClient({ homeDir: agentDeckHomeDir() });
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
    setMobileHttpRequest(obsidianNs.requestUrl);
    this.dreaming = new Dreaming(this);
    // 派发时按任务与任务域挑出相关长期记忆；开关见设置 → Dreaming →「派发时注入相关记忆」。
    this._offMemoryContext = registerDreamContextResolver(this);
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
      getRecentQuestions: (opts) => this.clientBridge.getRecentQuestions(opts),
      getSnapshot: (opts) => this.clientBridge.snapshot(opts),
      mountProjectTaskBoard: (el, opts) => mountProjectTaskBoard(this, el, opts),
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
      this.registerEvent(this.app.workspace.on("nautilus-spiral:day-cutoff-changed", () => this.handleDayCutoffChanged()));
      this.registerEvent(this.app.workspace.on("shared:journal-policy-changed", (payload) => {
        if (payload && payload.from !== "agent-deck" && payload.policy) {
          this.applySharedJournalPolicy(payload.policy, { from: payload.from });
        }
      }));
    }

    this.registerView(VIEW_TYPE, (leaf) => new AgentDeckView(leaf, this));
    this.registerView(MEMORY_BOARD_TYPE, (leaf) => new MemoryBoardView(leaf, this));
    this.registerView(PROJECT_TASK_BOARD_TYPE, (leaf) => new ProjectTaskBoardView(leaf, this));
    this.registerView(MEMORY_GRAPH_TYPE, (leaf) => new MemoryGraphView(leaf, this));
    this.registerView(REPLY_INBOX_TYPE, (leaf) => new ReplyInboxView(leaf, this));
    this._replyInboxRibbonEl = this.addRibbonIcon("message-square-dot", t("回复信箱"), () => this.openReplyInbox({ focus: true }));
    if (this._replyInboxRibbonEl) this._replyInboxRibbonEl.hidden = !(this.settings.replyInbox?.length > 0);
    this.registerView(DASHBOARD_TYPE, (leaf) => new DashboardView(leaf, this));
    this.settingTab = new AgentDeckSettingsTab(this.app, this);
    this.addSettingTab(this.settingTab);
    this.registerEditorExtension([...(createEditorExtension(this) || []), keywordMarksExtension(this), keywordIconsExtension(this), recordIconsExtension(this), journalSortExtension(this)]);
    registerTaskAgentSuggest(this);
    registerTaskStatusMenu(this);
    registerPluginMenus(this);
    this.registerMarkdownPostProcessor((el, ctx) => {
      const child = new MarkdownRenderChild(el);
      const cleanupRecords = renderAIRecords(el, this, ctx);
      const cleanupBoards = renderTaskBoards(el, this, ctx);
      const cleanupSort = renderJournalSortControls(el, this, ctx);
      child.onunload = () => {
        cleanupRecords?.();
        cleanupBoards?.();
        cleanupSort?.();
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
        let loaded = this.localStateDb?.isOpen?.() ? restoreUsageCacheSqlite(this.usage, this.localStateDb, this.store.days) : false;
        if (!loaded) {
          loaded = await this.usage.loadCache(this.usageCacheFile, this.store.days);
          if (loaded && !this._unloaded && this.localStateDb?.isOpen?.()) {
            saveUsageCacheSqlite(this.usage, this.localStateDb);
          }
          if (this._unloaded) return;
          if (loaded && compactSettledUsage(this.usage).changed) this.usage.dirty = true;
          if (this.usage.dirty && !(this.usage.hasPendingInvalidatedDays ? this.usage.hasPendingInvalidatedDays() : this.usage._invalidatedDays?.size) && this.localStateDb?.isOpen?.()) {
            if (saveUsageCacheSqlite(this.usage, this.localStateDb)) this.usage.dirty = false;
          }
        }
        if (loaded && !this._unloaded && this.localStateDb?.isOpen?.()) {
          this.localStateDb.pruneStaleUsageCaches?.({ keepKeys: [usageCacheKey(this.usage)] });
          this.localStateDb.checkpoint?.({ mode: "TRUNCATE", vacuumIfFreedBytes: 16 * 1024 * 1024 });
        }
        if (this.store.summary !== SUMMARY_VERSION) this.store.rebuild(this.usage);
      }
      this.refreshUI();
    });
    this.app.workspace.onLayoutReady(async () => {
      await this._usageReady;
      if (this._unloaded) return;
      if (!this.isMobile) {
        try { this.kernel.memory.installRuntimeMemoryScripts(); }
        catch (error) { console.error("[agent-deck] 安装记忆脚本失败", error); }
      }
      if (this.settings.dataMigration) this.notice(t("数据迁移未完成，请在记录设置中继续迁移到 {dir}", { dir: this.settings.dataMigration.to }), 0);
      integrateRecordFolding(this);
      if (this.settings.openDashboardOnStartup) this.activateView();
      else { try { this.openPanelOnce(); } catch (e) { console.error("[agent-deck] panel", e); } }
      if (!this.isMobile && this.isLocalTrackingEnabled() && this.settings.showMenuBar !== false) this.menubar.start().catch((e) => console.error("[agent-deck] menubar", e));
      if (!this.isMobile && process.platform === "darwin" && !isDesktopHost(this.app) && this.settings.menuBarHideNautilus !== false) this.defer(() => this.hideNautilusAgentBar().catch(() => {}), 2500);
      if (!this.isMobile) {
        this.scheduleScan();
        this.startStewardWatch();
        this.refreshAgentWatchers();
      }
      this.watchMemoryFolder();
      this.refreshStagedQueue().catch(() => {});
      if (this.app?.vault?.on) {
        for (const ev of ["modify", "create", "delete"]) {
          this.registerEvent(this.app.vault.on(ev, (f) => this.kernel.delegation.scheduleStagedQueueRefresh(f)));
        }
      }
      if (this.app?.workspace?.on) {
        this.registerEvent(this.app.workspace.on("active-leaf-change", () => this.kernel.delegation.scheduleStagedQueueRefresh()));
      }
      if (!this.isMobile) {
        this.registerInterval(window.setInterval(() => safeRun("autoLog:tick", () => { if (this.isLocalTrackingEnabled()) return this.autoLog.tick(); }, { breaker: this._faultBreakers?.autoLog }), 60 * 1000));
        this.registerInterval(window.setInterval(() => safeRun("dream:tick", () => this.dreaming.tick(), { breaker: this._faultBreakers?.dreaming }), 60 * 1000));
        this.registerInterval(window.setInterval(() => safeRun("externalState:poll", () => this.pollExternalState(), { breaker: this._faultBreakers?.externalState }), 10 * 1000));
        const checkScheduledTasks = () => safeRun("scheduled-delegation:tick", () => this.kernel.delegation.tickScheduledDelegation());
        this.registerInterval(window.setInterval(checkScheduledTasks, 5000));
        checkScheduledTasks();
        this.defer(() => this.scanNow(false), 1200);
        if (this.isLocalTrackingEnabled() && this.settings.importNautilus !== false && !this.store.imported?.nautilus) {
          this.defer(() => this.importNautilus(false).catch(() => {}), 3500);
        }
        this.defer(() => this.recoverJobs(), 4000);
      }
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

  async onExternalSettingsChange() {
    try {
      await applyExternalSettingsChange(this);
    } catch (e) {
      console.error("[agent-deck] external settings reload", e);
    }
  }

  get usageCacheFile() {
    return this.isMobile ? "" : usageCachePath(this.usage, agentDeckHomeDir());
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
    if (this.isLocalTrackingEnabled() && this.usage && !(this.usage.hasPendingInvalidatedDays ? this.usage.hasPendingInvalidatedDays() : this.usage._invalidatedDays?.size) && (this.usage.dirty || this.usage.saving)) {
      if (this.localStateDb?.isOpen?.()) saveUsageCacheSqlite(this.usage, this.localStateDb);
      else this.usage.saveCacheSync(this.usageCacheFile);
    }
    if (this.localStateDb?.isOpen?.()) {
      try { this.kernel?.tracking.saveRuntimeState(); } catch { /* ignore */ }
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
    this.delegator?.dispose?.();
    // 面板不在这里 detach：固定在侧栏的位置要留着，重载 / 更新插件后原地回来
    try { this.ribbonEl?.remove(); } catch { /* gone */ }
    this.bus?.clear?.();
  }

  defer(callback, delay) {
    const timer = setTimeout(() => { if (!this._unloaded) callback(); }, delay);
    this.register(() => clearTimeout(timer));
  }
}

bindContextFacade(AgentDeckPlugin.prototype);
