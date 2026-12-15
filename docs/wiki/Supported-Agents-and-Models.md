**中文** ｜ [English](Supported-Agents-and-Models.en)

# 支持的 Agent 与主流模型

Agent Deck 的目标是成为跨模型、跨客户端的统一本地总控台：**本地文件只读追踪 + 协议化后台委派**，不绑定单一厂商生态。

> 快速跳转：[三、能力矩阵](#三全部-22-家内置-agent--自定义-acp-能力矩阵) ｜ [四、前置安装与开关](#四需要准备什么按需依赖) ｜ [五、受限与边界](#五当前受限与各客户端边界) ｜ [六、自定义 ACP](#六如何接入自定义-acp-agent) ｜ [七、自定义追踪源](#七如何接入企业魔改--自研客户端自定义追踪源) ｜ [八、SSH 远端追踪](#八ssh-远端服务器追踪只读)

## 一、主流模型支持

无论你通过本地客户端、自定义 ACP CLI 还是 OpenAI 兼容 API（用于日记总结、整理与 Dreaming）使用模型，Agent Deck 均已完整适配：

- **国际主流模型**：Claude（Anthropic）、GPT / Codex（OpenAI）、Gemini（Google）、Grok（xAI）等
- **国产主流模型**：DeepSeek、Qwen / 千问（阿里云百炼）、MiniMax、Kimi、豆包等
- **本地与聚合模型**：Ollama 本地模型、OpenRouter 及任意 OpenAI 兼容端点

在 Dashboard 中，所有客户端的 Token 消耗、缓存命中率与模型分布都会按统一口径汇总；**缺少真实用量数据时如实显示 0 或「未提供」，绝不估算**。

## 二、中文 Agent 客户端生态深度适配

针对中文开发者和办公用户日常高频使用的国产客户端，Agent Deck 专门实现了本地数据解析与追踪适配（部分支持后台委派与续聊）：

| 中文客户端 | 本地数据来源 | 支持能力 | 使用说明与边界 |
| --- | --- | --- | --- |
| **DeepSeek Harness** | `~/.dsh/sessions`（zstd） | 追踪 + 后台委派（`dsh acp`） + 唤起桌面端 | 委派会话在客户端可能落入「未分组」，通常刷新客户端后可见 |
| **MiniMax Code** | `$MINIMAX_DATA_DIR/v2/sqlite/runtime-state.sqlite` | 追踪 + 后台委派（`mcode acp`） + 桌面交接 + 终端续聊（`mcode`） | 桌面端与 `mcode` 共用会话库；只装桌面端时可纯追踪 |
| **千问办公（QwenWork）** | 2.x `~/.qwenworkcn/.harness/*/qwenwork/qwenwork.db`；旧版 JSONL | 桌面会话追踪 | 仅追踪、不支持委派；2.x 带逐轮 token 与模型名，旧日志无 token 显示 0 |
| **Qoder** | `~/.qoder/projects` / 桌面 `main.sqlite` | 追踪 + 后台委派（`qodercli`） + 桌面复制交接 + 终端 | CLI 与桌面库不互通；桌面未提供 token 时显示「未提供」 |
| **WorkBuddy（中国版）** | `~/.workbuddy/projects` / `workbuddy.db` + `~/.codebuddy/projects` | 追踪 + 桌面复制交接 + 后台（`codebuddy --acp`）+ 终端（`codebuddy`） | 仅支持中国版；后台委派需装 CodeBuddy CLI，跑出来的是 CLI 会话（记在 WorkBuddy 名下），**不会出现在桌面版里**；未装 CLI 时退回复制交接 |
| **Kimi Code** | `~/.kimi-code/sessions`（`wire.jsonl` / v2 `agents/main/wire.jsonl` + `projects.json` / `state.json`）及 `~/.kimi/sessions` | 追踪 + 后台委派（`kimi acp`） + 唤起桌面端 | 兼容 v1.5 与 v2 `wire.jsonl` 逐轮对话、工具调用与精确 token 统计；支持 `kimi acp` 后台委派与应用内续聊 |
| **豆包工作（Doubao Work）** | `~/Library/Application Support/DoubaoWork/Default/IndexedDB/chrome_doubaowork-chat_0.indexeddb.leveldb` | 桌面会话列表元数据追踪 + 唤起桌面端 | 仅追踪标题与活跃时间；完整正文存在本地加密库 `sdk_storage`，插件保持只读不解密，token 显示「用量未提供」 |
| **TeleAgent（星辰超级智能体）** | `~/.local/share/TeleAgent/users/*/teleagent.db`（Windows 另含 `%LOCALAPPDATA%\TeleAgent`） | 追踪 + 复制任务并唤起桌面端 + 派发后回读客户端库确认 | 只有桌面客户端、没有 CLI；会话库是 OpenCode 老版 `session`/`message`/`part` 结构，Windows 用 UIA 自动填入任务、Linux 用 `xdotool` + 剪贴板 |
| **Trae（Trae CN / 国际版）** | `~/.agent-deck/trae-events/*.jsonl`（由 `~/.trae-cn/hooks.json` / `~/.trae/hooks.json` Hooks 采集） | 追踪 + 后台委派（`traecli acp serve`） + 未装 CLI 时复制交接并唤起桌面端 | 本地 `database.db` 为加密库不解密；需先在设置安装 Trae Hooks，并在 Trae 设置里开启「全局 Hooks」且建议使用「本地自动运行」 |

> **使用前提醒**：**以下 8 家客户端不支持后台委派**：**千问办公、豆包工作、Grok Bot、Cindy、Orca、Muse、ChatCut** 仅支持会话追踪；**TeleAgent** 仅支持桌面端复制/填入交接（无后台 CLI）。**WorkBuddy** 桌面版本身没有后台接口，装了 CodeBuddy CLI 才能后台委派（会话不进桌面版）。另外 **Grok Build（原 Cursor）** 与 **Trae（Trae CN / 国际版）** 使用追踪前需先在插件设置与客户端中安装并开启 Hooks（详见下文 [三、能力矩阵](#三全部-22-家内置-agent--自定义-acp-能力矩阵) 与 [四、需要准备什么（按需依赖）](#四需要准备什么按需依赖)）。更多客户端正在持续适配，欢迎通过 [新 Agent 适配模板](https://github.com/MatsuriMW/obsidian-agent-deck/issues/new?template=agent_support.yml) 反馈。

## 三、全部 22 家内置 Agent + 自定义 ACP 能力矩阵

> **快查提示**：不支持后台委派的客户端共 8 家——**仅追踪（7 家）**：千问办公、豆包工作、Grok Bot、Cindy、Orca、Muse、ChatCut；**仅桌面端交接（1 家）**：TeleAgent（WorkBuddy 未装 CodeBuddy CLI 时同样只能交接）。需要前置配置/安装步骤的客户端请直接对照 [四、需要准备什么（按需依赖）](#四需要准备什么按需依赖)。

| Agent | 会话追踪 | 后台委派 | 桌面端交接 | 终端交互 |
| --- | --- | --- | --- | --- |
| **Claude Code** | 支持 | 支持 | 支持（首轮后自动打开） | 支持 |
| **Codex** | 支持 | 支持 | 支持（首轮后自动打开） | 支持 |
| **DeepSeek Harness** | 支持 | 支持 | 仅唤起客户端 | — |
| **Antigravity** | 支持（IDE + 独立 CLI） | 支持（官方 `agy` CLI） | 不支持 | 支持 |
| **OpenCode** | 支持 | 支持 | 首轮后自动打开 | 支持 |
| **Qoder** | 支持 | 支持 | 仅复制任务并唤起 | 支持 |
| **Hermes Agent** | 支持 | 支持 | 不支持（无桌面界面） | 支持 |
| **MiniMax Code** | 支持 | 支持（`mcode acp`） | 首轮后自动打开 | 支持（`mcode`） |
| **千问办公（QwenWork）** | 支持 | 不支持 | 不支持（仅追踪） | — |
| **WorkBuddy** | 支持 | 支持（`codebuddy --acp`，CLI 会话不进桌面版） | 仅复制任务并唤起；未装 CLI 时也走这里 | 支持 |
| **Grok Build（原 Cursor）** | 支持（需开启 Hooks `v3`） | 支持（`agent acp`） | 未装 CLI 时复制并唤起客户端 | — |
| **Trae** | 支持（需开启 Hooks `v2`） | 支持（`traecli acp serve`） | 未装 CLI 时复制并唤起客户端 | — |
| **Grok Bot** | 支持（按 Bot 多选） | 不支持 | 不支持（仅追踪） | — |
| **T3 Code** | 支持（自动去重底层会话） | 支持（`t3 thread`） | 仅唤起客户端 | — |
| **Cindy** | 支持（自动去重底层会话） | 不支持 | 深链跳转 / 唤起客户端（仅追踪） | — |
| **Orca** | 支持（自动去重底层会话） | 不支持 | 仅唤起客户端（仅追踪） | — |
| **Muse** | 支持（按对话流多选） | 不支持 | 不支持（仅追踪） | — |
| **Kimi Code** | 支持（v1.5 + v2） | 支持（`kimi acp`） | 未装 CLI 或回退时唤起客户端 | — |
| **豆包工作** | 支持（会话列表元数据） | 不支持 | 仅唤起客户端（仅追踪） | — |
| **Gemini CLI** | 支持 | 支持（`gemini --acp`） | 不支持（无桌面界面） | 支持（`gemini --resume`） |
| **TeleAgent（星辰超级智能体）** | 支持 | 不支持 | 仅复制任务并唤起 | — |
| **ChatCut** | 支持（明文对话 + 隔离 ACP token） | 不支持 | 仅唤起客户端（仅追踪） | — |
| **自定义 ACP Agent** | 委派会话追踪 | 支持（任意 ACP CLI） | — | — |

## 四、需要准备什么（按需依赖）

只用面板追踪、任务绑定和 Dashboard 时**不需要任何额外依赖**，插件只读本机已有的会话记录，也不联网。要用委派、自动记日记或 Dreaming 时，再准备你实际要用的客户端：

| 你要用的功能 | 需要先装好 |
| --- | --- |
| **Claude Code** | Claude Code 命令行或桌面端，并登录 |
| **Codex** | Codex 命令行与桌面端，并登录 |
| **DeepSeek Harness** | DeepSeek Harness 客户端，并配置好模型与账号 |
| **Antigravity** | 独立的 Antigravity 命令行 `agy` 并完成登录（追踪同时读取 `~/.gemini/antigravity/brain` 与 `~/.gemini/antigravity-cli/brain`；后台委派与终端交接统一走官方 `agy` CLI） |
| **OpenCode** | OpenCode 桌面端或命令行 |
| **Qoder** | Qoder 命令行；只用桌面交接则装 Qoder 桌面端 |
| **Hermes Agent** | Hermes 命令行；不用委派时无需额外安装 |
| **MiniMax Code** | MiniMax Code 桌面端；后台委派或终端续聊另需 `mcode` 命令行 |
| **千问办公（QwenWork）** | 千问办公桌面端（仅追踪） |
| **WorkBuddy** | 中国版 WorkBuddy 桌面端；后台委派与终端交互另需 CodeBuddy CLI（`codebuddy`） |
| **Grok Build（原 Cursor）** | Grok Build（或 Cursor 3.30.14+）桌面端：在插件「设置 → 记录 → 来源与扫描 → 更多设置 → Grok Build Hooks」点击安装 Hooks 并重启或新开会话；后台委派另需 Grok Build / Cursor CLI（`agent` / `cursor-agent`） |
| **Trae（Trae CN / 国际版）** | ① 装好 Trae CN / Trae 桌面端；② 在插件「设置 → 记录 → 来源与扫描 → 更多设置 → Trae Hooks」点击**安装 Hooks**（写入 `~/.trae-cn/hooks.json` / `~/.trae/hooks.json`，工具事件正则 `matcher: ".*"`）；③ 在 **Trae → 设置 → Hooks** 开启 **「全局 Hooks」**（默认关闭），并建议将运行方式切为 **「本地自动运行」**，避免沙箱拦住对 `~/.agent-deck/trae-events/` 的写入；④ 重启 Trae 或新开对话后生效。如需后台委派与同会话续聊，需另装 `traecli` CLI |
| **Grok Bot** | Grok Bot 桌面端，并在设置里勾选要追踪的 Bot |
| **T3 Code** | T3 Code 桌面端；后台委派另需 `t3` 命令行 |
| **Cindy** | Cindy 桌面端（仅追踪，自动去重其拉起的底层 Agent 会话） |
| **Orca** | Orca 桌面端（仅追踪，自动去重其拉起的底层 Agent 会话） |
| **Muse** | Muse 桌面端（仅追踪） |
| **Kimi Code** | Kimi Code 桌面端或 `kimi` CLI（支持追踪与 `kimi acp` 后台委派） |
| **豆包工作** | 豆包工作桌面端（仅追踪会话列表元数据） |
| **Gemini CLI** | `@google/gemini-cli`（`gemini` 命令行，支持追踪、`gemini --acp` 后台委派与终端 `--resume` 续聊） |
| **TeleAgent（星辰超级智能体）** | TeleAgent 桌面端（追踪、任务复制交接与客户端填入式派发，无 CLI） |
| **ChatCut** | ChatCut 桌面端（仅追踪；在侧栏点 `☆` 设为主力 Agent 即可包含往日会话） |
| **自定义 ACP Agent** | 任一兼容 ACP 协议的本地 CLI，在「设置 → 委派 → Agent 配置 → 自定义 ACP Agent」中填写命令与参数 |
| **自动记日记 / 总结 / Dreaming** | 任一已登录的本地 CLI，或一个 OpenAI 兼容 API（支持 DeepSeek、OpenAI、OpenRouter、百炼 Qwen、本地 Ollama 等） |
| **macOS 菜单栏助手** | Xcode Command Line Tools（未装时运行 `xcode-select --install`） |

> 从 macOS 图形界面启动 Obsidian 时可能找不到命令行工具，在插件设置里填写完整路径即可；设置页的「检查」只验证路径和版本，登录状态请在客户端确认。

## 五、当前受限与各客户端边界

1. **Windows 桌面端**。Windows 支持会话追踪（本地 SQLite 库优先走 Obsidian 内置 `node:sqlite`，免单独装 `sqlite3`）、Dashboard、日记、记忆、看板、后台 CLI/ACP 委派，以及安全原生参数透传（PowerShell `ProcessStartInfo` 与 npm `cmd-shim` 解析）。终端委派与续聊可选系统终端、WezTerm、Warp、Alacritty、Tern、Herdr 与 WSL tmux，其中系统终端、WezTerm 与 WSL tmux 已在 Windows Server 2025 实测通过；Windows 11 ARM64 另有 Obsidian 界面回归记录。菜单栏助手仅支持 macOS。各 Agent 的桌面唤起能力见上方矩阵，实测范围见 [交接记录](https://github.com/MatsuriMW/obsidian-agent-deck/blob/main/docs/task-workflow.zh-CN.md)。
2. **平板 / 移动端伴生模式**。平板与手机端（推荐 **iPadOS 16.4+** / **Android WebView 80+**）仅定位为**阅读与轻管理伴生模式**（日记 AI 记录折叠、状态切换、看板、记忆浏览、`todo4AI` 待办记录），依靠同步过来的插件数据与笔记工作；本地 AI 扫描、CLI/ACP 委派、SQLite/MCP 与 macOS 菜单栏仍在桌面端执行，**不做全机型移动端适配承诺**。
3. **委派依赖本机客户端**：自动委派要本机 CLI 或桌面应用来执行，暂不支持用远程 API 直接跑任务，插件也不会替你安装或登录客户端。
4. **对话窗口只读**：Obsidian 内的对话查看用于看正文、停止当前轮和保存归档，不设自由输入框；支持的会话可从任务菜单轻量追问或「回答并继续」，其余需回客户端继续。
5. **各客户端的边界**：
   - **Grok Build（原 Cursor）**：Hooks（`v3`，兼容 `Grok Build 3.30.14+` 与旧版 Cursor `composerHeaders` / `cursorDiskKV` 元数据）追踪新会话并自动记录子代理归属；装有 Grok Build / Cursor CLI（`agent` / `cursor-agent` / 桌面端内置 `anysphere.cursor-agent-worker`）时支持 `agent acp` 后台委派与应用内同会话续聊，未装 CLI 或选「桌面客户端」时自动回退复制交接并唤起客户端（暂不支持终端交互）。
   - **Trae（Trae CN / 国际版）**：本地 `ModularData/ai-agent/database.db` 为 SQLCipher 加密库，插件绝不解密；完全通过 Trae 原生 `hooks.json` 采集新会话。必须由用户在 Trae 设置里打开「全局 Hooks」（建议设为「本地自动运行」）后新会话才会写入 `~/.agent-deck/trae-events/`；因 Trae Hook stdin 不携带 token 与模型名，Token 统计如实显示为 `0`。装有 `traecli` 时支持 `traecli acp serve` 后台委派，未装 CLI 时自动复制任务并唤起 `Trae CN` / `Trae` 桌面端。
   - **WorkBuddy**：仅中国版，独立 CodeBuddy 命令行与桌面端不互通：后台委派（`codebuddy --acp`）与终端跑出的会话只在 Agent Deck 里归到 WorkBuddy，桌面版里看不到。
   - **Qoder**：命令行与桌面端不互通，桌面端没给 token 时显示「未提供」。
   - **Antigravity**：同时追踪 IDE（`~/.gemini/antigravity/brain`）与独立 `agy` CLI（`~/.gemini/antigravity-cli/brain`）的本地及 SSH 远端会话日志，完整支持从 `transcript.jsonl` 在插件内回放与归档对话正文，并同步 `annotations/*.pbtxt` 中的原生标题与归档状态（归档自动翻 `DONE`、取消归档自动重开），支持 `invoke_subagent` / `swarm` 子代理父子归档级联传递；自动过滤消息中的 URL（如 `https://...`）与内部 `.gemini` 状态路径以免误认成项目目录名；通过官方 `agy --input-format stream-json --output-format stream-json`（stdin 传 NDJSON，支持多行/超长提示词）实现后台委派、应用内 `--resume` 续聊与终端 `agy -i` 交接；IDE 与 CLI 会话彼此独立、不支持桌面 IDE 交接，导出正文不含工具结果与内部推理。
   - **DeepSeek Harness**：客户端仍在迭代，委派会话在客户端里可能落到「未分组」，通常需刷新客户端才出现。
   - **OpenCode**：后台与桌面共用会话，但打开桌面端后仍需手动选一次。
   - **Hermes Agent**：没有桌面界面，只能在插件里看，或在终端恢复。后台委派直接拉起单个 `hermes-acp` 实例执行，**不会**转交 Default Agent 或 Hermes `kanban` 编排器二次分配；且独立 `hermes-acp` 只读环境变量 `HERMES_HOME`（默认 `~/.hermes` 即 `default` profile），不解析 `-p/--profile`，也不跟随 `hermes profile use`。终端委派（`hermes chat`）则会跟随 `hermes profile use`。追踪侧同时只读扫描 `$HERMES_HOME/state.db` 与 `$HERMES_HOME/profiles/*/state.db`。
   - **MiniMax Code**：桌面端与 `mcode` 命令行共用本地会话库；打开桌面端后仍需手动选一次会话，只装桌面端未装 `mcode` 时仅追踪不委派。
   - **千问办公（QwenWork）**：只追踪、不能委派；新版客户端的对话已能完整读取，旧日志缺 token 时如实显示为 0。
   - **Grok Bot**：只追踪桌面端，云端沙箱不给逐条 token 时显示「用量未提供」，没有归档概念。
   - **T3 Code / Cindy / Orca 聚合去重**：通过 T3 Code、Cindy 或 Orca 转发/拉起的 Claude Code、Codex、OpenCode、Antigravity 等底层 Agent 会话会自动去重，仅归属对应聚合端，避免在面板、最近列表、菜单栏、自动日记、Dashboard 与安全审计中重复计数；关闭对应的聚合端追踪开关后会立即恢复独立会话显示。
   - **Cindy**：只读追踪本地 `cindy-*.db` / `xdt-maker-*.db`（含 Orca Team 协作层级、精确 token 与 `cindy://session/<id>` 深链跳转），暂不支持后台委派。
   - **Orca**：只读追踪本地 `agent-session-domain.db`（支持 `ORCA_DATA_DIR` / `ORCA_USER_DATA_DIR`、`location.workspaceId` 目录提取与 `orca://` 客户端唤起），暂不支持内置后台委派；自动屏蔽底层拉起的重复会话。因 Orca 库中 `contextUsage.used` 仅记录上下文窗口占用/估算，实际 Token 如实记为 `0`（不虚构计费 token）。
   - **Muse**：只追踪桌面端，云端 VM 无本地 token/模型，保留为 0/未提供。
   - **Kimi Code**：支持追踪 v1.5 / v2 会话（`wire.jsonl` 及 `agents/main/wire.jsonl`，精确统计 token）及通过 `kimi acp` 进行后台委派与应用内续聊（未装 CLI 时可唤起桌面端）。
   - **豆包工作**：只读追踪本地 IndexedDB 中的会话列表元数据（标题与活跃时间），完整正文存于本地加密数据库 `sdk_storage`，插件不解密，token 显示「用量未提供」。
   - **Gemini CLI**：只读追踪 `~/.gemini/tmp/*/chats/session-*.jsonl`（及旧版 `.json`），自动剥离 `<session_context>` / `<hook_context>` 注入块并统计 token；支持 `gemini --acp` 后台委派、应用内追问与终端 `gemini --resume` 续聊（无桌面 GUI）。
   - **ChatCut**：只读追踪 ChatCut 桌面端明文项目对话（macOS 位于 `~/Library/Application Support/ChatCut/{project-locations.json,projects/*/project.chatcutproject/chats/*}`，Windows 位于 `%APPDATA%\ChatCut` / `%LOCALAPPDATA%\ChatCut`，可通过环境变量 `CHATCUT_DATA_DIR` 覆盖，兼容新旧两代会话格式与 `pending-replies/` 运行态），并从其独立隔离目录 `acp-agents/provider-config/{codex,claude,antigravity}-acp` 读取真实模型与 token 用量（与本机独立 `~/.codex` / `~/.claude` / `~/.gemini` 互不重叠；绝不读取凭证与登录文件，缺日志时不估算，显示 `0`）。仅追踪、不支持委派与归档检测，支持 `chatcut://` 唤起客户端；非主力 Agent 默认只扫当天，在侧栏点 `☆` 设为主力即可追踪历史会话。
   - **跨端原生标题与 30 秒增量同步**：Codex、Claude Desktop、Grok Build（原 Cursor）、OpenCode、QwenWork、Qoder、Hermes、MiniMax、TeleAgent、T3 Code、Cindy、Orca 等客户端均已接入统一标题过滤（忽略通用占位标题）与 30 秒增量轮询中的改名 / 归档 / 取消归档同步。
6. **终端交互的实测范围**：表驱动终端注册表已适配 11 家终端（系统终端、iTerm2、Warp、Ghostty、cmux、tmux、WezTerm、Kitty、Alacritty、Tern、Herdr）及 Windows `wt.exe`/`cmd.exe` 回退，但真实交互目视目前仅在 macOS 的 **Tern** 和 **Herdr** 上实测通过；其余终端与 Windows 真机尚待实操验证。
7. **正在做的方向**：派发前可视化上下文、防引用漂移、Windows 真机实测与终端适配，以及更多 Agent 与终端支持，详见 [Roadmap](https://matsuri.site/portfolio/journal-workflow/#wishlist)。

## 六、如何接入自定义 ACP Agent

如果你使用 **Kiro、Mistral Vibe** 或其他支持 ACP（Agent Client Protocol）协议的本地命令行工具：

1. 打开「设置 → 委派 → Agent 配置 → 自定义 ACP Agent」。
2. 填写名称、可执行文件完整路径与启动参数。
3. 如需传递 API Key 或敏感环境变量，使用 `env:VAR_NAME` 或 `secret:KEY_NAME` 语法，避免明文密钥写入笔记库。
4. 保存后即可像内置 Agent 一样在任务行 `@` 呼出并后台委派。

### 示例：指定特定的 Hermes Profile Agent

由于独立的 `hermes-acp` 不读取 `hermes profile use` 且不接受 `-p` 参数，如需指定特定 Profile 执行委派，有三种方式：

1. **多 Profile 独立 `@id` 路由（推荐）**：在「设置 → 委派 → Agent 配置 → 自定义 ACP Agent」为每个 Profile 建一条（例如 ID 填 `hermes-work`）：
   - **方式 A**：命令填 `hermes-acp`，**启动参数留空**，环境变量填 `HERMES_HOME=/Users/<你的用户名>/.hermes/profiles/<profile名>`（必须写绝对路径，不要用 `~`）。
   - **方式 B**：命令填 `hermes`，启动参数填 `-p <profile名> acp`。
   - 保存后即可在任务行里直接 `@hermes-work` 精准委派到该 Profile。
2. **复用内置 Hermes 卡片切换为单个 Profile**：在内置 `Hermes Agent → 更多设置` 里，把「命令行路径」改成 `hermes`、「额外 ACP 参数」填 `-p <profile名>`（插件会拼成 `hermes acp -p <profile名>`）。
3. **仅终端默认切换**：在终端运行 `hermes profile use <profile名>`（仅对终端 `hermes chat` 与 `hermes acp` 生效，对独立 `hermes-acp` 不生效）。

## 七、如何接入企业魔改 / 自研客户端（自定义追踪源）

如果公司内部或社区衍生的客户端（如换了目录的 Claude Code、魔改千问办公、WorkBuddy AI、Pi / OpenClaw 生态或完全自研的本地助手）只需要**会话追踪与自动记日记**，无需委派派活：

1. 打开「设置 → 记录 → 来源与扫描 → **自定义追踪源**」，优先点击右上角 **「扫描发现」**：
   - 自动扫描本机家目录隐藏目录（上限 `300` 个，覆盖 `~/.pi`、`~/.multica`、`~/.openclaw-autoclaw`、`~/.hanako`、`~/.deepseek-cli`、`~/.workbuddy-ai/projects` 等）、系统应用数据目录（`Application Support` / `AppData` / `~/.config` / `~/.local/share`，每个根目录独立 `400` 配额互不挤占）以及 `~/.agent-deck/custom-events/`。
   - 自动识别 **Claude JSONL / OpenCode·千问办公 SQLite / WorkBuddy JSONL / Codex JSONL / 通用 JSONL** 五类格式（自动跳过加密库、内置目录含 `ChatCut` 与 `agent-deck-autolog` 归档噪声）；OpenCode SQLite 会严格校验 3 张核心表齐全，忽略半成品或无关库，扫到后直接 **「一键添加」** 即可。
   - 对 **Claude Desktop / Cowork 3P 魔改端**（如 `Claude-3p`）支持深至 8 层的目录递归；若同级已存在 `.claude/projects/` 对话日志，会自动跳过影子 `audit.jsonl`。
2. 也可以点击 **「+ 添加自定义追踪源」** 手动配置：
   - **选目录自动识别**：点击路径旁的「选择目录」，选完会按最深 8 层与前 20 行日志自动嗅探指纹，并在文件截断时显示 `50+`。
   - **深度魔改 / 完全自研 / Hook 透传（推荐兜底）**：格式选 `通用 JSONL 事件流`（默认监听 `~/.agent-deck/custom-events/<id>/*.jsonl`），点击 **「复制接入 Prompt 给 AI」**，把生成好的路径、极简格式示例与 Hook 规则直接发给你的客户端 AI 或开发助手即可一次接通。
3. **支持格式与交互边界**：
   - 除了最小字段 `{"sid":"...","role":"user"|"assistant","text":"...","at":1770000000000}` 与 `SessionStart` / `UserPromptSubmit` / `PreToolUse` / `Stop` Hook stdin JSON 透传外，现已原生兼容 **Pi Agent / OpenClaw 嵌套 `message` JSONL**（覆盖 Pi、Multica、AutoClaw、Hanako 等）、**首行会话头 JSONL**（如 DeepSeek CLI / Gemini CLI 分支）、**单文件多 `sid` JSONL**（按会话隔离状态、轮次与回放）以及 `.jsonl.zst` / `.jsonl.zstd` 压缩日志。
   - 增删改配置后自动触发强制全量重扫，后建日志目录会自动补挂文件监听；设置页卡片实时展示文件、历史窗口与会话诊断状态（早于默认 14 天窗口的日志可点亮 `☆` 设为主力读取全部历史）。
   - **能力边界**：自定义追踪源支持只读追踪、自动记日记、macOS 菜单栏展示与插件内只读弹窗回放（自动隐藏「在客户端打开」按钮），不支持后台委派；私有 SQLite 或非对话 trace 仍需通过 Hook/脚本导出到 `generic-jsonl`；加密本地库不支持；内置的 8 款远端 CLI 请直接使用下方 **第八节「SSH 远端服务器追踪」**，其余自定义或企业魔改远端端可通过 `rsync` 等方式同步日志到本地后接入自定义追踪源。

## 八、SSH 远端服务器追踪（只读）

如果你想把云端开发机、Linux GPU 服务器或容器环境里跑的 AI 会话集中收拢到 Obsidian，只需只读追踪，无需手动写 `rsync` 脚本：

1. **配置入口与鉴权安全**：
   - 打开「设置 → 记录 → 来源与扫描 → **SSH 远端服务器**」，点 **「+ 添加 SSH 服务器」**，可从 `~/.ssh/config` 下拉选择已有主机别名，或手填别名 / `user@host`。
   - 底层直接复用本机 `~/.ssh/config` 与 `ssh-agent` 免密连接（固定 `BatchMode=yes` 与超时保护），**绝不在 Obsidian 笔记库或设置中保存密码或私钥**。
   - 弹窗内点 **「测试连接」** 即可实时探测远端各 CLI 会话数，并检查 `sqlite3` / `python3` 快照工具是否就绪。
2. **同步机制与缓存隔离**：
   - 按主机独立调度增量同步（支持在「高级选项」调整同步间隔），仅传输最近扫描窗口内有变化的文件：文本日志（JSONL / JSON / `.jsonl.zstd`）基于远端 `mtime` 与本地字节偏移做**增量续传 / 截断重拉**；SQLite 数据库则通过只读模式（`sqlite3 -readonly` / `python3` `mode=ro`）导出 **WAL 安全快照**。
   - 同步结果镜像缓存于本机 `~/.agent-deck/remote-cache/<hostId>/`；主机离线或认证失败时自动触发指数退避并在卡片展示错误摘要；删除服务器配置时自动清空对应缓存目录。
3. **支持追踪的 8 款远端 CLI 与路径覆盖**（高级选项留空即按默认路径自动探测）：
   - **Claude Code**：`~/.claude/projects`、`~/.config/claude/projects`（支持覆盖 Claude 目录）
   - **Codex**：`${CODEX_HOME:-$HOME/.codex}`（支持覆盖 `CODEX_HOME`）
   - **OpenCode**：`~/.local/share/opencode/opencode.db`（WAL 安全快照；支持覆盖 DB 路径）
   - **Antigravity**：`~/.gemini/antigravity/brain` 与 `~/.gemini/antigravity-cli/brain`（`transcript.jsonl`、`task.md`、`annotations/*.pbtxt`）
   - **Gemini CLI**：`${GEMINI_CLI_HOME:-$HOME/.gemini}/tmp/*/chats/session-*.{json,jsonl}`（支持覆盖 Gemini 目录）
   - **Hermes Agent**：`${HERMES_HOME:-$HOME/.hermes}/{state.db,profiles/*/state.db}`（WAL 安全快照；支持覆盖 `HERMES_HOME`）
   - **Kimi CLI**：`${KIMI_CODE_HOME:-$HOME/.kimi-code}/sessions` 与 `${KIMI_HOME:-$HOME/.kimi}/sessions`（支持覆盖 Kimi 目录）
   - **DeepSeek Harness（DSH）**：`~/.dsh/sessions/*.jsonl{.zstd,.zst}`
4. **界面展现与只读边界**：
   - **按主机筛选与项目隔离**：当配置了远端服务器时，侧栏（「现在 / 最近」）与协作回顾 Dashboard 自动出现 **主机筛选器**（全部主机 / 本机 / 各远端主机）；远端项目分组与自动日记标题统一带有 `<主机名>:<项目名>` 前缀，与本机同名仓库严格隔离。
   - **只读与归档**：远端会话卡片与对话弹窗展示所属服务器徽章，支持完整回放与「保存对话到笔记」，**禁用本地客户端跳转、终端续聊与后台委派**（提示「远端 SSH 只读会话」）。
