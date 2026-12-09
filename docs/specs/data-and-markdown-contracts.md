# 数据与笔记格式契约

> 基线：**v1.17.0**（2026-12-04）｜ 管辖模块：`src/constants.js`、`src/readers.js`、`src/local-state-db.js`、`src/drivers/`、`src/usage-*.js`、`src/journal*.js`、`src/spiral-compat.js`、`src/conclusion.js`、`src/note-updates.js`、`src/autolog.js`、`src/sync.js`、`src/menubar-ipc.js`、`src/memory-*.js`、`src/dream*.js`

## 1. 日记任务行与 AI 记录

- **晚睡预设的凌晨睡眠**：手动整理与自动归类共用 `orderMorningSleep()`。启用的螺旋日程通过 `plugin.api.parseJournal()` 提供 `morningSleep: true` 时，将整块睡眠及其子项前移到同篇日记同组固定事件之前，保留标题、块号和子项；标题、分隔线和代码围栏划分列表范围；自动匹配会话排除这些睡眠块。
- **标题格式与记录规则层（`recordRules`）**：
  - 默认生成 `任务状态 + 🤖 + **总结标题**`；在「设置 → 记录 → 日记与归档 → 会话计时方式」按 `showTimeRange` 切换：**① 子块 `⏱`（默认，`showTimeRange: false`）**保留母块原文与人工预估/预约，实际起止时段实时落入子块 `- ⏱ HH:MM–HH:MM · 共 Xm · Xk tok · Agent`；**② 行首 `HH:MM-HH:MM`（传统，`showTimeRange: true`）**在自动与直绑母块行首写起止时间段。
  - 自动记录剥离原始路径、URL 与口语前缀，工作区项目与 Grok Bot 带 `项目名 -> ` 前缀（开 `projectWikiLink` 或经「更多」补齐写 `[[项目]] -> 任务名`，跳过非法链接字符），默认加粗不双重包裹；「记录规则细则」含 `boldTitle`、`projectPrefix`、`projectWikiLink`、`titleMax`（`22`）及 `autoLogGrokBotDoneMinutes`（`120`）。
  - `upsertClockLine` / `isAgentClockLine` 仅原地更新带 `<!-- ad-clock:... -->` 签名或同 Agent 尾缀的 Agent Deck 时段行，绝不覆盖或阻塞螺旋日程番茄钟等外部 `- ⏱` 子行。
  - 状态关键词映射：进行中 `DOING`，正常停顿 `PAUSED`，模型判断整件事做完的停顿态 `TOREVIEW`，阻塞/异常态对应 `NEEDOK` / `ERRORED` / `HITLIMIT` / `QUEUED`，归档或长闲置记 `DONE`。
- **拖拽绑定默认挂为非侵入子块（`bindInto` / `nestTask`）**：拖会话卡/任务到已有日注默认挂为缩进 `🤖` 子块（`kind: "child"`），零侵入保留目标原文与状态且不加粗，支持同日注挂多会话；已有日记 `🤖` 自动块则迁移降级并保留 `^blockId`、轮次与手写子备注。按 `⌥` 保持 1 对 1 直绑（`direct: true`）或合并（`mergeTasks`），按 `⌘` 同级新建。
- **用户标题保护**：已写出的父项标题与用户改过的 AI 标题按原文保留（`preserveTitle`），跳过空格压缩、时间前缀剥离与重复加粗，不因状态切换或整理覆盖。
- **关键词**：`DOING` / `NOW` / `IN-PROGRESS`、`TOREVIEW`、`NEEDOK`、`ERRORED` / `FAILED`、`HITLIMIT`、`QUEUED`、`DELEGATED`、`TODO` / `LATER`、`PAUSED` / `SUSPENDED`、`WAITING` / `WAIT`、`DONE`、`CANCELED` / `CANCELLED`、`TODOFORAI` / `TODO4AI` / `TODO2AI` / `TODOTOAI` 及 `[ ]`/`[/]`/`[x]`/`[-]`。块首同时识别全大写与全小写（不匹配首字母大写的普通英文词），内部归一化为大写；人工改写关键词锁定自动状态同步（内容继续记录）。
- **Obsidian Tasks**：识别 `- [i]`/`- [n]` 等单字符复选框并保留原文；整理读取其配置，将 `IN_PROGRESS`/`ON_HOLD` 映为 `DOING`/`WAITING`，`NON_TASK` 原位保留；手动完成优先目标 `DONE` 字符，其次 `[x]`。
- **日记定时派发**：开启后 `TODO [A/B/C] HH:mm @agent` 按日记日期与本机时区触发后台执行（兼容 `[#A]`，正文可接后或置子项）；先落 `QUEUED` 与块号再启动，错过记 `PAUSED` + ⏰；依原块号回写；私密/排除/属性/注释/围栏/已绑任务跳过。
- **手动工作日志**在「更多」切换「日志 / 周报 / 月报」，写入 `Agent Deck/工作日志/`，按日记格式命名（`YYYY_MM_DD` / `YYYY_Www` / `YYYY_MM`），周期跟随打开日记；正文为连贯短文且无注释，`## 手写补充` 后保留、其余重写；剥离块号，跳过私密与排除。
- **摘要短链、AI 总结与跨日续聊**：
  - 摘要长网址与文件路径使用 `[🔗](完整地址)`（不截断目标，编码空格与括号）；详细摘录与完整归档保留原文。
  - 用户输入清洗走 `src/prompt-text.js` 的 `cleanUserPrompt` / `isPromptText`；AI 自动记录（`❓`、简略 `任务：` 及模型摘要入参）额外走 `condenseUserPrompt`。
  - 日记仅写 `HH:mm`（不写日期），按 `dayCutoff` 分割：跨日延续会话保留在起始日日记并合并时段，同时在当天 AI 区幂等补写 `- 📎 续聊 [[<起始日>#^<blockId>|<标题>]] · <span?> · <轮次?> · <Agent> <!-- ad-cont:<短会话号>:<hash> -->`（无块号时自动补 6 位永久块锚 `^xxxxxx`；手改不覆盖，Dreaming 与螺旋日程自动跳过）；零点后新对话写入新一天。
  - 后台回答按清理后正文计数：`<= 500` 字直写子块；`> 500` 字写入 `Agent Deck/Answers/` 并在子块写双链（文件不写会话号或追踪注释，保留代码/命令/链接，不另调总结模型；状态存校验值，手改文件不覆盖）。普通会话结论长度默认 `350`（保留用户自定义值），与后台 `500` 字分流独立。
- **一个会话只认一条日记条目（`findSessionTask`）**：`findTask()` 按「🔗 深链 → `^blockId` → `<!-- ad-turn:<短会话号>:N -->` / `<!-- ad-summary:… -->` → 标题 key」定位，建项前先认领；已 `DONE` 条目仅在“本轮对话都记过”时复用，继续新聊仍按新条目记。
- **中断与额度不足（`aborted` / `quota`）**：DSH `turn/end` 带 `reason`；`aborted` 标 `r.aborted`，命中额度关键词的错误标 `r.quota` 并记会话状态 `limit`（落 `HITLIMIT`），无正文时也写入对应原因句；普通报错记 `ERRORED`。
- **AI 结论行格式与图标渲染（`src/record-icons.js`）**：新写入结论行为 `- 第N轮：**任务**：…；**结论**：…`（不带 `💬`；`❓` 与 `💬 累计总结：` 不变）。Live Preview（光标落入退回源码）与阅读视图将 `第N轮：` / 历史 `💬 第N轮：` 渲染为 `.ad-round-badge`（`16×16`、`top: -0.15em`，内层 `.ad-round-badge__num`，悬浮走 `t("第 {n} 轮", { n: round })`），`🤖` 渲染为 `.ad-agent-mark`（`16×16`、`top: -0.09em`，未知保留 `🤖`）；`parseLink()` 剥离 `obsidian://agent-deck` 前缀。
- **轮次文本不跨轮泄漏（`startRound`）**：`src/agent-ingestors.js` 换轮时清空 `live.lastText`，纯工具调用轮次不沿用上一轮末尾话语。
- **记录粒度**：简略 / 标准 / 详细（上限 `1000` / `3000` 字），变更仅作用于新开始轮次。
- **分区标记坏了分级无损自愈（`src/journal-layout.js` `healJournalLayout`）**：校验失败抛 `JOURNAL_LAYOUT_INCOMPLETE`，`organizeJournal`/`JournalOrganizer` 三层处理：① `repairJournalLayout`（非围栏拆行/去重框/补开闭/缺 1 分区按 `## 标题` 包回/`- ---` 还原 `---`）；② `stripJournalLayout` 后若 `hasBoundedJournalFrame` 识别到 `≥2` 个 `---`+`## 标题` 分区则无损重组；③ 仍失败才弹 `JournalMarkerModal`。`settings.journalMarkerIntroShown` 仅控首次说明，「现在整理一次」扫近 14 天可愈直修、余合并询问。
- **💬 结论分类与句法抽取（`src/journal.js` / `src/conclusion.js`）**：`conclusionKind()` 区分 `code`（上限 `conclusionMaxCode` 默认 `90`）与 `qa`（上限 `conclusionMaxQA` 默认 `200`；多轮合并 `conclusionMaxMerge` 默认 `180`；润色超时 `roundPolishTimeout` 默认 `60s`；4 档 `conclusionStyle`）。`conclusionSentence()` 按四级取「最后落点」：① 显式结论段；② 不超预算的单自然段；③ 末 6 段逆序跳过客套与下一步问句的首句实质句；④ 退回末段。润色成功优先模型 `summary`；`❓` 走 `oneSentenceConclusion()` 取开头。
- **API 消费确认与备用链**：`autoLogApiConfirm`（默认开）在自动调 `api` 时先弹 `setJournalApiConsent()`（macOS 用 `osascript`，其余走 `ApiConsentModal`，结果仅进程内 30m 有效；手动/关闭不问；无人可问回退本地，Dreaming 报错停）。`autoLogFailover`/`autoLogBackupProvider`/`autoLogCooldownMin` 默认关，仅限额/429/超时/启动失败/非零退出切备用并进 30m 进程冷却，`testJournalModel()` 只测主来源。
- **轮次窗口（`autoLogFirstRounds` / `autoLogSeen`）**：首次接入仅补最近 `autoLogFirstRounds` 轮（默认 `10`），之后仅补当天（按 `dayCutoff`）产生轮次；`trackedRounds()` 供 `autolog.js` 与 `sync.js` 共用，无时间戳轮次不受过滤，已有历史记录不裁剪；`autoLogSeen` 180 天懒清理、封顶 2000 条。
- **缺日记、共享建档与默认值**：`DEFAULTS.autoLog = true`、`pollSeconds = 30`、`autoLogMinMinutes = 1`；缺失当天日记统一由 `journalPolicy`（`getJournalPolicy()` / `promptJournalPolicyIfNeeded()` / `applySharedJournalPolicy()`）控制；允许自动新建且确有会话要写时，`AutoLog.createJournal` 按核心日记或配置模板（替换 `{{title}}`/`{{date}}`/`{{time}}` 及带格式变量）建文件，无会话不建笔记。
- **全 Agent 子代理屏蔽与沿父链归档继承**：
  - `AgentUsage.isSubagentSession(sid)` 在 `AutoLog`、`JournalSync` 与 `Delegator.resolveHandoffs` 统一跳过子代理（token 统计保留）；Claude Code 子文件带 `fc.sub` 不得反标母会话；Cursor 在事件早退前绑定父子；Antigravity 从子会话首条 `SYSTEM_MESSAGE`（`step_index === 0`）提取 `parentSid`。
  - 父会话归档/取消归档在统一追踪层沿父链（最多 8 跳、带环保护且不写子会话持久集）即时传递；父任务下已完成纯记录子代理子块由母块记录组吸收并随「更多 / 收起」折叠；`JournalSync.kidState` 将 `error` 子代理标 `FAILED`。
- **聚合端统一去重（`delegatedOwners`）**：T3 Code、Cindy、Orca 将底层转发会话接入 `AgentUsage.delegatedOwners`（支持沿父链最多 5 跳向上传递），在扫描、汇总、日记、看板、派发与设置页统计中全局去重，关闭聚合端后底层会话立即恢复；首次初始化与单卡重扫走 `mergeDelegatedOwners`，全量强扫/`rebuildUsage()` 前执行 `delegatedOwners.clear()`。
- **Muse 主动推送过滤**：`museTrackProactive` 默认 `false`，经 `nonProactiveIds` 仅追踪用户触发的多气泡回复链，过滤定时简报与主动推送。
- **DOING 时段、Claude 运行态与全 Agent 归档重激活**：
  - `DOING` 标题时段算至最近刷新（停下取末条事件），`⏱` 仅写真实活动时段，缺时留空；仅当自动记录及显式绑定会话全部归档才置 `DONE`，人工状态锁与 `🔗` 保留。
  - Claude 中断标记结束运行态；「现在」90s / 「最近的会话」20m 无活动显安静（参考日志与桌面活动时间）；桌面归档优先于日志运行态，日志已删则退出「现在」并保留历史用量。
  - 归档置 `DONE` 与重开转换统一收口于 `src/journal.js`（`isManualTaskState` / `markRecordDone` / `reopenArchivedRecord`）；`AgentUsage.isArchived(sid)` 汇总 `archived` / `archivedClaude` / `meta.archived`（各端同步与 `force: true` 跳过节流，`organizeJournal` 整理前强刷归档状态）；取消归档或产生新轮次后全部追踪 Agent 自动恢复追踪，同时保留人工 `DONE` 锁、真跨夜会话与 Grok Bot 闲置分段。

## 2. 内部定位标识与清理

- 行尾 `^mem-*` 渲染为小徽标（保留原文与双链）；新任务块号采用「Agent 前缀 + 1–2 个英文关键词 + 10 位短尾码」（改标题或模型不换号，兼容历史 `^ad-…` 与 UUID）。
- 编辑与阅读视图隐藏内部块号、UUID 及绑定行尾会话号；`DONE`/归档/整理清内部标识，保留 `🔗`、手写块号、`<!-- ad-pin -->`、手写内容、双向镜像锚点（`job.mirrored`/`rec.projectMirrored`/日记 `![[...]]`）与代码块；`stripInternalIdentifiers`（`src/harness.js`）非代码块剥除 `^ad-*`/`<!-- ad-* -->`/`<!-- ad-pin -->`。
- **大纲折叠**：多行后台回复（`tableEntries`）在大纲编辑/阅读视图折叠续行（`.ad-record-multiline-clamped`）并在展开后完整显示；已闭环 `❓ ^ad-q-*` + `✍️ ^ad-a-*`（后有 `J.RESULT_RE` 结论）随记录组折叠，待答提问与未发送回答始终可见。
- **关键对话记录 Pin（`<!-- ad-pin -->`）**：只从右键菜单或命令切换，插在行尾 `^blockId` 前；折叠模式下始终保留，`Dreaming` 在 `48000` 字符批预算内优先装入 `pinned: true` 块并提高权重。

## 3. 并发写入、整理与归档

- **写入队列**：按文件 FIFO 排队；`source` 编辑模式走编辑器事务，`preview` 及未打开笔记走 `Vault` 读写与 `Vault.process()`；模型等待在锁外完成，写回前校验笔记是否变更。
- **整理日志**：按 `---` → 正在做 → `---` → 还要做 → `---` → 已完成 → `---` 排列，**只整理顶格 AI 条目**（缩进子块与非 AI 条目原位保留）；重复整理不叠加分割线与分区，缺末框安全恢复。
- **写入职责与日界协同**：AI 自动建项、状态同步、归档记 `DONE` 与结论回写由 Agent Deck 独占；与螺旋日程共存时经 `src/spiral-compat.js` 与 `src/scan-coordinator.js`（`effectiveDayCutoff`）沿用螺旋日程日界。
- **跨文件同步与双向轻量镜像（`noteDispatchMirror` / `projectNoteAutoLink`）**：
  - `JournalSync`（`src/sync.js`）同步打开视图、当天日记及挂有 `jobs`/`taskBindings` 的未打开项目笔记（经 `_closedNoteSig` 跳过无变化文件），后台外部续聊未入 `job.conversation` 时回退 `readConversation()` 读磁盘全文再分流 `Agent Deck/Answers/*.md`。
  - 非日记派发在 `noteDispatchJournal: false && noteDispatchMirror !== false` 时向已存在当天日记 `## 正在做` 幂等插入 `- ![[笔记#^blockId]]`（兼容螺旋日程 `resolveMirrorLine`）；`AutoLog` 捕获 `projectFolders` 外部会话且 `projectNoteAutoLink !== false` 时向非私密项目笔记 `## AI 会话` 追加 `- ![[日记#^blockId]]`；`noteDispatchJournal: true` 放行非日记派发（含后台）直写日记且不再挂镜像。
- **日记路径与归档**：目录/格式留空时跟随核心「日记」→ Periodic Notes → 已有日记命名 → 库根/`YYYY-MM-DD`；已完成 AI 块归档（默认 `Agent Deck/done/已完成任务.md`）先写归档、成功再删源，冲突时保留源内容。
- 项目任务看板见[任务约定](../task-workflow.zh-CN.md)。

## 4. 持久化与口径

- **`data.json` 与 `~/.agent-deck/state.sqlite` 分层持久化（版本号见 [`architecture-and-boundaries.md`](architecture-and-boundaries.md)）**：
  - 启动加载经 `normalizeLoadedSettings` 迁移已退役旧键（`models.defaultByAgent`/`effortByAgent`、`journalAutoCreate`）后不再双写，并通过 `savePluginSettings` / `saveRuntimeState` / `savePluginJobs` 防止启动先写设置覆盖既有 `jobs`。
  - 当 `node:sqlite` 可用时，高频易变运行态（`jobs`、`autoLogState`、`autoLogSeen`、`workbenchWaves`、`lastScan`）与会话增量解析缓存统一落入 `~/.agent-deck/state.sqlite`（`LOCAL_STATE_DB_VERSION = 1`，一次性迁移旧 `data.json` / `.json.gz`），Vault `data.json` 仅留声明配置；旧运行时回退 `data.json` + `.json.gz`。
  - 常规配置与视图态含 `archiveTaskTurns`、`aiRecordExpanded`、`aiRecordClosed`、`aiRecordViews`、`taskBoardViews`、`projectTeams`、`projectFolders`、`noteDispatchSessions`、`museTrackProactive`、`menuBarPinnedSids`、`ambientSids`、`remoteHosts`（3 天清理，静默非授权通知；`todo4AI`/`todo4ai`/未绑定 `📝 派发草稿` 作为待派发队列，不改原文）、`menuBarAutoTitles`、`dream.*` 及 `ui.nowGroupBy`/`ui.recentGroupBy`；切换多视图不改写 Markdown 原文或块号。
- **缓存与版本门禁**：修改会话解析/清洗须递增 `USAGE_CACHE_VERSION`；变更日汇总结构或项目标签口径须递增 `SUMMARY_VERSION`；变更本地状态库或统一 Vault/FTS 索引表结构须递增 `LOCAL_STATE_DB_VERSION` / `FTS_SCHEMA_VERSION`（所有持久化与脚本资产版本号统一登记于 [`architecture-and-boundaries.md`](architecture-and-boundaries.md)）。
- **菜单栏与标题统一层**：macOS 菜单栏（`src/menubar/*.swift` 合成 `src/menubar.swift`，经 `src/menubar-ipc.js` Unix Socket NDJSON / 降级 `menubar.json`）与侧栏共用 `buildProjectGroups` / `buildNowStatusGroups` / `orderNowSessions`；标题层（`noteClientTitle` / `isPlaceholderClientTitle` / `resetTitles`）优先采用客户端真实标题、拒绝镜像/占位标题（`summary()` 仅采纳 `clientTitles`），无原生标题时仅在无需未授权计费 API 时后台生成简短标题，失败静默退回首句。
- **Token 让渡**：仅当螺旋日程实际匹配同一会话且含相应 token 时让出，否则由 Agent Deck 展示。
- **项目归属与「等你」口径**：以 `normalizeProjectRoot`（剥离 `/.claude/worktrees/...`）为唯一项目键，同名冲突才加最短父目录区分；临时目录（`/Codex/YYYY-MM-DD/...`、`/Cindy/owners/...`、`default-workspace` 等）不单独建项，子代理沿 `parentSid`/`parentCwd` 继承母会话项目；等待计数仅纳入 `needs-approval`、`queued`、活跃后台任务及 `WAIT_ACTIVE_MS = 30 分钟` 内非子代理 `wait`/`quiet` 会话。
- **Dashboard 回顾**：仅统计真实已存 token、去重耗时与会话数（缺失绝不估算，不改写日记或调外部模型），无 `🔗` 条目结合日期与 `autoLogState` 溯源项目（已在 macOS 实测；Windows 端未测）。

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
  - 外部纯 Node 内核 [src/context-core/](../../src/context-core/index.js) 同源打包为独立 CLI（`scripts/memory-query.mjs`）与 stdio MCP（`scripts/memory-mcp.mjs`），完整工具协议、`note-hygiene.js` 净化边界、FTS5/`cjk_bigrams`、9 家外部客户端接入与仅对 DSH 开放的 Direct Recall Hook 见 [`context-protocol.zh-CN.md`](context-protocol.zh-CN.md) 与 [`architecture-and-boundaries.md`](architecture-and-boundaries.md)。
- **派发草稿、载荷与反向回链**：草稿取子树末份 `📝`（`draft` → `dispatched`）；载荷按块号命名 `Agent Deck/派发/YYYY-MM-DD-^块号-<slug>.md` 并以「载荷绝对路径 + 冲突以文件为准」突破 12000 字限制；`- ⤴ [[记忆/…]]` 仅挂顶层块一次且自归一化；任务显式进度（`1%–99%`）原样保留并注入续作提示，`resolveMirrorLine`/`updateMirrorBlock` 供螺旋日程共享。
- **技能卡（`技能/<name>.md`）与被引用笔记**：技能卡保留 `body_hash` 防覆盖手改，每次最多 4 张、每张正文最多 650 字，草稿 `skill:` 优先且可读取本机文件的目的地收到真实 `SKILL.md` 路径；任务行内普通 `[[笔记]]` 解析为绝对路径供 Agent 读全文。
- **回复协议与信箱**：`- ❓ 第N轮：… ^ad-q-xxxxxxxx` 与 `- ✍️ 答：… ^ad-a-xxxxxxxx` 为原生列表项问答；`Delegator.writeResult`/`writeBackgroundResult` 在末 3 行含问句时幂等补写 `❓`（空白 `✍️ 答：` 不算已答），`enrichPrompt` 注入最近 3 轮问答 + 待答问题；回复信箱存在 `settings.replyInbox` 并在渲染前用 `stillPending` 回笔记核对防止状态漂移。

## 6. 记忆项目、图谱与项目术语审阅

- **记忆项目与领域**：Dream 优先继承来源任务与笔记的 `project`/`domain`，缺失或冲突落 `status: proposed` + `scope_pending: true`（审阅指定后消除）；`记忆.base` 保留已有自定义视图。
- **记忆图谱投影**：工作台打开图谱按规范项目名匹配（首屏仅有效且已确认记忆），单条一跳邻域支持显式打开待审/旧版；补充边由细则指向父条、替代边新版指向旧版、冲突双向，排除私密记忆与私密来源；术语审批历史按项目/术语表/规范词分组展示替代边，不改写原文件。
- **项目术语与学习信号**：术语正本位于 `Projects/<项目名>/术语表.md`（或主页 `glossary: "[[...]]"`）；任务下 `✍️ 答：术语更正：…`、`验收通过：…`、`已实测：…` 生成待审提案，工作台支持快捷更正（记日志并直达单条审阅）；替换/合并以 `revision_targets` 锁定旧版本，拒绝新版保留已批准替换记录防旧规则回流；投递口径仅计受控派发与绑定交互终端，Hook 独立维护去重。
- **Dream 分析扩展**：共用只读材料入口（跳过 `private: true` 与排除目录）；近期主题按出现天数/会话数排序并增量更新同篇主题笔记；个人风格分析按场景从用户原始消息取样，仅用户确认后才入长期记忆。
