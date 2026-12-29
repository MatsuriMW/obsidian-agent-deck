# 界面语言 / UI language

> 基线：**v1.27.3**（2026-12-21）｜ 管辖模块：`src/i18n.js`、`src/locales/`、`src/menubar/state.js`、`src/menubar/ipc.js`、`src/menubar/menubar.js`、`src/menubar/*.swift`、`src/host/host-bridge.js`（`vaultConfigDir`）

默认跟随 Obsidian 自己的界面语言自动切换，也可在「设置 → 关于 → 界面语言」里手动指定并持久化到 `data.json`（`settings.uiLanguage`），更新插件不会重置。

## 判定与自定义语言包

- **内置语系**：`auto`（跟随宿主 `getLanguage()`）、`zh`（简体中文）、`zh-TW`（繁體中文，内置表拆分为 `src/locales/zh-TW/*.js`，由 `src/locales/zh-TW.js` 合并）、`en`（English）。`auto` 模式下 `zh-TW`/`zh-HK`/`zh-MO`/`zh-Hant` 自动识别为 `zh-TW`，其余精确命中已加载的自定义语言包则选中，否则 `zh*` → `zh`，其余 → `en`。
- **自定义语言包（升级不覆盖）**：启动及点击「重新扫描语言包」时扫描 `Agent Deck/locales/*.json`（优先）与 `<vaultConfigDir>/plugins/agent-deck/locales/*.json`（经 `vaultConfigDir(app)` 兼容 `.obsidian` 与 `.outline-journal`，忽略 `template.json`）。格式为 `{ "中文原文": "译文" }`（可选 `"_meta": { "name": "…" }`），支持放 `zh-TW.json` 局部覆盖，或从关于页导出 `template.json`。
- **回退策略**：`zh-TW` 优先查用户自定义 `zh-TW` 覆盖包，再查内置 `src/locales/zh-TW.js`，最后回退中文原文；其他自定义语言包缺少某条词条时，`zh*` 回退简体中文原文，其余语系先回退英文再回退中文原文。

## 写法

中文原文本身就是翻译 key（gettext 风格），缺英文时自动回退中文，不会露出 key。

```js
import { t } from "./i18n.js";

t("打开面板");                                  // 直接替换
t("共 {n} 个", { n: list.length });              // 占位符用 {name}
```

- key 必须是字面量，不要拼接、不要用变量。
- 占位符统一 `{name}`，不要写 `${}`。
- 文件里如果有局部变量叫 `t`（`for (const t of …)`），要么改名，要么 `import { t as tr }`（CM6 `StateField` 等回调参数亦严禁命名为 `tr`，统一用 `tx`）。
- `src/locales/zh-TW.js` 的键名必须保持与 `src/` 中 `t("...")` 完全一致的**简体中文**字面量，禁止把 key 本身转成繁体；仅在界面悬浮提示/`aria-label` 等 UI 展示文本（如 `src/ui/record-views/record-icons.js` 的 `t("第 {n} 轮", { n })`）走翻译，写入笔记的 Markdown 原文（如 `第N轮：`）保持不变。

## 英文表

按模块分片，`src/locales/en/*.js`，由 `src/locales/en.js` 合并：

| 分片 | 覆盖 |
| --- | --- |
| `main.js` | 命令面板、状态栏、通知 |
| `view.js` | 主面板、项目任务看板与注意力刻度尺（含时间轴/四图层/搜索步进）、AI 记录显示、归档与归组提示 |
| `dashboard.js` | AI 协作回顾（`src/ui/review/review-view.js`） |
| `settings.js` | 设置页五个标签页（`src/ui/settings/{delegate,record,record-agents,remote-hosts,dream,experimental,about,modals,agents,controls,navigation}.js` 共用） |
| `dialogs.js` | 委派对话框、对话窗口、任务操作菜单 |
| `writers.js` | 自动记日记、Dreaming、共享记忆 |
| `runtime.js` | 读日志、同步、模型调用、Codex 桌面版 |
| `editor.js` | 笔记里的状态 pill、拖放提示 |
| `menubar.js` | macOS 菜单栏（同时作为 Swift 侧的 `labels` 表） |

## 不要翻译的东西

写进用户笔记的文字（任务行前缀、`🔗`/`💬`/`⏱` 行、Markdown）、状态关键词与匹配逻辑、
文件路径、CSS class、JSON 字段、agent/模型 id、协议字面量（如 `/btw` 与时间窗预设 `7d`/`30d`/`90d`）、发给 CLI 或 LLM 的 prompt、console 调试输出。
项目看板时间轴与搜索投影的交互文案（`列序`/`时间轴`/`未标日期`/`任务`/`会话`/`记忆` 与命中步进计数等）仍走 `t()` 并同步维护 `src/locales/en/view.js` 与 `src/locales/zh-TW/ui.js`。

判断标准：这段文字会被程序再读回去做判断、被写进笔记、或发给外部进程吗？会 → 不动。

## macOS 菜单栏

Swift helper 源码分片维护在 `src/menubar/*.swift`（`npm run build` 前由 `scripts/sync-menubar-swift.mjs` 合并生成 `src/menubar.swift`，严禁直接修改合成产物）。插件经 [`src/menubar/state.js`](../../src/menubar/state.js) / [`src/menubar/ipc.js`](../../src/menubar/ipc.js) / [`src/menubar/menubar.js`](../../src/menubar/menubar.js) 通过 Unix Domain Socket NDJSON（失败回退 `menubar.json`）附带 `labels` 映射（中文原文 → 当前语言文本）。Swift 侧统一走 `L("中文原文")` 查表，查不到回退中文；加新菜单栏文案须同步改 `src/menubar/*.swift` 与 `src/locales/en/menubar.js`。

## 测试与 Shift-Left 门禁

- `scripts/lint-arch.mjs` 的 `checkNoModuleLevelI18n()` 禁止在模块顶层（函数/方法/箭头函数外）调用 `t()` / `tr()`，避免 `setLanguage()` 生效前将词条冻结为中文。
- 纯 Node `src/context-core/` 严禁引用 `i18n.js`；通过 `src/context-core/lang.js`（优先级：显式参数 → `AGENT_DECK_LANG` → `config.uiLanguage` → 本机 `state.sqlite` `resolvedUiLanguage` → `"zh"`）与 `src/context-core/mcp-catalog.js` 输出中英双语上下文、工具描述、检查点与召回 Hook，且 `src/delegation-runners.js` 向子进程透传 `AGENT_DECK_LANG`。
- `test/i18n.test.mjs` 检查五件事：英文表里没有残留中文、分片之间没有重复 key、递归扫描 `src/` 全量模块（含 `tr()` 别名调用）确认每个字面量 key 都有对应英文、占位符两边一致，以及动态词表（`AGENTS.where`、`MODEL_CATALOG`、`MEMORY_KINDS`/`MEMORY_LABELS`、`CONFIRM_FIRST`/`DIRECT_EXECUTE`）与英文模式下的派发/总结/MCP/Hook 输出不含中文样板。
