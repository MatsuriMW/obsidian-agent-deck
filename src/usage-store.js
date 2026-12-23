// Agent Deck — persisted daily usage store (`usage.json`).

import fs from "fs";
import { dayKey, dayKeyToday } from "./constants.js";
import { vaultConfigDir } from "./host/host-bridge.js";
import { renameWithRetrySync, temporaryFile, writeAtomicSync } from "./infra/platform.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

const fsp = fs.promises;

// Bump when the shape of summary() changes (labels, buckets, fields). The stored
// day summaries are then recomputed from the parse cache instead of staying on
// the old shape until each day happens to be touched again.
export const SUMMARY_VERSION = 6;

export class UsageStore {
  constructor(plugin, cfg = {}) {
    this.plugin = plugin;
    this.cfg = cfg;
    this.days = {};
    this._dayJson = new Map();
    this.cutoff = undefined;
    this.dirty = false;
    this.saveTimer = null;
  }

  _dayString(key) {
    const val = this.days?.[key];
    if (val === undefined) {
      this._dayJson.delete(key);
      return "";
    }
    const cached = this._dayJson.get(key);
    if (cached && cached.ref === val) return cached.json;
    return JSON.stringify(val);
  }

  async load(file) {
    this.file = file;
    this._dayJson.clear();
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
      const d = JSON.parse(raw);
      this.days = d.days || {};
      this.imported = d.imported || {};
      this.summary = d.summary || 0;
      this.cutoff = Number.isFinite(d.cutoff) ? d.cutoff : undefined;
      const today = dayKeyToday(this.cfg);
      for (const [k, v] of Object.entries(this.days)) {
        if (k < today && v !== undefined) this._dayJson.set(k, { ref: v, json: JSON.stringify(v) });
      }
    } catch { this.days = {}; }
  }

  merge(touched, usage, { pruneDays = null } = {}) {
    let changed = false;
    const clearSet = pruneDays || usage?.lastClearedDays || null;
    for (const key of touched) {
      const s = usage.summary(key);
      if (s) {
        const nextJson = JSON.stringify(s);
        const prevJson = this.days[key] !== undefined ? this._dayString(key) : "";
        if (nextJson !== prevJson) {
          this.days[key] = s;
          this._dayJson.set(key, { ref: s, json: nextJson });
          changed = true;
        }
      } else if (
        this.days[key]
        // Clear stale totals when explicitly invalidated by a remote cache reset (preserving non-reset history & imports).
        && (key >= dayKeyToday(this.cfg) || (clearSet?.has?.(key) && !this.days[key]?.imported))
      ) {
        delete this.days[key];
        this._dayJson.delete(key);
        changed = true;
      }
    }
    if (changed) this.queueSave();
    return changed;
  }

  // Recompute every day the parse cache still knows about when SUMMARY_VERSION moves.
  rebuild(usage) {
    const keys = new Set();
    for (const fc of usage.files.values()) for (const key of fc.days.keys()) keys.add(key);
    let changed = false;
    for (const key of keys) {
      const s = usage.summary(key);
      if (!s) continue;
      const nextJson = JSON.stringify(s);
      const prevJson = this.days[key] !== undefined ? this._dayString(key) : "";
      if (nextJson !== prevJson) {
        this.days[key] = s;
        this._dayJson.set(key, { ref: s, json: nextJson });
        changed = true;
      }
    }
    this.summary = SUMMARY_VERSION;
    this.queueSave();
    return changed;
  }

  queueSave() {
    this.dirty = true;
    clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => this.save().catch(() => {}), 800);
  }

  snapshotJSON() {
    const entries = [];
    for (const [k, v] of Object.entries(this.days || {})) {
      if (v === undefined) continue;
      entries.push(`${JSON.stringify(k)}:${this._dayString(k)}`);
    }
    const summaryPart = this.summary !== undefined ? `"summary":${JSON.stringify(this.summary)},` : "";
    const cutoffPart = Number.isFinite(this.cutoff) ? `"cutoff":${JSON.stringify(this.cutoff)},` : "";
    return `{"version":1,${summaryPart}${cutoffPart}"days":{${entries.join(",")}},"imported":${JSON.stringify(this.imported || {})},"savedAt":${Date.now()}}`;
  }

  save() {
    if (this.plugin?.isLocalTrackingEnabled?.() === false) return Promise.resolve();
    const epoch = this._saveEpoch || 0;
    const write = async () => {
      if (!this.file || epoch !== (this._saveEpoch || 0) || this.plugin?.isLocalTrackingEnabled?.() === false) return;
      let tmp;
      try {
        const payload = this.snapshotJSON();
        this.dirty = false;
        tmp = temporaryFile(this.file);
        await fsp.writeFile(tmp, payload, "utf8");
        if (epoch === (this._saveEpoch || 0) && this.plugin?.isLocalTrackingEnabled?.() !== false) renameWithRetrySync(tmp, this.file);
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
    try {
      writeAtomicSync(this.file, this.snapshotJSON());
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
    for (const k of Object.keys(this.days)) if (k < cutoff) { delete this.days[k]; this._dayJson.delete(k); gone = true; }
    if (gone) this.queueSave();
  }
}
