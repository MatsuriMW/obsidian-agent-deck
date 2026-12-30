// Plugin settings, local-config, and per-vault runtime state. SQLite storage lives in local-state-db.js.

import fs from "fs";
import path from "path";
import { normalizeLoadedSettings } from "../constants.js";
import { agentDeckHomeDir, isTempPath, isTestRuntime, pathKey, writeAtomicSync } from "../infra/platform.js";
import { currentLanguage } from "../i18n.js";
import { LOCAL_CONFIG_DERIVED_KEYS, LOCAL_CONFIG_KEYS, RUNTIME_STATE_KEYS, openLocalStateDb, vaultStateKey } from "../tracking/local-state-db.js";
import { syncModelGroups } from "./model-groups.js";
import { projectKey, readSidebarProjectDetail, sidebarProjectKey } from "../projects/folders.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

const LOCAL_SCALAR_CONFIG_KEYS = Object.freeze([
  "cliTerminal",
  "cliOpen",
  "showMenuBar",
  "menuBarHotkey",
  "menuBarHideNautilus",
  "customTrackingAgents",
  "customAcpAgents",
  "lastTaskExportDir",
]);

const PORTABLE_SIDEBAR_FIELDS = Object.freeze([
  "notePath",
  "priority",
  "remark",
  "pinned",
  "hidden",
  "refNotes",
]);

const DREAM_RUNTIME_FIELDS = Object.freeze([
  "lastRun",
  "lastAttempt",
  "lastError",
  "lastConsolidate",
]);

const DREAM_SHARE_RUNTIME_FIELDS = Object.freeze([
  "lastAttempt",
  "lastSuccess",
  "lastError",
]);

function isPlainObject(v) {
  return Boolean(v && typeof v === "object" && !Array.isArray(v));
}

function cloneJson(v) {
  try {
    return JSON.parse(JSON.stringify(v));
  } catch {
    return v;
  }
}

function sortDeep(val) {
  if (Array.isArray(val)) return val.map(sortDeep);
  if (!isPlainObject(val)) return val;
  const out = {};
  for (const key of Object.keys(val).sort()) {
    if (val[key] !== undefined) out[key] = sortDeep(val[key]);
  }
  return out;
}

/** Canonical JSON serializer (sorted keys) so key insertion order never triggers false diffs. */
function stableJson(val) {
  try {
    return JSON.stringify(sortDeep(val));
  } catch {
    return "";
  }
}

function extractPortableSidebarFields(detail, fallbackName = "") {
  if (!isPlainObject(detail)) return null;
  const out = {};
  for (const field of PORTABLE_SIDEBAR_FIELDS) {
    const val = detail[field];
    if (val == null || val === false || val === "") continue;
    if (Array.isArray(val) && val.length === 0) continue;
    out[field] = Array.isArray(val) ? [...val] : val;
  }
  if (!Object.keys(out).length) return null;
  const name = String(detail.name || fallbackName || "").trim();
  if (name) out.name = name;
  return out;
}

function buildSharedByName(projectFolders = {}, localDetails = {}, existingShared = {}) {
  const out = isPlainObject(existingShared) ? cloneJson(existingShared) : {};
  for (const [rawName, rawCwd] of Object.entries(isPlainObject(projectFolders) ? projectFolders : {})) {
    const name = String(rawName || "").trim();
    const cwd = String(rawCwd || "").trim();
    const pkey = projectKey(name);
    if (!name || !cwd || !pkey) continue;
    const probe = { cwd, id: name };
    const localDetail = readSidebarProjectDetail(sidebarProjectKey(probe), probe, localDetails);
    if (!localDetail) continue;
    const portable = extractPortableSidebarFields(localDetail, name);
    if (portable) out[pkey] = portable;
    else delete out[pkey];
  }
  return out;
}

/** Split a full in-memory settings object into SQLite runtime state, SQLite local config, and Vault-shared data.json payload. */
function extractLocalAndSharedSettings(settings = {}) {
  const sharedPayload = isPlainObject(settings) ? cloneJson(settings) : {};
  const runtimePatch = {};
  for (const k of RUNTIME_STATE_KEYS) {
    if (sharedPayload[k] !== undefined) runtimePatch[k] = sharedPayload[k];
    delete sharedPayload[k];
  }

  const localConfigPatch = {};
  localConfigPatch.projectFolders = isPlainObject(sharedPayload.projectFolders) ? cloneJson(sharedPayload.projectFolders) : {};
  delete sharedPayload.projectFolders;

  for (const k of LOCAL_SCALAR_CONFIG_KEYS) {
    if (sharedPayload[k] !== undefined) {
      localConfigPatch[k] = sharedPayload[k];
      delete sharedPayload[k];
    }
  }

  const delegateLocalPaths = {};
  if (isPlainObject(sharedPayload.delegate)) {
    for (const [agent, cfg] of Object.entries(sharedPayload.delegate)) {
      if (!isPlainObject(cfg)) continue;
      const entry = {};
      if (typeof cfg.path === "string" && cfg.path) entry.path = cfg.path;
      if (typeof cfg.cwd === "string" && cfg.cwd) entry.cwd = cfg.cwd;
      if (Array.isArray(cfg.availableModels) && cfg.availableModels.length) entry.availableModels = cloneJson(cfg.availableModels);
      if (Object.keys(entry).length) delegateLocalPaths[agent] = entry;
      delete cfg.path;
      delete cfg.cwd;
      delete cfg.availableModels;
    }
  }
  localConfigPatch.delegateLocalPaths = delegateLocalPaths;

  const dreamLocal = {};
  if (isPlainObject(sharedPayload.dream)) {
    for (const f of DREAM_RUNTIME_FIELDS) {
      if (sharedPayload.dream[f] !== undefined) {
        dreamLocal[f] = sharedPayload.dream[f];
        delete sharedPayload.dream[f];
      }
    }
    if (isPlainObject(sharedPayload.dream.share)) {
      if (sharedPayload.dream.share.path !== undefined) {
        if (typeof sharedPayload.dream.share.path === "string" && sharedPayload.dream.share.path) {
          dreamLocal.sharePath = sharedPayload.dream.share.path;
        }
        delete sharedPayload.dream.share.path;
      }
      const shareRuntime = {};
      for (const f of DREAM_SHARE_RUNTIME_FIELDS) {
        if (sharedPayload.dream.share[f] !== undefined) {
          shareRuntime[f] = sharedPayload.dream.share[f];
          delete sharedPayload.dream.share[f];
        }
      }
      if (Object.keys(shareRuntime).length) dreamLocal.shareRuntime = shareRuntime;
    }
  }
  localConfigPatch.dreamLocal = dreamLocal;

  if (isPlainObject(sharedPayload.ui?.sidebarProjects)) {
    const sp = sharedPayload.ui.sidebarProjects;
    const localDetails = isPlainObject(sp.details) ? cloneJson(sp.details) : {};
    const localOrder = isPlainObject(sp.order) ? cloneJson(sp.order) : {};
    localConfigPatch.sidebarProjectsLocal = {
      folders: Array.isArray(sp.folders) ? [...sp.folders] : [],
      journalLinks: Array.isArray(sp.journalLinks) ? cloneJson(sp.journalLinks) : [],
      order: localOrder,
      details: localDetails,
    };

    const sharedByName = buildSharedByName(localConfigPatch.projectFolders, localDetails, sp.sharedByName);
    const sharedDetails = {};
    for (const [k, v] of Object.entries(localDetails)) {
      if (!k.startsWith("path:") && isPlainObject(v)) sharedDetails[k] = v;
    }
    const sharedOrder = {};
    for (const [group, list] of Object.entries(localOrder)) {
      if (!Array.isArray(list)) continue;
      const nonPath = list.filter((k) => typeof k === "string" && !k.startsWith("path:"));
      if (nonPath.length) sharedOrder[group] = nonPath;
    }
    sharedPayload.ui.sidebarProjects = {
      version: Math.max(3, Number(sp.version) || 0),
      sharedByName,
      ...(Object.keys(sharedDetails).length ? { details: sharedDetails } : {}),
      ...(Object.keys(sharedOrder).length ? { order: sharedOrder } : {}),
    };
  } else {
    localConfigPatch.sidebarProjectsLocal = { folders: [], journalLinks: [], order: {}, details: {} };
  }

  return { runtimePatch, localConfigPatch, sharedPayload };
}

/** Overlay SQLite local config and Vault-shared sidebar metadata onto a settings object in place. */
function applyLocalConfigOverlay(settings, localValues = {}, sharedSidebar = null) {
  if (!isPlainObject(settings)) return settings;
  if (isPlainObject(localValues.projectFolders)) {
    settings.projectFolders = cloneJson(localValues.projectFolders);
  }
  for (const k of LOCAL_SCALAR_CONFIG_KEYS) {
    if (Object.hasOwn(localValues, k) && localValues[k] !== undefined) {
      settings[k] = cloneJson(localValues[k]);
    }
  }
  if (isPlainObject(localValues.delegateLocalPaths)) {
    const delegate = isPlainObject(settings.delegate) ? settings.delegate : (settings.delegate = {});
    for (const [agent, entry] of Object.entries(localValues.delegateLocalPaths)) {
      if (!isPlainObject(entry)) continue;
      const cfg = isPlainObject(delegate[agent]) ? delegate[agent] : (delegate[agent] = {});
      if (typeof entry.path === "string") cfg.path = entry.path;
      if (typeof entry.cwd === "string") cfg.cwd = entry.cwd;
      if (Array.isArray(entry.availableModels)) cfg.availableModels = cloneJson(entry.availableModels);
    }
  }
  if (isPlainObject(localValues.dreamLocal)) {
    const dream = isPlainObject(settings.dream) ? settings.dream : (settings.dream = {});
    const dl = localValues.dreamLocal;
    for (const f of DREAM_RUNTIME_FIELDS) {
      if (Object.hasOwn(dl, f) && dl[f] !== undefined) dream[f] = cloneJson(dl[f]);
    }
    if (typeof dl.sharePath === "string") {
      dream.share = isPlainObject(dream.share) ? dream.share : {};
      dream.share.path = dl.sharePath;
    }
    if (isPlainObject(dl.shareRuntime)) {
      dream.share = isPlainObject(dream.share) ? dream.share : {};
      for (const f of DREAM_SHARE_RUNTIME_FIELDS) {
        if (Object.hasOwn(dl.shareRuntime, f) && dl.shareRuntime[f] !== undefined) {
          dream.share[f] = cloneJson(dl.shareRuntime[f]);
        }
      }
    }
  }

  const localSp = isPlainObject(localValues.sidebarProjectsLocal) ? localValues.sidebarProjectsLocal : null;
  const incomingShared = isPlainObject(sharedSidebar) ? sharedSidebar : (isPlainObject(settings.ui?.sidebarProjects) ? settings.ui.sidebarProjects : null);
  if (localSp || incomingShared) {
    const ui = isPlainObject(settings.ui) ? settings.ui : (settings.ui = {});
    const nextDetails = isPlainObject(localSp?.details) ? cloneJson(localSp.details) : {};
    const hasAuthoritativeShared = Boolean(incomingShared && Object.hasOwn(incomingShared, "sharedByName") && isPlainObject(incomingShared.sharedByName));
    const sharedByName = hasAuthoritativeShared ? cloneJson(incomingShared.sharedByName) : {};
    if (isPlainObject(incomingShared?.details)) {
      for (const [k, v] of Object.entries(incomingShared.details)) {
        if (!k.startsWith("path:") && isPlainObject(v)) nextDetails[k] = cloneJson(v);
      }
    }
    // Project Vault-portable project metadata onto this machine's local folder keys.
    for (const [rawName, rawCwd] of Object.entries(isPlainObject(settings.projectFolders) ? settings.projectFolders : {})) {
      const name = String(rawName || "").trim();
      const cwd = String(rawCwd || "").trim();
      const pkey = projectKey(name);
      if (!name || !cwd || !pkey) continue;
      const sharedEntry = sharedByName[pkey];
      const probe = { cwd, id: name };
      const localKey = sidebarProjectKey(probe);
      const want = pathKey(cwd);
      let matchedKey = localKey;
      if (want) {
        const hitKey = Object.keys(nextDetails).find((k) => k.startsWith("path:") && pathKey(k.slice(5)) === want);
        if (hitKey) matchedKey = hitKey;
      }
      const prev = isPlainObject(nextDetails[matchedKey]) ? nextDetails[matchedKey] : {};
      const merged = { ...prev };
      if (isPlainObject(sharedEntry)) {
        for (const field of PORTABLE_SIDEBAR_FIELDS) {
          if (Object.hasOwn(sharedEntry, field)) merged[field] = cloneJson(sharedEntry[field]);
          else delete merged[field];
        }
        if (Object.keys(merged).length) nextDetails[matchedKey] = merged;
        else delete nextDetails[matchedKey];
      } else if (hasAuthoritativeShared && Object.hasOwn(nextDetails, matchedKey)) {
        for (const field of PORTABLE_SIDEBAR_FIELDS) delete merged[field];
        if (Object.keys(merged).length) nextDetails[matchedKey] = merged;
        else delete nextDetails[matchedKey];
      }
    }

    const nextOrder = isPlainObject(localSp?.order) ? cloneJson(localSp.order) : {};
    if (isPlainObject(incomingShared?.order)) {
      for (const [group, list] of Object.entries(incomingShared.order)) {
        if (!Array.isArray(list)) continue;
        if (!Array.isArray(nextOrder[group])) nextOrder[group] = [...list];
      }
    }
    ui.sidebarProjects = {
      version: Math.max(3, Number(incomingShared?.version) || Number(ui.sidebarProjects?.version) || 0),
      folders: Array.isArray(localSp?.folders) ? [...localSp.folders] : [],
      journalLinks: Array.isArray(localSp?.journalLinks) ? cloneJson(localSp.journalLinks) : [],
      order: nextOrder,
      details: nextDetails,
      ...(hasAuthoritativeShared || Object.keys(sharedByName).length ? { sharedByName } : {}),
    };
  }
  return settings;
}

function hasLegacyLocalPaths(rawData) {
  if (!isPlainObject(rawData)) return false;
  if (isPlainObject(rawData.projectFolders) && Object.keys(rawData.projectFolders).length > 0) return true;
  if (isPlainObject(rawData.delegate)) {
    for (const cfg of Object.values(rawData.delegate)) {
      if (isPlainObject(cfg) && ((typeof cfg.path === "string" && cfg.path) || (typeof cfg.cwd === "string" && cfg.cwd))) return true;
    }
  }
  if (Array.isArray(rawData.customTrackingAgents) && rawData.customTrackingAgents.length > 0) return true;
  if (Array.isArray(rawData.customAcpAgents) && rawData.customAcpAgents.length > 0) return true;
  if (typeof rawData.dream?.share?.path === "string" && rawData.dream.share.path) return true;
  const sp = rawData.ui?.sidebarProjects;
  if (isPlainObject(sp)) {
    if (Array.isArray(sp.journalLinks) && sp.journalLinks.length > 0) return true;
    if (Array.isArray(sp.folders) && sp.folders.length > 0) return true;
    if (isPlainObject(sp.details) && Object.keys(sp.details).some((k) => k.startsWith("path:"))) return true;
    if (isPlainObject(sp.order) && Object.values(sp.order).some((arr) => Array.isArray(arr) && arr.some((k) => typeof k === "string" && k.startsWith("path:")))) return true;
  }
  return false;
}

function hasLegacySplitKeys(rawData) {
  if (!isPlainObject(rawData)) return false;
  if (hasLegacyLocalPaths(rawData)) return true;
  if (RUNTIME_STATE_KEYS.some((k) => Object.hasOwn(rawData, k) && rawData[k] !== undefined)) return true;
  if (LOCAL_SCALAR_CONFIG_KEYS.some((k) => Object.hasOwn(rawData, k) && rawData[k] !== undefined)) return true;
  if (isPlainObject(rawData.delegate)) {
    for (const cfg of Object.values(rawData.delegate)) {
      if (isPlainObject(cfg) && Array.isArray(cfg.availableModels)) return true;
    }
  }
  if (isPlainObject(rawData.dream)) {
    if (DREAM_RUNTIME_FIELDS.some((f) => Object.hasOwn(rawData.dream, f) && rawData.dream[f] !== undefined)) return true;
    if (isPlainObject(rawData.dream.share) && DREAM_SHARE_RUNTIME_FIELDS.some((f) => Object.hasOwn(rawData.dream.share, f) && rawData.dream.share[f] !== undefined)) return true;
  }
  return false;
}

function writePreSplitBackup(dbPath, vaultKey, rawData) {
  if (!dbPath || !isPlainObject(rawData)) return "";
  try {
    const backupDir = path.join(path.dirname(dbPath), "backups");
    const backupFile = path.join(backupDir, `data-pre-split-${vaultKey}.json`);
    if (fs.existsSync(backupFile)) return backupFile;
    fs.mkdirSync(backupDir, { recursive: true });
    writeAtomicSync(backupFile, JSON.stringify(rawData, null, 2));
    if (process.platform !== "win32") {
      try { fs.chmodSync(backupFile, 0o600); } catch { /* ignore */ }
    }
    return backupFile;
  } catch {
    return "";
  }
}

export function initLocalStateDb(plugin, rawData = null) {
  const { host, tracking, delegation } = resolveKernelContext(plugin);
  if (!host?.settings) return null;
  const customPath = String(tracking._stateDbPath || "").trim();
  const shouldOpen = Boolean(customPath)
    || (!isTestRuntime() && Boolean(host.vaultPath) && !isTempPath(host.vaultPath) && fs.existsSync(host.vaultPath));
  if (!shouldOpen) return null;
  const dbPath = customPath || path.join(agentDeckHomeDir(), "state.sqlite");
  const db = openLocalStateDb(dbPath);
  if (!db) return null;
  const vaultKey = vaultStateKey(host.vaultPath || "");
  tracking.localStateDb = db;
  tracking._vaultStateKey = vaultKey;
  tracking._deviceId = db.getOrCreateDeviceId?.() || "";

  const sharedSidebarSnapshot = isPlainObject(rawData?.ui?.sidebarProjects)
    ? cloneJson(rawData.ui.sidebarProjects)
    : (isPlainObject(host.settings.ui?.sidebarProjects) ? cloneJson(host.settings.ui.sidebarProjects) : null);

  const { values: runtimeValues, presentKeys: runtimePresent } = db.getRuntimeState(vaultKey, RUNTIME_STATE_KEYS);
  const { values: localValues, presentKeys: localPresent } = db.getLocalConfig(vaultKey, LOCAL_CONFIG_KEYS);
  const { runtimePatch: extractedRuntime, localConfigPatch: extractedLocal } = extractLocalAndSharedSettings(host.settings);

  if (localPresent.size === 0 && hasLegacyLocalPaths(rawData)) {
    writePreSplitBackup(db.dbPath, vaultKey, rawData);
  }

  const migrateRuntime = {};
  for (const key of RUNTIME_STATE_KEYS) {
    if (runtimePresent.has(key)) {
      host.settings[key] = runtimeValues[key];
    } else if (rawData && Object.hasOwn(rawData, key) && rawData[key] !== undefined && extractedRuntime[key] !== undefined) {
      migrateRuntime[key] = extractedRuntime[key];
    }
  }
  if (Object.keys(migrateRuntime).length) {
    try { db.setRuntimeState(vaultKey, migrateRuntime); } catch { /* ignore */ }
  }

  const mergedLocal = {};
  const migrateLocal = {};
  for (const key of LOCAL_CONFIG_KEYS) {
    if (localPresent.has(key)) {
      mergedLocal[key] = localValues[key];
    } else if (extractedLocal[key] !== undefined) {
      mergedLocal[key] = extractedLocal[key];
      migrateLocal[key] = extractedLocal[key];
    }
  }
  if (Object.keys(migrateLocal).length) {
    try { db.setLocalConfig(vaultKey, migrateLocal); } catch { /* ignore */ }
  }
  if (localPresent.size > 0 || Object.keys(mergedLocal).length > 0) {
    applyLocalConfigOverlay(host.settings, mergedLocal, sharedSidebarSnapshot);
  }

  tracking._needsSharedSave = Boolean(rawData && hasLegacySplitKeys(rawData));
  syncResolvedUiLanguage(plugin, currentLanguage());
  tracking._lastSavedSharedJson = rawData && typeof rawData === "object" ? stableJson(rawData) : "";
  delegation.jobs = isPlainObject(host.settings.jobs) ? host.settings.jobs : (host.settings.jobs = {});
  return db;
}

export function syncResolvedUiLanguage(plugin, lang = currentLanguage()) {
  const { tracking } = resolveKernelContext(plugin);
  const db = tracking?.localStateDb;
  const vaultKey = tracking?._vaultStateKey;
  if (!db?.isOpen?.() || !vaultKey) return false;
  const clean = String(lang || "").trim();
  if (!clean) return false;
  if (!LOCAL_CONFIG_DERIVED_KEYS.includes("resolvedUiLanguage")) return false;
  try {
    db.setLocalConfig(vaultKey, { resolvedUiLanguage: clean });
    return true;
  } catch {
    return false;
  }
}

export function saveRuntimeState(plugin, keys = RUNTIME_STATE_KEYS) {
  const { host, tracking, delegation } = resolveKernelContext(plugin);
  if (!host?.settings) return Promise.resolve(false);
  if (isPlainObject(delegation.jobs)) host.settings.jobs = delegation.jobs;
  else if (!isPlainObject(host.settings.jobs)) host.settings.jobs = {};
  if (tracking.localStateDb?.isOpen?.()) {
    const patch = {};
    for (const k of keys) {
      if (host.settings[k] !== undefined) patch[k] = host.settings[k];
    }
    try {
      tracking.localStateDb.setRuntimeState(tracking._vaultStateKey || vaultStateKey(host.vaultPath || ""), patch);
      return Promise.resolve(true);
    } catch (err) {
      console.error("[agent-deck] runtime state save", err);
    }
  }
  return Promise.resolve(host.saveSettings?.() ?? false);
}

export async function savePluginSettings(plugin, options = {}) {
  const { host, tracking, delegation } = resolveKernelContext(plugin);
  syncModelGroups(host.settings, (agent) => tracking.agentEnabled(agent));
  if (isPlainObject(delegation.jobs)) host.settings.jobs = delegation.jobs;
  else if (!isPlainObject(host.settings.jobs)) host.settings.jobs = {};
  const payload = { ...host.settings, dayCutoff: tracking._standaloneDayCutoff ?? host.settings.dayCutoff };
  if (tracking.localStateDb?.isOpen?.()) {
    const { runtimePatch, localConfigPatch, sharedPayload } = extractLocalAndSharedSettings(payload);
    const vk = tracking._vaultStateKey || vaultStateKey(host.vaultPath || "");
    try {
      tracking.localStateDb.setRuntimeState(vk, runtimePatch);
      tracking.localStateDb.setLocalConfig(vk, localConfigPatch);
    } catch (err) {
      if (options?.strictRuntime) throw err;
      console.error("[agent-deck] runtime state flush", err);
    }
    const sharedJson = stableJson(sharedPayload);
    if (!options?.forceSharedSave && tracking._lastSavedSharedJson && sharedJson === tracking._lastSavedSharedJson) {
      return;
    }
    tracking._savingSharedSettings = true;
    try {
      await host.saveData(sharedPayload);
      tracking._lastSavedSharedJson = sharedJson;
    } finally {
      tracking._savingSharedSettings = false;
    }
    return;
  }
  await host.saveData(payload);
}

/** In-place hot reload of externally synced data.json without breaking object references or clobbering local state. */
export async function applyExternalSettingsChange(plugin) {
  const { host, tracking, delegation } = resolveKernelContext(plugin);
  if (host?._unloaded || tracking?._savingSharedSettings || typeof host?.loadData !== "function") return false;
  const raw = await host.loadData();
  const safeRaw = isPlainObject(raw) ? raw : {};
  const rawJson = stableJson(safeRaw);
  if (tracking._lastSavedSharedJson && rawJson === tracking._lastSavedSharedJson) return false;

  const { settings: normalized } = normalizeLoadedSettings(safeRaw);
  if (tracking.localStateDb?.isOpen?.()) {
    const vk = tracking._vaultStateKey || vaultStateKey(host.vaultPath || "");
    const { values: runtimeValues, presentKeys: runtimePresent } = tracking.localStateDb.getRuntimeState(vk, RUNTIME_STATE_KEYS);
    for (const k of RUNTIME_STATE_KEYS) {
      if (runtimePresent.has(k)) normalized[k] = runtimeValues[k];
      else if (host.settings?.[k] !== undefined) normalized[k] = host.settings[k];
    }
    const { values: localValues, presentKeys: localPresent } = tracking.localStateDb.getLocalConfig(vk, LOCAL_CONFIG_KEYS);
    const localOverlay = {};
    const currentLocal = extractLocalAndSharedSettings(host.settings).localConfigPatch;
    for (const k of LOCAL_CONFIG_KEYS) {
      if (localPresent.has(k)) localOverlay[k] = localValues[k];
      else if (currentLocal[k] !== undefined) localOverlay[k] = currentLocal[k];
    }
    const sharedSidebar = isPlainObject(safeRaw.ui?.sidebarProjects) ? cloneJson(safeRaw.ui.sidebarProjects) : null;
    applyLocalConfigOverlay(normalized, localOverlay, sharedSidebar);
  }

  // Mutate in place so store.cfg / usage.cfg / usage.settings keep pointing at the same object.
  const target = host.settings;
  for (const key of Object.keys(target)) {
    if (!Object.hasOwn(normalized, key)) delete target[key];
  }
  Object.assign(target, normalized);
  delegation.jobs = isPlainObject(target.jobs) ? target.jobs : (target.jobs = {});
  if (tracking.localStateDb?.isOpen?.()) {
    const vk = tracking._vaultStateKey || vaultStateKey(host.vaultPath || "");
    try {
      const updatedSidebar = extractLocalAndSharedSettings(target).localConfigPatch.sidebarProjectsLocal;
      tracking.localStateDb.setLocalConfig(vk, { sidebarProjectsLocal: updatedSidebar });
    } catch { /* best-effort */ }
  }
  tracking._lastSavedSharedJson = rawJson;

  const { ui } = resolveKernelContext(plugin);
  ui.syncCustomAcpAgents?.();
  ui.syncCustomTrackingAgents?.();
  tracking.syncJournalCutoff?.();
  ui.refreshUI?.();
  return true;
}

export function savePluginJobs(plugin) {
  const { host, delegation } = resolveKernelContext(plugin);
  if (isPlainObject(delegation.jobs)) host.settings.jobs = delegation.jobs;
  saveRuntimeState(plugin, ["jobs"]).catch(() => {});
}
