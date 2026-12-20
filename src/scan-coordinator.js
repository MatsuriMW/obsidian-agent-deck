// Agent Deck — session scan, UsageStore/localTracking coordination, model/harness state & external state snapshots.

import fs from "fs";
import path from "path";
import { Notice } from "obsidian";
import {
  AGENTS, AGENT_ORDER, MODEL_CATALOG, clamp, dayKey, defaultModelFor, isDelegatedSession, unionSegs,
} from "./constants.js";
import { agentDeckHomeDir, isTestRuntime } from "./platform.js";
import { RUNTIME_STATE_KEYS, openLocalStateDb, vaultStateKey } from "./local-state-db.js";
import { mergeUsageFiles, maybeCompactSettledUsage, maybeSaveUsageCacheSqlite, saveUsageCacheSqlite, usageCacheKey } from "./usage-cache.js";
import { applyScanDelta } from "./scan-worker-client.js";
import { syncBtwFeedToVault } from "./recent-questions.js";
import { listRemoteHosts, remoteHostSourceSignature } from "./remote-ssh-config.js";
import { AgentUsage, collectRemoteHostDays, SUMMARY_VERSION } from "./readers.js";
import { recommendPrimaryAgents, settingsAgentOrder } from "./ui/settings/agents.js";
import { syncModelGroups } from "./model-groups.js";
import { detectInstalledHarnesses, applyHarnessDetection, pickDefaultDelegateTarget } from "./harness-detect.js";
import { scanAgentWait, scanLimitQueue, resolveExternalState, buildLineProgressInfo } from "./external-state.js";
import { safeRun } from "./runtime-guard.js";
import { refreshAgentWatchers, closeAllAgentWatchers } from "./agent-watchers.js";
import { readSpiralDayCutoff, resolveEffectiveDayCutoff } from "./spiral-compat.js";
import { vaultConfigDir } from "./host-bridge.js";
import { t } from "./i18n.js";
import { KERNEL_EVENTS } from "./kernel/event-bus.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import * as J from "./journal.js";
import { ensureHistoryScopes, withHistoryAtLeast } from "./history-scope.js";
import { resolveSessionDisplayTitle } from "./session-title-core.js";

const fsp = fs.promises;

export function setLocalTrackingEnabled(plugin, enabled) {
  if (resolveKernelContext(plugin).host.isMobile) {
    resolveKernelContext(plugin).tracking._localTrackingEnabled = false;
    return false;
  }
  const next = Boolean(enabled);
  const prev = resolveKernelContext(plugin).tracking.isLocalTrackingEnabled();
  resolveKernelContext(plugin).tracking._localTrackingEnabled = next;
  if (prev === next) return next;
  if (!next) {
    resolveKernelContext(plugin).tracking._timers?.clear?.(resolveKernelContext(plugin).tracking._scanTimer);
    clearInterval(resolveKernelContext(plugin).tracking._scanTimer);
    resolveKernelContext(plugin).tracking._scanTimer = null;
    resolveKernelContext(plugin).tracking._visCleanup?.();
    resolveKernelContext(plugin).tracking._visCleanup = null;
    closeAllAgentWatchers(plugin);
    resolveKernelContext(plugin).ui.menubar?.stop?.();
    if (resolveKernelContext(plugin).tracking.usage) {
      resolveKernelContext(plugin).tracking.usage.files?.clear?.();
      resolveKernelContext(plugin).tracking.usage.meta?.clear?.();
      resolveKernelContext(plugin).tracking.usage.titles?.clear?.();
      resolveKernelContext(plugin).tracking.usage.remoteHostStatus?.clear?.();
      resolveKernelContext(plugin).tracking.usage.dirty = false;
    }
    resolveKernelContext(plugin).tracking.extState = { perm: new Map(), queue: new Map(), sig: "" };
    if (resolveKernelContext(plugin).tracking.store && typeof resolveKernelContext(plugin).tracking.store === "object") {
      clearTimeout(resolveKernelContext(plugin).tracking.store.saveTimer);
      resolveKernelContext(plugin).tracking.store._saveEpoch = (resolveKernelContext(plugin).tracking.store._saveEpoch || 0) + 1;
      resolveKernelContext(plugin).tracking.store.dirty = false;
      resolveKernelContext(plugin).tracking.store.days = {};
    }
    resolveKernelContext(plugin).ui.refreshUI();
    return next;
  }
  if (!resolveKernelContext(plugin).host._unloaded) {
    Promise.all([
      resolveKernelContext(plugin).tracking.store && resolveKernelContext(plugin).tracking.usageFile && typeof resolveKernelContext(plugin).tracking.store.load === "function" ? resolveKernelContext(plugin).tracking.store.load(resolveKernelContext(plugin).tracking.usageFile).catch(() => {}) : Promise.resolve(),
      resolveKernelContext(plugin).tracking.usage && resolveKernelContext(plugin).tracking.usageCacheFile ? Promise.resolve(resolveKernelContext(plugin).tracking.usage.loadCache?.(resolveKernelContext(plugin).tracking.usageCacheFile)).catch(() => false) : Promise.resolve(false),
    ])
      .then(() => {
        if (resolveKernelContext(plugin).host._unloaded || !resolveKernelContext(plugin).tracking.isLocalTrackingEnabled()) return;
        refreshAgentWatchers(plugin);
        resolveKernelContext(plugin).tracking.scheduleScan();
        if (resolveKernelContext(plugin).host.settings?.showMenuBar !== false) resolveKernelContext(plugin).ui.menubar?.start?.().catch(() => {});
        return resolveKernelContext(plugin).tracking.scanNow(false);
      })
      .catch(() => {});
  }
  resolveKernelContext(plugin).ui.refreshUI();
  return next;
}

export function scheduleScan(plugin) {
  const ctx = resolveKernelContext(plugin);
  ctx.tracking._timers?.clear?.(ctx.tracking._scanTimer);
  clearInterval(ctx.tracking._scanTimer);
  ctx.tracking._scanTimer = null;
  ctx.tracking._visCleanup?.();
  ctx.tracking._visCleanup = null;
  if (ctx.tracking.isLocalTrackingEnabled?.() === false) return;
  const sec = clamp(Number(ctx.host.settings.pollSeconds) || 30, 5, 300);
  const intervalMs = sec * 1000;
  const run = () => {
    if (
      typeof document !== "undefined"
      && document.hidden === true
      && !ctx.ui?._hadRunningSessionOrJob
      && Date.now() - (ctx.tracking.usage?.lastScan || 0) < 5 * 60 * 1000
    ) {
      return;
    }
    return safeRun("scan:periodic", () => ctx.tracking.scanNow(false));
  };
  ctx.tracking._scanTimer = typeof ctx.tracking._timers?.setInterval === "function"
    ? ctx.tracking._timers.setInterval(run, intervalMs)
    : setInterval(run, intervalMs);
  if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
    const onVis = () => {
      if (document.hidden || ctx.host._unloaded || ctx.tracking.isLocalTrackingEnabled?.() === false) return;
      if (Date.now() - (ctx.tracking.usage?.lastScan || 0) >= intervalMs) {
        safeRun("scan:visibility", () => ctx.tracking.scanNow(false));
      }
    };
    document.addEventListener("visibilitychange", onVis);
    const off = () => document.removeEventListener?.("visibilitychange", onVis);
    ctx.tracking._visCleanup = off;
    ctx.host.register?.(off);
  }
}

function primaryCandidates(plugin, usage) {
  return {
    files: usage.files,
    meta: new Map([...usage.meta].filter(([, meta]) => resolveKernelContext(plugin).tracking.agentEnabled(meta.agent))),
    isDelegatedAway: (sid, agent) => usage?.isDelegatedAway?.(sid, agent) ?? false,
    delegatedOwnerOf: (sid, agent) => usage?.delegatedOwnerOf?.(sid, agent) ?? null,
    t3OwnerOf: (sid) => usage?.t3OwnerOf?.(sid) ?? "",
  };
}

// First install: recommend primaries from what the history prompt let Agent Deck
// read (no separate history scan), once, unless the user already chose.
export async function initializePrimaryAgents(plugin) {
  const ctx = resolveKernelContext(plugin);
  if (ctx.host._unloaded || ctx.host.settings.primaryAgentsInitialized !== false) return null;
  const usage = ctx.tracking.usage;
  const primaries = recommendPrimaryAgents(primaryCandidates(plugin, usage));
  if (!primaries.length && usage.errors?.length) return null;
  ctx.host.settings.primaryAgents = primaries;
  ctx.host.settings.primaryAgentsInitialized = true;
  await ctx.host.saveSettings();
  if (ctx.host.app.setting?.activeTab === ctx.ui.settingTab && ctx.ui.settingTab.containerEl?.isConnected) ctx.ui.settingTab.display();
  return primaries;
}

export async function scanNow(plugin, force = false, { agent = "", days = 0, manual = false, invalidateAgents = [], onProgress = null, NoticeClass = Notice } = {}) {
  if (resolveKernelContext(plugin).host.isMobile) {
    if (manual) new NoticeClass(t("当前为平板/移动端伴生模式：笔记视图、状态切换、看板与 todo4AI 可正常使用，本地 AI 扫描与终端派发请在桌面端执行"), 5000);
    return { files: 0, days: 0 };
  }
  if (resolveKernelContext(plugin).host._unloaded || resolveKernelContext(plugin).tracking.isLocalTrackingEnabled?.() === false) return { files: 0, days: 0 };
  await resolveKernelContext(plugin).tracking._usageReady;
  if (resolveKernelContext(plugin).host._unloaded || resolveKernelContext(plugin).tracking.isLocalTrackingEnabled?.() === false) return { files: 0, days: 0 };
  if (ensureHistoryScopes(resolveKernelContext(plugin).host.settings, resolveKernelContext(plugin).tracking.usage, resolveKernelContext(plugin).tracking.primaryAgents?.() || [])) {
    Promise.resolve(resolveKernelContext(plugin).host.saveSettings?.()).catch(() => {});
  }
  if (resolveKernelContext(plugin).tracking._scanning || (resolveKernelContext(plugin).tracking._manualRescan && !manual)) return;
  resolveKernelContext(plugin).tracking._scanning = true;
  let releaseScan;
  resolveKernelContext(plugin).tracking._scanDone = new Promise((resolve) => { releaseScan = resolve; });
  const _scanCtx = resolveKernelContext(plugin);
  const trackingUsage = _scanCtx.tracking.usage;
  let deferredInFlightDays = null;
  _scanCtx.bus?.emit(KERNEL_EVENTS.SCAN_STARTED, { agent: agent || "", force: Boolean(force), manual: Boolean(manual) });
  try {
    const fullScan = !agent && !days;
    if (fullScan) resolveKernelContext(plugin).tracking.syncJournalCutoff?.();
    const dayCutoff = resolveKernelContext(plugin).host.settings.dayCutoff;
    const trackingStore = resolveKernelContext(plugin).tracking.store;
    const storeCutoffMismatch = fullScan && Number.isFinite(trackingStore?.cutoff) && trackingStore.cutoff !== dayCutoff;
    const cutoffChanged = (fullScan && resolveKernelContext(plugin).tracking._scannedDayCutoff !== undefined && resolveKernelContext(plugin).tracking._scannedDayCutoff !== dayCutoff) || storeCutoffMismatch;
    const prevNonImportedDays = fullScan && cutoffChanged
      ? Object.keys(trackingStore?.days || {}).filter((k) => !trackingStore.days[k]?.imported)
      : null;
    // First scan after a load: paint what the last session stored before
    // walking the logs, so the panel is not blank for the whole scan.
    if (!resolveKernelContext(plugin).ui._painted) { resolveKernelContext(plugin).ui._painted = true; resolveKernelContext(plugin).ui.refreshUI(); }
    let retainedRemoteDays = null;
    if (fullScan && (force || cutoffChanged)) {
      retainedRemoteDays = collectRemoteHostDays(resolveKernelContext(plugin).tracking.usage.files);
      resolveKernelContext(plugin).tracking._rescanMeta = new Map(resolveKernelContext(plugin).tracking.usage.meta);
      // Keep usage-only rows until their source can be replayed under the same day cutoff.
      for (const [name, file] of trackingUsage.files) {
        if (cutoffChanged || !file.pendingReplay) trackingUsage.files.delete(name);
      }
      resolveKernelContext(plugin).tracking.usage.meta.clear();
      if (resolveKernelContext(plugin).tracking.usage.resetTitles) resolveKernelContext(plugin).tracking.usage.resetTitles();
      else resolveKernelContext(plugin).tracking.usage.titles.clear();
      resolveKernelContext(plugin).tracking.usage.delegatedOwners?.clear?.();
      resolveKernelContext(plugin).tracking.usage.lastScan = 0;
    }
    // Re-reading an agent after its history scope changed starts from its scope floor.
    const since = days ? Date.now() - days * 86400000 : force || cutoffChanged || invalidateAgents.length ? 0 : Math.max(0, (resolveKernelContext(plugin).tracking.usage.lastScan || 0) - 60000);
    // A card scan must also recover non-primary history already skipped by
    // incremental parsing. Read it separately, then replace only those files.
    const scoped = !!(agent && days);
    const usage = scoped ? new AgentUsage({ cfg: resolveKernelContext(plugin).host.settings, settings: withHistoryAtLeast(resolveKernelContext(plugin).host.settings, agent, days) }) : trackingUsage;
    let touched = null;
    let clearedDays = new Set();
    let mainInvalidated = new Set();
    let persistedInWorker = false;
    let forceFullSqliteSave = false;
    let deltaChanged = false;
    const canUseWorker = !scoped
      && Boolean(resolveKernelContext(plugin).tracking.scanWorker)
      && (!isTestRuntime() || Boolean(resolveKernelContext(plugin).tracking._enableScanWorker))
      && usage.scan === AgentUsage.prototype.scan;
    if (canUseWorker) {
      const pendingCleared = new Set(trackingUsage._invalidatedDays || []);
      const startRemoteSigs = new Map(
        listRemoteHosts(resolveKernelContext(plugin).host.settings)
          .filter((h) => h.enabled)
          .map((h) => [h.id, remoteHostSourceSignature(h)]),
      );
      try {
        const trimmedSettings = { ...(resolveKernelContext(plugin).host.settings || {}) };
        for (const k of RUNTIME_STATE_KEYS) delete trimmedSettings[k];
        const cleanSettings = JSON.parse(JSON.stringify(trimmedSettings));
        const scanWorker = resolveKernelContext(plugin).tracking.scanWorker;
        const canSeedWorkerStamps = !scanWorker.isWarm
          && !force
          && !cutoffChanged
          && trackingUsage._sqliteCacheKey === usageCacheKey(trackingUsage)
          && trackingUsage._sqliteFileStamps?.size > 0;
        const workerRes = await scanWorker.scan({
          cfg: cleanSettings,
          settings: cleanSettings,
          historyAgents: Array.isArray(usage.historyAgents) ? usage.historyAgents : [],
          scanOpts: {
            since,
            agent,
            invalidateAgents,
            progress: Boolean(onProgress),
            strictSince: !!days,
            force: Boolean(force || cutoffChanged),
            ...(retainedRemoteDays && Object.keys(retainedRemoteDays).length ? { retainedRemoteDays } : {}),
          },
          dbPath: resolveKernelContext(plugin).tracking.localStateDb?.isOpen?.() ? resolveKernelContext(plugin).tracking.localStateDb.dbPath : "",
          cutoffChanged,
          ...(((fullScan && force) || !scanWorker.isWarm) && trackingUsage.pendingReplaySids?.size
            ? { pendingFiles: [...trackingUsage.files].filter(([, f]) => f?.pendingReplay) }
            : {}),
          ...(canSeedWorkerStamps ? {
            seedFileStamps: [...trackingUsage._sqliteFileStamps],
            seedMetaStamps: [...(trackingUsage._sqliteMetaJson || [])],
          } : {}),
        }, { onProgress });
        if (workerRes?.ok) {
          const liveRemoteSigs = new Map(
            listRemoteHosts(resolveKernelContext(plugin).host.settings)
              .filter((h) => h.enabled)
              .map((h) => [h.id, remoteHostSourceSignature(h)]),
          );
          const staleHostIds = new Set();
          for (const [hid, sig] of startRemoteSigs) {
            if (liveRemoteSigs.get(hid) !== sig) staleHostIds.add(hid);
          }
          let delta = workerRes.delta;
          let workerPersisted = Boolean(workerRes.persistedInWorker);
          if (staleHostIds.size && delta) {
            const stalePaths = new Set((delta.upsertedFiles || []).filter((f) => staleHostIds.has(f?.rh)).map((f) => f?.p));
            const staleSids = new Set((delta.upsertedMeta || []).filter(([, m]) => staleHostIds.has(m?.remoteHost)).map(([sid]) => sid));
            delta = {
              ...delta,
              upsertedFiles: (delta.upsertedFiles || []).filter((f) => !staleHostIds.has(f?.rh)),
              upsertedMeta: (delta.upsertedMeta || []).filter(([, m]) => !staleHostIds.has(m?.remoteHost)),
              remoteHostStatus: (delta.remoteHostStatus || []).filter(([hid]) => !staleHostIds.has(hid)),
              ...(delta.fileStamps ? { fileStamps: delta.fileStamps.filter(([p]) => !stalePaths.has(p)) } : {}),
              ...(delta.metaStamps ? { metaStamps: delta.metaStamps.filter(([sid]) => !staleSids.has(sid)) } : {}),
            };
            if (workerRes.persistedInWorker) forceFullSqliteSave = true;
            workerPersisted = false;
            usage.dirty = true;
          }
          deltaChanged = applyScanDelta(usage, delta, {
            fileStamps: delta?.fileStamps,
            metaStamps: delta?.metaStamps,
          });
          usage.lastScan = workerRes.lastScan || usage.lastScan;
          usage.errors = Array.isArray(workerRes.errors) ? workerRes.errors : [];
          touched = new Set(workerRes.touched || []);
          const postWaitCleared = new Set(trackingUsage._invalidatedDays || []);
          mainInvalidated = new Set([...pendingCleared, ...postWaitCleared]);
          clearedDays = new Set([...mainInvalidated, ...(workerRes.clearedDays || [])]);
          trackingUsage.lastClearedDays = clearedDays;
          persistedInWorker = workerPersisted;
          if (persistedInWorker) usage.dirty = false;
        }
      } catch (workerErr) {
        console.warn("[agent-deck] scan worker fallback:", workerErr?.message || workerErr);
      }
    }
    if (!touched) {
      touched = await usage.scan({
        since,
        agent,
        invalidateAgents,
        onProgress,
        strictSince: !!days,
        force: Boolean(force || cutoffChanged),
        deferClearInvalidated: !scoped,
        ...(retainedRemoteDays && Object.keys(retainedRemoteDays).length ? { retainedRemoteDays } : {}),
      });
      clearedDays = new Set(usage.lastClearedDays || []);
      if (!scoped && clearedDays.size) deferredInFlightDays = clearedDays;
      deltaChanged = Boolean(touched.size || clearedDays.size || force || cutoffChanged);
      if (!scoped && maybeCompactSettledUsage(usage).changed) usage.dirty = true;
    }
    if (prevNonImportedDays?.length && touched.size > 0) {
      const minTouched = [...touched].sort()[0];
      for (const prevDay of prevNonImportedDays) {
        if (prevDay >= minTouched && !touched.has(prevDay)) clearedDays.add(prevDay);
      }
    }
    for (const day of clearedDays) touched.add(day);
    if (resolveKernelContext(plugin).host._unloaded) return;
    if (fullScan) resolveKernelContext(plugin).tracking._scannedDayCutoff = dayCutoff;
    if (scoped) {
      mergeUsageFiles(trackingUsage, usage.files.values());
      for (const key of ["meta", "titles", "subs"]) for (const [id, value] of usage[key]) resolveKernelContext(plugin).tracking.usage[key].set(id, value);
      for (const sid of usage.clientTitles || []) resolveKernelContext(plugin).tracking.usage.clientTitles.add(sid);
      for (const sid of usage.customTitles || []) resolveKernelContext(plugin).tracking.usage.customTitles.add(sid);
      for (const sid of usage.subagentSids || []) resolveKernelContext(plugin).tracking.usage.subagentSids?.add(sid);
      for (const sid of usage.sideQuestionSids || []) resolveKernelContext(plugin).tracking.usage.sideQuestionSids?.add(sid);
      for (const m of usage.meta.values()) {
        if (m?.agent !== agent || !m.sid) continue;
        const directArch = typeof usage._isDirectlyArchived === "function" ? usage._isDirectlyArchived(m.sid) : usage.isArchived(m.sid);
        if (directArch) resolveKernelContext(plugin).tracking.usage.archived.add(m.sid);
        else resolveKernelContext(plugin).tracking.usage.archived.delete(m.sid);
      }
      if (usage.delegatedOwners?.size) resolveKernelContext(plugin).tracking.usage.mergeDelegatedOwners?.(usage.delegatedOwners, touched);
      resolveKernelContext(plugin).tracking.usage.errors = [...resolveKernelContext(plugin).tracking.usage.errors, ...usage.errors].slice(-20);
      if (trackingUsage.pendingReplaySids?.size) trackingUsage.refreshPendingReplay();
      resolveKernelContext(plugin).tracking.usage.dirty = true;
    }
    resolveKernelContext(plugin).tracking.store.cfg = resolveKernelContext(plugin).host.settings;
    if (fullScan && trackingStore && typeof trackingStore === "object" && trackingStore.cutoff !== dayCutoff) {
      trackingStore.cutoff = dayCutoff;
      trackingStore.queueSave?.();
    }
    resolveKernelContext(plugin).tracking.store.merge(touched, resolveKernelContext(plugin).tracking.usage, { pruneDays: clearedDays });
    if (!scoped && mainInvalidated.size) {
      for (const day of mainInvalidated) trackingUsage._invalidatedDays?.delete?.(day);
    }
    if (deferredInFlightDays?.size) {
      for (const day of deferredInFlightDays) trackingUsage._inFlightInvalidatedDays?.delete?.(day);
      deferredInFlightDays = null;
    }
    resolveKernelContext(plugin).tracking.store.prune();
    resolveKernelContext(plugin).delegation.delegator.resolveHandoffs(resolveKernelContext(plugin).tracking.usage);
    resolveKernelContext(plugin).delegation.delegator.retryBackgroundResults?.();
    resolveKernelContext(plugin).delegation.syncWorkbenchWaves?.().catch((e) => console.error("[agent-deck] wave sync", e));
    if (resolveKernelContext(plugin).tracking.localStateDb?.isOpen?.()) {
      if (forceFullSqliteSave) {
        trackingUsage._sqliteCacheKey = "";
        trackingUsage._sqliteFileStamps = null;
        trackingUsage._sqliteMetaJson = null;
        saveUsageCacheSqlite(trackingUsage, resolveKernelContext(plugin).tracking.localStateDb);
      } else if (!persistedInWorker) {
        maybeSaveUsageCacheSqlite(trackingUsage, resolveKernelContext(plugin).tracking.localStateDb);
      }
    } else {
      resolveKernelContext(plugin).tracking.usage.maybeSaveCache(resolveKernelContext(plugin).tracking.usageCacheFile);
    }
    const externalChanged = await resolveKernelContext(plugin).tracking.refreshExternalState?.().catch(() => {});
    const nowMs = Date.now();
    let hasRunningSessionOrJob = false;
    for (const job of Object.values(resolveKernelContext(plugin).delegation?.jobs || {})) {
      if (job && ["starting", "running", "needs-approval"].includes(job.state)) {
        hasRunningSessionOrJob = true;
        break;
      }
    }
    if (!hasRunningSessionOrJob && trackingUsage?.meta instanceof Map) {
      const runCutoff = nowMs - 20 * 60000;
      for (const m of trackingUsage.meta.values()) {
        if (m && ["run", "running", "starting", "busy"].includes(m.state) && (m.lastAt || 0) >= runCutoff) {
          hasRunningSessionOrJob = true;
          break;
        }
      }
    }
    const ui = resolveKernelContext(plugin).ui;
    const prevHadRunning = Boolean(ui._hadRunningSessionOrJob);
    ui._hadRunningSessionOrJob = hasRunningSessionOrJob;
    if (
      manual
      || force
      || cutoffChanged
      || touched.size > 0
      || externalChanged
      || deltaChanged
      || hasRunningSessionOrJob
      || prevHadRunning
      || !ui._painted
    ) {
      ui._painted = true;
      ui.refreshUI();
    }
    if (manual || touched.size || externalChanged || cutoffChanged || deltaChanged) resolveKernelContext(plugin).tracking.notifySpiral?.();
    if (!manual) resolveKernelContext(plugin).journal.journalSync.run().catch((e) => console.error("[agent-deck] journal sync", e));
    if (!scoped || touched.size > 0) syncBtwFeedToVault(plugin, { force: Boolean(manual) }).catch((e) => console.warn("[agent-deck] btw feed sync:", e?.message || e));
    if (!scoped) {
      const customIds = (resolveKernelContext(plugin).host.settings?.customTrackingAgents || []).map((x) => x?.id).filter(Boolean);
      refreshAgentWatchers(plugin, { agents: ["cursor", "trae", ...customIds], onlyMissing: true });
      resolveKernelContext(plugin).tracking.maybePromptCursorHooks?.().catch(() => {});
      resolveKernelContext(plugin).tracking.maybePromptTraeHooks?.().catch(() => {});
      if (!agent) resolveKernelContext(plugin).tracking.maybePromptHistoryScopes?.().catch((e) => console.warn("[agent-deck] history prompt:", e?.message || e));
    }
    const result = { files: resolveKernelContext(plugin).tracking.usage.files.size, days: touched.size };
    _scanCtx.bus?.emit(KERNEL_EVENTS.SCAN_COMPLETED, { ...result, agent: agent || "", manual: Boolean(manual) });
    if (force && !manual) new NoticeClass(t("Agent Deck：读到 {files} 个日志，{days} 天有内容", result), 4000);
    if (agent && days) new NoticeClass(t("{name}：最近 {days} 天的会话已扫描", { name: AGENTS[agent].name, days }), 4000);
    return result;
  } catch (e) {
    console.error("[agent-deck] scan", e);
    resolveKernelContext(plugin).host.notice(t("扫描会话失败：{error}", { error: e && e.message || e }), 8000);
  } finally {
    if (deferredInFlightDays?.size) {
      for (const day of deferredInFlightDays) {
        trackingUsage._inFlightInvalidatedDays?.delete?.(day);
        trackingUsage._invalidatedDays?.add?.(day);
      }
      deferredInFlightDays = null;
    }
    resolveKernelContext(plugin).tracking._rescanMeta = null;
    resolveKernelContext(plugin).tracking._scanning = false;
    releaseScan();
    if (resolveKernelContext(plugin).tracking._pendingCutoffRescan && !resolveKernelContext(plugin).host._unloaded) {
      resolveKernelContext(plugin).tracking._pendingCutoffRescan = false;
      Promise.resolve(resolveKernelContext(plugin).tracking.scanNow(false)).catch((err) => console.error("[agent-deck] cutoff rescan", err));
    }
  }
}

export async function rebuildUsage(plugin) {
  resolveKernelContext(plugin).tracking.store.days = {};
  resolveKernelContext(plugin).tracking.store.imported = {};
  resolveKernelContext(plugin).tracking.usage.files.clear();
  resolveKernelContext(plugin).tracking.usage.meta.clear();
  if (resolveKernelContext(plugin).tracking.usage.resetTitles) resolveKernelContext(plugin).tracking.usage.resetTitles();
  else resolveKernelContext(plugin).tracking.usage.titles.clear();
  resolveKernelContext(plugin).tracking.usage.delegatedOwners?.clear?.();
  await resolveKernelContext(plugin).tracking.store.save();
  await resolveKernelContext(plugin).tracking.scanNow(true);
  new Notice(t("Agent Deck：历史已重算"));
}

const MOBILE_COMPANION_NOTICE = "当前为平板/移动端伴生模式：笔记视图、状态切换、看板与 todo4AI 可正常使用，本地 AI 扫描与终端派发请在桌面端执行";

export async function rescanAndLog(plugin) {
  if (resolveKernelContext(plugin).host.isMobile) {
    resolveKernelContext(plugin).host.notice(t(MOBILE_COMPANION_NOTICE));
    return;
  }
  if (resolveKernelContext(plugin).tracking._manualRescan || resolveKernelContext(plugin).tracking._scanning) return resolveKernelContext(plugin).host.notice(t("正在扫描或整理会话…"));
  resolveKernelContext(plugin).tracking._manualRescan = true;
  let progress;
  try {
    progress = new Notice(t("正在扫描或整理会话…"), 0);
    await Promise.all([resolveKernelContext(plugin).journal.journalSync._running, resolveKernelContext(plugin).journal.autoLog?._running]);
    const scan = await resolveKernelContext(plugin).tracking.scanNow(true, { manual: true });
    if (!scan || resolveKernelContext(plugin).host._unloaded) return;
    const summary = t("Agent Deck：读到 {files} 个日志，{days} 天有内容", scan);
    const synced = resolveKernelContext(plugin).host.settings.journalAutoWrite !== false ? await resolveKernelContext(plugin).journal.journalSync.run({ force: true }) : null;
    if (resolveKernelContext(plugin).host._unloaded) return;
    if (resolveKernelContext(plugin).host.settings.journalAutoWrite === false) {
      resolveKernelContext(plugin).host.notice(summary + "\n" + t("日记写入已关闭，只重扫了会话"), 6000);
      return;
    }
    const result = await resolveKernelContext(plugin).journal.logNowWithMarkerGuard({ notify: false });
    if (resolveKernelContext(plugin).host._unloaded) return;
    const n = result.updated === false ? 0 : result.changes.length;
    const updated = result.updated || synced?.updated;
    const error = result.error || synced?.error;
    const changes = n ? t("整理进日记 {n} 处", { n }) : updated ? t("已更新日记里的会话记录") : t("没有新的会话内容需要整理");
    const status = error ? [n || updated ? changes : "", t("日记整理遇到问题：{error}", { error })].filter(Boolean).join("\n") : changes;
    resolveKernelContext(plugin).host.notice(summary + "\n" + status, 8000);
  } catch (e) {
    console.error("[agent-deck] rescan", e);
    resolveKernelContext(plugin).host.notice(t("日记整理遇到问题：{error}", { error: e?.message || e }), 8000);
  } finally {
    progress?.hide();
    resolveKernelContext(plugin).tracking._manualRescan = false;
  }
}

export async function importNautilus(plugin, manual = false) {
  if (resolveKernelContext(plugin).host.isMobile) {
    if (manual) resolveKernelContext(plugin).host.notice(t(MOBILE_COMPANION_NOTICE));
    return;
  }
  if (!manual && !resolveKernelContext(plugin).tracking.isLocalTrackingEnabled()) return;
  const cfgDir = vaultConfigDir(resolveKernelContext(plugin).host.app);
  let dir = path.join(resolveKernelContext(plugin).host.vaultPath, cfgDir, "plugins", "nautilus-spiral");
  if (cfgDir !== ".obsidian" && !fs.existsSync(path.join(dir, "ai-usage.json"))) {
    dir = path.join(resolveKernelContext(plugin).host.vaultPath, ".obsidian", "plugins", "nautilus-spiral");
  }
  let raw;
  try { raw = await fsp.readFile(path.join(dir, "ai-usage.json"), "utf8"); } catch { if (manual) new Notice(t("没有找到螺旋日程的 ai-usage.json")); return; }
  let src;
  try { src = JSON.parse(raw); } catch { if (manual) new Notice(t("螺旋日程的 ai-usage.json 解析失败")); return; }
  const days = src.days || {};
  let added = 0;
  for (const [key, day] of Object.entries(days)) {
    if (!day || typeof day !== "object") continue;
    if (resolveKernelContext(plugin).tracking.store.days[key]) continue;
    resolveKernelContext(plugin).tracking.store.days[key] = {
      ...day,
      by: day.by || (day.wall != null ? { claude: { wall: day.wall, agent: day.agent, out: day.out, segs: day.segs } } : {}),
      list: (day.list || []).map((x) => ({ ...x, agent: x.agent || "claude" })),
      imported: "nautilus",
    };
    added++;
  }
  resolveKernelContext(plugin).tracking.store.imported = { ...(resolveKernelContext(plugin).tracking.store.imported || {}), nautilus: Date.now() };
  await resolveKernelContext(plugin).tracking.store.save();
  if (manual || added) new Notice(t("Agent Deck：从螺旋日程导入 {days} 天历史", { days: added }));
  resolveKernelContext(plugin).ui.refreshUI();
}

export function recoverJobs(plugin) {
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs)) {
    if (job.state === "done" && job.linkWritten && !job.resultWritten) {
      resolveKernelContext(plugin).delegation.delegator.writeResult(job).catch((e) => console.error("[agent-deck] recover result", e));
      continue;
    }
    if (!["starting", "running", "needs-approval"].includes(job.state)) continue;
    if (job.handoff) continue;   // 交接中的任务不归插件进程管，扫描时照样认领
    if (resolveKernelContext(plugin).delegation.delegator.runners.has(job.id)) continue;
    const meta = job.sessionId ? resolveKernelContext(plugin).tracking.usage.meta.get(job.sessionId) : null;
    if (job.transport === "acp") {
      // ACP sub-processes do not survive plugin/Obsidian reloads.
      if (meta?.state === "wait") {
        job.state = "done";
        job.step = meta.step || job.step || "";
        job.tokens = (meta.out || 0) + (meta.fresh || 0);
        job.endedAt = job.endedAt || meta.lastAt || Date.now();
        resolveKernelContext(plugin).tracking.saveJobs();
        resolveKernelContext(plugin).delegation.delegator.writeResult(job).catch(() => {});
      } else {
        job.state = "error";
        job.error = (meta?.state === "error" && meta.err) ? meta.err : t("插件重载后 ACP 进程已结束");
        job.endedAt = Date.now();
        resolveKernelContext(plugin).tracking.saveJobs();
      }
      continue;
    }
    if (meta && meta.lastAt) {
      job.state = meta.state === "run" ? "running" : (meta.state === "error" ? "error" : "done");
      job.step = meta.step || job.step || "";
      job.tokens = (meta.out || 0) + (meta.fresh || 0);
      resolveKernelContext(plugin).tracking.saveJobs();
      if (job.state === "done") resolveKernelContext(plugin).delegation.delegator.writeResult(job).catch(() => {});
    } else if (Date.now() - (job.startedAt || 0) > 60000) {
      job.state = "error";
      job.error = t("插件重载后没有接上这个会话");
      job.endedAt = Date.now();
      resolveKernelContext(plugin).tracking.saveJobs();
    }
  }
  resolveKernelContext(plugin).delegation.syncWorkbenchWaves?.().catch((e) => console.error("[agent-deck] wave recover", e));
  resolveKernelContext(plugin).ui.refreshUI();
}

export function cleanJobs(plugin) {
  const cutoff = Date.now() - 7 * 86400000;
  for (const [id, job] of Object.entries(resolveKernelContext(plugin).delegation.jobs)) if (job.endedAt && job.endedAt < cutoff) delete resolveKernelContext(plugin).delegation.jobs[id];
  const waves = resolveKernelContext(plugin).host.settings.workbenchWaves || {};
  for (const [id, wave] of Object.entries(waves)) {
    if (wave && ["done", "error", "cancelled"].includes(wave.state) && (wave.updatedAt || wave.createdAt || 0) < cutoff) {
      delete waves[id];
    }
  }
  saveRuntimeState(plugin, ["jobs", "workbenchWaves"]).catch(() => {});
  resolveKernelContext(plugin).ui.refreshUI();
}

export function spiralJournalCutoff(plugin) {
  return readSpiralDayCutoff(resolveKernelContext(plugin).host.app);
}

export function effectiveDayCutoff(plugin) {
  const ctx = resolveKernelContext(plugin);
  return resolveEffectiveDayCutoff(ctx.host.app, ctx.host.settings, ctx.tracking._standaloneDayCutoff);
}

export function syncJournalCutoff(plugin) {
  resolveKernelContext(plugin).host.settings.dayCutoff = effectiveDayCutoff(plugin);
  J.setDayOffset(resolveKernelContext(plugin).host.settings.dayCutoff * 60);
}

export function handleDayCutoffChanged(plugin) {
  const ctx = resolveKernelContext(plugin);
  if (ctx.host._unloaded) return Promise.resolve();
  ctx.tracking.syncJournalCutoff?.();
  if (ctx.tracking._scanning) {
    ctx.tracking._pendingCutoffRescan = true;
    return ctx.tracking._scanDone || Promise.resolve();
  }
  return ctx.tracking.scanNow(false);
}

export async function setStandaloneDayCutoff(plugin, value) {
  resolveKernelContext(plugin).tracking._standaloneDayCutoff = value;
  await resolveKernelContext(plugin).host.saveSettings();
  await resolveKernelContext(plugin).tracking.scanNow(false);
}

export function notifySpiral(plugin) {
  resolveKernelContext(plugin).host.app?.workspace?.trigger?.("agent-deck:sessions-changed");
  resolveKernelContext(plugin).ui.clientBridge?.notify?.();
}

export function initLocalStateDb(plugin, rawData = null) {
  if (!resolveKernelContext(plugin).host?.settings) return null;
  const customPath = String(resolveKernelContext(plugin).tracking._stateDbPath || "").trim();
  const shouldOpen = Boolean(customPath)
    || (!isTestRuntime() && Boolean(resolveKernelContext(plugin).host.vaultPath) && fs.existsSync(resolveKernelContext(plugin).host.vaultPath));
  if (!shouldOpen) return null;
  const dbPath = customPath || path.join(agentDeckHomeDir(), "state.sqlite");
  const db = openLocalStateDb(dbPath);
  if (!db) return null;
  const vaultKey = vaultStateKey(resolveKernelContext(plugin).host.vaultPath || "");
  resolveKernelContext(plugin).tracking.localStateDb = db;
  resolveKernelContext(plugin).tracking._vaultStateKey = vaultKey;

  const { values, presentKeys } = db.getRuntimeState(vaultKey, RUNTIME_STATE_KEYS);
  const migrate = {};
  for (const key of RUNTIME_STATE_KEYS) {
    if (presentKeys.has(key)) {
      resolveKernelContext(plugin).host.settings[key] = values[key];
    } else if (rawData && Object.hasOwn(rawData, key) && rawData[key] !== undefined) {
      migrate[key] = resolveKernelContext(plugin).host.settings[key];
    }
  }
  if (Object.keys(migrate).length) {
    try { db.setRuntimeState(vaultKey, migrate); } catch { /* ignore */ }
  }
  resolveKernelContext(plugin).delegation.jobs = resolveKernelContext(plugin).host.settings.jobs && typeof resolveKernelContext(plugin).host.settings.jobs === "object" && !Array.isArray(resolveKernelContext(plugin).host.settings.jobs)
    ? resolveKernelContext(plugin).host.settings.jobs
    : (resolveKernelContext(plugin).host.settings.jobs = {});
  return db;
}

export function saveRuntimeState(plugin, keys = RUNTIME_STATE_KEYS) {
  if (!resolveKernelContext(plugin).host?.settings) return Promise.resolve(false);
  if (resolveKernelContext(plugin).delegation.jobs && typeof resolveKernelContext(plugin).delegation.jobs === "object") resolveKernelContext(plugin).host.settings.jobs = resolveKernelContext(plugin).delegation.jobs;
  else if (!resolveKernelContext(plugin).host.settings.jobs || typeof resolveKernelContext(plugin).host.settings.jobs !== "object") resolveKernelContext(plugin).host.settings.jobs = {};
  if (resolveKernelContext(plugin).tracking.localStateDb?.isOpen?.()) {
    const patch = {};
    for (const k of keys) {
      if (resolveKernelContext(plugin).host.settings[k] !== undefined) patch[k] = resolveKernelContext(plugin).host.settings[k];
    }
    try {
      resolveKernelContext(plugin).tracking.localStateDb.setRuntimeState(resolveKernelContext(plugin).tracking._vaultStateKey || vaultStateKey(resolveKernelContext(plugin).host.vaultPath || ""), patch);
      return Promise.resolve(true);
    } catch (err) {
      console.error("[agent-deck] runtime state save", err);
    }
  }
  return resolveKernelContext(plugin).host.saveSettings?.() ?? Promise.resolve(false);
}

export async function savePluginSettings(plugin, options = {}) {
  syncModelGroups(resolveKernelContext(plugin).host.settings, (agent) => resolveKernelContext(plugin).tracking.agentEnabled(agent));
  if (resolveKernelContext(plugin).delegation.jobs && typeof resolveKernelContext(plugin).delegation.jobs === "object") resolveKernelContext(plugin).host.settings.jobs = resolveKernelContext(plugin).delegation.jobs;
  else if (!resolveKernelContext(plugin).host.settings.jobs || typeof resolveKernelContext(plugin).host.settings.jobs !== "object") resolveKernelContext(plugin).host.settings.jobs = {};
  const payload = { ...resolveKernelContext(plugin).host.settings, dayCutoff: resolveKernelContext(plugin).tracking._standaloneDayCutoff ?? resolveKernelContext(plugin).host.settings.dayCutoff };
  if (resolveKernelContext(plugin).tracking.localStateDb?.isOpen?.()) {
    const runtimePatch = {};
    for (const k of RUNTIME_STATE_KEYS) {
      if (payload[k] !== undefined) runtimePatch[k] = payload[k];
      delete payload[k];
    }
    try {
      resolveKernelContext(plugin).tracking.localStateDb.setRuntimeState(resolveKernelContext(plugin).tracking._vaultStateKey || vaultStateKey(resolveKernelContext(plugin).host.vaultPath || ""), runtimePatch);
    } catch (err) {
      if (options?.strictRuntime) throw err;
      console.error("[agent-deck] runtime state flush", err);
    }
  }
  await resolveKernelContext(plugin).host.saveData(payload);
}

export function savePluginJobs(plugin) {
  if (resolveKernelContext(plugin).delegation.jobs && typeof resolveKernelContext(plugin).delegation.jobs === "object") resolveKernelContext(plugin).host.settings.jobs = resolveKernelContext(plugin).delegation.jobs;
  saveRuntimeState(plugin, ["jobs"]).catch(() => {});
}

export function allModels(plugin, custom) {
  const dynamic = Object.values(resolveKernelContext(plugin).host.settings.delegate || {}).flatMap((cfg) => (Array.isArray(cfg?.availableModels) ? cfg.availableModels : []));
  const list = [...MODEL_CATALOG, ...dynamic, ...(custom || resolveKernelContext(plugin).host.settings.models.custom || [])];
  const seen = new Set();
  const out = [];
  for (const m of list) if (m && m.id && !seen.has(m.id)) { seen.add(m.id); out.push(m); }
  const order = resolveKernelContext(plugin).host.settings.models.order || [];
  out.sort((a, b) => {
    const ia = order.indexOf(a.id), ib = order.indexOf(b.id);
    if (ia < 0 && ib < 0) return 0;
    if (ia < 0) return 1;
    if (ib < 0) return -1;
    return ia - ib;
  });
  return out;
}

export function modelsFor(plugin, agent) { return allModels(plugin).filter((m) => m.agent === agent); }
export function modelById(plugin, id) { return allModels(plugin).find((m) => m.id === id) || null; }
export function modelEnabled(plugin, id) { return (resolveKernelContext(plugin).host.settings.models.enabled || []).includes(id); }
export function modelLabel(plugin, id) { const m = modelById(plugin, id); return m ? m.name : (id || ""); }

export function primaryAgents(plugin) { return (resolveKernelContext(plugin).host.settings?.primaryAgents || []).filter((x) => AGENTS[x]).slice(0, 3); }
export function isPrimary(plugin, agent) { return primaryAgents(plugin).includes(agent); }
export function agentEnabled(plugin, agent) { return isPrimary(plugin, agent) || (resolveKernelContext(plugin).host.settings?.agents || {})[agent] !== false; }

export function agentCatalog() {
  const out = {};
  for (const id of AGENT_ORDER) {
    const a = AGENTS[id];
    if (!a) continue;
    out[id] = { id, name: a.name, short: a.short || a.name, color: a.color || "#6f86a8" };
  }
  return out;
}

function shiftSegs(segs, offsetMin) {
  if (!Array.isArray(segs)) return segs;
  return segs.map((seg) => (
    Array.isArray(seg) && seg.length >= 2 && Number.isFinite(seg[0]) && Number.isFinite(seg[1])
      ? [seg[0] + offsetMin, seg[1] + offsetMin]
      : seg
  ));
}

export function projectSpiralActivity(day) {
  if (!day?.list?.some((row) => row.childExecution)) return day;
  const list = day.list.filter((row) => !row.childExecution);
  const by = Object.fromEntries(Object.entries(day.by || {}).map(([agent, row]) => [
    agent,
    { ...row, segs: unionSegs(list.filter((item) => item.agent === agent).flatMap((item) => item.segs || [])),
      sessions: list.filter((item) => item.agent === agent).length },
  ]));
  return { ...day, list, by, sessions: list.length, segs: unionSegs(list.flatMap((row) => row.segs || [])) };
}

function shiftDayForSpiral(day, offsetMin) {
  if (!day || !offsetMin || day.imported === "nautilus") return day;
  const by = day.by && typeof day.by === "object"
    ? Object.fromEntries(Object.entries(day.by).map(([id, row]) => [
        id,
        row && typeof row === "object" ? { ...row, segs: shiftSegs(row.segs, offsetMin) } : row,
      ]))
    : day.by;
  const list = Array.isArray(day.list)
    ? day.list.map((row) => (row && typeof row === "object" ? { ...row, segs: shiftSegs(row.segs, offsetMin) } : row))
    : day.list;
  return {
    ...day,
    segs: shiftSegs(day.segs, offsetMin),
    ...(by !== undefined ? { by } : {}),
    ...(list !== undefined ? { list } : {}),
  };
}

export function spiralUsageSnapshot(plugin, format = "YYYY_MM_DD") {
  if (resolveKernelContext(plugin).host._unloaded || !resolveKernelContext(plugin).host.settings) return null;
  const fmt = String(format || "YYYY_MM_DD");
  const mapKey = (k) => {
    const m = /^(\d{4})_(\d{2})_(\d{2})$/.exec(String(k || ""));
    return m ? fmt.replace("YYYY", m[1]).replace("MM", m[2]).replace("DD", m[3]) : String(k || "");
  };
  const effectiveCutoff = effectiveDayCutoff(plugin);
  const offsetMin = Math.round(effectiveCutoff * 60);
  const ctx = resolveKernelContext(plugin);
  const usage = ctx.tracking.usage;
  const autoTitles = ctx.host.settings?.menuBarAutoTitles;
  const alignTitles = (day) => {
    if (!day || !Array.isArray(day.list) || !day.list.length) return day;
    const list = day.list.map((row) => {
      if (!row || typeof row !== "object") return row;
      const title = resolveSessionDisplayTitle(row, {
        usage,
        autoTitles,
        fallback: row.title || "",
        max: 120,
        preferUsage: true,
      });
      return title === row.title ? row : { ...row, title };
    });
    return { ...day, list };
  };
  const days = {};
  for (const [k, raw] of Object.entries(ctx.tracking.store?.days || {})) {
    if (raw) days[mapKey(k)] = shiftDayForSpiral(alignTitles(projectSpiralActivity(raw)), offsetMin);
  }
  const today = dayKey(Date.now(), { ...ctx.host.settings, dayCutoff: effectiveCutoff });
  const liveToday = usage?.summary?.(today);
  if (liveToday) days[mapKey(today)] = shiftDayForSpiral(alignTitles(projectSpiralActivity(liveToday)), offsetMin);
  const sidDayCounts = new Map();
  for (const dayObj of Object.values(days)) {
    if (!Array.isArray(dayObj?.list) || !dayObj.list.length) continue;
    const seen = new Set();
    for (const row of dayObj.list) {
      if (!row?.sid || seen.has(row.sid)) continue;
      seen.add(row.sid);
      sidDayCounts.set(row.sid, (sidDayCounts.get(row.sid) || 0) + 1);
    }
  }
  const shortSids = {};
  for (const [sid, count] of sidDayCounts.entries()) {
    if (count >= 2) shortSids[sid] = J.shortSessionId(sid);
  }
  return {
    source: "agent-deck",
    agents: agentCatalog(),
    enabledAgents: AGENT_ORDER.filter((id) => ctx.tracking.agentEnabled(id)),
    dayCutoff: effectiveCutoff,
    days,
    shortSids,
    ver: ctx.tracking.store?.summary || SUMMARY_VERSION,
  };
}

export function defaultTarget(plugin) { return pickDefaultDelegateTarget(resolveKernelContext(plugin).host.settings, resolveKernelContext(plugin).host.settings.delegate?.target); }

export function detectedHarnesses(plugin, { refresh = false } = {}) {
  if (refresh || !resolveKernelContext(plugin).tracking._detectedHarnesses) {
    resolveKernelContext(plugin).tracking._detectedHarnesses = detectInstalledHarnesses({ cfg: resolveKernelContext(plugin).host.settings });
  }
  return resolveKernelContext(plugin).tracking._detectedHarnesses;
}

export async function redetectHarnesses(plugin, { scan = true, notify = true } = {}) {
  if (resolveKernelContext(plugin).host.isMobile) {
    if (notify) resolveKernelContext(plugin).host.notice(t(MOBILE_COMPANION_NOTICE));
    return null;
  }
  const res = applyHarnessDetection(resolveKernelContext(plugin).host.settings, {
    mode: "redetect",
    detection: resolveKernelContext(plugin).tracking.detectedHarnesses({ refresh: true }),
  });
  if (!resolveKernelContext(plugin).host.settings.primaryAgents.length && resolveKernelContext(plugin).tracking.usage?.meta?.size) {
    const primaries = recommendPrimaryAgents(primaryCandidates(plugin, resolveKernelContext(plugin).tracking.usage));
    if (primaries.length) resolveKernelContext(plugin).host.settings.primaryAgents = primaries;
  }
  await resolveKernelContext(plugin).host.saveSettings();
  refreshAgentWatchers(plugin);
  if (resolveKernelContext(plugin).host.app.setting?.activeTab === resolveKernelContext(plugin).ui.settingTab && resolveKernelContext(plugin).ui.settingTab.containerEl?.isConnected) {
    resolveKernelContext(plugin).ui.settingTab.display();
  }
  resolveKernelContext(plugin).ui.refreshUI();
  if (notify) {
    const names = res.installed.map((id) => AGENTS[id]?.short || id).join("、");
    const off = AGENT_ORDER.length - res.installed.length;
    const msg = res.installed.length
      ? t("已检测到 {n} 个 Harness：{names}（其余 {off} 个已关闭）", { n: res.installed.length, names, off })
      : t("未检测到已安装的 Harness，可在「记录 → 来源与扫描」手动开启");
    resolveKernelContext(plugin).host.notice(msg, 6000);
  }
  if (scan && res.installed.length) {
    const needForce = (res.added?.length || 0) > 0 || (res.removed?.length || 0) > 0;
    resolveKernelContext(plugin).tracking.scanNow(needForce).catch(() => {});
  }
  return res;
}

export function defaultModel(plugin, agent) {
  return defaultModelFor(resolveKernelContext(plugin).host.settings, agent);
}

export async function togglePrimary(plugin, agent) {
  if (!AGENTS[agent]) return;
  resolveKernelContext(plugin).host.settings.primaryAgentsInitialized = true;
  const list = resolveKernelContext(plugin).tracking.primaryAgents();
  const i = list.indexOf(agent);
  if (i >= 0) list.splice(i, 1);
  else {
    list.push(agent);
    if (list.length > 3) list.shift();
  }
  resolveKernelContext(plugin).host.settings.primaryAgents = list.length ? list : [agent];
  (resolveKernelContext(plugin).host.settings.agents ||= {})[agent] = true;
  await resolveKernelContext(plugin).host.saveSettings();
  refreshAgentWatchers(plugin, { agent });
  if (resolveKernelContext(plugin).host.app.setting?.activeTab === resolveKernelContext(plugin).ui.settingTab) resolveKernelContext(plugin).ui.settingTab.display();
  resolveKernelContext(plugin).tracking.scanNow(true);
  resolveKernelContext(plugin).ui.refreshUI();
  new Notice(t("Agent Deck 主力：{agents}", { agents: resolveKernelContext(plugin).host.settings.primaryAgents.map((x) => AGENTS[x].short).join(" + ") }));
}

export async function setAgentEnabled(plugin, agent, on) {
  if (resolveKernelContext(plugin).tracking.isPrimary(agent) && !on) { new Notice(t("主力 Agent 不能关掉；先把主力换掉")); return; }
  const wasOn = resolveKernelContext(plugin).tracking.agentEnabled(agent);
  (resolveKernelContext(plugin).host.settings.agents ||= {})[agent] = !!on;
  if (Array.isArray(resolveKernelContext(plugin).host.settings.customTrackingAgents)) {
    for (const entry of resolveKernelContext(plugin).host.settings.customTrackingAgents) {
      if (entry?.id === agent) entry.enabled = !!on;
    }
  }
  if (!on) {
    const order = settingsAgentOrder(resolveKernelContext(plugin).host.settings, "tracking", (id) => resolveKernelContext(plugin).tracking.agentEnabled(id));
    ((resolveKernelContext(plugin).host.settings.ui ||= {}).agentOrders ||= {}).tracking = order.filter((id) => id !== agent).concat(agent);
  }
  await resolveKernelContext(plugin).host.saveSettings();
  refreshAgentWatchers(plugin, { agent });
  if (agent === "muse" && on && !wasOn) {
    new Notice(t("已开启 Muse 追踪：Muse 仅在重启或刷新历史时写入本地缓存，更新后会自动追踪。"), 6000);
  }
  if (resolveKernelContext(plugin).host.app.setting?.activeTab === resolveKernelContext(plugin).ui.settingTab) resolveKernelContext(plugin).ui.settingTab.display();
  resolveKernelContext(plugin).tracking.scanNow(true);
  resolveKernelContext(plugin).ui.refreshUI();
}

export function extStateSig(perm, queue) {
  const p = [...(perm || new Map()).entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([sid, d]) => `${sid}:${d.at || 0}:${d.released ? 1 : 0}:${d.tool || ""}`).join(";");
  const q = [...(queue || new Map()).entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([sid, d]) => `${sid}:${d.reset_at || 0}`).join(";");
  return `${p}|${q}`;
}

export async function refreshExternalState(plugin) {
  if (resolveKernelContext(plugin).tracking.isLocalTrackingEnabled?.() === false) {
    resolveKernelContext(plugin).tracking.extState = { perm: new Map(), queue: new Map(), sig: "" };
    return false;
  }
  if (resolveKernelContext(plugin).tracking._extScanning) return false;
  resolveKernelContext(plugin).tracking._extScanning = true;
  try {
    const [perm, queue] = await Promise.all([
      scanAgentWait({ prev: resolveKernelContext(plugin).tracking.extState?.perm }),
      scanLimitQueue(),
    ]);
    const sig = extStateSig(perm, queue);
    const changed = sig !== (resolveKernelContext(plugin).tracking.extState?.sig || "");
    resolveKernelContext(plugin).tracking.extState = { perm, queue, sig };
    return changed;
  } finally {
    resolveKernelContext(plugin).tracking._extScanning = false;
  }
}

export async function pollExternalState(plugin) {
  if (resolveKernelContext(plugin).host._unloaded || resolveKernelContext(plugin).tracking.isLocalTrackingEnabled?.() === false) return;
  if (await resolveKernelContext(plugin).tracking.refreshExternalState()) {
    if (!resolveKernelContext(plugin).host._unloaded) {
      resolveKernelContext(plugin).ui.refreshUI();
      resolveKernelContext(plugin).tracking.notifySpiral();
    }
  }
}

export function applyExternalState(plugin, session, now = Date.now()) {
  if (!session || !session.sid) return session;
  const perm = resolveKernelContext(plugin).tracking.extState?.perm?.get(session.sid) || null;
  const queue = resolveKernelContext(plugin).tracking.extState?.queue?.get(session.sid) || null;
  if (!perm && !queue && session.state !== "limit") return session;
  const resolved = resolveExternalState({
    baseState: session.state || "idle",
    lastAt: session.lastAt || 0,
    archived: !!resolveKernelContext(plugin).tracking.usage?.hidden?.(session.sid),
    resets: session.resets || 0,
    perm,
    queue,
    now,
  });
  if (resolved.state === session.state && !resolved.permTool && !resolved.queueResetAt) return session;
  return {
    ...session,
    state: resolved.state,
    ...(resolved.permTool ? { permTool: resolved.permTool } : {}),
    ...(resolved.queueResetAt ? { queueResetAt: resolved.queueResetAt } : {}),
  };
}

export function lineProgressInfo(plugin, text, lines, lineIndex, session = null, job = null) {
  if (resolveKernelContext(plugin).host.settings.lineProgress === false) return null;
  if (resolveKernelContext(plugin).delegation.nautilusOwnsLine(text, session, job?.destination !== "background")) return null;
  return buildLineProgressInfo(plugin, text, lines, lineIndex, session, job);
}

export function liveSessions(plugin, { hours = 24 } = {}) {
  if (typeof resolveKernelContext(plugin).tracking.usage?.liveSessions !== "function") return [];
  const since = Date.now() - hours * 3600e3;
  const now = Date.now();
  const list = resolveKernelContext(plugin).tracking.usage.liveSessions({ since, limit: 100 })
    .filter((x) => resolveKernelContext(plugin).tracking.agentEnabled(x.agent))
    .map((x) => resolveKernelContext(plugin).tracking.applyExternalState(x, now));
  const seen = new Set(list.map((x) => x.sid));
  for (const sid of new Set([...(resolveKernelContext(plugin).tracking.extState?.perm?.keys() || []), ...(resolveKernelContext(plugin).tracking.extState?.queue?.keys() || [])])) {
    if (seen.has(sid) || resolveKernelContext(plugin).tracking.usage.hidden(sid)) continue;
    const meta = resolveKernelContext(plugin).tracking.usage.meta.get(sid);
    if (!meta || !resolveKernelContext(plugin).tracking.agentEnabled(meta.agent)) continue;
    if (isDelegatedSession(resolveKernelContext(plugin).tracking.usage, sid, meta.agent)) continue;
    const resolved = resolveKernelContext(plugin).tracking.applyExternalState(meta, now);
    if (resolved.state === "needs-approval" || resolved.state === "queued") {
      list.push(resolved);
      seen.add(sid);
    }
  }
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs)) {
    if (!["running", "needs-approval"].includes(job.state)) continue;
    if (!job.sessionId || seen.has(job.sessionId)) continue;
    if (resolveKernelContext(plugin).tracking.usage.hidden(job.sessionId)) continue;
    const sid = job.sessionId;
    list.push({
      sid, agent: job.agent, title: job.name, text: job.blockText, cwd: job.cwd || resolveKernelContext(plugin).host.vaultPath,
      app: "", state: job.state === "needs-approval" ? "needs-approval" : "run", step: job.step || t("正在启动会话…"),
      lastAt: job.endedAt || job.startedAt, tokens: job.tokens || 0, job, model: job.model,
    });
    seen.add(sid);
  }
  return list.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
}

export function recentSessions(plugin, { days = 7, limit = 100 } = {}) {
  const since = Date.now() - days * 86400000;
  const list = resolveKernelContext(plugin).tracking.usage.sessions({ since, limit: Math.max(200, limit) }).filter((x) => resolveKernelContext(plugin).tracking.agentEnabled(x.agent));
  const bySid = new Map(list.map((x) => [x.sid, x]));
  for (const job of Object.values(resolveKernelContext(plugin).delegation.jobs)) {
    const sid = job.sessionId || job.id;
    if (!resolveKernelContext(plugin).tracking.agentEnabled(job.agent)) continue;
    // 归档了的会话不回到列表里；交接还没认领到会话的不算会话
    if (job.sessionId && resolveKernelContext(plugin).tracking.usage.hidden(job.sessionId)) { bySid.delete(sid); continue; }
    if (job.handoff && !job.sessionId) continue;
    const cur = bySid.get(sid);
    if (job.state === "bound") { if (cur) bySid.set(sid, { ...cur, job }); continue; }
    const row = {
      ...(cur || {}), sid, agent: job.agent,
      title: cur?.clientTitle ? (cur.title || job.name || "") : (job.name || (cur && cur.title) || ""),
      clientTitle: Boolean(cur?.clientTitle),
      text: (cur && cur.text) || job.blockText || "", cwd: job.cwd || (cur && cur.cwd) || resolveKernelContext(plugin).host.vaultPath,
      app: (cur && cur.app) || "", state: job.state === "starting" || job.state === "running" ? "run" : job.state,
      step: job.step || (cur && cur.step) || "", lastAt: job.endedAt || job.startedAt || (cur && cur.lastAt) || 0,
      tokens: job.tokens || (cur && cur.tokens) || 0, job, model: job.model || (cur && cur.model) || "",
      error: job.error, result: job.result,
    };
    bySid.set(sid, row);
  }
  const out = [...bySid.values()].filter((x) => (x.lastAt || 0) >= since);
  return out.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0)).slice(0, limit);
}
