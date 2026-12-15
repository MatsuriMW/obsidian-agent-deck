// Agent Deck — 日记会话状态归档、跨日锚点与项目笔记镜像辅助层.
//
// 统一承载 AutoLog 与 JournalSync 共享的归档判定、镜像块 ID 保护集合，
// 以及跨天续聊锚点补齐、跨天引用同步、项目笔记镜像同步与历史未完任务归档收口。

import { serializeNote, updateNote } from "./note-updates.js";
import { getAgentCapability } from "./agent-registry.js";
import { AGENTS, startOfDay, isDelegatedSession } from "./constants.js";
import * as J from "./journal.js";
import { CONT_REF_MARKER_RE } from "./outline.js";
import { projectNameForFolder, resolveRegisteredProjectNote } from "./project-folders.js";
import { isPrivateFrontmatter } from "./memory-query-core.js";
import { t } from "./i18n.js";
import { detectEol, normalizeEol } from "./platform.js";

const agentName = (id) => AGENTS[id]?.short || id;

export function isSessionArchived(usage, cfg, sid) {
  if (cfg?.autoLogArchiveDone === false || !sid) return false;
  if (typeof usage?.isArchived === "function") return usage.isArchived(sid);
  return Boolean(usage?.archivedClaude?.has(sid) || usage?.archived?.has(sid) || usage?.meta?.get?.(sid)?.archived);
}

export function collectArchivedSids(usage, cfg) {
  if (cfg?.autoLogArchiveDone === false) return new Set();
  if (typeof usage?.archivedSids === "function") return usage.archivedSids();
  const out = new Set();
  for (const sid of usage?.archivedClaude || []) out.add(sid);
  for (const sid of usage?.archived || []) out.add(sid);
  for (const [sid, m] of usage?.meta || []) if (m?.archived) out.add(sid);
  if (typeof usage?.isArchived === "function" && out.size) {
    for (const sid of usage?.meta?.keys?.() || []) if (!out.has(sid) && usage.isArchived(sid)) out.add(sid);
    for (const sid of usage?.subagentSids || []) if (!out.has(sid) && usage.isArchived(sid)) out.add(sid);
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
    const meta = usage?.meta?.get?.(sid) || {};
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
      if (!xToday?.segs?.length) continue;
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
        if (!rec || rec.skip || rec.gone) continue;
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
      if (!ref.existingOnly && (linked.has(ref.sid) || J.findSessionTask(text, ref.sid))) continue;
      const up = J.upsertCrossDayRef(text, ref.sid, ref.line, ref.existingOnly ? null : (tVal, blk) => autoLog.placeBlock(tVal, blk, file.path));
      if (up.changed) text = up.text;
      if (up.inserted) insertedTargets.push(ref.target);
    }
    const keepIds = autoLog.crossDayKeepIds(day);
    if (text !== base) text = autoLog.applyConfiguredOrdering(text, file.path, { keepIds });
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
  const out = [];
  for (const day of Object.keys(cfg.autoLogState || {})) {
    if (day === today) continue;
    const file = autoLog.journalFile(day);
    if (!file) continue;
    const st = cfg.autoLogState[day] || {};
    const list = (usage.summary(day) || {}).list || [];
    const grokIdleDone = (sid, r) => {
      if (!getAgentCapability(r.agent).idleDoneTimeoutSetting || !grokDone) return false;
      const x = list.find((s) => s.sid === sid && s.segs && s.segs.length);
      const lastMin = x ? x.segs[x.segs.length - 1][1] : 0;
      const lastMs = startOfDay(new Date(String(day).replace(/^(\d{4})\D(\d{2})\D(\d{2})$/, "$1-$2-$3") + "T12:00:00").getTime(), cfg) + lastMin * 60000;
      return (Date.now() - lastMs) >= grokDone * 60000;
    };
    const hits = Object.entries(st).filter(([sid, r]) => r.key && !r.skip && !r.gone && r.status !== "done" && ((arch.has(sid) && autoLog.allArchived(st, sid, r, arch)) || grokIdleDone(sid, r)));
    if (!hits.length) continue;
    const base = await autoLog.read(file);
    const keepIds = autoLog.crossDayKeepIds(day);
    let text = base;
    const before = new Map(hits.map(([sid, rec]) => [sid, { ...rec }]));
    for (const [sid, rec] of hits) {
      const found = J.findTask(text, rec.key, rec.blockId || "", sid);
      if (!found) { rec.gone = true; continue; }
      if (J.isManualTaskState(cfg, text.split("\n")[found.line], rec.blockId)) continue;
      if (!autoLog.linkedSessionsArchived(text, found.line, arch)) continue;
      const byArchive = arch.has(sid) && autoLog.allArchived(st, sid, rec, arch);
      const meta = usage.meta.get(sid) || null;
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
      const x = list.find((s) => s.sid === sid && s.segs && s.segs.length) || null;
      const doneAt = Date.now();
      const lastMin = x ? x.segs[x.segs.length - 1][1] : undefined;
      J.markRecordDone(rec, { archived: byArchive, doneAtMin: lastMin, meta, now: doneAt });
      J.markDoneCleanupPending(cfg, [rec.blockId, sid], doneAt);
      text = autoLog.autoLine(text, rec, x || { sid, agent: rec.agent }, "done").text;
      if (x) text = autoLog.autoClock(text, rec.key, x.segs, agentName(x.agent), (x.out || 0) + (x.fresh || 0), x.sid, rec.blockId || "", keepIds);
      out.push(rec.label);
    }
    if (text !== base) text = autoLog.applyConfiguredOrdering(text, file.path, { keepIds });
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
