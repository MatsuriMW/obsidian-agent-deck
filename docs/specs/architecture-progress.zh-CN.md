# 架构优化与业务契约进度

> 范围为 v1.27.0 → v1.27.1 架构优化与业务契约收敛记录。PR 1 至 PR 11 已全部实现并按窄批次提交收口；两轮回归发现的三个 P1、三个 P2 和一个 P3、健康审查 Codex 换 ID 问题及 PR 7 发现的嵌套写锁死锁均已修复。主分支继续追踪构建产物，评估依据见第 5 节。

## 架构优化进度

下表沿用原计划的 PR 顺序。进度按工作区实现与测试判断，不代表已创建、合并或发布 PR。

| 计划 | 已经改进 | 还没做完 |
| --- | --- | --- |
| PR 1　共享任务写入 | 自动建档、同步和历史归档共用核验规则。同步跳过代码围栏。同笔记同块的待核验绑定阻止自动归档。重新核验时重算计时，关闭笔记在核验恢复后自动同步。 | 本阶段无剩余项。 |
| PR 2　项目归属 | 侧栏、看板和日记共用项目解析器。已对照嵌套目录、关联、改名、重连、解绑和派发目标。 | 本阶段无剩余项。 |
| PR 3　扫描与缓存 | 同一份 Codex 日志贯穿首次扫描、增量、缓存恢复、Worker 重启及降级回退。无 SQLite 时保存 Worker 增量。普通缓存和旧缓存均覆盖缺源与恢复。最后一份有效日志更换 ID 后立即复核旧会话写入许可。 | 本阶段无剩余项。 |
| PR 4　构建与 CI | CI、Release、本地门禁和 pre-push 先构建再测试，顺序测试拦截 CI 和 Release 中有跳过条件的构建步骤。 | 移除产物前仍需确认安装和分发兼容性。 |
| PR 5　外部状态与螺旋兼容 | 外部状态轮询与会话列表迁入 `external-state.js`，螺旋用量快照迁入 `spiral-compat.js`，客户端目录迁入 `agent-registry.js`，`scan-coordinator.js` 保留原导出与日切重扫，`lint-arch` 会话标题边界迁至 `spiral-compat.js`。 | 本阶段无剩余项。 |
| PR 6　Claude 子代理适配层 | `src/adapters/claude-subagents.js` 承接 `.meta.json`、sidechain 日志与 `<task-notification>` 解析，`src/readers.js` 保留 `AgentUsage` 公共集合与原方法委托。 | 本阶段无剩余项。 |
| PR 7　项目任务读写分离 | 通过 `applyNoteUpdate` 修复 `_rewriteTaskLine` 与 `addSubtask` 的嵌套 `serializeNote → updateNote` 死锁；`src/project-task-actions.js` 承接 11 个写回方法，`src/project-task-index.js` 专注索引查询并保留全部对外方法。 | 本阶段无剩余项。 |
| PR 8　会话记录写回分离 | `src/journal-entry.js` 承接 `resultInto`、`syncSessionEntry`、`insertMirrorLine` 与轮次排序，经 `src/journal.js` 统一导出，`src/journal-core.js` 专注基础语法与定位。 | 本阶段无剩余项。 |
| PR 9　自动日记分类器与事务简化 | `src/autolog-classifier.js` 承接 LLM 提示词构造、分类解析与本地兜底；`src/autolog.js` 的 `processDay` 提炼候选筛选、条目认领与计时合并纯函数。 | 本阶段无剩余项。 |
| PR 10　流式日志读取分离 | `src/stream-log-reader.js` 承接目录遍历、Zstd 探测、JSONL/Zstd 增量读取与流路径识别，`src/readers.js` 保留 `AgentUsage` 状态管理与原方法委托。 | 本阶段无剩余项。 |
| PR 11　内置 JSONL 解析下沉 | 公共原语迁至 `src/adapters/jsonl-ingestor-core.js`，Claude/Codex/WorkBuddy/Antigravity/DSH 五家解析迁至各自 `src/adapters/*-jsonl.js`，`src/agent-ingestors.js` 保留分发注册与全部导出。 | 本阶段无剩余项。 |

## 1. 项目归属解析

**已经改进**　[项目目录解析](../../src/project-folders.js)中的 `sessionProjectResolver(settings, clientProjects)` 按本次配置校验目录关联。[日记排序](../../src/journal-ordering.js)、[侧栏](../../src/session-groups.js)和[看板索引](../../src/project-task-index.js)对登记目录、手动目录、固定目录和客户端目录按最长路径匹配。例如 `Alpha/Child/src` 中的会话归入客户端或固定子项目 Child。相同路径优先使用登记名。手写的已登记项目双链优先于会话推断。详见[项目看板契约](project-workbench-fusion-spec.zh-CN.md)。

**公共接口**　每次生成视图时创建解析器，传入会话或待启动任务。下表以关联目录为例。

| 字段 | 示例 | 含义 |
| --- | --- | --- |
| `projectId` | 同一登记项目共用的标识 | 用于分组。不同根目录的同名项目可区分，远端保留主机身份。 |
| `projectName` | `Alpha` | 用户看到的项目名称。 |
| `dispatchRoot` | `/work/primary` | 项目登记的派发根目录。具体派发仍遵守用户明确选择的工作目录。 |
| `sourceCwd` | `/work/secondary` | 客户端记录的真实工作目录。 |
| `matchedBy` | `journal-link` | 本次归属来自目录关联，可用于解释匹配原因。 |

关联同时匹配登记名和主目录。改名、重绑、隐藏目标或解绑后旧关联不再参与分组。改名后须按新名称重新关联。扫描缓存只保留原始事实。派发仍由 `resolveDispatchFolder` 处理，用户明确选择的工作目录优先。

## 2. 会话核验与自动写入

**已经改进**　[写回契约](information-flow.zh-CN.md#写回契约)区分单个会话的贡献和整条任务的归档条件。共享任务中，已核验会话可以继续更新状态和计时。待核验会话不能贡献状态或时段，也不能触发归档。全部待核验时保留原值。

| 单个会话的状态 | 历史用量 | 自动创建日记条目 | 参与共享任务的状态和计时 | 自动归档整条任务 |
| --- | --- | --- | --- | --- |
| 已核验 | 按实测计入 | 按现有规则 | 按现有规则 | 所有关联会话核验完毕且满足归档条件时允许 |
| 待重新核验 | 保留已有用量 | 禁止 | 不参与 | 暂缓 |
| 回放失败 | 保留已有用量，重试不重复累计 | 禁止 | 不参与 | 暂缓，核验成功后重算 |

例如，一条任务中 A 已核验，正在等用户回复，记录了 5 分钟。B 还有 3 分钟待核验。此时显示 `TOREVIEW` 和 5 分钟。B 核验成功后合并两个时段，重叠部分只计一次。其他任务照常同步。

**公共接口**　[会话状态模块](../../src/journal-session-state.js)用 `canWriteSession` 判断单个会话的写入许可，用 `canArchiveSessions` 检查正文链接和同块有效记录。[自动日记](../../src/autolog.js)在模型返回后重新核验，部分核验时排除无法拆分的旧合并计时。[日记同步](../../src/sync.js)和历史归档共用 `taskSegments` 合并时段。

**第一轮回归**　代码围栏内的任务、会话链接和计时示例不参与同步。同一会话在围栏外仍正常更新状态、结论和计时。自动归档还检查[同块绑定](../../src/ai-records.js)中的 `taskBindings`，即使正文缺少该链接也须等待核验。不同路径的同号块互不影响，旧绑定未记录路径时沿用块号判断。

**第二轮回归（P2）**　共享任务有零条、一条或两条正文链接时，A 已归档、B 重新待核验，计时都从 8 分钟回到 A 的 5 分钟，状态保持不变。B 恢复后仍只显示一条 8 分钟计时。使用行首时间范围时，进行中的任务不会新增计时子行。关闭笔记的同步签名记录待核验状态，即使期间缺少元数据，恢复到原值后也会重新同步。

## 3. 扫描与缓存一致性

[本地状态回归](../../test/local-state-db.test.mjs)通过 [扫描入口](../../src/scan-coordinator.js) 对照三种运行方式，分别为 SQLite 与 Worker 同时启用、无 SQLite 时由主线程保存 gzip、无 Worker 时在主线程扫描。测试使用真实临时文件、SQLite 和 Worker 线程，另外模拟一次 Worker 请求失败，强制主线程从原日志重读。

- **首次与增量**　首轮使用关联目录，第二轮追加祖先会话头和累计用量。会话 ID、原目录和项目归属保持不变。两轮合计 30 个未缓存输入 Token、10 个缓存输入 Token、16 个输出 Token，计时从 2 分钟增至 5 分钟。
- **恢复与重放**　从 SQLite 或 gzip 恢复到新实例，重建 Worker 后再次扫描。重复同步与强制重放均保留同一条任务、一个会话链接和一条计时，正文及用量不变。
- **写入许可（第二轮 P2）**　普通缓存恢复时，只有确认本地源日志消失且没有其他有效日志持有同一会话，才暂停写回和整条任务的自动归档。缩小扫描范围不算缺源。普通缓存与需要重放的旧缓存都保留历史用量，缺少会话头时继续等待，完整日志核验通过后恢复写入。
- **多份日志共用会话（健康审查 P1）**　A、B 两份日志持有同一 ID。A 缺源时，B 仍有效，允许正常写回。B 换成新 ID 后，旧 ID 只剩待核验记录，立即清除旧元数据并暂停写回和自动归档。增量扫描、Worker 增量合并、SQLite 与 gzip 恢复都保留原任务、手写内容及历史用量。新会话正常可写，A 恢复且核验通过后旧会话重新放行，用量不重复。

无 SQLite 时，主线程收到有变化的 Worker 结果后标记缓存待保存，沿用原有节流和关闭时保存机制。解析缓存升至 v48，SQLite 和 gzip 仅从日切、扫描范围相同的 v47 分区迁移，旧版共享分区沿用原有筛选规则。Worker 协议不变。以上对照只覆盖合成 Codex 日志。

**持久化职责**　[插件持久化模块](../../src/plugin-persistence.js)负责按库初始化 SQLite、迁移运行态、保存设置和任务。[扫描协调器](../../src/scan-coordinator.js)保留原有四个导出。数据库结构、缓存格式、Worker 协议及无 SQLite 的回退方式不变。

**外部状态与螺旋兼容（PR 5）**　[外部状态模块](../../src/external-state.js)承接 `extStateSig`、`refreshExternalState`、`pollExternalState`、`applyExternalState`、`lineProgressInfo`、`liveSessions`、`recentSessions`。[螺旋兼容模块](../../src/spiral-compat.js)承接 `spiralJournalCutoff`、`effectiveDayCutoff`、`projectSpiralActivity`、`spiralUsageSnapshot`（日切重扫协调仍留 `src/scan-coordinator.js`）。[客户端注册表](../../src/agent-registry.js)承接 `agentCatalog()`，避免兼容层反向依赖扫描协调器。[扫描协调器](../../src/scan-coordinator.js)降至 728 行，保留原有 43 个导出。[架构门禁](../../scripts/lint-arch.mjs)将 `SESSION_TITLE_CONSUMER_FILES` 中的 `scan-coordinator.js` 迁至 `spiral-compat.js`。

**职责拆分收口（PR 6–8）**　[Claude 子代理适配层](../../src/adapters/claude-subagents.js)（64 行）承接子代理元数据、sidechain 与通知解析，[readers.js](../../src/readers.js) 降至 1,190 行。[项目任务写回模块](../../src/project-task-actions.js)（285 行）承接 11 个写入操作并经 [note-updates.js](../../src/note-updates.js) 新增的 `applyNoteUpdate` 消除嵌套写锁死锁，[project-task-index.js](../../src/project-task-index.js) 降至 716 行。[会话记录写回模块](../../src/journal-entry.js)（341 行）承接 `resultInto`、`syncSessionEntry`、`insertMirrorLine` 与轮次排序并经 [journal.js](../../src/journal.js) 统一导出，[journal-core.js](../../src/journal-core.js) 降至 941 行。全部原对外接口与数据格式保持不变。

**自动日记分类器（PR 9）**　[分类器模块](../../src/autolog-classifier.js)承接 `AutoLog.ask` 的 LLM 提示词、JSON 分类解析与本地兜底；[autolog.js](../../src/autolog.js) 提炼 `collectDayCandidates`、`claimFreshAutoRecord`、`computeMergedDayClocks` 三个内部函数，保留原事务锁序与回滚语义。

**流式日志读取分离（PR 10）**　[流式读取模块](../../src/stream-log-reader.js)承接 `hasZstdMagic`、`resolveStreamFileMeta`、`walkStreamDir`、`readJsonlStream`、`readDshStream` 与 `readZstdJsonlStream`，[readers.js](../../src/readers.js) 降至 999 行，专注会话状态、归属、缓存与远程失效，保留原对外接口。

**内置 JSONL 解析下沉（PR 11）**　[JSONL 公共原语](../../src/adapters/jsonl-ingestor-core.js)与 5 家客户端适配器（`claude-jsonl.js`、`codex-jsonl.js`、`workbuddy-jsonl.js`、`antigravity-jsonl.js`、`dsh-jsonl.js`）承接各自逐行解析，[claude-subagents.js](../../src/adapters/claude-subagents.js) 改为直接依赖适配器公共原语，[agent-ingestors.js](../../src/agent-ingestors.js) 瘦身为分发注册与重导出入口并保留全部 23 个导出。

## 4. 可执行的业务契约

**已经改进**　macOS Node 回归使用合成会话、内存笔记和临时目录。健康审查后新增两项换 ID 回归，修复前均能复现误归档。持久化拆分前后同一组 85 项测试均通过。PR 5（40/40）、PR 6（70/70）、PR 7（107/107，含并发与死锁回归）、PR 8（127/127）、PR 9（71/71）、PR 10（128/128）和 PR 11（99/99）拆分前后同一组回归均通过。在隔离副本先构建再运行测试，164 个套件、1,245 项测试通过，无跳过。静态规则见[架构门禁](lint-formal-proofs.md)，下表列出各项验收证据。

| 行为契约 | 已经改进 | 验收进度 |
| --- | --- | --- |
| 会话身份一致性 | [用量缓存测试](../../test/usage-cache.test.mjs)覆盖日志替换。[扫描对照](../../test/local-state-db.test.mjs)逐阶段核对会话 ID、子代理标记、真实目录和项目归属。 | PR 3 已验收。 |
| 项目归属一致性 | [三入口对照](../../test/project-task-index.test.mjs)验证客户端和固定子项目、改名、重连和解绑。[日记](../../test/organize-journal.test.mjs)验证显式链接、同名目录与远端主机。 | PR 2 已验收。 |
| 重复执行幂等性 | [缓存回放](../../test/usage-cache.test.mjs)验证重试不重复计入 Token。[派发回调](../../test/background-output.test.mjs)验证重复通知只写一次。[日记同步对照](../../test/local-state-db.test.mjs)验证重启、重放和重复同步后任务、链接、计时不重复。 | PR 3 已验收。 |
| 写入安全 | [共享任务回归](../../test/reactivated-archived-sessions.test.mjs)对照自动日记、同步及历史归档，覆盖代码围栏、跨文件同号块、等待中失效、回放失败时暂缓归档和恢复后计时去重。 | 两轮写入回归已验收。 |
| 降级一致性 | [本地状态测试](../../test/local-state-db.test.mjs)对照正常运行、无 SQLite、无 Worker 和 Worker 异常回退时的会话身份、用量及写入许可。 | PR 3 已验收。 |
| 派发路径独立性 | [项目目录测试](../../test/project-folders.test.mjs)用真实临时目录连续关联、改名、解绑和更换主目录，核对自动派发目标及显式目录优先级。 | PR 2 已验收。 |

上述回归均已纳入[测试入口](../../scripts/run-tests.mjs)。扫描对照的失败信息标明运行方式和执行阶段。

## 5. 构建产物与主分支

**已经改进**　[CI](../../.github/workflows/ci.yml) 和 [Release](../../.github/workflows/release.yml) 在安装依赖后按 `build → test → eval → check:deploy` 的顺序验证。每次只构建一次，Release 在标签与版本匹配后为同一份产物生成证明并上传。[本地完整门禁](../../AGENTS.md#验证安装与交接)沿用此顺序，[pre-push](../../lefthook.yml) 执行 `lint → build → test`。单独运行 `npm test` 仍使用现有产物，源码变化后需先构建。

**回归证据**　[顺序测试](../../test/lint-properties-and-proofs.test.mjs)能拦住三处旧配置。第二轮（P3）在隔离副本分别给 CI 和 Release 的构建步骤加上恒假的 `if`，条件放在命令前后均被拦截。macOS 隔离副本中，[Flow 1 和 Flow 8](../../test/e2e-refactor-flows.test.mjs) 加载旧包也能通过。对照实际加载的 `main.cjs` 的 SHA-256，构建后两者均与新 `main.js` 一致。缺少 `main.js` 时 Flow 1 报错，先构建后通过。

**评估结论**　暂时保留追踪。停止追踪可减少生成文件的提交差异，但仍需满足以下条件。

| 入口 | 当前证据与移除条件 |
| --- | --- |
| 社区市场与[手动安装](../../README.zh-CN.md#安装) | 均使用同一次发布的 `main.js`、`manifest.json` 和 `styles.css`。保留发布附件与校验，在不带根目录产物的检出环境验证构建、安装和升级。 |
| [开发安装](../../scripts/install.mjs)与本地测试 | 安装脚本直接复制根目录文件，独立测试也需要已有产物。移除前要保证从干净检出可先构建再安装或测试，并在缺件时给出明确提示。 |
| 其他分发方式 | 仓库内未发现直接下载主分支 `main.js` 的分发脚本。外部脚本及源码包直装仍需确认，依赖者应先迁移到对应版本的 Release 或从源码构建。 |
