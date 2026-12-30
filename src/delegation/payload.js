// Delegation block parsing, draft reading/consuming, prompt context enrichment, and payload snapshots.
import { vaultEntry, vaultIgnoresCase } from "../host/host-bridge.js";
import { isDraftPath, resolveDataPaths } from "../data-paths.js";
import { createHash } from "crypto";
import fs from "fs";
import path from "path";
import * as J from "../journal/index.js";
import { splitCard } from "../infra/skill-cards.js";
import { renderSkillCards, replaceSkillCardSection, requestedSkillCards, skillLinkTargets } from "./skill-card-context.js";
import { updateNote, ensureVaultFolder } from "../notes/updates.js";
import { replyPromptText, parseThread, QUESTION_RE, ANSWER_RE } from "../notes/thread-replies.js";
import { parentTimelineLine } from "../ui/record-views/record-menu.js";
import { stripTaskMention } from "./task-mentions.js";
import { folderExists, isTempPath, normalizeProjectFolder, projectNameForFolder, rememberProjectFolder, resolveDispatchFolder, resolveProjectForTask, sameFolder } from "../projects/folders.js";
import { isPrivateFrontmatter, isPathExcluded } from "../core/memory-query-core.js";
import { resolvePluginScriptsDir } from "../context-core/config.js";
import { loadMemories } from "../context-core/memory-ops.js";
import { formatHandoffSection, inspectGitWorktree, isGitWorktreeDir, parseTaskHandoff, verifyDeliverables } from "../context-core/task-handoff.js";
import { summarizeMemoryIndex } from "../memory/store.js";
import { ancestorLines, withContext, freshTaskText, renderContextBundle, isMemoryLinkPath } from "./harness.js";
import { canAgentReadLocalFiles } from "../agent-registry.js";
import { t } from "../i18n.js";
import { detectEol, guardWinReservedFilename, normalizeEol, stripControlChars } from "../infra/platform.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export const BULLET_RE = /^(\s*)([-*+]|\d+[.)])\s+(.*)\r?$/;
export const LINK_RE = J.LINK_RE;
export const RESULT_RE = J.RESULT_RE;
export const STATUS_RE = new RegExp(`^(\\s*(?:[-*+]|\\d+[.)])\\s+(?:\\[[ xX/\\-]\\]\\s+)?(?:\\*\\*\\d{1,2}[:：]\\d{2}\\*\\*\\s*)?)(${J.TASK_KWS})(?=\\s|$)`, "i");
const TITLE_KW_RE = new RegExp(`^(${J.TASK_KWS})\\s+`, "i");
const DELEGATED_PREFIX_RE = /^(\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX/-]\]\s+)?(?:\*\*\d{1,2}[:：]\d{2}\*\*\s*)?)(.*)\r?$/;

export function blockAt(lines, at) {
  if (at < 0 || at >= lines.length) return null;
  const m = BULLET_RE.exec(lines[at]);
  if (!m) return null;
  const indent = J.width(lines[at]);
  let end = at;
  for (let i = at + 1; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) { end = i; continue; }
    if (J.width(line) <= indent) break;
    end = i;
  }
  return { start: at, end, indent, text: lines.slice(at, end + 1).join("\n") };
}

export function resolveThreadBlockLine(lines, line) {
  let cur = Number(line);
  if (!Array.isArray(lines) || cur < 0 || cur >= lines.length) return cur;
  while (cur >= 0 && (QUESTION_RE.test(lines[cur] || "") || ANSWER_RE.test(lines[cur] || ""))) {
    const parent = parentTimelineLine(lines, cur);
    if (parent < 0) break;
    cur = parent;
  }
  return cur;
}

export function owningSessionTask(plugin, path, lines, line, { includeRecords = false } = {}) {
  if (!Array.isArray(lines) || !Number.isInteger(line) || line < 0 || line >= lines.length) return null;
  const delegation = resolveKernelContext(plugin).delegation;
  if (typeof delegation?.sessionsAtTask !== "function") return null;
  const directBlock = blockAt(lines, line);
  if (directBlock) {
    const directSessions = delegation.sessionsAtTask(path, directBlock.start, lines);
    if (directSessions.length) return { line: directBlock.start, block: directBlock, sessions: directSessions };
  }
  const raw = lines[line] || "";
  const isThreadChild = Boolean(
    J.parseLink(raw)
    || QUESTION_RE.test(raw)
    || ANSWER_RE.test(raw)
    || (includeRecords && J.CONTEXT_RECORD_RE.test(raw)),
  );
  if (!isThreadChild) return null;
  let cur = line;
  while (cur >= 0) {
    const parent = parentTimelineLine(lines, cur);
    if (parent < 0) break;
    const block = blockAt(lines, parent);
    if (block) {
      const sessions = delegation.sessionsAtTask(path, block.start, lines);
      if (sessions.length) return { line: block.start, block, sessions };
    }
    cur = parent;
  }
  return null;
}

export function paragraphBlock(lines, at) {
  if (at < 0 || at >= lines.length) return null;
  const text = lines[at];
  if (!text.trim() || BULLET_RE.test(text)) return null;
  return { start: at, end: at, indent: J.width(text), text };
}

export function delegationText(lines, block, { newSession = false } = {}) {
  const task = newSession ? freshTaskText(block.text) : block.text;
  return withContext(block ? ancestorLines(lines, block.start) : [], task);
}

export function blockTitle(block, trigger = "@") {
  if (!block) return "";
  const first = J.stripBlockId(stripTaskMention(block.text, trigger).split("\n")[0] || "");
  return first.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").replace(/^\[[ xX/-]\]\s+/, "").replace(/^\s*(?:\*\*\d{1,2}[:：]\d{2}\*\*\s*)?/, "")
    .replace(TITLE_KW_RE, "")
    .replace(/[#*_`>[\]]/g, "").trim();
}

export function hasLink(lines, block) {
  for (let i = block.start + 1; i <= block.end; i++) if (LINK_RE.test(lines[i]) && J.markOwner(lines, i) === block.start) return i;
  return -1;
}

export function findLink(lines, block) {
  const at = hasLink(lines, block);
  if (at < 0) return null;
  const parsed = J.parseLink(lines[at]);
  if (parsed && parsed.sid) return { line: at, sid: parsed.sid, agent: parsed.agent, raw: lines[at] };
  const m = /claude:\/\/resume\?session=([0-9a-f-]{20,})/i.exec(lines[at]);
  const wb = /workbuddy:\/\/chat\/([^\s)\]]+)/i.exec(lines[at]);
  const cx = /codex:\/\/threads\/([0-9a-f-]{36})/i.exec(lines[at]);
  const back = /`([0-9a-f-]{16,}|session-[0-9a-f-]{20,})`/i.exec(lines[at]);
  return { line: at, sid: (m && m[1]) || (cx && cx[1]) || (wb && decodeURIComponent(wb[1])) || (back && back[1]) || "", raw: lines[at] };
}

export function statusOf(line) {
  const m = STATUS_RE.exec(line || "");
  return m ? m[2].toUpperCase() : "";
}

export function markDelegated(line) {
  const raw = line || "";
  const s = STATUS_RE.exec(raw);
  if (s) return `${s[1]}DELEGATED${raw.slice(s[1].length + s[2].length)}`;
  const m = DELEGATED_PREFIX_RE.exec(raw);
  return m ? `${m[1]}DELEGATED ${m[2]}` : `DELEGATED ${raw}`;
}

export function linkLine(indent, agent, name, sid) {
  return J.linkLine(indent, agent, String(name || "").slice(0, 48), sid);
}

export function findDraftLink(lines = [], block = null, settings, vault) {
  if (!block) return "";
  const end = Number.isInteger(block.end) ? block.end : block.start;
  let found = "";
  for (let i = block.start; i <= end && i < lines.length; i++) {
    const line = lines[i] || "";
    if (/^\s*(?:[-*+]|\d+[.)])\s+📄/.test(line)) continue;
    for (const [, target] of line.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)) {
      if (isDraftPath(target, settings, vaultIgnoresCase(vault))) {
        found = target.replace(/\.md$/, "");
        break;
      }
    }
  }
  return found;
}

function draftFieldsOf(raw = "") {
  const { fm } = splitCard(raw);
  if (!fm) return { status: "", cwd: "", project: "" };
  const readVal = (key) => {
    const m = new RegExp(`^${key}:\\s*(.+)$`, "m").exec(fm);
    if (!m) return "";
    const v = m[1].trim();
    if (v.startsWith('"') && v.endsWith('"')) {
      try { return JSON.parse(v); } catch { /* fall through */ }
    }
    return v.replace(/^['"]|['"]$/g, "");
  };
  return {
    status: readVal("status"),
    cwd: normalizeProjectFolder(readVal("cwd")),
    project: readVal("project"),
  };
}

export function validateExplicitCwd(rawCwd) {
  const raw = String(rawCwd || "").trim();
  if (!raw) return "";
  const dir = normalizeProjectFolder(raw);
  if (!dir || !folderExists(dir)) throw new Error(t("工作目录不存在：{cwd}", { cwd: raw }));
  return dir;
}

export function detectRepoRuleFiles(cwd, vaultPath = "") {
  if (!cwd || (vaultPath && sameFolder(cwd, vaultPath))) return [];
  const found = [];
  for (const name of ["AGENTS.md", "CLAUDE.md"]) {
    try {
      if (fs.existsSync(path.join(cwd, name))) found.push(name);
    } catch { /* ignore */ }
  }
  return found;
}

function findProjectQuickstartEntry(vaultPath, projectName) {
  if (!vaultPath || !projectName) return "";
  const candidates = [
    `${projectName}.md`,
    path.posix.join("Projects", `${projectName}.md`),
    path.posix.join("Concepts", `${projectName}.md`),
  ];
  for (const rel of candidates) {
    try {
      if (fs.existsSync(path.join(vaultPath, ...rel.split("/")))) return rel;
    } catch { /* ignore */ }
  }
  return "";
}

export function payloadName({ date, time, name, anchor = "" }) {
  const slug = J.normalizeTaskSlug(name)
    || stripControlChars(name, "")
      .replace(/[\\/:*?"<>|#^[\]\s]/g, "").slice(0, 24).replace(/\.+$/, "")
    || "task";
  const rawName = anchor ? `${date}-${anchor}-${slug}` : `${date}-${time}-${slug}`;
  return `${guardWinReservedFilename(rawName) || "task"}.md`;
}

export function resolveValidatedDispatchTarget(delegator, { agent, opts, resolved, validExplicitCwd = "" }) {
  const ctxLines = ancestorLines(resolved.lines, resolved.block.start);
  const notePath = resolved.file?.path || "";
  const blockText = resolved.block.text;
  let fallbackCwd = "";
  if (!validExplicitCwd && !opts.explicitVault) {
    const rawPref = opts.preferredCwd || parseTaskHandoff(blockText || "").cwd || "";
    const normPref = rawPref ? normalizeProjectFolder(rawPref) : "";
    if (normPref && folderExists(normPref) && !sameFolder(normPref, delegator.vaultPath)) {
      fallbackCwd = normPref;
    }
  }
  const effectiveExplicitCwd = validExplicitCwd || fallbackCwd;
  const target = resolveDispatchFolder({
    settings: delegator.settings,
    explicitCwd: effectiveExplicitCwd,
    explicitVault: Boolean(opts.explicitVault),
    explicitName: opts.projectName || "",
    agentCwd: delegator.C[agent]?.cwd || "",
    vaultPath: delegator.vaultPath,
    notePath,
    contextLines: ctxLines,
    blockText,
  });
  let projectName = opts.projectName || target.projectName || "";
  if (!opts.projectName && target.explicit && !projectNameForFolder(delegator.settings, target.explicit) && isGitWorktreeDir(target.explicit)) {
    const owner = resolveProjectForTask({ settings: delegator.settings, notePath, contextLines: ctxLines, blockText });
    if (owner?.name) projectName = owner.name;
  }
  if (validExplicitCwd && target.explicit && projectName && folderExists(target.explicit)
    && !(isTempPath(target.explicit) && !opts.projectName)
    && !sameFolder(target.explicit, delegator.vaultPath)
    && !isGitWorktreeDir(target.explicit)
    && rememberProjectFolder(delegator.settings, projectName, target.explicit)) {
    resolveKernelContext(delegator.plugin).host.saveSettings?.();
  }
  return { target, projectName, cwd: target.folder || delegator.vaultPath, autoProject: target.auto };
}

export function renderDelegationSkillPreview(delegator, { file, block, contextLines, opts }, draft = "") {
  return renderSkillCards(resolveKernelContext(delegator.plugin).host.app, {
    sourcePath: file?.path,
    task: [...(contextLines || []), block?.text || ""].join("\n"),
    draft,
    localFiles: !opts?.agent || canAgentReadLocalFiles(opts.agent, opts.destination || ""),
    excludedDirs: delegator.settings?.delegate?.excludedDirs,
  });
}

export async function buildMemoryToolHint(delegator, { projectName = "", repoRuleFiles = [], hasEntryMap = false } = {}) {
  try {
    const configDir = resolveKernelContext(delegator.plugin).host?.app?.vault?.configDir || "";
    const fallbackDir = resolveKernelContext(delegator.plugin).host?.manifest?._sourceDir ? path.join(resolveKernelContext(delegator.plugin).host.manifest._sourceDir, "scripts") : "";
    const script = resolveKernelContext(delegator.plugin).memory?.resolveMcpPaths?.()?.mqScript
      || path.join(resolvePluginScriptsDir(delegator.vaultPath, { configDir, fallbackDir }), "memory-query.mjs");
    if (!delegator.vaultPath || !fs.existsSync(script)) return "";
    const { dir, entries } = loadMemories(delegator.vaultPath, { configDir });
    if (!fs.existsSync(dir) && !hasEntryMap) return "";
    const head = `${t("需要更多背景时：")}node "${script}" search "${t("关键词")}"`;
    const { visible, topConcepts } = summarizeMemoryIndex(entries);
    const count = visible.length;
    const topics = topConcepts.slice(0, 6).map(([name]) => name);
    if (count <= 0 && !repoRuleFiles.length && !hasEntryMap) return head;
    const parts = [];
    if (count > 0) {
      parts.push(t("库内共 {n} 条有效记忆", { n: count }));
      if (projectName) {
        parts.push(t("开工优先：context_brief(project={project}) 或 CLI search \"关键词\" --project {project}", { project: JSON.stringify(projectName) }));
        const entry = findProjectQuickstartEntry(delegator.vaultPath, projectName);
        if (entry) parts.push(t("项目入口：vault_read(ref={entry}, mode=\"outline\")", { entry: JSON.stringify(entry) }));
      }
      parts.push(t("MCP v2：context_brief（开工）/ memory_search / memory_inspect / task_checkpoint"));
      parts.push(t("全库：vault_find / vault_read(mode=\"outline\"|\"read\") / vault_related"));
      if (topics.length) parts.push(t("常见主题：{topics}", { topics: topics.join(" / ") }));
    } else if (hasEntryMap) {
      parts.push(t("全库：vault_find / vault_read(mode=\"outline\"|\"read\") / vault_related"));
    }
    if (repoRuleFiles.length) {
      parts.push(t("仓内规范以 {files} 为准；跨仓经验与笔记上下文按需调用上述工具或 MCP 检索", { files: repoRuleFiles.join(" / ") }));
    }
    return parts.length ? `${head}\n（${parts.join("；")}）` : head;
  } catch { return ""; }
}

export async function enrichDelegationPrompt(delegator, resolved, skillRaw = "", { useRawPrompt = false } = {}) {
  const vault = resolveKernelContext(delegator.plugin).host?.app?.vault;
  if (!vault || !resolved) return resolved;
  try {
    const task = [...(resolved.contextLines || []), resolved.block?.text || ""].join("\n");
    const skillOptions = { sourcePath: resolved.file?.path, task, draft: skillRaw };
    const skillNames = new Set(requestedSkillCards(resolveKernelContext(delegator.plugin).host.app, skillOptions).map((card) => card.name));
    const notePaths = [];
    const privatePaths = resolved.bundle?.privatePaths instanceof Set ? resolved.bundle.privatePaths : new Set();
    const excludedDirs = delegator.settings?.delegate?.excludedDirs || [];
    for (const name of skillLinkTargets(task)) {
      const skillBase = name.replace(/^技能\//, "").replace(/\.md$/i, "");
      if (!name || name.startsWith("技能/") || skillNames.has(skillBase)) continue;
      const dest = resolveKernelContext(delegator.plugin).host.app.metadataCache?.getFirstLinkpathDest?.(name, resolved.file?.path || "");
      if (!dest || dest.extension !== "md" || dest.path === resolved.file?.path || isDraftPath(dest.path, delegator.settings, vaultIgnoresCase(resolveKernelContext(delegator.plugin).host.app.vault))) continue;
      if (privatePaths.has(dest.path) || isPathExcluded(dest.path, excludedDirs) || isMemoryLinkPath(delegator.plugin, dest.path)) continue;
      if (resolveKernelContext(delegator.plugin).host?.readNote) {
        try {
          const raw = await resolveKernelContext(delegator.plugin).host.readNote(dest.path);
          if (isPrivateFrontmatter(raw)) { privatePaths.add(dest.path); continue; }
        } catch { /* unreadable note handled by harness */ }
      }
      const abs = path.join(delegator.vaultPath, dest.path);
      if (!notePaths.includes(abs)) notePaths.push(abs);
    }
    const notesHead = t("任务里引用的笔记（可直接读全文）：");
    const notePathsBlock = notePaths.length ? `${notesHead}\n${notePaths.map((p) => `- ${p}`).join("\n")}` : "";
    const dispatchTarget = resolveDispatchFolder({
      settings: delegator.settings,
      explicitCwd: resolved.opts?.cwd || "",
      explicitVault: Boolean(resolved.opts?.explicitVault),
      explicitName: resolved.opts?.projectName || "",
      agentCwd: delegator.C[resolved.opts?.agent]?.cwd || "",
      vaultPath: delegator.vaultPath,
      notePath: resolved.file?.path || "",
      contextLines: resolved.contextLines || [],
      blockText: resolved.block?.text || "",
    });
    const hintProject = resolved.projectName ?? (dispatchTarget.projectName || "");
    const repoRuleFiles = detectRepoRuleFiles(resolved.cwd || dispatchTarget.folder, delegator.vaultPath);
    const hasEntryMap = Boolean(resolved.bundle?.stats?.entryMapMode && resolved.bundle?.stats?.inlinedLinks > 0);
    const memoryHint = await delegator.memoryToolHint({ projectName: hintProject, repoRuleFiles, hasEntryMap });
    const replyText = replyPromptText(parseThread(resolved.lines, resolved.block));
    const skillLine = await delegator.skillCardPreview(resolved, skillRaw);
    const parsedHandoff = parseTaskHandoff(resolved.block?.text || "", delegator.settings?.dataDir);
    const effectiveCwd = resolved.cwd || dispatchTarget.folder || "";
    const answerRefs = (parsedHandoff.answers || []).map((rel) => {
      const clean = rel.toLowerCase().endsWith(".md") ? rel : `${rel}.md`;
      const abs = delegator.vaultPath ? path.join(delegator.vaultPath, ...clean.split("/")) : clean;
      return fs.existsSync(abs) ? abs : clean;
    });
    const handoffMeta = resolved.opts?.newSession ? (resolved.opts?.handoffMeta || {}) : {};
    const shouldIncludeHandoff = Boolean(parsedHandoff.hasHandoff || resolved.opts?.newSession);
    const verifiedDeliverables = shouldIncludeHandoff
      ? verifyDeliverables(parsedHandoff.deliverables, { cwd: effectiveCwd, vaultPath: delegator.vaultPath })
      : null;
    const gitState = shouldIncludeHandoff && effectiveCwd && (!delegator.vaultPath || !sameFolder(effectiveCwd, delegator.vaultPath))
      ? inspectGitWorktree(effectiveCwd)
      : null;
    const handoffSection = shouldIncludeHandoff
      ? formatHandoffSection(parsedHandoff, {
          verified: verifiedDeliverables,
          prevAgent: handoffMeta.prevAgent || "",
          prevCwd: handoffMeta.prevCwd || "",
          prevState: handoffMeta.prevState || "",
          latestConclusion: handoffMeta.latestConclusion || "",
          answerRefs,
          gitState,
        })
      : "";

    if (resolved.bundle && !useRawPrompt) {
      const b = resolved.bundle;
      if (memoryHint && !b.prefix.memoryHint) {
        const [stable, ...details] = memoryHint.split("\n");
        b.prefix.memoryHint = stable;
        if (details.length) (b.entries.extraSections ||= []).unshift(details.join("\n"));
      }
      b.prefix.skillLine = skillLine;
      if (notePathsBlock && !b.entries.notePaths) b.entries.notePaths = notePathsBlock;
      if (handoffSection) (b.entries.extraSections ||= []).push(handoffSection);
      if (replyText && !b.tail.replyText) b.tail.replyText = replyText;
      if (b.stats) {
        b.stats.notePathCount = notePaths.length;
        b.stats.hasSkill = Boolean(b.prefix.skillLine);
        b.stats.hasReply = Boolean(b.tail.replyText);
        if (verifiedDeliverables?.items?.length) b.stats.deliveryStatus = verifiedDeliverables.deliveryStatus;
        if (repoRuleFiles.length) b.stats.repoRuleFiles = repoRuleFiles;
      }
      resolved.prompt = renderContextBundle(b);
      return resolved;
    }

    resolved.prompt = replaceSkillCardSection(resolved.prompt, skillLine);
    const pre = [memoryHint, notePathsBlock]
      .filter((s) => s && !resolved.prompt.includes(s === notePathsBlock ? notesHead : s));
    if (pre.length) resolved.prompt = `${pre.join("\n\n")}\n\n${resolved.prompt}`;
    if (handoffSection && !resolved.prompt.includes("任务交接上下文") && !resolved.prompt.includes("Task Handoff Context")) {
      resolved.prompt = `${resolved.prompt}\n\n${handoffSection}`;
    }
    if (replyText && !resolved.prompt.includes(replyText)) resolved.prompt = `${resolved.prompt}\n\n${replyText}`;
    if (resolved.bundle?.stats) {
      resolved.bundle.stats.notePathCount = notePaths.length;
      resolved.bundle.stats.hasSkill = Boolean(skillLine || resolved.bundle.prefix.skillLine);
      resolved.bundle.stats.hasReply = Boolean(replyText || resolved.bundle.tail.replyText);
      if (repoRuleFiles.length) resolved.bundle.stats.repoRuleFiles = repoRuleFiles;
      resolved.bundle.stats.injectedChars = resolved.prompt.length;
    }
  } catch (e) { console.error("[agent-deck] 富化上下文失败（不影响派发）", e); }
  return resolved;
}

export async function readDelegationDraft(delegator, draftPath, resolved, { consume = true, expectedRaw = null, sentBody = null } = {}) {
  try {
    const vault = resolveKernelContext(delegator.plugin).host.app.vault;
    const name = draftPath.replace(/\\/g, "/");
    const file = vaultEntry(vault, /\.md$/i.test(name) ? name : name + ".md");
    if (!file) return null;
    const relPath = file.path;
    const bare = relPath.replace(/\.md$/i, "");
    const raw = await vault.read(file);
    if (expectedRaw !== null && raw !== expectedRaw) return null;
    const fields = draftFieldsOf(raw);
    if (fields.status !== "draft") return null;
    const { head, body: rawBody } = splitCard(raw);
    const body = rawBody.trim();
    if (!body) return null;
    if (!consume) {
      return {
        path: relPath,
        abs: delegator.vaultPath ? path.join(delegator.vaultPath, relPath) : relPath,
        draft: true,
        body,
        raw,
        hash: "",
        ...(fields.cwd ? { cwd: fields.cwd } : {}),
        ...(fields.project ? { project: fields.project } : {}),
      };
    }
    const updatedHead = head
      .replace(/^status: .*$/m, "status: dispatched")
      .replace(/^(created: .+)$/m, `$1\ndispatched: ${new Date().toISOString()}`);
    const next = updatedHead + (sentBody === null ? raw.slice(head.length) : `\n${sentBody}\n`);
    if (typeof vault.process === "function") {
      let written = false;
      await vault.process(file, (current) => {
        if (current !== raw) return current;
        written = true;
        return next;
      });
      if (!written) return null;
    } else await vault.modify(file, next);
    const hash = createHash("sha256").update(normalizeEol(next)).digest("hex").slice(0, 16);
    if (resolved?.file?.path) {
      await updateNote(delegator.plugin, resolved.file.path, (text) => {
        const eol = detectEol(text);
        const lines = normalizeEol(text).split("\n");
        let changed = false;
        for (let i = 0; i < lines.length; i++) {
          const line = lines[i];
          const key = p => vaultIgnoresCase(vault) ? p.toLowerCase() : p;
          if (![...line.matchAll(/\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/g)].some(([, target]) =>
            key(target.replace(/\\/g, "/").replace(/\.md$/i, "")) === key(bare))) continue;
          const indent = (/^[ \t]*/.exec(line) || [""])[0];
          const updated = `${indent}- 📄 [[${relPath}|${t("已派发载荷")}]]`;
          if (updated !== line) { lines[i] = updated; changed = true; }
        }
        return changed ? lines.join(eol) : text;
      });
    }
    return {
      path: relPath,
      abs: delegator.vaultPath ? path.join(delegator.vaultPath, relPath) : relPath,
      draft: true,
      body,
      raw,
      hash,
      ...(fields.cwd ? { cwd: fields.cwd } : {}),
      ...(fields.project ? { project: fields.project } : {}),
    };
  } catch (e) { console.error("[agent-deck] 读取派发草稿失败", e); return null; }
}

export async function writeDelegationPayload(delegator, resolved, agent, { draft = false, attachLink = draft, model = "", effort = "", cwd = "", project = "" } = {}) {
  if (!resolveKernelContext(delegator.plugin).host?.app?.vault) return null;
  try {
    const now = new Date();
    const pad = (n) => String(n).padStart(2, "0");
    const date = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
    const time = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
    const dir = resolveDataPaths(resolveKernelContext(delegator.plugin).host.settings).draftsDir;
    const anchor = resolved.block ? J.blockIdOf(resolved.lines[resolved.block.start]) : "";
    const relPath = `${dir}/${delegator.payloadName({ date, time, name: resolved.name, anchor })}`;
    const bare = relPath.replace(/\.md$/, "");
    const head = [
      "---",
      "type: 派发载荷",
      `status: ${draft ? "draft" : "dispatched"}`,
      `agent: ${agent}`,
      model ? `model: ${JSON.stringify(String(model))}` : "",
      effort ? `effort: ${JSON.stringify(String(effort))}` : "",
      project ? `project: ${JSON.stringify(String(project))}` : "",
      cwd && !sameFolder(cwd, delegator.vaultPath) ? `cwd: ${JSON.stringify(String(cwd))}` : "",
      `task: ${JSON.stringify(String(resolved.name || ""))}`,
      anchor ? `anchor: ${JSON.stringify(`[[${String(resolved.file?.path || "").replace(/\.md$/, "")}#^${anchor}]]`)}` : "",
      `created: ${now.toISOString()}`,
      "---",
      "",
      resolved.prompt,
      "",
    ].filter((l) => l !== "").join("\n");
    const vault = resolveKernelContext(delegator.plugin).host.app.vault;
    await ensureVaultFolder(resolveKernelContext(delegator.plugin).host.app, dir);
    const existing = vault.getAbstractFileByPath(relPath);
    if (existing) await vault.modify(existing, head);
    else await vault.create(relPath, head);
    if (draft || attachLink) {
      await updateNote(delegator.plugin, resolved.file.path, (text) => {
        const eol = detectEol(text);
        const lines = normalizeEol(text).split("\n");
        const at = anchor ? lines.findIndex((l) => J.blockIdOf(l) === anchor) : resolved.block.start;
        if (at < 0) return text;
        const linkIdx = lines.findIndex((l) => l.includes(`[[${relPath}`) || l.includes(`[[${bare}|`) || l.includes(`[[${bare}]]`));
        if (linkIdx >= 0) {
          const indent = (/^[ \t]*/.exec(lines[linkIdx]) || [""])[0];
          const nextLine = draft ? `${indent}- 📝 [[${relPath}|${t("派发草稿")}]]` : `${indent}- 📄 [[${relPath}|${t("本次载荷")}]]`;
          if (lines[linkIdx] === nextLine) return text;
          lines[linkIdx] = nextLine;
          return lines.join(eol);
        }
        const indent = (/^[ \t]*/.exec(lines[at]) || [""])[0] + "\t";
        lines.splice(at + 1, 0, draft ? `${indent}- 📝 [[${relPath}|${t("派发草稿")}]]` : `${indent}- 📄 [[${relPath}|${t("本次载荷")}]]`);
        return lines.join(eol);
      });
    }
    return { path: relPath, abs: delegator.vaultPath ? path.join(delegator.vaultPath, relPath) : relPath, hash: createHash("sha256").update(head).digest("hex").slice(0, 16) };
  } catch (e) { console.error("[agent-deck] 写入派发载荷失败", e); return null; }
}
