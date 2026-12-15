# Agent Deck · 项目规则与开发约定

## 项目目标（Goals）

-   **Markdown 为唯一正本**：收拢 22 类内置本地 AI 客户端 + 自定义 ACP CLI 会话到 Obsidian / Outline Journal 笔记库，让日记、大纲、任务与长期记忆以原生 Markdown 落盘（人可直接读、改、立刻生效），视图（表格 / 卡片 / 时间线 / 分形看板 / 图谱 / Base）皆为无损投影。
-   **Markdown 即 Harness（AI 上下文提供者）**：结构优先、检索兜底（大纲层级、双链、硬块号、OKF v0.2 元数据 + FTS5 兜底）；派发时按预算与入口地图低噪、可审阅、可溯源地供给上下文，并通过纯 Node Context Core（CLI / stdio MCP）向外部 Agent 开放。
-   **完整人机协作闭环**：从笔记或 `todo4AI` 待派发队列派活 → 追踪状态与 `❓/✍️` 问答 → 无损写回结论、活跃时段与真实用量 → Dreaming 提炼经人工确认的长期记忆并反哺下次派发。
-   **跨宿主与多平台稳健**：一套源码兼容 Obsidian 与 Outline Journal 桌面宿主，覆盖 macOS / Windows（Linux 桌面端不再官方维护，保留已有基础降级代码），保持 AGPL-3.0 公开开源卫生。

## 非目标（Non-Goals）

-   **不做替代客户端的内置聊天壳**：插件内对话窗口只做只读查看与归档，不提供续聊输入框；真实交互留在各 Agent 客户端 / CLI / 终端。
-   **不自造非 Obsidian 原生笔记语法**：正文严禁写入自定义引用语法、Dataview 查询或外部插件专有语法；机器侧锚点留在插件状态或 HTML 注释中，且内部任务块号（`^ad-*` 与各 Agent 语义任务号）注入前必剥离。
-   **不估算、不静默丢弃、不覆盖手写内容**：缺失的 token、模型与活跃耗时绝不估算，步骤数绝不换算为进度百分比；上下文裁剪或降级必须显式声明；永不覆盖手写正文、代码块、已有链接与用户修改过的 AI 标题。
-   **不以黑盒 RAG 取代结构与人工审阅**：不存储不可解释的相似度黑盒分数；AI 自动日志子树与 `Agent Deck/` 生成目录不回灌通用索引（`vault_find` / Dreaming），显式任务交接读取（`include_handoff=true`）可放行结构化交接子块与 `Agent Deck/Answers/` / `Agent Deck/交接/`；`private: true` / `excludedDirs` 硬隔离**严格高于溯源**（导出/共享时私密来源须脱敏）；外部 MCP 写入口（`memory_propose`、`handoff_propose`）仅落 append-only `status: proposed`，未经确认绝不进默认检索、自动注入、共享层或覆盖用户笔记。
-   **不破解加密本地库、桌面为主+移动端伴生、不引入重型栈**：`isDesktopOnly: false`（macOS / Windows 全功能；Android/iPad 平板与手机端仅定位为「阅读与轻管理伴生模式」——日记折叠、状态切换、看板、记忆浏览、`todo4AI`，依靠构建期零 Node 垫片安全加载同步数据，**不做全机型移动端适配承诺**；本地 AI 扫描、CLI/ACP 派发、SQLite/MCP 与 macOS 菜单栏仅桌面端执行）；严禁解密客户端加密数据库（如 Trae `database.db` / 豆包工作 `messages.db` 等 SQLCipher 加密库）；不引入 TypeScript 编译链或重型 UI 框架（React / Vue / Tailwind）；不把视频或超限媒体提交进 Git；不把可选伴生插件或个人路径设为硬依赖。

## 技术栈（Technology Stack）

-   **核心语言与宿主**：Pure ESM JavaScript（`"type": "module"`，无 TypeScript，插件目标 ES2020，CLI/MCP 目标 Node 20，CI 运行于 Node 22），运行于 Obsidian（`minAppVersion: 1.4.0`，Desktop / Mobile 伴生，Electron / CodeMirror 6）及 Outline Journal；唯一 npm 运行时依赖为 `fzstd`。
-   **原生与检索引擎**：macOS 菜单栏助手源码为分片 Swift（`src/menubar/*.swift`，构建前经 `scripts/sync-menubar-swift.mjs` 合并生成 `src/menubar.swift` 并内联打包），Linux Wayland 窗口助手为 C（`src/native/treeland-activate.c`）；本地检索引擎优先内置 `node:sqlite`（回退 `sqlite3` CLI），`src/context-core/` 实现零宿主依赖 FTS5 索引、CLI（`scripts/memory-query.mjs`）与 stdio MCP（`scripts/memory-mcp.mjs`）。
-   **样式与国际化**：原生 CSS（`src/styles/`，`--ad-*` token + container queries）；内置 gettext 风格三语（`zh` / `zh-TW` / `en`）与自定义语言包。
-   **构建与门禁**：`esbuild` 四路构建（`main.js`、`styles.css`、`scripts/memory-query.mjs`、`scripts/memory-mcp.mjs`）；必选门禁含 ESLint、AST 架构/文档/视觉门禁（`scripts/lint-arch.mjs`、`scripts/lint-design.mjs`、`.swiftlint.yml`）、`node:test`、离线 Context 评测、`check-deploy`、`lefthook` 与双端 CI（`macos` / `windows-latest`）。

## 工程规范与约束（Conventions）

-   **源码边界与开源隔离**：`src/`（含 `kernel/`、`drivers/`、`adapters/`、`ui/`、`context-core/`、`locales/`、`menubar/`、`styles/`、`native/`）为唯一正本，禁止直改 4 份构建产物、`src/menubar.swift`（合成文件）或 Vault 内已装文件；遵循 `LICENSE` / `NOTICE`，`src/` 禁个人路径/私库名；配套插件（Outline Journal、螺旋日程、TODOseq、Telegram Companion、Bullet 折叠）仅运行时可选探测；`README.md` 面向用户，版本流水账留 `CHANGELOG.md`。
-   **架构分层与体量红线**：

    -   `src/` 严格 **0 循环依赖**，L0 叶子禁引内部模块，任意模块禁反引 L5 入口 `src/main.js`，遵守单文件行数上限（默认 `1250` 行，`src/main.js <= 650`、`src/host-bridge.js <= 320`、`src/client-bridge.js <= 360`），增删或重命名 `src/` 须同步 `architecture-and-boundaries.md` 并保持全 `docs/specs/*.md` 零幽灵路径。
    -   `src/ui/` 4 共享原语（`ui-shared`）与 13 界面子目录受 `UI_SUBLAYER_ALLOW` DAG 约束，`src/styles/` 受 `CSS_VIEW_SURFACES` 1:1 归属与 `index.css` 双射门禁约束；外部禁直引 `src/drivers/<agent>.js`（经 `src/drivers/index.js`），表现/入口层（除 `src/ui/settings/`）禁直引 `drivers/`/`adapters/` 且后者禁反引 `ui/`；UI/编辑器层禁手写内部文法注释标记（经 `src/outline.js` / `src/journal-child-executions.js`），会话展示标题统一走 `src/session-title-core.js`（禁直读 `menuBarAutoTitles[...]`）。
    -   `src/context-core/` 严禁引入 `obsidian`/`electron`/`@codemirror/*`/`i18n.js`/`locales/*`、出现 `app.*`/DOM 全局或 `eval()`/`new Function()`，仅允许白名单 6 份内部模块；全 `src/` 禁 `vm`/`node:vm`、`context-core/index.js` 不重导出 `vault-ops.js` 以守 `main.js <= 4.2 MiB`、`styles.css <= 512 KiB`。
-   **根因归属与反热修**：

    -   **按路由落层（只修根因、不扩大无关改动面，模块入口见下表）**：单个客户端的日志格式/逐行解析/伪标题/心跳噪声/去重差异收口在 `src/adapters/*`、`src/agent-ingestors.js` 或读取适配层（`src/readers.js` 仅作扫描协调与门面）；跨客户端共享语义改公共层；宿主/平台/进程/伴生兼容收口在 `src/host-bridge.js`、`src/platform.js`、`src/security.js` / `src/cli-env.js`、`src/spiral-compat.js`；样式修复归入 `src/styles/base/*.css` 或对应 `src/styles/views/*.css`。
    -   **禁止症状式热修**：`src/main.js`（L5）与视图/控制器层（`src/ui/*`、`src/menubar*.js`）只消费 `AGENTS` 注册表与下层规范化结果，禁止在上层按客户端名写 `if` 特判、对下游数据做二次清洗、跨处复制规则、或用 `setTimeout`/裸样式覆写掩盖状态与样式根因（定时器走 `ManagedTimers`）。
    -   **兼容出口与测试落位**：确因上游客户端或宿主缺陷需留临时兼容分支时，须收口在对应适配器/桥接模块并注明触发与移除条件；修复须在根因所属层补回归测试并从正常入口验证。
-   **跨平台、跨宿主与安全路由**：路径/原子写/Node 探测走 `src/platform.js`；剪贴板、外链、配置目录（禁硬编码 `.obsidian`）、Electron 访问、跨 realm 守卫（`isMarkdownView`/`isVaultFile`/`isVaultFolder`）与 `isDesktopHost(app)` 走 `src/host-bridge.js`；禁裸 `innerHTML`/`outerHTML`/`insertAdjacentHTML`；子进程走 `src/security.js`（Windows 带 `windowsHide: true`）；`src/main.js` 的 `setInterval` 走 `this.registerInterval(...)`；主包新增 `node:*` 依赖或导出须同步 `scripts/esbuild-mobile-shims.mjs`；`darwin` 专属能力在 Windows 无错降级，单平台实测绝不外推双平台通过。
-   **数据、记忆与版本门禁**：笔记无损，模型等待必须在写锁（`src/note-updates.js`）外执行；写入格式、`delegatedOwners` 去重、内部块号（`^ad-*` 剥离、`^mem-*`/6 位号保留）、AI 日志屏蔽与 `status: proposed` 隔离遵循 `data-and-markdown-contracts.md` 与 `context-protocol.zh-CN.md`（规则服务于真实工作流闭环，跨 Agent 任务交接与按条共享发布按协议执行）。改动持久化/缓存/索引/脚本/跨端协议须递增对应版本常量并同步 `architecture-and-boundaries.md`。
-   **UI、视觉门禁、三语与资产**：样式仅改 `src/styles/`（复用 `--ad-*` token，默认左对齐），`index.css` 仅含 `@import`；视觉规则走 `scripts/lint-design.mjs` 与 `.swiftlint.yml`（豁免须写 `-- <reason>`）；设置页保持 5 页唯一入口；UI 文案走 `t()` 字面量 key（三语与 `src/menubar/*.swift` 同步）；`assets/` 禁孤岛/视频且新图 `<= 800 KB`。
-   **测试规范**：禁止 `node:vm`、`source.indexOf` 源码切片或正则截断 `import`；复用 `test/helpers/load-plugin.mjs` 或直接 `import`；所有 `test/*.test.mjs` 必须在 `scripts/run-tests.mjs` 注册。
-   **文档与 Wiki 门禁**：Spec 原地覆盖旧表述不追加历史流水账，只记现行契约、不变量与 WHY；版本号只在代码与 `architecture-and-boundaries.md` 单点维护；`docs/task-workflow.zh-CN.md` 只留近 3 版基线与未测空白；文档体积与单段长度受 `checkDocBloat` 约束，`docs/wiki/` 受 `checkWikiHygiene` 约束（中英 `*.md`/`*.en.md` 成对、`_Sidebar.md` 同步、禁相对 `assets/` 路径、英文 `README.md` 链 `.en` 页）。

## 改什么 → 模块入口 → 必读 Spec

| 改动领域 | 主入口模块（全量索引见 `architecture-and-boundaries.md`） | 权威 Spec |
| --- | --- | --- |
| 底座、宿主桥与跨端 API | `src/kernel/*`, `src/platform.js`, `src/host-bridge.js`, `src/client-bridge.js`, `src/main.js` | `architecture-and-boundaries.md` |
| 会话扫描、用量与 22 家驱动 | `src/readers.js`, `src/local-state-db.js`, `src/remote-ssh-*.js`, `src/scan-worker*.js`, `src/custom-tracking.js`, `src/history-scope.js`, `src/usage-*.js`, `src/session-*.js`, `src/scan-coordinator.js`, `src/agent-ingestors.js`, `src/drivers/*`, `src/adapters/*` | `architecture-and-boundaries.md` · `data-and-markdown-contracts.md` |
| 委派、Harness、终端与 ACP | `src/harness.js`, `src/delegation*.js`, `src/staged-queue*.js`, `src/note-delegation.js`, `src/agent-registry.js`, `src/terminals.js`, `src/custom-acp.js` | `context-protocol.zh-CN.md` · `acp-integration.zh-CN.md` · `information-flow.zh-CN.md` |
| 日记、结论、块号与回复信箱 | `src/journal*.js`, `src/spiral-compat.js`, `src/autolog.js`, `src/sync.js`, `src/conclusion.js`, `src/note-updates.js`, `src/reply-*.js` | `data-and-markdown-contracts.md` |
| Dream 记忆、图谱与纯 Node MCP/CLI | `src/context-core/`, `src/dream*.js`, `src/memory-*.js` | `context-protocol.zh-CN.md` · `data-and-markdown-contracts.md` · `memory-city-visualization-spec.zh-CN.md` |
| 5 页设置、项目看板、界面与样式 | `src/project-task-*.js`, `src/project-attention-model.js`, `src/project-rules.js`, `src/project-route.js`, `src/ui-reactive.js`, `src/ui/*`（`ui-shared` + 13 子目录）, `src/styles/`, `scripts/lint-design.mjs` | `design-language-and-ui.md` · `project-workbench-fusion-spec.zh-CN.md` |
| 文案、三语与 macOS 菜单栏 | `src/i18n.js`, `src/locales/`, `src/menubar*.js`, `src/menubar/*.swift` | `ui-language.md` |
| 避坑记录、证明与变更自检 | `scripts/lint-arch.mjs`, `scripts/lint-design.mjs`, `test/architecture-refactor.test.mjs`, `test/design-lint.test.mjs`, `test/lint-properties-and-proofs.test.mjs`, `test/protocol-golden.test.mjs` | `pitfalls-and-lessons.md` · `lint-formal-proofs.md` · `spec-change-template.md` |

## 验证、安装与交接

-   **标准门禁**：`npm run lint && npm test && npm run eval && npm run build && npm run check:deploy && git diff --check`（改动 Swift 加跑 `swiftc -typecheck src/menubar.swift` 与 `swiftlint lint src/menubar.swift`）。
-   **安装与重载**：`npm run install:plugin -- <Vault路径>`；Obsidian CLI 热重载 `obsidian vault=<Vault名> plugin:reload id=agent-deck`。
-   **交接**：同步受影响 Spec 与 `docs/task-workflow.zh-CN.md`（实测平台与未测空白）；未经确认不改版本号或打 tag。
