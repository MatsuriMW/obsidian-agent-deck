# 设计语言与 UI 规范

> 基线：**v1.28.0**（2026-12-27）｜ 管辖模块：`src/styles/`、`src/ui/`（共享原语与 13 界面子目录）、`src/core/ui-reactive.js`、`src/host/host-bridge.js`

## 1. 样式分层架构（`src/styles/` → `styles.css`）

唯一正本在 `src/styles/`，由 `esbuild` 从 `src/styles/index.css`（仅允许 `@import` 与注释）打包生成根目录 `styles.css`；禁止直改 `styles.css`。修复归属：通用控件放 `base/`，单视图修复放对应 `views/*.css` 并以宿主根类限定作用域，动效放末尾 `base/motion.css`。

| 层级 | 导入顺序 | 边界与职责 |
| --- | --- | --- |
| **基础层** | `base/tokens.css` → `base/buttons.css` → `base/forms.css` → `base/pills.css` → `base/surfaces.css` → `base/icons.css` → `base/controls.css` → `base/inline-note.css` → `base/attention-ruler.css` → `base/modals-shell.css` | `--ad-*` 与笔记内联 `--ad-inline-*` 变量、element-qualified 按钮与表单控件（`.ad-select--xs` / `.ad-seg`）、胶囊色板三元组（`--ad-pill-*`）、卡片/工具栏容器、图标尺寸、模型选择器、笔记内联微件、共享注意力刻度尺及通用弹窗外框骨架 |
| **视图层** | `views/sidebar.css` → `views/sidebar-cards.css` → `views/editor.css` → `views/keyword.css` → `views/record-views.css` → `views/fractal-board.css` → `views/project-task-board.css` → `views/project-board-cards.css` → `views/project-board-focus.css` → `views/settings.css`、`views/settings-agents.css`、`views/settings-tabs.css` → `views/modals.css` → `views/conversation.css` → `views/workbench.css` → `views/reply-inbox.css` → `views/review.css` → `views/memory-board.css` → `views/memory-graph.css` | 侧栏与卡片、编辑器 pill/拖放、TODOseq 关键词、AI 记录四视图（`.ad-record-table-wrap`）、分形看板、跨笔记项目任务看板（`.ad-project-task-board`）、5 页设置（`.ad-settings`）、通用核心弹窗、只读对话与权限弹窗、工作台、回复信箱、回顾、记忆看板与审阅导入弹窗及双主题知识图谱（`.ad-mem-graph`）；受 `CSS_VIEW_SURFACES` 门禁约束，禁止跨表面借用私有类 |
| **动效层** | `base/motion.css` | `@keyframes`、失焦暂停呼吸（`body:not(.is-focused)`）与 `prefers-reduced-motion: reduce` 降级 |

- **UI 子层与样式 1:1 边界**：`src/ui/` 6 共享原语（`icons.js`、`ui-primitives.js`、`project-attention-ruler.js`、`ruler-header-controls.js`、`ruler-time-axis-view.js`、`project-folder-picker.js`）为 `ui-shared`，禁反引 13 界面子目录；`index.css` 与 `base/`（10 共享 + `motion.css`）/`views/`（19 单表面）1:1 双射，`base/pills.css`/`inline-note.css` 顶层仅 Token 块不放行视图根类，`.ad-journal-sort__*` 收口 `base/controls.css`，`views/modals.css` 仅留通用弹窗。
- **门禁与形式化证明**：[`lint-arch.mjs`](../../scripts/lint-arch.mjs)、[`lint-design.mjs`](../../scripts/lint-design.mjs) 与 [`.swiftlint.yml`](../../.swiftlint.yml) 校验表面归属、嵌套 `color-mix()` 发光、Color 4、`.ad-settings` 词边界与 JS `el["style"]`/拼接绕过；豁免须写 `-- <reason>`（详见 [`lint-formal-proofs.md`](lint-formal-proofs.md) 与 [`lint-properties-and-proofs.test.mjs`](../../test/lint-properties-and-proofs.test.mjs)）。

## 2. CSS Token（`src/styles/base/tokens.css`）

- 作用域限定在 `.ad-view`、`.ad-settings`、`.ad-modal`、`.ad-review`、`.ad-mem-graph`（`.ad-settings` 局部覆写 `--ad-radius: 10px`；`--ad-accent` 统一使用基于 `--interactive-accent` 与 `--text-muted` 柔化混色后的品牌强调色，Settings 激活态与 `.ad-about-update` 禁止直用未混色的 `var(--interactive-accent)`）。
- 表面/文字映射 Obsidian `--background-*`/`--text-*`（`--ad-surface`/`--ad-ink`/`--ad-muted`/`--ad-faint`/`--ad-line`）；语义色 `--ad-accent` / `--ad-good` / `--ad-warn` / `--ad-bad` / `--ad-star` 及时间轴/搜索投影令牌 `--ad-ruler-{btw,memory,hit}`；数字字体 `--ad-figure`；控件/胶囊走 `--ad-ctrl-*`、`--ad-pill-*`。
- 容器外 DOM（`views/editor.css`、`views/record-views.css`、`body` 下的 `.ad-fly-layer`）须使用 Obsidian 原生变量或显式 fallback。

## 3. 布局与交互约束

- 回复信箱和回复弹窗的「回答并继续」优先使用原提问会话。原会话不可用或无法唯一判断时保留当前草稿，显示会话候选且不预选。用户选定后再次提交才写入并发送。「先记下回答」只写笔记。核对时读取失败保留待答项。
- 本地项目绑定笔记时复用确认弹窗，显示项目和笔记路径，自动注入默认勾选，可取消勾选只绑定。已有项目用「更多项目操作 → 项目笔记软链接…」开启或关闭，取消不写盘。远程项目不提供此操作。
- **默认左对齐**：正文、标题、表单控件、选项卡片与设置按钮默认 `text-align: left`（仅统计列、空占位与微图标胶囊例外）；共用统一键盘 `:focus-visible` 焦点环。
- **键值 DOM 增量协调（`src/core/ui-reactive.js`）**：`src/ui/review/review-view.js` 与 `src/ui/workbench/workbench-modal.js` 走 `keyedDom` / `ui-reactive` 增量复用与属性补丁，禁止 `root.empty()` 全量重建破坏拖拽、滚动位置与 IME 组字。
- **侧栏密度与「现在」分组**：
  - `1–3` 个可见 Agent 显横条，`4+` 个切紧凑卡片；拖拽时不支持委派的卡片（`.is-no-drop`，含 `trackingOnly`）在 `body.ad-dragging-item` 期间灰显并阻断落放（`.is-drop-blocked`）。
  - 侧栏按项目分组时与看板、日记共用登记名。新装激活态由 `src/core/onboarding-model.js` 与 `src/ui/sidebar/onboarding-card.js` 驱动（`with-history` / `ready-to-try` / `web-handoff` 三分流，吸收 7 天载入提示并附源码模式一键切换实时预览；桌面宿主 `isDesktopHost(app)` 与老用户升级态不弹出；断档回归显示「上次停在」，激活结束后最多展示一条渐进提示）。
  - 「现在」支持「项目 / 状态 / 列表」（`.ad-seg--sm`），仅纳活跃、异常/限额/授权、排队及 30 分钟内非子代理等待；「最近的会话」用两行紧凑工具栏（`7/30/120 天` + 分组/状态/Agent 筛选，单页 ≤30 张）。侧栏顶栏切「总览 | 项目」（`ui.sidebarMode`），页头 `kanban` 打开全部项目指挥台；「项目」页顶部（`7/30/120 天` + 刻度尺）吸顶固定，看板可见（含列序/时间轴任一模式）时侧栏自动隐藏自身刻度尺并在单项目看板下锁定展示该项目，关闭后恢复。置顶优先，再按 A/B/C（兼容 P0–P3）和最近活动排序，同组可拖动与恢复默认。
  - 日记编辑与阅读视图顶部（`src/ui/editor/journal-sort-controls.js`）支持排序（`status`/`newest`/`oldest`）、**按项目分组**与当天未添加本地项目提示（排除已登记子目录/关联/隐藏/远端/子执行）；侧栏添加弹窗可二次确认解绑，目标改名/换路径/隐藏时暂停关联不改正文；今日日记跨天 `- 📎 续聊` 复用无框 Agent 徽标、悬停底线与静音元信息，仅活跃/等待会话挂进度胶囊（`.ad-prog[data-continuation="1"]`，点击开会话并屏蔽右键冒泡）。
- **记录折叠、四视图与进度**：
  - 顶层 AI 记录默认以表格展示（`aiRecordDefaultView: "table"`，单行展示时走无表头上下紧凑 B2 排版，≥2 行显示浅色 `# / 提问 / 结论` 表头，提问与母任务标题重复时自动折叠提问列；可在设置切换「表格／大纲／卡片／时间线」，单条行尾支持覆盖写入 `aiRecordViews`，仅作用于编辑与阅读视图、不改写 Markdown 原文）；视图「导出」菜单支持 PDF/HTML/Markdown/JSON/CSV 与剪贴板。待答 `❓` 行尾显「回复」，已绑定可续聊的 `waiting`/`done` 胶囊与光标所在已完成后台任务行尾显「继续追问」，分形看板已完成管家波次（`nextTaskCount > 0`）提供「派发第 N 轮」主按钮。
  - 后台执行只在母块下方显一条进度行（螺旋日程能表示同一会话时让出），完成后移除；**禁止把步骤数估算为完成百分比**。
- **关键词视觉层与让位**：Agent Deck 渲染的任务状态词在源码模式、实时预览和阅读模式均保留粗体；编辑器的同一行即使被隐藏注释或块号分隔，也只添加一次状态词样式。TODOseq 开启对应层时本插件自动让位（`todoSeqFormatsKeywords()` / `todoSeqRendersIcons()`）；`🤖` 记录完成态不加删除线。
- **微排版与去重计数**：`.ad-round-badge`（`16×16`、`top: -0.15em`）与 `.ad-agent-mark`（`16×16`、`top: -0.09em`）对齐基线，数字用 `text-box-trim: trim-both; text-box-edge: cap alphabetic;` 光学居中；启用 T3 Code / Cindy / Orca 时过滤已被 `delegatedOwnerOf` 归并的统计并在卡底显示 `.ad-hint` 去重计数。
- **设置页统一组件与 5 页唯一入口**：
  - 所有表单与状态跳转行统一走 `this.row(...)`（`.ad-row`），目录跳转/拖拽手柄/委派手风琴收口在 `src/ui/settings/navigation.js`，可折叠卡片与多客户端清单统一走 `src/ui/settings/controls.js` 的 `createSettingsCard({ collapsible })` 与 `createSubDetails(..., opts)`（低频长列表默认折叠，避免一次展开数十项客户端）；`.ad-settings .ad-btn` 显式声明底色防 Obsidian 按钮规则染灰；默认稳定参数直接内化为默认行为，低频微调收折于「更多设置」并按需显隐（折叠不改配置值）；每项设置仅保留唯一编辑入口。
  - **记录（`src/ui/settings/record.js` · `record-agents.js`）**：位于第 1 顺位（默认打开页签）；`enabled-agents`、`disabled-agents`、`custom-tracking`、`remote-hosts`（含远端天数）与 `auto-log-agents` 默认折叠（扫描发现候选时 `custom-tracking` 自动展开），「展示与维护」（含 `lineProgressTokenIcons` 控制进度条右侧数据库图标显隐，默认关闭；螺旋日程兼容开关仅在检测到螺旋日程时显示）。
  - **委派（`src/ui/settings/delegate.js`）**：位于第 2 顺位；4 张卡片——「默认委派到」（可折叠，默认展开；目标可选态只看能力表与本机 CLI，只能复制交接的目标带 `.ad-target__reason` 说明，不可选的加 `.is-disabled` + `aria-disabled`）「Agent 配置」（默认折叠，搜索或直跳可用模型时自动展开；`.ad-models-card` + `.ad-delegate-list` 手风琴、跨 Agent 搜索、13 家目录型 Agent 即时保存可用模型抽屉、`T3 Code` 设置及折叠的 `passive-agents` / `custom-acp`）「路由与发送规则」（`.ad-proj-chip` 用 `display: inline-block` 防 flex 省略号失效；普通笔记派发在日记中合并为「仅挂镜像 / 写入完整条目 / 不写入日记」三选一）「多任务与终端」（`cliTerminal` 按平台显示，`win32` 标 WSL tmux；管家关闭时隐藏看护开关）。
  - **Dreaming（`src/ui/settings/dream.js`）**：记忆工作区、Dreaming 核心（单文件记忆路径仅在迁移前显示）与共享记忆（`MemoryBoardView` 对 `status: proposed` 显示琥珀色 `.ad-memory-board__proposed`）。
  - **实验功能（`src/ui/settings/experimental.js`）**：外部 Agent 接入（`mcp-clients` 与 `recall-hooks` 默认折叠并显示连接计数、本地 FTS5 状态与握手测试；「隐私与目录隔离」直跳并展开「委派 → 路由与发送规则 → 更多设置」不注入目录）。
  - **关于（`src/ui/settings/about.js`）**：简介标语下方展示 `开发者：马自立`（抖音 / 小红书）与 `用户群：`（抖音 / 小红书 + 悬停二维码浮层 `.ad-about-qr-pop` / Discord）图标按钮（`.ad-about-author` · `button.ad-about-social-btn`）；桌面专属按钮经 `src/host/host-bridge.js` `isDesktopHost(app)` 判断让位，内置 Agent 徽标列表（`about-agents`）默认折叠。
- **跨笔记项目任务指挥台（`src/ui/project-board/`）**：吸顶 3 层承接历史导航、`__all__` 切换、可拖序 6 主视图（`待决策/进行中/待派发/智能体/看板/全部`，`预估时间` 入 `…`）、快速添加 TODO、来源/Agent 筛选、实时搜索栏（`.ad-ptb-search`，IME 保护 + 120ms 防抖，`/` 聚焦、`Esc` 清空、`Enter`/`Shift+Enter` 步进）、共享注意力刻度尺与 Pin Dock（≤5）。刻度尺默认 `列序` 1:1 映射列序，可切 `时间轴`（Time Texture：`7d/30d/90d/全部`、周末/月带 `<= 40`、四图层 `任务/会话//btw/记忆`、`未标日期 (N)` 与诚实时间浮卡）；搜索态列序保留完整列地理并将非命中压淡（命中亮 `--ad-ruler-hit` 顶帽），时间轴跨四图层点亮时间簇。单击折叠/展开，右键（含二级状态菜单）/`⌘/Ctrl+单击`/复选框多选，配左下角 3 档密度浮窗（嵌入/窄屏降级顶栏分段）与专注双栏。详见 [`project-workbench-fusion-spec.zh-CN.md`](project-workbench-fusion-spec.zh-CN.md)。
- **AI 协作回顾（`src/ui/review/review-view.js` · `views/review.css`）**：热力图、控件、KPI、洞察常驻；作息/Agent/模型/项目/跨会话任务/明细/安全护栏可折叠（`h2 > button.ad-review__fold` + `aria-expanded`/`aria-controls`，`section.is-collapsed` 隐藏 `.ad-review__sectionbody`）。安全与跨会话任务默认折叠，`dashboardCollapsed` 仅存非默认项；项目表前 10 行、模型表前 5 行，展开态不持久化。
- **图谱溯源**：来源节点与详情通过 Obsidian 元数据解析真实笔记与块锚点，缺失时不生成空白文件。

## 4. 验收矩阵
- 语言：`zh` / `zh-TW` / `en`（含 `Agent Deck/locales/*.json` 回退）｜ 主题：Light + Dark ｜ 宽度：`360px` / `480–600px` / `675–858px+`（无横向溢出）｜ 构建：`npm run build` 同步 `styles.css`。
