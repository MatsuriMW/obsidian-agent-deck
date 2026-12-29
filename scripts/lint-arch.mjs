import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { transformSync } from "esbuild";
import * as espree from "espree";
import { runDesignLint, stripCssCommentsPreserveLines } from "./lint-design.mjs";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export function isL0LeafRel(rel) {
  const norm = String(rel || "").replace(/\\/g, "/");
  return norm.startsWith("core/") || norm.startsWith("infra/") || norm === "kernel/event-bus.js";
}

export const LEGACY_ROOT_JS_FILES = new Set([
  "acp-runner.js", "agent-assets.js", "agent-binaries.js", "agent-ingestors.js",
  "agent-registry.js", "agent-watchers.js", "ai-records.js", "analytics.js",
  "autolog-classifier.js", "autolog.js", "aux-session-meta.js", "background-output.js",
  "cli-env.js", "client-bridge.js", "conclusion.js", "constants.js",
  "conversation.js", "custom-acp.js", "custom-tracking.js", "daily-worklog.js",
  "data-directory.js", "data-paths.js", "delegation-payload.js", "delegation-runners.js",
  "delegation-writeback.js", "delegation.js", "desktop-sessions.js", "dream-entries.js",
  "dream-evidence.js", "dream-maintenance.js", "dream-parser.js", "dream-sharing.js",
  "dream-store.js", "dream.js", "external-state.js", "fractal-board-model.js",
  "harness-detect.js", "harness.js", "history-scope.js", "i18n.js",
  "journal-actions.js", "journal-archive.js", "journal-child-executions.js", "journal-core.js",
  "journal-entry.js", "journal-layout.js", "journal-ordering.js", "journal-organizer.js",
  "journal-policy.js", "journal-session-state.js", "journal-text.js", "journal-tree.js",
  "journal.js", "llm.js", "local-state-db.js", "memory-commands.js",
  "memory-graph-data.js", "memory-graph.js", "memory-import-parser.js", "memory-script-payload.js",
  "memory-store.js", "menubar-ipc.js", "menubar-state.js", "menubar.js",
  "model-groups.js", "note-delegation.js", "note-handoff.js", "note-record-actions.js",
  "note-sessions.js", "note-updates.js", "organize-journal.js", "planner.js",
  "plugin-commands.js", "plugin-diagnostics.js", "plugin-persistence.js", "project-attention-model.js",
  "project-folders.js", "project-route.js", "project-rules.js", "project-task-actions.js",
  "project-task-index.js", "project-task-model.js", "project-workbench.js", "readers.js",
  "recent-questions.js", "remote-ssh-config.js", "remote-ssh-manifest.js", "remote-ssh-sync.js",
  "remote-ssh-wire.js", "reply-actions.js", "reply-inbox.js", "scan-worker-client.js",
  "scan-worker-payload.js", "scan-worker.js", "scheduled-delegation.js", "security-audit.js",
  "security.js", "session-groups.js", "session-launcher.js", "session-titles.js",
  "skill-card-context.js", "spiral-compat.js", "staged-queue-controller.js", "staged-queue.js",
  "steward-watch.js", "stream-log-reader.js", "summary-links.js", "sync-children.js",
  "sync.js", "task-id.js", "task-mentions.js", "task-metrics.js",
  "teleagent-dispatch-linux.js", "teleagent-dispatch.js", "terminals.js", "thread-replies.js",
  "trace.js", "ui-lifecycle.js", "usage-adapters.js", "usage-cache.js",
  "usage-store.js", "usage-summary.js", "welcome-demo.js", "workbench-note.js",
  "workbench-wave-model.js", "workflow.js", "workspace-commands.js",
]);

export const SEMANTIC_DIR_HINTS = Object.freeze({
  "core/": "pure domain logic (L0)",
  "infra/": "platform, paths, and atomic IO primitives (L0)",
  "host/": "host runtime, lifecycle, and coordinator adapters",
  "ui/": "views, modals, and UI components",
  "drivers/": "client adapters behind drivers/index.js",
});

function formatSemanticDirHint() {
  return Object.entries(SEMANTIC_DIR_HINTS)
    .map(([dir, role]) => `${dir} (${role})`)
    .join(", ");
}

export const LEGACY_GENERIC_FILES = new Set();

const GENERIC_BUCKET_BASENAME_RE = /^(?:utils?|helpers?|common|shared|misc|temp|tmp|tools?|lib|base)\.[cm]?js$/i;
const TOP_LAYER_ROLE_BASENAME_RE = /^(?:service|manager|controller|handler)\.[cm]?js$/i;

export const LEGACY_HIGH_EXPORT_FILES = new Set([
  "adapters/sqlite-session-helpers.js",
  "agent-binaries.js",
  "agent-registry.js",
  "ai-records.js",
  "context-core/memory-ops.js",
  "core/memory-query-core.js",
  "core/outline.js",
  "delegation-payload.js",
  "dream-store.js",
  "host/scan-coordinator.js",
  "infra/platform.js",
  "journal-actions.js",
  "journal-core.js",
  "journal-text.js",
  "memory-commands.js",
  "memory-store.js",
  "note-delegation.js",
  "note-sessions.js",
  "project-attention-model.js",
  "project-folders.js",
  "project-task-model.js",
  "remote-ssh-config.js",
  "ui-lifecycle.js",
  "ui/project-board/project-board-chrome.js",
]);

const EXPORT_CAP_EXEMPT_BASENAMES = new Set(["index.js", "i18n.js", "constants.js", "types.js"]);

function isExportCapExempt(rel) {
  const base = path.posix.basename(rel);
  return EXPORT_CAP_EXEMPT_BASENAMES.has(base) || /-contract\.js$/i.test(base);
}

function normalizeArchRel(rel) {
  return path.posix.normalize(String(rel || "").replace(/\\/g, "/")).replace(/^(?:\.\/|\/)+/, "");
}

function countTopLevelExportedFunctions(ast) {
  const localFunctions = new Set();
  const body = ast.body || [];
  for (const node of body) {
    if (node.type === "FunctionDeclaration" && node.id?.name) {
      localFunctions.add(node.id.name);
    } else if (node.type === "VariableDeclaration") {
      for (const decl of node.declarations || []) {
        const initType = decl.init?.type;
        if (decl.id?.type === "Identifier" && (initType === "ArrowFunctionExpression" || initType === "FunctionExpression")) {
          localFunctions.add(decl.id.name);
        }
      }
    }
  }

  const exportedNames = new Set();
  let defaultCount = 0;
  for (const node of body) {
    if (node.type === "ExportDefaultDeclaration") {
      const decl = node.declaration;
      const declType = decl?.type;
      if (declType === "FunctionDeclaration" || declType === "ArrowFunctionExpression" || declType === "FunctionExpression") {
        if (declType === "FunctionDeclaration" && decl.id?.name) {
          exportedNames.add(decl.id.name);
        } else {
          defaultCount += 1;
        }
      } else if (declType === "Identifier" && localFunctions.has(decl.name)) {
        exportedNames.add(decl.name);
      }
    } else if (node.type === "ExportNamedDeclaration") {
      if (node.declaration) {
        if (node.declaration.type === "FunctionDeclaration" && node.declaration.id?.name) {
          exportedNames.add(node.declaration.id.name);
        } else if (node.declaration.type === "VariableDeclaration") {
          for (const decl of node.declaration.declarations || []) {
            const initType = decl.init?.type;
            if (decl.id?.type === "Identifier" && (initType === "ArrowFunctionExpression" || initType === "FunctionExpression")) {
              exportedNames.add(decl.id.name);
            }
          }
        }
      } else if (!node.source) {
        for (const spec of node.specifiers || []) {
          if (spec.type === "ExportSpecifier" && spec.local?.type === "Identifier" && localFunctions.has(spec.local.name)) {
            exportedNames.add(spec.local.name);
          }
        }
      }
    }
  }
  return exportedNames.size + defaultCount;
}

export function checkGenericFilenameRatchet(filesByRel, legacySet = LEGACY_GENERIC_FILES) {
  const errors = [];
  const normalized = new Set(Object.keys(filesByRel || {}).map(normalizeArchRel));
  const normalizedLegacy = new Set([...legacySet].map(normalizeArchRel));
  const hint = formatSemanticDirHint();
  for (const rel of [...normalized].sort()) {
    if (normalizedLegacy.has(rel)) continue;
    const base = path.posix.basename(rel);
    const depth = (rel.match(/\//g) || []).length;
    if (GENERIC_BUCKET_BASENAME_RE.test(base)) {
      errors.push(
        `Generic filename forbidden: src/${rel} uses catch-all name "${base}". Split by domain responsibility into ${hint}`,
      );
      continue;
    }
    if (TOP_LAYER_ROLE_BASENAME_RE.test(base) && depth <= 1) {
      errors.push(
        `Generic role filename forbidden at depth ${depth}: src/${rel}. Add a domain prefix (e.g., <domain>-${base}) or move under a domain subdirectory (depth >= 2) in ${hint}`,
      );
    }
  }
  for (const legacy of [...normalizedLegacy].sort()) {
    if (!normalized.has(legacy)) {
      errors.push(
        `Generic filename ratchet: stale entry "src/${legacy}" in LEGACY_GENERIC_FILES no longer exists; remove it to tighten the ratchet`,
      );
    }
  }
  return errors;
}

export function checkExportedFunctionCap(
  filesByRel,
  { maxExports = 20, legacySet = LEGACY_HIGH_EXPORT_FILES } = {},
) {
  const errors = [];
  const seenCounts = new Map();
  const normalizedLegacy = new Set([...legacySet].map(normalizeArchRel));
  const hint = formatSemanticDirHint();
  for (const rawRel of Object.keys(filesByRel || {}).sort()) {
    const rel = normalizeArchRel(rawRel);
    if (isExportCapExempt(rel)) continue;
    let ast;
    try {
      ast = parseModuleAst(filesByRel[rawRel]);
    } catch {
      continue;
    }
    const count = countTopLevelExportedFunctions(ast);
    seenCounts.set(rel, count);
    if (count > maxExports && !normalizedLegacy.has(rel)) {
      errors.push(
        `Exported function cap exceeded: src/${rel} exports ${count} top-level functions (limit ${maxExports}). Split by domain responsibility into ${hint}`,
      );
    }
  }
  for (const legacy of [...normalizedLegacy].sort()) {
    if (!seenCounts.has(legacy)) {
      errors.push(
        `Exported function cap ratchet: stale entry "src/${legacy}" in LEGACY_HIGH_EXPORT_FILES no longer exists or is exempt; remove it to tighten the ratchet`,
      );
    } else if (seenCounts.get(legacy) <= maxExports) {
      errors.push(
        `Exported function cap ratchet: stale entry "src/${legacy}" in LEGACY_HIGH_EXPORT_FILES now exports ${seenCounts.get(legacy)} function(s) (<= ${maxExports}); remove it to tighten the ratchet`,
      );
    }
  }
  return errors;
}

export function checkRootFlatnessRatchet(jsRels, legacySet = LEGACY_ROOT_JS_FILES) {
  const errors = [];
  const rootFiles = new Set();
  const hint = formatSemanticDirHint();
  for (const rel of jsRels) {
    const norm = String(rel || "").replace(/\\/g, "/");
    if (!norm.includes("/") && norm.endsWith(".js") && norm !== "main.js") {
      rootFiles.add(norm);
      if (!legacySet.has(norm)) {
        errors.push(`Root flatness ratchet: new file src/${norm} must be placed in a semantic subdirectory: ${hint}`);
      }
    }
  }
  for (const legacy of legacySet) {
    if (!rootFiles.has(legacy)) {
      errors.push(`Root flatness ratchet: stale entry "${legacy}" in LEGACY_ROOT_JS_FILES no longer exists at src/ root; remove it to tighten the ratchet`);
    }
  }
  return errors;
}

export function checkDirectiveComments(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    let ast;
    try {
      ast = espree.parse(String(code || ""), {
        ecmaVersion: "latest",
        sourceType: "module",
        comment: true,
        loc: true,
      });
    } catch {
      continue;
    }
    for (const c of ast.comments || []) {
      const text = String(c.value || "").trim();
      const line = c.loc?.start?.line ?? 1;
      if (/^eslint-disable(?:-next-line|-line)?(?=$|\s)/i.test(text)) {
        if (!/\s--\s*\S/.test(text)) {
          errors.push(`Undescribed eslint directive in src/${rel}:${line}: append " -- <reason>" explaining why the suppression is necessary`);
        }
        continue;
      }
      if (/^@ts-ignore(?=$|\s|:)/i.test(text)) {
        errors.push(`Forbidden @ts-ignore in src/${rel}:${line}: fix the type or use "@ts-expect-error -- <reason>"`);
        continue;
      }
      if (/^@ts-expect-error(?=$|\s|:)/i.test(text) && !/\s--\s*\S/.test(text)) {
        errors.push(`Undescribed @ts-expect-error in src/${rel}:${line}: append " -- <reason>" explaining why the suppression is necessary`);
      }
    }
  }
  return errors;
}

export const DRIVER_PUBLIC_ENTRYPOINTS = new Set([
  "drivers/index.js",
  "drivers/driver-contract.js",
  "drivers/jsonl-helpers.js",
]);

const UI_PRESENTATION_FILE_RE = /^(?:ui\/(?!settings\/).+\.js|(?:main|menubar(?:-[^/]+)?|workbench-note|ui-lifecycle)\.js)$/;
const UI_GRAMMAR_CONSUMER_RE = /^(?:main|note-sessions|external-state|menubar(?:-[^/]+)?|ui\/(?:sidebar|review|editor|project-board|fractal-board)\/[^/]+)\.js$/;
const RAW_GRAMMAR_MARKER_RE = /ad-cont:|ad-child(?:-group|-detail)?:|ad-journal-project|agent-deck:(?:layout|section):|<!--\s*\/?agent-deck-project\b/;

export const FILE_SIZE_CAPS = {
  defaultLimit: 1250,
  overrides: {
    "main.js": 650,
    "host/host-bridge.js": 320,
    "client-bridge.js": 360,
  },
};

export const UI_SUBLAYER_ALLOW = {
  "ui-shared": new Set(["ui-shared"]),
  keyword: new Set(["keyword", "ui-shared"]),
  modals: new Set(["modals", "ui-shared"]),
  conversation: new Set(["conversation", "ui-shared"]),
  "reply-inbox": new Set(["reply-inbox", "ui-shared"]),
  review: new Set(["review", "ui-shared"]),
  memory: new Set(["memory", "ui-shared"]),
  "record-views": new Set(["record-views", "ui-shared", "keyword"]),
  "fractal-board": new Set(["fractal-board", "ui-shared", "keyword"]),
  "project-board": new Set(["project-board", "ui-shared", "keyword"]),
  settings: new Set(["settings", "ui-shared", "modals"]),
  editor: new Set(["editor", "ui-shared", "modals", "record-views", "fractal-board"]),
  workbench: new Set(["workbench", "ui-shared", "editor"]),
  sidebar: new Set(["sidebar", "ui-shared", "modals", "editor", "project-board"]),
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

export const CSS_SHARED_BASE_FILES = new Set([
  "base/buttons.css",
  "base/forms.css",
  "base/pills.css",
  "base/surfaces.css",
  "base/icons.css",
  "base/controls.css",
  "base/inline-note.css",
  "base/attention-ruler.css",
  "base/modals-shell.css",
]);

export const CSS_HOST_ROOT_CLASSES = new Set(["ad-view", "ad-modal", "ad-settings"]);
export const CSS_DOCUMENT_STATE_CLASSES = new Set(["ad-dragging-item", "ad-dragging-session"]);

export const CSS_VIEW_SURFACES = {
  sidebar: {
    cssFiles: ["views/sidebar.css", "views/sidebar-cards.css"],
    jsOwners: ["ui/sidebar/"],
  },
  "project-board": {
    cssFiles: ["views/project-task-board.css", "views/project-board-cards.css", "views/project-board-focus.css"],
    jsOwners: ["ui/project-board/"],
  },
  editor: {
    cssFiles: ["views/editor.css"],
    jsOwners: ["ui/editor/"],
  },
  keyword: {
    cssFiles: ["views/keyword.css"],
    jsOwners: ["ui/keyword/"],
  },
  "record-views": {
    cssFiles: ["views/record-views.css"],
    jsOwners: ["ui/record-views/"],
  },
  "fractal-board": {
    cssFiles: ["views/fractal-board.css"],
    jsOwners: ["ui/fractal-board/"],
  },
  settings: {
    cssFiles: ["views/settings.css", "views/settings-agents.css", "views/settings-tabs.css"],
    jsOwners: ["ui/settings/"],
  },
  modals: {
    cssFiles: ["views/modals.css"],
    jsOwners: ["ui/modals/", "ui-lifecycle.js"],
  },
  conversation: {
    cssFiles: ["views/conversation.css"],
    jsOwners: ["ui/conversation/"],
  },
  workbench: {
    cssFiles: ["views/workbench.css"],
    jsOwners: ["ui/workbench/"],
  },
  "reply-inbox": {
    cssFiles: ["views/reply-inbox.css"],
    jsOwners: ["ui/reply-inbox/"],
  },
  review: {
    cssFiles: ["views/review.css"],
    jsOwners: ["ui/review/"],
  },
  memory: {
    cssFiles: ["views/memory-board.css", "views/memory-graph.css"],
    jsOwners: ["ui/memory/"],
  },
};

function walkFilesByExt(dir, ext, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFilesByExt(abs, ext, out);
    else if (ent.name.endsWith(ext)) out.push(abs);
  }
  return out.sort();
}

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
    loc: true,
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
    "infra/platform.js",
    "core/outline.js",
    "core/memory-query-core.js",
    "memory-graph.js",
    "memory-store.js",
    "infra/sqlite.js",
  ]);
  for (const [fromRel, deps] of graph.entries()) {
    for (const toRel of deps) {
      if (toRel === "main.js") {
        errors.push(`Layer violation: src/${fromRel} cannot import L5 entry src/main.js`);
      }
      if ((fromRel === "memory-graph.js" && toRel !== "data-paths.js")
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
    }
  }
  return errors;
}

// Titles may contain the brand name. Only flag path literals or direct root joins.
export function checkDataPathBoundary(filesByRel) {
  const errors = [];
  const value = n => n?.type === "TemplateElement" ? n.value.cooked ?? n.value.raw
    : n?.type === "Literal" ? n.regex?.pattern ?? n.value : "";
  for (const [rel, code] of Object.entries(filesByRel)) {
    if (rel === "data-paths.js" || !/agent deck|dataDir|\broot\b|\\[ux]/i.test(code)) continue;
    const roots = new Set(), pathObjects = new Set(), settingsObjects = new Set();
    const isPaths = n => n?.callee?.name === "resolveDataPaths" || /^(?:paths|dataPaths|DEFAULT_PATHS)$/.test(n?.name) || pathObjects.has(n?.name);
    const isSettings = n => /^(?:s|cfg|settings)$/.test(n?.name || n?.property?.name) || settingsObjects.has(n?.name);
    const isRoot = n => /^agent deck$/i.test(value(n))
      || (n?.type === "MemberExpression" && (n.property.name === "dataDir" || n.property.value === "dataDir"
        || (n.property.name === "root" && (isPaths(n.object) || /paths|data/i.test(n.object.name || "")))))
      || (n?.type === "Identifier" && roots.has(n.name));
    let hit;
    walkAst(parseModuleAst(code), node => {
      if (node.type === "VariableDeclarator") {
        const { id, init } = node;
        if (id.type === "Identifier") {
          if (isRoot(init)) roots.add(id.name);
          if (isPaths(init)) pathObjects.add(id.name);
          if (isSettings(init)) settingsObjects.add(id.name);
        } else if (id.type === "ObjectPattern") {
          for (const property of id.properties) {
            const field = property.key?.name || property.key?.value;
            const binding = property.value?.left || property.value;
            if (binding?.type === "Identifier" && ((field === "dataDir" && isSettings(init))
              || (field === "root" && isPaths(init)))) roots.add(binding.name);
          }
        }
      }
      if (hit) return;
      if (/agent deck[\\/]/i.test(value(node))
        || (node.type === "BinaryExpression" && node.operator === "+" && isRoot(node.left) && /^[\\/]/.test(value(node.right)))
        || (node.type === "TemplateLiteral" && node.expressions.some((e, i) =>
          isRoot(e) && /^[\\/]/.test(value(node.quasis[i + 1]))))
        || (node.type === "CallExpression" && ["join", "resolve"].includes(node.callee.name || node.callee.property?.name)
          && node.arguments.slice(0, -1).some(isRoot))) hit = node;
    });
    if (hit) errors.push("Data path boundary: src/" + rel + ":" + code.slice(0, hit.start).split("\n").length
      + " must use resolveDataPaths in src/data-paths.js");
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
        `Grammar boundary violation: src/${norm} matches raw internal marker (${JSON.stringify(hit.slice(0, 48))}); use helpers in src/core/outline.js or src/journal-child-executions.js`,
      );
    }
  }
  return errors;
}

const ALLOW_AUTO_TITLE_INDEX_FILES = new Set([
  "core/session-title-core.js",
  "session-titles.js",
  "journal-session-state.js",
]);
const SESSION_TITLE_CONSUMER_FILES = new Set([
  "ui/sidebar/view-cards.js",
  "ui/sidebar/view.js",
  "menubar-state.js",
  "project-task-model.js",
  "project-attention-model.js",
  "ui/review/review-data.js",
  "note-sessions.js",
  "client-bridge.js",
  "conversation.js",
  "external-state.js",
  "note-delegation.js",
  "recent-questions.js",
  "spiral-compat.js",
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

    if (SESSION_TITLE_CONSUMER_FILES.has(norm) && !deps.has("core/session-title-core.js")) {
      errors.push(
        `Session title boundary violation: src/${norm} must import resolveSessionDisplayTitle from src/core/session-title-core.js`,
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
      if (norm !== "core/session-title-core.js") {
        if (node.type === "FunctionDeclaration" && node.id?.name && DUPLICATE_TITLE_SYMBOLS.has(node.id.name)) {
          dupHits.add(node.id.name);
        } else if (node.type === "VariableDeclarator" && node.id?.name && DUPLICATE_TITLE_SYMBOLS.has(node.id.name)) {
          dupHits.add(node.id.name);
        }
      }
    });
    if (autoTitleIndexHit) {
      errors.push(
        `Session title boundary violation: src/${norm} indexes menuBarAutoTitles[...] directly; route via src/core/session-title-core.js or src/session-titles.js`,
      );
    }
    for (const sym of [...dupHits].sort()) {
      errors.push(
        `Session title boundary violation: src/${norm} duplicates ${sym}; import/re-export from src/core/session-title-core.js`,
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

export function collectFileSizeWarnings(filesByRel, caps = FILE_SIZE_CAPS, warnRatio = 0.95) {
  const warnings = [];
  for (const [rel, code] of Object.entries(filesByRel)) {
    const norm = rel.replace(/\\/g, "/");
    const limit = caps.overrides?.[norm] ?? caps.defaultLimit;
    if (!limit) continue;
    const lines = String(code).split("\n").length;
    const threshold = Math.ceil(limit * warnRatio);
    if (lines <= limit && lines >= threshold) {
      warnings.push(`File size headroom warning: src/${norm} is ${lines}/${limit} lines (${limit - lines} remaining). Consider splitting before hitting the cap.`);
    }
  }
  return warnings;
}

export function checkStyleEntry(source, cssFilesByRel = null) {
  const file = "src/styles/index.css";
  const { code, warnings } = transformSync(source, { loader: "css", legalComments: "none", sourcefile: file });
  // esbuild prints each parsed import on its own line and removes comments.
  const lines = code.trimEnd().split("\n").filter(Boolean);
  if (warnings.length || !lines.every((line) => line.startsWith("@import "))) {
    return [`Style entry guard: ${file} only accepts @import rules and comments. Move feature rules to their stylesheet in src/styles/.`];
  }
  const layerRank = (p) => (/^\.\/base\/motion\.css$/.test(p) ? 2 : /^\.\/views\//.test(p) ? 1 : /^\.\/base\//.test(p) ? 0 : -1);
  let maxRank = -1;
  const errors = [];
  const importedRels = new Set();
  for (const line of lines) {
    const m = /^@import\s+(?:url\()?\s*["']([^"']+)["']/.exec(line);
    const importPath = m?.[1] || "";
    const rank = layerRank(importPath);
    if (rank >= 0) {
      if (rank < maxRank) {
        return [`Style entry order guard: ${file} must import layers in order base/* -> views/* -> base/motion.css (out-of-order: ${importPath}).`];
      }
      maxRank = rank;
    }
    const rel = importPath.replace(/^\.\//, "");
    if (cssFilesByRel && /^(?:base|views)\//.test(rel)) {
      importedRels.add(rel);
      if (!Object.hasOwn(cssFilesByRel, rel)) {
        errors.push(`Style entry ghost import: ${file} imports ./${rel} which does not exist.`);
      }
    }
  }
  if (cssFilesByRel) {
    const rawSeen = new Set();
    for (const m of stripCssCommentsPreserveLines(source).matchAll(/@import\s+(?:url\()?\s*["']([^"']+)["']/g)) {
      const rel = (m[1] || "").replace(/^\.\//, "");
      if (!/^(?:base|views)\//.test(rel)) continue;
      if (rawSeen.has(rel)) {
        errors.push(`Style entry duplicate import: ${file} imports ./${rel} multiple times.`);
      }
      rawSeen.add(rel);
    }
    for (const rel of Object.keys(cssFilesByRel).sort()) {
      if (/^(?:base|views)\//.test(rel) && !importedRels.has(rel)) {
        errors.push(`Style entry orphan stylesheet: src/styles/${rel} is missing from ${file}.`);
      }
    }
  }
  return errors;
}

/**
 * Extract `.ad-*` class names from CSS selector headers (supporting CSS nesting
 * `& .ad-child`, `@scope (...)`, and `@media`/`@container` wrappers while ignoring
 * comments, string literals, and `@keyframes`/`@font-face`/`@property`/`@page` blocks).
 */
export function extractCssSelectorClasses(cssText, { ignoreTopLevelTokenScopes = false } = {}) {
  const noComments = stripCssCommentsPreserveLines(cssText);
  const classes = new Set();
  const stack = [];
  let buf = "";
  let inStr = null;
  const markDecl = (stmt) => {
    const trim = stmt.trim();
    if (!trim) return;
    const top = stack[stack.length - 1];
    if (!top || top.kind !== "rule") return;
    const colon = trim.indexOf(":");
    if (colon > 0 && !trim.slice(0, colon).trim().startsWith("--")) {
      top.hasRealDecl = true;
    }
  };
  for (let i = 0; i < noComments.length; i += 1) {
    const ch = noComments[i];
    if (inStr) {
      if (ch === "\\" && i + 1 < noComments.length) {
        i += 1;
        continue;
      }
      if (ch === inStr) inStr = null;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inStr = ch;
      continue;
    }
    if (ch === "{") {
      const trim = buf.trim();
      const inSkip = stack.some((f) => f.kind === "skip");
      if (inSkip || /^@(?:keyframes|font-face|property|page)\b/i.test(trim)) {
        stack.push({ kind: "skip", header: trim, hasRealDecl: false, hasChildRule: false, isTopLevelRule: false });
      } else if (/^@(?:media|supports|layer|container|scope|starting-style)\b/i.test(trim)) {
        if (/^@scope\b/i.test(trim)) {
          for (const m of trim.matchAll(/\.(ad-[a-z0-9_-]+)/g)) classes.add(m[1]);
        }
        stack.push({ kind: "at", header: trim, hasRealDecl: false, hasChildRule: false, isTopLevelRule: false });
      } else {
        const isTopLevelRule = !stack.some((f) => f.kind === "rule");
        for (let k = stack.length - 1; k >= 0; k -= 1) {
          if (stack[k].kind === "rule") {
            stack[k].hasChildRule = true;
            break;
          }
        }
        stack.push({ kind: "rule", header: trim, hasRealDecl: false, hasChildRule: false, isTopLevelRule });
      }
      buf = "";
    } else if (ch === "}") {
      markDecl(buf);
      const popped = stack.pop();
      if (popped && popped.kind === "rule" && (!ignoreTopLevelTokenScopes || !popped.isTopLevelRule || popped.hasRealDecl || popped.hasChildRule)) {
        for (const m of popped.header.matchAll(/\.(ad-[a-z0-9_-]+)/g)) classes.add(m[1]);
      }
      buf = "";
    } else if (ch === ";") {
      markDecl(buf);
      buf = "";
    } else {
      buf += ch;
    }
  }
  return classes;
}

function getJsStaticStringValue(node) {
  if (!node) return null;
  if (node.type === "Literal" && typeof node.value === "string") return node.value;
  if (node.type === "TemplateLiteral") {
    let out = "";
    for (let i = 0; i < node.quasis.length; i += 1) {
      out += node.quasis[i].value.cooked ?? node.quasis[i].value.raw;
      if (i < node.expressions.length) {
        const exprVal = getJsStaticStringValue(node.expressions[i]);
        if (exprVal == null) return null;
        out += exprVal;
      }
    }
    return out;
  }
  if (node.type === "BinaryExpression" && node.operator === "+") {
    const left = getJsStaticStringValue(node.left);
    if (left == null) return null;
    const right = getJsStaticStringValue(node.right);
    if (right == null) return null;
    return left + right;
  }
  return null;
}

const KNOWN_NON_SHARED_BASE_FILES = new Set(["base/tokens.css", "base/motion.css"]);

export function checkCssViewOwnership(
  cssFilesByRel,
  jsFilesByRel,
  {
    surfaces = CSS_VIEW_SURFACES,
    sharedBaseFiles = CSS_SHARED_BASE_FILES,
    hostRootClasses = CSS_HOST_ROOT_CLASSES,
    documentStateClasses = CSS_DOCUMENT_STATE_CLASSES,
    enforceRegistryExistence = false,
  } = {},
) {
  const errors = [];
  const sharedClasses = new Set([...(hostRootClasses || []), ...(documentStateClasses || [])]);
  for (const rel of [...(sharedBaseFiles || [])].sort()) {
    if (enforceRegistryExistence && !Object.hasOwn(cssFilesByRel || {}, rel)) {
      errors.push(`CSS base ownership error: CSS_SHARED_BASE_FILES lists missing src/styles/${rel}`);
    }
  }
  for (const rel of Object.keys(cssFilesByRel || {}).sort()) {
    const norm = rel.replace(/\\/g, "/");
    if (norm.startsWith("base/") && !sharedBaseFiles.has(norm) && !KNOWN_NON_SHARED_BASE_FILES.has(norm)) {
      errors.push(`CSS base ownership error: src/styles/${norm} is not registered in CSS_SHARED_BASE_FILES`);
    }
    if (!sharedBaseFiles.has(rel)) continue;
    for (const cls of extractCssSelectorClasses(cssFilesByRel[rel], { ignoreTopLevelTokenScopes: true })) {
      sharedClasses.add(cls);
    }
  }

  const cssToSurface = new Map();
  for (const [surfaceName, cfg] of Object.entries(surfaces || {})) {
    for (const cssRel of cfg?.cssFiles || []) {
      if (enforceRegistryExistence && !Object.hasOwn(cssFilesByRel || {}, cssRel)) {
        errors.push(`CSS view ownership error: CSS_VIEW_SURFACES["${surfaceName}"] lists missing src/styles/${cssRel}`);
      }
      if (cssToSurface.has(cssRel)) {
        errors.push(`CSS view ownership error: src/styles/${cssRel} is registered in multiple surfaces (${cssToSurface.get(cssRel)}, ${surfaceName})`);
      } else {
        cssToSurface.set(cssRel, surfaceName);
      }
    }
  }

  const classToSurfaces = new Map();
  for (const rel of Object.keys(cssFilesByRel || {}).sort()) {
    const norm = rel.replace(/\\/g, "/");
    if (!norm.startsWith("views/")) continue;
    const surfaceName = cssToSurface.get(norm);
    if (!surfaceName) {
      errors.push(`CSS view ownership error: src/styles/${norm} is not registered in CSS_VIEW_SURFACES`);
      continue;
    }
    for (const cls of extractCssSelectorClasses(cssFilesByRel[rel])) {
      if (sharedClasses.has(cls)) continue;
      if (!classToSurfaces.has(cls)) classToSurfaces.set(cls, new Set());
      classToSurfaces.get(cls).add(surfaceName);
    }
  }

  for (const [cls, surfaceSet] of [...classToSurfaces.entries()].sort()) {
    if (surfaceSet.size > 1) {
      errors.push(
        `Cross-surface CSS class ownership conflict: .${cls} is defined in multiple surfaces (${[...surfaceSet].sort().join(", ")})`,
      );
    }
  }

  for (const rel of Object.keys(jsFilesByRel || {}).sort()) {
    const norm = rel.replace(/\\/g, "/");
    if (norm.startsWith("locales/")) continue;
    let ast;
    try {
      ast = parseModuleAst(jsFilesByRel[rel]);
    } catch {
      continue;
    }
    const refs = new Set();
    walkAst(ast, (node) => {
      let text = "";
      if (node.type === "Literal" && typeof node.value === "string") text = node.value;
      else if (node.type === "TemplateElement") text = node.value?.cooked ?? node.value?.raw ?? "";
      else if (node.type === "BinaryExpression" || node.type === "TemplateLiteral") text = getJsStaticStringValue(node) || "";
      if (!text) return;
      for (const m of text.matchAll(/(?<![-A-Za-z0-9_])(ad-[a-z0-9_-]+)/g)) refs.add(m[1]);
    });
    for (const cls of [...refs].sort()) {
      const owners = classToSurfaces.get(cls);
      if (!owners) continue;
      const allowed = [...owners].some((surfaceName) => {
        const jsOwners = surfaces[surfaceName]?.jsOwners || [];
        return jsOwners.some((owner) => (owner.endsWith("/") ? norm.startsWith(owner) : norm === owner));
      });
      if (!allowed) {
        errors.push(
          `Cross-surface CSS leak: src/${norm} references view-private class .${cls} owned by ${[...owners].sort().join(", ")}`,
        );
      }
    }
  }

  return errors;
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

const propertyName = (node, computed) => computed || node?.type === "Literal" ? node?.value : node?.name;

export function checkSubprocessWindowsHide(filesByRel) {
  const errors = [];
  const childProcessModule = (name) => name === "node:child_process" || name === "child_process";
  const method = /^(?:exec|execSync|execFile|execFileSync|spawn|spawnSync)$/;
  const posixBinary = /^(?:\/usr\/s?bin\/|\/bin\/|xdg-open$|ps$)/;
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

const BARE_PATH_PROPS = new Set(["join", "resolve", "normalize", "dirname", "basename", "extname", "relative", "isAbsolute", "sep", "delimiter"]);
const STRICT_PLATFORM_PATH_PROPS = new Set(["basename", "isAbsolute", "extname", "sep", "delimiter"]);

function hasPlatformParam(params) {
  let found = false;
  const check = (p) => {
    if (!p || found) return;
    if (p.type === "Identifier" && p.name === "platform") found = true;
    else if (p.type === "AssignmentPattern") check(p.left);
    else if (p.type === "ObjectPattern") {
      for (const prop of p.properties || []) {
        if (prop.type === "Property") {
          if (prop.key?.name === "platform" || prop.key?.value === "platform") found = true;
          check(prop.value);
        }
      }
    }
  };
  for (const p of params || []) check(p);
  return found;
}

export function checkPlatformPathPrimitives(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    if (!code || !code.includes("platform") || !/\bpath(?:\.|\[)/.test(code)) continue;
    const norm = rel.replace(/\\/g, "/");
    const ast = parseModuleAst(code);
    const inspectBody = (fnNode) => {
      let hasExplicit = false;
      const bare = [];
      const walk = (n) => {
        if (!n || typeof n !== "object") return;
        if (
          n !== fnNode
          && (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression")
          && hasPlatformParam(n.params)
        ) {
          return;
        }
        if (n.type === "MemberExpression" && n.object?.type === "Identifier" && n.object.name === "path") {
          const prop = !n.computed
            ? n.property?.name
            : (n.property?.type === "Literal" && typeof n.property.value === "string" ? n.property.value : "");
          if (prop === "win32" || prop === "posix") hasExplicit = true;
          else if (BARE_PATH_PROPS.has(prop)) bare.push({ prop, line: n.loc?.start?.line || 0 });
        }
        for (const [k, v] of Object.entries(n)) {
          if (k === "loc" || k === "range" || k === "start" || k === "end") continue;
          if (Array.isArray(v)) {
            for (const item of v) walk(item);
          } else if (v && typeof v === "object" && typeof v.type === "string") {
            walk(v);
          }
        }
      };
      walk(fnNode.body);
      const strictBare = bare.filter((b) => STRICT_PLATFORM_PATH_PROPS.has(b.prop));
      if ((hasExplicit && bare.length > 0) || strictBare.length > 0) {
        const name = fnNode.id?.name || "anonymous";
        const flagged = hasExplicit ? bare : strictBare;
        const detail = flagged.map((b) => `path.${b.prop}@L${b.line}`).join(", ");
        const reason = hasExplicit
          ? "mixes explicit path.win32/path.posix with bare host"
          : "uses host-dependent";
        errors.push(`Cross-platform path guard: src/${norm} function ${name}() ${reason} ${detail}; use explicit path.win32.* / path.posix.*`);
      }
    };
    walkAst(ast, (node) => {
      if (
        (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression")
        && hasPlatformParam(node.params)
      ) {
        inspectBody(node);
      }
    });
  }
  return errors;
}

const TEST_PATH_NORMALIZERS = new Set([
  "normalizeProjectFolder",
  "normalizeProjectRoot",
  "sidebarProjectKey",
  "canonicalSidebarProjectKey",
  "rememberProjectFolder",
  "sameFolder",
  "pathKey",
  "isPathInsideDir",
  "isTempPath",
]);

const isPosixAbsLit = (val) => typeof val === "string" && /^\/(?!\/)/.test(val);

export function checkTestHygiene(testFilesByRel) {
  const errors = [];
  const isVmMod = (v) => v === "vm" || v === "node:vm";
  for (const [rel, code] of Object.entries(testFilesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    const maybeVm = /\b(?:node:)?vm\b/.test(code);
    const maybePathJoin = /\bpath(?:\.join|\[\s*["']join["']\s*\])\s*\(/.test(code);
    const maybePosixPlatform = /\bplatform\s*:\s*["'](?:darwin|linux)["']/.test(code);
    const maybeSqlite = /\b(?:openLocalStateDb|initLocalStateDb|DatabaseSync)\b/.test(code);
    const maybeFcAssert = /\bfc\.assert\s*\(/.test(code);
    if (!maybeVm && !maybePathJoin && !maybePosixPlatform && !maybeSqlite && !maybeFcAssert) continue;
    const ast = parseModuleAst(code);
    if (maybeFcAssert) {
      const walkFc = (node, parent = null) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walkFc(item, parent);
          return;
        }
        if (typeof node.type !== "string") return;
        if (
          node.type === "CallExpression"
          && node.callee?.type === "MemberExpression"
          && node.callee.object?.type === "Identifier"
          && node.callee.object.name === "fc"
          && propertyName(node.callee.property, node.callee.computed) === "assert"
          && parent?.type === "ExpressionStatement"
        ) {
          errors.push(`Test hygiene violation: test/${norm}:L${node.loc?.start?.line || 0} calls fc.assert(...) without await/return/assignment (fast-check v5 async failures may settle after test exits)`);
        }
        for (const [k, v] of Object.entries(node)) {
          if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
          if (v && typeof v === "object") walkFc(v, node);
        }
      };
      walkFc(ast, null);
    }
    if (maybeVm) {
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
        errors.push(`Test hygiene violation: test/${norm} cannot import vm/node:vm; use test/helpers/load-plugin.mjs or direct imports`);
      }
    }
    if (maybePathJoin || maybePosixPlatform) {
      const scopes = [new Map()];
      const seenLines = new Set();
      const lookup = (name) => {
        for (let i = scopes.length - 1; i >= 0; i -= 1) {
          if (scopes[i].has(name)) return scopes[i].get(name);
        }
        return null;
      };
      const bind = (name, entry) => {
        if (name) scopes[scopes.length - 1].set(name, entry);
      };
      const bindPattern = (pat, entry = { kind: "other" }) => {
        if (!pat || typeof pat !== "object") return;
        if (pat.type === "Identifier") bind(pat.name, entry);
        else if (pat.type === "AssignmentPattern") bindPattern(pat.left, entry);
        else if (pat.type === "RestElement") bindPattern(pat.argument, entry);
        else if (pat.type === "ArrayPattern") {
          for (const el of pat.elements || []) bindPattern(el, entry);
        } else if (pat.type === "ObjectPattern") {
          for (const prop of pat.properties || []) {
            if (prop.type === "Property") bindPattern(prop.value, entry);
            else if (prop.type === "RestElement") bindPattern(prop.argument, entry);
          }
        }
      };
      const memberPropName = (member) => (!member.computed
        ? member.property?.name
        : (member.property?.type === "Literal" && typeof member.property.value === "string"
          ? member.property.value
          : ""));
      const objPropName = (prop) => (prop?.type !== "Property"
        ? ""
        : (!prop.computed
          ? (prop.key?.name || (prop.key?.type === "Literal" ? String(prop.key.value) : ""))
          : (prop.key?.type === "Literal" ? String(prop.key.value) : "")));
      const isBadHostJoin = (expr) => {
        if (
          expr?.type !== "CallExpression"
          || expr.callee?.type !== "MemberExpression"
          || expr.callee.object?.type !== "Identifier"
          || expr.callee.object.name !== "path"
        ) {
          return false;
        }
        if (memberPropName(expr.callee) !== "join") return false;
        const first = expr.arguments?.[0];
        if (first?.type === "Literal" && isPosixAbsLit(first.value)) return true;
        return first?.type === "Identifier" && lookup(first.name)?.kind === "posix";
      };
      const exprUsesHostTmp = (expr) => {
        if (!expr || typeof expr !== "object") return false;
        if (expr.type === "Identifier") return lookup(expr.name)?.kind === "hostTmp";
        if (expr.type === "TemplateLiteral") return (expr.expressions || []).some(exprUsesHostTmp);
        if (expr.type === "BinaryExpression" && expr.operator === "+") {
          return exprUsesHostTmp(expr.left) || exprUsesHostTmp(expr.right);
        }
        if (expr.type === "CallExpression") {
          const { callee, arguments: args } = expr;
          if (callee?.type === "Identifier" && (callee.name === "mkdtempSync" || callee.name === "tmpdir")) {
            return true;
          }
          if (callee?.type === "MemberExpression" && callee.object?.type === "Identifier") {
            const prop = memberPropName(callee);
            if (callee.object.name === "os" && prop === "tmpdir") return true;
            if (callee.object.name === "fs" && prop === "mkdtempSync") return true;
            if (callee.object.name === "path" && (prop === "join" || prop === "resolve")) {
              return (args || []).some(exprUsesHostTmp);
            }
          }
        }
        return false;
      };
      const objectHasHostTmpEnvPath = (objExpr) => {
        if (objExpr?.type !== "ObjectExpression") return false;
        for (const prop of objExpr.properties || []) {
          const name = objPropName(prop);
          if ((name === "PATH" || name === "Path") && exprUsesHostTmp(prop.value)) {
            return true;
          }
        }
        return false;
      };
      const emit = (line) => {
        if (!seenLines.has(line)) {
          seenLines.add(line);
          errors.push(`Test hygiene violation: test/${norm}:L${line} passes POSIX absolute literal into host path.join() inside a path normalizer; use path.posix.join(), os.tmpdir(), or a win32/posix branch`);
        }
      };
      const emitPosixPathTrap = (line, plat) => {
        const key = `posix-path-trap:${line}`;
        if (!seenLines.has(key)) {
          seenLines.add(key);
          errors.push(`Test hygiene violation: test/${norm}:L${line} passes host temp path into env.PATH with hardcoded POSIX platform "${plat}"; on Windows C:\\... splits on ':'. Use process.platform === "win32" ? "win32" : "${plat}", pass pathEntries, or use a virtual POSIX path`);
        }
      };
      const classifyBinding = (init) => {
        if (init?.type === "Literal" && isPosixAbsLit(init.value)) return { kind: "posix" };
        if (isBadHostJoin(init)) return { kind: "badJoin" };
        if (exprUsesHostTmp(init)) return { kind: "hostTmp" };
        if (objectHasHostTmpEnvPath(init)) return { kind: "hostTmpEnv" };
        return { kind: "other" };
      };
      const checkArgExpr = (expr) => {
        if (!expr || typeof expr !== "object") return;
        if (isBadHostJoin(expr)) {
          emit(expr.loc?.start?.line || 0);
        } else if (expr.type === "Identifier" && lookup(expr.name)?.kind === "badJoin") {
          emit(expr.loc?.start?.line || 0);
        }
        for (const [k, v] of Object.entries(expr)) {
          if (k === "loc" || k === "range" || k === "start" || k === "end") continue;
          if (k === "callee" && expr.type === "CallExpression") continue;
          if (k === "key" && expr.type === "Property" && !expr.computed) continue;
          if (k === "property" && expr.type === "MemberExpression" && !expr.computed) continue;
          if (Array.isArray(v)) {
            for (const item of v) checkArgExpr(item);
          } else if (v && typeof v === "object" && typeof v.type === "string") {
            checkArgExpr(v);
          }
        }
      };
      const walkScoped = (node, hostTmpFirstParam = false) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walkScoped(item);
          return;
        }
        if (typeof node.type !== "string") return;

        if (node.type === "FunctionDeclaration") {
          if (node.id?.type === "Identifier") bind(node.id.name, { kind: "other" });
          scopes.push(new Map());
          for (const p of node.params || []) bindPattern(p);
          walkScoped(node.body);
          scopes.pop();
          return;
        }
        if (node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") {
          scopes.push(new Map());
          if (node.id?.type === "Identifier") bind(node.id.name, { kind: "other" });
          for (let i = 0; i < (node.params || []).length; i += 1) {
            bindPattern(node.params[i], i === 0 && hostTmpFirstParam ? { kind: "hostTmp" } : { kind: "other" });
          }
          walkScoped(node.body);
          scopes.pop();
          return;
        }
        if (node.type === "BlockStatement" || node.type === "ForStatement" || node.type === "ForInStatement" || node.type === "ForOfStatement" || node.type === "CatchClause") {
          scopes.push(new Map());
          if (node.type === "CatchClause") bindPattern(node.param);
          for (const [k, v] of Object.entries(node)) {
            if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range" || k === "param") continue;
            if (v && typeof v === "object") walkScoped(v);
          }
          scopes.pop();
          return;
        }
        if (node.type === "VariableDeclarator") {
          if (node.init) walkScoped(node.init);
          if (node.id?.type === "Identifier") {
            bind(node.id.name, classifyBinding(node.init));
          } else {
            bindPattern(node.id);
          }
          return;
        }
        if (node.type === "AssignmentExpression" && node.operator === "=" && node.left?.type === "Identifier") {
          if (node.right) walkScoped(node.right);
          const next = classifyBinding(node.right);
          let targetScope = scopes[scopes.length - 1];
          for (let i = scopes.length - 1; i >= 0; i -= 1) {
            if (scopes[i].has(node.left.name)) {
              targetScope = scopes[i];
              break;
            }
          }
          targetScope.set(node.left.name, next);
          return;
        }
        if (maybePosixPlatform && node.type === "ObjectExpression") {
          let posixPlat = "";
          let hasPathEntries = false;
          let envNode = null;
          for (const prop of node.properties || []) {
            const name = objPropName(prop);
            if (name === "pathEntries") {
              hasPathEntries = true;
            } else if (name === "platform" && prop.value?.type === "Literal" && (prop.value.value === "darwin" || prop.value.value === "linux")) {
              posixPlat = prop.value.value;
            } else if (name === "env") {
              envNode = prop.value;
            }
          }
          if (posixPlat && !hasPathEntries && envNode) {
            const badEnv = objectHasHostTmpEnvPath(envNode)
              || (envNode.type === "Identifier" && lookup(envNode.name)?.kind === "hostTmpEnv");
            if (badEnv) emitPosixPathTrap(node.loc?.start?.line || 0, posixPlat);
          }
        }
        if (node.type === "CallExpression") {
          const calleeName = node.callee?.type === "Identifier"
            ? node.callee.name
            : (node.callee?.type === "MemberExpression" && !node.callee.computed ? node.callee.property?.name : "");
          if (maybePathJoin && TEST_PATH_NORMALIZERS.has(calleeName)) {
            for (const arg of node.arguments || []) checkArgExpr(arg);
          }
          if (calleeName === "withTempDir") {
            walkScoped(node.callee);
            for (let i = 0; i < (node.arguments || []).length; i += 1) {
              const arg = node.arguments[i];
              const isCb = i === 0 && (arg?.type === "ArrowFunctionExpression" || arg?.type === "FunctionExpression");
              walkScoped(arg, isCb);
            }
            return;
          }
        }
        for (const [k, v] of Object.entries(node)) {
          if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
          if (v && typeof v === "object") walkScoped(v);
        }
      };
      walkScoped(ast);
    }
    if (maybeSqlite) {
      const isSqliteOpenExpr = (expr) => {
        if (!expr || typeof expr !== "object") return false;
        if (expr.type === "ConditionalExpression") return isSqliteOpenExpr(expr.consequent) || isSqliteOpenExpr(expr.alternate);
        if (expr.type === "LogicalExpression") return isSqliteOpenExpr(expr.left) || isSqliteOpenExpr(expr.right);
        if (expr.type === "CallExpression" && expr.callee?.type === "Identifier") {
          return expr.callee.name === "openLocalStateDb" || expr.callee.name === "initLocalStateDb";
        }
        if (expr.type === "NewExpression" && expr.callee?.type === "Identifier") {
          return expr.callee.name === "DatabaseSync";
        }
        return false;
      };
      const sqlScopes = [];
      const markUsed = (name) => {
        for (let i = sqlScopes.length - 1; i >= 0; i -= 1) {
          if (sqlScopes[i].opened.has(name)) {
            sqlScopes[i].closedOrEscaped.add(name);
            return;
          }
        }
      };
      const enterSqlScope = () => sqlScopes.push({ opened: new Map(), closedOrEscaped: new Set() });
      const exitSqlScope = () => {
        const sc = sqlScopes.pop();
        if (!sc) return;
        for (const [name, line] of sc.opened) {
          if (!sc.closedOrEscaped.has(name)) {
            errors.push(`Test hygiene violation: test/${norm}:L${line} opens SQLite handle "${name}" without closing it (causes EBUSY on Windows temp cleanup); call ${name}?.close?.() in finally`);
          }
        }
      };
      const walkSql = (node) => {
        if (!node || typeof node !== "object") return;
        if (Array.isArray(node)) {
          for (const item of node) walkSql(item);
          return;
        }
        if (typeof node.type !== "string") return;
        const isScope = node.type === "Program" || node.type === "FunctionDeclaration"
          || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression"
          || node.type === "BlockStatement";
        if (isScope) enterSqlScope();
        if (node.type === "ExpressionStatement" && isSqliteOpenExpr(node.expression)) {
          errors.push(`Test hygiene violation: test/${norm}:L${node.loc?.start?.line || 0} discards SQLite handle without closing it (causes EBUSY on Windows temp cleanup)`);
        }
        if (node.type === "VariableDeclarator" && node.id?.type === "Identifier" && isSqliteOpenExpr(node.init)) {
          sqlScopes[sqlScopes.length - 1]?.opened.set(node.id.name, node.loc?.start?.line || 0);
        }
        if (node.type === "CallExpression") {
          const callee = node.callee?.type === "ChainExpression" ? node.callee.expression : node.callee;
          if (
            callee?.type === "MemberExpression"
            && callee.object?.type === "Identifier"
            && !callee.computed
            && callee.property?.name === "close"
          ) {
            markUsed(callee.object.name);
          }
          const isNonEscapingCall = (callee?.type === "MemberExpression" && callee.object?.type === "Identifier" && (callee.object.name === "assert" || callee.object.name === "console"))
            || (callee?.type === "Identifier" && callee.name === "expect");
          if (!isNonEscapingCall) {
            for (const arg of node.arguments || []) {
              if (arg?.type === "Identifier") markUsed(arg.name);
            }
          }
        }
        if (node.type === "ReturnStatement" && node.argument?.type === "Identifier") {
          markUsed(node.argument.name);
        }
        if (node.type === "AssignmentExpression" && node.left?.type === "MemberExpression" && node.right?.type === "Identifier") {
          markUsed(node.right.name);
        }
        if (node.type === "Property" && node.value?.type === "Identifier") {
          markUsed(node.value.name);
        }
        for (const [k, v] of Object.entries(node)) {
          if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
          if (v && typeof v === "object") walkSql(v);
        }
        if (isScope) exitSqlScope();
      };
      walkSql(ast);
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

  // 1. Bidirectional src/ module sync in architecture-and-boundaries.md + ghost-path guard across all docs/specs/*.md
  for (const rel of actualSrcRels) {
    if (!archText.includes(`\`src/${rel}\``)) {
      errors.push(`Spec sync drift: src/${rel} missing from docs/specs/architecture-and-boundaries.md`);
    }
  }
  const specsDir = path.join(root, "docs", "specs");
  const docRels = [
    "AGENTS.md",
    "docs/README.md",
    "docs/task-workflow.zh-CN.md",
    ...fs.readdirSync(specsDir).filter((f) => f.endsWith(".md")).sort().map((f) => `docs/specs/${f}`),
  ];
  for (const docRel of docRels) {
    const docAbs = path.join(root, ...docRel.split("/"));
    if (!fs.existsSync(docAbs)) continue;
    const docText = docRel === "docs/specs/architecture-and-boundaries.md"
      ? archText
      : docRel === "docs/specs/data-and-markdown-contracts.md"
        ? contractsText
        : fs.readFileSync(docAbs, "utf8");
    const docDir = path.dirname(docAbs);
    const referenced = [...new Set(
      [...docText.matchAll(/`((?:src|scripts|test|formal)\/[a-zA-Z0-9._/-]+\.(?:js|mjs|cjs|css|swift|c|h|md|tla))`/g)]
        .map((m) => m[1])
        .filter((p) => !p.includes("*") && !p.includes("<") && !p.includes("{")),
    )].sort();
    for (const rel of referenced) {
      if (!fs.existsSync(path.join(root, ...rel.split("/")))) {
        errors.push(`Spec ghost entry: ${docRel} references ${rel} which does not exist`);
      }
    }
    let inFence = false;
    const lines = docText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      const stripped = line.replace(/`[^`]*`/g, "");
      for (const m of stripped.matchAll(/\[[^\]]*\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)) {
        const target = m[1];
        if (/^(?:https?:|mailto:|obsidian:|file:|sidecar:|#)/.test(target)) continue;
        if (!fs.existsSync(path.resolve(docDir, target))) {
          errors.push(`Doc broken link: ${docRel}:${i + 1} -> (${target})`);
        }
      }
    }
  }

  const specs = new Map([
    ["architecture-and-boundaries.md", archText],
    ["data-and-markdown-contracts.md", contractsText],
  ]);
  for (const docRel of fs.readdirSync(specsDir).filter((f) => f.endsWith(".md")).sort()) {
    const docAbs = path.join(specsDir, docRel);
    const docText = docRel === "architecture-and-boundaries.md"
      ? archText
      : docRel === "data-and-markdown-contracts.md"
        ? contractsText
        : fs.readFileSync(docAbs, "utf8");
    let inFence = false;
    const lines = docText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      if (/^\s*(?:```|~~~)/.test(line)) {
        inFence = !inFence;
        continue;
      }
      if (inFence) continue;
      for (const m of line.matchAll(/`ASSET_VERSION\s*=\s*\d+`/g)) {
        errors.push(`Spec version drift: docs/specs/${docRel}:${i + 1} uses shorthand ${m[0]}; write the full constant name (e.g. MEMORY_QUERY_ASSET_VERSION / MEMORY_MCP_ASSET_VERSION)`);
      }
    }
  }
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
  "docs/specs/lint-formal-proofs.md": 12 * 1024,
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
  "ui/settings/about.js",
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

/**
 * Validate declarative docs/feature-map.json integrity and referenced paths.
 */
export function checkFeatureMap(root = DEFAULT_ROOT) {
  const mapPath = path.join(root, "docs", "feature-map.json");
  if (!fs.existsSync(mapPath)) return [];
  let data;
  try {
    data = JSON.parse(fs.readFileSync(mapPath, "utf8"));
  } catch (err) {
    return [`Feature map invalid JSON: docs/feature-map.json (${err.message})`];
  }
  const features = Array.isArray(data?.features) ? data.features : null;
  if (!features || !features.length) {
    return ["Feature map error: docs/feature-map.json must contain a non-empty features array"];
  }
  const errors = [];
  const seenIds = new Set();
  for (const f of features) {
    const id = String(f?.id || "").trim();
    if (!id) {
      errors.push("Feature map error: feature entry missing id");
      continue;
    }
    if (seenIds.has(id)) {
      errors.push(`Feature map error: duplicate feature id "${id}"`);
    }
    seenIds.add(id);
    for (const field of ["owners", "testSuites"]) {
      const list = Array.isArray(f[field]) ? f[field] : [];
      for (const p of list) {
        if (typeof p !== "string" || !p.trim()) continue;
        if (!fs.existsSync(path.join(root, ...p.split("/")))) {
          errors.push(`Feature map broken path: [${id}].${field} -> ${p}`);
        }
      }
    }
    if (typeof f.formalModel === "string" && f.formalModel.trim()) {
      if (!fs.existsSync(path.join(root, ...f.formalModel.split("/")))) {
        errors.push(`Feature map broken path: [${id}].formalModel -> ${f.formalModel}`);
      }
    }
  }
  return errors;
}

export function hasRegexLookbehind(pattern) {
  const s = String(pattern || "");
  let inClass = false;
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (inClass) {
      if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "(" && s[i + 1] === "?" && s[i + 2] === "<" && (s[i + 3] === "=" || s[i + 3] === "!")) {
      return true;
    }
  }
  return false;
}

export function checkNoRegexLookbehind(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    if (!code || (!code.includes("?<") && !code.includes("RegExp"))) continue;
    const norm = rel.replace(/\\/g, "/");
    let ast;
    try {
      ast = espree.parse(String(code), { ecmaVersion: "latest", sourceType: "module", loc: true });
    } catch {
      continue;
    }
    walkAst(ast, (node) => {
      const line = node.loc?.start?.line || 0;
      if (node.type === "Literal" && node.regex && hasRegexLookbehind(node.regex.pattern)) {
        errors.push(`Regex compatibility violation: src/${norm}:${line} uses lookbehind unsupported on iOS < 16.4`);
        return;
      }
      if (node.type === "NewExpression" || node.type === "CallExpression") {
        const isRegExp = (node.callee?.type === "Identifier" && node.callee.name === "RegExp")
          || (node.callee?.type === "MemberExpression" && !node.callee.computed && node.callee.property?.name === "RegExp");
        if (!isRegExp) return;
        const arg0 = node.arguments?.[0];
        const staticVal = getJsStaticStringValue(arg0);
        if (staticVal != null) {
          if (hasRegexLookbehind(staticVal)) {
            errors.push(`Regex compatibility violation: src/${norm}:${line} constructs RegExp with lookbehind unsupported on iOS < 16.4`);
          }
          return;
        }
        if (arg0?.type === "TemplateLiteral") {
          for (const q of arg0.quasis || []) {
            const chunk = q.value?.cooked ?? q.value?.raw ?? "";
            if (hasRegexLookbehind(chunk)) {
              errors.push(`Regex compatibility violation: src/${norm}:${line} constructs RegExp template with lookbehind unsupported on iOS < 16.4`);
              break;
            }
          }
        }
      }
    });
  }
  return errors;
}

/**
 * Verify every dependency and optionalDependency declared in `package-lock.json`
 * resolves to an existing ancestor `node_modules/<dep>` entry inside `packages`.
 * Catches cross-npm-version omissions (e.g. npm 11 dropping `@emnapi/*` needed by npm 10).
 * @param {string | Record<string, any>} [rootOrLock]
 * @returns {string[]}
 */
export function checkMemoryIdSingleSource(filesByRel = {}) {
  const errors = [];
  const memoryIdLitRe = /^\^m-\[/;
  for (const [rel, code] of Object.entries(filesByRel)) {
    const norm = rel.replace(/\\/g, "/");
    if (!norm.endsWith(".js") || norm === "memory-graph.js") continue;
    const ast = parseModuleAst(String(code || ""));
    walkAst(ast, (node) => {
      if (node.type === "Literal" && node.regex && memoryIdLitRe.test(node.regex.pattern || "")) {
        const line = node.loc?.start?.line || 0;
        errors.push(`Memory ID single-source violation: src/${norm}@L${line} hardcodes /${node.regex.pattern}/${node.regex.flags}; import MEMORY_ID_RE from src/memory-graph.js or src/context-core/memory-ops.js`);
      } else if (
        node.type === "NewExpression"
        && node.callee?.type === "Identifier"
        && node.callee.name === "RegExp"
        && node.arguments?.[0]?.type === "Literal"
        && typeof node.arguments[0].value === "string"
        && memoryIdLitRe.test(node.arguments[0].value)
      ) {
        const line = node.loc?.start?.line || 0;
        errors.push(`Memory ID single-source violation: src/${norm}@L${line} hardcodes new RegExp("${node.arguments[0].value}"); import MEMORY_ID_RE from src/memory-graph.js or src/context-core/memory-ops.js`);
      }
    });
  }
  return errors;
}

export function checkLockfileIntegrity(rootOrLock = DEFAULT_ROOT) {
  let lock = null;
  if (typeof rootOrLock === "string") {
    const lockPath = path.join(rootOrLock, "package-lock.json");
    if (!fs.existsSync(lockPath)) return [];
    try {
      lock = JSON.parse(fs.readFileSync(lockPath, "utf8"));
    } catch (err) {
      return [`Lockfile integrity error: failed to parse package-lock.json (${err?.message || err})`];
    }
  } else if (rootOrLock && typeof rootOrLock === "object") {
    lock = rootOrLock;
  }
  const pkgs = lock?.packages;
  if (!pkgs || typeof pkgs !== "object") return [];
  const hasPkg = (fromKey, dep) => {
    let dir = fromKey;
    for (;;) {
      const cand = dir ? `${dir}/node_modules/${dep}` : `node_modules/${dep}`;
      if (Object.prototype.hasOwnProperty.call(pkgs, cand)) return true;
      if (!dir) return false;
      const idx = dir.lastIndexOf("/node_modules/");
      dir = idx >= 0 ? dir.slice(0, idx) : "";
    }
  };
  const errors = [];
  for (const [pkgKey, meta] of Object.entries(pkgs)) {
    if (!meta || typeof meta !== "object") continue;
    for (const field of ["dependencies", "optionalDependencies"]) {
      const deps = meta[field];
      if (!deps || typeof deps !== "object") continue;
      for (const dep of Object.keys(deps)) {
        if (!hasPkg(pkgKey, dep)) {
          errors.push(`Lockfile integrity violation: ${pkgKey || "<root>"} ${field}.${dep} is missing from package-lock.json packages`);
        }
      }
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
  errors.push(...checkUiSublayerBoundaries(graph));
  errors.push(...checkDataPathBoundary(filesByRel));
  errors.push(...checkGrammarMarkerBoundary(filesByRel));
  errors.push(...checkSessionTitleBoundary(filesByRel));
  errors.push(...checkFileSizes(filesByRel));
  const warnings = collectFileSizeWarnings(filesByRel);
  const stylesDir = path.join(srcDir, "styles");
  const cssFilesByRel = {};
  for (const abs of walkFilesByExt(stylesDir, ".css")) {
    const rel = path.relative(stylesDir, abs).replace(/\\/g, "/");
    if (rel !== "index.css") cssFilesByRel[rel] = fs.readFileSync(abs, "utf8");
  }
  errors.push(...checkStyleEntry(fs.readFileSync(path.join(stylesDir, "index.css"), "utf8"), cssFilesByRel));
  errors.push(...checkCssViewOwnership(cssFilesByRel, filesByRel, { enforceRegistryExistence: true }));
  errors.push(...checkSubprocessWindowsHide(filesByRel));
  errors.push(...checkAgentSubprocessBoundary(filesByRel));
  errors.push(...checkPlatformPathPrimitives(filesByRel));
  errors.push(...checkSafeTokenCoercion(filesByRel));
  errors.push(...checkNoUtcDateParseYmd(filesByRel));
  errors.push(...checkLocalConfigKeysSync(filesByRel));
  errors.push(...checkNoRegexLookbehind(filesByRel));
  errors.push(...checkDirectiveComments(filesByRel));
  errors.push(...checkRootFlatnessRatchet(Object.keys(filesByRel)));
  errors.push(...checkGenericFilenameRatchet(filesByRel));
  errors.push(...checkExportedFunctionCap(filesByRel));
  errors.push(...checkOpenSourceHygiene(filesByRel));
  errors.push(...checkAssetHygiene(root));
  errors.push(...checkDocBloat(root));
  errors.push(...checkWikiHygiene(root));
  errors.push(...checkFeatureMap(root));
  errors.push(...checkLockfileIntegrity(root));
  errors.push(...checkMemoryIdSingleSource(filesByRel));
  errors.push(...checkNoModuleLevelI18n(filesByRel));
  errors.push(...runDesignLint(root).errors);

  const [
    constMod, hostBridgeMod, clientBridgeMod, cacheMod, storeMod,
    harnessDetectMod, vaultIndexMod, ftsMod, localStateDbMod, remoteSshConfigMod,
    historyScopeMod, cursorSessionsMod, traeSessionsMod,
  ] = await Promise.all([
    import(pathToFileURL(path.join(srcDir, "constants.js")).href),
    import(pathToFileURL(path.join(srcDir, "host/host-bridge.js")).href),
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
    warnings,
  };
}

const TOKEN_FIELD_RE = /(?:^|_)out(?:$|_)|outTok|outTokens|inTok|token|fresh|cached|input|output|cache|thoughts|prompt|completion/i;

function exprMentionsTokenField(node) {
  let hit = false;
  walkAst(node, (n) => {
    if (hit) return;
    if (n.type === "Identifier" && TOKEN_FIELD_RE.test(n.name)) hit = true;
    else if (n.type === "MemberExpression") {
      const name = propertyName(n.property, n.computed);
      if (name && TOKEN_FIELD_RE.test(name)) hit = true;
    }
  });
  return hit;
}

export function checkSafeTokenCoercion(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (!norm.startsWith("adapters/") || norm === "adapters/transcript-usage-core.js") continue;
    if (!/\bNumber\s*\(/.test(code) || !/\|\|\s*0\b/.test(code)) continue;
    const ast = parseModuleAst(code);
    walkAst(ast, (node) => {
      if (
        node.type === "LogicalExpression"
        && node.operator === "||"
        && node.right?.type === "Literal"
        && node.right.value === 0
        && node.left?.type === "CallExpression"
        && node.left.callee?.type === "Identifier"
        && node.left.callee.name === "Number"
        && (node.left.arguments || []).some(exprMentionsTokenField)
      ) {
        errors.push(`Token coercion guard: src/${norm}:L${node.loc?.start?.line || 0} uses Number(...) || 0 on a token field; use safeNonNegFinite() from src/adapters/transcript-usage-core.js`);
      }
    });
  }
  return errors;
}

function astHasYmdRegex(node) {
  let hit = false;
  walkAst(node, (n) => {
    if (hit) return;
    if (n.type === "Literal" && n.regex && /^\^\\d\{4\}-\\d\{2\}-\\d\{2\}\$$/.test(n.regex.pattern)) {
      hit = true;
    }
  });
  return hit;
}

export function checkNoUtcDateParseYmd(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (!/\bDate\.parse\s*\(/.test(code)) continue;
    const isMemoryDateModule = norm === "core/memory-query-core.js" || /^dream-[^/]+\.js$/.test(norm);
    const ast = parseModuleAst(code);
    const flaggedLines = new Set();
    const walk = (node, inYmdGuard = false, parent = null) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walk(item, inYmdGuard, parent);
        return;
      }
      if (typeof node.type !== "string") return;
      const isDateParse = node.type === "CallExpression"
        && node.callee?.type === "MemberExpression"
        && node.callee.object?.type === "Identifier"
        && node.callee.object.name === "Date"
        && propertyName(node.callee.property, node.callee.computed) === "parse";
      const isFiniteWrap = parent?.type === "CallExpression"
        && parent.callee?.type === "MemberExpression"
        && parent.callee.object?.type === "Identifier"
        && parent.callee.object.name === "Number"
        && propertyName(parent.callee.property, parent.callee.computed) === "isFinite";
      if (isDateParse && !isFiniteWrap && (isMemoryDateModule || inYmdGuard)) {
        const line = node.loc?.start?.line || 0;
        if (!flaggedLines.has(line)) {
          flaggedLines.add(line);
          errors.push(`UTC Date.parse guard: src/${norm}:L${line} uses Date.parse() on a YYYY-MM-DD calendar date; use parseLocalDateMs() from src/core/memory-query-core.js`);
        }
      }
      if (node.type === "LogicalExpression" && (node.operator === "&&" || node.operator === "||")) {
        walk(node.left, inYmdGuard, node);
        walk(node.right, node.operator === "&&" ? (inYmdGuard || astHasYmdRegex(node.left)) : inYmdGuard, node);
        return;
      }
      if (node.type === "IfStatement") {
        walk(node.test, inYmdGuard, node);
        walk(node.consequent, inYmdGuard || astHasYmdRegex(node.test), node);
        if (node.alternate) walk(node.alternate, inYmdGuard, node);
        return;
      }
      for (const [k, v] of Object.entries(node)) {
        if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
        if (v && typeof v === "object") walk(v, inYmdGuard, node);
      }
    };
    walk(ast, false, null);
  }
  return errors;
}

const AGENT_SUBPROCESS_FILE_RE = /^(?:adapters\/|drivers\/|delegation[^/]*\.js$|acp-runner\.js$|llm\.js$)/;

export function checkAgentSubprocessBoundary(filesByRel) {
  const errors = [];
  const childProcessModule = (v) => v === "child_process" || v === "node:child_process";
  const spawnMethods = /^(?:spawn|execFile)$/;
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (!AGENT_SUBPROCESS_FILE_RE.test(norm)) continue;
    if (!/child_process|\.kill\s*\(/.test(code)) continue;
    const ast = parseModuleAst(code);
    const rawCalls = new Map();
    const namespaces = new Set();
    walkAst(ast, (node) => {
      if (node.type === "ImportDeclaration" && childProcessModule(node.source?.value)) {
        for (const sp of node.specifiers || []) {
          if (sp.type === "ImportSpecifier") {
            const name = sp.imported?.name || "";
            if (spawnMethods.test(name)) rawCalls.set(sp.local.name, name);
          } else {
            namespaces.add(sp.local.name);
          }
        }
      }
      if (
        node.type === "VariableDeclarator"
        && node.init?.type === "CallExpression"
        && node.init.callee?.name === "require"
        && childProcessModule(node.init.arguments?.[0]?.value)
      ) {
        if (node.id.type === "Identifier") namespaces.add(node.id.name);
        if (node.id.type === "ObjectPattern") {
          for (const prop of node.id.properties || []) {
            const name = propertyName(prop.key, prop.computed);
            if (spawnMethods.test(name) && prop.value?.type === "Identifier") rawCalls.set(prop.value.name, name);
          }
        }
      }
    });
    walkAst(ast, (node) => {
      if (node.type !== "CallExpression") return;
      const callee = node.callee;
      const rawFn = callee?.type === "Identifier"
        ? rawCalls.get(callee.name)
        : callee?.type === "MemberExpression" && namespaces.has(callee.object?.name)
          ? propertyName(callee.property, callee.computed)
          : "";
      if (rawFn && spawnMethods.test(rawFn)) {
        errors.push(`Agent subprocess guard: src/${norm}:L${node.loc?.start?.line || 0} calls raw ${rawFn}(); use spawnCli() / execCli() from src/security.js`);
      }
      if (
        callee?.type === "MemberExpression"
        && propertyName(callee.property, callee.computed) === "kill"
        && !(callee.object?.type === "Identifier" && callee.object.name === "process")
      ) {
        errors.push(`Agent subprocess guard: src/${norm}:L${node.loc?.start?.line || 0} calls bare .kill(); use killChildProcess() from src/security.js`);
      }
    });
  }
  return errors;
}

function extractFrozenStringArray(ast, constName) {
  const keys = new Set();
  walkAst(ast, (node) => {
    if (
      node.type !== "VariableDeclarator"
      || node.id?.type !== "Identifier"
      || node.id.name !== constName
    ) return;
    const arr = node.init?.type === "CallExpression"
      && node.init.callee?.type === "MemberExpression"
      && node.init.callee.object?.name === "Object"
      && propertyName(node.init.callee.property, node.init.callee.computed) === "freeze"
      ? node.init.arguments?.[0]
      : node.init;
    if (arr?.type !== "ArrayExpression") return;
    for (const el of arr.elements || []) {
      if (el?.type === "Literal" && typeof el.value === "string") keys.add(el.value);
    }
  });
  return keys;
}

export function checkLocalConfigKeysSync(filesByRel) {
  const errors = [];
  const dbSource = filesByRel?.["local-state-db.js"];
  if (!dbSource) return errors;
  const dbAst = parseModuleAst(dbSource);
  const registered = new Set([
    ...extractFrozenStringArray(dbAst, "LOCAL_CONFIG_KEYS"),
    ...extractFrozenStringArray(dbAst, "LOCAL_CONFIG_DERIVED_KEYS"),
  ]);
  if (!registered.size) {
    errors.push("Local config sync guard: could not read LOCAL_CONFIG_KEYS from src/local-state-db.js");
    return errors;
  }
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (!code.includes("setLocalConfig") && !code.includes("local_config")) continue;
    const ast = parseModuleAst(code);
    walkAst(ast, (node) => {
      if (node.type === "CallExpression") {
        const calleeName = node.callee?.type === "Identifier"
          ? node.callee.name
          : (node.callee?.type === "MemberExpression" ? propertyName(node.callee.property, node.callee.computed) : "");
        if (calleeName === "setLocalConfig" && node.arguments?.[1]?.type === "ObjectExpression") {
          for (const prop of node.arguments[1].properties || []) {
            if (prop.type !== "Property" || (prop.computed && prop.key?.type !== "Literal")) continue;
            const key = prop.key?.type === "Identifier" ? prop.key.name : String(prop.key?.value ?? "");
            if (key && !registered.has(key)) {
              errors.push(`Local config sync drift: src/${norm}:L${prop.loc?.start?.line || 0} writes unregistered key "${key}" via setLocalConfig(); register it in LOCAL_CONFIG_KEYS or LOCAL_CONFIG_DERIVED_KEYS in src/local-state-db.js`);
            }
          }
        }
      }
      const sqlRaw = node.type === "Literal" && typeof node.value === "string"
        ? node.value
        : node.type === "TemplateElement"
          ? node.value?.raw || ""
          : "";
      if (sqlRaw && /FROM\s+local_config\b/i.test(sqlRaw)) {
        for (const m of sqlRaw.matchAll(/key\s+IN\s*\(([^)]+)\)/gi)) {
          for (const km of m[1].matchAll(/['"]([^'"]+)['"]/g)) {
            if (!registered.has(km[1])) {
              errors.push(`Local config sync drift: src/${norm}:L${node.loc?.start?.line || 0} queries unregistered key "${km[1]}" from local_config; register it in LOCAL_CONFIG_KEYS or LOCAL_CONFIG_DERIVED_KEYS in src/local-state-db.js`);
            }
          }
        }
      }
    });
  }
  return errors;
}

export function checkNoModuleLevelI18n(filesByRel) {
  const errors = [];
  for (const [rel, code] of Object.entries(filesByRel || {})) {
    const norm = rel.replace(/\\/g, "/");
    if (norm === "i18n.js" || norm.startsWith("locales/") || norm.startsWith("context-core/")) continue;
    if (!/\b(?:t|tr)\s*\(/.test(code)) continue;
    const ast = parseModuleAst(code);
    const hasI18nImport = ast.body.some((stmt) =>
      stmt.type === "ImportDeclaration"
      && typeof stmt.source?.value === "string"
      && /(?:^|\/)i18n\.js$/.test(stmt.source.value)
      && (stmt.specifiers || []).some((sp) => sp.type === "ImportSpecifier" && sp.imported?.name === "t")
    );
    if (!hasI18nImport) continue;
    const localNames = new Set();
    for (const stmt of ast.body) {
      if (stmt.type !== "ImportDeclaration" || !/(?:^|\/)i18n\.js$/.test(String(stmt.source?.value || ""))) continue;
      for (const sp of stmt.specifiers || []) {
        if (sp.type === "ImportSpecifier" && sp.imported?.name === "t" && sp.local?.name) localNames.add(sp.local.name);
      }
    }
    const walkTop = (node) => {
      if (!node || typeof node !== "object") return;
      if (Array.isArray(node)) {
        for (const item of node) walkTop(item);
        return;
      }
      if (typeof node.type !== "string") return;
      if (node.type === "FunctionDeclaration" || node.type === "FunctionExpression" || node.type === "ArrowFunctionExpression") return;
      if (node.type === "CallExpression" && node.callee?.type === "Identifier" && localNames.has(node.callee.name)) {
        errors.push(`Module-level i18n call in src/${norm}:L${node.loc?.start?.line || 0}: ${node.callee.name}() runs before setLanguage(); store raw key and translate lazily inside a function`);
      }
      for (const [k, v] of Object.entries(node)) {
        if (k === "type" || k === "start" || k === "end" || k === "loc" || k === "range") continue;
        if (v && typeof v === "object") walkTop(v);
      }
    };
    walkTop(ast);
  }
  return errors;
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  runArchLint()
    .then((res) => {
      for (const w of res.warnings || []) {
        console.warn(`WARN: ${w}`);
      }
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
