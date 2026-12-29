import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as arch from "../scripts/lint-arch.mjs";
import * as design from "../scripts/lint-design.mjs";
import { verifyAllModels } from "../scripts/verify-models.mjs";

const ROOT_DIR = path.resolve(import.meta.dirname, "..");

test("formal concurrency models pass exhaustive BFS and catch negative mutations", () => {
  const res = verifyAllModels();
  assert.equal(res.ok, true, JSON.stringify(res, null, 2));
  for (const m of res.models) assert.equal(m.ok, true, `${m.name}: ${m.violated}`);
  for (const mut of res.mutations) assert.equal(mut.caught, true, `${mut.name} escaped`);
});

test("CI、Release 和 pre-push 在测试前构建一次，部署检查复用同一份产物", () => {
  const read = file => fs.readFileSync(path.join(ROOT_DIR, file), "utf8");
  const steps = ["npm run build", "npm test", "npm run eval", "npm run check:deploy"];
  for (const file of [".github/workflows/ci.yml", ".github/workflows/release.yml"]) {
    const workflow = read(file);
    const commands = [...workflow.matchAll(/^ +run: (npm .+)$/gm)].map(m => m[1].trim());
    assert.deepEqual(commands.filter(cmd => steps.includes(cmd)), steps, file);
    const build = workflow.split(/^ +- /m).find(step => /^ +run: npm run build *$/m.test(step));
    assert.doesNotMatch(build, /^ *if *:/m, `${file} 的构建步骤不能有跳过条件`);
  }
  const prePush = read("lefthook.yml").split(/^pre-push:$/m)[1];
  assert.match(prePush, /^ +run: npm run lint && npm run build && npm test$/m);
});

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

function hasCycleWarshallOracle(graph) {
  const nodes = [...graph.keys()];
  const idx = new Map(nodes.map((n, i) => [n, i]));
  const n = nodes.length;
  const reach = Array.from({ length: n }, () => new Uint8Array(n));
  for (const [u, deps] of graph.entries()) {
    const ui = idx.get(u);
    for (const v of deps) {
      const vi = idx.get(v);
      if (vi !== undefined) reach[ui][vi] = 1;
    }
  }
  for (let k = 0; k < n; k += 1) {
    for (let i = 0; i < n; i += 1) {
      if (!reach[i][k]) continue;
      for (let j = 0; j < n; j += 1) {
        if (reach[k][j]) reach[i][j] = 1;
      }
    }
  }
  for (let i = 0; i < n; i += 1) {
    if (reach[i][i]) return true;
  }
  return false;
}

function assertValidCycleWitness(graph, cyc) {
  assert.ok(Array.isArray(cyc) && cyc.length >= 2, `cycle too short: ${JSON.stringify(cyc)}`);
  assert.equal(cyc[0], cyc[cyc.length - 1], `cycle not closed: ${JSON.stringify(cyc)}`);
  for (let i = 0; i < cyc.length - 1; i += 1) {
    const u = cyc[i];
    const v = cyc[i + 1];
    assert.ok((graph.get(u) || []).includes(v), `witness edge missing ${u} -> ${v}`);
  }
}

test("Theorem A1: findImportCycles exhaustive 3-vertex proof (512 graphs) + 300-trial randomized graph PBT", () => {
  const nodes3 = ["a.js", "b.js", "c.js"];
  for (let mask = 0; mask < 512; mask += 1) {
    const graph = new Map(nodes3.map((n) => [n, []]));
    for (let i = 0; i < 3; i += 1) {
      for (let j = 0; j < 3; j += 1) {
        if ((mask >> (i * 3 + j)) & 1) graph.get(nodes3[i]).push(nodes3[j]);
      }
    }
    const cycles = arch.findImportCycles(graph);
    const oracleHasCycle = hasCycleWarshallOracle(graph);
    assert.equal(cycles.length > 0, oracleHasCycle, `Exhaustive mask=${mask} soundness/completeness mismatch`);
    for (const cyc of cycles) assertValidCycleWitness(graph, cyc);
  }

  const rng = mulberry32(0xa1000001);
  for (let trial = 0; trial < 300; trial += 1) {
    const n = randInt(rng, 2, 16);
    const p = rng() * 0.45;
    const names = Array.from({ length: n }, (_, i) => `m${i}.js`);
    const graph = new Map();
    const shuffled = [...names].sort(() => rng() - 0.5);
    for (const u of names) {
      const deps = [];
      for (const v of names) {
        if (rng() < p) deps.push(v);
      }
      graph.set(u, deps);
    }
    const graphShuffled = new Map();
    for (const u of shuffled) graphShuffled.set(u, [...graph.get(u)].reverse());

    const c1 = arch.findImportCycles(graph);
    const c2 = arch.findImportCycles(graphShuffled);
    const oracle = hasCycleWarshallOracle(graph);
    assert.equal(c1.length > 0, oracle, `Trial ${trial} cycle detection mismatch`);
    assert.equal(c2.length > 0, oracle, `Trial ${trial} vertex-order invariance mismatch`);
    for (const cyc of c1) assertValidCycleWitness(graph, cyc);
    for (const cyc of c2) assertValidCycleWitness(graphShuffled, cyc);
  }
});

test("Theorem A2: UI_SUBLAYER_ALLOW strict DAG + topological rank proof & 250-trial layer boundary equivalence/monotonicity", () => {
  const allowEntries = Object.entries(arch.UI_SUBLAYER_ALLOW);
  const subGraph = new Map();
  for (const [u, allowed] of allowEntries) {
    subGraph.set(u, [...allowed].filter((v) => v !== u));
  }
  assert.equal(hasCycleWarshallOracle(subGraph), false, "UI_SUBLAYER_ALLOW transitive closure must be irreflexive");

  // Compute an explicit topological ranking: rank(u) > rank(v) for every u -> v (u != v).
  const ranks = new Map();
  const visitRank = (u) => {
    if (ranks.has(u)) return ranks.get(u);
    let maxChild = -1;
    for (const v of subGraph.get(u) || []) maxChild = Math.max(maxChild, visitRank(v));
    const r = maxChild + 1;
    ranks.set(u, r);
    return r;
  };
  for (const [u] of allowEntries) visitRank(u);
  for (const [u, deps] of subGraph.entries()) {
    for (const v of deps) {
      assert.ok(ranks.get(u) > ranks.get(v), `Topological rank violated: ${u}(${ranks.get(u)}) -> ${v}(${ranks.get(v)})`);
    }
  }

  // Exact coverage across disk ui/* directories, UI_SUBLAYER_ALLOW, and CSS_VIEW_SURFACES.
  const uiDirs = fs.readdirSync(path.join(ROOT_DIR, "src", "ui"), { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const dir of uiDirs) {
    assert.ok(Object.hasOwn(arch.UI_SUBLAYER_ALLOW, dir), `UI_SUBLAYER_ALLOW missing src/ui/${dir}`);
    assert.ok(Object.hasOwn(arch.CSS_VIEW_SURFACES, dir), `CSS_VIEW_SURFACES missing src/ui/${dir}`);
  }

  const contextCoreAllowed = new Set([
    "infra/platform.js", "core/outline.js", "core/memory-query-core.js", "memory/graph.js", "memory/store.js", "infra/sqlite.js",
  ]);
  const pool = [
    "infra/platform.js", "data-paths.js", "memory/graph.js", "core/outline.js", "constants.js", "main.js", "tracking/readers.js", "plugin/ui-lifecycle.js",
    "context-core/index.js", "context-core/vault-ops.js", "context-core/memory-ops.js",
    "drivers/index.js", "drivers/claude.js", "drivers/jsonl-helpers.js",
    "adapters/cursor-sessions.js",
    "ui/icons.js", "ui/modals/dialog.js", "ui/editor/editor.js",
    "ui/sidebar/view.js", "ui/review/review-view.js", "ui/settings/settings.js",
  ];
  const isUiPres = (rel) => /^(?:ui\/(?!settings\/).+\.js|(?:main|menubar\/[^/]+|projects\/workbench-note|plugin\/ui-lifecycle)\.js)$/.test(rel);

  const rng = mulberry32(0xa2000002);
  for (let trial = 0; trial < 250; trial += 1) {
    const graph = new Map();
    for (const u of pool) {
      const deps = [];
      for (const v of pool) {
        if (u !== v && rng() < 0.14) deps.push(v);
      }
      graph.set(u, deps);
    }

    let expectedLayerCount = 0;
    let expectedSublayerCount = 0;
    for (const [u, deps] of graph.entries()) {
      const fromSub = arch.uiSublayerOfRel(u);
      for (const v of deps) {
        if (v === "main.js") expectedLayerCount += 1;
        if (arch.isL0LeafRel(u)) expectedLayerCount += 1;
        if (u === "memory/graph.js" && v !== "data-paths.js") expectedLayerCount += 1;
        if (u === "data-paths.js" && v !== "infra/platform.js") expectedLayerCount += 1;
        if (u.startsWith("context-core/")) {
          if (!v.startsWith("context-core/") && !contextCoreAllowed.has(v)) expectedLayerCount += 1;
          if (u === "context-core/index.js" && v === "context-core/vault-ops.js") expectedLayerCount += 1;
        }
        if (v.startsWith("drivers/") && !u.startsWith("drivers/") && !arch.DRIVER_PUBLIC_ENTRYPOINTS.has(v)) {
          expectedLayerCount += 1;
        }
        if (isUiPres(u) && (v.startsWith("drivers/") || v.startsWith("adapters/"))) expectedLayerCount += 1;
        if ((u.startsWith("drivers/") || u.startsWith("adapters/")) && v.startsWith("ui/")) expectedLayerCount += 1;

        const toSub = arch.uiSublayerOfRel(v);
        if (fromSub && toSub && !arch.UI_SUBLAYER_ALLOW[fromSub].has(toSub)) expectedSublayerCount += 1;
      }
    }

    const layerErrs = arch.checkLayerBoundaries(graph);
    const subErrs = arch.checkUiSublayerBoundaries(graph);
    assert.equal(layerErrs.length, expectedLayerCount, `Trial ${trial} layer oracle mismatch`);
    assert.equal(subErrs.length, expectedSublayerCount, `Trial ${trial} UI sublayer oracle mismatch`);

    // Monotonicity: adding a forbidden edge never decreases violation count.
    const augmented = new Map([...graph.entries()].map(([k, v]) => [k, [...v]]));
    if (!augmented.get("ui/review/review-view.js").includes("ui/sidebar/view.js")) {
      augmented.get("ui/review/review-view.js").push("ui/sidebar/view.js");
      assert.ok(arch.checkUiSublayerBoundaries(augmented).length > subErrs.length);
    }
  }
});

test("Theorem A3: CSS surface partition soundness, comment/string/token-scope non-interference, and live repo consolidation proof", async () => {
  const rng = mulberry32(0xa3000003);
  const surfaces = {
    alpha: { cssFiles: ["views/alpha.css"], jsOwners: ["ui/alpha/"] },
    beta: { cssFiles: ["views/beta.css"], jsOwners: ["ui/beta/"] },
    gamma: { cssFiles: ["views/gamma.css"], jsOwners: ["ui/gamma/"] },
  };
  const sharedBaseFiles = new Set(["base/shared.css"]);

  for (let trial = 0; trial < 250; trial += 1) {
    const alphaCls = `ad-a-${trial}`;
    const betaCls = `ad-b-${trial}`;
    const gammaCls = `ad-g-${trial}`;
    const sharedCls = `ad-base-${trial}`;
    const sharedModCls = `ad-base-${trial}--lg`;

    const baseCss = [
      `/* .${alphaCls} */`,
      `:is(.${alphaCls}, .${betaCls}) { --ad-tok: ${trial}px; }`,
      `.${sharedCls} { display: flex; & .${sharedModCls} { gap: 4px; } }`,
    ].join("\n");
    const cssFiles = {
      "base/shared.css": baseCss,
      "views/alpha.css": `@keyframes ad-kf-${trial} { .${betaCls} { opacity: 0; } }\n.${alphaCls} { content: "/* .${betaCls} */"; color: var(--ad-ink); }`,
      "views/beta.css": `.${betaCls} { & .${sharedCls} { padding: 2px; } }`,
      "views/gamma.css": `@scope (.${gammaCls}) { & .${gammaCls}-inner { margin: 0; } }`,
    };
    const jsFiles = {
      "ui/alpha/a.js": `export const c = "${alphaCls} ${sharedCls} ${sharedModCls} ad-view";`,
      "ui/beta/b.js": `export const c = \`${betaCls} ${sharedCls}\`;`,
      "ui/gamma/g.js": `export const c = "${gammaCls}-inner";`,
    };

    const cleanErrs = arch.checkCssViewOwnership(cssFiles, jsFiles, {
      surfaces, sharedBaseFiles, enforceRegistryExistence: true,
    });
    assert.deepEqual(cleanErrs, [], `Trial ${trial} clean workspace failed: ${cleanErrs.join("; ")}`);

    // Mutation 1: leak view-root token receiver across JS via static string concatenation.
    const splitAt = Math.max(2, Math.floor(alphaCls.length / 2));
    const leakJs = {
      ...jsFiles,
      "ui/beta/b.js": `export const leak = "${alphaCls.slice(0, splitAt)}" + "${alphaCls.slice(splitAt)}";`,
    };
    const leakErrs = arch.checkCssViewOwnership(cssFiles, leakJs, {
      surfaces, sharedBaseFiles, enforceRegistryExistence: true,
    });
    assert.ok(
      leakErrs.some((e) => e.includes("Cross-surface CSS leak") && e.includes("ui/beta/b.js") && e.includes(`.${alphaCls}`)),
      `Trial ${trial} failed to detect concatenated leak of .${alphaCls}`,
    );

    // Mutation 2: duplicate non-base class across surfaces.
    const dupCss = {
      ...cssFiles,
      "views/gamma.css": `${cssFiles["views/gamma.css"]}\n.${betaCls} { display: block; }`,
    };
    const dupErrs = arch.checkCssViewOwnership(dupCss, jsFiles, {
      surfaces, sharedBaseFiles, enforceRegistryExistence: true,
    });
    assert.ok(
      dupErrs.some((e) => e.includes("Cross-surface CSS class ownership conflict") && e.includes(`.${betaCls}`)),
      `Trial ${trial} failed to detect cross-surface conflict on .${betaCls}`,
    );
  }

  // Live repository consolidation & bijection proof.
  const stylesDir = path.join(ROOT_DIR, "src", "styles");
  const cssOnDisk = {};
  for (const sub of ["base", "views"]) {
    for (const f of fs.readdirSync(path.join(stylesDir, sub)).filter((n) => n.endsWith(".css")).sort()) {
      cssOnDisk[`${sub}/${f}`] = fs.readFileSync(path.join(stylesDir, sub, f), "utf8");
    }
  }
  const indexSrc = fs.readFileSync(path.join(stylesDir, "index.css"), "utf8");
  assert.deepEqual(arch.checkStyleEntry(indexSrc, cssOnDisk), []);

  // Semantic filename inversion resolved.
  for (const gone of [
    "src/styles/views/dashboard.css",
    "src/styles/views/dashboard-cards.css",
    "src/ui/review/dashboard.js",
    "src/ui/review/dashboard-data.js",
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT_DIR, gone)), false, `Legacy misnamed file still exists: ${gone}`);
  }
  for (const present of [
    "src/styles/views/sidebar.css",
    "src/styles/views/sidebar-cards.css",
    "src/ui/review/review-view.js",
    "src/ui/review/review-data.js",
    "src/styles/base/attention-ruler.css",
    "src/styles/base/modals-shell.css",
  ]) {
    assert.equal(fs.existsSync(path.join(ROOT_DIR, present)), true, `Consolidated file missing: ${present}`);
  }

  // .ad-journal-sort__* must not live in sidebar.css.
  assert.equal(/\.ad-journal-sort__/.test(cssOnDisk["views/sidebar.css"]), false);
  // View roots from base/pills.css token block must NOT leak into sharedClasses.
  const syntheticLeak = arch.checkCssViewOwnership(cssOnDisk, {
    "ui/sidebar/view.js": 'export const bad = "ad-review ad-memory-board ad-mem-graph ad-inbox";',
  });
  for (const cls of [".ad-review", ".ad-memory-board", ".ad-mem-graph", ".ad-inbox"]) {
    assert.ok(
      syntheticLeak.some((e) => e.includes("Cross-surface CSS leak") && e.includes(cls)),
      `View root ${cls} must remain surface-private rather than promoted to shared base`,
    );
  }

  const realArch = await arch.runArchLint(ROOT_DIR);
  assert.equal(realArch.ok, true, realArch.errors.join("\n"));
});

test("Theorem A4: checkStyleEntry exhaustive 6-permutation layer ordering & bijection proof", () => {
  const layers = ['./base/tokens.css', './views/sidebar.css', './base/motion.css'];
  const perms = [
    [0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0],
  ];
  for (const p of perms) {
    const src = p.map((i) => `@import "${layers[i]}";`).join("\n");
    const errs = arch.checkStyleEntry(src);
    if (p[0] === 0 && p[1] === 1 && p[2] === 2) {
      assert.deepEqual(errs, [], "Canonical base -> views -> motion order must pass");
    } else {
      assert.ok(errs.some((e) => e.includes("Style entry order guard")), `Out-of-order ${p.join(",")} must fail`);
    }
  }

  const disk = { "base/tokens.css": "", "views/sidebar.css": "", "views/extra.css": "", "base/motion.css": "" };
  const entry = '@import "./base/tokens.css";\n@import "./base/tokens.css";\n@import "./views/sidebar.css";\n@import "./views/ghost.css";\n@import "./base/motion.css";\n';
  const bioErrs = arch.checkStyleEntry(entry, disk);
  assert.ok(bioErrs.some((e) => e.includes("ghost import") && e.includes("views/ghost.css")));
  assert.ok(bioErrs.some((e) => e.includes("orphan stylesheet") && e.includes("views/extra.css")));
  const dupEntry = '@import "./base/tokens.css";\n@import "./base/tokens.css";\n@import "./views/sidebar.css";\n@import "./views/extra.css";\n@import "./base/motion.css";\n';
  assert.ok(arch.checkStyleEntry(dupEntry, disk).some((e) => e.includes("duplicate import") && e.includes("base/tokens.css")));
});

test("Theorem D1: stripCssCommentsPreserveLines line-bijection, idempotence, and string preservation (300 trials)", () => {
  const rng = mulberry32(0xd1000001);
  const chunks = [
    ".ad-a { color: var(--ad-ink); }\n",
    "/* single line comment */\n",
    "/* multi\nline\ncomment */\n",
    'content: "/* inside double quotes */";\n',
    "content: '/* inside single quotes */';\n",
    'content: "escaped \\" /* still inside */";\n',
    "margin: /* inline */ 4px;\n",
  ];
  const lineCount = (s) => s.split("\n").length;

  for (let trial = 0; trial < 300; trial += 1) {
    const len = randInt(rng, 2, 14);
    const src = Array.from({ length: len }, () => pick(rng, chunks)).join("");
    const once = design.stripCssCommentsPreserveLines(src);
    const twice = design.stripCssCommentsPreserveLines(once);
    assert.equal(lineCount(once), lineCount(src), `Line bijection broken at trial ${trial}`);
    assert.equal(twice, once, `Idempotence broken at trial ${trial}`);
    if (src.includes('"/* inside double quotes */"')) {
      assert.ok(once.includes('"/* inside double quotes */"'), `Double-quoted string corrupted at trial ${trial}`);
    }
    if (src.includes("'/* inside single quotes */'")) {
      assert.ok(once.includes("'/* inside single quotes */'"), `Single-quoted string corrupted at trial ${trial}`);
    }
  }
});

test("Theorem D2: stripVarFallbacks balanced-paren nesting & idempotence (300 trials)", () => {
  const rng = mulberry32(0xd2000002);
  const genExpr = (depth) => {
    if (depth <= 0) return pick(rng, ["#746d94", "rgb(10, 20, 30)", "1px solid var(--ad-line, #ccc)", '"a, (b)"']);
    const name = `--ad-t${randInt(rng, 1, 9)}`;
    const fb = rng() < 0.5
      ? `color-mix(in srgb, ${genExpr(depth - 1)} 40%, ${genExpr(depth - 1)})`
      : `var(--ad-inner${depth}, ${genExpr(depth - 1)})`;
    return `var(${name}, ${fb})`;
  };

  for (let trial = 0; trial < 300; trial += 1) {
    const prefix = "1px solid ";
    const suffix = " /* tail */";
    const expr = `${prefix}${genExpr(randInt(rng, 1, 4))}${suffix}`;
    const once = design.stripVarFallbacks(expr);
    const twice = design.stripVarFallbacks(once);
    assert.equal(twice, once, `stripVarFallbacks not idempotent at trial ${trial}: ${once}`);
    assert.ok(once.startsWith(prefix) && once.endsWith(suffix), `Surrounding text altered at trial ${trial}`);
    assert.match(once, /^1px solid var\(--ad-t\d+\) \/\* tail \*\/$/, `Nested fallback leaked at trial ${trial}: ${once}`);
  }
});

test("Theorem D3: anti-AI-slop soundness under obfuscation & zero-false-positive dual completeness (250 trials)", () => {
  const rng = mulberry32(0xd3000003);
  const randCase = (s) => [...s].map((c) => (rng() < 0.5 ? c.toUpperCase() : c.toLowerCase())).join("");

  for (let trial = 0; trial < 250; trial += 1) {
    const pad = rng() < 0.5 ? "\n  " : " /* c */\n  ";
    const badCss = `.ad-x {
      ${randCase("font-family")}:${pad}"Inter", sans-serif;
      ${randCase("box-shadow")}: 0 0 ${randInt(rng, 6, 28)}px color-mix(in srgb, rgb(139, 92, 246) 50%, transparent);
      ${randCase("text-transform")}:${pad}uppercase;
      ${randCase("backdrop-filter")}: blur(8px);
      ${randCase("background-clip")}: text;
      ${randCase("background")}: linear-gradient(90deg, var(--ad-ink), transparent);
      ${randCase("color")}: ${pick(rng, ["oklch(0.7 0.2 280)", "lch(60% 50 30)", "lab(50% 40 20)", "hwb(220 10% 20%)", "color(display-p3 0.9 0.2 0.2)"])};
      display: flex !important;
    }`;
    const cssErrs = design.checkCssDesignRules({ "views/review.css": badCss }, design.AGENT_DECK_DESIGN_CONFIG);
    for (const ruleId of [
      "no-literal-font-family",
      "no-edge-highlight-or-glow",
      "no-uppercase-slop",
      "no-backdrop-filter",
      "no-gradient-text",
      "no-decorative-gradient",
      "no-hardcoded-color",
      "no-important-slop",
    ]) {
      assert.ok(cssErrs.some((e) => e.includes(`[${ruleId}]`)), `Trial ${trial} missed CSS rule [${ruleId}]`);
    }

    // JS inline obfuscations: el["style"] + static string concatenation
    const badJs = `export const f = (el) => {
      el["sty" + "le"].fontFamily = "In" + "ter";
      el["style"]["setProperty"]("col" + "or", "#8b" + "5cf6");
    };`;
    const jsErrs = design.checkJsInlineDesignSlop({ "bad.js": badJs });
    assert.ok(jsErrs.some((e) => e.includes("[no-literal-font-family]")), `Trial ${trial} missed computed/concat JS fontFamily`);
    assert.ok(jsErrs.some((e) => e.includes("[no-hardcoded-color]")), `Trial ${trial} missed computed/concat JS color`);

    // Dual clean workspace: must yield 0 errors.
    const cleanCss = `.ad-x {
      font-family: var(--ad-figure), 'Apple Color Emoji';
      box-shadow: 0 4px 12px rgba(0, 0, 0, 0.12);
      border: 1px solid var(--ad-line);
      color: var(--ad-accent, #8b5cf6);
      background: rgba(255, 255, 255, 0.04);
      letter-spacing: 0.02em;
    }
    @media (prefers-reduced-motion: reduce) {
      .ad-x { transition: none !important; }
    }
    @media print {
      .ad-x { color: #112233 !important; }
    }`;
    const cleanErrs = design.checkCssDesignRules({ "views/review.css": cleanCss }, design.AGENT_DECK_DESIGN_CONFIG);
    assert.deepEqual(cleanErrs, [], `Trial ${trial} clean CSS produced false positives: ${cleanErrs.join("; ")}`);
  }
});

test("Theorem D4: checkScopedRootSelectors & checkNoGlobalRootSelectors exact token boundary (200 trials)", () => {
  const rng = mulberry32(0xd4000004);
  for (let trial = 0; trial < 200; trial += 1) {
    const valid = [
      ".ad-settings { color: var(--ad-ink); }",
      "@container ad-settings (max-width: 500px) { .ad-settings .ad-row { gap: 4px; } }",
      ".ad-settings.is-open, .ad-settings > .ad-card { display: block; }",
    ];
    assert.deepEqual(design.checkScopedRootSelectors(pick(rng, valid), ".ad-settings", "views/settings.css"), []);

    const rogue = pick(rng, [
      ".ad-settings-evil { color: var(--ad-ink); }",
      ".ad-settings__leak { color: var(--ad-ink); }",
      ".ad-settings, .ad-other { color: var(--ad-ink); }",
      "@media screen { .ad-settings-copy { padding: 4px; } }",
    ]);
    const scopeErrs = design.checkScopedRootSelectors(rogue, ".ad-settings", "views/settings.css");
    assert.equal(scopeErrs.length, 1, `Trial ${trial} failed to reject unscoped selector: ${rogue}`);

    const goodRoot = pick(rng, [
      ".ad-root { --ad-x: 1; }",
      '[data-root="1"] { --ad-x: 1; }',
      ".ad-view { --ad-root-gap: 4px; }",
    ]);
    assert.deepEqual(design.checkNoGlobalRootSelectors(goodRoot, "base/tokens.css"), []);

    const badRoot = pick(rng, [
      ":root { --ad-x: 1; }",
      ":root.theme-dark { --ad-x: 1; }",
      ":is(:root, .ad-view) { --ad-x: 1; }",
      "html :root { --ad-x: 1; }",
    ]);
    assert.equal(
      design.checkNoGlobalRootSelectors(badRoot, "base/tokens.css").length,
      1,
      `Trial ${trial} failed to reject :root pollution: ${badRoot}`,
    );
  }
});

test("Theorem D5: suppression line-locality and mandatory '-- <reason>' invariant (100 trials)", () => {
  const rng = mulberry32(0xd5000005);
  const rules = ["no-hardcoded-color", "no-important-slop", "no-uppercase-slop"];
  for (let trial = 0; trial < 100; trial += 1) {
    const suppressed = pick(rng, rules);
    const other = rules.find((r) => r !== suppressed);
    const declFor = (r) => (r === "no-hardcoded-color"
      ? "color: #123456;"
      : r === "no-important-slop"
        ? "display: flex !important;"
        : "text-transform: uppercase;");

    // Valid suppression on line 2 applies ONLY to `suppressed` on line 3, not `other` on line 3 or `suppressed` on line 4.
    const localized = [
      ".ad-settings {",
      `  /* design-lint-disable-next-line ${suppressed} -- justified-${trial} */`,
      `  & .a { ${declFor(suppressed)} ${declFor(other)} }`,
      `  & .b { ${declFor(suppressed)} }`,
      "}",
    ].join("\n");
    const locErrs = design.checkCssDesignRules({ "views/settings.css": localized }, design.AGENT_DECK_DESIGN_CONFIG);
    assert.equal(locErrs.some((e) => e.includes(":3 ") && e.includes(`[${suppressed}]`)), false);
    assert.ok(locErrs.some((e) => e.includes(":3 ") && e.includes(`[${other}]`)), `Line 3 other rule ${other} leaked`);
    assert.ok(locErrs.some((e) => e.includes(":4 ") && e.includes(`[${suppressed}]`)), `Line 4 ${suppressed} leaked`);

    // Missing/empty reason must emit [suppression-reason] and NOT suppress the violation.
    const emptyReason = [
      ".ad-settings {",
      `  /* design-lint-disable-next-line ${suppressed} --   */`,
      `  & .a { ${declFor(suppressed)} }`,
      "}",
    ].join("\n");
    const emptyErrs = design.checkCssDesignRules({ "views/settings.css": emptyReason }, design.AGENT_DECK_DESIGN_CONFIG);
    assert.ok(emptyErrs.some((e) => e.includes("[suppression-reason]")));
    assert.ok(emptyErrs.some((e) => e.includes(`[${suppressed}]`)));
  }
});

test("路径门禁覆盖设置与解析结果的解构、默认值、别名和合法客户端路径", () => {
  const errors = code => arch.checkDataPathBoundary({"ui/example.js":code});
  for (const bad of [
    'const {dataDir}=settings; const p=dataDir+"/任务";',
    'const {dataDir:root=""}=plugin.settings; const p=join(root,"任务")',
    'const {root}=resolveDataPaths(s); const p=root+"/任务";',
    'const data=resolveDataPaths(s); const {root:r}=data; const dir=r; path.resolve(dir,"任务");',
    'const {root:r}=paths; const p=`${r}/任务`;',
  ]) assert.equal(errors(bad).length,1,bad);
  for (const ok of [
    'const {dataDir}=client; join(dataDir,"logs")',
    'const {root}=project; join(root,"src")',
    'const {tasksDir}=resolveDataPaths(s); join(tasksDir,"a.md")',
    'const {dataDir}=settings; resolveDataPaths({dataDir})',
  ]) assert.deepEqual(errors(ok),[],ok);
});

test("checkPlatformPathPrimitives blocks mixed explicit win32/posix and bare host path.* in platform-parameterized functions", () => {
  const check = (code) => arch.checkPlatformPathPrimitives({ "infra/demo.js": code });
  assert.equal(check('export function f(p, platform = process.platform) { return platform === "win32" ? path.win32.resolve(p) : path.resolve(p); }').length, 1);
  assert.equal(check('export function f(p, platform = process.platform) { return platform === "win32" ? path.win32.resolve(p) : path["resolve"](p); }').length, 1);
  assert.equal(check('export const f = ({ platform = "darwin", p }) => platform === "win32" ? path.win32.join(p, "a") : path.join(p, "a");').length, 1);
  assert.equal(check('export function f(p, platform = "darwin") { const inner = () => path.dirname(p); return platform === "win32" ? path.win32.dirname(p) : inner(); }').length, 1);
  assert.deepEqual(check('export function f(p, platform = process.platform) { return platform === "win32" ? path.win32.resolve(p) : path.posix.resolve(p); }'), []);
  assert.deepEqual(check('export function f(p, platform = "darwin") { const helper = (x, platform = "linux") => path.join(x, "a"); return platform === "win32" ? path.win32.join(p, "b") : helper(p); }'), []);
  assert.deepEqual(check('export function f(p, platform = "darwin") { return path.join(p, platform); }'), []);
});

test("checkTestHygiene catches POSIX absolute literal path.join() inside path normalizers while allowing safe forms", () => {
  const check = (code) => arch.checkTestHygiene({ "sample.test.mjs": code });
  assert.equal(check('normalizeProjectFolder(path.join("/Users/example/work", "demo"));').length, 1);
  assert.equal(check('normalizeProjectFolder(path["join"]("/Users/a", "b"));').length, 1);
  assert.equal(check('const root = "/Users/example/work";\nsidebarProjectKey({ cwd: path.join(root, "demo") });').length, 1);
  assert.equal(check('const root = "/Users/example/work";\nconst dir = path.join(root, "demo");\nnormalizeProjectFolder(dir);').length, 1);
  assert.deepEqual(check('let root = "/Users/a";\nroot = os.tmpdir();\nnormalizeProjectFolder(path.join(root, "b"));'), []);
  assert.deepEqual(check('let root = os.tmpdir();\nroot += "/sub";\nnormalizeProjectFolder(path.join(root, "b"));'), []);
  assert.equal(check('let root = "/Users/a";\nroot += "/sub";\nnormalizeProjectFolder(path.join(root, "b"));').length, 1);
  assert.deepEqual(check('{ const root = "/Users/a"; }\n{ const root = os.tmpdir(); normalizeProjectFolder(path.join(root, "b")); }'), []);
  assert.deepEqual(check('normalizeProjectFolder(path.posix.join("/Users/example/work", "demo"));'), []);
  assert.deepEqual(check('const root = process.platform === "win32" ? "C:/work" : "/work";\nnormalizeProjectFolder(path.posix.join(root, "demo"));'), []);
  assert.deepEqual(check('assert.equal(osUserDataDir({ platform: "darwin" }), path.join("/Users/a", "Library"));'), []);
});

test("checkTestHygiene catches host temp env.PATH paired with hardcoded POSIX platform", () => {
  const check = (code) => arch.checkTestHygiene({ "sample.test.mjs": code });
  assert.equal(check('const dir = fs.mkdtempSync(path.join(os.tmpdir(), "x-"));\nconst binDir = path.join(dir, "bin");\nf({ env: { PATH: binDir }, platform: "darwin" });').length, 1);
  assert.equal(check('withTempDir((d) => f({ env: { PATH: path.join(d, "bin") }, platform: "linux" }));').length, 1);
  assert.equal(check('const dir = os.tmpdir();\nconst env = { PATH: `${dir}/bin` };\nf({ env, platform: "darwin" });').length, 1);
  assert.deepEqual(check('const dir = os.tmpdir();\nconst binDir = path.join(dir, "bin");\nf({ pathEntries: [binDir], env: { PATH: binDir }, platform: "darwin" });'), []);
  assert.deepEqual(check('const dir = os.tmpdir();\nconst hostPlatform = process.platform === "win32" ? "win32" : "darwin";\nf({ env: { PATH: path.join(dir, "bin") }, platform: hostPlatform });'), []);
  assert.deepEqual(check('f({ env: { PATH: "/usr/bin" }, platform: "linux" });'), []);
  assert.deepEqual(check('const dir = os.tmpdir();\nf({ env: { PATH: path.join(dir, "bin") }, platform: "win32" });'), []);
});

test("Obsidian review Shift-Left: checkNoRegexLookbehind and CSS lint rules", () => {
  const checkRe = (code) => arch.checkNoRegexLookbehind({ "sample.js": code });
  assert.equal(checkRe('export const r = /(?<=a)b/;').length, 1);
  assert.equal(checkRe('export const r = /(?<!a)b/;').length, 1);
  assert.equal(checkRe('export const r = new RegExp("(?<=a)b");').length, 1);
  assert.equal(checkRe('export const r = (x) => new RegExp(`(?<!a)${x}`);').length, 1);
  assert.deepEqual(checkRe('export const r = /(?=a)(?!b)(?<name>c)/;'), []);
  assert.deepEqual(checkRe('export const r = /\\(\\?<=a\\)/;'), []);
  assert.deepEqual(checkRe('export const r = /[(?<=]/;'), []);

  const badCss = [
    ".ad-a {",
    "  text-box-trim: trim-both;",
    "  text-box-edge: cap alphabetic;",
    "  background: var(--ad-surface);",
    "  background: color-mix(in srgb, var(--ad-accent) 10%, var(--ad-surface));",
    "}",
  ].join("\n");
  const badErrs = design.checkCssDesignRules({ "views/review.css": badCss }, design.AGENT_DECK_DESIGN_CONFIG);
  assert.equal(badErrs.filter((e) => e.includes("[no-unsupported-css-feature]")).length, 2, badErrs.join("; "));
  assert.equal(badErrs.filter((e) => e.includes("[no-duplicate-property]")).length, 1, badErrs.join("; "));

  const goodCss = [
    ".ad-a {",
    "  color: var(--ad-ink);",
    "  background: var(--ad-surface);",
    "  @supports (background: color-mix(in srgb, currentColor 50%, transparent)) {",
    "    background: color-mix(in srgb, var(--ad-accent) 9%, var(--ad-surface));",
    "  }",
    "  & .ad-b { color: var(--ad-muted); }",
    "  @media (min-width: 600px) { color: var(--ad-accent); }",
    "}",
  ].join("\n");
  assert.deepEqual(design.checkCssDesignRules({ "views/review.css": goodCss }, design.AGENT_DECK_DESIGN_CONFIG), []);
});

test("lookbehind-free regex replacements preserve edge-case behavior", async () => {
  const { sentences } = await import("../src/journal/text.js");
  const { matchVerbatimQuote } = await import("../src/memory/store.js");
  const { extractWikilinkRefs } = await import("../src/core/outline.js");
  const { stripSessionPathTokens } = await import("../src/core/session-title-core.js");
  const { rawTerms } = await import("../src/core/memory-query-core.js");

  assert.deepEqual(sentences("好！？下一句"), ["好！", "？", "下一句"]);
  assert.equal(matchVerbatimQuote("foo_bar", "see foo_bar here"), true);
  assert.equal(matchVerbatimQuote("_foo_bar_", "see foo_bar here"), true);
  assert.equal(matchVerbatimQuote("__bold__", "see bold here"), true);
  assert.equal(matchVerbatimQuote("a __ b", "see a b here"), true);
  assert.equal(matchVerbatimQuote("a*_b", "see ab here"), true);

  assert.deepEqual(
    extractWikilinkRefs(["[[a]] ![[b]] !![[c]]"]).map((r) => r.target),
    ["a"],
  );
  assert.deepEqual(
    extractWikilinkRefs(["[[a]] ![[b]] !![[c]]"], { embeds: true }).map((r) => r.target),
    ["a", "b", "c"],
  );
  assert.equal(stripSessionPathTokens("fooC:/tmp/bar"), "fooC:/tmp/bar");
  assert.equal(stripSessionPathTokens("foo C:/tmp/bar").trim(), "foo");
  assert.equal(stripSessionPathTokens("@C:\\foo ok").trim(), "ok");
  assert.equal(rawTerms("A股B站").has("a股"), true);
  assert.equal(rawTerms("A股B站").has("b站"), true);
  assert.equal(rawTerms("fooA股").has("a股"), false);
});

test("Shift-Left: checkTestHygiene catches unclosed SQLite handles and checkSpecAndVersionSync catches broken links across docs", () => {
  const checkSql = (code) => arch.checkTestHygiene({ "sql.test.mjs": code });
  const leakErrs = checkSql('test("leak", () => { const db = openLocalStateDb("/tmp/a.sqlite"); assert.ok(db); });');
  assert.equal(leakErrs.length, 1);
  assert.ok(leakErrs[0].includes(":L1 "), leakErrs[0]);
  assert.equal(checkSql('test("discard", () => { initLocalStateDb(plugin, {}); });').length, 1);
  assert.equal(checkSql('test("raw", () => { const db = new DatabaseSync("/tmp/a.sqlite"); db.exec("SELECT 1"); });').length, 1);
  assert.deepEqual(checkSql('test("ok", () => { const db = openLocalStateDb("/tmp/a.sqlite"); try { assert.ok(db); } finally { db?.close?.(); } });'), []);
  assert.deepEqual(checkSql('test("ok2", () => { const db = new DatabaseSync("/tmp/a.sqlite"); db.close(); });'), []);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-doc-sync-"));
  try {
    fs.mkdirSync(path.join(tmp, "docs", "specs"), { recursive: true });
    fs.mkdirSync(path.join(tmp, "src"), { recursive: true });
    fs.writeFileSync(path.join(tmp, "src", "real.js"), "");
    fs.writeFileSync(path.join(tmp, "AGENTS.md"), "`src/ghost.js`\n[broken](docs/missing.md)\n");
    fs.writeFileSync(path.join(tmp, "docs", "README.md"), "[ok](specs/architecture-and-boundaries.md)\n");
    fs.writeFileSync(path.join(tmp, "docs", "task-workflow.zh-CN.md"), "```md\n[ignored](nope.md)\n```\n");
    fs.writeFileSync(path.join(tmp, "docs", "specs", "architecture-and-boundaries.md"), "`src/real.js`\n");
    fs.writeFileSync(path.join(tmp, "docs", "specs", "data-and-markdown-contracts.md"), "");
    const errs = arch.checkSpecAndVersionSync(tmp, ["real.js"], {});
    assert.ok(errs.some((e) => e.includes("AGENTS.md") && e.includes("src/ghost.js")), errs.join("; "));
    assert.ok(errs.some((e) => e.includes("AGENTS.md:2") && e.includes("docs/missing.md")), errs.join("; "));
    assert.equal(errs.some((e) => e.includes("nope.md")), false, "fenced code links must be ignored");
    assert.equal(errs.some((e) => e.includes("docs/README.md")), false, "valid relative link must pass");
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("Shift-Left: checkNoModuleLevelI18n blocks top-level t()/tr() calls while allowing lazy function calls", () => {
  const bad = arch.checkNoModuleLevelI18n({
    "constants.js": 'import { t } from "./i18n.js";\nexport const LIST = [{ label: t("你好") }];\n',
  });
  assert.equal(bad.length, 1);
  assert.ok(bad[0].includes("src/constants.js:L2"), bad[0]);

  const badAlias = arch.checkNoModuleLevelI18n({
    "sample.js": 'import { t as tr } from "../i18n.js";\nexport const LABEL = tr("你好");\n',
  });
  assert.equal(badAlias.length, 1);
  assert.ok(badAlias[0].includes("src/sample.js:L2"), badAlias[0]);

  assert.deepEqual(arch.checkNoModuleLevelI18n({
    "ok.js": 'import { t } from "./i18n.js";\nexport const LIST = [{ label: "你好" }];\nexport const getLabel = () => t(LIST[0].label);\n',
    "non-i18n.js": 'const t = (x) => x;\nexport const X = t("你好");\n',
  }), []);
});
