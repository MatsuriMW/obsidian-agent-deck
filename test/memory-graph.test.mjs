// Consolidated test suite: memory-graph.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from memory-graph.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { buildConceptAliasMap,
  buildExtendsGraph,
  buildVaultConceptCatalog,
  deriveShortMemoryTitle,
  expandExtendsMemories,
  expandGraphMemories,
  extractSourceNotes,
  matchConceptLinks,
  recommendedGraphSettings,
  suggestConceptPromotions } = await import('../src/memory/graph.js');

test("extractSourceNotes 从 sources 提取纯双链供图谱解析", () => {
  const out = extractSourceNotes([
    "[[日记/2026_11_20#^mem-12345678]]（用户日志，第 9—9 行）；原文：排序规则",
    "[[日记/2026_11_20#^mem-12345678]]（用户日志，第 9—9 行）；原文：重复",
    "Claude 记忆导出（/topics/car.md，2026-08-09）；原文：极氪7X",
  ]);
  assert.deepEqual(out, ["[[日记/2026_11_20#^mem-12345678]]"]);
});

test("deriveShortMemoryTitle 去冗余前缀并在句读处生成图谱短命题名", () => {
  const stock = deriveShortMemoryTitle("用户在 A 股投资中不买红利股（“老登股”）与国内消费板块", 18);
  assert.ok(stock.startsWith("A 股投资中不买红利股") && !stock.includes("老登股"));
  const win = deriveShortMemoryTitle("跨平台测试在 Windows runner 上不能手写 POSIX 路径期望值（待验证）", 22);
  assert.ok(!win.includes("2026-"));
  assert.ok(!win.includes("待验证"));
  assert.ok(win.endsWith("Windows runner") || !/[A-Za-z]$/.test(win), "不把英文单词切半");
  assert.equal(deriveShortMemoryTitle("AI 记录建议用 electron-builder 统一配置，尚未实施", 18), "用 electron-builder");
});

test("buildVaultConceptCatalog + matchConceptLinks 排除泛词与超高入链节点", () => {
  const incoming = new Map([["Concepts/高频泛词.md", 120]]);
  const catalog = buildVaultConceptCatalog([
    { path: "Concepts/高频泛词.md" },
    { path: "Concepts/日常.md" },
    { path: "Concepts/口径.md" },
    { path: "Concepts/心智模型.md" },
    { path: "Concepts/叙事.md" },
    { path: "软件与数字工具/Obsidian.md", aliases: ["obsidian-md"] },
    { path: "编程与技术/单元测试.md" },
    { path: "Agent Deck.md" },
    { path: "日记/2026_11_20.md" },
  ], { incomingCounts: incoming });

  const lifeHits = matchConceptLinks("用户的日常座驾为 2025 年购入的极氪 7X，顺便聊业务口径", catalog, { strictAuto: true });
  assert.deepEqual(lifeHits.concepts, [], "2字停用词 日常/口径 不得产生噪音边");

  const techHits = matchConceptLinks("在 agent-deck 里使用 Obsidian 做单元测试并建心智模型", catalog, {
    strictAuto: true,
    projectName: "agent-deck",
  });
  assert.equal(techHits.projectLink, "[[Agent Deck]]");
  assert.ok(techHits.concepts.includes("[[Obsidian]]"));
  assert.ok(techHits.concepts.includes("[[心智模型]]"));
  assert.ok(techHits.concepts.includes("[[单元测试]]"));

  const llmCand = matchConceptLinks("宏观叙事会影响心智模型判断", catalog, { strictAuto: false });
  assert.ok(llmCand.candidateNames.includes("叙事"), "仅严格模式隐藏2字具体概念，LLM候选放行 叙事");
});

test("expandGraphMemories 支持沿 concepts 与 father 的 1-2 跳零词面重叠召回", () => {
  const corpus = [
    {
      id: "m-bridge",
      kind: "preference",
      state: "有效",
      concepts: ["[[视频口播]]", "[[机构概念通俗化]]"],
      text: "把晦涩概念翻译给普通观众时优先采用生活类比",
    },
    {
      id: "m-zero-lex",
      kind: "fact",
      state: "有效",
      concepts: ["[[视频口播]]"],
      text: "每条成片逐字稿都需要先做事实核查",
    },
    {
      id: "m-father",
      kind: "lesson",
      state: "有效",
      concepts: ["[[金融叙事]]"],
      text: "区分预期差与真实加息路径",
    },
  ];
  const conceptParents = new Map([["视频口播", ["金融叙事"]]]);
  const hits = expandGraphMemories(corpus, "帮我看一下这段逐字检查要点", {
    seedRefs: ["视频口播"],
    conceptParents,
  });
  assert.equal(hits.get("m-bridge")?.hop, 1);
  assert.equal(hits.get("m-zero-lex")?.hop, 1);
  assert.equal(hits.get("m-father")?.hop, 2, "通过 [[视频口播]] → [[金融叙事]] 找到 2 跳记忆");
});

test("recommendedGraphSettings 保留既有力学参数并支持自定义目录与双视角预设", () => {
  const next = recommendedGraphSettings({ repelStrength: 15, search: "" }, { memoryDir: "知识库/记忆", preset: "kind" });
  assert.equal(next.repelStrength, 15);
  assert.equal(next.showArrow, true);
  assert.match(next.search, /-file:"索引"/);
  assert.match(next.search, /-path:"知识库\/记忆\/archive"/);
  assert.ok(next.colorGroups.some((g) => g.query.includes('path:"知识库/记忆" ["conflicts_with"]')));
  assert.ok(next.colorGroups.some((g) => g.query.includes('path:"知识库/记忆" ["kind":"lesson"]')));

  const trustPreset = recommendedGraphSettings({ search: "tag:#keep" }, { memoryDir: "知识库/记忆", preset: "trust" });
  assert.ok(trustPreset.search.startsWith("tag:#keep "), "保留已有过滤前缀");
  assert.match(trustPreset.search, /-path:"知识库\/记忆\/archive"/);
  assert.ok(trustPreset.colorGroups.some((g) => g.query.includes('["provenance":"user-log"]')));
  assert.ok(trustPreset.colorGroups.some((g) => g.query.includes('["provenance":"ai-log"]')));
});

test("deriveShortMemoryTitle 避免在未闭合中文引号内截断或留下半边引号", () => {
  const quoted = deriveShortMemoryTitle("在架构评审中必须优先守住「长期记忆绝对无损，不能丢手写正文」这一核心原则", 22);
  assert.ok(!quoted.includes("「") || quoted.includes("」"), `不得残留未闭合「：${quoted}`);
  const shortPrefixBook = deriveShortMemoryTitle("阅读《深入理解计算机系统，尤其是虚拟内存章节》后的笔记总结", 16);
  assert.ok(!shortPrefixBook.includes("《") || shortPrefixBook.includes("》"), `不得残留未闭合《：${shortPrefixBook}`);
  const longPrefixBook = deriveShortMemoryTitle("建议认真阅读《深入理解计算机系统，尤其是虚拟内存章节》后的笔记总结", 18);
  assert.equal(longPrefixBook, "建议认真阅读");
  const framing = deriveShortMemoryTitle("在 RAG 系统中，设置拒答门槛优于强行生成不完整回答", 22);
  assert.ok(framing.includes("设置拒答门槛"), `前置框架不应在 13 字前早断：${framing}`);
  const noDangling = deriveShortMemoryTitle("在 agent-deck 修改记忆解析或部署逻辑前必须执行检查与验证流程", 16);
  assert.ok(!/[的了着和与及或]$/.test(noDangling), `截断不得遗留悬挂虚词：${noDangling}`);
});

test("suggestConceptPromotions 聚合高频概念并区分未建页虚节点与已有概念页", () => {
  const entries = [
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `m-g-${i}`,
      state: "有效",
      concepts: ["[[知识图谱]]", "[[方法]]"],
      path: `Agent Deck/记忆/g-${i}.md`,
    })),
    ...Array.from({ length: 5 }, (_, i) => ({
      id: `m-d-${i}`,
      state: "有效",
      concepts: ["[[Obsidian]]"],
      path: `Agent Deck/记忆/d-${i}.md`,
    })),
    { id: "m-inactive", state: "已被替代", concepts: ["[[知识图谱]]"] },
    { id: "m-priv", state: "有效", private: true, concepts: ["[[知识图谱]]"] },
  ];
  const promo = suggestConceptPromotions(entries, { existingNotes: ["软件/Obsidian.md"], minCount: 5 });
  assert.equal(promo.ghostCandidates.length, 1);
  assert.equal(promo.ghostCandidates[0].name, "知识图谱");
  assert.equal(promo.ghostCandidates[0].count, 5);
  assert.equal(promo.denseConcepts.length, 1);
  assert.equal(promo.denseConcepts[0].name, "Obsidian");
  assert.ok(!promo.all.some((x) => x.name === "方法"), "停用词不进入升格建议");
});

test("buildConceptAliasMap 收集概念别名映射并跳过停用词/记忆目录/枢纽", () => {
  const aliasMap = buildConceptAliasMap([
    { path: "Concepts/红利股.md", basename: "红利股", aliases: ["老登股", "高股息股"] },
    { path: "Concepts/方法.md", basename: "方法", aliases: ["办法"] },
    { path: "Agent Deck/记忆/2026-11-20-x.md", basename: "2026-11-20-x", aliases: ["记忆里的词"] },
    { path: "Agent Deck/Agent Deck.md", basename: "Agent Deck", aliases: ["AD"] },
  ], { memoryDir: "Agent Deck/记忆", hubNames: ["Agent Deck"] });
  const hit = aliasMap.triggers.find((x) => x.low === "老登股");
  assert.equal(hit?.canonical, "红利股");
  assert.ok(hit?.expansions.includes("高股息股"));
  assert.ok(!aliasMap.triggers.some((x) => x.low === "办法"), "停用词概念不得注册别名");
  assert.ok(!aliasMap.triggers.some((x) => x.low === "记忆里的词"), "记忆目录自身文件不得参与别名表");
  assert.ok(!aliasMap.triggers.some((x) => x.low === "ad"), "枢纽笔记别名不扩张");
});

test("P1: buildExtendsGraph 与 expandExtendsMemories / expandGraphMemories 双向 1 跳强连通扩散", () => {
  const entries = [
    {
      id: "m-parent",
      name: "父规则",
      path: "Agent Deck/记忆/父规则.md",
      kind: "lesson",
      state: "有效",
      concepts: ["[[子进程]]"],
      text: "所有子进程调用必须走 security.js 封装",
    },
    {
      id: "m-child",
      name: "子细则",
      path: "Agent Deck/记忆/子细则.md",
      kind: "lesson",
      state: "有效",
      extends: ["[[Agent Deck/记忆/父规则]]"],
      text: "Windows 端还要强制开启 windowsHide: true 以防闪窗",
    },
    {
      id: "m-sup",
      name: "已淘汰子细则",
      path: "Agent Deck/记忆/已淘汰子细则.md",
      kind: "lesson",
      state: "已被替代",
      extends: ["[[Agent Deck/记忆/父规则]]"],
      text: "旧方案",
    },
  ];
  const g = buildExtendsGraph(entries.filter((e) => e.state === "有效"));
  assert.deepEqual(g.extendedBy.get("m-parent").map((e) => e.id), ["m-child"]);
  assert.ok(g.byRef.get("m-parent"));

  const expanded = expandExtendsMemories(entries, new Map(), { seedEntryIds: ["m-parent"] });
  const childHit = expanded.get("m-child");
  assert.ok(childHit, "命中父规则时应 1 跳拉出子细则");
  assert.match(childHit.via, /补充细则:/);
  assert.equal(expanded.has("m-sup"), false, "已失效子细则不拉出");

  const graphFromChild = expandGraphMemories(entries, "", { seedEntryIds: ["m-child"], limit: 6 });
  assert.match(graphFromChild.get("m-parent")?.via || "", /延伸自:/, "从子细则也能反向溯源到父规则");

  // 环路、自环与私密子条目安全性
  const cyclic = [
    { id: "m-c1", name: "A", path: "Agent Deck/记忆/A.md", kind: "lesson", state: "有效", extends: ["[[B]]", "[[A]]", "[[缺失]]"], text: "环 A" },
    { id: "m-c2", name: "B", path: "Agent Deck/记忆/B.md", kind: "lesson", state: "有效", extends: ["[[A]]"], text: "环 B" },
    { id: "m-priv", name: "P", path: "Agent Deck/记忆/P.md", kind: "lesson", state: "有效", private: true, extends: ["[[A]]"], text: "sk-priv" },
  ];
  const cycHit = expandExtendsMemories(cyclic, new Map(), { seedEntryIds: ["m-c1"] });
  assert.equal(cycHit.has("m-c2"), true);
  assert.equal(cycHit.has("m-c1"), false);
  assert.equal(cycHit.has("m-priv"), false);
});

}

// --- merged from memory-graph-view.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');



const {
  buildMemoryGraphModel,
  neighborhoodOf,
  seedGraphLayout,
  stepGraphLayout,
  graphBounds,
} = await import("../src/memory/graph-data.js");
const { MEMORY_GRAPH_STYLES, MEMORY_GRAPH_TYPE, MemoryGraphView } = await import("../src/ui/memory/memory-graph-view.js");

function makeSampleEntries() {
  return [
    {
      id: "m-1",
      path: "Agent Deck/记忆/m-1.md",
      title: "优先保留手写日记",
      text: "写回日记时绝不覆盖手写正文",
      kind: "lesson",
      state: "有效",
      verified: true,
      date: "2026-11-20",
      project: "agent-deck",
      concepts: ["[[日记无损]]", "[[块级锚点]]"],
      sources: ["[[日记/2026_11_20#^mem-111]]（用户日志，第 12 行）；原文：不要盖掉手写"],
      conflictsWith: ["[[Agent Deck/记忆/m-2.md]]"],
    },
    {
      id: "m-2",
      path: "Agent Deck/记忆/m-2.md",
      title: "允许直接整篇覆写日记",
      text: "早期方案曾直接覆写整篇笔记",
      kind: "fact",
      state: "有效",
      verified: false,
      date: "2026-11-18",
      project: "agent-deck",
      concepts: ["[[日记无损]]"],
      sources: ["[[日记/2026_11_18#^mem-222]]"],
      supersededBy: "[[m-1]]",
    },
    {
      id: "m-3",
      path: "Agent Deck/记忆/m-3.md",
      title: "偏爱莫兰迪克制配色",
      text: "图谱和看板界面优先用低饱和莫兰迪配色",
      kind: "preference",
      state: "有效",
      verified: false,
      date: "2026-11-22",
      project: "nautilus-spiral",
      concepts: ["[[日记无损]]", "[[UI 克制]]"],
      sources: ["[[日记/2026_11_22#^mem-333]]"],
    },
    {
      id: "m-4",
      path: "Agent Deck/记忆/m-4.md",
      title: "历史废弃偏好",
      text: "已拒绝的老记忆",
      kind: "preference",
      state: "已拒绝",
      verified: false,
      date: "2026-11-10",
      project: "agent-deck",
      concepts: ["[[日记无损]]"],
      sources: [],
    },
    {
      id: "m-5",
      path: "Agent Deck/记忆/m-5.md",
      title: "日志写入走单文件排队锁",
      text: "所有写回共用按文件路径排队的写入锁",
      kind: "pattern",
      state: "有效",
      verified: true,
      date: "2026-11-23",
      project: "agent-deck",
      concepts: ["[[日记无损]]"],
      sources: [],
    },
    {
      id: "m-6",
      path: "Agent Deck/记忆/m-6.md",
      title: "模型调用不能占写入锁",
      text: "LLM 请求必须在文件锁外面执行",
      kind: "lesson",
      state: "有效",
      verified: true,
      date: "2026-11-24",
      project: "agent-deck",
      concepts: ["[[日记无损]]"],
      sources: [],
    },
  ];
}

test("记忆图谱数据建模：过滤、冲突/替代边、候选概念与邻域提取", () => {
  const entries = makeSampleEntries();
  const hitStats = { "m-1": { count: 9 }, "m-5": { count: 3 } };
  const existingNotes = new Set(["Agent Deck/记忆/m-1.md", "块级锚点.md"]);

  const model = buildMemoryGraphModel(entries, {
    includeArchived: false,
    includeSources: true,
    hitStats,
    existingNotes,
    promotionMinCount: 5,
  });

  // m-4 (已拒绝) excluded by default -> 5 memories
  assert.equal(model.stats.memories, 5);
  assert.equal(model.stats.projects, 2);
  assert.equal(model.stats.sources, 3);
  assert.equal(model.stats.conflicts, 1);

  const source = model.nodeById.get("src:[[日记/2026_11_20#^mem-111]]");
  assert.equal(source.label, "2026_11_20");
  assert.equal(source.path, "日记/2026_11_20#^mem-111");

  const cDiary = model.nodeById.get("concept:日记无损");
  assert.ok(cDiary);
  assert.equal(cDiary.memoryCount, 5);
  assert.equal(cDiary.promotionReady, true, "5 active hits without vault note marks concept promotion-ready");

  const cAnchor = model.nodeById.get("concept:块级锚点");
  assert.ok(cAnchor);
  assert.equal(cAnchor.existsInVault, true);
  assert.equal(cAnchor.promotionReady, false);

  assert.ok(model.edges.some((e) => e.edgeType === "conflict"), "conflict edge created");
  assert.ok(model.edges.some((e) => e.edgeType === "supersedes" && e.source === "mem:m-1" && e.target === "mem:m-2"), "supersededBy resolves directed edge m-1 -> m-2");

  const spot = neighborhoodOf(model, "mem:m-1", 2);
  assert.ok(spot.hop0.has("mem:m-1"));
  assert.ok(spot.hop1.has("mem:m-2"));
  assert.ok(spot.hop1.has("proj:agent-deck"));
  assert.ok(spot.hop2.has("mem:m-3"), "m-3 is 2 hops away via concept:日记无损");

  const pendingOnly = buildMemoryGraphModel(entries, { onlyPending: true });
  assert.equal(pendingOnly.stats.memories, 2);

  const conflictOnly = buildMemoryGraphModel(entries, { onlyConflicts: true });
  assert.equal(conflictOnly.stats.memories, 2);

  const withArchived = buildMemoryGraphModel(entries, { includeArchived: true });
  assert.equal(withArchived.stats.memories, 6);
});

test("项目首屏与一跳邻域：隐藏待审和旧版，从可审条目直接打开例外节点", () => {
  const entries = makeSampleEntries();
  const model = buildMemoryGraphModel(entries, { project: "Agent Deck", onlyVerified: true, rootPath: entries[0].path, includeSources: true });
  assert.equal(model.rootId, "mem:m-1");
  assert.ok(model.nodeById.has("src:[[日记/2026_11_20#^mem-111]]"));
  assert.ok(!model.nodeById.has("mem:m-5"));
  assert.ok(!model.nodeById.has("mem:m-3"));
  assert.ok(!model.nodeById.has("mem:m-2"));
  assert.equal(model.relationsById.get(model.rootId).find((rel) => rel.type === "conflict")?.other.id, "m-2");
  const pending = buildMemoryGraphModel(entries, { project: "agent-deck", onlyVerified: true, rootPath: entries[1].path });
  assert.equal(pending.rootId, "mem:m-2");
  assert.deepEqual(pending.nodes.filter((n) => n.nodeType === "memory").map((n) => n.id).sort(), ["mem:m-1", "mem:m-2"]);
});

test("已批准的术语历史按定义衔接形成替代链，补充和块级来源保持各自关系", () => {
  const change = (id, text, glossaryBefore) => ({
    id, text, glossaryBefore, path: `记忆/${id}.md`, project: "agent-deck", verified: true, status: "active",
    glossaryTerm: "Direct Recall Hook", glossaryPath: "Projects/agent-deck/术语表.md", verifiedAt: `2026-12-02T09:0${id}:00Z`,
    sourceNotes: [`[[术语更正#^mem-${id}]]`],
  });
  const entries = [change("3", "第三版", "第二版"), change("1", "第一版", "初始版"), change("2", "第二版", "第一版")];
  entries.push({ id: "detail", verified: true, project: "agent-deck", path: "记忆/补充.md", extends: ["[[记忆/3]]"] },
    { ...change("4", "待审版", "第三版"), verified: false, status: "proposed" });
  const current = buildMemoryGraphModel(entries, { onlyVerified: true, includeSources: true, rootPath: "记忆/3.md" });
  assert.deepEqual(current.termHistoryById.get("mem:3").map((entry) => entry.id), ["3", "2", "1"]);
  assert.ok(current.nodeById.has("src:[[术语更正#^mem-3]]"));
  assert.deepEqual(current.edges.find((e) => e.edgeType === "extends"), { source: "mem:detail", target: "mem:3", edgeType: "extends" });
  assert.ok(!current.nodeById.has("mem:2"));
  const history = buildMemoryGraphModel(entries, { onlyVerified: true, includeArchived: true, rootPath: "记忆/2.md" });
  assert.deepEqual(history.edges.filter((e) => e.edgeType === "supersedes").map(({ source, target }) => [source, target]), [["mem:2", "mem:1"], ["mem:3", "mem:2"]]);
});

test("记忆图谱物理布局：Force 与 Cluster（含 >40 节点 Barnes-Hut 路径）收敛且无 NaN", () => {
  const many = Array.from({ length: 48 }, (_, i) => ({
    id: `bulk-${i}`,
    path: `Agent Deck/记忆/bulk-${i}.md`,
    title: `记忆条目 ${i}`,
    text: `内容 ${i}`,
    kind: i % 2 === 0 ? "fact" : "lesson",
    state: "有效",
    verified: i % 3 === 0,
    project: `proj-${i % 4}`,
    concepts: [`[[概念-${i % 6}]]`],
    sources: [],
  }));
  const model = buildMemoryGraphModel(many);
  assert.ok(model.nodes.length > 40, "exercises Barnes-Hut quadtree branch");

  for (const layout of ["force", "cluster"]) {
    const state = seedGraphLayout(model, { layout, width: 960, height: 640 });
    if (layout === "cluster") {
      assert.equal(state.clusterCenters.size, 4);
    }
    let lastDisp = Infinity;
    for (let step = 0; step < 30; step++) {
      lastDisp = stepGraphLayout(model, state, { layout, alpha: 1 - step / 40, centerX: 480, centerY: 320 });
      assert.ok(Number.isFinite(lastDisp));
    }
    const b = graphBounds(model, state.positions);
    assert.ok(Number.isFinite(b.width) && b.width > 0 && Number.isFinite(b.height) && b.height > 0);
  }
});

function makeDomEl(tag = "div") {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const el = {
    tag,
    children: [],
    style: {},
    value: "",
    textContent: "",
    selected: false,
    width: 0,
    height: 0,
    classList: {
      add: (c) => classes.add(c),
      remove: (c) => classes.delete(c),
      toggle: (c, force) => (force === undefined ? (classes.has(c) ? classes.delete(c) : classes.add(c)) : (force ? classes.add(c) : classes.delete(c))),
      contains: (c) => classes.has(c),
    },
    addClass(cls) {
      for (const c of String(cls || "").split(/\s+/).filter(Boolean)) classes.add(c);
    },
    removeClass(cls) {
      for (const c of String(cls || "").split(/\s+/).filter(Boolean)) classes.delete(c);
    },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k) || null; },
    empty() { el.children = []; el.textContent = ""; },
    createDiv(opts = {}) { return el.createEl("div", opts); },
    createSpan(opts = {}) { return el.createEl("span", opts); },
    createEl(childTag, opts = {}) {
      const child = makeDomEl(childTag);
      if (opts.cls) child.addClass(opts.cls);
      if (opts.text != null) child.textContent = String(opts.text);
      if (opts.attr) for (const [k, v] of Object.entries(opts.attr)) child.setAttribute(k, v);
      el.children.push(child);
      return child;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    async click() {
      for (const fn of listeners.get("click") || []) await fn({ preventDefault() {}, stopPropagation() {} });
    },
    getBoundingClientRect() { return { left: 0, top: 0, width: 900, height: 600 }; },
    getContext(kind) {
      if (kind !== "2d") return null;
      return {
        save() {}, restore() {}, setTransform() {}, translate() {}, scale() {},
        fillRect() {}, strokeRect() {}, beginPath() {}, closePath() {},
        moveTo() {}, lineTo() {}, quadraticCurveTo() {}, arc() {},
        fill() {}, stroke() {}, setLineDash() {}, fillText() {},
        createRadialGradient() { return { addColorStop() {} }; },
      };
    },
    all() {
      const out = [el];
      for (const c of el.children) out.push(...c.all());
      return out;
    },
  };
  return el;
}

test("MemoryGraphView：双风格切换、交互筛选、检查抽屉动作与生命周期清理", async () => {
  assert.deepEqual(MEMORY_GRAPH_STYLES, ["editorial", "observatory"]);
  const entries = [...makeSampleEntries(), { id: "private", path: "private.md", text: "私密", private: true }];
  const reviewCalls = [];
  const openedLinks = [];
  let saved = 0;
  const plugin = {
    settings: { ui: { memoryGraphStyle: "editorial", memoryGraphLayout: "force", memoryGraphColorBy: "kind" } },
    saveSettings: async () => { saved++; },
    reviewMemories: ({ path }) => reviewCalls.push(path),
    app: {
      vault: { getFiles: () => [{ path: "Agent Deck/记忆/m-1.md", basename: "m-1" }] },
      metadataCache: {
        getFirstLinkpathDest: (target) => ["日记/2026_11_18", "日记/2026_11_20"].includes(target) ? { path: target + ".md" } : null,
      },
      workspace: { openLinkText: (target) => openedLinks.push(target) },
    },
    dreaming: {
      storeMode: true,
      cfg: { hitStats: { "m-1": { count: 4 } } },
      loadEntries: async () => entries,
      syncOverview: async () => "",
    },
  };

  const view = new MemoryGraphView({}, plugin);
  view.contentEl = makeDomEl("div");
  assert.equal(view.getViewType(), MEMORY_GRAPH_TYPE);

  await view.onOpen();
  assert.equal(view.contentEl.getAttribute("data-style"), "editorial");
  assert.equal(view.model.stats.memories, 3);
  view.onlyVerified = false;
  view.rebuildModel();

  await view.refresh({ scope: { project: "Agent Deck" }, fit: true });
  assert.ok(view.model.nodes.filter((n) => n.nodeType === "memory").every((n) => n.project === "agent-deck"));
  await view.refresh({ scope: { path: "Agent Deck/记忆/m-1.md" }, fit: true });
  assert.equal(view.focusRootId, "mem:m-1");
  assert.equal(view._clearFocus.hidden, false);
  assert.ok(view.model.edges.every(({ source, target }) => source === view.focusRootId || target === view.focusRootId));
  assert.ok(view.model.nodeById.has("src:[[日记/2026_11_20#^mem-111]]"));
  await view._clearFocus.click();
  assert.equal(view.focusRootId, "");
  await view.refresh({ scope: {} });
  view.onlyVerified = false;
  view.rebuildModel();

  // Switch between visual themes & layouts and ensure persistence
  view.setVisualStyle("observatory");
  assert.equal(view.contentEl.getAttribute("data-style"), "observatory");
  assert.equal(plugin.settings.ui.memoryGraphStyle, "observatory");
  assert.ok(saved >= 1);

  view.setLayoutMode("cluster");
  assert.equal(plugin.settings.ui.memoryGraphLayout, "cluster");
  view.setColorBy("trust");
  assert.equal(plugin.settings.ui.memoryGraphColorBy, "trust");

  // Draw explicitly into mock 2D context without errors
  view.draw();

  view.selectNode("mem:m-2", { panTo: true });
  const review = view._drawerEl.all().find((el) => el.tag === "button" && el.textContent === "审阅记忆");
  assert.ok(review);
  await review.click();
  assert.deepEqual(reviewCalls, ["Agent Deck/记忆/m-2.md"]);

  view.includeSources = true;
  view.rebuildModel();
  view.selectNode("src:[[日记/2026_11_20#^mem-111]]");
  const open = view._drawerEl.all().find(el => el.tag === "button" && /打开笔记|開啟筆記|Open note/.test(el.textContent));
  assert.ok(open);
  await open.click();
  view.selectNode("mem:m-2");
  const sourceRow = view._drawerEl.all().find(el => el.classList.contains("ad-mem-graph__relitem") && el.children.some(child => child.textContent.includes("日记/2026_11_18")));
  assert.ok(sourceRow);
  await sourceRow.click();
  view.openSourceNote("已删除的笔记#^mem-old");
  assert.deepEqual(openedLinks, ["日记/2026_11_20.md#^mem-111", "日记/2026_11_18.md#^mem-222"]);

  // Non-files storeMode renders migration prompt instead of throwing
  plugin.dreaming.storeMode = false;
  view.renderEmptyState();
  assert.equal(view._emptyEl.style.display, "flex");

  await view.onClose();
  assert.equal(view._rafId, 0);
});

test("记忆图谱集群分拆与节点尺度：无项目大库自动按类型拆岛、冷门概念保持轻量且无文本测量方法时可正常绘制", async () => {
  const mixed = Array.from({ length: 18 }, (_, i) => ({
    id: `u-${i}`,
    path: `Agent Deck/记忆/u-${i}.md`,
    title: `无项目记忆条目非常长的测试标题编号_${i}`,
    text: `正文 ${i}`,
    kind: ["fact", "preference", "lesson", "pattern"][i % 4],
    state: "有效",
    verified: i % 2 === 0,
    project: i < 2 ? "main-proj" : "",
    concepts: i === 0 ? ["[[核心概念]]", "[[边缘概念]]"] : i < 4 ? ["[[核心概念]]"] : [],
    sources: [],
  }));
  const model = buildMemoryGraphModel(mixed);
  const edgeC = model.nodeById.get("concept:边缘概念");
  const coreC = model.nodeById.get("concept:核心概念");
  assert.ok(edgeC.radius < 6.5 && edgeC.radius < coreC.radius, "degree-1 concept stays small vs hub concept");

  const st = seedGraphLayout(model, { layout: "cluster", width: 960, height: 640 });
  assert.ok(st.clusterCenters.has("__kind__:fact") && st.clusterCenters.has("__kind__:lesson"), "splits >=12 unassigned items into semantic kind islands");
  assert.ok(st.nodeClusterMap.get("mem:u-2")?.startsWith("__kind__:"));

  const plugin = {
    settings: { ui: { memoryGraphStyle: "editorial", memoryGraphLayout: "cluster", memoryGraphColorBy: "kind" } },
    saveSettings: async () => {},
    app: { vault: { getFiles: () => [] }, metadataCache: { getFirstLinkpathDest: () => null }, workspace: { openLinkText() {} } },
    dreaming: { storeMode: true, cfg: {}, loadEntries: async () => mixed },
  };
  const view = new MemoryGraphView({}, plugin);
  view.contentEl = makeDomEl("div");
  await view.onOpen();
  view.draw();
  view.setVisualStyle("observatory");
  view.zoomBy(1.25);
  view.draw();
  // Filter resulting in 0 matched nodes renders empty-filter prompt & resets cleanly; Escape clears focus/selection
  view.onlyConflicts = true;
  view.rebuildModel({ fit: true });
  assert.equal(view.model.nodes.length, 0);
  assert.equal(view._emptyEl.style.display, "flex");
  const resetBtn = view._emptyEl.all().find((el) => el.tag === "button" && el.textContent === "重置筛选");
  assert.ok(resetBtn, "renders reset filter button on 0-match filter");
  await resetBtn.click();
  assert.equal(view.onlyConflicts, false);
  assert.ok(view.model.nodes.length > 0);
  assert.equal(view._emptyEl.style.display, "none");

  await view.onClose();
});

}

// --- merged from memory-board.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');



const { groupMemories, MEMORY_STATE_ORDER } = await import("../src/ui/memory/memory-board.js");

test("记忆看板：按 state 分列，未知状态落回有效列", () => {
  const entries = [
    { path: "a", state: "有效" }, { path: "b", state: "有效" },
    { path: "c", state: "已拒绝" }, { path: "d", state: "已被替代" },
    { path: "e" }, { path: "f", state: "乱写" },
  ];
  const columns = groupMemories(entries);
  assert.deepEqual(columns.map((c) => c.state), MEMORY_STATE_ORDER);
  assert.equal(columns[0].items.length, 4, "有效 + 未填 + 未知都归到有效列");
  assert.equal(columns[1].items.length, 1);
  assert.equal(columns[2].items.length, 1);
  assert.deepEqual(columns.flatMap((c) => c.items).map((e) => e.path).sort(), ["a", "b", "c", "d", "e", "f"]);
});

test("记忆看板：空目录不炸，三列都在", () => {
  const columns = groupMemories([]);
  assert.equal(columns.length, 3);
  assert.ok(columns.every((c) => c.items.length === 0));
});

test("来源角标只解析 frontmatter 里的双链与块号，不碰正文", async () => {
  const { sourceRefs } = await import("../src/ui/memory/memory-board.js");
  const refs = sourceRefs({ sources: ["[[日记/2026_11_06#^mem-730d323d]]（用户日志，第 15 行）；原文：…", "[[日记/2026_11_13]]（用户日志，第 148 行）；原文：…"] });
  assert.equal(refs.length, 2);
  assert.deepEqual(refs[0], { path: "日记/2026_11_06", blockId: "mem-730d323d", raw: "[[日记/2026_11_06#^mem-730d323d]]（用户日志，第 15 行）；原文：…" });
  assert.equal(refs[1].blockId, "");
  assert.deepEqual(sourceRefs({}), []);
  assert.deepEqual(sourceRefs({ sources: ["没有双链"] }), []);
});

test("记忆看板：多次刷新后拖入文件只触发一次导入弹窗", async () => {
  const { MemoryBoardView } = await import("../src/ui/memory/memory-board.js");
  const makeEl = () => {
    const listeners = new Map();
    const el = {
      children: [],
      addClass() {},
      removeClass() {},
      empty() { this.children = []; },
      createDiv() { return makeEl(); },
      createSpan() { return makeEl(); },
      createEl() { return makeEl(); },
      addEventListener(type, fn) {
        if (!listeners.has(type)) listeners.set(type, []);
        listeners.get(type).push(fn);
      },
      async dispatch(type, evt) {
        for (const fn of listeners.get(type) || []) await fn(evt);
      },
    };
    return el;
  };

  let opened = 0;
  const plugin = {
    dreaming: { loadEntries: async () => [] },
    openMemoryImport() { opened++; },
  };
  const view = new MemoryBoardView({}, plugin);
  view.contentEl = makeEl();
  await view.onOpen();
  await view.refresh();
  await view.refresh();

  await view.contentEl.dispatch("drop", {
    preventDefault() {},
    stopPropagation() {},
    dataTransfer: {
      files: [{ name: "note.md", lastModified: 1700000000000, text: async () => "- 用户偏好中文回复" }],
    },
  });
  assert.equal(opened, 1);
});

}

// --- merged from planner.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { buildPlanMarkdown, parsePlan, planSlug, plannerPrompt } = await import('../src/memory/planner.js');
const { extractTaskBoardGroups } = await import('../src/projects/workbench.js');

test("解析规划：容忍代码块与前后废话，过长的步骤被截断", () => {
  const plan = parsePlan('```json\n{"title":"上线看板","steps":[{"step":"写接口","acceptance":"接口文档 + 单测通过"},{"step":"接看板","acceptance":"拖动后 md 变化"}]}\n```');
  assert.equal(plan.title, "上线看板");
  assert.equal(plan.steps.length, 2);
  assert.equal(plan.steps[1].acceptance, "拖动后 md 变化");
  assert.throws(() => parsePlan("没有 JSON"), /格式不正确/);
  assert.throws(() => parsePlan('{"steps":[]}'), /可执行步骤/);
  const many = parsePlan(JSON.stringify({ steps: Array.from({ length: 15 }, (_, i) => ({ step: `第 ${i} 步`, acceptance: "ok" })) }));
  assert.equal(many.steps.length, 10);
});

test("生成的 task.md 能被现有分形看板直接解析成「一个母项 + 多个步骤」", () => {
  const text = buildPlanMarkdown({ title: "上线看板", goal: "让看板绑 task.md", steps: [{ step: "写接口", acceptance: "单测通过" }, { step: "接看板", acceptance: "拖动后 md 变化" }], at: "2026-11-18T00:00:00.000Z" });
  assert.match(text, /^- 任务：让看板绑 task\.md$/m);
  const groups = extractTaskBoardGroups(text, { trackedIds: new Set(), trigger: "@" });
  assert.equal(groups.length, 1, "整份计划正好是一个看板根");
  assert.equal(groups[0].title, "任务：让看板绑 task.md");
  assert.equal(groups[0].cards.length, 2, "两个步骤成为两张卡");
  assert.ok(groups[0].cards.every((c) => c.column));
});

test("文件名 slug 去掉非法字符但不为空", () => {
  assert.equal(planSlug("上线/看板#1"), "上线看板1");
  assert.equal(planSlug(""), "任务");
  assert.ok(plannerPrompt("目标").includes("目标"));
});

test("文件级看板：普通清单（spec/规则）没有母项也能合成一个看板根", () => {
  const spec = [
    "---", "type: 规格", "---", "",
    "# 记忆注入规格", "",
    "- TODO 派发前必须显示注入内容",
    "  - 验收：能看见并删掉某条记忆",
    "- TODO 拒绝后不再注入",
    "  - 验收：拒绝过的记忆不出现在 prompt",
    "",
  ].join("\n");
  assert.equal(extractTaskBoardGroups(spec, { fileBoard: false }).length, 0, "不开文件级看板时不硬造");
  const groups = extractTaskBoardGroups(spec, { fileBoard: true });
  assert.equal(groups.length, 1);
  assert.equal(groups[0].fileBoard, true);
  assert.equal(groups[0].title, "记忆注入规格", "标题取一级标题");
  assert.equal(groups[0].cards.length, 2, "顶层两条直接成为卡片");
  assert.equal(groups[0].line, 5, "锚点落在第一条卡片前一行，标题仍可见");
});

test("规划提示词强制 JSON，并带一次补救提示", async () => {
  const { plannerPrompt, plannerFixPrompt } = await import("../src/memory/planner.js");
  assert.match(plannerPrompt("目标X"), /第一个字符必须是 \{/);
  assert.match(plannerPrompt("目标X"), /\{"title"/);
  assert.match(plannerFixPrompt("我建议先确认工作区"), /不是合法 JSON/);
  assert.match(plannerFixPrompt("我建议先确认工作区"), /我建议先确认工作区/);
});

}

// --- merged from workbench-note.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { buildWorkbenchNote } = await import('../src/projects/workbench-note.js');

test("工作台总览：列出看板文件、记忆统计、最近规划，并给出生成入口", () => {
  const text = buildWorkbenchNote({
    boardFiles: ["Agent Deck/任务/a.md", "Agent Deck/规格/b.md"],
    memory: { total: 33, pending: 30, noSource: 1 },
    tasks: ["Agent Deck/任务/a.md"],
    at: "2026-11-18T04:00Z",
  });
  assert.match(text, /\[\[Agent Deck\/任务\/a\|a\]\]/);
  assert.match(text, /\| 总数 \| 33 \|/);
  assert.match(text, /\| 待确认 \| 30 \|/);
  assert.match(text, /\| 无来源 \| 1 \|/);
  assert.match(text, /最近任务规划[\s\S]*Agent Deck\/任务\/a/);
  assert.match(text, /命令面板 → 记忆：逐条审阅/);
});

test("工作台总览：没有产物时给可执行的下一步，而不是空白", () => {
  const text = buildWorkbenchNote({ boardFiles: [], memory: {}, tasks: [] });
  assert.match(text, /还没有看板文件/);
  assert.match(text, /还没有生成过任务规划/);
  assert.match(text, /\| 总数 \| 0 \|/);
});

test("技能卡：frontmatter 里的真实路径能被读回，技能双链能被识别", async () => {
  const { skillCardMarkdown, cardPathOf, skillRefIn, describeSkill } = await import("../src/infra/skill-cards.js");
  const skill = { name: "agent-reach", source: "dsh", file: "/Users/x/.dsh/skills/agent-reach/SKILL.md", real: "/Users/x/.config/skillshare/skills/data/agent-reach", description: "联网就用它" };
  const card = skillCardMarkdown(skill, "2026-11-18");
  assert.equal(cardPathOf(card), skill.file);
  assert.match(card, /^type: 技能$/m);
  assert.ok(card.includes("[[技能/agent-reach]]"), "卡片正文给出可复制的双链");
  const draft = `---\nskill: "[[技能/agent-reach]]"\n---\n正文`;
  assert.equal(skillRefIn(draft), "agent-reach");
  assert.equal(skillRefIn("- TODO 用 [[技能/agent-reach|联网]] 查东西"), "agent-reach");
  const meta = describeSkill('---\nname: x\ndescription: >\n  一句话描述\n---\n正文');
  assert.equal(meta.name, "x");
  assert.match(meta.description, /一句话描述/);
});

test("技能卡：人改过正文就不再覆盖，上游路径仍刷新", async () => {
  const { skillCardMarkdown, nextCardContent } = await import("../src/infra/skill-cards.js");
  const skill = { name: "x", source: "dsh", file: "/a/SKILL.md", real: "/a", description: "描述" };
  const first = skillCardMarkdown(skill, "2026-11-18");
  assert.equal(nextCardContent(skill, first, "2026-11-19").edited, false, "没改就正常覆盖");
  const mine = first.replace("描述", "我自己加的批注");
  const kept = nextCardContent(skill, mine, "2026-11-19");
  assert.equal(kept.edited, true);
  assert.match(kept.content, /我自己加的批注/);
  assert.match(kept.content, /^edited: true$/m);
  assert.match(kept.content, /synced_at: 2026-11-19/);
  assert.equal(nextCardContent(skill, kept.content, "2026-11-20").edited, true, "再刷新仍然保留");
});

}
