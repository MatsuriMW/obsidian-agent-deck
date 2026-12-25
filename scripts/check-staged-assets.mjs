import fs from "node:fs";
import { execFileSync, spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ASSET_MAX_BYTES = 800 * 1024;
export const GENERAL_FILE_MAX_BYTES = 1024 * 1024;
export const GENERAL_ALLOWLIST = new Set(["main.js"]);
const VIDEO_EXT_RE = /\.(?:mp4|mov|mkv|webm|m4v|avi)$/i;

function parseRawStagedEntries(rawStdout) {
  const tokens = String(rawStdout || "").split("\0");
  const entries = [];
  let i = 0;
  while (i < tokens.length) {
    const meta = tokens[i++];
    if (!meta) continue;
    if (!meta.startsWith(":")) break;
    const parts = meta.slice(1).split(/\s+/);
    if (parts.length < 5) break;
    const [, newMode, , newSha, status] = parts;
    let relPath;
    if (status.startsWith("R") || status.startsWith("C")) {
      if (i + 1 >= tokens.length) break;
      relPath = tokens[i + 1];
      i += 2;
    } else {
      if (i >= tokens.length) break;
      relPath = tokens[i];
      i += 1;
    }
    if ((newMode !== "100644" && newMode !== "100755") || !relPath) continue;
    entries.push({ path: relPath, sha: newSha });
  }
  return entries;
}

export function validateStagedAssets({ root = process.cwd(), allowLarge = process.env.ALLOW_LARGE_ASSET === "1" } = {}) {
  const errors = [];
  const warnings = [];
  // Keep GIT_INDEX_FILE intact so partial commits inspect the real staged index.
  const git = (...args) => execFileSync("git", ["-c", "core.quotepath=false", ...args], {
    cwd: root,
    encoding: "utf8",
    windowsHide: true,
  });
  const paths = git("diff", "--cached", "--name-only", "-z", "--diff-filter=ACMRT").split("\0").filter(Boolean);
  const changedAssets = paths.filter((filePath) => filePath.startsWith("assets/") && !VIDEO_EXT_RE.test(filePath));
  for (const filePath of paths) {
    if (VIDEO_EXT_RE.test(filePath)) {
      errors.push(`Staged video blocked: ${filePath}. Host videos on GitHub Releases rather than committing them to git.`);
    }
  }

  const blobsByPath = new Map();
  const pathsByBlob = new Map();
  if (changedAssets.length) {
    for (const row of git("ls-files", "--stage", "-z", "--", "assets").split("\0").filter(Boolean)) {
      const tab = row.indexOf("\t");
      const [, blob, stage] = row.slice(0, tab).split(" ");
      if (stage !== "0") continue;
      const filePath = row.slice(tab + 1);
      blobsByPath.set(filePath, blob);
      if (!pathsByBlob.has(blob)) pathsByBlob.set(blob, []);
      pathsByBlob.get(blob).push(filePath);
    }
  }

  for (const filePath of changedAssets) {
    const size = Number(git("cat-file", "-s", `:${filePath}`).trim());
    if (size > ASSET_MAX_BYTES) {
      const kb = (size / 1024).toFixed(1);
      const msg = `${filePath} is ${kb}KB (limit ${(ASSET_MAX_BYTES / 1024).toFixed(0)}KB); re-committing large binaries bloats .git. Compress to WebP, host on GitHub Releases, or set ALLOW_LARGE_ASSET=1 if intentional.`;
      if (allowLarge) warnings.push(`ALLOW_LARGE_ASSET=1: ${msg}`);
      else errors.push(`Staged oversized asset blocked: ${msg}`);
    }

    const matches = (pathsByBlob.get(blobsByPath.get(filePath)) || []).filter((p) => p !== filePath);
    if (matches.length) {
      errors.push(`Staged duplicate binary asset: ${filePath} has identical content to ${matches.join(", ")}`);
    }
  }

  const rawEntries = parseRawStagedEntries(git("diff", "--cached", "--raw", "--no-abbrev", "-z", "--diff-filter=ACMRT"))
    .filter((entry) => !entry.path.startsWith("assets/") && !VIDEO_EXT_RE.test(entry.path) && !GENERAL_ALLOWLIST.has(entry.path));
  if (rawEntries.length) {
    const uniqueShas = [...new Set(rawEntries.map((e) => e.sha))];
    const batchRes = spawnSync("git", ["-c", "core.quotepath=false", "cat-file", "--batch-check"], {
      cwd: root,
      input: `${uniqueShas.join("\n")}\n`,
      encoding: "utf8",
      windowsHide: true,
    });
    if (batchRes.status === 0) {
      const sizes = new Map();
      for (const line of String(batchRes.stdout || "").split(/\r?\n/)) {
        const parts = line.split(" ");
        if (parts.length === 3 && parts[1] === "blob" && /^\d+$/.test(parts[2])) {
          sizes.set(parts[0], Number(parts[2]));
        }
      }
      for (const entry of rawEntries) {
        const size = sizes.get(entry.sha);
        if (size === undefined || size <= GENERAL_FILE_MAX_BYTES) continue;
        const kb = (size / 1024).toFixed(1);
        const msg = `${entry.path} is ${kb}KB (limit ${(GENERAL_FILE_MAX_BYTES / 1024).toFixed(0)}KB); avoid committing large files/DBs/artifacts. Set ALLOW_LARGE_ASSET=1 if intentional.`;
        if (allowLarge) warnings.push(`ALLOW_LARGE_ASSET=1: ${msg}`);
        else errors.push(`Staged oversized file blocked: ${msg}`);
      }
    }
  }

  return { ok: errors.length === 0, errors, warnings, checked: changedAssets.length + rawEntries.length };
}

const entry = process.argv[1];
const isCli = entry && fs.existsSync(entry) && fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
if (isCli) {
  const res = validateStagedAssets();
  for (const warning of res.warnings) console.warn(`WARN: ${warning}`);
  if (!res.ok) {
    console.error(`✗ staged asset guard failed:\n- ${res.errors.join("\n- ")}`);
    process.exit(1);
  }
}
