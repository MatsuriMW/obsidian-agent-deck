// Comprehensive E2E test suite exercising all refactored Data Structure, Business Logic, UI & built artifact flows.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import Module, { createRequire } from "node:module";
import { execFileSync, spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");

// -------------------- Lightweight DOM / Obsidian / CM6 Harness --------------------
function matchSingleSelector(el, sel) {
  const direct = sel.startsWith(">") ? sel.slice(1) : sel;
  if (!direct) return false;
  const tagM = /^([a-z0-9_-]+)/i.exec(direct);
  if (tagM && el.tagName !== tagM[1].toUpperCase()) return false;
  const clsMatches = [...direct.matchAll(/\.([a-zA-Z0-9_-]+)/g)].map((m) => m[1]);
  if (clsMatches.some((c) => !el.classList.contains(c))) return false;
  const attrMatches = [...direct.matchAll(/\[([^\]=]+)(?:=['"]?([^'"\]]+)['"]?)?\]/g)];
  for (const [, k, v] of attrMatches) {
    const actual = k.startsWith("data-")
      ? el.dataset[k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase())]
      : (el.attrs[k] ?? (k === "draggable" ? String(Boolean(el.draggable)) : undefined));
    if (v === undefined ? actual === undefined : String(actual) !== v) return false;
  }
  return true;
}

function parseSimpleSelector(sel) {
  const parts = sel.trim().split(/,\s*/);
  return (el) => parts.some((part) => {
    const tokens = part.trim().replace(/\s*>\s*/g, " >").split(/\s+/);
    if (!matchSingleSelector(el, tokens[tokens.length - 1])) return false;
    let cur = el;
    for (let i = tokens.length - 2; i >= 0; i--) {
      const tok = tokens[i];
      const nextTok = tokens[i + 1];
      if (nextTok.startsWith(">")) {
        cur = cur.parentElement;
        if (!cur || !matchSingleSelector(cur, tok)) return false;
      } else {
        let p = cur.parentElement;
        while (p && !matchSingleSelector(p, tok)) p = p.parentElement;
        if (!p) return false;
        cur = p;
      }
    }
    return true;
  });
}

function createFakeStyle() {
  const map = new Map();
  return new Proxy({
    setProperty(k, v) { map.set(k, String(v)); },
    removeProperty(k) { map.delete(k); },
    getPropertyValue(k) { return map.get(k) || ""; },
  }, {
    get(target, prop) {
      if (prop in target) return target[prop];
      return map.get(String(prop)) || "";
    },
    set(_target, prop, value) {
      map.set(String(prop), String(value));
      return true;
    },
  });
}

class FakeElement {
  constructor(tag = "div", opts = {}, doc = null) {
    this.nodeName = String(tag).toUpperCase();
    this.tagName = this.nodeName;
    this.tag = String(tag).toLowerCase();
    this.ownerDocument = doc;
    this.parentNode = null;
    this.parentElement = null;
    this.children = [];
    this.childNodes = this.children;
    this.attrs = {};
    this.dataset = {};
    this.listeners = {};
    this.style = createFakeStyle();
    this._classes = new Set();
    this._text = "";
    this._value = "";
    this.checked = false;
    this.indeterminate = false;
    this.disabled = false;
    this.hidden = false;
    this.open = false;
    this.draggable = false;
    this.scrollTop = 0;
    this.scrollHeight = 400;
    this.clientHeight = 300;
    this.isConnected = true;
    this.canvasOps = [];
    this.classList = {
      add: (...xs) => { for (const x of xs) if (x) this._classes.add(x); },
      remove: (...xs) => { for (const x of xs) this._classes.delete(x); },
      contains: (x) => this._classes.has(x),
      toggle: (x, force) => {
        const on = force === undefined ? !this._classes.has(x) : Boolean(force);
        if (on) this._classes.add(x);
        else this._classes.delete(x);
        return on;
      },
    };
    if (opts.cls) this.className = opts.cls;
    if (opts.text !== undefined) this.textContent = String(opts.text);
    if (opts.type !== undefined) this.type = String(opts.type);
    if (opts.value !== undefined) this._value = String(opts.value);
    if (opts.href !== undefined) this.href = String(opts.href);
    if (opts.attr) {
      for (const [k, v] of Object.entries(opts.attr)) this.setAttribute(k, v);
    }
  }
  get className() { return [...this._classes].join(" "); }
  set className(val) {
    this._classes.clear();
    for (const c of String(val || "").split(/\s+/).filter(Boolean)) this._classes.add(c);
  }
  get textContent() { return this._text || this.children.map((c) => c.textContent).join(""); }
  set textContent(v) { this._text = String(v ?? ""); this.children.length = 0; }
  get value() {
    if (this.tagName === "SELECT" && !this._value && this.children.length) {
      const sel = this.children.find((c) => c.selected) || this.children[0];
      return sel?.value || "";
    }
    return this._value;
  }
  set value(v) { this._value = String(v ?? ""); }
  addClass(...xs) { this.classList.add(...xs); }
  removeClass(...xs) { this.classList.remove(...xs); }
  setText(v) { this.textContent = v; }
  setAttr(k, v) { this.setAttribute(k, v); }
  setAttribute(k, v) {
    const val = String(v);
    this.attrs[k] = val;
    if (k === "class") this.className = val;
    else if (k === "value") this._value = val;
    else if (k === "type") this.type = val;
    else if (k === "placeholder") this.placeholder = val;
    else if (k.startsWith("data-")) {
      const camel = k.slice(5).replace(/-([a-z])/g, (_, ch) => ch.toUpperCase());
      this.dataset[camel] = val;
    }
  }
  getAttribute(k) { return this.attrs[k] ?? null; }
  appendChild(child) {
    if (!child) return child;
    if (child.parentNode && child.parentNode !== this) {
      const idx = child.parentNode.children.indexOf(child);
      if (idx >= 0) child.parentNode.children.splice(idx, 1);
    }
    child.parentNode = this;
    child.parentElement = this;
    if (!this.children.includes(child)) this.children.push(child);
    return child;
  }
  insertBefore(node, ref) {
    if (!ref) return this.appendChild(node);
    const idx = this.children.indexOf(ref);
    if (idx < 0) return this.appendChild(node);
    node.parentNode = this;
    node.parentElement = this;
    this.children.splice(idx, 0, node);
    return node;
  }
  replaceChildren(...nodes) {
    this.children.length = 0;
    for (const n of nodes) this.appendChild(n);
  }
  empty() { this.children.length = 0; this._text = ""; }
  remove() {
    if (this.parentNode) {
      const idx = this.parentNode.children.indexOf(this);
      if (idx >= 0) this.parentNode.children.splice(idx, 1);
      this.parentNode = null;
      this.parentElement = null;
    }
    this.isConnected = false;
  }
  createEl(tag, opts = {}) { return this.appendChild(new FakeElement(tag, opts, this.ownerDocument)); }
  createDiv(opts = {}) { return this.createEl("div", opts); }
  createSpan(opts = {}) { return this.createEl("span", opts); }
  focus() { this.focused = true; if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  blur() { this.focused = false; }
  setSelectionRange() {}
  getBoundingClientRect() { return { top: 20, left: 20, right: 220, bottom: 80, width: 200, height: 60 }; }
  contains(other) { return this === other || this.children.some((c) => c.contains?.(other)); }
  closest(sel) {
    const match = parseSimpleSelector(sel);
    let cur = this;
    while (cur) {
      if (match(cur)) return cur;
      cur = cur.parentElement;
    }
    return null;
  }
  querySelectorAll(sel) {
    const match = parseSimpleSelector(sel);
    const out = [];
    const walk = (n) => {
      for (const c of n.children || []) {
        if (c instanceof FakeElement) {
          if (match(c)) out.push(c);
          walk(c);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  removeEventListener(ev, fn) {
    if (!this.listeners[ev]) return;
    this.listeners[ev] = this.listeners[ev].filter((f) => f !== fn);
  }
  dispatchEvent(evObj) {
    const ev = {
      preventDefault() {},
      stopPropagation() {},
      target: this,
      currentTarget: this,
      ...evObj,
    };
    const handler = this[`on${ev.type}`];
    if (typeof handler === "function") handler.call(this, ev);
    for (const fn of this.listeners[ev.type] || []) fn.call(this, ev);
  }
  click() { this.dispatchEvent({ type: "click" }); }
  getContext(kind) {
    if (kind !== "2d") return null;
    const ops = this.canvasOps;
    return {
      save() { ops.push("save"); },
      restore() { ops.push("restore"); },
      setTransform() {},
      translate() {},
      scale() {},
      fillRect(...a) { ops.push(["fillRect", ...a]); },
      strokeRect(...a) { ops.push(["strokeRect", ...a]); },
      beginPath() { ops.push("beginPath"); },
      closePath() { ops.push("closePath"); },
      moveTo() {},
      lineTo() {},
      quadraticCurveTo() {},
      arc(...a) { ops.push(["arc", ...a]); },
      fill() { ops.push("fill"); },
      stroke() { ops.push("stroke"); },
      setLineDash() {},
      fillText(txt) { ops.push(["fillText", txt]); },
      measureText(txt) { return { width: String(txt || "").length * 7 }; },
      createRadialGradient() { return { addColorStop() {} }; },
    };
  }
}

function createFakeDomEnv() {
  const doc = {
    activeElement: null,
    body: null,
    createElement(tag) { return new FakeElement(tag, {}, doc); },
    createElementNS(_ns, tag) { return new FakeElement(tag, {}, doc); },
    createTextNode(text) { return { nodeName: "#text", textContent: String(text || ""), splitText(i) { const tail = doc.createTextNode(this.textContent.slice(i)); this.textContent = this.textContent.slice(0, i); return tail; } }; },
    createTreeWalker() { return { currentNode: null, nextNode() { return false; } }; },
    addEventListener() {},
    removeEventListener() {},
  };
  doc.body = new FakeElement("body", {}, doc);
  const rafQueue = [];
  const win = {
    devicePixelRatio: 2,
    innerWidth: 1280,
    innerHeight: 800,
    matchMedia: () => ({ matches: false }),
    getComputedStyle: () => ({ rowGap: "6" }),
    requestAnimationFrame(fn) { rafQueue.push(fn); return rafQueue.length; },
    cancelAnimationFrame() {},
    clearInterval,
    setInterval,
    addEventListener() {},
    removeEventListener() {},
  };
  return {
    doc,
    win,
    flushRaf() {
      let guard = 0;
      while (rafQueue.length && guard++ < 10) {
        const batch = rafQueue.splice(0, rafQueue.length);
        for (const fn of batch) fn();
      }
    },
  };
}

// Disk-backed fake Obsidian Vault + Workspace wrapper for realistic E2E flows.
function createDiskVaultApp(vaultRoot) {
  const mkFile = (relPath) => ({
    path: relPath,
    basename: path.basename(relPath, ".md"),
    extension: path.extname(relPath).replace(/^\./, ""),
    parent: { path: path.dirname(relPath) === "." ? "" : path.dirname(relPath) },
    stat: (() => {
      try {
        const st = fs.statSync(path.join(vaultRoot, relPath));
        return { mtime: st.mtimeMs, ctime: st.ctimeMs || st.mtimeMs, size: st.size };
      } catch {
        return { mtime: Date.now(), ctime: Date.now(), size: 0 };
      }
    })(),
  });
  const walkMd = (dir = vaultRoot, out = []) => {
    if (!fs.existsSync(dir)) return out;
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      if (ent.name === ".obsidian" || ent.name === ".git") continue;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory()) walkMd(abs, out);
      else if (ent.name.endsWith(".md")) out.push(mkFile(path.relative(vaultRoot, abs).replace(/\\/g, "/")));
    }
    return out;
  };
  const openedLinks = [];
  const activeView = { file: null, editor: null };
  const layoutCbs = [];
  const app = {
    vault: {
      configDir: ".obsidian",
      adapter: { getBasePath: () => vaultRoot },
      getAbstractFileByPath(rel) {
        const clean = String(rel || "").replace(/^\/+|\/+$/g, "");
        if (!clean) return { path: "/", children: walkMd().map((f) => f) };
        const abs = path.join(vaultRoot, clean);
        if (!fs.existsSync(abs)) return null;
        if (fs.statSync(abs).isDirectory()) {
          const children = fs.readdirSync(abs, { withFileTypes: true }).map((e) =>
            e.isDirectory() ? { path: path.join(clean, e.name).replace(/\\/g, "/"), children: [] } : mkFile(path.join(clean, e.name).replace(/\\/g, "/")),
          );
          return { path: clean, children };
        }
        return mkFile(clean);
      },
      getMarkdownFiles: () => walkMd(),
      getFiles: () => walkMd(),
      async read(file) { return fs.readFileSync(path.join(vaultRoot, file.path || file), "utf8"); },
      async cachedRead(file) { return this.read(file); },
      async create(rel, data) {
        const abs = path.join(vaultRoot, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, data, "utf8");
        return mkFile(rel);
      },
      async modify(file, data) {
        const rel = file.path || file;
        const abs = path.join(vaultRoot, rel);
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.writeFileSync(abs, data, "utf8");
      },
      async process(file, fn) {
        const rel = file.path || file;
        const prev = await this.read(rel);
        const next = fn(prev);
        await this.modify(rel, next);
        return next;
      },
      async createFolder(rel) {
        fs.mkdirSync(path.join(vaultRoot, rel), { recursive: true });
      },
      async delete(file) {
        const abs = path.join(vaultRoot, file.path || file);
        if (fs.existsSync(abs)) fs.rmSync(abs, { recursive: true, force: true });
      },
      async rename(file, nextRel) {
        const src = path.join(vaultRoot, file.path);
        const dst = path.join(vaultRoot, nextRel);
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.renameSync(src, dst);
        file.path = nextRel;
      },
      on() {},
    },
    workspace: {
      on() {},
      onLayoutReady(fn) { layoutCbs.push(fn); },
      getActiveFile: () => activeView.file,
      getActiveViewOfType: () => (activeView.file ? activeView : null),
      iterateAllLeaves(fn) { if (activeView.file) fn({ view: activeView }); },
      getLeavesOfType: () => [],
      getRightLeaf: () => ({ setViewState: async () => {} }),
      async openLinkText(link) { openedLinks.push(link); },
      trigger() {},
    },
    fileManager: {
      async renameFile(file, nextPath) { return app.vault.rename(file, nextPath); },
    },
    metadataCache: {
      resolvedLinks: {},
      getFileCache(file) {
        const rel = file?.path || file;
        const abs = path.join(vaultRoot, rel);
        if (!fs.existsSync(abs)) return null;
        const txt = fs.readFileSync(abs, "utf8");
        const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(txt);
        if (!m) return { frontmatter: {} };
        const fm = {};
        for (const line of m[1].split(/\r?\n/)) {
          const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
          if (kv) fm[kv[1]] = kv[2].trim();
        }
        return { frontmatter: fm };
      },
      getFirstLinkpathDest(linkpath) {
        const clean = String(linkpath || "").replace(/\.md$/, "");
        return walkMd().find((f) => f.path.replace(/\.md$/, "") === clean || f.basename === clean) || null;
      },
    },
    plugins: { plugins: {}, manifests: {} },
    _activeView: activeView,
    _openedLinks: openedLinks,
    _layoutCbs: layoutCbs,
  };
  return app;
}

const E2E_OBSIDIAN_STUB = `
function elProxy(target, tag, opts = {}) {
  const el = new globalThis.__e2eDom.Element(tag || "div", opts, globalThis.document);
  return el;
}
export class App {}
export class Plugin {
  constructor(app, manifest) { this.app = app; this.manifest = manifest; this.cleanups = []; this._commands = []; this._views = {}; this._extensions = []; }
  register(fn) { this.cleanups.push(fn); }
  registerEvent(ref) { if (typeof ref === "function") this.register(ref); }
  registerDomEvent() {}
  registerEditorSuggest() {}
  registerView(type, factory) { this._views[type] = factory; }
  addRibbonIcon() {}
  addSettingTab(tab) { this._settingTab = tab; }
  registerEditorExtension(ext) { this._extensions.push(ext); }
  registerMarkdownPostProcessor(fn) { (this._postProcessors ||= []).push(fn); }
  addCommand(cmd) { this._commands.push(cmd); }
  registerObsidianProtocolHandler() {}
  registerInterval(id) { this.register(() => clearInterval(id)); }
}
export class Notice {
  constructor(msg, ms) { this.message = msg; this.duration = ms; (globalThis.__e2eNotices ||= []).push(msg); }
  hide() {}
}
export class MarkdownView {}
export class MarkdownRenderChild { constructor(el) { this.el = el; } }
export class Menu {
  constructor() { this.items = []; }
  addSeparator() { this.items.push({ separator: true }); return this; }
  addItem(fn) {
    const item = {
      setTitle(v) { this.title = v; return this; },
      setIcon(v) { this.icon = v; return this; },
      setSection(v) { this.section = v; return this; },
      setChecked(v) { this.checked = v; return this; },
      setDisabled(v) { this.disabled = v; return this; },
      setSubmenu() { const s = new Menu(); item.submenu = s; return s; },
      onClick(cb) { this.handler = cb; return this; },
    };
    fn(item);
    this.items.push(item);
    return this;
  }
  showAtMouseEvent() {}
  showAtPosition() {}
}
export class ItemView {
  constructor(leaf) { Object.assign(this, leaf); this.contentEl = elProxy(this, "div"); }
}
export class PluginSettingTab {
  constructor(app, plugin) { this.app = app; this.plugin = plugin; this.containerEl = elProxy(this, "div"); }
}
export class Modal {
  constructor(app) {
    this.app = app;
    this.contentEl = elProxy(this, "div");
    this.modalEl = elProxy(this, "div");
    this.scope = { register() {} };
  }
  open() { this.opened = true; return this.onOpen?.(); }
  close() { this.closed = true; return this.onClose?.(); }
}
export class Setting {}
export class FuzzySuggestModal extends Modal {}
export class EditorSuggest { constructor(app) { this.app = app; } }
export class Component { load() { return this; } unload() {} }
export class MarkdownRenderer {
  static async render(_app, md, el) { el.textContent = String(md || ""); }
}
export const editorInfoField = {};
export function setIcon(el) { if (el) el.dataset.icon = "1"; }
export async function requestUrl() { throw new Error("stub requestUrl"); }
`;

const E2E_CM_STUB = `
export const Decoration = {
  widget(s) { return { ...s, range(from, to) { return { ...s, from, to }; } }; },
  line(s) { return { ...s, range(from, to) { return { ...s, from, to }; } }; },
  mark(s) { return { ...s, range(from, to) { return { ...s, from, to }; } }; },
  replace(s) { return { ...s, range(from, to) { return { ...s, from, to }; } }; },
  set(ranges) { return ranges || []; },
  none: [],
};
export class WidgetType {}
export class ViewPlugin { static fromClass(c) { return c; } }
export class EditorView {
  static domEventHandlers(h) { return h; }
  static decorations = { from(f) { return f; } };
  static atomicRanges = { of: (f) => f };
}
export class RangeSetBuilder {
  constructor() { this.items = []; }
  add(from, to, val) { this.items.push({ from, to, val }); }
  finish() { return this.items; }
}
export class StateEffect { static define() { return { of(v) { return { is: (eff) => eff === this, value: v }; } }; } }
export class StateField { static define(spec) { return spec; } }
export class EditorState { static transactionFilter = { of: (fn) => fn }; }
export const Prec = { low: (x) => x, high: (x) => x, highest: (x) => x };
export function foldedRanges() { return { iter() {}, between() {} }; }
export const foldEffect = { of(v) { return { is: () => false, value: v }; } };
export const unfoldEffect = { of(v) { return { is: () => false, value: v }; } };
export function syntaxTree() { return { iterate() {}, resolveInner: () => null }; }
`;

function spawnJsonRpc(cmd, args, requests) {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    let outBuf = "";
    let errBuf = "";
    const responses = new Map();
    const pendingIds = new Set(requests.filter((r) => r.id != null).map((r) => r.id));
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error(`MCP timeout; got ${responses.size}/${pendingIds.size}; stderr=${errBuf}`));
    }, 8000);
    child.stderr.on("data", (d) => { errBuf += String(d); });
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.stdout.on("data", (chunk) => {
      outBuf += String(chunk);
      for (;;) {
        const nl = outBuf.indexOf("\n");
        if (nl < 0) break;
        const line = outBuf.slice(0, nl).trim();
        outBuf = outBuf.slice(nl + 1);
        if (!line) continue;
        const msg = JSON.parse(line);
        if (msg.id != null) {
          responses.set(msg.id, msg);
          if ([...pendingIds].every((id) => responses.has(id))) {
            clearTimeout(timer);
            try { child.stdin.end(); } catch {}
            resolve(responses);
          }
        }
      }
    });
    for (const r of requests) child.stdin.write(JSON.stringify({ jsonrpc: "2.0", ...r }) + "\n");
  });
}

// Install global DOM before loading bundles
const envDom = createFakeDomEnv();
globalThis.__e2eDom = { Element: FakeElement };
globalThis.document = envDom.doc;
globalThis.window = envDom.win;
globalThis.requestAnimationFrame = envDom.win.requestAnimationFrame;
globalThis.cancelAnimationFrame = envDom.win.cancelAnimationFrame;
globalThis.getComputedStyle = envDom.win.getComputedStyle;
globalThis.ResizeObserver = class { observe() {} disconnect() {} };

// ==================== FLOW 1: Built main.js & styles.css E2E ====================
test("E2E Flow 1: built main.js & styles.css load, initialize plugin API, commands, views, and unload cleanly", async () => {
  const vaultRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-e2e-main-"));
  const pluginDir = path.join(vaultRoot, ".obsidian", "plugins", "agent-deck");
  fs.mkdirSync(pluginDir, { recursive: true });
  const css = fs.readFileSync(path.join(ROOT, "styles.css"), "utf8");
  assert.ok(!/@import\s+/i.test(css), "built styles.css must inline all @imports");
  for (const selector of [".ad-board-wrap", ".ad-conversation", ".ad-workbench", ".ad-inbox", ".ad-settings .ad-dream-hub", ".ad-settings .ad-dream-recall"]) {
    assert.ok(css.includes(selector), `built styles.css includes ${selector}`);
  }

  const origLoad = Module._load;
  const stubs = {
    Element: FakeElement,
    app: null,
  };
  const makeObsRuntime = () => {
    const FakeE = FakeElement;
    return {
      App: class {},
      Plugin: class {
        constructor(a, m) { this.app = a; this.manifest = m; this.cleanups = []; this._commands = []; this._views = {}; this._extensions = []; }
        register(fn) { this.cleanups.push(fn); }
        registerEvent(ref) { if (typeof ref === "function") this.register(ref); }
        registerDomEvent() {}
        registerEditorSuggest() {}
        registerView(id, fn) { this._views[id] = fn; }
        addRibbonIcon() {}
        addSettingTab(tab) { this._settingTab = tab; }
        registerEditorExtension(ext) { this._extensions.push(ext); }
        registerMarkdownPostProcessor() {}
        addCommand(cmd) { this._commands.push(cmd); }
        registerObsidianProtocolHandler() {}
        registerInterval(id) { this.register(() => clearInterval(id)); }
      },
      Notice: class { constructor(m) { this.message = m; } hide() {} },
      MarkdownView: class {},
      MarkdownRenderChild: class { constructor(e) { this.el = e; } },
      Menu: class { addSeparator() { return this; } addItem() { return this; } showAtMouseEvent() {} showAtPosition() {} },
      ItemView: class { constructor(l) { Object.assign(this, l); this.contentEl = new FakeE("div", {}, envDom.doc); } },
      PluginSettingTab: class { constructor(a, p) { this.app = a; this.plugin = p; this.containerEl = new FakeE("div", {}, envDom.doc); } },
      Modal: class { constructor(a) { this.app = a; this.contentEl = new FakeE("div", {}, envDom.doc); this.modalEl = new FakeE("div", {}, envDom.doc); this.scope = { register() {} }; } open() {} close() {} },
      Setting: class {},
      FuzzySuggestModal: class {},
      EditorSuggest: class {},
      Component: class { load() { return this; } unload() {} },
      MarkdownRenderer: { async render() {} },
      editorInfoField: {},
      setIcon() {},
      requestUrl: async () => { throw new Error("stub"); },
    };
  };
  const makeCmRuntime = () => ({
    Decoration: { widget: (s) => s, line: (s) => s, mark: (s) => s, replace: (s) => s, set: (s) => s || [], none: [] },
    WidgetType: class {},
    ViewPlugin: { fromClass: (c) => c },
    EditorView: { domEventHandlers: (h) => h, decorations: { from: (f) => f }, atomicRanges: { of: (f) => f } },
    RangeSetBuilder: class { add() {} finish() { return []; } },
    StateEffect: { define: () => ({ of: (v) => ({ is: () => false, value: v }) }) },
    StateField: { define: (s) => s },
    EditorState: { transactionFilter: { of: (f) => f } },
    Prec: { low: (x) => x, high: (x) => x, highest: (x) => x },
    foldedRanges: () => ({ iter() {}, between() {} }),
    foldEffect: { of: (v) => ({ is: () => false, value: v }) },
    unfoldEffect: { of: (v) => ({ is: () => false, value: v }) },
    syntaxTree: () => ({ iterate() {}, resolveInner: () => null }),
  });

  Module._load = function (request, parent, isMain) {
    if (request === "obsidian") return makeObsRuntime();
    if (request.startsWith("@codemirror/")) return makeCmRuntime();
    return origLoad.apply(this, arguments);
  };
  try {
    const req = createRequire(import.meta.url);
    const tempMainCjs = path.join(vaultRoot, "main.cjs");
    fs.copyFileSync(path.join(ROOT, "main.js"), tempMainCjs);
    const mod = req(tempMainCjs);
    const AgentDeckPlugin = mod.default || mod;
    const app = createDiskVaultApp(vaultRoot);
    stubs.app = app;
    const manifest = { id: "agent-deck", version: "1.15.1", dir: `.obsidian/plugins/agent-deck` };
    const plugin = new AgentDeckPlugin(app, manifest);
    plugin.loadData = async () => ({ showMenuBar: false, importNautilus: false, updateCheck: false });
    plugin.saveData = async (data) => {
      fs.writeFileSync(path.join(pluginDir, "data.json"), JSON.stringify(data), "utf8");
    };
    await plugin.onload();
    assert.ok(plugin._commands.length >= 15, "registers expected Obsidian commands");
    assert.ok(plugin._views["agent-deck-view"], "registers sidebar view");
    assert.ok(plugin._views["agent-deck-memory-graph"], "registers memory graph view");
    assert.ok(plugin._views["agent-deck-reply-inbox"], "registers reply inbox view");
    assert.equal(plugin.api.version, 1, "exposes plugin API v1");
    assert.equal(typeof plugin.api.taskMention, "function");
    assert.equal(typeof plugin.api.aiRecordGroups, "function");
    assert.equal(typeof plugin.api.getSessions, "function");
    assert.ok(Array.isArray(plugin.api.getSessions()));
    const groups = plugin.api.aiRecordGroups("- DOING task ^ad-1\n  - 💬 reply <!-- ad-turn:s1:1 -->");
    assert.equal(groups.length, 1);

    await plugin.saveSettings();
    assert.ok(fs.existsSync(path.join(pluginDir, "data.json")), "saveSettings writes data.json cleanly");
    plugin.onunload();
    for (const fn of plugin.cleanups) fn();
  } finally {
    Module._load = origLoad;
    fs.rmSync(vaultRoot, { recursive: true, force: true });
  }
});

// ==================== FLOW 2: Built CLI, MCP Server & Client Codecs E2E ====================
test("E2E Flow 2: built memory-query CLI, memory-mcp stdio server, handshake & client config codecs work end-to-end", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-e2e-mcp-"));
  const vaultDir = path.join(tmp, "vault");
  const homeDir = path.join(tmp, "home");
  fs.mkdirSync(path.join(vaultDir, "Agent Deck", "记忆"), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, "日记"), { recursive: true });
  fs.mkdirSync(path.join(vaultDir, "秘密日记"), { recursive: true });
  fs.mkdirSync(homeDir, { recursive: true });

  fs.writeFileSync(path.join(vaultDir, "日记", "2026_12_02.md"), [
    "# 2026-12-02",
    "- TODO 设计重构 E2E 测试套件 ^task-1",
    "- DOING AI 自动任务 ^claude-1234567890",
    "  - 💬 第1轮：UNIQUE_AILOG_NOISE_999 <!-- ad-turn:s1:1 -->",
  ].join("\n"));
  fs.writeFileSync(path.join(vaultDir, "秘密日记", "private.md"), "---\nprivate: true\n---\n\nUNIQUE_SECRET_TOKEN_XYZ\n");
  fs.writeFileSync(path.join(vaultDir, "Agent Deck", "记忆", "m-active.md"), [
    "---",
    "id: mem-active-1",
    "kind: fact",
    "project: agent-deck",
    "status: active",
    "verified: true",
    "date: 2026-12-02",
    "---",
    "",
    "# UNIQUE_E2E_FACT_ALPHA",
    "",
    "UNIQUE_E2E_FACT_ALPHA：核心重构模块已通过全量回归。",
    "",
  ].join("\n"));
  fs.writeFileSync(path.join(vaultDir, "Agent Deck", "记忆", "m-proposed.md"), [
    "---",
    "id: mem-proposed-1",
    "kind: fact",
    "project: agent-deck",
    "status: proposed",
    "verified: false",
    "date: 2026-12-02",
    "---",
    "",
    "# UNIQUE_PROPOSED_FACT_BETA",
    "",
    "UNIQUE_PROPOSED_FACT_BETA：未经人工审阅不得进入默认检索。",
    "",
  ].join("\n"));

  try {
    const searchOut = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "memory-query.mjs"), "search", "UNIQUE_E2E_FACT_ALPHA", "--vault", vaultDir],
      { encoding: "utf8" },
    );
    assert.ok(searchOut.includes("UNIQUE_E2E_FACT_ALPHA"), "CLI returns verified active memory");
    assert.ok(!searchOut.includes("UNIQUE_PROPOSED_FACT_BETA"), "CLI isolates proposed memory");

    const secretOut = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "memory-query.mjs"), "vault-find", "UNIQUE_SECRET_TOKEN_XYZ", "--vault", vaultDir],
      { encoding: "utf8" },
    );
    assert.ok(!secretOut.includes("private.md"), "private: true note excluded from vault-find");

    const dailyOut = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "memory-query.mjs"), "vault-read", "日记/2026_12_02.md", "--vault", vaultDir],
      { encoding: "utf8" },
    );
    assert.ok(dailyOut.includes("设计重构 E2E 测试套件"), "vault-read reads handwritten task");
    assert.ok(!dailyOut.includes("UNIQUE_AILOG_NOISE_999"), "vault-read strips AI log subtree");

    const statsOut = execFileSync(
      process.execPath,
      [path.join(ROOT, "scripts", "memory-query.mjs"), "stats", "--vault", vaultDir],
      { encoding: "utf8" },
    );
    assert.ok(statsOut.includes("1 条") || statsOut.includes("记忆"), "stats reports library summary");

    // MCP handshake verifier from refactored mcp-handshake.js
    const { verifyMcpHandshake, installMcpClient, listMcpClients, uninstallMcpClient } = await import("../src/context-core/mcp-clients.js");
    const mcpScript = path.join(ROOT, "scripts", "memory-mcp.mjs");
    const hs = verifyMcpHandshake({ mcpScript, vaultPath: vaultDir, allowWrite: true });
    assert.equal(hs.ok, true, `handshake ok (${hs.error})`);
    assert.ok(hs.toolNames.includes("memory_propose"));
    assert.ok(hs.toolNames.includes("vault_find"));

    // Live stdio JSON-RPC call flow
    const res = await spawnJsonRpc(process.execPath, [mcpScript, "--vault", vaultDir, "--allow-write"], [
      { id: 1, method: "initialize", params: { protocolVersion: "2024-11-05", clientInfo: { name: "e2e", version: "1" }, capabilities: {} } },
      { method: "notifications/initialized" },
      { id: 2, method: "tools/list", params: {} },
      { id: 3, method: "tools/call", params: { name: "memory_search", arguments: { query: "UNIQUE_E2E_FACT_ALPHA" } } },
      { id: 4, method: "tools/call", params: { name: "memory_propose", arguments: { kind: "fact", title: "MCP Proposed Title", text: "MCP_PROPOSED_UNIQUE_GAMMA", project: "agent-deck" } } },
      { id: 5, method: "tools/call", params: { name: "memory_search", arguments: { query: "MCP_PROPOSED_UNIQUE_GAMMA" } } },
    ]);
    assert.equal(res.get(2).result.tools.some((t) => t.name === "memory_propose"), true);
    const q1 = JSON.stringify(res.get(3).result);
    assert.ok(q1.includes("UNIQUE_E2E_FACT_ALPHA"));
    const propRes = JSON.stringify(res.get(4).result);
    assert.ok(propRes.includes("proposed") || propRes.includes("MCP"));
    const qAfterProp = JSON.stringify(res.get(5).result);
    assert.ok(qAfterProp.includes("没有匹配") && !qAfterProp.includes("MCP Proposed Title"), "proposed memory via MCP remains excluded from default retrieval");

    // Client config codecs round-trip (JSON + TOML + OpenCode + DSH YAML)
    for (const id of ["claude-code", "codex", "opencode", "dsh-acp"]) {
      installMcpClient(id, { vaultPath: vaultDir, mcpScript, allowWrite: true, homeDir, backup: false });
      const detected = listMcpClients({ vaultPath: vaultDir, mcpScript, allowWrite: true, homeDir }).find((c) => c.id === id);
      assert.equal(detected.installed, true, `${id} installed`);
      assert.equal(detected.status, "connected", `${id} connected`);
      const removed = uninstallMcpClient(id, { homeDir, backup: false });
      assert.equal(removed.removed, true, `${id} uninstalled`);
      const after = listMcpClients({ vaultPath: vaultDir, mcpScript, allowWrite: true, homeDir }).find((c) => c.id === id);
      assert.equal(after.installed, false, `${id} clean after uninstall`);
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ==================== FLOW 3: Dream Lifecycle & Workspace Commands E2E ====================
test("E2E Flow 3: Dream extraction, state transitions, anchoring, archiving & workspace commands work end-to-end", async () => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-e2e-dream-"));
  try {
    const app = createDiskVaultApp(vaultDir);
    await app.vault.create("日记/2026_12_02.md", [
      "# 2026-12-02",
      "- TODO 发布重构检查：跑通 npm run lint 和全量测试",
      "  - 手写关键备注：发布前绝不跳过 eval-context 检查",
    ].join("\n"));

    const { Dreaming, workspaceCommandsMod } = await (async () => {
      const bundle = await loadPluginBundle(`
        export { Dreaming } from "./src/dream.js";
        export * as dreamParser from "./src/dream-parser.js";
        export * as dreamStore from "./src/dream-store.js";
        export * as dreamMaint from "./src/dream-maintenance.js";
        export * as workspaceCmds from "./src/workspace-commands.js";
      `, { obsidianStub: E2E_OBSIDIAN_STUB, cmStub: E2E_CM_STUB });
      return { Dreaming: bundle.Dreaming, workspaceCommandsMod: bundle };
    })();

    const plugin = {
      app,
      settings: {
        dayCutoff: 4,
        journalFolder: "日记",
        journalFormat: "YYYY_MM_DD",
        taskBoardFiles: {},
        taskBoardViews: {},
        dream: {
          store: "files",
          dir: "Agent Deck/记忆",
          path: "Agent Deck/长期记忆.md",
          autoAnchor: true,
          autoArchive: true,
          archiveAfterDays: 0,
          share: { enabled: false },
          coverage: {},
        },
        delegate: { excludedDirs: [] },
        projectFolders: { "agent-deck": ROOT },
      },
      async saveSettings() {},
      notice() {},
      async writeVaultFile(p, content) {
        const f = app.vault.getAbstractFileByPath(p);
        if (f) await app.vault.modify(f, content);
        else await app.vault.create(p, content);
      },
    };

    const dream = new Dreaming(plugin);
    plugin.dreaming = dream;
    await app.vault.create("Agent Deck/记忆/索引.md", "# 记忆索引\n");

    // 1. Write & verify entry + ensure source anchor + state transition + archive/restore
    const writtenPath = await workspaceCommandsMod.dreamStore.writeDreamEntry(dream, {
      id: "mem-e2e-01",
      kind: "lesson",
      title: "发布前必须跑 eval",
      text: "发布前绝不跳过 eval-context 检查",
      project: "agent-deck",
      verified: false,
      date: "2026-12-02",
    }, ["[[日记/2026_12_02]]（用户日志，第 3—3 行）；原文：发布前绝不跳过 eval-context 检查"], "有效");
    assert.ok(String(writtenPath).endsWith(".md"));

    const anchored = await workspaceCommandsMod.dreamMaint.runEnsureSourceAnchors(dream, { write: true });
    assert.ok(anchored.updated >= 1 || anchored.anchored >= 1 || anchored.checked >= 1);
    const noteAfterAnchor = fs.readFileSync(path.join(vaultDir, "日记/2026_12_02.md"), "utf8");
    assert.ok(/\^mem-[a-z0-9]+/i.test(noteAfterAnchor), "source note contains persisted ^mem-* anchor");

    await workspaceCommandsMod.dreamStore.setDreamEntryState(dream, writtenPath, "有效");
    let entries = await workspaceCommandsMod.dreamStore.loadDreamEntries(dream);
    assert.equal(entries.find((e) => e.id === "mem-e2e-01").verified, true);

    await workspaceCommandsMod.dreamStore.setDreamEntryState(dream, writtenPath, "已拒绝");
    const archRes = await workspaceCommandsMod.dreamStore.archiveDeprecatedDreamEntries(dream, { days: 0, dryRun: false });
    assert.equal(archRes.archived, 1, "archives rejected memory when archiveAfterDays=0");

    const restored = await workspaceCommandsMod.dreamStore.restoreArchivedDreamEntry(dream, archRes.paths[0], { reactivate: true });
    assert.equal(restored.restored, true, "restores archived memory back to active");

    const verified = await workspaceCommandsMod.dreamMaint.runVerifySources(dream, { write: true });
    assert.ok(verified.checked >= 1, "source verification inspects restored entry");

    const audit = await workspaceCommandsMod.dreamMaint.runAudit(dream);
    assert.equal(audit.entries.length, 1);

    // Exercise callJsonModelWithRetry + parseMemories + rewriteDreamSources
    let retryCalls = 0;
    const sourcesMap = new Map([["s1", { id: "s1", path: "日记/2026_12_02.md", kind: "user", text: "发布前绝不跳过 eval-context 检查" }]]);
    const parsedMem = await workspaceCommandsMod.dreamParser.callJsonModelWithRetry(
      async () => (++retryCalls === 1 ? "not-json" : JSON.stringify({ memories: [{ kind: "lesson", text: "每次改动必须跑 eval", sources: ["s1"], quotes: [{ source: "s1", text: "发布前绝不跳过 eval-context 检查" }] }] })),
      "prompt",
      {},
      { buildFixPrompt: () => "fix", parse: (raw) => workspaceCommandsMod.dreamParser.parseMemories(raw, sourcesMap) },
    );
    assert.equal(retryCalls, 2);
    assert.equal(parsedMem.length, 1);
    const rewritten = await workspaceCommandsMod.dreamMaint.rewriteDreamSources(dream, writtenPath, ["[[日记/2026_12_02]]（用户日志，第 3—3 行）；原文：发布前绝不跳过 eval-context 检查"]);
    assert.equal(rewritten, true);

    // 2. Workspace commands: toggleBoardFile & refreshWorkbenchNote
    app._activeView.file = app.vault.getAbstractFileByPath("日记/2026_12_02.md");
    workspaceCommandsMod.workspaceCmds.toggleBoardFile(plugin);
    assert.equal(plugin.settings.taskBoardFiles["日记/2026_12_02.md"], true);
    await workspaceCommandsMod.workspaceCmds.refreshWorkbenchNote(plugin);
    assert.ok(fs.existsSync(path.join(vaultDir, "Agent Deck", "工作台.md")), "workbench index note created on disk");
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

// ==================== FLOW 4: Staged Queue, Note Tree Ops, Journal Archive/Reopen & Export ====================
test("E2E Flow 4: staged-queue controller, note tree ops, journal DONE/reopen & HTML task export stay lossless", async () => {
  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-e2e-note-"));
  try {
    const mod = await loadPluginBundle(`
      export * from "./src/staged-queue-controller.js";
      export { mergeTaskLines, nestTaskLines } from "./src/note-delegation.js";
      export { markRecordDone, reopenArchivedRecord, nestTask } from "./src/journal.js";
      export { setTaskLineStatus } from "./src/task-status.js";
      export { extractTaskBlock, buildTaskViewHtmlDocument } from "./src/task-export.js";
      export { TASK_EXPORT_STYLE } from "./src/task-export-style.js";
    `, { obsidianStub: E2E_OBSIDIAN_STUB, cmStub: E2E_CM_STUB });

    const notePath = "日记/2026_12_02.md";
    let noteContent = [
      "- TODO 主任务标题 @claude ^ad-main-1",
      "  - 手写前置说明",
      "  - ```js",
      "    const keepCode = '^ad-inside-fence';",
      "    ```",
      "  - 💬 第1轮：已完成底座拆分 <!-- ad-turn:s1:1 -->",
      "  - 🔗 [Claude](obsidian://agent-deck?agent=claude&sid=s1)",
      "- TODO 待合并子任务 ^ad-sub-2",
      "  - 💬 子任务结论 <!-- ad-turn:s2:1 -->",
    ].join("\n");
    fs.mkdirSync(path.join(vaultDir, "日记"), { recursive: true });
    fs.writeFileSync(path.join(vaultDir, notePath), noteContent, "utf8");

    const app = createDiskVaultApp(vaultDir);
    const posToOffset = (txt, pos) => {
      if (typeof pos === "number") return pos;
      const ls = txt.split("\n");
      let off = 0;
      for (let i = 0; i < Math.min(pos.line, ls.length); i++) off += ls[i].length + 1;
      return off + Math.min(pos.ch || 0, (ls[pos.line] || "").length);
    };
    const mockEditor = {
      getValue: () => noteContent,
      getCursor: () => ({ line: 0, ch: 0 }),
      transaction({ changes }) {
        for (const ch of changes || []) {
          const from = posToOffset(noteContent, ch.from);
          const to = posToOffset(noteContent, ch.to);
          const ins = ch.text ?? ch.insert ?? "";
          noteContent = noteContent.slice(0, from) + ins + noteContent.slice(to);
          fs.writeFileSync(path.join(vaultDir, notePath), noteContent, "utf8");
        }
      },
    };
    app._activeView.file = app.vault.getAbstractFileByPath(notePath);
    app._activeView.editor = mockEditor;
    Object.setPrototypeOf(app._activeView, (await import("obsidian").catch(() => ({ MarkdownView: Object }))).MarkdownView || Object);

    const plugin = {
      app,
      settings: { dayCutoff: 4, journalFolder: "日记", journalFormat: "YYYY_MM_DD", autoLogState: {}, delegate: {} },
      jobs: {},
      async saveSettings() {},
      async readNote(p) { return fs.readFileSync(path.join(vaultDir, p), "utf8"); },
      async writeNote(p, txt) { fs.writeFileSync(path.join(vaultDir, p), txt, "utf8"); },
      refreshUI() {},
      notice() {},
      sourceViewForPath: () => app._activeView,
      viewForPath: () => app._activeView,
      journalSync: { run: async () => {} },
    };

    // Mark line 0 as todo4AI -> refresh staged queue -> verify extraction
    const marked = await mod.markTaskAsTodo4Ai(plugin, notePath, 0);
    assert.equal(marked, true);
    assert.match(noteContent.split("\n")[0], /^- todo4AI\b/);
    const staged = await mod.refreshStagedQueue(plugin, { force: true });
    assert.equal(staged.length, 1);

    // Nest task at line 7 under line 0 using journal.nestTask + test markRecordDone / reopenArchivedRecord
    const { text: nestedText } = mod.nestTask(noteContent, 7, 0);
    assert.ok(nestedText.includes("  - TODO 待合并子任务"), "nestTask indents child under parent task");
    const rec = { key: "k1", status: "doing", lastAtMs: Date.now() };
    mod.markRecordDone(rec, { archived: true });
    assert.equal(rec.status, "done");
    assert.equal(rec.archivedDone, true);
    mod.reopenArchivedRecord(rec, "DOING");
    assert.equal(rec.status, "doing");
    assert.equal(rec.archivedDone, undefined);

    const linesArr = nestedText.split("\n");
    linesArr[0] = mod.setTaskLineStatus(linesArr[0], "DONE");
    assert.match(linesArr[0], /^- DONE\b/);
    linesArr[0] = mod.setTaskLineStatus(linesArr[0], "DOING");
    const finalNote = linesArr.join("\n");
    assert.ok(finalNote.includes("const keepCode = '^ad-inside-fence';"), "code fence untouched across transitions");

    const extracted = mod.extractTaskBlock(finalNote, 0, notePath, plugin);
    assert.ok(extracted, "extracts task block for export");
    const html = mod.buildTaskViewHtmlDocument(extracted, notePath, { viewMode: "table" });
    assert.ok(html.includes(mod.TASK_EXPORT_STYLE.slice(0, 60)), "embeds extracted TASK_EXPORT_STYLE CSS");
    assert.ok(!html.includes("^ad-main-1"), "strips internal plugin block IDs from exported HTML");
    assert.ok(html.includes("^ad-inside-fence"), "preserves code inside fenced block");
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});

// ==================== FLOW 5: Adapters, SQLite Drivers, Ingestion & Usage Cache E2E ====================
test("E2E Flow 5: MiniMax & T3 Code SQLite adapters + AgentUsage/UsageStore/cache round-trip", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-e2e-usage-"));
  try {
    const minimaxDb = path.join(tmp, "minimax.sqlite");
    const mm = new DatabaseSync(minimaxDb);
    mm.exec(`
      CREATE TABLE local_runtime_projects (project_id TEXT PRIMARY KEY, workspace_dir TEXT);
      CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY, title TEXT, workspace_dir TEXT, project_workspace_dir TEXT, project_id TEXT, parent_session_id TEXT, runtime TEXT, session_type TEXT, status TEXT, archived INTEGER, created_at_ms INTEGER, updated_at_ms INTEGER, error_message TEXT, visibility TEXT);
      CREATE TABLE local_runtime_message_rows (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, payload_json TEXT, created_at_ms INTEGER);
      CREATE TABLE local_runtime_token_usage (id INTEGER PRIMARY KEY, session_id TEXT, model TEXT, output_tokens INTEGER, input_tokens INTEGER, cache_write_tokens INTEGER, cache_read_tokens INTEGER, ts INTEGER);
    `);
    const now = Date.now();
    mm.prepare("INSERT INTO local_runtime_sessions VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)").run(
      "mm-sess-1", "Refactor SQLite adapter", "/tmp/proj", "", "", "", "acp", "chat", "idle", 0, now - 120000, now, "", "visible",
    );
    mm.prepare("INSERT INTO local_runtime_message_rows (session_id, role, payload_json, created_at_ms) VALUES (?,?,?,?)").run(
      "mm-sess-1", "user", JSON.stringify({ msg_content: "Clean up adapters" }), now - 110000,
    );
    mm.prepare("INSERT INTO local_runtime_message_rows (session_id, role, payload_json, created_at_ms) VALUES (?,?,?,?)").run(
      "mm-sess-1", "assistant", JSON.stringify({ msg_content: "Extracted sqlite-session-helpers" }), now - 5000,
    );
    mm.prepare("INSERT INTO local_runtime_token_usage (session_id, model, output_tokens, input_tokens, cache_write_tokens, cache_read_tokens, ts) VALUES (?,?,?,?,?,?,?)").run(
      "mm-sess-1", "MiniMax-M1", 420, 1000, 100, 300, now - 4000,
    );
    mm.close();

    const t3Db = path.join(tmp, "t3.sqlite");
    const t3 = new DatabaseSync(t3Db);
    t3.exec(`
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, model TEXT, status TEXT, archived_at TEXT, created_at TEXT, updated_at TEXT, deleted_at TEXT);
      CREATE TABLE orchestration_v2_projection_provider_threads (thread_id TEXT, provider_session_id TEXT);
    `);
    t3.prepare("INSERT INTO orchestration_v2_projection_threads VALUES (?,?,?,?,?,?,?,?,?)").run(
      "t3-thread-1", "E2E T3 Thread", "/tmp/proj", "gpt-5", "running", null, new Date(now - 60000).toISOString(), new Date(now).toISOString(), null,
    );
    t3.prepare("INSERT INTO orchestration_v2_projection_provider_threads VALUES (?,?)").run("t3-thread-1", "codex-underlying-1");
    t3.close();

    const { minimaxSessions } = await import("../src/adapters/minimax-sessions.js");
    const { t3CodeDelegatedSids } = await import("../src/adapters/t3code-sessions.js");
    const mmList = await minimaxSessions(minimaxDb, now - 3600000, new Set());
    assert.equal(mmList.length, 1);
    assert.equal(mmList[0].sid, "mm-sess-1");
    assert.equal(mmList[0].app, "acp");
    assert.equal(mmList[0].out, 420);

    const delegated = await t3CodeDelegatedSids(t3Db);
    assert.equal(delegated.get("codex-underlying-1"), "t3-thread-1");

    // Hook session state pack/unpack + UsageStore save & reload round-trip
    const { packCursorState, unpackCursorState } = await import("../src/adapters/cursor-sessions.js");
    const packed = packCursorState({
      seenEvents: new Set(["e1"]),
      openTools: new Map([["t1", { name: "Bash" }]]),
      closedTools: new Set(["t0"]),
      transcript: "cursor-ok",
    });
    const unpacked = unpackCursorState(packed);
    assert.equal(unpacked.seenEvents.has("e1"), true);
    assert.equal(unpacked.transcript, "cursor-ok");

    const { UsageStore } = await import("../src/usage-store.js");
    const storeFile = path.join(tmp, "usage.json");
    const uStore = new UsageStore({ settings: {} }, {});
    await uStore.load(storeFile);
    uStore.days["2026_12_02"] = { wall: 30, segs: [[600, 630]], by: { claude: { wall: 30, out: 1200 } }, proj: {} };
    await uStore.save();
    const uStore2 = new UsageStore({ settings: {} }, {});
    await uStore2.load(storeFile);
    assert.equal(uStore2.days["2026_12_02"].wall, 30);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

// ==================== FLOW 6: Fractal Board DOM, Record Display Views, Editor Drag Bridge & Waves ====================
test("E2E Flow 6: FractalBoard DOM, RecordDisplay views, Editor drag bridge & workbench waves execute end-to-end", async () => {
  const bundle = await loadPluginBundle(`
    export { taskBoardExtension } from "./src/fractal-board.js";
    export { buildTaskBoardModel, extractTaskBoardGroups } from "./src/project-workbench.js";
    export { aiRecordDisplayExtension, renderAIRecords } from "./src/record-display.js";
    export { SESSION_MIME, ITEM_MIME, dndHandlers, GripWidget } from "./src/editor-drag-bridge.js";
    export { createWorkbenchWave, syncWaveWithState } from "./src/project-workbench.js";
    export * as waves from "./src/workbench-waves.js";
  `, { obsidianStub: E2E_OBSIDIAN_STUB, cmStub: E2E_CM_STUB });

  // 1. FractalBoard widget render + quick-add + checkbox bulk bar + pin/column toggle
  const boardNote = [
    "- DOING 看板母任务 ^ad-root",
    "  - TODO 子任务 A @claude ^ad-c1",
    "  - DOING 子任务 B @codex ^ad-c2",
    "  - DONE 子任务 C ^ad-c3",
  ].join("\n");
  let dispatchEffects = [];
  const docLines = boardNote.split("\n");
  const mockState = {
    doc: {
      length: boardNote.length,
      lines: docLines.length,
      toString: () => boardNote,
      line(n) {
        let from = 0;
        for (let i = 0; i < n - 1; i++) from += docLines[i].length + 1;
        return { from, to: from + docLines[n - 1].length, text: docLines[n - 1], number: n };
      },
      lineAt(pos) {
        let cur = 0;
        for (let i = 0; i < docLines.length; i++) {
          const end = cur + docLines[i].length;
          if (pos <= end || i === docLines.length - 1) return { from: cur, to: end, text: docLines[i], number: i + 1 };
          cur = end + 1;
        }
        return { from: 0, to: 0, text: docLines[0], number: 1 };
      },
    },
    field: () => ({ file: { path: "日记/2026_12_02.md" } }),
    selection: { main: { empty: true, head: 0, from: 0 } },
  };
  const addedCards = [];
  const plugin = {
    editorInfoField: {},
    settings: {
      taskBoardViews: { "ad-root": "board" },
      taskBoardPins: {},
      workbenchWaves: {},
      delegate: { claude: { enabled: true }, codex: { enabled: true } },
      aiRecordDisplay: "expanded",
      aiRecordViews: { "ad-root": "table" },
    },
    agentEnabled: (id) => id === "claude" || id === "codex",
    defaultTarget: () => "claude",
    liveSessions: () => [],
    saveSettings: async () => {},
    refreshUI() {},
    notice() {},
    readNote: async () => boardNote,
    updateNote: async () => {},
  };
  plugin.openProjectWorkbench = () => addedCards.push("workbench");
  const field = bundle.taskBoardExtension(plugin, null);
  const { decorations } = field.create(mockState);
  const boardWidget = decorations.find((w) => typeof w.widget?.toDOM === "function" && w.block)?.widget;
  assert.ok(boardWidget, "fractal-board builds TaskBoardWidget");
  boardWidget.addCard = async (title) => { addedCards.push(title); };

  const fakeView = {
    dom: { ownerDocument: envDom.doc },
    state: mockState,
    dispatch({ effects }) { dispatchEffects.push(...(Array.isArray(effects) ? effects : [effects])); },
  };
  const boardDom = boardWidget.toDOM(fakeView);
  envDom.flushRaf();
  assert.ok(boardDom.querySelector(".ad-board__head"), "renders fractal-board-dom header");
  const quickInput = boardDom.querySelector(".ad-board__quickinput");
  const quickAddBtn = boardDom.querySelector(".ad-board__quickadd .ad-board__btn");
  quickInput.value = "Quick Subcard";
  quickAddBtn.click();
  assert.deepEqual(addedCards, ["Quick Subcard"]);

  // Select card checkbox -> reveals bulk action bar & triggers bulk status click
  const cardChecks = boardDom.querySelectorAll(".ad-board__card .ad-board__check");
  assert.ok(cardChecks.length >= 2);
  cardChecks[0].checked = true;
  cardChecks[0].dispatchEvent({ type: "change" });
  const bulkEl = boardDom.querySelector(".ad-board__bulk");
  assert.equal(bulkEl.hidden, false, "bulk action bar unhides when a card is checked");
  assert.ok(boardDom.querySelector(".ad-board__bulkcount").textContent.includes("1"));

  // 2. Record display extension + reading view
  const recNote = [
    "- DOING 测试记录组 ^ad-rec-1",
    "  - ❓ 第1轮：检查 table 视图 <!-- ad-turn:s1:1 -->",
    "  - 💬 第1轮：已验证 table/cards/timeline <!-- ad-turn:s1:1 -->",
    "    - 细节条目 1",
  ].join("\n");
  const recLines = recNote.split("\n");
  const recState = {
    doc: {
      length: recNote.length,
      lines: recLines.length,
      toString: () => recNote,
      line: (n) => ({ from: 0, to: recLines[n - 1].length, text: recLines[n - 1], number: n }),
      lineAt: () => ({ from: 0, to: 10, text: recLines[0], number: 1 }),
    },
    field: () => ({ file: { path: "note.md" } }),
  };
  plugin.settings.aiRecordViews = { "ad-rec-1": "cards" };
  const [recField] = bundle.aiRecordDisplayExtension(plugin, null);
  const recBuilt = recField.create(recState);
  const recWidget = recBuilt.decorations.find((w) => typeof w.widget?.toDOM === "function" && w.block)?.widget;
  const recDom = recWidget.toDOM(fakeView);
  assert.ok(recDom.querySelector(".ad-rt-cards"), "renders RecordViewWidget in cards mode");
  const subToggle = recDom.querySelector(".ad-rt-sub-toggle");
  assert.ok(subToggle, "renders collapsible sub-item toggle");
  subToggle.click();
  assert.equal(subToggle.getAttribute("aria-expanded"), "true");

  // Also render RecordViewWidget in table & timeline modes
  for (const mode of ["table", "timeline"]) {
    plugin.settings.aiRecordViews = { "ad-rec-1": mode };
    const [mField] = bundle.aiRecordDisplayExtension(plugin, null);
    const mWidget = mField.create(recState).decorations.find((w) => typeof w.widget?.toDOM === "function" && w.block)?.widget;
    const mDom = mWidget.toDOM(fakeView);
    assert.ok(mDom.querySelector(mode === "table" ? ".ad-record-table" : ".ad-rt-timeline"), `renders RecordViewWidget in ${mode} mode`);
  }

  // Exercise workbench wave model & wave retry on failed worker
  const wave = bundle.createWorkbenchWave({
    id: "wave-e2e-1",
    path: "日记/2026_12_02.md",
    parentBlockId: "ad-root",
    parentTitle: "看板母任务",
    workers: [{ line: 1, blockId: "ad-c1", agent: "claude", jobId: "job-1", title: "子任务 A", state: "running" }],
    steward: { enabled: true, agent: "codex" },
  });
  const syncRes = bundle.syncWaveWithState(
    wave,
    { "job-1": { id: "job-1", state: "error", error: "network fail", sessionId: "s-err-1" } },
    new Map(),
  );
  assert.equal(syncRes.counts.error, 1);
  assert.equal(wave.workers[0].state, "error");

  // 3. Editor drag bridge handlers & GripWidget
  const handlers = bundle.dndHandlers(plugin);
  const dragEvent = {
    clientX: 10, clientY: 10, metaKey: false, altKey: false,
    preventDefault() {}, stopPropagation() {},
    dataTransfer: { types: [bundle.SESSION_MIME], dropEffect: "", getData: () => JSON.stringify({ agent: "claude", sid: "s1" }) },
  };
  const dragView = { state: mockState, posAtCoords: () => 2, dispatch() {}, dom: envDom.doc.body };
  assert.equal(handlers.dragover(dragEvent, dragView), true, "editor-drag-bridge accepts session dragover");
  const grip = new bundle.GripWidget(plugin, "note.md", 0, "- TODO item");
  const gripDom = grip.toDOM();
  assert.ok(gripDom.classList.contains("ad-grip"));
});

// ==================== FLOW 7: Sidebar View, Memory Graph Canvas/Drawer, Modals & All 5 Settings Tabs ====================
test("E2E Flow 7: View charts/modals, MemoryGraph renderer/drawer, all dialogs, and all 5 Settings tabs render & execute cleanly", async () => {
  const bundle = await loadPluginBundle(`
    export { AgentDeckView, AgentCardsModal } from "./src/view.js";
    export { MemoryGraphView } from "./src/memory-graph-view.js";
    export { DelegateOptionsModal, ConfirmSendModal, FollowUpModal, ArchiveTargetModal, ConfirmDialogModal } from "./src/dialog.js";
    export { ProjectWorkbenchModal } from "./src/workbench-modal.js";
    export { AgentDeckSettingsTab, TABS } from "./src/settings.js";
  `, { obsidianStub: E2E_OBSIDIAN_STUB, cmStub: E2E_CM_STUB });

  const vaultDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-e2e-ui-"));
  try {
    const app = createDiskVaultApp(vaultDir);
    await app.vault.create("日记/2026_12_02.md", "- TODO 示例任务 @claude\n  - 具体描述\n");
    fs.mkdirSync(path.join(vaultDir, "proj-a"), { recursive: true });
    app._activeView.file = app.vault.getAbstractFileByPath("日记/2026_12_02.md");

    const dayKeyToday = new Date().toISOString().slice(0, 10).replace(/-/g, "_");
    const todayData = {
      wall: 45,
      segs: [[540, 585]],
      proj: { "agent-deck": { min: 45 } },
      by: { claude: { wall: 45, segs: [[540, 585]], out: 12000, in: 3000 } },
    };
    const plugin = {
      app,
      manifest: { version: "1.15.1" },
      vaultPath: vaultDir,
      jobs: {},
      settings: {
        dayCutoff: 4,
        pollSeconds: 30,
        fullHistoryDays: 14,
        journalFolder: "日记",
        journalFormat: "YYYY_MM_DD",
        projectFolders: { "agent-deck": path.join(vaultDir, "proj-a") },
        delegate: {
          default: "claude",
          primary: ["claude"],
          promptSuffix: "",
          claude: { enabled: true, model: "", effort: "high", permission: "auto" },
          codex: { enabled: true, model: "", effort: "medium", sandbox: "workspace-write" },
          models: [
            { id: "claude-sonnet", name: "Claude Sonnet", agent: "claude", enabled: true },
            { id: "gpt-5", name: "GPT-5", agent: "codex", enabled: true },
          ],
        },
        dream: {
          store: "files",
          dir: "Agent Deck/记忆",
          path: "Agent Deck/长期记忆.md",
          share: { enabled: false, path: "", intervalHours: 24, gitPush: false },
          coverage: { files: 1, total: 2, processed: 2, pending: 0 },
        },
        projectTeams: { stewards: { default: { enabled: true, agent: "claude" } } },
        ui: { delegateGroups: { claude: { open: true }, codex: { open: false } }, showUsageBars: true, showSparkline: true, hiddenAgents: [], pinnedAgents: ["claude"], agentOrder: ["claude", "codex"] },
        autoLogAgents: { claude: true },
        recordRules: {},
      },
      agentEnabled: (id) => id === "claude" || id === "codex",
      isPrimary: (id) => id === "claude",
      defaultTarget: () => "claude",
      defaultModel: () => "",
      liveSessions: () => plugin.usage.liveSessions(),
      modelById: (id) => plugin.settings.delegate.models.find((m) => m.id === id) || null,
      modelsFor: (agent) => plugin.settings.delegate.models.filter((m) => m.agent === agent),
      allModels: (agent) => plugin.settings.delegate.models.filter((m) => m.agent === agent),
      modelEnabled: () => true,
      async readNote(p) { return fs.readFileSync(path.join(vaultDir, p), "utf8"); },
      async setAgentEnabled() {},
      async togglePrimary() {},
      async saveSettings() {},
      async readNote(p) { return fs.readFileSync(path.join(vaultDir, p), "utf8"); },
      async writeNote(p, txt) { fs.writeFileSync(path.join(vaultDir, p), txt, "utf8"); },
      refreshUI() {},
      applyUiSettings() {},
      notice() {},
      openSettings() {},
      store: {
        days: { [dayKeyToday]: todayData },
        get: () => todayData,
        range: () => [{ key: dayKeyToday, ...todayData }],
      },
      usage: {
        meta: new Map([["s1", { sid: "s1", agent: "claude", title: "Active E2E session", state: "run", out: 12000, at: Date.now(), proj: "agent-deck" }]]),
        files: new Map(),
        errors: [],
        liveSessions: () => [{ sid: "s1", agent: "claude", title: "Active E2E session", state: "run", out: 12000, at: Date.now(), proj: "agent-deck" }],
        delegatedOwnerOf: () => "",
      },
      dreaming: {
        storeMode: true,
        busy: false,
        progress: { phase: "idle", message: "", startedAt: 0, endedAt: 0 },
        cfg: { hitStats: { "Agent Deck/记忆/m1.md": 3 } },
        sharing: { status: "", lastSync: 0, busy: false },
        async loadEntries() {
          return [
            { id: "m1", path: "Agent Deck/记忆/m1.md", title: "图谱记忆节点", text: "详细记忆文本", kind: "lesson", state: "有效", verified: true, date: "2026-12-02", project: "agent-deck", concepts: ["[[架构]]"], sources: ["[[日记/2026_12_02]]"] },
          ];
        },
        async setEntryState() {},
        async syncOverview() {},
        async audit() { return { entries: [{}], unverified: [], noSource: [] }; },
        async listArchivedPaths() { return []; },
        async previewContext() { return []; },
      },
      mcpClients: () => [],
      liveMemoryContextCount: () => 1,
      memoryStats: () => ({ active: 1, pending: 0, proposed: 0, conflicts: 0 }),
      detectedHarnesses: () => ({ detected: { claude: true, codex: true }, providers: [] }),
      recordFileNote: () => null,
      getJournalPolicy: () => ({ mode: "auto", templateSource: "obsidian", aiPlacement: "bottom" }),
    };

    // A. View charts & AgentCardsModal (view-charts.js & view-modals.js)
    const view = new bundle.AgentDeckView({ app }, plugin);
    const chartRoot = envDom.doc.createElement("div");
    view.dayTimeline(chartRoot, todayData);
    view.topProjects(chartRoot, todayData);
    view.sparkline(chartRoot, "claude");
    view.usageBars(chartRoot);
    assert.ok(chartRoot.querySelector(".ad-day"), "renders dayTimeline");
    assert.ok(chartRoot.querySelector(".ad-projs"), "renders topProjects");
    assert.ok(chartRoot.querySelector(".ad-spark__svg"), "renders sparkline");
    assert.ok(chartRoot.querySelector(".ad-bars"), "renders usageBars");

    const cardsModal = new bundle.AgentCardsModal(view);
    cardsModal.onOpen();
    assert.ok(cardsModal.contentEl.querySelector(".ad-cardmanager__list"), "renders AgentCardsModal");
    cardsModal.onClose();

    // B. MemoryGraphView Canvas 2D renderer + drawer + empty state (memory-graph-renderer.js & memory-graph-drawer.js)
    const gView = new bundle.MemoryGraphView({ app }, plugin);
    await gView.onOpen();
    envDom.flushRaf();
    assert.ok(gView._canvas.canvasOps.some((op) => Array.isArray(op) && op[0] === "fillRect"), "drawMemoryGraph draws canvas background");
    gView.setVisualStyle("observatory");
    gView.setLayoutMode("cluster");
    envDom.flushRaf();
    const memNode = gView.model.nodes.find((n) => n.nodeType === "memory");
    assert.ok(memNode);
    gView.selectNode(memNode.id);
    assert.ok(gView._drawerEl.querySelector(".ad-mem-graph__drawertitle")?.textContent.includes("图谱记忆节点"), "renderGraphDrawer displays selected memory");
    // Trigger empty state when filter excludes everything, then reset
    gView.filterQuery = "NO_SUCH_NODE_EVER_XYZ";
    gView.rebuildModel({ fit: false });
    const resetBtn = gView._emptyEl.querySelector(".ad-mem-graph__btn");
    assert.ok(resetBtn, "renderGraphEmptyState displays reset filter button");
    resetBtn.click();
    assert.ok(gView.model.nodes.length > 0, "clicking reset filter restores graph nodes");
    await gView.onClose();

    // C. Refactored Dialog Modals & WorkbenchModal
    for (const ModalInst of [
      new bundle.DelegateOptionsModal(app, plugin, "日记/2026_12_02.md", 0),
      new bundle.ConfirmSendModal(app, { plugin, agent: "claude", text: "- TODO 示例任务", path: "日记/2026_12_02.md", where: "日记/2026_12_02.md" }, async () => {}),
      new bundle.FollowUpModal(app, plugin, { sid: "s1", agent: "claude", title: "Follow up" }),
      new bundle.ArchiveTargetModal(app, plugin, app._activeView.file, "- TODO 示例任务", { done: [{ ai: true, title: "T1" }] }),
      new bundle.ConfirmDialogModal(app, { title: "确认操作", body: ["测试内容"], confirmLabel: "确定", cancelLabel: "取消" }),
      new bundle.ProjectWorkbenchModal(app, plugin, { path: "日记/2026_12_02.md", line: 0 }),
    ]) {
      await ModalInst.onOpen();
      assert.ok(ModalInst.contentEl.children.length > 0, `${ModalInst.constructor.name} rendered DOM children`);
      ModalInst.close();
    }

    // D. All 5 Settings Tabs + ToC + modelsDraft / saveDraft / discardDraft
    const tab = new bundle.AgentDeckSettingsTab(app, plugin);
    for (const [tabId] of bundle.TABS) {
      tab.tab = tabId;
      tab.display();
      assert.ok(tab.containerEl.querySelector(".ad-set-body").children.length > 0, `settings tab ${tabId} renders body`);
      if (tabId === "record") {
        assert.equal(tab.containerEl.querySelectorAll(".ad-set-body > .ad-card").length, 4, "record tab renders all 4 cards cleanly");
      }
      if (tabId === "experimental") {
        const tocLabels = [...tab.containerEl.querySelectorAll(".ad-set-toc__item")].map((b) => b.textContent);
        assert.ok(tocLabels.some((lbl) => lbl.includes("手动复制配置")), "experimental collapsible details ToC registers without parentElement hack");
      }
    }
    const draft = tab.modelsDraft();
    draft.custom.push({ id: "temp-e2e-model", label: "Temp", agent: "claude" });
    assert.equal(tab.isDraftDirty(), true);
    tab.discardDraft();
    assert.equal(tab.isDraftDirty(), false);
    tab.hide();
  } finally {
    fs.rmSync(vaultDir, { recursive: true, force: true });
  }
});
