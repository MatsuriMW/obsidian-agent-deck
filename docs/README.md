# Agent Deck 文档导航

- [`../AGENTS.md`](../AGENTS.md)：源码边界、模块-Spec 快速路由、核心不变式与完整门禁命令。
- [`task-workflow.zh-CN.md`](task-workflow.zh-CN.md)：近期交付基线、当前未测空白与验证/安装命令（仓库安装脚本同步为库内 `README-交接.md`）。
- [`specs/architecture-and-boundaries.md`](specs/architecture-and-boundaries.md)：`src/` 全量模块目录树 × 分层依赖 DAG × 跨宿主 API（`plugin.api` / `clientBridge` / `app.hostBridge`）。

## 1. 活契约（Living Specs — 改动对应模块必须同步）

| Spec 文档 | 负责范围 | 管辖源码模块（`src/`） |
| --- | --- | --- |
| [`specs/architecture-and-boundaries.md`](specs/architecture-and-boundaries.md) | 仓库目录树、分层 DAG、0 循环依赖、22 家 Agent 能力边界、跨宿主 API 与双平台验证口径 | 全 `src/` 模块索引、`src/main.js`、`src/kernel/`、`src/platform.js`、`src/host-bridge.js`、`src/client-bridge.js`、`src/scan-coordinator.js` |
| [`specs/data-and-markdown-contracts.md`](specs/data-and-markdown-contracts.md) | 持久化版本、日记/任务写入、结论总结层、语义块号、回复信箱、Dashboard 口径与记忆存储/检索 | `src/constants.js`, `src/readers.js`, `src/local-state-db.js`, `src/drivers/`, `src/usage-*.js`, `src/journal*.js`, `src/conclusion.js`, `src/note-updates.js`, `src/autolog.js`, `src/sync.js`, `src/menubar-ipc.js`, `src/memory-*.js`, `src/dream*.js` |
| [`specs/context-protocol.zh-CN.md`](specs/context-protocol.zh-CN.md) | Obsidian 原生语法基线、软/硬锚点、OKF 映射、前稳后动预算、`entryMapMode`、纯 Node Context Core（CLI / MCP）与 9 家客户端 | `src/context-core/`, `src/harness.js`, `src/delegation.js`, `src/outline.js`, `src/memory-query-core.js` |
| [`specs/information-flow.zh-CN.md`](specs/information-flow.zh-CN.md) | 五大端到端信息流（派发、Prompt 装配、问答闭环、Dream 三路径、双链强弱信号）与代码落点 | 跨模块总览（`harness` / `delegation` / `autolog` / `dream` / `context-core` / `workbench` / `reply`） |
| [`specs/design-language-and-ui.md`](specs/design-language-and-ui.md) | `src/styles/` 三层级联（`base/` + `views/` 1:1 表面隔离）、`--ad-*` Token、默认左对齐、5 页设置与多视图硬约束 | `src/styles/`, `src/ui-reactive.js`, `src/ui/`（`ui-shared` 与 13 界面子目录）, `src/host-bridge.js` |
| [`specs/project-workbench-fusion-spec.zh-CN.md`](specs/project-workbench-fusion-spec.zh-CN.md) | 跨 Agent 项目管理与 Multi-Agent Workbench 融合规范（刻度尺、一键审批、字阶、海拔浮窗、专注批阅与实时进度） | `src/project-attention-model.js`, `src/project-task-*.js`, `src/project-rules.js`, `src/ui/project-attention-ruler.js`, `src/ui/project-board/`, `src/ui/sidebar/` |
| [`specs/ui-language.md`](specs/ui-language.md) | `t()` 写法、不翻译边界、自定义语言包查找（`vaultConfigDir`）与菜单栏多语言同步 | `src/i18n.js`, `src/locales/`, `src/menubar-state.js`, `src/menubar-ipc.js`, `src/menubar.js`, `src/menubar/*.swift` |
| [`specs/acp-integration.zh-CN.md`](specs/acp-integration.zh-CN.md) | 新 Agent 接入三原则、22 家 + 自定义 ACP 协议接口、CLI 与代理发现边界 | `src/drivers/`, `src/delegation-runners.js`, `src/custom-acp.js`, `src/agent-registry.js`, `src/cli-env.js`, `src/scan-coordinator.js`, `src/ui/settings/delegate.js`, `src/plugin-diagnostics.js` |
| [`specs/lint-formal-proofs.md`](specs/lint-formal-proofs.md) | 架构与设计门禁的形式化模型、DAG/双射/Parser 不变量定理及可执行 PBT 索引 | `scripts/lint-arch.mjs`, `scripts/lint-design.mjs`, `test/lint-properties-and-proofs.test.mjs` |
| [`specs/memory-city-visualization-spec.zh-CN.md`](specs/memory-city-visualization-spec.zh-CN.md) | 记忆库 2.5D 全景地图可视化设计规范（设计定稿，待实施） | `src/ui/memory/memory-graph-view.js`, `src/memory-graph-data.js`, `src/ui/memory/memory-graph-renderer.js`, `src/ui/memory/memory-graph-drawer.js` |
| [`specs/pitfalls-and-lessons.md`](specs/pitfalls-and-lessons.md) | 运行时、SQLite FTS5、`status: proposed` 隔离、跨宿主、Chromium CSS 与测试避坑清单 | 全局（重点 `context-core` / `sqlite` / `host-bridge` / `styles` / `test/helpers/`） |
| [`specs/spec-change-template.md`](specs/spec-change-template.md) | 模块架构、契约、版本号与部署预算变更评审清单 | 改动模块或契约前必对 |

## 2. 愿景与演进路线图（Roadmaps & Drafts — `docs/roadmaps/`）

| 文档 | 定位 | 关联代码状态 |
| --- | --- | --- |
| [`roadmaps/vision-markdown-harness.zh-CN.md`](roadmaps/vision-markdown-harness.zh-CN.md) | **核心构想**：Markdown 即 Harness、结构优先、与 RAG 分野及红线 | 已落地映射见 `context-protocol.zh-CN.md` |
| [`roadmaps/harness-roadmap.zh-CN.md`](roadmaps/harness-roadmap.zh-CN.md) | **Milestone 路线图（v4）**：M0–M3 演进、并行轨道 W/A/T、止损线与自审记录 | M0–M1.3 已落地，M2/M3 按步推进 |
| [`roadmaps/teleagent-adapter.zh-CN.md`](roadmaps/teleagent-adapter.zh-CN.md) | **TeleAgent 接入方案**：本地 SQLite 实测表、填入派发与防误绑设计 | P0/P1 与 Linux/Win 派发已合入并完成模块化拆分 |
| [`roadmaps/fractal-boards-roadmap.md`](roadmaps/fractal-boards-roadmap.md) | **分形看板演进**：WorkFlowy 式原位看板、局部聚焦与镜像红线 | 一期见 `src/ui/fractal-board/` / `src/ui/memory/` / `src/workbench-note.js` |
| [`roadmaps/shared-memory.md`](roadmaps/shared-memory.md) | **共享记忆 v1 契约**：整份快照单向导出、最小 Git 提交与 Companion 联动 | 已落地于 `src/dream-sharing.js` |
| [`roadmaps/dream-shared-memory.md`](roadmaps/dream-shared-memory.md) | **按条共享方向草案**：`scope` / `audience` 发布层与撤销红线 | 已落地于 `src/context-core/shared-memory.js`（按条共享与 `--scope shared`） |

## 3. 用户文档（Wiki）

面向用户的中英双语教程与常见问题位于 `docs/wiki/`（含 [`wiki/_Sidebar.md`](wiki/_Sidebar.md)、[`wiki/Home.md`](wiki/Home.md)、[`wiki/Project-Management.md`](wiki/Project-Management.md) 等，由 `scripts/lint-arch.mjs` `checkWikiHygiene` 校验双语/侧栏/链接，经 `.github/workflows/sync-wiki.yml` 同步至 GitHub Wiki）。
