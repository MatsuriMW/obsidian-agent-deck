// Consolidated test suite: lint-rules.test.mjs

// --- merged from lint-rules.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { execFileSync, spawnSync } = await import('node:child_process');
const { validateStagedAssets } = await import('../scripts/check-staged-assets.mjs');
const { ESLint } = await import('eslint');
const arch = await import('../scripts/lint-arch.mjs');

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

  const clipOpt = await lintText(eslint, 'export const f = () => navigator?.clipboard?.writeText?.("x");\n', "src/memory/commands.js");
  assert.ok(clipOpt.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("writeClipboard")));

  const clipHostOk = await lintText(eslint, 'export const f = () => navigator?.clipboard?.writeText("x");\n', "src/host/host-bridge.js");
  assert.equal(clipHostOk.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);

  // 2. Bare window.open (direct & optional-chained) blocked outside host-bridge.js
  const winOpenOpt = await lintText(eslint, 'export const f = () => window?.open("https://example.com");\n', "src/dialog.js");
  assert.ok(winOpenOpt.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("openExternal")));

  // 3. Cross-realm instanceof MarkdownView/TFile/TFolder blocked outside host-bridge.js
  const instMv = await lintText(eslint, "export const f = (v) => v instanceof MarkdownView;\n", "src/journal/autolog.js");
  assert.ok(instMv.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("isMarkdownView")));

  const instTf = await lintText(eslint, "export const f = (OB, x) => x instanceof OB.TFile;\n", "src/journal/sync.js");
  assert.ok(instTf.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("isVaultFile")));

  // 4. Raw innerHTML/outerHTML writes & insertAdjacentHTML blocked everywhere
  const innerHtmlWrite = await lintText(eslint, 'export const f = (el) => { el.innerHTML = "<b>x</b>"; };\n', "src/fractal-board.js");
  assert.ok(innerHtmlWrite.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("innerHTML")));

  const innerHtmlReadOk = await lintText(eslint, "export const f = (el) => el.innerHTML;\n", "src/task-export.js");
  assert.equal(innerHtmlReadOk.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);

  const adjHtml = await lintText(eslint, 'export const f = (el) => el.insertAdjacentHTML("beforeend", "<b>x</b>");\n', "src/record-display.js");
  assert.ok(adjHtml.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("insertAdjacentHTML")));

  // 5. Hardcoded .obsidian path (string literal + template literal bypass) blocked outside allowlist
  const dotObsidian = await lintText(eslint, 'export const p = ".obsidian/plugins/agent-deck/data.json";\n', "src/plugin/commands.js");
  assert.ok(dotObsidian.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes(".obsidian")));

  const dotObsidianTpl = await lintText(eslint, 'export const p = (v) => `${v}/.obsidian/plugins/agent-deck`;\n', "src/context-core/vault-ops.js");
  assert.ok(dotObsidianTpl.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes(".obsidian")));

  const dotObsidianAllowed = await lintText(eslint, 'export const p = ".obsidian";\n', "src/context-core/config.js");
  assert.equal(dotObsidianAllowed.filter((m) => m.ruleId === "no-restricted-syntax").length, 0);

  // 6. Direct electron require() blocked outside host-bridge.js
  const electronReq = await lintText(eslint, 'export const e = () => require("electron");\n', "src/delegation/teleagent-dispatch-linux.js");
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
    ["export const f = (normalizeProjectFolder, a, b) => normalizeProjectFolder(a) === b;\n", "src/projects/folders.js"],
    ["export const f = (normalizeProjectFolder, a, b) => a !== normalizeProjectFolder(b);\n", "src/projects/session-groups.js"],
    ["export const f = (normalizeProjectRoot, a, b) => normalizeProjectRoot(a) === b;\n", "src/host/session-paths.js"],
    ["export const f = (normalizeFsPath, a, b) => a !== normalizeFsPath(b);\n", "src/context-core/config.js"],
    ["export const f = (normalizeProjectFolder, a, b) => normalizeProjectFolder(a) === b;\n", "src/context-core/shared-memory.js"],
  ]) {
    const messages = await lintText(eslint, code, file);
    assert.ok(messages.some((m) => m.ruleId === "no-restricted-syntax"), `expected violation for: ${code} (${file})`);
  }
  for (const [code, file] of [
    ["export const f = (details, k) => details[k];\n", "src/projects/folders.js"],
    ["export const f = (ev) => ev.target.details[0];\n", "src/ui/sidebar/view-projects.js"],
    ['export const f = (normalizeProjectFolder, a) => normalizeProjectFolder(a) === "";\n', "src/projects/folders.js"],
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

    fs.mkdirSync(path.join(root, "docs"));
    fs.writeFileSync(path.join(root, "docs", "stray.sqlite"), Buffer.alloc(1100 * 1024));
    fs.writeFileSync(path.join(root, "main.js"), Buffer.alloc(1200 * 1024));
    git("add", "docs/stray.sqlite", "main.js");
    const nonAssetRes = validateStagedAssets({ root, allowLarge: false });
    assert.ok(nonAssetRes.errors.some((e) => e.includes("docs/stray.sqlite") && e.includes("oversized")));
    assert.ok(!nonAssetRes.errors.some((e) => e.includes("main.js")));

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
    "infra/platform.js": 'import "../constants.js";',
    "context-core/memory-ops.js": 'import "../view.js";',
    "context-core/index.js": 'export * from "./vault-ops.js";',
    "view.js": 'import "./main.js";',
  });
  const layerErrs = arch.checkLayerBoundaries(badGraph);
  assert.equal(layerErrs.length, 4);

  // 4. File size caps & 95% headroom warnings
  const big = Array(700).fill("const x = 1;").join("\n");
  assert.equal(arch.checkFileSizes({ "main.js": big }).length, 1);
  const nearCap = Array(620).fill("const x = 1;").join("\n");
  assert.equal(arch.checkFileSizes({ "main.js": nearCap }).length, 0);
  assert.equal(arch.collectFileSizeWarnings({ "main.js": nearCap }).length, 1);
  const comfortable = Array(100).fill("const x = 1;").join("\n");
  assert.equal(arch.collectFileSizeWarnings({ "main.js": comfortable }).length, 0);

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

  // Full-repo runArchLint() runs once in lint-properties-and-proofs.test.mjs to avoid duplicate 2.5s scans.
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
    fs.mkdirSync(path.join(tmpDir, "src", "plugin"), { recursive: true });
    fs.writeFileSync(
      path.join(tmpDir, "src", "plugin", "agent-assets.js"),
      'import claude from "../../assets/agents/claude.png"; export default { claude };\n',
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
    "tracking/readers.js": 'import { refreshCodexMembership } from "../drivers/codex.js"; export { refreshCodexMembership };',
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
    "tracking/readers.js": 'import { getDriver } from "../drivers/index.js"; export { getDriver };',
    "conversation.js": 'import { parseStandardJsonlConversation } from "./drivers/jsonl-helpers.js"; export { parseStandardJsonlConversation };',
  });
  assert.deepEqual(arch.checkLayerBoundaries(okDriverGraph), []);

  const uiLeakGraph = arch.buildImportGraph({
    "ui/sidebar/view.js": 'import { x } from "../../adapters/codex-desktop.js"; export { x };',
    "ui/editor/editor.js": 'import { listDrivers } from "../../drivers/index.js"; export { listDrivers };',
    "main.js": 'export const f = () => import("./adapters/cursor-sessions.js");',
    "ui/settings/record.js": 'import { discoverGrokBotStorage } from "../../adapters/grok-bot-sessions.js"; export { discoverGrokBotStorage };',
    "tracking/readers.js": 'import { readCursor } from "../adapters/cursor-sessions.js"; export { readCursor };',
  });
  const uiErrs = arch.checkLayerBoundaries(uiLeakGraph);
  assert.equal(uiErrs.length, 3);
  assert.ok(uiErrs.every((e) => e.includes("Layer violation: presentation/entry module")));

  const grammarErrs = arch.checkGrammarMarkerBoundary({
    "tracking/external-state.js": 'export const f = (s) => s.includes("<!-- ad-cont:");',
    "ui/editor/editor.js": 'export const RE = /<!-- ad-cont:[a-z0-9]+:[a-f0-9]+ -->/;',
    "notes/sessions.js": 'export const f = (id) => `<!-- ad-child:${id} -->`;',
    "ui/sidebar/view-projects.js": '// <!-- ad-cont:comment-only -->\nexport const PROJECT_DRAG = "application/x-agent-deck-project-folder";',
    "ui/sidebar/view-cards.js": 'export const x = "<!-- agent-deck-project:v1 abc -->";',
    "projects/route.js": 'export const MARKER = "<!-- agent-deck-project:v1 ";',
    "outline.js": 'export const CONT_REF_MARKER_RE = /<!-- ad-cont:([A-Za-z0-9_-]+):[a-f0-9]+ -->/;',
    "journal/core.js": 'export const x = "<!-- ad-cont:abc:1234 -->";',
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
    "ui/sidebar/view-cards.js": 'import { resolveSessionDisplayTitle } from "../../core/session-title-core.js"; export const f = (s, sid) => s.menuBarAutoTitles[sid]?.title || resolveSessionDisplayTitle;',
    "menubar/state.js": 'import { resolveSessionDisplayTitle } from "../core/session-title-core.js"; export const f = (c, id) => c?.menuBarAutoTitles?.[id]?.title || resolveSessionDisplayTitle;',
    "notes/recent-questions.js": 'import { resolveSessionDisplayTitle } from "../core/session-title-core.js"; export const f = (c, id) => c?.["menuBarAutoTitles"]?.[id] || resolveSessionDisplayTitle;',
    "plugin/client-bridge.js": "export const build = (x) => x.title;",
    "host/session-paths.js": "export function isPlaceholderClientTitle(t) { return !t; } const PLACEHOLDER_CLIENT_TITLES = new Set(); export { PLACEHOLDER_CLIENT_TITLES };",
    "tracking/session-titles.js": 'export const f = (s, sid) => s.menuBarAutoTitles[sid]?.title || "";',
    "core/session-title-core.js": 'export function isPlaceholderClientTitle(t) { return !t; } export const f = (a, sid) => a?.[sid]?.title || "";',
    "journal/session-state.js": 'export const f = (c, sid) => c?.menuBarAutoTitles?.[sid]?.title || "";',
    "journal/text.js": 'import { isNoisePathBase } from "../core/session-title-core.js"; export { isNoisePathBase };',
    "journal/spiral-compat.js": "export const snap = (x) => x.title;",
    "host/scan-coordinator.js": 'export { spiralUsageSnapshot } from "../spiral-compat.js";',
  });
  assert.ok(errs.some((e) => e.includes("src/ui/sidebar/view-cards.js") && e.includes("menuBarAutoTitles")));
  assert.ok(errs.some((e) => e.includes("src/menubar/state.js") && e.includes("menuBarAutoTitles")));
  assert.ok(errs.some((e) => e.includes("src/notes/recent-questions.js") && e.includes("menuBarAutoTitles")));
  assert.ok(errs.some((e) => e.includes("src/plugin/client-bridge.js") && e.includes("must import resolveSessionDisplayTitle")));
  assert.ok(errs.some((e) => e.includes("src/journal/spiral-compat.js") && e.includes("must import resolveSessionDisplayTitle")));
  assert.ok(errs.some((e) => e.includes("src/host/session-paths.js") && e.includes("duplicates isPlaceholderClientTitle")));
  assert.ok(errs.some((e) => e.includes("src/host/session-paths.js") && e.includes("duplicates PLACEHOLDER_CLIENT_TITLES")));
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/tracking/session-titles.js ")), false);
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/core/session-title-core.js ")), false);
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/journal/session-state.js ")), false);
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/journal/text.js ")), false);
  assert.equal(errs.some((e) => e.startsWith("Session title boundary violation: src/host/scan-coordinator.js ")), false);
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
    "ui/sidebar/view.js": 'import "../project-board/project-task-board.js"; export const d = 1;',
  });
  const subErrs = arch.checkUiSublayerBoundaries(badUiGraph);
  assert.ok(subErrs.some((e) => e.includes('unregistered sub-layer "rogue"')));
  assert.ok(subErrs.some((e) => e.includes("src/ui/memory/memory-board.js") && e.includes("sidebar")));
  assert.ok(subErrs.some((e) => e.includes("src/ui/editor/editor.js") && e.includes("sidebar")));
  assert.ok(subErrs.some((e) => e.includes("src/ui/ui-primitives.js") && e.includes("modals")));
  assert.ok(subErrs.some((e) => e.includes("src/ui/sidebar/view.js") && e.includes("project-board")));
  assert.equal(subErrs.length, 5);

  const okUiGraph = arch.buildImportGraph({
    "ui/sidebar/view.js": [
      'import "../modals/dialog.js";',
      'import "../editor/journal-sort-controls.js";',
      'import "../attention-ruler/attention-ruler.js";',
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

}

// --- merged from design-lint.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { spawnSync } = await import('node:child_process');
const { AGENT_DECK_DESIGN_CONFIG,
  checkCssDesignRules,
  checkJsInlineDesignSlop,
  runDesignLint } = await import('../scripts/lint-design.mjs');

const ROOT_DIR = path.resolve(import.meta.dirname, "..");
const SCRIPT_PATH = path.join(ROOT_DIR, "scripts", "lint-design.mjs");

test("anti-AI-slop CSS & JS lint passes cleanly on the real agent-deck codebase", () => {
  const res = runDesignLint();
  assert.equal(res.ok, true, res.errors.join("\n"));
  assert.ok(res.cssCount >= 18);
  assert.ok(res.jsCount >= 100);
});

test("anti-AI-slop CSS rules block literal font-family, edge highlights, glows, uppercase, backdrop, gradient-text, gradients, important, and hardcoded colors", () => {
  const errs = checkCssDesignRules({
    "views/settings.css": `
      .x-card {
        font-family: "Inter", sans-serif;
        box-shadow: inset 0 1px 0 rgba(255, 255, 255, 0.14);
        border-top: 1px solid rgba(255, 255, 255, 0.12);
        text-transform: uppercase;
        letter-spacing: 0.12em;
        backdrop-filter: blur(12px);
        -webkit-background-clip: text;
        background: linear-gradient(135deg, #8b5cf6, #3b82f6);
        color: #8b5cf6;
        display: flex !important;
      }
      .x-glow {
        box-shadow: 0 0 24px rgba(139, 92, 246, 0.35);
      }
    `,
  });

  assert.ok(errs.some((e) => e.includes("[no-literal-font-family]")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("inset")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("specular border")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("24px neon/ambient glow")));
  assert.ok(errs.some((e) => e.includes("[no-uppercase-slop]") && e.includes("text-transform")));
  assert.ok(errs.some((e) => e.includes("[no-uppercase-slop]") && e.includes("letter-spacing")));
  assert.ok(errs.some((e) => e.includes("[no-backdrop-filter]")));
  assert.ok(errs.some((e) => e.includes("[no-gradient-text]")));
  assert.ok(errs.some((e) => e.includes("[no-decorative-gradient]")));
  assert.ok(errs.some((e) => e.includes("[no-hardcoded-color]")));
  assert.ok(errs.some((e) => e.includes("[no-important-slop]")));
});

test("anti-AI-slop CSS rules resist multiline, comment-injection, casing, rem/text/filter glow, logical borders, and font-shorthand bypasses", () => {
  const errs = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .x-bypass {
          FONT-FAMILY: "Inter" /* var(--font-interface) */;
          font: 600 12px "Inter", sans-serif;
          TEXT-TRANSFORM: /* hide */ UPPERCASE;
          letter-spacing: 0.12rem;
          letter-spacing: 2px;
          box-shadow:
            0 2px 4px rgba(0, 0, 0, 0.1),
            0 0 18px rgba(99, 102, 241, 0.35);
          text-shadow: 0 0 14px var(--ad-accent);
          filter: brightness(1.05) drop-shadow(0 0 12px var(--ad-accent));
          border: 1px solid rgb(255 255 255 / 12%);
          border-block-start: 1px solid rgba(255, 255, 255, 0.1);
          outline: 1px solid rgba(255, 255, 255, 0.12);
          color: oklch(0.7 0.2 280);
        }
        & .x-rem-glow {
          box-shadow: 0 0 1rem var(--ad-accent);
        }
        & .x-multiline-inset {
          box-shadow:
            inset
            0 1px 0 rgb(255 255 255 / 14%);
        }
      }
    `,
  });

  assert.equal(errs.filter((e) => e.includes("[no-literal-font-family]")).length, 2);
  assert.equal(errs.filter((e) => e.includes("[no-uppercase-slop]")).length, 3);
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("18px neon/ambient glow")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("14px neon/ambient glow in text-shadow")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("12px neon/ambient glow in drop-shadow()")));
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("1rem neon/ambient glow")));
  assert.equal(errs.filter((e) => e.includes("specular border")).length, 3);
  assert.ok(errs.some((e) => e.includes("[no-edge-highlight-or-glow]") && e.includes("inset")));
  assert.ok(errs.some((e) => e.includes("[no-hardcoded-color]")));
});

test("anti-AI-slop CSS rules allow host tokens, emoji fallbacks, dark bottom bevels, directional shadows, font shorthand, and @media print", () => {
  const errs = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .ad-panel {
          font-family: var(--ad-figure), 'Apple Color Emoji', 'Segoe UI Emoji';
          font: 12.5px/1.65 var(--ad-figure);
          letter-spacing: 1px;
          border: 1px solid var(--ad-line);
          color: var(--ad-agent, #777);
          background: color-mix(in srgb, var(--ad-accent, #746d94) 12%, transparent);
          box-shadow: inset 0 -1px 0 rgba(0, 0, 0, 0.12), 0 10px 30px rgba(0, 0, 0, 0.08);
          filter: drop-shadow(0 3px 10px rgba(0, 0, 0, 0.08));
        }
        & .ad-panel:focus-visible {
          box-shadow: 0 0 0 2px var(--interactive-accent);
        }
        @media print {
          & .ad-panel { background: #ffffff !important; color: #1a1a1a !important; }
        }
      }
    `,
    "base/tokens.css": `
      .ad-view {
        --ad-accent: #746d94;
        --ad-figure: "SF Mono", "JetBrains Mono", ui-monospace, monospace;
      }
    `,
    "views/memory-graph.css": `
      .ad-mg-hud {
        backdrop-filter: blur(10px);
      }
    `,
  }, AGENT_DECK_DESIGN_CONFIG);

  assert.deepEqual(errs, []);
});

test("JS inline style guard blocks direct, computed, Object.assign, setCssStyles/Props, and priority bypasses while allowing dynamic tokens", () => {
  const errs = checkJsInlineDesignSlop({
    "bad-ui.js": `
      const r = /https:\\/\\//;
      export function render(el) {
        el.style.fontFamily = "Inter, sans-serif";
        el.style["textTransform"] = "uppercase";
        el.style.color = "#8b5cf6";
        el.style.borderBlockStart = "1px solid rgba(255, 255, 255, 0.1)";
        el?.style?.setProperty("backdrop-filter", "blur(8px)");
        el.style["setProperty"]("color", "var(--ad-ink)", "important");
        el.style.cssText = "background: linear-gradient(90deg, #a855f7, #3b82f6)";
        el.setAttribute("style", "text-transform: uppercase");
        Object.assign(el.style, { fontFamily: "Inter", textTransform: "uppercase" });
        el.setCssStyles({ backdropFilter: "blur(8px)" });
        el.setCssProps({ "font-family": "Inter" });
      }
    `,
    "good-ui.js": `
      export function render(seg, a) {
        seg.style.background = a.color;
        seg.style.fontFamily = "var(--ad-figure)";
        seg.style.setProperty("--ad-agent", a.color);
      }
    `,
  });

  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:4") && e.includes("[no-literal-font-family]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:5") && e.includes("[no-uppercase-slop]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:6") && e.includes("[no-hardcoded-color]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:7") && e.includes("[no-edge-highlight-or-glow]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:8") && e.includes("[no-backdrop-filter]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:9") && e.includes("[no-important-slop]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:10") && e.includes("[no-decorative-gradient]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:11") && e.includes("[no-uppercase-slop]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:12") && e.includes("[no-literal-font-family]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:12") && e.includes("[no-uppercase-slop]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:13") && e.includes("[no-backdrop-filter]")));
  assert.ok(errs.some((e) => e.includes("src/bad-ui.js:14") && e.includes("[no-literal-font-family]")));
  assert.equal(errs.some((e) => e.includes("src/good-ui.js")), false);
});

test("inline suppression requires explicit '-- <reason>'", () => {
  const withoutReason = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .ad-a {
          /* design-lint-disable-next-line no-uppercase-slop */
          text-transform: uppercase;
        }
      }
    `,
  });
  assert.ok(withoutReason.some((e) => e.includes("[suppression-reason]")));
  assert.ok(withoutReason.some((e) => e.includes("[no-uppercase-slop]")));

  const withReason = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .ad-a {
          /* design-lint-disable-next-line no-uppercase-slop -- HTTP verb badge */
          text-transform: uppercase;
        }
      }
    `,
  });
  assert.deepEqual(withReason, []);
});

test("settings scope guard enforces .ad-settings root across top-level and @container/@media blocks", () => {
  const errs = checkCssDesignRules({
    "views/settings.css": `
      .ad-settings {
        & .ad-row { display: grid; }
      }
      @container ad-settings (max-width: 520px) {
        .ad-settings { & .ad-row { gap: 8px; } }
        .ad-leaked-row { gap: 4px; }
      }
      .ad-unscoped-btn { padding: 4px; }
    `,
  });
  assert.equal(errs.filter((e) => e.includes("[no-unscoped-settings-selector]")).length, 2);
  assert.ok(errs.some((e) => e.includes(".ad-leaked-row")));
  assert.ok(errs.some((e) => e.includes(".ad-unscoped-btn")));
});

test(":root pollution guard and base/inline-note.css scope guard allow scoped selectors and block global leaks", () => {
  const clean = checkCssDesignRules({
    "base/tokens.css": ".ad-view { --ad-accent: #746d94; }\n",
    "base/pills.css": ":is(.ad-view, .ad-pill) { --ad-pill-radius: 999px; }\n",
    "base/inline-note.css": ":is(.ad-pill, .ad-cont-badge) { --ad-inline-focus: var(--ad-board-accent, #5e636c); }\n.markdown-source-view.mod-cm6 .ad-view-toggle { opacity: .45; }\n",
  });
  assert.deepEqual(clean, []);

  const leaks = checkCssDesignRules({
    "base/tokens.css": ":root { --ad-accent: #746d94; }\n",
    "base/pills.css": ":root { --ad-pill-radius: 999px; }\n",
    "base/inline-note.css": ":root { --ad-inline-focus: #5e636c; }\nspan { opacity: .5; }\n",
  });
  assert.equal(leaks.filter((e) => e.includes("[no-global-root-pollution]")).length, 3);
  assert.ok(leaks.some((e) => e.includes("[no-unscoped-selector]") && e.includes('Selector "span"')));
});

test("E2E CLI: spawns lint-design.mjs against real repo and clean/mutated temp workspaces", () => {
  const realCli = spawnSync(process.execPath, [SCRIPT_PATH], { cwd: ROOT_DIR, encoding: "utf8" });
  assert.equal(realCli.status, 0, realCli.stderr);
  assert.match(realCli.stdout, /PASS lint-design:/);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-design-e2e-"));
  try {
    fs.mkdirSync(path.join(tmp, "src", "styles", "base"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "src", "styles", "views"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "src", "styles", "base", "tokens.css"), ".ad-view { --ad-accent: #746d94; }\n");
    fs.writeFileSync(path.join(tmp, "src", "styles", "views", "settings.css"), ".ad-settings { & .ad-row { color: var(--ad-accent); } }\n");
    fs.writeFileSync(path.join(tmp, "src", "view.js"), 'export const ok = (el, c) => { el.style.background = c; };\n');

    const cleanCli = spawnSync(process.execPath, [SCRIPT_PATH, "--root", tmp], { encoding: "utf8" });
    assert.equal(cleanCli.status, 0, cleanCli.stderr);
    assert.match(cleanCli.stdout, /PASS lint-design: 2 CSS \+ 1 JS files/);

    // Mutate temp workspace with CSS, JS Object.assign, and unscoped settings violations
    fs.appendFileSync(path.join(tmp, "src", "styles", "views", "settings.css"), "\n.ad-leak { font-family: Inter; }\n");
    fs.appendFileSync(path.join(tmp, "src", "view.js"), 'export const bad = (el) => { Object.assign(el.style, { textTransform: "uppercase" }); };\n');

    const badCli = spawnSync(process.execPath, [SCRIPT_PATH, "--root", tmp], { encoding: "utf8" });
    assert.equal(badCli.status, 1);
    assert.match(badCli.stderr, /src\/styles\/views\/settings\.css:3 \[no-unscoped-settings-selector\]/);
    assert.match(badCli.stderr, /src\/styles\/views\/settings\.css:3 \[no-literal-font-family\]/);
    assert.match(badCli.stderr, /src\/view\.js:2 \[no-uppercase-slop\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("all ItemView root classes receive scoped CSS variables in base/tokens.css & base/pills.css", () => {
  const tokensCss = fs.readFileSync(path.join(ROOT_DIR, "src", "styles", "base", "tokens.css"), "utf8");
  const pillsCss = fs.readFileSync(path.join(ROOT_DIR, "src", "styles", "base", "pills.css"), "utf8");
  for (const cls of [".ad-view", ".ad-review", ".ad-mem-graph", ".ad-memory-board", ".ad-inbox"]) {
    assert.ok(tokensCss.includes(cls), `tokens.css includes ItemView root ${cls}`);
    assert.ok(pillsCss.includes(cls), `pills.css includes ItemView root ${cls}`);
  }
});

}

// --- merged from protocol-golden.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: path } = await import('node:path');

const { HOST_CAPABILITY_KEYS,
  createHostCapabilities,
  isMarkdownView,
  isVaultFile,
  isVaultFolder,
  vaultConfigDir } = await import('../src/host/host-bridge.js');
const { CLIENT_BRIDGE_SCHEMA_VERSION,
  PLUGIN_API_VERSION,
  CLIENT_BRIDGE_COMMANDS,
  PLUGIN_API_METHODS,
  PLUGIN_API_META_KEYS,
  createClientBridge } = await import('../src/plugin/client-bridge.js');
const { contextCore } = await import('../src/context-core/index.js');
const { extractPluginApiObjectKeys } = await import('../scripts/lint-arch.mjs');

const ROOT_DIR = path.resolve(import.meta.dirname, "..");

test("protocol golden contracts lock plugin.api v1, clientBridge v1, host capabilities, and contextCore", () => {
  const golden = JSON.parse(
    fs.readFileSync(path.join(ROOT_DIR, "test/fixtures/protocol-golden.json"), "utf8"),
  );

  // 1. plugin.api v1
  assert.equal(PLUGIN_API_VERSION, golden.pluginApiV1.version);
  assert.deepEqual([...PLUGIN_API_METHODS].sort(), golden.pluginApiV1.methodsSorted);
  assert.deepEqual([...PLUGIN_API_META_KEYS].sort(), golden.pluginApiV1.metaKeysSorted);

  const mainSource = fs.readFileSync(path.join(ROOT_DIR, "src/main.js"), "utf8");
  const actualApiKeys = extractPluginApiObjectKeys(mainSource).sort();
  const expectedApiKeys = [...PLUGIN_API_METHODS, ...PLUGIN_API_META_KEYS].sort();
  assert.deepEqual(actualApiKeys, expectedApiKeys);

  // 2. clientBridge v1
  assert.equal(CLIENT_BRIDGE_SCHEMA_VERSION, golden.clientBridgeV1.schemaVersion);
  assert.deepEqual([...CLIENT_BRIDGE_COMMANDS].sort(), golden.clientBridgeV1.commandsSorted);

  const fakePlugin = {
    manifest: { version: "1.13.47" },
    vaultPath: "/tmp/test-vault",
    app: { vault: { configDir: ".outline-journal", getName: () => "TestVault" } },
    settings: { dayCutoff: 0, menuBarPinnedSids: [] },
    isLocalTrackingEnabled: () => true,
    buildMenuBarState: () => ({ nowCount: 0, updatedAt: 123456 }),
    liveSessions: () => [],
  };
  const bridge = createClientBridge(fakePlugin, { homeDir: "/tmp/ad-home-test" });
  const stableSnap = bridge.snapshot({ includeLive: false });
  assert.equal(stableSnap.schemaVersion, golden.clientBridgeV1.schemaVersion);
  assert.equal(stableSnap.source, "agent-deck");
  assert.equal(stableSnap.configDir, ".outline-journal");
  assert.equal("updatedAt" in stableSnap, false);
  assert.equal("generatedAt" in stableSnap, false);

  const liveSnap = bridge.snapshot({ includeLive: true });
  assert.equal(typeof liveSnap.generatedAt, "number");

  // 3. Host capabilities & cross-realm guards
  assert.deepEqual([...HOST_CAPABILITY_KEYS].sort(), golden.hostCapabilitiesV1.keysSorted);
  const ojCaps = createHostCapabilities({
    isDesktopHost: true,
    vault: { configDir: ".outline-journal" },
    hostBridge: {
      managesPluginUpdates: true,
      openExternal: async () => true,
      writeClipboard: () => {},
    },
    localTracking: { isEnabled: () => false },
  });
  assert.deepEqual(Object.keys(ojCaps).sort(), golden.hostCapabilitiesV1.keysSorted);
  assert.equal(ojCaps.isDesktopHost, true);
  assert.equal(ojCaps.managesPluginUpdates, true);
  assert.equal(ojCaps.hasOpenExternal, true);
  assert.equal(ojCaps.hasWriteClipboard, true);
  assert.equal(ojCaps.hasPickFolder, false);
  assert.equal(ojCaps.hasLocalTracking, true);
  assert.equal(ojCaps.configDir, ".outline-journal");
  assert.equal(vaultConfigDir({}), ".obsidian");

  class ForeignMarkdownView { getViewType() { return "markdown"; } }
  class ForeignGraphView { getViewType() { return "graph"; } }
  assert.equal(isMarkdownView(new ForeignMarkdownView()), true);
  assert.equal(isMarkdownView({ editor: {}, file: { path: "a.md" } }), true);
  assert.equal(isMarkdownView(new ForeignGraphView()), false);
  assert.equal(isMarkdownView(null), false);

  assert.equal(isVaultFile({ path: "a.md", extension: "md" }), true);
  assert.equal(isVaultFile({ path: "dir", children: [] }), false);
  assert.equal(isVaultFolder({ path: "dir", children: [] }), true);
  assert.equal(isVaultFolder({ path: "a.md", extension: "md" }), false);

  // 4. contextCore contract
  assert.deepEqual([...contextCore.CONFIG_DIRS], golden.contextCoreV1.configDirs);
  assert.equal(contextCore.INDEX_VERSION, golden.contextCoreV1.indexVersion);
  assert.equal(contextCore.FTS_SCHEMA_VERSION, golden.contextCoreV1.ftsSchemaVersion);
  assert.equal(typeof contextCore.loadVaultIndex, "function");
  assert.equal(typeof contextCore.verifyMcpHandshake, "function");
});

test("checkDirectiveComments enforces reasoned suppress directives and bans @ts-ignore", async () => {
  const arch = await import("../scripts/lint-arch.mjs");
  const errs = arch.checkDirectiveComments({
    "core/bad.js": [
      "// eslint-disable-next-line no-control-regex",
      "/* eslint-disable */",
      "// @ts-ignore -- banned even with reason",
      "// @ts-expect-error",
      "export const a = 1;",
    ].join("\n"),
    "core/good.js": [
      "// eslint-disable-next-line no-control-regex -- Strip ANSI escape sequences",
      "/* eslint-disable -- Vendored parser */",
      "// @ts-expect-error -- Obsidian internal property",
      "export const b = 1;",
    ].join("\n"),
    "core/safe.js": 'export const s = "// eslint-disable-next-line foo // @ts-ignore // @ts-expect-error";',
  });
  assert.equal(errs.length, 4, errs.join("; "));
  assert.ok(errs.some((e) => e.includes("src/core/bad.js:1")));
  assert.ok(errs.some((e) => e.includes("src/core/bad.js:2")));
  assert.ok(errs.some((e) => e.includes("src/core/bad.js:3") && e.includes("@ts-ignore")));
  assert.ok(errs.some((e) => e.includes("src/core/bad.js:4") && e.includes("@ts-expect-error")));
});

test("checkRootFlatnessRatchet blocks new root files and flags stale legacy entries", async () => {
  const arch = await import("../scripts/lint-arch.mjs");
  assert.equal(arch.LEGACY_ROOT_JS_FILES.size, 0, "LEGACY_ROOT_JS_FILES must stay empty after Batch 8");
  assert.ok(arch.ALLOWED_ROOT_FOUNDATION_FILES.has("main.js"));
  assert.deepEqual(
    arch.checkRootFlatnessRatchet(["main.js", "constants.js", "legacy.js", "core/new.js"], new Set(["legacy.js"])),
    [],
  );
  const errs = arch.checkRootFlatnessRatchet(
    ["main.js", "unregistered.js", "core/moved.js"],
    new Set(["stale-moved.js"]),
  );
  assert.equal(errs.length, 2, errs.join("; "));
  assert.ok(errs.some((e) => e.includes("src/unregistered.js")));
  assert.ok(errs.some((e) => e.includes("stale-moved.js")));
  for (const dir of Object.keys(arch.SEMANTIC_DIR_HINTS)) {
    assert.ok(
      errs.some((e) => e.includes("src/unregistered.js") && e.includes(dir)),
      `Root flatness hint must include ${dir}`,
    );
  }
});

test("checkGenericFilenameRatchet enforces zero-legacy names, allows scoped domain paths, and verifies hint dirs", async () => {
  const arch = await import("../scripts/lint-arch.mjs");
  const hintDirs = Object.keys(arch.SEMANTIC_DIR_HINTS);
  for (const dir of hintDirs) {
    assert.ok(fs.existsSync(path.join(ROOT_DIR, "src", dir)), `SEMANTIC_DIR_HINTS dir must exist: src/${dir}`);
  }
  assert.equal(arch.LEGACY_GENERIC_FILES.size, 0);

  const errs = arch.checkGenericFilenameRatchet({
    "core/helpers.js": "",
    "ui/common.js": "",
    "ui/sub/utils.js": "",
    "service.js": "",
    "core/manager.js": "",
    "ui/sidebar/service.js": "",
    "drivers/jsonl-helpers.js": "",
  });
  assert.equal(errs.length, 5, errs.join("\n"));
  for (const bad of ["src/core/helpers.js", "src/ui/common.js", "src/ui/sub/utils.js", "src/service.js", "src/core/manager.js"]) {
    const hit = errs.find((e) => e.includes(bad));
    assert.ok(hit, `Expected error for ${bad}, got:\n${errs.join("\n")}`);
    for (const dir of hintDirs) {
      assert.ok(hit.includes(dir), `Expected hint dir ${dir} in: ${hit}`);
    }
  }
  assert.ok(!errs.some((e) => e.includes("ui/sidebar/service.js")));
  assert.ok(!errs.some((e) => e.includes("drivers/jsonl-helpers.js")));

  const stale = arch.checkGenericFilenameRatchet({ "drivers/jsonl-helpers.js": "" }, new Set(["core/old-utils.js"]));
  assert.equal(stale.length, 1);
  assert.ok(stale[0].includes("stale entry") && stale[0].includes("src/core/old-utils.js"));

  const bypass = arch.checkGenericFilenameRatchet({
    "./core/service.js": "",
    "core//service.js": "",
    "/core/service.js": "",
  });
  assert.equal(bypass.length, 1, bypass.join("\n"));
  assert.ok(bypass[0].includes("src/core/service.js"), bypass[0]);
});

test("checkExportedFunctionCap blocks bloated new modules, skips exempt files, and flags stale ratchets", async () => {
  const arch = await import("../scripts/lint-arch.mjs");
  const makeExports = (n) => Array.from({ length: n }, (_, i) => {
    if (i === 0) return "export default function f0() {}";
    if (i % 3 === 1) return `export const f${i} = () => {};`;
    if (i % 3 === 2) return `export const f${i} = function() {};`;
    return `export function f${i}() {}`;
  }).join("\n");
  const listExportModule = [
    ...Array.from({ length: 20 }, (_, i) => `function lf${i}() {}`),
    "export default () => {};",
    `export { ${Array.from({ length: 20 }, (_, i) => `lf${i}`).join(", ")}, lf0 as lf0Alias };`,
    'export { reexported } from "./other.js";',
  ].join("\n");

  const errs = arch.checkExportedFunctionCap(
    {
      "core/exact-20.js": makeExports(20),
      "core/bloated.js": makeExports(21),
      "./core//list-bloated.js": listExportModule,
      "core/legacy-big.js": makeExports(25),
      "core/shrunk.js": makeExports(10),
      "core/index.js": makeExports(25),
      "core/constants.js": makeExports(25),
      "core/i18n.js": makeExports(25),
      "core/types.js": makeExports(25),
      "core/api-contract.js": makeExports(25),
    },
    { maxExports: 20, legacySet: new Set(["core/legacy-big.js", "core/shrunk.js", "core/deleted.js"]) },
  );
  assert.equal(errs.length, 4, errs.join("\n"));
  assert.ok(!errs.some((e) => e.includes("exact-20.js")));
  assert.ok(errs.some((e) => e.includes("src/core/bloated.js") && e.includes("21")));
  assert.ok(errs.some((e) => e.includes("src/core/list-bloated.js") && e.includes("21")));
  assert.ok(errs.some((e) => e.includes("stale entry") && e.includes("src/core/shrunk.js")));
  assert.ok(errs.some((e) => e.includes("stale entry") && e.includes("src/core/deleted.js")));
});

test("Obsidian Community Review ESLint guards block localStorage, console.log/info, empty catch, and irregular whitespace", async () => {
  const { ESLint } = await import("eslint");
  const eslint = new ESLint({
    cwd: ROOT_DIR,
    overrideConfigFile: path.join(ROOT_DIR, "eslint.config.mjs"),
  });
  const lintText = async (code, relPath) => (
    await eslint.lintText(code, { filePath: path.join(ROOT_DIR, relPath) })
  ).flatMap((r) => r.messages);
  for (const [code, ruleId] of [
    ['export const f = () => localStorage.getItem("k");\n', "no-undef"],
    ['export const f = () => window.localStorage.getItem("k");\n', "no-restricted-syntax"],
    ['export const f = () => window["sessionStorage"].setItem("k", "v");\n', "no-restricted-syntax"],
    ['export const f = () => console.log("hi");\n', "no-console"],
    ['export const f = () => console.info("hi");\n', "no-console"],
    ['export const f = (g) => { try { return g(); } catch {} return 0; };\n', "no-empty"],
    ['export const f = () => `a\u3000b`;\n', "no-irregular-whitespace"],
  ]) {
    const msgs = await lintText(code, "src/example.js");
    assert.ok(msgs.some((m) => m.ruleId === ruleId), `expected ${ruleId} for: ${JSON.stringify(code)} (got ${JSON.stringify(msgs)})`);
  }
  for (const code of [
    'export const f = () => console.debug("ok");\n',
    'export const f = () => console.warn("ok");\n',
    'export const f = (g) => { try { return g(); } catch { /* ok */ } return 0; };\n',
  ]) {
    const msgs = await lintText(code, "src/example.js");
    assert.equal(msgs.length, 0, `expected allow for ${JSON.stringify(code)}, got ${JSON.stringify(msgs)}`);
  }
});

test("checkLockfileIntegrity accepts valid repo lockfile and catches missing transitive/optional deps", async () => {
  const { checkLockfileIntegrity } = await import("../scripts/lint-arch.mjs");
  assert.deepEqual(checkLockfileIntegrity(ROOT_DIR), []);
  const bad = checkLockfileIntegrity({
    packages: {
      "": { devDependencies: { "@napi-rs/wasm-runtime": "1.0.0" } },
      "node_modules/@napi-rs/wasm-runtime": {
        dependencies: { "@emnapi/core": "2.0.0-beta.3" },
        optionalDependencies: { "@emnapi/runtime": "2.0.0-beta.3" },
      },
    },
  });
  assert.equal(bad.length, 2, bad.join("; "));
  assert.ok(bad.some((e) => e.includes("@emnapi/core")));
  assert.ok(bad.some((e) => e.includes("@emnapi/runtime")));
  const okNested = checkLockfileIntegrity({
    packages: {
      "node_modules/a/node_modules/b": { dependencies: { shared: "1.0.0" } },
      "node_modules/shared": { version: "1.0.0" },
    },
  });
  assert.deepEqual(okNested, []);
});

test("checkMemoryIdSingleSource blocks hardcoded /^m-[...]/ regex outside src/memory/graph.js", async () => {
  const { checkMemoryIdSingleSource } = await import("../scripts/lint-arch.mjs");
  const badLit = checkMemoryIdSingleSource({
    "context-core/memory-ops.js": "export const f = (s) => /^m-[a-f0-9]+$/i.test(s);\n",
  });
  assert.equal(badLit.length, 1);
  assert.match(badLit[0], /MEMORY_ID_RE/);
  const badCtor = checkMemoryIdSingleSource({
    "context-core/mcp.js": 'export const r = new RegExp("^m-[a-z0-9-]+$", "i");\n',
  });
  assert.equal(badCtor.length, 1);
  assert.match(badCtor[0], /MEMORY_ID_RE/);
  assert.deepEqual(checkMemoryIdSingleSource({
    "memory/graph.js": "export const MEMORY_ID_RE = /^m-[a-z0-9-]+$/i;\n",
    "context-core/mcp.js": 'import { MEMORY_ID_RE } from "./memory-ops.js"; export const f = (s) => MEMORY_ID_RE.test(s);\n',
  }), []);
});

test("ESLint blocks direct .then/.catch/.finally chaining on optional calls", async () => {
  const { ESLint } = await import("eslint");
  const eslint = new ESLint({
    cwd: ROOT_DIR,
    overrideConfigFile: path.join(ROOT_DIR, "eslint.config.mjs"),
  });
  const lintText = async (code, relPath) => (
    await eslint.lintText(code, { filePath: path.join(ROOT_DIR, relPath) })
  ).flatMap((r) => r.messages);
  for (const bad of [
    "export const f = (a) => a?.b?.().catch(() => {});\n",
    "export const f = (a) => a.b?.().then(() => {});\n",
    "export const f = (a) => (a?.b?.()).catch(() => {});\n",
    "export const f = (a) => a?.b().finally(() => {});\n",
  ]) {
    const msgs = await lintText(bad, "src/sample.js");
    assert.ok(msgs.some((m) => m.ruleId === "no-restricted-syntax" && m.message.includes("optional")), `expected error for: ${bad}`);
  }
  for (const ok of [
    "export const f = (a) => Promise.resolve(a?.b?.()).catch(() => {});\n",
    "export const f = (a) => a?.b?.()?.catch?.(() => {});\n",
    "export const f = (fn) => fn().catch(() => {});\n",
  ]) {
    const msgs = await lintText(ok, "src/sample.js");
    assert.equal(msgs.filter((m) => m.ruleId === "no-restricted-syntax").length, 0, `unexpected error for: ${ok}`);
  }
});

test("P0 static guardrails (B1-B4, RL1-RL3) catch violations, bypasses, and honor narrow allowlists", async () => {
  const { default: fs } = await import("node:fs");
  const { default: os } = await import("node:os");
  const { default: path } = await import("node:path");
  const arch = await import("../scripts/lint-arch.mjs");
  // B1: unawaited fc.assert() blocked; awaited / returned / assigned allowed
  assert.equal(arch.checkTestHygiene({
    "prop.test.mjs": 'test("x", () => { fc.assert(fc.property(fc.integer(), () => true)); });\n',
  }).filter((e) => e.includes("fc.assert")).length, 1);
  assert.deepEqual(arch.checkTestHygiene({
    "prop.test.mjs": 'test("x", async () => { await fc.assert(fc.property(fc.integer(), () => true)); });\n',
  }), []);
  assert.deepEqual(arch.checkTestHygiene({
    "prop.test.mjs": 'test("x", () => { return fc["assert"](fc.property(fc.integer(), () => true)); });\n',
  }), []);

  // B2: unsafe Number(...) || 0 on token fields blocked outside owner file
  const b2Bad = arch.checkSafeTokenCoercion({
    "adapters/foo.js": "export const f = (u) => Number(u.output_tokens) || 0;\nexport const g = (u) => Number(u.out) || 0;\nexport const h = (u) => Number(u.outTok) || 0;\n",
  });
  assert.equal(b2Bad.length, 3);
  assert.match(b2Bad[0], /safeNonNegFinite/);
  assert.deepEqual(arch.checkSafeTokenCoercion({
    "adapters/transcript-usage-core.js": "export const f = (u) => Number(u.output_tokens) || 0;\n",
    "adapters/foo.js": "export const f = (r) => Number(r.updatedAt) || 0;\nexport const t = (x) => Number(x.timeout) || 0;\nexport const l = (x) => Number(x.layout) || 0;\nexport const rt = (x) => Number(x.route) || 0;\n",
  }), []);

  // B3: UTC Date.parse on YYYY-MM-DD blocked in memory/dream modules and YMD-guarded && branches; || RHS and Number.isFinite validity allowed
  assert.equal(arch.checkNoUtcDateParseYmd({
    "core/memory-query-core.js": "export const f = (d, now) => now >= Date.parse(d);\n",
  }).length, 1);
  assert.equal(arch.checkNoUtcDateParseYmd({
    "other.js": 'export const f = (d) => /^\\d{4}-\\d{2}-\\d{2}$/.test(d) && Date.parse(d) > 0;\n',
  }).length, 1);
  assert.deepEqual(arch.checkNoUtcDateParseYmd({
    "other.js": 'export const f = (d) => /^\\d{4}-\\d{2}-\\d{2}$/.test(d) || Date.parse(d);\n',
  }), []);
  assert.deepEqual(arch.checkNoUtcDateParseYmd({
    "core/memory-query-core.js": "export const f = (d) => /^\\d{4}-\\d{2}-\\d{2}$/.test(d) && Number.isFinite(Date.parse(d));\n",
  }), []);

  // RL1 cross-host Windows path simulation regression (real win32 path with platform="darwin")
  const { platformBasename, platformIsAbsolute } = await import("../src/infra/platform.js");
  assert.equal(platformBasename("C:\\Users\\runner\\bin\\node", "darwin"), "node");
  assert.equal(platformIsAbsolute("C:\\Users\\runner\\bin\\node", "darwin"), true);

  // B4: raw spawn/execFile and bare .kill() blocked in agent subprocess modules
  const b4Bad = arch.checkAgentSubprocessBoundary({
    "adapters/x.js": 'import { spawn } from "node:child_process"; export const run = () => { const c = spawn("a", []); c.kill("SIGTERM"); };\n',
  });
  assert.equal(b4Bad.length, 2);
  assert.deepEqual(arch.checkAgentSubprocessBoundary({
    "adapters/x.js": 'import { spawnCli, killChildProcess } from "../security.js"; export const run = () => { const c = spawnCli("a", []); killChildProcess(c); };\n',
    "security.js": 'import { spawn } from "node:child_process"; export const s = () => spawn("a", []);\n',
  }), []);

  // RL1: host-dependent path parsing primitives blocked in platform-parameterized functions even without hasExplicit
  const rl1Bad = arch.checkPlatformPathPrimitives({
    "infra/sample.js": 'import path from "node:path"; export function isNode(f, platform = process.platform) { return path.basename(f) === "node"; }\n',
  });
  assert.equal(rl1Bad.length, 1);
  assert.match(rl1Bad[0], /path\.basename/);
  assert.deepEqual(arch.checkPlatformPathPrimitives({
    "infra/sample.js": 'import path from "node:path"; export function isNode(f, platform = process.platform) { const p = platform === "win32" ? path.win32 : path.posix; return p.basename(f) === "node"; }\n',
  }), []);

  // RL2: unregistered setLocalConfig / SQL IN keys caught
  const rl2Bad = arch.checkLocalConfigKeysSync({
    "tracking/local-state-db.js": 'export const LOCAL_CONFIG_KEYS = Object.freeze(["a"]); export const LOCAL_CONFIG_DERIVED_KEYS = Object.freeze(["b"]);\n',
    "writer.js": 'db.setLocalConfig(vk, { a: 1, rogueKey: 2 }); const q = "SELECT key FROM local_config WHERE vault_key = ? AND key IN (\'a\', \'badSqlKey\')";\n',
  });
  assert.equal(rl2Bad.length, 2);
  assert.ok(rl2Bad.some((e) => e.includes("rogueKey")));
  assert.ok(rl2Bad.some((e) => e.includes("badSqlKey")));
  assert.deepEqual(arch.checkLocalConfigKeysSync({
    "tracking/local-state-db.js": 'export const LOCAL_CONFIG_KEYS = Object.freeze(["a"]); export const LOCAL_CONFIG_DERIVED_KEYS = Object.freeze(["b"]);\n',
    "writer.js": 'db.setLocalConfig(vk, { a: 1, b: 2 });\n',
  }), []);

  // RL3: shorthand `ASSET_VERSION = N` rejected in docs/specs/*.md
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "ad-rl3-"));
  try {
    fs.mkdirSync(path.join(tmpRoot, "docs", "specs"), { recursive: true });
    fs.writeFileSync(path.join(tmpRoot, "docs", "specs", "architecture-and-boundaries.md"), "| x | `ASSET_VERSION = 32` |\n");
    fs.writeFileSync(path.join(tmpRoot, "docs", "specs", "data-and-markdown-contracts.md"), "ok\n");
    const rl3Errs = arch.checkSpecAndVersionSync(tmpRoot, [], {});
    assert.ok(rl3Errs.some((e) => e.includes("shorthand") && e.includes("ASSET_VERSION = 32")));
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test("PR 1 Shift-Left guards catch viewType duplication, duplicate field-shell resets, and form-shell ratchet drift", async () => {
  const arch = await import("../scripts/lint-arch.mjs");
  const design = await import("../scripts/lint-design.mjs");

  // 1. checkViewTypeSingleSource: literal + template bypass caught; canonical owner allowed
  const vtBad = arch.checkViewTypeSingleSource({
    "projects/attention-model.js": 'export const PROJECT_TASK_BOARD_TYPE = "agent-deck-project-task-board";\n',
    "ui/a.js": 'export const x = "agent-deck-project-task-board";\n',
    "ui/b.js": "export const y = `agent-deck-project-task-board`;\n",
    "ui/ok.js": 'import { PROJECT_TASK_BOARD_TYPE } from "../projects/attention-model.js"; export const z = PROJECT_TASK_BOARD_TYPE;\n',
  });
  assert.equal(vtBad.length, 2);
  assert.ok(vtBad.some((e) => e.includes("src/ui/a.js")));
  assert.ok(vtBad.some((e) => e.includes("src/ui/b.js")));

  // 2. [no-duplicate-field-shell-reset]: views/* redundant outline/border resets caught; base/forms.css & layout-only rules allowed
  const cssBad = design.checkCssDesignRules({
    "base/forms.css": ".ad-search__input { border: 0; outline: none; }\n",
    "views/sample.css": ".ad-ptb-search__input { height: 100%; outline: none; border: 0; }\n",
    "views/nested.css": ".ad-view { & .ad-search__input { &:focus-visible { outline: 0; } } }\n",
    "views/ok.css": ".ad-ptb-search__input { height: 100%; padding: 0; }\n",
  });
  const dupHits = cssBad.filter((e) => e.includes("no-duplicate-field-shell-reset"));
  assert.equal(dupHits.length, 3);
  assert.ok(dupHits.some((e) => e.includes("views/sample.css") && e.includes("outline: none")));
  assert.ok(dupHits.some((e) => e.includes("views/sample.css") && e.includes("border: 0")));
  assert.ok(dupHits.some((e) => e.includes("views/nested.css") && e.includes("outline: 0")));

  // 3. checkFormShellRatchet: new violations, attr.type variant, allowed legacy, form-shells owner, and stale ratchet
  const fsErrs = design.checkFormShellRatchet({
    "ui/form-shells.js": 'p.createEl("input", { attr: { type: "search" } });\n',
    "ui/legacy-sel.js": 'p.createEl("select", { cls: "ad-input" });\n',
    "ui/new-sel.js": 'p.createEl("select", { cls: "ad-input ad-wide" });\n',
    "ui/new-search.js": 'p.createEl("input", { type: "search" });\n',
    "ui/new-search-attr.js": 'p.createEl("input", { attr: { type: "search" } });\n',
    "ui/good.js": 'p.createEl("select", { cls: "ad-select" });\n',
  }, {
    legacySelectAdInput: ["ui/legacy-sel.js", "ui/stale-sel.js"],
    legacyRawSearchInput: ["ui/stale-search.js"],
  });
  assert.equal(fsErrs.length, 5);
  assert.ok(fsErrs.some((e) => e.includes("ui/new-sel.js")));
  assert.ok(fsErrs.some((e) => e.includes("ui/new-search.js")));
  assert.ok(fsErrs.some((e) => e.includes("ui/new-search-attr.js")));
  assert.ok(fsErrs.some((e) => e.includes("stale entry") && e.includes("ui/stale-sel.js")));
  assert.ok(fsErrs.some((e) => e.includes("stale entry") && e.includes("ui/stale-search.js")));
});

test("domain-to-UI ratchet blocks new reverse imports, allows legacy edges, and flags stale entries", async () => {
  const arch = await import("../scripts/lint-arch.mjs");
  const g = arch.buildImportGraph({
    "projects/new.js": 'import "../ui/icons.js"; export const a = 1;\n',
    "delegation/new.js": 'import "../ui/icons.js"; export const b = 1;\n',
    "notes/new.js": 'import "../ui/icons.js"; export const c = 1;\n',
    "delegation/payload.js": 'import "../ui/record-views/record-menu.js"; export const d = 1;\n',
    "projects/task-index.js": 'import "../journal/tree.js"; export const e = 1;\n',
  });
  const errs = arch.checkLayerBoundaries(g, {
    legacyDomainToUi: new Set([
      "delegation/payload.js -> ui/record-views/record-menu.js",
      "projects/task-index.js -> ui/keyword/task-status.js",
    ]),
    checkDomainUiStale: true,
  });
  assert.equal(errs.length, 4);
  assert.ok(errs.some((e) => e.includes("src/projects/new.js") && e.includes("ui/icons.js")));
  assert.ok(errs.some((e) => e.includes("src/delegation/new.js") && e.includes("ui/icons.js")));
  assert.ok(errs.some((e) => e.includes("src/notes/new.js") && e.includes("ui/icons.js")));
  assert.ok(errs.some((e) => e.includes("stale entry") && e.includes("projects/task-index.js -> ui/keyword/task-status.js")));
});

}
