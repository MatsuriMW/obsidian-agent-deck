# Agent Deck 跨 Agent 项目管理与 Multi-Agent Workbench 融合规范（Living Spec）

> 基线：**v1.28.1**（2026-12-29）｜ 状态：已落地
> 适用仓库：`obsidian-agent-deck`（不改动 `nautilus-spiral`）
> 管辖模块：`src/core/{board-search-matcher,task-timestamp-policy,attention-time-axis}.js`、`src/host/project-timeline-collector.js`、`src/projects/attention-model.js`、`src/projects/rules.js`、`src/projects/task-model.js`、`src/projects/task-index.js`、`src/projects/task-actions.js`、`src/ui/attention-ruler/{attention-ruler,ruler-header-controls,ruler-time-axis-view}.js`、`src/ui/modals/{project-create-modal,project-rules-modal,project-todo-modal,vault-pickers}.js`、`src/ui/project-board/{board-controller,board-jump-bridge,board-layout-persistence,board-snapshot-renderer,project-board-actions,project-board-cards,project-board-chrome,project-board-focus,project-board-layout,project-board-ruler-bridge,project-board-search-bar,project-board-stages,project-task-board}.js`、`src/ui/sidebar/{view,view-projects,view-cards}.js`、`src/ui/conversation/conversation-modal.js`、`src/ui/keyword/{keyword-style,task-status}.js`、`src/styles/`
> 范围：定义 Agent Deck 项目任务看板与侧栏项目文件夹视图的交互与数据契约，守住 **Markdown 为唯一正本、不做内置聊天壳、不估算假数据、跨端兼容与 `lint-arch`/`lint-design` 零报错**红线。

---

## 1. 设计取舍与融合边界

| 来源能力 | 决策 | 融合方案 |
| --- | --- | --- |
| **非对称注意力刻度尺** | **完整引入 + 双端复用** | 复用 L4 共享组件 `src/ui/attention-ruler/attention-ruler.js`（渲染、全高命中热区与统一 `flashRulerTarget`/`runRulerJump`/`hideAttentionRuler` 跳转收口），同时服务**项目任务看板顶部**与**侧栏项目文件夹顶部**（看板打开时侧栏自动隐藏刻度尺避免双尺干扰）；悬停浮层支持换行完整展示任务标题与抓取的上下文摘要，不显示 Agent 信息，且仅在「全部项目」看板显示所属项目名；单击优先定位当前或「全部」列表卡片，其次降级到侧栏项目会话或打开来源对话/笔记。 |
| **一键审批与决策闭环** | **改造引入（真写 Markdown）** | 针对 `NEEDOK`/`TOREVIEW`/`❓`/`ERRORED`/`TODO` 提供**三选一描边操作栏**（需要改动 / 正向确认或恢复 / 关闭 + 右侧 `[↪]` 暂退）、**证据关口**防盲批、卡内 `❓` 快捷选项直写 `✍️ 答：`（走 `applyReply`）与 **4 秒可撤回 Toast**。 |
| **多视图字重与字号调焦** | **完整引入** | 按视图目标自动切换排版焦距：待决策把待拍板/`❓` 放到最大最重；进行中凸显实时动态；看板/列表对已完成与已读折叠主动降噪；侧栏项目页按阻塞/置顶、常规活跃、静默拉开字重与颜色层级。 |
| **跨 Agent 与跨项目视角** | **重点增强** | 索引新增 `ALL_PROJECTS_ID = "__all__"` 跨全部项目聚合快照；看板新增「全部项目」选项、跨 Agent 筛选胶囊、6 主视图 Tab（`待决策 \| 进行中 \| 待派发 \| 智能体 \| 看板 \| 全部`，`预估时间` 收归 `…` 菜单）、侧栏 ↔ 看板双向联动锁定（单项目看板打开时侧栏吸顶并仅展示该项目的会话集）、右键多选批量派发、来源跳转返回条与最新优先对话回放。 |
| **卡片富渲染、项目元信息与下钻扩展** | **原生合规增强** | 卡片与时间轴接入 `MarkdownRenderer`、Logseq 状态 SVG Icon 与分组状态菜单、右键设定预估耗时(`~30m`)/优先级/重要性/编辑标题、单卡下钻(Zoom In)与子任务添加、`Grill-me`/`Articulate` 委派入口，及复用 `.ad-modal`/`.ad-form`/`.ad-card` 视觉语言的 `ProjectMetaModal`。 |
| **视图密度观察面** | **场景自适应** | 独立看板左下角固定**黑白放大镜视图密度浮窗**（支持折叠为放大镜迷你角标、`1/2/3` 快捷键与单卡/多选局部作用域）；嵌入式看板（`mountProjectTaskBoard`）与窄屏自动降级为顶栏紧凑 3 档分段开关。 |
| **角色权限墙 / 模拟推进 / 内置聊天壳 / 假优缺点与预算** | **明确排除** | Agent Deck 为个人真实工作台，不引入 `owner/executor/observer` 权限隔离、不引入 `+1/-1` 模拟、不自建内置聊天输入框（续聊/改方向走 `openFollowUp`/`openConversation`）、不伪造未采集的预算或优缺点分析。 |

---

## 2. 模块架构与文件清单（严守 0 循环依赖 & 单文件 `<= 1250` 行）

```text
L0 纯叶（零内部 src/ 导入 / 零正则后行断言）
  ├── src/core/board-search-matcher.js      # 空白分词 AND 匹配 + 片段提取（列序/时间轴/侧栏共用口径）
  ├── src/core/task-timestamp-policy.js     # 行内时刻解析(**HH:MM**/🤖 HH:MM) + exact/day/none 诚实三档仲裁（无日期绝不读 mtime）
  └── src/core/attention-time-axis.js       # 窗口边界(7d/30d/90d/all)、周末/月带(<=40节点)、O(N)等距分槽(48..160)、未标日期分离
L1/宿主数据边界
  └── src/host/project-timeline-collector.js # 惰性收集内存 /btw 旁问 + mtime 指纹缓存已确认 Dream 记忆（private/excludedDirs/proposed 隔离）
L3 纯领域模型（零 DOM / 零 Obsidian API）
  ├── src/projects/attention-model.js   # 注意力高度/叠片/分段、优先级兼容映射、遇阻 diff、跨 Agent 聚合、6点分页、v4 设置与布局
  ├── src/projects/task-model.js        # 接入 task-timestamp-policy 诚实时间戳、行内优先级、todo4AI/@agent 写入格式
  ├── src/projects/task-index.js        # __all__ 跨项目快照与索引查询（传 dayCutoffHours 与 frontmatter date）
  └── src/projects/task-actions.js      # 状态、优先级、耗时、标题、子任务、回复与项目笔记/日志写回（applyNoteUpdate 防嵌套锁）
L4 视图与共享组件（零 innerHTML / 走 ManagedTimers & ui-reactive）
  ├── src/ui/attention-ruler/attention-ruler.js        # 共享刻度尺公开 API 门面、Pin Dock（上限 5）、Focus 步骤时间轴尺
  ├── src/ui/attention-ruler/ruler-header-controls.js  # 共享标尺顶栏（列序|时间轴、时间窗、图层开关、未标日期(N)、命中步进器）
  ├── src/ui/attention-ruler/ruler-time-axis-view.js   # 共享等距时间轴视图（.ad-ruler-time 日带、reconcileKeyed 刻线、复用悬停浮卡）
  ├── src/ui/project-board/project-board-ruler-bridge.js # 看板标尺桥接、jumpBoardToKey/TimelineEvent 与双模式搜索投影
  ├── src/ui/project-board/project-board-search-bar.js   # 看板实时搜索框（IME 保护、120ms 防抖、/ 聚焦、Esc 清空、Enter/Shift+Enter 步进）
  ├── src/ui/project-board/project-board-cards.js    # 看板/大纲卡片、面包屑、三选一审批、证据关口、内联 ❓ 回复、6 点展开、技术详情
  ├── src/ui/project-board/project-board-focus.js    # 黑白可拖拽海拔浮窗（含嵌入降级）、专注批阅双栏、4 秒撤回 Toast
  ├── src/ui/project-board/project-task-board.js     # 看板视图生命周期壳、嵌入式挂载与对外 API 门面
  ├── src/ui/project-board/board-controller.js       # 状态初始化、导航历史、快添/日志/状态写入、搜索与时间轴加载
  ├── src/ui/project-board/board-snapshot-renderer.js # 过滤、注意力画像、阶段/专注分发与快照 DOM 协调
  ├── src/ui/project-board/board-layout-persistence.js # 单项目布局持久化、恢复/清除与列序同步
  ├── src/ui/project-board/board-jump-bridge.js      # 来源跳转返回条与侧栏项目高亮双向联动
  ├── src/ui/project-board/project-board-{actions,chrome,layout,stages}.js · src/ui/modals/{project-create-modal,project-rules-modal,project-todo-modal,vault-pickers}.js
  └── src/ui/sidebar/{view,view-projects,view-cards}.js # 侧栏项目页刻度尺、Pin Dock、1 击循环优先级、阻塞直达、字阶分级
样式与动效（100% 过 lint-design.mjs & checkCssViewOwnership）
  └── src/styles/{base/tokens.css, base/attention-ruler.css, views/project-task-board.css, views/project-board-cards.css, views/project-board-focus.css, views/sidebar-cards.css, base/motion.css}
```

---

## 3. 数据契约与持久化设计

### 3.1 设置持久化（`settings.ui.projectBoard` v4，`PROJECT_BOARD_UI_VERSION = 4`）
`ui.sidebarProjects` 保留 `priority: "A" | "B" | "C" | ""`。可选的 `journalLinks` 按 `{source, name, path}` 记录本地目录与已登记项目的关联，旧配置缺省为空。侧栏、看板和日记共用 `sessionProjectResolver`。按目录推断时，登记、手动、固定和客户端目录中最具体的匹配优先，同一路径优先使用登记名；linked git worktree（含 Cursor / Grok Build / Codex / Claude / 通用 `git worktree`）在 `normalizeProjectRoot` / `sessionProjectResolver` 中自动归并回主仓并拒绝子模块，已删除 worktree 仅在唯一命中时兜底；bare-mirror 与临时守护进程 worktree（如 `~/.local/state/*/worktrees/`、`~/.agent-deck/worktrees/`）仅提供仓库线索做唯一命中归属，未命中时不会污染 `normalizeProjectRoot` 或生成幽灵项目。任务索引在筛选候选笔记前解析归属，显式 Markdown 优先。待启动任务与已追踪会话按相同归属分组，原始工作目录和派发路径不变。日记按项目整理时，有效关联目录与主目录共用登记项目名，手写的已登记项目双链优先于会话推断。改名、重绑、隐藏目标或解绑后，旧关联失效。改名后须按新名称重新关联。回归见 `test/organize-journal.test.mjs`、`test/project-folders.test.mjs` 和 `test/project-task-index.test.mjs`。
```js
ui.projectBoard = {
  version: 4,                   // PROJECT_BOARD_UI_VERSION = 4
  tabOrder: ["decision", "progress", "publish", "agents", "board", "list"],
  altitude: 0,                  // 0=简洁(默认) / 1=详情 / 2=技术
  altitudeDock: { collapsed: false },
  pinnedTasks: [],              // 最多 5 条 task.key
  manualOrder: {},              // groupKey -> task.key[]
  readDigests: {},              // task.key -> "<recordsLen>:<sortTs>:<hasQ>:<kw>:<runtimeState>:<excerptLen>"
  timelineOrder: "asc",         // 专注批阅默认 旧↓新 ("asc")；信息流默认 新↓旧
  rulerMode: "status",          // "status" (1:1 列序) | "time" (等距时间轴 Time Texture)
  rulerWindow: "30d",           // "7d" | "30d" | "90d" | "all"
  rulerLayers: { tasks: true, sessions: true, btw: true, memories: true },
  projectLayouts: {},           // canonicalProjectKey -> { viewMode, columnOrder, tabOrder, altitude, timelineOrder, focusSplitRatio, includeExternal, sourceFilter, agentFilter, rulerMode, rulerWindow, rulerLayers, savedAt }
};
```

### 3.2 优先级兼容映射（`normalizePriority`）
全站维持 `A / B / C` 既有语义，并兼容笔记手写 `P0–P3`：
- `"A" | "P0"` → `{ code: "A", tier: "p0", rank: 3 }`（底边红条 `--ad-prio-a`）
- `"B" | "P1"` → `{ code: "B", tier: "p1", rank: 2 }`（底边琥珀条 `--ad-prio-b`）
- `"C" | "P2"` → `{ code: "C", tier: "p2", rank: 1 }`（中性徽标，不占底边条）
- `"P3" | ""` → `{ code: "", tier: "", rank: 0 }`

### 3.3 注意力刻度尺编码规则
1. **双轨语义（结构桶 `tone` + `keyword.css` 一致色调 `colorTone`）**：
   - 结构桶 `tone` 保持 6 档（`failed | review | doing | paused | todo | done`），控制高度（`100 | 68 | 40`）、分区（`attention | active | settled`）与叠片。
   - 颜色语义 `colorTone`（挂载 `data-color`，由 `resolveSemanticColorTone` 解析）与 `src/styles/views/keyword.css` / `tokens.css`（`--ad-ruler-*`）逐色对齐：`failed` / `hitlimit` / `needok` / `toreview` / `waiting` / `doing` / `delegated` / `queued` / `paused` / `suspended` / `todo4ai` / `todo` / `done` / `cancelled`，统一驱动刻度尺柱体、悬停状态标签、钉选圆点、步骤进度条与卡片状态胶囊。
   - **结构桶（默认 / 侧栏）与空间对齐模式（`groupBy: "columns"`）**：
     - 侧栏与单阶段视图保持 `failed | review | doing | paused | todo | done` 语义高度与分区；
     - 在**看板（`board`）**与**全部（`list`）**视图下，`groupBy: "columns"` 按用户当前的 `settings.ui.projectBoard.columnOrder` 分组（`col:<id>`），使上方刻度尺成为下方看板/分组列表的 1:1 左右/上下空间缩略导航。
2. **任务级 `taskAttentionProfile(item, ctx)`**：
   - `failed`（`ERRORED`/`HITLIMIT`/`FAILED` 或 `runtimeState ∈ {error,limit}`）：`height: 100`，`segment: "attention"`
   - `review`（`NEEDOK`/`TOREVIEW`/`WAITING`、`hasPendingQuestion` 或 `runtimeState === "needs-approval"`）：`height: 100`，`segment: "attention"`
   - `doing`（`DOING`/`NOW`/`IN-PROGRESS`/`DELEGATED` 或在跑/排队会话）：`height: unread ? 68 : 40`，`segment: "active"`
   - `paused`（`PAUSED`/`SUSPENDED`）：`height: unread ? 68 : 40`，`segment: "active"`
   - `todo`（`TODO`/`todo4AI`）：`height: kw === "todo4AI" ? 68 : 40`，`segment: "active"`
   - `done`（`DONE`/`CANCELLED` 或已结束会话）：`height: 40`，`segment: "settled"`
   - **叠片 `tier`（`0 | 1 | 2`）**：由真实信号量算出（不伪造未读数）：
     `signal = (hasPendingQuestion ? 2 : 0) + (runtimeState === "needs-approval" ? 2 : 0) + (unread ? Math.min(3, recordLines.length || (excerpt ? 1 : 0)) : 0) + (sids.length > 1 ? 1 : 0)`；已结项恒为 `0`。
3. **项目级 `projectAttentionProfile(folder, detail)`**：
   - `error/limit > 0` → `failed / 100 / attention`（`colorTone: failed | hitlimit`）；`attention/waiting > 0` → `review / 100 / attention`（`colorTone: needok | waiting`）；`running/queued > 0` → `doing / 68 / active`（`colorTone: doing | queued`）；其余 → `done / 40 / settled`。
   - `load = error + limit + attention + waiting + running` → `tier = load >= 3 ? 2 : load >= 1 ? 1 : 0`。
   - `activityClass`：`is-attention`（有阻塞或已置顶）/ `is-active`（在跑）/ `is-quiet`（静默）。
4. **突发遇阻拔高动画（`diffEscalations`）**：仅当 `prevHeight > 0 && prevHeight < 100 && nextHeight === 100` 时挂 `.is-escalating` 与 `--ad-from-h`，播完即清理。
5. **等距时间轴模式（Time Texture，`rulerMode: "time"`）与双模式搜索投影**：
   - **诚实三档时间戳（`task-timestamp-policy.js`）**：`exact`（会话/任务/行内 `**HH:MM**` 或 `🤖 HH:MM` 含 `dayCutoff` 凌晨修正）、`day`（日记路径 / 日志 frontmatter `date` / Dream 优先 `eventDate`，浮卡仅展示 `YYYY-MM-DD` 绝不伪造 `12:00`）、`none`（无日期项目任务绝不读取 `file.stat.mtime`，归入可点击 `未标日期 (N)` 胶囊）。
   - **等距分槽与日带上限（`attention-time-axis.js`）**：窗口 `7d/30d/90d/all`、`O(N)` 等距分槽 `48..160`、周末/月带严格 `<= 40` 节点、轴标 `<= 8`；空时段保留留白呈现真实时间肌理；多事件槽连点循环跳转（自动展开 `_doneLimit` / `_agentsSettledOpen` 并写入 `recordBoardJumpBack`）。
   - **惰性宿主叠加层（`project-timeline-collector.js`）**：`rulerMode === "status"` 且无搜索词时零开销跳过；时间轴或搜索态下惰性收集内存 `/btw`（含笔记 `💡 旁问：`）与 mtime 指纹缓存的已确认 Dream 记忆，严格执行 `private: true` / `excludedDirs` / `status: proposed` 闭环隔离。
   - **双模式实时搜索投影（`board-search-matcher.js` + `project-board-search-bar.js`）**：列序模式保持完整列地理，非命中压至 `opacity: 0.16`，命中亮 `--ad-ruler-hit` 顶帽，当前步进项加 `.is-search-current`；时间轴模式跨任务/会话/`/btw`/记忆同步点亮时间簇并在浮卡展示命中片段；支持 IME 保护、120ms 防抖、`/` 聚焦、`Esc` 清空、`Enter`/`Shift+Enter` 步进。
   - **零重复标尺不变量**：看板处于 `status` 或 `time` 任一模式可见时，侧栏 `view-projects.js` 均隐藏自身标尺。

### 3.4 跨项目索引与既有测试兼容边界
- `ProjectTaskIndex.snapshot("__all__")`：跨全部非私密项目汇总任务与外部会话，共享 `this.cache` 单次解析，为每条记录附带 `projectId`、`projectName`、`projectNotePath`、`projectCwd`、`projectPriority`。
- **兼容既有测试**：`ProjectTaskBoardView` 默认 `viewMode` 保持 `"board"`；当前打开笔记未匹配项目时停在 `""`（不扫描、`_columnsEl.hidden === true`）；保留 `_columns`、`_listGroups`、`_addTodoEl`、`_sourceFilterEl`、`_extToggleEl`、`_boardModeBtn`、`_listModeBtn` 及卡片 `_detailsBtn`（英文文案匹配 `View conclusions & records (N)`）等全部既有句柄。

---

## 4. 交互与排版规范矩阵

### 4.1 看板 6 主视图 + 跨 Agent 协同 + 侧栏联动
- **吸顶 3 层**：Row 1（左侧固定 `<`/`>` 历史 + 定宽项目选择器含「全部项目」+ 新建项目 `+` 按钮 → 右侧幽灵按钮组「项目规则 / 项目笔记 / 梳理日志 / 小队拆解」+ 分割线 + 工具图标「保存项目布局 / 刷新状态 / 溢出 `…`」含 `预估时间` / 项目布局保存·恢复·清除 / `重置看板列顺序`）→ Row 2（可拖序 6 主视图 Tab：`待决策 [N]` / `进行中 [N]` / `待派发 [N]` / `智能体` / `看板` / `全部`）→ 快速添加 TODO 栏［默认写入绑定项目笔记；未绑定项目笔记时弹窗选择「绑定已有项目笔记 / 新建项目笔记 / 添加到今日日记」］与来源筛选 + 跨 Agent 筛选胶囊 → Row 3（注意力刻度尺［在看板/全部视图下严格同步 `columnOrder` 空间分段］ + Pin Dock 最多 5 项 + 项目日志条）。看板与全部列表的 `todo` 列内不再重复渲染行内新增输入框；两处均可拖拽列标题自由调整柱子/分组顺序，无独立保存布局时持久化至 `settings.ui.projectBoard.columnOrder`，有独立布局时仅更新当前工作态直至点击「保存当前项目布局」。
- **右键菜单与缓存**：卡片右键菜单顶部不展示置灰任务名，直接从操作项开始。`ProjectTaskIndex` 按 `revision`/运行态签名缓存快照并过滤非 `.md`/排除目录事件；`updateBoardCard` 与 `_renderSnapshot` 按渲染签名跳过无变化 DOM 重建，切换项目优先展示缓存快照再静默校验。
- **新建项目**：看板顶部与侧栏项目页均提供「新建项目」（`CreateProjectModal`），支持纯笔记项目（双端可用）、绑定/新建本地工作目录（桌面端）或两者同步创建，复用 `createProjectNote` 守卫私密笔记。
- **刷新状态**：看板顶部与专注批阅头部提供带转圈反馈的「刷新状态」按钮，桌面端串联 `refreshExternalState` + `rescanAndLog`/`scanNow` 与索引强制刷新并防重入，移动端跳过本地扫描仅刷新笔记任务索引。
- **单击折叠与右键多选**：单击卡片正文折叠/展开当前卡（保留选区划词保护）；多选收口至卡片右键菜单（`多选卡片 / 加入多选 / 取消多选此卡 / 清空选择`）、`⌘/Ctrl+单击` 及进入多选态后显现的复选框。
- **侧栏项目页吸顶与看板联动**：侧栏项目页顶部时间范围（`7/30/120 天`）与注意力刻度尺严格吸顶固定，仅下方列表滚动；只要项目任务看板可见，侧栏隐藏自身注意力刻度尺（单项目看板下仍同步锁定只显示该项目及其会话集合）。侧栏项目列表与看板「选择项目」下拉共用 `buildVisibleProjectRows`（`src/projects/session-groups.js`），实时同步手动添加/置顶/优先级/排序、隐藏排除（含 macOS `/var` ↔ `/private/var` 别名）、时间窗与新活跃工作目录发现。
- **顺序冻结快照**：在 `list`（全部）与 `decision` 视图内，折叠/展开或后台刷新不改变当前排列，仅在切项目、切 Tab、手动刷新或执行状态变更时重排。
- **「项目规则」双向同步**：侧栏「编辑项目规则」与看板「项目规则」直读本地 `AGENTS.md`/`CLAUDE.md`（mtime 缓存，无 `AGENTS.md` 时不遮蔽 `CLAUDE.md`）；弹窗支持「结构化 / 原文」双栏（缺 Goals/Non-Goals 时默认直开原文，横幅自动回退首段摘要；仅改个人备注与参考资料不碰规则文件；写回前以内容哈希防外部改动覆盖）；参考资料由 `src/projects/rules.js` 统一归一化，支持「库内参考笔记 / 库外本地文件（`refFiles`）/ 库内文件夹 / 本地文件夹」四类条目并留在插件本地。
- **状态胶囊自适应**：卡片左上角状态胶囊与文本行共用弹性布局，按「待决策 / 专注 / 看板」与视图密度自动缩放字号、内边距和省略截断；点击笔记任务打开状态菜单，点击外部会话可记入笔记并设状态。

### 4.2 待决策行动栏、内联 `❓` 回复、右键二级状态菜单与 4 秒撤回
- **所有待决策卡片第 1 按钮统一为调整状态**：笔记任务展示 `[图标 当前状态 ⌄]`，外部会话展示 `[记入任务 ⌄]`（选择状态后写入项目笔记或今日日记并附带 `linkLine` 会话链接）；正交按钮仅按真实能力出现：`继续追问`（可续聊走 `openFollowUp`）、`派发`/`重派`（未派发走 `gripSend`，重派走 `openDelegateModal`）与 `查看会话`。
- **右键二级菜单与三角原则**：`openBoardCardContextMenu` 的「修改任务状态」（或外部会话「记入任务」）改为二级子菜单，按 `TODO / DOING / PAUSED / DONE` · `CANCELLED / FAILED / SUSPENDED` · `LATER / WAITING` · `AI 状态 >` 顺序渲染；看板及共享状态菜单统一接入 `enableMenuSafeTriangle` 安全三角通道保护（斜向移入子菜单不误切，垂直移向兄弟项零延迟，支持 2→3 级嵌套）。
- **带 `❓ 待回复`**：卡内前置提问块 + `suggestOptions()` 快捷选项芯片 + 单行输入 + `先记下` / `回答并继续`（直走 `applyReply` 写入 `- ✍️ 答：`）。
- **4 秒撤回 Toast**：所有写状态动作均触发 4 秒倒计时 Toast，点击「撤回」原路写回 `prevKw` 并移除本次「已决策」记录。

### 4.3 多视图字重与字号调焦矩阵

| 视图类 | 一级焦距 | 二级引导 | 已完成降噪 |
| --- | --- | --- | --- |
| `.is-view-decision` | 待拍板问题 / `❓`：`16px / 700`；状态胶囊 `11.5px` | 面包屑 `11.5px`（项目 `700`）；摘要 `13px / 400` | 「已决策」档案：`12.5px / 500` `--ad-muted` |
| `.is-view-progress` | 最新进展 / 清单主行：`14.5px / 600` | 母块 `12px / 700`；实时呼吸行 `11.5px` 等宽 | — |
| `.is-view-board` | 待确认/异常标题 `13.5px / 650`；胶囊紧凑 `10.5px` | 列头 `12.5px / 650`；待办标题 `13px / 550` | 已完成列：`12.5px / 450` `--ad-muted` |
| `.is-view-list` | 未完成 L1 标题 `13.5px / 600`；最新步/`❓` `550` | 子步骤 `12.5px / 400`；六点 `…… N 项` 原位展开 | `.is-settled`：`12.5px / 450` |
| `.is-view-agents` | 步骤正文：`13.5px / 450` (`--ad-ink`) | 反链面包屑 `12px`（项目 `650`） | 已结项折叠：`12px / 450` |
| `.is-view-focus` | 专注主标题：`clamp(18px, 2.2vw, 22px) / 700`；状态胶囊 `11.5px` | 结论 `13.5px / 550`；时间轴选中步 `13px / 550` | 非选中步：`12.5px / 400` `--ad-muted` |
| `.ad-projfolder`（侧栏） | `.is-attention` 项目名 `12.5px / 700`；在跑会话 `12px / 650` | `.is-active` 项目名 `12px / 600`；备注 `11px` | `.is-quiet` 项目名 `12px / 500` `--ad-muted`；历史会话 `11.5px / 450` |

### 4.4 视图密度（3 档放大镜）与专注批阅双栏
- **视图密度**：`0 简洁`（收起折叠，只看摘要与审批） / `1 详情`（展开记录、默认 5 条 + 六点省略号、诊断与来源） / `2 技术`（叠加 Agent/SID/cwd/行号/Token/状态选择器）。
- **固定左下角浮窗与降级**：独立看板固定左下角放大镜图标黑白浮窗（不显示「海拔」字样，可折叠为放大镜迷你角标，头部显 `全局` / `仅此卡` / `已选 N 项` + `×`）；嵌入式看板与 `<= 680px` 窄屏降级为顶栏紧凑 3 档分段开关。键盘流：`1/2/3` 切密度、`↑/↓` 移动聚焦卡、`Enter` 进专注批阅、`Esc` 清选或退批阅。
- **专注批阅双栏**：左主任务大纲、审批与默认折叠的子任务子卡（点击展开预览/来源，点 `↳` 继续下钻）+ 可拖宽分割条 + 右侧时间轴（默认 `旧 ↓ 新`、`⇅` 切序、`全部 / ❓ / 💬` 过滤、`全部展开/全部折叠`、6 点展开），每条过程步骤默认渲染为折叠子卡（点击展开正文，点击顶部步骤刻度尺自动展开并定位），头部附「刷新状态」按钮。

---

## 5. 工程硬约束（避免返工）

1. **`lint-design.mjs`**：0 硬编码色值（色源全部进 `src/styles/base/tokens.css`，刻度尺叠片用 `color-mix()` 与 `var(--background-primary)`）；0 `backdrop-filter`；0 新增 `linear-gradient`（`sidebar-cards.css` 已达上限 3，海拔轨道改用纯 DOM 宽度填充条）；0 `!important`（降级统一写 `base/motion.css`）；0 硬编码字体。
2. **`eslint.config.mjs` & `lint-arch.mjs`**：0 `innerHTML`；0 裸 `setTimeout`（全部走 `ManagedTimers`）；L4 禁含原始文法标记；所有 `test/*.test.mjs` 登记到 `scripts/run-tests.mjs`；所有 `t()` 字面量同步 `en/view.js` 与 `zh-TW.js`；`main.js <= 4.2 MiB`、`styles.css <= 512 KiB`。
3. **无头 DOM 兼容**：`test/helpers/load-plugin.mjs` 使用 `createFakeElement`，所有 `getBoundingClientRect` / `scrollIntoView` / `clientWidth` / `window` / `document` 均做安全空防护。
