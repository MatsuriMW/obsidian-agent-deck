// Cross-agent task handoff parser, local deliverable verifier, prompt brief formatter,
// and append-only `status: proposed` handoff proposal store.
// Pure Node module: zero Obsidian / Electron / i18n dependencies.

import { DEFAULT_PATHS, legacyDataPaths, resolveDataPaths } from "../memory/store.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cx } from "./lang.js";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expandHome, guardWinReservedFilename } from "../infra/platform.js";
import { fencedLines, frontmatterEnd, parseFrontmatterBlock, safeDecodeUri, width, yamlStr } from "../core/outline.js";
import { isCaseInsensitiveFs, isPathContainedIn, normalizeRelPath, readPluginConfig, readVaultFileStrict, realPathSafe } from "./config.js";
import { cleanUserNoteLine, outputLinkKind, isHandoffHeaderLine } from "./note-hygiene.js";

export const HANDOFF_PROPOSALS_DIR = DEFAULT_PATHS.handoffDir;

const FIELD_PATTERNS = [
  { key: "constraints", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:🚧\s*|🔒\s*)?(?:\*\*|__)?(?:(?:🚧|🔒)\s*)?(?:硬约束|约束|Constraints?)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "rejectedApproaches", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:🚫\s*)?(?:\*\*|__)?(?:🚫\s*)?(?:已否定方案|已否定|避免|Rejected(?:\s+Approaches?)?)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "deliverables", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:📦\s*)?(?:\*\*|__)?(?:📦\s*)?(?:产物|Artifacts?|Deliverables?)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "done", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:✅\s*)?(?:\*\*|__)?(?:✅\s*)?(?:已完成|Done)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "checks", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:🧪\s*)?(?:\*\*|__)?(?:🧪\s*)?(?:验证|Verified|Checks?)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "next", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:⏭️?\s*)?(?:\*\*|__)?(?:⏭️?\s*)?(?:待办|Next|Todo)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "cwd", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:📁\s*)?(?:\*\*|__)?(?:📁\s*)?(?:工作目录|CWD)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
  { key: "version", re: /^\s*(?:[-*+]|\d+[.)])\s+(?:📌\s*)?(?:\*\*|__)?(?:📌\s*)?(?:版本|Branch|Commit|Version)(?:\*\*|__)?\s*[：:]\s*(.*)$/i },
];

const BULLET_CONTENT_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const ANSWER_LINK_RE = /\[\[([^\]|\n#]+\/Answers\/[^\]|#]+)(?:#[^\]|\n]*)?(?:\|[^\]]*)?\]\]/i;
const VERSION_HINT_RE = /\((v\d+(?:\.\d+)*|r\d+|@[a-z0-9._-]+)\)\s*$|@([a-f0-9]{7,40}|v\d+(?:\.\d+)*)\b/i;

function stripWrappingQuotesAndTicks(s) {
  return String(s || "").trim().replace(/^`([^`]+)`$/, "$1").replace(/^["'](.*)["']$/, "$1").trim();
}

function parseDeliverableItem(rawText) {
  const clean = cleanUserNoteLine(String(rawText || "").trim());
  if (!clean) return null;

  let extractedPath = "";
  let label = "";
  let isWikilink = false;
  let isExternal = false;

  const mdLink = /\[([^\]]*)\]\(([^)\s]+(?:\s+[^)]*)?)\)/.exec(clean);
  if (mdLink) {
    label = mdLink[1].trim();
    const target = mdLink[2].trim();
    if (/^https?:\/\//i.test(target)) {
      isExternal = true;
      extractedPath = target;
    } else if (/^file:\/\//i.test(target)) {
      try {
        extractedPath = fileURLToPath(target.split("#")[0]);
      } catch {
        extractedPath = safeDecodeUri(target.replace(/^file:\/\//i, "").split("#")[0]);
      }
    } else {
      extractedPath = safeDecodeUri(target.split("#")[0]);
    }
  } else {
    const codeMatch = /`([^`]+)`/.exec(clean);
    if (codeMatch && (/[\\/]/.test(codeMatch[1]) || /\.[a-z0-9]{1,8}$/i.test(codeMatch[1]))) {
      extractedPath = codeMatch[1].trim();
    } else {
      const wikiMatch = /\[\[([^\]|#]+)(?:#([^\]|]+))?(?:\|([^\]]+))?\]\]/.exec(clean);
      if (wikiMatch) {
        isWikilink = true;
        extractedPath = wikiMatch[1].trim();
        label = (wikiMatch[3] || wikiMatch[1]).trim();
      } else {
        const urlMatch = /(https?:\/\/[^\s,，;；()（）]+)/i.exec(clean);
        if (urlMatch) {
          isExternal = true;
          extractedPath = urlMatch[1].trim();
        } else {
          const bareMatch = /((?:~\/|\.\.?\/|\/|[A-Za-z]:[\\/])[^\s,，;；()（）]+|(?:[\w.-]+\/)+[\w.-]+|(?:^|[\s:：])([\w.-]+\.[A-Za-z0-9]{1,8})(?=\s|$|[,，;；()（）]))/.exec(clean);
          if (bareMatch) extractedPath = (bareMatch[2] || bareMatch[1]).trim();
        }
      }
    }
  }

  let version = "";
  const vm = VERSION_HINT_RE.exec(clean);
  if (vm) version = (vm[1] || vm[2] || "").replace(/^@/, "").trim();

  return {
    raw: clean,
    label: label || (extractedPath ? path.basename(extractedPath) : clean),
    path: extractedPath,
    version,
    isWikilink,
    isExternal,
  };
}

export function parseTaskHandoff(blockText = "", dataDir) {
  const lines = String(blockText || "").replace(/\r\n/g, "\n").split("\n");
  const fenced = fencedLines(lines);
  const constraints = [];
  const rejectedApproaches = [];
  const deliverables = [];
  const done = [];
  const checks = [];
  const next = [];
  const answers = [];
  let cwd = "";
  let version = "";
  let sawHandoffHeader = false;
  let activeField = "";
  let activeIndent = -1;

  const pushAnswer = (ref) => {
    const clean = normalizeRelPath(ref);
    if (clean && !answers.includes(clean)) answers.push(clean);
  };

  const pushFieldValue = (key, rawVal) => {
    const val = cleanUserNoteLine(String(rawVal || "").trim());
    if (!val) return;
    if (key === "cwd") {
      if (!cwd) cwd = stripWrappingQuotesAndTicks(val);
    } else if (key === "version") {
      if (!version) version = stripWrappingQuotesAndTicks(val);
    } else if (key === "constraints") {
      constraints.push(val);
    } else if (key === "rejectedApproaches") {
      rejectedApproaches.push(val);
    } else if (key === "deliverables") {
      const item = parseDeliverableItem(val);
      if (item) deliverables.push(item);
    } else if (key === "done") {
      done.push(val);
    } else if (key === "checks") {
      checks.push(val);
    } else if (key === "next") {
      next.push(val);
    }
  };

  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const rawLine = lines[i] || "";
    if (!rawLine.trim()) continue;
    const lineIndent = width(rawLine);

    const am = ANSWER_LINK_RE.exec(rawLine);
    if (am && outputLinkKind(am[1], dataDir) === "answersDir") pushAnswer(am[1]);

    if (isHandoffHeaderLine(rawLine)) {
      sawHandoffHeader = true;
      activeField = "";
      activeIndent = lineIndent;
      continue;
    }

    let matchedField = false;
    for (const { key, re } of FIELD_PATTERNS) {
      const fm = re.exec(rawLine);
      if (!fm) continue;
      matchedField = true;
      activeField = key;
      activeIndent = lineIndent;
      if (fm[1]?.trim()) pushFieldValue(key, fm[1]);
      break;
    }
    if (matchedField) continue;

    if (activeField && lineIndent > activeIndent) {
      const bm = BULLET_CONTENT_RE.exec(rawLine);
      const childVal = bm ? bm[1] : rawLine.trim();
      if (childVal) pushFieldValue(activeField, childVal);
    } else if (lineIndent <= activeIndent) {
      activeField = "";
      activeIndent = -1;
    }
  }

  const hasHandoff = Boolean(
    sawHandoffHeader
    || cwd
    || version
    || constraints.length
    || rejectedApproaches.length
    || deliverables.length
    || done.length
    || checks.length
    || next.length,
  );

  return {
    hasHandoff,
    cwd,
    version,
    constraints,
    rejectedApproaches,
    deliverables,
    done,
    checks,
    next,
    answers,
  };
}

function resolveCandidateFilePath(targetPath, { isWikilink = false, cwd = "", vaultPath = "", homeDir = os.homedir() } = {}) {
  if (!targetPath) return "";
  if (isWikilink) {
    if (!vaultPath) return "";
    const norm = normalizeRelPath(targetPath);
    const hasExt = /\.[a-z0-9]{1,8}$/i.test(norm);
    const withMd = hasExt ? norm : `${norm}.md`;
    const candMd = path.resolve(vaultPath, withMd);
    if (fs.existsSync(candMd)) return candMd;
    const candRaw = path.resolve(vaultPath, norm);
    return fs.existsSync(candRaw) ? candRaw : candMd;
  }

  const expanded = expandHome(targetPath, homeDir);
  if (path.isAbsolute(expanded) || /^[A-Za-z]:[\\/]/.test(expanded)) {
    return path.normalize(expanded);
  }
  const bases = [cwd, vaultPath].filter(Boolean);
  for (const base of bases) {
    const cand = path.resolve(base, expanded);
    if (fs.existsSync(cand)) return cand;
  }
  return bases.length ? path.resolve(bases[0], expanded) : expanded;
}

export function verifyDeliverables(deliverables = [], { cwd = "", vaultPath = "", homeDir = os.homedir() } = {}) {
  const items = [];
  let readyCount = 0;
  let totalLocal = 0;
  let externalCount = 0;

  for (const rawItem of deliverables || []) {
    const item = typeof rawItem === "string" ? parseDeliverableItem(rawItem) : rawItem;
    if (!item) continue;
    if (item.isExternal) {
      externalCount++;
      items.push({ ...item, status: "external", resolvedPath: item.path });
      continue;
    }
    if (!item.path) {
      items.push({ ...item, status: "unverified", resolvedPath: "" });
      continue;
    }
    totalLocal++;
    const resolvedPath = resolveCandidateFilePath(item.path, {
      isWikilink: Boolean(item.isWikilink),
      cwd,
      vaultPath,
      homeDir,
    });
    let st = null;
    try {
      st = resolvedPath ? fs.statSync(resolvedPath) : null;
    } catch {
      st = null;
    }
    if (!st) {
      items.push({ ...item, status: "missing", resolvedPath });
      continue;
    }
    const mtimeIso = st.mtime instanceof Date ? st.mtime.toISOString() : "";
    if (st.isDirectory()) {
      readyCount++;
      items.push({ ...item, status: "ready", isDirectory: true, sizeBytes: 0, mtimeIso, resolvedPath });
      continue;
    }
    if (st.size === 0) {
      items.push({ ...item, status: "empty", isDirectory: false, sizeBytes: 0, mtimeIso, resolvedPath });
      continue;
    }
    readyCount++;
    items.push({ ...item, status: "ready", isDirectory: false, sizeBytes: st.size, mtimeIso, resolvedPath });
  }

  let deliveryStatus = "reply-only";
  if (totalLocal > 0) {
    if (readyCount === totalLocal) deliveryStatus = "delivered";
    else if (readyCount > 0) deliveryStatus = "partial";
    else deliveryStatus = "missing";
  } else if (externalCount > 0) {
    deliveryStatus = "delivered";
  }

  return {
    items,
    readyCount,
    totalLocal,
    externalCount,
    deliveryStatus,
  };
}

function formatByteSize(bytes) {
  if (!Number.isFinite(bytes) || bytes <= 0) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isGitWorktreeDir(dir) {
  const raw = String(dir || "").trim();
  if (!raw) return false;
  try {
    let cur = path.resolve(expandHome(raw));
    while (cur) {
      const dotGit = path.join(cur, ".git");
      const st = fs.lstatSync(dotGit, { throwIfNoEntry: false });
      if (st) {
        if (st.isDirectory()) return false;
        if (!st.isFile()) return false;
        const fd = fs.openSync(dotGit, "r");
        try {
          const buf = Buffer.alloc(512);
          const n = fs.readSync(fd, buf, 0, 512, 0);
          const head = buf.slice(0, n).toString("utf8");
          return /^gitdir:\s*.*[/\\]worktrees[/\\]/im.test(head);
        } finally {
          fs.closeSync(fd);
        }
      }
      const parent = path.dirname(cur);
      if (parent === cur) break;
      cur = parent;
    }
  } catch { /* ignore invalid or unreadable paths */ }
  return false;
}

export function inspectGitWorktree(cwd, { maxFiles = 20, timeoutMs = 2000 } = {}) {
  const raw = String(cwd || "").trim();
  if (!raw) return null;
  const resolved = path.resolve(expandHome(raw));
  if (!fs.existsSync(resolved)) return null;
  let statusOut = "";
  try {
    statusOut = execFileSync("git", ["status", "--porcelain=v1", "-b"], {
      cwd: resolved,
      encoding: "utf8",
      timeout: timeoutMs,
      maxBuffer: 256 * 1024,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    });
  } catch {
    return null;
  }
  const rows = String(statusOut || "").replace(/\r\n/g, "\n").split("\n").filter((l) => l.length > 0);
  let branch = "";
  const dirtyRows = [];
  for (const row of rows) {
    if (!branch && row.startsWith("## ")) {
      const header = row.slice(3).trim();
      const unborn = /^No commits yet on (.+)$/.exec(header);
      if (unborn) branch = unborn[1].trim();
      else if (/^HEAD \(no branch\)/i.test(header)) branch = "HEAD (detached)";
      else branch = header.split("...")[0].trim();
      continue;
    }
    if (!row.startsWith("## ")) dirtyRows.push(row.replace(/\r$/, ""));
  }
  let head = "";
  try {
    head = execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: resolved,
      encoding: "utf8",
      timeout: timeoutMs,
      stdio: ["ignore", "pipe", "ignore"],
      windowsHide: true,
    }).trim();
  } catch {
    head = "";
  }
  const cap = Math.max(1, Number(maxFiles) || 20);
  return {
    branch,
    head,
    isWorktree: isGitWorktreeDir(resolved),
    dirtyFiles: dirtyRows.slice(0, cap),
    totalDirty: dirtyRows.length,
  };
}

export function formatHandoffSection(
  parsed = null,
  { verified = null, prevAgent = "", prevCwd = "", prevState = "", latestConclusion = "", answerRefs = [], gitState = null, lang = "zh" } = {},
) {
  const isEn = lang === "en";
  const t = (zh, en) => cx(lang, zh, en);
  const hasParsed = Boolean(parsed?.hasHandoff);
  const refs = Array.isArray(answerRefs) ? answerRefs.filter(Boolean) : [];
  if (!hasParsed && !prevAgent && !prevCwd && !latestConclusion && !refs.length && !(gitState && gitState.totalDirty > 0)) return "";

  const lines = [t("任务交接上下文（请基于已有进度与产物继续，勿从零重做）：", "Task Handoff Context (continue from existing progress and deliverables; do not restart from scratch):")];
  if (prevAgent || prevState) {
    const bits = [
      prevAgent ? t(`上一棒：${prevAgent}`, `Previous agent: ${prevAgent}`) : "",
      prevState ? t(`停下状态：${prevState}`, `Stopped state: ${prevState}`) : "",
    ].filter(Boolean);
    lines.push(`- ${bits.join(" · ")}`);
  }
  const effectiveCwd = parsed?.cwd || prevCwd;
  if (effectiveCwd) lines.push(t(`- 工作目录：\`${effectiveCwd}\``, `- Working directory: \`${effectiveCwd}\``));
  if (parsed?.version) lines.push(t(`- 版本 / 分支：${parsed.version}`, `- Version / branch: ${parsed.version}`));
  if (gitState) {
    const wt = gitState.isWorktree ? t("（git worktree）", " (git worktree)") : "";
    lines.push(t(
      `- Git 状态：分支 \`${gitState.branch || "HEAD"}\`${gitState.head ? ` @ \`${gitState.head}\`` : ""}${wt}`,
      `- Git status: branch \`${gitState.branch || "HEAD"}\`${gitState.head ? ` @ \`${gitState.head}\`` : ""}${wt}`,
    ));
    if (gitState.totalDirty > 0) {
      lines.push(t(
        `- 未提交改动（${gitState.totalDirty} 项，请直接在当前目录基础上继续，勿丢弃已有改动）：`,
        `- Uncommitted changes (${gitState.totalDirty} files; continue on top of them and do not discard):`,
      ));
      for (const item of gitState.dirtyFiles || []) lines.push(`  - \`${item}\``);
      if (gitState.totalDirty > (gitState.dirtyFiles?.length || 0)) {
        const more = gitState.totalDirty - gitState.dirtyFiles.length;
        lines.push(t(`  - …其余 ${more} 项`, `  - …${more} more`));
      }
    } else {
      lines.push(t("- 工作区状态：干净（无未提交改动）", "- Working tree: clean"));
    }
  }

  const checked = verified || (parsed?.deliverables?.length ? { items: parsed.deliverables.map((d) => ({ ...d, status: "unverified" })), readyCount: 0, totalLocal: 0, deliveryStatus: "reply-only" } : null);
  if (checked?.items?.length) {
    const statusText = checked.totalLocal > 0
      ? t(`已落盘 ${checked.readyCount}/${checked.totalLocal}`, `${checked.readyCount}/${checked.totalLocal} on disk`)
      : (checked.externalCount > 0 ? t(`外链 ${checked.externalCount} 项`, `${checked.externalCount} external link(s)`) : t("仅回复（未登记可校验路径）", "Reply only (no verifiable path)"));
    lines.push(t(`- 产物交付状态：${statusText}`, `- Deliverables: ${statusText}`));
    for (const item of checked.items) {
      const verTag = item.version ? (isEn ? ` (${item.version})` : `（${item.version}）`) : "";
      if (item.status === "ready") {
        const meta = item.isDirectory
          ? t(`目录${item.mtimeIso ? `，更新于 ${item.mtimeIso}` : ""}`, `dir${item.mtimeIso ? `, updated ${item.mtimeIso}` : ""}`)
          : t(`${formatByteSize(item.sizeBytes)}${item.mtimeIso ? `，更新于 ${item.mtimeIso}` : ""}`, `${formatByteSize(item.sizeBytes)}${item.mtimeIso ? `, updated ${item.mtimeIso}` : ""}`);
        lines.push(t(`  - [已就绪] ${item.label}${verTag}：\`${item.resolvedPath || item.path}\`（${meta}）`, `  - [ready] ${item.label}${verTag}: \`${item.resolvedPath || item.path}\` (${meta})`));
      } else if (item.status === "empty") {
        lines.push(t(`  - [空文件] ${item.label}${verTag}：\`${item.resolvedPath || item.path}\`（0 B，请核对是否未写入完成）`, `  - [empty] ${item.label}${verTag}: \`${item.resolvedPath || item.path}\` (0 B; verify write completed)`));
      } else if (item.status === "missing") {
        lines.push(t(`  - [缺失] ${item.label}${verTag}：\`${item.resolvedPath || item.path}\`（磁盘未找到，勿假定已完成）`, `  - [missing] ${item.label}${verTag}: \`${item.resolvedPath || item.path}\` (not found on disk; do not assume complete)`));
      } else if (item.status === "external") {
        lines.push(t(`  - [外链] ${item.label}${verTag}：${item.path}`, `  - [external] ${item.label}${verTag}: ${item.path}`));
      } else {
        lines.push(t(`  - [待核实] ${item.raw}`, `  - [unverified] ${item.raw}`));
      }
    }
  } else if (hasParsed || prevAgent) {
    lines.push(t("- 产物交付状态：仅回复（未登记产物）", "- Deliverables: reply only (none listed)"));
  }

  if (parsed?.constraints?.length) {
    lines.push(t("- 硬约束：", "- Hard constraints:"));
    for (const c of parsed.constraints) lines.push(`  - ${c}`);
  }
  if (parsed?.rejectedApproaches?.length) {
    lines.push(t("- 已否定方案（勿重试）：", "- Rejected approaches (do not retry):"));
    for (const r of parsed.rejectedApproaches) lines.push(`  - ${r}`);
  }
  if (parsed?.done?.length) {
    lines.push(t(`- 已完成：${parsed.done.join("；")}`, `- Completed: ${parsed.done.join("; ")}`));
  }
  if (parsed?.checks?.length) {
    lines.push(t(`- 已跑验证：${parsed.checks.join("；")}`, `- Checks: ${parsed.checks.join("; ")}`));
  }
  if (parsed?.next?.length) {
    lines.push(t(`- 待办 / 下一棒：${parsed.next.join("；")}`, `- Next steps: ${parsed.next.join("; ")}`));
  }
  if (latestConclusion) {
    lines.push(t(
      `- 上一棒结论摘要：${String(latestConclusion).replace(/\s+/g, " ").trim().slice(0, 400)}`,
      `- Previous summary: ${String(latestConclusion).replace(/\s+/g, " ").trim().slice(0, 400)}`,
    ));
  }
  if (refs.length) {
    lines.push(t(
      `- 完整回答归档：${refs.map((r) => `\`${r}\``).join("、")}`,
      `- Full reply archives: ${refs.map((r) => `\`${r}\``).join(", ")}`,
    ));
  }
  return lines.join("\n");
}

function asArray(val) {
  if (Array.isArray(val)) return val.map((v) => String(v || "").trim()).filter(Boolean);
  const single = String(val || "").trim();
  return single ? [single] : [];
}

export function renderHandoffTemplate({
  indent = "  ",
  cwd = "",
  version = "",
  constraints = [],
  rejectedApproaches = [],
  deliverables = [],
  done = [],
  checks = [],
  next = [],
  agent = "",
  summary = "",
} = {}) {
  const childIndent = `${indent}  `;
  const headerTag = [agent ? `来自 ${agent}` : "", summary ? String(summary).replace(/\s+/g, " ").trim() : ""].filter(Boolean).join(" · ");
  const lines = [`${indent}- 🔁 交接：${headerTag ? ` ${headerTag}` : ""}`.replace(/：\s+/, "： ")];
  if (!headerTag) lines[0] = `${indent}- 🔁 交接：`;
  if (cwd) lines.push(`${childIndent}- 📁 工作目录：\`${String(cwd).trim()}\``);
  if (version) lines.push(`${childIndent}- 📌 版本：${String(version).trim()}`);

  const constraintList = asArray(constraints);
  for (const c of constraintList) lines.push(`${childIndent}- 🔒 硬约束：${c}`);
  const rejectedList = asArray(rejectedApproaches);
  for (const r of rejectedList) lines.push(`${childIndent}- 🚫 已否定方案：${r}`);

  const delivList = asArray(deliverables);
  if (delivList.length) {
    for (const d of delivList) lines.push(`${childIndent}- 📦 产物：${d}`);
  } else {
    lines.push(`${childIndent}- 📦 产物：`);
  }

  const doneList = asArray(done);
  if (doneList.length) {
    for (const d of doneList) lines.push(`${childIndent}- ✅ 已完成：${d}`);
  } else {
    lines.push(`${childIndent}- ✅ 已完成：`);
  }

  const checkList = asArray(checks);
  if (checkList.length) {
    for (const c of checkList) lines.push(`${childIndent}- 🧪 验证：${c}`);
  } else {
    lines.push(`${childIndent}- 🧪 验证：`);
  }

  const nextList = asArray(next);
  if (nextList.length) {
    for (const n of nextList) lines.push(`${childIndent}- ⏭️ 待办：${n}`);
  } else {
    lines.push(`${childIndent}- ⏭️ 待办：`);
  }
  return lines.join("\n");
}

function sanitizeSlug(raw, maxLen = 32) {
  const cleaned = String(raw || "")
    .replace(/^.*\//, "")
    .replace(/\.md$/i, "")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, maxLen) || "task";
  return guardWinReservedFilename(cleaned);
}

const EXACT_BLOCK_ANCHOR_RE = /#\^([A-Za-z0-9_-]+)$/;

/**
 * Derive a deterministic canonical task identity from a user task reference.
 * Prevents substring collisions (e.g. `task-1` vs `task-10`, `#^abc` vs `#^abcdef`).
 * @param {string} rawRef
 */
export function normalizeCanonicalTaskId(rawRef = "") {
  const trimmed = String(rawRef || "").trim();
  const unwrapped = trimmed.replace(/^\[\[/, "").replace(/\]\]$/, "").split("|")[0].trim().replace(/\\/g, "/");
  if (!unwrapped) {
    return { canonicalTaskId: "", taskSlug: "task", taskIdHash8: "00000000", blockId: "", noteStem: "" };
  }
  const anchorMatch = EXACT_BLOCK_ANCHOR_RE.exec(unwrapped);
  const blockId = anchorMatch ? anchorMatch[1] : "";
  const notePart = anchorMatch ? unwrapped.slice(0, anchorMatch.index).trim() : unwrapped;
  const noteStem = notePart ? normalizeRelPath(notePart).replace(/\.md$/i, "") : "";
  const canonicalTaskId = blockId
    ? (noteStem ? `${noteStem}#^${blockId}` : `#^${blockId}`)
    : noteStem;
  const taskIdHash8 = createHash("sha256").update(canonicalTaskId.toLowerCase()).digest("hex").slice(0, 8);
  const taskSlug = sanitizeSlug(blockId || noteStem || canonicalTaskId, 24);
  return { canonicalTaskId, taskSlug, taskIdHash8, blockId, noteStem };
}

/**
 * Exact task identity predicate (zero substring `.includes()` matching).
 * @param {{ taskId?: string, taskRef?: string }} item
 * @param {string} wantRef
 */
export function exactTaskIdMatch(item, wantRef = "") {
  const want = normalizeCanonicalTaskId(wantRef);
  if (!want.canonicalTaskId) return false;
  const itemTaskIdRaw = String(item?.taskId || "").trim();
  const itemRefRaw = String(item?.taskRef || "").trim();
  const itemNorm = normalizeCanonicalTaskId(itemTaskIdRaw || itemRefRaw);
  if (!itemNorm.canonicalTaskId) return false;
  if (itemNorm.canonicalTaskId.toLowerCase() === want.canonicalTaskId.toLowerCase()) return true;
  if (itemRefRaw) {
    const refNorm = normalizeCanonicalTaskId(itemRefRaw);
    if (refNorm.canonicalTaskId.toLowerCase() === want.canonicalTaskId.toLowerCase()) return true;
    if (want.blockId && refNorm.blockId && refNorm.blockId.toLowerCase() === want.blockId.toLowerCase()) {
      if (!want.noteStem || !refNorm.noteStem || refNorm.noteStem.toLowerCase() === want.noteStem.toLowerCase()) return true;
    }
  }
  if (want.blockId && itemNorm.blockId && itemNorm.blockId.toLowerCase() === want.blockId.toLowerCase()) {
    if (!want.noteStem || !itemNorm.noteStem || itemNorm.noteStem.toLowerCase() === want.noteStem.toLowerCase()) return true;
  }
  return false;
}

function ensureSafeProposalDir(vault, proposalDir) {
  const realVault = realPathSafe(vault);
  const caseInsensitive = isCaseInsensitiveFs(realVault);
  const parts = proposalDir.split("/");
  let cur = realVault;
  for (const seg of parts) {
    cur = path.join(cur, seg);
    const lst = fs.lstatSync(cur, { throwIfNoEntry: false });
    if (lst) {
      if (lst.isSymbolicLink() || !lst.isDirectory()) {
        throw new Error(`交接提案目录不安全（禁止符号链接或同名文件）：${proposalDir}`);
      }
    } else {
      fs.mkdirSync(cur, { recursive: true });
    }
  }
  const realDir = realPathSafe(cur);
  if (!isPathContainedIn(realVault, realDir, { caseInsensitive })) {
    throw new Error(`交接提案目录越界：${proposalDir}`);
  }
  return { realVault, dir: realDir };
}

function checkpointSummaryOf(item) {
  if (!item) return "";
  const parsed = parseTaskHandoff(item.body || "");
  const bits = [];
  if (parsed.done.length) bits.push(`已完成：${parsed.done[0]}`);
  if (parsed.next.length) bits.push(`待办：${parsed.next[0]}`);
  if (!bits.length && item.body) bits.push(String(item.body).replace(/\s+/g, " ").trim().slice(0, 120));
  return bits.join("；").slice(0, 180);
}

function parseCheckpointRecord(vault, relPath, absPath, fileName, realVault) {
  const raw = readVaultFileStrict(vault, relPath, { realVault });
  const lines = raw.replace(/\r\n/g, "\n").split("\n");
  const fmEnd = frontmatterEnd(lines);
  const { meta } = parseFrontmatterBlock(lines);
  const status = String(meta.status || "").trim().toLowerCase() || "proposed";
  const body = lines.slice(fmEnd).join("\n").trim();
  const parsedBody = parseTaskHandoff(body);
  const taskRef = String(meta.task_ref || "").trim();
  const explicitTaskId = String(meta.task_id || "").trim();
  const taskId = explicitTaskId || normalizeCanonicalTaskId(taskRef).canonicalTaskId;
  const rawRev = Number(meta.revision);
  const revision = Number.isInteger(rawRev) && rawRev >= 0 ? rawRev : 0;
  const rawPrev = Number(meta.prev_revision);
  const prevRevision = Number.isInteger(rawPrev) && rawPrev >= 0 ? rawPrev : Math.max(0, revision - 1);
  const metaList = (val) => (Array.isArray(val) ? val.map((x) => String(x || "").trim()).filter(Boolean) : []);
  const constraints = metaList(meta.constraints).length ? metaList(meta.constraints) : parsedBody.constraints;
  const rejectedApproaches = metaList(meta.rejected_approaches).length ? metaList(meta.rejected_approaches) : parsedBody.rejectedApproaches;
  return {
    fileName,
    relPath,
    absPath,
    type: String(meta.type || "handoff-proposal").trim().toLowerCase(),
    status,
    taskId,
    taskRef,
    revision,
    prevRevision,
    idempotencyKey: String(meta.idempotency_key || "").trim(),
    payloadHash: String(meta.payload_hash || "").trim(),
    agent: String(meta.agent || "").trim(),
    cwd: String(meta.cwd || "").trim(),
    version: String(meta.version || "").trim(),
    constraints,
    rejectedApproaches,
    deliveryStatus: String(meta.delivery_status || "").trim(),
    createdAt: String(meta.created_at || "").trim(),
    body,
    raw,
  };
}

/**
 * Append-only `status: proposed` task checkpoint with deterministic `cp-<slug>-<id8>-r<NNNN>.md`
 * filenames, atomic `flag: "wx"` optimistic CAS, and idempotency replay protection.
 * @param {string} vault
 * @param {{ configDir?: string, taskRef?: string, expectedRevision?: number | null, idempotencyKey?: string, agent?: string, cwd?: string, version?: string, constraints?: string[], rejectedApproaches?: string[], deliverables?: string[], done?: string[], checks?: string[], next?: string[], summary?: string, now?: Date }} [opts]
 */
export function writeTaskCheckpoint(
  vault,
  {
    configDir = "",
    taskRef = "",
    expectedRevision = undefined,
    idempotencyKey = "",
    agent = "",
    cwd = "",
    version = "",
    constraints = [],
    rejectedApproaches = [],
    deliverables = [],
    done = [],
    checks = [],
    next = [],
    summary = "",
    now = new Date(),
  } = {},
) {
  const cleanRef = String(taskRef || "").trim();
  if (!cleanRef) throw new Error("缺少任务引用 task_ref");
  const identity = normalizeCanonicalTaskId(cleanRef);
  if (!identity.canonicalTaskId) throw new Error("无效的任务引用 task_ref");

  const constraintArr = asArray(constraints);
  const rejectedArr = asArray(rejectedApproaches);
  const delivArr = asArray(deliverables);
  const doneArr = asArray(done);
  const checkArr = asArray(checks);
  const nextArr = asArray(next);
  const cleanSummary = String(summary || "").trim();
  if (!constraintArr.length && !rejectedArr.length && !delivArr.length && !doneArr.length && !checkArr.length && !nextArr.length && !cleanSummary) {
    throw new Error("检查点至少需要包含一项硬约束、已否定方案、产物、已完成事项、验证结果、待办或摘要");
  }

  const parsedDeliverables = delivArr.map(parseDeliverableItem).filter(Boolean);
  const verified = verifyDeliverables(parsedDeliverables, { cwd, vaultPath: vault });
  const proposalDir = resolveDataPaths(readPluginConfig(vault, { configDir })).handoffDir;
  const { dir, realVault } = ensureSafeProposalDir(vault, proposalDir);

  const payloadHash = createHash("sha256")
    .update(JSON.stringify({
      taskId: identity.canonicalTaskId,
      agent: String(agent || "").trim(),
      cwd: String(cwd || "").trim(),
      version: String(version || "").trim(),
      constraintArr,
      rejectedArr,
      delivArr,
      doneArr,
      checkArr,
      nextArr,
      cleanSummary,
    }))
    .digest("hex")
    .slice(0, 16);
  const explicitKey = String(idempotencyKey || "").trim();
  const effectiveKey = explicitKey || payloadHash;

  const existing = listHandoffProposals(vault, {
    taskId: identity.canonicalTaskId,
    includeApplied: true,
    configDir,
  });
  const currentRevision = existing.reduce((max, item) => Math.max(max, Number(item.revision) || 0), 0);
  const latest = existing[0] || null;

  // Idempotency replay check before CAS conflict check
  const replayHit = explicitKey
    ? existing.find((item) => item.idempotencyKey && item.idempotencyKey === explicitKey)
    : (latest && latest.payloadHash && latest.payloadHash === payloadHash ? latest : null);
  if (replayHit) {
    return {
      ok: true,
      idempotent: true,
      taskId: identity.canonicalTaskId,
      revision: replayHit.revision,
      prevRevision: replayHit.prevRevision,
      path: replayHit.absPath,
      relPath: replayHit.relPath,
      deliveryStatus: replayHit.deliveryStatus || verified.deliveryStatus,
      verified,
      status: replayHit.status || "proposed",
    };
  }

  // Optimistic CAS check
  if (expectedRevision !== undefined && expectedRevision !== null) {
    const exp = Number(expectedRevision);
    if (!Number.isInteger(exp) || exp < 0) {
      throw new Error(`expected_revision 必须是非负整数，收到：${String(expectedRevision)}`);
    }
    if (exp !== currentRevision) {
      return {
        ok: false,
        code: "REVISION_CONFLICT",
        taskId: identity.canonicalTaskId,
        expectedRevision: exp,
        currentRevision,
        latestRelPath: latest?.relPath || "",
        latestSummary: checkpointSummaryOf(latest),
      };
    }
  }

  const dateObj = now instanceof Date ? now : new Date(now);
  const createdAt = Number.isNaN(dateObj.getTime()) ? new Date().toISOString() : dateObj.toISOString();
  const nextRevision = currentRevision + 1;
  const revTag = String(nextRevision).padStart(4, "0");
  const fileName = `cp-${identity.taskSlug}-${identity.taskIdHash8}-r${revTag}.md`;
  const relPath = `${proposalDir}/${fileName}`;
  const absPath = path.join(dir, fileName);

  const fm = [
    "---",
    "type: task-checkpoint",
    "status: proposed",
    "generated_by: agent-deck",
    `task_id: ${yamlStr(identity.canonicalTaskId)}`,
    `task_ref: ${yamlStr(cleanRef)}`,
    `revision: ${nextRevision}`,
    `prev_revision: ${currentRevision}`,
    `idempotency_key: ${yamlStr(effectiveKey)}`,
    `payload_hash: ${yamlStr(payloadHash)}`,
    ...(agent ? [`agent: ${yamlStr(agent)}`] : []),
    ...(cwd ? [`cwd: ${yamlStr(cwd)}`] : []),
    ...(version ? [`version: ${yamlStr(version)}`] : []),
    `delivery_status: ${verified.deliveryStatus}`,
    ...(constraintArr.length ? ["constraints:", ...constraintArr.map((c) => `  - ${yamlStr(c)}`)] : []),
    ...(rejectedArr.length ? ["rejected_approaches:", ...rejectedArr.map((r) => `  - ${yamlStr(r)}`)] : []),
    `created_at: ${yamlStr(createdAt)}`,
    "---",
  ];
  const body = renderHandoffTemplate({
    indent: "",
    cwd,
    version,
    constraints: constraintArr,
    rejectedApproaches: rejectedArr,
    deliverables: delivArr,
    done: doneArr,
    checks: checkArr,
    next: nextArr,
    agent,
    summary: cleanSummary,
  });
  const content = `${fm.join("\n")}\n\n${body}\n`;

  try {
    fs.writeFileSync(absPath, content, { encoding: "utf8", flag: "wx" });
  } catch (err) {
    if (err?.code === "EEXIST") {
      try {
        const winner = parseCheckpointRecord(vault, relPath, absPath, fileName, realVault);
        if ((explicitKey && winner.idempotencyKey === explicitKey) || winner.payloadHash === payloadHash) {
          return {
            ok: true,
            idempotent: true,
            taskId: identity.canonicalTaskId,
            revision: winner.revision,
            prevRevision: winner.prevRevision,
            path: winner.absPath,
            relPath: winner.relPath,
            deliveryStatus: winner.deliveryStatus || verified.deliveryStatus,
            verified,
            status: winner.status || "proposed",
          };
        }
        return {
          ok: false,
          code: "REVISION_CONFLICT",
          taskId: identity.canonicalTaskId,
          expectedRevision: currentRevision,
          currentRevision: Math.max(nextRevision, winner.revision),
          latestRelPath: winner.relPath,
          latestSummary: checkpointSummaryOf(winner),
        };
      } catch {
        return {
          ok: false,
          code: "REVISION_CONFLICT",
          taskId: identity.canonicalTaskId,
          expectedRevision: currentRevision,
          currentRevision: nextRevision,
          latestRelPath: relPath,
          latestSummary: "",
        };
      }
    }
    throw err;
  }

  return {
    ok: true,
    idempotent: false,
    taskId: identity.canonicalTaskId,
    revision: nextRevision,
    prevRevision: currentRevision,
    path: absPath,
    relPath,
    deliveryStatus: verified.deliveryStatus,
    verified,
    status: "proposed",
  };
}

export function proposeHandoff(vault, opts = {}) {
  const res = writeTaskCheckpoint(vault, opts);
  if (!res.ok) {
    const err = new Error(`检查点版本冲突（当前 revision=${res.currentRevision}）：${res.latestSummary || res.latestRelPath}`);
    /** @type {any} */ (err).code = res.code;
    throw err;
  }
  return res;
}

export function listHandoffProposals(vault, { taskRef = "", taskId = "", includeApplied = false, configDir = "" } = {}) {
  const currentPaths = resolveDataPaths(readPluginConfig(vault, { configDir }));
  const proposalDirs = [...new Set([
    currentPaths.handoffDir,
    legacyDataPaths(currentPaths.root).handoffDir,
  ].filter(Boolean))];
  const realVault = realPathSafe(vault);

  const wantFilter = String(taskId || taskRef || "").trim();
  const out = [];
  const seen = new Set();

  for (const proposalDir of proposalDirs) {
    const dir = path.join(realVault, ...proposalDir.split("/"));
    const lst = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) continue;

    for (const name of fs.readdirSync(dir)) {
      if (!/\.md$/i.test(name) || name.startsWith(".")) continue;
      const relPath = `${proposalDir}/${name}`;
      const normRel = normalizeRelPath(relPath);
      if (seen.has(normRel)) continue;
      seen.add(normRel);
      try {
        const record = parseCheckpointRecord(vault, relPath, path.join(dir, name), name, realVault);
        if (!includeApplied && record.status !== "proposed") continue;
        if (wantFilter && !exactTaskIdMatch(record, wantFilter)) continue;
        out.push(record);
      } catch { /* skip unreadable or symlinked proposal */ }
    }
  }

  out.sort((a, b) => (b.revision - a.revision) || b.createdAt.localeCompare(a.createdAt) || b.fileName.localeCompare(a.fileName));
  return out;
}

export function extractDirtyDeliverables(gitState, { maxItems = 10 } = {}) {
  const rows = Array.isArray(gitState?.dirtyFiles) ? gitState.dirtyFiles : [];
  const cap = Math.max(1, Number(maxItems) || 10);
  const out = [];
  const seen = new Set();
  for (const row of rows) {
    const raw = String(row || "").replace(/\r$/, "");
    if (!raw.trim()) continue;
    let spec = raw.length >= 4 && raw[2] === " " ? raw.slice(3).trim() : raw.replace(/^[ MARCUD?!]{1,2}\s+/, "").trim();
    const arrow = spec.indexOf(" -> ");
    if (arrow >= 0) spec = spec.slice(arrow + 4).trim();
    if (spec.startsWith("\"") && spec.endsWith("\"") && spec.length >= 2) spec = spec.slice(1, -1);
    if (!spec || seen.has(spec)) continue;
    seen.add(spec);
    out.push(`\`${spec}\``);
    if (out.length >= cap) break;
  }
  return out;
}

export function formatGitVersionTag(gitState) {
  if (!gitState || (!gitState.branch && !gitState.head && !gitState.isWorktree)) return "";
  const branch = gitState.branch || "HEAD";
  const head = gitState.head ? ` @${gitState.head}` : "";
  const wt = gitState.isWorktree ? " (worktree)" : "";
  return `${branch}${head}${wt}`;
}

export function formatPortableHandoffPack({
  title = "",
  notePath = "",
  ancestors = [],
  taskBody = "",
  handoffSection = "",
} = {}) {
  const cleanTitle = String(title || "").replace(/\s+/g, " ").trim() || "未命名任务";
  const sections = [`# 任务交接包：${cleanTitle}`];
  if (notePath) sections.push(`来源笔记：${String(notePath).trim()}`);

  const anc = Array.isArray(ancestors) ? ancestors.map((l) => String(l || "").trim()).filter(Boolean) : [];
  if (anc.length) {
    sections.push(["## 上级上下文", ...anc.map((l) => (l.startsWith("-") ? l : `- ${l}`))].join("\n"));
  }

  const body = String(taskBody || "").trim();
  if (body) {
    sections.push(`## 当前任务\n\n${body}`);
  }

  const handoff = String(handoffSection || "").trim();
  if (handoff) {
    sections.push(`## 交接上下文\n\n${handoff}`);
  }

  return `${sections.join("\n\n").trim()}\n`;
}
