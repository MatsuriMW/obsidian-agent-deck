export function round2(n) {
  return Number(Number(n).toFixed(2));
}

function sortedNumeric(values) {
  if (!Array.isArray(values) || values.length === 0) return [];
  const nums = values.map(Number);
  for (const n of nums) {
    if (!Number.isFinite(n)) throw new RangeError(`Expected finite number sample, got ${String(n)}`);
  }
  return nums.sort((a, b) => a - b);
}

/** Linear-interpolated quantile (Hyndman & Fan type 7) on a pre-sorted array. */
export function quantile(sorted, q) {
  if (!Array.isArray(sorted) || sorted.length === 0) return 0;
  if (q <= 0) return sorted[0];
  if (q >= 1) return sorted[sorted.length - 1];
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  if (lo === hi) return sorted[lo];
  const weight = pos - lo;
  return sorted[lo] * (1 - weight) + sorted[hi] * weight;
}

export function median(values) {
  return quantile(sortedNumeric(values), 0.5);
}

export function p95(values) {
  return quantile(sortedNumeric(values), 0.95);
}

export function iqr(values) {
  const sorted = sortedNumeric(values);
  if (sorted.length === 0) return 0;
  return quantile(sorted, 0.75) - quantile(sorted, 0.25);
}

export function summarizeSamples(values) {
  const sorted = sortedNumeric(values);
  if (sorted.length === 0) {
    return { count: 0, min: 0, max: 0, median: 0, p95: 0, iqr: 0 };
  }
  return {
    count: sorted.length,
    min: round2(sorted[0]),
    max: round2(sorted[sorted.length - 1]),
    median: round2(quantile(sorted, 0.5)),
    p95: round2(quantile(sorted, 0.95)),
    iqr: round2(quantile(sorted, 0.75) - quantile(sorted, 0.25)),
  };
}

export function parseCliArgs(argv = []) {
  let runs = 5;
  let warmup = 1;
  let json = false;
  for (const arg of argv) {
    if (arg.startsWith("--runs=")) {
      const raw = arg.slice("--runs=".length);
      const n = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : NaN;
      if (!Number.isInteger(n) || n < 1 || n > 100) {
        throw new Error(`Invalid --runs value: ${arg} (expected integer 1..100)`);
      }
      runs = n;
    } else if (arg.startsWith("--warmup=")) {
      const raw = arg.slice("--warmup=".length);
      const w = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : NaN;
      if (!Number.isInteger(w) || w < 0 || w > 20) {
        throw new Error(`Invalid --warmup value: ${arg} (expected integer 0..20)`);
      }
      warmup = w;
    } else if (arg === "--json") {
      json = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return { runs, warmup, json };
}

/**
 * Evaluate Brendan Gregg's 7 benchmarking questions against a completed benchmark report.
 */
export function evaluateChecklist(report) {
  const stages = report?.stages || {};
  const stageNames = Object.keys(stages);
  const work = report?.workEquivalence || {};
  const env = report?.environment || {};
  const isolation = report?.isolation || {};

  const nonZeroWork =
    Number(work.claudeSessions) > 0 &&
    Number(work.claudeTokens) > 0 &&
    Number(work.codexSessions) > 0 &&
    Number(work.codexTokens) > 0 &&
    Number(work.ftsColdSynced) > 0 &&
    Number(work.ftsHotSynced) > 0 &&
    Number(work.ftsHits) > 0 &&
    Number(work.memoryRecalled) > 0;

  const coldHotSeparated =
    Boolean(stages.syncFtsCold && stages.syncFtsHot) &&
    Number(work.ftsHotSynced) < Number(work.ftsColdSynced);

  const items = [
    {
      id: "Q1_why_not_zero",
      question: "Why is it not zero? (non-trivial real work)",
      ok: Boolean(nonZeroWork && work.privacyLeaks === 0),
      detail: nonZeroWork
        ? `sessions=${work.claudeSessions}+${work.codexSessions}, ftsHits=${work.ftsHits}, memRecalled=${work.memoryRecalled}, privacyLeaks=${work.privacyLeaks}`
        : "one or more workload counters were zero",
    },
    {
      id: "Q2_did_it_break",
      question: "Did it break or return silent errors?",
      ok: Number(report?.errors) === 0 && work.consistent === true,
      detail: `errors=${report?.errors ?? -1}, workEquivalent=${Boolean(work.consistent)}`,
    },
    {
      id: "Q3_stability",
      question: "Are results separated from warmup with spread reported?",
      ok: Number(report?.config?.warmup) >= 0 && Number(report?.config?.runs) >= 1 && stageNames.length === 9 &&
        stageNames.every((k) => {
          const s = stages[k]?.stats;
          return s && s.count === report.config.runs && Number.isFinite(s.median) && Number.isFinite(s.p95) && Number.isFinite(s.iqr);
        }),
      detail: `runs=${report?.config?.runs}, warmup=${report?.config?.warmup}, stages=${stageNames.length}`,
    },
    {
      id: "Q4_interference",
      question: "Is cache/state isolated across runs via independent temp copies?",
      ok: Boolean(isolation.isolatedTempDirs && isolation.freshDbPerColdRun && isolation.copiedDbPerHotRun),
      detail: `isolatedTempDirs=${Boolean(isolation.isolatedTempDirs)}, freshCold=${Boolean(isolation.freshDbPerColdRun)}, copiedHot=${Boolean(isolation.copiedDbPerHotRun)}`,
    },
    {
      id: "Q5_right_work",
      question: "Is cold build explicitly distinguished from incremental hot sync?",
      ok: coldHotSeparated,
      detail: `coldSynced=${work.ftsColdSynced}, hotSynced=${work.ftsHotSynced}`,
    },
    {
      id: "Q6_limits_and_bottlenecks",
      question: "Are throughput metrics and runtime limits recorded?",
      ok: Boolean(env.node && env.platform && env.arch && env.sqliteAvailable) &&
        stageNames.every((k) => Number.isFinite(stages[k]?.unitsPerSec) && stages[k].unitsPerSec > 0),
      detail: `node=${env.node}, platform=${env.platform}/${env.arch}, sqlite=${Boolean(env.sqliteAvailable)}`,
    },
    {
      id: "Q7_scale_caveat",
      question: "Are synthetic-corpus and single-platform caveats disclosed?",
      ok: Array.isArray(report?.caveats) && report.caveats.length >= 2,
      detail: `${report?.caveats?.length || 0} caveat(s) recorded`,
    },
  ];

  return { ok: items.every((item) => item.ok), items };
}

export function printHuman(report) {
  console.log(`JSONL & Search Benchmark (runs=${report.config.runs}, warmup=${report.config.warmup}, ${report.environment.platform}/${report.environment.arch}, node ${report.environment.node})`);
  console.log("------------------------------------------------------------------------");
  for (const [name, info] of Object.entries(report.stages)) {
    const s = info.stats;
    console.log(
      `${name.padEnd(26)} median=${String(s.median).padStart(7)}ms  p95=${String(s.p95).padStart(7)}ms  iqr=${String(s.iqr).padStart(6)}ms  ${info.unitsPerSec} ${info.unit}/s (${info.units})`,
    );
  }
  console.log("------------------------------------------------------------------------");
  const w = report.workEquivalence;
  console.log(`Work Equivalence: claude=${w.claudeSessions}s/${w.claudeTokens}tok/${w.claudePrompts}p  codex=${w.codexSessions}s/${w.codexTokens}tok/${w.codexPrompts}p  ftsCold=${w.ftsColdSynced}  ftsHot=${w.ftsHotSynced}  ftsHits=${w.ftsHits}  memRecalled=${w.memoryRecalled}  privacyLeaks=${w.privacyLeaks}`);
  console.log("Brendan Gregg 7-Question Checklist:");
  for (const item of report.checklist.items) {
    console.log(`  [${item.ok ? "PASS" : "FAIL"}] ${item.id}: ${item.detail}`);
  }
  for (const c of report.caveats) console.log(`  Caveat: ${c}`);
}
