import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import esbuild from "esbuild";
import {
  MOBILE_CLOSURE_BANNER,
  createMobileNodeBridgePlugin,
  pureSha1,
  pureSha256,
} from "../scripts/esbuild-mobile-shims.mjs";
import { createFakeElement, loadPluginBundle } from "./helpers/load-plugin.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("manifest advertises mobile/tablet compatibility (isDesktopOnly: false)", () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, "manifest.json"), "utf8"));
  assert.equal(manifest.isDesktopOnly, false);
});

test("pureSha256 and pureSha1 match Node crypto bit-for-bit", () => {
  const vectors = [
    "",
    "abc",
    "小米平板伴生模式测试",
    "0123456789abcdef".repeat(14),
  ];
  for (const input of vectors) {
    const bytes = new TextEncoder().encode(input);
    const got256 = Buffer.from(pureSha256(bytes)).toString("hex");
    const want256 = crypto.createHash("sha256").update(bytes).digest("hex");
    assert.equal(got256, want256, `SHA-256 parity failed for length ${bytes.length}`);

    const got1 = Buffer.from(pureSha1(bytes)).toString("hex");
    const want1 = crypto.createHash("sha1").update(bytes).digest("hex");
    assert.equal(got1, want1, `SHA-1 parity failed for length ${bytes.length}`);
  }
});

test("bundled main.js boots cleanly in a zero-Node Obsidian Mobile environment", async () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));
  const constantsText = fs.readFileSync(path.join(ROOT, "src/constants.js"), "utf8");
  const mqVer = Number(/MEMORY_QUERY_ASSET_VERSION\s*=\s*(\d+)/.exec(constantsText)?.[1] || 1);
  const mcpVer = Number(/MEMORY_MCP_ASSET_VERSION\s*=\s*(\d+)/.exec(constantsText)?.[1] || 1);
  const scripts = [`// ${mqVer}`, `// ${mcpVer}`];
  const stubAsset = (contents) => ({ contents, loader: "js" });

  const built = await esbuild.build({
    entryPoints: [path.join(ROOT, "src/main.js")],
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    target: "es2020",
    charset: "utf8",
    minifyWhitespace: true,
    minifySyntax: true,
    external: ["obsidian", "@codemirror/view", "@codemirror/state", "@codemirror/language"],
    loader: { ".swift": "text", ".png": "dataurl" },
    banner: { js: MOBILE_CLOSURE_BANNER },
    footer: { js: "module.exports = module.exports.default;" },
    plugins: [
      {
        name: "test-assets",
        setup(b) {
          b.onLoad({ filter: /[/\\]memory-script-payload\.js$/ }, () =>
            stubAsset(`export default ${JSON.stringify({
              compressed: gzipSync(JSON.stringify(scripts)).toString("base64"),
              hashes: scripts.map(text => crypto.createHash("sha256").update(text).digest("hex")),
            })};`),
          );
          b.onLoad({ filter: /[/\\]scan-worker-payload\.js$/ }, () =>
            stubAsset(`export default ${JSON.stringify(gzipSync("module.exports = {};").toString("base64"))};`),
          );
          b.onLoad({ filter: /[/\\]src[/\\]locales[/\\](?:en|zh-TW)\.js$/ }, (args) => {
            const p = gzipSync(JSON.stringify(args.path.endsWith("en.js") ? { "测试": "Test" } : { "测试": "測試" })).toString("base64");
            return stubAsset(`let _t=null;export default function(){return _t||{};};export const preload=async()=>{_t=JSON.parse(await new Response(new Blob([Uint8Array.from(atob(${JSON.stringify(p)}),c=>c.charCodeAt(0))]).stream().pipeThrough(new DecompressionStream("gzip"))).text());return _t;};`);
          });
          b.onLoad({ filter: /[/\\]src[/\\]menubar\.swift$/ }, () =>
            stubAsset(`export default function () { return ""; }`),
          );
        },
      },
      createMobileNodeBridgePlugin(),
    ],
  });

  const cjsCode = built.outputFiles[0].text;
  assert.doesNotMatch(cjsCode, /globalThis\.process\s*=/);
  assert.doesNotMatch(cjsCode, /globalThis\.Buffer\s*=/);

  const notices = [];
  const mobileObsidian = {
    Platform: { isDesktop: false, isDesktopApp: false, isMobile: true, isMobileApp: true, isAndroidApp: true, isIosApp: false },
    App: class {},
    Plugin: class {
      constructor(app, manifest) { this.app = app; this.manifest = manifest; this._cleanups = []; }
      register(fn) { this._cleanups.push(fn); }
      registerEvent() {}
      registerDomEvent() {}
      registerEditorSuggest() {}
      registerView() {}
      addRibbonIcon() {}
      addSettingTab() {}
      registerEditorExtension() {}
      registerMarkdownPostProcessor() {}
      addCommand() {}
      registerObsidianProtocolHandler() {}
      registerInterval(id) { this._cleanups.push(() => clearInterval(id)); }
      async loadData() { return {}; }
      async saveData() {}
    },
    Notice: class { constructor(msg) { notices.push(msg); } hide() {} },
    MarkdownView: class {},
    MarkdownRenderChild: class { constructor(el) { this.el = el; } },
    Menu: class { addSeparator() { return this; } addItem() { return this; } showAtPosition() {} },
    ItemView: class { constructor(leaf) { Object.assign(this, leaf); } },
    PluginSettingTab: class { constructor(app, plugin) { this.app = app; this.plugin = plugin; } },
    Modal: class { constructor(app) { this.app = app; } },
    Setting: class {},
    FuzzySuggestModal: class {},
    EditorSuggest: class { constructor(app) { this.app = app; } },
    Component: class {},
    MarkdownRenderer: { staticRender() {} },
    editorInfoField: {},
    setIcon() {},
    requestUrl: async () => { throw new Error("stub"); },
    getLanguage: () => "zh",
  };
  const cmStub = {
    Decoration: { widget: (s) => s, line: (s) => s, mark: (s) => s, replace: (s) => s },
    WidgetType: class {},
    ViewPlugin: { fromClass: (c) => c },
    EditorView: { domEventHandlers: () => ({}), decorations: { from: () => ({}) }, atomicRanges: { of: () => ({}) } },
    RangeSetBuilder: class { add() {} finish() { return {}; } },
    StateEffect: { define: () => ({ of: (v) => ({ is: () => true, value: v }) }) },
    StateField: { define: () => ({}) },
    EditorState: { transactionFilter: { of: () => ({}) } },
    Prec: { low: (x) => x, high: (x) => x, highest: (x) => x },
    foldedRanges: () => ({ iter() {}, between() {} }),
    foldEffect: { of: () => ({}) },
    unfoldEffect: { of: () => ({}) },
    syntaxTree: () => ({ iterate() {}, resolveInner: () => null }),
  };

  const zeroNodeRequire = (id) => {
    if (id === "obsidian") return mobileObsidian;
    if (id.startsWith("@codemirror/")) return cmStub;
    throw new Error(`Module '${id}' is unavailable on mobile`);
  };

  const mod = { exports: {} };
  const factory = new Function(
    "exports",
    "require",
    "module",
    "process",
    "Buffer",
    cjsCode,
  );
  factory(mod.exports, zeroNodeRequire, mod, undefined, undefined);
  const AgentDeckPlugin = mod.exports;
  assert.equal(typeof AgentDeckPlugin, "function");

  const syncedUsageJson = JSON.stringify({
    version: 1,
    summary: 5,
    days: {
      "2026-12-15": {
        wall: 120,
        out: 50000,
        calls: 20,
        sessions: 2,
        prompts: 10,
        by: { claude: { wall: 120, out: 50000, segs: [] } },
        proj: { "Demo": { min: 120 } },
        list: [],
      },
    },
  });

  const mobileApp = {
    isMobile: true,
    vault: {
      configDir: ".obsidian",
      adapter: {
        read: async (rel) => {
          if (rel.endsWith("/usage.json")) return syncedUsageJson;
          throw new Error("ENOENT");
        },
        exists: async () => false,
      },
      getMarkdownFiles: () => [],
      on: () => () => {},
    },
    workspace: {
      on: () => () => {},
      onLayoutReady: (cb) => Promise.resolve().then(cb),
      getLeavesOfType: () => [],
      getRightLeaf: () => null,
      trigger: () => {},
    },
    metadataCache: { getFileCache: () => ({}) },
    plugins: { plugins: {} },
    commands: { commands: {} },
  };

  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  globalThis.window = {
    setInterval,
    clearInterval,
    open: () => ({}),
  };
  globalThis.document = {
    createElement: (tag) => createFakeElement(tag),
  };

  let plugin;
  try {
    plugin = new AgentDeckPlugin(mobileApp, {
      id: "agent-deck",
      version: pkg.version,
      dir: ".obsidian/plugins/agent-deck",
    });
    await plugin.onload();
    await new Promise((r) => setTimeout(r, 30));

    assert.equal(plugin.isMobile, true);
    assert.equal(plugin.isLocalTrackingEnabled(), false);
    assert.equal(plugin.store.get("2026-12-15")?.out, 50000, "synced usage.json loads via Vault adapter");

    const { makeBlockId } = await import("../src/journal/core.js");
    assert.equal(
      plugin.api.makeBlockId("sid-tablet-1", "claude"),
      makeBlockId("sid-tablet-1", "claude"),
      "mobile SHA-256 makeBlockId matches Node crypto",
    );

    const scanRes = await plugin.scanNow(true, { manual: true });
    assert.deepEqual(scanRes, { files: 0, days: 0 });
    assert.ok(notices.some((n) => String(n).includes("伴生模式")), "manual scan shows mobile companion notice");

    await assert.rejects(
      () => plugin.delegator.delegate({ agent: "claude" }),
      /伴生模式/,
      "mobile delegate degrades with clear companion error",
    );
  } finally {
    if (plugin) {
      await plugin.onunload();
      for (const fn of plugin._cleanups || []) {
        try { fn(); } catch { /* ignore */ }
      }
    }
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
  }
});

test("host-bridge mobile openExternal/openExternalAsync/writeClipboard handle WebView quirks", async () => {
  const { openExternal, openExternalAsync, writeClipboard } = await import("../src/host/host-bridge.js");
  const lines = fs.readFileSync(path.join(ROOT, "src/host/host-bridge.js"), "utf8").split("\n").length;
  assert.ok(lines <= 320, `src/host/host-bridge.js grew to ${lines} lines (max 320)`);

  const prevWindow = globalThis.window;
  const prevDoc = globalThis.document;
  const prevNav = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  const opened = [];
  const execCalls = [];
  globalThis.window = {
    open: (url, target, feat) => {
      opened.push({ url, target, feat });
      return null; // HTML spec: window.open(..., "noopener") always returns null
    },
  };
  const body = createFakeElement("body");
  globalThis.document = {
    body,
    createElement: (tag) => {
      const el = createFakeElement(tag);
      el.select = () => {};
      el.setSelectionRange = () => {};
      return el;
    },
    execCommand: (cmd) => {
      execCalls.push(cmd);
      return true;
    },
  };
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    value: { clipboard: { writeText: () => Promise.reject(new Error("NotAllowedError")) } },
  });

  try {
    assert.equal(openExternal("https://example.com/release", { platform: "mobile" }), true);
    assert.equal(await openExternalAsync("https://example.com/async", { platform: "mobile" }), true);
    assert.equal(openExternal("cursor://session/123", { platform: "mobile" }), false);
    assert.equal(await openExternalAsync("cursor://session/123", { platform: "mobile" }), false);
    assert.equal(opened.length, 2);

    assert.equal(writeClipboard("hello-tablet"), true);
    await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(execCalls, ["copy"], "rejected clipboard.writeText falls back to textarea execCommand copy");
  } finally {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
    if (prevNav) Object.defineProperty(globalThis, "navigator", prevNav);
    else delete globalThis.navigator;
  }
});

test("llm.js runOpenAiApi routes mobile HTTP via setMobileHttpRequest", async () => {
  const { runOpenAiApi, setMobileHttpRequest } = await import("../src/llm.js");
  const desc = Object.getOwnPropertyDescriptor(process, "platform");
  const seen = [];
  Object.defineProperty(process, "platform", { configurable: true, value: "mobile" });
  setMobileHttpRequest(async (req) => {
    seen.push(req);
    return {
      status: 200,
      text: JSON.stringify({ choices: [{ message: { content: "mobile-ok" } }] }),
    };
  });
  try {
    const out = await runOpenAiApi("hello", { url: "https://api.example.com/v1", model: "gpt-4o-mini" });
    assert.equal(out, "mobile-ok");
    assert.equal(seen.length, 1);
    assert.equal(seen[0].url, "https://api.example.com/v1/chat/completions");
  } finally {
    setMobileHttpRequest(null);
    if (desc) Object.defineProperty(process, "platform", desc);
  }
});

test("task-status.js touch tap opens menu cleanly and ignores scroll swipes", async () => {
  const { registerTaskStatusMenu } = await loadPluginBundle(
    `export { registerTaskStatusMenu } from "./src/ui/keyword/task-status.js";`,
  );
  const prevDoc = globalThis.document;
  const docHandlers = new Map();
  globalThis.document = {
    addEventListener: () => {},
  };
  const note = "- [ ] DOING Touch check task\n";
  const kwEl = {
    dataset: { taskKeyword: "DOING" },
    closest: (sel) => (sel === "[data-task-keyword]" ? kwEl : sel === "li[data-ad-status-path]" ? liEl : null),
    getBoundingClientRect: () => ({ left: 40, bottom: 80 }),
  };
  const liEl = {
    dataset: {
      adStatusPath: "2026-12-15.md",
      adStatusRaw: "- [ ] DOING Touch check task",
      adStatusLine: "0",
    },
  };
  const plugin = {
    settings: { trackedKeywords: ["DOING", "DONE"], taskStatusDisplay: "keyword" },
    usage: { meta: new Map() },
    app: {
      workspace: { iterateAllLeaves: () => {} },
    },
    readNote: async () => note,
    registerMarkdownPostProcessor: () => {},
    registerDomEvent: (_el, type, fn) => { docHandlers.set(type, fn); },
  };

  try {
    registerTaskStatusMenu(plugin);
    const touchstart = docHandlers.get("touchstart");
    const touchend = docHandlers.get("touchend");
    const click = docHandlers.get("click");
    assert.equal(typeof touchstart, "function");
    assert.equal(typeof touchend, "function");

    // 1. Scroll swipe (> 10px) must NOT preventDefault or open menu
    let swipePrevented = false;
    touchstart({ touches: [{ clientX: 50, clientY: 100 }], target: kwEl });
    touchend({
      changedTouches: [{ clientX: 50, clientY: 132 }],
      target: kwEl,
      preventDefault: () => { swipePrevented = true; },
      stopImmediatePropagation: () => {},
    });
    assert.equal(swipePrevented, false);

    // 2. Clean tap (< 10px) prevents virtual keyboard popup and deduplicates follow-up synthetic click
    let tapPrevented = false;
    let tapStopped = false;
    let clickStopped = false;
    touchstart({ touches: [{ clientX: 50, clientY: 100 }], target: kwEl });
    touchend({
      changedTouches: [{ clientX: 52, clientY: 101 }],
      target: kwEl,
      preventDefault: () => { tapPrevented = true; },
      stopImmediatePropagation: () => { tapStopped = true; },
    });
    assert.equal(tapPrevented, true);
    assert.equal(tapStopped, true);

    click({
      button: 0,
      target: kwEl,
      preventDefault: () => {},
      stopImmediatePropagation: () => { clickStopped = true; },
    });
    assert.equal(clickStopped, true);
  } finally {
    if (prevDoc === undefined) delete globalThis.document;
    else globalThis.document = prevDoc;
  }
});

test("workspace fallbacks, sync-safe redetect, fallback usage.json, and vault diagnostics on mobile", async () => {
  const {
    activateView,
    openPanelOnce,
    checkAttention,
    openMemoryBoard,
    openReplyInbox,
    redetectHarnesses,
    exportDiagnostics,
    checkBinary,
    UsageStore,
  } = await loadPluginBundle(`
    export { activateView, openPanelOnce, checkAttention } from "./src/plugin/ui-lifecycle.js";
    export { openMemoryBoard } from "./src/memory/commands.js";
    export { openReplyInbox } from "./src/notes/reply-actions.js";
    export { redetectHarnesses } from "./src/host/scan-coordinator.js";
    export { exportDiagnostics, checkBinary } from "./src/plugin/diagnostics.js";
    export { UsageStore } from "./src/tracking/usage-store.js";
  `);

  let expandCalled = false;
  let saveCalls = 0;
  const revealed = [];
  const writtenFiles = new Map();
  const notices = [];
  const makeLeaf = (id) => ({
    id,
    view: { refresh: async () => id, render: async () => id },
    setViewState: async () => {},
  });
  const tabLeaf = makeLeaf("tab-fallback");
  const plugin = {
    isMobile: true,
    manifest: { id: "agent-deck", version: "1.26.4" },
    manifestDir: ".obsidian-mobile/plugins/agent-deck",
    settings: { viewOpened: false, agents: { claude: true, codex: true } },
    saveSettings: async () => { saveCalls += 1; },
    notice: (m) => notices.push(String(m)),
    detectJournalProviders: () => ({ providers: [] }),
    resolveMcpPaths: () => ({ scriptsDir: "" }),
    attentionTracker: { update: () => { throw new Error("should not checkAttention on mobile"); } },
    app: {
      workspace: {
        getLeavesOfType: () => [],
        getRightLeaf: () => null,
        getLeaf: () => tabLeaf,
        revealLeaf: (leaf) => revealed.push(leaf.id),
        rightSplit: { expand: () => { expandCalled = true; } },
      },
      vault: {
        configDir: ".obsidian-mobile",
        adapter: {
          mkdir: async () => {},
          write: async (rel, data) => { writtenFiles.set(rel, data); },
          read: async (rel) => {
            if (rel === ".obsidian/plugins/agent-deck/usage.json") {
              return JSON.stringify({ version: 1, summary: 5, days: { "2026-12-15": { wall: 60, out: 1000 } } });
            }
            throw new Error("ENOENT");
          },
        },
      },
    },
  };

  assert.equal(openPanelOnce(plugin), false, "openPanelOnce gracefully skips when getRightLeaf returns null");
  plugin.settings.viewOpened = false;
  plugin.app.workspace.getRightLeaf = () => makeLeaf("right");
  assert.equal(openPanelOnce(plugin), true);
  assert.equal(expandCalled, false, "openPanelOnce skips rightSplit.expand() on mobile");
  plugin.app.workspace.getRightLeaf = () => null;

  await activateView(plugin);
  await openMemoryBoard(plugin);
  await openReplyInbox(plugin);
  assert.equal(revealed.length, 3, "all sidebar panels fall back to tab leaf when getRightLeaf is null");

  checkAttention(plugin);
  const savesBeforeRedetect = saveCalls;
  assert.equal(await redetectHarnesses(plugin, { notify: true }), null);
  assert.equal(saveCalls, savesBeforeRedetect, "mobile redetectHarnesses must not call saveSettings");
  assert.equal(plugin.settings.agents.claude, true, "mobile redetectHarnesses leaves synced desktop agents untouched");

  const store = new UsageStore(plugin, plugin.settings);
  await store.load("");
  assert.equal(store.get("2026-12-15")?.wall, 60, "UsageStore falls back to .obsidian/plugins/agent-deck/usage.json");

  const binMsg = await checkBinary(plugin, "claude");
  assert.match(binMsg, /伴生模式/);
  await exportDiagnostics(plugin);
  assert.ok(writtenFiles.has(".obsidian-mobile/plugins/agent-deck/diagnostics-latest.json"), "mobile exportDiagnostics writes inside plugin dir");
  assert.ok(notices.some((n) => n.includes(".obsidian-mobile/plugins/agent-deck/diagnostics-latest.json")));
});

test("MemoryGraphView pointercancel unpins dragged node and two-finger pinch zooms", async () => {
  const { MemoryGraphView } = await loadPluginBundle(
    `export { MemoryGraphView } from "./src/ui/memory/memory-graph-view.js";`,
  );
  const handlers = new Map();
  const canvas = {
    classList: { add() {}, remove() {}, toggle() {} },
    getBoundingClientRect: () => ({ left: 0, top: 0, width: 800, height: 600 }),
    setPointerCapture: () => {},
    addEventListener: (type, fn) => handlers.set(type, fn),
  };
  const pos = { x: 10, y: 20, fx: null, fy: null };
  const view = Object.create(MemoryGraphView.prototype);
  view._canvas = canvas;
  view.camera = { x: 0, y: 0, scale: 1 };
  view.canvasSize = { width: 800, height: 600 };
  view.layoutState = { positions: new Map([["m1", pos]]) };
  view.model = { nodeById: new Map([["m1", { id: "m1" }]]), nodes: [{ id: "m1", radius: 8 }] };
  view.selectedId = "";
  view.hoveredId = "";
  view.requestDraw = () => {};
  view.startLoop = () => {};
  view.updateTooltip = () => {};
  view.hitTest = () => view.model.nodes[0];

  view.bindCanvasEvents();

  handlers.get("pointerdown")({ pointerType: "touch", button: 0, pointerId: 1, clientX: 400, clientY: 300 });
  handlers.get("pointermove")({ pointerType: "touch", pointerId: 1, clientX: 430, clientY: 320 });
  assert.notEqual(pos.fx, null);
  handlers.get("pointercancel")({ pointerType: "touch", pointerId: 1 });
  assert.equal(pos.fx, null);
  assert.equal(pos.fy, null);
  assert.equal(view._dragState, null);

  handlers.get("pointerdown")({ pointerType: "touch", button: 0, pointerId: 1, clientX: 350, clientY: 300 });
  handlers.get("pointerdown")({ pointerType: "touch", button: 0, pointerId: 2, clientX: 450, clientY: 300 });
  handlers.get("pointermove")({ pointerType: "touch", pointerId: 2, clientX: 550, clientY: 300 });
  assert.ok(view.camera.scale > 1.5, `two-finger spread zoomed in (scale=${view.camera.scale})`);
  handlers.get("pointerup")({ pointerType: "touch", pointerId: 2 });
  handlers.get("pointerup")({ pointerType: "touch", pointerId: 1 });
});

test("mobile path.win32 shim preserves UNC roots and anchors drive traversal", async () => {
  const built = await esbuild.build({
    stdin: {
      contents: `
        export { pathKey } from "./src/infra/platform.js";
        export { sidebarProjectKey, readSidebarProjectDetail } from "./src/projects/folders.js";
      `,
      resolveDir: ROOT,
      sourcefile: "mobile-path-entry.js",
    },
    bundle: true,
    write: false,
    format: "cjs",
    platform: "node",
    target: "es2020",
    banner: { js: MOBILE_CLOSURE_BANNER },
    plugins: [createMobileNodeBridgePlugin()],
  });
  const mod = { exports: {} };
  const fn = new Function("exports", "require", "module", "process", "Buffer", built.outputFiles[0].text);
  fn(mod.exports, () => { throw new Error("no node on mobile"); }, mod, undefined, undefined);
  const { pathKey, sidebarProjectKey, readSidebarProjectDetail } = mod.exports;

  const uncKey = sidebarProjectKey({ cwd: "\\\\Server\\Share\\Repo" });
  assert.equal(uncKey, "path://server/share/repo");
  const details = { "path://server/share/repo": { remark: "unc-ok" } };
  assert.equal(readSidebarProjectDetail(uncKey, { cwd: "\\\\Server\\Share\\Repo" }, details)?.remark, "unc-ok");
  assert.equal(pathKey("C:\\Work\\..\\.."), "c:/");
  assert.equal(pathKey("\\\\Server\\Share\\a\\..\\..\\b"), "//server/share/b");
});
