// Agent Deck — persisted daily usage store (`usage.json` legacy baseline + conflict-free `usage-devices/<deviceId>.json` shards).

import fs from "fs";
import path from "path";
import { dayKey, dayKeyToday, unionSegs } from "../constants.js";
import { vaultConfigDir } from "../host/host-bridge.js";
import { renameWithRetrySync, temporaryFile, writeAtomicSync } from "../infra/platform.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

const fsp = fs.promises;

// Bump when the shape of summary() changes (labels, buckets, fields). The stored
// day summaries are then recomputed from the parse cache instead of staying on
// the old shape until each day happens to be touched again.
export const SUMMARY_VERSION = 6;
const USAGE_DEVICES_DIR = "usage-devices";

function sumSegs(segs = []) {
  return Math.round((Array.isArray(segs) ? segs : []).reduce((n, s) => n + Math.max(0, (Number(s?.[1]) || 0) - (Number(s?.[0]) || 0)), 0));
}

function normalizeSegList(segs = []) {
  const valid = (Array.isArray(segs) ? segs : [])
    .filter((s) => Array.isArray(s) && Number.isFinite(Number(s[0])) && Number.isFinite(Number(s[1])))
    .map(([a, b]) => [Math.round(Number(a)), Math.round(Number(b))]);
  return unionSegs(valid);
}

function subtractSegs(all, covered) {
  if (!all.length || !covered.length) return all;
  const res = [];
  for (const [origStart, origEnd] of all) {
    let cur = origStart;
    for (const [cStart, cEnd] of covered) {
      if (cEnd <= cur) continue;
      if (cStart >= origEnd) break;
      if (cStart > cur) res.push([cur, Math.min(origEnd, cStart)]);
      cur = Math.max(cur, cEnd);
      if (cur >= origEnd) break;
    }
    if (cur < origEnd) res.push([cur, origEnd]);
  }
  return res;
}

function pickTieText(a, b) {
  if (a.length !== b.length) return b.length > a.length ? b : a;
  return b > a ? b : a;
}

function normalizeSessionRow(s) {
  const segs = normalizeSegList(s.segs || []);
  const remoteHost = String(s.remoteHost || "");
  return {
    sid: s.sid,
    agent: s.agent,
    dir: s.dir || "",
    cwd: s.cwd || "",
    app: s.app || "",
    ...(remoteHost ? { remoteHost } : {}),
    ...(s.assignedProject ? { assignedProject: s.assignedProject } : {}),
    ...(s.childExecution ? { childExecution: true } : {}),
    title: String(s.title || ""),
    text: String(s.text || ""),
    min: sumSegs(segs),
    out: Number(s.out) || 0,
    fresh: Number(s.fresh) || 0,
    cached: Number(s.cached) || 0,
    turns: Number(s.turns) || 0,
    todo: s.todo || null,
    segs,
  };
}

function sessionTieKey(x) {
  const assigned = x?.assignedProject ? `${x.assignedProject.root || ""}\0${x.assignedProject.name || ""}` : "";
  const todo = x?.todo == null ? "" : (typeof x.todo === "string" ? x.todo : JSON.stringify(x.todo));
  return `${x?.agent || ""}\0${x?.remoteHost || ""}\0${x?.cwd || ""}\0${x?.dir || ""}\0${x?.app || ""}\0${x?.title || ""}\0${assigned}\0${todo}`;
}

function pickPreferredSession(rawA, rawB) {
  const a = normalizeSessionRow(rawA);
  const b = normalizeSessionRow(rawB);
  const aLocal = !a.remoteHost;
  const bLocal = !b.remoteHost;
  const primary = aLocal && !bLocal
    ? a
    : bLocal && !aLocal
      ? b
      : (sessionTieKey(b) > sessionTieKey(a) ? b : a);
  const segs = normalizeSegList([...a.segs, ...b.segs]);
  const remoteHost = aLocal || bLocal ? "" : primary.remoteHost;
  return {
    sid: primary.sid,
    agent: primary.agent,
    dir: primary.dir,
    cwd: primary.cwd,
    app: primary.app,
    ...(remoteHost ? { remoteHost } : {}),
    ...(primary.assignedProject ? { assignedProject: primary.assignedProject } : {}),
    ...(a.childExecution && b.childExecution ? { childExecution: true } : {}),
    title: primary.title,
    text: pickTieText(a.text, b.text),
    min: sumSegs(segs),
    out: Math.max(a.out, b.out),
    fresh: Math.max(a.fresh, b.fresh),
    cached: Math.max(a.cached, b.cached),
    turns: Math.max(a.turns, b.turns),
    todo: primary.todo,
    segs,
  };
}

/**
 * Pure commutative, associative, idempotent semilattice join for per-day usage snapshots across
 * devices (including mixed legacy listless summaries and list-bearing shards). Preserves unattributed
 * `out`/`fresh`/`cached` residuals without adding internal persisted fields, deduplicates sessions by
 * `sid` (preferring local records over SSH remote copies), and gives list-derived project rows
 * precedence over overlapping listless project summaries to prevent double-counting.
 */
export function mergeUsageDayRecords(records = []) {
  const valid = (Array.isArray(records) ? records : []).filter((r) => r && typeof r === "object");
  if (!valid.length) return null;
  if (valid.length === 1) return valid[0];

  const bySid = new Map();
  const residualSegs = [];
  let residualOut = 0;
  let residualFresh = 0;
  let residualCached = 0;
  let residualCalls = 0;
  let residualPrompts = 0;
  let imported = false;
  const byMeta = new Map();
  const modelsMax = {};
  const listlessProj = Object.create(null);

  for (const rec of valid) {
    if (rec.imported) imported = true;
    for (const [model, val] of Object.entries(rec.models || {})) {
      if (!model) continue;
      modelsMax[model] = Math.max(modelsMax[model] || 0, Number(val) || 0);
    }

    const list = Array.isArray(rec.list) ? rec.list : [];
    let recListOut = 0;
    let recListFresh = 0;
    let recListCached = 0;
    const recListSegs = [];
    const recListProjNames = new Set();
    const recAgentList = new Map();
    for (const s of list) {
      if (!s || typeof s !== "object" || !s.sid) continue;
      const norm = normalizeSessionRow(s);
      recListOut += norm.out;
      recListFresh += norm.fresh;
      recListCached += norm.cached;
      if (norm.segs.length) recListSegs.push(...norm.segs);
      const pName = norm.dir || s.proj || norm.cwd || "";
      if (pName) recListProjNames.add(pName);
      const ag = norm.agent || "unknown";
      let al = recAgentList.get(ag);
      if (!al) {
        al = { out: 0, fresh: 0, cached: 0, segs: [] };
        recAgentList.set(ag, al);
      }
      al.out += norm.out;
      al.fresh += norm.fresh;
      al.cached += norm.cached;
      if (norm.segs.length) al.segs.push(...norm.segs);
      const prev = bySid.get(norm.sid);
      bySid.set(norm.sid, prev ? pickPreferredSession(prev, norm) : norm);
    }

    residualOut = Math.max(residualOut, Math.max(0, (Number(rec.out) || 0) - recListOut));
    residualFresh = Math.max(residualFresh, Math.max(0, (Number(rec.fresh) || 0) - recListFresh));
    residualCached = Math.max(residualCached, Math.max(0, (Number(rec.cached) || 0) - recListCached));
    const recSegsRes = subtractSegs(normalizeSegList(rec.segs || []), normalizeSegList(recListSegs));
    if (recSegsRes.length) residualSegs.push(...recSegsRes);
    for (const [proj, pInfo] of Object.entries(rec.proj || {})) {
      if (!proj || !pInfo || typeof pInfo !== "object" || recListProjNames.has(proj)) continue;
      const cur = (listlessProj[proj] ||= { min: 0, out: 0, ...(pInfo.cwd ? { cwd: pInfo.cwd } : {}), agents: {} });
      cur.min = Math.max(cur.min, Number(pInfo.min) || 0);
      cur.out = Math.max(cur.out, Number(pInfo.out) || 0);
      for (const [ag, m] of Object.entries(pInfo.agents || {})) {
        cur.agents[ag] = Math.max(cur.agents[ag] || 0, Number(m) || 0);
      }
    }

    let recByCalls = 0;
    let recByPrompts = 0;
    for (const [agent, info] of Object.entries(rec.by || {})) {
      if (!agent || !info || typeof info !== "object") continue;
      const cCalls = Number(info.calls) || 0;
      const cPrompts = Number(info.prompts) || 0;
      recByCalls += cCalls;
      recByPrompts += cPrompts;
      const al = recAgentList.get(agent) || { out: 0, fresh: 0, cached: 0, segs: [] };
      const rOut = Math.max(0, (Number(info.out) || 0) - al.out);
      const rFresh = Math.max(0, (Number(info.fresh) || 0) - al.fresh);
      const rCached = Math.max(0, (Number(info.cached) || 0) - al.cached);
      const rSegs = subtractSegs(normalizeSegList(info.segs || []), normalizeSegList(al.segs));
      const modelEntries = Object.entries(info.models || {}).filter(([m]) => Boolean(m));
      if (!rOut && !rFresh && !rCached && !rSegs.length && !cCalls && !cPrompts && !modelEntries.length) continue;
      let agg = byMeta.get(agent);
      if (!agg) {
        agg = { resOut: 0, resFresh: 0, resCached: 0, resSegs: [], calls: 0, prompts: 0, models: {} };
        byMeta.set(agent, agg);
      }
      agg.calls = Math.max(agg.calls, cCalls);
      agg.prompts = Math.max(agg.prompts, cPrompts);
      agg.resOut = Math.max(agg.resOut, rOut);
      agg.resFresh = Math.max(agg.resFresh, rFresh);
      agg.resCached = Math.max(agg.resCached, rCached);
      if (rSegs.length) agg.resSegs.push(...rSegs);
      for (const [m, v] of modelEntries) {
        agg.models[m] = Math.max(agg.models[m] || 0, Number(v) || 0);
      }
    }
    residualCalls = Math.max(residualCalls, Math.max(0, (Number(rec.calls) || 0) - recByCalls));
    residualPrompts = Math.max(residualPrompts, Math.max(0, (Number(rec.prompts) || 0) - recByPrompts));
  }

  const list = [...bySid.values()].sort((a, b) => String(a.sid).localeCompare(String(b.sid)));
  const allSegs = [...residualSegs];
  const by = {};
  const proj = Object.create(null);
  let totalAgent = 0;
  let totalOut = residualOut;
  let totalFresh = residualFresh;
  let totalCached = residualCached;

  for (const s of list) {
    allSegs.push(...(s.segs || []));
    const ag = s.agent || "unknown";
    const g = (by[ag] ||= { wall: 0, agent: 0, out: 0, fresh: 0, cached: 0, segs: [], calls: 0, prompts: 0, models: {}, sessions: 0 });
    g.segs.push(...(s.segs || []));
    const sMin = sumSegs(s.segs || []) || Math.round(Number(s.min) || 0);
    g.agent += sMin;
    totalAgent += sMin;
    g.out += Number(s.out) || 0;
    g.fresh += Number(s.fresh) || 0;
    g.cached += Number(s.cached) || 0;
    g.sessions += 1;
    totalOut += Number(s.out) || 0;
    totalFresh += Number(s.fresh) || 0;
    totalCached += Number(s.cached) || 0;
    const pName = s.dir || s.proj || s.cwd || "";
    if (pName) {
      const pj = (proj[pName] ||= { min: 0, out: 0, ...(s.cwd ? { cwd: s.cwd } : {}), ...(s.remoteHost ? { remoteHost: s.remoteHost } : {}), agents: {} });
      pj.min += sMin;
      pj.out += Number(s.out) || 0;
      pj.agents[ag] = (pj.agents[ag] || 0) + sMin;
    }
  }

  for (const [ag, meta] of byMeta) {
    const g = (by[ag] ||= { wall: 0, agent: 0, out: 0, fresh: 0, cached: 0, segs: [], calls: 0, prompts: 0, models: {}, sessions: 0 });
    g.out += meta.resOut;
    g.fresh += meta.resFresh;
    g.cached += meta.resCached;
    if (meta.resSegs.length) {
      g.segs.push(...meta.resSegs);
      allSegs.push(...meta.resSegs);
    }
    g.calls = meta.calls;
    g.prompts = meta.prompts;
    g.models = { ...meta.models };
  }
  for (const g of Object.values(by)) {
    g.segs = normalizeSegList(g.segs);
    g.wall = sumSegs(g.segs);
    g.agent = Math.round(g.agent);
  }
  for (const [pName, pInfo] of Object.entries(listlessProj)) {
    if (!proj[pName]) proj[pName] = pInfo;
  }

  const segs = normalizeSegsOrEmpty(allSegs);
  const callsFromBy = Object.values(by).reduce((n, g) => n + (Number(g.calls) || 0), 0);
  const promptsFromBy = Object.values(by).reduce((n, g) => n + (Number(g.prompts) || 0), 0);
  const out = Math.max(totalOut, Object.values(by).reduce((n, g) => n + (Number(g.out) || 0), 0));
  const fresh = Math.max(totalFresh, Object.values(by).reduce((n, g) => n + (Number(g.fresh) || 0), 0));
  const cached = Math.max(totalCached, Object.values(by).reduce((n, g) => n + (Number(g.cached) || 0), 0));
  const wall = sumSegs(segs);
  return {
    wall,
    agent: Math.round(totalAgent || wall),
    sessions: list.length || Math.max(...valid.map((r) => Number(r.sessions) || 0), 0),
    prompts: promptsFromBy + residualPrompts,
    calls: callsFromBy + residualCalls,
    out,
    fresh,
    cached,
    segs,
    proj,
    models: modelsMax,
    by,
    list,
    ...(imported ? { imported: true } : {}),
  };
}

function normalizeSegsOrEmpty(segs) {
  return segs.length ? normalizeSegList(segs) : [];
}

function shardDirForUsageFile(file) {
  const s = String(file || "").replace(/\\/g, "/");
  if (!s) return "";
  const idx = s.lastIndexOf("/");
  const base = idx >= 0 ? s.slice(0, idx) : "";
  return base ? `${base}/${USAGE_DEVICES_DIR}` : USAGE_DEVICES_DIR;
}

function safeShardDeviceId(raw) {
  const clean = String(raw || "").trim().toLowerCase();
  return /^[0-9a-z_-]{4,64}$/.test(clean) ? clean : "";
}

export class UsageStore {
  constructor(plugin, cfg = {}) {
    this.plugin = plugin;
    this.cfg = cfg;
    this.days = {};
    this._legacyDays = {};
    this._localDays = {};
    this._peerShards = new Map();
    this._dayJson = new Map();
    this._localDayJson = new Map();
    this.deviceId = "";
    this.cutoff = undefined;
    this.dirty = false;
    this.saveTimer = null;
  }

  _resolveDeviceId() {
    const explicit = safeShardDeviceId(this.deviceId);
    if (explicit) return explicit;
    const ctx = resolveKernelContext(this.plugin);
    return safeShardDeviceId(ctx.tracking?._deviceId || ctx.tracking?.localStateDb?.getOrCreateDeviceId?.() || "");
  }

  _shardFilePath(deviceId = this._resolveDeviceId()) {
    if (!deviceId || !this.file) return "";
    const dir = shardDirForUsageFile(this.file);
    return dir ? path.join(dir, `${deviceId}.json`) : "";
  }

  _dayString(key, map = this.days, cache = this._dayJson) {
    const val = map?.[key];
    if (val === undefined) {
      cache.delete(key);
      return "";
    }
    const cached = cache.get(key);
    if (cached && cached.ref === val) return cached.json;
    return JSON.stringify(val);
  }

  _recomputeDays(keys = null) {
    const allKeys = keys
      ? new Set(keys)
      : new Set([
        ...Object.keys(this._legacyDays || {}),
        ...Object.keys(this._localDays || {}),
        ...[...this._peerShards.values()].flatMap((sh) => Object.keys(sh?.days || {})),
      ]);
    for (const key of allKeys) {
      const bucket = [];
      if (this._legacyDays?.[key]) bucket.push(this._legacyDays[key]);
      if (this._localDays?.[key]) bucket.push(this._localDays[key]);
      for (const sh of this._peerShards.values()) {
        if (sh?.days?.[key]) bucket.push(sh.days[key]);
      }
      const merged = mergeUsageDayRecords(bucket);
      if (merged) {
        this.days[key] = merged;
        this._dayJson.set(key, { ref: merged, json: JSON.stringify(merged) });
      } else {
        delete this.days[key];
        this._dayJson.delete(key);
      }
    }
  }

  async _readDeviceShards({ onlyPeers = false, checkSignatures = false } = {}) {
    const host = resolveKernelContext(this.plugin).host;
    const isMobile = Boolean(host.isMobile);
    const activeId = this._resolveDeviceId();
    const shards = [];
    const seenFiles = new Set();

    if (!isMobile && this.file) {
      const dir = shardDirForUsageFile(this.file);
      const entries = await fsp.readdir(dir).catch(() => []);
      for (const name of entries) {
        if (!name.endsWith(".json")) continue;
        const id = safeShardDeviceId(name.slice(0, -5));
        if (!id || (onlyPeers && id === activeId)) continue;
        seenFiles.add(id);
        const full = path.join(dir, name);
        const st = await fsp.stat(full).catch(() => null);
        if (!st?.isFile()) continue;
        const sig = `${st.size}:${st.mtimeMs}`;
        if (checkSignatures && this._peerShards.get(id)?.sig === sig) continue;
        try {
          const parsed = JSON.parse(await fsp.readFile(full, "utf8"));
          if (parsed && typeof parsed === "object") shards.push({ id, sig, data: parsed });
        } catch { /* ignore unreadable/partial shard */ }
      }
    } else if (typeof host.app?.vault?.adapter?.list === "function" && typeof host.app?.vault?.adapter?.read === "function") {
      const id = host.manifest?.id || "agent-deck";
      const candidates = [
        host.manifestDir ? `${host.manifestDir}/${USAGE_DEVICES_DIR}` : "",
        `${vaultConfigDir(host.app)}/plugins/${id}/${USAGE_DEVICES_DIR}`,
        `${vaultConfigDir(null)}/plugins/${id}/${USAGE_DEVICES_DIR}`,
      ].filter((x, i, a) => x && a.indexOf(x) === i);
      for (const dirRel of candidates) {
        let listed;
        try { listed = await host.app.vault.adapter.list(dirRel); } catch { continue; }
        for (const rel of listed?.files || []) {
          if (!String(rel).endsWith(".json")) continue;
          const base = String(rel).replace(/\\/g, "/").split("/").pop() || "";
          const sid = safeShardDeviceId(base.slice(0, -5));
          if (!sid || seenFiles.has(sid) || (onlyPeers && sid === activeId)) continue;
          seenFiles.add(sid);
          try {
            const raw = await host.app.vault.adapter.read(rel);
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === "object") shards.push({ id: sid, sig: `${raw.length}`, data: parsed });
          } catch { /* ignore unreadable shard */ }
        }
        if (shards.length) break;
      }
    }
    return { shards, seenFiles };
  }

  async load(file) {
    this.file = file;
    this._dayJson.clear();
    this._localDayJson.clear();
    this._legacyDays = {};
    this._localDays = {};
    this._peerShards.clear();
    this.days = {};
    try {
      let raw = "";
      if (!resolveKernelContext(this.plugin).host.isMobile && file) {
        try { raw = await fsp.readFile(file, "utf8"); } catch { raw = ""; }
      }
      if (!raw) {
        const host = resolveKernelContext(this.plugin).host;
        const adapter = host.app?.vault?.adapter;
        if (typeof adapter?.read === "function") {
          const id = host.manifest?.id || "agent-deck";
          const candidates = [
            host.manifestDir ? `${host.manifestDir}/usage.json` : "",
            `${vaultConfigDir(host.app)}/plugins/${id}/usage.json`,
            `${vaultConfigDir(null)}/plugins/${id}/usage.json`,
          ].filter((x, i, a) => x && a.indexOf(x) === i);
          for (const rel of candidates) {
            try { raw = await adapter.read(rel); if (raw) break; } catch { raw = ""; }
          }
        }
      }
      if (raw) {
        const d = JSON.parse(raw);
        this._legacyDays = d.days || {};
        this.imported = d.imported || {};
        this.summary = d.summary || 0;
        this.cutoff = Number.isFinite(d.cutoff) ? d.cutoff : undefined;
      }
    } catch { this._legacyDays = {}; }

    const activeId = this._resolveDeviceId();
    const { shards } = await this._readDeviceShards();
    for (const sh of shards) {
      if (activeId && sh.id === activeId) {
        this._localDays = sh.data.days && typeof sh.data.days === "object" ? sh.data.days : {};
        if (sh.data.imported && typeof sh.data.imported === "object") {
          this.imported = { ...(this.imported || {}), ...sh.data.imported };
        }
        if (sh.data.summary !== undefined) this.summary = sh.data.summary;
        if (Number.isFinite(sh.data.cutoff)) this.cutoff = sh.data.cutoff;
      } else {
        this._peerShards.set(sh.id, { sig: sh.sig, days: sh.data.days && typeof sh.data.days === "object" ? sh.data.days : {} });
      }
    }

    if (activeId || shards.length) {
      this._recomputeDays();
      const today = dayKeyToday(this.cfg);
      for (const [k, v] of Object.entries(this._localDays)) {
        if (k < today && v !== undefined) this._localDayJson.set(k, { ref: v, json: JSON.stringify(v) });
      }
    } else {
      this.days = { ...this._legacyDays };
    }

    const today = dayKeyToday(this.cfg);
    for (const [k, v] of Object.entries(this.days)) {
      if (k < today && v !== undefined) this._dayJson.set(k, { ref: v, json: JSON.stringify(v) });
    }
  }

  /** Incrementally reload peer device shards whose mtime/size changed and recompute merged `days`. */
  async refreshPeerShards() {
    if (!this.file && !resolveKernelContext(this.plugin).host.isMobile) return false;
    const { shards, seenFiles } = await this._readDeviceShards({ onlyPeers: true, checkSignatures: true });
    const touched = new Set();
    let changed = false;
    for (const [id, prev] of [...this._peerShards.entries()]) {
      if (!seenFiles.has(id)) {
        for (const k of Object.keys(prev?.days || {})) touched.add(k);
        this._peerShards.delete(id);
        changed = true;
      }
    }
    for (const sh of shards) {
      const prev = this._peerShards.get(sh.id);
      if (prev?.sig === sh.sig) continue;
      for (const k of Object.keys(prev?.days || {})) touched.add(k);
      const nextDays = sh.data.days && typeof sh.data.days === "object" ? sh.data.days : {};
      for (const k of Object.keys(nextDays)) touched.add(k);
      this._peerShards.set(sh.id, { sig: sh.sig, days: nextDays });
      changed = true;
    }
    if (changed) this._recomputeDays(touched);
    return changed;
  }

  merge(touched, usage, { pruneDays = null } = {}) {
    let changed = false;
    const clearSet = pruneDays || usage?.lastClearedDays || null;
    const useShard = Boolean(this._resolveDeviceId());
    const target = useShard ? this._localDays : this.days;
    const cache = useShard ? this._localDayJson : this._dayJson;
    const recomputeKeys = [];

    const batch = touched.size > 1 ? { keys: touched, projects: new Map() } : null;
    for (const key of touched) {
      const s = usage.summary(key, batch);
      if (s) {
        const nextJson = JSON.stringify(s);
        const prevJson = target[key] !== undefined ? this._dayString(key, target, cache) : "";
        if (nextJson !== prevJson) {
          target[key] = s;
          cache.set(key, { ref: s, json: nextJson });
          recomputeKeys.push(key);
          changed = true;
        }
      } else if (
        target[key]
        // Clear stale totals when explicitly invalidated by a remote cache reset (preserving non-reset history & imports).
        && (key >= dayKeyToday(this.cfg) || (clearSet?.has?.(key) && !target[key]?.imported))
      ) {
        delete target[key];
        cache.delete(key);
        recomputeKeys.push(key);
        changed = true;
      }
    }
    if (useShard && recomputeKeys.length) this._recomputeDays(recomputeKeys);
    if (changed) this.queueSave();
    return changed;
  }

  // Recompute every day the parse cache still knows about when SUMMARY_VERSION moves.
  rebuild(usage) {
    const keys = new Set();
    for (const fc of usage.files.values()) for (const key of fc.days.keys()) keys.add(key);
    const useShard = Boolean(this._resolveDeviceId());
    const target = useShard ? this._localDays : this.days;
    const cache = useShard ? this._localDayJson : this._dayJson;
    let changed = false;
    const batch = { keys, projects: new Map() };
    for (const key of keys) {
      const s = usage.summary(key, batch);
      if (!s) continue;
      const nextJson = JSON.stringify(s);
      const prevJson = target[key] !== undefined ? this._dayString(key, target, cache) : "";
      if (nextJson !== prevJson) {
        target[key] = s;
        cache.set(key, { ref: s, json: nextJson });
        changed = true;
      }
    }
    if (useShard && keys.size) this._recomputeDays(keys);
    this.summary = SUMMARY_VERSION;
    this.queueSave();
    return changed;
  }

  queueSave() {
    this.dirty = true;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save().catch(() => {}), 800);
  }

  snapshotJSON({ shardDeviceId = "" } = {}) {
    const useShard = Boolean(shardDeviceId);
    const src = useShard ? this._localDays : this.days;
    const cache = useShard ? this._localDayJson : this._dayJson;
    const entries = [];
    for (const [k, v] of Object.entries(src || {})) {
      if (v === undefined) continue;
      entries.push(`${JSON.stringify(k)}:${this._dayString(k, src, cache)}`);
    }
    const summaryPart = this.summary !== undefined ? `"summary":${JSON.stringify(this.summary)},` : "";
    const cutoffPart = Number.isFinite(this.cutoff) ? `"cutoff":${JSON.stringify(this.cutoff)},` : "";
    const devicePart = useShard ? `"deviceId":${JSON.stringify(shardDeviceId)},` : "";
    const version = useShard ? 2 : 1;
    return `{"version":${version},${devicePart}${summaryPart}${cutoffPart}"days":{${entries.join(",")}},"imported":${JSON.stringify(this.imported || {})},"savedAt":${Date.now()}}`;
  }

  save() {
    if (this.plugin?.isLocalTrackingEnabled?.() === false) return Promise.resolve();
    const epoch = this._saveEpoch || 0;
    const write = async () => {
      if (!this.file || epoch !== (this._saveEpoch || 0) || this.plugin?.isLocalTrackingEnabled?.() === false) return;
      const activeId = this._resolveDeviceId();
      const targetFile = activeId ? this._shardFilePath(activeId) : this.file;
      let tmp;
      try {
        if (activeId) await fsp.mkdir(path.dirname(targetFile), { recursive: true });
        const payload = this.snapshotJSON({ shardDeviceId: activeId });
        this.dirty = false;
        tmp = temporaryFile(targetFile);
        await fsp.writeFile(tmp, payload, "utf8");
        if (epoch === (this._saveEpoch || 0) && this.plugin?.isLocalTrackingEnabled?.() !== false) renameWithRetrySync(tmp, targetFile);
      } catch (e) { this.dirty = true; throw e; }
      finally { if (tmp) await fsp.unlink(tmp).catch(() => {}); }
    };
    const task = (this.saving || Promise.resolve()).catch(() => {}).then(write);
    this.saving = task;
    const clear = () => { if (this.saving === task) this.saving = null; };
    task.then(clear, clear);
    return task;
  }

  saveSync() {
    if (!this.file || this.plugin?.isLocalTrackingEnabled?.() === false) return;
    this._saveEpoch = (this._saveEpoch || 0) + 1;
    const activeId = this._resolveDeviceId();
    const targetFile = activeId ? this._shardFilePath(activeId) : this.file;
    try {
      if (activeId) fs.mkdirSync(path.dirname(targetFile), { recursive: true });
      writeAtomicSync(targetFile, this.snapshotJSON({ shardDeviceId: activeId }));
      this.dirty = false;
    } catch { this.dirty = true; }
  }

  get(key) { return this.days[key] || null; }

  range(n = 14, cfg = this.cfg) {
    const out = [];
    const now = Date.now();
    for (let i = n - 1; i >= 0; i--) {
      const d = new Date(now - i * 86400000);
      const key = dayKey(d.getTime(), cfg);
      const day = this.days[key] || null;
      out.push({ key, date: d, day, wall: day ? day.wall : 0, out: day ? day.out : 0, sessions: day ? day.sessions : 0, by: day ? day.by : {} });
    }
    return out;
  }

  prune(days = 120) {
    const cutoff = dayKey(Date.now() - days * 86400000, this.cfg);
    let gone = false;
    const useShard = Boolean(this._resolveDeviceId());
    if (useShard) {
      for (const k of Object.keys(this._localDays)) {
        if (k < cutoff) { delete this._localDays[k]; this._localDayJson.delete(k); gone = true; }
      }
      if (gone) this._recomputeDays();
    } else {
      for (const k of Object.keys(this.days)) {
        if (k < cutoff) { delete this.days[k]; this._dayJson.delete(k); gone = true; }
      }
    }
    if (gone) this.queueSave();
  }
}
