# 记忆 MCP v2 架构重塑与全链路迭代 Spec（终版可执行 v3.0）

> 状态：**Executable Spec v3.0（已对照最新源码 `19b2de8` / `main` `72da6d8` 完成逐文件核验与路径命名审计）**
> 基线版本：`obsidian-agent-deck v1.27.11+`｜`MEMORY_QUERY_ASSET_VERSION: 30 → 31`｜`MEMORY_MCP_ASSET_VERSION: 29 → 30`
> 包体基线：`main.js = 3252.5 KB / 4300.8 KB`（余量 `1048.3 KB`）｜`styles.css = 310.2 KB / 512.0 KB`（余量 `201.8 KB`）
> 分支策略：先收口 `chore/harden-verify-offline-knip-assets`（含未提交的 `knip` devDependency 改动）并拉齐干净 `main`，再单切 `feat/memory-mcp-v2-context-protocol` 完成根因重构、旧路径清理、7 层门禁验证与真机实测，提单一主题完整 PR。

---

## 1. 目标与非目标

**核心目标**：在概率性智能体之上构建确定性的上下文环境与协议，让 Claude Code、Codex、Antigravity、DeepSeek Harness、Cursor 等客户端做到：
1. **低摩擦主动可用**：免反复审批弹窗（Tool Annotations），开工 1 轮 `context_brief` 拉齐高信噪比上下文，`initialize.instructions` 明示调用纪律，DSH + Claude Code 支持无感自动召回 Hook。
2. **短/长期记忆分层 + `task_id` 强隔离**：长任务压缩或跨 Agent 接力不丢硬约束、不串台、并发写通过原子 `wx` CAS 防静默覆写、产物与 Git 状态实盘可核验。
3. **检索有边界、零召回可自愈、写入防重可纠正**：强制 `withBudget()` 杜绝爆窗，零召回附放宽计数与替代入口，写入前经 `memorySimilarity()` 近似去重并支持 `supersedes` / `conflicts_with`。
4. **可观测 + 可度量 + 7 层门禁机检**：脱敏遥测与 append-only 外部命中账本可见，补齐 `TaskCheckpointProtocol.tla` 模型检验、`fast-check` 状态机/隐私翻转属性测试、`bench:jsonl` 延迟对比与非饱和 `eval-context.mjs`。

**非目标**：
- 不引入新数据库取代 Markdown 唯一正本，不存黑盒向量相似度分。
- 不保留旧 13 个碎片 MCP 工具的兼容壳。
- 不修改 `scripts/lint-arch.mjs` 的 `CONTEXT_CORE_ALLOWED_INTERNAL` 6 模块白名单。
- 不让外部 MCP 进程直接并发写 Obsidian 插件的 `data.json`。

---

## 2. 源码对账确认的现存根因（修正草稿偏差）

逐文件核查后确认以下精确事实（已修正草稿中的 3 处偏差）：

1. **三套平行管线割裂**：
   - `src/context-core/mcp.js`：`memory_search` 漏传 `domainName`/`isCodeProject`（未调用 `loadProjectDomain`），`memory_search` 与 `memory_recent` 均未接 `withBudget()`；单次请求在 `mcp.js:411` 与 `:469` 重复执行两次 `buildIndexes`（`memory_read` 在 `:443-444` 甚至额外再调两次）；`resources/read`（`:565`）直接调用 `formatIndex(entries)` 而非复用 `memory_index` 的统计口径与作用域。
   - `src/context-core/mcp.js` 已通过 `loadMemories()` 复用 `MEM_CACHE`（`src/context-core/memory-ops.js:121-190`）——**修正草稿偏差**：现有实现已按 `raw` 字符串缓存解析结果，同时每次仍重读文件内容以拦截等长等 `mtime` 改私密；v2 保留这一隐私不变量，并补充可观测的缓存命中统计，不再宣称“从零引入快照缓存”。
   - `src/delegation-payload.js:244` `buildMemoryToolHint()` 仍在推销 **10 个**割裂 CLI 动词（`search`/`profile`/`graph`/`index`/`read`/`recent`/`vault-find`/`vault-outline`/`vault-read`/`vault-related`），与 MCP 契约脱节。
   - `src/harness.js:292,329,447` 与 `src/ui/settings/experimental.js:40-43` 及 `src/locales/{en,zh-TW}/{settings,main}.js` 仍引用旧工具名（`vault_outline`、`memory_read`、`memory_graph` 等）。
2. **工具面碎片化 + 协议摩擦**：
   - 暴露 13 个 CRUD 工具；缺 `initialize.instructions`；`serverInfo.version` 硬编码 `"1.1.0"`（`mcp.js:543`）；全部工具缺失 MCP Tool Annotations。
   - 顺带发现文档漂移：`docs/specs/architecture-and-boundaries.md:50-51` 表格仍写着旧版本号 `29`/`28`（代码正本 `src/constants.js:17-18` 为 `30`/`29`）。
3. **跨 Agent 长任务恢复断头 + 真实 `task_id` 串台 Bug**：
   - `mcp.js` 只有写口 `handoff_propose`，无读口；`src/context-core/task-handoff.js:645` 存在双重子串串台漏洞：`itemRef.includes(\`#^${wantBlockId}\`)`（`abc` 误中 `abcdef`）与 `itemRef.includes(wantRef)`（`task-1` 误中 `task-10`）。
   - `src/note-handoff.js:209-214` 同样存在 `ref.includes(\`#^${blockId}\`)` 边界缺陷。
   - 落盘文件名 `${day}-${slug}-${hash}.md` 含随机 8 位 hash，无 `revision` 与并发 CAS。
   - `src/context-core/recall-hook.js` 仅按易变 `sessionId` 去重，且 Hook 白名单锁死在 `dsh-desktop` / `dsh-acp`（`mcp-clients.js:29`）。
4. **写入防重脆弱且无法纠正旧记忆**：
   - `src/context-core/memory-ops.js:803` `proposeMemory()` 仅按 `memoryIdOf(clean)`（去标点 SHA-256）精确查重，未复用 `src/core/memory-query-core.js` 的 `memorySimilarity()`，也未接收 `supersedes` / `conflictsWith`（`src/memory-store.js:189-190` `serializeMemoryFile()` 已原生支持这两个字段）。
5. **零可观测性、零命中回流与饱和评测**：
   - `recordHits()`（`src/dream.js:180`）仅在插件派发写回（`src/delegation-writeback.js:25-30`）触发；外部 MCP 与 Hook 从未记录命中与调用遥测。
   - `scripts/eval-context.mjs` 16 条合成用例饱和，缺改写/跨语言召回、Zero-Hit 自愈、跨 Agent 接力约束保留与 Token 账单对照。
   - `scripts/bench-jsonl-search.mjs` 的 `evaluateChecklist()` 硬编码 `stageNames.length === 6`，未覆盖 `context_brief` 冷/热态与 `loadMemories` 缓存命中对比。

---

## 3. 路径与命名审查结论（职责单一、自解释、无违规）

| 类别 | 路径 / 命名 | 审查结论 |
| --- | --- | --- |
| 新共享装配核 | `src/context-core/context-assembler.js` | **通过**。纯 Node、零 `obsidian`/`i18n`/`app.*`；**不**重导出进 `src/context-core/index.js`（保护 `main.js` 包体）；通过可选回调注入 `findVaultNotes`/`loadAliasMap`，避免强耦合 `vault-ops.js`。 |
| 新遥测与命中账本 | `src/context-core/mcp-telemetry.js` | **通过**。纯 Node、仅引 `node:fs`/`node:path`/`node:crypto` 与 `../infra/platform.js`（符合 `CONTEXT_CORE_ALLOWED_INTERNAL`）；不引入 `src/trace.js`。 |
| 复用的检查点模块 | `src/context-core/task-handoff.js` | **通过**。沿用既有文件名，避免破坏 `note-handoff.js` 与 spec 索引；新增导出均会被 `mcp.js`/`cli.js`/`note-handoff.js`/测试消费，不产生 `knip` 死导出。 |
| 复用的 Vault 索引哈希 | `src/context-core/vault-index.js` | **通过**。导出 `vaultIndexKey(realVault)` 与 `vaultHitsFilePath(cacheFile)`，消除哈希计算重复实现。 |
| Vault 短期检查点目录 | `Agent Deck/流转/交接/`（兼容双读旧 `Agent Deck/交接/`） | **通过**。沿用三桶目录 `resolveDataPaths().handoffDir`；新文件名格式 `cp-<slug>-<id8>-r<0001>.md`（无日期、无随机 hash、按 `(taskId, revision)` 确定性命名以支持原子 `wx` CAS；旧 `${day}-${slug}-${hash}.md` 兼容读为 `revision: 0` 历史快照）。 |
| 本地遥测日志路径 | `~/.agent-deck/traces/mcp-YYYY-MM-DD.jsonl`（由 `agentDeckHomeDir()` 派生） | **通过**。与 `src/trace.js` 的 `YYYY-MM-DD.jsonl` 同目录但前缀隔离，互不干扰 `pruneOldTraces()` 与 `readRecentTraces()`；独立 14 天清理正则 `/^mcp-(\d{4}-\d{2}-\d{2})\.jsonl$/`。 |
| 本地外部命中账本路径 | `~/.agent-deck/index/<vaultHash>.hits.jsonl`（与 `<vaultHash>.json` / `<vaultHash>.fts.sqlite` 并列） | **通过**。严格复用 `vaultIndexKey(realVault)`，与现有派生缓存目录同构，append-only JSONL，绝不并发写插件 `data.json`。 |
| 形式化模型文件 | `formal/tla/TaskCheckpointProtocol.tla` + `.cfg` | **通过**。与现有 `NoteUpdateProtocol.tla`、`DataDirectoryMigration.tla` 命名风格 1:1 对齐。 |
| 属性测试文件 | `test/context-protocol-properties.test.mjs` | **通过**。注册进 `scripts/run-tests.mjs` Batch 1；拆出独立文件避免 `test/fast-check-properties.test.mjs` 膨胀，语义清晰。 |
| `src/context-core/index.js` | 维持不导出 `vault-ops.js` / `context-assembler.js` | **通过**。严格守住 `lint-arch.mjs` 包体守卫；若设置页需要读遥测摘要，仅导入 `mcp-telemetry.js` 中的轻量只读聚合函数（不引 `vault-ops.js`/`memory-ops.js`）。 |

---

## 4. 可执行模块改造清单（增 / 改 / 删）

### 4.1 新增文件（5 个）

1. **`src/context-core/context-assembler.js`**
   - 职责：唯一共享上下文装配核，收口 `mcp.js`、`recall-hook.js` 与 `cli.js` 的作用域解析、L2 任务态 + L3 长期记忆装配、预算裁剪与零召回自愈提示。
   - 导出签名：
     - `resolveContextScope(vault, { cwd = "", project = "", taskRef = "", configDir = "", scope = "all" } = {})` → `{ projectName, isCodeProject, domainName, taskId, canonicalTaskRef, vaultScope, insideVault }`
     - `assembleContextBrief(vault, opts)` → `{ ok, scope, text, truncated, omittedCount, sections: { handoff, profile, glossary, memories, topicMap }, hitIds, zeroHit, stats }`
       - `opts`: `{ cwd, project, taskRef, query, mode = "bootstrap"|"index"|"recent"|"glossary", scope = "all", kind, trust, verifiedOnly, since, until, includeProposed, includeInactive, includeStale, budgetChars = 4800, limit, maxStatic = 6, maxDynamic = 4, configDir, indexOpts, aliasMapLoader, findVaultNotes, hitStats, nowMs }`
     - `buildZeroHitRecovery({ query, entries, pool, filters, aliasMap, vaultSearch })` → `{ text, relaxedCounts, topConcepts, vaultHints }`
     - `formatMemoryToolHint({ memoryCount, projectName, topConcepts, hasEntryMap, repoRuleFiles, mcpConnected })`（供提示词与 `buildMemoryToolHint` 对齐）
   - 硬约束：纯 Node，完整 JSDoc 过 `tsc --checkJs`，零 lookbehind，禁止直接 `import ... from "./vault-ops.js"`（改用回调注入），强制 `withBudget()` 守住 `budgetChars`。

2. **`src/context-core/mcp-telemetry.js`**
   - 职责：脱敏 MCP/Hook 调用日志与 append-only 外部命中增量账本；提供插件侧只读聚合函数。
   - 数据格式：
     - `~/.agent-deck/traces/mcp-YYYY-MM-DD.jsonl` 每行：
       ```json
       {"v":1,"ts":"2026-12-26T00:00:00.000Z","source":"mcp","client":"claude-code","tool":"context_brief","mode":"bootstrap","scope":"all","project":"agent-deck","task_id":"tk-...","query_chars":18,"query_hash8":"a1b2c3d4","zero_hit":false,"result_count":5,"hit_ids":["m-1","m-2"],"output_chars":1840,"truncated":false,"latency_ms":12,"error_code":""}
       ```
       **隐私红线**：绝不记录原始 `query`/`prompt` 明文、笔记标题、正文、文件路径内容或密钥。
     - `~/.agent-deck/index/<vaultHash>.hits.jsonl` 每行：
       ```json
       {"ts":"2026-12-26T00:00:00.000Z","source":"mcp","tool":"context_brief","ids":["m-1","m-2"]}
       ```
   - 导出签名：
     - `DEFAULT_MCP_TRACE_DIR()`
     - `recordMcpCall(event, { traceDir, nowMs, enabled })`（fail-open，静默吞 IO 错，周期触发 14 天清理）
     - `pruneOldMcpTraces({ traceDir, keepDays = 14, nowMs })`
     - `recordExternalHits(vault, ids, { indexDir, source = "mcp", tool = "", nowMs, enabled })`（仅在非测试或显式传入 `indexDir` 时写盘）
     - `readExternalHitStats(vault, { indexDir, maxLines = 10000 })` → `{ [id]: { count, lastAt } }`
     - `mergeHitStats(baseStats, externalStats)` → 合并视图（不改写入参对象）
     - `summarizeMcpTelemetry({ traceDir, days = 7, nowMs })` → `{ totalCalls, zeroHitCount, zeroHitRate, avgOutputChars, byTool, byClient, topHitIds, errorCounts }`

3. **`formal/tla/TaskCheckpointProtocol.tla`** & **`formal/tla/TaskCheckpointProtocol.cfg`**
   - 建模范围：2 个并发 Agent（`a1`, `a2`）× 2 个易混淆任务（`t1="task-1"`, `t2="task-10"`）× 磁盘检查点槽位 `rev ∈ 0..2`。
   - 状态变量：`diskRev[task]`, `slotOwner[task, rev]`, `slotPayload[task, rev]`, `slotKey[task, rev]`, `slotStatus[task, rev]`, `pending[agent]`, `crossTaskLeak`, `silentOverwrite`, `duplicateReplay`, `proposedLeaked`.
   - 动作：`BeginWrite(agent, task, expectedRev, key, payload)`、`CommitWrite(agent)`（原子 `wx` CAS；若 `slotKey` 已存在且相等则幂等成功，否则冲突返回 `REVISION_CONFLICT`）、`ReadTask(task)`（严格 `task_id` 精确匹配）、`DefaultMemorySearch()`（排除 `status = "proposed"`）。
   - 不变量：`NoCrossTaskContamination`、`NoSilentOverwrite`、`IdempotentReplayPreservesRevision`、`ProposedNeverEntersDefaultMemory`。
   - 负向变异（写入 `scripts/verify-models.mjs`）：
     - `TaskCheckpointProtocol(-CAS)`：移除 `wx` / `expected_revision` 检查 → 必捕获 `NoSilentOverwrite`。
     - `TaskCheckpointProtocol(-exactTaskId)`：退化为子串匹配（`"task-10"` 包含 `"task-1"`）→ 必捕获 `NoCrossTaskContamination`。

4. **`test/context-protocol-properties.test.mjs`**
   - 注册于 `scripts/run-tests.mjs` Batch 1。
   - `fast-check` 属性与状态机测试：
     1. 多 `task_id`（含前缀重叠如 `task-1`/`task-10`、`#^abc`/`#^abcdef`）随机并发 `writeTaskCheckpoint` + 重放相同 `idempotency_key` + 错误 `expected_revision` → 0 串台、0 静默覆写、重放幂等不升 revision。
     2. 随机 `budget_chars`（含极小值 200 和超大值 12000）调用 `assembleContextBrief` / `memory_search` → 返回字符数严格遵守上限（或单条最小头提示）且无静默丢弃标记。
     3. 等长等 `mtime` 将公开记忆翻转为 `private: true` 后立即调用 `context_brief`、`memory_search`、`memory_inspect` → 0 泄漏。
     4. `proposeMemory` 近似文本去重预警与 `supersedes`/`conflicts_with` 序列化往返不变量。

### 4.2 修改文件清单（逐文件职责与改动点）

| 文件 | 关键修改 |
| --- | --- |
| `src/constants.js` | `MEMORY_QUERY_ASSET_VERSION`: `30 → 31`；`MEMORY_MCP_ASSET_VERSION`: `29 → 30` |
| `src/context-core/vault-index.js` | 导出 `vaultIndexKey(realVault)` 与 `vaultHitsFilePath(cacheFile)`（与 `ftsFilePath` 并列，单点真源） |
| `src/context-core/task-handoff.js` | ① 新增 `normalizeCanonicalTaskId(taskRef)`（识别 `[[note#^blockId]]` / 路径 / 纯 ID，生成 `{ canonicalTaskId, taskSlug, taskIdHash8, blockId }`）与 `exactTaskIdMatch(itemMeta, wantTask)`，**彻底删除 `.includes()` 子串串台逻辑**；② 新增 `writeTaskCheckpoint(vault, opts)`：支持 `expectedRevision`、`idempotencyKey`、`constraints[]`、`rejectedApproaches[]`、`deliverables[]`、`done[]`、`checks[]`、`next[]`、`summary`、`cwd`、`version`、`agent`，落盘 `cp-<slug>-<id8>-r<0001>.md`（`fs.writeFileSync(..., { flag: "wx" })` 原子 CAS；`EEXIST` 时读盘比对 `idempotency_key`/`payload_hash`，一致返 `idempotent: true`，否则返 `{ ok: false, code: "REVISION_CONFLICT", currentRevision, latestSummary }`）；③ `listHandoffProposals()` 兼容双读新 `type: task-checkpoint` 与旧 `type: handoff-proposal`（及旧 `交接/`），按精确 `task_id` / 精确 `#^blockId` 过滤，解析 `revision`/`constraints`/`rejected_approaches`；④ `formatHandoffSection()` 输出硬约束与已否定方案。 |
| `src/context-core/memory-ops.js` | ① `proposeMemory()` 落盘前调用 `memorySimilarity()`（复用 `src/core/memory-query-core.js`），阈值 `jaccard >= 0.55 || containment >= 0.72`（含已拒绝条目）时返回 `{ created: false, similarWarning: true, candidates }`（传 `force: true` 才放行落盘）；② 新增 `supersedes` 与 `conflictsWith`（别名 `conflicts_with`）参数校验、规范化并透传 `serializeMemoryFile()`；③ `searchMemories()` 保持单次索引，无新增重复计算。 |
| `src/context-core/vault-ops.js` | 保持 `vaultFind`/`vaultOutline`/`vaultRead`/`vaultRelated` 内部复用；`vaultRead` 继续支持 `include_handoff=true` 放行 `流转/交接/`、`归档/对话/` 与旧目录。 |
| `src/context-core/mcp.js` | **薄协议层重构（13 → 8 工具）**：① 移除硬编码 `"1.1.0"`，改为内部 `const MCP_SERVER_VERSION = "30"`（可经 `createMcpServer({ serverVersion })` 覆盖）；② `initialize` 返回精炼 `instructions`（≤300 字）与 `capabilities: { tools: {}, resources: {}, prompts: {} }`，记录 `clientName = params?.clientInfo?.name`；③ 注册 8 个工具 + 完整 Tool Annotations（见 §5）；④ 全部委派 `context-assembler.js`、`task-handoff.js`、`vault-ops.js`、`memory-ops.js`，**消除重复 `buildIndexes`**、补齐全部 `withBudget()`；⑤ 新增 `resources/templates/list` + `resources/read`（`memory://index`、`memory://profile`、`memory://project/{project}`、`memory://glossary/{project}`、`handoff://task/{task_ref}`）与 `prompts/list` + `prompts/get`（`resume-task`、`distill-session`）；⑥ 每次工具调用记录脱敏遥测与外部命中账本。 |
| `src/context-core/recall-hook.js` | 复用 `context-assembler.js`；去重键升级为 `task_id \|\| session_id`（`HOOK_STATE_VERSION = 3`），兼容跨 Agent 接力续跑与同终端多任务隔离；写遥测与外部命中账本；保持 fail-open（任何异常不阻断客户端轮次）。 |
| `src/context-core/mcp-formats.js` | 新增 Claude Code `~/.claude/settings.json` Hook 编解码：`readClaudeCodeHooks`、`upsertClaudeCodeHooks`、`removeClaudeCodeHooks`（通过命令特征标记精确增删，保留用户已有其他 Hooks，原子写 + `.agent-deck.bak` 备份）。 |
| `src/context-core/mcp-clients.js` | 移除硬编码 `RECALL_HOOK_CLIENT_IDS = ["dsh-desktop", "dsh-acp"]`，改为在 `clientSpecs()` 上声明 `recallHook: { format: "dsh-cordis-yaml" \| "claude-code-hooks", configPath }`；首批覆盖 `dsh-desktop`、`dsh-acp`、`claude-code`。 |
| `src/context-core/mcp-handshake.js` | 校验新工具矩阵：`all`（只读 6 / 读写 8）、`memory-only`（只读 3 / 读写 4）；校验 `initialize.result.instructions` 非空、`serverInfo.version` 存在、只读工具含 `annotations.readOnlyHint === true`、`--allow-write` 时含 `memory_propose`（及 `all` 模式下含 `task_checkpoint`）。 |
| `src/context-core/cli.js` | 新增动词 `context-brief`、`memory-inspect`、`task-checkpoint`、`mcp-stats`；`handoff-list` 改为精确 `task_id`；`hook-status`/`hook-install`/`hook-uninstall` 支持 `claude-code`；旧动词保留或按清晰用法说明收敛（无冗余死分支）。 |
| `src/note-handoff.js` | 将 `applyTaskHandoffProposals()` 的 `.includes(\`#^${blockId}\`)` 替换为 `exactTaskIdMatch()`；导入时兼容 `constraints[]` 与 `rejected_approaches[]` 渲染进任务子块。 |
| `src/delegation-payload.js` | 更新 `buildMemoryToolHint()` 引导 8 工具模型（优先 `context_brief` 开工、`memory_search` 检索、`task_checkpoint` 交接），不再铺陈 10 个割裂 CLI 动词。 |
| `src/harness.js` | 更新 `:292,329,447` 的 `vault_outline / vault_read` 文案为 `vault_read(mode="outline" \| "read")`。 |
| `src/dream.js` | 在 `pickContext` 与体检读 `hitStats` 时通过 `mergeHitStats(this.cfg?.hitStats, readExternalHitStats(...))` 合并外部命中计数（只读合并，不让外部 MCP 碰 `data.json`）。 |
| `src/ui/settings/experimental.js` | ① 更新 `defaultMcpPrompt` 对齐 8 工具；② 将 Hook 区块标题与说明扩展为 DeepSeek Harness & Claude Code；③ 新增精简「近 7 天 MCP 调用统计」区块（调用数 / 零召回率 / 平均输出字数 / Top 命中记忆 ID）。 |
| `src/locales/{en,zh-TW}/{settings,main}.js` & `src/welcome-demo.js` | 同步更新所有受影响的文案键与示例，过 `test/i18n.test.mjs`。 |
| `scripts/verify-models.mjs` | 注册 `checkTaskCheckpointProtocol()` 与 2 个负向变异（`-CAS`、`-exactTaskId`）。 |
| `scripts/bench-jsonl-search.mjs` | 新增 `contextBriefCold`、`contextBriefHot`、`loadMemoriesCacheHit` 3 个阶段（Q3 阶段数断言 `6 → 9`），验证冷/热分离与缓存命中收益。 |
| `scripts/eval-context.mjs` | 保留原有基准并新增 4 组非饱和评测：① 改写/跨语言召回集；② Zero-Hit 自愈恢复率；③ 跨 Agent 长任务接力约束保留率；④ 13 工具 + 4 轮 vs 8 工具 + 1 轮 Token 账单量化对比；同步更新 `scripts/verify-loop.mjs` 的 `parseEvalMetrics()`。 |
| `scripts/check-deploy.mjs` | 追加校验 `createMcpServer()` 的 `initialize.result.serverInfo.version === String(MEMORY_MCP_ASSET_VERSION)`。 |
| `scripts/run-tests.mjs` | 在 Batch 1 注册 `context-protocol-properties.test.mjs`。 |
| `docs/feature-map.json` | 给 `context-core-cli-mcp` 绑定 `formalModel: "formal/tla/TaskCheckpointProtocol.tla"` 与新测试套。 |
| `docs/specs/{architecture-and-boundaries,context-protocol.zh-CN,information-flow.zh-CN,data-and-markdown-contracts}.md` | 同步版本常量（修正 `architecture-and-boundaries.md:50-51` 旧 `29`/`28`）、13→8 工具契约、遥测路径、`task_checkpoint` CAS 与 Claude Code Hook。 |

### 4.3 删除清单（零兼容壳、零死导出）

- 从 `src/context-core/mcp.js` 彻底删除：`memory_index`、`memory_profile`、`memory_glossary`、`memory_read`、`memory_graph`、`vault_outline`、`handoff_propose` 7 个旧工具定义与分发分支。
- 从 `src/context-core/task-handoff.js` 彻底删除模糊子串匹配 `itemRef.includes(wantRef)` 与 `itemRef.includes(\`#^${wantBlockId}\`)`。
- 从 `src/context-core/mcp-clients.js` 彻底删除硬编码 `RECALL_HOOK_CLIENT_IDS` 常量（改为 `clientSpecs()` 字段驱动）。
- 删除后跑 `npm run check:dead:ratchet` 验证 0 新增死导出（若消除了基线债务则同步收紧 `scripts/knip-baseline.json`）。

---

## 5. 重塑后 8 个 MCP 工具契约（JSON Schema 与 Annotations）

### 5.1 暴露矩阵

- `toolsMode: "all"`：只读 **6 工具**；加 `--allow-write` **8 工具**。
- `toolsMode: "memory-only"`：只读 **3 工具**（`context_brief`、`memory_search`、`memory_inspect`）；加 `--allow-write` **4 工具**（+ `memory_propose`）。

### 5.2 Annotations 与 Schema 摘要

| # | 工具名 | 替换旧工具 | Annotations | `inputSchema`（关键字段） |
| --- | --- | --- | --- | --- |
| 1 | `context_brief` | `memory_profile` + `memory_glossary` + `memory_index` + `memory_recent` + 缺失的 `handoff_list` | `readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false` | `{ cwd?: string, project?: string, task_ref?: string, query?: string, mode?: "bootstrap"\|"index"\|"recent"\|"glossary", scope?: "all"\|"shared", kind?: "fact"\|"preference"\|"pattern"\|"lesson", trust?: "human"\|"machine"\|"user"\|"ai", verified_only?: boolean, since?: string, until?: string, limit?: int(1..60), include_stale?: boolean, include_proposed?: boolean, include_inactive?: boolean, history?: boolean, budget_chars?: int(400..12000) }`（默认 `mode="bootstrap"`, `budget_chars=4800`） |
| 2 | `memory_search` | 保留并修复 | 同上（只读） | `{ query: string (req), k?: int(1..20), kind?, project?, domain?, cwd?, scope?, since?, until?, verified_only?: bool, trust?, with_source?: bool, include_stale?: bool, include_proposed?: bool, include_inactive?: bool, budget_chars?: int(400..12000) }`（强制 `withBudget` + 自动推导 `domain`/`isCodeProject` + Zero-Hit 自愈提示） |
| 3 | `memory_inspect` | `memory_read` + `memory_graph` | 同上（只读） | `{ ref: string (req), depth?: int(1..2), scope?: "all"\|"shared", include_proposed?: bool, budget_chars?: int(400..12000) }`（传 `m-*`/记忆名返完整正文 + L0–L2 引文核验 + 取代/延伸链 + 邻域；传概念名返 1–2 跳图谱） |
| 4 | `vault_find` | 保留（`memory-only` 隐藏） | 同上（只读） | `{ query: string (req), k?: int(1..30), domain?, type?, tag?, fulltext?: bool }` |
| 5 | `vault_read` | `vault_outline` + `vault_read` | 同上（只读） | `{ ref: string (req), mode?: "read"\|"outline", start_line?: int(>=1), start_char?: int(>=0), max_lines?: int(10..400), expected_hash?: string, include_ai_logs?: bool, include_handoff?: bool }` |
| 6 | `vault_related` | 保留（`memory-only` 隐藏） | 同上（只读） | `{ ref: string (req), k?: int(1..20) }` |
| 7 | `memory_propose` | 保留并补缺陷（`--allow-write`） | `readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false` | `{ text: string (req, 4..500), kind: "fact"\|"preference"\|"pattern"\|"lesson" (req), short_title?, project?, project_link?, concepts?: string[], extends?: string[], supersedes?: string[], conflicts_with?: string[], event_date?, tags?: string[], description?, domain?, source?, force?: bool }` |
| 8 | `task_checkpoint` | 取代孤立 `handoff_propose`（`--allow-write` + `all`） | `readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false` | `{ task_ref: string (req), expected_revision?: int(>=0), idempotency_key?: string, agent?, cwd?, version?, constraints?: string[], rejected_approaches?: string[], deliverables?: string[], done?: string[], checks?: string[], next?: string[], summary? }` |

### 5.3 结构化错误码与自愈格式

所有业务错误均返回 `{ isError: true, content: [{ type: "text", text: "[ERROR_CODE] 说明\n恢复建议：..." }], structuredContent: { ok: false, code, ...details } }`（兼顾旧客户端只读 `content[0].text`）：

| 错误码 | 触发场景 | 恢复建议与附加字段 |
| --- | --- | --- |
| `INVALID_ARGUMENT` | 缺必填项、非法日期、越界 `budget_chars` | 明确指出字段与合法取值 |
| `READ_ONLY_MODE` | 无 `--allow-write` 调用写工具 | 提示启用 `--allow-write` 重启 MCP |
| `TOOL_DISABLED_BY_MODE` | `memory-only` 调 `vault_*` 或 `task_checkpoint` | 提示在设置切换为「记忆 + 全库用户笔记」 |
| `PRIVATE_BLOCKED` | 访问 `private: true` 或 `excludedDirs` 笔记 | 硬拒，绝不吐标题/摘录 |
| `NOT_FOUND` | 记忆或笔记不存在 | 附 `context_brief(mode="index")` 或 `vault_find` 建议 |
| `ANCHOR_DRIFTED` | `#^blockId` 不存在或 `expected_hash` 漂移 | 附 `changedSinceDispatch: true` 与最近标题候选 |
| `SIMILAR_MEMORY_EXISTS` | `memory_propose` 命中近似已有/已拒绝记忆 | 附候选 `id`、相似度与建议：改传 `supersedes` 或显式 `force: true` |
| `REVISION_CONFLICT` | `task_checkpoint` 的 `expected_revision` 过期或 `wx` 竞争失败 | 附 `current_revision` 与最新摘要，提示先 `context_brief(task_ref)` 合并后重试 |

### 5.4 `initialize.instructions`（≤300 字）、Resources 与 Prompts

- `instructions`：
  > 开工或接力任务时先调用 1 次 `context_brief`（传 `cwd` 和/或 `task_ref`）拉齐交接态、常驻画像、术语与相关记忆。需要细查记忆用 `memory_search`；查单条正文/引文核验或概念图谱用 `memory_inspect`；查用户手写笔记用 `vault_find` / `vault_read(mode="outline"|"read")` / `vault_related`。发现跨会话可复用经验或过时记忆时用 `memory_propose`（支持 `supersedes`）；阶段收尾或切换 Agent 前用 `task_checkpoint` 留存约束与进度。所有写入仅生成 `status: proposed`，不修改原笔记。
- `resources/list` + `resources/templates/list`：
  - 静态：`memory://index`、`memory://profile`
  - 模板：`memory://project/{project}`、`memory://glossary/{project}`、`handoff://task/{task_ref}`
- `prompts/list` + `prompts/get`：
  - `resume-task`（参数：`task_ref`, `cwd?`）→ 引导调用 `context_brief` 核验交接与脏文件后继续执行。
  - `distill-session`（参数：`project?`）→ 引导提炼 1–3 条高价值候选并经 `memory_propose` 提交。

---

## 6. 7 层验证与真机验收门禁

1. **静态与契约门禁**（`npm run lint`）：ESLint + `lint:arch`（验证 `CONTEXT_CORE_ALLOWED_INTERNAL` 零扩口、零循环依赖、单文件 ≤1250 行）+ `lint:design` + `tsc -p tsconfig.json`（`--checkJs` 全绿，零无理由 suppress）+ 零正则 lookbehind。
2. **死导出棘轮**（`npm run check:dead:ratchet`）：本地 `node_modules/knip` 校验 0 新增死导出（基线只降不升）。
3. **形式化模型检验**（`npm run verify:models`）：`NoteUpdateProtocol` + `DataDirectoryMigration` + 新增 `TaskCheckpointProtocol` 全绿，且 2 个新负向变异均被精准捕获。
4. **单测与属性测试**（`npm test`）：全量套件 + `test/context-protocol-properties.test.mjs`（`fast-check` 并发 CAS、前缀串台、预算硬界、等 `mtime/size` 私密翻转）。
5. **非饱和 Eval**（`npm run eval`）：输出 JSON 指标，含改写/跨语言召回、Zero-Hit 自愈恢复率、跨 Agent 约束保留率、Token 账单对照（目标：开工冷启动 Token 显著低于旧 4 轮调用）。
6. **基准七问**（`npm run bench:jsonl -- --runs=3 --warmup=1`）：覆盖 9 阶段（新增 `contextBriefCold`、`contextBriefHot`、`loadMemoriesCacheHit`），Q1–Q7 全 PASS，privacyLeaks=0。
7. **部署与真机验收**（`npm run check:deploy` + 本机客户端实测）：
   - 核验 `main.js` / `styles.css` 包体预算、`ASSET_VERSION`（CLI=31、MCP=30）、`initialize.serverInfo.version === "30"` 及内嵌脚本与独立产物逐字节一致；
   - 安装至本机 Vault，同步至 Claude Code / Codex / Antigravity，真实跑通 3 场景：① 新会话 1 轮 `context_brief`（免弹窗 + 高信噪比）；② `task_checkpoint` → 换另一个 Agent 接力续跑（无损恢复约束与脏文件）；③ 冷门/跨语言查询自愈 + 近似重复记忆预警 + 设置页遥测出数。

---

## 7. 阶段 2 收口状态快照（2026-12-26）

- PR #62（`chore/harden-verify-offline-knip-assets`）已修复 Node 22 / npm 10 `package-lock.json` `@emnapi/*` peer 依赖并全绿 squash 合并进 `main`（`a866591`），远程与本地分支已清理。
- GitHub 开放 PR：**0 个**。
- 已从干净 `main`（`a866591`）切出单一主题功能分支 `feat/memory-mcp-v2-context-protocol` 启动阶段 3 实施。
