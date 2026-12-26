import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s,c,n){if(s==='obsidian')return {url:'data:text/javascript,export class MarkdownView{};export class Notice{};export class ItemView{constructor(l){Object.assign(this,l)}registerEvent(){}};export class Menu{};export class Modal{};export class Setting{};export class FuzzySuggestModal{};export class AbstractInputSuggest{};export class Component{load(){return this}unload(){}};export const MarkdownRenderer={render:async()=>{}};export function setIcon(){}',shortCircuit:true};if(s.startsWith('@codemirror/'))return {url:'data:text/javascript,export const StateEffect={define:()=>({of:()=>{}})};export const StateField={define:()=>({})};export class RangeSetBuilder{add(){}finish(){return {}}};export const EditorState={};export const Prec={};export class Decoration{static widget(s){return s}static line(s){return s}static mark(s){return s}static replace(s){return s}};export class WidgetType{};export class ViewPlugin{static fromClass(c){return c}};export class EditorView{};export function foldedRanges(){return {iter(){}}}export const foldEffect={};export const unfoldEffect={};export function syntaxTree(){return {iterate(){}}}',shortCircuit:true};if(s.endsWith('.png'))return {url:'data:text/javascript,export default "";',shortCircuit:true};return n(s,c)}`,
    ),
);

const {
  MEMORY_INDEX_FILE,
  MEMORY_PUBLISHED_FILE,
  parseMemoryFile,
  reconcileMemoryFile,
  serializeMemoryFile,
} = await import("../src/memory-store.js");
const {
  REDACTED_LINK_TEXT,
  REDACTED_SOURCE_LABEL,
  formatPublishPreview,
  parsePublishedManifest,
  renderPublishedManifest,
  planSharedMemoryPublish,
  publishSharedMemory,
  renderSharedSnapshotFromDir,
  rewritePortableLinks,
} = await import("../src/context-core/shared-memory.js");
const { clearMemoryCache, loadMemories } = await import("../src/context-core/memory-ops.js");
const { clearVaultIndexCache } = await import("../src/context-core/vault-index.js");
const { run: runCli } = await import("../src/context-core/cli.js");
const { createMcpServer } = await import("../src/context-core/mcp.js");
const { buildMcpArgs, parseServerArgs } = await import("../src/context-core/mcp-formats.js");
const { DreamSharing } = await import("../src/dream-sharing.js");
const {
  copyMcpConfig,
  filterProjectShareCandidates,
  publishSharedMemories,
  setCurrentMemoryScope,
  setProjectMemoryScope,
  summarizeProjectShareStats,
} = await import("../src/memory-commands.js");

function makeVault() {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-share-pub-"));
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-share-pub-idx-"));
  fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Agent Deck", "记忆"), { recursive: true });
  fs.mkdirSync(path.join(vault, "PrivateVault"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Projects", "Demo"), { recursive: true });
  fs.writeFileSync(
    path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"),
    JSON.stringify({ delegate: { excludedDirs: ["PrivateVault"] } }),
    "utf8",
  );
  return { vault, indexDir };
}

test("serializeMemoryFile, parseMemoryFile, and reconcileMemoryFile preserve scope and audience while omitting private default", () => {
  const priv = serializeMemoryFile({
    id: "m-priv-1",
    kind: "lesson",
    text: "私有经验",
    date: "2026-12-08",
  });
  assert.equal(priv.includes("scope:"), false);
  const parsedPriv = parseMemoryFile(priv);
  assert.equal(parsedPriv.scope, "private");
  assert.deepEqual(parsedPriv.audience, []);

  const shared = serializeMemoryFile({
    id: "m-shared-1",
    kind: "lesson",
    text: "构建前先同步 swift",
    date: "2026-12-08",
    scope: "shared",
    audience: ["claude", "codex"],
  });
  assert.ok(shared.includes("scope: shared"));
  assert.ok(shared.includes("audience:\n  - \"claude\"\n  - \"codex\""));
  const parsedShared = parseMemoryFile(shared);
  assert.equal(parsedShared.scope, "shared");
  assert.deepEqual(parsedShared.audience, ["claude", "codex"]);

  const reconciled = reconcileMemoryFile(shared, { today: "2026-12-08" });
  const parsedRec = parseMemoryFile(reconciled || shared);
  assert.equal(parsedRec.scope, "shared");
  assert.deepEqual(parsedRec.audience, ["claude", "codex"]);
});

test("publishSharedMemory enforces scope, privacy over provenance, 3-tier portable links, idempotency, and diff revocation", () => {
  const { vault, indexDir } = makeVault();
  clearMemoryCache();
  clearVaultIndexCache();
  try {
    const memDir = path.join(vault, "Agent Deck", "记忆");
    fs.writeFileSync(
      path.join(vault, "PrivateVault", "SecretPlan.md"),
      "# SecretPlan\n- secret quote\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(vault, "SecretNote.md"),
      "---\nprivate: true\n---\n# SecretNote\nconfidential line\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(vault, "Projects", "Demo", "Spec.md"),
      "# Demo Spec\n- 使用 ESM 模块\n",
      "utf8",
    );
    fs.writeFileSync(
      path.join(vault, "Projects", "Demo", "Conventions.md"),
      [
        "# 仓内规范",
        "- 禁止修改构建产物，请参考 [[Projects/Demo/Spec]] 和 [[SecretNote]]。",
        "- DOING 🤖 **自动记录**：流水账 ^agy-log-1234567890",
        "  - 💬 第1轮：应被剥离",
      ].join("\n"),
      "utf8",
    );

    // 1) Shared & valid memory (references shared note + unshared note + private note + code span)
    fs.writeFileSync(
      path.join(memDir, "共享工程规则.md"),
      serializeMemoryFile({
        id: "m-shared-ok",
        kind: "lesson",
        text: "参考 [[Projects/Demo/Conventions]] 与 [[未发布概念]]，切勿引用 [[SecretNote]]，保留 `[[SecretNote]]` 代码块示例。",
        date: "2026-12-08",
        scope: "shared",
        audience: ["codex"],
        verified: true,
        sources: [
          "[[SecretNote#^s1]] \"confidential line\"",
          "[[PrivateVault/SecretPlan]] \"secret quote\"",
          "[[2026-12-07#^mem-abc]] \"正常日记引文\"",
        ],
        concepts: ["[[SecretNote]]", "[[Projects/Demo/Spec]]"],
      }),
      "utf8",
    );

    // 2) Private memory (default scope=private) -> must never publish
    fs.writeFileSync(
      path.join(memDir, "默认私有条目.md"),
      serializeMemoryFile({
        id: "m-priv-default",
        kind: "fact",
        text: "个人隐私偏好",
        date: "2026-12-08",
      }),
      "utf8",
    );

    // 3) Marked scope:shared but private:true / proposed / inactive / stale -> must skip
    fs.writeFileSync(
      path.join(memDir, "私密误标共享.md"),
      serializeMemoryFile({
        id: "m-priv-flag",
        kind: "fact",
        text: "绝密口令",
        date: "2026-12-08",
        scope: "shared",
        private: true,
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(memDir, "待审共享.md"),
      serializeMemoryFile({
        id: "m-proposed-shared",
        kind: "lesson",
        text: "待审规则",
        date: "2026-12-08",
        scope: "shared",
        status: "proposed",
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(memDir, "过期共享.md"),
      serializeMemoryFile({
        id: "m-stale-shared",
        kind: "fact",
        text: "已过期规则",
        date: "2025-01-01",
        staleAfter: "2025-02-01",
        scope: "shared",
      }),
      "utf8",
    );

    const preview = planSharedMemoryPublish(vault, {
      extraNotePaths: ["Projects/Demo/Conventions.md", "SecretNote.md", "PrivateVault/SecretPlan.md"],
      nowIso: "2026-12-08T10:00:00.000Z",
    });
    assert.equal(preview.added.length, 2);
    assert.equal(preview.skipped.length, 3);
    assert.equal(preview.skippedPrivate.length, 2);
    assert.equal(preview.redactedSources, 4);
    assert.ok(formatPublishPreview(preview).includes("+新增 2"));

    const first = publishSharedMemory(vault, {
      extraNotePaths: ["Projects/Demo/Conventions.md"],
      nowIso: "2026-12-08T10:00:00.000Z",
    });
    assert.equal(first.changed, true);

    const sharedDir = path.join(vault, "Agent Deck", "共享记忆");
    const publishedMem = fs.readFileSync(path.join(sharedDir, "共享工程规则.md"), "utf8");
    assert.ok(publishedMem.includes("[Conventions](./notes/Projects/Demo/Conventions.md)"));
    assert.ok(publishedMem.includes("未发布概念"));
    assert.ok(!publishedMem.includes("[[未发布概念]]"));
    assert.ok(publishedMem.includes(REDACTED_LINK_TEXT));
    assert.ok(publishedMem.includes("`[[SecretNote]]`"));
    assert.ok(!publishedMem.includes("confidential line"));
    assert.ok(!publishedMem.includes("secret quote"));
    assert.ok(!publishedMem.includes("SecretPlan"));
    assert.ok(publishedMem.includes(REDACTED_SOURCE_LABEL));
    assert.ok(publishedMem.includes("2026-12-07 (^mem-abc)"));
    assert.equal(fs.existsSync(path.join(sharedDir, "默认私有条目.md")), false);
    assert.equal(fs.existsSync(path.join(sharedDir, "私密误标共享.md")), false);
    assert.equal(fs.existsSync(path.join(sharedDir, "待审共享.md")), false);
    assert.equal(fs.existsSync(path.join(sharedDir, "过期共享.md")), false);

    const exportedNote = fs.readFileSync(path.join(sharedDir, "notes", "Projects", "Demo", "Conventions.md"), "utf8");
    assert.ok(!exportedNote.includes("流水账"));
    assert.ok(!exportedNote.includes("agy-log-1234567890"));
    assert.ok(exportedNote.includes(REDACTED_LINK_TEXT));
    assert.ok(exportedNote.includes("Spec"));

    const indexMd = fs.readFileSync(path.join(sharedDir, MEMORY_INDEX_FILE), "utf8");
    assert.ok(indexMd.includes("不是访问控制"));
    assert.ok(indexMd.includes("./共享工程规则.md"));

    // Verify Tier 3 redaction STILL triggers even when portable: false
    const nonPortableCheck = rewritePortableLinks("看 [[SecretNote]] 和 [[Projects/Demo/Spec]]", {
      isPrivateTarget: (t) => t === "SecretNote",
      portable: false,
    });
    assert.equal(nonPortableCheck, `看 ${REDACTED_LINK_TEXT} 和 [[Projects/Demo/Spec]]`);

    // 2nd run is strictly byte-level idempotent
    const second = publishSharedMemory(vault, {
      extraNotePaths: ["Projects/Demo/Conventions.md"],
      nowIso: "2026-12-08T11:00:00.000Z",
    });
    assert.equal(second.changed, false);
    assert.equal(second.written, 0);
    assert.equal(second.deleted, 0);
    assert.equal(fs.readFileSync(path.join(sharedDir, "共享工程规则.md"), "utf8"), publishedMem);

    // Revocation: flip scope back to private and re-publish -> deleted from sharedDir & _published.md
    fs.writeFileSync(
      path.join(memDir, "共享工程规则.md"),
      serializeMemoryFile({
        id: "m-shared-ok",
        kind: "lesson",
        text: "撤回为私有",
        date: "2026-12-08",
        scope: "private",
      }),
      "utf8",
    );
    const revoked = publishSharedMemory(vault, { nowIso: "2026-12-08T12:00:00.000Z" });
    assert.equal(revoked.removed.length, 2);
    assert.equal(fs.existsSync(path.join(sharedDir, "共享工程规则.md")), false);
    const manifest = parsePublishedManifest(fs.readFileSync(path.join(sharedDir, MEMORY_PUBLISHED_FILE), "utf8"));
    assert.equal(Object.keys(manifest.records).length, 0);

    // External directory export guardrails
    assert.throws(() => planSharedMemoryPublish(vault, { externalDir: memDir }));
    assert.throws(() => planSharedMemoryPublish(vault, { externalDir: vault }));
  } finally {
    clearMemoryCache();
    clearVaultIndexCache();
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("CLI/MCP --scope shared, server-pinned --scope shared, and DreamSharing snapshot switchover", async () => {
  const { vault, indexDir } = makeVault();
  const extDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-share-ext-"));
  clearMemoryCache();
  clearVaultIndexCache();
  try {
    const memDir = path.join(vault, "Agent Deck", "记忆");
    fs.writeFileSync(
      path.join(memDir, "公开架构准则.md"),
      serializeMemoryFile({
        id: "m-pub-arch",
        kind: "lesson",
        text: "纯 Node 内核不得引入 obsidian",
        date: "2026-12-08",
        scope: "shared",
        verified: true,
        alwaysInject: true,
        audience: ["codex"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(memDir, "私密日记条目.md"),
      serializeMemoryFile({
        id: "m-priv-only",
        kind: "fact",
        text: "仅个人可见的家庭安排",
        date: "2026-12-08",
        scope: "private",
        verified: true,
      }),
      "utf8",
    );

    const cliPub = runCli(["share-publish", "--audience", "codex", "--vault", vault]);
    assert.equal(cliPub.code, 0);
    assert.ok(cliPub.out.includes("+新增 1"));

    // Export to external standalone directory
    const cliExt = runCli(["share-publish", "--out", extDir, "--vault", vault]);
    assert.equal(cliExt.code, 0);
    assert.equal(fs.existsSync(path.join(extDir, "公开架构准则.md")), true);
    assert.equal(fs.existsSync(path.join(extDir, MEMORY_INDEX_FILE)), true);

    const sharedLoaded = loadMemories(vault, { scope: "shared" });
    assert.equal(sharedLoaded.entries.length, 1);
    assert.equal(sharedLoaded.entries[0].id, "m-pub-arch");

    const cliSearchShared = runCli(["search", "家庭安排", "--scope", "shared", "--vault", vault]);
    assert.equal(cliSearchShared.code, 0);
    assert.ok(cliSearchShared.out.includes("没有匹配"));

    const cliBadScope = runCli(["search", "内核", "--scope", "invalid", "--vault", vault]);
    assert.equal(cliBadScope.code, 2);

    // MCP per-call scope=shared
    const mcp = createMcpServer({ vault, indexDir });
    const searchAll = mcp.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "家庭安排" } },
    });
    assert.ok(searchAll.result.content[0].text.includes("仅个人可见的家庭安排"));

    const searchShared = mcp.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "家庭安排", scope: "shared" } },
    });
    assert.ok(searchShared.result.content[0].text.includes("没有匹配"));

    // MCP server pinned with --scope shared: caller CANNOT escalate via scope="all"
    const pinnedMcp = createMcpServer({ vault, indexDir, defaultScope: "shared" });
    const escalated = pinnedMcp.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "家庭安排", scope: "all" } },
    });
    assert.ok(escalated.result.content[0].text.includes("没有匹配"));

    const pinnedReadPriv = pinnedMcp.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: "m-priv-only", scope: "all" } },
    });
    assert.ok(!pinnedReadPriv.result.content[0].text.includes("家庭安排"));

    const pinnedRes = pinnedMcp.handleRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "resources/read",
      params: { uri: "memory://index" },
    });
    assert.ok(pinnedRes.result.contents[0].text.includes("纯 Node 内核不得引入 obsidian"));
    assert.ok(!pinnedRes.result.contents[0].text.includes("家庭安排"));

    // DreamSharing switches to shared directory once _published.md exists
    const snapTarget = path.join(extDir, "snapshot.md");
    const plugin = {
      vaultPath: vault,
      app: { vault: { configDir: ".obsidian" } },
      settings: {
        dream: {
          path: "Agent Deck/长期记忆.md",
          share: { enabled: true, path: snapTarget, intervalHours: 24, gitPush: false },
        },
      },
      saveSettings: async () => {},
      notice: () => {},
    };
    const sharing = new DreamSharing(plugin, async () => "- 事实：旧快照里的私有条目\n  - 状态：有效\n");
    await sharing.sync(false);
    const snapText = fs.readFileSync(snapTarget, "utf8");
    assert.ok(snapText.includes("纯 Node 内核不得引入 obsidian"));
    assert.ok(!snapText.includes("旧快照里的私有条目"));

    const fromDir = renderSharedSnapshotFromDir(path.join(vault, "Agent Deck", "共享记忆"));
    assert.ok(fromDir.includes("纯 Node 内核不得引入 obsidian"));
  } finally {
    clearMemoryCache();
    clearVaultIndexCache();
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});

test("buildMcpArgs / parseServerArgs support --scope shared, copyMcpConfig honors scope, and publishSharedMemories uses dream.share defaults", async () => {
  const { vault, indexDir } = makeVault();
  clearMemoryCache();
  clearVaultIndexCache();
  try {
    const legacyArgs = buildMcpArgs("/path/to/memory-mcp.mjs", vault, false, "");
    assert.deepEqual(legacyArgs, [path.resolve("/path/to/memory-mcp.mjs"), "--vault", path.resolve(vault)]);
    assert.equal(parseServerArgs(legacyArgs).scope, "");

    const sharedArgs = buildMcpArgs("/path/to/memory-mcp.mjs", vault, false, "", { scope: "shared" });
    assert.deepEqual(sharedArgs, [path.resolve("/path/to/memory-mcp.mjs"), "--vault", path.resolve(vault), "--scope", "shared"]);
    assert.equal(parseServerArgs(sharedArgs).scope, "shared");

    const memDir = path.join(vault, "Agent Deck", "记忆");
    fs.writeFileSync(
      path.join(memDir, "codex-only.md"),
      serializeMemoryFile({
        id: "m-aud-codex",
        kind: "lesson",
        text: "Codex 受众条目",
        date: "2026-12-08",
        scope: "shared",
        verified: true,
        audience: ["codex"],
      }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(memDir, "claude-only.md"),
      serializeMemoryFile({
        id: "m-aud-claude",
        kind: "lesson",
        text: "Claude 受众条目",
        date: "2026-12-08",
        scope: "shared",
        verified: true,
        audience: ["claude"],
      }),
      "utf8",
    );
    fs.writeFileSync(path.join(vault, "Projects", "Demo", "Norms.md"), "# Norms\n- Follow ESM\n", "utf8");

    const notices = [];
    const fakePlugin = {
      vaultPath: vault,
      app: { vault: { configDir: ".obsidian" } },
      settings: {
        dream: {
          share: {
            enabled: false,
            path: "",
            audience: "codex",
            extraNotes: "Projects/Demo/Norms.md",
            intervalHours: 24,
            gitPush: false,
          },
        },
      },
      notice: (msg) => notices.push(msg),
      resolveMcpPaths: () => ({
        mcpScript: path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts", "memory-mcp.mjs"),
        mqScript: path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts", "memory-query.mjs"),
      }),
      dreaming: {
        sharing: { sync: async () => {} },
      },
    };

    const jsonCfg = JSON.parse(await copyMcpConfig(fakePlugin, "json", { allowWrite: false, scope: "shared" }));
    assert.ok(jsonCfg.mcpServers["agent-deck-memory"].args.includes("--scope"));
    assert.ok(jsonCfg.mcpServers["agent-deck-memory"].args.includes("shared"));
    assert.equal(jsonCfg.mcpServers["agent-deck-memory"].args.includes("--allow-write"), false);

    const claudeCmd = await copyMcpConfig(fakePlugin, "claude", { allowWrite: false, scope: "shared" });
    assert.ok(claudeCmd.includes("--scope shared"));

    const cliCmd = await copyMcpConfig(fakePlugin, "cli", { scope: "shared" });
    assert.ok(cliCmd.includes("--scope shared"));

    const res = await publishSharedMemories(fakePlugin);
    assert.ok(res);
    assert.deepEqual(res.added.map((x) => x.id), ["m-aud-codex", "note:Projects/Demo/Norms.md"]);
    const sharedDir = path.join(vault, "Agent Deck", "共享记忆");
    assert.equal(fs.existsSync(path.join(sharedDir, "codex-only.md")), true);
    assert.equal(fs.existsSync(path.join(sharedDir, "claude-only.md")), false);
    assert.equal(fs.existsSync(path.join(sharedDir, "notes", "Projects", "Demo", "Norms.md")), true);
    assert.ok(notices.length >= 4);
  } finally {
    clearMemoryCache();
    clearVaultIndexCache();
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("filterProjectShareCandidates & summarizeProjectShareStats normalize projects and exclude unsafe/unverified items", () => {
  const entries = [
    { id: "m1", path: "Agent Deck/记忆/m1.md", project: "[[Demo]]", state: "有效", verified: true, scope: "" },
    { id: "m2", path: "Agent Deck/记忆/m2.md", project: "demo|Alias", state: "有效", verified: true, scope: "shared" },
    { id: "m3", path: "Agent Deck/记忆/m3.md", project: "Demo", state: "有效", verified: false, scope: "" },
    { id: "m4", path: "Agent Deck/记忆/m4.md", project: "Demo", state: "有效", verified: true, private: true, scope: "" },
    { id: "m5", path: "Agent Deck/记忆/m5.md", project: "Demo", state: "有效", verified: true, status: "proposed", scope: "" },
    { id: "m6", path: "Agent Deck/记忆/m6.md", project: "Demo", state: "已拒绝", verified: true, scope: "shared" },
    { id: "m7", path: "Agent Deck/记忆/m7.md", project: "Demo", state: "有效", verified: true, scopePending: true, scope: "" },
    { id: "m8", path: "Agent Deck/记忆/m8.md", project: "Demo", state: "有效", verified: true, validUntil: "2020-01-01", scope: "" },
    { id: "m9", path: "Agent Deck/记忆/m9.md", project: "", state: "有效", verified: true, scope: "" },
  ];

  const shareable = filterProjectShareCandidates(entries, "Demo", "shared", { nowMs: Date.parse("2026-12-08T00:00:00Z") });
  assert.deepEqual(shareable.map((e) => e.id), ["m1"]);

  // Revoke allows revoking previously-shared items even if they later became inactive.
  const revocable = filterProjectShareCandidates(entries, "[[Demo]]", "private", { nowMs: Date.parse("2026-12-08T00:00:00Z") });
  assert.deepEqual(revocable.map((e) => e.id), ["m2", "m6"]);

  const stats = summarizeProjectShareStats(entries, { nowMs: Date.parse("2026-12-08T00:00:00Z") });
  assert.deepEqual(stats, [{ project: "Demo", shareable: 1, shared: 2, total: 8 }]);
});

test("setProjectMemoryScope and setCurrentMemoryScope support batch project sharing, private double-check, and autoPublish", async () => {
  const { vault, indexDir } = makeVault();
  try {
    const memDir = path.join(vault, "Agent Deck", "记忆");
    const files = new Map();
    const writeMem = (name, opts) => {
      const rel = `Agent Deck/记忆/${name}`;
      const raw = serializeMemoryFile(opts);
      fs.writeFileSync(path.join(memDir, name), raw, "utf8");
      files.set(rel, { path: rel });
    };

    writeMem("p1.md", {
      id: "m-p1",
      kind: "lesson",
      text: "项目 Alpha 规范 1",
      date: "2026-12-08",
      state: "有效",
      verified: true,
      project: "Alpha",
    });
    writeMem("p2-stale-private.md", {
      id: "m-p2",
      kind: "lesson",
      text: "已变成私密的新文件内容",
      date: "2026-12-08",
      state: "有效",
      verified: true,
      private: true,
      project: "Alpha",
    });
    writeMem("p3-unverified.md", {
      id: "m-p3",
      kind: "lesson",
      text: "未核验条目",
      date: "2026-12-08",
      state: "有效",
      verified: false,
      project: "Alpha",
    });

    const loadEntriesFromDisk = () => {
      const out = [];
      for (const name of fs.readdirSync(memDir).sort()) {
        const rel = `Agent Deck/记忆/${name}`;
        const raw = fs.readFileSync(path.join(vault, rel), "utf8");
        const parsed = parseMemoryFile(raw);
        if (!parsed) continue;
        // Simulate stale cached private=false for p2-stale-private.md to test raw re-check.
        out.push({
          ...parsed,
          path: rel,
          private: name === "p2-stale-private.md" ? false : parsed.private,
        });
      }
      return out;
    };

    const notices = [];
    let activeFile = files.get("Agent Deck/记忆/p1.md");
    const fakePlugin = {
      vaultPath: vault,
      settings: { dream: { store: "files", dir: "Agent Deck/记忆", share: { autoPublish: true } } },
      app: {
        vault: {
          configDir: ".obsidian",
          adapter: { basePath: vault },
          getAbstractFileByPath: (p) => files.get(p) || null,
          read: async (f) => fs.readFileSync(path.join(vault, f.path), "utf8"),
        },
        workspace: {
          getActiveFile: () => activeFile,
        },
      },
      notice: (msg) => notices.push(msg),
      saveSettings: async () => {},
      manifest: { version: "1.21.0" },
      resolveMemoryMcpPaths: () => ({
        mcpScript: path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts", "memory-mcp.mjs"),
        mqScript: path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts", "memory-query.mjs"),
      }),
      dreaming: {
        storeMode: true,
        dir: "Agent Deck/记忆",
        loadEntries: async () => loadEntriesFromDisk(),
        updateEntry: async (rel, patch) => {
          const abs = path.join(vault, rel);
          const raw = fs.readFileSync(abs, "utf8");
          const cur = parseMemoryFile(raw);
          if (!cur) return false;
          const out = serializeMemoryFile({
            ...cur,
            scope: patch.scope !== undefined ? patch.scope : cur.scope,
          });
          if (out === raw) return false;
          fs.writeFileSync(abs, out, "utf8");
          return true;
        },
        syncOverview: async () => {},
        sharing: { sync: async () => {} },
      },
      refreshMemoryBoards: async () => {},
    };

    // 1. Batch share for Alpha with autoPublish=true publishes p1.md immediately and skips p2 (private) & p3 (unverified).
    const shareRes = await setProjectMemoryScope(fakePlugin, "Alpha", "shared");
    assert.equal(shareRes.updated, 1);
    assert.equal(shareRes.skippedPrivate, 1);
    assert.equal(shareRes.published, true);
    const sharedDir = path.join(vault, "Agent Deck", "共享记忆");
    assert.equal(fs.existsSync(path.join(sharedDir, "p1.md")), true);
    assert.equal(fs.existsSync(path.join(sharedDir, "p2-stale-private.md")), false);

    // 2. Auto-republish on single-item revoke removes p1.md by ID diff.
    activeFile = files.get("Agent Deck/记忆/p1.md");
    await setCurrentMemoryScope(fakePlugin, "private");
    assert.equal(fs.existsSync(path.join(sharedDir, "p1.md")), false);

    // 3. When autoPublish=false, setCurrentMemoryScope does NOT publish automatically and falls back cleanly in headless Node.
    fakePlugin.settings.dream.share.autoPublish = false;
    await setCurrentMemoryScope(fakePlugin, "shared");
    assert.equal(fs.existsSync(path.join(sharedDir, "p1.md")), false);
    assert.equal(parseMemoryFile(fs.readFileSync(path.join(memDir, "p1.md"), "utf8")).scope, "shared");
    assert.ok(notices.length >= 1);

    // 4. Batch revoke with autoPublish=true after prior publish cleans published file.
    fakePlugin.settings.dream.share.autoPublish = true;
    await publishSharedMemories(fakePlugin);
    assert.equal(fs.existsSync(path.join(sharedDir, "p1.md")), true);
    const revokeRes = await setProjectMemoryScope(fakePlugin, "Alpha", "private");
    assert.equal(revokeRes.updated, 1);
    assert.equal(revokeRes.published, true);
    assert.equal(fs.existsSync(path.join(sharedDir, "p1.md")), false);
  } finally {
    clearMemoryCache();
    clearVaultIndexCache();
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

function publishFixture(t) {
  const { vault, indexDir } = makeVault();
  t.after(() => { for (const dir of [vault, indexDir]) fs.rmSync(dir, { recursive: true, force: true }); });
  const mem = path.join(vault, "Agent Deck/记忆");
  const out = path.join(vault, "Agent Deck/共享记忆");
  const entry = (id, extra = {}) => serializeMemoryFile({ id, kind: "fact", text: "内容" + id, scope: "shared", ...extra });
  const write = (dir, id, extra) => fs.writeFileSync(path.join(dir, id + ".md"), entry(id, extra));
  write(mem, "m-abc");
  return { vault, mem, out, write, indexDir };
}

test("共享快照与 MCP 只读清单中的有效未改副本，清单丢失不能降级泄露", async t => {
  const { vault, out, write, indexDir } = publishFixture(t);
  publishSharedMemory(vault);
  write(out, "m-def", { scope: "private" });
  write(out, "m-aaa", { status: "proposed" });
  write(out, "m-bbb");
  const server = createMcpServer({ vault, defaultScope:"shared" });
  const index = () => server.handleRequest({jsonrpc:"2.0",id:1,method:"resources/read",params:{uri:"memory://index"}}).result.contents[0].text;
  for (const text of [index(), renderSharedSnapshotFromDir(out)]) {
    assert.match(text,/内容m-abc/);
    assert.doesNotMatch(text,/内容m-(def|aaa|bbb)/);
  }
  fs.unlinkSync(path.join(out, MEMORY_PUBLISHED_FILE));
  assert.doesNotMatch(index(),/内容m-/);
  const target = path.join(indexDir, "sync.md");
  const plugin = { vaultPath:vault, settings:{dream:{store:"files",path:"x.md",share:{path:target}}},saveSettings:async()=>{},notice(){} };
  await new DreamSharing(plugin,async()=>"不可共享").sync(false);
  assert(!fs.existsSync(target) || !fs.readFileSync(target,"utf8").includes("不可共享"));
});

test("发布排除目录中的记忆不可见，私密双链在描述和元数据也被移除", t => {
  const { vault, mem, out, write } = publishFixture(t);
  const link = "[[PrivateVault/Secret]]";
  write(mem, "m-abc", {description:link, project:link, tags:[link], sources:[link + " 私密引文"]});
  publishSharedMemory(vault);
  for (const file of fs.readdirSync(out)) assert.doesNotMatch(fs.readFileSync(path.join(out,file),"utf8"),/Secret|私密引文/);
  fs.writeFileSync(path.join(vault,".obsidian/plugins/agent-deck/data.json"),JSON.stringify({delegate:{excludedDirs:["Agent Deck/记忆"]}}));
  assert.equal(publishSharedMemory(vault).totalPublished,0);
  assert.equal(loadMemories(vault).entries.length,0);
});

test("共享更新、撤销和重新发布都不能覆盖手改副本或同名手写文件", t => {
  const { vault, mem, out, write } = publishFixture(t);
  publishSharedMemory(vault);
  const file = path.join(out,"m-abc.md");
  fs.appendFileSync(file,"手改");
  const text = fs.readFileSync(file,"utf8");
  assert.equal(loadMemories(vault,{scope:"shared"}).entries.length,0);
  for (const scope of ["private", "shared"]) {
    write(mem,"m-abc",{text:"新版",scope});
    const result = publishSharedMemory(vault);
    assert.equal(result.totalPublished,0);
    assert(result.conflicts.includes("m-abc.md"));
    assert.equal(fs.readFileSync(file,"utf8"),text);
    assert(!renderSharedSnapshotFromDir(out).includes("手改"));
  }
  write(mem,"m-fff");
  fs.writeFileSync(path.join(out,"m-fff.md"),"手写");
  assert.equal(publishSharedMemory(vault).totalPublished,0);
  assert.equal(fs.readFileSync(path.join(out,"m-fff.md"),"utf8"),"手写");
});

test("旧发布清单按原始摘要验证并升级，手改清单停止发布且不扩大读取范围", t => {
  const { vault, out } = publishFixture(t);
  publishSharedMemory(vault);
  const file = path.join(out, MEMORY_PUBLISHED_FILE);
  const { records } = parsePublishedManifest(fs.readFileSync(file, "utf8"));
  delete records["m-abc"].file_hash;
  fs.writeFileSync(file, renderPublishedManifest(records, { version: 1 }));
  assert.equal(loadMemories(vault, { scope: "shared" }).entries.length, 1);
  assert.deepEqual(publishSharedMemory(vault).conflicts, []);
  assert(parsePublishedManifest(fs.readFileSync(file, "utf8")).records["m-abc"].file_hash);
  fs.appendFileSync(file, "手写说明");
  assert.throws(() => publishSharedMemory(vault), /清单/);
  assert.throws(() => loadMemories(vault, { scope: "shared" }), /清单/);
  assert(fs.readFileSync(file, "utf8").endsWith("手写说明"));
});

test("首次更新碰到手改发布副本，保留原文并立刻从共享清单移除", t => {
  const { vault, mem, out, write } = publishFixture(t);
  publishSharedMemory(vault);
  const file = path.join(out, "m-abc.md");
  fs.appendFileSync(file, "本地补充");
  const original = fs.readFileSync(file, "utf8");
  write(mem, "m-abc", { text: "共享更新" });
  const result = publishSharedMemory(vault);
  assert(result.conflicts.includes("m-abc.md"));
  assert.equal(result.totalPublished, 0);
  assert.equal(fs.readFileSync(file, "utf8"), original);
  assert.equal(loadMemories(vault, { scope: "shared" }).entries.length, 0);
});

test("同一 MCP 实例在等长、等时间的私密切换后不得复用旧记忆", t => {
  const { vault, mem, indexDir } = publishFixture(t);
  const file = path.join(mem, "m-abc.md");
  const server = createMcpServer({ vault, indexDir });
  const index = () => server.handleRequest({ jsonrpc: "2.0", id: 1, method: "resources/read",
    params: { uri: "memory://index" } }).result.contents[0].text;
  const call = (name, args = {}) => server.handleRequest({ jsonrpc: "2.0", id: 2, method: "tools/call",
    params: { name, arguments: args } }).result.content[0].text;
  const profile = () => call("context_brief");
  const read = () => call("memory_inspect", { ref: "m-abc" });
  const search = () => call("memory_search", { query: "标记" });
  const raw = serializeMemoryFile({ id: "m-abc", kind: "preference", text: "标记甲", verified: true, alwaysInject: true, private: true });
  const replace = text => {
    fs.writeFileSync(file, text);
    fs.utimesSync(file, 1700000000, 1700000000);
    return fs.statSync(file).size;
  };
  const visible = raw.replace("private: true", "private: false");
  const size = replace(visible);
  for (const access of [index, read, search, profile]) assert.match(access(), /标记甲/);
  assert.equal(replace(raw.replace("private: true", "private: true ")), size);
  for (const access of [index, read, search, profile]) assert.doesNotMatch(access(), /标记甲/);
  assert.equal(loadMemories(vault).entries.length, 0);
  assert.equal(replace(visible.replaceAll("标记甲", "标记乙")), size);
  for (const access of [index, read, search, profile]) assert.match(access(), /标记乙/);
  fs.unlinkSync(file);
  assert.doesNotMatch(index(), /标记乙/);
});

test("publishSharedMemory 拒绝通过符号链接子目录写出 Vault", t => {
  const { vault, mem } = publishFixture(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), "ad-shared-escape-"));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.writeFileSync(
    path.join(mem, "m-sym.md"),
    serializeMemoryFile({ id: "m-sym", kind: "lesson", text: "不应写出到外部", scope: "shared", verified: true, project: "Demo" }),
    "utf8",
  );

  // 1. Symlinked shared target dir pointing outside Vault
  const symOut = path.join(vault, "Agent Deck", "共享记忆-sym");
  fs.symlinkSync(outside, symOut, process.platform === "win32" ? "junction" : "dir");
  assert.throws(
    () => publishSharedMemory(vault, { targetDir: symOut }),
    /越界|符号链接/,
  );

  // 2. Symlinked intermediate parent directory with non-existent child inside it
  assert.throws(
    () => publishSharedMemory(vault, { targetDir: path.join(symOut, "nested", "child") }),
    /越界|符号链接/,
  );

  // 3. Symlinked leaf file inside target dir is quarantined as conflict and never written outside
  const realTarget = path.join(vault, "Agent Deck", "共享记忆-real");
  fs.mkdirSync(realTarget, { recursive: true });
  fs.symlinkSync(path.join(outside, "escape.md"), path.join(realTarget, "m-sym.md"));
  const res = publishSharedMemory(vault, { targetDir: realTarget });
  assert.ok(res.conflicts.includes("m-sym.md"), "symlinked leaf file must be treated as conflict");
  assert.deepEqual(fs.readdirSync(outside), []);
});
