#!/usr/bin/env node
// Diff-routed verification runner for obsidian-agent-deck.
// Shared by developers and Antigravity's repository-level verify skill.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_ROOT,
  collectGitChanges,
  readFeatureMap,
  stripGitEnvVars,
} from "./verify-loop/git-and-paths.mjs";
import {
  evaluateHostSmokeErrors,
  extractTopErrors,
  parseBenchMetrics,
  parseEvalMetrics,
  pruneOldVerifyDirs,
  readArtifactBudget,
} from "./verify-loop/metrics-and-errors.mjs";
import { planVerification } from "./verify-loop/planner.mjs";
import {
  commandAvailable,
  formatDuration,
  formatKiB,
  parseArgs,
  resolveExecutable,
  runCommandCapture,
} from "./verify-loop/runner.mjs";

export {
  collectGitChanges,
  normalizeRelPath,
  parseStatusPorcelain,
} from "./verify-loop/git-and-paths.mjs";
export {
  evaluateHostSmokeErrors,
  extractTopErrors,
  parseBenchMetrics,
  parseEvalMetrics,
  pruneOldVerifyDirs,
  readArtifactBudget,
  stripAnsi,
} from "./verify-loop/metrics-and-errors.mjs";
export { planVerification } from "./verify-loop/planner.mjs";

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const gitInfo = collectGitChanges(DEFAULT_ROOT, opts.base, { worktreeOnly: opts.worktreeOnly });
  const featureMap = readFeatureMap(DEFAULT_ROOT);
  const hasOxlint = opts.mode === "fast" ? commandAvailable("oxlint") : false;
  const hasObsidianCli = Boolean(process.env.AGENT_DECK_SANDBOX_VAULT_NAME) && commandAvailable("obsidian");
  const hasLocalKnip = fs.existsSync(path.join(DEFAULT_ROOT, "node_modules", "knip", "package.json"));
  const plan = planVerification({
    changedFiles: gitInfo.changedFiles,
    featureMap,
    mode: opts.mode,
    platform: process.platform,
    hostSmoke: opts.hostSmoke,
    bench: opts.bench,
    skipBench: opts.skipBench,
    skipDead: opts.skipDead,
    hasStaged: gitInfo.hasStaged,
    hasOxlint,
    env: process.env,
    existsSync: fs.existsSync,
    hasObsidianCli,
    hasLocalKnip,
    branch: gitInfo.branch,
    hasWorktreeChanges: gitInfo.hasWorktreeChanges,
  });

  if (opts.dryRun) {
    const payload = {
      repo: "agent-deck",
      dryRun: true,
      branch: gitInfo.branch,
      diffBase: gitInfo.diffBase,
      changedFiles: gitInfo.changedFiles,
      artifactBudget: readArtifactBudget(DEFAULT_ROOT),
      ...plan,
    };
    if (opts.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`DRY-RUN agent-deck (${opts.mode}) branch=${gitInfo.branch} diffBase=${gitInfo.diffBase} files=${gitInfo.changedFiles.length}`);
      if (plan.flags.dirtyOnDefaultBranch) {
        console.log(`WARN: working tree has uncommitted changes on '${gitInfo.branch}' — switch to a feature branch before committing.`);
      }
      if (plan.flags.fallbackUsed) {
        console.log(`FALLBACK: unmapped src files triggered default lint + lint-rules test: ${plan.unmappedSrcFiles.join(", ")}`);
      }
      for (const step of plan.steps) {
        const tag = step.skipReason ? `SKIP (${step.skipReason})` : "PLAN";
        console.log(`  [${tag}] ${step.id}: ${step.label}`);
      }
    }
    return;
  }

  const runStartedAt = Date.now();
  const tmpRoot = os.tmpdir();
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logDir = path.join(tmpRoot, `agent-deck-verify-${stamp}-${process.pid}`);
  fs.mkdirSync(logDir, { recursive: true });
  pruneOldVerifyDirs(tmpRoot, 10);

  const stepResults = [];
  let failed = false;
  let evalMetrics = null;
  let benchMetrics = null;

  for (let i = 0; i < plan.steps.length; i += 1) {
    const step = plan.steps[i];
    if (step.skipReason) {
      stepResults.push({ id: step.id, label: step.label, status: "SKIP", durationMs: 0, exitCode: 0, reason: step.skipReason, logPath: null, topErrors: [], firstError: null });
      continue;
    }
    if (failed) {
      stepResults.push({ id: step.id, label: step.label, status: "SKIP", durationMs: 0, exitCode: null, reason: "previous step failed", logPath: null, topErrors: [], firstError: null });
      continue;
    }

    const logPath = path.join(logDir, `${String(i + 1).padStart(2, "0")}-${step.id}.log`);
    const resolved = resolveExecutable(step.cmd, step.args);
    const env = step.stripGitEnv ? stripGitEnvVars(process.env) : process.env;
    const started = Date.now();
    const res = await runCommandCapture(resolved.bin, resolved.args, { cwd: DEFAULT_ROOT, env });
    const durationMs = Date.now() - started;
    fs.writeFileSync(logPath, res.output, "utf8");

    let ok = !res.error && !res.timedOut && res.status === 0;
    let topErrors = [];
    if (ok && step.id === "host-smoke-errors") {
      const smokeCheck = evaluateHostSmokeErrors(res.output);
      if (!smokeCheck.ok) {
        ok = false;
        topErrors = smokeCheck.errors;
      }
    }
    if (ok && step.id === "eval") {
      evalMetrics = parseEvalMetrics(res.output);
      if (!evalMetrics || !evalMetrics.ok) {
        ok = false;
        topErrors = ["eval exited 0 without valid JSON { ok: true } payload"];
      }
    }
    if (ok && step.id === "bench-jsonl") {
      benchMetrics = parseBenchMetrics(res.output);
      if (!benchMetrics || !benchMetrics.allPassed) {
        ok = false;
        topErrors = ["bench-jsonl exited 0 without valid passing 7-question metrics"];
      }
    }
    if (!ok && topErrors.length === 0) {
      topErrors = extractTopErrors(res.output, 5);
    }
    const entry = {
      id: step.id,
      label: step.label,
      status: ok ? "PASS" : "FAIL",
      durationMs,
      exitCode: res.status ?? (res.error ? 1 : 0),
      logPath,
      topErrors,
      firstError: topErrors[0] || null,
    };
    stepResults.push(entry);
    if (!ok) failed = true;
  }

  const totalDurationMs = Date.now() - runStartedAt;
  const artifactBudget = readArtifactBudget(DEFAULT_ROOT);
  const mainArt = artifactBudget.artifacts.find((a) => a.file === "main.js");
  const cssArt = artifactBudget.artifacts.find((a) => a.file === "styles.css");
  const metrics = {
    totalDurationMs,
    eval: evalMetrics,
    bench: benchMetrics,
    artifactBudget: {
      mainBytes: mainArt?.bytes ?? 0,
      mainRemainingBytes: mainArt?.remainingBytes ?? 0,
      mainPct: mainArt?.pct ?? 0,
      cssBytes: cssArt?.bytes ?? 0,
      cssRemainingBytes: cssArt?.remainingBytes ?? 0,
      cssPct: cssArt?.pct ?? 0,
    },
  };
  const summary = {
    repo: "agent-deck",
    ok: !failed,
    mode: opts.mode,
    platform: process.platform,
    branch: gitInfo.branch,
    diffBase: gitInfo.diffBase,
    changedFiles: gitInfo.changedFiles,
    matchedFeatures: plan.matchedFeatures,
    flags: plan.flags,
    unmappedSrcFiles: plan.unmappedSrcFiles,
    artifactBudget,
    metrics,
    logDir,
    steps: stepResults,
  };
  const summaryPath = path.join(logDir, "summary.json");
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n", "utf8");

  if (opts.json) {
    console.log(JSON.stringify({ ...summary, summaryPath }, null, 2));
  } else {
    console.log(`\n=== agent-deck verify (${opts.mode}) [${summary.ok ? "PASS" : "FAIL"}] ===`);
    console.log(`Branch: ${gitInfo.branch} | Diff base: ${gitInfo.diffBase} (${gitInfo.changedFiles.length} file(s))`);
    if (plan.flags.dirtyOnDefaultBranch) {
      console.log(`WARN: uncommitted changes on '${gitInfo.branch}' — create/checkout a feature branch before committing.`);
    }
    if (plan.matchedFeatures.length) {
      console.log(`Matched features: ${plan.matchedFeatures.join(", ")}`);
    }
    if (plan.flags.fallbackUsed) {
      console.log(`FALLBACK: unmapped src files triggered lint + lint-rules test (${plan.unmappedSrcFiles.join(", ")})`);
    }
    for (const s of stepResults) {
      const extra = s.status === "SKIP"
        ? `(${s.reason})`
        : `${formatDuration(s.durationMs)} -> ${s.logPath}`;
      console.log(`  [${s.status}] ${s.id.padEnd(22)} ${s.label}  ${extra}`);
      for (const err of (s.topErrors || []).slice(0, 3)) {
        console.log(`         error: ${err}`);
      }
    }
    if (evalMetrics) {
      console.log(
        `Metrics: eval recall=${evalMetrics.memoryRecall} precision=${evalMetrics.memoryPrecision}`
        + ` harness=${evalMetrics.harnessPassed}/${evalMetrics.harnessTotal}`
        + ` scale_p50=${evalMetrics.scaleP50Ms}ms scale_p95=${evalMetrics.scaleP95Ms}ms`
        + ` evidence=${evalMetrics.evidencePassed}/${evalMetrics.evidenceTotal}`
        + ` orthogonal=${evalMetrics.orthogonalPassed}/${evalMetrics.orthogonalTotal}`
        + (evalMetrics.mcpV2Ok !== null ? ` mcpV2=${evalMetrics.mcpV2Ok ? "ok" : "fail"}(savings=${evalMetrics.mcpV2TokenSavings})` : ""),
      );
    }
    if (benchMetrics) {
      console.log(
        `Metrics: bench claude=${benchMetrics.ingestClaudeLineMs}ms codex=${benchMetrics.ingestCodexLineMs}ms`
        + ` fts_cold=${benchMetrics.syncFtsColdMs}ms fts_search=${benchMetrics.searchFtsIndexMs}ms`
        + (benchMetrics.contextBriefColdMs !== null ? ` brief_cold=${benchMetrics.contextBriefColdMs}ms brief_hot=${benchMetrics.contextBriefHotMs}ms mem_cache=${benchMetrics.loadMemoriesCacheHitMs}ms` : "")
        + ` privacyLeaks=${benchMetrics.privacyLeaks} ok=${benchMetrics.allPassed}`,
      );
    }
    console.log("Artifact budget:");
    for (const a of artifactBudget.artifacts) {
      if (!a.exists) {
        console.log(`  - ${a.file}: missing`);
        continue;
      }
      const warnTag = a.warn ? "  [BUDGET WARN]" : "";
      console.log(`  - ${a.file}: ${formatKiB(a.bytes)} / ${formatKiB(a.maxBytes)} (${a.pct}%, remaining ${formatKiB(a.remainingBytes)})${warnTag}`);
    }
    if (plan.flags.contractGuardRequired) {
      console.log("HINT: contractGuardRequired=true -> run contract-guard checks and verify outline-journal-app integration tests if host contract changed.");
    }
    if (plan.flags.uiChanged) {
      console.log("HINT: uiChanged=true -> confirm lint:design passed and follow host smoke fallback rules in .agents/skills/verify/SKILL.md.");
    }
    console.log(`Summary: ${summaryPath}`);
  }

  if (failed) process.exit(1);
}

const normEntry = (p) => (process.platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
const isCli = Boolean(process.argv[1] && normEntry(process.argv[1]) === normEntry(fileURLToPath(import.meta.url)));
if (isCli) {
  main().catch((err) => {
    console.error(`verify-loop failed: ${err?.message || err}`);
    process.exit(1);
  });
}
