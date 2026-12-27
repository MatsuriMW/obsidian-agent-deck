import { formatGlossaryHistory, formatProjectGlossary, loadProjectGlossary, matchGlossary, withGlossaryAliases } from "./project-glossary.js";
// Pure Node CLI entry bundled into `scripts/memory-query.mjs`.
// Preserves all 6 memory verbs and adds 4 read-only Vault context verbs.

import fs from "node:fs";
import path from "node:path";
import { resolveVaultRoot } from "../infra/platform.js";
import { fileURLToPath } from "node:url";
import {
  MEMORY_DIR_DEFAULT,
  MEMORY_LOG_FILE,
  MEMORY_RULES_FILE,
  MEMORY_ARCHIVE_SUBDIR,
  STOP_LATIN,
  STOP_CJK,
  DATE_RE,
  rawTerms,
  terms,
  deriveProvenance,
  deriveTrustLevel,
  isMemoryStale,
  parseMemory,
  sourceLink,
  readPluginConfig,
  memoryDirOf,
  excludedDirsOf,
  resolveVault,
  classifyAnchorStatus,
  countArchivedMemories,
  loadMemories,
  buildMemoryProfile,
  formatProfile,
  searchMemories,
  inDateRange,
  buildIndexes,
  linkTarget,
  notePathOf,
  neighborsOf,
  graphOf,
  formatGraph,
  recentMemories,
  findMemory,
  formatEntry,
  formatRead,
  formatIndex,
  formatStats,
  proposeMemory,
  activeMemories,
  visibleMemories,
  withBudget,
} from "./memory-ops.js";
import {
  vaultFind,
  formatVaultFind,
  vaultOutline,
  formatVaultOutline,
  vaultRead,
  formatVaultRead,
  vaultRelated,
  formatVaultRelated,
  loadVaultAliasMap,
  resolveMemorySourceExcerpt,
  verifyMemoryCitations,
  formatCitationVerification,
} from "./vault-ops.js";
import {
  listHandoffProposals,
  proposeHandoff,
  writeTaskCheckpoint,
} from "./task-handoff.js";
import { assembleContextBrief } from "./context-assembler.js";
import { summarizeMcpTelemetry } from "./mcp-telemetry.js";
import {
  formatPublishPreview,
  planSharedMemoryPublish,
  publishSharedMemory,
} from "./shared-memory.js";
import {
  DSH_RECALL_HOOK_ID,
  installMcpClient,
  installRecallHook,
  listMcpClients,
  listRecallHookClients,
  uninstallMcpClient,
  uninstallRecallHook,
  verifyMcpHandshake,
} from "./mcp-clients.js";
import {
  DSH_HOOK_INJECT,
  applyDshRecallHook,
  runPromptRecall,
  runSessionStartRecall,
} from "./recall-hook.js";
import { isMainModule, resolvePluginScriptsDir } from "./config.js";
import { cx, resolveContextLang } from "./lang.js";

export const name = DSH_RECALL_HOOK_ID;
export const inject = DSH_HOOK_INJECT;
export const apply = applyDshRecallHook;

export {
  MEMORY_DIR_DEFAULT,
  MEMORY_LOG_FILE,
  MEMORY_RULES_FILE,
  MEMORY_ARCHIVE_SUBDIR,
  STOP_LATIN,
  STOP_CJK,
  DATE_RE,
  rawTerms,
  terms,
  deriveProvenance,
  deriveTrustLevel,
  isMemoryStale,
  parseMemory,
  sourceLink,
  readPluginConfig,
  memoryDirOf,
  excludedDirsOf,
  resolveVault,
  classifyAnchorStatus,
  countArchivedMemories,
  loadMemories,
  buildMemoryProfile,
  formatProfile,
  searchMemories,
  inDateRange,
  buildIndexes,
  linkTarget,
  notePathOf,
  neighborsOf,
  graphOf,
  formatGraph,
  recentMemories,
  findMemory,
  formatEntry,
  formatRead,
  formatIndex,
  formatStats,
  proposeMemory,
  vaultFind,
  formatVaultFind,
  vaultOutline,
  formatVaultOutline,
  vaultRead,
  formatVaultRead,
  vaultRelated,
  formatVaultRelated,
};

const usage = () =>
  [
    "用法：",
    '  node memory-query.mjs index [--kind K] [--project P] [--scope all|shared] [--k 30] [--vault /库根]',
    '  node memory-query.mjs glossary [关键词] --project P [--history] [--scope all|shared] [--vault /库根]',
    '  node memory-query.mjs profile [--project P] [--code] [--scope all|shared] [--vault /库根]',
    '  node memory-query.mjs search "关键词" [--k 5] [--kind K] [--project P] [--domain D] [--scope all|shared] [--verified] [--trust human|machine|user|ai] [--with-source] [--include-stale] [--all] [--vault /库根]',
    "  node memory-query.mjs graph <记忆文件名/ID/概念名> [--depth 2] [--scope all|shared] [--vault /库根]",
    "  node memory-query.mjs read <记忆文件名或ID> [--scope all|shared] [--vault /库根]",
    "  node memory-query.mjs recent [n] [--kind K] [--project P] [--scope all|shared] [--verified] [--trust human|machine|user|ai] [--vault /库根]",
    "  node memory-query.mjs stats [--scope all|shared] [--vault /库根]",
    "  node memory-query.mjs share-preview [--audience A] [--out /导出目录] [--note 相对路径.md] [--no-portable] [--vault /库根]",
    "  node memory-query.mjs share-publish [--audience A] [--out /导出目录] [--note 相对路径.md] [--no-portable] [--vault /库根]",
    '  node memory-query.mjs vault-find "关键词" [--k 8] [--domain D] [--type T] [--tag TG] [--no-fulltext] [--vault /库根]',
    "  node memory-query.mjs vault-outline <笔记名/路径> [--vault /库根]",
    "  node memory-query.mjs vault-read <笔记名/路径/#章节/#^块号> [--start N] [--lines 120] [--hash H] [--include-ai-logs] [--include-handoff] [--vault /库根]",
    "  node memory-query.mjs vault-related <笔记名/路径> [--k 8] [--vault /库根]",
    "  node memory-query.mjs context-brief [--cwd DIR] [--project P] [--task <ref>] [--query Q] [--mode bootstrap|index|recent|glossary] [--budget N] [--scope all|shared] [--vault /库根]",
    "  node memory-query.mjs memory-inspect <记忆ID/文件名/概念名> [--depth 2] [--scope all|shared] [--vault /库根]",
    "  node memory-query.mjs task-checkpoint --task <[[笔记#^块号]]> [--expected-revision N] [--idempotency-key K] [--constraint S] [--rejected S] [--agent A] [--cwd DIR] [--version V] [--deliverable P] [--done S] [--check S] [--next S] [--summary S] [--vault /库根]",
    "  node memory-query.mjs mcp-stats [--days 7] [--trace-dir DIR]",
    "  node memory-query.mjs handoff-propose --task <[[笔记#^块号]]> [--agent A] [--cwd DIR] [--version V] [--deliverable P] [--done S] [--check S] [--next S] [--summary S] [--vault /库根]",
    "  node memory-query.mjs handoff-list [--task <ref>] [--all] [--vault /库根]",
    "  node memory-query.mjs mcp-clients [--allow-write] [--vault /库根]",
    "  node memory-query.mjs mcp-install <客户端ID|all> [--allow-write] [--vault /库根]",
    "  node memory-query.mjs mcp-uninstall <客户端ID>",
    "  node memory-query.mjs hook <session-start|prompt-recall> [--cwd DIR] [--session SID] [--task-id ID] [--client ID] [--prompt TEXT] [--json] [--state-dir DIR] [--vault /库根]",
    "  node memory-query.mjs hook-status [--vault /库根]",
    "  node memory-query.mjs hook-install <dsh-desktop|dsh-acp|claude-code|all> [--vault /库根]",
    "  node memory-query.mjs hook-uninstall <dsh-desktop|dsh-acp|claude-code>",
  ].join("\n");

/** @param {string[]} argv @param {{ start?: any }} [opts] */
export function run(argv, { start } = {}) {
  const [verb, ...rest] = argv;
  const flags = {
    k: 5,
    kExplicit: false,
    depth: 2,
    vault: "",
    dir: "",
    since: "",
    until: "",
    kind: "",
    project: "",
    verified: false,
    includeStale: false,
    trust: "",
    all: false,
    includeProposed: false,
    domain: "",
    type: "",
    tag: "",
    start: 0,
    startChar: 0,
    lines: 120,
    hash: "",
    indexDir: "",
    configDir: "",
    lang: "",
    fulltext: true,
    allowWrite: false,
    includeAiLogs: false,
    includeHandoff: false,
    task: "",
    taskId: "",
    expectedRevision: undefined,
    idempotencyKey: "",
    constraints: [],
    rejectedApproaches: [],
    query: "",
    mode: "bootstrap",
    budgetChars: 0,
    days: 7,
    traceDir: "",
    agent: "",
    version: "",
    deliverables: [],
    done: [],
    checks: [],
    next: [],
    summary: "",
    withSource: false,
    history: false,
    scope: "all",
    audience: "",
    out: "",
    notes: [],
    portable: true,
    isCodeProject: null,
    cwd: "",
    session: "",
    client: "",
    prompt: "",
    stateDir: "",
    json: false,
  };
  const args = [];
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === "--k") { flags.k = Number(rest[++i]) || 5; flags.kExplicit = true; }
    else if (a === "--depth") flags.depth = Number(rest[++i]) || 2;
    else if (a === "--vault") flags.vault = rest[++i] || "";
    else if (a === "--since") flags.since = rest[++i] || "";
    else if (a === "--until") flags.until = rest[++i] || "";
    else if (a === "--kind") flags.kind = rest[++i] || "";
    else if (a === "--project") flags.project = rest[++i] || "";
    else if (a === "--lang") flags.lang = rest[++i] || "";
    else if (a === "--verified") flags.verified = true;
    else if (a === "--include-stale") flags.includeStale = true;
    else if (a === "--trust") flags.trust = rest[++i] || "";
    else if (a === "--all") flags.all = true;
    else if (a === "--include-proposed") flags.includeProposed = true;
    else if (a === "--no-fulltext") flags.fulltext = false;
    else if (a === "--allow-write") flags.allowWrite = true;
    else if (a === "--include-ai-logs") flags.includeAiLogs = true;
    else if (a === "--include-handoff") flags.includeHandoff = true;
    else if (a === "--task") flags.task = rest[++i] || "";
    else if (a === "--task-id") flags.taskId = rest[++i] || "";
    else if (a.startsWith("--task-id=")) flags.taskId = a.slice(10);
    else if (a === "--expected-revision") {
      const n = Number(rest[++i]);
      if (Number.isFinite(n)) flags.expectedRevision = n;
    }
    else if (a === "--idempotency-key") flags.idempotencyKey = rest[++i] || "";
    else if (a === "--constraint") flags.constraints.push(rest[++i] || "");
    else if (a === "--rejected") flags.rejectedApproaches.push(rest[++i] || "");
    else if (a === "--query") flags.query = rest[++i] || "";
    else if (a === "--mode") flags.mode = rest[++i] || "bootstrap";
    else if (a === "--budget") flags.budgetChars = Number(rest[++i]) || 0;
    else if (a === "--days") flags.days = Number(rest[++i]) || 7;
    else if (a === "--trace-dir") flags.traceDir = rest[++i] || "";
    else if (a === "--agent") flags.agent = rest[++i] || "";
    else if (a === "--version") flags.version = rest[++i] || "";
    else if (a === "--deliverable") flags.deliverables.push(rest[++i] || "");
    else if (a === "--done") flags.done.push(rest[++i] || "");
    else if (a === "--check") flags.checks.push(rest[++i] || "");
    else if (a === "--next") flags.next.push(rest[++i] || "");
    else if (a === "--summary") flags.summary = rest[++i] || "";
    else if (a === "--with-source") flags.withSource = true;
    else if (a === "--history") flags.history = true;
    else if (a === "--scope") flags.scope = rest[++i] || "";
    else if (a.startsWith("--scope=")) flags.scope = a.slice(8);
    else if (a === "--audience") flags.audience = rest[++i] || "";
    else if (a.startsWith("--audience=")) flags.audience = a.slice(11);
    else if (a === "--out") flags.out = rest[++i] || "";
    else if (a.startsWith("--out=")) flags.out = a.slice(6);
    else if (a === "--note") flags.notes.push(rest[++i] || "");
    else if (a.startsWith("--note=")) flags.notes.push(a.slice(7));
    else if (a === "--no-portable") flags.portable = false;
    else if (a === "--code") flags.isCodeProject = true;
    else if (a === "--cwd") flags.cwd = rest[++i] || "";
    else if (a === "--session") flags.session = rest[++i] || "";
    else if (a === "--client") flags.client = rest[++i] || "";
    else if (a.startsWith("--client=")) flags.client = a.slice(9);
    else if (a === "--prompt") flags.prompt = rest[++i] || "";
    else if (a === "--state-dir") flags.stateDir = rest[++i] || "";
    else if (a === "--json") flags.json = true;
    else if (a === "--domain") flags.domain = rest[++i] || "";
    else if (a === "--type") flags.type = rest[++i] || "";
    else if (a === "--tag") flags.tag = rest[++i] || "";
    else if (a === "--start") flags.start = Number(rest[++i]) || 0;
    else if (a === "--start-char") flags.startChar = Number(rest[++i]) || 0;
    else if (a === "--lines") flags.lines = Number(rest[++i]) || 120;
    else if (a === "--hash") flags.hash = rest[++i] || "";
    else if (a === "--index-dir") flags.indexDir = rest[++i] || "";
    else if (a === "--config-dir") flags.configDir = rest[++i] || "";
    else if (a.startsWith("--k=")) { flags.k = Number(a.slice(4)) || 5; flags.kExplicit = true; }
    else if (a.startsWith("--depth=")) flags.depth = Number(a.slice(8)) || 2;
    else if (a.startsWith("--vault=")) flags.vault = a.slice(8);
    else if (a.startsWith("--since=")) flags.since = a.slice(8);
    else if (a.startsWith("--until=")) flags.until = a.slice(8);
    else if (a.startsWith("--kind=")) flags.kind = a.slice(7);
    else if (a.startsWith("--project=")) flags.project = a.slice(10);
    else if (a.startsWith("--trust=")) flags.trust = a.slice(8);
    else if (a.startsWith("--domain=")) flags.domain = a.slice(9);
    else if (a.startsWith("--type=")) flags.type = a.slice(7);
    else if (a.startsWith("--tag=")) flags.tag = a.slice(6);
    else if (a.startsWith("--start=")) flags.start = Number(a.slice(8)) || 0;
    else if (a.startsWith("--start-char=")) flags.startChar = Number(a.slice(13)) || 0;
    else if (a.startsWith("--lines=")) flags.lines = Number(a.slice(8)) || 120;
    else if (a.startsWith("--hash=")) flags.hash = a.slice(7);
    else if (a.startsWith("--index-dir=")) flags.indexDir = a.slice(12);
    else if (a.startsWith("--config-dir=")) flags.configDir = a.slice(13);
    else args.push(a);
  }
  if (!verb || verb === "-h" || verb === "--help") return { code: verb ? 0 : 2, out: usage() };

  const resolveScriptSibling = (vaultRoot = "", filename = "memory-mcp.mjs") => {
    const sibling = path.join(path.dirname(fileURLToPath(import.meta.url)), filename);
    if (fs.existsSync(sibling)) return sibling;
    return vaultRoot ? path.join(resolvePluginScriptsDir(vaultRoot), filename) : "";
  };

  if (verb === "hook-uninstall") {
    const id = args[0] || "";
    if (!id) return { code: 2, out: usage() };
    try {
      const res = uninstallRecallHook(id);
      return { code: 0, out: res.removed ? `已关闭 Direct Recall Hook：${id}（${res.configPath}）` : `${id} 未开启 Hook，无需移除` };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }

  if (verb === "mcp-uninstall") {
    const id = args[0] || "";
    if (!id) return { code: 2, out: usage() };
    try {
      const res = uninstallMcpClient(id);
      return { code: 0, out: res.removed ? `已移除 ${id}（${res.configPath}）` : `${id} 未写入，无需移除` };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }

  if (verb === "mcp-stats") {
    const stats = summarizeMcpTelemetry({ traceDir: flags.traceDir, days: flags.days });
    if (flags.json) return { code: 0, out: JSON.stringify(stats, null, 2) };
    const pct = `${(stats.zeroHitRate * 100).toFixed(1)}%`;
    const lines = [
      `近 ${stats.days} 天 MCP / Hook 遥测：共 ${stats.totalCalls} 次调用 · 零召回 ${stats.zeroHitCount}（${pct}）· 平均输出 ${stats.avgOutputChars} 字`,
    ];
    const toolPairs = Object.entries(stats.byTool).sort((a, b) => b[1] - a[1]);
    if (toolPairs.length) lines.push(`按工具：${toolPairs.map(([k, v]) => `${k}(${v})`).join("、")}`);
    if (stats.topHitIds.length) lines.push(`Top 命中记忆：${stats.topHitIds.map((x) => `${x.id}(${x.count})`).join("、")}`);
    return { code: 0, out: lines.join("\n") };
  }

  const vault = flags.vault ? resolveVaultRoot(flags.vault) : resolveVault(start);
  if (!vault || !fs.existsSync(vault)) return { code: verb === "hook" ? 0 : 2, out: verb === "hook" ? "" : `找不到库根；用 --vault 指过来：${flags.vault || "(未给)"}` };

  const indexOpts = {
    ...(flags.indexDir ? { indexDir: flags.indexDir, persist: true } : {}),
    ...(flags.configDir ? { configDir: flags.configDir } : {}),
  };

  if (verb === "hook-status") {
    const queryScript = resolveScriptSibling(vault, "memory-query.mjs");
    const list = listRecallHookClients({ vaultPath: vault, queryScript, configDir: flags.configDir });
    const lines = list.map((c) => `- ${c.id} (${c.label}) [实验性]：${c.status}${c.detected ? "" : " [未检测到]"} — ${c.configPath}`);
    lines.push("说明：Direct Recall Hook 当前支持 DeepSeek Harness（Desktop / ACP）与 Claude Code。");
    return { code: 0, out: lines.join("\n") };
  }

  if (verb === "hook-install") {
    const target = args[0] || "";
    if (!target) return { code: 2, out: usage() };
    const queryScript = resolveScriptSibling(vault, "memory-query.mjs");
    const ids = target === "all"
      ? listRecallHookClients({ vaultPath: vault, queryScript, configDir: flags.configDir }).filter((c) => c.detected).map((c) => c.id)
      : [target];
    if (!ids.length) return { code: 1, out: "未检测到支持自动召回 Hook 的客户端配置目录" };
    try {
      const results = [];
      for (const id of ids) {
        const r = installRecallHook(id, { vaultPath: vault, queryScript, configDir: flags.configDir });
        results.push(`已为 ${r.label} 开启 Direct Recall Hook → ${r.configPath}（${r.restartHint}）`);
      }
      return { code: 0, out: results.join("\n") };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }

  if (verb === "hook") {
    const sub = args[0] || "";
    try {
      let stdinPayload = {};
      const hasCliInput = Boolean(flags.cwd || flags.session || flags.prompt);
      if (!hasCliInput && !process.stdin.isTTY) {
        try {
          const rawIn = fs.readFileSync(0, "utf8").trim();
          if (rawIn.startsWith("{")) stdinPayload = JSON.parse(rawIn);
        } catch { /* ignore invalid stdin */ }
      }
      const cwd = flags.cwd || String(stdinPayload.cwd || "");
      const sessionId = flags.session || String(stdinPayload.session_id || stdinPayload.sessionId || "");
      const taskId = flags.taskId || flags.task || String(stdinPayload.task_id || stdinPayload.taskId || "");
      const prompt = flags.prompt || String(stdinPayload.prompt || stdinPayload.message || "");
      const res = sub === "session-start"
        ? runSessionStartRecall({ vault, cwd, sessionId, taskId, configDir: flags.configDir, stateDir: flags.stateDir, traceDir: flags.traceDir, indexDir: flags.indexDir, client: flags.client || "" })
        : sub === "prompt-recall"
          ? runPromptRecall({ vault, cwd, sessionId, taskId, prompt, configDir: flags.configDir, stateDir: flags.stateDir, traceDir: flags.traceDir, indexDir: flags.indexDir, client: flags.client || "" })
          : { injected: false, text: "", memoryIds: [], mode: "unknown" };
      if (flags.json) return { code: 0, out: JSON.stringify(res) };
      return { code: 0, out: res.injected ? res.text : "" };
    } catch {
      return { code: 0, out: flags.json ? JSON.stringify({ injected: false, text: "" }) : "" };
    }
  }

  if (verb === "mcp-clients") {
    const mcpScript = resolveScriptSibling(vault);
    const list = listMcpClients({ vaultPath: vault, mcpScript, allowWrite: flags.allowWrite, configDir: flags.configDir });
    const lines = list.map((c) => `- ${c.id} (${c.label})：${c.status}${c.detected ? "" : " [未检测到]"} — ${c.configPath}`);
    return { code: 0, out: lines.join("\n") };
  }

  if (verb === "mcp-install") {
    const target = args[0] || "";
    if (!target) return { code: 2, out: usage() };
    const mcpScript = resolveScriptSibling(vault);
    const list = target === "all"
      ? listMcpClients({ vaultPath: vault, mcpScript, allowWrite: flags.allowWrite, configDir: flags.configDir }).filter((c) => c.detected).map((c) => c.id)
      : [target];
    if (!list.length) return { code: 1, out: "未检测到已安装的外部 MCP 客户端目录" };
    const results = [];
    for (const id of list) {
      const r = installMcpClient(id, { vaultPath: vault, mcpScript, allowWrite: flags.allowWrite, configDir: flags.configDir });
      results.push(`已写入 ${r.label} → ${r.configPath}（${r.restartHint}）`);
    }
    const hs = verifyMcpHandshake({ mcpScript, vaultPath: vault, allowWrite: flags.allowWrite, indexDir: flags.indexDir, configDir: flags.configDir });
    if (hs.ok) results.push(`握手校验通过：${hs.toolsCount} 个工具（${hs.latencyMs}ms）`);
    return { code: hs.ok ? 0 : 1, out: results.join("\n") };
  }

  if (verb === "vault-find") {
    const query = args.join(" ").trim();
    if (!query && !flags.domain && !flags.type && !flags.tag) return { code: 2, out: usage() };
    const k = flags.kExplicit ? flags.k : 8;
    const res = vaultFind(vault, query, { k, domain: flags.domain, type: flags.type, tag: flags.tag, fulltext: flags.fulltext, indexOpts });
    return { code: 0, out: formatVaultFind(res) };
  }

  if (verb === "vault-outline") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    const res = vaultOutline(vault, target, { indexOpts });
    return { code: res.ok ? 0 : 1, out: formatVaultOutline(res) };
  }

  if (verb === "vault-read") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    const res = vaultRead(vault, target, {
      startLine: flags.start,
      startChar: flags.startChar,
      maxLines: flags.lines,
      expectedHash: flags.hash,
      includeAiLogs: flags.includeAiLogs,
      includeHandoff: flags.includeHandoff,
      indexOpts,
    });
    return { code: res.ok ? 0 : 1, out: formatVaultRead(res) };
  }

  if (verb === "vault-related") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    const k = flags.kExplicit ? flags.k : 8;
    const res = vaultRelated(vault, target, { k, indexOpts });
    return { code: res.ok ? 0 : 1, out: formatVaultRelated(res) };
  }

  if (verb === "context-brief") {
    const brief = assembleContextBrief(vault, {
      cwd: flags.cwd,
      project: flags.project,
      taskRef: flags.task || flags.taskId,
      query: flags.query || args.join(" ").trim(),
      mode: flags.mode,
      scope: flags.scope,
      kind: flags.kind,
      trust: flags.trust,
      verifiedOnly: flags.verified,
      since: flags.since,
      until: flags.until,
      limit: flags.kExplicit ? flags.k : undefined,
      includeStale: flags.includeStale || flags.all,
      includeProposed: flags.includeProposed,
      includeInactive: flags.all,
      history: flags.history,
      budgetChars: flags.budgetChars || undefined,
      configDir: flags.configDir,
      indexDir: flags.indexDir,
      lang: flags.lang,
      indexOpts,
      aliasMapLoader: () => loadVaultAliasMap(vault, indexOpts),
      findVaultNotes: (q, k) => vaultFind(vault, q, { k, indexOpts }),
    });
    if (!brief.ok) return { code: 1, out: brief.error || cx(resolveContextLang({ lang: flags.lang, env: process.env }), "上下文装配失败", "Context assembly failed") };
    return { code: 0, out: flags.json ? JSON.stringify(brief, null, 2) : brief.text };
  }

  if (verb === "task-checkpoint") {
    try {
      const res = writeTaskCheckpoint(vault, {
        configDir: flags.configDir,
        taskRef: flags.task || args.join(" ").trim(),
        expectedRevision: flags.expectedRevision,
        idempotencyKey: flags.idempotencyKey,
        agent: flags.agent,
        cwd: flags.cwd,
        version: flags.version,
        constraints: flags.constraints,
        rejectedApproaches: flags.rejectedApproaches,
        deliverables: flags.deliverables,
        done: flags.done,
        checks: flags.checks,
        next: flags.next,
        summary: flags.summary,
      });
      if (!res.ok) {
        return { code: 1, out: `[${res.code}] 检查点版本冲突（期望=${res.expectedRevision}，当前=${res.currentRevision}）：${res.latestSummary || res.latestRelPath}` };
      }
      const tag = res.idempotent ? "命中幂等重放" : "已写入检查点";
      return { code: 0, out: `${tag}（status: proposed）：${res.relPath}（task_id=${res.taskId}, revision=${res.revision}, 交付状态：${res.deliveryStatus}）` };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }

  if (verb === "handoff-propose") {
    try {
      const res = proposeHandoff(vault, {
        configDir: flags.configDir,
        taskRef: flags.task || args.join(" ").trim(),
        expectedRevision: flags.expectedRevision,
        idempotencyKey: flags.idempotencyKey,
        agent: flags.agent,
        cwd: flags.cwd,
        version: flags.version,
        constraints: flags.constraints,
        rejectedApproaches: flags.rejectedApproaches,
        deliverables: flags.deliverables,
        done: flags.done,
        checks: flags.checks,
        next: flags.next,
        summary: flags.summary,
      });
      return {
        code: 0,
        out: `已写入交接提案（status: proposed）：${res.relPath}（task_id=${res.taskId}, revision=${res.revision}, 交付状态：${res.deliveryStatus}）`,
      };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }

  if (verb === "handoff-list") {
    const list = listHandoffProposals(vault, {
      configDir: flags.configDir,
      taskRef: flags.task || args.join(" ").trim(),
      includeApplied: Boolean(flags.all),
    });
    if (!list.length) return { code: 0, out: "当前没有匹配的交接提案。" };
    const lines = list.map((p, i) =>
      `${i + 1}. [${p.status}] ${p.relPath} · 任务：${p.taskRef || "(未填)"}${p.agent ? ` · ${p.agent}` : ""}${p.deliveryStatus ? ` · 交付：${p.deliveryStatus}` : ""}`);
    return { code: 0, out: lines.join("\n") };
  }

  const normScope = String(flags.scope || "all").trim().toLowerCase();
  if (normScope !== "all" && normScope !== "shared") {
    return { code: 2, out: `--scope 只支持 all 或 shared，收到的是：${flags.scope}` };
  }
  flags.scope = normScope;

  if (verb === "share-preview") {
    try {
      const plan = planSharedMemoryPublish(vault, {
        audience: flags.audience,
        externalDir: flags.out,
        extraNotePaths: flags.notes,
        portable: flags.portable,
        configDir: flags.configDir,
      });
      return { code: 0, out: formatPublishPreview(plan) };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }

  if (verb === "share-publish") {
    try {
      const res = publishSharedMemory(vault, {
        audience: flags.audience,
        externalDir: flags.out,
        extraNotePaths: flags.notes,
        portable: flags.portable,
        configDir: flags.configDir,
      });
      const tail = res.changed
        ? `\n已同步写入 ${res.written} 个文件，清理撤销 ${res.deleted} 个文件。`
        : "\n内容未变化，无需更新（幂等）。";
      return { code: 0, out: `${formatPublishPreview(res)}${tail}` };
    } catch (e) {
      return { code: 1, out: e?.message || String(e) };
    }
  }

  if (verb === "glossary") {
    if (!flags.project) return { code: 2, out: "请用 --project 指定项目" };
    const glossary = loadProjectGlossary(vault, flags.project, { configDir: flags.configDir });
    const query = args.join(" ");
    const out = flags.history
      ? formatGlossaryHistory(glossary, loadMemories(vault, { scope: flags.scope, configDir: flags.configDir }).entries, query)
      : formatProjectGlossary(glossary, matchGlossary(glossary, query), { maxChars: 6000, limit: 30 });
    return { code: 0, out: out || "这个项目没有匹配的可读术语。" };
  }

  for (const [flag, value] of [["--since", flags.since], ["--until", flags.until]]) {
    if (value && !DATE_RE.test(value)) return { code: 2, out: `${flag} 要写 YYYY-MM-DD，收到的是：${value}` };
  }
  if (flags.since && flags.until && flags.since > flags.until) return { code: 2, out: `--since 比 --until 晚：${flags.since} > ${flags.until}` };

  const includeArchived = flags.scope !== "shared" && Boolean(flags.all) && (verb === "search" || verb === "recent");
  const { dir, entries } = loadMemories(vault, { includeArchived, scope: flags.scope, configDir: flags.configDir });
  const all = flags.all
    ? entries.filter((e) => !e.private && (flags.includeProposed || String(e.status || "").trim().toLowerCase() !== "proposed"))
    : activeMemories(entries, { includeProposed: flags.includeProposed });
  const pool = all.filter((e) => inDateRange(e, flags));
  const dated = all.length - pool.length;
  const rangeNote = flags.since || flags.until
    ? `（时间过滤 ${flags.since || "…"} → ${flags.until || "…"}：${dated} 条不在区间或无日期，已排除）`
    : "";
  const indexes = buildIndexes(visibleMemories(entries, flags));
  const activeIndexes = buildIndexes(all);
  const extrasFor = (entry, { withSource = false } = {}) => ({
    supersedes: (entry.supersedes || []).map((id) => indexes.resolveRef(id) || id),
    supersededBy: indexes.supersededBy.get(entry.id) || indexes.supersededBy.get(entry.name) || [],
    extendsList: (entry.extends || []).map((id) => indexes.resolveRef(id) || id),
    extendedBy: activeIndexes.extendedBy?.get(entry.id) || activeIndexes.extendedBy?.get(entry.name) || [],
    neighbors: neighborsOf(pool, entry, { vault, limit: 2, indexes: activeIndexes, includeProposed: flags.includeProposed }),
    ...(withSource ? { sourceExcerpt: resolveMemorySourceExcerpt(vault, entry, { indexOpts }) } : {}),
  });

  if (verb === "index") {
    const cliLang = resolveContextLang({ lang: flags.lang, config: readPluginConfig(vault, { configDir: flags.configDir }), env: process.env });
    return { code: 0, out: formatIndex(pool, { kind: flags.kind, project: flags.project, limit: flags.k === 5 ? 30 : flags.k, lang: cliLang }) };
  }

  const hitStats = readPluginConfig(vault, { configDir: flags.configDir })?.dream?.hitStats || null;

  if (verb === "profile") {
    const profile = buildMemoryProfile(pool, { projectName: flags.project, isCodeProject: flags.isCodeProject, hitStats });
    const cliLang = resolveContextLang({ lang: flags.lang, config: readPluginConfig(vault, { configDir: flags.configDir }), env: process.env });
    return { code: 0, out: formatProfile(profile, { projectName: flags.project, lang: cliLang }) };
  }

  if (verb === "stats") {
    const archivedCount = flags.scope === "shared" ? 0 : countArchivedMemories(vault, { configDir: flags.configDir });
    const cliLang = resolveContextLang({ lang: flags.lang, config: readPluginConfig(vault, { configDir: flags.configDir }), env: process.env });
    return { code: 0, out: formatStats(entries, { vault, archivedCount, lang: cliLang }) };
  }

  if (verb === "memory-inspect") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    let allEntries = entries;
    let hit = findMemory(allEntries, dir, target, flags);
    if (!hit && flags.scope !== "shared") {
      allEntries = loadMemories(vault, { includeArchived: true, scope: flags.scope, configDir: flags.configDir }).entries;
      hit = findMemory(allEntries, dir, target, flags);
    }
    if (hit) {
      const readIndexes = buildIndexes(visibleMemories(allEntries, flags));
      const readExtras = {
        supersedes: (hit.supersedes || []).map((id) => readIndexes.resolveRef(id) || id),
        supersededBy: readIndexes.supersededBy.get(hit.id) || readIndexes.supersededBy.get(hit.name) || [],
        extendsList: (hit.extends || []).map((id) => readIndexes.resolveRef(id) || id),
        extendedBy: readIndexes.extendedBy?.get(hit.id) || readIndexes.extendedBy?.get(hit.name) || [],
        neighbors: neighborsOf(pool, hit, { vault, limit: 2, indexes: readIndexes, includeProposed: flags.includeProposed }),
      };
      const verification = formatCitationVerification(verifyMemoryCitations(vault, hit, { indexOpts }));
      return { code: 0, out: [formatRead(hit, { verification }), formatEntry(hit, [], readExtras).split("\n").slice(2).join("\n")].filter(Boolean).join("\n") };
    }
    return { code: 0, out: formatGraph(graphOf(allEntries, target, { vault, depth: flags.depth, includeProposed: flags.includeProposed })) };
  }

  if (verb === "graph") {
    const target = args.join(" ").trim();
    if (!target) return { code: 2, out: usage() };
    return { code: 0, out: formatGraph(graphOf(entries, target, { vault, depth: flags.depth, includeProposed: flags.includeProposed })) };
  }

  if (verb === "search") {
    const query = args.join(" ").trim();
    if (!query) return { code: 2, out: usage() };
    let aliasMap = null;
    try { aliasMap = loadVaultAliasMap(vault, indexOpts); } catch { aliasMap = null; }
    aliasMap = withGlossaryAliases(aliasMap, loadProjectGlossary(vault, flags.project, { configDir: flags.configDir }));
    const hits = searchMemories(pool, query, flags.k, {
      kind: flags.kind,
      project: flags.project,
      domain: flags.domain,
      isCodeProject: flags.isCodeProject,
      verifiedOnly: flags.verified,
      includeStale: flags.all || flags.includeStale,
      includeInactive: flags.all,
      includeProposed: flags.includeProposed,
      trust: flags.trust,
      aliasMap,
      hitStats,
    });
    if (!hits.length) {
      const scope = pool.length === all.length ? `可查 ${pool.length} 条有效记忆` : `时间过滤后还有 ${pool.length} 条（原 ${all.length} 条）`;
      return { code: 0, out: `没有匹配「${query}」的记忆（${scope}，目录：${dir}）。${rangeNote}` };
    }
    const blocks = hits.map((h, i) => `${i + 1}. ${formatEntry(h.entry, h.why, extrasFor(h.entry, { withSource: flags.withSource }))}`);
    return { code: 0, out: withBudget(blocks) + (rangeNote ? `\n${rangeNote}` : "") };
  }

  if (verb === "recent") {
    const n = Number(args[0]) || 10;
    const list = recentMemories(pool, n, {
      kind: flags.kind,
      project: flags.project,
      verifiedOnly: flags.verified,
      includeStale: flags.all || flags.includeStale,
      includeProposed: flags.includeProposed,
      trust: flags.trust,
    });
    if (!list.length) {
      const empty = all.length ? `这段时间里没有记忆（原 ${all.length} 条）` : "记忆库还是空的";
      return { code: 0, out: `${empty}（目录：${dir}）。${rangeNote}` };
    }
    return { code: 0, out: withBudget(list.map((e, i) => `${i + 1}. ${formatEntry(e, [], extrasFor(e))}`)) + (rangeNote ? `\n${rangeNote}` : "") };
  }

  if (verb === "read") {
    const target = args[0];
    if (!target) return { code: 2, out: usage() };
    let allEntries = entries;
    let hit = findMemory(allEntries, dir, target, flags);
    if (!hit && flags.scope !== "shared") {
      allEntries = loadMemories(vault, { includeArchived: true, scope: flags.scope, configDir: flags.configDir }).entries;
      hit = findMemory(allEntries, dir, target, flags);
    }
    if (!hit) return { code: 1, out: `找不到记忆：${target}（目录：${dir}）。先用 search 或 recent 取文件名。` };
    const readIndexes = buildIndexes(visibleMemories(allEntries, flags));
    const readExtras = {
      supersedes: (hit.supersedes || []).map((id) => readIndexes.resolveRef(id) || id),
      supersededBy: readIndexes.supersededBy.get(hit.id) || readIndexes.supersededBy.get(hit.name) || [],
      extendsList: (hit.extends || []).map((id) => readIndexes.resolveRef(id) || id),
      extendedBy: readIndexes.extendedBy?.get(hit.id) || readIndexes.extendedBy?.get(hit.name) || [],
      neighbors: neighborsOf(pool, hit, { vault, limit: 2, indexes: readIndexes, includeProposed: flags.includeProposed }),
    };
    const verification = formatCitationVerification(verifyMemoryCitations(vault, hit, { indexOpts }));
    return { code: 0, out: [formatRead(hit, { verification }), formatEntry(hit, [], readExtras).split("\n").slice(2).join("\n")].filter(Boolean).join("\n") };
  }

  return { code: 2, out: `不认识的动词：${verb}\n${usage()}` };
}

if (isMainModule(import.meta.url)) {
  const { code, out } = run(process.argv.slice(2));
  (code === 0 ? process.stdout : process.stderr).write(out + "\n");
  process.exitCode = code;
}
