---
name: release-audit
description: 为 Agent Deck 候选发布做上线前验收，核对构建产物、跨宿主契约、老用户升级、平台覆盖和发布阻断项。用于判断“能否发版、还缺什么证据”，不自动发布。
---

# 发布前验收

遵守 [项目专项审查](../../../AGENTS.md#项目专项审查)。确认审查对象是指定提交、标签还是当前工作区，列出包含的改动和目标平台。不要把另一份构建的测试结果算到当前候选。

1. 对照 `docs/task-workflow.zh-CN.md` 的已知空白、`docs/specs/spec-change-template.md` 和 `.github/workflows/ci.yml`。涉及 API、桥接、设置或缓存协议时复用 `contract-guard` 的宿主与版本检查，并核对 `test/protocol-golden.test.mjs`。按 `.github/workflows/release.yml` 核对候选标签和版本，不运行发布工作流。
2. 按 AGENTS.md 的标准门禁核验候选。只审查时在隔离副本运行会写入的步骤，保留当前未提交内容。先确认测试使用候选产物，再执行门禁。工作区差异检查在原仓库只读执行，暂存内容加查 `git diff --cached --check`。按需执行 Swift 检查。核对 `scripts/check-deploy.mjs` 的版本、体积及内嵌和独立 CLI/MCP 一致性。
3. 按变更选择升级与冒烟场景。用临时库比较全新安装、旧配置升级、重载、退出和恢复。跨平台检查参考 `test/windows-compat.test.mjs`、`test/mobile-compat.test.mjs` 和 `test/e2e-refactor-flows.test.mjs`。获准操作指定 Obsidian 库后才用 `obsidian-cli` 按项目安装重载流程实测。先核对库名和备份，限定样本，清理后核对设置与原文件。正式库禁做故障注入。
4. 分开记录 macOS、Windows、Obsidian、Outline Journal 和移动伴生端的适用范围。区分本地自动化、模拟、对应提交的 CI、宿主实机和未测。单靠 CI 配置或构建成功不能推断实机结果。

隔离验证时先保留候选原有产物，与重新构建的四份文件逐一比较。若另设 HOME，注意 `test/project-folders.test.mjs` 会过滤临时路径下的项目，`test/codex-desktop.test.mjs` 会模拟精简 PATH。可在非临时路径下创建一次性 HOME，保证模拟 GUI 能找到当前 Node。环境导致的失败需记录原因，复跑单项后再跑完整门禁。

先给发布建议，再列阻断项、证据缺口、建议补测与回退条件。必需门禁失败或存在已确认的数据损坏风险时建议暂缓。缺少关键证据时明确说明无法确认。即使获准修复，也不自动改发布版本、打标签、推送、发布或通知他人。
