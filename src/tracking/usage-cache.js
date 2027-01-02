// Agent Deck — incremental SQLite and gzip parse caches.

import fs from "fs";
import { isCodexLog, retireCodexSession } from "./agent-ingestors.js";
import path from "path";
import zlib from "zlib";
import { promisify } from "util";
import { compactStringDigest, pathKey, renameWithRetrySync, temporaryFile, writeAtomicSync } from "../infra/platform.js";
export { compactStringDigest };
import { packHookState, unpackHookState } from "../adapters/hook-session-core.js";
import { listRemoteHosts, normalizeRemoteHostId, remoteHostSourceSignature } from "../remote-ssh/config.js";

const fsp = fs.promises;
const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

// Bump CACHE_VERSION whenever the log parsing below changes so old caches are ignored.
export const USAGE_CACHE_VERSION = 49;
const PREVIOUS_SCOPED_VERSIONS = [48, 47];

function packDay(day) {
  return { ...day, sess: [...(day.sess instanceof Map ? day.sess : new Map())] };
}

function unpackDay(day) {
  return { ...day, sess: new Map(day.sess || []) };
}

function stripLiveFields(v, { stripLastText = false } = {}) {
  if (!v || typeof v !== "object") return null;
  const next = { ...v };
  delete next.rounds;
  if (stripLastText) delete next.lastText;
  return next;
}

export function packFile(f) {
  const out = {
    p: f.path, a: f.agent, s: f.size, o: f.offset, m: f.mtime,
    i: f.id, sid: f.sid, cwd: f.cwd, app: f.app, model: f.model,
    d: [...f.days].map(([key, day]) => [key, packDay(day)]), tm: [...f.titles], ms: [...f.msgs], live: stripLiveFields(f.live),
    z: f.zstd ? 1 : 0, sub: f.sub, ps: f.parentSid, mr: f.metaRead ? 1 : 0,
  };
  if (f.codexHeader) out.ch = 1;
  if (f.codexPrefix) out.prefix = f.codexPrefix;
  if (f.pendingReplay) out.pendingReplay = 1;
  if (f.remoteHost) out.rh = f.remoteHost;
  if (f.isSubagent) out.isSub = 1;
  if (f.compacted) out.cp = 1;
  if (typeof f.firstStepIndex === "number") out.fsi = f.firstStepIndex;
  if (f.hasToolCalls) out.htc = 1;
  if (f.isSideQuestion) out.isSq = 1;
  if (f.pendingServerRestart) out.psr = 1;
  if (f._staleRun) out.sr = 1;
  if (Array.isArray(f.sideBtw) && f.sideBtw.length) out.sb = f.sideBtw;
  if (f.zOff) { out.zo = f.zOff; out.zh = f.zHead; out.zc = f.zCarry || ""; }
  if (f.tot) out.tot = f.tot;
  if (f.tasks) out.tasks = { seq: f.tasks.seq, seen: [...f.tasks.seen], map: [...f.tasks.map] };
  if (f.rounds) out.rounds = { seen: [...f.rounds.seen], list: f.rounds.list };
  if (f.roundsSid) out.rs = f.roundsSid;
  if (f.roundsBySid?.size) {
    out.rbs = [...f.roundsBySid.entries()].map(([k, r]) => [k, { seen: [...r.seen], list: r.list }]);
  }
  if (f.lives?.size) out.ls = [...f.lives.entries()].map(([k, v]) => [k, stripLiveFields(v)]);
  if (f.hook) out.hk = packHookState(f.hook);
  if (f.childReceipts) out.cr = f.childReceipts;
  return out;
}

export function unpackFile(o) {
  return {
    path: o.p, agent: o.a, size: o.s, offset: o.o, mtime: o.m,
    id: o.i, sid: o.sid, cwd: o.cwd || "", app: o.app || "", model: o.model || "",
    days: new Map((o.d || []).map(([key, day]) => [key, unpackDay(day)])), msgs: new Map(o.ms || []), titles: new Map(o.tm || []),
    live: stripLiveFields(o.live),
    lives: Array.isArray(o.ls) && o.ls.length ? new Map(o.ls.map(([k, v]) => [k, stripLiveFields(v)])) : null,
    zstd: !!o.z, sub: o.sub || "", parentSid: o.ps || "", isSubagent: !!o.isSub,
    codexHeader: !!o.ch, codexPrefix: o.prefix || "", pendingReplay: !!o.pendingReplay,
    compacted: !!o.cp,
    firstStepIndex: typeof o.fsi === "number" ? o.fsi : null,
    hasToolCalls: !!o.htc,
    isSideQuestion: !!o.isSq,
    pendingServerRestart: !!o.psr,
    _staleRun: !!o.sr,
    sideBtw: Array.isArray(o.sb) ? o.sb : null,
    remoteHost: o.rh || "",
    metaRead: !!o.mr, zOff: o.zo || 0, zHead: o.zh || "", zCarry: o.zc || "",
    tot: o.tot || null,
    tasks: o.tasks ? { seq: o.tasks.seq || 0, seen: new Set(o.tasks.seen || []), map: new Map(o.tasks.map || []) } : null,
    rounds: o.rounds ? { seen: new Set(o.rounds.seen || []), list: o.rounds.list || [] } : null,
    roundsSid: o.rs || "",
    roundsBySid: Array.isArray(o.rbs) && o.rbs.length
      ? new Map(o.rbs.map(([k, r]) => [k, { seen: new Set(r?.seen || []), list: r?.list || [] }]))
      : null,
    hook: unpackHookState(o.hk),
    childReceipts: Array.isArray(o.cr?.steps) && Array.isArray(o.cr?.tasks) ? o.cr : null,
  };
}

// Cold workers and scoped scans may lack the host's old metadata stamps.
export function mergeUsageFiles(usage, files) {
  const replaced = new Set();
  for (const fc of files) {
    const prior = usage.files.get(fc.path);
    if (prior?.codexHeader && fc.codexHeader && prior.sid !== fc.sid) replaced.add(prior.sid);
    usage.files.set(fc.path, fc);
  }
  for (const sid of replaced) retireCodexSession(usage, sid);
}

function collectDuplicateMsgIds(files) {
  const seen = new Set();
  const dups = new Set();
  for (const fc of files.values()) {
    if (!(fc?.msgs instanceof Map)) continue;
    for (const id of fc.msgs.keys()) {
      if (seen.has(id)) dups.add(id);
      else seen.add(id);
    }
  }
  return dups;
}

function rollupSettledMsgs(fc, dupMsgIds) {
  if (!(fc?.msgs instanceof Map) || fc.msgs.size <= 1) return;
  const rolled = new Map();
  const buckets = new Map();
  const fileKey = fc.id || fc.path || "";
  for (const [id, m] of fc.msgs) {
    if (!m || !m.key || dupMsgIds?.has(id)) {
      rolled.set(id, m);
      continue;
    }
    const bKey = `${m.key}\0${m.sid || ""}\0${m.proj || ""}\0${m.model || ""}`;
    let agg = buckets.get(bKey);
    if (!agg) {
      agg = {
        key: m.key,
        sid: m.sid || "",
        proj: m.proj || "",
        model: m.model || "",
        out: 0,
        fresh: 0,
        cached: 0,
        calls: 0,
        at: 0,
      };
      buckets.set(bKey, agg);
    }
    agg.out += Number(m.out) || 0;
    agg.fresh += Number(m.fresh) || 0;
    agg.cached += Number(m.cached) || 0;
    agg.calls += Math.max(1, Number(m.calls) || 1);
    if ((Number(m.at) || 0) > agg.at) agg.at = Number(m.at) || 0;
  }
  for (const [bKey, agg] of buckets) {
    rolled.set(`rollup:${fileKey}:${bKey}`, agg);
  }
  fc.msgs = rolled;
}

/**
 * Losslessly compact settled (>24h file mtime, >14d meta lastAt) session parse cache
 * while stripping redundant `live.rounds` across all entries. Preserves exact token,
 * call, day, timeline segment, turn count, and search metadata fidelity.
 */
export function compactSettledUsage(usage, {
  now = Date.now(),
  fileAgeMs = 24 * 3600 * 1000,
  metaRoundsAgeMs = 14 * 86400000,
  trimmed = null,
} = {}) {
  let changed = false;
  let compactedFiles = 0;
  let trimmedMetaRounds = 0;
  let strippedLiveRounds = 0;
  if (!usage?.files || !usage?.meta) {
    return { changed: false, compactedFiles: 0, trimmedMetaRounds: 0, strippedLiveRounds: 0 };
  }

  const preserveRecentMetaRounds = (sid, roundsList) => {
    if (!sid || !Array.isArray(roundsList) || !roundsList.length) return;
    const m = usage.meta.get(sid);
    if (m && !(Array.isArray(m.rounds) && m.rounds.length) && m.lastAt > 0 && now - m.lastAt <= metaRoundsAgeMs) {
      m.rounds = roundsList;
    }
  };

  const cleanLive = (v, stripLastText = false) => {
    if (!v || typeof v !== "object") return v;
    const hasRounds = Object.hasOwn(v, "rounds");
    const hasLastText = stripLastText && Object.hasOwn(v, "lastText");
    if (!hasRounds && !hasLastText) return v;
    if (hasRounds) strippedLiveRounds += 1;
    changed = true;
    return stripLiveFields(v, { stripLastText });
  };

  let dupMsgIds = null;
  for (const fc of usage.files.values()) {
    if (!fc) continue;
    if (fc.live) fc.live = cleanLive(fc.live, false);
    if (fc.lives instanceof Map) {
      for (const [sid, v] of fc.lives) {
        const next = cleanLive(v, false);
        if (next !== v) fc.lives.set(sid, next);
      }
    }
    if (fc.mtime > 0 && now - fc.mtime > fileAgeMs && !fc.compacted) {
      if (dupMsgIds === null && fc.msgs instanceof Map && fc.msgs.size > 1) {
        dupMsgIds = collectDuplicateMsgIds(usage.files);
      }
      rollupSettledMsgs(fc, dupMsgIds);
      preserveRecentMetaRounds(fc.roundsSid || fc.sid, fc.rounds?.list);
      if (fc.roundsBySid instanceof Map) {
        for (const [rSid, bucket] of fc.roundsBySid) {
          preserveRecentMetaRounds(rSid, bucket?.list);
        }
      }
      fc.rounds = null;
      fc.roundsBySid = null;
      fc.roundsSid = "";
      fc.tasks = null;
      if (fc.live) fc.live = cleanLive(fc.live, true);
      if (fc.lives instanceof Map) {
        for (const [sid, v] of fc.lives) {
          const next = cleanLive(v, true);
          if (next !== v) fc.lives.set(sid, next);
        }
      }
      fc.compacted = true;
      compactedFiles += 1;
      changed = true;
    }
  }

  for (const [sid, m] of usage.meta) {
    if (!m || !(m.lastAt > 0) || now - m.lastAt <= metaRoundsAgeMs) continue;
    if (Array.isArray(m.rounds)) {
      if (m.rounds.length) m.turns = Math.max(Number(m.turns) || 0, m.rounds.length);
      delete m.rounds;
      trimmed?.set(sid, m);
      trimmedMetaRounds += 1;
      changed = true;
    }
  }

  return { changed, compactedFiles, trimmedMetaRounds, strippedLiveRounds };
}

export function maybeCompactSettledUsage(usage, minIntervalMs = 30 * 60 * 1000, opts = {}) {
  if (!usage) return { changed: false, compactedFiles: 0, trimmedMetaRounds: 0, strippedLiveRounds: 0, skipped: true };
  const now = opts.now ?? Date.now();
  if (usage._lastCompactedAt && now - usage._lastCompactedAt < minIntervalMs) {
    return { changed: false, compactedFiles: 0, trimmedMetaRounds: 0, strippedLiveRounds: 0, skipped: true };
  }
  usage._lastCompactedAt = now;
  return compactSettledUsage(usage, { ...opts, now });
}

const LEGACY_CACHE_VERSIONS = [44, 45, 46];

function missingLocalLog(fc) {
  if (fc.remoteHost || fc.pendingReplay || !path.isAbsolute(fc.path) || !/\.jsonl(?:\.zstd|\.zst)?$/i.test(fc.path)) return false;
  // A restricted walk or a permission error cannot prove deletion.
  try { return !fs.statSync(fc.path, { throwIfNoEntry: false }); }
  catch { return false; }
}

function hydrateUsageFromParsed(usage, data, legacyDays) {
  const curCutoff = Number.isFinite(usage.cfg?.dayCutoff) ? usage.cfg.dayCutoff : 0;
  // Old cutoff-only partitions may have been written by either generation.
  const legacy = LEGACY_CACHE_VERSIONS.includes(data?.v);
  if (!data || (!legacy && !PREVIOUS_SCOPED_VERSIONS.includes(data.v) && data.v !== USAGE_CACHE_VERSION) || !Array.isArray(data.files)) return false;
  const migrate = legacy && data.v < 46;
  // The shared legacy key cannot prove which vault last wrote it. Only seed the
  // host with sessions already present in this vault's daily usage history.
  const known = legacy && legacyDays
    ? new Set(Object.values(legacyDays).flatMap(day => (day.list || []).map(row => row.sid)))
    : null;
  if (data.cutoff !== undefined && data.cutoff !== curCutoff) return false;
  usage.files = new Map();
  usage.meta = new Map();
  usage.subagentSids = new Set();
  usage.sideQuestionSids = new Set();
  let prunedLegacy = data.v !== USAGE_CACHE_VERSION;
  const droppedSids = new Set();
  for (const entry of data.files) {
    if (!entry || !entry.p) continue;
    if (legacy && !usage.enabled(entry.a)) continue;
    if (known && !known.has(entry.sid) && !entry.d?.some(([, d]) => d.sess?.some(([sid]) => known.has(sid)))) continue;
    const fc = unpackFile(entry);
    if (fc.remoteHost && !normalizeRemoteHostId(fc.remoteHost)) {
      if (usage._invalidatedDays instanceof Set && fc.days instanceof Map) {
        for (const d of fc.days.keys()) usage._invalidatedDays.add(d);
      }
      if (fc.sid) droppedSids.add(fc.sid);
      if (fc.titles instanceof Map) for (const k of fc.titles.keys()) droppedSids.add(k);
      if (fc.live?.sid) droppedSids.add(fc.live.sid);
      if (fc.lives instanceof Map) for (const k of fc.lives.keys()) droppedSids.add(k);
      prunedLegacy = true;
      continue;
    }
    // Reuse the full reread path for old Claude transcripts, retaining usage if the source is gone.
    if (data.v < 49 && fc.agent === "claude" && !fc.sub && fc.size && /\.jsonl$/i.test(fc.path)) {
      fc.compacted = true;
      fc.mtime = 0;
    }
    if (isCodexLog(fc.agent) && (migrate || missingLocalLog(fc))) {
      fc.pendingReplay = true;
      fc.live = fc.rounds = null;
      fc.isSubagent = false;
      fc.parentSid = "";
      usage.dirty = true;
    }
    usage.files.set(fc.path, fc);
    if (fc.pendingReplay) continue;
    if (!fc.sub && fc.sid && (fc.isSubagent || (fc.parentSid && fc.parentSid !== fc.sid))) {
      usage.subagentSids.add(fc.sid);
    }
    if (!fc.sub && fc.sid && fc.isSideQuestion) {
      usage.sideQuestionSids.add(fc.sid);
    }
  }
  usage.refreshPendingReplay?.();
  // Old writers could retain SID metadata after replacing its only rollout.
  const owners = legacy ? new Set([...usage.files.values()].map(fc => fc.sid)) : null;
  if (Array.isArray(data.meta)) {
    for (const pair of data.meta) {
      if (!Array.isArray(pair) || !pair[0]) continue;
      const [sid, m] = pair;
      if (m?.remoteHost && !normalizeRemoteHostId(m.remoteHost)) {
        droppedSids.add(sid);
        prunedLegacy = true;
        continue;
      }
      if (usage.pendingReplaySids?.has(sid) || (known && !known.has(sid))) continue;
      if (legacy && (!usage.enabled(m?.agent) || (isCodexLog(m?.agent) && (migrate || !owners.has(sid))))) continue;
      usage.meta.set(sid, m);
    }
  }
  usage.cursorParents = new Map(Array.isArray(data.cursorParents) ? data.cursorParents : []);
  for (const [childSid, parentSid] of usage.cursorParents) {
    if (known && !known.has(childSid)) {
      usage.cursorParents.delete(childSid);
      continue;
    }
    if (childSid && parentSid && parentSid !== childSid) usage.subagentSids.add(childSid);
  }
  usage.clientTitles = new Set(Array.isArray(data.clientTitles) ? data.clientTitles : []);
  usage.customTitles = new Set(Array.isArray(data.customTitles) ? data.customTitles : []);
  if (known) {
    for (const titles of [usage.clientTitles, usage.customTitles]) {
      for (const sid of titles) if (!known.has(sid)) titles.delete(sid);
    }
  }
  usage.delegatedOwners = new Map();
  if (Array.isArray(data.delegatedOwners)) {
    for (const entry of data.delegatedOwners) {
      if (!Array.isArray(entry) || !entry[0]) continue;
      const [sid, rawOwners] = entry;
      const ownersMap = new Map(Array.isArray(rawOwners) ? rawOwners : Object.entries(rawOwners || {}));
      // Delegated sessions are intentionally hidden from the daily list.
      if (known) for (const [agent, owner] of ownersMap) if (!known.has(owner)) ownersMap.delete(agent);
      if (ownersMap.size) usage.delegatedOwners.set(sid, ownersMap);
    }
  }
  for (const m of usage.meta.values()) {
    if (m?.sid && (m.isSubagent || (m.parentSid && m.parentSid !== m.sid))) {
      usage.subagentSids.add(m.sid);
    }
    if (m?.sid && m.isSideQuestion) {
      usage.sideQuestionSids.add(m.sid);
    }
    if (m?.clientTitle && m.sid) {
      usage.clientTitles.add(m.sid);
      if (m.title && !usage.titles.has(m.sid)) usage.titles.set(m.sid, m.title);
      if (m.customTitle) usage.customTitles.add(m.sid);
    }
  }
  if (droppedSids.size > 0) {
    const survivingTitles = new Set();
    const survivingClientTitles = new Set();
    const survivingCustomTitles = new Set();
    for (const [sid, m] of usage.meta) {
      if (m?.title) survivingTitles.add(sid);
      if (m?.clientTitle) survivingClientTitles.add(sid);
      if (m?.customTitle) survivingCustomTitles.add(sid);
    }
    for (const fc of usage.files.values()) {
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
    for (const sid of droppedSids) {
      if (!survivingTitles.has(sid)) usage.titles?.delete?.(sid);
      if (!survivingClientTitles.has(sid)) usage.clientTitles.delete(sid);
      if (!survivingCustomTitles.has(sid)) usage.customTitles.delete(sid);
    }
  }
  if (prunedLegacy) usage.dirty = true;
  usage.lastScan = usage.files.size > 0 ? (Number(data.lastScan) || 0) : 0;
  return usage.files.size > 0;
}

export async function loadUsageCache(usage, file, legacyDays) {
  try {
    const raw = await fsp.readFile(file).catch(async error => {
      if (error.code !== "ENOENT" || pathKey(file) !== pathKey(usageCachePath(usage, path.dirname(file)))) throw error;
      const dir = path.dirname(file);
      for (const version of PREVIOUS_SCOPED_VERSIONS) {
        try { return await fsp.readFile(usageCachePath(usage, dir, version)); }
        catch (previous) { if (previous.code !== "ENOENT") throw previous; }
      }
      return fsp.readFile(path.join(dir, "usage-cache.json.gz"));
    });
    const data = JSON.parse((await gunzipAsync(raw)).toString("utf8"));
    return hydrateUsageFromParsed(usage, data, legacyDays);
  } catch {
    usage.files = new Map();
    usage.delegatedOwners = new Map();
    usage.lastScan = 0;
    return false;
  }
}

// Include scan inputs only. Presentation, journal and job changes must not fork
// a cache. The same key is derived in the host and the Node worker.
export function usageCacheKey(usage, version = USAGE_CACHE_VERSION) {
  const s = usage.settings || {};
  const sources = (s.customTrackingAgents || []).filter(x => x?.enabled !== false)
    .map(x => [x.id, x.format, x.path]).sort();
  const hosts = listRemoteHosts(s).filter(h => h.enabled)
    .map(h => [h.id, remoteHostSourceSignature(h), h.agents.sort()]).sort();
  const scope = [
    Object.keys(s.agents || {}).filter(id => s.agents[id] === false).sort(),
    [...new Set([...(usage.primaries || []), ...(usage.historyAgents || [])])].sort(),
    s.historyScopeVersion, Object.entries(s.agentHistory || {}).sort(), s.fullHistoryDays, s.desktopFullHistory,
    sources, hosts, s.museCacheDir, s.museTrackedIds, s.museMaxTracked, s.museTrackProactive,
    s.grokBotPersistenceDir, s.grokBotTrackedBotIds,
  ];
  const digest = compactStringDigest(JSON.stringify(scope)).replace(/:/g, "-");
  return `usage-v${version}-${usage.cfg?.dayCutoff || 0}-${digest}`;
}

export function usageCachePath(usage, dir, version) {
  return path.join(dir, `${usageCacheKey(usage, version)}.json.gz`);
}

export function loadUsageCacheSqlite(usage, db, cacheKey = usageCacheKey(usage), legacyDays) {
  if (!db?.isOpen?.()) return false;
  try {
    let loaded = db.loadUsageCache(cacheKey);
    if (!loaded && legacyDays !== null && cacheKey === usageCacheKey(usage)) {
      for (const version of PREVIOUS_SCOPED_VERSIONS) {
        loaded = db.loadUsageCache(usageCacheKey(usage, version));
        if (loaded) break;
      }
      if (!loaded) {
        loaded = db.loadUsageCache(`cutoff:${usage.cfg?.dayCutoff || 0}`);
        if (!loaded || !LEGACY_CACHE_VERSIONS.includes(loaded.kv.v)) return false;
      }
    }
    if (!loaded) return false;
    const data = {
      ...loaded.kv,
      files: loaded.files.map((f) => f.entry),
      meta: loaded.meta.map((m) => [m.sid, m.entry]),
    };
    const ok = hydrateUsageFromParsed(usage, data, legacyDays);
    if (!ok) return false;
    // Migration must populate the entire new partition, including unchanged rows.
    usage._sqliteCacheKey = data.v === USAGE_CACHE_VERSION ? cacheKey : "";
    usage._sqliteFileStamps = new Map(loaded.files.map((f) => [f.path, compactStringDigest(f.payloadJson)]));
    usage._sqliteMetaJson = new Map(loaded.meta.map((m) => [m.sid, compactStringDigest(m.payloadJson)]));
    return true;
  } catch {
    usage.files = new Map();
    usage.delegatedOwners = new Map();
    usage.lastScan = 0;
    return false;
  }
}

export function restoreUsageCacheSqlite(usage, db, legacyDays) {
  const cacheKey = usageCacheKey(usage);
  if (!loadUsageCacheSqlite(usage, db, cacheKey, legacyDays)) return false;
  const trimmed = new Map();
  const { changed, compactedFiles, strippedLiveRounds } = compactSettledUsage(usage, { trimmed });
  // Only a synchronous restore knows that nothing else has changed since hydration.
  // Compaction can promote recent rounds to meta, so any file change needs a full diff.
  const metaOnly = !usage.dirty && !compactedFiles && !strippedLiveRounds && trimmed.size > 0 &&
    usage._sqliteCacheKey === cacheKey && usage._sqliteFileStamps.size === usage.files.size &&
    usage._sqliteMetaJson.size === usage.meta.size && !usage.pendingReplaySids?.size;
  if (changed) usage.dirty = true;
  if (usage.dirty && !usage.hasPendingInvalidatedDays()) {
    syncUsageCacheSqlite(usage, db, cacheKey, {}, metaOnly ? trimmed : null);
  }
  return true;
}

export function saveUsageCacheSqlite(usage, db, cacheKey = usageCacheKey(usage), options = {}) {
  return syncUsageCacheSqlite(usage, db, cacheKey, options, null);
}

function syncUsageCacheSqlite(usage, db, cacheKey, { packedOut = null, compact = false }, trimmed) {
  if (!db?.isOpen?.()) return false;
  try {
    if (compact) compactSettledUsage(usage);
    const sameKey = usage._sqliteCacheKey === cacheKey
      && usage._sqliteFileStamps instanceof Map
      && usage._sqliteMetaJson instanceof Map;
    const prevFiles = sameKey ? usage._sqliteFileStamps : new Map();
    const prevMeta = sameKey ? usage._sqliteMetaJson : new Map();

    const nextFileStamps = trimmed ? prevFiles : new Map();
    const upsertedFiles = [];
    const outFiles = packedOut ? new Map() : null;
    for (const [p, fc] of trimmed ? [] : usage.files) {
      const packed = packFile(fc);
      const payloadJson = JSON.stringify(packed);
      const digest = compactStringDigest(payloadJson);
      nextFileStamps.set(p, digest);
      if (outFiles) outFiles.set(p, { packed, digest });
      if (!sameKey || prevFiles.get(p) !== digest) {
        upsertedFiles.push({
          path: p,
          agent: fc.agent || "",
          mtime: fc.mtime || 0,
          size: fc.size || 0,
          offset: fc.offset || 0,
          payloadJson,
        });
      }
    }
    const deletedFilePaths = [];
    if (sameKey && !trimmed) {
      for (const oldPath of prevFiles.keys()) {
        if (!nextFileStamps.has(oldPath)) deletedFilePaths.push(oldPath);
      }
    }

    const nextMetaJson = new Map(trimmed ? prevMeta : undefined);
    const upsertedMeta = [];
    const outMeta = packedOut ? new Map() : null;
    for (const [sid, m] of trimmed || usage.meta) {
      const payloadJson = JSON.stringify(m);
      const digest = compactStringDigest(payloadJson);
      nextMetaJson.set(sid, digest);
      if (outMeta) outMeta.set(sid, { meta: m, digest });
      if (!sameKey || prevMeta.get(sid) !== digest) {
        upsertedMeta.push({ sid, payloadJson });
      }
    }
    if (packedOut) {
      packedOut.files = outFiles;
      packedOut.meta = outMeta;
    }
    const deletedMetaSids = [];
    if (sameKey && !trimmed) {
      for (const oldSid of prevMeta.keys()) {
        if (!nextMetaJson.has(oldSid)) deletedMetaSids.push(oldSid);
      }
    }

    const cutoff = Number.isFinite(usage.cfg?.dayCutoff) ? usage.cfg.dayCutoff : 0;
    const kv = {
      v: USAGE_CACHE_VERSION,
      cutoff,
      lastScan: usage.lastScan || 0,
      clientTitles: [...usage.clientTitles],
      customTitles: [...usage.customTitles],
      cursorParents: usage.cursorParents?.size ? [...usage.cursorParents] : [],
      delegatedOwners: usage.delegatedOwners?.size
        ? [...usage.delegatedOwners.entries()].map(([sid, owners]) => [sid, [...owners.entries()]])
        : [],
    };
    db.syncUsageCache(cacheKey, {
      kv,
      upsertedFiles,
      deletedFilePaths,
      upsertedMeta,
      deletedMetaSids,
      reset: !sameKey,
    });
    usage._sqliteCacheKey = cacheKey;
    usage._sqliteFileStamps = nextFileStamps;
    usage._sqliteMetaJson = nextMetaJson;
    usage.dirty = false;
    usage.savedAt = Date.now();
    return true;
  } catch (e) {
    usage.dirty = true;
    console.error("[agent-deck] sqlite usage cache", e);
    return false;
  }
}

export function maybeSaveUsageCacheSqlite(usage, db, minIntervalMs = 30000) {
  if (!usage?.dirty || !db?.isOpen?.()) return false;
  if (Date.now() - (usage.savedAt || 0) < minIntervalMs) return false;
  return saveUsageCacheSqlite(usage, db);
}

export function serializeUsageCache(usage) {
  const cutoff = Number.isFinite(usage.cfg?.dayCutoff) ? usage.cfg.dayCutoff : 0;
  return JSON.stringify({
    v: USAGE_CACHE_VERSION,
    cutoff,
    lastScan: usage.lastScan || 0,
    files: [...usage.files.values()].map(packFile),
    meta: [...usage.meta],
    clientTitles: [...usage.clientTitles],
    customTitles: [...usage.customTitles],
    ...(usage.cursorParents?.size ? { cursorParents: [...usage.cursorParents] } : {}),
    ...(usage.delegatedOwners?.size
      ? { delegatedOwners: [...usage.delegatedOwners.entries()].map(([sid, owners]) => [sid, [...owners.entries()]]) }
      : {}),
  });
}

export function saveUsageCache(usage, file) {
  const epoch = usage._cacheEpoch || 0;
  const write = async () => {
    if (epoch !== (usage._cacheEpoch || 0)) return false;
    let tmp;
    try {
      const payload = usage.cacheJSON();
      usage.dirty = false;
      await fsp.mkdir(path.dirname(file), { recursive: true });
      tmp = temporaryFile(file);
      await fsp.writeFile(tmp, await gzipAsync(payload));
      if (epoch !== (usage._cacheEpoch || 0)) return false;
      renameWithRetrySync(tmp, file);
      usage.savedAt = Date.now();
      return true;
    } catch (e) {
      usage.dirty = true;
      console.error("[agent-deck] usage cache", e);
      return false;
    } finally { if (tmp) await fsp.unlink(tmp).catch(() => {}); }
  };
  const task = (usage._cacheWrite || Promise.resolve()).then(write);
  usage._cacheWrite = task;
  task.then(() => { if (usage._cacheWrite === task) usage._cacheWrite = null; });
  return task;
}

export function saveUsageCacheSync(usage, file) {
  usage._cacheEpoch = (usage._cacheEpoch || 0) + 1;
  try {
    writeAtomicSync(file, zlib.gzipSync(usage.cacheJSON()));
    usage.dirty = false;
  } catch { usage.dirty = true; }
}

export function maybeSaveUsageCache(usage, file, minIntervalMs = 300000) {
  if (!usage.dirty || usage.saving) return false;
  if (Date.now() - (usage.savedAt || 0) < minIntervalMs) return false;
  usage.savedAt = Date.now();
  usage.saving = true;
  usage.saveCache(file).finally(() => { usage.saving = false; });
  return true;
}
