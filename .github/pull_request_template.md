## Summary / Intent Contract

- 说明本次改动解决的问题、预期行为及落层模块（根因层优先，避免在调用方补特判或延时）。
- 保持改动最小且与目标直接相关。

## Redline Checklist (`AGENTS.md`)

- [ ] 插件正本改动仅落在 `src/`（测试与 `scripts/run-tests.mjs` 登记、构建刷新除外）；未手改构建产物（`main.js` / `styles.css`）、合成的 `src/menubar.swift` 或库内安装文件
- [ ] 路径/原子写/Node 探测走 `src/infra/platform.js`，库内数据路径走 `src/data-paths.js`，宿主 API 走 `src/host/host-bridge.js`，子进程走 `src/security.js`（Windows 传 `windowsHide: true`）
- [ ] 全 `src/` 无 `vm` / `node:vm`，无裸 `innerHTML` / `outerHTML` / `insertAdjacentHTML`
- [ ] 尊重 `private: true` / `excludedDirs`，源码与测试零个人路径、零私库名
- [ ] 如变更持久化、缓存、索引、脚本或跨端协议，已递增对应版本常量并同步 `docs/specs/`（模块增删改名已同步索引）
- [ ] 新增 `test/*.test.mjs` 已登记到 `scripts/run-tests.mjs`（若适用）

## Verification

- [ ] `npm run lint && npm run build && npm test && npm run eval && npm run check:deploy && git diff --check`
- [ ] 如有暂存改动：`git diff --cached --check`
- [ ] 如改动 Swift：`swiftc -typecheck src/menubar.swift && swiftlint lint src/menubar.swift`

## Uncovered / Manual Verification Notes

- 注明实测平台及未覆盖空白（如 Windows / Obsidian 真机手测、ACP 客户端实测）。
