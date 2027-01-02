// Agent Deck — non-JSONL session source adapters (SQLite + driver.sessionBatch engine).

import fs from "fs";
import os from "os";
import { dayKey } from "../constants.js";
import { historyScopeToken } from "./history-scope.js";
import {
  desktopSessions,
  desktopMessages,
  DELEGATING_SQLITE_AGENTS,
  delegatedSidsFor,
} from "./desktop-sessions.js";
import { t3CodeDataDir } from "../adapters/t3code-sessions.js";
import { startRound, finishRound } from "./agent-ingestors.js";
import { getDriver, listProjectDrivers, listSessionBatchDrivers, listSqliteDrivers } from "../drivers/index.js";
import { normalizeClientProjectFolders } from "../projects/folders.js";
import { isPlaceholderClientTitle } from "../host/session-paths.js";
import { listCustomTrackingAgents, isCustomTrackingFormatSqlite, resolveCustomTrackingPath } from "./custom-tracking.js";
import { remoteGeminiDirs, remoteHostDatabases, remoteKimiCodeDirGroups, resolveRemoteHostForPath } from "../remote-ssh/cache-paths.js";
import { discoverCustomSqliteDbs, discoverCustomSqliteDbsAsync } from "../adapters/sqlite-session-helpers.js";
import { buildFilesBySid } from "./usage-summary.js";

export { discoverCustomSqliteDbs, t3CodeDataDir };
export {
  parseAntigravityAnnotation,
  readAntigravityWorkspaceRoots,
  readCodexTitles,
  applyCodexTitles,
  readCodexArchived,
  deskRoots,
  readClaudeDesktop,
  prepareClaudeSideChats,
  readClaudeSideChats,
  applyClaudeDesktop,
  readCursorMeta,
} from "./aux-session-meta.js";

const fsp = fs.promises;
const home = () => os.homedir();

function pruneAgentSessions(usage, agent, keep, touched) {
  for (const [fileKey, fc] of [...usage.files]) {
    if (fc.agent !== agent || keep.has(fc.sid)) continue;
    for (const day of fc.days?.keys() || []) touched.add(day);
    usage.files.delete(fileKey);
    usage.dirty = true;
  }
  for (const [sid, m] of [...usage.meta]) {
    if (m.agent === agent && !keep.has(sid)) {
      usage.meta.delete(sid);
      usage.dirty = true;
    }
  }
}

const historyScope = (usage, agent, opts) => (typeof usage.historyToken === "function"
  ? usage.historyToken(agent, opts)
  : historyScopeToken(usage.settings, agent, usage.cfg, { primary: usage.isPrimary?.(agent) }));

function createAdapterFc({ key, agent, sid, cwd = "", app = "desktop", model = "", size, scope, mtime, metaRead, title = "", remoteHost = "", previous, touched }) {
  for (const day of previous?.days?.keys() || []) touched.add(day);
  const fc = {
    path: key,
    agent,
    sid,
    id: sid,
    cwd,
    app,
    model,
    size,
    offset: scope,
    mtime,
    days: new Map(),
    msgs: new Map(),
    titles: (title && !isPlaceholderClientTitle(title)) ? new Map([[sid, title]]) : new Map(),
    live: null,
  };
  if (remoteHost) fc.remoteHost = remoteHost;
  if (metaRead !== undefined) fc.metaRead = metaRead;
  return fc;
}

function ingestParsedTurnsAndUsages(usage, fc, {
  previous,
  touched,
  floor = 0,
  strictSince = false,
  defaultAt = 0,
  entries = [],
  usages = [],
  title = "",
  fallbackModel = "",
  isAssistantFinished = (e) => !e.streaming,
} = {}) {
  const { agent, sid, cwd, app } = fc;
  let firstText = "";
  let firstEntryAt = 0;
  for (const e of entries) {
    const at = e.at || defaultAt;
    if (!at) continue;
    if (strictSince && at < floor) continue;
    if (usage.stale(agent, at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;
    if (!firstEntryAt || at < firstEntryAt) firstEntryAt = at;
    const { day, s } = usage.touchSess(fc, touched, at, sid, cwd, app);
    const v = usage.liveOf(fc, sid, at);
    v.cwd = cwd;
    v.app = app;
    if (fallbackModel && !v.model) v.model = fallbackModel;
    v.title = title;
    if (e.role === "user" && e.text?.trim()) {
      day.prompts++;
      startRound(fc, at, e.text, e.id);
      if (!firstText) firstText = e.text.slice(0, 300);
      s.text = firstText;
      v.state = "run";
    } else if (e.role === "assistant") {
      if (e.summaryText !== undefined) {
        if (e.isTurnReply && e.summaryText) {
          v.lastText = e.summaryText;
          finishRound(fc, at, e.summaryText, !e.isStreaming);
        }
        v.state = e.isStreaming ? "run" : "wait";
      } else {
        if (e.text) {
          v.lastText = e.text;
          finishRound(fc, at, e.text, isAssistantFinished(e));
        }
        v.state = isAssistantFinished(e) ? "wait" : "run";
      }
    }
  }

  let out = 0;
  let fresh = 0;
  let cached = 0;
  let calls = 0;
  for (const u of usages) {
    const at = u.at || defaultAt;
    if (!at) continue;
    if (strictSince && at < floor) continue;
    if (usage.stale(agent, at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;
    const { key: dayId, s } = usage.touchSess(fc, touched, at, sid, cwd, app);
    const model = u.model || fallbackModel || "";
    fc.msgs.set(`${agent}:${u.id}`, { key: dayId, sid, proj: s.proj, model, out: u.out, fresh: u.fresh, cached: u.cached, at });
    out += u.out;
    fresh += u.fresh;
    cached += u.cached;
    calls += 1;
  }

  return { out, fresh, cached, calls, firstText, firstEntryAt };
}

function commitParsedSession(usage, fc, { previous, key, sid, clientTitle = false, title = "", meta, alwaysSave = false } = {}) {
  if (fc.live) {
    fc.live.turns = fc.rounds?.list.length || 0;
    fc.live.rounds = fc.rounds?.list || [];
    if (clientTitle && title) usage.noteClientTitle(sid, title, { fc });
    usage.noteMeta(fc, sid, {
      ...meta,
      turns: fc.live.turns,
      rounds: fc.live.rounds,
    });
    usage.files.set(key, fc);
    usage.dirty = true;
    return;
  }
  if (alwaysSave) {
    usage.files.set(key, fc);
    usage.dirty = true;
    return;
  }
  if (previous) {
    usage.files.delete(key);
    usage.meta.delete(sid);
    usage.dirty = true;
  }
}

export function desktopDatabases(settings = null) {
  const ctx = { homeDir: home(), platform: process.platform, env: process.env };
  const dbs = [];
  for (const driver of listSqliteDrivers()) {
    for (const db of driver.sqlite.dbPaths(ctx) || []) dbs.push([db, driver.id]);
  }
  for (const entry of listCustomTrackingAgents(settings)) {
    if (entry.enabled === false || !isCustomTrackingFormatSqlite(entry.format)) continue;
    for (const db of discoverCustomSqliteDbs(resolveCustomTrackingPath(entry))) dbs.push([db, entry.id]);
  }
  for (const pair of remoteHostDatabases(settings)) {
    if (fs.existsSync(pair[0])) dbs.push(pair);
  }
  return dbs;
}

export async function desktopDatabasesAsync(settings = null) {
  const ctx = { homeDir: home(), platform: process.platform, env: process.env };
  const driverGroups = await Promise.all(listSqliteDrivers().map(async (driver) => {
    const list = typeof driver.sqlite.dbPathsAsync === "function"
      ? await driver.sqlite.dbPathsAsync(ctx)
      : (driver.sqlite.dbPaths(ctx) || []);
    return list.map((db) => [db, driver.id]);
  }));
  const dbs = driverGroups.flat();
  for (const entry of listCustomTrackingAgents(settings)) {
    if (entry.enabled === false || !isCustomTrackingFormatSqlite(entry.format)) continue;
    for (const db of await discoverCustomSqliteDbsAsync(resolveCustomTrackingPath(entry))) dbs.push([db, entry.id]);
  }
  for (const [db, agent] of remoteHostDatabases(settings)) {
    if (await fsp.access(db).then(() => true, () => false)) dbs.push([db, agent]);
  }
  return dbs;
}

async function sqliteDbFingerprint(dbPath) {
  let st;
  try {
    st = await fsp.stat(dbPath);
  } catch {
    return "";
  }
  let changeCounter = "";
  let fh = null;
  try {
    fh = await fsp.open(dbPath, "r");
    const buf = Buffer.alloc(4);
    const { bytesRead } = await fh.read(buf, 0, 4, 24);
    if (bytesRead === 4) changeCounter = buf.toString("hex");
  } catch { /* ignore */ } finally {
    await Promise.resolve(fh?.close()).catch(() => {});
  }
  let walPart = "";
  const walPath = `${dbPath}-wal`;
  try {
    const wst = await fsp.stat(walPath);
    if (wst.size > 0) {
      let wfh = null;
      let sample = "";
      try {
        wfh = await fsp.open(walPath, "r");
        const head = Buffer.alloc(Math.min(32, wst.size));
        await wfh.read(head, 0, head.length, 0);
        if (wst.size > 32) {
          const tail = Buffer.alloc(32);
          await wfh.read(tail, 0, 32, wst.size - 32);
          sample = `${head.toString("hex")}:${tail.toString("hex")}`;
        } else {
          sample = head.toString("hex");
        }
      } catch { /* ignore */ } finally {
        await Promise.resolve(wfh?.close()).catch(() => {});
      }
      walPart = `|w:${wst.mtimeMs}:${wst.size}:${sample}`;
    } else {
      walPart = `|w:${wst.mtimeMs}:0`;
    }
  } catch { /* no wal */ }
  return `${st.mtimeMs}:${st.size}:${changeCounter}${walPart}`;
}

export async function readDesktopDatabases(usage, { floor, since = 0, onlyAgent, strictSince, touched }) {
  const delegatedMaps = new Map();
  const failedDelegators = new Set();
  for (const ownerAgent of DELEGATING_SQLITE_AGENTS) {
    if ((!onlyAgent || onlyAgent === ownerAgent) && usage.enabled(ownerAgent)) {
      delegatedMaps.set(ownerAgent, new Map());
    }
  }
  const hasCustomDbs = Object.hasOwn(usage, "desktopDatabases");
  const dbList = !hasCustomDbs && typeof usage.desktopDatabasesAsync === "function"
    ? await usage.desktopDatabasesAsync()
    : usage.desktopDatabases();
  const dbStamps = (usage._sqliteDbStamps ||= new Map());
  const canUseDbStamp = !strictSince && (usage.files?.size || 0) > 0;
  for (const [db, agent] of dbList) {
    if (!usage.enabled(agent) || (onlyAgent && agent !== onlyAgent)) continue;
    const fp = await sqliteDbFingerprint(db);
    if (!fp) continue;
    const dbFloor = strictSince ? floor : (since || usage.historyFloor(agent, { desktopDb: true }));
    const scope = historyScope(usage, agent, { desktopDb: true });
    const cacheId = `${db}|${agent}`;
    const prevStamp = canUseDbStamp ? dbStamps.get(cacheId) : null;
    if (prevStamp && prevStamp.fp === fp && prevStamp.scope === scope && dbFloor >= prevStamp.minFloor) {
      if (prevStamp.delegated?.size && DELEGATING_SQLITE_AGENTS.includes(agent)) {
        const bucket = delegatedMaps.get(agent) || new Map();
        for (const [k, v] of prevStamp.delegated) bucket.set(k, v);
        delegatedMaps.set(agent, bucket);
      }
      continue;
    }
    let delegatedForCache = null;
    if (DELEGATING_SQLITE_AGENTS.includes(agent)) {
      try {
        const delegated = await delegatedSidsFor(agent, db);
        delegatedForCache = delegated;
        const bucket = delegatedMaps.get(agent) || new Map();
        for (const [k, v] of delegated) bucket.set(k, v);
        delegatedMaps.set(agent, bucket);
      } catch (e) {
        failedDelegators.add(agent);
        usage.errors.push({ path: db, message: String(e.message || e) });
        usage.errors = usage.errors.slice(-20);
      }
    }
    try {
      const trackedSids = new Set();
      for (const m of usage.meta.values()) if (m?.agent === agent && m.sid) trackedSids.add(m.sid);
      for (const fc of usage.files.values()) if (fc?.agent === agent && fc.sid) trackedSids.add(fc.sid);
      const sessions = await desktopSessions(db, agent, dbFloor, { trackedSids });
      const remoteHost = resolveRemoteHostForPath(db, usage.settings);
      const filesBySid = sessions.length ? buildFilesBySid(usage.files) : null;
      for (const row of sessions) {
        const key = `${db}#${row.sid}`;
        const nextArch = !!(row.archived || row.deletedAt);
        if (nextArch) usage.archived.add(row.sid); else usage.archived.delete(row.sid);
        const meta = usage.meta.get(row.sid);
        if (meta && !!meta.archived !== nextArch) {
          meta.archived = nextArch;
          usage.dirty = true;
        }
        if (row.deletedAt) continue;
        const previous = usage.files.get(key);
        const hasRealRowTitle = Boolean(row.title && !isPlaceholderClientTitle(row.title));
        if (hasRealRowTitle) usage.noteClientTitle(row.sid, row.title, { fc: previous || null, filesBySid });
        if (previous?.size === row.revision && previous.offset === scope) continue;
        const messages = await desktopMessages(db, agent, row.sid);
        const rowApp = row.app || "desktop";
        const fc = createAdapterFc({
          key,
          agent,
          sid: row.sid,
          cwd: row.cwd || "",
          app: rowApp,
          model: row.model || "",
          size: row.revision,
          scope,
          mtime: row.updatedAt,
          remoteHost,
          previous,
          touched,
        });
        let out = 0, fresh = 0, cached = 0, calls = 0, firstText = "";
        for (const m of messages) {
          if (!m.at || (usage.stale(agent, m.at) && !previous?.days.has(dayKey(m.at, usage.cfg)))) continue;
          const { key: dayId, day, s } = usage.touchSess(fc, touched, m.at, row.sid, fc.cwd, fc.app);
          const v = usage.liveOf(fc, row.sid, m.end || m.at);
          v.cwd = fc.cwd; v.app = fc.app; v.title = row.title || "";
          v.state = m.state; v.step = m.step; v.err = m.error;
          if (m.model) v.model = m.model;
          if (m.role === "user" && m.text.trim()) {
            day.prompts++; startRound(fc, m.at, m.text, m.id);
            if (!firstText) firstText = m.text.slice(0, 300);
            s.text = firstText;
          } else if (m.role === "assistant") {
            if (m.text.trim()) v.lastText = m.text;
            finishRound(fc, m.end || m.at, m.text, m.state === "wait");
            out += m.out; fresh += m.fresh; cached += m.cached; calls++;
            fc.msgs.set(`${agent}:${m.id}`, { key: dayId, sid: row.sid, proj: s.proj, model: m.model || row.model || "", out: m.out, fresh: m.fresh, cached: m.cached, at: m.at });
          }
          if (m.end) usage.touchSess(fc, touched, m.end, row.sid, fc.cwd, fc.app);
        }
        if (!out && !fresh && !cached && (row.out || row.fresh || row.cached)) {
          const sessAt = fc.live?.at || row.updatedAt || row.startedAt;
          if (sessAt && (!usage.stale(agent, sessAt) || previous?.days.has(dayKey(sessAt, usage.cfg)))) {
            const { key: dayId, s } = usage.touchSess(fc, touched, sessAt, row.sid, fc.cwd, fc.app);
            if (!fc.live) {
              const v = usage.liveOf(fc, row.sid, sessAt);
              v.cwd = fc.cwd; v.app = fc.app; v.title = row.title || ""; v.state = row.state || "wait";
            }
            out = row.out || 0; fresh = row.fresh || 0; cached = row.cached || 0;
            if (!calls) calls = 1;
            fc.msgs.set(`${agent}:${row.sid}:session`, { key: dayId, sid: row.sid, proj: s.proj, model: fc.live?.model || row.model || "", out, fresh, cached, at: sessAt });
          }
        }
        if (fc.live && row.state) fc.live.state = row.state;
        const finalTitle = (hasRealRowTitle ? row.title : "") || firstText;
        commitParsedSession(usage, fc, {
          previous,
          key,
          sid: row.sid,
          clientTitle: hasRealRowTitle,
          title: row.title,
          alwaysSave: true,
          meta: fc.live ? { ...fc.live, title: finalTitle, text: firstText, clientTitle: hasRealRowTitle, cwd: fc.cwd, app: fc.app, model: fc.live.model || row.model || "", lastAt: fc.live.at, startedAt: row.startedAt, parentSid: row.parentSid || "", ...(remoteHost ? { remoteHost } : {}), out, fresh, cached, calls, archived: !!row.archived } : null,
        });
      }
      if (!strictSince && !failedDelegators.has(agent)) {
        dbStamps.set(cacheId, {
          fp,
          scope,
          minFloor: Math.min(prevStamp?.minFloor ?? Infinity, dbFloor),
          delegated: delegatedForCache,
        });
      }
    } catch (e) {
      usage.errors.push({ path: db, message: String(e.message || e) });
      usage.errors = usage.errors.slice(-20);
    }
  }
  for (const [ownerAgent, merged] of delegatedMaps) {
    if (failedDelegators.has(ownerAgent)) continue;
    usage.setDelegatedOwners(ownerAgent, merged, touched);
  }
}

function buildAdapterMeta(fc, {
  title = "",
  clientTitle = false,
  text = "",
  model = "",
  startedAt = 0,
  out = 0,
  fresh = 0,
  cached = 0,
  calls = 0,
  archived = false,
  remoteHost = "",
} = {}) {
  return {
    ...fc.live,
    title,
    clientTitle,
    text,
    cwd: fc.cwd,
    app: fc.app,
    model,
    lastAt: fc.live.at,
    startedAt: startedAt || fc.live.at,
    out,
    fresh,
    cached,
    calls,
    archived,
    ...(remoteHost ? { remoteHost } : {}),
  };
}

function ingestAndCommitParsedSession(usage, {
  key,
  agent,
  sid,
  previous,
  touched,
  floor = 0,
  strictSince = false,
  size,
  scope,
  mtime,
  metaRead,
  cwd = "",
  app = "desktop",
  model = "",
  fcTitle = "",
  title = "",
  clientTitle = false,
  remoteHost = "",
  defaultAt = 0,
  entries = [],
  usages = [],
  fallbackModel = "",
  isAssistantFinished,
  onLive,
  fallbackText = "",
  startedAt = 0,
  archived = false,
} = {}) {
  const fc = createAdapterFc({
    key, agent, sid, cwd, app, model, size, scope, mtime, metaRead,
    title: fcTitle, remoteHost, previous, touched,
  });
  const { out, fresh, cached, calls, firstText, firstEntryAt } = ingestParsedTurnsAndUsages(usage, fc, {
    previous, touched, floor, strictSince, defaultAt, entries, usages, title, fallbackModel, isAssistantFinished,
  });
  if (fc.live && onLive) onLive(fc.live);
  commitParsedSession(usage, fc, {
    previous,
    key,
    sid,
    clientTitle,
    title,
    meta: fc.live ? buildAdapterMeta(fc, {
      title: title || firstText,
      clientTitle,
      text: firstText || fallbackText,
      model: fallbackModel,
      startedAt: firstEntryAt || startedAt,
      out,
      fresh,
      cached,
      calls,
      archived,
      remoteHost,
    }) : null,
  });
}

function isAdapterCacheHit(previous, size, mtime, scope) {
  return Boolean(previous && previous.size === size && previous.mtime === mtime && previous.offset === scope);
}

export async function runSessionBatchDriver(usage, driver, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (!driver?.sessionBatch?.scan) return;
  const agent = driver.id;
  if (onlyAgent && onlyAgent !== agent) return;
  const settings = usage.settings || {};
  const enabled = Boolean(usage.enabled(agent));
  const tracked = typeof driver.sessionBatch.resolveTracked === "function"
    ? driver.sessionBatch.resolveTracked(settings, enabled)
    : null;
  if (!enabled || (tracked && !tracked.size)) {
    pruneAgentSessions(usage, agent, new Set(), touched);
    return;
  }
  const baseToken = historyScope(usage, agent);
  const scope = typeof driver.sessionBatch.resolveScope === "function"
    ? driver.sessionBatch.resolveScope(baseToken, settings)
    : baseToken;
  const activeIds = new Set();

  await driver.sessionBatch.scan({
    usage,
    settings,
    homeDir: home(),
    floor,
    strictSince,
    touched,
    scope,
    tracked,
    activeIds,
    statFile: (p) => fsp.stat(p),
    readTextFile: (p) => fsp.readFile(p, "utf8"),
    isCacheHit: isAdapterCacheHit,
    ingestSession: (spec) => ingestAndCommitParsedSession(usage, { agent, touched, floor, strictSince, scope, ...spec }),
    createFc: (spec) => createAdapterFc({ agent, scope, touched, ...spec }),
    commitSession: (fc, spec) => commitParsedSession(usage, fc, spec),
    buildMeta: buildAdapterMeta,
    remoteKimiCodeDirGroups,
    remoteGeminiDirs,
    resolveRemoteHostForPath,
  });

  pruneAgentSessions(usage, agent, activeIds, touched);
}

export async function readBatchSessionDrivers(usage, opts = {}) {
  for (const driver of listSessionBatchDrivers()) {
    await runSessionBatchDriver(usage, driver, opts);
  }
}

export const readGrokBotSessions = (usage, opts) => runSessionBatchDriver(usage, getDriver("grokbot"), opts);
export const readMuseSessions = (usage, opts) => runSessionBatchDriver(usage, getDriver("muse"), opts);
export const readKimiCodeSessions = (usage, opts) => runSessionBatchDriver(usage, getDriver("kimicode"), opts);
export const readDoubaoWorkSessions = (usage, opts) => runSessionBatchDriver(usage, getDriver("doubaowork"), opts);
export const readGeminiCliSessions = (usage, opts) => runSessionBatchDriver(usage, getDriver("gemini"), opts);
export const readChatCutSessions = (usage, opts) => runSessionBatchDriver(usage, getDriver("chatcut"), opts);

/**
 * Refresh `usage.clientProjects` from enabled vertical drivers' local project stores.
 * Single-agent scans only refresh that agent's slice when prior discovery succeeded.
 */
export async function refreshClientProjectFolders(usage, {
  onlyAgent = "",
  homeDir = home(),
  platform = process.platform,
  env = process.env,
} = {}) {
  const byAgent = (usage._clientProjectsByAgent ||= new Map());
  const enabledDrivers = listProjectDrivers().filter((d) => typeof usage?.enabled !== "function" || usage.enabled(d.id));
  const enabledIds = new Set(enabledDrivers.map((d) => d.id));
  for (const existingId of [...byAgent.keys()]) {
    if (!enabledIds.has(existingId)) byAgent.delete(existingId);
  }
  const targets = onlyAgent && usage._clientProjectsLoaded
    ? enabledDrivers.filter((d) => d.id === onlyAgent)
    : enabledDrivers;
  await Promise.all(targets.map(async (drv) => {
    try {
      const list = await drv.projects.discover({ homeDir, platform, env });
      byAgent.set(drv.id, Array.isArray(list) ? list : []);
    } catch {
      if (!byAgent.has(drv.id)) byAgent.set(drv.id, []);
    }
  }));
  const combined = [];
  for (const drv of enabledDrivers) {
    for (const entry of byAgent.get(drv.id) || []) combined.push(entry);
  }
  usage.clientProjects = normalizeClientProjectFolders(combined);
  usage._clientProjectsLoaded = true;
  return usage.clientProjects;
}
