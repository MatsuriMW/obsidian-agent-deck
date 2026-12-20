# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- [架构优化与业务契约进度](specs/architecture-progress.zh-CN.md)中第一轮三个 P1 已修复。同步跳过代码围栏，同笔记同块的待核验绑定阻止归档。侧栏、看板和日记按最长目录匹配嵌套项目。第二轮已修复共享计时和关闭笔记恢复同步。解析缓存 v48 兼容同分区 v47，最后一份有效日志换 ID 后，旧会话仅剩缺源记录时立即暂停写回和归档，保留历史用量。
- `src/plugin-persistence.js`、`src/external-state.js`、`src/spiral-compat.js` 与 `src/agent-registry.js` 分别承接持久化、外部状态与会话列表、螺旋用量快照及客户端目录，`src/scan-coordinator.js` 保留原导出；`src/adapters/claude-subagents.js`、`src/project-task-actions.js` 与 `src/journal-entry.js` 承接对应职责，并经 `applyNoteUpdate` 修复项目任务行改写/子任务嵌套写锁死锁；`src/autolog-classifier.js` 承接自动日记分类，`processDay` 提炼内部函数；`src/stream-log-reader.js` 承接流式 JSONL/Zstd 文件读取；`src/adapters/{jsonl-ingestor-core,claude-jsonl,codex-jsonl,workbuddy-jsonl,antigravity-jsonl,dsh-jsonl}.js` 承接内置 JSONL 解析，原对外接口不变。构建顺序测试已覆盖条件跳过构建。CI、Release 和 pre-push 已先构建再测试，保留产物追踪。已在 macOS 隔离副本核对新旧包，尚未运行本次 GitHub Actions 和真实发布。

- **未发布的业务契约修复**覆盖记忆转私密、信箱按来源续聊、普通派发定位与归档隔离。第二阶段覆盖关闭预约后停止尚未启动的派发、共享任务按已核验会话更新、连续审批和项目分组。macOS Node 回归使用临时记忆库、内存笔记、模拟界面和发送端。未安装到正式库，Obsidian、Outline Journal 和真实客户端联调待测。

- **数据目录与共享** 在「记录 → 日记与归档」切换目录。中断后点「继续迁移」，同名冲突保留并提示。路径统一走 `src/data-paths.js`，门禁检查硬编码、拼接和解构别名。macOS Obsidian 正式库重载后用独立设置和样本验证切换、冲突、预置中断后的手动续迁、手写索引与画像、混合大小写草稿及看板快照。已安装的 CLI、MCP 和共享快照在隔离样本库验证清单、脱敏、手改保护与撤销。自动测试覆盖临时 SQLite 回滚、整理进度、过期工作日志和 Windows 路径。未搬迁正式记录、强退正式库或推送远端。Windows、Outline Journal 和移动端实机待测。

- **Codex 日记与扫描缓存**：子会话回放母会话头保持原归属，升级缺源时保留用量、暂停写回。同路径换会话后侧栏移除失去日志的旧卡片。缓存仅同版、同日切、同扫描范围共享，旧缓存按本库历史迁移。macOS Obsidian 已验证换日志、升级和新旧库并行。PR 3 修复无 SQLite 时 Worker 变更未保存到 gzip。macOS Node 用同一份合成 Codex 日志验证增量、缓存恢复、重启和回退，新增路径未做宿主和 Windows 实机验证。

- **历史范围与首次接入**：新接入且本机有日志的 Agent 在首次扫描后弹窗选择读取范围（最近 30 / 90 天、全部、仅从今天起，附日志数与体积估算），确认前只读今天；确认后经扫描 Worker 补读并显示逐文件进度，之后保持增量。Agent 卡片「历史范围」可随时改，改动即重读该 Agent。已有缓存的老用户按旧口径迁移、不弹窗。验证范围为 macOS Node 回归；Obsidian 实机弹窗与 Windows 待测。

- **侧栏项目页**：项目行支持置顶、A/B/C 优先级、同组手动排序、备注、绑定库内 Markdown 笔记及从项目页移除，可从页头恢复。手动添加的本地文件夹只进入项目页，排序默认参考最近会话活动。Codex 本地会话移动或取消分配后，重新扫描刷新项目归属和用量，保留启动目录。已用临时 SQLite 验证移动和撤销，真实 Codex Desktop 操作待测。

- **日记排序**：日记标题下和 Agent Deck 总览都可调整排序。日记可将当天未登记的本地目录归入已有项目，侧栏添加弹窗支持解除关联。macOS Obsidian 临时库已验证编辑器、阅读视图、弹窗、侧栏同步、关闭来源笔记后的看板收录及配置重载，Outline Journal 实机待测。默认按状态和对话轮数；可改为按当天最近活动时间升序或降序，缺时间的条目排在末尾。同一时间保持日记原顺序。「按项目分组」可叠加在任一排序上，保留各状态分区及完整的任务子树。非默认排序时整段分区（含带关键词的手写任务）一起排序，分组标题带 `<!-- ad-journal-project -->`，关闭后整理即移除；逻辑集中在 `src/journal-ordering.js`。

- **Antigravity**：使用本机客户端记录的工作区与父会话。批处理回执可补齐父子关系：父会话转录未增长且无运行中回执时不重扫，结果随用量缓存持久化（本机 326 会话 / 586 MB 步骤输出：稳态扫描 1–5 ms，首次全量约 11 s）。子执行由能力 `nestChildExecutions` 开启，在日记中按父块折叠（`ad-child-group` / `ad-child` / `ad-child-detail` 注释只由 `src/journal-child-executions.js` 读写），螺旋只投影主会话。子执行归并保留镜像和跨日引用指向的块号，原位重绑只替换自动标题并沿用已有会话链接。已在 macOS Obsidian 的 AI 工作台验证；Windows 未实测。

- **跨笔记项目任务看板**：可从侧栏项目文件夹 `kanban` 按钮、分形看板「全项目看板」或命令面板进入，按 5 列（含「暂停 / 异常」）或「看板 \| 列表」模式汇总项目笔记、子文件夹梳理日志与各日期日记中的关联任务；分离显示任务状态与实时 AI 会话状态胶囊，卡内可就地折叠展开结论与记录，支持 `含外部会话`（`seenSids` 去重）、跨列拖拽、搜索与来源筛选、已完成分页、列内 `+ TODO` 与一键「新建梳理日志」（自动写入日期梳理模板并幂等追加顶层 `## 日志索引`）；`projectNoteAutoLink` 默认关闭以保持顶层项目笔记清爽，状态改写直接写回原文，支持未保存编辑器与 Tasks 自定义复选框。验证范围为 macOS Node 回归与构建检查；Obsidian / Outline Journal 桌面 UI 与 Windows 尚待实机验证。
  - 已登记项目、frontmatter 标有 `type: project` 的项目笔记与会话发现项目共用选择器；独占项目目录（如 `项目名/项目名.md`）及其 `log-folder` 下的子笔记无需每篇手写 `[[项目]]` 即可自动归属（共享目录保持隔离，显式双链仍优先）；`metadataCache.resolvedLinks` 启用候选剪枝并保留 1 跳镜像链，工作树根目录自动归一，同名歧义不跨项目合并。
  - 项目双链按任务→父列表/标题→文件默认归属；`project` / `project-name` / `project-note` 或 `project-folder` / `cwd` 元数据也可提供默认值。镜像按原文路径与块号归并，同名任务保持独立。索引仅在看板打开时驻留内存，文件、项目与 Tasks 设置变化后增量重算，不调模型、不写汇总副本。
  - 私密笔记、排除目录、模板与 `Agent Deck/{派发,Answers,交接,工作日志,locales,记忆,共享记忆}` 及 AI 记录子树不进入看板；真实计划任务和完成归档保留。读取失败会提示列表不完整；状态通过文件队列重新定位原文，歧义时仅允许打开来源核对。
- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **WorkBuddy 后台委派与默认目标**：装有 CodeBuddy CLI 时 WorkBuddy 走 `codebuddy --acp` 后台执行（CLI 会话，不进桌面版），未装退回复制交接，此时委派框默认选「桌面端」（Cursor / Trae / Kimi 同理）；经 ACP 建立的会话可在 Obsidian 内续聊（`session/load`），桌面版会话仍回客户端继续；默认委派可选只能交接的 Agent，无人值守入口统一经 `pickBackgroundDelegateTarget()`。已在 macOS 对 CodeBuddy CLI 2.164.0 实测 `initialize` 握手与单测 mock 全流程；真实 prompt 往返、未登录行为、Windows 与 Obsidian 实机待测。见 [ACP 接入](specs/acp-integration.zh-CN.md)。

- **手动工作日志**。「更多 → 工作日志」可切换「日志 / 周报 / 月报」并选择 Agent 与日期/月份，按当前日记命名格式保存独立短文报告到 `Agent Deck/工作日志/`，保留 `## 手写补充` 小节。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **统一分层底座与垂直驱动调度**：语法/块号/溯源/分区原语、跨端路径/引号/原子写及配置迁移收口于 L0 `src/outline.js`、`src/platform.js`、`src/settings-migrations.js`；Agent 能力与 `cancelOnUnload` 走 `src/agent-registry.js`，跨天锚点与归档判定走 `src/journal-session-state.js`；SQLite、流式根、6 家 `driver.sessionBatch` 与 IDE Hook 均由 `src/drivers/index.js` 调度，边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **UI/CSS 分层收口与属性证明**：UI 分为 `src/ui/` 4 共享原语（`ui-shared`）+ 13 界面子目录（`UI_SUBLAYER_ALLOW` DAG），样式分为 `src/styles/` `base/` + `views/` 1:1 表面隔离（`sidebar*.css` / `review-view.js` 语义对齐），并由 `test/lint-properties-and-proofs.test.mjs`（[`lint-formal-proofs.md`](specs/lint-formal-proofs.md)）提供属性测试与形式化证明（全量 `163` 套）。

## 近期交付基线

### 1.27.0 · 统一数据目录、迁移恢复与共享保护（2026-12-20）

- macOS Obsidian 使用发版前构建的隔离样本验证迁移、手动续迁及冲突保护，范围见上方「数据目录与共享」。SQLite 回滚和工作日志中途切换用自动化验证。Windows、Outline Journal 与移动端宿主实机待测。

### 1.26.9 · Codex 日记、项目目录关联与多库缓存隔离（2026-12-17）

- macOS Obsidian 已验证母会话登记、缺源恢复、同路径换日志、目录关联与解除、看板归属和新旧库并行。宿主使用主线程回退，另用 Node 验证打包后的 Worker。Windows 和 Outline Journal 实机待测。

### 1.26.8 · UI/CSS 分层收口、形式化门禁证明、规则同步与 4.2 MiB 预算（2026-12-16）

- **实机验收与交付范围**：完成 `src/ui/`（4 共享原语 + 13 子目录）与 `src/styles/`（1:1 表面隔离、`sidebar*.css` / `review-{view,data}.js` 语义对齐）架构收口；新增 `docs/specs/lint-formal-proofs.md` 与 `test/lint-properties-and-proofs.test.mjs` 定理 A1–A4 / D1–D5 属性证明；同步补全 `AGENTS.md` 硬门禁与子系统路由，并将 `main.js` 部署预算上调至 `4.2 MiB`；全量 `163` 组测试、`lint`、`eval`、`check:deploy`、Swift 检查及 macOS Obsidian 主库热重载通过，Windows 实机界面待测。

## 当前未测空白（待后续实机验证）

- **Claude Code 纯 `history.jsonl` 瞬时 `/btw` 回答**：当 Claude Code 仅向 `~/.claude/history.jsonl` 写入 `/btw` 提问且未生成 sidechain / `<local-command-stdout>` 记录时，上游磁盘无回答文本；插件会正常展示提问并提示未落盘回答。

- **Windows Grok Build 实机与 ACP `@cursor` 委派**：macOS 上 `Grok Build` `3.33.34` 已完成 Hook v4 活体事件采集、`readCursorDbMeta` 标题/目录恢复、`demo-vault` 入库与归档状态实时同步；Windows 真机 `Grok Build` 事件采集及活体 `@cursor` ACP 委派仍待实机收尾验证。

- **SSH 远端服务器追踪**：已完成 macOS Obsidian + OrbStack Ubuntu 虚拟机（`ad-ssh-qa8@orb`）全链路 GUI 实测，Windows 桌面端的 `ssh` / `BatchMode` 交互仍待实机验证。

- **Windows 桌面实机 GUI**：近期改动（含 [#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21) Windows GUI `cleanEnv()` 修复及本轮 Windows 全栈路径/CRLF/BOM/SQLite/安全回放与侧栏大小写兼容加固，已通过 `windows-latest` CI 159 组测试）尚未在 Windows 真机执行 Obsidian 手动界面验收。
- **Outline Journal 宿主实机**：`1.15.x` 尚未在 Outline Journal 桌面端实机回归。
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
