// Agent Deck — gzipped incremental parse cache (`usage-cache.json.gz`).

import fs from "fs";
import path from "path";
import zlib from "zlib";
import { promisify } from "util";
import { randomUUID } from "crypto";
import { renameWithRetrySync, writeAtomicSync } from "./platform.js";
import { packCursorState, unpackCursorState } from "./adapters/cursor-sessions.js";
import { packTraeState, unpackTraeState } from "./adapters/trae-sessions.js";

const fsp = fs.promises;
const temporaryFile = (file) => `${file}.${randomUUID()}.tmp`;
const gzipAsync = promisify(zlib.gzip);
const gunzipAsync = promisify(zlib.gunzip);

// Bump CACHE_VERSION whenever the log parsing below changes so old caches are ignored.
export const USAGE_CACHE_VERSION = 32;

function packDay(day) {
  return { ...day, sess: [...(day.sess instanceof Map ? day.sess : new Map())] };
}

function unpackDay(day) {
  return { ...day, sess: new Map(day.sess || []) };
}

export function packFile(f) {
  const out = {
    p: f.path, a: f.agent, s: f.size, o: f.offset, m: f.mtime,
    i: f.id, sid: f.sid, cwd: f.cwd, app: f.app, model: f.model,
    d: [...f.days].map(([key, day]) => [key, packDay(day)]), tm: [...f.titles], ms: [...f.msgs], live: f.live,
    z: f.zstd ? 1 : 0, sub: f.sub, ps: f.parentSid, mr: f.metaRead ? 1 : 0,
  };
  if (f.isSubagent) out.isSub = 1;
  if (f.zOff) { out.zo = f.zOff; out.zh = f.zHead; out.zc = f.zCarry || ""; }
  if (f.tot) out.tot = f.tot;
  if (f.tasks) out.tasks = { seq: f.tasks.seq, seen: [...f.tasks.seen], map: [...f.tasks.map] };
  if (f.rounds) out.rounds = { seen: [...f.rounds.seen], list: f.rounds.list };
  if (f.cursor) out.cur = packCursorState(f.cursor);
  if (f.trae) out.tr = packTraeState(f.trae);
  return out;
}

export function unpackFile(o) {
  return {
    path: o.p, agent: o.a, size: o.s, offset: o.o, mtime: o.m,
    id: o.i, sid: o.sid, cwd: o.cwd || "", app: o.app || "", model: o.model || "",
    days: new Map((o.d || []).map(([key, day]) => [key, unpackDay(day)])), msgs: new Map(o.ms || []), titles: new Map(o.tm || []),
    live: o.live || null, zstd: !!o.z, sub: o.sub || "", parentSid: o.ps || "", isSubagent: !!o.isSub,
    metaRead: !!o.mr, zOff: o.zo || 0, zHead: o.zh || "", zCarry: o.zc || "",
    tot: o.tot || null,
    tasks: o.tasks ? { seq: o.tasks.seq || 0, seen: new Set(o.tasks.seen || []), map: new Map(o.tasks.map || []) } : null,
    rounds: o.rounds ? { seen: new Set(o.rounds.seen || []), list: o.rounds.list || [] } : null,
    cursor: unpackCursorState(o.cur),
    trae: unpackTraeState(o.tr),
  };
}

export async function loadUsageCache(usage, file) {
  try {
    const raw = await fsp.readFile(file);
    const data = JSON.parse((await gunzipAsync(raw)).toString("utf8"));
    const curCutoff = Number.isFinite(usage.cfg?.dayCutoff) ? usage.cfg.dayCutoff : 0;
    if (!data || data.v !== USAGE_CACHE_VERSION || !Array.isArray(data.files)) return false;
    if (data.cutoff !== undefined && data.cutoff !== curCutoff) return false;
    usage.files = new Map();
    usage.subagentSids = new Set();
    for (const entry of data.files) {
      if (!entry || !entry.p) continue;
      const fc = unpackFile(entry);
      usage.files.set(fc.path, fc);
      if (!fc.sub && fc.sid && (fc.isSubagent || (fc.parentSid && fc.parentSid !== fc.sid))) {
        usage.subagentSids.add(fc.sid);
      }
    }
    if (Array.isArray(data.meta)) usage.meta = new Map(data.meta);
    usage.cursorParents = new Map(Array.isArray(data.cursorParents) ? data.cursorParents : []);
    for (const [childSid, parentSid] of usage.cursorParents) {
      if (childSid && parentSid && parentSid !== childSid) usage.subagentSids.add(childSid);
    }
    usage.clientTitles = new Set(Array.isArray(data.clientTitles) ? data.clientTitles : []);
    usage.customTitles = new Set(Array.isArray(data.customTitles) ? data.customTitles : []);
    usage.delegatedOwners = new Map();
    if (Array.isArray(data.delegatedOwners)) {
      for (const entry of data.delegatedOwners) {
        if (!Array.isArray(entry) || !entry[0]) continue;
        const [sid, rawOwners] = entry;
        const ownersMap = new Map(Array.isArray(rawOwners) ? rawOwners : Object.entries(rawOwners || {}));
        if (ownersMap.size) usage.delegatedOwners.set(sid, ownersMap);
      }
    }
    for (const m of usage.meta.values()) {
      if (m?.sid && (m.isSubagent || (m.parentSid && m.parentSid !== m.sid))) {
        usage.subagentSids.add(m.sid);
      }
      if (m?.clientTitle && m.sid) {
        usage.clientTitles.add(m.sid);
        if (m.title && !usage.titles.has(m.sid)) usage.titles.set(m.sid, m.title);
        if (m.customTitle) usage.customTitles.add(m.sid);
      }
    }
    usage.lastScan = usage.files.size > 0 ? (Number(data.lastScan) || 0) : 0;
    return usage.files.size > 0;
  } catch (_) {
    usage.files = new Map();
    usage.delegatedOwners = new Map();
    usage.lastScan = 0;
    return false;
  }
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
