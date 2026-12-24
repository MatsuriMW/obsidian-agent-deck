import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  normalizeRelPath,
  parseStatusPorcelain,
  planVerification,
  readArtifactBudget,
} from "../scripts/verify-loop.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const FEATURE_MAP = JSON.parse(fs.readFileSync(path.join(ROOT, "docs", "feature-map.json"), "utf8"));

test("normalizeRelPath and parseStatusPorcelain handle leading spaces, renames, and untracked files", () => {
  assert.equal(normalizeRelPath("./src\\styles\\index.css"), "src/styles/index.css");
  const parsed = parseStatusPorcelain([
    " M src/styles/views/sidebar.css",
    "M  package.json",
    "R  src/old.js -> src/new.js",
    "?? scripts/verify-loop.mjs",
  ].join("\n"));
  assert.equal(parsed.hasChanges, true);
  assert.equal(parsed.hasStaged, true);
  assert.deepEqual(parsed.untracked, ["scripts/verify-loop.mjs"]);
  assert.deepEqual(parsed.changed, [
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
});

test("cross-host boundary files set contractGuardRequired", () => {
  for (const file of ["src/host/host-bridge.js", "src/client-bridge.js", "src/data-paths.js"]) {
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
