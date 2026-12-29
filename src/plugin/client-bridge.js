// Platform-agnostic client bridge for desktop hosts, companion apps, and macOS menu bar helpers.
// Provides versioned snapshots (schema v1), session summaries, atomic disk export,
// directory-based command inbox draining, and subscriber notifications.

import fs from "node:fs";
import path from "node:path";
import { agentDeckHomeDir, writeAtomicSync } from "../infra/platform.js";
import { vaultConfigDir, vaultBasePath } from "../host/host-bridge.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import { buildRecentQuestions } from "../notes/recent-questions.js";
import { resolveSessionDisplayTitle } from "../core/session-title-core.js";
import { resolveEffectiveDayCutoff } from "../journal/spiral-compat.js";

export const CLIENT_BRIDGE_SCHEMA_VERSION = 1;
export const PLUGIN_API_VERSION = 1;

export const CLIENT_BRIDGE_COMMANDS = Object.freeze([
  "togglePin",
  "setNowGroupBy",
  "scan",
  "openSession",
  "setLocalTracking",
]);

export const PLUGIN_API_META_KEYS = Object.freeze([
  "version",
  "contextCore",
  "clientBridge",
]);

export const PLUGIN_API_METHODS = Object.freeze([
  "taskMention",
  "mentionOptions",
  "stripTaskMention",
  "mentionSuggestions",
  "aiRecordGroups",
  "makeBlockId",
  "readableSlug",
  "delegate",
  "getSessions",
  "getRecentQuestions",
  "getSnapshot",
  "mountProjectTaskBoard",
  "applyCommand",
  "subscribe",
  "setPinned",
  "setNowGroupBy",
  "isLocalTrackingEnabled",
  "setLocalTrackingEnabled",
  "openSession",
  "resolveMirrorLine",
  "updateMirrorBlock",
]);

const VALID_NOW_GROUP_MODES = new Set(["project", "status", "flat"]);
const LIVE_ACTIVE_STATES = new Set(["run", "starting", "running", "busy", "needs-approval", "needok"]);

/**
 * Apply a single control command received from an external companion client, desktop tray, or inbox file.
 */
export function applyClientCommand(plugin, cmd) {
  if (!cmd || typeof cmd !== "object") {
    return { ok: false, changed: false, reason: "invalid-command" };
  }
  const ctx = resolveKernelContext(plugin);
  const action = String(cmd.action || "").trim();

  if (action === "togglePin") {
    const sid = String(cmd.sid || "").trim();
    if (!sid || typeof ctx.ui?.setMenuBarSessionPinned !== "function") {
      return { ok: false, changed: false, reason: "missing-sid-or-handler" };
    }
    const want = cmd.pinned === undefined ? null : Boolean(cmd.pinned);
    return { ok: true, changed: Boolean(ctx.ui.setMenuBarSessionPinned(sid, want)) };
  }

  if (action === "setNowGroupBy") {
    const mode = String(cmd.mode || "").trim();
    if (!VALID_NOW_GROUP_MODES.has(mode)) return { ok: false, changed: false, reason: "invalid-mode" };
    if (!ctx.host?.settings) return { ok: false, changed: false, reason: "missing-settings" };
    const prev = ctx.host.settings.ui?.nowGroupBy;
    ctx.host.settings.ui = { ...(ctx.host.settings.ui || {}), nowGroupBy: mode };
    ctx.host.saveSettings?.();
    ctx.ui.refreshUI?.();
    return { ok: true, changed: prev !== mode };
  }

  if (action === "scan") {
    if (ctx.tracking?.isLocalTrackingEnabled?.() === false) {
      return { ok: false, changed: false, reason: "local-tracking-disabled" };
    }
    if (typeof ctx.tracking?.scanNow !== "function") return { ok: false, changed: false, reason: "missing-scan" };
    void ctx.tracking.scanNow(Boolean(cmd.force), { agent: String(cmd.agent || ""), days: Number(cmd.days) || 0 });
    return { ok: true, changed: true };
  }

  if (action === "openSession") {
    const sid = String(cmd.sid || "").trim();
    if (!sid || typeof ctx.delegation?.openSession !== "function") {
      return { ok: false, changed: false, reason: "missing-session-target" };
    }
    return { ok: Boolean(ctx.delegation.openSession(String(cmd.agent || "").trim(), sid, String(cmd.app || ""))), changed: false };
  }

  if (action === "setLocalTracking") {
    if (typeof ctx.tracking?.setLocalTrackingEnabled !== "function") {
      return { ok: false, changed: false, reason: "missing-local-tracking-handler" };
    }
    const prev = ctx.tracking.isLocalTrackingEnabled?.() !== false;
    const next = Boolean(cmd.enabled);
    ctx.tracking.setLocalTrackingEnabled(next);
    return { ok: true, changed: prev !== next };
  }

  return { ok: false, changed: false, reason: "unknown-command" };
}

function processCommandPayload(raw, plugin) {
  return Boolean(applyClientCommand(plugin, JSON.parse(raw)).changed);
}

/**
 * Drain and execute all `*.json` command files in `cmdDir`, deleting each file after processing.
 */
export function drainCommandDir(cmdDir, plugin) {
  if (!cmdDir) return false;
  let changed = false;
  let names;
  try { names = fs.readdirSync(cmdDir).filter((n) => n.endsWith(".json")).sort(); } catch { return false; }
  for (const name of names) {
    const filePath = path.join(cmdDir, name);
    try {
      const raw = fs.readFileSync(filePath, "utf8");
      try { fs.unlinkSync(filePath); } catch { /* raced */ }
      if (processCommandPayload(raw, plugin)) changed = true;
    } catch {
      try { fs.unlinkSync(filePath); } catch { /* ignore */ }
    }
  }
  return changed;
}

/**
 * Async variant of `drainCommandDir` for periodic UI timers off the sync FS path.
 */
export async function drainCommandDirAsync(cmdDir, plugin) {
  if (!cmdDir) return false;
  let changed = false;
  let names;
  try { names = (await fs.promises.readdir(cmdDir)).filter((n) => n.endsWith(".json")).sort(); } catch { return false; }
  for (const name of names) {
    const filePath = path.join(cmdDir, name);
    try {
      const raw = await fs.promises.readFile(filePath, "utf8");
      await fs.promises.unlink(filePath).catch(() => {});
      if (processCommandPayload(raw, plugin)) changed = true;
    } catch {
      await fs.promises.unlink(filePath).catch(() => {});
    }
  }
  return changed;
}

function makeSessionRow({ key, sid, blockId, path: filePath, line, agent, title, state, liveState, rawState, pinned, project, cwd, lastAt, url = "", copy = "", _liveEphemeral }) {
  return { key, sid, blockId, path: filePath, line, agent, title, state, liveState, rawState, pinned, project, cwd, lastAt, updatedAt: lastAt, url, copy, _liveEphemeral };
}

/**
 * Build a normalized session list for host/companion consumers (`plugin.api.getSessions`).
 * Filters out restart-stale jobs unless backed by an active runner so non-running jobs
 * stay idle rather than falsely claiming live activity.
 */
export function buildClientSessions(plugin, { hours = 24 } = {}) {
  if (!plugin) return [];
  const ctx = resolveKernelContext(plugin);
  const trackingOn = ctx.tracking.isLocalTrackingEnabled?.() !== false;
  const pinnedSet = new Set(Array.isArray(ctx.host.settings?.menuBarPinnedSids) ? ctx.host.settings.menuBarPinnedSids : []);
  const live = trackingOn && typeof ctx.tracking.liveSessions === "function" ? ctx.tracking.liveSessions({ hours }) : [];
  const usage = ctx.tracking?.usage || null;
  const autoTitles = ctx.host.settings?.menuBarAutoTitles || null;
  const runners = ctx.delegation.delegator?.runners instanceof Map
    ? ctx.delegation.delegator.runners
    : (ctx.delegation.runners instanceof Map ? ctx.delegation.runners : null);
  const byKey = new Map();

  for (const item of Array.isArray(live) ? live : []) {
    if (!item || typeof item !== "object") continue;
    const sid = String(item.sid || item.sessionId || "");
    const blockId = String(item.blockId || item.job?.blockId || "");
    const key = sid ? `sid:${sid}` : (blockId ? `block:${blockId}` : "");
    if (!key) continue;
    const rawState = String(item.state || "idle");
    const isLiveActive = LIVE_ACTIVE_STATES.has(rawState.toLowerCase());
    byKey.set(key, makeSessionRow({
      key, sid, blockId,
      path: String(item.path || item.job?.path || ""),
      line: Number.isInteger(item.line) ? item.line : (Number.isInteger(item.job?.line) ? item.job.line : -1),
      agent: String(item.agent || ""),
      title: resolveSessionDisplayTitle(item, { usage, autoTitles, fallback: item.name || sid || "", max: 120, preferUsage: true }),
      state: rawState, liveState: isLiveActive ? rawState : "idle", rawState,
      pinned: Boolean(sid && pinnedSet.has(sid)),
      project: String(item.project || ""), cwd: String(item.cwd || ""),
      lastAt: Number(item.lastAt || item.updatedAt || 0),
      url: String(item.url || ""), copy: String(item.copy || ""),
      _liveEphemeral: isLiveActive,
    }));
  }

  const jobs = ctx.delegation.jobs && typeof ctx.delegation.jobs === "object" ? Object.values(ctx.delegation.jobs) : [];
  for (const job of jobs) {
    if (!job || typeof job !== "object") continue;
    const sid = String(job.sessionId || job.sid || "");
    const blockId = String(job.blockId || "");
    const key = sid ? `sid:${sid}` : (blockId ? `block:${blockId}` : (job.id ? `job:${job.id}` : ""));
    if (!key || byKey.has(key)) continue;
    const rawState = String(job.state || "idle");
    const isActiveRunner = (!runners || runners.has(job.id)) && LIVE_ACTIVE_STATES.has(rawState.toLowerCase());
    const activeState = isActiveRunner ? rawState : "idle";
    byKey.set(key, makeSessionRow({
      key, sid, blockId,
      path: String(job.path || ""),
      line: Number.isInteger(job.line) ? job.line : -1,
      agent: String(job.agent || ""),
      title: String(job.name || job.title || job.lineText || sid || ""),
      state: activeState, liveState: activeState, rawState,
      pinned: Boolean(sid && pinnedSet.has(sid)),
      project: String(job.project || ""), cwd: String(job.cwd || ""),
      lastAt: Number(job.endedAt || job.startedAt || 0),
      _liveEphemeral: isActiveRunner,
    }));
  }

  return [...byKey.values()];
}

/**
 * Build a cross-platform snapshot aligned with Nautilus Spiral's `clientBridge.snapshot()` contract.
 * When `includeLive` is `false`, volatile timestamps (`updatedAt`, `generatedAt`) are omitted
 * so disk writers can skip redundant writes cleanly.
 */
export function buildClientSnapshot(plugin, { includeLive = true, hours = 6 } = {}) {
  const ctx = resolveKernelContext(plugin);
  const menuState = typeof ctx.ui?.buildMenuBarState === "function" ? ctx.ui.buildMenuBarState({ hours }) : {};
  const { updatedAt, ...stableMenuState } = menuState && typeof menuState === "object" ? menuState : {};
  const app = ctx.host?.app || null;
  return {
    schemaVersion: CLIENT_BRIDGE_SCHEMA_VERSION,
    source: "agent-deck",
    pluginVersion: String(ctx.host?.manifest?.version || ""),
    platform: process.platform,
    vault: String(app?.vault?.getName?.() || ""),
    vaultPath: String(ctx.host?.vaultPath || vaultBasePath(app) || ""),
    configDir: vaultConfigDir(app),
    localTracking: ctx.tracking?.isLocalTrackingEnabled?.() !== false,
    dayCutoff: resolveEffectiveDayCutoff(app, ctx.host?.settings, ctx.tracking?._standaloneDayCutoff),
    ...stableMenuState,
    ...(includeLive ? { updatedAt: Number(updatedAt || Date.now()), generatedAt: Date.now() } : {}),
  };
}

/**
 * Create the `plugin.clientBridge` facade shared across desktop shells, companion apps, and tests.
 */
export function createClientBridge(plugin, { homeDir = "" } = {}) {
  const listeners = new Set();
  let lastDiskJson = null;

  const rootDir = () => agentDeckHomeDir({ homeDir });
  const defaultSnapshotPath = () => path.join(rootDir(), "client-snapshot.json");
  const defaultInboxDir = () => path.join(rootDir(), "cmds");

  const bridge = {
    schemaVersion: CLIENT_BRIDGE_SCHEMA_VERSION,
    dataDir: () => rootDir(),
    cacheDir: () => path.join(rootDir(), "index"),
    snapshotPath: () => defaultSnapshotPath(),
    inboxDir: () => defaultInboxDir(),
    getSessions: (opts = {}) => buildClientSessions(plugin, opts),
    getRecentQuestions: (opts = {}) => buildRecentQuestions(plugin, opts),
    snapshot: ({ includeLive = true, hours = 6 } = {}) => buildClientSnapshot(plugin, { includeLive, hours }),
    applyCommand: (cmd) => applyClientCommand(plugin, cmd),
    drainCommands: ({ cmdDir = defaultInboxDir() } = {}) => drainCommandDir(cmdDir, plugin),
    writeSnapshot: ({ filePath = defaultSnapshotPath(), force = false, hours = 6 } = {}) => {
      const snap = buildClientSnapshot(plugin, { includeLive: false, hours });
      const json = JSON.stringify(snap);
      if (!force) {
        if (lastDiskJson === null) {
          try { lastDiskJson = fs.readFileSync(filePath, "utf8"); } catch { lastDiskJson = ""; }
        }
        if (json === lastDiskJson) return { written: false, filePath, bytes: Buffer.byteLength(json, "utf8") };
      }
      writeAtomicSync(filePath, json);
      lastDiskJson = json;
      return { written: true, filePath, bytes: Buffer.byteLength(json, "utf8") };
    },
    subscribe: (fn) => {
      if (typeof fn !== "function") return () => {};
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    notify: () => {
      if (!listeners.size) return;
      const snap = buildClientSnapshot(plugin, { includeLive: true });
      for (const fn of [...listeners]) {
        try { fn(snap); } catch (e) { console.error("[agent-deck] clientBridge listener", e); }
      }
    },
    dispose: () => {
      listeners.clear();
    },
    isLocalTrackingEnabled: () => resolveKernelContext(plugin).tracking?.isLocalTrackingEnabled?.() !== false,
    setLocalTrackingEnabled: (enabled) => resolveKernelContext(plugin).tracking?.setLocalTrackingEnabled?.(enabled),
  };

  return bridge;
}
