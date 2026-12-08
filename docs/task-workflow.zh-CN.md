# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows、Linux 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **手动工作日志**。「更多 → 工作日志」可切换「日志 / 周报 / 月报」并选择 Agent 与日期/月份，按当前日记命名格式保存独立短文报告到 `Agent Deck/工作日志/`，保留 `## 手写补充` 小节。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

## 近期交付基线

### 1.20.6 · Grok Build 追踪委派兼容、Tier 1/2 精简与 SSH 模块拆分（2026-12-08）

- **核心改动**：适配 Cursor 改名 Grok Build（保留内部 ID `"cursor"` 兼容旧笔记与配置，更新 UI/三语/菜单栏/MCP 展示名、Hook v3 支持 `cursor_version`/`grok_build_version`、`composerHeaders` 与 `Grok Build` 状态库优先读取、`Grok Build.app`/`grok-build` 探测 `HARNESS_DETECTION_VERSION = 7` 及内置 `anysphere.cursor-agent-worker` `cursor-agent` 兜底）；完成 Tier 1 死代码/CSS/孤立翻译键清理与 Tier 2 结构去重（`hook-session-core.js`、`agent-registry.js`、`usage-adapters.js`、sync/async 适配器、设置列表及同作用域 CSS 选择器，保留老版本迁移分支）；拆分 `src/remote-ssh-manifest.js` / `src/remote-ssh-wire.js` 并修复 `test/windows-compat.test.mjs` 跨日脆弱断言。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm run lint:design`、`npm test`（`141` 套全通）、`npm run eval`、`npm run check:deploy`、`swiftc -typecheck src/menubar.swift`、`swiftlint` 与隔离 Grok Build E2E 冒烟全通；沿用 `[skip ci]` 本机直发 Release（缺 CI 构建来源证明与自动 Discord 通知；Windows / Linux CI 与实机待测）。

### 1.20.5 · Round 7 审查收尾：失效持久化、强制重扫保留日与 SSH 帧预算加固（2026-12-07）

- **核心改动**：补齐 CodeRabbit Round 7 全部 9 项（`3 major`、`6 minor`）及增量复扫发现的 2 项 `minor`：进行中失效日期保护（`hasPendingInvalidatedDays`）、强制全量扫描按主机保留远端日期（无原型累加器）、旧版 Host 回退 ID 迁移、512 字符冲突截断且保留扩展名、`onlyAgent` 保留范围外失败状态、`EACCES` 不可读缓存拦截、实测帧头/错误帧/5 字节终止符预算、弹窗规范化重名校验及并发切源强制 `reset: true` 刷写 SQLite。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm test`（`141` 套全通）、`npm run eval`、`npm run check:deploy` 与 `swiftc -typecheck src/menubar.swift` 全通；沿用 `[skip ci]` 本机直发 Release（缺 CI 构建来源证明与自动 Discord 通知；Windows / Linux CI 与实机待测）。

### 1.20.4 · 远端 SSH 追踪、缓存一致性与跨平台边界加固（2026-12-07）

- **核心改动**：基于 CodeRabbit 多轮审查累计修复 63 项问题（`37 major`、`26 minor`），覆盖 SSH 远端只读快照/分批预算/双游标/退避续传/路径冲突消歧/旧 ID 迁移（`REMOTE_MANIFEST_VERSION = 2`、`REMOTE_SSH_PROTOCOL_VERSION = 2`）、`readers`/`usage-cache`/`usage-store`/`scan-coordinator` 并发切源与重复计费修复，以及 Windows 保留文件名、`outline` 注释围栏与 `CRLF` 兼容；Round 7 剩余 9 项（`3 major`、`6 minor`）留待后续增量处理。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm test`（`141` 套全通）、`npm run eval`、`npm run check:deploy` 与 `swiftc -typecheck src/menubar.swift` 全通；因 GitHub Actions CI 额度不足，采用 `[skip ci]` 本机直发 Release（缺 CI 构建来源证明与自动 Discord 通知；Windows / Linux CI 与实机待测）。

## 当前未测空白（待后续实机验证）

- **Grok Build `3.33.34` 桌面重启活体实测**：已完成 Hook v3、`composerHeaders`、隔离 E2E 与内置 CLI `acp` 握手验证；桌面应用重启替换 `Grok Build.app` `3.33.34` 后的真实对话事件采集与活体 `@cursor` ACP 委派待发版后实际收尾验证。

- **SSH 远端服务器追踪**：已完成 macOS Obsidian + OrbStack Ubuntu 虚拟机（`ad-ssh-qa8@orb`）全链路 GUI 实测，Windows / Linux 桌面端的 `ssh` / `BatchMode` 交互仍待实机验证。

- **Windows / Linux 桌面实机 GUI**：近期改动（含 [#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21) Windows GUI `cleanEnv()` 修复与本轮 Windows 全栈路径/CRLF/编码/子进程与适配器兼容加固 `USAGE_CACHE_VERSION = 38`、`MEMORY_QUERY_ASSET_VERSION = 22`、`MEMORY_MCP_ASSET_VERSION = 21`，macOS 上已过 `test/windows-compat.test.mjs`）尚未在 Windows / Linux 真机执行 Obsidian 手动界面验收。
- **Outline Journal 宿主实机**：`1.15.x` 尚未在 Outline Journal 桌面端实机回归。
- **DeepSeek Harness Desktop 图形界面**：仅验证至 ACP 首步 `agent/pre-step` Hook 回调，未在 DeepSeek Desktop GUI 端到端跑完模型回复。
- **自定义追踪源（Custom Tracking Sources）**：已完成 macOS Obsidian 真实热重载 GUI 试用（扫描发现 8 源、一键添加、诊断提示、主力全量扫描含 `hanako`、`ConversationModal` 回放、删除清零及 `pi -p` 活体追踪），Windows / Linux 真机 GUI 仍待实测。

## 常用验证与安装命令

```zsh
npm run lint && npm test && npm run eval && npm run build && npm run check:deploy && git diff --check
npm run install:plugin -- <Vault路径>
obsidian vault=<Vault名> plugin:reload id=agent-deck
```
