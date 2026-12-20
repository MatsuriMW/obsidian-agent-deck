# Agent Deck 文档导航

- [`../AGENTS.md`](../AGENTS.md)：源码边界、模块-Spec 快速路由、核心不变式与完整门禁命令。
- [`task-workflow.zh-CN.md`](task-workflow.zh-CN.md)：近期交付基线、当前未测空白与验证/安装命令（仓库安装脚本同步为库内 `README-交接.md`）。
- [`specs/architecture-and-boundaries.md`](specs/architecture-and-boundaries.md)：`src/` 全量模块目录树 × 分层依赖 DAG × 跨宿主 API（`plugin.api` / `clientBridge` / `app.hostBridge`）。

## 领域约束

按 [项目规则](../AGENTS.md) 选取任务涉及的条目。下表列出需要遵守的细则，后面的活契约表用于查找对应模块和 Spec。

| 领域 | 变更时核对 |
| --- | --- |
| 底座、宿主、平台 | Pure ESM JavaScript，插件 ES2020、Obsidian 最低 1.4.0、Electron / CodeMirror 6，CLI 与 stdio MCP 目标 Node 20，CI 用 Node 22，运行时依赖仅 `fzstd`。单文件默认上限 1250 行，`src/main.js` 650、`src/host-bridge.js` 320、`src/client-bridge.js` 360。 |
| 底座、宿主、平台 | `src/host-bridge.js` 统一剪贴板、外链、Electron、配置目录、`isDesktopHost(app)` 和跨 realm 守卫 `isMarkdownView`、`isVaultFile`、`isVaultFolder`。禁硬编码 `.obsidian`。环境走 `src/cli-env.js`，螺旋日程兼容走 `src/spiral-compat.js`。Outline Journal、螺旋日程、TODOseq、Telegram Companion、Bullet 折叠仅运行时探测。 |
| 底座、宿主、平台 | macOS / Windows 桌面全功能，Darwin 专属能力在 Windows 无错降级。Linux 保留基础降级和 Wayland 助手 `src/native/treeland-activate.c`，不再官方维护。`isDesktopOnly: false`，手机与平板限阅读和轻管理（日记折叠、状态、看板、记忆浏览、`todo4AI`），不承诺全机型。移动端通过构建期垫片无 Node 加载同步数据。 |
| 扫描、驱动、用量 | 22 类内置客户端和自定义 ACP 的日志、逐行解析、伪标题、心跳与去重差异归 `src/adapters/`、`src/agent-ingestors.js` 或读取适配层，`src/readers.js` 只协调扫描。核对 `delegatedOwners` 去重、历史范围、远程读取、Worker 与本地缓存。SQLite 优先 `node:sqlite`，回退 `sqlite3` CLI。 |
| 委派、Harness、终端 | 核对 `src/delegation*.js`、`src/staged-queue*.js`、`src/note-delegation.js`、`src/terminals.js`、`src/custom-acp.js` 的入口，跨 Agent 交接和按条共享遵守 Context 协议。 |
| 日记、结论、块号、回复 | 核对写入格式、手写区、会话归属及去重。UI 和编辑器通过 `src/outline.js`、`src/journal-child-executions.js` 写内部标记，禁止手写文法。标题经 `src/session-title-core.js`，禁直读 `menuBarAutoTitles[...]`。 |
| 记忆、CLI、MCP | 只有显式 `include_handoff=true` 可放行结构化交接子块及数据目录的 `Answers/`、`交接/`，仍须执行私密和排除规则。`memory_propose`、`handoff_propose` 遵守提案隔离。 |
| 记忆、CLI、MCP | `src/context-core/` 只可引入架构白名单内的内部模块。禁引用 `obsidian`、`electron`、`@codemirror/*`、`i18n.js`、`locales/*`，禁 `app.*`、DOM 全局、`eval()` 和 `new Function()`。`context-core/index.js` 不重导出 `vault-ops.js`。 |
| 设置、界面、样式 | 设置保持 5 页唯一入口。`UI_SUBLAYER_ALLOW` 约束共享原语与界面子目录的依赖方向。样式只改 `src/styles/base/` 或对应 `src/styles/views/`，复用 `--ad-*` 和容器查询，默认左对齐。`CSS_VIEW_SURFACES` 一一对应，`index.css` 只含完整且不重复的 `@import`。视觉检查走 `scripts/lint-design.mjs` 和 `.swiftlint.yml`，豁免写明 `-- <reason>`。 |
| 文案、菜单栏 | UI 使用 `t()` 字面量 key，同步 `zh`、`zh-TW`、`en` 和 Swift，兼容自定义语言包。Swift 只改 `src/menubar/*.swift` 分片，构建前由 `scripts/sync-menubar-swift.mjs` 合成并内联。 |
| 测试、门禁、文档 | esbuild 产物为 `main.js`（≤ 4.2 MiB）、`styles.css`（≤ 512 KiB）、`scripts/memory-query.mjs`、`scripts/memory-mcp.mjs`。保留 ESLint、架构与视觉检查、`node:test`、离线评测、部署检查、lefthook 和 macOS / Windows CI。门禁修改同步证明及属性测试。 |
| 测试、门禁、文档 | Spec 原地更新现行契约、不变量及原因，版本常量只在代码和架构规范维护。README 面向用户，历史入 CHANGELOG，交接仅保留近 3 版基线和未测空白。遵循 `checkDocBloat` 体积与段落上限、`checkWikiHygiene` 的中英文件配对及侧栏同步。Wiki 禁相对 `assets/` 路径，英文 README 链接 `.en` 页。 |
| 测试、门禁、文档 | `assets/` 不留孤立文件，新图 ≤ 800 KB。 |

## 1. 活契约（Living Specs — 改动对应模块必须同步）

| Spec 文档 | 负责范围 | 管辖源码模块（`src/`） |
| --- | --- | --- |
| [`specs/architecture-and-boundaries.md`](specs/architecture-and-boundaries.md) | 仓库目录树、分层 DAG、0 循环依赖、22 家 Agent 能力边界、跨宿主 API 与双平台验证口径 | 全 `src/` 模块索引、`src/main.js`、`src/kernel/`、`src/platform.js`、`src/host-bridge.js`、`src/client-bridge.js`、`src/scan-coordinator.js` |
| [`specs/architecture-progress.zh-CN.md`](specs/architecture-progress.zh-CN.md) | 会话写入许可、项目归属、扫描与缓存一致性、六项契约验收和构建顺序 | 项目归属、会话核验、扫描与 CI |
| [`specs/data-and-markdown-contracts.md`](specs/data-and-markdown-contracts.md) | 持久化版本、日记/任务写入、结论总结层、语义块号、回复信箱、Dashboard 口径与记忆存储/检索 | `src/constants.js`, `src/readers.js`, `src/local-state-db.js`, `src/drivers/`, `src/usage-*.js`, `src/journal*.js`, `src/conclusion.js`, `src/note-updates.js`, `src/autolog.js`, `src/sync.js`, `src/menubar-ipc.js`, `src/memory-*.js`, `src/dream*.js` |
| [`specs/context-protocol.zh-CN.md`](specs/context-protocol.zh-CN.md) | Obsidian 原生语法基线、软/硬锚点、OKF 映射、前稳后动预算、`entryMapMode`、纯 Node Context Core（CLI / MCP）与 9 家客户端 | `src/context-core/`, `src/harness.js`, `src/delegation.js`, `src/outline.js`, `src/memory-query-core.js` |
| [`specs/information-flow.zh-CN.md`](specs/information-flow.zh-CN.md) | 五大端到端信息流（派发、Prompt 装配、问答闭环、Dream 三路径、双链强弱信号）与代码落点 | 跨模块总览（`harness` / `delegation` / `autolog` / `dream` / `context-core` / `workbench` / `reply`） |
| [`specs/design-language-and-ui.md`](specs/design-language-and-ui.md) | `src/styles/` 三层级联（`base/` + `views/` 1:1 表面隔离）、`--ad-*` Token、默认左对齐、5 页设置与多视图硬约束 | `src/styles/`, `src/ui-reactive.js`, `src/ui/`（`ui-shared` 与 13 界面子目录）, `src/host-bridge.js` |
| [`specs/project-workbench-fusion-spec.zh-CN.md`](specs/project-workbench-fusion-spec.zh-CN.md) | 跨 Agent 项目管理与 Multi-Agent Workbench 融合规范（刻度尺、一键审批、字阶、海拔浮窗、专注批阅与实时进度） | `src/project-attention-model.js`, `src/project-task-*.js`, `src/project-rules.js`, `src/ui/project-attention-ruler.js`, `src/ui/project-board/`, `src/ui/sidebar/` |
| [`specs/ui-language.md`](specs/ui-language.md) | `t()` 写法、不翻译边界、自定义语言包查找（`vaultConfigDir`）与菜单栏多语言同步 | `src/i18n.js`, `src/locales/`, `src/menubar-state.js`, `src/menubar-ipc.js`, `src/menubar.js`, `src/menubar/*.swift` |
| [`specs/acp-integration.zh-CN.md`](specs/acp-integration.zh-CN.md) | 新 Agent 接入三原则、22 家 + 自定义 ACP 协议接口、CLI 与代理发现边界 | `src/drivers/`, `src/delegation-runners.js`, `src/custom-acp.js`, `src/agent-registry.js`, `src/cli-env.js`, `src/scan-coordinator.js`, `src/ui/settings/delegate.js`, `src/plugin-diagnostics.js` |
| [`specs/lint-formal-proofs.md`](specs/lint-formal-proofs.md) | 架构与设计门禁的形式化模型、DAG/双射/Parser 不变量定理及可执行 PBT 索引 | `scripts/lint-arch.mjs`, `scripts/lint-design.mjs`, `test/lint-properties-and-proofs.test.mjs` |
| [`specs/path-layer-formal-proofs.md`](specs/path-layer-formal-proofs.md) | 路径层、软链接 containment、移动端垫片、侧栏键名与大小写隐私定理（P1–P8）及 CE-1–CE-11 反例登记 | `src/platform.js`, `src/session-paths.js`, `src/project-folders.js`, `src/context-core/config.js`, `scripts/esbuild-mobile-shims.mjs`, `test/path-layer-properties.test.mjs` |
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
