// Bundle src/ modules under minimal Obsidian/CodeMirror/asset stubs for Node tests (no regex import scraping).

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import esbuild from "esbuild";

const ROOT = path.resolve(import.meta.dirname, "../..");

export const DEFAULT_OBSIDIAN_STUB = `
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
export class ItemView { constructor(leaf) { Object.assign(this, leaf); } }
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

export async function loadPluginBundle(entryContents, { obsidianStub = DEFAULT_OBSIDIAN_STUB, cmStub = DEFAULT_CM_STUB } = {}) {
  const built = await esbuild.build({
    stdin: { contents: entryContents, resolveDir: ROOT },
    bundle: true,
    format: "esm",
    platform: "node",
    write: false,
    loader: { ".swift": "text", ".css": "text" },
    plugins: [{
      name: "test-external-stubs",
      setup(b) {
        b.onResolve({ filter: /^obsidian$|^@codemirror\/|\.png$/ }, (args) => ({ path: args.path, namespace: "stub" }));
        b.onLoad({ filter: /.*/, namespace: "stub" }, (args) => {
          if (args.path === "obsidian") return { contents: obsidianStub, loader: "js" };
          if (args.path.startsWith("@codemirror/")) return { contents: cmStub, loader: "js" };
          return { contents: 'export default "";', loader: "js" };
        });
      },
    }],
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-bundle-"));
  const modPath = path.join(dir, "bundle.mjs");
  fs.writeFileSync(modPath, built.outputFiles[0].text, "utf8");
  try {
    return await import(pathToFileURL(modPath));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
