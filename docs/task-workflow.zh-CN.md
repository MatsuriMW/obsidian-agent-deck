# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- **历史范围与首次接入**：新接入且本机有日志的 Agent 在首次扫描后弹窗选择读取范围（最近 30 / 90 天、全部、仅从今天起，附日志数与体积估算），确认前只读今天；确认后经扫描 Worker 补读并显示逐文件进度，之后保持增量。Agent 卡片「历史范围」可随时改，改动即重读该 Agent。已有缓存的老用户按旧口径迁移、不弹窗。验证范围为 macOS Node 回归；Obsidian 实机弹窗与 Windows / Linux 待测。

- **侧栏项目页**：项目行支持置顶、A/B/C 优先级、同组手动排序、备注、绑定库内 Markdown 笔记及从项目页移除，可从页头恢复。手动添加的本地文件夹只进入项目页，排序默认参考最近会话活动。Codex 本地会话移动或取消分配后，重新扫描刷新项目归属和用量，保留启动目录。已用临时 SQLite 验证移动和撤销，真实 Codex Desktop 操作待测。

- **日记排序**：日记标题下和 Agent Deck 总览都可调整排序。日记还可预填并添加当天未登记的本地项目目录，macOS Obsidian 临时测试插件已验证编辑器、阅读视图、弹窗和侧栏同步，Outline Journal 实机待测。默认按状态和对话轮数；可改为按当天最近活动时间升序或降序，缺时间的条目排在末尾。同一时间保持日记原顺序。「按项目分组」可叠加在任一排序上，保留各状态分区及完整的任务子树。非默认排序时整段分区（含带关键词的手写任务）一起排序，分组标题带 `<!-- ad-journal-project -->`，关闭后整理即移除；逻辑集中在 `src/journal-ordering.js`。

- **Antigravity**：使用本机客户端记录的工作区与父会话。批处理回执可补齐父子关系：父会话转录未增长且无运行中回执时不重扫，结果随用量缓存持久化（本机 326 会话 / 586 MB 步骤输出：稳态扫描 1–5 ms，首次全量约 11 s）。子执行由能力 `nestChildExecutions` 开启，在日记中按父块折叠（`ad-child-group` / `ad-child` / `ad-child-detail` 注释只由 `src/journal-child-executions.js` 读写），螺旋只投影主会话。子执行归并保留镜像和跨日引用指向的块号，原位重绑只替换自动标题并沿用已有会话链接。已在 macOS Obsidian 的 AI 工作台验证；Windows / Linux 未实测。

- **跨笔记项目任务看板**：可从侧栏项目文件夹 `kanban` 按钮、分形看板「全项目看板」或命令面板进入，按 5 列（含「暂停 / 异常」）或「看板 \| 列表」模式汇总项目笔记、子文件夹梳理日志与各日期日记中的关联任务；分离显示任务状态与实时 AI 会话状态胶囊，卡内可就地折叠展开结论与记录，支持 `含外部会话`（`seenSids` 去重）、跨列拖拽、搜索与来源筛选、已完成分页、列内 `+ TODO` 与一键「新建梳理日志」（自动写入日期梳理模板并幂等追加顶层 `## 日志索引`）；`projectNoteAutoLink` 默认关闭以保持顶层项目笔记清爽，状态改写直接写回原文，支持未保存编辑器与 Tasks 自定义复选框。验证范围为 macOS Node 回归与构建检查；Obsidian / Outline Journal 桌面 UI 与 Windows/Linux 尚待实机验证。
  - 已登记项目、frontmatter 标有 `type: project` 的项目笔记与会话发现项目共用选择器；独占项目目录（如 `项目名/项目名.md`）及其 `log-folder` 下的子笔记无需每篇手写 `[[项目]]` 即可自动归属（共享目录保持隔离，显式双链仍优先）；`metadataCache.resolvedLinks` 启用候选剪枝并保留 1 跳镜像链，工作树根目录自动归一，同名歧义不跨项目合并。
  - 项目双链按任务→父列表/标题→文件默认归属；`project` / `project-name` / `project-note` 或 `project-folder` / `cwd` 元数据也可提供默认值。镜像按原文路径与块号归并，同名任务保持独立。索引仅在看板打开时驻留内存，文件、项目与 Tasks 设置变化后增量重算，不调模型、不写汇总副本。
  - 私密笔记、排除目录、模板与 `Agent Deck/{派发,Answers,交接,工作日志,locales,记忆,共享记忆}` 及 AI 记录子树不进入看板；真实计划任务和完成归档保留。读取失败会提示列表不完整；状态通过文件队列重新定位原文，歧义时仅允许打开来源核对。
- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows、Linux 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **WorkBuddy 后台委派与默认目标**：装有 CodeBuddy CLI 时 WorkBuddy 走 `codebuddy --acp` 后台执行（CLI 会话，不进桌面版），未装退回复制交接，此时委派框默认选「桌面端」（Cursor / Trae / Kimi 同理）；经 ACP 建立的会话可在 Obsidian 内续聊（`session/load`），桌面版会话仍回客户端继续；默认委派可选只能交接的 Agent，无人值守入口统一经 `pickBackgroundDelegateTarget()`。已在 macOS 对 CodeBuddy CLI 2.164.0 实测 `initialize` 握手与单测 mock 全流程；真实 prompt 往返、未登录行为、Windows/Linux 与 Obsidian 实机待测。见 [ACP 接入](specs/acp-integration.zh-CN.md)。

- **手动工作日志**。「更多 → 工作日志」可切换「日志 / 周报 / 月报」并选择 Agent 与日期/月份，按当前日记命名格式保存独立短文报告到 `Agent Deck/工作日志/`，保留 `## 手写补充` 小节。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **统一分层底座与垂直驱动调度**：语法/块号/溯源/分区原语、跨端路径/引号/原子写及版本化配置迁移统一收口于 L0 `src/outline.js`、`src/platform.js` 与 `src/settings-migrations.js`；Agent 差异能力与后台卸载契约（`cancelOnUnload`）统一走 `src/agent-registry.js`；跨天锚点、项目镜像与归档判定统一走 `src/journal-session-state.js`；记忆外部导入解析、任务交接包、记录行操作与 UI 生命周期拆归独立模块（`memory-import-parser.js`、`note-handoff.js`、`note-record-actions.js`、`ui-lifecycle.js`）；SQLite 数据库探测、流式 JSONL/Hook 根目录、6 家非流式整文件/多文件批扫描（`driver.sessionBatch`）与 IDE Hook 生命周期全量由 `src/drivers/index.js` 驱动，架构边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。

## 近期交付基线

### 1.25.0 · 会话历史范围、WorkBuddy 后台委派、回顾折叠与笔记修复（2026-12-11）

- **核心改动**：历史范围引导、WorkBuddy ACP 后台委派与续聊、回顾折叠和项目侧栏随本版交付。重构扫描驱动和配置迁移，并修复任务状态样式、会话胶囊、镜像锚点及交接提案序列化。
- **验收范围**：macOS Obsidian 1.15.1 独立库覆盖热重载、旧配置、侧栏扫描、三种笔记模式、记录四视图、Pin、交接、跨日归档和 0 Token 记忆导入。六家非流式扫描用样本回归；Windows / Linux 与 Outline Journal 桌面界面待测。

### 1.24.1 · 项目任务看板第 5 列/列表切换/记录展开与独占目录/梳理日志索引（2026-12-09）

- **核心改动**：在 [project-task-model.js](../src/project-task-model.js)、[project-task-index.js](../src/project-task-index.js)、[project-task-board.js](../src/project-task-board.js) 与 [project-task-board.css](../src/styles/views/project-task-board.css) 新增第 5 列「暂停 / 异常」、「看板 | 列表」分段切换、卡内结论/问答/记录折叠展开、独占项目目录与 `log-folder` 子笔记自动归属、项目日志芯片条及一键「新建梳理日志」（生成 `YYYY-MM-DD` 梳理模板并幂等回链顶层 `## 日志索引`）；同步更新 [welcome-demo.js](../src/welcome-demo.js) 三语功能示例与三语词表。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm test`（`148` 套全通）、`npm run eval`、`npm run check:deploy`、`git diff --check`，以及 `work/demo-vault` Obsidian 桌面实机 E2E（验证 5 列布局、子文件夹无双链归属、卡内记录展开、列表模式切换与新建梳理日志回链）；Windows / Linux 与 Outline Journal 桌面界面待测。

### 1.24.0 · 跨笔记项目任务看板、Skill 式项目入口默认清爽与三语示例更新（2026-12-09）

- **核心改动**：合入社区 PR [#23](https://github.com/MatsuriMW/obsidian-agent-deck/pull/23) 并在 [project-task-model.js](../src/project-task-model.js) / [project-task-index.js](../src/project-task-index.js) / [project-task-board.js](../src/project-task-board.js) 融合候选剪枝（`resolvedLinks` + 1 跳镜像链）、任务状态与实时 AI 会话胶囊分离、「含外部会话」去重、跨列拖拽、搜索/来源筛选、已完成分页、`+ TODO` 与侧栏/分形看板直达入口；默认关闭 `projectNoteAutoLink` 保持顶层 `type: project` 项目页清爽并补齐可选双向镜像与未登记提示；修复 [outline.js](../src/outline.js) / [journal-core.js](../src/journal-core.js) / [task-status.js](../src/task-status.js) 行内代码注释、4 空格代码块、Tasks 复选框往返及 `keepIds` 竞态，并更新 [welcome-demo.js](../src/welcome-demo.js) 三语功能示例。
- **门禁覆盖**：macOS `npm run build`、`npm run lint`、`npm test`（`148` 套全通）、`npm run eval`、`npm run check:deploy`、`git diff --check`，以及 `work/demo-vault` Obsidian 桌面实机 E2E（验证 `entryMapMode` 入口地图 + AI 日志过滤、`projectNoteAutoLink: false` 零写入、跨项目/子日志文件夹/日记看板 DOM 聚合与状态分离、`resolvedLinks` 剪枝、模板隔离、未保存缓冲、CM6 IME 守卫、镜像原文完成写回及 Tasks 复选框无损转换）；Windows / Linux 与 Outline Journal 桌面界面待测。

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
