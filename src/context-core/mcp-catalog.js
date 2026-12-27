// Bilingual (zh / en) MCP instructions, tool schemas, resources, and prompt templates.
// Pure Node module for src/context-core/ (zero Obsidian / Electron / i18n imports).

import { cx } from "./lang.js";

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

export function buildMcpInstructions(lang = "zh") {
  return cx(
    lang,
    "开工或接力先调 1 次 context_brief（传 cwd/task_ref）拉齐交接态、画像、术语与相关记忆。细查记忆用 memory_search，精读/核验/图谱用 memory_inspect，手写笔记用 vault_find / vault_read(outline|read) / vault_related。沉淀或纠错用 memory_propose（支持 supersedes），阶段收尾或换 Agent 前用 task_checkpoint。所有写入仅生成 status: proposed。",
    "Start or resume work by calling context_brief once (with cwd/task_ref) to load handoff state, profile, glossary, and relevant memories. Use memory_search for focused lookups, memory_inspect for full reads/citations/graph, and vault_find / vault_read(outline|read) / vault_related for user notes. Use memory_propose (with supersedes) to propose or correct memories, and task_checkpoint before wrapping up or handing off. All writes create status: proposed entries only.",
  );
}

export function buildMemoryTools(lang = "zh") {
  const t = (zh, en) => cx(lang, zh, en);
  return [
    {
      name: "context_brief",
      description: t(
        "开工或恢复任务的一站式上下文入口：默认 bootstrap 1 轮返回当前 task_id 实盘交接态 + 常驻画像 + 命中术语 + 相关记忆 + 主题地图；也支持 mode=index/recent/glossary。",
        "One-shot context entry for starting or resuming work: default mode=bootstrap returns the current task_id handoff state, static profile, matched glossary terms, relevant memories, and topic map; also supports mode=index/recent/glossary.",
      ),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        type: "object",
        properties: {
          cwd: { type: "string", description: t("当前项目工作目录（用于自动推导项目、领域与交接态）", "Current working directory (used to infer project, domain, and handoff state)") },
          project: { type: "string", description: t("限定或加权的项目名（可选）", "Optional project name to filter or boost") },
          task_ref: { type: "string", description: t("关联任务引用（如 [[笔记名#^块号]] 或 task_id）", "Task reference (e.g. [[Note#^blockId]] or task_id)") },
          query: { type: "string", description: t("当前任务意图或关键词（可选）", "Optional intent or keywords for the current task") },
          mode: { type: "string", enum: ["bootstrap", "index", "recent", "glossary"], description: t("默认 bootstrap；index=目录统计，recent=近期记忆，glossary=项目术语", "Default bootstrap; index=summary stats, recent=latest memories, glossary=project terms") },
          scope: { type: "string", enum: ["all", "shared"], description: t("all=全部非私密记忆（默认）；shared=仅已发布的共享记忆层", "all=all non-private memories (default); shared=published shared memories only") },
          kind: { type: "string", enum: ["fact", "preference", "pattern", "lesson"], description: t("按记忆类型过滤", "Filter by memory kind") },
          trust: { type: "string", enum: ["human", "machine", "user", "ai"], description: t("按可信度过滤", "Filter by trust level") },
          verified_only: { type: "boolean", description: t("只看已人工确认的记忆", "Return human-verified memories only") },
          since: { type: "string", description: t("起始日期 YYYY-MM-DD", "Start date YYYY-MM-DD") },
          until: { type: "string", description: t("结束日期 YYYY-MM-DD", "End date YYYY-MM-DD") },
          limit: { type: "integer", minimum: 1, maximum: 60, description: t("返回条数上限", "Max number of items") },
          include_stale: { type: "boolean", description: t("包含过复核期的记忆", "Include memories past review date") },
          include_proposed: { type: "boolean", description: t("包含待人工审阅的提案", "Include unreviewed status: proposed entries") },
          include_inactive: { type: "boolean", description: t("包含已被替代/已归档的历史条目", "Include superseded or archived entries") },
          history: { type: "boolean", description: t("glossary 模式下查看已批准变更历史", "In glossary mode, show approved change history") },
          budget_chars: { type: "integer", minimum: 400, maximum: 12000, description: t("输出字符预算上限，默认 4800", "Max output characters (default 4800)") },
        },
      },
    },
    {
      name: "memory_search",
      description: t(
        "按关键词检索 Agent Deck 长期记忆（支持中英文混合词、别名展开、自动项目→领域推导、强制预算裁剪与 Zero-Hit 自愈恢复提示）。",
        "Search Agent Deck long-term memories by keyword (bilingual queries, alias expansion, project-to-domain inference, strict character budget, and zero-hit recovery hints).",
      ),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: t("检索关键词或短语", "Search keywords or phrase") },
          k: { type: "integer", minimum: 1, maximum: 20, description: t("返回条数上限，默认 5", "Max results (default 5)") },
          kind: { type: "string", enum: ["fact", "preference", "pattern", "lesson"] },
          project: { type: "string", description: t("限定项目名", "Restrict to project name") },
          domain: { type: "string", description: t("按领域精确筛选，可用领域名或双链", "Filter strictly by domain name or wikilink") },
          cwd: { type: "string", description: t("当前项目工作目录（用于自动推导项目与领域）", "Current working directory (used to infer project and domain)") },
          scope: { type: "string", enum: ["all", "shared"], description: t("all=全部非私密记忆（默认）；shared=仅已发布的共享记忆层", "all=all non-private memories (default); shared=published shared memories only") },
          since: { type: "string", description: t("起始日期 YYYY-MM-DD", "Start date YYYY-MM-DD") },
          until: { type: "string", description: t("结束日期 YYYY-MM-DD", "End date YYYY-MM-DD") },
          verified_only: { type: "boolean", description: t("只看已人工确认的记忆", "Return human-verified memories only") },
          trust: { type: "string", enum: ["human", "machine", "user", "ai"], description: t("按可信度过滤", "Filter by trust level") },
          with_source: { type: "boolean", description: t("命中后附带原笔记对应块摘录", "Attach matching excerpts from source notes") },
          include_stale: { type: "boolean", description: t("包含已过复核截止期的记忆", "Include memories past review date") },
          include_proposed: { type: "boolean", description: t("包含待人工审阅的提案（默认不混入）", "Include unreviewed proposed entries (excluded by default)") },
          include_inactive: { type: "boolean", description: t("包含已被替代/已归档的历史条目", "Include superseded or archived entries") },
          budget_chars: { type: "integer", minimum: 400, maximum: 12000, description: t("输出字符预算上限，默认 6000", "Max output characters (default 6000)") },
        },
        required: ["query"],
      },
    },
    {
      name: "memory_inspect",
      description: t(
        "精读单条记忆或漫游概念图谱：传 m-* ID 或记忆文件名返回完整正文 + L0–L2 引文核验 + 取代/延伸链 + 邻域；传概念名返回 1–2 跳概念图谱。",
        "Inspect a single memory or explore the concept graph: pass an m-* ID or filename for full body, L0–L2 citation check, supersedes/extends chain, and neighbors; pass a concept name for a 1–2 hop graph.",
      ),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        type: "object",
        properties: {
          ref: { type: "string", description: t("记忆 ID（m-...）、记忆文件名，或概念/项目名", "Memory ID (m-...), filename, or concept/project name") },
          depth: { type: "integer", minimum: 1, maximum: 2, description: t("概念图谱遍历深度，默认 2", "Graph traversal depth (default 2)") },
          scope: { type: "string", enum: ["all", "shared"], description: t("all=全部非私密记忆（默认）；shared=仅已发布的共享记忆层", "all=all non-private memories (default); shared=published shared memories only") },
          include_proposed: { type: "boolean", description: t("显式包含待人工审阅的提案", "Include unreviewed proposed entries") },
          budget_chars: { type: "integer", minimum: 400, maximum: 12000, description: t("输出字符预算上限，默认 6000", "Max output characters (default 6000)") },
        },
        required: ["ref"],
      },
    },
  ];
}

export function buildVaultTools(lang = "zh") {
  const t = (zh, en) => cx(lang, zh, en);
  return [
    {
      name: "vault_find",
      description: t(
        "按标题、aliases、def、domain、tags、章节与 SQLite FTS5 正文全文在全库用户笔记中定位入口（自动排除私密笔记、AI 自动记录与插件生成目录）。",
        "Locate user notes across the vault by title, aliases, def, domain, tags, headings, and SQLite FTS5 full text (excludes private notes, AI auto-logs, and generated folders).",
      ),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: t("检索关键词、短语或笔记名", "Search keywords, phrase, or note title") },
          k: { type: "integer", minimum: 1, maximum: 30, description: t("返回条数上限，默认 8", "Max results (default 8)") },
          domain: { type: "string", description: t("按 domain/category 过滤", "Filter by domain/category") },
          type: { type: "string", description: t("按 frontmatter type 过滤", "Filter by frontmatter type") },
          tag: { type: "string", description: t("按标签过滤（不含 #）", "Filter by tag (without #)") },
          fulltext: { type: "boolean", description: t("是否启用 SQLite FTS5 正文全文检索（默认 true）", "Enable SQLite FTS5 body search (default true)") },
        },
        required: ["query"],
      },
    },
    {
      name: "vault_read",
      description: t(
        "读取全库非私密用户笔记大纲（mode=outline）或正文/章节/块号子树（mode=read，默认），支持分段、expected_hash 锚点漂移校验与 include_handoff。",
        "Read the outline (mode=outline) or body/section/block subtree (mode=read, default) of non-private vault notes, supporting pagination, expected_hash drift detection, and include_handoff.",
      ),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        type: "object",
        properties: {
          ref: { type: "string", description: t("笔记名、路径、[[笔记#章节]] 或 [[笔记#^块号]]", "Note name, path, [[Note#Heading]], or [[Note#^blockId]]") },
          mode: { type: "string", enum: ["read", "outline"], description: t("read=读取正文（默认）；outline=仅返回标题树、属性摘要与锚点", "read=body (default); outline=headings, frontmatter summary, and anchors only") },
          start_line: { type: "integer", minimum: 1, description: t("从第几行起分段读取（1-based）", "Start line for pagination (1-based)") },
          start_char: { type: "integer", minimum: 0, description: t("长行字符续读偏移（0-based）", "Character offset for long lines (0-based)") },
          max_lines: { type: "integer", minimum: 10, maximum: 400, description: t("单次最多返回行数，默认 120", "Max lines per call (default 120)") },
          expected_hash: { type: "string", description: t("派发时的 8 位锚点指纹，用于检测原文是否漂移", "8-char anchor hash to detect source drift") },
          include_ai_logs: { type: "boolean", description: t("是否包含 AI 自动记录（默认 false）", "Include AI auto-logs (default false)") },
          include_handoff: { type: "boolean", description: t("是否保留交接子块并放行 流转/交接/、归档/对话/ 及旧目录（默认 false）", "Keep handoff blocks and allow handoff/archive directories (default false)") },
        },
        required: ["ref"],
      },
    },
    {
      name: "vault_related",
      description: t(
        "获取某篇用户笔记的一跳结构邻居（father / 推导 sons / domain / 强信号反链 / 出链）与关联 Dream 记忆。",
        "Get 1-hop structural neighbors (father, derived sons, domain, strong backlinks, outlinks) and related Dream memories for a note.",
      ),
      annotations: READ_ONLY_ANNOTATIONS,
      inputSchema: {
        type: "object",
        properties: {
          ref: { type: "string", description: t("笔记名、[[双链]] 或库内相对路径", "Note name, [[wikilink]], or vault-relative path") },
          k: { type: "integer", minimum: 1, maximum: 20, description: t("返回关联笔记上限，默认 8", "Max related notes (default 8)") },
        },
        required: ["ref"],
      },
    },
  ];
}

export function buildProposeTool(lang = "zh") {
  const t = (zh, en) => cx(lang, zh, en);
  return {
    name: "memory_propose",
    description: t(
      "向 Agent Deck 记忆库提交一条待人工确认的候选记忆（status: proposed）。落盘前自动近似去重预警（含已拒绝条目），支持 supersedes / conflicts_with 纠正旧记忆。",
      "Submit a candidate memory for human review (status: proposed). Checks near-duplicates (including rejected entries) and supports supersedes / conflicts_with.",
    ),
    annotations: WRITE_IDEMPOTENT_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string", description: t("一句完整精炼的记忆陈述（4-500字）", "Concise complete memory statement (4–500 chars)") },
        kind: { type: "string", enum: ["fact", "preference", "pattern", "lesson"] },
        short_title: { type: "string", description: t("10-18 字图谱短命题文件名（可选）", "Optional short graph title (10–18 chars)") },
        project: { type: "string", description: t("适用项目名（可选）", "Optional project name") },
        project_link: { type: "string", description: t("项目双链（如 [[Agent Deck]]）", "Project wikilink (e.g. [[Agent Deck]])") },
        concepts: { type: "array", items: { type: "string" }, description: t("关联概念双链列表", "Related concept wikilinks") },
        extends: { type: "array", items: { type: "string" }, description: t("给已有记忆补充细则时指向母记忆的双链或 ID", "Parent memory ID or wikilink to extend") },
        supersedes: { type: "array", items: { type: "string" }, description: t("本提案拟取代的过时记忆 ID 或双链", "Outdated memory IDs or wikilinks to supersede") },
        conflicts_with: { type: "array", items: { type: "string" }, description: t("存在冲突待裁决的记忆 ID 或双链", "Conflicting memory IDs or wikilinks") },
        event_date: { type: "string", description: t("事件实际发生日期 YYYY-MM-DD（仅当与记录日不同时填）", "Actual event date YYYY-MM-DD (only when different from today)") },
        tags: { type: "array", items: { type: "string" }, description: t("最多 5 个关键词标签", "Up to 5 keyword tags") },
        description: { type: "string", description: t("简短触发/适用条件说明（中英触发词利于检索）", "Short trigger/applicability note") },
        domain: { type: "string", description: t("领域名，如 engineering / life / finance", "Domain name, e.g. engineering / life / finance") },
        source: { type: "string", description: t("来源说明或会话引用", "Source note or session reference") },
        force: { type: "boolean", description: t("确认已知悉近似预警后强制写入提案", "Force write after acknowledging near-duplicate warning") },
      },
      required: ["text", "kind"],
    },
  };
}

export function buildTaskCheckpointTool(lang = "zh") {
  const t = (zh, en) => cx(lang, zh, en);
  return {
    name: "task_checkpoint",
    description: t(
      "向 Agent Deck 流转/交接/ 原子写入一条 append-only 任务检查点（status: proposed）。支持 expected_revision 乐观锁、idempotency_key 重放幂等与硬约束/已否定方案留存。",
      "Atomically append a status: proposed task checkpoint under Agent Deck handoffs. Supports expected_revision optimistic locking, idempotency_key replay safety, hard constraints, and rejected approaches.",
    ),
    annotations: CHECKPOINT_ANNOTATIONS,
    inputSchema: {
      type: "object",
      properties: {
        task_ref: { type: "string", description: t("关联任务引用（如 [[笔记名#^块号]] 或库内相对路径）", "Task reference (e.g. [[Note#^blockId]] or vault-relative path)") },
        expected_revision: { type: "integer", minimum: 0, description: t("乐观锁期望当前 revision（防多 Agent 并发静默覆写）", "Expected current revision for optimistic CAS") },
        idempotency_key: { type: "string", description: t("幂等键（同任务重放返回既有检查点不升版本号）", "Idempotency key (replays return existing checkpoint)") },
        agent: { type: "string", description: t("提交检查点的 Agent 名称或 ID", "Agent name or ID submitting this checkpoint") },
        cwd: { type: "string", description: t("当前项目工作目录绝对路径", "Absolute working directory path") },
        version: { type: "string", description: t("产物版本、分支或 commit 标识", "Version, branch, or commit identifier") },
        constraints: { type: "array", items: { type: "string" }, description: t("必须保留的硬约束列表", "Hard constraints that must be preserved") },
        rejected_approaches: { type: "array", items: { type: "string" }, description: t("已否定方案（避免下一棒重试）", "Rejected approaches (avoid retrying)") },
        deliverables: { type: "array", items: { type: "string" }, description: t("产物路径或 Markdown 链接列表", "Deliverable paths or Markdown links") },
        done: { type: "array", items: { type: "string" }, description: t("已完成事项列表", "Completed items") },
        checks: { type: "array", items: { type: "string" }, description: t("已运行验证命令及真实结果", "Verification commands run and real results") },
        next: { type: "array", items: { type: "string" }, description: t("留给下一棒的待办事项", "Remaining items for the next agent") },
        summary: { type: "string", description: t("简短检查点摘要（可选）", "Optional short checkpoint summary") },
      },
      required: ["task_ref"],
    },
  };
}

export function buildMcpResources(lang = "zh") {
  const t = (zh, en) => cx(lang, zh, en);
  return [
    { uri: "memory://index", name: t("Agent Deck 记忆索引", "Agent Deck Memory Index"), description: t("全部有效非私密长期记忆概览与统计", "Overview and stats of active non-private memories"), mimeType: "text/plain" },
    { uri: "memory://profile", name: t("Agent Deck 常驻用户画像", "Agent Deck User Profile"), description: t("已人工确认的常驻偏好/原则与近 14 天活跃上下文", "Human-confirmed preferences/principles and recent 14-day context"), mimeType: "text/plain" },
  ];
}

export function buildMcpResourceTemplates(lang = "zh") {
  const t = (zh, en) => cx(lang, zh, en);
  return [
    { uriTemplate: "memory://project/{project}", name: t("项目上下文简报", "Project Context Brief"), description: t("指定项目的常驻画像、术语与记忆主题", "Profile, glossary, and memory topics for a project"), mimeType: "text/plain" },
    { uriTemplate: "memory://glossary/{project}", name: t("项目术语表", "Project Glossary"), description: t("指定项目的规范术语定义与别名", "Canonical term definitions and aliases for a project"), mimeType: "text/plain" },
    { uriTemplate: "handoff://task/{task_ref}", name: t("任务最新检查点", "Latest Task Checkpoint"), description: t("精确 task_id 匹配的实盘核验交接检查点", "Disk-verified handoff checkpoint matched by exact task_id"), mimeType: "text/plain" },
  ];
}

export function buildMcpPrompts(lang = "zh") {
  const t = (zh, en) => cx(lang, zh, en);
  return [
    {
      name: "resume-task",
      description: t("跨 Agent 接力续跑任务：拉齐检查点、硬约束与脏文件后继续推进", "Resume a task across agents: load checkpoint, hard constraints, and dirty files before continuing"),
      arguments: [
        { name: "task_ref", description: t("任务引用或 task_id", "Task reference or task_id"), required: true },
        { name: "cwd", description: t("工作目录绝对路径", "Absolute working directory path"), required: false },
      ],
    },
    {
      name: "distill-session",
      description: t("会话收尾沉淀：提炼 1–3 条跨会话高价值候选记忆并经 memory_propose 提交", "Wrap up session: distill 1–3 durable candidate memories and submit via memory_propose"),
      arguments: [{ name: "project", description: t("关联项目名", "Associated project name"), required: false }],
    },
  ];
}
