import fs from "node:fs";
import path from "node:path";

import { DEFAULT_BRANCHES, normalizeRelPath } from "./git-and-paths.mjs";

const SHALLOW_DIRS = new Set([".", "src", "src/core", "src/ui", "src/host", "src/infra", "src/projects", "src/memory", "src/notes", "src/journal", "src/delegation", "src/tracking", "src/plugin", "scripts", "test", "docs"]);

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
  const deployedMain = path.join(path.resolve(vaultPath), ".obsidian", "plugins", "agent-deck", "main.js");
  steps.push(
    makeStep("host-smoke-install", "node scripts/install.mjs <sandbox>", "node", ["scripts/install.mjs", vaultPath]),
    makeStep("host-smoke-syntax", "node --check <sandbox>/main.js", "node", ["--check", deployedMain]),
  );
  if (vaultName && hasObsidianCli) {
    steps.push(
      makeStep("host-smoke-clear-errors", "obsidian dev:errors clear", "obsidian", [`vault=${vaultName}`, "dev:errors", "clear"]),
      makeStep("host-smoke-reload", "obsidian plugin:reload id=agent-deck", "obsidian", [`vault=${vaultName}`, "plugin:reload", "id=agent-deck"]),
      makeStep("host-smoke-errors", "obsidian dev:errors", "obsidian", [`vault=${vaultName}`, "dev:errors"]),
    );
  } else {
    const reason = !vaultName
      ? "host-smoke-reload: AGENT_DECK_SANDBOX_VAULT_NAME not set"
      : "host-smoke-reload: obsidian CLI not found";
    steps.push(
      makeStep("host-smoke-reload", "obsidian plugin:reload id=agent-deck", "noop", [], {
        skipReason: reason,
      }),
    );
  }
}

export function planVerification({
  changedFiles = [],
  featureMap = null,
  mode = "fast",
  platform = process.platform,
  hostSmoke = false,
  bench = false,
  skipBench = false,
  skipDead = false,
  hasStaged = false,
  hasOxlint = false,
  env = process.env,
  existsSync = fs.existsSync,
  hasObsidianCli = false,
  hasLocalKnip = true,
  branch = null,
  hasWorktreeChanges = false,
} = {}) {
  const normalizedFiles = [...new Set(changedFiles.map(normalizeRelPath).filter(Boolean))].sort();
  const matchedFeatures = [];
  const testSuites = new Set();
  const flags = {
    uiChanged: false,
    menubarChanged: false,
    contractGuardRequired: false,
    fallbackUsed: false,
    dirtyOnDefaultBranch: Boolean(DEFAULT_BRANCHES.has(branch) && hasWorktreeChanges),
  };

  let needsLint = false;
  let needsEslint = false;
  let needsArch = false;
  let needsDesign = false;
  let needsEval = false;
  let needsBench = Boolean(bench);
  let needsModels = false;
  let needsOxlint = false;
  let needsDead = false;
  let needsDeployCheck = false;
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
      || file === "src/plugin/client-bridge.js"
      || file === "src/data-paths.js"
      || file === "src/infra/platform.js"
      || file === "src/main.js"
    ) {
      flags.contractGuardRequired = true;
    }

    if (file.startsWith("src/locales/") || file === "src/i18n.js") {
      needsLint = true;
      testSuites.add("test/i18n.test.mjs");
      matchedSrcFiles.add(file);
    }

    if (file === "src/infra/platform.js") {
      testSuites.add("test/windows-compat.test.mjs");
      testSuites.add("test/platform-and-bridge.test.mjs");
      testSuites.add("test/path-layer-properties.test.mjs");
      testSuites.add("test/project-folders.test.mjs");
      matchedSrcFiles.add(file);
    }

    if (file === "src/tracking/local-state-db.js" || file === "src/plugin/persistence.js" || file === "src/tracking/usage-store.js") {
      testSuites.add("test/multi-device-sync.test.mjs");
      testSuites.add("test/local-state-db.test.mjs");
      testSuites.add("test/fast-check-properties.test.mjs");
      if (file === "src/tracking/local-state-db.js") {
        testSuites.add("test/windows-compat.test.mjs");
        testSuites.add("test/path-layer-properties.test.mjs");
      }
      matchedSrcFiles.add(file);
    }

    if (file === "src/host/session-paths.js") {
      testSuites.add("test/project-folders.test.mjs");
      testSuites.add("test/path-layer-properties.test.mjs");
      matchedSrcFiles.add(file);
    }

    if (file === "src/journal/core.js" || file === "src/journal/session-state.js" || file === "src/journal/ordering.js") {
      testSuites.add("test/autolog.test.mjs");
      testSuites.add("test/organize-journal.test.mjs");
      testSuites.add("test/fast-check-properties.test.mjs");
      matchedSrcFiles.add(file);
    }

    if (/^src\/adapters\/.*jsonl.*\.js$/.test(file) || file === "src/adapters/transcript-usage-core.js") {
      testSuites.add("test/jsonl-ingestor-fuzz.test.mjs");
    }

    if (
      file === "src/infra/platform.js"
      || file.startsWith("src/context-core/")
      || file === "src/core/memory-query-core.js"
      || file === "src/notes/updates.js"
    ) {
      testSuites.add("test/fast-check-properties.test.mjs");
    }

    if (/^scripts\/bench-jsonl-search(?:\/[^/]+)*\.mjs$/.test(file)) {
      needsEslint = true;
      needsBench = true;
      testSuites.add("test/jsonl-ingestor-fuzz.test.mjs");
    }

    if (file.startsWith("src/context-core/") || /^scripts\/memory-[^/]+\.mjs$/.test(file)) {
      needsEval = true;
      testSuites.add("test/context-protocol-properties.test.mjs");
    }

    if (/^scripts\/eval-context(?:\/[^/]+)*\.mjs$/.test(file)) {
      needsEslint = true;
      needsEval = true;
    }

    if (file.startsWith("formal/")) {
      needsModels = true;
    }

    if (/^test\/[^/]+\.test\.mjs$/.test(file)) {
      needsArch = true;
      testSuites.add(file);
    }

    if (/^scripts\/lint-[^/]+(?:\/[^/]+)*\.mjs$/.test(file) || file === "eslint.config.mjs") {
      needsLint = true;
      testSuites.add("test/lint-properties-and-proofs.test.mjs");
      testSuites.add("test/lint-rules.test.mjs");
    }

    if (/^scripts\/verify-loop(?:\/[^/]+)*\.mjs$/.test(file)) {
      needsEslint = true;
      needsArch = true;
      testSuites.add("test/verify-loop.test.mjs");
    } else if (file === "scripts/check-dead-ratchet.mjs") {
      needsEslint = true;
      needsDead = true;
      testSuites.add("test/verify-loop.test.mjs");
    } else if (file === "scripts/knip-baseline.json") {
      needsDead = true;
      testSuites.add("test/verify-loop.test.mjs");
    } else if (file === "scripts/check-deploy.mjs") {
      needsEslint = true;
      needsDeployCheck = true;
    } else if (file === "scripts/run-tests.mjs" || file === "package.json" || file === "package-lock.json" || file === "knip.json") {
      needsArch = true;
    } else if (file === "tsconfig.json") {
      needsLint = true;
    }

    if (
      file.startsWith("docs/wiki/")
      || file.startsWith("docs/specs/")
      || file === "docs/README.md"
      || file === "docs/task-workflow.zh-CN.md"
      || file === "docs/feature-map.json"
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

  // Layer C: fallback whenever any src/** file is unmapped in fast mode (including mixed commits)
  if (mode === "fast" && unmappedSrcFiles.length > 0) {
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
    );
    // Synthesize and verify macOS Swift sources BEFORE build so main.js embeds the fresh menubar.swift.
    if (flags.menubarChanged) {
      addMenubarSteps(steps, platform);
    }
    steps.push(
      makeStep("build", "npm run build", "npm", ["run", "build"]),
      makeStep("test", "npm test", "npm", ["test"], { stripGitEnv: true }),
      makeStep("eval", "npm run eval", "npm", ["run", "eval"], { stripGitEnv: true }),
    );
    if (!skipBench) {
      steps.push(
        makeStep(
          "bench-jsonl",
          "npm run bench:jsonl -- --runs=3 --warmup=1",
          "npm",
          ["run", "bench:jsonl", "--", "--runs=3", "--warmup=1"],
          { stripGitEnv: true },
        ),
      );
    }
    steps.push(
      makeStep("check-deploy", "npm run check:deploy", "npm", ["run", "check:deploy"]),
    );
    if (!skipDead) {
      const jsChanged = normalizedFiles.some((f) => /^(?:src\/.+\.js|scripts\/.+\.mjs)$/.test(f));
      if (!hasLocalKnip) {
        steps.push(
          makeStep("dead-exports", "knip dead-export ratchet", "noop", [], {
            skipReason: "local knip not installed (offline mode refuses npx --yes)",
          }),
        );
      } else if (jsChanged) {
        steps.push(
          makeStep("dead-exports", "node scripts/check-dead-ratchet.mjs", "node", ["scripts/check-dead-ratchet.mjs"]),
        );
      } else {
        steps.push(
          makeStep("dead-exports", "knip dead-export ratchet", "noop", [], {
            skipReason: "no changed JS files to audit with knip",
          }),
        );
      }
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
    if (needsBench && !skipBench) {
      steps.push(
        makeStep(
          "bench-jsonl",
          "npm run bench:jsonl -- --runs=3 --warmup=1",
          "npm",
          ["run", "bench:jsonl", "--", "--runs=3", "--warmup=1"],
          { stripGitEnv: true },
        ),
      );
    }
    if (needsDeployCheck) {
      steps.push(makeStep("check-deploy", "npm run check:deploy", "npm", ["run", "check:deploy"]));
    }
    if (needsDead && !skipDead) {
      if (!hasLocalKnip) {
        steps.push(
          makeStep("dead-exports", "knip dead-export ratchet", "noop", [], {
            skipReason: "local knip not installed (offline mode refuses npx --yes)",
          }),
        );
      } else {
        steps.push(
          makeStep("dead-exports", "node scripts/check-dead-ratchet.mjs", "node", ["scripts/check-dead-ratchet.mjs"]),
        );
      }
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
