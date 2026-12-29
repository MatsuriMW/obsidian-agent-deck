import path from "node:path";

import { normalizeArchRel, parseModuleAst } from "./ast-primitives.mjs";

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

export const FILE_SIZE_CAPS = {
  defaultLimit: 1250,
  overrides: {
    "main.js": 650,
    "host/host-bridge.js": 320,
    "client-bridge.js": 360,
  },
};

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
