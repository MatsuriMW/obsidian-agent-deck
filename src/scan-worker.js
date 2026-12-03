// Off-main-thread session scanner running inside `node:worker_threads`.
// Scans local JSONL / SQLite / LevelDB / zstd logs and persists incremental
// parse caches directly into `~/.agent-deck/state.sqlite`, returning only compact diffs.

import { parentPort } from "node:worker_threads";
import { AgentUsage } from "./readers.js";
import { syncCustomAcpRegistry } from "./custom-acp.js";
import { syncCustomTrackingRegistry } from "./custom-tracking.js";
import { openLocalStateDb } from "./local-state-db.js";
import {
  loadUsageCacheSqlite,
  packFile,
  saveUsageCacheSqlite,
  usageCacheKey,
} from "./usage-cache.js";

function serializeMetaMaps(usage) {
  return {
    clientTitles: [...(usage.clientTitles || [])],
    customTitles: [...(usage.customTitles || [])],
    archived: [...(usage.archived || [])],
    archivedClaude: [...(usage.archivedClaude || [])],
    subagentSids: [...(usage.subagentSids || [])],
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
  };
}

export function computeScanDelta(usage, sentFileStamps, sentMetaJson) {
  const nextFiles = new Map();
  const upsertedFiles = [];
  for (const [filePath, fc] of usage.files.entries()) {
    const packed = packFile(fc);
    const json = JSON.stringify(packed);
    nextFiles.set(filePath, json);
    if (sentFileStamps.get(filePath) !== json) {
      upsertedFiles.push(packed);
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
  for (const [sid, m] of usage.meta.entries()) {
    const json = JSON.stringify(m);
    nextMeta.set(sid, json);
    if (sentMetaJson.get(sid) !== json) {
      upsertedMeta.push([sid, m]);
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
    ...serializeMetaMaps(usage),
  };
}

if (parentPort) {
  let usage = null;
  let stateDb = null;
  let stateDbPath = "";
  const sentFileStamps = new Map();
  const sentMetaJson = new Map();

  const closeDb = () => {
    try { stateDb?.close?.(); } catch { /* ignore */ }
    stateDb = null;
    stateDbPath = "";
  };

  parentPort.on("message", async (msg) => {
    const id = msg?.id;
    try {
      if (msg?.type === "reset") {
        usage = null;
        sentFileStamps.clear();
        sentMetaJson.clear();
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
      } = msg.payload || {};

      if (dbPath && dbPath !== stateDbPath) {
        closeDb();
        stateDb = openLocalStateDb(dbPath);
        stateDbPath = stateDb ? dbPath : "";
      } else if (!dbPath && stateDb) {
        closeDb();
      }

      const forceReset = Boolean(scanOpts?.force || cutoffChanged);
      syncCustomAcpRegistry(settings?.customAcpAgents || []);
      syncCustomTrackingRegistry(settings?.customTrackingAgents || []);
      if (!usage || forceReset) {
        usage = new AgentUsage({ cfg, settings, historyAgents });
        sentFileStamps.clear();
        sentMetaJson.clear();
        if (!forceReset && stateDb?.isOpen?.()) {
          loadUsageCacheSqlite(usage, stateDb, usageCacheKey(usage));
        }
      } else {
        usage.cfg = cfg;
        usage.settings = settings;
        usage.historyAgents = historyAgents;
      }

      const touched = await usage.scan(scanOpts);
      let persistedInWorker = false;
      if (stateDb?.isOpen?.() && usage.dirty) {
        persistedInWorker = saveUsageCacheSqlite(usage, stateDb);
      }

      const delta = computeScanDelta(usage, sentFileStamps, sentMetaJson);
      parentPort.postMessage({
        id,
        ok: true,
        touched: [...(touched || [])],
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
    }
  });
}
