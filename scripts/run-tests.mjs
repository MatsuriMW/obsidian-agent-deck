import { execFileSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const nodeTestBatches = [
  [
    "universal-record-rules.test.mjs",
    "summary-links.test.mjs",
    "token-display.test.mjs",
    "user-question-replies.test.mjs",
    "edited-titles.test.mjs",
    "experimental-dashboard.test.mjs",
    "semantic-identifiers.test.mjs",
    "completed-identifiers.test.mjs",
    "analytics.test.mjs",
    "dashboard-data.test.mjs",
    "dashboard-view.test.mjs",
    "background-output.test.mjs",
    "note-updates.test.mjs",
    "note-invariants-fuzz.test.mjs",
    "desktop-tracking.test.mjs",
    "round-order.test.mjs",
    "architecture-refactor.test.mjs",
    "next-round-fixes.test.mjs",
    "showcase-flows.test.mjs",
    "harness-detect.test.mjs",
    "conclusion-layer.test.mjs",
    "journal-policy.test.mjs",
  ],
  ["delegation-enrich.test.mjs"],
  [
    "memory-query.test.mjs",
    "memory-mcp.test.mjs",
    "memory-graph.test.mjs",
    "memory-graph-view.test.mjs",
    "context-core.test.mjs",
    "mcp-clients.test.mjs",
    "recall-hook.test.mjs",
    "project-glossary.test.mjs",
    "session-tree.test.mjs",
    "steward-watch.test.mjs",
    "thread-replies.test.mjs",
    "reply-inbox.test.mjs",
    "staged-queue.test.mjs",
    "scheduled-delegation.test.mjs",
    "daily-worklog.test.mjs",
    "work-mode.test.mjs",
  ],
  ["reactivated-archived-sessions.test.mjs"],
  ["history-scope.test.mjs"],
  ["antigravity-acp.test.mjs", "antigravity-workspace.test.mjs", "dsh-feedback.test.mjs", "conversation.test.mjs"],
  ["llm.test.mjs"],
  ["settings-agents.test.mjs", "primary-onboarding.test.mjs", "menubar-startup.test.mjs", "menubar-ipc.test.mjs"],
  [
    "task-mentions.test.mjs",
    "dream.test.mjs",
    "dream-context.test.mjs",
    "memory-store.test.mjs",
    "planner.test.mjs",
    "workbench-note.test.mjs",
    "memory-board.test.mjs",
    "dream-regression.test.mjs",
    "dream-sharing.test.mjs",
    "shared-memory-publish.test.mjs",
    "codex-desktop.test.mjs",
  ],
  ["dsh-prompt.test.mjs"],
  ["persistence.test.mjs", "local-state-db.test.mjs"],
  ["record-menu.test.mjs"],
  [
    "cursor-sessions.test.mjs",
    "cursor-delegation.test.mjs",
    "workbuddy-delegation.test.mjs",
    "default-delegate-target.test.mjs",
    "trae-sessions.test.mjs",
    "grok-bot-sessions.test.mjs",
    "recent-panel-and-prefix.test.mjs",
    "task-export.test.mjs",
    "external-state.test.mjs",
    "project-workbench.test.mjs",
    "task-handoff.test.mjs",
    "harness-context.test.mjs",
    "acp-hermes-qwenwork.test.mjs",
    "custom-acp-agents.test.mjs",
    "custom-tracking-agents.test.mjs",
    "remote-ssh-tracking.test.mjs",
    "update-check.test.mjs",
    "minimax-sessions.test.mjs",
    "t3code-muse-sessions.test.mjs",
    "kimicode-sessions.test.mjs",
    "doubaowork-sessions.test.mjs",
    "gemini-cli-sessions.test.mjs",
    "chatcut-sessions.test.mjs",
    "ui-reactive.test.mjs",
    "context-eval.test.mjs",
    "security-trace.test.mjs",
    "security-audit.test.mjs",
  ],
  [
    "cindy-sessions.test.mjs",
    "orca-sessions.test.mjs",
    "teleagent-sessions.test.mjs",
    "teleagent-dispatch.test.mjs",
    "teleagent-dispatch-linux.test.mjs",
    "drag-delegate.test.mjs",
    "codex-titles.test.mjs",
    "platform-and-bridge.test.mjs",
    "lint-rules.test.mjs",
    "design-lint.test.mjs",
    "protocol-golden.test.mjs",
  ],
  ["e2e-refactor-flows.test.mjs"],
  ["driver-contract.test.mjs"],
  ["kernel-context.test.mjs"],
  [
    "journal-archive.test.mjs",
    "organize-journal.test.mjs",
    "region-frame.test.mjs",
    "journal-layout.test.mjs",
    "bounded-journal.test.mjs",
    "journal-organizer.test.mjs",
    "autolog.test.mjs",
    "done-flip.test.mjs",
    "bind.test.mjs",
    "brief-record.test.mjs",
    "conclusion-record.test.mjs",
    "task-status.test.mjs",
    "block-ids.test.mjs",
  ],
  [
    "attention.test.mjs",
    "workflow.test.mjs",
    "workflow-delegation.test.mjs",
    "project-dispatch.test.mjs",
    "delegation-context.test.mjs",
    "dsh-rounds.test.mjs",
    "btw-side-questions.test.mjs",
    "models.test.mjs",
    "terminals.test.mjs",
    "project-folders.test.mjs",
    "project-route.test.mjs",
    "project-rules.test.mjs",
    "project-attention-model.test.mjs",
    "project-attention-ruler.test.mjs",
    "view-projects.test.mjs",
    "project-task-model.test.mjs",
    "project-task-index.test.mjs",
    "project-task-board.test.mjs",
    "project-label.test.mjs",
    "menu-safe-triangle.test.mjs",
    "confirm-send.test.mjs",
    "startup.test.mjs",
    "usage-cache.test.mjs",
  ],
  [
    "ai-records.test.mjs",
    "log-detail.test.mjs",
    "menubar-agents.test.mjs",
    "fold-actions.test.mjs",
    "i18n.test.mjs",
    "errors-i18n.test.mjs",
    "record-refresh.test.mjs",
    "record-views.test.mjs",
    "view-refresh.test.mjs",
    "agent-cards.test.mjs",
    "card-scan.test.mjs",
    "keyword-style.test.mjs",
    "record-icons.test.mjs",
    "editor-drop.test.mjs",
    "windows-compat.test.mjs",
    "project-feedback-e2e.test.mjs",
    "perf-resource-convergence.test.mjs",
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
