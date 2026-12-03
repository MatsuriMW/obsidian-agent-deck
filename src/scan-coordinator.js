// Agent Deck — session scan, UsageStore/localTracking coordination, model/harness state & external state snapshots.

import fs from "fs";
import path from "path";
import { Notice } from "obsidian";
import {
  AGENTS, AGENT_ORDER, MODEL_CATALOG, clamp, dayKey, defaultModelFor, isDelegatedSession,
} from "./constants.js";
import { agentDeckHomeDir, isTestRuntime } from "./platform.js";
import { RUNTIME_STATE_KEYS, openLocalStateDb, vaultStateKey } from "./local-state-db.js";
import { maybeSaveUsageCacheSqlite } from "./usage-cache.js";
import { applyScanDelta } from "./scan-worker-client.js";
import { AgentUsage, SUMMARY_VERSION } from "./readers.js";
import { recommendPrimaryAgents, settingsAgentOrder } from "./settings/agents.js";
import { syncModelGroups } from "./model-groups.js";
import { detectInstalledHarnesses, applyHarnessDetection, pickDefaultDelegateTarget } from "./harness-detect.js";
import { scanAgentWait, scanLimitQueue, resolveExternalState, buildLineProgressInfo } from "./external-state.js";
import { safeRun } from "./runtime-guard.js";
import { refreshAgentWatchers, closeAllAgentWatchers } from "./agent-watchers.js";
import { readSpiralDayCutoff } from "./spiral-compat.js";
import { vaultConfigDir } from "./host-bridge.js";
import { t } from "./i18n.js";
import * as J from "./journal.js";

const fsp = fs.promises;

export function setLocalTrackingEnabled(plugin, enabled) {
  const next = Boolean(enabled);
  const prev = plugin.isLocalTrackingEnabled();
  plugin._localTrackingEnabled = next;
  if (prev === next) return next;
  if (!next) {
    plugin._timers?.clear?.(plugin._scanTimer);
    clearInterval(plugin._scanTimer);
    plugin._scanTimer = null;
    closeAllAgentWatchers(plugin);
    plugin.menubar?.stop?.();
    if (plugin.usage) {
      plugin.usage.files?.clear?.();
      plugin.usage.meta?.clear?.();
      plugin.usage.titles?.clear?.();
      plugin.usage.dirty = false;
    }
    plugin.extState = { perm: new Map(), queue: new Map(), sig: "" };
    if (plugin.store && typeof plugin.store === "object") {
      clearTimeout(plugin.store.saveTimer);
      plugin.store._saveEpoch = (plugin.store._saveEpoch || 0) + 1;
      plugin.store.dirty = false;
      plugin.store.days = {};
    }
    plugin.refreshUI();
    return next;
  }
  if (!plugin._unloaded) {
    Promise.all([
      plugin.store && plugin.usageFile && typeof plugin.store.load === "function" ? plugin.store.load(plugin.usageFile).catch(() => {}) : Promise.resolve(),
      plugin.usage && plugin.usageCacheFile ? Promise.resolve(plugin.usage.loadCache?.(plugin.usageCacheFile)).catch(() => false) : Promise.resolve(false),
    ])
      .then(() => {
        if (plugin._unloaded || !plugin.isLocalTrackingEnabled()) return;
        refreshAgentWatchers(plugin);
        plugin.scheduleScan();
        if (plugin.settings?.showMenuBar !== false) plugin.menubar?.start?.().catch(() => {});
        return plugin.scanNow(false);
      })
      .catch(() => {});
  }
  plugin.refreshUI();
  return next;
}

export function scheduleScan(plugin) {
  plugin._timers?.clear?.(plugin._scanTimer);
  clearInterval(plugin._scanTimer);
  plugin._scanTimer = null;
  if (plugin.isLocalTrackingEnabled?.() === false) return;
  const sec = clamp(Number(plugin.settings.pollSeconds) || 30, 5, 300);
  const run = () => safeRun("scan:periodic", () => plugin.scanNow(false));
  plugin._scanTimer = typeof plugin._timers?.setInterval === "function" ? plugin._timers.setInterval(run, sec * 1000) : setInterval(run, sec * 1000);
}

export async function initializePrimaryAgents(plugin, { UsageClass = AgentUsage } = {}) {
  if (plugin.settings.primaryAgentsInitialized !== false) return;
  const usage = new UsageClass({ cfg: plugin.settings, settings: plugin.settings, historyAgents: AGENT_ORDER });
  const touched = await usage.scan({ since: Date.now() - 30 * 86400000, strictSince: true });
  if (plugin._unloaded || plugin.settings.primaryAgentsInitialized) return;
  const candidates = {
    files: usage.files,
    meta: new Map([...usage.meta].filter(([, meta]) => plugin.agentEnabled(meta.agent))),
    isDelegatedAway: (sid, agent) => usage?.isDelegatedAway?.(sid, agent) ?? false,
    delegatedOwnerOf: (sid, agent) => usage?.delegatedOwnerOf?.(sid, agent) ?? null,
    t3OwnerOf: (sid) => usage?.t3OwnerOf?.(sid) ?? "",
  };
  const primaries = recommendPrimaryAgents(candidates);
  if (!primaries.length && usage.errors.length) return;
  plugin.settings.primaryAgents = primaries;
  plugin.settings.primaryAgentsInitialized = true;
  for (const key of ["files", "meta", "titles", "subs"]) for (const [id, value] of usage[key]) plugin.usage[key].set(id, value);
  for (const key of ["archived", "archivedClaude", "subagentSids"]) for (const sid of usage[key] || []) plugin.usage[key]?.add(sid);
  if (usage.delegatedOwners?.size) plugin.usage.mergeDelegatedOwners?.(usage.delegatedOwners, touched);
  plugin.usage.dirty = true;
  await plugin.saveSettings();
  if (plugin.app.setting?.activeTab === plugin.settingTab && plugin.settingTab.containerEl?.isConnected) plugin.settingTab.display();
  return touched;
}

export async function scanNow(plugin, force = false, { agent = "", days = 0, manual = false, NoticeClass = Notice } = {}) {
  if (plugin._unloaded || plugin.isLocalTrackingEnabled?.() === false) return { files: 0, days: 0 };
  await plugin._usageReady;
  if (plugin._unloaded || plugin.isLocalTrackingEnabled?.() === false) return { files: 0, days: 0 };
  if (plugin._scanning || (plugin._manualRescan && !manual)) return;
  plugin._scanning = true;
  try {
    const fullScan = !agent && !days;
    if (fullScan) plugin.syncJournalCutoff?.();
    const dayCutoff = plugin.settings.dayCutoff;
    const cutoffChanged = fullScan && plugin._scannedDayCutoff !== undefined && plugin._scannedDayCutoff !== dayCutoff;
    const initialDays = plugin.settings.primaryAgentsInitialized === false ? await plugin.initializePrimaryAgents() : null;
    // First scan after a load: paint what the last session stored before
    // walking the logs, so the panel is not blank for the whole scan.
    if (!plugin._painted) { plugin._painted = true; plugin.refreshUI(); }
    if (fullScan && (force || cutoffChanged)) {
      plugin._rescanMeta = new Map(plugin.usage.meta);
      plugin.usage.files.clear();
      plugin.usage.meta.clear();
      if (plugin.usage.resetTitles) plugin.usage.resetTitles();
      else plugin.usage.titles.clear();
      plugin.usage.delegatedOwners?.clear?.();
      plugin.usage.lastScan = 0;
    }
    const since = days ? Date.now() - days * 86400000 : force || cutoffChanged ? 0 : Math.max(0, (plugin.usage.lastScan || 0) - 60000);
    // A card scan must also recover non-primary history already skipped by
    // incremental parsing. Read it separately, then replace only those files.
    const scoped = !!(agent && days);
    const usage = scoped ? new AgentUsage({ cfg: plugin.settings, settings: { ...plugin.settings, primaryAgents: [agent] } }) : plugin.usage;
    let touched = null;
    let persistedInWorker = false;
    const canUseWorker = !scoped
      && Boolean(plugin.scanWorker)
      && (!isTestRuntime() || Boolean(plugin._enableScanWorker))
      && usage.scan === AgentUsage.prototype.scan;
    if (canUseWorker) {
      try {
        const cleanSettings = JSON.parse(JSON.stringify(plugin.settings || {}));
        for (const k of RUNTIME_STATE_KEYS) delete cleanSettings[k];
        const workerRes = await plugin.scanWorker.scan({
          cfg: cleanSettings,
          settings: cleanSettings,
          historyAgents: Array.isArray(usage.historyAgents) ? usage.historyAgents : [],
          scanOpts: { since, agent, strictSince: !!days, force: Boolean(force || cutoffChanged) },
          dbPath: plugin.localStateDb?.isOpen?.() ? plugin.localStateDb.dbPath : "",
          cutoffChanged,
        });
        if (workerRes?.ok) {
          applyScanDelta(usage, workerRes.delta);
          usage.lastScan = workerRes.lastScan || usage.lastScan;
          usage.errors = Array.isArray(workerRes.errors) ? workerRes.errors : [];
          touched = new Set(workerRes.touched || []);
          persistedInWorker = Boolean(workerRes.persistedInWorker);
          if (persistedInWorker) usage.dirty = false;
        }
      } catch (workerErr) {
        console.warn("[agent-deck] scan worker fallback:", workerErr?.message || workerErr);
      }
    }
    if (!touched) {
      touched = await usage.scan({ since, agent, strictSince: !!days, force: Boolean(force || cutoffChanged) });
    }
    for (const day of initialDays || []) touched.add(day);
    if (plugin._unloaded) return;
    if (fullScan) plugin._scannedDayCutoff = dayCutoff;
    if (scoped) {
      for (const key of ["files", "meta", "titles", "subs"]) for (const [id, value] of usage[key]) plugin.usage[key].set(id, value);
      for (const sid of usage.clientTitles || []) plugin.usage.clientTitles.add(sid);
      for (const sid of usage.customTitles || []) plugin.usage.customTitles.add(sid);
      for (const sid of usage.subagentSids || []) plugin.usage.subagentSids?.add(sid);
      for (const m of usage.meta.values()) {
        if (m?.agent !== agent || !m.sid) continue;
        const directArch = typeof usage._isDirectlyArchived === "function" ? usage._isDirectlyArchived(m.sid) : usage.isArchived(m.sid);
        if (directArch) plugin.usage.archived.add(m.sid);
        else plugin.usage.archived.delete(m.sid);
      }
      if (usage.delegatedOwners?.size) plugin.usage.mergeDelegatedOwners?.(usage.delegatedOwners, touched);
      plugin.usage.errors = [...plugin.usage.errors, ...usage.errors].slice(-20);
      plugin.usage.dirty = true;
    }
    plugin.store.cfg = plugin.settings;
    plugin.store.merge(touched, plugin.usage);
    plugin.store.prune();
    plugin.delegator.resolveHandoffs(plugin.usage);
    plugin.delegator.retryBackgroundResults?.();
    plugin.syncWorkbenchWaves?.().catch((e) => console.error("[agent-deck] wave sync", e));
    if (plugin.localStateDb?.isOpen?.()) {
      if (!persistedInWorker) maybeSaveUsageCacheSqlite(plugin.usage, plugin.localStateDb);
    } else {
      plugin.usage.maybeSaveCache(plugin.usageCacheFile);
    }
    const externalChanged = await plugin.refreshExternalState?.().catch(() => {});
    plugin.refreshUI();
    if (manual || touched.size || externalChanged || cutoffChanged) plugin.notifySpiral?.();
    if (!manual) plugin.journalSync.run().catch((e) => console.error("[agent-deck] journal sync", e));
    if (!scoped) {
      refreshAgentWatchers(plugin, { agents: ["cursor", "trae"], onlyMissing: true });
      plugin.maybePromptCursorHooks?.().catch(() => {});
      plugin.maybePromptTraeHooks?.().catch(() => {});
    }
    const result = { files: plugin.usage.files.size, days: touched.size };
    if (force && !manual) new NoticeClass(t("Agent Deck：读到 {files} 个日志，{days} 天有内容", result), 4000);
    if (agent && days) new NoticeClass(t("{name}：最近 {days} 天的会话已扫描", { name: AGENTS[agent].name, days }), 4000);
    return result;
  } catch (e) {
    console.error("[agent-deck] scan", e);
    plugin.notice(t("扫描会话失败：{error}", { error: e && e.message || e }), 8000);
  } finally {
    plugin._rescanMeta = null;
    plugin._scanning = false;
  }
}

export async function rebuildUsage(plugin) {
  plugin.store.days = {};
  plugin.store.imported = {};
  plugin.usage.files.clear();
  plugin.usage.meta.clear();
  if (plugin.usage.resetTitles) plugin.usage.resetTitles();
  else plugin.usage.titles.clear();
  plugin.usage.delegatedOwners?.clear?.();
  await plugin.store.save();
  await plugin.scanNow(true);
  new Notice(t("Agent Deck：历史已重算"));
}

export async function rescanAndLog(plugin) {
  if (plugin._manualRescan || plugin._scanning) return plugin.notice(t("正在扫描或整理会话…"));
  plugin._manualRescan = true;
  let progress;
  try {
    progress = new Notice(t("正在扫描或整理会话…"), 0);
    await Promise.all([plugin.journalSync._running, plugin.autoLog?._running]);
    const scan = await plugin.scanNow(true, { manual: true });
    if (!scan || plugin._unloaded) return;
    const summary = t("Agent Deck：读到 {files} 个日志，{days} 天有内容", scan);
    const synced = plugin.settings.journalAutoWrite !== false ? await plugin.journalSync.run({ force: true }) : null;
    if (plugin._unloaded) return;
    if (plugin.settings.journalAutoWrite === false) {
      plugin.notice(summary + "\n" + t("日记写入已关闭，只重扫了会话"), 6000);
      return;
    }
    const result = await plugin.logNowWithMarkerGuard({ notify: false });
    if (plugin._unloaded) return;
    const n = result.updated === false ? 0 : result.changes.length;
    const updated = result.updated || synced?.updated;
    const error = result.error || synced?.error;
    const changes = n ? t("整理进日记 {n} 处", { n }) : updated ? t("已更新日记里的会话记录") : t("没有新的会话内容需要整理");
    const status = error ? [n || updated ? changes : "", t("日记整理遇到问题：{error}", { error })].filter(Boolean).join("\n") : changes;
    plugin.notice(summary + "\n" + status, 8000);
  } catch (e) {
    console.error("[agent-deck] rescan", e);
    plugin.notice(t("日记整理遇到问题：{error}", { error: e?.message || e }), 8000);
  } finally {
    progress?.hide();
    plugin._manualRescan = false;
  }
}

export async function importNautilus(plugin, manual = false) {
  if (!manual && !plugin.isLocalTrackingEnabled()) return;
  const cfgDir = vaultConfigDir(plugin.app);
  let dir = path.join(plugin.vaultPath, cfgDir, "plugins", "nautilus-spiral");
  if (cfgDir !== ".obsidian" && !fs.existsSync(path.join(dir, "ai-usage.json"))) {
    dir = path.join(plugin.vaultPath, ".obsidian", "plugins", "nautilus-spiral");
  }
  let raw;
  try { raw = await fsp.readFile(path.join(dir, "ai-usage.json"), "utf8"); } catch { if (manual) new Notice(t("没有找到螺旋日程的 ai-usage.json")); return; }
  let src;
  try { src = JSON.parse(raw); } catch { if (manual) new Notice(t("螺旋日程的 ai-usage.json 解析失败")); return; }
  const days = src.days || {};
  let added = 0;
  for (const [key, day] of Object.entries(days)) {
    if (!day || typeof day !== "object") continue;
    if (plugin.store.days[key]) continue;
    plugin.store.days[key] = {
      ...day,
      by: day.by || (day.wall != null ? { claude: { wall: day.wall, agent: day.agent, out: day.out, segs: day.segs } } : {}),
      list: (day.list || []).map((x) => ({ ...x, agent: x.agent || "claude" })),
      imported: "nautilus",
    };
    added++;
  }
  plugin.store.imported = { ...(plugin.store.imported || {}), nautilus: Date.now() };
  await plugin.store.save();
  if (manual || added) new Notice(t("Agent Deck：从螺旋日程导入 {days} 天历史", { days: added }));
  plugin.refreshUI();
}

export function recoverJobs(plugin) {
  for (const job of Object.values(plugin.jobs)) {
    if (job.state === "done" && job.linkWritten && !job.resultWritten) {
      plugin.delegator.writeResult(job).catch((e) => console.error("[agent-deck] recover result", e));
      continue;
    }
    if (!["starting", "running", "needs-approval"].includes(job.state)) continue;
    if (job.handoff) continue;   // 交接中的任务不归插件进程管，扫描时照样认领
    if (plugin.delegator.runners.has(job.id)) continue;
    const meta = job.sessionId ? plugin.usage.meta.get(job.sessionId) : null;
    if (job.transport === "acp") {
      // ACP sub-processes do not survive plugin/Obsidian reloads.
      if (meta?.state === "wait") {
        job.state = "done";
        job.step = meta.step || job.step || "";
        job.tokens = (meta.out || 0) + (meta.fresh || 0);
        job.endedAt = job.endedAt || meta.lastAt || Date.now();
        plugin.saveJobs();
        plugin.delegator.writeResult(job).catch(() => {});
      } else {
        job.state = "error";
        job.error = (meta?.state === "error" && meta.err) ? meta.err : t("插件重载后 ACP 进程已结束");
        job.endedAt = Date.now();
        plugin.saveJobs();
      }
      continue;
    }
    if (meta && meta.lastAt) {
      job.state = meta.state === "run" ? "running" : (meta.state === "error" ? "error" : "done");
      job.step = meta.step || job.step || "";
      job.tokens = (meta.out || 0) + (meta.fresh || 0);
      plugin.saveJobs();
      if (job.state === "done") plugin.delegator.writeResult(job).catch(() => {});
    } else if (Date.now() - (job.startedAt || 0) > 60000) {
      job.state = "error";
      job.error = t("插件重载后没有接上这个会话");
      job.endedAt = Date.now();
      plugin.saveJobs();
    }
  }
  plugin.syncWorkbenchWaves?.().catch((e) => console.error("[agent-deck] wave recover", e));
  plugin.refreshUI();
}

export function cleanJobs(plugin) {
  const cutoff = Date.now() - 7 * 86400000;
  for (const [id, job] of Object.entries(plugin.jobs)) if (job.endedAt && job.endedAt < cutoff) delete plugin.jobs[id];
  const waves = plugin.settings.workbenchWaves || {};
  for (const [id, wave] of Object.entries(waves)) {
    if (wave && ["done", "error", "cancelled"].includes(wave.state) && (wave.updatedAt || wave.createdAt || 0) < cutoff) {
      delete waves[id];
    }
  }
  saveRuntimeState(plugin, ["jobs", "workbenchWaves"]).catch(() => {});
  plugin.refreshUI();
}

export function spiralJournalCutoff(plugin) {
  return readSpiralDayCutoff(plugin.app);
}

export function effectiveDayCutoff(plugin) {
  const raw = readSpiralDayCutoff(plugin.app) ?? plugin._standaloneDayCutoff ?? plugin.settings?.dayCutoff;
  return Number.isFinite(raw) && raw >= 0 && raw < 24 ? raw : 0;
}

export function syncJournalCutoff(plugin) {
  plugin.settings.dayCutoff = effectiveDayCutoff(plugin);
  J.setDayOffset(plugin.settings.dayCutoff * 60);
}

export async function setStandaloneDayCutoff(plugin, value) {
  plugin._standaloneDayCutoff = value;
  await plugin.saveSettings();
  await plugin.scanNow(false);
}

export function notifySpiral(plugin) {
  plugin.app?.workspace?.trigger?.("agent-deck:sessions-changed");
  plugin.clientBridge?.notify?.();
}

export function initLocalStateDb(plugin, rawData = null) {
  if (!plugin?.settings) return null;
  const customPath = String(plugin._stateDbPath || "").trim();
  const shouldOpen = Boolean(customPath)
    || (!isTestRuntime() && Boolean(plugin.vaultPath) && fs.existsSync(plugin.vaultPath));
  if (!shouldOpen) return null;
  const dbPath = customPath || path.join(agentDeckHomeDir(), "state.sqlite");
  const db = openLocalStateDb(dbPath);
  if (!db) return null;
  const vaultKey = vaultStateKey(plugin.vaultPath || "");
  plugin.localStateDb = db;
  plugin._vaultStateKey = vaultKey;

  const { values, presentKeys } = db.getRuntimeState(vaultKey, RUNTIME_STATE_KEYS);
  const migrate = {};
  for (const key of RUNTIME_STATE_KEYS) {
    if (presentKeys.has(key)) {
      plugin.settings[key] = values[key];
    } else if (rawData && Object.hasOwn(rawData, key) && rawData[key] !== undefined) {
      migrate[key] = plugin.settings[key];
    }
  }
  if (Object.keys(migrate).length) {
    try { db.setRuntimeState(vaultKey, migrate); } catch { /* ignore */ }
  }
  plugin.jobs = plugin.settings.jobs && typeof plugin.settings.jobs === "object" && !Array.isArray(plugin.settings.jobs)
    ? plugin.settings.jobs
    : (plugin.settings.jobs = {});
  return db;
}

export function saveRuntimeState(plugin, keys = RUNTIME_STATE_KEYS) {
  if (!plugin?.settings) return Promise.resolve(false);
  if (plugin.jobs && typeof plugin.jobs === "object") plugin.settings.jobs = plugin.jobs;
  else if (!plugin.settings.jobs || typeof plugin.settings.jobs !== "object") plugin.settings.jobs = {};
  if (plugin.localStateDb?.isOpen?.()) {
    const patch = {};
    for (const k of keys) {
      if (plugin.settings[k] !== undefined) patch[k] = plugin.settings[k];
    }
    try {
      plugin.localStateDb.setRuntimeState(plugin._vaultStateKey || vaultStateKey(plugin.vaultPath || ""), patch);
      return Promise.resolve(true);
    } catch (err) {
      console.error("[agent-deck] runtime state save", err);
    }
  }
  return plugin.saveSettings?.() ?? Promise.resolve(false);
}

export async function savePluginSettings(plugin) {
  syncModelGroups(plugin.settings, (agent) => plugin.agentEnabled(agent));
  if (plugin.jobs && typeof plugin.jobs === "object") plugin.settings.jobs = plugin.jobs;
  else if (!plugin.settings.jobs || typeof plugin.settings.jobs !== "object") plugin.settings.jobs = {};
  const payload = { ...plugin.settings, dayCutoff: plugin._standaloneDayCutoff ?? plugin.settings.dayCutoff };
  if (plugin.localStateDb?.isOpen?.()) {
    const runtimePatch = {};
    for (const k of RUNTIME_STATE_KEYS) {
      if (payload[k] !== undefined) runtimePatch[k] = payload[k];
      delete payload[k];
    }
    try {
      plugin.localStateDb.setRuntimeState(plugin._vaultStateKey || vaultStateKey(plugin.vaultPath || ""), runtimePatch);
    } catch (err) {
      console.error("[agent-deck] runtime state flush", err);
    }
  }
  await plugin.saveData(payload);
}

export function savePluginJobs(plugin) {
  if (plugin.jobs && typeof plugin.jobs === "object") plugin.settings.jobs = plugin.jobs;
  saveRuntimeState(plugin, ["jobs"]).catch(() => {});
}

export function allModels(plugin, custom) {
  const dynamic = Object.values(plugin.settings.delegate || {}).flatMap((cfg) => (Array.isArray(cfg?.availableModels) ? cfg.availableModels : []));
  const list = [...MODEL_CATALOG, ...dynamic, ...(custom || plugin.settings.models.custom || [])];
  const seen = new Set();
  const out = [];
  for (const m of list) if (m && m.id && !seen.has(m.id)) { seen.add(m.id); out.push(m); }
  const order = plugin.settings.models.order || [];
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
export function modelEnabled(plugin, id) { return (plugin.settings.models.enabled || []).includes(id); }
export function modelLabel(plugin, id) { const m = modelById(plugin, id); return m ? m.name : (id || ""); }

export function primaryAgents(plugin) { return (plugin.settings?.primaryAgents || []).filter((x) => AGENTS[x]).slice(0, 3); }
export function isPrimary(plugin, agent) { return primaryAgents(plugin).includes(agent); }
export function agentEnabled(plugin, agent) { return isPrimary(plugin, agent) || (plugin.settings?.agents || {})[agent] !== false; }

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
  if (plugin._unloaded || !plugin.settings) return null;
  const fmt = String(format || "YYYY_MM_DD");
  const mapKey = (k) => {
    const m = /^(\d{4})_(\d{2})_(\d{2})$/.exec(String(k || ""));
    return m ? fmt.replace("YYYY", m[1]).replace("MM", m[2]).replace("DD", m[3]) : String(k || "");
  };
  const effectiveCutoff = effectiveDayCutoff(plugin);
  const offsetMin = Math.round(effectiveCutoff * 60);
  const days = {};
  for (const [k, raw] of Object.entries(plugin.store?.days || {})) {
    if (raw) days[mapKey(k)] = shiftDayForSpiral(raw, offsetMin);
  }
  const today = dayKey(Date.now(), { ...plugin.settings, dayCutoff: effectiveCutoff });
  const liveToday = plugin.usage?.summary?.(today);
  if (liveToday) days[mapKey(today)] = shiftDayForSpiral(liveToday, offsetMin);
  return {
    source: "agent-deck",
    agents: agentCatalog(),
    enabledAgents: AGENT_ORDER.filter((id) => plugin.agentEnabled(id)),
    days,
    ver: plugin.store?.summary || SUMMARY_VERSION,
  };
}

export function defaultTarget(plugin) { return pickDefaultDelegateTarget(plugin.settings, plugin.settings.delegate?.target); }

export function detectedHarnesses(plugin, { refresh = false } = {}) {
  if (refresh || !plugin._detectedHarnesses) {
    plugin._detectedHarnesses = detectInstalledHarnesses({ cfg: plugin.settings });
  }
  return plugin._detectedHarnesses;
}

export async function redetectHarnesses(plugin, { scan = true, notify = true } = {}) {
  const res = applyHarnessDetection(plugin.settings, {
    mode: "redetect",
    detection: plugin.detectedHarnesses({ refresh: true }),
  });
  if (!plugin.settings.primaryAgents.length && plugin.usage?.meta?.size) {
    const candidates = {
      files: plugin.usage.files,
      meta: new Map([...plugin.usage.meta].filter(([, meta]) => plugin.agentEnabled(meta.agent))),
      isDelegatedAway: (sid, agent) => plugin.usage?.isDelegatedAway?.(sid, agent) ?? false,
      delegatedOwnerOf: (sid, agent) => plugin.usage?.delegatedOwnerOf?.(sid, agent) ?? null,
      t3OwnerOf: (sid) => plugin.usage?.t3OwnerOf?.(sid) ?? "",
    };
    const primaries = recommendPrimaryAgents(candidates);
    if (primaries.length) plugin.settings.primaryAgents = primaries;
  }
  await plugin.saveSettings();
  refreshAgentWatchers(plugin);
  if (plugin.app.setting?.activeTab === plugin.settingTab && plugin.settingTab.containerEl?.isConnected) {
    plugin.settingTab.display();
  }
  plugin.refreshUI();
  if (notify) {
    const names = res.installed.map((id) => AGENTS[id]?.short || id).join("、");
    const off = AGENT_ORDER.length - res.installed.length;
    const msg = res.installed.length
      ? t("已检测到 {n} 个 Harness：{names}（其余 {off} 个已关闭）", { n: res.installed.length, names, off })
      : t("未检测到已安装的 Harness，可在「记录 → 来源与扫描」手动开启");
    plugin.notice(msg, 6000);
  }
  if (scan && res.installed.length) {
    const needForce = (res.added?.length || 0) > 0 || (res.removed?.length || 0) > 0;
    plugin.scanNow(needForce).catch(() => {});
  }
  return res;
}

export function defaultModel(plugin, agent) {
  return defaultModelFor(plugin.settings, agent);
}

export async function togglePrimary(plugin, agent) {
  if (!AGENTS[agent]) return;
  plugin.settings.primaryAgentsInitialized = true;
  const list = plugin.primaryAgents();
  const i = list.indexOf(agent);
  if (i >= 0) list.splice(i, 1);
  else {
    list.push(agent);
    if (list.length > 3) list.shift();
  }
  plugin.settings.primaryAgents = list.length ? list : [agent];
  (plugin.settings.agents ||= {})[agent] = true;
  await plugin.saveSettings();
  refreshAgentWatchers(plugin, { agent });
  if (plugin.app.setting?.activeTab === plugin.settingTab) plugin.settingTab.display();
  plugin.scanNow(true);
  plugin.refreshUI();
  new Notice(t("Agent Deck 主力：{agents}", { agents: plugin.settings.primaryAgents.map((x) => AGENTS[x].short).join(" + ") }));
}

export async function setAgentEnabled(plugin, agent, on) {
  if (plugin.isPrimary(agent) && !on) { new Notice(t("主力 Agent 不能关掉；先把主力换掉")); return; }
  const wasOn = plugin.agentEnabled(agent);
  (plugin.settings.agents ||= {})[agent] = !!on;
  if (Array.isArray(plugin.settings.customTrackingAgents)) {
    for (const entry of plugin.settings.customTrackingAgents) {
      if (entry?.id === agent) entry.enabled = !!on;
    }
  }
  if (!on) {
    const order = settingsAgentOrder(plugin.settings, "tracking", (id) => plugin.agentEnabled(id));
    ((plugin.settings.ui ||= {}).agentOrders ||= {}).tracking = order.filter((id) => id !== agent).concat(agent);
  }
  await plugin.saveSettings();
  refreshAgentWatchers(plugin, { agent });
  if (agent === "muse" && on && !wasOn) {
    new Notice(t("已开启 Muse 追踪：Muse 仅在重启或刷新历史时写入本地缓存，更新后会自动追踪。"), 6000);
  }
  if (plugin.app.setting?.activeTab === plugin.settingTab) plugin.settingTab.display();
  plugin.scanNow(true);
  plugin.refreshUI();
}

export function extStateSig(perm, queue) {
  const p = [...(perm || new Map()).entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([sid, d]) => `${sid}:${d.at || 0}:${d.released ? 1 : 0}:${d.tool || ""}`).join(";");
  const q = [...(queue || new Map()).entries()].sort((a, b) => a[0].localeCompare(b[0]))
    .map(([sid, d]) => `${sid}:${d.reset_at || 0}`).join(";");
  return `${p}|${q}`;
}

export async function refreshExternalState(plugin) {
  if (plugin.isLocalTrackingEnabled?.() === false) {
    plugin.extState = { perm: new Map(), queue: new Map(), sig: "" };
    return false;
  }
  if (plugin._extScanning) return false;
  plugin._extScanning = true;
  try {
    const [perm, queue] = await Promise.all([
      scanAgentWait({ prev: plugin.extState?.perm }),
      scanLimitQueue(),
    ]);
    const sig = extStateSig(perm, queue);
    const changed = sig !== (plugin.extState?.sig || "");
    plugin.extState = { perm, queue, sig };
    return changed;
  } finally {
    plugin._extScanning = false;
  }
}

export async function pollExternalState(plugin) {
  if (plugin._unloaded || plugin.isLocalTrackingEnabled?.() === false) return;
  if (await plugin.refreshExternalState()) {
    if (!plugin._unloaded) {
      plugin.refreshUI();
      plugin.notifySpiral();
    }
  }
}

export function applyExternalState(plugin, session, now = Date.now()) {
  if (!session || !session.sid) return session;
  const perm = plugin.extState?.perm?.get(session.sid) || null;
  const queue = plugin.extState?.queue?.get(session.sid) || null;
  if (!perm && !queue && session.state !== "limit") return session;
  const resolved = resolveExternalState({
    baseState: session.state || "idle",
    lastAt: session.lastAt || 0,
    archived: !!plugin.usage?.hidden?.(session.sid),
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
  if (plugin.settings.lineProgress === false) return null;
  if (plugin.nautilusOwnsLine(text, session, job?.destination !== "background")) return null;
  return buildLineProgressInfo(plugin, text, lines, lineIndex, session, job);
}

export function liveSessions(plugin, { hours = 24 } = {}) {
  if (typeof plugin.usage?.liveSessions !== "function") return [];
  const since = Date.now() - hours * 3600e3;
  const now = Date.now();
  const list = plugin.usage.liveSessions({ since, limit: 100 })
    .filter((x) => plugin.agentEnabled(x.agent))
    .map((x) => plugin.applyExternalState(x, now));
  const seen = new Set(list.map((x) => x.sid));
  for (const sid of new Set([...(plugin.extState?.perm?.keys() || []), ...(plugin.extState?.queue?.keys() || [])])) {
    if (seen.has(sid) || plugin.usage.hidden(sid)) continue;
    const meta = plugin.usage.meta.get(sid);
    if (!meta || !plugin.agentEnabled(meta.agent)) continue;
    if (isDelegatedSession(plugin.usage, sid, meta.agent)) continue;
    const resolved = plugin.applyExternalState(meta, now);
    if (resolved.state === "needs-approval" || resolved.state === "queued") {
      list.push(resolved);
      seen.add(sid);
    }
  }
  for (const job of Object.values(plugin.jobs)) {
    if (!["running", "needs-approval"].includes(job.state)) continue;
    if (!job.sessionId || seen.has(job.sessionId)) continue;
    if (plugin.usage.hidden(job.sessionId)) continue;
    const sid = job.sessionId;
    list.push({
      sid, agent: job.agent, title: job.name, text: job.blockText, cwd: job.cwd || plugin.vaultPath,
      app: "", state: job.state === "needs-approval" ? "needs-approval" : "run", step: job.step || t("正在启动会话…"),
      lastAt: job.endedAt || job.startedAt, tokens: job.tokens || 0, job, model: job.model,
    });
    seen.add(sid);
  }
  return list.sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0));
}

export function recentSessions(plugin, { days = 7, limit = 100 } = {}) {
  const since = Date.now() - days * 86400000;
  const list = plugin.usage.sessions({ since, limit: Math.max(200, limit) }).filter((x) => plugin.agentEnabled(x.agent));
  const bySid = new Map(list.map((x) => [x.sid, x]));
  for (const job of Object.values(plugin.jobs)) {
    const sid = job.sessionId || job.id;
    if (!plugin.agentEnabled(job.agent)) continue;
    // 归档了的会话不回到列表里；交接还没认领到会话的不算会话
    if (job.sessionId && plugin.usage.hidden(job.sessionId)) { bySid.delete(sid); continue; }
    if (job.handoff && !job.sessionId) continue;
    const cur = bySid.get(sid);
    if (job.state === "bound") { if (cur) bySid.set(sid, { ...cur, job }); continue; }
    const row = {
      ...(cur || {}), sid, agent: job.agent,
      title: cur?.clientTitle ? (cur.title || job.name || "") : (job.name || (cur && cur.title) || ""),
      clientTitle: Boolean(cur?.clientTitle),
      text: (cur && cur.text) || job.blockText || "", cwd: job.cwd || (cur && cur.cwd) || plugin.vaultPath,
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
