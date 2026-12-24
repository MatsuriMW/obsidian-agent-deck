#!/usr/bin/env node
// Diff-routed verification runner for obsidian-agent-deck.
// Shared by developers and Antigravity's repository-level verify skill.

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

const MAIN_MAX_BYTES = Math.floor(4.2 * 1024 * 1024);
const MAIN_WARN_REMAINING_BYTES = 300 * 1024;
const CSS_MAX_BYTES = 512 * 1024;
const CSS_WARN_REMAINING_BYTES = 64 * 1024;

const SHALLOW_DIRS = new Set([".", "src", "scripts", "test", "docs"]);

export function normalizeRelPath(filePath) {
  return String(filePath || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+/g, "/")
    .trim();
}

export function parseStatusPorcelain(stdout) {
  const lines = String(stdout || "").split(/\r?\n/);
  const changed = [];
  const untracked = [];
  let hasStaged = false;

  for (const rawLine of lines) {
    if (rawLine.length < 4) continue;
    const x = rawLine[0];
    const y = rawLine[1];
    let filePart = rawLine.slice(3);
    const arrowIdx = filePart.indexOf(" -> ");
    if (arrowIdx !== -1) {
      filePart = filePart.slice(arrowIdx + 4);
    }
    const rel = normalizeRelPath(filePart);
    if (!rel) continue;
    changed.push(rel);
    if (x !== " " && x !== "?") hasStaged = true;
    if (x === "?" && y === "?") untracked.push(rel);
  }

  return {
    hasChanges: changed.length > 0,
    hasStaged,
    changed: [...new Set(changed)].sort(),
    untracked: [...new Set(untracked)].sort(),
  };
}

export function readArtifactBudget(root = DEFAULT_ROOT) {
  const specs = [
    { file: "main.js", maxBytes: MAIN_MAX_BYTES, warnRemainingBytes: MAIN_WARN_REMAINING_BYTES },
    { file: "styles.css", maxBytes: CSS_MAX_BYTES, warnRemainingBytes: CSS_WARN_REMAINING_BYTES },
  ];

  const artifacts = specs.map(({ file, maxBytes, warnRemainingBytes }) => {
    const abs = path.join(root, file);
    if (!fs.existsSync(abs)) {
      return {
        file,
        exists: false,
        bytes: 0,
        maxBytes,
        remainingBytes: maxBytes,
        pct: 0,
        warn: false,
      };
    }
    const bytes = fs.statSync(abs).size;
    const remainingBytes = maxBytes - bytes;
    const pct = Number(((bytes / maxBytes) * 100).toFixed(1));
    const warn = remainingBytes < warnRemainingBytes;
    return { file, exists: true, bytes, maxBytes, remainingBytes, pct, warn };
  });

  return {
    artifacts,
    hasBudgetWarning: artifacts.some((a) => a.warn),
  };
}

function matchesOwnerPath(changedFile, refPath) {
  const file = normalizeRelPath(changedFile);
  const ref = normalizeRelPath(refPath);
  if (!file || !ref) return false;
  if (file === ref) return true;
  const dir = path.posix.dirname(ref);
  if (SHALLOW_DIRS.has(dir)) return false;
  return file.startsWith(`${dir}/`);
}

function makeStep(id, label, cmd, args, { skipReason = null, stripGitEnv = false } = {}) {
  return { id, label, cmd, args, skipReason, stripGitEnv };
}

function addMenubarSteps(steps, platform) {
  if (platform === "darwin") {
    steps.push(
      makeStep("sync-menubar-swift", "node scripts/sync-menubar-swift.mjs", "node", ["scripts/sync-menubar-swift.mjs"]),
      makeStep("swiftc-typecheck", "swiftc -typecheck src/menubar.swift", "swiftc", ["-typecheck", "src/menubar.swift"]),
      makeStep("swiftlint", "swiftlint lint src/menubar.swift", "swiftlint", ["lint", "src/menubar.swift"]),
    );
  } else {
    steps.push(
      makeStep("menubar-swift", "menubar Swift checks", "noop", [], {
        skipReason: `non-darwin platform (${platform})`,
      }),
    );
  }
}

function addHostSmokeSteps(steps, env, existsSync, hasObsidianCli) {
  const vaultPath = String(env?.AGENT_DECK_SANDBOX_VAULT || "").trim();
  const vaultName = String(env?.AGENT_DECK_SANDBOX_VAULT_NAME || "").trim();
  if (!vaultPath) {
    steps.push(
      makeStep("host-smoke", "Obsidian sandbox smoke", "noop", [], {
        skipReason: "host-smoke: AGENT_DECK_SANDBOX_VAULT not set",
      }),
    );
    return;
  }
  if (!existsSync(vaultPath)) {
    steps.push(
      makeStep("host-smoke", "Obsidian sandbox smoke", "noop", [], {
        skipReason: "host-smoke: AGENT_DECK_SANDBOX_VAULT directory not found",
      }),
    );
    return;
  }
  steps.push(
    makeStep("host-smoke-install", "node scripts/install.mjs <sandbox>", "node", ["scripts/install.mjs", vaultPath]),
  );
  if (vaultName && hasObsidianCli) {
    steps.push(
      makeStep("host-smoke-reload", "obsidian plugin:reload id=agent-deck", "obsidian", [`vault=${vaultName}`, "plugin:reload", "id=agent-deck"]),
      makeStep("host-smoke-errors", "obsidian dev:errors", "obsidian", [`vault=${vaultName}`, "dev:errors"]),
    );
  }
}

export function planVerification({
  changedFiles = [],
  featureMap = null,
  mode = "fast",
  platform = process.platform,
  hostSmoke = false,
  hasStaged = false,
  hasOxlint = false,
  env = process.env,
  existsSync = fs.existsSync,
  hasObsidianCli = false,
} = {}) {
  const normalizedFiles = [...new Set(changedFiles.map(normalizeRelPath).filter(Boolean))].sort();
  const matchedFeatures = [];
  const testSuites = new Set();
  const flags = {
    uiChanged: false,
    menubarChanged: false,
    contractGuardRequired: false,
    fallbackUsed: false,
  };

  let needsLint = false;
  let needsEslint = false;
  let needsArch = false;
  let needsDesign = false;
  let needsEval = false;
  let needsModels = false;
  let needsOxlint = false;
  const matchedSrcFiles = new Set();

  // Layer A: docs/feature-map.json exact + dedicated subdir prefix match
  const features = Array.isArray(featureMap?.features) ? featureMap.features : [];
  for (const feature of features) {
    const owners = Array.isArray(feature?.owners) ? feature.owners : [];
    const cliEntry = typeof feature?.cliEntry === "string" && feature.cliEntry.trim() ? [feature.cliEntry] : [];
    let hit = false;
    for (const file of normalizedFiles) {
      const ownerHit = owners.some((owner) => matchesOwnerPath(file, owner));
      const cliHit = cliEntry.some((entry) => normalizeRelPath(entry) === file);
      if (ownerHit || cliHit) {
        hit = true;
        if (file.startsWith("src/")) matchedSrcFiles.add(file);
      }
    }
    if (!hit) continue;
    if (feature.id) matchedFeatures.push(feature.id);
    for (const suite of Array.isArray(feature.testSuites) ? feature.testSuites : []) {
      testSuites.add(normalizeRelPath(suite));
    }
    if (feature.evalCoverage === true) needsEval = true;
    if (typeof feature.formalModel === "string" && feature.formalModel.trim()) {
      needsModels = true;
    }
  }

  // Layer B: explicit path / pattern rules
  for (const file of normalizedFiles) {
    if (file.startsWith("src/styles/")) {
      needsDesign = true;
      testSuites.add("test/lint-rules.test.mjs");
      flags.uiChanged = true;
      matchedSrcFiles.add(file);
    }

    if (file.startsWith("src/ui/")) {
      flags.uiChanged = true;
    }

    if (
      file.startsWith("src/menubar/")
      || file === "src/menubar.swift"
      || file === "scripts/sync-menubar-swift.mjs"
      || file === ".swiftlint.yml"
    ) {
      flags.menubarChanged = true;
      testSuites.add("test/menubar-ipc.test.mjs");
      if (file.startsWith("src/")) matchedSrcFiles.add(file);
    }

    if (
      file.startsWith("src/host/")
      || file === "src/client-bridge.js"
      || file === "src/data-paths.js"
      || file === "src/infra/platform.js"
      || file === "src/main.js"
    ) {
      flags.contractGuardRequired = true;
    }

    if (file.startsWith("src/context-core/") || /^scripts\/memory-[^/]+\.mjs$/.test(file)) {
      needsEval = true;
    }

    if (file.startsWith("formal/")) {
      needsModels = true;
    }

    if (/^test\/[^/]+\.test\.mjs$/.test(file)) {
      testSuites.add(file);
    }

    if (/^scripts\/lint-[^/]+\.mjs$/.test(file) || file === "eslint.config.mjs") {
      needsLint = true;
      testSuites.add("test/lint-properties-and-proofs.test.mjs");
      testSuites.add("test/lint-rules.test.mjs");
    }

    if (file === "scripts/verify-loop.mjs") {
      needsEslint = true;
      needsArch = true;
      testSuites.add("test/verify-loop.test.mjs");
    } else if (file === "scripts/run-tests.mjs" || file === "package.json" || file === "knip.json") {
      needsArch = true;
    }

    if (
      file.startsWith("docs/wiki/")
      || file.startsWith("docs/specs/")
      || file.startsWith("assets/")
      || /^README[^/]*\.md$/.test(file)
      || file === "AGENTS.md"
      || file.startsWith(".agents/")
    ) {
      needsArch = true;
    }
  }

  const unmappedSrcFiles = normalizedFiles.filter(
    (file) => file.startsWith("src/") && !matchedSrcFiles.has(file),
  );

  // Layer C: fallback when src/** changed but A+B selected zero test suites
  if (mode === "fast" && unmappedSrcFiles.length > 0 && testSuites.size === 0) {
    flags.fallbackUsed = true;
    if (hasOxlint) needsOxlint = true;
    needsLint = true;
    testSuites.add("test/lint-rules.test.mjs");
  }

  const steps = [];
  if (mode === "full") {
    // runArchLint() already invokes runDesignLint(), so do not run lint:design separately here.
    steps.push(
      makeStep("lint", "npm run lint", "npm", ["run", "lint"]),
      makeStep("verify-models", "npm run verify:models", "npm", ["run", "verify:models"]),
      makeStep("build", "npm run build", "npm", ["run", "build"]),
      makeStep("test", "npm test", "npm", ["test"], { stripGitEnv: true }),
      makeStep("eval", "npm run eval", "npm", ["run", "eval"], { stripGitEnv: true }),
      makeStep("check-deploy", "npm run check:deploy", "npm", ["run", "check:deploy"]),
    );
    if (flags.menubarChanged) {
      addMenubarSteps(steps, platform);
    }
    steps.push(
      makeStep("git-diff-check", "git diff --check", "git", ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--check"]),
    );
    if (hasStaged) {
      steps.push(
        makeStep(
          "git-diff-cached-check",
          "git diff --cached --check",
          "git",
          ["-c", "core.quotepath=false", "diff", "--cached", "--no-ext-diff", "--check"],
        ),
      );
    }
    addHostSmokeSteps(steps, env, existsSync, hasObsidianCli);
  } else {
    if (needsOxlint) {
      steps.push(makeStep("lint-fast", "npm run lint:fast", "npm", ["run", "lint:fast"]));
    }
    if (needsLint) {
      steps.push(makeStep("lint", "npm run lint", "npm", ["run", "lint"]));
    } else {
      if (needsEslint) steps.push(makeStep("lint-eslint", "npm run lint:eslint", "npm", ["run", "lint:eslint"]));
      if (needsArch) steps.push(makeStep("lint-arch", "npm run lint:arch", "npm", ["run", "lint:arch"]));
      if (needsDesign) steps.push(makeStep("lint-design", "npm run lint:design", "npm", ["run", "lint:design"]));
    }
    if (needsModels) {
      steps.push(makeStep("verify-models", "npm run verify:models", "npm", ["run", "verify:models"]));
    }
    if (flags.menubarChanged) {
      addMenubarSteps(steps, platform);
    }
    if (testSuites.size > 0) {
      const sortedSuites = [...testSuites].sort();
      steps.push(
        makeStep(
          "unit-tests",
          `node --test (${sortedSuites.length} suite${sortedSuites.length === 1 ? "" : "s"})`,
          "node",
          ["--test", ...sortedSuites],
          { stripGitEnv: true },
        ),
      );
    }
    if (needsEval) {
      steps.push(makeStep("eval", "npm run eval", "npm", ["run", "eval"], { stripGitEnv: true }));
    }
    if (hostSmoke) {
      addHostSmokeSteps(steps, env, existsSync, hasObsidianCli);
    }
    if (steps.length === 0) {
      steps.push(
        makeStep("no-changes", "no verification steps required", "noop", [], {
          skipReason: normalizedFiles.length === 0 ? "no changed files detected" : "no matching verification rules",
        }),
      );
    }
  }

  return {
    mode,
    matchedFeatures: [...new Set(matchedFeatures)].sort(),
    steps,
    flags,
    unmappedSrcFiles,
  };
}

function stripGitEnvVars(env) {
  const clean = {};
  for (const [key, val] of Object.entries(env)) {
    if (!key.startsWith("GIT_")) clean[key] = val;
  }
  return clean;
}

function resolveExecutable(cmd, args) {
  if (cmd === "node") {
    return { bin: process.execPath, args };
  }
  if (cmd === "npm") {
    const npmExecPath = process.env.npm_execpath;
    if (npmExecPath && /\.(?:js|cjs|mjs)$/i.test(npmExecPath) && fs.existsSync(npmExecPath)) {
      return { bin: process.execPath, args: [npmExecPath, ...args] };
    }
    if (process.platform === "win32") {
      const bundledCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
      if (fs.existsSync(bundledCli)) {
        return { bin: process.execPath, args: [bundledCli, ...args] };
      }
      return { bin: "cmd.exe", args: ["/d", "/s", "/c", "npm", ...args] };
    }
    return { bin: "npm", args };
  }
  return { bin: cmd, args };
}

function commandAvailable(bin, probeArgs = ["--version"]) {
  const res = spawnSync(bin, probeArgs, {
    encoding: "utf8",
    windowsHide: true,
    stdio: "ignore",
  });
  return !res.error && res.status === 0;
}

function collectGitChanges(root, baseOverride) {
  const statusRes = spawnSync(
    "git",
    ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-uall"],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  if (statusRes.status !== 0) {
    throw new Error(`git status failed: ${(statusRes.stderr || statusRes.stdout || "").trim()}`);
  }
  const status = parseStatusPorcelain(statusRes.stdout);
  if (status.hasChanges) {
    const diffRes = spawnSync(
      "git",
      ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--name-only", "HEAD"],
      { cwd: root, encoding: "utf8", windowsHide: true },
    );
    const diffFiles = diffRes.status === 0
      ? String(diffRes.stdout || "").split(/\r?\n/).map(normalizeRelPath).filter(Boolean)
      : [];
    return {
      diffBase: "HEAD+worktree",
      hasStaged: status.hasStaged,
      changedFiles: [...new Set([...diffFiles, ...status.untracked, ...status.changed])].sort(),
    };
  }
  const base = baseOverride || "main";
  const diffRes = spawnSync(
    "git",
    ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--name-only", `${base}...HEAD`],
    { cwd: root, encoding: "utf8", windowsHide: true },
  );
  if (diffRes.status !== 0) {
    throw new Error(`git diff ${base}...HEAD failed: ${(diffRes.stderr || diffRes.stdout || "").trim()}`);
  }
  const changedFiles = [...new Set(String(diffRes.stdout || "").split(/\r?\n/).map(normalizeRelPath).filter(Boolean))].sort();
  return { diffBase: `${base}...HEAD`, hasStaged: false, changedFiles };
}

function readFeatureMap(root) {
  const mapPath = path.join(root, "docs", "feature-map.json");
  if (!fs.existsSync(mapPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(mapPath, "utf8"));
  } catch {
    return null;
  }
}

function extractFirstError(text) {
  const lines = String(text || "").split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const hit = lines.find((l) => /^(?:✗|✖|×|error\b|err\b|fail\b|failed\b|syntaxerror\b|typeerror\b|assertionerror\b|not ok\b)/i.test(l)
    || /error:|failed|✗|✖|assertionerror/i.test(l));
  return hit ? hit.slice(0, 220) : (lines[lines.length - 1] || "").slice(0, 220);
}

function parseArgs(argv) {
  let mode = "fast";
  let base = null;
  let json = false;
  let dryRun = false;
  let hostSmoke = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mode" && argv[i + 1]) {
      mode = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--mode=")) {
      mode = arg.slice("--mode=".length);
    } else if (arg === "--base" && argv[i + 1]) {
      base = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--base=")) {
      base = arg.slice("--base=".length);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--host-smoke") {
      hostSmoke = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (mode !== "fast" && mode !== "full") {
    throw new Error(`Invalid --mode "${mode}" (expected "fast" or "full")`);
  }
  return { mode, base, json, dryRun, hostSmoke };
}

function formatDuration(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatKiB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const gitInfo = collectGitChanges(DEFAULT_ROOT, opts.base);
  const featureMap = readFeatureMap(DEFAULT_ROOT);
  const hasOxlint = opts.mode === "fast" ? commandAvailable("oxlint") : false;
  const hasObsidianCli = Boolean(process.env.AGENT_DECK_SANDBOX_VAULT_NAME) && commandAvailable("obsidian");
  const plan = planVerification({
    changedFiles: gitInfo.changedFiles,
    featureMap,
    mode: opts.mode,
    platform: process.platform,
    hostSmoke: opts.hostSmoke,
    hasStaged: gitInfo.hasStaged,
    hasOxlint,
    env: process.env,
    existsSync: fs.existsSync,
    hasObsidianCli,
  });

  if (opts.dryRun) {
    const payload = {
      repo: "agent-deck",
      dryRun: true,
      diffBase: gitInfo.diffBase,
      changedFiles: gitInfo.changedFiles,
      artifactBudget: readArtifactBudget(DEFAULT_ROOT),
      ...plan,
    };
    if (opts.json) {
      console.log(JSON.stringify(payload, null, 2));
    } else {
      console.log(`DRY-RUN agent-deck (${opts.mode}) diffBase=${gitInfo.diffBase} files=${gitInfo.changedFiles.length}`);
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

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const logDir = path.join(os.tmpdir(), `agent-deck-verify-${stamp}-${process.pid}`);
  fs.mkdirSync(logDir, { recursive: true });

  const stepResults = [];
  let failed = false;

  for (let i = 0; i < plan.steps.length; i += 1) {
    const step = plan.steps[i];
    if (step.skipReason) {
      stepResults.push({ id: step.id, label: step.label, status: "SKIP", durationMs: 0, exitCode: 0, reason: step.skipReason, logPath: null });
      continue;
    }
    if (failed) {
      stepResults.push({ id: step.id, label: step.label, status: "SKIP", durationMs: 0, exitCode: null, reason: "previous step failed", logPath: null });
      continue;
    }

    const logPath = path.join(logDir, `${String(i + 1).padStart(2, "0")}-${step.id}.log`);
    const resolved = resolveExecutable(step.cmd, step.args);
    const env = step.stripGitEnv ? stripGitEnvVars(process.env) : process.env;
    const started = Date.now();
    const res = spawnSync(resolved.bin, resolved.args, {
      cwd: DEFAULT_ROOT,
      env,
      encoding: "utf8",
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
    });
    const durationMs = Date.now() - started;
    const combined = [res.stdout || "", res.stderr || "", res.error ? String(res.error) : ""].filter(Boolean).join("\n");
    fs.writeFileSync(logPath, combined, "utf8");

    const ok = !res.error && res.status === 0;
    const entry = {
      id: step.id,
      label: step.label,
      status: ok ? "PASS" : "FAIL",
      durationMs,
      exitCode: res.status ?? (res.error ? 1 : 0),
      logPath,
      firstError: ok ? null : extractFirstError(combined),
    };
    stepResults.push(entry);
    if (!ok) failed = true;
  }

  const artifactBudget = readArtifactBudget(DEFAULT_ROOT);
  const summary = {
    repo: "agent-deck",
    ok: !failed,
    mode: opts.mode,
    platform: process.platform,
    diffBase: gitInfo.diffBase,
    changedFiles: gitInfo.changedFiles,
    matchedFeatures: plan.matchedFeatures,
    flags: plan.flags,
    unmappedSrcFiles: plan.unmappedSrcFiles,
    artifactBudget,
    logDir,
    steps: stepResults,
  };
  const summaryPath = path.join(logDir, "summary.json");
  fs.writeFileSync(summaryPath, JSON.stringify(summary, null, 2) + "\n", "utf8");

  if (opts.json) {
    console.log(JSON.stringify({ ...summary, summaryPath }, null, 2));
  } else {
    console.log(`\n=== agent-deck verify (${opts.mode}) [${summary.ok ? "PASS" : "FAIL"}] ===`);
    console.log(`Diff base: ${gitInfo.diffBase} (${gitInfo.changedFiles.length} file(s))`);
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
      if (s.firstError) console.log(`         first error: ${s.firstError}`);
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
  try {
    main();
  } catch (err) {
    console.error(`verify-loop failed: ${err?.message || err}`);
    process.exit(1);
  }
}
