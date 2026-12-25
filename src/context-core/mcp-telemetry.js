// Pure Node MCP / Hook privacy-safe telemetry logger and append-only external hit ledger.
// Strictly never records raw query/prompt text, note titles, contents, or secrets.
// Never writes plugin `data.json` from external processes.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { agentDeckHomeDir, isTestRuntime, writeAtomicSync } from "../infra/platform.js";
import { realPathSafe } from "./config.js";
import { DEFAULT_INDEX_DIR, vaultHitsFilePath, vaultIndexKey } from "./vault-index.js";

const TELEMETRY_SCHEMA_VERSION = 1;
const MCP_TRACE_FILE_RE = /^mcp-(\d{4}-\d{2}-\d{2})\.jsonl$/;
const DEFAULT_KEEP_DAYS = 14;
const PRUNE_INTERVAL_MS = 6 * 3600 * 1000;
const MAX_HITS_READ_BYTES = 512 * 1024;
const MAX_HITS_FILE_BYTES = 2 * 1024 * 1024;
const DEFAULT_HITS_MAX_LINES = 10000;

function readFileTailUtf8(file, maxBytes = MAX_HITS_READ_BYTES) {
  let fd = -1;
  try {
    const stat = fs.statSync(file);
    if (!stat.size) return "";
    if (stat.size <= maxBytes) return fs.readFileSync(file, "utf8");
    fd = fs.openSync(file, "r");
    const buf = Buffer.alloc(maxBytes);
    const start = stat.size - maxBytes;
    const bytesRead = fs.readSync(fd, buf, 0, maxBytes, start);
    const text = buf.subarray(0, bytesRead).toString("utf8");
    const nl = text.indexOf("\n");
    return nl >= 0 ? text.slice(nl + 1) : "";
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}
let lastPrunedAt = 0;

/** @returns {string} */
function DEFAULT_MCP_TRACE_DIR() {
  return path.join(agentDeckHomeDir(), "traces");
}

function dayStamp(ts = Date.now()) {
  const d = new Date(ts);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function hashQuery8(query) {
  const raw = String(query || "").trim();
  if (!raw) return "";
  return createHash("sha256").update(raw).digest("hex").slice(0, 8);
}

function sanitizeLabel(value, maxLen = 64) {
  return String(value || "").replace(/[\r\n\t]+/g, " ").trim().slice(0, maxLen);
}

function hitsFileForVault(vault, indexDir = "") {
  const realVault = realPathSafe(vault || "");
  if (!realVault) return "";
  const dir = indexDir ? path.resolve(indexDir) : DEFAULT_INDEX_DIR();
  const cacheFile = path.join(dir, `${vaultIndexKey(realVault)}.json`);
  return vaultHitsFilePath(cacheFile);
}

/**
 * Remove `mcp-YYYY-MM-DD.jsonl` files older than `keepDays`.
 * @param {{ traceDir?: string, keepDays?: number, nowMs?: number }} [opts]
 * @returns {number}
 */
export function pruneOldMcpTraces({ traceDir = "", keepDays = DEFAULT_KEEP_DAYS, nowMs = Date.now() } = {}) {
  const dir = traceDir ? path.resolve(traceDir) : DEFAULT_MCP_TRACE_DIR();
  try {
    if (!fs.existsSync(dir)) return 0;
    const cutoff = dayStamp(nowMs - Math.max(1, Number(keepDays) || DEFAULT_KEEP_DAYS) * 86400000);
    let removed = 0;
    for (const file of fs.readdirSync(dir)) {
      const m = MCP_TRACE_FILE_RE.exec(file);
      if (m && m[1] < cutoff) {
        fs.rmSync(path.join(dir, file), { force: true });
        removed++;
      }
    }
    return removed;
  } catch {
    return 0;
  }
}

/**
 * Append a redacted MCP/Hook invocation record (fail-open).
 * Never stores raw `query` / `prompt` text — only `query_chars` and `query_hash8`.
 * @param {Record<string, any>} event
 * @param {{ traceDir?: string, nowMs?: number, enabled?: boolean }} [opts]
 * @returns {boolean}
 */
export function recordMcpCall(event = {}, { traceDir = "", nowMs = Date.now(), enabled = undefined } = {}) {
  const shouldWrite = enabled !== undefined ? Boolean(enabled) : (Boolean(traceDir) || !isTestRuntime());
  if (!shouldWrite) return false;
  const dir = traceDir ? path.resolve(traceDir) : DEFAULT_MCP_TRACE_DIR();
  const rawQuery = typeof event.query === "string" ? event.query : "";
  const hitIds = [...new Set((Array.isArray(event.hitIds || event.hit_ids) ? (event.hitIds || event.hit_ids) : []).map((id) => sanitizeLabel(id, 64)).filter(Boolean))].slice(0, 32);
  const resultCount = Math.max(0, Number(event.resultCount ?? event.result_count) || 0);
  const queryChars = event.queryChars !== undefined || event.query_chars !== undefined
    ? Math.max(0, Number(event.queryChars ?? event.query_chars) || 0)
    : rawQuery.length;
  const queryHash8 = event.queryHash8 || event.query_hash8
    ? sanitizeLabel(event.queryHash8 || event.query_hash8, 16)
    : hashQuery8(rawQuery);
  const rawTaskId = String(event.taskId || event.task_id || "").trim();
  const safeTaskId = rawTaskId
    ? (/^[a-f0-9]{8}$/i.test(rawTaskId) ? rawTaskId.toLowerCase() : hashQuery8(rawTaskId))
    : "";
  const payload = {
    v: TELEMETRY_SCHEMA_VERSION,
    ts: new Date(nowMs).toISOString(),
    source: sanitizeLabel(event.source || "mcp", 16) || "mcp",
    client: sanitizeLabel(event.client || "", 48),
    tool: sanitizeLabel(event.tool || "", 48),
    mode: sanitizeLabel(event.mode || "", 32),
    scope: sanitizeLabel(event.scope || "all", 16) || "all",
    project: sanitizeLabel(event.project || "", 64),
    task_id: safeTaskId,
    query_chars: queryChars,
    query_hash8: queryHash8,
    zero_hit: Boolean(event.zeroHit ?? event.zero_hit),
    result_count: resultCount,
    hit_ids: hitIds,
    output_chars: Math.max(0, Number(event.outputChars ?? event.output_chars) || 0),
    truncated: Boolean(event.truncated),
    latency_ms: Math.max(0, Math.round(Number(event.latencyMs ?? event.latency_ms) || 0)),
    error_code: sanitizeLabel(event.errorCode || event.error_code || "", 40),
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `mcp-${dayStamp(nowMs)}.jsonl`);
    fs.appendFileSync(file, JSON.stringify(payload) + "\n", "utf8");
    if (nowMs - lastPrunedAt > PRUNE_INTERVAL_MS) {
      lastPrunedAt = nowMs;
      pruneOldMcpTraces({ traceDir: dir, keepDays: DEFAULT_KEEP_DAYS, nowMs });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Append external memory hits to `~/.agent-deck/index/<vaultHash>.hits.jsonl` (fail-open).
 * @param {string} vault
 * @param {string[]} ids
 * @param {{ indexDir?: string, source?: string, tool?: string, nowMs?: number, enabled?: boolean }} [opts]
 * @returns {boolean}
 */
export function recordExternalHits(vault, ids = [], { indexDir = "", source = "mcp", tool = "", nowMs = Date.now(), enabled = undefined } = {}) {
  const shouldWrite = enabled !== undefined ? Boolean(enabled) : (Boolean(indexDir) || !isTestRuntime());
  if (!shouldWrite || !vault) return false;
  const cleanIds = [...new Set((Array.isArray(ids) ? ids : []).map((id) => sanitizeLabel(id, 64)).filter(Boolean))].slice(0, 64);
  if (!cleanIds.length) return false;
  const file = hitsFileForVault(vault, indexDir);
  if (!file) return false;
  const line = JSON.stringify({
    ts: new Date(nowMs).toISOString(),
    source: sanitizeLabel(source || "mcp", 16) || "mcp",
    tool: sanitizeLabel(tool || "", 48),
    ids: cleanIds,
  });
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, line + "\n", "utf8");
    try {
      const size = fs.statSync(file).size;
      if (size > MAX_HITS_FILE_BYTES) {
        const tailLines = readFileTailUtf8(file, MAX_HITS_READ_BYTES).split(/\r?\n/).filter(Boolean);
        const kept = tailLines.length > DEFAULT_HITS_MAX_LINES ? tailLines.slice(-DEFAULT_HITS_MAX_LINES) : tailLines;
        writeAtomicSync(file, kept.length ? kept.join("\n") + "\n" : "");
      }
    } catch { /* fail-open compaction */ }
    return true;
  } catch {
    return false;
  }
}

/**
 * Read aggregated external hit counts from the bounded tail of `<vaultHash>.hits.jsonl`.
 * @param {string} vault
 * @param {{ indexDir?: string, maxLines?: number, maxBytes?: number }} [opts]
 * @returns {Record<string, { count: number, lastAt: string }>}
 */
export function readExternalHitStats(vault, { indexDir = "", maxLines = DEFAULT_HITS_MAX_LINES, maxBytes = MAX_HITS_READ_BYTES } = {}) {
  /** @type {Record<string, { count: number, lastAt: string }>} */
  const stats = {};
  if (!vault) return stats;
  const file = hitsFileForVault(vault, indexDir);
  if (!file || !fs.existsSync(file)) return stats;
  try {
    const raw = readFileTailUtf8(file, maxBytes);
    const lines = raw.split(/\r?\n/).filter(Boolean);
    const slice = lines.length > maxLines ? lines.slice(-maxLines) : lines;
    for (const line of slice) {
      let row;
      try { row = JSON.parse(line); } catch { continue; }
      if (!row || !Array.isArray(row.ids)) continue;
      const day = typeof row.ts === "string" && /^\d{4}-\d{2}-\d{2}/.test(row.ts) ? row.ts.slice(0, 10) : "";
      for (const rawId of row.ids) {
        const id = sanitizeLabel(rawId, 64);
        if (!id) continue;
        const prev = stats[id] || { count: 0, lastAt: "" };
        stats[id] = {
          count: prev.count + 1,
          lastAt: day && (!prev.lastAt || day > prev.lastAt) ? day : prev.lastAt,
        };
      }
    }
  } catch {
    return stats;
  }
  return stats;
}

/**
 * Pure merge of plugin `dream.hitStats` and external hit ledger stats without mutating inputs.
 * @param {Record<string, { count?: number, lastAt?: string }> | null | undefined} baseStats
 * @param {Record<string, { count?: number, lastAt?: string }> | null | undefined} externalStats
 * @returns {Record<string, { count: number, lastAt: string }>}
 */
export function mergeHitStats(baseStats = null, externalStats = null) {
  /** @type {Record<string, { count: number, lastAt: string }>} */
  const out = {};
  const add = (src) => {
    if (!src || typeof src !== "object") return;
    for (const [id, rec] of Object.entries(src)) {
      if (!id || !rec || typeof rec !== "object") continue;
      const count = Math.max(0, Number(rec.count) || 0);
      const lastAt = typeof rec.lastAt === "string" ? rec.lastAt : "";
      if (!out[id]) {
        out[id] = { count, lastAt };
      } else {
        out[id] = {
          count: out[id].count + count,
          lastAt: lastAt && (!out[id].lastAt || lastAt > out[id].lastAt) ? lastAt : out[id].lastAt,
        };
      }
    }
  };
  add(baseStats);
  add(externalStats);
  return out;
}

/**
 * Summarize recent `mcp-YYYY-MM-DD.jsonl` records for CLI diagnostics and settings UI.
 * @param {{ traceDir?: string, days?: number, nowMs?: number }} [opts]
 */
export function summarizeMcpTelemetry({ traceDir = "", days = 7, nowMs = Date.now() } = {}) {
  const dir = traceDir ? path.resolve(traceDir) : DEFAULT_MCP_TRACE_DIR();
  const cutoff = dayStamp(nowMs - Math.max(0, (Number(days) || 7) - 1) * 86400000);
  let totalCalls = 0;
  let zeroHitCount = 0;
  let totalOutputChars = 0;
  /** @type {Record<string, number>} */
  const byTool = {};
  /** @type {Record<string, number>} */
  const byClient = {};
  /** @type {Record<string, number>} */
  const hitCounts = {};
  /** @type {Record<string, number>} */
  const errorCounts = {};

  try {
    if (fs.existsSync(dir)) {
      const files = fs.readdirSync(dir)
        .filter((f) => {
          const m = MCP_TRACE_FILE_RE.exec(f);
          return Boolean(m && m[1] >= cutoff);
        })
        .sort();
      for (const file of files) {
        let raw = "";
        try { raw = fs.readFileSync(path.join(dir, file), "utf8"); } catch { continue; }
        for (const line of raw.split(/\r?\n/)) {
          if (!line.trim()) continue;
          let row;
          try { row = JSON.parse(line); } catch { continue; }
          if (!row || typeof row !== "object") continue;
          totalCalls++;
          if (row.zero_hit) zeroHitCount++;
          totalOutputChars += Math.max(0, Number(row.output_chars) || 0);
          const tool = String(row.tool || "unknown");
          byTool[tool] = (byTool[tool] || 0) + 1;
          const client = String(row.client || "unknown");
          byClient[client] = (byClient[client] || 0) + 1;
          if (row.error_code) {
            const code = String(row.error_code);
            errorCounts[code] = (errorCounts[code] || 0) + 1;
          }
          if (Array.isArray(row.hit_ids)) {
            for (const id of row.hit_ids) {
              const clean = sanitizeLabel(id, 64);
              if (clean) hitCounts[clean] = (hitCounts[clean] || 0) + 1;
            }
          }
        }
      }
    }
  } catch { /* fail-open summary */ }

  const topHitIds = Object.entries(hitCounts)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 8)
    .map(([id, count]) => ({ id, count }));

  return {
    days: Math.max(1, Number(days) || 7),
    totalCalls,
    zeroHitCount,
    zeroHitRate: totalCalls > 0 ? Number((zeroHitCount / totalCalls).toFixed(4)) : 0,
    avgOutputChars: totalCalls > 0 ? Math.round(totalOutputChars / totalCalls) : 0,
    byTool,
    byClient,
    topHitIds,
    errorCounts,
  };
}
