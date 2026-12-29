// Child executions are journal records, without task keywords or separate time blocks.
// Agents opt in through the `nestChildExecutions` capability; every reader of the
// three HTML-comment anchors below goes through the helpers exported here.
import * as J from "./index.js";
import { AGENTS, fmtTok } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { t } from "../i18n.js";

export const CHILD_GROUP = /<!-- ad-child-group:([a-z0-9]+) -->\s*$/;
const CHILD_MARK = "<!-- ad-child:";
const CHILD_ANCHOR = /\s+<!-- ad-child(?:-group|-detail)?:[a-z0-9-]+ -->/i;

/** Whether a line is one child execution record (not its group or detail line). */
export const isChildRecordLine = (line) => line.includes(CHILD_MARK);
/** Cheap pre-check before scanning a note for child anchors. */
export const hasChildAnchors = (text) => text.includes("<!-- ad-child");
/** The trailing anchor comment on a line, for hiding it in the editor. */
export const childAnchorMatch = (line) => CHILD_ANCHOR.exec(line);

function rootSession(meta, sid) {
  const visited = new Set([sid]);
  let parent = meta.get(sid)?.parentSid;
  while (parent && !visited.has(parent)) {
    visited.add(parent);
    const next = meta.get(parent)?.parentSid;
    if (!next) return parent;
    parent = next;
  }
  return "";
}

function stripProjectPrefix(raw, prevProj = "") {
  const clean = raw.replace(/^\[\[[^\]\r\n]+\]\]\s*->\s*/, "");
  if (clean !== raw) return clean;
  return prevProj && raw.startsWith(`${prevProj} -> `) ? raw.slice(prevProj.length + 4) : raw;
}

function projectTitle(raw, project, target, wikiLink = true) {
  const title = stripProjectPrefix(raw);
  if (!project) return title;
  if (!wikiLink || /[[\]|#^\r\n]/.test(project)) return `${project} -> ${title}`;
  const link = target && !/[[\]|#^\r\n]/.test(target) && target !== project ? `${target}|${project}` : project;
  return `[[${link}]] -> ${title}`;
}

function detailLine(indent, row, meta) {
  const state = meta?.executionState === "running" ? meta?.state : (meta?.executionState || meta?.state);
  const active = state === "run" && Date.now() - meta.lastAt < 5 * 60_000;
  const status = state === "done" ? t("已完成") : state === "error" ? t("出错") : active ? t("进行中") : "";
  const spans = J.formatClockSegs(row.segs || [], { max: 4 }).text;
  const tokens = (row.out || 0) + (row.fresh || 0);
  const label = [status, spans, tokens && `${fmtTok(tokens)} tok`].filter(Boolean).join(" · ");
  const marker = `<!-- ad-child-detail:${row.sid} -->`;
  if (!label) return "";
  return `${indent}- ⏱ ${label} ${marker}`;
}

function reconcileAutoTitleLine(lines, row, m, rec, projectFor, forceWikiLink) {
  if (!rec?.created || rec.skip) return null;
  const at = J.uniqueTaskLine(lines, rec.blockId);
  const parsed = J.kwLine(lines[at] || "");
  if (!parsed || J.workKey(parsed.body) !== rec.key) return null;
  if (rec.label && J.workKey(rec.label) !== rec.key) return null;
  const { name, target, wikiLink } = projectFor(row);
  const task = J.splitTask(lines[at]);
  if (!task?.auto || (!name && (forceWikiLink || !rec.projectAssigned))) return null;
  const bold = task.title.startsWith("**") && task.title.endsWith("**");
  const body = stripProjectPrefix(bold ? task.title.slice(2, -2) : task.title, rec.proj);
  const title = projectTitle(body, name, target, forceWikiLink || wikiLink);
  const next = bold ? J.boldAutoTitle(title) : title;
  if (next === task.title) return null;
  const start = lines[at].lastIndexOf(task.title, lines[at].lastIndexOf("^" + rec.blockId) - 1);
  if (start < 0) return null;
  lines[at] = lines[at].slice(0, start) + next + lines[at].slice(start + task.title.length);
  return { rec, label: J.kwLine(lines[at]).body, project: name, assigned: Boolean(m.assignedProject) };
}

function foldChildExecutionGroups(lines, groups, { meta, state, projectFor, anchorOf, moved }) {
  for (const [parent, items] of groups) {
    if (anchorOf(parent) < 0) continue;
    const marker = `<!-- ad-child-group:${J.shortSessionId(parent)} -->`;
    const additions = [];
    for (const row of items) {
      const comment = `${CHILD_MARK}${row.sid} -->`;
      const present = lines.findIndex((line) => line.includes(comment));
      if (present >= 0) {
        const end = J.subtreeLastLine(lines, present);
        const detailMarker = `<!-- ad-child-detail:${row.sid} -->`;
        const previous = lines.findIndex((line, index) => index > present && index <= end && line.endsWith(detailMarker));
        const detail = detailLine(J.childIndent(lines, present), row, meta.get(row.sid));
        if (detail && previous >= 0) lines[previous] = detail;
        else if (detail) lines.splice(end + 1, 0, detail);
        continue;
      }
      const rec = state[row.sid];
      const at = J.uniqueTaskLine(lines, rec?.blockId);
      const parsed = J.kwLine(lines[at] || "");
      const indent = "\t\t";
      const { name, target } = projectFor(row);
      const agent = row.agent || meta.get(row.sid)?.agent;
      const link = `${indent}\t- [${AGENTS[agent]?.name || agent}](${J.deckSessionUrl(agent, row.sid)})`;
      if (at >= 0) {
        if (!rec.created || !parsed || J.workKey(parsed.body) !== rec.key || J.width(lines[at]) !== 0) continue;
        const end = J.subtreeLastLine(lines, at);
        const block = lines.splice(at, end - at + 1);
        const title = parsed.body.replace(/^🤖\s+/, "").replace(/^\*\*([\s\S]+)\*\*$/, "$1");
        additions.push(`${indent}- ${projectTitle(title, name, target)} ${comment} ^${rec.blockId}`);
        if (!block.some((line) => J.parseLink(line)?.sid === row.sid)) additions.push(link);
        moved.push({ rec, parent });
        additions.push(...block.slice(1).map((line) => line.trim() ? indent + line : line));
      } else {
        const title = J.summarizeAutoTitle(row.title || row.text || t("子代理"), 44);
        additions.push(`${indent}- ${projectTitle(title, name, target)} ${comment}`, link);
      }
      const detail = detailLine(indent + "\t", row, meta.get(row.sid));
      if (detail) additions.push(detail);
    }
    if (!additions.length) continue;
    const anchor = anchorOf(parent);
    const outerIndent = /^\s*/.exec(lines[anchor])[0];
    let group = lines.findIndex((line, i) => i > anchor && i <= J.subtreeLastLine(lines, anchor) && line.endsWith(marker));
    if (group < 0) {
      group = J.subtreeLastLine(lines, anchor) + 1;
      lines.splice(group, 0, `${outerIndent}\t- ${t("子代理")} ${marker}`);
    }
    lines.splice(J.subtreeLastLine(lines, group) + 1, 0, ...additions.map((line) => line.trim() ? outerIndent + line : line));
    const count = lines.slice(group + 1, J.subtreeLastLine(lines, group) + 1).filter(isChildRecordLine).length;
    lines[group] = `${outerIndent}\t- ${t("子代理")} · ${count} ${marker}`;
  }
}

export function reconcileChildExecutions(text, { rows, meta, state, projectFor, foldChildren = true }) {
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const lines = text.split(/\r?\n/);
  const groups = new Map(), renamed = [], moved = [];
  const anchorOf = (sid) => {
    const block = state[sid]?.blockId;
    const at = J.uniqueTaskLine(lines, block);
    if (at >= 0) return at;
    const mark = `<!-- ad-cont:${J.shortSessionId(sid)}:`;
    return lines.findIndex((line) => line.startsWith("- ") && line.includes(mark));
  };
  for (const row of rows) {
    const m = meta.get(row.sid);
    const nest = getAgentCapability(m?.agent).nestChildExecutions;
    const rec = state[row.sid];
    if (!m || m.remoteHost || (!nest && !m.assignedProject && !rec?.projectAssigned)) continue;
    const parent = foldChildren && nest && rootSession(meta, row.sid);
    if (parent) {
      if (!groups.has(parent)) groups.set(parent, []);
      groups.get(parent).push(row);
    } else {
      const update = reconcileAutoTitleLine(lines, row, m, rec, projectFor, nest);
      if (update) renamed.push(update);
    }
  }
  if (foldChildren && groups.size) {
    foldChildExecutionGroups(lines, groups, { meta, state, projectFor, anchorOf, moved });
  }
  return { text: lines.join(eol), renamed, moved };
}
