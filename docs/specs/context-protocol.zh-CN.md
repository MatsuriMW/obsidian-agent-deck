# 双链上下文协议

> 基线：**v1.28.0**（2026-12-27）｜ 管辖模块：`src/context-core/`、`src/delegation/harness.js`、`src/delegation/delegation.js`、`src/core/outline.js`、`src/core/memory-query-core.js`（全链路流转见 [`information-flow.zh-CN.md`](information-flow.zh-CN.md)；`readPluginConfig()` 从本机 `state.sqlite` `local_config` 只读叠加 `projectFolders`）。

## 1. 定位

把笔记库作为 Agent 的运行时上下文环境：派发时提供低噪入口地图，运行中按需读取与追溯来源，回写时保留可核验出处。能与 OKF v0.2 对齐的字段直接复用 OKF 键名与语义；Obsidian 原生语法与块号经转换层处理，不自造平行字段。

| 来源 | 提供什么 | 不提供什么 |
| --- | --- | --- |
| Obsidian 双链笔记 | 大纲层级、块引用、双链、YAML 属性 | 机器可判定的信任与新鲜度 |
| OKF v0.2 | 信任、来源、生命周期与版本字段 | 检索策略（spec 明确为 non-goal） |
| Agent Deck Harness | 派发、运行时工具、回写 | 知识格式（不自造） |

## 2. Obsidian 原生语法基线（硬约束）

**笔记正文只允许 Obsidian 原生可渲染语法**，自定义引用语法（如 `path#^id@hash`）绝不写进 `.md`；不认识的第三方语法原样保留。

| 语法 | 形态 | 契约说明 |
| --- | --- | --- |
| 双链 / 嵌入 | `[[笔记]]`、`[[笔记#^块号]]`、`![[笔记#标题]]` | 块首/块尾/独占带子块判强信号，句中提及判弱信号；嵌入参与上下文但不入统计 |
| 块号 / 脚注 | 行尾 `^block-id`、`[^id]` + `[^id]: 定义` | 块号文件内唯一；脚注是证据链载体 |
| 属性 / 标签 | YAML frontmatter、`#tag` | 现有 `domain`/`def`/`type`/`father` 全保留；`#tag` 排除 `💬` 内未转义假标签 |
| 注释 / 大纲 / 标注 | `%%…%%`、`- `/`1.` 缩进、`> [!note]` | 注释剥离不作证据；层级只由缩进决定；callout 不入大纲层级 |

## 3. 锚点引用协议（机器侧，不写进笔记）

```text
ref     := { target, subpath?, anchor?: { kind, hash } }
kind    := hard（path#^blockId）| soft（标题路径 + 首行规范化 sha256 前 8 位）
```

- **路径为 canonical 身份**：按 Obsidian 最短路径解析后固化为路径（保留原文供无损回写）；重复块号取首个并告警。
- **软锚点防静默降级**：未命中时明确返回「锚点已漂移 + 最近候选（标题 + 首行）」，严禁拿文件开头冒充；每次 `read(ref)` 返回 `changedSinceDispatch`。

## 4. 节点元信息与 `father` 单向化

- **只读 OKF 映射**：`def → description`、`type` 原值保留、`domain` / `category` / `father` 作结构边、`aliases` 作 `title` 候选、`related` 降为弱结构边、未知键原样保留；派发注入只带 4–6 个核心键，不整块 dump frontmatter。
- **`father` 为唯一声明源**：`sons` 仅在内存派生（`vault-index.js` `sonsByFather`），不读也不写回原笔记；断链标注为待写概念不报错。

## 5. 派发注入层（一次性，预算受限，前稳后动）

- **核心机制（`src/delegation/harness.js` / `src/delegation/delegation.js`）**：按跨轮次稳定度「前稳后动」装配以保护 KV Cache；`estimateTokens()` 采用中英加权（中文 `1.25` / ASCII `0.28`），默认外围预算 `DEFAULT_PERIPHERAL_TOKEN_BUDGET = 950`。
- **能力分流与仓内分工**：`canAgentReadLocalFiles()` 对可自读文件的 CLI/ACP 后台与终端自动切入 `entryMapMode`（仅给路径、OKF 摘要与标题行号 TOC），桌面剪贴板交接保留摘要内联；`detectRepoRuleFiles()` 引导仓库根 `AGENTS.md`/`CLAUDE.md` 与跨仓记忆分工不叠塞；本地项目可逆软路由（`src/projects/route.js`）经 `AGENTS.local.md` + `AGENTS.md` 受管提示向 Codex/DSH 暴露单篇可信项目笔记（绕过 MCP 过滤，拒绝私密/排除笔记与规则冲突）；详图见 [`information-flow.zh-CN.md`](information-flow.zh-CN.md)。

| 顺序 | 内容 | 上限 / 裁剪规则 |
| --- | --- | --- |
| 1 | **最稳前缀**：全局指令 + 可用工具/MCP 用法 + 技能卡路径 | 固定不变，不插动态内容 |
| 2 | **次稳入口**：本文属性摘要（4–6 键）+ 祖先链（不含兄弟分支） | 属性 300 字；祖先链 ≤ 12 行 |
| 3 | **引用外置**：`[[双链]]` 摘录（`def` → 正文 → 反链退路）+ 邻居 + 证据 | 反链 ≤ 3×200 字；邻居 ≤ 8×60 字；证据 ≤ 5 条 |
| 4 | **动态末端**：资料边界声明 + Dream 记忆 + 当前块正文 + `❓/✍️` 问答 | 当前块沿用 6000 字上限，永不静默裁剪任务正文 |

- **透明裁剪**：优先裁第 3 段再裁第 2 段，任何裁剪必写省略声明与 `read()`/`related()` 提示；长笔记截断附后续章节行号目录。
- **任务域分流（0 额外模型成本）**：工程域（命中 `projectFolders` 或 `cwd !== vaultPath`）优先注入同项目 `lesson`、保留 `preference`、过滤个人 `fact`；个人/写作域优先注入 `preference` 与 `fact`/`pattern`；纯通用外部问答 `0` 注入（`ConfirmSendModal` 可单条取消勾选兜底）。

## 6. 运行时工具（纯 Node 内核 + CLI + stdio MCP）

- **实时可见性与隐私复核**：普通记忆的索引、检索、单条读取与画像每次按当前文件判定可见性（等长、等 `mtime` 也要重读，仅内容一致时复用解析）；转为 `private: true` 或读取失败立即排除，恢复公开按新内容返回。
- **数据目录与迁移动作**：下文 `Agent Deck/` 为默认 `dataDir`。CLI/MCP 按所选宿主 `dataDir` 定位记忆、共享与交接（单独指定路径优先），兼容 UTF-8 BOM、正斜杠与大小写不敏感 `.md`；迁移前写未完成清单并暂停整理与索引，失败补偿 SQLite 任务引用，成功同步整理进度，刷新仅替换可确认未手改的索引与画像；索引隔离默认与当前生成文件及旧目录冲突文件，保留普通笔记中的同名子目录。

| 动词 | 输入 | 输出与约束 |
| --- | --- | --- |
| `vault_find` (`vault-find`) | `query`, `k=8`, `domain`, `type`, `tag`, `fulltext=true` | 命中的非私密用户笔记、OKF 摘要与高亮片段（`node:sqlite` FTS5 `trigram` + 2 字词回退；严禁返分数，排除 AI 子树/生成目录/记忆库） |
| `vault_read` (`vault-read` / `vault-outline`) | `ref` / `mode="read"\|"outline"` / `start_line` / `max_lines` / `expected_hash` / `include_ai_logs=false` / `include_handoff=false` | `outline` 返回标题树与块锚；`read` 返回正文、`changedSinceDispatch` 与子锚点（剥 `^ad-*`，留 `^mem-*`/6 位锚；默认过滤 AI 日志与生成文件；`include_handoff=true` 保留结构化交接子块并放行 `Agent Deck/归档/对话/` 与 `Agent Deck/流转/交接/` 及旧目录；私密硬拒） |
| `vault_related` (`vault-related`) | `ref`, `k=8` | 一跳结构邻居（`father`/`sons`/`domain`/强信号反出链）+ 关联 Dream 记忆（必带人话 `why`，不返分数） |
| `context_brief` / `memory_search` / `memory_inspect` / `memory_propose` / `task_checkpoint` + `hook` | 见 [`architecture-and-boundaries.md`](architecture-and-boundaries.md) | MCP v2（8 工具 / 6 只读；`memory-only` 4 / 3）：`context_brief` 1 轮装配 L2+L3、`memory_search` 强制 `withBudget` + Zero-Hit 自愈、`memory_inspect` 合一精读与 1–2 跳图谱、`--allow-write` 开 `memory_propose`（近似去重预警 + `supersedes` / `conflicts_with`）与 `task_checkpoint`（`cp-<slug>-<id8>-r<NNNN>.md` 原子 `wx` CAS + `idempotency_key` 幂等）；DSH + Claude Code `hook`（`task_id \|\| session_id` 去重） |

- **索引与跨宿主路径**：`src/context-core/`（`config.js` `readVaultFileStrict()` 与 `shared-memory.js` `assertNoEscape()` 防悬空/中间软链穿透，证明见 [`path-layer-formal-proofs.md`](path-layer-formal-proofs.md)，版本见 [`architecture-and-boundaries.md`](architecture-and-boundaries.md)）兼容 `.obsidian/`、`.outline-journal/`、`--config-dir` 与纯目录，维护 `~/.agent-deck/index/*.json` + `*.fts.sqlite`（`cjk_bigrams` + `bm25(0.0, 4.0, 2.0, 1.0)` + WAL/`busy_timeout`）。
- **AI 产物屏蔽、脱敏遥测与 `status: proposed` 隔离**：`note-hygiene.js` 在通用检索（`vault_find` / Dreaming）中整树屏蔽日记 AI 自动记录、`<!-- ad-* -->` 与 `Agent Deck/` 生成目录（含 `Agent Deck/共享记忆/`、`Agent Deck/流转/交接/` 及旧版同名目录，保留手写与 `✍️ 答：`）；显式交接读取（`vault_read` `include_handoff=true`）可保留结构化交接子块与 `Agent Deck/归档/对话/` / `Agent Deck/流转/交接/`（兼容旧 `Answers/` / `交接/`）；`memory_propose` 与 `task_checkpoint` 仅写 append-only `status: proposed`，人工确认前隔离于默认检索/注入/共享层之外。`mcp-telemetry.js` 将脱敏调用日志写入 `~/.agent-deck/traces/mcp-YYYY-MM-DD.jsonl`（14 天清理，不落原始查询明文），将外部命中账本追加写入 `~/.agent-deck/index/<vaultHash>.hits.jsonl`（绝不并发写插件 `data.json`）。
- **LSP 帧头与 9 家外部客户端**：`mcp.js` 兼容先 `Content-Type` 后 `Content-Length`；`mcp-clients.js` 探测真机 `node`（兼容 macOS GUI 精简 `PATH`）并一键写入 9 家外部客户端。
- **项目术语与领域召回**：`context_brief(mode="glossary")` / `glossary` 按需查询 `Projects/<项目>/术语表.md`；`memory_search` 支持 `cwd`/`project` 自动推导 `domain`/`isCodeProject` 与同领域已确认记忆小幅加权；`with_source` 优先按块锚回读并附漂移提示。

## 7. 回写、信任推导与演进边界（规划见 `docs/roadmaps/`）

- **回写与审计日志**：日记块信任走可被 `stripInternalIdentifiers` 剥离的 `<!-- ad-attest: {...} -->`；目录级 `log.md` 按日记录语义变更（不走 git diff）；单端验证不得外推双平台通过。
- **L0/L1/L2 证据链与逐字核验**：`src/memory/store.js` 兼容旧版 `sources[].原文：` 与原生 Obsidian 脚注 `[^id]: [[X#^anchor]] "quote"`（不改写旧笔记）；`verifyMemoryCitations()`（CLI `read` / MCP `memory_inspect` / `with_source`）复用隐私闸门与 `matchVerbatimQuote()` 核对，锚点漂移/引文不匹配/私密受限统一标「无法核实」。
- **四维正交字段与信任推导**：已拆分 `status`（`active`/`deprecated`/`superseded`/`proposed`）、`verified[]`（兼容标量 `verified: true` + `verified_by`）、`supersedes`/`superseded_by`、`verdict`（`pending`/`confirmed`/`refuted`）；含 `human:` ⇒ `human-reviewed`，仅非 `human:` ⇒ `machine-confirmed`（不入人类常驻画像），无记录按来源衍生；`now >= stale_after` ⇒ `stale`。
- **待定画像契约**（规划见 [`vision-markdown-harness.zh-CN.md`](../roadmaps/vision-markdown-harness.zh-CN.md) 与 [`harness-roadmap.zh-CN.md`](../roadmaps/harness-roadmap.zh-CN.md)）：
  - **画像字段契约**：一文件一字段（`type: 画像`），只写可观察行为证据（禁止人格标签）；`status: proposed` 禁入 prompt，Base 只读展示，勾/叉/改经插件命令或审阅视图落盘。

## 8. 红线与已决架构

1. 笔记正文仅写 Obsidian 原生语法；自定义引用与 `ad-` 内部注释只活在机器侧且可被 `stripInternalIdentifiers` 剥离。
2. 不静默丢上下文（裁剪必附省略声明）、不存黑盒相似度分数（每条关联带 `why`）、软锚点漂移明确报错、缺数据不估算、不强迫旧笔记全库合规。
3. **隐私 0 泄露高于来源溯源**：共享快照与 shared 范围检索仅采纳发布清单中身份和内容一致的有效共享条目。发布时排除私密目录，检查描述等元数据，更新或撤销时保留手改副本并从清单移除。共享发布或目录导出时按三档重写引用——同在共享集内转相对 `.md` 链接；非私密但未共享降为可读文本/日期；命中 `private: true` 或 `excludedDirs` 则连标题与原文引文一并剥离并标 `redacted (private source)`。
4. **纯 Node 受控提案口**：`context-core` MCP/CLI 允许 append-only 写入 `status: proposed` 候选记忆（`memory_propose`）与任务检查点（`task_checkpoint` / `handoff-propose`），禁止直接覆盖用户正文或共享发布层。检查点按 `cp-<slug>-<id8>-r<NNNN>.md` 走原子 `wx` CAS 防并发静默覆写，frontmatter 字符串转义控制字符并在读取时还原。
5. **已定架构**：`sonsByFather` 内存派生不落盘；纯 Node CLI 与 stdio MCP 同源双出；文件系统正本 + `~/.agent-deck/index/` 增量 JSON + SQLite FTS5 已同步至 Outline Journal 共用（待定：`def ↔ description` 双向同步与按 `type` 默认 TTL）。
