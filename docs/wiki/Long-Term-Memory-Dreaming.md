**中文** ｜ [English](Long-Term-Memory-Dreaming.en)

# 长期记忆闭环（Dreaming）

Agent Deck 不只记录「今天 AI 干了什么」，还通过 **Dreaming** 把散落在日记与委派中的经验沉淀成可维护的长期记忆，再在未来派活时自动注入，形成完整闭环：

```text
日常干活 / 委派 → 自动记入日记 → Dreaming 提炼候选记忆 → 人工审阅确认 → 下次派活自动注入
```

## 1. 两种记忆库模式

在「设置 → Dreaming」中可选择存储模式（两者互斥，支持显式迁移）：

- **一文一条模式（推荐）**：每条记忆是 `Agent Deck/记忆/*.md` 下的独立 Markdown 文件，frontmatter 包含 `id / title / kind / type / state / date / sources`。
  - 可用 Obsidian **Base 表格**（`Agent Deck/记忆.base`）按类型与状态筛选排序。
  - 可在 **记忆看板** 里按状态三列拖拽管理。
  - 支持 **逐条审阅**（确认 / 拒绝）。
- **单文件模式**：集中写入 `Agent Deck/长期记忆.md`，严格保留你手写的前言与手工内容，仅更新 `<!-- ad:memory:start -->` 生成区块。

## 2. 溯源、Pin 提权与记忆体检

- **双向溯源与微徽标**：每条记忆都附带来源日记的块号链接（`^mem-*`），Agent 注入后可回原文核对；被提炼的那一行日记也会获得反向回链。编辑器会将行尾 `^mem-*` 锚点折叠渲染为轻量微徽标，兼顾跳转与正文整洁。
- **待审提案隔离（`status: proposed`）**：外部客户端通过 `--allow-write` 调用 `memory_propose` 写入的候选条目固定落为 `status: proposed` 并记录于 `<目录>/log.md` 审计日志，默认从常规 `memory_*` 检索与派发提示词中隔离；在记忆看板中带「AI提炼·未确认」徽标，人工确认后自动升格为 `active`。
- **关键记录提权**：在日记或视图里把某一轮记录 Pin 住（`<!-- ad-pin -->`）后，Dreaming 会优先把该条纳入提炼批次并提权。
- **记忆体检与整理**：运行命令 `记忆：体检`，一键汇总无来源、待确认与疑似重复的记忆条目；支持定期合并去重并把超期失效条目自动归档至 `archive/`。
- **记忆导入**：支持从 `.md / .json / .zip` 导入外部记忆，提供 0 Token 拆条或模型提炼两种方式。
- **记忆图谱（Memory Graph）**：运行命令「打开记忆图谱」（或在「设置 → Dreaming → 记忆库工作区」点击按钮），以「编辑室 / 星图」双视觉风格浏览概念聚类、筛选核验状态并跳回原笔记（支持搜索命中自动适配相机、空结果一键重置与 `Esc` 退出聚焦）。

## 3. 外部 Agent 接入（MCP / CLI）

在「设置 → 实验功能 → 外部 Agent 接入（MCP / CLI）」中，支持一键探测并写入 **9 家外部客户端**（Claude Code、Codex、Cursor、Antigravity、Claude Desktop、Gemini CLI、OpenCode、DeepSeek Harness 桌面版/ACP）：

- 通过零依赖 `memory-query` CLI 与 stdio `memory-mcp` 暴露记忆检索（`memory_*`）与基于内置 SQLite FTS5（含 `cjk_bigrams` 二元中文索引与列权重 BM25 排序）的全库检索（`vault_*`），支持切换全部 9 个工具或仅 `memory_*` 5 个工具，以及按需开启 `--allow-write` 提案写入。
- 全库检索默认排除日记中的 AI 自动记录子树（`excludeAiLogs`）与 `Agent Deck/` 生成目录，且通过严格路径校验防止符号链接越界，与 Dreaming 默认从 AI 自动记录中提炼经验（`scope: ai-records`，可选 `all`）形成双向焦点隔离。

## 4. 隐私边界与安全护栏

- **本地优先**：Dreaming 每日自动整理（`dream.enabled`）默认关闭，只有在你主动启用或手动触发时，才会把最近 14 天的 AI 自动记录（或切换为全部日记）发给你配置的本地 CLI 或 OpenAI 兼容模型；自动调用 API 计费前会先征求确认。
- **`private` 隔离**：标记了 `private` 的笔记永远不会随派发或记忆提取外发。
- **离线安全回放**：可在 Dashboard 中一键回放近 7 / 30 天的历史工具调用，输出按高 / 中 / 低危分组的脱敏审计报告（`Agent Deck/安全审计.md`），并在 frontmatter 中维护白名单同步给实时 ACP 权限护栏。
