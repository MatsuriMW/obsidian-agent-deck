// Shared Obsidian + CodeMirror + .png stub registered via node:module for merged test suites.
import { register } from "node:module";

const OBSIDIAN_STUB_SRC = `
export const Platform = { isDesktop: true, isDesktopApp: true, isMobile: false, isMobileApp: false, isAndroidApp: false, isIosApp: false };
export class App {}
export class Component { load() {} unload() {} register() {} }
export class Plugin extends Component {
  constructor() { super(); this.cleanups = []; }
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
export class Modal { constructor(app) { this.app = app; } open() { globalThis.__lastModal = this; } close() {} }
export class Setting {
  constructor(el) { this.settingEl = el; }
  setName() { return this; }
  setDesc() { return this; }
  setHeading() { return this; }
  addText() { return this; }
  addToggle() { return this; }
  addButton() { return this; }
  addDropdown() { return this; }
}
export class FuzzySuggestModal extends Modal {}
export class EditorSuggest { constructor(app) { this.app = app; } close() {} }
export class MarkdownRenderer { static async render() {} }
export const editorInfoField = {};
export function setIcon() {}
export function normalizePath(p) { return String(p || "").replace(/\\\\/g, "/"); }
export async function requestUrl() { throw new Error("stub requestUrl"); }
`;

const CM_STUB_SRC = `
export class Decoration {
  static widget(s) { return { kind: "widget", spec: s, widget: s.widget, range(from, to = from) { return { from, to, value: { kind: "widget", widget: s.widget, spec: s } }; } }; }
  static line(s) { return { kind: "line", ...s, spec: s, range(from) { return { from, to: from, value: { kind: "line", ...s, spec: s } }; } }; }
  static mark(s) { return { kind: "mark", ...s, spec: s, range(from, to = from) { return { from, to, value: { kind: "mark", ...s, spec: s } }; } }; }
  static replace(s) { return { kind: "replace", ...s, spec: s, widget: s?.widget, range(from, to = from) { return { from, to, value: { kind: "replace", ...s, widget: s?.widget, spec: s } }; } }; }
}
export class WidgetType { eq() { return false; } toDOM() { return null; } }
export class ViewPlugin { static fromClass(c) { return { cls: c }; } }
export class EditorView {
  static domEventHandlers() { return {}; }
  static decorations = { from() { return {}; } };
  static atomicRanges = { of: () => ({}) };
}
export class RangeSetBuilder {
  constructor() { this.items = []; }
  add(from, to, value) { this.items.push({ from, to, value }); }
  finish() { return this.items; }
}
export class StateEffect { static define() { return { of(v) { return { is: () => true, value: v }; } }; } }
export class StateField { static define() { return {}; } }
export class EditorState { static transactionFilter = { of: () => ({}) }; }
export const Prec = { low: (x) => x, high: (x) => x, highest: (x) => x };
export function foldedRanges() { return { iter() {}, between() {} }; }
export const foldEffect = { of() { return {}; } };
export const unfoldEffect = { of() { return {}; } };
export function syntaxTree() { return { iterate() {}, resolveInner: () => null }; }
`;

const obsUrl = "data:text/javascript," + encodeURIComponent(OBSIDIAN_STUB_SRC);
const cmUrl = "data:text/javascript," + encodeURIComponent(CM_STUB_SRC);
const pngUrl = "data:text/javascript," + encodeURIComponent('export default "data:image/png;base64,stub";');

if (!globalThis.__adSharedTestStubRegistered) {
  globalThis.__adSharedTestStubRegistered = true;
  register(
    "data:text/javascript," + encodeURIComponent(`
      const OBS = ${JSON.stringify(obsUrl)};
      const CM = ${JSON.stringify(cmUrl)};
      const PNG = ${JSON.stringify(pngUrl)};
      export async function resolve(spec, ctx, next) {
        if (spec === "obsidian") return { url: OBS, shortCircuit: true };
        if (spec.startsWith("@codemirror/")) return { url: CM, shortCircuit: true };
        if (spec.endsWith(".png")) return { url: PNG, shortCircuit: true };
        return next(spec, ctx);
      }
    `),
  );
}
