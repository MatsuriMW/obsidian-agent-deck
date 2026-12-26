# Spec 与模块架构变更核对清单

> 按改动范围核对相关条目。小修复也要核对补丁归属和回归验证。

- **范围与路由**：对应 Linear `MAT-xxx` / 涉及 Spec / 明确边界外不做的事项（路由表见 [`../../AGENTS.md`](../../AGENTS.md)）
- **架构与模块边界**：
  - [ ] 补丁位于根因所属模块，已在根因层补回归测试并从正常入口验证；改动共享行为时，已验证受影响的调用入口；临时兼容分支收口在适配器/桥接层并注明触发与移除条件。
  - [ ] 增删或重命名 `src/` 模块已同步 [`architecture-and-boundaries.md`](architecture-and-boundaries.md) 与全部 `docs/specs/*.md`（0 幽灵路径，通过 `scripts/lint-arch.mjs` 100% 校验）
  - [ ] `src/ui/` / `src/styles/` 改动已同步 `UI_SUBLAYER_ALLOW`、`CSS_VIEW_SURFACES`、`src/styles/index.css`（1:1 双射）及 [`design-language-and-ui.md`](design-language-and-ui.md)
  - [ ] 改动 [`scripts/lint-arch.mjs`](../../scripts/lint-arch.mjs) / [`scripts/lint-design.mjs`](../../scripts/lint-design.mjs) 门禁规则已同步 [`lint-formal-proofs.md`](lint-formal-proofs.md) 与 [`test/lint-properties-and-proofs.test.mjs`](../../test/lint-properties-and-proofs.test.mjs)；改动路径层、软链接 containment 或移动端垫片已同步 [`path-layer-formal-proofs.md`](path-layer-formal-proofs.md) 与 [`test/path-layer-properties.test.mjs`](../../test/path-layer-properties.test.mjs)
  - [ ] `src/` 全图保持 **0 循环依赖**；`src/context-core/` 保持零 Obsidian / Electron / `@codemirror/*` / `i18n.js` 边界
  - [ ] 跨平台路径/原子写走 [`src/infra/platform.js`](../../src/infra/platform.js)，剪贴板/外链/配置目录走 [`src/host/host-bridge.js`](../../src/host/host-bridge.js)，子进程走 [`src/security.js`](../../src/security.js)
- **数据、契约与版本门禁**：
  - [ ] 保护手写内容、已改 AI 标题、代码块与已有链接；模型等待在按文件写入锁外执行
  - [ ] 上层视图与公共层无按 Agent/模型/客户端特判，无下游数据二次清洗或用魔法 `setTimeout` 掩盖竞态；缺失用量与活跃耗时绝不估算
  - [ ] 改动持久化/解析/索引/外围脚本协议已递增对应版本（`STORE_VERSION` / `LOCAL_STATE_DB_VERSION` / `USAGE_CACHE_VERSION` / `SUMMARY_VERSION` / `HARNESS_DETECTION_VERSION` / `INDEX_VERSION` / `FTS_SCHEMA_VERSION` / `MEMORY_QUERY_ASSET_VERSION` / `MEMORY_MCP_ASSET_VERSION` / `HISTORY_SCOPE_VERSION` / `CURSOR_HOOK_VERSION` / `TRAE_HOOK_VERSION` / `REMOTE_MANIFEST_VERSION` / `REMOTE_SSH_PROTOCOL_VERSION`）
- **UI、部署与验证**：
  - [ ] 符合 `--ad-*`、默认左对齐、5 页设置唯一入口、三语 `t()` / 菜单栏 `labels`、中英/深浅色/360px+ 无溢出
  - [ ] `main.js <= 4.2 MiB`、`styles.css <= 512 KiB`（`npm run check:deploy`）且新增测试不引入 `node:vm` 或源码切片
  - [ ] 隔离 `darwin` 能力，分别标注 macOS / Windows 实测与未测空白，并同步 [`../task-workflow.zh-CN.md`](../task-workflow.zh-CN.md)
  - [ ] 文档原地覆盖不追加流水账，符合 `lint-arch.mjs` `checkDocBloat` 体积与单段上限及 `checkWikiHygiene` 校验，版本号仅写于 [`architecture-and-boundaries.md`](architecture-and-boundaries.md)
