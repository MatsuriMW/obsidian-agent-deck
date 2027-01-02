# Changelog

## 1.29.4 — 2027-01-02

- **加快自动日记刷新**（#119）。按会话链接、块号和来源标记定位任务，减少长日记中的重复解析。找不到对应记录时仍按标题匹配，跳过代码围栏。
- **减少启动和扫描等待**（#119、#120）。启动时仅在记忆脚本缺失或内容不符时解压修复，从 SQLite 恢复时减少重复处理。首次扫描并行预读小型会话日志，仍按发现顺序记录会话和用量。
- **加快多日用量汇总**（#120）。在同一轮扫描中复用日期和项目计算，减少重复遍历历史文件。

## 1.29.3 — 2027-01-02

- **修复 Claude Code 分叉会话在自动日记中重复生成 PAUSED 任务的问题**（#115、#116、#117）。日记根据 `forkedFrom` 或 `derived-from` 中明确的父会话关系合并轮次和活动时段，保留原会话与用量。只有整组会话都归档后，任务才会自动标为完成。
- 通过 OpenCode SDK 启动、首条提示带有明确委派声明的子代理不再单独生成日记任务。
- 升级后首次扫描会重读已有的 Claude 顶层日志。为保护手写内容，旧日记中的重复条目不会被批量删除。

## 1.29.2 — 2026-12-31

- **项目看板与 UI 模块化重构，清零历史行数告警与根目录 JS 棘轮（#96–#107、#109–#113）**。
  - 将 `src/ui/project-board/project-task-board.js`（1214 → 493 行）拆分为 `board-controller.js` 与 `board-snapshot-renderer.js`，将 `project-board-chrome.js`（881 → 569 行，导出数 21 → 11）拆分为 `board-jump-bridge.js` 与 `board-layout-persistence.js`，移出 `LEGACY_HIGH_EXPORT_FILES`；将分形板 `renderBoardBulkBar` 重命名为 `renderFractalBulkBar`（#113）。
  - 归位注意力刻度尺至 `src/ui/attention-ruler/`，新建共享 `src/ui/modals/vault-pickers.js` 合并 3 处重复笔记选择器，将 `project-create-modal.js` / `project-rules-modal.js` / `project-todo-modal.js` 迁入 `src/ui/modals/` 并解除 `sidebar` 对 `project-board` 的依赖（#112）。
  - 剥离任务归属解析至 `src/projects/task-attribution.js` 与工作台波次编排至 `src/delegation/workbench-waves.js`，下沉 `locateStatusTask` 至 `src/journal/tree.js`，收紧 `LEGACY_DOMAIN_TO_UI_IMPORTS`（18 → 15）（#111）。
  - 统一 `.ad-view` / `.ad-modal` / `.ad-board-wrap` `:focus-visible` 聚焦环，抽离复合输入壳 `src/ui/form-shells.js`（`createSearchFieldShell` / `createSelectFieldShell`）抹平内部原生聚焦框，对齐关于页前三卡布局（#109、#110）。
  - 将 `remote-ssh` / `dream` / `menubar` / `projects` / `memory` / `notes` / `journal` / `delegation` / `tracking` / `plugin` 全部迁入语义子目录，清空 `LEGACY_ROOT_JS_FILES`（116 → 0）；按职责拆分 `lint-arch.mjs`、`verify-loop.mjs`、`lint-design.mjs`、`eval-context.mjs`、`bench-jsonl-search.mjs`（#95–#107）。
- **看板交互修复与静态护栏加固（#91–#94、#108–#110）**。
  - 新增 `TodoProjectPickerModal` 支持「全部项目」模式下快添 TODO 选目标项目，并统一 `_canQuickAddTodo()` 避免异步切换后误启用；补齐 `collectAgentSummaries` 全局 `failed` / `unassigned` 聚合与「未指定 Agent」筛选（#109）。
  - 集中管理 `PROJECT_TASK_BOARD_TYPE` 与 `PROJECT_TASK_STATUS_CHOICES` 单源常量，新增 `checkViewTypeSingleSource`、`[no-duplicate-field-shell-reset]`、`checkFormShellRatchet`、裸泛名棘轮与导出上限（20）静态门禁（#94、#110）。
  - 补齐 UI 表面 Feature Map 与子进程 `windowsHide`，落地 7 项 P0 考古与 `review-loop` 静态护栏，修复 `context-core` 跨日日期测试，清理过期文档并补充 `matsuri.site` UTM 参数（#91–#93、#108）。

## 1.29.1

- **双语 README 同步 v1.28–v1.29 核心能力与三桶目录结构**。
  - 更新 `README.zh-CN.md` 与 `README.md`：精简首段介绍并在英文版补齐国内演示镜像链接。
  - 补充 worktree 自动归并、行为驱动自适应侧栏引导、8 路并发冷扫优化、`Agent Deck/` 三桶默认目录与 `归档/工作日志/` 路径、跨天续聊重复图标别名自愈、`usage-devices/` 分片 CRDT 合并、Memory MCP v2 / Recall Hook v3 / 项目术语表 / 检查点 CAS、多设备与 Obsidian Sync 隔离，以及运行时多语言切换与 iOS < 16.4 兼容说明。
- **包含自 `1.29.0` 合入以来的文档更新（#89）**。
  - 在 `AGENTS.md` 新增设计取舍与北极星指标，并在 `.agents/skills/verify/SKILL.md` 补充长会话收口重锚提示。

## 1.29.0

- **注意力刻度尺「等距时间轴」模式与双模式实时搜索投影（#86）**。
  - 在跨笔记项目任务看板顶部注意力刻度尺新增 **列序 / 时间轴** 切换，支持 `7d / 30d / 90d / 全部` 视窗、周末淡灰带与月界分割线，以及 **任务 / 会话 / `/btw` / 记忆** 4 层独立投影开关。
  - 无可靠日期的条目不强行填时间，统一收纳到右侧 **未标日期** 胶囊抽屉；打开看板时侧栏自动隐藏重复刻度尺。
  - 在「时间轴」与「列序」双模式下实时高亮搜索命中条块、柔和压暗未命中项，琥珀圆点标记命中并支持 `i / N 命中 < >` 逐步跳转（含 `/btw` 与记忆命中同步重绘）。
  - 修复空项目 `snapshot.loading` 占位卡死，并完成大库冷扫 8 路并发优化（大型本地库冷扫由 >2 分钟降至 <3 秒）。
- **示例文件、README 与 Wiki 图文更新（#86）**。
  - 为示例指南（中/繁/英）、README 与 `docs/wiki/Project-Management*.md` 补齐等距时间轴与双模式搜索投影的纯功能局部特写图（全部走 `https://matsuri.site/images/agent-deck-guide/` 国内直连图床），并将 Project Management Wiki 遗留图床迁移至 `matsuri.site`。
- **包含自 `1.28.1` 合入以来的改进（#80、#81）**。
  - 行为驱动自适应侧栏引导与纯模板自动采用，修复源码模式救援判定与空近期会话边缘文案。

## 1.28.1

- **修复英文环境模块级冻结文案与上下文流中文泄漏（#78，Fixes #71）**。
  - 移除 `src/constants.js` 全部 40 处模块加载期 `t(...)` 调用（避免在 `setHostLanguageDetector`/`setLanguage` 执行前冻结为中文），改由 `allModels()` 在运行时懒翻译；在 `scripts/lint-arch.mjs` 新增永久 Shift-Left 门禁 `checkNoModuleLevelI18n()` 与正反回归用例。
  - 补齐 `MEMORY_KINDS`/`MEMORY_LABELS` 缺失词条及英文/繁体译文；收口委派、背景输出剥离、结论总结、规划、项目工作台与分形看板中的硬编码中文，保留 `confirmFirstPrompt = ""` 显式清空语义，并将 `AGENT_DECK_LANG` 同步透传至 CLI 与 `AcpRunner` 子进程。
  - 新增纯 Node 语言解析模块 `src/context-core/lang.js` 与 `src/context-core/mcp-catalog.js`，本机 `state.sqlite` `local_config` 写入派生镜像键 `resolvedUiLanguage`（不污染同步 `data.json` 与 `LOCAL_CONFIG_KEYS`），将 `MEMORY_QUERY_ASSET_VERSION` 升至 `32`、`MEMORY_MCP_ASSET_VERSION` / `MCP_SERVER_VERSION` 升至 `31`。
- **模块拆分与打包告警清零（#77）**。
  - 拆分 4 个接近行数上限的模块：`src/host/host-guards.js`（由 `host-bridge.js` 提取并全量 re-export）、`src/ui/sidebar/view-shell.js`（由 `view.js` 提取）、`src/ui/project-board/project-board-layout.js`（由 `project-task-board.js` 提取为纯叶子模块，保持导入 DAG 深度 `<= 18`），并收口 `src/client-bridge.js` 重复上下文解析。
  - 修复 `src/host/session-paths.js:390` `win32` 短路表达式，消除 esbuild `suspicious-logical-operator` 告警。
- **Shift-Left 门禁固化、死导出清理与 CRDT 加固（#76）**。
  - 修复 `mergeUsageDayRecords` 并半格结合律（`subtractSegs`、严格全序 `(isLocal, sessionTieKey)`、按 Agent 聚合残差），在 `initLocalStateDb()` 补齐 `!isTempPath(host.vaultPath)` 守卫，修复 16 处可选链 `.then/.catch` 包装与 `formatCrossDayAlias` 幂等性。
  - 新增 ESLint 可选链 `.then/.catch/.finally` 禁用、SQLite 句柄泄露检查、全文档幽灵路径/断链检查、`tsconfig.json` 新增 6 个 `checkJs` 模块与 `fast-check` CRDT 属性证明；清理 5 份已落地路线图、83 个内部冗余导出与 12 个死函数（`knip` 棘轮 `210` → `125`），刷新全量 v1.28.0 规范并升级 `verify-loop.mjs`。

## 1.28.0

- **多设备与 Obsidian Sync 隔离支持（#74）**。
  - `state.sqlite` 无损升级至 v2（新增 `local_config` 表与持久 `device_id`），将 `projectFolders`、`delegate.*.path/cwd/availableModels`、`dream` 运行态与共享路径、24 项 `RUNTIME_STATE_KEYS`（含 `doneCleanupAt`、`workLog`、`menuBarAutoTitles`）及侧栏本机路径键移出 `data.json`，并在首次拆分前写入 `0600` 一次性只读备份；`hygieneProjectRegistry` 移至 SQLite 叠加后执行。
  - `savePluginSettings` 采用键排序规范 JSON 去抖写入，配合 `onExternalSettingsChange()` 原地热重载避免同步乒乓与引用失效；`ui.sidebarProjects.sharedByName` 跨平台按项目名同步可移植元数据。
  - 新增无冲突单写设备分片 `usage-devices/<deviceId>.json`（保留旧 `usage.json` 只读基线），桌面与移动端（`adapter.list`）均通过 CRDT `mergeUsageDayRecords()` 合并去重并优先保留本地会话，避免 SSH 远端重复计费。
  - `context-core` `readPluginConfig()` 从本机 `state.sqlite` 只读叠加 `projectFolders`；AutoLog 冲突回滚 `autoLogSeen`/`autoLogState`，自动整理通过 `onlyOwnedIds` 保护他机 `DONE` 宽限窗。
- **工作树自动归属与跨天续聊别名自愈（#73）**。
  - 识别 bare-mirror（`*.git/worktrees`）与临时守护进程工作树（`.local/state/*/worktrees`、`.agent-deck/worktrees`、`owner__repo`），仅输出仓库名线索由唯一命中归并至主项目、阻止污染项目登记与派发根；抽取内部共享 helper `findGitDirLink` 与 `resolveWorktreeCommonDir`。
  - 导出单一真源 `formatCrossDayAlias()` 并通过 `repairCandidates` 自动剥离跨天续聊双链别名中的前导 `🤖 `，消除 `↳ A 🤖` 重复图标且不覆写手改标题。
- **Memory MCP v2、Recall Hook v3 与任务检查点 CAS（#65、#67、#68、#69、#70、#72）**。
  - 交付 Memory MCP v2 核心协议、脱敏遥测与 MCP 契约 Shift-Left 门禁（#67），以及 Recall Hook v3 与 Claude Code 声明式跨平台集成（#68）。
  - 任务检查点引入乐观锁 CAS、精确 `task_id` 隔离、记忆去重预警与 `TaskCheckpointProtocol` TLA+ 模型（#65）。
  - 支持 DSH 多行折叠 YAML 标量、搜索输出暴露记忆 ID、统一 `listMcpClients` 默认 `.obsidian` 配置目录归一化，并修复 `context_brief` `fast-check` v5 异步断言（#69、#70、#72）。
- **工程门禁与稳定性加固（#61–#64、#66）**。
  - 加固 `verify-loop` 假绿检测与精准快验路由，新增全仓大文件拦截、本地 `knip` 死导出棘轮、`package-lock.json` 依赖完整度门禁与 `zh-TW` 分片词表，稳定 Muse watcher 测试并收口前期 `review-loop` 非阻塞建议。

## 1.27.11

- **统一「现在」分组切换文案（#60）**。侧栏、macOS 菜单栏、英文/繁体字典与 UI 规范统一将「按项目 / 按状态 / 列表」精简为「项目 / 状态 / 列表」，保留「按项目」供队列分组与日记排序按钮复用。
- **AcpRunner 线流怪癖加固与审批暂停看门狗（#59）**。
  - 过滤空 `tool_call_update` 心跳帧，避免覆盖当前步骤或虚增活跃时间；工具标题压成单行。
  - 识别 `status: "completed"` 但 `rawOutput.exit_code` / `exitCode` / `_meta.terminal_exit` 非零的情况，通过 `acp.tool_error` 留痕；遇到 `elicitation/create` 优雅返回 `{ action: "cancel" }`。
  - 用活跃时间看门狗（默认空闲 5 分钟 / 工具活跃 12 分钟 / 累计活跃 30 分钟 / 最多 3 次休眠时钟跳变重武装）替代死板的 30 分钟挂钟定时器，审批 `needs-approval` 期间暂停计时；修复审批请求到达瞬间撞上看门狗超时时把 `error` 覆盖回 `needs-approval` 的竞态。
  - 补充确定性回归与 `fast-check` 有状态性质测试（200 轮随机交错，0 违例）。
- **`agy` 原生二进制探测单源收口与 160 KB UTF-8 预算守卫（#58）**。
  - Windows 将 `%LOCALAPPDATA%\agy\bin\agy.exe` 放首位，移除 macOS/Windows IDE 启动器路径；`isAgyCliCandidate()` 校验原生二进制魔数并放行干净的 `exec` / `.cmd/.bat` 包装脚本，`llm.js` 直接复用 `resolveInstalledAgentBinary("antigravity")`。
  - `AntigravityRunner` 与 `runAgy` 的 `useStdin` 判断改为 `Buffer.byteLength(..., "utf8") > 60000`；针对实测 `agy 1.6.4` 在 185–195 KB 静默截尾问题，补齐 160 KB UTF-8 预算守卫，保留首行指引与尾部核心任务并显式提示裁剪（`runAgy` 另打 `console.warn`）。
- **POSIX 进程树安全回收、脱敏补盲、Claude 认证清洗与 LLM 错误分类（#57）**。
  - `spawnCli` 在 POSIX 下默认启用 `detached: true` 并打私有符号标记；`killChildProcess` 不再因 `child.killed === true` 提前返回，仅对 detached 子进程发 `-pid` 进程组信号，发信号前快照后代 PID，并在 `SIGTERM` 后挂 `unref()` 定时器二次快照升级 `SIGKILL`（实测清理忽略 `SIGTERM` 的父进程与 `setsid` 孙进程）。
  - `redactSecrets` 补齐 PEM 私钥块、JWT、Google `AIza...`、含凭据 URL、Luhn 银行卡号（排除裸 13 位毫秒时间戳）与 US SSN（零 lookbehind）。
  - 新增 `scrubConflictingAuthEnv()`，Claude 同时存在 `ANTHROPIC_AUTH_TOKEN` 与 `ANTHROPIC_API_KEY` 时移除后者。
  - 新增 `classifyLlmError()` 沿 `err.cause` 最多遍历 4 层分类错误（HTTP 429/401/403 优先于配置提示），直接接入 `runJournalModel` 冷却与 failover。
- **JSONL token 解析加固、基准七问、Fuzz 与 CI 对齐（#54、#55、#56）**。拒绝布尔/空串/尾随字符 token 强转并补空元素守卫，将 Fuzz 路由与 JSONL/FTS 基准七问接入 `verify-loop`，补充 nightly 工作流权限。

## 1.27.10

- **补齐静态门禁运算符守卫、`color-mix()` `@supports` 回退与轮次数字居中微调（#53）**。
  - `scripts/lint-arch.mjs` 的 `checkTestHygiene()` 在 `AssignmentExpression` 分支补齐 `node.operator === "="` 守卫，消除复合赋值（如 `+=`）误覆写污染追踪状态的问题，并补充正反回归用例。
  - `.ad-mobile-banner` 与 `.ad-update-banner` 通过 `@supports (background: color-mix(in srgb, currentColor 50%, transparent))` 恢复 `background: var(--ad-surface)` 回退；`esbuild` 扁平展开为独立规则块，无重复属性，兼容 iOS 15.x–16.1 等旧引擎。
  - `.ad-round-badge__num` 改为 `inline-flex` 居中并加 `height: 1em`，对齐移除 `text-box-trim`/`text-box-edge` 后的视觉垂直居中效果。

## 1.27.9

- **修复 Obsidian 社区审查 Failed 项及可操作告警（#52）**。
  - 清除 `src/` 中全部 13 处正则 lookbehind（含社区审查点名的 `journal-text.js`、`memory-store.js`、`thread-replies.js`），兼容 iOS < 16.4；在 `session-title-core.js` 导出并复用 `stripSessionPathTokens()`。
  - `src/i18n.js` 移除全部 `localStorage` 访问并新增 `setHostLanguageDetector()`，由 `src/main.js` 接入 Obsidian `getLanguage()`（缺宿主探测回退 `"zh"`，避免 Node 全局 `navigator.language` 污染测试）。
  - 清理 `memory-ops.js` 的 `\u3000` 全角空格、`console.info/log`（改用 `console.debug`/`console.warn`）、空 `catch` 注释与未使用 `(_)` 绑定；移除 CSS 重复 `background` 声明与不支持的 `text-box-trim` / `text-box-edge`。
- **Shift-Left 跨端路径与审查静态门禁（#51、#52）**。
  - `src/infra/platform.js` 导出 `posixCwd()` 并新增 `posixHome()`，对齐 `resolveVaultRoot`、`pathKey`、`uniqResolved` 与 `vaultStateKey` 在非 `win32` 平台下的显式 POSIX 解析语义。
  - `scripts/lint-arch.mjs` 新增 `checkPlatformPathPrimitives()`（含计算属性 `path["resolve"]`）、`checkNoRegexLookbehind()`（字面量/`RegExp(...)`/模板插值），并扩展 `checkTestHygiene()`（词法作用域栈、间接 `badJoin`、`path["join"]` 与变量重赋值追踪）。
  - `eslint.config.mjs` 收紧 `no-empty`、`no-irregular-whitespace`、`no-console`（允许 `warn`/`error`/`debug`）并拦截 `localStorage`/`sessionStorage`；`scripts/lint-design.mjs` 新增 `[no-unsupported-css-feature]` 与 `[no-duplicate-property]`；`scripts/verify-loop.mjs` 隔离 `GIT_*` 环境变量、优化错误定位并补齐精准测试路由。

## 1.27.8

- **统一项目登记源与启动自动清理（#50）**。
  - 收敛 `settings.projectFolders` 为唯一手动项目登记源，`ui.sidebarProjects.version` 升至 `3`；启动时自动运行 `hygieneProjectRegistry()`，将遗留 `ui.sidebarProjects.folders` 提升并去重、清空旧列表、自动清理失效临时目录墓碑及空 `{ priority: "" }` shell。
  - `resolveProjectNote()` 优先使用已绑定的 `details.notePath`，`patchSidebarProjectDetail()` 自动移除空详情对象；导出并复用 `uniqueProjectLabelForFolder()`，避免添加第 3 个同名同父目录项目时覆盖已有登记。
  - 修复 Windows 下 `pathKey()` 给 POSIX 绝对路径拼接当前盘符导致跨端同步键漂移与临时墓碑漏清的问题（`uniqResolved(..., "win32")` 保持大小写不敏感去重）。
- **精简 `Agent Deck/` 为三桶结构并保留隐私隔离（#50）**。
  - 默认子目录精简为 **`归档/`**（排首位：`已完成任务.md`、`对话/`、`工作日志/`、`导出/`）、**`记忆/`**、**`流转/`**（`派发/`、`任务/`、`交接/`），保留 `legacyDataPaths` 向下兼容（`listHandoffProposals()` 同时扫描新旧 `交接/`）。
  - `共享记忆/` 保持为按需创建的同级独立目录，严格保留 `assertSafeOutDir` 私有/共享目录不得嵌套的安全隔离边界。
  - 记录设置新增 `hasLegacyDataLayout()` / `consolidateDataLayout()`「一键整理」按钮（冲突文件保留原处且不静默改写 `doneArchivePath`，写入失败自动回滚）；技术文件（语言包模板 `locales/template.json`、移动端 `diagnostics-latest.json`）移至插件目录。
  - 递增版本常量：`STORE_VERSION = 5`、`MEMORY_QUERY_ASSET_VERSION = 30`、`MEMORY_MCP_ASSET_VERSION = 29`。
- **工程门禁加固（#45–#49）**。升级 `verify-loop` 至 v2 并补充 `eval` 指标、开启 esbuild `minifyIdentifiers`（`main.js` 显著瘦身）、并发调度 test batch 并新增周度保洁巡检 workflow。

## 1.27.7

- **新手上手体验与问答记录归集（#39）**。
  - **月度问答合并与历史兼容**：后台任务问答改按月度目录合并到 `Answers/YYYY-MM/YYYY-MM-DD-标题.md`（按轮次追加 `#第 N 轮` 锚点，避免单次提问堆出大量碎片文件），并兼容历史单文件防重追加、无锚点跳转与标题改名/删除保护。
  - **按需快照与 3 分钟上手指南**：普通派发默认按需生成载荷快照（`delegate.saveDispatchSnapshot: false`）；首次打开附 3 分钟上手指南（`新手上手指南.md` / `Quick-Start-Guide.md`）及中英双语 `Beginner-Guide` Wiki；新增可关闭的 7 天历史温和导入横幅，并自动将近 14 天高频前 2 名设为默认主力。
- **日记策略静默化、一键直归与自动分区整理（#40）**。
  - **无冲突静默配置今日日记**：未检测到 Templater 或自定义模板冲突时，首次写入/整理日记自动沿用 Obsidian 默认路径并提示「修改规则」，减少新手初始化弹窗。
  - **顶栏减负、一键直归带撤销与自动整理**：日记顶部未登记项目折叠为 `发现 N 个项目 ▾`，排序/分组收为右侧精简图标；「归档已完成 (N)」改为一键直接归档，附 8 秒「打开查看 / 撤销 / 修改归档路径」轻提示（校验写回返回值、失败补偿回滚，并仅按受影响键增量恢复 `autoLogState` 与 `archiveTaskTurns`）；托管分区默认自动归位（`journalAutoTidy: true`，编辑中不打扰），行尾派发箭头过滤标题、表格、Callout、代码围栏与分割线（含带空格写法）。
- **侧栏与工作台减负、右键菜单分级与渐进直发（#41）**。
  - **侧栏首屏减负与空态引导**：侧栏断点改为 `@container ad-sidebar`；空闲 Agent 默认折叠，今日无会话时收起空白时间轴与 7 日图并显示 2 选 1 上手引导卡；活跃会话 ≤ 2 条时平铺显示；未绑定目录的会话改显「自由对话」；移除侧栏重复工具栏，无待回复项时隐藏「回复信箱」Ribbon 图标。
  - **工作台重排、右键分级与渐进直发**：工作台将「目标 + 小队分工 + 拆解并派发」置顶，工程选项收进 `<details>`；编辑器右键菜单一级精简至「派给 AI… / 查看原会话 / 更多 Agent Deck 操作 ▸」；派发确认窗按主力排序芯片并新增「以后点纸飞机直接发给当前主力」（`delegate.confirmBeforeSend`，默认 `true`，仅在校验通过后落盘并同步技能预览目标 Agent）。
  - **去黑话与文案清理**：设置页 `Dreaming` 改名「长期记忆」；移除所有用户可见界面中的 `todo4AI` / `TODO4AI` 字样（保留 Markdown `- todo4AI` 解析兼容）；统一繁体「封存」术语。
- **老版本升级静默化与派发确认窗自定义路径排版修复（#42）**。
  - 老用户升级跳过已隐藏 Agent，默认静默按 7 天初始化新检测到的可见 Agent（不再弹阻塞式首连历史读取弹窗或新手横幅，不覆盖已有主力），跨小版本升级仅静默推进 `welcomeShowcaseVersion`（不再自动打开示例笔记抢占标签页；显式命令保留）。
  - 派发确认窗自定义路径模式下将输入框与「浏览目录…」按钮改为同行弹性布局，避免窄屏截断，并修复非紧凑模式桌面端路径校验内联错误提示被短路的问题。
- **工程基线收敛与 CI 提速（#37、#38）**。仅在 Swift 菜单栏相关文件变更时运行 `macos-latest` 类型检查与 lint，修复 `release.yml` 并发键；路径边界收敛至 `core/` / `infra/` / `host/` 并补齐架构规范文档。

## 1.27.6

- **七层 Shift-Left 工程验证体系加固（#36）**。
  - **核心模块静态类型检查（`checkJs`）与清理**：引入 `devDependency` `typescript`（`allowJs` + `checkJs` + `noEmit`，零 `.ts`、零构建产物变更、零 `@ts-ignore`），覆盖纯 Node 核心、`context-core/**` 与 `note-updates` / `data-directory` / `dream` / `delegation` / `memory-store` / `memory-graph` / `workflow` / `staged-queue` 等高风险状态机，顺带清理 `src/context-core/memory-ops.js` 不可达 `shared` 分支与 `src/dream-store.js` 冗余参数。
  - **TLA+ 形式化模型与 `fast-check` 属性测试**：新增 `formal/tla/NoteUpdateProtocol.tla` 与 `DataDirectoryMigration.tla`，配套零依赖本地 BFS 模型检查器（`npm run verify:models`）与 CI 真 `tlc2.TLC` v1.8.0 + `gitleaks` 门禁；新增 `test/fast-check-properties.test.mjs`、`docs/feature-map.json`、`nightly-fuzz.yml` 及 `.coderabbit.yaml` 增量审查配置。
  - **测试套件整合与稳定性加固**：将 165 套 / 20 批单测按领域合并精简为 87 套 / 7 批（保持 Windows 环境变量隔离并修复 `history-scope` 并发时序抖动），双端门禁（`ubuntu-latest` 真 TLC + `windows-latest` + 本机 macOS）全绿。

## 1.27.5

- **`runJournalModel` 与 `Dreaming` 原生流式输出与 `AbortSignal` 取消支持（#34）**。
  - **跨宿主能力探测契约**：`Dreaming` 新增 `this.supportsStreaming = model === runJournalModel` 与 `modelStream(prompt, cfg, opts)`，供 Outline Journal 等宿主探测并启用端到端流式渲染，保持 `plugin.api` 与 `client-bridge.js` 零破坏性变更。
  - **多来源流式传输与回退**：导出 `parseOpenAiSseLines` / `extractClaudeStreamDelta`；桌面端 `runOpenAiApi` 支持 OpenAI SSE（`stream: true` + `Accept: text/event-stream`、UTF-8 跨包解码、末尾 flush、`application/json` 响应平滑回退）；`runClaude` 启用 `stream-json` 并支持旧版 CLI 参数自动回退 `json`；`runAgy` 在流式模式下复用 stdin `stream-json` 实时输出 `step_update`；其余 CLI 透传 `signal` 并回调完整文本。
  - **可靠性与取消加固**：`captureCliProcess` 新增 `onStdout` / `signal`、`setEncoding("utf8")` 与 `aborted` 状态字段；`runJournalModel` 仅在发出首段 delta 前且非取消错误时允许 failover；修复中止后同分片残留 delta 派发、Claude 非零退出误当成功返回、自动 API 授权弹窗阻塞取消与 Node 24 下 Socket `req.destroy(err)` 未捕获异常。

## 1.27.4

- **通用与 Cursor / Grok Build / Codex Git Worktree 自动归属**。`resolveGitWorktreeMainRoot` 解析 `.git` 文件 `gitdir:` 与 `commondir`，将工作树会话自动归并至主仓库项目（排除 `/.git/modules/` 子模块、支持已删除工作树按唯一仓库名回退、`isScratchCwd` 优先归属，并配备 512 条 / 15s 缓存）。
- **项目任务看板体验与性能升级**。
  - **直接新建项目**：看板与侧栏新增 `+` 入口，支持创建库内项目笔记、绑定或自动创建本地文件夹，或两者联动（受 `P7` 私密路径守卫约束）。
  - **项目级布局保存**：`ui.projectBoard` 升级至 v3，支持按项目独立保存、恢复与清除视图模式、标签页顺序、列显隐、筛选、排序与分栏比例；切换至未保存布局的项目时自动恢复默认状态。
  - **单卡下钻折叠子卡**：Focus Review 中的执行轨迹步骤与子任务改为默认折叠子卡，支持单条展开/收起、「全部展开 / 全部折叠」以及点击步骤标尺自动展开对应子卡。
  - **实时刷新状态**：看板与下钻页头新增「刷新状态」按钮（带加载旋转反馈与完成提示），桌面端串联外部状态刷新与增量扫描，移动端跳过桌面扫描。
  - **右键菜单与多级缓存**：移除看板任务右键菜单顶部的重复任务名标题项；新增索引 16 项 LRU 快照缓存、看板项目切换快照缓存、渲染签名去重与卡片级渲染签名缓存，并过滤非 `.md` 与排除路径变更以减少全量刷新。
- **启动守卫与螺旋快照补充**。`recentSessions` 补齐启动期 `usage.sessions` 空值守卫；`buildSpiralProjectSnapshot` 输出经校验的 `journalLinks` 并纳入签名。

## 1.27.3

- **修复路径层属性测试与形式化证明发现的 11 个真实反例（`CE-1`–`CE-11`）**。
  - **软链接 containment Fail-Closed（`CE-1`、`CE-2`）**：`resolveNearestRealPath` 解析相对 `readlinkSync` 目标前先规范化父目录真实路径，并在超过 40 跳或软链接读取失败时返回空字符串 Fail-Closed；`assertSafeOutDir` 对解析失败的输出目录直接抛错。
  - **库内与 OS 路径边界收紧（`CE-3`、`CE-4`、`CE-5`、`CE-9`、`CE-10`、`CE-11`）**：`normalizeSafeVaultPath` 拒绝前导 `/` 或 `\`；`normalizeVaultPath` 在剥离尾斜杠后补 `.trim()` 满足幂等性；`pathKey`、`resolveVaultRoot` 与 `isPathContainedIn` 统一经 `normalizeFsPath` 并校验 `VALID_UNC_POSIX_RE`（拒绝相对盘符、仅主机名/点共享 UNC 与跨命名空间误匹配）；`inferWorkspaceRoot` 保留 Windows 分隔符风格归一化 `..`/`.` 并重检根路径。
  - **移动端垫片、侧栏键名与软链接等价性（`CE-6`、`CE-7`、`CE-8`）**：修复移动端 `posixPath.relative` 等路径返回 `"."` 的反自反违例；`patchSidebarProjectDetail` 在 `null` / `() => null` 删除时全量清除匹配变体与规范 `pathKey` 的历史别名；`realFolder` 对本地绝对路径改用 `resolveNearestRealPath` 支持未创建叶目录跨软链接等价。
- **新增路径层形式化证明与确定性属性测试（`P1`–`P8`）**。新增 `test/path-layer-properties.test.mjs`（覆盖安全格幂等性、表示变换同态、等价关系、偏序与随机软链接拓扑、桌面/移动端垫片差分、侧栏详情 CRUD 状态机、大小写不敏感隐私排列及 ESLint AST 守卫）与 `docs/specs/path-layer-formal-proofs.md`，双平台 CI（`macos-latest` + `windows-latest`）165 套全绿。

## 1.27.2

- **全面加固跨平台路径层与 Windows 兼容**。统一 `platform.js`、`session-paths.js`、`project-folders.js`、`session-groups.js`、`data-paths.js`、`data-directory.js` 与 `context-core` 的路径规范化、键名折叠与根目录校验：修复盘符/UNC 混合斜杠与扩展长路径（`\\?\UNC\`、`//?/UNC/`）处理，拒绝 `file://` / 相对盘符（`C:foo\bar`）/ 裸盘符 / 仅主机名 UNC / 裸共享根与 `.` 开头路径段，统一 `resolveVaultRoot` 跨平台行为与 `pathKey` / `sameFolder` / `canonicalSidebarProjectKey` 键名匹配（覆盖 `details`、`order` 与看板关联），并在 `removeEmptyVaultDir` 加入 Windows 文件锁重试。
- **修复悬空软链接与共享记忆越界风险**。`resolveNearestRealPath` 合并两处重复实现、保留长路径 `\\?\` 系统调用并支持有界跳数（40 跳）追踪悬空符号链接；`publishSharedMemory` 写盘前逐段校验中间目录与目标文件的越界及软链接状态，禁止通过符号链接子目录写出 Vault；`isPathContainedIn` 统一 `..`/`.` 归一化与 UNC 大小写折叠。
- **修复移动端 `path.win32` 垫片与大小写不敏感库隐私绕过**。`esbuild-mobile-shims.mjs` 新增独立 `normWin32` 与 `win32Path` 实现，保持 UNC `//host/share` 根并锚定盘符遍历（`C:\Work\..\..` → `C:/`）；`vaultIgnoresCase` 默认覆盖 macOS 与 Windows，项目笔记创建、绑定、路由、日志与迁移统一走 `vaultEntry` 并绑定真实路径大小写，避免大小写差异绕过 `private: true` 防护。
- **收紧静态 ESLint 门禁与双平台 CI 验证**。允许数组数字下标（如 `details[0]`），新增 `(sp.details || {})[key]` 绕过拦截，并将 `normalizeProjectFolder` / `normalizeProjectRoot` / `normalizeFsPath` 等值比较守卫扩展至 `src/context-core` 全域；双平台 CI（`macos-latest` + `windows-latest`）全绿通过。

## 1.27.1

- **修复项目任务看板改写死锁**。在看板中调整优先级、预估耗时、编辑标题或添加子任务时，不再因嵌套文件写锁卡住，并发修改同一笔记的任务行也能按序落盘。
- **加固日记同步、归档与记忆隐私边界**。同步跳过代码围栏中的任务与会话示例，同笔记同块仍有待核验绑定时暂缓自动归档，关闭笔记恢复核验后自动补齐同步；记忆转私密时按最新正文重新过滤，信箱按来源续聊，关闭定时派发后停止尚未启动的任务。
- **统一项目归属解析与多日志扫描缓存**。侧栏、项目任务看板与日记共用同一项目解析器，嵌套目录按最长路径匹配并在改名/解绑后及时失效；解析缓存升级至 v48（兼容迁移同分区 v47），最后一份有效日志切换会话 ID 后立即暂停旧会话写回与归档并保留历史用量，无 SQLite 时也能保存 Worker 增量。
- **收敛核心模块职责并收紧发布门禁**。拆分扫描协调、外部状态、螺旋兼容、流式日志读取、内置 JSONL 适配层、项目任务写回、会话日记写回与自动日记分类器，保持原有对外接口与数据格式不变；CI 与 Release 统一先构建再测试。

## 1.27.0

- **统一 Agent Deck 数据目录**。在「设置 → Agent Deck → 记录 → 日记与归档」填写库内路径，点击「切换并迁移」。记忆、工作日志、派发草稿和其他默认输出随之迁移，单独指定的路径保持不变。升级时不会自动搬动文件。
- **迁移中断后可手动继续**。重启后按提示点击「继续迁移」。同名文件两份都保留，任务引用和记忆整理进度跟随实际移动的文件。手动修改过的索引、常驻画像会保留并提示。跨小版本升级时，自动打开示例也会保留手写练习。
- **收紧记忆共享范围**。共享快照和共享模式的 MCP 只读取清单中校验通过的有效条目。发布时排除私密目录并对描述等字段脱敏。更新或撤销时保留手改副本，并停止通过清单提供该副本。
- **修复路径和检索问题**。改进 Windows 路径和大小写不同的草稿读取。个人笔记中与生成目录同名的链接及子项保持可见，旧目录冲突文件仍与普通检索隔离。项目看板减少重复的目录计算。

## 1.26.9

- **修复 Codex 主会话漏记日记**。子会话回放母会话信息时，主会话仍能正常登记。升级时如果源日志暂时不可用，会保留历史用量，等日志恢复并核实归属后再自动写回。感谢 @luoyif 的 #31。
- **日记里的目录可以归入已有项目**。在日记中选择项目后，相关任务会归到同一看板，原派发路径保持不变。需要拆分时，可从侧栏“添加项目文件夹”解除关联。感谢 @luoyif 的 #32。
- **修复 Codex 侧栏重复卡片**。同一路径换成新会话日志后，侧栏会移除已没有日志对应的旧卡片。其他日志仍在使用的会话会保留。
- **隔离不同版本和扫描范围的缓存**。同机多个笔记库仅在缓存版本、日切和扫描范围一致时共享解析结果。升级会按本库历史迁移旧缓存，旧版继续运行也不会覆盖新版缓存。

## 1.26.8

- **UI 目录与 CSS 表面 1:1 架构收口（`src/ui/*`、`src/styles/*`）**：将界面模块收口为 `src/ui/` 4 份共享原语（`ui-shared`）与 13 个职责单一的界面子目录（`UI_SUBLAYER_ALLOW` DAG 严格隔离），将原 `dashboard*.css` / `dashboard*.js` 语义对齐为 `views/sidebar*.css` 与 `ui/review/review-{view,data}.js`，独立抽离 `src/ui/modals/project-folder-modal.js`、`src/styles/base/{attention-ruler,modals-shell}.css`，确保 19 份 `views/*.css` 与 `src/styles/index.css` 1:1 表面归属及双射映射。
- **架构/设计门禁加固与形式化属性证明（`scripts/lint-arch.mjs`、`scripts/lint-design.mjs`、`docs/specs/lint-formal-proofs.md`、`test/lint-properties-and-proofs.test.mjs`）**：新增 UI 子层 DAG、CSS 1:1 表面所有权与顶层纯 Token 作用域过滤、`index.css` 双射校验、全 `docs/specs/*.md` 零幽灵路径校验及反 AI 味设计门禁升级（嵌套 `color-mix()`、Color 4、`.ad-settings` 词边界、JS 拼接绕过），并配套定理 A1–A4 / D1–D5 可执行属性测试（全量 163 套）。
- **项目规则同步与主包部署预算调整（`AGENTS.md`、`scripts/check-deploy.mjs`、活跃 Spec）**：补全架构硬边界、跨宿主安全与移动端零 Node 垫片维护、`docs/wiki/` 双语门禁及近期子系统模块路由表；将 `main.js` 部署体积上限由 `3.8 MiB` 上调至 `4.2 MiB`。

## 1.26.7

- **Antigravity 服务重启幽灵回复过滤与跨历史窗口不变量（`src/{agent-ingestors,usage-cache}.js`、`test/antigravity-workspace.test.mjs`）**：识别 Antigravity IDE/后台重启注入的 `SYSTEM_MESSAGE`（`sender=system`、`stopped due to server restart` 两种公告文案），并随解析缓存持久化 `pendingServerRestart`（`psr`）与跨界状态 `_staleRun`（`sr`，`USAGE_CACHE_VERSION = 45`）；闲置会话重启后紧跟的零工具、非报错/非运行中 `PLANNER_RESPONSE` 不再写入活跃时段、`lastAt`、token 或复活跨日条目，同时完整保留在跑轮次、带工具续跑及后续用户输入，并确保 `historyFloor` 裁剪边界前后的重启通知判定一致。
- **公共时间追踪层多日连续性、终点防回退与状态机收敛（`src/{journal-core,journal-session-state,sync,autolog}.js`、`test/autolog.test.mjs`）**：`sessionRecordSpan` 取 `Math.max(meta.lastAt, roundLastAt)` 修复未收尾轮次终点被提问时间短路的问题，新增有限数值段过滤与直播终点 1–2 分钟舍入防回退保护；抽离纯函数 `mergeOriginDaySession`、`dayKeyDiff`、`shiftDayKey`、`isSplitDayEntry` 统一 `JournalSync` 与 `archivePastDays` 的多日连续回写（采用 `Date.UTC` 免疫夏令时漂移、支持中间日分段与传递拆分屏障，并保护同引用日表测试隔离）；修复 `showTimeRange: true` 下 `TOREVIEW`/阻塞态漏写 `- ⏱` 明细及 `JournalSync` 与 `AutoLog` 交替翻状态误加 `rec.hold` 的竞态。
- **确定性属性测试集（`test/time-tracking-properties.test.mjs`、`scripts/run-tests.mjs`）**：围绕 Antigravity 重启状态机、时间区间函数、多日拆分屏障与双控制器状态机建立 4 组确定性随机属性测试（覆盖 1,100+ 随机轨迹及 6 类边界反例），全套门禁通过。

## 1.26.6

- **全链路统一会话标题解析层（`src/session-title-core.js`、`scripts/lint-arch.mjs`）**：抽离零内部依赖的 L0 模块 `src/session-title-core.js` 作为唯一标题真源（`resolveSessionDisplayTitle`、`resolveNativeClientTitle`、`fallbackSessionPromptTitle`、`isPlaceholderClientTitle`、`isNoisePathBase`），贯穿侧栏卡片、macOS 菜单栏、项目任务看板与注意力刻度尺、Dashboard 回顾、对话弹窗与归档标题、编辑器行内提示、`clientBridge`、螺旋日程（Nautilus Spiral）快照、`AutoLog` 与 `JournalSync`；具体项目看板内继续剥离冗余项目前缀，外部保留一致标题；同步修复标题路径清洗正则对 `https://` URL 协议的误剥离，并新增 `checkSessionTitleBoundary` AST 守卫防止消费端回退分散判定。
- **多客户端改名实时跨视图与跨天日记同步（`src/{readers,journal-session-state,journal-core,autolog,sync,scan-coordinator,session-titles,aux-session-meta,adapters/antigravity-workspace,workflow}.js`、`esbuild.config.mjs`、`test/session-title-alignment.test.mjs`）**：`noteClientTitle` 在仅改名无新对话时主动标脏并标记受影响日期，经 `JournalSync`（含已打开编辑器与跨天 `ad-cont:` 续聊锚点及前一日原点行）与 `SessionTitleManager`（回填 AutoLog/自研标题并唤醒螺旋日程刷新）实时同步，同时严格保留人工改名、`DONE` 已完成项、多会话合并任务、`created: false` 绑定任务及手动编辑的跨天续聊行；补充 Antigravity `conversation_summaries.db` 标题兜底、WorkBuddy 纯日期临时工作区标签遮罩（`会话工作区`）及清空 `custom_title` 时的标题回退，并在内嵌 `scan-worker` 构建产物启用标识符压缩，配全套多客户端端到端回归测试。

## 1.26.5

- **平板/移动端「阅读与轻管理伴生模式」（`manifest.json`、`scripts/esbuild-mobile-shims.mjs`、`src/{host-bridge,plugin-diagnostics,editor,view*,settings/*}.js`、`src/styles/*`、`README*.md`、`docs/wiki/*`）**：开启 `isDesktopOnly: false`，通过零 Node 构建垫片、触控状态菜单、WebView 外链/剪贴板与库内导出诊断兼容支持 iPadOS / Android 平板日常阅读与轻管理（日记折叠、状态切换、看板、记忆浏览、`todo4AI`）；明确本地会话扫描与 CLI/ACP 派发留在桌面端，不做全机型移动端适配承诺。
- **任务完成清理 10 分钟缓冲期（`src/{journal-core,task-status,sync,autolog,journal-session-state,organize-journal,journal-actions,delegation-writeback}.js`）**：任务转为 `DONE` 后默认保留 10 分钟（`DONE_CLEANUP_GRACE_MS`）内部块号与轮次溯源标记以支持即时撤销重开，期间保护同笔记兄弟写回与自定义排序，并确立 `findTask` 四级优先级（`🔗` > `^blockId` > `<!-- ad-* -->` > 标题键）；超时后于下次同步/整理自动净化，永久归档/外部派发/分享导出仍即时剥离。
- **Windows 无 frontmatter 状态点击修复与 Grok Build 追踪全链路加固（`src/adapters/{cursor-sessions,hook-session-core}.js`、`src/{platform,agent-binaries,harness-detect}.js`、`src/drivers/cursor.js`、`src/outline.js`）**：修复无 frontmatter `---` 顶部块下任务状态点击失败；升级 Grok Build Hook 至 v4（剥离 UTF-8 BOM、修复双版本号下的 `isGrokBrand`、条件镜像 `~/.grokbuild` / `~/.grok-build` 钩子配置）、兼容 SQLite BLOB/`title`/`workspace.json` Windows URI 路径恢复、扩充 `GrokBuild`/`grok-build` 安装探测（`HARNESS_DETECTION_VERSION = 8`）与 Windows `nvm`/`fnm`/`WinGet` Node 探测，并过滤 `"New Agent"` 与 `@C:\...` 噪声标题。

## 1.26.4

- **注意力刻度尺悬停信息重构（`src/project-attention-model.js`、`src/project-attention-ruler.js`、`src/project-board-chrome.js`、`src/project-task-model.js`、`src/styles/views/attention-ruler.css`）**：在具体项目看板下隐藏冗余项目名，仅在「全部项目」看板保留一次项目名；全面移除悬停提示中的 Agent 名称信息，完整抓取并多行展示任务标题、父级上下文与核心内容摘要。
- **Windows 全栈兼容性与安全审计加固（`src/memory-query-core.js`、`src/outline.js`、`src/local-state-db.js`、`src/security-audit.js`、`src/security.js`、`src/session-groups.js`、`src/project-rules.js`、`src/project-route.js`、`src/project-task-index.js`、`src/llm.js`、`src/cli-env.js`、`src/host-bridge.js`、`src/drivers/{dsh,codex}.js`）**：修复 UTF-8 BOM 导致 `private: true` 隔离穿透与 frontmatter/规则/任务/DSH 解析失效；`LocalStateDb` 区分瞬时并发锁（退避重试与无损降级）与真实损坏避免误隔离活跃库；`security-audit` 补齐 Windows 反斜杠敏感路径、`%TEMP%` 噪音过滤、BOM/CRLF 日志与含 `#` 目录支持；修复 Windows 下侧栏项目详情盘符大小写匹配与 WSL/POSIX 临时路径漏滤，补全项目笔记/日志保留名防护、`\\?\` 路径归一化、Windows LLM CLI 探测路径、`PATHEXT` 大小写匹配与 `openLocalPath` 平台透传；CI 收口为 macOS / Windows 双端（停止官方维护 Linux 桌面端）并修复 UTC 跨日测试竞态。

## 1.26.3

- **设置页全面精简、模块化分拆与旧版清理**：精简 5 页设置（收拢/移除 20+ 项过细工程调参、历史迁移按钮与废弃模型草稿残留，合并互斥的「非日记笔记派发在日记中」为三态分段控件，按上下文条件显隐 API 费用确认、SSH 同步天数、管家中途看护与 Dreaming 归档/同步选项），修正实验功能「隐私与目录隔离 → 前往设置」直达定位，并按导航/数据源/样式模块拆分设置与编辑器代码。
- **安全日志回放升级（覆盖最新 22 家客户端与自定义追踪源）**：`src/security-audit.js` 补齐 WorkBuddy 桌面端 `function_call`、DeepSeek Harness `tool-call`、Antigravity 参数去引号与路径归一化、Kimi Wire、Gemini CLI（含 v0.70+ `$patch`/`$rewindTo` JSONL）、ChatCut（含隔离 ACP 转录）、自定义追踪源 `customTrackingFormat` 路由与 Hermes SQLite 活跃/压缩列对齐，并显式标注 `skippedAgents`（云端/加密客户端无本地工具记录）。
- **关于页外链加固与「用户群」入口（含小红书悬停二维码）**：核验「版本与支持」全部外链并加固 `host-bridge` `openExternal` 失败回退；在「开发者：马自立」下方新增「用户群：」（抖音、小红书悬停展示裁切二维码且点击直达官网最新口令、Discord），同步三语翻译。
- **SQLite 缓存压缩维护、编辑与视觉细节打磨**：新增已结算用量缓存定期压缩、SQLite WAL checkpoint / 自动 `VACUUM` 与过期缓存清理；优化日记顶部排序条与四视图/任务行图标展示，更新 Agent 配色、功能示例图床地址与中英 Wiki 核心架构图，并隔离 `test/menubar-startup.test.mjs` 避免单测与本机运行中的菜单栏助手冲突。

## 1.26.2

- **自动日志默认表格展示与四视图左缘缩进统一**：AI 自动回传日志默认展开方式切换为表格，并在「记录 → 展示与维护」支持切换默认展开方式（表格 / 卡片 / 时间线 / 大纲）；同步为编辑器 Live Preview 与阅读视图下的四视图投影补齐 `.ad-record-view-host` 层级缩进，使表格、卡片、时间线与大纲子项保持左缘树形对齐。
- **Token 图标开关与中性黑灰视觉统一**：新增「显示进度条右侧的 token 图标」设置项（关闭后隐藏实心/空心数据库图标并保留数字读数），同时将任务行 token 图标、置顶高亮、Dream 记忆角标与分形/记忆看板强调色统一收口为中性黑灰（`--ad-board-accent`）。
- **只读螺旋项目快照桥接（`spiralProjectSnapshot()`）**：向螺旋日程（Nautilus Spiral）提供项目登记列表与脱敏最近会话摘要，支撑项目投入占比、归档分析与从复盘直达任务看板。

## 1.26.1

- **侧栏项目文件夹自动同步 AI 客户端项目与临时目录过滤**：自动添加的项目文件夹现仅从本机已启用的 AI 客户端（Codex、Antigravity、DeepSeek Harness、OpenCode、T3 Code、Cursor）明文工作区列表发现（经 `src/drivers/index.js` 统一定向并与 `computeScanDelta`/`applyScanDelta` 同步），自动排除临时测试目录（`/tmp`、`/var/folders/.../T`）、客户端默认占位目录及未登记杂散目录（收拢至「独立会话」），同时清理临时目录 tombstone 在「恢复已移除的项目」菜单中的噪音并保持任务看板「选择项目」1:1 同步。
- **项目文件夹独立默认 7 天窗口**：新增独立的 `ui.projectsDays`（默认 `7` 天），侧栏「项目文件夹」及联动看板不再被「总览 → 最近的会话」时间窗口连带修改。
- **修复项目文件夹移除会话失效与历史卡死状态**：`项目文件夹` 现统一过滤 `settings.nowHidden`（保留时长 `>= 30` 天），支持活跃卡片 `×` 及非活跃/活跃卡片右键「从侧边栏移除」立即移除并持久化；对超过 20 分钟无活跃更新的非 Claude 历史会话冷却为 `quiet`，消除历史卡死对话的僵尸 `在跑` 徽章。
- **三语示例文档说明**：在内置三语功能示例（`src/welcome-demo.js`）中明确标注并说明顶部彩色色块为「注意力刻度尺」（Attention Ruler），同步补齐 AI 客户端自动项目同步与 7 天默认窗口说明。

## 1.26.0

- **项目任务看板工作台与非对称注意力刻度尺**：新增 6 视图标签（待决策 / 进行中 / 待派发 / 智能体 / 看板 / 全部）、吸顶工具栏与 1.5 倍非对称注意力刻度尺（统一状态语义色、单击瞬时顶格定位与轻量高亮），支持拖拽持久化看板列序并与刻度尺空间对齐；打开看板时右侧项目文件夹自动锁定联动当前项目并隐藏重复刻度尺，项目选择器与侧栏双向同步。
- **项目规则双向同步与续聊工作流收口**：项目规则弹窗直接双向同步本地 `AGENTS.md` / `CLAUDE.md` 并支持添加库内笔记、本地文件及本地/库内文件夹参考资料；顶栏快速添加 TODO 默认写入绑定项目笔记（未绑定时可绑定、新建或写入今日日记）；卡片行内统一为「继续」（Codex / Claude / ACP 在原会话中带上下文续聊，桌面端会话直接打开原客户端），「重新委派（新会话）」与「查看会话记录」收拢到支持安全三角的右键菜单，Grill-me / AI 拓展在可续聊卡片上优先沿原会话预填追问。
- **中性石板灰视觉统一、性能收敛与文档更新**：看板及侧栏「等你」态统一为中性石板灰强调色，看板样式模块化拆分并复用基础控件原语；同步 Worker/SQLite 紧凑摘要与头指纹跳过、`liveForSids` 定向刷新、菜单栏心跳自适应退避、CM6 按需装饰、失焦暂停动画与隐藏视图休眠等性能收敛；更新中英 README、项目管理 Wiki、三语示例与实机截图。

## 1.25.2

- **今日日记的跨天续聊显示实时进度**。在今天的日记里，跨天续聊引用（`📎 续聊`）会实时显示当前轮次、运行/等待状态、当前步骤和 token 用量，点击直接打开会话；保持只读展示，不影响历史日记或触发任务写回。感谢 [@luoyif](https://github.com/luoyif) 贡献 [#30](https://github.com/MatsuriMW/obsidian-agent-deck/pull/30)。
- **项目归属与软路由边界加固**。修复关闭子执行折叠（`kidBlocks: false`）时 Codex 移动项目不更新日记前缀、多根目录项目归属选取、`AGENTS.md` 经格式化后撤销软链接不匹配，以及存在规则冲突时误触发笔记绑定的问题。
- **模块分层与架构整理**。将跨天续聊文法原语统一收口至 `src/outline.js`，侧栏项目键与状态写入收口至 `src/project-folders.js` / `src/view-projects.js`，并将 Codex 项目归属刷新迁入 `src/drivers/codex.js` `postScan` 钩子。

## 1.25.1

- **在 Codex 和 DeepSeek Harness 中直接使用项目笔记**。侧栏绑定笔记时可选择自动注入，默认勾选。通过「更多项目操作 → 项目笔记软链接…」可随时移除链接和读取提示。只绑定可信笔记，请勿提交链接到 Git。
- **移动 Codex 会话后同步项目归属**。重新扫描后，侧栏分组、用量、日记自动标题和任务看板跟随新项目。取消分配后回到原目录，保留启动路径、手改标题和明确指定的项目链接。
- **从日记添加项目文件夹**。编辑和阅读视图都会列出当天未登记的本地项目，点击名称可预填路径，确认后立即显示在侧栏。已登记目录及子目录、隐藏项目、远程会话和子执行不会重复提示。按钮不写入笔记正文。
- 感谢 [@luoyif](https://github.com/luoyif) 贡献 [#27](https://github.com/MatsuriMW/obsidian-agent-deck/pull/27) 和 [#28](https://github.com/MatsuriMW/obsidian-agent-deck/pull/28)。

## 1.25.0

- **按 Agent 选择会话历史范围**。首次接入时可选择最近 30 天、90 天、全部历史或仅从今天起，并在记录设置中查看补读进度、重新调整范围。
- **WorkBuddy 后台委派与续聊**。安装 CodeBuddy CLI 时可经 ACP 后台执行，并在 Obsidian 内继续已有 ACP 会话；未安装 CLI 时默认选择 WorkBuddy 桌面交接。定时任务在 CLI 缺失时会提示失败。
- **回顾与项目管理**。回顾区块支持折叠，项目和模型榜可展开；侧栏项目页支持手动添加、置顶和优先级。日记可调整排序、按项目分组，Antigravity 会话归属与 Codex 等客户端的元数据过滤也有修正。
- **笔记与配置可靠性**。修复任务状态变细和样式随机消失、无模型会话胶囊缺少 Agent 名称、归档后项目镜像失效与交接提案 YAML 转义。统一流式、SQLite 和非流式扫描入口，并整理配置迁移和后台进程回收。修复窄窗口下项目选择器错位及日记分组标记外露，在功能示例中补充项目聚合页和看板入口。

## 1.24.1

- **项目任务看板第 5 列、「看板 \| 列表」切换与卡内折叠展开（`src/project-task-model.js`、`src/project-task-board.js`、`src/styles/views/project-task-board.css`）**：新增独立第 5 列「暂停 / 异常」（`PAUSED`、`SUSPENDED`、`ERRORED`、`HITLIMIT`、`FAILED`、`CANCELLED` / `[-]` 与异常/限额外部会话）；顶栏新增「看板 \| 列表」分段切换（持久化 `viewMode`）；任务卡片就地采集结论/问答/手写子项（剥离内部块号与注释，跳过子任务与会话链接，绑定/外部会话缺省从最近 3 轮对话合成预览），支持卡内一键展开/收起 `查看结论与记录`。
- **独占项目目录自动归属与一键「新建梳理日志」（`src/project-task-index.js`、`src/locales/{en/view,zh-TW}.js`）**：位于独占项目文件夹（如 `MemoryOS/MemoryOS.md`）或显式 `log-folder` 下的子文件夹梳理日志无需逐篇手写 `project:` 或 `[[项目]]` 即可自动归入看板（共享目录严格隔离，显式双链仍优先）；看板顶栏新增「新建梳理日志」按钮并展示可点击项目日志芯片条，自动按 `YYYY-MM-DD` 在项目日志目录生成结构化模板、打开编辑并幂等回链到顶层 `## 日志索引`；同步更新三语功能示例（`src/welcome-demo.js`）。

## 1.24.0

- **跨笔记项目任务看板与 Skill 式清爽顶层项目入口（感谢 [@luoyif](https://github.com/MatsuriMW) 贡献 PR [#23](https://github.com/MatsuriMW/obsidian-agent-deck/pull/23)，`src/project-task-model.js`、`src/project-task-index.js`、`src/project-task-board.js`、`src/styles/views/project-task-board.css`、`src/view-cards.js`、`src/fractal-board-dom.js`）**：新增独立 4 列「项目任务看板」（待办 / 进行中 / 待确认 / 已完成），按需汇总顶层 `type: project` 项目笔记、子文件夹梳理日志与历史/当日/未来日记；接入 `metadataCache.resolvedLinks` 候选剪枝（保留 1 跳镜像链、跳过无关笔记）、排除 `Agent Deck/共享记忆` 与模板/排除目录、支持工作树 `cwd` 归一；将 Markdown 任务状态与实时 AI 会话状态胶囊（在跑 / 等你 / 待授权 / 异常 / 已结束 / `❓ 待回复`）分离展示，支持「含外部会话」去重开关（`seenSids`）、跨列拖拽改写原文、搜索与来源筛选、已完成 30 条分页、列内 `+ TODO` 及侧栏文件夹 `kanban` / 分形看板「全项目看板」入口。
- **顶层项目页零堆肥默认、可选双向镜像完善与解析/写回加固（`src/constants.js`、`src/delegation-writeback.js`、`src/autolog.js`、`src/outline.js`、`src/journal-core.js`、`src/task-status.js`、`src/view.js`）**：将 `DEFAULTS.projectNoteAutoLink` 默认调整为 `false` 以保持顶层项目笔记清爽（AI 仍由 `entryMapMode` 入口地图按需渐进披露），开启时补全日记派发任务幂等镜像（`ensureProjectNoteMirrorForJob`）、跨日块号保留（`crossDayKeepIds`）、已绑定会话同步（`syncProjectNoteMirrors`）及未登记文件夹提示；新增 `stripInlineCodeSpans()` 与 `indentedCodeBlockLines()` 修复行内代码注释与 4 空格缩进代码块误判，补全非任务重复 `^blockId` 冲突检测、Obsidian Tasks 自定义复选框往返不污染标题与 `keepIds` 动态回调竞态修复。
- **三语功能示例更新（`src/welcome-demo.js`、`test/showcase-flows.test.mjs`）**：中/繁/英三语示例笔记「本期新功能（What's New）」顶部新增跨笔记项目任务看板（Skill 式清爽入口、状态分离、实机互动）与 `1.22`–`1.23` 用户向亮点速览。

## 1.23.1

- **Codex Desktop 侧栏任务标题修复（`src/adapters/codex-desktop.js`、`test/codex-desktop.test.mjs`）**：修复首轮 `turn/start` 返回时 rollout 尚未落盘导致 `thread/name/set` 因 `rollout ... is empty` 静默失败、Codex 桌面版侧栏退回显示 `本次任务的完整载荷（含上下文与来源）：...` 包装前缀的问题；在 `turn/started` / `item/completed` 时尽早命名并在 `finish()` 关流前经 `ensureThreadName()` 补写一次（仍排除 `turn/start` 失败与取消场景，不制造幽灵索引），同步补充 `name-race` 与失败/审批/取消守卫回归单测，并在 `马自立` 正库与 `ChatGPT.app` 实机验证侧栏与标题栏直显干净任务名。

## 1.23.0

- **多轮追问折叠、行内入口统一与干净提示词清洗（`src/prompt-text.js`、`src/usage-cache.js`、`src/ai-records.js`、`src/record-display.js`、`src/editor.js`、`src/fractal-board-dom.js`、`src/delegation-writeback.js`）**：升级 `USAGE_CACHE_VERSION = 41`，在 L0 `cleanUserPrompt()` / `isPayloadWrapperPrompt()` 剥离代码围栏外的 Codex `Files mentioned by the user:\n## ...` 头与 Agent Deck 中英载荷包装前缀；大纲 Live Preview 与阅读视图统一折叠多行后台记录与已结算问答（`❓ ^ad-q-*` + `✍️ ^ad-a-*` 之后出现 `💬` 结论），未答 `❓` 与未发 `✍️` 始终保留可见；在未答 `❓` 行尾新增 `ReplyQuestionWidget`（「回复」）、后台已结束任务光标行新增 `FollowUpWidget`（「继续追问」）、`waiting`/`done` Pill 暴露「继续追问」按钮、看板波次横幅完成态直接展示主按钮「派发第 {round} 轮 ({n})」。
- **项目笔记 ↔ 每日日记双向镜像、未打开项目同步与幽灵会话修复（`src/journal-core.js`、`src/autolog.js`、`src/sync.js`、`src/delegation-writeback.js`、`src/adapters/codex-desktop.js`）**：新增 `noteDispatchMirror`（默认开）与 `projectNoteAutoLink`（默认开），由 `J.insertMirrorLine()` 严格对齐螺旋日程 `MIRROR_EMBED_RE` 双向挂载 `- ![[target#^blockId]]`（跳过 `private: true` / `excludedDirs`，任务标 `DONE` 经 `keepIds` 保留被引用块号）；修复 `noteDispatchJournal: true` 此前被 `rec.skip` 与 `background` 吞掉的缺陷；`JournalSync` 新增追踪 `jobs`/`taskBindings` 下未打开的项目笔记并结合 `_closedNoteSig` 与磁盘回读兜底同步 Codex Desktop 外部后续多轮与 >1200 字后台长回复；修复 `CodexDesktopRunner.start()` 在 `turn/start` 成功落盘 rollout 前提前写入 `codex://threads/<sid>` 或失败时拉起桌面端导致「聊天在这台电脑上不可用」的竞态。
- **Codex 桌面端风格 `总览 | 项目` 文件夹侧栏与 Magpie 默认模型续聊（`src/project-folders.js`、`src/session-groups.js`、`src/view-cards.js`、`src/view.js`、`src/delegation.js`、`src/adapters/codex-desktop.js`）**：侧栏顶部新增 `总览 | 项目` 切换条与 `buildProjectFolderTree()`，保留 0 会话已登记文件夹与单会话项目完整结构（按关注/运行/等待置顶、默认折叠展开与项目笔记/工作台/续聊/同步镜像快捷入口）；抽离 `resolveProjectNote()` / `resolveRegisteredProjectNote()`；修复 `Delegator.continueSession()` 与 `CodexDesktopRunner` / Qoder 在设置留空（跟随 Magpie 或原生默认模型）时错误沿用首轮旧 `job.model` 或传空参数导致跨模型无法续聊的问题。
- **回复信箱视觉与交互修复及 `/btw` 日记整合（`src/reply-inbox.js`、`src/reply-inbox-view.js`、`src/reply-actions.js`、`src/thread-replies.js`、`src/recent-questions.js`、`src/styles/`）**：为 `.ad-inbox` / `.ad-memory-board` 补齐 `--ad-*` CSS 变量作用域与深浅底兜底色，解决最右侧「回答并继续」主按钮此前白底白字不可见问题并支持 `⌘Enter`/`Ctrl+Enter` 发送；在 `src/reply-inbox.js` 统一收口 `cleanInboxTitle()`、`resolveInboxSession()` 与 `inboxRemove()`，补齐 `submitInboxReply()` / `openReplySource()` 在任务行块号被剥离时按 `questionId` / 正文回退定位；在 `lastQuestionLine()` 过滤行内代码与 URL（`?` 不再误抓为提问）；完成态 `/btw` 记录通过 `💡 旁问：` 稳定归入日记与 AI 记录视图。

## 1.22.0

- **`/btw` 旁问识别与非独立分叉会话隔离（`src/prompt-text.js`、`src/agent-ingestors.js`、`src/aux-session-meta.js`、`src/usage-summary.js`、`src/autolog.js`、`src/sync.js`、`src/session-titles.js`）**：统一识别字面 `/btw` / `/btw：`、Claude `<command-name>/btw</command-name>` 与 DeepSeek Harness 中英文旁问模板；为 Antigravity 分叉会话补充 `parent_references` SQLite protobuf 解析关联 `sideParentSid`，结合 `firstStepIndex > 0 && !hasToolCalls && rounds <= 3` 与纯 `/btw` 无工具判定 `isSideQuestion`，从「现在 / 最近会话 / 自动日记 / Sync / 标题队列」隔离，同时完整保留 token 与耗时统计；并在 `scan-worker.js` / `scan-worker-client.js` / `scan-coordinator.js` 补全 `sideQuestionSids` 增量同步。
- **Claude `/btw` 回答恢复与多行结构保留（`src/agent-ingestors.js`、`src/readers.js`、`src/usage-cache.js`）**：升级 `USAGE_CACHE_VERSION = 40`，在 `normalizeMultiline()`、`startRound()` 与 `recordSideBtw()` 中保留段落与列表换行；新增 `finishSideBtw()` 从 Claude `isSidechain` assistant 消息、`<local-command-stdout>` 以及 `subagents/agent-*.jsonl`（`subLine`）恢复旁问回答并按 `parentSid + ask` 压掉 `history.jsonl` 重复空条，同时禁止 sidechain 回复覆盖主会话 `v.lastText` / `state` / `step`。
- **`getRecentQuestions()`、母会话旁问抽屉与 `_btw-feed.md` 跨端同步（`src/recent-questions.js`、`src/conversation-modal.js`、`src/memory-store.js`、`src/client-bridge.js`）**：暴露 `api.getRecentQuestions({ days, since, limit, includeBtw })`，保留 `/btw` 优先名额防饥饿、`parentTitle` 主任务标题与密钥脱敏；在主会话正文弹窗顶部新增默认折叠的「本会话旁问 /btw（N）」抽屉（`src/locales/{en/dialogs,zh-TW}.js`、`src/styles/views/conversation.css`）；新增 `MEMORY_BTW_FEED_FILE = "_btw-feed.md"`（隔离于 Dream 索引之外），在扫描完成后幂等写入近 14 天脱敏 `/btw` 供移动端兜底同步。
- **架构门禁与测试补强（`test/btw-side-questions.test.mjs`、`test/fixtures/protocol-golden.json`、`docs/specs/architecture-and-boundaries.md`）**：新增并注册 `test/btw-side-questions.test.mjs`（全套 `144` 个测试套件通过），覆盖 Antigravity 分叉判定、Claude sidechain / `<local-command-stdout>` / `subLine` 回答恢复、多行保留、`buildSessionBtwList`、Worker `sideQuestionSids`、名额预留防饥饿与 `_btw-feed.md` 幂等脱敏写入。

## 1.21.2

- **Claude Code & Codex 插件内原会话续聊（`src/agent-registry.js`、`src/delegation-runners.js`、`src/adapters/codex-desktop.js`、`src/delegation.js`）**：为 `claude` 与 `codex` 开启 `continueInApp: true`，并在 `canContinueSession` 增加 `session.remoteHost` 远端只读拦截（Qoder 因 CLI 与桌面端 SQLite 不互通继续保持关闭）。`ClaudeRunner` 支持 `opts.sessionId` 经 `claude -p --resume <sid>` 续聊（跳过 `--bg`/`-n`、不覆写未指定 `model`/`effort`、追加 `job.conversation` 并跳过重复 `onSession`）；`CodexDesktopRunner` 支持 `codex app-server` `thread/resume` 续聊（省略 `excludeTurns` 以兼容旧版 CLI，跳过 `attachProject()` 与 `thread/name/set`，区分续聊与首轮审批报错并在 `finish()` 守卫 `openDesktop`）；`continueSession` 在非后台模式下为 Codex 透传 `openDesktopSession`。同步三语报错文案、`docs/specs/architecture-and-boundaries.md` 与 `test/{architecture-refactor,codex-desktop,next-round-fixes}.test.mjs`（Codex 已通过真实 `app-server` 2 轮 `thread/start` → `thread/resume` 冒烟；Claude Code 因本机账号受限通过 mock-CLI 回归并记入未测空白）。
- **编辑器右键任务菜单统一与 `✍️ 答：` 行内补发（`src/note-delegation.js`、`src/plugin-commands.js`、`src/editor.js`、`src/reply-modal.js`、`src/styles/views/editor.css`）**：抽离 `populateTaskSessionItems`，对已绑定会话的任务行及其 `🔗`/`❓`/`✍️`/`💬` 子行右键直接展示「继续对话（追问）」「✍️ 回复这一问…」与收敛后的「重新委派（新会话）」子菜单（经 `skipViewSids` 去重）；配对且未发送的 `✍️ 答：` 行尾新增 `SendAnswerWidget`（`.ad-answer-send` 无边框行内「发送并继续」按钮，含防双击锁 `.is-busy` 并抑制同行 `GripWidget`），右键菜单项仅对配对未发送回答展示并精简为「发送已写回答并继续」（命令 `send-handwritten-reply` 保留 ID、更名为「发送当前任务已写的回答并继续」）；`ReplyModal` 在 `canContinue === true` 时与回复信箱对齐，主按钮与 `⌘Enter`/`Ctrl+Enter` 默认触发「回答并继续」。
- **子行归属任务解析与编辑态草稿读取修复（`src/delegation-payload.js`、`src/note-sessions.js`、`src/reply-actions.js`、`src/thread-replies.js`）**：导出 `ANSWER_RE`、`resolveThreadBlockLine` 与 `owningSessionTask`（归位至 `src/delegation-payload.js` 避免拉入 `Modal` / `@codemirror/state` 破坏独立单测），修复从 `❓`/`✍️` 等子行触发 `replyToQuestion` / `insertReplySlot` / `applyReply` / `continueAfterReply` / `submitWrittenReply` 时误判未绑定会话或错置 `canContinue: false` 的问题（不劫持独立未绑定子任务 `- TODO ...`）；编辑模式改为读取 `sourceView.editor.getValue()` 实时未保存内容，阅读模式回退 `host.readNote(path)`；孤立 `✍️` 经命令显式发送时（`hasQuestion: false`）省略「我对上一问的回答：」包装。
- **设置页折叠降噪、关于页架构图简化与双语 Wiki 更新（`src/settings.js`、`src/settings/*`、`src/styles/views/settings.css`、`docs/wiki/Supported-Agents-and-Models*.md`）**：在 `src/settings/controls.js` 统一 `createSettingsCard({ collapsible })` 与 `createSubDetails(..., opts)`，将委派/记录/实验功能/关于页的多客户端与低频长列表默认折叠（搜索、目录跳转、直跳可用模型或扫描发现候选时自动展开），Wiki 提示链接直达能力矩阵锚点并走 `openExternal`；简化三语 `aboutArchitectureMermaid` 为面向用户的能力流图（覆盖 22 家内置 Agent、远端、接力、工作日志、Dreaming 与共享记忆，移除底层实现术语）；补充双语 `Supported-Agents-and-Models` 快速跳转与 9 家不支持后台委派的快查提示，同步 `docs/specs/design-language-and-ui.md`、`src/locales/` 与 `test/models.test.mjs`。

## 1.21.1

- **按条共享记忆设置页降噪与低频项精简（`src/settings/dream.js`、`src/plugin-commands.js`）**：将「预览并发布共享记忆」「按项目批量共享…」「导出可移植目录…」「复制只读共享 MCP 配置」统一收进「**与其他 Agent 共享记忆 → 更多设置**」折叠区，主面板默认只保留单文件同步入口；移除设置页低频 `发布筛选受众（可选）` / `附带导出的规范笔记（可选）` 输入框（CLI `share-preview` / `share-publish --audience --note` 与已有 `data.json` 保持向后兼容），并精简重复的 `memory-share-publish` / `memory-share-export-dir` 命令与模态框冗余提示语。
- **按项目批量共享与改后一键 / 自动重发布闭环（`src/memory-commands.js`、`DEFAULTS.dream.share.autoPublish`）**：新增 `filterProjectShareCandidates`、`summarizeProjectShareStats`、`setProjectMemoryScope` 与 `ProjectShareBatchModal`（命令 **`记忆：按项目批量共享 / 撤销共享…`**），按大小写与 `[[项目]]` 归一化匹配，严格跳过 `private: true`、`scopePending`、待审与未核验条目并用 `vault.read` 二次核验；折叠区内新增 `修改共享状态后自动重发布` 开关（默认关闭：单条/批量切换共享状态后通知栏直接提供「立即发布」「预览」一键按钮；开启后自动重发布/删盘），并修复 `publishSharedMemories` 在缺少 `vaultPath` 时误返回 `notice()` 返回值的问题。
- **文案勘误、三语同步与实机测试验证**：修正 `src/welcome-demo.js` 与双语 Wiki（`docs/wiki/Long-Term-Memory-Dreaming*.md`）中关于「在记忆看板勾选」的不实表述（改为审阅弹窗/命令/按项目批量操作，看板卡片仅展示「已共享」徽章）；同步更新 `src/locales/en/main.js`、`src/locales/zh-TW-memory.js`、`docs/roadmaps/dream-shared-memory.md`、`docs/task-workflow.zh-CN.md` 及 `test/shared-memory-publish.test.mjs`，并通过全套单测与 Obsidian `demo-vault` 实机端到端回归。

## 1.21.0

- **跨 Agent 任务接力与 Linked Git Worktree 延续（`src/context-core/task-handoff.js`）**：支持在原任务块下通过结构化交接子树（`🔁 交接` / `📂 工作目录` / `📌 版本` / `📦 产物` / `✅ 已完成` / `🧪 验证` / `⏭️ 待办`）记录版本、实物产物校验与未提交改动感知；`resolveTaskProjectState` 与 `resolveValidatedDispatchTarget` 支持 `preferredCwd` / linked git worktree 精确延续并保护 `settings.projectFolders` 不被覆盖；分形看板新增「换 Agent 重派」+ `cwd`/`handoffMeta` 透传；外部与 MCP 客户端可通过 `vault_read(include_handoff=true)` 读入交接记录并用 `handoff_propose`（仅落 `Agent Deck/交接/` `status: proposed`）提交只增建议；新增任务右键与看板卡片菜单「插入交接记录（自动预填）」及「复制交接包（粘贴到任意客户端）」，可剥除内部块号后生成通用 Markdown 交接包（供 Orca、网页端等封闭客户端无障碍接手）。
- **Dream 记忆按条共享发布与可移植导出（M3.2，`src/context-core/shared-memory.js`、`MEMORY_QUERY_ASSET_VERSION = 23`、`MEMORY_MCP_ASSET_VERSION = 22`）**：记忆条目支持 `scope: private|shared`（严格默认私有）与 `audience` 筛选，审阅面板（`src/memory-review.js`）、记忆看板（`src/memory-board.js`）与设置页（`src/settings/dream.js`）支持按条开关与发布预览；发布支持 `obsidian` / `relative` / `markdown`（可移植链接重写）+ `private: true` / `excludedDirs` 私密来源脱敏、`Agent Deck/共享记忆/` 幂等写入与 `_published.md` 差集一键撤销；外部 CLI / MCP 新增 `--scope shared` / `scope=shared` 只读访问与客户端一键配置支持。
- **三语功能示例笔记升级与测试覆盖（`src/welcome-demo.js`、`assets/shadow/task-handoff-relay.webp`）**：在「本期新功能（What's New）」顶部新增跨 Agent 接力与按条共享发布三语展示与 `task-handoff-relay.webp` CDN 配图；修复 `J.kwLine(line)?.kw` 菜单判空缺陷，补齐 `test/task-handoff.test.mjs`、`test/shared-memory-publish.test.mjs`、`test/showcase-flows.test.mjs` 及三语同步与真实 worktree/GUI 端到端验证。

## 1.20.6

- **Cursor → Grok Build 追踪与委派兼容更新（`HARNESS_DETECTION_VERSION = 7`、Hook v3）**：保留内部 ID `"cursor"` 兼容旧笔记块号与配置，更新界面、三语、macOS 菜单栏及外部 MCP 一键接入展示名为 `Grok Build`；`cursor-hook.mjs` 升至 v3（同时兼容 `cursor_version >= 3.30.14` 与 `grok_build_version` / `grok_version`）；`readCursorDbMeta` 兼容 `cursorDiskKV` 与新表 `composerHeaders` 并优先读取 `Grok Build` 状态库回退 `Cursor`；`isCursorRunning` 与驱动探测覆盖 `Grok Build.app` / `grok-build` / `grokbuild`；`src/agent-binaries.js` 新增桌面端内置 `anysphere.cursor-agent-worker` `cursor-agent` 兜底候选路径。
- **Tier 1 + Tier 2 代码精简与结构去重（保留全部老版本迁移与兼容分支）**：清理无引用导出、死 CSS 类/变量与孤立 EN / zh-TW 翻译键；抽离 `src/adapters/hook-session-core.js` 供 Cursor/Grok Build 与 Trae 共用；精简 `src/agent-registry.js` 默认能力声明、`src/usage-adapters.js` 桌面库入口与元数据提交、`src/adapters/{kimicode,gemini-cli,doubaowork}-sessions.js` / `src/drivers/hermes.js` sync/async 共享纯函数、`src/settings/experimental.js` 客户端接入列表及同作用域重复 CSS 选择器（手写 `src/` 净减约 1,600 行，无功能变更）。
- **SSH 远端追踪模块拆分与跨日测试加固**：将 `src/remote-ssh-config.js` 与 `src/remote-ssh-sync.js` 中的 manifest 校验、路径冲突消歧与 POSIX 增量线协议拆分至 `src/remote-ssh-manifest.js`、`src/remote-ssh-wire.js`（同步 `docs/specs/architecture-and-boundaries.md` 与 `test/remote-ssh-tracking.test.mjs`）；修复 `test/windows-compat.test.mjs` 日期硬编码导致的跨日误报。

## 1.20.5

- **扫描失效可见性、强制重扫日期保留与 SQLite 缓存一致性**：`src/readers.js` 新增 `_inFlightInvalidatedDays` 与 `hasPendingInvalidatedDays()`，避免扫描等待期间卸载插件时提前落盘裁剪缓存，异常或提前卸载时自动回滚至 `_invalidatedDays`；`collectRemoteHostDays` 在强制全量扫描清空 `files` 前按主机保留远端日期键，仅对实际触发源重置的主机清理过期历史日（`src/scan-worker.js` 采用无原型 `Object.create(null)` 累加器避免 `constructor` 等合法主机 ID 冲突）；`src/scan-coordinator.js` 在 Worker 并发切源过滤后跳过 30 秒节流并清空 `_sqliteCacheKey`，立即强制全量 `reset: true` 重写 SQLite 缓存。
- **SSH 远端追踪边界与设置页加固**：`src/remote-ssh-config.js` 支持两阶段迁移旧版回退到 `suggestRemoteHostId(host)` 的主机 ID（新配置保持严格校验，路径穿越 ID 保持跳过）；512 字符路径大小写冲突消歧时按同层余量安全截断 stem 且严格保留扩展名（无法同时容纳后缀与扩展名时返回未解冲突，避免剥离 `.jsonl` 漏扫）；`inspectDirPresence` 区分目录不存在、空目录与 `EACCES`/`EPERM` 不可读状态，不可读时拒绝当作空目录并上报 `verifyError`；`resolveRemoteHostSyncOutcome` 在单 Agent 同步（`onlyAgent`）时保留范围外已启用 Agent 的失败状态与 `manifest.rejected` 诊断；`src/remote-ssh-sync.js` 按实测帧头、正文、分隔换行、错误帧（`emit_err`）与 5 字节 `DONE`/`MORE` 终止符计入批次预算；`src/settings/remote-hosts.js` 弹窗重名校验改为比较规范化 ID（忽略大小写差异）。

## 1.20.4

- **SSH 远端追踪协议与缓存安全加固（`REMOTE_MANIFEST_VERSION = 2`、`REMOTE_SSH_PROTOCOL_VERSION = 2`）**：OpenCode / Hermes 远端 SQLite 快照改为严格只读模式（`sqlite3 -readonly` / `python3` `mode=ro` URI）并显式上报超限与压缩失败；`ControlPath` 绑定主机 ID 与 Host 地址并按 UTF-8 字节长度校验 `%C` 上限与安全目录回退；新增 POSIX 分批预算（`48 MiB` / 最多 `8` 批）、远端/本地游标分离、`gunzipSync` `128 MiB` 解压上限、`manifest.rejected` 指数退避续传与队列公平调度；补齐旧版保留名/尾点主机 ID 自动迁移与缓存搬迁、未签名或非空无 manifest 镜像校验、大小写不敏感与 APFS NFD 路径冲突消歧、并发切源防护、`partial` 部分失败状态展示（同步三语文案）及切源清缓存失败阻断保护。
- **扫描、用量缓存与 Worker 协调一致性修复**：`src/readers.js` 新增 zstd 标准/可跳过帧 magic 校验、格式切换或截断重解析前扣减已累计消息用量防重复计费、异步读取/让出后失效守卫，以及按来源精细清理孤立标题；`src/adapters/generic-jsonl-sessions.js` 区分文件名回退 ID 与显式流 `sid`，防止 `tool`/`end` 事件劫持会话；`src/usage-cache.js` 全路径加载时清理非法旧 `remoteHost` 记录并在 `src/main.js` 延迟落盘直至首次合并；`src/usage-store.js` 修复导入日保护判定（改为检查 `day.imported`）并按 `pruneDays` 清理已失效历史日；`src/scan-coordinator.js` 与 `src/scan-worker.js` 过滤扫描中途切源主机的过期增量与状态。
- **跨平台兼容、Markdown 解析与回归测试**：`src/platform.js` 导出 `isWinReservedFilename` 并加固含扩展名（如 `CON.txt`、`aux.tar.gz`）及 `COM`/`LPT` 上标数字（`¹`/`²`/`³`）保留名防护；`src/outline.js` 改为单趟同步追踪代码围栏与 `<!-- -->` / `%% %%` 注释；`src/note-delegation.js` 兼容 `CRLF` 换行；`src/session-groups.js` 为远端独立会话分组附加主机后缀；同步 `docs/specs/architecture-and-boundaries.md`、`scripts/lint-arch.mjs` 版本常量校验及 4 套回归单测（`test/remote-ssh-tracking.test.mjs`、`test/custom-tracking-agents.test.mjs`、`test/windows-compat.test.mjs`、`test/architecture-refactor.test.mjs`）。

## 1.20.3

- **三语功能示例笔记图片统一 WebP 压缩与 jsDelivr CDN 加速（`src/welcome-demo.js`）**：将中/繁/英三语功能示例中的 10 张配图（每语种 8 处引用）从 `raw.githubusercontent.com` 迁移至 `https://cdn.jsdelivr.net/gh/MatsuriMW/images@main/agent-deck-guide/*.webp`（超 `1600px` 等比缩放、`cwebp -q 84 -alpha_q 90 -m 6 -sharp_yuv` 压缩，总大小 `3710 KB → 860 KB`，单张 `≤ 171.5 KB`），改善无代理环境下的加载速度；仓库 `assets/` 原图保持不动，并在 `scripts/lint-arch.mjs` 新增 `LEGACY_SHOWCASE_ASSETS` 兼容旧版（`<= 1.20.2`）已生成示例笔记，同步更新 `test/showcase-flows.test.mjs` 与 `test/lint-rules.test.mjs`。

## 1.20.2

- **Windows 全栈路径 / CRLF / BOM / 编码 / SQLite 与子进程兼容加固（`USAGE_CACHE_VERSION = 38`、CLI v22、MCP v21）**：在 L0 `src/platform.js` 统一收口 `stripBom` / `detectEol` / `normalizeEol` / `splitLines` / `restoreEol` / `transformPreservingEol` / `unquoteWinPath` / `splitEnvPath` / `normalizeFsPath` / `toWinNativePath` / `stripControlChars` / `sanitizeWinPathSegment` 并由上层模块复用；修复 Windows CRLF 笔记往返、`C:` 大小写与保留文件名（`CON`/`PRN`/`AUX`/`NUL`/`COM*`/`LPT*`）、`file://` 与 `\\?\` 长路径前缀、归档哈希一致性、`sqlite3.exe` 发现与 BOM 处理、`runAgy` 短 prompt `.cmd` 包装器误切 `stream-json`、PowerShell/TeleAgent BOM 与回退及 Windows OpenSSH 提示文案。
- **Windows 魔改客户端（自定义追踪源 / 自定义 ACP）检测与追踪加固**：`resolveCustomTrackingPath` 与 `normalizeCustomAcpEntry` 支持去除资源管理器「复制文件地址」双引号、展开 `%APPDATA%`/`%LOCALAPPDATA%`/`%USERPROFILE%` 与归一化 `file://`/`\\?\` 路径；`discoverCustomTrackingCandidates` 与 SQLite/JSONL 扫描忽略大小写跳过 `EBWebView` / `Cache_Data` / `GraphiteDawnCache` / `cache` / Windows 遗留目录 junction，并安全支持 NTFS junction（`mklink /J`）且防循环递归；`isOpenCodeSqliteDb` 放宽 Windows `sqlite3.exe` 回退超时（`1500ms`），`readHeadLines` 默认嗅探窗扩至 `64KB`；修复 `buildGenericJsonlConversation` 首行 UTF-8 BOM 丢轮次、`ensureFile` 大写 `.JSONL` 未剥离、`readConversation` 误截断 `C#` 含 `#` 目录、`record.js` 候选去重大小写/斜杠敏感、`modals.js` 目录选择器未展开路径及接入 Prompt 硬编码 POSIX 路径。
- **模块拆分、功能示例目录与测试体系统一**：抽离 `src/remote-ssh-config.js` 与 `src/adapters/transcript-usage-core.js`；三语功能示例笔记（`src/welcome-demo.js`）新增自动生成可折叠目录 Callout；将独立测试统一迁入 `node:test` 批次，修复 Windows CI 符号链接与 `.cmd` 断言，并新增 `test/windows-compat.test.mjs` 与 `test/custom-tracking-agents.test.mjs` Windows 回归覆盖（共 141 套测试）。

## 1.20.1

- **自动暂停会话续聊实时恢复 `DOING`**：修复 `JournalSync.autoKeywords`（`src/sync.js`）未放行 `autoPaused` 标记的 `PAUSED` 条目，导致所有 Agent 客户端在空闲超时被 `AutoLog` 自动暂停后，用户回来续聊时日记状态无法在 8 秒实时同步周期内翻回 `DOING`（需干等下一次 20 分钟 `AutoLog` 定时）的问题；恢复时同步清理 `autoPaused` / `autoKw` / `parkedAt` 并标脏持久化，同时继续保护空闲 `wait` 状态与手动暂停条目，并补充回归单测（`test/autolog.test.mjs`）。
- **三语功能示例笔记升级**：更新中/繁/英三语功能示例笔记（`src/welcome-demo.js`），新增任务优先级（`[#A]`/`[#B]`/`[#C]`）、小写关键词、行内进度、待派发队列与 3 条可解析定时任务实操区块，将项目工作台章节移至第 7 节并精简第 1 节展示结构，同步补充 `test/showcase-flows.test.mjs` 回归断言。

## 1.20.0

- **SSH 远端服务器只读追踪（`USAGE_CACHE_VERSION = 37`）**：支持复用本机 `~/.ssh/config` 与 `ssh-agent` 免密增量同步远端 **8 个 CLI**（Claude Code、Codex、OpenCode、Antigravity、Gemini CLI、Hermes Agent、Kimi CLI、DeepSeek Harness），OpenCode / Hermes 采用远端 `sqlite3 .backup` WAL 安全快照；缓存落盘至 `~/.agent-deck/remote-cache/<hostId>/`，支持离线指数退避与删主机即清缓存；侧栏（现在 / 最近）与协作回顾 Dashboard 新增「按主机筛选」，自动日志与项目分组采用 `<主机名>:<项目名>` 与本机隔离，对话弹窗展示主机徽章并保持只读边界。
- **Antigravity 对话弹窗回放与归档修复**：在 `src/drivers/antigravity.js` 补齐 `parseAntigravityConversation` 并接入 `conversation.fromSource`，修复本机与远端 Antigravity IDE / `agy` CLI 会话（`transcript.jsonl`）打开对话弹窗为空及无法归档正文的存量问题；同步修复远端镜像路径 `/antigravity/cli/brain/` 的应用分类识别。
- **UI 修复、实机验证与文档同步**：修复 `.ad-seg.ad-seg--many` 在弹窗（`.ad-modal`）内缺少自动换行与 `.is-on` 对比度样式导致第 8 项按钮裁切的问题；在 OrbStack Ubuntu 虚拟机 + Obsidian `demo-vault` 完成 8 个远端 CLI 的连通探测、增量追加、WAL 同步、弹窗回放与删主机清缓存实机回归，并同步双语 README、双语 Wiki、三语功能示例笔记及全套单测。

## 1.19.1

- **自定义追踪源全链路加固（`USAGE_CACHE_VERSION = 36`）**：为自定义追踪与自定义 ACP 注册补充默认 `glyph: "•"` 及菜单栏编码回退，修复 macOS `AgentDeckMenuBar` `JSONDecoder` 缺字段崩溃；增删改自定义追踪源改为强制全量重扫 `scanNow(true)`，避免跳过早先日志或缓存残留；`openSession` 改走插件内只读 `ConversationModal` 回放并隐藏无效「在客户端打开」按钮；支持后建日志目录在定时刷新时自动补挂监听、OpenCode SQLite 校验 3 张核心表齐全，以及设置页诊断卡片 8 层深度 / 前 20 行嗅探与 `50+` 截断显示。
- **Pi / OpenClaw 嵌套格式与更多魔改日志形态兼容**：`generic-jsonl` 新增 **Pi Agent 嵌套 `message` JSONL**（覆盖 Pi、Multica、AutoClaw / OpenClaw、Hanako 等）与**首行会话头 JSONL**（如 DeepSeek CLI / Gemini CLI 分支）解析，自动过滤 `agent-deck-autolog` 归档噪声与 `chatcut` 内置目录；放宽扫描发现配额（家目录点目录 `60 → 300`，各应用数据根目录独立 `400` 防挤占 `~/.config` / `~/.local/share`）；支持 8 层嵌套目录、同级存在 `.claude/projects/` 时跳过影子 `audit.jsonl`、单文件多 `sid` 状态/轮次/回放隔离与 `.jsonl.zst` / `.jsonl.zstd` 压缩日志。
- **回归测试与文档同步**：新增自定义追踪源回归单测与 `E2E Flow 8` 全链路测试，修复 `test/t3code-muse-sessions.test.mjs` 固定日期越过默认 14 天窗口的问题；同步更新双语 README、双语 Wiki 与三语功能示例笔记（含补齐 `1.19.0` 的 22 家 Agent / ChatCut / 周月工作日志与项目双链说明）。

## 1.19.0

- **ChatCut 桌面版只读追踪（第 22 家内置 Agent）**：读取 ChatCut 明文项目会话（`project-locations.json`、`projects/*/project.chatcutproject/chats/*`，兼容新旧两代消息格式与 `pending-replies/` 状态）及隔离目录 `acp-agents/provider-config/` 下的真实模型与 token 用量（`USAGE_CACHE_VERSION = 35`、`HARNESS_DETECTION_VERSION = 6`），绝不访问凭证库；同步修复 `usage-adapters.js` `primaryScope` 在下划线日期格式下的增量跳过缓存失效问题。
- **工作日志支持「日志 / 周报 / 月报」**：在「更多 → 工作日志」弹窗内切换生成日志、周报或月报，统一保存到 `Agent Deck/工作日志/`，按当前日记命名格式生成对应文件名与预览，并按周期使用对应中英整理提示词。
- **自动记录项目前缀加双链（`[[项目]] -> 任务名`）**：在「设置 → 记录 → 记录规则细则」与「更多 → 自动记录项目加双链」新增 `recordRules.projectWikiLink` 开关，并支持按当前日记、最近 7/30 篇、全部或自选往期日记一键补齐项目双链；兼容 `🤖` 前置时段旧格式，跳过非法链接字符及私密/排除笔记。
- **侧栏面板 UI 优化**：统一顶部日记操作栏（`.ad-journal-acts`）与上下模块的 `12px` 垂直间距；14 天统计图图例（`.ad-legend`）同步隐藏已移出 Agents 面板或禁用的 Agent，同时完整保留柱体已记录用时数据。

## 1.18.1

- **工作日志改为连贯短文**。「更多 → 工作日志」生成的不再是带隐藏标记的条目行，而是一篇按时序组织的短文，按当天记录多少分成 1–4 段；正文不含任何 `<!-- ad-worklog:… -->`。`## 手写补充` 之后的内容原样保留，其余每次整篇重写。
- **日期绑定与往期补写**。默认生成「当前打开的那一天日记」的工作日志，没有打开日记就用今天；弹窗里可改日期补写往期，未来日期会被拒绝。
- **提示词统一与可配置**。六家 CLI 与 API 分支共用同一段 system 前缀与整理指令；设置页「记录 → 工作日志」可整段替换提示词，留空使用内置版本。内置指令跟随界面语言，英文界面不再输出中文摘要。
- **多轮结论全部纳入**。一条任务聊过很多轮时，按轮次把该任务的结论全部交给模型，不再只取最后一轮。
- **工作日志按钮可见性修复**。弹窗的「生成或更新」按钮此前是白字透明底（`--ad-agent` 未设置时背景失效），在白色弹窗里不可见；改为回落到强调色。

## 1.18.0

- **手动工作日志**。在日记操作区新增「更多 → 工作日志」。选定 Agent 后手动生成当日 Markdown 日报，沿用原始时间和状态，再次生成时增量更新并保留手写内容。摘要材料和生成条目均去除 `^id` 块号。
- **日记任务定时派发**。支持 `- TODO 09:00 @codex 核对数据`，也支持优先级与缩进任务正文。Obsidian 在预约分钟内派发并把结果写回原任务。错过后标记为待手动处理。
- **Obsidian Tasks 兼容**。读取 Tasks 配置里的自定义状态，可在已有任务下添加会话日志并手动完成，保留日期、重复规则和用户块号。

## 1.17.0

- **微内核与全量 21 家垂直驱动**：新增 `src/kernel/`（`TypedEventBus` + 5 个 Bounded Context 与 `bindContextFacade`），消除 `src/main.js` 手工转发壳（`630` → `334` 行），跨文件 `plugin.<prop>` 从 281 降至 `< 20`，DAG 深度由 25 降至 17；全量 21 家内置 Agent 迁入 `src/drivers/` 并接入 `test/driver-contract.test.mjs` 统一契约测试。
- **本地 SQLite 状态库与 Worker 离主线程扫描**：引入 `~/.agent-deck/state.sqlite`（`src/local-state-db.js`，`LOCAL_STATE_DB_VERSION = 1`）承接 `jobs` / `autoLogState` / `autoLogSeen` / `workbenchWaves` / `lastScan` 与增量扫描缓存，Vault `data.json` 仅保留配置；新增 `src/scan-worker.js` 离线扫描与 `FTS_SCHEMA_VERSION = 4` 统一索引，同步压缩构建内嵌资源体积（`main.js` ~2.9MB）。
- **键值 DOM 协调与原生菜单栏 Socket IPC**：`src/ui-reactive.js` 替换 `dashboard.js` 与 `workbench-modal.js` 全量重绘以保护拖拽与 IME 输入；macOS 菜单栏拆分为 `src/menubar/*.swift`（`scripts/sync-menubar-swift.mjs` 自动合成）并切换 `src/menubar-ipc.js` Unix Domain Socket NDJSON IPC（`p95 < 15ms`）。
- **AI 上下文质量与反饱和对抗评测**：落地 L0/L1/L2 `matchVerbatimQuote()` 与 `verifyMemoryCitations()` 逐字引文核验（零迁移兼容旧版 `原文：` 与原生 `[^id]` 脚注，CLI v21 / MCP v20）；补齐 `verified[]` 四维正交字段与 `machine-confirmed` 可信度分级；[`scripts/eval-context.mjs`](scripts/eval-context.mjs) 扩至 5,000 篇对抗语料 `p95 < 30ms` 门禁及 `evidence`、`orthogonal` 双重反饱和校验（总计 136 套测试全通）。

## 1.16.0

- **自定义追踪源（Custom Tracking Sources）**: 设置页「记录 → 来源与扫描」新增自定义追踪源，支持一键 **「扫描发现」** 自动识别本机家目录隐藏目录、系统应用数据目录及 `~/.agent-deck/custom-events/` 中的 **Claude JSONL / OpenCode·千问办公 SQLite / WorkBuddy JSONL / Codex JSONL / 通用 JSONL 事件流** 五类格式（自动跳过加密库与内置目录）；支持选目录自动嗅探格式与 **「复制接入 Prompt 给 AI」**（兼容极简 JSONL 与 Hook stdin JSON 透传），并在卡片实时展示文件/会话诊断状态（`USAGE_CACHE_VERSION = 34`）。
- **Windows GUI 子进程 `PATH` 丢失修复**: 修复 Windows GUI 启动的 Obsidian 中 `process.env` 键名为 `Path` 时，`cleanEnv()` 与 `llm.js` 的 `buildEnv()`/`resolveBin()` 展开对象后写入残缺 `PATH` 覆盖原 `Path`、导致子进程找不到 `powershell` 等系统命令的问题；改为 `win32` 大小写无关读取并清理重复 `path` 键后再写回 `PATH`（[#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21)）。
- **双语文档与回归测试**: 同步更新中英文 `README` 与 `docs/wiki/`（新增企业魔改/自研客户端接入指南）；新增 [`test/custom-tracking-agents.test.mjs`](test/custom-tracking-agents.test.mjs) 与 Windows `Path`/`PATH` 变体回归单测（总计 130 套测试）。

## 1.15.2

- **数据结构与持久化层解耦**: 抽离 Dream 解析/存储（`dream-parser.js` / `dream-store.js`）、会话分组与看板/波次模型（`session-groups.js` / `fractal-board-model.js` / `workbench-wave-model.js`）、MCP 客户端编解码与握手（`context-core/mcp-formats.js` / `mcp-handshake.js`）、Hook/SQLite 适配器公共层与 MiniMax/T3 Code/Aux 会话解析（`adapters/hook-session-core.js` / `sqlite-session-helpers.js` / `minimax-sessions.js` / `t3code-sessions.js` / `aux-session-meta.js`）及日记正文/树形核心（`journal-core.js` / `journal-text.js` / `journal-tree.js`）。
- **业务逻辑层拆分**: 抽离 Dream 维护流水线、工作区命令、暂存队列控制器、委派载荷与写回、ACP 执行器、Agent 可执行文件解析、会话启动器与导出样式模块（`dream-maintenance.js` / `workspace-commands.js` / `staged-queue-controller.js` / `delegation-payload.js` / `delegation-writeback.js` / `acp-runner.js` / `agent-binaries.js` / `session-launcher.js` / `task-export-style.js`）。
- **UI 组件与样式模块化**: 抽离基础 UI 原语、项目目录选择器、委派弹窗、分形看板 DOM、记忆图谱画布/抽屉、侧栏图表/弹窗、编辑器拖拽桥与设置页控件（`ui-primitives.js` / `project-folder-picker.js` / `delegate-modals.js` / `fractal-board-dom.js` / `memory-graph-renderer.js` / `memory-graph-drawer.js` / `view-charts.js` / `view-modals.js` / `editor-drag-bridge.js` / `settings/controls.js`）；清理设置页 `.parentElement` DOM 搬迁补丁；拆分 4 份独立视图 CSS 并合并 `settings-dream.css` 进 `.ad-settings` 作用域；收敛 `scripts/lint-arch.mjs` 超长文件白名单至仅剩 4 个底座/本地化入口。
- **全链路 E2E 回归测试**: 新增 [`test/e2e-refactor-flows.test.mjs`](test/e2e-refactor-flows.test.mjs)（7 条端到端业务流，总计 129 套测试），覆盖构建产物加载、CLI/MCP 协议、Dream 维护、委派队列与日记写回、SQLite/Hook 适配器、分形看板/拖拽/波次以及图表/图谱/6 弹窗/5 设置页。

## 1.15.1

- **Windows CLI `hook` 管道非阻塞修复**: 传入 `--cwd` / `--session` / `--prompt` 参数时跳过同步读取 `stdin`，并解除测试调度器对子进程 `stdin` 管道的继承，修复 Windows 下管道未关闭导致的阻塞问题（CLI v20）。
- **午夜 `valid_from` 本地日历零点修复**: 修复 `isMemoryCurrent()` 将 `YYYY-MM-DD` 的 `valid_from` 按 UTC 零点解析的问题，改为本地日历零点判定，避免 UTC+ 时区 `00:00–08:00` 新建偏好记忆短暂不生效（MCP v19）。
- **双语 Wiki 更新**: 同步更新中英文 Wiki，补全项目术语表、记忆图谱、精准召回与技能卡预览说明。

## 1.15.0

- **项目术语表与快捷更正审批**: 新增一项目一文件术语表（`Projects/<项目名>/术语表.md` 或项目主页 `glossary` 指定路径），支持工作台直接更正术语并记录更正日志；待审提案、替代与合并审批绑定来源版本，撤回新版保留旧定义退役状态，`memory_glossary` / CLI `glossary` 支持按项目查询与变更历史回溯。
- **委派技能卡预览与本机路径传递**: 任务或派发草稿引用 `[[技能/...]]` 时可在发送确认页展开预览（每次最多 4 张），支持读取本机文件的 Agent 同时获得可用 `SKILL.md` 路径，切换终端或桌面交接保留编辑草稿。
- **记忆双链图谱项目聚焦与关系语义**: 工作台默认打开当前项目有效且已确认记忆，单条记忆支持一跳邻域视角，按需展开待审、历史版本与来源块；区分补充（`extends`）、替代（`supersedes`）、冲突（`conflicts_with`）与来源边；显式记忆双链委派改为限长正文并省略原始 YAML 与冗余绝对路径。
- **按项目与领域记忆视图及精准召回**: 新建 `记忆.base` 提供按项目和领域分组视图并无损保留已有 Base 自定义列/筛选；Dream 继承来源项目与领域并在归属不明时强制审阅确认；GMCP/CLI 支持 `domain` 筛选；移除项目名回声泛滥与同项目单泛词免检门槛，支持 `description`/`tags` 口语触发词与弱相关尾巴自动剪枝，并过滤英文高频虚词及规则单复数别名；同步隔离 `private: true` 概念目录、GMCP 单条/图谱/画像边界及 DeepSeek Hook 会话状态（CLI v19 / MCP v18）。

## 1.14.0

- **开源协议切换为 AGPL-3.0-only**: 将仓库协议由 Apache-2.0 切换为 GNU Affero General Public License v3.0（`AGPL-3.0-only`），更新 `LICENSE`、`NOTICE`（保留早期 Apache-2.0 社区贡献与 MIT 第三方组件署名）、包元数据、构建产物头、设置页「关于」文案、双语 README 与横幅 SVG。
- **去 AI 味视觉/样式门禁**: 新增 `scripts/lint-design.mjs`（并入 `npm run lint:arch`）与 `test/design-lint.test.mjs`，配套 `.swiftlint.yml` 自定义规则守卫 CSS、JS 内联样式与 macOS 菜单栏视觉规范。
- **遗留兼容与归档文档清理**: 移除已退役的 `journalAutoCreate` 兼容回退分支并同步测试；清理过期快照目录 `docs/archive/` 并更新文档索引与 Spec 引用。

## 1.13.55

- **todo4AI 待派发队列与快速记录**: 支持将 `todo4AI` / `todo4ai` 记为「待派发（todo4AI）」排队条目，并在编辑区自动大写格式化、显示 TODO + 机器人双图标；右侧栏「现在」上方新增全宽低饱和度黑白色「快速记录 / 添加待派发任务」入口（纸飞机图标），并将「快速记录到今日日记」置顶为 `Agent Deck` 首条命令；支持多条待派发批量选择与 WIP 并发护栏弹窗、同一任务多辅助并发分组、以及项目工作台派发流程。所有交互文案去除晦涩比喻，改为大众直观表达。
- **跨天续聊跳转与设置页体验**: 改造跨天续聊引用 pill 胶囊视觉样式，修复 `6` 位永久块锚跳转，点击即可直达对应历史日记位置；设置页将「版本与支持」置顶并支持多语言 Wiki 更新与「查看 Wiki 文档」快捷入口。
- **全插件光学对齐与样式分层**: 抽取统一低饱和度胶囊层 `src/styles/base/pills.css`，将样式底座拆分为 `buttons` / `forms` / `pills` / `surfaces` / `icons`；全面重做右侧栏「最近的会话」紧凑工具栏与「现在」分段控件，修复委派弹窗、设置页及辅助视图的按钮、下拉框与复选框光学对齐及横向溢出。
- **目录与模块结构整理**: 整理适配器与设置页子模块至 `src/adapters/` 与 `src/settings/`，归档文档至 `docs/{specs,roadmaps,archive,wiki}`，保持 0 循环依赖与完整架构检查通过。

## 1.13.54

- 跨天续聊的会话保留原起始日条目并合并时段，同时在当天日记 AI 区幂等补写一行轻量引用 `- 📎 今天 <时段?>续聊：[[<起始日>#^<blockId>]]（<Agent> · 第 … 轮）`，支持原地刷新、无块号条目回退、手改保护、Dreaming/降噪隔离与螺旋日程 2.7.8 解析兼容；同时修复跨天历史 `skip` 记录在 `runOnce()` 中未跳过的边界。（[#14](https://github.com/MatsuriMW/obsidian-agent-deck/issues/14)）

## 1.13.53

- 修复启动阶段未恢复 `jobs` 前写盘覆盖委派作业的风险，统一归档/重开状态机并修复 `applySharedJournalPolicy` 空引用。
- 修复 `spiralUsageSnapshot()` 在 `dayCutoff > 0` 时的日界坐标偏移，抽离 `src/spiral-compat.js` 伴生适配层与统一 `effectiveDayCutoff`。
- 退役 `models.defaultByAgent` / `effortByAgent` 与 `journalAutoCreate` 双写（保留一次性兼容迁移），去重 `healJournalLayout`、`refreshAgentWatchers`、`loadNodeSqlite`、`inCode` 等共享逻辑，并精简合并 3 套重叠测试（127 → 124 套，零覆盖损失）。

## 1.13.52

- 清理图标尺寸、设置页跳转高亮和图谱空心图例的 `!important`，保留原有显示效果。
- 将记忆看板、Dreaming 设置、派发记忆预览和记忆弹窗的样式迁入各自模块。
- 架构 lint 检查样式入口只包含导入和注释。项目规则与 Spec 补充修复归属和临时兼容约定。

## 1.13.51

- 修复待审记忆出现在派发草稿和记忆索引的问题。插件重载后刷新已有索引。
- 修复任务同时绑定自动记录和显式会话时提前归档的问题。全部关联会话归档后才标为完成。缺少实际活动时段时省略耗时。
- 公开安装的三个发布文件包含记忆 CLI 和 MCP。插件启用时补齐脚本，切换 MCP 工具范围后可立即检查握手，设置页刷新会保留结果。
- 修复 Claude 会话中断、归档或删掉日志后持续显示「在跑」的问题。最近的会话超过 20 分钟无活动时显示「安静」。[#13](https://github.com/MatsuriMW/obsidian-agent-deck/issues/13)
- 和螺旋日程 2.7.5 联动。手动整理和自动归类按同一规则将凌晨睡眠整块移到同篇日记同组固定事件之前。
- 加强 lint 的跨平台路径、宿主 API 和版本一致性检查，并同步 Spec 与安装说明。

## 1.13.50

- **移除冗余 TypeScript 开发依赖与类型检查配置（[`package.json`](package.json)、[`package-lock.json`](package-lock.json)）**：纯 JS 仓库移除未实际注解类型的 `typescript`、`@types/node` 及 `jsconfig.json`/`config/typecheck.json`，消除 Obsidian 社区插件审核的 `@typescript-eslint/no-unsafe-*` 误报并精简锁文件。
- **弹出窗口定时器兼容修复（[`src/runtime-guard.js`](src/runtime-guard.js)、[`test/architecture-refactor.test.mjs`](test/architecture-refactor.test.mjs)）**：移除 `ManagedTimers` 与 `bindConnectedInterval` 的 `globalThis` 默认值，优先使用 `el.ownerDocument.defaultView` 与 `window` 回退以兼容 Obsidian 弹出窗口（popout window）。

## 1.13.49

- **客户端归档 30 秒内即时翻 `DONE`（[`src/sync.js`](src/sync.js)、[`test/autolog.test.mjs`](test/autolog.test.mjs)）**
  - `JournalSync.autoKeywords()` 检测并入同一任务或同一会话已归档的 `🤖` 自动追踪条目时，在 `DOING` / `PAUSED` / `TOREVIEW` 状态下即时翻转为 `DONE` 并补写 `⏱` 耗时，同时遵守多会话共存保护与人工状态锁定（`manualTaskStates`）。
- **Live Preview 日记分区 `:end` 溢出自动自愈与后台提醒（[`src/journal-layout.js`](src/journal-layout.js)、[`src/autolog.js`](src/autolog.js)、[`test/journal-layout.test.mjs`](test/journal-layout.test.mjs)、[`test/autolog.test.mjs`](test/autolog.test.mjs)）**
  - `repairJournalLayout()` 无损回收紧跟在 `section:<key>:end` 之后的手动行到对应分区结束标记前；`placeBlock()` 遇到 `JOURNAL_LAYOUT_INCOMPLETE` 时自动自愈并按日去重提示无法自动修复的异常。
- **Dream 长期记忆硬锚点 `^mem-*` 折叠为微徽标（[`src/record-icons.js`](src/record-icons.js)、[`src/styles/views/record-views.css`](src/styles/views/record-views.css)、[`test/record-icons.test.mjs`](test/record-icons.test.mjs)）**
  - 编辑器将行尾 `^mem-*` 块引用锚点渲染为轻量微徽标，兼顾跳转锚点能力与正文阅读整洁度。

## 1.13.48

- **任务状态右键菜单分组与配色优化（[`src/task-status.js`](src/task-status.js)、[`src/styles/views/keyword.css`](src/styles/views/keyword.css)、[`test/task-status.test.mjs`](test/task-status.test.mjs)）**：改用非原生 `.ad-status-menu` 分组展示常用任务状态与 `data-ad-kw` 语义配色，并将全部 AI 状态收拢至「AI 状态」子菜单。
- **Antigravity 与 Cursor 父子归档边界修复（[`src/agent-ingestors.js`](src/agent-ingestors.js)、[`src/usage-adapters.js`](src/usage-adapters.js)、[`src/usage-cache.js`](src/usage-cache.js)，`USAGE_CACHE_VERSION = 30`）**：`ingestAntigravityLine` 在 `stale` 过滤前先解析 `step_index === 0` `SYSTEM_MESSAGE` 的 `parentSid` 关系；`readCursorMeta` 将 `cursorParents` 父会话纳入 `readCursorDbMeta` 查询集，修复父会话归档状态漏检。
- **Dreaming 长期记忆默认关闭每天自动整理校验与回归锁（[`src/constants.js`](src/constants.js)、[`src/settings-dream.js`](src/settings-dream.js)、[`test/dream.test.mjs`](test/dream.test.mjs)）**：确认并测试锁定 `DEFAULTS.dream.enabled === false`（`DEFAULTS.dream.share.enabled === false`），默认不触发每日后台自动整理，仍支持按需手动触发。
- **跨端宿主契约加固、静态分析门禁与 `assets/` 仓库瘦身（[`src/host-bridge.js`](src/host-bridge.js)、[`src/client-bridge.js`](src/client-bridge.js)、[`eslint.config.mjs`](eslint.config.mjs)、[`scripts/lint-arch.mjs`](scripts/lint-arch.mjs)、[`scripts/check-staged-assets.mjs`](scripts/check-staged-assets.mjs)、[`lefthook.yml`](lefthook.yml)、[`test/lint-rules.test.mjs`](test/lint-rules.test.mjs)、[`test/protocol-golden.test.mjs`](test/protocol-golden.test.mjs)）**：收口 6 处跨 realm `instanceof MarkdownView`、统一 `writeClipboard` / `getElectronModule`、替换 2 处 `innerHTML` 为安全 SVG DOM 构造、补齐 `windowsHide: true` 与零警告 ESLint 规则；清理 `assets/` 25 个无用旧素材并建立 `pre-commit` 与架构门禁防止孤岛/视频/超大二进制资产反复提交膨胀仓库。

## 1.13.47

- **统一记录追踪层父子归档传递（[`src/readers.js`](src/readers.js)、[`src/autolog.js`](src/autolog.js)、[`src/sync.js`](src/sync.js)、[`src/scan-coordinator.js`](src/scan-coordinator.js)）**：
  - `AgentUsage` 新增 `parentSidOf(sid)`、`_isDirectlyArchived(sid)` 与 `archivedSids()`，`isArchived(sid)` 沿 `meta.parentSid` / `deskBySid.parentSid` / `cursorParents` 父链最多 8 跳带环保护向上继承归档状态（不修改子会话自身的 `meta.archived` 或 `usage.archived`，母会话取消归档时子会话立即解除归档）。
  - `AutoLog.archived()`、`AutoLog.runOnce()` / `processDay()`（通过 `hasOpenRecordToArchive()` 允许已有未完成子代理条目随母会话归档收口 `DONE`，同时继续禁止为未建项子代理新建独立条目）、`JournalSync.archived()` / `subsInto()`（`kidState` 在 `parentArchived` 时同步将 Claude `subs` 子块收口为 `DONE`）、`organizeJournal` 与 `suggestedStatus` 统一收口到同一父子归档继承层。
- **Antigravity 子代理父子识别与自动 `DONE`（[`src/agent-ingestors.js`](src/agent-ingestors.js)、[`src/usage-cache.js`](src/usage-cache.js)，`USAGE_CACHE_VERSION = 29`）**：
  - `ingestAntigravityLine` 解析子会话（`invoke_subagent` / `swarm`）`step_index === 0`（或首次 `USER_INPUT` 前）`SYSTEM_MESSAGE` 中的 `[Message] ... sender=<parentSid>` 建立 `parentSid` / `isSubagent` 关联，并在 `PLANNER_RESPONSE` `DONE` 时收口为 `done`（父会话后续收到子代理回信的 `SYSTEM_MESSAGE` 不误标），解决 Antigravity 子代理因缺少独立 `.pbtxt` 而不随主代理归档自动 `DONE` 的问题。

## 1.13.46

- **Antigravity 归档状态与原生标题接入（[`src/usage-adapters.js`](src/usage-adapters.js)、[`src/readers.js`](src/readers.js)、[`src/scan-coordinator.js`](src/scan-coordinator.js)、[`src/usage-cache.js`](src/usage-cache.js)，`USAGE_CACHE_VERSION = 28`）**：
  - 新增顶层 pbtxt 解析器 `parseAntigravityAnnotation` 与增量读取器 `readAntigravityAnnotations`，同步 `~/.gemini/antigravity/annotations/*.pbtxt` 与 `~/.gemini/antigravity-cli/annotations/*.pbtxt` 中的 `archived` 与 `title`，使 Antigravity 已归档会话自动翻为 `DONE`、受「归档的会话不再列出」控制、取消归档自动重开，并将原生标题纳入统一 `clientTitles` 层；冷启动 `noteMeta` 与单 Agent 局部重扫同步归档标记。
- **跨 Agent 归档与占位标题适配器补全（[`src/desktop-sessions.js`](src/desktop-sessions.js)、[`src/usage-adapters.js`](src/usage-adapters.js)、[`src/session-paths.js`](src/session-paths.js)、[`src/cursor-sessions.js`](src/cursor-sessions.js)）**：
  - 桌面 SQLite 入口 `readDesktopDatabases` 向 `desktopSessions` 传入已追踪 `trackedSids`，各适配器补全 `archived_at` / `time_archived` / `rec.archivedAt` / `rec.updatedAt` 过滤与 `usage.dirty` 标记，修复 Orca、Hermes、OpenCode、QwenWork、TeleAgent、T3 Code、Qoder、Cindy、MiniMax 在 30 秒增量轮询中漏检归档、取消归档与改名的问题。
  - `readClaudeDesktop` 移除 `local_*.json` 的 14 天截断（保留 `(path, mtimeMs)` 缓存），避免默认 14 天配置下较老 Claude Desktop 会话丢失归档状态与自定义标题。
  - `isPlaceholderClientTitle` 新增带 ISO 时间戳占位标题过滤（如 `New session - 2026-11-18T...`），修复 QwenWork / OpenCode 默认占位标题误占 `clientTitle` 的问题。
  - Cursor `readCursorDbMeta` 将 `composerData` 缺省 `isArchived` 视作未归档以支持取消归档清标，并补充 `workspaceStorage/*/state.vscdb`（`allComposers`）回退读取。

## 1.13.45

- **宿主托管更新适配（[`src/host-bridge.js`](src/host-bridge.js)、[`src/main.js`](src/main.js)、[`src/plugin-commands.js`](src/plugin-commands.js)、[`src/plugin-diagnostics.js`](src/plugin-diagnostics.js)、[`src/settings-about.js`](src/settings-about.js)、[`src/view.js`](src/view.js)）**：
  - 新增 `hostManagesPluginUpdates(app)` 读取 `app.hostBridge.managesPluginUpdates`：当桌面宿主（如 Outline Journal）接管插件更新时，自动跳过启动与每小时更新检查、不注册 `check-update` 命令、屏蔽弹窗提醒，并隐藏侧栏更新提示条与「设置 → 关于」中的自动检查开关及检查按钮；Obsidian 独立版保持原有检查流程不变。
- **Windows 终端交接与 CLI 路径校验加固（[`src/delegation.js`](src/delegation.js)、[`src/delegation-runners.js`](src/delegation-runners.js)、[`src/terminals.js`](src/terminals.js)）**：
  - `handoffCli` 在打开终端前先校验 CLI 可执行文件路径（支持 Windows 扩展名补全与普通文件判定），仅在终端启动成功后登记待认领任务；启动失败时清理临时任务/脚本文件并给出明确提示。
  - Windows PowerShell 包装脚本改用 `Diagnostics.ProcessStartInfo` 与 `ConvertTo-NativeArgument`（末尾反斜杠使用 `\z` 锚定）绕开 PowerShell 5.1 旧式参数解析问题。
  - 新增 `resolveWindowsTerminalCli()` 解析同级 `.exe` 透传批处理与标准 npm `cmd-shim`（同时兼容 `cmd-shim` 6.0.3 与 `main` 两种 `PATHEXT` 布局及 `resolveNodeBinary` 兜底），拒绝无法安全透传参数的自定义批处理文件；`cmd.exe` 系统终端回退改用 `/d /c start ""` 并通过工作目录参数传递路径。

## 1.13.44

- **更新检查与提示体验改进（[`src/update-check.js`](src/update-check.js)、[`src/plugin-diagnostics.js`](src/plugin-diagnostics.js)、[`src/main.js`](src/main.js)、[`src/view.js`](src/view.js)、[`src/settings-about.js`](src/settings-about.js)）**：
  - 发现新版本后在插件侧边栏与「设置 → 关于 → 版本与支持」渲染常驻更新提示条（错开启动 20 秒 Notice 后仍可随时一键跳转更新或跳过此版）。
  - 在保持每 24 小时节流（含失败退避与手动检查并发等待）的前提下新增每小时定时检查，Obsidian 连续运行超过 24 小时无需重启即可自动检出新版。
  - 修正「查看 Roadmap」链接锚点拼写错误（`#wishlist`）。
- **设置页收纳、滚动条修复与关于架构图升级（[`src/settings-delegate.js`](src/settings-delegate.js)、[`src/settings-about.js`](src/settings-about.js)、[`src/styles/views/settings.css`](src/styles/views/settings.css)、[`src/locales/en/`](src/locales/en/settings.js)、[`src/locales/zh-TW.js`](src/locales/zh-TW.js)）**：
  - 「设置 → 委派 → 仅客户端交接 / 追踪」改为默认折叠的 `<details>` 抽屉，标题行展示启用数并记忆展开状态。
  - 将 `max-width: 1040px` 从滚动宿主容器 `.vertical-tab-content.ad-settings` 移至内层 `.ad-set-sticky` / `.ad-set-body`，消除宽窗右侧空白无法滚动及滚动条错位问题，并为横向滚动区域补全 `overflow-y: hidden`。
  - 更新「设置 → 关于 → 核心结构与信息流转」简中 / 繁中 / 英文三语 Mermaid 架构图与说明至当前架构（21 家内置 + 自定义 ACP Agent、11 家终端、`agy` CLI、Outline Journal 跨宿主桥接、纯 Node Context Core CLI `v10` / stdio MCP `v9` / SQLite FTS5 + 二元中文、独立结论层与 `status: proposed` 待审闭环）。
- **Spec、项目规则核实与单测加固（[`AGENTS.md`](AGENTS.md)、[`docs/specs/`](docs/specs/architecture-and-boundaries.md)、[`test/autolog.test.mjs`](test/autolog.test.mjs)）**：
  - 修正架构树文件计数、L0–L3 真实依赖分层、`HARNESS_DETECTION_VERSION` 实际落盘位置与 `<vaultConfigDir>/graph.json` 等事实偏差，并精简 `AGENTS.md`；固定 `test/autolog.test.mjs` 跨零点（00:00–00:20）时间戳夹具。

## 1.13.43

- **跨平台底座、宿主能力桥与跨端协议（[`src/platform.js`](src/platform.js)、[`src/host-bridge.js`](src/host-bridge.js)、[`src/client-bridge.js`](src/client-bridge.js)、[`src/security.js`](src/security.js)）**：
  - 收口纯 Node 跨平台路径归一化、OS 用户目录探测、原子落盘（`writeAtomicSync`）、`node` 二进制探测与 Cursor/Trae Windows Hooks 路径反斜杠双转义修复。
  - 将剪贴板、打开文件/外链、目录选择、`.obsidian`/`.outline-journal` 配置目录与桌面宿主检测统一收口进 `host-bridge.js`；挂载同构 `clientBridge`（`schemaVersion: 1`）、`plugin.api`（`version: 1`）与原生 `app.localTracking` 开关（关闭时取消挂起写入并完整保留磁盘 `usage.json`）；补齐 `execCli`/`checkProcessRunning` 与多终端 `windowsHide: true`。
- **Context Core 与记忆系统加固（`FTS_SCHEMA_VERSION = 3`、`MEMORY_QUERY_ASSET_VERSION = 10`、`MEMORY_MCP_ASSET_VERSION = 9`）**：
  - 内置 `node:sqlite` 新增 `cjk_bigrams` 二元中文索引、`bm25(0.0, 4.0, 2.0, 1.0)` 列权重排序与 `WAL` / `busy_timeout`；全库与记忆读取统一走 `readVaultFileStrict()` 防符号链接穿透与 Vault 越界。
  - 外部 `memory_propose` 统一由 `serializeMemoryFile` 写为 `status: proposed` + `<dir>/log.md` `MCP-Propose` 审计记录，默认从 `memory_*` 与派发提示词隔离（支持 `--include-proposed` / `include_proposed`，`MemoryBoardView` 展示「AI提炼·未确认」徽标、确认后自动升格 `active`）；新增 `MEM_CACHE` 与图谱倒排索引、LSP `Content-Type` 帧头顺序兼容、`extractBracketArray` TOML 路径解析，以及设置页 `.ad-proj-chip` 建议标签省略号截断修复。
- **架构拆分、零热修债务测试与 Spec × 目录树自动校验**：
  - 将 `src/readers.js`、`src/settings.js`、`src/main.js` 拆分为高内聚、0 循环依赖子模块（严格保留 5 页设置唯一入口与原有导出接口）；全量单测移除 `node:vm` 与源码切片债务（共用 [`test/helpers/load-plugin.mjs`](test/helpers/load-plugin.mjs)）。
  - 升级 [`AGENTS.md`](AGENTS.md)、[`docs/README.md`](docs/README.md) 与全量 `docs/specs/`，在 [`test/architecture-refactor.test.mjs`](test/architecture-refactor.test.mjs) 新增 `src/` 全模块与架构规范双向同步守护，并同步更新双语 README 与 Wiki。

## 1.13.42

- 修复点击记忆图谱来源节点时误建带双链括号的笔记。点击来源会打开原笔记。原笔记已删除时会提示找不到。
- 修复记忆详情的来源链接丢失块锚点的问题。打开来源时会定位到引用的原文。

## 1.13.41

- **Windows 主力终端**支持 WezTerm、Warp、Alacritty、Tern、Herdr 和 WSL tmux。「主力终端」按平台显示选项，终端委派、恢复 CLI 会话和打开终端沿用项目目录。
- **Windows 命令兼容**修复带空格和中文的 PowerShell 脚本路径，并保留 CMD 命令的引号与参数。
- **macOS 终端**补齐用户 `Applications` 目录的应用查找。Tern 启动失败时回退到系统终端。

## 1.13.40

- **缺日记引导弹窗细节打磨与双插件跨格式同步修复（[`src/journal-policy.js`](src/journal-policy.js)、[`src/journal-setup-modal.js`](src/journal-setup-modal.js)、[`src/settings.js`](src/settings.js)、[`src/autolog.js`](src/autolog.js)、[`src/locales/en/dialogs.js`](src/locales/en/dialogs.js)、[`src/locales/zh-TW.js`](src/locales/zh-TW.js)）**：
  - 按今日日记是否已存在自动切换引导弹窗文案与按钮（已存在时显示「配置今日日记创建规则 / 取消 / 保存设定」且取消不误记当日跳过；缺失时从设置弹窗保存自动新建策略会立即建好今日日记）。
  - 手动输入或填写模板路径时实时识别 `{{ai}}` 并自动选中「模板 `{{ai}}` 处」；用 [`normalizePromptDay`](src/journal-policy.js) 统一双插件 `dismissedDay` 日期口径（兼容 `YYYY_MM_DD` 与 `YYYY-MM-DD`），并在手动 `AutoLog.runOnce` 时等待 `_usageReady` 初始化完成。
- **功能示例笔记补充记忆图谱真实示例图（[`src/welcome-demo.js`](src/welcome-demo.js)、[`assets/memory-graph-overview.png`](assets/memory-graph-overview.png)、[`assets/memory-graph-detail.png`](assets/memory-graph-detail.png)）**：
  - 在三语「个人长期记忆」介绍区块新增记忆图谱聚类总览与节点详情检视两张示例图。

## 1.13.39

- **首次缺日记统一引导弹窗与跨插件共享日记创建策略（[`src/journal-policy.js`](src/journal-policy.js)、[`src/journal-setup-modal.js`](src/journal-setup-modal.js)、[`src/organize-journal.js`](src/organize-journal.js)、[`src/autolog.js`](src/autolog.js)、[`src/main.js`](src/main.js)、[`src/settings.js`](src/settings.js)）**：
  - 当检测到今日日记尚未创建且用户尚未设定规则时，通过跨插件互斥锁全局仅弹一次引导窗（兼顾无螺旋日程时的独立运行，以及有螺旋日程时双向实时同步同一份 `journalPolicy`）：可选择「自动新建（Obsidian 模板 / 库内 Markdown 文件 / 手动输入自定义模板 / 空白）」或「自己手动新建（静默等待用户或 Templater 建好后再读取写入）」，关闭或点「今天先不建」当天不再在后台反复打扰。
  - 新增 AI 自动记录区域初始落点选择（日记末尾 / 日记开头且自动避开中文与英文 YAML frontmatter / 自动识别模板标题并置于指定标题下方 / `{{ai}}` 模板原位占位符）；修复 [`src/organize-journal.js`](src/organize-journal.js) `splitFrontMatter` 仅识别 ASCII 键名的问题。
- **设置页 5 页顶部吸顶 TOC 一键跳转（[`src/settings.js`](src/settings.js)、[`src/styles/views/settings.css`](src/styles/views/settings.css)）**：
  - 为「委派」「记录」「Dreaming」「实验功能」「关于」全部 5 个设置页顶部增加目录导航胶囊，支持切页自动回顶、滚动追踪高亮、点击平滑/快速直达、自动展开对应折叠 `<details>` 及页底/首项精确回顶定位。

## 1.13.38

- **独立任务结论总结层与设置页高信息密度整合（[`src/conclusion.js`](src/conclusion.js)、[`src/journal.js`](src/journal.js)、[`src/autolog.js`](src/autolog.js)、[`src/sync.js`](src/sync.js)、[`src/settings.js`](src/settings.js)、[`src/styles/views/settings.css`](src/styles/views/settings.css)）**：
  - 将任务结论提炼逻辑抽离至零循环依赖模块 [`src/conclusion.js`](src/conclusion.js)：支持折叠 >180 字符围栏代码块与 >6 行表格后的「开头 + 结尾」双段采样，提供 4 种总结风格（精准完整 / 极简要点 / 结构化 / 自定义完整提示词模板，支持 `{{task}}`/`{{reply}}`/`{{codeMax}}`/`{{qaMax}}` 并在省略占位符时自动附加正文），拦截退化短句并回退本地规则。
  - 修复标准模式下误用 `safeLabel(..., 65)` 与 `recordSentence()` 在首个分号处硬截断润色结论的问题；放宽默认字数上限至编码 `90` 字 / 问答 `200` 字 / 多轮合并 `180` 字、润色超时至 `60` 秒，并在卡片直接展示最近整理/润色错误。
  - 将分散在「日记与归档」与「AI 整理模型」的全部结论设置收拢至「记录 → 任务结论与总结模型」同一张卡片（含独立指定总结 Agent/API、4 格紧凑字数网格、自定义提示词与「用样例试跑总结」）。
- **日记防抢跑与 Periodic Notes 模板支持（[`src/constants.js`](src/constants.js)、[`src/autolog.js`](src/autolog.js)、[`src/settings.js`](src/settings.js)）**：
  - 新增「自动创建今日日记」（`journalAutoCreate`，默认开启），关闭后仅写入已存在的日记，避免抢在用户手动创建或 Templater 模板之前生成空文件；自动建项时补齐 Periodic Notes 每日模板回退。

## 1.13.37

- **跨 Agent 会话标题统一层与零依赖 `node:sqlite` 读取（[`src/sqlite.js`](src/sqlite.js)、[`src/readers.js`](src/readers.js)、[`src/agent-ingestors.js`](src/agent-ingestors.js)、[`src/desktop-sessions.js`](src/desktop-sessions.js)、[`src/cursor-sessions.js`](src/cursor-sessions.js)、[`src/teleagent-dispatch.js`](src/teleagent-dispatch.js)、[`src/main.js`](src/main.js)，`USAGE_CACHE_VERSION = 27`）**：
  - 修复 Codex 在 Windows 与 macOS 上会话名称与本地名称不一致的问题：按列探测新版 `state_*.sqlite` 优先读取 `threads.name`、过滤与 `first_user_message` 镜像一致的伪标题，按数字序挑选最新 `state_<N>.sqlite`（移除 30 天截断），并与 `session_index.jsonl`（兼容 UTF-8 BOM / CRLF / 同 ID 重命名覆盖）及 `.codex-global-state.{json,sqlite}` 按更新时间戳择新合并。
  - 将标题保护收敛至公共层（[`isPlaceholderClientTitle`](src/readers.js)、[`noteClientTitle`](src/readers.js)、[`resetTitles`](src/readers.js)、[`summary`](src/readers.js)）：过滤 `"Side chat"` / `"New thread"` / `"New Maker"` / `"新对话"` 等泛化占位标题；支持 Claude Desktop `titleSource: "user"` 用户手动重命名覆盖并扩展回溯天数范围；桌面 SQLite 适配器在底层库 `revision` 未变时也即时同步重命名标题；修复 WorkBuddy / Antigravity / DSH / Kimi Code / Gemini CLI 首句兜底泄漏或覆写已命名客户端标题的问题，并在全量重扫、局部重扫与 `rebuildUsage()` 时完整清理/合并 `clientTitles` 与 `customTitles`。
  - [`src/sqlite.js`](src/sqlite.js) 统一封装基于宿主内置 `node:sqlite`（`DatabaseSync` + `?immutable=1` / `PRAGMA query_only = ON`）并回退 `sqlite3` CLI 的只读查询 [`querySqliteRowsStrict`](src/sqlite.js) / [`querySqliteRows`](src/sqlite.js) / [`querySqliteRowsSync`](src/sqlite.js)，接入 Codex / WorkBuddy / Cursor、全部 9 家桌面 SQLite Agent 与 TeleAgent 落库校验，未安装 `sqlite3.exe` 的 Windows 环境亦可正常读取。
- **设置页交互与模块整理（[`src/settings.js`](src/settings.js)、[`src/agent-registry.js`](src/agent-registry.js)、[`src/constants.js`](src/constants.js)、[`src/styles/`](src/styles/)）**：
  - 将「Agent 配置」与「管理模型」合一为按 Agent 聚合的视图，内嵌默认折叠的 `可用模型` 子抽屉与顶部跨 Agent 模型筛选；补齐 T3 Code 配置卡片及 11 项默认模型与状态配置修正。
  - 将「记忆 MCP（外部 Agent 接入）」迁入「实验功能」，将「AI 协作回顾」迁回「记录 → 展示与维护」，并将「记录 → 日记与归档 → 记哪几个 Agent」改为默认折叠抽屉（带 `已启用 N / total` 实时计数与一键 `全部关闭 / 全部开启`）。

## 1.13.36

- **Windows 进程树清理与 Antigravity CLI 长提示词传输修复（[`src/security.js`](src/security.js)、[`src/delegation-runners.js`](src/delegation-runners.js)、[`src/main.js`](src/main.js)、[`.github/workflows/ci.yml`](.github/workflows/ci.yml)）**：
  - 修复 Windows 下 `killChildProcess()` 在异步 `taskkill /T /F` 尚未遍历进程树前就同步杀死父壳进程，导致 `.cmd`/`.bat` 孙子进程成为孤儿进程并长期占用 stdio 句柄卡死的问题；同步将 `spawnCapture()` 超时清理收口至 `killChildProcess()`。
  - 修复 `AntigravityRunner` 在 Windows `.cmd`/`.bat` 或超长/多行提示词下继续走命令行参数 `--print=...` 触发 `The command line is too long.` 且丢失换行的问题：改用官方 `agy --input-format stream-json --output-format stream-json` 从 `stdin` 发送 NDJSON `user` 事件。
  - 为 `primaryAgents()`、`agentEnabled()` 与 `spiralUsageSnapshot()` 增加重载窗口期空防护，避免螺旋日程在 Agent Deck 卸载/重载瞬间读取未初始化 `this.settings` 抛出 `TypeError`。
  - 为 `.github/workflows/ci.yml` 增加 `timeout-minutes: 15`，并在 [`test/antigravity-acp.test.mjs`](test/antigravity-acp.test.mjs)、[`test/security-trace.test.mjs`](test/security-trace.test.mjs) 与 [`test/next-round-fixes.test.mjs`](test/next-round-fixes.test.mjs) 补充回归测试。

## 1.13.35

- **全链路压测修复（[`src/styles/views/memory-graph.css`](src/styles/views/memory-graph.css)、[`src/memory-graph-view.js`](src/memory-graph-view.js)、[`src/journal.js`](src/journal.js)、[`src/context-core/mcp-clients.js`](src/context-core/mcp-clients.js)）**：
  - 修复浅色 Obsidian 下切至「星图」暗色模式时顶栏、缩放浮窗、检查抽屉按钮/来源条目泛白及长路径横向裁切的问题；筛选/搜索结果为 0 条时展示「没有匹配的记忆节点」与一键重置按钮，搜索/筛选切入自动重新适配相机，并支持 `Esc` 退出聚焦/关抽屉。
  - 修复 `extractTaskProgress()` 误把裸 URL 路径（如 `https://.../1/3`）或链接内 `%` 认作任务进度的问题。
  - 修复 Windows CI 上 `mcp-clients` `displayPath` 含反斜杠导致测试误报的问题，实现 Linux / macOS / Windows 全绿。

## 1.13.34

- **记忆知识图谱视觉与防重叠重构（[`src/memory-graph-data.js`](src/memory-graph-data.js)、[`src/memory-graph-view.js`](src/memory-graph-view.js)、[`src/styles/views/memory-graph.css`](src/styles/views/memory-graph.css)）**：
  - 修复高密度库节点与文字堆叠：引入屏幕空间层级显隐（LOD）与 AABB 碰撞剔除 + 磨砂胶囊标签（`shortLabel` 缩短至 14 字），大幅拉宽理想边长与斥力/防碰撞间距，缩小低度数概念菱形并移除待确认节点黑虚线边框。
  - 优化无项目归属记忆分布：聚类模式下无项目条目较多（`>= 12` 条）时按 `事实 / 偏好 / 经验 / 规律` 自动拆为语义群岛，力导向模式按类型扇区排布。
  - 拉开「编辑室」暖纸墨与「星图」深海星空观测站两种视觉风格的辨识度，并在画布右下角新增浮动缩放栏（`−` / `适配视野` / `+`）。
- **跨平台 CI 修复（[`test/mcp-clients.test.mjs`](test/mcp-clients.test.mjs)）**：
  - 修复 Windows Runners 上因 NTFS 忽略 POSIX `0o644` 权限位导致的 `resolveNodeBinary` 单元测试误报失败。

## 1.13.33

- **记忆图谱视图、Dream MCP 聚焦设置与会话计时双模式收口（[`src/memory-graph-view.js`](src/memory-graph-view.js)、[`src/memory-graph-data.js`](src/memory-graph-data.js)、[`src/settings.js`](src/settings.js)、[`src/autolog.js`](src/autolog.js)、[`src/sync.js`](src/sync.js)、[`src/journal.js`](src/journal.js)）**：
  - 新增全库「记忆图谱」独立标签页视图（命令面板 `Agent Deck: 打开记忆图谱`）与双套可切换视觉主题（有机墨迹星图 / 精密星图网格），支持按类型/核验状态过滤与跳回原笔记。
  - Dream MCP 补齐 `toolsMode`（9 工具 / 仅 `memory_*` 5 工具）、`allowWrite`、全库检索排除 AI 自动记录（`excludeAiLogs`）、O(1) 本地索引状态探测与外挂自动触发提示词编辑；设置页重构统一为 `this.row(...)` 双列对齐布局。
  - 统一螺旋日程与 Agent Deck 的 AI 追踪数据源（暴露 `agentCatalog()` 21+ Agent 与 `spiralUsageSnapshot()`），`showTimeRange` 默认采用与螺旋日程一致的「子块 `- ⏱` 实际用时」保留母块预计/预约对照，同时保留传统行首 `HH:MM-HH:MM` 可选开关，并以会话真实起止事件作为自动计时口径。
- **公共镜像块解析回写桥与任务进度承接（[`src/main.js`](src/main.js)、[`src/journal.js`](src/journal.js)、[`src/harness.js`](src/harness.js)）**：
  - 暴露 `resolveMirrorLine()` / `updateMirrorBlock()` 供螺旋日程统一解析与幂等回写 `- ![[笔记#^块号]]` 镜像条目。
  - 新增 `extractTaskProgress()` 并确保任务进度（`25%`、`进度 40%`、`1/3`、`一半` 等）在所有行改写中无损保留；委派上下文对 `1%–99%` 进度任务自动附加「基于已有进度继续」提示。

## 1.13.32

- **非侵入子块拖拽绑定与纯子块计时模式补齐（[`src/journal.js`](src/journal.js)、[`src/editor.js`](src/editor.js)、[`src/view.js`](src/view.js)、[`src/main.js`](src/main.js)、[`src/autolog.js`](src/autolog.js)、[`src/sync.js`](src/sync.js)、[`src/organize-journal.js`](src/organize-journal.js)、[`src/settings.js`](src/settings.js)）**：
  - 拖拽侧栏会话卡到已有日注/任务行，或在编辑器中拖放已有任务块（`nestTask` / `nestTaskLines`）时，默认**挂为缩进子块**，完整保留母块原文、双链与时段（支持同母块挂多会话及顶格 `🤖` 块无损整块迁入并自动剥离母块级加粗，保持母块视觉优先级）；按住 `⌥` 保留原 1:1 直接绑定或合并，`⌘` 在下方新建任务。
  - 补齐 `showTimeRange: false`（纯子块 `- ⏱` 模式）：`formatSessionTaskLine` 与 `planJournal` 不再把时段反写回母行，`AutoLog` 与 `JournalSync` 通过 `upsertClockLine` 在会话进行中实时维护子块计时。
- **大纲视图 Pin 视觉突出优化（[`src/styles/views/record-views.css`](src/styles/views/record-views.css)）**：
  - 为大纲模式与阅读视图中被 Pin 的关键轮次（`.ad-record-line--pinned` / `.ad-record-pinned`）补充柔和主题色底纹与序号徽章高亮，折叠后一眼可区分常驻的关键记录。
- **双语 README 与 Wiki 新增 AI 自动记录操作指南及实机演示视频（[`README.zh-CN.md`](README.zh-CN.md)、[`README.md`](README.md)、[`docs/wiki/Workflow-Markdown-Harness.md`](docs/wiki/Workflow-Markdown-Harness.md)、[`docs/wiki/Workflow-Markdown-Harness.en.md`](docs/wiki/Workflow-Markdown-Harness.en.md)、[`assets/ai-record-operations-demo.gif`](assets/ai-record-operations-demo.gif)）**：
  - 覆盖拖拽挂子块、`⌘⌥↓` 一键成组与多层递进子块、折叠展开与右键 Pin、表格/分形看板原地切换及 `⌃⌥L` 整理日志版面的完整操作说明与 60 秒演示。

## 1.13.31

- **新功能示例文档准确性与互动看板修复（[`src/welcome-demo.js`](src/welcome-demo.js)、[`test/showcase-flows.test.mjs`](test/showcase-flows.test.mjs)）**：
  - 逐项核对并修正三语示例文档中的 UI 设置路径与命令面板名称（记忆看板、`Dreaming → 记忆库工作区 → 图谱与库维护`、项目工作台 3 个入口、最长/最短记录时长、工作目录选区与 4 家按需 CLI/桌面回退助手边界）。
  - 修复互动看板示例中的 `NEEDOK?` 卡片写法为合法状态关键词 `NEEDOK`，对齐看板切换按钮文案，并在 `test/showcase-flows.test.mjs` 新增三语卡片解析、4 组 AI 记录视图提取与仓库配图资源存在性校验。

## 1.13.30

- **Windows CI 与临时工作目录识别边界修复（[`src/readers.js`](src/readers.js)）**：
  - 将系统临时目录过滤收敛到目录建议（`isTempPath`）与受信任目录筛选层，移除 `isScratchCwd` 对 `AppData/Local/Temp` 的硬编码拦截，修复 Windows（`windows-latest`）下基于系统临时目录运行 `ConfirmSendModal` 冲突选择与任务项目建议时的跨平台行为差异。

## 1.13.29

- **Dream 记忆全链路升级、图谱融合与检索提纯（[`src/dream.js`](src/dream.js)、[`src/memory-graph.js`](src/memory-graph.js)、[`src/memory-store.js`](src/memory-store.js)、[`src/memory-query-core.js`](src/memory-query-core.js)、[`src/memory-review.js`](src/memory-review.js)、[`src/memory-board.js`](src/memory-board.js)、[`scripts/memory-query.mjs`](scripts/memory-query.mjs)、[`scripts/memory-mcp.mjs`](scripts/memory-mcp.mjs)）**：
  - 接入 Bases 兼容 OKF v0.2 元数据与纯双链语义边（`concepts`、`project_link`、`source_notes`、`conflicts_with`、`supersedes`、`superseded_by`），支持 1–2 跳概念扩散检索、`<dir>/log.md` 变更日志、`记忆.base` 双向同步，以及基于关系图谱的短命题文件名生成与模型批量润色（`polishShortTitles()`）。
  - 优化记忆整理、审阅与生命周期：支持导入、批量确认、就地冲突裁决与残余边双向清理、超期/失效自动归档至 `<dir>/archive/` 及恢复、`.obsidian/graph.json` 双视角配色预设（按类型/可信度）、以及体检对库内可补锚 vs 外部导入免补锚和概念升格建议的分口统计。
  - 提升召回实用性与准确率：`scoreMemoryEntry` 增加多词覆盖加分并将未验证提案惩罚收紧至 `0.42`；`pickMemoriesFromEntries` 增加实质长句 MMR-lite 去重；非严格提炼路径拦截纯 AI 归纳的「尚未实施/待验证」过渡状态；新增 `recordHits()` 统计 `hitStats` 并在体检中呈现命中/零命中与过渡态统计；外围只读 CLI（`memory-query.mjs` v6）与 stdio MCP Server（`memory-mcp.mjs` v5）支持短双字中文词召回、`--project` 通用经验保留、符号链接调用兼容及 `archive/` 读取。
- **委派 / 派回工作区间统一与 Windows 路径 / 终端兼容加固（[`src/project-folders.js`](src/project-folders.js)、[`src/readers.js`](src/readers.js)、[`src/security.js`](src/security.js)、[`src/delegation.js`](src/delegation.js)、[`src/delegation-runners.js`](src/delegation-runners.js)、[`src/terminals.js`](src/terminals.js)、[`src/dialog.js`](src/dialog.js)、[`src/reply-modal.js`](src/reply-modal.js)、[`src/workbench-modal.js`](src/workbench-modal.js)）**：
  - 统一 `delegate`、`handoffCli`、`_performHandoff`、`continueSession`、工作台、草稿与 `ConfirmSendModal` / `ReplyModal` 的工作区间选择、最近目录过滤与「库根目录（`explicitVault`）」覆盖；断盘旧 `cwd` 支持按项目自动恢复。
  - 加固 Windows 长路径（`\\?\` / `\\?\UNC\`）、盘符大小写无关比较、`realpathSync.native` 联结/符号链接越界拦截、Codex TOML 转义可信目录解析、`.cmd`/`.bat` 的 `stdin` 传参、PowerShell UTF-8 终端启动脚本及 Vault 相对/反斜杠 `findMemory` 路径归一化。
- **升级后新功能示例文档刷新（[`src/welcome-demo.js`](src/welcome-demo.js)）**：
  - 将 `SHOWCASE_RELEASE_FLOOR` 升至 `1.13.29`，以通俗面向用户的语言更新中/英/繁三语「本期新功能（What's New）」卡片与试用入口（覆盖 1.13.14 → 1.13.29 的记忆图谱与审阅、多 AI 分批协作工作台、工作目录与拖拽派活、21 家助手与 11 家终端扩展），更新后首次打开自动呈现一次。

## 1.13.28

- **多 Agent 编排第三轮打磨、跨平台测试与阅读视图加固（[`src/project-workbench.js`](src/project-workbench.js)、[`src/main.js`](src/main.js)、[`src/harness.js`](src/harness.js)、[`src/delegation.js`](src/delegation.js)、[`src/sync.js`](src/sync.js)、[`src/steward-watch.js`](src/steward-watch.js)、[`src/fractal-board.js`](src/fractal-board.js)、[`src/workbench-modal.js`](src/workbench-modal.js)）**：
  - **跨平台 Windows CI 修复（[`test/project-workbench.test.mjs`](test/project-workbench.test.mjs)）**：修复工作台 `cwd` 断言在 `windows-latest` 下因 `normalizeProjectFolder()` 统一正斜杠与 `path.join()` 反斜杠不一致导致失败的问题。
  - **分批失败保护、直接执行指令与无缝恢复**：
    - 新增 `DIRECT_EXECUTE` 常量，勾选「跳过首轮反问确认」（`skipConfirmFirst: true`）时明确要求队员一次性交付并在 [`src/background-output.js`](src/background-output.js) 中纳入归档剥离规则；未勾选且队员提出 `❓` 疑问（`job.awaitingReply = true`）时将子卡置为 `NEEDOK` 并暂停波次推进，支持同会话续聊、桌面端新轮次自动解锁以及看板右键「重新派发（新会话）」携带 `✍️ 答：` 接力恢复（[`src/main.js`](src/main.js) `onWorkbenchJobSettled` `onlyIfKeywords` 补入 `"NEEDOK"`）。
    - 分批波次任一队员失败时保持 `queuedStages` 队列不清空、暂停在 `error` 态支持一键「重派失败项」（重派时保留前序阶段 `upstreamReports` 并按最新 `blockId` 定位行号）或点击「跳过失败继续第 N 批」；全部失败时暂停而不浪费一次管家调用；`dispatchBoardGroup` 为未指定子卡自动分配健康已装 CLI 的 Agent，并在旧波次处于 `error` 态时允许重新挂载新管家；`finalizeStewardWave` 自动续派补齐后台 `destination`；`dispatchWorkbenchTasks` 按 `blockId` 解析最新行号防行漂移。
  - **归档摘要提取、多链状态不回跳与管家自检**：
    - `extractBlockResultText()` 同步兼容 Obsidian 双链 `[[...Answers/*.md|...]]` 与 Markdown 链接，按 `<!-- ad-turn:... -->` 隔离会话并经 `vaultPath` 解析出 `answerAbsPath` 传给后批队员与管家；`JournalSync.keywords()` 对同块多条 `🔗` 采用 4 级主链接优先级，避免重派后旧出错会话把进行中/已完成子卡回写成 `ERRORED`；`judgeWave()` 在 `wave.state === "running"` 时同步巡检管家自身是否卡住。
  - **看板阅读态与工作台弹窗体验优化**：
    - 分形看板只读视图（`.ad-board-wrap--readonly`）彻底隐藏交互控件与选区工具栏、禁掉拖拽/`<select>` 与右键菜单，改以静态 Agent 标签展示；工作台 `extractGoalFromBlock()` 打开已有看板时不把历史 `DONE`/`TODO` 子卡、`@agent` 与块号混入目标框，派发前校验 `cwd` 是否真实存在，并将任务条拆分为宽标题顶行与下方 `.ad-wb-task__meta` 参数行及粘底操作栏（[`.ad-wb-foot`](src/styles/views/modals.css)）。

## 1.13.27

- **项目协作工作台、分批多 Agent 编排与管家闭环全链路修复与升级（[`src/workbench-modal.js`](src/workbench-modal.js)、[`src/project-workbench.js`](src/project-workbench.js)、[`src/fractal-board.js`](src/fractal-board.js)、[`src/main.js`](src/main.js)、[`src/harness.js`](src/harness.js)、[`src/cli-env.js`](src/cli-env.js)）**：
  - **阻塞级 Bug 修复**：修复打开工作台 `ReferenceError: p is not defined`、看板「派发 TODO」`ReferenceError: view is not defined`、追加子任务到已有母块缩进丢失与结尾空行破坏嵌套、AI 拆解误走 30s `polish` 短超时及跨供应商串模（如 `gpt-6-luna` 漏给 DeepSeek/Antigravity）、小队与管家委派被旧 `@mention` 误拦截、`worker.blockId` 未回传导致管家结束后无法推进队员至 `DONE`、以及进程 exit 0 但正文为限额/供应商错误的回复被误标 `DONE` 等问题；同步加固 `liveSessions()` 空防护。
  - **多批依赖（Wave）与自动上游接力**：工作台与 AI 副驾拆解支持 `第 1/2/3 批` 编排；前批全部完成后由 `advanceWaveToNextStage()` 自动携带前批结果摘要（`upstreamReports`）拉起下一批，全员失败时暂停并转交管家/看板恢复；卡片与管家委派默认可勾选「跳过首轮反问确认」（`skipConfirmFirst`）。
  - **就绪感知配队、文件冲突预检与一键错峰**：接入 `uninstalledAgentsFor()` 自动绕过未安装/限额 Agent 并在健康 Agent 间均衡分工；新增拆解模型下拉切换（显示自动解析模型 + 1 次 JSON 修复重试 + `⌘/Ctrl+Enter` 快捷键）、`extractScopeTokens()` / `detectStageScopeOverlaps()` 同批文件重叠预警与「一键错峰排批」、目录/非健康 Agent 预检与「一键替换为可用 Agent」，以及无失焦局部刷新（`updateActionCounts()`）。
  - **分形看板排批感知、失败自愈与完成总结条**：待接力后批卡展示「第 N 批待接力」且不重复计入「派发 TODO」；新增 `syncWaveWithState()` 按 `blockId` 接管同卡新会话重派、错误栏一键「重派失败项」（限额/未装 CLI 自动换角并改写 `@agent`）、右键「换 Agent 重新派发（新会话）」、切换管家 Agent 重试汇总，以及可收起的波次完成总结条（`findBoardWaveBanner()` / `dismissWorkbenchWave()`）。
  - **底层 GUI 环境统一**：提取无环叶子模块 [`src/cli-env.js`](src/cli-env.js) 统一管理 GUI `PATH`、macOS/Windows 系统代理与 `cleanEnv()` 供 [`src/delegation-runners.js`](src/delegation-runners.js)、[`src/codex-desktop.js`](src/codex-desktop.js) 与 [`src/llm.js`](src/llm.js) 共用，并补充 ChatGPT.app 内嵌 `CodexCLI.app/Contents/MacOS/codex` 路径。

## 1.13.26

- **新增 Trae（Trae CN / 国际版）全链路 Hooks 追踪与委派（内置总数增至 21 家，`USAGE_CACHE_VERSION = 25`，`HARNESS_DETECTION_VERSION = 5`）**：
  - 新增 [`src/trae-sessions.js`](src/trae-sessions.js) 与 `assets/agents/trae.png`，遵循 `version: 1` `hooks.json`（`~/.trae-cn/hooks.json` / `~/.trae/hooks.json`，工具事件使用 Rust 合法正则 `matcher: ".*"`）被动只读采集 8 类生命周期事件至 `~/.agent-deck/trae-events/*.jsonl`（绝不解密加密 `database.db`），支持 `watchTraeEvents()` 实时监听、`scanNow()` 延迟补挂、对话与工具时间线还原、`security-audit.js` 提取（保留 `d.at` 时间戳）、首次运行弹窗提示与一键安装/更新/卸载，以及 `traecli acp serve` 后台委派 / 桌面端复制唤起回退。
- **修复已完成子代理子块随父块「更多 / 收起」折叠与 Orca `delegatedOwners` 去重污染**：
  - [`src/ai-records.js`](src/ai-records.js)、[`src/fold-actions.js`](src/fold-actions.js)、[`src/sync.js`](src/sync.js) 等修复父任务下已完成纯记录子代理子块被拆出父块记录组导致无法折叠的问题，并统一将 `state === "error"` 子代理回写为 `FAILED`。
  - [`src/desktop-sessions.js`](src/desktop-sessions.js) 修复 `orcaDelegatedSids` 解析 `provider_turn_id` / `item_id` 时将裸 Turn UUID 与原始 item ID 写入 `delegatedOwners` 的污染问题（经真机 Orca `agent-session-domain.db` 实测验证），仅提取真实底层原生会话/线程 ID。
- **设置页客户端边界提示与 GitHub Wiki 同步**：
  - 在设置页「委派」与「记录」卡片补充客户端不支持委派及前置安装/配置开关提示与可点击的 [GitHub Wiki（支持列表与前置要求）](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models) 外链，并更新中英文 Wiki（含 Trae 前置开启「全局 Hooks」/「本地自动运行」指南及最新 21 家矩阵）。

## 1.13.25

- **全 Agent 已归档会话重新激活恢复追踪（[`src/readers.js`](src/readers.js)、[`src/autolog.js`](src/autolog.js)、[`src/sync.js`](src/sync.js)、[`src/organize-journal.js`](src/organize-journal.js)、[`src/journal-archive.js`](src/journal-archive.js)、[`src/task-status.js`](src/task-status.js)、[`src/main.js`](src/main.js)）**：
  - 新增统一 `AgentUsage.isArchived(sid)`（汇总 `archived` / `archivedClaude` / `meta.archived`，补齐 Cursor 与 Kimi Code 双向归档同步），修复 WorkBuddy `workbuddy.db` 中云端非删除哨兵 `deleted_at = -1` 误判为已归档的问题（改为 `coalesce(deleted_at, 0) > 0`），并支持在强扫（`scanNow(true)`）与「整理日志版面」（`organizeJournal()`）前跳过 15 秒缓存节流即时刷新归档状态、差量维护 `_auxArchived` 避免覆盖桌面库归档集。
  - 统一追踪 `archivedDone` / `archivedOut` 与完成锚点（`doneAtMin` / `doneEndMs` / `doneRounds`），修复同日 `DONE`、被「归档已完成的日志到…」移出日记（`rec.gone`）、`🔗` 链接会话（含多会话联合任务与 `organizeJournal()` 归档条目）以及跨日已归档/已完成会话在取消归档或续聊后不再写回日记的问题；保留人工 `DONE` 锁、真跨夜进行中会话与 Grok Bot 闲置分段规则，并新增 [`test/reactivated-archived-sessions.test.mjs`](test/reactivated-archived-sessions.test.mjs)。

## 1.13.24

- **新增 Orca 桌面版只读追踪与底层分发会话去重（内置总数增至 20 家，`HARNESS_DETECTION_VERSION = 4`）**：
  - 新增 [`src/orca-sessions.js`](src/orca-sessions.js) 与 128×128 图标 `assets/agents/orca.png`，只读解析 Orca Electron `userData` 下 `agent-session-domain.db`（支持 `ORCA_DATA_DIR` / `ORCA_USER_DATA_DIR` 测试隔离），在 [`src/harness-detect.js`](src/harness-detect.js) 通过 `appSub` 派生 `Orca.app/Contents/Resources/bin/orca` 与应用/数据探测，并补齐 `orca://` 唤起、日记块号前缀与短链解析、离线安全审计、macOS 菜单栏与中英繁文案。
  - 在 [`src/desktop-sessions.js`](src/desktop-sessions.js) 实现 Orca 会话与消息解析（支持 `launchDirectory` 及从 `location.workspaceId` `<repoId>::<path>` 提取 `cwd`、过滤 `role="reasoning"`、失败轮次状态回退、以内容与轮次时间戳作为 `revision`/`updatedAt` 锚点避免 lease 心跳导致重复扫描），并通过 `orcaDelegatedSids`（读取 `adopted_native_id` 与 `providerHandleChain[]`）及 `orcaOwnerOf`（[`src/readers.js`](src/readers.js)）接入统一 `delegatedOwners` 去重体系，自动屏蔽底层拉起的 Antigravity / OpenCode / Claude Code / Codex 原生重复会话，关闭 Orca 开关时即时恢复底层会话。
- **Kimi Code v2 会话解析升级与 `kimi acp` 后台委派（`USAGE_CACHE_VERSION = 23`）**：
  - [`src/kimicode-sessions.js`](src/kimicode-sessions.js) 兼容 Kimi Code v2 目录结构（`agents/main/wire.jsonl` 及自定义子代理目录）、`projects.json` 工作区映射、`profile.bind` `modelAlias` 与 `step.end`/`usage.record` token 去重。
  - [`src/agent-registry.js`](src/agent-registry.js)、[`src/delegation-runners.js`](src/delegation-runners.js)、[`src/constants.js`](src/constants.js) 解除 Kimi Code 仅追踪限制，新增 `kimi acp` 后台委派、`EFFORTS.kimicode`（`low`/`high`/`max`）推理强度、`handoffFallback: true`、`continueRequiresAcp: true` 与应用内同会话续聊。
- **Antigravity（`agy acp`）委派卡死修复与 Windows 代理 / 可执行文件兼容加固（`src/delegation-runners.js`、`test/antigravity-acp.test.mjs`）**：
  - 新增 `parseWindowsRegProxy` 读取 Windows 系统代理，补全 `extractAcpText` 兼容块数组文本、首行 BOM 剥离、子进程 `close` 排水与超时/异常透出脱敏 `stderr`，补充 Windows `agy.exe`/`agy.cmd` 候选路径与 `windowsHide: true`，并新增 `test/antigravity-acp.test.mjs` 与 `test/orca-sessions.test.mjs` 回归测试。

## 1.13.23

- **无序 / 有序 / 复选框列表块拖动委派全链路与 `bullet` 插件桥接（`src/editor.js`、`src/delegation.js`、`src/main.js`）**：在编辑器扩展中自动注册 `installListDragBridge`，同时支持第三方 `bullet` 插件拖拽与 Obsidian 原生 `.cm-formatting-list` / `.list-bullet` 拖拽，将无序（`-`/`*`/`+`）、有序（`1.`/`2)`）及复选框（`- [ ]` / `1. [ ]`）列表块拖至侧栏 Agent 卡片委派或会话卡片绑定；捕获阶段在拖入侧栏释放前同步 `mousemove` 清零 `bullet` 落点，防止快速甩出时误改原笔记，并在切至非列表行时同步清理 `.ad-grip` 残影，明确拖放或多 `@` 冲突时以目标卡片为准。
- **13 家内置 + Custom ACP 委派/交接全覆盖（`src/agent-registry.js`、`src/workflow.js`、`src/custom-acp.js`、`src/delegation-runners.js`、`src/journal.js`、`src/dialog.js`）**：新增 `canDelegateDrop(id)` 与 `agentDropMeta` 单源判定，补齐 `gemini` 终端交接与 `isCliSession`、修复 `t3code` 应用内续聊路由到 `T3CodeRunner` 并补全缺失可执行文件时的 `ENOENT` 本地化提示、`DelegateOptionsModal` 的「桌面版 / CLI」提示、Custom ACP 的 `soft` 配色与 `destinations` / `defaultDestination` / `obsidian://agent-deck` 短链往返解析，以及 `markDelegated` 前缀截断修复。
- **不可委派卡片灰显拦截与流程加固（`src/view.js`、`src/styles/views/dashboard-cards.css`、`src/task-mentions.js`）**：对 6 家 `trackingOnly`（千问办公 / Grok Bot / Cindy / Muse / Kimi Code / 豆包工作）及尚未认领真实 `sessionId` 的待认领任务卡片标 `.is-no-drop`，拖拽期间统一灰度降暗（`grayscale(1)`、`cursor: not-allowed`）、屏蔽子节点指针穿透并在悬停时展示中性「暂不支持委派」提示后拒绝落放；同步延后拖拽期间的侧栏 DOM 重建、修复 `.ad-sess.is-drop` / `dragleave` 状态残留、`onunload` 清理 `T3CodeRunner` 与拖放监听，并对 `parseLink` 与悬停热路径做去重和快速退出优化（`test/drag-delegate.test.mjs`）。

## 1.13.22

- **块首全小写任务状态词识别与渲染（`src/journal.js`、`src/keyword-style.js`、`src/task-status.js` 等）**：块首关键词支持全大写与全小写两种写法（如 `todo` / `doing` / `done` / `later` / `now` / `waiting` / `paused` / `in-progress` / `canceled` / `toreview` / `needok` / `todoforai` 等），同步覆盖编辑视图配色与图标、阅读视图（保留原文小写展示）、点击状态切换菜单、批量改状态、`⌘⇧D` 标记完成、日记整理/归档/同步、进度条、AI 记录图标、Pin 与 Dreaming 证据分类；严格要求词边界且不匹配首字母大写的普通英文词（如 `Now` / `Wait` / `Later` / `Failed`）或前缀粘连词（如 `nowhere` / `todolist`）。

## 1.13.21

- **Cindy 实机全链路验证与项目名归口（`src/readers.js`、`USAGE_CACHE_VERSION = 22`）**：基于真实安装的 `Cindy v0.1.144`（macOS arm64）完成端到端实测，覆盖活跃 WAL SQLite 精确读取（95,672 tok 零偏差）、Codex / `~/.claude/projects` 跨库底层会话实时去重、只读对话详情与 `cindy://session/<id>` 深链直达；新增 `CINDY_DIALOGUE_RE` 将 `Cindy/owners/<hash>/dialogues/...` 纯对话工作区归类为临时目录并由 `projectName()` 统一显示为 `"Cindy"`（不再把会话 UUID 暴露为 `dir` 标签）。
- **重新检测 Harness 自动补扫历史（`src/main.js`）**：`redetectHarnesses()` 检出新增或移除的已安装客户端时，改以 `force = true` 触发强制全量扫描（并提前展示结果通知），避免新装客户端的已有会话因 `lastScan - 60000` 增量窗口而被跳过。
- **跨平台测试修复（`test/cindy-sessions.test.mjs`、`test/harness-detect.test.mjs`）**：修复 `cindyDataDirs` `darwin` 用例在 `windows-latest` 下因缺少 `path.resolve(...)` 导致的路径断言失败，并补齐 Cindy 对话目录与 `redetectHarnesses` 强制扫描单测。

## 1.13.20

- **新增 TeleAgent（星辰超级智能体）追踪与桌面交接（合并 PR #12 + 加固修复，`src/teleagent.js`、`src/teleagent-dispatch*.js`、`src/desktop-sessions.js`）**：支持从多账号 `teleagent.db` 只读追踪会话与逐轮用量（自动剥除附件绝对路径），支持 Windows UI Automation / Linux `xdotool`（含可选 `treeland-activate`）桌面填入派发并回读确认；修复 `src/editor.js` `dropField` 参数命名遮蔽 `tr` 的拖拽高亮崩溃、SQLite 超时与只读事务约束，以及 `menubar.swift` / 样式 / 安全审计 / 文档断链。
- **新增 Cindy（`cindy`）只读会话追踪（内置总数增至 19 家，`USAGE_CACHE_VERSION = 21`，`HARNESS_DETECTION_VERSION = 3`）**：新增 `src/cindy-sessions.js` 与 128×128 图标，只读解析 Electron `Cindy` / `CindyGlobal` / `xdt-maker` 目录下 `cindy-*.db` / `xdt-maker-*.db`，支持 `'New Maker'` 标题剥除、`worktree_path > project_dir > working_dir` 优先级、`orca_workers`/`bot_delegations` 层级区分用户 Fork、`turnUsageDetails` 同轮优先防重复计费、`cindy://session/<id>` 深链回退唤起客户端，以及工具调用安全回放。
- **T3 Code & Cindy 统一聚合去重体系（`delegatedOwners`、`src/readers.js`、`src/desktop-sessions.js`）**：扩展 T3 Code 6 张投影/运行时表（含 `:native-thread:` 解码并过滤 URL 编码 `pending%3A...` / `provider-instance:` 占位符）及 Cindy 5 源映射，在 `summary()`、侧栏「现在」/最近会话、菜单栏、自动日记、`JournalSync`、`DashboardData`、`resolveHandoffs`、主力推荐、设置页卡片统计（含 `mergeDelegatedOwners` 分卡片扫描合入与重建清理）及安全审计全链路统一去重底层拉起的 Codex / Claude / Antigravity 会话；设置页 T3 Code / Cindy 卡片展示已去重会话数与「关闭可随时恢复」提示。
- **SQLite WAL 只读打开修复（`src/desktop-sessions.js`）**：无非空 `-wal` 伴生文件时改用 `?immutable=1` URI 只读打开，修复 checkpoint 后的 WAL 数据库报 `unable to open database file (14)` 故障；有非空 `-wal` 时先 `-readonly` 并在缺失 `-shm` 时回退 `PRAGMA query_only = ON;`。
- **日记圆圈数字与 Agent 小图标光学对齐及 UX 抛光（`src/record-icons.js`、`src/styles/views/record-views.css`、`src/journal.js`）**：内层数字 `.ad-round-badge__num` 启用 `text-box-trim` 在 `16×16` 正圆内居中、`top: -0.15em` 与行内正文对齐、轮次提示与无障碍标签双语本地化（`第 {n} 轮` / `Round {n}`）；补齐 `T3 Code` / `Muse` / `Kimi Code` / `豆包工作` / `Gemini CLI` 短链标题前缀剥离。

## 1.13.19

- **Cursor 后台委派（ACP）与桌面端交接回退（`src/agent-registry.js`、`src/delegation-runners.js`、`src/delegation.js`、`src/settings.js`、`src/workflow.js`、`src/main.js`）**：解除 Cursor `trackingOnly` 限制，支持 `agent acp` 后台委派与应用内续聊（`cursor-default`、`continueRequiresAcp` 保护桌面会话），未装 CLI 或选择桌面端时自动回退桌面交接并由 Hooks 认领写回；设置页统一表驱动渲染 Cursor/Gemini 等 ACP 卡片；`allModels()` 动态聚合 ACP 拉取的模型列表；`cleanEnv()` 在 macOS GUI 下经 `scutil --proxy` 自动继承系统代理；`checkBinary` / `openAgentApp` / `openExternal` 补齐跨平台兼容修复。
- **全 Agent 子代理统一排除独立日记任务（`src/readers.js`、`src/agent-ingestors.js`、`src/cursor-sessions.js`、`src/autolog.js`、`src/sync.js`、`src/delegation.js`）**：新增 O(1) `isSubagentSession()` / `subagentSids` 与 `cursorParents` 缓存持久化，修复 Claude Code 子文件误杀母会话问题，补齐 Codex / DSH / Cursor 全量父子标记；`CURSOR_HOOK_VERSION` 升至 `2` 并在启用监听时自动静默升级过期 `v1` Hook；`AutoLog`、`JournalSync` 与 `resolveHandoffs` 统一跳过子代理。
- **豆包工作跨端会话发现与 Muse 追踪收尾（`src/doubaowork-sessions.js`、`src/muse-sessions.js`、`src/readers.js`）**：豆包工作新增多 Profile / Windows `%LOCALAPPDATA%` 路径发现、V8 数值时间戳（Int32/Double）解析与按目录防碰撞会话键，`USAGE_CACHE_VERSION` 升至 `20`；Muse 新增 `watchMuseCache()` 文件监听、默认过滤主动推送消息（`museTrackProactive` + 多气泡回复链追踪）并将默认 `autoLogMinMinutes` 调为 `1` 分钟。

## 1.13.18

- **AI 自动回传日志视觉与格式升级（`src/journal.js`、`src/record-icons.js`、`src/styles/views/record-views.css`）**：
  - 简略模式记录的「任务」「结论」关键词改为 Markdown 加粗（`**任务**：…；**结论**：…`），并对历史未加粗记录在编辑/阅读视图中同步视觉加粗（不改写旧笔记原文）。
  - AI 结论行（含第 1 轮）去掉 `💬` 统一写为 `- 第N轮：…`（`❓` 提问行与 `💬 累计总结：` 保持原样），编辑与阅读视图将新旧格式的 `第N轮：` / `💬 第N轮：` 统一渲染为中性黑灰色圆圈数字 icon（`.ad-round-badge`）。
  - 任务行中的 `🤖` 在编辑与阅读视图中自动按 `^blockId` 前缀、`🔗` 链接、`⏱` 尾注与 `autoLogState` 推断所属 Agent，渲染为对应 Agent 的官方桌面 App 小图标（`.ad-agent-mark`，无法识别时保留 `🤖`）；解析层、折叠与四视图投影完整兼容新旧格式。

## 1.13.17

- **表驱动主力终端注册表扩展（`src/terminals.js`）**：将主力终端列表从 5 家扩展至 **11 家 + 自动**，新增 **cmux**、**tmux**、**Ghostty**、**WezTerm**、**Kitty**、**Alacritty** 支持，并补齐 Windows `wt.exe`/`cmd.exe` 回退；`tmux` 在 `auto` 模式下仅在检测到活跃 CLI 会话位于 `tmux` 内时命中（不抢占默认终端），支持 `tmux` 与 `WezTerm` 窗格级焦点切换；同步修复设置页终端快捷按钮（`openTerminalAt`）未读取 `cliTerminal` 的问题。
- **双语 README 切换与视觉升级**：默认 `README.md` 切换为英文正本并新增深色 Hero Banner，中文文档迁至 `README.zh-CN.md`，同步更新 Wiki 与安装脚本引用。

## 1.13.16

- **Antigravity CLI 会话追踪与内置 Gemini CLI ACP 委派**：支持追踪 `antigravity-cli` brain 会话，并为内置 Gemini CLI 启用 `gemini --acp` 后台委派与续聊。
- **Windows 兼容修复**：`execCapture` 改走跨平台 `spawnCli` / `killChildProcess`，修复 Windows 下执行 `.cmd` 报 `spawn EINVAL` 及定时器泄漏问题。
- **文档与 CI/发布流水线维护**：补齐英文 GitHub Wiki 页面与双语切换，在 README 明确第一阶段目标（Milestone 1：成为有效的 AI 上下文提供者），并将 GitHub Actions 升级至 Node 24 运行时。

## 1.13.15

- **新增 3 家内置 Agent 只读追踪（内置总数增至 17 家）**：
  - **Kimi Code**：只读解析 `~/.kimi-code/sessions/<wsHash>/<sessionId>/wire.jsonl`（v1.5 协议，支持 `KIMI_CODE_HOME` 与 `~/.kimi/sessions` 回退），联读 `session-meta/state.json`（自定义标题、归档状态、模型）和 `workspaces.json`，精确统计逐轮 Token 与工具调用，支持只读对话详情与桌面端唤起。
  - **豆包工作（Doubao Work）**：零依赖扫描 `~/Library/Application Support/DoubaoWork/Default/IndexedDB/chrome_doubaowork-chat_0.indexeddb.leveldb`（含 `.log` 与 Snappy 压缩 `.ldb` 块中的 V8 Structured Clone 会话列表元数据），支持唤起桌面端；严格不解密本地加密库 `sdk_storage`，Token 诚实显示「用量未提供」。
  - **Gemini CLI**：只读解析 `~/.gemini/tmp/<projectSlug>/chats/session-*.jsonl`（兼容旧版 `session-*.json`），支持 `$set` / `$patch` / `$rewindTo`、自动剥离 `<session_context>` / `<hook_context>` 注入块、精确统计 Token（含缓存与思考 Token），并支持终端 `gemini --resume` 续聊。
  - 同步 3 家官方/定制 128px 图标、本机 Harness 自动探测、macOS 菜单栏样式与中英繁文案；解析缓存版本 `USAGE_CACHE_VERSION` 递增至 `18`。
- **README 精简与 GitHub Wiki 体系**：中英文 README 明确核心定位「以 Markdown / 大纲 / 日记为正本的多客户端 AI 总控台 + 长期记忆闭环」，突出主流模型全覆盖与中文 Agent 客户端生态适配；将详细支持矩阵、按需依赖与已知边界迁入 `docs/wiki/`（7 篇完整用户文档）。
- **GitHub 自动化增强**：新增 `docs/wiki/**` 自动同步到 GitHub Wiki 的 Workflow（`sync-wiki.yml`）、结构化 Bug / 新 Agent 适配 Issue 表单模板与 Dependabot 周检配置。

## 1.13.13

- **支持 T3 Code（追踪 + `t3` CLI 委派 + 转发去重）**：只读解析 `~/.t3/userdata/statev2.sqlite`（支持 `T3_DATA_DIR` / `T3_STATE_DIR` 与 v1 `state.sqlite` 回退、逐轮 `turnTokenUsage`、工作树 `worktreePath`、子代理 `lineage` 与归档态）；支持经 `t3 thread start` / `t3 thread send` 后台委派与应用内续聊（未登记目录自动 `t3 project add`）；自动记日记时按 T3 Code 绑定表去重底层被转发的 Agent 会话，统一收录在 T3 Code 下不重复记录。
- **支持 Muse 分对话流只读追踪**：读取 `~/Library/Caches/ConversationCache/*.json`（换算 Apple `CFAbsoluteTime`、提取 `contentBlocks` 与 `optionWidget`），云端 VM 诚实显示「用量未提供」；支持按对话流多选追踪（默认追踪 `hatch-main` Main Chat，上限 `museMaxTracked = 5`），设置页提供勾选器；同步 T3 Code 与 Muse 官方图标、菜单栏配色与中英繁文案。
- **离线历史安全回放与白名单闭环**：新增命令 `安全：回放最近 30 天会话的工具调用并生成审计报告` 与 `安全：快速回放最近 7 天会话并生成审计报告`，基于 `security.js` 离线复盘 12 家客户端（含 Antigravity、DSH zstd）历史工具调用，自动降噪 `/tmp` 与常见构建目录，生成脱敏报告 `Agent Deck/安全审计.md`；支持在报告 frontmatter 修改 `days` / `agent` / `ignore_temp_noise` / `allowlist` 并自动同步到 ACP 实时护栏（明文密钥永不放行）。
- **按任务跨多会话 / 多 Agent 用量与活跃时长聚合**：同一任务块绑定多个 `🔗` 会话时，编辑器 pill/token 徽标合并展示总 token、去重真实活跃时长与会话数（`×N`），悬浮展示各 Agent 分项明细。

## 1.13.12

- **支持 MiniMax Code 客户端与 `mcode` CLI**：只读解析 `~/.minimax/v2/sqlite/runtime-state.sqlite`（支持 `MINIMAX_DATA_DIR` / `MAVIS_DATA_DIR` 与 `~/.mavis` 回退、v2 消息行与旧版消息回退、逐轮 token 与模型、工作区路径、归档与父子会话），支持本机自动探测（`MiniMax Code.app`、`mcode` CLI、`~/.minimax`）、`mcode acp` 后台委派与应用内续聊、终端 `mcode --session` 续聊及桌面端唤起；同步官方图标、设置页卡片、菜单栏配色与中英繁文案。
- **繁体中文（`zh-TW`）界面支持与日记整理布局优化**：补齐繁体中文语言包并增强日记分区布局与自动记录兼容。

## 1.13.11

- 手动重扫本机会话后整理今天的日记，并显示扫描和写入结果。旧日记里的自动记录可以跨天打开原会话，重扫期间保留跳转入口。
- 自动记录和绑定任务使用同一套起止时间规则。会话运行时，标题时段更新到刷新时间。会话停止后，结束时间取最后一条日志事件。
- 自动定位日记时读取 Obsidian 核心「日记」设置。修改设置后，下次定位即生效。与螺旋日程同时启用时，沿用它的日记分界。
- Dream 采集跳过私密笔记和排除目录，并提供供后续主题与用语分析复用的材料入口。

## 1.13.10

- **右键菜单里的默认模型名改成短写法**：`antigravity-default` / `dsh-default` 这类「不传模型参数、用客户端自己的默认」的占位符原来直接显示目录全名，标题会变成「委派（DSH · 不指定（使用 DSH 当前默认模型））」这种括号套括号。现在统一显示 `CLI 默认`：`委派（Antigravity · CLI 默认）`、二级菜单里也是 `DSH · CLI 默认`；真指定了具体模型时仍显示型号名。

## 1.13.9

- **编辑器右键菜单补上委派**：上一版只把委派放进四视图／阅读视图的行菜单，源码行右键仍只有 Pin 与记录操作。现在光标所在那一段（任务行、`💬`／`⏱`／`🔗` 回传日志、普通段落）右键就出 `委派（Agent · 模型）` 与 `委派并选择模型 ▸` 两项，和行尾纸飞机、视图行菜单共用同一份实现（`addDelegateMenuItems`）。

## 1.13.8

- **委派箭头跟着光标走，回传的日志可以再派出去**：箭头不再限定「列表项 + 任务关键词／记录前缀」——光标停在哪一段，行尾就出纸飞机，母块行、`💬`／`⏱`／`🔗` 回传日志、普通段落一视同仁；不带列表标记的段落整行当一项发（`paragraphBlock`）。同时修掉一个真 bug：箭头原先加在行首装饰之前，光标停在 `💬` 行上会抛 `Ranges must be added sorted by 'from' position and 'startSide'`，把整层编辑器装饰（箭头、状态药丸）一起打掉，看着就像「箭头没了，只剩钉子」。
- **四视图与阅读视图的行改成右键菜单**：表格／卡片／时间线／阅读视图的记录行去掉行内 📌，右键某一轮即出现 `Pin 为关键记录`／`取消 Pin`、`委派（Agent · 模型）`（直接按默认 Agent + 默认模型派）与 `委派并选择模型 ▸` 二级菜单（列出已启用 Agent 的启用模型，点哪项就派给那个模型的 Agent）。派发内容是该轮记录（连同子块），沿用原来的确认弹窗；编辑器源码行尾也不再放 📌。
- 设置里「列表项尾巴上的把手」更名为「段落尾巴上的小箭头」，说明同步改成段落口径。

## 1.13.7

- **`TOREVIEW` 关键词配色柔和化**：将 `TOREVIEW` 从高警示的红→黄渐变改为低饱和、清新的纯雾青色（`#6fa9b8`），图标颜色同步更新；因为 `TOREVIEW` 仅表示需要看一眼而未必需要决策，降低视觉打扰并同步联动螺旋日程块颜色。

## 1.13.6

- **非 macOS 平台菜单栏入口收口**：Windows / Linux 隐藏设置页中的「macOS 菜单栏」相关开关、快捷键、螺旋日程汇总切换与重启按钮，不注册 `open-menubar-panel` 命令，且 `MenuBarBridge` 彻底静默空操作（不调 `/usr/bin/pkill`、不写状态文件）；同步更新中英文 README 的 Windows 适配现状说明。
- **移除 CSS `:has()` 选择器**：将对话回放弹窗宽度与多选项设置行堆叠布局改为显式类名（`.modal.ad-conversation-modal`、`.ad-row.ad-row--stack`），消除 Obsidian 插件审核的 `:has()` 性能告警。

## 1.13.5

- **Windows CLI 兼容修复与三端测试全绿**（感谢 [@buaaflyaway](https://github.com/buaaflyaway) 提交 [#7](https://github.com/MatsuriMW/obsidian-agent-deck/pull/7)）：
  - **进程树清理与 `.cmd` 多行传参修复**：Windows 下 CLI 超时改用 `killChildProcess` 终止整棵进程树并重试清理临时目录，避免子进程占用目录导致 `EPERM`/`EBUSY` 覆盖真实超时错误；对经 `cmd.exe` 执行的 `.cmd`/`.bat` 包装脚本（`agy`、`qodercli`、`codebuddy`）压平参数换行，防止提示词在首行被静默截断。
  - **路径与可执行文件解析修复**：归一化 Windows 家目录反斜杠并忽略大小写，避免家目录被误识别为合法项目目录；裸名 CLI 查找在 Windows 上按 `PATHEXT` 优先匹配 `.exe`/`.cmd`/`.bat`（避免命中 npm 同目录的无后缀 POSIX 脚本）并回退至 `PATH` 查找。
  - **测试夹具与三端 CI**：修正 Windows 路径 URL 转换、Cursor 测试 `USERPROFILE`/`APPDATA` 隔离、平台 PATH 断言与 ACP `session/cancel` 并发轮询，Linux / macOS / Windows 三端 CI 全部通过。

## 1.13.4

- **本机 Harness 自动探测与界面降噪**：首次加载自动探测本机实际安装的 Harness/Agent（避免单装桌面聊天端 `Claude.app` 误启用 Claude Code），默认关闭未安装项并选出默认委派目标；支持在设置页和命令面板随时「重新检测 Harness」。设置页（委派目标、配置卡、公共终端、管理模型、来源与扫描折叠未安装项、`autoLogAgents`）、侧栏面板（Agent 卡片、最近筛选条、`AgentCardsModal`）、`DelegateOptionsModal` 与 `AutoLog` 统一过滤未启用项。
- **DSH 默认不指定模型与模型管理易用性修复**：DeepSeek Harness 默认使用新增的 `dsh-default`（不传模型覆写参数，直接沿用 DSH 客户端当前设置的模型；老库内置 DeepSeek 预设首次加载自动迁为 `dsh-default`）；各 CLI/ACP/Codex 桌面端 runner 支持留空/默认时不传模型覆盖；`@agent/` 二级菜单将 `*-default` 固定第一位，其余模型按调用次数从高到低排序。修复模型开关关闭（含当前默认模型）未保存或回弹问题，开关、分组内直接 `＋ 添加`（DSH `Provider route` 改为可选）及 `全部开启/关闭` 均即时保存，并为 Agent 配置卡加入「管理模型」直达入口。

## 1.13.3

- **AI 自动记录右键菜单重做**：把「Pin 为关键记录」挪到右键菜单第一位并去掉小钉子图标；新增「复制这一轮」（任务与结论 / 只复制结论）、「查看这一轮的原会话」、「跳到母任务」，以及带二次确认的「删除这一轮记录」。记录菜单项统一收进独立分区、排在 Obsidian 默认菜单项之前；解析不到原会话或旧版菜单 API 不支持分区时自动降级。

## 1.13.2

- **千问办公（QwenWork）2.x 会话追踪**：新版客户端把对话写进内置引擎的本地会话库，插件现在直接读取，会话、轮次、逐轮 token、模型与完整正文都能看到；旧版日志继续兼容。首条用户消息里由引擎拼进的工作区说明和工具清单会在显示时去掉，对话和日记只留你真正提的问题。
- **README 改版**：开头加入目录与三张功能介绍图，各功能段落只讲能做什么、怎么用；记忆库改为配 Base 表格截图。工程细节移出用户文档，安装与受限说明同步收紧。

## 1.13.1

- **跨平台 SQLite 与 Windows CLI 启动兼容**：新增 `src/sqlite.js` 跨平台探测 `sqlite3` / `sqlite3.exe` 替换各处硬编码 `/usr/bin/sqlite3`；`Delegator` / `CodexDesktopRunner` 在 Windows 下支持 `.cmd` / `.bat` 包装脚本拉起，并为 `CodexDesktopRunner` 补齐 `RunTrace` 闭环与错误脱敏；同步补齐跨平台测试夹具与 Windows CI 矩阵验证。
- **中英文 README 功能同步**：面向用户精简并补齐问答闭环与回复信箱、工作模式与高危权限拦截、子代理层级、管家中途看护、凭证引用保护及脱敏诊断导出说明。

## 1.13.0

- **Markdown 即 Harness 与 M1.1 上下文收口**：一文一条记忆库（`Agent Deck/记忆/*.md`、`记忆.base`、三列记忆看板与逐条审阅、`scripts/memory-query.mjs` 只读检索 CLI）；统一 `ContextBundle`「前稳后动」装配顺序保 KV Cache；消灭双链溢出/坏锚点/读失败静默丢失（超 3 篇改列路径、长文附后续章节行号目录），接入 `private: true` 与 `settings.delegate.excludedDirs` 隐私闸门，并支持未保存编辑器缓冲优先读取与单英文技术词/元数据召回补盲。
- **回复协议、回复信箱与派发草稿闭环**：支持 `❓ / ✍️ 答 / 💬` 三行一轮问答与 `^ad-q-*` / `^ad-a-*` 派生块号（注入前剥离）、最近 3 轮自动回灌、入站 12 行窗口自动捕获提问、非模态侧栏「回复信箱」与笔记内手写 `✍️ 答` 原地直发；新增「派发：先生成草稿」与载荷快照先富化再落盘。
- **更多 Agent、委派体验与运行护栏**：新增 Hermes Agent 与千问办公（QwenWork）追踪支持（Hermes 支持 ACP/终端委派）；确认框支持当次切换工作模式/沙箱、项目文件夹建议与预览草稿；支持 Antigravity ACP 自动允许与弹窗一键授权；新增子代理父子树展示、工作台管家中途看护（15 分钟无输出提醒）、目标→`task.md` Planner 与工作台总览。
- **生产四要素加固（Eval / Trace / Deploy / Security）**：
  - **Security**：API Key 支持 `env:VAR` 与 Vault 外 `~/.agent-deck/secrets.json`（`0600`）避免明文进同步盘；`autoApprove` 下新增 `evaluatePermissionPolicy` 对高危命令、敏感路径（`.ssh`/`.aws`/`.env`）与工作区外写删强制升阶确认；`openTerminalAt` 统一收口至 `openTerminal`，加固 AppleScript 转义与 Warp 独立配置名，并用 `path.join` 替换派发路径硬编码 `/`。
  - **Trace**：为每次派发生成 `traceId` 串联上下文解析、载荷快照、30 帧协议环形缓冲、权限决策与错误分类，脱敏落盘 `~/.agent-deck/traces/*.jsonl`（14 天滚动清理且测试期不污染本机）；新增「导出脱敏诊断报告」命令（`export-diagnostics`）。
  - **Eval & Deploy**：新增纯 Node 离线评测基准（`npm run eval`）与部署/体积/`ASSET_VERSION` 检查（`npm run check:deploy`），补齐 Linux / macOS / Windows 三端 CI 矩阵（含 `swiftc -typecheck`）。

## 1.12.2

- **侧栏「现在」新增「按状态」视图**：卡片头部的切换从「按项目 / 列表」变成「按项目 / 按状态 / 列表」三颗胶囊。按状态固定分「等你 → 待认领 → 在跑 → 异常」四档，空档不出卡片；已派发但还没有会话接手的任务单列「待认领」，不再混进在跑；组内仍按状态与最近活跃排序。状态组头只保留折叠与数量徽章（项目目录 / 工作台 / 停止本项目仍只在按项目视图里），「等你」和「异常」保留琥珀色描边；折叠记忆与按项目视图各记各的。`settings.ui.nowGroupBy` 新增 `status` 取值，旧的 `project` / `flat` 与默认值不变。
- **「在跑」徽章改用任务关键词的 DOING 红**：会话卡片的状态胶囊、按项目 / 按状态的「N 在跑」徽章与 Agent 卡片的「N 个在跑」从成功绿换成新增 token `--ad-live`（`#c8635f`，与 `keyword.css` 里 DOING / NOW / IN-PROGRESS 同一个红）；「完成」仍用绿色；在跑胶囊的呼吸脉冲保留，底色透明度由 14% 提到 20%，浅色主题下更实。

## 1.12.1

- **笔记项目优先于各 Agent 默认目录**：派发顺序改为「显式目录 → 笔记项目 → `delegate.<agent>.cwd` → 库根」，默认目录只在笔记认不出项目时兜底；关掉 `autoProjectFolder` 后仍按默认目录 / 库根。
- **项目登记不用先去设置页**：委派对话框认出笔记里的项目、但该项目还没登记目录时，会从最近追踪到的会话里给出建议（项目名 + 真实路径），点「使用并记住」立即登记；拖拽派发不弹窗，只在派发通知里提示一次。非日记的普通笔记同样适用。
- **非日记笔记的派发默认不重复进日记**：从非当天日记派发时，结论仍写回原笔记，但不再自动记进当天日记；需要时在「委派 → 项目文件夹」打开「非日记笔记的派发也记进当天日记」。旧的会话仍按原规则记录。
- **回写不再报噪音错误**：非日记笔记或分区标记坏掉时，同步流程跳过顶部分割线处理，不再抛「会话回写日记失败」。
- **不再派进错项目**：任务里的 `[[双链]]` / `项目 -> 标题` 前缀优先于笔记路径；笔记路径与任务提到的未登记项目冲突时，对话框以任务项目为预选并让你确认，拖拽派发先落库根并提示。修 `Agent Deck.md` 里写 wuxi 的任务被文件名带去 agent-deck 的问题。
- **取消 ACP 任务不再崩**：`timer.unref` 加类型判断，Obsidian 里取消 DSH/ACP 任务不再抛错。

## 1.12.0

- **按项目文件夹派活**：设置 → 委派新增「项目文件夹」（项目名 → 工作目录）。派活时按「显式目录 → 笔记里的 `[[双链]]` → 笔记路径段 → `项目 -> 标题` 前缀（兼容加粗与 🤖）→ 库根目录」解析，认出项目就换到该目录；派发一次后按项目名记住，失效目录跳过。委派对话框新增项目文件夹下拉并自动预选，项目工作台可切换；开关 `settings.autoProjectFolder`（默认开）。解析出的目录真的传给各 runner（`test/project-dispatch.test.mjs` 用假子进程验证 cwd），Claude/Qoder 继续用 `--add-dir` 把库带进去。
- **Codex 会话不再落到「无项目对话」**：Codex 桌面派发在 `thread/start` 前用 `project/list` 复用同目录项目，没有就 `project/create`（名为项目名 → 目录名），把 `projectId` 传给线程；项目接口失败时静默退回不带 projectId。scratch 目录、home、不存在的 cwd 不建项目，新建项目提示一次；开关 `settings.delegate.codex.project`（默认开）。
- **验证**：`npm test`、`npm run build`、`git diff --check` 通过（新增 `test/project-folders.test.mjs`、`test/project-dispatch.test.mjs`；`test/codex-desktop.test.mjs` 覆盖复用/创建/接口缺失/开关关闭/scratch 五条路径）。Obsidian 实机看过设置页项目行与委派对话框自动预选；真实派发一条到 `ad-e2e` 项目目录后，Codex `thread/list(projectId)` 能查到该线程，项目归组在 turn 之前完成并核对（本轮 Codex 账号撞额度，turn 未完成；测试线程/项目/笔记/设置已清理）。**Windows 未实测。**

## 1.11.0

- **💬 结论改写「最后的落点」**：`conclusionSentence()` 按「显式结论段 → 单段放得下就整段 → 从结尾往前找第一句不像客套 / 下一步的话 → 退回最后一段」取句，简略记录没润色成功时不再把回复开头 65 字当结论；`结论：` 这类字段名会去掉避免重复；润色 prompt 同步要求写落点而不是摘开头。标准记录仍只保留一句话（取收尾那句）。`❓` 的用户提问保持原规则。已有记录仍 append-only，不重算历史。
- **中断 / 额度不足的轮次会留下原因**：被用户中断的轮次记 `💬 结论：本轮被中断，没有结论。`，撞额度（402 / ACCOUNT_QUOTA / Insufficient Balance）的记 `额度不足，本轮未完成。`，并把会话状态从 `ERRORED` 改成 `HITLIMIT`；普通报错不受影响。这样日记里少一条结论时能看出为什么。
- **修两个真实问题**：① 同一个会话被模型换了标题后会被记成两条日记条目——现在 `findSessionTask()` 靠子行里的 `<!-- ad-turn:… -->` 会话标记认领（连同块号被 DONE 清掉的情况），建项前先按会话找，已记完的 DONE 条目不再重建；② 多步轮次的结论会串到上一轮——`startRound()` 换轮时清空 `lastText`，只有工具调用的轮次结论留空，不再把上一轮最后一句当本轮结论。
- **日记分区标记坏了会先问、再帮你修或重建**：点「整理日志」「现在整理一次」碰到分区标记不完整时弹窗：能补就问「帮我补齐分区」，补不回来（标记之间夹了正文）就问「帮我重建分区」（去掉标记按任务关键字重新归区，正文不删）；第一次还会说明整理靠隐藏标记和 `---` 分割线认分区。不确认就不动原文。另外新增 `DeepSeek CLI` 整理来源（走 `deepseek-ds` 包装命令：隔离配置目录 + keychain 取 key，不影响官方 `gemini` CLI）。
- **💬 结论分编码 / 知识问答两类**：润色让模型多输出一个 `kind`（这轮是改代码还是回答问题），编码类短记录（默认 65 字，写做了什么、什么状态），知识问答类可以长一些（默认 160 字，优先取「先说结论 / 推荐 / 所以 / 答案是」这类判断段，再退到结尾那段并带上上一段）。本地兜底 `conclusionKind()` 按「派活还是提问」判断，拿不准按 coding；同时把「没有验证的 / 顺带一句 / 下一步 / 要不要我…」这类段落排除在结论之外。两个长度可在「记录 → 日记与归档 → 💬 编码类结论字数 / 💬 知识问答结论字数」调。
- **自动调用 API 前先问一句**：API 会算钱，自动整理 / 每轮润色 / 累积合并总结真要调用 API 时先弹系统对话框（macOS `display dialog`，按钮「允许 / 这次不用」，60 秒无人应答＝不用；其它平台与应用内兜底用 `ApiConsentModal`）。同意后 30 分钟内不再问，拒绝后同一窗口内也不再问（都只存在进程内，重启失效）；「现在整理一次」「测试连接」「生成计划」「立即做梦」这类手动操作不问；定时 Dreaming 与自动生成块号同样受这个问询约束（拿不到授权就跳过）。开关「记录 → 日记与归档 → 更多设置 → 用 API 前先问我」（`settings.autoLogApiConfirm`，默认开）。
- **整理来源可自动换备用**：新增「主来源不可用时换备用」（`autoLogFailover`，默认关）、「备用来源」（`autoLogBackupProvider`：自动挑下一个已登录 CLI / 指定 CLI / 自填 API）与「撞限额后冷却（分钟）」（`autoLogCooldownMin`，默认 `30`）。主来源撞限额、超时或起不来时换下一个来源，最多两家，都问不到才退回「会话标题 + 本地结论」；冷却期内跳过撞墙的那家并优先上次成功的来源。macOS 已通过 `npm test`、`npm run build`、`git diff --check`，并实测 agy 撞限额后自动切换到 qodercli；Windows 未实测。

> 平台：macOS 已通过 `npm test`、`npm run build`、`git diff --check`，并在 `马自立` Vault 实测 failover、DeepSeek 整理、分区修复弹窗与设置页；Windows 未实测。

## 1.10.7

- **看板细节修复**：无块号同名卡片的 pin 改为按文档顺序生成唯一 key（`title:...#1` / `#2`），避免置顶时两张同名卡一起被 pin；旧 `title:` pin 仍兼容，新 pin 时自动迁移；列内滚动位置在刷新/重建时保留，批量删除确认计时器随看板销毁清理。macOS 已通过 `npm test`、`npm run build`、`git diff --check`，并实测同名卡只置顶一张；Windows 未实测。

## 1.10.6

- **看板回归修复**：子组模式下的子卡补上 `subBoardKey` / `childCardCount` / `childDoneCount`，恢复 `↳` 下钻与 `0/2` 计数；镜像卡未解析到源笔记时拒绝改状态，解析成功后按 `^blockId` 在源笔记重新定位，避免行号过期改到别的任务；看板 widget 签名补 `endLine` / `hasLink` / `mirrorTarget` / `childDoneCount`，源笔记插行或新增链接后不再复用旧 DOM 造成插入点错位；选择标识加入当前行号，同名无块号卡片不再一起被勾选/删除；镜像卡改为不可拖；备注改为完整 Markdown 渲染 + 4 行高度截断，避免在 `**` / `[[` 中间截断；快捷新增、行内改 Agent、拖拽写入与设置保存失败统一提示，不再 unhandled rejection。macOS 已通过 `npm test`、`npm run build`、`git diff --check`，并实测子组下钻、重复标题选择、长备注 Markdown 截断；Windows 未实测。

## 1.10.5

- **分形看板列高收敛、置顶、批量、右键菜单与 Markdown 卡面**：列高按渲染后的卡片高度动态封顶（常规约露 3 张，整列前 4 张都能放进同一高度预算时露 4 张），其余在列内滚动；拖到卡片上/下半区分别插入前后，拖到列空白处排到列尾；单卡 `📌` 或批量置顶只改投影顺序（`settings.taskBoardPins`，不动 Markdown，取消后恢复文档顺序）；卡与列头复选框支持批量改状态、置顶/取消置顶、删除整卡子树（含记录与子项，二次确认、编辑器可撤销），镜像卡只参与置顶。卡片右下角操作按钮移除：单卡「正文 / 停止 / 派发」与多选后的「改状态 / 置顶 / 删除 / 清空」自动进入右键菜单（删除走二次确认子菜单），顶部「派发 TODO」与批量操作栏保留。卡面标题与最新结论改为 Markdown 渲染（加粗、行内代码、双链/外链可点；点标题空白仍回大纲定位），标题保留 `titleMarkdown` 而 pin 标识/兄弟上下文继续使用纯文本。macOS 已通过 `npm test`、`npm run build`、`git diff --check`，并在 `马自立` Vault 临时笔记实机验证列高、滚动、拖拽、置顶、批量状态/删除、右键菜单与 Markdown 链接；Windows 未实测。

## 1.10.4

- **自动会话记录默认打开、扫描间隔 30 秒**：`DEFAULTS.autoLog` 改为开、`DEFAULTS.pollSeconds` 由 `60` 改为 `30`（`scheduleScan` 兜底值同步）；`onload` 用一次性标记 `settings.defaultsMigratedAutoLog` 把老库也迁到新默认，之后用户手动改就尊重。
- **当天日记缺失时按模板创建**：确有会话要写而当天日记不存在时，经 `plugin.ensureNoteFile` 按 Obsidian「日记」核心插件的模板建笔记，模板变量 `{{title}}` / `{{date}}` / `{{time}}` / `{{date:…}}` / `{{time:…}}` 按「模板」插件的日期时间格式替换，无模板则建空文件；AI 分区骨架仍交给 `placeBlock`，没有要记录的会话不建笔记。
- **AI 自动记录只追最近的活动**：新增「首次记录最近多少轮」（`settings.autoLogFirstRounds`，默认 `10`）；第一次接入某个会话 / Bot 只补最近 N 轮，之后同一个会话只跟当天产生的轮次（按「日记日期分界」，跨日延续也按今天），更早的历史不再写回笔记。「见过的会话」记在 `settings.autoLogSeen`（180 天懒清理、封顶 2000 条，老库从 `autoLogState` 播种）；自动建项（`src/autolog.js`）与 🔗 回写（`src/sync.js`）同规则，已有笔记内容不裁剪。
- **任务关键词的配色与图标（与 Logseq Style Tasks 一比一）**：编辑器与阅读视图给所有任务关键词上色并带 `tsq-ico` 图标，完成/归档态文字与切换关键词时的动画都与 TODOseq 一致；AI 自动记录即使 `DONE` 也不加贯穿删除线，手写任务照旧。TODOseq 在管配色或图标时按层让位，避免重复渲染；开关在「记录 → 日记与归档 → 关键词配色与图标」。
- **首次安装把面板放进右侧栏并展开**：`openPanelOnce()` 在 `settings.viewOpened` 尚未置位时，除放入右侧栏外再展开右侧栏，新库装上就能看见；已装过的库不动。
- **README 增加「合并成组（Group rows）」效果图**：中英文 README 在对应小节各插一张居中截图。
- **性能**：轮次窗口的当天过滤改为 `startOfDay` 毫秒比较（2000 轮 0.355 ms → 0.039 ms）；「见过的会话」查询提到逐会话循环外；阅读视图关键词标记先做廉价预筛；两条关键词 ViewPlugin 在 80 行可见范围各约 0.8 ms。

## 1.10.3

- **大纲「跳到母块」与「合并成组」**：新增「跳到母块（`Mod+Alt+ArrowUp`，连续按逐级向上）」「跳到最上一级的顶格母块（`Mod+Alt+Shift+ArrowUp`）」与「合并成组（Group rows，`Mod+Alt+ArrowDown`）」命令，并在编辑器右键菜单提供「合并成组（Group rows）」；跳转停在行尾 `^blockId` 之前，遇到顶格段落或标题即视为边界；合并成组按选区覆盖块（含各自子项）的最浅缩进在上方新建空母块、把选中块整体降一级，遵循 Obsidian `useTab` / `tabSize` 设置，光标直接落在新母块输入位。
- **多选块批量调整任务状态**：支持拖拽框选、跨层选区与多光标选区，按所选最浅根列表项去重（跳过 `💬` / `🔗` 等内部记录行与子项）；一次事务原子更新含关键词任务、无关键词普通列表项（不误吞 `API` 等大写正文词）与 `[ ]` / `[/]` / `[x]` / `[-]` 复选框，支持单步撤销，并正确维护 AI 条目的 `manualTaskStates` 人工锁定与恢复自动跟随、清理 `DONE` 内部块号；命令面板「批量调整选中块的任务状态…」、编辑器右键菜单「批量调整 {n} 个块的状态」与多选时直接点击状态徽章三个入口。
- **工作台管家 Agent（Steward）波次收口**：项目协作工作台新增管家配置与「自动续派管家生成的后续 TODO（最多 2 轮）」开关（持久化 `settings.projectTeams.stewards`），派发后记录持久化波次 `settings.workbenchWaves`；共用 Delegator 钩子与扫描同步队员（含 `handoff` 会话）状态，全员收口后自动插入「🧭 管家汇总与推进」子卡并携带队员产出与项目上下文派发给管家，解析结构化决策更新父任务与队员状态并把后续 `TODO` 写回分形看板（自动续派上限 2 轮）；分形看板顶部提供实时管家状态栏与「立即汇总 / 停止管家 / 取消管家 / 重试汇总」。
- **整理日志只调整顶格 AI 记录块**：`planJournal` 与上方收编仅处理顶格（无前置缩进）的 AI 记录块，任何缩进条目（手写分组下的 AI 记录、嵌套 AI 子项或挂在任务下的记录）原位保留、不拆散也不触发散落提醒；缩进在 AI 父项下的开放子任务同时阻止父块被归档误翻 `DONE`。

## 1.10.2

- **自动记录复用阻塞与待查看关键词**：`AutoLog` 不新增关键词，复用现有 `AGENT_KWS`；当会话处于 `needs-approval` / `error` / `limit` / `queued` 时分别记录为 `NEEDOK` / `ERRORED` / `HITLIMIT` / `QUEUED`，模型判定整件事完成（`done: true`）且闲置时切为 `TOREVIEW`，正常停顿保留 `PAUSED`；会话恢复运行后自动切回 `DOING`。

## 1.10.1

- **项目聚合隔离与子代理归属继承**：按规范化工作区根路径分组（合并 `/.claude/worktrees/...` 同时隔离不同路径下的同名目录，仅同名碰撞时在展示名附加区分父目录）；带 `parentSid` 的子代理（如 DSH `default-workspace`）通过 `parentSid` / `parentCwd` 继承母会话项目，不再落入「独立会话」；补齐 `/Codex/YYYY-MM-DD/...` 多级临时目录识别，递增 `USAGE_CACHE_VERSION = 12` 与 `SUMMARY_VERSION = 3`。
- **DSH/Codex 子代理状态收口与「等你」列表降噪**：DSH `turn/end` 与 Codex `task_complete` 在子代理（`parentSid` / `delegationDepth > 0`）正常结束时标为 `done`、`aborted` / `turn_aborted` 标为 `cancelled`；侧栏「现在」、「最近的会话 → 等你」及 macOS 菜单栏等待计数排除子代理与超过 30 分钟的历史正常结束会话，保留 `needs-approval`、`queued`、活跃任务与近期主会话等待。
- **工作台预设、Prompt 剥离与英文记录兼容**：新增「深度研报小队」与「深度写作小队」预设；委派上下文、双链摘录与同看板分工自动剥离内部 `^ad-*` 与 `<!-- ad-* -->` 标记；AI 记录视图与功能示例补齐英文 `Round N: Task: ...; Result: ...` 解析。

## 1.10.0

- **按项目聚合的多 Agent 进程管理**：侧栏「现在」默认按工作区项目收拢多 Agent 活跃会话（纳入 `run`、`wait`、`needs-approval`、`error`、`limit`、`queued` 状态与未就绪委派任务），支持一键打开项目目录、直达项目工作台、批量停止本项目活跃任务与切回「列表」；「最近的会话」新增「按 Agent / 按项目」分组切换。
- **项目协作工作台（小队预设、AI 副驾拆解与并发派发）**：新增 `ProjectWorkbenchModal`（侧栏入口、命令面板与任务操作菜单均可唤起），内置三套协作小队预设并自动避开已禁用或撞限额 Agent，支持调用整理模型或本地规则将目标拆解为可编辑子任务草案（预分配独立 `^blockId` 并归入日记活跃区），确认后多 Agent 并发派发并自动打开目标笔记。
- **CM6 原地分形看板（阶段 A / B / C）**：包含 2 个以上直接子任务的父任务行尾提供 `看板 N` 原地切换，支持 **按状态分列** 与 **按子组分列** 双视图、嵌套子卡无限下钻聚焦（Zoom + 面包屑）、顶栏进度条、快捷新增子卡（`+ 子卡`）、行内切换 `@agent`、跨列/跨组拖拽子树及单卡查看正文/停止/派发；委派自动解析 `[[双链]]` 笔记与同看板兄弟分工上下文；支持 `![[笔记#^blockId]]` 只读镜像卡投影与回写源笔记，同时在 Dashboard 统计与 Dreaming 记忆提取中排除镜像行以防重复计数。
- **新版功能交互示例笔记（首次升级自动打开）**：升级安装 `1.10.0` 后首次启动会在库内生成并打开纯 Markdown 模拟示例笔记（`Agent Deck/功能示例-1.10.0.md` / 英文 `Agent Deck/Welcome-1.10.0.md`），同屏预置可交互的原地分形看板（含子组 Zoom 与同笔记镜像源跳转）以及表格 / 卡片 / 时间线 / 大纲四种 AI 记录模拟视图（不绑定真实 CLI 会话、不影响统计），并可通过命令面板「打开 1.10.0 新功能示例笔记」随时重开。

### 演示素材与验证范围

| 顺序 | 截图 | 展示范围 |
| --- | --- | --- |
| 1 | [小队与可编辑草案](assets/project-workbench.png) | 本次在真实 Obsidian 中打开工作台并点击「按小队快速拆分」，展示角色、草案及确认入口；随后取消，未写入或派发。工作目录字段为展示值。 |
| 2 | [标准 Markdown 大纲](assets/fractal-board-outline.jpg) | 复用现有素材，展示任务层级、负责人和原地看板入口。 |
| 3 | [按子组分列看板](assets/fractal-board-kanban.jpg) | 复用现有素材，展示阶段列、进度、操作入口和镜像角标；不作为镜像目标解析或回写成功的证据。 |

- 本次补拍覆盖 macOS、中文、浅色主题，截图时已加载插件版本为 `1.9.11`；未调用模型、写入任务或启动 Agent。截图为本地演示材料，不用于判断 GitHub Release 发布状态。
- 多 Agent 并发默认后台策略仍待确认；Obsidian 拖拽与状态回写以同看板专门验收结果为准，截图不替代交互验收。Windows、英文及深色主题未在本次实测；阅读视图仍呈现大纲。
- 截图会话的错误缓冲含 Obsidian 内部 `TypeError` 与 `NoteGraphError`，来源及与工作台的关系未定位，不能宣称整库无报错。

## 1.9.11

- **Grok Bot（Sand）桌面端会话追踪**：新增 Grok Bot（`com.anysphere.sand`）只读追踪集成，读取本地 `sand-client-persistence` 中的对话与 Bot 列表；可在设置「记录 → 来源与扫描」的 **Grok Bot** 卡片内按 Bot 多选勾选追踪范围（默认全不选、隐藏 Bot 默认折叠），云端沙箱无本地逐条 token/模型时显示「用量未提供」且不做估算；自动记录标题统一为 `Bot名 -> 实际生成标题`，并在超过设定的无新对话时长（`autoLogGrokBotDoneMinutes`，默认 120 分钟）后自动标为 `DONE`（同日再续聊则新建活跃块）。
- **AI 记录规则层（`recordRules`）与母块标题加粗**：所有 AI 自动记录与快捷绑定新生成的母块标题默认自动使用 Markdown `**标题**` 加粗显示（不重复包裹 `****`，已存在或用户改过名的标题及子块保持不变）；在「设置 → 记录 → 日记与归档 → 更多设置 → 记录规则细则」开放母块标题加粗、项目 / Bot 名前缀、起止时间段、标题最大字数与 Grok Bot 自动 DONE 时长配置。
- **工程整理**：修复 `formatAutoTaskLine` 关闭起止时间段时的次轮回写、`mergeTasks` 合并 AI 行重复拼接 `🤖` 前缀、委派子项加粗隔离，并完成跨模块公共逻辑去重与 CSS 分层精简。

## 1.9.10

- **Claude CLI `env` 认证修复（#4）**：`runClaude()` 将 `--setting-sources` 由 `project` 调整为 `user,project`，使配置在 `~/.claude/settings.json` `env` 中的 `ANTHROPIC_AUTH_TOKEN` / `ANTHROPIC_BASE_URL` 等凭据可在无头整理与 Dreaming 子进程中正常加载；同步更新 `JOURNAL_PROVIDERS.claude.loggedIn` 探测逻辑，识别 `env.ANTHROPIC_AUTH_TOKEN` 与 `~/.claude/settings.json` `env` 中的认证字段，避免自动挑选模型时误判未登录。
- **AI 记录按视图与多格式导出**：顶层 AI 自动记录母块的视图菜单内新增「导出」子菜单，支持按当前视图（大纲／表格／卡片／时间线）导出展开后的 PDF 与独立 HTML（保留时间线时间戳与手写附注），新增无损 Markdown (`.md`)、结构化 JSON (`.json`)、UTF-8 BOM CSV (`.csv`) 文件导出，以及复制为 Markdown、Markdown 表格、纯文本与 JSON 以便数据复用。

## 1.9.9

- **协作回顾 Dashboard 增强**：新增「24 小时作息与并发」时段活跃柱状图、多会话并发统计与最活跃时段提示；新增「模型分布」统计表（Token、问答轮次、轮均 Token、缓存命中率、活跃耗时与会话数），支持点击联动筛选并纳入简报导出。
- **Agent 图标与项目投入多维排序**：Dashboard 中「Agent 分布」、模型与项目明细列表、记录明细统一改用 Agent 官方图标（`agentIcon`）；「项目投入」新增按 `Token / 耗时 / 会话 / 名称` 与「顺序 ↑ / 倒序 ↓」切换及表头点击排序。
- **AI 自动记录与日记视图持久化**：AI 自动记录按零点分割跨日对话并精简时间显示与口语冗余；AI 记录母块支持大纲／表格／卡片／时间线多视图持久化切换、行内展开深层子块与任务正文干净导出（`Agent Deck` 导出动作），归档对话自动标记对应任务完成，对话弹窗采用 `.ad-modal` 设计语言并生成语义化归档命名。
- **Dreaming 采集范围与模型联动**：修复 Dreaming 执行链路，默认跟随「AI 自动记录」的模型与 CLI（支持独立覆盖），并支持在设置中控制「Dreaming 采集范围」（仅采集含 AI 自动记录的条目，或包含全部日记与任务）。
- **无环架构重构与可扩展底座**：新增统一无环模块 `runtime-guard.js`、`agent-registry.js`、`harness.js`、`dream-entries.js`、`outline.js`（只读 Markdown 大纲与双链解析原语）、`agent-ingestors.js`（可扩展日志解析注册表）与 `delegation-runners.js`（可扩展委派 Runner 注册表），进一步厘清计算（`analytics.js`）与视图（`dashboard.js`）职责边界。
- **文档与结构图**：在 README 与设置「关于」页补充核心信息流转与 Agent 协作 Mermaid 结构图，补充 GitHub Issues／Roadmap 反馈入口，并整理 WorkFlowy 分形看板与 Dashboard 任务闭环演进方向。

## 1.9.8

- 新增 Cursor 桌面端（3.30.14+ Hooks）只读追踪与增量扫描；对话视图与归档包含工具调用时间线及折叠输出，并在设置页提供 Hooks 安装与清理入口。
- 后台任务回答不超过 500 字直接完整回写，超过时保存至 `Agent Deck/Answers/` 完整问答文件并移除行尾状态 pill；不再调用额外总结模型，普通会话结论默认 350 字并保留自定义值。
- 精简设置页面为 5 页、收拢低频开关至「更多设置」，新增主力 Agent 引导与 macOS 菜单栏状态同步。
- 日记「整理日志」默认按「正在做 / 还要做 / 已完成」固定分区边界重排，仅作用于 AI 记录条目（非 AI 手写条目与区外笔记保持原位不动），并增强分区隐藏注释在实时预览误编辑后的容错与自动恢复。
- 修复 Obsidian 原生点击折叠与 AI 记录条数控制、`logseq-style-fold` 冲突导致的闪回问题；AI 自动记录在工作区下默认带上项目名前缀。
- 侧栏「最近的会话」支持 `7 天 / 30 天 / 120 天` 切换、全部视角同 Agent 默认叠放、30 张上限控制及折叠顶部横条时的视口锚定防跳动。

## 1.9.7

- 任务与结论摘要中的长网址、文件路径使用可点击的 `[🔗](完整地址)`。已有清楚的链接文字保留；缩短摘要时保留完整目标，带空格和括号的路径可正常打开。详细摘录和原始对话归档保留原文。
- 修复 AI 自动记录条目 token 显示消失：只有螺旋日程确实表示同一会话且提供相应 token 时才让出显示；否则由 Agent Deck 显示 token 数字和数据库图标。补齐不活跃会话的 token 显示值，沿用输入加输出、缓存另计的口径。

## 1.9.6

- 用户修改的 AI 块标题按原文保留，包括双空格、页面链接和时间样式文字；暂停、完成、会话回写和整理不再重新清洗或概括标题。
- 修复 Codex 确认选项的内部回传标签进入日志：提取可读的确认答案，忽略空回传；重新解析旧缓存，并只修复有来源标记且未被单独复用的异常任务字段。
- 设置新增「实验功能」页，AI 协作回顾 Dashboard 默认开启。关闭时隐藏侧栏入口和打开命令、关闭已打开的回顾页；保留统计数据和项目归属，重启后沿用选择。
- 新任务块号采用 Agent 前缀、英文任务短名和短尾码；复用已配置的整理模型命名，改标题、切换模型与旧记录不换号。编辑与阅读界面隐藏内部标识，DONE、会话归档及整理已完成日志时自动清理，保留会话链接、手写内容和代码示例。
- 验证 Qoder 本机后台委派、同一会话终端续聊、轮次追踪、结果回写和原文归档；修复完成条目标识清理后的重复记录与归档重试兼容。
- 新增独立「AI 协作回顾」Dashboard，优先展示 GitHub 风格的每日 token 热力图；颜色随用量加深，可点击日期查看当天记录。侧栏面板新增回顾入口，命令面板可直接打开。
- 支持最近 7／30／90 天、一年及自定义日期；汇总输入、输出、缓存读取 token、去重活跃耗时、会话数与活跃天数。沿用日记分界，缺少来源数据时不作估算。
- 项目投入按 token 排名；匹配日记条目的页面链接、标题、目录和重复关键词，支持页面别名。重名／冲突保留未归类，可按会话更正并恢复自动识别。
- 记录明细可返回来源日记块、项目页面和原会话；已归档会话仍参与回顾。统计使用已保存的每日会话用量，避免把跨日会话的累计值重复分摊。
- 来源读取按文件缓存，优先使用未保存的编辑器内容；仅回顾已有数据，不改写日记，不调用外部模型。

## 1.9.5

- 总结模型阅读完整回复，分别提炼“结论、改动、未完成”。约 240 字是篇幅目标，不再截取回复开头，也不在生成后硬截断总结。
- 沿用记录设置中的整理模型／润色模型，额外调用一次。完整原文先保存，总结完成后再合并到最新日记，不占用日记写入队列。
- 总结失败时保留原文链接并显示“总结暂未生成”；之后随扫描重试，至少间隔 60 秒。相同回复的并发请求共用调用，成功总结缓存复用。
- 任务完成与后续会话扫描共用总结入口。已有手写内容和已保存历史保持原样。


## 1.9.4

- 委派只保留桌面端、后台执行和终端交互。对话窗口用于查看和保存正文，后续对话回到各 Agent 的客户端或终端。
- 后台任务在日记中写入最多约 240 字的进展／结论，并自动链接完整对话笔记。原文保存在 `Agent Deck/Conversations/`，保留代码、换行和长文本。
- 同一篇笔记的绑定、结果与归档链接按文件排队，写入时合并最新内容。自动整理等待模型期间的手写内容也保留。
- 运行时显示动态指示条和耗时；后台任务不显示估算百分比。完成或失败后保留本轮耗时。
- 补充 Qoder 和 WorkBuddy 的 CLI／桌面会话边界，移除接入原则中的插件内续聊要求。


## 1.9.3

- 新增 OpenCode 与 Qoder 委派及插件内续聊：OpenCode 支持通过 `opencode-cli acp`（或 `opencode`）后台委派、插件内同会话续聊与终端交互；Qoder 支持通过 `qodercli`（`-p -f stream-json` / `-r <sessionId>`）后台委派与插件内续聊、桌面客户端交接和终端交互。
- 统一所有 AI 自动写的任务行标题格式为 `任务状态 + 🤖 + 开始对话时间-最后一次对话时间 + 总结标题`（例如 `- DOING 🤖 14:52-15:52 调整 Agent Deck 侧边栏面板`），覆盖自动记日记、拖拽会话建项、状态切换、会话回写、子会话／side chat／subagent 子块与整理日志；自动剥离原始路径、URL 与口语前缀，提炼简短总结标题。
- 修正 `manifest.json` 与 `package.json` 的插件描述（移除冗余的 `"Obsidian"` 一词），符合社区插件市场审核要求。

## 1.9.2

- 设置页重组为 **委派、记录、Dreaming、关于** 四页：Models 并入委派页内的“管理模型”，Agents 的追踪设置并入记录页。
- 同一个设置只保留一个编辑位置：全局默认委派目标唯一；每个可配置 Agent 的默认模型与推理强度各保留一处编辑入口；合并重复的菜单栏重启与螺旋日程历史导入入口，按作用范围区分“委派任务回写”与“自动会话记录”。
- 模型目录的保存（⌘S）与放弃只作用于目录项（启用、置顶、排序、自定义模型），不会覆盖委派页刚修改的默认模型或强度；兼容并自动迁移旧版默认配置。
- OpenCode 与 Qoder 使用客户端应用图标。

## 1.9.1

- 新增 OpenCode、Qoder 桌面版会话追踪、任务绑定、日记回写和正文归档；两者暂不支持委派与插件内续聊。
- 重排全部六个设置页，统一文字左对齐和控件列起点，收紧页边距、分区和行距，精简说明；适配窄窗口及深浅色主题。Models 和委派展示全部 7 个 Agent，未接入功能显示简短状态。
- 默认“每轮记录”补齐第一轮至最新已完成轮次，按最新到最早排列；同轮提问、结论与步骤一起移动，保留已有正文和子任务。
- 修复不同会话共用 UUID 时间前缀时的任务块号冲突；查找绑定优先使用完整会话链接。
- 整理日志新增默认快捷键 **Ctrl+Alt+L**，在“关于 → 常用操作”排第一。

## 1.9.0

- AI 回复可作为母块继续编辑、添加子任务或再次委派。委派携带祖先链正文、续行和当前子树，不包含兄弟分支；新会话保留已有 AI 记录作为上下文。
- 后续回传保留用户修改、嵌套委派和旧累计总结，保护改写的任务标题与用时记录，避免父子任务互相覆盖。
- 简略日志将任务和结论浓缩为关键词或短语，合成一段；收起时最多显示三行，展开可查看完整记录。已有历史保持原样。
- Models 的 Agent 分区支持手动折叠和展开。隐藏或关闭 Agent 时自动折叠，恢复显示时自动展开；置顶模型排在所属分区前面。
- 设置选择按钮统一使用强调色底和勾选标记，适配深浅色主题；修复部分单选项点击后仍显示旧选中状态的问题。

## 1.8.0

- Agents 自动切换布局：1–3 个显示详细横条，4 个及以上显示紧凑卡片；按钮收拢到更多菜单，主力星标保留。
- pin 始终置顶；未 pin 的运行中 Agent 优先，同级保留手动顺序。支持管理卡片、持久化排序／置顶／移除，关闭追踪后隐藏，可从设置恢复。
- Agent 扫描默认补读本 Agent 最近七天有更新的会话，保留旧历史，重复扫描不重复累计 token。
- 整理引导改为首次四条散落 AI 任务、之后每新增四条再询问；全局每天最多两次，跨日和重载保留累计。同一任务的子记录不另计数，确认后才整理。
- 内置中英文整理模板，默认跟随界面；支持自定义分区标题与六种顺序，兼容自动记录、归档和模板切换，保护任务、问答、手写内容及围栏代码。
- 简化 AI 记录显示方式说明，重新组织关于页，README 开头补充早期迭代说明与 Issue／邮件反馈入口。
- 下一步预告：OpenCode 支持（后续开发计划）。

## 1.7.1

- “动手前先确认”改名为“委派附加要求”，默认仅在关键问题不明确时提问，信息充分时继续执行与验证；保留自定义正文。
- 设置页分行解释简略、标准、详细的内容范围与适用场景，开发日志推荐详细＋每轮记录。
- 切换“最新进展”只限制本次新增的轮次，不覆盖或删除已保存的提问、结论和步骤；详细程度仅作用于之后新开始的轮次。

- 委派确认弹窗移除左侧重复的发送／取消快捷键说明，只保留右侧按钮；保留发送聚焦与原有键盘操作。
- 更新中英文 README：补充自动记录用于每日回顾、任务续接、开发记录、检索结论和长期记忆的具体用法与保留范围。
- 同步本地安装说明，修正暂停默认值与 Antigravity 模型选择说明；一并发布下列 1.7.0 本地已有功能和修复。

## 1.7.0

- 点击任务状态关键词切换状态，替代打开 Query；常用与其他状态分组，菜单移除 TODOFORAI／TODO4AI／TODO2AI／TODOTOAI／NOW 五种别名但保留旧笔记解析。人工选择后锁定该任务的自动状态改写，保留内容记录，可恢复自动跟随。
- 日志详细程度区分为：简略仅一句结论、标准一问一答各一句、详细较完整问答摘录与可用步骤。设置变更只作用于新开始的轮次，历史已保存记录不重写。新轮次使用隐藏的会话标记区分多会话，保留用户／AI 证据角色供开发日志与 Dreaming 使用。

- 螺旋日程的进度行能打开同一会话时，隐藏展开记录里的重复 🔗 入口，保留绑定原文；无匹配进度、多个会话或阅读视图没有进度行时保留链接。备用链接不再禁用点击。

- 修复用量／解析缓存的并发保存：写入期间的新变化保持待保存，失败可重试，唯一临时文件避免覆盖；卸载快照提交后，旧的执行中与排队写入不能覆盖新实例的数据。
- 隐藏的面板延迟 DOM 重建，恢复可见、调整尺寸或切回标签时刷新；代码块里的示例任务不再生成 AI 折叠控制，选择默认展开时累计总结也遵循该设置。

- 启动注册不再等待 usage.json 和解析缓存，改到布局就绪后恢复；卸载时取消延迟任务，恢复途中卸载也不会再启动扫描。
- 任务行绑定映射复用一次会话快照与共用的缩进解析；扫描后更新状态，即使笔记没编辑也不会一直显示旧 pill。移动光标复用 AI 记录装饰，不再每次重解析整篇笔记。
- 修：缓存只存最后 10 条消息，重载后重算会漏掉调用与 token；改为完整保留计数所需消息，同时恢复等待会话的显示状态。缓存版本升到 4，首次会后台重建旧缓存。
- 面板普通刷新复用解析缓存；完整重算仍使用「重新计算全部历史」。

- AI 记录默认组合改为“每轮记录＋最新一条结论”。记录颗粒度、文字详细程度与显示范围独立；新增最新三条，最新一／三／五条都按 AI 结论计数，提问等明细在“更多”展开后查看，DONE 遵循同一规则。已有个人设置保留。
- 修：默认展开模式手动收起仍显示全部；详细模式遗漏首轮提问；原生折叠清理扩展没有接收 refreshEffect，界面刷新时可能抛错。

- 修（整理日志）：装了 done-to-top（任务归位）时，新记录被它的 `addBlock` 放到 `## 已完成` 上面，而整理只认区域里的块，这些 AI 记录就永久留在框外、已完成区永远落后一截。现在有 AI 区域时不再把放置交给 done-to-top，一律写进区域；没有区域时才用它的分区。
- 修（整理日志）：`- ---` 是 done-to-top 的分区线，整理会把它当「旧的手写分割线」删掉，把它的分区拆散。现在不删。
- 修（整理日志）：框外由本插件写下、但跑到区域上面的 AI 块（带 `^ad-` 编号、`🤖` 开头或有已追踪会话），整理时收进区域一次；框外的手写内容一点不动。
- 新：`## 已完成` 按对话轮数从多到少排，同轮数保持原文顺序。
- 修（整理日志）：journal-tidy 写的 `- 🤖 Agent 记录 · N 条` 分组容器没有状态关键词，之前被当成「进行中」整块搬走，里面已完成的记录也就进不了 `## 已完成`。现在容器里的记录全是 `DONE` 就整块进已完成，还有没做完的就整块留在进行中，子块不拆散。
- 修：记录块被 Obsidian 原生折叠（点箭头、⌘⇧[、折叠插件按标记补折、上次留下的折叠状态）时，原生占位「…」会和我们的折叠钮「⋯ 更多 3」同时出现两个省略号。记录层的折叠归本插件管，这类落在记录块里的原生折叠现在会自动撤掉，只留「更多 / 收起」。
- 新：从列表子项委派时，把母项一直带到最顶层列表项，各取一行、保留原缩进放进 prompt 当上下文，前面加一句「这条任务在笔记里挂的位置，只做最里面这一项」；母项下的兄弟项不带。确认弹窗的预览按同样层级显示，并标出带了几层母项。
- 修：委派列表子项时，母项用空格缩进、子项用 tab（或反过来）的混合缩进会让 `blockAt` 把更深的子块当成同级截掉，发出去的内容缺尾巴。现在缩进按视觉宽度算（tab = 4 列），并把子项带子块、不并进兄弟项、混合缩进写成回归测试。
- 任务行下面的记录顺序固定成「❓ 最近一轮的提问 → 💬 结论 → ⏱ 实际用时」，⏱ 永远排在最后；已经写进日记的旧记录会在下一轮自动整理或会话回写时顺手理顺，只挪 ⏱，其他行（含多轮 ❓/💬 配对、手写笔记）保持原顺序。
- 日记版面固定成五段：`## 已完成`（手写的 `DONE` 也一起收上去）→ 一条分割线 → `## 进行中`（保留 `### DOING` / `### PAUSED` 分组、组内按轮数降序）→ 一条分割线 → 你自己写的其余内容。标题和它下面的列表之间不留空行。
- 标题不再带 `AI · ` 前缀；1.7.0 早期写下的 `## AI · 进行中` / `## AI · 已完成` 在整理时就地改名，旧标题和上一轮写的分割线都会被收掉重建，重复整理不叠加线条；frontmatter、代码块、手写内容保持原样，只移动整块。
- 「归档已完成日志」换成「归档已完成的日志到…」：弹窗选目标文件（库内任意 `.md`，默认 `Agent Deck/done/已完成任务.md`，记住上次用过的）。归档只针对 AI 块，手写的 `DONE` 留在日记里。
- 新增「归档顺序」设置（插到开头 / 追加到末尾），默认插到开头；同一日期段落保持原位置，只按轮数重排。
- 归档文件按需创建目录与标题；依旧先写归档再删源，并发修改保留源内容，同块号内容不同时停手。
- 新增 **⌘⇧D「标记 DONE 并归档到「已完成」区」**：光标放在任务块里任意一行，一条可撤销的编辑同时把关键词改成 DONE 并把它挪到顶部区，光标跟到新位置。只在日记里生效。
- AI 记录的折叠只用 Obsidian 自带的折叠命令，状态存在插件设置里，不再需要在文档里提第三方折叠插件。
- 性能：`重新扫描 `、` 立即扫描` 和 `?do=scan` 改为复用解析缓存，只重读变了的日志——本机 2.7 GB / 664 个 Claude 日志，第一次全量约 13.8 秒，之后再扫约 50 毫秒；要丢弃缓存重算仍然走「重新计算全部历史」。
- 性能：插件加载后的首次扫描一开始就先画一次面板，用上次存下的数字顶上，不再空着等十几秒。
- 性能：解析结果落盘做缓存（`~/.agent-deck/usage-cache.json.gz`）。按本库设置（Claude 只读 14 天、DSH 全量）实测：重载后首次扫描从 9.2 秒降到 0.16 秒，缓存 0.37 MB；把 Claude 设成主力读全史时是 13.7 秒 → 0.28 秒、缓存 5.7 MB。缓存损坏、版本不符或日志被改写都会自动退回全量扫描；写盘按 5 分钟节流，退出时补存一次。
- 修：笔记开头或用户在段落之间写的 `---`，会在每次「整理日志」时多叠一条分割线（连按几次会越叠越多）。现在只保留生成的那一条，重复整理字节不变。
- 修（严重）：扫描缓存把 `day.sess`、`tasks.seen/map`、`rounds.seen` 这些 Map/Set 当成普通对象存了，读回来一迭代就抛 `day.sess is not iterable`，导致每次扫描失败、面板停在旧数据。现在按原类型序列化，并把缓存版本提到 3，旧缓存自动作废（会多扫一次）。
- 修：`⌘⇧D` 在围栏代码块里的示例任务上也会改关键词（把代码示例改成 `DONE`），现在围栏内的行不算任务。
- 修：日记放在库根目录时，`⌘⇧D` 会误报「只在日记里用」——路径比较没处理根目录。
- 修：整理时如果这篇日记一条 AI 块都没有，会在 frontmatter 后凭空插一条 `---`（归档掉最后一批也会遇到）；现在没有区块就不加线。
- 「今天」的项目时长排行不再显示 Codex 每次任务自动生成的目录名（`a`、`dui`、`w-s`、`1-5031567a-…` 这种）：这类机器工作目录改用会话标题，排行变成「今天最花时间的几件事」；真正的项目目录（如 `~/claude/agent-deck`）保持原名。
- 新装用户第一次加载时，面板自动放进右侧栏（只做一次，之后按 Obsidian 记住的位置走，不抢焦点）；启动时打开面板仍由「启动时打开面板」控制。
- 项目时长条的行补了悬停提示，被截断的项目名能看到全名和当天时长。
- 更新中英文 README 与工作流说明；重写版面与归档的回归测试。

## 1.6.0

- 界面语言跟随 Obsidian 自己的语言：Obsidian 是中文就用中文，其余语言一律用英文。不需要额外设置，也没有重启开关。
- 命令面板 21 条命令、设置页六个标签页、主面板、任务行状态 pill、委派与对话窗口、通知、右键菜单、AI 记录折叠、工具栏提示、macOS 菜单栏全部有英文；中文原文留在代码里作为 key，缺英文时自动回退中文。
- macOS 菜单栏助手改成按 key 查表：插件随状态快照下发 `labels`，Swift 侧查不到就用编进二进制的中文。
- 写进笔记的内容、任务行关键词、发给 CLI／LLM 的提示词、文件路径与设置存储值保持原样，不随界面语言变化。
- 新增 `test/i18n.test.mjs`：检查英文表无残留中文、分片无重复 key、每个 `t("…")` 都有英文、占位符两边一致。
- 面板页头的「会话」改为「会话数」，英文下为 Sessions，避免和任务行 pill 的 Session 混用。

## 1.5.1

- 修复恢复旧光标到 AI 记录内部时绕过默认折叠的问题；只有显式展开状态才显示明细。
- 实测默认折叠、手动展开跨重载保留、再次折叠，以及旧光标位置恢复。

## 1.5.0

- 未完成 AI 任务按状态分组，同组按会话轮数降序；已完成任务移入可自定义的独立归档文件，按日期及轮数整理。
- 累计总结保留轮次明细，编辑和阅读视图均可点击“更多”；最新五条模式可展开全部。
- 增加跳到正在做区域、去重权限／确认通知、内部编号隐藏，精简重复快捷键。
- 客户端归档可将手动暂停任务记 DONE；多会话任务等待全部归档。归档写入失败和并发编辑时保留源内容。
- 发布此前本机已完成的聊天位置选择、多会话续聊／重新委派、正文回链、触发符候选及确认提示设置。
- 更新中英文 README 与工作流说明，补充原生 UI、归档、排序和协议回归。

## 1.4.5

- Antigravity 接入官方 `agy acp`，支持任务直接委派、读取账号可用模型及校验推理强度。
- 新建的 Antigravity ACP 会话可在 Obsidian 查看回复、恢复同一会话续聊、停止当前轮次和归档正文；任务链接、状态按钮和菜单栏默认进入插件内对话。
- 工具权限请求在 Obsidian 展示服务端工具详情和真实选项，关闭窗口视为取消；认证或模型错误会明确失败。
- 保留原 Antigravity IDE 日志追踪；桌面会话与 CLI 会话不混用，不承诺 IDE 同会话恢复。
- 更新中英文运行依赖、ACP 接入矩阵与首次检查说明；增加 ACP 回归测试。

## 1.4.4

- 修复 Harness 默认模型切换错误被忽略、权限选项 ID 写死、进程退出后等待超时，以及取消消息未发送的问题。
- 可读取 Harness 返回的可用模型，包含自定义提供商和模型，保留原始模型路由。
- 会话卡片增加对话入口；Harness 可在 Obsidian 内恢复原会话并继续追问，支持停止当前轮次。
- Claude、Codex、WorkBuddy 和 Harness 可从本机日志查看与归档用户消息及回复正文。归档保留换行和长文本，更新时保留区段外的人工备注，拒绝覆盖手改正文。工具结果、内部推理和附件不包含在内。
- 增加 ACP 生命周期、模型发现、续聊与对话归档测试。WorkBuddy 的委派和续聊仍需原客户端。

## 1.4.3

- Telegram Companion 联动设置仅在检测到已安装该插件时显示，包含已安装但未启用的情况。
- Dream 按钮运行时禁用重复点击，显示采集、模型整理、写入和同步阶段及耗时；完成或失败后保留结果。
- 长期记忆可手动、在 Dream 后或每隔 1～168 小时同步到指定 Markdown 文件，供其他 Agent 读取。共享快照保留人工说明、有效记忆和来源，排除已拒绝和已被替代条目。
- 可将共享文件放在 GitHub 仓库的本地克隆中，使用已有 Git 登录自动提交并推送到 origin 当前分支。只提交共享文件，失败一小时后重试；自动同步默认关闭，仅在插件运行时执行。
- 增加外部文件导出、定时同步、并发、源文件保护、Git 提交范围及推送重试测试。

## 1.4.2

- 更新 Harness 中英文说明：记录 ACP 指定模型与强度、回复写回和桌面手动续聊的实测结果；说明当前链接不能自动定位会话，以及桌面端快速迭代期间的稳定性限制。
- Codex 增加桌面版与终端派发选项，默认使用桌面版。任务行的 `@codex/模型/强度` 会传给 App Server 新会话。
- 桌面模式在后台完成第一轮，释放会话后打开 Codex Desktop 继续。模型不可用或连接失败时明确报错；遇到审批或交互请求时停止，并提示到桌面继续。
- 保留按住 ⌘ 拖放到终端的入口，增加会话持久化、模型与强度、失败处理和桌面交接回归测试。

## 1.4.1

- 修复任务行 `@` 补全：选择 Agent 后自动打开模型列表，支持用 GPT、DeepSeek 搜索；旧配置未启用模型时仍展示该 Agent 的模型目录。
- Dreaming 按内容块增量处理，长日志分批继续，设置页显示已处理与待处理数量；区分 AI 嵌套回复和用户追问，每条新记忆必须附可核对的原文摘录。
- 长期记忆支持替代历史、拒绝与删除后排除，各目标笔记独立记录进度；合并时保留并发手工修改。
- 陪伴档案只同步当前有效记忆，限制长度；删除全部记忆后清除同步内容，并限制提炼时的历史上下文大小。
- 增加模型补全及记忆生命周期回归测试，放宽子进程测试的等待上限，避免启动较慢时误报失败。

## 1.4.0

- 写任务时输入 `@`，逐步选择 Agent、模型与推理强度。任务行保存为 `@agent/model/effort`，各派发入口读取同一配置，子块的选择只属于子块。
- Claude、Codex 和 DeepSeek Harness 支持模型与强度；WorkBuddy、Antigravity 交接到客户端设置。未启用 Agent、未知模型和无效强度会报错，Harness 拒绝指定配置时不静默换成默认值。
- 新增 Dreaming：从最近十四天的用户日志和已写入笔记的 AI 记录，整理带来源的 Markdown 长期记忆。支持手动运行和每二十四小时自动运行，沿用日记整理的 CLI 与模型设置。
- 记忆可导出为独立 Markdown 副本；可同步到 Telegram Companion 已配置的陪伴档案。只更新专属区段，保留手写内容，不直接发送 Telegram 消息。
- 增加任务路由、补全、子进程参数、记忆来源校验、重复运行、导出、档案保留、失败重试和并发运行测试。自动 Dreaming 与档案同步默认关闭，可在新设置页开启。

## 1.3.4

- 会话搜索改为全局搜索：顶栏搜索框有字时面板只显示搜索结果，范围是本机扫到的全部会话，不再只筛最近 7 天；空格分开的几个词都要命中，可查标题、首条消息、项目路径、最近一步、最近回复、模型、Agent 名和会话号，最多显示最近 100 条，Esc 清空。
- 搜索框兼容中文输入法：拼写期间不重画面板，拼完再更新结果，不会打断输入；搜索和结果列表与原来的「最近的会话」筛选互不影响。
- 日记目录和文件名格式留空时自动检测：先读 Obsidian「日记」核心插件和 Periodic Notes 的配置，再按日记目录里已有文件的命名推断，最后回退 `YYYY_MM_DD`；也可手动填 moment 写法（可带子目录）。设置里直接显示检测到的目录、格式和今天的日记路径，旧配置里默认的「日记」只迁移一次为留空。

## 1.3.3

- 增加自动记录总开关，关闭自动建项、结论、状态和合并，保留追踪及手动整理。
- 记录颗粒度可选最新进展、每轮记录、停歇或归档；与文字详细程度分别配置。
- 每轮记录可按 2～100 条阈值自动合并总结，复用所选 Claude / Codex CLI；失败保留原记录，保留手写内容、待办、用时和子任务。
- AI 记录联动 Obsidian、Bullet 和 Logseq Style Fold 的折叠命令，使用用户现有快捷键。

## 1.3.2

- 编辑器和阅读视图隐藏 Agent Deck 的块 ID；Markdown 原文与块引用保留，不插入零宽字符，代码示例不受影响。
- AI 记录入口统一为任务行尾的小箭头、记录和条数，折叠后不再占独立行；移除大按钮底色，弱化会话标签边框与展开记录的文字层级。
- 增加“跳转到日记中正在运行的项目”命令，默认 Ctrl + Alt + J，可在 Obsidian 快捷键中修改；多个项目时连续按依次跳转。
- 菜单栏默认只显示主力和当前正在运行任务的 Agent；可以在“追踪 → 界面 → 菜单栏显示哪些 Agent”切回全部已启用。


## 1.3.1

- 自动日志详细程度可选简略、标准、详细，默认简略：只保留最新一句结论，不逐轮抄写用户提问，也不追加步骤行。标准保留各轮结论，详细模式再记录各轮提问。
- AI 记录显示方式可选默认折叠、默认展开、只展示最新 5 条，默认折叠。编辑器与阅读视图均可收起记录；只改变显示，不删除正文。手写笔记与子任务不受折叠影响。
- 简略模式在后续写回时整理已有的直属自动记录；保留需要用户处理的待办与子任务里的记录。


## 1.3.0

- 自动记日记显式配置启动延迟、活跃时长门槛、整理间隔、Agent 范围、批量大小、CLI、模型、超时和失败兜底。支持 Codex CLI 整理与每轮结论润色。
- 后台整理失败默认用标题兜底；无绑定链接的自动条目同步等待、审批和错误状态；所有 Agent 的时段结算均按会话号收起绑定链接。
- Agents、委派、Models 可选择 Claude / Codex / DSH 默认模型与委派目标，分别设置推理强度；补充 Codex 模型和 CLI 路径、目录与沙箱设置；自定义模型支持编辑，CLI 使用真实模型名。
- 同一会话的多轮结论与进度写回同一块 ID，支持任务绑定与合并；Claude 优先显示步骤，其余 Agent 显示轮次。
- 加入 Antigravity 追踪，并改进 WorkBuddy 元数据、活跃时间与用量去重。


## 1.2.10

- **会话搜索框挪到最上面。** 页头的图标、「Agent Deck / 智能体甲板」和日期去掉，换成搜索框加刷新、设置两个按钮；搜的还是「最近的会话」。
- **今天那张卡放更有用的数字。** 协作时长（下面一行是较前 7 天日均多还是少）、产出 token（调用次数）、会话数（提问次数）。原来的「在跑」在「现在」那一节标题里已经有，去掉。
- **加一条今天的时间轴。** 从第一段会话所在的整点画到现在，每个 Agent 一条、用它自己的颜色，看得出哪几段在干活。
- **列出今天花时间最多的三个项目**，带时长条。原来页头的「主力」一行去掉，主力照旧在 Agents 卡片上用星标设。

## 1.2.9

- **菜单栏面板换成和主面板同一套配色。** 底色从偏紫的浅色换成暖中性色；强调色用主面板的灰紫（`--ad-accent`），不再是饱和的紫；四个 Agent 的颜色和主面板里的卡片一致。深色模式跟着调了。
- **页头放数字，不放图标和名字。** 原来的图标和「Agent Deck」字样去掉，换成今天的四项：协作时长、产出 token、会话数、和前 7 天日均比多还是少（前 7 天里有用量的日子不到 3 天时不显示这一项）。
- **每个 Agent 的小标签多了今天的时长。**
- **底部按钮改成中性浅色。**「打开面板」比背景深一档，「重新扫描」是描边，不再是一块实心紫。

## 1.2.8

- **菜单栏快捷键按一下开、再按一下收。** 以前再按只会把面板留着，要关得按 Esc 或点外面。
- **设置里的开关点得动了。** 开关以前只记得创建时的值：点一下样子不变，再点发的还是同一个值，看上去像点不动。所有开关都改好了。
- **「macOS 菜单栏」开关和菜单栏图标对得上了。**
  - 在菜单栏面板里点「隐藏」，设置里的开关跟着关上；
  - 助手起不来（比如没装 Xcode Command Line Tools）时把开关关上并说明原因，不再亮着却没有图标；
  - 编译那几秒里关掉开关，编译完不会再把助手拉起来；
  - 助手被杀或崩了，几秒内自动拉回来（以前状态没变化时不会补）。
- **修好菜单栏助手有时编译失败、图标不出来。** 关旧助手用的 `pkill` 会顺带匹配到正在编译的 swiftc，把编译杀掉；现在只认助手本身，并且等它关完再编译、再启动。
- 菜单栏助手的状态文件没变时不再每秒重读。

## 1.2.7

- **支持 Herdr 当终端。** 按住 ⌘ 拖到 Claude Code / Codex 上时，用 `hc` 起终端、带上 Herdr 的空间和标签记号，任务出现在 Herdr 里单独的「Agent Deck」空间、标签名是任务标题，不把 Herdr 叫到前台；resume 这类你点出来的会切过去。点 Herdr 里正开着的命令行会话，切到它所在的标签（没有标签的先给它一个）。
- **主力终端默认「自动」，按这台电脑挑。** 眼下的 `claude` / `codex` 命令行会话多半开在哪个终端就用哪个，认出来记在 `~/.agent-deck/terminal.json`；没有就用上次认出的，再没有就看开着的、装了的，先后是 Herdr → Tern → iTerm2 → Warp → 系统终端。设置里照样可以固定成某一个（新加了 Herdr）。
- 委派后的通知写明开在哪个终端里。

## 1.2.6

把发到每个 Agent 的路径都实测了一遍（Claude Code 后台、DeepSeek Harness、Codex 桌面版、WorkBuddy、Claude Code 命令行、Codex 命令行），修了三处跑不通的：

- **Codex 桌面版的会话认不出来。** 新版 Codex 会把 AGENTS.md、打开的页面这些上下文当成第一条用户消息写进会话，交接时拿它比对任务开头就对不上，任务一直停在「等你在 Codex 里发出去」。现在读会话时跳过这类消息。
- **在终端里委派（按住 ⌘ 拖）起不来。** 任务以「- TODO」开头，被 `claude` / `codex` 当成命令行参数，报 `unknown option`。现在任务前面加 `--`。
- **Codex 命令行停在信任提示上。** 和 Claude Code 一样：库没被 Codex 信任过时，换到一个信任过的目录起（读 `~/.codex/config.toml`），库用 `--add-dir` 加进去。挑目录时跳过临时目录。

终端委派目前只在 Tern 上实测过，系统终端、iTerm2、Warp 还没测。

## 1.2.5

- **列表项尾巴上的把手换成纸飞机，点一下就能委派。** 光标所在的列表项尾巴上一直有它（不再要求面板开着）：
  - **单击**：弹出确认框，看一眼要发出去的整块（这一项连同子块，按缩进排好），回车发给主力；
  - **双击或 ⌘ 单击**：弹出开着的 Agent（Claude Code、Codex、WorkBuddy、DeepSeek Harness），选哪个发给哪个，和拖到那张卡片上一样；
  - **按住拖**：照旧拖到侧栏的 Agent 卡片上委派。
- **Claude Code 直接开跑，答完在桌面版打开。** 不按 ⌘ 拖到 Claude Code（以及单击发给主力、菜单里选 Claude Code）都在后台直接起会话，不停在输入框里等你按回车；条目马上变成 `DELEGATED` 并挂上 `🔗`，第一轮答完自动用 `claude://resume` 在 Claude 桌面版里打开，接着在桌面版聊。按住 ⌘ 拖还是在终端里开 `claude`。
- **默认模型改成 Opus 5.5**，模型选择器里加了 Opus 5.5；设置里照样可以换。
- **动手前先确认。** 发给任何 Agent 的委派消息末尾都追加一句（笔记里看不到）：有疑问先问，都清楚了先复述打算，等你确认再改文件、跑命令。设置 → 提示词前后缀 → 动手前先确认 可以关掉。
- **macOS 菜单栏只显示图标**，不再带「Agent Deck」和「2 跑 · 1 等」这类文字，挤占更少。
- 后台委派不再每次都弹「后台服务没起来，已改用无头会话」：只有真的开了 `claude --bg` 又起不来时才提示。

## 1.2.4

整体精简了一遍代码，功能不变，省下不少后台开销：

- **少写盘。** 用量统计 `usage.json` 以前每 20 秒无条件重写一遍（库在 iCloud 里就跟着同步），现在只在统计真的变了时写；菜单栏状态文件以前每 1.8 秒写一次，现在内容没变就不写；DeepSeek Harness 委派时流式输出的每一小段都会存一次 `data.json`，现在攒 1.5 秒存一次，结束、出错、取消时立刻存。
- **扫描更快。** 「日志没变就跳过」的缓存以前因为字段名写错一直没生效，每轮都把几百个没变的日志重新过一遍，现在会跳过；每日汇总只看当天有记录的日志。
- **同一件事只写一份。** 任务关键词表、会话状态 → 关键词的对照、⏱ 行的写法、模型名对照、找 `claude` 命令行、时间格式这些，原来在好几个文件里各抄一份，现在各留一份。
- **设置里去掉了两项不起作用的选项**：「追踪 → 多久没动算安静」和「Models → Task models」，改了也没有任何效果。设置页顶部的版本号改为读插件自己的版本（以前写死成 v1.0.2）。
- 删掉没有调用方的函数、常量和导入。

## 1.2.3

- **「现在」里的卡片可以拖动排序。** 在列表里上下拖会话卡片调整顺序，顺序会记住；新来的会话排在最上面。拖动时面板暂停重画，拖着的卡片不会被换掉；拖进笔记里或半路放弃，卡片回原位。
- **「现在」里的卡片可以移除。** 悬停时卡片右侧出现 ×，右键菜单里也有「从『现在』移除」。
- **等待动画换成点阵。** 任务行按钮「准备中」是绕圈的点阵、「委派中」是蛇形的点阵；委派对话框的 Delegating、侧栏「等你发出」那一行、「在跑」状态标签也换掉了转圈图标。点阵移植自 [React Bits](https://reactbits.dev/c/micro/lattice-loader) 的 Lattice Loader（MIT + Commons Clause，保留了原作者版权声明）；系统开了「减少动态效果」时只做同步的呼吸。

## 1.2.2

- **主力终端默认是 macOS 系统终端**（设置里可以改成自动 / iTerm2 / Warp / Tern）。
- ⚠️ **已知问题**：委派到 Agent 的命令行（在终端里开 `claude` / `codex`）还有 bug，目前只在 Tern + Claude Code 上实测跑通；系统终端、iTerm2、Warp 和 Codex 命令行没完整测过。
- **终端里还开着的会话，点开就切过去。** Claude Code（读 `~/.claude/sessions/<pid>.json`）和 Codex 命令行（看哪个带 tty 的 codex 进程开着这个会话的 rollout 文件）的会话还在跑时，点开不再 resume，而是找到它的 tty、顺着父进程认出是哪个终端：系统终端、iTerm2 选中那个标签并把窗口提到最前，Tern 用它的命令行（`tern ls` / `tern process` 对上进程，`tern focus` 切过去）；Warp 没有脚本接口，只能叫到前台。进程已经退出才在新标签里 resume。
- **按住 ⌘ 拖到 Claude Code / Codex 上 = 在终端里委派。** 在主力终端里新开一个标签跑交互式的 `claude` / `codex`，任务直接当第一句发出去；会话一出现照交接的办法绑回这一项（只认命令行会话）。拖动时卡片提示跟着 ⌘ 换。设置里可以改成不按 ⌘ 就在终端里开（按 ⌘ 反过来）。主力终端是 Tern 时放进它单独的「Agent Deck」会话后台跑，不抢显示、不叫到前台；Claude Code 换到信任过的目录起、库用 `--add-dir` 加进去、带上设置里的权限模式，任务不会停在信任提示上。
- **设置 → 主力终端**：自动（装了 Warp 用 Warp）/ 系统终端 / iTerm2 / Warp / Tern（`tern new tab`），resume 和终端委派都在这里开新标签。
- **运行界面上不再放说明文字。** 面板副标题、空状态的提示、卡片悬停说明、拖放提示、pill 上的「点击打开」之类都删了，通知只说结果；怎么操作写进 README「操作指南」和设置 → 关于。
- **有螺旋日程的进度行时让给它。** 螺旋日程在任务行下面画了会话进度行，这一行就不再画 pill，🔗 链接放淡、不可点；点进度行（螺旋日程那边改成单击）交给 Agent Deck 打开。新增 `openSessionBySid()` 给别的插件调用。设置里可以关掉。
## 1.2.1

- **终端里的会话回终端打开。** 终端里起的 Claude Code 会话、Codex 命令行（`codex` / `codex exec`）会话，点开时在终端新标签里 `cd` 到会话目录接着聊（`claude --resume <id>` / `codex resume <id>`）；装了 Warp 用 Warp（写一份启动配置再用 `warp://launch/` 打开），没装用系统终端。菜单栏里点这类会话也一样（经 `obsidian://agent-deck?do=open` 交回插件）。设置 → 追踪 →「终端里的会话点开到哪儿」可以改回桌面版。
- **会话卡片上标出在跑的子代理。** Claude Code（终端版和桌面版一样）派出去的 subagent 在卡片上显示「子代理 ×N」，悬停看各自在做什么。
- **Codex、DeepSeek Harness 的子会话挂到母会话下面。** Codex 读 `session_meta` 的 `parent_thread_id`（或 `source.subagent.thread_spawn.parent_thread_id`），DSH 读会话头一行的 `parentSession`；子会话单独成行、缩进，标出从哪个会话开出。以前 Codex 子代理的用量直接并进母会话、列表里看不到。
- **DeepSeek Harness 的日志接着读。** DSH 的会话是一段段追加的 zstd 帧：文件只是长了，就从上次读完的整帧接着解压，不再每次把整个文件重解一遍；末尾那一帧还在写的话，先解到最后一个完整的帧，下一轮再接。文件被改写才整个重读。
- **Codex 会话标题补全。** `session_index.jsonl` 没收的（桌面版的、老的）从 `state_*.sqlite` 的 `threads.title` 补。
- **按住 ⌘ 拖会话卡片 = 在下面新建一项。** 不按 ⌘ 拖到有字的条目上是绑定；按住 ⌘ 拖到任意一行上，就在这一行（连同它的子项）下面新建一条 `DOING HH:MM 🤖 会话标题` 并绑上，有序列表接着编号。拖动时目标行的提示跟着 ⌘ 换。
- **只有人写的条目才委派。** 条目拖到 Agent 卡片上：人写的文字条目照旧委派；Agent 记的（🤖）、已经绑着会话的、有 ⏱ 用时记录的，不再开新会话，提示原因。
- **委派只剩两个入口。** 人写的一项拖到面板的 Agent 卡片上，或者块去向的「委派给 Claude」（⌥⌘D）。命令面板里的「委派光标所在块」「委派选项…」撤掉了；委派失败后状态 pill 上的「重试」还在。
- **条目拖到会话卡片上 = 绑定。** 笔记里的一项拖到「现在」或「最近的会话」里的某张卡片上，就把这个会话绑给它，和卡片拖到条目上一样，不委派。
- DSH 接着读、子会话挂母会话、Codex 标题补全，参考了 [Magpie](https://github.com/yetone/magpie)（MIT）读各家会话文件的做法。

## 1.2.0

- **笔记 ⇄ 面板拖拽。** 「现在」里的会话卡片拖到笔记里有字的一项上，原文不动、前面换上会话的状态关键词，下面写 `🔗` 子块，之后 `💬` / 状态 / `⏱` / 归档都跟着会话走；拖到空行、空的列表项或一段文字上，就在那儿新建一项并绑上（接着上面列表的缩进和编号）。拖动时目标行高亮并标出「绑定到这一项 / 在这里新建一项」。
- **一对一绑定。** 一个会话只绑一处：换个地方拖等于换绑；自动记日记先替它写过的「🤖 …」一项会一起收掉，日记里原有的任务和 Agent 跑的那件事合成一行。绑过的会话登记下来，归档收掉 `🔗` 之后自动记日记不会再替它新写一行。
- **拖到 Agent 上委派。** 面板开着时，光标所在的列表项尾巴上有一个拖拽把手（选中文字直接拖也行），拖到 Agents 里的某张卡片上：Claude Code / DeepSeek Harness 照旧后台开会话；Codex / WorkBuddy 走「打开客户端交接」——任务放进剪贴板、客户端叫到前台，你粘贴发出后，Agent Deck 认出新会话自动绑回这一项（`DELEGATED` + `🔗`），半小时没等到自动作罢。
- **卡片飞进「现在」。** 委派出去的会话一有会话号，卡片从对应的 Agent 卡片飞进「现在」；系统开了「减少动态效果」时只闪一下。
- **点 App 图标打开客户端。** Agents 区每张卡片的图标可以点，按 bundle id 把 Claude / Codex / WorkBuddy / DeepSeek Harness 叫到前台。
- **四家的归档都认。** 新读 Codex `state_*.sqlite` 的 `threads.archived`、WorkBuddy `workbuddy.db` 的 `sessions.status`、DeepSeek Harness `workspace.json` 的 `archivedSessionIds`；已归档的不再出现在「现在」和「最近的会话」，委派记录也不会把它们带回来。取消归档也能跟上。在客户端里归档 → 笔记里那一项记 `DONE` + `⏱`；今天的日记没开着也照样改。
- **Codex deeplink。** Codex 会话用 `codex://threads/<id>` 在桌面版打开（面板、菜单栏、状态 pill 都是），恢复命令仍复制到剪贴板；Codex / WorkBuddy 的 `🔗` 行写成可点的链接。
- **修：日记里的时间早了 8 小时。** 时段按「日记分界（默认 8 点）起的分钟数」存，写成钟点时漏加了分界，自动记日记和归档收尾写的 `DOING HH:MM` / `⏱` 都早了 `dayCutoff` 小时。
- **修：重载插件后侧栏面板消失。** 卸载时不再 detach 面板，固定在侧栏的位置留着。
- 写回开着的笔记时按行改一处，不再整篇 `setValue`，光标、折叠和撤销记录都留着。
- 设置 → 界面新增「列表项尾巴上的拖拽把手」开关。

## 1.1.1

- 四个 Agent 换成各自官方 App 的 icon：Claude（`Claude.app`）、Codex（`ChatGPT.app` 里的 Codex 图标）、WorkBuddy（`WorkBuddy.app`）、DeepSeek Harness（`DeepSeek Harness.app`）。面板的 Agent 卡片、会话行、状态 pill、设置页和 macOS 菜单栏用同一套图；读不到图时退回原来的 Lucide 字形。
- 图标以 PNG 编进 `main.js`，菜单栏助手从 `~/.agent-deck/agents/` 读同一份，不需要额外下载资源。

## 1.1.0

- **人机共写的 AI 流程从螺旋日程搬进 Agent Deck。** 会话到日记行的那一半不再依赖螺旋：自动记日记、状态写回、`💬` 结果、subagent / side chat / 桌面版子会话的子块、归档 → `DONE`，都在这里做；螺旋只保留追踪展示。设置 → 追踪新增「自动记日记」一节，命令面板新增「整理 Agent 会话进今天的日记」。
- **自动记日记**：读今天 Claude Code / Codex / WorkBuddy / DeepSeek Harness 的会话，用本机的 `claude -p` 起名、对上日记里已有的任务行，接不上就新写一行 `DOING HH:MM 🤖 …`；停了一阵改成 `PAUSED` 并把 `⏱` 时段写在下面；桌面版 / Codex 里归档记成 `DONE`；前几天还挂着的行在归档后补成 `DONE`。机器不在 `DOING` / `PAUSED` 之外猜状态。
- **回写日记**：`🔗` 绑着的会话答完一轮或归档写 `💬`；状态关键词跟着会话在 `DOING` / `TOREVIEW` / `NEEDOK` / `ERRORED` / `HITLIMIT` 之间切；归档记 `DONE` + `⏱` 并收掉 `🔗` 行。
- **子块**：桌面版里从绑定会话开出来的子会话写成缩进子块（读 `spawnedFrom`）；开着的 side chat 一个子块，进程退出记 `DONE` + `⏱`；Claude Code 派出去的 subagent 读 `<会话号>/subagents/agent-*.jsonl` 和 `.meta.json`，在跑的画 `🤖 子代理`，跑完换 `DONE` / `FAILED` + `⏱` + `💬`。
- **两套不打架**：螺旋日程的 AI 追踪还开着（`showAi` / `resultBack` / `agentKw` / `autoLog`）时，Agent Deck 暂不写日记，只做追踪；在 Agent Deck 里点「停用螺旋日程里的 AI 追踪」并重载螺旋后，写入完全交给 Agent Deck。
- 关闭开关：`回写日记`、`会话结论写回`、`状态关键词跟着会话`、`子会话和 side chat 子块`，都在「自动记日记」一节里。

## 1.0.10

- **Claude 桌面版的 side chat 找回来了。** 读 `claude-code-sessions/**/local_*.json` 里的 `spawnedFrom.sessionId`：侧栏里看着同级、其实是「从某个会话开出来」的会话，在面板里缩进一层并标出 `↳ 从「母会话」开出`；菜单栏标题前面加 `↳`。
- 正开着 side chat 的会话带一个 `side chat` 标签（看 `claude --fork-session --no-session-persistence --resume <sid>` 进程），菜单栏详情里也会写 `side chat ×N`。
- 桌面版里归档的会话不再出现在「现在」和「最近的会话」里；Codex 的 `archived_sessions` 之前只是读了没用上，这次一起生效。
- 设置 → 追踪新增「Claude 桌面版」一节：可以关掉 side chat 识别，或让归档的会话重新列出来。

## 1.0.9

- Releases are now built by GitHub Actions from the tagged commit, with build provenance attestations for `main.js`, `manifest.json` and `styles.css`. Verify with `gh attestation verify main.js --repo MatsuriMW/obsidian-agent-deck`.
- Added the release workflow (`.github/workflows/release.yml`) and a Chinese README introduction refresh.
- No plugin behavior changes from 1.0.8.

## 1.0.8

- **Marketplace review fix:** the manifest description no longer contains the word "Obsidian".
- **Marketplace review fix:** removed the programmatic `disablePlugin` / `enablePlugin` calls used by the Nautilus Spiral pause action. The action now only backs up and writes Nautilus's settings and asks the user to reload it from Obsidian's settings (or restart Obsidian). Agent Deck never enables or disables another plugin.

## 1.0.7

- The global shortcut now **opens or focuses** the panel; pressing it again no longer closes an open panel. Use Escape or click outside to close.
- Reduced wake latency: the panel is ordered on screen before macOS activation, and the data is pre-rendered at launch so the first shortcut feels immediate.
- The Carbon handler calls the panel directly instead of hopping through the main queue.
- The shortcut remains customizable; default ⌃⌥⌘D.

## 1.0.6

- The menu bar shortcut is now customizable in **设置 → 追踪 → 菜单栏快捷键**. Click the field and press a new combination; at least one of ⌃ / ⌥ / ⌘ is required. Default is ⌃⌥⌘D.
- The chosen shortcut is sent to the helper in `menubar.json` and re-registered live; the old combination is released.
- The shortcut still opens/closes the panel from any app when macOS has hidden the status item.

## 1.0.5

- Removed the left-side fallback overlay. The status item stays on the right side of the menu bar.
- Added a global shortcut, **Control + Option + Command + D**, that opens or closes the panel even when macOS has hidden the status item. It works from any app and does not need Accessibility access.
- The **Agent Deck: 打开 macOS 菜单栏面板** command remains as a second fallback.

## 1.0.4

- Added a fallback menu-bar icon for crowded menu bars. When macOS parks the real status item off-screen, a small wand icon appears in the free area left of the status items; it opens and closes the same panel and disappears once the real status item is visible. It carries a small state dot for running / waiting.
- Removed the status item autosave name so a saved off-screen position cannot pin the real item away from the bar.
- The **Agent Deck: 打开 macOS 菜单栏面板** command remains as a keyboard-only fallback.

## 1.0.3

- Rebuilt the macOS menu bar as a solid, opaque panel. It no longer uses `NSPopover` or any frosted/translucent material, so text keeps its contrast on macOS 26.
- The menu bar now speaks TODOseq's task-keyword language: `DOING`, `WAITING`, `NEEDOK?`, `HITLIMIT!`, `PAUSED`, `ERRORED`, `DONE`, `LATER` and `TODO`, with the same SVG icons and task-state colours as the TODOseq panel. The DOING loader-circle spins while the panel is open. The header counts DOING / WAITING, and NEEDOK sessions get an orange reminder.
- Card list rebuilt with white surfaces, 1px borders, soft shadows, a state-coloured rail and an agent glyph badge. Each card shows the project and current step.
- At most five sessions are visible at once; the rest are a scroll away. The footer shows the total session count.
- The light panel uses a near-white background with a slight tint of the current Obsidian theme; dark mode has its own solid palette. The dashboard keeps the calmer 1.0.2 palette.
- Fixed the helper window growing to the full screen height when the session list was empty.
- Added **Agent Deck: 打开 macOS 菜单栏面板** so the panel can still be opened when the menu bar is full or a menu-bar manager has hidden the status item. The helper also falls back to the top-right corner instead of the bottom-left when the status item's window is off-screen.

## 1.0.2

- The macOS menu bar now lists WorkBuddy's waiting sessions as well as its running sessions. Other non-primary agents still contribute only running sessions.
- Lower-saturation, warmer palette across the dashboard, settings and menu-bar popover: muted terracotta / slate / sage / periwinkle agent colours, parchment accents, softer gold stars and calmer status colours.
- The menu-bar popover uses the same muted palette, including a toned-down primary button.


## 1.0.1

- Delegation is command-driven: removed the per-item "Delegate" trigger. Only lines already bound to a session or delegation show a status/progress pill.
- Replaced the UI glyphs with Lucide icons (agent, status, tabs, stars, arrows, buttons); running states use a CSS spinner. The macOS menu-bar icon is the Lucide `wand-sparkles` SVG.
- Compatibility fix in **done-to-top 1.17.3** and **journal-tidy 1.9.1**: `DELEGATED` (and other agent-tracked) blocks that mention 明天 / 后天 / 大后天 are no longer moved into the next day, and DOING/TODO blocks before the first separator are no longer folded. Update those two plugins as well if you use them.
- Removed the duplicated `DELEGATED` blocks that earlier tidy runs had copied into `2026_10_20.md`.


## 0.2.0

- Moved the agent summary out of Obsidian's bottom-right status bar into a native macOS menu bar item.
- The menu bar item shows a compact icon + short text; clicking it opens a detailed SwiftUI popover with session rows and deeplinks.
- Primary agents show more sessions (default 6 each); other agents show only running sessions (default 3 each).
- The helper is compiled on first use with `swiftc` and exits when Obsidian quits.
- Agent Deck no longer creates an Obsidian status bar item.
- Nautilus Spiral's 🤖 agent status item is hidden while Agent Deck owns the menu bar; its planner status bar is untouched.


## 0.1.0

- Extracted the AI/agent tracking from Nautilus Spiral into a standalone plugin.
- Added Claude Code, Codex, WorkBuddy and DeepSeek Harness session readers.
- Added up to two primary agents with full-history tracking.
- Added Claude Code delegation with model, effort and permission mode.
- Added DeepSeek Harness delegation over ACP with model and reasoning effort.
- Added the inline delegate button with liquid progress, elapsed time and cancel.
- Added the layered Models settings page with draft/save/discard.
- Added Claude Code, WorkBuddy, DeepSeek Harness and terminal deep links.
- Added Nautilus Spiral history import and an optional AI-tracking pause.
