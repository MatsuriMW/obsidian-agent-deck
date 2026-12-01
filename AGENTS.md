# Agent Deck · 开发与交接原则

## 源码边界与隔离
- **唯一正本**：`src/`（含 `src/context-core/`、`src/locales/`、`src/styles/`、`src/menubar.swift`、`src/native/`）；禁止直接修改 4 份构建产物 `main.js`、`styles.css`、`scripts/memory-query.mjs`、`scripts/memory-mcp.mjs` 或 Vault 内已装文件。
- **Apache-2.0 隔离 & README**：遵循 [`LICENSE`](LICENSE) / [`NOTICE`](NOTICE)；Magpie、Multica、螺旋日程、Telegram Companion 与个人主库只做运行时可选探测。[`README.md`](README.md) / [`README.zh-CN.md`](README.zh-CN.md) 仅面向用户，版本流水账留 [`CHANGELOG.md`](CHANGELOG.md)。

## 修复的代码归属

- 沿出现问题的入口找到负责该行为的现有模块。修复和热修都优先改这个模块。客户端和宿主差异分别留在对应适配器和宿主桥。共享行为需要改变时，在对应的共享模块修改。
- `src/main.js` 负责装配和薄委派。单视图的样式修复归入对应视图样式文件。`npm run lint:arch` 检查 `src/styles/index.css` 只包含 `@import` 和注释。
- 临时兼容分支放在负责该行为的模块内，注明触发条件和移除条件。从出现问题的正常入口验证修复。

## 改什么 → 模块入口 → 必读 Spec

| 改动领域 | 主入口模块（全量索引见 [`architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md)） | 权威 Spec |
| --- | --- | --- |
| 底座、宿主桥与跨端 API | `src/platform.js`, `src/host-bridge.js`, `src/client-bridge.js`, `src/main.js` | [`architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md) |
| 会话扫描、用量与 21 家适配器 | `src/readers.js`, `src/usage-*.js`, `src/session-*.js`, `src/scan-coordinator.js`, `src/adapters/*` | [`architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md) · [`data-and-markdown-contracts.md`](docs/specs/data-and-markdown-contracts.md) |
| 委派、Harness、终端与 ACP | `src/harness.js`, `src/delegation*.js`, `src/note-delegation.js`, `src/agent-registry.js`, `src/terminals.js`, `src/custom-acp.js` | [`context-protocol.zh-CN.md`](docs/specs/context-protocol.zh-CN.md) · [`acp-integration.zh-CN.md`](docs/specs/acp-integration.zh-CN.md) · [`information-flow.zh-CN.md`](docs/specs/information-flow.zh-CN.md) |
| 日记、结论、块号与回复信箱 | `src/journal*.js`, `src/autolog.js`, `src/sync.js`, `src/conclusion.js`, `src/note-updates.js`, `src/reply-*.js` | [`data-and-markdown-contracts.md`](docs/specs/data-and-markdown-contracts.md) |
| Dream 记忆、图谱与纯 Node MCP/CLI | `src/context-core/`, `src/dream*.js`, `src/memory-*.js` | [`context-protocol.zh-CN.md`](docs/specs/context-protocol.zh-CN.md) · [`data-and-markdown-contracts.md`](docs/specs/data-and-markdown-contracts.md) |
| 5 页设置、侧栏、编辑器与样式 | `src/settings.js`, `src/settings/*`, `src/view.js`, `src/editor.js`, `src/dashboard*.js`, `src/styles/` | [`design-language-and-ui.md`](docs/specs/design-language-and-ui.md) |
| 文案、三语与 macOS 菜单栏 | `src/i18n.js`, `src/locales/`, `src/menubar*.js`, `src/menubar.swift` | [`ui-language.md`](docs/specs/ui-language.md) |
| 避坑记录与变更自检 | [`test/architecture-refactor.test.mjs`](test/architecture-refactor.test.mjs) | [`pitfalls-and-lessons.md`](docs/specs/pitfalls-and-lessons.md) · [`spec-change-template.md`](docs/specs/spec-change-template.md) |

## 核心不变式
1. **分层与零循环**：`src/` 保持 **0 循环依赖**；`src/context-core/` 严禁引入 `obsidian`/`electron`/`@codemirror/*`/`i18n.js` 或出现 `app.*`；`context-core/index.js` 不重导出 `vault-ops.js` 以守 `main.js <= 3.8 MB`；增删 `src/` 文件同步 [`architecture-and-boundaries.md`](docs/specs/architecture-and-boundaries.md)（测试强校验）。
2. **跨平台与宿主路由**：路径、原子写（`writeAtomicSync`）与 Node 探测走 [`src/platform.js`](src/platform.js)；剪贴板、外链/路径、配置目录（`.obsidian`/`.outline-journal`）、跨 realm 视图/文件守卫（`isMarkdownView`/`isVaultFile`/`isVaultFolder`）与桌面宿主判断走 [`src/host-bridge.js`](src/host-bridge.js)（由 `eslint.config.mjs` 禁止裸调 `navigator.clipboard`/`window.open`/`require("electron")`/写 `innerHTML`/`instanceof MarkdownView`/硬编码 `.obsidian`）；子进程走 [`src/security.js`](src/security.js)（`windowsHide: true`）。
3. **笔记无损**：保留手写内容、代码块、会话链接与用户改过的 AI 标题；模型等待不得占用按文件排队的写锁（[`src/note-updates.js`](src/note-updates.js)）。
4. **适配器隔离**：客户端差异留适配器层；写入格式、`[🔗](url)`、块号清理、原生标题与占位过滤（[`src/session-paths.js`](src/session-paths.js) / [`src/readers.js`](src/readers.js)，无标题 LLM 兜底在 [`src/session-titles.js`](src/session-titles.js)）、`delegatedOwners` 去重与 token 让渡走公共规则。
5. **口径诚实与版本门禁**：缺失 token 与活跃耗时绝不估算；改动持久化/缓存/索引/脚本协议须递增对应版本常量（当前值见 [`data-and-markdown-contracts.md`](docs/specs/data-and-markdown-contracts.md)）：`STORE_VERSION`、`MEMORY_QUERY_ASSET_VERSION`、`MEMORY_MCP_ASSET_VERSION`（`constants.js` + `npm run build`）、`USAGE_CACHE_VERSION`（`usage-cache.js`）、`SUMMARY_VERSION`（`usage-store.js`）、`HARNESS_DETECTION_VERSION`（`harness-detect.js`）、`INDEX_VERSION`（`context-core/vault-index.js`）、`FTS_SCHEMA_VERSION`（`context-core/fts-index.js`）。
6. **注入、块号与隐私隔离**：注入过 `agentText`（遮蔽代码块，不动 `__`）；`^ad-*`/`^dsh-*` 剥除，`^mem-*` 与 6 位号永不剥除；[`src/context-core/note-hygiene.js`](src/context-core/note-hygiene.js) 排除 AI 记录子树与 `Agent Deck/` 生成目录；`private: true` 硬拦截；`memory_propose` 仅落 `status: proposed` 并隔离于默认检索与 prompt 之外。
7. **记忆迁移与派发快照**：`dream.store` 的 `text`/`files` 互斥；`长期记忆.md` 不覆盖人工前言；派发载荷为派发瞬间快照。
8. **UI、样式与三语**：样式仅改 `src/styles/`（复用 `--ad-*`），默认左对齐，设置页保持 5 页唯一入口（[`src/settings.js`](src/settings.js) + `src/settings/*.js`）；三语与 [`src/menubar.swift`](src/menubar.swift) / [`src/locales/en/menubar.js`](src/locales/en/menubar.js) 同步。
9. **测试规范**：禁止 `node:vm`、`source.indexOf` 源码切片或正则截断 `import`；需加载带 Obsidian/CM6 模块时复用 [`test/helpers/load-plugin.mjs`](test/helpers/load-plugin.mjs) 或直接 `import`。
10. **双平台诚实**：`darwin` 专属能力在 Windows 无报错降级；单平台实测绝不外推为双平台通过。
11. **媒体资产防膨胀**：`assets/` 严禁无引用孤岛文件、严禁视频文件、新图严格 `<= 800 KB`（大演示视频/录屏一律上传 GitHub Releases 并在文档引用，不进 Git 仓库）；由 [`scripts/lint-arch.mjs`](scripts/lint-arch.mjs)、[`scripts/check-staged-assets.mjs`](scripts/check-staged-assets.mjs) 与 [`lefthook.yml`](lefthook.yml) 门禁强制拦截。

## 接手、验证与交接
- **标准门禁**：`npm run lint && npm test && npm run eval && npm run build && npm run check:deploy && git diff --check`（改动 Swift 加跑 `swiftc -typecheck src/menubar.swift` 与 `swiftlint lint src/menubar.swift`；`eslint.config.mjs`、`scripts/lint-arch.mjs` 与 `test/protocol-golden.test.mjs` 自动守卫分层、宿主桥、多端协议与版本文档同步）。
- **安装与重载**：`npm run install:plugin -- <Vault路径>`；Mac 热重载 `obsidian vault=马自立 plugin:reload id=agent-deck`。
- **交接**：同步受影响 Spec、[`docs/task-workflow.zh-CN.md`](docs/task-workflow.zh-CN.md)（实测平台与未测空白）及 Linear `P-MAT-42`；未经确认不改版本号或打 tag。
