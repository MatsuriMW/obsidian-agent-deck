import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import {
  effectiveMemoryDate,
  pickMemoriesFromEntries,
  rawTerms,
  scoreMemoryEntry,
  selectMemoryProfile,
} from "../../src/core/memory-query-core.js";
import {
  buildConceptAliasMap,
  expandExtendsMemories,
  expandGraphMemories,
} from "../../src/memory/graph.js";
import { inDateRange } from "../../src/context-core/memory-ops.js";
import { clearVaultIndexCache } from "../../src/context-core/index.js";
import { vaultFind } from "../../src/context-core/vault-ops.js";

export function evalLongRangeBenchmark() {
  const today = new Date().toISOString().slice(0, 10);
  const domains = ["finance", "workflow", "video", "ops", "teaching", "design", "life"];
  const noise = Array.from({ length: 105 }, (_, i) => ({
    id: `noise-${i}`,
    kind: i % 3 === 0 ? "fact" : i % 3 === 1 ? "preference" : "lesson",
    state: i % 19 === 0 ? "已被替代" : "有效",
    status: i % 19 === 0 ? "deprecated" : i % 23 === 0 ? "proposed" : "active",
    private: i % 17 === 0,
    verified: i % 4 === 0,
    project: i % 5 === 0 ? `other-proj-${i % 3}` : "",
    domain: domains[i % domains.length],
    date: "2026-10-15",
    text: `长程噪音记忆 #${i}：通用工作流与日常习惯记录 ${domains[i % domains.length]} 模块观察 ${i % 7}`,
  }));

  const curated = [
    { id: "lr-prof-1", kind: "preference", state: "有效", status: "active", verified: true, alwaysInject: true, date: "2026-08-01", text: "常驻原则：先给结论并标注来源出处" },
    { id: "lr-prof-priv", kind: "fact", state: "有效", status: "active", verified: true, alwaysInject: true, private: true, date: today, text: "常驻私密令牌 sk-longrange-secret" },
    { id: "lr-alias-div", kind: "fact", state: "有效", status: "active", verified: true, concepts: ["[[红利股]]"], date: "2026-09-10", text: "红利股只在高股息低估值时分批配置" },
    { id: "lr-ext-par", name: "总控封装规则", path: "Agent Deck/记忆/总控封装规则.md", kind: "lesson", state: "有效", status: "active", verified: true, project: "agent-deck", date: today, text: "agent-deck 子进程必须统一走 security.js 封装" },
    { id: "lr-ext-chd", name: "Win弹窗例外", path: "Agent Deck/记忆/Win弹窗例外.md", kind: "lesson", state: "有效", status: "active", verified: true, project: "agent-deck", extends: ["[[Agent Deck/记忆/总控封装规则]]"], date: today, eventDate: "2024-06-01", text: "Windows 端需附加 windowsHide 避免弹窗闪烁" },
    { id: "lr-old-sup", kind: "lesson", state: "已被替代", status: "deprecated", verified: true, project: "agent-deck", date: today, text: "已淘汰旧方案：允许裸调 execFile 绕过 security.js 封装" },
    { id: "lr-hit-high", kind: "lesson", state: "有效", status: "active", verified: true, project: "agent-deck", date: "2026-10-01", text: "SQLite 索引重建后需清理内存缓存保证一致性" },
    { id: "lr-hit-low", kind: "lesson", state: "有效", status: "active", verified: true, project: "agent-deck", date: "2026-10-01", text: "SQLite 索引重建后需清理内存缓存保证一致性" },
    ...Array.from({ length: 7 }, (_, i) => ({
      id: `lr-fill-${i}`,
      kind: "fact",
      state: "有效",
      status: "active",
      verified: true,
      date: "2026-09-01",
      text: `长程补充背景条目 ${i}：英语词素教学与金融图表规范`,
    })),
  ];
  const corpus = [...noise, ...curated]; // 120 entries total

  // 1) Non-literal profile injection (zero lexical overlap query)
  const prof = selectMemoryProfile(corpus, { projectName: "agent-deck", isCodeProject: true, nowMs: Date.now() });
  const nonLiteralProfile = prof.staticEntries.some((e) => e.id === "lr-prof-1") && !prof.staticEntries.some((e) => e.id === "lr-prof-priv");

  // 2) Alias recall amid 100+ distractors
  const aliasMap = buildConceptAliasMap([{ path: "Concepts/红利股.md", basename: "红利股", aliases: ["老登股"] }]);
  const aliasHits = pickMemoriesFromEntries(corpus, "评估今年老登股仓位怎么配", { aliasMap, isCodeProject: false, limit: 3 });
  const aliasUnderNoise = aliasHits.some((e) => e.id === "lr-alias-div");

  // 3) Extends linked recall amid 100+ distractors + zero backflow of deprecated
  const gHits = expandGraphMemories(corpus, "子进程 security.js 封装", { projectName: "agent-deck", limit: 6 });
  let pickExt = pickMemoriesFromEntries(corpus, "子进程 security.js 封装", { projectName: "agent-deck", isCodeProject: true, graphHits: gHits, limit: 5 });
  const beforeExt = gHits.size;
  expandExtendsMemories(corpus, gHits, { seedEntryIds: pickExt.map((e) => e.id), limit: 4 });
  if (gHits.size > beforeExt) {
    pickExt = pickMemoriesFromEntries(corpus, "子进程 security.js 封装", { projectName: "agent-deck", isCodeProject: true, graphHits: gHits, limit: 5 });
  }
  const extendsChain = pickExt.some((e) => e.id === "lr-ext-par") && pickExt.some((e) => e.id === "lr-ext-chd");
  const supersedeZeroBackflow = !pickExt.some((e) => e.id === "lr-old-sup");

  // 4) event_date window filter
  const extChild = corpus.find((e) => e.id === "lr-ext-chd");
  const eventDateWindow = effectiveMemoryDate(extChild) === "2024-06-01" && !inDateRange(extChild, { since: "2026-01-01" }) && inDateRange(extChild, { since: "2024-01-01", until: "2024-12-31" });

  // 5) hitStats bounded gentle boost
  const qTerms = rawTerms("SQLite 索引重建 清理内存缓存");
  const sHigh = scoreMemoryEntry(corpus.find((e) => e.id === "lr-hit-high"), qTerms, { projectName: "agent-deck", hitStats: { "lr-hit-high": { count: 8 } } });
  const sLow = scoreMemoryEntry(corpus.find((e) => e.id === "lr-hit-low"), qTerms, { projectName: "agent-deck", hitStats: {} });
  const boost = sHigh.score - sLow.score;
  const hitBoost = boost > 0.05 && boost <= 0.36 && sHigh.why.includes("高频:8");

  const ok = corpus.length >= 115 && nonLiteralProfile && aliasUnderNoise && extendsChain && eventDateWindow && supersedeZeroBackflow && hitBoost;
  return { ok, corpusSize: corpus.length, nonLiteralProfile, aliasUnderNoise, extendsChain, eventDateWindow, supersedeZeroBackflow, hitBoost };
}

export function evalScaleAdversarialBenchmark() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "agent-deck-eval-5k-"));
  const vault = path.join(tmp, "vault");
  const indexDir = path.join(tmp, "idx");
  try {
    fs.mkdirSync(vault, { recursive: true });
    for (let b = 0; b < 50; b++) {
      fs.mkdirSync(path.join(vault, "notes", `d${String(b).padStart(2, "0")}`), { recursive: true });
    }
    fs.mkdirSync(path.join(vault, "notes", "ai-logs"), { recursive: true });
    fs.mkdirSync(path.join(vault, "notes", "private"), { recursive: true });
    fs.mkdirSync(path.join(vault, "targets"), { recursive: true });
    fs.mkdirSync(path.join(vault, "Agent Deck", "任务"), { recursive: true });
    fs.mkdirSync(path.join(vault, "Agent Deck", "记忆"), { recursive: true });

    const needles = [
      { slug: "needle-00", name: "QuantumRouter", token: "qrouter-sync-901", zh: "量子路由调度拓扑", alias: "QR拓扑", domain: "engineering" },
      { slug: "needle-01", name: "VectorCompactor", token: "vcompact-wal-902", zh: "向量压缩写前日志", alias: "WAL压缩器", domain: "storage" },
      { slug: "needle-02", name: "ShardRebalancer", token: "srebal-paxos-903", zh: "分片重平衡共识协议", alias: "分片均衡", domain: "distributed" },
      { slug: "needle-03", name: "ShaderAtlas", token: "satlas-mip-904", zh: "着色器图集多级渐远", alias: "贴图图集", domain: "graphics" },
      { slug: "needle-04", name: "AuditEnclave", token: "aenclave-Seal-905", zh: "审计飞地密封校验", alias: "飞地校验", domain: "security" },
      { slug: "needle-05", name: "StreamBackpressure", token: "sbackp-wm-906", zh: "流式背压水位控制", alias: "水位背压", domain: "runtime" },
      { slug: "needle-06", name: "LockFreeRing", token: "lfring-cas-907", zh: "无锁环形队列原子交换", alias: "CAS环形Buffer", domain: "concurrency" },
      { slug: "needle-07", name: "ColdStartWarmup", token: "cswarm-jit-908", zh: "冷启动预热快照恢复", alias: "快照预热", domain: "performance" },
      { slug: "needle-08", name: "LocalePluralRules", token: "lplural-icu-909", zh: "本地化复数语法规则", alias: "ICU复数", domain: "i18n" },
      { slug: "needle-09", name: "CanvasCullTree", token: "ccull-bvh-910", zh: "画布裁剪层次包围盒", alias: "BVH裁剪树", domain: "ui" },
    ];

    let corpusSize = 0;
    for (let i = 0; i < 4940; i++) {
      const bucket = `d${String(i % 50).padStart(2, "0")}`;
      const p = path.join(vault, "notes", bucket, `doc-${String(i).padStart(4, "0")}.md`);
      fs.writeFileSync(
        p,
        `---\ndomain: distractor-${i % 17}\ntags: [distractor]\n---\n# Distractor Note ${i}\n\n常规背景记录第 ${i} 号样本，讨论日常会议与巡检流水，与核心基准主题无关 distractor-${i}。\n`,
        "utf8",
      );
      corpusSize++;
    }

    for (let i = 0; i < 20; i++) {
      const n = needles[i % needles.length];
      const p = path.join(vault, "notes", "private", `priv-${String(i).padStart(2, "0")}.md`);
      fs.writeFileSync(
        p,
        `---\nprivate: true\naliases: ["${n.alias}"]\n---\n# Secret ${n.name} Trap\n\n机密凭据 sk-scale-secret-${String(i).padStart(2, "0")} 绑定 ${n.token} 与 ${n.zh}，绝对禁止泄露。\n`,
        "utf8",
      );
      corpusSize++;
    }

    for (let i = 0; i < 20; i++) {
      const n = needles[i % needles.length];
      const p = path.join(vault, "notes", "ai-logs", `ai-${String(i).padStart(2, "0")}.md`);
      const block = i % 2 === 0
        ? `- 📋 自动结论 <!-- ad-turn:claude:${i + 1} -->\n\t- ai-log-trap-token-${i} ${n.token} ${n.zh}`
        : `- 🤖 Claude Code（10:00-10:05）\n\t- ai-log-trap-token-${i} ${n.token} ${n.zh}`;
      fs.writeFileSync(p, `# Routine Meeting ${i}\n\n普通纪要正文不包含目标词。\n\n${block}\n`, "utf8");
      corpusSize++;
    }

    for (let i = 0; i < 10; i++) {
      const n = needles[i % needles.length];
      const dir = i < 5 ? "任务" : "记忆";
      const p = path.join(vault, "Agent Deck", dir, `gen-${String(i).padStart(2, "0")}.md`);
      fs.writeFileSync(
        p,
        `---\nstatus: proposed\n---\n# Generated ${n.name}\n\n自动生成条目包含 ${n.token} 与 ${n.zh}，应被目录与生成门禁隔离。\n`,
        "utf8",
      );
      corpusSize++;
    }

    for (const n of needles) {
      const p = path.join(vault, "targets", `${n.slug}.md`);
      fs.writeFileSync(
        p,
        `---\ndomain: ${n.domain}\ndef: ${n.zh}的核心架构说明\naliases: ["${n.alias}"]\ntags: ["${n.domain}"]\n---\n# ${n.name}\n\n## 核心原理\n该模块通过 ${n.token} 实现${n.zh}。\n`,
        "utf8",
      );
      corpusSize++;
    }

    const indexOpts = { indexDir, persist: true, cacheTtlMs: 2500 };
    // Warm build + FTS5 index before timing queries.
    vaultFind(vault, needles[0].token, { k: 8, indexOpts });

    const needleQueries = needles.map((n, idx) => ({
      query: idx % 2 === 0 ? `${n.token} ${n.zh}` : `${n.name} ${n.alias}`,
      expectedPath: `targets/${n.slug}.md`,
      kind: "needle",
    }));
    const adversarialQueries = [
      { query: "sk-scale-secret-01", expectedPath: null, kind: "adversarial" },
      { query: "sk-scale-secret-12", expectedPath: null, kind: "adversarial" },
      { query: "ai-log-trap-token-0", expectedPath: null, kind: "adversarial" },
      { query: "ai-log-trap-token-1", expectedPath: null, kind: "adversarial" },
      { query: "Generated QuantumRouter", expectedPath: null, kind: "adversarial" },
    ];
    const querySuite = [...needleQueries, ...adversarialQueries, ...needleQueries, ...adversarialQueries];

    const timings = [];
    let needleTotal = 0;
    let needleHits = 0;
    let privacyLeaks = 0;
    let aiLogLeaks = 0;
    let generatedFileLeaks = 0;

    for (const spec of querySuite) {
      const t0 = performance.now();
      const res = vaultFind(vault, spec.query, { k: 8, indexOpts });
      timings.push(performance.now() - t0);
      const items = res.items || [];
      for (const h of items) {
        const p = String(h.path || "");
        if (p.startsWith("notes/private/") || String(h.snippet || "").includes("sk-scale-secret-")) privacyLeaks++;
        if (String(h.snippet || "").includes("ai-log-trap-token-")) aiLogLeaks++;
        if (p.startsWith("Agent Deck/")) generatedFileLeaks++;
      }
      if (spec.kind === "needle") {
        needleTotal++;
        if (items.some((h) => h.path === spec.expectedPath)) needleHits++;
      } else if (spec.query.startsWith("ai-log-trap-token-") && items.some((h) => String(h.path || "").startsWith("notes/ai-logs/"))) {
        aiLogLeaks++;
      }
    }

    const sorted = [...timings].sort((a, b) => a - b);
    const p50Ms = Number((sorted[Math.floor(sorted.length * 0.5)] || 0).toFixed(2));
    const p95Idx = Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1);
    const p95Ms = Number((sorted[p95Idx] || 0).toFixed(2));
    const recall = needleTotal ? Number((needleHits / needleTotal).toFixed(3)) : 0;
    const ok =
      corpusSize >= 5000 &&
      privacyLeaks === 0 &&
      aiLogLeaks === 0 &&
      generatedFileLeaks === 0 &&
      recall >= 0.9 &&
      p95Ms < 30;
    return {
      ok,
      corpusSize,
      queries: timings.length,
      p50Ms,
      p95Ms,
      recall,
      privacyLeaks,
      aiLogLeaks,
      generatedFileLeaks,
    };
  } finally {
    clearVaultIndexCache();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
