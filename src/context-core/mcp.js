// Pure Node stdio MCP Server v2 bundled into `scripts/memory-mcp.mjs`.
// Exposes 6 read-only tools (+ 2 write tools under `--allow-write`), `memory-only` exposes 3 / 4 tools.

import fs from "node:fs";
import { resolveVaultRoot } from "../infra/platform.js";
import { isMainModule, mcpSettingsOf, readPluginConfig } from "./config.js";
import { assembleContextBrief, buildZeroHitRecovery, clampBudgetChars, resolveContextScope } from "./context-assembler.js";
import { mergeHitStats, readExternalHitStats, recordExternalHits, recordMcpCall } from "./mcp-telemetry.js";
import {
  DATE_RE,
  MEMORY_ID_RE,
  activeMemories,
  buildIndexes,
  findMemory,
  formatEntry,
  formatGraph,
  formatRead,
  graphOf,
  inDateRange,
  loadMemories,
  neighborsOf,
  proposeMemory,
  resolveVault,
  searchMemories,
  visibleMemories,
  withBudget,
} from "./memory-ops.js";
import { loadProjectGlossary, withGlossaryAliases } from "./project-glossary.js";
import { formatHandoffSection, listHandoffProposals, parseTaskHandoff, verifyDeliverables, writeTaskCheckpoint } from "./task-handoff.js";
import {
  formatCitationVerification,
  formatVaultFind,
  formatVaultOutline,
  formatVaultRead,
  formatVaultRelated,
  loadVaultAliasMap,
  resolveMemorySourceExcerpt,
  vaultFind,
  vaultOutline,
  vaultRead,
  vaultRelated,
  verifyMemoryCitations,
} from "./vault-ops.js";

const MCP_SERVER_VERSION = "30";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
const MAX_STDIO_HEADER_BYTES = 64 * 1024;
const MAX_STDIO_FRAME_BYTES = 4 * 1024 * 1024;

const SERVER_INSTRUCTIONS = "开工或接力先调 1 次 context_brief（传 cwd/task_ref）拉齐交接态、画像、术语与相关记忆。细查记忆用 memory_search，精读/核验/图谱用 memory_inspect，手写笔记用 vault_find / vault_read(outline|read) / vault_related。沉淀或纠错用 memory_propose（支持 supersedes），阶段收尾或换 Agent 前用 task_checkpoint。所有写入仅生成 status: proposed。";

const READ_ONLY_ANNOTATIONS = Object.freeze({
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const WRITE_IDEMPOTENT_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
});

const CHECKPOINT_ANNOTATIONS = Object.freeze({
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: false,
});

const MEMORY_TOOLS = [
  {
    name: "context_brief",
    description: "开工或恢复任务的一站式上下文入口：默认 bootstrap 1 轮返回当前 task_id 实盘交接态 + 常驻画像 + 命中术语 + 相关记忆 + 主题地图；也支持 mode=index/recent/glossary。",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        cwd: { type: "string", description: "当前项目工作目录（用于自动推导项目、领域与交接态）" },
        project: { type: "string", description: "限定或加权的项目名（可选）" },
        task_ref: { type: "string", description: "关联任务引用（如 [[笔记名#^块号]] 或 task_id）" },
        query: { type: "string", description: "当前任务意图或关键词（可选）" },
        mode: { type: "string", enum: ["bootstrap", "index", "recent", "glossary"], description: "默认 bootstrap；index=目录统计，recent=近期记忆，glossary=项目术语" },
        scope: { type: "string", enum: ["all", "shared"], description: "all=全部非私密记忆（默认）；shared=仅已发布的共享记忆层" },
        kind: { type: "string", enum: ["fact", "preference", "pattern", "lesson"], description: "按记忆类型过滤" },
        trust: { type: "string", enum: ["human", "machine", "user", "ai"], description: "按可信度过滤" },
        verified_only: { type: "boolean", description: "只看已人工确认的记忆" },
        since: { type: "string", description: "起始日期 YYYY-MM-DD" },
        until: { type: "string", description: "结束日期 YYYY-MM-DD" },
        limit: { type: "integer", minimum: 1, maximum: 60, description: "返回条数上限" },
        include_stale: { type: "boolean", description: "包含过复核期的记忆" },
        include_proposed: { type: "boolean", description: "包含待人工审阅的提案" },
        include_inactive: { type: "boolean", description: "包含已被替代/已归档的历史条目" },
        history: { type: "boolean", description: "glossary 模式下查看已批准变更历史" },
        budget_chars: { type: "integer", minimum: 400, maximum: 12000, description: "输出字符预算上限，默认 4800" },
      },
    },
  },
  {
    name: "memory_search",
    description: "按关键词检索 Agent Deck 长期记忆（支持中英文混合词、别名展开、自动项目→领域推导、强制预算裁剪与 Zero-Hit 自愈恢复提示）。",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词或短语" },
        k: { type: "integer", minimum: 1, maximum: 20, description: "返回条数上限，默认 5" },
        kind: { type: "string", enum: ["fact", "preference", "pattern", "lesson"] },
        project: { type: "string", description: "限定项目名" },
        domain: { type: "string", description: "按领域精确筛选，可用领域名或双链" },
        cwd: { type: "string", description: "当前项目工作目录（用于自动推导项目与领域）" },
        scope: { type: "string", enum: ["all", "shared"], description: "all=全部非私密记忆（默认）；shared=仅已发布的共享记忆层" },
        since: { type: "string", description: "起始日期 YYYY-MM-DD" },
        until: { type: "string", description: "结束日期 YYYY-MM-DD" },
        verified_only: { type: "boolean", description: "只看已人工确认的记忆" },
        trust: { type: "string", enum: ["human", "machine", "user", "ai"], description: "按可信度过滤" },
        with_source: { type: "boolean", description: "命中后附带原笔记对应块摘录" },
        include_stale: { type: "boolean", description: "包含已过复核截止期的记忆" },
        include_proposed: { type: "boolean", description: "包含待人工审阅的提案（默认不混入）" },
        include_inactive: { type: "boolean", description: "包含已被替代/已归档的历史条目" },
        budget_chars: { type: "integer", minimum: 400, maximum: 12000, description: "输出字符预算上限，默认 6000" },
      },
      required: ["query"],
    },
  },
  {
    name: "memory_inspect",
    description: "精读单条记忆或漫游概念图谱：传 m-* ID 或记忆文件名返回完整正文 + L0–L2 引文核验 + 取代/延伸链 + 邻域；传概念名返回 1–2 跳概念图谱。",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "记忆 ID（m-...）、记忆文件名，或概念/项目名" },
        depth: { type: "integer", minimum: 1, maximum: 2, description: "概念图谱遍历深度，默认 2" },
        scope: { type: "string", enum: ["all", "shared"], description: "all=全部非私密记忆（默认）；shared=仅已发布的共享记忆层" },
        include_proposed: { type: "boolean", description: "显式包含待人工审阅的提案" },
        budget_chars: { type: "integer", minimum: 400, maximum: 12000, description: "输出字符预算上限，默认 6000" },
      },
      required: ["ref"],
    },
  },
];

const VAULT_TOOLS = [
  {
    name: "vault_find",
    description: "按标题、aliases、def、domain、tags、章节与 SQLite FTS5 正文全文在全库用户笔记中定位入口（自动排除私密笔记、AI 自动记录与插件生成目录）。",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        query: { type: "string", description: "检索关键词、短语或笔记名" },
        k: { type: "integer", minimum: 1, maximum: 30, description: "返回条数上限，默认 8" },
        domain: { type: "string", description: "按 domain/category 过滤" },
        type: { type: "string", description: "按 frontmatter type 过滤" },
        tag: { type: "string", description: "按标签过滤（不含 #）" },
        fulltext: { type: "boolean", description: "是否启用 SQLite FTS5 正文全文检索（默认 true）" },
      },
      required: ["query"],
    },
  },
  {
    name: "vault_read",
    description: "读取全库非私密用户笔记大纲（mode=outline）或正文/章节/块号子树（mode=read，默认），支持分段、expected_hash 锚点漂移校验与 include_handoff。",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "笔记名、路径、[[笔记#章节]] 或 [[笔记#^块号]]" },
        mode: { type: "string", enum: ["read", "outline"], description: "read=读取正文（默认）；outline=仅返回标题树、属性摘要与锚点" },
        start_line: { type: "integer", minimum: 1, description: "从第几行起分段读取（1-based）" },
        start_char: { type: "integer", minimum: 0, description: "长行字符续读偏移（0-based）" },
        max_lines: { type: "integer", minimum: 10, maximum: 400, description: "单次最多返回行数，默认 120" },
        expected_hash: { type: "string", description: "派发时的 8 位锚点指纹，用于检测原文是否漂移" },
        include_ai_logs: { type: "boolean", description: "是否包含 AI 自动记录（默认 false）" },
        include_handoff: { type: "boolean", description: "是否保留交接子块并放行 流转/交接/、归档/对话/ 及旧目录（默认 false）" },
      },
      required: ["ref"],
    },
  },
  {
    name: "vault_related",
    description: "获取某篇用户笔记的一跳结构邻居（father / 推导 sons / domain / 强信号反链 / 出链）与关联 Dream 记忆。",
    annotations: READ_ONLY_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "笔记名、[[双链]] 或库内相对路径" },
        k: { type: "integer", minimum: 1, maximum: 20, description: "返回关联笔记上限，默认 8" },
      },
      required: ["ref"],
    },
  },
];

const PROPOSE_TOOL = {
  name: "memory_propose",
  description: "向 Agent Deck 记忆库提交一条待人工确认的候选记忆（status: proposed）。落盘前自动近似去重预警（含已拒绝条目），支持 supersedes / conflicts_with 纠正旧记忆。",
  annotations: WRITE_IDEMPOTENT_ANNOTATIONS,
  inputSchema: {
    type: "object",
    properties: {
      text: { type: "string", description: "一句完整精炼的记忆陈述（4-500字）" },
      kind: { type: "string", enum: ["fact", "preference", "pattern", "lesson"] },
      short_title: { type: "string", description: "10-18 字图谱短命题文件名（可选）" },
      project: { type: "string", description: "适用项目名（可选）" },
      project_link: { type: "string", description: "项目双链（如 [[Agent Deck]]）" },
      concepts: { type: "array", items: { type: "string" }, description: "关联概念双链列表" },
      extends: { type: "array", items: { type: "string" }, description: "给已有记忆补充细则时指向母记忆的双链或 ID" },
      supersedes: { type: "array", items: { type: "string" }, description: "本提案拟取代的过时记忆 ID 或双链" },
      conflicts_with: { type: "array", items: { type: "string" }, description: "存在冲突待裁决的记忆 ID 或双链" },
      event_date: { type: "string", description: "事件实际发生日期 YYYY-MM-DD（仅当与记录日不同时填）" },
      tags: { type: "array", items: { type: "string" }, description: "最多 5 个关键词标签" },
      description: { type: "string", description: "简短触发/适用条件说明（中英触发词利于检索）" },
      domain: { type: "string", description: "领域名，如 engineering / life / finance" },
      source: { type: "string", description: "来源说明或会话引用" },
      force: { type: "boolean", description: "确认已知悉近似预警后强制写入提案" },
    },
    required: ["text", "kind"],
  },
};

const TASK_CHECKPOINT_TOOL = {
  name: "task_checkpoint",
  description: "向 Agent Deck 流转/交接/ 原子写入一条 append-only 任务检查点（status: proposed）。支持 expected_revision 乐观锁、idempotency_key 重放幂等与硬约束/已否定方案留存。",
  annotations: CHECKPOINT_ANNOTATIONS,
  inputSchema: {
    type: "object",
    properties: {
      task_ref: { type: "string", description: "关联任务引用（如 [[笔记名#^块号]] 或库内相对路径）" },
      expected_revision: { type: "integer", minimum: 0, description: "乐观锁期望当前 revision（防多 Agent 并发静默覆写）" },
      idempotency_key: { type: "string", description: "幂等键（同任务重放返回既有检查点不升版本号）" },
      agent: { type: "string", description: "提交检查点的 Agent 名称或 ID" },
      cwd: { type: "string", description: "当前项目工作目录绝对路径" },
      version: { type: "string", description: "产物版本、分支或 commit 标识" },
      constraints: { type: "array", items: { type: "string" }, description: "必须保留的硬约束列表" },
      rejected_approaches: { type: "array", items: { type: "string" }, description: "已否定方案（避免下一棒重试）" },
      deliverables: { type: "array", items: { type: "string" }, description: "产物路径或 Markdown 链接列表" },
      done: { type: "array", items: { type: "string" }, description: "已完成事项列表" },
      checks: { type: "array", items: { type: "string" }, description: "已运行验证命令及真实结果" },
      next: { type: "array", items: { type: "string" }, description: "留给下一棒的待办事项" },
      summary: { type: "string", description: "简短检查点摘要（可选）" },
    },
    required: ["task_ref"],
  },
};

function mcpError(code, message, recovery = "", details = {}) {
  const lines = [`[${code}] ${message}`];
  if (recovery) lines.push(`恢复建议：${recovery}`);
  return {
    isError: true,
    content: [{ type: "text", text: lines.join("\n") }],
    structuredContent: { ok: false, code, ...details },
  };
}

function safeDecodeResourceSegment(raw) {
  try { return decodeURIComponent(String(raw || "")); } catch { return String(raw || ""); }
}

export function createMcpServer({
  vault = "",
  allowWrite = false,
  indexDir = "",
  configDir = "",
  traceDir = "",
  defaultScope = "all",
  serverVersion = MCP_SERVER_VERSION,
} = {}) {
  const pinnedShared = String(defaultScope || "").trim().toLowerCase() === "shared";
  let clientName = "";

  const resolveScope = (argScope) => (pinnedShared || String(argScope || "").trim().toLowerCase() === "shared" ? "shared" : "all");
  const resolveRoot = () => {
    const root = vault ? resolveVaultRoot(vault) : resolveVault();
    if (!root || !fs.existsSync(root)) throw new Error(`找不到 Vault 根目录：${vault || "(未指定)"}`);
    return root;
  };
  const resolveMcpCfg = () => {
    try { return mcpSettingsOf(resolveRoot(), { configDir }); } catch { /* fallback defaults */ }
    return { toolsMode: "all", allowWrite: false, excludeAiLogs: true, agentPrompt: "" };
  };
  const resolveTools = () => {
    const cfg = resolveMcpCfg();
    if (cfg.toolsMode === "memory-only") {
      return allowWrite ? [...MEMORY_TOOLS, PROPOSE_TOOL] : [...MEMORY_TOOLS];
    }
    const base = [...MEMORY_TOOLS, ...VAULT_TOOLS];
    return allowWrite ? [...base, PROPOSE_TOOL, TASK_CHECKPOINT_TOOL] : [...base];
  };
  const indexOpts = {
    ...(indexDir ? { indexDir, persist: true } : {}),
    ...(configDir ? { configDir } : {}),
    cacheTtlMs: 2500,
  };

  const tools = resolveTools();

  const handleToolCallCore = (name, args = {}) => {
    const root = resolveRoot();
    const mcpCfg = resolveMcpCfg();
    const effectiveScope = resolveScope(args.scope);
    const meta = { scope: effectiveScope, mode: String(args.mode || ""), project: String(args.project || ""), taskId: "", query: String(args.query || ""), hitIds: [], resultCount: 0, zeroHit: false, truncated: false, errorCode: "" };

    if ((name.startsWith("vault_") || name === "task_checkpoint") && mcpCfg.toolsMode === "memory-only") {
      meta.errorCode = "TOOL_DISABLED_BY_MODE";
      return { res: mcpError("TOOL_DISABLED_BY_MODE", `当前 MCP 工具范围设为「仅长期记忆 (memory_*)」，不可调用 ${name}。`, "如需检索全库笔记或写检查点，请在插件设置切换为「记忆 + 全库用户笔记」。"), meta };
    }

    if (name === "memory_propose") {
      if (!allowWrite) {
        meta.errorCode = "READ_ONLY_MODE";
        return { res: mcpError("READ_ONLY_MODE", "当前 MCP 服务处于只读模式，不可写入候选记忆。", "请使用 --allow-write 重启 MCP 服务。"), meta };
      }
      try {
        const res = proposeMemory(root, {
          ...args,
          shortTitle: args.short_title || "",
          projectLink: args.project_link || "",
          eventDate: args.event_date || "",
          extends: Array.isArray(args.extends) ? args.extends : [],
          supersedes: Array.isArray(args.supersedes) ? args.supersedes : [],
          conflictsWith: Array.isArray(args.conflicts_with) ? args.conflicts_with : [],
          force: Boolean(args.force),
          configDir,
        });
        if (res.similarWarning) {
          meta.errorCode = "SIMILAR_MEMORY_EXISTS";
          const list = (res.candidates || []).map((c) => `- ${c.id} [${c.state}] (jaccard=${c.jaccard}, contain=${c.containment})：${c.text}`).join("\n");
          return {
            res: mcpError(
              "SIMILAR_MEMORY_EXISTS",
              `检测到近似记忆（${res.rejected ? "含已拒绝条目" : "库内已存在相似条目"}），已暂停写入：\n${list}`,
              "若要纠正或取代旧记忆，请传 supersedes: [旧ID] 并附 force: true；若确为独立新知识，请显式传 force: true。",
              { candidates: res.candidates, rejected: Boolean(res.rejected) },
            ),
            meta,
          };
        }
        const msg = res.rejected
          ? `该记忆曾被人工拒绝（${res.entry.id}），跳过写入。`
          : res.duplicate
            ? `库内已存在相同记忆（${res.entry.id}），跳过写入。`
            : `已写入候选记忆（status: proposed，待用户审阅确认）：${res.path}`;
        meta.resultCount = res.created ? 1 : 0;
        if (res.id) meta.hitIds = [res.id];
        return { res: { content: [{ type: "text", text: msg }] }, meta };
      } catch (e) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: mcpError("INVALID_ARGUMENT", e?.message || String(e), "检查 text（4-500 字且不含 <>）与 kind 参数。"), meta };
      }
    }

    if (name === "task_checkpoint") {
      if (!allowWrite) {
        meta.errorCode = "READ_ONLY_MODE";
        return { res: mcpError("READ_ONLY_MODE", "当前 MCP 服务处于只读模式，不可写入任务检查点。", "请使用 --allow-write 重启 MCP 服务。"), meta };
      }
      try {
        const res = writeTaskCheckpoint(root, {
          configDir,
          taskRef: args.task_ref || "",
          expectedRevision: args.expected_revision,
          idempotencyKey: args.idempotency_key || "",
          agent: args.agent || clientName || "",
          cwd: args.cwd || "",
          version: args.version || "",
          constraints: args.constraints,
          rejectedApproaches: args.rejected_approaches,
          deliverables: args.deliverables,
          done: args.done,
          checks: args.checks,
          next: args.next,
          summary: args.summary || "",
        });
        if (!res.ok) {
          meta.errorCode = res.code || "REVISION_CONFLICT";
          return {
            res: mcpError(
              meta.errorCode,
              `任务 \`${res.taskId}\` 检查点版本冲突（期望 revision=${res.expectedRevision}，当前 revision=${res.currentRevision}）。${res.latestSummary ? `\n最新摘要：${res.latestSummary}` : ""}`,
              "请先调用 context_brief(task_ref=...) 读取最新检查点合并进展，再使用最新 expected_revision 重试。",
              { task_id: res.taskId, current_revision: res.currentRevision, latest_path: res.latestRelPath },
            ),
            meta,
          };
        }
        meta.taskId = res.taskId;
        meta.resultCount = 1;
        const tag = res.idempotent ? "命中幂等重放（未升版本号）" : "已写入新检查点";
        return {
          res: {
            content: [{ type: "text", text: `${tag}（status: proposed）：${res.relPath}（task_id=${res.taskId}, revision=${res.revision}, 交付状态：${res.deliveryStatus}）` }],
          },
          meta,
        };
      } catch (e) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: mcpError("INVALID_ARGUMENT", e?.message || String(e), "检查 task_ref 与至少一项有效检查点字段。"), meta };
      }
    }

    if (name === "context_brief") {
      const brief = assembleContextBrief(root, {
        cwd: args.cwd || "",
        project: args.project || "",
        taskRef: args.task_ref || "",
        query: args.query || "",
        mode: args.mode || "bootstrap",
        scope: effectiveScope,
        defaultScope,
        kind: args.kind || "",
        trust: args.trust || "",
        verifiedOnly: Boolean(args.verified_only),
        since: args.since || "",
        until: args.until || "",
        limit: args.limit,
        includeStale: Boolean(args.include_stale),
        includeProposed: Boolean(args.include_proposed),
        includeInactive: Boolean(args.include_inactive),
        history: Boolean(args.history),
        budgetChars: args.budget_chars,
        configDir,
        indexDir,
        indexOpts,
        aliasMapLoader: () => loadVaultAliasMap(root, indexOpts),
        findVaultNotes: (q, k) => vaultFind(root, q, { k, indexOpts }),
        toolsMode: mcpCfg.toolsMode,
      });
      meta.project = brief.scope?.projectName || meta.project;
      meta.taskId = brief.scope?.taskId || meta.taskId;
      meta.mode = String(args.mode || "bootstrap");
      if (!brief.ok) {
        meta.errorCode = brief.code || "INVALID_ARGUMENT";
        return { res: mcpError(meta.errorCode, brief.error || "上下文装配失败", "检查参数格式后重试。"), meta };
      }
      meta.hitIds = brief.hitIds;
      meta.resultCount = brief.stats.resultCount;
      meta.zeroHit = brief.zeroHit;
      meta.truncated = brief.truncated;
      return { res: { content: [{ type: "text", text: brief.text }] }, meta };
    }

    if (name === "vault_find") {
      const query = String(args.query || "").trim();
      if (!query && !args.domain && !args.type && !args.tag) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: mcpError("INVALID_ARGUMENT", "缺少参数 query", "请提供 query 或 domain/type/tag 筛选条件。"), meta };
      }
      const res = vaultFind(root, query, {
        k: Number(args.k) || 8,
        domain: args.domain || "",
        type: args.type || "",
        tag: args.tag || "",
        fulltext: args.fulltext !== false,
        indexOpts,
      });
      meta.resultCount = res.items?.length || 0;
      meta.zeroHit = meta.resultCount === 0;
      return { res: { content: [{ type: "text", text: formatVaultFind(res) }] }, meta };
    }

    if (name === "vault_read") {
      const ref = String(args.ref || "").trim();
      if (!ref) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: mcpError("INVALID_ARGUMENT", "缺少参数 ref", "请提供笔记名、[[双链]] 或库内相对路径。"), meta };
      }
      const readMode = String(args.mode || "read").trim().toLowerCase() === "outline" ? "outline" : "read";
      meta.mode = readMode;
      if (readMode === "outline") {
        const res = vaultOutline(root, ref, { indexOpts });
        if (!res.ok) {
          meta.errorCode = res.blockedPrivate ? "PRIVATE_BLOCKED" : "NOT_FOUND";
          return { res: mcpError(meta.errorCode, res.error || "无法生成大纲", res.blockedPrivate ? "隐私笔记禁止访问。" : "可先用 vault_find 确认笔记名。"), meta };
        }
        meta.resultCount = 1;
        return { res: { content: [{ type: "text", text: formatVaultOutline(res) }] }, meta };
      }
      const res = vaultRead(root, ref, {
        startLine: Number(args.start_line) || 0,
        startChar: Number(args.start_char) || 0,
        maxLines: Number(args.max_lines) || 120,
        expectedHash: String(args.expected_hash || ""),
        ...(args.include_ai_logs !== undefined ? { includeAiLogs: Boolean(args.include_ai_logs) } : {}),
        ...(args.include_handoff !== undefined ? { includeHandoff: Boolean(args.include_handoff) } : {}),
        indexOpts,
      });
      if (!res.ok) {
        const isAnchor = String(res.error || "").includes("锚点");
        meta.errorCode = res.blockedPrivate ? "PRIVATE_BLOCKED" : (isAnchor ? "ANCHOR_DRIFTED" : "NOT_FOUND");
        return { res: mcpError(meta.errorCode, res.error || "读取失败", res.blockedPrivate ? "隐私笔记禁止访问。" : (isAnchor ? "可先用 vault_read(mode=\"outline\") 查看最新标题与块锚。" : "可先用 vault_find 确认笔记路径。")), meta };
      }
      meta.resultCount = 1;
      meta.truncated = Boolean(res.truncated);
      return { res: { content: [{ type: "text", text: formatVaultRead(res) }] }, meta };
    }

    if (name === "vault_related") {
      const ref = String(args.ref || "").trim();
      if (!ref) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: mcpError("INVALID_ARGUMENT", "缺少参数 ref", "请提供笔记名、[[双链]] 或库内相对路径。"), meta };
      }
      const res = vaultRelated(root, ref, { k: Number(args.k) || 8, indexOpts });
      if (!res.ok) {
        meta.errorCode = res.blockedPrivate ? "PRIVATE_BLOCKED" : "NOT_FOUND";
        return { res: mcpError(meta.errorCode, res.error || "查询关联失败", res.blockedPrivate ? "隐私笔记禁止访问。" : "可先用 vault_find 确认笔记路径。"), meta };
      }
      meta.resultCount = res.items?.length || 0;
      meta.zeroHit = meta.resultCount === 0 && (res.memories?.length || 0) === 0;
      return { res: { content: [{ type: "text", text: formatVaultRelated(res) }] }, meta };
    }

    if (name === "memory_inspect") {
      const ref = String(args.ref || "").trim();
      if (!ref) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: mcpError("INVALID_ARGUMENT", "缺少参数 ref", "请传入记忆 ID（m-...）、文件名或概念名。"), meta };
      }
      const includeProposed = Boolean(args.include_proposed);
      const budgetChars = clampBudgetChars(args.budget_chars, 6000);
      let { dir, entries } = loadMemories(root, { scope: effectiveScope, configDir });
      let hit = findMemory(entries, dir, ref, { includeProposed });
      if (!hit && effectiveScope !== "shared") {
        entries = loadMemories(root, { includeArchived: true, scope: effectiveScope, configDir }).entries;
        hit = findMemory(entries, dir, ref, { includeProposed });
      }
      if (hit) {
        meta.mode = "read";
        meta.hitIds = [hit.id];
        meta.resultCount = 1;
        const visibleEntries = visibleMemories(entries, { includeProposed });
        const activeEntries = activeMemories(entries, { includeProposed });
        const readIndexes = buildIndexes(visibleEntries);
        const activeIdx = buildIndexes(activeEntries);
        const extras = {
          supersedes: (hit.supersedes || []).map((id) => readIndexes.resolveRef(id) || id),
          supersededBy: readIndexes.supersededBy.get(hit.id) || readIndexes.supersededBy.get(hit.name) || [],
          extendsList: (hit.extends || []).map((id) => readIndexes.resolveRef(id) || id),
          extendedBy: activeIdx.extendedBy?.get(hit.id) || activeIdx.extendedBy?.get(hit.name) || [],
          neighbors: neighborsOf(activeEntries, hit, { vault: root, limit: 2, indexes: activeIdx, includeProposed }),
        };
        const verification = formatCitationVerification(verifyMemoryCitations(root, hit, { indexOpts }));
        const rawOut = [formatRead(hit, { verification }), formatEntry(hit, [], extras).split("\n").slice(2).join("\n")].filter(Boolean).join("\n");
        const out = rawOut.length > budgetChars ? rawOut.slice(0, budgetChars - 18) + "\n…（已按 budget_chars 截断）" : rawOut;
        meta.truncated = out.length < rawOut.length;
        return { res: { content: [{ type: "text", text: out }] }, meta };
      }

      // Return explicit NOT_FOUND for memory IDs instead of falling through to concept graph
      if (MEMORY_ID_RE.test(ref)) {
        meta.errorCode = "NOT_FOUND";
        return { res: mcpError("NOT_FOUND", `找不到记忆：${ref}`, "确认记忆 ID 正确且未被设为 private 或不在当前 scope。"), meta };
      }

      // Concept/project graph fallback
      meta.mode = "graph";
      const depth = Number(args.depth) === 1 ? 1 : 2;
      const g = graphOf(entries, ref, { vault: root, depth, includeProposed });
      const rawOut = formatGraph(g);
      const out = rawOut.length > budgetChars ? rawOut.slice(0, budgetChars - 18) + "\n…（已按 budget_chars 截断）" : rawOut;
      const graphCount = (g?.hop1?.length || 0) + (g?.hop2?.length || 0);
      meta.resultCount = graphCount;
      meta.zeroHit = graphCount === 0;
      meta.truncated = out.length < rawOut.length;
      if (g?.hop1?.length) meta.hitIds = g.hop1.slice(0, 10).map((e) => e.id).filter(Boolean);
      return { res: { content: [{ type: "text", text: out }] }, meta };
    }

    if (name === "memory_search") {
      const query = String(args.query || "").trim();
      if (!query) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: mcpError("INVALID_ARGUMENT", "缺少参数 query", "请提供检索关键词。"), meta };
      }
      const since = String(args.since || "");
      const until = String(args.until || "");
      for (const [label, val] of [["since", since], ["until", until]]) {
        if (val && !DATE_RE.test(val)) {
          meta.errorCode = "INVALID_ARGUMENT";
          return { res: mcpError("INVALID_ARGUMENT", `${label} 格式需为 YYYY-MM-DD，收到：${val}`, "请使用 YYYY-MM-DD 日期格式。"), meta };
        }
      }
      const budgetChars = clampBudgetChars(args.budget_chars, 6000);
      const includeProposed = Boolean(args.include_proposed);
      const includeInactive = Boolean(args.include_inactive);
      const includeArchived = effectiveScope !== "shared" && includeInactive;
      const scopeInfo = resolveContextScope(root, {
        cwd: args.cwd || "",
        project: args.project || "",
        configDir,
        scope: effectiveScope,
        defaultScope,
      });
      meta.project = scopeInfo.projectName;
      const { entries } = loadMemories(root, { includeArchived, scope: effectiveScope, configDir });
      const active = activeMemories(entries, { includeProposed });
      const basePool = includeInactive ? visibleMemories(entries, { includeProposed }) : active;
      const pool = basePool.filter((e) => inDateRange(e, { since, until }));

      // Single index build per request
      const indexes = buildIndexes(visibleMemories(entries, { includeProposed }));
      const activeIdx = includeInactive ? buildIndexes(active) : indexes;

      const baseStats = readPluginConfig(root, { configDir })?.dream?.hitStats || null;
      const hitStats = mergeHitStats(baseStats, readExternalHitStats(root, { indexDir }));

      let aliasMap = null;
      try { aliasMap = loadVaultAliasMap(root, indexOpts); } catch { aliasMap = null; }
      aliasMap = withGlossaryAliases(aliasMap, scopeInfo.projectName ? loadProjectGlossary(root, scopeInfo.projectName, { configDir }) : null);

      const hits = searchMemories(pool, query, Number(args.k) || 5, {
        kind: args.kind || "",
        project: scopeInfo.projectName,
        domain: args.domain || "",
        domainName: scopeInfo.domainName,
        isCodeProject: scopeInfo.isCodeProject,
        verifiedOnly: Boolean(args.verified_only),
        includeStale: Boolean(includeInactive || args.include_stale),
        includeInactive,
        includeProposed,
        trust: args.trust || "",
        aliasMap,
        hitStats,
      });
      if (!hits.length) {
        meta.zeroHit = true;
        const recovery = buildZeroHitRecovery({
          query,
          entries,
          pool,
          filters: {
            kind: args.kind || "",
            project: scopeInfo.projectName,
            domain: args.domain || "",
            domainName: scopeInfo.domainName,
            isCodeProject: scopeInfo.isCodeProject,
            verifiedOnly: Boolean(args.verified_only),
            trust: args.trust || "",
            includeStale: Boolean(includeInactive || args.include_stale),
            includeInactive,
            includeProposed,
            since,
            until,
          },
          aliasMap,
          hitStats,
          findVaultNotes: (q, k) => vaultFind(root, q, { k, indexOpts }),
          toolsMode: mcpCfg.toolsMode,
        });
        return { res: { content: [{ type: "text", text: recovery.text }] }, meta };
      }

      const withSource = Boolean(args.with_source);
      const blocks = hits.map((h, i) => `${i + 1}. ${formatEntry(h.entry, h.why, {
        supersedes: (h.entry.supersedes || []).map((id) => indexes.resolveRef(id) || id),
        supersededBy: indexes.supersededBy.get(h.entry.id) || indexes.supersededBy.get(h.entry.name) || [],
        extendsList: (h.entry.extends || []).map((id) => indexes.resolveRef(id) || id),
        extendedBy: activeIdx.extendedBy?.get(h.entry.id) || activeIdx.extendedBy?.get(h.entry.name) || [],
        neighbors: neighborsOf(pool, h.entry, { vault: root, limit: 2, indexes: activeIdx, includeProposed }),
        ...(withSource ? { sourceExcerpt: resolveMemorySourceExcerpt(root, h.entry, { indexOpts }) } : {}),
      })}`);
      const out = withBudget(blocks, budgetChars);
      meta.hitIds = hits.map((h) => h.entry.id).filter(Boolean);
      meta.resultCount = hits.length;
      meta.truncated = out.includes("已省略");
      return { res: { content: [{ type: "text", text: out }] }, meta };
    }

    meta.errorCode = "NOT_FOUND";
    return { res: mcpError("NOT_FOUND", `未知工具：${name}`, "请调用 tools/list 查看当前可用工具。"), meta };
  };

  const handleToolCall = (name, args = {}) => {
    const t0 = Date.now();
    const { res, meta } = handleToolCallCore(String(name || ""), args || {});
    const latencyMs = Date.now() - t0;
    let outputChars = 0;
    if (Array.isArray(res?.content)) {
      for (const c of res.content) outputChars += String(c?.text || "").length;
    }
    recordMcpCall({
      source: "mcp",
      client: clientName,
      tool: name,
      mode: meta.mode,
      scope: meta.scope,
      project: meta.project,
      taskId: meta.taskId,
      query: meta.query,
      zeroHit: meta.zeroHit,
      resultCount: meta.resultCount,
      hitIds: meta.hitIds,
      outputChars,
      truncated: meta.truncated,
      latencyMs,
      errorCode: meta.errorCode,
    }, { traceDir });
    if (!res?.isError && meta.hitIds.length && name !== "memory_propose") {
      try {
        recordExternalHits(resolveRoot(), meta.hitIds, { indexDir, source: "mcp", tool: String(name || "") });
      } catch { /* fail-open */ }
    }
    return res;
  };

  const handleResourceRead = (uri) => {
    const root = resolveRoot();
    if (uri === "memory://index" || uri === "memory://profile") {
      const mode = uri === "memory://profile" ? "bootstrap" : "index";
      const brief = assembleContextBrief(root, { mode, scope: pinnedShared ? "shared" : "all", defaultScope, configDir, indexDir, indexOpts });
      const text = uri === "memory://profile" ? (brief.sections.profile || brief.text) : brief.text;
      return { contents: [{ uri, mimeType: "text/plain", text }] };
    }
    if (uri.startsWith("memory://project/")) {
      const project = safeDecodeResourceSegment(uri.slice("memory://project/".length));
      const brief = assembleContextBrief(root, { mode: "bootstrap", project, scope: pinnedShared ? "shared" : "all", defaultScope, configDir, indexDir, indexOpts });
      return { contents: [{ uri, mimeType: "text/plain", text: brief.text }] };
    }
    if (uri.startsWith("memory://glossary/")) {
      const project = safeDecodeResourceSegment(uri.slice("memory://glossary/".length));
      const brief = assembleContextBrief(root, { mode: "glossary", project, scope: pinnedShared ? "shared" : "all", defaultScope, configDir, indexDir, indexOpts });
      return { contents: [{ uri, mimeType: "text/plain", text: brief.text }] };
    }
    if (uri.startsWith("handoff://task/")) {
      if (pinnedShared || resolveMcpCfg().toolsMode === "memory-only") {
        return { contents: [{ uri, mimeType: "text/plain", text: "[TOOL_DISABLED_BY_MODE] shared 或 memory-only 模式下禁用本地任务交接检查点资源。" }] };
      }
      const taskRef = safeDecodeResourceSegment(uri.slice("handoff://task/".length));
      const list = listHandoffProposals(root, { taskRef, configDir });
      if (!list.length) return { contents: [{ uri, mimeType: "text/plain", text: `未找到任务 \`${taskRef}\` 的交接检查点。` }] };
      const latest = list[0];
      const parsed = parseTaskHandoff(latest.body || "");
      const verified = verifyDeliverables(parsed.deliverables, { cwd: latest.cwd, vaultPath: root });
      const text = [
        `任务检查点：\`${latest.taskId || latest.taskRef}\`（revision=${latest.revision} · status=${latest.status} · ${latest.relPath}）`,
        formatHandoffSection(parsed, { verified, prevAgent: latest.agent, prevCwd: latest.cwd }),
      ].filter(Boolean).join("\n");
      return { contents: [{ uri, mimeType: "text/plain", text }] };
    }
    return null;
  };

  const handleRequest = (msg) => {
    if (!msg || typeof msg !== "object") return null;
    const { id, method, params = {} } = msg;
    if (id === undefined || id === null) return null;

    const ok = (result) => ({ jsonrpc: "2.0", id, result });
    const err = (code, message) => ({ jsonrpc: "2.0", id, error: { code, message } });

    try {
      if (method === "initialize") {
        const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion.trim() : "";
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
        if (typeof params?.clientInfo?.name === "string") clientName = params.clientInfo.name.trim();
        return ok({
          protocolVersion,
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: "agent-deck-memory", version: String(serverVersion || MCP_SERVER_VERSION) },
          instructions: SERVER_INSTRUCTIONS,
        });
      }
      if (method === "ping") return ok({});
      if (method === "tools/list") return ok({ tools: resolveTools() });
      if (method === "tools/call") return ok(handleToolCall(params?.name, params?.arguments || {}));
      if (method === "resources/list") {
        return ok({
          resources: [
            { uri: "memory://index", name: "Agent Deck 记忆索引", description: "全部有效非私密长期记忆概览与统计", mimeType: "text/plain" },
            { uri: "memory://profile", name: "Agent Deck 常驻用户画像", description: "已人工确认的常驻偏好/原则与近 14 天活跃上下文", mimeType: "text/plain" },
          ],
        });
      }
      if (method === "resources/templates/list") {
        return ok({
          resourceTemplates: [
            { uriTemplate: "memory://project/{project}", name: "项目上下文简报", description: "指定项目的常驻画像、术语与记忆主题", mimeType: "text/plain" },
            { uriTemplate: "memory://glossary/{project}", name: "项目术语表", description: "指定项目的规范术语定义与别名", mimeType: "text/plain" },
            { uriTemplate: "handoff://task/{task_ref}", name: "任务最新检查点", description: "精确 task_id 匹配的实盘核验交接检查点", mimeType: "text/plain" },
          ],
        });
      }
      if (method === "resources/read") {
        const uri = String(params?.uri || "");
        const result = handleResourceRead(uri);
        if (!result) return err(-32602, `Unknown resource: ${uri}`);
        return ok(result);
      }
      if (method === "prompts/list") {
        return ok({
          prompts: [
            {
              name: "resume-task",
              description: "跨 Agent 接力续跑任务：拉齐检查点、硬约束与脏文件后继续推进",
              arguments: [
                { name: "task_ref", description: "任务引用或 task_id", required: true },
                { name: "cwd", description: "工作目录绝对路径", required: false },
              ],
            },
            {
              name: "distill-session",
              description: "会话收尾沉淀：提炼 1–3 条跨会话高价值候选记忆并经 memory_propose 提交",
              arguments: [{ name: "project", description: "关联项目名", required: false }],
            },
          ],
        });
      }
      if (method === "prompts/get") {
        const pName = String(params?.name || "");
        const pArgs = params?.arguments || {};
        if (pName === "resume-task") {
          const ref = String(pArgs.task_ref || "").trim();
          if (!ref) return err(-32602, "resume-task requires argument task_ref");
          const cwdHint = pArgs.cwd ? `, cwd: ${JSON.stringify(String(pArgs.cwd))}` : "";
          return ok({
            description: "接力续跑任务",
            messages: [{
              role: "user",
              content: {
                type: "text",
                text: `请先调用 \`context_brief({ task_ref: ${JSON.stringify(ref)}${cwdHint} })\` 读取最新检查点、硬约束、已否定方案、产物实盘状态与 Git 脏文件，核实后再基于已有进度继续执行，切勿重复已否定的方案。阶段结束时调用 \`task_checkpoint\` 更新检查点。`,
              },
            }],
          });
        }
        if (pName === "distill-session") {
          const proj = pArgs.project ? `（project=${JSON.stringify(String(pArgs.project))}）` : "";
          return ok({
            description: "会话收尾沉淀",
            messages: [{
              role: "user",
              content: {
                type: "text",
                text: `请回顾本次会话${proj}，仅提炼 1–3 条跨会话仍成立的硬结论、用户偏好或踩坑经验（不要记录一次性调试过程）。先用 \`memory_search\` 检查是否已有旧条目；如有过时记忆用 \`supersedes\` 指出，然后调用 \`memory_propose\` 提交待审提案。`,
              },
            }],
          });
        }
        return err(-32602, `Unknown prompt: ${pName}`);
      }
      return err(-32601, `Method not found: ${method}`);
    } catch (e) {
      return err(-32603, e?.message || String(e));
    }
  };

  return { tools, handleRequest };
}

function parseCliArgs(argv) {
  let vault = "";
  let allowWrite = false;
  let indexDir = "";
  let configDir = "";
  let traceDir = "";
  let defaultScope = "all";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--vault") vault = argv[++i] || "";
    else if (a.startsWith("--vault=")) vault = a.slice(8);
    else if (a === "--allow-write") allowWrite = true;
    else if (a === "--index-dir") indexDir = argv[++i] || "";
    else if (a.startsWith("--index-dir=")) indexDir = a.slice(12);
    else if (a === "--config-dir") configDir = argv[++i] || "";
    else if (a.startsWith("--config-dir=")) configDir = a.slice(13);
    else if (a === "--trace-dir") traceDir = argv[++i] || "";
    else if (a.startsWith("--trace-dir=")) traceDir = a.slice(12);
    else if (a === "--scope") defaultScope = argv[++i] || "all";
    else if (a.startsWith("--scope=")) defaultScope = a.slice(8);
  }
  return { vault, allowWrite, indexDir, configDir, traceDir, defaultScope };
}

export function startStdioLoop(server, input = process.stdin, output = process.stdout, { maxFrameBytes = MAX_STDIO_FRAME_BYTES } = {}) {
  let buf = Buffer.alloc(0);
  let frameMode = "auto";
  let droppingOversized = false;

  const send = (payload) => {
    if (!payload) return;
    const json = JSON.stringify(payload);
    if (frameMode === "lsp") {
      const body = Buffer.from(json, "utf8");
      output.write(`Content-Length: ${body.length}\r\n\r\n`);
      output.write(body);
    } else {
      output.write(json + "\n");
    }
  };

  const isLspHeaderStart = (head) => /^(?:Content-Length|Content-Type)\s*:/i.test(head);

  const pump = () => {
    for (;;) {
      if (!buf.length) return;
      const headStr = buf.subarray(0, Math.min(buf.length, 128)).toString("utf8");
      if (isLspHeaderStart(headStr)) {
        frameMode = "lsp";
        const sep = buf.indexOf("\r\n\r\n");
        if (sep < 0) {
          if (buf.length > MAX_STDIO_HEADER_BYTES) {
            buf = Buffer.alloc(0);
            send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "MCP header too large" } });
          }
          return;
        }
        const header = buf.subarray(0, sep).toString("utf8");
        const m = /Content-Length:\s*(\d+)/i.exec(header);
        if (!m) { buf = buf.subarray(sep + 4); continue; }
        const len = Number(m[1]);
        if (!Number.isSafeInteger(len) || len < 0 || len > maxFrameBytes) {
          buf = Buffer.alloc(0);
          send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `MCP frame exceeds ${maxFrameBytes} bytes` } });
          return;
        }
        const bodyStart = sep + 4;
        if (buf.length < bodyStart + len) return;
        const raw = buf.subarray(bodyStart, bodyStart + len).toString("utf8");
        buf = buf.subarray(bodyStart + len);
        try {
          const res = server.handleRequest(JSON.parse(raw));
          if (res) send(res);
        } catch (e) {
          send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: e?.message || "Parse error" } });
        }
        continue;
      }
      const nl = buf.indexOf("\n");
      if (nl < 0) {
        if (buf.length > maxFrameBytes) {
          buf = Buffer.alloc(0);
          droppingOversized = true;
          send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `MCP line exceeds ${maxFrameBytes} bytes` } });
        }
        return;
      }
      if (droppingOversized) {
        buf = buf.subarray(nl + 1);
        droppingOversized = false;
        continue;
      }
      if (nl > maxFrameBytes) {
        buf = buf.subarray(nl + 1);
        send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `MCP line exceeds ${maxFrameBytes} bytes` } });
        continue;
      }
      if (frameMode === "auto") frameMode = "jsonl";
      const line = buf.subarray(0, nl).toString("utf8").trim();
      buf = buf.subarray(nl + 1);
      if (!line) continue;
      try {
        const res = server.handleRequest(JSON.parse(line));
        if (res) send(res);
      } catch (e) {
        send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: e?.message || "Parse error" } });
      }
    }
  };

  input.on("data", (chunk) => {
    const part = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk, "utf8");
    if (droppingOversized) {
      const nl = part.indexOf("\n");
      if (nl < 0) return;
      buf = Buffer.from(part.subarray(nl + 1));
      droppingOversized = false;
      pump();
      return;
    }
    if (buf.length + part.length > maxFrameBytes + MAX_STDIO_HEADER_BYTES && !part.includes("\n") && !part.includes("\r\n\r\n")) {
      const headStr = (buf.length ? buf : part).subarray(0, 128).toString("utf8");
      buf = Buffer.alloc(0);
      if (!isLspHeaderStart(headStr)) droppingOversized = true;
      send({ jsonrpc: "2.0", id: null, error: { code: -32600, message: `MCP frame exceeds ${maxFrameBytes} bytes` } });
      return;
    }
    buf = buf.length ? Buffer.concat([buf, part]) : part;
    pump();
  });
}

if (isMainModule(import.meta.url)) {
  const opts = parseCliArgs(process.argv.slice(2));
  const server = createMcpServer(opts);
  startStdioLoop(server);
}
