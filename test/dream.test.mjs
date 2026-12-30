// Consolidated test suite: dream.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from dream.test.mjs ---
{
const { test: __wrapTest } = await import("node:test");
__wrapTest('merged suite: dream.test.mjs', async () => {
const { default: assert } = await import('node:assert/strict');
const { Dreaming, parseMemories, profileWithDream, evidenceBlocks, notePath, DREAM_START, DREAM_END } = await import('../src/dream/dream.js');
const { DEFAULTS, deepMerge, journalPath, dayKeyToday } = await import('../src/constants.js');
const sources = new Map([['S1',{kind:'user',text:'以后请用中文回复'}],['S2',{kind:'ai',text:'构建完成'}]]);
const answer = (memories) => JSON.stringify({memories});
const fact = {text:'偏好中文回复',kind:'preference',sources:['S1'],quotes:[{source:'S1',text:'以后请用中文回复'}]};
assert.equal(parseMemories(answer([fact,fact]),sources).length,1);
assert.throws(()=>parseMemories(answer([{...fact,sources:['unknown']}]),sources),/来源/);
assert.throws(()=>parseMemories(answer([{...fact,sources:['S2']}]),sources),/AI/);
assert.throws(()=>parseMemories(answer([{...fact,text:'<!-- break -->'}]),sources));
assert.throws(()=>parseMemories('not json',sources));
assert.equal(parseMemories(answer([{...fact,kind:'lesson',sources:['S2'],quotes:[{source:'S2',text:'构建完成'}]}]),sources).length,1);
for (const path of ['../memory.md','/tmp/m.md','C:/m.md','a/../m.md']) assert.throws(()=>notePath(path));
let profile = '用户原本写的\n\n## 最近\n原来的内容\n';
const merged = profileWithDream(profile,'记忆一');
assert.equal(profileWithDream(merged,'记忆一'),merged);
const replaced = profileWithDream(merged,'记忆二');
assert.ok(replaced.startsWith(profile.trimEnd())); assert.ok(!replaced.includes('记忆一'));
assert.throws(()=>profileWithDream(profile+DREAM_START,'new'));
assert.throws(()=>profileWithDream(DREAM_END+DREAM_START,'new'));
const files = new Map(), notices = [];
const settings = deepMerge(structuredClone(DEFAULTS), { dream: { scope: 'all' } });
const vault = {getAbstractFileByPath:(path)=>files.has(path)?{path}:null,read:async(f)=>files.get(f.path),modify:async(f,t)=>files.set(f.path,t),process:async(f,fn)=>files.set(f.path,fn(files.get(f.path))),create:async(p,t)=>{files.set(p,t);return {path:p}},createFolder:async(p)=>files.set(p,'')};
const p = { settings,jobs:{},app:{vault,plugins:{getPlugin:()=>({companion:{cfg:{profilePath:'陪伴.md'}}})},workspace:{openLinkText:async()=>{}}},saveSettings:async()=>{},notice:(t)=>notices.push(t)};
files.set('陪伴.md',profile);
files.set(journalPath(p.app,settings,dayKeyToday(settings)), '- TODO 用户日志：以后请用中文回复\n  - 💬 AI 记录：构建完成');
let calls=0;
const dream = new Dreaming(p,async()=>{calls++;files.set(settings.dream.path,'# 手工维护\n手动补的记忆');return answer([fact]);});
assert.equal(DEFAULTS.dream.enabled, false);
assert.equal(DEFAULTS.dream.share.enabled, false);
await dream.tick();
assert.equal(calls, 0);
settings.dream.syncProfile=true;
const evidence = await dream.collect();
assert.equal(evidence.get('S1').kind,'user'); assert.equal(evidence.get('S2').kind,'ai');
assert.ok(!evidence.get('S1').text.includes('构建完成'));
await dream.run();
const memory = files.get(settings.dream.path);
assert.ok(memory.includes('手动补的记忆')); assert.ok(memory.includes('[[日记/')); assert.ok(memory.includes('偏好中文回复'));
assert.ok(files.get('陪伴.md').includes('用户原本写的')); assert.ok(files.get('陪伴.md').includes('偏好中文回复'));
await dream.run(); assert.equal(calls,1); assert.equal(files.get(settings.dream.path),memory);
const exported = await dream.exportMemory(); assert.equal(files.get(exported),memory);
settings.dream.enabled=true;
await dream.tick(); assert.equal(calls,1);
files.set(journalPath(p.app,settings,dayKeyToday(settings)), '- TODO 新增记录：以后请用中文回复');
dream.model=async()=> 'invalid';
await dream.run(); assert.equal(files.get(settings.dream.path),memory); assert.ok(settings.dream.lastError);
settings.dream.lastRun=0; settings.dream.lastAttempt=Date.now();
await dream.tick(); assert.equal(files.get(settings.dream.path),memory);
dream.model=async()=>{await new Promise(r=>setTimeout(r,20));calls++;return answer([])};
await Promise.all([dream.run(),dream.run()]); assert.equal(calls,2);

{
 // Pin as a chapter：Dreaming 优先装入 pinned 记录，同时继续剥离 <!-- ad-pin --> 注释并保持 AI/user 来源边界
 const pinnedDoc = [
  '- DOING 大任务',
  '  - 💬 普通废话：' + '填充噪声。'.repeat(7000),
  '  - 💬 关键决定：优先支持双平台发布验收 <!-- ad-turn:x:1 --> <!-- ad-pin -->',
 ].join('\n');
 const blocks = evidenceBlocks(pinnedDoc, '日记/big.md');
 assert.equal(blocks.find((b) => b.text.includes('普通废话'))?.pinned, undefined);
 const pinnedBlock = blocks.find((b) => b.text.includes('关键决定'));
 assert.equal(pinnedBlock?.pinned, true);
 assert.ok(!pinnedBlock.text.includes('ad-pin'));

 const files2 = new Map();
 const settings2 = deepMerge(DEFAULTS, { dream: { path: '记忆.md' } });
 const todayPath = journalPath({ vault: {} }, settings2, dayKeyToday(settings2));
 files2.set(todayPath, pinnedDoc);
 const vault2 = {
  getAbstractFileByPath: (path) => files2.has(path) ? { path } : null,
  read: async (f) => files2.get(f.path),
  modify: async (f, t) => files2.set(f.path, t),
  process: async (f, fn) => files2.set(f.path, fn(files2.get(f.path))),
  create: async (p, t) => { files2.set(p, t); return { path: p }; },
  createFolder: async (p) => files2.set(p, ''),
 };
 const seenPrompts = [];
 const dream2 = new Dreaming({ settings: settings2, jobs: {}, app: { vault: vault2, plugins: {} }, saveSettings: async () => {}, notice() {} }, async (prompt) => {
  seenPrompts.push(prompt);
  return JSON.stringify({ memories: [] });
 });
 await dream2.run(true, { drain: false });
 assert.equal(seenPrompts.length, 1);
 assert.ok(seenPrompts[0].includes('关键决定') && seenPrompts[0].includes('"pinned":true'), 'single-batch budget prioritizes pinned block ahead of early filler');
}
console.log('PASS dreaming: evidence validation, AI/user separation, manual edits, profile preservation, idempotency, export, retry and concurrency');

});
}

// --- merged from dream-context.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');



const { pickMemories, memorySection, memoryEntries, Dreaming } = await import("../src/dream/dream.js");
const { registerContextResolver, buildDelegationPayload } = await import("../src/delegation/harness.js");

const MEMORY = [
  "# Agent Deck 长期记忆",
  "",
  "- **项目经验**：需求会在执行中变化的任务适合 advisor 策略，让便宜模型执行、强模型只在定方案时出主意。 ^dream-aaa",
  "  - 状态：有效",
  "- **偏好**：写提交信息时喜欢把动机写清楚。 ^dream-bbb",
  "  - 状态：有效",
  "- **待验证规律**：用户可能更喜欢先看结论再看过程。 ^dream-ccc",
  "  - 状态：有效",
  "- **偏好**：不喜欢被反复追问同一个问题。 ^dream-ddd",
  "  - 状态：已拒绝",
  "",
].join("\n");

function makePlugin(memory = MEMORY, { inject = true } = {}) {
  const plugin = {
    settings: { dream: { path: "Agent Deck/长期记忆.md", inject }, delegate: { confirmFirst: false } },
    app: {
      vault: {
        getAbstractFileByPath: (p) => (p === "Agent Deck/长期记忆.md" && memory != null ? { path: p } : null),
        read: async () => memory,
      },
      metadataCache: { getFirstLinkpathDest: () => null },
    },
    readNote: async () => "",
  };
  plugin.dreaming = new Dreaming(plugin);
  return plugin;
}

test("pickMemories 按任务词面挑出相关记忆，跳过已拒绝条目", () => {
  const entries = memoryEntries(MEMORY);
  assert.equal(entries.length, 4);
  const picked = pickMemories(entries, "用 advisor 策略把这块重构一次");
  assert.equal(picked.length, 1);
  assert.match(picked[0].text, /advisor/);
});

test("pickMemories 词面完全不重叠时不注入", () => {
  assert.deepEqual(pickMemories(memoryEntries(MEMORY), "量子色动力学与胶子禁闭"), []);
  assert.deepEqual(pickMemories(memoryEntries(MEMORY), ""), []);
});

test("pickMemories 只共用一个词时不注入（避免功能词巧合）", () => {
  // 真实库实测："设置"这类单词重合基本是噪音，宁可漏也不要塞。
  assert.deepEqual(pickMemories(memoryEntries(MEMORY), "帮我调整一下设置页"), []);
  const one = [{ kind: "lesson", text: "在 RAG 系统里通过设置余弦相似度来拒答", state: "有效" }];
  assert.deepEqual(pickMemories(one, "帮我改一下设置页的样式"), []);
});

test("pickMemories 遵守条数上限", () => {
  const many = Array.from({ length: 8 }, (_, i) => ({ kind: "fact", text: `重构偏好第 ${i} 条`, state: "有效" }));
  assert.equal(pickMemories(many, "重构偏好", { limit: 2 }).length, 2);
});

test("pickMemories 超预算时整条跳过，不截半句", () => {
  const long = [{ kind: "fact", text: "重构偏好" + "很长的补充说明".repeat(40), state: "有效" }];
  assert.deepEqual(pickMemories(long, "重构偏好", { maxChars: 50 }), []);
});

test("memorySection 带出长期记忆说明并标注待验证推断", () => {
  const section = memorySection(pickMemories(memoryEntries(MEMORY), "想先看结论"));
  assert.match(section, /长期记忆/);
  assert.match(section, /待验证推断/);
  assert.match(section, /先看结论/);
});

test("Dreaming.contextSection 在开关关闭或没有重叠时返回空串", async () => {
  const offPlugin = makePlugin(MEMORY, { inject: false });
  assert.equal(await offPlugin.dreaming.contextSection("用 advisor 策略重构"), "");
  const plugin = makePlugin(MEMORY);
  assert.equal(await plugin.dreaming.contextSection("量子色动力学"), "");
  assert.equal(await plugin.dreaming.contextSection(""), "");
  assert.equal(await makePlugin(null).dreaming.contextSection("用 advisor 策略重构"), "");
});

test("派发上下文带上长期记忆段落，关掉开关后不再出现", async () => {
  const text = "用 advisor 策略把这块重构一次";
  const dispatch = async (plugin) => {
    const off = registerContextResolver({
      name: "dream-memory-test",
      resolve: async (ctx) => {
        const section = await plugin.dreaming.contextSection(ctx.block?.text || "");
        return section ? { section } : null;
      },
    });
    try {
      return await buildDelegationPayload({
        plugin,
        file: { path: "日记/2026_11_18.md" },
        lines: [text],
        block: { start: 0, end: 0, indent: 0, text },
      });
    } finally {
      off();
    }
  };
  const on = await dispatch(makePlugin(MEMORY));
  assert.match(on.prompt, /长期记忆/);
  assert.match(on.prompt, /advisor/);
  assert.doesNotMatch(on.prompt, /不喜欢被反复追问/);
  const off = await dispatch(makePlugin(MEMORY, { inject: false }));
  assert.doesNotMatch(off.prompt, /长期记忆/);
});

test("注入的记忆带来源块号，Agent 可以回去核原文", async () => {
  const { serializeMemoryFile, parseMemoryFile } = await import("../src/memory/store.js");
  const entry = parseMemoryFile(serializeMemoryFile({ id: "m-x", kind: "preference", text: "先看结论", state: "有效", date: "2026-11-18", sources: ["[[日记/2026_11_06#^mem-730d323d]]（用户日志，第 15 行）；原文：先看结论"] }));
  const section = memorySection(pickMemories([entry], "先看结论"));
  assert.match(section, /\n来源：\[\[日记\/2026_11_06#\^mem-730d323d\]\]$/, "来源收在文末一行");
  assert.ok(!section.includes("**"), "注入给 AI 的文本不带加粗符号");
  assert.match(section, /^- 偏好：先看结论$/m, "每条仍然是一句干净的话");
});

test("任务域分流与单条剔除：代码项目过滤无关个人事实，同项目经验提权，excludeIds 生效", async () => {
  const corpus = [
    { id: "m-sleep", kind: "fact", type: "事实", state: "有效", text: "用户需要 7.5 小时睡眠并采用 R90 睡眠周期法" },
    { id: "m-proj", kind: "lesson", type: "项目经验", state: "有效", project: "agent-deck", text: "在 agent-deck 项目构建脚本中必须检查 SLEEP 周期常量与构建配置" },
    { id: "m-other", kind: "lesson", type: "项目经验", state: "有效", project: "other-app", text: "other-app 的构建配置采用 webpack" },
  ];
  const plugin = makePlugin(null);
  plugin.settings.dream.store = "files";
  plugin.dreaming.loadEntries = async () => corpus;

  const codeRes = await plugin.dreaming.pickContext("排查 agent-deck 构建周期与 R90 睡眠配置", { projectName: "agent-deck", isCodeProject: true });
  assert.ok(codeRes.picked.some((e) => e.id === "m-proj"), "代码项目命中自身 lesson");
  assert.ok(!codeRes.picked.some((e) => e.id === "m-sleep"), "代码项目过滤个人生活 fact（防噪音）");

  const personalRes = await plugin.dreaming.pickContext("调整 R90 睡眠周期", { projectName: "", isCodeProject: false });
  assert.ok(personalRes.picked.some((e) => e.id === "m-sleep"), "非代码/个人任务可正常召回个人 fact");

  const excludedRes = await plugin.dreaming.pickContext("排查 agent-deck 构建周期", { projectName: "agent-deck", isCodeProject: true, excludeIds: ["m-proj"] });
  assert.ok(!excludedRes.picked.some((e) => e.id === "m-proj"), "确认框取消勾选的条目不再注入");
});

test("OKF 精度与信任分级：代码项目保留设计类事实、屏蔽过期记忆、人工确认高于未确认 AI 提案", async () => {
  const corpus = [
    { id: "m-design", kind: "fact", type: "事实", state: "有效", provenance: "user-log", text: "在设计信息流块的排序与交互时，按自定义 Pin 与双击 Zoom In 排布", sources: ["[[日记/2026_11_20]]（用户日志，第 9—9 行）；原文：排序"] },
    { id: "m-stale", kind: "lesson", type: "项目经验", state: "有效", staleAfter: "2020-01-01", text: "2020 年旧版信息流排序交互草稿已经失效" },
    { id: "m-ai-prop", kind: "lesson", type: "项目经验", state: "有效", verified: false, provenance: "ai-log", text: "AI 记录建议信息流排序增加动画参数，该方案尚未实施" },
    { id: "m-human", kind: "lesson", type: "项目经验", state: "有效", verified: true, provenance: "user-log", text: "信息流排序规则以 Pin 优先并与访问次数联动", project: "info-feed" },
  ];
  const plugin = makePlugin(null);
  plugin.settings.dream.store = "files";
  plugin.dreaming.loadEntries = async () => corpus;

  const res = await plugin.dreaming.pickContext("设计信息流 Pin 块排序与双击 Zoom In 交互", { projectName: "info-feed", isCodeProject: true });
  assert.ok(res.picked.some((e) => e.id === "m-design"), "多维命中的设计类 fact 不被一刀切过滤");
  assert.ok(!res.picked.some((e) => e.id === "m-stale"), "超过 stale_after 的条目默认不注入");
  const idxHuman = res.picked.findIndex((e) => e.id === "m-human");
  const idxAi = res.picked.findIndex((e) => e.id === "m-ai-prop");
  assert.ok(idxHuman >= 0 && (idxAi < 0 || idxHuman < idxAi), "人工已确认经验优先于未确认 AI 提案");
  assert.match(res.section, /已确认/);
  if (idxAi >= 0) assert.match(res.section, /AI提炼·未确认/);
});

test("图谱 2 跳检索：任务通过 [[概念]]/father 连通时，零词面重叠的记忆也能被召回", async () => {
  const corpus = [
    { id: "m-hop1", kind: "preference", type: "偏好", state: "有效", concepts: ["[[视频口播]]"], text: "口播开篇先抛核心问题再展开分析" },
    { id: "m-hop2", kind: "fact", type: "事实", state: "有效", concepts: ["[[视觉隐喻]]"], text: "讲解机制优先采用生活中的具体物件作类比" },
  ];
  const plugin = makePlugin(null);
  plugin.settings.dream.store = "files";
  plugin.dreaming.loadEntries = async () => corpus;
  plugin.dreaming.buildConceptCatalog = () => ({ items: [{ term: "视频口播", low: "视频口播", noteName: "视频口播", path: "Concepts/视频口播.md", tier: "strict", isAscii: false, norm: "视频口播" }], byNorm: new Map([["视频口播", "视频口播"]]) });
  plugin.dreaming.buildConceptParents = () => new Map([["视频口播", ["视觉隐喻"]]]);

  const res = await plugin.dreaming.pickContext("准备下期脚本开头", { refs: ["视频口播"], isCodeProject: false });
  assert.ok(res.picked.some((e) => e.id === "m-hop1"), "1 跳关联记忆被召回");
  assert.ok(res.picked.some((e) => e.id === "m-hop2"), "2 跳 father 概念记忆被召回");
  assert.match(res.details.find((d) => d.entry.id === "m-hop2").why.join(","), /图谱:/);

  // projectName 不应作为零词面图谱种子把无关同项目记忆全量灌入
  const projCorpus = [
    { id: "m-p-unrel", kind: "lesson", state: "有效", project: "Agent Deck", projectLink: "[[Agent Deck]]", text: "多端协作需配置独立工作树分支隔离" },
    { id: "m-p-hit", kind: "lesson", state: "有效", project: "Agent Deck", projectLink: "[[Agent Deck]]", text: "发布检查运行 npm run check:deploy" },
  ];
  plugin.dreaming.loadEntries = async () => projCorpus;
  const projRes = await plugin.dreaming.pickContext("修一个 css 颜色对齐细节", { projectName: "Agent Deck", isCodeProject: true });
  assert.equal(projRes.picked.length, 0, "任务词面与项目无关时，projectName 不得强行灌入无关同项目记忆");
});

test("P0: pickContext 分离常驻画像与动态检索、保留轻归因提示并支持提取规则读取", async () => {
  const today = new Date().toISOString().slice(0, 10);
  const corpus = [
    { id: "m-static", kind: "preference", type: "偏好", state: "有效", verified: true, alwaysInject: true, date: today, text: "先给结论再展开细节" },
    { id: "m-static-unv", kind: "preference", type: "偏好", state: "有效", verified: false, alwaysInject: true, date: today, text: "未确认条目不进常驻" },
    { id: "m-dyn", kind: "lesson", type: "项目经验", state: "有效", verified: true, project: "agent-deck", date: today, text: "agent-deck 发布前必须运行 build 与 lint" },
    { id: "m-life", kind: "fact", type: "事实", state: "有效", verified: true, date: today, text: "每周三固定打羽毛球一小时" },
  ];
  const plugin = makePlugin(null);
  plugin.settings.dream.store = "files";
  plugin.settings.dream.dir = "Agent Deck/记忆";
  plugin.dreaming.loadEntries = async () => corpus;
  const rulesText = "## 优先记住\n- 用户明确做出的架构权衡与边界条件\n\n## 跳过不记\n- 一次性报错堆栈\n";
  plugin.app.vault.getAbstractFileByPath = (p) => (p === "Agent Deck/记忆/提取规则.md" ? { path: p } : null);
  plugin.app.vault.read = async (f) => (f?.path === "Agent Deck/记忆/提取规则.md" ? rulesText : "");

  const ctx = await plugin.dreaming.pickContext("运行 agent-deck build 与 lint 验证", { projectName: "agent-deck", isCodeProject: true });
  assert.equal(ctx.staticPicked.length, 1);
  assert.equal(ctx.staticPicked[0].id, "m-static");
  assert.match(ctx.staticSection, /常驻个人画像与偏好/);
  assert.match(ctx.section, /\[记忆\]/);
  assert.ok(ctx.picked.some((e) => e.id === "m-dyn"));
  assert.ok(!ctx.picked.some((e) => e.id === "m-static"), "dynamic section 去重，不重复列出 staticPicked");
  assert.ok(!ctx.picked.some((e) => e.id === "m-life"), "代码项目不注入生活事实");

  const rules = await plugin.dreaming.readExtractionRules();
  assert.match(rules, /用户明确做出的架构权衡与边界条件/);
});

test("P1: pickContext 对命中母规则二跳拉出 extends 子细则，且提取 Prompt 包含三分法与 event_date", async () => {
  const { buildExtractionPrompt, buildConsolidationPrompt } = await import("../src/dream/entries.js");
  const extPrompt = buildExtractionPrompt();
  assert.match(extPrompt, /event_date/);
  assert.match(extPrompt, /extends/);
  const conPrompt = buildConsolidationPrompt();
  assert.match(conPrompt, /extends/);

  const plugin = makePlugin(null);
  plugin.settings.dream.store = "files";
  plugin.dreaming.loadEntries = async () => [
    {
      id: "m-base",
      name: "esbuild打包基线",
      path: "Agent Deck/记忆/esbuild打包基线.md",
      kind: "lesson",
      type: "项目经验",
      state: "有效",
      verified: true,
      project: "agent-deck",
      date: "2026-12-01",
      text: "esbuild 打包插件必须保持外部依赖列表稳定",
    },
    {
      id: "m-ext-child",
      name: "esbuild样式例外",
      path: "Agent Deck/记忆/esbuild样式例外.md",
      kind: "lesson",
      type: "项目经验",
      state: "有效",
      verified: true,
      project: "agent-deck",
      extends: ["[[Agent Deck/记忆/esbuild打包基线]]"],
      date: "2026-12-01",
      eventDate: "2025-05-01",
      text: "补充例外：css 入口只能保留 @import 语句",
    },
  ];
  const ctx = await plugin.dreaming.pickContext("修改 esbuild 打包 插件 配置", {
    projectName: "agent-deck",
    isCodeProject: true,
  });
  assert.ok(ctx.picked.some((e) => e.id === "m-base"), "直接关键词命中母规则");
  assert.ok(ctx.picked.some((e) => e.id === "m-ext-child"), "即使查询未含 css，也应经 extends 强关联拉出子细则");
  const childDetail = ctx.details.find((d) => d.entry.id === "m-ext-child");
  assert.ok(childDetail?.why?.some((w) => w.includes("细则关联") || w.includes("补充细则")), `应标出细则关联理由：${childDetail?.why}`);
});

test("P2: hitStats 温和封顶加分、>90 天零命中 AI 衰减候选、>=5 次命中常驻晋升与健康报告", async () => {
  const { scoreMemoryEntry, rawTerms } = await import("../src/core/memory-query-core.js");
  const { collectDecayCandidates, collectProfilePromotionHints, formatHealthReport } = await import("../src/dream/entries.js");
  const nowMs = Date.parse("2026-12-02T00:00:00Z");

  // 1) scoreMemoryEntry 仅对 verified && count >= 3 给 <= 0.35 温和加分
  const baseEntry = { id: "m-hit-v", kind: "lesson", state: "有效", status: "active", verified: true, date: "2026-10-01", text: "SQLite 索引重建后需清理内存缓存" };
  const unvEntry = { ...baseEntry, id: "m-hit-u", verified: false };
  const q = rawTerms("SQLite 索引重建 清理内存缓存");
  const s0 = scoreMemoryEntry(baseEntry, q, { nowMs, hitStats: { "m-hit-v": { count: 2 } } });
  const s5 = scoreMemoryEntry(baseEntry, q, { nowMs, hitStats: { "m-hit-v": { count: 5 } } });
  const sCap = scoreMemoryEntry(baseEntry, q, { nowMs, hitStats: { "m-hit-v": { count: 500 } } });
  const sUnv = scoreMemoryEntry(unvEntry, q, { nowMs, hitStats: { "m-hit-u": { count: 20 } } });
  const sUnv0 = scoreMemoryEntry(unvEntry, q, { nowMs, hitStats: {} });
  assert.ok(s5.score > s0.score && s5.why.includes("高频:5"));
  assert.ok(sCap.score - s0.score <= 0.3501, "高频加分必须有 <=0.35 上限");
  assert.equal(sUnv.score, sUnv0.score, "未确认条目不得享受 hitStats 加分");

  // 2) collectDecayCandidates (>90天 0命中 未确认 ai-log) & collectProfilePromotionHints (>=5次 已确认未置顶偏好)
  const corpus = [
    { id: "m-decay", path: "Agent Deck/记忆/decay.md", kind: "lesson", state: "有效", provenance: "ai-log", verified: false, date: "2026-06-01", sources: [], text: "超期零命中纯 AI 经验" },
    { id: "m-ver-old", path: "Agent Deck/记忆/verold.md", kind: "lesson", state: "有效", provenance: "ai-log", verified: true, date: "2026-06-01", sources: [], text: "已确认老经验不得进衰减" },
    { id: "m-ai-hit", path: "Agent Deck/记忆/aihit.md", kind: "lesson", state: "有效", provenance: "ai-log", verified: false, date: "2026-06-01", sources: [], text: "近期仍命中的未确认 AI 经验" },
    { id: "m-promo", path: "Agent Deck/记忆/promo.md", kind: "preference", state: "有效", provenance: "user-log", verified: true, alwaysInject: false, date: "2026-10-01", sources: ["[[日记/x]]"], text: "高频命中但未置顶偏好" },
    { id: "m-already", path: "Agent Deck/记忆/already.md", kind: "preference", state: "有效", provenance: "user-log", verified: true, alwaysInject: true, date: "2026-10-01", sources: ["[[日记/y]]"], text: "已置顶偏好不重复推荐" },
  ];
  const stats = { "m-ai-hit": { count: 2 }, "m-promo": { count: 6 }, "m-already": { count: 10 } };
  const decay = collectDecayCandidates(corpus, stats, { nowMs });
  assert.deepEqual(decay.map((e) => e.id), ["m-decay"]);
  const promos = collectProfilePromotionHints(corpus, stats, { minHits: 5 });
  assert.deepEqual(promos.map((x) => x.entry.id), ["m-promo"]);

  // 3) formatHealthReport 包含两个新板块
  const plugin = makePlugin(null);
  plugin.settings.dream.store = "files";
  plugin.settings.dream.hitStats = stats;
  plugin.dreaming.loadEntries = async () => corpus;
  const rep = await plugin.dreaming.healthReport();
  assert.match(rep, /睡眠衰减候选（>90天零命中未确认AI） \| 1 \|/);
  assert.match(rep, /常驻画像晋升建议（命中≥5次偏好） \| 1 \|/);
  assert.match(rep, /高频命中但未置顶偏好/);

  // 4) consolidate dryRun 优先纳入 zeroHit90dAi 并透传 hits 计数
  let capturedPrompt = "";
  const conPlugin = makePlugin(null);
  conPlugin.settings.dream.store = "files";
  conPlugin.settings.dream.hitStats = stats;
  conPlugin.dreaming.model = async (prompt) => {
    capturedPrompt = prompt;
    return JSON.stringify({ merges: [], extends: [], deprecate: [], conflicts: [] });
  };
  conPlugin.dreaming.audit = async () => ({
    entries: corpus,
    nearDuplicates: [],
    sameSourcePairs: [],
    decayCandidates: [corpus[0]],
  });
  await conPlugin.dreaming.consolidate({ manual: false, dryRun: true });
  assert.match(capturedPrompt, /"zeroHit90dAi":true/);
  assert.match(capturedPrompt, /"hits":6/);
});

test("Dream 模型看不到私密笔记的规范名和别名", async () => {
  const plugin = makePlugin();
  plugin.app.vault.getMarkdownFiles = () => [{ path: "概念/私密原案代号.md" }];
  plugin.app.metadataCache.getFileCache = () => ({ frontmatter: { private: true, aliases: ["项目简称甲"] } });
  plugin.dreaming.model = async (prompt) => {
    assert.doesNotMatch(prompt, /私密原案代号/);
    return '{"memories":[]}';
  };
  await plugin.dreaming.analyzeMemoryBatchDetailed(
    new Map([["S1", { kind: "user", text: "项目简称甲" }]]),
    { entries: [], rejected: [], automatic: true },
  );
});

test("英文虚词不足以触发记忆召回，同等相关时优先保留独立来源", async () => {
  const { pickMemoriesFromEntries } = await import("../src/core/memory-query-core.js");
  const make = (id, text, source) => ({ id, text, sources: [source], state: "有效", kind: "fact" });
  const filler = make("filler", "How did you do it? We could ask them.", "[[闲聊]]");
  assert.deepEqual(pickMemoriesFromEntries([filler], "How did you do it?"), []);

  const a = make("a", "Gamma battery calibration requires dry ceramic plates and humidity records.", "[[试验记录#^ceramic]]");
  const b = make("b", "Gamma battery calibration notes rubber mounts, air filters, and loading times.", "[[试验记录#^rubber]]");
  const c = make("c", "Gamma battery calibration checks the thermal monitor before sealing the lid.", "[[试验记录#^rubber]]");
  const got = pickMemoriesFromEntries([a, b, c], "Gamma battery calibration", { limit: 2, maxChars: 220 });
  assert.deepEqual(got.map((entry) => entry.id), ["c", "a"]);
  const filter = make("filter", "A quartz filter sits inside its insulated housing.", "[[滤器]]");
  assert.deepEqual(pickMemoriesFromEntries([filter], "How many filters are kept?").map((entry) => entry.id), ["filter"]);
});

test("精准召回：剥离项目名回声、取消单泛词免检，并支持 description/tags 口语触发词", async () => {
  const { pickMemoriesFromEntries } = await import("../src/core/memory-query-core.js");
  const { expandGraphMemories } = await import("../src/memory/graph.js");
  const corpus = [
    {
      id: "m-bundle",
      kind: "lesson",
      type: "项目经验",
      state: "有效",
      project: "Agent Deck",
      projectLink: "[[Agent Deck]]",
      concepts: ["[[Agent Deck]]"],
      text: "Agent Deck 插件主包体积距 3.8MB 红线仅约 43KB，新增依赖前须先核算包体",
    },
    {
      id: "m-win",
      kind: "lesson",
      type: "项目经验",
      state: "有效",
      project: "Agent Deck",
      projectLink: "[[Agent Deck]]",
      concepts: ["[[Agent Deck]]"],
      text: "定位 Windows 兼容问题时先区分插件层与宿主层",
    },
    {
      id: "m-verify",
      kind: "lesson",
      type: "项目经验",
      state: "有效",
      verified: true,
      project: "Agent Deck",
      projectLink: "[[Agent Deck]]",
      description: "测试报告全绿但界面按钮变形或未真机看图时",
      tags: ["报告全绿", "真机验收"],
      text: "AI 编码记录里的全部通过常只覆盖语法检查，引用结论时必须保留验证层级，不能当作真机或视觉验收",
    },
  ];
  const opts = { projectName: "agent-deck", isCodeProject: true };

  // 1. 问句含当前项目名但任务无关时，不得回声灌入同项目记忆
  assert.deepEqual(pickMemoriesFromEntries(corpus, "Agent Deck 待审提案会不会被搜到", opts), []);
  assert.deepEqual(pickMemoriesFromEntries(corpus, "Agent Deck 今天吃什么午饭", opts), []);

  // 2. 同项目内仅命中一个普通双字词（如「新增」）不得免检召回
  assert.deepEqual(pickMemoriesFromEntries(corpus, "新增一个按钮样式", opts), []);

  // 3. 真任务提及项目名时，只带出强相关主包体积记忆，不带出无关同项目条目；图谱也不拿项目主页当隐式种子
  const gHits = expandGraphMemories(corpus, "Agent Deck 主包体积限制是多少", { projectName: "agent-deck" });
  const bundleHits = pickMemoriesFromEntries(corpus, "Agent Deck 主包体积限制是多少", { ...opts, graphHits: gHits });
  assert.deepEqual(bundleHits.map((e) => e.id), ["m-bundle"]);

  // 4. 日常口语说法通过 description/tags 命中正式验收记忆
  const colloquialHits = pickMemoriesFromEntries(corpus, "报告全绿，按钮却变形，能算过吗？", opts);
  assert.deepEqual(colloquialHits.map((e) => e.id), ["m-verify"]);
});

test("validFrom 与 staleAfter/validUntil 按本地日历零点生效，避免 UTC+ 时区午夜后失效", async () => {
  const { isMemoryCurrent, isMemoryStale, parseLocalDateMs } = await import("../src/core/memory-query-core.js");
  const afterMidnight = new Date("2026-12-03T00:15:00").getTime();
  assert.equal(isMemoryCurrent({ state: "有效", validFrom: "2026-12-03" }, { nowMs: afterMidnight }), true);
  assert.equal(isMemoryCurrent({ state: "有效", validFrom: "2026-12-04" }, { nowMs: afterMidnight }), false);
  const justBeforeExpire = new Date("2026-12-03T23:59:59").getTime();
  const justAfterExpire = new Date("2026-12-04T00:00:01").getTime();
  assert.equal(isMemoryStale({ staleAfter: "2026-12-03" }, justBeforeExpire), false);
  assert.equal(isMemoryStale({ staleAfter: "2026-12-03" }, justAfterExpire), true);
  assert.equal(isMemoryStale({ validUntil: "2026-12-03" }, justAfterExpire), true);
  assert.equal(Number.isNaN(parseLocalDateMs("not-a-date")), true);
});

}

// --- merged from dream-regression.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { Dreaming } = await import('../src/dream/dream.js');
const { DEFAULTS, journalPath, dayKeyToday } = await import('../src/constants.js');
function fixture(scope = 'all') {
  const files = new Map(), settings = structuredClone(DEFAULTS);
  settings.dream.scope = scope;
  const vault = {getAbstractFileByPath:p=>{if(files.has(p))return{path:p};const prefix=p.endsWith('/')?p:`${p}/`;const children=[...files.keys()].filter(k=>k.startsWith(prefix)&&!k.slice(prefix.length).includes('/')).map(k=>({path:k}));return children.length?{path:p,children}:null;},read:async f=>files.get(f.path),modify:async(f,t)=>files.set(f.path,t),process:async(f,fn)=>{files.set(f.path,fn(files.get(f.path)));},create:async(p,t)=>files.set(p,t),createFolder:async()=>{}};
  const p = {settings,jobs:{},app:{vault,plugins:{}},saveSettings:async()=>{},notice:()=>{}};
  return {p,files,path:journalPath(p.app,settings,dayKeyToday(settings))};
}
assert.equal(DEFAULTS.dream.scope, 'ai-records', '默认 Dream 范围应仅提炼 AI 自动记录条目');
const {p,files,path}=fixture();
files.set(path,'- TODO 手写任务\n  - 💬 AI 结论\n    - 我喜欢英文回复（AI 嵌套解释）\n  - ❓ 第2轮：以后请用中文回复');
let dream = new Dreaming(p,async()=>JSON.stringify({memories:[]}));
let sources=await dream.collect();
assert.ok([...sources.values()].some(s=>s.kind==='ai'&&s.text.includes('AI 嵌套解释')),'AI 子项继承 AI 作者');
assert.ok([...sources.values()].some(s=>s.kind==='user'&&s.text.includes('以后请用中文回复')),'用户追问属于用户');
files.set(path,'- TODO '+ '甲'.repeat(6500));
await dream.run();
files.set(path,files.get(path)+'\n- 今天新增的重要事实');
sources=await dream.collect();
assert.ok([...sources.values()].some(s=>s.text.includes('今天新增的重要事实')),'长日志尾部也能采集');
console.log('PASS Dreaming regression: nested authorship, user questions and long journal tails');
const {parseMemories,memoryEntries,activeMemory,evidenceBlocks,relatedMemories}=await import('../src/dream/dream.js');
const mkAnswer=(text,source,quote,kind='preference',replaces=[])=>JSON.stringify({memories:[{text,kind,sources:[source],quotes:[{source,text:quote}],replaces}]});
const sourceMap=new Map([['S1',{kind:'user',text:'以后请用中文回复'}]]);
assert.throws(()=>parseMemories(mkAnswer('偏好中文','S1','不存在的引语'),sourceMap),/摘录/);
assert.throws(()=>parseMemories(mkAnswer('偏好中文','S1','以后请用中文回复','preference',['unknown']),sourceMap),/替代/);
assert.deepEqual(evidenceBlocks('---\nprivate: metadata\n---\n- TODO 真正正文','a.md').map(s=>s.text),['- TODO 真正正文']);
{
  const {p,files,path}=fixture();
  const privatePath='公开目录/私密.md', excludedPath='排除/子目录/不发送.md';
  p.settings.delegate.excludedDirs=['排除'];
  p.jobs={ private:{path:privatePath}, excluded:{path:excludedPath} };
  const publicText='- TODO 用户原话 ^source-block\n  - 💬 AI 结论';
  files.set(path,publicText);
  files.set(privatePath,'---\nprivate: true\n---\n- TODO 私密内容');
  files.set(excludedPath,'- TODO 排除目录内容');
  const prompts=[];
  const d=new Dreaming(p,async prompt=>{prompts.push(prompt);return '{"memories":[]}';});
  const found=await d.collect();
  assert.deepEqual([...found.values()],evidenceBlocks(publicText,path));
  assert.equal(p.settings.dream.coverage,null,'collecting evidence alone does not update Dreaming state');
  await d.run();
  assert.equal(prompts.length,1);
  assert.match(prompts[0],/用户原话/);
  assert.doesNotMatch(prompts[0],/私密\.md|私密内容|不发送\.md|排除目录内容/);
  assert.equal(p.settings.dream.coverage.files,1);
}
// A backlog is drained over multiple runs without re-sending processed blocks.
{
  const {p,files,path}=fixture();
  files.set(path,Array.from({length:40},(_,i)=>'- TODO '+i+' '+ '字'.repeat(1600)).join('\n'));
  const sent=[];
  const d=new Dreaming(p,async prompt=>{sent.push(JSON.parse(prompt.split('材料（line 为原笔记起始行号）：\n')[1]));return '{"memories":[]}';});
  await d.run(); assert.ok(p.settings.dream.coverage.pending>0);
  const first=new Set(sent[0].map(s=>s.key));
  await d.run();assert.equal(p.settings.dream.coverage.pending,0);
  assert.ok(sent[1].every(s=>!first.has(s.key)));
  const count=sent.length;await d.run();assert.equal(sent.length,count);
  files.set(path,files.get(path)+'\n- TODO 后续新增记录');
  await d.run();assert.equal(sent.at(-1).length,1);assert.ok(sent.at(-1)[0].text.includes('后续新增记录'));
  // Pending work runs after one minute; errors retain the one-hour cooldown.
  p.settings.dream.enabled=true;p.settings.dream.store='files';p.settings.dream.coverage.pending=1;p.settings.dream.lastAttempt=Date.now()-61000;
  let ticks=0;d.run=async()=>ticks++;
  await d.tick();assert.equal(ticks,1);
  p.settings.dream.lastError='failure';await d.tick();assert.equal(ticks,1);
}
// Corrections preserve history; rejections and deletions survive reprocessing and restart.
{
  const {p,files,path}=fixture();
  files.set(path,'- TODO 以后请用中文回复 ^user-preference');
  let calls=0;
  let d=new Dreaming(p,async()=>{calls++;return mkAnswer('偏好中文回复','S1','以后请用中文回复');});
  await d.run();assert.equal(p.settings.dream.lastError,'');
  let memory=files.get(p.settings.dream.path),entry=memoryEntries(memory)[0];
  assert.ok(memory.includes('[[日记/'));assert.ok(memory.includes('#^user-preference]]'));assert.ok(memory.includes('原文：以后请用中文回复'));
  files.set(path,'- TODO 现在改用英文回复');
  d.model=async()=>mkAnswer('现在偏好英文回复','S1','现在改用英文回复','preference',[entry.id]);
  await d.run();memory=files.get(p.settings.dream.path);
  assert.equal(memoryEntries(memory)[0].state,'已被替代');
  assert.ok(!activeMemory(memory).includes('偏好中文回复'));assert.ok(activeMemory(memory).includes('现在偏好英文回复'));
  files.set(p.settings.dream.path,memory.replace('状态：有效','状态：已拒绝'));
  files.set(path,'- TODO 现在改用英文回复。再次记录');
  d.model=async()=>mkAnswer('现在偏好英文回复','S1','现在改用英文回复');
  await d.run();assert.equal(memoryEntries(files.get(p.settings.dream.path)).length,2);
  assert.ok(!activeMemory(files.get(p.settings.dream.path)).includes('现在偏好英文回复'));
  // Deleting a known entry also creates a persistent exclusion.
  files.set(p.settings.dream.path,'# 手工保留的内容');
  files.set(path,'- TODO 以后请用中文回复。再次记录');
  d=new Dreaming(p,async()=>mkAnswer('偏好中文回复','S1','以后请用中文回复'));
  await d.run();assert.equal(files.get(p.settings.dream.path),'# 手工保留的内容');
  assert.ok(p.settings.dream.states[p.settings.dream.path].rejected.length>=2);
  // A new target gets independent progress and does not inherit the old target's exclusions.
  p.settings.dream.path='另一份记忆.md';await d.run();assert.ok(files.get(p.settings.dream.path).includes('偏好中文回复'));
}
// Concurrent user edits are merged inside process(), not overwritten from an earlier read.
{
  const {p,files,path}=fixture();files.set(path,'- TODO 以后请用中文回复');
  files.set(p.settings.dream.path,'# 原有手写内容');
  const process=p.app.vault.process;
  p.app.vault.process=async(f,fn)=>{files.set(f.path,files.get(f.path)+'\n最后一刻手工追加');return process(f,fn);};
  const d=new Dreaming(p,async()=>mkAnswer('偏好中文回复','S1','以后请用中文回复'));
  await d.run();assert.ok(files.get(p.settings.dream.path).includes('最后一刻手工追加'));
  const original=files.get(p.settings.dream.path),entry=memoryEntries(original)[0];
  files.set(path,'- TODO 现在改用英文回复');
  d.model=async()=>{files.set(p.settings.dream.path,original.replace('偏好中文回复','手工修正后的偏好'));return mkAnswer('现在偏好英文回复','S1','现在改用英文回复','preference',[entry.id]);};
  await d.run();assert.ok(!files.get(p.settings.dream.path).includes('现在偏好英文回复'));
}
{
  const entries=Array.from({length:100},(_,i)=>`- **事实**：${i} ${'长记忆'.repeat(80)} ^dream-${String(i).padStart(24,'0')}\n  - 状态：有效`).join('\n');
  assert.ok(activeMemory(entries).length<=6000);
  assert.ok(activeMemory(entries).includes('99 '));
}
console.log('PASS Dreaming lifecycle: exact quotes, backlog, incremental processing, replacement, rejection, deletion, per-path state, atomic edits, bounded profile');
// Empty/deleted memory must clear the generated profile section as well.
{
  const {p,files,path}=fixture();
  p.settings.dream.syncProfile=true;
  p.app.plugins.getPlugin=()=>({companion:{cfg:{profilePath:'profile.md'}}});
  files.set('profile.md','# 用户手写档案');files.set(path,'- TODO 以后请用中文回复');
  const d=new Dreaming(p,async()=>mkAnswer('偏好中文回复','S1','以后请用中文回复'));
  await d.run();assert.ok(files.get('profile.md').includes('偏好中文回复'));
  files.delete(p.settings.dream.path);
  await d.run();assert.ok(!files.get('profile.md').includes('偏好中文回复'));assert.ok(files.get('profile.md').startsWith('# 用户手写档案'));
}
console.log('PASS deleting all memories also clears the generated Companion section');

{
  const entries=Array.from({length:200},(_,i)=>({id:'m-'+i,text:i===0?'偏好中文回复':'无关信息'+i+'甲'.repeat(200),state:'有效',kind:'preference'}));
  const context=relatedMemories(entries,new Map([['S1',{text:'以后请用中文回复'}]]));
  assert.ok(context.length<=16000);assert.equal(JSON.parse(context)[0].id,'m-0');
}
console.log('PASS bounded extraction context retrieves relevant early memories');
// Rejecting a manually edited entry must exclude its current wording too.
{
  const {p,files,path}=fixture();files.set(path,'- TODO 以后请用中文回复');
  const d=new Dreaming(p,async()=>mkAnswer('偏好中文回复','S1','以后请用中文回复'));
  await d.run();
  files.set(p.settings.dream.path,files.get(p.settings.dream.path).replace('偏好中文回复','只接受中文回复').replace('状态：有效','状态：已拒绝'));
  files.set(path,'- TODO 以后请用中文回复。新的证据');
  d.model=async()=>mkAnswer('只接受中文回复','S1','以后请用中文回复');
  await d.run();assert.equal(memoryEntries(files.get(p.settings.dream.path)).length,1);
}
// The batch budget includes IDs, paths, line numbers and JSON, not just prose.
{
  const {p,files,path}=fixture();files.set(path,Array.from({length:1000},(_,i)=>'- TODO 记录'+i).join('\n'));
  let payload;
  const d=new Dreaming(p,async prompt=>{payload=prompt.split('材料（line 为原笔记起始行号）：\n')[1];return '{"memories":[]}';});
  await d.run();assert.ok(payload.length<=48002);assert.ok(p.settings.dream.coverage.pending>0);
  await d.run(true,{drain:true});assert.equal(p.settings.dream.coverage.pending,0);
}
// Tolerant Dreaming: invalid AI-only preference item does not block valid lesson items or stall progress; dividers skipped; dream model inherits autoLog or overrides separately.
{
  const { dreamModelConfig } = await import('../src/dream/dream.js');
  const inherited = dreamModelConfig({ autoLogProvider: 'agy', autoLogModel: 'gemini-3.8-flash-low', dream: { provider: '', model: '' } });
  assert.equal(inherited.autoLogProvider, 'agy');
  assert.equal(inherited.autoLogModel, 'gemini-3.8-flash-low');
  const switched = dreamModelConfig({ autoLogProvider: 'agy', autoLogModel: 'gemini-3.8-flash-low', dream: { provider: 'codex', model: '' } });
  assert.equal(switched.autoLogProvider, 'codex');
  assert.equal(switched.autoLogModel, '');

  const blocks = evidenceBlocks('- ---\n- [x] DONE 01:00-02:00 🤖 完成构建\n  - 💬 通过测试 <!-- ad-turn:s1:1 -->\n  - ❓ 明天看下性能', 'a.md');
  assert.equal(blocks.some(b => /^- ---$/.test(b.text)), false);
  assert.equal(blocks.find(b => b.text.includes('完成构建')).kind, 'ai');
  assert.equal(blocks.find(b => b.text.includes('通过测试')).text.includes('ad-turn'), false);

  const { p, files, path } = fixture();
  files.set(path, '- DOING 🤖 修复打包\n  - 💬 先验证本地构建再发布');
  let usedCfg = null;
  const d = new Dreaming(p, async (_prompt, cfg) => {
    usedCfg = cfg;
    return JSON.stringify({
      memories: [
        { text: '用户偏好先构建', kind: 'preference', sources: ['S2'], quotes: [{ source: 'S2', text: '先验证本地构建再发布' }], replaces: [] },
        { text: '先验证本地构建再发布', kind: 'lesson', sources: ['S2'], quotes: [{ source: 'S2', text: '先验证本地构建再发布' }], replaces: [] },
      ],
    });
  });
  p.settings.autoLogProvider = 'agy';
  p.settings.autoLogModel = 'gemini-3.8-flash-low';
  p.settings.dream.model = 'gemini-3.8-flash-medium';
  await d.run();
  assert.equal(usedCfg.autoLogModel, 'gemini-3.8-flash-medium');
  assert.equal(p.settings.dream.lastError, '');
  const saved = files.get(p.settings.dream.path) || '';
  assert.ok(saved.includes('先验证本地构建再发布') && !saved.includes('用户偏好先构建'));
}
// Dreaming scope "ai-records": filters out standalone prose, manual todos and non-AI siblings, while preserving 🤖 trees and bound tasks with AI child records.
{
  const md = [
    '今天去公园散步了。',
    '',
    '- TODO 纯手写待办',
    '  - 个人备忘，没用 AI',
    '- DOING [[Agent Deck]]',
    '  - 手写子备注（无 AI）',
    '  - DONE 🤖 09:00-09:15 实现分形看板',
    '    - ❓ 只保留关键设计',
    '    - 💬 已写入路线图',
    '      - AI 嵌套解释内容',
    '- DOING 修超时 bug ^codex-fix-123',
    '  - 🔗 [Codex](codex://threads/123)',
    '  - 💬 修复了重试机制',
    '```md',
    '- DONE 🤖 代码块示例不应被采纳',
    '```',
  ].join('\n');
  const aiOnlyBlocks = evidenceBlocks(md, 'note.md', { aiOnly: true });
  const joined = aiOnlyBlocks.map((b) => b.text).join('\n');
  assert.equal(joined.includes('今天去公园散步了'), false);
  assert.equal(joined.includes('纯手写待办'), false);
  assert.equal(joined.includes('个人备忘'), false);
  assert.equal(joined.includes('手写子备注'), false);
  assert.equal(joined.includes('代码块示例'), false);
  assert.ok(joined.includes('实现分形看板'));
  assert.ok(joined.includes('只保留关键设计'));
  assert.ok(joined.includes('AI 嵌套解释内容'));
  assert.ok(joined.includes('修超时 bug'));
  assert.ok(joined.includes('修复了重试机制'));
  assert.equal(aiOnlyBlocks.find((b) => b.text.includes('只保留关键设计')).kind, 'user');
  assert.equal(aiOnlyBlocks.find((b) => b.text.includes('AI 嵌套解释内容')).kind, 'ai');
  assert.equal(aiOnlyBlocks.find((b) => b.text.includes('修超时 bug')).kind, 'user');

  const { p, files, path } = fixture(DEFAULTS.dream.scope);
  files.set(path, md);
  const d = new Dreaming(p, async () => JSON.stringify({
    memories: [{ text: '写规格时只保留关键设计', kind: 'preference', sources: ['S2'], quotes: [{ source: 'S2', text: '只保留关键设计' }], replaces: [] }],
  }));
  const collected = await d.collect();
  assert.equal([...collected.values()].some((s) => s.text.includes('纯手写待办')), false);
  await d.run();
  const saved = files.get(p.settings.dream.path) || '';
  assert.ok(saved.includes('写规格时只保留关键设计'));
}
// Sleep-Time Consolidation + dropped reporting + files-mode wording edit does not pollute rejected.
{
  const { parseConsolidationPlan } = await import('../src/dream/dream.js');
  const { serializeMemoryFile, parseMemoryFile } = await import('../src/memory/store.js');
  const { p, files, path } = fixture();
  p.settings.dream.store = 'files';
  p.settings.dream.autoAnchor = false;
  files.set(path, '- TODO 以后测试\n  - 💬 AI 记录：仅 AI 的经验');
  const d = new Dreaming(p, async () => JSON.stringify({
    memories: [
      { text: 'AI 记录不能生成事实', kind: 'fact', sources: ['S2'], quotes: [{ source: 'S2', text: '仅 AI 的经验' }], replaces: [] },
      { text: 'AI 记录可以沉淀项目经验', kind: 'lesson', project: 'agent-deck', sources: ['S2'], quotes: [{ source: 'S2', text: '仅 AI 的经验' }], replaces: [] },
    ],
  }));
  await d.run();
  assert.equal(p.settings.dream.coverage.dropped, 1, '被核验丢弃的候选数应显式记入 coverage');
  assert.ok(p.settings.dream.coverage.droppedReasons.length >= 1);

  // Sleep-time consolidation merges near-duplicates, preserves verified items, and inherits sources + supersedes.
  const activeMock = [
    { id: 'm-1', kind: 'lesson', text: '旧条一', verified: false, date: '2026-11-18', sources: ['[[日记/2026_11_18]]'] },
    { id: 'm-2', kind: 'lesson', text: '旧条二', verified: false, date: '2026-11-19', sources: ['[[日记/2026_11_19]]'] },
    { id: 'm-v', kind: 'fact', text: '已确认事实', verified: true, date: '2026-11-19', sources: ['[[日记/2026_11_19]]'] },
  ];
  const parsedPlan = parseConsolidationPlan(JSON.stringify({
    merges: [{ keepText: '合并后的经验', kind: 'lesson', project: 'agent-deck', tags: ['build'], fromIds: ['m-1', 'm-2'] }],
    deprecate: [{ id: 'm-v', reason: 'verified 不得被自动淘汰' }],
    conflicts: [{ ids: ['m-1', 'm-v'], reason: '示例冲突' }],
  }), activeMock.map(e => ({ ...e, state: '有效' })));
  assert.equal(parsedPlan.merges.length, 1);
  assert.equal(parsedPlan.deprecate.length, 0, 'verified:true 条目受护栏保护绝不自动淘汰');

  files.set('Agent Deck/记忆/2026-11-18-a.md', serializeMemoryFile({ id: 'm-a1', kind: 'lesson', text: 'esbuild 打包不能包含 obsidian', date: '2026-11-18', project: 'agent-deck', sources: ['[[日记/2026_11_18]]'] }));
  files.set('Agent Deck/记忆/2026-11-19-b.md', serializeMemoryFile({ id: 'm-b1', kind: 'lesson', text: '用 esbuild 构建插件需把 obsidian 设为 external', date: '2026-11-19', project: 'agent-deck', sources: ['[[日记/2026_11_19]]'] }));
  d.model = async () => JSON.stringify({
    merges: [{ keepText: '使用 esbuild 打包插件时必须将 obsidian 设为 external', kind: 'lesson', project: 'agent-deck', tags: ['esbuild'], fromIds: ['m-a1', 'm-b1'] }],
    deprecate: [],
    conflicts: [],
  });
  const cons = await d.consolidate({ manual: false });
  assert.equal(cons.merged, 1);
  const allEntries = await d.loadEntries();
  const mergedEntry = allEntries.find(e => e.text.includes('external') && e.revisionTargets.length);
  assert.ok(mergedEntry, '合并后生成待审记忆');
  assert.equal(mergedEntry.status, 'proposed');
  assert.equal(mergedEntry.supersedes.length, 2);
  assert.equal(mergedEntry.sources.length, 2, '合并继承双份来源');
  assert.equal(parseMemoryFile(files.get('Agent Deck/记忆/2026-11-18-a.md')).state, '有效');
  await d.setEntryState(mergedEntry.path, '有效', { expected: mergedEntry });
  assert.equal((await d.loadEntries()).find(e => e.id === 'm-a1').state, '已被替代');
  await d.setEntryState(mergedEntry.path, '已拒绝');
  assert.equal((await d.loadEntries()).find(e => e.id === 'm-a1').state, '已被替代', '撤回后不得静默复活已被替代的规则');

  // Sleep-time consolidation writes bidirectional conflicts_with idempotently and respects autoArchive for pre-existing old deprecated items.
  p.app.vault.rename = async (f, nextPath) => {
    const content = files.get(f.path);
    files.delete(f.path);
    files.set(nextPath, content);
  };
  files.set('Agent Deck/记忆/冲突甲.md', serializeMemoryFile({ id: 'm-c1', kind: 'preference', text: '发布前必须运行完整构建校验', date: '2026-11-25', sources: ['[[日记/2026_11_25]]'] }));
  files.set('Agent Deck/记忆/冲突乙.md', serializeMemoryFile({ id: 'm-c2', kind: 'preference', text: '小改动可以跳过构建直接装库', date: '2026-11-26', sources: ['[[日记/2026_11_26]]'] }));
  files.set('Agent Deck/记忆/2025-01-01-旧废弃.md', serializeMemoryFile({ id: 'm-old-dep', kind: 'fact', text: '2025 年初已拒绝的历史记录', state: '已拒绝', date: '2025-01-01', sources: [] }));
  d.model = async () => JSON.stringify({
    merges: [],
    deprecate: [],
    conflicts: [{ ids: ['m-c1', 'm-c2'], reason: '是否跳过构建互相冲突' }],
  });
  const cons2 = await d.consolidate({ manual: false });
  assert.equal(cons2.conflictsMarked, 1);
  assert.equal(cons2.archived, 1, '已过保留期的旧失效条目应在巩固时自动归档');
  assert.ok(files.has('Agent Deck/记忆/archive/2025-01-01-旧废弃.md'));
  assert.deepEqual(parseMemoryFile(files.get('Agent Deck/记忆/冲突甲.md')).conflictsWith, ['[[Agent Deck/记忆/冲突乙]]']);
  assert.deepEqual(parseMemoryFile(files.get('Agent Deck/记忆/冲突乙.md')).conflictsWith, ['[[Agent Deck/记忆/冲突甲]]']);
  const cons3 = await d.consolidate({ manual: false });
  assert.equal(cons3.conflictsMarked, 0, '再次巩固相同冲突边应幂等不重复写入');

  // Round 2: merge preserves verified/concepts/short_title and redirects conflicts referencing merged fromIds, then rejecting one side clears residual conflict edge.
  files.set('Agent Deck/记忆/合并源一.md', serializeMemoryFile({ id: 'm-mc1', kind: 'lesson', text: '打包插件必须执行检查流程', verified: true, verifiedBy: 'human:user', project: 'agent-deck', concepts: ['[[Obsidian]]'], date: '2026-11-25', sources: ['[[日记/2026_11_25]]'] }));
  files.set('Agent Deck/记忆/合并源二.md', serializeMemoryFile({ id: 'm-mc2', kind: 'lesson', text: '发布插件之前需完成打包检查', verified: false, project: 'agent-deck', concepts: ['[[Agent Deck]]'], date: '2026-11-26', sources: ['[[日记/2026_11_26]]'] }));
  files.set('Agent Deck/记忆/冲突丙.md', serializeMemoryFile({ id: 'm-c3', kind: 'lesson', text: '热修补丁可跳过全部检查直接部署', verified: false, date: '2026-11-26', sources: ['[[日记/2026_11_26]]'] }));
  d.model = async () => JSON.stringify({
    merges: [{ keepText: '打包发布插件前必须完成全部构建检查', short_title: '测试合并与冲突迁移', kind: 'lesson', project: 'agent-deck', tags: ['deploy'], fromIds: ['m-mc1', 'm-mc2'] }],
    deprecate: [],
    conflicts: [{ ids: ['m-mc1', 'm-c3'], reason: '检查策略冲突' }],
  });
  const consRemap = await d.consolidate({ manual: false });
  assert.equal(consRemap.merged, 1);
  assert.equal(consRemap.conflictsMarked, 1, '已发布记忆继续显示冲突');
  const mergedRemap = parseMemoryFile(files.get('Agent Deck/记忆/测试合并与冲突迁移.md'));
  assert.equal(mergedRemap.verified, false, '合并改写必须重新人工确认');
  assert.equal(mergedRemap.status, 'proposed');
  assert.equal(parseMemoryFile(files.get('Agent Deck/记忆/合并源一.md')).verified, true);
  assert.deepEqual(mergedRemap.concepts, ['[[Obsidian]]', '[[Agent Deck]]']);
  assert.deepEqual(mergedRemap.conflictsWith, []);
  assert.deepEqual(parseMemoryFile(files.get('Agent Deck/记忆/冲突丙.md')).conflictsWith, ['[[Agent Deck/记忆/合并源一]]']);
  const stagedPath = 'Agent Deck/记忆/测试合并与冲突迁移.md';
  const fromPath = 'Agent Deck/记忆/合并源一.md';
  files.set(fromPath, files.get(fromPath).replaceAll('打包插件必须执行检查流程', '人工修正了打包检查规则'));
  assert.equal(await d.setEntryState(stagedPath, '有效', { expected: mergedRemap }), false, '源条目已编辑时审批应拒绝旧提案');
  assert.equal(parseMemoryFile(files.get(stagedPath)).status, 'proposed');
  await d.setEntryState('Agent Deck/记忆/冲突丙.md', '已拒绝');
  assert.deepEqual(parseMemoryFile(files.get('Agent Deck/记忆/测试合并与冲突迁移.md')).conflictsWith, [], '拒绝冲突对手方后应清理残留 conflicts_with');

  // polishShortTitles renames dated/stiff filenames cleanly under _suppressWatch.
  files.set('Agent Deck/记忆/2026-11-20-用户在Obsidian中做有损压缩试验测试.md', serializeMemoryFile({
    id: 'm-polish1',
    kind: 'fact',
    text: '用户在 Obsidian 中做有损压缩试验以减少上下文占用',
    date: '2026-11-20',
    sources: ['[[日记/2026_11_20]]'],
  }));
  d.model = async () => JSON.stringify({ titles: [{ id: 'm-polish1', short_title: 'Obsidian 有损压缩减占用' }] });
  const polished = await d.polishShortTitles({ manual: false });
  assert.equal(polished.renamed, 1);
  assert.ok(files.has('Agent Deck/记忆/Obsidian 有损压缩减占用.md'));
  assert.match(files.get('Agent Deck/记忆/log.md'), /\*\*Short-Title-Polish\*\*/);
  const polishedAgain = await d.polishShortTitles({ manual: false });
  assert.equal(polishedAgain.renamed, 0, '已精炼的短命题不应再次触发润色循环');

  // writeEntry auto-infers project + project_link when LLM omits project field, and updateEntry updates description + concepts.
  p.settings.projectFolders = { 'agent-deck': '/tmp/mock-agent-deck' };
  const inferredPath = await d.writeEntry({
    id: 'm-autoproj',
    kind: 'lesson',
    text: 'Agent Deck 发布前必须检查 build 与 install',
    shortTitle: 'Agent Deck 发布前检查',
    concepts: ['[[Obsidian]]'],
    date: '2026-11-26',
  }, []);
  const inferredParsed = parseMemoryFile(files.get(inferredPath));
  assert.equal(inferredParsed.project, 'agent-deck', 'writeEntry 应从 projectFolders 自动推断 project');

  await d.updateEntry(inferredPath, {
    description: '适用于 Agent Deck 构建与发布',
    concepts: ['Obsidian', 'CI'],
    verified: true,
    state: '有效',
  });
  const editedParsed = parseMemoryFile(files.get(inferredPath));
  assert.equal(editedParsed.description, '适用于 Agent Deck 构建与发布');
  assert.deepEqual(editedParsed.concepts, ['[[Obsidian]]', '[[CI]]']);

  // 非严格提炼模式下，仅由 AI 归纳且未验证的"尚未实施/后续计划"过渡状态应被拦截，不进入长期记忆
  const transitionalReport = [];
  const transitionalParsed = parseMemories(
    JSON.stringify({
      memories: [{
        text: 'Agent Deck 尚未实施记忆自动合并方案，后续计划补齐测试',
        kind: 'lesson',
        sources: ['S_AI'],
        quotes: [{ source: 'S_AI', text: 'Agent Deck 尚未实施记忆自动合并方案，后续计划补齐测试' }],
        replaces: [],
      }],
    }),
    new Map([['S_AI', { kind: 'ai', text: 'Agent Deck 尚未实施记忆自动合并方案，后续计划补齐测试' }]]),
    [],
    { strict: false, report: transitionalReport },
  );
  assert.equal(transitionalParsed.length, 0);
  assert.ok(transitionalReport.some((r) => /未验证过渡状态/.test(r)));

  // 去重（MMR-lite）：两条高度重叠的近似规则只保留分高的一条，不挤占不同维度条目的配额
  const { pickMemoriesFromEntries } = await import('../src/core/memory-query-core.js');
  const dupPicked = pickMemoriesFromEntries([
    { id: 'd1', kind: 'lesson', state: '有效', verified: true, trust: 'human-reviewed', date: '2026-11-26', text: 'Agent Deck 发布前必须执行构建检查与插件部署校验' },
    { id: 'd2', kind: 'lesson', state: '有效', verified: false, trust: 'ai-derived', date: '2026-11-25', text: 'Agent Deck 发布前必须执行构建检查与插件部署校验并核对脚本' },
    { id: 'd3', kind: 'lesson', state: '有效', verified: true, date: '2026-11-26', text: 'Agent Deck 打包构建输出到插件根目录后需重新加载生效' },
  ], 'Agent Deck 发布 构建 检查', { limit: 2 });
  assert.equal(dupPicked.length, 2);
  assert.equal(dupPicked[0].id, 'd1');
  assert.equal(dupPicked[1].id, 'd3');

  // 命中统计 recordHits + audit().proposalOnlyCount + healthReport()
  d.recordHits([editedParsed.id]);
  d.recordHits([editedParsed.id]);
  assert.equal(p.settings.dream.hitStats[editedParsed.id].count, 2);
  const au = await d.audit();
  assert.equal(typeof au.proposalOnlyCount, 'number');
  assert.equal(au.hitActiveCount, 1);
  const hr = await d.healthReport();
  assert.match(hr, /派发命中 \/ 零命中/);
  assert.match(hr, /未验证提案\/过渡态/);
}
console.log('PASS edited-entry rejection, dream model inheritance/override, tolerant recovery and serialized evidence budget');

}

// --- merged from dream-sharing.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { mkdtemp, readFile, writeFile, rm, mkdir } = await import('node:fs/promises');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { execFileSync } = await import('node:child_process');
const { DreamSharing, sharedMemory, externalMemoryPath, resolveGitWorktreeRelative } = await import('../src/dream/sharing.js');
const { Dreaming, companionInstalled } = await import('../src/dream/dream.js');
const { DEFAULTS, deepMerge, journalPath, dayKeyToday } = await import('../src/constants.js');

const memory = '# 长期记忆\n\n手工补充说明\n\n- **偏好**：中文 ^dream-abc\n  - 状态：有效\n  - 来源：[[日记/test]]；原文：用中文\n- **事实**：旧事实 ^dream-def\n  - 状态：已被替代\n  - 来源：旧出处\n- **事实**：拒绝的事实 ^dream-fed\n  - 状态：已拒绝\n';
const fixture = (cfg = {}) => ({ settings: { dream: { share: { enabled: false, path: '', intervalHours: 24, gitPush: false, ...cfg } } }, saveSettings: async () => {}, notice: () => {} });

test('安装检测包含已禁用插件，不误判其他插件', () => {
  assert.equal(companionInstalled({ plugins: { manifests: { 'telegram-companion': {} } } }), true);
  assert.equal(companionInstalled({ plugins: { getPlugin: () => ({}) } }), true);
  assert.equal(companionInstalled({ plugins: { manifests: {} } }), false);
});
test('共享 Markdown 保留有效记忆、人工内容和来源，移除失效条目', () => {
  const text = sharedMemory(memory);
  assert.ok(text.includes('手工补充说明')); assert.ok(text.includes('中文')); assert.ok(text.includes('[[日记/test]]'));
  assert.ok(!text.includes('旧事实')); assert.ok(!text.includes('旧出处')); assert.ok(!text.includes('拒绝的事实'));
  assert.equal(sharedMemory(memory), text);
  for (const p of ['', 'memory.md', '/tmp/memory.txt']) assert.throws(() => externalMemoryPath(p));
});
test('外部文件原子更新、幂等、定时不依赖 Dream 自动整理，并保留错误可重试', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'deck-share-'));
  try {
    const p = fixture({ enabled: true, path: path.join(dir, 'nested', 'memory.md'), intervalHours: 1 });
    const share = new DreamSharing(p, async () => memory);
    await share.tick();
    const first = await readFile(p.settings.dream.share.path, 'utf8');
    assert.equal(first, sharedMemory(memory)); assert.ok(p.settings.dream.share.lastSuccess);
    const saved = p.settings.dream.share.lastAttempt;
    await share.tick(); assert.equal(p.settings.dream.share.lastAttempt, saved);
    await share.sync(); assert.equal(await readFile(p.settings.dream.share.path, 'utf8'), first);
    p.settings.dream.share.path = 'relative.md';
    await share.sync(); assert.ok(p.settings.dream.share.lastError);
    p.settings.dream.share.path = path.join(dir, 'retry.md');
    await share.sync(); assert.equal(p.settings.dream.share.lastError, '');
    p.settings.dream.share.path = path.join(dir, 'empty.md');
    const empty = new DreamSharing(p, async () => null);
    await empty.sync(); assert.ok(p.settings.dream.share.lastError);
    const cleared = new DreamSharing(p, async () => '');
    await cleared.sync(); assert.equal(await readFile(p.settings.dream.share.path, 'utf8'), sharedMemory(''));
    assert.equal(p.settings.dream.share.lastError, '');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('Git 只提交共享文件，推送本地模拟远端，不夹带其他暂存修改；未变化时仍重试推送', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'deck-git-'));
  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  try {
    const repo = path.join(dir, 'repo'), remote = path.join(dir, 'remote.git');
    await mkdir(repo); git(repo, 'init', '-b', 'main'); git(dir, 'init', '--bare', remote);
    git(repo, 'config', 'user.email', 'test@example.com'); git(repo, 'config', 'user.name', 'Test');
    git(repo, 'remote', 'add', 'origin', remote);
    await writeFile(path.join(repo, 'other.txt'), 'base'); git(repo, 'add', 'other.txt'); git(repo, 'commit', '-m', 'initial');
    await writeFile(path.join(repo, 'other.txt'), 'staged unrelated'); git(repo, 'add', 'other.txt');
    const p = fixture({ enabled: true, gitPush: true, path: path.join(repo, 'memory.md') });
    const share = new DreamSharing(p, async () => memory);
    await share.sync(); assert.equal(p.settings.dream.share.lastError, '');
    assert.equal(git(repo, 'diff-tree', '--no-commit-id', '--name-only', '-r', 'HEAD'), 'memory.md');
    assert.equal(git(repo, 'diff', '--cached', '--name-only'), 'other.txt');
    assert.equal(git(dir, '--git-dir', remote, 'show', 'main:memory.md'), sharedMemory(memory).trim());
    const head = git(repo, 'rev-parse', 'HEAD');
    await share.sync(); assert.equal(git(repo, 'rev-parse', 'HEAD'), head);
    git(repo, 'remote', 'set-url', 'origin', path.join(dir, 'missing.git'));
    await share.sync(); assert.ok(p.settings.dream.share.lastError);
    git(repo, 'remote', 'set-url', 'origin', remote);
    await share.sync(); assert.equal(p.settings.dream.share.lastError, '');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('Dream 显示真实阶段、防止重复运行，完成后自动同步，失败时可再次运行', async () => {
  const settings = deepMerge(DEFAULTS, { dream: { scope: 'all' } }), files = new Map();
  let release, calls = 0, synced = 0;
  const vault = { getAbstractFileByPath: p => files.has(p) ? { path: p } : null, read: async f => files.get(f.path), create: async (p,t) => files.set(p,t), createFolder: async () => {}, process: async (f,fn) => files.set(f.path,fn(files.get(f.path))) };
  const p = { settings, jobs: {}, app: { vault }, saveSettings: async () => {}, notice: () => {} };
  files.set(journalPath(p.app, settings, dayKeyToday(settings)), '- TODO 用中文');
  const dream = new Dreaming(p, async () => { calls++; return new Promise(resolve => { release = resolve; }); });
  dream.sharing.sync = async () => { synced++; };
  settings.dream.share.enabled = true;
  const run = dream.run();
  for (let i = 0; i < 30 && !release; i++) await new Promise(r => setTimeout(r, 0));
  assert.equal(dream.busy, true); assert.equal(dream.progress.phase, 'model'); assert.ok(dream.progress.startedAt);
  await dream.run(); assert.equal(calls, 1);
  release('{"memories":[]}'); await run;
  assert.equal(dream.busy, false); assert.equal(dream.progress.phase, 'done'); assert.equal(synced, 1);
  files.set(journalPath(p.app, settings, dayKeyToday(settings)), '- TODO 新变化');
  dream.model = async () => 'invalid';
  await dream.run(); assert.equal(dream.progress.phase, 'error'); assert.equal(dream.busy, false);
});
test('共享禁止覆盖原记忆（含符号链接），失败不改变源文件', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'deck-source-'));
  try {
    const source = path.join(dir, 'memory.md');
    await writeFile(source, memory);
    const p = fixture({ path: source }); p.vaultPath = dir; p.settings.dream.path = 'memory.md';
    const share = new DreamSharing(p, async () => memory);
    await share.sync(); assert.match(p.settings.dream.share.lastError, /覆盖/);
    assert.equal(await readFile(source, 'utf8'), memory);
    const { symlink } = await import('node:fs/promises');
    const link = path.join(dir, 'alias.md'); await symlink(source, link);
    p.settings.dream.share.path = link;
    await share.sync(); assert.match(p.settings.dream.share.lastError, /覆盖/);
    assert.equal(await readFile(source, 'utf8'), memory);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('并发共享只读写一轮，关闭自动共享时定时器不写文件', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'deck-concurrent-'));
  try {
    const p = fixture({ path: path.join(dir, 'memory.md') });
    let calls = 0, release;
    const share = new DreamSharing(p, async () => { calls++; await new Promise(r => { release = r; }); return memory; });
    await share.tick(); assert.equal(calls, 0);
    const first = share.sync(), second = share.sync();
    for (let i = 0; i < 30 && !release; i++) await new Promise(r => setTimeout(r, 0));
    assert.equal(calls, 1); release(); await Promise.all([first, second]);
    assert.equal(share.busy, false); assert.equal(p.settings.dream.share.lastError, '');
  } finally { await rm(dir, { recursive: true, force: true }); }
});
test('resolveGitWorktreeRelative 规范化 Windows 反斜杠与 \\\\?\\ 前缀并拒绝越界路径', () => {
  assert.equal(
    resolveGitWorktreeRelative('\\\\?\\C:\\repo', '\\\\?\\C:\\repo\\notes', 'shared.md', path.win32),
    'notes/shared.md',
  );
  for (const badParent of ['C:\\', 'C:\\outside', 'C:\\repo\\.git']) {
    assert.throws(
      () => resolveGitWorktreeRelative('C:\\repo', badParent, badParent === 'C:\\' ? '..' : 'shared.md', path.win32),
      /Git 仓库工作区/,
    );
  }
  assert.throws(
    () => resolveGitWorktreeRelative('C:\\repo\\sub', 'C:\\repo', 'sub', path.win32),
    /Git 仓库工作区/,
  );
});

}
