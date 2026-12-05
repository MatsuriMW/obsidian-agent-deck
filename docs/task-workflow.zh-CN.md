# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows、Linux 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **手动工作日志**。「更多 → 工作日志」可选择 Agent 并手动生成或增量更新独立日报。时间和状态来自当日日记，手写内容保留。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

## 近期交付基线

### 1.18.0 · Obsidian Tasks、日记任务预约与手动工作日志（2026-12-06）

- macOS Obsidian 临时库覆盖 Tasks 兼容和 Codex 定时派发，分别验证自定义状态、结果回写、错过标记与内部块号隐藏。 在同一宿主用测试 CLI 验证手动生成、增量更新、手写保留和投递及日报去除块号。

### 1.17.0 · 微内核、21 家垂直驱动、SQLite/Worker、原生 Socket IPC 与证据核验（2026-12-04）
- **核心改动**：
  - **Phase 3（微内核 + 全量垂直驱动）**：新增 `src/kernel/`（`TypedEventBus` + 5 个 Bounded Context + `bindContextFacade`）消除 `src/main.js` ~220 个手工转发壳（`630` → `334` 行），跨文件 `plugin.<prop>` 由 `281` 压至 `< 20`，DAG 深度由 `25` 压平至 `17`；完成全量 21 家内置 Agent 到 `src/drivers/` 垂直迁移并收口 `harness-detect` / `desktop-sessions` / `conversation` 硬编码分支。
  - **Phase 4 & 4.3（响应式 UI + 模块化 Swift + 5k 对抗与证据核验评测）**：`dashboard.js` 与 `workbench-modal.js` 切换 `ui-reactive` 键值协调；`src/menubar.swift` 拆分为 `src/menubar/*.swift` 并切 Unix Socket NDJSON IPC；落地 L0/L1/L2 `matchVerbatimQuote` / `verifyMemoryCitations`（兼容旧 `原文：` 与 `[^id]` 脚注）、`verified[]` 四维正交信任推导（`machine-confirmed` / `human-reviewed`，`MEMORY_QUERY_ASSET_VERSION = 21` / `MEMORY_MCP_ASSET_VERSION = 20`）；`eval-context.mjs` 扩至 5,000 篇对抗语料（`p95 < 30ms`）+ 证据核验与四维正交反饱和门禁。
- **门禁覆盖**：macOS `npm run lint`、`npm test`（`136` 套）、`npm run eval`、`npm run check:dead`、`npm run build`、`npm run check:deploy`、`swiftc -typecheck`、`swiftlint`、`git diff --check` 全通；Windows / Linux 与 Obsidian GUI 尚未真机实测。

### 1.16.0 · 自定义追踪源与 Windows GUI PATH 修复（2026-12-03）
- **核心改动**：
  - **自定义追踪源（Custom Tracking Sources）**：支持通用 JSONL 事件流、Claude/WorkBuddy/Codex JSONL 与 OpenCode/千问办公 SQLite 五类格式；提供一键「扫描发现」、选目录自动嗅探格式、「复制接入 Prompt 给 AI」与卡片实时诊断（`USAGE_CACHE_VERSION = 34`），并同步双语 README 与 Wiki。
  - **Windows GUI `PATH` 修复（[#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21)）**：修复 `cleanEnv()` 及 `llm.js` `buildEnv()`/`resolveBin()` 在 Windows GUI 进程 `Path`/`PATH` 大小写共存时丢失系统 `PATH` 的问题，新增跨平台回归单测。
- **门禁覆盖**：macOS `npm run lint`（`eslint` + `lint-arch` / `lint-design`，`226` 个 `src/` 文件 · `0` 循环依赖）、`npm test`（`130` 套）、`npm run eval`、`npm run build`、`npm run check:deploy`、`git diff --check` 通过。

## 当前未测空白（待后续实机验证）

- **Windows / Linux 桌面实机 GUI**：近期改动（含 [#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21) Windows GUI `cleanEnv()` 修复，macOS 上已过 `win32` 模拟单测）尚未在 Windows / Linux 真机执行 Obsidian 手动界面验收。
- **Outline Journal 宿主实机**：`1.15.x` 尚未在 Outline Journal 桌面端实机回归。
- **DeepSeek Harness Desktop 图形界面**：仅验证至 ACP 首步 `agent/pre-step` Hook 回调，未在 DeepSeek Desktop GUI 端到端跑完模型回复。
- **自定义追踪源（Custom Tracking Sources）**：已完成 macOS 自动化回归与本机真实目录扫描验证，尚未在 Obsidian GUI 手动点选及 Windows / Linux 真机实测。

## 常用验证与安装命令

```zsh
npm run lint && npm test && npm run eval && npm run build && npm run check:deploy && git diff --check
npm run install:plugin -- <Vault路径>
obsidian vault=<Vault名> plugin:reload id=agent-deck
```
