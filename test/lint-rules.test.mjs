import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync, spawnSync } from "node:child_process";
import { validateStagedAssets } from "../scripts/check-staged-assets.mjs";
import { ESLint } from "eslint";
import * as arch from "../scripts/lint-arch.mjs";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");

async function lintText(eslint, code, relPath) {
  const results = await eslint.lintText(code, { filePath: path.join(ROOT_DIR, relPath) });
  return results.flatMap((r) => r.messages);
}

test("ESLint AST guards catch direct violations, optional-chaining bypasses, and honor allowlists", async () => {
  const eslint = new ESLint({
    cwd: ROOT_DIR,
    overrideConfigFile: path.join(ROOT_DIR, "eslint.config.mjs"),
  });

  // 1. Bare clipboard (direct & optional-chained) blocked outside host-bridge.js
  const clipDirect = await lintText(eslint, 'export const f = () => navigator.clipboard.writeText("x");\n', "src/view.js");
  assert.ok(clipDirect.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("writeClipboard")));

  const clipOpt = await lintText(eslint, 'export const f = () => navigator?.clipboard?.writeText?.("x");\n', "src/memory-commands.js");
  assert.ok(clipOpt.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("writeClipboard")));

  const clipHostOk = await lintText(eslint, 'export const f = () => navigator?.clipboard?.writeText("x");\n', "src/host-bridge.js");
  assert.equal(clipHostOk.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);

  // 2. Bare window.open (direct & optional-chained) blocked outside host-bridge.js
  const winOpenOpt = await lintText(eslint, 'export const f = () => window?.open("https://example.com");\n', "src/dialog.js");
  assert.ok(winOpenOpt.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("openExternal")));

  // 3. Cross-realm instanceof MarkdownView/TFile/TFolder blocked outside host-bridge.js
  const instMv = await lintText(eslint, "export const f = (v) => v instanceof MarkdownView;\n", "src/autolog.js");
  assert.ok(instMv.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("isMarkdownView")));

  const instTf = await lintText(eslint, "export const f = (OB, x) => x instanceof OB.TFile;\n", "src/sync.js");
  assert.ok(instTf.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("isVaultFile")));

  // 4. Raw innerHTML/outerHTML writes & insertAdjacentHTML blocked everywhere
  const innerHtmlWrite = await lintText(eslint, 'export const f = (el) => { el.innerHTML = "<b>x</b>"; };\n', "src/fractal-board.js");
  assert.ok(innerHtmlWrite.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("innerHTML")));

  const innerHtmlReadOk = await lintText(eslint, "export const f = (el) => el.innerHTML;\n", "src/task-export.js");
  assert.equal(innerHtmlReadOk.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);

  const adjHtml = await lintText(eslint, 'export const f = (el) => el.insertAdjacentHTML("beforeend", "<b>x</b>");\n', "src/record-display.js");
  assert.ok(adjHtml.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("insertAdjacentHTML")));

  // 5. Hardcoded .obsidian path (string literal + template literal bypass) blocked outside allowlist
  const dotObsidian = await lintText(eslint, 'export const p = ".obsidian/plugins/agent-deck/data.json";\n', "src/plugin-commands.js");
  assert.ok(dotObsidian.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes(".obsidian")));

  const dotObsidianTpl = await lintText(eslint, 'export const p = (v) => `${v}/.obsidian/plugins/agent-deck`;\n', "src/context-core/vault-ops.js");
  assert.ok(dotObsidianTpl.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes(".obsidian")));

  const dotObsidianAllowed = await lintText(eslint, 'export const p = ".obsidian";\n', "src/context-core/config.js");
  assert.equal(dotObsidianAllowed.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);

  // 6. Direct electron require() blocked outside host-bridge.js
  const electronReq = await lintText(eslint, 'export const e = () => require("electron");\n', "src/teleagent-dispatch-linux.js");
  assert.ok(electronReq.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("getElectronModule")));

  // 7. Pure Node context-core guards (obsidian, i18n, DOM globals, app.*)
  const coreObsidian = await lintText(eslint, 'import { Notice } from "obsidian"; export const x = Notice;\n', "src/context-core/memory-ops.js");
  assert.ok(coreObsidian.some((m) => m.ruleId === "no-restricted-imports"));

  const coreI18n = await lintText(eslint, 'import { t } from "../i18n.js"; export const x = t("a");\n', "src/context-core/vault-ops.js");
  assert.ok(coreI18n.some((m) => m.ruleId === "no-restricted-imports"));

  const coreApp = await lintText(eslint, "export const f = (app) => app?.vault?.getName();\n", "src/context-core/vault-index.js");
  assert.ok(coreApp.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("app.*")));

  const coreDom = await lintText(eslint, "export const f = () => window.location.href;\n", "src/context-core/note-hygiene.js");
  assert.ok(coreDom.some((m) => m.ruleId === "no-restricted-globals"));

  // 8. main.js bare setInterval blocked unless wrapped by registerInterval
  const bareInterval = await lintText(eslint, "export function f() { window.setInterval(() => {}, 1000); }\n", "src/main.js");
  assert.ok(bareInterval.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("registerInterval")));

  const wrappedInterval = await lintText(eslint, "export function f(p) { p.registerInterval(window.setInterval(() => {}, 1000)); }\n", "src/main.js");
  assert.equal(wrappedInterval.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);
});

test("host guards cover computed properties, dynamic imports, and globalThis", async () => {
  const eslint = new ESLint({ cwd: ROOT_DIR });
  for (const [code, file, rule] of [
    ['export const x = navigator["clipboard"];', "src/view.js", "no-restricted-syntax"],
    ['export const x = window["open"]("https://example.com");', "src/view.js", "no-restricted-syntax"],
    ['export const x = require("obsidian");', "src/context-core/config.js", "no-restricted-syntax"],
    ['export const x = import("obsidian");', "src/context-core/memory-ops.js", "no-restricted-syntax"],
    ['export const x = import("@codemirror/state");', "src/context-core/memory-ops.js", "no-restricted-syntax"],
    ['export const x = globalThis.document;', "src/context-core/memory-ops.js", "no-restricted-globals"],
  ]) {
    const messages = await lintText(eslint, code, file);
    assert.ok(messages.some((m) => m.ruleId === rule), code);
  }

  // Sidebar details[key] and normalizeProjectFolder equality guards (negative, bypass, allowlist)
  for (const [code, file] of [
    ["export const f = (sp, k) => sp.details[k];\n", "src/ui/sidebar/view-projects.js"],
    ["export const f = (sp, k) => sp?.details?.[k];\n", "src/ui/sidebar/view-projects.js"],
    ["export const f = (sp, k) => (sp.details || {})[k];\n", "src/ui/sidebar/view-projects.js"],
    ["export const f = (details, k) => details[k];\n", "src/ui/modals/project-folder-modal.js"],
    ["export const f = (details, k) => details?.[k];\n", "src/ui/modals/project-folder-modal.js"],
    ["export const f = (details, k) => (details || {})[k];\n", "src/ui/modals/project-folder-modal.js"],
    ["export const f = (normalizeProjectFolder, a, b) => normalizeProjectFolder(a) === b;\n", "src/project-folders.js"],
    ["export const f = (normalizeProjectFolder, a, b) => a !== normalizeProjectFolder(b);\n", "src/session-groups.js"],
    ["export const f = (normalizeProjectRoot, a, b) => normalizeProjectRoot(a) === b;\n", "src/session-paths.js"],
    ["export const f = (normalizeFsPath, a, b) => a !== normalizeFsPath(b);\n", "src/context-core/config.js"],
    ["export const f = (normalizeProjectFolder, a, b) => normalizeProjectFolder(a) === b;\n", "src/context-core/shared-memory.js"],
  ]) {
    const messages = await lintText(eslint, code, file);
    assert.ok(messages.some((m) => m.ruleId === "no-restricted-syntax"), `expected violation for: ${code} (${file})`);
  }
  for (const [code, file] of [
    ["export const f = (details, k) => details[k];\n", "src/project-folders.js"],
    ["export const f = (ev) => ev.target.details[0];\n", "src/ui/sidebar/view-projects.js"],
    ['export const f = (normalizeProjectFolder, a) => normalizeProjectFolder(a) === "";\n', "src/project-folders.js"],
  ]) {
    const messages = await lintText(eslint, code, file);
    assert.equal(messages.filter((m) => m.ruleId === "no-restricted-syntax").length, 0, `expected allow for: ${code}`);
  }
});

test("Windows subprocess guard checks standard imports, namespace calls, and false values", () => {
  const errors = arch.checkSubprocessWindowsHide({
    "bare.js": 'import { spawn } from "child_process"; spawn("tool");',
    "namespace.js": 'import * as proc from "node:child_process"; proc["spawn"]("tool");',
    "require.js": 'const { spawn: launch } = require("child_process"); launch("tool");',
    "false.js": 'import { spawn } from "node:child_process"; spawn("tool", [], { windowsHide: false });',
    "true.js": 'import proc from "child_process"; proc.spawn("tool", [], { windowsHide: true });',
    "conditional.js": 'import { spawn } from "node:child_process"; spawn("tool", { windowsHide: process.platform === "win32" });',
  });
  assert.deepEqual(errors.map((err) => /src\/([^ ]+)/.exec(err)?.[1]), ["bare.js", "namespace.js", "require.js", "false.js"]);
});

test("Spec version guard rejects numeric prefixes and contradictory values", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-spec-version-"));
  try {
    const dir = path.join(root, "docs", "specs");
    fs.mkdirSync(dir, { recursive: true });
    const archPath = path.join(dir, "architecture-and-boundaries.md");
    const contracts = path.join(dir, "data-and-markdown-contracts.md");
    fs.writeFileSync(archPath, "FTS_SCHEMA_VERSION = 30");
    fs.writeFileSync(contracts, "");
    assert.ok(arch.checkSpecAndVersionSync(root, [], { FTS_SCHEMA_VERSION: 3 }).some((e) => e.includes("FTS_SCHEMA_VERSION")));
    fs.writeFileSync(archPath, "FTS_SCHEMA_VERSION = 3");
    fs.writeFileSync(contracts, "FTS_SCHEMA_VERSION = 2");
    assert.ok(arch.checkSpecAndVersionSync(root, [], { FTS_SCHEMA_VERSION: 3 }).some((e) => e.includes("data-and-markdown-contracts.md")));
    fs.writeFileSync(archPath, "FTS_SCHEMA_VERSION = 3\n`src/ok.js`");
    fs.writeFileSync(contracts, "FTS_SCHEMA_VERSION = 3");
    fs.mkdirSync(path.join(root, "src"), { recursive: true });
    fs.writeFileSync(path.join(root, "src", "ok.js"), "export const ok = 1;\n");
    fs.writeFileSync(path.join(dir, "other-spec.md"), "Valid `src/ok.js` and stale `src/nonexistent-ui.js`.");
    const ghostErrs = arch.checkSpecAndVersionSync(root, ["ok.js"], { FTS_SCHEMA_VERSION: 3 });
    assert.equal(ghostErrs.length, 1);
    assert.ok(ghostErrs[0].includes("docs/specs/other-spec.md") && ghostErrs[0].includes("src/nonexistent-ui.js"));
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("staged assets check Unicode paths, renamed videos, and the CLI in a path with spaces", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad staged assets "));
  const git = (...args) => execFileSync("git", args, { cwd: root, stdio: "pipe" });
  try {
    git("init", "-q");
    git("config", "core.quotePath", "true");
    fs.mkdirSync(path.join(root, "assets"));
    fs.writeFileSync(path.join(root, "assets", "原始资源.png"), "original asset");
    git("add", "assets");
    git("-c", "user.name=Test", "-c", "user.email=test@example.test", "-c", "commit.gpgsign=false", "-c", "core.hooksPath=hooks-disabled", "commit", "-qm", "fixture");

    git("mv", "assets/原始资源.png", "assets/改名视频.mp4");
    fs.writeFileSync(path.join(root, "assets", "超限图片.png"), Buffer.alloc(2 * 1024 * 1024));
    git("add", "assets");
    fs.writeFileSync(path.join(root, "assets", "超限图片.png"), "unstaged smaller copy");

    const res = validateStagedAssets({ root, allowLarge: false });
    assert.ok(res.errors.some((e) => e.includes("超限图片.png") && e.includes("oversized")));
    assert.ok(res.errors.some((e) => e.includes("改名视频.mp4") && e.includes("video")));
    const script = path.join(root, "check-staged-assets.mjs");
    fs.copyFileSync(path.join(ROOT_DIR, "scripts", "check-staged-assets.mjs"), script);
    assert.equal(spawnSync(process.execPath, [script], { cwd: root }).status, 1);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("scripts/lint-arch.mjs pure checks detect cycles, layer leaks, size caps, windowsHide, and drift", () => {
  // 1. Import parser handles comments, regexes, export *, dynamic import
  const specs = arch.parseStaticImports([
    '// import "./commented.js";',
    '/* import "./block.js"; */',
    'const re = /["\x27\\/]/;',
    'import { a } from "./alpha.js";',
    'export * from "./beta.js";',
    'export const load = () => (re ? import("./gamma.js") : null);',
  ].join("\n"));
  assert.deepEqual(specs.sort(), ["./alpha.js", "./beta.js", "./gamma.js"]);

  // 2. Cycle detection
  const cycGraph = arch.buildImportGraph({
    "a.js": 'import "./b.js";',
    "b.js": 'import "./a.js";',
  });
  assert.equal(arch.findImportCycles(cycGraph).length, 1);

  // 3. Layer boundaries (L0 leaf, context-core isolation, index.js -> vault-ops.js, L5 main.js back-import)
  const badGraph = arch.buildImportGraph({
    "platform.js": 'import "./constants.js";',
    "context-core/memory-ops.js": 'import "../view.js";',
    "context-core/index.js": 'export * from "./vault-ops.js";',
    "view.js": 'import "./main.js";',
  });
  const layerErrs = arch.checkLayerBoundaries(badGraph);
  assert.equal(layerErrs.length, 4);

  // 4. File size caps
  const big = Array(700).fill("const x = 1;").join("\n");
  assert.equal(arch.checkFileSizes({ "main.js": big }).length, 1);

  // 5. Subprocess windowsHide check (ignores RegExp.exec)
  const subErrs = arch.checkSubprocessWindowsHide({
    "bad.js": 'import { execFile } from "node:child_process"; execFile("tool.exe", [], { timeout: 1000 }); const m = /a/.exec("a");',
    "good.js": 'import { execFile } from "node:child_process"; execFile("tool.exe", [], { timeout: 1000, windowsHide: true });',
  });
  assert.equal(subErrs.length, 1);

  // 6. Test registry check (unregistered, missing, and duplicate entries)
  const regErrs = arch.checkTestRegistry(
    ["a.test.mjs", "unregistered.test.mjs"],
    'export const nodeTestBatches = [["a.test.mjs", "a.test.mjs"]]; export const standaloneTests = ["ghost.test.mjs"];',
  );
  assert.equal(regErrs.length, 3);
  assert.ok(regErrs.some((e) => e.includes("Duplicate test registration: scripts/run-tests.mjs lists test/a.test.mjs")));

  // 7. Contract drift checks
  const contractErrs = arch.checkHostAndProtocolContracts({
    mainSource: "class X { f() { this.api = Object.freeze({ version: 1, extraProp: true }); } }",
    clientBridgeSource: 'export function applyClientCommand(p, cmd) { const action = cmd.action; if (action === "togglePin") {} if (action === "rogueCmd") {} }',
    pluginApiMethods: ["missingMethod"],
    pluginApiMetaKeys: ["version"],
    clientBridgeCommands: ["togglePin"],
    hostCapabilityKeys: ["missingCap"],
    createHostCapabilities: () => ({ extraCap: true }),
  });
  assert.equal(contractErrs.length, 5);

  // 8. Open-source hygiene check
  assert.equal(arch.checkOpenSourceHygiene({ "demo.js": 'const p = "/Users/chenchen/vault";' }).length, 1);
  assert.equal(arch.checkOpenSourceHygiene({ "ok.js": 'const p = "vault";' }).length, 0);
  assert.equal(arch.checkOpenSourceHygiene({ "ui/settings/about.js": 'const a = "开发者：马自立";' }).length, 0);
  assert.equal(arch.checkOpenSourceHygiene({ "locales/zh-TW.js": '"开发者：马自立": "開發者：馬自立"' }).length, 0);
  assert.equal(arch.checkOpenSourceHygiene({ "ui/settings/record.js": 'const a = "马自立";' }).length, 1);
  assert.equal(arch.checkOpenSourceHygiene({ "ui/settings/about.js": 'const v = "Documents/马自立";' }).length, 1);
  assert.equal(arch.checkOpenSourceHygiene({ "ui/settings/about.js": 'const cmd = "vault=马自立";' }).length, 1);

  // 9. Settings CSS unifies accent color on --ad-accent (no raw var(--interactive-accent))
  const settingsCssFiles = ["settings.css", "settings-agents.css", "settings-tabs.css"];
  for (const name of settingsCssFiles) {
    const css = fs.readFileSync(path.join(ROOT_DIR, "src", "styles", "views", name), "utf8");
    assert.equal(/var\(\s*--interactive-accent\b/.test(css), false, `${name} must use var(--ad-accent) instead of raw var(--interactive-accent)`);
  }

  // 10. Settings delegate target cards allow wrapping so long reason notes do not overflow horizontally
  const settingsCss = fs.readFileSync(path.join(ROOT_DIR, "src", "styles", "views", "settings.css"), "utf8");
  assert.match(settingsCss, /& \.ad-targetpick[\s\S]*?& \.ad-target[\s\S]*?white-space:\s*normal;/);
});

test("style entry lint allows imports and comments and rejects feature rules", () => {
  const entry = [
    "/*! Header with { braces } */",
    '@import "./base/tokens.css";',
    '@import "./base/inline-note.css";',
    '@import url("./views/settings.css") layer(views) screen;',
    '@import "./base/motion.css";',
    "/* .ad-sample { color: red; } */",
  ].join("\r\n");
  assert.deepEqual(arch.checkStyleEntry(entry), []);

  for (const featureRule of [
    ".ad-sample { color: red; }",
    "@media (prefers-reduced-motion: reduce) { .ad-sample { animation: none; } }",
    '@import "./views/name/*"; .ad-sample {} @import "*/more.css";',
  ]) {
    assert.match(arch.checkStyleEntry(entry + "\n" + featureRule)[0], /src\/styles\/index\.css.*@import/);
  }

  assert.match(
    arch.checkStyleEntry('@import "./views/editor.css";\n@import "./base/inline-note.css";')[0],
    /Style entry order guard/,
  );
  assert.match(
    arch.checkStyleEntry('@import "./base/motion.css";\n@import "./views/editor.css";')[0],
    /Style entry order guard/,
  );
});

test("extractCssSelectorClasses and checkCssViewOwnership enforce CSS surface boundaries", async () => {
  const extracted = arch.extractCssSelectorClasses(`
    /* .ad-commented { color: red; } */
    @keyframes ad-spin { from { opacity: 0; } to { opacity: 1; } }
    @container ad-box (max-width: 500px) {
      .ad-parent {
        content: ".ad-string-ignored";
        & .ad-nested-child { color: var(--ad-ink); }
      }
    }
  `);
  assert.deepEqual([...extracted].sort(), ["ad-nested-child", "ad-parent"]);

  const surfaces = {
    alpha: { cssFiles: ["views/alpha.css", "views/alpha-extra.css"], jsOwners: ["alpha.js"] },
    beta: { cssFiles: ["views/beta.css"], jsOwners: ["beta/"] },
  };
  const sharedBaseFiles = new Set(["base/shared.css"]);

  // 1. Catches unregistered views/*.css, cross-surface CSS conflict, and JS->CSS leaks (literal + template)
  const badErrs = arch.checkCssViewOwnership(
    {
      "base/shared.css": ".ad-shared { display: flex; }",
      "views/alpha.css": ".ad-alpha-only { color: red; }\n.ad-shared { gap: 4px; }\n.ad-view { padding: 0; }\n.ad-dup { margin: 0; }",
      "views/alpha-extra.css": ".ad-alpha-only { padding: 2px; }",
      "views/beta.css": ".ad-beta-root { & .ad-dup { margin: 2px; } }",
      "views/rogue.css": ".ad-rogue { display: block; }",
    },
    {
      "alpha.js": 'const a = "ad-alpha-only ad-shared ad-view ad-dragging-item";',
      "beta/panel.js": 'const x = "ad-alpha-only"; const y = `cls ${"x"} ad-beta-root`;',
      "locales/en.js": 'export default { k: "ad-alpha-only" };',
    },
    { surfaces, sharedBaseFiles },
  );
  assert.ok(badErrs.some((e) => e.includes("views/rogue.css") && e.includes("CSS_VIEW_SURFACES")));
  assert.ok(badErrs.some((e) => e.includes("Cross-surface CSS class ownership conflict") && e.includes(".ad-dup")));
  assert.ok(badErrs.some((e) => e.includes("Cross-surface CSS leak") && e.includes("src/beta/panel.js") && e.includes(".ad-alpha-only")));
  assert.equal(badErrs.some((e) => e.includes("locales/en.js")), false);
  assert.equal(badErrs.some((e) => e.includes(".ad-shared") || e.includes(".ad-view")), false);

  // 2. Allows sibling CSS within same surface, base primitives, host roots, document states, and prefix/exact JS owners
  const okErrs = arch.checkCssViewOwnership(
    {
      "base/shared.css": ".ad-shared { display: flex; }",
      "views/alpha.css": ".ad-alpha-only { color: red; }",
      "views/alpha-extra.css": ".ad-alpha-only { padding: 2px; }",
      "views/beta.css": ".ad-beta-root { & .ad-beta-item { margin: 2px; } }",
    },
    {
      "alpha.js": 'const a = "ad-alpha-only ad-shared ad-view ad-dragging-item";',
      "beta/sub.js": 'const b = `ad-beta-root ad-beta-item`;',
    },
    { surfaces, sharedBaseFiles },
  );
  assert.deepEqual(okErrs, []);

  // 3. Real codebase passes full runArchLint cleanly
  const realRes = await arch.runArchLint();
  assert.equal(realRes.ok, true, realRes.errors.join("\n"));
});

test("scripts/lint-arch.mjs checkAssetHygiene blocks orphan, video, and oversized assets while allowing legacy GIFs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-deck-asset-lint-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "assets", "agents"), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, "src"), { recursive: true });

    // Valid small referenced assets + allowlisted legacy GIF + legacy showcase asset
    fs.writeFileSync(path.join(tmpDir, "assets", "hero.png"), Buffer.alloc(1024, 1));
    fs.writeFileSync(path.join(tmpDir, "assets", "agents.png"), Buffer.alloc(512, 2));
    fs.writeFileSync(path.join(tmpDir, "assets", "agents", "claude.png"), Buffer.alloc(512, 2));
    fs.writeFileSync(path.join(tmpDir, "assets", "demo.gif"), Buffer.alloc(arch.ASSET_MAX_BYTES + 128, 3));
    fs.writeFileSync(
      path.join(tmpDir, "README.md"),
      '<img src="assets/hero.png" />\n<img src="assets/demo.gif" />\n',
    );
    fs.writeFileSync(
      path.join(tmpDir, "src", "agent-assets.js"),
      'import claude from "../assets/agents/claude.png"; export default { claude };\n',
    );
    assert.deepEqual(arch.checkAssetHygiene(tmpDir), []);

    // Add orphan asset, video file, and oversized non-legacy PNG
    fs.writeFileSync(path.join(tmpDir, "assets", "orphan.png"), Buffer.alloc(256, 4));
    fs.writeFileSync(path.join(tmpDir, "assets", "clip.mp4"), Buffer.alloc(256, 5));
    fs.writeFileSync(path.join(tmpDir, "assets", "huge.png"), Buffer.alloc(arch.ASSET_MAX_BYTES + 1024, 6));
    fs.appendFileSync(path.join(tmpDir, "README.md"), '<img src="assets/huge.png" />\n');

    const errs = arch.checkAssetHygiene(tmpDir);
    assert.ok(errs.some((e) => e.includes("Orphan asset: assets/orphan.png")));
    assert.ok(errs.some((e) => e.includes("Asset media guard: assets/clip.mp4")));
    assert.ok(errs.some((e) => e.includes("Asset size guardrail: assets/huge.png")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("scripts/lint-arch.mjs checkDocBloat enforces byte caps and prose line length while allowing tables and code fences", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-deck-doc-bloat-"));
  try {
    fs.mkdirSync(path.join(tmpDir, "docs", "specs"), { recursive: true });
    const longCell = "x".repeat(arch.DOC_MAX_PROSE_LINE_CHARS + 50);
    const validDoc = [
      "# Heading",
      `| Col | \`${longCell}\` |`,
      "```text",
      longCell,
      "```",
      "Short prose paragraph.",
    ].join("\n");
    fs.writeFileSync(path.join(tmpDir, "AGENTS.md"), validDoc, "utf8");
    assert.deepEqual(arch.checkDocBloat(tmpDir, { caps: { "AGENTS.md": 4096 } }), []);

    const bloatDoc = [
      "a".repeat(arch.DOC_MAX_PROSE_LINE_CHARS + 1),
      "b".repeat(500),
    ].join("\n");
    fs.writeFileSync(path.join(tmpDir, "AGENTS.md"), bloatDoc, "utf8");
    const errs = arch.checkDocBloat(tmpDir, { caps: { "AGENTS.md": 100 } });
    assert.equal(errs.length, 2, `expected byte cap + prose line errors, got: ${errs.join("; ")}`);
    assert.ok(errs.some((e) => e.includes("Doc size bloat: AGENTS.md")));
    assert.ok(errs.some((e) => e.includes("Doc prose line bloat: AGENTS.md:1")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("scripts/lint-arch.mjs blocks concrete driver leaks, presentation adapter imports, and raw grammar markers", () => {
  const driverLeakGraph = arch.buildImportGraph({
    "readers.js": 'import { refreshCodexMembership } from "./drivers/codex.js"; export { refreshCodexMembership };',
    "aux-session-meta.js": 'export { refreshCodexMembership } from "./drivers/codex.js";',
    "usage-adapters.js": 'export const f = () => import("./drivers/minimax.js");',
    "drivers/index.js": 'import { codexDriver } from "./codex.js"; export { codexDriver };',
    "conversation.js": 'import { parseStandardJsonlConversation } from "./drivers/jsonl-helpers.js"; export { parseStandardJsonlConversation };',
  });
  const driverErrs = arch.checkLayerBoundaries(driverLeakGraph);
  assert.equal(driverErrs.length, 3);
  assert.ok(driverErrs.every((e) => e.includes("Driver boundary violation")));

  const okDriverGraph = arch.buildImportGraph({
    "drivers/index.js": 'import { codexDriver } from "./codex.js"; export { codexDriver };',
    "readers.js": 'import { getDriver } from "./drivers/index.js"; export { getDriver };',
    "conversation.js": 'import { parseStandardJsonlConversation } from "./drivers/jsonl-helpers.js"; export { parseStandardJsonlConversation };',
  });
  assert.deepEqual(arch.checkLayerBoundaries(okDriverGraph), []);

  const uiLeakGraph = arch.buildImportGraph({
    "ui/sidebar/view.js": 'import { x } from "../../adapters/codex-desktop.js"; export { x };',
    "ui/editor/editor.js": 'import { listDrivers } from "../../drivers/index.js"; export { listDrivers };',
    "main.js": 'export const f = () => import("./adapters/cursor-sessions.js");',
    "ui/settings/record.js": 'import { discoverGrokBotStorage } from "../../adapters/grok-bot-sessions.js"; export { discoverGrokBotStorage };',
    "readers.js": 'import { readCursor } from "./adapters/cursor-sessions.js"; export { readCursor };',
  });
  const uiErrs = arch.checkLayerBoundaries(uiLeakGraph);
  assert.equal(uiErrs.length, 3);
  assert.ok(uiErrs.every((e) => e.includes("Layer violation: presentation/entry module")));

  const grammarErrs = arch.checkGrammarMarkerBoundary({
    "external-state.js": 'export const f = (s) => s.includes("<!-- ad-cont:");',
    "ui/editor/editor.js": 'export const RE = /<!-- ad-cont:[a-z0-9]+:[a-f0-9]+ -->/;',
    "note-sessions.js": 'export const f = (id) => `<!-- ad-child:${id} -->`;',
    "ui/sidebar/view-projects.js": '// <!-- ad-cont:comment-only -->\nexport const PROJECT_DRAG = "application/x-agent-deck-project-folder";',
    "ui/sidebar/view-cards.js": 'export const x = "<!-- agent-deck-project:v1 abc -->";',
    "project-route.js": 'export const MARKER = "<!-- agent-deck-project:v1 ";',
    "outline.js": 'export const CONT_REF_MARKER_RE = /<!-- ad-cont:([A-Za-z0-9_-]+):[a-f0-9]+ -->/;',
    "journal-core.js": 'export const x = "<!-- ad-cont:abc:1234 -->";',
  });
  assert.equal(grammarErrs.length, 4);
  assert.ok(grammarErrs.every((e) => e.includes("Grammar boundary violation")));
});

test("scripts/lint-arch.mjs checkWikiHygiene enforces bilingual parity, sidebar coverage, valid links, and CDN image URLs", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-deck-wiki-lint-"));
  try {
    const wikiDir = path.join(tmpDir, "docs", "wiki");
    fs.mkdirSync(wikiDir, { recursive: true });
    fs.writeFileSync(path.join(wikiDir, "Home.md"), "**中文** ｜ [English](Home.en)\n\n# 首页\n", "utf8");
    fs.writeFileSync(path.join(wikiDir, "Home.en.md"), "[中文](Home) ｜ **English**\n\n# Home\n", "utf8");
    fs.writeFileSync(path.join(wikiDir, "_Sidebar.md"), "- [[首页\\|Home]]\n- [[Home\\|Home.en]]\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, "README.zh-CN.md"), "[Wiki](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Home)\n", "utf8");
    fs.writeFileSync(path.join(tmpDir, "README.md"), "[Wiki](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Home.en)\n", "utf8");
    assert.deepEqual(arch.checkWikiHygiene(tmpDir), []);

    // Add parity gap, sidebar drift, broken link, relative asset, broken README link, and EN->ZH mismatch.
    fs.writeFileSync(path.join(wikiDir, "Orphan.md"), "**中文** ｜ [English](Missing-Target)\n\n[[不存在\\|No-Such-Page]]\n<img src=\"assets/x.webp\" />\n", "utf8");
    fs.appendFileSync(path.join(tmpDir, "README.md"), "[Bad](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Ghost)\n[WrongLang](https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Home)\n");

    const errs = arch.checkWikiHygiene(tmpDir);
    assert.ok(errs.some((e) => e.includes("Wiki parity violation: docs/wiki/Orphan.md")));
    assert.ok(errs.some((e) => e.includes("Wiki sidebar drift: docs/wiki/Orphan.md")));
    assert.ok(errs.some((e) => e.includes("Wiki broken link: docs/wiki/Orphan.md:1 -> (Missing-Target)")));
    assert.ok(errs.some((e) => e.includes("Wiki broken link: docs/wiki/Orphan.md:3 -> [[...|No-Such-Page]]")));
    assert.ok(errs.some((e) => e.includes("Wiki relative asset: docs/wiki/Orphan.md:4")));
    assert.ok(errs.some((e) => e.includes("README broken wiki link: README.md references missing docs/wiki/Ghost.md")));
    assert.ok(errs.some((e) => e.includes("README wiki language mismatch: README.md links to Home instead of Home.en")));
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("scripts/lint-arch.mjs checkTestHygiene blocks vm and node:vm imports in test files", () => {
  const errs = arch.checkTestHygiene({
    "bad-static.test.mjs": 'import vm from "node:vm"; export const x = vm;',
    "bad-dynamic.test.mjs": 'export async function f() { return import("vm"); }',
    "bad-require.test.mjs": 'const vm = require("node:vm"); export { vm };',
    "good-comment.test.mjs": '// Never import node:vm here\nimport { loadPluginBundle } from "./helpers/load-plugin.mjs";\nexport { loadPluginBundle };',
  });
  assert.equal(errs.length, 3);
  assert.ok(errs.some((e) => e.includes("test/bad-static.test.mjs")));
  assert.ok(errs.some((e) => e.includes("test/bad-dynamic.test.mjs")));
  assert.ok(errs.some((e) => e.includes("test/bad-require.test.mjs")));
  assert.deepEqual(arch.checkTestHygiene({
    "ok.test.mjs": 'import { loadPluginBundle } from "./helpers/load-plugin.mjs"; export { loadPluginBundle };',
  }), []);
});

test("scripts/lint-arch.mjs checkSessionTitleBoundary catches direct menuBarAutoTitles indexing, missing imports, and duplicate classifiers", () => {
  const errs = arch.checkSessionTitleBoundary({
    "ui/sidebar/view-cards.js": 'import { resolveSessionDisplayTitle } from "../../session-title-core.js"; export const f = (s, sid) => s.menuBarAutoTitles[sid]?.title || resolveSessionDisplayTitle;',
    "menubar-state.js": 'import { resolveSessionDisplayTitle } from "./session-title-core.js"; export const f = (c, id) => c?.menuBarAutoTitles?.[id]?.title || resolveSessionDisplayTitle;',
    "recent-questions.js": 'import { resolveSessionDisplayTitle } from "./session-title-core.js"; export const f = (c, id) => c?.["menuBarAutoTitles"]?.[id] || resolveSessionDisplayTitle;',
    "client-bridge.js": "export const build = (x) => x.title;",
    "session-paths.js": "export function isPlaceholderClientTitle(t) { return !t; } const PLACEHOLDER_CLIENT_TITLES = new Set(); export { PLACEHOLDER_CLIENT_TITLES };",
    "session-titles.js": 'export const f = (s, sid) => s.menuBarAutoTitles[sid]?.title || "";',
    "session-title-core.js": 'export function isPlaceholderClientTitle(t) { return !t; } export const f = (a, sid) => a?.[sid]?.title || "";',
    "journal-session-state.js": 'export const f = (c, sid) => c?.menuBarAutoTitles?.[sid]?.title || "";',
    "journal-text.js": 'import { isNoisePathBase } from "./session-title-core.js"; export { isNoisePathBase };',
    "spiral-compat.js": "export const snap = (x) => x.title;",
    "scan-coordinator.js": 'export { spiralUsageSnapshot } from "./spiral-compat.js";',
  });
  assert.ok(errs.some((e) => e.includes("src/ui/sidebar/view-cards.js") && e.includes("menuBarAutoTitles")));
  assert.ok(errs.some((e) => e.includes("src/menubar-state.js") && e.includes("menuBarAutoTitles")));
  assert.ok(errs.some((e) => e.includes("src/recent-questions.js") && e.includes("menuBarAutoTitles")));
  assert.ok(errs.some((e) => e.includes("src/client-bridge.js") && e.includes("must import resolveSessionDisplayTitle")));
  assert.ok(errs.some((e) => e.includes("src/spiral-compat.js") && e.includes("must import resolveSessionDisplayTitle")));
  assert.ok(errs.some((e) => e.includes("src/session-paths.js") && e.includes("duplicates isPlaceholderClientTitle")));
  assert.ok(errs.some((e) => e.includes("src/session-paths.js") && e.includes("duplicates PLACEHOLDER_CLIENT_TITLES")));
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/session-titles.js ")), false);
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/session-title-core.js ")), false);
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/journal-session-state.js ")), false);
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/journal-text.js ")), false);
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/scan-coordinator.js ")), false);
  assert.equal(errs.length, 7);
});

test("scripts/lint-arch.mjs UI_SUBLAYER_ALLOW and checkUiSublayerBoundaries enforce strict UI surface DAG", () => {
  assert.equal(arch.uiSublayerOfRel("ui/icons.js"), "ui-shared");
  assert.equal(arch.uiSublayerOfRel("ui/sidebar/view.js"), "sidebar");
  assert.equal(arch.uiSublayerOfRel("main.js"), null);

  const subGraph = new Map();
  for (const [k, allowed] of Object.entries(arch.UI_SUBLAYER_ALLOW)) {
    subGraph.set(k, [...allowed].filter((dep) => dep !== k));
  }
  assert.deepEqual(arch.findImportCycles(subGraph), [], "UI_SUBLAYER_ALLOW must remain a strict DAG");
  for (const surface of Object.keys(arch.CSS_VIEW_SURFACES)) {
    assert.ok(Object.hasOwn(arch.UI_SUBLAYER_ALLOW, surface), `UI_SUBLAYER_ALLOW missing CSS_VIEW_SURFACES key "${surface}"`);
  }

  const badUiGraph = arch.buildImportGraph({
    "ui/rogue/foo.js": 'export const x = 1;',
    "ui/memory/memory-board.js": 'import "../sidebar/view.js"; export const a = 1;',
    "ui/editor/editor.js": 'import "../sidebar/view-projects.js"; export const b = 1;',
    "ui/ui-primitives.js": 'import "./modals/dialog.js"; export const c = 1;',
  });
  const subErrs = arch.checkUiSublayerBoundaries(badUiGraph);
  assert.ok(subErrs.some((e) => e.includes('unregistered sub-layer "rogue"')));
  assert.ok(subErrs.some((e) => e.includes("src/ui/memory/memory-board.js") && e.includes("sidebar")));
  assert.ok(subErrs.some((e) => e.includes("src/ui/editor/editor.js") && e.includes("sidebar")));
  assert.ok(subErrs.some((e) => e.includes("src/ui/ui-primitives.js") && e.includes("modals")));
  assert.equal(subErrs.length, 4);

  const okUiGraph = arch.buildImportGraph({
    "ui/sidebar/view.js": [
      'import "../modals/dialog.js";',
      'import "../editor/journal-sort-controls.js";',
      'import "../project-board/project-meta-modal.js";',
      'import "../icons.js";',
      'import "./view-cards.js";',
      'import "../../constants.js";',
    ].join("\n"),
  });
  assert.deepEqual(arch.checkUiSublayerBoundaries(okUiGraph), []);

  const driverToUiGraph = arch.buildImportGraph({
    "drivers/claude.js": 'import "../ui/icons.js";',
    "adapters/cursor-sessions.js": 'import "../ui/sidebar/view.js";',
  });
  const layerErrs = arch.checkLayerBoundaries(driverToUiGraph);
  assert.equal(layerErrs.length, 2);
  assert.ok(layerErrs.every((e) => e.includes("driver/adapter") && e.includes("cannot import UI module")));
});
