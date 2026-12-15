import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";
import * as espree from "espree";
import { runDesignLint } from "./lint-design.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const L0_LEAF_FILES = new Set([
  "platform.js",
  "outline.js",
  "settings-migrations.js",
  "memory-query-core.js",
  "memory-graph.js",
  "runtime-guard.js",
  "prompt-text.js",
  "session-title-core.js",
  "sqlite.js",
  "attention.js",
  "fold-actions.js",
  "lattice.js",
  "log-detail.js",
  "session-tree.js",
  "skill-cards.js",
  "ui-reactive.js",
  "update-check.js",
  "kernel/event-bus.js",
]);

export const DRIVER_PUBLIC_ENTRYPOINTS = new Set([
  "drivers/index.js",
  "drivers/driver-contract.js",
  "drivers/jsonl-helpers.js",
]);

const UI_PRESENTATION_FILE_RE = /^(?:main|view(?:-[^/]+)?|dashboard(?:-[^/]+)?|editor(?:-[^/]+)?|menubar(?:-[^/]+)?|journal-sort-controls|project-task-board|fractal-board(?:-[^/]+)?|reply-(?:inbox(?:-[^/]+)?|modal)|memory-(?:board|review|graph(?:-[^/]+)?)|workbench-(?:modal|note|waves)|conversation-modal|delegate-modals|dialog|confirm-dialog|record-(?:display|icons|menu)|staged-queue-ui|journal-setup-modal)\.js$/;
const UI_GRAMMAR_CONSUMER_RE = /^(?:main|view(?:-[^/]+)?|dashboard(?:-[^/]+)?|editor(?:-[^/]+)?|note-sessions|external-state|journal-sort-controls|menubar(?:-[^/]+)?|project-task-board|fractal-board(?:-[^/]+)?)\.js$/;
const RAW_GRAMMAR_MARKER_RE = /ad-cont:|ad-child(?:-group|-detail)?:|ad-journal-project|agent-deck:(?:layout|section):|<!--\s*\/?agent-deck-project\b/;

export const FILE_SIZE_CAPS = {
  defaultLimit: 1250,
  overrides: {
    "main.js": 650,
    "host-bridge.js": 320,
    "client-bridge.js": 360,
    "locales/zh-TW.js": 2450,
  },
};

function walkJsFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkJsFiles(abs, out);
    else if (ent.name.endsWith(".js")) out.push(abs);
  }
  return out.sort();
}

function walkAllSrcFiles(dir, out = []) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkAllSrcFiles(abs, out);
    else if (/\.(?:js|css|swift|c|h|md)$/.test(ent.name)) out.push(abs);
  }
  return out.sort();
}

function walkAst(node, visit) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    for (const item of node) walkAst(item, visit);
    return;
  }
  if (typeof node.type === "string") visit(node);
  for (const [key, val] of Object.entries(node)) {
    if (key === "type" || key === "start" || key === "end" || key === "loc" || key === "range") continue;
    if (val && typeof val === "object") walkAst(val, visit);
  }
}

function parseModuleAst(source) {
  return espree.parse(String(source || ""), {
    ecmaVersion: "latest",
    sourceType: "module",
  });
}

export function parseStaticImports(source) {
  const ast = parseModuleAst(source);
  const specs = new Set();
  walkAst(ast, (node) => {
    if (
      (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration")
      && node.source?.type === "Literal"
      && typeof node.source.value === "string"
      && node.source.value.startsWith(".")
    ) {
      specs.add(node.source.value);
    } else if (
      node.type === "ImportExpression"
      && node.source?.type === "Literal"
      && typeof node.source.value === "string"
      && node.source.value.startsWith(".")
    ) {
      specs.add(node.source.value);
    }
  });
  return [...specs];
}

export function resolveRelImport(fromRel, spec, existingSet) {
  const baseDir = path.posix.dirname(fromRel);
  const raw = path.posix.normalize(path.posix.join(baseDir, spec));
  const candidates = [raw, `${raw}.js`, path.posix.join(raw, "index.js")];
  for (const c of candidates) {
    if (!existingSet || existingSet.has(c)) return c;
  }
  return raw.endsWith(".js") ? raw : `${raw}.js`;
}

export function buildImportGraph(filesByRel) {
  const relSet = new Set(Object.keys(filesByRel));
  const graph = new Map();
  for (const [rel, code] of Object.entries(filesByRel)) {
    const deps = [];
    const seen = new Set();
    for (const spec of parseStaticImports(code)) {
      const target = resolveRelImport(rel, spec, relSet);
      if (!seen.has(target)) {
        seen.add(target);
        deps.push(target);
      }
    }
    graph.set(rel, deps);
  }
  return graph;
}

export function findImportCycles(graph) {
  const state = new Map();
  const cycles = [];
  const seenKey = new Set();

  function dfs(node, stack) {
    state.set(node, 1);
    for (const dep of graph.get(node) || []) {
      const s = state.get(dep) || 0;
      if (s === 1) {
        const start = stack.indexOf(dep);
        const cyc = [...stack.slice(start), dep];
        const minNode = cyc.slice(0, -1).reduce((a, b) => (a < b ? a : b));
        const rotIdx = cyc.indexOf(minNode);
        const norm = [...cyc.slice(rotIdx, -1), ...cyc.slice(0, rotIdx), minNode].join(" -> ");
        if (!seenKey.has(norm)) {
          seenKey.add(norm);
          cycles.push(cyc);
        }
      } else if (s === 0 && graph.has(dep)) {
        dfs(dep, [...stack, dep]);
      }
    }
    state.set(node, 2);
  }

  for (const node of [...graph.keys()].sort()) {
    if (!state.get(node)) dfs(node, [node]);
  }
  return cycles;
}

export function checkLayerBoundaries(graph) {
  const errors = [];
  const CONTEXT_CORE_ALLOWED_INTERNAL = new Set([
    "platform.js",
    "outline.js",
    "memory-query-core.js",
    "memory-graph.js",
    "memory-store.js",
    "sqlite.js",
  ]);
  for (const [fromRel, deps] of graph.entries()) {
    for (const toRel of deps) {
      if (toRel === "main.js") {
        errors.push(`Layer violation: src/${fromRel} cannot import L5 entry src/main.js`);
      }
      if (L0_LEAF_FILES.has(fromRel)) {
        errors.push(`Layer violation: L0 leaf src/${fromRel} cannot import internal src/${toRel}`);
      }
      if (fromRel.startsWith("context-core/")) {
        if (!toRel.startsWith("context-core/") && !CONTEXT_CORE_ALLOWED_INTERNAL.has(toRel)) {
          errors.push(`Layer violation: src/${fromRel} (context-core) cannot import src/${toRel}`);
        }
        if (fromRel === "context-core/index.js" && toRel === "context-core/vault-ops.js") {
          errors.push("Bundle budget guard: src/context-core/index.js must NOT re-export vault-ops.js");
        }
      }
      if (
        toRel.startsWith("drivers/")
        && !fromRel.startsWith("drivers/")
        && !DRIVER_PUBLIC_ENTRYPOINTS.has(toRel)
      ) {
        errors.push(
          `Driver boundary violation: src/${fromRel} cannot import concrete driver src/${toRel} directly; route via src/drivers/index.js`,
        );
      }
      if (
        UI_PRESENTATION_FILE_RE.test(fromRel)
        && (toRel.startsWith("drivers/") || toRel.startsWith("adapters/"))
      ) {
        errors.push(
          `Layer violation: presentation/entry module src/${fromRel} cannot import src/${toRel} directly`,
        );
      }
    }
  }
  return errors;
}

export function checkGrammarMarkerBoundary(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    const norm = rel.replace(/\\/g, "/");
    if (!UI_GRAMMAR_CONSUMER_RE.test(norm)) continue;
    const ast = parseModuleAst(code);
    let hit = "";
    walkAst(ast, (node) => {
      if (hit) return;
      if (node.type === "Literal") {
        const text = typeof node.value === "string"
          ? node.value
          : (node.regex ? node.regex.pattern : "");
        if (text && RAW_GRAMMAR_MARKER_RE.test(text)) hit = text;
      } else if (node.type === "TemplateElement") {
        const text = node.value?.cooked ?? node.value?.raw ?? "";
        if (text && RAW_GRAMMAR_MARKER_RE.test(text)) hit = text;
      }
    });
    if (hit) {
      errors.push(
        `Grammar boundary violation: src/${norm} matches raw internal marker (${JSON.stringify(hit.slice(0, 48))}); use helpers in src/outline.js or src/journal-child-executions.js`,
      );
    }
  }
  return errors;
}

const ALLOW_AUTO_TITLE_INDEX_FILES = new Set([
  "session-title-core.js",
  "session-titles.js",
  "journal-session-state.js",
]);
const SESSION_TITLE_CONSUMER_FILES = new Set([
  "view-cards.js",
  "view.js",
  "menubar-state.js",
  "project-task-model.js",
  "project-attention-model.js",
  "dashboard-data.js",
  "note-sessions.js",
  "client-bridge.js",
  "conversation.js",
  "external-state.js",
  "note-delegation.js",
  "recent-questions.js",
  "scan-coordinator.js",
]);
const DUPLICATE_TITLE_SYMBOLS = new Set([
  "isPlaceholderClientTitle",
  "isNoisePathBase",
  "PLACEHOLDER_CLIENT_TITLES",
  "NOISE_PATH_BASE_RE",
]);

export function checkSessionTitleBoundary(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    const norm = rel.replace(/\\/g, "/");
    const ast = parseModuleAst(code);
    const deps = new Set(parseStaticImports(code).map((spec) => resolveRelImport(norm, spec)));

    if (SESSION_TITLE_CONSUMER_FILES.has(norm) && !deps.has("session-title-core.js")) {
      errors.push(
        `Session title boundary violation: src/${norm} must import resolveSessionDisplayTitle from src/session-title-core.js`,
      );
    }

    let autoTitleIndexHit = false;
    const dupHits = new Set();
    walkAst(ast, (node) => {
      if (!ALLOW_AUTO_TITLE_INDEX_FILES.has(norm) && !autoTitleIndexHit && node.type === "MemberExpression" && node.computed) {
        const inner = node.object?.type === "ChainExpression" ? node.object.expression : node.object;
        const propName = inner?.type === "MemberExpression"
          ? (inner.computed ? inner.property?.value : inner.property?.name)
          : "";
        if (propName === "menuBarAutoTitles") autoTitleIndexHit = true;
      }
      if (norm !== "session-title-core.js") {
        if (node.type === "FunctionDeclaration" && node.id?.name && DUPLICATE_TITLE_SYMBOLS.has(node.id.name)) {
          dupHits.add(node.id.name);
        } else if (node.type === "VariableDeclarator" && node.id?.name && DUPLICATE_TITLE_SYMBOLS.has(node.id.name)) {
          dupHits.add(node.id.name);
        }
      }
    });
    if (autoTitleIndexHit) {
      errors.push(
        `Session title boundary violation: src/${norm} indexes menuBarAutoTitles[...] directly; route via src/session-title-core.js or src/session-titles.js`,
      );
    }
    for (const sym of [...dupHits].sort()) {
      errors.push(
        `Session title boundary violation: src/${norm} duplicates ${sym}; import/re-export from src/session-title-core.js`,
      );
    }
  }
  return errors;
}

export function checkFileSizes(filesByRel, caps = FILE_SIZE_CAPS) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    const norm = rel.replace(/\\/g, "/");
    const limit = caps.overrides?.[norm] ?? caps.defaultLimit;
    if (!limit) continue;
    const lines = String(code).split("\n").length;
    if (lines > limit) {
      errors.push(`File size guardrail: src/${norm} is ${lines} lines (limit ${limit}). Split cohesive helpers instead of growing monoliths.`);
    }
  }
  return errors;
}

export function checkStyleEntry(source) {
  const file = "src/styles/index.css";
  const { code, warnings } = transformSync(source, { loader: "css", legalComments: "none", sourcefile: file });
  // esbuild prints each parsed import on its own line and removes comments.
  const lines = code.trimEnd().split("\n").filter(Boolean);
  if (warnings.length || !lines.every((line) => line.startsWith("@import "))) {
    return [`Style entry guard: ${file} only accepts @import rules and comments. Move feature rules to their stylesheet in src/styles/.`];
  }
  const layerRank = (p) => (/^\.\/base\/motion\.css$/.test(p) ? 2 : /^\.\/views\//.test(p) ? 1 : /^\.\/base\//.test(p) ? 0 : -1);
  let maxRank = -1;
  for (const line of lines) {
    const m = /^@import\s+(?:url\()?\s*["']([^"']+)["']/.exec(line);
    const importPath = m?.[1] || "";
    const rank = layerRank(importPath);
    if (rank < 0) continue;
    if (rank < maxRank) {
      return [`Style entry order guard: ${file} must import layers in order base/* -> views/* -> base/motion.css (out-of-order: ${importPath}).`];
    }
    maxRank = rank;
  }
  return [];
}

export function extractPluginApiObjectKeys(mainSource) {
  const ast = parseModuleAst(mainSource);
  const keys = [];
  walkAst(ast, (node) => {
    if (
      node.type === "AssignmentExpression"
      && node.left?.type === "MemberExpression"
      && node.left.object?.type === "ThisExpression"
      && node.left.property?.name === "api"
      && node.right?.type === "CallExpression"
      && node.right.arguments?.[0]?.type === "ObjectExpression"
    ) {
      for (const prop of node.right.arguments[0].properties || []) {
        const k = prop.key?.name || prop.key?.value;
        if (k) keys.push(k);
      }
    }
  });
  return keys;
}

export function extractClientCommandNames(clientBridgeSource) {
  const ast = parseModuleAst(clientBridgeSource);
  const names = new Set();
  walkAst(ast, (node) => {
    if (
      node.type === "FunctionDeclaration"
      && node.id?.name === "applyClientCommand"
    ) {
      walkAst(node.body, (inner) => {
        if (
          inner.type === "BinaryExpression"
          && inner.operator === "==="
          && inner.left?.type === "Identifier"
          && inner.left.name === "action"
          && inner.right?.type === "Literal"
          && typeof inner.right.value === "string"
        ) {
          names.add(inner.right.value);
        }
      });
    }
  });
  return [...names].sort();
}

export function checkHostAndProtocolContracts({
  mainSource,
  clientBridgeSource,
  pluginApiMethods,
  pluginApiMetaKeys,
  clientBridgeCommands,
  hostCapabilityKeys,
  createHostCapabilities,
}) {
  const errors = [];
  if (typeof mainSource === "string" && Array.isArray(pluginApiMethods)) {
    const actualKeys = new Set(extractPluginApiObjectKeys(mainSource));
    const expectedKeys = new Set([...pluginApiMethods, ...(pluginApiMetaKeys || [])]);
    for (const k of [...actualKeys].sort()) {
      if (!expectedKeys.has(k)) {
        errors.push(`Plugin API contract drift: this.api exposes undocumented key "${k}" not listed in PLUGIN_API_METHODS/META`);
      }
    }
    for (const k of [...expectedKeys].sort()) {
      if (!actualKeys.has(k)) {
        errors.push(`Plugin API contract drift: expected key "${k}" missing from this.api in src/main.js`);
      }
    }
  }
  if (typeof clientBridgeSource === "string" && Array.isArray(clientBridgeCommands)) {
    const actualCmds = new Set(extractClientCommandNames(clientBridgeSource));
    const expectedCmds = new Set(clientBridgeCommands);
    for (const c of [...actualCmds].sort()) {
      if (!expectedCmds.has(c)) {
        errors.push(`ClientBridge command drift: action "${c}" in applyClientCommand() missing from CLIENT_BRIDGE_COMMANDS`);
      }
    }
    for (const c of [...expectedCmds].sort()) {
      if (!actualCmds.has(c)) {
        errors.push(`ClientBridge command drift: CLIENT_BRIDGE_COMMANDS("${c}") not handled in applyClientCommand()`);
      }
    }
  }
  if (typeof createHostCapabilities === "function" && Array.isArray(hostCapabilityKeys)) {
    const actualCaps = new Set(Object.keys(createHostCapabilities({}) || {}));
    const expectedCaps = new Set(hostCapabilityKeys);
    for (const k of [...actualCaps].sort()) {
      if (!expectedCaps.has(k)) {
        errors.push(`Host capability drift: createHostCapabilities() key "${k}" missing from HOST_CAPABILITY_KEYS`);
      }
    }
    for (const k of [...expectedCaps].sort()) {
      if (!actualCaps.has(k)) {
        errors.push(`Host capability drift: HOST_CAPABILITY_KEYS("${k}") missing from createHostCapabilities()`);
      }
    }
  }
  return errors;
}

export function checkSubprocessWindowsHide(filesByRel) {
  const errors = [];
  const childProcessModule = (name) => name === "node:child_process" || name === "child_process";
  const method = /^(?:exec|execSync|execFile|execFileSync|spawn|spawnSync)$/;
  const posixBinary = /^(?:\/usr\/s?bin\/|\/bin\/|xdg-open$|ps$)/;
  const propertyName = (node, computed) => computed || node?.type === "Literal" ? node?.value : node?.name;
  const hidesOnWindows = (node) => node?.value === true || (
    node?.type === "BinaryExpression" && node.operator === "===" && node.right?.value === "win32" &&
    (node.left?.name === "platform" || (node.left?.object?.name === "process" && node.left?.property?.name === "platform"))
  );
  for (const [rel, code] of Object.entries(filesByRel)) {
    if (!/\bchild_process\b/.test(code)) continue;
    const ast = parseModuleAst(code);
    const calls = new Map();
    const namespaces = new Set();
    walkAst(ast, (node) => {
      if (node.type === "ImportDeclaration" && childProcessModule(node.source?.value)) {
        for (const spec of node.specifiers) {
          if (spec.type === "ImportSpecifier") {
            const name = spec.imported.name || spec.imported.value;
            if (method.test(name)) calls.set(spec.local.name, name);
          } else namespaces.add(spec.local.name);
        }
      }
      if (node.type === "VariableDeclarator" && node.init?.type === "CallExpression" &&
          node.init.callee?.name === "require" && childProcessModule(node.init.arguments?.[0]?.value)) {
        if (node.id.type === "Identifier") namespaces.add(node.id.name);
        if (node.id.type === "ObjectPattern") {
          for (const prop of node.id.properties) {
            const name = propertyName(prop.key, prop.computed);
            if (method.test(name) && prop.value?.type === "Identifier") calls.set(prop.value.name, name);
          }
        }
      }
    });
    if (!calls.size && !namespaces.size) continue;
    walkAst(ast, (node) => {
      if (node.type !== "CallExpression") return;
      const { callee, arguments: args } = node;
      const fnName = callee.type === "Identifier" ? calls.get(callee.name)
        : callee.type === "MemberExpression" && namespaces.has(callee.object?.name) ? propertyName(callee.property, callee.computed) : "";
      if (!fnName || !method.test(fnName)) return;
      if (typeof args[0]?.value === "string" && posixBinary.test(args[0].value)) return;
      if (rel === "security.js" && fnName === "spawn") return; // wrapped with win32 windowsHide branches
      const opts = args[1]?.type === "ObjectExpression" ? args[1] : args[2];
      const hide = opts?.type === "ObjectExpression" && opts.properties.findLast(
        (prop) => prop.type === "SpreadElement" || propertyName(prop.key, prop.computed) === "windowsHide",
      );
      if (!hidesOnWindows(hide?.value)) {
        errors.push(`Windows subprocess guard: src/${rel} calls ${fnName}() without windowsHide: true on Windows`);
      }
    });
  }
  return errors;
}

export function checkTestRegistry(testFiles, runnerSource) {
  const errors = [];
  const ast = parseModuleAst(runnerSource);
  const registered = new Set();
  const duplicates = new Set();
  walkAst(ast, (node) => {
    if (
      node.type === "VariableDeclarator"
      && node.id?.type === "Identifier"
      && (node.id.name === "nodeTestBatches" || node.id.name === "standaloneTests")
      && node.init?.type === "ArrayExpression"
    ) {
      walkAst(node.init, (inner) => {
        if (inner.type === "Literal" && typeof inner.value === "string" && inner.value.endsWith(".test.mjs")) {
          if (registered.has(inner.value)) duplicates.add(inner.value);
          registered.add(inner.value);
        }
      });
    }
  });
  const onDisk = new Set((testFiles || []).filter((f) => f.endsWith(".test.mjs")));
  for (const f of [...onDisk].sort()) {
    if (!registered.has(f)) {
      errors.push(`Unregistered test file: test/${f} is missing from scripts/run-tests.mjs`);
    }
  }
  for (const f of [...registered].sort()) {
    if (!onDisk.has(f)) {
      errors.push(`Missing test file: scripts/run-tests.mjs references test/${f} which does not exist`);
    }
  }
  for (const f of [...duplicates].sort()) {
    errors.push(`Duplicate test registration: scripts/run-tests.mjs lists test/${f} multiple times`);
  }
  return errors;
}

function walkTestMjsFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkTestMjsFiles(abs, out);
    else if (ent.name.endsWith(".mjs")) out.push(abs);
  }
  return out.sort();
}

export function checkTestHygiene(testFilesByRel) {
  const errors = [];
  const isVmMod = (v) => v === "vm" || v === "node:vm";
  for (const [rel, code] of Object.entries(testFilesByRel || {})) {
    if (!/\b(?:node:)?vm\b/.test(code)) continue;
    const ast = parseModuleAst(code);
    let hit = false;
    walkAst(ast, (node) => {
      if (hit) return;
      if (
        (node.type === "ImportDeclaration" || node.type === "ExportNamedDeclaration"
          || node.type === "ExportAllDeclaration" || node.type === "ImportExpression")
        && node.source?.type === "Literal"
        && isVmMod(node.source.value)
      ) {
        hit = true;
      } else if (
        node.type === "CallExpression"
        && node.callee?.type === "Identifier"
        && node.callee.name === "require"
        && node.arguments?.[0]?.type === "Literal"
        && isVmMod(node.arguments[0].value)
      ) {
        hit = true;
      }
    });
    if (hit) {
      const norm = rel.replace(/\\/g, "/");
      errors.push(`Test hygiene violation: test/${norm} cannot import vm/node:vm; use test/helpers/load-plugin.mjs or direct imports`);
    }
  }
  return errors;
}

export function checkSpecAndVersionSync(root, actualSrcRels, versionMap) {
  const errors = [];
  const archPath = path.join(root, "docs/specs/architecture-and-boundaries.md");
  const contractsPath = path.join(root, "docs/specs/data-and-markdown-contracts.md");
  if (!fs.existsSync(archPath) || !fs.existsSync(contractsPath)) {
    errors.push("Missing docs/specs/architecture-and-boundaries.md or data-and-markdown-contracts.md");
    return errors;
  }
  const archText = fs.readFileSync(archPath, "utf8");
  const contractsText = fs.readFileSync(contractsPath, "utf8");

  // 1. Bidirectional src/ module sync in architecture-and-boundaries.md
  for (const rel of actualSrcRels) {
    if (!archText.includes(`\`src/${rel}\``)) {
      errors.push(`Spec sync drift: src/${rel} missing from docs/specs/architecture-and-boundaries.md`);
    }
  }
  const referenced = [...new Set(
    [...archText.matchAll(/`(src\/[a-zA-Z0-9._/-]+\.(?:js|css|swift|c|h|md))`/g)].map((m) => m[1]),
  )].sort();
  for (const rel of referenced) {
    if (!fs.existsSync(path.join(root, rel))) {
      errors.push(`Spec ghost entry: docs/specs/architecture-and-boundaries.md references ${rel} which does not exist`);
    }
  }

  const specs = new Map([
    ["architecture-and-boundaries.md", archText],
    ["data-and-markdown-contracts.md", contractsText],
  ]);
  for (const [name, expected] of Object.entries(versionMap)) {
    const field = name === "PLUGIN_API_VERSION" ? "this\\.api[^\\n]*?\\bversion\\s*:"
      : name === "CLIENT_BRIDGE_SCHEMA_VERSION" ? "\\bschemaVersion\\s*=" : `\\b${name}\\s*=`;
    const pattern = new RegExp(`${field}\\s*(\\d+)\\b`, "g");
    let found = false;
    for (const [file, source] of specs) {
      for (const [, written] of source.matchAll(pattern)) {
        found = true;
        if (Number(written) !== expected) {
          errors.push(`Spec version drift: ${file} lists ${name}=${written} (actual ${expected})`);
        }
      }
    }
    if (!found) errors.push(`Spec version drift: ${name}=${expected} is missing from docs/specs/`);
  }

  return errors;
}

export const ASSET_MAX_BYTES = 800 * 1024;
export const LEGACY_LARGE_ASSETS = new Set([
  "assets/demo.gif",
  "assets/ai-record-operations-demo.gif",
]);
// Preserved on main so already-generated showcase notes from Agent Deck <= 1.20.2 keep loading raw GitHub URLs.
export const LEGACY_SHOWCASE_ASSETS = new Set([
  "assets/agents.png",
  "assets/project-workbench.en.png",
]);
const FORBIDDEN_ASSET_VIDEO_RE = /\.(?:mp4|mov|mkv|webm|m4v|avi)$/i;
const ASSET_REF_RE = /(?<![a-zA-Z0-9_-])assets\/([a-zA-Z0-9._/-]+\.[a-zA-Z0-9]+)/g;

function walkAssetFiles(dir, root, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    if (ent.name === ".DS_Store") continue;
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkAssetFiles(abs, root, out);
    else out.push(path.relative(root, abs).replace(/\\/g, "/"));
  }
  return out.sort();
}

function walkMarkdownFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkMarkdownFiles(abs, out);
    else if (ent.name.endsWith(".md")) out.push(abs);
  }
  return out.sort();
}

export function checkAssetHygiene(root = DEFAULT_ROOT) {
  const assetsDir = path.join(root, "assets");
  if (!fs.existsSync(assetsDir)) return [];

  const assetRels = walkAssetFiles(assetsDir, root);
  if (!assetRels.length) return [];

  const referenced = new Set();
  const addRefsFromText = (text) => {
    for (const m of String(text || "").matchAll(ASSET_REF_RE)) {
      referenced.add(`assets/${m[1]}`);
    }
  };

  const srcDir = path.join(root, "src");
  if (fs.existsSync(srcDir)) {
    for (const abs of walkJsFiles(srcDir)) {
      const code = fs.readFileSync(abs, "utf8");
      addRefsFromText(code);
    }
  }

  for (const name of ["README.md", "README.zh-CN.md", "CHANGELOG.md"]) {
    const p = path.join(root, name);
    if (fs.existsSync(p)) addRefsFromText(fs.readFileSync(p, "utf8"));
  }
  for (const abs of walkMarkdownFiles(path.join(root, "docs", "wiki"))) {
    addRefsFromText(fs.readFileSync(abs, "utf8"));
  }

  const errors = [];
  for (const rel of assetRels) {
    const abs = path.join(root, rel);
    if (FORBIDDEN_ASSET_VIDEO_RE.test(rel)) {
      errors.push(`Asset media guard: ${rel} is a video; host videos on GitHub Releases instead of committing them.`);
      continue;
    }
    const size = fs.statSync(abs).size;
    if (size > ASSET_MAX_BYTES && !LEGACY_LARGE_ASSETS.has(rel)) {
      errors.push(
        `Asset size guardrail: ${rel} is ${(size / 1024).toFixed(1)}KB (limit ${(ASSET_MAX_BYTES / 1024).toFixed(0)}KB); compress to WebP or host on GitHub Releases.`,
      );
    }
    if (!referenced.has(rel) && !LEGACY_SHOWCASE_ASSETS.has(rel)) {
      errors.push(
        `Orphan asset: ${rel} is not referenced by src/, README, Wiki, or CHANGELOG; remove unused assets with trash to prevent repo bloat.`,
      );
    }
  }
  return errors;
}

export const DOC_SIZE_CAPS = Object.freeze({
  "AGENTS.md": 14 * 1024,
  "docs/task-workflow.zh-CN.md": 16 * 1024,
  "docs/specs/architecture-and-boundaries.md": 36 * 1024,
  "docs/specs/data-and-markdown-contracts.md": 24 * 1024,
  "docs/specs/context-protocol.zh-CN.md": 22 * 1024,
  "docs/specs/design-language-and-ui.md": 14 * 1024,
  "docs/specs/pitfalls-and-lessons.md": 14 * 1024,
  "docs/specs/acp-integration.zh-CN.md": 8 * 1024,
});

export const DOC_MAX_PROSE_LINE_CHARS = 700;

export function checkDocBloat(
  root = DEFAULT_ROOT,
  { caps = DOC_SIZE_CAPS, maxLineChars = DOC_MAX_PROSE_LINE_CHARS } = {},
) {
  const errors = [];
  for (const [rel, maxBytes] of Object.entries(caps)) {
    const abs = path.join(root, ...rel.split("/"));
    if (!fs.existsSync(abs)) continue;
    const text = fs.readFileSync(abs, "utf8");
    const bytes = Buffer.byteLength(text, "utf8");
    if (bytes > maxBytes) {
      errors.push(`Doc size bloat: ${rel} is ${bytes}B (cap ${maxBytes}B)`);
    }
    let inFence = false;
    const lines = text.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*```/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      if (line.trim().startsWith("|")) continue;
      if (line.length > maxLineChars) {
        errors.push(`Doc prose line bloat: ${rel}:${i + 1} is ${line.length} chars (cap ${maxLineChars} chars)`);
      }
    }
  }
  return errors;
}

const WIKI_LANG_LINK_RE = /\[(?:English|中文)\]\(([A-Za-z0-9._-]+)\)/g;
const WIKI_REL_ASSET_RE = /(?:src=["']|!\[[^\]]*\]\()assets\//;
const README_WIKI_URL_RE = /https:\/\/github\.com\/MatsuriMW\/obsidian-agent-deck\/wiki\/([A-Za-z0-9._-]+)(?:#[^\s)\]"'>]*)?/g;

export function checkWikiHygiene(root = DEFAULT_ROOT) {
  const wikiDir = path.join(root, "docs", "wiki");
  if (!fs.existsSync(wikiDir)) return [];

  const files = fs.readdirSync(wikiDir).filter((f) => f.endsWith(".md")).sort();
  if (!files.length) return [];

  const pages = new Set(files.map((f) => f.replace(/\.md$/, "")));
  const contentFiles = files.filter((f) => f !== "_Sidebar.md");
  const contentSet = new Set(contentFiles);
  const errors = [];

  for (const file of contentFiles) {
    if (file.endsWith(".en.md")) {
      const zhFile = `${file.slice(0, -6)}.md`;
      if (!contentSet.has(zhFile)) {
        errors.push(`Wiki parity violation: docs/wiki/${file} is missing Chinese counterpart docs/wiki/${zhFile}`);
      }
    } else {
      const enFile = `${file.slice(0, -3)}.en.md`;
      if (!contentSet.has(enFile)) {
        errors.push(`Wiki parity violation: docs/wiki/${file} is missing English counterpart docs/wiki/${enFile}`);
      }
    }
  }

  const sidebarPath = path.join(wikiDir, "_Sidebar.md");
  if (fs.existsSync(sidebarPath)) {
    const sidebarText = fs.readFileSync(sidebarPath, "utf8");
    const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    for (const file of contentFiles) {
      const page = file.replace(/\.md$/, "");
      const linkRe = new RegExp(`(?:\\\\?\\||\\()${escapeRegExp(page)}(?:\\]\\]|\\))`);
      if (!linkRe.test(sidebarText)) {
        errors.push(`Wiki sidebar drift: docs/wiki/${file} is not linked in docs/wiki/_Sidebar.md`);
      }
    }
  }

  for (const file of files) {
    const lines = fs.readFileSync(path.join(wikiDir, file), "utf8").split(/\r?\n/);
    let inFence = false;
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const stripped = line.replace(/`[^`]*`/g, "");
      for (const m of stripped.matchAll(/\[\[([^\]]+)\]\]/g)) {
        const inner = m[1];
        if (inner.includes("#^")) continue;
        const pipeParts = inner.split(/\\?\|/);
        if (pipeParts.length < 2) continue;
        const target = pipeParts[1].split("#")[0].trim();
        if (target && !target.startsWith("#") && !pages.has(target)) {
          errors.push(`Wiki broken link: docs/wiki/${file}:${i + 1} -> [[...|${target}]] (missing docs/wiki/${target}.md)`);
        }
      }
      if (i === 0) {
        for (const m of stripped.matchAll(WIKI_LANG_LINK_RE)) {
          if (!pages.has(m[1])) {
            errors.push(`Wiki broken link: docs/wiki/${file}:1 -> (${m[1]}) (missing docs/wiki/${m[1]}.md)`);
          }
        }
      }
      if (WIKI_REL_ASSET_RE.test(stripped)) {
        errors.push(`Wiki relative asset: docs/wiki/${file}:${i + 1} uses relative assets/ path (GitHub Wiki requires full CDN/raw URL)`);
      }
    }
  }

  for (const readmeName of ["README.md", "README.zh-CN.md"]) {
    const readmePath = path.join(root, readmeName);
    if (!fs.existsSync(readmePath)) continue;
    const readmeText = fs.readFileSync(readmePath, "utf8");
    for (const m of readmeText.matchAll(README_WIKI_URL_RE)) {
      const slug = m[1];
      if (!pages.has(slug)) {
        errors.push(`README broken wiki link: ${readmeName} references missing docs/wiki/${slug}.md`);
      } else if (readmeName === "README.md" && !slug.endsWith(".en") && pages.has(`${slug}.en`)) {
        errors.push(`README wiki language mismatch: README.md links to ${slug} instead of ${slug}.en`);
      }
    }
  }

  return errors;
}

const AUTHOR_CREDIT_ALLOWED_FILES = new Set([
  "settings/about.js",
]);

export function checkOpenSourceHygiene(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    if (/\/Users\/chenchen/.test(code) || /Documents[/\\]马自立/.test(code) || /vault=马自立/.test(code)) {
      errors.push(`Open-source hygiene violation: src/${rel} contains personal local path or vault name`);
      continue;
    }
    const allowAuthorName = AUTHOR_CREDIT_ALLOWED_FILES.has(rel) || rel.startsWith("locales/");
    if (!allowAuthorName && /马自立/.test(code)) {
      errors.push(`Open-source hygiene violation: src/${rel} contains personal local path or vault name`);
    }
  }
  return errors;
}

export async function runArchLint(root = DEFAULT_ROOT) {
  const srcDir = path.join(root, "src");
  const absJs = walkJsFiles(srcDir);
  const absAllSrc = walkAllSrcFiles(srcDir);
  const filesByRel = {};
  for (const abs of absJs) {
    const rel = path.relative(srcDir, abs).replace(/\\/g, "/");
    filesByRel[rel] = fs.readFileSync(abs, "utf8");
  }
  const allSrcRels = absAllSrc.map((abs) => path.relative(srcDir, abs).replace(/\\/g, "/"));

  const graph = buildImportGraph(filesByRel);
  const errors = [];

  for (const cyc of findImportCycles(graph)) {
    errors.push(`Circular import detected: ${cyc.map((c) => `src/${c}`).join(" -> ")}`);
  }
  errors.push(...checkLayerBoundaries(graph));
  errors.push(...checkGrammarMarkerBoundary(filesByRel));
  errors.push(...checkSessionTitleBoundary(filesByRel));
  errors.push(...checkFileSizes(filesByRel));
  errors.push(...checkStyleEntry(fs.readFileSync(path.join(srcDir, "styles", "index.css"), "utf8")));
  errors.push(...checkSubprocessWindowsHide(filesByRel));
  errors.push(...checkOpenSourceHygiene(filesByRel));
  errors.push(...checkAssetHygiene(root));
  errors.push(...checkDocBloat(root));
  errors.push(...checkWikiHygiene(root));
  errors.push(...runDesignLint(root).errors);

  const [
    constMod, hostBridgeMod, clientBridgeMod, cacheMod, storeMod,
    harnessDetectMod, vaultIndexMod, ftsMod, localStateDbMod, remoteSshConfigMod,
    historyScopeMod, cursorSessionsMod, traeSessionsMod,
  ] = await Promise.all([
    import(pathToFileURL(path.join(srcDir, "constants.js")).href),
    import(pathToFileURL(path.join(srcDir, "host-bridge.js")).href),
    import(pathToFileURL(path.join(srcDir, "client-bridge.js")).href),
    import(pathToFileURL(path.join(srcDir, "usage-cache.js")).href),
    import(pathToFileURL(path.join(srcDir, "usage-store.js")).href),
    import(pathToFileURL(path.join(srcDir, "harness-detect.js")).href),
    import(pathToFileURL(path.join(srcDir, "context-core/vault-index.js")).href),
    import(pathToFileURL(path.join(srcDir, "context-core/fts-index.js")).href),
    import(pathToFileURL(path.join(srcDir, "local-state-db.js")).href),
    import(pathToFileURL(path.join(srcDir, "remote-ssh-config.js")).href),
    import(pathToFileURL(path.join(srcDir, "history-scope.js")).href),
    import(pathToFileURL(path.join(srcDir, "adapters/cursor-sessions.js")).href),
    import(pathToFileURL(path.join(srcDir, "adapters/trae-sessions.js")).href),
  ]);

  errors.push(...checkHostAndProtocolContracts({
    mainSource: filesByRel["main.js"],
    clientBridgeSource: filesByRel["client-bridge.js"],
    pluginApiMethods: clientBridgeMod.PLUGIN_API_METHODS,
    pluginApiMetaKeys: clientBridgeMod.PLUGIN_API_META_KEYS,
    clientBridgeCommands: clientBridgeMod.CLIENT_BRIDGE_COMMANDS,
    hostCapabilityKeys: hostBridgeMod.HOST_CAPABILITY_KEYS,
    createHostCapabilities: hostBridgeMod.createHostCapabilities,
  }));

  const testDir = path.join(root, "test");
  const runnerPath = path.join(root, "scripts/run-tests.mjs");
  if (fs.existsSync(testDir) && fs.existsSync(runnerPath)) {
    const testFiles = fs.readdirSync(testDir).filter((f) => f.endsWith(".test.mjs"));
    errors.push(...checkTestRegistry(testFiles, fs.readFileSync(runnerPath, "utf8")));
  }
  if (fs.existsSync(testDir)) {
    const testFilesByRel = {};
    for (const abs of walkTestMjsFiles(testDir)) {
      const rel = path.relative(testDir, abs).replace(/\\/g, "/");
      testFilesByRel[rel] = fs.readFileSync(abs, "utf8");
    }
    errors.push(...checkTestHygiene(testFilesByRel));
  }

  errors.push(...checkSpecAndVersionSync(root, allSrcRels, {
    STORE_VERSION: constMod.STORE_VERSION,
    MEMORY_QUERY_ASSET_VERSION: constMod.MEMORY_QUERY_ASSET_VERSION,
    MEMORY_MCP_ASSET_VERSION: constMod.MEMORY_MCP_ASSET_VERSION,
    HARNESS_DETECTION_VERSION: harnessDetectMod.HARNESS_DETECTION_VERSION,
    SUMMARY_VERSION: storeMod.SUMMARY_VERSION,
    USAGE_CACHE_VERSION: cacheMod.USAGE_CACHE_VERSION,
    LOCAL_STATE_DB_VERSION: localStateDbMod.LOCAL_STATE_DB_VERSION,
    INDEX_VERSION: vaultIndexMod.INDEX_VERSION,
    FTS_SCHEMA_VERSION: ftsMod.FTS_SCHEMA_VERSION,
    PLUGIN_API_VERSION: clientBridgeMod.PLUGIN_API_VERSION,
    CLIENT_BRIDGE_SCHEMA_VERSION: clientBridgeMod.CLIENT_BRIDGE_SCHEMA_VERSION,
    REMOTE_MANIFEST_VERSION: remoteSshConfigMod.REMOTE_MANIFEST_VERSION,
    REMOTE_SSH_PROTOCOL_VERSION: remoteSshConfigMod.REMOTE_SSH_PROTOCOL_VERSION,
    HISTORY_SCOPE_VERSION: historyScopeMod.HISTORY_SCOPE_VERSION,
    CURSOR_HOOK_VERSION: cursorSessionsMod.CURSOR_HOOK_VERSION,
    TRAE_HOOK_VERSION: traeSessionsMod.TRAE_HOOK_VERSION,
  }));

  return {
    ok: errors.length === 0,
    fileCount: absAllSrc.length,
    jsCount: absJs.length,
    errors,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  runArchLint()
    .then((res) => {
      if (!res.ok) {
        console.error(`✗ arch lint failed (${res.errors.length} issue(s)):\n- ${res.errors.join("\n- ")}`);
        process.exit(1);
      }
      console.log(`PASS lint-arch: ${res.fileCount} src/ files (${res.jsCount} JS) · 0 cycles · layer/protocol/host/version/spec/assets/wiki/tests/design synced`);
    })
    .catch((err) => {
      console.error(err);
      process.exit(1);
    });
}
