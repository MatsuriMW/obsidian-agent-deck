# 架构与边界规范

> 基线：**v1.16.0**（2026-12-03）｜ 本文件与 `src/` 全量模块目录树保持 100% 双向同步，由 [`test/architecture-refactor.test.mjs`](../../test/architecture-refactor.test.mjs) 与 [`scripts/lint-arch.mjs`](../../scripts/lint-arch.mjs) 自动校验。

## 1. 仓库顶层结构与四路构建产物

```text
.
├── AGENTS.md / CLAUDE.md          # 唯一规则正本 AGENTS.md + 快速路由表；CLAUDE.md 为精简入口
├── eslint.config.mjs              # ESLint 9/10 扁平配置：context-core 隔离、跨端宿主桥、安全 DOM 与定时器门禁
├── knip.json                      # 死代码与孤岛模块扫描配置
├── lefthook.yml / .coderabbit.yaml / sonar-project.properties  # Git pre-commit/pre-push、CodeRabbit 与 SonarQube 配置
├── esbuild.config.mjs             # 构建插件、样式与记忆脚本（见下表）
├── manifest.json / versions.json  # Obsidian 插件清单与版本映射（当前 1.16.0）
├── main.js / styles.css           # 构建产物（严禁直接修改）
├── src/
│   ├── adapters/                  # 独立客户端会话解析与通用事件流适配器（16 文件）
│   ├── drivers/                   # 垂直 AgentDriver 插件契约与试点驱动（5 文件：kimicode / hermes / cursor）
│   ├── settings/                  # 设置页 5 Tab 分拆与排序/弹窗辅助（7 文件）
│   ├── context-core/              # 零 Obsidian / Electron / CM6 / i18n 依赖纯 Node Context 内核（10 文件）
│   ├── locales/                   # i18n 英文与繁中词表分片（en.js、en/*.js、zh-TW.js）
│   ├── styles/                    # index.css → base/*.css → views/*.css → base/motion.css
│   ├── native/                    # treeland-activate.c 等可选 Linux treeland helper
│   └── *.js, menubar.swift        # 领域模块、设置主骨架 settings.js 与 Swift 菜单栏助手
├── scripts/
│   ├── build-native.mjs           # 按需编译 Linux treeland helper
│   ├── check-deploy.mjs           # 版本对齐、main.js ≤ 3.8 MiB / styles.css ≤ 512 KiB 与脚本版本门禁（npm run check:deploy）
│   ├── check-staged-assets.mjs    # pre-commit 拦截 > 800 KB 大二进制、重复资源与视频误提交（lefthook.yml）
│   ├── eval-context.mjs           # 离线 Context 评测基准（npm run eval）
│   ├── install.mjs                # 安装产物、外围 CLI/MCP 脚本与 README-交接.md 至 Vault
│   ├── lint-arch.mjs              # AST 架构门禁：0 循环依赖、分层边界、宿主/协议契约、测试注册、版本同步与 assets 孤岛/体积校验（npm run lint:arch）
│   ├── lint-design.mjs            # 去 AI 味视觉/样式门禁：禁硬编码字体、边缘高光/发光、全大写、毛玻璃、装饰渐变、裸色值与无作用域设置规则（npm run lint:design，并入 lint:arch）
│   ├── run-tests.mjs              # 统一单测调度入口（npm test；与 test/*.test.mjs 100% 校验对齐）
│   ├── memory-query.mjs           # 构建产物：纯 Node CLI（MEMORY_QUERY_ASSET_VERSION = 20）
│   └── memory-mcp.mjs             # 构建产物：纯 Node stdio MCP Server（MEMORY_MCP_ASSET_VERSION = 19）
├── test/                          # Node 原生单测、lint 对抗测试（lint-rules.test.mjs）与协议金标准锁（protocol-golden.test.mjs）
├── .github/workflows/ci.yml       # Linux / macOS / Windows 三端 lint、测试、评测与构建 CI 矩阵
├── assets/                        # Agent 图标（agents/*.png）、架构图与演示图（零孤岛、禁视频、单图 ≤ 800 KB；大演示视频托管至 GitHub Releases）
└── docs/                          # README.md 分级导航、task-workflow.zh-CN.md、specs/ 活契约、roadmaps/ 路线图、wiki/
```

| 构建产物 | 正本入口 | 版本 / 体积上限 | 说明 |
| --- | --- | --- | --- |
| `main.js` | `src/main.js` | `<= 3.8 MiB` | CJS 插件包，内嵌压缩的两份独立记忆脚本。启用插件时原子安装到插件目录。 |
| `styles.css` | `src/styles/index.css` | `<= 512 KiB` | Chrome 108 目标；严格遵循 `base → views → motion` 级联 |
| `scripts/memory-query.mjs` | `src/context-core/cli.js` | `ASSET_VERSION = 20` | ESM 纯 Node CLI，包含 7 项 `memory` + 4 项 `vault-*` + `mcp-*` + DeepSeek Harness 专用 Direct Recall Hook（`hook*` 与 Cordis `apply`） |
| `scripts/memory-mcp.mjs` | `src/context-core/mcp.js` | `ASSET_VERSION = 19` | ESM 纯 Node stdio MCP Server（默认只读 11 工具含 `memory_profile` / `memory_glossary` + `memory://index`/`memory://profile`；`--allow-write` 开 `memory_propose` 含 `extends`/`event_date`） |

## 2. 分层依赖规则（严格 DAG，0 循环依赖）

`src/` 全图禁止任何循环引用（`test/architecture-refactor.test.mjs` 静态 DFS 验证）：

- **L0 零内部依赖叶子**：`src/platform.js`、`src/outline.js`、`src/memory-query-core.js`、`src/memory-graph.js`、`src/runtime-guard.js`、`src/prompt-text.js`、`src/sqlite.js`、`src/attention.js`、`src/fold-actions.js`、`src/lattice.js`、`src/log-detail.js`、`src/session-tree.js`、`src/skill-cards.js`、`src/ui-reactive.js`、`src/update-check.js`
- **L1 跨宿主底座、词表与声明式配置**：`src/i18n.js`（仅引 `src/locales/*`）、`src/constants.js`、`src/host-bridge.js`、`src/cli-env.js`、`src/security.js`、`src/agent-registry.js`、`src/model-groups.js`
- **L2 纯 Node Context Core（零 Obsidian / Electron / `@codemirror/*` / `i18n.js`，严禁出现 `app.*`）**：`src/context-core/{config,note-hygiene,vault-index,fts-index,memory-ops,vault-ops,mcp-clients,recall-hook,project-glossary,cli,mcp,index}.js`（`note-hygiene.js` 仅单向引 `src/outline.js`；`fts-index.js` 共用白名单内的 `src/sqlite.js` `loadNodeSqlite`；`index.js` 不重导出 `vault-ops.js`）
- **L3 领域核心、日记/结论、诊断与 21 家适配器**：会话/用量（`src/readers.js`、`src/session-paths.js`、`src/local-state-db.js`、`src/scan-worker.js`、`src/usage-*.js`、`src/adapters/*`、`src/drivers/*`）、Harness/派发/LLM/Trace（`src/harness.js`、`src/delegation*.js`、`src/staged-queue.js`、`src/terminals.js`、`src/llm.js`、`src/trace.js`）、日记/写入/结论（`src/journal*.js`、`src/journal-core.js`、`src/journal-text.js`、`src/journal-tree.js`、`src/note-updates.js`、`src/task-id.js`、`src/autolog.js`、`src/sync.js`、`src/conclusion.js`）、Dream/图谱（`src/dream*.js`、`src/memory-*.js`）
- **L4 视图、5 页设置与功能控制器**：`src/settings.js` + `src/settings/*`（5 Tab 唯一入口）、`src/view.js`、`src/view-cards.js`、`src/staged-queue-ui.js`、`src/editor.js`、`src/dashboard*.js`、`src/dialog.js`、`src/menubar*.js`、`src/scan-coordinator.js`、`src/scan-worker-payload.js`、`src/scan-worker-client.js`、`src/agent-watchers.js`、`src/spiral-compat.js`、`src/note-delegation.js`、`src/note-sessions.js`、`src/reply-actions.js`、`src/journal-actions.js`、`src/memory-commands.js`、`src/memory-script-payload.js`、`src/workbench-waves.js`、`src/plugin-commands.js`、`src/plugin-diagnostics.js`、`src/client-bridge.js`
- **L5 薄装配入口**：`src/main.js`（仅负责 `onload` / `onunload`、挂载 `this.api` / `this.clientBridge` / `this.contextCore` 与薄委托方法）

### 修复归属

按出错行为与职责分层落位，只修根因、不扩大无关改动面：单个客户端的日志格式、伪标题、心跳噪声与去重差异收口在对应适配器或读取适配模块；跨客户端共享的归档、去重、控制消息与净化语义由会话/日记/Context Core 公共层统一处理；宿主与平台差异收口在 `src/host-bridge.js`、`src/platform.js`、`src/security.js` 与 `src/spiral-compat.js`；视图筛选与样式归入对应展示或样式模块。

禁止症状式热修：禁止在入口 `src/main.js` 或上层视图/控制器中按客户端名写特判、对下游规范化结果做二次清洗、跨模块复制相似规则，或用 `setTimeout` 与散落样式覆写掩盖竞态及样式根因。改动共享行为时，须验证受影响的调用入口；确因上游缺陷需要短期兼容分支时，须留在负责该行为的隔离模块并注明触发条件与移除条件，且在根因所属层补齐回归测试。

## 3. 全量模块目录树 × 职责 × 权威 Spec × 核心测试

> 下表逐项列出 `src/` 的源码路径、模块职责、对应 Spec 和代表性测试。

| 领域 | 源码文件（精确路径） | 核心职责与关键锚点 | 权威 Spec | 代表单测 |
| --- | --- | --- | --- | --- |
| **核心装配、底座、桥接与 5 页设置** | `src/main.js`, `src/plugin-commands.js`, `src/plugin-diagnostics.js`, `src/platform.js`, `src/host-bridge.js`, `src/client-bridge.js`, `src/runtime-guard.js`, `src/security.js`, `src/security-audit.js`, `src/trace.js`, `src/update-check.js`, `src/constants.js`, `src/ui-primitives.js`, `src/settings.js`, `src/settings/controls.js`, `src/settings/delegate.js`, `src/settings/record.js`, `src/settings/dream.js`, `src/settings/experimental.js`, `src/settings/about.js`, `src/settings/modals.js`, `src/settings/agents.js`, `src/harness-detect.js`, `src/model-groups.js` | 插件装配与命令/诊断、`platform` 原子写/路径、`host-bridge` 宿主隔离、`client-bridge`（`schemaVersion=1`）、密钥与 `killChildProcess`、5 页唯一设置骨架及 `constants.js`（`STORE_VERSION=1`、`AGENTS`） | [`architecture-and-boundaries.md`](architecture-and-boundaries.md) · [`design-language-and-ui.md`](design-language-and-ui.md) | [`test/architecture-refactor.test.mjs`](../../test/architecture-refactor.test.mjs), [`test/platform-and-bridge.test.mjs`](../../test/platform-and-bridge.test.mjs), [`test/lint-rules.test.mjs`](../../test/lint-rules.test.mjs), [`test/protocol-golden.test.mjs`](../../test/protocol-golden.test.mjs), [`test/startup.test.mjs`](../../test/startup.test.mjs), [`test/security-trace.test.mjs`](../../test/security-trace.test.mjs), [`test/settings-agents.test.mjs`](../../test/settings-agents.test.mjs), [`test/harness-detect.test.mjs`](../../test/harness-detect.test.mjs) |
| **会话扫描、用量存储/缓存与 21 家适配器** | `src/readers.js`, `src/session-paths.js`, `src/usage-store.js`, `src/usage-cache.js`, `src/usage-summary.js`, `src/usage-adapters.js`, `src/aux-session-meta.js`, `src/agent-watchers.js`, `src/scan-coordinator.js`, `src/local-state-db.js`, `src/scan-worker.js`, `src/scan-worker-payload.js`, `src/scan-worker-client.js`, `src/sqlite.js`, `src/agent-ingestors.js`, `src/custom-tracking.js`, `src/drivers/driver-contract.js`, `src/drivers/kimicode.js`, `src/drivers/hermes.js`, `src/drivers/cursor.js`, `src/drivers/index.js`, `src/adapters/hook-session-core.js`, `src/adapters/sqlite-session-helpers.js`, `src/adapters/generic-jsonl-sessions.js`, `src/adapters/cursor-sessions.js`, `src/adapters/trae-sessions.js`, `src/adapters/grok-bot-sessions.js`, `src/adapters/muse-sessions.js`, `src/adapters/kimicode-sessions.js`, `src/adapters/doubaowork-sessions.js`, `src/adapters/gemini-cli-sessions.js`, `src/adapters/cindy-sessions.js`, `src/adapters/orca-sessions.js`, `src/adapters/t3code-sessions.js`, `src/adapters/minimax-sessions.js`, `src/desktop-sessions.js`, `src/adapters/codex-desktop.js`, `src/prompt-text.js`, `src/external-state.js`, `src/adapters/teleagent.js` | `readers.js` 扫描门面、Worker 离主线程扫描、`local-state-db.js`（`LOCAL_STATE_DB_VERSION=1`）、`usage-store.js`（`SUMMARY_VERSION=3`）、`usage-cache.js`（`USAGE_CACHE_VERSION=34`）、`delegatedOwners` 去重、`drivers/` 垂直试点驱动、`sqlite.js`、`agent-ingestors.js` 与 `adapters/` | [`architecture-and-boundaries.md`](architecture-and-boundaries.md) · [`data-and-markdown-contracts.md`](data-and-markdown-contracts.md) | [`test/usage-cache.test.mjs`](../../test/usage-cache.test.mjs), [`test/persistence.test.mjs`](../../test/persistence.test.mjs), [`test/local-state-db.test.mjs`](../../test/local-state-db.test.mjs), [`test/driver-contract.test.mjs`](../../test/driver-contract.test.mjs), [`test/codex-titles.test.mjs`](../../test/codex-titles.test.mjs), [`test/cursor-sessions.test.mjs`](../../test/cursor-sessions.test.mjs), [`test/trae-sessions.test.mjs`](../../test/trae-sessions.test.mjs), [`test/desktop-tracking.test.mjs`](../../test/desktop-tracking.test.mjs) |
| **委派、Harness、终端、工作台与问答流** | `src/cli-env.js`, `src/agent-registry.js`, `src/custom-acp.js`, `src/harness.js`, `src/agent-binaries.js`, `src/acp-runner.js`, `src/delegation-runners.js`, `src/session-launcher.js`, `src/delegation-payload.js`, `src/delegation-writeback.js`, `src/delegation.js`, `src/staged-queue.js`, `src/staged-queue-controller.js`, `src/staged-queue-ui.js`, `src/note-sessions.js`, `src/note-delegation.js`, `src/reply-actions.js`, `src/terminals.js`, `src/teleagent-dispatch.js`, `src/teleagent-dispatch-linux.js`, `src/project-folders.js`, `src/project-folder-picker.js`, `src/workflow.js`, `src/attention.js`, `src/conversation.js`, `src/conversation-modal.js`, `src/delegate-modals.js`, `src/dialog.js`, `src/session-groups.js`, `src/fractal-board-model.js`, `src/workbench-wave-model.js`, `src/project-workbench.js`, `src/workbench-modal.js`, `src/workbench-waves.js`, `src/steward-watch.js`, `src/thread-replies.js`, `src/reply-inbox.js`, `src/reply-inbox-view.js`, `src/reply-modal.js` | `agent-registry` 能力表、`harness` `ContextBundle`、ACP/CLI Runner、委派载荷与回写、`todo4AI` 队列、拖拽绑定、`❓/✍️` 问答信箱、工作台多波次协同与 11 家跨端终端 | [`context-protocol.zh-CN.md`](context-protocol.zh-CN.md) · [`acp-integration.zh-CN.md`](acp-integration.zh-CN.md) · [`information-flow.zh-CN.md`](information-flow.zh-CN.md) | [`test/harness-context.test.mjs`](../../test/harness-context.test.mjs), [`test/delegation-enrich.test.mjs`](../../test/delegation-enrich.test.mjs), [`test/staged-queue.test.mjs`](../../test/staged-queue.test.mjs), [`test/antigravity-acp.test.mjs`](../../test/antigravity-acp.test.mjs), [`test/confirm-send.test.mjs`](../../test/confirm-send.test.mjs), [`test/reply-inbox.test.mjs`](../../test/reply-inbox.test.mjs), [`test/terminals.test.mjs`](../../test/terminals.test.mjs) |
| **大纲、日记、结论总结、自动记录与归档** | `src/outline.js`, `src/journal.js`, `src/journal-core.js`, `src/journal-text.js`, `src/journal-tree.js`, `src/journal-actions.js`, `src/spiral-compat.js`, `src/conclusion.js`, `src/journal-policy.js`, `src/journal-setup-modal.js`, `src/autolog.js`, `src/note-updates.js`, `src/task-status.js`, `src/task-id.js`, `src/task-mentions.js`, `src/task-metrics.js`, `src/summary-links.js`, `src/background-output.js`, `src/organize-journal.js`, `src/journal-organizer.js`, `src/journal-layout.js`, `src/journal-archive.js`, `src/task-export.js`, `src/task-export-style.js`, `src/sync.js`, `src/keyword-style.js` | 大纲/块树原语、日记文法与多块编辑、缺日记策略与螺旋伴生兼容、结论总结层、会话写入与 `Answers/` 外存、无损整理/自愈（`healJournalLayout`）与归档 | [`data-and-markdown-contracts.md`](data-and-markdown-contracts.md) | [`test/conclusion-layer.test.mjs`](../../test/conclusion-layer.test.mjs), [`test/autolog.test.mjs`](../../test/autolog.test.mjs), [`test/journal-policy.test.mjs`](../../test/journal-policy.test.mjs), [`test/organize-journal.test.mjs`](../../test/organize-journal.test.mjs), [`test/journal-archive.test.mjs`](../../test/journal-archive.test.mjs), [`test/block-ids.test.mjs`](../../test/block-ids.test.mjs) |
| **编辑器增强与 AI 记录多视图** | `src/editor.js`, `src/editor-drag-bridge.js`, `src/ai-records.js`, `src/record-icons.js`, `src/record-display.js`, `src/record-menu.js`, `src/fractal-board.js`, `src/fractal-board-dom.js`, `src/fold-actions.js`, `src/fold-integration.js`, `src/log-detail.js`, `src/mention-suggest.js`, `src/session-tree.js` | CM6 装饰与拖拽挂子块、轮次/Agent 微排版徽标、直属记录折叠与四视图投影、原位分形看板、`@` 补全与父子会话树 | [`data-and-markdown-contracts.md`](data-and-markdown-contracts.md) · [`design-language-and-ui.md`](design-language-and-ui.md) | [`test/editor-drop.test.mjs`](../../test/editor-drop.test.mjs), [`test/record-views.test.mjs`](../../test/record-views.test.mjs), [`test/record-icons.test.mjs`](../../test/record-icons.test.mjs), [`test/fold-actions.test.mjs`](../../test/fold-actions.test.mjs), [`test/session-tree.test.mjs`](../../test/session-tree.test.mjs) |
| **侧栏面板、Dashboard、菜单栏与原生助手** | `src/ui-reactive.js`, `src/view.js`, `src/view-cards.js`, `src/view-charts.js`, `src/view-modals.js`, `src/dashboard.js`, `src/dashboard-data.js`, `src/analytics.js`, `src/menubar.js`, `src/menubar-ipc.js`, `src/menubar-state.js`, `src/menubar.swift`, `src/menubar/01-icons.swift`, `src/menubar/02-models.swift`, `src/menubar/03-ipc.swift`, `src/menubar/04-views.swift`, `src/menubar/05-app.swift`, `src/session-titles.js`, `src/welcome-demo.js`, `src/agent-assets.js`, `src/icons.js`, `src/lattice.js`, `src/native/README.md`, `src/native/treeland-activate.c`, `src/native/treeland-foreign-toplevel-manager-v1-client-protocol.h`, `src/native/treeland-foreign-toplevel-manager-v1-protocol.c` | 键值 DOM 协调、右侧栏/Dashboard 增量更新、macOS `menubar/*.swift` 模块化助手与 Unix Socket NDJSON IPC、后台标题、引导、图标与 Linux treeland 助手 | [`design-language-and-ui.md`](design-language-and-ui.md) · [`data-and-markdown-contracts.md`](data-and-markdown-contracts.md) | [`test/ui-reactive.test.mjs`](../../test/ui-reactive.test.mjs), [`test/dashboard-data.test.mjs`](../../test/dashboard-data.test.mjs), [`test/dashboard-view.test.mjs`](../../test/dashboard-view.test.mjs), [`test/menubar-agents.test.mjs`](../../test/menubar-agents.test.mjs), [`test/menubar-ipc.test.mjs`](../../test/menubar-ipc.test.mjs), [`test/menubar-startup.test.mjs`](../../test/menubar-startup.test.mjs), [`test/drag-delegate.test.mjs`](../../test/drag-delegate.test.mjs) |
| **纯 Node Context Core（CLI / MCP）** | `src/context-core/config.js`, `src/context-core/note-hygiene.js`, `src/context-core/vault-index.js`, `src/context-core/fts-index.js`, `src/context-core/memory-ops.js`, `src/context-core/vault-ops.js`, `src/context-core/mcp-formats.js`, `src/context-core/mcp-handshake.js`, `src/context-core/mcp-clients.js`, `src/context-core/recall-hook.js`, `src/context-core/project-glossary.js`, `src/context-core/cli.js`, `src/context-core/mcp.js`, `src/context-core/index.js` | 双宿主配置与软链守卫、`note-hygiene` 净化、`vault-index`（`INDEX_VERSION=2`）、`fts-index`（`FTS_SCHEMA_VERSION=4`）、`memory_*`/`vault_*`、9 客户端 MCP 接入与 DSH Direct Recall Hook | [`context-protocol.zh-CN.md`](context-protocol.zh-CN.md) · [`data-and-markdown-contracts.md`](data-and-markdown-contracts.md) | [`test/context-core.test.mjs`](../../test/context-core.test.mjs), [`test/memory-query.test.mjs`](../../test/memory-query.test.mjs), [`test/memory-mcp.test.mjs`](../../test/memory-mcp.test.mjs), [`test/mcp-clients.test.mjs`](../../test/mcp-clients.test.mjs), [`test/recall-hook.test.mjs`](../../test/recall-hook.test.mjs), [`test/context-eval.test.mjs`](../../test/context-eval.test.mjs) |
| **Dream 记忆、知识图谱、看板与模型调用** | `src/memory-commands.js`, `src/workspace-commands.js`, `src/dream-evidence.js`, `src/dream-entries.js`, `src/memory-graph.js`, `src/memory-graph-data.js`, `src/memory-graph-renderer.js`, `src/memory-graph-drawer.js`, `src/memory-graph-view.js`, `src/dream-parser.js`, `src/dream-store.js`, `src/dream-maintenance.js`, `src/dream.js`, `src/dream-sharing.js`, `src/memory-store.js`, `src/memory-query-core.js`, `src/memory-import.js`, `src/memory-review.js`, `src/memory-board.js`, `src/planner.js`, `src/workbench-note.js`, `src/skill-cards.js`, `src/skill-card-context.js`, `src/llm.js` | Dream 采集/提炼/巩固/体检、一文一条 OKF 存储与检索单一真源、双主题知识图谱、看板与审阅、共享导出、工作台拆解与技能卡 | [`data-and-markdown-contracts.md`](data-and-markdown-contracts.md) · [`context-protocol.zh-CN.md`](context-protocol.zh-CN.md) | [`test/memory-store.test.mjs`](../../test/memory-store.test.mjs), [`test/memory-board.test.mjs`](../../test/memory-board.test.mjs), [`test/memory-graph.test.mjs`](../../test/memory-graph.test.mjs), [`test/memory-graph-view.test.mjs`](../../test/memory-graph-view.test.mjs), [`test/dream.test.mjs`](../../test/dream.test.mjs), [`test/dream-regression.test.mjs`](../../test/dream-regression.test.mjs) |
| **样式层（CSS）** | `src/styles/index.css`, `src/styles/base/tokens.css`, `src/styles/base/buttons.css`, `src/styles/base/forms.css`, `src/styles/base/pills.css`, `src/styles/base/surfaces.css`, `src/styles/base/icons.css`, `src/styles/base/controls.css`, `src/styles/base/motion.css`, `src/styles/views/dashboard.css`, `src/styles/views/dashboard-cards.css`, `src/styles/views/editor.css`, `src/styles/views/keyword.css`, `src/styles/views/record-views.css`, `src/styles/views/fractal-board.css`, `src/styles/views/settings.css`, `src/styles/views/modals.css`, `src/styles/views/conversation.css`, `src/styles/views/workbench.css`, `src/styles/views/reply-inbox.css`, `src/styles/views/review.css`, `src/styles/views/memory-board.css`, `src/styles/views/memory-graph.css` | `index.css` 导入入口、`base/*` 原子控件与 `--ad-*` token、`views/*` 按容器作用域隔离、`base/motion.css` 失焦与降级动效 | [`design-language-and-ui.md`](design-language-and-ui.md) | 部署体积 check + Obsidian 明暗宽窄屏实机回归 |
| **国际化（i18n）** | `src/i18n.js`, `src/locales/en.js`, `src/locales/en/dashboard.js`, `src/locales/en/dialogs.js`, `src/locales/en/editor.js`, `src/locales/en/main.js`, `src/locales/en/menubar.js`, `src/locales/en/runtime.js`, `src/locales/en/settings.js`, `src/locales/en/view.js`, `src/locales/en/writers.js`, `src/locales/zh-TW.js`, `src/locales/zh-TW-memory.js` | gettext 中文键与自定义语言包、`en/*.js` 分片、`zh-TW.js` 繁體词表及 `menubar.swift` 联动 | [`ui-language.md`](ui-language.md) | [`test/i18n.test.mjs`](../../test/i18n.test.mjs), [`test/errors-i18n.test.mjs`](../../test/errors-i18n.test.mjs) |

## 4. 跨宿主契约与持久化目录（Obsidian / Outline Journal / 螺旋日程）

- **公共插件 API（`this.api`，`version: 1`）**：在 `src/main.js` 挂载并在 `onunload` 清理，面向 Outline Journal（`outline-journal-app`）、螺旋日程及内部子系统提供稳定契约：
  - 文本与标识符：`taskMention`, `mentionOptions`, `stripTaskMention`, `mentionSuggestions`, `aiRecordGroups`, `makeBlockId`, `readableSlug`
  - 委派、快照与状态控制：`delegate`, `getSessions`, `getSnapshot`, `applyCommand`, `subscribe`, `setPinned`, `setNowGroupBy`, `isLocalTrackingEnabled`, `setLocalTrackingEnabled`, `openSession`
  - 镜像块与上下文内核：`resolveMirrorLine`, `updateMirrorBlock`, `contextCore`, `clientBridge`
- **宿主能力与本地追踪适配（`src/host-bridge.js` / `src/client-bridge.js`）**：
  - `app.hostBridge.managesPluginUpdates` 为 `true` 时，宿主管理更新。Agent Deck 不注册检查命令和计时器，并隐藏关于页的检查控件和仪表盘更新条。未声明该能力的 Obsidian 继续使用自身的更新功能。
  - 支持宿主注入 `app.hostBridge`（`openPath`, `openExternal`, `writeClipboard`, `pickFolder`, `showSaveDialog`）与 `app.localTracking` 开关，经 [`src/host-bridge.js`](../../src/host-bridge.js) 识别 `.obsidian`/`.outline-journal`（`vaultConfigDir`）、`isDesktopHost`、`createHostCapabilities` 与跨 realm 守卫（`isMarkdownView` / `isVaultFile` / `isVaultFolder`），严禁裸调剪贴板、`window.open`、`require("electron")` 或写 `innerHTML`。
  - 关闭 `localTracking` 时取消挂起写入并阻断 `UsageStore.save`/`saveSync` 写空 `usage.json`，停用后台扫描、目录 Watcher 与自动日记，保留磁盘历史与 `@agent` 委派能力。
- **螺旋日程协同**：共享 `journalPolicy`（`getOwnJournalPolicy` / `applySharedJournalPolicy` / `shared:journal-policy-changed`）及 `primaryAgents()` / `agentEnabled()` / `spiralUsageSnapshot()`（均带重载窗口空防护；`spiralUsageSnapshot()` 统一将内部基于 `dayCutoff` 偏移的 `segs` 还原为以自然日零点为原点的分钟坐标并跳过 `imported === "nautilus"` 历史天）。
- **Markdown 产物与持久化版本**：
  - 库内 Markdown 产物：`Agent Deck/记忆/*.md`、`Agent Deck/长期记忆.md`、`Agent Deck/记忆.base`、`Agent Deck/记忆/索引.md`、`Agent Deck/记忆/log.md`、`Agent Deck/派发/*.md`、`Agent Deck/任务/*.md`、`Agent Deck/工作台.md`、`Agent Deck/Answers/*.md`、`Agent Deck/done/已完成任务.md`、`技能/*.md`。
  - 持久化与版本：Vault `data.json`（仅留配置，`STORE_VERSION = 1`，含 `harnessesDetected.version` 对应 `HARNESS_DETECTION_VERSION = 5`）、`~/.agent-deck/state.sqlite`（`LOCAL_STATE_DB_VERSION = 1`，承接 `jobs`/`autoLogState`/`autoLogSeen`/`workbenchWaves`/`lastScan` 与增量解析缓存）、`usage.json`（`SUMMARY_VERSION = 3`）、回退 `~/.agent-deck/usage-cache.json.gz`（`USAGE_CACHE_VERSION = 34`）、`~/.agent-deck/index/*.json`（`INDEX_VERSION = 2`）与 `*.fts.sqlite`（`FTS_SCHEMA_VERSION = 4`，统一 `doc_meta` + FTS5）。详情见 [`data-and-markdown-contracts.md`](data-and-markdown-contracts.md)。

## 5. 二十一家内置 Agent 能力边界

插件内对话窗口只读查看与归档，不设续聊输入框；写入格式、短链、标题保护、块号清理与 token 让渡统一走公共规则。

| Agent | 读取来源 | 工作位置 | 桌面交接与续聊边界 |
| --- | --- | --- | --- |
| Claude Code | `~/.claude/projects` + Claude Desktop | 桌面、后台、终端 | 首轮后 `claude://resume` 打开桌面同一会话 |
| Codex | `~/.codex/sessions` / `state_*.sqlite` / `session_index.jsonl` / `.codex-global-state.{json,sqlite}` | 桌面、后台、终端 | 桌面走 `codex app-server`；按最新 `state_<N>.sqlite` 读 `threads.name` 并过滤 `first_user_message` 伪标题；`thread/start` 复用/创建 `projectId`；首轮后打开 `codex://threads/<id>` |
| DeepSeek Harness | `~/.dsh/sessions`（zstd） | 桌面、后台 | `dsh acp` 后台委派；`dsh://open` 唤起客户端并复制会话号（ACP 会话归「未分组」） |
| Antigravity | `~/.gemini/antigravity/brain` + `~/.gemini/antigravity-cli/brain` | 后台、终端 | 走官方 `agy --output-format stream-json`（Windows/长提示词切 `--input-format stream-json` `stdin`）、`--resume`、`agy -i`；**严禁 `agy acp`**；IDE 会话唤起桌面并复制会话号 |
| OpenCode | `~/.local/share/opencode/opencode.db` | 桌面、后台、终端 | `opencode-cli acp` 共用 `opencode.db`；打开桌面后手动选会话 |
| Hermes Agent | `$HERMES_HOME/state.db`（含 `profiles/*/state.db`） | 后台、终端 | `hermes-acp` 后台委派或终端 `hermes`；跳过 `hidden=1`，保留 `active=1 OR compacted=1` |
| MiniMax Code | `$MINIMAX_DATA_DIR/v2/sqlite/runtime-state.sqlite` | 桌面、后台、终端 | 桌面与 `mcode` 共用 v2 SQLite（跳过 `visibility='hidden'`）；支持 `mcode acp`、终端续聊与 `minimax-cn://open` |
| 千问办公（QwenWork） | `~/.qwenworkcn/.harness/*/qwenwork/qwenwork.db` + `~/.qwenworkcn/projects/*/*.jsonl` | 桌面（仅追踪） | 无非交互委派接口（`trackingOnly: true`）；旧 JSONL 缺 usage 不估算；适配器剥除引擎注入前缀；唤起 `qwenwork-cn://` |
| Qoder | `~/.qoder/projects` / 桌面 `main.sqlite` | 桌面、后台、终端 | CLI 与桌面 SQLite 不互通；后台走 `qodercli`（`-r` 续聊），桌面复制交接 |
| TeleAgent | `SUPER_AGENT_APP_DATA_DIR` / `%LOCALAPPDATA%\TeleAgent` / `~/.local/share/TeleAgent` `users/*/teleagent.db` | 桌面（填入/复制） | `trackingOnly: true`；支持 Windows UIA / Linux `xdotool` 填入（不自动提交，回读确认）；剥除附件绝对路径；唤起 `teleai-cowork://` |
| WorkBuddy | `~/.workbuddy/projects` / `workbuddy.db` | 桌面、终端 | 仅支持中国版；桌面复制等待粘贴，终端 `codebuddy` 与桌面不互通；无后台执行 |
| Cursor | `~/.agent-deck/cursor-events/*.jsonl`（Hooks `v2`）+ SQLite 元数据 | 桌面、后台 | 安装 `~/.cursor/hooks.json` 后生效（早退前绑定 `parentSid`）；有 `agent` CLI 走 `agent acp` 与同 `sid` 续聊，否则回退复制并唤起 `cursor://` |
| Trae（CN / 国际） | `~/.agent-deck/trae-events/*.jsonl`（Hooks `version: 1`） | 桌面、后台 | **绝不解密** `database.db`；有 `traecli` 走 `traecli acp serve`（`continueRequiresAcp: true`），否则回退 `cn.trae.app` / `trae-cn://` |
| Grok Bot | `~/Library/Application Support/Grok Bot/sand-client-persistence/*.blob` | 桌面（仅追踪） | 按 `grokBotTrackedBotIds` 过滤；无本地 token 记 `0`/未提供；打开 `grokbot://` |
| T3 Code | `$T3_DATA_DIR/statev2.sqlite`（回退 `state.sqlite`） | 桌面、后台 | 只读投影表提取 `delegatedOwners`（解码 `:native-thread:`、过滤占位符）全局去重底层会话；支持 `t3 thread start/send` 委派与 `t3code://` |
| Cindy | Electron `userData`（`Cindy`/`CindyGlobal`/`xdt-maker`）`cindy-*.db` | 桌面（仅追踪） | `continueInApp: false`；剥离 `New Maker` 与内部动作、`turnUsageDetails` 防重复计费；接入 `delegatedOwners` 去重；`openExternalAsync("cindy://session/<id>")` |
| Orca | Electron `userData`（`orca`）`agent-session-domain.db` | 桌面（仅追踪） | `continueInApp: false`；兼容 `location.workspaceId`、排除 `reasoning`、内容时间戳防心跳空刷；经 `orcaDelegatedSids` 接入 `delegatedOwners`；唤起 `orca://` |
| Muse | `~/Library/Caches/ConversationCache/*.json` | 桌面（仅追踪） | 按 `museTrackedIds`（上限 5）追踪；`museTrackProactive` 默认关（过滤主动推送）；无本地 token 记 `0`/未提供；唤起 `hatch://` |
| Kimi Code | `~/.kimi-code/sessions/<wsHash>/<sessionId>/`（v1.5 / v2 `wire.jsonl`） | 桌面、后台 | 按轮去重 `step.end`/`usage.record` token；支持 `kimi acp` 后台委派、`EFFORTS.kimicode`、同会话续聊与 `kimi-code://` 回退 |
| 豆包工作（Doubao Work） | macOS/Windows `DoubaoWork` LevelDB | 桌面（仅追踪） | 多 Profile 按 `path.dirname#sid` 隔离；仅读元数据，**不解密**加密 `messages.db`；token 保留 `0`/未提供；唤起 `doubaowork://` |
| Gemini CLI | `~/.gemini/tmp/<projectSlug>/chats/session-*.jsonl` | 后台、终端 | 还原 `cwd`、剥离上下文前缀、统计 `input - cached` / `cached` / `output + thoughts`；支持 `gemini --acp` 与终端 `gemini --resume` |

## 6. 双平台、AGPL-3.0 开源隔离与验证边界

- **可选集成与开源隔离**：Outline Journal、螺旋日程、TODOseq、Telegram Companion、Bullet 折叠与个人主库路径必须运行时探测；`manifest.json` / `package.json` 描述不带冗余 `"Obsidian"`。
- **跨平台隔离热点**：
  - macOS 专属：`src/menubar.js` 限 `darwin`；`src/cli-env.js` 在 `darwin` 读 `scutil --proxy`、在 `win32` 读 `parseWindowsRegProxy()`。
  - Windows / Linux：`src/sqlite.js` 优先 `node:sqlite` 回退 `sqlite3` CLI；`src/security.js` `killChildProcess()` 先 `taskkill /PID <pid> /T /F` 清理 `.cmd` 子孙树；`src/platform.js` 统一路径与原子写；`src/terminals.js` 覆盖双端终端（Windows 含 WSL tmux、PowerShell UTF-8 BOM）；TeleAgent 交接按平台分流 `src/teleagent-dispatch.js`（Win UIA）与 `src/teleagent-dispatch-linux.js`（`xdotool` + 可选 `src/native/treeland-activate.c`）。
- **公开安装**：社区市场与手动安装共用 3 份发布产物，`npm run check:deploy` 逐字核对内嵌脚本与独立产物；当前交付基线与未测空白见 [交接记录](../task-workflow.zh-CN.md)。
