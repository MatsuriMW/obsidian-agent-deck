# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows、Linux 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **手动工作日志**。「更多 → 工作日志」可切换「日志 / 周报 / 月报」并选择 Agent 与日期/月份，按当前日记命名格式保存独立短文报告到 `Agent Deck/工作日志/`，保留 `## 手写补充` 小节。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

## 近期交付基线

### 1.22.0 · /btw 旁问识别隔离、回答恢复、父会话关联与跨端同步（2026-12-09）

- **核心改动**：在 `prompt-text.js` / `agent-ingestors.js` / `aux-session-meta.js` 识别 3 类 `/btw` 与 Antigravity 分叉旁问，将其从任务列表/日记/同步/标题队列隔离并保留 token 与耗时；`USAGE_CACHE_VERSION` 升至 `40` 并保留 `ask`/`said` 换行，补齐 Worker `sideQuestionSids` 同步；从 Claude sidechain、`<local-command-stdout>` 与 `subLine` 恢复回答且不污染主会话 `v.lastText`；暴露 `api.getRecentQuestions`（含 `parentTitle` 与名额防饥饿），在 `ConversationModal` 增加折叠旁问抽屉，并幂等写入 `private: true` 的 `<dream.dir>/_btw-feed.md` 供移动端召回。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm run lint:design`、`npm run lint:fast`、`npm test`（`144` 套全通）、`npm run eval`、`npm run check:deploy`、`git diff --check`，以及 `马自立` 主库热重载、全量重扫与 Card Walk 联调全通（`leakedInSessions: []`、`5` 条 `/btw` 带真实 `parentTitle`）；Windows / Linux 桌面待测。

### 1.21.2 · Claude/Codex 插件内续聊、右键菜单与行内补发及设置页折叠降噪（2026-12-09）

- **核心改动**：为 Claude Code（`claude -p --resume`）与 Codex（`codex app-server` `thread/resume`）开启 `continueInApp: true` 并拦截 `remoteHost` 远端只读会话；统一已绑定任务及其 `🔗`/`❓`/`✍️`/`💬` 子行右键菜单（「继续对话（追问）」「✍️ 回复这一问…」「重新委派（新会话）」子菜单），配对未发 `✍️ 答：` 行尾新增 `SendAnswerWidget`（`.ad-answer-send`「发送并继续」+ `.is-busy` 防双击），对齐 `ReplyModal` 默认「回答并继续」；抽离 `owningSessionTask`/`resolveThreadBlockLine` 至 `src/delegation-payload.js` 并修复子行归属与编辑态实时草稿读取；同步打包设置页 `createSettingsCard({ collapsible })`/`createSubDetails` 默认折叠降噪、三语关于页架构图简化与双语 `Supported-Agents-and-Models` 快查锚点。
- **门禁覆盖**：macOS `npm run lint`、`npm run lint:design`、`npm test`（`143` 套全通）、`npm run eval`、`npm run build`、`npm run check:deploy`、`git diff --check`、Codex `codex-cli 0.164.0` 真实 2 轮 `thread/start` → `thread/resume` 冒烟，以及 Obsidian `demo-vault` `cua-driver` 右键菜单/弹窗/行内按钮实机回归全通；Claude Code `-p --resume` 仅过 mock-CLI 单测（见未测空白）；沿用 `[skip ci]` 本机直发 Release，Windows / Linux 桌面待测。

### 1.21.1 · 按条共享记忆设置降噪、按项目批量共享与自动重发布（2026-12-08）

- **核心改动**：将按条共享发布按钮统一收纳进 **设置 → Dreaming → 与其他 Agent 共享记忆 → 更多设置** 折叠区，移除低频 `发布筛选受众`/`附带导出的规范笔记` 文本框与 2 条重复命令（CLI `--audience`/`--note` 仍保留）；新增 **`记忆：按项目批量共享 / 撤销共享…`**（`filterProjectShareCandidates` / `setProjectMemoryScope` / `ProjectShareBatchModal`，含 `private: true` 二次核验）与 `autoPublish` 开关（关闭时 Notice 直接提供「立即发布」「预览」一键按钮）；修复 `publishSharedMemories` 缺 `vaultPath` 返回值与三语示例/双语 Wiki 看板勾选表述误差。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm test`（`143` 套全通）、`npm run eval`、`npm run check:deploy`、`git diff --check` 与 Obsidian `demo-vault` `cua-driver` + 磁盘/CLI 实机端到端全通；沿用 `[skip ci]` 本机直发 Release，Windows / Linux 桌面待测。

## 当前未测空白（待后续实机验证）

- **Claude Code 纯 `history.jsonl` 瞬时 `/btw` 回答**：当 Claude Code 仅向 `~/.claude/history.jsonl` 写入 `/btw` 提问且未生成 sidechain / `<local-command-stdout>` 记录时，上游磁盘无回答文本；插件会正常展示提问并提示未落盘回答。

- **Grok Build `3.33.34` 桌面重启活体实测**：已完成 Hook v3、`composerHeaders`、隔离 E2E 与内置 CLI `acp` 握手验证；桌面应用重启替换 `Grok Build.app` `3.33.34` 后的真实对话事件采集与活体 `@cursor` ACP 委派待发版后实际收尾验证。

- **SSH 远端服务器追踪**：已完成 macOS Obsidian + OrbStack Ubuntu 虚拟机（`ad-ssh-qa8@orb`）全链路 GUI 实测，Windows / Linux 桌面端的 `ssh` / `BatchMode` 交互仍待实机验证。

- **Windows / Linux 桌面实机 GUI**：近期改动（含 [#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21) Windows GUI `cleanEnv()` 修复与本轮 Windows 全栈路径/CRLF/编码/子进程与适配器兼容加固 `USAGE_CACHE_VERSION = 38`、`MEMORY_QUERY_ASSET_VERSION = 23`、`MEMORY_MCP_ASSET_VERSION = 22`，macOS 上已过 `test/windows-compat.test.mjs`）尚未在 Windows / Linux 真机执行 Obsidian 手动界面验收。
- **Outline Journal 宿主实机**：`1.15.x` 尚未在 Outline Journal 桌面端实机回归。
- **DeepSeek Harness Desktop 图形界面**：仅验证至 ACP 首步 `agent/pre-step` Hook 回调，未在 DeepSeek Desktop GUI 端到端跑完模型回复。
- **自定义追踪源（Custom Tracking Sources）**：已完成 macOS Obsidian 真实热重载 GUI 试用（扫描发现 8 源、一键添加、诊断提示、主力全量扫描含 `hanako`、`ConversationModal` 回放、删除清零及 `pi -p` 活体追踪），Windows / Linux 真机 GUI 仍待实测。
- **Claude Code 插件内续聊**：`-p --resume` 续聊已过 mock-CLI 单测与参数核对；因本机 Claude 账号受限（`claude.ai/restricted`），待有可用账号时补跑真实 2 轮 API 往返实测。

## 常用验证与安装命令

```zsh
npm run lint && npm test && npm run eval && npm run build && npm run check:deploy && git diff --check
npm run install:plugin -- <Vault路径>
obsidian vault=<Vault名> plugin:reload id=agent-deck
```
