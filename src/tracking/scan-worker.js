// Off-main-thread session scanner running inside `node:worker_threads`.
// Scans local JSONL / SQLite / LevelDB / zstd logs and persists incremental
// parse caches directly into `~/.agent-deck/state.sqlite`, returning only compact diffs.

import { parentPort } from "node:worker_threads";
import { AgentUsage, collectRemoteHostDays } from "./readers.js";
import { compactStringDigest } from "../infra/platform.js";
import { syncCustomAcpRegistry } from "../delegation/custom-acp.js";
import { syncCustomTrackingRegistry } from "./custom-tracking.js";
import { openLocalStateDb } from "./local-state-db.js";
import {
  loadUsageCacheSqlite,
  maybeCompactSettledUsage,
  packFile,
  saveUsageCacheSqlite,
  usageCacheKey,
} from "./usage-cache.js";

function serializeMetaMaps(usage, sentAuxStamps = null) {
  const raw = {
    clientTitles: [...(usage.clientTitles || [])],
    customTitles: [...(usage.customTitles || [])],
    archived: [...(usage.archived || [])],
    archivedClaude: [...(usage.archivedClaude || [])],
    subagentSids: [...(usage.subagentSids || [])],
    sideQuestionSids: [...(usage.sideQuestionSids || [])],
    cursorParents: [...(usage.cursorParents || [])],
    delegatedOwners: [...(usage.delegatedOwners || new Map()).entries()].map(([sid, owners]) => [
      sid,
      owners instanceof Map ? [...owners.entries()] : Object.entries(owners || {}),
    ]),
    titles: [...(usage.titles || new Map())],
    subs: [...(usage.subs || new Map()).entries()].map(([sid, subMap]) => [
      sid,
      [...(subMap instanceof Map ? subMap.entries() : Object.entries(subMap || {}))].map(([id, rec]) => [
        id,
        { ...rec, tok: rec?.tok instanceof Map ? [...rec.tok.entries()] : [] },
      ]),
    ]),
    claudeLogActivity: [...(usage.claudeLogActivity || new Map())],
    remoteHostStatus: [...(usage.remoteHostStatus || new Map())],
    ...(usage._clientProjectsLoaded
      ? { clientProjects: Array.isArray(usage.clientProjects) ? usage.clientProjects : [] }
      : {}),
  };
  if (!(sentAuxStamps instanceof Map)) return raw;
  const changed = {};
  for (const [field, value] of Object.entries(raw)) {
    const digest = compactStringDigest(JSON.stringify(value));
    if (sentAuxStamps.get(field) !== digest) {
      sentAuxStamps.set(field, digest);
      changed[field] = value;
    }
  }
  return changed;
}

export function computeScanDelta(usage, sentFileStamps, sentMetaJson, { sentAuxStamps = null, prepacked = null } = {}) {
  const nextFiles = new Map();
  const upsertedFiles = [];
  const fileStamps = [];
  for (const [filePath, fc] of usage.files.entries()) {
    const cached = prepacked?.files?.get(filePath);
    const packed = cached ? cached.packed : packFile(fc);
    const digest = cached ? cached.digest : compactStringDigest(JSON.stringify(packed));
    nextFiles.set(filePath, digest);
    if (sentFileStamps.get(filePath) !== digest) {
      upsertedFiles.push(packed);
      fileStamps.push([filePath, digest]);
    }
  }
  const deletedFiles = [];
  for (const oldPath of sentFileStamps.keys()) {
    if (!nextFiles.has(oldPath)) deletedFiles.push(oldPath);
  }
  sentFileStamps.clear();
  for (const [k, v] of nextFiles) sentFileStamps.set(k, v);

  const nextMeta = new Map();
  const upsertedMeta = [];
  const metaStamps = [];
  for (const [sid, m] of usage.meta.entries()) {
    const cached = prepacked?.meta?.get(sid);
    const digest = cached ? cached.digest : compactStringDigest(JSON.stringify(m));
    nextMeta.set(sid, digest);
    if (sentMetaJson.get(sid) !== digest) {
      upsertedMeta.push([sid, m]);
      metaStamps.push([sid, digest]);
    }
  }
  const deletedMeta = [];
  for (const oldSid of sentMetaJson.keys()) {
    if (!nextMeta.has(oldSid)) deletedMeta.push(oldSid);
  }
  sentMetaJson.clear();
  for (const [k, v] of nextMeta) sentMetaJson.set(k, v);

  return {
    upsertedFiles,
    deletedFiles,
    upsertedMeta,
    deletedMeta,
    fileStamps,
    metaStamps,
    ...serializeMetaMaps(usage, sentAuxStamps),
  };
}

export function mergeRetainedRemoteDays(...sources) {
  const merged = Object.create(null);
  for (const src of sources) {
    if (!src || typeof src !== "object") continue;
    for (const [hid, list] of Object.entries(src)) {
      if (!Array.isArray(list) || !list.length) continue;
      merged[hid] = [...new Set([...(merged[hid] || []), ...list])];
    }
  }
  return merged;
}

if (parentPort) {
  let usage = null;
  const sentFileStamps = new Map();
  const sentMetaJson = new Map();
  const sentAuxStamps = new Map();

  parentPort.on("message", async (msg) => {
    const id = msg?.id;
    let stateDb = null;
    try {
      if (msg?.type === "reset") {
        usage = null;
        sentFileStamps.clear();
        sentMetaJson.clear();
        sentAuxStamps.clear();
        parentPort.postMessage({ id, ok: true });
        return;
      }
      if (msg?.type !== "scan") {
        parentPort.postMessage({ id, ok: false, error: `Unknown worker message: ${msg?.type}` });
        return;
      }

      const {
        cfg = {},
        settings = {},
        historyAgents = [],
        scanOpts = {},
        dbPath = "",
        cutoffChanged = false,
        seedFileStamps = null,
        seedMetaStamps = null,
      } = msg.payload || {};

      const forceReset = Boolean(scanOpts?.force || cutoffChanged);
      syncCustomAcpRegistry(settings?.customAcpAgents || []);
      syncCustomTrackingRegistry(settings?.customTrackingAgents || []);
      let prevWorkerRemoteDays = null;
      if (!usage || forceReset) {
        if (forceReset && usage?.files?.size) prevWorkerRemoteDays = collectRemoteHostDays(usage.files);
        usage = new AgentUsage({ cfg, settings, historyAgents });
        sentFileStamps.clear();
        sentMetaJson.clear();
        sentAuxStamps.clear();
        if (!forceReset && dbPath) {
          stateDb = openLocalStateDb(dbPath);
          if (stateDb?.isOpen?.()) {
            // Only the host has the vault history required to import a legacy partition.
            loadUsageCacheSqlite(usage, stateDb, usageCacheKey(usage), null);
          }
          try { stateDb?.close?.(); } catch { /* ignore */ }
          stateDb = null;
        }
        if (msg.payload.pendingFiles?.length) {
          for (const [p, pf] of msg.payload.pendingFiles) {
            if (pf?.pendingReplay && !usage.files.has(p)) usage.files.set(p, pf);
          }
          usage.refreshPendingReplay();
        }
        if (!forceReset) {
          if (Array.isArray(seedFileStamps)) {
            for (const [p, digest] of seedFileStamps) {
              if (p) sentFileStamps.set(p, digest);
            }
          }
          if (Array.isArray(seedMetaStamps)) {
            for (const [sid, digest] of seedMetaStamps) {
              if (sid) sentMetaJson.set(sid, digest);
            }
          }
        }
      } else {
        usage.cfg = cfg;
        usage.settings = settings;
        usage.historyAgents = historyAgents;
      }

      let effectiveScanOpts = scanOpts;
      if (forceReset && (prevWorkerRemoteDays || scanOpts?.retainedRemoteDays)) {
        const merged = mergeRetainedRemoteDays(prevWorkerRemoteDays, scanOpts?.retainedRemoteDays);
        if (Object.keys(merged).length) effectiveScanOpts = { ...scanOpts, retainedRemoteDays: merged };
      }

      // Long backfills report progress; each report also keeps the client's timeout alive.
      if (scanOpts?.progress) {
        let last = 0;
        effectiveScanOpts = { ...effectiveScanOpts, progress: undefined, onProgress: (progress) => {
          const now = Date.now();
          if (now - last < 150) return;
          last = now;
          parentPort.postMessage({ id, progress });
        } };
      }
      const touched = await usage.scan(effectiveScanOpts);
      if (maybeCompactSettledUsage(usage).changed) usage.dirty = true;
      let persistedInWorker = false;
      const packedOut = { files: null, meta: null };
      if (dbPath && usage.dirty) {
        stateDb = openLocalStateDb(dbPath);
        if (stateDb?.isOpen?.()) {
          persistedInWorker = saveUsageCacheSqlite(usage, stateDb, undefined, { packedOut });
        }
        try { stateDb?.close?.(); } catch { /* ignore */ }
        stateDb = null;
      }

      const delta = computeScanDelta(usage, sentFileStamps, sentMetaJson, { sentAuxStamps, prepacked: packedOut });
      parentPort.postMessage({
        id,
        ok: true,
        touched: [...(touched || [])],
        clearedDays: [...(usage.lastClearedDays || [])],
        lastScan: usage.lastScan || 0,
        errors: Array.isArray(usage.errors) ? usage.errors : [],
        persistedInWorker,
        delta,
      });
    } catch (err) {
      parentPort.postMessage({
        id,
        ok: false,
        error: err?.message || String(err),
      });
    } finally {
      try { stateDb?.close?.(); } catch { /* ignore */ }
    }
  });
}
