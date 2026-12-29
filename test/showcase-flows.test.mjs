import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

const root = path.resolve(import.meta.dirname, "..");

class Element {
  constructor(tag = "div", options = {}) {
    this.tag = tag;
    this.cls = options.cls || "";
    this.classes = new Set(String(options.cls || "").split(/\s+/).filter(Boolean));
    this.text = options.text || "";
    this.textContent = options.text || "";
    this.value = options.value ?? options.attr?.value ?? "";
    this.attrs = { ...(options.attr || {}) };
    this.dataset = {};
    this.ownerDocument = globalThis.document;
    this.children = [];
    this.listeners = {};
    this.style = { setProperty() {} };
    this.classList = {
      add: (...xs) => xs.forEach((x) => this.classes.add(x)),
      remove: (...xs) => xs.forEach((x) => this.classes.delete(x)),
      contains: (x) => this.classes.has(x),
      toggle: (x, on) => (on ? this.classes.add(x) : this.classes.delete(x)),
    };
  }
  addClass(...xs) { xs.forEach((x) => this.classes.add(x)); this.cls = [...this.classes].join(" "); }
  removeClass(...xs) { xs.forEach((x) => this.classes.delete(x)); this.cls = [...this.classes].join(" "); }
  setText(t) { this.text = t; this.textContent = t; }
  setAttribute(k, v) { this.attrs[k] = String(v); }
  setAttr(k, v) { this.attrs[k] = String(v); }
  createEl(tag, options = {}) { const el = new Element(tag, options); return this.appendChild(el); }
  createDiv(options = {}) { return this.createEl("div", options); }
  createSpan(options = {}) { return this.createEl("span", options); }
  appendChild(el) { el.parentElement = this; this.children.push(el); return el; }
  empty() { this.children = []; }
  focus() { this.focused = true; }
  contains(other) { return this.all().includes(other); }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
}

const obsidianStub = `
export class Plugin {
  constructor() { this.cleanups = []; }
  register(fn) { this.cleanups.push(fn); }
  registerView() {}
  addRibbonIcon() {}
  addSettingTab() {}
  registerEditorExtension() {}
  registerMarkdownPostProcessor() {}
  addCommand(cmd) { (this._commands ||= []).push(cmd); }
  registerObsidianProtocolHandler() {}
  registerInterval(id) { this.register(() => clearInterval(id)); }
}
export class Notice { constructor(msg) { this.msg = msg; } hide() {} }
export class Modal {
  constructor(app) { this.app = app; this.contentEl = new globalThis.__showcaseObs.Element(); this.modalEl = new globalThis.__showcaseObs.Element(); this.scope = { register() {} }; }
  open() { return this.onOpen?.(); }
  close() { this.closed = true; return this.onClose?.(); }
}
export class Menu {
  constructor() { this.items = []; }
  addItem(fn) { const mi = { setTitle() { return this; }, setIcon() { return this; }, setDisabled() { return this; }, setChecked() { return this; }, onClick() { return this; } }; fn(mi); this.items.push(mi); return this; }
  addSeparator() { return this; }
  showAtMouseEvent() {}
  showAtPosition() {}
}
export class MarkdownView {}
export class ItemView { constructor(leaf) { Object.assign(this, leaf); this.contentEl = new globalThis.__showcaseObs.Element(); } }
export class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = new globalThis.__showcaseObs.Element(); } }
export class MarkdownRenderChild { constructor(el) { this.el = el; } }
export class Component { load() {} unload() {} }
export class MarkdownRenderer { static async render() {} }
export class FuzzySuggestModal extends Modal {}
export class EditorSuggest { constructor(app) { this.app = app; } }
export class App {}
export const editorInfoField = {};
export function setIcon() {}
`;

const cmStub = `
export class Decoration { static widget(s) { return s; } static line(s) { return s; } static mark(s) { return s; } static replace(s) { return s; } }
export class WidgetType {}
export class ViewPlugin { static fromClass(c) { return c; } }
export class EditorView { static domEventHandlers() { return {}; } static decorations = { from() { return {}; } }; }
export class RangeSetBuilder { add() {} finish() { return {}; } }
export class StateEffect { static define() { return { of(v) { return { is: () => true, value: v }; } }; } }
export class StateField { static define() { return {}; } }
export class EditorState {}
export const Prec = { highest(x) { return x; }, high(x) { return x; } };
export function foldedRanges() { return { iter() {} }; }
export const foldEffect = { of() { return {}; } };
export const unfoldEffect = { of() { return {}; } };
export function syntaxTree() { return { iterate() {} }; }
`;

globalThis.__showcaseObs = { Element };
globalThis.document = { activeElement: null, createElement: (t) => new Element(t), body: new Element("body") };
globalThis.window = { setTimeout, clearTimeout, innerWidth: 1000, innerHeight: 800 };

const M = await loadPluginBundle(`
  export { default as AgentDeckPlugin } from "./src/main.js";
  export { Delegator, findDraftLink } from "./src/delegation/delegation.js";
  export { registerRunnerClass } from "./src/delegation/runners.js";
  export { IMG_CDN_BASE, LEGACY_IMG_CDN_BASE, buildShowcaseMarkdown, SHOWCASE_RECORD_KEYS, SHOWCASE_VERSION, SHOWCASE_BOARD_KEY, SHOWCASE_MIRROR_SOURCE_KEY, showcasePath, applyShowcaseDefaults, buildStarterGuideMarkdown, starterPath, STARTER_RECORD_KEY, applyStarterDefaults } from "./src/plugin/welcome-demo.js";
  export { extractTaskBoardGroups, buildTaskBoardModel } from "./src/projects/workbench.js";
  export { parseMirrorRef } from "./src/core/outline.js";
  export { aiRecordGroups } from "./src/journal/ai-records.js";
  export { splitTask } from "./src/journal/index.js";
  export { parseThread } from "./src/notes/thread-replies.js";
  export { buildDelegationPayload, extractWikilinkRefs } from "./src/delegation/harness.js";
  export { pickMemories } from "./src/dream/dream.js";
  export { reconcileMemoryFile, parseMemoryFile, serializeMemoryFile } from "./src/memory/store.js";
  export { Dreaming } from "./src/dream/dream.js";
  export { MemoryBoardView } from "./src/ui/memory/memory-board.js";
  export { stageGlossaryCorrection } from "./src/memory/commands.js";
  export { parseProjectGlossary } from "./src/context-core/project-glossary.js";
  export { parseScheduledTask } from "./src/delegation/scheduled-delegation.js";
  export { DEFAULTS, deepMerge } from "./src/constants.js";
`, { obsidianStub, cmStub });

function makeVaultEnv(initialNotes = {}) {
  const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-showcase-vault-"));
  const files = new Map();
  const folders = new Set();
  for (const [p, text] of Object.entries(initialNotes)) {
    files.set(p, { path: p, extension: "md", text });
    const parts = p.split("/");
    parts.pop();
    let dir = "";
    for (const part of parts) {
      dir = dir ? `${dir}/${part}` : part;
      folders.add(dir);
    }
  }
  const vault = {
    getAbstractFileByPath(p) {
      if (files.has(p)) return files.get(p);
      if (folders.has(p)) {
        const children = [...files.values()].filter((f) => f.path.startsWith(`${p}/`) && !f.path.slice(p.length + 1).includes("/"));
        return { path: p, name: p.split("/").pop(), children };
      }
      return null;
    },
    createFolder: async (p) => { folders.add(p); },
    create: async (p, text) => {
      const parent = p.includes("/") ? p.slice(0, p.lastIndexOf("/")) : "";
      if (parent && !folders.has(parent)) throw new Error(`Parent folder does not exist: ${parent}`);
      const f = { path: p, extension: "md", text };
      files.set(p, f);
      return f;
    },
    modify: async (f, text) => { f.text = text; },
    read: async (f) => f.text,
    process: async (f, fn) => { f.text = fn(f.text); },
    getMarkdownFiles: () => [...files.values()],
  };
  return { vaultRoot, files, folders, vault, cleanup: () => fs.rmSync(vaultRoot, { recursive: true, force: true }) };
}

function makePlugin(env, { leaves = [], activeFile = null, notes = {} } = {}) {
  const p = new M.AgentDeckPlugin();
  p.settings = M.deepMerge(M.DEFAULTS, { delegate: { confirmFirst: false } });
  p.jobs = {};
  p._lineMaps = {};
  p.views = new Set();
  p.vaultPath = env.vaultRoot;
  p.saveSettings = async () => {};
  p.saveJobs = () => {};
  p.refreshUI = () => {};
  p.checkAttention = () => {};
  p.agentEnabled = (id) => p.settings.agents?.[id] !== false;
  p.defaultModel = (id) => p.settings.delegate?.[id]?.model || "";
  p.defaultTarget = () => p.settings.delegate?.target || "claude";
  p.usage = { meta: new Map(), liveSessions: () => [] };
  p.app = {
    vault: env.vault,
    metadataCache: {
      getFirstLinkpathDest: (name) => {
        const target = notes[String(name).trim()] || [...env.files.keys()].find((k) => k === name || k === `${name}.md` || k.endsWith(`/${name}.md`));
        return target ? { path: target, extension: "md" } : null;
      },
      resolvedLinks: {},
    },
    workspace: {
      getActiveFile: () => activeFile,
      getActiveViewOfType: () => leaves.find((l) => l.view?.file?.path === activeFile?.path)?.view || null,
      getLeavesOfType: () => [],
      getRightLeaf: () => ({ setViewState: async () => {}, view: new M.MemoryBoardView({}, p) }),
      revealLeaf: () => {},
      iterateAllLeaves: (fn) => { for (const leaf of leaves) fn(leaf); },
      openLinkText: async () => {},
    },
  };
  p.delegator = new M.Delegator(p);
  p.dreaming = new M.Dreaming(p);
  return p;
}

test("Showcase §4 bilingual Q&A parses cleanly and backticked example links are ignored", () => {
  for (const lang of ["zh", "en"]) {
    const md = M.buildShowcaseMarkdown(lang);
    const lines = md.split("\n");
    const idx = lines.findIndex((l) => l.startsWith("- TODO ") && (l.includes("双链上下文协议") || l.includes("Project Architecture")));
    assert.ok(idx >= 0, `${lang} Section 4 task exists`);
    const parsed = M.parseThread(lines, { start: idx, end: lines.length - 1 });
    assert.equal(parsed.questions.length, 1, `${lang} Section 4 Q&A parsed`);
    assert.ok(parsed.questions[0].answer.length > 0, `${lang} Section 4 Answer parsed without prefix`);
    assert.ok(!parsed.questions[0].answer.startsWith("Answer:"), "English Answer: prefix is stripped");
    assert.ok(!parsed.questions[0].answer.startsWith("答："), "Chinese 答： prefix is stripped");

    const refs = M.extractWikilinkRefs([lines[idx]]);
    assert.equal(refs.length, 0, `${lang} backticked demo wikilinks are not treated as real note refs`);
  }
});

test("Showcase §1-§3 integrity: valid NEEDOK keyword, 4 record groups, real assets, and locale UI accuracy", () => {
  const CDN_PREFIX = "https://matsuri.site/images/agent-deck-guide/";
  const ASSET_SOURCE_MAP = {
    "sidebar-project-task-board.webp": "assets/shadow/sidebar-project-task-board.webp",
    "project-task-board-overview.webp": "assets/shadow/project-task-board-overview.webp",
    "attention-ruler-guide.webp": "assets/shadow/attention-ruler-guide.webp",
    "attention-ruler-time-axis.webp": "assets/shadow/attention-ruler-time-axis.webp",
    "attention-ruler-search-projection.webp": "assets/shadow/attention-ruler-search-projection.webp",
    "project-board-features.webp": "assets/shadow/project-board-features.webp",
    "project-board-focus-review.webp": "assets/shadow/project-board-focus-review.webp",
    "project-board-rules-sync.webp": "assets/shadow/project-board-rules-sync.webp",
    "project-board-context-menu.webp": "assets/shadow/project-board-context-menu.webp",
    "project-board-lightweight-logs.webp": "assets/shadow/project-board-lightweight-logs.webp",
    "project-board-multi-source.webp": "assets/shadow/project-board-multi-source.webp",
    "task-handoff-relay.webp": "assets/shadow/task-handoff-relay.webp",
    "memory-graph-overview.webp": "assets/memory-graph-overview.png",
    "memory-graph-detail.webp": "assets/memory-graph-detail.png",
    "agents.webp": "assets/agents.png",
    "project-workbench.webp": "assets/project-workbench.png",
    "project-workbench.en.webp": "assets/project-workbench.en.png",
    "fractal-board-views.webp": "assets/shadow/fractal-board-views.png",
    "fractal-board-and-sidebar.en.webp": "assets/shadow/fractal-board-and-sidebar.en.png",
    "ai-record-views.webp": "assets/shadow/ai-record-views.webp",
    "ai-record-views.en.webp": "assets/shadow/ai-record-views.en.webp",
    "memory-base.webp": "assets/shadow/memory-base.png",
  };
  for (const lang of ["zh", "zh-TW", "en"]) {
    const md = M.buildShowcaseMarkdown(lang);
    const lines = md.split("\n");
    const needLine = lines.find((l) => l.includes("NEEDOK"));
    assert.ok(needLine, `${lang} NEEDOK line exists`);
    const parsedNeed = M.splitTask(needLine);
    assert.equal(parsedNeed?.kw, "NEEDOK", `${lang} NEEDOK card parses as NEEDOK status keyword (not literal NEEDOK?)`);

    const groups = M.aiRecordGroups(md);
    for (const key of Object.values(M.SHOWCASE_RECORD_KEYS)) {
      const grp = groups.find((g) => g.key === key);
      assert.ok(grp, `${lang} AI record group ${key} parses cleanly`);
      assert.ok((grp.records || []).length >= 3, `${lang} AI record group ${key} has records`);
    }

    assert.equal(md.includes("raw.githubusercontent.com"), false, `${lang} showcase must not use raw.githubusercontent.com`);
    assert.equal(md.includes("cdn.jsdelivr.net"), false, `${lang} showcase must not use cdn.jsdelivr.net`);
    const imgMatches = [...md.matchAll(/!\[[^\]]*\]\((https:\/\/[^)]+)\)/g)];
    assert.ok(imgMatches.length >= 6, `${lang} showcase contains expected visual assets`);
    for (const m of imgMatches) {
      assert.ok(m[1].startsWith(CDN_PREFIX) && m[1].endsWith(".webp"), `${lang} image URL uses matsuri.site WebP host: ${m[1]}`);
      const name = m[1].slice(CDN_PREFIX.length).split("?")[0];
      const rel = ASSET_SOURCE_MAP[name];
      assert.ok(rel && fs.existsSync(path.join(root, rel)), `${lang} image source asset exists in repo: ${name} -> ${rel}`);
    }

    assert.ok(!md.includes("🔗"), `${lang} showcase must not bind fake 🔗 session links`);
  }
  assert.ok(!/[\u4e00-\u9fff]/.test(M.buildShowcaseMarkdown("en")), "en showcase must not contain CJK text");
  assert.ok(M.buildShowcaseMarkdown("zh").includes("色块") && M.buildShowcaseMarkdown("zh").includes("注意力刻度尺"), "zh showcase names the colored bar strip 注意力刻度尺");
  assert.ok(M.buildShowcaseMarkdown("zh-TW").includes("色塊") && M.buildShowcaseMarkdown("zh-TW").includes("注意力刻度尺"), "zh-TW showcase names the colored bar strip 注意力刻度尺");
  assert.ok(M.buildShowcaseMarkdown("en").includes("Attention Ruler"), "en showcase names the Attention Ruler");
  for (const [lang, needles] of [
    ["zh", ["等距时间轴模式", "未标日期", "双模式实时搜索投影"]],
    ["zh-TW", ["等距時間軸模式", "未標日期", "雙模式即時搜尋投影"]],
    ["en", ["Time-Axis mode", "Undated", "Dual-mode live search projection"]],
  ]) {
    const md = M.buildShowcaseMarkdown(lang);
    for (const needle of needles) assert.ok(md.includes(needle), `${lang} showcase includes ${needle}`);
    assert.ok(md.includes(`${CDN_PREFIX}attention-ruler-time-axis.webp`), `${lang} showcase embeds time-axis screenshot`);
    assert.ok(md.includes(`${CDN_PREFIX}attention-ruler-search-projection.webp`), `${lang} showcase embeds search-projection screenshot`);
  }

  assert.equal(M.showcasePath("zh"), `Agent Deck/功能示例-${M.SHOWCASE_VERSION}.md`);
  assert.equal(M.showcasePath("en"), `Agent Deck/Welcome-${M.SHOWCASE_VERSION}.md`);
  for (const lang of ["zh", "en"]) {
    const md = M.buildShowcaseMarkdown(lang);
    const boardGroups = M.extractTaskBoardGroups(md);
    const rootBoard = boardGroups.find((g) => g.key === M.SHOWCASE_BOARD_KEY);
    assert.ok(rootBoard, `${lang} root fractal board parsed`);
    const model = M.buildTaskBoardModel(rootBoard, null, { groupBy: "children" });
    assert.ok(model.columns.length >= 2, `${lang} board renders child group columns`);
    const mirrorCards = model.columns.flatMap((c) => c.cards).filter((c) => c.isMirror && c.mirror);
    assert.equal(mirrorCards.length, 1, `${lang} board includes one mirror card`);
    assert.equal(mirrorCards[0].mirror.blockId, M.SHOWCASE_MIRROR_SOURCE_KEY);
    assert.ok(md.includes(`^${M.SHOWCASE_MIRROR_SOURCE_KEY}`), `${lang} showcase defines mirror source block`);
    assert.ok(M.parseMirrorRef(`- ${mirrorCards[0].mirror.raw}`), "mirror line matches parseMirrorRef");
  }
  const showcaseSettings = {};
  assert.equal(M.applyShowcaseDefaults(showcaseSettings), true);
  assert.deepEqual(showcaseSettings.taskBoardViews[M.SHOWCASE_BOARD_KEY], { mode: "board", groupBy: "children", zoomStack: [] });
  assert.equal(showcaseSettings.aiRecordViews[M.SHOWCASE_RECORD_KEYS.outline], "outline");
  assert.equal(showcaseSettings.aiRecordViews[M.SHOWCASE_RECORD_KEYS.table], "table");
  assert.equal(showcaseSettings.aiRecordViews[M.SHOWCASE_RECORD_KEYS.cards], "cards");
  assert.equal(showcaseSettings.aiRecordViews[M.SHOWCASE_RECORD_KEYS.timeline], "timeline");
  assert.equal(showcaseSettings.aiRecordExpanded[M.SHOWCASE_RECORD_KEYS.outline], true);
  assert.equal(M.applyShowcaseDefaults(showcaseSettings), false);
  showcaseSettings.taskBoardViews[M.SHOWCASE_BOARD_KEY] = "outline";
  assert.equal(M.applyShowcaseDefaults(showcaseSettings, { force: false }), false);
  assert.equal(showcaseSettings.taskBoardViews[M.SHOWCASE_BOARD_KEY], "outline");
  assert.equal(M.applyShowcaseDefaults(showcaseSettings, { force: true }), true);
  assert.deepEqual(showcaseSettings.taskBoardViews[M.SHOWCASE_BOARD_KEY], { mode: "board", groupBy: "children", zoomStack: [] });

  for (const lang of ["zh", "zh-TW", "en"]) {
    const md = M.buildShowcaseMarkdown(lang);
    assert.ok(md.includes("[#A]") && md.includes("[#B]") && md.includes("[#C]"), `${lang} showcase includes priority examples`);
    assert.ok(md.includes("- todo ") && md.includes("- [ ] ") && md.includes("1. ") && md.includes("- todo4AI "), `${lang} showcase includes live lowercase/checkbox/numbered/todo4AI practice items`);
    const lines = md.split("\n");
    const scheduled = lines.map((l) => M.parseScheduledTask(l)).filter(Boolean);
    assert.equal(scheduled.length, 3, `${lang} showcase includes 3 live scheduled task examples`);
    assert.deepEqual(
      scheduled.map((s) => `${s.hour}:${String(s.minute).padStart(2, "0")}@${s.agent}`),
      ["9:00@codex", "9:30@claude", "14:00@codex"],
      `${lang} scheduled task examples parse cleanly`,
    );
    const sec2 = md.indexOf("## 2.");
    const sec6 = md.indexOf("## 6.");
    const sec7 = md.indexOf("## 7.");
    assert.ok(sec2 > 0 && sec6 > sec2 && sec7 > sec6, `${lang} Workbench sits at Section 6 before Section 7 Community`);
    assert.ok(!md.slice(0, sec6).includes("![Project Workbench") && !md.slice(0, sec6).includes("![项目工作台") && !md.slice(0, sec6).includes("![專案工作台"), `${lang} Workbench image no longer before Section 6`);

    const whatsNewSlice = md.slice(md.indexOf("## 1."), sec2);
    assert.match(whatsNewSlice, /Obsidian Tasks/, `${lang} What's New documents Obsidian Tasks compatibility`);
    assert.ok(whatsNewSlice.includes("type: project"), `${lang} What's New documents type: project top-level project discovery`);
    assert.ok(whatsNewSlice.includes("AGENTS.local.md"), `${lang} What's New documents project note symlink injection`);
    assert.ok(whatsNewSlice.includes("project-folder:"), `${lang} What's New documents Vault/journal frontmatter project tracking`);
    const groupByProjectLabel = lang === "en" ? "Group by project" : lang === "zh-TW" ? "按專案分組" : "按项目分组";
    assert.ok(whatsNewSlice.includes(groupByProjectLabel), `${lang} What's New documents ${groupByProjectLabel}`);
    const boardHeading = lang === "en" ? "Project Task Board" : lang === "zh-TW" ? "專案任務看板" : "项目任务看板";
    assert.ok(whatsNewSlice.includes(boardHeading), `${lang} What's New documents ${boardHeading}`);
    const boardImages = [
      "project-task-board-overview.webp",
      "attention-ruler-guide.webp",
      "attention-ruler-time-axis.webp",
      "attention-ruler-search-projection.webp",
      "project-board-focus-review.webp",
      "project-board-rules-sync.webp",
      "project-board-context-menu.webp",
      "project-board-lightweight-logs.webp",
      "project-board-multi-source.webp",
      "sidebar-project-task-board.webp",
    ];
    for (const img of boardImages) {
      assert.ok(whatsNewSlice.includes(`${CDN_PREFIX}${img}`), `${lang} includes ${img}`);
    }
    const boardSectionStart = lines.findIndex((l) => l.startsWith("### ") && l.includes(boardHeading));
    assert.ok(boardSectionStart >= 0, `${lang} board subsection heading exists`);
    const nextHeadingIdx = lines.findIndex((l, i) => i > boardSectionStart && /^#{2,3}\s+/.test(l));
    const boardLines = lines.slice(boardSectionStart + 1, nextHeadingIdx >= 0 ? nextHeadingIdx : lines.length);
    const bulletIndices = boardLines.map((l, i) => (l.startsWith("- ") ? i : -1)).filter((i) => i >= 0);
    assert.equal(bulletIndices.length, boardImages.length, `${lang} board subsection has 1 sub-block per screenshot`);
    bulletIndices.forEach((bi, idx) => {
      const childLine = boardLines[bi + 1] || "";
      assert.match(
        childLine,
        new RegExp(`^  - !\\[[^\\]]+\\|\\d{3}\\]\\(${CDN_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}${boardImages[idx].replace(".", "\\.")}\\)$`),
        `${lang} board sub-block #${idx + 1} is immediately followed by sized ${boardImages[idx]}`,
      );
    });
    assert.ok(whatsNewSlice.includes("📅") && whatsNewSlice.includes("🔁"), `${lang} What's New includes Tasks date/recurrence example`);
    assert.ok(!/定时任务也支持简写|定時任務也支援簡寫|in scheduled lines/.test(md), `${lang} showcase keeps user's phrasing deletion`);
    assert.deepEqual(M.extractWikilinkRefs(lines), [], `${lang} showcase must not leak phantom unresolved wikilinks`);

    const communitySlice = md.slice(sec7);
    assert.ok(communitySlice.includes("https://discord.gg/hVPpAnChv7"), `${lang} Community includes Discord invite`);
    assert.ok(communitySlice.includes("https://v.douyin.com/group/730667959339"), `${lang} Community includes Douyin group link`);
    if (lang === "en") {
      assert.ok(communitySlice.includes("obsidian-agent-deck#community"), "en Community links Xiaohongshu guide without CJK");
    } else {
      assert.ok(communitySlice.includes("CZ3798"), `${lang} Community includes Xiaohongshu group invite code`);
    }
  }
});

test("Showcase top TOC callouts split expanded What's New, collapsed Sandbox (2-6), and expanded Community across all three locales", () => {
  const headers = {
    zh: {
      whatsNew: "> [!summary]+ 目录 · 本期新功能",
      sandbox: "> [!summary]- 目录 · 互动练习区（2–6）",
      community: "> [!summary]+ 目录 · 用户群",
    },
    "zh-TW": {
      whatsNew: "> [!summary]+ 目錄 · 本期新功能",
      sandbox: "> [!summary]- 目錄 · 互動練習區（2–6）",
      community: "> [!summary]+ 目錄 · 用戶群",
    },
    en: {
      whatsNew: "> [!summary]+ Table of Contents · What's New",
      sandbox: "> [!summary]- Table of Contents · Interactive Sandbox (2–6)",
      community: "> [!summary]+ Table of Contents · Community",
    },
  };
  for (const lang of ["zh", "zh-TW", "en"]) {
    const md = M.buildShowcaseMarkdown(lang);
    const lines = md.split("\n");
    const infoIdx = lines.findIndex((l) => l.startsWith("> [!info]"));
    const toc1Idx = lines.indexOf(headers[lang].whatsNew);
    const toc2Idx = lines.indexOf(headers[lang].sandbox);
    const toc3Idx = lines.indexOf(headers[lang].community);
    const h2Idx = lines.findIndex((l) => l.startsWith("## 1."));
    assert.ok(
      infoIdx >= 0 && toc1Idx > infoIdx && toc2Idx > toc1Idx && toc3Idx > toc2Idx && h2Idx > toc3Idx,
      `${lang} 3 TOC callouts ordered after [!info] and before ## 1.`,
    );

    const toc1Lines = lines.slice(toc1Idx + 1, toc2Idx).filter((l) => l.startsWith("> "));
    const toc2Lines = lines.slice(toc2Idx + 1, toc3Idx).filter((l) => l.startsWith("> "));
    const toc3Lines = lines.slice(toc3Idx + 1, h2Idx).filter((l) => l.startsWith("> "));
    assert.equal(toc1Lines.length, 11, `${lang} What's New TOC has ## 1. + 10 subsections`);
    assert.equal(toc2Lines.length, 5, `${lang} Sandbox TOC covers ## 2. through ## 6.`);
    assert.equal(toc3Lines.length, 1, `${lang} Community TOC covers ## 7.`);

    const allTocLines = [...toc1Lines, ...toc2Lines, ...toc3Lines];
    const headings = [];
    let inFence = false;
    for (const line of lines) {
      if (/^\s*(?:```|~~~)/.test(line)) { inFence = !inFence; continue; }
      if (inFence) continue;
      const m = line.match(/^(#{2,3})\s+(.+?)\s*$/);
      if (m) headings.push({ level: m[1].length, text: m[2] });
    }
    assert.equal(allTocLines.length, headings.length, `${lang} combined TOC entries match all ##/### headings`);
    headings.forEach(({ level, text }, i) => {
      const target = text.replace(/[#|^[\]]+/g, " ").replace(/\s+/g, " ").trim();
      const display = text.replace(/\|/g, "\\|");
      assert.equal(allTocLines[i], `> ${level === 2 ? "" : "  "}- [[#${target}|${display}]]`, `${lang} TOC entry ${i} matches heading`);
    });
    assert.deepEqual(M.extractWikilinkRefs(allTocLines), [], `${lang} in-note #Heading TOC links are not treated as external note refs`);
  }
});

test("Showcase §4 draft flow: Delegator.delegate actually sends user-edited draft and preserves skill/note enrichments", async () => {
  const env = makeVaultEnv({
    "inbox.md": "- TODO @claude 结合 [[资料A]] 推进任务 ^ad-d1\n",
    "资料/资料A.md": "# 资料A\n参考内容 A\n",

  });
  const skillPath = path.join(env.vaultRoot, "SKILL.md");
  fs.writeFileSync(skillPath, "# Skill");
  env.files.set("技能/my-skill.md", { path: "技能/my-skill.md", extension: "md", text: `---\ntype: 技能\npath: "${skillPath}"\n---\n# my-skill\n执行步骤摘要。\n` });
  let capturedPrompt = "";
  class FakeClaudeRunner {
    constructor(d, j) { this.d = d; this.j = j; }
    async start(opts) { capturedPrompt = opts.prompt; }
    cancel() {}
  }
  M.registerRunnerClass("claude", FakeClaudeRunner);
  try {
    const editorView = {
      file: { path: "inbox.md" },
      getMode: () => "source",
      editor: {
        getValue: () => env.files.get("inbox.md").text,
        getCursor: () => ({ line: 0 }),
        transaction({ changes }) {
          const lines = env.files.get("inbox.md").text.split("\n");
          const c = changes[0];
          lines.splice(c.from.line, c.to.line - c.from.line + 1, ...c.text.split("\n"));
          env.files.get("inbox.md").text = lines.join("\n");
        },
      },
    };
    const p = makePlugin(env, { leaves: [{ view: editorView }], activeFile: { path: "inbox.md" } });
    await p.makeDispatchDraft();
    const draftPath = M.findDraftLink(env.files.get("inbox.md").text.split("\n"), { start: 0, end: 2 }) + ".md";
    assert.ok(env.files.has(draftPath), "draft file created");
    // User edits the draft and adds a real [[技能/my-skill]] + keeps a backticked `[[技能/fake-skill]]`
    env.files.get(draftPath).text = env.files.get(draftPath).text.replace(
      "结合 [[资料A]] 推进任务",
      "USER_EDITED_DRAFT_TEXT 使用 [[技能/my-skill]]，不要管 `[[技能/fake-skill]]`",
    );
    let copied = "";
    p.delegator.copyText = (text) => { copied = text; };
    p.delegator.openAgentApp = async () => {};
    await p.delegator.delegate({ file: { path: "inbox.md" }, line: 0, agent: "qoder", destination: "desktop" });
    assert.match(copied, /USER_EDITED_DRAFT_TEXT/);
    assert.match(copied, /执行步骤摘要/);
    assert.ok(!copied.includes(skillPath));
    assert.match(env.files.get(draftPath).text, /^status: draft$/m);
    await p.delegator.delegate({ file: { path: "inbox.md" }, line: 0, destination: "background" });
    assert.ok(capturedPrompt.includes("USER_EDITED_DRAFT_TEXT"), "runner receives the user-edited draft body, NOT overwritten by bundle");
    assert.ok(capturedPrompt.startsWith("本次任务按这份已确认的草稿执行："), "draft approval header stays at line 0");
    assert.ok(capturedPrompt.includes(skillPath), "skill added in draft resolves to real SKILL.md path");
    assert.ok(!capturedPrompt.includes("fake-skill/SKILL.md"), "backticked skill link is ignored");
    assert.match(env.files.get(draftPath).text, /^status: dispatched$/m);
    assert.ok(env.files.get(draftPath).text.includes(capturedPrompt.slice(capturedPrompt.indexOf("<!-- agent-deck:skills:start -->"))));
    assert.ok(env.files.get("inbox.md").text.includes("已派发载荷"));
  } finally {
    env.cleanup();
  }
});

test("Workbench glossary correction stages one proposal and changes the glossary only after approval", async () => {
  const glossaryPath = "Projects/Alpha/术语表.md";
  const original = "# 术语表\n\n## 线上镜像\n- 别名：镜像\n- 定义：旧定义\n";
  const env = makeVaultEnv({ [glossaryPath]: original });
  try {
    const p = makePlugin(env);
    p.settings.dream = { ...p.settings.dream, store: "files" };
    p.dreaming.projectGlossary = () => ({
      project: "Alpha", path: glossaryPath, entries: M.parseProjectGlossary(env.files.get(glossaryPath).text),
    });
    const stage = () => M.stageGlossaryCorrection(p, p.dreaming.projectGlossary(), "镜像", "新的可验证定义");
    const [staged, duplicate] = await Promise.all([stage(), stage()]);
    assert.ok(staged);
    assert.equal(duplicate, staged);
    assert.equal(env.files.get(glossaryPath).text, original);
    const proposed = (await p.dreaming.loadEntries()).find((entry) => entry.path === staged);
    assert.equal(proposed.status, "proposed");
    assert.equal(proposed.glossaryTerm, "线上镜像");
    assert.match(proposed.sources[0], /术语表-更正#\^mem-/);
    assert.equal(await p.dreaming.setEntryState(staged, "有效", { expected: proposed }), true);
    assert.equal(p.dreaming.projectGlossary().entries[0].definition, "新的可验证定义");
    assert.equal((await p.dreaming.loadEntries()).find((entry) => entry.path === staged).status, "active");
  } finally {
    env.cleanup();
  }
});

test("Privacy gate: private:true notes and excludedDirs never leak excerpts or paths", async () => {
  const env = makeVaultEnv({
    "公开/公开资料.md": "# 公开资料\n公开内容可以注入\n",
    "隐私/绝密.md": "---\nprivate: true\n---\n绝密内容不能泄露\n",
    "私密日记/2026_11_19.md": "# 今日日记\n私密日记目录内容不能泄露\n",
  });
  try {
    const p = makePlugin(env);
    p.settings.delegate.excludedDirs = ["私密日记"];
    const text = "- TODO 参考 [[公开资料]]、[[绝密]] 和 [[2026_11_19]]";
    const resolved = await p.delegator.resolveBlockContext({ file: { path: "task.md" }, lines: [text], line: 0 }, "err");
    await p.delegator.enrichPrompt(resolved);
    assert.ok(resolved.prompt.includes("公开内容可以注入"));
    assert.ok(resolved.prompt.includes("公开/公开资料.md"));
    assert.ok(!resolved.prompt.includes("绝密内容不能泄露"));
    assert.ok(!resolved.prompt.includes("隐私/绝密.md"), "private:true note path must not leak");
    assert.ok(!resolved.prompt.includes("私密日记目录内容不能泄露"));
    assert.ok(!resolved.prompt.includes("私密日记/2026_11_19.md"), "excludedDir note path must not leak");
    assert.equal(resolved.bundle.stats.omittedPrivate, 2);
    assert.match(resolved.prompt, /已按隐私设置跳过 2 篇受限笔记/);
  } finally {
    env.cleanup();
  }
});

test("memory-query-core: single technical keyword recalls cleanly, private memories are skipped, and extra YAML colons survive reconcile", () => {
  const entries = [
    { id: "m1", kind: "lesson", type: "项目经验", state: "有效", text: "esbuild 不支持未配置 loader 的 swift 文件" },
    { id: "m2", kind: "fact", type: "事实", state: "有效", private: true, text: "esbuild 私人密钥配置" },
    { id: "m3", kind: "lesson", type: "项目经验", state: "有效", text: "在 RAG 系统里通过设置阈值来拒答" },
  ];
  const picked = M.pickMemories(entries, "查一下 esbuild 打包报错");
  assert.deepEqual(picked.map((e) => e.id), ["m1"], "distinctive technical token recalls while private:true is blocked");
  assert.deepEqual(M.pickMemories(entries, "帮我调整一下设置页的样式"), [], "generic CJK bigram alone still yields zero noise");

  const withColon = "---\nid: m-1\ntitle: \"测试\"\nkind: fact\ntype: 事实\nstate: 有效\ndate: 2026-11-19\nnote: \"a: b\"\n---\n\n测试\n";
  const reconciled = M.reconcileMemoryFile(withColon, { today: "2026-11-19" });
  assert.ok(reconciled.includes('note: "a: b"'), "extra scalar containing ': ' is safely re-quoted");
});

test("Main fixes: writeVaultFile creates missing folders, writeWorkbenchTasks has no ReferenceError, openMemoryBoard opens pre-migration, and applyReply syncs replyInbox", async () => {
  const env = makeVaultEnv({
    "todo.md": "- TODO 拆分登录模块 ^ad-parent\n- TODO 原问题 ^ad-qtask\n  - ❓ 第1轮：用 A 还是 B？ ^ad-q1\n",
  });
  try {
    const p = makePlugin(env);
    // 1. writeVaultFile works when Agent Deck/任务 does not exist yet
    await p.writeVaultFile("Agent Deck/任务/2026-11-19-plan.md", "# 计划\n");
    assert.ok(env.files.has("Agent Deck/任务/2026-11-19-plan.md"));

    // 2. refreshWorkbenchNote works on a fresh vault without Agent Deck folder
    await p.refreshWorkbenchNote();
    assert.ok(env.files.has("Agent Deck/工作台.md"));

    // 3. writeWorkbenchTasks on existing line does not throw ReferenceError: grp is not defined
    const res = await p.writeWorkbenchTasks({
      path: "todo.md",
      line: 0,
      parentTitle: "拆分登录模块",
      subtasks: [
        { title: "实现接口", agent: "codex", destination: "background" },
        { title: "写单测", agent: "claude", destination: "background" },
      ],
      enableBoard: true,
    });
    assert.equal(res.subtaskLines.length, 2);
    assert.ok(env.files.get("todo.md").text.includes("实现接口"));

    // 4. openMemoryBoard opens before storeMode migration and shows initialize button
    const boardView = new M.MemoryBoardView({}, p);
    await boardView.onOpen();
    assert.ok(boardView.contentEl.all().some((el) => el.text === "初始化 / 迁移记忆库"));
    assert.ok(boardView.contentEl.all().some((el) => el.text === "+ 新建"));
    assert.ok(boardView.contentEl.all().some((el) => el.text === "导入…"));

    // 5. applyReply removes answered question from replyInbox
    const qLine = env.files.get("todo.md").text.split("\n").findIndex((l) => l.includes("^ad-qtask"));
    p.settings.replyInbox = [{ path: "todo.md", blockId: "ad-qtask", questionId: "ad-q1", question: "用 A 还是 B？" }];
    await p.applyReply("todo.md", qLine, { questionText: "用 A 还是 B？", answer: "用 A" });
    assert.equal(p.settings.replyInbox.length, 0);
    assert.ok(env.files.get("todo.md").text.includes("✍️ 答：用 A"));
  } finally {
    env.cleanup();
  }
});

test("跨小版本升级保留用户编辑的示例，待续迁时不重建旧目录", async t => {
  const env = makeVaultEnv();
  t.after(env.cleanup);
  const plugin = makePlugin(env);
  plugin.manifest = { version: "1.27.0" };
  plugin.settings.dataDir = "资料/助手";
  const path = await plugin.openWelcomeShowcase();
  assert(path.startsWith("资料/助手/"));
  const file = env.files.get(path);
  assert(file.text.length > 100);
  const original = file.text;
  const legacy = original.replaceAll(M.IMG_CDN_BASE, M.LEGACY_IMG_CDN_BASE);
  assert(legacy !== original);
  await env.vault.modify(file, legacy);
  await plugin.openWelcomeShowcase();
  assert(file.text === original);
  const edited = legacy + "\n手写练习\n";
  await env.vault.modify(file, edited);
  plugin.settings.welcomeShowcaseVersion = "1.26.9";
  assert.equal(await plugin.maybeOpenWelcomeShowcase(), false, "upgrade does not hijack tab with showcase");
  assert.equal(plugin.settings.welcomeShowcaseVersion, "1.27.0");
  assert(file.text === edited, "自动升级检测不能覆盖修改");
  assert.equal(await plugin.maybeOpenWelcomeShowcase(), false);
  plugin.settings.welcomeShowcaseVersion = "1.26.9";
  plugin.settings.dataMigration = { from: "资料/助手", to: "资料/新", files: [path] };
  env.files.delete(path);
  assert.equal(await plugin.maybeOpenWelcomeShowcase(), false);
  assert(!env.files.has(path));
});

test("Fresh install opens compact Starter Guide while upgrade opens What's New showcase", async (t) => {
  const env = makeVaultEnv();
  t.after(env.cleanup);
  for (const lang of ["zh", "zh-TW", "en"]) {
    const md = M.buildStarterGuideMarkdown(lang, { dataDir: "Notes/AI" });
    assert.ok(md.includes("Notes/AI/"), `${lang} starter guide respects custom dataDir`);
    assert.ok(!md.includes("🔗"), `${lang} starter guide contains no fake session links`);
    assert.deepEqual(M.extractWikilinkRefs(md.split("\n")), [], `${lang} starter guide has no unresolved wikilinks`);
    if (lang === "en") {
      const proseOnly = md.replace(/`[^`]*`/g, "");
      assert.ok(!/[\u4e00-\u9fff]/.test(proseOnly), "en starter guide prose has no CJK text");
    }
    const groups = M.aiRecordGroups(md);
    assert.ok(groups.some((g) => g.key === M.STARTER_RECORD_KEY), `${lang} starter guide practice record parses cleanly`);
  }
  const plugin = makePlugin(env);
  plugin.manifest = { version: "1.27.6" };
  plugin.settings.welcomeShowcaseVersion = "";
  const starterFile = M.starterPath("zh", plugin.settings);
  assert.equal(await plugin.maybeOpenWelcomeShowcase(), true);
  assert.equal(env.files.has(starterFile), false, "fresh install does not hijack tab by auto-creating starter guide");
  assert.equal(plugin.settings.ui?.deferJournalSetupPrompt, true, "fresh install defers journal setup prompt");
  assert.equal(plugin.settings.ui?.onboarding?.version, 1, "fresh install activates adaptive sidebar onboarding state");
  assert.equal(plugin.settings.welcomeShowcaseVersion, "1.27.6");
  // Explicit command still creates and opens Starter Guide
  assert.equal(await plugin.openStarterGuide({ force: true }), starterFile);
  assert.ok(env.files.has(starterFile), "explicit openStarterGuide still creates starter guide");
  assert.equal(plugin.settings.aiRecordViews[M.STARTER_RECORD_KEY], "table");
  // Existing user upgrading from an older version bumps seen version silently without hijacking tab
  plugin.settings.welcomeShowcaseVersion = "1.26.0";
  const showcaseFile = M.showcasePath("zh", plugin.settings);
  assert.equal(await plugin.maybeOpenWelcomeShowcase(), false, "upgrade stays silent");
  assert.equal(plugin.settings.welcomeShowcaseVersion, "1.27.6");
  assert.equal(env.files.has(showcaseFile), false, "upgrade does not create showcase file automatically");
  // Explicit command still opens What's New showcase
  assert.equal(await plugin.openWelcomeShowcase(), showcaseFile);
  assert.ok(env.files.has(showcaseFile), "explicit openWelcomeShowcase still opens What's New showcase");
});
