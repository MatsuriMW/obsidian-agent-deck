import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import {
  LIST_RE,
  fencedLines,
  frontmatterEnd,
  parseFrontmatterBlock,
  extractWikilinkRefs,
} from "../src/core/outline.js";
import {
  splitTask,
  kwLine,
  taskItems,
  diffLines,
} from "../src/journal/core.js";
import {
  resultInto,
  syncSessionEntry,
} from "../src/journal/entry.js";
import {
  clocksLast,
  bindInto,
  nestTask,
  mergeTasks,
} from "../src/journal/tree.js";
import {
  QUESTION_RE,
  ensureQuestionId,
  fillAnswer,
  appendQuestionText,
  lastQuestionLine,
} from "../src/notes/thread-replies.js";
import { JournalSync } from "../src/journal/sync.js";
import { commitNoteIfUnchanged, ensureVaultFolder, updateNote } from "../src/notes/updates.js";
import { conclusionKind, summarizeAutoTitle } from "../src/journal/text.js";
import {
  isScratchCwd,
  projectName,
  normalizeProjectRoot,
  disambiguateProjectLabels,
} from "../src/host/session-paths.js";
import {
  guardWinReservedFilename,
  isWinReservedFilename,
  uniqResolved,
  stripBom,
  detectEol,
  normalizeEol,
  splitLines,
  restoreEol,
  transformPreservingEol,
  unquoteWinPath,
  splitEnvPath,
  normalizeFsPath,
  toWinNativePath,
  stripControlChars,
  sanitizeWinPathSegment,
} from "../src/infra/platform.js";
import { openLocalPath, pickNativeFolder } from "../src/host/host-bridge.js";
import { deskRoots } from "../src/tracking/aux-session-meta.js";
import { claudeDriver } from "../src/drivers/claude.js";
import { antigravityDriver } from "../src/drivers/antigravity.js";
import { parseStandardJsonlConversation, makeJsonlParser } from "../src/drivers/jsonl-helpers.js";
import { AgentUsage } from "../src/tracking/readers.js";
import { resolveSshBinary, winSafeRelParts } from "../src/remote-ssh/sync.js";
import { detectInstalledHarnesses } from "../src/delegation/harness-detect.js";
import { findHermesCliBinary } from "../src/delegation/agent-binaries.js";
import { resolveSecret, saveExternalSecret } from "../src/security.js";
import { archiveConversation } from "../src/delegation/conversation.js";
import { saveBackgroundAnswer } from "../src/delegation/background-output.js";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { deriveShortMemoryTitle, expandExtendsMemories } from "../src/memory/graph.js";
import { memoryFileName, orderForReview } from "../src/memory/store.js";
import { parseMarkdownToMemories } from "../src/memory/import-parser.js";
import { isPathExcluded, isPrivateFrontmatter } from "../src/core/memory-query-core.js";
import { parseProjectRuleMarkdown, applyStructuredRuleEdits } from "../src/projects/rules.js";
import { hasUnsafeWinVaultPath, parseProjectTaskSource, resolveProjectLogFolder } from "../src/projects/task-model.js";
import { detectJournalProviders } from "../src/llm.js";
import { discoverDshProjects } from "../src/drivers/dsh.js";
import { resolveSidebarProjectDetail } from "../src/projects/session-groups.js";
import { payloadName } from "../src/delegation/payload.js";
import { planSlug } from "../src/memory/planner.js";
import { defaultProjectGlossaryPath } from "../src/context-core/project-glossary.js";
import { clearVaultIndexCache, loadVaultIndex } from "../src/context-core/vault-index.js";
import { findMemory } from "../src/context-core/memory-ops.js";
import { resetSqliteBinaryCache, resolveSqliteBinary } from "../src/infra/sqlite.js";
import { acpSpawnArgs } from "../src/delegation/acp-runner.js";
import { normalizeHookFsPath, readHooksJson } from "../src/adapters/hook-session-core.js";
import { buildChatCutConversation } from "../src/adapters/chatcut-sessions.js";
import { buildDoubaoWorkConversation } from "../src/adapters/doubaowork-sessions.js";
import { buildGeminiCliConversation } from "../src/adapters/gemini-cli-sessions.js";
import { buildKimiCodeConversation } from "../src/adapters/kimicode-sessions.js";
import { parseSshConfigHosts } from "../src/remote-ssh/config.js";
import { POWERSHELL_SCRIPT, dispatchTeleagentTask, resolveShell } from "../src/delegation/teleagent-dispatch.js";

test("CRLF round-trips preserve Windows line endings and parse accurately", () => {
  assert.equal(LIST_RE.test("- TODO check CRLF\r"), true);

  const fenced = fencedLines(["```js\r", "- TODO ignored\r", "```\r", "- TODO real\r"]);
  assert.equal(fenced.has(1), true);
  assert.equal(fenced.has(3), false);

  const fm = parseFrontmatterBlock(["---\r", "tags:\r", "  - work\r", "---\r", "body\r"]);
  assert.deepEqual(fm.meta.tags, ["work"]);

  const links = extractWikilinkRefs(["See [[Projects/App|App]] and [[Second]].\r"]);
  assert.deepEqual(links.map((l) => l.target), ["Projects/App", "Second"]);

  assert.equal(splitTask("- DOING **09:00** 任务 ^ad-abc123\r")?.blockId, "ad-abc123");
  assert.equal(kwLine("- TODO 写文档\r")?.body, "写文档");

  const items = taskItems("- TODO 第一项\r\n- DONE 第二项\r\n");
  assert.equal(items.length, 2);
  assert.equal(items[0].body, "第一项");

  const resText = resultInto("- DOING 任务 ^ad-1\r\n  - 🔗 [Claude](obsidian://agent-deck?do=open&agent=claude&sid=s1)\r\n", "s1", "完成了");
  assert.ok(resText.includes("\r\n"));
  assert.ok(!resText.replace(/\r\n/g, "").includes("\n"));

  const synced = syncSessionEntry("- DOING 任务 ^ad-1\r\n  - 🔗 [Claude](obsidian://agent-deck?do=open&agent=claude&sid=s1)\r\n", {
    sid: "s1",
    agent: "claude",
    said: "全部完成",
    rounds: [{ n: 1, said: "全部完成" }],
  });
  assert.ok(synced.text.includes("\r\n"));
  assert.ok(!synced.text.replace(/\r\n/g, "").includes("\n"));

  assert.ok(diffLines("a\r\nb\r\n", "a\r\nc\r\n") !== null);
  assert.equal(diffLines("a\r\nb\r\n", "a\nb\n"), null);

  const clocked = clocksLast("- DOING 任务\r\n  - ⏱ 09:00–09:05 · 共 5 分钟\r\n  - 💬 总结\r\n");
  assert.ok(clocked.includes("\r\n"));
  assert.ok(clocked.indexOf("💬") < clocked.indexOf("⏱"));

  const bound = bindInto("- TODO 任务\r\n", 0, { sid: "sid-bind", agent: "claude", title: "测试", state: "run" });
  assert.ok(bound.text.includes("\r\n"));

  const nested = nestTask("- TODO 子任务\r\n- DOING 母任务\r\n", 0, 1);
  assert.ok(nested.text.includes("\r\n"));

  const merged = mergeTasks("- TODO 🤖 A\r\n- DOING B\r\n", 0, 1);
  assert.ok(merged.text.includes("\r\n"));

  assert.ok(QUESTION_RE.test("- ❓ 第1轮：继续吗？ ^ad-q-123\r"));
  const qWithId = ensureQuestionId("- DOING 任务\r\n  - ❓ 第1轮：选哪个？\r\n", { questionText: "选哪个？", seed: "s" });
  assert.ok(qWithId.includes("\r\n"));
  const answered = fillAnswer(qWithId, { questionText: "选哪个？", answer: "用方案A" });
  assert.ok(answered.includes("\r\n"));
  const appendedQ = appendQuestionText("- DOING 任务 ^ad-1\r\n", { blockId: "ad-1", question: "是否发布？" });
  assert.ok(appendedQ.includes("\r\n"));
  assert.equal(lastQuestionLine("先看说明。\r\n是否继续？\r\n"), "是否继续？");

  const fakeSync = new JournalSync({
    settings: {},
    usage: { meta: new Map(), subs: new Map(), sideChats: new Map(), isSubagentSession: () => false },
  });
  assert.equal(fakeSync.results("- TODO 任务\r\n"), "- TODO 任务\r\n");
});

test("note-updates handles CRLF notes and Windows backslash folder paths", async () => {
  const createdFolders = [];
  const written = [];
  let diskContent = "- TODO 初始\r\n";
  const fakeVault = {
    getAbstractFileByPath: (p) => (createdFolders.includes(p) ? { path: p } : null),
    createFolder: async (p) => { createdFolders.push(p); },
  };
  await ensureVaultFolder({ vault: fakeVault }, "Agent Deck\\派发");
  assert.deepEqual(createdFolders, ["Agent Deck", "Agent Deck/派发"]);

  const fakePlugin = {
    app: { workspace: { getLeavesOfType: () => [] } },
    readNote: async () => diskContent,
    writeNote: async (_p, next) => {
      diskContent = next;
      written.push(next);
    },
  };
  const ok = await commitNoteIfUnchanged(fakePlugin, "2026-12-07.md", "- TODO 初始\n", "- DONE 初始\n");
  assert.equal(ok, true);
  assert.equal(diskContent, "- DONE 初始\r\n");

  await updateNote(fakePlugin, "2026-12-07.md", (txt) => txt.replace("初始", "更新"));
  assert.equal(diskContent, "- DONE 更新\r\n");
  assert.equal(written.length, 2);
});

test("Windows path normalization, casing, and reserved filename guards", () => {
  assert.equal(projectName("file:///c%3A/Users/alice/Projects/MyApp"), "MyApp");
  assert.equal(normalizeProjectRoot("/c:/Users/alice/Projects/MyApp/"), "C:/Users/alice/Projects/MyApp");
  assert.equal(normalizeProjectRoot("D:\\WORK\\WorkBuddy\\2026-12-07\\tmp"), "");
  assert.equal(isScratchCwd("file:///C:/Users/alice/Projects"), false);

  const labels = disambiguateProjectLabels([
    { key: "k1", baseName: "app", root: "C:\\Work\\app" },
    { key: "k2", baseName: "app", root: "D:\\work\\app" },
  ]);
  assert.equal(labels.get("k1"), "app (C:/Work)");
  assert.equal(labels.get("k2"), "app (D:/work)");

  assert.equal(guardWinReservedFilename("CON"), "CON_");
  assert.deepEqual(uniqResolved(["./src", "./src"]), [path.resolve("./src")]);

  assert.equal(deriveShortMemoryTitle("CON"), "CON_");
  assert.equal(deriveShortMemoryTitle("hello\u0007world"), "hello world");

  const extHits = expandExtendsMemories([
    { id: "m-1", path: "Agent Deck\\Memories\\母记忆.md", state: "有效", extends: [] },
    { id: "m-2", path: "Agent Deck\\Memories\\子记忆.md", state: "有效", extends: ["母记忆"] },
  ], new Map(), { seedEntryIds: ["m-1"] });
  assert.equal(extHits.get("m-2")?.via, "补充细则:母记忆");

  assert.equal(
    memoryFileName({ date: "2026-12-07", shortTitle: "NoteA", taken: new Set(["notea"]) }),
    "NoteA-2",
  );
  assert.equal(
    orderForReview([{ path: "Agent Deck\\Memories\\a.md" }, { path: "Agent Deck\\Memories\\b.md" }], {
      path: "Agent Deck/Memories/b.md",
      dir: "Agent Deck\\Memories",
    })[0].path,
    "Agent Deck\\Memories\\b.md",
  );
  const imported = parseMarkdownToMemories([{ path: "Folder\\Sub\\Note.md", content: "- **事实**：Windows 导入路径统一保留双链引用关系。" }]);
  assert.equal(imported[0].sources[0].startsWith("[[Folder/Sub/Note]]"), true);

  assert.equal(isPathExcluded("Private\\Secret\\Note.md", ["private/secret"], { caseInsensitive: true }), true);
  assert.equal(payloadName({ date: "2026-12-07", time: "100000", name: "CON\u0001" }).includes("CON"), true);
  assert.equal(planSlug("PRN"), "PRN_");
  assert.equal(defaultProjectGlossaryPath("AUX"), "Projects/AUX_/术语表.md");
  assert.equal(defaultProjectGlossaryPath("bad\u0007name"), "Projects/badname/术语表.md");
  assert.equal(defaultProjectGlossaryPath("bad:name"), "");

  assert.equal(summarizeAutoTitle("C:\\Users\\dev\\my-repo"), "整理 my-repo");
  assert.equal(summarizeAutoTitle("继续检查一下 C:\\Users\\dev\\my-repo 仓库"), "检查仓库");
  assert.equal(
    summarizeAutoTitle("@C:\\Users\\Thinkpad\\Desktop\\tencent-docs-cursor.md 按 tencent-docs-cursor 查询"),
    "按 tencent-docs-cursor",
  );
  assert.equal(
    summarizeAutoTitle("@C:\\Users\\Thinkpad\\Desktop\\tencent-docs-cursor.md 按 tencent-docs-cursor 查询", 40),
    "按 tencent-docs-cursor 查询",
  );
  assert.equal(conclusionKind("查看日志", "已修改 C:\\proj\\src\\index.js 完毕"), "code");

  const memFound = findMemory([{ id: "m-abc123", name: "MyMemory", path: "/vault/Agent Deck/Memories/MyMemory.md", state: "有效" }], "/vault/Agent Deck/Memories", "MyMemory");
  assert.equal(memFound?.id, "m-abc123");
});

test("vault-index strips uppercase .MD extension on entry names", () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-win-vi-"));
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-win-vi-idx-"));
  try {
    fs.writeFileSync(path.join(vault, "UpperExt.MD"), "# Hello\n\nContent.\n");
    const idx = loadVaultIndex(vault, { indexDir });
    assert.ok(idx.byPath.has("UpperExt.MD"));
    assert.equal(idx.byPath.get("UpperExt.MD").name, "UpperExt");
    clearVaultIndexCache(vault, { indexDir });
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("sqlite, acp-runner, adapters, SSH Include, and TeleAgent handle Windows edge cases", async () => {
  const dirCmd = fs.mkdtempSync(path.join(os.tmpdir(), "ad-sql-cmd-"));
  const dirExe = fs.mkdtempSync(path.join(os.tmpdir(), "ad-sql-exe-"));
  try {
    const cmdBin = path.join(dirCmd, "sqlite3.cmd");
    const exeBin = path.join(dirExe, "sqlite3.exe");
    fs.writeFileSync(cmdBin, "@echo off\n");
    fs.writeFileSync(exeBin, "MZ");
    resetSqliteBinaryCache();
    const resolved = resolveSqliteBinary({
      platform: "win32",
      env: { PATH: `${dirCmd};${dirExe}` },
      homeDir: dirCmd,
    });
    assert.equal(resolved, exeBin);
    resetSqliteBinaryCache();
  } finally {
    fs.rmSync(dirCmd, { recursive: true, force: true });
    fs.rmSync(dirExe, { recursive: true, force: true });
  }

  assert.deepEqual(acpSpawnArgs("hermes", "C:\\Tools\\HERMES.EXE"), ["acp"]);
  assert.deepEqual(acpSpawnArgs("custom", "C:\\Tools\\MY-ACP.EXE", "", { acpArgs: ["acp"] }), []);

  assert.equal(normalizeHookFsPath("file:///c%3A/Users/me/proj%201"), "c:/Users/me/proj 1");
  assert.equal(normalizeHookFsPath("/D:/Repo"), "D:/Repo");
  assert.equal(normalizeHookFsPath("\\\\?\\UNC\\srv\\share\\dir"), "\\\\srv\\share\\dir");

  const hookTmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hook-bom-"));
  try {
    const hookFile = path.join(hookTmp, "hooks.json");
    fs.writeFileSync(hookFile, "\uFEFF{\"version\":1,\"hooks\":{}}", "utf8");
    assert.equal(readHooksJson(hookFile).version, 1);
  } finally {
    fs.rmSync(hookTmp, { recursive: true, force: true });
  }

  const hashDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hash-dir-"));
  try {
    const projDir = path.join(hashDir, "C#Projects", "sess");
    fs.mkdirSync(projDir, { recursive: true });
    fs.writeFileSync(path.join(projDir, "0000000001.json"), JSON.stringify({
      requestId: "req-1",
      createdAt: 1796416793000,
      prompt: { text: "hello chatcut" },
      reply: { status: "completed", blocks: [{ type: "text", text: "done" }] },
    }));
    assert.equal(buildChatCutConversation(`${projDir}#chat1`).length, 2);

    const gemFile = path.join(projDir, "gem.JSONL");
    fs.writeFileSync(gemFile, JSON.stringify({ id: "m1", type: "user", timestamp: "2026-12-07T00:00:00Z", content: "gem hi" }) + "\n");
    assert.equal(buildGeminiCliConversation(`${gemFile}#g1`).length, 1);

    const dbDir = path.join(projDir, "db");
    fs.mkdirSync(dbDir, { recursive: true });
    assert.deepEqual(buildDoubaoWorkConversation(`${dbDir}#sid1`), []);

    const wireFile = path.join(projDir, "wire.jsonl");
    fs.writeFileSync(wireFile, JSON.stringify({ timestamp: 1700000000, message: { type: "TurnBegin", payload: { user_input: "kimi hi" } } }) + "\n");
    assert.equal(buildKimiCodeConversation(`${wireFile}#k1`).length, 1);
  } finally {
    fs.rmSync(hashDir, { recursive: true, force: true });
  }

  const sshTmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ssh-inc-"));
  try {
    const confDir = path.join(sshTmp, "conf dir");
    fs.mkdirSync(confDir, { recursive: true });
    fs.writeFileSync(path.join(confDir, "work.conf"), "\uFEFFHost prod-box\r\n  HostName 10.0.0.1\r\n");
    const mainCfg = path.join(sshTmp, "config");
    fs.writeFileSync(mainCfg, "\uFEFFInclude \"conf dir/*.conf\"\r\n");
    assert.deepEqual(parseSshConfigHosts(mainCfg, { homeDir: sshTmp }), ["prod-box"]);
  } finally {
    fs.rmSync(sshTmp, { recursive: true, force: true });
  }

  assert.ok(POWERSHELL_SCRIPT.includes("OutputEncoding"));
  let writtenScript = "";
  const mockSpawn = () => {
    const handlers = {};
    const mkStream = () => ({ on: () => {} });
    setTimeout(() => {
      handlers.close?.(0);
    }, 5);
    return {
      stdout: mkStream(),
      stderr: mkStream(),
      on: (ev, fn) => { handlers[ev] = fn; },
      kill: () => {},
    };
  };
  const taTmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ta-bom-"));
  try {
    await dispatchTeleagentTask({ project: "proj", text: "task", stepTimeoutMs: 200 }, {
      platform: "win32",
      exe: "powershell.exe",
      verify: false,
      spawn: mockSpawn,
      fs: {
        mkdtempSync: () => taTmp,
        writeFileSync: (p, data) => { writtenScript = data; fs.writeFileSync(p, data, "utf8"); },
        rmSync: (p, opts) => fs.rmSync(p, opts),
      },
    });
    assert.equal(writtenScript.startsWith("\uFEFF"), true);
  } finally {
    fs.rmSync(taTmp, { recursive: true, force: true });
  }
});

test("consolidated platform.js Windows/EOL/BOM primitives behave consistently", () => {
  assert.equal(stripBom("\uFEFF{\"a\":1}"), "{\"a\":1}");
  assert.equal(detectEol("a\r\nb\r\n"), "\r\n");
  assert.equal(detectEol("a\nb\n"), "\n");
  assert.equal(normalizeEol("a\r\nb\nc"), "a\nb\nc");
  assert.deepEqual(splitLines("a\r\nb\nc"), ["a", "b", "c"]);
  assert.equal(restoreEol("a\nb\r\nc", "\r\n"), "a\r\nb\r\nc");
  assert.equal(transformPreservingEol("a\r\nb\r\n", (s) => s.replace("b", "c")), "a\r\nc\r\n");
  assert.equal(transformPreservingEol("a\r\nb\r\n", (s) => s), "a\r\nb\r\n");

  assert.equal(unquoteWinPath(' "C:\\Program Files\\Git\\bin" ', "win32"), "C:\\Program Files\\Git\\bin");
  assert.equal(unquoteWinPath('"/usr/bin"', "darwin"), '"/usr/bin"');
  assert.deepEqual(splitEnvPath('"C:\\Tools"; ;"D:\\Bin"', "win32"), ["C:\\Tools", "D:\\Bin"]);

  assert.equal(normalizeFsPath("file:///C%3A/Users/me/proj"), "C:/Users/me/proj");
  assert.equal(normalizeFsPath("\\\\?\\UNC\\srv\\share\\dir", { uncStyle: "native" }), "\\\\srv\\share\\dir");
  assert.equal(normalizeFsPath("//?/UNC/srv/share/dir", { uncStyle: "posix" }), "//srv/share/dir");
  assert.equal(toWinNativePath("\\\\?\\C:\\Users/dev/app", "win32"), "C:\\Users\\dev\\app");
  assert.equal(toWinNativePath("https://example.com/a/b", "win32"), "https://example.com/a/b");

  assert.equal(stripControlChars("ab\u0007c\nd", " "), "ab c d");
  assert.equal(sanitizeWinPathSegment("CON"), "CON_");
  assert.equal(sanitizeWinPathSegment("a:b*?.txt..."), "a_b__.txt");

  const dedupedWin = uniqResolved([path.join("Src", "Sub"), path.join("src", "sub")], "win32");
  assert.equal(dedupedWin.length, 1);
});

test("Windows platform hooks work cross-platform (host-bridge, MSIX, SSH, TeleAgent, harnesses, hermes)", async () => {
  const opened = [];
  let pickedOpts = null;
  const fakeApp = {
    hostBridge: {
      openPath: (p) => { opened.push(p); },
      pickFolder: async (opts) => { pickedOpts = opts; return "D:\\Out"; },
    },
  };
  assert.equal(openLocalPath("\\\\?\\C:\\Work/proj", { app: fakeApp, platform: "win32" }), true);
  assert.deepEqual(opened, ["C:\\Work\\proj"]);
  assert.equal(await pickNativeFolder("\\\\?\\UNC\\nas\\share\\work", { app: fakeApp, platform: "win32" }), "D:\\Out");
  assert.equal(pickedOpts?.defaultPath, "\\\\nas\\share\\work");

  const fakeWinHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-win-hooks-"));
  try {
    const localAppData = path.join(fakeWinHome, "AppData", "Local");
    const appData = path.join(fakeWinHome, "AppData", "Roaming");
    const msixSessions = path.join(localAppData, "Packages", "Claude_pzs8sxrjxfjjc", "LocalCache", "Roaming", "Claude", "claude-code-sessions");
    fs.mkdirSync(msixSessions, { recursive: true });
    const winEnv = { LOCALAPPDATA: localAppData, APPDATA: appData };

    const roots = deskRoots({ homeDir: fakeWinHome, platform: "win32", env: winEnv });
    assert.ok(roots.includes(msixSessions));
    const claudeSpec = claudeDriver.detection.spec({ homeDir: fakeWinHome, platform: "win32", env: winEnv });
    assert.ok(claudeSpec.dataPaths.includes(msixSessions));

    const quotedDir = path.join(fakeWinHome, "OpenSSH Bin");
    const sshExe = path.join(quotedDir, "ssh.exe");
    fs.mkdirSync(quotedDir, { recursive: true });
    fs.writeFileSync(sshExe, "MZ");
    assert.equal(resolveSshBinary({ platform: "win32", env: { Path: `"${quotedDir}"` } }), sshExe);
    assert.deepEqual(winSafeRelParts("CON/bad:name.txt", "win32"), ["CON_", "bad_name.txt"]);

    const sshDir = path.join(fakeWinHome, "ssh-case");
    fs.mkdirSync(path.join(sshDir, "conf.d"), { recursive: true });
    fs.writeFileSync(path.join(sshDir, "conf.d", "work.CONF"), "Host CaseHost\r\n");
    const cfgFile = path.join(sshDir, "config");
    fs.writeFileSync(cfgFile, 'Include "conf.d/*.conf"\r\n');
    assert.deepEqual(parseSshConfigHosts(cfgFile, { homeDir: fakeWinHome, platform: "win32" }), ["CaseHost"]);

    assert.equal(resolveShell({
      platform: "win32",
      homeDir: fakeWinHome,
      env: { PATH: "", LOCALAPPDATA: localAppData, APPDATA: appData, ProgramFiles: path.join(fakeWinHome, "PF") },
      existsSync: () => false,
    }), "powershell.exe");

    const cliDir = path.join(fakeWinHome, "CLI Tools");
    fs.mkdirSync(cliDir, { recursive: true });
    fs.writeFileSync(path.join(cliDir, process.platform === "win32" ? "CODEX.EXE" : "codex.exe"), "MZ");
    const har = detectInstalledHarnesses({
      homeDir: fakeWinHome,
      platform: "win32",
      env: { Path: `"${cliDir}"`, LOCALAPPDATA: localAppData, APPDATA: appData },
      appDirs: [],
    });
    assert.equal(har.detected.codex, true);

    const hermesDir = path.join(fakeWinHome, "HermesWin");
    fs.mkdirSync(hermesDir, { recursive: true });
    const hermesAcpExe = path.join(hermesDir, "hermes-acp.exe");
    const hermesCliExe = path.join(hermesDir, "hermes.exe");
    fs.writeFileSync(hermesAcpExe, "MZ");
    fs.writeFileSync(hermesCliExe, "MZ");
    assert.equal(findHermesCliBinary(hermesAcpExe, { platform: "win32" }), hermesCliExe);
  } finally {
    fs.rmSync(fakeWinHome, { recursive: true, force: true });
  }
});

test("readers, adapters, security, conversation, background-output, and memory-commands handle BOM and CRLF", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-bom-crlf-"));
  try {
    const jsonlPath = path.join(dir, "session.JSONL");
    const line1 = JSON.stringify({
      type: "user",
      sessionId: "sid-bom-1",
      timestamp: "2026-12-07T01:00:00.000Z",
      message: { content: "你好 Windows" },
    });
    const line2 = JSON.stringify({
      type: "assistant",
      sessionId: "sid-bom-1",
      timestamp: "2026-12-07T01:00:05.000Z",
      message: { content: [{ type: "text", text: "收到 BOM+CRLF" }] },
    });
    fs.writeFileSync(jsonlPath, `\uFEFF${line1}\r\n${line2}\r\n`, "utf8");

    const usage = new AgentUsage({ settings: { primaryAgents: ["claude"] } });
    const walked = await usage.walk(jsonlPath, 2, "claude");
    assert.deepEqual(walked, [jsonlPath]);

    const touched = new Set();
    await usage.readJsonl(jsonlPath, "claude", fs.statSync(jsonlPath), touched);
    assert.equal(usage.meta.get("sid-bom-1")?.lastText, "收到 BOM+CRLF");

    const parsedStd = parseStandardJsonlConversation("claude", `\uFEFF${line1}\r\n${line2}\r\n`, { sid: "sid-bom-1" });
    assert.equal(parsedStd.length, 2);

    const agyLine1 = JSON.stringify({ type: "USER_INPUT", content: "hi agy", created_at: "2026-12-07T02:00:00Z" });
    const agyLine2 = JSON.stringify({ type: "PLANNER_RESPONSE", content: "ok agy", created_at: "2026-12-07T02:00:05Z" });
    assert.equal(antigravityDriver.conversation.fromSource(`\uFEFF${agyLine1}\r\n${agyLine2}\r\n`).length, 2);
    assert.equal(antigravityDriver.conversation.fromSource(`\uFEFF${agyLine1}\r\n${agyLine2}\r\n`).length, 2);
    const parsedLines = [];
    const mkParser = makeJsonlParser("claude", (_ctx, line) => parsedLines.push(JSON.parse(line)));
    assert.deepEqual(mkParser(`\uFEFF{"k":1}\r\n{"k":2}\r\n`), { entries: [], usages: [] });
    assert.deepEqual(parsedLines, [{ k: 1 }, { k: 2 }]);

    const secretsFile = path.join(dir, "secrets.json");
    fs.writeFileSync(secretsFile, "\uFEFF{\"API_KEY\":\"secret-123\"}\r\n", "utf8");
    assert.equal(resolveSecret("secret:API_KEY", { env: {}, secretsFile }), "secret-123");
    saveExternalSecret("OTHER_KEY", "val-456", { secretsFile });
    assert.equal(resolveSecret("secret:OTHER_KEY", { env: {}, secretsFile }), "val-456");

    const vaultFiles = new Map();
    const mkFile = (p) => ({ path: p, basename: path.basename(p, ".md") });
    const fakePlugin = {
      vaultPath: dir,
      settings: { dream: {} },
      manifest: { _sourceDir: dir },
      jobs: {},
      app: {
        vault: {
          configDir: ".obsidian",
          getAbstractFileByPath: (p) => (vaultFiles.has(p) ? mkFile(p) : null),
          createFolder: async () => {},
          create: async (p, content) => { vaultFiles.set(p, content); return mkFile(p); },
        },
      },
      readNote: async (p) => vaultFiles.get(p) ?? "",
      writeNote: async (p, next) => { vaultFiles.set(p, next); },
      notice: () => {},
      saveSettings: async () => {},
    };

    const longAnswer = "第一段背景说明。\n\n" + "A".repeat(1250) + "\n\n关键结论：使用按会话合并且只追加的方式保存长回答，避免覆盖手写批注。";
    const job = { id: "job-1", sessionId: "sid-bg-1", name: "测试背景问答" };
    const link1 = await saveBackgroundAnswer(fakePlugin, job, { n: 1, ask: "什么问题", said: longAnswer });
    assert.ok(link1.includes("Agent Deck/归档/对话/"), "writes under 归档/对话/");
    assert.match(link1, /Agent Deck\/归档\/对话\/\d{4}-\d{2}\/\d{4}-\d{2}-\d{2}-.*#第 1 轮\|完整回答/);
    assert.ok(link1.includes("关键结论"), "includes local summary conclusion before link");
    const bgPath = job.backgroundFiles[1].path;
    vaultFiles.set(bgPath, vaultFiles.get(bgPath).replace(/\n/g, "\r\n") + "\r\n用户手写批注\r\n");
    await assert.doesNotReject(() => saveBackgroundAnswer(fakePlugin, job, { n: 1, ask: "什么问题", said: longAnswer }));
    const link2 = await saveBackgroundAnswer(fakePlugin, job, { n: 2, ask: "追问", said: "B".repeat(1250) + "\n\n第二轮结论：保留上一轮批注。" });
    assert.equal(job.backgroundFiles[2].path, bgPath, "round 2 appends to the same session file");
    assert.ok(link2.includes("#第 2 轮|完整回答"));
    const merged = vaultFiles.get(bgPath);
    assert.ok(merged.includes("## 第 1 轮") && merged.includes("## 第 2 轮") && merged.includes("用户手写批注"), "append-only preserves handwritten notes in round 1");

    const session = { agent: "claude", sid: "sid-conv-1" };
    const convMsgs = [
      { role: "user", text: "你好", at: 1700000000000 },
      { role: "assistant", text: "世界", at: 1700000005000 },
    ];
    const convFile = await archiveConversation(fakePlugin, session, { messages: convMsgs });
    vaultFiles.set(convFile.path, vaultFiles.get(convFile.path).replace(/\n/g, "\r\n"));
    await assert.doesNotReject(() => archiveConversation(fakePlugin, session, { messages: convMsgs }));

    const { copyMcpConfig, applyMemoryGraphPreset, resolveMcpPaths } = await loadPluginBundle(
      'export { copyMcpConfig, applyMemoryGraphPreset, resolveMcpPaths } from "./src/memory/commands.js";',
    );
    fakePlugin.resolveMcpPaths = () => resolveMcpPaths(fakePlugin);
    fakePlugin.dreaming = { dir: "Agent Deck/Memories" };
    const cfgJson = JSON.parse(await copyMcpConfig(fakePlugin, "json"));
    assert.ok(Array.isArray(cfgJson?.mcpServers?.["agent-deck-memory"]?.args));
    const graphPath = path.join(dir, ".obsidian", "graph.json");
    fs.mkdirSync(path.dirname(graphPath), { recursive: true });
    fs.writeFileSync(graphPath, "\uFEFF{\"colorGroups\":[]}\r\n", "utf8");
    const preset = await applyMemoryGraphPreset(fakePlugin, "kind");
    assert.ok(Array.isArray(preset?.colorGroups));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("Windows reserved device filenames handle extensions and superscripts, and delegateViewRow handles closed CRLF notes", async () => {
  assert.equal(isWinReservedFilename("CON"), true);
  assert.equal(isWinReservedFilename("CON.txt"), true);
  assert.equal(isWinReservedFilename("CON .txt"), true);
  assert.equal(isWinReservedFilename("aux.tar.gz"), true);
  assert.equal(isWinReservedFilename("COM\u00b9"), true);
  assert.equal(isWinReservedFilename("LPT\u00b2.log"), true);
  assert.equal(isWinReservedFilename("com\u00b3.json"), true);
  assert.equal(isWinReservedFilename("report.txt"), false);
  assert.equal(isWinReservedFilename(".con"), false);
  assert.equal(isWinReservedFilename("COM0"), false);

  assert.equal(guardWinReservedFilename("CON.txt"), "CON_.txt");
  assert.equal(guardWinReservedFilename("CON .txt"), "CON_.txt");
  assert.equal(guardWinReservedFilename("aux.tar.gz"), "aux_.tar.gz");
  assert.equal(guardWinReservedFilename("COM\u00b9"), "COM\u00b9_");
  assert.equal(guardWinReservedFilename("LPT\u00b2.log"), "LPT\u00b2_.log");
  assert.equal(guardWinReservedFilename("com\u00b3.json"), "com\u00b3_.json");
  assert.equal(guardWinReservedFilename("report.txt"), "report.txt");
  assert.equal(guardWinReservedFilename(".con"), ".con");
  assert.equal(planSlug("CON.txt"), "CON_.txt");
  assert.equal(sanitizeWinPathSegment("CON.jsonl"), "CON_.jsonl");

  const { delegateViewRow, delegateTarget } = await loadPluginBundle(
    "export { delegateViewRow, delegateTarget } from './src/notes/delegation.js';",
  );
  const crlfNote = "- TODO 第一项\r\n- TODO 第二项\r\n";
  let delegatedItem = null;
  const mockPlugin = {
    app: {
      vault: {
        getAbstractFileByPath: (p) => (p === "2026-12-07.md" ? { path: p } : null),
        read: async () => crlfNote,
      },
    },
    viewForPath: () => null,
    readNote: async () => crlfNote,
    defaultTarget: () => "claude",
    delegateDrop: async (_agent, item) => {
      delegatedItem = item;
      return delegateTarget(mockPlugin, item);
    },
  };
  const res = await delegateViewRow(mockPlugin, "2026-12-07.md", 0);
  assert.equal(delegatedItem?.lineText, "- TODO 第一项");
  assert.equal(res?.error, undefined);
  assert.equal(res?.line, 0);
});

test("Windows BOM frontmatter/privacy/rules/tasks, reserved paths, DSH/LLM discovery, and openLocalPath platform forwarding", async () => {
  // 1. BOM frontmatter & privacy isolation
  assert.equal(isPrivateFrontmatter("\uFEFF---\r\nprivate: true\r\n---\r\nsecret"), true);
  assert.equal(frontmatterEnd(["\uFEFF---", "private: true", "---", "body"]), 3);
  assert.equal(parseFrontmatterBlock(["\uFEFF---", "private: true", "---", "body"]).meta.private, "true");

  // 2. BOM + CRLF project rules parsing & lossless editing
  const bomRules = "\uFEFF## Goals\r\n\r\n- Keep BOM intact\r\n\r\n## Non-Goals\r\n\r\n- Skip bloat\r\n";
  const parsedRules = parseProjectRuleMarkdown(bomRules);
  assert.equal(parsedRules.hasGoalsSection, true);
  assert.equal(parsedRules.goals, "- Keep BOM intact");
  const noopEdit = applyStructuredRuleEdits(bomRules, { goals: "- Keep BOM intact", updateGoals: true });
  assert.equal(noopEdit.changed, false);
  assert.equal(noopEdit.content, bomRules);
  const editedRules = applyStructuredRuleEdits(bomRules, { goals: "- Updated goal", updateGoals: true });
  assert.equal(editedRules.changed, true);
  assert.ok(editedRules.content.startsWith("\uFEFF## Goals\r\n\r\n- Updated goal\r\n"));

  // 3. BOM task source & Windows reserved vault paths / log folder
  const parsedTasks = parseProjectTaskSource("\uFEFF- TODO 第一条 BOM 任务 ^ad-bom1\r\n");
  assert.equal(parsedTasks.tasks.length, 1);
  assert.equal(parsedTasks.tasks[0].title, "第一条 BOM 任务");
  assert.equal(resolveProjectLogFolder({ name: "CON", notePath: "Projects/CON.md" }, { defaultSubdir: "logs" }), "Projects/CON_/logs");
  assert.equal(resolveProjectLogFolder({ name: "foo.", notePath: "Projects/foo.md" }, { defaultSubdir: "logs" }), "Projects/foo/logs");
  assert.equal(hasUnsafeWinVaultPath("CON.md"), true);
  assert.equal(hasUnsafeWinVaultPath("Projects/AUX/note.md"), true);
  assert.equal(hasUnsafeWinVaultPath("Projects/dir./note.md"), true);
  assert.equal(hasUnsafeWinVaultPath("Projects/a:b.md"), true);
  assert.equal(hasUnsafeWinVaultPath("Projects/Normal/note.md"), false);

  // 4. Windows LLM CLI discovery (Codex Desktop, Antigravity CLI, Qoder, BOM Claude settings) & BOM DSH workspace.json
  const fakeWinHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-win-llm-"));
  try {
    const localAppData = path.join(fakeWinHome, "AppData", "Local");
    const codexDir = path.join(localAppData, "Programs", "Codex", "resources");
    const agyDir = path.join(fakeWinHome, ".gemini", "antigravity-cli", "bin");
    const qoderDir = path.join(fakeWinHome, ".qoder", "bin", "qodercli");
    fs.mkdirSync(codexDir, { recursive: true });
    fs.mkdirSync(agyDir, { recursive: true });
    fs.mkdirSync(qoderDir, { recursive: true });
    fs.mkdirSync(path.join(fakeWinHome, ".codex"), { recursive: true });
    fs.mkdirSync(path.join(fakeWinHome, ".qoder"), { recursive: true });
    fs.mkdirSync(path.join(fakeWinHome, ".claude"), { recursive: true });
    fs.mkdirSync(path.join(fakeWinHome, ".dsh", "storages"), { recursive: true });
    fs.writeFileSync(path.join(fakeWinHome, ".codex", "auth.json"), "{}");
    fs.writeFileSync(path.join(fakeWinHome, ".claude", "settings.json"), "\uFEFF{\"env\":{\"ANTHROPIC_AUTH_TOKEN\":\"tok-bom\"}}\r\n");
    fs.writeFileSync(path.join(codexDir, "codex.exe"), "MZ");
    fs.writeFileSync(path.join(agyDir, "agy.exe"), "MZ");
    fs.writeFileSync(path.join(qoderDir, "qodercli.exe"), "MZ");
    fs.writeFileSync(path.join(fakeWinHome, ".dsh", "storages", "workspace.json"), "\uFEFF" + JSON.stringify({
      global: { defaultWorkspaceId: "ws-default", workspaceIds: ["ws-default", "ws-win"] },
      tables: {
        workspaces: {
          "ws-default": { path: "C:\\Users\\me\\default", title: "Default" },
          "ws-win": { path: "C:\\Users\\me\\proj", title: "WinProj" },
        },
      },
    }));

    const llmRes = detectJournalProviders({
      homeDir: fakeWinHome,
      platform: "win32",
      env: { Path: "", LOCALAPPDATA: localAppData, PATHEXT: ".EXE;.CMD" },
    });
    assert.equal(llmRes.providers.find((x) => x.id === "agy")?.available, true);
    assert.equal(llmRes.providers.find((x) => x.id === "codex")?.available, true);
    assert.equal(llmRes.providers.find((x) => x.id === "qodercli")?.available, true);
    assert.equal(llmRes.providers.find((x) => x.id === "claude")?.loggedIn, true);

    const dshProjects = await discoverDshProjects({ homeDir: fakeWinHome });
    assert.deepEqual(dshProjects, [{ cwd: "C:\\Users\\me\\proj", name: "WinProj", agent: "dsh" }]);
  } finally {
    fs.rmSync(fakeWinHome, { recursive: true, force: true });
  }

  let extUrl = "";
  assert.equal(openLocalPath("C:/Users/me/proj", {
    app: { hostBridge: { openExternal: (u) => { extUrl = u; return true; } } },
    platform: "win32",
  }), true);
  assert.ok(extUrl.startsWith("file://"));

  assert.equal(
    resolveSidebarProjectDetail(
      "path:d:/projects/alpha",
      { cwd: "D:/projects/alpha" },
      { "path:D:/projects/alpha": { priority: "A" } },
    )?.priority,
    "A",
  );

  const { fallbackSessionPromptTitle } = await loadPluginBundle("export { fallbackSessionPromptTitle } from './src/ui/sidebar/view-cards.js';");
  assert.equal(
    fallbackSessionPromptTitle("@C:\\Users\\Thinkpad\\Desktop\\tencent-docs-cursor.md 按 tencent-docs-cursor 查询"),
    "按 tencent-docs-cursor 查询",
  );
  assert.equal(
    fallbackSessionPromptTitle("C:\\Users\\Thinkpad\\.workbuddy\\sessions\\abc.jsonl"),
    "abc.jsonl",
  );
  assert.equal(
    fallbackSessionPromptTitle("C:\\Users\\Thinkpad\\.cursor\\projects\\c-Users-Thinkpad-2026-售前工厂"),
    "",
    "rejects encoded Windows path slug in card title fallback",
  );
  assert.equal(
    fallbackSessionPromptTitle("/Users/alice/.claude/projects/-Users-alice-app"),
    "",
    "rejects encoded POSIX path slug in card title fallback",
  );
  assert.equal(
    fallbackSessionPromptTitle("/Users/alice/my-proj/12345678-1234-1234-1234-1234567890ab.jsonl"),
    "",
    "rejects UUID filename in card title fallback",
  );

  const { summarizeAutoTitle } = await import("../src/journal/text.js");
  assert.equal(
    summarizeAutoTitle("C:\\Users\\Thinkpad\\.cursor\\projects\\c-Users-Thinkpad-2026-售前工厂"),
    "整理会话",
    "summarizeAutoTitle never falls back to encoded Windows path slug",
  );
  assert.equal(
    summarizeAutoTitle("/Users/alice/.claude/projects/-Users-alice-app"),
    "整理会话",
    "summarizeAutoTitle never falls back to encoded POSIX path slug",
  );
  assert.equal(
    summarizeAutoTitle("/Users/alice/my-proj/12345678-1234-1234-1234-1234567890ab"),
    "整理会话",
    "summarizeAutoTitle never falls back to UUID directory",
  );
});

test("resolveNodeBinary on win32 discovers nvm-windows and fnm node.exe", async () => {
  const { resolveNodeBinary } = await import("../src/infra/platform.js");
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-win-node-"));
  try {
    const nvmDir = path.join(root, "nvm");
    fs.mkdirSync(path.join(nvmDir, "v20.11.0"), { recursive: true });
    fs.mkdirSync(path.join(nvmDir, "v22.14.0"), { recursive: true });
    fs.writeFileSync(path.join(nvmDir, "v20.11.0", "node.exe"), "");
    const newestNvm = path.join(nvmDir, "v22.14.0", "node.exe");
    fs.writeFileSync(newestNvm, "");

    assert.equal(
      resolveNodeBinary({
        homeDir: root,
        platform: "win32",
        env: { NVM_HOME: nvmDir, APPDATA: path.join(root, "AppData", "Roaming") },
        execPath: "",
      }),
      newestNvm,
      "prefers highest semver in nvm-windows",
    );

    const fnmNode = path.join(root, "AppData", "Roaming", "fnm", "node-versions", "v22.5.0", "installation", "node.exe");
    fs.mkdirSync(path.dirname(fnmNode), { recursive: true });
    fs.writeFileSync(fnmNode, "");
    assert.equal(
      resolveNodeBinary({
        homeDir: root,
        platform: "win32",
        env: { APPDATA: path.join(root, "AppData", "Roaming") },
        execPath: "",
      }),
      fnmNode,
      "falls back to fnm node-versions installation/node.exe",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI/MCP 的 Windows 库根保留盘符和 UNC 共享，支持带引号、长前缀和文件 URI", async () => {
  const { resolveVaultRoot } = await import("../src/infra/platform.js");
  for (const [input, expected] of [
    ['"D:\\资料 库\\笔记"', "D:\\资料 库\\笔记"],
    ["file:///D:/%E4%B8%AD%E6%96%87%20Vault", "D:\\中文 Vault"],
    ["\\\\?\\C:\\Vault\\" + "目录\\".repeat(100) + "笔记", "C:\\Vault\\" + "目录\\".repeat(100) + "笔记"],
    ["\\\\?\\UNC\\nas\\Share\\中文", "\\\\nas\\Share\\中文"],
    ["//nas/Share/One Drive", "\\\\nas\\Share\\One Drive"],
  ]) assert.equal(resolveVaultRoot(input, "win32"), expected);
});

test("cross-platform containment and external session matching handle mixed slashes and casing", async () => {
  const { isPathContainedIn } = await import("../src/context-core/config.js");
  const { buildExternalSessionCards } = await import("../src/projects/task-model.js");
  const { sameFolder } = await import("../src/infra/platform.js");
  assert.equal(isPathContainedIn("C:/Vault", "c:\\vault\\Shared\\note.md"), true);
  assert.equal(isPathContainedIn("C:/Vault", "c:\\vault-other\\note.md"), false);
  assert.equal(isPathContainedIn("C:\\Vault\\", "c:/vault"), true);
  assert.equal(sameFolder("D:\\work\\Alpha\\", "d:/work/alpha"), true);

  const now = Date.now();
  const winCards = buildExternalSessionCards({
    project: { id: "alpha", name: "Alpha", cwd: "D:\\work\\alpha" },
    sessions: [
      { sid: "s-win", agent: "codex", state: "run", cwd: "d:/work/alpha/", title: "Win match", lastAt: now },
      { sid: "s-other", agent: "codex", state: "run", cwd: "d:/work/beta", title: "Other", lastAt: now },
    ],
    seenSids: new Set(),
    now,
  });
  assert.deepEqual(winCards.map((c) => c.sid), ["s-win"]);
});

test("path layer normalizes Windows traversal, file URIs, UNC styles, cross-style guards, drive roots, and realpath", async () => {
  const {
    isPathInsideDir,
    normalizeFsPath,
    normalizeProjectFolder,
    pathKey,
    resolveNearestRealPath,
    toWinNativePath,
  } = await import("../src/infra/platform.js");
  const { inferWorkspaceRoot, normalizeProjectRoot } = await import("../src/host/session-paths.js");

  assert.equal(normalizeProjectFolder("C:\\work\\.."), "");
  assert.equal(normalizeProjectFolder("C:\\work\\\\repo"), "C:/work/repo");
  assert.equal(normalizeProjectFolder("file:///C:/work/repo"), "C:/work/repo");
  assert.equal(normalizeProjectFolder("/C:/work/repo"), "C:/work/repo");
  assert.equal(normalizeProjectFolder("C:"), "");
  assert.equal(normalizeProjectRoot("file:///C:/work/repo"), "C:/work/repo");

  assert.equal(toWinNativePath("/C:/work/foo", "win32"), "C:\\work\\foo");
  assert.equal(toWinNativePath("file:///C:/work/foo%20bar", "win32"), "C:\\work\\foo bar");
  assert.equal(toWinNativePath("file://filesrv/Share/Vault", "win32"), "\\\\filesrv\\Share\\Vault");
  assert.equal(normalizeFsPath("file://filesrv/Share/Vault", { uncStyle: "native" }), "\\\\filesrv\\Share\\Vault");
  assert.equal(normalizeFsPath("file:///C:/100%20done/50%_ok"), "C:/100 done/50%_ok");

  assert.equal(pathKey("\\\\server\\share\\a", "darwin"), "//server/share/a");
  assert.equal(isPathInsideDir("C:\\work\\a", process.cwd()), false);
  assert.equal(isPathInsideDir("\\\\server\\share\\sub", "\\\\server\\share"), true);

  assert.equal(inferWorkspaceRoot("C:\\"), "");
  assert.equal(inferWorkspaceRoot("C:/"), "");
  assert.equal(inferWorkspaceRoot("C:\\file.txt"), "");

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "ad-nearest-real-"));
  try {
    const realDir = path.join(tmpBase, "real");
    const linkDir = path.join(tmpBase, "link");
    fs.mkdirSync(realDir, { recursive: true });
    fs.symlinkSync(realDir, linkDir, process.platform === "win32" ? "junction" : "dir");
    const expected = path.join((fs.realpathSync.native || fs.realpathSync)(realDir), "missing", "leaf.md");
    assert.equal(resolveNearestRealPath(path.join(linkDir, "missing", "leaf.md")), expected);

    // Dangling symlink pointing outside must resolve to the target path, never inside realDir
    const outsideMissing = path.join(tmpBase, "outside-nonexistent");
    const danglingLink = path.join(realDir, "dangling-escape");
    fs.symlinkSync(outsideMissing, danglingLink);
    assert.equal(isPathInsideDir(danglingLink, realDir), false);
    assert.equal(isPathInsideDir(path.join(danglingLink, "child.md"), realDir), false);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test("Carbon review path-layer regressions: extended UNC, resolveVaultRoot, containment, drive-relative, dotfiles", async () => {
  const {
    normalizeFsPath,
    normalizeSafeVaultPath,
    pathKey,
    posixCwd,
    resolveVaultRoot,
    uniqResolved,
  } = await import("../src/infra/platform.js");
  const { isPathContainedIn } = await import("../src/context-core/config.js");
  const { inferWorkspaceRoot, normalizeProjectRoot } = await import("../src/host/session-paths.js");

  // Extended UNC mixed slashes
  assert.equal(normalizeFsPath("\\\\?\\UNC\\server\\share\\dir", { uncStyle: "posix" }), "//server/share/dir");
  assert.equal(normalizeFsPath("//?/UNC/server/share/dir", { uncStyle: "native" }), "\\\\server\\share\\dir");

  // Symmetric resolveVaultRoot across platforms
  assert.equal(resolveVaultRoot("", "darwin"), "");
  assert.equal(resolveVaultRoot(undefined, "darwin"), "");
  assert.equal(resolveVaultRoot("   ", "win32"), "");
  assert.equal(resolveVaultRoot("file:///Users/test/Vault", "darwin"), "/Users/test/Vault");
  const expectedDarwinHome = os.homedir().replace(/\\/g, "/").replace(/^(?!\/)/, "/");
  assert.equal(resolveVaultRoot("~/MyVault", "darwin"), path.posix.join(expectedDarwinHome, "MyVault"));
  assert.equal(resolveVaultRoot("rel/vault", "darwin"), path.posix.resolve(posixCwd(), "rel/vault"));
  assert.deepEqual(uniqResolved(["/a/b", "/a/c/../b"], "darwin"), ["/a/b"]);

  // isPathContainedIn UNC case-folding & .. traversal
  assert.equal(isPathContainedIn("\\\\SERVER\\Share", "\\\\server\\share\\sub", { caseInsensitive: false }), true);
  assert.equal(isPathContainedIn("C:/Vault", "C:/Vault/../Other"), false);
  assert.equal(isPathContainedIn("C:\\Vault", "c:\\vault\\dir\\..\\note.md"), true);

  // Drive-relative & UNC roots rejected consistently
  assert.equal(pathKey("C:foo\\bar"), "");
  assert.equal(normalizeProjectRoot("C:foo\\bar"), "");
  assert.equal(normalizeProjectRoot("C:\\work\\.."), "");
  assert.equal(normalizeProjectRoot("C:\\work\\\\repo"), "C:/work/repo");
  assert.equal(normalizeProjectRoot("\\\\server"), "");
  assert.equal(inferWorkspaceRoot("C:foo\\bar"), "");
  assert.equal(inferWorkspaceRoot("\\\\server"), "");
  assert.equal(inferWorkspaceRoot("\\\\server\\share\\file.txt"), "");
  assert.equal(inferWorkspaceRoot("\\\\server\\share"), "");

  // Dot-prefixed segments rejected by normalizeSafeVaultPath
  assert.equal(normalizeSafeVaultPath(".obsidian/plugins/agent-deck/data.json"), "");
  assert.equal(normalizeSafeVaultPath("Notes/.hidden/mem.md"), "");
  assert.equal(normalizeSafeVaultPath("Agent Deck/记忆"), "Agent Deck/记忆");
});
