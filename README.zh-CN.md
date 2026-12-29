> **目前此项目还比较早期，正在快速迭代中，可能 bug 较多或体验上略粗糙。欢迎提 [Issue](https://github.com/MatsuriMW/obsidian-agent-deck/issues)、[PR](https://github.com/MatsuriMW/obsidian-agent-deck/pulls)，去[用户群](#用户群)反馈，或者给我发邮件（[matsuriismywaifu@gmail.com](mailto:matsuriismywaifu@gmail.com)）。**

<div align="center">

<img src="assets/hero-banner.svg" width="100%" alt="Agent Deck — 以 Markdown 为正本的多客户端 AI 总控台与长期记忆闭环" />

<br />

[English](README.md) · **简体中文**

[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-3b82f6.svg)](LICENSE)
[![CI](https://github.com/MatsuriMW/obsidian-agent-deck/actions/workflows/ci.yml/badge.svg)](https://github.com/MatsuriMW/obsidian-agent-deck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/MatsuriMW/obsidian-agent-deck?color=ef5b5b&label=release)](https://github.com/MatsuriMW/obsidian-agent-deck/releases)

[**安装插件**](#安装) · [Wiki 文档](https://github.com/MatsuriMW/obsidian-agent-deck/wiki) · [Roadmap](https://matsuri.site/portfolio/journal-workflow/#wishlist) · [更新日志](CHANGELOG.md) · [用户群](#用户群) · [Discussions](https://github.com/MatsuriMW/obsidian-agent-deck/discussions)

</div>

<p align="center">
  <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.2.1/agent-deck-demo-4k60.mp4"><img src="assets/demo.gif" width="800" alt="Agent Deck 演示：会话卡片拖到日记里的任务上绑定，任务拖到 Agent 上委派，状态和结论写回日记"></a>
</p>

<p align="center">25 秒演示 · 点图看 <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.2.1/agent-deck-demo-4k60.mp4">4K60 有声版</a> ｜ 国内可看：<a href="https://matsuri.site/demo/agent-deck/">matsuri.site/demo/agent-deck</a></p>

Agent Deck 把散落在各个客户端的 AI 会话收拢到 Obsidian，打造**你在 Obsidian 上能体验到的最好的多智能体协作工作台**，并坚持让 **Markdown、大纲和日记成为唯一正本**：
- **多客户端总控台与多智能体协作工作台**：侧栏 **项目** 页与 **6 视图跨笔记项目任务看板**（**待决策 / 进行中 / 待派发 / 智能体 / 看板 / 全部**，溢出菜单可切 **预估时间**）双向锁定联动，打开看板时侧栏自动聚焦对应项目并隐藏重复刻度尺。配备双模式顶部 **注意力刻度尺**（**列序** 1:1 映射可拖拽列序，或等距 **时间轴** 支持 `7d / 30d / 90d / 全部`、**任务 / 会话 / `/btw` / 记忆** 四图层开关、诚实「未标日期」胶囊、Pin 快捷槽、悬停防裁切预览与点击顶格跳转）与 **双模式实时搜索投影**（`/` 聚焦、IME 保护、`Enter`/`Shift+Enter` 步进高亮）。内置 3 档密度浮窗、**项目规则（`AGENTS.md` / `CLAUDE.md`）双向同步**、4 类参考资料、Markdown 卡片右键安全三角菜单、单卡下钻 / Grill-me / AI 拓展，以及粘性输入框快速添加 TODO；从日记或笔记任务行直接派活，进度、用时、Token 与结论写回原处，并原地切换大纲 / 表格 / 卡片 / 时间线 / 分形看板。
- **主流模型全覆盖**：通过本地客户端、自定义 ACP CLI 及 OpenAI 兼容接口，全面支持 **Claude、GPT / Codex、Gemini、DeepSeek、Qwen（千问）、MiniMax、Kimi、豆包、Grok** 等主流模型及本地 Ollama，汇总跨客户端用量与项目投入。
- **深度适配中文 Agent 客户端**：除国际主流工具外，特别为中文开发者和办公场景常见的一系列 Agent 客户端与创作工具实现了本地追踪（及部分委派/续聊），涵盖 **DeepSeek Harness、MiniMax Code（`mcode`）、千问办公（QwenWork）、Qoder、WorkBuddy（中国版）、Kimi Code、豆包工作、TeleAgent（星辰超级智能体）、Trae（Trae CN / 国际版）、ChatCut（视频剪辑代理）**，并持续扩展中。
- **长期记忆闭环**：AI 产出的记录、派发快照、技能卡与 **Dreaming 长期记忆**全部以普通 Markdown 落回笔记库，可编辑、可审阅、可溯源，下次派活自动按相关度注入，形成「干活 → 记日记 → 提炼记忆 → 反哺下次派发」的闭环。

> **第一阶段目标（Milestone 1）**：成为一个有效的 **AI 上下文提供者**——把你的笔记、日记、项目任务与提炼后的长期记忆，按相关度低噪、可审阅、可溯源地持续供给所有接入的 AI Agent。

## 愿景

重新设计harness，是为了从不同的 Agent 客户端里持续收集用户的会话和工作记录，把它们整理成可复用的上下文，交给[时间管理](https://github.com/MatsuriMW/nautilus-spiral)、[沉淀记忆](https://github.com/MatsuriMW/obsidian-agent-deck)，[反哺人类](https://github.com/MatsuriMW/card-walk)。这些上下文也会作为 context layer 持续起效。

## 目录

- [0. 一眼看懂](#0-一眼看懂)
- [1. 多 Agent 会话追踪面板](#1-多-agent-会话追踪面板)
- [2. 从笔记委派任务](#2-从笔记委派任务)
- [3. 项目管理、协作工作台与分形看板](#3-项目管理协作工作台与分形看板)
- [4. 人机共写日记、整理与归档](#4-人机共写日记整理与归档)
- [在agent deck里你可以如何去对于 AI 自动记录的内容进行操作](#在agent-deck里你可以如何去对于-ai-自动记录的内容进行操作)
- [5. 协作回顾 Dashboard 与安全回放](#5-协作回顾-dashboard-与安全回放)
- [6. 笔记即上下文](#6-笔记即上下文)
- [7. 菜单栏、Dreaming 与多语言界面](#7-菜单栏dreaming-与多语言界面)
- [支持的 Agent、依赖与边界](#支持的-agent依赖与边界)
- [安装](#安装)
- [用户群](#用户群)
- [隐私与开源协议](#隐私与开源协议)

## 核心功能

### 0. 一眼看懂

侧栏看住所有 Agent，笔记里派活；同一条 AI 记录还能切四种视图看，最后用看板和仪表盘回顾产出。

<p align="center">
  <img src="assets/shadow/ai-record-views.webp" width="880" alt="同一条 AI 自动记录的四种视图：大纲、表格、卡片与时间线">
</p>
<p align="center"><b>四种记录视图</b>：同一条记录随块切换，不用改写底层 Markdown。</p>

<p align="center">
  <img src="assets/shadow/fractal-board-views.png" width="840" alt="原地分形看板：左边是 Markdown 大纲，右边是按子组展开的看板">
</p>
<p align="center"><b>原地分形看板</b>：同一份 Markdown，大纲和看板随时切换，拖动卡片就改状态。</p>

<p align="center">
  <img src="assets/shadow/dashboard.png" width="840" alt="协作回顾 Dashboard：Token 热力图、作息分布、Agent 与模型分布、项目投入">
</p>
<p align="center"><b>协作回顾 Dashboard</b>：每天用了多少、花在哪个项目、哪个 Agent 最忙。</p>

### 1. 多 Agent 会话追踪面板

- **统一收拢 22 类内置 Agent + 自定义 ACP 与自定义追踪源**：Claude Code、Codex、WorkBuddy、DeepSeek Harness、Antigravity、OpenCode、Qoder、Hermes Agent、MiniMax Code、千问办公（QwenWork）、TeleAgent（星辰超级智能体）、Cursor、Trae、Grok Bot、T3 Code、Cindy、Orca、Muse、Kimi Code、豆包工作、Gemini CLI、ChatCut；委派侧支持任意兼容 ACP 协议的 CLI（如 Kiro、Mistral Vibe 等），追踪侧支持 **「自定义追踪源」**（支持一键 **「扫描发现」** 深入家目录/`~/.config`/应用目录，识别魔改版 Claude/`Claude-3p`、WorkBuddy AI、千问办公 / OpenCode、Codex、**Pi / OpenClaw 嵌套 JSONL**（如 Pi、Multica、AutoClaw、Hanako）、DeepSeek CLI、单文件多会话、`.jsonl.zst` 压缩日志与 Hook 透传，并支持插件内只读回放）。
- **SSH 远端服务器追踪（只读）**：复用本机 `~/.ssh/config` 与 `ssh-agent` 免密增量同步远端 **Claude Code、Codex、OpenCode、Antigravity、Gemini CLI、Hermes、Kimi CLI、DeepSeek Harness（DSH）** 8 款 CLI 日志（OpenCode / Hermes 采用远端 `sqlite3 .backup` WAL 安全快照），缓存至本机 `~/.agent-deck/remote-cache/`；侧栏支持按主机筛选并以 `<主机名>:<项目名>` 自动区分同目录项目，支持插件内只读对话回放与归档。
- **按项目看现在与「总览 | 项目」切换**：侧栏「现在」默认按工作区项目收拢活跃会话，也可以按状态（等你 / 待认领 / 在跑 / 异常）或直接平铺成列表；顶部切换条支持随时切入 **「总览 | 项目」** 视图管理本地项目文件夹（支持置顶、A/B/C 优先级、拖拽排序、备注、手动添加 `0` 会话文件夹，以及在日记顶部一键添加当天发现的本地项目），Codex 桌面端移动线程后也会同步更新项目归属；自动识别并归并 bare-mirror（`*.git/worktrees`）与临时工作树到主项目，不污染项目登记或派发根；「最近的会话」支持 7 / 30 / 120 天切换，并按 Agent 或项目叠放；侧栏配备行为驱动的自适应引导，按真实使用进度提示下一步并自动采用纯模板。
- **状态一眼可见**：区分运行中、等待回复、需要确认、到达限额、暂停、出错与已完成；子代理会话缩进跟在母会话下面，点卡片即可切回对应客户端或终端标签。
- **`/btw` 旁问识别隔离与原文抽屉**：自动识别字面 `/btw`、Claude XML / sidechain / `<local-command-stdout>` / 子代理回答、DSH 旁问与 Antigravity 分叉旁问（经 `parent_references` 关联母会话）；纯旁问不再污染任务列表、自动日记、同步与 LLM 标题队列（Token 与活跃时长照常计入），并在主会话原文弹窗内以可折叠抽屉就近展示。
- **原生会话名称同步与零依赖读取**：跨客户端统一优先同步本地原生会话标题与重命名（如 Codex、Claude、Cursor 等），不被首句摘要或泛化占位词覆写；基于 Obsidian 内置 `node:sqlite` 只读解析本地库，Windows 与 macOS 均无需额外安装 `sqlite3`。
- **主力与搜索**：最多设三个主力 Agent（读全部历史，其余只读当天），也可以按标题、项目、模型或正文搜索所有本地会话。

### 2. 从笔记委派任务

- **三种派活方式**：点光标所在那一段末尾的纸飞机（任务行、`💬` 回传日志、普通段落都算），把笔记列表项拖到侧栏的 Agent 卡片上，或直接在任务行里输入 `@` 选 Agent、再输入 `/` 选模型和推理强度。
- **发送前看得见**：可预览正文与子块、切换项目目录、选择这一次的工作模式和权限；从子任务派发时会自动带上母项链与相关笔记摘录。
- **任务里能对话**：Agent 在结尾提问时，任务下方会多出一行 `❓`，并收进侧栏「回复信箱」；在笔记里手写 `✍️ 答：…` 也能直接发回去，不必回客户端翻记录。
- **拖拽绑定**：会话卡片（或编辑器里已有的 AI 记录行尾把柄）拖到任务行上默认**挂为缩进子块**，不改写母块原文与时间；按住 `⌥` 可 1:1 直接绑定或合并，拖到空白行即新建任务；后台任务在母块下显示一条进度，可随时取消或重试。

### 3. 项目管理、协作工作台与分形看板

<p align="center">
  <img src="assets/shadow/sidebar-project-task-board.webp" width="760" alt="侧栏「总览 | 项目」项目页与跨笔记项目任务看板入口">
</p>

<p align="center">
  <img src="assets/shadow/project-task-board-overview.webp" width="880" alt="跨笔记项目任务看板与右侧栏「项目」单项目炭黑联动视图">
</p>
<p align="center"><b>跨笔记项目任务看板 × 侧栏联动</b>：顶栏左锚点切换项目、6 主视图与可拖拽持久化列序，打开看板时侧栏自动单项目锁定并隐藏重复刻度尺。</p>

<p align="center">
  <img src="assets/shadow/attention-ruler-guide.webp" width="840" alt="注意力刻度尺语义色、叠瓦深度、1:1 列序同步、悬停预览与 Pin 快捷槽说明">
</p>
<p align="center"><b>注意力刻度尺与 Pin 快捷槽</b>：与笔记关键词 100% 同源语义色，悬停预览防裁切、点击跨视图自动展开并顶格定位对应卡片。</p>

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/attention-ruler-time-axis.webp" width="840" alt="注意力刻度尺等距时间轴模式：7d/30d/90d/全部窗口、4 层独立开关与右侧未标日期胶囊">
</p>
<p align="center"><b>等距时间轴模式（v1.29.0）</b>：在「列序」之外按真实日期等距铺陈，支持 <code>7d / 30d / 90d / 全部</code>、<code>任务 / 会话 / /btw / 记忆</code> 四层独立筛选与「未标日期」胶囊抽屉。</p>

<p align="center">
  <img src="https://matsuri.site/images/agent-deck-guide/attention-ruler-search-projection.webp" width="840" alt="注意力刻度尺双模式实时搜索投影与步进定位：时间轴模式与列序模式命中高亮">
</p>
<p align="center"><b>双模式实时搜索投影（v1.29.0）</b>：输入关键词原地高亮命中并压暗未命中项，琥珀圆点标记命中，支持 <code>&lt; / &gt;</code> 逐步跳至对应卡片、<code>/btw</code> 与记忆。</p>

<p align="center">
  <img src="assets/shadow/project-board-features.webp" width="860" alt="单卡专注批阅分栏、项目规则 AGENTS.md/CLAUDE.md 双向同步与卡片右键安全三角菜单">
</p>
<p align="center"><b>核心工作流细节</b>：单卡专注批阅分栏（步数标尺 × 时间线 × Grill-me / AI 拓展）、本地项目规则双向同步 + 4 类参考资料，以及右键安全三角状态与会话入口。</p>

- **侧栏「项目」页与本地项目文件夹管理**：将侧栏顶部切到 **项目**，统一收拢会话发现的工作区、手动 **添加项目文件夹**（即使近期 `0` 会话也常驻显示）以及从每日日记顶部 **尚未添加的项目文件夹** 一键添加的本地目录（不改动日记正文）；支持 **置顶项目**、`A / B / C` 优先级、同组拖拽排序与恢复、备注、移除与还原，并在 Codex 桌面端移动项目后自动同步最新归属；工作台顶部「选择项目」与侧栏项目列表保持自动同步，侧栏卡片与「等你」状态统一采用低干扰炭黑渐变视觉，打开项目看板时右侧栏自动锁定仅展示当前项目并隐藏重复刻度尺。
- **绑定项目笔记与 Codex / DeepSeek Harness 软链接自动注入**：点击项目行笔记图标即可模糊搜索并绑定 Vault 内的任意 Markdown 笔记（主页、梳理日志或长期文档）实现一键直达。本地项目绑定可信笔记时默认勾选 **自动注入项目笔记（Codex / DeepSeek Harness）**（可取消勾选仅保存绑定）：确认后在项目根目录创建指向原笔记的 `AGENTS.local.md` 软链接并向 `AGENTS.md` 追加可撤销读取提示（DeepSeek Harness 直接载入规则上下文，Codex 按提示读取；自动拒绝私密/排除笔记及规则文件冲突；请勿将链接提交到 Git；随时可从 **更多项目操作 → 项目笔记软链接…** 一键解除）。
- **跨笔记项目任务看板与完整多智能体协作工作台**：提供 **待决策 / 进行中 / 待派发 / 智能体 / 看板 / 全部** 6 个主视图（溢出菜单支持切换 **预估时间**、重置列顺序与重置刻度尺排序），可从侧栏项目行、分形看板「全项目看板」或命令面板打开，并完成 8 路有界并发冷扫优化（大型本地库冷扫由 >2 分钟降至 <3 秒）。集成固定吸顶双模式 **注意力刻度尺**（默认 **列序** 1:1 映射可拖拽列序，或切换等距 **时间轴** 查看 `7d / 30d / 90d / 全部` 窗口、周末/月带、**任务 / 会话 / `/btw` / 记忆** 四图层开关与绝不读取 `file.stat.mtime` 的诚实「未标日期」胶囊，配防裁切悬停浮窗与点击顶格跳转）、**双模式实时搜索投影**（`/` 聚焦、IME 保护、`Enter`/`Shift+Enter` 步进：列序模式压淡非命中保留列地理，时间轴模式跨四图层点亮时间簇）与 **Pin 快捷槽**（≤5 项）、左下角放大镜 **3 档密度浮窗**（简洁 / 详情 / 技术，支持全域或单卡聚焦范围）、**项目规则（`AGENTS.md` / `CLAUDE.md`）双向实时同步**（结构化 Goals / Non-Goals 与原文双模式 + 外部修改冲突保护）与 **4 类参考资料**（参考笔记 / 本地文件 / 库内文件夹 / 本地文件夹）、卡片全量 **Markdown 渲染**、Logseq 状态图标、**右键安全三角菜单**（二级分组状态菜单、多选批量派发、**查看会话记录**、优先级/重要度/预计耗时/编辑标题）、**单卡下钻 / 专注批阅**（顶部步数标尺 + Grill-me / AI 拓展）、吸顶输入条快速向项目笔记或今日日记追加 TODO，并将 `type: project` 顶层笔记、专属子梳理日志、全日期日记与外部会话去重汇总，同时严格隔离 `private: true`、排除目录、模板与 `Agent Deck/` 生成目录。
- **项目笔记 ↔ 每日日记双向镜像与后台同步**：在项目笔记或其他非日记笔记派发任务时，默认会在当天日记自动挂入 `- ![[项目笔记#^块号]]` 镜像方便同步跟进；将外部会话自动挂镜像到同名项目笔记默认关闭，以保持顶层项目笔记清爽，需要时可在设置开启或在侧栏点 **同步今日会话镜像到项目笔记** 按需挂载；即使项目笔记未在标签页打开，后台仍会持续同步关联会话的后续轮次与长回答归档。

> 项目文件夹、日记与库内笔记归属规则及看板完整说明见 Wiki：[**项目管理完整指南**](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Project-Management)。

- **小队预设与就绪配队**：内置全栈开发、排错重构、调研与文档、深度研报、深度写作五套小队，自动避开未安装 CLI 或撞限额的 Agent 并按负载分配；支持切换拆解模型（含 JSON 自动修复重试）与快速模板拆分，同批涉及相同文件时主动预警并支持「一键错峰排批」。
- **分批依赖与管家闭环**：子任务支持按 `第 1 / 2 / 3 批` 编排并发，前批完成后自动携带上游摘要接力下一批；全部完成后由管家 Agent 汇总产出并推回 `DONE / TOREVIEW`。遇到限额或故障时支持在看板一键「重派失败项」（自动改派健康 Agent）或切换管家重试汇总，结束后展示可收起的总结条。
- **管家中途看护**：协作波次超过 15 分钟没有新输出时提醒一次，并把情况写回子卡。
- **原地看板**：任意有多个直接子任务的块，行尾会出现「看板 N」，点一下就在当前笔记里变成看板，支持按状态分列或按子组分列、卡片下钻、跨列拖拽、批量改状态、置顶与待接力批次提示；实时预览下可完整交互，阅读视图下可只读预览。
- **镜像卡**：用 `![[笔记#^块号]]` 引用别的笔记里的任务，看板里显示为镜像，改状态直接回写原笔记。

### 4. 人机共写日记、整理与归档

默认数据目录采用精简三桶结构：**`归档/`**（`已完成任务.md`、`对话/`、`工作日志/`、`导出/`）、**`记忆/`**、**`流转/`**（`派发/`、`任务/`、`交接/`）；`共享记忆/` 作为按需创建的同级独立目录，严格隔离私有与共享范围。旧版目录仍可兼容读取，可在 **设置 → 记录 → 整理为精简 3 目录** 点击 **一键整理** 迁入新布局。若需自定义根路径，可在 **设置 → Agent Deck → 记录 → 日记与归档 → Agent Deck 数据目录** 填写库内相对路径（如 `资料/AI`），点击 **切换并迁移**；升级时不会自动搬动文件，同名冲突会保留两份并提示原位置。

- **自动记日记与项目双链**：定时扫描当天会话，自动匹配或新建日记任务行，同步状态、活动时段和每轮记录；默认采用**子块 `- ⏱` 计时模式**（母块原文与预估时长/排程不受干扰，方便与螺旋日程对照「预计 vs 实际」，亦可在设置中切回行首 `HH:MM-HH:MM` 传统模式）；支持开启项目前缀加双链（`[[项目]] -> 任务名`）及往期补齐，简略、标准、详细三档可选，长篇回答会保存成独立文件并留下链接。
- **关键词配色**：`DOING` / `PAUSED` / `TOREVIEW` / `DONE` 等任务关键词在编辑器和阅读视图里按 Logseq 风格上色带图标，与 Logseq Style Tasks 一致。
- **标题、进度与折叠**：你手改过的 AI 标题不会被覆盖；行内显式进度（如 `25%`、`1/3`、`一半`）会在写回与派发时保留并提示 Agent 接续；历史轮次默认收起，只留最新结论。
- **四种视图与多会话指标**：同一条记录可在大纲、表格、卡片、时间线之间切换（默认以**表格视图**展开，可在「记录 → 展示与维护」切换默认视图与进度条右侧 Token 图标；实时预览下交互、阅读视图下可只读预览），并能按当前视图导出 PDF、HTML、Markdown、JSON 或 CSV。多个 AI 协作同一任务时，行尾自动汇总合计时长、总 Token 与会话数（悬停看各家占比）。表格／卡片／时间线／阅读视图里右键某一轮，可以把它 Pin 成关键记录，也可以原地把这一轮再派给默认 Agent 或指定模型；编辑器里光标所在那一段右键同样有委派与选模型两项。
- **整理、日记分组排序、跨天续聊进度与归档**：一键把当天日记整理成「正在做 / 还要做 / 已完成」；在日记标题栏（编辑与阅读视图均支持）与侧栏总览可切换 **日记排序**（默认状态与轮数 / 时间新→旧 / 旧→新）、一键 **按项目分组**，或添加当天发现的 **尚未添加的项目文件夹**（不改日记正文）；今日日记中的跨天 `- 📎 续聊` 引用会只读展示当前轮次、状态、步骤与 Token 实时进度，并自动修复别名里重复的前导 `🤖` 图标（不覆写手改标题）。支持一键生成 **日志 / 周报 / 月报** 工作总结短文（存至 `Agent Deck/归档/工作日志/` 并保留手写补充），或把已完成的 AI 任务按日期归档到指定笔记。
- **保持 Markdown 干净（完成后 10 分钟缓冲自动清理）**：任务进行中用于去重与防漂移的内部块号（`^ad-*` 与语义任务号）和追踪注释（`<!-- ad-turn:... -->`、`<!-- ad-summary:... -->`、`<!-- ad-clock:... -->` 等）在编辑与阅读视图中默认隐藏；当任务转为 `DONE`（自动归档、手点完成或快捷键完成）后会先**预留 10 分钟缓冲期**，方便短时间反悔改回或取消归档接回原块；**满 10 分钟后的下次同步或整理，或移入独立完成归档笔记时**，插件会自动剥除这些内部机器标识，同时完整保留 `🔗` 会话链接、手写内容、代码块、手写/`^mem-*`/镜像引用块号与 `<!-- ad-pin -->`；对外派发或导出时也会先剥除全部内部标识，且不会在跨日零点静默改动未触碰过的往期日记。
- **与螺旋日程共存**：可搭配 [螺旋日程 Nautilus Spiral](https://github.com/MatsuriMW/nautilus-spiral) 使用，由 Agent Deck 接管 AI 写入，螺旋保留排程与进度展示。

### 在agent deck里你可以如何去对于 AI 自动记录的内容进行操作

<p align="center">
  <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.13.32/ai-record-operations-demo.mp4"><img src="assets/ai-record-operations-demo.gif" width="880" alt="Agent Deck 实机演示：对 AI 自动记录进行拖拽挂为子块、快捷键一键成组、递进子块、展开折叠与 Pin、表格/分形看板切换及整理日志版面"></a>
</p>

<p align="center">60 秒实机演示（每项操作演示一次）· 点图观看 <a href="https://github.com/MatsuriMW/obsidian-agent-deck/releases/download/1.13.32/ai-record-operations-demo.mp4">高清原画有声 MP4</a></p>

AI 自动写回日记的记录都是普通 Markdown 块，你可以像整理自己的大纲一样顺手归类、高亮与切换视角，底层同步与追踪不会被打断：

- **拖拽绑定（默认挂为子块）**：新建一个手写母块（例如 `- [[Agent Deck]] 开发`），把侧栏会话卡片或日记里已有 AI 记录行尾的拖拽把柄拖到母块上，自动挂成缩进子块而不改写母块原文与时间；按住 `⌥`（Alt）则 1:1 直接绑定或合并到目标行。
- **快捷键一键成组（`⌘⌥↓` / `Ctrl+Alt+↓`）与递进子块**：框选多条 AI 自动记录后按 `⌘⌥↓`（或右键「合并成组」），整组自动降一级并在上方生成空母块，直接输入项目名或双链即可；在组内可继续选中子块再按 `⌘⌥↓`，搭出「项目 → 子主题 → AI 自动记录」的多层递进结构。多选后右键或点任意状态徽章还可一键批量改状态。
- **展开折叠与右键 Pin 关键记录**：历史轮次默认折叠只留最新一条，点击 `⋯ 更多 N` / `› 收起 N` 随时展开或收起；在大纲、表格、卡片、时间线或阅读视图中右键任意轮次，第一项就是 **「Pin 为关键记录（折叠不隐藏 · Dreaming 优先）」**，收起后被 Pin 的关键结论仍保持可见并柔和突出显示，同时在 Dreaming 提炼长期记忆时获得更高权重。同一右键菜单也支持复制结论、打开原会话、跳到母任务、原地把该轮再委派给其他 Agent/模型或删除该轮。
- **原地视图切换与分形看板**：无需改动底层 Markdown，可在 AI 记录行内直接切「大纲 / 表格 / 卡片 / 时间线」并按当前视图导出；包含多条子任务的母块或子主题旁会自动出现「看板 N」，点一下即原地展开分形看板，拖卡片就能改状态。
- **整理日志版面（`⌃⌥L` / `Ctrl+Alt+L`）与无损保护**：按 `⌃⌥L` 或在面板点击「整理日志版面」，会把顶层零散的 AI 自动记录按 **「已完成 / 正在做 / 还要做」** 分区，并在分区内按状态优先级与轮次整理排布；你已经用母块归好组的层级与递进子块会原样保留不被打散。点状态词可手动锁定状态，`⌘⇧D` 一键标 `DONE` 并移入「已完成」，手改过的 AI 标题与手写正文永不被覆盖。

### 5. 协作回顾 Dashboard 与安全回放

- **每日 Token 热力图**与 **24 小时作息、并发分布**：按 7 / 30 / 90 天、一年或自定义范围查看，无数据时不估算。
- **Agent 与模型分布**：看谁用得最多、缓存命中多少、平均每轮多少。
- **项目与跨会话任务投入（可折叠区块与排行展开）**：结合日记链接、标题与 Codex 桌面端移动项目同步自动归到项目，可手动修正，按日期下钻回来源日记或原会话；支持按主机筛选统计范围（本机 / 指定远端主机 / 全部主机）；每台桌面端独立写入 `usage-devices/<deviceId>.json` 分片并经 CRDT 合并去重（优先保留本地日志，避免与 SSH 远端副本重复计费）；回顾各板块支持独立折叠，项目榜默认前 10、模型榜默认前 5 并支持一键 **展开全部 / 收起**；跨多个会话推进的同一任务单独汇总去重活跃耗时与总 Token。全程不调用额外模型。
- **离线安全回放与护栏白名单**：一键回放近 7 / 30 天历史工具调用，覆盖 22 家内置客户端（含 Claude Code、Codex、Antigravity 路径归一化、DeepSeek Harness、WorkBuddy `function_call`、Kimi Wire、Gemini CLI、ChatCut 与 Hermes 等）及自定义追踪源，并在报告中显式标注无本地工具记录的云端/加密客户端；按「高危 / 中危 / 低危」分组输出脱敏 Markdown 报告（`Agent Deck/安全审计.md`），在报告 frontmatter 里维护白名单并自动同步到实时 ACP 权限护栏。

### 6. 笔记即上下文

> 这一组能力的共同前提：AI 生成或调用的一切都是 Markdown，所以都放回库里，你能直接读、直接改，改完立刻生效。

- **记忆库（一文一条）与记忆图谱**：每条记忆是一个 Markdown 文件，可以用 **Base 表格**筛选排序、用**记忆看板**三列拖拽、**逐条审阅**（确认 / 拒绝），或在独立 **记忆图谱**（命令「打开记忆图谱」）中以「编辑室 / 星图」双视觉风格浏览概念分岛、筛选核验状态并跳回原笔记。

<p align="center">
  <img src="assets/shadow/memory-base.png" width="900" alt="记忆库的 Base 表格「全部记忆」：按类型和状态筛选，逐条可读可改">
</p>

- **记忆会用、也能溯源**：派发时按相关度注入最多 5 条记忆，每条附回原日记的链接，Agent 可以回原文核对；被提炼的那一行会得到反向回链；命令 `记忆：体检` 会汇总无来源、待确认与重复条目。
- **近期提问接口与 `/btw` 跨端同步**：通过 `api.getRecentQuestions()` 向伴生插件（如 [Card Walk](https://github.com/MatsuriMW/card-walk)）提供脱敏后的近期提问与 `/btw` 旁问（保留多行文本、`parentTitle` 主任务关联与 `/btw` 名额预留）；桌面端扫描同时幂等生成带 `private: true` 标记的 `<dream.dir>/_btw-feed.md`（不进 Dream 索引），供手机端离线兜底召回。
- **外部 Agent 接入（MCP / CLI + 本地全文索引）**：在「设置 → 实验功能 → 外部 Agent 接入（MCP / CLI）」支持一键配置 **9 家外部客户端**（Claude Code、Codex、Cursor、Antigravity、Claude Desktop、Gemini CLI、OpenCode、DeepSeek Harness 桌面版/ACP），内置 **Memory MCP v2**、**Recall Hook v3**（含 Claude Code 声明式跨平台 Hook 与 DeepSeek Harness `agent/pre-step` Direct Recall Hook）、**项目术语表**（支持「更正项目术语」并经审阅写回）及**任务检查点乐观锁 CAS 与记忆去重预警**，配合零依赖 `memory-query` CLI、stdio `memory-mcp` 与 SQLite FTS5 全文检索安全查阅笔记与记忆，严格屏蔽 `private` 笔记与 AI 自动记录子树（默认仅从 AI 记录提炼长期记忆，让手写笔记与记忆库专注于供给上下文）。
- **派发草稿与完整上下文**：命令 `委派：先生成草稿（不发送）` 会把这一趟要发的内容完整写出来并挂回任务行，你改完再发；真正派发时另存一份快照，事后可核对。派发时优先读编辑器里未保存的最新内容，并自动拼入上层大纲、问答、记忆与关联笔记（能直接读本地文件的 CLI/ACP 自动采用低噪「入口地图 + 标题目录」，桌面复制交接保留摘要内联）；关联笔记太多时只保留路径供按需阅读，读取失败会明确提示。标了 `private` 的笔记不会随派发外发。
- **目标 → task.md → 看板**：命令 `规划：把当前这一条拆成 task.md` 把一行目标拆成带验收标准的步骤，产出文件自动成为看板文件；任何有清单的笔记也都能一键设为看板。
- **技能卡**：命令 `技能：刷新技能卡` 把本机 Skill 映射成笔记，派发时在任务里写 `[[技能/xxx]]` 即可把该技能交给 Agent；你手改过的卡片刷新时保留正文。
- **工作台**：命令 `工作台：刷新总览` 生成一页索引，列出看板、记忆统计和最近规划。

### 7. 菜单栏、Dreaming 与多语言界面

- **macOS 菜单栏助手**：常驻菜单栏，点一下或按全局快捷键 `⌃⌥⌘D` 随时看今日指标、运行中与待确认会话并直接跳转；右上角支持**一键置顶 Pin**，让面板常驻屏幕浮窗。
- **Dreaming 长期记忆**（可选，默认关闭）：基于最近 14 天的 AI 自动记录（或切换为全部日记）提炼可编辑的长期记忆，支持合并巩固、超期自动归档、`.md / .json / .zip` 批量导入及单向共享导出。
- **精简清晰的 5 页设置**：委派页将「Agent 配置」与「可用模型」收拢为按 Agent 聚合的折叠抽屉，合并互斥的「非日记笔记派发在日记中」为三态分段控件，并按条件显隐管家中途看护与排除目录；记录页把低频调参收为默认行为，按条件展示 API 确认与 SSH 同步窗口；Dreaming 隐藏冗余迁移并按模式精简存储/同步项；外部 MCP/CLI 接入收敛于实验功能页；关于页提供完整支持外链与「用户群」二维码悬停扫码。
- **多设备与 Obsidian Sync 隔离**：`projectFolders`、CLI 路径、可用模型与运行态缓存存放在本机 `state.sqlite` v2（`local_config` 表与持久 `device_id`），不再写入同步的 `data.json`；配合键排序去抖写入与外部变更热重载消除同步乒乓，各设备通过 `usage-devices/` 分片在桌面与移动端间无冲突合并用量。
- **多语言与版本提醒**：内置简体中文、繁体中文与英文界面（支持自定义语言包），运行时动态跟随 Obsidian 语言切换（避免静态词条冻结），并移除正则后行断言以兼容 iOS < 16.4 Safari；提供温和的 GitHub Releases 更新检查与单版本跳过。
- **密钥不进笔记库**：填 API Key 或自定义 ACP 环境变量时支持 `env:VAR` / `secret:KEY`；命令面板提供「导出脱敏诊断报告」，方便排查问题。

## 支持的 Agent、依赖与边界

Agent Deck 内置支持 **22 家本地 Agent + SSH 远端服务器（8 款 CLI 只读追踪） + 任意自定义 ACP CLI + 自定义追踪源**，覆盖 **Claude、GPT / Codex、Gemini、DeepSeek、Qwen（千问）、MiniMax、Kimi、豆包、Grok** 及本地 Ollama 等主流模型，并特别针对中文 Agent 客户端生态（DeepSeek Harness、MiniMax Code、千问办公 QwenWork、Qoder、WorkBuddy、Kimi Code、豆包工作、TeleAgent、Trae、ChatCut）、多 Agent 聚合客户端（T3 Code、Cindy、Orca）以及企业内部魔改版与 **Pi / OpenClaw 生态**客户端（支持一键扫描发现、只读回放与通用 JSONL 接入）做了追踪适配。

想深入了解各 Agent 的支持矩阵、按需安装依赖及已知边界，请直接查阅 Wiki：👉 [**支持的 Agent 与主流模型（Wiki）**](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models)

## 安装

1. 打开 Obsidian「设置 → 第三方插件 → 社区插件市场 → 浏览」，搜索 **Agent Deck**，安装并启用；
2. 或在 [GitHub Releases](https://github.com/MatsuriMW/obsidian-agent-deck/releases) 下载最新版，把 `main.js`、`manifest.json`、`styles.css` 放进 `<你的库>/.obsidian/plugins/agent-deck/`，再到插件设置里启用。

插件完整功能需使用 Obsidian **1.4.0+** 桌面端（macOS / Windows）。平板与手机端（推荐 iPadOS 16.4+ / Android WebView 80+）仅定位为**阅读与轻管理伴生模式**，支持日记折叠、状态切换、看板、`todo4AI` 与记忆浏览；本地 AI 扫描、派发及 MCP/SQLite 能力仍在桌面端执行，**不作全机型移动端适配承诺**。启用桌面插件时会在库内安装记忆 CLI 和 MCP 脚本（外部客户端运行需要可用的 Node.js），会话追踪优先使用宿主内置的 `node:sqlite`，其它平台和客户端要求见 [Wiki](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models)。

## 用户群

三个群，喜欢哪个加哪个：

- **抖音用户群**：https://v.douyin.com/group/730667959339
- **Discord**（永久邀请，不过期、不限次数）：https://discord.gg/hVPpAnChv7
- **小红书「agent deck 螺旋日程用户群」**：复制下面整段，打开小红书 App 就能加入（12 月 17 日截止）；也可在插件「设置 → 关于 → 用户群」悬停小红书图标扫码或点击获取最新入口（https://matsuri.site/portfolio/journal-workflow/#community ）：

  ```
  0【全部复制—打开🍠APP】 12月17日截止，"agent deck螺旋日程用户群"欢迎有缘人 CZ3798 :/#s🐂🥭😊😘😏🥒🥭🍟🍟😗🐱🍌
  ```

也可以继续在 [GitHub Discussions](https://github.com/MatsuriMW/obsidian-agent-deck/discussions) 和 [GitHub Issues](https://github.com/MatsuriMW/obsidian-agent-deck/issues) 提问。

## 隐私与开源协议

- **本地优先**：会话读取、面板统计、Dashboard 与菜单栏都只读本机文件，不上传数据；只有你主动委派、自动整理、AI 总结或 Dreaming 时，对应文本才会发给本机已登录的模型服务。
- **开源协议**：[AGPL-3.0](LICENSE)，见 [NOTICE](NOTICE)。
- **更多**：完整改动见 [CHANGELOG.md](CHANGELOG.md)；开发者文档见 [docs/](docs/)；动态见 Twitter [@Matsurimywaifu](https://x.com/Matsurimywaifu)。
