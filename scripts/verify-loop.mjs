#!/usr/bin/env node
// Diff-routed verification runner for obsidian-agent-deck.
// Shared by developers and Antigravity's repository-level verify skill.

import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DEFAULT_BRANCHES = new Set(["main", "master"]);
const ANSI_ESC = String.fromCharCode(27);
const ANSI_BEL = String.fromCharCode(7);
const ANSI_OSC_RE = new RegExp(`${ANSI_ESC}\\]8;;.*?(?:${ANSI_ESC}\\\\|${ANSI_BEL})`, "g");
const ANSI_CSI_RE = new RegExp(`${ANSI_ESC}\\[[0-9;?]*[ -/]*[@-~]`, "g");
const NODE_WRAPPER_RE = /^(?:npm error\s+(?:Lifecycle script|code|path|command|errno|A complete log)|npm ERR!|ELIFECYCLE\b|Node\.js v\d)/i;

const MAIN_MAX_BYTES = Math.floor(4.2 * 1024 * 1024);
const MAIN_WARN_REMAINING_BYTES = 300 * 1024;
const CSS_MAX_BYTES = 512 * 1024;
const CSS_WARN_REMAINING_BYTES = 64 * 1024;

const SHALLOW_DIRS = new Set([".", "src", "src/core", "src/ui", "src/host", "src/infra", "src/projects", "src/memory", "src/notes", "src/journal", "src/delegation", "src/tracking", "src/plugin", "scripts", "test", "docs"]);

export function normalizeRelPath(filePath) {
  return String(filePath || "")
    .replace(/\\/g, "/")
    .replace(/^\.\//, "")
    .replace(/\/+/g, "/")
    .trim();
}

const PORCELAIN_SIMPLE_ESCAPES = {
  "\\": 0x5c,
  "\"": 0x22,
  a: 0x07,
  b: 0x08,
  f: 0x0c,
  n: 0x0a,
  r: 0x0d,
  t: 0x09,
  v: 0x0b,
};

function readPorcelainPathToken(str, start) {
  if (str[start] !== "\"") {
    const arrowIdx = str.indexOf(" -> ", start);
    const end = arrowIdx === -1 ? str.length : arrowIdx;
    return { value: str.slice(start, end), nextIdx: end };
  }
  const bytes = [];
  let i = start + 1;
  while (i < str.length) {
    const ch = str[i];
    if (ch === "\"") {
      return { value: Buffer.from(bytes).toString("utf8"), nextIdx: i + 1 };
    }
    if (ch === "\\" && i + 1 < str.length) {
      const next = str[i + 1];
      if (/^[0-7]{3}$/.test(str.slice(i + 1, i + 4))) {
        bytes.push(Number.parseInt(str.slice(i + 1, i + 4), 8));
        i += 4;
        continue;
      }
      if (Object.hasOwn(PORCELAIN_SIMPLE_ESCAPES, next)) {
        bytes.push(PORCELAIN_SIMPLE_ESCAPES[next]);
        i += 2;
        continue;
      }
    }
    bytes.push(...Buffer.from(ch, "utf8"));
    i += 1;
  }
  return { value: Buffer.from(bytes).toString("utf8"), nextIdx: str.length };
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
    let token = readPorcelainPathToken(rawLine, 3);
    if (rawLine.startsWith(" -> ", token.nextIdx)) {
      token = readPorcelainPathToken(rawLine, token.nextIdx + 4);
    }
    const rel = normalizeRelPath(token.value);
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

export function parseEvalMetrics(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start === -1 || end === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(raw.slice(start, end + 1));
    if (!parsed || typeof parsed !== "object") return null;
    return {
      ok: Boolean(parsed.ok),
      memoryCases: parsed.memory?.cases ?? null,
      memoryRecall: parsed.memory?.recall ?? null,
      memoryPrecision: parsed.memory?.precision ?? null,
      memoryPrivacyLeaks: parsed.memory?.privacyLeaks ?? null,
      harnessPassed: parsed.harness?.passed ?? null,
      harnessTotal: parsed.harness?.total ?? null,
      scaleP50Ms: parsed.scale?.p50Ms ?? null,
      scaleP95Ms: parsed.scale?.p95Ms ?? null,
      scaleRecall: parsed.scale?.recall ?? null,
      evidencePassed: parsed.evidence?.passed ?? null,
      evidenceTotal: parsed.evidence?.total ?? null,
      orthogonalPassed: parsed.orthogonal?.passed ?? null,
      orthogonalTotal: parsed.orthogonal?.total ?? null,
      mcpV2Ok: parsed.mcpV2 ? Boolean(parsed.mcpV2.ok) : null,
      mcpV2TokenSavings: parsed.mcpV2?.tokenSavingsRatio ?? null,
    };
  } catch {
    return null;
  }
}

export function parseBenchMetrics(text) {
  const raw = String(text || "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start !== -1 && end > start) {
    try {
      const parsed = JSON.parse(raw.slice(start, end + 1));
      if (parsed && typeof parsed === "object" && parsed.stages && parsed.checklist) {
        const s = parsed.stages;
        return {
          allPassed: Boolean(parsed.checklist.ok) && Number(parsed.errors) === 0,
          privacyLeaks: parsed.workEquivalence?.privacyLeaks ?? null,
          ingestClaudeLineMs: s.ingestClaudeLine?.stats?.median ?? null,
          ingestCodexLineMs: s.ingestCodexLine?.stats?.median ?? null,
          syncFtsColdMs: s.syncFtsCold?.stats?.median ?? null,
          searchFtsIndexMs: s.searchFtsIndex?.stats?.median ?? null,
          contextBriefColdMs: s.contextBriefCold?.stats?.median ?? null,
          contextBriefHotMs: s.contextBriefHot?.stats?.median ?? null,
          loadMemoriesCacheHitMs: s.loadMemoriesCacheHit?.stats?.median ?? null,
        };
      }
    } catch {
      // Fall through to human-readable output parsing.
    }
  }
  const medianOf = (stage) => {
    const m = new RegExp(`^\\s*${stage}\\s+median=\\s*([0-9.]+)ms`, "m").exec(raw);
    return m ? Number(m[1]) : null;
  };
  const ingestClaudeLineMs = medianOf("ingestClaudeLine");
  const ingestCodexLineMs = medianOf("ingestCodexLine");
  const syncFtsColdMs = medianOf("syncFtsCold");
  const searchFtsIndexMs = medianOf("searchFtsIndex");
  const contextBriefColdMs = medianOf("contextBriefCold");
  const contextBriefHotMs = medianOf("contextBriefHot");
  const loadMemoriesCacheHitMs = medianOf("loadMemoriesCacheHit");
  const leakMatch = /\bprivacyLeaks=(\d+)/.exec(raw);
  const privacyLeaks = leakMatch ? Number(leakMatch[1]) : null;
  const checklistMatches = [...raw.matchAll(/^\s*\[(PASS|FAIL)\]\s+Q\d+_/gm)];
  const allPassed = checklistMatches.length === 7 && checklistMatches.every((m) => m[1] === "PASS");
  if (
    ingestClaudeLineMs === null
    && ingestCodexLineMs === null
    && syncFtsColdMs === null
    && searchFtsIndexMs === null
  ) {
    return null;
  }
  return {
    allPassed,
    privacyLeaks,
    ingestClaudeLineMs,
    ingestCodexLineMs,
    syncFtsColdMs,
    searchFtsIndexMs,
    contextBriefColdMs,
    contextBriefHotMs,
    loadMemoriesCacheHitMs,
  };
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

export function stripAnsi(text) {
  return String(text || "").replace(ANSI_OSC_RE, "").replace(ANSI_CSI_RE, "");
}

export function evaluateHostSmokeErrors(output) {
  const cleaned = stripAnsi(output).trim();
  if (!cleaned || /^No errors captured\.?$/i.test(cleaned)) {
    return { ok: true, errors: [] };
  }
  const lines = cleaned.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return { ok: false, errors: lines.slice(0, 5) };
}

export function extractTopErrors(text, limit = 5) {
  const cleanedLines = stripAnsi(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const highSignal = [];
  const fallback = [];
  const seen = new Set();

  const push = (bucket, line) => {
    const snippet = line.slice(0, 240);
    if (!seen.has(snippet)) {
      seen.add(snippet);
      bucket.push(snippet);
    }
  };

  for (const line of cleanedLines) {
    if (NODE_WRAPPER_RE.test(line)) continue;
    if (/^(?:✗|✖|×)\s*failing tests:?$/i.test(line)) continue;
    if (
      /^(?:✗|✖|×|not ok\b|test at .+:\d+(?::\d+)?$|AssertionError\b|SyntaxError\b|TypeError\b|ReferenceError\b|error\[E\d+\])/i.test(line)
      || /\berror TS\d+:/i.test(line)
      || /\S+:\d+(?::\d+)?:\s*error:\s+/i.test(line)
    ) {
      push(highSignal, line);
      continue;
    }
    if (/^(?:error\b|err\b|fail\b|failed\b)/i.test(line) || /error:|failed|✗|✖|assertionerror/i.test(line)) {
      push(fallback, line);
    }
  }

  const results = [...highSignal, ...fallback].slice(0, limit);
  if (results.length === 0 && cleanedLines.length > 0) {
    return [cleanedLines[cleanedLines.length - 1].slice(0, 240)];
  }
  return results;
}

export function pruneOldVerifyDirs(baseDir, keep = 10, prefix = "agent-deck-verify-") {
  let entries;
  try {
    entries = fs.readdirSync(baseDir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const candidates = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || !entry.name.startsWith(prefix)) continue;
    const full = path.join(baseDir, entry.name);
    try {
      const mtimeNs = fs.statSync(full, { bigint: true }).mtimeNs;
      candidates.push({ full, mtimeNs });
    } catch {
      continue;
    }
  }
  candidates.sort((a, b) => (b.mtimeNs > a.mtimeNs ? 1 : b.mtimeNs < a.mtimeNs ? -1 : 0));
  let removed = 0;
  for (const item of candidates.slice(Math.max(keep, 0))) {
    try {
      fs.rmSync(item.full, { recursive: true, force: true });
      removed += 1;
    } catch {
      continue;
    }
  }
  return removed;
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

    if (file === "scripts/bench-jsonl-search.mjs") {
      needsEslint = true;
      needsBench = true;
      testSuites.add("test/jsonl-ingestor-fuzz.test.mjs");
    }

    if (file.startsWith("src/context-core/") || /^scripts\/memory-[^/]+\.mjs$/.test(file)) {
      needsEval = true;
      testSuites.add("test/context-protocol-properties.test.mjs");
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

    if (file === "scripts/verify-loop.mjs") {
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

export function collectGitChanges(root, baseOverride, { worktreeOnly = false } = {}) {
  const gitEnv = stripGitEnvVars(process.env);
  const branchRes = spawnSync(
    "git",
    ["-c", "core.quotepath=false", "rev-parse", "--abbrev-ref", "HEAD"],
    { cwd: root, env: gitEnv, encoding: "utf8", windowsHide: true },
  );
  const branch = branchRes.status === 0 ? String(branchRes.stdout || "").trim() || "unknown" : "unknown";

  const statusRes = spawnSync(
    "git",
    ["-c", "core.quotepath=false", "status", "--porcelain=v1", "-uall"],
    { cwd: root, env: gitEnv, encoding: "utf8", windowsHide: true },
  );
  if (statusRes.status !== 0) {
    throw new Error(`git status failed: ${(statusRes.stderr || statusRes.stdout || "").trim()}`);
  }
  const status = parseStatusPorcelain(statusRes.stdout);
  let worktreeFiles = [];
  if (status.hasChanges) {
    const diffRes = spawnSync(
      "git",
      ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--name-only", "HEAD"],
      { cwd: root, env: gitEnv, encoding: "utf8", windowsHide: true },
    );
    const diffFiles = diffRes.status === 0
      ? String(diffRes.stdout || "").split(/\r?\n/).map(normalizeRelPath).filter(Boolean)
      : [];
    worktreeFiles = [...new Set([...diffFiles, ...status.untracked, ...status.changed])].sort();
  }

  const base = baseOverride || "main";
  const includeBranchDiff = !worktreeOnly && (Boolean(baseOverride) || !DEFAULT_BRANCHES.has(branch));
  let branchFiles = [];
  let branchDiffUsed = false;
  if (includeBranchDiff) {
    const diffRes = spawnSync(
      "git",
      ["-c", "core.quotepath=false", "diff", "--no-ext-diff", "--name-only", `${base}...HEAD`],
      { cwd: root, env: gitEnv, encoding: "utf8", windowsHide: true },
    );
    if (diffRes.status === 0) {
      branchFiles = [...new Set(String(diffRes.stdout || "").split(/\r?\n/).map(normalizeRelPath).filter(Boolean))].sort();
      branchDiffUsed = true;
    } else if (baseOverride || !status.hasChanges) {
      throw new Error(`git diff ${base}...HEAD failed: ${(diffRes.stderr || diffRes.stdout || "").trim()}`);
    }
  }

  const changedFiles = [...new Set([...branchFiles, ...worktreeFiles])].sort();
  let diffBase;
  if (branchDiffUsed && status.hasChanges) diffBase = `${base}...HEAD+worktree`;
  else if (branchDiffUsed) diffBase = `${base}...HEAD`;
  else if (status.hasChanges) diffBase = "HEAD+worktree";
  else if (worktreeOnly) diffBase = "worktree-only";
  else diffBase = "HEAD";

  return {
    branch,
    diffBase,
    hasWorktreeChanges: status.hasChanges,
    hasStaged: status.hasStaged,
    changedFiles,
  };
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

function runCommandCapture(bin, args, { cwd, env, timeoutMs = 600_000, maxBytes = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let killTimer = null;

    const finish = (status, err = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const output = Buffer.concat(chunks).toString("utf8")
        + (truncated ? "\n[output truncated at 64 MiB]\n" : "")
        + (timedOut ? `\nTimed out after ${Math.round(timeoutMs / 1000)}s\n` : "")
        + (err ? `\n${String(err)}\n` : "");
      resolve({ status, output, error: err, timedOut });
    };

    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const appendChunk = (buf) => {
      if (truncated) return;
      const remaining = maxBytes - totalBytes;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
      } else {
        chunks.push(buf);
        totalBytes += buf.length;
      }
    };

    child.stdout?.on("data", appendChunk);
    child.stderr?.on("data", appendChunk);
    child.on("error", (err) => finish(127, err));
    child.on("close", (code) => finish(timedOut ? 124 : (code ?? 1)));

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore kill failures on already-exited processes.
      }
      killTimer = setTimeout(() => {
        if (settled) return;
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore kill failures on already-exited processes.
        }
      }, 2000);
      killTimer.unref();
    }, timeoutMs);
  });
}

function parseArgs(argv) {
  let mode = "fast";
  let base = null;
  let json = false;
  let dryRun = false;
  let hostSmoke = false;
  let bench = false;
  let skipBench = false;
  let skipDead = false;
  let worktreeOnly = false;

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
    } else if (arg === "--bench") {
      bench = true;
    } else if (arg === "--skip-bench") {
      skipBench = true;
    } else if (arg === "--skip-dead") {
      skipDead = true;
    } else if (arg === "--worktree-only") {
      worktreeOnly = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (mode !== "fast" && mode !== "full") {
    throw new Error(`Invalid --mode "${mode}" (expected "fast" or "full")`);
  }
  return { mode, base, json, dryRun, hostSmoke, bench, skipBench, skipDead, worktreeOnly };
}

function formatDuration(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

function formatKiB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}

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
