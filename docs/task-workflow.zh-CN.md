# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows、Linux 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **手动工作日志**。「更多 → 工作日志」可切换「日志 / 周报 / 月报」并选择 Agent 与日期/月份，按当前日记命名格式保存独立短文报告到 `Agent Deck/工作日志/`，保留 `## 手写补充` 小节。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

## 近期交付基线

### 1.20.3 · 三语功能示例图片切换 jsDelivr WebP 加速（2026-12-07）

- **核心改动**：将 `src/welcome-demo.js` 中/繁/英三语示例的 10 张配图从 `raw.githubusercontent.com` 统一迁至 `https://cdn.jsdelivr.net/gh/MatsuriMW/images@main/agent-deck-guide/*.webp`（超 `1600px` 等比缩放、`cwebp -q 84` 压缩，`3710 KB → 860 KB`、单张 `≤ 171.5 KB`）；保留 `assets/` 原图并在 `scripts/lint-arch.mjs` 新增 `LEGACY_SHOWCASE_ASSETS` 兼容旧版示例笔记，更新 `test/showcase-flows.test.mjs` 与 `test/lint-rules.test.mjs`。
- **门禁覆盖**：macOS `npm run lint`、`npm test`（`141` 套全通）、`npm run eval`、`npm run build`、`npm run check:deploy` 与主库热重载 / 示例刷新实测通过，将经 GitHub Actions（含 `windows-latest`）跑通后发版。

### 1.20.2 · Windows 全栈兼容与魔改客户端检测追踪加固（2026-12-07）

- **核心改动**：在 L0 `src/platform.js` 统一收口 EOL/BOM/`PATH`/FS/保留文件名原语并由上层复用，加固全链路 Windows CRLF、驱动器大小写、`file://`、`\\?\`、`sqlite3.exe`、`.cmd` 包装器、PowerShell UTF-8 BOM 及自定义追踪源与自定义 ACP（引号/环境变量展开、`EBWebView`/遗留 junction 过滤与防循环遍历、`C#` `#` 目录、大写 `.JSONL`、BOM+CRLF 对话）；同步抽离 `src/remote-ssh-config.js` 与 `src/adapters/transcript-usage-core.js`，示例笔记新增可折叠目录 Callout，并迁移独立测试与补充 `test/windows-compat.test.mjs`（`USAGE_CACHE_VERSION = 38`、CLI v22、MCP v21）。
- **门禁覆盖**：macOS 全套 `build`/`lint`/`test`（141 套全通）/`eval`/`check:deploy`、`test/windows-compat.test.mjs` 与 `test/custom-tracking-agents.test.mjs` 均通过，将经 GitHub Actions（含 `windows-latest`）跑通后发版。

### 1.20.1 · 自动暂停续聊实时恢复 DOING 与三语功能示例笔记更新（2026-12-06）

- **核心改动**：在 `src/sync.js` `JournalSync.autoKeywords` 新增 `canResumePaused` 恢复分支（`found.kw === "PAUSED" && rec.autoPaused && meta.state === "run"`），续聊恢复运行后 8 秒实时同步周期内立即翻回 `DOING` 并同步清理 `autoPaused`/`autoKw`/`parkedAt`/`fresh`/`doneHint` 且标脏持久化（保留空闲 `wait` 与手动暂停保护，覆写全 22 家 Agent）；同步更新中/繁/英三语示例笔记（`src/welcome-demo.js`），补全优先级、小写关键词、行内进度、待派发队列与定时任务实操区块，并新增 `test/autolog.test.mjs` 与 `test/showcase-flows.test.mjs` 回归断言。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm test`（`140` 套全通）、`npm run eval`、`npm run check:deploy`、`git diff --check` 全通；主库 Obsidian `马自立` 完成热重载、`openWelcomeShowcase({ force: true })` 刷新及正在运行的 Antigravity 会话 `PAUSED -> DOING` 实时翻回实机验证（Windows / Linux 仍待实机）。

## 当前未测空白（待后续实机验证）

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
