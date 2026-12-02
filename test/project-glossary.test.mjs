import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DEFAULTS } from "../src/constants.js";
import { Dreaming } from "../src/dream.js";
import { createMcpServer } from "../src/context-core/mcp.js";
import { run } from "../src/context-core/cli.js";
import { runPromptRecall, loadHookState } from "../src/context-core/recall-hook.js";
import { serializeMemoryFile } from "../src/memory-store.js";
import { loadProjectGlossary, matchGlossary, reviseGlossary } from "../src/context-core/project-glossary.js";

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-project-glossary-"));
  const vaultPath = path.join(root, "vault");
  const stateDir = path.join(root, "states");
  const cwd = path.join(root, "repo");
  fs.mkdirSync(cwd, { recursive: true });
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const abs = (file) => path.join(vaultPath, file);
  const write = (file, text) => {
    fs.mkdirSync(path.dirname(abs(file)), { recursive: true });
    fs.writeFileSync(abs(file), text);
  };
  const read = (file) => fs.readFileSync(abs(file), "utf8");
  const settings = structuredClone(DEFAULTS);
  Object.assign(settings.dream, { store: "files", autoAnchor: false });
  settings.projectFolders = { "项目甲": cwd };
  write(".obsidian/plugins/agent-deck/data.json", JSON.stringify(settings));
  const vault = {
    configDir: ".obsidian",
    getAbstractFileByPath(file) {
      if (!fs.existsSync(abs(file))) return null;
      return fs.statSync(abs(file)).isDirectory()
        ? { path: file, children: fs.readdirSync(abs(file)).map((name) => ({ path: file + "/" + name })) }
        : { path: file };
    },
    read: async ({ path }) => read(path),
    modify: async ({ path }, text) => write(path, text),
    process: async ({ path }, fn) => write(path, fn(read(path))),
    create: async (file, text) => write(file, text),
    rename: async ({ path }, next) => fs.renameSync(abs(path), abs(next)),
    createFolder: async (file) => fs.mkdirSync(abs(file), { recursive: true }),
  };
  const plugin = { app: { vault, plugins: {} }, vaultPath, settings, jobs: {}, notice() {}, async saveSettings() {} };
  const dream = new Dreaming(plugin, async () => '{"memories":[]}');
  const server = createMcpServer({ vault: vaultPath, indexDir: path.join(root, "index") });
  const mcp = (name, args) => server.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/call",
    params: { name, arguments: args } }).result;
  return { vaultPath, stateDir, cwd, write, read, plugin, dream, mcp };
}

test("项目术语从人工证据到待审、批准、派发与 GMCP，保留手写附注与其他项目含义", async (t) => {
  const { vaultPath, stateDir, cwd, write, read, plugin, dream, mcp } = fixture(t);
  const glossary = "记录/甲术语.md";
  const other = "Projects/项目乙/术语表.md";
  const journal = "记录/2026_12_02.md";
  write("Projects/项目甲.md", '---\nglossary: "[[记录/甲术语]]"\n---\n');
  const starting = "# 术语\n\n## 本地优先协议\n- 别名：GMCP\n- 定义：沿用第一版流程\n\n原作者手写说明，保留。\n";
  write(glossary, starting);
  write(other, "# 术语\n\n## 网络联调流程\n- 别名：GMCP\n- 定义：项目乙使用远端样例\n");
  write(journal, "- [[Projects/项目甲]] 验收\n  - ✍️ 答：术语更正：GMCP = 项目甲只允许本地调用 ^mem-source123\n  - ✍️ 答：验收通过：本地模拟收到了三条工具返回\n");
  plugin.jobs.j1 = { path: journal, startedAt: Date.now() };
  const ask = (project) => mcp("memory_glossary", { project, query: "GMCP" });
  assert.match(ask("项目甲").content[0].text, /沿用第一版流程/);
  assert.match(ask("项目乙").content[0].text, /项目乙使用远端样例/);
  assert.equal(ask("").isError, true);
  await dream.run();
  assert.equal(read(glossary), starting);
  const entries = await dream.loadEntries();
  const proposed = entries.find(({ glossaryTerm }) => glossaryTerm === "本地优先协议");
  assert.equal(proposed?.status, "proposed");
  assert.equal(entries.find(({ text }) => text === "本地模拟收到了三条工具返回")?.status, "proposed");
  assert.equal(await dream.setEntryState(proposed.path, "有效", { expected: proposed }), true);
  assert.match(read(glossary), /项目甲只允许本地调用/);
  assert.match(read(glossary), /原作者手写说明，保留/);
  assert.match(read(glossary), /\[\[记录\/2026_12_02#\^mem-source123\]\]/);
  assert.match(ask("项目甲").content[0].text, /只允许本地调用/);
  assert.match(ask("项目乙").content[0].text, /使用远端样例/);
  const history = mcp("memory_glossary", { project: "项目甲", query: "GMCP", history: true }).content[0].text;
  assert.match(history, /沿用第一版流程 → 项目甲只允许本地调用/);
  assert.doesNotMatch(mcp("memory_glossary", { project: "项目乙", history: true }).content[0].text, /沿用第一版流程/);
  assert.match(run(["glossary", "GMCP", "--vault", vaultPath, "--project", "项目甲"]).out, /只允许本地调用/);
  assert.match((await dream.pickContext("请按 GMCP 完成验收", { projectName: "项目甲" })).section, /只允许本地调用/);
  assert.doesNotMatch((await dream.pickContext("请按 GMCP 完成验收")).section, /项目甲只允许|项目乙使用/);
  assert.match(runPromptRecall({ vault: vaultPath, cwd, prompt: "请按 GMCP 完成这里的验收工作", stateDir, sessionId: "g" }).text, /只允许本地调用/);
  assert.doesNotMatch(mcp("memory_search", { query: "本地调用" }).content[0].text, /项目甲只允许本地调用/);
});

test("术语表拒绝同项歧义、私密笔记和在批准前改动过的定义", (t) => {
  const { vaultPath, write } = fixture(t);
  const glossary = "Projects/项目甲/术语表.md";
  const text = "## 甲概念\n- 别名：GMCP\n- 定义：甲定义\n\n## 乙概念\n- 别名：GMCP\n- 定义：乙定义\n";
  write(glossary, text);
  assert.deepEqual(matchGlossary(loadProjectGlossary(vaultPath, "项目甲"), "GMCP"), []);
  assert.equal(reviseGlossary(text, { term: "甲概念", before: "早先值", definition: "新定义", source: "[[证据]]" }), null);
  write(glossary, "---\nprivate: true\n---\n" + text);
  assert.equal(loadProjectGlossary(vaultPath, "项目甲"), null);
  assert.equal(loadProjectGlossary(vaultPath, "../项目甲"), null);
});

test("自动召回只记录实际进入预算的记忆 ID", (t) => {
  const { vaultPath, write, cwd, stateDir } = fixture(t);
  for (const [id, text] of [
    ["m-aaa", "唯一召回标记符合规范，但有很多内容" + "汉字".repeat(90)],
    ["m-bbb", "唯一召回标记需要人工核对"],
  ]) {
    write(`Agent Deck/记忆/${id}.md`, serializeMemoryFile({ id, text, kind: "lesson", project: "项目甲" }));
  }
  const settings = { vault: vaultPath, cwd, stateDir, sessionId: "budget", prompt: "请核对唯一召回标记当前是否符合规范" };
  const first = runPromptRecall({ ...settings, maxChars: 125 });
  assert.deepEqual(first.memoryIds, ["m-bbb"]);
  assert.deepEqual(loadHookState("budget", { stateDir }).injectedIds, ["m-bbb"]);
  assert.deepEqual(runPromptRecall({ ...settings, maxChars: 450 }).memoryIds, ["m-aaa"]);
});

test("GMCP 的原文回查须核对指定行与原话，避免引用笔记开头", (t) => {
  const { mcp, write } = fixture(t);
  write("记录/证据.md", "- 无关的首行\n- 版本校验通过，记录原话\n- 旁边的手写内容\n");
  write("Agent Deck/记忆/证据记忆.md", serializeMemoryFile({
    id: "m-abc", text: "版本校验步骤需要原文", kind: "lesson",
    sources: ["[[记录/证据#^mem-missing]]（用户日志，第 2—2 行）；原文：版本校验通过，记录原话"],
  }));
  const query = () => mcp("memory_search", { query: "版本校验步骤", with_source: true }).content[0].text;
  assert.match(query(), /版本校验通过，记录原话（第 2—2 行核对）/);
  assert.doesNotMatch(query(), /无关的首行|旁边的手写内容/);
  write("记录/证据.md", "- 无关的首行\n- 用户手改了原话\n");
  assert.match(query(), /无法定位可核验的原文摘录/);
  assert.doesNotMatch(query(), /无关的首行|用户手改了原话/);
});

test("登记名 agent-deck 能定位真实的 Agent Deck 项目主页", (t) => {
  const { vaultPath, write } = fixture(t);
  write("Agent Deck.md", '---\nglossary: "[[记录/Deck 术语]]"\n---\n');
  write("记录/Deck 术语.md", "## 会话回读\n- 定义：从现有会话读取原记录\n");
  assert.equal(loadProjectGlossary(vaultPath, "agent-deck")?.path, "记录/Deck 术语.md");
});

test("领域筛选及自动召回保留项目隔离、相关性与待审隔离", async (t) => {
  const { vaultPath, cwd, stateDir, write, dream, mcp } = fixture(t);
  write("Projects/项目甲.md", '---\ndomain: "[[Areas/发布工程]]"\n---\n');
  const add = (id, text, options) => write(`Agent Deck/记忆/${id}.md`, serializeMemoryFile({
    id, text, date: "2026-12-02", kind: "lesson", domain: "发布工程", verified: true, ...options,
  }));
  add("in-project", "versionrollback 验收要核对当前项目的构建哈希", { project: "项目甲" });
  add("shared", "versionrollback 通用经验是保留上一版可运行构建", {});
  add("outside", "versionrollback 另项目专属操作是先检查云端别名", { project: "项目乙" });
  add("proposal", "versionrollback 待审操作是在所有机器配置代理", { project: "项目甲", verified: false, status: "proposed" });
  add("unrelated", "独自散步时记录观察", {});
  add("wrong-domain", "versionrollback 错领域样例只通过笔记关键字匹配", { domain: "写作" });
  for (const result of [
    (await dream.pickContext("versionrollback", { projectName: "项目甲" })).section,
    runPromptRecall({ vault: vaultPath, cwd, stateDir, sessionId: "domain-tests", prompt: "versionrollback" }).text,
  ]) {
    assert.match(result, /构建哈希/);
    assert.match(result, /上一版可运行构建/);
    assert.doesNotMatch(result, /云端别名|所有机器配置代理|独自散步/);
  }
  const picked = await dream.pickContext("versionrollback", { projectName: "项目甲" });
  assert.ok(picked.details.find(({ entry }) => entry.id === "shared").why.includes("同领域:发布工程"));
  for (const result of [
    mcp("memory_search", { query: "versionrollback", project: "项目甲", domain: "[[Areas/发布工程]]" }).content[0].text,
    run(["search", "versionrollback", "--vault", vaultPath, "--project", "项目甲", "--domain", "发布工程"]).out,
  ]) {
    assert.match(result, /构建哈希/);
    assert.match(result, /上一版可运行构建/);
    assert.doesNotMatch(result, /云端别名|所有机器配置代理|错领域样例/);
  }
});

test("来源归属优先；缺少归属的 Dream 提案须明确选项目或共享才能批准", async (t) => {
  const { dream, write, read } = fixture(t);
  write("Projects/项目甲.md", "---\ndomain: 发布工程\n---\n");
  const make = (src, text) => ({ path: src, kind: "user", project: src === "已归属.md" ? "项目甲" : "", text, date: "2026-12-02" });
  const sources = new Map([["S1", make("已归属.md", "先核对构建记录")], ["S2", make("无归属.md", "确认备份位置再恢复")]]);
  dream.model = async () => JSON.stringify({ memories: [...sources].map(([id, s]) => ({
    text: s.text, kind: "lesson", project: "模型错写的项目", domain: "临时标签", sources: [id],
    quotes: [{ source: id, text: s.text }],
  })) });
  const { memories } = await dream.analyzeMemoryBatchDetailed(sources, { entries: [], rejected: [], modelCfg: {}, automatic: false });
  assert.equal(memories[0].project, "项目甲");
  assert.equal(memories[0].domain, "发布工程");
  assert.equal(memories[1].project, "");
  assert.equal(memories[1].domain, "");
  assert.equal(memories[1].scopePending, true);
  const path = await dream.writeEntry({ ...memories[1], status: "proposed" }, []);
  assert.equal(await dream.setEntryState(path, "有效"), false);
  assert.equal(await dream.updateEntry(path, { verified: true, state: "有效" }), false);
  assert.equal(await dream.updateEntry(path, { verified: true, state: "有效", shareAcrossProjects: true }), true);
  assert.doesNotMatch(read(path), /^scope_pending:/m);
  assert.equal((await dream.loadEntries()).find((e) => e.path === path).verified, true);
});

test("图谱回填和归档保留手写 Base，新建 Base 暴露项目和领域视图", async (t) => {
  const { dream, plugin, write, read } = fixture(t);
  const base = "Agent Deck/记忆.base";
  const custom = "views:\n  - type: table\n    name: 我的 PARA 记忆\n    order: [title, domain, my_custom_tag]\n";
  write(base, custom);
  write("Agent Deck/记忆/旧记忆.md", serializeMemoryFile({ id: "base-proof", text: "旧条目", kind: "fact", state: "已拒绝", date: "2020-01-01" }));
  write("Agent Deck/记忆/未补齐.md", "---\nid: base-repair\ntitle: 手工添加\nkind: fact\ndate: 2020-01-01\n---\n手工添加");
  assert.ok((await dream.backfillOkfMetadata()).updated > 0);
  assert.equal(read(base), custom);
  assert.equal((await dream.archiveDeprecated({ days: 0 })).archived, 1);
  assert.equal(read(base), custom);
  plugin.settings.dream.dir = "另一个记忆库";
  await dream.createEntry({ text: "新建记忆库的视图验收" });
  assert.match(read("另一个记忆库.base"), /name: 按项目/);
  assert.match(read("另一个记忆库.base"), /name: 按领域/);
});
