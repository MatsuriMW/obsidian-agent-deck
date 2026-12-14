# Agent Deck 跨 Agent 项目管理与 Multi-Agent Workbench 融合规范（Living Spec）

> 状态：已落地并通过全量门禁
> 适用仓库：`/Users/chenchen/claude/agent-deck`（不改动 `nautilus-spiral`）
> 管辖模块：`src/project-attention-model.js`、`src/project-attention-ruler.js`、`src/project-board-cards.js`、`src/project-board-enhancements.js`、`src/project-board-focus.js`、`src/project-rules.js`、`src/project-meta-modal.js`、`src/project-task-model.js`、`src/project-task-index.js`、`src/project-task-board.js`、`src/view.js`、`src/view-projects.js`、`src/view-cards.js`、`src/conversation-modal.js`、`src/keyword-style.js`、`src/task-status.js`、`src/styles/`
> 目的：将 Multi-Agent Workbench 原型的核心认知与交互机制完整融入 Agent Deck 项目管理（项目任务看板 + 侧栏项目文件夹视图），同时严格守住 Agent Deck **Markdown 为唯一正本、不做内置聊天壳、不估算假数据、跨端兼容与 `lint-arch`/`lint-design` 零报错**红线。

---

## 1. 设计取舍与融合边界

| 来源能力 | 决策 | 融合方案 |
| --- | --- | --- |
| **非对称注意力刻度尺** | **完整引入 + 双端复用** | 复用 L4 共享组件 `src/project-attention-ruler.js`（渲染、全高命中热区与统一 `flashRulerTarget`/`runRulerJump`/`hideAttentionRuler` 跳转收口），同时服务**项目任务看板顶部**与**侧栏项目文件夹顶部**（看板打开时侧栏自动隐藏刻度尺避免双尺干扰）；悬停浮层支持换行完整展示任务标题与抓取的上下文摘要，不显示 Agent 信息，且仅在「全部项目」看板显示所属项目名；单击优先定位当前或「全部」列表卡片，其次降级到侧栏项目会话或打开来源对话/笔记。 |
| **一键审批与决策闭环** | **改造引入（真写 Markdown）** | 针对 `NEEDOK`/`TOREVIEW`/`❓`/`ERRORED`/`TODO` 提供**三选一描边操作栏**（需要改动 / 正向确认或恢复 / 关闭 + 右侧 `[↪]` 暂退）、**证据关口**防盲批、卡内 `❓` 快捷选项直写 `✍️ 答：`（走 `applyReply`）与 **4 秒可撤回 Toast**。 |
| **多视图字重与字号调焦** | **完整引入** | 按视图目标自动切换排版焦距：待决策把待拍板/`❓` 放到最大最重；进行中凸显实时动态；看板/列表对已完成与已读折叠主动降噪；侧栏项目页按阻塞/置顶、常规活跃、静默拉开字重与颜色层级。 |
| **跨 Agent 与跨项目视角** | **重点增强** | 索引新增 `ALL_PROJECTS_ID = "__all__"` 跨全部项目聚合快照；看板新增「全部项目」选项、跨 Agent 筛选胶囊、6 主视图 Tab（`待决策 \| 进行中 \| 待派发 \| 智能体 \| 看板 \| 全部`，`预估时间` 收归 `…` 菜单）、侧栏 ↔ 看板双向联动锁定（单项目看板打开时侧栏吸顶并仅展示该项目的会话集）、右键多选批量派发、来源跳转返回条与最新优先对话回放。 |
| **卡片富渲染、项目元信息与下钻扩展** | **原生合规增强** | 卡片与时间轴接入 `MarkdownRenderer`、Logseq 状态 SVG Icon 与分组状态菜单、右键设定预估耗时(`~30m`)/优先级/重要性/编辑标题、单卡下钻(Zoom In)与子任务添加、`Grill-me`/`Articulate` 委派入口，及复用 `.ad-modal`/`.ad-form`/`.ad-card` 视觉语言的 `ProjectMetaModal`。 |
| **视图密度观察面** | **场景自适应** | 独立看板左下角固定**黑白放大镜视图密度浮窗**（支持折叠为放大镜迷你角标、`1/2/3` 快捷键与单卡/多选局部作用域）；嵌入式看板（`mountProjectTaskBoard`）与窄屏自动降级为顶栏紧凑 3 档分段开关。 |
| **角色权限墙 / 模拟推进 / 内置聊天壳 / 假优缺点与预算** | **明确排除** | Agent Deck 为个人真实工作台，不引入 `owner/executor/observer` 权限隔离、不引入 `+1/-1` 模拟、不自建内置聊天输入框（续聊/改方向走 `openFollowUp`/`openConversation`）、不伪造未采集的预算或优缺点分析。 |

---

## 2. 模块架构与文件清单（严守 0 循环依赖 & 单文件 `<= 1250` 行）

```text
L3 纯领域模型（零 DOM / 零 Obsidian API）
  ├── src/project-attention-model.js   # 注意力高度/叠片/分段、优先级兼容映射、遇阻 diff、跨 Agent 聚合、6点分页
  ├── src/project-task-model.js        # 扩展 pendingQuestionId、行内优先级、todo4AI/@agent 写入格式
  └── src/project-task-index.js        # 扩展 __all__ 跨项目快照、addTodo 扩展、replyToTask 定位回写
L4 视图与共享组件（零 innerHTML / 走 ManagedTimers & ui-reactive）
  ├── src/project-attention-ruler.js   # 共享刻度尺、Pin Dock（上限 5）、Focus 步骤时间轴尺
  ├── src/project-board-cards.js       # 看板/大纲卡片、面包屑、三选一审批、证据关口、内联 ❓ 回复、6 点展开、技术详情
  ├── src/project-board-focus.js       # 黑白可拖拽海拔浮窗（含嵌入降级）、专注批阅双栏、4 秒撤回 Toast
  ├── src/project-task-board.js        # 吸顶 3 层、6 视图状态机、__all__ 聚合、顺序冻结、键盘流、单卡海拔作用域
  └── src/view.js · view-projects.js · view-cards.js  # 侧栏项目页刻度尺、Pin Dock、1 击循环优先级、阻塞直达、字阶分级
样式与动效（100% 过 lint-design.mjs）
  └── src/styles/{base/tokens.css, views/project-task-board.css, views/dashboard-cards.css, base/motion.css}
```

---

## 3. 数据契约与持久化设计

### 3.1 设置持久化（`settings.ui.projectBoard` v2）
保持现有 `ui.sidebarProjects`（`version: 1`，`priority: "A" | "B" | "C" | ""`）不变，新增：
```js
ui.projectBoard = {
  version: 2,
  tabOrder: ["decision", "progress", "publish", "agents", "board", "list"],
  altitude: 0,                  // 0=简洁(默认) / 1=详情 / 2=技术
  altitudeDock: { collapsed: false },
  pinnedTasks: [],              // 最多 5 条 task.key
  manualOrder: {},              // groupKey -> task.key[]
  readDigests: {},              // task.key -> "<recordsLen>:<sortTs>:<hasQ>:<kw>:<runtimeState>:<excerptLen>"
  timelineOrder: "asc",         // 专注批阅默认 旧↓新 ("asc")；信息流默认 新↓旧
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

### 3.4 跨项目索引与既有测试兼容边界
- `ProjectTaskIndex.snapshot("__all__")`：跨全部非私密项目汇总任务与外部会话，共享 `this.cache` 单次解析，为每条记录附带 `projectId`、`projectName`、`projectNotePath`、`projectCwd`、`projectPriority`。
- **兼容既有测试**：`ProjectTaskBoardView` 默认 `viewMode` 保持 `"board"`；当前打开笔记未匹配项目时停在 `""`（不扫描、`_columnsEl.hidden === true`）；保留 `_columns`、`_listGroups`、`_addTodoEl`、`_sourceFilterEl`、`_extToggleEl`、`_boardModeBtn`、`_listModeBtn` 及卡片 `_detailsBtn`（英文文案匹配 `View conclusions & records (N)`）等全部既有句柄。

---

## 4. 交互与排版规范矩阵

### 4.1 看板 6 主视图 + 跨 Agent 协同 + 侧栏联动
- **吸顶 3 层**：Row 1（左侧固定 `<`/`>` 历史 + 定宽项目选择器含「全部项目」→ 右侧幽灵按钮组「项目规则 / 项目笔记 / 梳理日志 / 小队拆解」+ 分割线 + 工具图标「刷新 / 溢出 `…`」含 `预估时间` / `重置看板列顺序」）→ Row 2（可拖序 6 主视图 Tab：`待决策 [N]` / `进行中 [N]` / `待派发 [N]` / `智能体` / `看板` / `全部`）→ 快速添加 TODO 栏［默认写入绑定项目笔记；未绑定项目笔记时弹窗选择「绑定已有项目笔记 / 新建项目笔记 / 添加到今日日记」］与来源筛选 + 跨 Agent 筛选胶囊 → Row 3（注意力刻度尺［在看板/全部视图下严格同步 `columnOrder` 空间分段］ + Pin Dock 最多 5 项 + 项目日志条）。看板与全部列表的 `todo` 列内不再重复渲染行内新增输入框；两处均可拖拽列标题自由调整柱子/分组顺序，持久化至 `settings.ui.projectBoard.columnOrder`。
- **单击折叠与右键多选**：单击卡片正文折叠/展开当前卡（保留选区划词保护）；多选收口至卡片右键菜单（`多选卡片 / 加入多选 / 取消多选此卡 / 清空选择`）、`⌘/Ctrl+单击` 及进入多选态后显现的复选框。
- **侧栏项目页吸顶与看板联动**：侧栏项目页顶部时间范围（`7/30/120 天`）与注意力刻度尺严格吸顶固定，仅下方列表滚动；只要项目任务看板可见，侧栏隐藏自身注意力刻度尺（单项目看板下仍同步锁定只显示该项目及其会话集合）。侧栏项目列表与看板「选择项目」下拉共用 `buildVisibleProjectRows`（`src/session-groups.js`），实时同步手动添加/置顶/优先级/排序、隐藏排除（含 macOS `/var` ↔ `/private/var` 别名）、时间窗与新活跃工作目录发现。
- **顺序冻结快照**：在 `list`（全部）与 `decision` 视图内，折叠/展开或后台刷新不改变当前排列，仅在切项目、切 Tab、手动刷新或执行状态变更时重排。
- **「项目规则」双向同步**：侧栏「编辑项目规则」与看板「项目规则」直读本地 `AGENTS.md`/`CLAUDE.md`（mtime 缓存，无 `AGENTS.md` 时不遮蔽 `CLAUDE.md`）；弹窗支持「结构化 / 原文」双栏（缺 Goals/Non-Goals 时默认直开原文，横幅自动回退首段摘要；仅改个人备注与参考资料不碰规则文件；写回前以内容哈希防外部改动覆盖）；参考资料由 `project-rules.js` 统一归一化，支持「库内参考笔记 / 库外本地文件（`refFiles`）/ 库内文件夹 / 本地文件夹」四类条目并留在插件本地。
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
- **专注批阅双栏**：左主任务大纲与审批 + 可拖宽分割条 + 右侧时间轴（默认 `旧 ↓ 新`、`⇅` 切序、`全部 / ❓ / 💬 / 按 Agent` 过滤、6 点展开），顶部刻度尺同步切为步骤时间轴。

---

## 5. 工程硬约束（避免返工）

1. **`lint-design.mjs`**：0 硬编码色值（色源全部进 `src/styles/base/tokens.css`，刻度尺叠片用 `color-mix()` 与 `var(--background-primary)`）；0 `backdrop-filter`；0 新增 `linear-gradient`（`dashboard-cards.css` 已达上限 3，海拔轨道改用纯 DOM 宽度填充条）；0 `!important`（降级统一写 `base/motion.css`）；0 硬编码字体。
2. **`eslint.config.mjs` & `lint-arch.mjs`**：0 `innerHTML`；0 裸 `setTimeout`（全部走 `ManagedTimers`）；L4 禁含原始文法标记；所有 `test/*.test.mjs` 登记到 `scripts/run-tests.mjs`；所有 `t()` 字面量同步 `en/view.js` 与 `zh-TW.js`；`main.js <= 3.8 MiB`、`styles.css <= 512 KiB`。
3. **无头 DOM 兼容**：`test/helpers/load-plugin.mjs` 使用 `createFakeElement`，所有 `getBoundingClientRect` / `scrollIntoView` / `clientWidth` / `window` / `document` 均做安全空防护。

---

## 6. 实时实施清单（每完成一阶段必须原地打勾并更新第 7 节）

- [x] **Phase 0**：完成本 Living Spec 落盘并在 `docs/README.md` 建立索引
- [x] **Phase 1**：`src/project-attention-model.js`、`project-task-model.js`、`project-task-index.js` + 单测通过
- [x] **Phase 2**：`src/project-attention-ruler.js` + 侧栏项目文件夹融合（`view.js`、`view-projects.js`、`view-cards.js`）+ CSS + 单测通过
- [x] **Phase 3**：`src/project-board-cards.js` + `project-task-board.js` 6 视图/审批/内联回复/4s 撤回/字阶 + CSS + 单测通过
- [x] **Phase 4**：`src/project-board-focus.js` 海拔浮窗与专注批阅 + `en`/`zh-TW` + 核心 Spec 精简同步 + 全量门禁 `npm run lint && npm test && npm run eval && npm run build && npm run check:deploy && git diff --check` 通过

---

## 7. 实时进度与变更记录（随实现同步刷新）

| 阶段 | 状态 | 实际改动文件与关键实现 | 验证结果 / 遗留备注 |
| --- | --- | --- | --- |
| **Phase 0** | 已完成 | 新建 `docs/specs/project-workbench-fusion-spec.zh-CN.md`，更新 `docs/README.md` | 待进入 Phase 1 |
| **Phase 1** | 已完成 | 新建 `src/project-attention-model.js`（L3 零 DOM：`normalizePriority`、`taskReadDigest`、`isTaskUnread`、`taskAttentionProfile`、`projectAttentionProfile`、`diffEscalations`、`groupRulerBars`、`collectAgentSummaries`、`partitionProgressItems`、`paginateSummaryList`、`normalizeProjectBoardSettings`）；扩展 `src/project-task-model.js`（`pendingQuestionId`、行内 `P0-P3`/`[#A-C]` 优先级、`formatProjectTodoLine` 支持 `todo4AI`/`@agent`）；扩展 `src/project-task-index.js`（`snapshot("__all__")` 跨全部非私密项目汇总、`replyToTask`、项目 `projectPriority` 注入） | `node --test test/project-attention-model.test.mjs test/project-task-model.test.mjs test/project-task-index.test.mjs`：**63/63 通过**；已登记 `scripts/run-tests.mjs` |
| **Phase 2** | 已完成 | 新建 `src/project-attention-ruler.js`（L4 零 `innerHTML`：`renderAttentionRuler` 含叠片/底边条/遇阻拔高/Dock 缩放/悬浮 Tip/同组拖拽/右键菜单、`renderPinDock` 上限 5、`renderStepRuler`）；改造 `src/view.js`（新增顶栏 `kanban` 打开 `__all__` 指挥台、`rulerWrap` 与 `pinDock` 槽）、`src/view-projects.js`（跨项目刻度尺与遇阻追踪）、`src/view-cards.js`（1 击循环优先级、`is-wait`/`is-error` 按钮直达 `decision` 视图、`is-attention`/`is-active`/`is-quiet` 与 `is-settled` 样式分级）；同步 `tokens.css` / `dashboard-cards.css` / `motion.css` | `project-attention-ruler.test.mjs`、`view-projects.test.mjs`、`dashboard-view.test.mjs`、`view-refresh.test.mjs` **6/6 通过**；ESLint 与 `runDesignLint()` **0 报错** |
| **Phase 3** | 已完成 | 新建 `src/project-board-cards.js`（990 行：Workbench 卡片、面包屑、三选一审批、证据关口、`❓` 内联回复与快捷芯片、6 点展开、技术详情列组及 `decision`/`progress`/`publish`/`agents` 舞台渲染）；重构 `src/project-task-board.js`（吸顶 3 层、可拖序 6 视图 Tab、跨项目 `__all__` 切换、顺序冻结、`[✓✓]` 刷新生效已读、4 秒撤回 Toast 与全量工作台动作路由）；完善 `project-attention-model.js`（`DONE`/`CANCELLED` 优先稳态判定）；更新 `src/styles/views/project-task-board.css`（共享 `.ad-ruler`/`.ad-pin-dock`/`.ad-step-ruler` 及多视图排版样式） | `node --test test/project-attention-model.test.mjs test/project-task-board.test.mjs`：**17/17 通过**；ESLint 与 `runDesignLint()` **0 报错** |
| **Phase 4** | 已完成 | 新建 `src/project-board-focus.js`（840 行：黑白可拖拽折叠海拔浮窗 + 嵌入/窄屏紧凑分段降级、`renderFocusReview` 可调宽双栏与步骤时间轴、`buildTimelineSteps`、`showUndoToast`、`buildBoardTabBar`、`openBoardOverflowMenu`、`bindBoardKeyboard` 及 `renderBoardRulerSection`/`buildBoardCardHandlers`）；接入 `src/project-task-board.js`（1163 行，`1/2/3`·`↑/↓`·`Enter`·`Esc` 键盘流与单卡局部海拔）并补齐 `project-task-board.css` 字体调焦矩阵与分栏/浮窗样式；同步 84 条 `en/view.js` 与 85 条 `zh-TW.js` 词条及 3 份核心 Spec | 全量门禁通过：`npm run lint` **0 报错**（309 文件 / 0 循环）、`npm test` **156 suites 全通过**、`npm run eval` 通过、`npm run check:deploy` (`main.js=3663.0KB`, `styles.css=250.5KB`)、`git diff --check` 通过 |
