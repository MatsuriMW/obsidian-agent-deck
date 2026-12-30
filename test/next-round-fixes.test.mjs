import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { writeMockNodeBin, rmDirSafe } from "./helpers/mock-cli.mjs";
import { normalizeProjectFolder } from "../src/projects/folders.js";
import { AGENT_ORDER, dayKey } from "../src/constants.js";
import * as J from "../src/journal/index.js";

class Element {
  constructor(tag = "div", options = {}) {
    this.tag = tag;
    this.options = options;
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
  removeAttribute(k) { delete this.attrs[k]; }
  createEl(tag, options = {}) { const el = new Element(tag, options); return this.appendChild(el); }
  createDiv(options = {}) { return this.createEl("div", options); }
  createSpan(options = {}) { return this.createEl("span", options); }
  appendChild(el) { el.parentElement = this; this.children.push(el); return el; }
  empty() { this.children = []; }
  focus() { this.focused = true; }
  contains(other) { return this.all().includes(other); }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  querySelector(sel) {
    if (sel.startsWith(".")) return this.all().find((el) => el.classes.has(sel.slice(1))) || null;
    if (sel === ":scope > .ad-row__right") return this.children.find((c) => c.classes.has("ad-row__right")) || null;
    if (sel === ":scope > .ad-row__left") return this.children.find((c) => c.classes.has("ad-row__left")) || null;
    return null;
  }
  all() { return [this, ...this.children.flatMap((c) => c.all())]; }
}

const openedModals = [];
const shownMenus = [];
const notices = [];

const obsidianStub = `
export class Plugin {
  constructor() { this.cleanups = []; }
  register(fn) { this.cleanups.push(fn); }
  registerEvent(ev) { return ev; }
  registerView() {}
  addRibbonIcon() {}
  addSettingTab() {}
  registerEditorExtension() {}
  registerMarkdownPostProcessor() {}
  addCommand(cmd) { (this._commands ||= []).push(cmd); }
  registerObsidianProtocolHandler() {}
  registerInterval(id) { this.register(() => clearInterval(id)); }
}
export class Notice {
  constructor(msg, ms) { this.msg = msg; this.ms = ms; globalThis.__testObsidian.notices.push(String(msg)); }
  hide() {}
}
export class Modal {
  constructor(app) { this.app = app; this.contentEl = new globalThis.__testObsidian.Element(); this.modalEl = new globalThis.__testObsidian.Element(); this.scope = { register() {} }; }
  open() { globalThis.__testObsidian.openedModals.push(this); return this.onOpen?.(); }
  close() { this.closed = true; return this.onClose?.(); }
  onOpen() {}
  onClose() {}
}
export class Menu {
  constructor() { this.items = []; this.sections = ["action"]; }
  addItem(fn) {
    const mi = {
      title: "", disabled: false, icon: "", section: "", submenu: null, handler: null,
      setTitle(t) { this.title = t; return this; },
      setIcon(i) { this.icon = i; return this; },
      setDisabled(d) { this.disabled = !!d; return this; },
      setChecked() { return this; },
      setSection(s) { this.section = s; return this; },
      setSubmenu() { this.submenu = new Menu(); return this.submenu; },
      onClick(fn2) { this.handler = fn2; return this; },
    };
    fn(mi);
    this.items.push(mi);
    return this;
  }
  addSeparator() { this.items.push({ separator: true }); return this; }
  showAtMouseEvent() { globalThis.__testObsidian.shownMenus.push(this); }
  showAtPosition() { globalThis.__testObsidian.shownMenus.push(this); }
}
export class MarkdownView {}
export class ItemView { constructor(leaf) { Object.assign(this, leaf); this.contentEl = new globalThis.__testObsidian.Element(); } }
export class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = new globalThis.__testObsidian.Element(); } }
export class MarkdownRenderChild { constructor(el) { this.el = el; } }
export class Component { unload() {} }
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

globalThis.__testObsidian = { Element, openedModals, shownMenus, notices };
globalThis.document = { activeElement: null, createElement: (t) => new Element(t), createElementNS: (_ns, t) => new Element(t), body: new Element("body") };
globalThis.window = { setTimeout, clearTimeout, innerWidth: 1000, innerHeight: 800 };

const M = await loadPluginBundle(`
  export { default as AgentDeckPlugin } from "./src/main.js";
  export { AgentDeckSettingsTab } from "./src/ui/settings/settings.js";
  export { DelegateOptionsModal, ConfirmSendModal, FollowUpModal, renderProjectFolderPicker } from "./src/ui/modals/dialog.js";
  export { MemoryReviewModal } from "./src/ui/memory/memory-review.js";
  export { ConversationModal, AcpPermissionModal } from "./src/ui/conversation/conversation-modal.js";
  export { ReplyInboxView } from "./src/ui/reply-inbox/reply-inbox-view.js";
  export { ReplyModal } from "./src/ui/reply-inbox/reply-modal.js";
  export { canContinueSession } from "./src/agent-registry.js";
  export { Delegator, findDraftLink } from "./src/delegation/delegation.js";
  export { applyStatusChoice } from "./src/ui/keyword/task-status.js";
  export { DEFAULTS, deepMerge } from "./src/constants.js";
  export { buildDecorations } from "./src/ui/editor/editor.js";
  export { registerPluginMenus } from "./src/plugin/commands.js";
  export { recordRowMenu } from "./src/notes/delegation.js";
  export { readSpiralDayCutoff, readSpiralSchedule, resolveEffectiveDayCutoff, withEffectiveDayCutoff } from "./src/journal/spiral-compat.js";
  export { UsageStore } from "./src/tracking/usage-store.js";
  export { handleDayCutoffChanged, spiralUsageSnapshot } from "./src/host/scan-coordinator.js";
  export { renderDayTimeline, renderSparkline, renderUsageBars } from "./src/ui/sidebar/view-charts.js";
  export { buildClientSnapshot } from "./src/plugin/client-bridge.js";
  export { buildRecentQuestions } from "./src/notes/recent-questions.js";
  export { buildMenuBarState } from "./src/menubar/state.js";
  export { DashboardView } from "./src/ui/review/review-view.js";
  export { timelineSpanMeta } from "./src/journal/ai-records.js";
`, { obsidianStub, cmStub });

function makeVaultEnv(initialNotes = {}) {
  const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-vault-"));
  const files = new Map();
  for (const [p, text] of Object.entries(initialNotes)) files.set(p, { path: p, extension: "md", text });
  const vault = {
    getAbstractFileByPath: (p) => files.get(p) || null,
    createFolder: async () => {},
    create: async (p, text) => { const f = { path: p, extension: "md", text }; files.set(p, f); return f; },
    modify: async (f, text) => { f.text = text; },
    read: async (f) => f.text,
    process: async (f, fn) => { f.text = fn(f.text); },
    getMarkdownFiles: () => [...files.values()],
  };
  return { vaultRoot, files, vault, cleanup: () => fs.rmSync(vaultRoot, { recursive: true, force: true }) };
}

function makePlugin(env, { leaves = [], activeFile = null } = {}) {
  const p = new M.AgentDeckPlugin();
  p.settings = M.deepMerge(M.DEFAULTS, {});
  p.jobs = {};
  p._lineMaps = {};
  p.views = new Set();
  p.vaultPath = env.vaultRoot;
  p.saveSettings = async () => { p._saved = (p._saved || 0) + 1; };
  p.saveJobs = () => {};
  p.refreshUI = () => {};
  p.checkAttention = () => {};
  p.agentEnabled = (id) => p.settings.agents?.[id] !== false;
  p.isPrimary = (id) => (p.settings.primaryAgents || []).includes(id);
  p.allModels = () => [{ id: "gpt-6.1-sol", agent: "codex", name: "GPT 6.1" }];
  p.modelsFor = (id) => p.allModels().filter((m) => m.agent === id);
  p.modelById = () => null;
  p.modelEnabled = () => true;
  p.defaultModel = (id) => p.settings.delegate?.[id]?.model || "";
  p.defaultTarget = () => p.settings.delegate?.target || "claude";
  p.usage = { meta: new Map(), liveSessions: () => [] };
  p._workspaceEvents = {};
  p.app = {
    vault: env.vault,
    metadataCache: { getFirstLinkpathDest: () => null },
    workspace: {
      getActiveFile: () => activeFile,
      getActiveViewOfType: () => leaves.find((l) => l.view?.file?.path === activeFile?.path)?.view || null,
      getLeavesOfType: () => [],
      iterateAllLeaves: (fn) => { for (const leaf of leaves) fn(leaf); },
      openLinkText: async () => {},
      on: (name, fn) => { (p._workspaceEvents[name] ||= []).push(fn); return fn; },
    },
  };
  p.delegator = new M.Delegator(p);
  return p;
}

test("P0 #1: settings, DelegateOptionsModal, AcpPermissionModal expose Antigravity autoApprove + one-click button, and ConversationModal remains read-only", async () => {
  openedModals.length = 0;
  const env = makeVaultEnv({ "note.md": "- TODO test task\n" });
  try {
    const p = makePlugin(env);
    // 1. Settings tab renders antigravity autoApprove toggle
    const tab = new M.AgentDeckSettingsTab(p.app, p);
    const body = new Element();
    tab.renderDelegate(body);
    const agyCard = body.all().find((el) => el.tag === "details" && el.dataset?.agent === "antigravity");
    assert.ok(agyCard, "antigravity settings card rendered");
    const autoRow = agyCard.all().find((el) => el.classes.has("ad-row") && el.all().some((c) => c.text === "自动允许工具调用"));
    assert.ok(autoRow, "antigravity card renders 自动允许工具调用 row");
    const autoToggle = autoRow.all().find((el) => el.classes.has("ad-switch"));
    assert.ok(autoToggle, "antigravity card has autoApprove toggle");
    assert.equal(p.settings.delegate.antigravity.autoApprove, false);
    autoToggle.onclick();
    assert.equal(p.settings.delegate.antigravity.autoApprove, true);
    p.settings.delegate.antigravity.autoApprove = false;

    // 2. DelegateOptionsModal renders auto-approve switch for antigravity
    const dm = new M.DelegateOptionsModal(p.app, p, "note.md", 0);
    dm.agent = "antigravity";
    await dm.onOpen();
    const dmText = dm.contentEl.all().map((e) => e.text).join("\n");
    assert.ok(dmText.includes("自动允许工具调用") || dmText.includes("Auto-approve tool calls"), "DelegateOptionsModal shows Auto-approve toggle for Antigravity");
    assert.ok(!dmText.includes("工具请求逐次确认，完成后"), "hint does not contradict autoApprove toggle");
    const dmSwitch = dm.contentEl.all().find((e) => e.classes.has("ad-switch"));
    dmSwitch.onclick();
    assert.equal(p.settings.delegate.antigravity.autoApprove, true);
    p.settings.delegate.antigravity.autoApprove = false;

    // 3. AcpPermissionModal one-click button sets autoApprove=true and resolves with allow option
    const runner = {};
    const choicePromise = p.requestAcpPermission({
      agent: "antigravity",
      toolCall: { title: "Run shell" },
      options: [{ optionId: "permit-1", name: "Allow once", kind: "allow_once" }, { optionId: "deny-1", name: "Reject", kind: "reject_once" }],
    }, runner);
    const permModal = openedModals.at(-1);
    const autoBtn = permModal.contentEl.all().find((el) => el.tag === "button" && el.text.includes("允许并开启"));
    assert.ok(autoBtn, "AcpPermissionModal exposes one-click auto-approve button");
    autoBtn.onclick();
    const chosen = await choicePromise;
    assert.equal(chosen, "permit-1");
    assert.equal(p.settings.delegate.antigravity.autoApprove, true);

    // 4. ConversationModal stays purely read-only (no textarea/input), defaults to newest-first, and shows ACP follow-up hint
    const cm = new M.ConversationModal(p.app, p, { agent: "antigravity", sid: "s-acp", transport: "acp" });
    try {
      cm.onOpen();
      assert.equal(cm.newestFirst, true, "ConversationModal defaults to newestFirst");
      assert.ok(cm.sortBtn && cm.sortBtn.all().some((e) => e.text.includes("最新")), "ConversationModal exposes sort toggle button");
      assert.equal(cm.contentEl.all().filter((e) => e.tag === "textarea" || e.tag === "input").length, 0, "ConversationModal stays read-only");
      assert.ok(cm.contentEl.all().some((e) => e.text.includes("继续对话（追问）")));
    } finally {
      cm.close();
    }
  } finally {
    env.cleanup();
  }
});

test("P0 #2: toggleBoardFile passes plugin instance to dispatchRefresh without TypeError", async () => {
  const env = makeVaultEnv({ "board.md": "- [ ] A\n- [ ] B\n" });
  try {
    let dispatched = 0;
    const leaf = { view: { file: { path: "board.md" }, editor: { cm: { dispatch() { dispatched++; } } } } };
    const p = makePlugin(env, { leaves: [leaf], activeFile: { path: "board.md" } });
    p.toggleBoardFile();
    assert.equal(p.settings.taskBoardFiles["board.md"], true);
    assert.equal(dispatched, 1, "dispatchRefresh(this) refreshed the open CodeMirror editor");
  } finally {
    env.cleanup();
  }
});

test("P0 #3 & P2 #7: canContinueSession, ReplyInboxView, replyToQuestion, taskActions, FollowUpModal, and submitWrittenReply", async () => {
  assert.equal(M.canContinueSession({ agent: "claude", sid: "c1" }), true);
  assert.equal(M.canContinueSession({ agent: "codex", sid: "x1" }), true);
  assert.equal(M.canContinueSession({ agent: "claude", sid: "c1", remoteHost: "prod" }), false);
  assert.equal(M.canContinueSession({ agent: "qoder", sid: "q1" }), false);
  assert.equal(M.canContinueSession({ agent: "workbuddy", sid: "wb-12345678" }), false);
  assert.equal(M.canContinueSession({ agent: "dsh", sid: "d1" }), true);
  assert.equal(M.canContinueSession({ agent: "opencode", sid: "o1" }), true);
  assert.equal(M.canContinueSession({ agent: "antigravity", sid: "a1" }), false);
  assert.equal(M.canContinueSession({ agent: "antigravity", sid: "a1", transport: "acp" }), true);

  const note = [
    "- DOING 任务甲 ^ad-a",
    "\t- 🔗 [Antigravity：任务甲](obsidian://agent-deck?do=open&agent=antigravity&sid=agy-123) `agy-123`",
    "- DOING 任务乙 ^ad-b",
    "\t- 🔗 [Claude：任务乙](claude://resume?session=11111111-2222-3333-4444-555555555555)",
    "\t- ❓ 第1轮：用方案 A 还是 B？",
    "- DOING 任务丙 ^ad-c",
    "\t- 🔗 [DeepSeek Harness：任务丙](dsh://open) `session-11111111-2222-3333-4444-555555555555`",
    "\t- ❓ 第1轮：选哪个？ ^q1",
    "\t- ✍️ 答：选方案 A",
    "- DOING 任务丁 ^ad-d",
    "\t- 🔗 [WorkBuddy：任务丁](workbuddy://chat/wb-12345678)",
    "\t- ❓ 第1轮：WorkBuddy 选哪个？",
  ].join("\n");
  const env = makeVaultEnv({ "daily.md": note });
  try {
    const editorView = {
      file: { path: "daily.md" },
      getMode: () => "source",
      containerEl: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      editor: {
        getValue: () => env.files.get("daily.md").text,
        getLine: (n) => env.files.get("daily.md").text.split("\n")[n] || "",
        getCursor: () => ({ line: 3 }),
        setCursor() {},
      },
    };
    const p = makePlugin(env, { leaves: [{ view: editorView }] });
    p.jobs = {
      j1: { id: "j1", agent: "antigravity", transport: "acp", sessionId: "agy-123", path: "daily.md", blockId: "ad-a", state: "done" },
    };

    // 1. ReplyInboxView hides 回答并继续 for workbuddy, keeps it for claude/codex and antigravity ACP
    const inbox = new M.ReplyInboxView({ containerEl: new Element() }, p);
    const cWb = new Element();
    inbox.row(cWb, { path: "daily.md", agent: "workbuddy", sid: "wb-12345678", question: "Q?" });
    assert.equal(cWb.all().some((e) => e.text === "回答并继续"), false, "workbuddy inbox item omits broken 回答并继续");
    assert.equal(cWb.all().some((e) => e.text === "先记下回答"), true);

    const c1 = new Element();
    inbox.row(c1, { path: "daily.md", agent: "claude", sid: "1111", question: "Q?" });
    assert.equal(c1.all().some((e) => e.text === "回答并继续"), true, "claude inbox item now shows 回答并继续");

    const cCodex = new Element();
    inbox.row(cCodex, { path: "daily.md", agent: "codex", sid: "2222", question: "Q?" });
    const codexBtns = cCodex.all().filter((e) => e.tag === "button").map((b) => b.text);
    assert.equal(codexBtns.at(-1), "回答并继续", "codex inbox item places 回答并继续 at the rightmost position");
    assert.ok(codexBtns.includes("先记下回答"), "codex inbox keeps 先记下回答 before 回答并继续");

    // 1b. Missing sid recovers from jobs/taskBindings & cleans dirty wrapper titles
    const cNoSid = new Element();
    p.jobs.jCodexNoSid = { id: "jCodexNoSid", agent: "codex", sessionId: "2222", path: "daily.md", blockId: "ad-codex-tmp", state: "done" };
    inbox.row(cNoSid, { path: "daily.md", agent: "codex", blockId: "ad-codex-tmp", title: "第1轮：任务：本次任务的完整载荷（含上下文与来源）：`/tmp/a.md`\n下面是被截断的摘要；两者冲突时以文件为准。\n\n整理接口", question: "用哪个？" });
    delete p.jobs.jCodexNoSid;
    assert.equal(cNoSid.all().filter((e) => e.tag === "button").at(-1)?.text, "回答并继续", "missing item.sid still resolves from matching job and renders 回答并继续");
    assert.ok(cNoSid.all().some((e) => e.cls.includes("ad-inbox__meta") && e.text === "Codex · 整理接口"), "dirty round/payload wrapper prefix is cleaned from inbox title");

    // 1c. submitInboxReply falls back to questionId when blockId was stripped
    const c2 = new Element();
    inbox.row(c2, { path: "daily.md", agent: "antigravity", sid: "agy-123", question: "Q?" });
    assert.equal(c2.all().some((e) => e.text === "回答并继续"), true, "antigravity ACP inbox item shows 回答并继续");

    // 2. replyToQuestion passes canContinue: true for Claude task, false for WorkBuddy task
    openedModals.length = 0;
    await p.replyToQuestion("daily.md", editorView.editor, { line: 2 });
    assert.equal(openedModals.at(-1).canContinue, true);
    openedModals.length = 0;
    await p.replyToQuestion("daily.md", editorView.editor, { line: 9 });
    assert.equal(openedModals.at(-1).canContinue, false);

    // 3. taskActions for Antigravity ACP (without ❓): shows 继续对话（追问） and NO 在客户端打开
    shownMenus.length = 0;
    await p.taskActions("daily.md", 0);
    const agyMenu = shownMenus.at(-1).items.filter((i) => !i.separator).map((i) => i.title);
    assert.ok(agyMenu.some((t) => t.startsWith("继续对话（追问）")), "Antigravity ACP gets follow-up entry without ❓");
    assert.ok(agyMenu.some((t) => t.startsWith("查看正文与保存对话")));
    assert.equal(agyMenu.some((t) => t.startsWith("在客户端打开")), false);

    // 4. taskActions for Claude: shows 继续对话（追问） and ONLY ONE 在客户端打开; WorkBuddy has 0 继续对话
    shownMenus.length = 0;
    await p.taskActions("daily.md", 2);
    const claudeMenu = shownMenus.at(-1).items.filter((i) => !i.separator).map((i) => i.title);
    assert.equal(claudeMenu.filter((t) => t.startsWith("继续对话（追问）")).length, 1);
    assert.equal(claudeMenu.filter((t) => t.startsWith("在客户端打开")).length, 1);
    shownMenus.length = 0;
    await p.taskActions("daily.md", 9);
    const wbMenu = shownMenus.at(-1).items.filter((i) => !i.separator).map((i) => i.title);
    assert.equal(wbMenu.filter((t) => t.startsWith("继续对话")).length, 0);

    // 5. taskActions for DSH with hand-written ✍️ 答: shows 发送已写回答并继续, and only 1 在客户端打开
    shownMenus.length = 0;
    await p.taskActions("daily.md", 5);
    const dshMenu = shownMenus.at(-1).items.filter((i) => !i.separator).map((i) => i.title);
    assert.ok(dshMenu.includes("发送已写回答并继续"));
    assert.equal(dshMenu.filter((t) => t.startsWith("在客户端打开")).length, 1);

    // 6. submitWrittenReply dispatches continueSession with the hand-written answer
    let continued = null;
    p.delegator.continueSession = async (session, prompt) => { continued = { session, prompt }; };
    p.settings.replyInbox = [{ path: "daily.md", blockId: "ad-c", questionId: "q1", question: "选哪个？" }];
    await p.submitWrittenReply("daily.md", editorView.editor, { line: 5 });
    assert.ok(continued?.prompt.includes("选方案 A"));
    assert.equal(continued?.session.path, "daily.md");
    assert.equal(continued?.session.blockId, "ad-c");
    assert.equal(p.settings.replyInbox.length, 0, "sent reply is removed from inbox");

    // 7. FollowUpModal sends prompt and stays open if onSubmit throws
    openedModals.length = 0;
    let shouldFail = true;
    const fm = new M.FollowUpModal(p.app, {
      session: { agent: "antigravity", sid: "agy-123" },
      onSubmit: async (txt) => { if (shouldFail) throw new Error("boom"); continued = { prompt: txt }; },
    });
    fm.onOpen();
    const ta = fm.contentEl.all().find((e) => e.tag === "textarea");
    const sendBtn = fm.contentEl.all().find((e) => e.classes.has("ad-send__go"));
    ta.value = "请继续检查";
    await sendBtn.onclick();
    assert.notEqual(fm.closed, true, "modal stays open on error so user does not lose prompt");
    assert.equal(sendBtn.disabled, false);
    shouldFail = false;
    await sendBtn.onclick();
    assert.equal(fm.closed, true);
    assert.equal(continued.prompt, "请继续检查");
  } finally {
    env.cleanup();
  }
});

test("P1 #4: Reading view (preview mode) reads fresh vault text in gripSend, taskActions, gripPick, replyToQuestion, applyStatusChoice", async () => {
  const freshNote = [
    "- DOING 后台任务 ^ad-pv",
    "\t- 🔗 [Antigravity：后台任务](obsidian://agent-deck?do=open&agent=antigravity&sid=agy-pv) `agy-pv`",
    "\t- ❓ 第1轮：继续吗？",
  ].join("\n");
  const env = makeVaultEnv({ "preview.md": freshNote });
  try {
    const stalePreviewView = {
      file: { path: "preview.md" },
      getMode: () => "preview",
      containerEl: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      editor: {
        getValue() { throw new Error("must not read stale hidden preview editor"); },
        transaction() { throw new Error("must not write stale hidden preview editor"); },
        getCursor() { return { line: 0 }; },
      },
    };
    const p = makePlugin(env, { leaves: [{ view: stalePreviewView }], activeFile: { path: "preview.md" } });
    // gripSend should see the fresh 🔗 link and open taskActions instead of delegating again
    shownMenus.length = 0;
    await p.gripSend({ path: "preview.md", line: 0, lineText: "- DOING 后台任务 ^ad-pv" });
    assert.equal(shownMenus.length, 1, "gripSend opens taskActions in Reading view");
    assert.ok(shownMenus[0].items.some((i) => i.title?.startsWith("继续对话（追问）")));

    // gripPick should also route to taskActions in Reading view
    shownMenus.length = 0;
    await p.gripPick({ path: "preview.md", line: 0, lineText: "- DOING 后台任务 ^ad-pv" });
    assert.equal(shownMenus.length, 1, "gripPick opens taskActions in Reading view");

    // planTask / makeDispatchDraft must not read stale hidden preview editor
    notices.length = 0;
    await p.makeDispatchDraft();
    assert.ok(notices.at(-1).includes("请先打开笔记"));

    // applyStatusChoice must write via vault.process instead of stale hidden preview editor
    await M.applyStatusChoice(p, { path: "preview.md", raw: "- DOING 后台任务 ^ad-pv" }, "DONE");
    assert.ok(env.files.get("preview.md").text.startsWith("- DONE 后台任务"));
  } finally {
    env.cleanup();
  }
});

test("P1 #5 & P2 #6: makeDispatchDraft parses @agent, status:draft lifecycle prevents double-dispatch, and ConfirmSendModal previews draft + picks project", async () => {
  const env = makeVaultEnv({
    "inbox.md": "- TODO @codex/gpt-6.1-sol/low 写个测试 ^ad-draft1\n",
  });
  try {
    const projectDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-proj-"));
    const conflictDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-conf-"));
    try {
      const editorView = {
        file: { path: "inbox.md" },
        getMode: () => "source",
        editor: {
          getValue: () => env.files.get("inbox.md").text,
          getCursor: () => ({ line: 0 }),
          transaction({ changes }) {
            let txt = env.files.get("inbox.md").text;
            const c = changes[0];
            const lines = txt.split("\n");
            lines.splice(c.from.line, c.to.line - c.from.line + 1, ...c.text.split("\n"));
            env.files.get("inbox.md").text = lines.join("\n");
          },
        },
      };
      const p = makePlugin(env, { leaves: [{ view: editorView }], activeFile: { path: "inbox.md" } });
      p.settings.delegate.confirmFirst = false;
      p.settings.projectFolders = { inbox: projectDir };
      p.usage.meta.set("s-recent", { cwd: conflictDir, lastAt: Date.now() });

      // 1. makeDispatchDraft parses @codex/gpt-6.1-sol/low
      await p.makeDispatchDraft();
      const noteAfterDraft = env.files.get("inbox.md").text;
      const draftPath = M.findDraftLink(noteAfterDraft.split("\n"), { start: 0, end: 2 }) + ".md";
      assert.ok(draftPath.startsWith("Agent Deck/流转/派发/"));
      const draftText = env.files.get(draftPath).text;
      assert.match(draftText, /^status: draft$/m);
      assert.match(draftText, /^agent: codex$/m);
      assert.match(draftText, /^model: "gpt-6.1-sol"$/m);
      assert.match(draftText, /^effort: "low"$/m);

      // Edit the draft body
      env.files.get(draftPath).text = draftText.replaceAll("写个测试", "用户改过的草稿正文");

      // 2. Non-consuming preview read keeps status: draft; ConfirmSendModal previews draft + project selector
      const preview = await p.delegator.readDraft(draftPath.replace(/\.md$/, ""), null, { consume: false });
      assert.ok(preview.body.includes("用户改过的草稿正文"));
      assert.match(env.files.get(draftPath).text, /^status: draft$/m, "consume:false leaves draft untouched");

      openedModals.length = 0;
      await p.delegateDrop("claude", { path: "inbox.md", line: 0, lineText: noteAfterDraft.split("\n")[0] });
      const confirmModal = openedModals.at(-1);
      assert.equal(confirmModal.agent, "codex", "ConfirmSendModal resolved @codex from task line");
      const modalText = confirmModal.contentEl.all().map((e) => e.text).join("\n");
      assert.ok(modalText.includes("将发送已编辑草稿"), "ConfirmSendModal shows draft banner");
      assert.ok(modalText.includes("用户改过的草稿正文"), "ConfirmSendModal previews edited draft body");
      const folderSelect = confirmModal.contentEl.all().find((e) => e.tag === "select" && e.children.some((o) => o.value === "inbox"));
      assert.ok(folderSelect, "ConfirmSendModal renders project folder selector");

      // P2 #6: conflict detection inside ConfirmSendModal resolves & forwards cwd + fromDialog:true without falling back to vaultPath
      let delegatedOpts = null;
      p.delegator.delegate = async (opts) => { delegatedOpts = opts; };
      env.files.set("inbox-conflict.md", { path: "inbox-conflict.md", extension: "md", text: "- TODO [[conf-proj]] 冲突测试\n" });
      const confName = path.basename(conflictDir);
      env.files.set("inbox-conflict.md", { path: "inbox-conflict.md", extension: "md", text: `- TODO [[${confName}]] 冲突测试\n` });
      p.projectFolderSuggestions = () => [{ name: confName, path: conflictDir }];
      p.settings.projectFolders = { "inbox-conflict": projectDir };
      openedModals.length = 0;
      await p.delegateDrop("claude", { path: "inbox-conflict.md", line: 0, lineText: `- TODO [[${confName}]] 冲突测试` });
      const confModal = openedModals.at(-1);
      const useTaskBtn = confModal.contentEl.all().find((e) => e.tag === "button" && e.text === "用任务的项目并记住");
      assert.ok(useTaskBtn, "ConfirmSendModal surfaces conflict resolution button");
      await useTaskBtn.onclick();
      assert.equal(p.settings.projectFolders[confName], normalizeProjectFolder(conflictDir), "conflict choice remembers project folder");
      const sendBtn = confModal.contentEl.all().find((e) => e.classes.has("ad-send__go"));
      sendBtn.onclick();
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(normalizeProjectFolder(delegatedOpts?.cwd), normalizeProjectFolder(conflictDir), "ConfirmSendModal passes chosen cwd to delegate");
      assert.equal(delegatedOpts?.fromDialog, true, "ConfirmSendModal sets fromDialog:true so delegate does not fall back to vaultPath");

      // Stub delegator.delegate check is done; restore real readDraft check for consumed draft lifecycle
      const consumed = await p.delegator.readDraft(draftPath.replace(/\.md$/, ""), { file: { path: "inbox.md" } });
      assert.ok(consumed.body.includes("用户改过的草稿正文"));
      assert.match(env.files.get(draftPath).text, /^status: dispatched$/m, "consumed draft turns status: dispatched");
      assert.ok(env.files.get("inbox.md").text.includes("已派发载荷"), "note link label updates from 派发草稿 to 已派发载荷");
      assert.equal(M.findDraftLink(env.files.get("inbox.md").text.split("\n"), { start: 0, end: 2 }), "", "dispatched link ignored by findDraftLink");
      assert.equal(await p.delegator.readDraft(draftPath.replace(/\.md$/, ""), null), null, "dispatched draft is never reused");
    } finally {
      fs.rmSync(projectDir, { recursive: true, force: true });
      fs.rmSync(conflictDir, { recursive: true, force: true });
    }
  } finally {
    env.cleanup();
  }
});

test("P2 #8: lineMap caches static doc index separately from live session/job state + refreshEditorsNow", async () => {
  const env = makeVaultEnv({});
  try {
    let dispatched = 0;
    const leaf = { view: { editor: { cm: { dispatch() { dispatched++; } } } } };
    const p = makePlugin(env, { leaves: [leaf] });
    const sid = "11111111-2222-3333-4444-555555555555";
    let docCalls = 0;
    const doc = {
      toString() {
        docCalls++;
        return `- DOING 任务\n  - 🔗 [Codex](codex://threads/${sid})`;
      },
    };
    let liveState = "wait";
    p.usage = {
      meta: new Map([[sid, { sid, agent: "codex", state: "wait", out: 10, fresh: 20 }]]),
      liveSessions: () => [{ sid, state: liveState }],
    };

    const first = p.lineMap("note.md", doc);
    assert.equal(docCalls, 1);
    assert.equal(first.sessionByParent.get(0).state, "wait");

    // Mutate live state + jobs WITHOUT touching _lineMaps or doc reference
    liveState = "run";
    p.jobs = { j1: { id: "j1", sessionId: sid, step: "editing" } };
    const second = p.lineMap("note.md", doc);
    assert.equal(docCalls, 1, "doc structure is cached across runtime state changes");
    assert.equal(second.sessionByParent.get(0).state, "run", "live state updates immediately without clearing _lineMaps");
    assert.equal(second.sessionByParent.get(0).job?.step, "editing");

    p.refreshEditorsNow();
    assert.equal(dispatched, 1, "refreshEditorsNow synchronously dispatches editor refresh");
    p.lineMap("note.md", doc);
    assert.equal(docCalls, 2, "refreshEditorsNow clears _lineMaps cache");
  } finally {
    env.cleanup();
  }
});

test("Workspace picker sel.onchange conflict guard & MemoryReviewModal conflict peer skip", async () => {
  const dir1 = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ui-p1-"));
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ui-p2-"));
  const env = makeVaultEnv({});
  try {
    const p = makePlugin(env);
    p.settings.projectFolders = { demo: dir1 };
    const state = {
      projectHint: { name: "demo", path: dir1 },
      projectSuggest: { name: "other", path: dir2 },
      projectConflict: true,
      projectAlt: "other",
      cwd: dir2,
      customCwd: false,
    };
    let renders = 0;
    const host = new Element();
    M.renderProjectFolderPicker(host, p, state, { compact: true, onRender: () => { renders++; } });
    const sel = host.all().find((el) => el.tag === "select");
    sel.value = "__suggested";
    sel.onchange();
    assert.equal(state.projectConflict, false);
    assert.equal(state.projectHint, null);
    assert.equal(state.cwd, dir2, "__suggested preserves prevSuggest.path across clearing");
    sel.value = "";
    sel.onchange();
    assert.equal(state.cwd, "", "switching to vault root clears cwd cleanly without TypeError");
    assert.equal(renders, 2);

    const customHost = new Element();
    M.renderProjectFolderPicker(customHost, p, { cwd: dir2, customCwd: true }, { compact: true });
    const customRow = customHost.all().find((el) => el.cls?.includes("ad-projpick__custom"));
    assert.ok(customRow, "compact custom mode renders inline flex row .ad-projpick__custom");
    assert.ok(customRow.all().some((el) => el.cls?.includes("ad-projpick__input")), "custom row contains .ad-projpick__input");

    const errHost = new Element();
    M.renderProjectFolderPicker(errHost, p, { cwd: "/nonexistent/x", cwdError: "工作目录不存在：/nonexistent/x", customCwd: false }, { compact: false });
    assert.ok(errHost.all().some((el) => el.cls?.includes("ad-hint") && el.text?.includes("工作目录不存在")), "non-compact cwdError renders even on desktop when native picker exists");

    const peerEntry = { path: "Agent Deck/记忆/冲突二.md", kind: "fact", state: "有效", text: "旧结论", conflictsWith: ["[[Agent Deck/记忆/冲突一]]"] };
    const keepEntry = { path: "Agent Deck/记忆/冲突一.md", kind: "fact", state: "有效", text: "新结论", conflictsWith: ["[[Agent Deck/记忆/冲突二]]"] };
    const thirdEntry = { path: "Agent Deck/记忆/第三条.md", kind: "fact", state: "有效", text: "第三条" };
    const revModal = new M.MemoryReviewModal(
      { workspace: {} },
      [keepEntry, peerEntry, thirdEntry],
      async () => {},
      () => {},
      { onResolveConflict: async () => {}, allEntries: [keepEntry, peerEntry, thirdEntry] },
    );
    revModal.onOpen();
    const keepBtn = revModal.contentEl.all().find((el) => el.text === "保留本条·淘汰对方");
    assert.ok(keepBtn, "Conflict resolution button is rendered");
    await keepBtn.listeners.click[0]();
    assert.equal(peerEntry._skipInReview, true);
    await revModal.commitState("有效");
    assert.equal(revModal.index, 2, "stepping forward skips deprecated conflict peer");
  } finally {
    fs.rmSync(dir1, { recursive: true, force: true });
    fs.rmSync(dir2, { recursive: true, force: true });
    env.cleanup();
  }
});

test("会话列表合并审批、排队和后台任务时按会话去重，保留客户端标题", () => {
  const env = makeVaultEnv({});
  try {
    const p = makePlugin(env);
    const now = Date.now();
    const live = { sid: "a", agent: "codex", state: "run", title: "客户端标题", clientTitle: true, lastAt: now };
    const queued = { sid: "b", agent: "codex", state: "limit", lastAt: now - 1 };
    p.usage = {
      liveSessions: () => [live], sessions: () => [live, queued], hidden: sid => sid === "hidden",
      meta: new Map([["b", queued]]),
    };
    p.extState = { perm: new Map([["a", { at: now, tool: "Bash" }]]), queue: new Map([["b", { reset_at: 123 }]]) };
    for (const sid of ["a", "c", "hidden"]) {
      p.jobs[sid] = { sessionId: sid, agent: "codex", state: "running", name: "任务", startedAt: sid === "a" ? now - 2 : now - 3 };
    }
    const rows = p.liveSessions();
    assert.deepEqual(rows.map(r => [r.sid, r.state]), [["a", "needs-approval"], ["b", "queued"], ["c", "run"]]);
    assert.equal(rows[0].permTool, "Bash");
    assert.equal(rows[1].queueResetAt, 123);
    const recent = p.recentSessions({ limit: 2 });
    assert.deepEqual(recent.map(r => r.sid), ["b", "a"], "最近列表按合并后的任务时间排序");
    assert.equal(recent[1].title, live.title);
    assert.equal(recent[1].job, p.jobs.a);
    assert.equal(live.state, "run");
  } finally { env.cleanup(); }
});

test("螺旋日程快照排除子执行时段，按日切换算时间且不修改原汇总", () => {
  const env = makeVaultEnv({});
  try {
    const p = makePlugin(env);
    p.settings.dayCutoff = 4.5;
    const list = [
      { sid: "parent", agent: "codex", segs: [[10, 15]] },
      { sid: "child", agent: "codex", segs: [[20, 25]], childExecution: true },
    ];
    const day = { sessions: 2, list, segs: [[10, 15], [20, 25]], by: { codex: { sessions: 2 } } };
    const original = structuredClone(day);
    p.store = { days: { "2026_01_01": day } };
    const out = p.spiralUsageSnapshot().days["2026_01_01"];
    assert.deepEqual(out.list.map(r => r.sid), ["parent"]);
    assert.equal(out.sessions, 1);
    assert.deepEqual(out.by.codex, { sessions: 1, segs: [[280, 285]] });
    assert.deepEqual(out.segs, out.by.codex.segs);
    assert.deepEqual(day, original);
  } finally { env.cleanup(); }
});

test("AgentDeckPlugin exposes agentCatalog (21+ agents) and spiralUsageSnapshot with live today overlay", async () => {
  const env = makeVaultEnv({});
  try {
    const p = makePlugin(env);
    const catalog = p.agentCatalog();
    for (const id of AGENT_ORDER) {
      assert.ok(catalog[id]?.color, `catalog includes ${id}`);
    }
    assert.ok(Object.keys(catalog).length >= 21, "catalog covers all 21 built-in agents");

    const now = new Date();
    const pad2 = (n) => String(n).padStart(2, "0");
    const todayUnderscore = `${now.getFullYear()}_${pad2(now.getMonth() + 1)}_${pad2(now.getDate())}`;
    const todayDash = `${now.getFullYear()}-${pad2(now.getMonth() + 1)}-${pad2(now.getDate())}`;
    p.settings.dayCutoff = 0;
    p.store = {
      days: {
        "2026_11_20": { wall: 42, agent: 55, out: 1200, segs: [[600, 642]], by: { hermes: { wall: 42, agent: 55, out: 1200, segs: [[600, 642]] } }, list: [] },
        [todayUnderscore]: { wall: 5, agent: 5, out: 100, segs: [[500, 505]], by: { claude: { wall: 5, agent: 5, out: 100, segs: [[500, 505]] } }, list: [] },
      },
    };
    p.usage = {
      summary: (k) => (k === todayUnderscore ? {
        wall: 30, agent: 40, out: 900, segs: [[600, 630]],
        by: { claude: { wall: 15, segs: [[600, 615]], out: 400 }, cursor: { wall: 20, segs: [[610, 630]], out: 500 } },
        list: [{ sid: "s-cur", agent: "cursor", min: 20, out: 500, segs: [[610, 630]] }],
      } : null),
    };

    const snap = p.spiralUsageSnapshot("YYYY-MM-DD");
    assert.equal(snap.source, "agent-deck");
    assert.equal(snap.days["2026-11-20"].by.hermes.wall, 42);
    assert.equal(snap.days[todayDash].wall, 30, "today snapshot overlays live summary");
    assert.equal(snap.days[todayDash].by.cursor.wall, 20);

    // Reload / unload safety: cross-plugin callers must not throw when settings is missing or plugin unloaded
    const raw = new M.AgentDeckPlugin();
    assert.deepEqual(raw.primaryAgents(), []);
    assert.equal(raw.isPrimary("claude"), false);
    assert.equal(raw.agentEnabled("claude"), true);
    assert.equal(raw.spiralUsageSnapshot("YYYY-MM-DD"), null);
    p._unloaded = true;
    assert.equal(p.spiralUsageSnapshot("YYYY-MM-DD"), null);
  } finally {
    env.cleanup();
  }
});

test("spiralUsageSnapshot shifts cutoff-relative segs to midnight-relative coordinates for Nautilus Spiral", async () => {
  const env = makeVaultEnv({});
  try {
    const p = makePlugin(env);
    p.settings.dayCutoff = 8;
    const todayCutoff8 = dayKey(Date.now(), { dayCutoff: 8 });
    const todayCutoff8Dash = todayCutoff8.replaceAll("_", "-");
    const todayCutoff45 = dayKey(Date.now(), { dayCutoff: 4.5 });
    const todayCutoff45Dash = todayCutoff45.replaceAll("_", "-");

    const storeDay = {
      wall: 23,
      agent: 23,
      out: 300,
      segs: [[352, 360], [1050, 1065]],
      by: {
        cindy: { wall: 8, agent: 8, out: 120, segs: [[352, 360]] },
        claude: { wall: 15, agent: 15, out: 180, segs: [[1050, 1065]] },
      },
      list: [
        { sid: "s-cindy", agent: "cindy", title: "物联管理重构", min: 8, out: 120, segs: [[352, 360]] },
        { sid: "s-claude", agent: "claude", min: 15, out: 180, segs: [[1050, 1065]] },
      ],
    };
    const importedDay = {
      wall: 20,
      agent: 20,
      out: 100,
      imported: "nautilus",
      segs: [[600, 620]],
      by: { claude: { wall: 20, segs: [[600, 620]], out: 100 } },
      list: [{ sid: "s-imp", agent: "claude", min: 20, out: 100, segs: [[600, 620]] }],
    };
    const liveDay = {
      wall: 8,
      agent: 8,
      out: 200,
      segs: [[352, 360]],
      by: { cindy: { wall: 8, agent: 8, out: 200, segs: [[352, 360]] } },
      list: [{ sid: "s-live-cindy", agent: "cindy", title: "物联管理重构", min: 8, out: 200, segs: [[352, 360]] }],
    };

    p.store = {
      days: {
        "2026_11_20": storeDay,
        "2026_11_19": importedDay,
      },
    };
    p.usage = {
      summary: (k) => (k === todayCutoff8 || k === todayCutoff45 ? liveDay : null),
    };

    const snap = p.spiralUsageSnapshot("YYYY-MM-DD");
    assert.deepEqual(snap.days["2026-11-20"].segs, [[832, 840], [1530, 1545]]);
    assert.deepEqual(snap.days["2026-11-20"].by.cindy.segs, [[832, 840]]);
    assert.deepEqual(snap.days["2026-11-20"].by.claude.segs, [[1530, 1545]]);
    assert.deepEqual(snap.days["2026-11-20"].list[0].segs, [[832, 840]]);
    assert.deepEqual(snap.days["2026-11-20"].list[1].segs, [[1530, 1545]]);
    assert.deepEqual(snap.days[todayCutoff8Dash].segs, [[832, 840]]);
    assert.deepEqual(snap.days[todayCutoff8Dash].by.cindy.segs, [[832, 840]]);
    assert.deepEqual(snap.days[todayCutoff8Dash].list[0].segs, [[832, 840]]);

    // Historical days imported from nautilus-spiral/ai-usage.json are already midnight-relative
    assert.deepEqual(snap.days["2026-11-19"].segs, [[600, 620]]);
    assert.deepEqual(snap.days["2026-11-19"].by.claude.segs, [[600, 620]]);
    assert.deepEqual(snap.days["2026-11-19"].list[0].segs, [[600, 620]]);

    // Source store/summary objects must not be mutated
    assert.deepEqual(storeDay.segs, [[352, 360], [1050, 1065]]);
    assert.deepEqual(storeDay.by.cindy.segs, [[352, 360]]);
    assert.deepEqual(storeDay.list[0].segs, [[352, 360]]);
    assert.deepEqual(liveDay.segs, [[352, 360]]);

    // Fractional dayCutoff (4.5 -> +270 min)
    p.settings.dayCutoff = 4.5;
    const snapFrac = p.spiralUsageSnapshot("YYYY-MM-DD");
    assert.deepEqual(snapFrac.days["2026-11-20"].segs, [[622, 630], [1320, 1335]]);
    assert.deepEqual(snapFrac.days[todayCutoff45Dash].segs, [[622, 630]]);

    // Startup race: nautilus-spiral owns cutoff=8 before plugin.settings.dayCutoff is synced
    p.settings.dayCutoff = 0;
    p.app.plugins = {
      plugins: {
        "nautilus-spiral": { journalDayCutoff: () => 8 },
      },
    };
    const snapRace = p.spiralUsageSnapshot("YYYY-MM-DD");
    assert.deepEqual(snapRace.days["2026-11-20"].segs, [[832, 840], [1530, 1545]]);
    assert.deepEqual(snapRace.days[todayCutoff8Dash].segs, [[832, 840]]);
  } finally {
    env.cleanup();
  }
});

test("extractTaskProgress, progress survival across journal transforms, and AgentDeckPlugin mirror bridge", async () => {
  // 1. Progress extraction ignores dates, inline code, and wikilinks
  assert.deepEqual(J.extractTaskProgress("- DOING 写文档 25%"), { pct: 25, raw: "25%" });
  assert.deepEqual(J.extractTaskProgress("- TODO 修接口 进度 40% ^ad-x"), { pct: 40, raw: "进度 40%" });
  assert.deepEqual(J.extractTaskProgress("- TODO 看论文 1/3 2h"), { pct: 33, raw: "1/3" });
  assert.deepEqual(J.extractTaskProgress("- TODO 读完一半"), { pct: 50, raw: "一半" });
  assert.equal(J.extractTaskProgress("- TODO 核对 11/27 账单"), null);
  assert.equal(J.extractTaskProgress("- TODO 检查 `50%` 和 [[计划 75%]]"), null);
  assert.equal(J.extractTaskProgress("https://example.com/doc/1/3"), null, "ignores bare URL fractions");
  assert.equal(J.extractTaskProgress("- TODO 看 [文档](https://ex.com/50%) https://ex.com/75%"), null, "ignores link & bare URL percentages");

  // 2. Progress survives splitTask, flipToDone, cleanCompletedIdentifiers, bindInto, syncSessionEntry
  const sid = "33333333-4444-5555-6666-777777777777";
  const line = "- TODO [#A] 重构鉴权 50% 2h ^ad-prog-1";
  assert.ok(J.splitTask(line).rest.includes("50%"));
  const doneLine = J.flipToDone(line);
  assert.ok(doneLine.includes("DONE") && doneLine.includes("50%"), "flipToDone preserves 50%");
  const cleaned = J.cleanCompletedIdentifiers(`${doneLine}\n\t- ⏱ 10:00–11:00 · 共 1h · Codex`, new Set(["ad-prog-1"]));
  assert.ok(cleaned.includes("50%"), "cleanCompletedIdentifiers preserves 50%");
  const bound = J.bindInto("- TODO 补测试 进度 40% 1h\n", 0, { sid, agent: "codex", title: "补测试", state: "run", since: "10:00" }, { direct: true });
  assert.ok(bound.text.includes("进度 40%"), "direct bindInto preserves progress token");
  const synced = J.syncSessionEntry("- DOING 整理数据 1/3 ^ad-sync-p", { sid, blockId: "ad-sync-p", rounds: [{ n: 1, said: "阶段完成" }] }).text;
  assert.ok(synced.split("\n")[0].includes("1/3"), "syncSessionEntry preserves parent progress token");

  // 3. Mirror bridge resolveMirrorLine + updateMirrorBlock (preserving CRLF and strict idempotency)
  const srcNote = "# 项目计划\r\n- TODO 联调镜像同步 25% 1h ^ad-mir-1\r\n- 普通条目 备注 ^note-2\r\n```md\r\n- TODO 围栏内假任务 ^ad-mir-1\r\n```\r\n";
  const env = makeVaultEnv({
    "项目/计划.md": srcNote,
    "日记/2026_11_27.md": "- ![[项目/计划#^ad-mir-1]]\n- ![[项目/计划#^note-2]]\n",
  });
  try {
    const p = makePlugin(env);
    p.readNote = async (pth) => env.vault.read(env.vault.getAbstractFileByPath(pth));
    p.writeNote = async (pth, text) => env.vault.modify(env.vault.getAbstractFileByPath(pth), text);
    p.app.metadataCache.getFirstLinkpathDest = (target) => {
      if (target === "项目/计划") return env.vault.getAbstractFileByPath("项目/计划.md");
      return null;
    };

    const resTask = await p.resolveMirrorLine("- ![[项目/计划#^ad-mir-1]]", "日记/2026_11_27.md");
    assert.equal(resTask.path, "项目/计划.md");
    assert.equal(resTask.line, 1);
    assert.equal(resTask.blockId, "ad-mir-1");
    assert.equal(resTask.kw, "TODO");
    assert.ok(resTask.rawLine.includes("25%"));

    const resPlain = await p.resolveMirrorLine("  - ![[项目/计划#^note-2]]", "日记/2026_11_27.md");
    assert.equal(resPlain.line, 2);
    assert.ok(resPlain.rawLine.includes("普通条目"));

    const upd = await p.updateMirrorBlock(resTask, (cur) => cur.replace("TODO", "DOING").replace("25%", "50%"));
    assert.equal(upd.ok, true);
    assert.equal(upd.changed, true);
    const updatedSrc = env.vault.getAbstractFileByPath("项目/计划.md").text;
    assert.ok(updatedSrc.includes("\r\n"), "preserves CRLF line endings");
    assert.ok(updatedSrc.includes("- DOING 联调镜像同步 50% 1h ^ad-mir-1"));
    assert.ok(updatedSrc.includes("围栏内假任务 ^ad-mir-1"), "fenced block untouched");

    const noop = await p.updateMirrorBlock(resTask, (cur) => cur);
    assert.equal(noop.ok, true);
    assert.equal(noop.changed, false);

    const missing = await p.updateMirrorBlock({ path: "项目/计划.md", blockId: "nope" }, (cur) => cur + " x");
    assert.equal(missing.ok, false);
    assert.equal(missing.changed, false);
  } finally {
    env.cleanup();
  }
});

test("editor-menu, ReplyModal continue UX, child-line resolution, recordRowMenu, and inline SendAnswerWidget", async () => {
  const noteLines = [
    "- DOING Antigravity 任务 ^ad-agy",
    "\t- 🔗 [Antigravity：任务](obsidian://agent-deck?do=open&agent=antigravity&sid=agy-1) `agy-1`",
    "\t- TODO 独立子任务",
    "- DOING Claude 提问任务 ^ad-claude",
    "\t- 🔗 [Claude：提问](claude://resume?session=11111111-2222-3333-4444-555555555555)",
    "\t- ❓ 第1轮：选 A 还是 B？ ^ad-q-c1",
    "- DOING Codex 提问任务 ^ad-codex",
    "\t- 🔗 [Codex：提问](codex://threads/11111111-2222-3333-4444-555555555588)",
    "\t- ❓ 第1轮：要加日志吗？ ^ad-q-x1",
    "- DOING WorkBuddy 提问任务 ^ad-wb",
    "\t- 🔗 [WorkBuddy：提问](workbuddy://chat/wb-12345678)",
    "\t- ❓ 第1轮：选 X 还是 Y？ ^ad-q-w1",
    "- DOING DSH 提问任务 ^ad-dsh-q",
    "\t- 🔗 [DeepSeek Harness：DSH 提问](dsh://open) `session-11111111-2222-3333-4444-555555555551`",
    "\t- ❓ 第1轮：要继续修吗？ ^ad-q-d1",
    "- DOING DSH 已答待发任务 ^ad-dsh-a",
    "\t- 🔗 [DeepSeek Harness：DSH 已答](dsh://open) `session-11111111-2222-3333-4444-555555555552`",
    "\t- 💬 第1轮：任务：初始化；结论：已完成。 <!-- ad-turn:dsh-a:1 -->",
    "\t- ❓ 第1轮：用方案 1 吗？ ^ad-q-d2",
    "\t- ✍️ 答：用方案 1",
    "- DOING DSH 孤立手写任务 ^ad-dsh-orphan",
    "\t- 🔗 [DeepSeek Harness：DSH 孤立](dsh://open) `session-11111111-2222-3333-4444-555555555553`",
    "\t- ✍️ 答：直接补充一条说明",
  ];
  const env = makeVaultEnv({ "work.md": noteLines.join("\n") });
  try {
    let editorText = noteLines.join("\n");
    let cursorLine = 0;
    const cmLines = () => {
      const arr = editorText.split("\n");
      const out = [];
      let off = 0;
      for (let i = 0; i < arr.length; i++) {
        out.push({ number: i + 1, from: off, to: off + arr[i].length, text: arr[i] });
        off += arr[i].length + 1;
      }
      return out;
    };
    const editorObj = {
      cm: {
        state: {
          doc: {
            get lines() { return editorText.split("\n").length; },
            line: (n) => cmLines()[n - 1],
            lineAt: (pos) => cmLines().find((l) => pos >= l.from && pos <= l.to) || cmLines().at(-1),
          },
          get selection() {
            const cur = cmLines()[cursorLine] || { from: 0, to: 0 };
            return { main: { from: cur.from, to: cur.from }, ranges: [{ from: cur.from, to: cur.from }] };
          },
        },
      },
      getValue: () => editorText,
      getLine: (n) => editorText.split("\n")[n] || "",
      getCursor: () => ({ line: cursorLine, ch: 0 }),
      setCursor(pos) { cursorLine = pos.line; },
      scrollIntoView() {},
      transaction({ changes = [] } = {}) {
        for (const ch of changes) {
          const lines = editorText.split("\n");
          const toOffset = ({ line, ch: col }) => {
            let off = 0;
            for (let i = 0; i < line && i < lines.length; i++) off += lines[i].length + 1;
            return off + col;
          };
          const from = toOffset(ch.from);
          const to = toOffset(ch.to);
          editorText = editorText.slice(0, from) + ch.text + editorText.slice(to);
          env.files.get("work.md").text = editorText;
        }
      },
    };
    const sourceView = {
      file: { path: "work.md" },
      getMode: () => "source",
      containerEl: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
      editor: editorObj,
    };
    const p = makePlugin(env, { leaves: [{ view: sourceView }], activeFile: { path: "work.md" } });
    p.jobs = {
      jAgy: { id: "jAgy", agent: "antigravity", transport: "acp", sessionId: "agy-1", path: "work.md", blockId: "ad-agy", state: "done" },
    };
    p.settings.taskBindings = {
      "session-11111111-2222-3333-4444-555555555552": { blockId: "ad-dsh-a" },
    };
    p.usage.meta.set("session-11111111-2222-3333-4444-555555555552", {
      sid: "session-11111111-2222-3333-4444-555555555552", agent: "dsh", lastAt: 1000,
    });
    M.registerPluginMenus(p);
    const editorMenuHandlers = p._workspaceEvents["editor-menu"] || [];
    assert.equal(editorMenuHandlers.length, 1);

    class StubMenu {
      constructor() { this.items = []; this.sections = ["action"]; }
      addItem(fn) {
        const mi = {
          title: "", disabled: false, icon: "", section: "", submenu: null, handler: null,
          setTitle(t) { this.title = t; return this; },
          setIcon(i) { this.icon = i; return this; },
          setDisabled(d) { this.disabled = !!d; return this; },
          setChecked() { return this; },
          setSection(s) { this.section = s; return this; },
          setSubmenu() { this.submenu = new StubMenu(); return this.submenu; },
          onClick(fn2) { this.handler = fn2; return this; },
        };
        fn(mi);
        this.items.push(mi);
        return this;
      }
      addSeparator() { this.items.push({ separator: true }); return this; }
    }
    const makeMenu = (line) => {
      cursorLine = line;
      const captured = new StubMenu();
      editorMenuHandlers[0](captured, editorObj);
      return captured;
    };

    // 1. editor-menu on bound Antigravity ACP task: shows follow-up & redelegate submenu, NO stale 委派
    const agyEditorMenu = makeMenu(0);
    const agyTitles = agyEditorMenu.items.map((i) => i.title);
    assert.ok(agyTitles.some((t) => t.startsWith("继续对话（追问）· Antigravity")), "editor-menu exposes follow-up for bound ACP task");
    assert.ok(agyTitles.some((t) => t.startsWith("查看正文与保存对话")));
    const agyRedelegate = agyEditorMenu.items.find((i) => i.title === "重新委派（新会话）");
    assert.ok(agyRedelegate?.submenu?.items?.length > 0, "compact redelegate uses submenu");
    assert.equal(agyTitles.some((t) => t.startsWith("委派（") || t === "委派并选择模型"), false, "no broken delegate item on bound task");

    // 2. editor-menu on unbound nested child task: keeps normal delegate items
    const childMenu = makeMenu(2);
    const childTitles = childMenu.items.map((i) => i.title);
    assert.ok(childTitles.some((t) => t.startsWith("委派（")), "unbound nested child keeps delegate item");
    assert.ok(childTitles.includes("委派并选择模型"));
    assert.equal(childTitles.some((t) => t.startsWith("继续对话")), false, "unbound child does not inherit parent session");

    // 3. editor-menu on bound Claude/Codex tasks with pending ❓: now show follow-up; WorkBuddy omits follow-up
    const claudeEditorMenu = makeMenu(3);
    const claudeTitles = claudeEditorMenu.items.map((i) => i.title);
    assert.ok(claudeTitles.includes("✍️ 回复这一问…"));
    assert.ok(claudeTitles.some((t) => t.startsWith("继续对话（追问）· Claude")));
    assert.equal(claudeTitles.filter((t) => t.startsWith("在客户端打开")).length, 1);
    assert.ok(claudeTitles.includes("重新委派（新会话）"));
    assert.equal(claudeTitles.some((t) => t.startsWith("委派（")), false);

    const codexEditorMenu = makeMenu(6);
    const codexTitles = codexEditorMenu.items.map((i) => i.title);
    assert.ok(codexTitles.includes("✍️ 回复这一问…"));
    assert.ok(codexTitles.some((t) => t.startsWith("继续对话（追问）· Codex")));
    assert.equal(codexTitles.filter((t) => t.startsWith("在客户端打开")).length, 1);

    const wbEditorMenu = makeMenu(9);
    const wbTitles = wbEditorMenu.items.map((i) => i.title);
    assert.ok(wbTitles.includes("✍️ 回复这一问…"));
    assert.equal(wbTitles.some((t) => t.startsWith("继续对话")), false);
    assert.equal(wbTitles.some((t) => t.startsWith("委派（")), false);

    // 4. Regression: taskActions on DSH task with pending ❓ clicking "✍️ 回复这一问…" opens ReplyModal with canContinue: true & CTA 回答并继续
    shownMenus.length = 0;
    openedModals.length = 0;
    await p.taskActions("work.md", editorText.split("\n").findIndex((l) => l.includes("DSH 提问任务")));
    const replyItem = shownMenus.at(-1).items.find((i) => i.title === "✍️ 回复这一问…");
    assert.ok(replyItem);
    await replyItem.handler();
    const dshReplyModal = openedModals.at(-1);
    assert.equal(dshReplyModal.canContinue, true, "replyToQuestion resolves owning task sessions when called with ❓ line");
    const modalButtons = dshReplyModal.contentEl.all().filter((e) => e.tag === "button");
    const ctaBtn = modalButtons.find((b) => b.classes.has("mod-cta"));
    const secondaryBtn = modalButtons.find((b) => b.classes.has("ad-btn--ghost") && b.text !== "取消");
    assert.equal(ctaBtn?.text, "回答并继续");
    assert.equal(secondaryBtn?.text, "先记下回答");
    // Cmd/Ctrl+Enter triggers continue: true when canContinue is true
    let continued = null;
    let resolveContinue;
    const continueDone = new Promise((r) => { resolveContinue = r; });
    p.delegator.continueSession = async (session, prompt) => { continued = { session, prompt }; resolveContinue?.(); };
    dshReplyModal.input.value = "继续修";
    dshReplyModal.input.listeners.keydown[0]({ key: "Enter", metaKey: true, preventDefault() {} });
    await continueDone;
    assert.equal(continued?.session?.blockId, "ad-dsh-q");
    assert.ok(continued?.prompt.includes("继续修"));

    // Claude ReplyModal now enables 回答并继续; WorkBuddy ReplyModal keeps 记下回答 as CTA and Ctrl+Enter does not continue
    openedModals.length = 0;
    await p.replyToQuestion("work.md", editorObj, { line: 5 });
    assert.equal(openedModals.at(-1).canContinue, true);
    openedModals.length = 0;
    await p.replyToQuestion("work.md", editorObj, { line: 11 });
    const wbModal = openedModals.at(-1);
    assert.equal(wbModal.canContinue, false);
    assert.equal(wbModal.contentEl.all().filter((e) => e.tag === "button" && e.classes.has("mod-cta"))[0]?.text, "记下回答");
    let wbSubmitArg = null;
    wbModal.onSubmit = (_v, opts) => { wbSubmitArg = opts; };
    wbModal.input.value = "选 X";
    await wbModal.input.listeners.keydown[0]({ key: "Enter", ctrlKey: true, preventDefault() {} });
    assert.deepEqual(wbSubmitArg, { continue: false });

    const lineIdx = (needle) => editorText.split("\n").findIndex((l) => l.includes(needle));

    // 5. editor-menu on DSH ✍️ answer child line & 💬 record line
    const answerMenu = makeMenu(lineIdx("✍️ 答：用方案 1"));
    const answerTitles = answerMenu.items.map((i) => i.title);
    assert.ok(answerTitles.includes("发送已写回答并继续"));
    assert.ok(answerTitles.some((t) => t.startsWith("继续对话（追问）· DeepSeek Harness")));
    // Unsaved editor edit on ✍️ 答 is read by submitWrittenReply in source mode
    continued = null;
    editorText = editorText.replace("\t- ✍️ 答：用方案 1", "\t- ✍️ 答：改用方案 2（未保存）");
    p.settings.replyInbox = [{ path: "work.md", blockId: "ad-dsh-a", questionId: "ad-q-d2", question: "用方案 1 吗？" }];
    await answerMenu.items.find((i) => i.title === "发送已写回答并继续").handler();
    assert.ok(continued?.prompt.includes("改用方案 2（未保存）"), "source editor reads unsaved ✍️ answer");
    assert.equal(continued?.session?.blockId, "ad-dsh-a");
    assert.equal(p.settings.replyInbox.length, 0);

    // 💬 record line avoids duplicating 查看正文与保存对话 when 查看这一轮的原会话 is shown
    const recordMenu = makeMenu(lineIdx("💬 第1轮：任务：初始化"));
    const recordTitles = recordMenu.items.map((i) => i.title);
    assert.ok(recordTitles.some((t) => t.startsWith("继续对话（追问）")));
    assert.ok(recordTitles.includes("查看这一轮的原会话"));
    assert.equal(recordTitles.some((t) => t.startsWith("查看正文与保存对话")), false, "skips duplicate conversation viewer on record line");

    // 6. Orphan ✍️ line: omitted from menu, and explicit command sends plain text without question prefix
    const orphanLine = lineIdx("✍️ 答：直接补充一条说明");
    const orphanMenu = makeMenu(orphanLine);
    assert.equal(orphanMenu.items.some((i) => i.title === "发送已写回答并继续"), false, "orphan ✍️ is not promoted in menu");
    continued = null;
    await p.submitWrittenReply("work.md", editorObj, { line: orphanLine });
    assert.equal(continued?.prompt, "直接补充一条说明");

    // 7. taskActions works when cursor is on child lines (🔗 / ❓ / ✍️ / 💬)
    for (const childLine of [
      lineIdx("DSH 已答"),
      lineIdx("💬 第1轮：任务：初始化"),
      lineIdx("用方案 1 吗？"),
      lineIdx("✍️ 答：改用方案 2（未保存）"),
    ]) {
      shownMenus.length = 0;
      await p.taskActions("work.md", childLine);
      assert.ok(shownMenus.at(-1).items.some((i) => i.title?.startsWith("继续对话（追问）")), `taskActions resolves owner from child line ${childLine}`);
    }

    // 8. recordRowMenu on bound task shows session actions instead of stale 委派
    shownMenus.length = 0;
    await M.recordRowMenu(p, {}, { path: "work.md", line: 0 });
    const rowTitles = shownMenus.at(-1).items.map((i) => i.title);
    assert.ok(rowTitles.some((t) => t.startsWith("继续对话（追问）")));
    assert.equal(rowTitles.some((t) => t.startsWith("委派（")), false);

    // 9. buildDecorations renders SendAnswerWidget only on paired pending ✍️ line with idle continuable session
    const decoLines = [
      "- DOING DSH 可发 ^ad-d1",
      "\t- 🔗 [DeepSeek Harness：可发](dsh://open) `session-11111111-2222-3333-4444-555555555561`",
      "\t- ❓ 第1轮：确认吗？",
      "\t- ✍️ 答：确认",
      "- DOING DSH 已回结果 ^ad-d2",
      "\t- 🔗 [DeepSeek Harness：已回](dsh://open) `session-11111111-2222-3333-4444-555555555562`",
      "\t- ❓ 第1轮：确认吗？",
      "\t- ✍️ 答：确认",
      "\t- 💬 第2轮：已按确认执行。",
      "- DOING DSH 孤立 ^ad-d3",
      "\t- 🔗 [DeepSeek Harness：孤立](dsh://open) `session-11111111-2222-3333-4444-555555555563`",
      "\t- ✍️ 答：孤立补充",
      "- DOING Claude 可续 ^ad-c1",
      "\t- 🔗 [Claude：可续](claude://resume?session=11111111-2222-3333-4444-555555555555)",
      "\t- ❓ 第1轮：确认吗？",
      "\t- ✍️ 答：确认",
      "- DOING Codex 可续 ^ad-x1",
      "\t- 🔗 [Codex：可续](codex://threads/11111111-2222-3333-4444-555555555588)",
      "\t- ❓ 第1轮：确认吗？",
      "\t- ✍️ 答：确认",
      "- DOING WorkBuddy 不可续 ^ad-wb1",
      "\t- 🔗 [WorkBuddy：不可续](workbuddy://chat/wb-12345678)",
      "\t- ❓ 第1轮：确认吗？",
      "\t- ✍️ 答：确认",
    ];
    const decoText = decoLines.join("\n");
    const lineObjs = [];
    let offset = 0;
    for (let i = 0; i < decoLines.length; i++) {
      const len = decoLines[i].length;
      lineObjs.push({ number: i + 1, from: offset, to: offset + len, length: len, text: decoLines[i] });
      offset += len + 1;
    }
    const mockDoc = {
      lines: decoLines.length,
      toString: () => decoText,
      lineAt: (pos) => lineObjs.find((l) => pos >= l.from && pos <= l.to) || lineObjs.at(-1),
      line: (num) => lineObjs[num - 1],
    };
    const mockView = {
      state: {
        doc: mockDoc,
        selection: { main: { empty: true, head: lineObjs[3].from + 2 } },
        field: () => ({ file: { path: "deco.md" } }),
      },
      visibleRanges: [{ from: 0, to: decoText.length }],
    };
    class CaptureBuilder {
      constructor() { this.items = []; }
      add(from, to, val) { this.items.push({ from, to, val }); }
      finish() { return this.items; }
    }
    const FakeDeco = { widget: (s) => ({ type: "widget", ...s }), line: (s) => ({ type: "line", ...s }) };
    const envDeco = makeVaultEnv({ "deco.md": decoText });
    try {
      const pDeco = makePlugin(envDeco);
      pDeco._lastEditor = mockView;
      pDeco.editorInfoField = "editorInfo";
      pDeco.lineMap = () => ({ lines: decoLines, sessionByParent: new Map() });
      const items = M.buildDecorations(mockView, pDeco, { BuilderClass: CaptureBuilder, DecorationClass: FakeDeco });
      const answerWidgets = items.filter((it) => it.val?.widget?.constructor?.name === "SendAnswerWidget");
      const gripWidgets = items.filter((it) => it.val?.widget?.constructor?.name === "GripWidget");
      assert.deepEqual(
        answerWidgets.map((w) => w.val.widget.line),
        [3, 15, 19],
        "idle paired pending ✍️ lines render SendAnswerWidget for DSH, Claude, and Codex (not completed, orphan, or WorkBuddy)",
      );
      assert.equal(gripWidgets.length, 0, "GripWidget suppressed when SendAnswerWidget renders on cursor line");

      // Busy job hides SendAnswerWidget for that running session while leaving idle sessions visible
      pDeco.jobs = { run1: { id: "run1", agent: "dsh", sessionId: "session-11111111-2222-3333-4444-555555555561", path: "deco.md", blockId: "ad-d1", state: "running" } };
      const busyItems = M.buildDecorations(mockView, pDeco, { BuilderClass: CaptureBuilder, DecorationClass: FakeDeco });
      assert.deepEqual(
        busyItems.filter((it) => it.val?.widget?.constructor?.name === "SendAnswerWidget").map((w) => w.val.widget.line),
        [15, 19],
        "hides SendAnswerWidget while session is running",
      );

      // SendAnswerWidget left-click triggers submitWrittenReply once and ignores double-clicks while pending
      let resolveSubmit;
      let submitCalls = 0;
      pDeco.submitWrittenReply = () => {
        submitCalls += 1;
        return new Promise((r) => { resolveSubmit = r; });
      };
      const dom = answerWidgets[0].val.widget.toDOM();
      assert.equal(dom.classList.contains("ad-answer-send"), true);
      dom.listeners.mousedown[0]({ button: 0, preventDefault() {}, stopPropagation() {} });
      dom.listeners.mousedown[0]({ button: 0, preventDefault() {}, stopPropagation() {} });
      assert.equal(submitCalls, 1, "double-click prevented while request is in flight");
      assert.equal(dom.classList.contains("is-busy"), true);
      resolveSubmit();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(dom.classList.contains("is-busy"), false);
    } finally {
      envDeco.cleanup();
    }

    // 10. Reading view (preview mode) still never touches stale editor in replyToQuestion / submitWrittenReply
    const previewEnv = makeVaultEnv({
      "pv.md": "- DOING DSH ^ad-pv\n\t- 🔗 [DeepSeek Harness：pv](dsh://open) `session-11111111-2222-3333-4444-555555555571`\n\t- ❓ 第1轮：继续吗？\n\t- ✍️ 答：磁盘回答\n",
    });
    try {
      const staleView = {
        file: { path: "pv.md" },
        getMode: () => "preview",
        containerEl: { getBoundingClientRect: () => ({ left: 0, top: 0 }) },
        editor: {
          getValue() { throw new Error("must not touch stale preview editor"); },
          getCursor() { return { line: 0 }; },
        },
      };
      const pPv = makePlugin(previewEnv, { leaves: [{ view: staleView }], activeFile: { path: "pv.md" } });
      let pvSent = null;
      pPv.delegator.continueSession = async (_s, prompt) => { pvSent = prompt; };
      await pPv.submitWrittenReply("pv.md", staleView.editor, { line: 3 });
      assert.ok(pvSent.includes("磁盘回答"));
      openedModals.length = 0;
      await pPv.replyToQuestion("pv.md", staleView.editor, { line: 2 });
      assert.equal(openedModals.at(-1).canContinue, true);
    } finally {
      previewEnv.cleanup();
    }
  } finally {
    env.cleanup();
  }
});

test("ClaudeRunner mock-CLI continueSession resumes with --resume, skips --session-id/-n/--bg, and appends conversation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-claude-resume-"));
  const argsLog = path.join(dir, "args.json");
  const bin = writeMockNodeBin(dir, "claude", `
    const fs = require("fs");
    fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(process.argv.slice(2)));
    process.stdout.write("CLAUDE_RESUMED_OK");
  `);
  const sid = "11111111-2222-3333-4444-555555555599";
  const env = makeVaultEnv({
    "daily.md": `- DOING Claude 续聊 ^ad-cl-r\n\t- 🔗 [Claude：续聊](claude://resume?session=${sid})\n`,
  });
  try {
    notices.length = 0;
    const p = makePlugin(env);
    p.settings.delegate.claude.path = bin;
    p.settings.delegate.claude.cwd = dir;
    p.settings.delegate.claude.autoTrustedCwd = false;
    p.settings.delegate.claude.useBackground = true;
    p.jobs["job-cl-1"] = {
      id: "job-cl-1",
      agent: "claude",
      name: "Claude 续聊",
      sessionId: sid,
      cwd: dir,
      path: "daily.md",
      blockId: "ad-cl-r",
      destination: "background",
      linkWritten: true,
      state: "done",
      conversation: [
        { role: "user", text: "第一轮提问", at: 1 },
        { role: "assistant", text: "第一轮回复", at: 2 },
      ],
    };
    const job = await p.delegator.continueSession({ agent: "claude", sid, path: "daily.md", blockId: "ad-cl-r" }, "第二轮追问");
    for (let i = 0; i < 60 && job.state !== "done" && job.state !== "error"; i++) {
      await new Promise((r) => setTimeout(r, 20));
    }
    assert.equal(job.state, "done");
    assert.equal(job.result, "CLAUDE_RESUMED_OK");
    const spawnedArgs = JSON.parse(fs.readFileSync(argsLog, "utf8"));
    assert.ok(spawnedArgs.includes("-p"));
    assert.ok(spawnedArgs.includes("--resume"));
    assert.equal(spawnedArgs[spawnedArgs.indexOf("--resume") + 1], sid);
    assert.equal(spawnedArgs.includes("--session-id"), false);
    assert.equal(spawnedArgs.includes("-n"), false);
    assert.equal(spawnedArgs.includes("--bg"), false);
    assert.equal(notices.some((n) => n.includes("Claude 后台服务没起来")), false);
    assert.equal(job.conversation.length, 4);
    assert.equal(job.conversation[0].text, "第一轮提问");
    assert.equal(job.conversation[2].text, "第二轮追问");
    assert.equal(job.conversation[3].text, "CLAUDE_RESUMED_OK");
    const noteAfter = env.files.get("daily.md").text;
    assert.ok(noteAfter.includes("CLAUDE_RESUMED_OK"), "follow-up result written back to note");
  } finally {
    env.cleanup();
    rmDirSafe(dir);
  }
});

test("Nautilus Spiral SSOT schedule/cutoff sync, UsageStore cutoff invalidation, shortSids & renderDayTimeline", async () => {
  const { readSpiralDayCutoff, readSpiralSchedule, UsageStore, handleDayCutoffChanged, spiralUsageSnapshot, renderDayTimeline } = M;

  // 1. readSpiralDayCutoff & readSpiralSchedule honor dayEnd > 24 fallback when dayCutoff is unset
  const fallbackApp = {
    plugins: {
      plugins: {
        "nautilus-spiral": { settings: { dayStart: 9, dayEnd: 28 } },
      },
    },
  };
  assert.equal(readSpiralDayCutoff(fallbackApp), 4);
  assert.deepEqual(readSpiralSchedule(fallbackApp), { dayCutoff: 4, dayStart: 9, dayEnd: 28 });
  assert.equal(readSpiralSchedule({}), null);

  // 2. spiralUsageSnapshot exposes dayCutoff and shortSids for multi-day sessions
  const env = makeVaultEnv({});
  try {
    const p = makePlugin(env);
    p.settings.dayCutoff = 4;
    const crossSid = "11111111-2222-3333-4444-555555555555";
    const singleSid = "99999999-8888-7777-6666-555555555555";
    p.store = {
      days: {
        "2026_11_10": { wall: 20, segs: [[600, 620]], list: [{ sid: crossSid, agent: "claude", min: 20, out: 100, segs: [[600, 620]] }] },
        "2026_11_11": {
          wall: 30,
          segs: [[500, 530]],
          list: [
            { sid: crossSid, agent: "claude", min: 20, out: 100, segs: [[500, 520]] },
            { sid: singleSid, agent: "codex", min: 10, out: 50, segs: [[520, 530]] },
          ],
        },
      },
    };
    const snap = spiralUsageSnapshot(p, "YYYY-MM-DD");
    assert.equal(snap.dayCutoff, 4);
    assert.equal(snap.shortSids[crossSid], J.shortSessionId(crossSid));
    assert.equal(snap.shortSids[singleSid], undefined, "single-day session is omitted from multi-day shortSids map");

    // 3. UsageStore persists and reloads cutoff
    const uStore = new UsageStore(p, p.settings);
    const tmpStoreFile = path.join(env.vaultRoot, "usage.json");
    uStore.file = tmpStoreFile;
    uStore.cutoff = 4;
    uStore.days = { "2026_11_10": { out: 10 } };
    uStore.saveSync();
    const uReloaded = new UsageStore(p, p.settings);
    await uReloaded.load(tmpStoreFile);
    assert.equal(uReloaded.cutoff, 4);

    // 4. handleDayCutoffChanged queues _pendingCutoffRescan while a scan is in flight
    p._scanning = true;
    let rescanCalls = 0;
    p.scanNow = async () => { rescanCalls++; return { files: 0, days: 0 }; };
    p.syncJournalCutoff = () => { p.settings.dayCutoff = 6; };
    await handleDayCutoffChanged(p);
    assert.equal(p.settings.dayCutoff, 6);
    assert.equal(p._pendingCutoffRescan, true);
    assert.equal(rescanCalls, 0);
    p._scanning = false;
    await handleDayCutoffChanged(p);
    assert.equal(rescanCalls, 1);

    // 5. renderDayTimeline uses Nautilus Spiral's cutoff and supports custom non-builtin agents
    p.app.plugins = fallbackApp.plugins;
    p.settings.dayCutoff = 0;
    const box = new Element("div");
    const origDateNow = Date.now;
    Date.now = () => new Date(2026, 10, 11, 14, 0, 0, 0).getTime();
    try {
      renderDayTimeline(p, box, {
        segs: [[60, 120], [1320, 1380]],
        by: {
          claude: { wall: 60, segs: [[60, 120]] },
          custom_agent: { wall: 60, segs: [[1320, 1380]] },
        },
      });
    } finally {
      Date.now = origDateNow;
    }
    const lanes = box.all().filter((el) => el.classes.has("ad-day__lane"));
    assert.equal(lanes.length, 2, "renders both built-in and custom agent lanes");
    const tickTexts = box.all().filter((el) => el.classes.has("ad-day__ticks")).flatMap((el) => el.children.map((c) => c.text));
    const segTitles = box.all().filter((el) => el.classes.has("ad-day__seg")).map((el) => el.title);
    assert.equal(tickTexts[0], "5:00", `start tick uses Spiral cutoff=4 (${JSON.stringify(tickTexts)})`);
    assert.ok(segTitles.some((txt) => txt.includes("+1 ")), `post-midnight custom segment carries +1 prefix under Spiral cutoff=4 (${JSON.stringify(segTitles)})`);

    // 6. Unified cutoff SSOT E2E across resolveEffectiveDayCutoff, withEffectiveDayCutoff,
    //    client-bridge, recent-questions, menubar-state, view-charts, ai-records & DashboardView
    const {
      resolveEffectiveDayCutoff,
      withEffectiveDayCutoff,
      buildClientSnapshot,
      buildRecentQuestions,
      buildMenuBarState,
      renderSparkline,
      renderUsageBars,
      DashboardView,
      timelineSpanMeta,
    } = M;

    assert.equal(resolveEffectiveDayCutoff(fallbackApp, { dayCutoff: 0 }, 2), 4, "Spiral SSOT wins over standalone and settings");
    assert.equal(resolveEffectiveDayCutoff({}, { dayCutoff: 1 }, 2), 2, "standalone wins when Spiral absent");
    assert.equal(resolveEffectiveDayCutoff({}, { dayCutoff: 1 }, undefined), 1, "settings fallback when standalone absent");
    assert.equal(resolveEffectiveDayCutoff({}, { dayCutoff: 99 }, undefined), 0, "out-of-range defaults to 0");
    const baseCfgObj = { dayCutoff: 4, extra: 1 };
    assert.equal(withEffectiveDayCutoff(fallbackApp, baseCfgObj), baseCfgObj, "preserves object identity when cutoff already matches");
    const clonedCfgObj = withEffectiveDayCutoff(fallbackApp, { dayCutoff: 0, extra: 1 });
    assert.equal(clonedCfgObj.dayCutoff, 4);
    assert.equal(clonedCfgObj.extra, 1);

    p.settings.dayCutoff = 0;
    p._standaloneDayCutoff = 0;
    p.app.plugins = fallbackApp.plugins;
    const expectedSpiralToday = dayKey(Date.now(), { ...p.settings, dayCutoff: 4 });
    const clientSnap = buildClientSnapshot(p, { includeLive: false });
    assert.equal(clientSnap.dayCutoff, 4, "clientBridge snapshot prefers live Spiral cutoff");
    assert.equal(clientSnap.today, expectedSpiralToday, "clientBridge menubar today aligns to Spiral cutoff");

    const mbState = buildMenuBarState(p);
    assert.equal(mbState.today, expectedSpiralToday, "menubar state today aligns to Spiral cutoff");

    const dashLeaf = { view: null };
    const dashView = new DashboardView(dashLeaf, p);
    assert.equal(dashView.to, expectedSpiralToday.replace(/_/g, "-"), "DashboardView initial to date uses Spiral cutoff");

    p.store.range = (_n, cfg) => [
      { key: dayKey(Date.now(), cfg), wall: 30, by: { claude: { wall: 30 } } },
    ];
    const chartBox = new Element("div");
    renderSparkline(p, chartBox, "claude");
    renderUsageBars(p, chartBox);
    const barTitles = chartBox.all().map((el) => el.title).filter(Boolean);
    assert.ok(barTitles.some((ttl) => ttl.startsWith(expectedSpiralToday)), "Usage bars read 14d range under Spiral cutoff");

    const realNow = Date.now;
    const RealDate = Date;
    try {
      // Freeze time at 2026-11-12 03:30 local -> under dayCutoff=4, business day starts 2026-11-11 04:00
      const fixedNowMs = new RealDate(2026, 10, 12, 3, 30, 0, 0).getTime();
      const postMidnightPromptMs = new RealDate(2026, 10, 12, 1, 30, 0, 0).getTime();
      const beforeCutoffYesterdayMs = new RealDate(2026, 10, 11, 2, 0, 0, 0).getTime();
      Date.now = () => fixedNowMs;
      p.usage.meta.set("rq-sid", {
        sid: "rq-sid",
        agent: "claude",
        cwd: "/tmp/proj",
        lastAt: postMidnightPromptMs,
        rounds: [
          { at: beforeCutoffYesterdayMs, ask: "昨天未跨日提问" },
          { at: postMidnightPromptMs, ask: "同工作日凌晨提问" },
        ],
      });
      const rqs = await buildRecentQuestions(p, { days: 1 });
      const asks = rqs.map((x) => x.ask);
      assert.ok(asks.includes("同工作日凌晨提问"), "post-midnight prompt inside Spiral cutoff=4 window is included in 1-day recent questions");
      assert.equal(asks.includes("昨天未跨日提问"), false, "prompt before yesterday's 04:00 cutoff is excluded from 1-day recent questions");

      const spanSameBiz = timelineSpanMeta([
        { startedAt: new RealDate(2026, 10, 11, 23, 30, 0, 0).getTime() },
        { startedAt: postMidnightPromptMs },
      ], { dayCutoff: 4 });
      assert.equal(spanSameBiz.timed, true);
      assert.equal(spanSameBiz.dated, false, "23:30 and 01:30 share one business day under dayCutoff=4");
      const spanCrossBiz = timelineSpanMeta([
        { startedAt: postMidnightPromptMs },
        { startedAt: new RealDate(2026, 10, 12, 5, 0, 0, 0).getTime() },
      ], { dayCutoff: 4 });
      assert.equal(spanCrossBiz.dated, true, "01:30 and 05:00 split across 04:00 dayCutoff");
    } finally {
      Date.now = realNow;
    }
  } finally {
    env.cleanup();
  }
});

test("信箱原会话失效时保留草稿，即使只有一个候选也要先显式选择", async () => {
  const sid = "11111111-2222-4333-8444-555555555509";
  const note = `- TOREVIEW 核对 ^ad-x\n  - 🔗 [Codex](codex://threads/${sid})\n  - ❓ 核对吗？ ^ad-q-12345678`;
  const env = makeVaultEnv({ "daily.md": note });
  try {
    const p = makePlugin(env);
    const item = { path: "daily.md", blockId: "ad-x", agent: "codex", sid: "lost", question: "核对吗？", questionId: "ad-q-12345678" };
    p.settings.replyInbox = [item];
    const sent = [];
    p.delegator.continueSession = async session => sent.push(session.sid);
    const inbox = new M.ReplyInboxView({ containerEl: new Element() }, p);
    const card = new Element();
    inbox.row(card, item);
    const input = card.all().find(el => el.tag === "textarea");
    input.value = "确认";
    const send = card.all().find(el => el.text === "回答并继续");
    await send.onclick();
    assert.equal(inbox.drafts.get("daily.md#ad-q-12345678"), "确认");
    const select = card.all().find(el => el.tag === "select");
    assert.equal(select.value, "");
    await send.onclick();
    assert.equal(env.files.get("daily.md").text, note);
    assert.deepEqual(sent, []);
    select.value = select.children.find(el => el.text.includes(sid)).value;
    await send.onclick();
    assert.deepEqual(sent, [sid]);
    assert.equal(inbox.drafts.size, 0);
    assert.equal(p.settings.replyInbox.length, 0);
  } finally { env.cleanup(); }
});

test("多会话发送已写回答需明确选择，原问题删除后选择也不能发送", async () => {
  const a = "11111111-2222-4333-8444-555555555509", b = "22222222-2222-4333-8444-555555555509";
  const text = ["- TOREVIEW 核对 ^ad-x", ...[a,b].map(id => "  - 🔗 [Codex](codex://threads/" + id + ")"),
    "  - ❓ 核对吗？ ^ad-q-12345678", "  - ✍️ 答：确认 ^ad-a-12345678"].join("\n");
  const env = makeVaultEnv({ "daily.md": text });
  try {
    const p = makePlugin(env);
    const sent = [];
    p.delegator.continueSession = async session => sent.push(session.sid);
    for (const deleted of [true, false]) {
      shownMenus.length = 0;
      const file = env.files.get("daily.md");
      file.text = text;
      await p.submitWrittenReply("daily.md", null, { line: 0 });
      assert.deepEqual(sent, []);
      if (deleted) file.text = text.split("\n").slice(0, 3).join("\n");
      await shownMenus.at(-1).items.find(item => item.title.includes(a)).handler();
      assert.deepEqual(sent, deleted ? [] : [a]);
    }
  } finally { env.cleanup(); }
});
