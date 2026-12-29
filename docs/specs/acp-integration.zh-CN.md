# Agent 协议接入原则与运行边界

> 基线：**v1.28.0**（2026-12-27）｜ 管辖模块：`src/drivers/`、`src/delegation/runners.js`、`src/agent-registry.js`、`src/delegation/custom-acp.js`、`src/delegation/cli-env.js`、`src/host/scan-coordinator.js`、`src/ui/settings/delegate.js`、`src/plugin-diagnostics.js`
> 22 家内置 Agent 的逐家读取来源与交接边界见 [`architecture-and-boundaries.md`](architecture-and-boundaries.md) §5，此处仅约束协议接入原则与运行边界（不重复铺表）。

## 新 Agent 接入三原则与垂直驱动
1. **必须打通终端交互**：无 CLI 的客户端不纳入委派；可委派与终端交接 Agent（`delegate || terminalHandoff`）自动由 `routableAgents()` 动态覆盖。
2. **优先打通桌面跳转**：尽量支持会话级协议链接（Obsidian 回链统一经 `J.deckSessionUrl()` 构造）。
3. **垂直驱动契约 + 插件内只读归档**：全量 22 家内置 Agent 收口于 [`src/drivers/`](../../src/drivers/index.js)（遵循 `driver-contract.js` 并由 `test/driver-contract.test.mjs` 验收）；对话窗口不设续聊输入框；ACP Runner（`src/delegation/runners.js`）由 `agent-registry.js` 能力表驱动，兼容 `configOptions` 与 `SessionModelState`（`session/set_model`），经 `src/delegation/cli-env.js` 探测 PATH 与系统代理（macOS `scutil` / Win 注册表），由 `allModels()` 聚合 `availableModels`；设置页由 [`src/ui/settings/delegate.js`](../../src/ui/settings/delegate.js) `renderAcpCard` 渲染，二进制探测 `checkBinary()` 收口于 [`src/plugin-diagnostics.js`](../../src/plugin-diagnostics.js)。

## 协议与运行时关键边界

| 类别 | 接法与运行时约束 |
| --- | --- |
| **原生 CLI / App Server** | Claude Code（无头 `claude` + `claude://resume`，未信任库切已信任目录 + `--add-dir`，存在 `ANTHROPIC_AUTH_TOKEN` 时自动剥离冲突的 `ANTHROPIC_API_KEY`）；Codex（`codex app-server` + `codex://threads/<id>`）；Qoder（`qodercli -p/-r`，与桌面 SQLite 不互通）；Antigravity（官方 `agy` `--output-format stream-json` / `--input-format stream-json` `stdin`，按 UTF-8 字节 `> 60000` 切 `stdin`，并因 `agy 1.6.4` 在 ~185–195 KB 处静默截尾而执行 160 KB UTF-8 预算守卫保留核心任务原文并显式标记裁剪、`--resume`、`agy -i`，**严禁 `agy acp`**；自动探测经 `isAgyCliCandidate` 校验原生魔数并排除 IDE 启动器 shim）。 |
| **标准 ACP 接入** | DeepSeek Harness（`dsh acp`）、OpenCode（`opencode-cli acp`）、Hermes Agent（`hermes-acp`，权限兼容 `allow*`/`reject*`/`deny*`）、MiniMax Code（`mcode acp`）、Cursor（Grok Build，内部 ID `cursor`，`agent acp` 兼容 `cursor-agent`，`continueRequiresAcp: true`）、Trae（`traecli acp serve`，`continueRequiresAcp: true`）、Kimi Code（`kimi acp`，`EFFORTS.kimicode`，`continueRequiresAcp: true`）、Gemini CLI（`gemini --acp`）、WorkBuddy（`codebuddy --acp`，`handoffFallback`：未装 CLI 退回桌面复制；跑出的是 CLI 会话，落 `~/.codebuddy/projects`，不进 WorkBuddy 桌面版）。 |
| **编排型 CLI / 自定义 ACP** | T3 Code（`t3 thread start/send`，未登记项目自动 `t3 project add`）；自定义 ACP（`settings.customAcpAgents`，经 `syncCustomAcpRegistry` 动态注入能力表与 `secret:`/`env:` 环境变量，免受 `harness-detect` 自动关闭）。 |
| **仅追踪 / 桌面填入** | 千问办公、Grok Bot、Cindy、Orca、Muse、豆包工作、ChatCut、TeleAgent（Windows UIA / Linux `xdotool` 填入不自动提交）均 `trackingOnly: true`，不参与后台 ACP/CLI 委派；详情见 [`architecture-and-boundaries.md`](architecture-and-boundaries.md) §5。 |
| **整理模型与菜单栏** | 整理 / Dreaming / 总结走「记录」页所选已登录 CLI 或 OpenAI 兼容 API（支持备用源与计费确认弹窗，只读追踪不调 CLI）；macOS 菜单栏正本位于 `src/menubar/*.swift`（合成 `src/menubar.swift`，仅 `darwin` 启用，Windows 自动跳过）。 |

同一任务的人工审批按收到的顺序展示。只要还有请求未处理，任务保持 `needs-approval`，步骤显示当前待确认的操作，**活跃时间看门狗同步暂停计时**（默认空闲 5 分钟 / 工具活跃 12 分钟 / 累计活跃上限 30 分钟 / 最多 3 次休眠时钟跳变重武装，不再使用死板挂钟超时）。最后一项处理后才恢复 `running` 并重武装看门狗。空 `tool_call_update` 心跳帧被过滤（不覆盖 `step` 也不重置空闲时钟），工具标题压为单行；`status: "completed"` 但 `rawOutput.exit_code` / `exitCode` / `_meta.terminal_exit` 非零时记录 `acp.tool_error` 轨迹帧；遇到 `elicitation/create` 优雅返回 `{ action: "cancel" }` 并记录 `acp.elicitation_cancelled`。取消任务后，迟到的选择不会再次响应或恢复运行。回归见 `test/acp-and-delegation-adapters.test.mjs` 与 `test/runtime-hardening.test.mjs`。

## 已验证握手边界
- **CodeBuddy CLI 2.164.0**：`initialize` 返回 `protocolVersion: 1`、`loadSession: true`（无 `sessionCapabilities.resume`，续聊走 `session/load`）、`promptCapabilities.image/embeddedContext` 与 `mcpCapabilities.http/sse`；未登录下的 `session/new` 行为待测。
