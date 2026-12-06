# Agent Deck 交接状态与速查

> 定位：只保留**当前交付基线 + 最近 3 个版本 + 当前未测空白**；更早版本的验收流水账见 [`CHANGELOG.md`](../CHANGELOG.md) 与 Git 历史。
> 版本见 [`manifest.json`](../manifest.json) · Linear 项目：[`P-MAT-42`](https://linear.app/matsurimywaifu/project/agent-deck-obsidian-插件-01b0285aef2b)

## 当前集成约定

- **Outline Journal 宿主集成**：从宿主读取 `app.hostBridge.managesPluginUpdates`。启用该能力时，更新提示、检查命令与关于页控件由宿主接管；Obsidian 保留插件自身检查。实现边界见 [架构与边界规范](specs/architecture-and-boundaries.md)。
- **Obsidian Tasks**：日记支持挂载会话到已有的自定义复选框条目。手动完成沿用 Tasks 的完成标记，保留标题、日期、重复规则和用户块号。已在 macOS Obsidian 与 Tasks 8.6.0 的临时库实测拖放、写入与 Tasks 重读。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。
- **日记定时派发**：在「委派 → 多任务与终端」开启后，可提前写 `- TODO A 09:00 @codex` 并用缩进子项放任务正文。已在 macOS Obsidian 临时库用本地测试进程验证指定 Agent 启动、结果写回和错过标记。Windows、Linux 与 Outline Journal 实机待测。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

- **手动工作日志**。「更多 → 工作日志」可切换「日志 / 周报 / 月报」并选择 Agent 与日期/月份，按当前日记命名格式保存独立短文报告到 `Agent Deck/工作日志/`，保留 `## 手写补充` 小节。见 [日记与 Markdown 契约](specs/data-and-markdown-contracts.md)。

## 近期交付基线

### 1.19.0 · ChatCut 追踪、周月工作日志、项目双链与侧栏优化（2026-12-06）

- **核心改动**：新增第 22 家内置 Agent `chatcut`（`trackingOnly: true`，读取明文对话与隔离 ACP 真实 token/模型，修复 `primaryScope` 增量缓存键）；「更多 → 工作日志」支持日志/周报/月报切换与当前日记格式对齐；新增 `recordRules.projectWikiLink` 与「更多 → 自动记录项目加双链」往期补齐弹窗；统一侧栏顶部操作栏 `12px` 间距并联动 14 天图例与 Agents 面板可见项。
- **门禁覆盖**：macOS `swiftc -typecheck`、`swiftlint`、`npm run lint`、`npm test`（`139` 套）、`npm run eval`、`npm run build`、`npm run check:deploy`、`git diff --check` 全通，并在主库运行态 Obsidian 实机验证弹窗交互、图标加载、12px 间距、图例联动及打包后的 `AgentUsage` 扫描；因 GitHub CI 无额度于本机直发 Release（缺构建来源证明；Windows / Linux、Outline Journal 与英文界面实机待测）。

### 1.18.1 · 工作日志短文、日期绑定与提示词统一（2026-12-06）

- **核心改动**：工作日志正文改为按时序组织的连贯短文，按当天记录多少分成 1–4 段，不再写入 `<!-- ad-worklog:… -->`；`## 手写补充` 之后原样保留，其余每次整篇重写。生成日期跟随当前打开的日记，弹窗可改到往期，未来日期拒绝。六家 CLI 与 API 共用同一段 system 前缀与整理指令，设置页「记录 → 工作日志」可整段替换提示词，默认跟随界面语言。一条任务的多轮结论按轮次全部送模，不再只取最后一轮。修复「生成或更新」按钮白字透明底导致不可见。
- **门禁覆盖**：macOS `npm run lint`、`npm test`（`138` 套）、`npm run eval`、`npm run build`、`npm run check:deploy`、`git diff --check` 全通；Windows / Linux 与英文界面实机未测。

### 1.18.0 · Obsidian Tasks、日记任务预约与手动工作日志（2026-12-06）

- macOS Obsidian 临时库覆盖 Tasks 兼容和 Codex 定时派发，分别验证自定义状态、结果回写、错过标记与内部块号隐藏。 在同一宿主用测试 CLI 验证手动生成、增量更新、手写保留和投递及日报去除块号。

## 当前未测空白（待后续实机验证）

- **Windows / Linux 桌面实机 GUI**：近期改动（含 [#21](https://github.com/MatsuriMW/obsidian-agent-deck/issues/21) Windows GUI `cleanEnv()` 修复，macOS 上已过 `win32` 模拟单测）尚未在 Windows / Linux 真机执行 Obsidian 手动界面验收。
- **Outline Journal 宿主实机**：`1.15.x` 尚未在 Outline Journal 桌面端实机回归。
- **DeepSeek Harness Desktop 图形界面**：仅验证至 ACP 首步 `agent/pre-step` Hook 回调，未在 DeepSeek Desktop GUI 端到端跑完模型回复。
- **自定义追踪源（Custom Tracking Sources）**：已完成 macOS 自动化回归与本机真实目录扫描验证，尚未在 Obsidian GUI 手动点选及 Windows / Linux 真机实测。

## 常用验证与安装命令

```zsh
npm run lint && npm test && npm run eval && npm run build && npm run check:deploy && git diff --check
npm run install:plugin -- <Vault路径>
obsidian vault=<Vault名> plugin:reload id=agent-deck
```
