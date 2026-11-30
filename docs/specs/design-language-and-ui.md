# 设计语言与 UI 规范

> 基线：**v1.13.52**（2026-11-30）｜ 管辖模块：`src/styles/`、`src/settings*.js`、`src/view.js`、`src/editor.js`、`src/dashboard*.js`、`src/memory-board.js`、`src/memory-graph-view.js`、`src/dialog.js`、`src/host-bridge.js`

## 1. 样式分层架构（`src/styles/` → `styles.css`）
唯一正本在 `src/styles/`，由 `esbuild` 从 `src/styles/index.css` 打包生成根目录 `styles.css`（`npm run build`）；禁止直接修改 `styles.css`。导入严格遵循三层级联：

| 层级 | 模块（按导入顺序） | 边界与职责 |
| --- | --- | --- |
| **基础层** | `base/tokens.css` → `base/atoms.css` → `base/controls.css` | 作用域 `--ad-*` 变量与左对齐/焦点环；原子控件（重置 `appearance`/`border`/`box-shadow`）与 3×3 点阵；复合选择器（`.ad-targetpick` / `.ad-effort` / `.ad-modelpick` / `.ad-models-card`，跨上下文尺寸通过 `--ad-effort-*` 等局部 CSS 变量调节） |
| **视图层** | `views/dashboard.css` → `views/dashboard-cards.css` → `views/editor.css` → `views/keyword.css` → `views/record-views.css` → `views/settings.css` → `views/settings-dream.css` → `views/modals.css` → `views/review.css` → `views/memory-board.css` → `views/memory-graph.css` | 侧栏骨架与 7 日图（`.ad-dash` 预留 `--ad-slack` 防叠放收起跳动）；会话卡/扑克牌叠放/Agent 卡片（`:where(.theme-light)` 降权微阴影）；编辑器行内 pill/进度/拖放/飞行残影；记录折叠与四视图投影（收敛在 `.ad-record-table-wrap`）；设置页与 Dreaming 召回测试；弹窗与时间线；回顾面板；记忆看板；独立记忆知识图谱视图（`.ad-mem-graph` 双视觉风格：编辑室纸墨风 vs 深邃午夜星图风、类型语义分岛、度数分层宝石概念节点、屏幕空间 AABB 防重叠胶囊标签 LOD 与右下角缩放浮窗） |
| **动效层** | `base/motion.css`（置于末尾） | `@keyframes` 定义、失焦暂停呼吸（`body:not(.is-focused)`）与 `prefers-reduced-motion: reduce` 降级 |

- **作用域收敛**：各视图以原生 CSS 嵌套收敛在自身宿主根类下，避免顶层平铺泄漏；`.ad-view`、`.ad-settings`、`.ad-review` 通过 `container-type: inline-size` / `container` 做窄屏断点。

修复样式时，优先改负责该组件的原有规则。单视图的修复放在对应的 `views/*.css`，并用视图根类限定作用域。共享控件的通用修复放在 `base/`，单视图需要调整尺寸或颜色时优先复用已有的 `--ad-*` 变量。

`index.css` 只包含 `@import` 和注释，由 `npm run lint:arch` 校验。记忆看板和 Dreaming 设置分别使用 `views/memory-board.css` 和 `views/settings-dream.css`。派发记忆预览、记忆审阅、新建和导入弹窗使用 `views/modals.css`。迁移样式时，核对导入顺序和改动前后的计算样式。

## 2. CSS Token（`src/styles/base/tokens.css`）
作用域限定在 `.ad-view`、`.ad-settings`、`.ad-modal`、`.ad-review`、`.ad-mem-graph`（`.ad-settings` 局部覆写 `--ad-radius: 10px`、`--ad-accent: var(--interactive-accent)`）：
- **表面与文字**：`--ad-surface` / `--ad-surface-2` / `--ad-ink` / `--ad-muted` / `--ad-faint` / `--ad-line`（映射 Obsidian `--background-*`、`--text-*`、`--background-modifier-*`）。
- **语义与识别色**：`--ad-accent: #746d94`、`--ad-good: #6f8f7c`、`--ad-warn: #a9845f`、`--ad-bad: #a86f6d`、`--ad-star: #b39a6a`；Agent 识别色由 JS 动态写入 `--ad-agent` / `--ad-agent-soft`。
- **圆角、阴影与数字**：`--ad-radius: 14px`、`--ad-radius-sm: 10px`、`--ad-shadow: 0 10px 30px rgba(55, 48, 42, .08)`、`--ad-figure: "SF Mono", "JetBrains Mono", ui-monospace, monospace`。
- **控件与浮层 Token**：`base/tokens.css` 提供 `--ad-ctrl-*`、`--ad-input-wide-w`、`--ad-input-num-w`、`--ad-btn-*`、`--ad-seg-on-shadow`、`--ad-btn-hover-y`，设置页（`.ad-settings`）通过覆写变量而非重复样式补丁切换桌面尺寸与扁平态；`base/atoms.css` 统一收纳按钮/输入框/开关基础重置与 `<details>/<summary>` 折叠三角（`ad-modelgroup__head`、`ad-subdetails__head`、`.ad-delegate-agent > summary`）；弹窗通过 `--ad-modal-w` 控制宽度（`.ad-cardmanager` 覆盖为 `100%`）。
- **容器外 DOM**：`views/editor.css`、`views/record-views.css` 及挂在 `body` 的 `.ad-fly-layer` 直接挂载于 Obsidian DOM，不在上述容器内，须使用 Obsidian 原生变量或显式 fallback。

## 3. 布局与交互约束
- **文字默认左对齐**：正文、标题、表单控件、选项卡片与设置按钮默认 `text-align: left`；仅右侧统计列、空状态占位与微图标胶囊例外。`:is(.ad-settings, .ad-review) ... :focus-visible` 共用统一键盘焦点环。
- **Agents 密度与侧栏分组**：`1–3` 个可见 Agent 显示详细横条，`4+` 个自动切换紧凑卡片；拖拽笔记无序/有序列表条目至侧栏时，支持委派的 Agent 卡片显示悬停高亮与动作徽标（`委派给` / `交给` / `在终端里开`），不支持委派的卡片（`.is-no-drop`，含 `trackingOnly` 项）在 `body.ad-dragging-item` 期间统一灰显降暗（`filter: grayscale(1)`、降透明、`cursor: not-allowed`）并在拖入时显示 `.is-drop-blocked` 中性提示徽标「暂不支持委派」且拒绝落放；「现在」支持「按项目 / 按状态 / 列表」三视图（只保留活跃运行、异常/限额/授权、排队及 30 分钟内非子代理等待；按状态分「等你 / 待认领 / 在跑 / 异常」四档，未认领的活跃委派单列，空档不出卡片），「最近的会话」支持「按 Agent / 按项目」与 `7 / 30 / 120 天` 切换及单页最多 30 张上限（展开收起保持视口锚定）。
- **记录折叠、视图切换与进度**：AI 记录默认只露出最新结论（或设置档位），手动开合持久化；最顶层 AI 记录母块行尾以视图切换入口（支持「大纲／表格／卡片／时间线」，按块持久化在 `aiRecordViews`）替代委派小箭头，委派与任务操作保留在视图菜单、状态 pill、命令面板与子回复行。视图菜单内的「导出」子菜单支持按当前视图输出 PDF/HTML，以及无损导出 Markdown / JSON / CSV 与剪贴板复用（Markdown / Markdown 表格 / 纯文本 / JSON）。表格／卡片／时间线视图仅作用于 CM6 编辑视图（阅读视图保留大纲），按母块下一级记录归组、深层非任务子块行内展开，字段缺失留空不估算，点击条目切回大纲并定位原块编辑。后台执行只显示一条母块下方的进度行与实时耗时，不再显示行尾 pill；螺旋日程能表示同一会话时让出进度显示。回答结束后移除 Agent Deck 补充的后台状态行；取消、重试和授权入口保留在进度行或任务菜单。**禁止把步骤数估算为完成百分比**。
- **任务关键词的视觉层**：`views/keyword.css` 与 `src/keyword-style.js` 把 Logseq Style Tasks（TODOseq，同一位作者的另一支插件）的关键词配色、`tsq-ico` 图标、动画以及完成/归档态文字整套接了过来，沿用它的类名（`todoseq-keyword-formatted` / `todoseq-completed-*`）与 `--tsq-*` 变量，因此两边看起来一致；TODOseq 的「格式化任务关键词」或「关键词图标」开着时本插件对应那一层让位（`todoSeqFormatsKeywords()` / `todoSeqRendersIcons()`），两个都关掉才整套接管，新装默认由 Agent Deck 渲染，并在「记录 → 日记与归档 → 关键词配色与图标」提供唯一开关。块首关键词同时识别全大写与全小写（如 `todo` / `doing` / `done`，忽略首字母大写普通英文正文）：编辑器与阅读视图保留原文大小写展示，并在 DOM 属性（`data-task-keyword` / `data-kw`）归一化为大写以复用配色与图标规则。AI 自动记录（整行带 `🤖`）不是待办：完成态不给关键词与正文加删除线，这条在渲染时决定而不是 CSS 覆盖。
- **AI 记录图标微排版与去重可见性**：每轮结论前（`第N轮：` / 历史 `💬 第N轮：`）渲染的圆圈徽标 `.ad-round-badge` 采用 `16×16`、`inline-flex`、`flex-shrink: 0`、`vertical-align: middle; position: relative; top: -0.15em;`、`cursor: default` 与悬停边框增强，内层数字 `.ad-round-badge__num` 使用 `text-box-trim: trim-both; text-box-edge: cap alphabetic;` 实现光学居中，并附带本地化 `title` / `aria-label`（`t("第 {n} 轮", { n })`）；任务行小图标 `.ad-agent-mark` 为 `16×16`、`top: -0.09em`。设置页「记录」卡片统计过滤已被 `delegatedOwnerOf` 归并的底层会话，且启用的 T3 Code / Cindy / Orca 卡片底部展示 `.ad-hint` 去重说明与实时计数。
- **更多设置**：功能较多的区域保留模型、权限、常用开关和主要操作；CLI 路径、额外参数、扫描频率、超时、批量阈值、模板细节、显示数量及维护操作放进默认折叠的“更多设置”（如「实验功能 → 外部 Agent 接入」的 `mcp-manual` 折叠子区收纳手动 JSON / CLI 复制按钮）。每项设置保留唯一入口，折叠不改变配置值。
- **设置页统一组件与视觉层约束**：所有表单项与状态跳转行（如「外部 Agent 接入」里的「隐私与目录隔离」「本地全文索引」）统一使用 `this.row(...)` 落入 `.ad-row` 两列栅格，禁止另起散装 flex 行；`.ad-settings .ad-btn` 显式覆写边框与 `var(--background-primary)`（配合 `--ad-btn--soft` / `--ad-btn--ghost` / `--ad-btn--cta` / `--ad-btn--compact` 紧凑 `30px` 按钮）以免被 Obsidian `button:not(.clickable-icon)` 染灰；多行输入区遵循 `.ad-field` → `.ad-field__label` → `.ad-field__desc`（`-2px 0 8px`）→ `.ad-textarea` 层级；`.ad-mcp-*` 规则严格收敛在 `.ad-settings` 内，使用 `--ad-good` / `--ad-warn` / `--ad-bad` `color-mix` 胶囊徽章及单边框 `.ad-mcp-clients__list`（等宽 `var(--ad-figure)` 路径）。
- **设置页结构与模块映射**：固定 **委派（`src/settings-delegate.js`）、记录（`src/settings-record.js`）、Dreaming（`src/settings-dream.js`）、实验功能（`src/settings-experimental.js`）、关于（`src/settings-about.js`）** 五页（总控与顶部吸顶 `.ad-set-toc` 在 `src/settings.js`，弹窗与排序辅助在 `src/settings-modals.js` / `src/settings-agents.js`），每项设置只保留唯一编辑入口；关闭 `AI 协作回顾` 时隐藏入口并关闭已打开页，保留统计与用户更正。其中「委派」页收敛为 4 张卡片：**默认委派到**（浅高亮环选中态、`.ad-card__head--bar` 顶栏收纳「重新检测 Harness」）、**Agent 配置**（统一 `.ad-models-card` + `.ad-delegate-list` 手风琴按上方拖动顺序联动排列，顶部提供跨 Agent 模型搜索与能力筛选，12 家有模型目录的 Agent 展开后包含默认模型/强度/权限配置与默认折叠的 `可用模型` 子抽屉，支持就地开关/置顶/排序/刷新/添加模型，无模型目录的 `T3 Code` 收纳 `完成后自动在桌面版打开` 与 `t3` CLI 路径，`工作目录` 统一收入「更多设置」，底部附默认折叠的「仅客户端交接 / 追踪」抽屉（`details.ad-delegate-passive[data-section="passive-agents"]`，展示数量计数）与 `.ad-custom-acp` 列表）、**路由与发送规则**（核心开关外露，`.ad-proj-list` 与提示词细节折叠收纳，建议项目标签 `.ad-proj-chip` 须用 `display: inline-block; max-width: min(360px, 100%); overflow: hidden; text-overflow: ellipsis; white-space: nowrap;` 以避开 Chromium `<button>` flex 省略号截断失效）与 **多任务与终端**（管家汇总 + 主力终端）；「记录 → 日记与归档 → 记哪几个 Agent」改为默认折叠抽屉（`details[data-section="auto-log-agents"]`，展示实时 `已启用 N / total` 计数与阻止冒泡的 `全部关闭 / 全部开启`），「记录 → 展示与维护」收纳 `AI 协作回顾` 开关；「Dreaming」收纳记忆库工作区、Dreaming 核心配置与共享记忆（`MemoryBoardView` 对 `status: proposed` 条目显示琥珀色 `.ad-memory-board__proposed`「AI提炼·未确认」徽标）；「实验功能」收纳 `外部 Agent 接入（MCP / CLI）`（9 家外部客户端一键配置、本地 FTS5 索引状态（未建库时展示 `SQLite FTS5（待建库）`）与握手测试）；「关于」及更新弹窗里的桌面专属入口（如社区插件页按钮）统一经 `src/host-bridge.js` `isDesktopHost(app)` 判断让位。

- 「主力终端」按当前平台显示已接入的选项，Windows 上将 tmux 标为「通过 WSL」。跨平台带来的旧选项在当前平台不可用时，界面显示「系统终端」，原偏好保留在配置里。
- 记忆图谱的来源节点和记忆详情都通过 Obsidian 元数据解析已有笔记，保留块或标题锚点。来源笔记缺失时提示找不到笔记，避免生成空白来源文件。

## 4. 验收矩阵
- 语言：`zh` / `zh-TW` / `en`（含 `Agent Deck/locales/*.json` 自定义语言包回退） ｜ 主题：Light + Dark ｜ 宽度：`360px` / `480–600px` / `675–858px+`（无页面级横向溢出）｜ 构建：`npm run build` 同步产出 `styles.css`。
