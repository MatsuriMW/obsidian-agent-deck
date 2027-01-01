# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- **项目归属与会话核验**：侧栏、看板和日记共用 `sessionProjectResolver` 按最长目录匹配嵌套项目；同步跳过代码围栏，共享任务由 `canWriteSession`/`canArchiveSessions` 隔离已核验、待核验与回放失败会话（同笔记同块待核验绑定阻止自动归档，关闭笔记恢复核验后自动补齐）。`applyNoteUpdate` 避免看板改写/子任务嵌套写锁死锁。
- **缓存、模块边界与构建顺序**：缓存兼容前两版同范围分区。升级重读 Claude 顶层日志，自动日记按分叉链归并，保留既有条目。macOS Node 已回放升级、追加、乱序和重复同步，OpenChamber、Windows 与 Obsidian 实机待测。最后一份有效日志换 ID 后旧会话仅剩缺源记录时立即暂停写回和归档并保留历史用量；记忆转私密按最新正文重新过滤，信箱按来源续聊，关闭定时派发后停止未启动任务。CI、Release、本地门禁与 pre-push 统一先构建再测试（详单见 [`specs/architecture-and-boundaries.md`](specs/architecture-and-boundaries.md) 与 [`specs/data-and-markdown-contracts.md`](specs/data-and-markdown-contracts.md)）。

- **数据目录与共享** 在「记录 → 日记与归档」切换目录。中断后点「继续迁移」，同名冲突保留并提示。路径统一走 `src/data-paths.js`，门禁检查硬编码、拼接和解构别名。macOS Obsidian 正式库重载后用独立设置和样本验证切换、冲突、预置中断后的手动续迁、手写索引与画像、混合大小写草稿及看板快照。已安装的 CLI、MCP 和共享快照在隔离样本库验证清单、脱敏、手改保护与撤销。自动测试覆盖临时 SQLite 回滚、整理进度、过期工作日志和 Windows 路径。未搬迁正式记录、强退正式库或推送远端。Windows、Outline Journal 和移动端实机待测。

- **Codex 日记与扫描缓存**：子会话回放母会话头保持原归属，升级缺源时保留用量、暂停写回。同路径换会话后侧栏移除失去日志的旧卡片。缓存仅同版、同日切、同扫描范围共享，旧缓存按本库历史迁移；无 SQLite 时主线程将 Worker 增量保存到分区 gzip。

- **历史范围与首次接入**：新接入且本机有日志的 Agent 在首次扫描后弹窗选择读取范围（最近 30 / 90 天、全部、仅从今天起，附日志数与体积估算），确认前只读今天；确认后经扫描 Worker 补读并显示逐文件进度，之后保持增量。Agent 卡片「历史范围」可随时改，改动即重读该 Agent。已有缓存的老用户按旧口径迁移、不弹窗。验证范围为 macOS Node 回归；Obsidian 实机弹窗与 Windows 待测。

- **侧栏项目页**：项目行支持置顶、A/B/C 优先级、同组手动排序、备注、绑定库内 Markdown 笔记及从项目页移除，可从页头恢复。手动添加的本地文件夹只进入项目页，排序默认参考最近会话活动。Codex 本地会话移动或取消分配后，重新扫描刷新项目归属和用量，保留启动目录。已用临时 SQLite 验证移动和撤销，真实 Codex Desktop 操作待测。

- **日记排序**：日记标题下和 Agent Deck 总览都可调整排序。日记可将当天未登记的本地目录归入已有项目，侧栏添加弹窗支持解除关联。macOS Obsidian 临时库已验证编辑器、阅读视图、弹窗、侧栏同步、关闭来源笔记后的看板收录及配置重载，Outline Journal 实机待测。默认按状态和对话轮数；可改为按当天最近活动时间升序或降序，缺时间的条目排在末尾。同一时间保持日记原顺序。「按项目分组」可叠加在任一排序上，保留各状态分区及完整的任务子树。非默认排序时整段分区（含带关键词的手写任务）一起排序，分组标题带 `<!-- ad-journal-project -->`，关闭后整理即移除；逻辑集中在 `src/journal/ordering.js`。

- **Antigravity**：使用本机客户端记录的工作区与父会话。批处理回执可补齐父子关系：父会话转录未增长且无运行中回执时不重扫，结果随用量缓存持久化（本机 326 会话 / 586 MB 步骤输出：稳态扫描 1–5 ms，首次全量约 11 s）。子执行由能力 `nestChildExecutions` 开启，在日记中按父块折叠（`ad-child-group` / `ad-child` / `ad-child-detail` 注释只由 `src/journal/child-executions.js` 读写），螺旋只投影主会话。子执行归并保留镜像和跨日引用指向的块号，原位重绑只替换自动标题并沿用已有会话链接。已在 macOS Obsidian 的 AI 工作台验证；Windows 未实测。

- **跨笔记项目任务看板**：可从侧栏项目文件夹 `kanban` 按钮、分形看板「全项目看板」或命令面板进入，按 5 列（含「暂停 / 异常」）或「看板 \| 列表」模式汇总项目笔记、子文件夹梳理日志与各日期日记中的关联任务；分离显示任务状态与实时 AI 会话状态胶囊，卡内可就地折叠展开结论与记录，支持 `含外部会话`（`seenSids` 去重）、跨列拖拽、搜索与来源筛选、已完成分页、列内 `+ TODO` 与一键「新建梳理日志」（自动写入日期梳理模板并幂等追加顶层 `## 日志索引`）；`projectNoteAutoLink` 默认关闭以保持顶层项目笔记清爽，状态改写直接写回原文，支持未保存编辑器与 Tasks 自定义复选框。验证范围为 macOS Node 回归与构建检查、macOS Obsidian `demo-vault` 端到端实测及主库热重载只读检查；Outline Journal 与 Windows GUI 尚待实机验证。
  - 已登记项目、frontmatter 标有 `type: project` 的项目笔记与会话发现项目共用选择器；独占项目目录（如 `项目名/项目名.md`）及其 `log-folder` 下的子笔记无需每篇手写 `[[项目]]` 即可自动归属（共享目录保持隔离，显式双链仍优先）；`metadataCache.resolvedLinks` 启用候选剪枝并保留 1 跳镜像链，工作树根目录自动归一，同名歧义不跨项目合并。
  - 项目双链按任务→父列表/标题→文件默认归属；`project` / `project-name` / `project-note` 或 `project-folder` / `cwd` 元数据也可提供默认值。镜像按原文路径与块号归并，同名任务保持独立。索引仅在看板打开时驻留内存，文件、项目与 Tasks 设置变化后增量重算，不调模型、不写汇总副本。
  - 私密笔记、排除目录、模板与 `Agent Deck/{派发,Answers,交接,工作日志,locales,记忆,共享记忆}` 及 AI 记录子树不进入看板；真实计划任务和完成归档保留。读取失败会提示列表不完整；状态通过文件队列重新定位原文，歧义时仅允许打开来源核对。
- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **WorkBuddy 后台委派与默认目标**：装有 CodeBuddy CLI 时 WorkBuddy 走 `codebuddy --acp` 后台执行（CLI 会话，不进桌面版），未装退回复制交接，此时委派框默认选「桌面端」（Cursor / Trae / Kimi 同理）；经 ACP 建立的会话可在 Obsidian 内续聊（`session/load`），桌面版会话仍回客户端继续；默认委派可选只能交接的 Agent，无人值守入口统一经 `pickBackgroundDelegateTarget()`。已在 macOS 对 CodeBuddy CLI 2.164.0 实测 `initialize` 握手与单测 mock 全流程；真实 prompt 往返、未登录行为、Windows 与 Obsidian 实机待测。见 [ACP 接入](specs/acp-integration.zh-CN.md)。

- **手动工作日志**。「更多 → 工作日志」可切换「日志 / 周报 / 月报」并选择 Agent 与日期/月份，按当前日记命名格式保存独立短文报告到 `Agent Deck/工作日志/`，保留 `## 手写补充` 小节。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **统一分层底座与垂直驱动调度**：语法/块号/溯源/分区原语、跨端路径/引号/原子写及配置迁移收口于 L0 `src/core/outline.js`、`src/infra/platform.js`、`src/core/settings-migrations.js`；Agent 能力与 `cancelOnUnload` 走 `src/agent-registry.js`，跨天锚点与归档判定走 `src/journal/session-state.js`；SQLite、流式根、6 家 `driver.sessionBatch` 与 IDE Hook 均由 `src/drivers/index.js` 调度，边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **UI/CSS 分层收口与属性证明**：UI 分为 `src/ui/` 4 共享原语（`ui-shared`）+ 13 界面子目录（`UI_SUBLAYER_ALLOW` DAG），样式分为 `src/styles/` `base/` + `views/` 1:1 表面隔离（`sidebar*.css` / `review-view.js` 语义对齐），并由 `test/lint-properties-and-proofs.test.mjs`（[`lint-formal-proofs.md`](specs/lint-formal-proofs.md)）、`test/path-layer-properties.test.mjs`（[`path-layer-formal-proofs.md`](specs/path-layer-formal-proofs.md)）、`test/fast-check-properties.test.mjs`、TLA+ 模型（`npm run verify:models`）与核心 `checkJs` 提供多层验证（合并后 `87` 套）。

## 近期交付基线

### 1.28.1 · 英文上下文流修复、模块拆分与 Shift-Left 门禁固化（2026-12-27）

- 交付 PR #76–#78：固化 CRDT 结合律修复、`!isTempPath` 与可选链门禁，清理 5 份已落地路线图与死导出（`knip` `210` → `125`）并刷新 v1.28.0 规范（#76）；拆分 `host-guards`、`view-shell`、`project-board-layout` 并消除 `session-paths` esbuild 告警（#77）；移除 `constants.js` 全部 40 处模块级 `t(...)` 并加 `checkNoModuleLevelI18n()`，全面本地化委派/结论/MCP/CLI/Hook（`cli v32`、`mcp v31`、`resolvedUiLanguage` 派生镜像、`AcpRunner` 透传 `AGENT_DECK_LANG`），关闭 Issue #71（#78）。验证范围：macOS 全量门禁（93 套 + `eval` + `bench` + `knip 125/125`）、双端 CI（`ubuntu-latest` 真 TLC + `windows-latest`）及 macOS Obsidian `马自立` 热重载验收；Windows GUI、Outline Journal、物理移动端与英文 Obsidian 实机 UI 待测。

### 1.28.0 · 多设备与 Obsidian Sync 隔离、工作树与续聊修复、Memory MCP v2 与 Recall Hook v3（2026-12-27）

- 集中交付 PR #61–#74：多设备与 Obsidian Sync 隔离（`state.sqlite` v2 `local_config` + `device_id`、`0600` 备份、规范 JSON 去抖与原地热重载、`sharedByName`、`usage-devices/<deviceId>.json` 分片、`readPluginConfig` 叠加 `projectFolders`、`onlyOwnedIds` 保护，#74）；bare-mirror 与临时工作树线索归并及 `formatCrossDayAlias()` 自愈（#73）；Memory MCP v2（#67）、Recall Hook v3（#68）、任务检查点 CAS 与 TLA+（#65）、DSH YAML / 记忆 ID / `listMcpClients`（#69、#70、#72）及工程门禁加固（#61–#64、#66）。
- 验证范围：已过 macOS 全量门禁（93 套 + `eval` + `bench` + `knip` 210/210）、双端 CI（`ubuntu-latest` 真 TLC + `windows-latest`）及 macOS Obsidian 主库 `马自立` 实机重载验收（SQLite v2、`data.json` 654 KB → 328 KB、设备分片、`readPluginConfig` 11 项目、`MatsuriMW__` 工作树归并及跨天续聊自愈）；Windows 桌面真机、Outline Journal 宿主与物理移动端待测。

### 1.27.11 · 进程树安全回收、agy 160 KB 防护、ACP 看门狗、JSONL/Fuzz 门禁与文案统一（2026-12-26）

- 集中交付 PR #54–#60：加固 JSONL token 与空元素守卫并将 Fuzz/基准七问接入 `verify-loop`（#54–#56）；`spawnCli` / `killChildProcess` 升级 POSIX 进程树快照与 `SIGKILL` 回收，扩展 `redactSecrets`、新增 `scrubConflictingAuthEnv` 与 4 层 `cause` `classifyLlmError` 并接入 `runJournalModel`（#57）；`agy` 原生探测单源收口并补齐 UTF-8 阈值与 160 KB 预算守卫（#58）；`AcpRunner` 过滤空心跳、记录非零 `exit_code`、取消 `elicitation/create` 并改为审批暂停看门狗，修复审批入口超时竞态（#59）；统一侧栏与菜单栏「现在」分组切换为「项目 / 状态 / 列表」（#60）。已过 macOS 全量门禁（90 套 + `eval` + `bench` + Swift 检查）、双端 CI（含 `windows-latest`、真 TLC）及 Obsidian `demo-vault` 与主库热重载实测（含 `agy` 短请求）；Windows 桌面真机、Linux `setsid`、Outline Journal 与移动端实机待测。

## 当前未测空白（待后续实机验证）

- **Claude Code 纯 `history.jsonl` 瞬时 `/btw` 回答**：当 Claude Code 仅向 `~/.claude/history.jsonl` 写入 `/btw` 提问且未生成 sidechain / `<local-command-stdout>` 记录时，上游磁盘无回答文本；插件会正常展示提问并提示未落盘回答。

- **Windows Grok Build 实机与 ACP `@cursor` 委派**：macOS 上 `Grok Build` `3.33.34` 已完成 Hook v4 活体事件采集、`readCursorDbMeta` 标题/目录恢复、`demo-vault` 入库与归档状态实时同步；Windows 真机 `Grok Build` 事件采集及活体 `@cursor` ACP 委派仍待实机收尾验证。

- **SSH 远端服务器追踪**：已完成 macOS Obsidian + OrbStack Ubuntu 虚拟机全链路 GUI 实测，Windows 桌面端的 `ssh` / `BatchMode` 交互仍待实机验证。

- **Windows 桌面实机 GUI**：近期改动（含 [#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21) Windows GUI `cleanEnv()` 修复与路径层/软链接/大小写加固，已通过 `windows-latest` CI 全量 165 套测试）尚未在 Windows 真机执行 Obsidian 手动界面验收。
- **Outline Journal 宿主实机**：Outline Journal 桌面端尚未实机回归。
- **DeepSeek Harness Desktop 图形界面**：仅验证至 ACP 首步 `agent/pre-step` Hook 回调，未在 DeepSeek Desktop GUI 端到端跑完模型回复。
- **自定义追踪源（Custom Tracking Sources）**：已完成 macOS Obsidian 真实热重载 GUI 试用（扫描发现 8 源、一键添加、诊断提示、主力全量扫描含 `hanako`、`ConversationModal` 回放、删除清零及 `pi -p` 活体追踪），Windows 真机 GUI 仍待实测。
- **Claude Code 插件内续聊**：`-p --resume` 续聊已过 mock-CLI 单测与参数核对；因本机 Claude 账号受限（`claude.ai/restricted`），待有可用账号时补跑真实 2 轮 API 往返实测。

- **平板/移动端伴生模式真机**：已完成零 Node 沙盒单测、WebView/触控单测与 macOS Obsidian `dev:mobile` 模拟实测；仅定位为阅读与轻管理伴生模式（日记折叠、状态切换、看板、记忆浏览、`todo4AI`），核心能力仍在桌面端、不做全机型移动端适配承诺，物理 iPad / 安卓平板真机未实测。

## 常用验证与安装命令

单独运行 `npm test` 或开发安装会读取现有产物。首次检出或源码变化后先运行 `npm run build`。pre-push 也会重新生成本地构建文件。

```zsh
npm run lint && npm run build && npm test && npm run eval && npm run check:deploy && git diff --check
npm run install:plugin -- <Vault路径>
obsidian vault=<Vault名> plugin:reload id=agent-deck
```
