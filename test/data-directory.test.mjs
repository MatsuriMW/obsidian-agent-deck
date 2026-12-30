import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { consolidateDataLayout, hasLegacyDataLayout, migrateDataDirectory } from "../src/plugin/data-directory.js";
import { saveBackgroundAnswer } from "../src/delegation/background-output.js";
import { normalizeLoadedSettings } from "../src/constants.js";
import { Dreaming } from "../src/dream/dream.js";
import { memoryBase } from "../src/memory/store.js";
import { memoryDirOf, sharedMemoryDirOf } from "../src/context-core/config.js";
import { proposeHandoff, listHandoffProposals } from "../src/context-core/task-handoff.js";
import { vaultRead } from "../src/context-core/vault-ops.js";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

const root = "资料/AI 数据";
function fixture(raw = {}) {
  const settings = normalizeLoadedSettings({ version: 2, dream: { store: "files" }, ...raw }).settings;
  const nodes = new Map();
  const add = (p, text) => {
    const parent = p.split("/").slice(0,-1).join("/");
    if (parent && !nodes.has(parent)) add(parent);
    const entry = { path: p, name: p.split("/").pop(), ...(text == null ? { children: [] } : { text, extension: p.split(".").pop() }) };
    nodes.set(p, entry);
    nodes.get(parent)?.children.push(entry);
    return entry;
  };
  const remove = p => {
    const parent = nodes.get(p.split("/").slice(0,-1).join("/"));
    if (parent) parent.children = parent.children.filter(c => c.path !== p);
    nodes.delete(p);
  };
  const vault = {
    getAbstractFileByPath: p => nodes.get(p) || null,
    getFiles: () => [...nodes.values()].filter(f => !f.children),
    createFolder: async p => add(p), create: async (p,t) => add(p,t),
    read: async f => f.text, modify: async (f,t) => { f.text = t; },
    process: async (f,fn) => { f.text = fn(f.text); },
    adapter: { exists: async p => nodes.has(p), rmdir: async (p,recursive) => {
      assert.equal(recursive,false); assert.equal(nodes.get(p).children.length,0); remove(p);
    } },
  };
  const renameFile = async (file, p) => {
    assert(!nodes.has(p));
    assert(!file.children);
    remove(file.path);
    add(p, file.text);
  };
  const plugin = { settings, jobs: {}, app: { vault, fileManager: { renameFile } }, saveSettings: async () => {} };
  plugin.dreaming = new Dreaming(plugin, async () => "{}");
  return { plugin, nodes, add };
}

test("旧库保持原位，切换后两次刷新概览都不重建 Agent Deck，Base 过滤条件跟随", async () => {
  const { plugin, nodes, add } = fixture();
  await plugin.dreaming.syncOverview();
  assert(nodes.has("Agent Deck/长期记忆.md"));
  add("Agent Deck/记忆.base", memoryBase("Agent Deck/记忆"));
  add("Agent Deck/归档/对话/答复.md", "回答");
  await migrateDataDirectory(plugin, root);
  plugin.settings = normalizeLoadedSettings(JSON.parse(JSON.stringify(plugin.settings))).settings;
  await plugin.dreaming.syncOverview();
  await plugin.dreaming.syncOverview();
  assert(!nodes.has("Agent Deck"));
  for (const rel of ["长期记忆.md", "记忆/索引.md", "记忆/常驻画像.md", "归档/对话/答复.md"]) assert(nodes.has(root + "/" + rel), rel);
  assert.equal(nodes.get(root + "/记忆.base").text, memoryBase(root + "/记忆"));
  assert.equal(plugin.settings.doneArchivePath, root + "/归档/已完成任务.md");
  await migrateDataDirectory(plugin, "其他");
  assert.equal(plugin.dreaming.dir, "其他/记忆");
  assert(nodes.has("其他/归档/对话/答复.md"));
});

test("独立配置和冲突文件留在原位，其他文件迁移", async () => {
  const { plugin, nodes, add } = fixture({ dream: { store: "files", dir: "私人/记忆", path: "资料/概览.md", share: { dir: "共享" } }, doneArchivePath: "Agent Deck/done/指定.md" });
  add("Agent Deck/done/指定.md", "归档");
  add("Agent Deck/工作日志/a.md", "手写");
  add(root + "/工作日志/a.md", "保留");
  add("Agent Deck/工作日志/b.md", "日志");
  const result = await migrateDataDirectory(plugin, root);
  assert.deepEqual(result.conflicts, ["Agent Deck/工作日志/a.md"]);
  assert.equal(nodes.get("Agent Deck/工作日志/a.md").text, "手写");
  assert.equal(nodes.get(root + "/工作日志/a.md").text, "保留");
  assert.equal(nodes.get(root + "/工作日志/b.md").text, "日志");
  assert.equal(nodes.get(plugin.settings.doneArchivePath).text, "归档");
  assert.equal(plugin.dreaming.dir, "私人/记忆");
  assert.equal(plugin.dreaming.memoryPath, "资料/概览.md");
  assert.equal(plugin.settings.dream.share.dir, "共享");
});

test("统一数据目录拒绝越界、绝对路径和无效文件名", async () => {
  const { plugin } = fixture();
  for (const bad of ["", "../库外", "/tmp", "C:\\test", "foo/../bar", ".obsidian/plugins", "目录/NUL", "foo#bar"]) {
    await assert.rejects(migrateDataDirectory(plugin, bad), undefined, bad);
  }
  assert.equal(plugin.settings.dataDir, "Agent Deck");
});

test("Context Core 读取统一目录，交接提案和回答只在显式交接时可读", t => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-data-"));
  t.after(() => fs.rmSync(vault, { recursive: true, force: true }));
  const put = (name,text) => {
    const p = path.join(vault,name);
    fs.mkdirSync(path.dirname(p),{ recursive: true });
    fs.writeFileSync(p,text);
  };
  put(".obsidian/plugins/agent-deck/data.json", JSON.stringify({ dataDir: root }));
  assert.equal(memoryDirOf(vault),path.join(vault,root,"记忆"));
  assert.equal(sharedMemoryDirOf(vault),path.join(vault,root,"共享记忆"));
  const proposal = proposeHandoff(vault,{taskRef:"demo",summary:"待审"});
  assert(proposal.relPath.startsWith(root+"/流转/交接/"));
  assert.equal(listHandoffProposals(vault)[0].relPath,proposal.relPath);
  put(root+"/归档/对话/回答.md","完整回答");
  put(root+"/归档/工作日志/一.md","工作日志");
  put(root+"/归档/对话/私密.md","---\nprivate: true\n---\n正文");
  for (const ref of [proposal.relPath,root+"/归档/对话/回答.md"]) {
    assert(vaultRead(vault,ref).blockedGenerated);
    assert(vaultRead(vault,ref,{includeHandoff:true}).ok);
  }
  assert(vaultRead(vault,root+"/归档/工作日志/一.md",{includeHandoff:true}).blockedGenerated);
  assert(vaultRead(vault,root+"/归档/对话/私密.md",{includeHandoff:true}).blockedPrivate);
});

test("迁移失败时恢复旧配置、原文件和 Base 内容", async () => {
  const { plugin, nodes, add } = fixture();
  add("资料");
  add("Agent Deck/记忆.base", memoryBase("Agent Deck/记忆"));
  add("Agent Deck/记忆/手写.md", "原文");
  plugin.saveSettings = async () => { if (plugin.settings.dataDir === root) throw new Error("保存失败"); };
  await assert.rejects(migrateDataDirectory(plugin, root), /保存失败/);
  assert.equal(plugin.settings.dataDir, "Agent Deck");
  assert.equal(plugin.dreaming.dir, "Agent Deck/记忆");
  assert.equal(nodes.get("Agent Deck/记忆/手写.md").text, "原文");
  assert.equal(nodes.get("Agent Deck/记忆.base").text, memoryBase("Agent Deck/记忆"));
  assert(nodes.has("资料"));
  assert(!nodes.has(root));
  assert(!plugin.dreaming.busy);
});

test("切换后后台回答继续写入已迁移的文件，任务绑定和派发历史跟随", async () => {
  const { plugin, nodes, add } = fixture();
  const job = plugin.jobs.demo = { id: "demo", name: "测试", path: "Agent Deck/流转/任务/a.md", payloadPath: "Agent Deck/流转/派发/a.md" };
  plugin.settings.taskBoardFiles = { [job.path]: true };
  plugin.settings.taskBindings = { demo: { path: job.path } };
  add(job.path, "任务");
  add(job.payloadPath, "草稿");
  await saveBackgroundAnswer(plugin, job, { n: 1, said: "甲".repeat(1205) });
  assert(job.backgroundFile?.includes("Agent Deck/归档/对话/"));
  await migrateDataDirectory(plugin, root);
  assert(job.backgroundFile?.startsWith(root + "/归档/对话/"));
  const link = await saveBackgroundAnswer(plugin, job, { n: 2, said: "乙".repeat(1205) });
  assert(link.includes(root + "/归档/对话/"));
  assert(link.includes("#第 2 轮"));
  assert.equal(job.payloadPath, root + "/流转/派发/a.md");
  assert.equal(job.path, root + "/流转/任务/a.md");
  assert(plugin.settings.taskBoardFiles[job.path]);
  assert.equal(plugin.settings.taskBindings.demo.path, job.path);
  assert(!nodes.has("Agent Deck"));
});

test("新建派发草稿、会话归档、欢迎页和工作台链接跟随设置", async () => {
  const { plugin, add, nodes } = fixture({ dataDir: root });
  const { writeDelegationPayload, findDraftLink, archiveConversation, showcasePath, buildWorkbenchNote } = await loadPluginBundle(`
    export { writeDelegationPayload, findDraftLink } from "./src/delegation/payload.js";
    export { archiveConversation } from "./src/delegation/conversation.js";
    export { showcasePath } from "./src/plugin/welcome-demo.js";
    export { buildWorkbenchNote } from "./src/projects/workbench-note.js";
  `);
  const file = add("任务.md", "- TODO 测试 ^abc");
  const payload = await writeDelegationPayload({ plugin, payloadName: () => "测试.md" },
    { name: "测试", file, lines: [file.text], block: { start: 0, end: 0 }, prompt: "测试" }, "codex", { draft: true });
  assert.equal(payload?.path, root + "/流转/派发/测试.md");
  assert.equal(findDraftLink(file.text.split("\n"), { start: 0, end: 1 }, plugin.settings), root + "/流转/派发/测试");
  const saved = await archiveConversation(plugin, { agent: "codex", sid: "test" }, { messages: [{ role: "user", text: "问题" }] });
  assert(saved.path.startsWith(root + "/归档/对话/"));
  assert(showcasePath("zh", plugin.settings).startsWith(root + "/"));
  assert(buildWorkbenchNote({ memoryDir: plugin.dreaming.dir }).includes(root + "/记忆.base"));
  assert(!nodes.has("Agent Deck"));
});

test("自定义记忆库恰好与新默认路径相同，再次切换仍保留独立配置", async () => {
  const dir = root + "/记忆";
  const { plugin, nodes, add } = fixture({ dream: { dir, store: "files" } });
  add(dir + "/手写.md", "独立记忆");
  add("Agent Deck/长期记忆.md", "概览");
  await migrateDataDirectory(plugin, root);
  plugin.settings = normalizeLoadedSettings(JSON.parse(JSON.stringify(plugin.settings))).settings;
  await migrateDataDirectory(plugin, "归档/助手");
  assert.equal(plugin.dreaming.dir, dir);
  assert.equal(nodes.get(dir + "/手写.md").text, "独立记忆");
  assert.equal(plugin.dreaming.memoryPath, "归档/助手/长期记忆.md");
});

test("自定义数据目录下的个人笔记留在原位，目录与文件冲突跳过，非 Markdown 产物跟随", async () => {
  const { plugin, nodes, add } = fixture({ dataDir: "资料" });
  add("资料/个人.md", "原文");
  add("资料/派发/草稿.md", "草稿");
  add("资料/locales/ja.json", "{}");
  add("资料/Exports/任务.html", "<p>导出</p>");
  add(root + "/派发", "文件");
  const { conflicts } = await migrateDataDirectory(plugin, root);
  assert.deepEqual(conflicts, ["资料/派发/草稿.md"]);
  assert.equal(nodes.get("资料/个人.md").text, "原文");
  assert.equal(nodes.get(root + "/派发").text, "文件");
  assert.equal(nodes.get(root + "/locales/ja.json").text, "{}");
  assert.equal(nodes.get(root + "/Exports/任务.html").text, "<p>导出</p>");
});

test("旧版或定制 Base 只迁移目录筛选，不改手写说明、同前缀路径和换行", async () => {
  const { plugin, nodes, add } = fixture();
  const custom = dir => [
    "filters:",
    "  and:",
    `    - 'file.inFolder("${dir}")'`,
    `    - '!file.inFolder("${dir}/archive")'`,
    `    - 'file.path != "${dir}/索引.md"'`,
    '    - file.inFolder("Agent Deck/记忆草稿")',
    "views:",
    "  - type: table",
    "    name: Agent Deck/记忆",
  ].join("\r\n");
  add("Agent Deck/记忆.base", custom("Agent Deck/记忆"));
  await migrateDataDirectory(plugin, root);
  assert.equal(nodes.get(root + "/记忆.base").text, custom(root + "/记忆"));
});

test("桌面适配器非递归 rm 返回 EISDIR 时仍能清空旧目录，未索引文件不受影响", async t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "agent-deck-clean-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  for (const keep of [false, true]) {
    const { plugin, add } = fixture();
    const source = path.join(base, "Agent Deck");
    fs.mkdirSync(path.join(source, "任务"), { recursive: true });
    if (keep) fs.writeFileSync(path.join(source, ".hidden"), "保留");
    add("Agent Deck/任务/迁移.md", "内容");
    const adapter = plugin.app.vault.adapter;
    adapter.getBasePath = () => base;
    adapter.rmdir = (dir, recursive) => fs.promises.rm(path.join(base, dir), { recursive });
    await migrateDataDirectory(plugin, root);
    assert(!fs.existsSync(path.join(source, "任务")));
    assert.equal(fs.existsSync(source), keep);
    if (keep) assert.equal(fs.readFileSync(path.join(source, ".hidden"), "utf8"), "保留");
  }
});

test("路径清单同时驱动迁移和生成文件隔离，独立目录的衍生文件跟随独立配置", async () => {
  const { resolveDataPaths, DEFAULT_PATHS, managedDataPaths } = await import("../src/data-paths.js");
  const { buildGeneratedMatchers, isGeneratedVaultFile } = await import("../src/context-core/note-hygiene.js");
  const { plugin, add, nodes } = fixture();
  const paths = resolveDataPaths({ dataDir: "资料\\AI 数据/" });
  assert.equal(paths.root, root);
  assert.equal(resolveDataPaths({ dataDir: "../外部" }).root, DEFAULT_PATHS.root);
  const custom = resolveDataPaths({ dataDir: root, dream: { dir: "独立/库", path: "概览.md", share: { dir: "共享" } }, doneArchivePath: "完成.md" });
  assert.deepEqual([custom.memoryIndex, custom.memoryProfile, custom.memoryBase, custom.memoryHealth, custom.overview, custom.sharedDir, custom.doneArchive],
    ["独立/库/索引.md", "独立/库/常驻画像.md", "独立/库.base", "独立/库-体检.md", "概览.md", "共享", "完成.md"]);
  const { dirs, files } = managedDataPaths(DEFAULT_PATHS);
  const samples = [...dirs.map(d => d + "/样本.md"), ...files, "Agent Deck/Welcome-test.md", "Agent Deck/功能示例-test.md"];
  for (const file of samples) add(file, "样本");
  assert.equal((await migrateDataDirectory(plugin, root)).moved, samples.length);
  const matchers = buildGeneratedMatchers({ dataDir: root });
  for (const file of samples) {
    const dest = root + file.slice(DEFAULT_PATHS.root.length);
    assert(nodes.has(dest), dest);
    assert(isGeneratedVaultFile(dest, "", matchers).isGenerated, dest);
    assert(isGeneratedVaultFile(file, "", matchers).isGenerated, file);
  }
  assert(!isGeneratedVaultFile(root + "/手写.md", "", matchers).isGenerated);
  assert(!isGeneratedVaultFile(root + "/归档/手写.md", "", matchers).isGenerated);
});

test("路径门禁拦截硬编码、模板、正则、拼接和绕过清单的路径，允许品牌文案和注释", async () => {
  const { checkDataPathBoundary } = await import("../scripts/lint-arch.mjs");
  for (const source of [
    'const p = "Agent Deck/新目录";', 'const p = `agent deck/${file}`;',
    'const p = "Agent Deck" + "/" + file;', 'const p = join("Agent Deck", "任务");',
    'const p = /^Agent Deck\\//i;', 'const p = "Agent Deck\\\\记忆";',
    'const p = settings.dataDir + "/新目录";', 'const p = `${paths.root}/Answers/${file}`;',
    'const p = path.join(settings.dataDir, "任务");', 'const dir = settings.dataDir; const p = dir + "/任务";',
    'const dir = "Agent Deck"; const p = path.join(dir, "任务");',
  ]) assert.equal(checkDataPathBoundary({ "ui/test.js": source }).length, 1, source);
  assert.deepEqual(checkDataPathBoundary({
    "data-paths.js": 'const p = "Agent Deck/任务";',
    "adapters/client.js": 'function read(dataDir) { return path.join(dataDir, "logs"); }',
    "ui/test.js": '// Agent Deck/任务\nconst title = "Agent Deck"; const p = paths.tasksDir + "/" + file;',
  }), []);
});

test("Windows 配置含 BOM、中文空格、重复分隔符和大写扩展名时，宿主与 CLI 读取同一位置", t => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad 中文路径 "));
  t.after(() => fs.rmSync(vault, { recursive: true, force: true }));
  const cfg = { dataDir: "资料\\\\AI 数据\\", dream: { store: "files", path: "独立\\概览.MD" } };
  const dir = path.join(vault, ".obsidian", "plugins", "agent-deck");
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "data.json"), "\uFEFF" + JSON.stringify(cfg, null, 2).replaceAll("\n", "\r\n"));
  assert.equal(memoryDirOf(vault), path.join(vault, root, "记忆"));
  assert.equal(sharedMemoryDirOf(vault), path.join(vault, root, "共享记忆"));
  const { plugin } = fixture(cfg);
  assert.equal(plugin.settings.dataDir, root);
  assert.equal(plugin.dreaming.memoryPath, "独立/概览.MD");
  assert.equal(plugin.dreaming.paths.overview, "独立/概览.MD");
  assert(proposeHandoff(vault, { taskRef: "windows", summary: "待审" }).relPath.startsWith(root + "/流转/交接/"));
  assert(!fs.existsSync(path.join(vault, "Agent Deck")));
});

test("不区分大小写的库按磁盘路径迁移，保留独立目录、同名冲突及反斜杠任务引用", async () => {
  const { plugin, add, nodes } = fixture({ dataDir: "agent deck", dream: {
    store: "files", dir: "AGENT DECK\\记忆", share: { dir: "agent deck\\Answers\\PRIVATE" },
  } });
  plugin.app.vault.adapter.insensitive = true;
  plugin.app.vault.getAllLoadedFiles = () => [...nodes.values()];
  add("Agent Deck/Answers/private/保留.md", "独立");
  add("Agent Deck/Answers/旧.md", "旧");
  add("资料/AI 数据/Answers/旧.MD", "新");
  add("Agent Deck/任务/One.md", "任务");
  add("Agent Deck/记忆/一.md", "记忆");
  add("Agent Deck/记忆.base", memoryBase("Agent Deck/记忆"));
  plugin.jobs.a = { path: "agent deck\\任务\\ONE.MD" };
  plugin.settings.taskBoardFiles = { "AGENT DECK\\任务\\one.md": true };
  const result = await migrateDataDirectory(plugin, "资料\\ai 数据");
  assert.equal(plugin.settings.dataDir, root);
  assert.equal(plugin.settings.dream.dir, root + "/记忆");
  assert.deepEqual(result.conflicts, ["Agent Deck/Answers/旧.md"]);
  assert.equal(nodes.get("Agent Deck/Answers/旧.md").text, "旧");
  assert.equal(nodes.get(root + "/Answers/旧.MD").text, "新");
  assert.equal(nodes.get("Agent Deck/Answers/private/保留.md").text, "独立");
  assert.equal(nodes.get(root + "/记忆.base").text, memoryBase(root + "/记忆"));
  assert.equal(plugin.jobs.a.path, root + "/任务/One.md");
  assert.equal(plugin.settings.taskBoardFiles[plugin.jobs.a.path], true);
  assert(!nodes.has("资料/ai 数据"));
});

test("区分大小写的库不合并名称不同的路径，Windows 根路径和设备名不能当库内目录", async () => {
  const { plugin, add, nodes } = fixture();
  plugin.app.vault.adapter.insensitive = false;
  add("agent deck/任务/a.md", "另一个目录");
  add("Agent Deck/任务/a.md", "待迁移");
  for (const bad of ["C:relative", "\\\\nas\\共享", "\\\\?\\C:\\库", "a/CON.txt", "a/COM¹", "a/尾点.", "a/CONOUT$", "a/CONIN$"]) {
    await assert.rejects(migrateDataDirectory(plugin, bad), undefined, bad);
  }
  await migrateDataDirectory(plugin, root);
  assert.equal(nodes.get("agent deck/任务/a.md").text, "另一个目录");
  assert.equal(nodes.get(root + "/任务/a.md").text, "待迁移");
});

test("Windows 大写扩展名的有效记忆、归档、共享和交接可读，保留文件不作为记忆", async t => {
  const { serializeMemoryFile } = await import("../src/memory/store.js");
  const { countArchivedMemories, loadMemories, findMemory } = await import("../src/context-core/memory-ops.js");
  const { isCaseInsensitiveFs } = await import("../src/context-core/config.js");
  const { plugin, add } = fixture({ dataDir: root });
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-case-"));
  t.after(() => fs.rmSync(vault, { recursive: true, force: true }));
  const put = (rel, text) => {
    fs.mkdirSync(path.dirname(path.join(vault, rel)), { recursive: true });
    fs.writeFileSync(path.join(vault, rel), text);
    add(rel, text);
  };
  put(".obsidian/plugins/agent-deck/data.json", JSON.stringify({ dataDir: root }));
  for (const rel of ["记忆/One.MD", "记忆/索引.MD", "记忆/LOG.md", "记忆/archive/Two.Md", "共享记忆/Share.MD"]) {
    put(root + "/" + rel, serializeMemoryFile({ id: "m-facade", kind: "fact", text: "仅用于验证大小写", state: "有效" }));
  }
  put(root + "/交接/Task.MD", "---\nstatus: proposed\ntask_ref: demo\n---\n待审核");
  assert.deepEqual(await plugin.dreaming.listEntryPaths(), [root + "/记忆/One.MD"]);
  assert.deepEqual(await plugin.dreaming.listArchivedPaths(), [root + "/记忆/archive/Two.Md"]);
  const { entries, dir } = loadMemories(vault, { includeArchived: true });
  assert.deepEqual(entries.map(e => e.name).sort(), ["One", "Two"]);
  assert.equal(countArchivedMemories(vault), 1);
  assert.equal(findMemory(entries, dir, "archive\\Two.Md")?.name, "Two");
  if (isCaseInsensitiveFs(dir)) assert.equal(findMemory(entries, dir, "资料\\ai 数据\\记忆\\ONE.md")?.name, "One");
  assert.equal(loadMemories(vault, { scope: "shared" }).entries.length, 0, "不读取未发布副本");
  put(root + "/记忆/Published.MD", serializeMemoryFile({ id: "m-abc", kind: "fact", text: "公开的大写扩展名", scope: "shared" }));
  const { publishSharedMemory } = await import("../src/context-core/shared-memory.js");
  publishSharedMemory(vault);
  assert.equal(loadMemories(vault, { scope: "shared" }).entries[0]?.name, "Published");
  assert.equal(listHandoffProposals(vault).length, 1);
});

test("磁盘忽略大小写但宿主索引精确匹配时，可直接读取旧记忆并更新同一文件", async () => {
  const { plugin, add, nodes } = fixture({ dataDir: "资料/ai 数据", dream: { store: "files", path: "资料\\AI 数据\\概览.md" } });
  const vault = plugin.app.vault;
  vault.adapter.insensitive = true;
  vault.getAbstractFileByPathInsensitive = p => [...nodes.values()].find(n => n.path.toLowerCase() === p.toLowerCase());
  add(root + "/记忆/One.MD", "已存记忆");
  add(root + "/概览.MD", "原概览");
  const dream = plugin.dreaming;
  assert.deepEqual(await dream.listEntryPaths(), [root + "/记忆/One.MD"]);
  assert(dream.isEntryPath(root + "/记忆/One.MD"));
  assert.equal(await dream.read(dream.memoryPath), "原概览");
  await dream.write(dream.memoryPath, "更新概览");
  assert.equal(nodes.get(root + "/概览.MD").text, "更新概览");
  assert(!nodes.has(root + "/概览.md"));
  vault.adapter.insensitive = false;
  assert.deepEqual(await dream.listEntryPaths(), []);
  assert.equal(await dream.read(dream.memoryPath), "");
});

test("切换冲突后刷新两次仍保留同名手写索引、画像及手改投影", async () => {
  const { plugin, add, nodes } = fixture();
  await plugin.dreaming.syncOverview();
  for (const name of ["索引", "常驻画像"]) add(root + "/记忆/" + name + ".md", "保留手写");
  const result = await migrateDataDirectory(plugin, root);
  assert.equal(result.conflicts.length, 2);
  for (let i = 0; i < 2; i++) await plugin.dreaming.syncOverview();
  for (const name of ["索引", "常驻画像"]) assert.equal(nodes.get(root + "/记忆/" + name + ".md").text, "保留手写");
  const fresh = fixture();
  await fresh.plugin.dreaming.syncOverview();
  const index = fresh.nodes.get("Agent Deck/记忆/索引.md");
  index.text += "新增手写";
  await fresh.plugin.dreaming.syncOverview();
  assert(index.text.endsWith("新增手写"));
});

test("配置最终保存失败后重开 SQLite，任务引用随文件一起回退", async t => {
  const { initLocalStateDb, savePluginSettings } = await loadPluginBundle("export { initLocalStateDb, savePluginSettings } from './src/host/scan-coordinator.js';");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-rollback-"));
  t.after(() => fs.rmSync(dir,{ recursive:true, force:true }));
  const {plugin,add,nodes} = fixture();
  const original = "Agent Deck/任务/T.md";
  add(original,"原文");
  const opts = { vaultPath: dir, _stateDbPath: path.join(dir,"state.sqlite"), agentEnabled:()=>true };
  Object.assign(plugin,opts);
  plugin.settings.jobs = { t: {path:original} };
  const db = initLocalStateDb(plugin,plugin.settings);
  let persisted;
  plugin.saveData = async data => {
    if(data.dataDir===root) throw new Error("配置失败");
    persisted=structuredClone(data);
  };
  plugin.saveSettings = options => savePluginSettings(plugin, options);
  try { await assert.rejects(migrateDataDirectory(plugin,root),/配置失败/); } finally { db.close(); }
  const reboot = {...opts,settings:normalizeLoadedSettings(persisted).settings};
  const db2 = initLocalStateDb(reboot,persisted);
  try {
    assert.equal(reboot.jobs.t.path,original);
    assert(nodes.has(reboot.jobs.t.path));
    assert.equal(reboot.settings.dataDir,"Agent Deck");
  } finally { db2.close(); }
});

test("中断重启不自动搬文件，点击继续后修复此前已搬任务与概览状态", async () => {
  const {plugin,add,nodes}=fixture();
  const task="Agent Deck/任务/A.md";
  const overview="Agent Deck/长期记忆.md";
  add(task,"任务"); add(overview,"概览");
  plugin.jobs.t={path:task};
  const state={processed:["key"],index:{},rejected:[{id:"m-old"}]};
  plugin.settings.dream.states={[overview]:state};
  let checkpoint;
  plugin.saveSettings=async()=>{if(plugin.settings.dataMigration) checkpoint=structuredClone(plugin.settings)};
  const rename=plugin.app.fileManager.renameFile;
  plugin.app.fileManager.renameFile=async(file,to)=>{
    if(file.path===overview || to===task) throw new Error("模拟中断");
    return rename(file,to);
  };
  await assert.rejects(migrateDataDirectory(plugin,root));
  assert.equal(checkpoint?.dataMigration.to,root);
  plugin.settings=normalizeLoadedSettings(checkpoint).settings;
  assert.equal(plugin.settings.dataDir,"Agent Deck");
  assert(nodes.has(overview));
  assert(nodes.has(root+"/任务/A.md"));
  plugin.app.fileManager.renameFile=rename;
  await migrateDataDirectory(plugin,root);
  assert.equal(plugin.jobs.t.path,root+"/任务/A.md");
  assert.deepEqual(plugin.settings.dream.states[root+"/长期记忆.md"],state);
  assert(!plugin.settings.dream.states[overview]);
  assert(!plugin.settings.dataMigration);
});

test("旧自定义目录冲突项多次切换后仍隔离，个人笔记和同名目录子项可见", async t=>{
  const {plugin,add}=fixture({dataDir:"A"});
  const v=fs.mkdtempSync(path.join(os.tmpdir(),"ad-left-"));
  t.after(()=>fs.rmSync(v,{recursive:true,force:true}));
  const put=(p,text)=>{fs.mkdirSync(path.dirname(path.join(v,p)),{recursive:true});fs.writeFileSync(path.join(v,p),text)};
  const ref="A/Answers/旧.md";
  add(ref,"原回答");add("B/Answers/旧.md","同名");put(ref,"原回答");
  put("A/个人.md","手写");
  put("资料.md","- 📄 [[Library/Answers/研究]]\n  - 手写一\n- 📄 [[C/Answers/测试]]\n  - 生成二\n- 📄 [[Agent Deck/Answers/测试]]\n  - 生成三");
  for(const dataDir of ["B","C"]) {
    await migrateDataDirectory(plugin,dataDir);
    put(".obsidian/plugins/agent-deck/data.json",JSON.stringify(plugin.settings));
    assert(vaultRead(v,ref).blockedGenerated);
    assert(vaultRead(v,"A/个人.md").ok);
  }
  const result=JSON.stringify(vaultRead(v,"资料.md"));
  assert.match(result,/手写一/);
  assert.doesNotMatch(result,/生成二|生成三/);
});

test("派发草稿遵循磁盘大小写，保留原始扩展名，发送和归档使用同一文件",async()=>{
  const {findDraftLink,readDelegationDraft}=await loadPluginBundle('export {findDraftLink,readDelegationDraft} from "./src/delegation/payload.js";');
  const {plugin,add,nodes}=fixture({dataDir:"My"});
  const vault=plugin.app.vault;
  vault.adapter.insensitive=true;
  vault.getAbstractFileByPathInsensitive=p=>[...nodes.values()].find(f=>f.path.toLowerCase()===p.toLowerCase());
  const file=add("my/派发/Test.MD","---\nstatus: draft\n---\n\n用户草稿");
  const lines=["- 📝 [[my/派发/Test.MD]]"];
  const link=()=>findDraftLink(lines,{start:0,end:0},plugin.settings,vault);
  assert(link());
  const item=await readDelegationDraft({plugin},link(),null,{consume:false});
  assert.equal(item?.body,"用户草稿");
  assert.equal(item.path,file.path);
  await readDelegationDraft({plugin},item.path,null,{expectedRaw:item.raw});
  assert.match(file.text,/status: dispatched/);
  vault.adapter.insensitive=false;
  assert.equal(link(),"");
});

test("迁移仅跟随已搬概览的整理进度，保留拒绝记录和目标独立状态", async () => {
  const {plugin,add}=fixture();
  const from=plugin.dreaming.memoryPath, to=root+"/长期记忆.md";
  add(from,"概览");
  plugin.settings.dream.states={[from]:{processed:["A"],index:{},rejected:[{id:"m-a"}]},[to]:{processed:["B"],index:{},rejected:[]}};
  await migrateDataDirectory(plugin,root);
  const states=plugin.settings.dream.states;
  assert.deepEqual(new Set(states[to].processed),new Set(["A","B"]));
  assert.equal(states[to].rejected[0].id,"m-a");
  assert(!states[from]);

  plugin.settings = normalizeLoadedSettings(structuredClone(plugin.settings)).settings;
  const restarted = new Dreaming(plugin);
  restarted.collect = async () => new Map(["A", "B", "C"].map(key => [key, { key, path: "个人.md", text: key }]));
  let sent;
  restarted.analyzeMemoryBatchDetailed = async (sources, { rejected }) => {
    sent = { keys: [...sources.keys()], rejected: rejected.map(item => item.id) };
    return { memories: [], dropped: [] };
  };
  plugin.notice = message => assert.fail(message);
  await restarted.run(false);
  assert.deepEqual(sent, { keys: ["C"], rejected: ["m-a"] });
});

test("手写 Answers 和派发链接不误屏蔽，默认及指定目录仍屏蔽",async()=>{
  const {aiGeneratedLineIndices}=await import("../src/context-core/note-hygiene.js");
  const lines=["- 📄 [[Library/Answers/研究]]","  - 手写","- 📝 [[Library/派发/研究]]","- 📄 [[C/Answers/测试]]","- 📄 [[Agent Deck/Answers/测试]]"];
  assert.deepEqual([...aiGeneratedLineIndices(lines,{dataDir:"C"})],[3,4]);
});

test("待续迁时不重建旧概览，已移到新目录的文件也不进入普通检索", async t => {
  const dataMigration = { from: "A", to: "B", files: ["A/Answers/已移.md"] };
  const { plugin, nodes } = fixture({ dataDir: "A", dataMigration, dream: { store: "files", enabled: true } });
  const v = fs.mkdtempSync(path.join(os.tmpdir(), "ad-pending-"));
  t.after(() => fs.rmSync(v, { recursive: true, force: true }));
  for (const [p, text] of [
    ["B/Answers/已移.md", "回答"], ["B/私人笔记.md", "个人"],
    [".obsidian/plugins/agent-deck/data.json", JSON.stringify(plugin.settings)],
  ]) {
    fs.mkdirSync(path.dirname(path.join(v, p)), { recursive: true });
    fs.writeFileSync(path.join(v, p), text);
  }
  assert(vaultRead(v, "B/Answers/已移.md").blockedGenerated);
  assert(vaultRead(v, "B/私人笔记.md").ok);
  let runs = 0;
  plugin.dreaming.run = async () => runs++;
  await plugin.dreaming.tick();
  await plugin.dreaming.syncOverview();
  assert.equal(runs, 0);
  assert.equal(nodes.size, 0);
});

test("resolveDataPaths rejects unsafe Windows overrides, isDemoFile blocks backslash paths, and removeEmptyVaultDir retries EBUSY", async () => {
  const { isDemoFile, resolveDataPaths, DEFAULT_PATHS } = await import("../src/data-paths.js");
  const { normalizeDataDir, removeEmptyVaultDir } = await import("../src/infra/platform.js");

  assert.equal(normalizeDataDir("/Agent Deck"), "");
  assert.equal(normalizeDataDir("\\Agent Deck"), "");
  const clean = resolveDataPaths({
    dataDir: "/Agent Deck",
    dream: { dir: "\\Agent Deck\\记忆", path: "CON.md", share: { dir: "../outside" } },
    doneArchivePath: "C:\\bad.md",
  });
  assert.equal(clean.root, DEFAULT_PATHS.root);
  assert.equal(clean.memoryDir, "Agent Deck/记忆");
  assert.equal(clean.overview, DEFAULT_PATHS.overview);
  assert.equal(clean.sharedDir, DEFAULT_PATHS.sharedDir);
  assert.equal(clean.doneArchive, DEFAULT_PATHS.doneArchive);
  assert.equal(isDemoFile("sub\\Welcome-1.27.0.md"), false);
  assert.equal(isDemoFile("Welcome-1.27.0.md"), true);

  let attempts = 0;
  const fakeBase = path.resolve(os.tmpdir(), "ad-rmdir-base");
  await removeEmptyVaultDir(fakeBase, "empty", null, {
    delayMs: 1,
    rmdir: async () => {
      attempts += 1;
      if (attempts < 3) {
        const err = new Error("busy");
        err.code = "EBUSY";
        throw err;
      }
    },
  });
  assert.equal(attempts, 3);
});

test("consolidateDataLayout migrates legacy flat dirs into 3-bucket layout with 归档/ first, updates refs, and skips conflicts", async () => {
  const { plugin, nodes, add } = fixture({ doneArchivePath: "Agent Deck/done/已完成任务.md" });
  add("Agent Deck/done/已完成任务.md", "done-body");
  add("Agent Deck/Answers/a1.md", "ans");
  add("Agent Deck/Conversations/c1.md", "conv");
  add("Agent Deck/工作日志/2026-12-06.md", "log");
  add("Agent Deck/派发/d1.md", "draft");
  add("Agent Deck/任务/t1.md", "task");
  add("Agent Deck/交接/h1.md", "handoff");
  add("Agent Deck/共享记忆/s1.md", "shared");
  add("Agent Deck/归档/对话/a1.md", "keep-existing");
  add("Agent Deck/Exports");
  plugin.jobs.j1 = { path: "Agent Deck/任务/t1.md", payloadPath: "Agent Deck/派发/d1.md" };
  plugin.settings.taskBoardFiles = { "Agent Deck/任务/t1.md": true };
  plugin.settings.taskBindings = { j1: { path: "Agent Deck/任务/t1.md" } };

  assert.equal(hasLegacyDataLayout(plugin.app, plugin.settings), true);
  const { moved, conflicts } = await consolidateDataLayout(plugin);
  assert.equal(moved, 6);
  assert.deepEqual(conflicts, ["Agent Deck/Answers/a1.md"]);
  assert.equal(plugin.settings.doneArchivePath, "Agent Deck/归档/已完成任务.md");
  assert.equal(nodes.get("Agent Deck/归档/已完成任务.md").text, "done-body");
  assert.equal(nodes.get("Agent Deck/归档/对话/c1.md").text, "conv");
  assert.equal(nodes.get("Agent Deck/归档/对话/a1.md").text, "keep-existing");
  assert.equal(nodes.get("Agent Deck/Answers/a1.md").text, "ans");
  assert.equal(nodes.get("Agent Deck/归档/工作日志/2026-12-06.md").text, "log");
  assert.equal(nodes.get("Agent Deck/流转/派发/d1.md").text, "draft");
  assert.equal(nodes.get("Agent Deck/流转/任务/t1.md").text, "task");
  assert.equal(nodes.get("Agent Deck/流转/交接/h1.md").text, "handoff");
  assert.equal(nodes.get("Agent Deck/共享记忆/s1.md").text, "shared");
  assert.equal(plugin.jobs.j1.path, "Agent Deck/流转/任务/t1.md");
  assert.equal(plugin.jobs.j1.payloadPath, "Agent Deck/流转/派发/d1.md");
  assert.equal(plugin.settings.taskBoardFiles["Agent Deck/流转/任务/t1.md"], true);
  assert.equal(plugin.settings.taskBindings.j1.path, "Agent Deck/流转/任务/t1.md");
  assert.equal(nodes.has("Agent Deck/Exports"), false);
  assert.equal(nodes.has("Agent Deck/done"), false);
});

test("consolidateDataLayout rolls back moved files and pointers when saveSettings fails", async () => {
  const { plugin, nodes, add } = fixture({ doneArchivePath: "Agent Deck/done/已完成任务.md" });
  add("Agent Deck/done/已完成任务.md", "done-body");
  add("Agent Deck/派发/d1.md", "draft");
  plugin.saveSettings = async () => { throw new Error("disk full"); };
  await assert.rejects(consolidateDataLayout(plugin), /disk full/);
  assert.equal(plugin.settings.doneArchivePath, "Agent Deck/done/已完成任务.md");
  assert.equal(nodes.get("Agent Deck/done/已完成任务.md").text, "done-body");
  assert.equal(nodes.get("Agent Deck/派发/d1.md").text, "draft");
  assert.equal(nodes.has("Agent Deck/归档"), false);
});

test("consolidateDataLayout keeps doneArchivePath unchanged when legacy doneArchive conflicts with destination", async () => {
  const { plugin, nodes, add } = fixture({ doneArchivePath: "Agent Deck/done/已完成任务.md" });
  add("Agent Deck/done/已完成任务.md", "legacy-done");
  add("Agent Deck/归档/已完成任务.md", "existing-done");
  const { moved, conflicts } = await consolidateDataLayout(plugin);
  assert.equal(moved, 0);
  assert.deepEqual(conflicts, ["Agent Deck/done/已完成任务.md"]);
  assert.equal(plugin.settings.doneArchivePath, "Agent Deck/done/已完成任务.md");
  assert.equal(nodes.get("Agent Deck/done/已完成任务.md").text, "legacy-done");
  assert.equal(nodes.get("Agent Deck/归档/已完成任务.md").text, "existing-done");
});
