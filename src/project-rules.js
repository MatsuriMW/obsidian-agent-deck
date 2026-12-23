// Bidirectional sync between workspace project rules (AGENTS.md / CLAUDE.md) and Agent Deck UI.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { t } from "./i18n.js";
import {
  detectEol,
  isAbsPath,
  normalizeEol,
  normalizeProjectFolder,
  pathBase,
  pathKey,
  restoreEol,
  stripBom,
  stripWinPrefix,
  writeAtomicSync,
} from "./infra/platform.js";

export const PROJECT_RULE_FILENAMES = Object.freeze(["AGENTS.md", "CLAUDE.md"]);

const ROUTE_MARKER = "<!-- agent-deck-project:v1 ";
const ROUTE_END_MARKER = "<!-- /agent-deck-project -->";
const NON_GOAL_HEADING_RE = /\bnon[-\s]?goals?\b|非目标|非目標/i;
const GOAL_HEADING_RE = /\bgoals?\b|项目目标|專案目標|^目标(?:\b|[\s（(：:])|^目標(?:\b|[\s（(：:])/i;
const FENCE_RE = /^\s*(`{3,}|~{3,})/;
const ATX_HEADING_RE = /^(#{1,6})\s+(.+?)\s*#*\s*$/;

const ruleSnapshotCache = new Map();

function shaPrefix(bytes) {
  return createHash("sha256").update(bytes).digest("hex").slice(0, 16);
}

function isValidUtf8Bytes(bytes, text) {
  return Buffer.from(text, "utf8").equals(bytes) && !text.includes("\0");
}

function cleanSingleLineMarkdown(raw = "") {
  return String(raw || "")
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX/-]\]\s+)?/, "")
    .replace(/\*\*([^*]+)\*\*/g, "$1")
    .replace(/__([^_]+)__/g, "$1")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim();
}

function truncateText(text = "", max = 180) {
  const s = String(text || "").trim();
  if (!s || s.length <= max) return s;
  return `${s.slice(0, max - 1).trimEnd()}…`;
}

function toPreviewText(sectionRaw = "", max = 180) {
  const lines = String(sectionRaw || "")
    .split("\n")
    .map((line) => cleanSingleLineMarkdown(line))
    .filter(Boolean);
  return truncateText(lines.join(" · "), max);
}

function trimBlankBoundaries(lines = []) {
  let start = 0;
  let end = lines.length;
  while (start < end && !lines[start].trim()) start += 1;
  while (end > start && !lines[end - 1].trim()) end -= 1;
  return lines.slice(start, end);
}

function classifyRuleHeading(text = "") {
  const cleaned = String(text || "").replace(/\*\*|__|`|\s*#+\s*$/g, "").trim();
  if (!cleaned) return "";
  if (NON_GOAL_HEADING_RE.test(cleaned)) return "nonGoals";
  if (GOAL_HEADING_RE.test(cleaned)) return "goals";
  return "";
}

/**
 * Inspect `cwd` for `AGENTS.md` and `CLAUDE.md`, deduplicating same-target symlinks and avoiding shadowing.
 */
export function resolveProjectRuleFiles(cwd = "", { preferredFile = "" } = {}) {
  const dir = normalizeProjectFolder(cwd);
  if (!dir || !isAbsPath(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    return { cwd: "", hasLocalDir: false, files: [], activeFile: "" };
  }

  const files = [];
  const seenTargets = new Set();
  for (const name of PROJECT_RULE_FILENAMES) {
    const filePath = path.join(dir, name);
    const lstat = fs.lstatSync(filePath, { throwIfNoEntry: false });
    if (!lstat) continue;
    const stat = fs.statSync(filePath, { throwIfNoEntry: false });
    if (!stat?.isFile()) continue;
    let realPath = filePath;
    try {
      realPath = stripWinPrefix(fs.realpathSync(filePath));
    } catch {
      continue;
    }
    const targetKey = pathKey(realPath);
    if (seenTargets.has(targetKey)) continue;
    seenTargets.add(targetKey);
    files.push({
      name,
      filePath,
      realPath,
      mtimeMs: Number(stat.mtimeMs) || 0,
      size: Number(stat.size) || 0,
    });
  }

  const preferred = preferredFile && files.find((f) => f.name === preferredFile);
  const active = preferred || files[0] || null;
  return {
    cwd: dir,
    hasLocalDir: true,
    files,
    activeFile: active?.name || "",
  };
}

/**
 * Extract `Goals` / `Non-Goals` sections (plus a fallback summary when absent) without reading code fences or route blocks.
 */
export function parseProjectRuleMarkdown(raw = "") {
  const lf = normalizeEol(stripBom(raw));
  const lines = lf.split("\n");
  const routeLineIndexes = new Set();

  let inFence = false;
  let fenceChar = "";
  let fenceLen = 0;
  let inComment = false;
  let inRouteBlock = false;
  let activeSec = null;
  let goalsSection = null;
  let nonGoalsSection = null;
  const summaryCandidates = [];
  let firstH1Line = -1;

  const closeSection = (lineIdx) => {
    if (!activeSec) return;
    activeSec.bodyEnd = lineIdx;
    activeSec = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];

    if (inRouteBlock) {
      routeLineIndexes.add(i);
      if (line.includes(ROUTE_END_MARKER)) inRouteBlock = false;
      continue;
    }

    if (!inFence && line.includes(ROUTE_MARKER)) {
      closeSection(i);
      routeLineIndexes.add(i);
      if (!line.includes(ROUTE_END_MARKER)) inRouteBlock = true;
      continue;
    }

    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch && !inComment) {
      const marker = fenceMatch[1];
      if (!inFence) {
        inFence = true;
        fenceChar = marker[0];
        fenceLen = marker.length;
        continue;
      }
      if (marker[0] === fenceChar && marker.length >= fenceLen && !line.slice(fenceMatch[0].length).trim()) {
        inFence = false;
        fenceChar = "";
        fenceLen = 0;
        continue;
      }
    }
    if (inFence) continue;

    if (inComment) {
      if (line.includes("-->")) inComment = false;
      continue;
    }
    if (/^\s*<!--/.test(line)) {
      if (!line.includes("-->")) inComment = true;
      continue;
    }

    const hMatch = ATX_HEADING_RE.exec(line);
    if (hMatch) {
      const level = hMatch[1].length;
      if (level === 1 && firstH1Line < 0) firstH1Line = i;
      if (activeSec && level <= activeSec.level) closeSection(i);
      const kind = classifyRuleHeading(hMatch[2]);
      if (kind === "goals" && !goalsSection) {
        goalsSection = { kind, level, headingLine: i, bodyStart: i + 1, bodyEnd: lines.length };
        activeSec = goalsSection;
      } else if (kind === "nonGoals" && !nonGoalsSection) {
        nonGoalsSection = { kind, level, headingLine: i, bodyStart: i + 1, bodyEnd: lines.length };
        activeSec = nonGoalsSection;
      }
      continue;
    }

    if (summaryCandidates.length < 2 && !routeLineIndexes.has(i)) {
      const trimmed = line.trim();
      if (trimmed && !/^---+$/.test(trimmed) && !/^\|[\s:-]+\|/.test(trimmed) && !/^>/.test(trimmed)) {
        const clean = cleanSingleLineMarkdown(trimmed);
        if (clean) summaryCandidates.push(clean);
      }
    }
  }
  closeSection(lines.length);

  const readBody = (sec) => (sec
    ? trimBlankBoundaries(lines.slice(sec.bodyStart, sec.bodyEnd)).join("\n")
    : "");
  const goals = readBody(goalsSection);
  const nonGoals = readBody(nonGoalsSection);

  return {
    hasGoalsSection: Boolean(goalsSection),
    hasNonGoalsSection: Boolean(nonGoalsSection),
    goals,
    nonGoals,
    goalsPreview: toPreviewText(goals),
    nonGoalsPreview: toPreviewText(nonGoals),
    summary: truncateText(summaryCandidates.join(" · "), 160),
    goalsSection,
    nonGoalsSection,
    firstH1Line,
  };
}

function spliceSectionBody(lines, section, nextBody) {
  const before = lines.slice(0, section.bodyStart);
  const after = lines.slice(section.bodyEnd);
  while (before.length > section.headingLine + 1 && !before[before.length - 1].trim()) before.pop();
  while (after.length && !after[0].trim()) after.shift();
  const trimmed = normalizeEol(String(nextBody ?? "")).trim();
  const bodyLines = trimmed ? ["", ...trimmed.split("\n")] : [];
  const gapAfter = after.length ? [""] : [];
  return [...before, ...bodyLines, ...gapAfter, ...after];
}

function findSectionInsertIndex(lines, kind, parsed) {
  if (kind === "nonGoals" && parsed.goalsSection) {
    return parsed.goalsSection.bodyEnd;
  }
  if (parsed.firstH1Line >= 0 && parsed.firstH1Line <= 5) {
    return parsed.firstH1Line + 1;
  }
  const routeIdx = lines.findIndex((line) => line.includes(ROUTE_MARKER));
  if (routeIdx >= 0 && routeIdx <= 6) return routeIdx;
  return 0;
}

function insertNewSection(lines, kind, nextBody, parsed) {
  const trimmed = normalizeEol(String(nextBody ?? "")).trim();
  if (!trimmed) return lines;
  const heading = kind === "nonGoals" ? "## Non-Goals" : "## Goals";
  let idx = findSectionInsertIndex(lines, kind, parsed);
  while (idx > 0 && !lines[idx - 1].trim()) idx -= 1;
  const before = lines.slice(0, idx);
  const after = lines.slice(idx);
  while (after.length && !after[0].trim()) after.shift();
  const prefix = before.length ? [""] : [];
  const suffix = after.length ? [""] : [];
  return [...before, ...prefix, heading, "", ...trimmed.split("\n"), ...suffix, ...after];
}

/**
 * Update `Goals` and/or `Non-Goals` sections in place while preserving EOL, other sections, and route blocks.
 */
export function applyStructuredRuleEdits(raw = "", {
  goals = "",
  nonGoals = "",
  updateGoals = false,
  updateNonGoals = false,
} = {}) {
  const src = String(raw ?? "");
  const hasBom = src.startsWith("\uFEFF");
  const bodySrc = hasBom ? src.slice(1) : src;
  const eol = detectEol(bodySrc);
  const hadTrailingNewline = /(?:\r\n|\n)$/.test(bodySrc);
  let lines = normalizeEol(bodySrc).split("\n");
  if (hadTrailingNewline && lines.length > 1 && lines[lines.length - 1] === "") lines.pop();
  if (bodySrc === "") lines = [];

  if (updateGoals) {
    const parsed = parseProjectRuleMarkdown(lines.join("\n"));
    lines = parsed.goalsSection
      ? spliceSectionBody(lines, parsed.goalsSection, goals)
      : insertNewSection(lines, "goals", goals, parsed);
  }
  if (updateNonGoals) {
    const parsed = parseProjectRuleMarkdown(lines.join("\n"));
    lines = parsed.nonGoalsSection
      ? spliceSectionBody(lines, parsed.nonGoalsSection, nonGoals)
      : insertNewSection(lines, "nonGoals", nonGoals, parsed);
  }

  let outLf = lines.join("\n");
  if (outLf && (hadTrailingNewline || bodySrc === "")) outLf += "\n";
  const content = (hasBom ? "\uFEFF" : "") + restoreEol(outLf, eol);
  return { content, changed: content !== src };
}

/** Read and mtime-cache the active workspace rule file (`AGENTS.md` or `CLAUDE.md`) for `cwd`. */
export function readProjectRuleSnapshot(cwd = "", { preferredFile = "" } = {}) {
  const resolved = resolveProjectRuleFiles(cwd, { preferredFile });
  const active = resolved.files.find((f) => f.name === resolved.activeFile) || null;
  if (!active) {
    return {
      cwd: resolved.cwd,
      hasLocalDir: resolved.hasLocalDir,
      files: resolved.files,
      activeFile: "",
      filePath: "",
      realPath: "",
      exists: false,
      readable: false,
      error: "",
      raw: "",
      hash: "",
      mtimeMs: 0,
      parsed: parseProjectRuleMarkdown(""),
    };
  }

  const cacheKey = pathKey(active.realPath);
  const cached = ruleSnapshotCache.get(cacheKey);
  if (cached && cached.mtimeMs === active.mtimeMs && cached.size === active.size) {
    return {
      ...cached.snapshot,
      cwd: resolved.cwd,
      hasLocalDir: resolved.hasLocalDir,
      files: resolved.files,
      activeFile: active.name,
      filePath: active.filePath,
    };
  }

  let snapshot;
  try {
    const bytes = fs.readFileSync(active.realPath);
    const text = bytes.toString("utf8");
    if (!isValidUtf8Bytes(bytes, text)) {
      snapshot = {
        cwd: resolved.cwd,
        hasLocalDir: resolved.hasLocalDir,
        files: resolved.files,
        activeFile: active.name,
        filePath: active.filePath,
        realPath: active.realPath,
        exists: true,
        readable: false,
        error: t("规则文件不是有效的 UTF-8 文本"),
        raw: "",
        hash: "",
        mtimeMs: active.mtimeMs,
        parsed: parseProjectRuleMarkdown(""),
      };
    } else {
      snapshot = {
        cwd: resolved.cwd,
        hasLocalDir: resolved.hasLocalDir,
        files: resolved.files,
        activeFile: active.name,
        filePath: active.filePath,
        realPath: active.realPath,
        exists: true,
        readable: true,
        error: "",
        raw: text,
        hash: shaPrefix(bytes),
        mtimeMs: active.mtimeMs,
        parsed: parseProjectRuleMarkdown(text),
      };
    }
  } catch (err) {
    snapshot = {
      cwd: resolved.cwd,
      hasLocalDir: resolved.hasLocalDir,
      files: resolved.files,
      activeFile: active.name,
      filePath: active.filePath,
      realPath: active.realPath,
      exists: true,
      readable: false,
      error: err?.message || String(err),
      raw: "",
      hash: "",
      mtimeMs: active.mtimeMs,
      parsed: parseProjectRuleMarkdown(""),
    };
  }

  ruleSnapshotCache.set(cacheKey, {
    mtimeMs: active.mtimeMs,
    size: active.size,
    snapshot,
  });
  return snapshot;
}

/** Invalidate cached parsed rule snapshot for `filePath` (or all cached snapshots when empty). */
export function invalidateProjectRuleCache(filePath = "") {
  if (!filePath) {
    ruleSnapshotCache.clear();
    return;
  }
  try {
    const real = stripWinPrefix(fs.realpathSync(filePath));
    ruleSnapshotCache.delete(pathKey(real));
  } catch {
    ruleSnapshotCache.delete(pathKey(filePath));
  }
}

/** Atomically write `content` back to `filePath` (preserving symlinks) with external-edit conflict detection. */
export function writeProjectRuleFile(filePath, content, { expectedHash = null, force = false } = {}) {
  const lstat = fs.lstatSync(filePath, { throwIfNoEntry: false });
  const targetPath = lstat?.isSymbolicLink() ? stripWinPrefix(fs.realpathSync(filePath)) : filePath;
  const stat = fs.statSync(targetPath, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) {
    throw new Error(t("规则文件不是有效文件"));
  }
  if (stat && !force && expectedHash !== null) {
    const curBytes = fs.readFileSync(targetPath);
    if (shaPrefix(curBytes) !== expectedHash) {
      const conflict = /** @type {any} */ (new Error(t("规则文件在外部已被修改，请先重新加载或确认覆盖")));
      conflict.code = "RULE_CONFLICT";
      throw conflict;
    }
  }
  const nextText = String(content ?? "");
  if (nextText.includes("\0")) {
    throw new Error(t("规则文件不是有效的 UTF-8 文本"));
  }
  const mode = stat ? (stat.mode & 0o777) : 0o644;
  writeAtomicSync(targetPath, nextText, mode);
  invalidateProjectRuleCache(targetPath);
  const nextStat = fs.statSync(targetPath);
  return {
    hash: shaPrefix(Buffer.from(nextText, "utf8")),
    mtimeMs: Number(nextStat.mtimeMs) || 0,
    content: nextText,
  };
}

/** Create a starter `AGENTS.md` or `CLAUDE.md` exclusively (`wx`) inside `cwd`. */
export function createProjectRuleFile(cwd, filename = "AGENTS.md", { title = "", goals = "", nonGoals = "" } = {}) {
  if (!PROJECT_RULE_FILENAMES.includes(filename)) {
    throw new Error(`Unsupported rule filename: ${filename}`);
  }
  const dir = normalizeProjectFolder(cwd);
  if (!dir || !isAbsPath(dir) || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    throw new Error(t("请选择本地项目文件夹"));
  }
  const targetPath = path.join(dir, filename);
  const heading = String(title || pathBase(dir)).trim();
  const goalBody = String(goals || "").trim() || "- ";
  const nonGoalBody = String(nonGoals || "").trim() || "- ";
  const content = `# ${heading}\n\n## Goals\n\n${goalBody}\n\n## Non-Goals\n\n${nonGoalBody}\n`;
  fs.writeFileSync(targetPath, content, { encoding: "utf8", flag: "wx" });
  invalidateProjectRuleCache(targetPath);
  return readProjectRuleSnapshot(dir, { preferredFile: filename });
}

function dedupeRefList(list = [], { fsPath = false } = {}) {
  const out = [];
  const seen = new Set();
  for (const raw of Array.isArray(list) ? list : []) {
    const val = String(raw || "").trim();
    if (!val) continue;
    const key = fsPath ? pathKey(normalizeProjectFolder(val) || val) : val;
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(val);
  }
  return out;
}

/** Normalize and deduplicate project reference lists (`refNotes`, `refFiles`, `refFolders`). */
export function normalizeProjectRefs(detail = {}) {
  return {
    refNotes: dedupeRefList(detail?.refNotes, { fsPath: false }),
    refFiles: dedupeRefList(detail?.refFiles, { fsPath: true }),
    refFolders: dedupeRefList(detail?.refFolders, { fsPath: true }),
  };
}

/** Return total reference item count across vault notes, local files, and folders. */
export function countProjectRefs(detail = {}) {
  const { refNotes, refFiles, refFolders } = normalizeProjectRefs(detail);
  return refNotes.length + refFiles.length + refFolders.length;
}

/** Resolve live project rules from disk merged with Obsidian-local remark and reference materials. */
export function resolveEffectiveProjectMeta(detail = {}, cwd = "") {
  const rule = readProjectRuleSnapshot(cwd);
  const liveReady = Boolean(rule.exists && rule.readable);
  const hasGoals = liveReady && rule.parsed.hasGoalsSection;
  const hasNonGoals = liveReady && rule.parsed.hasNonGoalsSection;
  const { refNotes, refFiles, refFolders } = normalizeProjectRefs(detail);
  return {
    goals: hasGoals ? rule.parsed.goals : String(detail?.goals || ""),
    goalsPreview: hasGoals ? rule.parsed.goalsPreview : String(detail?.goals || ""),
    nonGoals: hasNonGoals ? rule.parsed.nonGoals : String(detail?.nonGoals || ""),
    nonGoalsPreview: hasNonGoals ? rule.parsed.nonGoalsPreview : String(detail?.nonGoals || ""),
    ruleFile: liveReady ? rule.activeFile : "",
    ruleSummary: liveReady && !hasGoals && !hasNonGoals ? rule.parsed.summary : "",
    remark: String(detail?.remark || ""),
    refNotes,
    refFiles,
    refFolders,
  };
}
