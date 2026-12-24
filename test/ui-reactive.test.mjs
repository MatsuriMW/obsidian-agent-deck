import assert from "node:assert/strict";
import { test } from "node:test";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { AGENTS, AGENT_ORDER, DEFAULTS, deepMerge } from "../src/constants.js";
import {
  createMemoSelector,
  patchAttr,
  patchClass,
  patchStyleVar,
  patchText,
  reconcileKeyed,
} from "../src/core/ui-reactive.js";

function createRealDomMock(tag = "div", opts = {}, doc = null) {
  const classes = new Set(String(opts.cls || "").split(/\s+/).filter(Boolean));
  const attrs = new Map();
  const listeners = new Map();
  const styleProps = new Map();
  let textVal = opts.text ?? "";
  let valueVal = "";
  const node = {
    tagName: tag.toUpperCase(),
    childNodes: [],
    get children() { return this.childNodes; },
    get firstChild() { return this.childNodes[0] || null; },
    get firstElementChild() { return this.childNodes[0] || null; },
    get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; },
    parentNode: null,
    get isConnected() {
      let cur = this;
      while (cur.parentNode) cur = cur.parentNode;
      return cur === doc?.body || cur.tagName === "ROOT";
    },
    get nextSibling() {
      if (!this.parentNode) return null;
      const idx = this.parentNode.childNodes.indexOf(this);
      return idx >= 0 && idx + 1 < this.parentNode.childNodes.length ? this.parentNode.childNodes[idx + 1] : null;
    },
    dataset: {},
    attrs,
    insertBeforeCalls: 0,
    removeChildCalls: 0,
    style: {
      setProperty(k, v) { styleProps.set(k, String(v)); },
      getPropertyValue(k) { return styleProps.get(k) || ""; },
    },
    get textContent() { return textVal; },
    set textContent(v) { textVal = String(v ?? ""); },
    get value() { return valueVal; },
    set value(v) { valueVal = String(v ?? ""); },
    classList: {
      add(...names) { for (const n of names) if (n) classes.add(n); },
      remove(...names) { for (const n of names) classes.delete(n); },
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) { classes.delete(name); return false; }
          classes.add(name); return true;
        }
        if (force) classes.add(name); else classes.delete(name);
        return Boolean(force);
      },
      contains(name) { return classes.has(name); },
    },
    addClass(c) { for (const k of String(c).split(/\s+/).filter(Boolean)) classes.add(k); },
    removeClass(c) { for (const k of String(c).split(/\s+/).filter(Boolean)) classes.delete(k); },
    toggleClass(c, on) { return this.classList.toggle(c, on); },
    setAttr(k, v) { attrs.set(k, String(v)); if (k === "value") valueVal = String(v); },
    setAttribute(k, v) { this.setAttr(k, v); },
    getAttribute(k) { return attrs.has(k) ? attrs.get(k) : null; },
    removeAttribute(k) { attrs.delete(k); },
    setText(v) { textVal = String(v ?? ""); },
    focus() { if (doc) doc.activeElement = this; },
    appendChild(child) {
      if (child.parentNode && child.parentNode !== this) child.parentNode.removeChild(child);
      else if (child.parentNode === this) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) this.childNodes.splice(idx, 1);
      }
      child.parentNode = this;
      this.childNodes.push(child);
      return child;
    },
    insertBefore(child, ref) {
      this.insertBeforeCalls += 1;
      if (child.parentNode === this) {
        const idx = this.childNodes.indexOf(child);
        if (idx >= 0) this.childNodes.splice(idx, 1);
      } else if (child.parentNode) {
        child.parentNode.removeChild(child);
      }
      child.parentNode = this;
      if (!ref) {
        this.childNodes.push(child);
      } else {
        const refIdx = this.childNodes.indexOf(ref);
        if (refIdx >= 0) this.childNodes.splice(refIdx, 0, child);
        else this.childNodes.push(child);
      }
      return child;
    },
    removeChild(child) {
      this.removeChildCalls += 1;
      const idx = this.childNodes.indexOf(child);
      if (idx >= 0) this.childNodes.splice(idx, 1);
      child.parentNode = null;
      return child;
    },
    remove() { if (this.parentNode) this.parentNode.removeChild(this); },
    empty() {
      for (const c of this.childNodes) c.parentNode = null;
      this.childNodes.length = 0;
      textVal = "";
    },
    createEl(t, o = {}) {
      const child = createRealDomMock(t, o, doc);
      this.appendChild(child);
      return child;
    },
    createDiv(o = {}) { return this.createEl("div", o); },
    createSpan(o = {}) { return this.createEl("span", o); },
    addEventListener(ev, fn) { (listeners.get(ev) || listeners.set(ev, []).get(ev)).push(fn); },
    removeEventListener(ev, fn) { listeners.set(ev, (listeners.get(ev) || []).filter((x) => x !== fn)); },
    dispatch(ev, payload = {}) {
      for (const fn of listeners.get(ev) || []) fn({ target: this, ...payload });
    },
    all() { return [this, ...this.childNodes.flatMap((c) => c.all())]; },
    contains(target) { return Boolean(target && this.all().includes(target)); },
    querySelectorAll(sel) {
      if (sel.startsWith(".")) {
        const cls = sel.slice(1);
        return this.all().filter((n) => n !== this && n.classList.contains(cls));
      }
      return [];
    },
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
  };
  if (opts.attr) {
    for (const [k, v] of Object.entries(opts.attr)) node.setAttr(k, v);
  }
  return node;
}

const { AgentDeckView, DashboardView, ProjectWorkbenchModal, ConfirmSendModal } = await loadPluginBundle(`
  export { AgentDeckView } from "./src/ui/sidebar/view.js";
  export { DashboardView } from "./src/ui/review/review-view.js";
  export { ProjectWorkbenchModal } from "./src/ui/workbench/workbench-modal.js";
  export { ConfirmSendModal } from "./src/ui/modals/dialog.js";
`, {
  obsidianStub: "export class ItemView{constructor(l){Object.assign(this,l)}registerEvent(){}};export class FuzzySuggestModal{constructor(a){this.app=a}};export class Menu{};export class Modal{constructor(a){this.app=a;this.contentEl={};this.modalEl={}}};export class Notice{constructor(){}};export function setIcon(){};",
  extraStubs: {
    "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function setBroomIcon(){};export function stateIcon(){};",
    "src/core/lattice.js": "export function lattice(){};",
    "src/ui/editor/editor.js": 'export const SESSION_MIME="test";',
  },
});

test("createMemoSelector caches by scalar and array keys and supports invalidation", () => {
  let runs = 0;
  const select = createMemoSelector(
    (rows, filter) => {
      runs += 1;
      return rows.filter((r) => !filter || r.agent === filter).map((r) => r.sid);
    },
    (rows, filter, epoch) => [epoch, filter, rows.length],
  );
  const rows = [{ sid: "s1", agent: "claude" }, { sid: "s2", agent: "codex" }];
  const a = select(rows, "claude", 1);
  const b = select(rows, "claude", 1);
  assert.equal(a, b);
  assert.equal(runs, 1);

  select(rows, "codex", 1);
  assert.equal(runs, 2);

  select.invalidate();
  select(rows, "codex", 1);
  assert.equal(runs, 3);
});

test("reconcileKeyed preserves DOM node identity, minimizes moves, removes stale nodes, and supports minimal mocks", () => {
  const container = createRealDomMock("ROOT");
  let created = 0;
  let updated = 0;
  const removed = [];

  const run = (items) => reconcileKeyed(container, items, {
    keyOf: (it) => it.id,
    create: (it) => {
      created += 1;
      return container.createDiv({ cls: "item", text: `${it.id}:${it.v}` });
    },
    update: (el, it) => {
      updated += 1;
      patchText(el, `${it.id}:${it.v}`);
    },
    onRemove: (_el, k) => removed.push(k),
  });

  const n1 = run([{ id: "a", v: 1 }, { id: "b", v: 1 }, { id: "c", v: 1 }]);
  assert.equal(created, 3);
  assert.equal(container.insertBeforeCalls, 0);

  // Same keys, updated value: 0 new nodes, 0 moves, node identity identical.
  const n2 = run([{ id: "a", v: 1 }, { id: "b", v: 2 }, { id: "c", v: 1 }]);
  assert.equal(created, 3);
  assert.equal(updated, 3);
  assert.equal(container.insertBeforeCalls, 0);
  assert.equal(n2[0], n1[0]);
  assert.equal(n2[1], n1[1]);
  assert.equal(n2[1].textContent, "b:2");

  // Prepend new item "z" -> only 1 insertBefore move needed.
  container.insertBeforeCalls = 0;
  const n3 = run([{ id: "z", v: 9 }, { id: "a", v: 1 }, { id: "b", v: 2 }, { id: "c", v: 1 }]);
  assert.equal(created, 4);
  assert.equal(container.insertBeforeCalls, 1);
  assert.deepEqual(container.children.map((c) => c.textContent), ["z:9", "a:1", "b:2", "c:1"]);
  assert.equal(n3[1], n1[0]);

  // Remove "b" -> calls onRemove and removeChild cleanly.
  run([{ id: "z", v: 9 }, { id: "a", v: 1 }, { id: "c", v: 1 }]);
  assert.deepEqual(removed, ["b"]);
  assert.deepEqual(container.children.map((c) => c.textContent), ["z:9", "a:1", "c:1"]);

  // Minimal fallback mock without insertBefore/removeChild still works via empty()+create().
  let emptied = 0;
  const mini = {
    children: [],
    empty() { emptied += 1; this.children = []; },
    createDiv(o) { const c = { text: o.text }; this.children.push(c); return c; },
  };
  const m1 = reconcileKeyed(mini, [{ id: "x" }, { id: "y" }], {
    keyOf: (it) => it.id,
    create: (it) => mini.createDiv({ text: it.id }),
  });
  assert.equal(emptied, 1);
  assert.deepEqual(m1.map((x) => x.text), ["x", "y"]);

  // Patch helpers skip redundant writes.
  const el = createRealDomMock("div");
  assert.equal(patchText(el, "hello"), true);
  assert.equal(patchText(el, "hello"), false);
  assert.equal(patchClass(el, "is-on", true), true);
  assert.equal(patchClass(el, "is-on", true), false);
  assert.equal(patchAttr(el, "data-state", "run"), true);
  assert.equal(patchAttr(el, "data-state", "run"), false);
  assert.equal(patchAttr(el, "data-state", null), true);
  assert.equal(patchStyleVar(el, "--x", "1px"), true);
  assert.equal(patchStyleVar(el, "--x", "1px"), false);
});

test("AgentDeckView preserves search input focus, card DOM identity, and live updates across renders", async () => {
  const doc = { activeElement: null, body: createRealDomMock("body") };
  globalThis.document = doc;
  try {
    const now = Date.now();
    let liveRows = [
      { sid: "s-run", agent: "kimicode", state: "run", lastAt: now, title: "Alpha task", step: "editing", tokens: 120, cwd: "/proj/a" },
      { sid: "s-wait", agent: "hermes", state: "wait", lastAt: now - 5000, title: "Beta task", step: "", tokens: 40, cwd: "/proj/a" },
    ];
    let recentRows = [...liveRows];
    const settings = deepMerge(DEFAULTS, {
      ui: { nowGroupBy: "flat", recentDays: 7, agentCards: { order: [...AGENT_ORDER], hidden: [], pinned: [] } },
      updateLatestVersion: "9.9.9",
      updateLatestUrl: "https://example.com/release",
    });
    const plugin = {
      manifest: { version: "1.16.0" },
      views: new Set(),
      settings,
      jobs: {},
      usage: { subsOf: () => [] },
      store: {
        get: () => ({ wall: 12, out: 500, calls: 2, sessions: 2, prompts: 2, proj: { a: { min: 12 } }, by: {} }),
        range: () => [],
      },
      agentEnabled: () => true,
      isPrimary: () => false,
      liveSessions: () => liveRows,
      recentSessions: () => recentRows,
      acceptsItemDrag: () => false,
      saveSettings: async () => {},
      openSession: () => {},
      openConversation: () => {},
    };

    const contentEl = createRealDomMock("ROOT", {}, doc);
    doc.body.appendChild(contentEl);
    const leaf = {
      containerEl: { isShown: () => true },
      contentEl,
      app: { workspace: { on: () => ({}) } },
    };
    const view = new AgentDeckView(leaf, plugin);
    view.sparkline = () => {};
    view.app = leaf.app;
    await view.onOpen();

    const searchInput = contentEl.querySelector(".ad-search__input");
    assert.ok(searchInput, "search input renders on open");
    searchInput.focus();
    assert.equal(doc.activeElement, searchInput);

    const nowCards1 = contentEl.querySelector(".ad-nowlist").querySelectorAll(".ad-sess");
    assert.equal(nowCards1.length, 2);
    const firstCardNode = nowCards1[0];

    // Second render mutating card state/tokens & keeping search focused must reuse exact DOM nodes.
    liveRows = [
      { sid: "s-run", agent: "kimicode", state: "wait", lastAt: now + 1000, title: "Alpha task", step: "", tokens: 350, cwd: "/proj/a" },
      { sid: "s-wait", agent: "hermes", state: "wait", lastAt: now - 5000, title: "Beta task", step: "", tokens: 40, cwd: "/proj/a" },
    ];
    recentRows = [...liveRows];
    view.render();

    assert.equal(contentEl.querySelector(".ad-search__input"), searchInput, "search input DOM node identity survives render");
    assert.equal(doc.activeElement, searchInput, "search input keeps active focus across background renders");
    const nowCards2 = contentEl.querySelector(".ad-nowlist").querySelectorAll(".ad-sess");
    assert.equal(nowCards2[0], firstCardNode, "live session card DOM node is updated in place rather than recreated");
    assert.equal(firstCardNode.dataset.state, "wait");
    assert.ok(firstCardNode.classList.contains("is-wait"));
    assert.ok(!firstCardNode.classList.contains("is-live"));

    // Simulate IME composing during background render: composing must NOT freeze dashboard updates.
    searchInput.dispatch("compositionstart");
    liveRows = [
      { sid: "s-run", agent: "kimicode", state: "run", lastAt: now + 2000, title: "Alpha task", step: "running", tokens: 400, cwd: "/proj/a" },
      ...liveRows.slice(1),
    ];
    view.render();
    assert.equal(firstCardNode.dataset.state, "run", "background card updates even while search IME is composing");
    searchInput.dispatch("compositionend");

    // Switching into search mode & back preserves the header search input element.
    searchInput.value = "Beta";
    searchInput.oninput({ isComposing: false });
    assert.equal(contentEl.querySelector(".ad-search__input"), searchInput);
    assert.equal(contentEl.querySelector(".ad-sec--search").querySelectorAll(".ad-sess").length, 1);

    searchInput.onkeydown({ key: "Escape", preventDefault() {} });
    assert.equal(contentEl.querySelector(".ad-search__input"), searchInput);
    assert.ok(contentEl.querySelector(".ad-nowlist"));

    // Dismissing update banner clears banner slot cleanly.
    assert.ok(contentEl.querySelector(".ad-update-banner"));
    contentEl.querySelector(".ad-update-banner__dismiss").onclick();
    assert.equal(contentEl.querySelector(".ad-update-banner"), null);
  } finally {
    delete globalThis.document;
  }
});

test("DashboardView & ProjectWorkbenchModal preserve inputs, open records, and sibling subtask nodes across re-renders", async () => {
  const doc = { activeElement: null, body: createRealDomMock("body") };
  globalThis.document = doc;
  try {
    const settings = deepMerge(DEFAULTS, {});
    const todayIso = new Date().toISOString().slice(0, 10);
    const dashPlugin = { settings, views: new Set() };
    const dashRoot = createRealDomMock("ROOT", {}, doc);
    doc.body.appendChild(dashRoot);
    const dash = new DashboardView(
      { containerEl: { isShown: () => true }, contentEl: dashRoot, app: { workspace: { on: () => ({}) } } },
      dashPlugin,
    );
    dash.data = {
      rows: [
        { sid: "d1", agent: "kimicode", day: todayIso, title: "Row 1", tokens: 120, min: 10, wall: 10, turns: 1, projectName: "p1", reason: "cwd", sources: [] },
        { sid: "d2", agent: "hermes", day: todayIso, title: "Row 2", tokens: 240, min: 15, wall: 15, turns: 2, projectName: "p1", reason: "cwd", sources: [] },
      ],
      pages: [],
      unreadable: 0,
      securityAudit: null,
    };
    dash.paint();
    const dashSearch = dashRoot.querySelector(".ad-review__search");
    const firstRecord = dashRoot.querySelector(".ad-review__records-list").children[0];
    assert.ok(dashSearch && firstRecord);
    firstRecord.open = true;
    dashSearch.focus();

    dash.data.rows = [
      { sid: "d1", agent: "kimicode", day: todayIso, title: "Row 1", tokens: 300, min: 12, wall: 12, turns: 2, projectName: "p1", reason: "cwd", sources: [] },
      dash.data.rows[1],
    ];
    dash.paint();
    assert.equal(dashRoot.querySelector(".ad-review__search"), dashSearch, "dashboard search input preserves node identity");
    assert.equal(dashRoot.querySelector(".ad-review__records-list").children[0], firstRecord, "record <details> node reuses exact DOM instance");
    assert.equal(firstRecord.open, true, "record <details> preserves open state across paint");

    const wbRoot = createRealDomMock("ROOT", {}, doc);
    const modal = new ProjectWorkbenchModal(
      { workspace: { getActiveFile: () => null }, vault: {} },
      { settings, liveSessions: () => [], defaultTarget: () => "codex", vaultPath: "" },
      { projectName: "demo", goal: "Ship phase 4", cwd: "/tmp/demo" },
    );
    modal.contentEl = wbRoot;
    modal.modalEl = createRealDomMock("div");
    await modal.onOpen();

    const goalArea = wbRoot.querySelector(".ad-textarea");
    assert.ok(goalArea);
    goalArea.focus();
    const quickBtn = wbRoot.querySelector(".ad-wb-planbar").querySelectorAll(".ad-btn")[1];
    quickBtn.onclick();
    const firstTaskTitle = wbRoot.querySelectorAll(".ad-wb-task__title")[0];
    const secondTaskTitle = wbRoot.querySelectorAll(".ad-wb-task__title")[1];
    assert.ok(firstTaskTitle && secondTaskTitle);
    modal.render();
    assert.equal(wbRoot.querySelector(".ad-textarea"), goalArea, "workbench goal textarea survives render");
    assert.equal(wbRoot.querySelectorAll(".ad-wb-task__title")[0], firstTaskTitle, "workbench subtask 0 input reuses DOM node");
    assert.equal(wbRoot.querySelectorAll(".ad-wb-task__title")[1], secondTaskTitle, "workbench subtask 1 input reuses DOM node");
  } finally {
    delete globalThis.document;
  }
});

test("AgentDeckView filters 14-day usage legend by visible/enabled panel agents while preserving bar data", async () => {
  const doc = { activeElement: null, body: createRealDomMock("body") };
  globalThis.document = doc;
  try {
    const hidden = ["claude", "grokbot"];
    const disabled = new Set(["cursor"]);
    const dayRecord = {
      key: "2026_12_06",
      wall: 30,
      out: 500,
      calls: 3,
      sessions: 2,
      prompts: 2,
      proj: {},
      by: {
        claude: { wall: 10 },
        codex: { wall: 20 },
      },
    };
    const settings = deepMerge(DEFAULTS, {
      ui: { nowGroupBy: "flat", recentDays: 7, agentCards: { order: [...AGENT_ORDER], hidden: [...hidden], pinned: [] } },
    });
    const plugin = {
      manifest: { version: "1.18.1" },
      views: new Set(),
      settings,
      jobs: {},
      usage: { subsOf: () => [] },
      store: {
        get: () => dayRecord,
        range: () => [dayRecord],
      },
      agentEnabled: (id) => !disabled.has(id),
      isPrimary: () => false,
      liveSessions: () => [],
      recentSessions: () => [],
      acceptsItemDrag: () => false,
      saveSettings: async () => {},
      openSession: () => {},
      openConversation: () => {},
    };

    const contentEl = createRealDomMock("ROOT", {}, doc);
    doc.body.appendChild(contentEl);
    const leaf = {
      containerEl: { isShown: () => true },
      contentEl,
      app: { workspace: { on: () => ({}) } },
    };
    const view = new AgentDeckView(leaf, plugin);
    view.sparkline = () => {};
    view.app = leaf.app;
    await view.onOpen();

    const legendTexts = () => (contentEl.querySelector(".ad-legend")?.querySelectorAll(".ad-legend__item") || [])
      .map((el) => el.childNodes[1]?.textContent);
    const expected1 = AGENT_ORDER.filter((id) => !hidden.includes(id) && !disabled.has(id)).map((id) => AGENTS[id].short);
    assert.deepEqual(legendTexts(), expected1);
    assert.ok(!expected1.includes(AGENTS.claude.short));
    assert.ok(!expected1.includes(AGENTS.grokbot.short));
    assert.ok(!expected1.includes(AGENTS.cursor.short));
    assert.equal(contentEl.querySelectorAll(".ad-bar__seg").length, 2, "hidden agent bar segment is preserved");

    // Mutate agentCards.hidden and re-render: usageSig invalidates and updates legend immediately.
    settings.ui.agentCards.hidden = [...hidden, "codex"];
    view.render();
    const expected2 = AGENT_ORDER.filter((id) => !settings.ui.agentCards.hidden.includes(id) && !disabled.has(id))
      .map((id) => AGENTS[id].short);
    assert.deepEqual(legendTexts(), expected2);
    assert.ok(!expected2.includes(AGENTS.codex.short));
    assert.equal(contentEl.querySelectorAll(".ad-bar__seg").length, 2, "bar segments stay intact");

    // Hide every agent: omit empty .ad-legend.
    settings.ui.agentCards.hidden = [...AGENT_ORDER];
    view.render();
    assert.equal(contentEl.querySelector(".ad-legend"), null, "omits empty .ad-legend when all agents are hidden");
  } finally {
    delete globalThis.document;
  }
});

test("ConfirmSendModal persists confirmBeforeSend only after project validation passes and forwards switched agent to skillPreviewLoader", async () => {
  const doc = { activeElement: null, body: createRealDomMock("body") };
  globalThis.document = doc;
  try {
    let saved = 0;
    let sent = null;
    const previewCalls = [];
    const settings = deepMerge(DEFAULTS, {
      delegate: { confirmBeforeSend: true },
      projectFolders: {},
    });
    const plugin = {
      settings,
      vaultPath: "/tmp/vault-mock",
      agentEnabled: () => true,
      isPrimary: (id) => id === "claude" || id === "codex",
      saveSettings: async () => { saved += 1; },
    };
    const projectState = {
      cwd: "/nonexistent/agent-deck-missing-project-dir",
      selectedName: "",
      explicitVault: false,
      cwdError: "",
      projectConflict: null,
    };
    const contentEl = createRealDomMock("ROOT", {}, doc);
    doc.body.appendChild(contentEl);
    const modal = new ConfirmSendModal(
      { workspace: { getActiveFile: () => null } },
      {
        plugin,
        agent: "claude",
        text: "- TODO 测试任务",
        path: "日记.md",
        where: "model",
        projectState,
        skillPreviewLoader: (dest, ag) => {
          previewCalls.push([dest, ag]);
          return "";
        },
      },
      (...args) => { sent = args; },
    );
    modal.contentEl = contentEl;
    modal.modalEl = createRealDomMock("div");
    modal.close = () => {};
    modal.onOpen();

    // Check direct-send checkbox and try sending with invalid cwd -> must NOT persist confirmBeforeSend = false.
    const directCb = () => contentEl.querySelector(".ad-send__direct")?.children?.[0] || null;
    const cb = directCb();
    assert.ok(cb);
    cb.checked = true;
    cb.onchange();
    contentEl.querySelector(".ad-send__go").onclick();
    assert.equal(settings.delegate.confirmBeforeSend, true, "validation failure must not disable confirmBeforeSend");
    assert.equal(saved, 0, "validation failure must not call saveSettings");
    assert.equal(sent, null, "validation failure must not call onSend");
    // Checkbox state survives re-render on validation failure.
    assert.equal(directCb().checked, true);

    // Switching agent passes updated agent to skillPreviewLoader.
    previewCalls.length = 0;
    modal.agent = "codex";
    await modal.loadSkillPreview();
    assert.deepEqual(previewCalls, [[modal.destination, "codex"]]);

    // Clearing invalid cwd allows send and persists confirmBeforeSend = false.
    projectState.cwd = "";
    projectState.cwdError = "";
    contentEl.querySelector(".ad-send__go").onclick();
    assert.equal(settings.delegate.confirmBeforeSend, false, "valid send persists direct-send preference");
    assert.equal(saved, 1, "valid send saves settings once");
    assert.ok(sent, "valid send invokes onSend");
  } finally {
    delete globalThis.document;
  }
});
