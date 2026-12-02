# Agent Deck 记忆演进方案

当前工作区已有项目术语、可核验原文、待审修订和统一的自动召回边界。Markdown 保存用户可编辑的事实、术语和审阅记录。现有 SQLite 索引继续负责定位材料。

## 第一轮：把知识变更与发布动作分开

参考 Supermemory 的 `updates` 和 `extends`。前者修改同一作用域内的当前规则，后者补充条件并保留原规则。参考 Graphiti 的有效时间与证据时间，把「什么时候发生」「什么时候录入」「什么时候批准」「什么时候生效」分开。Agent Deck 已有 `date`、`event_date`、`valid_from`、`valid_until`，本次补了批准替换的时间与术语修订历史。明确过期的事实和到期复核的经验应采用独立的查阅提示。 [Supermemory 的关系语义](https://supermemory.ai/blog/memory-graph-relationship-semantics/) · [Graphiti 的时间与来源](https://help.getzep.com/v4/facts)

下一步先为发布记录建立明确的撤回与恢复动作。条目拒绝现在会保留已批准的替换关系。若批准记录被物理删除或跨项目移动，仍需要单独的恢复语义。优先把这个操作收进现有记忆审阅，保留旧文案和生效原因，并用已有 Markdown 修订记录实现。之后再做按日期回看一般事实，术语变更历史已可查询。

验收用例包括连续两次纠正、撤回后维持旧版退役、显式恢复、手改后原提案拒绝应用、同一术语在两项目含义不同。对旧的单文件记忆保留读和手动整理路径。一文一条模式承担后台审批和历史。

## 第二轮：用证据和真实任务结果驱动学习

参考 Hermes 在任务后识别用户纠正和可复用流程，并在待审区展示精确变更。Agent Deck 适合继续从任务、日记和验收文本取证。当前先支持用户明确标注的术语更正和验收结果，生成可检查的 Markdown 提案。下一步给已绑定会话增加一个手动「采纳为项目经验」入口，预填原文与关联任务，再按使用情况决定是否扩大自动提议。成功的构建、测试或人工验收可成为流程证据，模型自述只能成为候选。采用跨会话复发、明确触发条件和可复查验证三项作为迁入 Skill 或仓库规则的依据。 [Hermes 的审阅和学习循环](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory) · [Hermes 的流程技能](https://hermes-agent.nousresearch.com/docs/user-guide/features/skills)

召回继续沿用当前的词面、项目别名、显式关系与 FTS。把稳定画像作为会话开始的短快照，术语和近期线索按任务检索。用同一套端到端数据测 Obsidian 派发、GMCP 和 DeepSeek Hook 的默认可见性，并分别记录进入预算、实际投递、用户采纳和用户纠正四个信号。静态画像的顺序不随命中计数变动。 [Hermes 的会话快照](https://hermes-agent.nousresearch.com/docs/user-guide/features/memory#how-memory-gets-injected)

离线评测建议至少包含五类真实任务的脱敏回放：提炼、跨会话关联、时间判断、规则更新、证据不足时保持空结果。围绕同一批任务比较无记忆、当前规则检索和加入别名与关系三个版本，记录误召率、来源正确率、任务完成率和延迟。只有回放证明存在稳定的同义改写漏召，再评估额外索引。 [LongMemEval 的评测维度](https://proceedings.iclr.cc/paper_files/paper/2025/hash/d813d324dbf0598bbdc9c8e79740ed01-Abstract-Conference.html)
