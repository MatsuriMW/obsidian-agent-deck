# Agent Deck · 项目规则

## 项目目标（Goals）

在 Obsidian 与 Outline Journal 中，用原生 Markdown 贯通笔记或 `todo4AI` 派发、追踪问答、结论写回、人工确认记忆与下一次派发。Markdown 是唯一正本，视图无损投影。上下文优先用大纲、双链、块号和 OKF，FTS5 兜底，按预算和入口地图提供可审阅、可溯源的材料。

## 非目标（Non-Goals）

对话窗口只读和归档，续聊留给客户端。不以黑盒 RAG 取代结构和人工审阅，不存不可解释的相似度分数。移动端限阅读和轻管理。

## 设计取舍与北极星指标

1. **Markdown 正本与可审阅溯源 > 黑盒缓存/自动写入**（失效信号：出现仅存 SQLite/内存且用户无法回查或手工修正的结论）
2. **默认折叠与渐进披露 > 首屏全铺开**（失效信号：新功能直接占首屏常驻区或新增默认目录/设置顶层项，导致新用户首屏密度上升）
3. **根因层单一事实源 > 视图/入口层兜底特判**（失效信号：同一业务规则在驱动、看板、菜单栏或桥接层重复实现超过 1 处）
4. **诚实指标与显式降级 > 估算美化**（失效信号：缺失用量/时间/模型时出现推算填充或静默跳过）
5. **包体与冷启动克制 > 装饰性能力叠加**（失效信号：`main.js`/`styles.css` 预算告警频发或扫描/渲染延迟持续上升）

- **北极星指标**：大库扫描与投影延迟守住 `scripts/verify-loop.mjs` / `npm run bench:jsonl` 基线不回退；`npm run eval` 检索召回与上下文预算持续稳定；新交互合并后 48h 内零首屏拥挤/方向返工 `fix:`。

## 始终遵守

- 禁解密客户端数据库，禁引入 TypeScript 编译链（允许仅作 `devDependency` 的零编译链 `tsc --noEmit --checkJs` 静态校验）、重型 UI 框架或强依赖可选插件。正文禁自造引用、Dataview 查询或外部插件专有语法。机器锚点留在插件状态或 HTML 注释中。注入前剥离 `^ad-*` 和各 Agent 语义任务号，保留 `^mem-*` 和 6 位块号。
- 保护手写正文、代码块、已有链接和用户改过的标题。模型等待放在 `src/notes/updates.js` 写锁外。缺失的用量、模型、活跃时长不估算，步骤数不换算百分比，裁剪或降级须明示。
- `private: true` 和 `excludedDirs` 优先于溯源，导出和共享须脱敏。AI 自动日志子树及插件生成文件不进通用检索或 Dreaming。MCP 提案只追加 `status: proposed`，未经确认不进默认检索、自动注入或共享，不覆盖笔记。
- 只改根因所属层。客户端差异进适配器，公共语义进共享层。入口、视图、菜单栏消费 `AGENTS` 和规范化结果，禁按客户端特判、二次清洗、复制规则或用延时和裸样式掩盖问题。临时兼容限适配器或桥接层，注明触发及移除条件。
- 插件只改 `src/` 正本，禁直改构建产物、合成的 `src/menubar.swift` 和库内安装文件。单文件上限及包体预算见领域约束。零循环依赖，L0 不引内部模块，禁止反引 `src/main.js`。增删改名同步架构索引，全 Spec 不留失效路径。持久化、缓存、索引、脚本或跨端协议变更须递增对应版本常量并同步架构规范。
- 路径、原子写与 Node 探测走 `src/infra/platform.js`，库内数据路径走 `src/data-paths.js`，宿主 API 走 `src/host/host-bridge.js`，子进程走 `src/security.js`（Windows 带 `windowsHide: true`）。本地扫描、CLI/ACP 派发、SQLite/MCP 和 macOS 菜单栏限桌面。主包新增 Node 依赖或导出须同步 `scripts/esbuild-mobile-shims.mjs`。
- 全 `src/` 禁 `vm` / `node:vm`，禁裸 `innerHTML`、`outerHTML`、`insertAdjacentHTML`。定时器走 `ManagedTimers`，`src/main.js` 的 `setInterval` 用 `this.registerInterval(...)` 管理。
- 外部经 `src/drivers/index.js` 引用驱动。表现和入口层（除 `src/ui/settings/`）禁直引驱动或适配器，后者禁反引 UI。遵守 AGPL-3.0、`LICENSE` 和 `NOTICE`，源码禁个人路径与私库名，禁止提交视频或超限媒体。

## 按需读取

按下表选领域，先查 [领域约束与模块索引](docs/README.md#领域约束) 对应条目，再读 `docs/specs/` 下相关契约章节。用标题、模块名或符号定位（如 `rg -n "^##|迁移" docs/specs/architecture-and-boundaries.md`），跨领域补读相交部分，证据不足再扩大范围。复用已读且未变的内容。交接、版本或实测问题再查 `docs/task-workflow.zh-CN.md`。不要默认通读所有文档、历史和构建产物。

| 领域 | 必读 Spec（省略 .md） |
| --- | --- |
| 底座、宿主、平台 | architecture-and-boundaries、path-layer-formal-proofs |
| 扫描、驱动、用量 | architecture-and-boundaries、data-and-markdown-contracts |
| 委派、Harness、终端 | context-protocol.zh-CN、information-flow.zh-CN，涉及 ACP 加 acp-integration.zh-CN |
| 日记、结论、块号、回复 | data-and-markdown-contracts |
| 记忆、CLI、MCP | context-protocol.zh-CN、data-and-markdown-contracts，图谱加 memory-city-visualization-spec.zh-CN |
| 设置、界面、样式 | design-language-and-ui，项目看板加 project-workbench-fusion-spec.zh-CN |
| 文案、菜单栏 | ui-language |
| 测试、门禁、文档 | pitfalls-and-lessons、lint-formal-proofs、path-layer-formal-proofs，模块或契约变更核对 spec-change-template |

## 项目专项审查

按任务匹配，无需用户点名。只加载命中的流程，全面审查才依次使用全部五项。客户端不支持 Skill 或未发现时，直接读取对应链接的 `SKILL.md` 并执行。缺少可选辅助工具时按仓库规范和测试继续，说明缺口。

- 施工交付默认闭环（可修可复测，区别于以下 5 项只读审查） → [验证闭环](.agents/skills/verify/SKILL.md)
- 模块职责、分层与抽象 → [架构审查](.agents/skills/architecture-audit/SKILL.md)
- 已知缺陷、相同根因的其他入口 → [同类排查](.agents/skills/bug-sweep/SKILL.md)
- 笔记写回、迁移、隐私和共享 → [数据安全](.agents/skills/data-safety/SKILL.md)
- 行为变化、测试覆盖和性能对照 → [回归审查](.agents/skills/regression-audit/SKILL.md)
- 发版条件、升级与平台证据 → [发布验收](.agents/skills/release-audit/SKILL.md)

审查默认只读，明确要求修复才改代码、测试或文档。开发任务在授权范围内复用相关检查，辅助 Skill 同样遵守。检查已暂存、未暂存和相关新增文件。只读审查的构建、故障注入和变异实验在包含待审改动的隔离副本执行。按影响排序，给出文件行号、触发条件、预期与实际、复现命令及建议，区分已复现、静态证据、假设和未测范围。

## 验证、安装与交接

- 修复先在根因层写失败回归，再验证正常入口。测试直接 `import` 或用 `test/helpers/load-plugin.mjs`，禁 `node:vm`、源码切片和正则截断导入。所有 `test/*.test.mjs` 在 `scripts/run-tests.mjs` 注册。
- 先跑 [验证闭环](.agents/skills/verify/SKILL.md)：内循环用 `npm run verify:fast`，交卷前用 `npm run verify:full`（`lint` 已内嵌 `lint:design`；Swift 改动自动前置合成脚本；日志写仓外临时目录并输出 `main.js`/`styles.css` 预算余量）。排查时可单跑底层命令：

```sh
npm run lint && npm run verify:models && npm run build && npm test && npm run eval && npm run check:deploy && git diff --no-ext-diff --check
```

- 有暂存改动加 `git diff --cached --no-ext-diff --check`。改 Swift 前先跑 `node scripts/sync-menubar-swift.mjs`，再跑 `swiftc -typecheck src/menubar.swift` 和 `swiftlint lint src/menubar.swift`。
- 安装、操作正式库、提交和发布须有对应授权。安装用 `npm run install:plugin -- <Vault路径>`，重载用 `obsidian vault=<Vault名> plugin:reload id=agent-deck`。未经确认不改发布版本或打标签。
- AI 施工走单一主题、结构完整的 PR：常规改动建分支提 PR（`gh pr create`），未过本地门禁前加 `--draft`，全绿后再 `gh pr ready`；PR 正文写清范围与实测命令。大迭代或体验驱动改造先定完整设计，在同一功能分支打磨、收口旧路径并做真实体验验证后再提 PR，不为凑小 diff 抄近路打补丁或合入半成品。收到 `review-loop` 有效意见后在同分支补 commit 复审，不采纳项简要说明原因；未经明确授权禁直推 `main` 或自合并。
- 同步受影响的 Spec 和交接文档，注明实测平台和未测空白，单平台结果不外推。

## 审查重点（Review Focus）

- **笔记写回与隐私**：模型等待必须在 `src/notes/updates.js` 写锁外；保护手写正文、代码块与 `^mem-*` / 6 位块号（注入前剥离 `^ad-*`）；`private: true` / `excludedDirs` 优先于溯源；MCP 提案只追加 `status: proposed`，未经确认不进检索或注入。
- **跨端与契约漂移**：路径/原子写走 `src/infra/platform.js`、宿主 API 走 `src/host/host-bridge.js`、子进程走 `src/security.js`（`windowsHide: true`）、定时器走 `ManagedTimers`；新增 Node 依赖或导出须同步 `scripts/esbuild-mobile-shims.mjs`；持久化、缓存、索引、脚本或跨端协议变更须递增版本常量并同步 `docs/specs/`。
- **跳过不审**：构建产物（`main.js`、`styles.css`）、合成的 `src/menubar.swift`、`package-lock.json`。
