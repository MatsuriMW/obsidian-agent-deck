import { updateNote } from "../notes/updates.js";
// Agent Deck — 会话回写日记.
//
// 日记里用 🔗 绑着的会话，这一块负责把会话的变化写回任务行：
//   · 答完一轮 / 归档了 → 任务下面一行 💬（会话最后说的话）
//   · 还在跑 → DOING；停下来等你 → TOREVIEW；等你允许 → NEEDOK；出错 → ERRORED；限额 → HITLIMIT
//   · 桌面版里归档 → DONE + ⏱（和自动记日记同一套写法，收掉 🔗 行）
//   · 桌面版派生子会话、子代理与 side chat 子块同步委托至 sync-children.js
//
// 只动开着的笔记；今天的日记没开着的话直接改文件。改动按行做，
// 不进撤销记录；正在用输入法打字的那一下不写，等下一轮。

import { isMarkdownView } from "../host/host-bridge.js";
import { taskBindingMap } from "./ai-records.js";
import { hasAgentCapability } from "../agent-registry.js";
import { dayKey, dayKeyToday, dayMinute, journalPath, resolveRecordRules, trackedRounds, seenSessions, startOfDay, unionSegs, isDelegatedSession } from "../constants.js";
import * as J from "./index.js";
import { summarizeTurn, summarizeMerge } from "./conclusion.js";
import { buildSessionBtwList } from "../notes/recent-questions.js";
import { ensureTopRule } from "./organize.js";
import { detectEol, normalizeEol, restoreEol } from "../infra/platform.js";
import { journalSessions, canWriteSession, canArchiveSessions, taskRecordSids, taskSegments, isSessionArchived, collectMirroredKeepIds, mergeOriginDaySession, resolveJournalSyncTitle, syncAutoTaskTitleLine, syncCrossDayClientTitles } from "./session-state.js";
import {
  formatFinishedKidLines,
  resolveKidState,
  scanLinkOwnerKids,
  sumKidTokens,
  syncSideInto,
  syncSides,
  syncSpawnAll,
  syncSpawnInto,
  syncSubsInto,
  syncSubsIntoAll,
} from "./sync-children.js";
import { detailForRound } from "../core/log-detail.js";

// Non-journal notes have no layout markers; ensureTopRule is journal-specific
// and may throw on a broken layout. Never let that abort the live sync loop.
function safeTopRule(text) {
  try { return ensureTopRule(text); } catch { return text; }
}

const STATE_KW = J.STATE_KW;

function shouldWriteClock(kw, showTimeRange) {
  return !J.DONE_KWS.includes(kw) && (!showTimeRange || (kw !== "DOING" && kw !== "DELEGATED"));
}

export class JournalSync {
  constructor(plugin) {
    this.p = plugin;
    this._running = null;
    this._at = 0;
    this._refining = new Set();
    this._polishing = new WeakSet();
    this._merging = new Set();
    this._mergeAt = new Map();
    this._lastPolishErr = "";
    this._lastPolishErrAt = 0;
    this._closedNoteSig = new Map();
    this._pendingBgWrites = null;
  }

  get usage() { return this.p.usage; }
  get sessions() { return this._sessions || journalSessions(this.p); }
  get cfg() { return this.p.settings; }

  archived(sid) {
    return isSessionArchived(this.usage, this.cfg, sid);
  }

  archivedDoneRec(sid) {
    if (!sid) return null;
    for (const d of Object.keys(this.cfg.autoLogState || {}).sort().reverse()) {
      const rec = this.cfg.autoLogState[d]?.[sid];
      if (rec?.archivedDone) return rec;
    }
    return null;
  }

  dayKeyForNotePath(notePath = "") {
    const clean = String(notePath || "").replace(/\\/g, "/");
    if (!clean) return "";
    const today = dayKeyToday(this.cfg);
    if (clean === journalPath(this.p.app, this.cfg, today)) return today;
    const m = /(?:^|\/)(\d{4})\D?(\d{2})\D?(\d{2})\.md$/.exec(clean);
    if (!m) return "";
    const candidate = `${m[1]}_${m[2]}_${m[3]}`;
    return clean === journalPath(this.p.app, this.cfg, candidate) ? candidate : "";
  }

  dayListFor(day = dayKeyToday(this.cfg)) {
    if (this._inSyncPass && this._passDayLists?.has(day)) return this._passDayLists.get(day);
    const list = this.sessions.list(day);
    if (this._inSyncPass) {
      (this._passDayLists ||= new Map()).set(day, list);
      (this._passDayMaps ||= new Map()).set(day, new Map(list.map((s) => [s.sid, s])));
    }
    return list;
  }

  dayRowFor(day, sid) {
    if (!sid) return null;
    if (this._inSyncPass) {
      if (!this._passDayMaps?.has(day)) this.dayListFor(day);
      return this._passDayMaps?.get(day)?.get(sid) || null;
    }
    return this.dayListFor(day).find((s) => s.sid === sid) || null;
  }

  dayList() {
    return this.dayListFor(dayKeyToday(this.cfg));
  }

  daySegmentsForSession(sid, originDay = "") {
    if (!sid) return null;
    const today = dayKeyToday(this.cfg);
    if (originDay && originDay < today) {
      return mergeOriginDaySession({
        sid,
        originDay,
        today,
        autoLogState: this.cfg?.autoLogState,
        getDayList: (d) => this.dayListFor(d),
        getDayRow: (d, s) => this.dayRowFor(d, s),
      });
    }
    const x = this.dayRowFor(today, sid);
    return x ? { segs: unionSegs(x.segs || []), out: x.out || 0, fresh: x.fresh || 0, agent: x.agent } : null;
  }

  segmentsFor(sid) {
    return this.segmentsForSession(sid);
  }

  segmentsForSession(sid, originDay = "") {
    if (!sid) return null;
    const hit = this.daySegmentsForSession(sid, originDay);
    if (hit) return hit;
    const meta = this.usage?.meta?.get?.(sid);
    let latestDay = "";
    let latestRow = null;
    for (const fc of this.usage?.files?.values?.() || []) {
      if (fc?.sub) continue;
      if (originDay) {
        const exact = fc?.days?.get?.(originDay)?.sess?.get?.(sid);
        if (exact) {
          latestDay = originDay;
          latestRow = exact;
          break;
        }
      }
      for (const [dKey, day] of fc?.days || []) {
        const row = day?.sess?.get?.(sid);
        if (!row) continue;
        if (!latestDay || dKey >= latestDay) {
          latestDay = dKey;
          latestRow = row;
        }
      }
    }
    if (latestRow) {
      const segs = Array.isArray(latestRow.segs) && latestRow.segs.length
        ? unionSegs(latestRow.segs)
        : J.tsToActiveSegs(latestRow.ts || [], 5);
      if (segs.length) {
        return { segs, out: meta?.out || 0, fresh: meta?.fresh || 0, agent: latestRow.agent || meta?.agent || "" };
      }
    }
    const hasRounds = Array.isArray(meta?.rounds) && meta.rounds.length > 0;
    const roundMins = hasRounds
      ? [...meta.rounds.flatMap((r) => [r?.at, r?.doneAt]), meta?.lastAt]
        .filter((v) => typeof v === "number" && v > 0)
        .map((ms) => dayMinute(ms, this.cfg))
      : [];
    if (roundMins.length) {
      return { segs: J.tsToActiveSegs(roundMins, 5), out: meta?.out || 0, fresh: meta?.fresh || 0, agent: meta?.agent || "" };
    }
    return null;
  }

  segmentsForTask(sids = [], originDay = "") {
    return taskSegments(this.usage, sids, sid => this.segmentsForSession(sid, originDay));
  }

  finalizeTaskClock(lines, ownerLine) {
    if (!Array.isArray(lines) || ownerLine < 0 || ownerLine >= lines.length) return false;
    const base = J.width(lines[ownerLine]);
    const sids = new Set();
    for (let i = ownerLine + 1; i < lines.length; i++) {
      if (lines[i].trim() && J.width(lines[i]) <= base) break;
      const link = J.parseLink(lines[i]);
      if (link?.sid) sids.add(link.sid);
    }
    const bid = J.blockIdOf(lines[ownerLine]);
    if (bid) {
      for (const daySt of Object.values(this.cfg?.autoLogState || {})) {
        for (const [sid, rec] of Object.entries(daySt || {})) {
          if (rec?.blockId === bid && !rec.skip && !rec.gone) sids.add(sid);
        }
      }
    }
    return this.updateTaskClock(lines, ownerLine, [...sids]);
  }

  updateTaskClock(lines, ownerLine, sids, originDay) {
    const info = this.segmentsForTask(sids, originDay);
    if (!info?.segs?.length) return false;
    return J.upsertClockLine(lines, ownerLine, info.segs, info.who, (info.out || 0) + (info.fresh || 0));
  }

  sessionTimeSpan(sid, p, lines, ownerLine, kw, segs) {
    const meta = (sid && this.usage?.meta?.get(sid)) || {};
    return J.sessionRecordSpan({
      segs, meta, saved: p, clockSpan: J.clockSpanFromLines(lines, ownerLine),
      kw, idleMinutes: Math.max(5, this.cfg.autoLogIdle || 10),
    });
  }

  // 开着的笔记里所有带 🔗 或 ^ad- 块 ID 的编辑器
  openViews() {
    const out = [];
    this.p.app.workspace.iterateAllLeaves((leaf) => {
      const v = leaf.view;
      if (isMarkdownView(v) && v.file && v.editor && v.editor.cm) {
        try {
          const doc = v.editor.cm.state.doc.toString();
          if (doc.includes("🔗") || (doc.includes("^") && J.taskItems(doc).some(task => J.isDeckBlockId(task.blockId)))) out.push(v);
        } catch { /* closed */ }
      }
    });
    return out;
  }

  isOpen(file) { return this.openViews().some((v) => v.file.path === file.path); }

  todayJournal() {
    const f = this.p.app.vault.getAbstractFileByPath(journalPath(this.p.app, this.cfg));
    return f && f.extension === "md" ? f : null;
  }

  replace(view, before, after) {
    const change = J.diffLines(before, after);
    if (change) {
      try { view.editor.transaction({ changes: [change] }); return true; } catch { /* fall through */ }
    }
    return false;
  }

  mirroredBlockIds(todayText = "") {
    return collectMirroredKeepIds({ cfg: this.cfg, jobs: this.p?.jobs, todayText });
  }

  trackedClosedNoteEntries(visitedPaths = new Set()) {
    const byPath = new Map();
    const add = (notePath, sid) => {
      if (!notePath || !sid || visitedPaths.has(notePath)) return;
      let set = byPath.get(notePath);
      if (!set) byPath.set(notePath, set = new Set());
      set.add(sid);
    };
    for (const job of Object.values(this.p?.jobs || {})) {
      if (job?.path && job.sessionId && job.linkWritten !== false) add(job.path, job.sessionId);
    }
    for (const binding of Object.values(this.cfg?.taskBindings || {})) {
      if (binding?.path && binding.sid) add(binding.path, binding.sid);
    }
    return byPath;
  }

  deferredCleanupIds(now = Date.now()) {
    return J.collectDeferredCleanupIds({ cfg: this.cfg, now });
  }

  closedNoteSignature(sids, bgBySid, deferIds = null) {
    return [...sids].sort().map((sid) => {
      const m = this.usage?.meta?.get?.(sid);
      const bg = bgBySid.get(sid);
      if (!canWriteSession(this.usage, sid)) return `${sid}:pending`;
      if (!m && !bg) return "";
      const roundsLen = Array.isArray(m?.rounds) ? m.rounds.length : 0;
      const syncTitle = resolveJournalSyncTitle(this.usage, this.cfg, sid).title;
      return `${sid}:${m?.state || ""}:${roundsLen}:${m?.lastAt || 0}:${this.archived(sid) ? 1 : 0}:${bg?.state || ""}:${bg?.resultWritten ? 1 : 0}:${deferIds?.has(sid) ? 1 : 0}:${syncTitle}`;
    }).filter(Boolean).join("|");
  }

  async run({ force = false } = {}) {
    if (this._stopped) return;
    if (this._running) {
      if (!force) return;
      await this._running;
      return this.run({ force });
    }
    if (!force && Date.now() - this._at < 8000) return;
    this._at = Date.now();
    if (this.cfg.journalSync === false || this.cfg.journalAutoWrite === false) return;
    this._running = this.syncNotes({ force });
    try { return await this._running; }
    finally { this._running = null; }
  }

  transformNoteText(text, taskIds = new Map(), { isJournal = true, keepIds = null, now = Date.now(), noteDay = "", filePath = "" } = {}) {
    let next = text;
    this._reopenedInPass = false;
    this._stateDirtyInPass = false;
    if (this.cfg.resultBack !== false) next = this.results(next, taskIds, keepIds, { now });
    if (this.cfg.agentKw !== false) next = this.keywords(next, keepIds, { now, noteDay, filePath });
    const stateDirty = Boolean(this._reopenedInPass || this._stateDirtyInPass);
    if (this._reopenedInPass && this.cfg.resultBack !== false) next = this.results(next, taskIds, keepIds, { now });
    if (this.cfg.kidBlocks !== false) {
      next = this.spawnAll(next);
      next = this.subsIntoAll(next);
      next = this.sides(next);
    }
    next = J.clocksLast(next);   // ⏱ 永远排在 ❓ / 💬 之后
    next = J.cleanCompletedIdentifiers(next, new Set(), keepIds, undefined, { deferIds: this.deferredCleanupIds(now) });
    if (isJournal) next = safeTopRule(next);
    return { next, stateDirty };
  }

  async syncNotes({ force = false } = {}) {
    let updated = false;
    let stateDirty = false;
    this._inSyncPass = true;
    this._passDayLists = new Map();
    this._passDayMaps = new Map();
    try {
      this._sessions = journalSessions(this.p);
      const open = this.openViews();
      const todayFile = this.todayJournal();
      const todayPath = todayFile?.path || "";
      const openToday = todayPath ? open.find((v) => v.file.path === todayPath) : null;
      let todayText = openToday ? openToday.editor.cm.state.doc.toString() : "";
      if (!todayText && todayFile) {
        try {
          todayText = this.p.readNote
            ? await this.p.readNote(todayPath)
            : (await this.p.app?.vault?.read?.(todayFile)) || "";
        } catch { todayText = ""; }
      }
      const keepIds = this.mirroredBlockIds(todayText);
      const visited = new Set();

      for (const view of open) {
        const cm = view.editor.cm;
        if (!cm || !cm.dom.isConnected || cm.composing) continue;
        visited.add(view.file.path);
        const text = cm.state.doc.toString();
        const taskIds = this.cfg.resultBack !== false ? await this.prepareTaskIds(text) : new Map();
        if (this.cfg.journalAutoWrite === false || this._stopped) return;
        const res = this.transformNoteText(text, taskIds, { filePath: view.file.path, isJournal: view.file.path === todayPath, keepIds, noteDay: this.dayKeyForNotePath(view.file.path) });
        if (res.stateDirty) stateDirty = true;
        if (res.next !== text && this.replace(view, text, res.next)) updated = true;
      }
      if (todayFile && !visited.has(todayPath)) {
        visited.add(todayPath);
        const taskIds = this.p.taskBlockId && this.cfg.resultBack !== false
          ? await this.prepareTaskIds(todayText || (this.p.readNote ? await this.p.readNote(todayPath) : await this.p.app.vault.read(todayFile))) : new Map();
        await updateNote(this.p, todayPath, text => {
          if (this.cfg.journalAutoWrite === false || this._stopped) return text;
          const res = this.transformNoteText(text, taskIds, { filePath: todayPath, isJournal: true, keepIds, noteDay: dayKeyToday(this.cfg) });
          if (res.stateDirty) stateDirty = true;
          if (res.next !== text) updated = true;
          return res.next;
        });
      }
      const latestTodayText = openToday ? openToday.editor.cm.state.doc.toString() : todayText;
      if (todayFile && this.cfg.journalAutoWrite !== false && !this._stopped) {
        const crossRes = await syncCrossDayClientTitles(this.p, {
          todayDay: dayKeyToday(this.cfg),
          todayFile,
          todayText: latestTodayText,
          ...(openToday ? {
            onRetitleToday: (transform) => {
              const cur = openToday.editor.cm.state.doc.toString();
              const next = transform(cur);
              if (next !== cur && this.replace(openToday, cur, next)) updated = true;
            },
          } : {}),
        });
        if (crossRes.updated) updated = true;
        if (crossRes.stateDirty) stateDirty = true;
      }
      const bgBySid = new Map(Object.values(this.p.jobs || {}).filter((j) => j?.destination === "background" && j.sessionId).map((j) => [j.sessionId, j]));
      const deferIds = this.deferredCleanupIds();
      for (const [notePath, sids] of this.trackedClosedNoteEntries(visited)) {
        if (this.cfg.journalAutoWrite === false || this._stopped) break;
        const file = this.p.app.vault.getAbstractFileByPath(notePath);
        if (!file || file.extension !== "md") continue;
        const sig = this.closedNoteSignature(sids, bgBySid, deferIds);
        if (!sig) continue;
        if (!force && this._closedNoteSig.get(notePath) === sig) continue;
        const raw = await this.p.readNote(notePath);
        const taskIds = this.p.taskBlockId && this.cfg.resultBack !== false ? await this.prepareTaskIds(raw) : new Map();
        const pendingBg = [];
        this._pendingBgWrites = pendingBg;
        try {
          await updateNote(this.p, notePath, (text) => {
            if (this.cfg.journalAutoWrite === false || this._stopped) return text;
            const res = this.transformNoteText(text, taskIds, { filePath: notePath, isJournal: false, keepIds, noteDay: this.dayKeyForNotePath(notePath) });
            if (res.stateDirty) stateDirty = true;
            if (res.next !== text) updated = true;
            return res.next;
          });
          if (pendingBg.length) {
            const results = await Promise.allSettled(pendingBg);
            if (results.some((r) => r.status === "rejected")) {
              this._closedNoteSig.delete(notePath);
              continue;
            }
          }
          this._closedNoteSig.set(notePath, sig);
        } finally {
          this._pendingBgWrites = null;
        }
      }
      if (stateDirty) {
        if (typeof this.p.saveRuntimeState === "function") this.p.saveRuntimeState(["autoLogState", "workLog"])?.catch?.(() => {});
        else this.p.saveSettings?.().catch?.(() => {});
      }
    } catch (e) {
      console.error("[agent-deck] 会话回写日记失败", e);
      return { updated, error: String(e?.message || e) };
    } finally {
      this._inSyncPass = false;
      this._sessions = null;
      this._passDayLists = null;
      this._passDayMaps = null;
    }
    return { updated };
  }

  // 新轮次可先在后台润色后落笔；不回头替换已经保存的历史记录。
  queueRefineTurn(sid, roundObj, rawSaid) {
    if (this.cfg.roundPolish === false || detailForRound(this.cfg.autoLogDetail, this.cfg.autoLogDetailHistory, roundObj || {}) === "detailed") return;
    if (!roundObj || roundObj.summary || roundObj._asked || !rawSaid || rawSaid.length < 40) return;
    const key = `${sid}:${roundObj.n || 1}:${rawSaid.length}`;
    if (this._refining.has(key)) return;
    roundObj._asked = true;
    this._polishing.add(roundObj);
    this._refining.add(key);
    const mode = detailForRound(this.cfg.autoLogDetail, this.cfg.autoLogDetailHistory, roundObj) === "brief" ? "brief" : "standard";
    const ask = roundObj.ask || this.usage.meta.get(sid)?.title || "";
    summarizeTurn({ ask, reply: rawSaid, mode, cfg: this.cfg, automatic: true })
      .then((res) => {
        this._lastPolishErr = "";
        this._lastPolishErrAt = 0;
        if (res.kind) roundObj.kind = res.kind;
        if (mode === "brief" && res.task) roundObj.taskSummary = res.task;
        if (res.result) roundObj.summary = res.result;
      })
      .catch((e) => {
        this._lastPolishErr = String(e?.message || e || "").trim();
        this._lastPolishErrAt = Date.now();
        console.debug("[agent-deck] 轮次结论润色失败，回退本地规则：", this._lastPolishErr);
      })
      .finally(() => { this._polishing.delete(roundObj); this._refining.delete(key); this.run({ force: true }).catch(() => {}); });
  }

  async queueMerge(sid, rounds, day = dayKeyToday(this.cfg)) {
    if (!this.cfg.autoLogMerge || this.cfg.journalAutoWrite === false || this._stopped) return;
    const key = `${day}:${sid}`;
    if (this._merging.has(key) || Date.now() - (this._mergeAt.get(key) || 0) < 60000) return;
    const previous = this.cfg.autoLogSummaries?.[day]?.[sid];
    const pending = rounds.filter((r) => r.n > (previous?.through || 0) && (r.summary || r.said) && (!r.doneAt || dayKey(r.doneAt, this.cfg) === day));
    if (pending.length < Math.max(2, Number(this.cfg.autoLogMergeThreshold) || 10)) return;
    this._merging.add(key); this._mergeAt.set(key, Date.now());
    try {
      const { text } = await summarizeMerge({ previous: previous?.text || "", rounds: pending, cfg: this.cfg, automatic: true });
      if (!text || !this.cfg.autoLogMerge || this.cfg.journalAutoWrite === false || this._stopped) return;
      const through = Math.max(...pending.map((r) => r.n));
      const bucket = ((this.cfg.autoLogSummaries ||= {})[day] ||= {});
      if ((bucket[sid]?.through || 0) >= through) return;
      bucket[sid] = { through, text };
      if (typeof this.p.saveRuntimeState === "function") await this.p.saveRuntimeState(["autoLogSummaries"]);
      else await this.p.saveSettings();
      await this.run({ force: true });
    } catch (e) { console.debug("[agent-deck] 累积总结暂未生成，原记录保留：", e.message || e); }
    finally { this._merging.delete(key); }
  }

  // 答完一轮或者归档了：把每轮的一句话结论 💬、多轮追问 ❓ 以及 TaskCreate 步骤 📋 写回同一个 ^xxxxx 任务条目下
  async prepareTaskIds(text) {
    const ids = new Map();
    if (!this.p.taskBlockId) return ids;
    for (const raw of String(text || "").split(/\r?\n/)) {
      const link = J.parseLink(raw);
      if (!link || !canWriteSession(this.usage, link.sid) || ids.has(link.sid)) continue;
      const task = J.findTask(text, "", "", link.sid);
      if (!task || task.blockId || task.state === "done") continue;
      ids.set(link.sid, await this.p.taskBlockId(link.sid, link.agent, task.body.replace(/^🤖\s*/, "")));
    }
    return ids;
  }

  results(text, taskIds = new Map(), keepIds = null, { now = Date.now() } = {}) {
    const sessions = this.sessions;
    const targets = new Map(); // sid -> { blockId, key }
    for (const sid of J.linkMap(text).keys()) targets.set(sid, { blockId: "", key: "" });
    const daySt = (this.cfg.autoLogState && this.cfg.autoLogState[dayKeyToday(this.cfg)]) || {};
    for (const [sid, rec] of Object.entries(daySt)) {
      if (!rec || rec.skip || rec.gone || this.usage?.isSubagentSession?.(sid) || this.usage?.isSideQuestionSession?.(sid)) continue;
      if (sessions.roots.has(sid)) continue;
      const selfAgent = rec.agent || this.usage?.meta?.get?.(sid)?.agent || "";
      if (isDelegatedSession(this.usage, sid, selfAgent)) continue;
      if ((rec.blockId && text.includes(`^${rec.blockId}`)) || (rec.key && J.findTask(text, rec.key, rec.blockId, sid))) {
        if (!targets.has(sid)) targets.set(sid, { blockId: rec.blockId || "", key: rec.key || "" });
      }
    }
    const backgroundJobs = new Map(Object.values(this.p.jobs || {}).filter(job => job.destination === "background").map(job => [job.sessionId, job]));
    const seen = seenSessions(this.cfg);
    const todayStart = startOfDay(Date.now(), this.cfg);
    let out = text;
    for (const [sid, info] of targets) {
      const m = (info.blockId || info.key ? sessions.meta : this.usage.meta).get(sid);
      if (!m || !canWriteSession(this.usage, sid)) continue;
      const background = backgroundJobs.get(sid);
      if (background) {
        if (["starting", "running", "needs-approval"].includes(background.state)) continue;
        const rounds = m.rounds || [];
        const completed = ["wait", "quiet"].includes(m.state) || this.archived(sid) ? rounds : rounds.slice(0, -1);
        if (completed.length && this.p.delegator) {
          const pWrite = this.p.delegator.writeResult(background, { rounds: completed });
          if (this._pendingBgWrites) this._pendingBgWrites.push(pWrite);
          pWrite.catch(error => console.debug("[agent-deck] background result pending", error.message));
        }
        continue;
      }
      const waiting = m.state === "wait" || m.state === "quiet";
      const isDone = this.archived(sid);
      if (this.cfg.autoLogGranularity === "paused" && !isDone && daySt[sid]?.status !== "paused") continue;
      const allRounds = Array.isArray(m.rounds) ? m.rounds : [];
      const first = seen[sid] == null;
      const rounds = trackedRounds(allRounds, { first, since: todayStart, max: this.cfg.autoLogFirstRounds });
      const mainRounds = rounds.filter((r) => !r.isBtw);
      const sideBtw = buildSessionBtwList(this.p, sid, { settledOnly: true, sinceMs: first ? 0 : todayStart });
      if (first) seen[sid] = Date.now();
      if (allRounds.length && !mainRounds.length && !sideBtw.length) continue;
      const said = String(m.lastText || "").trim();
      const effectiveSaid = rounds.at(-1)?.isBtw ? (mainRounds.at(-1)?.said || "") : said;
      let summary = "";
      if (waiting || isDone) {
        if (mainRounds.length) {
          const lastRound = mainRounds[mainRounds.length - 1];
          if (lastRound && (lastRound.said || effectiveSaid)) {
            this.queueRefineTurn(lastRound.sourceSid || sid, lastRound.sourceRound || lastRound, lastRound.said || effectiveSaid);
            summary = lastRound.summary || J.oneSentenceConclusion(lastRound.said || effectiveSaid, this.cfg.resultMax || 90);
          }
        } else if (effectiveSaid) {
          summary = J.oneSentenceConclusion(effectiveSaid, this.cfg.resultMax || 90);
        }
      }
      const completed = ((waiting || isDone) ? mainRounds : mainRounds.slice(0, -1)).filter(r => !this._polishing.has(r.sourceRound || r));
      const last = mainRounds.at(-1);
      if (last && this._polishing.has(last.sourceRound || last)) summary = "";
      const taskTodo = hasAgentCapability(m.agent, "supportsTaskTodo") && (waiting || isDone) && completed.at(-1) === mainRounds.at(-1) ? (m.todo || null) : null;
      if (!summary && !taskTodo && !completed.length && !sideBtw.length) continue;
      this.queueMerge(sid, completed);
      const synced = J.syncSessionEntry(out, {
        granularity: this.cfg.autoLogGranularity,
        compact: this.cfg.autoLogSummaries?.[dayKeyToday(this.cfg)]?.[sid],
        detail: this.cfg.autoLogDetail,
        detailHistory: this.cfg.autoLogDetailHistory,
        sid, agent: m.agent,
        blockId: info.blockId || taskIds.get(sid) || (daySt[sid] && daySt[sid].blockId) || "",
        key: info.key || (daySt[sid] && daySt[sid].key) || "",
        said: summary,
        rounds: completed,
        sideBtw,
        taskTodo,
        codeMax: Number(this.cfg.conclusionMaxCode) || 90,
        qaMax: Number(this.cfg.conclusionMaxQA) || 200,
        ensureId: true,
        keepIds,
        deferIds: this.deferredCleanupIds(now),
      });
      out = synced.text;
      if (synced.blockId && daySt[sid]) daySt[sid].blockId = synced.blockId;
    }
    return out;
  }

  // 关键词跟着会话走：只在 DOING 和中间态之间切，你改成别的就不碰
  keywords(text, keepIds = null, { now = Date.now(), noteDay = "", filePath = "" } = {}) {
    const eol = detectEol(text);
    const norm = normalizeEol(text);
    let ls = norm.split("\n");
    const owner = J.ownersOf(ls, J.fencedLines(ls));
    const bindings = taskBindingMap(this.cfg, filePath);
    const activeJobStates = new Set(["starting", "running", "needs-approval", "bound"]);
    const jobBySid = new Map();
    for (const j of Object.values(this.p?.jobs || {})) {
      if (!j?.sessionId) continue;
      const prev = jobBySid.get(j.sessionId);
      const isAct = activeJobStates.has(j.state);
      const prevAct = prev ? activeJobStates.has(prev.state) : false;
      if (!prev || (isAct && !prevAct) || (isAct === prevAct && (j.startedAt || 0) > (prev.startedAt || 0))) {
        jobBySid.set(j.sessionId, j);
      }
    }
    const linksByOwner = new Map();
    for (let i = 0; i < ls.length; i++) {
      const link = J.parseLink(ls[i]);
      if (!link || owner[i] < 0) continue;
      const list = linksByOwner.get(owner[i]) || [];
      list.push({ line: i, sid: link.sid });
      linksByOwner.set(owner[i], list);
    }
    let autoByLine;
    const primaryLinkByOwner = new Map();
    // Pending sessions still veto archive, but cannot supply a status or time.
    for (const [ownerIdx, links] of linksByOwner.entries()) {
      const list = links.filter(e => canWriteSession(this.usage, e.sid));
      if (list.length <= 1) {
        if (list[0]) primaryLinkByOwner.set(ownerIdx, list[0].line);
        continue;
      }
      let best = list[0];
      let bestScore = [-1, -1];
      for (const entry of list) {
        const j = jobBySid.get(entry.sid);
        const m = this.usage.meta.get(entry.sid);
        const isArch = this.archived(entry.sid);
        const tier = j && activeJobStates.has(j.state)
          ? 3
          : (!isArch && m?.state === "run" ? 2 : (!isArch && m ? 1 : 0));
        const ts = Math.max(m?.lastAt || 0, j?.startedAt || 0);
        if (tier > bestScore[0] || (tier === bestScore[0] && ts > bestScore[1])) {
          best = entry;
          bestScore = [tier, ts];
        }
      }
      primaryLinkByOwner.set(ownerIdx, best.line);
    }
    const spanFor = (sid, p, lines, n, kw, entryDay = noteDay) => {
      const hit = this.daySegmentsForSession(sid, entryDay);
      return this.sessionTimeSpan(sid, p, lines, n, kw, hit?.segs);
    };
    const showTimeRange = resolveRecordRules(this.cfg).showTimeRange;
    for (let at = ls.length - 1; at >= 0; at--) {
      const k = J.parseLink(ls[at]);
      if (!k || !canWriteSession(this.usage, k.sid)) continue;
      const n = owner[at];
      if (n < 0 || primaryLinkByOwner.get(n) !== at) continue;
      const cur = J.kwLine(ls[n]);
      if (!cur || J.isManualTask(this.cfg, ls[n])) continue;
      if (this.archived(k.sid)) {
        if (J.DONE_KWS.includes(cur.kw)) continue;
        const sessions = [];
        let latestSid = k.sid, latestAt = at, bestTime = this.usage.meta.get(k.sid)?.lastAt || 0;
        for (let i = 0; i < ls.length; i++) {
          if (owner[i] !== n) continue;
          const link = J.parseLink(ls[i]);
          if (!link) continue;
          sessions.push(link.sid);
          const t = this.usage.meta.get(link.sid)?.lastAt || 0;
          if (t > bestTime) { bestTime = t; latestSid = link.sid; latestAt = i; }
        }
        autoByLine ||= this.autoEntriesByLine(norm, norm.split("\n"));
        const autoEntries = autoByLine.get(n) || [];
        if (canArchiveSessions(this.usage, sessions, sid => this.archived(sid)) && this.canArchiveAutoEntries(autoEntries, bindings.get(cur.blockId))) {
          ls = this.finish(ls.join("\n"), latestSid, latestAt, sessions, autoEntries, keepIds, { now, noteDay }).split("\n");
        } else if (shouldWriteClock(cur.kw, showTimeRange)) {
          const sids = [...sessions, ...autoEntries.map(e => e.sid)];
          if (sids.some(sid => !canWriteSession(this.usage, sid))) this.updateTaskClock(ls, n, sids, noteDay);
        }
        continue;
      }
      const archRec = cur.kw === "DONE" ? this.archivedDoneRec(k.sid) : null;
      const canReopen = Boolean(archRec && !(archRec.blockId && this.cfg.manualTaskStates?.[archRec.blockId]));
      if (!(cur.kw === "DOING" || cur.kw === "DELEGATED" || J.AGENT_KW_RE.test(cur.kw) || !cur.kw || canReopen)) continue;
      const m = this.usage.meta.get(k.sid);
      const want = canReopen
        ? (m ? (m.state === "run" ? "DOING" : (STATE_KW[m.state] || "PAUSED")) : "PAUSED")
        : (m ? (m.state === "run" ? (cur.kw === "DELEGATED" ? "DELEGATED" : "DOING") : STATE_KW[m.state]) : null);
      const p = J.splitTask(ls[n]);
      if (!p) continue;
      if (!want && !p.auto) continue;
      const kw = want || cur.kw || "DOING";
      const span = spanFor(k.sid, p, ls, n, kw);
      let nextLine = J.formatSessionTaskLine(p, { ...span, kw, showTimeRange });
      if (canReopen) {
        const restored = J.ensureBlockId(nextLine, archRec.blockId || J.makeBlockId(k.sid, m?.agent || k.agent));
        nextLine = restored.line;
        archRec.blockId = restored.blockId;
        J.reopenArchivedRecord(archRec, kw);
        J.clearDoneCleanupPending(this.cfg, [archRec.blockId, k.sid]);
        this._reopenedInPass = true;
      }
      if (nextLine !== ls[n]) ls[n] = nextLine;
      if (shouldWriteClock(kw, showTimeRange)) {
        const taskSids = (linksByOwner.get(n) || []).map((e) => e.sid);
        this.updateTaskClock(ls, n, taskSids, noteDay);
      }
    }
    let out = ls.join("\n");
    if (this.cfg.autoLogKw !== false) out = this.autoKeywords(out, spanFor, { now, noteDay, bindings });
    const cleaned = J.cleanCompletedIdentifiers(out, new Set(), keepIds, undefined, { deferIds: this.deferredCleanupIds(now) });
    return restoreEol(cleaned, eol);
  }

  autoEntriesByLine(text, ls) {
    const sessions = this.sessions;
    const allState = this.cfg.autoLogState || {};
    const today = dayKeyToday(this.cfg);
    const linked = J.linkMap(text);
    const byLine = new Map();
    const inspectBucket = (dayBucket, isToday, bucketDay) => {
      if (!dayBucket || typeof dayBucket !== "object") return;
      for (const [sid, rec] of Object.entries(dayBucket)) {
        if (!sid || !rec || rec.skip || rec.gone || !rec.key || linked.has(sid) || this.usage?.isSubagentSession?.(sid) || this.usage?.isSideQuestionSession?.(sid)) continue;
        if (!isToday && !(rec.blockId && text.includes(`^${rec.blockId}`))) continue;
        if (sessions.roots.has(sid)) continue;
        const m = sessions.meta.get(sid);
        const selfAgent = rec.agent || m?.agent || "";
        if (isDelegatedSession(this.usage, sid, selfAgent)) continue;
        const found = J.findTask(text, rec.key, rec.blockId || "", sid);
        if (!found || J.isManualTask(this.cfg, ls[found.line])) continue;
        if (rec.blockId && found.blockId && found.blockId !== rec.blockId && J.findSessionTask(text, sid)?.line !== found.line) continue;
        let list = byLine.get(found.line);
        if (!list) {
          list = [];
          byLine.set(found.line, list);
        }
        list.push({ sid, rec, found, dayBucket, day: bucketDay, archived: this.archived(sid), meta: m });
      }
    };

    inspectBucket(allState[today], true, today);
    for (const [d, bucket] of Object.entries(allState)) {
      if (d !== today) inspectBucket(bucket, false, d);
    }
    return byLine;
  }

  canArchiveAutoEntries(entries, boundSids = []) {
    if (!canArchiveSessions(this.usage, [...boundSids], sid => this.archived(sid))) return false;
    return entries.every(({ sid, rec, dayBucket }) =>
      !(rec.blockId && this.cfg.manualTaskStates?.[rec.blockId])
      && canArchiveSessions(this.usage, taskRecordSids(dayBucket, sid, rec), id => this.archived(id)));
  }

  markAutoArchived(entries, extraIds = [], now = Date.now()) {
    for (const { rec, meta } of entries) {
      J.markRecordDone(rec, { archived: true, meta, now });
    }
    J.markDoneCleanupPending(this.cfg, [...extraIds, ...entries.flatMap((e) => [e.rec?.blockId, e.sid])], now);
    if (entries.length || extraIds.length) this._stateDirtyInPass = true;
  }

  autoKeywords(text, spanFor, { now = Date.now(), noteDay = "", bindings = taskBindingMap(this.cfg) } = {}) {
    const eol = detectEol(text);
    const norm = normalizeEol(text);
    const ls = norm.split("\n");
    const byLine = this.autoEntriesByLine(norm, ls);
    if (!byLine.size) return text;

    const owners = J.ownersOf(ls, J.fencedLines(ls));
    const linkedLines = new Map();
    for (let i = 0; i < ls.length; i++) {
      const link = J.parseLink(ls[i]);
      if (owners[i] < 0 || !link) continue;
      if (!linkedLines.has(owners[i])) linkedLines.set(owners[i], []);
      linkedLines.get(owners[i]).push(link.sid);
    }
    const resolveSpan = typeof spanFor === "function"
      ? spanFor
      : (sid, p, lines, n, kw) => this.sessionTimeSpan(sid, p, lines, n, kw);
    const showTimeRange = resolveRecordRules(this.cfg).showTimeRange;
    let changed = false;
    for (const [n, entries] of [...byLine.entries()].sort((a, b) => b[0] - a[0])) {
      let p = J.splitTask(ls[n]);
      if (!p || p.cb || !p.kw) continue;
      const verified = entries.filter(e => canWriteSession(this.usage, e.sid));
      if (!verified.length) continue;
      const curKw = verified[0].found.kw;

      if (!linkedLines.has(n) && entries.length === 1 && !J.DONE_KWS.includes(curKw)) {
        const titleSync = syncAutoTaskTitleLine(ls[n], entries[0].rec, entries[0].sid, {
          usage: this.usage,
          cfg: this.cfg,
          dayBucket: entries[0].dayBucket,
          day: entries[0].day,
        });
        if (titleSync?.changed) {
          ls[n] = titleSync.line;
          p = J.splitTask(ls[n]) || p;
          changed = true;
          this._stateDirtyInPass = true;
        } else if (titleSync?.stateDirty) {
          this._stateDirtyInPass = true;
        }
      }

      if (!linkedLines.has(n) && !J.DONE_KWS.includes(curKw) && this.canArchiveAutoEntries(entries, bindings.get(p.blockId))) {
        const primary = entries.reduce((latest, e) => (e.meta?.lastAt || 0) > (latest.meta?.lastAt || 0) ? e : latest);
        const entryDay = noteDay || entries[0]?.day;
        const info = this.segmentsForTask(entries.map((e) => e.sid), entryDay);
        const span = this.sessionTimeSpan(primary.sid, p, ls, n, "DONE", info.segs);
        ls[n] = J.formatSessionTaskLine(p, { ...span, kw: "DONE", showTimeRange });
        if (info.segs.length) J.upsertClockLine(ls, n, info.segs, info.who, info.out + info.fresh);
        this.markAutoArchived(entries, [p.blockId], now);
        changed = true;
        continue;
      }

      let winner = null;
      for (const e of verified) {
        if (e.archived || !e.meta) continue;
        const { sid, rec, found, meta } = e;
        if (J.isManualTaskState(this.cfg, ls[n], rec.blockId)) continue;
        const canReopen = Boolean(found.kw === "DONE" && rec.archivedDone && !(rec.blockId && this.cfg.manualTaskStates?.[rec.blockId]));
        const canResumePaused = Boolean(found.kw === "PAUSED" && rec.autoPaused && meta.state === "run");
        if (!(found.kw === "DOING" || (J.AGENT_KW_RE.test(found.kw) && found.kw !== "DELEGATED") || canReopen || canResumePaused)) continue;
        const kw = meta.state === "run" ? "DOING" : (STATE_KW[meta.state] || (canReopen ? "PAUSED" : ""));
        if (!kw) continue;
        if (kw === "DOING" || !winner) winner = { kw, sid, canReopen, canResumePaused, rec, agent: meta.agent, day: e.day };
      }
      const taskSids = [...(linkedLines.get(n) || []), ...verified.map(e => e.sid)];
      if (!winner) {
        // Archived sessions still contribute time when another session vetoes DONE.
        if (shouldWriteClock(curKw, showTimeRange) && verified.every(e => e.archived)
          && this.updateTaskClock(ls, n, taskSids, noteDay || verified[0].day)) changed = true;
        continue;
      }
      const { kw, sid, canReopen, canResumePaused, rec, agent } = winner;
      const span = resolveSpan(sid, p, ls, n, kw, winner.day || noteDay);
      let nextLine = J.formatSessionTaskLine(p, { ...(span || {}), kw, showTimeRange });
      if (canReopen) {
        const restored = J.ensureBlockId(nextLine, rec.blockId || J.makeBlockId(sid, agent));
        nextLine = restored.line;
        rec.blockId = restored.blockId;
        J.reopenArchivedRecord(rec, kw);
        J.clearDoneCleanupPending(this.cfg, [rec.blockId, sid]);
        this._reopenedInPass = true;
        this._stateDirtyInPass = true;
      } else if (canResumePaused || (kw === "DOING" && (rec.autoPaused || rec.autoKw || rec.status !== "doing"))) {
        rec.status = "doing";
        delete rec.parkedAt;
        delete rec.fresh;
        delete rec.autoPaused;
        delete rec.autoKw;
        delete rec.doneHint;
        this._stateDirtyInPass = true;
      } else if (J.AGENT_KWS.includes(kw) && (rec.autoPaused || rec.autoKw) && rec.autoKw !== kw) {
        rec.autoKw = kw;
        this._stateDirtyInPass = true;
      }
      if (nextLine !== ls[n]) {
        ls[n] = nextLine;
        changed = true;
      }
      if (shouldWriteClock(kw, showTimeRange)) {
        if (this.updateTaskClock(ls, n, taskSids, winner.day || noteDay)) changed = true;
      }
    }
    return changed ? ls.join(eol) : text;
  }

  // 所有关联会话归档后，写入 DONE 与已知时段，保留会话链接。
  finish(text, sid, linkAt, allSids = null, autoEntries = [], keepIds = null, { now = Date.now(), noteDay = "" } = {}) {
    const eol = detectEol(text);
    const lines = normalizeEol(text).split("\n");
    const at = typeof linkAt === "number" ? linkAt : lines.findIndex((l) => { const k = J.parseLink(l); return k && k.sid === sid; });
    if (at < 0) return text;
    const n = J.ownersOf(lines, J.fencedLines(lines))[at];
    if (n < 0) return text;
    const p = J.splitTask(lines[n]);
    if (!p || J.isManualTask(this.cfg, lines[n])) return text;
    const targetSids = Array.isArray(allSids) && allSids.length ? allSids : [sid];
    const info = this.segmentsForTask([...targetSids, ...autoEntries.map((e) => e.sid)], autoEntries[0]?.day || noteDay);
    const span = this.sessionTimeSpan(sid, p, lines, n, "DONE", info.segs);
    const showTimeRange = resolveRecordRules(this.cfg).showTimeRange;
    lines[n] = J.formatSessionTaskLine(p, { ...span, kw: "DONE", showTimeRange });
    if (info.segs.length) J.upsertClockLine(lines, n, info.segs, info.who, info.out + info.fresh);
    this.markAutoArchived(autoEntries, [p.blockId, ...targetSids], now);
    for (const targetSid of new Set(targetSids.filter(Boolean))) {
      const meta = this.usage?.meta?.get?.(targetSid);
      this.p.markBound?.(targetSid, p.blockId || "", J.workKey(p.body || ""), {
        archivedDone: true,
        status: "done",
        doneMarkedAt: now,
        doneEndMs: meta?.lastAt || (meta?.rounds?.at(-1)?.doneAt || 0) || now,
        doneRounds: Array.isArray(meta?.rounds) ? meta.rounds.length : 0,
      });
    }
    const cleaned = J.cleanCompletedIdentifiers(lines.join("\n"), new Set(), keepIds, undefined, { deferIds: this.deferredCleanupIds(now) });
    return restoreEol(cleaned, eol);
  }

  spawnAll(text) { return syncSpawnAll(this, text); }
  scanLinkOwnerKids(lines, sid) { return scanLinkOwnerKids(lines, sid); }
  spawnInto(text, sid) { return syncSpawnInto(this, text, sid); }
  kidTodos(lines, n) { return J.hasDescendants(lines, n); }
  subsIntoAll(text) { return syncSubsIntoAll(this, text); }
  kidState(r, parentWait, parentArchived = false) { return resolveKidState(r, parentWait, parentArchived); }
  kidTok(r) { return sumKidTokens(r); }
  finishKid(indent, r) { return formatFinishedKidLines(this.cfg, indent, r); }
  subsInto(text, sid) { return syncSubsInto(this, text, sid); }
  sides(text) { return syncSides(this, text); }
  sideInto(text, sid) { return syncSideInto(this, text, sid); }
}
