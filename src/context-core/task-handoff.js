// Cross-agent task handoff parser, local deliverable verifier, prompt brief formatter,
// and append-only `status: proposed` handoff proposal store.
// Pure Node module: zero Obsidian / Electron / i18n dependencies.

import { DEFAULT_PATHS, legacyDataPaths, resolveDataPaths } from "../memory-store.js";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expandHome, guardWinReservedFilename, writeAtomicSync } from "../infra/platform.js";
import { fencedLines, frontmatterEnd, parseFrontmatterBlock, safeDecodeUri, width, yamlStr } from "../core/outline.js";
import { isCaseInsensitiveFs, isPathContainedIn, normalizeRelPath, readPluginConfig, readVaultFileStrict, realPathSafe } from "./config.js";
import { cleanUserNoteLine, outputLinkKind, isHandoffHeaderLine } from "./note-hygiene.js";

export const HANDOFF_PROPOSALS_DIR = DEFAULT_PATHS.handoffDir;

const FIELD_PATTERNS = [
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
    || deliverables.length
    || done.length
    || checks.length
    || next.length,
  );

  return {
    hasHandoff,
    cwd,
    version,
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
  { verified = null, prevAgent = "", prevCwd = "", prevState = "", latestConclusion = "", answerRefs = [], gitState = null } = {},
) {
  const hasParsed = Boolean(parsed?.hasHandoff);
  const refs = Array.isArray(answerRefs) ? answerRefs.filter(Boolean) : [];
  if (!hasParsed && !prevAgent && !prevCwd && !latestConclusion && !refs.length && !(gitState && gitState.totalDirty > 0)) return "";

  const lines = ["任务交接上下文（请基于已有进度与产物继续，勿从零重做）："];
  if (prevAgent || prevState) {
    const bits = [prevAgent ? `上一棒：${prevAgent}` : "", prevState ? `停下状态：${prevState}` : ""].filter(Boolean);
    lines.push(`- ${bits.join(" · ")}`);
  }
  const effectiveCwd = parsed?.cwd || prevCwd;
  if (effectiveCwd) lines.push(`- 工作目录：\`${effectiveCwd}\``);
  if (parsed?.version) lines.push(`- 版本 / 分支：${parsed.version}`);
  if (gitState) {
    lines.push(`- Git 状态：分支 \`${gitState.branch || "HEAD"}\`${gitState.head ? ` @ \`${gitState.head}\`` : ""}${gitState.isWorktree ? "（git worktree）" : ""}`);
    if (gitState.totalDirty > 0) {
      lines.push(`- 未提交改动（${gitState.totalDirty} 项，请直接在当前目录基础上继续，勿丢弃已有改动）：`);
      for (const item of gitState.dirtyFiles || []) lines.push(`  - \`${item}\``);
      if (gitState.totalDirty > (gitState.dirtyFiles?.length || 0)) {
        lines.push(`  - …其余 ${gitState.totalDirty - gitState.dirtyFiles.length} 项`);
      }
    } else {
      lines.push("- 工作区状态：干净（无未提交改动）");
    }
  }

  const checked = verified || (parsed?.deliverables?.length ? { items: parsed.deliverables.map((d) => ({ ...d, status: "unverified" })), readyCount: 0, totalLocal: 0, deliveryStatus: "reply-only" } : null);
  if (checked?.items?.length) {
    const statusText = checked.totalLocal > 0
      ? `已落盘 ${checked.readyCount}/${checked.totalLocal}`
      : (checked.externalCount > 0 ? `外链 ${checked.externalCount} 项` : "仅回复（未登记可校验路径）");
    lines.push(`- 产物交付状态：${statusText}`);
    for (const item of checked.items) {
      const verTag = item.version ? `（${item.version}）` : "";
      if (item.status === "ready") {
        const meta = item.isDirectory
          ? `目录${item.mtimeIso ? `，更新于 ${item.mtimeIso}` : ""}`
          : `${formatByteSize(item.sizeBytes)}${item.mtimeIso ? `，更新于 ${item.mtimeIso}` : ""}`;
        lines.push(`  - [已就绪] ${item.label}${verTag}：\`${item.resolvedPath || item.path}\`（${meta}）`);
      } else if (item.status === "empty") {
        lines.push(`  - [空文件] ${item.label}${verTag}：\`${item.resolvedPath || item.path}\`（0 B，请核对是否未写入完成）`);
      } else if (item.status === "missing") {
        lines.push(`  - [缺失] ${item.label}${verTag}：\`${item.resolvedPath || item.path}\`（磁盘未找到，勿假定已完成）`);
      } else if (item.status === "external") {
        lines.push(`  - [外链] ${item.label}${verTag}：${item.path}`);
      } else {
        lines.push(`  - [待核实] ${item.raw}`);
      }
    }
  } else if (hasParsed || prevAgent) {
    lines.push("- 产物交付状态：仅回复（未登记产物）");
  }

  if (parsed?.done?.length) {
    lines.push(`- 已完成：${parsed.done.join("；")}`);
  }
  if (parsed?.checks?.length) {
    lines.push(`- 已跑验证：${parsed.checks.join("；")}`);
  }
  if (parsed?.next?.length) {
    lines.push(`- 待办 / 下一棒：${parsed.next.join("；")}`);
  }
  if (latestConclusion) {
    lines.push(`- 上一棒结论摘要：${String(latestConclusion).replace(/\s+/g, " ").trim().slice(0, 400)}`);
  }
  if (refs.length) {
    lines.push(`- 完整回答归档：${refs.map((r) => `\`${r}\``).join("、")}`);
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

function sanitizeSlug(raw) {
  const cleaned = String(raw || "")
    .replace(/^.*\//, "")
    .replace(/\.md$/i, "")
    .replace(/[^\p{L}\p{N}_-]+/gu, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 32) || "task";
  return guardWinReservedFilename(cleaned);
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

export function proposeHandoff(
  vault,
  {
    configDir = "",
    taskRef = "",
    agent = "",
    cwd = "",
    version = "",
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

  const delivArr = asArray(deliverables);
  const doneArr = asArray(done);
  const checkArr = asArray(checks);
  const nextArr = asArray(next);
  const cleanSummary = String(summary || "").trim();
  if (!delivArr.length && !doneArr.length && !checkArr.length && !nextArr.length && !cleanSummary) {
    throw new Error("交接提案至少需要包含一项产物、已完成事项、验证结果、待办或摘要");
  }

  const parsedDeliverables = delivArr.map(parseDeliverableItem).filter(Boolean);
  const verified = verifyDeliverables(parsedDeliverables, { cwd, vaultPath: vault });
  const proposalDir = resolveDataPaths(readPluginConfig(vault, { configDir })).handoffDir;
  const { dir } = ensureSafeProposalDir(vault, proposalDir);

  const dateObj = now instanceof Date ? now : new Date(now);
  const createdAt = Number.isNaN(dateObj.getTime()) ? new Date().toISOString() : dateObj.toISOString();
  const day = createdAt.slice(0, 10);
  const hash = createHash("sha256")
    .update(JSON.stringify({ cleanRef, agent, cwd, version, delivArr, doneArr, checkArr, nextArr, cleanSummary, createdAt }))
    .digest("hex")
    .slice(0, 8);
  const fileName = `${day}-${sanitizeSlug(cleanRef)}-${hash}.md`;
  const relPath = `${proposalDir}/${fileName}`;
  const absPath = path.join(dir, fileName);

  const fm = [
    "---",
    "type: handoff-proposal",
    "status: proposed",
    "generated_by: agent-deck",
    `task_ref: ${yamlStr(cleanRef)}`,
    ...(agent ? [`agent: ${yamlStr(agent)}`] : []),
    ...(cwd ? [`cwd: ${yamlStr(cwd)}`] : []),
    ...(version ? [`version: ${yamlStr(version)}`] : []),
    `delivery_status: ${verified.deliveryStatus}`,
    `created_at: ${yamlStr(createdAt)}`,
    "---",
  ];
  const body = renderHandoffTemplate({
    indent: "",
    cwd,
    version,
    deliverables: delivArr,
    done: doneArr,
    checks: checkArr,
    next: nextArr,
    agent,
    summary: cleanSummary,
  });
  writeAtomicSync(absPath, `${fm.join("\n")}\n\n${body}\n`);
  return {
    path: absPath,
    relPath,
    deliveryStatus: verified.deliveryStatus,
    verified,
    status: "proposed",
  };
}

export function listHandoffProposals(vault, { taskRef = "", includeApplied = false, configDir = "" } = {}) {
  const currentPaths = resolveDataPaths(readPluginConfig(vault, { configDir }));
  const proposalDirs = [...new Set([
    currentPaths.handoffDir,
    legacyDataPaths(currentPaths.root).handoffDir,
  ].filter(Boolean))];
  const realVault = realPathSafe(vault);

  const wantRef = String(taskRef || "").trim();
  const wantBlockId = /#\^([A-Za-z0-9-]+)$/.exec(wantRef)?.[1] || "";
  const out = [];
  const seen = new Set();

  for (const proposalDir of proposalDirs) {
    const dir = path.join(realVault, ...proposalDir.split("/"));
    const lst = fs.lstatSync(dir, { throwIfNoEntry: false });
    if (!lst || lst.isSymbolicLink() || !lst.isDirectory()) continue;

    for (const name of fs.readdirSync(dir)) {
      if (!/\.md$/i.test(name)) continue;
      const relPath = `${proposalDir}/${name}`;
      const normRel = normalizeRelPath(relPath);
      if (seen.has(normRel)) continue;
      seen.add(normRel);
      try {
        const raw = readVaultFileStrict(vault, relPath, { realVault });
        const lines = raw.replace(/\r\n/g, "\n").split("\n");
        const fmEnd = frontmatterEnd(lines);
        const { meta } = parseFrontmatterBlock(lines);
        const status = String(meta.status || "").trim().toLowerCase() || "proposed";
        if (!includeApplied && status !== "proposed") continue;
        const itemRef = String(meta.task_ref || "").trim();
        if (wantRef) {
          const refMatch = itemRef === wantRef || (wantBlockId && itemRef.includes(`#^${wantBlockId}`)) || itemRef.includes(wantRef);
          if (!refMatch) continue;
        }
        const body = lines.slice(fmEnd).join("\n").trim();
        out.push({
          fileName: name,
          relPath,
          absPath: path.join(dir, name),
          status,
          taskRef: itemRef,
          agent: String(meta.agent || "").trim(),
          cwd: String(meta.cwd || "").trim(),
          version: String(meta.version || "").trim(),
          deliveryStatus: String(meta.delivery_status || "").trim(),
          createdAt: String(meta.created_at || "").trim(),
          body,
          raw,
        });
      } catch { /* skip unreadable or symlinked proposal */ }
    }
  }

  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.fileName.localeCompare(a.fileName));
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
