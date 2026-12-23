// Plugin settings and per-vault runtime state. SQLite storage lives in local-state-db.js.

import fs from "fs";
import path from "path";
import { agentDeckHomeDir, isTestRuntime } from "./infra/platform.js";
import { RUNTIME_STATE_KEYS, openLocalStateDb, vaultStateKey } from "./local-state-db.js";
import { syncModelGroups } from "./model-groups.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

export function initLocalStateDb(plugin, rawData = null) {
  const { host, tracking, delegation } = resolveKernelContext(plugin);
  if (!host?.settings) return null;
  const customPath = String(tracking._stateDbPath || "").trim();
  const shouldOpen = Boolean(customPath)
    || (!isTestRuntime() && Boolean(host.vaultPath) && fs.existsSync(host.vaultPath));
  if (!shouldOpen) return null;
  const dbPath = customPath || path.join(agentDeckHomeDir(), "state.sqlite");
  const db = openLocalStateDb(dbPath);
  if (!db) return null;
  const vaultKey = vaultStateKey(host.vaultPath || "");
  tracking.localStateDb = db;
  tracking._vaultStateKey = vaultKey;

  const { values, presentKeys } = db.getRuntimeState(vaultKey, RUNTIME_STATE_KEYS);
  const migrate = {};
  for (const key of RUNTIME_STATE_KEYS) {
    if (presentKeys.has(key)) {
      host.settings[key] = values[key];
    } else if (rawData && Object.hasOwn(rawData, key) && rawData[key] !== undefined) {
      migrate[key] = host.settings[key];
    }
  }
  if (Object.keys(migrate).length) {
    try { db.setRuntimeState(vaultKey, migrate); } catch { /* ignore */ }
  }
  delegation.jobs = host.settings.jobs && typeof host.settings.jobs === "object" && !Array.isArray(host.settings.jobs)
    ? host.settings.jobs
    : (host.settings.jobs = {});
  return db;
}

export function saveRuntimeState(plugin, keys = RUNTIME_STATE_KEYS) {
  const { host, tracking, delegation } = resolveKernelContext(plugin);
  if (!host?.settings) return Promise.resolve(false);
  if (delegation.jobs && typeof delegation.jobs === "object") host.settings.jobs = delegation.jobs;
  else if (!host.settings.jobs || typeof host.settings.jobs !== "object") host.settings.jobs = {};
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
  return host.saveSettings?.() ?? Promise.resolve(false);
}

export async function savePluginSettings(plugin, options = {}) {
  const { host, tracking, delegation } = resolveKernelContext(plugin);
  syncModelGroups(host.settings, (agent) => tracking.agentEnabled(agent));
  if (delegation.jobs && typeof delegation.jobs === "object") host.settings.jobs = delegation.jobs;
  else if (!host.settings.jobs || typeof host.settings.jobs !== "object") host.settings.jobs = {};
  const payload = { ...host.settings, dayCutoff: tracking._standaloneDayCutoff ?? host.settings.dayCutoff };
  if (tracking.localStateDb?.isOpen?.()) {
    const runtimePatch = {};
    for (const k of RUNTIME_STATE_KEYS) {
      if (payload[k] !== undefined) runtimePatch[k] = payload[k];
      delete payload[k];
    }
    try {
      tracking.localStateDb.setRuntimeState(tracking._vaultStateKey || vaultStateKey(host.vaultPath || ""), runtimePatch);
    } catch (err) {
      if (options?.strictRuntime) throw err;
      console.error("[agent-deck] runtime state flush", err);
    }
  }
  await host.saveData(payload);
}

export function savePluginJobs(plugin) {
  const { host, delegation } = resolveKernelContext(plugin);
  if (delegation.jobs && typeof delegation.jobs === "object") host.settings.jobs = delegation.jobs;
  saveRuntimeState(plugin, ["jobs"]).catch(() => {});
}
