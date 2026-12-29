#!/usr/bin/env node
// Brendan Gregg's 7-question benchmark for Agent Deck's JSONL ingestors, SQLite FTS5 index, and memory recall.
// Pure statistical and checklist helpers are exported for unit testing without triggering the CLI runner.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { DEFAULTS, deepMerge } from "../src/constants.js";
import { AgentUsage } from "../src/tracking/readers.js";
import { ingestClaudeLine } from "../src/adapters/claude-jsonl.js";
import { ingestCodexLine } from "../src/adapters/codex-jsonl.js";
import { ftsFilePath, loadNodeSqlite, searchFtsIndex, syncFtsIndex } from "../src/context-core/fts-index.js";
import { clearMemoryCache, loadMemories } from "../src/context-core/memory-ops.js";
import { assembleContextBrief } from "../src/context-core/context-assembler.js";
import { isPathExcluded, pickMemoriesFromEntries } from "../src/core/memory-query-core.js";

function round2(n) {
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

function makeUsage(agent) {
  const cfg = deepMerge(DEFAULTS, { dayCutoff: 0, fullHistoryDays: 365 });
  const settings = deepMerge(DEFAULTS, {
    dayCutoff: 0,
    fullHistoryDays: 365,
    agents: { [agent]: true },
    primaryAgents: [agent],
    agentHistory: { [agent]: -1 },
  });
  const usage = new AgentUsage({ cfg, settings, historyAgents: [agent] });
  const ctx = {
    usage,
    projectName: (cwd) => (cwd ? path.basename(cwd) : ""),
    inferWorkspaceRoot: (cwd) => cwd || "",
  };
  return { usage, ctx };
}

function buildClaudeCorpus(baseMs, sessions = 20, turnsPerSession = 25) {
  const lines = [];
  let expectedOut = 0;
  let expectedFresh = 0;
  let expectedCached = 0;
  let expectedPrompts = 0;

  for (let s = 0; s < sessions; s++) {
    const sid = `claude-bench-${s}`;
    const cwd = `/repo/proj-${s % 4}`;
    lines.push(JSON.stringify({ type: "custom-title", sessionId: sid, customTitle: `Claude Bench ${s}` }));
    for (let t = 0; t < turnsPerSession; t++) {
      const tsUser = new Date(baseMs + (s * 2000 + t * 2) * 1000).toISOString();
      const tsAsst = new Date(baseMs + (s * 2000 + t * 2 + 1) * 1000).toISOString();
      const out = 120 + (t % 7) * 10;
      const fresh = 300 + (s % 5) * 40;
      const cached = 1000 + t * 25;
      expectedOut += out;
      expectedFresh += fresh;
      expectedCached += cached;
      expectedPrompts += 1;

      lines.push(JSON.stringify({
        type: "user",
        sessionId: sid,
        cwd,
        entrypoint: "cli",
        uuid: `u-${s}-${t}`,
        timestamp: tsUser,
        message: { role: "user", content: `Analyze module ${t} for benchmark session ${s} with esbuild sqlite.` },
      }));
      lines.push(JSON.stringify({
        type: "assistant",
        sessionId: sid,
        cwd,
        entrypoint: "cli",
        uuid: `a-${s}-${t}`,
        requestId: `req-${s}-${t}`,
        timestamp: tsAsst,
        message: {
          id: `msg-${s}-${t}`,
          model: "claude-sonnet-4-5",
          stop_reason: t % 3 === 2 ? "end_turn" : "tool_use",
          content: [
            { type: "tool_use", id: `tu-${s}-${t}`, name: "Read", input: { file_path: `${cwd}/src/f${t}.js` } },
            { type: "text", text: `Completed inspection of module ${t} in session ${s}.` },
          ],
          usage: {
            output_tokens: out,
            input_tokens: fresh,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: cached,
          },
        },
      }));
    }
  }
  return {
    lines,
    expected: { sessions, out: expectedOut, fresh: expectedFresh, cached: expectedCached, prompts: expectedPrompts },
  };
}

function buildCodexCorpus(baseMs, sessions = 20, turnsPerSession = 25) {
  const sessionLines = [];
  let expectedOut = 0;
  let expectedFresh = 0;
  let expectedCached = 0;
  let expectedPrompts = 0;

  for (let s = 0; s < sessions; s++) {
    const sid = `codex-bench-${s}`;
    const cwd = `/repo/codex-${s % 4}`;
    const lines = [
      JSON.stringify({ type: "session_meta", payload: { id: sid, cwd, originator: "codex_cli_rs" } }),
      JSON.stringify({ type: "turn_context", payload: { model: "gpt-5-codex" } }),
    ];
    let cumOut = 0;
    let cumFresh = 0;
    let cumCached = 0;

    for (let t = 0; t < turnsPerSession; t++) {
      const tsBase = baseMs + (s * 2000 + t * 3) * 1000;
      const out = 90 + (t % 5) * 15;
      const fresh = 250 + (s % 3) * 30;
      const cached = 600 + t * 20;
      cumOut += out;
      cumFresh += fresh;
      cumCached += cached;
      expectedOut += out;
      expectedFresh += fresh;
      expectedCached += cached;
      expectedPrompts += 1;

      lines.push(JSON.stringify({
        type: "response_item",
        timestamp: new Date(tsBase).toISOString(),
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: `Refactor codex worker ${t} for session ${s}` }],
        },
      }));
      lines.push(JSON.stringify({
        type: "response_item",
        timestamp: new Date(tsBase + 500).toISOString(),
        payload: {
          type: "function_call",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: `node scripts/check-${t}.mjs` }),
        },
      }));
      lines.push(JSON.stringify({
        type: "event_msg",
        timestamp: new Date(tsBase + 1000).toISOString(),
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              output_tokens: cumOut,
              input_tokens: cumFresh + cumCached,
              cached_input_tokens: cumCached,
            },
          },
        },
      }));
      lines.push(JSON.stringify({
        type: "event_msg",
        timestamp: new Date(tsBase + 1500).toISOString(),
        payload: { type: "task_complete" },
      }));
    }
    sessionLines.push({ sid, lines });
  }
  return {
    sessionLines,
    totalLines: sessionLines.reduce((acc, item) => acc + item.lines.length, 0),
    expected: { sessions, out: expectedOut, fresh: expectedFresh, cached: expectedCached, prompts: expectedPrompts },
  };
}

function buildFtsCorpus(docCount = 300, deltaCount = 15) {
  const entries = {};
  const rawMap = new Map();
  const excludedDirs = ["PrivateVault"];
  const now = 1790000000000;

  for (let i = 0; i < docCount; i++) {
    const isPrivate = i % 30 === 0;
    const isExcluded = i % 40 === 1;
    const rel = isExcluded ? `PrivateVault/excl-${i}.md` : `notes/doc-${i}.md`;
    if (isPathExcluded(rel, excludedDirs)) continue;
    const topic = i % 5 === 0 ? "增量倒排索引" : i % 5 === 1 ? "windows路径规范化" : i % 5 === 2 ? "sqlite事务隔离" : "常规研发记录";
    const body = isPrivate
      ? `---\nprivate: true\n---\n绝密私钥 SECRET_BENCH_${i} ${topic}`
      : `# 笔记 ${i}\n\n主题：${topic}\n\n正文包含 esbuild 构建与跨平台兼容细则，编号 doc-token-${i}。`;
    entries[rel] = {
      name: `doc-${i}`,
      def: `${topic}说明`,
      domain: "engineering",
      tags: ["bench", i % 2 === 0 ? "sqlite" : "windows"],
      headings: [{ title: "设计要点" }],
      mtimeMs: now + i,
      size: body.length,
      private: isPrivate,
      isGenerated: false,
    };
    rawMap.set(rel, body);
  }

  const hotEntries = { ...entries };
  const hotRawMap = new Map();
  const entryKeys = Object.keys(entries).filter((k) => !entries[k].private);
  for (let i = 0; i < deltaCount; i++) {
    const rel = entryKeys[i];
    const nextBody = `# 笔记更新 ${i}\n\n主题：增量热同步基准\n\n已修改内容 doc-hot-${i} sqlite事务隔离 增量倒排索引。`;
    hotEntries[rel] = {
      ...entries[rel],
      mtimeMs: now + 100000 + i,
      size: nextBody.length,
    };
    hotRawMap.set(rel, nextBody);
  }

  const queries = [
    "增量倒排索引",
    "windows路径规范化",
    "sqlite事务隔离",
    "esbuild 构建",
    "doc-token-42",
    "SECRET_BENCH_0",
    "增量热同步基准",
  ];

  return {
    entries,
    rawMap,
    hotEntries,
    hotRawMap,
    deltaCount,
    queries,
    excludedDirs,
  };
}

function buildMemoryCorpus(count = 240) {
  const entries = [];
  for (let i = 0; i < count; i++) {
    const isPrivate = i % 24 === 0;
    const isRejected = i % 20 === 1;
    const topic = i % 6 === 0
      ? "修改日志解析规则后必须递增 USAGE_CACHE_VERSION 避免旧缓存污染 sqlite"
      : i % 6 === 1
        ? "Windows 路径比较必须使用归一化与 pathKey 处理盘符大小写"
        : i % 6 === 2
          ? "esbuild 打包插件时必须保留 obsidian 为 external 防止运行报错"
          : `通用工程记录 #${i} 讨论代码审查与常规测试巡检流程`;
    entries.push({
      id: `mem-bench-${i}`,
      kind: i % 3 === 0 ? "lesson" : i % 3 === 1 ? "fact" : "preference",
      type: i % 3 === 0 ? "项目经验" : i % 3 === 1 ? "事实" : "偏好",
      state: isRejected ? "已拒绝" : "有效",
      private: isPrivate,
      verified: i % 2 === 0,
      project: i % 4 === 0 ? "agent-deck" : "",
      domain: i % 2 === 0 ? "engineering" : "cross-platform",
      date: "2026-10-15",
      tags: i % 3 === 0 ? ["sqlite", "cache"] : i % 3 === 1 ? ["windows", "path"] : ["esbuild"],
      text: isPrivate ? `私密令牌 SECRET_MEM_${i} sqlite windows esbuild` : topic,
    });
  }
  const queries = [
    "排查 sqlite 缓存与 USAGE_CACHE_VERSION",
    "处理 windows 路径盘符大小写兼容",
    "检查 esbuild external 打包配置",
    "SECRET_MEM_0",
  ];
  return { entries, queries };
}

function sumTokensFromUsage(usage) {
  let out = 0;
  let fresh = 0;
  let cached = 0;
  let prompts = 0;
  for (const fc of usage.files.values()) {
    for (const m of fc.msgs.values()) {
      out += m.out || 0;
      fresh += m.fresh || 0;
      cached += m.cached || 0;
    }
    for (const d of fc.days.values()) {
      prompts += d.prompts || 0;
    }
  }
  return { sessions: usage.meta.size, out, fresh, cached, prompts };
}

function runClaudeOnce(corpus) {
  const { usage, ctx } = makeUsage("claude");
  const fc = {
    path: "/bench/claude/session.jsonl",
    agent: "claude",
    sid: "",
    id: "claude-bench",
    cwd: "",
    app: "cli",
    days: new Map(),
    msgs: new Map(),
    titles: new Map(),
    live: null,
  };
  usage.files.set(fc.path, fc);
  const touched = new Set();
  const t0 = performance.now();
  for (const line of corpus.lines) {
    ingestClaudeLine(ctx, line, fc, touched);
  }
  const ms = performance.now() - t0;
  return { ms, work: sumTokensFromUsage(usage) };
}

function runCodexOnce(corpus) {
  const { usage, ctx } = makeUsage("codex");
  const touched = new Set();
  const fcs = corpus.sessionLines.map((item) => {
    const fc = {
      path: `/bench/codex/${item.sid}.jsonl`,
      agent: "codex",
      sid: item.sid,
      id: item.sid,
      cwd: "",
      app: "codex",
      model: "",
      days: new Map(),
      msgs: new Map(),
      titles: new Map(),
      live: null,
    };
    usage.files.set(fc.path, fc);
    return { fc, lines: item.lines };
  });
  const t0 = performance.now();
  for (const { fc, lines } of fcs) {
    for (const line of lines) {
      ingestCodexLine(ctx, line, fc, touched);
    }
  }
  const ms = performance.now() - t0;
  return { ms, work: sumTokensFromUsage(usage) };
}

function copySqliteBundle(srcFile, dstFile) {
  fs.copyFileSync(srcFile, dstFile);
  for (const suffix of ["-wal", "-shm"]) {
    const srcSide = `${srcFile}${suffix}`;
    if (fs.existsSync(srcSide)) fs.copyFileSync(srcSide, `${dstFile}${suffix}`);
  }
}

export function runBenchmark({ runs = 5, warmup = 1 } = {}) {
  const baseMs = Date.now() - 2 * 3600 * 1000;
  const claudeCorpus = buildClaudeCorpus(baseMs);
  const codexCorpus = buildCodexCorpus(baseMs);
  const ftsCorpus = buildFtsCorpus();
  const memoryCorpus = buildMemoryCorpus();
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-bench-jsonl-"));

  const samples = {
    ingestClaudeLine: [],
    ingestCodexLine: [],
    syncFtsCold: [],
    syncFtsHot: [],
    searchFtsIndex: [],
    pickMemoriesFromEntries: [],
    contextBriefCold: [],
    contextBriefHot: [],
    loadMemoriesCacheHit: [],
  };

  let errors = 0;
  let baselineWork = null;
  let consistent = true;

  const briefVault = path.join(tmpRoot, "brief-vault");
  const briefMemDir = path.join(briefVault, "Agent Deck", "记忆");
  fs.mkdirSync(path.join(briefVault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
  fs.mkdirSync(briefMemDir, { recursive: true });
  for (let i = 0; i < 40; i++) {
    fs.writeFileSync(
      path.join(briefMemDir, `2026-12-01-bench-${i}.md`),
      [
        "---",
        `id: m-bench-${i}`,
        `kind: ${i % 2 === 0 ? "lesson" : "preference"}`,
        "type: 项目经验",
        "state: 有效",
        "verified: true",
        ...(i < 3 ? ["always_inject: true"] : []),
        "project: agent-deck",
        "date: 2026-12-20",
        "tags: [esbuild, sqlite, mcp]",
        "---",
        "",
        `基准测试规则 ${i}：esbuild 打包保留 external，sqlite FTS5 注意隐私隔离与 budget 裁剪`,
        "",
      ].join("\n"),
      "utf8",
    );
  }

  try {
    // Seed a single baseline DB to copy into isolated per-run hot-sync temp directories.
    const seedDir = path.join(tmpRoot, "seed");
    fs.mkdirSync(seedDir, { recursive: true });
    const seedFts = ftsFilePath(path.join(seedDir, "vault-index.json"));
    const seedSync = syncFtsIndex(seedFts, {
      realVault: seedDir,
      excludedKey: ftsCorpus.excludedDirs.join("|"),
      entries: ftsCorpus.entries,
      changedRawMap: ftsCorpus.rawMap,
      forceRebuild: true,
    });
    if (!seedSync.enabled || seedSync.engine !== "sqlite-fts5") {
      throw new Error(`SQLite FTS5 unavailable (engine=${seedSync.engine})`);
    }

    const totalIterations = warmup + runs;
    for (let iter = 0; iter < totalIterations; iter++) {
      const isWarmup = iter < warmup;
      const runDir = path.join(tmpRoot, `iter-${iter}`);
      fs.mkdirSync(runDir, { recursive: true });

      const claudeRes = runClaudeOnce(claudeCorpus);
      const codexRes = runCodexOnce(codexCorpus);

      const coldFtsFile = ftsFilePath(path.join(runDir, "cold.json"));
      const tCold0 = performance.now();
      const coldRes = syncFtsIndex(coldFtsFile, {
        realVault: runDir,
        excludedKey: ftsCorpus.excludedDirs.join("|"),
        entries: ftsCorpus.entries,
        changedRawMap: ftsCorpus.rawMap,
        forceRebuild: true,
      });
      const coldMs = performance.now() - tCold0;

      const hotFtsFile = ftsFilePath(path.join(runDir, "hot.json"));
      copySqliteBundle(seedFts, hotFtsFile);
      const tHot0 = performance.now();
      const hotRes = syncFtsIndex(hotFtsFile, {
        realVault: seedDir,
        excludedKey: ftsCorpus.excludedDirs.join("|"),
        entries: ftsCorpus.hotEntries,
        changedRawMap: ftsCorpus.hotRawMap,
        forceRebuild: false,
      });
      const hotMs = performance.now() - tHot0;

      let ftsHits = 0;
      let privacyLeaks = 0;
      const tSearch0 = performance.now();
      for (const q of ftsCorpus.queries) {
        const hits = searchFtsIndex(hotFtsFile, q, { limit: 12 });
        ftsHits += hits.length;
        for (const h of hits) {
          if (ftsCorpus.entries[h.path]?.private || h.snippet.includes("SECRET_BENCH_")) {
            privacyLeaks += 1;
          }
        }
      }
      const searchMs = performance.now() - tSearch0;

      let memoryRecalled = 0;
      const tMem0 = performance.now();
      for (const q of memoryCorpus.queries) {
        const picked = pickMemoriesFromEntries(memoryCorpus.entries, q, {
          limit: 5,
          maxChars: 1200,
          projectName: "agent-deck",
          isCodeProject: true,
        });
        memoryRecalled += picked.length;
        for (const p of picked) {
          if (p.private || String(p.text || "").includes("SECRET_MEM_")) {
            privacyLeaks += 1;
          }
        }
      }
      const memMs = performance.now() - tMem0;

      clearMemoryCache();
      const tBriefCold0 = performance.now();
      const briefCold = assembleContextBrief(briefVault, {
        project: "agent-deck",
        query: "esbuild sqlite 隐私隔离",
        indexDir: path.join(runDir, "idx"),
      });
      const briefColdMs = performance.now() - tBriefCold0;

      const tBriefHot0 = performance.now();
      const briefHot = assembleContextBrief(briefVault, {
        project: "agent-deck",
        query: "esbuild sqlite 隐私隔离",
        indexDir: path.join(runDir, "idx"),
      });
      const briefHotMs = performance.now() - tBriefHot0;

      const tLoadCache0 = performance.now();
      const loadedCached = loadMemories(briefVault);
      const loadCacheMs = performance.now() - tLoadCache0;

      const curWork = {
        claudeSessions: claudeRes.work.sessions,
        claudeTokens: claudeRes.work.out + claudeRes.work.fresh + claudeRes.work.cached,
        claudePrompts: claudeRes.work.prompts,
        codexSessions: codexRes.work.sessions,
        codexTokens: codexRes.work.out + codexRes.work.fresh + codexRes.work.cached,
        codexPrompts: codexRes.work.prompts,
        ftsColdSynced: coldRes.syncedCount,
        ftsHotSynced: hotRes.syncedCount,
        ftsHits,
        memoryRecalled,
        briefOk: Boolean(briefCold.ok && briefHot.ok && briefHot.stats.cacheHits > 0 && loadedCached.cacheStats.hits > 0),
        privacyLeaks,
      };

      const expectedClaudeTok = claudeCorpus.expected.out + claudeCorpus.expected.fresh + claudeCorpus.expected.cached;
      const expectedCodexTok = codexCorpus.expected.out + codexCorpus.expected.fresh + codexCorpus.expected.cached;
      if (
        curWork.claudeSessions !== claudeCorpus.expected.sessions ||
        curWork.claudeTokens !== expectedClaudeTok ||
        curWork.claudePrompts !== claudeCorpus.expected.prompts ||
        curWork.codexSessions !== codexCorpus.expected.sessions ||
        curWork.codexTokens !== expectedCodexTok ||
        curWork.codexPrompts !== codexCorpus.expected.prompts ||
        curWork.ftsColdSynced !== Object.keys(ftsCorpus.entries).length ||
        curWork.ftsHotSynced !== ftsCorpus.deltaCount ||
        curWork.ftsHits <= 0 ||
        curWork.memoryRecalled <= 0 ||
        !curWork.briefOk ||
        curWork.privacyLeaks !== 0
      ) {
        consistent = false;
        errors += 1;
      }

      if (!baselineWork) {
        baselineWork = curWork;
      } else if (JSON.stringify(curWork) !== JSON.stringify(baselineWork)) {
        consistent = false;
        errors += 1;
      }

      if (!isWarmup) {
        samples.ingestClaudeLine.push(claudeRes.ms);
        samples.ingestCodexLine.push(codexRes.ms);
        samples.syncFtsCold.push(coldMs);
        samples.syncFtsHot.push(hotMs);
        samples.searchFtsIndex.push(searchMs);
        samples.pickMemoriesFromEntries.push(memMs);
        samples.contextBriefCold.push(briefColdMs);
        samples.contextBriefHot.push(briefHotMs);
        samples.loadMemoriesCacheHit.push(loadCacheMs);
      }
      fs.rmSync(runDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  const stageMeta = {
    ingestClaudeLine: { unit: "lines", units: claudeCorpus.lines.length },
    ingestCodexLine: { unit: "lines", units: codexCorpus.totalLines },
    syncFtsCold: { unit: "docs", units: Object.keys(ftsCorpus.entries).length },
    syncFtsHot: { unit: "deltaDocs", units: ftsCorpus.deltaCount },
    searchFtsIndex: { unit: "queries", units: ftsCorpus.queries.length },
    pickMemoriesFromEntries: { unit: "queries", units: memoryCorpus.queries.length },
    contextBriefCold: { unit: "calls", units: 1 },
    contextBriefHot: { unit: "calls", units: 1 },
    loadMemoriesCacheHit: { unit: "files", units: 40 },
  };

  const stages = {};
  for (const [name, vals] of Object.entries(samples)) {
    const stats = summarizeSamples(vals);
    const { unit, units } = stageMeta[name];
    const unitsPerSec = stats.median > 0 ? round2((units / stats.median) * 1000) : 0;
    stages[name] = { unit, units, unitsPerSec, stats };
  }

  const report = {
    config: { runs, warmup },
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cpus: os.cpus().length,
      sqliteAvailable: Boolean(loadNodeSqlite()),
    },
    isolation: {
      isolatedTempDirs: true,
      freshDbPerColdRun: true,
      copiedDbPerHotRun: true,
    },
    workEquivalence: {
      ...baselineWork,
      consistent,
    },
    errors,
    stages,
    caveats: [
      "Synthetic deterministic corpus; real vault size, disk contention, and OS page cache behavior will differ.",
      `Single-platform measurement on ${process.platform}/${process.arch} (${process.version}); do not extrapolate across OSes.`,
    ],
  };

  report.checklist = evaluateChecklist(report);
  return report;
}

function printHuman(report) {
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

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  const opts = parseCliArgs(process.argv.slice(2));
  const report = runBenchmark(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHuman(report);
  }
  if (!report.checklist.ok || report.errors > 0) {
    process.exitCode = 1;
  }
}
