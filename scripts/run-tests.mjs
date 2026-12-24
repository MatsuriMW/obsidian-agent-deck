import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const nodeTestBatches = [
  // Batch 1: pure core, lint, formal/PBT, security, and path/platform proofs
  [
    "architecture-refactor.test.mjs",
    "context-core.test.mjs",
    "fast-check-properties.test.mjs",
    "i18n.test.mjs",
    "kernel-context.test.mjs",
    "lint-properties-and-proofs.test.mjs",
    "lint-rules.test.mjs",
    "menu-safe-triangle.test.mjs",
    "menubar-ipc.test.mjs",
    "mobile-compat.test.mjs",
    "note-invariants-fuzz.test.mjs",
    "note-updates.test.mjs",
    "path-layer-properties.test.mjs",
    "platform-and-bridge.test.mjs",
    "security-audit.test.mjs",
    "verify-loop.test.mjs",
    "windows-compat.test.mjs",
  ],
  // Batch 2: pure domain, memory, MCP, storage, and journal suites
  [
    "ai-records.test.mjs",
    "btw-side-questions.test.mjs",
    "custom-tracking-agents.test.mjs",
    "daily-worklog.test.mjs",
    "dashboard-view.test.mjs",
    "data-directory.test.mjs",
    "delegation-enrich.test.mjs",
    "dsh-sessions.test.mjs",
    "llm.test.mjs",
    "local-state-db.test.mjs",
    "mcp-clients.test.mjs",
    "memory-mcp.test.mjs",
    "memory-query.test.mjs",
    "memory-store.test.mjs",
    "organize-journal.test.mjs",
    "usage-cache.test.mjs",
  ],
  // Batch 3: pure UI/board/E2E/tracking/perf suites
  [
    "e2e-refactor-flows.test.mjs",
    "next-round-fixes.test.mjs",
    "perf-resource-convergence.test.mjs",
    "project-attention-model.test.mjs",
    "project-feedback-e2e.test.mjs",
    "project-folders.test.mjs",
    "project-task-board.test.mjs",
    "project-task-index.test.mjs",
    "project-task-model.test.mjs",
    "remote-ssh-tracking.test.mjs",
    "reply-inbox.test.mjs",
    "showcase-flows.test.mjs",
    "teleagent.test.mjs",
    "terminals.test.mjs",
    "ui-reactive.test.mjs",
    "view-projects.test.mjs",
  ],
  // Batch 4: consolidated suites using shared register-obsidian-stub.mjs (adapters + core workflows)
  [
    "acp-and-delegation-adapters.test.mjs",
    "antigravity.test.mjs",
    "codex-sessions.test.mjs",
    "conclusion-layer.test.mjs",
    "cursor-agent.test.mjs",
    "delegation-workflow.test.mjs",
    "dream.test.mjs",
    "journal-archive.test.mjs",
  ],
  // Batch 5: consolidated suites using shared register-obsidian-stub.mjs (memory + UI + tracking batches)
  [
    "memory-graph.test.mjs",
    "record-views.test.mjs",
    "semantic-identifiers.test.mjs",
    "sidebar-cards-and-refresh.test.mjs",
    "staged-queue.test.mjs",
    "startup.test.mjs",
    "tracking-adapters-batch-a.test.mjs",
    "tracking-adapters-batch-b.test.mjs",
  ],
  // Batch 6: suites with standalone custom module.register() hooks
  [
    "autolog.test.mjs",
    "cindy-sessions.test.mjs",
    "desktop-tracking.test.mjs",
    "drag-delegate.test.mjs",
    "editor-drop.test.mjs",
    "harness-context.test.mjs",
    "harness-detect.test.mjs",
    "journal-policy.test.mjs",
    "keyword-style.test.mjs",
    "models.test.mjs",
    "orca-sessions.test.mjs",
    "project-workbench.test.mjs",
  ],
  // Batch 7: remaining standalone custom module.register() hooks
  [
    "driver-contract.test.mjs",
    "history-scope.test.mjs",
    "reactivated-archived-sessions.test.mjs",
    "session-title-alignment.test.mjs",
    "shared-memory-publish.test.mjs",
    "t3code-muse-sessions.test.mjs",
    "task-export.test.mjs",
    "task-handoff.test.mjs",
    "task-mentions.test.mjs",
    "task-status.test.mjs",
    "time-tracking-properties.test.mjs",
  ],
];

export const standaloneTests = [];

function run(args) {
  // Tests that initialize their own Git repositories must not inherit a hook's worktree or index.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  execFileSync(process.execPath, args, { stdio: ["ignore", "inherit", "inherit"], cwd: ROOT, env });
}

const sameEntryFile = (a, b) => (process.platform === "win32"
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b));

if (process.argv[1] && sameEntryFile(process.argv[1], fileURLToPath(import.meta.url))) {
  for (const batch of nodeTestBatches) {
    run(["--test", ...batch.map((f) => path.join("test", f))]);
  }
  for (const file of standaloneTests) {
    run([path.join("test", file)]);
  }
  const total = nodeTestBatches.reduce((n, b) => n + b.length, 0) + standaloneTests.length;
  console.log(`ALL TEST FILES PASSED (${total} suites).`);
}
