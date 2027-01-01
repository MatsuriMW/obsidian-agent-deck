// Agent Deck — 日记会话状态归档、跨日锚点与项目笔记镜像辅助层.
//
// 统一承载 AutoLog 与 JournalSync 共享的归档判定、镜像块 ID 保护集合，
// 以及跨天续聊锚点补齐、跨天引用同步、项目笔记镜像同步与历史未完任务归档收口。

import { serializeNote, updateNote } from "../notes/updates.js";
import { taskBindingMap } from "./ai-records.js";
import { getAgentCapability } from "../agent-registry.js";
import { AGENTS, journalPath, resolveRecordRules, startOfDay, unionSegs, isDelegatedSession } from "../constants.js";
import * as J from "./index.js";
import { CONT_REF_MARKER_RE } from "../core/outline.js";
import { projectNameForFolder, resolveRegisteredProjectNote, sessionProjectLabel } from "../projects/folders.js";
import { isPlaceholderClientTitle, resolveNativeClientTitle } from "../core/session-title-core.js";
import { isPrivateFrontmatter } from "../core/memory-query-core.js";
import { t } from "../i18n.js";
import { detectEol, normalizeEol } from "../infra/platform.js";

const agentName = (id) => AGENTS[id]?.short || id;

function parseDayUtc(day) {
  const m = /^(\d{4})(\D?)(\d{2})\2(\d{2})$/.exec(String(day || "").trim());
  if (!m) return null;
  return { utc: Date.UTC(Number(m[1]), Number(m[3]) - 1, Number(m[4])), sep: m[2] };
}

export function dayKeyDiff(fromDay, toDay) {
  if (!fromDay || !toDay || fromDay === toDay) return 0;
  const a = parseDayUtc(fromDay);
  const b = parseDayUtc(toDay);
  if (!a || !b) return 0;
  return Math.round((b.utc - a.utc) / 86400000);
}

export function shiftDayKey(day, deltaDays) {
  const parsed = parseDayUtc(day);
  if (!parsed) return "";
  const d = new Date(parsed.utc + deltaDays * 86400000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  return `${y}${parsed.sep}${m}${parsed.sep}${dd}`;
}

function isSplitDayEntry(autoLogState, day, sid) {
  const rec = autoLogState?.[day]?.[sid];
  return Boolean(rec && !rec.skip && !rec.gone && (rec.key || rec.blockId));
}

export function mergeOriginDaySession({
  sid,
  originDay,
  today,
  autoLogState,
  getDayList,
  getDayRow,
  maxSpanDays = 14,
} = {}) {
  if (!sid || !originDay || !today || originDay >= today) return null;
  const originList = getDayList(originDay);
  const originRow = getDayRow(originDay, sid);
  const totalDiff = Math.min(Math.max(0, dayKeyDiff(originDay, today)), maxSpanDays);
  const segs = [];
  let out = 0;
  let fresh = 0;
  let agent = "";
  const validSegs = (list) => (Array.isArray(list) ? list : [])
    .filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1]) && s[1] >= s[0]);

  if (originRow) {
    segs.push(...validSegs(originRow.segs));
    out += originRow.out || 0;
    fresh += originRow.fresh || 0;
    agent = originRow.agent || "";
  }
  for (let offset = 1; offset <= totalDiff; offset++) {
    const d = shiftDayKey(originDay, offset);
    if (!d || isSplitDayEntry(autoLogState, d, sid)) break;
    const dList = getDayList(d);
    if (dList === originList) continue;
    const row = getDayRow(d, sid);
    if (!row || row === originRow) continue;
    const shiftMin = offset * 1440;
    for (const [a, b] of validSegs(row.segs)) segs.push([a + shiftMin, b + shiftMin]);
    out += row.out || 0;
    fresh += row.fresh || 0;
    if (!agent && row.agent) agent = row.agent;
  }
  if (!originRow && !segs.length && !out && !fresh) return null;
  return { segs: unionSegs(segs), out, fresh, agent };
}

// Replay failures stay pending in AgentUsage. Historical usage remains readable.
export function canWriteSession(usage, sid) {
  return Boolean(sid && !usage?.pendingReplaySids?.has(sid));
}

function mergeContinuationMeta(root, members) {
  let latest = root;
  const seen = new Set(), rounds = [];
  for (const m of members) {
    if ((m.lastAt || 0) > (latest.lastAt || 0)) latest = m;
    for (const r of m.rounds || []) {
      // Forks can replay a prefix of the parent's transcript.
      const key = JSON.stringify([r.at, r.ask, r.said]);
      if (seen.has(key)) continue;
      seen.add(key);
      rounds.push({ ...r, sourceSid: m.sid, sourceRound: r });
    }
  }
  rounds.sort((a, b) => (a.at || 0) - (b.at || 0));
  rounds.forEach((r, i) => { r.n = i + 1; });
  return { ...root, rounds, turns: rounds.length, lastAt: latest.lastAt, lastText: latest.lastText, state: latest.state, todo: latest.todo };
}

// Keep journal identity separate from the real sessions used for resuming and accounting.
export function journalSessions({ usage, settings, jobs }) {
  const meta = usage?.meta;
  const roots = new Map(), groups = new Map();
  const background = new Set(Object.values(jobs || {}).filter(j => j?.destination === "background").map(j => j.sessionId));
  const excluded = m => !canWriteSession(usage, m.sid) || background.has(m.sid)
    || settings?.noteDispatchSessions?.[m.sid] || isDelegatedSession(usage, m.sid, m.agent);
  const hidden = m => m.isSubagent || m.isSideQuestion || usage.isSubagentSession?.(m.sid) || usage.isSideQuestionSession?.(m.sid);
  for (const [sid, m] of meta || []) {
    if (!m?.continuationOf || excluded(m) || hidden(m)) continue;
    const visited = new Set([sid]);
    let root = m;
    while (root.continuationOf) {
      const parent = meta.get(root.continuationOf);
      if (!parent || parent.agent !== m.agent || (parent.remoteHost || "") !== (m.remoteHost || "") || excluded(parent) || hidden(parent)) break;
      if (visited.has(parent.sid)) { root = m; break; }
      visited.add(parent.sid);
      root = parent;
      if (roots.has(parent.sid)) { root = meta.get(roots.get(parent.sid)); break; }
    }
    if (root === m) continue;
    roots.set(sid, root.sid);
    if (!groups.has(root.sid)) groups.set(root.sid, [root]);
    groups.get(root.sid).push(m);
  }
  const projected = groups.size ? new Map(meta) : meta;
  for (const [sid, members] of groups) projected.set(sid, mergeContinuationMeta(meta.get(sid), members));
  function list(day) {
    const rows = usage?.summary?.(day)?.list || [];
    if (!groups.size) return rows;
    const merged = new Map();
    for (const row of rows) {
      const sid = roots.get(row.sid) || row.sid;
      if (!groups.has(sid)) { merged.set(sid, row); continue; }
      const m = projected.get(sid);
      if (!merged.has(sid)) merged.set(sid, {
        ...row, sid, title: m.title, text: m.text, cwd: m.cwd, turns: m.turns, todo: m.todo,
        segs: [], out: 0, fresh: 0, cached: 0,
      });
      const x = merged.get(sid);
      x.segs.push(...(row.segs || []));
      for (const k of ["out", "fresh", "cached"]) x[k] += row[k] || 0;
    }
    for (const [sid, x] of merged) {
      if (!groups.has(sid)) continue;
      x.segs = unionSegs(x.segs);
      x.min = Math.round(x.segs.reduce((sum, [a, b]) => sum + b - a, 0));
    }
    return [...merged.values()];
  }
  function allArchived(sid, archived) {
    const members = groups.get(sid);
    return members ? members.every(m => archived(m.sid)) : archived(sid);
  }
  function archivedSids() {
    const raw = collectArchivedSids(usage, settings);
    if (!groups.size) return raw;
    const out = new Set(raw);
    for (const sid of groups.keys()) if (!allArchived(sid, id => raw.has(id))) out.delete(sid);
    return out;
  }
  const archived = sid => allArchived(sid, id => isSessionArchived(usage, settings, id));
  return { meta: projected, list, roots, archived, archivedSids };
}

export function taskRecordSids(bucket, sid, rec) {
  const ids = [sid];
  if (rec.blockId) {
    for (const [other, item] of Object.entries(bucket)) {
      if (other !== sid && item?.blockId === rec.blockId && !item.skip && !item.gone) ids.push(other);
    }
  }
  return ids;
}

export function linkedTaskSids(text, ownerLine) {
  if (ownerLine == null || !text.includes("🔗")) return [];
  const lines = text.split(/\r?\n/);
  const ids = [];
  const end = J.subtreeEnd(lines, ownerLine);
  const owners = J.ownersOf(lines, J.fencedLines(lines));
  for (let i = ownerLine + 1; i < end; i++) {
    const link = J.parseLink(lines[i]);
    if (link && owners[i] === ownerLine) ids.push(link.sid);
  }
  return ids;
}

export function canArchiveSessions(usage, sids, archived) {
  return sids.every(sid => canWriteSession(usage, sid) && archived(sid));
}

export function taskSegments(usage, sids, segmentsFor) {
  const unique = [...new Set((sids || []).filter(sid => canWriteSession(usage, sid)))];
  if (!unique.length) return null;
  const allSegs = [];
  const whos = [];
  let out = 0;
  let fresh = 0;
  for (const sid of unique) {
    const info = segmentsFor(sid);
    const metaAgent = usage?.meta?.get?.(sid)?.agent;
    const agentId = info?.agent || metaAgent || "";
    const short = agentName(agentId);
    if (short && !whos.includes(short)) whos.push(short);
    if (!info) continue;
    if (Array.isArray(info.segs)) allSegs.push(...info.segs);
    out += info.out || 0;
    fresh += info.fresh || 0;
  }
  return { segs: unionSegs(allSegs), who: whos.join(" / "), out, fresh };
}

export function isSessionArchived(usage, cfg, sid) {
  if (cfg?.autoLogArchiveDone === false || !canWriteSession(usage, sid)) return false;
  if (typeof usage?.isArchived === "function") return usage.isArchived(sid);
  return Boolean(usage?.archivedClaude?.has(sid) || usage?.archived?.has(sid) || usage?.meta?.get?.(sid)?.archived);
}

export function collectArchivedSids(usage, cfg) {
  if (cfg?.autoLogArchiveDone === false) return new Set();
  if (typeof usage?.archivedSids === "function") {
    const raw = usage.archivedSids();
    return usage.pendingReplaySids?.size ? new Set([...raw].filter(sid => canWriteSession(usage, sid))) : raw;
  }
  const out = new Set();
  for (const sid of usage?.archivedClaude || []) if (canWriteSession(usage, sid)) out.add(sid);
  for (const sid of usage?.archived || []) if (canWriteSession(usage, sid)) out.add(sid);
  for (const [sid, m] of usage?.meta || []) if (m?.archived && canWriteSession(usage, sid)) out.add(sid);
  if (typeof usage?.isArchived === "function" && out.size) {
    for (const sid of usage?.meta?.keys?.() || []) if (!out.has(sid) && canWriteSession(usage, sid) && usage.isArchived(sid)) out.add(sid);
    for (const sid of usage?.subagentSids || []) if (!out.has(sid) && canWriteSession(usage, sid) && usage.isArchived(sid)) out.add(sid);
  }
  return out;
}

export function collectMirroredKeepIds({ cfg, jobs, day = "", todayText = "" } = {}) {
  const ids = new Set();
  for (const job of Object.values(jobs || {})) {
    if (job?.mirrored && job.blockId) ids.add(job.blockId);
  }
  const buckets = day
    ? [cfg?.autoLogState?.[day] || {}]
    : Object.values(cfg?.autoLogState || {});
  for (const daySt of buckets) {
    for (const rec of Object.values(daySt || {})) {
      if ((rec?.crossDayLinked || rec?.projectMirrored) && rec.blockId) ids.add(rec.blockId);
    }
  }
  if (todayText) {
    const lines = normalizeEol(todayText).split("\n");
    const fenced = J.fencedLines(lines);
    for (let i = 0; i < lines.length; i++) {
      if (fenced.has(i)) continue;
      const ref = J.parseMirrorRef(lines[i]);
      if (ref?.blockId) ids.add(ref.blockId);
    }
  }
  return ids;
}

export async function syncProjectNoteMirrors(autoLog, day, journalFile, { filterProject = "" } = {}) {
  const { cfg, usage, p } = autoLog;
  if (!journalFile || (!filterProject && cfg.projectNoteAutoLink !== true) || cfg.journalAutoWrite === false) return 0;
  const st = cfg.autoLogState?.[day] || {};
  const jobBySid = new Map();
  for (const job of Object.values(p.jobs || {})) {
    if (job?.sessionId && !jobBySid.has(job.sessionId)) jobBySid.set(job.sessionId, job);
  }
  let added = 0;
  for (const [sid, rec] of Object.entries(st)) {
    const isJournalBound = Boolean(rec?.bound && !rec?.noteDispatch);
    if (!rec || (rec.skip && !isJournalBound) || rec.gone || !rec.blockId) continue;
    if (!canWriteSession(usage, sid)) continue;
    if (!filterProject && rec.projectMirrored) continue;
    if (autoLog.isSubagent(sid) || autoLog.isSideQuestion(sid)) continue;
    if (cfg.noteDispatchJournal !== true && cfg.noteDispatchSessions?.[sid]) continue;
    const meta = usage?.meta?.get?.(sid) || {};
    const job = jobBySid.get(sid);
    const cwd = meta.assignedProject?.root || meta.cwd || job?.cwd || "";
    const project = meta.assignedProject?.name || rec.proj || job?.project || "";
    const dest = resolveRegisteredProjectNote(p.app, cfg, {
      cwd,
      project,
      excludePath: journalFile.path,
    });
    if (!dest) continue;
    if (filterProject) {
      const regName = projectNameForFolder(cfg, cwd) || project || "";
      if (regName.toLowerCase() !== String(filterProject).trim().toLowerCase()) continue;
    }
    let blocked = false;
    let changed = false;
    await updateNote(p, dest.path, (text) => {
      if (isPrivateFrontmatter(text)) { blocked = true; return text; }
      const res = J.insertMirrorLine(text, { target: journalFile.path, blockId: rec.blockId, sectionHeading: "## AI 会话" });
      changed = res.changed;
      return res.text;
    });
    if (!blocked) {
      rec.projectMirrored = dest.path;
      if (changed) added++;
    }
  }
  return added;
}

export async function ensureOriginAnchor(autoLog, originFile, originRec, sid, originTextCache = null) {
  let originText = originTextCache?.get(originFile.path);
  if (originText == null) {
    originText = await autoLog.read(originFile);
    originTextCache?.set(originFile.path, originText);
  }
  const found = originRec
    ? J.findTask(originText, originRec.key, originRec.blockId || "", sid)
    : J.findSessionTask(originText, sid);
  if (!found) return null;
  let blockId = found.blockId || "";
  if (!blockId) {
    await serializeNote(autoLog.p, originFile.path, async () => {
      const curText = await autoLog.read(originFile);
      const curFound = originRec
        ? J.findTask(curText, originRec.key, originRec.blockId || "", sid)
        : J.findSessionTask(curText, sid);
      if (!curFound) return;
      if (curFound.blockId) { blockId = curFound.blockId; return; }
      const eol = detectEol(curText);
      const lines = normalizeEol(curText).split("\n");
      const perm = J.permanentBlockId(sid, curText);
      lines[curFound.line] = `${lines[curFound.line].trimEnd()} ^${perm}`;
      const nextOrigin = lines.join(eol);
      if (await autoLog.write(originFile, curText, nextOrigin, { cleanup: false })) {
        blockId = perm;
        originText = nextOrigin;
        originTextCache?.set(originFile.path, nextOrigin);
      }
    });
  }
  if (originRec && blockId) {
    originRec.blockId = blockId;
    originRec.crossDayLinked = true;
  }
  const originLines = normalizeEol(originText).split("\n");
  const originTitle = J.splitTask(originLines[found.line] || "")?.title || originRec?.label || "";
  const originBase = originFile.basename || originFile.path.replace(/\\/g, "/").replace(/\.md$/i, "").split("/").pop();
  return { blockId, title: originTitle, originBase };
}

export async function syncCrossDayRefs(autoLog, day, file, crossByOrigin, todaySummaryList = [], report = { changes: [] }) {
  if (!file) return;
  const { cfg, usage, p } = autoLog;
  const todayStart = startOfDay(Date.now(), cfg);
  const background = new Set(Object.values(p.jobs || {}).filter((job) => job.destination === "background").map((job) => job.sessionId));
  const refs = [];
  const originTextCache = new Map();
  const buildRounds = (sid) => {
    const meta = autoLog.sessions.meta.get(sid) || {};
    const rawRounds = Array.isArray(meta.rounds) ? meta.rounds : [];
    const nums = rawRounds
      .map((r, idx) => (r && ((r.at && r.at >= todayStart) || (r.doneAt && r.doneAt >= todayStart)) ? (Number(r.n) || idx + 1) : 0))
      .filter((n) => n > 0);
    return nums.length ? { from: Math.min(...nums), to: Math.max(...nums) } : null;
  };
  const seenShorts = new Set();
  for (const [originDay, crossList] of crossByOrigin || []) {
    const originFile = autoLog.journalFile(originDay);
    if (!originFile) continue;
    for (const xToday of crossList) {
      if (!xToday?.segs?.length || !canWriteSession(usage, xToday.sid)) continue;
      const allowNoteDispatchBg = cfg.noteDispatchJournal === true && Boolean(cfg.noteDispatchSessions?.[xToday.sid]);
      if (!autoLog.agentOn(xToday.agent) || (background.has(xToday.sid) && !allowNoteDispatchBg)) continue;
      if (isDelegatedSession(usage, xToday.sid, xToday.agent)) continue;
      if (cfg.noteDispatchJournal !== true && cfg.noteDispatchSessions?.[xToday.sid]) continue;
      if (autoLog.isSubagent(xToday.sid) || autoLog.isSideQuestion(xToday.sid)) continue;
      const originRec = cfg.autoLogState?.[originDay]?.[xToday.sid];
      if (originRec?.skip || originRec?.gone) continue;
      const ensured = await autoLog.ensureOriginAnchor(originFile, originRec, xToday.sid, originTextCache);
      if (!ensured) continue;
      const target = ensured.blockId ? `[[${ensured.originBase}#^${ensured.blockId}]]` : `[[${ensured.originBase}]]`;
      const line = J.crossDayRefLine({
        sid: xToday.sid,
        originBase: ensured.originBase,
        blockId: ensured.blockId,
        title: ensured.title || xToday.title || "",
        segs: xToday.segs,
        agent: agentName(xToday.agent),
        rounds: buildRounds(xToday.sid),
      });
      seenShorts.add(J.shortSessionId(xToday.sid));
      refs.push({ sid: xToday.sid, line, target, existingOnly: false });
    }
  }
  const curTodayText = await autoLog.read(file);
  if (curTodayText.includes("<!-- ad-cont:")) {
    const byShort = new Map();
    for (const d of Object.keys(cfg.autoLogState || {}).sort()) {
      if (d === day) continue;
      for (const [sid, rec] of Object.entries(cfg.autoLogState[d] || {})) {
        if (!rec || rec.skip || rec.gone || !canWriteSession(usage, sid)) continue;
        const sh = J.shortSessionId(sid);
        if (!seenShorts.has(sh)) byShort.set(sh, { originDay: d, sid, rec });
      }
    }
    const sumBySid = new Map((todaySummaryList || []).map((s) => [s.sid, s]));
    for (const m of curTodayText.matchAll(new RegExp(CONT_REF_MARKER_RE.source, "g"))) {
      const hit = byShort.get(m[1]);
      if (!hit || seenShorts.has(m[1])) continue;
      seenShorts.add(m[1]);
      const originFile = autoLog.journalFile(hit.originDay);
      if (!originFile) continue;
      const ensured = await autoLog.ensureOriginAnchor(originFile, hit.rec, hit.sid, originTextCache);
      if (!ensured) continue;
      const sumEntry = sumBySid.get(hit.sid);
      const meta = usage?.meta?.get?.(hit.sid) || {};
      const agentId = sumEntry?.agent || hit.rec.agent || meta.agent || "";
      const target = ensured.blockId ? `[[${ensured.originBase}#^${ensured.blockId}]]` : `[[${ensured.originBase}]]`;
      const line = J.crossDayRefLine({
        sid: hit.sid,
        originBase: ensured.originBase,
        blockId: ensured.blockId,
        title: ensured.title || sumEntry?.title || "",
        segs: sumEntry?.segs || [],
        agent: agentName(agentId),
        rounds: buildRounds(hit.sid),
      });
      refs.push({ sid: hit.sid, line, target, existingOnly: true });
    }
  }
  if (!refs.length) return;
  await serializeNote(p, file.path, async () => {
    const base = await autoLog.read(file);
    const linked = J.linkMap(base);
    let text = base;
    const insertedTargets = [];
    for (const ref of refs) {
      if (!canWriteSession(usage, ref.sid)) continue;
      if (!ref.existingOnly && (linked.has(ref.sid) || J.findSessionTask(text, ref.sid))) continue;
      const up = J.upsertCrossDayRef(text, ref.sid, ref.line, ref.existingOnly ? null : (tVal, blk) => autoLog.placeBlock(tVal, blk, file.path));
      if (up.changed) text = up.text;
      if (up.inserted) insertedTargets.push(ref.target);
    }
    const keepIds = autoLog.crossDayKeepIds(day);
    if (text !== base) text = autoLog.applyConfiguredOrdering(text, file.path, { keepIds, cursorText: base });
    if (text !== base && await autoLog.write(file, base, text, { keepIds })) {
      report.updated = true;
      for (const target of insertedTargets) report.changes.push(t("跨天续聊引用：{target}", { target }));
    }
  });
}

export async function archivePastDays(autoLog, arch, today) {
  const { cfg, usage } = autoLog;
  const grokDone = autoLog.grokDoneMinutes();
  if (!arch.size && !grokDone) return [];
  const listCache = new Map();
  const rowCache = new Map();
  const getDayList = (d) => {
    if (!listCache.has(d)) {
      const l = autoLog.sessions.list(d);
      listCache.set(d, l);
      rowCache.set(d, new Map(l.map((s) => [s.sid, s])));
    }
    return listCache.get(d);
  };
  const getDayRow = (d, sid) => {
    getDayList(d);
    return rowCache.get(d)?.get(sid) || null;
  };
  const out = [];
  for (const day of Object.keys(cfg.autoLogState || {})) {
    if (day === today) continue;
    const file = autoLog.journalFile(day);
    if (!file) continue;
    const st = cfg.autoLogState[day] || {};
    const resolvePastRow = (sid) => {
      const merged = mergeOriginDaySession({
        sid,
        originDay: day,
        today,
        autoLogState: cfg.autoLogState,
        getDayList,
        getDayRow,
      });
      return merged && merged.segs?.length ? { sid, ...merged } : null;
    };
    const grokIdleDone = (sid, r) => {
      if (!getAgentCapability(r.agent).idleDoneTimeoutSetting || !grokDone) return false;
      const x = resolvePastRow(sid);
      const lastMin = x ? x.segs[x.segs.length - 1][1] : 0;
      const lastMs = startOfDay(new Date(String(day).replace(/^(\d{4})\D(\d{2})\D(\d{2})$/, "$1-$2-$3") + "T12:00:00").getTime(), cfg) + lastMin * 60000;
      return (Date.now() - lastMs) >= grokDone * 60000;
    };
    const hits = Object.entries(st).filter(([sid, r]) => r.key && !r.skip && !r.gone && r.status !== "done"
      && canWriteSession(usage, sid) && (arch.has(sid) || grokIdleDone(sid, r)));
    if (!hits.length) continue;
    const base = await autoLog.read(file);
    const keepIds = autoLog.crossDayKeepIds(day);
    let text = base;
    const before = new Map(hits.map(([sid, rec]) => [sid, { ...rec }]));
    const bindings = taskBindingMap(cfg, file.path);
    for (const [sid, rec] of hits) {
      const byArchive = arch.has(sid);
      if (!autoLog.allArchived(st, sid, rec, arch, !byArchive, bindings)) continue;
      const found = J.findTask(text, rec.key, rec.blockId || "", sid);
      if (!found) { rec.gone = true; continue; }
      if (J.isManualTaskState(cfg, text.split("\n")[found.line], rec.blockId)) continue;
      const linked = linkedTaskSids(text, found.line);
      if (!canArchiveSessions(usage, linked, id => arch.has(id))) continue;
      const meta = autoLog.sessions.meta.get(sid) || null;
      if (found.state === "done") {
        rec.status = found.state;
        delete rec.autoPaused;
        if (byArchive) {
          rec.archivedDone = true;
          if (rec.doneEndMs == null) rec.doneEndMs = meta?.lastAt || (meta?.rounds?.at(-1)?.doneAt || 0) || Date.now();
          if (rec.doneRounds == null) rec.doneRounds = Array.isArray(meta?.rounds) ? meta.rounds.length : 0;
        }
        continue;
      }
      const x = resolvePastRow(sid);
      const doneAt = Date.now();
      const lastMin = x ? x.segs[x.segs.length - 1][1] : undefined;
      J.markRecordDone(rec, { archived: byArchive, doneAtMin: lastMin, meta, now: doneAt });
      J.markDoneCleanupPending(cfg, [rec.blockId, sid], doneAt);
      const ids = [...taskRecordSids(st, sid, rec), ...linked];
      const info = taskSegments(usage, ids, id => id === sid ? x : resolvePastRow(id));
      text = autoLog.autoLine(text, rec, { sid, agent: rec.agent, segs: info.segs }, "done").text;
      if (info.segs.length) text = autoLog.autoClock(text, rec.key, info.segs, info.who, info.out + info.fresh, sid, rec.blockId || "", keepIds);
      out.push(rec.label);
    }
    if (text !== base) text = autoLog.applyConfiguredOrdering(text, file.path, { keepIds, cursorText: base });
    if (text !== base && !(await autoLog.write(file, base, text, { keepIds }))) {
      for (const [sid, rec] of hits) {
        const b = before.get(sid);
        if (!b) continue;
        for (const k of Object.keys(rec)) delete rec[k];
        Object.assign(rec, b);
      }
      continue;
    }
  }
  return out;
}

export function resolveJournalSyncTitle(usage, cfg, sid) {
  const cleanSid = String(sid || "").trim();
  if (!cleanSid) return { title: "", source: "", custom: false };
  const native = resolveNativeClientTitle(usage, cleanSid, null, null, { preferUsage: true });
  if (native.title) return { title: native.title, source: "client", custom: native.custom };
  const auto = String(cfg?.menuBarAutoTitles?.[cleanSid]?.title || "").replace(/\s+/g, " ").trim().slice(0, 120);
  if (auto && !isPlaceholderClientTitle(auto)) return { title: auto, source: "auto", custom: false };
  return { title: "", source: "", custom: false };
}

function countBlockSiblings(dayBucket, blockId, sid) {
  if (!dayBucket || !blockId) return 1;
  let count = 0;
  for (const [otherSid, otherRec] of Object.entries(dayBucket)) {
    if (!otherRec || otherRec.skip || otherRec.gone) continue;
    if (otherSid === sid || otherRec.blockId === blockId) count++;
  }
  return count;
}

export function syncAutoTaskTitleLine(line, rec, sid, { usage, cfg, dayBucket = null, day = "" } = {}) {
  if (!rec || rec.skip || rec.gone || rec.created === false || !rec.label) return null;
  if (countBlockSiblings(dayBucket, rec.blockId, sid) > 1) return null;
  const task = J.splitTask(line);
  if (!task || !task.auto || task.cb || task.rawCustomCheckboxLine) return null;
  if (J.isManualTask(cfg, line) || J.DONE_KWS.includes(task.kw || "")) return null;
  const parsed = J.kwLine(line);
  if (!parsed || J.workKey(parsed.body) !== J.workKey(rec.label)) return null;
  const { title: resolvedTitle, source } = resolveJournalSyncTitle(usage, cfg, sid);
  if (!resolvedTitle) return null;
  if (source === "client" && rec.clientTitle === resolvedTitle) return null;
  if (source === "auto" && (rec.clientTitle || rec.autoTitle === resolvedTitle)) return null;

  const markSynced = () => {
    if (source === "client") {
      rec.clientTitle = resolvedTitle;
      delete rec.autoTitle;
    } else {
      rec.autoTitle = resolvedTitle;
    }
  };

  const rules = resolveRecordRules(cfg);
  const rawExisting = task.title;
  const wasBold = /^\*\*[\s\S]+\*\*$/.test(rawExisting) && !rawExisting.slice(2, -2).includes("**");
  const unboldExisting = wasBold ? rawExisting.slice(2, -2) : rawExisting;
  const wikiPrefixMatch = /^(\[\[[^\]\r\n]+\]\])\s*->\s*/.exec(unboldExisting);
  const meta = usage?.meta?.get?.(sid) || null;
  const proj = rules.projectPrefix
    ? (rec.proj || sessionProjectLabel(cfg, {
      assignedProject: meta?.assignedProject,
      cwd: meta?.cwd,
      remoteHost: meta?.remoteHost,
      agent: rec.agent || meta?.agent,
      title: resolvedTitle,
    }, usage?.clientProjectFolders?.()))
    : "";

  let strippedTitle = resolvedTitle;
  if (proj) {
    const esc = proj.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    strippedTitle = strippedTitle.replace(new RegExp(`^(?:\\[\\[)?${esc}(?:\\]\\])?\\s*->\\s*`), "").trim();
  }
  if (wikiPrefixMatch) {
    const wikiLabel = wikiPrefixMatch[1].slice(2, -2).split("|").pop()?.trim() || "";
    if (wikiLabel) {
      const escWiki = wikiLabel.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      strippedTitle = strippedTitle.replace(new RegExp(`^(?:\\[\\[)?${escWiki}(?:\\]\\])?\\s*->\\s*`), "").trim();
    }
  }
  const summaryBody = J.summarizeAutoTitle(strippedTitle, rules.titleMax);
  if (!summaryBody || (summaryBody === "整理会话" && strippedTitle !== "整理会话")) return null;

  const nextBody = wikiPrefixMatch
    ? `${wikiPrefixMatch[1]} -> ${summaryBody}`
    : J.formatProjectAutoTitle(resolvedTitle, proj, rules.titleMax, { wikiLink: rules.projectWikiLink });
  const formattedTitle = wasBold ? J.boldAutoTitle(nextBody) : nextBody;
  if (formattedTitle === rawExisting) {
    markSynced();
    return { changed: false, stateDirty: true, line };
  }

  const endBound = task.blockId ? line.lastIndexOf("^" + task.blockId) : line.length;
  const start = line.lastIndexOf(rawExisting, endBound - 1);
  if (start < 0) return null;
  const nextLine = line.slice(0, start) + formattedTitle + line.slice(start + rawExisting.length);

  const oldKey = rec.key;
  const nextLabel = J.kwLine(nextLine)?.body || rec.label;
  const nextKey = J.workKey(nextLabel);
  rec.label = nextLabel;
  rec.key = nextKey;
  markSynced();
  if (proj && !rec.proj) rec.proj = proj;
  if (day && oldKey && nextKey && oldKey !== nextKey) {
    const workDay = cfg?.workLog?.[day];
    if (workDay && Object.hasOwn(workDay, oldKey)) {
      if (!Object.hasOwn(workDay, nextKey)) workDay[nextKey] = workDay[oldKey];
      delete workDay[oldKey];
    }
  }
  return { changed: true, stateDirty: true, line: nextLine, title: formattedTitle };
}

function retitleCrossDayRef(text, sid, newTitle) {
  const alias = J.formatCrossDayAlias(newTitle);
  if (!alias) return { text, changed: false };
  const eol = detectEol(text);
  const lines = normalizeEol(text).split("\n");
  const fenced = J.fencedLines(lines);
  const short = J.shortSessionId(sid);
  const re = new RegExp(`^(.*?) <!-- ad-cont:${short}:([a-f0-9]+) -->\\s*$`);
  for (let i = 0; i < lines.length; i++) {
    if (fenced.has(i)) continue;
    const m = re.exec(lines[i]);
    if (!m) continue;
    if (J.clockHash(m[1]) !== m[2] || J.blockIdOf(lines[i]) || J.hasDescendants(lines, i)) {
      return { text, changed: false };
    }
    const nextBody = m[1].replace(/\[\[([^|\]]+)(?:\|[^\]]*)?\]\]/, (_, target) => `[[${target}|${alias}]]`);
    const nextLine = `${nextBody} <!-- ad-cont:${short}:${J.clockHash(nextBody)} -->`;
    if (nextLine === lines[i]) return { text, changed: false };
    lines[i] = nextLine;
    return { text: lines.join(eol), changed: true };
  }
  return { text, changed: false };
}

export async function syncCrossDayClientTitles(plugin, { todayDay, todayFile, todayText, onRetitleToday = null } = {}) {
  if (!todayFile || !todayText || !CONT_REF_MARKER_RE.test(todayText)) {
    return { updated: false, stateDirty: false };
  }
  const cfg = plugin?.settings;
  const usage = plugin?.usage;
  if (!cfg || !usage) return { updated: false, stateDirty: false };
  const todayLines = normalizeEol(todayText).split("\n");
  const fenced = J.fencedLines(todayLines);
  const neededShorts = new Set();
  const untouchedAliases = new Map();
  for (let i = 0; i < todayLines.length; i++) {
    if (fenced.has(i)) continue;
    const m = /^(.*?) <!-- ad-cont:([A-Za-z0-9_-]+):([a-f0-9]+) -->\s*$/.exec(todayLines[i]);
    if (!m) continue;
    neededShorts.add(m[2]);
    if (J.clockHash(m[1]) !== m[3] || J.blockIdOf(todayLines[i]) || J.hasDescendants(todayLines, i)) continue;
    const aliasMatch = /\[\[[^|\]]+(?:\|([^\]]*))?\]\]/.exec(m[1]);
    untouchedAliases.set(m[2], String(aliasMatch?.[1] || "").trim());
  }
  if (!neededShorts.size) return { updated: false, stateDirty: false };

  const candidates = [];
  const repairCandidates = [];
  const updatedOrigins = new Map();
  const seenShorts = new Set();
  for (const originDay of Object.keys(cfg.autoLogState || {}).sort()) {
    if (originDay === todayDay) continue;
    const dayBucket = cfg.autoLogState[originDay] || {};
    for (const [sid, rec] of Object.entries(dayBucket)) {
      if (!rec || rec.skip || rec.gone || rec.created === false || !rec.label || !canWriteSession(usage, sid)) continue;
      const sh = J.shortSessionId(sid);
      if (!neededShorts.has(sh) || seenShorts.has(sh)) continue;
      seenShorts.add(sh);
      const { title, source } = resolveJournalSyncTitle(usage, cfg, sid);
      const needsOriginSync = Boolean(
        title && ((source === "client" && title !== rec.clientTitle) || (source === "auto" && !rec.clientTitle && title !== rec.autoTitle)),
      );
      if (needsOriginSync) {
        candidates.push({ originDay, sid, rec, dayBucket });
      } else if (untouchedAliases.has(sh)) {
        const curAlias = untouchedAliases.get(sh);
        const expectedAlias = J.formatCrossDayAlias(rec.label);
        if (J.formatCrossDayAlias(curAlias) !== curAlias || (expectedAlias && curAlias !== expectedAlias)) {
          repairCandidates.push({ originDay, sid, rec, curAlias });
        }
      }
    }
  }
  if (!candidates.length && !repairCandidates.length && !updatedOrigins.size) return { updated: false, stateDirty: false };

  let updated = false;
  let stateDirty = false;
  for (const { originDay, sid, rec, dayBucket } of candidates) {
    const originPath = journalPath(plugin.app, cfg, originDay);
    const originFile = plugin.app?.vault?.getAbstractFileByPath?.(originPath);
    if (!originFile || originFile.extension !== "md") continue;
    await updateNote(plugin, originFile.path, (originRaw) => {
      const found = J.findTask(originRaw, rec.key, rec.blockId || "", sid);
      if (!found) return originRaw;
      const eol = detectEol(originRaw);
      const lines = normalizeEol(originRaw).split("\n");
      const res = syncAutoTaskTitleLine(lines[found.line], rec, sid, { usage, cfg, dayBucket, day: originDay });
      if (!res) return originRaw;
      if (res.stateDirty) stateDirty = true;
      if (!res.changed) return originRaw;
      lines[found.line] = res.line;
      updated = true;
      updatedOrigins.set(sid, res.title);
      return lines.join(eol);
    });
  }
  if (repairCandidates.length) {
    const originRawCache = new Map();
    for (const { originDay, sid, rec, curAlias } of repairCandidates) {
      let originTitle = "";
      const originPath = journalPath(plugin.app, cfg, originDay);
      const originFile = plugin.app?.vault?.getAbstractFileByPath?.(originPath);
      if (originFile && originFile.extension === "md") {
        let originRaw = originRawCache.get(originFile.path);
        if (originRaw === undefined) {
          try {
            originRaw = typeof plugin.app.vault.read === "function" ? await plugin.app.vault.read(originFile) : null;
          } catch {
            originRaw = null;
          }
          originRawCache.set(originFile.path, originRaw);
        }
        if (typeof originRaw === "string") {
          const found = J.findTask(originRaw, rec.key, rec.blockId || "", sid);
          if (found) {
            const originLines = normalizeEol(originRaw).split("\n");
            originTitle = J.splitTask(originLines[found.line] || "")?.title || "";
          }
        }
      }
      // Preserve today's continuation alias when it already matches a manually edited origin task.
      if (originTitle && J.formatCrossDayAlias(originTitle) === curAlias) continue;
      const targetTitle = originTitle || rec.label;
      const targetAlias = J.formatCrossDayAlias(targetTitle);
      if (targetAlias && targetAlias !== curAlias) {
        updatedOrigins.set(sid, targetTitle);
      }
    }
  }
  if (updatedOrigins.size > 0) {
    const applyTodayRetitle = (curToday) => {
      let nextToday = curToday;
      for (const [sid, newTitle] of updatedOrigins) {
        const res = retitleCrossDayRef(nextToday, sid, newTitle);
        if (res.changed) nextToday = res.text;
      }
      if (nextToday !== curToday) updated = true;
      return nextToday;
    };
    if (typeof onRetitleToday === "function") {
      onRetitleToday(applyTodayRetitle);
    } else {
      await updateNote(plugin, todayFile.path, applyTodayRetitle);
    }
  }
  return { updated, stateDirty };
}
