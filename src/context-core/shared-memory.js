// M3.2 Per-entry shared memory publishing, 3-tier portable Markdown link rewriting,
// `_published.md` diff-based revocation, external directory export, and snapshot rendering.
// Pure Node module: zero Obsidian / Electron / i18n dependencies, and NEVER imports `vault-ops.js`.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { guardWinReservedFilename, resolveNearestRealPath, stripBom, writeAtomicSync } from "../infra/platform.js";
import { fencedLines, frontmatterEnd } from "../core/outline.js";
import { isMemoryCurrent, isPathExcluded, isPrivateFrontmatter } from "../core/memory-query-core.js";
import {
  MEMORY_ARCHIVE_SUBDIR,
  MEMORY_INDEX_FILE,
  MEMORY_PUBLISHED_FILE,
  isMemoryEntryFile,
  parseMemoryFile,
  serializeMemoryFile,
} from "../memory-store.js";
import { normalizeLinkName } from "../memory-graph.js";
import {
  excludedDirsOf,
  isCaseInsensitiveFs,
  isPathContainedIn,
  memoryDirOf,
  normalizeRelPath,
  readVaultFileStrict,
  readPluginConfig,
  realPathSafe,
  sharedMemoryDirOf,
} from "./config.js";
import { aiGeneratedLineIndices, cleanUserNoteLine } from "./note-hygiene.js";
import { loadVaultIndex } from "./vault-index.js";

export const REDACTED_SOURCE_LABEL = "redacted (private source)";
export const REDACTED_LINK_TEXT = "[已脱敏私密来源]";

const WIKILINK_RE = /!?\[\[([^\]|#\n]+)(?:#([^\]|\n]+))?(?:\|([^\]|\n]+))?\]\]/g;
const MANIFEST_RE = /<!--\s*agent-deck:published:start\s*-->\s*```json\s*([\s\S]*?)\s*```\s*<!--\s*agent-deck:published:end\s*-->/;

function maskCodeRegions(text) {
  const masks = [];
  const stash = (raw) => {
    const token = `\uE000ADMSK${masks.length}\uE001`;
    masks.push(raw);
    return token;
  };
  let out = String(text || "").replace(/(^|\n)(```+|~~~+)[^\n]*\n[\s\S]*?\n\2[ \t]*(?=\n|$)/g, (m) => stash(m));
  out = out.replace(/`[^`\n]+`/g, (m) => stash(m));
  return {
    masked: out,
    restore: (s) => String(s || "").replace(/\uE000ADMSK(\d+)\uE001/g, (_, idx) => masks[Number(idx)] ?? ""),
  };
}

function encodeRelMdHref(relPosix) {
  return String(relPosix || "")
    .split("/")
    .map((seg) => (seg === "." || seg === ".." ? seg : seg.replace(/[\s()#?%]/g, (ch) => encodeURIComponent(ch))))
    .join("/");
}

function slugifyHeading(heading) {
  return String(heading || "")
    .trim()
    .toLowerCase()
    .replace(/\s+/g, "-");
}

function resolveSharedTarget(rawTarget, sharedTargetMap) {
  if (!sharedTargetMap || !rawTarget) return "";
  const clean = normalizeRelPath(normalizeLinkName(rawTarget));
  if (!clean) return "";
  const low = clean.toLowerCase();
  const withMd = low.endsWith(".md") ? low : `${low}.md`;
  const noMd = low.replace(/\.md$/i, "");
  const base = noMd.split("/").pop();
  return (
    sharedTargetMap.get(low)
    || sharedTargetMap.get(withMd)
    || sharedTargetMap.get(noMd)
    || (base ? sharedTargetMap.get(base) : "")
    || ""
  );
}

export function buildPrivateTargetChecker(vault, { excludedDirs = [], configDir = "" } = {}) {
  const realVault = realPathSafe(vault);
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const excl = Array.isArray(excludedDirs) ? excludedDirs : excludedDirsOf(vault, { configDir });
  const privateKeys = new Set();

  const memDir = memoryDirOf(vault, { configDir });
  const addPrivateKey = (raw) => {
    const clean = normalizeRelPath(normalizeLinkName(raw));
    if (!clean) return;
    const low = clean.toLowerCase();
    privateKeys.add(low);
    privateKeys.add(low.replace(/\.md$/i, ""));
    privateKeys.add(low.endsWith(".md") ? low : `${low}.md`);
    const base = low.replace(/\.md$/i, "").split("/").pop();
    if (base) privateKeys.add(base);
  };

  const scanMemDir = (dirAbs, prefixRel) => {
    const lst = fs.lstatSync(dirAbs, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) return;
    for (const name of fs.readdirSync(dirAbs)) {
      if (!isMemoryEntryFile(name)) continue;
      const rel = prefixRel ? `${prefixRel}/${name}` : name;
      try {
        const raw = readVaultFileStrict(vault, rel, { realVault });
        if (isPrivateFrontmatter(raw)) {
          addPrivateKey(rel);
          const parsed = parseMemoryFile(raw);
          if (parsed?.id) privateKeys.add(parsed.id.toLowerCase());
          if (parsed?.title) addPrivateKey(parsed.title);
        } else {
          const parsed = parseMemoryFile(raw);
          if (parsed?.private) {
            addPrivateKey(rel);
            if (parsed.id) privateKeys.add(parsed.id.toLowerCase());
            if (parsed.title) addPrivateKey(parsed.title);
          }
        }
      } catch { /* skip unreadable */ }
    }
  };

  const relMem = normalizeRelPath(path.relative(realVault, realPathSafe(memDir)));
  scanMemDir(memDir, relMem);
  scanMemDir(path.join(memDir, MEMORY_ARCHIVE_SUBDIR), relMem ? `${relMem}/${MEMORY_ARCHIVE_SUBDIR}` : MEMORY_ARCHIVE_SUBDIR);

  let idx = null;
  try {
    idx = loadVaultIndex(vault, { configDir, persist: false });
  } catch {
    idx = null;
  }

  return (rawTarget) => {
    const clean = normalizeRelPath(normalizeLinkName(rawTarget));
    if (!clean) return false;
    const low = clean.toLowerCase();
    const withMd = clean.toLowerCase().endsWith(".md") ? clean : `${clean}.md`;
    if (isPathExcluded(clean, excl, { caseInsensitive }) || isPathExcluded(withMd, excl, { caseInsensitive })) {
      return true;
    }
    if (privateKeys.has(low) || privateKeys.has(low.replace(/\.md$/i, "")) || privateKeys.has(withMd.toLowerCase())) {
      return true;
    }
    if (idx) {
      const res = idx.resolveNote(clean);
      if (res.blockedPrivate) return true;
      if (res.path) {
        try {
          const raw = readVaultFileStrict(vault, res.path, { realVault });
          if (isPrivateFrontmatter(raw)) return true;
        } catch {
          return true;
        }
      }
    }
    return false;
  };
}

/**
 * @param {string} text
 * @param {{ sharedTargetMap?: Map<string, string>, isPrivateTarget?: (target: string) => boolean, currentRelDir?: string, portable?: boolean }} [opts]
 */
export function rewritePortableLinks(text, { sharedTargetMap = new Map(), isPrivateTarget = () => false, currentRelDir = "", portable = true } = {}) {
  const { masked, restore } = maskCodeRegions(text);
  const replaced = masked.replace(WIKILINK_RE, (_full, rawTarget, rawSubpath = "", rawAlias = "") => {
    const target = String(rawTarget || "").trim();
    const subpath = String(rawSubpath || "").trim();
    const alias = String(rawAlias || "").trim();
    if (!target) return _full;

    // Tier 3 (highest priority): privacy 0-leak overrides provenance even when portable=false.
    if (isPrivateTarget(target)) {
      return REDACTED_LINK_TEXT;
    }

    if (!portable) return _full;

    // Tier 1: target is also inside the published/shared set -> relative portable Markdown link.
    const destRel = resolveSharedTarget(target, sharedTargetMap);
    if (destRel) {
      let rel = path.posix.relative(currentRelDir || ".", destRel);
      if (!rel.startsWith(".")) rel = `./${rel}`;
      const anchor = subpath && !subpath.startsWith("^") ? `#${encodeRelMdHref(slugifyHeading(subpath))}` : "";
      const display = alias || normalizeRelPath(target).replace(/\.md$/i, "").split("/").pop();
      return `[${display}](${encodeRelMdHref(rel)}${anchor})`;
    }

    // Tier 2: non-private but not in shared set -> readable plain text (never emit dead [[...]]).
    return alias || normalizeRelPath(target).replace(/\.md$/i, "").split("/").pop();
  });
  return restore(replaced);
}

/**
 * @param {string} rawSource
 * @param {{ sharedTargetMap?: Map<string, string>, isPrivateTarget?: (target: string) => boolean, currentRelDir?: string, portable?: boolean }} [opts]
 */
export function sanitizeSharedSourceLine(rawSource, { sharedTargetMap = new Map(), isPrivateTarget = () => false, currentRelDir = "" } = {}) {
  const src = String(rawSource || "").trim();
  if (!src) return { text: "", redacted: false };

  const links = [...src.matchAll(WIKILINK_RE)];
  for (const m of links) {
    if (isPrivateTarget(m[1])) {
      return { text: REDACTED_SOURCE_LABEL, redacted: true };
    }
  }

  const rewritten = src.replace(WIKILINK_RE, (_full, rawTarget, rawSubpath = "", rawAlias = "") => {
    const target = String(rawTarget || "").trim();
    const subpath = String(rawSubpath || "").trim();
    const alias = String(rawAlias || "").trim();
    const destRel = resolveSharedTarget(target, sharedTargetMap);
    if (destRel) {
      let rel = path.posix.relative(currentRelDir || ".", destRel);
      if (!rel.startsWith(".")) rel = `./${rel}`;
      const display = alias || normalizeRelPath(target).replace(/\.md$/i, "").split("/").pop();
      return `[${display}](${encodeRelMdHref(rel)})`;
    }
    const base = alias || normalizeRelPath(target).replace(/\.md$/i, "").split("/").pop();
    return subpath ? `${base} (${subpath})` : base;
  });

  return { text: rewritten, redacted: false };
}

export function parsePublishedManifest(raw = "") {
  const text = stripBom(String(raw || ""));
  const m = MANIFEST_RE.exec(text);
  if (!m) return { records: {}, audience: "" };
  try {
    const parsed = JSON.parse(m[1]);
    if (parsed && typeof parsed === "object" && parsed.records && typeof parsed.records === "object") {
      return { records: parsed.records, indexHash: parsed.index_hash || "", version: parsed.version, audience: String(parsed.audience || "") };
    }
  } catch { /* corrupt manifest treated as empty */ }
  return { records: {}, audience: "" };
}

export function renderPublishedManifest(records = {}, { audience = "", indexHash = "", version = 2 } = {}) {
  const sortedEntries = Object.entries(records).sort(([a], [b]) => a.localeCompare(b));
  const ordered = Object.fromEntries(sortedEntries);
  const rows = sortedEntries.map(([id, rec]) =>
    `| \`${id}\` | ${String(rec.title || "").replace(/\|/g, "\\|")} | ${rec.file} | \`${rec.content_hash}\` | ${rec.published_at} |`);
  return [
    "# Agent Deck 共享发布清单（机读撤回依据）",
    "",
    "> 此文件由 Agent Deck 自动维护，用于幂等更新与按 ID 差集撤销；请勿手动编辑 JSON 区块。",
    "",
    "| ID | 标题 | 文件 | Content Hash | 发布时间 |",
    "| --- | --- | --- | --- | --- |",
    ...(rows.length ? rows : ["| (无) | — | — | — | — |"]),
    "",
    "<!-- agent-deck:published:start -->",
    "```json",
    JSON.stringify({ version, ...(indexHash ? { index_hash: indexHash } : {}), audience: String(audience || ""), records: ordered }, null, 2),
    "```",
    "<!-- agent-deck:published:end -->",
    "",
  ].join("\n");
}

function appendPublishFrontmatter(mdText, { publishedFrom = "", contentHash = "", publishedAt = "" } = {}) {
  const lines = String(mdText || "").replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  if (fmEnd <= 1) return mdText;
  const insert = [
    ...(publishedFrom ? [`published_from: ${publishedFrom}`] : []),
    ...(contentHash ? [`content_hash: ${contentHash}`] : []),
    ...(publishedAt ? [`published_at: ${publishedAt}`] : []),
  ];
  const out = [...lines.slice(0, fmEnd - 1), ...insert, ...lines.slice(fmEnd - 1)];
  return out.join("\n").replace(/\n*$/, "\n");
}

function hashDeterministic(text) {
  return createHash("sha256").update(String(text || ""), "utf8").digest("hex").slice(0, 12);
}

// v1 hashed the source before adding the three publication fields.
function matchesPublishedCopy(raw, id, record) {
  if (record.file_hash) return hashDeterministic(raw) === record.file_hash;
  if (record.source_type === "note") return hashDeterministic(raw) === record.content_hash;
  const fields = "published_from: " + id + "\ncontent_hash: " + record.content_hash + "\npublished_at: " + record.published_at + "\n";
  return raw.includes(fields) && hashDeterministic(raw.replace(fields, "")) === record.content_hash;
}

function readManifest(dir) {
  const file = path.join(dir, MEMORY_PUBLISHED_FILE);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!stat) return { records: {} };
  if (!stat.isFile()) throw new Error("共享清单不是普通文件");
  const raw = fs.readFileSync(file, "utf8");
  const manifest = parsePublishedManifest(raw);
  if (![1, 2].includes(manifest.version) || raw !== renderPublishedManifest(manifest.records, manifest)) {
    throw new Error("共享清单已修改或无法解析，已停止发布");
  }
  return manifest;
}

// Directory membership alone never grants access. Read the same bytes we verify.
export function loadPublishedEntries(dir) {
  const stat = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!stat?.isDirectory()) return [];
  const entries = [];
  for (const [id, record] of Object.entries(readManifest(dir).records)) {
    const name = record.file;
    if (record.source_type !== "memory" || !isMemoryEntryFile(name) || /[\\/]/.test(name)) continue;
    if (!fs.lstatSync(path.join(dir, name), { throwIfNoEntry: false })?.isFile()) continue;
    const raw = readVaultFileStrict(dir, name);
    if (!matchesPublishedCopy(raw, id, record) || isPrivateFrontmatter(raw)) continue;
    const parsed = parseMemoryFile(raw);
    if (parsed?.id !== id || parsed.scope !== "shared" || !isMemoryCurrent(parsed)) continue;
    entries.push({ ...parsed, name: name.replace(/\.md$/i, ""), path: path.join(dir, name) });
  }
  return entries;
}

function assertSafeOutDir(vault, { targetDir = "", externalDir = "", configDir = "" } = {}) {
  const realVault = realPathSafe(vault);
  const realMemDir = resolveNearestRealPath(memoryDirOf(vault, { configDir }));
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const rawOut = externalDir ? path.resolve(externalDir) : (targetDir ? path.resolve(targetDir) : sharedMemoryDirOf(vault, { configDir }));
  const lst = fs.lstatSync(rawOut, { throwIfNoEntry: false });
  if (lst && (lst.isSymbolicLink() || !lst.isDirectory())) {
    throw new Error(`共享输出目录不能是符号链接或普通文件：${rawOut}`);
  }
  const realOut = resolveNearestRealPath(rawOut);
  if (!realOut) {
    throw new Error(`共享输出目录解析失败：${rawOut}`);
  }
  if (!externalDir && !isPathContainedIn(realVault, realOut, { caseInsensitive })) {
    throw new Error(`库内共享目录不能越界到 Vault 之外：${rawOut}`);
  }
  if (isPathContainedIn(realMemDir, realOut, { caseInsensitive }) || isPathContainedIn(realOut, realMemDir, { caseInsensitive })) {
    throw new Error(`共享输出目录不能与私有记忆目录重合或互相嵌套：${rawOut}`);
  }
  if (externalDir && isPathContainedIn(realVault, realOut, { caseInsensitive }) && isPathContainedIn(realOut, realVault, { caseInsensitive })) {
    throw new Error(`外部导出目录不能直接指向 Vault 根目录：${rawOut}`);
  }
  return rawOut;
}

function sanitizeExportRelPath(relPath) {
  return normalizeRelPath(relPath)
    .split("/")
    .filter((seg) => seg && seg !== "." && seg !== "..")
    .map((seg) => guardWinReservedFilename(seg))
    .join("/");
}

function cleanUserNoteForExport(raw, linkCtx) {
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  const fenced = fencedLines(lines);
  const aiLines = aiGeneratedLineIndices(lines, { startLine: fmEnd, dataDir: linkCtx.dataDir });
  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (aiLines.has(i)) continue;
    const cleaned = cleanUserNoteLine(lines[i], { inFence: fenced.has(i) });
    if (out.length && !cleaned.trim() && !out[out.length - 1].trim()) continue;
    out.push(cleaned);
  }
  const joined = out.join("\n").trimEnd() + "\n";
  return rewritePortableLinks(joined, linkCtx);
}

function sanitizeGraphLinks(list, linkCtx) {
  const out = [];
  for (const raw of list || []) {
    const clean = String(raw || "").trim();
    if (!clean) continue;
    const m = /^\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]$/.exec(clean);
    if (m) {
      if (linkCtx.isPrivateTarget(m[1])) continue;
      if (linkCtx.portable) {
        const dest = resolveSharedTarget(m[1], linkCtx.sharedTargetMap);
        if (dest) {
          let rel = path.posix.relative(linkCtx.currentRelDir || ".", dest);
          if (!rel.startsWith(".")) rel = `./${rel}`;
          out.push(`[${m[3] || normalizeLinkName(m[1])}](${encodeRelMdHref(rel)})`);
          continue;
        }
        out.push(m[3] || normalizeLinkName(m[1]));
        continue;
      }
    }
    out.push(clean);
  }
  return out;
}

function renderSharedIndex({ memoryItems = [], noteItems = [], audience = "" } = {}) {
  const lines = [
    "# Agent Deck 共享记忆索引",
    "",
    "> 由 Agent Deck 按条发布生成（只含 `scope: shared` 且有效、非私密条目；`audience` 仅作发布筛选，不是访问控制）。",
    ...(audience ? [`> 当前筛选受众：\`${audience}\``] : []),
    "",
    `## 共享记忆（${memoryItems.length} 条）`,
    "",
  ];
  if (!memoryItems.length) {
    lines.push("- （暂无已发布共享记忆）");
  } else {
    for (const item of memoryItems) {
      const aud = item.audience?.length ? ` · 受众:${item.audience.join(",")}` : "";
      lines.push(`- [${item.title}](${encodeRelMdHref(`./${item.file}`)}) · \`${item.kind}\`${item.project ? ` · 项目:${item.project}` : ""}${aud}`);
    }
  }
  if (noteItems.length) {
    lines.push("", `## 随附共享规范与笔记（${noteItems.length} 篇）`, "");
    for (const n of noteItems) {
      lines.push(`- [${n.title}](${encodeRelMdHref(`./${n.file}`)})`);
    }
  }
  lines.push("");
  return lines.join("\n");
}

export function planSharedMemoryPublish(
  vault,
  {
    targetDir = "",
    externalDir = "",
    audience = "",
    extraNotePaths = [],
    portable = true,
    configDir = "",
    nowIso = new Date().toISOString(),
  } = {},
) {
  const realVault = realPathSafe(vault);
  const outDir = assertSafeOutDir(vault, { targetDir, externalDir, configDir });
  const memDir = memoryDirOf(vault, { configDir });
  const relMemDir = normalizeRelPath(path.relative(realVault, realPathSafe(memDir)));
  const excludedDirs = excludedDirsOf(vault, { configDir });
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const wantAudience = String(audience || "").trim().toLowerCase();

  const prevManifest = readManifest(outDir);
  const previous = new Map(Object.entries(prevManifest.records).map(([id, rec]) => [rec.file, { id, rec }]));
  const conflicts = new Set();
  const writable = rel => {
    if (!rel || rel.split(/[\\/]/).some(part => !part || part === "." || part === "..")) return false;
    const file = path.join(outDir, rel);
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return true;
    const owner = previous.get(rel);
    if (owner && stat.isFile() && matchesPublishedCopy(readVaultFileStrict(outDir, rel), owner.id, owner.rec)) return true;
    conflicts.add(rel);
    return false;
  };

  const skipped = [];
  const skippedPrivate = [];
  const selectedMemories = [];

  if (fs.existsSync(memDir) && !fs.lstatSync(memDir).isSymbolicLink()) {
    for (const name of fs.readdirSync(memDir).sort()) {
      if (!isMemoryEntryFile(name)) continue;
      const rel = relMemDir ? `${relMemDir}/${name}` : name;
      if (isPathExcluded(rel, excludedDirs, { caseInsensitive })) {
        skippedPrivate.push({ path: rel, reason: "excluded" });
        continue;
      }
      let raw = "";
      try {
        raw = readVaultFileStrict(vault, rel, { realVault });
      } catch {
        continue;
      }
      const parsed = parseMemoryFile(raw);
      if (!parsed) continue;
      if (parsed.scope !== "shared") continue;

      if (isPrivateFrontmatter(raw) || parsed.private) {
        skipped.push({ id: parsed.id, name: name.replace(/\.md$/i, ""), reason: "private" });
        continue;
      }
      if (parsed.state !== "有效" || parsed.status === "deprecated" || parsed.status === "rejected") {
        skipped.push({ id: parsed.id, name: name.replace(/\.md$/i, ""), reason: "inactive" });
        continue;
      }
      if (parsed.status === "proposed") {
        skipped.push({ id: parsed.id, name: name.replace(/\.md$/i, ""), reason: "proposed" });
        continue;
      }
      if (!isMemoryCurrent(parsed, { includeStale: false, includeProposed: false })) {
        skipped.push({ id: parsed.id, name: name.replace(/\.md$/i, ""), reason: "stale" });
        continue;
      }
      if (wantAudience && parsed.audience?.length && !parsed.audience.some((a) => a.toLowerCase() === wantAudience)) {
        skipped.push({ id: parsed.id, name: name.replace(/\.md$/i, ""), reason: "audience" });
        continue;
      }
      if (!writable(name)) continue;
      selectedMemories.push({ fileName: name, relPath: rel, entry: parsed, raw });
    }
  }

  const dataDir = readPluginConfig(vault, { configDir }).dataDir;
  const selectedNotes = [];
  for (const rawNotePath of extraNotePaths || []) {
    const normRel = normalizeRelPath(rawNotePath);
    if (!normRel) continue;
    if (isPathExcluded(normRel, excludedDirs, { caseInsensitive })) {
      skippedPrivate.push({ path: normRel, reason: "excluded" });
      continue;
    }
    let raw = "";
    try {
      raw = readVaultFileStrict(vault, normRel, { realVault });
    } catch {
      skipped.push({ id: normRel, name: normRel, reason: "unreadable" });
      continue;
    }
    if (isPrivateFrontmatter(raw)) {
      skippedPrivate.push({ path: normRel, reason: "private" });
      continue;
    }
    const safeRel = sanitizeExportRelPath(normRel);
    const destRel = `notes/${safeRel}`;
    if (!writable(destRel)) continue;
    selectedNotes.push({
      id: `note:${normRel}`,
      sourceRel: normRel,
      destRel,
      title: normRel.replace(/\.md$/i, "").split("/").pop(),
      raw,
    });
  }

  const sharedTargetMap = new Map();
  for (const m of selectedMemories) {
    const stem = m.fileName.replace(/\.md$/i, "");
    const keys = [
      m.relPath,
      m.relPath.replace(/\.md$/i, ""),
      m.fileName,
      stem,
      m.entry.id,
      m.entry.title,
    ];
    for (const k of keys) {
      const clean = normalizeRelPath(k).toLowerCase();
      if (clean && !sharedTargetMap.has(clean)) sharedTargetMap.set(clean, m.fileName);
    }
  }
  const baseCounts = new Map();
  for (const n of selectedNotes) {
    const b = n.title.toLowerCase();
    baseCounts.set(b, (baseCounts.get(b) || 0) + 1);
  }
  for (const n of selectedNotes) {
    const fullLow = n.sourceRel.toLowerCase();
    sharedTargetMap.set(fullLow, n.destRel);
    sharedTargetMap.set(fullLow.replace(/\.md$/i, ""), n.destRel);
    const b = n.title.toLowerCase();
    if (baseCounts.get(b) === 1 && !sharedTargetMap.has(b)) sharedTargetMap.set(b, n.destRel);
  }

  const isPrivateTarget = buildPrivateTargetChecker(vault, { excludedDirs, configDir });
  let redactedSources = 0;

  const filesToWrite = [];
  const nextRecords = {};
  const added = [];
  const updated = [];
  const unchanged = [];
  const memoryIndexItems = [];
  const noteIndexItems = [];

  for (const m of selectedMemories) {
    const e = m.entry;
    const linkCtx = { sharedTargetMap, isPrivateTarget, currentRelDir: ".", portable };

    const rewrittenSources = [];
    for (const s of e.sources || []) {
      const r = sanitizeSharedSourceLine(s, linkCtx);
      if (r.redacted) redactedSources++;
      if (r.text) rewrittenSources.push(r.text);
    }
    const rewrittenSourceNotes = [];
    for (const sn of e.sourceNotes || []) {
      const r = sanitizeSharedSourceLine(sn, linkCtx);
      if (r.redacted) redactedSources++;
      if (r.text) rewrittenSourceNotes.push(r.text);
    }
    const safe = value => rewritePortableLinks(value || "", linkCtx);
    const rewrittenBody = rewritePortableLinks(e.text, linkCtx);
    const safeTitle = rewritePortableLinks(e.title || rewrittenBody.slice(0, 48), linkCtx);
    const baseMd = serializeMemoryFile({
      id: e.id,
      kind: e.kind,
      text: rewrittenBody,
      description: safe(e.description),
      state: e.state,
      status: e.status,
      statusAt: e.statusAt,
      date: e.date,
      eventDate: e.eventDate,
      sources: rewrittenSources,
      sourceNotes: rewrittenSourceNotes,
      concepts: sanitizeGraphLinks(e.concepts, linkCtx),
      extends: sanitizeGraphLinks(e.extends, linkCtx),
      projectLink: sanitizeGraphLinks(e.projectLink ? [e.projectLink] : [], linkCtx)[0] || "",
      conflictsWith: sanitizeGraphLinks(e.conflictsWith, linkCtx),
      supersedes: sanitizeGraphLinks(e.supersedes, linkCtx),
      supersededBy: sanitizeGraphLinks(e.supersededBy ? [e.supersededBy] : [], linkCtx)[0] || "",
      project: safe(e.project),
      appliesTo: safe(e.appliesTo),
      domain: safe(e.domain),
      tags: e.tags.map(safe),
      provenance: e.provenance,
      generatedBy: safe(e.generatedBy),
      verifiedRecords: e.verifiedRecords.map(r => ({ ...r, by: safe(r.by) })),
      verified: e.verified,
      verifiedBy: safe(e.verifiedBy),
      verifiedAt: e.verifiedAt,
      alwaysInject: e.alwaysInject,
      verdict: e.verdict,
      validFrom: e.validFrom,
      validUntil: e.validUntil,
      staleAfter: e.staleAfter,
      private: false,
      scope: "shared",
      audience: e.audience.map(safe),
    });

    const contentHash = hashDeterministic(baseMd);
    const prev = prevManifest.records?.[e.id];
    const isUnchanged = Boolean(prev && prev.content_hash === contentHash && prev.file === m.fileName);
    const publishedAt = isUnchanged && prev.published_at ? prev.published_at : nowIso;
    const finalMd = appendPublishFrontmatter(baseMd, {
      publishedFrom: e.id,
      contentHash,
      publishedAt,
    });

    nextRecords[e.id] = {
      file: m.fileName,
      file_hash: hashDeterministic(finalMd),
      content_hash: contentHash,
      published_at: publishedAt,
      kind: e.kind,
      title: safeTitle,
      source_type: "memory",
    };
    memoryIndexItems.push({
      id: e.id,
      title: safeTitle,
      file: m.fileName,
      kind: e.kind,
      project: safe(e.project),
      audience: e.audience || [],
    });

    const destAbs = path.join(outDir, m.fileName);
    const diskExists = fs.existsSync(destAbs);
    if (!prev) {
      added.push({ id: e.id, file: m.fileName, title: safeTitle });
      filesToWrite.push({ rel: m.fileName, abs: destAbs, content: finalMd });
    } else if (!isUnchanged || !diskExists) {
      updated.push({ id: e.id, file: m.fileName, title: safeTitle });
      filesToWrite.push({ rel: m.fileName, abs: destAbs, content: finalMd });
    } else {
      unchanged.push({ id: e.id, file: m.fileName, title: safeTitle });
    }
  }

  for (const n of selectedNotes) {
    const linkCtx = {
      sharedTargetMap,
      isPrivateTarget,
      currentRelDir: path.posix.dirname(n.destRel),
      portable,
    };
    const finalNote = cleanUserNoteForExport(n.raw, { ...linkCtx, dataDir });
    const contentHash = hashDeterministic(finalNote);
    const prev = prevManifest.records?.[n.id];
    const isUnchanged = Boolean(prev && prev.content_hash === contentHash && prev.file === n.destRel);
    const publishedAt = isUnchanged && prev.published_at ? prev.published_at : nowIso;

    nextRecords[n.id] = {
      file: n.destRel,
      content_hash: contentHash,
      published_at: publishedAt,
      kind: "note",
      title: n.title,
      source_type: "note",
    };
    noteIndexItems.push({ id: n.id, title: n.title, file: n.destRel });

    const destAbs = path.join(outDir, ...n.destRel.split("/"));
    const diskExists = fs.existsSync(destAbs);
    if (!prev) {
      added.push({ id: n.id, file: n.destRel, title: n.title });
      filesToWrite.push({ rel: n.destRel, abs: destAbs, content: finalNote });
    } else if (!isUnchanged || !diskExists) {
      updated.push({ id: n.id, file: n.destRel, title: n.title });
      filesToWrite.push({ rel: n.destRel, abs: destAbs, content: finalNote });
    } else {
      unchanged.push({ id: n.id, file: n.destRel, title: n.title });
    }
  }

  const removed = [];
  const filesToDelete = [];
  const activeRelSet = new Set(Object.values(nextRecords).map((r) => r.file));
  for (const [id, prev] of Object.entries(prevManifest.records || {})) {
    const nextRec = nextRecords[id];
    if (!nextRec) {
      removed.push({ id, file: prev.file, title: prev.title || prev.file });
      if (prev.file && !activeRelSet.has(prev.file) && writable(prev.file)) {
        filesToDelete.push({ rel: prev.file, abs: path.join(outDir, ...prev.file.split("/")) });
      }
    } else if (prev.file && prev.file !== nextRec.file && !activeRelSet.has(prev.file) && writable(prev.file)) {
      filesToDelete.push({ rel: prev.file, abs: path.join(outDir, ...prev.file.split("/")) });
    }
  }

  const indexContent = renderSharedIndex({ memoryItems: memoryIndexItems, noteItems: noteIndexItems, audience });
  const indexFile = path.join(outDir, MEMORY_INDEX_FILE);
  const indexStat = fs.lstatSync(indexFile, { throwIfNoEntry: false });
  if (indexStat) {
    const raw = indexStat.isFile() ? fs.readFileSync(indexFile, "utf8") : null;
    if (raw !== indexContent && (!raw || hashDeterministic(raw) !== prevManifest.indexHash)) conflicts.add(MEMORY_INDEX_FILE);
  }
  const manifestContent = renderPublishedManifest(nextRecords, { audience, indexHash: hashDeterministic(indexContent) });

  return {
    outDir,
    added,
    updated,
    unchanged,
    removed,
    skipped,
    skippedPrivate,
    redactedSources,
    filesToWrite,
    filesToDelete,
    indexContent,
    manifestContent,
    conflicts: [...conflicts],
    totalPublished: Object.keys(nextRecords).length,
  };
}

export function publishSharedMemory(vault, opts = {}) {
  const plan = planSharedMemoryPublish(vault, opts);
  const outDir = plan.outDir;
  const realVault = realPathSafe(vault);
  const outParent = resolveNearestRealPath(outDir);
  if (!opts.externalDir && !isPathContainedIn(realVault, outParent, { caseInsensitive: isCaseInsensitiveFs(realVault) })) {
    throw new Error(`共享目录越界：${outDir}`);
  }
  fs.mkdirSync(outDir, { recursive: true });
  const realOut = realPathSafe(outDir);

  let written = 0;
  let deleted = 0;
  const outCaseInsensitive = isCaseInsensitiveFs(realOut);
  const assertNoEscape = (absPath) => {
    if (!isPathContainedIn(realOut, resolveNearestRealPath(absPath), { caseInsensitive: outCaseInsensitive })) {
      throw new Error(`共享目录越界：${absPath}`);
    }
    const targetDir = path.dirname(absPath);
    const rel = path.relative(outDir, targetDir);
    if (rel && (rel.startsWith("..") || path.isAbsolute(rel))) {
      throw new Error(`共享目录越界：${absPath}`);
    }
    if (rel) {
      let cur = realOut;
      for (const seg of rel.split(path.sep).filter(Boolean)) {
        cur = path.join(cur, seg);
        const segLst = fs.lstatSync(cur, { throwIfNoEntry: false });
        if (segLst?.isSymbolicLink()) throw new Error(`拒绝写入符号链接目录：${cur}`);
      }
    }
  };
  const writeIfChanged = (absPath, content) => {
    assertNoEscape(absPath);
    const targetDir = path.dirname(absPath);
    fs.mkdirSync(targetDir, { recursive: true });
    const lst = fs.lstatSync(absPath, { throwIfNoEntry: false });
    if (lst?.isSymbolicLink()) throw new Error(`拒绝覆盖符号链接：${absPath}`);
    const prev = lst?.isFile() ? fs.readFileSync(absPath, "utf8") : null;
    if (prev === content) return false;
    writeAtomicSync(absPath, content);
    written++;
    return true;
  };

  for (const f of plan.filesToWrite) {
    writeIfChanged(f.abs, f.content);
  }
  for (const d of plan.filesToDelete) {
    const lst = fs.lstatSync(d.abs, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink() || !lst.isFile()) continue;
    if (!isPathContainedIn(realOut, realPathSafe(d.abs), { caseInsensitive: isCaseInsensitiveFs(realOut) })) continue;
    fs.unlinkSync(d.abs);
    deleted++;
  }

  if (!plan.conflicts.includes(MEMORY_INDEX_FILE)) writeIfChanged(path.join(outDir, MEMORY_INDEX_FILE), plan.indexContent);
  writeIfChanged(path.join(outDir, MEMORY_PUBLISHED_FILE), plan.manifestContent);

  return {
    ...plan,
    changed: written > 0 || deleted > 0,
    written,
    deleted,
  };
}

export function renderSharedSnapshotFromDir(sharedDir) {
  const header = "<!-- Agent Deck shared memory: generated from published layer -->\n" +
    "> 由 Agent Deck 共享记忆层生成。仅供参考，用户本次明确表达优先；`audience` 仅作发布时筛选，不是访问控制。\n\n";
  const blocks = [];
  for (const parsed of loadPublishedEntries(sharedDir)) {
    const label = parsed.type || parsed.kind || "记忆";
    const meta = [parsed.project ? `项目:${parsed.project}` : "", parsed.date || ""].filter(Boolean).join(" · ");
    blocks.push(`- **${label}**：${parsed.text}${meta ? `（${meta}）` : ""}`);
    for (const s of parsed.sources || []) {
      blocks.push(`  - 来源：${s}`);
    }
  }
  return `${header}${blocks.length ? blocks.join("\n") : "（暂无已发布共享记忆）"}\n`;
}

export function formatPublishPreview(plan) {
  if (!plan) return "无法生成发布预览。";
  const lines = [
    `发布目标：${plan.outDir}`,
    `摘要：+新增 ${plan.added.length} · ~更新 ${plan.updated.length} · -撤销删除 ${plan.removed.length} · =未变 ${plan.unchanged.length} · !跳过 ${plan.skipped.length + plan.skippedPrivate.length}${plan.redactedSources ? ` · 已脱敏私密来源 ${plan.redactedSources} 处` : ""}`,
  ];
  const pushList = (label, arr, fmt) => {
    if (!arr?.length) return;
    lines.push("", `${label}（${arr.length}）：`);
    for (const item of arr.slice(0, 20)) lines.push(`- ${fmt(item)}`);
    if (arr.length > 20) lines.push(`- … 另有 ${arr.length - 20} 条`);
  };
  pushList("已保留冲突文件", plan.conflicts, x => x);
  pushList("新增", plan.added, (x) => `${x.title || x.file} → ${x.file}`);
  pushList("更新", plan.updated, (x) => `${x.title || x.file} → ${x.file}`);
  pushList("撤销删除", plan.removed, (x) => `${x.title || x.file}（${x.file}）`);
  pushList("跳过", [...plan.skipped, ...plan.skippedPrivate], (x) => `${x.name || x.path || x.id}（${x.reason}）`);
  return lines.join("\n");
}
