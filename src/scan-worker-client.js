// Main-thread client for the off-main-thread `src/scan-worker.js` scanner.
// Materializes the gzipped worker bundle under `~/.agent-deck/` and applies
// incremental deltas back into `AgentUsage` without blocking Electron UI.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync } from "node:zlib";
import embeddedPayload from "./scan-worker-payload.js";
import { agentDeckHomeDir, rmWithRetrySync, writeAtomicSync } from "./platform.js";
import { unpackFile } from "./usage-cache.js";

const AUX_DELTA_KEYS = [
  "clientTitles",
  "customTitles",
  "archived",
  "archivedClaude",
  "subagentSids",
  "sideQuestionSids",
  "cursorParents",
  "titles",
  "claudeLogActivity",
  "remoteHostStatus",
  "clientProjects",
  "delegatedOwners",
  "subs",
];

/** Return true when a worker scan delta carries any file, meta, or auxiliary collection updates. */
export function hasScanDeltaChanges(delta) {
  if (!delta || typeof delta !== "object") return false;
  if (
    delta.upsertedFiles?.length
    || delta.deletedFiles?.length
    || delta.upsertedMeta?.length
    || delta.deletedMeta?.length
  ) {
    return true;
  }
  return AUX_DELTA_KEYS.some((key) => Object.hasOwn(delta, key));
}

/** Apply an incremental worker scan delta onto an in-memory `AgentUsage` instance. */
export function applyScanDelta(usage, delta, { fileStamps = null, metaStamps = null } = {}) {
  if (!usage || !delta || typeof delta !== "object") return false;
  for (const p of delta.deletedFiles || []) {
    usage.files.delete(p);
    usage._sqliteFileStamps?.delete?.(p);
  }
  for (const packed of delta.upsertedFiles || []) {
    if (!packed?.p) continue;
    usage.files.set(packed.p, unpackFile(packed));
  }
  if (usage._sqliteFileStamps instanceof Map && Array.isArray(fileStamps)) {
    for (const [p, digest] of fileStamps) {
      if (p) usage._sqliteFileStamps.set(p, digest);
    }
  }
  for (const sid of delta.deletedMeta || []) {
    usage.meta.delete(sid);
    usage._sqliteMetaJson?.delete?.(sid);
  }
  for (const [sid, meta] of delta.upsertedMeta || []) {
    if (sid && meta) usage.meta.set(sid, meta);
  }
  if (usage._sqliteMetaJson instanceof Map && Array.isArray(metaStamps)) {
    for (const [sid, digest] of metaStamps) {
      if (sid) usage._sqliteMetaJson.set(sid, digest);
    }
  }
  if (Object.hasOwn(delta, "clientTitles")) usage.clientTitles = new Set(delta.clientTitles || []);
  if (Object.hasOwn(delta, "customTitles")) usage.customTitles = new Set(delta.customTitles || []);
  if (Object.hasOwn(delta, "archived")) usage.archived = new Set(delta.archived || []);
  if (Object.hasOwn(delta, "archivedClaude")) usage.archivedClaude = new Set(delta.archivedClaude || []);
  if (Object.hasOwn(delta, "subagentSids")) usage.subagentSids = new Set(delta.subagentSids || []);
  if (Object.hasOwn(delta, "sideQuestionSids")) usage.sideQuestionSids = new Set(delta.sideQuestionSids || []);
  if (Object.hasOwn(delta, "cursorParents")) usage.cursorParents = new Map(delta.cursorParents || []);
  if (Object.hasOwn(delta, "titles")) usage.titles = new Map(delta.titles || []);
  if (Object.hasOwn(delta, "claudeLogActivity")) usage.claudeLogActivity = new Map(delta.claudeLogActivity || []);
  if (Object.hasOwn(delta, "remoteHostStatus")) usage.remoteHostStatus = new Map(delta.remoteHostStatus || []);
  if (Object.hasOwn(delta, "clientProjects")) {
    usage.clientProjects = Array.isArray(delta.clientProjects) ? delta.clientProjects : [];
    usage._clientProjectsLoaded = true;
  }
  if (Object.hasOwn(delta, "delegatedOwners")) {
    usage.delegatedOwners = new Map(
      (delta.delegatedOwners || []).map(([sid, entries]) => [sid, new Map(entries || [])]),
    );
  }
  if (Object.hasOwn(delta, "subs")) {
    usage.subs = new Map(
      (delta.subs || []).map(([sid, entries]) => [
        sid,
        new Map((entries || []).map(([id, rec]) => [id, { ...rec, tok: new Map(rec?.tok || []) }])),
      ]),
    );
  }
  if (usage.pendingReplaySids?.size || delta.upsertedFiles?.some(f => f.pendingReplay)) usage.refreshPendingReplay();
  return hasScanDeltaChanges(delta);
}

/**
 * Materialize the embedded gzipped worker script on disk (atomic & hash-deduped),
 * or return `overridePath` when provided (e.g. in direct Node tests).
 */
export function materializeWorkerScript({
  dir = agentDeckHomeDir(),
  payloadB64 = embeddedPayload,
  overridePath = "",
} = {}) {
  const explicit = String(overridePath || "").trim();
  if (explicit) return fs.existsSync(explicit) ? explicit : "";
  const b64 = String(payloadB64 || "").trim();
  if (!b64) return "";
  try {
    const code = gunzipSync(Buffer.from(b64, "base64"));
    const hash = createHash("sha256").update(code).digest("hex").slice(0, 16);
    const fileName = `scan-worker.${hash}.cjs`;
    const target = path.join(dir, fileName);
    let existsMatch = false;
    try {
      existsMatch = fs.statSync(target).size === code.length;
    } catch { /* missing */ }
    if (!existsMatch) {
      fs.mkdirSync(dir, { recursive: true });
      writeAtomicSync(target, code);
      try {
        for (const name of fs.readdirSync(dir)) {
          if (/^scan-worker\.[a-f0-9]+\.cjs$/.test(name) && name !== fileName) {
            try { rmWithRetrySync(path.join(dir, name), { recursive: false, force: true }); } catch { /* ignore */ }
          }
        }
      } catch { /* ignore */ }
    }
    return target;
  } catch {
    return "";
  }
}

export class ScanWorkerClient {
  constructor({ workerScriptPath = "", payloadB64 = embeddedPayload, homeDir = "", timeoutMs = 90000, idleTimeoutMs = 90_000 } = {}) {
    this.workerScriptPath = workerScriptPath;
    this.payloadB64 = payloadB64;
    this.homeDir = homeDir;
    this.timeoutMs = timeoutMs;
    this.idleTimeoutMs = Number(idleTimeoutMs) > 0 ? Number(idleTimeoutMs) : 0;
    this._worker = null;
    this._nextId = 1;
    this._pending = new Map();
    this._disposed = false;
    this._resolvedScript = "";
    this._unavailable = false;
    this._idleTimer = null;
  }

  get isWarm() {
    return Boolean(this._worker);
  }

  _clearIdleTimer() {
    if (this._idleTimer) {
      clearTimeout(this._idleTimer);
      this._idleTimer = null;
    }
  }

  _armIdleTimer() {
    this._clearIdleTimer();
    if (!this.idleTimeoutMs || this._disposed || this._pending.size > 0 || !this._worker) return;
    this._idleTimer = setTimeout(() => {
      this._idleTimer = null;
      this._recycleIdle();
    }, this.idleTimeoutMs);
    this._idleTimer.unref?.();
  }

  _recycleIdle() {
    if (this._disposed || this._pending.size > 0 || !this._worker) return;
    const w = this._worker;
    this._worker = null;
    try { Promise.resolve(w.terminate?.()).catch(() => {}); } catch { /* ignore */ }
  }

  _rejectAll(err) {
    for (const entry of this._pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(err);
    }
    this._pending.clear();
  }

  async _ensureWorker() {
    if (this._disposed || this._unavailable) return null;
    if (this._worker) return this._worker;
    if (!this._resolvedScript) {
      this._resolvedScript = materializeWorkerScript({
        dir: this.homeDir || agentDeckHomeDir(),
        payloadB64: this.payloadB64,
        overridePath: this.workerScriptPath,
      });
    }
    if (!this._resolvedScript) {
      this._unavailable = true;
      return null;
    }
    let WorkerCtor;
    try {
      ({ Worker: WorkerCtor } = await import("node:worker_threads"));
    } catch {
      this._unavailable = true;
      return null;
    }
    if (!WorkerCtor || this._disposed) return null;

    const worker = new WorkerCtor(this._resolvedScript);
    worker.unref?.();
    worker.on("message", (msg) => {
      const entry = this._pending.get(msg?.id);
      if (!entry) return;
      if (msg.progress) {
        entry.heartbeat?.();
        entry.onProgress?.(msg.progress);
        return;
      }
      this._pending.delete(msg.id);
      clearTimeout(entry.timer);
      if (this._pending.size === 0) this._armIdleTimer();
      if (msg.ok) entry.resolve(msg);
      else entry.reject(new Error(msg.error || "Scan worker error"));
    });
    worker.on("error", (err) => {
      if (this._worker === worker) this._worker = null;
      this._clearIdleTimer();
      this._rejectAll(err);
    });
    worker.on("exit", (code) => {
      if (this._worker === worker) this._worker = null;
      this._clearIdleTimer();
      if (this._pending.size) {
        this._rejectAll(new Error(`Scan worker exited (${code})`));
      }
    });
    this._worker = worker;
    return worker;
  }

  async _request(type, payload, { onProgress } = {}) {
    this._clearIdleTimer();
    const worker = await this._ensureWorker();
    if (!worker) return null;
    const id = this._nextId++;
    return new Promise((resolve, reject) => {
      const expire = () => setTimeout(() => {
        this._pending.delete(id);
        try { worker.terminate?.(); } catch { /* ignore */ }
        if (this._worker === worker) this._worker = null;
        this._clearIdleTimer();
        reject(new Error(`Scan worker ${type} timed out after ${this.timeoutMs}ms`));
      }, this.timeoutMs);
      const entry = { resolve, reject, timer: expire(), onProgress };
      // Progress from a long backfill proves the worker is alive: restart the timeout.
      entry.heartbeat = () => { clearTimeout(entry.timer); entry.timer = expire(); };
      this._pending.set(id, entry);
      try {
        worker.postMessage({ id, type, payload });
      } catch (err) {
        this._pending.delete(id);
        clearTimeout(entry.timer);
        if (this._pending.size === 0) this._armIdleTimer();
        reject(err);
      }
    });
  }

  async scan(payload, { onProgress } = {}) {
    return this._request("scan", payload, { onProgress });
  }

  async reset() {
    if (!this._worker) return null;
    return this._request("reset", {});
  }

  dispose() {
    this._disposed = true;
    this._clearIdleTimer();
    this._rejectAll(new Error("Scan worker disposed"));
    const w = this._worker;
    this._worker = null;
    if (!w?.terminate) return Promise.resolve();
    try {
      return Promise.resolve(w.terminate()).catch(() => {});
    } catch {
      return Promise.resolve();
    }
  }
}
