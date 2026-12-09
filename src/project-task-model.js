// Read-only task projection across project notes and journals; Markdown remains the source of truth.

import { LIST_RE, width, frontmatterEnd, ignoredMarkdownLines, extractWikilinkRefs, parseMirrorRef } from "./outline.js";
import { kwLine, parseLink, RECORD_LINE_RE } from "./journal-core.js";
import { blockIdOf, stripBlockId, stripInlineTitleMarkup } from "./journal-text.js";
import { cleanBoardCardTitle, classifyTaskStatusColumn } from "./fractal-board-model.js";

const unique = (items) => [...new Set(items.filter(Boolean))];
const recordBody = /^(?:💬|❓|✍️?|📋|⏱|🔗|(?:第\d+轮|Round\s+\d+)[：:]|💡\s*(?:旁问|Side Q)[：:])/u;
const identity = (sourcePath, blockId) => `${sourcePath}#${blockId}`;

function visibleLine(raw) {
  return raw.replace(/<!--[\s\S]*?(?:-->|$)|%%[\s\S]*?(?:%%|$)/g, "");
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

/** Parse task rows without assuming project names, note folders, or host-specific metadata. */
export function parseProjectTaskSource(text, {
  sourcePath = "", defaultProjects = [], resolveProject = () => [], resolveReference = () => "", taskStatuses,
} = {}) {
  const lines = String(text || "").split(/\r?\n/);
  const bodyStart = frontmatterEnd(lines);
  const ignored = ignoredMarkdownLines(lines, bodyStart);
  const defaults = unique(defaultProjects);
  const tasks = [], references = [], stack = [], headings = [];

  for (let line = bodyStart; line < lines.length; line += 1) {
    const raw = lines[line];
    if (ignored.has(line) || /^\s*>/.test(raw)) continue;
    const visible = visibleLine(raw);
    if (!visible.trim()) continue;
    const depth = width(visible);
    while (headings.length && headings.at(-1).indent > depth) headings.pop();
    const heading = /^ {0,3}(#{1,6})\s+(.+)$/.exec(visible);
    if (heading) {
      // Indented headings still belong to their list ancestor (including AI records).
      while (stack.length && stack.at(-1).indent >= depth) stack.pop();
      while (headings.length && headings.at(-1).indent === depth && headings.at(-1).level >= heading[1].length) headings.pop();
      const own = linkedProjects(heading[2], resolveProject);
      headings.push({ level: heading[1].length, indent: depth, projects: own.length ? own : (stack.at(-1)?.projects || headings.at(-1)?.projects || defaults) });
      continue;
    }

    while (stack.length && stack.at(-1).indent >= depth) stack.pop();
    const bullet = LIST_RE.exec(visible);
    const mirror = mirrorAt(visible);
    if (!bullet && !mirror) continue;
    const parent = [...stack].reverse().find((item) => item.task)?.task;
    const parsed = bullet ? kwLine(visible, taskStatuses) : null;
    const body = parsed?.body || bullet?.[2] || "";
    const isRecord = stack.some((item) => item.record) || RECORD_LINE_RE.test(visible)
      || recordBody.test(stripInlineTitleMarkup(body)) || (!parsed?.kw && /^🤖/u.test(body));
    // A mirror's target names its source, not the project that is displaying the mirror.
    const own = isRecord || mirror ? [] : linkedProjects(visible, resolveProject);
    const projects = own.length ? own : (stack.at(-1)?.projects || headings.at(-1)?.projects || defaults);

    // Session links describe their nearest task, rather than becoming tasks themselves.
    if (parent && !stack.some((item) => item.record)) {
      const link = parseLink(visible);
      if (link && !parent.sid) { parent.agent = link.agent || ""; parent.sid = link.sid || ""; }
    }

    if (mirror && !isRecord) {
      references.push({
        sourcePath, line, raw, targetPath: resolveReference(mirror.target) || "",
        blockId: mirror.blockId, ownBlockId: blockIdOf(visible), projects: [...projects],
      });
      stack.push({ indent: depth, projects, record: false });
      continue;
    }

    let task = null;
    if (parsed?.kw && !isRecord) {
      const blockId = parsed.blockId || "";
      task = {
        key: identity(sourcePath, blockId || `line:${line}`), sourcePath, line, raw, blockId,
        title: cleanBoardCardTitle(parsed.body) || parsed.body, kw: parsed.kw,
        column: classifyTaskStatusColumn(parsed.kw), projects: [...projects],
        parentTitle: parent?.title || "", agent: "", sid: "",
      };
      tasks.push(task);
    }
    stack.push({ indent: depth, projects, task, record: isRecord });
  }
  return { sourcePath, tasks, references };
}

/** Merge mirror ownership into original rows; block identities are scoped to their source note. */
export function collectProjectTasks(sources = []) {
  const tasks = sources.flatMap((source) => source.tasks || []).map((task) => ({ ...task, projects: [...task.projects] }));
  const references = sources.flatMap((source) => source.references || []);
  const blocks = new Map();
  const add = (key, entry) => {
    if (!blocks.has(key)) blocks.set(key, []);
    blocks.get(key).push(entry);
  };
  for (const task of tasks) if (task.blockId) add(identity(task.sourcePath, task.blockId), { task });
  for (const ref of references) if (ref.ownBlockId) add(identity(ref.sourcePath, ref.ownBlockId), { ref });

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
      current = next;
    }
  }
  return tasks;
}
