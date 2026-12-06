// Agent Deck — non-JSONL session source adapters (SQLite, LevelDB, CLI stores).

import fs from "fs";
import path from "path";
import os from "os";
import { dayKey, dayKeyToday } from "./constants.js";
import {
  desktopSessions,
  desktopMessages,
  DELEGATING_SQLITE_AGENTS,
  delegatedSidsFor,
} from "./desktop-sessions.js";
import { teleAgentDatabases } from "./adapters/teleagent.js";
import { cindyDatabases } from "./adapters/cindy-sessions.js";
import { orcaDatabases } from "./adapters/orca-sessions.js";
import { t3CodeDataDir } from "./adapters/t3code-sessions.js";
import { startRound, finishRound } from "./agent-ingestors.js";
import { discoverGrokBotStorage, parseGrokBotTranscript } from "./adapters/grok-bot-sessions.js";
import { discoverMuseConversations, parseMuseConversation } from "./adapters/muse-sessions.js";
import { discoverKimiCodeSessionsAsync, parseKimiCodeSession } from "./adapters/kimicode-sessions.js";
import { discoverDoubaoWorkConversationsAsync } from "./adapters/doubaowork-sessions.js";
import { discoverGeminiCliSessionsAsync, parseGeminiCliSession } from "./adapters/gemini-cli-sessions.js";
import { discoverChatCutSessionsAsync, parseChatCutChatAsync } from "./adapters/chatcut-sessions.js";
import { hermesDbPaths, hermesDbPathsAsync } from "./drivers/hermes.js";
import { isPlaceholderClientTitle, norm, qoderDesktopDbPaths } from "./session-paths.js";
import { listCustomTrackingAgents, isCustomTrackingFormatSqlite, resolveCustomTrackingPath } from "./custom-tracking.js";
import { remoteGeminiDirs, remoteHostDatabases, remoteKimiCodeDirGroups, resolveRemoteHostForPath } from "./remote-ssh-sync.js";
import { hasSqliteMagicHeader, hasSqliteMagicHeaderAsync, SKIP_SQLITE_NAMES } from "./adapters/generic-jsonl-sessions.js";

export {
  t3CodeDataDir,
};
export {
  parseAntigravityAnnotation,
  readCodexTitles,
  applyCodexTitles,
  readCodexArchived,
  deskRoots,
  readClaudeDesktop,
  readClaudeSideChats,
  applyClaudeDesktop,
  readCursorMeta,
} from "./aux-session-meta.js";

const fsp = fs.promises;
const home = () => os.homedir();

export const qwenWorkHome = () => (process.env.QWENWORK_HOME ? norm(process.env.QWENWORK_HOME) : path.join(home(), ".qwenworkcn"));

export const minimaxHome = () => {
  if (process.env.MINIMAX_DATA_DIR) return norm(process.env.MINIMAX_DATA_DIR);
  if (process.env.MAVIS_DATA_DIR) return norm(process.env.MAVIS_DATA_DIR);
  const def = path.join(home(), ".minimax");
  if (fs.existsSync(def)) return def;
  const legacy = path.join(home(), ".mavis");
  return fs.existsSync(legacy) ? legacy : def;
};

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

const primaryScope = (usage, agent) => (usage.isPrimary(agent) ? -1 : Number(dayKeyToday(usage.cfg).replace(/\D+/g, "")));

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

const CUSTOM_SQLITE_SKIP_DIRS = new Set([
  ".git", "node_modules", "Cache", "GPUCache", "Code Cache", "Crashpad",
  "IndexedDB", "Local Storage", "Session Storage", "Service Worker",
  "blob_storage", "WebStorage", "DawnCache", "DawnGraphiteCache",
  "DawnWebGPUCache", "GrShaderCache", "ShaderCache", "Extensions",
  "Partitions", "Dictionaries", "Network", "Shared Dictionary",
]);

export function discoverCustomSqliteDbs(targetPath, { maxDepth = 4, maxFiles = 20 } = {}) {
  const clean = String(targetPath || "").trim();
  if (!clean) return [];
  const isDbFile = (name) => {
    const base = path.basename(name).toLowerCase();
    return /\.(?:db|sqlite|sqlite3)$/i.test(base)
      && !/(?:-wal|-shm|-journal)$/i.test(base)
      && !SKIP_SQLITE_NAMES.has(base);
  };
  try {
    const st = fs.statSync(clean);
    if (st.isFile()) return (isDbFile(clean) && hasSqliteMagicHeader(clean)) ? [clean] : [];
    if (!st.isDirectory()) return [];
  } catch {
    return [];
  }
  const out = [];
  const walk = (dir, depth) => {
    if (out.length >= maxFiles) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (out.length >= maxFiles) return;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!CUSTOM_SQLITE_SKIP_DIRS.has(ent.name) && depth > 0) walk(abs, depth - 1);
      } else if (ent.isFile() && isDbFile(ent.name) && hasSqliteMagicHeader(abs)) {
        out.push(abs);
      }
    }
  };
  walk(clean, maxDepth);
  return out;
}

export function desktopDatabases(settings = null) {
  const t3Dir = t3CodeDataDir();
  const t3V2 = path.join(t3Dir, "statev2.sqlite");
  const t3V1 = path.join(t3Dir, "state.sqlite");
  const dbs = [
    [path.join(home(), ".local/share/opencode/opencode.db"), "opencode"],
    ...qoderDesktopDbPaths().map((db) => [db, "qoder"]),
    ...hermesDbPaths().map((db) => [db, "hermes"]),
    [path.join(minimaxHome(), "v2/sqlite/runtime-state.sqlite"), "minimax"],
    [fs.existsSync(t3V2) ? t3V2 : t3V1, "t3code"],
  ];
  const qwenHarness = path.join(qwenWorkHome(), ".harness");
  try {
    for (const e of fs.readdirSync(qwenHarness, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const db = path.join(qwenHarness, e.name, "qwenwork", "qwenwork.db");
      if (fs.existsSync(db)) dbs.push([db, "qwenwork"]);
    }
  } catch { /* older version has no .harness directory */ }
  for (const db of teleAgentDatabases()) dbs.push([db, "teleagent"]);
  for (const db of cindyDatabases()) dbs.push([db, "cindy"]);
  for (const db of orcaDatabases()) dbs.push([db, "orca"]);
  for (const entry of listCustomTrackingAgents(settings)) {
    if (entry.enabled === false || !isCustomTrackingFormatSqlite(entry.format)) continue;
    const target = resolveCustomTrackingPath(entry);
    for (const db of discoverCustomSqliteDbs(target)) dbs.push([db, entry.id]);
  }
  for (const [db, agent] of remoteHostDatabases(settings)) {
    if (fs.existsSync(db)) dbs.push([db, agent]);
  }
  return dbs;
}

async function discoverCustomSqliteDbsAsync(targetPath, { maxDepth = 4, maxFiles = 20 } = {}) {
  const clean = String(targetPath || "").trim();
  if (!clean) return [];
  const isDbFile = (name) => {
    const base = path.basename(name).toLowerCase();
    return /\.(?:db|sqlite|sqlite3)$/i.test(base)
      && !/(?:-wal|-shm|-journal)$/i.test(base)
      && !SKIP_SQLITE_NAMES.has(base);
  };
  try {
    const st = await fsp.stat(clean);
    if (st.isFile()) return (isDbFile(clean) && await hasSqliteMagicHeaderAsync(clean)) ? [clean] : [];
    if (!st.isDirectory()) return [];
  } catch {
    return [];
  }
  const out = [];
  const walk = async (dir, depth) => {
    if (out.length >= maxFiles) return;
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (out.length >= maxFiles) return;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        if (!CUSTOM_SQLITE_SKIP_DIRS.has(ent.name) && depth > 0) await walk(abs, depth - 1);
      } else if (ent.isFile() && isDbFile(ent.name) && await hasSqliteMagicHeaderAsync(abs)) {
        out.push(abs);
      }
    }
  };
  await walk(clean, maxDepth);
  return out;
}

export async function desktopDatabasesAsync(settings = null) {
  const t3Dir = t3CodeDataDir();
  const t3V2 = path.join(t3Dir, "statev2.sqlite");
  const t3V1 = path.join(t3Dir, "state.sqlite");
  const hasT3V2 = await fsp.access(t3V2).then(() => true, () => false);
  const dbs = [
    [path.join(home(), ".local/share/opencode/opencode.db"), "opencode"],
    ...qoderDesktopDbPaths().map((db) => [db, "qoder"]),
    ...(await hermesDbPathsAsync()).map((db) => [db, "hermes"]),
    [path.join(minimaxHome(), "v2/sqlite/runtime-state.sqlite"), "minimax"],
    [hasT3V2 ? t3V2 : t3V1, "t3code"],
  ];
  const qwenHarness = path.join(qwenWorkHome(), ".harness");
  try {
    for (const e of await fsp.readdir(qwenHarness, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const db = path.join(qwenHarness, e.name, "qwenwork", "qwenwork.db");
      if (await fsp.access(db).then(() => true, () => false)) dbs.push([db, "qwenwork"]);
    }
  } catch { /* older version has no .harness directory */ }
  for (const db of teleAgentDatabases()) dbs.push([db, "teleagent"]);
  for (const db of cindyDatabases()) dbs.push([db, "cindy"]);
  for (const db of orcaDatabases()) dbs.push([db, "orca"]);
  for (const entry of listCustomTrackingAgents(settings)) {
    if (entry.enabled === false || !isCustomTrackingFormatSqlite(entry.format)) continue;
    const target = resolveCustomTrackingPath(entry);
    for (const db of await discoverCustomSqliteDbsAsync(target)) dbs.push([db, entry.id]);
  }
  for (const [db, agent] of remoteHostDatabases(settings)) {
    if (await fsp.access(db).then(() => true, () => false)) dbs.push([db, agent]);
  }
  return dbs;
}

export async function readDesktopDatabases(usage, { floor, onlyAgent, strictSince, touched }) {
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
  for (const [db, agent] of dbList) {
    if (!usage.enabled(agent) || (onlyAgent && agent !== onlyAgent)) continue;
    if (!(await fsp.access(db).then(() => true, () => false))) continue;
    if (DELEGATING_SQLITE_AGENTS.includes(agent)) {
      try {
        const delegated = await delegatedSidsFor(agent, db);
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
      const wantFull = usage.settings?.desktopFullHistory === true;
      const dbFloor = !strictSince && wantFull && usage.isPrimary(agent) ? 0 : floor;
      const trackedSids = new Set();
      for (const m of usage.meta.values()) if (m?.agent === agent && m.sid) trackedSids.add(m.sid);
      for (const fc of usage.files.values()) if (fc?.agent === agent && fc.sid) trackedSids.add(fc.sid);
      const sessions = await desktopSessions(db, agent, dbFloor, { trackedSids });
      const remoteHost = resolveRemoteHostForPath(db, usage.settings);
      const scope = primaryScope(usage, agent);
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
        if (hasRealRowTitle) usage.noteClientTitle(row.sid, row.title, { fc: previous || null });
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

export async function readGrokBotSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "grokbot") return;
  const rawTracked = usage.enabled("grokbot") && Array.isArray(usage.settings.grokBotTrackedBotIds)
    ? usage.settings.grokBotTrackedBotIds.map((x) => String(x || "").trim()).filter(Boolean)
    : [];
  const tracked = new Set(rawTracked);

  if (!tracked.size) {
    pruneAgentSessions(usage, "grokbot", tracked, touched);
    return;
  }

  const storage = discoverGrokBotStorage(
    usage.settings.grokBotPersistenceDir
      ? { persistenceDir: usage.settings.grokBotPersistenceDir }
      : { homeDir: home() },
  );
  const activeTracked = new Set();
  const scope = primaryScope(usage, "grokbot");

  for (const bot of storage.bots) {
    if (!tracked.has(bot.id) || !bot.transcriptPath) continue;
    let st;
    try { st = await fsp.stat(bot.transcriptPath); } catch { continue; }
    activeTracked.add(bot.id);
    const key = `${bot.transcriptPath}#${bot.id}`;
    const previous = usage.files.get(key);
    const awaiting = !!bot.awaitingUserResponse;
    if (
      previous &&
      previous.size === st.size &&
      previous.mtime === st.mtimeMs &&
      previous.offset === scope &&
      previous.metaRead === awaiting &&
      previous.titles?.get(bot.id) === bot.name
    ) {
      continue;
    }

    let rawText;
    try { rawText = await fsp.readFile(bot.transcriptPath, "utf8"); } catch { continue; }
    const parsed = parseGrokBotTranscript(rawText, bot);
    if (!parsed) continue;

    const fc = createAdapterFc({
      key,
      agent: "grokbot",
      sid: bot.id,
      size: st.size,
      scope,
      mtime: st.mtimeMs,
      metaRead: awaiting,
      title: bot.name,
      previous,
      touched,
    });
    const { firstText, firstEntryAt } = ingestParsedTurnsAndUsages(usage, fc, {
      previous,
      touched,
      floor,
      strictSince,
      entries: parsed.entries,
      title: bot.name,
    });
    if (fc.live) {
      fc.live.state = parsed.state;
      fc.live.step = parsed.step;
    }
    commitParsedSession(usage, fc, {
      previous,
      key,
      sid: bot.id,
      clientTitle: Boolean(bot.name),
      title: bot.name,
      meta: fc.live ? {
        ...fc.live,
        title: bot.name || firstText,
        clientTitle: Boolean(bot.name),
        text: firstText || bot.description || bot.lastPreview || "",
        cwd: "",
        app: "desktop",
        model: "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || fc.live.at,
        out: 0,
        fresh: 0,
        cached: 0,
        calls: 0,
        archived: false,
      } : null,
    });
  }

  pruneAgentSessions(usage, "grokbot", activeTracked, touched);
}

export async function readMuseSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "muse") return;
  const maxTracked = Math.max(1, Math.min(20, Number(usage.settings.museMaxTracked) || 5));
  const configuredIds = Array.isArray(usage.settings.museTrackedIds)
    ? usage.settings.museTrackedIds
    : ["hatch-main"];
  const rawTracked = usage.enabled("muse")
    ? [...new Set(configuredIds.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, maxTracked)
    : [];
  const tracked = new Set(rawTracked);

  if (!tracked.size) {
    pruneAgentSessions(usage, "muse", tracked, touched);
    return;
  }

  const storage = discoverMuseConversations(
    usage.settings.museCacheDir
      ? { cacheDir: usage.settings.museCacheDir }
      : { homeDir: home() },
  );
  const activeIds = new Set();
  const trackProactive = usage.settings.museTrackProactive === true;
  const baseScope = usage.isPrimary("muse") ? 0 : Number(dayKeyToday(usage.cfg).replaceAll("-", ""));
  const scope = trackProactive ? -(baseScope + 1) : (baseScope + 1);

  for (const conv of storage.conversations) {
    if (!tracked.has(conv.id)) continue;
    let st;
    try { st = await fsp.stat(conv.filePath); } catch { continue; }
    const sid = conv.id;
    activeIds.add(sid);
    const key = `${conv.filePath}#${sid}`;
    const previous = usage.files.get(key);
    if (
      previous &&
      previous.size === st.size &&
      previous.mtime === st.mtimeMs &&
      previous.offset === scope
    ) {
      continue;
    }

    let rawText;
    try { rawText = await fsp.readFile(conv.filePath, "utf8"); } catch { continue; }
    const parsed = parseMuseConversation(rawText, conv);
    if (!parsed) continue;

    const fc = createAdapterFc({
      key,
      agent: "muse",
      sid,
      size: st.size,
      scope,
      mtime: st.mtimeMs,
      title: parsed.title,
      previous,
      touched,
    });
    const visibleEntries = trackProactive ? parsed.entries : parsed.entries.filter((e) => !e.isProactive);
    const { firstText, firstEntryAt } = ingestParsedTurnsAndUsages(usage, fc, {
      previous,
      touched,
      floor,
      strictSince,
      entries: visibleEntries,
      title: parsed.title,
    });
    if (fc.live) {
      const lastParsed = parsed.entries[parsed.entries.length - 1];
      if (trackProactive || !lastParsed?.isProactive) {
        fc.live.state = parsed.state;
        fc.live.step = parsed.step;
      }
    }
    commitParsedSession(usage, fc, {
      previous,
      key,
      sid,
      clientTitle: Boolean(parsed.title),
      title: parsed.title,
      meta: fc.live ? {
        ...fc.live,
        title: parsed.title || firstText,
        clientTitle: Boolean(parsed.title),
        text: firstText || "",
        cwd: "",
        app: "desktop",
        model: "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || fc.live.at,
        out: 0,
        fresh: 0,
        cached: 0,
        calls: 0,
        archived: false,
      } : null,
    });
  }

  pruneAgentSessions(usage, "muse", activeIds, touched);
}

export async function readKimiCodeSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "kimicode") return;
  if (!usage.enabled("kimicode")) {
    pruneAgentSessions(usage, "kimicode", new Set(), touched);
    return;
  }

  const { sessions: localSessions } = await discoverKimiCodeSessionsAsync({ homeDir: home() });
  const remoteGroups = await Promise.all(
    remoteKimiCodeDirGroups(usage.settings).map((baseDirs) => discoverKimiCodeSessionsAsync({ baseDirs })),
  );
  const sessions = [...localSessions, ...remoteGroups.flatMap((g) => g.sessions || [])];
  const activeIds = new Set();
  const scope = primaryScope(usage, "kimicode");

  for (const sess of sessions) {
    const sid = sess.id;
    activeIds.add(sid);
    const isArchived = Boolean(sess.meta?.archived || sess.meta?.archivedAt);
    if (isArchived) usage.archived.add(sid);
    else usage.archived.delete(sid);
    const prevMeta = usage.meta.get(sid);
    if (prevMeta) prevMeta.archived = isArchived;
    const key = `${sess.wirePath || sess.metaPath}#${sid}`;
    const remoteHost = resolveRemoteHostForPath(sess.wirePath || sess.metaPath, usage.settings);
    const previous = usage.files.get(key);
    if (
      previous &&
      previous.size === sess.size &&
      previous.mtime === sess.mtimeMs &&
      previous.offset === scope
    ) {
      continue;
    }

    let wireText = "";
    if (sess.wirePath) {
      try { wireText = await fsp.readFile(sess.wirePath, "utf8"); } catch { /* empty */ }
    }
    const parsed = parseKimiCodeSession(wireText, sess.meta || {}, sess);
    if (!parsed.lastAt) continue;

    const fc = createAdapterFc({
      key,
      agent: "kimicode",
      sid,
      cwd: parsed.cwd || "",
      app: sess.app || "desktop",
      model: parsed.model || "",
      size: sess.size,
      scope,
      mtime: sess.mtimeMs,
      title: parsed.hasClientTitle ? parsed.title : "",
      remoteHost,
      previous,
      touched,
    });
    const { out, fresh, cached, calls, firstText, firstEntryAt } = ingestParsedTurnsAndUsages(usage, fc, {
      previous,
      touched,
      floor,
      strictSince,
      defaultAt: parsed.lastAt,
      entries: parsed.entries,
      usages: parsed.usages,
      title: parsed.title,
      fallbackModel: parsed.model || "",
      isAssistantFinished: (e) => !e.streaming,
    });
    if (fc.live) {
      fc.live.state = parsed.state;
      fc.live.step = parsed.lastStep || "";
      if (parsed.archived) usage.archived.add(sid);
      else usage.archived.delete(sid);
    }
    commitParsedSession(usage, fc, {
      previous,
      key,
      sid,
      clientTitle: parsed.hasClientTitle,
      title: parsed.title,
      meta: fc.live ? {
        ...fc.live,
        title: parsed.title || firstText,
        clientTitle: parsed.hasClientTitle,
        text: firstText || "",
        cwd: fc.cwd,
        app: fc.app,
        model: parsed.model || "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || parsed.startedAt || fc.live.at,
        out,
        fresh,
        cached,
        calls,
        archived: parsed.archived,
        ...(remoteHost ? { remoteHost } : {}),
      } : null,
    });
  }

  pruneAgentSessions(usage, "kimicode", activeIds, touched);
}

export async function readDoubaoWorkSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "doubaowork") return;
  if (!usage.enabled("doubaowork")) {
    pruneAgentSessions(usage, "doubaowork", new Set(), touched);
    return;
  }

  const storage = await discoverDoubaoWorkConversationsAsync({ homeDir: home() });
  const activeIds = new Set();
  const scope = primaryScope(usage, "doubaowork");

  for (const conv of storage.conversations) {
    const sid = conv.id;
    const at = conv.lastAt || conv.startedAt;
    if (!at) continue;
    if (strictSince && at < floor) continue;

    const convDir = conv.filePath ? path.dirname(conv.filePath) : storage.indexedDbDir;
    const key = `${convDir}#${sid}`;
    const previous = usage.files.get(key);
    if (usage.stale("doubaowork", at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;

    activeIds.add(sid);
    if (
      previous &&
      previous.size === storage.size &&
      previous.mtime === storage.mtimeMs &&
      previous.offset === scope
    ) {
      continue;
    }

    const fc = createAdapterFc({
      key,
      agent: "doubaowork",
      sid,
      size: storage.size,
      scope,
      mtime: storage.mtimeMs,
      title: conv.hasClientTitle ? conv.title : "",
      previous,
      touched,
    });
    const { s } = usage.touchSess(fc, touched, conv.startedAt || at, sid, "", "desktop");
    if (at !== conv.startedAt) usage.touchSess(fc, touched, at, sid, "", "desktop");
    s.text = conv.title;

    const v = usage.liveOf(fc, sid, at);
    v.cwd = "";
    v.app = "desktop";
    v.title = conv.title;
    v.state = "wait";
    v.step = "";
    commitParsedSession(usage, fc, {
      previous,
      key,
      sid,
      clientTitle: conv.hasClientTitle,
      title: conv.title,
      meta: {
        ...v,
        turns: 0,
        rounds: [],
        title: conv.title,
        clientTitle: conv.hasClientTitle,
        text: conv.title,
        cwd: "",
        app: "desktop",
        model: "",
        lastAt: at,
        startedAt: conv.startedAt || at,
        out: 0,
        fresh: 0,
        cached: 0,
        calls: 0,
        archived: false,
      },
    });
  }

  pruneAgentSessions(usage, "doubaowork", activeIds, touched);
}

export async function readGeminiCliSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "gemini") return;
  if (!usage.enabled("gemini")) {
    pruneAgentSessions(usage, "gemini", new Set(), touched);
    return;
  }

  const { sessions: localSessions } = await discoverGeminiCliSessionsAsync({ homeDir: home() });
  const remoteGroups = await Promise.all(
    remoteGeminiDirs(usage.settings).map((baseDir) => discoverGeminiCliSessionsAsync({ baseDir })),
  );
  const sessions = [...localSessions, ...remoteGroups.flatMap((g) => g.sessions || [])];
  const activeIds = new Set();
  const scope = primaryScope(usage, "gemini");

  for (const sess of sessions) {
    const quickStale = usage.stale("gemini", sess.mtimeMs);
    const prevByPath = [...usage.files.values()].find((f) => f.agent === "gemini" && f.path.startsWith(`${sess.filePath}#`));
    if (quickStale && !prevByPath) continue;
    if (
      prevByPath &&
      prevByPath.size === sess.size &&
      prevByPath.mtime === sess.mtimeMs &&
      prevByPath.offset === scope
    ) {
      activeIds.add(prevByPath.sid);
      continue;
    }

    let rawText;
    try { rawText = await fsp.readFile(sess.filePath, "utf8"); } catch { continue; }
    const parsed = parseGeminiCliSession(rawText, sess);
    if (!parsed || !parsed.lastAt) continue;

    const sid = parsed.id;
    activeIds.add(sid);
    const key = `${sess.filePath}#${sid}`;
    const remoteHost = resolveRemoteHostForPath(sess.filePath, usage.settings);
    const previous = usage.files.get(key);

    const fc = createAdapterFc({
      key,
      agent: "gemini",
      sid,
      cwd: parsed.cwd || "",
      app: "cli",
      model: parsed.model || "",
      size: sess.size,
      scope,
      mtime: sess.mtimeMs,
      title: parsed.hasClientTitle ? parsed.title : "",
      remoteHost,
      previous,
      touched,
    });
    const { out, fresh, cached, calls, firstText, firstEntryAt } = ingestParsedTurnsAndUsages(usage, fc, {
      previous,
      touched,
      floor,
      strictSince,
      defaultAt: parsed.lastAt,
      entries: parsed.entries,
      usages: parsed.usages,
      title: parsed.title,
      fallbackModel: parsed.model || "",
      isAssistantFinished: () => true,
    });
    if (fc.live) {
      fc.live.state = parsed.state;
      fc.live.err = parsed.err || "";
      fc.live.step = parsed.lastStep || "";
    }
    commitParsedSession(usage, fc, {
      previous,
      key,
      sid,
      clientTitle: parsed.hasClientTitle,
      title: parsed.title,
      meta: fc.live ? {
        ...fc.live,
        title: parsed.title || firstText,
        clientTitle: parsed.hasClientTitle,
        text: firstText || "",
        cwd: fc.cwd,
        app: "cli",
        model: parsed.model || "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || parsed.startedAt || fc.live.at,
        out,
        fresh,
        cached,
        calls,
        archived: false,
        ...(remoteHost ? { remoteHost } : {}),
      } : null,
    });
  }

  pruneAgentSessions(usage, "gemini", activeIds, touched);
}

export async function readChatCutSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "chatcut") return;
  if (!usage.enabled("chatcut")) {
    pruneAgentSessions(usage, "chatcut", new Set(), touched);
    return;
  }

  const { sessions } = await discoverChatCutSessionsAsync({ homeDir: home() });
  const activeIds = new Set();
  const scope = primaryScope(usage, "chatcut");

  for (const sess of sessions) {
    const key = `${sess.chatDir}#${sess.id}`;
    const previous = usage.files.get(key);
    const quickStale = usage.stale("chatcut", sess.mtimeMs);
    if (quickStale && !previous) continue;
    if (
      previous &&
      previous.size === sess.size &&
      previous.mtime === sess.mtimeMs &&
      previous.offset === scope
    ) {
      activeIds.add(sess.id);
      continue;
    }

    const parsed = await parseChatCutChatAsync(sess);
    if (!parsed || !parsed.lastAt) continue;

    const sid = parsed.id;
    activeIds.add(sid);
    const fc = createAdapterFc({
      key,
      agent: "chatcut",
      sid,
      cwd: "",
      app: "desktop",
      model: parsed.model || "",
      size: sess.size,
      scope,
      mtime: sess.mtimeMs,
      title: parsed.hasClientTitle ? parsed.title : "",
      previous,
      touched,
    });
    const { out, fresh, cached, calls, firstText, firstEntryAt } = ingestParsedTurnsAndUsages(usage, fc, {
      previous,
      touched,
      floor,
      strictSince,
      defaultAt: parsed.lastAt,
      entries: parsed.entries,
      usages: parsed.usages,
      title: parsed.title,
      fallbackModel: parsed.model || "",
      isAssistantFinished: (e) => !e.streaming,
    });
    if (fc.live) {
      fc.live.state = parsed.state;
      fc.live.err = parsed.err || "";
      fc.live.step = parsed.lastStep || "";
    }
    commitParsedSession(usage, fc, {
      previous,
      key,
      sid,
      clientTitle: parsed.hasClientTitle,
      title: parsed.title,
      meta: fc.live ? {
        ...fc.live,
        title: parsed.title || firstText,
        clientTitle: parsed.hasClientTitle,
        text: firstText || "",
        cwd: "",
        app: "desktop",
        model: parsed.model || "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || parsed.startedAt || fc.live.at,
        out,
        fresh,
        cached,
        calls,
        archived: false,
      } : null,
    });
  }

  pruneAgentSessions(usage, "chatcut", activeIds, touched);
}
