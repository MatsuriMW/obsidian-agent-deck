// Agent Deck — persisted daily usage store (`usage.json`).

import fs from "fs";
import { randomUUID } from "crypto";
import { dayKey, dayKeyToday } from "./constants.js";
import { renameWithRetrySync, writeAtomicSync } from "./platform.js";

const fsp = fs.promises;
const temporaryFile = (file) => `${file}.${randomUUID()}.tmp`;

// Bump when the shape of summary() changes (labels, buckets, fields). The stored
// day summaries are then recomputed from the parse cache instead of staying on
// the old shape until each day happens to be touched again.
export const SUMMARY_VERSION = 4;

export class UsageStore {
  constructor(plugin, cfg = {}) {
    this.plugin = plugin;
    this.cfg = cfg;
    this.days = {};
    this.dirty = false;
    this.saveTimer = null;
  }

  async load(file) {
    this.file = file;
    try {
      const raw = await fsp.readFile(file, "utf8");
      const d = JSON.parse(raw);
      this.days = d.days || {};
      this.imported = d.imported || {};
      this.summary = d.summary || 0;
    } catch { this.days = {}; }
  }

  merge(touched, usage, { pruneDays = null } = {}) {
    let changed = false;
    const clearSet = pruneDays || usage?.lastClearedDays || null;
    for (const key of touched) {
      const s = usage.summary(key);
      if (s) {
        if (JSON.stringify(s) !== JSON.stringify(this.days[key])) { this.days[key] = s; changed = true; }
      } else if (
        this.days[key]
        // Clear stale totals when explicitly invalidated by a remote cache reset (preserving non-reset history & imports).
        && (key >= dayKeyToday(this.cfg) || (clearSet?.has?.(key) && !this.days[key]?.imported))
      ) {
        delete this.days[key]; changed = true;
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
      if (JSON.stringify(s) !== JSON.stringify(this.days[key])) { this.days[key] = s; changed = true; }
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
    return JSON.stringify({ version: 1, summary: this.summary, days: this.days, imported: this.imported || {}, savedAt: Date.now() });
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
    for (const k of Object.keys(this.days)) if (k < cutoff) { delete this.days[k]; gone = true; }
    if (gone) this.queueSave();
  }
}
