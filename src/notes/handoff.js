// Note-level task handoff commands: prefill handoff sub-blocks, copy portable handoff packs,
// and apply pending MCP/external handoff proposals into the owning task block.
import fs from "fs";
import path from "path";
import { AGENTS, truncate } from "../constants.js";
import { vaultConfigDir, writeClipboard } from "../host/host-bridge.js";
import { blockAt, paragraphBlock } from "../delegation/payload.js";
import { freshTaskText, stripInternalIdentifiers } from "../delegation/harness.js";
import { detectEol, normalizeEol, writeAtomicSync } from "../infra/platform.js";
import {
  exactTaskIdMatch,
  extractDirtyDeliverables,
  formatGitVersionTag,
  formatHandoffSection,
  formatPortableHandoffPack,
  inspectGitWorktree,
  listHandoffProposals,
  parseTaskHandoff,
  renderHandoffTemplate,
  verifyDeliverables,
} from "../context-core/task-handoff.js";
import { isAnswerArchiveLine, isHandoffHeaderLine } from "../context-core/note-hygiene.js";
import { ancestorLines } from "../core/outline.js";
import { folderExists, sameFolder } from "../projects/folders.js";
import { resolveTaskProjectState } from "../projects/task-attribution.js";
import * as J from "../journal/index.js";
import { t } from "../i18n.js";
import { updateNote } from "./updates.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

function childIndentForBlock(lines, block) {
  const baseLead = /^(\s*)/.exec(lines[block.start] || "")?.[1] || "";
  for (let i = block.start + 1; i <= block.end; i++) {
    if (!String(lines[i] || "").trim()) continue;
    const m = /^(\s*)/.exec(lines[i]);
    if (m && m[1].length > baseLead.length) return m[1];
  }
  return baseLead.includes("\t") ? `${baseLead}\t` : `${baseLead}  `;
}

function resolveTargetTaskBlock(lines, line) {
  let targetLine = Number(line);
  if (targetLine >= 0 && targetLine < lines.length && !J.kwLine(lines[targetLine])?.kw) {
    const owner = J.taskLineAt(lines, targetLine);
    if (owner >= 0) targetLine = owner;
  }
  return blockAt(lines, targetLine) || paragraphBlock(lines, targetLine);
}

function latestConclusionForBlock(lines, block, sessions = [], dataDir) {
  for (let i = sessions.length - 1; i >= 0; i--) {
    const s = sessions[i];
    const cand = s?.rounds?.at(-1)?.said || s?.result || s?.lastText || "";
    const cleaned = stripInternalIdentifiers(String(cand || "")).replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, 160);
  }
  for (let i = block.end; i > block.start; i--) {
    const rawLine = lines[i] || "";
    let body = "";
    const rm = /^\s*[-*+]\s+(?:💬\s+)?(?:第\d+轮|Round\s+\d+)[：:]\s*(.+)$/i.exec(rawLine);
    if (rm) {
      if (/^累计总结[：:]/.test(rm[1])) continue;
      body = rm[1];
    } else if (J.RESULT_RE.test(rawLine)) {
      body = rawLine.replace(/^\s*[-*+]\s+💬\s*/, "");
    }
    if (!body) continue;
    if (isAnswerArchiveLine("- " + body.trim(), dataDir)) continue;
    const cleaned = stripInternalIdentifiers(body).replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, 160);
  }
  return "";
}

function resolveHandoffCwd(plugin, notePath, lines, block, sessions = [], parsedHandoff = null) {
  const host = resolveKernelContext(plugin).host;
  let cwd = parsedHandoff?.cwd && folderExists(parsedHandoff.cwd) ? parsedHandoff.cwd : "";
  if (!cwd) {
    for (let i = sessions.length - 1; i >= 0; i--) {
      if (sessions[i]?.cwd && folderExists(sessions[i].cwd)) {
        cwd = sessions[i].cwd;
        break;
      }
    }
  }
  if (!cwd) {
    cwd = resolveTaskProjectState(plugin, notePath, lines, block).cwd || "";
  }
  if (!cwd || (host.vaultPath && sameFolder(cwd, host.vaultPath))) return "";
  return cwd;
}

export async function insertTaskHandoffTemplate(plugin, notePath, line, { editor = null } = {}) {
  const host = resolveKernelContext(plugin).host;
  if (!notePath) return false;
  const raw = editor?.getValue ? editor.getValue() : await host.readNote(notePath);
  const lines = normalizeEol(raw).split("\n");
  const block = resolveTargetTaskBlock(lines, line);
  if (!block) {
    host.notice(t("光标要放在一个任务列表项里"));
    return false;
  }
  const existingIdx = lines.slice(block.start, block.end + 1).findIndex((l) => isHandoffHeaderLine(l));
  if (existingIdx >= 0 || parseTaskHandoff(block.text, host.settings?.dataDir).hasHandoff) {
    if (existingIdx >= 0 && editor?.setCursor) {
      editor.setCursor({ line: block.start + existingIdx, ch: 0 });
    }
    host.notice(t("这一块下面已有交接记录"));
    return false;
  }
  const sessions = resolveKernelContext(plugin).delegation.sessionsAtTask?.(notePath, block.start, lines) || [];
  const cwd = resolveHandoffCwd(plugin, notePath, lines, block, sessions);
  const gitState = cwd ? inspectGitWorktree(cwd, { maxFiles: 12 }) : null;
  const version = formatGitVersionTag(gitState);
  const deliverables = extractDirtyDeliverables(gitState, { maxItems: 10 });
  const latestDone = latestConclusionForBlock(lines, block, sessions, host.settings?.dataDir);
  const indent = childIndentForBlock(lines, block);
  const templateLines = renderHandoffTemplate({
    indent,
    cwd,
    version,
    deliverables,
    done: latestDone ? [latestDone] : [],
    agent: sessions.at(-1)?.agent || "",
  }).split("\n");
  await updateNote(plugin, notePath, (text) => {
    const eol = detectEol(text);
    const curLines = normalizeEol(text).split("\n");
    const curBlock = blockAt(curLines, block.start) || paragraphBlock(curLines, block.start);
    if (!curBlock) return text;
    if (parseTaskHandoff(curBlock.text, host.settings?.dataDir).hasHandoff) return text;
    let insertAt = curBlock.end + 1;
    while (insertAt > curBlock.start + 1 && !String(curLines[insertAt - 1] || "").trim()) insertAt--;
    curLines.splice(insertAt, 0, ...templateLines);
    return curLines.join(eol);
  });
  host.notice(
    version || deliverables.length || latestDone
      ? t("已插入交接记录（已自动预填上下文，请核对并补充待办）")
      : t("已插入任务交接模板（可填写产物、验证与待办）"),
  );
  return true;
}

export async function copyTaskHandoffPack(plugin, notePath, line, { editor = null } = {}) {
  const host = resolveKernelContext(plugin).host;
  if (!notePath) return "";
  const raw = editor?.getValue ? editor.getValue() : await host.readNote(notePath);
  const lines = normalizeEol(raw).split("\n");
  const block = resolveTargetTaskBlock(lines, line);
  if (!block) {
    host.notice(t("光标要放在一个任务列表项里"));
    return "";
  }
  const sessions = resolveKernelContext(plugin).delegation.sessionsAtTask?.(notePath, block.start, lines) || [];
  const parsed = parseTaskHandoff(block.text, host.settings?.dataDir);
  const cwd = resolveHandoffCwd(plugin, notePath, lines, block, sessions, parsed);
  const gitState = cwd ? inspectGitWorktree(cwd) : null;
  const verified = verifyDeliverables(parsed.deliverables, { cwd, vaultPath: host.vaultPath || "" });
  const latestConclusion = latestConclusionForBlock(lines, block, sessions, host.settings?.dataDir);
  const answerRefs = (parsed.answers || []).map((rel) => {
    const clean = rel.toLowerCase().endsWith(".md") ? rel : `${rel}.md`;
    const abs = host.vaultPath ? path.join(host.vaultPath, ...clean.split("/")) : clean;
    return fs.existsSync(abs) ? abs : clean;
  });
  const lastSession = sessions.at(-1);
  const prevAgent = lastSession?.agent ? (AGENTS[lastSession.agent]?.name || lastSession.agent) : "";
  const prevState = J.kwLine(lines[block.start])?.kw || lastSession?.state || "";
  const handoffSection = formatHandoffSection(parsed, {
    verified,
    prevAgent,
    prevCwd: cwd,
    prevState,
    latestConclusion,
    answerRefs,
    gitState,
  });
  const ancestors = ancestorLines(lines, block.start)
    .map((l) => stripInternalIdentifiers(l).trim())
    .filter(Boolean);
  const taskBody = stripInternalIdentifiers(freshTaskText(block.text)).trim();
  const title = J.kwLine(lines[block.start])?.body?.replace(/^🤖\s*/, "").trim()
    || stripInternalIdentifiers(lines[block.start]).replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
  const pack = stripInternalIdentifiers(formatPortableHandoffPack({
    title,
    notePath,
    ancestors,
    taskBody,
    handoffSection,
  }));
  writeClipboard(pack, { app: host.app });
  host.notice(t("已复制任务交接包（可直接粘贴到 Orca / 网页端等任意客户端）"));
  return pack;
}

export async function applyTaskHandoffProposals(plugin, notePath, line) {
  const host = resolveKernelContext(plugin).host;
  if (!host.vaultPath || !notePath) return 0;
  const raw = await host.readNote(notePath);
  const lines = normalizeEol(raw).split("\n");
  const block = blockAt(lines, line) || paragraphBlock(lines, line);
  if (!block) {
    host.notice(t("光标要放在一个任务列表项里"));
    return 0;
  }
  const blockId = J.blockIdOf(lines[block.start]);
  const noteStem = notePath.replace(/\.md$/i, "");
  const allProposals = listHandoffProposals(host.vaultPath, { configDir: vaultConfigDir(host.app) });
  const wantTaskRef = blockId ? `[[${noteStem}#^${blockId}]]` : noteStem;
  const matching = allProposals.filter((p) => {
    if (!p.taskRef && !p.taskId) return false;
    if (blockId) return exactTaskIdMatch(p, wantTaskRef);
    return exactTaskIdMatch(p, notePath) || exactTaskIdMatch(p, noteStem);
  });
  if (!matching.length) {
    host.notice(t("没有找到关联当前任务的待审交接提案"));
    return 0;
  }
  const indent = childIndentForBlock(lines, block);
  const importedBlocks = [];
  for (const p of matching) {
    const bodyLines = String(p.body || "").split(/\r?\n/).filter((l) => l.trim());
    const hasConstraintLine = bodyLines.some((l) => /硬约束|约束|Constraints?/i.test(l));
    const hasRejectedLine = bodyLines.some((l) => /已否定|避免|Rejected/i.test(l));
    for (const bl of bodyLines) importedBlocks.push(`${indent}${bl}`);
    if (!hasConstraintLine && p.constraints?.length) {
      for (const c of p.constraints) importedBlocks.push(`${indent}  - 🔒 ${t("硬约束")}：${c}`);
    }
    if (!hasRejectedLine && p.rejectedApproaches?.length) {
      for (const r of p.rejectedApproaches) importedBlocks.push(`${indent}  - 🚫 ${t("已否定方案")}：${r}`);
    }
  }
  if (!importedBlocks.length) return 0;
  await updateNote(plugin, notePath, (text) => {
    const eol = detectEol(text);
    const curLines = normalizeEol(text).split("\n");
    const curBlock = blockAt(curLines, block.start) || paragraphBlock(curLines, block.start);
    if (!curBlock) return text;
    let insertAt = curBlock.end + 1;
    while (insertAt > curBlock.start + 1 && !String(curLines[insertAt - 1] || "").trim()) insertAt--;
    curLines.splice(insertAt, 0, ...importedBlocks);
    return curLines.join(eol);
  });
  for (const p of matching) {
    const nextRaw = p.raw.replace(/^status:\s*proposed\s*$/m, "status: applied");
    if (nextRaw !== p.raw) writeAtomicSync(p.absPath, nextRaw);
  }
  host.notice(t("已导入 {n} 条交接提案到当前任务块", { n: matching.length }));
  return matching.length;
}
