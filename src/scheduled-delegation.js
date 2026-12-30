import { AGENTS, dayKey, journalPath } from "./constants.js";
import { blockAt, hasLink } from "./delegation-payload.js";
import { isVaultFile } from "./host/host-bridge.js";
import { LIST_RE, blockIdOf, ensureBlockId, kwLine, makeBlockId, stripBlockId, uniqueTaskLine } from "./journal/index.js";
import { isPathExcluded, isPrivateFrontmatter } from "./core/memory-query-core.js";
import { commitNoteIfUnchanged, serializeNote, updateNote } from "./notes/updates.js";
import { frontmatterEnd, ignoredMarkdownLines } from "./core/outline.js";
import { compactStringDigest } from "./infra/platform.js";
import { activeJob, destinations } from "./workflow.js";
import { t } from "./i18n.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

const MINUTE = 60_000;
const checks = new WeakMap();
const TASK_RE = /^(todo|TODO|QUEUED)[ \t]+(?:(?:[ABC]|\[#[ABC]\])[ \t]+)?([01]\d|2[0-3]):([0-5]\d)[ \t]+@([a-z0-9_-]+)(?=$|[ \t]|\p{Script=Han})(.*)$/u;

export function parseScheduledTask(line) {
  const item = LIST_RE.exec(line);
  const match = item && TASK_RE.exec(stripBlockId(item[2]));
  if (!match || !Object.hasOwn(AGENTS, match[4])) return null;
  const [, status, hour, minute, agent, description] = match;
  return { status: status.toUpperCase(), hour: Number(hour), minute: Number(minute), agent, body: description.trim() };
}

function dateStart(time) {
  const date = new Date(time);
  date.setHours(0, 0, 0, 0);
  return date;
}

function withStatus(line, status) {
  const body = LIST_RE.exec(line)[2];
  return line.slice(0, line.length - body.length) + body.replace(/^\S+/, status);
}

function addScheduleRecord(lines, at, message) {
  const indent = /^[ \t]*/.exec(lines[at])[0];
  lines.splice(at + 1, 0, indent + "\t- ⏰ " + message);
}

function canSchedule(ctx, agent) {
  return ctx.tracking.agentEnabled(agent) && destinations(agent).some((option) => option.id === "background");
}

async function claimAppointments(plugin, file, day, now, enabledAt, fileCache = null) {
  const ctx = resolveKernelContext(plugin);
  if (isPathExcluded(file.path, ctx.host.settings.delegate?.excludedDirs)) return [];
  const openView = ctx.host.sourceViewForPath?.(file.path);
  const editorVal = openView?.editor?.getValue?.();
  const editorDigest = typeof editorVal === "string" ? compactStringDigest(editorVal) : "";
  const stamp = file.stat ? `${file.stat.mtime}:${file.stat.size}` : "";
  if (fileCache && stamp) {
    const cached = fileCache.get(file.path);
    if (cached && cached.stamp === stamp && cached.editorDigest === editorDigest && (!cached.hasTodo || now < cached.nextDueAt)) {
      return [];
    }
  }
  return serializeNote(plugin, file.path, async () => {
    const before = await ctx.host.readNote(file.path);
    if (!before || isPrivateFrontmatter(before) || ctx.host.settings.scheduleEnabledAt !== enabledAt) return [];
    const eol = before.includes("\r\n") ? "\r\n" : "\n";
    const lines = before.split(/\r?\n/);
    const bodyStart = frontmatterEnd(lines, { requireClosed: true, requireKey: true });
    const ignored = ignoredMarkdownLines(lines, bodyStart);
    const claimed = [];
    let changed = false;
    let hasTodo = false;
    let hasBlockedDue = false;
    let nextDueAt = Infinity;
    for (let at = lines.length - 1; at >= bodyStart; at--) {
      if (ignored.has(at)) continue;
      const task = parseScheduledTask(lines[at]);
      if (task?.status !== "TODO") continue;
      const due = new Date(day);
      const dueAt = due.setHours(task.hour, task.minute, 0, 0);
      if (now < dueAt) {
        hasTodo = true;
        if (dueAt < nextDueAt) nextDueAt = dueAt;
        continue;
      }
      if (dueAt < Math.floor(enabledAt / MINUTE) * MINUTE) continue;
      const blockId = blockIdOf(lines[at]);
      const block = blockAt(lines, at);
      if (hasLink(lines, block) >= 0) continue;
      if (Object.values(ctx.delegation.jobs || {}).some(job =>
        activeJob(job) && job.path === file.path && (blockId ? job.blockId === blockId : job.lineText === lines[at]))) {
        hasBlockedDue = true;
        continue;
      }
      changed = true;
      if (now >= dueAt + MINUTE || due.getHours() !== task.hour || due.getMinutes() !== task.minute) {
        lines[at] = withStatus(lines[at], "PAUSED");
        addScheduleRecord(lines, at, t("已错过预约时间，可手动派发"));
      } else if (!task.body && !lines.slice(at + 1, block.end + 1).some(line => line.trim())) {
        lines[at] = withStatus(lines[at], "ERRORED");
        addScheduleRecord(lines, at, t("预约任务缺少正文，请补上任务内容后手动派发"));
      } else if (!canSchedule(ctx, task.agent) || (blockId && uniqueTaskLine(lines, blockId) !== at)) {
        lines[at] = withStatus(lines[at], "ERRORED");
        addScheduleRecord(lines, at, t("预约派发失败，请检查 Agent 后台执行能力或任务块号"));
      } else {
        const claim = ensureBlockId(withStatus(lines[at], "QUEUED"), blockId || makeBlockId("", task.agent));
        lines[at] = claim.line;
        claimed.push({ blockId: claim.blockId, line: claim.line, dueAt, enabledAt });
      }
    }
    if (!changed) {
      if (fileCache && stamp && !hasBlockedDue) {
        fileCache.set(file.path, { stamp, editorDigest, hasTodo, nextDueAt });
      } else {
        fileCache?.delete(file.path);
      }
      return [];
    }
    fileCache?.delete(file.path);
    const view = ctx.host.sourceViewForPath?.(file.path);
    if (!await commitNoteIfUnchanged(plugin, file, before, lines.join(eol), { view })) return null;
    if (view && claimed.length) {
      await view.save?.();
      const persisted = (await ctx.host.app.vault.read(file)).split(/\r?\n/);
      return claimed.filter((entry) => persisted.includes(entry.line)).reverse();
    }
    return claimed.reverse();
  });
}

export async function markScheduledDispatchFailed(plugin, path, blockId) {
  await updateNote(plugin, path, (text) => {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = text.split(/\r?\n/);
    const at = uniqueTaskLine(lines, blockId);
    if (at < 0 || !["QUEUED", "DELEGATED"].includes(kwLine(lines[at])?.kw)) return text;
    lines[at] = withStatus(lines[at], "ERRORED");
    addScheduleRecord(lines, at, t("预约派发失败，请检查会话状态后手动派发"));
    return lines.join(eol);
  });
}

// A claim belongs to one enable period. Recheck after async preparation as well as at pickup.
export async function readScheduledClaim(plugin, file, claim) {
  const ctx = resolveKernelContext(plugin);
  if (ctx.host._unloaded) return;
  const text = await ctx.host.readNote(file.path);
  const inScope = note => !ctx.host._unloaded && !isPrivateFrontmatter(note)
    && !isPathExcluded(file.path, ctx.host.settings.delegate?.excludedDirs);
  if (!inScope(text)) return;
  const lines = text.split(/\r?\n/);
  const at = uniqueTaskLine(lines, claim.blockId);
  if (lines[at] !== claim.line) return;
  const block = blockAt(lines, at);
  if (hasLink(lines, block) >= 0) return;
  if (ctx.host.settings.scheduleEnabledAt !== claim.enabledAt) {
    await updateNote(plugin, file.path, current => {
      if (!inScope(current)) return current;
      const rows = current.split(/\r?\n/);
      const index = uniqueTaskLine(rows, claim.blockId);
      if (rows[index] !== claim.line || hasLink(rows, blockAt(rows, index)) >= 0) return current;
      rows[index] = withStatus(rows[index], "PAUSED");
      addScheduleRecord(rows, index, t("预约已关闭，本次未启动，可手动派发"));
      return rows.join(current.includes("\r\n") ? "\r\n" : "\n");
    });
    return;
  }
  const task = parseScheduledTask(lines[at]);
  if (!canSchedule(ctx, task.agent)) throw new Error(task.agent);
  return { task, lines, block };
}

async function dispatchClaim(plugin, file, claim) {
  const ctx = resolveKernelContext(plugin);
  try {
    const current = await readScheduledClaim(plugin, file, claim);
    if (!current) return;
    const { task, lines, block } = current;
    const at = block.start;
    const children = lines.slice(at + 1, block.end + 1);
    if (task.body) children.unshift("- " + task.body);
    block.text = children.join("\n").trimEnd();
    await ctx.delegation.delegator.delegate({
      agent: task.agent, destination: "background", file, lines, block,
      mentionResolved: true, scheduledAt: claim.dueAt, scheduledClaim: claim,
    });
  } catch (error) {
    await markScheduledDispatchFailed(plugin, file.path, claim.blockId);
    ctx.host.notice(t("预约派发失败：{error}", { error: error.message }), 8000);
  }
}

export async function tickScheduledDelegation(plugin, now = Date.now()) {
  const ctx = resolveKernelContext(plugin);
  const enabledAt = ctx.host.settings.scheduleEnabledAt;
  if (!Number.isFinite(enabledAt) || enabledAt <= 0 || enabledAt > now || ctx.host._unloaded) return;
  let state = checks.get(plugin);
  if (state?.running) return;
  if (state?.enabledAt !== enabledAt) {
    state = { enabledAt, from: dateStart(enabledAt).getTime(), running: false, fileCache: new Map() };
    checks.set(plugin, state);
  }
  const today = dateStart(now).getTime();
  const dispatches = [];
  state.running = true;
  try {
    let retryFrom = null;
    for (let day = new Date(Math.min(state.from, today)); day.getTime() <= today; day.setDate(day.getDate() + 1)) {
      const path = journalPath(ctx.host.app, ctx.host.settings, dayKey(day.getTime()));
      const file = ctx.host.app.vault.getAbstractFileByPath(path);
      const claimed = isVaultFile(file) ? await claimAppointments(plugin, file, day, now, enabledAt, state.fileCache) : [];
      if (claimed === null) { retryFrom ??= day.getTime(); continue; }
      for (const claim of claimed) dispatches.push(dispatchClaim(plugin, file, claim));
    }
    state.from = retryFrom ?? today;
  } finally {
    state.running = false;
  }
  await Promise.all(dispatches);
}
