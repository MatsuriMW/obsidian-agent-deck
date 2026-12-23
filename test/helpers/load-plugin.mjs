// Bundle src/ modules under minimal Obsidian/CodeMirror/asset stubs for Node tests (no regex import scraping).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BUNDLE_CACHE = new Map();

export const DEFAULT_OBSIDIAN_STUB = `
export const Platform = { isDesktop: true, isDesktopApp: true, isMobile: false, isMobileApp: false, isAndroidApp: false, isIosApp: false };
export class App {}
export class Plugin {
  constructor() { this.cleanups = []; }
  register(fn) { this.cleanups.push(fn); }
  registerEvent(ref) { if (typeof ref === "function") this.register(ref); }
  registerDomEvent() {}
  registerEditorSuggest() {}
  registerView() {}
  addRibbonIcon() {}
  addSettingTab() {}
  registerEditorExtension() {}
  registerMarkdownPostProcessor() {}
  addCommand() {}
  registerObsidianProtocolHandler() {}
  registerInterval(id) { this.register(() => clearInterval(id)); }
}
export class Notice {
  constructor(msg, ms) { this.message = msg; this.duration = ms; }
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
  constructor(leaf) { Object.assign(this, leaf); }
  registerEvent() {}
  registerDomEvent(el, type, fn, opts) { el?.addEventListener?.(type, fn, opts); }
}
export class PluginSettingTab { constructor(app, plugin) { this.app = app; this.plugin = plugin; } }
export class Modal { constructor(app) { this.app = app; } open() {} close() {} }
export class Setting {}
export class FuzzySuggestModal extends Modal {}
export class EditorSuggest { constructor(app) { this.app = app; } }
export class Component { load() {} unload() {} }
export class MarkdownRenderer { static async render() {} }
export const editorInfoField = {};
export function setIcon() {}
export async function requestUrl() { throw new Error("stub requestUrl"); }
`;

export const DEFAULT_CM_STUB = `
export class Decoration {
  static widget(s) { return s; }
  static line(s) { return s; }
  static mark(s) { return s; }
  static replace(s) { return s; }
}
export class WidgetType {}
export class ViewPlugin { static fromClass(c) { return c; } }
export class EditorView {
  static domEventHandlers() { return {}; }
  static decorations = { from() { return {}; } };
  static atomicRanges = { of: () => ({}) };
}
export class RangeSetBuilder { add() {} finish() { return {}; } }
export class StateEffect { static define() { return { of(v) { return { is: () => true, value: v }; } }; } }
export class StateField { static define() { return {}; } }
export class EditorState { static transactionFilter = { of: () => ({}) }; }
export const Prec = { low: (x) => x, high: (x) => x, highest: (x) => x };
export function foldedRanges() { return { iter() {}, between() {} }; }
export const foldEffect = { of() { return {}; } };
export const unfoldEffect = { of() { return {}; } };
export function syntaxTree() { return { iterate() {}, resolveInner: () => null }; }
`;

export function createFakeElement(tag = "div", opts = {}) {
  const classes = new Set(String(opts.cls || "").split(/\s+/).filter(Boolean));
  const attrs = new Map(Object.entries(opts.attr || {}));
  let isConnected = opts.isConnected !== false;
  const el = {
    tagName: String(tag || "div").toUpperCase(),
    tag: String(tag || "div"),
    options: opts,
    value: opts.attr?.value ?? opts.value ?? "",
    placeholder: opts.attr?.placeholder ?? "",
    type: opts.type ?? opts.attr?.type ?? "",
    title: "",
    src: "",
    alt: "",
    disabled: false,
    draggable: false,
    parent: null,
    children: [],
    dataset: {},
    events: {},
    listeners: new Map(),
    style: { setProperty() {} },
    ownerDocument: { createElement: (t) => createFakeElement(t) },
    get className() {
      return [...classes].join(" ");
    },
    set className(val) {
      classes.clear();
      for (const k of String(val || "").split(/\s+/).filter(Boolean)) classes.add(k);
    },
    get textContent() {
      return this._text ?? "";
    },
    set textContent(val) {
      this._text = String(val ?? "");
    },
    get isConnected() {
      return isConnected;
    },
    set isConnected(v) {
      isConnected = Boolean(v);
    },
    classList: {
      contains: (c) => classes.has(c),
      has: (c) => classes.has(c),
      add: (...cs) => { for (const c of cs) if (c) classes.add(c); },
      remove: (...cs) => { for (const c of cs) classes.delete(c); },
      toggle: (c, force) => {
        const next = force !== undefined ? Boolean(force) : !classes.has(c);
        if (next) classes.add(c);
        else classes.delete(c);
        return next;
      },
    },
    _text: String(opts.text ?? ""),
    createEl(t, o = {}) {
      const child = createFakeElement(t, o);
      child.parent = this;
      this.children.push(child);
      return child;
    },
    createDiv(o = {}) { return this.createEl("div", o); },
    createSpan(o = {}) { return this.createEl("span", o); },
    addClass(c) { for (const k of String(c || "").split(/\s+/).filter(Boolean)) classes.add(k); },
    removeClass(c) { for (const k of String(c || "").split(/\s+/).filter(Boolean)) classes.delete(k); },
    toggleClass(c, force) { classes.toggle ? classes.toggle(c, force) : (force ? classes.add(c) : classes.delete(c)); },
    setText(t) { this._text = String(t ?? ""); },
    setAttr(k, v) { attrs.set(k, String(v)); },
    setAttribute(k, v) { attrs.set(k, String(v)); },
    getAttribute(k) { return attrs.get(k); },
    appendChild(child) { child.parent = this; this.children.push(child); return child; },
    empty() { this.children.length = 0; this._text = ""; },
    addEventListener(ev, fn) { this.events[ev] = fn; this.listeners.set(ev, fn); },
    all() { return [this, ...this.children.flatMap((c) => c.all())]; },
    findAll(pred) { return this.all().slice(1).filter(pred); },
    querySelector(sel) {
      if (sel.startsWith(".")) return this.all().find((x) => x.classList.contains(sel.slice(1))) || null;
      return null;
    },
    closest(sel) {
      if (sel.startsWith(".") && this.classList.contains(sel.slice(1))) return this;
      return this.parent?.closest?.(sel) || null;
    },
    contains(target) { return this.all().includes(target); },
    getBoundingClientRect() { return { left: 0, width: 100 }; },
    focus() { this.focused = true; },
  };
  return el;
}

export async function loadPluginBundle(entryContents, {
  obsidianStub = DEFAULT_OBSIDIAN_STUB,
  cmStub = DEFAULT_CM_STUB,
  extraStubs = {},
  pngLoader = "stub",
  define = null,
} = {}) {
  const cacheKey = JSON.stringify([entryContents, obsidianStub, cmStub, extraStubs, pngLoader, define]);
  let codeText = BUNDLE_CACHE.get(cacheKey);
  if (codeText === undefined) {
    const loader = { ".swift": "text", ".css": "text" };
    if (pngLoader === "dataurl") loader[".png"] = "dataurl";
    const filterRe = pngLoader === "dataurl" ? /^obsidian$|^@codemirror\// : /^obsidian$|^@codemirror\/|\.png$/;
    const built = await esbuild.build({
      stdin: { contents: entryContents, resolveDir: ROOT },
      bundle: true,
      format: "esm",
      platform: "node",
      write: false,
      loader,
      ...(define ? { define } : {}),
      plugins: [{
        name: "test-external-stubs",
        setup(b) {
          if (extraStubs && Object.keys(extraStubs).length) {
            b.onResolve({ filter: /.*/ }, (args) => {
              if (Object.hasOwn(extraStubs, args.path)) {
                return { path: args.path, namespace: "extra-stub" };
              }
              if (args.path.startsWith(".") && args.resolveDir) {
                const abs = path.resolve(args.resolveDir, args.path);
                const relRoot = path.relative(ROOT, abs).replace(/\\/g, "/");
                const dotRelRoot = `./${relRoot}`;
                if (Object.hasOwn(extraStubs, relRoot)) {
                  return { path: relRoot, namespace: "extra-stub" };
                }
                if (Object.hasOwn(extraStubs, dotRelRoot)) {
                  return { path: dotRelRoot, namespace: "extra-stub" };
                }
              }
              return undefined;
            });
            b.onLoad({ filter: /.*/, namespace: "extra-stub" }, (args) => ({
              contents: extraStubs[args.path],
              loader: "js",
            }));
          }
          b.onResolve({ filter: filterRe }, (args) => ({ path: args.path, namespace: "stub" }));
          b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
            if (args.path === "obsidian") return { contents: obsidianStub, loader: "js" };
            if (args.path.startsWith("@codemirror/")) return { contents: cmStub, loader: "js" };
            return { contents: 'export default "";', loader: "js" };
          });
        },
      }],
    });
    codeText = built.outputFiles[0].text;
    BUNDLE_CACHE.set(cacheKey, codeText);
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-bundle-"));
  const modPath = path.join(dir, "bundle.mjs");
  fs.writeFileSync(modPath, codeText, "utf8");
  try {
    return await import(pathToFileURL(modPath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
