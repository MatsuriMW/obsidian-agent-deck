// Agent Deck — filesystem watchers and IDE Hook installation/prompt lifecycle.

import fs from "fs";
import path from "path";
import { Notice } from "obsidian";
import {
  cursorEventsDir, installCursorHooks as installCursorHooksHelper, uninstallCursorHooks as uninstallCursorHooksHelper,
  traeEventsDir, installTraeHooks as installTraeHooksHelper, uninstallTraeHooks as uninstallTraeHooksHelper,
  grokBotPersistenceDir, museCacheDir,
} from "./readers.js";
import { listCustomTrackingAgents, resolveCustomTrackingPath } from "./custom-tracking.js";
import { t } from "./i18n.js";

const HOOK_AGENT_SPECS = {
  trae: {
    agent: "trae",
    promptedKey: "traeHooksPrompted",
    promptingKey: "_promptingTraeHooks",
    noticeKey: "_traePromptNotice",
    statusFn: (p) => p.traeHooksStatus(),
    runningFn: (p) => p.isTraeRunning(),
    installHelper: installTraeHooksHelper,
    uninstallHelper: uninstallTraeHooksHelper,
    installOnPlugin: (p) => p.installTraeHooks(),
    watchFn: (p) => p.watchTraeEvents(),
    installedMsg: (res) => t("Trae Hooks 已安装：{path}（请在 Trae 设置 → Hooks 开启「全局 Hooks」）", { path: res.hooksPath }),
    removedMsg: () => t("已从 Trae 配置移除 Agent Deck Hooks"),
    outdatedPrompt: () => t("检测到已打开 Trae：需要更新 Trae Hooks 吗？更新后即可继续追踪 Trae 对话。"),
    freshPrompt: () => t("检测到已打开 Trae：要安装 Trae Hooks 吗？安装后即可自动追踪 Trae 对话。"),
  },
  cursor: {
    agent: "cursor",
    promptedKey: "cursorHooksPrompted",
    promptingKey: "_promptingCursorHooks",
    noticeKey: "_cursorPromptNotice",
    statusFn: (p) => p.cursorHooksStatus(),
    runningFn: (p) => p.isCursorRunning(),
    installHelper: installCursorHooksHelper,
    uninstallHelper: uninstallCursorHooksHelper,
    installOnPlugin: (p) => p.installCursorHooks(),
    watchFn: (p) => p.watchCursorEvents(),
    installedMsg: (res) => t("Cursor Hooks 已安装：{path}", { path: res.hooksPath }),
    removedMsg: () => t("已从 Cursor 配置移除 Agent Deck Hooks"),
    outdatedPrompt: () => t("检测到已打开 Cursor：需要更新 Cursor Hooks 吗？更新后即可继续追踪 Cursor 对话。"),
    freshPrompt: () => t("检测到已打开 Cursor：要安装 Cursor Hooks 吗？安装后即可自动追踪 Cursor 对话。"),
  },
};

export function closeAgentWatcher(plugin, key) {
  const timerKey = `_${key}WatchTimer`;
  const watcherKey = `_${key}Watcher`;
  clearTimeout(plugin[timerKey]);
  plugin[timerKey] = null;
  try { plugin[watcherKey]?.close(); } catch { /* already closed */ }
  plugin[watcherKey] = null;
}

export function watchAgentDir(plugin, key, dir, agent) {
  if (!dir || !fs.existsSync(dir)) return;
  const timerKey = `_${key}WatchTimer`;
  const watcherKey = `_${key}Watcher`;
  const schedule = () => {
    if (plugin._unloaded) return;
    clearTimeout(plugin[timerKey]);
    plugin[timerKey] = setTimeout(() => {
      if (plugin._unloaded) return;
      if (plugin._scanning) return schedule();
      Promise.resolve(plugin.scanNow(false, { agent })).catch(() => {});
    }, 350);
  };
  try {
    plugin[watcherKey] = fs.watch(dir, { persistent: false }, schedule);
  } catch { /* ignore unsupported fs.watch */ }
}

export function watchCursorEvents(plugin) {
  closeAgentWatcher(plugin, "cursor");
  if (plugin._unloaded || plugin.isLocalTrackingEnabled?.() === false || !plugin.agentEnabled("cursor")) return;
  try {
    const st = plugin.cursorHooksStatus();
    if (st.installed && st.outdated) installCursorHooksHelper();
  } catch { /* ignore hook refresh errors */ }
  watchAgentDir(plugin, "cursor", cursorEventsDir(), "cursor");
}

export function closeCursorWatcher(plugin) {
  closeAgentWatcher(plugin, "cursor");
}

export function watchTraeEvents(plugin) {
  closeAgentWatcher(plugin, "trae");
  if (plugin._unloaded || plugin.isLocalTrackingEnabled?.() === false || !plugin.agentEnabled("trae")) return;
  try {
    const st = plugin.traeHooksStatus();
    if (st.installed && st.outdated) installTraeHooksHelper();
  } catch { /* ignore hook refresh errors */ }
  watchAgentDir(plugin, "trae", traeEventsDir(), "trae");
}

export function closeTraeWatcher(plugin) {
  closeAgentWatcher(plugin, "trae");
}

export function watchGrokBotPersistence(plugin) {
  closeAgentWatcher(plugin, "grok");
  const tracked = Array.isArray(plugin.settings.grokBotTrackedBotIds) ? plugin.settings.grokBotTrackedBotIds.filter(Boolean) : [];
  if (plugin._unloaded || plugin.isLocalTrackingEnabled?.() === false || !plugin.agentEnabled("grokbot") || !tracked.length) return;
  watchAgentDir(plugin, "grok", plugin.settings.grokBotPersistenceDir || grokBotPersistenceDir(), "grokbot");
}

export function closeGrokBotWatcher(plugin) {
  closeAgentWatcher(plugin, "grok");
}

export function watchMuseCache(plugin) {
  closeAgentWatcher(plugin, "muse");
  const configured = Array.isArray(plugin.settings.museTrackedIds) ? plugin.settings.museTrackedIds : ["hatch-main"];
  const tracked = configured.map((x) => String(x || "").trim()).filter(Boolean);
  if (plugin._unloaded || plugin.isLocalTrackingEnabled?.() === false || !plugin.agentEnabled("muse") || !tracked.length) return;
  watchAgentDir(plugin, "muse", plugin.settings.museCacheDir || museCacheDir(), "muse");
}

export function closeMuseWatcher(plugin) {
  closeAgentWatcher(plugin, "muse");
}

export function closeCustomTrackingWatchers(plugin) {
  if (plugin._customTrackingTimers instanceof Map) {
    for (const timer of plugin._customTrackingTimers.values()) clearTimeout(timer);
    plugin._customTrackingTimers.clear();
  }
  if (plugin._customTrackingWatchers instanceof Map) {
    for (const w of plugin._customTrackingWatchers.values()) {
      try { w?.close(); } catch { /* already closed */ }
    }
    plugin._customTrackingWatchers.clear();
  }
}

export function watchCustomTrackingDirs(plugin, { onlyAgent = "", onlyMissing = false } = {}) {
  if (!onlyAgent && !onlyMissing) closeCustomTrackingWatchers(plugin);
  if (plugin._unloaded || plugin.isLocalTrackingEnabled?.() === false) return;
  const watchers = (plugin._customTrackingWatchers ||= new Map());
  const timers = (plugin._customTrackingTimers ||= new Map());
  for (const entry of listCustomTrackingAgents(plugin.settings)) {
    if (onlyAgent && entry.id !== onlyAgent) continue;
    if (onlyAgent) {
      clearTimeout(timers.get(entry.id));
      timers.delete(entry.id);
      try { watchers.get(entry.id)?.close(); } catch { /* already closed */ }
      watchers.delete(entry.id);
    }
    if (entry.enabled === false || !plugin.agentEnabled?.(entry.id)) continue;
    if (onlyMissing && watchers.has(entry.id)) continue;
    const target = resolveCustomTrackingPath(entry);
    if (!target || !fs.existsSync(target)) continue;
    let watchDir = target;
    try {
      if (fs.statSync(target).isFile()) watchDir = path.dirname(target);
    } catch { continue; }
    const schedule = () => {
      if (plugin._unloaded) return;
      clearTimeout(timers.get(entry.id));
      timers.set(entry.id, setTimeout(() => {
        if (plugin._unloaded) return;
        if (plugin._scanning) return schedule();
        Promise.resolve(plugin.scanNow(false, { agent: entry.id })).catch(() => {});
      }, 350));
    };
    const watchOpts = (process.platform === "darwin" || process.platform === "win32")
      ? { persistent: false, recursive: true }
      : { persistent: false };
    try {
      watchers.set(entry.id, fs.watch(watchDir, watchOpts, schedule));
    } catch {
      if (watchOpts.recursive) {
        try { watchers.set(entry.id, fs.watch(watchDir, { persistent: false }, schedule)); } catch { /* ignore */ }
      }
    }
  }
}

const WATCHED_AGENTS = [
  { agent: "cursor", watcherKey: "_cursorWatcher", watch: (p) => p.watchCursorEvents?.(), close: (p) => p.closeCursorWatcher?.() },
  { agent: "trae", watcherKey: "_traeWatcher", watch: (p) => p.watchTraeEvents?.(), close: (p) => p.closeTraeWatcher?.() },
  { agent: "grokbot", watcherKey: "_grokWatcher", watch: (p) => p.watchGrokBotPersistence?.(), close: (p) => p.closeGrokBotWatcher?.() },
  { agent: "muse", watcherKey: "_museWatcher", watch: (p) => p.watchMuseCache?.(), close: (p) => p.closeMuseWatcher?.() },
];

export function refreshAgentWatchers(plugin, { agent = "", onlyMissing = false, agents = null } = {}) {
  const allow = agent ? new Set([agent]) : Array.isArray(agents) ? new Set(agents) : null;
  for (const entry of WATCHED_AGENTS) {
    if (allow && !allow.has(entry.agent)) continue;
    if (onlyMissing && (plugin[entry.watcherKey] || !plugin.agentEnabled?.(entry.agent))) continue;
    entry.watch(plugin);
  }
  const customIds = new Set(listCustomTrackingAgents(plugin.settings).map((e) => e.id));
  if (!allow) {
    watchCustomTrackingDirs(plugin, { onlyMissing });
  } else {
    for (const id of allow) {
      if (customIds.has(id)) watchCustomTrackingDirs(plugin, { onlyAgent: id, onlyMissing });
    }
  }
}

export function closeAllAgentWatchers(plugin) {
  for (const entry of WATCHED_AGENTS) entry.close(plugin);
  closeCustomTrackingWatchers(plugin);
}

function dismissHookPromptNotice(plugin, spec) {
  plugin[spec.noticeKey]?.hide?.();
  plugin[spec.noticeKey] = null;
}

function markPrompted(plugin, spec) {
  if (!plugin.settings[spec.promptedKey]) {
    plugin.settings[spec.promptedKey] = true;
    plugin.saveSettings().catch(() => {});
  }
}

export function installAgentHooks(plugin, key) {
  const spec = HOOK_AGENT_SPECS[key];
  const res = spec.installHelper();
  dismissHookPromptNotice(plugin, spec);
  markPrompted(plugin, spec);
  spec.watchFn(plugin);
  plugin.notice(spec.installedMsg(res));
  if (plugin.app.setting?.activeTab === plugin.settingTab && plugin.settingTab.containerEl?.isConnected) plugin.settingTab.display();
  plugin.scanNow(false).catch(() => {});
  return res;
}

export function uninstallAgentHooks(plugin, key) {
  const spec = HOOK_AGENT_SPECS[key];
  const res = spec.uninstallHelper();
  dismissHookPromptNotice(plugin, spec);
  markPrompted(plugin, spec);
  plugin.notice(spec.removedMsg());
  return res;
}

export async function maybePromptAgentHooks(plugin, key, { NoticeClass = Notice, doc = typeof document !== "undefined" ? document : null } = {}) {
  const spec = HOOK_AGENT_SPECS[key];
  if (plugin._unloaded || plugin[spec.promptingKey] || plugin[spec.noticeKey]) return false;
  if (!plugin.agentEnabled(spec.agent) || plugin.settings[spec.promptedKey]) return false;
  const status = spec.statusFn(plugin);
  if (status.installed && !status.outdated) {
    plugin.settings[spec.promptedKey] = true;
    await plugin.saveSettings();
    return false;
  }
  plugin[spec.promptingKey] = true;
  try {
    if (!(await spec.runningFn(plugin))) return false;
    if (plugin._unloaded || plugin.settings[spec.promptedKey] || !plugin.agentEnabled(spec.agent)) return false;
    const cur = spec.statusFn(plugin);
    if (cur.installed && !cur.outdated) {
      plugin.settings[spec.promptedKey] = true;
      await plugin.saveSettings();
      return false;
    }
    plugin.settings[spec.promptedKey] = true;
    await plugin.saveSettings();
    if (plugin._unloaded || !doc) return false;
    const fragment = doc.createDocumentFragment();
    fragment.createEl("div", {
      text: cur.outdated ? spec.outdatedPrompt() : spec.freshPrompt(),
    });
    const actions = fragment.createDiv({ cls: "ad-btnrow" });
    const installBtn = actions.createEl("button", {
      cls: "mod-cta",
      text: cur.outdated ? t("更新 Hooks") : t("安装 Hooks"),
    });
    installBtn.onclick = () => {
      dismissHookPromptNotice(plugin, spec);
      try { spec.installOnPlugin(plugin); } catch (e) { plugin.notice(e?.message || String(e)); }
    };
    const laterBtn = actions.createEl("button", { text: t("暂不") });
    laterBtn.onclick = () => dismissHookPromptNotice(plugin, spec);
    plugin[spec.noticeKey] = new NoticeClass(fragment, 0);
    return true;
  } finally {
    plugin[spec.promptingKey] = false;
  }
}

export function installTraeHooks(plugin) { return installAgentHooks(plugin, "trae"); }
export function uninstallTraeHooks(plugin) { return uninstallAgentHooks(plugin, "trae"); }
export function maybePromptTraeHooks(plugin, env) { return maybePromptAgentHooks(plugin, "trae", env); }
export function installCursorHooks(plugin) { return installAgentHooks(plugin, "cursor"); }
export function uninstallCursorHooks(plugin) { return uninstallAgentHooks(plugin, "cursor"); }
export function maybePromptCursorHooks(plugin, env) { return maybePromptAgentHooks(plugin, "cursor", env); }
