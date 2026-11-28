# Agent Deck · 开发与交接原则

## 源码边界与隔离
- **唯一正本**：`src/`（含 `src/context-core/`、`src/locales/`、`src/styles/`、`src/menubar.swift`、`src/native/`）；严禁直接修改 4 份构建产物 `main.js`、`styles.css`、`scripts/memory-query.mjs`、`scripts/memory-mcp.mjs` 或 Vault `.obsidian/plugins/agent-deck/`。
- **Apache-2.0 公开隔离**：遵循 [`LICENSE`](LICENSE) / [`NOTICE`](NOTICE)；Magpie、Multica、螺旋日程、Telegram Companion 与个人主库路径只做运行时探测的可选集成。
- **README 原则**：[`README.md`](README.md) / [`README.zh-CN.md`](README.zh-CN.md) 只面向用户说明能力、安装依赖与限制；版本流水账留 [`CHANGELOG.md`](CHANGELOG.md)。

## 改什么 → 模块入口 → 必读 Spec

| 改动领域 | 主入口模块（详情见 [`architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md)） | 权威 Spec |
| --- | --- | --- |
| 跨平台底座、宿主桥与外部客户端桥 | `src/platform.js`, `src/host-bridge.js`, `src/client-bridge.js`, `src/main.js` | [`architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md) |
| 会话扫描、用量缓存与 21 家适配器 | `src/readers.js`, `src/usage-*.js`, `src/session-*.js`, `src/scan-coordinator.js`, `src/*-sessions.js` | [`architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md) · [`data-and-markdown-contracts.md`](docs/specs/data-and-markdown-contracts.md) |
| 委派上下文、Harness、Runner、终端与 ACP | `src/harness.js`, `src/delegation*.js`, `src/note-delegation.js`, `src/agent-registry.js`, `src/terminals.js`, `src/custom-acp.js` | [`context-protocol.zh-CN.md`](docs/specs/context-protocol.zh-CN.md) · [`acp-integration.zh-CN.md`](docs/specs/acp-integration.zh-CN.md) · [`information-flow.zh-CN.md`](docs/specs/information-flow.zh-CN.md) |
| 日记写入、结论总结、块号与回复信箱 | `src/journal*.js`, `src/autolog.js`, `src/sync.js`, `src/conclusion.js`, `src/note-updates.js`, `src/reply-*.js` | [`data-and-markdown-contracts.md`](docs/specs/data-and-markdown-contracts.md) |
| Dream 记忆、图谱、看板与纯 Node Context Core / MCP | `src/context-core/`, `src/dream*.js`, `src/memory-*.js` | [`context-protocol.zh-CN.md`](docs/specs/context-protocol.zh-CN.md) · [`data-and-markdown-contracts.md`](docs/specs/data-and-markdown-contracts.md) |
| 5 页设置、侧栏、编辑器、Dashboard 与样式 | `src/settings*.js`, `src/view.js`, `src/editor.js`, `src/dashboard*.js`, `src/styles/` | [`design-language-and-ui.md`](docs/specs/design-language-and-ui.md) |
| 三语文案、菜单栏与外部词表 | `src/i18n.js`, `src/locales/`, `src/menubar*.js`, `src/menubar.swift` | [`ui-language.md`](docs/specs/ui-language.md) |
| 历史硬坑与架构契约变更自检 | [`test/architecture-refactor.test.mjs`](test/architecture-refactor.test.mjs) | [`pitfalls-and-lessons.md`](docs/specs/pitfalls-and-lessons.md) · [`spec-change-template.md`](docs/specs/spec-change-template.md) |

## 核心不变式
1. **模块分层与零循环依赖**：`src/` 全图保持 **0 循环依赖**；`src/context-core/` 严禁引入 `obsidian`/`electron`/`@codemirror/*`/`i18n.js` 或引用 `app.*`；`src/context-core/index.js` 不重导出 `vault-ops.js` 以守住 `main.js <= 3.8 MB` 预算；增删/重命名 `src/` 文件必须同步 [`architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md)（由 [`architecture-refactor.test.mjs`](test/architecture-refactor.test.mjs) 自动校验）。
2. **跨平台与宿主能力路由**：路径归一化、用户目录、原子落盘（`writeAtomicSync`）与 Node 探测统一走 [`src/platform.js`](src/platform.js)；剪贴板、打开文件/外链、目录选择、`.obsidian`/`.outline-journal` 配置目录与桌面宿主判断统一走 [`src/host-bridge.js`](src/host-bridge.js)（禁调裸 `navigator.clipboard`、`window.open` 或硬编码 `.obsidian`）；子进程统一走 [`src/security.js`](src/security.js)（`execCli`/`spawnCli`/`killChildProcess` + `windowsHide: true`）。
3. **笔记无损**：保留手写内容、代码块、会话链接与用户改过的 AI 标题（跳过空格压缩与前缀剥离）；模型调用不得占用按文件排队的写入锁（[`src/note-updates.js`](src/note-updates.js)）。
4. **适配器隔离**：客户端差异留在适配器层；写入格式、短链 `[🔗](url)`、块号清理、标题层（[`src/session-titles.js`](src/session-titles.js)）、统一聚合去重（`delegatedOwners`）与 token 让渡走公共统一规则。
5. **口径诚实与版本门禁**：缺失 token 与活跃耗时绝不估算；改动持久化、缓存、索引或外围脚本协议必须递增对应版本号——`STORE_VERSION=1`（`constants.js`）、`USAGE_CACHE_VERSION=27`（`usage-cache.js`）、`SUMMARY_VERSION=3`（`usage-store.js`）、`HARNESS_DETECTION_VERSION=5`（`harness-detect.js`）、`INDEX_VERSION=2`（`context-core/vault-index.js`）、`FTS_SCHEMA_VERSION=3`（`context-core/fts-index.js`）、`MEMORY_QUERY_ASSET_VERSION=10` & `MEMORY_MCP_ASSET_VERSION=9`（`constants.js` + `npm run build`）。
6. **注入口径、块号分类与隐私/记忆隔离**：注入走 [`src/harness.js`](src/harness.js) 的 `agentText`（去加粗/注释/零宽字符，代码块遮蔽，不动 `__`）；`^ad-*`/`^dsh-*` 注入前剥除，`^mem-*` 与 Obsidian 自动 6 位号永不剥除；AI 自动记录子树与 `Agent Deck/` 插件生成目录由 [`src/context-core/note-hygiene.js`](src/context-core/note-hygiene.js) 严格排除出全文检索与反链图，`private: true` 与排除目录硬拦截；`memory_propose` 仅落 `status: proposed` 并隔离于默认检索与 prompt 之外（需人工确认升格 `active`）。
7. **记忆库迁移与派发快照边界**：`settings.dream.store` 的 `text` / `files` 两种模式互斥，迁移由用户显式触发；`长期记忆.md` 只保留人工前言与生成区块，手写内容不得覆盖；派发载荷是「派发瞬间快照」，不是可回改的草稿。
8. **UI、样式与双语**：复用 [`src/styles/base/tokens.css`](src/styles/base/tokens.css) `--ad-*` 变量（样式只改 `src/styles/`，构建输出 `styles.css`），默认左对齐，设置页严格保持 5 页唯一入口（[`src/settings.js`](src/settings.js) + `src/settings-*.js`）；文案遵循 [`docs/specs/ui-language.md`](docs/specs/ui-language.md)（菜单栏同步 [`src/menubar.swift`](src/menubar.swift) 与 [`src/locales/en/menubar.js`](src/locales/en/menubar.js)）。
9. **测试规范**：禁止用 `node:vm`、`source.indexOf(...)` 源码切片或脆弱正则截断 `import` 拼装测试；需要加载带 Obsidian/CM6 依赖的源码时统一复用 [`test/helpers/load-plugin.mjs`](test/helpers/load-plugin.mjs) 或直接 `import` 拆分模块。
10. **双平台诚实**：`darwin` 专属能力（如 [`src/menubar.js`](src/menubar.js)）在 Windows 无报错降级；单平台实测绝不外推为双平台通过。

## 接手、验证与交接
- **入口**：[`docs/task-workflow.zh-CN.md`](docs/task-workflow.zh-CN.md) + [`docs/README.md`](docs/README.md) + [`docs/specs/architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md)。
- **标准门禁**：`npm test && npm run eval && npm run build && npm run check:deploy && git diff --check`（改动 Swift 时加跑 `swiftc -typecheck src/menubar.swift`）。
- **安装与重载**：`npm run install:plugin -- <Vault路径>`；Mac 热重载 `obsidian vault=马自立 plugin:reload id=agent-deck`。
- **交接**：同步受影响的 `docs/specs/*.md`、[`docs/task-workflow.zh-CN.md`](docs/task-workflow.zh-CN.md)（实测平台与未测空白）及 Linear `P-MAT-42`。未经确认不改版本号或打 tag。
