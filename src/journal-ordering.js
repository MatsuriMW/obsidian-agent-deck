// Optional journal ordering: by latest activity time and/or grouped by project.
// planJournal / renderJournal stay in organize-journal.js; this module owns how
// an entry's time and project are derived and the project heading anchor, so the
// sidebar, the note controls and the organizer agree on one definition.
import * as J from "./journal.js";
import { dayKey, journalPath } from "./constants.js";
import { sessionProjectResolver } from "./project-folders.js";
import { disambiguateProjectLabels } from "./host/session-paths.js";
import { JOURNAL_PROJECT_HEADING_RE, JOURNAL_PROJECT_MARKER } from "./core/outline.js";

export const JOURNAL_ORDERS = ["status", "newest", "oldest"];
export const PROJECT_HEADING_RE = JOURNAL_PROJECT_HEADING_RE;
export const CONTINUATION_RE = /<!-- ad-cont:([a-z0-9]+):[a-f0-9]+ -->\s*$/;

export const isTimeOrdering = (ordering) => ordering?.order === "newest" || ordering?.order === "oldest";
/** Anything other than the built-in status order (which needs no extra data). */
export const isCustomOrdering = (ordering) => Boolean(ordering?.groupByProject || isTimeOrdering(ordering));

export function projectHeadingLine(project, fallback) {
  const label = String(project || fallback || "").replace(/[\r\n<>]/g, " ").trim();
  return `### ${label} ${JOURNAL_PROJECT_MARKER}`;
}

/** Time (minutes after the day cutoff) and project of one journal block. */
export function entryOrderData(block, sids, ordering, continuation = "") {
  if (!isCustomOrdering(ordering)) return {};
  const [header, ...children] = block.split("\n");
  const entries = [...sids].map((sid) => ordering.sessions?.get(sid));
  if (continuation) entries.push(ordering.sessions?.get(continuation));
  const parsed = J.splitTask(header);
  const stamp = J.clockSpanFromLines([header, ...children], 0)?.end || parsed?.until || parsed?.since;
  const continuationClock = continuation ? header.split(" · ").slice(1).join(" · ").match(/\b\d{1,2}:\d{2}\b/g)?.at(-1) : "";
  const stored = entries.map((entry) => entry?.minute).filter(Number.isFinite);
  const time = stamp || continuationClock;
  const [hours, minutes] = String(time || "").split(":").map(Number);
  const cutoff = Number(ordering.cutoffMin) || 0;
  const inline = time && Number.isFinite(hours + minutes) ? (hours * 60 + minutes - cutoff + 1440) % 1440 : null;
  const raw = (continuation ? header.slice(header.indexOf("[[")) : String(parsed?.title || ""))
    .replace(/^\*\*|\*\*$/g, "").trim();
  const link = /^\[\[([^|\]]+)(?:\|([^\]]+))?\]\]/.exec(raw);
  const contAlias = String(link?.[2] || "").replace(/^🤖\s*/u, "").trim();
  const prefix = continuation ? /^(.*?)\s+->\s+/.exec(contAlias)?.[1]
    : /^(.*?)\s+->\s+/.exec(raw)?.[1];
  const prefixed = prefix ? (link && !continuation ? link[2] || link[1].split("/").at(-1) : prefix.trim()) : "";
  const project = ordering.projectFromLink?.(link?.[1]) || entries.find((entry) => entry?.project)?.project || prefixed || "";
  return { minute: stored.length ? Math.max(...stored) : inline, project };
}

/**
 * Ordering options for one journal file. Session time and project come from
 * tracked metadata only when a custom order is on, so the default organize pass
 * does not walk every tracked session.
 */
export function buildJournalOrdering({ app, settings: cfg, meta, clientProjects, filePath, ungroupedLabel = "" }) {
  const order = JOURNAL_ORDERS.includes(cfg.journalTaskOrder) ? cfg.journalTaskOrder : "status";
  const groupByProject = cfg.journalGroupByProject === true;
  const cutoffMin = Math.round((Number(cfg.dayCutoff) || 0) * 60);
  const sessions = new Map();
  const resolve = groupByProject ? sessionProjectResolver(cfg, clientProjects) : null;
  const projects = new Map();
  let labels;
  const ordering = {
    order, groupByProject, cutoffMin, sessions, ungroupedLabel,
    projectFromLink: (target) => {
      const cwd = resolve && target && cfg.projectFolders?.[target.split("#")[0].split("/").at(-1).replace(/\.md$/i, "")];
      if (typeof cwd !== "string") return "";
      const result = resolve({ cwd });
      return labels?.get(result.projectId) || result.projectName;
    },
  };
  if (!isCustomOrdering(ordering)) return ordering;
  const paths = new Map();
  for (const [sid, m] of meta || []) {
    const result = resolve?.(m);
    const project = result?.projectName || "";
    if (project) projects.set(result.projectId, {
      key: result.projectId, root: result.dispatchRoot, baseName: m.remoteHost ? `${m.remoteHost}:${project}` : project,
    });
    const lastDay = m.lastAt && dayKey(m.lastAt, cfg);
    if (lastDay && !paths.has(lastDay)) paths.set(lastDay, journalPath(app, cfg, lastDay));
    const stamp = paths.get(lastDay) === filePath ? new Date(m.lastAt) : null;
    const minute = stamp ? (stamp.getHours() * 60 + stamp.getMinutes() - cutoffMin + 1440) % 1440 : null;
    const entry = { projectId: result?.projectId, project, minute };
    sessions.set(sid, entry);
    sessions.set(J.shortSessionId(sid), entry);
  }
  if (projects.size) {
    labels = disambiguateProjectLabels([...projects.values()]);
    for (const entry of sessions.values()) entry.project = labels.get(entry.projectId) || entry.project;
  }
  return ordering;
}
