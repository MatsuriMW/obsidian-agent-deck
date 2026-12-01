// Staged prompt queue ("待派发队列") and secondary concurrency ("辅助并发" / ambient) pure logic.

import * as J from "./journal.js";
import { stripTaskMention, taskMention } from "./task-mentions.js";
import { activeJob } from "./workflow.js";

export const DEFAULT_WIP_LIMIT = 3;
export const AMBIENT_TTL_MS = 3 * 86400000;

const DRAFT_LINK_RE = /^\s*[-*+]\s+📝\s+\[\[([^\]|]+)(?:\|[^\]]*)?\]\]/;

export function resolveWipLimit(settings = {}) {
  const v = settings?.ui?.wipLimit;
  if (v !== "" && v !== null && v !== undefined && Number.isFinite(Number(v)) && Number(v) >= 0) {
    return Math.min(12, Math.round(Number(v)));
  }
  return DEFAULT_WIP_LIMIT;
}

export function pruneAmbientMap(raw = {}, now = Date.now()) {
  if (!raw || typeof raw !== "object") return {};
  const cutoff = now - AMBIENT_TTL_MS;
  const out = {};
  for (const [k, at] of Object.entries(raw)) {
    if (k && Number(at) > cutoff) out[k] = Number(at);
  }
  return out;
}

function ambientLookupIds(item) {
  if (!item) return [];
  if (typeof item === "string") return item.trim() ? [item.trim()] : [];
  const raw = [
    item.sid,
    item.sessionId,
    item.id,
    item.job?.id,
    item.job?.sessionId,
  ];
  return [...new Set(raw.map((x) => String(x || "").trim()).filter(Boolean))];
}

export function isAmbientSession(settings = {}, sessionOrId, jobs = null, now = Date.now()) {
  if (!sessionOrId) return false;
  if (typeof sessionOrId === "object" && (sessionOrId.ambient === true || sessionOrId.job?.ambient === true)) {
    return true;
  }
  const map = settings?.ambientSids;
  const cutoff = now - AMBIENT_TTL_MS;
  const ids = ambientLookupIds(sessionOrId);
  if (map && typeof map === "object") {
    for (const id of ids) {
      if (Number(map[id]) > cutoff) return true;
    }
  }
  if (jobs && typeof jobs === "object") {
    const idSet = new Set(ids);
    for (const job of Object.values(jobs)) {
      if (!job) continue;
      if (!idSet.has(job.id) && (!job.sessionId || !idSet.has(job.sessionId))) continue;
      if (job.ambient === true || (map && Number(map[job.id]) > cutoff)) return true;
    }
  }
  return false;
}

export function setAmbientSession(settings, ids, ambient, now = Date.now()) {
  if (!settings || typeof settings !== "object") return false;
  const list = (Array.isArray(ids) ? ids : [ids]).map((x) => String(x || "").trim()).filter(Boolean);
  const next = pruneAmbientMap(settings.ambientSids, now);
  let changed = Object.keys(next).length !== Object.keys(settings.ambientSids || {}).length;
  for (const id of list) {
    if (ambient) {
      if (!(id in next)) changed = true;
      next[id] = now;
    } else if (id in next) {
      delete next[id];
      changed = true;
    }
  }
  settings.ambientSids = next;
  return changed;
}

export function splitFocusAndAmbient(sessions = [], settings = {}, jobs = null, now = Date.now()) {
  const focus = [];
  const ambient = [];
  for (const s of sessions || []) {
    if (!s) continue;
    if (isAmbientSession(settings, s, jobs, now)) ambient.push(s);
    else focus.push(s);
  }
  return { focus, ambient };
}

export function countFocusActive(sessions = [], settings = {}, { jobs = null, now = Date.now() } = {}) {
  const hidden = settings?.nowHidden || {};
  const seen = new Set();
  let count = 0;
  for (const s of sessions || []) {
    if (!s || s.parentSid || (s.sid && hidden[s.sid])) continue;
    if (isAmbientSession(settings, s, jobs, now)) continue;
    const key = `${s.agent || ""}:${s.sid || s.sessionId || s.id || ""}`;
    if (seen.has(key)) continue;
    seen.add(key);
    count++;
  }
  return count;
}

function cleanStagedTitle(line, trigger = "@") {
  const bare = J.stripBlockId(stripTaskMention(String(line || ""), trigger));
  const body = bare
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+/, "")
    .replace(/^\[[ xX/-]\]\s+/, "")
    .replace(/^\*\*\d{1,2}[:：]\d{2}\*\*\s*/, "");
  return J.stripTaskKeyword(body)
    .replace(/[#*_`>[\]]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function extractStagedTasks(text, { path = "", jobs = {}, trigger = "@", defaultAgent = "claude" } = {}) {
  const lines = String(text || "").split("\n");
  if (!lines.length) return [];
  const fenced = J.fencedLines(lines);
  const activeBlockIds = new Set();
  const activeLineTexts = new Set();
  for (const job of Object.values(jobs || {})) {
    if (!job || !activeJob(job) || (path && job.path !== path)) continue;
    if (job.blockId) activeBlockIds.add(job.blockId);
    if (job.lineText) activeLineTexts.add(job.lineText);
  }

  const out = [];
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const line = lines[i];
    if (!J.LIST_RE.test(line) || J.RECORD_LINE_RE.test(line)) continue;

    const indent = J.width(line);
    let end = i;
    for (let j = i + 1; j < lines.length; j++) {
      if (!lines[j].trim()) { end = j; continue; }
      if (J.width(lines[j]) <= indent) break;
      end = j;
    }

    const kwInfo = J.kwLine(line);
    const isTodo4Ai = kwInfo?.kw === "TODO4AI";
    let draftPath = "";
    let hasLink = false;
    let childCount = 0;

    for (let n = i + 1; n <= end; n++) {
      if (fenced.has(n) || !lines[n].trim()) continue;
      if (J.markOwner(lines, n) === i) {
        if (J.LINK_RE.test(lines[n])) { hasLink = true; break; }
        const dm = DRAFT_LINK_RE.exec(lines[n]);
        if (dm) { draftPath = dm[1]; continue; }
      }
      childCount++;
    }

    if (!isTodo4Ai && !draftPath) continue;
    const blockId = J.blockIdOf(line);
    if (hasLink || (blockId && activeBlockIds.has(blockId)) || activeLineTexts.has(line)) {
      i = end;
      continue;
    }

    let mention = null;
    try { mention = taskMention(line, trigger); } catch { mention = null; }
    const title = cleanStagedTitle(line, trigger) || draftPath.split("/").pop() || "todo4AI";
    out.push({
      key: `${path}#${blockId || `L${i}`}`,
      path,
      line: i,
      end,
      lineText: line,
      blockId,
      title,
      childCount,
      draftPath,
      agent: mention?.agent || defaultAgent,
      hasExplicitAgent: Boolean(mention?.agent),
      model: mention?.model || "",
      effort: mention?.effort || "",
      reason: draftPath ? "draft" : "todo4AI",
    });
    i = end;
  }
  return out;
}

export function stagedQueueSignature(items = []) {
  return JSON.stringify(
    (items || []).map((x) => [x.key, x.line, x.title, x.agent, x.draftPath || "", x.childCount || 0, x.sourceLabel || ""]),
  );
}

export function shouldNudgeSlotPull({
  prevFocus,
  nextFocus,
  wipLimit = DEFAULT_WIP_LIMIT,
  stagedCount = 0,
  lastNudgeAt = 0,
  now = Date.now(),
  cooldownMs = 5 * 60000,
} = {}) {
  if (!(wipLimit > 0) || !Number.isInteger(prevFocus) || !Number.isInteger(nextFocus)) return false;
  if (prevFocus < wipLimit || nextFocus >= wipLimit) return false;
  if (!(stagedCount > 0)) return false;
  return now - Number(lastNudgeAt || 0) >= cooldownMs;
}

const CAPTURE_TODO4AI_RE = /^(?:TODO4AI|todo4AI|todo4ai)(?=\s|$)/;
const CAPTURE_BULLET_RE = /^\s*(?:[-*+]|\d+[.)])\s+(.*)$/;
const CAPTURE_RULE_RE = /^\s*---+\s*$/;
const CAPTURE_AI_HEADINGS = new Set([
  "## 正在做", "## 进行中", "## AI · 进行中",
  "## 还要做", "## 還要做", "## 已完成", "## AI · 已完成",
  "## Active", "## In Progress", "## Doing", "## To Do", "## Done",
]);

export function formatCaptureBlock(content, { asTodo4Ai = false } = {}) {
  const rawLines = String(content ?? "").replace(/\r\n/g, "\n").split("\n");
  while (rawLines.length && !rawLines[0].trim()) rawLines.shift();
  while (rawLines.length && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
  if (!rawLines.length) return "";

  const firstRaw = rawLines[0].trimEnd();
  const bulletMatch = CAPTURE_BULLET_RE.exec(firstRaw);
  let head;
  if (asTodo4Ai) {
    const body = (bulletMatch ? bulletMatch[1] : firstRaw).trimStart();
    head = CAPTURE_TODO4AI_RE.test(body) ? `- ${body}` : `- todo4AI ${body}`;
  } else {
    head = bulletMatch ? firstRaw.trimStart() : `- ${firstRaw.trimStart()}`;
  }

  const out = [head];
  for (let i = 1; i < rawLines.length; i++) {
    const line = rawLines[i].trimEnd();
    if (!line.trim()) continue;
    const trimmed = line.trimStart();
    out.push(CAPTURE_BULLET_RE.test(trimmed) ? `\t${trimmed}` : `\t- ${trimmed}`);
  }
  return out.join("\n");
}

function frontmatterStartIndex(lines) {
  if ((lines[0] || "").trim() !== "---") return 0;
  for (let i = 1; i < lines.length; i++) {
    if (lines[i].trim() !== "---") continue;
    return lines.slice(1, i).some((l) => /^[^\s:#-][^\n:]*\s*:/.test(l)) ? i + 1 : 0;
  }
  return 0;
}

function findBoundedFrameBounds(lines, start, fence) {
  const nextNonBlank = (from) => {
    let k = from;
    while (k < lines.length && !lines[k].trim()) k++;
    return k;
  };
  for (let open = start; open < lines.length; open++) {
    if (fence.has(open) || !CAPTURE_RULE_RE.test(lines[open])) continue;
    let heading = nextNonBlank(open + 1);
    if (!CAPTURE_AI_HEADINGS.has((lines[heading] || "").trim())) continue;
    let close = -1;
    while (heading < lines.length) {
      let end = heading + 1;
      while (end < lines.length && (fence.has(end) || !CAPTURE_RULE_RE.test(lines[end]))) end++;
      if (end >= lines.length) break;
      close = end;
      const after = nextNonBlank(end + 1);
      if (!CAPTURE_AI_HEADINGS.has((lines[after] || "").trim())) return { open, close };
      heading = after;
    }
  }
  return null;
}

export function appendCaptureToJournal(text, { content = "", asTodo4Ai = false } = {}) {
  const block = formatCaptureBlock(content, { asTodo4Ai });
  if (!block) return String(text ?? "");
  const raw = String(text ?? "");
  const crlf = raw.includes("\r\n");
  const norm = raw.replace(/\r\n/g, "\n");
  const lines = norm ? norm.split("\n") : [];
  const start = frontmatterStartIndex(lines);
  const fence = J.fencedLines(lines);
  const frame = findBoundedFrameBounds(lines, start, fence);
  const blockLines = block.split("\n");

  let resultLines;
  if (frame) {
    const hasAbove = lines.slice(start, frame.open).some((l) => l.trim());
    const hasBelow = lines.slice(frame.close + 1).some((l) => l.trim());
    if (hasAbove || !hasBelow) {
      let insertAt = frame.open;
      while (insertAt > start && !lines[insertAt - 1].trim()) insertAt--;
      const before = lines.slice(0, insertAt);
      const needsLeadBlank = insertAt > start && before.length > 0 && before[before.length - 1].trim() !== "";
      resultLines = [
        ...before,
        ...(needsLeadBlank ? [""] : []),
        ...blockLines,
        "",
        ...lines.slice(frame.open),
      ];
    } else {
      let tailEnd = lines.length;
      while (tailEnd > frame.close + 1 && !lines[tailEnd - 1].trim()) tailEnd--;
      const head = lines.slice(0, tailEnd);
      const needsBlank = tailEnd > 0 && head[head.length - 1].trim() !== "";
      resultLines = [...head, ...(needsBlank ? [""] : []), ...blockLines, ""];
    }
  } else {
    let tailEnd = lines.length;
    while (tailEnd > 0 && !lines[tailEnd - 1].trim()) tailEnd--;
    const head = lines.slice(0, tailEnd);
    const needsBlank = tailEnd > 0 && head[head.length - 1].trim() !== "";
    resultLines = [...head, ...(needsBlank ? [""] : []), ...blockLines, ""];
  }

  return resultLines.join(crlf ? "\r\n" : "\n");
}
