// Read-only task projection across project notes and journals; Markdown remains the source of truth.

import { pad } from "../constants.js";
import { t } from "../i18n.js";
import {
  LIST_RE, width, frontmatterEnd, ignoredMarkdownLines, indentedCodeBlockLines,
  stripInlineCodeSpans, extractWikilinkRefs, parseMirrorRef,
} from "../core/outline.js";
import { kwLine, linkLine, parseLink, RECORD_LINE_RE, QUESTION_RE, RESULT_RE } from "../journal/core.js";
import { blockIdOf, stripBlockId, stripInlineTitleMarkup, extractConclusionBody } from "../journal/text.js";
import { cleanBoardCardTitle } from "./fractal-board-model.js";
import { CHILD_GROUP } from "../journal/child-executions.js";
import { detectEol, isWinReservedFilename, normalizeEol, restoreEol, sameFolder, sanitizeFilename, stripBom, stripControlChars } from "../infra/platform.js";
import { projectKey, sessionProjectResolver } from "./folders.js";
import { normalizeProjectRoot } from "../host/session-paths.js";
import { resolveSessionDisplayTitle } from "../core/session-title-core.js";
import { extractInlineClockMinutes, normalizeDateOnly, resolveTaskTimestamp } from "../core/task-timestamp-policy.js";
import { isActiveNowSession, isWaitingSession, normalizeJobState } from "./session-groups.js";
import { activeJob } from "../delegation/workflow.js";

export const PROJECT_TASK_STATUS_CHOICES = Object.freeze([
  "TODO", "DOING", "PAUSED", "DONE",
  "CANCELLED", "FAILED", "SUSPENDED",
  "LATER", "WAITING",
  "TOREVIEW", "NEEDOK", "ERRORED", "HITLIMIT", "DELEGATED", "todo4AI",
]);

export const PROJECT_TASK_STATUS_SET = new Set([
  ...PROJECT_TASK_STATUS_CHOICES,
  "CANCELED", "WAIT", "QUEUED",
]);

const unique = (items) => [...new Set(items.filter(Boolean))];
const recordBody = /^(?:💬|❓|✍️?|📋|⏱|🔗|(?:第\d+轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:])/u;
const ANSWER_SUBLINE_RE = /^\s*[-*+]\s+✍️/u;
const identity = (sourcePath, blockId) => `${sourcePath}#${blockId}`;

function visibleLine(raw) {
  const s = String(raw || "");
  if (!s.includes("<!--") && !s.includes("%%")) return s;
  const masked = stripInlineCodeSpans(s);
  const ranges = [];
  for (const m of masked.matchAll(/<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/g)) {
    ranges.push([m.index, m.index + m[0].length]);
  }
  if (!ranges.length) return s;
  let out = "";
  let pos = 0;
  for (const [start, end] of ranges) {
    out += s.slice(pos, start);
    pos = end;
  }
  return out + s.slice(pos);
}

function linkedProjects(line, resolveProject) {
  return unique(extractWikilinkRefs([line], { embeds: true }).flatMap(({ target }) => {
    const resolved = resolveProject(target);
    return Array.isArray(resolved) ? resolved : [];
  }));
}

function mirrorAt(raw) {
  const line = stripBlockId(raw).trimEnd();
  // The native mirror grammar also applies to a standalone block embed in a project note.
  return parseMirrorRef(LIST_RE.test(line) ? line : `- ${line.trimStart()}`);
}

export function parseInlineEstimateMinutes(raw = "") {
  const masked = stripInlineCodeSpans(String(raw || "")).replace(/\[\[[^\]]+\]\]/g, "");
  const hm = /(?:^|\s)(?:~|预计\s*)(\d+)\s*h\s*(\d+)\s*m(?=\s|$)/i.exec(masked);
  if (hm) return Number(hm[1]) * 60 + Number(hm[2]);
  const hrs = /(?:^|\s)(?:~(\d+(?:\.\d+)?)\s*h|预计\s*(\d+(?:\.\d+)?)\s*(?:h|小时))(?=\s|$)/i.exec(masked);
  if (hrs) {
    const v = Number(hrs[1] || hrs[2]);
    if (Number.isFinite(v) && v > 0) return Math.round(v * 60);
  }
  const mins = /(?:^|\s)(?:~(\d+)\s*m(?:in)?|预计\s*(\d+)\s*(?:m|min|分钟))(?=\s|$)/i.exec(masked);
  if (mins) {
    const v = Number(mins[1] || mins[2]);
    if (Number.isFinite(v) && v > 0) return v;
  }
  return null;
}

export function formatEstimateMinutes(mins) {
  const n = Math.round(Number(mins) || 0);
  if (!(n > 0)) return "";
  if (n >= 60 && n % 60 === 0) return `${n / 60}h`;
  if (n > 60 && n % 30 === 0) return `${(n / 60).toFixed(1).replace(/\.0$/, "")}h`;
  if (n >= 60) return `${Math.floor(n / 60)}h${n % 60}m`;
  return `${n}m`;
}

function splitLineTail(raw = "") {
  const s = String(raw || "");
  const bid = blockIdOf(s);
  const core = stripBlockId(s).trimEnd();
  return { core, bid };
}

export function rewriteTaskLineEstimate(raw, minutes) {
  const { core, bid } = splitLineTail(raw);
  const cleaned = core
    .replace(/\s+(?:~(?:\d+h\s*\d+m|\d+(?:\.\d+)?[hm](?:in)?)|预计\s*\d+(?:\.\d+)?\s*(?:h|小时|m|min|分钟))(?=\s|$)/gi, "")
    .trimEnd();
  const est = Number(minutes) > 0 ? ` ~${formatEstimateMinutes(minutes)}` : "";
  return `${cleaned}${est}${bid ? ` ^${bid}` : ""}`;
}

export function rewriteTaskLinePriority(raw, level = "") {
  const { core, bid } = splitLineTail(raw);
  const norm = ["A", "B", "C"].includes(String(level || "").toUpperCase()) ? String(level).toUpperCase() : "";
  const m = /^(\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX/-]\]\s+)?(?:\*\*\d{1,2}[:：]\d{2}\*\*\s*)?(?:[A-Za-z][A-Za-z0-9_-]*\s+)?)([\s\S]*)$/.exec(core);
  if (!m) return String(raw || "");
  const body = m[2].replace(/^(?:\[#[ABC]\]|P[0-3])\s+/i, "");
  const prioPrefix = norm ? `[#${norm}] ` : "";
  return `${m[1]}${prioPrefix}${body}${bid ? ` ^${bid}` : ""}`.trimEnd();
}

export function rewriteTaskLineTitle(raw, nextTitle = "") {
  const { core, bid } = splitLineTail(raw);
  const cleanNext = String(nextTitle || "").replace(/\r?\n/g, " ").trim();
  if (!cleanNext) return String(raw || "");
  const m = /^(\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX/-]\]\s+)?(?:\*\*\d{1,2}[:：]\d{2}\*\*\s*)?(?:[A-Za-z][A-Za-z0-9_-]*\s+)?(?:\[#[ABC]\]\s+)?)([\s\S]*)$/.exec(core);
  if (!m) return String(raw || "");
  const estMatch = /(\s+~(?:\d+h\s*\d+m|\d+(?:\.\d+)?[hm](?:in)?))(?=\s|$)/i.exec(m[2]);
  const keepEst = estMatch && !/~(?:\d+h\s*\d+m|\d+(?:\.\d+)?[hm](?:in)?)/i.test(cleanNext) ? estMatch[1] : "";
  const agentMatch = /(\s+@[A-Za-z0-9_-]+)(?=\s|$)/.exec(m[2]);
  const keepAgent = agentMatch && !/@[A-Za-z0-9_-]+/.test(cleanNext) ? agentMatch[1] : "";
  return `${m[1]}${cleanNext}${keepAgent}${keepEst}${bid ? ` ^${bid}` : ""}`.trimEnd();
}

export function classifyProjectBoardColumn(kw = "", state = "") {
  const upper = String(kw || "").toUpperCase();
  if (["PAUSED", "SUSPENDED", "ERRORED", "HITLIMIT", "FAILED", "CANCELED", "CANCELLED"].includes(upper)
    || state === "error" || state === "limit") return "paused";
  if (upper === "DONE" || state === "done" || state === "cancelled") return "done";
  if (["DOING", "NOW", "IN-PROGRESS", "DELEGATED"].includes(upper) || state === "run") return "doing";
  if (["NEEDOK", "TOREVIEW", "WAITING", "WAIT"].includes(upper) || state === "needs-approval") return "review";
  return "todo";
}

function nearestProjects(stack, headings, defaults) {
  let best = null;
  for (const entry of [...stack, ...headings]) {
    if (entry.own?.length && (!best || entry.seq > best.seq)) best = entry;
  }
  return best ? best.own : defaults;
}

export function extractDayFromNotePath(notePath = "") {
  const base = String(notePath || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");
  if (!base) return "";
  const m = /(\d{4})\D(\d{1,2})\D(\d{1,2})/.exec(base) || /(?:^|\D)(\d{4})(\d{2})(\d{2})(?:\D|$)/.exec(base);
  if (!m) return "";
  const y = Number(m[1]);
  const mon = Number(m[2]);
  const d = Number(m[3]);
  if (y < 1970 || mon < 1 || mon > 12 || d < 1 || d > 31) return "";
  return `${y}-${pad(mon)}-${pad(d)}`;
}

function shortNoteName(notePath = "") {
  return String(notePath || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");
}

/** Parse task rows without assuming project names, note folders, or host-specific metadata. */
export function parseProjectTaskSource(text, {
  sourcePath = "", defaultProjects = [], resolveProject = () => [], resolveReference = () => "", taskStatuses, noteDate = "",
} = {}) {
  const lines = stripBom(text).split(/\r?\n/);
  const bodyStart = frontmatterEnd(lines, { requireClosed: true, requireKey: true });
  let resolvedNoteDate = normalizeDateOnly(noteDate);
  if (!resolvedNoteDate && bodyStart > 0) {
    for (let i = 1; i < bodyStart - 1; i += 1) {
      const fmDate = /^\s*date\s*:\s*(.+?)\s*$/i.exec(lines[i]);
      if (fmDate) {
        resolvedNoteDate = normalizeDateOnly(fmDate[1]);
        if (resolvedNoteDate) break;
      }
    }
  }
  const ignored = ignoredMarkdownLines(lines, bodyStart);
  const indented = indentedCodeBlockLines(lines, bodyStart, ignored);
  const defaults = unique(defaultProjects);
  const tasks = [], references = [], anchors = [], stack = [], headings = [];
  let seq = 0;

  for (let line = bodyStart; line < lines.length; line += 1) {
    const raw = lines[line];
    if (ignored.has(line) || indented.has(line) || /^\s*>/.test(raw)) continue;
    const visible = visibleLine(raw);
    if (!visible.trim()) continue;
    const depth = width(visible);
    while (headings.length && headings.at(-1).indent > depth) headings.pop();
    const heading = /^ {0,3}(#{1,6})\s+(.+)$/.exec(visible);
    if (heading) {
      // Indented headings still belong to their list ancestor (including AI records).
      while (stack.length && stack.at(-1).indent >= depth) stack.pop();
      while (headings.length && headings.at(-1).indent === depth && headings.at(-1).level >= heading[1].length) headings.pop();
      if (stack.some((item) => item.record)) continue;
      const own = linkedProjects(heading[2], resolveProject);
      headings.push({ level: heading[1].length, indent: depth, own, seq: ++seq });
      continue;
    }

    while (stack.length && stack.at(-1).indent >= depth) stack.pop();
    const bullet = LIST_RE.exec(visible);
    const mirror = mirrorAt(visible);
    if (!bullet && !mirror) {
      const id = blockIdOf(visible);
      if (id) anchors.push({ sourcePath, line, blockId: id });
      continue;
    }
    const parent = [...stack].reverse().find((item) => item.task)?.task;
    const inRecord = stack.some((item) => item.record);
    if (stack.some((item) => item.childExecutions)) continue;
    if (CHILD_GROUP.test(raw)) {
      stack.push({ indent: depth, own: [], seq: ++seq, record: true, childExecutions: true });
      continue;
    }
    const parsed = bullet ? kwLine(visible, taskStatuses) : null;
    const body = parsed?.body || bullet?.[2] || "";
    const isRecord = inRecord || RECORD_LINE_RE.test(visible)
      || recordBody.test(stripInlineTitleMarkup(body)) || (!parsed?.kw && /^🤖/u.test(body));
    // A mirror's target names its source, not the project that is displaying the mirror.
    const own = isRecord || mirror ? [] : linkedProjects(visible, resolveProject);
    const ownRecord = isRecord || mirror ? [] : own;
    const projects = nearestProjects(stack, headings, defaults);
    const effectiveProjects = ownRecord.length ? ownRecord : projects;

    if (parent && bullet && !parsed?.kw && !mirror && !parseLink(visible) && !/^\s*(?:[-*+]|\d+[.)])\s+🔗/u.test(visible)) {
      const cleaned = stripBlockId(visible).replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "").trim();
      if (cleaned && parent.recordLines.length < 12) parent.recordLines.push(cleaned);
      if (isRecord || QUESTION_RE.test(visible) || ANSWER_SUBLINE_RE.test(visible) || RESULT_RE.test(visible)) {
        parent.hasAiRecord = true;
      }
    }

    // Session links and AI conclusions/questions describe their nearest actual task.
    if (parent && !inRecord) {
      const link = parseLink(visible);
      if (link) {
        if (!parent.sid) { parent.agent = link.agent || ""; parent.sid = link.sid || ""; }
        if (link.sid && !parent.sids.includes(link.sid)) parent.sids.push(link.sid);
      }
      const conclusion = extractConclusionBody(visible.trim());
      if (conclusion) parent.excerpt = conclusion;
      if (QUESTION_RE.test(visible)) {
        parent.hasPendingQuestion = true;
        parent.pendingQuestionId = blockIdOf(visible) || "";
        parent.pendingQuestion = stripBlockId(visible).replace(/^\s*[-*+]\s+❓\s*(?:第\d+轮|Round\s+\d+)?[：:]?\s*/i, "").trim();
      } else if (ANSWER_SUBLINE_RE.test(visible)) {
        const rest = visible.replace(/^\s*[-*+]\s+✍️\s*(?:答|Answer)?[：:]?\s*/i, "").replace(/\s+\^[A-Za-z0-9-]+\s*$/, "").trim();
        if (rest) {
          parent.hasPendingQuestion = false;
          parent.pendingQuestionId = "";
          parent.pendingQuestion = "";
        }
      } else if (RESULT_RE.test(visible) && parent.hasPendingQuestion) {
        parent.hasPendingQuestion = false;
        parent.pendingQuestionId = "";
        parent.pendingQuestion = "";
      }
    }

    if (mirror && !isRecord) {
      references.push({
        sourcePath, line, raw, targetPath: resolveReference(mirror.target) || "",
        blockId: mirror.blockId, ownBlockId: blockIdOf(visible), projects: [...effectiveProjects],
      });
      stack.push({ indent: depth, own: [], seq: ++seq, record: false });
      continue;
    }

    let task = null;
    if (parsed?.kw && !isRecord) {
      const blockId = parsed.blockId || "";
      const visibleNoId = stripBlockId(visible);
      const prioMatch = /\[#([ABC])\]|\b(P[0-3])\b/i.exec(visibleNoId);
      const priority = prioMatch ? (prioMatch[1] || prioMatch[2] || "").toUpperCase() : "";
      const titleMarkdown = stripBlockId(parsed.body).trim();
      const estimateMinutes = parseInlineEstimateMinutes(visibleNoId);
      const clockMinutes = extractInlineClockMinutes(visibleNoId);
      task = {
        key: identity(sourcePath, blockId || `line:${line}`), sourcePath, line, raw, blockId,
        title: cleanBoardCardTitle(parsed.body) || parsed.body, titleMarkdown, kw: parsed.kw,
        column: classifyProjectBoardColumn(parsed.kw), projects: [...effectiveProjects],
        parentTitle: parent?.title || "", parentLine: Number.isInteger(parent?.line) ? parent.line : -1,
        estimateMinutes, clockMinutes, noteDate: resolvedNoteDate, agent: "", sid: "", sids: [],
        excerpt: "", recordLines: [], hasAiRecord: false,
        hasPendingQuestion: false, pendingQuestionId: "", pendingQuestion: "", priority,
      };
      tasks.push(task);
    } else if (!isRecord) {
      const id = blockIdOf(visible);
      if (id) anchors.push({ sourcePath, line, blockId: id });
    }
    stack.push({ indent: depth, own: ownRecord, seq: ++seq, task, record: isRecord });
  }
  return { sourcePath, tasks, references, anchors };
}

/** Merge mirror ownership into original rows; block identities are scoped to their source note. */
export function collectProjectTasks(sources = []) {
  const tasks = sources.flatMap((source) => source.tasks || []).map((task) => ({
    ...task,
    projects: [...task.projects],
    sids: [...(task.sids || [])],
    recordLines: [...(task.recordLines || [])],
  }));
  const references = sources.flatMap((source) => source.references || []);
  const anchors = sources.flatMap((source) => source.anchors || []);
  const blocks = new Map();
  const add = (key, entry) => {
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push(entry);
  };
  for (const task of tasks) if (task.blockId) add(identity(task.sourcePath, task.blockId), { task });
  for (const ref of references) if (ref.ownBlockId) add(identity(ref.sourcePath, ref.ownBlockId), { ref });
  for (const anchor of anchors) if (anchor.blockId) add(identity(anchor.sourcePath, anchor.blockId), { nonTask: true });

  for (const entries of blocks.values()) {
    if (entries.length < 2) continue;
    for (const { task } of entries) if (task) {
      task.conflict = true;
      task.key = `${task.key}:line:${task.line}`;
    }
  }

  for (const ref of references) {
    const seen = new Set();
    let current = ref;
    while (current.targetPath) {
      const key = identity(current.targetPath, current.blockId);
      if (seen.has(key)) break;
      seen.add(key);
      const entries = blocks.get(key);
      if (entries?.length !== 1) break;
      const { task, ref: next } = entries[0];
      if (task) {
        task.projects = unique([...task.projects, ...ref.projects]);
        break;
      }
      if (!next) break;
      current = next;
    }
  }
  return tasks;
}

function runtimeStateLabel(state = "") {
  if (state === "needs-approval") return t("待授权");
  if (state === "run" || state === "starting" || state === "running" || state === "busy") return t("在跑");
  if (state === "wait" || state === "quiet") return t("等你");
  if (state === "queued") return t("排队");
  if (state === "error") return t("异常");
  if (state === "limit") return t("限额");
  return "";
}

function roundRecordFallback(meta, existing = []) {
  if (existing?.length || !Array.isArray(meta?.rounds) || !meta.rounds.length) return existing || [];
  const out = [];
  for (const r of meta.rounds.filter((item) => item && !item.isBtw).slice(-3)) {
    const ask = String(r.ask || "").replace(/\s+/g, " ").trim();
    const said = String(r.said || "").replace(/\s+/g, " ").trim();
    if (ask && out.length < 6) out.push(`❓ ${ask.slice(0, 120)}`);
    if (said && out.length < 6) out.push(`💬 ${said.slice(0, 160)}`);
  }
  return out;
}

/** Enrich project task cards with separate runtime AI session metadata without altering Markdown status. */
export function enrichProjectBoardTasks({
  tasks = [],
  project = null,
  sessions = [],
  jobs = {},
  usageMeta = null,
  now = Date.now(),
  dayCutoffHours = 0,
} = {}) {
  const sessionBySid = new Map();
  for (const s of sessions || []) {
    if (s?.sid && !sessionBySid.has(s.sid)) sessionBySid.set(s.sid, s);
  }
  const jobBySid = new Map();
  const jobByAnchor = new Map();
  for (const job of Object.values(jobs || {})) {
    if (!job) continue;
    if (job.sessionId) {
      const prev = jobBySid.get(job.sessionId);
      if (!prev || activeJob(job)) jobBySid.set(job.sessionId, job);
    }
    if (job.path && job.blockId) {
      const key = `${job.path}#${job.blockId}`;
      const prev = jobByAnchor.get(key);
      if (!prev || activeJob(job)) jobByAnchor.set(key, job);
    }
    if (job.path && Number.isInteger(job.line) && job.line >= 0) {
      const key = `${job.path}:${job.line}`;
      const prev = jobByAnchor.get(key);
      if (!prev || activeJob(job)) jobByAnchor.set(key, job);
    }
  }

  const projectNoteSet = new Set([...(project?.notePaths || []), project?.notePath].filter(Boolean));
  const seenSids = new Set();
  const enriched = (tasks || []).map((task) => {
    for (const sid of task.sids || []) seenSids.add(sid);
    if (task.sid) seenSids.add(task.sid);
    const primarySid = task.sid || task.sids?.[0] || "";
    const linkedSession = primarySid ? sessionBySid.get(primarySid) || null : null;
    const anchorJob = (task.blockId && jobByAnchor.get(`${task.sourcePath}#${task.blockId}`))
      || jobByAnchor.get(`${task.sourcePath}:${task.line}`)
      || (primarySid && jobBySid.get(primarySid))
      || null;
    const activeJobRef = anchorJob && activeJob(anchorJob) ? anchorJob : null;
    const meta = primarySid ? usageMeta?.get?.(primarySid) || null : null;

    let runtimeState = "";
    if (activeJobRef) runtimeState = normalizeJobState(activeJobRef);
    else if (linkedSession && isActiveNowSession(linkedSession, now)) runtimeState = linkedSession.state || "";
    else if (linkedSession || primarySid) runtimeState = "settled";

    const isProjectNote = projectNoteSet.has(task.sourcePath);
    const pathDay = extractDayFromNotePath(task.sourcePath);
    const tsInfo = resolveTaskTimestamp({
      linkedSessionLastAt: linkedSession?.lastAt,
      linkedSessionStartedAt: linkedSession?.startedAt,
      jobEndedAt: anchorJob?.endedAt,
      jobStartedAt: anchorJob?.startedAt,
      pathDay,
      noteDate: task.noteDate || "",
      clockMinutes: task.clockMinutes ?? null,
      dayCutoffHours,
    });
    const day = tsInfo.day || pathDay;
    const sortTs = tsInfo.eventTs;
    const rounds = Number(linkedSession?.rounds) || (Array.isArray(meta?.rounds) ? meta.rounds.filter((r) => r && !r.isBtw).length : 0);
    const tokens = Number(linkedSession?.tokens) || Number(meta?.tokens) || Number(anchorJob?.tokens) || 0;
    const agent = task.agent || linkedSession?.agent || anchorJob?.agent || "";
    const recordLines = roundRecordFallback(meta, task.recordLines);
    const hasAiRecord = Boolean(task.hasAiRecord || (!task.recordLines?.length && recordLines.length));

    return {
      ...task,
      kind: "task",
      isProjectNote,
      day,
      eventTs: tsInfo.eventTs,
      tsPrecision: tsInfo.tsPrecision,
      tsSource: tsInfo.tsSource,
      sourceType: isProjectNote ? "project" : "journal",
      sourceLabel: isProjectNote ? t("项目页") : (day || shortNoteName(task.sourcePath)),
      agent,
      sid: primarySid,
      session: linkedSession || (primarySid ? { sid: primarySid, agent, cwd: meta?.cwd || anchorJob?.cwd || project?.cwd || "", title: task.title } : null),
      activeJob: activeJobRef,
      runtimeState,
      runtimeLabel: runtimeState === "settled" ? t("已结束") : runtimeStateLabel(runtimeState),
      recordLines,
      hasAiRecord,
      rounds,
      tokens,
      sortTs,
    };
  });

  return { tasks: enriched, seenSids };
}

/** Build deduplicated external session cards for sessions not bound to any board task. */
export function buildExternalSessionCards({
  resolve = sessionProjectResolver(),
  project = null,
  sessions = [],
  seenSids = new Set(),
  usageMeta = null,
  usage = null,
  autoTitles = null,
  now = Date.now(),
} = {}) {
  if (!project) return [];
  const cwdRoot = normalizeProjectRoot(project.cwd || "");
  const nameKey = projectKey(project.name || "");
  const out = [];
  const localSeen = new Set(seenSids);

  for (const s of sessions || []) {
    if (!s?.sid || localSeen.has(s.sid)) continue;
    if (s.parentSid || s.isSubagent || s.isSideQuestion) continue;
    if (s.remoteHost) continue;
    const { dispatchRoot, projectName } = resolve(s);
    if (dispatchRoot && project.cwd) {
      if (!sameFolder(dispatchRoot, cwdRoot || project.cwd)) continue;
    } else if (!nameKey || projectKey(projectName || s.project) !== nameKey) continue;
    localSeen.add(s.sid);
    const isNow = isActiveNowSession(s, now);
    const column = !isNow
      ? "done"
      : (s.state === "error" || s.state === "limit" ? "paused" : s.state === "needs-approval" ? "review" : "doing");
    const runtimeState = isNow ? (s.state || "") : "settled";
    const meta = usageMeta?.get?.(s.sid) || null;
    const rounds = Number(s.rounds) || (Array.isArray(meta?.rounds) ? meta.rounds.filter((r) => r && !r.isBtw).length : 0);
    const tokens = Number(s.tokens) || Number(meta?.tokens) || 0;
    const recordLines = roundRecordFallback(meta, []);
    const firstRoundAsk = Array.isArray(meta?.rounds)
      ? meta.rounds.map((r) => (r && !r.isBtw ? String(r.ask || "").replace(/\s+/g, " ").trim() : "")).find(Boolean) || ""
      : "";
    const eventTs = Number(s.lastAt) || Number(s.startedAt) || 0;
    out.push({
      key: `session:${s.agent || ""}:${s.sid}`,
      kind: "session",
      column,
      title: resolveSessionDisplayTitle(s, {
        usage,
        meta,
        autoTitles,
        fallbackPrompt: firstRoundAsk,
        fallback: t("未命名会话"),
        max: 80,
      }),
      sourcePath: "",
      line: -1,
      kw: "",
      blockId: "",
      parentTitle: "",
      isProjectNote: false,
      day: "",
      eventTs,
      tsPrecision: eventTs > 0 ? "exact" : "none",
      tsSource: eventTs > 0 ? "session" : "none",
      sourceType: "session",
      sourceLabel: t("外部会话"),
      agent: s.agent || "",
      sid: s.sid,
      session: s,
      activeJob: s.job && activeJob(s.job) ? s.job : null,
      runtimeState,
      runtimeLabel: runtimeState === "settled" ? t("已结束") : runtimeStateLabel(runtimeState),
      rounds,
      tokens,
      excerpt: "",
      recordLines,
      hasAiRecord: recordLines.length > 0,
      hasPendingQuestion: isWaitingSession(s, now) && s.state === "needs-approval",
      pendingQuestionId: "",
      pendingQuestion: "",
      priority: "",
      sortTs: eventTs,
    });
  }
  return out;
}

function insertLineUnderHeadingOrEnd(text, entryLine, headingNames = [], fallbackHeading = "") {
  const eol = detectEol(text);
  const norm = normalizeEol(text || "");
  const lines = norm ? norm.split("\n") : [];
  const fenced = new Set(ignoredMarkdownLines(lines, 0));
  const headingSet = new Set(headingNames.map((h) => h.toLowerCase()));

  let headIdx = -1;
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const m = /^\s*#{1,6}\s+(.+?)\s*#*$/.exec(lines[i]);
    if (m && headingSet.has(m[1].trim().toLowerCase())) {
      headIdx = i;
      break;
    }
  }

  if (headIdx >= 0) {
    let end = headIdx + 1;
    while (end < lines.length && (fenced.has(end) || (!/^\s*#{1,6}\s/.test(lines[end]) && !/^\s*---+\s*$/.test(lines[end])))) {
      end++;
    }
    while (end > headIdx + 1 && !lines[end - 1].trim()) end--;
    lines.splice(end, 0, entryLine);
    const out = lines.join("\n");
    return restoreEol(norm.endsWith("\n") && !out.endsWith("\n") ? `${out}\n` : out, eol);
  }

  const base = norm.replace(/\n+$/, "");
  const block = fallbackHeading ? `${fallbackHeading}\n${entryLine}` : entryLine;
  const next = base ? `${base}\n\n${block}` : block;
  const legacy = base ? `${base}\n${entryLine}` : entryLine;
  return restoreEol(norm.endsWith("\n") || !norm ? `${(fallbackHeading ? next : legacy)}\n` : (fallbackHeading ? next : legacy), eol);
}

export function formatProjectTodoLine(title, { keyword = "TODO", agent = "" } = {}) {
  const cleanTitle = String(title || "").replace(/\r?\n/g, " ").trim();
  if (!cleanTitle) return "";
  const rawKw = String(keyword || "").trim();
  const kw = rawKw === "todo4AI" ? "todo4AI" : (/^[A-Z][A-Z0-9_-]*$/.test(rawKw) ? rawKw : "TODO");
  const cleanAgent = String(agent || "").trim().replace(/^@+/, "");
  const suffix = cleanAgent && !new RegExp(`@${cleanAgent}\\b`, "i").test(cleanTitle) ? ` @${cleanAgent}` : "";
  return `- ${kw} ${cleanTitle}${suffix}`;
}

/** Build one Markdown task line plus an optional bound session link child line. */
export function formatProjectTodoLines(title, { keyword = "TODO", agent = "", sid = "", linkTitle = "" } = {}) {
  const cleanTitle = String(title || "").replace(/\r?\n/g, " ").trim();
  if (!cleanTitle) return [];
  const entryLine = formatProjectTodoLine(cleanTitle, { keyword, agent: sid ? "" : agent });
  if (!entryLine) return [];
  if (sid && agent) {
    return [entryLine, linkLine("  ", agent, linkTitle || cleanTitle, sid)];
  }
  return [entryLine];
}

export function appendProjectTodoToText(text, title, {
  headingNames = ["任务看板", "Tasks", "To do", "待办", "待辦", "TODO"],
  keyword = "TODO",
  agent = "",
  sid = "",
  linkTitle = "",
} = {}) {
  const todoLines = formatProjectTodoLines(title, { keyword, agent, sid, linkTitle });
  if (!todoLines.length) return String(text || "");
  return insertLineUnderHeadingOrEnd(text, todoLines.join("\n"), headingNames);
}

export function safeVaultRelPath(raw = "") {
  const parts = String(raw || "").replace(/\\/g, "/").trim().replace(/^\/+|\/+$/g, "").split("/").filter(Boolean);
  if (!parts.length || parts.some((p) => p === "." || p === "..")) return "";
  return parts.join("/");
}

/** Return true if any segment in a vault-relative path contains Windows-illegal chars or reserved DOS names. */
export function hasUnsafeWinVaultPath(relPath = "") {
  const clean = String(relPath || "").replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!clean) return false;
  return clean.split("/").filter(Boolean).some((seg) => (
    stripControlChars(seg, "") !== seg
    || /[<>:"|?*]/.test(seg)
    || /[. ]$/.test(seg)
    || isWinReservedFilename(seg)
  ));
}

/** Build default vault-relative path for a newly created project note. */
export function defaultProjectNotePath(project, { defaultFolder = "" } = {}) {
  const stem = sanitizeFilename(project?.name || "Project", { fallback: "Project" });
  const folder = safeVaultRelPath(defaultFolder);
  return folder ? `${folder}/${stem}.md` : `${stem}.md`;
}

/** Build native Markdown template for a top-level project note. */
export function buildProjectNoteTemplate({ projectName = "", cwd = "" } = {}) {
  const cleanName = String(projectName || "").replace(/"/g, '\\"').replace(/\r?\n/g, " ").trim() || "Project";
  const cleanCwd = String(cwd || "").replace(/"/g, '\\"').replace(/\r?\n/g, " ").trim();
  return [
    "---",
    "type: project",
    `project-name: "${cleanName}"`,
    ...(cleanCwd ? [`project-folder: "${cleanCwd}"`] : []),
    "---",
    "",
    `# ${String(projectName || cleanName).replace(/\r?\n/g, " ").trim()}`,
    "",
    `## ${t("待办")}`,
    "",
  ].join("\n");
}

/** Resolve the vault-relative subfolder used to store dated project梳理/log notes. */
export function resolveProjectLogFolder(project, { defaultSubdir = t("日志") } = {}) {
  if (!project) return "";
  const notePath = String(project.notePath || "").replace(/\\/g, "/");
  const noteDir = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
  const rawLogFolder = String(project.logFolder || "").trim();
  if (rawLogFolder) {
    const clean = safeVaultRelPath(rawLogFolder);
    if (!clean) return "";
    return rawLogFolder.startsWith("/") || !noteDir ? clean : `${noteDir}/${clean}`;
  }
  const sub = safeVaultRelPath(defaultSubdir) || "logs";
  if (project.exclusiveDir) {
    const ex = safeVaultRelPath(project.exclusiveDir);
    return ex ? `${ex}/${sub}` : "";
  }
  if (!notePath) return "";
  const safeName = sanitizeFilename(project.name || shortNoteName(notePath) || "Project", { fallback: "Project" });
  const prefix = noteDir ? `${noteDir}/${safeName}` : safeName;
  return safeVaultRelPath(`${prefix}/${sub}`);
}

/** Build native Markdown template for a dated project梳理/log note inside its log folder. */
export function buildProjectLogNoteTemplate({ projectName = "", day = "", title = "" } = {}) {
  const cleanProj = String(projectName || "").replace(/"/g, '\\"').trim();
  const cleanDay = String(day || "").trim();
  const cleanTitle = String(title || "").replace(/\r?\n/g, " ").trim() || t("梳理");
  const heading = [cleanDay, cleanTitle].filter(Boolean).join(" ");
  return [
    "---",
    ...(cleanProj ? [`project: "${cleanProj}"`] : []),
    ...(cleanDay ? [`date: ${cleanDay}`] : []),
    "---",
    "",
    `# ${heading}`,
    "",
    `## ${t("结论与现状")}`,
    "",
    "",
    `## ${t("待办与后续")}`,
    "",
    "- TODO ",
    "",
    `## ${t("关键记录")}`,
    "",
    "",
  ].join("\n");
}

/** Idempotently append a project log wikilink into the top-level project note's log index section. */
export function appendProjectLogIndexEntry(text, {
  logPath = "",
  label = "",
  summary = "",
  headingNames = ["日志性文件索引", "日志性文件", "日志索引", "项目日志", "日誌性檔案索引", "日誌索引", "Project Logs", "Logs"],
} = {}) {
  const cleanTarget = String(logPath || "").replace(/\\/g, "/").replace(/\.md$/i, "").trim();
  if (!cleanTarget) return { text: String(text || ""), changed: false };
  const norm = normalizeEol(text || "");
  const lines = norm ? norm.split("\n") : [];
  const fenced = new Set(ignoredMarkdownLines(lines, 0));
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const refs = extractWikilinkRefs([lines[i]], { embeds: true });
    if (refs.some((r) => String(r.target || "").replace(/\\/g, "/").replace(/\.md$/i, "").trim() === cleanTarget)) {
      return { text: String(text || ""), changed: false };
    }
  }
  const display = String(label || shortNoteName(cleanTarget)).trim();
  const cleanSummary = String(summary || "").replace(/\r?\n/g, " ").trim();
  const entryLine = cleanSummary ? `- [[${cleanTarget}|${display}]]：${cleanSummary}` : `- [[${cleanTarget}|${display}]]`;
  const next = insertLineUnderHeadingOrEnd(text, entryLine, headingNames, `## ${t("日志索引")}`);
  return { text: next, changed: next !== String(text || "") };
}
