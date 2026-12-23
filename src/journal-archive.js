import * as J from './journal.js';
import { ignoredMarkdownLines } from "./core/outline.js";
import { t } from "./i18n.js";
import { renderJournal, roundsIn } from "./organize-journal.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

const ARCHIVE_TITLE = '# 已完成的 AI 任务';

export function archivePath(value) {
  const path = String(value || '').trim().replace(/\\/g, '/');
  if (!path || path.startsWith('/') || /^[a-z]:/i.test(path) || path.split('/').some(x => !x || x === '.' || x === '..') || !/\.md$/i.test(path)) throw new Error(t('归档位置必须是库内的 .md 文件路径'));
  return path;
}

// The archive groups by the source journal's date, taken from its file name.
export function archiveDate(file) {
  const name = String(file?.basename || file?.path || '');
  const m = /^(\d{4})[-_](\d{2})[-_](\d{2})/.exec(name);
  return m ? m.slice(1).join('-') : name;
}

const DATE_HEAD_RE = /^##\s+\d{4}-\d{2}-\d{2}\s*$/;
const H2_RE = /^#{1,2}\s/;

// The session link survives cleanup. Old blocks without links fall back to
// their readable heading so a retry still detects changed archive content.
function archiveIdentity(text) {
  const lines = text.split(/\r?\n/);
  const ignored = ignoredMarkdownLines(lines);
  const sessions = lines.filter((_, i) => !ignored.has(i)).map(J.parseLink).filter(Boolean).map(link => `${link.agent}:${link.sid}`).sort();
  return sessions.length ? sessions.join(',') : J.stripBlockId(lines[0]);
}

// Insert into the target date only. Existing text (including code and blank
// lines) is never passed through identifier cleanup or re-rendered.
export function mergeArchive(text, { date, blocks = [], turns = new Map(), prepend = true, taskStatuses } = {}) {
  const src = String(text || '') || ARCHIVE_TITLE;
  const eol = src.includes('\r\n') ? '\r\n' : '\n';
  const lines = src.split(/\r?\n/);
  const ignored = ignoredMarkdownLines(lines);
  const header = `## ${date}`;
  let head = lines.findIndex((line, i) => !ignored.has(i) && line.replace(/^##\s+/, "## ").trimEnd() === header);
  const fresh = head < 0;
  if (fresh) {
    const first = prepend ? lines.findIndex((line, i) => !ignored.has(i) && DATE_HEAD_RE.test(line)) : -1;
    head = first < 0 ? lines.length : first;
    if (head && lines[head - 1].trim()) { lines.splice(head, 0, ''); head++; }
    lines.splice(head, 0, header, '', '');
  }

  const existing = [];
  let end = head + (fresh ? 2 : 1);
  while (!fresh && end < lines.length && (ignored.has(end) || !H2_RE.test(lines[end]))) {
    const start = end++;
    if (ignored.has(start) || J.width(lines[start]) || !J.LIST_RE.test(lines[start]) || !J.kwLine(lines[start], taskStatuses)) continue;
    while (end < lines.length && (!lines[end].trim() || J.width(lines[end]) > 0)) end++;
    const body = lines.slice(start, end).join('\n').trimEnd();
    existing.push({ start, text: body, key: archiveIdentity(body), blockId: J.blockIdOf(lines[start]) });
  }
  while (end > head + 2 && !lines[end - 1].trim()) end--;
  const incoming = [];
  for (const raw of blocks) {
    const body = String(raw).replace(/\r\n/g, '\n').trimEnd();
    const blockId = J.blockIdOf(body.split('\n')[0]);
    const key = archiveIdentity(body);
    turns.set(key, Math.max(turns.get(key) || 0, turns.get(blockId) || 0, roundsIn(body)));
    const clean = J.cleanCompletedIdentifiers(body, undefined, null, taskStatuses);
    const same = [...existing, ...incoming].find(b => (blockId && b.blockId === blockId) || b.key === key);
    if (!same) incoming.push({ text: clean, key, blockId });
    else if ((blockId && same.blockId && blockId !== same.blockId) || same.text.trim() !== clean.trim()) throw new Error(t('归档中已有同编号但内容不同的任务，已保留原日记，请先核对'));
  }
  if (!incoming.length) return src;
  const turnOf = b => Math.max(turns.get(b.key) || 0, turns.get(b.blockId) || 0, roundsIn(b.text));
  const inserts = new Map();
  for (const entry of incoming.sort((a, b) => turnOf(b) - turnOf(a))) {
    const at = existing.find(b => turnOf(b) < turnOf(entry))?.start ?? end;
    if (!inserts.has(at)) inserts.set(at, []);
    inserts.get(at).push(entry.text);
  }
  for (const [at, group] of [...inserts].reverse()) lines.splice(at, 0, ...group);
  if (lines.at(-1) !== '') lines.push('');
  return lines.join('\n').replace(/\n/g, eol);
}

async function ensureFolders(vault, path) {
  const parts = path.split('/');
  parts.pop();
  let folder = '';
  for (const part of parts) {
    folder = folder ? `${folder}/${part}` : part;
    if (!vault.getAbstractFileByPath(folder)) await vault.createFolder(folder);
  }
}

// Move the finished AI blocks out of the journal into an archive note.
// The archive is written first: if anything else changed in between, the
// journal keeps its content instead of losing context.
export async function archiveCompletedTo(plugin, file, base, plan, { path, order = 'prepend' } = {}) {
  const targetPath = archivePath(path);
  if (targetPath === file.path) throw new Error(t('归档文件不能与当前日记相同'));
  const blocks = (plan.done || []).filter((entry) => entry.ai);
  if (!blocks.length) throw new Error(t('没有可归档的 AI 任务'));

  const date = archiveDate(file);
  const turns = new Map(Object.entries(resolveKernelContext(plugin).host.settings.archiveTaskTurns || {}));
  for (const entry of blocks) if (entry.blockId) turns.set(entry.blockId, entry.turns);

  const existing = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(targetPath);
  const before = existing ? await resolveKernelContext(plugin).host.readNote(targetPath) : '';
  const after = mergeArchive(before, { date, blocks: blocks.map((b) => b.text), turns, prepend: order !== 'append', taskStatuses: plan.taskStatuses });

  let target = existing;
  if (target) {
    if (after !== before && !await resolveKernelContext(plugin).journal.autoLog.write(target, before, after, { cleanup: false })) throw new Error(t('归档文件刚有变化，请重试；原日记保留'));
  } else {
    await ensureFolders(resolveKernelContext(plugin).host.app.vault, targetPath);
    target = await resolveKernelContext(plugin).host.app.vault.create(targetPath, after);
  }

  // By block id when there is one: two blocks can read the same.
  const skip = new Set(blocks.map((b) => b.blockId || b.text));
  const next = renderJournal(plan, { skip });
  if (next !== base && !await resolveKernelContext(plugin).journal.autoLog.write(file, base, next, { cleanup: false })) throw new Error(t('日记刚有变化，归档副本已保存，原日记保留；重试不会重复归档'));

  resolveKernelContext(plugin).host.settings.archiveTaskTurns = Object.fromEntries(turns);
  resolveKernelContext(plugin).host.settings.doneArchivePath = targetPath;
  const archivedBlockIds = new Set(blocks.map((b) => b.blockId).filter(Boolean));
  const archivedSids = new Set(blocks.flatMap((b) => Array.isArray(b.sid) ? b.sid : []));
  const { host, journal } = resolveKernelContext(plugin);
  for (const [day, daySt] of Object.entries(host.settings.autoLogState || {})) {
    const source = journal.autoLog.journalPath?.(day);
    if (source ? source !== file.path : day.replace(/_/g, '-') !== date) continue;
    for (const [sid, rec] of Object.entries(daySt || {})) {
      if (!rec || !(rec.blockId ? archivedBlockIds.has(rec.blockId) : archivedSids.has(sid))) continue;
      const meta = resolveKernelContext(plugin).tracking.usage?.meta?.get?.(sid);
      rec.status = "done";
      rec.archivedOut = true;
      rec.gone = true;
      if (rec.doneEndMs == null) rec.doneEndMs = meta?.lastAt || Date.now();
      if (rec.doneRounds == null) rec.doneRounds = Array.isArray(meta?.rounds) ? meta.rounds.length : 0;
    }
  }
  await resolveKernelContext(plugin).host.saveSettings?.();
  return { target, moved: blocks.length };
}
