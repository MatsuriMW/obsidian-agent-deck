import { reconcileChildExecutions } from "./journal-child-executions.js";
import { serializeNote, commitNoteIfUnchanged, updateNote } from "./note-updates.js";
// Agent Deck — 自动记日记（人机共写）.
//
// 你在日记里写任务，是预计；Agent 的会话日志是自己会写的实际记录。这一块把
// 实际记录写回今天的日记：新会话起个名字记成 DOING，停了一阵改成 PAUSED 并把
// 实际时段写在下面，桌面版里归档了记成 DONE。名字和「接在哪一行」由本机的
// claude 命令行看一眼，接不上就新写一行。机器只在 DOING / PAUSED 之间来回切，
// 不自己判断 DONE；DONE 只来自归档或你自己改。
//
// 状态记在 settings.autoLogState：{ 日记日: { 会话号: { key, label, status, … } } }。

import { Notice } from "obsidian";
import { isMarkdownView } from "./host-bridge.js";
import { getAgentCapability } from "./agent-registry.js";
import { AGENTS, AGENT_ORDER, dayKey, dayKeyToday, startOfDay, unionSegs, journalPath, resolveRecordRules, trackedRounds, seenSessions, isDelegatedSession } from "./constants.js";
import * as J from "./journal.js";
import { resolveJournalInitialContent, normalizeJournalPolicy } from "./journal-policy.js";
import { sessionProjectName } from "./readers.js";
import { projectNameForFolder, registeredProjectRoot, resolveRegisteredProjectNote } from "./project-folders.js";
import { isPrivateFrontmatter } from "./memory-query-core.js";
import { formatHostProjectLabel } from "./remote-ssh-config.js";
import { runJournalModel, safeLabel } from "./llm.js";
import { t } from "./i18n.js";
import { planJournal, renderJournal, ensureTopRule, orderMorningSleep, morningSleepLines, hasBoundedJournalFrame } from "./organize-journal.js";
import { readJournalLayout, configuredJournalLayout, healJournalLayout, JOURNAL_LAYOUT_INCOMPLETE, isJournalLayoutIncompleteError } from "./journal-layout.js";
import { detectEol, normalizeEol, restoreEol } from "./platform.js";
import { condenseUserPrompt } from "./prompt-text.js";
import { buildSessionBtwList } from "./recent-questions.js";
import {
  resolveConclusionConfig, prepareReplyForSummary, prepareTaskForSummary,
  conclusionGuidanceForAutoLog, fallbackConclusion,
} from "./conclusion.js";

const agentName = (id) => AGENTS[id]?.short || id;
const num = (v, d) => (Number.isFinite(Number(v)) && v !== "" && v != null ? Number(v) : d);
const BLOCKED_KW = {
  "needs-approval": "NEEDOK",
  error: "ERRORED",
  limit: "HITLIMIT",
  queued: "QUEUED",
};

export class AutoLog {
  constructor(plugin) {
    this.p = plugin;
    this._running = null;
    this._born = Date.now();
    this._at = 0;            // 上一次整理的时刻；0 = 启动后还没整理过
    this._err = "";
    this._layoutWarned = "";
  }

  get cfg() { return this.p.settings; }
  get usage() { return this.p.usage; }
  get minMinutes() { return Math.max(0, num(this.cfg.autoLogMinMinutes, 1)); }
  get batch() { return Math.max(1, Math.round(num(this.cfg.autoLogBatch, 8))); }
  agentOn(id) {
    if (!AGENT_ORDER.includes(id)) return false;
    if (typeof this.p?.agentEnabled === "function" && !this.p.agentEnabled(id)) return false;
    return (this.cfg.autoLogAgents || {})[id] !== false;
  }
  grokDoneMinutes(idle = Math.max(5, this.cfg.autoLogIdle || 10)) {
    const raw = this.cfg.autoLogGrokBotDoneMinutes;
    const n = raw == null ? 120 : Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.max(idle, n) : 0;
  }
  rules() { return resolveRecordRules(this.cfg); }
  blockedKeyword(sid) {
    const meta = (sid && this.usage?.meta?.get(sid)) || {};
    const applied = this.p?.applyExternalState ? this.p.applyExternalState({ ...meta, sid }) : meta;
    return BLOCKED_KW[applied?.state || meta.state || ""] || "";
  }
  projectOf(x) {
    if (!this.rules().projectPrefix) return "";
    const meta = x?.sid ? this.usage?.meta?.get(x.sid) : null;
    const remoteHost = x?.remoteHost || meta?.remoteHost || "";
    const cwd = x?.cwd || meta?.cwd || "";
    const proj = sessionProjectName((!remoteHost && registeredProjectRoot(this.cfg, cwd)) || cwd);
    if (proj) return formatHostProjectLabel(remoteHost, proj, this.cfg);
    if (getAgentCapability(x?.agent).allowTitleFallbackOnNoProject) {
      const title = String(meta?.title || x?.title || "").trim();
      return formatHostProjectLabel(remoteHost, title, this.cfg);
    }
    return formatHostProjectLabel(remoteHost, "", this.cfg);
  }

  dayKey() { return dayKeyToday(this.cfg); }
  nowMin() { return (Date.now() - startOfDay(Date.now(), this.cfg)) / 60000; }
  journalPath(day) { return journalPath(this.p.app, this.cfg, day); }

  journalFile(day) {
    const f = this.p.app.vault.getAbstractFileByPath(this.journalPath(day));
    return f && f.extension === "md" ? f : null;
  }

  // 今天的日记还没建：按共享日记创建策略（默认/指定文件/自定义模板）建一篇，AI 分区骨架照旧交给 placeBlock
  async createJournal(day) {
    const path = this.journalPath(day);
    if (typeof this.p.ensureNoteFile !== "function") return null;
    const { file } = await this.p.ensureNoteFile(path, await this.journalTemplate(path));
    return file || null;
  }

  async journalTemplate(path) {
    const policy = typeof this.p.getJournalPolicy === "function"
      ? this.p.getJournalPolicy()
      : normalizeJournalPolicy(this.cfg.journalPolicy);
    return resolveJournalInitialContent(this.p.app, policy, { path, now: new Date() });
  }

  viewFor(file) {
    let view = null;
    this.p.app.workspace.iterateAllLeaves((leaf) => {
      const v = leaf.view;
      if (!view && isMarkdownView(v) && v.file && v.file.path === file.path && v.getMode && v.getMode() === "source") view = v;
    });
    return view;
  }

  async read(file) {
    const v = this.viewFor(file);
    return v ? v.editor.getValue() : this.p.app.vault.read(file);
  }

  // 只改前后不一样的那几行；这期间日记被改过就不写，返回 false
  async write(file, base, next, { cleanup = true, keepIds = null } = {}) {
    if (cleanup) next = ensureTopRule(J.cleanCompletedIdentifiers(next, new Set(), keepIds));
    return commitNoteIfUnchanged(this.p, file, base, next, { view: this.viewFor(file) });
  }

  // 新写一块：AI 区域在的时候一定写进区域里；还没有区域才按用户选择的插入位置建区
  placeBlock(text, blockLines) {
    const block = blockLines.join("\n");
    let custom;
    try {
      custom = readJournalLayout(text);
    } catch (err) {
      if (!isJournalLayoutIncompleteError(err)) throw err;
      const healed = healJournalLayout(text, configuredJournalLayout(this.cfg), { canStripFallback: hasBoundedJournalFrame });
      if (!healed) throw err;
      text = healed.text;
      custom = readJournalLayout(text);
    }
    if (!custom) {
      const placementPolicy = typeof this.p.getJournalPolicy === "function"
        ? this.p.getJournalPolicy()
        : this.cfg.journalPolicy;
      text = renderJournal(planJournal(text, {
        layout: configuredJournalLayout(this.cfg),
        showTimeRange: this.rules().showTimeRange,
        placementPolicy,
      }));
      custom = readJournalLayout(text);
      if (!custom) throw new Error(t("请先关闭笔记中的代码块，再建立日志分区"));
    }
    const eol = detectEol(text);
    const lines = normalizeEol(text).split("\n");
    lines.splice(custom.sections.active.end, 0, block);
    return restoreEol(lines.join("\n"), eol);
  }

  state(day) {
    const all = (this.cfg.autoLogState ||= {});
    return (all[day] ||= {});
  }

  archived() {
    if (this.cfg.autoLogArchiveDone === false) return new Set();
    if (typeof this.usage?.archivedSids === "function") return this.usage.archivedSids();
    const out = new Set();
    for (const sid of this.usage.archivedClaude || []) out.add(sid);
    for (const sid of this.usage.archived || []) out.add(sid);
    for (const [sid, m] of this.usage.meta || []) if (m?.archived) out.add(sid);
    if (typeof this.usage?.isArchived === "function" && out.size) {
      for (const sid of this.usage.meta?.keys?.() || []) if (!out.has(sid) && this.usage.isArchived(sid)) out.add(sid);
      for (const sid of this.usage.subagentSids || []) if (!out.has(sid) && this.usage.isArchived(sid)) out.add(sid);
    }
    return out;
  }

  hasOpenRecordToArchive(sid, arch, day = "") {
    if (!sid || !arch?.has(sid)) return false;
    if (day) {
      const rec = this.cfg.autoLogState?.[day]?.[sid];
      return Boolean(rec && rec.key && !rec.skip && !rec.gone && rec.status !== "done");
    }
    for (const st of Object.values(this.cfg.autoLogState || {})) {
      const rec = st?.[sid];
      if (rec && rec.key && !rec.skip && !rec.gone && rec.status !== "done") return true;
    }
    return false;
  }

  isReactivated(x, rec, last, arch) {
    if (!rec || arch.has(x?.sid)) return false;
    if (rec.archivedDone) return true;
    const meta = (x?.sid && this.usage?.meta?.get?.(x.sid)) || {};
    const metaLastAt = meta.lastAt || 0;
    const roundsLen = Array.isArray(meta.rounds) ? meta.rounds.length : 0;
    if (rec.doneAtMin != null && last > rec.doneAtMin) return true;
    if (rec.doneEndMs != null && metaLastAt > rec.doneEndMs) return true;
    if (rec.doneRounds != null && roundsLen > rec.doneRounds) return true;
    if (rec.lastMin != null && last > rec.lastMin) return true;
    if (rec.lastAtMs != null && metaLastAt > rec.lastAtMs) return true;
    if (rec.lastRounds != null && roundsLen > rec.lastRounds) return true;
    if (rec.doneAtMin == null && rec.doneEndMs == null && rec.doneRounds == null && rec.lastMin == null) {
      return Boolean((rec.min != null && x.min > rec.min) || meta.state === "run");
    }
    return false;
  }

  allArchived(st, sid, rec, arch) {
    return arch.has(sid) && (!rec.blockId || Object.entries(st).every(([other, item]) => item.skip || item.gone || item.blockId !== rec.blockId || arch.has(other)));
  }

  linkedSessionsArchived(text, ownerLine, arch) {
    if (ownerLine == null || !text.includes("🔗")) return true;
    const lines = text.split(/\r?\n/);
    const end = J.subtreeEnd(lines, ownerLine);
    for (let i = ownerLine + 1; i < end; i++) {
      const link = J.parseLink(lines[i]);
      if (link && !arch.has(link.sid) && J.markOwner(lines, i) === ownerLine) return false;
    }
    return true;
  }

  autoParked(rec, cur) { return cur === "paused" && !!rec && !!rec.autoPaused; }

  hasChildren(text, line) {
    return J.hasDescendants(text.split(/\r?\n/), line);
  }

  // 这一行现在改写成什么状态（通过 ^blockId + sid + key 追踪，保留/补齐 ^xxxxx 块 ID）
  autoLine(text, rec, x, status) {
    const eol = detectEol(text);
    const norm = normalizeEol(text);
    const sid = (x && x.sid) || "";
    const found = J.findTask(norm, rec.key, rec.blockId || "", sid);
    if (found && J.isManualTask(this.cfg, norm.split("\n")[found.line])) return { text };
    const preferId = (found && found.blockId) || rec.blockId || J.makeBlockId(sid || rec.key, x?.agent || rec.agent, rec.slug);
    const kw = status === "doing" ? "DOING" : status === "done" ? "DONE" : status === "paused" ? "PAUSED" : J.AGENT_KWS.includes(status) ? status : "PAUSED";
    const lines = found ? norm.split("\n") : [];
    const raw = found ? lines[found.line] : "";
    const p = found ? J.splitTask(raw) : null;
    const rules = this.rules();
    const meta = (sid && this.usage?.meta?.get(sid)) || {};
    const { start, end } = J.sessionRecordSpan({
      segs: x?.segs, meta, saved: p, clockSpan: J.clockSpanFromLines(lines, found?.line ?? -1),
      kw, idleMinutes: Math.max(5, this.cfg.autoLogIdle || 10),
      startAt: rec.sinceMs ? 0 : undefined,
    });
    if (!found) {
      if (!rec.fresh) return { text, gone: true };
      const isAuto = rec.created !== false || String(rec.label || "").startsWith("🤖");
      const rawLine = isAuto
        ? J.formatAutoTaskLine({
            prefix: "- ",
            kw,
            start,
            end,
            title: J.formatProjectAutoTitle(rec.label, rec.proj || this.projectOf(x), rules.titleMax, { wikiLink: rules.projectWikiLink }),
            blockId: preferId,
            boldTitle: rules.boldTitle,
            showTimeRange: rules.showTimeRange,
          })
        : J.formatSessionTaskLine({ prefix: "- ", rest: rec.label }, { kw, start, end, showTimeRange: rules.showTimeRange });
      const eb = J.ensureBlockId(rawLine, preferId);
      rec.blockId = eb.blockId;
      rec.label = J.kwLine(eb.line)?.body || rec.label;
      rec.key = J.workKey(rec.label);
      return { text: this.placeBlock(text, [eb.line]) };
    }
    if (!p) return { text };
    const span = { kw, start, end, showTimeRange: rules.showTimeRange };
    const nextRaw = J.formatSessionTaskLine({ ...p, blockId: preferId }, span);
    const eb = J.ensureBlockId(nextRaw, preferId);
    rec.blockId = eb.blockId;
    if (p.auto) rec.label = J.kwLine(eb.line)?.body || rec.label;
    rec.key = J.workKey(p.auto ? rec.label : p.body);
    if (eb.line === raw) return { text };
    lines[found.line] = eb.line;
    return { text: lines.join(eol) };
  }

  // 实际时段写在那一行下面第一个 ⏱ 子项里；绑着的会话不用再留 🔗 行，会话号写进 ⏱ 末尾
  autoClock(text, key, segs, who, tok = 0, sid = "", blockId = "", keepIds = null) {
    const eol = detectEol(text);
    const norm = normalizeEol(text);
    const found = J.findTask(norm, key, blockId, sid);
    if (!found || !segs.length) return text;
    const lines = norm.split("\n");
    const at = found.line;
    if (sid && !J.isDoneLine(lines[at])) { const l = J.linkUnder(lines, at); if (l && l.sid === sid && J.markOwner(lines, l.line) === at && !J.blockIdOf(lines[l.line]) && !J.hasDescendants(lines, l.line)) lines.splice(l.line, 1); }
    J.upsertClockLine(lines, at, segs, who, tok, true);
    const cleaned = J.cleanCompletedIdentifiers(lines.join("\n"), new Set(), keepIds);
    return restoreEol(cleaned, eol);
  }

  // 让本机的小模型看一眼这几个会话：起名字、对上日记里哪一行、提炼一句话结论
  async ask(items, open, fallback = false, automatic = true) {
    const { codeMax, qaMax } = resolveConclusionConfig(this.cfg);
    const blocks = items.map(({ x, active }, i) => {
      const meta = this.usage.meta.get(x.sid) || {};
      const last = prepareReplyForSummary(meta.lastText || "", { head: 600, tail: 900 });
      const opening = prepareTaskForSummary(x.text || "", { head: 300, tail: 200 });
      return [`#s${i + 1} [${agentName(x.agent)}] 标题：${x.title || "（没有）"}；累计 ${x.min} 分钟；现在：${active ? "还在进行" : "已经停了"}`,
        opening ? `开头说的：${opening}` : "",
        last ? `最后一条回复：${last}` : ""].filter(Boolean).join("\n");
    });
    const prompt = [
      "下面是用户今天和 AI 助手的几个工作会话，以及他今天日记里还没做完的任务行。请把每个会话整理成高信息密度的任务记录（自动过滤用户话语中的口语废话、语气词与寒暄，只记录事实、动作与结论，且不要在正文中重复写日期）。",
      "",
      "【日记里还没做完的任务行】（编号: 状态 文字）",
      open.length ? open.map((i, n) => `${n + 1}: ${i.doing ? "DOING" : i.paused ? "PAUSED" : "TODO"} ${J.workKey(i.label)}`).join("\n") : "（没有）",
      "",
      "【会话】",
      blocks.join("\n\n"),
      "",
      "只输出一个 JSON 数组，每个会话一项，不要解释、不要代码块：",
      '[{"id":"s1","label":"…","slug":"journal-cleanup","kind":"code","summary":"…","match":null,"done":false,"todos":[],"skip":false}]',
      "字段：",
      "- label：这件事是什么，不超过 18 个字的中文总结标题（动词开头，高信息密度概括核心任务，过滤口语废话，不要照抄原话、路径、链接或日期，不要带时间、时长、状态词和标点结尾）。",
      "- slug：label 对应的一两个简短英文关键词，用小写英文字母、数字和短横线，每词不超过 16 个字符，例如 journal-cleanup；用于首次创建定位标识。",
      "- kind：这一轮在改代码、跑命令、动文件填 code；在解释概念、回答知识问题填 qa。拿不准填 code。",
      conclusionGuidanceForAutoLog(this.cfg),
      "- match：只有当上面某一行写的就是「这个会话里 AI 在替用户做的那件工作本身」时，才填那一行的编号。那一行如果是留给用户本人的动作（看一眼、看效果、确认、拍板、自己跑命令、发出去、阅读之类），哪怕话题一样也不能匹配，填 null。拿不准一律填 null。",
      "- done：只对已经停了的会话有意义。最后的回复明确表明这件事整个做完了，填 true；做到一半、还在等用户、报错没解决、说了以后再继续，都填 false。",
      "- todos：只在会话已经停了时填。回复里明确说了要用户本人去做或拍板的事，每条不超过 30 个字，最多 1 条，只列不做就卡住的那一件；没有就是空数组。上面任务行里已经有意思相同的就不要再列。",
      "- skip：一两句闲聊或问答、没有实际做事的会话填 true。",
    ].join("\n");
    const buildFallback = () => {
      for (const { x } of items) {
        const meta = this.usage.meta.get(x.sid) || {};
        const proj = this.projectOf(x);
        const promptText = condenseUserPrompt((x.text || "").split(" / ")[0]);
        const rawLabel = (getAgentCapability(x.agent).allowTitleFallbackOnNoProject && x.title === proj) ? (promptText || x.title) : (x.title || promptText);
        const rules = this.rules();
        const label = String(rawLabel || "").trim() ? J.formatProjectAutoTitle(rawLabel, proj, rules.titleMax, { wikiLink: rules.projectWikiLink }) : "";
        const { kind, result: summary } = fallbackConclusion({ ask: x.text || promptText || "", said: meta.lastText || "", cfg: this.cfg });
        if (label) out.set(x.sid, { label, proj, summary, kind, matchKey: null, done: false, todos: [], skip: false });
      }
      return out;
    };
    const out = new Map();
    let raw = "";
    try { raw = await runJournalModel(prompt, this.cfg, { automatic }); }
    catch (e) {
      this._err = String(e.message || e);
      return fallback ? buildFallback() : out;
    }
    try {
      const arr = JSON.parse(raw.slice(raw.indexOf("["), raw.lastIndexOf("]") + 1));
      for (const a of arr) {
        const item = items[Number(String(a.id).replace(/^s/, "")) - 1];
        const sid = item?.x.sid;
        if (!sid) continue;
        const meta = this.usage.meta.get(sid) || {};
        const proj = this.projectOf(item.x);
        const rules = this.rules();
        const label = String(a.label || "").trim() ? J.formatProjectAutoTitle(a.label, proj, rules.titleMax, { wikiLink: rules.projectWikiLink }) : "";
        const kind = a.kind === "qa" ? "qa" : "code";
        const limit = kind === "qa" ? qaMax : codeMax;
        const given = String(a.summary || "").trim();
        const usable = [...given].length >= 4 && !/^(?:code|qa|json)$/i.test(given);
        const summary = (usable ? J.summaryText(given, limit) : "") || fallbackConclusion({ ask: item.x.text || meta.title || "", said: meta.lastText || "", kind, cfg: this.cfg }).result;
        const m = Number.isInteger(a.match) && open[a.match - 1] ? open[a.match - 1] : null;
        out.set(sid, {
          label,
          proj,
          slug: J.normalizeTaskSlug(a.slug),
          kind,
          summary,
          matchKey: m ? J.workKey(m.label) : null,
          done: a.done === true,
          todos: (Array.isArray(a.todos) ? a.todos : []).map((t) => safeLabel(t, 50)).filter(Boolean).slice(0, 1),
          skip: !!a.skip || (!label && !m),
        });
      }
      this._err = "";
    } catch {
      this._err = t("模型回的不是 JSON");
      if (fallback) return buildFallback();
    }
    return out;
  }

  dayDiff(fromDay, toDay) {
    if (!fromDay || !toDay || fromDay === toDay) return 0;
    const parse = (d) => new Date(String(d).replace(/^(\d{4})\D(\d{2})\D(\d{2})$/, "$1-$2-$3") + "T12:00:00").getTime();
    return Math.round((parse(toDay) - parse(fromDay)) / 86400000);
  }

  isSubagent(sid) {
    if (!sid) return false;
    if (typeof this.usage?.isSubagentSession === "function") return this.usage.isSubagentSession(sid);
    const m = this.usage?.meta?.get(sid);
    return Boolean(m?.isSubagent || (m?.parentSid && m.parentSid !== sid));
  }

  isSideQuestion(sid) {
    if (!sid) return false;
    if (typeof this.usage?.isSideQuestionSession === "function") return this.usage.isSideQuestionSession(sid);
    return Boolean(this.usage?.meta?.get(sid)?.isSideQuestion);
  }

  // 跨日期会话留在原起始日日记，过了零点的新会话再记到今天。
  originDayOf(x, today) {
    const sid = x?.sid;
    if (!sid || getAgentCapability(x?.agent).skipCrossDayOrigin) return today;
    const todayRec = this.cfg.autoLogState?.[today]?.[sid];
    if (todayRec && !todayRec.gone && (todayRec.key || todayRec.blockId || todayRec.skip)) return today;
    let sawPrior = false;
    for (const d of Object.keys(this.cfg.autoLogState || {}).sort()) {
      if (d === today) continue;
      const rec = this.cfg.autoLogState[d]?.[sid];
      if (!rec) continue;
      sawPrior = true;
      if (rec.gone || rec.status === "done" || rec.archivedDone || rec.archivedOut) continue;
      if (rec.key || rec.blockId || rec.skip) return d;
    }
    if (sawPrior) return today;
    const meta = this.usage?.meta?.get(sid) || {};
    const firstRoundAt = Array.isArray(meta.rounds) && meta.rounds[0]?.at ? meta.rounds[0].at : 0;
    const startMs = meta.startedAt || firstRoundAt || 0;
    if (startMs > 0) {
      const startDay = dayKey(startMs, this.cfg);
      if (startDay && startDay < today && this.dayDiff(startDay, today) <= 1 && this.journalFile(startDay)) return startDay;
    }
    return today;
  }

  async run(options = {}) {
    if (this._running) {
      if (!options.manual) return { asked: 0, changes: [], error: "" };
      await this._running;
      return this.run(options);
    }
    this._running = this.runOnce(options);
    try { return await this._running; }
    finally { this._running = null; }
  }

  async runOnce({ dry = false, fallback = false, manual = false, notify = true } = {}) {
    const report = { asked: 0, changes: [], error: "" };
    if (this.cfg.journalAutoWrite === false && !manual) return report;
    try {
      if (manual && this.p?._usageReady) await this.p._usageReady;
      const day = this.dayKey();
      const data = this.usage.summary(day);
      if (!data || !data.list || !data.list.length) return report;
      let file = this.journalFile(day);
      if (!file) {
        if (typeof this.p.getJournalPolicy === "function") {
          let policy = this.p.getJournalPolicy();
          if (!policy.configured && typeof this.p.promptJournalPolicyIfNeeded === "function") {
            const res = await this.p.promptJournalPolicyIfNeeded({
              day,
              targetPath: this.journalPath(day),
              caller: "agent-deck",
              manualTrigger: manual,
            });
            file = this.journalFile(day);
            policy = res?.policy || this.p.getJournalPolicy();
          }
          if (!file && policy.configured && policy.mode === "auto") {
            file = await this.createJournal(day);
          }
          if (!file) {
            if (manual || (policy.configured && policy.mode === "auto")) {
              report.error = t("今天的日记 {path} 还没建", { path: this.journalPath(day) });
            }
            return report;
          }
        } else {
          const autoCreate = normalizeJournalPolicy(this.cfg.journalPolicy).mode === "auto";
          file = autoCreate ? await this.createJournal(day) : null;
          if (!file) {
            if (manual || autoCreate) report.error = t("今天的日记 {path} 还没建", { path: this.journalPath(day) });
            return report;
          }
        }
      }
      if (!dry && await this.reconcileExecutions(day, file, data.list)) report.updated = true;
      const arch = this.archived();
      const todayList = [], crossByOrigin = new Map();
      const priorDoneSince = (sid) => {
        let sinceMs = 0;
        for (const d of Object.keys(this.cfg.autoLogState || {}).sort()) {
          if (d === day) continue;
          const rec = this.cfg.autoLogState[d]?.[sid];
          if (rec && (rec.status === "done" || rec.archivedDone || rec.archivedOut || rec.gone)) {
            sinceMs = Math.max(sinceMs, rec.doneEndMs || rec.lastAtMs || 0);
          }
        }
        return sinceMs;
      };
      for (const x of data.list) {
        if ((this.isSubagent(x.sid) || this.isSideQuestion(x.sid)) && !this.hasOpenRecordToArchive(x.sid, arch)) continue;
        const origin = this.originDayOf(x, day);
        if (origin !== day) {
          (crossByOrigin.get(origin) || crossByOrigin.set(origin, []).get(origin)).push(x);
        } else {
          const priorSince = priorDoneSince(x.sid);
          todayList.push(priorSince || this.cfg.autoLogState && Object.keys(this.cfg.autoLogState).some((d) => d !== day && this.cfg.autoLogState[d]?.[x.sid])
            ? { ...x, _fromPriorDay: true, _sinceMs: priorSince || startOfDay(Date.now(), this.cfg) }
            : x);
        }
      }
      for (const [originDay, crossList] of [...crossByOrigin.entries()]) {
        const originFile = this.journalFile(originDay);
        if (!originFile) {
          crossByOrigin.delete(originDay);
          for (const x of crossList) todayList.push({ ...x, _fromPriorDay: true, _sinceMs: startOfDay(Date.now(), this.cfg) });
          continue;
        }
        const originText = await this.read(originFile);
        const keep = [];
        for (const x of crossList) {
          const originRec = this.cfg.autoLogState?.[originDay]?.[x.sid];
          if (originRec?.skip) continue;
          const found = originRec ? J.findTask(originText, originRec.key, originRec.blockId || "", x.sid) : J.findSessionTask(originText, x.sid);
          if (found && found.state === "done") {
            if (originRec) originRec.status = "done";
            todayList.push({ ...x, _fromPriorDay: true, _sinceMs: originRec?.doneEndMs || originRec?.lastAtMs || startOfDay(Date.now(), this.cfg) });
          } else if (!found && originRec && !originRec.fresh && (!originRec.bound || originRec.archivedDone || originRec.archivedOut)) {
            originRec.gone = true;
            todayList.push({ ...x, _fromPriorDay: true, _sinceMs: originRec.doneEndMs || originRec.lastAtMs || startOfDay(Date.now(), this.cfg) });
          } else {
            keep.push(x);
          }
        }
        if (keep.length) crossByOrigin.set(originDay, keep);
        else crossByOrigin.delete(originDay);
      }
      const res = await this.processDay(day, file, todayList, day, arch, { dry, fallback, manual, notify }, report);
      if (!res || dry) return report;
      // 跨日延续的会话保留在原起始日日记位置并合并时段与进度
      for (const [originDay, crossList] of crossByOrigin) {
        const originFile = this.journalFile(originDay);
        if (!originFile) continue;
        const shiftMin = Math.round(this.dayDiff(originDay, day) * 1440);
        const originList = ((this.usage.summary(originDay) || {}).list || []).map((s) => ({ ...s }));
        const bySid = new Map(originList.map((s) => [s.sid, s]));
        for (const xToday of crossList) {
          const shiftedSegs = (xToday.segs || []).map(([a, b]) => [a + shiftMin, b + shiftMin]);
          const prev = bySid.get(xToday.sid);
          const mergedSegs = unionSegs([...(prev?.segs || []), ...shiftedSegs]);
          const min = Math.round(mergedSegs.reduce((n, [a, b]) => n + Math.max(0, b - a), 0));
          const merged = {
            ...(prev || xToday),
            segs: mergedSegs,
            min,
            out: (prev?.out || 0) + (xToday.out || 0),
            fresh: (prev?.fresh || 0) + (xToday.fresh || 0),
          };
          if (prev) Object.assign(prev, merged);
          else originList.push(merged);
        }
        await this.processDay(originDay, originFile, originList, day, arch, { dry, fallback, manual, notify }, report, shiftMin);
      }
      const archived = await this.archivePast(arch, day);
      if (archived.length) report.updated = true;
      if (crossByOrigin.size || String(await this.read(file) || "").includes("<!-- ad-cont:")) {
        await this.syncCrossDayRefs(day, file, crossByOrigin, data.list, report);
      }
      if (await this.reconcileExecutions(day, file, data.list)) report.updated = true;
      if (this.cfg.projectNoteAutoLink === true && this.cfg.journalAutoWrite !== false) {
        await this.syncProjectNoteMirrors(day, file);
      }
      for (const k of Object.keys(this.cfg.autoLogState).sort().slice(0, -14)) delete this.cfg.autoLogState[k];
      if (typeof this.p.saveRuntimeState === "function") await this.p.saveRuntimeState(["autoLogState", "autoLogSeen"]);
      else await this.p.saveSettings();
      this._layoutWarned = "";
      return report;
    } catch (e) {
      console.error("[agent-deck] 自动记日记失败", e);
      report.error = String(e.message || e);
      if (e?.code) report.errorCode = e.code;
      const isLayoutErr = e?.code === JOURNAL_LAYOUT_INCOMPLETE || isJournalLayoutIncompleteError(e);
      if (!manual && notify && isLayoutErr) {
        const warnDay = this.dayKey();
        if (this._layoutWarned !== warnDay) {
          this._layoutWarned = warnDay;
          new Notice(t("自动记日记已暂停：{path} 的分区标记不完整，请运行「整理今日日记」修复", { path: this.journalPath(warnDay) }), 10000);
        }
      }
      return report;
    }
  }

  async reconcileExecutions(day, file, rows = this.usage.summary(day)?.list || []) {
    if (!file || this.cfg.kidBlocks === false || this.cfg.journalAutoWrite === false) return false;
    return serializeNote(this.p, file.path, async () => {
      const base = await this.read(file);
      const result = reconcileChildExecutions(base, {
        rows, meta: this.usage.meta, state: this.cfg.autoLogState?.[day] || {},
        projectFor: (row) => ({
          name: this.projectOf(row),
          target: resolveRegisteredProjectNote(this.p.app, this.cfg, { cwd: row.cwd, project: row.dir })?.path?.replace(/\.md$/i, ""),
        }),
      });
      if (result.text === base || !(await this.write(file, base, result.text))) return false;
      for (const { rec, label, project } of result.renamed) Object.assign(rec, { label, key: J.workKey(label), proj: project });
      for (const { rec, parent } of result.moved) Object.assign(rec, { skip: true, childOf: parent });
      await this.p.saveRuntimeState?.(["autoLogState"]);
      return true;
    });
  }

  async processDay(day, file, list, todayDay, arch, { dry = false, fallback = false, manual = false, notify = true } = {}, report, shiftMin = 0) {
    let snap = null;
    // Dispatches from ordinary notes write their result into that note; by
    // default do not duplicate the session into the daily journal.
    list = (list || []).filter((x) => !(this.cfg.noteDispatchJournal !== true && this.cfg.noteDispatchSessions?.[x.sid]));
    try {
      if (!list.length) return true;
      const idle = Math.max(5, this.cfg.autoLogIdle || 10);
      const grokDone = this.grokDoneMinutes(idle);
      const now = this.nowMin() + shiftMin;
      const st = this.state(day);
      snap = JSON.stringify(st);
      const base = await this.read(file);
      const linked = J.linkMap(base);
      const background = new Set(Object.values(this.p.jobs || {}).filter(job => job.destination === "background").map(job => job.sessionId));
      const todo = [], live = [];
      for (const x of list) {
        if (!x.segs || !x.segs.length) continue;
        const allowNoteDispatchBg = this.cfg.noteDispatchJournal === true && Boolean(this.cfg.noteDispatchSessions?.[x.sid]);
        if (!this.agentOn(x.agent) || (background.has(x.sid) && !allowNoteDispatchBg)) continue;
        if (isDelegatedSession(this.usage, x.sid, x.agent)) continue; // 转发到底层 Agent 的会话统一归入协调器，不重复记录
        if ((this.isSubagent(x.sid) || this.isSideQuestion(x.sid)) && !this.hasOpenRecordToArchive(x.sid, arch, day)) continue; // 子代理/旁问会话归属母会话，不单独记作独立任务（已有记录随母会话归档收口）
        if (linked.has(x.sid)) continue;   // 日记里用 🔗 绑好的，交给回写那一半
        const last = x.segs[x.segs.length - 1][1];
        const active = now - last <= idle;
        const rec = st[x.sid];
        const wasDoneRecord = Boolean(rec && (rec.status === "done" || rec.archivedDone || rec.archivedOut));
        const reactivatedRec = Boolean(rec && wasDoneRecord && !(getAgentCapability(x.agent).reactivateRequiresArchivedDone && !rec.archivedDone) && this.isReactivated(x, rec, last, arch));
        if (rec && rec.skip) {
          if (rec.noteDispatch && this.cfg.noteDispatchJournal === true) {
            if (x.min < this.minMinutes && !arch.has(x.sid)) continue;
            todo.push({ x, active, fresh: true });
            continue;
          }
          if (!reactivatedRec) continue;
          todo.push({ x, active, fresh: true, sinceMs: rec.doneEndMs || rec.lastAtMs || 0 });
          continue;
        }
        if (rec && rec.gone) {
          if (!reactivatedRec) continue;
          todo.push({ x, active, fresh: true, sinceMs: rec.doneEndMs || rec.lastAtMs || 0 });
          continue;
        }
        if (!rec) {
          if (x.min < this.minMinutes && !arch.has(x.sid)) continue;
          todo.push({ x, active, fresh: true, ...(x._fromPriorDay ? { sinceMs: x._sinceMs || startOfDay(Date.now(), this.cfg) } : {}) });
        } else if (getAgentCapability(x.agent).reactivateRequiresArchivedDone && rec.status === "done" && rec.doneAtMin != null && last > rec.doneAtMin && active) {
          todo.push({ x, active, fresh: true, sinceMs: rec.doneEndMs || 0 });
        } else if (reactivatedRec && !J.findTask(base, rec.key, rec.blockId || "", x.sid)) {
          todo.push({ x, active, fresh: true, sinceMs: rec.doneEndMs || rec.lastAtMs || 0 });
        } else if (rec.status === "doing" && !active && !rec.asked && !arch.has(x.sid)) todo.push({ x, active, rec });
        else live.push({ x, active, rec });
      }
      const ask = todo.slice(0, this.batch);
      let ans = new Map();
      if (ask.length) {
        const sleepLines = morningSleepLines(this.p, base);
        const open = J.openTasks(base).filter((i) => !sleepLines.has(i.line) && !this.hasChildren(base, i.line)).slice(0, 60);
        ans = await this.ask(ask, open, fallback, !manual);
        report.asked += ask.length;
        report.error = this._err || "";
      }
      if (this.cfg.journalAutoWrite === false && !manual) return true;
      await serializeNote(this.p, file.path, async () => {
        const base = await this.read(file);
        const linked = J.linkMap(base);
        let text = base;
        const digest = { doing: [], paused: [], done: [], archived: [], idleDone: [], todo: [] };
        const clocks = new Set();
        const work = ((this.cfg.workLog ||= {})[day] ||= {});
        const seen = seenSessions(this.cfg);
        const todayStart = startOfDay(Date.now(), this.cfg);
        for (const { x, active, fresh, sinceMs } of [...ask, ...todo.slice(this.batch), ...live]) {
          if (linked.has(x.sid)) continue;
          const a = ans.get(x.sid);
          const last = x.segs[x.segs.length - 1][1];
          let rec = st[x.sid];
          let justClaimedDone = false;
          if (fresh) {
            if (!a) continue;
            if (a.skip) { st[x.sid] = { skip: true }; continue; }
            // 先按会话认领已有条目：模型每次给的标题可能不一样，按标题找会重复建项。
            // 已经 DONE 的那条只有在「这一轮的对话都记过了」时才复用，真接着聊还按新条目记。
            let m = J.findSessionTask(text, x.sid);
            if (m) {
              const recorded = (this.usage.meta.get(x.sid)?.rounds || []).filter((r) => r && !r.isBtw && (r.said || r.summary));
              const allRecorded = recorded.length > 0 && recorded.every((r) => text.includes(J.turnMarker(x.sid, r.n)));
              if (m.state === "done" && !allRecorded) m = null;
            }
            if (!m && a.matchKey) {
              const candidates = J.taskItems(text).filter((i) => i.state === "open" && i.key === a.matchKey);
              if (candidates.length) {
                const sleepLines = morningSleepLines(this.p, text);
                m = candidates.find((i) => !sleepLines.has(i.line)) || null;
              }
            }
            if (m && !active && m.state !== "doing" && m.state !== "paused") m = null;
            if (!m && !a.label) { st[x.sid] = { skip: true }; continue; }
            if (m && m.state === "done") justClaimedDone = true;
            const label = m ? m.body : J.AUTO_MARK + a.label;
            const seed = sinceMs ? `${x.sid}:${sinceMs}` : x.sid;
            const blockId = (m && m.blockId) || J.makeBlockId(seed, x.agent, a.slug);
            rec = st[x.sid] = { key: J.workKey(label), label, blockId, created: !m, agent: x.agent, proj: m ? "" : (a.proj || this.projectOf(x)), status: m ? m.state : null, fresh: !m, ...(sinceMs ? { sinceMs } : {}) };
          }
          rec.min = x.min;
          if (a) rec.asked = !active;
          if (active) delete rec.asked;
          const found = J.findTask(text, rec.key, rec.blockId || "", x.sid);
          if (!found && !rec.fresh) {
            rec.gone = true;
            report.changes.push(t("不再管：{name}（这一行没了）", { name: rec.label }));
            continue;
          }
          if (found) {
            if (found.blockId) rec.blockId = found.blockId;
            rec.key = found.key;
          }
          const cur = found ? found.state : null;
          const manualState = found && J.isManualTaskState(this.cfg, text.split("\n")[found.line], rec.blockId);
          const meta = this.usage.meta.get(x.sid) || {};
          const rawRounds = Array.isArray(meta.rounds) ? meta.rounds : [];
          const reactivated = !manualState && !justClaimedDone && cur === "done" && !(getAgentCapability(x.agent).reactivateRequiresArchivedDone && !rec.archivedDone) && this.isReactivated(x, rec, last, arch);
          if (manualState) {
            rec.status = cur;
            if (cur === "done") clocks.add(rec.key);
          }
          if (cur === "done" && !manualState && !reactivated) {
            if (rec.status !== "done") clocks.add(rec.key);
            rec.status = "done";
            if (rec.doneAtMin == null) rec.doneAtMin = last;
            if (rec.doneEndMs == null) rec.doneEndMs = meta.lastAt || Date.now();
            if (rec.doneRounds == null) rec.doneRounds = rawRounds.length;
            if (arch.has(x.sid)) rec.archivedDone = true;
            rec.lastMin = last; rec.lastAtMs = meta.lastAt || 0; rec.lastRounds = rawRounds.length;
            continue;
          }
          if (reactivated) {
            delete rec.doneAtMin; delete rec.doneEndMs; delete rec.doneRounds;
            delete rec.archivedDone; delete rec.archivedOut; delete rec.gone;
            delete rec.parkedAt; delete rec.hold;
          } else if (rec.status && found && (cur !== rec.status || (rec.autoKw && found.kw !== rec.autoKw))) {
            if (cur === "doing") rec.hold = Date.now() + 2 * 3600e3; else rec.parkedAt = last;
            rec.status = cur;
            delete rec.autoPaused;
            delete rec.autoKw;
          }
          const name = J.workKey(rec.label).replace(J.AUTO_MARK, "");
          const idleSetting = getAgentCapability(x.agent).idleDoneTimeoutSetting;
          const grokIdleDone = Boolean(idleSetting) && grokDone > 0 && now - last >= grokDone && !(rec.hold && Date.now() < rec.hold);
          const archDone = this.allArchived(st, x.sid, rec, arch);
          const blockedKw = this.blockedKeyword(x.sid);
          const doneReview = !active && !blockedKw && Boolean((a && a.done) || rec.doneHint);
          if (!manualState && (archDone || grokIdleDone) && this.linkedSessionsArchived(text, found?.line, arch)) {
            text = this.autoLine(text, rec, x, "done").text;
            J.markRecordDone(rec, { archived: archDone, doneAtMin: last, meta });
            clocks.add(rec.key);
            if (archDone) {
              digest.archived.push(`${name}（${x.min}m）`);
              report.changes.push(t("DONE（已归档）：{name}（{min}m）", { name: rec.label, min: x.min }));
            } else {
              digest.idleDone.push(`${name}（${x.min}m）`);
              report.changes.push(t("DONE（长时间无新对话）：{name}（{min}m）", { name: rec.label, min: x.min }));
            }
          } else if (!manualState && blockedKw && !(rec.parkedAt != null && last <= rec.parkedAt && !rec.autoPaused)) {
            const changed = !found || found.kw !== blockedKw;
            text = this.autoLine(text, rec, x, blockedKw).text;
            rec.status = "paused"; rec.autoPaused = true; rec.autoKw = blockedKw; rec.parkedAt = last;
            delete rec.fresh; delete rec.doneHint;
            if (changed) {
              clocks.add(rec.key);
              report.changes.push(t("{kw}：{name}（{min}m）", { kw: blockedKw, name: rec.label, min: x.min }));
            }
          } else if (!manualState && active && cur !== "doing" && !(rec.parkedAt != null && last <= rec.parkedAt)) {
            text = this.autoLine(text, rec, x, "doing").text;
            rec.status = "doing";
            delete rec.parkedAt; delete rec.fresh; delete rec.autoPaused; delete rec.autoKw; delete rec.doneHint;
            if (!this.rules().showTimeRange) clocks.add(rec.key);
            digest.doing.push(name);
            report.changes.push(t("DOING：{name}", { name: rec.label }));
          } else if (!manualState && active && cur === "doing") {
            // 会话回写已确认在等回复时，近期有日志也不把 TOREVIEW 改回 DOING。
            const status = found.kw === "TOREVIEW" && J.STATE_KW[meta.state] === "TOREVIEW" ? "TOREVIEW" : "doing";
            text = this.autoLine(text, rec, x, status).text;
            rec.status = "doing";
            delete rec.parkedAt; delete rec.autoPaused; delete rec.autoKw; delete rec.doneHint;
            if (!this.rules().showTimeRange) clocks.add(rec.key);
          } else if (!manualState && doneReview && !(rec.hold && Date.now() < rec.hold) && (cur === "doing" || rec.fresh || reactivated || rec.autoKw === "PAUSED" || rec.autoKw === "TOREVIEW")) {
            const changed = !found || found.kw !== "TOREVIEW";
            text = this.autoLine(text, rec, x, "TOREVIEW").text;
            rec.status = "paused"; rec.autoPaused = true; rec.autoKw = "TOREVIEW"; rec.parkedAt = last; delete rec.fresh;
            if (changed) {
              clocks.add(rec.key);
              report.changes.push(t("{kw}：{name}（{min}m）", { kw: "TOREVIEW", name: rec.label, min: x.min }));
            }
          } else if (!manualState && !active && (cur === "doing" || rec.fresh || reactivated) && !(rec.hold && Date.now() < rec.hold)) {
            text = this.autoLine(text, rec, x, "paused").text;
            rec.status = "paused"; rec.autoPaused = true; rec.autoKw = "PAUSED"; rec.parkedAt = last; delete rec.fresh;
            clocks.add(rec.key);
            digest.paused.push(`${name}（${x.min}m）`);
            report.changes.push(t("PAUSED：{name}（{min}m）", { name: rec.label, min: x.min }));
          } else if (!manualState && !active && cur === "paused") {
            text = this.autoLine(text, rec, x, "paused").text;
          }
          if (a && !active && a.done && !rec.doneHint) {
            rec.doneHint = true;
            digest.done.push(`${name}（${x.min}m）`);
            if (rec.autoKw !== "TOREVIEW") report.changes.push(t("看着做完了：{name}", { name: rec.label }));
          }
          const first = seen[x.sid] == null;
          const rounds = trackedRounds(rawRounds, { first, since: todayStart, max: this.cfg.autoLogFirstRounds })
            .filter((r) => !rec.sinceMs || !r.at || r.at > rec.sinceMs);
          const mainRounds = rounds.filter((r) => !r.isBtw);
          const sideBtw = buildSessionBtwList(this.p, x.sid, { settledOnly: true, sinceMs: rec.sinceMs || 0 });
          if (first) seen[x.sid] = Date.now();
          const lastMain = mainRounds.at(-1);
          const effectiveLastText = (rounds.at(-1)?.isBtw ? (lastMain?.said || "") : meta.lastText) || "";
          const lastAsk = lastMain?.ask || x.text || meta.title || "";
          const kind = (a && a.kind) || J.conclusionKind(lastAsk, effectiveLastText);
          const rawSummary = (a && a.summary) || (effectiveLastText && (meta.state === "wait" || meta.state === "quiet" || !active) ? fallbackConclusion({ ask: lastAsk, said: effectiveLastText, kind, cfg: this.cfg }).result : "");
          if (a && a.summary && mainRounds.length) mainRounds[mainRounds.length - 1].summary = a.summary;
          const pendingTodos = (a && !active && Array.isArray(a.todos) && !rec.todosAdded) ? a.todos : [];
          const taskTodo = x.agent === "claude" && (!active || meta.state === "wait" || meta.state === "quiet") ? (meta.todo || null) : null;
          if ((this.cfg.autoLogGranularity !== "paused" || !active || arch.has(x.sid)) && (rawSummary || pendingTodos.length || mainRounds.length > 1 || sideBtw.length > 0 || taskTodo)) {
            const synced = J.syncSessionEntry(text, {
              granularity: this.cfg.autoLogGranularity,
              compact: this.cfg.autoLogSummaries?.[day]?.[x.sid],
              detail: this.cfg.autoLogDetail,
              detailHistory: this.cfg.autoLogDetailHistory,
              sid: x.sid, agent: x.agent,
              blockId: rec.blockId || "",
              key: rec.key,
              said: rawSummary,
              rounds: (!active || meta.state === "wait" || meta.state === "quiet") ? mainRounds : mainRounds.slice(0, -1),
              sideBtw,
              todos: pendingTodos,
              taskTodo,
              codeMax: Number(this.cfg.conclusionMaxCode) || 90,
              qaMax: Number(this.cfg.conclusionMaxQA) || 200,
              ensureId: true,
              keepIds: this.crossDayKeepIds(day),
            });
            text = synced.text;
            if (synced.blockId) rec.blockId = synced.blockId;
            if (pendingTodos.length) {
              for (const todo of pendingTodos) { digest.todo.push(todo); report.changes.push(t("待拍板（挂在 {name} 下）：{text}", { name, text: todo })); }
              rec.todosAdded = true;
            }
          }
          rec.lastMin = last;
          rec.lastAtMs = meta.lastAt || 0;
          rec.lastRounds = rawRounds.length;
        }
        const byKey = new Map(), who = new Map(), toks = new Map(), sids = new Map(), blockIds = new Map();
        for (const x of list) {
          const rec = st[x.sid];
          if (!rec || rec.skip || rec.gone || !rec.key) continue;
          if (rec.blockId && !blockIds.has(rec.key)) blockIds.set(rec.key, rec.blockId);
          toks.set(rec.key, (toks.get(rec.key) || 0) + (x.out || 0) + (x.fresh || 0));
          (sids.get(rec.key) || sids.set(rec.key, []).get(rec.key)).push(x.sid);
          (byKey.get(rec.key) || byKey.set(rec.key, []).get(rec.key)).push(...x.segs);
          (who.get(rec.key) || who.set(rec.key, new Set()).get(rec.key)).add(agentName(x.agent));
        }
        const merged = new Map();
        for (const [k, segs] of byKey) merged.set(k, unionSegs([...(work[k] || []).filter((s) => s[1] != null), ...segs]));
        const keepIds = this.crossDayKeepIds(day);
        for (const k of clocks) if (merged.has(k)) text = this.autoClock(text, k, merged.get(k), [...who.get(k)].join(" / "), toks.get(k) || 0, (sids.get(k) || []).filter(Boolean).length === 1 ? (sids.get(k) || []).filter(Boolean)[0] : "", blockIds.get(k) || "", keepIds);
        text = orderMorningSleep(this.p, J.cleanCompletedIdentifiers(J.clocksLast(text), new Set(), keepIds));
        if (day === todayDay) report.diff = J.diffLines(base, text);
        if (dry) { this.cfg.autoLogState[day] = JSON.parse(snap); return; }
        if (!(await this.write(file, base, text, { keepIds }))) {
          this.cfg.autoLogState[day] = JSON.parse(snap);
          if (day === todayDay) report.error = t("日记正在被改，这一轮没写");
          return;
        }
        for (const [k, segs] of merged) work[k] = segs;
        if (text !== base) report.updated = true;
        if (notify && this.cfg.autoLogNotify !== false && day === todayDay) this.digest(digest, idle, file);
      });
      return day !== todayDay || report.error !== t("日记正在被改，这一轮没写");
    } catch (e) {
      if (snap && day) this.cfg.autoLogState[day] = JSON.parse(snap);
      throw e;
    }
  }

  crossDayKeepIds(day) {
    const keep = new Set();
    for (const rec of Object.values(this.cfg.autoLogState?.[day] || {})) {
      if ((rec?.crossDayLinked || rec?.projectMirrored) && rec.blockId) keep.add(rec.blockId);
    }
    for (const job of Object.values(this.p.jobs || {})) {
      if (job?.mirrored && job.blockId) keep.add(job.blockId);
    }
    return keep.size ? keep : null;
  }

  async syncProjectNoteMirrors(day, journalFile, { filterProject = "" } = {}) {
    if (!journalFile || (!filterProject && this.cfg.projectNoteAutoLink !== true) || this.cfg.journalAutoWrite === false) return 0;
    const st = this.cfg.autoLogState?.[day] || {};
    const jobBySid = new Map();
    for (const job of Object.values(this.p.jobs || {})) {
      if (job?.sessionId && !jobBySid.has(job.sessionId)) jobBySid.set(job.sessionId, job);
    }
    let added = 0;
    for (const [sid, rec] of Object.entries(st)) {
      const isJournalBound = Boolean(rec?.bound && !rec?.noteDispatch);
      if (!rec || (rec.skip && !isJournalBound) || rec.gone || !rec.blockId) continue;
      if (!filterProject && rec.projectMirrored) continue;
      if (this.isSubagent(sid) || this.isSideQuestion(sid)) continue;
      if (this.cfg.noteDispatchJournal !== true && this.cfg.noteDispatchSessions?.[sid]) continue;
      const meta = this.usage?.meta?.get?.(sid) || {};
      const job = jobBySid.get(sid);
      const cwd = meta.cwd || job?.cwd || "";
      const project = rec.proj || job?.project || "";
      const dest = resolveRegisteredProjectNote(this.p.app, this.cfg, {
        cwd,
        project,
        excludePath: journalFile.path,
      });
      if (!dest) continue;
      if (filterProject) {
        const regName = projectNameForFolder(this.cfg, cwd) || project || "";
        if (regName.toLowerCase() !== String(filterProject).trim().toLowerCase()) continue;
      }
      let blocked = false;
      let changed = false;
      await updateNote(this.p, dest.path, (text) => {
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

  async syncProjectNoteMirrorsFor(projectName = "", cwd = "") {
    const day = this.dayKey();
    const file = this.journalFile(day);
    if (!file) return 0;
    const targetName = String(projectName || projectNameForFolder(this.cfg, cwd) || "").trim();
    const added = await this.syncProjectNoteMirrors(day, file, { filterProject: targetName });
    if (added > 0) {
      if (typeof this.p.saveRuntimeState === "function") await this.p.saveRuntimeState(["autoLogState"]);
      else await this.p.saveSettings?.();
    }
    return added;
  }

  async ensureOriginAnchor(originFile, originRec, sid, originTextCache = null) {
    let originText = originTextCache?.get(originFile.path);
    if (originText == null) {
      originText = await this.read(originFile);
      originTextCache?.set(originFile.path, originText);
    }
    const found = originRec
      ? J.findTask(originText, originRec.key, originRec.blockId || "", sid)
      : J.findSessionTask(originText, sid);
    if (!found) return null;
    let blockId = found.blockId || "";
    if (!blockId) {
      await serializeNote(this.p, originFile.path, async () => {
        const curText = await this.read(originFile);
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
        if (await this.write(originFile, curText, nextOrigin, { cleanup: false })) {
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

  // 跨天续聊时在当天日记补一条轻量引用，指向起始日条目，既留痕迹又不复制整块任务。
  async syncCrossDayRefs(day, file, crossByOrigin, todaySummaryList = [], report = { changes: [] }) {
    if (!file) return;
    const todayStart = startOfDay(Date.now(), this.cfg);
    const background = new Set(Object.values(this.p.jobs || {}).filter((job) => job.destination === "background").map((job) => job.sessionId));
    const refs = [];
    const originTextCache = new Map();
    const buildRounds = (sid) => {
      const meta = this.usage?.meta?.get?.(sid) || {};
      const rawRounds = Array.isArray(meta.rounds) ? meta.rounds : [];
      const nums = rawRounds
        .map((r, idx) => (r && ((r.at && r.at >= todayStart) || (r.doneAt && r.doneAt >= todayStart)) ? (Number(r.n) || idx + 1) : 0))
        .filter((n) => n > 0);
      return nums.length ? { from: Math.min(...nums), to: Math.max(...nums) } : null;
    };
    const seenShorts = new Set();
    for (const [originDay, crossList] of crossByOrigin || []) {
      const originFile = this.journalFile(originDay);
      if (!originFile) continue;
      for (const xToday of crossList) {
        if (!xToday?.segs?.length) continue;
        const allowNoteDispatchBg = this.cfg.noteDispatchJournal === true && Boolean(this.cfg.noteDispatchSessions?.[xToday.sid]);
        if (!this.agentOn(xToday.agent) || (background.has(xToday.sid) && !allowNoteDispatchBg)) continue;
        if (isDelegatedSession(this.usage, xToday.sid, xToday.agent)) continue;
        if (this.cfg.noteDispatchJournal !== true && this.cfg.noteDispatchSessions?.[xToday.sid]) continue;
        if (this.isSubagent(xToday.sid) || this.isSideQuestion(xToday.sid)) continue;
        const originRec = this.cfg.autoLogState?.[originDay]?.[xToday.sid];
        if (originRec?.skip || originRec?.gone) continue;
        const ensured = await this.ensureOriginAnchor(originFile, originRec, xToday.sid, originTextCache);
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
    // 补自愈当天已存在但起始日任务已归档/脱离 crossByOrigin 的未手改续聊引用（确保原任务保留持久块号以便跳转）
    const curTodayText = await this.read(file);
    if (curTodayText.includes("<!-- ad-cont:")) {
      const byShort = new Map();
      for (const d of Object.keys(this.cfg.autoLogState || {}).sort()) {
        if (d === day) continue;
        for (const [sid, rec] of Object.entries(this.cfg.autoLogState[d] || {})) {
          if (!rec || rec.skip || rec.gone) continue;
          const sh = J.shortSessionId(sid);
          if (!seenShorts.has(sh)) byShort.set(sh, { originDay: d, sid, rec });
        }
      }
      const sumBySid = new Map((todaySummaryList || []).map((s) => [s.sid, s]));
      for (const m of curTodayText.matchAll(/<!-- ad-cont:([A-Za-z0-9_-]+):[a-f0-9]+ -->/g)) {
        const hit = byShort.get(m[1]);
        if (!hit || seenShorts.has(m[1])) continue;
        seenShorts.add(m[1]);
        const originFile = this.journalFile(hit.originDay);
        if (!originFile) continue;
        const ensured = await this.ensureOriginAnchor(originFile, hit.rec, hit.sid, originTextCache);
        if (!ensured) continue;
        const sumEntry = sumBySid.get(hit.sid);
        const meta = this.usage?.meta?.get?.(hit.sid) || {};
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
    await serializeNote(this.p, file.path, async () => {
      const base = await this.read(file);
      const linked = J.linkMap(base);
      let text = base;
      const insertedTargets = [];
      for (const ref of refs) {
        if (!ref.existingOnly && (linked.has(ref.sid) || J.findSessionTask(text, ref.sid))) continue;
        const up = J.upsertCrossDayRef(text, ref.sid, ref.line, ref.existingOnly ? null : (t, blk) => this.placeBlock(t, blk));
        if (up.changed) text = up.text;
        if (up.inserted) insertedTargets.push(ref.target);
      }
      if (text !== base && await this.write(file, base, text)) {
        report.updated = true;
        for (const target of insertedTargets) report.changes.push(t("跨天续聊引用：{target}", { target }));
      }
    });
  }

  // 前几天记下、还挂着的行：会话归档了（或 Grok Bot 长时间无新对话），就在它当天的日记里补成 DONE。
  // 同一任务的会话全部归档才完成；日记正好被改过就跳过这一天。
  async archivePast(arch, today) {
    const grokDone = this.grokDoneMinutes();
    if (!arch.size && !grokDone) return [];
    const out = [];
    for (const day of Object.keys(this.cfg.autoLogState || {})) {
      if (day === today) continue;
      const file = this.journalFile(day);
      if (!file) continue;
      const st = this.cfg.autoLogState[day] || {};
      const list = (this.usage.summary(day) || {}).list || [];
      const grokIdleDone = (sid, r) => {
        if (!getAgentCapability(r.agent).idleDoneTimeoutSetting || !grokDone) return false;
        const x = list.find((s) => s.sid === sid && s.segs && s.segs.length);
        const lastMin = x ? x.segs[x.segs.length - 1][1] : 0;
        const lastMs = startOfDay(new Date(String(day).replace(/^(\d{4})\D(\d{2})\D(\d{2})$/, "$1-$2-$3") + "T12:00:00").getTime(), this.cfg) + lastMin * 60000;
        return (Date.now() - lastMs) >= grokDone * 60000;
      };
      const hits = Object.entries(st).filter(([sid, r]) => r.key && !r.skip && !r.gone && r.status !== "done" && ((arch.has(sid) && this.allArchived(st, sid, r, arch)) || grokIdleDone(sid, r)));
      if (!hits.length) continue;
      const base = await this.read(file);
      let text = base;
      const before = new Map(hits.map(([sid, rec]) => [sid, { ...rec }]));
      for (const [sid, rec] of hits) {
        const found = J.findTask(text, rec.key, rec.blockId || "", sid);
        if (!found) { rec.gone = true; continue; }
        if (J.isManualTaskState(this.cfg, text.split("\n")[found.line], rec.blockId)) continue;
        if (!this.linkedSessionsArchived(text, found.line, arch)) continue;
        const byArchive = arch.has(sid) && this.allArchived(st, sid, rec, arch);
        const meta = this.usage.meta.get(sid) || null;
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
        text = this.autoLine(text, rec, x || { sid, agent: rec.agent }, "done").text;
        if (x) text = this.autoClock(text, rec.key, x.segs, agentName(x.agent), (x.out || 0) + (x.fresh || 0), x.sid, rec.blockId || "");
        const lastMin = x ? x.segs[x.segs.length - 1][1] : undefined;
        J.markRecordDone(rec, { archived: byArchive, doneAtMin: lastMin, meta });
        out.push(rec.label);
      }
      if (text !== base && !(await this.write(file, base, text, { keepIds: this.crossDayKeepIds(day) }))) {
        // 那一天的日记正在被改：这一轮跳过，状态改回去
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

  digest(d, idle, _file) {
    const sec = (head, list) => (list.length ? t("**{head}（{n} 件）**", { head, n: list.length }) + "\n" + list.map((s) => "· " + s).join("\n") : "");
    const parts = [
      sec(t("▶ 在做"), d.doing),
      sec(t("⏸ {min} 分钟没动，先暂停了", { min: idle }), d.paused),
      sec(t("📦 会话归档了，记成做完"), d.archived),
      sec(t("✅ 长时间无新对话，记成做完"), d.idleDone),
      sec(t("✅ 看着像是做完了，要标 DONE 自己改一下"), d.done),
      sec(t("📌 记了要你做的"), d.todo),
    ].filter(Boolean);
    if (!parts.length) return;
    new Notice(t("🤖 整理了日记") + "\n" + parts.join("\n\n"), 9000);
  }

  // 手动整理：一轮最多问 autoLogBatch 个，接着问到问完
  async logNow({ notify = true } = {}) {
    const changes = [];
    let error = "", updated = false;
    for (let round = 0; round < 5; round++) {
      const r = await this.run({ fallback: true, manual: true, notify });
      updated ||= Boolean(r.updated);
      changes.push(...r.changes);
      error = r.error || "";
      if (error || r.asked < this.batch) break;
    }
    this._at = Date.now();
    const msg = error && !changes.length ? t("没整理成：{error}", { error })
      : changes.length ? t("整理进日记了：") + "\n" + changes.join("\n") + (error ? "\n" + t("（模型没问到，新会话先用它自己的标题记的：{error}）", { error }) : "")
      : t("没有要改的：会话都已经记过了，或者还太短（不到 {min} 分钟）", { min: this.minMinutes });
    if (notify) new Notice(msg, 9000);
    this.p.refreshUI();
    return { changes, error, updated };
  }

  // 每分钟看一眼：启动后先等 autoLogStartDelay 分钟整理一次，之后每 autoLogEvery 分钟一次
  tick() {
    if (!this.cfg.autoLog || this.cfg.journalAutoWrite === false || this.p._manualRescan) return;
    const wait = this._at ? Math.max(5, num(this.cfg.autoLogEvery, 20)) : Math.max(1, num(this.cfg.autoLogStartDelay, 1));
    if (Date.now() - (this._at || this._born) < wait * 60e3) return;
    this._at = Date.now();
    const fallback = this.cfg.autoLogFallback !== false;
    this.p.scanNow(false).catch(() => {}).then(() => this.run({ fallback }).catch((e) => console.error("[agent-deck] autolog", e)));
  }
}
