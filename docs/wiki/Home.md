**中文** ｜ [English](Home.en)

# Agent Deck Wiki

> **以 Markdown / 大纲 / 日记为正本的多客户端 AI 总控台 + 长期记忆闭环。**

欢迎来到 **Agent Deck（智能体甲板）** 的用户文档。无论你是第一次把本地 AI 会话接入 Obsidian，还是想搭建「日记派活 → 多 Agent 并发 → Dreaming 长期记忆反哺」的完整闭环，都可以从这里快速查到对应指南。

## 愿景

重新设计harness，是为了从不同的 Agent 客户端里持续收集用户的会话和工作记录，把它们整理成可复用的上下文，交给[时间管理](https://github.com/MatsuriMW/nautilus-spiral)、[沉淀记忆](https://github.com/MatsuriMW/obsidian-agent-deck)，[反哺人类](https://github.com/MatsuriMW/card-walk)。这些上下文也会作为 context layer 持续起效。

| 用在哪 | 怎么用 |
| --- | --- |
| **AI** | Agent Deck 通过本地会话追踪收集各家 Agent 的沟通记录，也接收 ACP 会话里的消息。用 Dreaming 从工作记录里提炼记忆，再用 LLM Wiki 整理知识。相关上下文会带进下一次任务，新结果也会写回记录，供后续任务继续使用。 |
| **人** | 用 SRS（间隔重复，开发中）反复回顾工作里的知识和经验，直到自己能用起来。就像给自己做微调，把知识写进自己的「权重」。 |
| **螺旋日程** | 把这些上下文用作活动记录。你可以回看做了什么、花了多久，对照计划和实际用时做时间管理和复盘。 |

### 实现参考

- Agent Deck 用本地 Markdown 作为任务、项目知识和协作记录的正本。你可以用普通文本编辑器读写这些文件，并决定把哪些上下文交给下一个工具。参考: [file over app](https://stephango.com/file-over-app) · [Interoperable Context](https://interoperable-context.org/letter)
- 记忆的来源、核验状态和有效期参考 OKF。Dreaming 借鉴 Supermemory 的记忆提炼和更新思路，把每条记忆保存成可审阅的 Markdown 笔记。[Open Knowledge Format](https://github.com/open-knowledge-format/open-knowledge-format/blob/main/SPEC.md) · [Supermemory](https://supermemory.ai/blog/how-ai-memory-works/)
- 把工作里的知识和经验做成闪卡，再用 SRS（间隔重复，开发中）安排复习，直到自己能用起来。就像给自己做微调，把知识写进大脑的「权重」里。[FSRS](https://github.com/open-spaced-repetition/fsrs4anki/wiki/ABC-of-FSRS) · [Anki](https://apps.ankiweb.net/) · [RemNote 通用描述符](https://help.remnote.com/zh-CN/articles/6030778-%E9%80%9A%E7%94%A8%E6%8F%8F%E8%BF%B0%E7%AC%A6)

## 核心定位

- **Markdown / 大纲 / 日记为正本**：所有 AI 追踪记录、任务状态、派发草稿/快照、技能卡与长期记忆都以普通 Markdown 存回你的 Obsidian 库，无黑盒数据库，手改即生效，手改过的标题和正文永不被覆盖。
- **多客户端总控台**：统一收拢本机 **22 家内置 Agent + SSH 远端服务器（8 款 CLI 只读追踪）+ 任意自定义 ACP CLI + 自定义追踪源**，全面覆盖 **Claude、GPT / Codex、Gemini、DeepSeek、Qwen（千问）、MiniMax、Kimi、豆包、Grok** 及本地 Ollama 等主流模型；特别针对 **DeepSeek Harness、MiniMax Code、千问办公（QwenWork）、Qoder、WorkBuddy、Kimi Code、豆包工作、TeleAgent、Trae（Trae CN / 国际版）、ChatCut（视频剪辑代理）** 等客户端、**T3 Code / Cindy / Orca** 等聚合端，以及企业内部魔改版与 **Pi / OpenClaw 生态**客户端（一键扫描发现或通用 JSONL 接入）做了本地追踪与适配。
- **长期记忆闭环**：干活过程自动记入日记，Dreaming 将近期日记与委派沉淀为一文一条的可编辑记忆（附原文溯源回链），下次派活按相关度自动注入，形成持续进化的个人/项目上下文闭环。

## 核心结构与信息流转

```mermaid
flowchart LR
  subgraph NOTE["你的笔记（Markdown 正本）"]
    direction TB
    Task["任务与规划\n日记 · todo4AI 与定时 · 项目笔记 · 5 列看板 · 问答"]
    Views["视图与日志\n四视图（默认表格）· 跨天引用 · 工作日志（日/周/月）"]
  end
  subgraph PREP["上下文与交接"]
    direction TB
    Ctx["按需整理上下文\n大纲与双链 · 项目规则与软链接 · 技能卡 · 隐私过滤"]
    Relay["草稿与任务接力\n派发前预览 · 换 Agent 接力 · 通用交接包"]
  end
  subgraph AGENTS["你的 AI 工具"]
    direction TB
    Run["22 家内置 + 远端与自定义\n本机 CLI 与桌面 · 远端服务器 · 自定义追踪源"]
    Logs["本地工作记录（只读）\n增量只读追踪 · 归档状态联动 · 不改原客户端"]
  end
  subgraph DECK["总控与回写"]
    direction TB
    Panel["统一看管\n侧边栏（总览 / 项目）· 项目任务看板 · 回复信箱 · 菜单栏"]
    Sync["自动写回笔记\n按项目分组与排序 · 活跃时长与结论 · 保留手写"]
  end
  subgraph MEMORY["回顾与长期记忆"]
    direction TB
    Insight["回顾与 Dreaming\n协作回顾 · 记忆图谱 · 术语表 · 人工确认"]
    Share["记忆共享与检索\n默认私有 · 按条/项目共享 · 外部按需查询"]
  end
  Task -->|"派发任务"| Ctx
  Ctx -->|"整理确认"| Relay
  Relay -->|"启动 / 续聊"| Run
  Run -->|"产生对话"| Logs
  Logs -->|"自动追踪"| Panel
  Panel <-->|"拖放绑定 / 跳转"| Task
  Logs -->|"整理汇总"| Sync
  Sync -->|"写回原任务"| Views
  Logs -->|"用量与记录"| Insight
  Views -->|"笔记沉淀"| Insight
  Insight -.->|"已确认记忆"| Ctx
  Insight <-->|"审阅与发布"| Share
  Share -.->|"外部按需读取"| Run
```

## 文档导航

| 页面 | 适合谁看 |
| --- | --- |
| [[快速上手\|Quick-Start]] | 首次安装、3 分钟跑通会话追踪、日记自动记录与任务派发 |
| [[新手 5 分钟极简用法\|Beginner-Guide]] | 给轻度用户的极简说明：文件夹不用管、1 步归档、Claude + DeepSeek 配合与清爽排版 |
| [[支持的 Agent 与主流模型\|Supported-Agents-and-Models]] | 22 家内置客户端（含中文 Agent 生态、ChatCut 与前置安装要求）、**SSH 远端 8 款 CLI 追踪**、自定义 ACP、自定义追踪源（含 Pi / OpenClaw 生态）与各客户端边界 |
| [[核心工作流：Markdown 即 Harness\|Workflow-Markdown-Harness]] | AI 自动记录整理操作（拖拽挂子块 / 快捷键成组 / Pin / 整理版面 / `[[项目]]` 双链前缀）、日志/周报/月报生成、从笔记派活、`todo4AI` 待派发队列与 WIP 护栏、辅助并发降噪、快速记录弹窗、跨天续聊引用、四种记录视图、原地分形看板、**跨 Agent 任务接力与通用交接包（含 linked git worktree 与产物校验）**与技能卡预览 |
| [[项目管理：文件夹、笔记与任务看板\|Project-Management]] | 侧栏「项目」页管理本地项目文件夹（含日记内一键添加）、绑定项目笔记与 Codex / DeepSeek Harness 可逆软链接注入、将每日日记与库内梳理日志统一纳入 **5 列跨笔记项目任务看板**、双向镜像、日记按项目分组与 Codex 移动项目同步 |
| [[长期记忆闭环（Dreaming）\|Long-Term-Memory-Dreaming]] | 一文一条记忆库、Base 表格（按项目/领域）与记忆看板、项目术语表与快捷更正、记忆图谱（项目聚焦/一跳邻域/关系边）、`status: proposed` 待审隔离、**按条共享记忆发布与可移植导出（`scope: shared` / `--scope shared`）**、精准召回、SQLite FTS5 全库检索、外部 9 客户端 MCP / CLI 与隐私边界 |
| [[常见问题与排错\|FAQ-and-Troubleshooting]] | macOS PATH、Trae / Cursor Hooks 前置开启步骤、Windows 适配现状、密钥安全与脱敏诊断导出 |

## 常用链接

- [仓库首页（English README）](https://github.com/MatsuriMW/obsidian-agent-deck/blob/main/README.md) ｜ [中文 README](https://github.com/MatsuriMW/obsidian-agent-deck/blob/main/README.zh-CN.md)
- [GitHub Releases（下载与版本说明）](https://github.com/MatsuriMW/obsidian-agent-deck/releases)
- [Roadmap 与功能投票](https://matsuri.site/portfolio/journal-workflow/#wishlist)
- **用户群**：[Discord](https://discord.gg/hVPpAnChv7) ｜ [抖音用户群](https://v.douyin.com/group/730667959339) ｜ [小红书用户群（口令 / 扫码）](https://matsuri.site/portfolio/journal-workflow/#community)（也可在插件「设置 → 关于 → 用户群」悬停扫码）
- [GitHub Discussions（讨论与经验分享）](https://github.com/MatsuriMW/obsidian-agent-deck/discussions) ｜ [GitHub Issues（Bug 反馈）](https://github.com/MatsuriMW/obsidian-agent-deck/issues)
