# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows、Linux 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **手动工作日志**。「更多 → 工作日志」可切换「日志 / 周报 / 月报」并选择 Agent 与日期/月份，按当前日记命名格式保存独立短文报告到 `Agent Deck/工作日志/`，保留 `## 手写补充` 小节。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

## 近期交付基线

### 1.21.1 · 按条共享记忆设置降噪、按项目批量共享与自动重发布（2026-12-08）

- **核心改动**：将按条共享发布按钮统一收纳进 **设置 → Dreaming → 与其他 Agent 共享记忆 → 更多设置** 折叠区，移除低频 `发布筛选受众`/`附带导出的规范笔记` 文本框与 2 条重复命令（CLI `--audience`/`--note` 仍保留）；新增 **`记忆：按项目批量共享 / 撤销共享…`**（`filterProjectShareCandidates` / `setProjectMemoryScope` / `ProjectShareBatchModal`，含 `private: true` 二次核验）与 `autoPublish` 开关（关闭时 Notice 直接提供「立即发布」「预览」一键按钮）；修复 `publishSharedMemories` 缺 `vaultPath` 返回值与三语示例/双语 Wiki 看板勾选表述误差。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm test`（`143` 套全通）、`npm run eval`、`npm run check:deploy`、`git diff --check` 与 Obsidian `demo-vault` `cua-driver` + 磁盘/CLI 实机端到端全通；沿用 `[skip ci]` 本机直发 Release，Windows / Linux 桌面待测。

### 1.21.0 · 跨 Agent 任务接力、通用交接包与按条共享记忆发布（2026-12-08）

- **核心改动**：落地任务交接闭环（`src/context-core/task-handoff.js`，`🔁 交接`、`📂 工作目录`/`📌 版本`/`📦 产物`/`✅ 已完成`/`🧪 验证`/`⏭️ 待办`、`isGitWorktreeDir`/`inspectGitWorktree`、看板「换 Agent 重派」与 `prevCwd` 透传、`vault_read(include_handoff=true)`、`handoff_propose`、任务/看板「插入交接记录（自动预填）」与「复制交接包（粘贴到任意客户端）」并修复 `J.kwLine()?.kw` 菜单判空）；落地 M3.2 共享记忆发布层（`src/context-core/shared-memory.js`、`scope: shared`/`audience` 开关与发布预览、三档可移植链接重写与私密脱敏、`_published.md` 差集撤销、`--scope shared` CLI/MCP `MEMORY_QUERY_ASSET_VERSION = 23`/`MEMORY_MCP_ASSET_VERSION = 22`）；升级三语示例笔记与 `task-handoff-relay.webp` CDN 配图。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm test`（`143` 套全通）、`npm run eval`、`npm run check:deploy`、隔离 worktree `Antigravity/DSH/Orca -> Codex/DSH` 实测，以及 `cua-driver` 在 Obsidian `demo-vault` 菜单/预填/交接包/Dream 按钮实机验收全通；`Qoder -> OpenCode` 因真实额度耗尽停止，Windows / Linux 桌面与 Orca 实际粘贴回写待后续验证。

### 1.20.6 · Grok Build 追踪委派兼容、Tier 1/2 精简与 SSH 模块拆分（2026-12-08）

- **核心改动**：适配 Cursor 改名 Grok Build（保留内部 ID `"cursor"` 兼容旧笔记与配置，更新 UI/三语/菜单栏/MCP 展示名、Hook v3 支持 `cursor_version`/`grok_build_version`、`composerHeaders` 与 `Grok Build` 状态库优先读取、`Grok Build.app`/`grok-build` 探测 `HARNESS_DETECTION_VERSION = 7` 及内置 `anysphere.cursor-agent-worker` `cursor-agent` 兜底）；完成 Tier 1 死代码/CSS/孤立翻译键清理与 Tier 2 结构去重（`hook-session-core.js`、`agent-registry.js`、`usage-adapters.js`、sync/async 适配器、设置列表及同作用域 CSS 选择器，保留老版本迁移分支）；拆分 `src/remote-ssh-manifest.js` / `src/remote-ssh-wire.js` 并修复 `test/windows-compat.test.mjs` 跨日脆弱断言。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm run lint:design`、`npm test`（`141` 套全通）、`npm run eval`、`npm run check:deploy`、`swiftc -typecheck src/menubar.swift`、`swiftlint` 与隔离 Grok Build E2E 冒烟全通；沿用 `[skip ci]` 本机直发 Release（缺 CI 构建来源证明与自动 Discord 通知；Windows / Linux CI 与实机待测）。

## 当前未测空白（待后续实机验证）

- **Grok Build `3.33.34` 桌面重启活体实测**：已完成 Hook v3、`composerHeaders`、隔离 E2E 与内置 CLI `acp` 握手验证；桌面应用重启替换 `Grok Build.app` `3.33.34` 后的真实对话事件采集与活体 `@cursor` ACP 委派待发版后实际收尾验证。

- **SSH 远端服务器追踪**：已完成 macOS Obsidian + OrbStack Ubuntu 虚拟机（`ad-ssh-qa8@orb`）全链路 GUI 实测，Windows / Linux 桌面端的 `ssh` / `BatchMode` 交互仍待实机验证。

- **Windows / Linux 桌面实机 GUI**：近期改动（含 [#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21) Windows GUI `cleanEnv()` 修复与本轮 Windows 全栈路径/CRLF/编码/子进程与适配器兼容加固 `USAGE_CACHE_VERSION = 38`、`MEMORY_QUERY_ASSET_VERSION = 23`、`MEMORY_MCP_ASSET_VERSION = 22`，macOS 上已过 `test/windows-compat.test.mjs`）尚未在 Windows / Linux 真机执行 Obsidian 手动界面验收。
- **Outline Journal 宿主实机**：`1.15.x` 尚未在 Outline Journal 桌面端实机回归。
- **DeepSeek Harness Desktop 图形界面**：仅验证至 ACP 首步 `agent/pre-step` Hook 回调，未在 DeepSeek Desktop GUI 端到端跑完模型回复。
- **自定义追踪源（Custom Tracking Sources）**：已完成 macOS Obsidian 真实热重载 GUI 试用（扫描发现 8 源、一键添加、诊断提示、主力全量扫描含 `hanako`、`ConversationModal` 回放、删除清零及 `pi -p` 活体追踪），Windows / Linux 真机 GUI 仍待实测。

## 常用验证与安装命令

```zsh
npm run lint && npm test && npm run eval && npm run build && npm run check:deploy && git diff --check
npm run install:plugin -- <Vault路径>
obsidian vault=<Vault名> plugin:reload id=agent-deck
```
