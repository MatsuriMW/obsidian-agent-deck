import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register(
  "data:text/javascript," +
    encodeURIComponent(
      `export async function resolve(s,c,n){if(s==='obsidian')return {url:'data:text/javascript,export class MarkdownView{};export class Notice{};',shortCircuit:true};return n(s,c)}`,
    ),
);

const { pickMemories, memorySection, memoryEntries, Dreaming } = await import("../src/dream.js");
const { registerContextResolver, buildDelegationPayload } = await import("../src/harness.js");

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
  const { serializeMemoryFile, parseMemoryFile } = await import("../src/memory-store.js");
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
  const { buildExtractionPrompt, buildConsolidationPrompt } = await import("../src/dream-entries.js");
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
  const { scoreMemoryEntry, rawTerms } = await import("../src/memory-query-core.js");
  const { collectDecayCandidates, collectProfilePromotionHints, formatHealthReport } = await import("../src/dream-entries.js");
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
  const { pickMemoriesFromEntries } = await import("../src/memory-query-core.js");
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
  const { pickMemoriesFromEntries } = await import("../src/memory-query-core.js");
  const { expandGraphMemories } = await import("../src/memory-graph.js");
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

test("validFrom 按本地日历零点生效，避免 UTC+ 时区午夜后失效", async () => {
  const { isMemoryCurrent } = await import("../src/memory-query-core.js");
  const afterMidnight = new Date("2026-12-03T00:15:00").getTime();
  assert.equal(isMemoryCurrent({ state: "有效", validFrom: "2026-12-03" }, { nowMs: afterMidnight }), true);
  assert.equal(isMemoryCurrent({ state: "有效", validFrom: "2026-12-04" }, { nowMs: afterMidnight }), false);
});
