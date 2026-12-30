import test from "node:test";
import assert from "node:assert/strict";
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === "obsidian") return { url: "data:text/javascript,export class Notice{constructor(){}};export class MarkdownView{};export class Modal{constructor(app){this.app=app}};export class FuzzySuggestModal{constructor(app){this.app=app}}", shortCircuit: true };
  return next(spec, ctx);
}`));

const {
  DEFAULT_JOURNAL_POLICY,
  AI_ANCHOR_COMMENT,
  normalizeJournalPolicy,
  splitFrontMatterLines,
  extractTemplateHeadings,
  hasAiPlaceholder,
  expandJournalTemplateVars,
  resolveJournalInitialContent,
  findAiInsertPosition,
  getSharedJournalPromptState,
  shouldAskBeforeCreatingJournal,
} = await import("../src/journal/policy.js");
const { JournalSetupModal, openSharedJournalSetupModal } = await import("../src/ui/modals/journal-setup-modal.js");
const { planJournal, renderJournal, ensureTopRule } = await import("../src/journal/organize.js");
const { AutoLog } = await import("../src/journal/autolog.js");
const { DEFAULTS, normalizeLoadedSettings } = await import("../src/constants.js");
const { AgentUsage, USAGE_CACHE_VERSION } = await import("../src/tracking/readers.js");
const { readSpiralDayCutoff, parseSpiralFixedEvents, setSpiralAgentBarVisible, buildSpiralProjectSnapshot } = await import("../src/journal/spiral-compat.js");
const { recentSessions } = await import("../src/tracking/external-state.js");
const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
const { getOwnJournalPolicy, updateJournalPolicy, applySharedJournalPolicy, blockSessionMap } = await loadPluginBundle(
  "export { getOwnJournalPolicy, updateJournalPolicy, applySharedJournalPolicy } from './src/journal/actions.js'; export { blockSessionMap } from './src/journal/ai-records.js';",
);
const fs = await import("node:fs");
const os = await import("node:os");
const path = await import("node:path");

test("normalizeJournalPolicy handles fresh installs and explicit manual mode", () => {
  const fresh = normalizeJournalPolicy(undefined);
  assert.equal(fresh.configured, false);
  assert.equal(fresh.mode, "auto");
  assert.equal(fresh.templateSource, "obsidian");
  assert.equal(fresh.aiPlacement, "bottom");

  const manual = normalizeJournalPolicy({ mode: "manual" });
  assert.equal(manual.configured, false);
  assert.equal(manual.mode, "manual");

  const custom = normalizeJournalPolicy({
    configured: true,
    mode: "auto",
    templateSource: "custom",
    templateText: "## 今日计划\n{{ai}}",
    aiPlacement: "placeholder",
    updatedAt: 12345,
  });
  assert.equal(custom.configured, true);
  assert.equal(custom.templateSource, "custom");
  assert.equal(custom.aiPlacement, "placeholder");
  assert.equal(custom.updatedAt, 12345);
});

test("splitFrontMatterLines and extractTemplateHeadings support Unicode YAML keys and skip fences", () => {
  const md = [
    "---",
    "归属库: Note",
    "周期起始日期: 2026-11-27",
    "---",
    "",
    "# 今日复盘",
    "```markdown",
    "## 代码块里的假标题",
    "{{ai}}",
    "```",
    "## AI 记录",
    "{{ai}}",
    "### 细节",
  ].join("\n");

  const lines = md.split("\n");
  const fm = splitFrontMatterLines(lines);
  assert.equal(fm.start, 4);
  assert.deepEqual(fm.head, ["---", "归属库: Note", "周期起始日期: 2026-11-27", "---"]);

  const headings = extractTemplateHeadings(md);
  assert.deepEqual(
    headings.map((h) => h.raw),
    ["# 今日复盘", "## AI 记录", "### 细节"],
  );
  assert.equal(hasAiPlaceholder(md), true);
  assert.equal(hasAiPlaceholder("```md\n{{ai}}\n```"), false);
});

test("expandJournalTemplateVars and resolveJournalInitialContent handle obsidian, file, custom, none", async () => {
  const now = new Date("2026-11-27T09:15:00");
  const customOut = expandJournalTemplateVars("# {{title}}\n日期：{{date:YYYYMMDD}} {{time}}\n{{ai}}", {
    title: "20261127 - 日笔记",
    now,
  });
  assert.equal(customOut, `# 20261127 - 日笔记\n日期：20261127 09:15\n${AI_ANCHOR_COMMENT}`);

  const files = {
    "Templates/Obs.md": { path: "Templates/Obs.md", extension: "md", body: "obs:{{title}}:{{date:YYYY-MM-DD}}" },
    "Templates/CustomFile.md": { path: "Templates/CustomFile.md", extension: "md", body: "file:{{title}}\n{{ai}}" },
  };
  const app = {
    internalPlugins: {
      getPluginById: (id) => (id === "daily-notes" ? { enabled: true, instance: { options: { template: "Templates/Obs.md" } } } : null),
    },
    vault: {
      getAbstractFileByPath: (p) => files[p] || null,
      read: async (f) => f.body,
    },
  };

  assert.equal(
    await resolveJournalInitialContent(app, { templateSource: "obsidian" }, { path: "Log/20261127.md", now }),
    "obs:20261127:2026-11-27",
  );
  assert.equal(
    await resolveJournalInitialContent(app, { templateSource: "file", templatePath: "Templates/CustomFile.md" }, { path: "Log/20261127.md", now }),
    `file:20261127\n${AI_ANCHOR_COMMENT}`,
  );
  assert.equal(
    await resolveJournalInitialContent(app, { templateSource: "custom", templateText: "inline:{{title}}" }, { path: "Log/20261127.md", now }),
    "inline:20261127",
  );
  assert.equal(
    await resolveJournalInitialContent(app, { templateSource: "none" }, { path: "Log/20261127.md", now, fallbackSeed: "---\n---\n" }),
    "---\n---\n",
  );
});

test("findAiInsertPosition + planJournal + renderJournal support top, after-heading, placeholder, and Unicode frontmatter losslessly", () => {
  const layout = { order: ["active", "todo", "done"], titles: { active: "正在做", todo: "还要做", done: "已完成" } };

  // 1. Top placement below Chinese YAML frontmatter
  const noteTop = "---\n归属库: Note\n类型: Log\n---\n\n## 我的随想\n手写内容保持在下面\n";
  const planTop = planJournal(noteTop, { layout, placementPolicy: { aiPlacement: "top" } });
  const renderedTop = renderJournal(planTop);
  assert.ok(renderedTop.startsWith("---\n归属库: Note\n类型: Log\n---\n\n<!-- agent-deck:layout:start -->"), "top placement sits below Unicode frontmatter");
  assert.ok(renderedTop.includes("<!-- agent-deck:layout:end -->\n\n## 我的随想\n手写内容保持在下面"), "user content preserved below frame");
  // Idempotent on second organize pass
  assert.equal(renderJournal(planJournal(renderedTop, { layout, placementPolicy: { aiPlacement: "top" } })), renderedTop);

  // 2. Under a heading in the middle of template
  const noteMid = "---\n归属库: Note\n---\n\n## 今日计划\n- TODO 写周报\n\n## AI 记录\n\n## 晚间复盘\n总结一下\n";
  const planMid = planJournal(noteMid, { layout, placementPolicy: { aiPlacement: "after-heading", aiAnchorHeading: "## AI 记录" } });
  const renderedMid = renderJournal(planMid);
  const aiIdx = renderedMid.indexOf("## AI 记录");
  const startIdx = renderedMid.indexOf("<!-- agent-deck:layout:start -->");
  const endIdx = renderedMid.indexOf("<!-- agent-deck:layout:end -->");
  const revIdx = renderedMid.indexOf("## 晚间复盘");
  assert.ok(aiIdx >= 0 && aiIdx < startIdx && startIdx < endIdx && endIdx < revIdx, "AI region placed cleanly between target heading and next section");
  assert.equal(renderJournal(planJournal(renderedMid, { layout, placementPolicy: { aiPlacement: "after-heading", aiAnchorHeading: "## AI 记录" } })), renderedMid);
  // ensureTopRule does not double-insert dividers
  assert.equal(ensureTopRule(renderedMid), renderedMid);

  // 3. {{ai}} / anchor comment in-place replacement
  const noteAnchor = `## 上半部分\n上面\n\n${AI_ANCHOR_COMMENT}\n\n## 下半部分\n下面\n`;
  const renderedAnchor = renderJournal(planJournal(noteAnchor, { layout, placementPolicy: { aiPlacement: "placeholder" } }));
  assert.ok(!renderedAnchor.includes(AI_ANCHOR_COMMENT), "anchor comment replaced on frame creation");
  assert.ok(renderedAnchor.indexOf("## 上半部分") < renderedAnchor.indexOf("<!-- agent-deck:layout:start -->"));
  assert.ok(renderedAnchor.indexOf("<!-- agent-deck:layout:end -->") < renderedAnchor.indexOf("## 下半部分"));
  assert.equal(renderJournal(planJournal(renderedAnchor, { layout, placementPolicy: { aiPlacement: "placeholder" } })), renderedAnchor);

  // 4. Missing heading falls back to bottom cleanly
  const posFallback = findAiInsertPosition("## 其他标题\n正文", { aiPlacement: "after-heading", aiAnchorHeading: "## 不存在" });
  assert.equal(posFallback.head, "## 其他标题\n正文\n\n");
  assert.equal(posFallback.tail, "\n");
});

test("AutoLog.runOnce prompts once when unconfigured and respects manual choice until note appears", async () => {
  const files = new Map();
  let prompts = 0;
  let policy = { ...DEFAULT_JOURNAL_POLICY };
  const today = new Date();
  const y = today.getFullYear();
  const m = String(today.getMonth() + 1).padStart(2, "0");
  const d = String(today.getDate()).padStart(2, "0");
  const journalName = `${y}_${m}_${d}.md`;

  const usage = new AgentUsage({}, { fullHistoryDays: 14 });
  usage.day = () => ({
    list: [{
      sid: "sid-policy-1",
      agent: "claude",
      title: "重构设置模块",
      text: "重构设置模块",
      min: 3,
      out: 100,
      fresh: 50,
      segs: [[60, 63]],
    }],
  });
  usage.summary = () => usage.day();
  usage.meta.set("sid-policy-1", {
    state: "wait",
    lastAt: Date.now() - 120_000,
    lastText: "已完成重构。",
    rounds: [{ user: "重构设置模块", text: "已完成重构。", endMs: Date.now() - 120_000 }],
  });

  const cfg = {
    ...DEFAULTS,
    journalFolder: "日记",
    journalFormat: "YYYY_MM_DD",
    journalPolicy: { ...policy },
    autoLogState: {},
    autoLogMinMinutes: 1,
    autoLogFallback: true,
    recordRules: { ...DEFAULTS.recordRules, showTimeRange: false },
  };
  const fakeFile = (pPath) => ({ path: pPath, extension: "md" });
  const app = {
    vault: {
      getAbstractFileByPath: (p) => (files.has(p) ? fakeFile(p) : null),
      read: async (f) => files.get(f.path) ?? "",
      process: async (f, fn) => { files.set(f.path, fn(files.get(f.path) ?? "")); },
    },
    workspace: { iterateAllLeaves() {} },
  };
  const plugin = {
    app,
    settings: cfg,
    usage,
    agentEnabled: () => true,
    getJournalPolicy: () => policy,
    promptJournalPolicyIfNeeded: async ({ manualTrigger }) => {
      prompts++;
      if (!manualTrigger && prompts === 1) {
        // First time user dismisses
        return { saved: false, dismissed: true };
      }
      // Second (manual) prompt chooses manual mode + top placement
      policy = normalizeJournalPolicy({ configured: true, mode: "manual", aiPlacement: "top", updatedAt: 100 });
      cfg.journalPolicy = policy;
      return { saved: true, policy };
    },
    ensureNoteFile: async (pPath, content = "") => {
      files.set(pPath, content);
      return { path: pPath, file: fakeFile(pPath) };
    },
    refreshUI() {},
    saveSettings: async () => {},
    taskBlockId: () => `claude-rec-${USAGE_CACHE_VERSION}`,
  };

  const autolog = new AutoLog(plugin);
  autolog.ask = async (askItems) => new Map(askItems.map(({ x }) => [
    x.sid,
    { label: x.title, proj: "", summary: "已完成重构。", kind: "code", matchKey: null, done: false, todos: [], skip: false },
  ]));
  // 1. Background run when unconfigured prompts & respects dismissal (no file created)
  const r1 = await autolog.runOnce({ fallback: true, manual: false, notify: false });
  assert.equal(prompts, 1);
  assert.equal(files.size, 0);
  assert.equal(r1.error, "");

  // 2. Manual run prompts again; user chooses manual + top placement -> still does not create file, reports missing
  const r2 = await autolog.runOnce({ fallback: true, manual: true, notify: false });
  assert.equal(prompts, 2);
  assert.equal(files.size, 0);
  assert.ok(r2.error.length > 0);

  // 3. Background run after manual mode selected: does NOT re-prompt and does NOT create file
  const r3 = await autolog.runOnce({ fallback: true, manual: false, notify: false });
  assert.equal(prompts, 2);
  assert.equal(files.size, 0);
  assert.equal(r3.error, "");

  // 4. User creates today's note manually with frontmatter + user text; next run writes AI region at TOP below frontmatter!
  const targetPath = `日记/${journalName}`;
  files.set(targetPath, "---\n归属库: Note\n---\n\n## 我的日志\n手写内容\n");
  await autolog.runOnce({ fallback: true, manual: false, notify: false });
  const after = files.get(targetPath);
  assert.ok(after.includes("重构设置模块"), "writes AI task once user created daily note");
  assert.ok(
    after.indexOf("归属库: Note") < after.indexOf("<!-- agent-deck:layout:start -->")
    && after.indexOf("<!-- agent-deck:layout:end -->") < after.indexOf("## 我的日志"),
    "honors top placement chosen in modal while preserving user frontmatter and body",
  );
});

test("JournalSetupModal switches copy and dismissedDay guard based on whether targetPath exists", async () => {
  const makeEl = (tag = "div", { cls = "", text = "" } = {}) => {
    const node = {
      tag,
      cls,
      text,
      value: "",
      children: [],
      style: {},
      empty() { this.children = []; },
      addClass(...c) { this.cls = [this.cls, ...c].filter(Boolean).join(" "); },
      createDiv(opts) { const d = makeEl("div", opts); this.children.push(d); return d; },
      createEl(tName, opts) { const e = makeEl(tName, opts); this.children.push(e); return e; },
      remove() {},
    };
    return node;
  };
  const findByCls = (root, cls) => {
    const out = [];
    const walk = (n) => {
      if ((n.cls || "").split(/\s+/).includes(cls)) out.push(n);
      for (const ch of n.children || []) walk(ch);
    };
    walk(root);
    return out;
  };

  let exists = false;
  const app = {
    vault: { getAbstractFileByPath: (p) => (exists && p === "2026-11-27.md" ? { path: p } : null) },
    plugins: { plugins: {} },
  };
  const plugin = {
    app,
    settings: {},
    getJournalPolicy: () => ({ ...DEFAULT_JOURNAL_POLICY, configured: true, mode: "auto" }),
  };

  const makeModal = () => {
    const m = new JournalSetupModal(app, plugin, { day: "2026_11_27", targetPath: "2026-11-27.md" });
    m.contentEl = makeEl("div");
    m.modalEl = makeEl("div");
    m.close = () => m.onClose();
    return m;
  };

  // Missing note -> creation wording & sets dismissedDay when dismissed
  const shared = getSharedJournalPromptState(app);
  shared.dismissedDay = "";
  const mMissing = makeModal();
  mMissing.render();
  assert.equal(findByCls(mMissing.contentEl, "ad-modalhead__title")[0].text, "今日日记还未创建");
  const missingBtns = findByCls(mMissing.contentEl, "ad-modalfoot")[0].children.map((b) => b.text);
  assert.deepEqual(missingBtns, ["今天先不建", "保存并新建今日日记"]);
  mMissing.onClose();
  assert.equal(shared.dismissedDay, "20261127");

  // Cross-plugin day format normalization ("2026_11_27" dismissed suppresses background "2026-11-27")
  const suppressed = await openSharedJournalSetupModal(plugin, {
    day: "2026-11-27",
    targetPath: "2026-11-27.md",
    manualTrigger: false,
  });
  assert.deepEqual(suppressed, { saved: false, dismissed: true });

  // Existing note -> settings configuration wording & does NOT set dismissedDay
  exists = true;
  shared.dismissedDay = "";
  const mExists = makeModal();
  mExists.render();
  assert.equal(findByCls(mExists.contentEl, "ad-modalhead__title")[0].text, "配置今日日记创建规则");
  const existingBtns = findByCls(mExists.contentEl, "ad-modalfoot")[0].children.map((b) => b.text);
  assert.deepEqual(existingBtns, ["取消", "保存设定"]);
  mExists.onClose();
  assert.equal(shared.dismissedDay, "");

  // Typing {{ai}} live while unconfigured auto-selects placeholder placement
  const mCustom = new JournalSetupModal(app, {
    settings: {},
    getJournalPolicy: () => ({ ...DEFAULT_JOURNAL_POLICY, configured: false, mode: "auto" }),
  }, { day: "2026_11_27", targetPath: "missing.md" });
  mCustom.contentEl = makeEl("div");
  mCustom.modalEl = makeEl("div");
  mCustom.render();
  mCustom.state.templateSource = "custom";
  mCustom.state.templateText = "## 晨间计划\n{{ai}}\n## 夜间总结";
  await mCustom.refreshTemplateHints();
  assert.equal(mCustom.state.aiPlacement, "placeholder");
});

test("deferJournalSetupPrompt suppresses background startup modal until manual trigger or note creation", async () => {
  const { UsageStore } = await import("../src/tracking/readers.js");
  const day = "2026_12_24";
  const journalName = "2026-12-24.md";
  const files = new Map();
  let prompts = 0;
  let saved = 0;
  const cfg = {
    journalFolder: "日记",
    journalFormat: "YYYY-MM-DD",
    dayCutoff: 0,
    journalAutoWrite: true,
    journalPolicy: { ...DEFAULT_JOURNAL_POLICY, configured: false },
    ui: { deferJournalSetupPrompt: true },
    autoLogState: {},
    agents: {},
  };
  const usage = {
    summary: () => ({ list: [{ sid: "s-defer-1", agent: "claude", title: "Demo", state: "done", cwd: "/tmp", startAt: Date.now() - 60000, lastAt: Date.now(), turns: 1, rounds: [{ n: 1, ask: "hi", said: "ok" }] }] }),
    meta: new Map(),
    cfg,
  };
  const app = {
    vault: {
      getAbstractFileByPath: (p) => (files.has(p) ? { path: p, basename: p.split("/").pop().replace(/\.md$/, "") } : null),
      read: async (f) => files.get(f.path) || "",
      modify: async (f, txt) => { files.set(f.path, txt); },
      create: async (p, txt) => { files.set(p, txt); return { path: p }; },
      createFolder: async () => {},
    },
    workspace: { iterateAllLeaves() {} },
    internalPlugins: { getPluginById: () => null },
    plugins: { plugins: { "templater-obsidian": {} } },
  };
  const plugin = {
    app,
    settings: cfg,
    usage,
    agentEnabled: () => true,
    getJournalPolicy: () => cfg.journalPolicy,
    promptJournalPolicyIfNeeded: async () => { prompts += 1; return { saved: false, dismissed: true }; },
    saveSettings: async () => { saved += 1; },
    refreshUI() {},
    taskBlockId: () => `claude-rec-${USAGE_CACHE_VERSION}`,
  };
  const autolog = new AutoLog(plugin);
  autolog.dayKey = () => day;
  autolog.journalFile = (d) => app.vault.getAbstractFileByPath(`日记/${d.replace(/_/g, "-")}.md`);
  autolog.journalPath = (d) => `日记/${d.replace(/_/g, "-")}.md`;
  autolog.ask = async () => new Map();
  autolog.reconcileExecutions = async () => false;
  autolog.processDay = async () => ({ asked: 0, changes: [] });

  await autolog.runOnce({ fallback: true, manual: false, notify: false });
  assert.equal(prompts, 0, "background run skips setup modal when deferJournalSetupPrompt is true");
  assert.equal(files.size, 0);

  await autolog.runOnce({ fallback: true, manual: true, notify: false });
  assert.equal(prompts, 1, "manual trigger still prompts");

  files.set(`日记/${journalName}`, "# 2026-12-24\n");
  await autolog.runOnce({ fallback: true, manual: false, notify: false });
  assert.equal(cfg.ui.deferJournalSetupPrompt, undefined, "flag clears once today's journal exists");
  assert.ok(saved >= 1);
  assert.ok(UsageStore);
});

test("JournalSetupModal auto-closes and cleans listeners when target note is created externally", async () => {
  const vaultHandlers = new Map();
  const wsHandlers = new Map();
  const offCalls = [];
  const makeBus = (store, name) => ({
    on: (evt, cb) => {
      const ref = { name, evt, cb };
      store.set(evt, cb);
      return ref;
    },
    offref: (ref) => { offCalls.push(ref); },
  });
  const app = {
    vault: {
      getAbstractFileByPath: () => null,
      ...makeBus(vaultHandlers, "vault"),
    },
    workspace: makeBus(wsHandlers, "workspace"),
    plugins: { plugins: {} },
  };
  let resolved = null;
  const plugin = {
    app,
    settings: {},
    getJournalPolicy: () => ({ ...DEFAULT_JOURNAL_POLICY, configured: false }),
  };
  const m = new JournalSetupModal(app, plugin, {
    day: "2026_12_24",
    targetPath: "日记/2026-12-24.md",
    onResolve: (r) => { resolved = r; },
  });
  m.contentEl = { empty() {}, createDiv() { return this; }, createEl() { return this; } };
  m.modalEl = { addClass() {} };
  m.render = () => {};
  m.refreshTemplateHints = () => {};
  m.close = () => m.onClose();

  m.onOpen();
  assert.ok(vaultHandlers.has("create"));
  assert.ok(wsHandlers.has("file-open"));
  vaultHandlers.get("create")({ path: "日记/2026-12-24.md" });
  assert.deepEqual(resolved, { saved: false, dismissed: false, createdExternally: true });
  assert.equal(offCalls.length, 2, "cleans up both create and file-open listeners");
});

test("autolog keeps managed journal sections tidy by default and respects journalAutoTidy=false", async () => {
  const cfg = structuredClone(DEFAULTS);
  const plugin = { app: { plugins: { plugins: {} }, vault: { getAbstractFileByPath: () => null } }, settings: cfg, usage: { meta: new Map() }, jobs: {}, getJournalPolicy: () => ({ configured: true }) };
  const autolog = new AutoLog(plugin);
  const text = [
    "# 2026-12-24", "", "<!-- agent-deck:layout:start -->", "",
    "---", "<!-- agent-deck:section:active:heading -->", "## 正在做",
    "- DOING 🤖 甲任务 ^ad-a", "- DONE 🤖 乙任务 ^ad-b", "<!-- agent-deck:section:active:end -->", "",
    "---", "<!-- agent-deck:section:todo:heading -->", "## 还要做", "<!-- agent-deck:section:todo:end -->", "",
    "---", "<!-- agent-deck:section:done:heading -->", "## 已完成", "<!-- agent-deck:section:done:end -->", "",
    "---", "<!-- agent-deck:layout:end -->", "",
  ].join("\n");
  const tidy = autolog.applyConfiguredOrdering(text, "日记/2026-12-24.md");
  assert.ok(tidy.indexOf("乙任务") > tidy.indexOf("## 已完成"), "finished AI task moves into the done section automatically");
  assert.ok(tidy.indexOf("甲任务") < tidy.indexOf("## 还要做"), "running task stays in progress");

  // cursorText evaluates editor cursor against pre-mutation layout bounds.
  const shiftedPlugin = {
    app: { plugins: { plugins: {} }, vault: { getAbstractFileByPath: () => null } },
    viewForPath: () => ({ editor: { hasFocus: () => true, getCursor: () => ({ line: 5, ch: 0 }) } }),
    settings: cfg,
    usage: { meta: new Map() },
    jobs: {},
    getJournalPolicy: () => ({ configured: true }),
  };
  const shiftedAutolog = new AutoLog(shiftedPlugin);
  const mutatedAbove = "\n\n\n" + text;
  assert.equal(
    shiftedAutolog.applyConfiguredOrdering(mutatedAbove, "日记/2026-12-24.md", { cursorText: text }),
    mutatedAbove,
    "cursor inside pre-mutation layout pauses auto-tidy even after lines are inserted above",
  );
  assert.notEqual(
    shiftedAutolog.applyConfiguredOrdering(mutatedAbove, "日记/2026-12-24.md"),
    mutatedAbove,
    "without cursorText, pre-mutation cursor line falls outside shifted layout bounds",
  );
  const brokenBase = "# 2026-12-24\n<!-- agent-deck:layout:start -->\n- DOING 🤖 未闭合";
  assert.equal(shiftedAutolog.cursorInLayout("日记/2026-12-24.md", brokenBase), false, "incomplete cursorText degrades safely to false");
  assert.ok(
    shiftedAutolog.applyConfiguredOrdering(text, "日记/2026-12-24.md", { cursorText: brokenBase }).indexOf("乙任务")
      > shiftedAutolog.applyConfiguredOrdering(text, "日记/2026-12-24.md", { cursorText: brokenBase }).indexOf("## 已完成"),
    "applyConfiguredOrdering still tidies healed text when pre-mutation cursorText has incomplete layout markers",
  );

  cfg.journalAutoTidy = false;
  assert.equal(autolog.applyConfiguredOrdering(text, "日记/2026-12-24.md"), text, "user opt-out is respected");
});

test("shouldAskBeforeCreatingJournal and promptJournalPolicyIfNeeded auto-configure plain vaults without overriding user choices", async () => {
  const { promptJournalPolicyIfNeeded } = await loadPluginBundle("export { promptJournalPolicyIfNeeded } from './src/journal/actions.js';");
  assert.equal(shouldAskBeforeCreatingJournal({ plugins: { plugins: {} }, internalPlugins: { getPluginById: () => null } }), false);
  assert.equal(shouldAskBeforeCreatingJournal({ plugins: { plugins: { "templater-obsidian": {} } }, internalPlugins: { getPluginById: () => null } }), true);
  assert.equal(shouldAskBeforeCreatingJournal({ plugins: { plugins: {} }, internalPlugins: { getPluginById: () => ({ enabled: true, instance: { options: { template: "Templates/Daily.md" } } }) } }), true);

  let savedPolicy = null;
  const plainApp = { plugins: { plugins: {} }, internalPlugins: { getPluginById: () => null }, workspace: { trigger() {} } };
  const plugin = {
    app: plainApp,
    settings: { journalFolder: "日记", journalFormat: "YYYY-MM-DD", journalPolicy: { ...DEFAULT_JOURNAL_POLICY, configured: false } },
    getOwnJournalPolicy: () => plugin.settings.journalPolicy,
    getJournalPolicy: () => plugin.settings.journalPolicy,
    updateJournalPolicy: async (patch) => {
      savedPolicy = { ...patch };
      plugin.settings.journalPolicy = savedPolicy;
      return savedPolicy;
    },
    saveSettings: async () => {},
    notice() {},
  };
  const autoRes = await promptJournalPolicyIfNeeded(plugin, { day: "2026_12_24", targetPath: "日记/2026-12-24.md" });
  assert.equal(autoRes.autoConfigured, true);
  assert.equal(savedPolicy.configured, true);
  assert.equal(savedPolicy.mode, "auto");

  // Existing user preference (manual) must never be overwritten
  savedPolicy = null;
  plugin.settings.journalPolicy = { ...DEFAULT_JOURNAL_POLICY, configured: true, mode: "manual" };
  const kept = await promptJournalPolicyIfNeeded(plugin, { day: "2026_12_24", targetPath: "日记/2026-12-24.md" });
  assert.equal(kept.policy.mode, "manual");
  assert.equal(savedPolicy, null);
});

test("journalAutoCreate migrates into journalPolicy.mode without dual-write and spiral-compat adapts Spiral cleanly", async () => {
  // 1. Legacy journalAutoCreate=false migrates once in normalizeLoadedSettings and drops the legacy key
  const { settings } = normalizeLoadedSettings({ journalAutoCreate: false });
  assert.equal(settings.journalPolicy.mode, "manual");
  assert.equal(settings.journalAutoCreate, undefined);
  assert.equal(DEFAULTS.journalAutoCreate, undefined);

  // 2. updateJournalPolicy and applySharedJournalPolicy keep journalPolicy as single source of truth
  let pushed = null;
  const mockApp = {
    plugins: {
      plugins: {
        "nautilus-spiral": {
          api: {
            dayCutoff: () => 5,
            parseJournal: () => [
              { kind: "event", line: 0, morningSleep: true },
              { kind: "task", line: 1 },
            ],
          },
          journalDayCutoff: () => 4,
          applySharedJournalPolicy: async (policy) => { pushed = policy; },
        },
      },
    },
    workspace: { trigger() {} },
  };
  const plugin = {
    app: mockApp,
    settings: { journalPolicy: { ...DEFAULT_JOURNAL_POLICY } },
    saveSettings: async () => {},
    getOwnJournalPolicy() { return getOwnJournalPolicy(this); },
    getJournalPolicy() { return this.getOwnJournalPolicy(); },
  };
  const updated = await updateJournalPolicy(plugin, { mode: "manual" });
  assert.equal(updated.mode, "manual");
  assert.equal(plugin.settings.journalAutoCreate, undefined);
  assert.equal(pushed?.mode, "manual");

  await applySharedJournalPolicy(plugin, { ...updated, mode: "auto", updatedAt: updated.updatedAt + 10 }, { from: "nautilus-spiral" });
  assert.equal(plugin.settings.journalPolicy.mode, "auto");
  assert.equal(plugin.settings.journalAutoCreate, undefined);

  // 3. spiral-compat prefers api.dayCutoff() and filters parseJournal events safely
  assert.equal(readSpiralDayCutoff(mockApp), 5);
  assert.deepEqual(parseSpiralFixedEvents(mockApp, "- 02:00-08:00 sleep"), [{ kind: "event", line: 0, morningSleep: true }]);

  const tmpVault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-spiral-compat-"));
  try {
    const spiralDir = path.join(tmpVault, ".obsidian", "plugins", "nautilus-spiral");
    fs.mkdirSync(spiralDir, { recursive: true });
    fs.writeFileSync(path.join(spiralDir, "data.json"), JSON.stringify({ agentStatus: true }));
    const res = await setSpiralAgentBarVisible({ vaultPath: tmpVault, app: mockApp }, false, { backup: true });
    assert.equal(res.changed, true);
    const disk = JSON.parse(fs.readFileSync(path.join(spiralDir, "data.json"), "utf8"));
    assert.equal(disk.agentStatus, false);
  } finally {
    fs.rmSync(tmpVault, { recursive: true, force: true });
  }

  // 4. Unified blockSessionMap handles autoLogState + taskBindings + jobs with optional filters
  const bmap = blockSessionMap({
    settings: {
      autoLogState: {
        "2026_12_01": {
          "s-keep": { blockId: "ad-1" },
          "s-skip": { blockId: "ad-2", skip: true },
        },
      },
      taskBindings: {
        "s-bind": { blockId: "ad-1" },
      },
    },
    jobs: {
      j1: { blockId: "ad-3", sessionId: "s-job", path: "日记/2026-12-01.md" },
      j2: { blockId: "ad-4", sessionId: "s-other", path: "notes/other.md" },
    },
  }, { filePath: "日记/2026-12-01.md", excludeSkipped: true, includeUnboundBlock: true });
  assert.deepEqual([...bmap.get("ad-1")].sort(), ["s-bind", "s-keep"]);
  assert.equal(bmap.has("ad-2"), false);
  assert.deepEqual([...bmap.get("ad-3")], ["s-job"]);
  assert.equal(bmap.has("ad-4"), false);
});

test("buildSpiralProjectSnapshot merges client projects, disk rules, sanitized highlights, and live blockers", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-spiral-proj-snap-"));
  const projA = path.join(root, "proj-alpha");
  const projB = path.join(root, "proj-beta");
  const tmpRun = path.join(os.tmpdir(), "ad-verify-run-xyz");
  fs.mkdirSync(projA, { recursive: true });
  fs.mkdirSync(projB, { recursive: true });
  fs.mkdirSync(tmpRun, { recursive: true });
  try {
    fs.writeFileSync(path.join(projA, "AGENTS.md"), "# Alpha\n\n## Goals\n- Ship stable API\n\n## Non-Goals\n- No bloat\n");
    fs.writeFileSync(path.join(projB, "CLAUDE.md"), "# Beta\nConcise rule summary without goals heading.\n");
    const now = 1_765_000_000_000;
    const files = [
      { path: "Projects/Beta.md", basename: "Beta", extension: "md" },
      { path: "Projects/Secret.md", basename: "Secret", extension: "md" },
    ];
    const fmMap = new Map([
      ["Projects/Beta.md", { type: "project", "project-name": "Beta Note", "project-folder": projB }],
      ["Projects/Secret.md", { type: "project", private: true }],
    ]);
    const metaMap = new Map([
      ["sid-1", {
        agent: "codex",
        model: "gpt-5.3-codex",
        state: "wait",
        lastAt: now - 3 * 86400000,
        assignedProject: { name: "Alpha", root: projA },
        rounds: [{ ask: "Check", said: "::browser-complete{title=\"done\"}\n结论：统一项目真源与回归测试完成" }],
      }],
      ["sid-sub", { agent: "claude", parentSid: "sid-1", isSubagent: true, lastAt: now - 1000, lastText: "subagent internal" }],
      ["sid-err", { agent: "claude", model: "claude-opus-4", state: "error", lastAt: now - 2000, lastText: "Build failed" }],
      ["sid-head", { agent: "claude", model: "claude-sonnet-4", state: "wait", lastAt: now - 3 * 86400000, lastText: "已完成热重载。\n## 验证结果\n全部通过" }],
    ]);
    const fakePlugin = {
      settings: {
        projectFolders: { Alpha: projA },
        ui: {
          sidebarProjects: {
            details: {
              "path:/private/tmp/hidden-demo": { hidden: "hidden-demo (tmp)" },
            },
          },
        },
      },
      usage: {
        meta: metaMap,
        clientProjectFolders: () => [{ cwd: projB, name: "proj-beta", rawBaseName: "proj-beta" }],
      },
      liveSessions: () => [
        { sid: "sid-1", agent: "codex", cwd: projA, state: "wait", lastAt: now - 3 * 86400000 },
        { sid: "sid-err", agent: "claude", cwd: projB, state: "error", lastAt: now - 2000 },
        { sid: "sid-tmp", agent: "codex", cwd: tmpRun, state: "wait", lastAt: now - 1000 },
      ],
      recentSessions: () => [
        { sid: "sid-old-1", agent: "codex", cwd: projA, state: "wait", lastAt: now - 10 * 86400000 },
        { sid: "sid-old-2", agent: "codex", cwd: projA, state: "wait", lastAt: now - 12 * 86400000 },
      ],
      agentEnabled: () => true,
      jobs: {},
      app: {
        vault: { getMarkdownFiles: () => files },
        metadataCache: {
          getFileCache: (f) => ({ frontmatter: fmMap.get(f.path) }),
          getFirstLinkpathDest: () => null,
        },
      },
    };
    const snap = buildSpiralProjectSnapshot(fakePlugin, { days: 30, now });
    assert.equal(snap.schemaVersion, 1);
    const alpha = snap.projects.find((p) => p.name === "Alpha");
    const beta = snap.projects.find((p) => p.name === "proj-beta");
    assert.ok(alpha && beta, "both registered and client-discovered projects included");
    assert.equal(snap.projects.some((p) => p.name === "Secret" || p.name === "ad-verify-run-xyz"), false);
    assert.equal(alpha.goals, "Ship stable API");
    assert.equal(alpha.nonGoals, "No bloat");
    assert.equal(alpha.hasLiveBlocker, false, "old settled wait session does not flag live blocker");
    assert.equal(beta.notePath, "Projects/Beta.md");
    assert.equal(beta.ruleSummary.includes("Concise rule summary"), true);
    assert.equal(beta.hasLiveBlocker, true, "live 24h error triggers hasLiveBlocker");
    assert.equal(snap.hiddenPaths.includes("/tmp/hidden-demo"), true);
    assert.equal(snap.assignedBySid["sid-1"].name, "Alpha");
    assert.equal(snap.sessionHighlights["sid-1"].excerpt.includes("browser-complete"), false);
    assert.equal(snap.sessionHighlights["sid-1"].excerpt, "统一项目真源与回归测试完成");
    assert.equal(snap.sessionHighlights["sid-head"].excerpt, "已完成热重载。");
    assert.equal(snap.sessionHighlights["sid-sub"], undefined, "subagent excluded from highlights");
    assert.equal(snap.sessionHighlights["sid-err"].err, true);

    const snapLater = buildSpiralProjectSnapshot(fakePlugin, { days: 30, now: now + 5000 });
    assert.equal(snap.sig, snapLater.sig, "structural sig stays stable across generatedAt ticks");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(tmpRun, { recursive: true, force: true });
  }
});

test("recentSessions and buildSpiralProjectSnapshot handle undefined usage during startup window", () => {
  const now = 1_765_000_000_000;
  const devRoot = process.platform === "win32" ? "C:/Users/dev" : "/Users/dev";
  const plugin = {
    settings: { projectFolders: { Alpha: `${devRoot}/alpha` }, ui: { sidebarProjects: {} } },
    jobs: {},
    agentEnabled: () => true,
  };
  assert.deepEqual(recentSessions(plugin, { days: 30 }), []);
  const snap = buildSpiralProjectSnapshot(plugin, { days: 30, now });
  assert.equal(snap.schemaVersion, 1);
  assert.deepEqual(snap.journalLinks, []);
  assert.ok(Array.isArray(snap.projects));
});

test("buildSpiralProjectSnapshot exports validated journalLinks and reflects them in sig", () => {
  const now = 1_765_000_000_000;
  const devRoot = process.platform === "win32" ? "C:/Users/dev" : "/Users/dev";
  const alphaDir = `${devRoot}/alpha`;
  const alphaWtDir = `${devRoot}/alpha-wt`;
  const baseSettings = {
    projectFolders: { Alpha: alphaDir },
    ui: { sidebarProjects: { details: {} } },
  };
  const withLinks = {
    projectFolders: { Alpha: alphaDir },
    ui: {
      sidebarProjects: {
        details: {},
        journalLinks: [
          { source: alphaWtDir, name: "Alpha", path: alphaDir },
          { source: `${devRoot}/bad-missing`, name: "Renamed", path: alphaDir },
          { source: `${devRoot}/overlap`, name: "Alpha", path: alphaDir },
          { source: `${devRoot}/overlap/sub`, name: "Alpha", path: alphaDir },
        ],
      },
    },
  };
  const mkPlugin = (settings) => ({
    settings,
    usage: { meta: new Map(), clientProjectFolders: () => [] },
    liveSessions: () => [],
    recentSessions: () => [],
    jobs: {},
    agentEnabled: () => true,
  });
  const baseSnap = buildSpiralProjectSnapshot(mkPlugin(baseSettings), { days: 30, now });
  const linkSnap = buildSpiralProjectSnapshot(mkPlugin(withLinks), { days: 30, now });
  const linkSnapLater = buildSpiralProjectSnapshot(mkPlugin(withLinks), { days: 30, now: now + 5000 });
  assert.deepEqual(linkSnap.journalLinks, [{ source: alphaWtDir, name: "Alpha", path: alphaDir }]);
  assert.notEqual(linkSnap.sig, baseSnap.sig, "sig changes when validated journalLinks change");
  assert.equal(linkSnap.sig, linkSnapLater.sig, "sig stays stable across generatedAt ticks");
});
