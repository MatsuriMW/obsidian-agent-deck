import fs from "node:fs";
import path from "node:path";

import { DEFAULT_ROOT } from "./git-and-paths.mjs";

const ANSI_ESC = String.fromCharCode(27);
const ANSI_BEL = String.fromCharCode(7);
const ANSI_OSC_RE = new RegExp(`${ANSI_ESC}\\]8;;.*?(?:${ANSI_ESC}\\\\|${ANSI_BEL})`, "g");
const ANSI_CSI_RE = new RegExp(`${ANSI_ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const NODE_WRAPPER_RE = /^(?:npm error\s+(?:Lifecycle script|code|path|command|errno|A complete log)|npm ERR!|ELIFECYCLE\b|Node\.js v\d)/i;

const MAIN_MAX_BYTES = Math.floor(4.2 * 1024 * 1024);
const MAIN_WARN_REMAINING_BYTES = 300 * 1024;
const CSS_MAX_BYTES = 512 * 1024;
const CSS_WARN_REMAINING_BYTES = 64 * 1024;

export function readArtifactBudget(root = DEFAULT_ROOT) {
  const specs = [
    { file: "main.js", maxBytes: MAIN_MAX_BYTES, warnRemainingBytes: MAIN_WARN_REMAINING_BYTES },
    { file: "styles.css", maxBytes: CSS_MAX_BYTES, warnRemainingBytes: CSS_WARN_REMAINING_BYTES },
  ];

  const artifacts = specs.map(({ file, maxBytes, warnRemainingBytes }) => {
    const abs = path.join(root, file);
    if (!fs.existsSync(abs)) {
      return {
        file,
        exists: false,
        bytes: 0,
        maxBytes,
        remainingBytes: maxBytes,
        pct: 0,
        warn: false,
      };
    }
    const bytes = fs.statSync(abs).size;
    const remainingBytes = maxBytes - bytes;
    const pct = Number(((bytes / maxBytes) * 100).toFixed(1));
    const warn = remainingBytes < warnRemainingBytes;
    return { file, exists: true, bytes, maxBytes, remainingBytes, pct, warn };
  });

  return {
    artifacts,
    hasBudgetWarning: artifacts.some((a) => a.warn),
  };
}

export function parseEvalMetrics(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    if (!parsed || typeof parsed !== "object") return null;
    return {
      ok: Boolean(parsed.ok),
      memoryCases: parsed.memory?.cases ?? null,
      memoryRecall: parsed.memory?.recall ?? null,
      memoryPrecision: parsed.memory?.precision ?? null,
      memoryPrivacyLeaks: parsed.memory?.privacyLeaks ?? null,
      harnessPassed: parsed.harness?.passed ?? null,
      harnessTotal: parsed.harness?.total ?? null,
      scaleP50Ms: parsed.scale?.p50Ms ?? null,
      scaleP95Ms: parsed.scale?.p95Ms ?? null,
      scaleRecall: parsed.scale?.recall ?? null,
      evidencePassed: parsed.evidence?.passed ?? null,
      evidenceTotal: parsed.evidence?.total ?? null,
      orthogonalPassed: parsed.orthogonal?.passed ?? null,
      orthogonalTotal: parsed.orthogonal?.total ?? null,
      mcpV2Ok: parsed.mcpV2 ? Boolean(parsed.mcpV2.ok) : null,
      mcpV2TokenSavings: parsed.mcpV2?.tokenSavingsRatio ?? null,
    };
  } catch {
    return null;
  }
}

export function parseBenchMetrics(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && parsed.stages && parsed.checklist) {
        const s = parsed.stages;
        return {
          allPassed: Boolean(parsed.checklist.ok) && Number(parsed.errors) === 0,
          privacyLeaks: parsed.workEquivalence?.privacyLeaks ?? null,
          ingestClaudeLineMs: s.ingestClaudeLine?.stats?.median ?? null,
          ingestCodexLineMs: s.ingestCodexLine?.stats?.median ?? null,
          syncFtsColdMs: s.syncFtsCold?.stats?.median ?? null,
          searchFtsIndexMs: s.searchFtsIndex?.stats?.median ?? null,
          contextBriefColdMs: s.contextBriefCold?.stats?.median ?? null,
          contextBriefHotMs: s.contextBriefHot?.stats?.median ?? null,
          loadMemoriesCacheHitMs: s.loadMemoriesCacheHit?.stats?.median ?? null,
        };
      }
    } catch {
      // Fall through to human-readable output parsing.
    }
  }
  const medianOf = (stage) => {
    const m = new RegExp(`^\\s*${stage}\\s+median=\\s*([0-9.]+)ms`, "m").exec(raw);
    return m ? Number(m[1]) : null;
  };
  const ingestClaudeLineMs = medianOf("ingestClaudeLine");
  const ingestCodexLineMs = medianOf("ingestCodexLine");
  const syncFtsColdMs = medianOf("syncFtsCold");
  const searchFtsIndexMs = medianOf("searchFtsIndex");
  const contextBriefColdMs = medianOf("contextBriefCold");
  const contextBriefHotMs = medianOf("contextBriefHot");
  const loadMemoriesCacheHitMs = medianOf("loadMemoriesCacheHit");
  const leakMatch = /\bprivacyLeaks=(\d+)/.exec(raw);
  const privacyLeaks = leakMatch ? Number(leakMatch[1]) : null;
  const checklistMatches = [...raw.matchAll(/^\s*\[(PASS|FAIL)\]\s+Q\d+_/gm)];
  const allPassed = checklistMatches.length === 7 && checklistMatches.every((m) => m[1] === "PASS");
  if (
    ingestClaudeLineMs === null
    && ingestCodexLineMs === null
    && syncFtsColdMs === null
    && searchFtsIndexMs === null
  ) {
    return null;
  }
  return {
    allPassed,
    privacyLeaks,
    ingestClaudeLineMs,
    ingestCodexLineMs,
    syncFtsColdMs,
    searchFtsIndexMs,
    contextBriefColdMs,
    contextBriefHotMs,
    loadMemoriesCacheHitMs,
  };
}

export function stripAnsi(text) {
  return String(text || "").replace(ANSI_OSC_RE, "").replace(ANSI_CSI_RE, "");
}

export function evaluateHostSmokeErrors(output) {
  const cleaned = stripAnsi(output).trim();
  if (!cleaned || /^No errors captured\.?$/i.test(cleaned)) {
    return { ok: true, errors: [] };
  }
  const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return { ok: false, errors: lines.slice(0, 5) };
}

export function extractTopErrors(text, limit = 5) {
  const cleanedLines = stripAnsi(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const highSignal = [];
  const fallback = [];
  const seen = new Set();

  const push = (bucket, line) => {
    const snippet = line.slice(0, 240);
    if (!seen.has(snippet)) {
      seen.add(snippet);
      bucket.push(snippet);
    }
  };

  for (const line of cleanedLines) {
    if (NODE_WRAPPER_RE.test(line)) continue;
    if (/^(?:✗|✖|×)\s*failing tests:?$/i.test(line)) continue;
    if (
      /^(?:✗|✖|×|not ok\b|test at .+:\d+(?::\d+)?$|AssertionError\b|SyntaxError\b|TypeError\b|ReferenceError\b|error\[E\d+\])/i.test(line)
      || /\berror TS\d+:/i.test(line)
      || /\S+:\d+(?::\d+)?:\s*error:\s+/i.test(line)
    ) {
      push(highSignal, line);
      continue;
    }
    if (/^(?:error\b|err\b|fail\b|failed\b)/i.test(line) || /error:|failed|✗|✖|assertionerror/i.test(line)) {
      push(fallback, line);
    }
  }

  const results = [...highSignal, ...fallback].slice(0, limit);
  if (results.length === 0 && cleanedLines.length > 0) {
    return [cleanedLines[cleanedLines.length - 1].slice(0, 240)];
  }
  return results;
}

export function pruneOldVerifyDirs(baseDir, keep = 10, prefix = "agent-deck-verify-") {
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const full = path.join(baseDir, entry.name);
    try {
      const mtimeNs = fs.statSync(full, { bigint: true }).mtimeNs;
      candidates.push({ full, mtimeNs });
    } catch {
      continue;
    }
  }
  candidates.sort((a, b) => (b.mtimeNs > a.mtimeNs ? 1 : b.mtimeNs < a.mtimeNs ? -1 : 0));
  let removed = 0;
  for (const item of candidates.slice(Math.max(keep, 0))) {
    try {
      fs.rmSync(item.full, { recursive: true, force: true });
      removed += 1;
    } catch {
      continue;
    }
  }
  return removed;
}
