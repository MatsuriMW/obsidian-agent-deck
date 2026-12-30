import path from "node:path";

import { parseModuleAst, walkAst } from "./ast-primitives.mjs";

export function isL0LeafRel(rel) {
  const norm = String(rel || "").replace(/\\/g, "/");
  return norm.startsWith("core/") || norm.startsWith("infra/") || norm === "kernel/event-bus.js";
}

export const DRIVER_PUBLIC_ENTRYPOINTS = new Set([
  "drivers/index.js",
  "drivers/driver-contract.js",
  "drivers/jsonl-helpers.js",
]);

const UI_PRESENTATION_FILE_RE = /^(?:ui\/(?!settings\/).+\.js|(?:main|menubar\/[^/]+|projects\/workbench-note|plugin\/ui-lifecycle)\.js)$/;

export const UI_SUBLAYER_ALLOW = {
  "ui-shared": new Set(["ui-shared"]),
  "attention-ruler": new Set(["attention-ruler", "ui-shared"]),
  keyword: new Set(["keyword", "ui-shared"]),
  modals: new Set(["modals", "ui-shared"]),
  conversation: new Set(["conversation", "ui-shared"]),
  "reply-inbox": new Set(["reply-inbox", "ui-shared"]),
  review: new Set(["review", "ui-shared"]),
  memory: new Set(["memory", "ui-shared"]),
  "record-views": new Set(["record-views", "ui-shared", "keyword"]),
  "fractal-board": new Set(["fractal-board", "ui-shared", "keyword"]),
  "project-board": new Set(["project-board", "ui-shared", "keyword", "modals", "attention-ruler"]),
  settings: new Set(["settings", "ui-shared", "modals"]),
  editor: new Set(["editor", "ui-shared", "modals", "record-views", "fractal-board"]),
  workbench: new Set(["workbench", "ui-shared", "editor"]),
  sidebar: new Set(["sidebar", "ui-shared", "modals", "editor", "attention-ruler"]),
};

export function uiSublayerOfRel(rel) {
  const norm = rel.replace(/\\/g, "/");
  if (!norm.startsWith("ui/")) return null;
  const parts = norm.split("/");
  return parts.length === 2 ? "ui-shared" : parts[1];
}

export function checkUiSublayerBoundaries(graph, allowMap = UI_SUBLAYER_ALLOW) {
  const errors = [];
  for (const [fromRel, deps] of graph.entries()) {
    const fromBucket = uiSublayerOfRel(fromRel);
    if (!fromBucket) continue;
    if (!(fromBucket in allowMap)) {
      errors.push(`UI sub-layer error: src/${fromRel} belongs to unregistered sub-layer "${fromBucket}"`);
      continue;
    }
    const allowed = allowMap[fromBucket];
    for (const toRel of deps) {
      const toBucket = uiSublayerOfRel(toRel);
      if (!toBucket) continue;
      if (!(toBucket in allowMap) || !allowed.has(toBucket)) {
        errors.push(`UI sub-layer violation: src/${fromRel} (${fromBucket}) must not import src/${toRel} (${toBucket})`);
      }
    }
  }
  return errors;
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

const DOMAIN_TO_UI_SOURCE_RE = /^(?:projects|delegation|notes)\//;

export const LEGACY_DOMAIN_TO_UI_IMPORTS = new Set([
  "delegation/payload.js -> ui/record-views/record-menu.js",
  "delegation/staged-queue-controller.js -> ui/keyword/task-status.js",
  "delegation/staged-queue-controller.js -> ui/sidebar/staged-queue-ui.js",
  "delegation/workbench-waves.js -> ui/editor/editor-refresh.js",
  "notes/delegation.js -> ui/icons.js",
  "notes/delegation.js -> ui/modals/dialog.js",
  "notes/record-actions.js -> ui/icons.js",
  "notes/record-actions.js -> ui/record-views/record-menu.js",
  "notes/record-actions.js -> ui/record-views/task-export.js",
  "notes/reply-actions.js -> ui/modals/dialog.js",
  "notes/reply-actions.js -> ui/reply-inbox/reply-inbox-view.js",
  "notes/reply-actions.js -> ui/reply-inbox/reply-modal.js",
  "notes/sessions.js -> ui/conversation/conversation-modal.js",
  "notes/sessions.js -> ui/editor/editor-refresh.js",
  "projects/task-actions.js -> ui/keyword/task-status.js",
]);

export function checkLayerBoundaries(
  graph,
  {
    legacyDomainToUi = LEGACY_DOMAIN_TO_UI_IMPORTS,
    checkDomainUiStale = false,
  } = {},
) {
  const errors = [];
  const seenDomainUi = new Set();
  const CONTEXT_CORE_ALLOWED_INTERNAL = new Set([
    "infra/platform.js",
    "core/outline.js",
    "core/memory-query-core.js",
    "memory/graph.js",
    "memory/store.js",
    "infra/sqlite.js",
  ]);
  for (const [fromRel, deps] of graph.entries()) {
    for (const toRel of deps) {
      if (toRel === "main.js") {
        errors.push(`Layer violation: src/${fromRel} cannot import L5 entry src/main.js`);
      }
      if ((fromRel === "memory/graph.js" && toRel !== "data-paths.js")
        || (fromRel === "data-paths.js" && toRel !== "infra/platform.js")) {
        errors.push("Layer violation: unexpected dependency src/" + fromRel + " -> src/" + toRel);
      }
      if (isL0LeafRel(fromRel)) {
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
      if ((fromRel.startsWith("drivers/") || fromRel.startsWith("adapters/")) && toRel.startsWith("ui/")) {
        errors.push(
          `Layer violation: driver/adapter src/${fromRel} cannot import UI module src/${toRel}`,
        );
      }
      if (DOMAIN_TO_UI_SOURCE_RE.test(fromRel) && toRel.startsWith("ui/")) {
        const edge = `${fromRel} -> ${toRel}`;
        seenDomainUi.add(edge);
        if (!legacyDomainToUi.has(edge)) {
          errors.push(
            `Layer violation: domain module src/${fromRel} must not introduce new import of UI module src/${toRel}`,
          );
        }
      }
    }
  }
  if (checkDomainUiStale) {
    for (const edge of [...legacyDomainToUi].sort()) {
      if (!seenDomainUi.has(edge)) {
        errors.push(
          `Domain-to-UI ratchet: stale entry "${edge}" in LEGACY_DOMAIN_TO_UI_IMPORTS no longer exists; remove it to tighten the ratchet`,
        );
      }
    }
  }
  return errors;
}
