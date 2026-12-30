# 信息与功能流转（Harness 全链路与上下文治理）

> 基线：**v1.28.0**（2026-12-27）｜ 全链路对齐 `src/context-core/`、`status: proposed` 隔离、`verified[]` 四维字段与 L0–L2 引文核验（模块与版本契约见 [`architecture-and-boundaries.md`](architecture-and-boundaries.md)）。
> 管辖边界：横跨 `src/delegation/harness.js`、`src/delegation/delegation.js`、`src/journal/autolog.js`、`src/dream/`、`src/context-core/`、`src/projects/workbench*.js`、`src/ui/workbench/`、`src/notes/reply-*.js`、`src/ui/reply-inbox/`。
> 相关：[`vision-markdown-harness.zh-CN.md`](../roadmaps/vision-markdown-harness.zh-CN.md) · [`context-protocol.zh-CN.md`](context-protocol.zh-CN.md) · [`harness-roadmap.zh-CN.md`](../roadmaps/harness-roadmap.zh-CN.md) · [`data-and-markdown-contracts.md`](data-and-markdown-contracts.md)
> 五张图：① 一次派发的全链路 ② Prompt 组装顺序（前稳后动）③ 问答闭环（含回复信箱）④ Dream 三条路径 ⑤ 双链包裹上下文与强弱信号治理。

---

## 图 1｜一次派发的全链路

> 核心思路：用户在写任务时用 `[[双链]]` 包裹实体并借位置（块首/块尾 vs 句中）或 `#tag` 标定范围与强弱；委派时由 Harness 把笔记库当作外部存储，只内联高信噪比入口与引用指针，其余按需回查。

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontSize":"13px","lineColor":"#8A93A6"}}}%%
flowchart TB
  classDef note fill:#E7F0FB,stroke:#4C7FB0,color:#17324D,stroke-width:1.5px
  classDef plugin fill:#E6F4EA,stroke:#4E8F63,color:#173D22,stroke-width:1.5px
  classDef dream fill:#FFF3DC,stroke:#B8862B,color:#4A340A,stroke-width:1.5px
  classDef agent fill:#F1E8FB,stroke:#7A57A8,color:#2E1B45,stroke-width:1.5px
  classDef write fill:#FDEBEF,stroke:#B25A72,color:#4A1724,stroke-width:1.5px
  classDef inbox fill:#E8F6F8,stroke:#3E8E9A,color:#103A40,stroke-width:1.5px

  U["笔记里的任务块<br/>用 [[双链]] 包裹实体 · #^blockId 硬锚<br/>（可选 📝 派发草稿 / 技能短链）"]:::note
  DIR["项目目录路由<br/>显式 cwd → 笔记项目 → Agent 默认 → 库根"]:::plugin
  C["取块 + 祖先链<br/>剥 ^ad-* 内部标识 · agentText 去噪"]:::plugin
  L["[[双链]] 上下文治理（能力分流）<br/>CLI/ACP 后台：entryMapMode 入口地图+TOC<br/>纯桌面回退：摘要内联 · 950 token 预算压缩<br/>规划：反链块退路 · #tag 信号"]:::note
  M["★ Dream 记忆段<br/>有效条目 · 词面≥2 · 域分流 · ≤5 条 / 1200 字"]:::dream
  P["ContextBundle（前稳后动）<br/>buildDelegationPayload + enrichPrompt"]:::plugin
  E["按稳→动重渲：前缀 / 入口 / 末端<br/>记入 job.contextStats"]:::plugin
  F["先富化再落盘：派发/*.md<br/>anchor 回指 · 头部提示「以文件为准」"]:::plugin
  A["本机 22 家 Agent + SSH 远端与自定义 ACP/追踪源<br/>后台 ACP/CLI · 桌面端 · 交互终端"]:::agent
  Q["💬 结论回写<br/>后台 >1200 字按会话合并外存 归档/对话/YYYY-MM/*.md"]:::write
  IQ["❓ 入站问句检测<br/>最后 12 行抽提问 + ^ad-q-*"]:::write
  IB["回复信箱（侧栏）<br/>不抢焦点 · stillPending 校验"]:::inbox
  ANS["✍️ 答（回到原位置）<br/>^ad-a-* 派生锚点"]:::write
  W["日记 / 看板 / Dashboard<br/>四视图（默认表格）· 按项目分组与排序 · 统计 fresh / out / cached / turns"]:::write

  U --> DIR --> A
  U --> C --> L --> P
  C --> M --> P
  P --> E --> F --> A
  A --> Q --> W --> U
  A --> IQ --> IB --> ANS --> A
  ANS --> W
```

---

## 图 2｜Prompt 组装顺序（前稳后动）

> `ContextBundle`（`renderContextBundle`）统一按**前稳后动**渲染：固定提示、技能与引用入口在前，祖先链、当前任务正文及动态 `❓/✍️` 问答回灌在末尾。`delegate()` 写完载荷快照后会在最外层加一句 `本次任务的完整载荷…` 指针。

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontSize":"13px","lineColor":"#8A93A6"}}}%%
flowchart LR
  classDef note fill:#E7F0FB,stroke:#4C7FB0,color:#17324D
  classDef plugin fill:#E6F4EA,stroke:#4E8F63,color:#173D22
  classDef dream fill:#FFF3DC,stroke:#B8862B,color:#4A340A,stroke-width:2px
  classDef write fill:#FDEBEF,stroke:#B25A72,color:#4A1724

  subgraph NOW["现行：ContextBundle（前稳后动）"]
    direction TB
    N1["1. prefix：promptPrefix → memoryToolHint(vault-*/分工) → 技能路径"]:::plugin
    N2["2. entries：引用笔记绝对路径（含祖先链）→ 看板兄弟分工"]:::note
    N3["3. entries：[[双链]] 摘要/entryMap + OKF元信息 + 标题TOC + 加权预算压缩"]:::note
    N4["4. entries：★ Dream 记忆段（四维正交 verified[] / 域分流 / 图谱2跳）& 隐私闸门"]:::dream
    N5["5. tail：祖先位置+任务正文 → ❓/✍️ 问答回灌（末尾）"]:::write
    N6["6. tail：promptSuffix → 来源路径 → confirmFirst/DIRECT_EXECUTE"]:::plugin
    N1 --> N2 --> N3 --> N4 --> N5 --> N6
  end

  subgraph NEXT["后续演进"]
    direction TB
    T1["+ L0/L1/L2 逐字引文核验联动写回 log.md"]:::note
    T2["+ 画像字段契约（一文件一字段 · 只写可观察行为证据）"]:::plugin
    T3["+ 外置 CLI 呼出率基准采样与反馈回路"]:::write
    T1 --> T2 --> T3
  end
```

---

## 图 3｜问答闭环（三个入口，都写回原位）

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontSize":"13px","lineColor":"#8A93A6"}}}%%
flowchart TB
  classDef agent fill:#F1E8FB,stroke:#7A57A8,color:#2E1B45
  classDef write fill:#FDEBEF,stroke:#B25A72,color:#4A1724
  classDef inbox fill:#E8F6F8,stroke:#3E8E9A,color:#103A40
  classDef note fill:#E7F0FB,stroke:#4C7FB0,color:#17324D

  RUN["Agent 跑任务"]:::agent
  ASK["回答最后 12 行含问句"]:::agent
  Q["❓ 第N轮：… ^ad-q-*<br/>自动写进笔记并登记 replyInbox"]:::write
  IB["回复信箱（侧栏，还回焦点）"]:::inbox
  NOTE["笔记里直接手写"]:::note
  MODAL["Ctrl+Alt+R / 任务菜单弹窗"]:::note
  ANS["✍️ 答：… ^ad-a-*<br/>幂等插在 ❓ 下一行"]:::write
  GO["回答并继续<br/>Delegator.continueSession"]:::agent
  R2["下一轮 💬"]:::write

  RUN --> ASK --> Q --> IB
  Q --> NOTE
  Q --> MODAL
  IB --> CHECK{"核对原问题和续聊目标"}
  MODAL --> CHECK
  CHECK -->|需选择会话| DRAFT["保留草稿，等待用户选择"]:::inbox
  DRAFT -->|选择后再次提交| CHECK
  CHECK -->|仅记下或已确定会话| ANS
  NOTE --> ANS
  ANS -->|写入成功且明确发送| GO --> R2
  R2 -->|又提问| ASK
```

---

## 写回契约

- **预约派发**在领取时记录当次开启时间。读取日记后和准备完派发载荷后，都要核对开关、原任务和笔记可用性。关闭使未启动的旧预约失效，原任务仍可写时标为 `PAUSED`，允许手动派发。重开不补跑，已运行的任务继续。回归见 `test/staged-queue.test.mjs`。
- **共享任务**同步跳过代码围栏，围栏外同一会话仍正常写回。归档按正文会话链接、同块有效记录和同笔记同块的 `taskBindings` 核对关联会话，其他笔记的同号块不参与。核验期间，只用已核验会话更新状态和合并计时，已归档会话仍贡献已核验时段，全部待核验则保留原值。关闭笔记在待核验时记录该状态，元数据恢复后即使与原值相同也要重新同步。任一关联会话待核验时暂缓自动归档。空闲超时也要检查关联会话。模型返回后再次核验，待核验时不复用旧的合并时段。核验完成后重新汇总，反复同步只保留一条计时。回归见 `test/reactivated-archived-sessions.test.mjs`。
- **普通派发回写**以原文件和块号定位唯一正文任务，允许移动或改标题。已有块号失效、重复或只在围栏和注释里出现时，保留结果待重绑，不改状态、不插链接、不建镜像。仅从未有块号的旧任务可按原行逐字唯一匹配。绑定成功才登记，重复回调不重复插入。结果、提问和撤回只处理原任务。回归见 `test/delegation-workflow.test.mjs`。
- **回复信箱**提交时在当前笔记中核实原问题、所属任务和来源会话。读写失败、问题已删除或已回答均不外发。只有本次写入成功才清理对应待答项并按用户意图续聊，发送前再次核对回答和会话。发送失败保留笔记中的回答，可主动发送已写回答。回归见 `test/reply-inbox.test.mjs`、`test/next-round-fixes.test.mjs`。
- **日记归档**合并时只清理新归档的 AI 块，保留已有手写内容、示例块号、空行和换行格式。目标写入后源文变化则保留源文，重试不重复追加。仅更新源日记中块号一致的记录，记录无块号时按关联会话核对。标题相同或跨文件复用块号均不足以关闭其他任务。回归见 `test/journal-archive.test.mjs`、`test/reactivated-archived-sessions.test.mjs`。

## 图 4｜Dream 三条路径（一文一条记忆库 + 按需检索）

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontSize":"13px","lineColor":"#8A93A6"}}}%%
flowchart TB
  classDef src fill:#E7F0FB,stroke:#4C7FB0,color:#17324D
  classDef dream fill:#FFF3DC,stroke:#B8862B,color:#4A340A
  classDef mem fill:#E6F4EA,stroke:#4E8F63,color:#173D22
  classDef agent fill:#F1E8FB,stroke:#7A57A8,color:#2E1B45
  classDef tool fill:#E8F6F8,stroke:#3E8E9A,color:#103A40

  J["日记 / AI 记录（Pin 优先入批）"]:::src
  RUN["Dreaming.run<br/>手动 或 60s tick 到期"]:::dream
  FILE["Agent Deck/记忆/*.md<br/>id / kind / state / sources[]"]:::mem
  MEM["^mem- 锚点 + ⤴ 回链<br/>记忆.base / 看板 / 逐条审阅 / 索引.md"]:::mem
  INJ["★ 派发时注入<br/>≥2 词重合，≤5 条 / 1200 字"]:::dream
  PAY["载荷正文（一次性）"]:::mem
  HINT["prompt 用法行 & 9 家一键 MCP 配置"]:::tool
  CLI["memory-query / memory-mcp（版本见 architecture-and-boundaries.md）<br/>MCP v2：6 只读 + 2 写（context_brief / memory_search / memory_inspect / vault_* / memory_propose / task_checkpoint）+ DSH/Claude Hook"]:::tool
  A["Agent"]:::agent

  J --> RUN --> FILE --> MEM
  FILE --> INJ --> PAY
  FILE --> HINT
  HINT --> A
  A --> CLI --> FILE
```

---

## 图 5｜双链包裹上下文与强弱信号治理

> 针对两类常见场景：① 写了实体名但未加 `[[]]`；② 概念页正文极短或为空、实际内容沉淀在日记/概念反链里。运行时 `vault_read(mode="outline"|"read")` / `vault_related` / `vault_find` 已由 stdio MCP 提供，此处标注信号强弱与退路。

```mermaid
%%{init: {"theme":"base","themeVariables":{"fontSize":"13px","lineColor":"#8A93A6"}}}%%
flowchart TB
  classDef user fill:#E7F0FB,stroke:#4C7FB0,color:#17324D
  classDef gate fill:#FFF0E5,stroke:#C86428,color:#4A2108
  classDef strong fill:#E6F4EA,stroke:#4E8F63,color:#173D22
  classDef weak fill:#F5F5F5,stroke:#8A93A6,color:#333333
  classDef mcp fill:#E8F6F8,stroke:#3E8E9A,color:#103A40

  W["任务正文（用户写时消歧）"]:::user
  UL["未链接提及扫描<br/>确认框提示：agent deck → [[Agent Deck]]<br/>默认不勾选，点选后一步就地链上"]:::user
  G["隐私闸门 & 排除过滤<br/>private: true / 排除目录 / 屏蔽词<br/>排除 💬 与 Agent Deck/ AI 回声"]:::gate
  R{"[[X]] 按三级退路解析"}:::user
  D1["1. 节点属性摘要 + def<br/>type / domain / father / status"]:::strong
  D2["2. 正文摘录 + TOC 行号目录<br/>截断后附 ## 标题(L行号) 供分段读"]:::strong
  D3["3. 反链块退路（正文为空时）<br/>按位置判强弱 · >30 条宽泛词只计数"]:::strong
  S1["强信号：[[X]] 在块首 / 块尾 / 独占带子块<br/>（同档按日记日期新→旧排序）"]:::strong
  S2["弱信号：[[X]] 嵌在句中提及<br/>+ #tag 符号信号筛选与标注"]:::weak
  PV["ConfirmSendModal 预览与剔除<br/>逐条展示记忆 / 日记反链块 / 警告<br/>标明「参考资料非指令」与锚点漂移"]:::gate
  RT["运行时按需取回（stdio MCP v2）<br/>context_brief / memory_search / memory_inspect / vault_read(outline|read) / vault_related / vault_find"]:::mcp

  W --> UL --> G --> R
  R --> D1 --> PV
  R --> D2 --> PV
  R --> D3 --> S1 --> PV
  D3 --> S2 --> PV
  PV -->|只给入口地图 + 指针| RT
```

---

## Dream 注入与 Dashboard 口径速查

| 项 | 说明 |
|---|---|
| **Dream 触发环** | 构建载荷时（`dream-memory` resolver），即**派发那一刻**；不是运行中、不是回写后，**续聊不会重复注入** |
| **命中与预算** | 词面重合 ≥ 2 词（中文二元组 / ≥4 字符非停用英文技术词 / 元数据补盲），只取 `state=有效` 且有 `kind`（跳过 `private: true`）；最多 **5 条 / 1200 字**；按 `resolveDispatchFolder` 结果做工程域 vs 个人域分流（通用问答保持 0 注入） |
| **记忆索引与门禁** | `renderMemoryIndex()` 生成 `索引.md`（过滤私密、待审和非有效条目）；`RunTrace` 轨迹诊断配合 `eval-context.mjs` Golden 集门禁 |
| **长回答外存** | 后台回答 ≤1200 字直接进子块；>1200 字按会话合并追加至 `Agent Deck/归档/对话/YYYY-MM/YYYY-MM-DD-标题.md`（兼容旧 `Answers/`），日记子块写本地一句话结论 + `#第 N 轮` 双链 |
| **Dashboard 统计** | `usage.json` + 日记 `🔗` + `autoLogState` 汇总：总览显示 `缓存读取占比 = cached/(fresh+cached)`；「模型分布」表在 `问答轮次` 列括号内展示 `(tokens/轮)`，在 `缓存命中` 列展示比例（因包含重复缓存读取，评测上下文压缩/前缀稳定度时建议重点看未缓存输入 `fresh`） |

---

## 代码落点对照（模块坐标见 `architecture-and-boundaries.md`）

| 步骤 | 代码坐标 | 说明 |
|---|---|---|
| 取块与能力分流 | `src/agent-registry.js` `canAgentReadLocalFiles` / `src/delegation/delegation.js` `resolveBlockContext` / `src/notes/delegation.js` / `src/delegation/harness.js` `resolveDelegationContext` | 按目标 Agent 与工作位置自动分流 `entryMapMode`（CLI/ACP 后台与终端只给入口地图 + OKF 元信息 + 标题 TOC / 行数提示；桌面粘贴保留 ≤3 篇摘要内联、第 4 篇起指针、坏锚点告警与 950 token 加权预算压缩），`extractTaskProgress` 对 `1%–99%` 任务注入基于已有进度继续提示，`note-hygiene.js` + `readVaultFileStrict()` 排除日记 AI 日志子树、`private: true` 与排除目录 |
| Dream 注入与索引 | `src/memory/commands.js` → `src/dream/dream.js` / `src/core/memory-query-core.js` / `src/memory/store.js` | `MIN_MEMORY_OVERLAP = 2`（含英文技术词、CJK 去停用词与 1–2 跳图谱扩散）、`limit = 5`、`maxChars = 1200`；`dream-memory` 接入任务域分流与 OKF 信任加权（单一真源收口进 `memory-query-core.js`）；`status: proposed` 默认隔离、`renderMemoryIndex` 接受有效条目，过滤私密和待审条目 |
| 拼装 ContextBundle | `src/delegation/harness.js` `createContextBundle` / `renderContextBundle` / `buildDelegationPayload` | 按**前稳后动**顺序生成结构化包（`prefix` → `entries` → `tail`），`compressLinkedSectionForBudget` 双语保留元信息与章节目录，永不截断任务正文 |
| 富化、仓内规则与工具入口 | `src/delegation/delegation.js` `Delegator.enrichPrompt` / `detectRepoRuleFiles` / `memoryToolHint` | 并行扫描祖先链+任务块双链、技能路径、`replyText`、仓内 `AGENTS.md`/`CLAUDE.md` 分工与 `memory_*` / `vault-*` 用法并写入对应槽位后重渲；`AntigravityRunner` 在超长/多行或 Windows `.cmd` 下改走 `agy --input-format stream-json` `stdin` NDJSON |
| 纯 Node 库级 CLI / MCP v2 与一键接入 | `src/context-core/{config,note-hygiene,vault-index,fts-index,memory-ops,vault-ops,context-assembler,mcp-telemetry,task-handoff,mcp-formats,mcp-handshake,mcp-clients,recall-hook,project-glossary,cli,mcp,index}.js` | 四入口同步打包 `main.js` + `scripts/memory-query.mjs` + `scripts/memory-mcp.mjs`（资产与 `FTS_SCHEMA_VERSION` 版本见 `architecture-and-boundaries.md`）；MCP v2 暴露 8 工具（`all` 6 RO / 8 RW，`memory-only` 3 RO / 4 RW）、Annotations、`instructions`、Resource Templates 与 Prompts；`mcp-telemetry.js` 写脱敏 JSONL 与 `<vaultHash>.hits.jsonl`；设置页 `src/ui/settings/experimental.js` 支持 9 家客户端 MCP + DSH/Claude Code Hook 与近 7 天遥测 |
| 载荷快照 | `src/delegation/delegation.js` `payloadSnapshot` / `writeTaskPayload` | 无草稿时先富化再落盘 `Agent Deck/派发/*.md`；有草稿时按草稿原文幂等富化且保留 `entryMap` / 隐私统计 |
| 问答写回与信箱 | `src/notes/reply-actions.js` + `src/notes/thread-replies.js` + `src/notes/reply-inbox.js` + `src/ui/reply-inbox/reply-inbox-view.js` + `src/ui/reply-inbox/reply-modal.js` | `^ad-q-*` / `^ad-a-*` 锚点、`stillPending` 校对、焦点归还与剪贴板/外链走 `src/host/host-bridge.js` |
| 续聊、回写与结论总结 | `src/delegation/delegation.js` `continueSession` / `src/journal/index.js` `syncSessionEntry` / `src/journal/conclusion.js` / `src/host/scan-coordinator.js` | 续聊回传 `✍️` 回答；12 行入站问句检测；`conclusion.js` 分流编码（`90`）/问答（`200`）/合并（`180`）总结；Antigravity 统一走官方 `agy` CLI (`--resume`) |
| 卡住看护与删除守卫 | `src/ui/workbench/workbench-waves.js` + `src/projects/workbench-wave-model.js` + `src/delegation/steward-watch.js` + `src/notes/updates.js` | 15 分钟无输出提醒一次；笔记不存在时不写入 |
| Dashboard 指标与设置页 | `src/tracking/analytics.js` + `src/ui/review/review-view.js` + `src/ui/review/review-data.js` + `src/core/ui-reactive.js` + `src/ui/settings/*` | `cacheHitRate`、`tokensPerTurn`、`fresh / out / cached`、项目归属；回顾视图走 `ui-reactive.js` 键值 DOM 协调；5 页设置拆入 `src/ui/settings/*` |

---

## 还没做完 / 边界事项

- **待演进项**：双链句中/块首位置强弱反链块退路、未链接提及消歧与 `#tag` 范围信号、`type: 画像` 一文件一字段契约及日常生产派发呼出率采样（见 [`harness-roadmap.zh-CN.md`](../roadmaps/harness-roadmap.zh-CN.md)）。
- **Windows**：全链路仅 CI 单测覆盖，Windows 真机 Obsidian / Outline Journal GUI 交互未实机点测。
- **权限类交互**：授权审批仍走 attention 通知或权限弹窗，不走 `❓/✍️` 问答闭环。
