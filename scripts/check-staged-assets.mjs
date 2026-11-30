import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";

export const ASSET_MAX_BYTES = 800 * 1024;
const VIDEO_EXT_RE = /\.(?:mp4|mov|mkv|webm|m4v|avi)$/i;

export function validateStagedAssets({ root = process.cwd(), allowLarge = process.env.ALLOW_LARGE_ASSET === "1" } = {}) {
  const errors = [];
  const warnings = [];
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" });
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

  return { ok: errors.length === 0, errors, warnings, checked: changedAssets.length };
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
