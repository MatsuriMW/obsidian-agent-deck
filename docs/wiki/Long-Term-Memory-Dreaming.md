**中文** ｜ [English](Long-Term-Memory-Dreaming.en)

# 长期记忆闭环（Dreaming）

Agent Deck 不只记录「今天 AI 干了什么」，还通过 **Dreaming** 把散落在日记与委派中的经验沉淀成可维护的长期记忆，再在未来派活时自动注入，形成完整闭环：

```text
日常干活 / 委派 → 自动记入日记 → Dreaming 提炼候选记忆 → 人工审阅确认 → 下次派活自动注入
```

## 1. 两种记忆库模式

在「设置 → Dreaming」中可选择存储模式（两者互斥，支持显式迁移）：

- **一文一条模式（推荐）**：每条记忆是 `Agent Deck/记忆/*.md` 下的独立 Markdown 文件，frontmatter 包含 `id / title / kind / type / state / date / project / domain / sources` 等元信息（委派和内部查询会在本地解析元数据，仅按需传递正文和必要字段，不把整段 YAML 塞进上下文）。
  - 可用 Obsidian **Base 表格**（`Agent Deck/记忆.base`）按项目、领域、类型与状态筛选排序；新建库默认提供按项目和按领域分组视图，图谱补齐与归档会无损保留你在现有 Base 中手改的列、筛选与排序。
  - 可在 **记忆看板** 里按状态三列拖拽管理，并设有独立「待审提案」入口与批量/逐条确认操作。
  - 支持 **逐条审阅**（确认 / 拒绝、切换常驻画像 `always_inject`、直接补项目归属或设为共享、跳回单条局部图谱）。
- **单文件模式**：集中写入 `Agent Deck/长期记忆.md`，严格保留你手写的前言与手工内容，仅更新 `<!-- ad:memory:start -->` 生成区块。

## 2. 溯源、项目术语表、图谱与精准召回

- **双向溯源与微徽标**：每条记忆都附带来源日记的块号链接（`^mem-*`），Agent 注入后可回原文核对；被提炼的那一行日记也会获得反向回链。编辑器会将行尾 `^mem-*` 锚点折叠渲染为轻量微徽标，兼顾跳转与正文整洁。
- **一项目一份术语表（Project Glossary）与快捷更正**：每个项目在 `Projects/<项目名>/术语表.md`（或项目主页 `glossary: "[[路径]]"` 指定笔记）维护权威术语定义与别名，同一个简称在不同项目可保留独立含义，项目未知时不猜测。在项目工作台点击 **「更正项目术语」** 即可即时提交更正，审批前继续读取旧定义，并在 **逐条审阅** 核对原话与目标版本后写回术语表；撤回新版时旧版保持退役状态，支持通过 CLI `glossary --history` 或 MCP `memory_glossary` 回查全部已批准变更历史。
- **学习信号与归属审阅**：在一文一条模式下，任务下记录的 `✍️ 答：术语更正：简称 = 新定义`、`✍️ 答：验收通过：结果` 或 `✍️ 答：已实测：结果` 会被 Dreaming 识别并生成可检查的待审提案；新提炼条目优先继承来源任务的项目与来源笔记/项目主页的领域，归属不明或冲突的提案标为 `scope_pending: true`，需在审阅中选定项目或明确设为共享后才能进入召回范围。
- **待审提案隔离（`status: proposed`）与版本绑定**：Dreaming 新提炼、替换、合并以及外部客户端通过 `--allow-write` 调用 `memory_propose` 写入的候选条目默认落为 `status: proposed` 并记录于 `<目录>/log.md`，默认从常规 `memory_*` 检索、图谱首屏与派发提示词中隔离；已确认记忆不会被未经审阅的改写绕过停用。
- **关键记录提权**：在日记或视图里把某一轮记录 Pin 住（`<!-- ad-pin -->`）后，Dreaming 会优先把该条纳入提炼批次并提权。
- **记忆体检与整理**：运行命令 `记忆：体检`，一键汇总无来源、待确认、>90 天零命中 AI 候选与疑似重复的记忆条目；支持定期合并去重并把超期失效条目自动归档至 `archive/`。
- **记忆导入**：支持从 `.md / .json / .zip` 导入外部记忆，提供 0 Token 拆条或模型提炼两种方式。
- **记忆图谱（Memory Graph）**：从项目工作台点击 **「打开项目记忆图谱」** 默认聚焦当前项目有效且已确认记忆，从单条记忆打开则展示 **一跳邻域**；使用不同连线区分 **补充（`extends`）**、**替代（`supersedes`）**、**冲突（`conflicts_with`）** 与 **来源块**，待审、历史版本与来源节点按需展开，在图内即可直接打开单条审阅或跳回原笔记块。
- **精准召回与噪音控制**：派发与自动召回严格隔离项目边界；当查询包含非项目词时自动剔除当前项目名回声、不把项目主页当隐式种子，并取消同项目单泛词免检；支持通过 `description` / `tags` / `concepts` 中的日常口语症状触发正式记忆，顶部高分明确时自动剪枝低相关尾巴（允许少于 5 条甚至留空），并过滤英文问句高频虚词、扩展规则单复数别名且对同来源结果做轻度降权。

## 3. 外部 Agent 接入（MCP / CLI）

在「设置 → 实验功能 → 外部 Agent 接入（MCP / CLI）」中，支持一键探测并写入 **9 家外部客户端**（Claude Code、Codex、Cursor、Antigravity、Claude Desktop、Gemini CLI、OpenCode、DeepSeek Harness 桌面版/ACP）：

- 通过零依赖 `memory-query` CLI 与 stdio `memory-mcp` 暴露 **11 项只读工具**（7 项 `memory_*`：`memory_index / memory_profile / memory_glossary / memory_search / memory_read / memory_recent / memory_graph`，均支持 `--scope all|shared` / `scope=shared` 限定读取已发布共享层；以及 4 项基于内置 SQLite FTS5 `trigram` + `cjk_bigrams` 二元中文索引的全库检索工具 `vault_*`）与 `memory://index`、`memory://profile` 资源；支持切换全部工具或仅 `memory_*`，按需开启 `--allow-write` 启用 `memory_propose` 与 `handoff_propose` 只增提案写入。
- `memory_search` / CLI `search` 支持 `--domain` / `domain` 显式领域筛选；`with_source` 优先按块号回读，无块号时按原始行范围与原话复核，原文漂移时明确提示；`vault_read` / CLI `vault-read` 支持 `include_handoff=true` / `--include-handoff` 显式读取任务交接子树、`Agent Deck/Answers/` 与 `Agent Deck/交接/`；仅面向 DeepSeek Harness（`dsh-desktop` / `dsh-acp`）提供零 LLM 的 `agent/pre-step` Direct Recall Hook 与会话级去重。
- 全库检索默认排除日记中的 AI 自动记录子树（`excludeAiLogs`）与 `Agent Deck/` 生成目录，且通过严格路径校验防止符号链接越界，与 Dreaming 默认从 AI 自动记录中提炼经验（`scope: ai-records`，可选 `all`）形成双向焦点隔离。

## 4. 隐私边界与安全护栏

- **本地优先**：Dreaming 每日自动整理（`dream.enabled`）默认关闭，只有在你主动启用或手动触发时，才会把最近 14 天的 AI 自动记录（或切换为全部日记）发给你配置的本地 CLI 或 OpenAI 兼容模型；自动调用 API 计费前会先征求确认。
- **`private` 隔离**：标记了 `private: true` 的笔记在建立概念目录、别名、关系索引和原始材料采集前即被硬拦截，永远不会进入 Dream 模型输入、派发、图谱或 MCP/CLI 返回结果。
- **离线安全回放**：可在 Dashboard 中一键回放近 7 / 30 天的历史工具调用，适配 22 家内置客户端（含 Antigravity 参数与路径归一化、DeepSeek Harness `tool-call`、WorkBuddy 桌面端 `function_call`、Kimi Wire、Gemini CLI `.json` 与 v0.70+ `$patch` JSONL、ChatCut 与隔离 ACP 转录、Hermes SQLite 活跃/压缩会话）及自定义追踪源（`customTrackingFormat` 路由），并在报告中显式列出无本地工具日志的云端/加密客户端；输出按高 / 中 / 低危分组的脱敏审计报告（`Agent Deck/安全审计.md`），并在 frontmatter 中维护白名单同步给实时 ACP 权限护栏。

## 5. 按条共享记忆发布与可移植导出

如果你想把挑选好的项目规范与已核验经验交给其他 Agent 或外部 Markdown 工具读取，同时把个人记录与私密笔记留在库内：

- **严格默认私有（`scope: private`）**：既有记忆文件默认视为私有且无需迁移；标记了 `private: true` 的笔记禁止设为可共享。你可以在**逐条审阅**中勾选「允许发布到共享记忆层（`scope: shared`）」，**记忆看板**卡片会显示「已共享」徽章，也可运行命令按单条或按项目批量切换：
  - `记忆：将当前记忆设为可共享（scope: shared）`
  - `记忆：撤销当前记忆的共享（改回 private）`
  - `记忆：按项目批量共享 / 撤销共享…`（自动跳过 `private: true`、待审与未确认条目）
- **低噪入口与修改后自动 / 一键重发布**：发布、批量共享、导出与只读 MCP 按钮统一收在 **设置 → Dreaming → 与其他 Agent 共享记忆 → 更多设置** 折叠区中：
  - **预览、幂等发布与差集撤销**：点击 **「预览并发布共享记忆」**（或运行命令 `记忆：发布共享记忆（预览）`，或 CLI `share-preview` / `share-publish`）。插件会把有效、已核验且未标私密的 `scope: shared` 条目幂等复制为 `Agent Deck/共享记忆/` 下的真实 Markdown 文件（不使用软链接，避免 iCloud / Git 断链），并在 `_published.md` 记录内容 hash；撤回某条共享并再次发布时按 ID 差集自动删除对应已发布副本。
  - **一键 / 自动重发布**：可在折叠区开启 **`修改共享状态后自动重发布`**（默认关闭）；关闭时，在审阅或命令行切换共享状态后，通知栏会直接提供 **「立即发布」** 与 **「预览」** 一键按钮，无需再翻回设置页。
- **可选 CLI 筛选与附带规范**：命令行 `share-preview` / `share-publish` 仍支持 `--audience`（明确仅作发布筛选，**不是访问控制**）与 `--note <相对路径.md>`（附带导出的库内规范笔记）。
- **三层自动链接重写与私密脱敏**：发布与导出按以下优先级自动重写内容：
  1. 指向 `private: true` 或排除目录的双链/来源 → **最高优先级替换为脱敏占位文本**（即使带 `--no-portable` 也会执行，私密隔离严格高于溯源）；
  2. 指向本次同样在共享发布/导出集合内的笔记（含附带规范笔记，且开启可移植模式，默认开启）→ 自动改写为相对路径标准 Markdown 链接 `[名称](./相对路径.md#标题)`；
  3. 指向共享集合之外的非私密笔记（可移植模式下）→ 自动降级为可读纯文本，避免在外部工具里留下失效 `[[双链]]`。
- **外部文件夹导出与只读共享 MCP**：在「更多设置」点击 **「导出可移植目录…」**（或 CLI `share-publish --out <目录> [--note 相对路径.md] [--no-portable]`）即可导出给任意外部 Markdown 编辑器/工具直接打开；点击 **「复制只读共享 MCP 配置」** 可直接复制带 `--scope shared` 的只读 MCP 配置供外部客户端接入。
