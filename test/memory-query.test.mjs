// Consolidated test suite: memory-query.test.mjs

// --- merged from memory-query.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { execFileSync, spawnSync } = await import('node:child_process');
const { loadMemories,
  searchMemories,
  recentMemories,
  findMemory,
  memoryDirOf,
  resolveVault,
  parseMemory,
  neighborsOf,
  inDateRange,
  run } = await import('../scripts/memory-query.mjs');

const SCRIPT = path.join(import.meta.dirname, "..", "scripts", "memory-query.mjs");

// 造一个库：.obsidian 存在 + 记忆目录里三条记忆（两条同词、一条无关）。
function makeVault({ dreamDir = "Agent Deck/记忆" } = {}) {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-mem-"));
  fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts"), { recursive: true });
  fs.writeFileSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"), JSON.stringify({ settings: { dream: { dir: dreamDir } } }));
  const dir = path.join(vault, dreamDir);
  fs.mkdirSync(dir, { recursive: true });
  const write = (name, body) => fs.writeFileSync(path.join(dir, name), body);
  write(
    "2026-11-17-a.md",
    [
      "---",
      'id: m-a',
      'title: "在 RAG 系统中设置拒答门槛，避免无谓的生成开销。"',
      "kind: lesson",
      "type: 项目经验",
      "state: 有效",
      "date: 2026-11-17",
      "sources:",
      '  - "[[日记/2026_11_06#^mem-730d323d]]（用户日志，第 32 行）；原文：设置拒答门槛"',
      "---",
      "",
      "在 RAG 系统中设置拒答门槛，避免无谓的生成开销。",
      "",
    ].join("\n"),
  );
  write(
    "2026-11-17-b.md",
    [
      "---",
      "id: m-b",
      'title: "拒答门槛要配合重排打分。"',
      "kind: pattern",
      "type: 待验证规律",
      "state: 有效",
      "date: 2026-11-17",
      "sources:",
      '  - "[[日记/2026_11_04#^mem-216bc861]]"',
      "---",
      "",
      "拒答门槛要配合重排打分。",
      "",
    ].join("\n"),
  );
  write(
    "2026-11-16-c.md",
    ["---", "id: m-c", 'title: "已拒绝的老结论。"', "kind: fact", "type: 事实", "state: 已拒绝", "date: 2026-11-16", "---", "", "关于拒答门槛的老结论。", ""].join("\n"),
  );
  write(
    "2026-11-18-e.md",
    [
      "---",
      "id: m-e",
      'title: "拒答门槛改成按场景分档，不再一刀切。"',
      "kind: preference",
      "type: 偏好",
      "state: 有效",
      "date: 2026-11-18",
      "supersedes:",
      '  - "m-a"',
      "sources:",
      '  - "[[日记/2026_11_06#^mem-730d323d]]"',
      "---",
      "",
      "拒答门槛改成按场景分档，不再一刀切。",
      "",
    ].join("\n"),
  );
  fs.mkdirSync(path.join(vault, "日记"), { recursive: true });
  fs.writeFileSync(path.join(vault, "日记/2026_11_06.md"), "- 原文一行 ^mem-730d323d\n");
  write(
    "2026-11-15-d.md",
    ["---", "id: m-d", 'title: "无关的一条。"', "kind: preference", "type: 偏好", "state: 有效", "date: 2026-11-15", "---", "", "无关的一条。", ""].join("\n"),
  );
  return vault;
}

test("解析：只认带 kind + 正文的条目，来源里能挑出可跳转的 [[…#^mem-…]]", () => {
  const vault = makeVault();
  const { dir, entries } = loadMemories(vault);
  assert.equal(entries.length, 5, "五条都被解析出来");
  const a = entries.find((e) => e.name === "2026-11-17-a");
  assert.equal(a.type, "项目经验");
  assert.equal(a.state, "有效");
  assert.ok(a.sources[0].startsWith("[[日记/2026_11_06#^mem-730d323d]]"));
  assert.ok(findMemory(entries, dir, "2026-11-17-a"));
  assert.ok(findMemory(entries, dir, "2026-11-17-a.md"), "带 .md 也能读");
  assert.equal(findMemory(entries, dir, "../../etc/passwd"), null, "不许越界读");
});

test("打分与排序：命中多的在前，同分按日期，已拒绝的不进搜索池", () => {
  const { entries } = loadMemories(makeVault());
  const pool = entries.filter((e) => e.state === "有效");
  const hits = searchMemories(pool, "拒答 门槛");
  assert.deepEqual(hits.map((h) => h.entry.name), ["2026-11-18-e", "2026-11-17-a", "2026-11-17-b"], "命中数优先，同分按日期由新到旧");
  assert.deepEqual(hits[0].why.sort(), ["拒答", "门槛"].sort(), "命中的词就是 why");
  assert.ok(hits.every((h) => h.entry.state === "有效"), "已拒绝的条目不出现在结果里");
});

test("预算：--k 限制条数，中文二元组噪声不够一半命中时返回空", () => {
  const { entries } = loadMemories(makeVault());
  const pool = entries.filter((e) => e.state === "有效");
  assert.equal(searchMemories(pool, "拒答 门槛", 1).length, 1, "--k 只留一条");
  assert.equal(searchMemories(pool, "拒答", 5).length, 3, "单个词也算命中（门槛按 1 算）；已拒绝的不在池子里");
  assert.deepEqual(searchMemories(pool, "完全不存在的词xyzzy"), [], "只撞上一两个二元组不算命中");
  assert.deepEqual(searchMemories(pool, ""), [], "空查询不猜");
});

test("recent：按日期倒序，只取有效条目并受 n 限制", () => {
  const { entries } = loadMemories(makeVault());
  const pool = entries.filter((e) => e.state === "有效");
  const list = recentMemories(pool, 2);
  assert.equal(list.length, 2);
  assert.deepEqual(list.map((e) => e.name), ["2026-11-18-e", "2026-11-17-a"]);
  assert.ok(!recentMemories(pool, 10).some((e) => e.state !== "有效"));
});

test("库根与记忆目录：向上找 .obsidian；目录跟随设置 dream.dir", () => {
  const vault = makeVault({ dreamDir: "自定义/记忆库" });
  const start = path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts");
  assert.equal(resolveVault(start), vault, "从插件目录向上四层找到库根");
  assert.equal(memoryDirOf(vault), path.join(vault, "自定义/记忆库"), "读得到设置里的目录");
  assert.equal(loadMemories(vault).entries.length, 5, "换目录也能读到");
});

test("CLI 三个动词与退出码（真跑进程）", () => {
  const vault = makeVault();
  const out = (args) => execFileSync(process.execPath, [SCRIPT, ...args, "--vault", vault], { encoding: "utf8" });

  const found = out(["search", "拒答 门槛", "--k", "1"]);
  assert.match(found, /^1\. 2026-11-18 \[/);
  assert.match(found, /命中：/);
  assert.match(found, /来源：\[\[日记\/2026_11_06#\^mem-730d323d\]\]/);

  const none = out(["search", "完全不存在的词xyzzy"]);
  assert.match(none, /没有匹配/);

  const recent = out(["recent", "1"]);
  assert.match(recent, /^1\. /);

  const read = out(["read", "2026-11-17-a"]);
  assert.match(read, /正文：/);
  assert.match(read, /^来源：$/m);

  assert.throws(() => out(["read", "../../etc/passwd"]), /找不到记忆/);
  assert.throws(() => out(["读", "x"]), /不认识的动词/);
});

test("run() 在没有库根时给出可诊断的错误，不漏成空结果", () => {
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), "ad-novault-"));
  const res = run(["recent"], { start: empty });
  assert.equal(res.code, 2);
  assert.match(res.out, /找不到库根/);
});

test("parseMemory 对缺 frontmatter / 缺正文的条目返回 null 而不是半条数据", () => {
  assert.equal(parseMemory("没有 frontmatter 的正文"), null);
  assert.equal(parseMemory("---\nkind: fact\n---\n"), null);
  assert.equal(parseMemory("---\nkind: fact\n---\n\n"), null);
});

test("取代链：新条目标出取代了谁，旧条目标出被谁取代（偏好变了要看得到新旧）", () => {
  const vault = makeVault();
  const out = (args) => execFileSync(process.execPath, [SCRIPT, ...args, "--vault", vault], { encoding: "utf8" });
  const found = out(["search", "拒答 门槛"]);
  assert.match(found, /取代：\[\[2026-11-17-a\]\]（2026-11-17）/, "新条目要写清取代了哪条");
  assert.match(found, /已被取代：\[\[2026-11-18-e\]\]（2026-11-18）/, "旧条目要写清被谁取代");

  const read = out(["read", "2026-11-18-e"]);
  assert.match(read, /取代：\[\[2026-11-17-a\]\]/);
});

test("时间过滤：--since / --until 只留区间内的记忆，并说明排除了几条", () => {
  const vault = makeVault();
  const out = (args) => execFileSync(process.execPath, [SCRIPT, ...args, "--vault", vault], { encoding: "utf8" });
  const onlyNew = out(["search", "拒答 门槛", "--since", "2026-11-18"]);
  assert.match(onlyNew, /2026-11-18/);
  assert.ok(!onlyNew.includes("2026-11-17 ["), "17 号的条目被排除");

  const old = out(["search", "拒答 门槛", "--until", "2026-11-16"]);
  assert.match(old, /没有匹配/, "16 号及以前没有讲拒答门槛的（11-15 那条无关）");
  assert.match(old, /不在区间或无日期/);

  const beforeAll = out(["search", "拒答 门槛", "--until", "2026-11-14"]);
  assert.match(beforeAll, /没有匹配/);

  const recentOld = out(["recent", "2", "--until", "2026-11-14"]);
  assert.match(recentOld, /这段时间里没有记忆/);

  assert.throws(() => out(["search", "拒答", "--since", "2026/11/01"]), /YYYY-MM-DD/);
  assert.throws(() => out(["search", "拒答", "--since", "2026-11-18", "--until", "2026-11-01"]), /比 --until 晚/);
});

test("图检索一跳：同源记忆与能打开的原文都列出来，打不开的链接不编路径", () => {
  const vault = makeVault();
  const { entries } = loadMemories(vault);
  const e = entries.find((x) => x.name === "2026-11-18-e");
  const near = neighborsOf(entries.filter((x) => x.state === "有效"), e, { vault, limit: 2 });
  assert.ok(near.coCitation.some((c) => c.entry.name === "2026-11-17-a"), "同引日记的那条要算作同源");
  assert.equal(near.notes.length, 1);
  assert.ok(near.notes[0].endsWith(path.join("日记", "2026_11_06.md")), "来源笔记给绝对路径");

  const out = execFileSync(process.execPath, [SCRIPT, "search", "拒答 门槛", "--vault", vault], { encoding: "utf8" });
  assert.match(out, /邻接：同源 \[\[2026-11-17-a\]\]（同引 日记\/2026_11_06）/);
  assert.match(out, /原文 .*日记[\\/]2026_11_06\.md/);
});

test("inDateRange：没日期的条目不参与时间过滤", () => {
  assert.equal(inDateRange({ date: "2026-11-17" }, { since: "2026-11-17" }), true);
  assert.equal(inDateRange({ date: "2026-11-17" }, { until: "2026-11-16" }), false);
  assert.equal(inDateRange({ date: "" }, { since: "2026-11-01" }), false);
  assert.equal(inDateRange({ date: "" }, {}), true);
});

test("隐私闸门：memory-query 跳过 private:true 记忆并屏蔽 excludedDirs 原文路径", () => {
  const vault = makeVault();
  fs.writeFileSync(
    path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"),
    JSON.stringify({ settings: { dream: { dir: "Agent Deck/记忆" }, delegate: { excludedDirs: ["私密日记"] } } }),
  );
  fs.writeFileSync(
    path.join(vault, "Agent Deck/记忆/2026-11-19-secret.md"),
    ["---", "id: m-secret", 'title: "私密拒答门槛配置"', "kind: fact", "state: 有效", "private: true", "date: 2026-11-19", "---", "", "私密拒答门槛配置", ""].join("\n"),
  );
  fs.mkdirSync(path.join(vault, "私密日记"), { recursive: true });
  fs.writeFileSync(path.join(vault, "私密日记/2026_11_19.md"), "- 私密原文\n");
  fs.writeFileSync(
    path.join(vault, "Agent Deck/记忆/2026-11-19-ref-secret.md"),
    ["---", "id: m-ref", 'title: "引用私密日记的公开总结"', "kind: lesson", "state: 有效", "date: 2026-11-19", "sources:", '  - "[[私密日记/2026_11_19]]"', "---", "", "引用私密日记的公开总结", ""].join("\n"),
  );
  const { entries } = loadMemories(vault);
  assert.ok(!entries.some((e) => e.id === "m-secret"), "private:true 记忆不被加载");
  const out = execFileSync(process.execPath, [SCRIPT, "search", "拒答 门槛", "--vault", vault], { encoding: "utf8" });
  assert.ok(!out.includes("私密拒答门槛配置"), "private:true 记忆不出现在搜索结果");
  const refEntry = entries.find((e) => e.id === "m-ref");
  assert.equal(neighborsOf(entries, refEntry, { vault }).notes.length, 0, "excludedDirs 原文不给绝对路径");
});

test("真实顶层 data.json（无 settings 包裹）同样读取自定义 dream.dir 与 excludedDirs，且支持 A股/多词召回与 index/stats", () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-topcfg-"));
  try {
    fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts"), { recursive: true });
    fs.writeFileSync(
      path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"),
      JSON.stringify({ dream: { dir: "自定义记忆" }, delegate: { excludedDirs: ["机密"] } }),
    );
    fs.mkdirSync(path.join(vault, "自定义记忆"), { recursive: true });
    fs.mkdirSync(path.join(vault, "机密"), { recursive: true });
    fs.writeFileSync(path.join(vault, "机密/a.md"), "- 机密原话");
    fs.writeFileSync(
      path.join(vault, "自定义记忆/2026-11-20-stock.md"),
      ["---", "id: m-a", 'title: "用户在 A 股投资中偏向科技股"', "kind: preference", "state: 有效", "verified: true", "date: 2026-11-20", "sources:", '  - "[[机密/a]]"', "---", "", "用户在 A 股投资中偏向科技股", ""].join("\n"),
    );
    fs.writeFileSync(
      path.join(vault, "自定义记忆/2026-11-21-demo.md"),
      ["---", "id: m-b", 'title: "录制 demo 前应先核对最新交互逻辑"', "kind: lesson", "project: agent-deck", "state: 有效", "date: 2026-11-21", "---", "", "录制 demo 前应先核对最新交互逻辑", ""].join("\n"),
    );
    const { entries } = loadMemories(vault);
    assert.equal(entries.length, 2);
    assert.equal(neighborsOf(entries, entries[0], { vault }).notes.length, 0, "顶层 delegate.excludedDirs 生效");

    const stockOut = run(["search", "A股 投资偏好", "--vault", vault]);
    assert.equal(stockOut.code, 0);
    assert.match(stockOut.out, /A 股投资/);

    const demoOut = run(["search", "如何录制 demo 视频", "--vault", vault]);
    assert.equal(demoOut.code, 0);
    assert.match(demoOut.out, /demo/);

    const idxOut = run(["index", "--project", "agent-deck", "--vault", vault]);
    assert.equal(idxOut.code, 0);
    assert.match(idxOut.out, /agent-deck/);
    assert.ok(!idxOut.out.includes("A 股投资"));

    const statsOut = run(["stats", "--vault", vault]);
    assert.equal(statsOut.code, 0);
    assert.match(statsOut.out, /已确认 1\/2/);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test("OKF 元数据筛选（--trust / --include-stale）、superseded_by 与 log.md 排除", async () => {
  const { ASSET_VERSION } = await import("../scripts/memory-query.mjs");
  const { MEMORY_QUERY_ASSET_VERSION } = await import("../src/constants.js");
  assert.equal(ASSET_VERSION, MEMORY_QUERY_ASSET_VERSION);

  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-okf-cli-"));
  try {
    fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
    fs.writeFileSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"), JSON.stringify({ dream: { dir: "Agent Deck/记忆" } }));
    const dir = path.join(vault, "Agent Deck", "记忆");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, "log.md"), "# 记忆变更日志\n\n## 2026-11-26\n- **Creation**：打包构建日志\n");
    fs.writeFileSync(
      path.join(dir, "2026-11-20-human.md"),
      "---\nid: m-h\ntitle: \"打包构建需保留 external\"\nkind: lesson\nstate: 有效\nstatus: active\nverified: true\nprovenance: user-log\ndate: 2026-11-20\n---\n\n打包构建需保留 external\n",
    );
    fs.writeFileSync(
      path.join(dir, "2026-11-21-ai.md"),
      "---\nid: m-ai\ntitle: \"AI 记录建议换用新的打包工具\"\nkind: lesson\nstate: 有效\nstatus: active\nprovenance: ai-log\ndate: 2026-11-21\n---\n\nAI 记录建议换用新的打包工具\n",
    );
    fs.writeFileSync(
      path.join(dir, "2020-01-01-stale.md"),
      "---\nid: m-old\ntitle: \"2020 年旧打包配置方案\"\nkind: lesson\nstate: 有效\nstale_after: 2020-01-01\nsuperseded_by: m-h\ndate: 2020-01-01\n---\n\n2020 年旧打包配置方案\n",
    );

    const defOut = run(["search", "打包", "--vault", vault]);
    assert.equal(defOut.code, 0);
    assert.ok(!defOut.out.includes("2020 年旧打包配置方案"), "过期条目默认不召回");
    assert.ok(!defOut.out.includes("打包构建日志"), "log.md 不得进入记忆列表");
    assert.match(defOut.out, /\[AI提炼·未确认\]/);

    const humanOut = run(["search", "打包", "--trust", "human", "--vault", vault]);
    assert.match(humanOut.out, /保留 external/);
    assert.ok(!humanOut.out.includes("AI 记录建议"));

    const staleOut = run(["search", "旧打包", "--include-stale", "--vault", vault]);
    assert.match(staleOut.out, /\[已过复核期\]/);
    assert.match(staleOut.out, /已被取代：\[\[2026-11-20-human\]\]/);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test("graph 子命令沿概念边做 1-2 跳扩散，并解析双链化的 supersedes", () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-graph-cli-"));
  try {
    fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
    fs.writeFileSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"), JSON.stringify({ dream: { dir: "Agent Deck/记忆" } }));
    const dir = path.join(vault, "Agent Deck", "记忆");
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(
      path.join(dir, "口播先抛问题.md"),
      "---\nid: m-g1\ntitle: \"口播先抛问题\"\nkind: preference\nstate: 有效\ndate: 2026-11-20\nconcepts:\n  - \"[[视频口播]]\"\n  - \"[[叙事技巧]]\"\n---\n\n口播先抛问题\n",
    );
    fs.writeFileSync(
      path.join(dir, "叙事用具体类比.md"),
      "---\nid: m-g2\ntitle: \"叙事用具体类比\"\nkind: lesson\nstate: 有效\ndate: 2026-11-21\nconcepts:\n  - \"[[叙事技巧]]\"\n---\n\n叙事用具体类比\n",
    );
    fs.writeFileSync(
      path.join(dir, "旧版结尾模板.md"),
      "---\nid: m-g0\ntitle: \"旧版结尾模板\"\nkind: preference\nstate: 已被替代\nsuperseded_by: \"[[Agent Deck/记忆/口播先抛问题]]\"\ndate: 2026-10-01\n---\n\n旧版结尾模板\n",
    );

    const gConcept = run(["graph", "视频口播", "--vault", vault]);
    assert.equal(gConcept.code, 0);
    assert.match(gConcept.out, /\[\[口播先抛问题\]\]/);
    assert.match(gConcept.out, /二跳扩展记忆/);
    assert.match(gConcept.out, /\[\[叙事用具体类比\]\]/);

    const gOld = run(["graph", "旧版结尾模板", "--vault", vault]);
    assert.equal(gOld.code, 0);
    assert.match(gOld.out, /已被取代：\[\[口播先抛问题\]\]/);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test("stats 区分库内可补锚与外部导入免补锚，并支持 archive/ 归档检索与读取", async () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-arch-cli-"));
  try {
    fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
    fs.writeFileSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"), JSON.stringify({ dream: { dir: "Agent Deck/记忆" } }));
    fs.mkdirSync(path.join(vault, "日记"), { recursive: true });
    fs.writeFileSync(path.join(vault, "日记/2026_11_20.md"), "- 一行库内原文\n");
    const dir = path.join(vault, "Agent Deck", "记忆");
    const archDir = path.join(dir, "archive");
    fs.mkdirSync(archDir, { recursive: true });

    fs.writeFileSync(
      path.join(dir, "库内未锚定.md"),
      "---\nid: m-v1\ntitle: \"库内日记未补块号\"\nkind: fact\nstate: 有效\nprovenance: user-log\ndate: 2026-11-20\nconflicts_with:\n  - \"[[Agent Deck/记忆/外部导入免锚]]\"\nsources:\n  - \"[[日记/2026_11_20]]（用户日志，第 1—1 行）；原文：一行库内原文\"\n---\n\n库内日记未补块号\n",
    );
    fs.writeFileSync(
      path.join(dir, "外部导入免锚.md"),
      "---\nid: m-imp\ntitle: \"Claude 导出的跨会话习惯\"\nkind: preference\nstate: 有效\nprovenance: import\ndate: 2026-08-01\nsources:\n  - \"Claude 记忆导出（/topics/pref.md）；原文：跨会话习惯\"\n---\n\nClaude 导出的跨会话习惯\n",
    );
    fs.writeFileSync(
      path.join(archDir, "旧版归档规则.md"),
      "---\nid: m-arch1\ntitle: \"归档后的旧版打包规则\"\nkind: lesson\nstate: 已被替代\nstatus: deprecated\ndate: 2025-01-01\n---\n\n归档后的旧版打包规则\n",
    );

    const statsOut = run(["stats", "--vault", vault]);
    assert.equal(statsOut.code, 0);
    assert.match(statsOut.out, /库内可补锚 1 条/);
    assert.match(statsOut.out, /外部导入免补锚 1 条/);
    assert.match(statsOut.out, /已归档 1 条/);

    const defaultSearch = run(["search", "归档后", "--vault", vault]);
    assert.match(defaultSearch.out, /没有匹配/);

    const allSearch = run(["search", "旧版打包规则", "--all", "--vault", vault]);
    assert.equal(allSearch.code, 0);
    assert.match(allSearch.out, /\[已归档\]/);
    assert.match(allSearch.out, /归档后的旧版打包规则/);

    const staleSearch = run(["search", "旧版打包规则", "--include-stale", "--vault", vault]);
    assert.equal(staleSearch.code, 0);
    assert.match(staleSearch.out, /没有匹配/, "--include-stale 不应把 archive/ 归档条目混入");

    // --project 过滤时保留通用无项目 lesson（0.85 降权）
    fs.writeFileSync(
      path.join(dir, "通用验证规律.md"),
      "---\nid: m-univ-lesson\ntitle: \"发布前必须跑通全量测试与构建校验\"\nkind: lesson\nstate: 有效\nverified: true\nverified_by: human:user\nprovenance: user-log\ndate: 2026-11-21\n---\n\n发布前必须跑通全量测试与构建校验\n",
    );
    const univSearch = run(["search", "发布 构建", "--project", "agent-deck", "--vault", vault]);
    assert.equal(univSearch.code, 0);
    assert.match(univSearch.out, /发布前必须跑通全量测试与构建校验/);

    const conflictSearch = run(["search", "库内日记未补块号", "--vault", vault]);
    assert.match(conflictSearch.out, /冲突：\[\[Agent Deck\/记忆\/外部导入免锚\]\]/);
    const conflictRead = run(["read", "库内未锚定", "--vault", vault]);
    assert.match(conflictRead.out, /冲突：\[\[Agent Deck\/记忆\/外部导入免锚\]\]/);

    const readArch = run(["read", "旧版归档规则", "--vault", vault]);
    assert.equal(readArch.code, 0);
    assert.match(readArch.out, /归档后的旧版打包规则/);

    const badRead = run(["read", "../archive/../../etc/passwd", "--vault", vault]);
    assert.equal(badRead.code, 1);

    // 通过 symlink 路径调用 scripts/memory-query.mjs CLI 时，isMain 与 resolveVault 均必须正常工作、不能静默空输出退出。
    const linkDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-mq-sym-"));
    try {
      const symVault = path.join(linkDir, "sym-vault");
      fs.symlinkSync(vault, symVault, process.platform === "win32" ? "junction" : "dir");
      fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts"), { recursive: true });
      fs.copyFileSync(
        new URL("../scripts/memory-query.mjs", import.meta.url),
        path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts", "memory-query.mjs"),
      );
      const cliViaSym = spawnSync(process.execPath, [
        path.join(symVault, ".obsidian", "plugins", "agent-deck", "scripts", "memory-query.mjs"),
        "search",
        "发布 构建",
        "--project",
        "agent-deck",
      ], { encoding: "utf8" });
      assert.equal(cliViaSym.status, 0);
      assert.match(cliViaSym.stdout, /发布前必须跑通全量测试与构建校验/);
    } finally {
      fs.rmSync(linkDir, { recursive: true, force: true });
    }

    // 短中文双字查询召回 + 多词覆盖排序 + Windows 反斜杠 ref 读取
    fs.writeFileSync(
      path.join(dir, "软链说明.md"),
      "---\nid: m-symlink\ntitle: \"软链项目根路径解析\"\nkind: lesson\nstate: 有效\nverified: true\ndate: 2026-11-26\n---\n\n当外部项目是软链或目录名不同时用 realpath 解析项目根路径。\n",
    );
    fs.writeFileSync(
      path.join(dir, "Windows路径规则.md"),
      "---\nid: m-win-lesson\ntitle: \"Windows 路径统一转正斜杠\"\nkind: lesson\nproject: agent-deck\nstate: 有效\nverified: true\ndate: 2026-11-26\n---\n\nWindows 路径统一转正斜杠并避免盘符大小写差异。\n",
    );
    fs.writeFileSync(
      path.join(dir, "Windows路径偏好.md"),
      "---\nid: m-win-pref\ntitle: \"路径显示简洁\"\nkind: preference\ntags: [路径]\nstate: 有效\nverified: true\ndate: 2026-11-26\n---\n\n路径显示保持简洁。\n",
    );
    const shortCjk = run(["search", "软链接", "--vault", vault]);
    assert.equal(shortCjk.code, 0);
    assert.match(shortCjk.out, /软链/);

    const winRank = run(["search", "Windows 路径", "--project", "agent-deck", "--vault", vault]);
    assert.equal(winRank.code, 0);
    const idxLesson = winRank.out.indexOf("Windows 路径统一转正斜杠");
    const idxPref = winRank.out.indexOf("路径显示保持简洁");
    assert.ok(idxLesson >= 0);
    if (idxPref >= 0) assert.ok(idxLesson < idxPref, "multi-term lesson must outrank single-term preference");

    const winSlashRead = run(["read", "Agent Deck\\记忆\\Windows路径规则.md", "--vault", vault]);
    assert.equal(winSlashRead.code, 0);
    assert.match(winSlashRead.out, /Windows 路径统一转正斜杠/);
    const winArchRead = run(["read", "archive\\旧版归档规则.md", "--vault", vault]);
    assert.equal(winArchRead.code, 0);
    assert.match(winArchRead.out, /归档后的旧版打包规则/);

    // P0: selectMemoryProfile + expandQueryWithAliases + CLI profile / search --with-source / 概念别名召回
    const { expandQueryWithAliases, selectMemoryProfile } = await import("../src/core/memory-query-core.js");
    const today = new Date().toISOString().slice(0, 10);
    const profEntries = [
      { id: "p-ok", kind: "preference", state: "有效", status: "active", verified: true, alwaysInject: true, date: today, text: "常驻规范" },
      { id: "p-unv", kind: "preference", state: "有效", status: "active", verified: false, alwaysInject: true, date: today, text: "未确认不得常驻" },
      { id: "p-priv", kind: "preference", state: "有效", status: "active", verified: true, alwaysInject: true, private: true, date: today, text: "私密不得常驻" },
      { id: "p-life", kind: "fact", state: "有效", status: "active", verified: true, alwaysInject: false, date: today, text: "睡眠时间 7.5 小时" },
    ];
    const profCode = selectMemoryProfile(profEntries, { isCodeProject: true, nowMs: Date.now() });
    assert.deepEqual(profCode.staticEntries.map((e) => e.id), ["p-ok"]);
    assert.ok(!profCode.dynamicEntries.some((e) => e.id === "p-life"), "代码项目过滤个人生活 fact");

    const exp = expandQueryWithAliases("看下老登股怎么配", {
      triggers: [{ trigger: "老登股", low: "老登股", canonical: "红利股", isAscii: false, expansions: ["红利股", "高股息股"] }],
      size: 1,
    });
    assert.ok(exp.aliasWanted.has("红利"));
    assert.equal(exp.matchedAliases[0].trigger, "老登股");

    fs.writeFileSync(
      path.join(dir, "常驻规则.md"),
      `---\nid: m-prof-1\ntitle: "常驻代码规范"\nkind: lesson\nstate: 有效\nverified: true\nalways_inject: true\ndate: ${today}\nsources:\n  - "[[日记/2026_11_20#^mem-src1]]（用户日志，第 1—1 行）；原文：常驻"\n---\n\n常驻代码规范：不得跳过验证\n`,
    );
    fs.writeFileSync(path.join(dir, "提取规则.md"), "## 优先记住\n- 优先保留规范\n");
    fs.writeFileSync(path.join(vault, "日记/2026_11_20.md"), "- 常驻规范原始记录内容 ^mem-src1\n");
    fs.mkdirSync(path.join(vault, "Concepts"), { recursive: true });
    fs.writeFileSync(path.join(vault, "Concepts/验证.md"), "---\naliases:\n  - 跑测门禁\n---\n\n");

    const profCli = run(["profile", "--vault", vault]);
    assert.equal(profCli.code, 0);
    assert.match(profCli.out, /常驻偏好与原则/);
    assert.match(profCli.out, /常驻代码规范/);
    assert.ok(!profCli.out.includes("优先保留规范"), "提取规则.md 不得当成记忆展示");

    const withSrcCli = run(["search", "跑测门禁", "--with-source", "--vault", vault]);
    assert.equal(withSrcCli.code, 0);
    assert.match(withSrcCli.out, /常驻代码规范/);
    assert.match(withSrcCli.out, /别名:跑测门禁→验证/);
    assert.match(withSrcCli.out, /原文摘录：.*常驻规范原始记录内容/);

    // P1: event_date 双时间轴优先排序/过滤 + extends 图谱展示
    const { effectiveMemoryDate } = await import("../src/core/memory-query-core.js");
    assert.equal(effectiveMemoryDate({ date: "2026-12-02", eventDate: "2025-05-01" }), "2025-05-01");
    assert.equal(effectiveMemoryDate({ date: "2026-12-02" }), "2026-12-02");
    assert.equal(effectiveMemoryDate({ date: "2026-12-02", eventDate: "2025-99-99" }), "2026-12-02", "非法 event_date 自动回退合法 date");
    assert.equal(effectiveMemoryDate({ date: "2026-99-99", eventDate: "bad" }), "");

    fs.writeFileSync(
      path.join(dir, "事件日父规则.md"),
      `---\nid: m-p1-par\ntitle: "父规则：统一测试入口"\nkind: lesson\nstate: 有效\nverified: true\ndate: ${today}\n---\n\n父规则：统一测试入口\n`,
    );
    fs.writeFileSync(
      path.join(dir, "事件日子细则.md"),
      `---\nid: m-p1-chd\ntitle: "子细则：2025 历史事件记录"\nkind: lesson\nstate: 有效\nverified: true\ndate: ${today}\nevent_date: 2025-05-01\nextends:\n  - "[[Agent Deck/记忆/事件日父规则]]"\n---\n\n子细则：2025 历史事件记录（补充特殊参数）\n`,
    );

    const sinceFiltered = run(["search", "历史事件", "--since", "2026-01-01", "--vault", vault]);
    assert.equal(sinceFiltered.code, 0);
    assert.match(sinceFiltered.out, /没有匹配/, "event_date=2025-05-01 即使今天入库也不得命中 --since 2026-01-01");

    const sinceHit = run(["search", "历史事件", "--since", "2025-01-01", "--vault", vault]);
    assert.equal(sinceHit.code, 0);
    assert.match(sinceHit.out, /2025 历史事件记录/);

    const extGraph = run(["graph", "事件日父规则", "--vault", vault]);
    assert.equal(extGraph.code, 0);
    assert.match(extGraph.out, /补充细则：\[\[事件日子细则\]\]/);

    // 精准召回：项目作用域内的自动检索不因任务提到项目名或概念 [[agent]] 而回声命中无关记忆
    const { searchMemories } = await import("../src/context-core/memory-ops.js");
    const echoCorpus = [
      {
        id: "m-bundle-size",
        kind: "lesson",
        type: "项目经验",
        state: "有效",
        project: "Agent Deck",
        projectLink: "[[Agent Deck]]",
        concepts: ["[[Agent Deck]]"],
        text: "Agent Deck 插件主包体积距 3.8MB 红线仅约 43KB，新增依赖前先核算包体",
      },
      {
        id: "m-agent-concept",
        kind: "lesson",
        type: "项目经验",
        state: "有效",
        concepts: ["[[agent]]"],
        text: "跨平台统一配置规则通过入口文件串联",
      },
    ];
    assert.deepEqual(
      searchMemories(echoCorpus, "Agent Deck 今天吃什么午饭", 5, { project: "agent-deck", automatic: true }),
      [],
    );
    assert.deepEqual(
      searchMemories(echoCorpus, "Agent Deck 主包体积限制是多少", 5, { project: "agent-deck", automatic: true }).map((h) => h.entry.id),
      ["m-bundle-size"],
    );
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

}

// --- merged from project-glossary.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { DEFAULTS } = await import('../src/constants.js');
const { Dreaming } = await import('../src/dream/dream.js');
const { createMcpServer } = await import('../src/context-core/mcp.js');
const { run } = await import('../src/context-core/cli.js');
const { runPromptRecall, loadHookState } = await import('../src/context-core/recall-hook.js');
const { serializeMemoryFile } = await import('../src/memory-store.js');
const { loadProjectGlossary, matchGlossary, reviseGlossary } = await import('../src/context-core/project-glossary.js');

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
  const ask = (project) => mcp("context_brief", { mode: "glossary", project, query: "GMCP" });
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
  const history = mcp("context_brief", { mode: "glossary", project: "项目甲", query: "GMCP", history: true }).content[0].text;
  assert.match(history, /沿用第一版流程 → 项目甲只允许本地调用/);
  assert.doesNotMatch(mcp("context_brief", { mode: "glossary", project: "项目乙", history: true }).content[0].text, /沿用第一版流程/);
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

}

// --- merged from recall-hook.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { spawn } = await import('node:child_process');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');

const { DSH_HOOK_INJECT,
  DSH_HOOK_SOURCE_KIND,
  DSH_RECALL_HOOK_ID,
  applyDshRecallHook,
  inferProjectFromCwd,
  loadHookState,
  runPromptRecall,
  runSessionStartRecall } = await import('../src/context-core/recall-hook.js');
const { installMcpClient,
  installRecallHook,
  listRecallHookClients,
  readDshCordisServer,
  uninstallRecallHook } = await import('../src/context-core/mcp-clients.js');
const { run: runCli } = await import('../src/context-core/cli.js');

function setupHookVault() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hook-v-"));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hook-h-"));
  const codeRepo = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hook-code-"));
  const vault = path.join(root, "vault");
  const subRepo = path.join(codeRepo, "agent-deck", "packages", "core");
  fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Agent Deck", "记忆"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Concepts"), { recursive: true });
  fs.mkdirSync(path.join(vault, "日记"), { recursive: true });
  fs.mkdirSync(subRepo, { recursive: true });

  fs.writeFileSync(
    path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"),
    JSON.stringify({
      settings: {
        dream: { dir: "Agent Deck/记忆" },
        projectFolders: {
          rootRepo: codeRepo,
          "agent-deck": path.join(codeRepo, "agent-deck"),
        },
      },
    }),
  );

  const today = new Date().toISOString().slice(0, 10);
  const oldDate = new Date(Date.now() - 45 * 86400000).toISOString().slice(0, 10);
  const memDir = path.join(vault, "Agent Deck", "记忆");
  fs.writeFileSync(
    path.join(memDir, "always-pref.md"),
    [
      "---",
      "id: m-prof",
      'title: "所有技术方案先给结论再展开实现细节"',
      "kind: preference",
      "type: 偏好",
      "state: 有效",
      "status: active",
      "verified: true",
      "always_inject: true",
      `date: ${today}`,
      "---",
      "",
      "所有技术方案先给结论再展开实现细节",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(memDir, "recent-deploy.md"),
    [
      "---",
      "id: m-deploy",
      'title: "agent-deck 发布前必须执行完整门禁与真实构建"',
      "kind: lesson",
      "type: 项目经验",
      "state: 有效",
      "status: active",
      "verified: true",
      'project: "agent-deck"',
      `date: ${today}`,
      "---",
      "",
      "agent-deck 发布前必须执行完整门禁与真实构建",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(memDir, "dividend-rule.md"),
    [
      "---",
      "id: m-div",
      'title: "红利股只在高股息低估值时分批配置"',
      "kind: decision",
      "type: 决策",
      "state: 有效",
      "status: active",
      "verified: true",
      "concepts:",
      '  - "[[红利股]]"',
      `date: ${oldDate}`,
      "sources:",
      '  - "[[日记/2026_11_20#^mem-div1]]（用户日志，第 1—1 行）；原文：红利股只买低估值"',
      "---",
      "",
      "红利股只在高股息低估值时分批配置",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(memDir, "private-secret.md"),
    [
      "---",
      "id: m-priv",
      'title: "sk-secret-do-not-leak"',
      "kind: fact",
      "state: 有效",
      "verified: true",
      "always_inject: true",
      "private: true",
      `date: ${today}`,
      "---",
      "",
      "sk-secret-do-not-leak",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(path.join(vault, "Concepts", "红利股.md"), "---\naliases:\n  - 老登股\n---\n\n概念卡。\n");
  fs.writeFileSync(path.join(vault, "日记", "2026_11_20.md"), "- 红利股只买低估值 ^mem-div1\n");

  const queryScript = path.join(home, "memory-query.mjs");
  const mcpScript = path.join(home, "memory-mcp.mjs");
  fs.writeFileSync(queryScript, "export const name = 'agent-deck-memory-hook';\n");
  fs.writeFileSync(mcpScript, "console.log('stub mcp');\n");

  return {
    root,
    home,
    codeRepo,
    subRepo,
    vault,
    queryScript,
    mcpScript,
    stateDir: path.join(home, ".agent-deck", "hook-state"),
    cleanup() {
      fs.rmSync(root, { recursive: true, force: true });
      fs.rmSync(home, { recursive: true, force: true });
      fs.rmSync(codeRepo, { recursive: true, force: true });
    },
  };
}

test("recall-hook: inferProjectFromCwd 最长路径匹配与 vault 根识别", () => {
  const env = setupHookVault();
  try {
    assert.deepEqual(inferProjectFromCwd(env.vault, env.subRepo), {
      projectName: "agent-deck",
      isCodeProject: true,
    });
    assert.deepEqual(inferProjectFromCwd(env.vault, env.vault), {
      projectName: "",
      isCodeProject: false,
    });
    assert.deepEqual(inferProjectFromCwd(env.vault, ""), {
      projectName: "",
      isCodeProject: null,
    });
  } finally {
    env.cleanup();
  }
});

test("recall-hook: session-start 画像注入 + prompt-recall 别名召回、跨轮去重、静默过滤与 fail-open", () => {
  const env = setupHookVault();
  try {
    const start = runSessionStartRecall({
      vault: env.vault,
      cwd: env.subRepo,
      sessionId: "sess-p1-1",
      stateDir: env.stateDir,
    });
    assert.equal(start.injected, true);
    assert.equal(start.projectName, "agent-deck");
    assert.match(start.text, /常驻个人画像与偏好/);
    assert.match(start.text, /先给结论/);
    assert.match(start.text, /近期活跃上下文/);
    assert.ok(!start.text.includes("sk-secret-do-not-leak"), "private 记忆绝不注入");

    const saved = loadHookState("sess-p1-1", { stateDir: env.stateDir });
    assert.equal(saved.profileSent, true);
    assert.ok(saved.injectedIds.includes("m-prof"));

    // 短指令与 / 命令静默跳过
    const shortSkip = runPromptRecall({
      vault: env.vault,
      cwd: env.subRepo,
      sessionId: "sess-p1-1",
      prompt: "ok",
      stateDir: env.stateDir,
    });
    assert.equal(shortSkip.injected, false);
    const cmdSkip = runPromptRecall({
      vault: env.vault,
      cwd: env.subRepo,
      sessionId: "sess-p1-1",
      prompt: "/compact please summarize the thread",
      stateDir: env.stateDir,
    });
    assert.equal(cmdSkip.injected, false);

    // 别名召回 Top 3（在个人笔记库目录 cwd 下放行个人投资决策）
    const hit1 = runPromptRecall({
      vault: env.vault,
      cwd: env.vault,
      sessionId: "sess-p1-1",
      prompt: "请分析一下今年老登股的仓位配置策略",
      stateDir: env.stateDir,
    });
    assert.equal(hit1.injected, true);
    assert.equal(hit1.mode, "recall");
    assert.ok(hit1.memoryIds.includes("m-div"));
    assert.match(hit1.text, /红利股只在高股息低估值时分批配置/);

    // 同一 session 再问同主题，已注入 ID 自动去重
    const hit2 = runPromptRecall({
      vault: env.vault,
      cwd: env.vault,
      sessionId: "sess-p1-1",
      prompt: "老登股和高股息低估值还有什么配置原则",
      stateDir: env.stateDir,
    });
    assert.ok(!hit2.memoryIds.includes("m-div"), "同一会话已注入记忆不得重复召回");

    // 首次未命中且未下发过画像时给出 1 次轻量 MCP 发现提示
    const emptySess = "sess-empty-disc";
    const disc1 = runPromptRecall({
      vault: env.vault,
      cwd: env.vault,
      sessionId: emptySess,
      prompt: "量子力学拓扑绝缘体能带计算有哪些常见假设",
      stateDir: env.stateDir,
    });
    assert.equal(disc1.injected, true);
    assert.equal(disc1.mode, "discovery");
    assert.match(disc1.text, /agent-deck-memory/);

    const disc2 = runPromptRecall({
      vault: env.vault,
      cwd: env.vault,
      sessionId: emptySess,
      prompt: "再补充解释量子力学拓扑绝缘体的表面态特征",
      stateDir: env.stateDir,
    });
    assert.equal(disc2.injected, false, "discovery 提示每会话只出现 1 次");

    // 不存在 vault 时 fail-open
    const missing = runSessionStartRecall({ vault: path.join(env.root, "missing-vault") });
    assert.equal(missing.injected, false);
    assert.equal(missing.text, "");
  } finally {
    env.cleanup();
  }
});

test("recall-hook: applyDshRecallHook Cordis pre-step 生命周期（step===1、子代理跳过、多轮去重、reject 透传）", async () => {
  const env = setupHookVault();
  try {
    let handler = null;
    const mockCtx = {
      workingDirectory: { ensure: async () => env.vault },
      on(ev, fn) {
        if (ev === "agent/pre-step") handler = fn;
      },
    };
    assert.equal(DSH_HOOK_INJECT.agents.required, false);
    applyDshRecallHook(mockCtx, { vaultPath: env.vault, stateDir: env.stateDir });
    assert.equal(typeof handler, "function");

    const baseAgent = { session: { id: "dsh-sess-1", header: { id: "dsh-sess-1" } } };
    const userMsg1 = { role: "user", content: [{ type: "text", text: "请分析今年老登股的配置逻辑" }], source: { kind: "user" } };

    // Turn 1, step 1 -> 注入画像 + 老登股召回（frozen, source.kind = agent-deck-memory）
    const d1 = await handler(
      { agent: baseAgent, step: 1, messages: [userMsg1] },
      async () => ({ kind: "proceed", messages: [userMsg1] }),
    );
    assert.equal(d1.messages.length, 2);
    const inj1 = d1.messages[1];
    assert.equal(Object.isFrozen(inj1), true);
    assert.equal(inj1.source.kind, DSH_HOOK_SOURCE_KIND);
    assert.match(inj1.content[0].text, /先给结论/);
    assert.match(inj1.content[0].text, /红利股只在高股息低估值时分批配置/);

    // 同一轮重试（最新 user 之后已有注入块）-> 不重复追加
    const d1Retry = await handler(
      { agent: baseAgent, step: 1, messages: d1.messages },
      async () => ({ kind: "proceed", messages: d1.messages }),
    );
    assert.equal(d1Retry.messages.length, 2);

    // step !== 1 -> 跳过
    const dStep2 = await handler(
      { agent: baseAgent, step: 2, messages: [userMsg1] },
      async () => ({ kind: "proceed", messages: [userMsg1] }),
    );
    assert.equal(dStep2.messages.length, 1);

    // subagent -> 跳过
    const dSub = await handler(
      { agent: { session: { id: "sub-1", header: { parentSession: "dsh-sess-1", delegationDepth: 1 } } }, step: 1, messages: [userMsg1] },
      async () => ({ kind: "proceed", messages: [userMsg1] }),
    );
    assert.equal(dSub.messages.length, 1);

    // rejected -> 原样透传
    const dRej = await handler(
      { agent: baseAgent, step: 1, messages: [userMsg1] },
      async () => ({ kind: "reject", reason: "blocked" }),
    );
    assert.equal(dRej.kind, "reject");

    // Turn 2: 历史中保留了 Turn 1 的 agent-deck-memory，但出现新的用户提问 -> 允许在新提问后再注入未命中的新记忆，且不重发 m-prof / m-div
    const userMsg2 = { role: "user", content: [{ type: "text", text: "关于之前那个问题，继续用刚才的思路核查一下老登股吗？" }], source: { kind: "user" } };
    const d2 = await handler(
      { agent: baseAgent, step: 1, messages: [userMsg1, inj1, userMsg2] },
      async () => ({ kind: "proceed", messages: [userMsg1, inj1, userMsg2] }),
    );
    if (d2.messages.length > 3) {
      const inj2Text = d2.messages[3].content[0].text;
      assert.ok(!inj2Text.includes("常驻个人画像与偏好"), "Turn 2 不得重复发送常驻画像");
      assert.ok(!inj2Text.includes("红利股只在高股息低估值时分批配置"), "Turn 2 不得重复召回已注入的 m-div");
    }
  } finally {
    env.cleanup();
  }
});

test("recall-hook: 向 DeepSeek Harness & Claude Code 开放安装与卸载（保留现有 MCP/插件/Hook 并拒绝其他 Agent）", async () => {
  const env = setupHookVault();
  try {
    const desktopYaml = path.join(env.home, ".dsh", "profiles", "desktop", "cordis.patch.yml");
    const acpYaml = path.join(env.home, ".dsh", "profiles", "acp", "cordis.patch.yml");
    fs.mkdirSync(path.dirname(desktopYaml), { recursive: true });
    fs.mkdirSync(path.dirname(acpYaml), { recursive: true });
    fs.writeFileSync(
      desktopYaml,
      "- insert:\n    - id: other-plugin\n      name: \"@example/other\"\n",
    );
    fs.writeFileSync(acpYaml, "[]\n");

    const before = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });
    assert.deepEqual(before.map((c) => c.id), ["claude-code", "dsh-desktop", "dsh-acp"]);
    assert.equal(before.every((c) => c.status === "not-installed"), true);

    // 显式安装 DSH MCP + Hook，校验共存与备份
    installMcpClient("dsh-desktop", { vaultPath: env.vault, mcpScript: env.mcpScript, homeDir: env.home });
    const inst = installRecallHook("dsh-desktop", { vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });
    assert.equal(inst.ok, true);
    installRecallHook("dsh-acp", { vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });

    assert.equal(fs.existsSync(`${desktopYaml}.agent-deck.bak`), true);
    const desktopContent = fs.readFileSync(desktopYaml, "utf8");
    assert.match(desktopContent, /id: other-plugin/);
    assert.match(desktopContent, /id: mcp-agent-deck-memory/);
    assert.match(desktopContent, new RegExp(`id: ${DSH_RECALL_HOOK_ID}`));
    assert.equal(readDshCordisServer(desktopContent).found, true);

    const mid = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });
    assert.equal(mid.filter((c) => c.id.startsWith("dsh-")).every((c) => c.status === "connected"), true);
    assert.equal(mid.find((c) => c.id === "claude-code")?.status, "not-installed");

    // 默认 configDir（"" 与 ".obsidian"）互认一致；非默认（".outline-journal"）仍严格区分
    const midObs = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, configDir: ".obsidian", homeDir: env.home });
    assert.equal(midObs.filter((c) => c.id.startsWith("dsh-")).every((c) => c.status === "connected"), true);
    const midOutline = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, configDir: ".outline-journal", homeDir: env.home });
    assert.equal(midOutline.filter((c) => c.id.startsWith("dsh-")).every((c) => c.status === "outdated"), true);

    // 拒绝非 DSH / Claude Code 客户端
    for (const blocked of ["cursor", "codex", "antigravity", "gemini-cli", "opencode"]) {
      assert.throws(
        () => installRecallHook(blocked, { vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home }),
        /Claude Code/,
      );
      assert.throws(
        () => uninstallRecallHook(blocked, { homeDir: env.home }),
        /Claude Code/,
      );
    }

    // 卸载 desktop 后仍保留 sibling 与 MCP；卸载 acp 后清理空的 - insert: 包装恢复 []
    const unDesktop = uninstallRecallHook("dsh-desktop", { homeDir: env.home });
    assert.equal(unDesktop.removed, true);
    const afterDesktop = fs.readFileSync(desktopYaml, "utf8");
    assert.match(afterDesktop, /id: other-plugin/);
    assert.match(afterDesktop, /id: mcp-agent-deck-memory/);
    assert.doesNotMatch(afterDesktop, new RegExp(`id: ${DSH_RECALL_HOOK_ID}`));

    const unAcp = uninstallRecallHook("dsh-acp", { homeDir: env.home });
    assert.equal(unAcp.removed, true);
    assert.equal(fs.readFileSync(acpYaml, "utf8").trim(), "[]");

    // CLI hook 命令往返
    const cliProf = runCli(["hook", "session-start", "--cwd", env.subRepo, "--session", "cli-s1", "--json", "--state-dir", env.stateDir, "--vault", env.vault]);
    assert.equal(cliProf.code, 0);
    assert.equal(JSON.parse(cliProf.out).injected, true);
    const cliRec = runCli(["hook", "prompt-recall", "--cwd", env.vault, "--session", "cli-s1", "--prompt", "请帮忙看看今年老登股仓位配置逻辑", "--state-dir", env.stateDir, "--vault", env.vault]);
    assert.equal(cliRec.code, 0);
    assert.match(cliRec.out, /红利股只在高股息低估值时分批配置/);

    // Claude Code Hook install/uninstall roundtrip + mixed group preservation + drift detection
    const claudeSettings = path.join(env.home, ".claude", "settings.json");
    fs.mkdirSync(path.dirname(claudeSettings), { recursive: true });
    fs.writeFileSync(claudeSettings, JSON.stringify({
      permissions: { allow: ["Read"] },
      hooks: {
        SessionStart: [{
          hooks: [
            { type: "command", command: "echo user-hook" },
            { type: "command", command: "node /old/memory-query.mjs hook session-start --vault /old # agent-deck-memory-hook" },
          ],
        }],
      },
    }, null, 2));
    const ccInst = installRecallHook("claude-code", { vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home });
    assert.equal(ccInst.ok, true);
    const ccRaw = JSON.parse(fs.readFileSync(claudeSettings, "utf8"));
    assert.equal(ccRaw.hooks.SessionStart.length, 2, "must preserve existing user hook group");
    assert.deepEqual(ccRaw.hooks.SessionStart[0].hooks, [{ type: "command", command: "echo user-hook" }], "must strip only legacy agent-deck hook inside mixed group");
    assert.equal(ccRaw.hooks.UserPromptSubmit.length, 1);
    const ssCmd = ccRaw.hooks.SessionStart[1].hooks[0].command;
    assert.doesNotMatch(ssCmd, /#/, "command must not rely on POSIX shell comments");
    assert.match(ssCmd, /--client claude-code/, "command must pass --client claude-code");
    const ccMid = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home }).find((c) => c.id === "claude-code");
    assert.equal(ccMid.status, "connected");
    assert.match(ccMid.displayPath, /^~[\\/]\.claude[\\/]settings\.json$/);

    // Drift: missing UserPromptSubmit must report outdated instead of connected/not-installed
    const drifted = JSON.parse(JSON.stringify(ccRaw));
    delete drifted.hooks.UserPromptSubmit;
    fs.writeFileSync(claudeSettings, JSON.stringify(drifted, null, 2));
    const ccDrift = listRecallHookClients({ vaultPath: env.vault, queryScript: env.queryScript, homeDir: env.home }).find((c) => c.id === "claude-code");
    assert.equal(ccDrift.status, "outdated");

    // Reinstall, verify mixed-group uninstall preserves co-located user hook
    const mixedInstall = JSON.parse(fs.readFileSync(claudeSettings, "utf8"));
    mixedInstall.hooks.SessionStart = [{
      hooks: [
        { type: "command", command: "echo co-located-user-hook" },
        ccRaw.hooks.SessionStart[1].hooks[0],
      ],
    }];
    mixedInstall.hooks.UserPromptSubmit = ccRaw.hooks.UserPromptSubmit;
    fs.writeFileSync(claudeSettings, JSON.stringify(mixedInstall, null, 2));
    const ccUn = uninstallRecallHook("claude-code", { homeDir: env.home });
    assert.equal(ccUn.removed, true);
    const ccAfter = JSON.parse(fs.readFileSync(claudeSettings, "utf8"));
    assert.deepEqual(ccAfter.hooks.SessionStart, [{ hooks: [{ type: "command", command: "echo co-located-user-hook" }] }]);
    assert.equal(ccAfter.hooks.UserPromptSubmit, undefined);

    // Cross-platform quoting: POSIX special chars ($HOME, single quote, CJK) + Windows backslashes & spaces
    const { readClaudeCodeHooks, upsertClaudeCodeHooks } = await import("../src/context-core/mcp-formats.js");
    const posixVault = "/Users/alice/it's $HOME 马自立";
    const posixScript = "/Users/alice/it's vault/.obsidian/plugins/agent-deck/scripts/memory-query.mjs";
    const posixCfg = upsertClaudeCodeHooks("{}", { nodeCmd: "/usr/local/bin/node", queryScript: posixScript, vaultPath: posixVault, platform: "darwin" });
    const posixCmd = JSON.parse(posixCfg).hooks.SessionStart[0].hooks[0].command;
    assert.match(posixCmd, /'/);
    assert.doesNotMatch(posixCmd, /#/);
    const posixParsed = readClaudeCodeHooks(posixCfg, { platform: "darwin" });
    assert.equal(posixParsed.found, true);
    assert.equal(posixParsed.outdated, false);
    assert.equal(posixParsed.vaultPath, posixVault);
    assert.equal(posixParsed.name, posixScript);
    assert.equal(posixParsed.nodeCmd, "/usr/local/bin/node");
    const winVault = "C:\\Users\\Alice Smith\\Obsidian\\马自立";
    const winScript = "C:\\Users\\Alice Smith\\Obsidian\\马自立\\.obsidian\\plugins\\agent-deck\\scripts\\memory-query.mjs";
    const winNode = "C:\\Program Files\\nodejs\\node.exe";
    const winCfg = upsertClaudeCodeHooks("{}", { nodeCmd: winNode, queryScript: winScript, vaultPath: winVault, platform: "win32" });
    const winCmd = JSON.parse(winCfg).hooks.SessionStart[0].hooks[0].command;
    assert.doesNotMatch(winCmd, /#/);
    assert.match(winCmd, /"C:\\Users\\Alice Smith\\Obsidian\\马自立"/);
    const winParsed = readClaudeCodeHooks(winCfg, { platform: "win32" });
    assert.equal(winParsed.found, true);
    assert.equal(winParsed.outdated, false);
    assert.equal(winParsed.vaultPath, winVault);
    assert.equal(winParsed.name, winScript);
    assert.equal(winParsed.nodeCmd, winNode);

    // Windows UNC vault path must not collapse leading double backslashes inside double quotes
    const uncVault = "\\\\server\\share\\my vault";
    const uncCfg = upsertClaudeCodeHooks("{}", { nodeCmd: "node.exe", queryScript: winScript, vaultPath: uncVault, platform: "win32" });
    const uncParsed = readClaudeCodeHooks(uncCfg, { platform: "win32" });
    assert.equal(uncParsed.found, true);
    assert.equal(uncParsed.outdated, false);
    assert.equal(uncParsed.vaultPath, uncVault);

    // listRecallHookClients validates node.exe using target platform path helpers (not host POSIX path)
    const winHookOverride = path.join(env.home, "win-claude-settings.json");
    fs.writeFileSync(winHookOverride, uncCfg);
    const winClientStatus = listRecallHookClients({
      vaultPath: uncVault,
      queryScript: winScript,
      homeDir: env.home,
      platform: "win32",
      configOverrides: { "claude-code:hook": winHookOverride },
    }).find((c) => c.id === "claude-code");
    assert.equal(winClientStatus.status, "connected");

    // CLI hook --client claude-code & --task-id= writes telemetry client & hashed task_id fields
    const traceDir = path.join(env.stateDir, "traces");
    const cliClientRes = runCli(["hook", "session-start", "--cwd", env.subRepo, "--session", "cli-cc-1", "--task-id=notes/t1#^a1", "--client", "claude-code", "--trace-dir", traceDir, "--state-dir", env.stateDir, "--vault", env.vault, "--json"]);
    assert.equal(cliClientRes.code, 0);
    const traceFiles = fs.readdirSync(traceDir).filter((f) => f.startsWith("mcp-") && f.endsWith(".jsonl"));
    assert.equal(traceFiles.length, 1);
    const traceRow = JSON.parse(fs.readFileSync(path.join(traceDir, traceFiles[0]), "utf8").trim());
    assert.equal(traceRow.client, "claude-code");
    assert.match(traceRow.task_id, /^[a-f0-9]{8}$/);

    const badCli = runCli(["hook-install", "unknown-client", "--vault", env.vault]);
    assert.equal(badCli.code, 1);
    assert.match(badCli.out, /Claude Code/);
  } finally {
    env.cleanup();
  }
});

test("recall-hook: CLI 带 --cwd/--session/--prompt 参数时即使 stdin 管道未关闭也立即退出不阻塞", async () => {
  const env = setupHookVault();
  try {
    const cliScript = path.resolve("scripts/memory-query.mjs");
    const res = await new Promise((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [cliScript, "hook", "prompt-recall", "--cwd", env.vault, "--session", "open-stdin", "--prompt", "请帮忙看看今年老登股仓位配置逻辑", "--json", "--state-dir", env.stateDir, "--vault", env.vault],
        { stdio: ["pipe", "pipe", "pipe"], windowsHide: true },
      );
      let out = "";
      let err = "";
      child.stdout.on("data", (d) => { out += d; });
      child.stderr.on("data", (d) => { err += d; });
      const timer = setTimeout(() => {
        child.kill();
        reject(new Error("memory-query.mjs hook hung on open stdin pipe"));
      }, 5000);
      child.on("exit", (code) => {
        clearTimeout(timer);
        resolve({ code, out, err });
      });
      // Intentionally keep child.stdin open until child exits.
    });
    assert.equal(res.code, 0, res.err);
    const parsed = JSON.parse(res.out);
    assert.equal(parsed.injected, true);
    assert.match(parsed.text, /红利股只在高股息低估值时分批配置/);
  } finally {
    env.cleanup();
  }
});

}
