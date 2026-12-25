# 关键技术坑与约束

> 定位：仅保留无法由静态 Lint 拦截的跨模块运行时、SQLite、并发与 UI 光学对齐坑（版本常量以 [`architecture-and-boundaries.md`](architecture-and-boundaries.md) 为准）。
> **已固化为永久静态门禁的规则**（由 [`eslint.config.mjs`](../../eslint.config.mjs)、[`scripts/lint-arch.mjs`](../../scripts/lint-arch.mjs)、[`scripts/lint-design.mjs`](../../scripts/lint-design.mjs) 与 [`.swiftlint.yml`](../../.swiftlint.yml) 自动拦截，证明见 [`lint-formal-proofs.md`](lint-formal-proofs.md) 与 [`path-layer-formal-proofs.md`](path-layer-formal-proofs.md)）：
> - 宿主与安全：跨 realm `instanceof`、裸剪贴板/外链/Electron/DOM 注入、`.obsidian` 硬编码、子进程 `windowsHide: true`、测试禁 `node:vm`、禁正则 lookbehind（`checkNoRegexLookbehind`，保 iOS < 16.4）、禁 `localStorage`/`sessionStorage`（语言走 `getLanguage()`）、禁 `console.log/info`、禁空 `catch` 与不规则空白。
> - 路径与边界：`details[key]`/`(sp.details || {})[key]`/`??` 直读（放行数字下标）、`normalizeProjectFolder|Root|FsPath` `===` 直比（含 `context-core`）、0 循环依赖、`UI_SUBLAYER_ALLOW`、`CSS_VIEW_SURFACES` 1:1 双射、去 AI 味与 CSS 兼容规则（禁 `text-box-trim`/`text-box-edge`、同块重复属性）、驱动/适配器隔离、UI 手写内部标记、文档上限、幽灵路径及 Wiki 双语链接。
> - 验证与防回归：`LABEL_KEYS`↔Swift↔en 三方同步、`checkTestHygiene`（拦截宿主临时路径经 `env.PATH` 配合硬编码 POSIX `platform`）、`checkLockfileIntegrity`（防跨 npm 漏 `dependencies`/`optionalDependencies`）、`scripts/check-dead-ratchet.mjs` 死导出棘轮、`host-smoke-errors` 清空后校验输出文本，以及 `sync-menubar-swift` 前置于 `build`。

- **EditorSuggest 抢占顺序**：Obsidian 按注册顺序命中即返回，加载时须将窄范围 `@` 补全重排到内部 `suggests` 前列，卸载时按对象移除（升级 Obsidian 须复测未公开 `suggests`）。
- **第三方让渡看实际渲染**：螺旋日程开启开关不等于显示当前条目；须以 `lineStatus` 返回同一会话且含 token 为准，不活跃会话须从备用元数据合成输入+输出 token。
- **嵌套写锁死锁**：在已持有 `serializeNote` 文件写锁的回调函数内（如 [`src/project-task-actions.js`](../../src/project-task-actions.js)）严禁再调 `updateNote`，须统一走 `applyNoteUpdate` 避免自身死锁。
- **软链接穿透与大小写不敏感隐私绕过**：`resolveNearestRealPath`（[`src/infra/platform.js`](../../src/platform.js)）解析相对 `readlinkSync` 目标前必须先对父目录 `realpathSync.native`，且超 40 跳/循环/读失败必须返回 `""` Fail-Closed；大小写不敏感库（macOS / Windows）查笔记前统一经 `vaultEntry` 还原规范 `.path`，避免 `getAbstractFileByPath` 大小写漏判绕过 `private: true` 防护。
- **锁外等待模型 + 局部扫描**：LLM 调用必须在按文件写锁（[`src/note-updates.js`](../../src/note-updates.js)）外执行，返回后校验笔记变更并避开 IME 组字；长日志仅查受影响行与块尾偏移，避免 O(N²) 全篇重扫。
- **控制消息、标题保护与缓存同步**：Codex `send_user_message_question_reply` 与 DSH 系统注入统一由 `src/core/prompt-text.js` 剥离/提取；Antigravity 服务重启通知后无工具闲置应答须忽略（`pendingServerRestart` 随缓存 `psr` 持久化）；`sessionRecordSpan` 取 `Math.max(meta.lastAt, roundLastAt)`，`JournalSync` 按 `originDay` 取段防跨午夜丢起点；`autoLogState.key` 带 `**...**`，跨插件对齐去重须剥粗规范化；保留用户改过的 AI 标题跳过空格压缩与时间前缀剥离，改动解析规则须递增 `USAGE_CACHE_VERSION`。
- **子进程排水与进程树回收**：Claude `stdout` / `AcpRunner` 须在 `close`（而非 `exit`）后刷新尾行缓存；`extractAcpText` 兼容文本块数组与 `\uFEFF`；ACP 进程未返结果即退出（含 code 0）按失败处理，`finished` 不阻断清理；`allModels()` 遍历 `settings.delegate` 收集 `availableModels`。POSIX `spawnCli` 默认 `detached: true` 并标私有 `DETACHED_PGID`；`killChildProcess` 禁因 `child.killed === true` 早退，仅对 `DETACHED_PGID` 发 `-pid`，发信号前经 `ps -A -o pid=,ppid=` 拍后代快照并升级 `SIGKILL`。
- **agy 截尾防护与 ACP 线流怪癖**：`agy 1.6.4` headless `stream-json` 在 185–195 KB 静默截尾仍返 `exit 0 / SUCCESS`，故 `AntigravityRunner` / `runAgy` 均按 UTF-8 字节判 `useStdin` 并强制 160 KB 预算守卫（保末尾核心任务与显式裁剪提示）。`AcpRunner` 过滤空 `tool_call_update` 心跳、记录 `status:"completed"` 非零退出码、对 `elicitation/create` 回 `{ action: "cancel" }`，并用审批暂停看门狗替代挂钟超时。
- **客户端进程与隔离边界**：
  - macOS GUI 进程默认 `PATH` 精简（`/usr/bin:/bin`）且不含终端代理：`cleanEnv()` 经 `scutil --proxy`（60s 缓存）/ Windows `parseWindowsRegProxy` 补代理与 `NO_PROXY`；`mcp-clients.js` `resolveNodeBinary()` 依次探测 `node(.exe)`、`PATH`、nvm/volta/fnm/homebrew 与 `ELECTRON_RUN_AS_NODE=1`。
  - CodeBuddy CLI 与 WorkBuddy 桌面、`qodercli` 与 Qoder 桌面均不互通；Claude Code 子文件带 `fc.sub` 不得反标母会话；Cursor 在事件早退前绑定 `parentSid`；Antigravity 严禁走 `agy acp`（统一官方 `agy` CLI，`stdin` NDJSON 避开 Windows 8191 字符限制）；子代理 `turn/end` 收口为 `done`（`aborted` 为 `cancelled`）并沿 `parentSid` 继承项目。
- **SQLite WAL 只读、`node:sqlite` 与 `bm25` 陷阱**：
  - 统一走 [`src/infra/sqlite.js`](../../src/sqlite.js)（`node:sqlite` + `?immutable=1` / `PRAGMA query_only = ON` 回退 `sqlite3` CLI）；`src/infra/sqlite.js` 须用 `"node:*"` 前缀，Windows CI 模拟缺失 `sqlite3.exe` 须覆盖 `ProgramData` 与 `LOCALAPPDATA`。
  - `esbuild` ESM 会改写 `require` 触发 `__require` 报错：`fts-index.js` 优先 `module.require` 回退 `createRequire`，动态拼 `"node:" + "sqlite"` 并屏蔽实验性 stderr 警告；`docs_fts` 第 0 列为 `UNINDEXED`，`bm25(docs_fts, 0.0, 4.0, 2.0, 1.0)` 首列权重必须置 `0.0`，两字中文走 `cjk_bigrams`。
- **Vault Context 净化与 `status: proposed` 硬隔离**：[`src/context-core/note-hygiene.js`](../../src/context-core/note-hygiene.js) 严禁反向导入 `config.js`/`memory-store.js`（防 UI-only esbuild stub 测试报错），改动屏蔽/索引规则须递增 `INDEX_VERSION`/`FTS_SCHEMA_VERSION`；`memory_propose` 只能落 `status: proposed`，未经确认绝不进入默认检索与注入。
- **聚合端 `delegatedOwners` 与局部扫描**：T3 Code 等占位符先 `decodeURIComponent` 再过滤；`initializePrimaryAgents` 与 scoped `scanNow` 须调用 `mergeDelegatedOwners`，全量重扫/`rebuildUsage` 前执行 `delegatedOwners.clear()`。
- **工作台副驾与多波次协同**：`ProjectWorkbenchModal` 调 `runJournalModel` 须传 `{ polish: false }`、切供应商清空 `autoLogModel`、超时 `>= 120s`；回填 `job.blockId` 同步写回 `wave.workers[i].blockId`，同块重派用 `isQuotaOrProviderErrorText` 识别假 `exit 0` 配额文本，`JournalSync.keywords()` 按活跃/非归档/最新时间选主 `🔗`。
- **UI 响应、并发重载与 CSS/CM6 陷阱**：
  - iCloud 库 `saveSettings()` 耗时较长，纯内存切换先 `refreshUI()` 再落盘；供伴生插件读取的桥接方法与 `liveSessions()` 须判空 `this._unloaded || !this.settings` 与 `this.usage?.liveSessions`。
  - CM6 扩展引入 `t as tr` 时，事务参数统一命名 `tx` 防遮蔽；`<button>` 省略号用 `display: inline-block`（非 `flex`）；`.ad-settings .ad-btn` 显式声明底色盖过 Obsidian `button:not(.clickable-icon)`；`openExternalAsync(url)` 须异步等待 scheme 唤起结果；`src/menubar.swift` 为 `src/menubar/*.swift` 合成产物，改动必须落入分片源文件。
  - **共享 CSS Token 容器与 `ui-shared` 边界**：`base/pills.css` / `base/inline-note.css` 顶层只声明 `--*` 变量的容器选择器（如 `.ad-review`、`.ad-memory-board`）由 `ignoreTopLevelTokenScopes` 排除出共享类，避免视图根类泄漏；`src/ui/` 根目录 4 个 `ui-shared` 文件必须保持对 13 个界面子目录零反向导入。
- **启动顺序与跨层导入红线**：`onload()` 恢复 `this.jobs` 前防空 `jobs` 覆盖写盘；`applySharedJournalPolicy` 对 `settingTab`/`activeTab` 判空；`constants.js` 禁反向导入 `journal-policy.js`（防 L1→L3 循环依赖）；共用 `loadNodeSqlite`、`inCode` 与 `agent-watchers.js`。
