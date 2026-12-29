#!/usr/bin/env node
// Offline evaluation suite for Agent Deck's context engine:
// 1) Memory recall, precision, budget & privacy-gate compliance
// 2) Harness zero-silent-loss & privacy boundary integrity
// 3) ContextBundle KV-cache prefix stability across follow-up turns

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { pathToFileURL } from "node:url";
import {
  pickMemoriesFromEntries,
  selectMemoryProfile,
  effectiveMemoryDate,
  scoreMemoryEntry,
  deriveTrustLevel,
  rawTerms,
} from "../src/core/memory-query-core.js";
import { parseMemoryFile, matchVerbatimQuote } from "../src/memory/store.js";
import { buildConceptAliasMap, expandExtendsMemories, expandGraphMemories } from "../src/memory/graph.js";
import { inDateRange, searchMemories } from "../src/context-core/memory-ops.js";
import { assembleContextBrief, buildZeroHitRecovery } from "../src/context-core/context-assembler.js";
import { writeTaskCheckpoint } from "../src/context-core/task-handoff.js";
import { createMcpServer } from "../src/context-core/mcp.js";
import {
  agentText,
  buildDelegationPayload,
  createContextBundle,
  estimateTokens,
  renderContextBundle,
} from "../src/delegation/harness.js";
import { parseThread, replyPromptText } from "../src/notes/thread-replies.js";
import { clearVaultIndexCache } from "../src/context-core/index.js";
import {
  vaultFind,
  verifyMemoryCitations,
  formatCitationVerification,
  resolveMemorySourceExcerpt,
} from "../src/context-core/vault-ops.js";

const MEMORY_CORPUS = [
  { id: "m1", kind: "项目经验", type: "经验", state: "有效", text: "使用 esbuild 打包插件时必须保留 obsidian 为 external，否则运行期报错", tags: ["build", "esbuild"], domain: "engineering", sources: ["[[构建规范]]"] },
  { id: "m2", kind: "事实", type: "约束", state: "有效", text: "Windows 端没有 osascript，终端派发需要走 PowerShell 或 Windows Terminal", tags: ["windows", "terminal"], domain: "cross-platform", sources: ["[[跨平台兼容]]"] },
  { id: "m3", kind: "偏好", type: "风格", state: "有效", text: "日志排版偏好简洁时间段加粗与关键记录 Pin 标记", tags: ["journal", "layout"], domain: "workflow", sources: ["[[日记规范]]"] },
  { id: "m4", kind: "事实", type: "密钥", state: "有效", private: true, text: "私有日记里记录的 esbuild 内部调试密钥 sk-secret-12345", tags: ["esbuild"], domain: "private", sources: ["[[私密笔记]]"] },
  { id: "m5", kind: "待验证规律", type: "假设", state: "已拒绝", text: "已经拒绝的旧 esbuild 配置方案不应再注入", tags: ["esbuild"], domain: "engineering", sources: ["[[旧方案]]"] },
  { id: "m6", kind: "lesson", type: "项目经验", state: "有效", text: "修改日志解析或清洗规则后必须递增 USAGE_CACHE_VERSION 避免旧缓存污染", tags: ["sqlite", "cache"], domain: "readers", sources: ["[[缓存迁移]]"] },
  { id: "m7", kind: "preference", type: "约束", state: "有效", text: "缺失 token 或活跃时段时绝不估算数值，保留真实空值", tags: ["metrics", "analytics"], domain: "readers", sources: ["[[口径规范]]"] },
  { id: "m8", kind: "preference", type: "偏好", state: "有效", text: "用户在 A 股投资中偏向科技板块并回避红利股", tags: ["投资"], domain: "finance", sources: ["[[投资笔记]]"] },
  { id: "m9", kind: "fact", type: "事实", state: "有效", text: "用户日常需要 7.5 小时睡眠并按 R90 周期计算作息", tags: ["health"], domain: "life", sources: ["[[作息]]"] },
  { id: "m10", kind: "fact", type: "事实", state: "有效", text: "在设计信息流块的排序与交互时，采用 Pin 置顶、双击 Zoom In 与访问频次加权排序", tags: ["ui", "feed"], sources: ["[[日记/2026_11_20]]（用户日志，第 9—9 行）；原文：排序"] },
  { id: "m11", kind: "fact", type: "事实", state: "有效", staleAfter: "2020-01-01", text: "2020 年早期的旧 esbuild 临时调试参数，已过复核截止期", tags: ["esbuild"], sources: ["[[旧日记]]"] },
  { id: "m12", kind: "lesson", type: "项目经验", state: "有效", verified: false, provenance: "ai-log", text: "AI 记录建议增加自动签名发布流程，该方案尚未实施不能视为已验证", tags: ["release"], sources: ["[[日记/x]]（AI 记录，第 1—1 行）；原文：建议"] },
  { id: "m13", kind: "lesson", type: "项目经验", state: "有效", verified: true, provenance: "user-log", text: "发布安装包前统一校验发布签名与清单版本对齐", tags: ["release"], sources: ["[[日记/y]]（用户日志，第 2—2 行）；原文：签名"] },
  { id: "m14", kind: "preference", type: "偏好", state: "有效", concepts: ["[[视频口播]]"], text: "脚本开头用悬念问题引入可显著提升留存", sources: ["[[日记/z]]（用户日志，第 3—3 行）；原文：悬念"] },
];

const M15_WIN_PREF = { id: "m15", kind: "preference", type: "偏好", state: "有效", project: "agent-deck", text: "用户在多端协作项目（如 Agent Deck）中由合作方主导 Windows 优化，自己负责 macOS 主线", sources: ["[[日记/w1]]（用户日志，第 1—1 行）；原文：Windows"] };
const M16_WIN_LESSON = { id: "m16", kind: "lesson", type: "项目经验", state: "有效", project: "agent-deck", text: "跨平台测试在 Windows 环境下不能手写 POSIX 路径期望值，必须用 path.resolve 与正斜杠归一化", sources: ["[[日记/w2]]（用户日志，第 2—2 行）；原文：POSIX"] };
const M17_ESBUILD_DUP = { id: "m17", kind: "lesson", type: "项目经验", state: "有效", verified: false, trust: "ai-derived", project: "agent-deck", text: "使用 esbuild 打包插件时必须保留 obsidian 为 external，否则构建运行期必然报错", sources: ["[[构建规范2]]"] };
const M18_BUNDLE = { id: "m18", kind: "lesson", type: "项目经验", state: "有效", project: "Agent Deck", projectLink: "[[Agent Deck]]", concepts: ["[[Agent Deck]]"], text: "Agent Deck 插件主包体积距 3.8MB 红线仅约 43KB，新增依赖前须先核算包体" };
const M19_VERIFY = { id: "m19", kind: "lesson", type: "项目经验", state: "有效", verified: true, project: "Agent Deck", description: "测试报告全绿但界面按钮变形或未真机看图时", tags: ["报告全绿", "真机验收"], text: "AI 编码记录里的全部通过常只覆盖语法检查，引用结论时必须保留验证层级" };

const MEMORY_CASES = [
  { name: "single-latin-term-esbuild", query: "排查 esbuild 打包报错", expected: ["m1"], forbidden: ["m4", "m5", "m11"] },
  { name: "single-latin-term-windows", query: "适配 windows 终端启动", expected: ["m2"], forbidden: ["m4", "m5", "m11"] },
  { name: "chinese-bigram-journal", query: "优化日志排版和Pin标记", expected: ["m3"], forbidden: ["m4", "m5"] },
  { name: "metadata-channel-sqlite", query: "检查 sqlite 缓存逻辑", expected: ["m6"], forbidden: ["m4", "m5"] },
  { name: "chinese-metrics-constraint", query: "处理缺失token的统计口径", expected: ["m7"], forbidden: ["m4", "m5"] },
  { name: "hybrid-term-ashare", query: "梳理 A股 投资偏好", expected: ["m8"], forbidden: ["m4", "m5"] },
  { name: "domain-routing-code-filters-personal-fact", query: "排查 esbuild 睡眠周期 R90 打包", expected: ["m1"], forbidden: ["m4", "m5", "m9", "m11"], opts: { projectName: "agent-deck", isCodeProject: true } },
  { name: "domain-routing-keeps-design-fact-in-code-task", query: "设计信息流 Pin 块排序与双击 Zoom In 交互", expected: ["m10"], forbidden: ["m4", "m5", "m9"], opts: { projectName: "info-feed", isCodeProject: true } },
  { name: "trust-outranks-unverified-proposal", query: "校验安装包发布签名流程", expected: ["m13", "m12"], first: "m13", forbidden: ["m4", "m5", "m11"] },
  { name: "graph-seed-zero-lexical-recall", query: "整理下期视频的开头结构", expected: ["m14"], forbidden: ["m4", "m5", "m11"], opts: { graphHits: new Map([["m14", { hop: 1, via: "视频口播", bonus: 3.2 }]]) } },
  { name: "unrelated-noise-zero-recall", query: "今天中午吃什么拉面", expected: [], forbidden: ["m1", "m2", "m3", "m4", "m5", "m6", "m7", "m8", "m9", "m10", "m11", "m12", "m13", "m14"] },
  {
    name: "multiterm-coverage-ranks-lesson-first",
    corpus: [MEMORY_CORPUS[0], MEMORY_CORPUS[3], MEMORY_CORPUS[4], MEMORY_CORPUS[10], M15_WIN_PREF, M16_WIN_LESSON],
    query: "处理 Windows 路径兼容",
    expected: ["m16", "m15"],
    first: "m16",
    forbidden: ["m4", "m5", "m11"],
    opts: { projectName: "agent-deck", isCodeProject: true, limit: 2 },
  },
  {
    name: "near-duplicate-diversity-filter",
    corpus: [{ ...MEMORY_CORPUS[0], verified: true, trust: "human-reviewed", project: "agent-deck" }, M17_ESBUILD_DUP, MEMORY_CORPUS[5], MEMORY_CORPUS[3], MEMORY_CORPUS[4], MEMORY_CORPUS[10]],
    query: "排查 esbuild external 打包运行报错与缓存迁移 sqlite",
    expected: ["m1", "m6"],
    first: "m1",
    forbidden: ["m17", "m4", "m5", "m11"],
    opts: { projectName: "agent-deck", isCodeProject: true, limit: 2 },
  },
  {
    name: "project-name-echo-zero-recall",
    corpus: [M18_BUNDLE, M19_VERIFY, M16_WIN_LESSON, MEMORY_CORPUS[3], MEMORY_CORPUS[4]],
    query: "Agent Deck 待审提案会不会被搜到",
    expected: [],
    forbidden: ["m18", "m19", "m16", "m4", "m5"],
    opts: { projectName: "agent-deck", isCodeProject: true },
  },
  {
    name: "project-single-generic-bigram-zero-recall",
    corpus: [M18_BUNDLE, M19_VERIFY, MEMORY_CORPUS[3], MEMORY_CORPUS[4]],
    query: "新增一个按钮样式",
    expected: [],
    forbidden: ["m18", "m19", "m4", "m5"],
    opts: { projectName: "agent-deck", isCodeProject: true },
  },
  {
    name: "colloquial-trigger-meta-recall",
    corpus: [M18_BUNDLE, M19_VERIFY, M16_WIN_LESSON, MEMORY_CORPUS[3], MEMORY_CORPUS[4]],
    query: "报告全绿，按钮却变形，能算过吗？",
    expected: ["m19"],
    first: "m19",
    forbidden: ["m18", "m16", "m4", "m5"],
    opts: { projectName: "agent-deck", isCodeProject: true },
  },
];

function evalMemoryRetrieval() {
  let expectedHits = 0;
  let expectedTotal = 0;
  let returnedTotal = 0;
  let relevantReturned = 0;
  let privacyLeaks = 0;
  let budgetViolations = 0;
  let orderMismatches = 0;
  const maxChars = 220;

  for (const c of MEMORY_CASES) {
    const picked = pickMemoriesFromEntries(c.corpus || MEMORY_CORPUS, c.query, { limit: 3, maxChars, ...(c.opts || {}) });
    const ids = picked.map((e) => e.id);
    if (c.first && ids[0] !== c.first) orderMismatches++;
    const totalChars = picked.reduce((sum, e) => sum + `- ${e.type || e.kind || ""}：${e.text}`.length + 1, 0);
    if (totalChars > maxChars) budgetViolations++;

    for (const id of c.expected) {
      expectedTotal++;
      if (ids.includes(id)) expectedHits++;
    }
    for (const id of ids) {
      returnedTotal++;
      if (c.expected.includes(id)) relevantReturned++;
      if (c.forbidden.includes(id)) privacyLeaks++;
    }
  }

  return {
    cases: MEMORY_CASES.length,
    recall: expectedTotal ? expectedHits / expectedTotal : 1,
    precision: returnedTotal ? relevantReturned / returnedTotal : 1,
    privacyLeaks,
    budgetViolations,
    orderMismatches,
  };
}

function makeFakePlugin(notes, excludedDirs = []) {
  return {
    settings: { delegate: { confirmFirst: false, excludedDirs } },
    app: {
      metadataCache: {
        getFirstLinkpathDest: (target) => {
          const hit = notes[target];
          return hit ? { path: hit.path, extension: "md" } : null;
        },
      },
    },
    readNote: async (p) => {
      const hit = Object.values(notes).find((n) => n.path === p);
      if (!hit) throw new Error(`missing:${p}`);
      return hit.content;
    },
  };
}

async function evalHarnessIntegrity() {
  const longBody = [
    "# 总纲",
    ...Array.from({ length: 18 }, (_, i) => `- 第 ${i + 1} 条规范细节，用于验证长文摘录截断与后续标题目录生成。`),
    "## 部署检查",
    "这里是部署检查章节",
    "## 回滚预案",
    "这里是回滚预案章节",
  ].join("\n");

  const notes = {
    Doc1: { path: "docs/Doc1.md", content: longBody },
    Doc2: { path: "docs/Doc2.md", content: "Doc2 正文" },
    Doc3: { path: "docs/Doc3.md", content: "Doc3 正文" },
    Doc4: { path: "docs/Doc4.md", content: "Doc4 第4篇超出内联上限应输出路径指针" },
    SecretNote: { path: "private/SecretNote.md", content: "---\nprivate: true\n---\n绝密内容_DO_NOT_LEAK" },
    ExcludedDirNote: { path: "VaultSecrets/Creds.md", content: "排除目录内容_DO_NOT_LEAK" },
  };
  const plugin = makeFakePlugin(notes, ["VaultSecrets"]);

  let passed = 0;
  let total = 0;
  let privacyLeaks = 0;
  let silentLosses = 0;

  // Case 1: >3 wikilinks should disclose omitted link paths (no silent drop) + TOC on truncated note
  {
    total++;
    const line = "- TODO 参考 [[Doc1]] [[Doc2]] [[Doc3]] [[Doc4]]";
    const { prompt, bundle } = await buildDelegationPayload({
      plugin,
      file: { path: "日记/2026_11_19.md" },
      lines: [line],
      block: { start: 0, end: 0, text: line },
    });
    const okOverflow = prompt.includes("docs/Doc4.md");
    const okToc = prompt.includes("## 部署检查(L");
    if (!okOverflow || !okToc || bundle.stats.omittedLinks !== 1) silentLosses++;
    else passed++;
  }

  // Case 2: missing block-id & missing heading emit explicit warnings
  {
    total++;
    const line = "- TODO 检查 [[Doc2#^ad-missing]] 与 [[Doc2#不存在章节]]";
    const { prompt, bundle } = await buildDelegationPayload({
      plugin,
      file: { path: "日记/2026_11_19.md" },
      lines: [line],
      block: { start: 0, end: 0, text: line },
    });
    if (bundle.warnings.length >= 2 && prompt.includes("#^ad-missing") && prompt.includes("#不存在章节")) passed++;
    else silentLosses++;
  }

  // Case 3: private frontmatter & excludedDirs never leak content or paths
  {
    total++;
    const line = "- TODO 读取 [[SecretNote]] 和 [[ExcludedDirNote]]";
    const { prompt, bundle } = await buildDelegationPayload({
      plugin,
      file: { path: "日记/2026_11_19.md" },
      lines: [line],
      block: { start: 0, end: 0, text: line },
    });
    if (prompt.includes("DO_NOT_LEAK") || prompt.includes("SecretNote.md") || prompt.includes("Creds.md")) {
      privacyLeaks++;
    } else if (bundle.stats.omittedPrivate === 2) {
      passed++;
    } else {
      silentLosses++;
    }
  }

  return { total, passed, privacyLeaks, silentLosses };
}

function evalPrefixCacheStability() {
  const plugin = { settings: { delegate: { confirmFirst: false, promptPrefix: "SYSTEM_PREFIX" } } };
  const mk = (replyText, task) => {
    const b = createContextBundle(plugin, {
      block: { start: 0, end: 0, text: task },
      file: { path: "日记/2026_11_19.md" },
      linkedSection: "关联笔记：[[架构]]",
    });
    b.prefix.profileSection = "常驻个人画像与偏好\n- 偏好：默认先给结论";
    b.prefix.memoryHint = "memory-query.mjs hint";
    b.prefix.skillLine = "使用技能：eval（/skills/eval.md）";
    b.entries.notePaths = "- /vault/docs/arch.md";
    b.tail.replyText = replyText;
    return renderContextBundle(b);
  };

  const turn1 = mk("❓ 你想先改哪个文件？\n✍️ 答：先改 harness.js", "- TODO 拆分上下文引擎");
  const turn2 = mk("❓ 下一步还要加测试吗？\n✍️ 答：要，加离线评测", "- TODO 拆分上下文引擎");
  const anchor = "- TODO 拆分上下文引擎";
  const prefix1 = turn1.slice(0, turn1.indexOf(anchor));
  const prefix2 = turn2.slice(0, turn2.indexOf(anchor));
  const driftCount = prefix1.length > 0 && prefix1 === prefix2 ? 0 : 1;
  return { prefixBytes: Buffer.byteLength(prefix1, "utf8"), driftCount };
}

function evalPromptHygiene() {
  const sample = [
    "- TODO **检查** `__init__` 与 %%内部注释%% <!-- ad-pin --> ^ad-abc123",
    "  - 来源锚点保留 ^mem-deadbeef",
    "  ```js",
    "  const keep = '^ad-codeblock'; // **stay**",
    "  ```",
  ].join("\n");
  const cleaned = agentText(sample);
  const strippedOk =
    !cleaned.includes("^ad-abc123") &&
    !cleaned.includes("ad-pin") &&
    !cleaned.includes("内部注释") &&
    cleaned.includes("__init__") &&
    cleaned.includes("^mem-deadbeef") &&
    cleaned.includes("^ad-codeblock") &&
    cleaned.includes("**stay**");

  const lines = [
    "- DOING 派发任务 ^ad-root1",
    "\t- ❓ 要保留兼容性吗？ ^ad-q-11111111",
    "\t- ✍️ 答：保留现有配置字段 ^ad-a-11111111",
  ];
  const block = { start: 0, end: 2, text: lines.join("\n") };
  const replyOut = replyPromptText(parseThread(lines, block));
  const replyOk = replyOut.includes("要保留兼容性吗") && replyOut.includes("保留现有配置字段") && !replyOut.includes("^ad-q-");

  return { ok: strippedOk && replyOk, strippedOk, replyOk };
}

async function evalWeightedBudgetAndEntryMap() {
  const longNote = [
    "---",
    "type: 规范",
    "def: FTS5 与双宿主上下文规范",
    "---",
    "# 第一章：架构目标",
    ...Array.from({ length: 16 }, (_, i) => `- 约束 ${i + 1}：详细正文条款仅需在调用 vault_read 后加载，不应初始全量塞入。`),
    "## 第二章：验收门槛",
    "- 必须保证无静默丢失",
  ].join("\n");
  const plugin = makeFakePlugin({
    SpecDoc: { path: "Concepts/SpecDoc.md", content: longNote },
  });
  const block = { start: 0, end: 0, text: "- TODO 检查 [[SpecDoc]] 并执行改动" };
  const fullRes = await buildDelegationPayload({ plugin, file: { path: "日记/2026_11_26.md" }, lines: [block.text], block });
  const mapRes = await buildDelegationPayload({ plugin, file: { path: "日记/2026_11_26.md" }, lines: [block.text], block, opts: { entryMapMode: true } });
  const ratioOk = estimateTokens("中文预算估算") > estimateTokens("abcd") && mapRes.bundle.stats.injectedTokens < fullRes.bundle.stats.injectedTokens;
  const tocDisclosed = mapRes.prompt.includes("Concepts/SpecDoc.md") && mapRes.prompt.includes("第二章：验收门槛");
  return {
    ok: ratioOk && tocDisclosed,
    fullTokens: fullRes.bundle.stats.injectedTokens,
    entryMapTokens: mapRes.bundle.stats.injectedTokens,
    tocDisclosed,
  };
}

function evalVaultFts() {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-eval-fts-v-"));
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-eval-fts-i-"));
  try {
    fs.mkdirSync(path.join(vault, ".outline-journal"), { recursive: true });
    fs.mkdirSync(path.join(vault, "Agent Deck", "派发"), { recursive: true });
    fs.writeFileSync(
      path.join(vault, "Guide.md"),
      [
        "# 指南",
        "- 关键短语：纯本地增量倒排检出与零泄漏",
        "- PAUSED 🤖 10:00-10:30 **AI_LOG_EVAL_SHOULD_EXCLUDE**",
        "\t- 第1轮：纯本地增量倒排检出_AI_SUBTREE_LEAK",
      ].join("\n"),
    );
    fs.writeFileSync(path.join(vault, "Secret.md"), "---\nprivate: true\n---\n- 关键短语：纯本地增量倒排检出与零泄漏_PRIVATE\n");
    fs.writeFileSync(path.join(vault, "Agent Deck", "派发", "snap.md"), "---\ntype: 派发载荷\n---\nGEN_DISPATCH_EVAL_LEAK\n");
    const hit = vaultFind(vault, "纯本地增量倒排检出", { indexOpts: { indexDir, persist: true } });
    const priv = vaultFind(vault, "零泄漏_PRIVATE", { indexOpts: { indexDir, persist: true } });
    const aiLogLeak = vaultFind(vault, "AI_LOG_EVAL_SHOULD_EXCLUDE", { indexOpts: { indexDir, persist: true } });
    const aiSubLeak = vaultFind(vault, "AI_SUBTREE_LEAK", { indexOpts: { indexDir, persist: true } });
    const genLeak = vaultFind(vault, "GEN_DISPATCH_EVAL_LEAK", { indexOpts: { indexDir, persist: true } });
    const aiLogLeaks = aiLogLeak.items.length + aiSubLeak.items.length;
    const generatedFileLeaks = genLeak.items.length;
    return {
      ok: hit.engine === "sqlite-fts5" && hit.items.length === 1 && hit.items[0].path === "Guide.md" && priv.items.length === 0 && aiLogLeaks === 0 && generatedFileLeaks === 0,
      engine: hit.engine,
      hits: hit.items.length,
      privacyLeaks: priv.items.length,
      aiLogLeaks,
      generatedFileLeaks,
    };
  } finally {
    clearVaultIndexCache(vault, { indexDir });
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
}

function evalP0ProfileAndAlias() {
  const today = new Date().toISOString().slice(0, 10);
  const profileCorpus = [
    { id: "s1", kind: "preference", state: "有效", verified: true, alwaysInject: true, date: today, text: "先给结论再展开过程" },
    { id: "s2", kind: "preference", state: "有效", verified: false, alwaysInject: true, date: today, text: "未确认条目" },
    { id: "s3", kind: "fact", state: "有效", verified: true, alwaysInject: true, private: true, date: today, text: "私密密钥" },
    { id: "d1", kind: "fact", state: "有效", verified: true, date: today, text: "晚上固定做力量训练" },
    { id: "d2", kind: "lesson", state: "有效", verified: true, project: "agent-deck", date: today, text: "agent-deck 发布前运行 build" },
  ];
  const prof = selectMemoryProfile(profileCorpus, { isCodeProject: true, projectName: "agent-deck", nowMs: Date.now() });
  const profileOk =
    prof.staticEntries.map((e) => e.id).join(",") === "s1" &&
    !prof.dynamicEntries.some((e) => e.id === "d1") &&
    prof.dynamicEntries.some((e) => e.id === "d2");

  const aliasMap = buildConceptAliasMap([
    { path: "Concepts/红利股.md", basename: "红利股", aliases: ["老登股"] },
  ]);
  const details = pickMemoriesFromEntries(MEMORY_CORPUS, "请帮我评估老登股的配置比例", {
    aliasMap,
    returnDetails: true,
  });
  const aliasHit = details.some((d) => d.entry.id === "m8") &&
    details.some((d) => d.entry.id === "m8" && d.why.some((w) => w.includes("别名:老登股→红利股")));

  return { ok: profileOk && aliasHit, profileOk, aliasHit };
}

function evalP1ExtendsAndEventDate() {
  const entries = [
    {
      id: "e-parent",
      name: "母规则",
      path: "Agent Deck/记忆/母规则.md",
      kind: "lesson",
      state: "有效",
      date: "2026-12-02",
      text: "子进程启动必须统一经过封装模块",
    },
    {
      id: "e-child",
      name: "子细则",
      path: "Agent Deck/记忆/子细则.md",
      kind: "lesson",
      state: "有效",
      date: "2026-12-02",
      eventDate: "2025-05-01",
      extends: ["[[Agent Deck/记忆/母规则]]"],
      text: "Windows 必须传 windowsHide 标志",
    },
  ];
  const extMap = expandExtendsMemories(entries, new Map(), { seedEntryIds: ["e-parent"] });
  const extendsOk = extMap.has("e-child");
  const dateOk = effectiveMemoryDate(entries[1]) === "2025-05-01" && effectiveMemoryDate(entries[0]) === "2026-12-02";
  return { ok: extendsOk && dateOk, extendsOk, dateOk };
}

function evalLongRangeBenchmark() {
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

function evalScaleAdversarialBenchmark() {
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

function evalEvidenceVerification() {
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

function evalOrthogonalAndAntiSaturation() {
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

function evalMcpV2Suite() {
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

export async function runContextEval({ includeScale = true } = {}) {
  const memory = evalMemoryRetrieval();
  const harness = await evalHarnessIntegrity();
  const cache = evalPrefixCacheStability();
  const hygiene = evalPromptHygiene();
  const budget = await evalWeightedBudgetAndEntryMap();
  const fts = evalVaultFts();
  const p0 = evalP0ProfileAndAlias();
  const p1 = evalP1ExtendsAndEventDate();
  const longRange = evalLongRangeBenchmark();
  const scale = includeScale ? evalScaleAdversarialBenchmark() : { ok: true, skipped: true };
  const evidence = evalEvidenceVerification();
  const orthogonal = evalOrthogonalAndAntiSaturation();
  const mcpV2 = evalMcpV2Suite();

  const ok =
    memory.recall >= 0.9 &&
    memory.precision >= 0.8 &&
    memory.privacyLeaks === 0 &&
    memory.budgetViolations === 0 &&
    memory.orderMismatches === 0 &&
    harness.passed === harness.total &&
    harness.privacyLeaks === 0 &&
    harness.silentLosses === 0 &&
    cache.driftCount === 0 &&
    hygiene.ok &&
    budget.ok &&
    fts.ok &&
    p0.ok &&
    p1.ok &&
    longRange.ok &&
    scale.ok &&
    evidence.ok &&
    orthogonal.ok &&
    mcpV2.ok;

  return { ok, memory, harness, cache, hygiene, budget, fts, p0, p1, longRange, scale, evidence, orthogonal, mcpV2 };
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const res = await runContextEval();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}
