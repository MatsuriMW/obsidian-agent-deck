import test from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  collectGitChanges,
  evaluateHostSmokeErrors,
  extractTopErrors,
  normalizeRelPath,
  parseBenchMetrics,
  parseEvalMetrics,
  parseStatusPorcelain,
  planVerification,
  pruneOldVerifyDirs,
  readArtifactBudget,
} from "../scripts/verify-loop.mjs";
import { evaluateKnipRatchet, extractKnipEntries } from "../scripts/check-dead-ratchet.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const FEATURE_MAP = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "feature-map.json"), "utf8"));

test("normalizeRelPath and parseStatusPorcelain handle leading spaces, renames, and untracked files", () => {
  assert.equal(normalizeRelPath("./src\\styles\\index.css"), "src/styles/index.css");
  const parsed = parseStatusPorcelain([
    " M src/styles/views/sidebar.css",
    "M  package.json",
    "R  src/old.js -> src/new.js",
    "R  \"docs/old -> name.md\" -> \"docs/new name.md\"",
    " M \"docs/\\344\\270\\255\\346\\226\\207 \\\"note\\\".md\"",
    "?? scripts/verify-loop.mjs",
  ].join("\n"));
  assert.equal(parsed.hasChanges, true);
  assert.equal(parsed.hasStaged, true);
  assert.deepEqual(parsed.untracked, ["scripts/verify-loop.mjs"]);
  assert.deepEqual(parsed.changed, [
    "docs/new name.md",
    "docs/中文 \"note\".md",
    "package.json",
    "scripts/verify-loop.mjs",
    "src/new.js",
    "src/styles/views/sidebar.css",
  ]);
});

test("style changes trigger lint:design, lint-rules test, and uiChanged flag", () => {
  const plan = planVerification({
    changedFiles: ["src/styles/views/sidebar.css"],
    featureMap: FEATURE_MAP,
    mode: "fast",
  });
  assert.equal(plan.flags.uiChanged, true);
  assert.equal(plan.flags.fallbackUsed, false);
  assert.ok(plan.steps.some((s) => s.id === "lint-design"));
  const unitStep = plan.steps.find((s) => s.id === "unit-tests");
  assert.ok(unitStep?.args.includes("test/lint-rules.test.mjs"));
});

test("menubar swift changes run sync -> swiftc -> swiftlint on darwin and SKIP elsewhere", () => {
  const darwinPlan = planVerification({
    changedFiles: ["src/menubar/04-views.swift"],
    featureMap: FEATURE_MAP,
    mode: "fast",
    platform: "darwin",
  });
  const ids = darwinPlan.steps.map((s) => s.id);
  const syncIdx = ids.indexOf("sync-menubar-swift");
  const swiftcIdx = ids.indexOf("swiftc-typecheck");
  const lintIdx = ids.indexOf("swiftlint");
  assert.ok(syncIdx !== -1 && swiftcIdx !== -1 && lintIdx !== -1, `missing swift steps: ${ids.join(",")}`);
  assert.ok(syncIdx < swiftcIdx && swiftcIdx < lintIdx, "swift steps must run in sync -> typecheck -> lint order");
  const unitStep = darwinPlan.steps.find((s) => s.id === "unit-tests");
  assert.ok(unitStep?.args.includes("test/menubar-ipc.test.mjs"));

  const winPlan = planVerification({
    changedFiles: ["src/menubar/04-views.swift"],
    featureMap: FEATURE_MAP,
    mode: "fast",
    platform: "win32",
  });
  const skipStep = winPlan.steps.find((s) => s.id === "menubar-swift");
  assert.ok(skipStep?.skipReason, "non-darwin must mark menubar-swift as SKIP");

  const fullDarwinPlan = planVerification({
    changedFiles: ["src/menubar/04-views.swift"],
    featureMap: FEATURE_MAP,
    mode: "full",
    platform: "darwin",
  });
  const fullIds = fullDarwinPlan.steps.map((s) => s.id);
  const fSync = fullIds.indexOf("sync-menubar-swift");
  const fSwiftc = fullIds.indexOf("swiftc-typecheck");
  const fLint = fullIds.indexOf("swiftlint");
  const fBuild = fullIds.indexOf("build");
  const fTest = fullIds.indexOf("test");
  const fDeploy = fullIds.indexOf("check-deploy");
  assert.ok(
    fSync !== -1 && fSync < fSwiftc && fSwiftc < fLint && fLint < fBuild && fBuild < fTest && fTest < fDeploy,
    `full mode must sync/verify swift before build: ${fullIds.join(",")}`,
  );
});

test("cross-host boundary files set contractGuardRequired", () => {
  for (const file of ["src/host/host-bridge.js", "src/plugin/client-bridge.js", "src/data-paths.js"]) {
    const plan = planVerification({ changedFiles: [file], featureMap: FEATURE_MAP, mode: "fast" });
    assert.equal(plan.flags.contractGuardRequired, true, file);
  }
});

test("context-core and memory scripts trigger eval", () => {
  for (const file of ["src/context-core/cli.js", "scripts/memory-query.mjs"]) {
    const plan = planVerification({ changedFiles: [file], featureMap: FEATURE_MAP, mode: "fast" });
    assert.ok(plan.steps.some((s) => s.id === "eval"), file);
  }
});

test("unmapped src file triggers Layer C fallback", () => {
  const plan = planVerification({
    changedFiles: ["src/some-new-helper.js"],
    featureMap: FEATURE_MAP,
    mode: "fast",
    hasOxlint: true,
  });
  assert.equal(plan.flags.fallbackUsed, true);
  assert.deepEqual(plan.unmappedSrcFiles, ["src/some-new-helper.js"]);
  const ids = plan.steps.map((s) => s.id);
  assert.ok(ids.includes("lint-fast"));
  assert.ok(ids.includes("lint"));
  const unitStep = plan.steps.find((s) => s.id === "unit-tests");
  assert.ok(unitStep?.args.includes("test/lint-rules.test.mjs"));
});

test("readArtifactBudget flags main.js (<300 KiB left) and styles.css (<64 KiB left)", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-budget-test-"));
  try {
    const mainMax = Math.floor(4.2 * 1024 * 1024);
    const cssMax = 512 * 1024;

    fs.writeFileSync(path.join(tmpDir, "main.js"), Buffer.alloc(mainMax - 512 * 1024));
    fs.writeFileSync(path.join(tmpDir, "styles.css"), Buffer.alloc(cssMax - 128 * 1024));
    const healthy = readArtifactBudget(tmpDir);
    assert.equal(healthy.hasBudgetWarning, false);

    fs.writeFileSync(path.join(tmpDir, "main.js"), Buffer.alloc(mainMax - 200 * 1024));
    const mainWarn = readArtifactBudget(tmpDir);
    assert.equal(mainWarn.hasBudgetWarning, true);
    assert.equal(mainWarn.artifacts.find((a) => a.file === "main.js").warn, true);
    assert.equal(mainWarn.artifacts.find((a) => a.file === "styles.css").warn, false);

    fs.writeFileSync(path.join(tmpDir, "main.js"), Buffer.alloc(mainMax - 512 * 1024));
    fs.writeFileSync(path.join(tmpDir, "styles.css"), Buffer.alloc(cssMax - 32 * 1024));
    const cssWarn = readArtifactBudget(tmpDir);
    assert.equal(cssWarn.hasBudgetWarning, true);
    assert.equal(cssWarn.artifacts.find((a) => a.file === "main.js").warn, false);
    assert.equal(cssWarn.artifacts.find((a) => a.file === "styles.css").warn, true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("full mode excludes duplicate lint:design and skips host-smoke when env is unset", () => {
  const fullPlan = planVerification({
    changedFiles: ["src/styles/views/sidebar.css"],
    featureMap: FEATURE_MAP,
    mode: "full",
    env: {},
  });
  const ids = fullPlan.steps.map((s) => s.id);
  assert.ok(!ids.includes("lint-design"), "full mode must not duplicate lint:design");
  for (const required of ["lint", "verify-models", "build", "test", "eval", "check-deploy", "git-diff-check"]) {
    assert.ok(ids.includes(required), `missing ${required}`);
  }
  const smoke = fullPlan.steps.find((s) => s.id === "host-smoke");
  assert.ok(smoke?.skipReason?.includes("AGENT_DECK_SANDBOX_VAULT not set"));

  const fastSmokePlan = planVerification({
    changedFiles: ["src/ui/views/dashboard.js"],
    featureMap: FEATURE_MAP,
    mode: "fast",
    hostSmoke: true,
    env: {},
  });
  const fastSmoke = fastSmokePlan.steps.find((s) => s.id === "host-smoke");
  assert.ok(fastSmoke?.skipReason?.includes("AGENT_DECK_SANDBOX_VAULT not set"));
});

test("mixed commit triggers Layer C fallback and dirtyOnDefaultBranch flags main", () => {
  const mixed = planVerification({
    changedFiles: ["src/styles/views/sidebar.css", "src/some-new-helper.js"],
    featureMap: FEATURE_MAP,
    mode: "fast",
    branch: "chore/harden-verify-loop-v2",
    hasWorktreeChanges: true,
  });
  assert.equal(mixed.flags.dirtyOnDefaultBranch, false);
  assert.equal(mixed.flags.fallbackUsed, true);
  assert.deepEqual(mixed.unmappedSrcFiles, ["src/some-new-helper.js"]);
  assert.ok(mixed.steps.some((s) => s.id === "lint"));

  const dirtyMain = planVerification({
    changedFiles: ["src/styles/views/sidebar.css"],
    featureMap: FEATURE_MAP,
    mode: "fast",
    branch: "main",
    hasWorktreeChanges: true,
  });
  assert.equal(dirtyMain.flags.dirtyOnDefaultBranch, true);
});

test("extractTopErrors strips ANSI and filters npm wrapper noise", () => {
  const esc = String.fromCharCode(27);
  const sample = [
    "npm error code 1",
    "npm error Lifecycle script `test` failed",
    "ELIFECYCLE Command failed with exit code 1.",
    `${esc}[31m✖${esc}[0m failing test foo`,
    "src/foo.js:12:4: error: bad import",
  ].join("\n");
  const errors = extractTopErrors(sample);
  assert.equal(errors.length, 2);
  assert.ok(errors[0].includes("failing test foo"));
  assert.ok(!errors[0].includes(esc));
  assert.ok(errors[1].includes("src/foo.js:12:4: error: bad import"));
});

test("pruneOldVerifyDirs keeps only the newest directories", () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-prune-test-"));
  try {
    for (let i = 0; i < 5; i += 1) {
      const dir = path.join(tmpDir, `agent-deck-verify-run-${i}`);
      fs.mkdirSync(dir);
      const t = 1_700_000_000 + i * 10;
      fs.utimesSync(dir, t, t);
    }
    const removed = pruneOldVerifyDirs(tmpDir, 2);
    assert.equal(removed, 3);
    assert.deepEqual(
      fs.readdirSync(tmpDir).sort(),
      ["agent-deck-verify-run-3", "agent-deck-verify-run-4"],
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("collectGitChanges unions branch diff and dirty worktree on feature branches", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ad-git-union-"));
  try {
    const git = (...args) => {
      const res = spawnSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true });
      assert.equal(res.status, 0, `git ${args.join(" ")} failed: ${res.stderr || res.stdout}`);
    };
    git("init", "-b", "main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test");
    fs.writeFileSync(path.join(repo, "README.md"), "base\n", "utf8");
    git("add", "README.md");
    git("commit", "-m", "base");

    git("checkout", "-b", "feat/x");
    fs.mkdirSync(path.join(repo, "src"), { recursive: true });
    fs.writeFileSync(path.join(repo, "src", "a.js"), "export const a = 1;\n", "utf8");
    git("add", "src/a.js");
    git("commit", "-m", "add a");

    fs.writeFileSync(path.join(repo, "README.md"), "dirty\n", "utf8");

    const unionInfo = collectGitChanges(repo, null);
    assert.equal(unionInfo.diffBase, "main...HEAD+worktree");
    assert.equal(unionInfo.hasWorktreeChanges, true);
    assert.deepEqual(unionInfo.changedFiles, ["README.md", "src/a.js"]);

    const wtInfo = collectGitChanges(repo, null, { worktreeOnly: true });
    assert.equal(wtInfo.diffBase, "HEAD+worktree");
    assert.deepEqual(wtInfo.changedFiles, ["README.md"]);

    assert.throws(
      () => collectGitChanges(repo, "nonexistent-ref"),
      /git diff nonexistent-ref\.\.\.HEAD failed/,
    );

    git("checkout", "--", "README.md");
    git("checkout", "main");
    const cleanDefault = collectGitChanges(repo, null);
    assert.equal(cleanDefault.diffBase, "HEAD");
    assert.deepEqual(cleanDefault.changedFiles, []);
  } finally {
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("parseEvalMetrics extracts key eval metrics and ignores npm banner", () => {
  const sample = [
    "> obsidian-agent-deck@1.27.7 eval",
    "> node scripts/eval-context.mjs",
    "",
    JSON.stringify({
      ok: true,
      memory: { cases: 16, recall: 1, precision: 0.94, privacyLeaks: 0 },
      harness: { passed: 3, total: 3 },
      scale: { p50Ms: 1.33, p95Ms: 1.87, recall: 1 },
      evidence: { passed: 8, total: 8 },
      orthogonal: { passed: 8, total: 8 },
    }, null, 2),
  ].join("\n");
  const metrics = parseEvalMetrics(sample);
  assert.ok(metrics);
  assert.equal(metrics.ok, true);
  assert.equal(metrics.memoryCases, 16);
  assert.equal(metrics.memoryRecall, 1);
  assert.equal(metrics.memoryPrecision, 0.94);
  assert.equal(metrics.scaleP95Ms, 1.87);
  assert.equal(metrics.evidencePassed, 8);
  assert.equal(metrics.orthogonalTotal, 8);

  assert.equal(parseEvalMetrics("not json output"), null);
  assert.equal(parseEvalMetrics("{broken"), null);
});

test("host-smoke includes install and syntax check when sandbox vault exists", () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "ad-sandbox-vault-"));
  try {
    const plan = planVerification({
      changedFiles: ["src/ui/views/dashboard.js"],
      featureMap: FEATURE_MAP,
      mode: "fast",
      hostSmoke: true,
      env: { AGENT_DECK_SANDBOX_VAULT: sandbox },
      existsSync: fs.existsSync,
    });
    const ids = plan.steps.map((s) => s.id);
    assert.ok(ids.includes("host-smoke-install"));
    assert.ok(ids.includes("host-smoke-syntax"));
    assert.ok(ids.indexOf("host-smoke-install") < ids.indexOf("host-smoke-syntax"));
    const reloadSkip = plan.steps.find((s) => s.id === "host-smoke-reload");
    assert.ok(reloadSkip?.skipReason?.includes("AGENT_DECK_SANDBOX_VAULT_NAME not set"));

    const noCliPlan = planVerification({
      changedFiles: ["src/ui/views/dashboard.js"],
      featureMap: FEATURE_MAP,
      mode: "fast",
      hostSmoke: true,
      env: { AGENT_DECK_SANDBOX_VAULT: sandbox, AGENT_DECK_SANDBOX_VAULT_NAME: "Sandbox" },
      existsSync: fs.existsSync,
      hasObsidianCli: false,
    });
    const cliSkip = noCliPlan.steps.find((s) => s.id === "host-smoke-reload");
    assert.ok(cliSkip?.skipReason?.includes("obsidian CLI not found"));
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }
});

test("CI verify job blocking npm commands stay in exact parity with verify-loop full mode", () => {
  const ci = fs.readFileSync(path.join(ROOT, ".github", "workflows", "ci.yml"), "utf8").replace(/\r\n/g, "\n");
  const verifySection = ci.split(/\n  verify:\n/)[1]?.split(/\n  [a-z0-9_-]+:\n/)[0] || "";
  assert.ok(verifySection.length > 0, "missing verify job in .github/workflows/ci.yml");

  const ciCommands = [];
  for (const stepBlock of verifySection.split(/\n      - name:/).slice(1)) {
    if (/continue-on-error:\s*true/.test(stepBlock)) continue;
    for (const match of stepBlock.matchAll(/run:\s*(npm (?:run [\w:-]+|test))\b/g)) {
      ciCommands.push(match[1]);
    }
  }

  const fullPlan = planVerification({
    changedFiles: ["README.md"],
    featureMap: FEATURE_MAP,
    mode: "full",
    env: {},
  });
  // perf benchmarks suffer shared CI runner jitter; bench:jsonl runs in nightly-fuzz.yml and local verify:full.
  const planNpmCommands = fullPlan.steps
    .filter((s) => (s.cmd === "npm" || s.cmd === "npm.cmd") && s.id !== "bench-jsonl")
    .map((s) => `npm ${s.args.join(" ")}`);

  assert.deepEqual(planNpmCommands, ciCommands);
});

test("extractTopErrors skips failing-tests header and promotes test-at location lines", () => {
  const errors = extractTopErrors([
    "✖ failing tests:",
    "test at test/project-folders.test.mjs:17:1",
    "AssertionError [ERR_ASSERTION]: Expected values to be strictly equal",
  ].join("\n"));
  assert.equal(errors.some((e) => /^✖ failing tests:?$/i.test(e)), false);
  assert.ok(errors.some((e) => e.includes("test at test/project-folders.test.mjs:17:1")));
  assert.ok(errors.some((e) => e.includes("AssertionError")));
});

test("locales, platform, local-state-db, and data-paths route to exact regression suites", () => {
  const locPlan = planVerification({ changedFiles: ["src/locales/en/settings.js"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.equal(locPlan.flags.fallbackUsed, false);
  assert.ok(locPlan.steps.some((s) => s.id === "lint"));
  assert.ok(locPlan.steps.find((s) => s.id === "unit-tests")?.args.includes("test/i18n.test.mjs"));

  const platPlan = planVerification({ changedFiles: ["src/infra/platform.js"], featureMap: FEATURE_MAP, mode: "fast" });
  const platSuites = platPlan.steps.find((s) => s.id === "unit-tests")?.args || [];
  for (const s of ["test/windows-compat.test.mjs", "test/platform-and-bridge.test.mjs", "test/path-layer-properties.test.mjs", "test/project-folders.test.mjs", "test/fast-check-properties.test.mjs"]) {
    assert.ok(platSuites.includes(s), `missing ${s}`);
  }

  const dbPlan = planVerification({ changedFiles: ["src/tracking/local-state-db.js"], featureMap: FEATURE_MAP, mode: "fast" });
  const dbSuites = dbPlan.steps.find((s) => s.id === "unit-tests")?.args || [];
  assert.ok(dbSuites.includes("test/local-state-db.test.mjs"));
  assert.ok(dbSuites.includes("test/windows-compat.test.mjs"));

  const dataPlan = planVerification({ changedFiles: ["src/data-paths.js"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.ok(dataPlan.steps.find((s) => s.id === "unit-tests")?.args.includes("test/shared-memory-publish.test.mjs"));
});

test("JSONL fuzz, fast-check properties, and bench-jsonl routing plus parseBenchMetrics", () => {
  for (const file of ["src/adapters/claude-jsonl.js", "src/adapters/codex-jsonl.js", "src/adapters/jsonl-ingestor-core.js", "src/adapters/transcript-usage-core.js"]) {
    const plan = planVerification({ changedFiles: [file], featureMap: FEATURE_MAP, mode: "fast" });
    assert.ok(plan.steps.find((s) => s.id === "unit-tests")?.args.includes("test/jsonl-ingestor-fuzz.test.mjs"), `missing fuzz suite for ${file}`);
  }

  for (const file of ["src/infra/platform.js", "src/context-core/fts-index.js", "src/core/memory-query-core.js", "src/notes/updates.js"]) {
    const plan = planVerification({ changedFiles: [file], featureMap: FEATURE_MAP, mode: "fast" });
    assert.ok(plan.steps.find((s) => s.id === "unit-tests")?.args.includes("test/fast-check-properties.test.mjs"), `missing fast-check suite for ${file}`);
  }

  const benchScriptPlan = planVerification({ changedFiles: ["scripts/bench-jsonl-search.mjs"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.ok(benchScriptPlan.steps.some((s) => s.id === "lint-eslint"));
  assert.ok(benchScriptPlan.steps.find((s) => s.id === "unit-tests")?.args.includes("test/jsonl-ingestor-fuzz.test.mjs"));
  assert.deepEqual(
    benchScriptPlan.steps.find((s) => s.id === "bench-jsonl")?.args,
    ["run", "bench:jsonl", "--", "--runs=3", "--warmup=1"],
  );

  const fastBench = planVerification({ changedFiles: ["README.md"], featureMap: FEATURE_MAP, mode: "fast", bench: true });
  assert.ok(fastBench.steps.some((s) => s.id === "bench-jsonl"));

  const fullDefault = planVerification({ changedFiles: ["README.md"], featureMap: FEATURE_MAP, mode: "full", env: {} });
  const fullIds = fullDefault.steps.map((s) => s.id);
  assert.ok(fullIds.includes("bench-jsonl"));
  assert.ok(fullIds.indexOf("eval") < fullIds.indexOf("bench-jsonl"));

  const fullSkipped = planVerification({ changedFiles: ["README.md"], featureMap: FEATURE_MAP, mode: "full", skipBench: true, env: {} });
  assert.ok(!fullSkipped.steps.some((s) => s.id === "bench-jsonl"));

  const humanOut = [
    "> obsidian-agent-deck@1.27.10 bench:jsonl",
    "ingestClaudeLine           median=   5.07ms  p95=   6.07ms  iqr=  0.71ms  201183.43 lines/s (1020)",
    "ingestCodexLine            median=   5.65ms  p95=   6.42ms  iqr=  0.52ms  361061.95 lines/s (2040)",
    "syncFtsCold                median=     31ms  p95=  32.02ms  iqr=   0.7ms  9419.35 docs/s (292)",
    "searchFtsIndex             median=   4.49ms  p95=   4.76ms  iqr=  0.22ms  1559.02 queries/s (7)",
    "Work Equivalence: claude=20s/913800tok/500p  privacyLeaks=0",
    "  [PASS] Q1_why_not_zero: ok",
    "  [PASS] Q2_did_it_break: ok",
    "  [PASS] Q3_stability: ok",
    "  [PASS] Q4_interference: ok",
    "  [PASS] Q5_right_work: ok",
    "  [PASS] Q6_limits_and_bottlenecks: ok",
    "  [PASS] Q7_scale_caveat: ok",
  ].join("\n");
  assert.deepEqual(parseBenchMetrics(humanOut), {
    allPassed: true,
    privacyLeaks: 0,
    ingestClaudeLineMs: 5.07,
    ingestCodexLineMs: 5.65,
    syncFtsColdMs: 31,
    searchFtsIndexMs: 4.49,
    contextBriefColdMs: null,
    contextBriefHotMs: null,
    loadMemoriesCacheHitMs: null,
  });

  const jsonOut = JSON.stringify({
    errors: 0,
    checklist: { ok: true },
    workEquivalence: { privacyLeaks: 0 },
    stages: {
      ingestClaudeLine: { stats: { median: 4.2 } },
      ingestCodexLine: { stats: { median: 5.1 } },
      syncFtsCold: { stats: { median: 29.4 } },
      searchFtsIndex: { stats: { median: 3.8 } },
    },
  });
  assert.deepEqual(parseBenchMetrics(jsonOut), {
    allPassed: true,
    privacyLeaks: 0,
    ingestClaudeLineMs: 4.2,
    ingestCodexLineMs: 5.1,
    syncFtsColdMs: 29.4,
    searchFtsIndexMs: 3.8,
    contextBriefColdMs: null,
    contextBriefHotMs: null,
    loadMemoriesCacheHitMs: null,
  });
  assert.equal(parseBenchMetrics("unrelated text"), null);
});

test("collectGitChanges strips inherited GIT_DIR pollution", () => {
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "ad-git-env-"));
  const prevGitDir = process.env.GIT_DIR;
  try {
    const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !k.startsWith("GIT_")));
    const res = spawnSync("git", ["init", "-b", "main"], { cwd: repo, env: cleanEnv, encoding: "utf8", windowsHide: true });
    assert.equal(res.status, 0);
    spawnSync("git", ["config", "user.email", "test@example.com"], { cwd: repo, env: cleanEnv, windowsHide: true });
    spawnSync("git", ["config", "user.name", "Test"], { cwd: repo, env: cleanEnv, windowsHide: true });
    spawnSync("git", ["commit", "--allow-empty", "-m", "init"], { cwd: repo, env: cleanEnv, windowsHide: true });
    process.env.GIT_DIR = "/nonexistent-git-dir";
    const info = collectGitChanges(repo, null);
    assert.equal(info.branch, "main");
  } finally {
    if (prevGitDir === undefined) delete process.env.GIT_DIR;
    else process.env.GIT_DIR = prevGitDir;
    fs.rmSync(repo, { recursive: true, force: true });
  }
});

test("host-smoke clears prior errors, checks dev:errors output, and fails on captured errors", () => {
  const sandbox = fs.mkdtempSync(path.join(os.tmpdir(), "ad-sandbox-cli-"));
  try {
    const plan = planVerification({
      changedFiles: ["src/ui/views/dashboard.js"],
      featureMap: FEATURE_MAP,
      mode: "fast",
      hostSmoke: true,
      hasObsidianCli: true,
      env: { AGENT_DECK_SANDBOX_VAULT: sandbox, AGENT_DECK_SANDBOX_VAULT_NAME: "demo-vault" },
      existsSync: fs.existsSync,
    });
    const ids = plan.steps.map((s) => s.id);
    const iInstall = ids.indexOf("host-smoke-install");
    const iSyntax = ids.indexOf("host-smoke-syntax");
    const iClear = ids.indexOf("host-smoke-clear-errors");
    const iReload = ids.indexOf("host-smoke-reload");
    const iErrors = ids.indexOf("host-smoke-errors");
    assert.ok(
      iInstall !== -1 && iInstall < iSyntax && iSyntax < iClear && iClear < iReload && iReload < iErrors,
      `bad host-smoke order: ${ids.join(",")}`,
    );
  } finally {
    fs.rmSync(sandbox, { recursive: true, force: true });
  }

  assert.deepEqual(evaluateHostSmokeErrors(""), { ok: true, errors: [] });
  assert.deepEqual(evaluateHostSmokeErrors("No errors captured.\n"), { ok: true, errors: [] });
  const esc = String.fromCharCode(27);
  assert.deepEqual(evaluateHostSmokeErrors(`${esc}[32mNo errors captured.${esc}[0m\n`), { ok: true, errors: [] });
  const errCheck = evaluateHostSmokeErrors("00:50:47 Uncaught TypeError: boom\n  at foo (main.js:1:2)\n");
  assert.equal(errCheck.ok, false);
  assert.equal(errCheck.errors.length, 2);
  assert.match(errCheck.errors[0], /Uncaught TypeError: boom/);
});

test("runtime hardening files route cleanly and test file edits trigger lint-arch", () => {
  for (const file of ["src/security.js", "src/delegation/cli-env.js", "src/delegation/agent-binaries.js", "src/llm.js"]) {
    const plan = planVerification({ changedFiles: [file], featureMap: FEATURE_MAP, mode: "fast" });
    assert.equal(plan.flags.fallbackUsed, false, `${file} should be mapped in feature-map.json`);
    const suites = plan.steps.find((s) => s.id === "unit-tests")?.args || [];
    for (const req of ["test/runtime-hardening.test.mjs", "test/security-audit.test.mjs", "test/llm.test.mjs"]) {
      assert.ok(suites.includes(req), `${file} missing ${req}`);
    }
  }
  for (const file of ["src/delegation/runners.js", "src/delegation/acp-runner.js"]) {
    const plan = planVerification({ changedFiles: [file], featureMap: FEATURE_MAP, mode: "fast" });
    assert.equal(plan.flags.fallbackUsed, false, `${file} should be mapped in feature-map.json`);
    const suites = plan.steps.find((s) => s.id === "unit-tests")?.args || [];
    assert.ok(suites.includes("test/runtime-hardening.test.mjs"), `${file} missing runtime-hardening.test.mjs`);
  }
  const testOnly = planVerification({ changedFiles: ["test/runtime-hardening.test.mjs"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.ok(testOnly.steps.some((s) => s.id === "lint-arch"), "test/*.test.mjs edits must trigger lint-arch");
  assert.ok(testOnly.steps.find((s) => s.id === "unit-tests")?.args.includes("test/runtime-hardening.test.mjs"));
  const lintSubmodule = planVerification({
    changedFiles: ["scripts/lint-arch/path-and-import-graph.mjs"],
    featureMap: FEATURE_MAP,
    mode: "fast",
  });
  assert.ok(lintSubmodule.steps.some((s) => s.id === "lint"), "scripts/lint-arch/*.mjs edits must trigger full lint");
  const lintSuites = lintSubmodule.steps.find((s) => s.id === "unit-tests")?.args || [];
  assert.ok(lintSuites.includes("test/lint-rules.test.mjs"), "scripts/lint-arch/*.mjs must trigger test/lint-rules.test.mjs");
  assert.ok(lintSuites.includes("test/lint-properties-and-proofs.test.mjs"), "scripts/lint-arch/*.mjs must trigger test/lint-properties-and-proofs.test.mjs");

  const verifySubmodule = planVerification({
    changedFiles: ["scripts/verify-loop/planner.mjs"],
    featureMap: FEATURE_MAP,
    mode: "fast",
  });
  assert.ok(verifySubmodule.steps.some((s) => s.id === "lint-eslint"), "scripts/verify-loop/*.mjs edits must trigger eslint");
  assert.ok(verifySubmodule.steps.some((s) => s.id === "lint-arch"), "scripts/verify-loop/*.mjs edits must trigger lint-arch");
  assert.ok(verifySubmodule.steps.find((s) => s.id === "unit-tests")?.args.includes("test/verify-loop.test.mjs"));

  const designSubmodule = planVerification({
    changedFiles: ["scripts/lint-design/css-rules.mjs"],
    featureMap: FEATURE_MAP,
    mode: "fast",
  });
  assert.ok(designSubmodule.steps.some((s) => s.id === "lint"), "scripts/lint-design/*.mjs edits must trigger full lint");
  const designSuites = designSubmodule.steps.find((s) => s.id === "unit-tests")?.args || [];
  assert.ok(designSuites.includes("test/lint-rules.test.mjs"));
  assert.ok(designSuites.includes("test/lint-properties-and-proofs.test.mjs"));

  const benchSubmodule = planVerification({
    changedFiles: ["scripts/bench-jsonl-search/runners.mjs"],
    featureMap: FEATURE_MAP,
    mode: "fast",
  });
  assert.ok(benchSubmodule.steps.some((s) => s.id === "lint-eslint"), "scripts/bench-jsonl-search/*.mjs edits must trigger eslint");
  assert.ok(benchSubmodule.steps.some((s) => s.id === "bench-jsonl"), "scripts/bench-jsonl-search/*.mjs edits must trigger bench-jsonl");
  assert.ok(benchSubmodule.steps.find((s) => s.id === "unit-tests")?.args.includes("test/jsonl-ingestor-fuzz.test.mjs"));

  const evalSubmodule = planVerification({
    changedFiles: ["scripts/eval-context/evidence-and-mcp.mjs"],
    featureMap: FEATURE_MAP,
    mode: "fast",
  });
  assert.ok(evalSubmodule.steps.some((s) => s.id === "lint-eslint"), "scripts/eval-context/*.mjs edits must trigger eslint");
  assert.ok(evalSubmodule.steps.some((s) => s.id === "eval"), "scripts/eval-context/*.mjs edits must trigger eval");
});

test("knip dead-export ratchet detects new exports, allows baseline, and reports resolved items", () => {
  const baseline = extractKnipEntries({
    files: ["src/old-unused.js"],
    issues: [{ file: "src/foo.js", exports: [{ name: "legacyFn", line: 10 }] }],
  }).map((e) => e.key);

  const same = evaluateKnipRatchet({
    files: ["src/old-unused.js"],
    issues: [{ file: "src/foo.js", exports: [{ name: "legacyFn", line: 12 }] }],
  }, baseline);
  assert.equal(same.ok, true);
  assert.equal(same.added.length, 0);
  assert.equal(same.resolved.length, 0);

  const regressed = evaluateKnipRatchet({
    files: ["src/old-unused.js"],
    issues: [{ file: "src/foo.js", exports: [{ name: "legacyFn", line: 10 }, { name: "newDead", line: 42 }] }],
  }, baseline);
  assert.equal(regressed.ok, false);
  assert.deepEqual(regressed.added.map((e) => e.name), ["newDead"]);

  const tightened = evaluateKnipRatchet({ files: [], issues: [] }, baseline);
  assert.equal(tightened.ok, true);
  assert.equal(tightened.resolved.length, 2);

  const fullJs = planVerification({ changedFiles: ["src/llm.js"], featureMap: FEATURE_MAP, mode: "full", env: {} });
  const deadJs = fullJs.steps.find((s) => s.id === "dead-exports");
  assert.equal(deadJs?.cmd, "node");
  assert.equal(deadJs?.skipReason, null);

  const fullDoc = planVerification({ changedFiles: ["README.md"], featureMap: FEATURE_MAP, mode: "full", env: {} });
  const deadDoc = fullDoc.steps.find((s) => s.id === "dead-exports");
  assert.ok(deadDoc?.skipReason, "doc-only change skips knip ratchet");

  const fullSkip = planVerification({ changedFiles: ["src/llm.js"], featureMap: FEATURE_MAP, mode: "full", skipDead: true, env: {} });
  assert.equal(fullSkip.steps.some((s) => s.id === "dead-exports"), false);

  const fullNoLocalKnip = planVerification({ changedFiles: ["src/llm.js"], featureMap: FEATURE_MAP, mode: "full", hasLocalKnip: false, env: {} });
  const deadNoLocal = fullNoLocalKnip.steps.find((s) => s.id === "dead-exports");
  assert.equal(deadNoLocal?.cmd, "noop");
  assert.match(deadNoLocal?.skipReason || "", /local knip not installed/i);
});

test("fast mode routes package-lock.json, knip baseline/ratchet, and check-deploy", () => {
  const lockPlan = planVerification({ changedFiles: ["package-lock.json"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.ok(lockPlan.steps.some((s) => s.id === "lint-arch"), "package-lock.json must trigger lint-arch");

  const deadPlan = planVerification({ changedFiles: ["scripts/knip-baseline.json"], featureMap: FEATURE_MAP, mode: "fast", hasLocalKnip: true });
  assert.ok(deadPlan.steps.some((s) => s.id === "dead-exports" && s.cmd === "node"));
  assert.equal(deadPlan.steps.some((s) => s.id === "lint-eslint"), false, "JSON baseline change should not trigger eslint");
  assert.ok(deadPlan.steps.find((s) => s.id === "unit-tests")?.args.includes("test/verify-loop.test.mjs"));

  const deadNoKnip = planVerification({ changedFiles: ["scripts/check-dead-ratchet.mjs"], featureMap: FEATURE_MAP, mode: "fast", hasLocalKnip: false });
  assert.ok(deadNoKnip.steps.some((s) => s.id === "lint-eslint"), "check-dead-ratchet.mjs must trigger eslint");
  assert.equal(deadNoKnip.steps.find((s) => s.id === "dead-exports")?.cmd, "noop");

  const deployPlan = planVerification({ changedFiles: ["scripts/check-deploy.mjs"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.ok(deployPlan.steps.some((s) => s.id === "lint-eslint"));
  assert.ok(deployPlan.steps.some((s) => s.id === "check-deploy"));

  const ctxPlan = planVerification({ changedFiles: ["src/context-core/mcp.js"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.ok(ctxPlan.steps.find((s) => s.id === "unit-tests")?.args.includes("test/context-protocol-properties.test.mjs"));
  assert.ok(ctxPlan.steps.some((s) => s.id === "eval"));

  const evalParsed = parseEvalMetrics(JSON.stringify({
    ok: true,
    memory: { cases: 1, recall: 1, precision: 1, privacyLeaks: 0 },
    mcpV2: { ok: true, tokenSavingsRatio: 0.197 },
  }));
  assert.equal(evalParsed?.mcpV2Ok, true);
  assert.equal(evalParsed?.mcpV2TokenSavings, 0.197);

  const benchText = [
    "ingestClaudeLine           median=   5.10ms  p95= 6.0ms  iqr= 0.5ms",
    "contextBriefCold           median=   5.80ms  p95= 6.1ms  iqr= 0.2ms",
    "contextBriefHot            median=   4.20ms  p95= 4.5ms  iqr= 0.1ms",
    "loadMemoriesCacheHit       median=   2.40ms  p95= 2.8ms  iqr= 0.2ms",
    "Work Equivalence: privacyLeaks=0",
    "  [PASS] Q1_a",
    "  [PASS] Q2_b",
    "  [PASS] Q3_c",
    "  [PASS] Q4_d",
    "  [PASS] Q5_e",
    "  [PASS] Q6_f",
    "  [PASS] Q7_g",
  ].join("\n");
  const benchParsed = parseBenchMetrics(benchText);
  assert.equal(benchParsed?.contextBriefColdMs, 5.8);
  assert.equal(benchParsed?.contextBriefHotMs, 4.2);
  assert.equal(benchParsed?.loadMemoriesCacheHitMs, 2.4);
});

test("fast mode routes multi-device sync, session-paths, journal core, tsconfig, and doc navigation", () => {
  const syncPlan = planVerification({ changedFiles: ["src/plugin/persistence.js", "src/tracking/usage-store.js"], featureMap: FEATURE_MAP, mode: "fast" });
  const syncSuites = syncPlan.steps.find((s) => s.id === "unit-tests")?.args || [];
  assert.ok(syncSuites.includes("test/multi-device-sync.test.mjs"));
  assert.ok(syncSuites.includes("test/fast-check-properties.test.mjs"));
  assert.equal(syncPlan.flags.fallbackUsed, false);

  const spPlan = planVerification({ changedFiles: ["src/host/session-paths.js"], featureMap: FEATURE_MAP, mode: "fast" });
  const spSuites = spPlan.steps.find((s) => s.id === "unit-tests")?.args || [];
  assert.ok(spSuites.includes("test/project-folders.test.mjs"));
  assert.ok(spSuites.includes("test/path-layer-properties.test.mjs"));

  const jcPlan = planVerification({ changedFiles: ["src/journal/core.js", "src/journal/ordering.js"], featureMap: FEATURE_MAP, mode: "fast" });
  const jcSuites = jcPlan.steps.find((s) => s.id === "unit-tests")?.args || [];
  assert.ok(jcSuites.includes("test/autolog.test.mjs"));
  assert.ok(jcSuites.includes("test/organize-journal.test.mjs"));
  assert.ok(jcSuites.includes("test/fast-check-properties.test.mjs"));

  const tsPlan = planVerification({ changedFiles: ["tsconfig.json"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.ok(tsPlan.steps.some((s) => s.id === "lint"));

  for (const doc of ["docs/README.md", "docs/task-workflow.zh-CN.md", "docs/feature-map.json"]) {
    const docPlan = planVerification({ changedFiles: [doc], featureMap: FEATURE_MAP, mode: "fast" });
    assert.ok(docPlan.steps.some((s) => s.id === "lint-arch"), doc);
  }
});

test("project-task-board time-axis files route precisely without SHALLOW_DIRS cross-feature over-matching", () => {
  const boardFiles = [
    "src/core/attention-time-axis.js",
    "src/core/board-search-matcher.js",
    "src/core/task-timestamp-policy.js",
    "src/host/project-timeline-collector.js",
    "src/projects/attention-model.js",
    "src/projects/task-index.js",
    "src/projects/task-model.js",
    "src/ui/attention-ruler/attention-ruler.js",
    "src/ui/attention-ruler/ruler-header-controls.js",
    "src/ui/attention-ruler/ruler-time-axis-view.js",
    "src/ui/project-board/project-board-ruler-bridge.js",
    "src/ui/project-board/project-board-search-bar.js",
    "src/ui/project-board/project-task-board.js",
  ];
  for (const file of boardFiles) {
    const plan = planVerification({ changedFiles: [file], featureMap: FEATURE_MAP, mode: "fast" });
    assert.equal(plan.flags.fallbackUsed, false, `${file} must route without fallback`);
    assert.deepEqual(plan.matchedFeatures, ["project-task-board"], `${file} must match only project-task-board`);
    const suites = plan.steps.find((s) => s.id === "unit-tests")?.args || [];
    for (const req of [
      "test/attention-time-axis.test.mjs",
      "test/board-search-matcher.test.mjs",
      "test/project-task-board.test.mjs",
      "test/project-task-index.test.mjs",
    ]) {
      assert.ok(suites.includes(req), `${file} missing ${req}`);
    }
    if (file.startsWith("src/host/")) assert.equal(plan.flags.contractGuardRequired, true, file);
    if (file.startsWith("src/ui/")) assert.equal(plan.flags.uiChanged, true, file);
  }

  // Sibling files inside shared namespace dirs (src/core, src/ui, src/host, src/infra) must NOT over-match project-task-board
  const onboardingPlan = planVerification({ changedFiles: ["src/core/onboarding-model.js"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.deepEqual(onboardingPlan.matchedFeatures, ["adaptive-onboarding"]);

  const hostBridgePlan = planVerification({ changedFiles: ["src/host/host-bridge.js"], featureMap: FEATURE_MAP, mode: "fast" });
  assert.deepEqual(hostBridgePlan.matchedFeatures, ["cross-host-oj-bridge"]);

  for (const unmappedSibling of ["src/core/outline.js", "src/ui/icons.js", "src/ui/views/dashboard.js", "src/infra/sqlite.js"]) {
    const plan = planVerification({ changedFiles: [unmappedSibling], featureMap: FEATURE_MAP, mode: "fast" });
    assert.deepEqual(plan.matchedFeatures, [], `${unmappedSibling} must not falsely match sibling features`);
    assert.equal(plan.flags.fallbackUsed, true, `${unmappedSibling} should cleanly hit Layer C fallback`);
  }
});
