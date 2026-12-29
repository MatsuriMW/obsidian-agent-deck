import { spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
export const DEFAULT_BRANCHES = new Set(["main", "master"]);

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

export function stripGitEnvVars(env) {
  const clean = {};
  for (const [key, val] of Object.entries(env)) {
    if (!key.startsWith("GIT_")) clean[key] = val;
  }
  return clean;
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

export function readFeatureMap(root) {
  const mapPath = path.join(root, "docs", "feature-map.json");
  if (!fs.existsSync(mapPath)) return null;
  try {
    return JSON.parse(fs.readFileSync(mapPath, "utf8"));
  } catch {
    return null;
  }
}
