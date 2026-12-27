// Pure Node stdio MCP Server v2 bundled into `scripts/memory-mcp.mjs`.
// Exposes 6 read-only tools (+ 2 write tools under `--allow-write`), `memory-only` exposes 3 / 4 tools.

import fs from "node:fs";
import { resolveVaultRoot } from "../infra/platform.js";
import { isMainModule, mcpSettingsOf, readPluginConfig } from "./config.js";
import { cx, resolveContextLang } from "./lang.js";
import {
  buildMcpInstructions,
  buildMcpPrompts,
  buildMcpResources,
  buildMcpResourceTemplates,
  buildMemoryTools,
  buildProposeTool,
  buildTaskCheckpointTool,
  buildVaultTools,
} from "./mcp-catalog.js";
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

const MCP_SERVER_VERSION = "31";
const SUPPORTED_PROTOCOL_VERSIONS = ["2025-06-18", "2025-03-26", "2024-11-05"];
const DEFAULT_PROTOCOL_VERSION = "2024-11-05";
const MAX_STDIO_HEADER_BYTES = 64 * 1024;
const MAX_STDIO_FRAME_BYTES = 4 * 1024 * 1024;

function mcpError(code, message, recovery = "", details = {}, lang = "zh") {
  const lines = [`[${code}] ${message}`];
  if (recovery) lines.push(cx(lang, `恢复建议：${recovery}`, `Recovery: ${recovery}`));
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
  lang = "",
  serverVersion = MCP_SERVER_VERSION,
} = {}) {
  const pinnedShared = String(defaultScope || "").trim().toLowerCase() === "shared";
  let clientName = "";

  const resolveScope = (argScope) => (pinnedShared || String(argScope || "").trim().toLowerCase() === "shared" ? "shared" : "all");
  const resolveRoot = () => {
    const root = vault ? resolveVaultRoot(vault) : resolveVault();
    if (!root || !fs.existsSync(root)) throw new Error(`Vault root not found: ${vault || "(unspecified)"}`);
    return root;
  };
  const resolveLang = () => {
    let cfg = null;
    try { cfg = readPluginConfig(resolveRoot(), { configDir }); } catch { cfg = null; }
    return resolveContextLang({ lang, config: cfg, env: process.env });
  };
  const errOf = (code, message, recovery = "", details = {}) => mcpError(code, message, recovery, details, resolveLang());
  const resolveMcpCfg = () => {
    try { return mcpSettingsOf(resolveRoot(), { configDir }); } catch { /* fallback defaults */ }
    return { toolsMode: "all", allowWrite: false, excludeAiLogs: true, agentPrompt: "" };
  };
  const resolveTools = () => {
    const activeLang = resolveLang();
    const cfg = resolveMcpCfg();
    const memTools = buildMemoryTools(activeLang);
    const proposeTool = buildProposeTool(activeLang);
    if (cfg.toolsMode === "memory-only") {
      return allowWrite ? [...memTools, proposeTool] : memTools;
    }
    const base = [...memTools, ...buildVaultTools(activeLang)];
    return allowWrite ? [...base, proposeTool, buildTaskCheckpointTool(activeLang)] : base;
  };
  const indexOpts = {
    ...(indexDir ? { indexDir, persist: true } : {}),
    ...(configDir ? { configDir } : {}),
    cacheTtlMs: 2500,
  };

  const tools = resolveTools();

  const handleToolCallCore = (name, args = {}) => {
    const root = resolveRoot();
    const activeLang = resolveLang();
    const lt = (zh, en) => cx(activeLang, zh, en);
    const mcpCfg = resolveMcpCfg();
    const effectiveScope = resolveScope(args.scope);
    const meta = { scope: effectiveScope, mode: String(args.mode || ""), project: String(args.project || ""), taskId: "", query: String(args.query || ""), hitIds: [], resultCount: 0, zeroHit: false, truncated: false, errorCode: "" };

    if ((name.startsWith("vault_") || name === "task_checkpoint") && mcpCfg.toolsMode === "memory-only") {
      meta.errorCode = "TOOL_DISABLED_BY_MODE";
      return { res: errOf("TOOL_DISABLED_BY_MODE", lt(`当前 MCP 工具范围设为「仅长期记忆 (memory_*)」，不可调用 ${name}。`, `MCP toolsMode is "memory-only"; ${name} is disabled.`), lt("如需检索全库笔记或写检查点，请在插件设置切换为「记忆 + 全库用户笔记」。", "Switch MCP toolsMode to Memory + Vault Notes in plugin settings to enable this tool.")), meta };
    }

    if (name === "memory_propose") {
      if (!allowWrite) {
        meta.errorCode = "READ_ONLY_MODE";
        return { res: errOf("READ_ONLY_MODE", lt("当前 MCP 服务处于只读模式，不可写入候选记忆。", "MCP server is in read-only mode; cannot propose memories."), lt("请使用 --allow-write 重启 MCP 服务。", "Restart the MCP server with --allow-write.")), meta };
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
          const list = (res.candidates || []).map((c) => `- ${c.id} [${c.state}] (jaccard=${c.jaccard}, contain=${c.containment}): ${c.text}`).join("\n");
          return {
            res: errOf(
              "SIMILAR_MEMORY_EXISTS",
              lt(`检测到近似记忆（${res.rejected ? "含已拒绝条目" : "库内已存在相似条目"}），已暂停写入：\n${list}`, `Similar memory detected (${res.rejected ? "including rejected entry" : "active duplicate"}); write paused:\n${list}`),
              lt("若要纠正或取代旧记忆，请传 supersedes: [旧ID] 并附 force: true；若确为独立新知识，请显式传 force: true。", "Pass supersedes: [oldId] with force: true to replace it, or force: true if this is a distinct new memory."),
              { candidates: res.candidates, rejected: Boolean(res.rejected) },
            ),
            meta,
          };
        }
        const msg = res.rejected
          ? lt(`该记忆曾被人工拒绝（${res.entry.id}），跳过写入。`, `This memory was previously rejected (${res.entry.id}); skipped.`)
          : res.duplicate
            ? lt(`库内已存在相同记忆（${res.entry.id}），跳过写入。`, `Identical memory already exists (${res.entry.id}); skipped.`)
            : lt(`已写入候选记忆（status: proposed，待用户审阅确认）：${res.path}`, `Proposed memory saved (status: proposed, awaiting human review): ${res.path}`);
        meta.resultCount = res.created ? 1 : 0;
        if (res.id) meta.hitIds = [res.id];
        return { res: { content: [{ type: "text", text: msg }] }, meta };
      } catch (e) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: errOf("INVALID_ARGUMENT", e?.message || String(e), lt("检查 text（4-500 字且不含 <>）与 kind 参数。", "Check text (4-500 chars, no <>) and kind.")), meta };
      }
    }

    if (name === "task_checkpoint") {
      if (!allowWrite) {
        meta.errorCode = "READ_ONLY_MODE";
        return { res: errOf("READ_ONLY_MODE", lt("当前 MCP 服务处于只读模式，不可写入任务检查点。", "MCP server is in read-only mode; cannot write task checkpoints."), lt("请使用 --allow-write 重启 MCP 服务。", "Restart the MCP server with --allow-write.")), meta };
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
            res: errOf(
              meta.errorCode,
              lt(
                `任务 \`${res.taskId}\` 检查点版本冲突（期望 revision=${res.expectedRevision}，当前 revision=${res.currentRevision}）。${res.latestSummary ? `\n最新摘要：${res.latestSummary}` : ""}`,
                `Task \`${res.taskId}\` checkpoint revision conflict (expected ${res.expectedRevision}, current ${res.currentRevision}).${res.latestSummary ? `\nLatest summary: ${res.latestSummary}` : ""}`,
              ),
              lt("请先调用 context_brief(task_ref=...) 读取最新检查点合并进展，再使用最新 expected_revision 重试。", "Call context_brief(task_ref=...) to merge with the latest checkpoint and retry with the updated expected_revision."),
              { task_id: res.taskId, current_revision: res.currentRevision, latest_path: res.latestRelPath },
            ),
            meta,
          };
        }
        meta.taskId = res.taskId;
        meta.resultCount = 1;
        const tag = res.idempotent
          ? lt("命中幂等重放（未升版本号）", "Idempotent replay (revision unchanged)")
          : lt("已写入新检查点", "New checkpoint written");
        return {
          res: {
            content: [{ type: "text", text: lt(`${tag}（status: proposed）：${res.relPath}（task_id=${res.taskId}, revision=${res.revision}, 交付状态：${res.deliveryStatus}）`, `${tag} (status: proposed): ${res.relPath} (task_id=${res.taskId}, revision=${res.revision}, delivery: ${res.deliveryStatus})`) }],
          },
          meta,
        };
      } catch (e) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: errOf("INVALID_ARGUMENT", e?.message || String(e), lt("检查 task_ref 与至少一项有效检查点字段。", "Check task_ref and provide at least one checkpoint field.")), meta };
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
        lang: activeLang,
      });
      meta.project = brief.scope?.projectName || meta.project;
      meta.taskId = brief.scope?.taskId || meta.taskId;
      meta.mode = String(args.mode || "bootstrap");
      if (!brief.ok) {
        meta.errorCode = brief.code || "INVALID_ARGUMENT";
        return { res: errOf(meta.errorCode, brief.error || lt("上下文装配失败", "Context assembly failed"), lt("检查参数格式后重试。", "Check argument format and retry.")), meta };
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
        return { res: errOf("INVALID_ARGUMENT", lt("缺少参数 query", "Missing required parameter: query"), lt("请提供 query 或 domain/type/tag 筛选条件。", "Provide query or domain/type/tag filters.")), meta };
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
        return { res: errOf("INVALID_ARGUMENT", lt("缺少参数 ref", "Missing required parameter: ref"), lt("请提供笔记名、[[双链]] 或库内相对路径。", "Provide a note name, [[wikilink]], or vault-relative path.")), meta };
      }
      const readMode = String(args.mode || "read").trim().toLowerCase() === "outline" ? "outline" : "read";
      meta.mode = readMode;
      if (readMode === "outline") {
        const res = vaultOutline(root, ref, { indexOpts });
        if (!res.ok) {
          meta.errorCode = res.blockedPrivate ? "PRIVATE_BLOCKED" : "NOT_FOUND";
          return { res: errOf(meta.errorCode, res.error || lt("无法生成大纲", "Failed to build outline"), res.blockedPrivate ? lt("隐私笔记禁止访问。", "Private notes cannot be accessed.") : lt("可先用 vault_find 确认笔记名。", "Check the note name with vault_find first.")), meta };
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
        return { res: errOf(meta.errorCode, res.error || lt("读取失败", "Read failed"), res.blockedPrivate ? lt("隐私笔记禁止访问。", "Private notes cannot be accessed.") : (isAnchor ? lt("可先用 vault_read(mode=\"outline\") 查看最新标题与块锚。", "Call vault_read(mode=\"outline\") to inspect current headings and block anchors.") : lt("可先用 vault_find 确认笔记路径。", "Check the note path with vault_find first."))), meta };
      }
      meta.resultCount = 1;
      meta.truncated = Boolean(res.truncated);
      return { res: { content: [{ type: "text", text: formatVaultRead(res) }] }, meta };
    }

    if (name === "vault_related") {
      const ref = String(args.ref || "").trim();
      if (!ref) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: errOf("INVALID_ARGUMENT", lt("缺少参数 ref", "Missing required parameter: ref"), lt("请提供笔记名、[[双链]] 或库内相对路径。", "Provide a note name, [[wikilink]], or vault-relative path.")), meta };
      }
      const res = vaultRelated(root, ref, { k: Number(args.k) || 8, indexOpts });
      if (!res.ok) {
        meta.errorCode = res.blockedPrivate ? "PRIVATE_BLOCKED" : "NOT_FOUND";
        return { res: errOf(meta.errorCode, res.error || lt("查询关联失败", "Related lookup failed"), res.blockedPrivate ? lt("隐私笔记禁止访问。", "Private notes cannot be accessed.") : lt("可先用 vault_find 确认笔记路径。", "Check the note path with vault_find first.")), meta };
      }
      meta.resultCount = res.items?.length || 0;
      meta.zeroHit = meta.resultCount === 0 && (res.memories?.length || 0) === 0;
      return { res: { content: [{ type: "text", text: formatVaultRelated(res) }] }, meta };
    }

    if (name === "memory_inspect") {
      const ref = String(args.ref || "").trim();
      if (!ref) {
        meta.errorCode = "INVALID_ARGUMENT";
        return { res: errOf("INVALID_ARGUMENT", lt("缺少参数 ref", "Missing required parameter: ref"), lt("请传入记忆 ID（m-...）、文件名或概念名。", "Pass a memory ID (m-...), filename, or concept name.")), meta };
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
        return { res: errOf("NOT_FOUND", lt(`找不到记忆：${ref}`, `Memory not found: ${ref}`), lt("确认记忆 ID 正确且未被设为 private 或不在当前 scope。", "Verify the memory ID is correct, non-private, and within the current scope.")), meta };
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
        return { res: errOf("INVALID_ARGUMENT", lt("缺少参数 query", "Missing required parameter: query"), lt("请提供检索关键词。", "Provide search keywords.")), meta };
      }
      const since = String(args.since || "");
      const until = String(args.until || "");
      for (const [label, val] of [["since", since], ["until", until]]) {
        if (val && !DATE_RE.test(val)) {
          meta.errorCode = "INVALID_ARGUMENT";
          return { res: errOf("INVALID_ARGUMENT", lt(`${label} 格式需为 YYYY-MM-DD，收到：${val}`, `${label} must be YYYY-MM-DD, got: ${val}`), lt("请使用 YYYY-MM-DD 日期格式。", "Use YYYY-MM-DD date format.")), meta };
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
          lang: activeLang,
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
    return { res: errOf("NOT_FOUND", lt(`未知工具：${name}`, `Unknown tool: ${name}`), lt("请调用 tools/list 查看当前可用工具。", "Call tools/list to see available tools.")), meta };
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
      const activeLang = resolveLang();
      if (pinnedShared || resolveMcpCfg().toolsMode === "memory-only") {
        return { contents: [{ uri, mimeType: "text/plain", text: cx(activeLang, "[TOOL_DISABLED_BY_MODE] shared 或 memory-only 模式下禁用本地任务交接检查点资源。", "[TOOL_DISABLED_BY_MODE] Task handoff checkpoint resources are disabled in shared or memory-only mode.") }] };
      }
      const taskRef = safeDecodeResourceSegment(uri.slice("handoff://task/".length));
      const list = listHandoffProposals(root, { taskRef, configDir });
      if (!list.length) return { contents: [{ uri, mimeType: "text/plain", text: cx(activeLang, `未找到任务 \`${taskRef}\` 的交接检查点。`, `No handoff checkpoint found for task \`${taskRef}\`.`) }] };
      const latest = list[0];
      const parsed = parseTaskHandoff(latest.body || "");
      const verified = verifyDeliverables(parsed.deliverables, { cwd: latest.cwd, vaultPath: root });
      const text = [
        cx(
          activeLang,
          `任务检查点：\`${latest.taskId || latest.taskRef}\`（revision=${latest.revision} · status=${latest.status} · ${latest.relPath}）`,
          `Task checkpoint: \`${latest.taskId || latest.taskRef}\` (revision=${latest.revision} · status=${latest.status} · ${latest.relPath})`,
        ),
        formatHandoffSection(parsed, { verified, prevAgent: latest.agent, prevCwd: latest.cwd, lang: activeLang }),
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
      const activeLang = resolveLang();
      if (method === "initialize") {
        const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion.trim() : "";
        const protocolVersion = SUPPORTED_PROTOCOL_VERSIONS.includes(requested) ? requested : DEFAULT_PROTOCOL_VERSION;
        if (typeof params?.clientInfo?.name === "string") clientName = params.clientInfo.name.trim();
        return ok({
          protocolVersion,
          capabilities: { tools: {}, resources: {}, prompts: {} },
          serverInfo: { name: "agent-deck-memory", version: String(serverVersion || MCP_SERVER_VERSION) },
          instructions: buildMcpInstructions(activeLang),
        });
      }
      if (method === "ping") return ok({});
      if (method === "tools/list") return ok({ tools: resolveTools() });
      if (method === "tools/call") return ok(handleToolCall(params?.name, params?.arguments || {}));
      if (method === "resources/list") {
        return ok({ resources: buildMcpResources(activeLang) });
      }
      if (method === "resources/templates/list") {
        return ok({ resourceTemplates: buildMcpResourceTemplates(activeLang) });
      }
      if (method === "resources/read") {
        const uri = String(params?.uri || "");
        const result = handleResourceRead(uri);
        if (!result) return err(-32602, `Unknown resource: ${uri}`);
        return ok(result);
      }
      if (method === "prompts/list") {
        return ok({ prompts: buildMcpPrompts(activeLang) });
      }
      if (method === "prompts/get") {
        const pName = String(params?.name || "");
        const pArgs = params?.arguments || {};
        if (pName === "resume-task") {
          const ref = String(pArgs.task_ref || "").trim();
          if (!ref) return err(-32602, "resume-task requires argument task_ref");
          const cwdHint = pArgs.cwd ? `, cwd: ${JSON.stringify(String(pArgs.cwd))}` : "";
          return ok({
            description: cx(activeLang, "接力续跑任务", "Resume task across agents"),
            messages: [{
              role: "user",
              content: {
                type: "text",
                text: cx(
                  activeLang,
                  `请先调用 \`context_brief({ task_ref: ${JSON.stringify(ref)}${cwdHint} })\` 读取最新检查点、硬约束、已否定方案、产物实盘状态与 Git 脏文件，核实后再基于已有进度继续执行，切勿重复已否定的方案。阶段结束时调用 \`task_checkpoint\` 更新检查点。`,
                  `Call \`context_brief({ task_ref: ${JSON.stringify(ref)}${cwdHint} })\` first to load the latest checkpoint, hard constraints, rejected approaches, deliverable status, and dirty git files. Continue from existing progress without retrying rejected approaches, and call \`task_checkpoint\` when wrapping up.`,
                ),
              },
            }],
          });
        }
        if (pName === "distill-session") {
          const proj = pArgs.project ? cx(activeLang, `（project=${JSON.stringify(String(pArgs.project))}）`, ` (project=${JSON.stringify(String(pArgs.project))})`) : "";
          return ok({
            description: cx(activeLang, "会话收尾沉淀", "Distill durable memories"),
            messages: [{
              role: "user",
              content: {
                type: "text",
                text: cx(
                  activeLang,
                  `请回顾本次会话${proj}，仅提炼 1–3 条跨会话仍成立的硬结论、用户偏好或踩坑经验（不要记录一次性调试过程）。先用 \`memory_search\` 检查是否已有旧条目；如有过时记忆用 \`supersedes\` 指出，然后调用 \`memory_propose\` 提交待审提案。`,
                  `Review this session${proj} and distill only 1–3 durable facts, preferences, or lessons (skip one-off debugging steps). Check existing entries with \`memory_search\` first; pass \`supersedes\` if replacing an outdated memory, then submit via \`memory_propose\`.`,
                ),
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
