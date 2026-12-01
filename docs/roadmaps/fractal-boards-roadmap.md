# 后续迭代方向：WorkFlowy 分形看板与大纲多 Agent 编排

> 状态：演进路线图｜一期已落地模块：`src/fractal-board.js`、`src/memory-board.js`、`src/workbench-note.js`、`src/workbench-waves.js`

状态：**阶段 A / B / C 已随 `1.10.0` / `1.10.1` 合入 `main` 并发布；阶段 D 已随 `1.10.5` / `1.10.6` / `1.10.7` 发布；`1.13.27` / `1.13.28` 补齐分批编排徽标、失败项保护/跳过与换角重派、直接交付指令、反问等待解锁、只读看板净化与可收起管家完成横幅**｜Linear：见项目 `P-MAT-42`

> 本文件记录借鉴 WorkFlowy Fractal Boards（分形看板）思想的设计脉络、已落地阶段及不可破坏的架构红线。

---

## 1. 为什么要做（核心意义）

Agent Deck 当前已具备单母块多视图（`outline` / `table` / `cards` / `timeline`）与可扩展 `Harness` / `AgentRegistry` 基础，但在用户继续沿着 **Harness / 大纲编辑 / 双链 / 拓展 Agent** 深化工作流时，纯线性列表会遇到四个痛点：

1. **多 Agent 并行拆解的可读性瓶颈**：当一个复杂任务拆出 3–4 个子任务并分别委派给 Claude Code、Codex、OpenCode、DeepSeek Harness 时，线性大纲下交错出现的 `❓` / `💬` / `📋` / `⏱` 会迅速拉长篇幅，难以在同一个视野里看清“每个子任务的负责人、阶段卡点、最新结论”。
2. **大纲与看板割裂问题**：传统看板往往脱离日常笔记存在，需要二次建库或手动同步状态；而 WorkFlowy 的核心启发是**“大纲即看板，任意母节点都可以原地切换为二维看板”**（子项作为列、孙项作为卡片，或同层子项按状态分列），不破坏原本的标准 Markdown 树。
3. **Zoom（局部聚焦）天然对应 Harness 的 Context Scope**：在分形结构里“聚焦进某个母节点”，既能消除屏幕上的兄弟分支噪音，也自然定义了发给 Agent 的上下文边界（当前母项链 + 直接子项 + `[[双链]]` 引用）。
4. **Mirror（单源投影）替代复制粘贴**：在跨日记/跨项目页追踪同一任务时，纯文本复制会导致 Token 统计重复与 Dreaming 重复抽取；借由“单主源 + 引用镜像”可兼顾多处可见与数据唯一性。

---

## 2. 怎么实现（架构路线与阶段规划）

基于当前已经重构完成的分层底座（[`ai-records.js`](../../src/ai-records.js)、[`record-display.js`](../../src/record-display.js)、[`harness.js`](../../src/harness.js)、[`agent-registry.js`](../../src/agent-registry.js)），按低耦合渐进方式分三阶段推进：

### 阶段 A：父块原地分形看板视图（CM6 编辑态投影）
- **交互入口**：复用顶层 AI 记录与任务父块的 `ViewToggleWidget` + `aiRecordViews`（含 `stableKey` 跨行/跨 `DONE` 持久化），在 `大纲 / 表格 / 卡片 / 时间线` 基础上拓展 `看板（board）` 模式。
- **投影规则**：
  - 以“选定父块的子任务/阶段分组”作为看板列（例如 `TODO` / `DOING` / `NEEDOK` / `DONE`，或按子标题分组）；
  - 每张看板卡展示子块标题、绑定 Agent 徽章、进度胶囊或最新一条 `💬` 结论、耗时与快捷操作入口；
  - 拖拽卡片跨列时，不造私有语法，直接通过 `note-updates.js` + `journal.js` 原子更新对应子行的标准状态关键词（如 `TODO` → `DOING`）。

### 阶段 B：大纲 Zoom + Harness 多 Agent 协同编排
- **上下文作用域解析**：扩展 `src/harness.js` 的 `ContextResolver` 注册点（`registerContextResolver`），在用户“聚焦父块（Zoom）”时仅加载该父块及其母项链 + 显式 `[[双链]]` 摘要作为上下文，屏蔽无关同级块。双链解析支持 `#^blockId` 定点块子树、`#标题` 章节、`![[...]]` 镜像嵌入与别名显示；同一目标去重、最多注入 3 处摘录，定点块或章节不存在时跳过而不是注入整篇开头；自定义解析器补入的 `refs` 也会在解析摘要前合并。
- **同盘多 Agent 派发与结果收口**：借助 `src/agent-registry.js` 的能力声明，支持在看板内对不同子卡分别指定不同 Agent（例如后端给 Codex、前端/文档给 Claude Code、批量辅助给 OpenCode/DSH），各子块独立写入 `🔗` 与 `💬`，母块汇总整体进展。

### 阶段 C：双链镜像（Mirror）与统计严格隔离
- **只读引用投影**：探索对 `![[笔记#^blockId]]` / `[[笔记#^blockId]]` 关联任务卡的轻量预览展示，写入与状态切换始终路由回唯一主源（`job.path` / `stableKey`）。
- **统计与记忆硬隔离**：`readers.js`、`analytics.js`、`dream.js` 与 `autolog.js` 保持只采信主源条目，明确排除引用镜像，避免 Dashboard Token 用量与 Dreaming 记忆重复计数。

### 阶段 D：列高收敛、拖拽排序与块级操作（`1.10.5` / `1.10.6` / `1.10.7` 已发布）
- **列高收敛**：按渲染后的卡片高度动态封顶——常规卡片一列露出约 3 张；若该列前 4 张都能放进同一高度预算则露出 4 张。超出部分只在列内滚动，看板本体高度不随卡片数量无限增长；列标题与看板头部保持可见。
- **拖拽排序**：卡片上半区/下半区分别插入目标卡前后，拖到列空白处排到列尾；跨列/跨组仍沿用 `moveTaskBoardCardSubtree` 原子改写标准 Markdown，列尾插入允许 `beforeLine === lines.length`。
- **显示层置顶**：`settings.taskBoardPins` 保存 `block:` / `mirror:` / `title:` 标识；置顶只影响投影顺序，不改 Markdown、不注入私有语法，取消后恢复文档顺序。无块号的卡按标题记忆，改标题会失去置顶。
- **批量多选与右键菜单**：卡片复选框 + 列头全选，操作栏批量改状态、置顶/取消置顶、删除整卡子树；状态复用 `applyBatchStatusChoice`（保留 AI 条目人工锁定），删除二次确认并支持编辑器撤销，镜像卡只参与置顶，其余操作提示回源笔记。卡片右下角操作按钮移除，单卡「正文 / 停止 / 派发」与多选后的批量动作收进右键菜单（删除为二次确认子菜单），顶部「派发 TODO」与批量栏保留。
- **Markdown 卡面**：卡片标题新增 `titleMarkdown`，保留加粗、行内代码、双链/外链等行内 Markdown 供 `MarkdownRenderer` 渲染；`title` 仍保留纯文本版本给 pin 标识、兄弟分工上下文与看板标题使用。标题空白点击仍回大纲定位，链接点击按 Obsidian 默认行为打开目标。
- **验证**：单元测试覆盖 pin 标识/排序、子树删除、列尾移动、子组列与 `titleMarkdown` 保留；macOS 在 `马自立` 临时笔记实测列高 3/4 张、列内滚动、单卡/批量置顶、批量状态与删除、列内前后插入与跨列拖拽、多选右键菜单与 Markdown 双链；`1.10.6` 额外验证子组下钻/计数、重复标题选择与长备注渲染；Windows 未实测。

---

## 3. 架构红线（不可破坏的不变式）

1. **Markdown 为唯一正本**：看板列结构、卡片状态尽量从标准任务关键词与缩进树衍生；视图偏好、折叠状态保留在 `data.json` 稀疏映射（`aiRecordViews`）中，**禁止向用户正文注入专有看板语法**。
2. **阅读视图与源码可移植性**：分形看板与交互卡片仅增强 CM6 编辑视图，阅读视图与导出（`task-export.js`）始终呈现干净标准的大纲 Markdown。
3. **测试与兼容性边界**：后续每个阶段均需延续 `npm test`（含 `architecture-refactor.test.mjs` 零循环检查与 `record-views.test.mjs` 持久化回归）；macOS / Windows 双平台单独注明实测范围。
