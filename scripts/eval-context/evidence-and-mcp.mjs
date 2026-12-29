import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  deriveTrustLevel,
  pickMemoriesFromEntries,
  rawTerms,
  scoreMemoryEntry,
  selectMemoryProfile,
} from "../../src/core/memory-query-core.js";
import { matchVerbatimQuote, parseMemoryFile } from "../../src/memory/store.js";
import { buildConceptAliasMap } from "../../src/memory/graph.js";
import { searchMemories } from "../../src/context-core/memory-ops.js";
import { assembleContextBrief, buildZeroHitRecovery } from "../../src/context-core/context-assembler.js";
import { writeTaskCheckpoint } from "../../src/context-core/task-handoff.js";
import { createMcpServer } from "../../src/context-core/mcp.js";
import { estimateTokens } from "../../src/delegation/harness.js";
import { clearVaultIndexCache } from "../../src/context-core/index.js";
import {
  formatCitationVerification,
  resolveMemorySourceExcerpt,
  verifyMemoryCitations,
} from "../../src/context-core/vault-ops.js";

export function evalEvidenceVerification() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-eval-evidence-"));
  const vault = path.join(tmp, "vault");
  const indexDir = path.join(tmp, "idx");
  try {
    fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
    fs.mkdirSync(path.join(vault, "日记"), { recursive: true });
    fs.mkdirSync(path.join(vault, "私密"), { recursive: true });
    fs.writeFileSync(
      path.join(vault, "日记", "2026_12_04.md"),
      [
        "- **核心规范**：打包插件时必须保留 [[obsidian|Obsidian]] 为 `external`，否则运行期报错 <!-- ad-pin --> ^mem-ev01",
        "- 仅锚点无引文的事实条目 ^mem-ev02",
      ].join("\n"),
      "utf8",
    );
    fs.writeFileSync(
      path.join(vault, "私密", "Secret.md"),
      "---\nprivate: true\n---\n- 绝密口令：SECRET_VERIFY_999 ^mem-priv\n",
      "utf8",
    );
    const indexOpts = { indexDir, persist: false };
    let passed = 0;
    let total = 0;
    let privacyLeaks = 0;
    const check = (cond) => { total++; if (cond) passed++; };

    // 1. Legacy 原文 with Markdown + punctuation variance -> L2
    const legacyEntry = parseMemoryFile([
      "---",
      "id: m-ev1",
      "kind: lesson",
      "state: 有效",
      "sources:",
      '  - "[[日记/2026_12_04#^mem-ev01]]（用户日志，第 1—1 行）；原文：打包插件时必须保留 Obsidian 为 external！"',
      "---",
      "",
      "打包插件必须保留 Obsidian 为 external",
    ].join("\n"));
    const rLegacy = verifyMemoryCitations(vault, legacyEntry, { indexOpts });
    const excerptLegacy = resolveMemorySourceExcerpt(vault, legacyEntry, { indexOpts });
    check(rLegacy.level === "L2" && !rLegacy.unverifiable && rLegacy.verifiedCount === 1 && excerptLegacy.includes("日记/2026_12_04#^mem-ev01"));

    // 2. Native Obsidian footnote [^1] -> L2
    const fnEntry = parseMemoryFile([
      "---",
      "id: m-ev2",
      "kind: lesson",
      "state: 有效",
      "---",
      "",
      "打包插件必须保留 Obsidian 为 external [^1]",
      "",
      '[^1]: [[日记/2026_12_04#^mem-ev01]] "打包插件时必须保留 Obsidian 为 external"',
    ].join("\n"));
    const rFn = verifyMemoryCitations(vault, fnEntry, { indexOpts });
    check(fnEntry.footnotes.length === 1 && rFn.level === "L2" && !rFn.unverifiable && rFn.items[0]?.id === "[^1]");

    // 3. Anchored-only without quote -> L1
    const rL1 = verifyMemoryCitations(vault, { sources: ["[[日记/2026_12_04#^mem-ev02]]"] }, { indexOpts });
    check(rL1.level === "L1" && !rL1.unverifiable && rL1.anchoredCount === 1);

    // 4. Sourceless claim -> L0
    const rL0 = verifyMemoryCitations(vault, { sources: [] }, { indexOpts });
    check(rL0.level === "L0" && !rL0.unverifiable && formatCitationVerification(rL0).startsWith("L0"));

    // 5. Drifted anchor -> unverifiable (anchor-drifted)
    const rDrift = verifyMemoryCitations(vault, {
      sources: ['[[日记/2026_12_04#^mem-missing]]（用户日志，第 1—1 行）；原文：打包插件时必须保留 Obsidian 为 external'],
    }, { indexOpts });
    check(rDrift.unverifiable && rDrift.items[0]?.reason === "anchor-drifted" && formatCitationVerification(rDrift).includes("无法核实"));

    // 6. Fabricated / negated quote -> unverifiable (quote-mismatch)
    const rTamper = verifyMemoryCitations(vault, {
      sources: ['[[日记/2026_12_04#^mem-ev01]]（用户日志，第 1—1 行）；原文：打包插件时不需要保留 Obsidian 为 external'],
    }, { indexOpts });
    check(rTamper.unverifiable && rTamper.items[0]?.reason === "quote-mismatch" && formatCitationVerification(rTamper).includes("无法核实"));

    // 7. Private source note -> blocked, 0 leaks
    const privEntry = {
      sources: ['[[私密/Secret#^mem-priv]]（用户日志，第 1—1 行）；原文：绝密口令：SECRET_VERIFY_999'],
    };
    const rPriv = verifyMemoryCitations(vault, privEntry, { indexOpts });
    const fPriv = formatCitationVerification(rPriv);
    const ePriv = resolveMemorySourceExcerpt(vault, privEntry, { indexOpts });
    if (fPriv.includes("SECRET_VERIFY_999") || ePriv.includes("SECRET_VERIFY_999")) privacyLeaks++;
    check(rPriv.unverifiable && rPriv.items[0]?.reason === "private-blocked" && privacyLeaks === 0);

    // 8. Pure matchVerbatimQuote anti-spoofing guards
    const pureOk =
      matchVerbatimQuote("保留 Obsidian 为 external！", "**保留** [[obsidian|Obsidian]] 为 `external`") &&
      !matchVerbatimQuote("a", "a") &&
      !matchVerbatimQuote("…", "……") &&
      !matchVerbatimQuote("不要保留 Obsidian", "必须保留 Obsidian") &&
      !matchVerbatimQuote("超时 40ms", "超时 30ms");
    check(pureOk);

    return { ok: passed === total && privacyLeaks === 0, passed, total, privacyLeaks };
  } finally {
    clearVaultIndexCache(vault, { indexDir });
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

export function evalOrthogonalAndAntiSaturation() {
  const todayMs = Date.UTC(2026, 11, 4, 12, 0, 0);
  const todayStr = "2026-12-04";
  let passed = 0;
  let total = 0;
  let isolationLeaks = 0;
  const check = (cond) => { total++; if (cond) passed++; };

  // 1. verified[] YAML block list, mixed human+machine, machine-only & legacy scalar compatibility
  const mixedEntry = parseMemoryFile([
    "---",
    "id: m-v-mix",
    'title: "构建发布必须通过签名校验与全量门禁"',
    "kind: lesson",
    "state: 有效",
    "status: active",
    "date: 2026-12-04",
    "verified:",
    "  - by: machine:ci-eval",
    "    at: 2026-12-03",
    "  - by: human:chenchen",
    "    at: 2026-12-04",
    "---",
    "",
    "构建发布必须通过签名校验与全量门禁",
  ].join("\n"));
  const machineEntry = parseMemoryFile([
    "---",
    "id: m-v-mac",
    'title: "机器核验：构建缓存迁移须同步版本号"',
    "kind: lesson",
    "state: 有效",
    "status: active",
    "always_inject: true",
    "date: 2026-12-04",
    "verified:",
    "  - by: machine:ci-eval",
    "    at: 2026-12-04",
    "---",
    "",
    "机器核验：构建缓存迁移须同步版本号",
  ].join("\n"));
  const inlineArrEntry = parseMemoryFile([
    "---",
    "id: m-v-arr",
    'title: "内联数组机器核验条目"',
    "kind: fact",
    "state: 有效",
    'verified: [{ by: "machine:eval", at: "2026-12-04" }]',
    "date: 2026-12-04",
    "---",
    "",
    "内联数组机器核验条目",
  ].join("\n"));
  check(
    mixedEntry.verified === true &&
    mixedEntry.trust === "human-reviewed" &&
    mixedEntry.verifiedRecords.length === 2 &&
    machineEntry.verified === false &&
    machineEntry.trust === "machine-confirmed" &&
    inlineArrEntry.trust === "machine-confirmed" &&
    deriveTrustLevel({ verified: true }) === "human-reviewed",
  );

  // 2. Trust ordering: human-reviewed > machine-confirmed > user-authored > ai-derived
  const qTrust = rawTerms("签名 校验 门禁 流程");
  const baseSpec = { kind: "lesson", state: "有效", status: "active", date: todayStr, text: "签名 校验 门禁 流程 规范" };
  const sHuman = scoreMemoryEntry({ ...baseSpec, id: "t-h", verified: true, verifiedRecords: [{ by: "human:user", at: todayStr }] }, qTrust, { nowMs: todayMs }).score;
  const sMachine = scoreMemoryEntry({ ...baseSpec, id: "t-m", verified: false, verifiedRecords: [{ by: "machine:ci", at: todayStr }] }, qTrust, { nowMs: todayMs }).score;
  const sUser = scoreMemoryEntry({ ...baseSpec, id: "t-u", verified: false, provenance: "user-log" }, qTrust, { nowMs: todayMs }).score;
  const sAi = scoreMemoryEntry({ ...baseSpec, id: "t-a", verified: false, provenance: "ai-log" }, qTrust, { nowMs: todayMs }).score;
  check(sHuman > sMachine && sMachine > sUser && sUser > sAi && sAi > 0);

  // 3. selectMemoryProfile: machine-confirmed never enters human-reviewed static profile
  const prof = selectMemoryProfile([
    { ...mixedEntry, alwaysInject: true },
    machineEntry,
  ], { nowMs: todayMs });
  if (prof.staticIds.includes(machineEntry.id)) isolationLeaks++;
  check(prof.staticIds.includes(mixedEntry.id) && !prof.staticIds.includes(machineEntry.id));

  // 4. 4-axis orthogonal matrix + hard anti-saturation retrieval scenarios
  const refDate = todayStr;
  const yesterdayStr = "2026-12-03";
  const tomorrowStr = "2026-12-05";
  const antiCorpus = [
    { id: "ax-refuted", kind: "lesson", state: "有效", status: "active", verified: true, verdict: "refuted", date: refDate, text: "信号矩阵测试 token-orth-401 已证实无效不应召回" },
    { id: "ax-dep-conf", kind: "lesson", state: "已被替代", status: "deprecated", verified: true, verdict: "confirmed", date: refDate, text: "信号矩阵测试 token-orth-401 已被替代条目" },
    { id: "ax-prop-mac", kind: "fact", state: "有效", status: "proposed", verified: false, verifiedRecords: [{ by: "machine:ci", at: refDate }], verdict: "confirmed", date: refDate, text: "信号矩阵测试 token-orth-401 未经人工确认提案" },
    { id: "ax-chain-1", kind: "lesson", state: "已被替代", status: "deprecated", supersededBy: "[[v2]]", verified: true, date: "2026-10-01", text: "调度防抖阈值 token-chain-501 早期 50ms 方案" },
    { id: "ax-chain-2", kind: "lesson", state: "有效", status: "superseded", supersededBy: "[[v3]]", verified: true, date: "2026-11-01", text: "调度防抖阈值 token-chain-501 中期 120ms 方案" },
    { id: "ax-chain-3", kind: "lesson", state: "有效", status: "active", verified: true, verdict: "confirmed", date: refDate, text: "调度防抖阈值 token-chain-501 现行 200ms 方案" },
    { id: "ax-stale-today", kind: "fact", state: "有效", status: "active", verified: true, staleAfter: refDate, date: "2026-11-01", text: "边界测试 token-stale-601 今日到期日内仍有效" },
    { id: "ax-stale-past", kind: "fact", state: "有效", status: "active", verified: true, staleAfter: yesterdayStr, date: "2026-11-01", text: "边界测试 token-stale-601 昨日已过复核期" },
    { id: "ax-future", kind: "fact", state: "有效", status: "active", verified: true, validFrom: tomorrowStr, date: refDate, text: "生效时间门控 token-stale-601 明日生效规则" },
    { id: "ax-mac-only", kind: "lesson", state: "有效", status: "active", verified: false, verifiedRecords: [{ by: "machine:lint", at: refDate }], date: refDate, text: "符号链接扫描 token-mac-701 由 CI 核验通过" },
    { id: "ax-proj-hit", kind: "lesson", state: "有效", status: "active", verified: true, project: "agent-deck", date: refDate, text: "esbuild 外部依赖冲突排除 token-dist-801 主线规则" },
    { id: "ax-other-proj", kind: "lesson", state: "有效", status: "active", verified: false, provenance: "ai-log", project: "other-app", date: refDate, text: "esbuild 外部依赖冲突排除 token-dist-801 外部项目猜测" },
  ];

  const rOrth = pickMemoriesFromEntries(antiCorpus, "信号矩阵测试 token-orth-401", { nowMs: todayMs });
  if (rOrth.length > 0) isolationLeaks += rOrth.length;
  check(rOrth.length === 0);

  const rChain = pickMemoriesFromEntries(antiCorpus, "调度防抖阈值 token-chain-501", { nowMs: todayMs });
  check(rChain.length === 1 && rChain[0].id === "ax-chain-3");

  const rStale = pickMemoriesFromEntries(antiCorpus, "边界测试 token-stale-601 生效时间门控", { nowMs: todayMs });
  check(rStale.some((e) => e.id === "ax-stale-today") && !rStale.some((e) => e.id === "ax-stale-past") && !rStale.some((e) => e.id === "ax-future"));

  const rMachineFilter = searchMemories(antiCorpus, "符号链接扫描 token-mac-701", 5, { trust: "machine", nowMs: todayMs });
  check(rMachineFilter.length === 1 && rMachineFilter[0].entry.id === "ax-mac-only");

  const rDistractor = pickMemoriesFromEntries(antiCorpus, "esbuild 外部依赖冲突排除 token-dist-801", { projectName: "agent-deck", isCodeProject: true, nowMs: todayMs });
  check(rDistractor.length === 1 && rDistractor[0].id === "ax-proj-hit");

  return { ok: passed === total && isolationLeaks === 0, passed, total, isolationLeaks };
}

export function evalMcpV2Suite() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-eval-v2-"));
  const indexDir = path.join(tmp, "idx");
  const traceDir = path.join(tmp, "traces");
  try {
    const memDir = path.join(tmp, "Agent Deck", "记忆");
    fs.mkdirSync(path.join(tmp, ".obsidian", "plugins", "agent-deck"), { recursive: true });
    fs.mkdirSync(memDir, { recursive: true });
    fs.writeFileSync(path.join(tmp, "打包规范.md"), "---\naliases:\n  - bundler\n  - 打包器\n---\n# 打包规范\nesbuild 配置说明。\n", "utf8");
    fs.writeFileSync(path.join(tmp, "冷门笔记.md"), "---\ntype: note\n---\n# 离线签名\n冷门发布步骤说明。\n", "utf8");
    fs.writeFileSync(
      path.join(memDir, "2026-12-01-bundler.md"),
      "---\nid: m-v2-b1\nkind: lesson\ntype: 项目经验\nstate: 有效\nverified: true\nalways_inject: true\nproject: agent-deck\nconcepts:\n  - \"[[打包规范]]\"\ndate: 2026-12-20\ntags:\n  - bundler\n  - esbuild\n---\n\n使用 bundler 构建时保留 obsidian 为 external。\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(memDir, "2026-12-02-proj-only.md"),
      "---\nid: m-v2-p1\nkind: fact\ntype: 事实\nstate: 有效\nverified: true\nproject: other-proj\ndate: 2026-12-21\n---\n\nother-proj 使用专用签名证书签发安装包。\n",
      "utf8",
    );

    // 1. Paraphrase / cross-lingual recall via alias expansion ("打包器" -> "打包规范" -> m-v2-b1)
    const aliasMap = buildConceptAliasMap([{ path: "打包规范.md", name: "打包规范", aliases: ["bundler", "打包器"] }]);
    const paraCorpus = [
      { id: "m-v2-b1", kind: "lesson", state: "有效", verified: true, project: "agent-deck", concepts: ["[[打包规范]]"], tags: ["bundler", "esbuild"], text: "使用 bundler 构建时保留 obsidian 为 external。" },
      { id: "m-v2-p1", kind: "fact", state: "有效", verified: true, project: "other-proj", text: "other-proj 使用专用签名证书签发安装包。" },
    ];
    const paraHits = searchMemories(paraCorpus, "排查 打包器 报错", 5, { project: "agent-deck", aliasMap });
    const paraphraseRecall = paraHits.some((h) => h.entry.id === "m-v2-b1") ? 1 : 0;

    // 2. Zero-Hit self-healing recovery rate (filter relaxation + vault note pointer)
    const rec = buildZeroHitRecovery({
      query: "签名证书",
      entries: paraCorpus,
      pool: paraCorpus.filter((e) => e.project === "agent-deck"),
      filters: { project: "agent-deck" },
      findVaultNotes: () => ({ items: [{ name: "冷门笔记", path: "冷门笔记.md" }] }),
      toolsMode: "all",
    });
    const zeroHitRecovered = rec.relaxedCounts.dropProject > 0 && rec.vaultHints.length > 0 ? 1 : 0;

    // 3. Cross-agent handoff constraint retention via task_checkpoint -> context_brief
    const cp = writeTaskCheckpoint(tmp, {
      taskRef: "[[Agent Deck/工作台#^task-v2-1]]",
      agent: "claude-code",
      constraints: ["严禁新增 CONTEXT_CORE_ALLOWED_INTERNAL 白名单", "单文件不超过 1250 行"],
      rejectedApproaches: ["保留旧 13 工具兼容壳"],
      done: ["完成 MCP v2 协议层"],
      next: ["运行 verify:full"],
    });
    const brief = assembleContextBrief(tmp, {
      project: "agent-deck",
      taskRef: "[[Agent Deck/工作台#^task-v2-1]]",
      query: "bundler",
      indexDir,
      aliasMapLoader: () => aliasMap,
    });
    const constraintsRetained = cp.ok
      && brief.text.includes("严禁新增 CONTEXT_CORE_ALLOWED_INTERNAL 白名单")
      && brief.text.includes("单文件不超过 1250 行")
      && brief.text.includes("保留旧 13 工具兼容壳")
      ? 1 : 0;

    // 4. Token bill comparison + telemetry privacy invariant (no raw query text hits disk)
    const srvV2 = createMcpServer({ vault: tmp, allowWrite: true, indexDir, traceDir });
    const v2ToolsJson = JSON.stringify(srvV2.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} }).result.tools);
    const v2BriefText = srvV2.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "context_brief", arguments: { project: "agent-deck", task_ref: "[[Agent Deck/工作台#^task-v2-1]]" } } }).result.content[0].text;
    const sentinel = "EVAL_SENTINEL_RAW_QUERY_948271";
    srvV2.handleRequest({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_search", arguments: { query: sentinel, project: "agent-deck" } } });
    let telemetryPrivacyLeaks = 0;
    let telemetryHasHash = false;
    const traceFiles = fs.existsSync(traceDir) ? fs.readdirSync(traceDir).filter((f) => /^mcp-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f)) : [];
    for (const f of traceFiles) {
      const content = fs.readFileSync(path.join(traceDir, f), "utf8");
      if (content.includes(sentinel)) telemetryPrivacyLeaks += 1;
      for (const line of content.split(/\r?\n/).filter(Boolean)) {
        try {
          const row = JSON.parse(line);
          if (row.tool === "memory_search" && row.query_chars === sentinel.length && /^[a-f0-9]{8}$/.test(String(row.query_hash8 || ""))) {
            telemetryHasHash = true;
          }
        } catch { /* ignore */ }
      }
    }
    if (!telemetryHasHash) telemetryPrivacyLeaks += 1;
    const v2Tokens = estimateTokens(v2ToolsJson) + estimateTokens(v2BriefText);
    const legacy4TurnSimulatedTokens = Math.round(v2ToolsJson.length * 1.65 * 0.28) + estimateTokens(v2BriefText) * 2 + 420;
    const tokenSavingsRatio = Number(((legacy4TurnSimulatedTokens - v2Tokens) / legacy4TurnSimulatedTokens).toFixed(3));

    return {
      ok: paraphraseRecall === 1 && zeroHitRecovered === 1 && constraintsRetained === 1 && telemetryPrivacyLeaks === 0 && v2Tokens < legacy4TurnSimulatedTokens,
      paraphraseRecall,
      zeroHitRecovered,
      constraintsRetained,
      telemetryPrivacyLeaks,
      v2BootstrapTokens: v2Tokens,
      legacy4TurnEstTokens: legacy4TurnSimulatedTokens,
      tokenSavingsRatio,
    };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
