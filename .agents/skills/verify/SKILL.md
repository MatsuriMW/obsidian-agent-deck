---
name: verify
description: Agent Deck 施工交付默认闭环（可修可复测），区别于同级 5 个只读审计 Skill。凡修改代码、样式、菜单栏、跨宿主契约或测试，向用户汇报完成或执行 `gh pr ready` 前必须加载并跑完本 Skill。
---

# Verify Closed Loop (`agent-deck`)

施工交付默认闭环（可修可复测），区别于同级 5 个只读审计 Skill（`architecture-audit`、`bug-sweep`、`data-safety`、`regression-audit`、`release-audit`）。底层由 [scripts/verify-loop.mjs](../../../scripts/verify-loop.mjs) 驱动。

## 1. 内循环：按改动自动路由快验

```sh
npm run verify:fast
```

调试路由命中可用干跑模式：

```sh
node scripts/verify-loop.mjs --mode fast --dry-run --json
```

完整输出只写入系统临时目录（`summary.json` 与分步日志，自动清理仅保留最近 10 份），终端仅输出精简 Scorecard、耗时、`topErrors`（剥离 ANSI 码并合并 stdout/stderr 保序）、量化指标（`summary.json.metrics` 含 `eval` 分数、规模延迟与产物体积）、产物预算与日志路径。非默认分支默认汇总 `base...HEAD` 与工作区改动的并集（单步调试可加 `--worktree-only`）；默认分支存在未提交改动时输出 `WARN` 并置 `flags.dirtyOnDefaultBranch`。

## 2. 条件触发项

- **`flags.contractGuardRequired === true`**（涉及 `src/host/`、`src/client-bridge.js`、`src/data-paths.js`、`src/infra/platform.js`、`src/main.js`）：
  - 联动全局 `contract-guard` 核对跨宿主 API、版本常量与 duck-typing 守卫；
  - 若改动触及跨宿主契约（`host-bridge` / `client-bridge` / `plugin.api`），同步核对 `outline-journal-app` 集成测试。
- **`flags.menubarChanged === true`**：在 macOS 上严格按序执行 `node scripts/sync-menubar-swift.mjs` → `swiftc -typecheck src/menubar.swift` → `swiftlint lint src/menubar.swift`；非 `darwin` 显式记 `SKIP`。
- **`flags.uiChanged === true`**：确认 `lint:design` 通过，并查阅 `docs/feature-map.json` 中对应条目的 `uiSurfaces` 核对受影响视图、选择器与定向校验命令；真宿主验证按三档降级：
  1. 已配置环境变量 `AGENT_DECK_SANDBOX_VAULT`（及可选 `AGENT_DECK_SANDBOX_VAULT_NAME`）→ 执行沙箱安装、`host-smoke-syntax`（`node --check` 校验部署产物），以及配置 CLI 时重载与 `dev:errors`；
  2. 未配置沙箱且本次任务确实需要用户正式库实测 → **必须先征得用户明确授权**后再执行 `npm run install:plugin -- <Vault路径>` 与重载；
  3. 无授权或无环境 → 在汇报中显式声明 `SKIP` 未做 Obsidian 实机验证。

## 3. 交卷前全量门禁

```sh
npm run verify:full
```

固定执行：`lint`（已内嵌 `lint:design`，不重复跑）→ `verify:models` → `build` → `test` → `eval` → `check:deploy` →（如改 menubar 且在 macOS）Swift 3 步 → `git diff --no-ext-diff --check`（有暂存则加 `--cached`）→ 可选沙箱冒烟（未设环境变量时优雅 `SKIP`）。

重点核对 Scorecard 中的 `main.js` 与 `styles.css` 体积余量：`main.js` 剩余 `< 300 KiB` 或 `styles.css` 剩余 `< 64 KiB` 触发 `BUDGET WARN` 时，必须在汇报中显式提示。

- **长会话收口重锚**：若本分支改动 `>= 5` 个文件或新增 UI 表面/跨层契约，发 `gh pr ready` 前重读一次 `AGENTS.md` 的 `非目标` 与 `设计取舍与北极星指标`，并按涉及域执行对应的只读审计 Skill（`architecture-audit` / `data-safety` / `regression-audit`）。

## 4. 自修与止损

- 任一步失败：读取对应 `.log` 与首个错误 → 定位根因 → 最小修复 → 重跑。
- 最多 **2 轮**自修；仍未通过立即停手并附日志路径汇报。
- **严禁**删除测试、放宽包体预算或 lint 阈值、或添加无理由 suppress。
