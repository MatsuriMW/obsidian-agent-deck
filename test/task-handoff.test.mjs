import test from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s,c,n){if(s==='obsidian')return {url:'data:text/javascript,export class MarkdownView{};export class Notice{};export class ItemView{constructor(l){Object.assign(this,l)}registerEvent(){}};export class Menu{};export class Modal{};export class Setting{};export class FuzzySuggestModal{};export class AbstractInputSuggest{};export class Component{load(){return this}unload(){}};export const MarkdownRenderer={render:async()=>{}};export function setIcon(){}',shortCircuit:true};if(s.endsWith('.png'))return {url:'data:text/javascript,export default "";',shortCircuit:true};return n(s,c)}`,
    ),
);

const {
  HANDOFF_PROPOSALS_DIR,
  parseTaskHandoff,
  verifyDeliverables,
  formatHandoffSection,
  renderHandoffTemplate,
  proposeHandoff,
  listHandoffProposals,
  isGitWorktreeDir,
  inspectGitWorktree,
  extractDirtyDeliverables,
} = await import("../src/context-core/task-handoff.js");
const J = await import("../src/journal/index.js");
const { resolveTaskProjectState } = await import("../src/projects/task-attribution.js");
const { resolveValidatedDispatchTarget, blockAt } = await import("../src/delegation/payload.js");
const {
  aiGeneratedLineIndices,
  buildGeneratedMatchers,
  isGeneratedVaultFile,
} = await import("../src/context-core/note-hygiene.js");
const { clearVaultIndexCache } = await import("../src/context-core/vault-index.js");
const { vaultRead } = await import("../src/context-core/vault-ops.js");
const { run: runCli } = await import("../src/context-core/cli.js");
const { createMcpServer } = await import("../src/context-core/mcp.js");
const { buildBoardSiblingContext, canRedispatchBoardCard } = await import("../src/projects/fractal-board-model.js");
const { buildDelegationPayload, renderContextBundle } = await import("../src/delegation/harness.js");
const { Delegator } = await import("../src/delegation/delegation.js");
const { DEFAULTS, deepMerge } = await import("../src/constants.js");
const { insertTaskHandoffTemplate, applyTaskHandoffProposals, copyTaskHandoffPack } = await import("../src/notes/delegation.js");

function makeVault() {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-handoff-"));
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-handoff-idx-"));
  fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Agent Deck", "记忆"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Agent Deck", "Answers"), { recursive: true });
  return { vault, indexDir };
}

test("parseTaskHandoff parses CN/EN/bold/emoji fields, file:// links, wikilinks, and ignores code fences", () => {
  const mdPath = path.resolve("/tmp/demo-project/dist/report v1.pdf");
  const block = [
    "- HITLIMIT 🤖 **重构鉴权模块** ^claude-auth-1a2b3c4d5e",
    "  - 🔁 交接：",
    "    - 📁 工作目录：`/tmp/demo-project`",
    "    - 📌 版本：feat/auth @abc1234",
    `    - 📦 **Artifact**: [交付报告](${pathToFileURL(mdPath).href}#page=2) (v2)`,
    "    - 📦 产物：[[Docs/架构说明]]",
    "    - 📦 产物：`out/missing.mp4`",
    "    - 📦 Deliverable: https://example.com/preview",
    "    - ✅ 已完成：",
    "      - 完成 JWT 校验重构",
    "    - 🧪 Verified: `npm test` 42/42 passed",
    "    - ⏭️ 待办：补 E2E 登录用例",
    "  - 📄 [[Agent Deck/Answers/auth-summary]]",
    "  ```md",
    "  - 📦 产物：`ignored/in-fence.txt`",
    "  ```",
  ].join("\n");

  const parsed = parseTaskHandoff(block);
  assert.equal(parsed.hasHandoff, true);
  assert.equal(parsed.cwd, "/tmp/demo-project");
  assert.equal(parsed.version, "feat/auth @abc1234");
  assert.equal(parsed.deliverables.length, 4);
  assert.equal(parsed.deliverables[0].path, mdPath);
  assert.equal(parsed.deliverables[0].version, "v2");
  assert.equal(parsed.deliverables[1].isWikilink, true);
  assert.equal(parsed.deliverables[1].path, "Docs/架构说明");
  assert.equal(parsed.deliverables[2].path, "out/missing.mp4");
  assert.equal(parsed.deliverables[3].isExternal, true);
  assert.deepEqual(parsed.done, ["完成 JWT 校验重构"]);
  assert.deepEqual(parsed.checks, ["`npm test` 42/42 passed"]);
  assert.deepEqual(parsed.next, ["补 E2E 登录用例"]);
  assert.deepEqual(parsed.answers, ["Agent Deck/Answers/auth-summary"]);
});

test("verifyDeliverables distinguishes ready, empty (0 B), missing, external, and unverified", () => {
  const { vault, indexDir } = makeVault();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cwd-"));
  try {
    fs.mkdirSync(path.join(cwd, "out"), { recursive: true });
    fs.writeFileSync(path.join(cwd, "out", "ok.txt"), "hello world", "utf8");
    fs.writeFileSync(path.join(cwd, "out", "empty.txt"), "", "utf8");
    fs.mkdirSync(path.join(vault, "Docs"), { recursive: true });
    fs.writeFileSync(path.join(vault, "Docs", "Spec.md"), "# Spec\n", "utf8");

    const parsed = parseTaskHandoff([
      "- TODO demo",
      "  - 📦 产物：`out/ok.txt` (v1)",
      "  - 📦 产物：[[Docs/Spec]]",
      "  - 📦 产物：`out/empty.txt`",
      "  - 📦 产物：`out/missing.txt`",
      "  - 📦 产物：[在线预览](https://example.com/demo)",
      "  - 📦 产物：还没确定路径的草稿说明",
    ].join("\n"));

    const res = verifyDeliverables(parsed.deliverables, { cwd, vaultPath: vault });
    assert.equal(res.items[0].status, "ready");
    assert.equal(res.items[0].sizeBytes, 11);
    assert.equal(res.items[1].status, "ready");
    assert.equal(res.items[2].status, "empty");
    assert.equal(res.items[3].status, "missing");
    assert.equal(res.items[4].status, "external");
    assert.equal(res.items[5].status, "unverified");
    assert.equal(res.readyCount, 2);
    assert.equal(res.totalLocal, 4);
    assert.equal(res.deliveryStatus, "partial");

    const replyOnly = verifyDeliverables([], { cwd, vaultPath: vault });
    assert.equal(replyOnly.deliveryStatus, "reply-only");

    const allMissing = verifyDeliverables([{ raw: "`nope.bin`", label: "nope.bin", path: "nope.bin", isExternal: false, isWikilink: false }], { cwd, vaultPath: vault });
    assert.equal(allMissing.deliveryStatus, "missing");

    const section = formatHandoffSection(parsed, { verified: res, prevAgent: "Claude Code", prevState: "HITLIMIT" });
    assert.ok(section.includes("[已就绪]"));
    assert.ok(section.includes("[空文件]"));
    assert.ok(section.includes("[缺失]"));
    assert.ok(section.includes("[外链]"));
    assert.ok(section.includes("[待核实]"));
    assert.ok(section.includes("已落盘 2/4"));
    assert.equal(formatHandoffSection(parseTaskHandoff("- TODO 普通任务"), {}), "");
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("note-hygiene keepHandoff and vaultRead include_handoff keep handoff/Answers/proposals isolated from general search", () => {
  const { vault, indexDir } = makeVault();
  clearVaultIndexCache();
  try {
    fs.writeFileSync(path.join(vault, "Agent Deck", "Answers", "ans-1.md"), "# 答案归档\n\n详细结论与命令。\n", "utf8");
    fs.writeFileSync(
      path.join(vault, "日记.md"),
      [
        "- HITLIMIT 🤖 **API 迁移** ^claude-api-1234567890",
        "  - 🔗 [Claude Code](claude://resume?session=1234567890abcdef1234)",
        "  - ⏱ 10:00–10:15 · 共 15m · 12k tok · Claude Code",
        "  - 第1轮：**任务**：迁移接口；**结论**：完成了路由。",
        "  - 🔁 交接：",
        "    - 📁 工作目录：`/tmp/api-repo`",
        "    - 📦 产物：`src/routes.js`",
        "    - 🧪 验证：`npm test` 通过",
        "    - ⏭️ 待办：补集成测试",
        "  - 📄 [[Agent Deck/Answers/ans-1]]",
      ].join("\n"),
      "utf8",
    );

    const lines = fs.readFileSync(path.join(vault, "日记.md"), "utf8").split("\n");
    const defaultSkipped = aiGeneratedLineIndices(lines);
    assert.equal(defaultSkipped.has(4), true);
    assert.equal(defaultSkipped.has(9), true);

    const handoffSkipped = aiGeneratedLineIndices(lines, { keepHandoff: true });
    assert.equal(handoffSkipped.has(2), true);
    assert.equal(handoffSkipped.has(3), true);
    assert.equal(handoffSkipped.has(4), false);
    assert.equal(handoffSkipped.has(5), false);
    assert.equal(handoffSkipped.has(9), false);

    const matchers = buildGeneratedMatchers();
    assert.equal(isGeneratedVaultFile(`${HANDOFF_PROPOSALS_DIR}/x.md`, "", matchers).isGenerated, true);
    assert.equal(isGeneratedVaultFile("Agent Deck/共享记忆/x.md", "", matchers).isGenerated, true);

    const blockedTask = vaultRead(vault, "日记#^claude-api-1234567890", { indexOpts: { indexDir, persist: false } });
    assert.equal(blockedTask.ok, false);
    assert.equal(blockedTask.blockedAiLog, true);

    const allowedTask = vaultRead(vault, "日记#^claude-api-1234567890", { includeHandoff: true, indexOpts: { indexDir, persist: false } });
    assert.equal(allowedTask.ok, true);
    assert.ok(allowedTask.content.includes("API 迁移"));
    assert.ok(allowedTask.content.includes("🔁 交接"));
    assert.ok(allowedTask.content.includes("Agent Deck/Answers/ans-1"));
    assert.ok(!allowedTask.content.includes("第1轮"));

    const blockedAns = vaultRead(vault, "Agent Deck/Answers/ans-1", { indexOpts: { indexDir, persist: false } });
    assert.equal(blockedAns.ok, false);
    assert.equal(blockedAns.blockedGenerated, true);

    const allowedAns = vaultRead(vault, "Agent Deck/Answers/ans-1", { includeHandoff: true, indexOpts: { indexDir, persist: false } });
    assert.equal(allowedAns.ok, true);
    assert.ok(allowedAns.content.includes("详细结论与命令"));

    // Still blocks dispatch payloads and memory store even with includeHandoff: true
    fs.mkdirSync(path.join(vault, "Agent Deck", "派发"), { recursive: true });
    fs.writeFileSync(path.join(vault, "Agent Deck", "派发", "p1.md"), "# payload\n", "utf8");
    clearVaultIndexCache();
    const blockedPayload = vaultRead(vault, "Agent Deck/派发/p1", { includeHandoff: true, indexOpts: { indexDir, persist: false } });
    assert.equal(blockedPayload.ok, false);
    assert.equal(blockedPayload.blockedGenerated, true);
  } finally {
    clearVaultIndexCache();
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("CLI handoff-propose/handoff-list and MCP handoff_propose/vault_read(include_handoff) work end-to-end", () => {
  const { vault, indexDir } = makeVault();
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cli-cwd-"));
  clearVaultIndexCache();
  try {
    fs.writeFileSync(path.join(cwd, "deliverable.md"), "# Result\n", "utf8");
    fs.writeFileSync(path.join(vault, "任务单.md"), "- HITLIMIT 修登录 ^claude-login-1234567890\n  - 🔁 交接：\n    - ⏭️ 待办：跑 smoke test\n", "utf8");

    const cliProp = runCli([
      "handoff-propose",
      "--task", "[[任务单#^claude-login-1234567890]]",
      "--agent", "claude",
      "--cwd", cwd,
      "--deliverable", "deliverable.md",
      "--check", "npm test: pass",
      "--next", "跑 smoke test",
      "--vault", vault,
    ]);
    assert.equal(cliProp.code, 0);
    assert.ok(cliProp.out.includes("status: proposed"));

    const cliList = runCli(["handoff-list", "--task", "[[任务单#^claude-login-1234567890]]", "--vault", vault]);
    assert.equal(cliList.code, 0);
    assert.ok(cliList.out.includes("[proposed]"));

    const cliRead = runCli(["vault-read", "任务单#^claude-login-1234567890", "--include-handoff", "--vault", vault, "--index-dir", indexDir]);
    assert.equal(cliRead.code, 0);
    assert.ok(cliRead.out.includes("跑 smoke test"));

    const mcpRo = createMcpServer({ vault, allowWrite: false, indexDir });
    const roList = mcpRo.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/list" });
    assert.equal(roList.result.tools.some((t) => t.name === "task_checkpoint"), false);

    const mcpRw = createMcpServer({ vault, allowWrite: true, indexDir });
    const rwList = mcpRw.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/list" });
    assert.equal(rwList.result.tools.some((t) => t.name === "task_checkpoint"), true);

    const mcpCall = mcpRw.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "task_checkpoint",
        arguments: {
          task_ref: "[[任务单#^claude-login-1234567890]]",
          agent: "codex",
          cwd,
          deliverables: ["deliverable.md"],
          done: ["补完 smoke test"],
        },
      },
    });
    assert.equal(Boolean(mcpCall.result.isError), false);
    assert.ok(mcpCall.result.content[0].text.includes("Agent Deck/流转/交接/"));

    const mcpRead = mcpRw.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "vault_read",
        arguments: { ref: "任务单#^claude-login-1234567890", include_handoff: true },
      },
    });
    assert.equal(Boolean(mcpRead.result.isError), false);
    assert.ok(mcpRead.result.content[0].text.includes("跑 smoke test"));
  } finally {
    clearVaultIndexCache();
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(cwd, { recursive: true, force: true });
  }
});

test("Handoff proposal frontmatter escapes control characters and preserves task references", () => {
  const { vault, indexDir } = makeVault();
  try {
    const taskRef = "[[任务\t\u0001分隔\u2028笔记#^ad-handoff-123]]";
    const version = "分支\tA\n续行";
    const out = proposeHandoff(vault, { taskRef, version, summary: "继续检查交接" });
    const frontmatter = fs.readFileSync(out.path, "utf8").split("\n---\n", 1)[0];
    const refScalar = /^task_ref: (.*)$/m.exec(frontmatter)?.[1];
    assert.ok(refScalar);
    assert.equal(JSON.parse(refScalar), taskRef);
    assert.equal(listHandoffProposals(vault, { taskRef })[0]?.version, version);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("Two-agent relay: Claude stops at HITLIMIT, proposes handoff, imports into task block, and Codex inherits cwd + verified deliverables without touching prefix", async () => {
  const { vault, indexDir } = makeVault();
  const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-relay-proj-"));
  try {
    fs.writeFileSync(path.join(projectDir, "draft-report.md"), "# Draft Report v1\nReady for Codex.\n", "utf8");
    const taskNotePath = "Projects/RelayTask.md";
    fs.mkdirSync(path.join(vault, "Projects"), { recursive: true });
    const initialTaskNote = [
      "- HITLIMIT 🤖 **完成发布脚本与文档** ^claude-relay-1234567890",
      "  - 🔗 [Claude Code](claude://resume?session=11111111111111111111)",
    ].join("\n") + "\n";
    const files = new Map([[taskNotePath, initialTaskNote]]);

    assert.equal(canRedispatchBoardCard({ kw: "HITLIMIT", activeJob: null, isMirror: false }), true);
    assert.equal(canRedispatchBoardCard({ kw: "PAUSED", activeJob: null, isMirror: false }), true);
    assert.equal(canRedispatchBoardCard({ kw: "WAITING", activeJob: null, isMirror: false }), true);
    assert.equal(canRedispatchBoardCard({ kw: "TOREVIEW", activeJob: null, isMirror: false }), true);
    assert.equal(canRedispatchBoardCard({ kw: "DONE", activeJob: null, isMirror: false }), false);

    // Propose handoff from Claude Code
    const prop = proposeHandoff(vault, {
      taskRef: `[[${taskNotePath}#^claude-relay-1234567890]]`,
      agent: "claude",
      cwd: projectDir,
      version: "v1",
      deliverables: ["draft-report.md (v1)"],
      done: ["完成初稿脚本"],
      checks: ["node --check relay.js PASS"],
      next: ["让 Codex 补齐边界测试并生成最终摘要"],
    });
    assert.equal(prop.status, "proposed");
    assert.equal(prop.deliveryStatus, "delivered");
    // Source note untouched until explicit apply
    assert.equal(files.get(taskNotePath), initialTaskNote);

    const mockPlugin = {
      settings: deepMerge(DEFAULTS, { delegate: { contextBudgetTokens: 950 } }),
      jobs: {},
      vaultPath: vault,
      notices: [],
      app: {
        vault: {
          getAbstractFileByPath: (p) => (files.has(p) ? { path: p, extension: "md" } : null),
          read: async (f) => files.get(f.path),
          process: async (f, fn) => {
            const next = fn(files.get(f.path));
            files.set(f.path, next);
            return next;
          },
        },
        metadataCache: { getFirstLinkpathDest: () => null },
      },
      notice(msg) { this.notices.push(msg); },
      readNote: async (p) => files.get(p),
      sessionsAtTask: () => [{ agent: "claude", sid: "11111111111111111111", cwd: projectDir, state: "limit" }],
    };

    // Import proposal into task block
    const imported = await applyTaskHandoffProposals(mockPlugin, taskNotePath, 0);
    assert.equal(imported, 1);
    assert.equal(listHandoffProposals(vault).length, 0);
    assert.equal(listHandoffProposals(vault, { includeApplied: true }).length, 1);

    // Insert template is idempotent once handoff exists
    const insertedAgain = await insertTaskHandoffTemplate(mockPlugin, taskNotePath, 0);
    assert.equal(insertedAgain, false);

    const updatedLines = files.get(taskNotePath).split("\n");
    const block = { start: 0, end: updatedLines.length - 2, indent: 0, text: updatedLines.slice(0, -1).join("\n") };

    // Compare prefix bytes before/after handoff enrichment
    const baseline = await buildDelegationPayload({
      plugin: mockPlugin,
      file: { path: taskNotePath },
      lines: updatedLines,
      block,
      opts: { agent: "codex", newSession: false },
    });
    const baselinePrefix = JSON.stringify(baseline.bundle.prefix);

    const resolvedRelay = await buildDelegationPayload({
      plugin: mockPlugin,
      file: { path: taskNotePath },
      lines: updatedLines,
      block,
      opts: {
        agent: "codex",
        newSession: true,
        handoffMeta: { prevAgent: "claude", prevCwd: projectDir, prevState: "HITLIMIT" },
      },
    });
    const delegator = new Delegator(mockPlugin);
    const enriched = {
      file: { path: taskNotePath },
      lines: updatedLines,
      block,
      cwd: projectDir,
      projectName: "RelayTask",
      opts: {
        agent: "codex",
        newSession: true,
        handoffMeta: { prevAgent: "claude", prevCwd: projectDir, prevState: "HITLIMIT" },
      },
      ...resolvedRelay,
    };
    await delegator.enrichPrompt(enriched);
    assert.equal(JSON.stringify(enriched.bundle.prefix), baselinePrefix, "handoff must not mutate bundle.prefix");
    assert.ok(enriched.prompt.includes("任务交接上下文"));
    assert.ok(enriched.prompt.includes(projectDir));
    assert.ok(enriched.prompt.includes("[已就绪]"));
    assert.ok(enriched.prompt.includes("node --check relay.js PASS"));
    assert.ok(enriched.prompt.includes("让 Codex 补齐边界测试并生成最终摘要"));
    assert.equal(enriched.bundle.stats.deliveryStatus, "delivered");

    // Sibling board context surfaces upstream deliverable summary when blockText has handoff
    const siblingCtx = buildBoardSiblingContext(
      { title: "总任务", columns: [{ id: "done", cards: [{ line: 0, title: "子任务A", agent: "claude" }] }, { id: "todo", cards: [{ line: 5, title: "子任务B", agent: "codex" }] }] },
      5,
      { upstreamReports: [{ title: "子任务A", agent: "claude", state: "done", blockText: block.text, output: "已交付" }], stage: 2, totalStages: 2 },
    );
    assert.ok(siblingCtx.includes("产物："));
    assert.ok(siblingCtx.includes("验证："));
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(projectDir, { recursive: true, force: true });
  }
});

test("linked git worktree preserves preferredCwd over registered main project, inspects dirty state, and keeps multi-agent writeback in one block", async () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wt-handoff-"));
  const { vault, indexDir } = makeVault();
  const mainRepo = path.join(tmpRoot, "main-repo");
  const wtDir = path.join(tmpRoot, "wt-feat");
  try {
    fs.mkdirSync(mainRepo, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    fs.writeFileSync(path.join(mainRepo, "app.js"), "export const a = 1;\n", "utf8");
    execFileSync("git", ["add", "app.js"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["commit", "-m", "init"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["worktree", "add", wtDir, "-b", "feat/relay"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });

    const wtSub = path.join(wtDir, "sub");
    fs.mkdirSync(wtSub, { recursive: true });
    assert.equal(isGitWorktreeDir(mainRepo), false);
    assert.equal(isGitWorktreeDir(wtDir), true);
    assert.equal(isGitWorktreeDir(wtSub), true);

    fs.writeFileSync(path.join(wtDir, "app.js"), "export const a = 2;\n", "utf8");
    fs.writeFileSync(path.join(wtDir, "notes.txt"), "uncommitted\n", "utf8");
    const gitState = inspectGitWorktree(wtDir);
    assert.ok(gitState);
    assert.equal(gitState.branch, "feat/relay");
    assert.match(gitState.head, /^[0-9a-f]{4,}$/i);
    assert.equal(gitState.isWorktree, true);
    assert.equal(gitState.totalDirty, 2);
    assert.ok(gitState.dirtyFiles.some((line) => line.includes("app.js")));
    assert.ok(gitState.dirtyFiles.some((line) => line.includes("notes.txt")));

    const renderedHandoff = formatHandoffSection(
      parseTaskHandoff(`  - 🔁 交接：\n    - 📁 工作目录：\`${wtDir}\`\n    - 📦 产物：\`app.js\``),
      { verified: verifyDeliverables([{ path: "app.js", label: "app.js", isWikilink: false, isExternal: false }], { cwd: wtDir, vaultPath: vault }), gitState },
    );
    assert.ok(renderedHandoff.includes("git worktree"));
    assert.ok(renderedHandoff.includes("未提交改动（2 项"));
    assert.ok(renderedHandoff.includes("app.js"));

    const notePath = "Projects/Demo.md";
    const lines = [
      "- HITLIMIT 🤖 **继续 worktree 修复** ^agy-wt-1234567890",
      "  - 🔗 [Antigravity](agent-deck://session/antigravity/11111111-1111-1111-1111-111111111111)",
      "  - 手写备注：保留未提交改动",
      "  - 🔁 交接： 来自 Antigravity",
      `    - 📁 工作目录：\`${wtDir}\``,
      "    - 📦 产物：`app.js`",
    ];
    const blk = blockAt(lines, 0);
    let saveCalls = 0;
    const settings = deepMerge({}, DEFAULTS);
    settings.projectFolders = { Demo: mainRepo };
    const plugin = {
      vaultPath: vault,
      settings,
      app: {
        vault: { configDir: ".obsidian" },
        metadataCache: { getFirstLinkpathDest: () => null },
      },
      saveSettings: () => { saveCalls++; },
      projectFolderSuggestions: () => [],
    };
    const delegator = {
      plugin,
      settings,
      vaultPath: vault,
      C: settings.delegate,
    };

    const pickerState = resolveTaskProjectState(plugin, notePath, lines, blk, { preferredCwd: wtDir });
    assert.equal(path.resolve(pickerState.cwd), path.resolve(wtDir));
    assert.equal(pickerState.customCwd, true);
    assert.equal(pickerState.selectedName, "Demo");

    const resolvedExplicit = resolveValidatedDispatchTarget(delegator, {
      agent: "codex",
      opts: { cwd: wtDir, newSession: true },
      resolved: { file: { path: notePath }, lines, block: blk },
      validExplicitCwd: wtDir,
    });
    assert.equal(path.resolve(resolvedExplicit.cwd), path.resolve(wtDir));
    assert.equal(resolvedExplicit.projectName, "Demo");
    assert.equal(path.resolve(settings.projectFolders.Demo), path.resolve(mainRepo));
    assert.equal(saveCalls, 0);

    const resolvedFallback = resolveValidatedDispatchTarget(delegator, {
      agent: "codex",
      opts: { newSession: true, preferredCwd: wtDir },
      resolved: { file: { path: notePath }, lines, block: blk },
      validExplicitCwd: "",
    });
    assert.equal(path.resolve(resolvedFallback.cwd), path.resolve(wtDir));
    assert.equal(resolvedFallback.projectName, "Demo");
    assert.equal(path.resolve(settings.projectFolders.Demo), path.resolve(mainRepo));

    // Two-agent writeback in the same task block
    const agySid = "11111111-1111-1111-1111-111111111111";
    const codexSid = "22222222-2222-2222-2222-222222222222";
    let noteText = lines.join("\n") + "\n";
    const r1 = J.syncSessionEntry(noteText, {
      sid: agySid,
      agent: "antigravity",
      blockId: "agy-wt-1234567890",
      rounds: [{ n: 1, said: "已在 worktree 完成第一步并保留未提交改动" }],
      granularity: "round",
    });
    noteText = r1.text;
    const updatedLines = noteText.split("\n");
    updatedLines.splice(1, 0, `  - 🔗 [Codex](${J.deckSessionUrl("codex", codexSid)})`);
    const r2 = J.syncSessionEntry(updatedLines.join("\n"), {
      sid: codexSid,
      agent: "codex",
      blockId: "agy-wt-1234567890",
      rounds: [{ n: 1, said: "已在同一 worktree 补完剩余实现并通过测试" }],
      granularity: "round",
    });
    const finalNote = r2.text;
    assert.ok(finalNote.includes("^agy-wt-1234567890"));
    assert.ok(finalNote.includes(agySid));
    assert.ok(finalNote.includes(codexSid));
    assert.ok(finalNote.includes("已在 worktree 完成第一步并保留未提交改动"));
    assert.ok(finalNote.includes("已在同一 worktree 补完剩余实现并通过测试"));
    assert.ok(finalNote.includes("手写备注：保留未提交改动"));
    assert.ok(finalNote.includes("🔁 交接："));
  } finally {
    try { execFileSync("git", ["worktree", "remove", "--force", wtDir], { cwd: mainRepo, stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("extractDirtyDeliverables, auto-prefilled insertTaskHandoffTemplate, and portable copyTaskHandoffPack work for closed clients", async () => {
  assert.deepEqual(
    extractDirtyDeliverables({
      dirtyFiles: [
        " M src/a.js",
        "?? \"dir with space/b.md\"",
        "R  old.js -> src/new.js",
        "M  src/a.js",
      ],
    }, { maxItems: 3 }),
    ["`src/a.js`", "`dir with space/b.md`", "`src/new.js`"],
  );

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-closed-pack-"));
  const { vault, indexDir } = makeVault();
  const mainRepo = path.join(tmpRoot, "main-repo");
  const wtDir = path.join(tmpRoot, "wt-closed");
  try {
    fs.mkdirSync(mainRepo, { recursive: true });
    execFileSync("git", ["init", "-b", "main"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.name", "Test"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    fs.writeFileSync(path.join(mainRepo, "app.js"), "export const x = 1;\n", "utf8");
    execFileSync("git", ["add", "app.js"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["commit", "-m", "init"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    execFileSync("git", ["worktree", "add", wtDir, "-b", "feat/closed"], { cwd: mainRepo, stdio: "ignore", windowsHide: true });
    fs.writeFileSync(path.join(wtDir, "app.js"), "export const x = 2;\n", "utf8");

    const notePath = "Projects/ClosedDemo.md";
    const initialNote = [
      "# ClosedDemo",
      "",
      "- HITLIMIT 实现 app.js 逻辑并验证 ^orca-close123456",
      "  - 🔗 [Orca：ClosedDemo](obsidian://agent-deck?do=open&agent=orca&sid=orca-close-sid-1)",
      "  - 手写备注：保持纯 ESM",
      "  - 第1轮：已完成第一步（保留 x = 2） <!-- ad-turn:orcaclose1:1 -->",
      "",
    ].join("\n");
    const files = new Map([[notePath, initialNote]]);
    const notices = [];
    const copied = [];
    const settings = deepMerge({}, DEFAULTS);
    settings.projectFolders = { ClosedDemo: mainRepo };
    const plugin = {
      vaultPath: vault,
      settings,
      jobs: {},
      app: {
        hostBridge: { writeClipboard: (txt) => copied.push(txt) },
        vault: {
          configDir: ".obsidian",
          getAbstractFileByPath: (p) => (files.has(p) ? { path: p, extension: "md" } : null),
          read: async (f) => files.get(f.path),
          process: async (f, fn) => {
            const next = fn(files.get(f.path));
            files.set(f.path, next);
            return next;
          },
        },
        metadataCache: { getFirstLinkpathDest: () => null },
      },
      readNote: async (p) => files.get(p),
      notice: (msg) => notices.push(msg),
      sessionsAtTask: () => [{ agent: "orca", sid: "orca-close-sid-1", cwd: wtDir, state: "stopped" }],
    };

    // Call with cursor on child line inside the block (line index 4)
    const inserted = await insertTaskHandoffTemplate(plugin, notePath, 4);
    assert.equal(inserted, true);
    const afterInsert = files.get(notePath);
    assert.ok(afterInsert.includes("- 🔁 交接： 来自 orca"));
    assert.ok(afterInsert.includes(`- 📁 工作目录：\`${wtDir}\``));
    assert.ok(afterInsert.includes("feat/closed"));
    assert.ok(afterInsert.includes("(worktree)"));
    assert.ok(afterInsert.includes("- 📦 产物：`app.js`"));
    assert.ok(afterInsert.includes("- ✅ 已完成：已完成第一步（保留 x = 2）"));
    assert.equal(await insertTaskHandoffTemplate(plugin, notePath, 2), false);

    // Copy universal handoff pack even when cursor sits on a child bullet
    const pack = await copyTaskHandoffPack(plugin, notePath, 5);
    assert.equal(copied.length, 1);
    assert.equal(copied[0], pack);
    assert.ok(pack.includes("# 任务交接包：实现 app.js 逻辑并验证"));
    assert.ok(pack.includes(`来源笔记：${notePath}`));
    assert.ok(pack.includes("任务交接上下文"));
    assert.ok(pack.includes(wtDir));
    assert.ok(pack.includes("Git 状态"));
    assert.ok(pack.includes("未提交改动"));
    assert.ok(pack.includes("[已就绪]"));
    assert.ok(pack.includes("已完成第一步（保留 x = 2）"));
    assert.equal(pack.includes("^orca-close123456"), false);
    assert.equal(pack.includes("ad-turn:"), false);
  } finally {
    try { execFileSync("git", ["worktree", "remove", "--force", wtDir], { cwd: mainRepo, stdio: "ignore", windowsHide: true }); } catch { /* ignore */ }
    fs.rmSync(tmpRoot, { recursive: true, force: true });
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("parseTaskHandoff strips #heading anchors on consolidated monthly Answers links", () => {
  const block = [
    "- DONE 任务 ^ad-ans1",
    "\t- 第1轮：关键结论在这里 · 📄 [[Agent Deck/Answers/2026-12/2026-12-24-测试问答.md#第 1 轮|完整回答]]",
  ].join("\n");
  const parsed = parseTaskHandoff(block);
  assert.deepEqual(parsed.answers, ["Agent Deck/Answers/2026-12/2026-12-24-测试问答.md"]);
});
