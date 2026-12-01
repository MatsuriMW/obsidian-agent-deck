# 核心构想：Markdown 即 Harness

> 这份文件记录这套东西的**出发点**，不是实现细节。实现见 `context-protocol.zh-CN.md`（契约）与 `harness-roadmap.zh-CN.md`（方向与落地记录）。

## 1. 命题

AI 生成或调用的东西，本质上都是 Markdown 文件：

| 产物 | 形态 | 谁写 |
| --- | --- | --- |
| 任务 / 派发载荷 | `.md` | 人写 + AI 补 |
| 规格 / 规则 | `.md` | 人写，AI 可整理 |
| 记忆 | `.md`（一文一条） | Dreaming 写，人改 |
| 技能 | 目录 + `SKILL.md` | 外部来源，库内只做卡片 |
| 结论 | 笔记里的列表块 | Agent 写，插件落 |

既然都是 Markdown，就应当满足三件事：**人能直接读、能直接改、改完立刻生效**。凡是做不到这三条的，都不是"一体化"，只是"能导出"。

## 2. 三条原则

1. **Markdown 是唯一正本**。视图（Base、看板、工作台）都是投影；删掉视图，数据不丢；改视图，数据跟着改；不存在"第二份真相"。
2. **双链管归处，块号管精确**。`[[笔记]]` 表达归属与关联；`[[笔记#^块号]]` 表达"就是这一段"。**行号是弱锚点**（实测 33 条记忆里 10 条行号已漂移），块号才是硬锚。
3. **每份 Markdown 都要有一条"生效路径"**。文件躺在库里不等于它有用：
   - 记忆 → 派发时按相关度注入
   - 技能 → 派发时给 `SKILL.md` 绝对路径
   - 任务 → 看板拖拽 / 派发
   - 规格 → 被引用时给全文路径

## 3. 四层结构

```
存储（都是 .md）        索引（都是投影）          生效（谁来读）           回写
Agent Deck/记忆/*.md  → 记忆.base / 记忆看板 / 索引.md → 注入（词面≥2、≤5条） → 💬 结论 / ⤴ 回链
Agent Deck/派发/*.md  → 派发-已改动.md              → 派发时给绝对路径        → status: dispatched
Agent Deck/任务/*.md  → 看板（taskBoardFiles）       → 派发 TODO（批量）       → 🔗 会话深链
技能/*.md             → 技能/索引.md                → SKILL.md 路径           → synced_at / edited
Agent Deck/工作台.md  → 唯一的入口索引                → 人看                    → 刷新命令
```

## 4. 与 RAG 的分野

**结构优先，检索兜底。**

用户手工标注的结构——缩进层级、列表序号、`domain`/`father`/`type`、块引用——是**人做过判断的注意力痕迹**，信噪比高于 embedding 相似度。所以：

- 先用结构遍历（大纲、双链、块号、frontmatter）；
- 词法/向量检索只在"我不知道它在哪"时兜底；
- **不存关联分数**，只存信号（显式边 > 共同来源 > 共同邻居 > 使用次数），每条关联都要能解释"为什么带它进来"。

## 5. 已落地（对齐 `1.13.44`）

- 记忆库一文一条 + OKF v0.2 / 图谱边元数据 + `status: proposed` 提案隔离（`AI提炼·未确认`）+ Base / 记忆看板 / 逐条审阅 + 独立 Canvas 2D **记忆图谱**（「编辑室 / 星图」双视觉风格）+ 体检 + 来源块号与双向回链 + `<dir>/log.md`
- 记忆注入（相关度、任务域分流、预算、1–2 跳概念扩散、MMR-lite 去重）与 `agentText` 注入降噪
- 纯 Node Context Core（`src/context-core/`）：零依赖 `scripts/memory-query.mjs`（`v10`）、stdio `scripts/memory-mcp.mjs`（`v9`）、内置 `node:sqlite` FTS5 `trigram` + `cjk_bigrams` 全文检索引擎（`FTS_SCHEMA_VERSION = 3`，`note-hygiene.js` 严格隔离 `private` 与 AI 自动日志）、9 家外部客户端一键 MCP 配置与握手检测
- 模块化无环分层与跨宿主接口：三大超长文件拆分后全图 0 循环依赖，由 `platform.js` / `host-bridge.js` / `client-bridge.js` / `plugin.api`（`v1`）与 `localTracking` 统一承接 Obsidian 与 Outline Journal 跨端客户端
- 能力分流 `entryMapMode`（可自主读文件的 CLI/ACP 自动采用低噪入口地图与章节目录，纯桌面交接保留摘要内联）与显式任务进度（`25%`/`1/3`）保留续做
- 派发草稿（`先生成草稿 → 修改 → 点委派` 完整闭环）+ 派发载荷快照（`anchor` 回指、阻塞归档）
- 规划（目标 → `task.md`，产出即看板）+ 原地分形看板 + 分批波次协同与管家看护（15 分钟无输出提醒 + 失败项换角重派）
- 子代理树（`session-tree.js`）、聚合端统一去重（T3 Code / Cindy / Orca）与跨 Agent 原生会话标题统一层
- 技能卡（外部 Skill → 库内只读侧影，真实路径在 frontmatter）与工作台总览

## 6. 还没做到

1. **完整 M2 证据链与四维正交生命周期收口**：正文断言级 `[^s1]` 与独立正交字段（`status` / `verified[]` / `verdict`）的完整自动化核验与老化队列仍在 M2 规划内；
2. **M3 按条共享发布层与可重放审计**：私有记忆按条 `scope: private|shared` 发布撤回与历史派发 1 秒精确回放待落地（当前仅整份快照单向共享）；
3. **技能卡双向写回**：`技能/*.md` 保持只读侧影，修改卡片正文不写回外部 `SKILL.md`；短链目前按单技能解析；
4. **Windows 真机端到端 GUI 验证**：Windows 跨平台逻辑与 `node:sqlite` / `taskkill` / `agy stdin` 已合入并通过 `windows-latest` CI 单测，真机 Obsidian 界面与非 `wt.exe` 终端交互尚未实机验收。

## 7. 红线

- 笔记正文只写 Obsidian 原生语法；自定义引用只活在机器侧
- 不静默丢上下文：任何裁剪/降级都必须声明
- 不把 AI 生成的内容当作用户说过的话（载荷不进通用记忆）
- 任务号 `^ad-*`/`^dsh-*` 注入前剥除；`^mem-*` 与 Obsidian 6 位号永不剥除
- 派发载荷是快照，不是可回改的草稿；草稿才是人改的那份
