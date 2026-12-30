import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { ingestClaudeLine } from "../../src/adapters/claude-jsonl.js";
import { ingestCodexLine } from "../../src/adapters/codex-jsonl.js";
import { ftsFilePath, loadNodeSqlite, searchFtsIndex, syncFtsIndex } from "../../src/context-core/fts-index.js";
import { clearMemoryCache, loadMemories } from "../../src/context-core/memory-ops.js";
import { assembleContextBrief } from "../../src/context-core/context-assembler.js";
import { pickMemoriesFromEntries } from "../../src/core/memory-query-core.js";
import {
  buildClaudeCorpus,
  buildCodexCorpus,
  buildFtsCorpus,
  buildMemoryCorpus,
  makeUsage,
} from "./corpus-builders.mjs";
import { evaluateChecklist, round2, summarizeSamples } from "./stats-and-checklist.mjs";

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
