**中文** ｜ [English](FAQ-and-Troubleshooting.en)

# 常见问题与排错（FAQ & Troubleshooting）

## 1. macOS 上提示找不到 CLI（如 `claude`、`codex`、`mcode`、`t3`）

从 macOS 图形界面（Dock / Spotlight）启动 Obsidian 时，往往不会继承你在 `.zshrc` 里配置的 `PATH`。

- **解决方法**：在终端运行 `which <命令名>` 获取完整路径（例如 `/opt/homebrew/bin/claude`），填入「设置 → 委派 → Agent 配置」对应客户端的二进制路径框中，再点「检查」。
- 注意：「检查」按钮只验证路径与版本，登录状态请在对应客户端或终端里确认。

## 2. Cursor / Trae 会话没有出现在面板里

### Cursor
- 需要 **Cursor 3.30.14+**。
- 请在插件设置「记录 → 更多设置 → Cursor Hooks」点击安装并更新 Hooks（会写入 `~/.cursor/hooks.json`）。
- 仅追踪安装 Hooks 之后的新会话，不做旧版历史回填；装有 Cursor CLI（`agent` / `cursor-agent`）时支持后台 `agent acp` 委派，未装时自动回退为复制任务并唤起桌面端。

### Trae（Trae CN / 国际版）
Trae 本地 `ModularData/ai-agent/database.db` 为 SQLCipher 加密数据库（Agent Deck 不解密），改由 Hooks 被动采集事件到 `~/.agent-deck/trae-events/*.jsonl`，使用前需完成以下前置步骤：
1. 在 Obsidian「Agent Deck 设置 → 记录 → 更多设置 → Trae Hooks」点击 **安装 Hooks**（自动写入 `~/.agent-deck/hooks/trae-hook.mjs` 并合并进 `~/.trae-cn/hooks.json` / `~/.trae/hooks.json`，含合法正则 `matcher: ".*"`）。
2. 打开 **Trae → 设置 → Hooks**：
   - 必须开启 **「全局 Hooks」** 开关（Trae 默认关闭）。
   - 建议将 Hooks **命令运行方式** 设为 **「本地自动运行」**，避免沙箱拦截对 `~/.agent-deck/trae-events/` 的写入。
3. **重启 Trae 或新建一轮对话**，之后所有新对话与工具调用会实时同步到 Agent Deck；历史旧对话不回填。
4. **委派说明**：如果本机装有 `traecli`，支持 `traecli acp serve` 后台委派；若只安装了 Trae 桌面版，则自动降级为复制任务并唤起客户端（粘贴发送后由 Hooks 认领会话）。

## 3. Windows 平台支持情况如何？

当前日常验证以 macOS 为主。Windows 上已适配：
- 基础会话追踪（本地 SQLite 库优先使用 Obsidian 内置 `node:sqlite`，Windows 与 macOS 均无需额外安装 `sqlite3`；仅在老旧运行时回退系统 `sqlite3` CLI）
- Dashboard、自动记日记、记忆库、分形看板
- 后台 CLI / ACP 委派（含安全原生参数透传与 npm `cmd-shim` CLI 探测）
- 终端交互与续聊（可选系统终端 / WezTerm / Warp / Alacritty / Tern / Herdr / WSL tmux，已在 Windows Server 2025 实测系统终端、WezTerm 与 WSL tmux）

Windows 上**暂不支持**（会安全降级、不报错）：
- 部分仅支持 macOS 窗口控制客户端的桌面唤起（详见支持矩阵）
- Claude Desktop 桌面端会话追踪
- 菜单栏助手（macOS 专属）

欢迎 Windows 用户在 [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues) 反馈真机使用情况。

## 4. 如何安全配置 API Key 与自定义 ACP 环境变量？

切勿把明文 API Key 直接存进可能同步到 Git / 云盘的 Vault 里。Agent Deck 支持两种安全引用语法：

- `env:OPENAI_API_KEY`：从系统环境变量读取
- `secret:my_key_name`：从本机安全凭据存储读取

## 5. 为什么某些会话的 Token 显示为 0 或「未提供」？

Agent Deck 坚持 **口径诚实原则**：如果某个客户端的本地日志或云端沙箱没有提供逐条实际 Token（例如 **Trae Hooks** 未下发 token/模型字段、**Orca** `turn.contextUsage.used.kind = "estimate"` 仅为上下文窗口估算、以及 **Grok Bot**、**Muse**、**豆包工作**、**Qoder** 桌面端部分记录、旧版千问办公 JSONL 等；**ChatCut** 仅在命中其隔离 ACP 日志时记入真实 token，未命中时不估算），插件会如实显示 0 或「未提供」，绝不通过字数估算伪造计费数据。

## 6. 担心抢在 Templater 之前新建空日记，或跨天续聊怎么记？

- **缺日记引导与防抢跑**：首次检测到今日日记缺失时会弹出统一引导窗（与螺旋日程同步 `journalPolicy`）。如果你用 Templater 或喜欢手动建日记，选择 **「自己手动新建」** 即可——包括快速记录在内的所有后台写入都会静默等待，直到今日日记存在后再追加。
- **跨天续聊**：昨天或更早开始的会话今天继续聊时，原起始日条目不会丢，当天日记只会追加一行轻量 `- 📎 续聊 [[起始日#^blockId|任务标题]] · ...` 引用行（自动确保起始条目带永久块锚以便点击直达，不影响原会话时长统计）。

## 7. 为什么派活会提示「当前主线已有 3/3 个活跃会话」？

这是内置的 **WIP 主线槽位软护栏**（默认上限 `3`，防并行过载导致注意力碎裂）：
- 你依然可以在确认窗直接发送，或点击 **「暂存待派发 (todo4AI)」** 把任务存入待派发队列，等手头空出槽位时再一键「发送下一条」。
- 对于不急着盯结果的后台任务，可勾选 **「以辅助并发模式派出」** 或右键会话卡片 **「降为辅助并发」**，不会挤占主线槽位。
- 如需修改上限或关闭，可在 **「设置 → 委派 → 多任务与终端 → 主线槽位上限」** 切换为 `1–10` 或「关闭」。

## 8. 公司内部的魔改版或自研客户端怎么接入追踪与自动记日记？

无需手写改插件代码，打开 **「设置 → 记录 → 来源与扫描 → 自定义追踪源」**：
1. 先点右上角 **「扫描发现」**，会自动在本机隐藏目录、`Application Support` / `AppData`、`~/.config` / `~/.local/share` 和 `~/.agent-deck/custom-events/` 中识别兼容日志（魔改 Claude / `Claude-3p`、千问办公 / OpenCode、**WorkBuddy AI**、Codex、**Pi / OpenClaw 嵌套 JSONL**（如 Pi、Multica、AutoClaw、Hanako）、DeepSeek CLI、单文件多会话及 `.jsonl.zst` 压缩日志），自动忽略内置目录与 `agent-deck-autolog` 导出噪声，找到后直接 **「一键添加」** 即可。点击会话卡片或日记链接会直接在插件内弹出只读对话回放；若最近修改早于默认 14 天窗口，点亮卡片 `☆` 设为主力或调大历史天数即可读取。
2. 如果你的客户端使用了私有格式或加密库，点 **「+ 添加自定义追踪源」** 选 **「通用 JSONL 事件流」**，用弹窗里的 **「复制接入 Prompt 给 AI」** 发给客户端内置 AI 或开发助手，让它把对话或 Hook 事件按极简 JSONL 追加写入 `~/.agent-deck/custom-events/<id>/` 即可。详情见 [[支持的 Agent 与主流模型\|Supported-Agents-and-Models]]。

## 9. 为什么 ChatCut（或其他非主力 Agent）只显示今天的会话，不显示历史记录？

出于扫描性能考虑，只有点亮 `☆` 设为 **主力 Agent** 的客户端才会扫描历史会话，其余非主力 Agent 默认只读取当天新建或活跃的会话。
- 在侧栏 **Agents** 面板点亮 ChatCut 卡片上的 `☆`（或在「设置 → 委派 / 记录」里加入主力）即可展示往日项目会话。
- 若你的 ChatCut 数据存放在自定义位置，可设置环境变量 `CHATCUT_DATA_DIR` 指向该目录后重新扫描。

## 10. 日记里的 `^ad-*` 块号和 `<!-- ad-turn/... -->` 隐藏注释什么时候会自动清除？

这些跟踪锚点按 **任务完成/归档状态** 清理，而 **不会仅仅因为过了午夜零点** 就被清除：
- 当任务进入完成状态（`DONE` / `CANCELED` / `CANCELLED` / `FAILED`）或被归档整理时，插件会自动清除该任务下生成的 `^ad-*`（及各 Agent 块号）和 `<!-- ad-turn/clock/summary/cont:... -->` 注释。
- 仍处于 `TODO` / `DOING` / `PAUSED` / `TOREVIEW` 等未完成状态的条目，在过零点后仍会保留块号与注释以便继续同步更新。
- 若某条旧任务曾被其他日期日记的 `- 📎 续聊 [[起始日#^blockId|...]]` 引用，其起始源条目的块号即使标为 `DONE` 也会被保留，确保跨天跳转链接不失效。

## 11. 如何追踪远程 SSH 服务器上的 Agent 会话？连接测试失败怎么排查？

在 **「设置 → 记录 → 来源与扫描 → SSH 远端服务器」** 添加主机即可免密增量追踪 **Claude Code、Codex、OpenCode、Antigravity、Gemini CLI、Hermes、Kimi CLI、DSH** 共 8 款远端 CLI：
- **认证与免密前提**：插件始终以非交互模式（`BatchMode=yes`）调用本机 `ssh`，不会弹窗输密码，也不在 Vault 保存密钥。请先在本机终端确认 `ssh -o BatchMode=yes <Host别名或user@ip> true` 可直接返回 0（使用私钥时请提前加入 `~/.ssh/config` 或 `ssh-add` 加载进 `ssh-agent`）。
- **OpenCode / Hermes 数据库快照**：这两类客户端使用 SQLite（含 WAL），建议确保远端机器已安装 `sqlite3`（或具备 `python3` 内置 `sqlite3` 模块）以执行安全的在线快照；否则测试连接可能正常但对应数据库无法拉取。
- **自定义数据目录**：若远端修改了 `CODEX_HOME`、`HERMES_HOME`、`GEMINI_CLI_HOME`、`KIMI_HOME` 或 Claude/OpenCode 路径，可在添加弹窗展开 **「高级选项（远端路径覆盖与同步间隔）」** 填写自定义路径（支持 `~`）。更多说明见 [[支持的 Agent 与主流模型\|Supported-Agents-and-Models]]。

## 12. 为什么我的项目或日记里的任务没有出现在「项目任务看板」里？

请按下面 4 点排查：
1. **项目入口是否被识别**：看板只汇总「设置 → 委派 → 路由与发送规则 → 项目文件夹」里已登记的项目、frontmatter 标有 `type: project` 的项目笔记，以及近期本地会话发现的项目文件夹。仅在侧栏「项目」页手动 **添加项目文件夹** 且尚未发生会话、也没有同名 `type: project` 笔记时，建议同时在笔记顶部加上 `type: project` 或在设置中登记。
2. **笔记或任务是否带有项目归属信号**：
   - 顶层项目笔记自身的所有任务都会归入该项目；
   - 若把梳理日志放在同名独占项目目录（如 `MemoryOS/MemoryOS.md`）或属性指定的 `log-folder` 下，无需逐篇打标签即可自动归属；如果多家项目笔记混放在同一共享目录且未设 `log-folder`，则必须在任务行、父级列表、上级标题里写 `[[项目名]]`，或在笔记属性声明 `project:` / `project-folder:`；
   - 每日日记里的任务会扫描最近 60 篇以及通过双链/反向链接关联到项目笔记的任意日期日记（含历史与未来）。
3. **是否被隐私或排除目录过滤**：标了 `private: true` 的笔记、设置里「不注入目录」、Obsidian 模板 / Templater 目录、`Agent Deck/{派发,Answers,交接,工作日志,locales,记忆,共享记忆}` 及 AI 记录子树都不会进入看板。
4. **未写进笔记的会话**：确认看板顶部已勾选 **含外部会话**。完整归属规则见 [[项目管理：文件夹、笔记与任务看板\|Project-Management]]。

## 13. 开启 Codex / DeepSeek Harness 项目笔记软链接失败或提示规则冲突怎么办？

为防止误覆写你手写的规则文件，启用 **项目笔记软链接…** 时会先执行安全检查：
- **目标笔记限制**：必须是 Vault 内非私密（未标 `private: true`）、不在排除目录与隐藏目录下的 Markdown 笔记；远端 SSH 项目不提供软链接操作。
- **规则文件冲突**：如果项目根目录已经存在 `AGENTS.override.md`、`CLAUDE.local.md`，或在缺少 `AGENTS.md` 时已存在 `CLAUDE.md`（避免新建 `AGENTS.md` 遮蔽其他客户端的回退规则），或已经存在非插件创建的同名 `AGENTS.local.md`、手工改写过受管提示块，插件会拒绝改动并保留原文件。
- **Windows 权限**：Windows 创建符号链接可能需要先在系统设置中开启「开发者模式」。
- **安全解除**：换绑笔记、移动文件或将笔记改为 `private: true` 前，先在侧栏项目行的 **更多项目操作 → 项目笔记软链接…** 中解除链接；解除后会还原 `AGENTS.md` 并删除 `AGENTS.local.md`，不会影响 Vault 原笔记。

## 14. 遇到 Bug 如何提交有效反馈？

1. 在 Obsidian 命令面板运行 **「导出脱敏诊断报告」**（会自动对路径、密钥与敏感信息脱敏）。
2. 前往 [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues) 提交问题，附上你的操作系统、Obsidian 版本、涉及的客户端名称及诊断摘要。

## 15. 多设备（公司 / 家用台式 / 笔记本）配合 Obsidian Sync 怎么用？

Agent Deck 对多设备与 Obsidian Sync 做了分层隔离，可以放心同时同步笔记与插件配置：
- **自动隔离本机路径与运行态**：`projectFolders`、`delegate.<agent>.path/cwd`、终端选择、自定义追踪源与 `autoLogState` / `workLog` / `jobs` 等全部存入本机独享的 `~/.agent-deck/state.sqlite`（首次拆离自动在 `~/.agent-deck/backups/` 留只读备份）；Vault 内 `data.json` 仅保留跨机共享的声明配置与路径无关的项目元数据（`ui.sidebarProjects.sharedByName`），并在外部同步变更后原地热重载。
- **用量统计无冲突合并**：每台桌面端只写入自己的 `usage-devices/<deviceId>.json` 分片（兼容只读旧版 `usage.json`），Dashboard 与移动端自动合并多机数据，并按会话 ID 对本地记录与 SSH 远端追踪副本去重，避免双倍计费。
- **日记与本地日志边界**：本机 AI 客户端原始聊天日志不跨机同步，未归档的完整回放与原会话续聊需在对应设备上查看（或开启 SSH 远端追踪跨机汇总）；后台自动清理仅处理本机已知会话，不提前剥离其他设备刚标 `DONE` 的缓冲锚点，写冲突回滚也会同步恢复 `autoLogSeen`。
