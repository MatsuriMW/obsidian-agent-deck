import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execFileSync } from "node:child_process";

export const ASSET_MAX_BYTES = 800 * 1024;
const VIDEO_EXT_RE = /\.(?:mp4|mov|mkv|webm|m4v|avi)$/i;

function gitText(args, cwd) {
  return execFileSync("git", args, { cwd, encoding: "utf8" });
}

function gitBuffer(args, cwd) {
  return execFileSync("git", args, { cwd });
}

export function validateStagedAssets({ root = process.cwd(), allowLarge = process.env.ALLOW_LARGE_ASSET === "1" } = {}) {
  const errors = [];
  const warnings = [];
  const stagedRaw = gitText(["diff", "--cached", "--name-status", "--diff-filter=AM"], root).trim();
  if (!stagedRaw) return { ok: true, errors, warnings, checked: 0 };

  const entries = stagedRaw
    .split("\n")
    .map((line) => line.trim().split(/\t+/))
    .filter((parts) => parts.length >= 2)
    .map(([status, filePath]) => ({ status, filePath: filePath.replace(/\\/g, "/") }));

  // Lazy-build hash map of existing tracked assets for duplicate binary detection
  let trackedHashes = null;
  function getTrackedHashes() {
    if (trackedHashes) return trackedHashes;
    trackedHashes = new Map();
    const listRaw = gitText(["ls-files", "assets"], root).trim();
    for (const rel of listRaw ? listRaw.split("\n") : []) {
      const abs = path.join(root, rel);
      if (!fs.existsSync(abs)) continue;
      const hash = crypto.createHash("sha256").update(fs.readFileSync(abs)).digest("hex");
      const list = trackedHashes.get(hash) || [];
      list.push(rel);
      trackedHashes.set(hash, list);
    }
    return trackedHashes;
  }

  let checked = 0;
  for (const { filePath } of entries) {
    if (VIDEO_EXT_RE.test(filePath)) {
      errors.push(
        `Staged video blocked: ${filePath}. Host videos on GitHub Releases rather than committing them to git.`,
      );
      continue;
    }

    if (!filePath.startsWith("assets/")) continue;
    checked += 1;

    let buf;
    try {
      buf = gitBuffer(["show", `:${filePath}`], root);
    } catch {
      const abs = path.join(root, filePath);
      if (!fs.existsSync(abs)) continue;
      buf = fs.readFileSync(abs);
    }

    if (buf.length > ASSET_MAX_BYTES) {
      const kb = (buf.length / 1024).toFixed(1);
      const msg = `${filePath} is ${kb}KB (limit ${(ASSET_MAX_BYTES / 1024).toFixed(0)}KB); re-committing large binaries bloats .git. Compress to WebP, host on GitHub Releases, or set ALLOW_LARGE_ASSET=1 if intentional.`;
      if (allowLarge) warnings.push(`ALLOW_LARGE_ASSET=1: ${msg}`);
      else errors.push(`Staged oversized asset blocked: ${msg}`);
    }

    const hash = crypto.createHash("sha256").update(buf).digest("hex");
    const matches = (getTrackedHashes().get(hash) || []).filter((p) => p !== filePath);
    if (matches.length > 0) {
      errors.push(`Staged duplicate binary asset: ${filePath} has identical content to ${matches.join(", ")}`);
    }
  }

  return { ok: errors.length === 0, errors, warnings, checked };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname);
if (isCli) {
  const res = validateStagedAssets();
  for (const w of res.warnings) console.warn(`WARN: ${w}`);
  if (!res.ok) {
    console.error(`✗ staged asset guard failed:\n- ${res.errors.join("\n- ")}`);
    process.exit(1);
  }
}
