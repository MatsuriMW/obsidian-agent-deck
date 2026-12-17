// Agent Deck — local session-log coordinator and public reader facade.
//
// Everything here is read-only: Claude Code / Codex / WorkBuddy / DeepSeek Harness
// and other agent session logs are parsed into per-day usage and a live session
// index. Nothing is uploaded anywhere.

import fs from "fs";
import path from "path";
import os from "os";
import { decompress } from "fzstd";
import { AGENTS, clamp, dayKey, dayMinute, isDelegatedSession } from "./constants.js";
import { historyFloorMs, historyScopeToken } from "./history-scope.js";
export { isDelegatedSession };
import {
  stepText,
  todoOf,
  applyTaskTool,
  startRound,
  finishRound,
  recordSideBtw,
  finishSideBtw,
  ingestAgentLine,
  ingestClaudeLine,
  ingestCodexLine,
  isCodexLog,
  resetCodexHeader,
  codexPrefixChanged,
  ingestWorkbuddyLine,
  ingestAntigravityLine,
  ingestDshLine,
  ingestCursorLine,
} from "./agent-ingestors.js";
import { parseBtwPrompt } from "./prompt-text.js";
import {
  cursorEventsDir,
  cursorHooksStatus,
  installCursorHooks,
  uninstallCursorHooks,
  isCursorRunning,
} from "./adapters/cursor-sessions.js";
import {
  traeEventsDir,
  traeHooksStatus,
  installTraeHooks,
  uninstallTraeHooks,
  isTraeRunning,
} from "./adapters/trae-sessions.js";
import {
  listCustomTrackingAgents,
  isCustomTrackingFormatJsonl,
  resolveCustomTrackingPath,
} from "./custom-tracking.js";
import { listRemoteHosts, remoteHostRoots, resolveRemoteHostForPath } from "./remote-ssh-config.js";
import { syncRemoteHosts } from "./remote-ssh-sync.js";
import { isSkippedCustomDir, resolveDirEntryAsync } from "./adapters/generic-jsonl-sessions.js";
import { grokBotPersistenceDir } from "./adapters/grok-bot-sessions.js";
import { museCacheDir } from "./adapters/muse-sessions.js";
import { doubaoWorkIndexedDbDir } from "./adapters/doubaowork-sessions.js";
import {
  codexStateFiles,
  disambiguateProjectLabels,
  inferWorkspaceRoot,
  isCodexPromptMirror,
  isPlaceholderClientTitle,
  isPromptMirrorTitle,
  isScratchCwd,
  norm,
  normCodexTitle,
  normalizeProjectRoot,
  parseCodexTimestampMs,
  pickCodexThreadTitle,
  projectName,
  qoderDesktopDbPaths,
  sessionProjectName,
} from "./session-paths.js";
import { SUMMARY_VERSION, UsageStore } from "./usage-store.js";
import {
  USAGE_CACHE_VERSION,
  loadUsageCache,
  maybeSaveUsageCache,
  saveUsageCache,
  saveUsageCacheSync,
  serializeUsageCache,
} from "./usage-cache.js";
import {
  buildLiveForSids,
  buildLiveSessions,
  buildRecentSessions,
  resolveParentInfo,
  summarizeDay,
} from "./usage-summary.js";
import { isPathInsideDir, pathKey, splitLines, stripBom } from "./platform.js";
import { getDriver, listPostScanDrivers, listStreamRootDrivers } from "./drivers/index.js";
import {
  applyClaudeDesktop as applyClaudeDesktopState,
  applyCodexTitles as applyCodexTitlesState,
  deskRoots as claudeDeskRoots,
  desktopDatabases as listDesktopDatabases,
  desktopDatabasesAsync as listDesktopDatabasesAsync,
  readClaudeDesktop as readClaudeDesktopLogs,
  readClaudeSideChats as readClaudeSideChatProcs,
  readCodexArchived as readCodexArchivedState,
  readCodexTitles as readCodexTitlesState,
  readBatchSessionDrivers as readBatchSessionDriverLogs,
  readCursorMeta as readCursorDbMetadata,
  readDesktopDatabases as readDesktopDbLogs,
  readAntigravityWorkspaceRoots as readAntigravityWorkspaceRootsState,
  readDoubaoWorkSessions as readDoubaoWorkLogs,
  readGeminiCliSessions as readGeminiCliLogs,
  readChatCutSessions as readChatCutLogs,
  readGrokBotSessions as readGrokBotLogs,
  readKimiCodeSessions as readKimiCodeLogs,
  readMuseSessions as readMuseLogs,
  refreshClientProjectFolders as refreshClientProjectFoldersState,
} from "./usage-adapters.js";

export { cleanUserPrompt, isPromptText } from "./prompt-text.js";
export { stepText, todoOf, applyTaskTool };
export {
  grokBotPersistenceDir,
  museCacheDir,
  doubaoWorkIndexedDbDir,
  cursorEventsDir,
  cursorHooksStatus,
  installCursorHooks,
  uninstallCursorHooks,
  isCursorRunning,
  traeEventsDir,
  traeHooksStatus,
  installTraeHooks,
  uninstallTraeHooks,
  isTraeRunning,
};
export {
  isScratchCwd,
  projectName,
  inferWorkspaceRoot,
  normalizeProjectRoot,
  sessionProjectName,
  disambiguateProjectLabels,
  qoderDesktopDbPaths,
  codexStateFiles,
  normCodexTitle,
  isPlaceholderClientTitle,
  isPromptMirrorTitle,
  isCodexPromptMirror,
  pickCodexThreadTitle,
  parseCodexTimestampMs,
};
export { USAGE_CACHE_VERSION, SUMMARY_VERSION, UsageStore };

const fsp = fs.promises;
const MAX_TS = 20000;
const home = () => os.homedir();

function isZstdMagicBytes(buf) {
  if (!buf || buf.length < 4) return false;
  const u32 = buf.readUInt32LE(0);
  return u32 === 0xfd2fb528 || (u32 >= 0x184d2a50 && u32 <= 0x184d2a5f);
}

async function hasZstdMagic(filePath) {
  let fd = null;
  try {
    fd = await fsp.open(filePath, "r");
    const magic = Buffer.alloc(4);
    const { bytesRead } = await fd.read(magic, 0, 4, 0);
    return bytesRead === 4 && isZstdMagicBytes(magic);
  } catch {
    return false;
  } finally {
    if (fd) await fd.close().catch(() => {});
  }
}

export function collectRemoteHostDays(files) {
  const byHost = Object.create(null);
  if (!(files instanceof Map)) return byHost;
  for (const fc of files.values()) {
    const hostId = typeof fc?.remoteHost === "string" ? fc.remoteHost : "";
    if (!hostId || !(fc?.days instanceof Map) || !fc.days.size) continue;
    let set = byHost[hostId];
    if (!set) { set = new Set(); byHost[hostId] = set; }
    for (const d of fc.days.keys()) set.add(d);
  }
  const out = {};
  for (const [hostId, set] of Object.entries(byHost)) out[hostId] = [...set];
  return out;
}

export class AgentUsage {
  constructor(opts = {}) {
    this.cfg = opts.cfg || {};
    this.settings = opts.settings || {};
    this.historyAgents = opts.historyAgents || [];
    this.files = new Map();        // path -> file cache
    this.meta = new Map();         // sid -> live session meta (merged across files)
    this.claudeLogActivity = new Map(); // sid -> latest transcript activity, or null if its cached transcript is gone
    this.titles = new Map();       // client-provided session title index
    this.clientTitles = new Set(); // sids with native client/summary title (vs prompt fallback)
    this.customTitles = new Set(); // sids explicitly renamed by the user in client
    this.codexIndexStamp = "";
    this.codexGlobalStamp = "";
    this._codexGlobalTitles = new Map();
    this._codexGlobalSqliteTitles = new Map();
    this._codexIndexTitles = new Map();
    this._codexDbTitles = new Map();
    this.archived = new Set();       // Codex archived_sessions
    this._auxArchived = new Set();   // aux CLI/DB archive IDs managed by readCodexArchived
    this._agyAnnCache = new Map();   // Antigravity annotation pbtxt stamp cache
    this.desk = new Map();           // Claude desktop local_*.json path -> desktop session entry
    this.deskBySid = new Map();      // cliSessionId -> desktop session entry
    this.deskByLocal = new Map();    // desktop sessionId (local_…) -> desktop session entry
    this.archivedClaude = new Set(); // sessions archived in the Claude desktop app
    this.sideChats = new Map();      // sid -> [{ pid, since }] currently open side chats
    this.subs = new Map();           // sid -> Map(agentId -> subagent record)
    this.cursorParents = new Map();  // childSid -> parentSid (Cursor hooks)
    this.pendingReplaySids = new Set();
    this.subagentSids = new Set();   // sids known to be subagents/child sessions
    this.sideQuestionSids = new Set(); // sids known to be standalone /btw side-Q&A sessions
    this.wbMeta = new Map();         // WorkBuddy db session metadata
    this.delegatedOwners = new Map(); // underlying provider sid -> Map<ownerAgent, ownerSid>
    this.sideAt = 0;
    this.remoteHostStatus = new Map();
    this.clientProjects = [];
    this._clientProjectsLoaded = false;
    this._invalidatedDays = new Set();
    this._inFlightInvalidatedDays = new Set();
    this._retainedRemoteHostDays = new Map();
    this.lastClearedDays = new Set();
    this.errors = [];
    this.lastScan = 0;
  }

  hasPendingInvalidatedDays() {
    return Boolean(this._invalidatedDays?.size || this._inFlightInvalidatedDays?.size);
  }

  resetTitles() {
    this.titles.clear();
    this.clientTitles.clear();
    this.customTitles.clear();
    this.codexIndexStamp = "";
    this.codexGlobalStamp = "";
    this._codexTitlesApplied = false;
    this._codexGlobalTitles.clear();
    this._codexGlobalSqliteTitles.clear();
    this._codexIndexTitles.clear();
    this._codexDbTitles.clear();
    this._agyAnnCache?.clear();
    this._agyAnnSids?.clear?.();
    this._agySummaries = null;
    this._sqliteDbStamps?.clear?.();
    this._dbAt = 0;
  }

  get primaries() {
    const p = this.settings.primaryAgents;
    const list = Array.isArray(p) ? p : [p].filter(Boolean);
    return list.filter((x) => AGENTS[x]).slice(0, 3);
  }

  isPrimary(agent) { return this.historyAgents.includes(agent) || this.primaries.includes(agent); }

  enabled(agent) {
    if (this.isPrimary(agent)) return true;
    const a = this.settings.agents || {};
    return a[agent] !== false;
  }

  setDelegatedOwners(ownerAgent, map, touched) {
    const next = map instanceof Map ? map : new Map(Object.entries(map || {}));
    const changedSids = new Set();
    for (const [sid, owners] of [...this.delegatedOwners.entries()]) {
      if (!owners.has(ownerAgent)) continue;
      const prevOwnerSid = owners.get(ownerAgent);
      const nextOwnerSid = next.get(sid);
      if (!nextOwnerSid) {
        owners.delete(ownerAgent);
        if (!owners.size) this.delegatedOwners.delete(sid);
        changedSids.add(sid);
        this.dirty = true;
      } else if (nextOwnerSid !== prevOwnerSid) {
        owners.set(ownerAgent, nextOwnerSid);
        changedSids.add(sid);
        this.dirty = true;
      }
    }
    for (const [sid, ownerSid] of next) {
      if (!sid || !ownerSid) continue;
      let owners = this.delegatedOwners.get(sid);
      if (!owners) {
        owners = new Map();
        this.delegatedOwners.set(sid, owners);
      }
      if (owners.get(ownerAgent) !== ownerSid) {
        owners.set(ownerAgent, ownerSid);
        changedSids.add(sid);
        this.dirty = true;
      }
    }
    this._markDelegatedTouched(changedSids, touched);
  }

  _markDelegatedTouched(changedSids, touched) {
    if (!changedSids?.size || !(touched instanceof Set)) return;
    for (const m of this.meta.values()) {
      if (m?.sid && m.parentSid && changedSids.has(m.parentSid)) changedSids.add(m.sid);
    }
    for (const fc of this.files.values()) {
      if (!fc.sid || !changedSids.has(fc.sid)) continue;
      for (const day of fc.days.keys()) touched.add(day);
    }
  }

  mergeDelegatedOwners(source, touched) {
    if (!source || typeof source.entries !== "function") return;
    const changedSids = new Set();
    for (const [sid, rawOwners] of source.entries()) {
      if (!sid || !rawOwners) continue;
      const entries = typeof rawOwners.entries === "function" ? [...rawOwners.entries()] : Object.entries(rawOwners);
      let owners = this.delegatedOwners.get(sid);
      for (const [ownerAgent, ownerSid] of entries) {
        if (!ownerAgent || !ownerSid) continue;
        if (!owners) {
          owners = new Map();
          this.delegatedOwners.set(sid, owners);
        }
        if (owners.get(ownerAgent) !== ownerSid) {
          owners.set(ownerAgent, ownerSid);
          changedSids.add(sid);
          this.dirty = true;
        }
      }
    }
    this._markDelegatedTouched(changedSids, touched);
  }

  parentSidOf(sid) {
    if (!sid) return "";
    const next = this.meta.get(sid)?.parentSid
      || this.deskBySid?.get(sid)?.parentSid
      || this.cursorParents?.get(sid)
      || "";
    const clean = String(next || "").trim();
    return clean && clean !== sid ? clean : "";
  }

  delegatedOwnerOf(sid, selfAgent = "") {
    let cur = String(sid || "").trim();
    if (!cur) return null;
    const visited = new Set();
    for (let depth = 0; depth < 6 && cur; depth++) {
      if (visited.has(cur)) break;
      visited.add(cur);
      const owners = this.delegatedOwners.get(cur);
      if (owners) {
        for (const [ownerAgent, ownerSid] of owners) {
          if (!ownerAgent || ownerAgent === selfAgent || !ownerSid) continue;
          if (!this.enabled(ownerAgent)) continue;
          return { agent: ownerAgent, sid: ownerSid };
        }
      }
      cur = this.parentSidOf(cur);
    }
    return null;
  }

  _specificOwnerOf(sid, ownerAgent) {
    let cur = String(sid || "").trim();
    if (!cur || !this.enabled(ownerAgent)) return "";
    const visited = new Set();
    for (let depth = 0; depth < 6 && cur; depth++) {
      if (visited.has(cur)) break;
      visited.add(cur);
      const ownerSid = this.delegatedOwners.get(cur)?.get(ownerAgent);
      if (ownerSid) return ownerSid;
      cur = this.parentSidOf(cur);
    }
    return "";
  }

  isDelegatedAway(sid, selfAgent = "") { return Boolean(this.delegatedOwnerOf(sid, selfAgent)); }
  t3OwnerOf(sid) { return this._specificOwnerOf(sid, "t3code"); }
  cindyOwnerOf(sid) { return this._specificOwnerOf(sid, "cindy"); }
  orcaOwnerOf(sid) { return this._specificOwnerOf(sid, "orca"); }

  // Earliest activity kept for this agent (its history scope); memoized per scan.
  // `desktopDb` applies the legacy desktop-database window to unconfirmed primaries.
  historyFloor(agent, { desktopDb = false } = {}) {
    const memo = (this._historyFloors ||= new Map());
    const key = desktopDb ? `${agent}|db` : agent;
    if (!memo.has(key)) memo.set(key, historyFloorMs(this.settings, agent, this.cfg, Date.now(), { primary: this.isPrimary(agent), desktopDb }));
    return memo.get(key);
  }

  historyToken(agent, { desktopDb = false } = {}) {
    return historyScopeToken(this.settings, agent, this.cfg, { primary: this.isPrimary(agent), desktopDb });
  }

  stale(agent, ms) {
    return ms < this.historyFloor(agent);
  }

  // Drop an agent's local parse cache so the next scan re-reads it under the
  // current history scope; its days are recomputed through the invalidation set.
  invalidateAgentHistory(agent) {
    for (const [p, fc] of this.files) {
      if (fc?.agent !== agent || fc.remoteHost) continue;
      for (const d of fc.days?.keys?.() || []) this._invalidatedDays.add(d);
      this.files.delete(p);
    }
    this._sqliteDbStamps?.clear?.();
    this.dirty = true;
  }

  walkDepth(agent) {
    if (AGENTS[agent]?.customTracking) return 8;
    return getDriver(agent)?.stream?.walkDepth ?? 5;
  }

  // ----- on-disk parse cache -----
  loadCache(file, legacyDays) { return loadUsageCache(this, file, legacyDays); }
  cacheJSON() { return serializeUsageCache(this); }
  saveCache(file) { return saveUsageCache(this, file); }
  saveCacheSync(file) { return saveUsageCacheSync(this, file); }
  maybeSaveCache(file, minIntervalMs = 300000) { return maybeSaveUsageCache(this, file, minIntervalMs); }

  roots() {
    const h = home();
    const ctx = { homeDir: h, platform: process.platform, env: process.env };
    const out = [];
    const add = (dir, agent) => { if (dir && this.enabled(agent)) out.push([norm(dir), agent]); };
    for (const driver of listStreamRootDrivers()) {
      for (const dir of driver.stream.roots(ctx) || []) add(dir, driver.id);
    }
    for (const entry of listCustomTrackingAgents(this.settings)) {
      if (entry.enabled === false || !isCustomTrackingFormatJsonl(entry.format)) continue;
      const dir = resolveCustomTrackingPath(entry, { homeDir: h });
      if (dir) add(dir, entry.id);
    }
    for (const [dir, agent] of remoteHostRoots(this.settings)) {
      add(dir, agent);
    }
    const seen = new Set();
    return out.filter(([d]) => {
      const k = pathKey(d);
      if (seen.has(k)) return false;
      seen.add(k);
      return true;
    });
  }

  sinceMs() {
    const days = clamp(Number(this.settings.fullHistoryDays) || 14, 1, 365);
    return Date.now() - days * 86400000;
  }

  // Unverified cache rows count toward usage only. Rebuild the guard after
  // hydration or replacement, including files that contain several old IDs.
  refreshPendingReplay() {
    this.pendingReplaySids.clear();
    for (const fc of this.files.values()) {
      if (!fc.pendingReplay) continue;
      if (fc.sid) this.pendingReplaySids.add(fc.sid);
      for (const day of fc.days.values()) for (const sid of day.sess.keys()) this.pendingReplaySids.add(sid);
    }
  }

  // ----- scanning -----
  async scan({ since = 0, agent: onlyAgent = "", strictSince = false, force = false, skipRemoteSync = false, remoteTransport = null, deferClearInvalidated = false, retainedRemoteDays = null, invalidateAgents = [], onProgress } = {}) {
    this._historyFloors = null;
    for (const agent of invalidateAgents || []) this.invalidateAgentHistory(agent);
    const touched = new Set();
    const clearedDays = new Set();
    const drainInvalidatedDays = () => {
      for (const d of this._invalidatedDays) {
        clearedDays.add(d);
        this._inFlightInvalidatedDays.add(d);
      }
      this._invalidatedDays.clear();
      for (const d of clearedDays) touched.add(d);
    };
    drainInvalidatedDays();
    if (retainedRemoteDays && typeof retainedRemoteDays === "object") {
      for (const [hid, dayList] of Object.entries(retainedRemoteDays)) {
        if (!hid || !Array.isArray(dayList) || !dayList.length) continue;
        this._retainedRemoteHostDays.set(hid, new Set(dayList));
      }
    }
    const floor = since || this.sinceMs();
    this._scanTouched = touched;
    try {
      if (!skipRemoteSync && listRemoteHosts(this.settings).some((h) => h.enabled)) {
        try {
          await syncRemoteHosts(this.settings, {
            force,
            onlyAgent,
            sinceDays: clamp(Number(this.settings.fullHistoryDays) || 14, 1, 365),
            stateMap: this.remoteHostStatus,
            onSourceReset: (hostId, hostDir) => this.invalidateRemoteHostCache(hostId, hostDir),
            ...(remoteTransport ? { transport: remoteTransport } : {}),
          });
        } catch (e) {
          this.errors.push({ path: "ssh:remote", message: String((e && e.message) || e) });
          if (this.errors.length > 20) this.errors.shift();
        }
      }
      drainInvalidatedDays();
      const claudePaths = (!onlyAgent || onlyAgent === "claude") && this.enabled("claude") ? new Set() : null;
      await this.readCodexTitles({ force });
      await this.readCodexArchived({ force });
      onProgress?.({ agent: onlyAgent, phase: "databases" });
      await this.readDesktopDatabases({ floor, since, onlyAgent, strictSince, touched });
      for (const [root, agent] of this.roots()) {
        if (onlyAgent && agent !== onlyAgent) continue;
        const files = await this.walk(root, this.walkDepth(agent), agent);
        let claudeProjectDirs = null;
        if (AGENTS[agent]?.customTrackingFormat === "claude-jsonl") {
          const normDir = (d) => (process.platform === "win32" ? d.toLowerCase() : d);
          claudeProjectDirs = new Set();
          for (const p of files) {
            const m = /^(.*)\/\.claude\/projects\/.+\.jsonl(?:\.zstd|\.zst)?$/i.exec(p.replace(/\\/g, "/"));
            if (m) claudeProjectDirs.add(normDir(m[1]));
          }
        }
        const drvStream = getDriver(agent)?.stream;
        let sqliteSidSet = null;
        if (drvStream?.dedupeSqliteSid) {
          sqliteSidSet = new Set();
          for (const k of this.files.keys()) {
            const hashAt = k.lastIndexOf("#");
            if (hashAt >= 0) sqliteSidSet.add(k.slice(hashAt + 1));
          }
        }
        const statList = new Array(files.length);
        for (let off = 0; off < files.length; off += 16) {
          const batch = files.slice(off, off + 16);
          const stats = await Promise.all(batch.map((fp) => fsp.stat(fp).catch(() => null)));
          for (let j = 0; j < stats.length; j++) statList[off + j] = stats[j];
        }
        for (const [index, p] of files.entries()) {
          onProgress?.({ agent, phase: "files", done: index, total: files.length });
          if (claudeProjectDirs && path.basename(p).toLowerCase() === "audit.jsonl") {
            const dirKey = path.dirname(p).replace(/\\/g, "/");
            if (claudeProjectDirs.has(process.platform === "win32" ? dirKey.toLowerCase() : dirKey)) continue;
          }
          if (sqliteSidSet) {
            const base = path.basename(p).replace(/\.jsonl(?:\.zstd|\.zst)?$/i, "");
            const baseSid = (/([0-9a-f]{8}-[0-9a-f-]{27})/.exec(base) || [])[1] || base;
            if (sqliteSidSet.has(baseSid)) continue;
          }
          const st = statList[index];
          if (!st) continue;
          if (agent === "claude") claudePaths?.add(p);
          const fc = this.files.get(p);
          if (strictSince && st.mtimeMs < floor) continue;
          if (!fc && st.mtimeMs < this.historyFloor(agent)) continue;
          const replay = fc?.pendingReplay;
          if (!replay && fc && st.size === fc.size && st.mtimeMs === fc.mtime) continue;
          const priorMeta = replay ? new Map([...this.meta].map(([k, v]) => [k, { ...v }])) : null;
          const priorSubs = replay ? new Set(this.subagentSids) : null;
          const priorSides = replay ? new Set(this.sideQuestionSids) : null;
          if (replay) this.files.delete(p);
          let readComplete = false;
          try {
            const isZstd = /\.(?:zstd|zst)$/i.test(p) || (Boolean(drvStream?.detectZstdMagic) && await hasZstdMagic(p));
            if (isZstd) {
              this.ensureFile(p, agent).zstd = true;
              await this.readZstdJsonl(p, agent, st, touched);
            } else {
              await this.readJsonl(p, agent, st, touched);
            }
            readComplete = true;
          } catch (e) {
            this.errors.push({ path: p, message: String((e && e.message) || e) });
            if (this.errors.length > 20) this.errors.shift();
          } finally {
            if (replay) {
              const next = this.files.get(p);
              if (!readComplete || !next?.codexHeader || !next.days.size) {
                this.files.set(p, fc);
                this.meta = priorMeta;
                this.subagentSids = priorSubs;
                this.sideQuestionSids = priorSides;
              } else {
                for (const key of fc.days.keys()) touched.add(key);
              }
            }
          }
          await new Promise((r) => setImmediate(r));
        }
      }
      if (claudePaths) await this.refreshClaudeLogActivity(claudePaths);
      for (const drv of listPostScanDrivers()) {
        if ((!onlyAgent || onlyAgent === drv.id) && this.enabled(drv.id)) {
          await drv.postScan({ usage: this, touched, onlyAgent });
        }
      }
      await refreshClientProjectFoldersState(this, { onlyAgent });
      await this.readAntigravityWorkspaces({ touched, onlyAgent });
      await this.readClaudeDesktop();
      await this.readClaudeSideChats();
      this.applyClaudeDesktop();
      await this.readCursorMeta({ onlyAgent });
      await this.readBatchSessionDrivers({ floor, onlyAgent, strictSince, touched });
      drainInvalidatedDays();
      this.lastClearedDays = clearedDays;
      if (!deferClearInvalidated) {
        for (const d of clearedDays) this._inFlightInvalidatedDays.delete(d);
      }
      if (!onlyAgent && !strictSince) this.lastScan = Date.now();
      return touched;
    } catch (err) {
      for (const d of clearedDays) {
        this._inFlightInvalidatedDays.delete(d);
        this._invalidatedDays.add(d);
      }
      throw err;
    } finally {
      if (this.pendingReplaySids.size) this.refreshPendingReplay();
      this._scanTouched = null;
      this._retainedRemoteHostDays.clear();
    }
  }

  async refreshClaudeLogActivity(scannedPaths) {
    const activity = new Map();
    for (const [file, fc] of this.files) {
      if (fc.agent !== "claude" || fc.sub || !fc.sid || !fc.live?.at) continue;
      const sid = fc.sid;
      if (!scannedPaths.has(file)) {
        if (activity.get(sid)) continue;
        // Confirm absence explicitly. A failed or limited directory walk does not prove deletion.
        let missing;
        try { missing = !(await fsp.stat(file)).isFile(); }
        catch (error) {
          missing = error.code === "ENOENT" || error.code === "ENOTDIR";
        }
        if (missing) { activity.set(sid, null); continue; }
      }
      activity.set(sid, Math.max(activity.get(sid) || 0, fc.live.at));
    }
    this.claudeLogActivity = activity;
  }

  desktopDatabases() { return listDesktopDatabases(this.settings); }
  desktopDatabasesAsync() { return listDesktopDatabasesAsync(this.settings); }
  readDesktopDatabases(opts) { return readDesktopDbLogs(this, opts); }

  async walk(dir, depth, agent = "", visitedReal = null) {
    const out = [];
    const isJsonl = (name) => /\.jsonl(?:\.zstd|\.zst)?$/i.test(String(name || ""));
    const isCustom = Boolean(AGENTS[agent]?.customTracking);
    let seenDirs = visitedReal;
    if (isCustom && !seenDirs) {
      seenDirs = new Set();
      try { seenDirs.add(pathKey(await fsp.realpath(dir))); } catch { seenDirs.add(pathKey(dir)); }
    }
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch (e) {
      if (e?.code === "ENOTDIR" || e?.code === "ENOENT") {
        try {
          if (isJsonl(dir) && (await fsp.stat(dir)).isFile()) out.push(dir);
        } catch { /* missing */ }
      }
      return out;
    }
    const drvStream = getDriver(agent)?.stream;
    const skipDirs = drvStream?.skipDirs;
    const onlyFiles = drvStream?.onlyFiles;
    const ignoreFiles = drvStream?.ignoreFiles;
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (isCustom && (e.isDirectory() || e.isSymbolicLink())) {
        if (isSkippedCustomDir(e.name)) continue;
        if (depth > 0 && await resolveDirEntryAsync(p, e, seenDirs)) {
          out.push(...await this.walk(p, depth - 1, agent, seenDirs));
        }
      } else if (e.isDirectory()) {
        if (skipDirs && skipDirs.includes(e.name)) continue;
        if (depth > 0) out.push(...await this.walk(p, depth - 1, agent));
      } else if (e.isFile()) {
        const lower = e.name.toLowerCase();
        if (onlyFiles) {
          if (onlyFiles.includes(lower)) out.push(p);
        } else if (ignoreFiles && ignoreFiles.includes(lower)) {
          continue;
        } else if (isJsonl(lower)) {
          out.push(p);
        }
      }
    }
    return out;
  }

  readCodexTitles(opts) { return readCodexTitlesState(this, opts); }
  applyCodexTitles() { return applyCodexTitlesState(this); }
  readCodexArchived(opts) { return readCodexArchivedState(this, opts); }
  deskRoots() { return claudeDeskRoots(); }
  readClaudeDesktop() { return readClaudeDesktopLogs(this); }
  readClaudeSideChats() { return readClaudeSideChatProcs(this); }
  applyClaudeDesktop() { return applyClaudeDesktopState(this); }
  readCursorMeta(opts) { return readCursorDbMetadata(this, opts); }
  readBatchSessionDrivers(opts) { return readBatchSessionDriverLogs(this, opts); }
  readGrokBotSessions(opts) { return readGrokBotLogs(this, opts); }
  readMuseSessions(opts) { return readMuseLogs(this, opts); }
  readKimiCodeSessions(opts) { return readKimiCodeLogs(this, opts); }
  readDoubaoWorkSessions(opts) { return readDoubaoWorkLogs(this, opts); }
  readGeminiCliSessions(opts) { return readGeminiCliLogs(this, opts); }
  readChatCutSessions(opts) { return readChatCutLogs(this, opts); }
  readAntigravityWorkspaces(opts) { return readAntigravityWorkspaceRootsState(this, opts); }

  _isDirectlyArchived(sid) {
    if (!sid) return false;
    return this.archivedClaude.has(sid) || this.archived.has(sid) || !!this.meta.get(sid)?.archived;
  }

  isArchived(sid) {
    let cur = String(sid || "").trim();
    if (!cur) return false;
    const visited = new Set();
    for (let depth = 0; depth < 8 && cur; depth++) {
      if (visited.has(cur)) break;
      visited.add(cur);
      if (this._isDirectlyArchived(cur)) return true;
      cur = this.parentSidOf(cur);
    }
    return false;
  }

  archivedSids() {
    const out = new Set();
    for (const sid of this.archivedClaude || []) out.add(sid);
    for (const sid of this.archived || []) out.add(sid);
    for (const [sid, m] of this.meta || []) if (m?.archived) out.add(sid);
    if (!out.size) return out;
    for (const sid of this.meta?.keys?.() || []) if (!out.has(sid) && this.isArchived(sid)) out.add(sid);
    for (const sid of this.deskBySid?.keys?.() || []) if (!out.has(sid) && this.isArchived(sid)) out.add(sid);
    for (const sid of this.cursorParents?.keys?.() || []) if (!out.has(sid) && this.isArchived(sid)) out.add(sid);
    for (const sid of this.subagentSids || []) if (!out.has(sid) && this.isArchived(sid)) out.add(sid);
    return out;
  }

  hidden(sid) {
    if (this.settings.hideArchived === false) return false;
    return this.isArchived(sid);
  }

  // ----- file caches -----
  ensureFile(p, agent) {
    let fc = this.files.get(p);
    if (!fc) {
      const base = path.basename(p).replace(/\.jsonl(?:\.zstd|\.zst)?$/i, "");
      const flat = p.replace(/\\/g, "/");
      const sm = !isCodexLog(agent) && /([0-9a-f]{8}-[0-9a-f-]{27})\/subagents\/agent-([^/]+)\.jsonl$/i.exec(flat);
      const agm = agent === "antigravity" ? /\/brain\/([^/]+)\/\.system_generated\/logs\/transcript\.jsonl$/i.exec(flat) : null;
      const sid = sm ? sm[1] : agm ? agm[1] : base.startsWith("session-") ? base : (/([0-9a-f]{8}-[0-9a-f-]{27})/.exec(base) || [])[1] || base;
      fc = {
        path: p, agent, size: 0, offset: 0, mtime: 0,
        sid, id: sid, cwd: "", app: base.startsWith("session-") ? "dsh" : agent === "antigravity" ? ((flat.includes("/.gemini/antigravity-cli/") || flat.includes("/antigravity/cli/brain/")) ? "cli" : "antigravity") : "",
        model: "", days: new Map(), msgs: new Map(), titles: new Map(),
        live: null, zstd: /\.(?:zstd|zst)$/i.test(p),
        sub: sm ? sm[2] : "", parentSid: sm ? sm[1] : "",
        remoteHost: resolveRemoteHostForPath(p, this.settings),
        metaRead: false,
      };
      this.files.set(p, fc);
    } else if (fc.remoteHost === undefined) {
      fc.remoteHost = resolveRemoteHostForPath(p, this.settings);
    }
    return fc;
  }

  dayFor(fc, key) {
    let day = fc.days.get(key);
    if (!day) fc.days.set(key, day = { sess: new Map(), prompts: 0 });
    return day;
  }

  touchSess(fc, touched, ms, sid, cwd, app) {
    const key = dayKey(ms, this.cfg);
    touched.add(key);
    const day = this.dayFor(fc, key);
    let s = day.sess.get(sid);
    if (!s) day.sess.set(sid, s = { proj: projectName(cwd), cwd: cwd || "", app: app || "", agent: fc.agent, ...(fc.remoteHost ? { remoteHost: fc.remoteHost } : {}), ts: [], text: "" });
    else if (fc.remoteHost && !s.remoteHost) s.remoteHost = fc.remoteHost;
    if (s.ts.length < MAX_TS) s.ts.push(dayMinute(ms, this.cfg));
    return { key, day, s };
  }

  liveOf(fc, sid, ms) {
    const rh = fc.remoteHost || "";
    if (!fc.live) {
      fc.live = { sid, agent: fc.agent, ...(rh ? { remoteHost: rh } : {}), at: 0, state: "run", step: "", todo: null, err: "", lastText: "", model: "", title: "" };
      if (ms >= fc.live.at) fc.live.at = ms;
      return fc.live;
    }
    if (!fc.lives && fc.live.sid === sid) {
      if (rh && !fc.live.remoteHost) fc.live.remoteHost = rh;
      if (ms >= fc.live.at) fc.live.at = ms;
      return fc.live;
    }
    if (!fc.lives) fc.lives = new Map([[fc.live.sid, fc.live]]);
    let v = fc.lives.get(sid);
    if (!v) fc.lives.set(sid, v = { sid, agent: fc.agent, ...(rh ? { remoteHost: rh } : {}), at: 0, state: "run", step: "", todo: null, err: "", lastText: "", model: "", title: "" });
    else if (rh && !v.remoteHost) v.remoteHost = rh;
    if (ms >= v.at) v.at = ms;
    fc.live = v;
    return v;
  }

  noteClientTitle(sid, title, { fc = null, custom = false, filesBySid = null } = {}) {
    const clean = String(title || "").replace(/\s+/g, " ").trim().slice(0, 120);
    if (!sid || !clean) return;
    if (!custom && isPlaceholderClientTitle(clean)) return;
    if (custom) this.customTitles.add(sid);
    else if (this.customTitles.has(sid)) return;
    const prev = this.titles.get(sid);
    this.titles.set(sid, clean);
    this.clientTitles.add(sid);
    if (prev !== clean) this.dirty = true;
    const touched = this._scanTouched instanceof Set ? this._scanTouched : null;
    const markDays = (f) => {
      if (touched && f?.days instanceof Map) {
        for (const day of f.days.keys()) touched.add(day);
      }
    };
    if (fc) {
      fc.titles?.set(sid, clean);
      if (fc.live && fc.live.sid === sid) fc.live.title = clean;
      const lv = fc.lives?.get(sid);
      if (lv) lv.title = clean;
      if (prev !== clean) markDays(fc);
    }
    const m = this.meta.get(sid);
    if (m) {
      m.title = clean;
      m.clientTitle = true;
      if (custom) m.customTitle = true;
      if (prev !== clean) this.dirty = true;
    }
    if (!filesBySid && prev === clean && (!m || (m.title === clean && m.clientTitle))) return;
    const targets = filesBySid ? (filesBySid.get(sid) || []) : this.files.values();
    for (const f of targets) {
      const matched = Boolean(f?.sid === sid || f?.lives?.has?.(sid));
      if (matched) {
        f.titles?.set(sid, clean);
        if (prev !== clean) markDays(f);
      }
      if (f?.live && f.live.sid === sid) f.live.title = clean;
      const lv = f?.lives?.get(sid);
      if (lv) lv.title = clean;
    }
  }

  hasClientTitle(sid) {
    return Boolean(sid && (this.clientTitles.has(sid) || this.meta.get(sid)?.clientTitle));
  }

  markSubagent(sid, parentSid = "", isSubagent = false) {
    if (!sid) return;
    if (isSubagent || (parentSid && parentSid !== sid)) {
      (this.subagentSids ||= new Set()).add(sid);
    }
  }

  markSideQuestion(sid, isSide = true) {
    if (!sid) return;
    const set = (this.sideQuestionSids ||= new Set());
    if (isSide) set.add(sid);
    else set.delete(sid);
  }

  isSideQuestionSession(sid) {
    if (!sid) return false;
    if (this.sideQuestionSids?.has(sid)) return true;
    return Boolean(this.meta.get(sid)?.isSideQuestion);
  }

  noteMeta(fc, sid, patch) {
    let m = this.meta.get(sid);
    if (!m) this.meta.set(sid, m = { sid, agent: fc.agent, title: "", text: "", cwd: fc.cwd || "", app: fc.app || "", model: "", lastAt: 0, out: 0, fresh: 0, cached: 0, calls: 0, segs: [], state: "idle", step: "", todo: null, err: "", lastText: "", archived: this.archived.has(sid) || this.archivedClaude.has(sid) });
    Object.assign(m, patch);
    const rh = patch?.remoteHost || fc?.remoteHost || m.remoteHost || "";
    if (rh) m.remoteHost = rh;
    if (!fc?.sub && fc?.parentSid && fc.parentSid !== sid && !m.parentSid) m.parentSid = fc.parentSid;
    if ((!fc?.sub && fc?.isSubagent) || patch?.isSubagent) m.isSubagent = true;
    this.markSubagent(sid, m.parentSid, Boolean(m.isSubagent));
    if (patch && "isSideQuestion" in patch) {
      m.isSideQuestion = Boolean(patch.isSideQuestion);
    } else if (!fc?.sub && typeof fc?.isSideQuestion === "boolean" && !fc?.lives?.size) {
      m.isSideQuestion = fc.isSideQuestion;
    }
    if ("isSideQuestion" in m) this.markSideQuestion(sid, Boolean(m.isSideQuestion));
    if (this.titles.has(sid) && (this.customTitles.has(sid) || !m.customTitle)) {
      m.title = this.titles.get(sid);
      m.clientTitle = this.clientTitles.has(sid) || Boolean(m.clientTitle);
      if (this.customTitles.has(sid)) m.customTitle = true;
    }
    return m;
  }

  isSubagentSession(sid) {
    if (!sid) return false;
    if (this.subagentSids?.has(sid)) return true;
    const m = this.meta.get(sid);
    if (m && (m.isSubagent || (m.parentSid && m.parentSid !== sid))) return true;
    const desk = this.deskBySid?.get(sid);
    if (desk?.parentSid && desk.parentSid !== sid) return true;
    const cp = this.cursorParents?.get(sid);
    return Boolean(cp && cp !== sid);
  }

  _subtractFileMsgMeta(fc) {
    if (!(fc?.msgs instanceof Map) || !fc.msgs.size) return;
    for (const m of fc.msgs.values()) {
      if (!m?.sid) continue;
      const meta = this.meta.get(m.sid);
      if (!meta) continue;
      const nCalls = Math.max(1, Number(m.calls) || 1);
      meta.out = Math.max(0, (meta.out || 0) - (m.out || 0));
      meta.fresh = Math.max(0, (meta.fresh || 0) - (m.fresh || 0));
      meta.cached = Math.max(0, (meta.cached || 0) - (m.cached || 0));
      meta.calls = Math.max(0, (meta.calls || 0) - nCalls);
    }
  }

  // ----- JSONL agents -----
  async readJsonl(p, agent, st, touched) {
    const fc = this.ensureFile(p, agent);
    if (fc.sub && !fc.metaRead) {
      fc.metaRead = true;
      this.readSubMeta(p, fc).catch(() => {});
    }
    const fh = await fsp.open(p, "r");
    try {
      const replaced = await codexPrefixChanged(fh, fc, st.size);
      if (this.files.get(p) !== fc) return;
      const wasCompressed = Boolean(fc.zstd || fc.zOff > 0 || fc.zHead || fc.zCarry);
      const compactedChanged = Boolean(fc.compacted && (st.size !== fc.size || st.mtimeMs !== fc.mtime));
      if (st.size < fc.size || wasCompressed || compactedChanged || replaced) {
        if (fc.days instanceof Map) for (const k of fc.days.keys()) touched?.add?.(k);
        this._subtractFileMsgMeta(fc);
        resetCodexHeader(this, fc);
        fc.size = 0; fc.offset = 0; fc.zstd = false; fc.zOff = 0; fc.zHead = ""; fc.zCarry = ""; fc._streamSidSet = false; fc.compacted = false;
        fc.days = new Map(); fc.msgs = new Map(); fc.titles = new Map();
        fc.live = null; fc.lives = null; fc.tot = null; fc.tasks = null;
        fc.rounds = null; fc.roundsBySid = null; fc.roundsSid = ""; fc.hook = null;
        fc.firstStepIndex = null; fc.hasToolCalls = false; fc.isSideQuestion = false; fc.sideBtw = null;
        if (wasCompressed) this.dirty = true;
      }
      fc.mtime = st.mtimeMs;
      if (st.size === fc.offset) { fc.size = st.size; return; }
      const readStart = fc.offset;
      const len = st.size - readStart;
      const buf = Buffer.alloc(len);
      await fh.read(buf, 0, buf.length, readStart);
      if (this.files.get(p) !== fc) return;
      fc.size = st.size;
      const end = buf.lastIndexOf(10);
      const isGeneric = AGENTS[agent]?.customTrackingFormat === "generic-jsonl";
      let chunk = "";
      if (end >= 0) {
        fc.offset += end + 1;
        chunk = buf.toString("utf8", 0, end);
        if (readStart === 0) chunk = stripBom(chunk);
      }
      if (isGeneric) {
        const tailStart = end >= 0 ? end + 1 : 0;
        const tail = buf.subarray(tailStart);
        if (tail.length > 0 && tail.length <= 262144) {
          let tailText = tail.toString("utf8").trim();
          if (readStart === 0 && tailStart === 0) tailText = stripBom(tailText);
          if (tailText) {
            try {
              JSON.parse(tailText);
              chunk = chunk ? `${chunk}\n${tailText}` : tailText;
              fc.offset = st.size;
            } catch { /* partial line still being written; keep offset before tail */ }
          } else if (end < 0) {
            fc.offset = st.size;
          }
        }
      }
      if (!chunk) return;
      const lines = splitLines(chunk);
      this.dirty = true;
      for (let i = 0; i < lines.length; i++) {
        if (this.files.get(p) !== fc) return;
        this.ingestJsonl(lines[i], fc, touched);
        if (i % 500 === 499) await new Promise((r) => setImmediate(r));
      }
    } finally { await fh.close(); }
  }

  _ingestCtx() {
    return (this._ctx ||= {
      usage: this,
      startRound,
      finishRound,
      stepText,
      dayKey: (ms) => dayKey(ms, this.cfg),
      projectName,
      inferWorkspaceRoot,
    });
  }

  ingestJsonl(line, fc, touched) {
    if (!line) return;
    if (fc.agent === "claude" && fc.sub) this.subLine(fc, line);
    ingestAgentLine(fc.agent, this._ingestCtx(), line, fc, touched);
  }

  ingestClaude(line, fc, touched) { return ingestClaudeLine(this._ingestCtx(), line, fc, touched); }
  ingestCodex(line, fc, touched) { return ingestCodexLine(this._ingestCtx(), line, fc, touched); }
  ingestWorkbuddy(line, fc, touched) { return ingestWorkbuddyLine(this._ingestCtx(), line, fc, touched); }
  ingestAntigravity(line, fc, touched) { return ingestAntigravityLine(this._ingestCtx(), line, fc, touched); }
  ingestCursor(line, fc, touched) { return ingestCursorLine(this._ingestCtx(), line, fc, touched); }

  // ---- Claude Code subagents ----
  subOf(sid, id) {
    let m = this.subs.get(sid);
    if (!m) this.subs.set(sid, m = new Map());
    let r = m.get(id);
    if (!r) m.set(id, r = { id, desc: "", type: "", bg: false, start: 0, at: 0, state: "run", step: "", last: "", end: "", endAt: 0, tok: new Map() });
    return r;
  }

  subsOf(sid) {
    return [...(this.subs.get(sid) || new Map()).values()].filter((r) => r.start).sort((a, b) => a.start - b.start);
  }

  async readSubMeta(p, fc) {
    try {
      const m = JSON.parse(await fsp.readFile(p.replace(/\.jsonl$/, ".meta.json"), "utf8"));
      const r = this.subOf(fc.parentSid, fc.sub);
      r.desc = String(m.description || "");
      r.type = String(m.agentType || "");
      r.bg = m.requestShape === "background";
    } catch { /* older versions lack meta */ }
  }

  subLine(fc, line) {
    if (!/"isSidechain"\s*:\s*true/.test(line)) return;
    let d;
    try { d = JSON.parse(line); } catch { return; }
    const ms = Date.parse(d.timestamp);
    if (!ms) return;
    const r = this.subOf(fc.parentSid, fc.sub);
    if (!r.start || ms < r.start) r.start = ms;
    if (ms < r.at) return;
    r.at = ms;
    if (r.end && ms > r.endAt) r.end = "";
    const c = d.message && d.message.content;
    if (d.type === "user") {
      if (!r.end && !r.handed) r.state = "run";
      const rawText = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b && b.type === "text").map((b) => b.text || "").join("") : "";
      if (rawText && !(Array.isArray(c) && c.some((b) => b && b.type === "tool_result")) && parseBtwPrompt(rawText).isBtw) {
        recordSideBtw(fc, ms, rawText, d.uuid || String(ms), "sidechain", { sid: fc.sub || fc.sid || "", parentSid: fc.parentSid || "" });
      }
      return;
    }
    const stop = d.message && d.message.stop_reason;
    const tools = (Array.isArray(c) ? c : []).filter((b) => b && b.type === "tool_use");
    if (tools.length) r.handed = tools.some((b) => b.name === "SubagentHandback");
    if (!r.end) r.state = r.handed || stop === "end_turn" || stop === "stop_sequence" ? "done" : "run";
    for (const b of tools) if (b.name !== "SubagentHandback") r.step = stepText(b.name, b.input);
    const hb = tools.find((b) => b.name === "SubagentHandback");
    const said = (Array.isArray(c) ? c : []).filter((b) => b && b.type === "text").map((b) => b.text || "").join("\n").trim();
    if (hb && hb.input) r.last = String(hb.input.message || hb.input.report || hb.input.result || "");
    else if (said && !r.handed) r.last = said;
    if (said && fc.sideBtw?.length) finishSideBtw(fc, ms, said, d.parentUuid || "", d.uuid || "", fc.sub || fc.sid || "");
    const u = d.message && d.message.usage;
    if (u && d.message.id) r.tok.set(d.message.id, (u.output_tokens || 0) + (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0));
  }

  subNotice(sid, text, ms) {
    const id = (/<task-id>([^<]+)<\/task-id>/.exec(text) || [])[1], st = (/<status>([^<]+)<\/status>/.exec(text) || [])[1];
    if (!id || !st) return;
    const known = this.subs.get(sid) && this.subs.get(sid).get(id), sum = /<summary>Agent "([^"]*)"/.exec(text);
    if (!known && !sum) return;
    const r = this.subOf(sid, id);
    if (!r.desc && sum) r.desc = sum[1];
    if (!r.start) r.start = ms;
    if (ms < r.endAt) return;
    r.end = st; r.endAt = ms; r.at = Math.max(r.at, ms);
    r.state = st === "completed" ? "done" : "fail";
  }

  // ----- zstd JSONL (DeepSeek Harness & custom .jsonl.zst) -----
  async readDsh(p, st, touched) {
    if (/\.(?:zstd|zst)$/i.test(p) || await hasZstdMagic(p)) {
      this.ensureFile(p, "dsh").zstd = true;
      return this.readZstdJsonl(p, "dsh", st, touched);
    }
    return this.readJsonl(p, "dsh", st, touched);
  }

  async readZstdJsonl(p, agent, st, touched) {
    const fc = this.ensureFile(p, agent);
    if (fc.mtime === st.mtimeMs && fc.size === st.size) return;
    const fd = await fsp.open(p, "r");
    try {
      const head = Buffer.alloc(Math.min(64, st.size));
      await fd.read(head, 0, head.length, 0);
      const headHex = head.toString("hex");
      const grown = !fc.compacted && fc.zOff > 0 && st.size >= fc.zOff && fc.zHead === headHex;
      const from = grown ? fc.zOff : 0;
      const raw = Buffer.alloc(st.size - from);
      await fd.read(raw, 0, raw.length, from);
      let bytes = null, used = raw.length;
      try { bytes = decompress(raw); }
      catch {
        for (let i = raw.length - 4; i > 0 && !bytes; i--) {
          if (raw[i] !== 0x28 || raw[i + 1] !== 0xb5 || raw[i + 2] !== 0x2f || raw[i + 3] !== 0xfd) continue;
          try { bytes = decompress(raw.subarray(0, i)); used = i; } catch { /* an earlier frame */ }
        }
        if (!bytes) return;
      }
      if (!grown) {
        if (fc.days instanceof Map) for (const k of fc.days.keys()) touched?.add?.(k);
        this._subtractFileMsgMeta(fc);
        resetCodexHeader(this, fc);
        fc.offset = 0; fc.zstd = true; fc._streamSidSet = false; fc.compacted = false;
        fc.days = new Map(); fc.msgs = new Map(); fc.titles = new Map(); fc.live = null; fc.lives = null; fc.tot = null; fc.tasks = null; fc.rounds = null; fc.roundsBySid = null; fc.roundsSid = ""; fc.hook = null; fc.zCarry = "";
        fc.firstStepIndex = null; fc.hasToolCalls = false; fc.isSideQuestion = false; fc.sideBtw = null;
      }
      if (this.files.get(p) !== fc) return;
      fc.mtime = used === raw.length ? st.mtimeMs : 0;
      fc.size = from + used;
      fc.zOff = from + used;
      fc.zHead = headHex;
      let decoded = Buffer.from(bytes).toString("utf8");
      if (from === 0 && !fc.zCarry) decoded = stripBom(decoded);
      const text = (fc.zCarry || "") + decoded;
      const cut = text.lastIndexOf("\n");
      fc.zCarry = cut < 0 ? text : text.slice(cut + 1);
      const lines = cut < 0 ? [] : splitLines(text.slice(0, cut));
      if (AGENTS[agent]?.customTrackingFormat === "generic-jsonl" && used === raw.length && fc.zCarry.trim()) {
        try {
          JSON.parse(fc.zCarry.trim());
          lines.push(fc.zCarry.trim());
          fc.zCarry = "";
        } catch { /* partial trailing line */ }
      }
      this.dirty = true;
      for (let i = 0; i < lines.length; i++) {
        if (this.files.get(p) !== fc) return;
        this.ingestJsonl(lines[i], fc, touched);
        if (i % 500 === 499) await new Promise((r) => setImmediate(r));
      }
    } finally { await fd.close(); }
  }

  ingestDsh(line, fc, touched) { return ingestDshLine(this._ingestCtx(), line, fc, touched); }

  invalidateRemoteHostCache(hostId, hostDir = "") {
    if (!hostId && !hostDir) return { removed: 0, days: [] };
    let removed = 0;
    const days = new Set();
    const removedSids = new Set();
    for (const [p, fc] of this.files) {
      const inDir = Boolean(hostDir && isPathInsideDir(p, hostDir));
      if ((hostId && fc?.remoteHost === hostId) || inDir) {
        if (fc?.days instanceof Map) {
          for (const d of fc.days.keys()) {
            days.add(d);
            this._invalidatedDays.add(d);
          }
        }
        if (fc?.sid) removedSids.add(fc.sid);
        if (fc?.titles instanceof Map) for (const k of fc.titles.keys()) removedSids.add(k);
        if (fc?.live?.sid) removedSids.add(fc.live.sid);
        if (fc?.lives instanceof Map) for (const k of fc.lives.keys()) removedSids.add(k);
        this.files.delete(p);
        removed += 1;
      }
    }
    if (hostId) {
      for (const [sid, m] of this.meta) {
        if (m?.remoteHost === hostId) {
          removedSids.add(sid);
          this.meta.delete(sid);
          removed += 1;
        }
      }
    }
    if (hostId && this._retainedRemoteHostDays?.has(hostId)) {
      for (const d of this._retainedRemoteHostDays.get(hostId)) {
        days.add(d);
        this._invalidatedDays.add(d);
      }
      this._retainedRemoteHostDays.delete(hostId);
    }
    if (removedSids.size > 0) {
      const survivingTitles = new Set();
      const survivingClientTitles = new Set();
      const survivingCustomTitles = new Set();
      for (const [sid, m] of this.meta) {
        if (m?.title) survivingTitles.add(sid);
        if (m?.clientTitle) survivingClientTitles.add(sid);
        if (m?.customTitle) survivingCustomTitles.add(sid);
      }
      for (const fc of this.files.values()) {
        if (fc?.titles instanceof Map) {
          for (const sid of fc.titles.keys()) {
            survivingTitles.add(sid);
            survivingClientTitles.add(sid);
          }
        }
        if (fc?.live?.sid && fc.live.title) survivingTitles.add(fc.live.sid);
        if (fc?.lives instanceof Map) {
          for (const [sid, lv] of fc.lives) {
            if (lv?.title) survivingTitles.add(sid);
          }
        }
      }
      for (const sid of removedSids) {
        if (!survivingTitles.has(sid) && this.titles?.delete?.(sid)) removed += 1;
        if (!survivingClientTitles.has(sid)) this.clientTitles?.delete?.(sid);
        if (!survivingCustomTitles.has(sid)) this.customTitles?.delete?.(sid);
      }
    }
    if (removed > 0 || days.size > 0) this.dirty = true;
    this._sqliteDbStamps?.clear?.();
    return { removed, days: [...days].sort() };
  }

  _resolveParentInfo(meta) { return resolveParentInfo(this, meta); }
  summary(key) { return summarizeDay(this, key); }
  day(key) { return this.summary(key); }
  liveSessions(opts) { return buildLiveSessions(this, opts); }
  liveForSids(sids, opts) { return buildLiveForSids(this, sids, opts); }
  sessions(opts) { return buildRecentSessions(this, opts); }
  clientProjectFolders() { return this._clientProjectsLoaded ? this.clientProjects : null; }
}
