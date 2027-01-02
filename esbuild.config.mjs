import esbuild from "esbuild";
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { syncMenuBarSwift } from "./scripts/sync-menubar-swift.mjs";
import { MOBILE_CLOSURE_BANNER, createMobileNodeBridgePlugin } from "./scripts/esbuild-mobile-shims.mjs";

syncMenuBarSwift();

const watch = process.argv.includes("--watch");
const pkg = JSON.parse(fs.readFileSync("package.json", "utf8"));
const constantsText = fs.readFileSync("src/constants.js", "utf8");
const mqVer = Number(/MEMORY_QUERY_ASSET_VERSION\s*=\s*(\d+)/.exec(constantsText)?.[1] || 1);
const mcpVer = Number(/MEMORY_MCP_ASSET_VERSION\s*=\s*(\d+)/.exec(constantsText)?.[1] || 1);
const banner = `/* Agent Deck ${pkg.version} — AGPL-3.0-only — https://github.com/MatsuriMW/obsidian-agent-deck */`;

const jsOptions = {
  entryPoints: ["src/main.js"],
  bundle: true,
  outfile: "main.js",
  format: "cjs",
  platform: "node",
  target: "es2020",
  charset: "utf8",
  minifyWhitespace: true,
  minifySyntax: true,
  minifyIdentifiers: true,
  plugins: [
    { name: "runtime-memory-scripts", setup: embedRuntimeMemoryScripts },
    { name: "scan-worker-bundle", setup: embedScanWorker },
    { name: "compressed-embedded-assets", setup: compressEmbeddedAssets },
    createMobileNodeBridgePlugin(),
  ],
  external: ["obsidian", "@codemirror/view", "@codemirror/state", "@codemirror/language"],
  loader: { ".swift": "text", ".png": "dataurl" },
  banner: { js: `${banner}\n${MOBILE_CLOSURE_BANNER}` },
  footer: { js: "module.exports = module.exports.default;" },
  logLevel: "info",
  sourcemap: false,
  legalComments: "none",
};

const cssOptions = {
  entryPoints: ["src/styles/index.css"],
  bundle: true,
  outfile: "styles.css",
  target: "chrome108",
  banner: { css: `${banner}\n/* Generated from src/styles/ by \`npm run build\` — do not edit styles.css directly. */` },
  logLevel: "info",
};

const cliOptions = {
  entryPoints: ["src/context-core/cli.js"],
  bundle: true,
  outfile: "scripts/memory-query.mjs",
  format: "esm",
  platform: "node",
  target: "node20",
  banner: {
    js: `#!/usr/bin/env node\n/* Built from src/context-core/cli.js by \`npm run build\` — do not edit directly. */`,
  },
  footer: {
    js: `\nexport const ASSET_VERSION = ${mqVer};`,
  },
  logLevel: "info",
  sourcemap: false,
  legalComments: "none",
};

const mcpOptions = {
  entryPoints: ["src/context-core/mcp.js"],
  bundle: true,
  outfile: "scripts/memory-mcp.mjs",
  format: "esm",
  platform: "node",
  target: "node20",
  banner: {
    js: `#!/usr/bin/env node\n/* Built from src/context-core/mcp.js by \`npm run build\` — do not edit directly. */`,
  },
  footer: {
    js: `\nexport const ASSET_VERSION = ${mcpVer};`,
  },
  logLevel: "info",
  sourcemap: false,
  legalComments: "none",
};

function embedRuntimeMemoryScripts(build) {
  build.onLoad({ filter: /[/\\]memory-script-payload\.js$/ }, async () => {
    const scripts = await Promise.all([cliOptions, mcpOptions].map((options) =>
      esbuild.build({ ...options, write: false, metafile: true }),
    ));
    const watchFiles = new Set();
    const texts = scripts.map(({ outputFiles: [file], metafile }) => {
      fs.writeFileSync(file.path, file.contents, { mode: 0o755 });
      if (process.platform !== "win32") fs.chmodSync(file.path, 0o755);
      for (const input of Object.keys(metafile.inputs)) watchFiles.add(path.resolve(input));
      return file.text;
    });
    const payload = {
      compressed: gzipSync(JSON.stringify(texts), { level: 9 }).toString("base64"),
      hashes: texts.map(text => createHash("sha256").update(text).digest("hex")),
    };
    return { contents: `export default ${JSON.stringify(payload)};`, watchFiles: [...watchFiles] };
  });
}

function stubWorkerLocales(build) {
  build.onLoad({ filter: /[/\\]src[/\\]locales[/\\](?:en|zh-TW)\.js$/ }, (args) => ({
    contents: "export default {};",
    loader: "js",
    watchFiles: [args.path],
  }));
}

function embedScanWorker(build) {
  build.onLoad({ filter: /[/\\]scan-worker-payload\.js$/ }, async () => {
    const built = await esbuild.build({
      entryPoints: ["src/tracking/scan-worker.js"],
      bundle: true,
      write: false,
      metafile: true,
      format: "cjs",
      platform: "node",
      target: "node20",
      charset: "utf8",
      minifyWhitespace: true,
      minifySyntax: true,
      minifyIdentifiers: true,
      legalComments: "none",
      plugins: [{ name: "stub-worker-locales", setup: stubWorkerLocales }],
    });
    const payload = gzipSync(built.outputFiles[0].contents, { level: 9 }).toString("base64");
    const watchFiles = Object.keys(built.metafile?.inputs || {}).map((p) => path.resolve(p));
    return { contents: `export default ${JSON.stringify(payload)};`, watchFiles };
  });
}

function compressEmbeddedAssets(build) {
  build.onLoad({ filter: /[/\\]src[/\\]locales[/\\](?:en|zh-TW)\.js$/ }, async (args) => {
    const built = await esbuild.build({
      entryPoints: [args.path],
      bundle: true,
      write: false,
      format: "esm",
      platform: "node",
      metafile: true,
    });
    const code = built.outputFiles[0].text;
    const mod = await import(`data:text/javascript;base64,${Buffer.from(code, "utf8").toString("base64")}`);
    const payload = gzipSync(JSON.stringify(mod.default), { level: 9 }).toString("base64");
    const watchFiles = Object.keys(built.metafile?.inputs || {}).map((p) => path.resolve(p));
    return {
      contents: [
        `import { gunzipSync } from "node:zlib";`,
        `const _p = ${JSON.stringify(payload)};`,
        `let _table = null;`,
        `export default function loadLocale() {`,
        `  if (!_table) {`,
        `    try { _table = JSON.parse(gunzipSync(Buffer.from(_p, "base64")).toString("utf8")); }`,
        `    catch { return {}; }`,
        `  }`,
        `  return _table;`,
        `}`,
        `loadLocale.preload = async () => {`,
        `  if (_table) return _table;`,
        `  try { _table = JSON.parse(gunzipSync(Buffer.from(_p, "base64")).toString("utf8")); return _table; } catch {}`,
        `  if (typeof DecompressionStream === "function") {`,
        `    const bin = Uint8Array.from(atob(_p), (c) => c.charCodeAt(0));`,
        `    const text = await new Response(new Blob([bin]).stream().pipeThrough(new DecompressionStream("gzip"))).text();`,
        `    _table = JSON.parse(text);`,
        `    return _table;`,
        `  }`,
        `  return {};`,
        `};`,
      ].join("\n"),
      loader: "js",
      watchFiles,
    };
  });

  build.onLoad({ filter: /[/\\]src[/\\]menubar\.swift$/ }, (args) => {
    const swift = fs.readFileSync(args.path, "utf8");
    const payload = gzipSync(swift, { level: 9 }).toString("base64");
    return {
      contents: [
        `import { gunzipSync } from "node:zlib";`,
        `let _swift = null;`,
        `export default function loadMenubarSwift() {`,
        `  if (!_swift) _swift = gunzipSync(Buffer.from(${JSON.stringify(payload)}, "base64")).toString("utf8");`,
        `  return _swift;`,
        `}`,
      ].join("\n"),
      loader: "js",
      watchFiles: [args.path],
    };
  });
}

if (watch) {
  const [jsCtx, cssCtx] = await Promise.all([esbuild.context(jsOptions), esbuild.context(cssOptions)]);
  await Promise.all([jsCtx.watch(), cssCtx.watch()]);
  console.log("watching…");
} else {
  await Promise.all([esbuild.build(jsOptions), esbuild.build(cssOptions)]);
  const manifest = JSON.parse(fs.readFileSync("manifest.json", "utf8"));
  console.log(`built ${manifest.name} v${manifest.version} (cli v${mqVer}, mcp v${mcpVer})`);
}
