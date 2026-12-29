import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

export const nodeTestBatches = [
  // Batch 1: pure core, lint, formal/PBT, security, and path/platform proofs
  [
    "architecture-refactor.test.mjs",
    "attention-time-axis.test.mjs",
    "board-search-matcher.test.mjs",
    "context-core.test.mjs",
    "context-protocol-properties.test.mjs",
    "fast-check-properties.test.mjs",
    "i18n.test.mjs",
    "jsonl-ingestor-fuzz.test.mjs",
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
    "runtime-hardening.test.mjs",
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
    "multi-device-sync.test.mjs",
    "organize-journal.test.mjs",
    "usage-cache.test.mjs",
  ],
  // Batch 3: pure UI/board/E2E/tracking/perf suites
  [
    "e2e-refactor-flows.test.mjs",
    "next-round-fixes.test.mjs",
    "onboarding-flow.test.mjs",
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
    "settings-experimental.test.mjs",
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

function cleanEnv() {
  // Tests that initialize their own Git repositories must not inherit a hook's worktree or index.
  return Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
}

function runBuffered(args, env) {
  return new Promise((resolve) => {
    const started = Date.now();
    const chunks = [];
    const child = spawn(process.execPath, args, {
      stdio: ["ignore", "pipe", "pipe"],
      cwd: ROOT,
      env,
      windowsHide: true,
    });
    child.stdout.on("data", (buf) => chunks.push(buf));
    child.stderr.on("data", (buf) => chunks.push(buf));
    child.on("error", (err) => {
      chunks.push(Buffer.from(`${err.message}\n`, "utf8"));
      resolve({ code: 1, output: Buffer.concat(chunks).toString("utf8"), ms: Date.now() - started });
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, output: Buffer.concat(chunks).toString("utf8"), ms: Date.now() - started });
    });
  });
}

function resolveBatchConcurrency(batchCount) {
  const cpuCount = Math.max(1, os.availableParallelism?.() ?? os.cpus().length);
  const envJobs = Number(process.env.AGENT_DECK_TEST_JOBS);
  const jobs = Number.isInteger(envJobs) && envJobs > 0
    ? Math.min(batchCount, envJobs)
    : Math.min(batchCount, Math.max(1, Math.min(4, Math.floor(cpuCount / 3))));
  const perBatchConcurrency = Math.max(1, Math.floor(cpuCount / jobs));
  return { jobs, perBatchConcurrency };
}

const sameEntryFile = (a, b) => (process.platform === "win32"
  ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  : path.resolve(a) === path.resolve(b));

async function main() {
  const env = cleanEnv();
  const verbose = process.env.AGENT_DECK_TEST_VERBOSE === "1";
  const batchCount = nodeTestBatches.length;
  const { jobs, perBatchConcurrency } = resolveBatchConcurrency(Math.max(1, batchCount));
  // Longest-first order based on measured batch durations (2, 7, 4, 3, 6, 1, 5).
  const preferredOrder = [1, 6, 3, 2, 5, 0, 4].filter((i) => i < batchCount);
  const queue = [...preferredOrder, ...Array.from({ length: batchCount }, (_, i) => i).filter((i) => !preferredOrder.includes(i))];

  let failed = false;
  const worker = async () => {
    while (queue.length > 0) {
      const idx = queue.shift();
      if (idx === undefined) return;
      const batch = nodeTestBatches[idx];
      const args = [
        "--test",
        `--test-concurrency=${perBatchConcurrency}`,
        ...batch.map((f) => path.join("test", f)),
      ];
      const res = await runBuffered(args, env);
      const tag = res.code === 0 ? "PASS" : "FAIL";
      console.log(`${tag} batch ${idx + 1}/${batchCount} (${batch.length} files, ${(res.ms / 1000).toFixed(2)}s)`);
      if (res.code !== 0 || verbose) {
        process.stdout.write(res.output);
        if (res.output && !res.output.endsWith("\n")) process.stdout.write("\n");
      }
      if (res.code !== 0) failed = true;
    }
  };

  await Promise.all(Array.from({ length: jobs }, () => worker()));

  for (const file of standaloneTests) {
    const res = await runBuffered([path.join("test", file)], env);
    const tag = res.code === 0 ? "PASS" : "FAIL";
    console.log(`${tag} standalone ${file} (${(res.ms / 1000).toFixed(2)}s)`);
    if (res.code !== 0 || verbose) {
      process.stdout.write(res.output);
      if (res.output && !res.output.endsWith("\n")) process.stdout.write("\n");
    }
    if (res.code !== 0) failed = true;
  }

  if (failed) {
    process.exitCode = 1;
    return;
  }
  const total = nodeTestBatches.reduce((n, b) => n + b.length, 0) + standaloneTests.length;
  console.log(`ALL TEST FILES PASSED (${total} suites).`);
}

if (process.argv[1] && sameEntryFile(process.argv[1], fileURLToPath(import.meta.url))) {
  main().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
