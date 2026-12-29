# 数据与笔记格式契约

> 基线：**v1.28.0**（2026-12-27）｜ 管辖：`src/constants.js`、`src/tracking/readers.js`、`src/tracking/local-state-db.js`、`src/plugin-persistence.js`、`src/drivers/`、`src/usage-*.js`、`src/journal*.js`、`src/journal/spiral-compat.js`、`src/journal/conclusion.js`、`src/notes/updates.js`、`src/journal/autolog.js`、`src/journal/sync.js`、`src/menubar/ipc.js`、`src/memory-*.js`、`src/dream*.js`


## 1. 日记任务行与 AI 记录

- **晚睡预设的凌晨睡眠**：手动整理与自动归类共用 `orderMorningSleep()`；螺旋日程返回 `morningSleep: true` 时前移该睡眠块及子项到同日固定事件前，自动匹配排除这些睡眠块。
- **标题格式与记录规则层（`recordRules`）**：
  - 默认生成 `任务状态 + 🤖 + **总结标题**`；`showTimeRange: false`（默认子块 `⏱`）保留母块原文与预估，实际时段落 `- ⏱ HH:MM–HH:MM · 共 Xm · Xk tok · Agent`；`showTimeRange: true` 写行首 `HH:MM-HH:MM`。
  - 剥离路径/URL/口语前缀；工作区项目与 Grok Bot 带 `项目名 -> `（开 `projectWikiLink` 写 `[[项目]] -> `，跳非法字符）；`recordRules` 含 `boldTitle`/`projectPrefix`/`projectWikiLink`/`titleMax`（`22`）/`autoLogGrokBotDoneMinutes`（`120`）。
  - `upsertClockLine`/`isAgentClockLine` 仅更新带 `<!-- ad-clock:... -->` 或同 Agent 尾缀的行，不碰螺旋番茄钟。
  - 状态映射：进行中 `DOING`，停顿 `PAUSED`/`TOREVIEW`，阻塞/异常 `NEEDOK`/`ERRORED`/`HITLIMIT`/`QUEUED`，归档或长闲置 `DONE`。
- **拖拽绑定（`bindInto`/`nestTask`）**：默认挂为缩进 `🤖` 子块（`kind: "child"`）保留目标原文与状态；按 `⌥` 1:1 直绑/合并（`direct: true`/`mergeTasks`），按 `⌘` 同级新建。
- **用户标题保护与客户端修订同步（`preserveTitle` / `syncAutoTaskTitleLine`）**：已写出父项标题、手改 AI 标题、绑定/匹配用户任务、未改原客户端标题的 LLM 摘要、多会话归并项及 `DONE` 任务按原文保留（跳过压缩/剥时间/重加粗）；仅对自动创建、未手改、单会话且非 `DONE` 的任务行，在客户端原生/自定义标题（`clientTitle`/`customTitle`）新增或变更时原位同步更新标题与 `workLog` 键。
- **关键词与 Obsidian Tasks**：支持大写/全小写状态词（含 `TODOFORAI`/`TODO4AI`）与 `- [ ]`/`[/]`/`[x]`/`[-]` 及 Tasks 单字符复选框（`IN_PROGRESS`→`DOING`、`ON_HOLD`→`WAITING`、`NON_TASK` 原位保留），手改关键词锁定自动状态同步；手改完成保留日期/重复规则与块号。
- **日记定时派发**：`TODO [A/B/C] HH:mm @agent`（兼容 `[#A]`）按日记日期与本机时区落 `QUEUED` + 块号并执行，错过记 `PAUSED` + ⏰；依原块号回写，跳过私密/排除/围栏/已绑。
- `Agent Deck/` 代表 `dataDir`。迁移保留独立路径、冲突原件及手改投影。升级打开示例保留手改，待续迁时不自动创建。
- 「更多」生成日/周/月报到 `Agent Deck/归档/工作日志/`。沿用日记命名，无注释，保留 `## 手写补充`，跳过私密、排除和切换目录前的过期结果。
- **摘要短链、AI 总结与跨日续聊**：
  - 摘要长网址与文件路径使用 `[🔗](完整地址)`（不截断目标，编码空格与括号）；详细摘录与完整归档保留原文。
  - 用户输入清洗走 `src/core/prompt-text.js` 的 `cleanUserPrompt` / `isPromptText`；AI 自动记录（`❓`、简略 `任务：` 及模型摘要入参）额外走 `condenseUserPrompt`。
  - 日记仅写 `HH:mm`（不写日期），按 `dayCutoff` 分割：跨日延续会话保留起始日原条目并合并时段，当天 AI 区幂等补写 `- 📎 续聊 [[<起始日>#^<blockId>|<标题>]] · <span?> · <轮次?> · <Agent> <!-- ad-cont:<短会话号>:<hash> -->`（缺块号补 6 位永久块锚；起始日非 `DONE` 自动条目随客户端标题修订同步时，未手改的 `ad-cont:` 别名与签名同步刷新；今日渲染只读实时进度 `.ad-prog[data-continuation="1"]` 显示轮次/状态/步骤/token 且点击直达会话，手改保留，Dreaming 与螺旋跳过）；零点后新对话写入新一天。
  - 后台回答按清理后正文计数：`<= 1200` 字直写子块；`> 1200` 字按会话合并追加至 `Agent Deck/归档/对话/YYYY-MM/YYYY-MM-DD-标题.md`（冲突补短码，`## 第 N 轮` 幂等追加不覆写前轮手改），子块写本地一句话结论 + `#第 N 轮` 双链（无追踪注释、不另调模型）。普通结论默认 `350` 字，与 `1200` 字独立。
- **一个会话只认一条日记条目（`findSessionTask`）**：`findTask()` 按「🔗 深链 → `^blockId` → `<!-- ad-turn:<短会话号>:N -->` / `<!-- ad-summary:… -->` → 标题 key」定位，建项前先认领；已 `DONE` 条目仅在“本轮对话都记过”时复用，继续新聊仍按新条目记。
- **中断与额度不足（`aborted` / `quota`）**：DSH `turn/end` 带 `reason`；`aborted` 标 `r.aborted`，命中额度关键词的错误标 `r.quota` 并记会话状态 `limit`（落 `HITLIMIT`），无正文时也写入对应原因句；普通报错记 `ERRORED`。
- **AI 结论行格式与图标渲染（`src/ui/record-views/record-icons.js`）**：新写入结论行为 `- 第N轮：**任务**：…；**结论**：…`（无 `💬`；`❓` 与 `💬 累计总结：` 不变）。Live Preview（光标落入退回源码）与阅读视图将 `第N轮：` / 历史 `💬 第N轮：` 渲染为 `.ad-round-badge`（`16×16`、`top: -0.15em`，内层 `.ad-round-badge__num`，悬浮走 `t("第 {n} 轮", { n: round })`），`🤖` 渲染为 `.ad-agent-mark`（`16×16`、`top: -0.09em`，未知留 `🤖`）；`parseLink()` 剥离 `obsidian://agent-deck` 前缀。
- **轮次文本不跨轮泄漏（`startRound`）**：`src/tracking/agent-ingestors.js` 换轮时清空 `live.lastText`，纯工具调用轮次不沿用上一轮末尾话语。
- **记录粒度**：简略 / 标准 / 详细（上限 `1000` / `3000` 字），变更仅作用于新开始轮次。
- **分区标记坏了分级无损自愈（`src/journal/layout.js` `healJournalLayout`）**：校验失败抛 `JOURNAL_LAYOUT_INCOMPLETE`，`organizeJournal`/`JournalOrganizer` 三层处理：① `repairJournalLayout`（非围栏拆行/去重框/补开闭/缺 1 分区按 `## 标题` 包回/`- ---` 还原 `---`）；② `stripJournalLayout` 后若 `hasBoundedJournalFrame` 识别到 `≥2` 个 `---`+`## 标题` 分区则无损重组；③ 仍失败才弹 `JournalMarkerModal`。`settings.journalMarkerIntroShown` 仅控首次说明，「现在整理一次」扫近 14 天可愈直修、余合并询问。
- **💬 结论分类与句法抽取（`src/journal/index.js` / `src/journal/conclusion.js`）**：`conclusionKind()` 区分 `code`（上限 `conclusionMaxCode` 默认 `90`）与 `qa`（上限 `conclusionMaxQA` 默认 `200`；多轮合并 `conclusionMaxMerge` 默认 `180`；润色超时 `roundPolishTimeout` 默认 `60s`；4 档 `conclusionStyle`）。`conclusionSentence()` 按四级取「最后落点」：① 显式结论段；② 不超预算的单自然段；③ 末 6 段逆序跳过客套与下一步问句的首句实质句；④ 退回末段。润色成功优先模型 `summary`；`❓` 走 `oneSentenceConclusion()` 取开头。
- **API 消费确认与备用链**：`autoLogApiConfirm`（默认开）在自动调 `api` 时先弹 `setJournalApiConsent()`（macOS 用 `osascript`，其余走 `ApiConsentModal`，结果仅进程内 30m 有效；手动/关闭不问；无人可问回退本地，Dreaming 报错停）。`autoLogFailover`/`autoLogBackupProvider`/`autoLogCooldownMin` 默认关，仅限额/429/超时/启动失败/非零退出切备用并进 30m 进程冷却，`testJournalModel()` 只测主来源。
- **轮次窗口（`autoLogFirstRounds` / `autoLogSeen`）**：首次接入仅补最近 `autoLogFirstRounds` 轮（默认 `10`），之后仅补当天（按 `dayCutoff`）产生轮次；`trackedRounds()` 供 `autolog.js` 与 `sync.js` 共用，无时间戳轮次不受过滤，已有历史记录不裁剪；`autoLogSeen` 180 天懒清理、封顶 2000 条。
- **缺日记、共享建档与默认值**：`DEFAULTS.autoLog = true`、`pollSeconds = 30`、`autoLogMinMinutes = 1`；缺失当天日记统一由 `journalPolicy`（`getJournalPolicy()` / `promptJournalPolicyIfNeeded()` / `applySharedJournalPolicy()`）控制；允许自动新建且确有会话要写时，`AutoLog.createJournal` 按核心日记或配置模板（替换 `{{title}}`/`{{date}}`/`{{time}}` 及带格式变量）建文件，无会话不建笔记。
- **全 Agent 子代理屏蔽与沿父链归档继承**：
  - Codex 首个显式 ID 优先。最后一份有效日志换 ID 时清除旧元数据和子会话标记。若旧 ID 仅余缺源或回放失败的日志，保留用量，暂停写回和任务归档。
  - `AgentUsage.isSubagentSession(sid)` 供 `AutoLog`、`JournalSync`、`Delegator.resolveHandoffs` 跳过子代理（保留 token）；Claude `fc.sub` 不反标母会话；Cursor 早退前绑定父子；Antigravity 从首条 `SYSTEM_MESSAGE`（`step_index === 0`）提取 `parentSid`。
  - 父会话归档/取消归档在统一追踪层沿父链（最多 8 跳、带环保护且不写子会话持久集）即时传递；父任务下已完成纯记录子代理子块由母块记录组吸收并随「更多 / 收起」折叠；`JournalSync.kidState` 将 `error` 子代理标 `FAILED`。
- **聚合端统一去重（`delegatedOwners`）**：T3 Code、Cindy、Orca 将底层转发会话接入 `AgentUsage.delegatedOwners`（支持沿父链最多 5 跳向上传递），在扫描、汇总、日记、看板、派发与设置页统计中全局去重，关闭聚合端后底层会话立即恢复；首次初始化与单卡重扫走 `mergeDelegatedOwners`，全量强扫/`rebuildUsage()` 前执行 `delegatedOwners.clear()`。
- **Muse 主动推送过滤**：`museTrackProactive` 默认 `false`，经 `nonProactiveIds` 仅追踪用户触发的多气泡回复链，过滤定时简报与主动推送。
- **DOING 时段、运行态与归档重激活**：
  - `DOING` 算至最近刷新（停下取 `Math.max(meta.lastAt, roundLastAt)`），`⏱` 仅写实测时段（`showTimeRange: true` 时停等/阻塞态同补 `- ⏱`）；`JournalSync`/`archivePastDays` 回写旧日按 `originDay` 拼未拆分续段（`+1440`）；Antigravity 闲置 `server restart` 后无工具应答不计入时段/token/复活。全归档才置 `DONE`，保留人工锁与 `🔗`。
  - Claude 中断即停；「现在」90s /「最近」20m 无动静显安静；归档优先于运行态，删日志退出「现在」并留用量。
  - 归档/重开走 `src/journal/index.js`（`isManualTaskState`/`markRecordDone`/`reopenArchivedRecord`）与 `AgentUsage.isArchived`；取消归档或新轮次恢复追踪，保留人工 `DONE` 锁、真跨夜与 Grok Bot 闲置分段。

## 2. 内部定位标识与清理

- 行尾 `^mem-*` 渲染为小徽标（保留原文与双链）；新任务块号采用「Agent 前缀 + 1–2 个英文关键词 + 10 位短尾码」（改标题或模型不换号，兼容历史 `^ad-…` 与 UUID）。
- 编辑与阅读视图隐藏内部块号、UUID 及绑定行尾会话号；任务转 `DONE` 时通过 `markDoneCleanupPending` / `rec.doneMarkedAt` 预留 **10 分钟缓冲期（`DONE_CLEANUP_GRACE_MS`）** 以便误操作或短时间取消归档续聊无损接回，缓冲期满后的下次同步或整理再由 `cleanCompletedIdentifiers` 自动剥除内部标识（永久归档至完成笔记 `mergeArchive`、对外派发及导出仍立即剥除），同时保留 `🔗`、手写块号、`<!-- ad-pin -->`、手写内容、双向镜像锚点（`job.mirrored`/`rec.projectMirrored`/日记 `![[...]]`）与代码块；`stripInternalIdentifiers`（`src/delegation/harness.js`）非代码块剥除 `^ad-*`/`<!-- ad-* -->`/`<!-- ad-pin -->`。
- **大纲折叠**：多行后台回复在大纲编辑/阅读视图折叠续行（`.ad-record-multiline-clamped`）并在展开后完整显示；已闭环 `❓ ^ad-q-*` + `✍️ ^ad-a-*`（后有 `J.RESULT_RE` 结论）随记录组折叠，待答提问与未发送回答始终可见。
- **关键对话记录 Pin（`<!-- ad-pin -->`）**：仅从右键菜单或命令切换，插在行尾 `^blockId` 前；折叠保留，`Dreaming` 在 `48000` 字符批预算内优先装入并提权。

## 3. 并发写入、整理与归档

- **写入队列与核验**：按文件 FIFO 排队；锁内走 `applyNoteUpdate` 防死锁；`source` 走编辑器事务，其余走 `Vault` 读写/`process()`；模型等待放锁外。`canWriteSession`/`canArchiveSessions` 隔离已核验与待核验/回放失败会话（后者留用量，禁自动建档、共享任务贡献与自动归档），同步跳过代码围栏。
- **整理日志与分组排序**：按 `---` → 正在做 → `---` → 还要做 → `---` → 已完成 → `---` 排列，**只整理顶格 AI 条目**（缩进子块与非 AI 条目保留），重复不叠加分区且缺末框安全恢复；支持 `journalTaskOrder`（`status`/`newest`/`oldest`）与 `journalGroupByProject`（各分区内插 `### <项目> <!-- ad-journal-project -->`，关闭后整理即移除）。
- **写入职责与日界协同**：AI 写入由 Agent Deck 独占；与螺旋日程共存时以其作息为正本：`spiral-compat.js` / `scan-coordinator.js`（`readSpiralSchedule`/`handleDayCutoffChanged`）驱动 `UsageStore.cutoff`、笔记时间线、今日时间线与 Dashboard 口径，扫描中遇 `day-cutoff-changed` 排队补扫并清理旧分桶；`spiralUsageSnapshot` 附带 `shortSids` 越过 `autoLogState` 14 天窗还原跨日切片。
- **跨文件同步与双向轻量镜像（`noteDispatchMirror` / `projectNoteAutoLink`）**：
  - `JournalSync`（`src/journal/sync.js`）同步打开视图、当天日记及挂有 `jobs`/`taskBindings` 的未打开项目笔记（`_closedNoteSig` 跳过无变化文件），后台续聊未入 `job.conversation` 时回读磁盘再分流 `Agent Deck/归档/对话/*.md`。
  - 非日记派发在 `noteDispatchJournal: false && noteDispatchMirror !== false` 时向已有当天日记 `## 正在做` 幂等插 `- ![[笔记#^blockId]]`；`projectNoteAutoLink: true`（默认 `false`）时向非私密项目笔记 `## AI 会话` 镜像 `projectFolders` 外部会话与日记派发 `- ![[日记#^blockId]]`；`noteDispatchJournal: true` 直写日记不再挂镜像。
- **日志路径与归档**：留空沿用核心「日记」→ Periodic Notes → 已有命名 → 库根/`YYYY-MM-DD`；归档（默认 `Agent Deck/归档/已完成任务.md`）先写后删，冲突留源。
- **跨笔记项目任务指挥台**：统一 `projectFolders`、`type: project` 笔记与会话项目，支持 `ALL_PROJECTS_ID = "__all__"` 跨非私密项目汇总，兼容 `A/B/C` 与 `P0–P3`/`[#A-C]`、`formatProjectTodoLine`、`replyToTask`，含 5 列/6 视图与 `seenSids` 去重（详单见 [`../task-workflow.zh-CN.md`](../task-workflow.zh-CN.md)）。

## 4. 持久化与口径

- **`data.json` 与 `~/.agent-deck/state.sqlite` 分层持久化（版本号见 [`architecture-and-boundaries.md`](architecture-and-boundaries.md)）**：
  - 启动经 `normalizeLoadedSettings` 迁移旧键（`models.defaultByAgent`/`effortByAgent`、`journalAutoCreate`）后不再双写。`plugin-persistence.js` 的 `savePluginSettings`、`saveRuntimeState`、`savePluginJobs` 防止启动时覆盖已有 `jobs`。
  - `~/.agent-deck/state.sqlite`（v2）按库隔离运行态与本机配置（`RUNTIME_STATE_KEYS`/`LOCAL_CONFIG_KEYS`/`device_id`，临时库跳过）；`data.json` 留共享配置与 `sharedByName`（`onExternalSettingsChange()` 热重载）。`usage-devices/<deviceId>.json` 与旧 `usage.json` 按 CRDT 合并（含残差与本地优先于 SSH）。`autoLog` 冲突回滚 `autoLogSeen`，清理借 `onlyOwnedIds` 护他机 `DONE`。
  - 常规配置与视图态含 `archiveTaskTurns`、`aiRecordExpanded`、`aiRecordClosed`、`aiRecordViews`、`taskBoardViews`、`projectTeams`、`projectFolders`、`noteDispatchSessions`、`museTrackProactive`、`menuBarPinnedSids`、`ambientSids`、`remoteHosts`（3 天清理，`todo4AI` 待派发队列）、`menuBarAutoTitles`、`dream.*` 及 `ui.{nowGroupBy,recentGroupBy,sidebarProjects,projectBoard}`（v3，含 `projectLayouts`）；切视图不改写原文。
- **版本门禁**：解析、日汇总、数据库及 FTS 结构变动分别递增 `USAGE_CACHE_VERSION`、`SUMMARY_VERSION`、`LOCAL_STATE_DB_VERSION`、`FTS_SCHEMA_VERSION`。
- **菜单栏与标题统一层**：macOS 菜单栏（`src/menubar/*.swift` 合成 `src/menubar.swift`，经 `src/menubar/ipc.js` Unix Socket NDJSON / 降级 `menubar.json`）与侧栏共用 `buildProjectGroups` / `buildNowStatusGroups` / `orderNowSessions`；展示标题与兜底清洗统一经 L0 `src/core/session-title-core.js`（`resolveSessionDisplayTitle` / `resolveNativeClientTitle` / `fallbackSessionPromptTitle` / `isPlaceholderClientTitle` / `isNoisePathBase`），贯穿侧栏卡片、菜单栏、项目任务看板外部会话、注意力刻度尺、Dashboard 回顾、编辑器提示与日记同步（`noteClientTitle` 优先采用客户端真实标题并拒绝镜像/占位标题，无原生标题时依次回退 `menuBarAutoTitles`、去路径清洗首句与 `step`）。
- **Token 让渡**：仅当螺旋日程实际匹配同一会话且含相应 token 时让出，否则由 Agent Deck 展示。
- **项目与等待**：`sessionProjectResolver` 解析登记名，合并 linked/bare-mirror/临时 `git worktree`（线索归并，禁污染登记与派发根），手写双链优先。跨天续聊别名统一经 `formatCrossDayAlias()` 去重。默认去工作树，同名加父路径，子代理继承父链。仅计 `needs-approval`、`queued`、活跃后台及 30m 内 `wait`/`quiet`。
- **Dashboard 回顾**：仅统计真实已存 token、去重耗时与会话数（缺失不估算，不改日记或调模型），无 `🔗` 条目结合日期与 `autoLogState` 溯源项目。

## 5. 记忆库、派发载荷与注入口径

- **记忆库双模式（`settings.dream.store`）**：`text`（`长期记忆.md`）与 `files`（一文一条）一次性迁移后互斥，降级后的 `长期记忆.md` 仅刷新 `<!-- ad:memory:start/end -->`（排除 `private: true`）。
- **索引、常驻画像、看板与批量导入**：`renderMemoryIndex` 只收录 `state === "有效"` 且非私密条目；`renderMemoryProfileNote` 幂等刷新 `<dir>/常驻画像.md`（排除于条目之外）；`MemoryBoardView` 与 `MemoryReviewModal` 支持筛选、常驻切换、逐条审阅与冲突裁决；批量导入支持模式 A（0 Token 直拆列表/单条/`memories-*.json|.zip`）与模式 B（模型提炼），落盘自动补齐 `files` 模式与 `记忆.base`。
- **记忆文件系统、`记忆.base` 与 OKF v0.2 + 图谱字段**：
  - `memoryBase` 排除 `索引.md`、`log.md`、`提取规则.md` 与 `archive/`，保留已有自定义视图；`watchMemoryFolder` 对增改删重命名自动补全 `id`/`kind`/`type`/`state`/`status`/`date`、`verified` 元数据及 `title`/正文同步；新文件采用无日期短命题命名（`≤24` 字符，`polishShortTitles` 收敛至 20 字）。
  - frontmatter 必填 `id / title / kind / type / state / status（active|proposed|deprecated|rejected）/ date / sources[]`（外部 MCP `memory_propose` 统一落 `status: proposed` + `log.md` `MCP-Propose` 审计，人工确认后升 `active`）。
  - 可选 OKF 键含 `always_inject`、`event_date`、`status_at`、`description`、`project`、`applies_to`、`domain`、`tags[]`、`provenance`、`generated_by`、`verified*`（兼容标量与 `verified: [{ by, at }]`）、`verdict`、`valid_from`、`valid_until`、`stale_after`、`private`，以及 `"[[...]]"` 图谱边 `concepts[]`、`extends[]`、`project_link`、`source_notes[]`、`conflicts_with[]`、`supersedes[]`、`superseded_by`（列表项须加 YAML 引号）与可选脚注引文 `[^id]: [[X#^anchor]] "quote"`。
  - `<dir>/提取规则.md` 注入 Dreaming 提炼约束；`Dreaming.consolidate` 负责去重合并、双向清理旧 `conflicts_with` 与超期归档至 `<dir>/archive/`；`applyMemoryGraphPreset` 非破坏合入 `<vaultConfigDir>/graph.json`。
- **块号与注入降噪**：`^ad-*` 与语义任务号注入前剥除，`^mem-*` 与 6 位号永不剥除；`agentText` 遮蔽代码后去除 `**`、`%%…%%`、HTML 注释与零宽字符（不动 `__`）。
- **记忆检索、注入口径与纯 Node Context Core**：
  - 仅注入 `state=有效`（`status=active`、`verdict!=refuted`、未过期）且非私密条目，由「静态常驻画像（`always_inject && verified` → `ContextBundle.prefix.profileSection`）+ 动态任务检索（≤5 条 / ≤1200 字，超预算整条跳过不截断）」组成，并记录 `hitStats` 供体检与衰减/晋升提示；图谱扩散零词面仅放行 1 跳 / 显式 `refs` / 2 跳 `father` / 1 跳 `extends`/`extendedBy`，工作台副驾注入 `<400` 字四槽位简报。
  - `memory-query-core.js` 为信任等级（`human-reviewed` > `machine-confirmed` > `user-authored` > `ai-derived`，仅 `human-reviewed` 入静态画像）、时效、别名扩展（`expandQueryWithAliases`）、词法评分与常驻筛选的单一真源；`memory-store.js` / `vault-ops.js` 提供 `matchVerbatimQuote` 与 L0–L2 引文核验。
- **外部纯 Node 内核**：[src/context-core/](../../src/context-core/index.js) 同源打包为 CLI（`scripts/memory-query.mjs`）与 stdio MCP（`scripts/memory-mcp.mjs`）；工具协议、`note-hygiene.js`、FTS5、`cjk_bigrams` 与 9 家客户端见 [`context-protocol.zh-CN.md`](context-protocol.zh-CN.md)。
- **派发草稿、载荷与反向回链**：草稿取子树末份 `📝`（`draft` → `dispatched`）；普通短派发默认不写 `派发/`（仅草稿、`>12000` 字溢出或开 `saveDispatchSnapshot` 时落盘，默认不插正文，历史 `📄` 产物行随记录组折叠）；`- ⤴ [[记忆/…]]` 仅挂顶层块一次且自归一化；显式进度（`1%–99%`）原样保留并注入续作提示，`resolveMirrorLine`/`updateMirrorBlock` 供螺旋日程共享。
- **技能卡（`技能/<name>.md`）与被引用笔记**：技能卡保留 `body_hash` 防覆盖手改，每次最多 4 张、每张正文最多 650 字，草稿 `skill:` 优先且可读取本机文件的目的地收到真实 `SKILL.md` 路径；任务行内普通 `[[笔记]]` 解析为绝对路径供 Agent 读全文。
- **回复协议与信箱**：`- ❓ 第N轮：… ^ad-q-xxxxxxxx` 与 `- ✍️ 答：… ^ad-a-xxxxxxxx` 为原生问答；`Delegator.writeResult`/`writeBackgroundResult` 在末 3 行含问句时幂等补写 `❓`（空白 `✍️ 答：` 不算已答），`enrichPrompt` 注入最近 3 轮问答 + 待答问题；信箱 `settings.replyInbox` 用 `stillPending` 核对。见[写回契约](information-flow.zh-CN.md#写回契约)。

## 6. 记忆项目、图谱与项目术语审阅

- **记忆项目与领域**：Dream 优先继承来源任务与笔记的 `project`/`domain`，缺失或冲突落 `status: proposed` + `scope_pending: true`（审阅指定后消除）；`记忆.base` 保留已有自定义视图。
- **记忆图谱投影**：工作台打开图谱按规范项目名匹配（首屏仅有效且已确认记忆），单条一跳邻域支持显式打开待审/旧版；补充边由细则指向父条、替代边新版指向旧版、冲突双向，排除私密记忆与私密来源；术语审批历史按项目/术语表/规范词分组展示替代边，不改写原文件。
- **项目术语与学习信号**：术语正本位于 `Projects/<项目名>/术语表.md`（或主页 `glossary: "[[...]]"`）；任务下 `✍️ 答：术语更正：…`、`验收通过：…`、`已实测：…` 生成待审提案，工作台支持快捷更正（记日志并直达单条审阅）；替换/合并以 `revision_targets` 锁定旧版本，拒绝新版保留已批准替换记录防旧规则回流；投递口径仅计受控派发与绑定交互终端，Hook 独立维护去重。
- **Dream 分析扩展**：共用只读材料入口（跳过 `private: true` 与排除目录）；近期主题按出现天数/会话数排序并增量更新同篇主题笔记；个人风格分析按场景从用户原始消息取样，仅用户确认后才入长期记忆。
