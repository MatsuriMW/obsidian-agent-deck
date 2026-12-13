# 设计语言与 UI 规范

> 基线：**v1.25.2**（2026-12-13）｜ 管辖模块：`src/styles/`、`src/ui-reactive.js`、`src/settings.js`、`src/settings/`、`src/view.js`、`src/view-projects.js`、`src/project-task-board.js`、`src/journal-sort-controls.js`、`src/dashboard*.js`、`src/workbench-modal.js`、`src/editor.js`、`src/memory-board.js`、`src/memory-graph-view.js`、`src/dialog.js`、`src/host-bridge.js`

## 1. 样式分层架构（`src/styles/` → `styles.css`）

唯一正本在 `src/styles/`，由 `esbuild` 从 `src/styles/index.css`（仅允许 `@import` 与注释）打包生成根目录 `styles.css`；禁止直改 `styles.css`。修复归属：通用控件放 `base/`，单视图修复放对应 `views/*.css` 并以宿主根类限定作用域，动效放末尾 `base/motion.css`。

| 层级 | 导入顺序 | 边界与职责 |
| --- | --- | --- |
| **基础层** | `base/tokens.css` → `base/buttons.css` → `base/forms.css` → `base/pills.css` → `base/surfaces.css` → `base/icons.css` → `base/controls.css` | `--ad-*` 变量、element-qualified 按钮与表单控件（`.ad-select--xs` / `.ad-seg`）、胶囊色板三元组（`--ad-pill-*`）、卡片/工具栏容器、图标尺寸及模型选择器 |
| **视图层** | `views/dashboard.css` → `views/dashboard-cards.css` → `views/editor.css` → `views/keyword.css` → `views/record-views.css` → `views/fractal-board.css` → `views/project-task-board.css` → `views/settings.css` → `views/modals.css` → `views/conversation.css` → `views/workbench.css` → `views/reply-inbox.css` → `views/review.css` → `views/memory-board.css` → `views/memory-graph.css` | 侧栏与卡片、编辑器 pill/拖放、TODOseq 关键词、AI 记录四视图（`.ad-record-table-wrap`）、分形看板、跨笔记项目任务看板（`.ad-project-task-board`）、5 页设置（`.ad-settings`）、弹窗、只读对话、工作台、回复信箱、回顾、记忆看板及双主题知识图谱（`.ad-mem-graph`） |
| **动效层** | `base/motion.css` | `@keyframes`、失焦暂停呼吸（`body:not(.is-focused)`）与 `prefers-reduced-motion: reduce` 降级 |

- **去 AI 味样式与内联门禁**：由 [`scripts/lint-design.mjs`](../../scripts/lint-design.mjs)（并入 `npm run lint:arch`）与 [`.swiftlint.yml`](../../.swiftlint.yml) 强制校验 CSS、JS 内联样式与 SwiftUI 菜单栏（规则细则与测试见 [`test/design-lint.test.mjs`](../../test/design-lint.test.mjs)）；显式豁免必须写 `/* design-lint-disable-next-line <rule-id> -- <reason> */`。

## 2. CSS Token（`src/styles/base/tokens.css`）

- 作用域限定在 `.ad-view`、`.ad-settings`、`.ad-modal`、`.ad-review`、`.ad-mem-graph`（`.ad-settings` 局部覆写 `--ad-radius: 10px`、`--ad-accent: var(--interactive-accent)`）。
- 表面/文字映射 Obsidian `--background-*`/`--text-*`（`--ad-surface`/`--ad-ink`/`--ad-muted`/`--ad-faint`/`--ad-line`）；语义色 `--ad-accent` / `--ad-good` / `--ad-warn` / `--ad-bad` / `--ad-star`；数字字体 `--ad-figure`；控件/胶囊尺寸与混色旋钮走 `--ad-ctrl-*`、`--ad-pill-*`（不写重复样式补丁）。
- 容器外 DOM（`views/editor.css`、`views/record-views.css`、`body` 下的 `.ad-fly-layer`）须使用 Obsidian 原生变量或显式 fallback。

## 3. 布局与交互约束

- 本地项目绑定笔记时复用确认弹窗，显示项目和笔记路径，自动注入默认勾选，可取消勾选只绑定。已有项目用「更多项目操作 → 项目笔记软链接…」开启或关闭，取消不写盘。远程项目不提供此操作。
- **默认左对齐**：正文、标题、表单控件、选项卡片与设置按钮默认 `text-align: left`（仅统计列、空占位与微图标胶囊例外）；共用统一键盘 `:focus-visible` 焦点环。
- **键值 DOM 增量协调（`src/ui-reactive.js`）**：`dashboard.js` 与 `workbench-modal.js` 走 `keyedDom` / `ui-reactive` 增量复用与属性补丁，禁止 `root.empty()` 全量重建破坏拖拽、滚动位置与 IME 组字。
- **侧栏密度与「现在」分组**：
  - `1–3` 个可见 Agent 显横条，`4+` 个切紧凑卡片；拖拽时不支持委派的卡片（`.is-no-drop`，含 `trackingOnly`）在 `body.ad-dragging-item` 期间灰显并阻断落放（`.is-drop-blocked`）。
  - 「现在」支持「按项目 / 按状态 / 列表」（`.ad-seg--sm`），仅纳活跃、异常/限额/授权、排队及 30 分钟内非子代理等待；「最近的会话」用两行紧凑工具栏（`7/30/120 天` + 分组/状态/Agent 筛选，单页上限 30 张）。侧栏顶栏支持切换「总览 | 项目」（`ui.sidebarMode`），「项目」页展示可折叠项目文件夹。手动添加和置顶的项目即使没有近期会话也可见。置顶优先，再按 A/B/C 和最近活动排序，同组支持拖动和恢复默认顺序。笔记按钮先选后绑，已绑定时直接打开。项目备注通过「更多」编辑并显示在标题下。「更多」可从项目页移除任一项目，页头可恢复。
  - 日记编辑与阅读视图顶部（`src/journal-sort-controls.js`）提供排序（`status`/`newest`/`oldest`）、**按项目分组**及当天未添加本地项目文件夹提示（不写正文，排除已登记子目录/隐藏/远端/子执行）；今日日记跨天 `- 📎 续聊` 渲染只读实时进度胶囊（`.ad-prog[data-continuation="1"]`，点击打开会话且屏蔽右键冒泡）。
- **记录折叠、四视图与进度**：
  - 顶层 AI 记录行尾切换「大纲／表格／卡片／时间线」（仅作用于编辑视图、按块存 `aiRecordViews`，不改写 Markdown 原文）；视图「导出」菜单支持 PDF/HTML/Markdown/JSON/CSV 与剪贴板。待答 `❓` 行尾显「回复」，已绑定可续聊的 `waiting`/`done` 胶囊与光标所在已完成后台任务行尾显「继续追问」，分形看板已完成管家波次（`nextTaskCount > 0`）提供「派发第 N 轮」主按钮。
  - 后台执行只在母块下方显一条进度行（螺旋日程能表示同一会话时让出），完成后移除；**禁止把步骤数估算为完成百分比**。
- **关键词视觉层与让位**：Agent Deck 渲染的任务状态词在源码模式、实时预览和阅读模式均保留粗体；编辑器的同一行即使被隐藏注释或块号分隔，也只添加一次状态词样式。TODOseq 开启对应层时本插件自动让位（`todoSeqFormatsKeywords()` / `todoSeqRendersIcons()`）；`🤖` 记录完成态不加删除线。
- **微排版与去重计数**：`.ad-round-badge`（`16×16`、`top: -0.15em`）与 `.ad-agent-mark`（`16×16`、`top: -0.09em`）对齐基线，数字用 `text-box-trim: trim-both; text-box-edge: cap alphabetic;` 光学居中；启用 T3 Code / Cindy / Orca 时过滤已被 `delegatedOwnerOf` 归并的统计并在卡底显示 `.ad-hint` 去重计数。
- **设置页统一组件与 5 页唯一入口**：
  - 所有表单与状态跳转行统一走 `this.row(...)`（`.ad-row`），可折叠卡片与多客户端清单统一走 `src/settings/controls.js` 的 `createSettingsCard({ collapsible })` 与 `createSubDetails(..., opts)`（低频长列表默认折叠，避免一次展开数十项客户端）；`.ad-settings .ad-btn` 显式声明底色防 Obsidian 按钮规则染灰；低频参数收折于「更多设置」，折叠不改配置值；每项设置仅保留唯一编辑入口，关闭 `AI 协作回顾` 时隐藏入口。
  - **委派（`src/settings/delegate.js`）**：4 张卡片——「默认委派到」（可折叠，默认展开；目标可选态只看能力表与本机 CLI，只能复制交接的目标带 `.ad-target__reason` 说明，不可选的加 `.is-disabled` + `aria-disabled`）「Agent 配置」（默认折叠，搜索或直跳可用模型时自动展开；`.ad-models-card` + `.ad-delegate-list` 手风琴、跨 Agent 搜索、13 家目录型 Agent 可用模型抽屉、`T3 Code` 设置及折叠的 `passive-agents` / `custom-acp`）「路由与发送规则」（`.ad-proj-chip` 用 `display: inline-block` 防 flex 省略号失效）「多任务与终端」（`cliTerminal` 按平台显示，`win32` 标 WSL tmux）。
  - **记录（`src/settings/record.js`）**：`enabled-agents`、`disabled-agents`、`custom-tracking`、`remote-hosts` 与 `auto-log-agents` 默认折叠（扫描发现候选时 `custom-tracking` 自动展开）与「展示与维护」。
  - **Dreaming（`src/settings/dream.js`）**：记忆工作区、Dreaming 核心与共享记忆（`MemoryBoardView` 对 `status: proposed` 显示琥珀色 `.ad-memory-board__proposed`）。
  - **实验功能（`src/settings/experimental.js`）**：外部 Agent 接入（`mcp-clients` 与 `recall-hooks` 默认折叠并显示连接计数、本地 FTS5 状态与握手测试）。
  - **关于（`src/settings/about.js`）**：桌面专属按钮经 `src/host-bridge.js` `isDesktopHost(app)` 判断让位，内置 Agent 徽标列表（`about-agents`）默认折叠。
- **跨笔记项目任务看板（`src/project-task-board.js`）**：按 5 列（待办 / 进行中 / 待确认 / 已完成 / 暂停与异常）展示并支持「看板 | 列表」切换，汇总项目相关任务与 `含外部会话`（`seenSids` 去重）；分离显示 Markdown 任务状态与实时 AI 会话胶囊（复用 `pills.css`），卡内可折叠展开 `查看结论与记录`，支持跨列拖拽改状态、搜索与来源筛选、已完成 30 条分页、列内 `+ TODO`、项目子日志条与「新建梳理日志」；由侧栏项目标题栏 `kanban`、分形看板「全项目看板」或命令进入。
- **AI 协作回顾（`src/dashboard.js` · `views/review.css`）**：热力图、控件、选中条、KPI、洞察与说明常驻；作息、Agent、模型、项目、跨会话任务、记录明细、安全护栏为可折叠区块（`h2 > button.ad-review__fold` + `aria-expanded`/`aria-controls`，复用 `.ad-records-chevron` 旋转，`section.is-collapsed` 隐藏 `.ad-review__sectionbody`，标题栏筛选/操作按钮常驻）。安全与跨会话任务默认折叠，`dashboardCollapsed` 只存与默认不同的项，失败回滚；切换只补丁类名/属性，slot 重建时从设置重读。项目表默认前 10 行、模型表前 5 行，「展开全部 N 个 / 收起」仅切 `.is-expanded`（视图内存态，不持久化，跨排序保持）。
- **图谱溯源**：来源节点与详情通过 Obsidian 元数据解析真实笔记与块锚点，缺失时不生成空白文件。

## 4. 验收矩阵
- 语言：`zh` / `zh-TW` / `en`（含 `Agent Deck/locales/*.json` 回退）｜ 主题：Light + Dark ｜ 宽度：`360px` / `480–600px` / `675–858px+`（无横向溢出）｜ 构建：`npm run build` 同步 `styles.css`。
