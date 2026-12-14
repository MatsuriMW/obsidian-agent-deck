// Agent Deck — the delegate button that lives on the task line.
//
// A CodeMirror widget at the end of a bound/delegated line. While a delegation is
// running the button itself becomes the progress surface: a liquid fill plus an
// elapsed clock and a cancel control. Bound sessions get a compact status pill.
//
// Drag and drop between the note and the panel also lives here:
//   · a session card dropped on a line binds it (🔗 child) or starts a new item there;
//     the target line is highlighted while dragging, with what will happen;
//   · the paragraph under the cursor gets a small arrow: click sends it (a list item goes
//     with its children, a plain paragraph goes alone) to the primary agent after a confirm,
//     double-click or ⌘-click picks the agent, drag it onto an agent card to delegate.

import { Decoration, WidgetType, ViewPlugin, EditorView } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";
import { refreshEffect, dispatchRefresh } from "./editor-refresh.js";
import * as J from "./journal.js";
import { hasCrossDayRefMarker } from "./outline.js";
import { agentIcon, setLucide } from "./icons.js";
import { lattice } from "./lattice.js";
import { aiRecordDisplayExtension } from "./record-display.js";
import { taskBoardExtension } from "./fractal-board.js";
import { activeJob, executionStatus, agentDropMeta } from "./workflow.js";
import { ANSWER_RE, QUESTION_RE, latestWrittenAnswer, openQuestionAtLine } from "./thread-replies.js";
import { owningSessionTask } from "./delegation-payload.js";
import { AGENTS, fmtDur, fmtTok, truncate } from "./constants.js";
import { isPrimaryMod } from "./host-bridge.js";
import { formatTaskMetricsTooltip } from "./task-metrics.js";
import { t as tr } from "./i18n.js";
import { RESULT_LINE_RE, SUB_LINE_RE, TOK_BLOCK_MAX } from "./external-state.js";
import { bindConnectedInterval } from "./runtime-guard.js";
import {
  SESSION_MIME,
  ITEM_MIME,
  setDrop,
  dropField,
  dndHandlers,
  GripWidget,
} from "./editor-drag-bridge.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

export { SESSION_MIME, ITEM_MIME, setDrop, dropField, refreshEffect, dispatchRefresh };

export function idlePillMetaText(agent, modelName = "") {
  return modelName || (AGENTS[agent]?.short || agent);
}

function sigFor(x) {
  if (!x) return "none";
  const s = x.session;
  const td = s && s.todo;
  return [x.kind, x.job && x.job.id, x.job && x.job.state, s && s.sid, s && s.state, s && s.step, s && s.turns, s && s.tokens, td && `${td.done}/${td.total}:${td.cur || ""}`, x.todo && `${x.todo.done}/${x.todo.total}`].join("|");
}

function appendPillFollowUp(right, p, { session, job, path, line }) {
  const targetSession = session || (job?.sessionId ? { ...job, sid: job.sessionId } : null);
  const delegation = resolveKernelContext(p).delegation;
  if (!targetSession || typeof delegation?.canContinueSession !== "function" || !delegation.canContinueSession(targetSession)) return;
  const replyBtn = document.createElement("span");
  replyBtn.className = "ad-pill__reply";
  replyBtn.setAttribute("role", "button");
  replyBtn.setAttribute("tabindex", "0");
  replyBtn.textContent = tr("继续追问");
  replyBtn.title = tr("继续对话（追问）");
  const trigger = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (delegation.openFollowUp) delegation.openFollowUp(targetSession, { path, line, title: job?.name || session?.title || "" });
    else p.taskActions?.(path, line, e);
  };
  replyBtn.addEventListener("mousedown", (e) => { if (e.button === 0) trigger(e); });
  replyBtn.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") trigger(e); });
  right.appendChild(replyBtn);
}

class PillWidget extends WidgetType {
  constructor(plugin, path, line, info) {
    super();
    this.plugin = plugin;
    this.path = path;
    this.line = line;
    this.info = info;
    this.sig = sigFor(info);
  }
  eq(other) { return other.path === this.path && other.line === this.line && other.sig === this.sig; }
  toDOM(_view) {
    const p = this.plugin;
    const info = this.info;
    const el = document.createElement("span");
    const background = info.job?.destination === "background";
    el.className = background ? `ad-background-progress ad-background-progress--${info.kind}` : `ad-pill ad-pill--${info.kind}`;
    el.setAttribute("contenteditable", "false");
    el.dataset.line = String(this.line);
    const job = info.job;
    const session = info.session;
    const agent = (job && job.agent) || (session && session.agent) || p.defaultTarget();
    const a = AGENTS[agent] || AGENTS.claude;
    el.style.setProperty("--ad-agent", a.color);
    el.style.setProperty("--ad-agent-soft", a.soft);

    const fill = document.createElement("span");
    fill.className = "ad-pill__fill";
    el.appendChild(fill);
    const wave = document.createElement("span");
    wave.className = "ad-pill__wave";
    el.appendChild(wave);

    const glyph = document.createElement("span");
    glyph.className = "ad-pill__glyph";
    agentIcon(glyph, agent);
    el.appendChild(glyph);

    const label = document.createElement("span");
    label.className = "ad-pill__label";
    el.appendChild(label);

    const meta = document.createElement("span");
    meta.className = "ad-pill__meta";
    el.appendChild(meta);

    const right = document.createElement("span");
    right.className = "ad-pill__right";
    el.appendChild(right);

    const modelName = (job && p.modelLabel(job.model)) || (session && p.modelLabel(session.model)) || "";
    const progText = p.sessionProgressText ? p.sessionProgressText(session, job) : "";
    if (info.kind === "idle") {
      label.textContent = tr("委派");
      meta.textContent = idlePillMetaText(agent, modelName);
      const chev = document.createElement("span");
      chev.className = "ad-pill__chev";
      setLucide(chev, "chevron-down");
      chev.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); p.openDelegateModal(this.path, this.line); });
      right.appendChild(chev);
    } else if (info.kind === "running" || info.kind === "starting") {
      label.textContent = executionStatus(job) || (info.kind === "starting" ? tr("正在建立会话") : tr("正在执行"));
      // 等待态：Agent 图标换成点阵，准备中绕圈、委派中蛇形走，两段一眼能分开
      glyph.textContent = "";
      lattice(glyph, info.kind === "starting" ? "orbit" : "snake");
      const start = (job && job.startedAt) || (session && session.lastAt) || Date.now();
      const tick = () => {
        const dur = fmtDur(Math.max(0, Date.now() - start));
        const step = (session && session.step) || (job && job.step) || "";
        const extra = [progText, step ? truncate(step, 20) : ""].filter(Boolean).join(" · ");
        meta.textContent = extra ? `${extra} · ${dur}` : dur;
      };
      tick();
      bindConnectedInterval(el, "_adTimer", tick, 1000);
      if (job) {
        const cancel = document.createElement("span");
        cancel.className = "ad-pill__cancel";
        setLucide(cancel, "x");
        cancel.title = tr("取消");
        cancel.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); p.cancelJob(job && job.id); });
        right.appendChild(cancel);
      }
      const progress = p.jobProgress(job, session);
      if (job?.destination === "background") {
        el.setAttribute("role", "progressbar");
        el.setAttribute("aria-label", label.textContent);
      }
      if (job?.destination !== "background" && progress && progress.total) {
        el.style.setProperty("--ad-p", `${Math.round(progress.done / progress.total * 100)}%`);
        el.classList.add("is-determinate");
      }
    } else if (info.kind === "waiting" || info.kind === "needs-approval") {
      label.textContent = info.kind === "needs-approval" ? tr("等你允许") : tr("等你");
      meta.textContent = progText || idlePillMetaText(agent, modelName);
      el.classList.add("is-pulse");
      if (info.kind === "waiting") appendPillFollowUp(right, p, { session, job, path: this.path, line: this.line });
    } else if (info.kind === "done") {
      label.textContent = tr("本轮结束");
      const resText = job && job.result ? truncate(job.result, 28) : (session && session.lastText ? truncate(J.oneSentenceConclusion(session.lastText, 28), 28) : "");
      const elapsed = job?.endedAt && job?.startedAt ? fmtDur(Math.max(0, job.endedAt - job.startedAt)) : "";
      meta.textContent = [elapsed, progText, resText].filter(Boolean).join(" · ");
      appendPillFollowUp(right, p, { session, job, path: this.path, line: this.line });
      const open = document.createElement("span");
      open.className = "ad-pill__open";
      setLucide(open, "arrow-up-right");
      open.title = tr("继续对话或重新委派");
      open.addEventListener("mousedown", e => { e.preventDefault(); e.stopPropagation(); p.taskActions(this.path, this.line, e); });
      right.appendChild(open);
    } else if (info.kind === "error") {
      label.textContent = tr("出错");
      const elapsed = job?.endedAt && job?.startedAt ? fmtDur(Math.max(0, job.endedAt - job.startedAt)) : "";
      meta.textContent = [elapsed, truncate((job && job.error) || (session && session.err) || "", 30)].filter(Boolean).join(" · ");
      const retry = document.createElement("span");
      retry.className = "ad-pill__open";
      setLucide(retry, "refresh-cw");
      retry.title = tr("重新委派（新会话）");
      retry.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); p.taskActions(this.path, this.line, e); });
      right.appendChild(retry);
    } else {
      label.textContent = tr("会话");
      meta.textContent = [idlePillMetaText(agent, modelName), progText, session && session.step ? truncate(session.step, 24) : ""].filter(Boolean).join(" · ");
    }

    if (session && (session.tokens || session.taskMetrics?.activeMin > 0)) {
      const tok = document.createElement("span");
      tok.className = "ad-pill__tok";
      const icon = tok.appendChild(document.createElement("span"));
      icon.setAttribute("aria-hidden", "true");
      setLucide(icon, "database");
      const tm = session.taskMetrics;
      const labelParts = [];
      if (session.tokens) labelParts.push(fmtTok(session.tokens));
      if (tm?.activeMin > 0 && tm.sessionCount > 1) labelParts.push(fmtDur(tm.activeMin * 60000));
      if (tm?.sessionCount > 1) labelParts.push(`×${tm.sessionCount}`);
      tok.appendChild(document.createTextNode(labelParts.join(" · ")));
      tok.title = formatTaskMetricsTooltip(tm) || (session.tokens ? session.tokens.toLocaleString() + " token" : "");
      right.appendChild(tok);
    }

    el.addEventListener("mousedown", (e) => {
      if (e.target.closest(".ad-pill__cancel, .ad-pill__chev, .ad-pill__open, .ad-pill__reply")) return;
      e.preventDefault();
      e.stopPropagation();
      if (info.kind === "idle") p.delegateAtLine(this.path, this.line).catch((err) => p.notice(String(err.message || err)));
      else if (info.kind === "error") p.taskActions(this.path, this.line, e);
      else p.taskActions(this.path, this.line, e);
    });
    el.title = p.pillTitle(info);
    return el;
  }
  destroy(dom) { if (dom._adTimer) clearInterval(dom._adTimer); }
  ignoreEvent() { return true; }
}

class SendAnswerWidget extends WidgetType {
  constructor(plugin, path, line) {
    super();
    this.plugin = plugin;
    this.path = path;
    this.line = line;
  }
  eq(other) { return other.path === this.path && other.line === this.line; }
  toDOM() {
    const el = document.createElement("span");
    el.classList.add("ad-answer-send");
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.setAttribute("aria-label", tr("发送已写回答并继续"));
    el.title = tr("发送已写回答并继续");
    const ico = el.appendChild(document.createElement("span"));
    ico.classList.add("ad-answer-send__ico");
    ico.setAttribute("aria-hidden", "true");
    setLucide(ico, "send");
    const label = el.appendChild(document.createElement("span"));
    label.classList.add("ad-answer-send__label");
    label.textContent = tr("发送并继续");
    let sending = false;
    const sendNow = () => {
      if (sending) return;
      sending = true;
      el.classList.add("is-busy");
      label.textContent = tr("正在发送…");
      Promise.resolve(resolveKernelContext(this.plugin).delegation.submitWrittenReply(this.path, null, { line: this.line }))
        .finally(() => {
          sending = false;
          el.classList.remove("is-busy");
          label.textContent = tr("发送并继续");
        });
    };
    el.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      sendNow();
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      ev.stopPropagation();
      sendNow();
    });
    return el;
  }
  ignoreEvent() { return true; }
}

class ReplyQuestionWidget extends WidgetType {
  constructor(plugin, path, line) {
    super();
    this.plugin = plugin;
    this.path = path;
    this.line = line;
  }
  eq(other) { return other.path === this.path && other.line === this.line; }
  toDOM() {
    const el = document.createElement("span");
    el.classList.add("ad-answer-send", "ad-question-reply");
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.title = tr("回复这一问并继续下一轮");
    const ico = el.appendChild(document.createElement("span"));
    ico.classList.add("ad-answer-send__ico");
    ico.setAttribute("aria-hidden", "true");
    setLucide(ico, "reply");
    const label = el.appendChild(document.createElement("span"));
    label.classList.add("ad-answer-send__label");
    label.textContent = tr("回复");
    const trigger = () => {
      Promise.resolve(resolveKernelContext(this.plugin).delegation.replyToQuestion?.(this.path, null, { line: this.line })).catch(() => {});
    };
    el.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      trigger();
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      ev.stopPropagation();
      trigger();
    });
    return el;
  }
  ignoreEvent() { return true; }
}

class FollowUpWidget extends WidgetType {
  constructor(plugin, path, line, session, title = "") {
    super();
    this.plugin = plugin;
    this.path = path;
    this.line = line;
    this.session = session;
    this.title = title;
  }
  eq(other) { return other.path === this.path && other.line === this.line && other.session?.sid === this.session?.sid; }
  toDOM() {
    const el = document.createElement("span");
    el.classList.add("ad-answer-send", "ad-followup-btn");
    el.setAttribute("role", "button");
    el.setAttribute("tabindex", "0");
    el.title = tr("发送下一轮追问");
    const ico = el.appendChild(document.createElement("span"));
    ico.classList.add("ad-answer-send__ico");
    ico.setAttribute("aria-hidden", "true");
    setLucide(ico, "corner-down-right");
    const label = el.appendChild(document.createElement("span"));
    label.classList.add("ad-answer-send__label");
    label.textContent = tr("继续追问");
    const trigger = (ev) => {
      const delegation = resolveKernelContext(this.plugin).delegation;
      if (delegation.openFollowUp) delegation.openFollowUp(this.session, { path: this.path, line: this.line, title: this.title });
      else delegation.taskActions?.(this.path, this.line, ev);
    };
    el.addEventListener("mousedown", (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      trigger(ev);
    });
    el.addEventListener("keydown", (ev) => {
      if (ev.key !== "Enter" && ev.key !== " ") return;
      ev.preventDefault();
      ev.stopPropagation();
      trigger(ev);
    });
    return el;
  }
  ignoreEvent() { return true; }
}

const PROG_BAR_WIDTH = 20;

function paintLineProgress(el, info) {
  const doc = el.ownerDocument;
  const win = doc.defaultView || window;
  if (!el._bar) {
    for (const k of ["bar", "pct", "tail", "tok"]) {
      el["_" + k] = doc.createElement("span");
      el["_" + k].className = "ad-prog-" + k;
      el.appendChild(el["_" + k]);
    }
    el._n = 0;
    el._i = 0;
  }
  win.clearInterval(el._timer);
  el._timer = 0;
  el.dataset.mode = info.mode;
  el.dataset.agent = info.agent || "";
  el.dataset.sid = info.sid || "";
  el.dataset.job = info.jobId || "";
  if (info.agent && AGENTS[info.agent]?.color) el.style.setProperty("--ad-prog", AGENTS[info.agent].color);
  else el.style.removeProperty("--ad-prog");
  if (info.continuation) el.dataset.continuation = "1";
  else delete el.dataset.continuation;
  el.classList.toggle("is-linked", !!(info.sid || info.jobId));
  const actionTip = info.sid || info.jobId
    ? "\n" + (info.continuation ? tr("点击打开会话") : tr("点击打开会话 · 右键更多操作"))
    : "";
  el.title = info.tip + actionTip;
  el._tail.textContent = (info.mode === "bar" ? "  " : " ") + info.tail;

  const tok = info.tok || 0;
  const showIcons = info.showTokenIcons !== false;
  const full = showIcons ? Math.min(TOK_BLOCK_MAX, Math.floor(tok / 1e6)) : 0;
  const part = showIcons ? Math.floor((tok % 1e6) / 1e5) : 0;
  const tokKey = `${tok}|${showIcons ? 1 : 0}`;
  if (el._tokKey !== tokKey) {
    el._tokKey = tokKey;
    if (!el._tokNum) {
      el._tokNum = el._tok.appendChild(doc.createElement("span"));
      el._tokRow = el._tok.appendChild(doc.createElement("span"));
      el._tokRow.className = "ad-tok-dbs";
    }
    el._tokNum.textContent = tok ? fmtTok(tok) : "";
    const row = el._tokRow;
    const want = Array.from({ length: full + part }, (_, i) => i < full);
    let keep = 0;
    while (keep < row.childElementCount && keep < want.length && row.children[keep].classList.contains("is-full") === want[keep]) keep++;
    while (row.childElementCount > keep) row.lastElementChild.remove();
    for (let i = keep; i < want.length; i++) {
      const c = row.appendChild(doc.createElement("span"));
      c.className = "ad-tok-db" + (want[i] ? " is-full" : "");
      c.style.setProperty("--ad-db-i", String(i - keep));
      setLucide(c, "database");
    }
  }
  const taskTip = info.taskMetrics ? formatTaskMetricsTooltip(info.taskMetrics) : "";
  el._tok.title = taskTip || (tok ? (showIcons ? tr("{tok} tok：实心的一个 100 万，空心的一个 10 万", { tok: fmtTok(tok) }) : `${fmtTok(tok)} tok`) : "");

  if (info.mode === "bar") {
    const to = Math.max(0, Math.min(PROG_BAR_WIDTH, Math.round(info.pct * PROG_BAR_WIDTH)));
    const show = (n) => {
      el._bar.textContent = "[" + "#".repeat(n) + "-".repeat(PROG_BAR_WIDTH - n) + "]";
      el._pct.textContent = " " + Math.round(n === to ? info.pct * 100 : (n / PROG_BAR_WIDTH) * 100) + "%";
    };
    show(el._n);
    if (el._n !== to) {
      el._timer = win.setInterval(() => {
        if (!el.isConnected) { win.clearInterval(el._timer); return; }
        el._n += el._n < to ? 1 : -1;
        show(el._n);
        if (el._n === to) win.clearInterval(el._timer);
      }, 28);
    }
  } else if (info.mode === "run") {
    const show = () => {
      const a = Array(PROG_BAR_WIDTH).fill(" ");
      for (let k = 0; k < 3; k++) {
        const q = (el._i % (PROG_BAR_WIDTH + 3)) - k;
        if (q >= 0 && q < PROG_BAR_WIDTH) a[q] = "#";
      }
      el._bar.textContent = "[" + a.join("") + "]";
    };
    el._pct.textContent = "";
    show();
    el._timer = win.setInterval(() => {
      if (!el.isConnected) { win.clearInterval(el._timer); return; }
      if (doc.hidden || (doc.body?.classList && !doc.body.classList.contains("is-focused") && typeof doc.hasFocus === "function" && !doc.hasFocus())) return;
      el._i++;
      show();
    }, 110);
  } else {
    el._bar.textContent = "[" + "·".repeat(PROG_BAR_WIDTH) + "]";
    el._pct.textContent = "";
  }
}

class LineProgressWidget extends WidgetType {
  constructor(plugin, path, line, info) {
    super();
    this.plugin = plugin;
    this.path = path;
    this.line = line;
    this.info = info;
    this.sig = JSON.stringify(info);
  }
  eq(other) { return other.path === this.path && other.line === this.line && other.sig === this.sig; }
  toDOM(view) {
    const el = view.dom.ownerDocument.createElement("span");
    el.className = "ad-prog";
    el.setAttribute("aria-hidden", "true");
    el._widget = this;
    el.addEventListener("click", (ev) => {
      const cur = el._widget || this;
      const sid = el.dataset.sid;
      const jobId = el.dataset.job;
      if (!sid && !jobId) return;
      ev.preventDefault();
      ev.stopPropagation();
      if (jobId && resolveKernelContext(cur.plugin).delegation.jobs?.[jobId]) resolveKernelContext(cur.plugin).delegation.openJob(jobId, sid);
      else if (sid) resolveKernelContext(cur.plugin).delegation.openSessionBySid(sid, el.dataset.agent || "claude");
    });
    el.addEventListener("contextmenu", (ev) => {
      const cur = el._widget || this;
      if (cur.info?.continuation) return;
      ev.preventDefault();
      ev.stopPropagation();
      resolveKernelContext(cur.plugin).delegation.taskActions(cur.path, cur.line, ev);
    });
    paintLineProgress(el, this.info);
    return el;
  }
  updateDOM(dom) {
    if (!dom._bar) return false;
    if (Boolean(dom._widget?.info?.continuation) !== Boolean(this.info?.continuation)) return false;
    dom._widget = this;
    paintLineProgress(dom, this.info);
    return true;
  }
  destroy(dom) { (dom.ownerDocument.defaultView || window).clearInterval(dom._timer); }
  ignoreEvent() { return true; }
}

function saidHandlers(plugin) {
  return EditorView.domEventHandlers({
    dblclick(ev, view) {
      const lineEl = ev.target && ev.target.closest && ev.target.closest(".cm-line.ad-said");
      if (!lineEl) return false;
      const doc = view.state.doc;
      const n = doc.lineAt(view.posAtDOM(lineEl)).number;
      const own = J.width(doc.line(n).text);
      for (let i = n - 1; i >= Math.max(1, n - 30); i--) {
        const lineText = doc.line(i).text;
        const w = J.width(lineText);
        const k = w === own ? J.parseLink(lineText) : null;
        if (k && k.sid) {
          ev.preventDefault();
          resolveKernelContext(plugin).delegation.openSession(k.agent || "claude", k.sid);
          return true;
        }
        if (w < own && lineText.trim()) break;
      }
      return false;
    },
  });
}

export function buildDecorations(view, plugin, {
  BuilderClass = RangeSetBuilder,
  DecorationClass = Decoration,
  GripClass = GripWidget,
  PillClass = PillWidget,
  AnswerSendClass = SendAnswerWidget,
  QuestionReplyClass = ReplyQuestionWidget,
  FollowUpClass = FollowUpWidget,
} = {}) {
  const builder = new BuilderClass();
  const info = view.state.field(resolveKernelContext(plugin).host.editorInfoField, false);
  const path = info && info.file && info.file.path;
  if (!path || !resolveKernelContext(plugin).host.settings.showEditorPills) return builder.finish();
  const doc = view.state.doc;
  const map = resolveKernelContext(plugin).delegation.lineMap(path, doc);
  const seen = new Set();
  const sel = view.state.selection.main;
  // 委派箭头只放在最近用过的那个编辑器的光标行上：点到侧栏面板里再回来，它还在
  const cursorLine = resolveKernelContext(plugin).ui._lastEditor === view && sel.empty ? doc.lineAt(sel.head).number - 1 : -1;
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      const n = line.number - 1;
      if (!seen.has(n)) {
        seen.add(n);
        const text = line.text;
        const continued = map.progressByRef?.get(n);
        if (continued) {
          const info = line.length < 2000 && resolveKernelContext(plugin).tracking.lineProgressInfo
            ? resolveKernelContext(plugin).tracking.lineProgressInfo(text, map.lines, n, continued, continued.job || null)
            : null;
          if (info) builder.add(line.to, line.to, DecorationClass.widget({
            widget: new LineProgressWidget(plugin, path, n, info), side: 6, block: false,
          }));
          if (line.to >= to) break;
          pos = line.to + 1;
          continue;
        }
        const job = resolveKernelContext(plugin).delegation.jobAtLine(path, n, text);
        const session = map.sessionByParent.get(n) || null;
        // 螺旋日程已接管进度显示时，行尾不重复画 pill。
        if ((session || job?.sessionId) && resolveKernelContext(plugin).delegation.nautilusOwnsLine(text, session || { sid: job.sessionId }, job?.destination !== "background")) { if (line.to >= to) break; pos = line.to + 1; continue; }
        let state = null;
        if (job && ["starting", "running"].includes(job.state)) state = { kind: job.state === "starting" ? "starting" : "running", job };
        else if (job && job.state === "needs-approval") state = { kind: "needs-approval", job, session };
        else if (job && job.state === "done") state = { kind: "done", job, session };
        else if (job && job.state === "error") state = { kind: "error", job, session };
        else if (job && job.state === "cancelled") state = null;
        else if (session) {
          const st = session.state || "idle";
          if (st === "run") state = { kind: "running", job, session };
          else if (st === "needs-approval") state = { kind: "needs-approval", job, session };
          else if (st === "wait" || st === "quiet" || st === "queued") state = { kind: "waiting", job, session };
          else if (st === "error" || st === "limit") state = { kind: "error", job, session };
          else state = { kind: "bound", job, session };
        }
        // A finished task keeps no status pill: 「正在执行」「等你」 under a line
        // that is already marked DONE is only noise.
        const isBgDone = Boolean(job?.destination === "background" && state?.kind === "done");
        if (isBgDone) state = null;
        const prog = line.length < 2000 && resolveKernelContext(plugin).tracking.lineProgressInfo ? resolveKernelContext(plugin).tracking.lineProgressInfo(text, map.lines, n, session, job) : null;
        if (!prog && typeof DecorationClass.line === "function" && (RESULT_LINE_RE.test(text) || SUB_LINE_RE.test(text))) {
          builder.add(line.from, line.from, DecorationClass.line({ class: "ad-said" }));
        }
        const isBgJob = state?.job?.destination === "background";
        if (!prog && state && !J.isDoneLine(text) && !isBgJob) {
          const widget = new PillClass(plugin, path, n, state);
          builder.add(line.to, line.to, DecorationClass.widget({ widget, side: 1, block: false }));
        }
        let showAnswerSend = false;
        const delegation = resolveKernelContext(plugin).delegation;
        if (
          Array.isArray(map?.lines)
          && ANSWER_RE.test(text)
          && typeof delegation?.sessionsAtTask === "function"
          && typeof delegation?.canContinueSession === "function"
        ) {
          const owned = owningSessionTask(plugin, path, map.lines, n);
          if (owned?.sessions?.length) {
            const continuable = owned.sessions.filter((s) => delegation.canContinueSession(s));
            if (continuable.length && continuable.every((s) => !activeJob(s))) {
              const written = latestWrittenAnswer(map.lines, owned.block);
              if (written && written.question && written.line === n && !written.hasResultAfter) {
                showAnswerSend = true;
              }
            }
          }
        }
        if (showAnswerSend) {
          builder.add(line.to, line.to, DecorationClass.widget({ widget: new AnswerSendClass(plugin, path, n), side: 1, block: false }));
        }
        let showQuestionReply = false;
        if (
          !showAnswerSend
          && Array.isArray(map?.lines)
          && QUESTION_RE.test(text)
          && typeof delegation?.sessionsAtTask === "function"
        ) {
          const ownedQ = owningSessionTask(plugin, path, map.lines, n, { includeRecords: true });
          if (ownedQ?.sessions?.length && !J.isDoneLine(map.lines[ownedQ.block.start]) && openQuestionAtLine(map.lines, ownedQ.block, n)) {
            showQuestionReply = true;
          }
        }
        if (showQuestionReply) {
          builder.add(line.to, line.to, DecorationClass.widget({ widget: new QuestionReplyClass(plugin, path, n), side: 1, block: false }));
        }
        let showFollowUp = false;
        const followTarget = session || (job?.sessionId ? { ...job, sid: job.sessionId } : null);
        if (
          n === cursorLine
          && !showAnswerSend
          && !showQuestionReply
          && isBgDone
          && !J.isDoneLine(text)
          && followTarget
          && typeof delegation?.canContinueSession === "function"
          && delegation.canContinueSession(followTarget)
        ) {
          showFollowUp = true;
          builder.add(line.to, line.to, DecorationClass.widget({
            widget: new FollowUpClass(plugin, path, n, followTarget, job?.name || session?.title || ""),
            side: 1,
            block: false,
          }));
        }
        // 光标所在的段落都出委派箭头：任务行、AI 记录行（💬 / ⏱ / 🔗 回传日志）、普通段落一视同仁，
        // 顶层的 AI 记录父行也照给。RangeSetBuilder 要求按 from/side 递增加入：行尾小图标与折叠/视图切换按钮（side 1..4）
        // 紧跟标题文字同行显示，全宽进度条或后台进度块置于最后（side: 6）单独换落下一行，避免把标题小箭头挤到下一行。
        if (n === cursorLine && !showAnswerSend && !showQuestionReply && !showFollowUp && resolveKernelContext(plugin).host.settings.dragGrip !== false && text.trim() && !/^\s*<!--/.test(text) && !hasCrossDayRefMarker(text)) {
          builder.add(line.to, line.to, DecorationClass.widget({ widget: new GripClass(plugin, path, n, text), side: 1, block: false }));
        }
        if (prog) {
          builder.add(line.to, line.to, DecorationClass.widget({ widget: new LineProgressWidget(plugin, path, n, prog), side: 6, block: false }));
        } else if (state && !J.isDoneLine(text) && isBgJob) {
          const widget = new PillClass(plugin, path, n, state);
          builder.add(line.to, line.to, DecorationClass.widget({ widget, side: 6, block: false }));
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const SIMPLE_BULLET_RE = /^\s*(?:[-*+]|\d+[.)])\s/;

function cursorLineOf(view, plugin) {
  const sel = view.state.selection.main;
  return resolveKernelContext(plugin).ui._lastEditor === view && sel.empty ? view.state.doc.lineAt(sel.head).number - 1 : -1;
}

function lineHasGripTarget(doc, lineZero) {
  if (lineZero < 0 || lineZero >= doc.lines) return false;
  const text = doc.line(lineZero + 1).text;
  return Boolean(text.trim()) && !/^\s*<!--/.test(text) && !hasCrossDayRefMarker(text);
}

export function createEditorExtension(plugin) {
  const pluginClass = class {
    constructor(view) {
      if (view.hasFocus) resolveKernelContext(plugin).ui._lastEditor = view;
      this._cursorLine = cursorLineOf(view, plugin);
      this.decorations = buildDecorations(view, plugin);
    }
    update(update) {
      if (update.focusChanged && update.view.hasFocus && resolveKernelContext(plugin).ui._lastEditor !== update.view) {
        const prev = resolveKernelContext(plugin).ui._lastEditor;
        resolveKernelContext(plugin).ui._lastEditor = update.view;
        if (prev && prev !== update.view) { try { prev.dispatch({ effects: refreshEffect.of(null) }); } catch { /* closed */ } }
      }
      const refresh = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)));
      if (update.docChanged || update.viewportChanged || update.focusChanged || refresh) {
        this._cursorLine = cursorLineOf(update.view, plugin);
        this.decorations = buildDecorations(update.view, plugin);
        return;
      }
      if (update.selectionSet) {
        const nextLine = cursorLineOf(update.view, plugin);
        const prevLine = this._cursorLine;
        this._cursorLine = nextLine;
        if (nextLine === prevLine || resolveKernelContext(plugin).host.settings.dragGrip === false) return;
        const doc = update.view.state.doc;
        if (!lineHasGripTarget(doc, prevLine) && !lineHasGripTarget(doc, nextLine)) return;
        this.decorations = buildDecorations(update.view, plugin);
      }
    }
  };
  if (typeof resolveKernelContext(plugin).host?.register === "function" && !resolveKernelContext(plugin).ui._listDragBridgeInstalled) {
    resolveKernelContext(plugin).ui._listDragBridgeInstalled = true;
    const off = installListDragBridge(plugin);
    if (typeof off === "function") resolveKernelContext(plugin).host.register(() => {
      off();
      resolveKernelContext(plugin).ui._listDragBridgeInstalled = false;
    });
  }
  return [ViewPlugin.fromClass(pluginClass, { decorations: (v) => v.decorations }), dropField, dndHandlers(plugin), saidHandlers(plugin), aiRecordDisplayExtension(plugin, refreshEffect), taskBoardExtension(plugin, refreshEffect)];
}

export function resolveListItemFromElement(lineEl, plugin, findView = EditorView.findFromDOM) {
  if (!lineEl) return null;
  const cmEl = lineEl.closest?.(".cm-editor");
  const view = cmEl ? findView?.(cmEl) : null;
  if (!view?.state?.doc || typeof view.posAtDOM !== "function") return null;
  const info = view.state.field?.(resolveKernelContext(plugin).host.editorInfoField, false);
  const path = info?.file?.path;
  if (!path) return null;
  let pos = null;
  try { pos = view.posAtDOM(lineEl, 0); } catch { pos = null; }
  if (pos == null) return null;
  const docLine = view.state.doc.lineAt(pos);
  if (!docLine || !SIMPLE_BULLET_RE.test(docLine.text)) return null;
  return { path, line: docLine.number - 1, lineText: docLine.text, view };
}

// 列表块直接拖到侧栏 Agents 看板：
// 1. 装了 bullet 插件时，它用 mousedown/mousemove/mouseup 接管了列表符号拖拽并给 body 加 .bullet-plugin-dragging；
// 2. 未装 bullet 插件时，直接从原生 .cm-formatting-list / .list-bullet 拖出编辑器进入 .ad-view。
export function installListDragBridge(plugin, {
  doc = globalThis.document,
  win = globalThis.window,
  resolveDropMeta = (id, metaKey) => agentDropMeta(plugin, id, metaKey),
  findView = EditorView.findFromDOM,
} = {}) {
  if (!doc?.addEventListener) return () => {};
  let candidate = null;
  let active = null;
  let hoveredCard = null;
  let hoveredMetaKey = null;
  let lastPoint = null;
  let syncingBullet = false;

  const restoreCard = (el) => {
    if (!el) return;
    el.classList?.remove?.("is-drop", "is-cli", "is-drop-blocked");
    if (el.dataset && Object.prototype.hasOwnProperty.call(el.dataset, "adPrevHint")) {
      el.setAttribute?.("data-drop-hint", el.dataset.adPrevHint);
      delete el.dataset.adPrevHint;
    }
  };

  const dropMetaFor = (card, metaKey) => {
    const id = card.dataset?.agent || "";
    return resolveDropMeta
      ? resolveDropMeta(id, metaKey)
      : { delegable: !card.classList?.contains?.("is-no-drop"), cli: false, hint: "" };
  };

  const isBindableSessionCard = (card) => Boolean(
    card?.dataset?.sid && card.dataset.pending !== "1" && !card.classList?.contains?.("is-no-drop"),
  );

  const flushPendingViews = () => {
    if (doc.body?.classList?.contains?.("ad-dragging-item")) return;
    for (const v of resolveKernelContext(plugin).ui?.views || []) {
      if (v?._pendingRender && typeof v.render === "function") v.render();
    }
  };

  const clearVanillaSelection = (item) => {
    try {
      const sel = item?.view?.state?.selection?.main;
      if (sel && !sel.empty && typeof item.view.dispatch === "function") {
        const lineObj = item.view.state.doc.line(item.line + 1);
        item.view.dispatch({ selection: { anchor: lineObj.from } });
      }
      win?.getSelection?.()?.removeAllRanges?.();
    } catch { /* ignore selection cleanup */ }
  };

  const clearActive = () => {
    restoreCard(hoveredCard);
    hoveredCard = null;
    hoveredMetaKey = null;
    lastPoint = null;
    if (active) {
      active = null;
      doc.body?.classList?.remove?.("ad-dragging-item");
      for (const el of doc.querySelectorAll?.(".ad-agentcard, .ad-sess") || []) restoreCard(el);
      setTimeout(flushPendingViews, 0);
    }
  };

  const updateHover = (x, y, metaKey = false) => {
    lastPoint = { x, y };
    const hit = doc.elementFromPoint?.(x, y);
    const nextCard = hit?.closest?.(".ad-agentcard, .ad-sess") || null;
    if (nextCard === hoveredCard && hoveredMetaKey === metaKey) return;
    if (hoveredCard && hoveredCard !== nextCard) restoreCard(hoveredCard);
    hoveredCard = nextCard;
    hoveredMetaKey = metaKey;
    if (!nextCard) return;
    if (nextCard.classList?.contains?.("ad-agentcard")) {
      const meta = dropMetaFor(nextCard, metaKey);
      if (!meta.delegable) {
        nextCard.classList?.add?.("is-drop-blocked");
      } else {
        if (nextCard.dataset && !Object.prototype.hasOwnProperty.call(nextCard.dataset, "adPrevHint")) {
          nextCard.dataset.adPrevHint = nextCard.getAttribute?.("data-drop-hint") || "";
        }
        nextCard.classList?.add?.("is-drop");
        nextCard.classList?.toggle?.("is-cli", Boolean(meta.cli));
        if (meta.hint) nextCard.setAttribute?.("data-drop-hint", meta.hint);
      }
      return;
    }
    if (nextCard.classList?.contains?.("ad-sess") && isBindableSessionCard(nextCard)) {
      nextCard.classList?.add?.("is-drop");
    }
  };

  const onMouseDown = (e) => {
    if (e.button !== 0) return;
    if (doc.body?.classList?.contains?.("bullet-plugin-dnd")) return;
    const target = e.target;
    const editorEl = target?.closest?.(".markdown-source-view.mod-cm6");
    if (!editorEl) return;
    if (target.closest?.(".task-list-item-checkbox, .ad-grip")) return;
    const bulletEl = target.closest?.(".cm-formatting-list, .list-bullet");
    if (!bulletEl) return;
    const lineEl = bulletEl.closest?.(".cm-line");
    const item = resolveListItemFromElement(lineEl, plugin, findView);
    if (!item) return;
    candidate = {
      x: e.clientX,
      y: e.clientY,
      item,
      contentEl: editorEl.querySelector?.(".cm-content") || editorEl,
    };
  };

  const onMouseMove = (e) => {
    if (syncingBullet) return;
    if (e?.isTrusted && typeof e.buttons === "number" && (e.buttons & 1) === 0) {
      if (candidate || active) { candidate = null; clearActive(); }
      return;
    }
    const bulletDragging = Boolean(doc.body?.classList?.contains?.("bullet-plugin-dragging"));
    if (bulletDragging) {
      candidate = null;
      if (!active || active.mode !== "bullet") {
        const srcLine = doc.querySelector?.(".cm-line.bullet-plugin-dragging-source-line");
        const item = resolveListItemFromElement(srcLine, plugin, findView);
        if (item) {
          active = { mode: "bullet", item };
          doc.body?.classList?.add?.("ad-dragging-item");
        }
      }
      if (active) updateHover(e.clientX, e.clientY, isPrimaryMod(e));
      return;
    }
    if (active?.mode === "bullet") clearActive();

    if (!active && candidate) {
      if (doc.body?.classList?.contains?.("bullet-plugin-dnd")) {
        candidate = null;
        return;
      }
      const dist = Math.hypot(e.clientX - candidate.x, e.clientY - candidate.y);
      if (dist >= 6) {
        const hit = doc.elementFromPoint?.(e.clientX, e.clientY);
        const overSidebar = Boolean(hit?.closest?.(".ad-view"));
        const leftEditor = Boolean(candidate.contentEl && hit && !candidate.contentEl.contains?.(hit));
        if (overSidebar || leftEditor) {
          active = { mode: "vanilla", item: candidate.item };
          candidate = null;
          doc.body?.classList?.add?.("ad-dragging-item");
        }
      }
    }
    if (active) updateHover(e.clientX, e.clientY, isPrimaryMod(e));
  };

  const onMouseUp = (e) => {
    candidate = null;
    if (!active) return;
    const { mode, item } = active;
    const hit = doc.elementFromPoint?.(e.clientX, e.clientY);
    const card = hit?.closest?.(".ad-agentcard, .ad-sess") || null;
    clearActive();
    // 快速把块从编辑器拖到侧栏时，bullet 插件的冒泡阶段 mouseup 会按上一次 mousemove 的 dropVariant 改笔记：
    // 先在捕获阶段给 document 同步一次当前鼠标坐标的 mousemove，让 bullet 在冒泡执行前把 dropVariant 清空。
    if (mode === "bullet" && hit?.closest?.(".ad-view") && typeof doc.dispatchEvent === "function") {
      syncingBullet = true;
      try {
        const ev = typeof MouseEvent === "function"
          ? new MouseEvent("mousemove", { clientX: e.clientX, clientY: e.clientY, bubbles: false })
          : { type: "mousemove", clientX: e.clientX, clientY: e.clientY, x: e.clientX, y: e.clientY };
        doc.dispatchEvent(ev);
      } catch { /* ignore */ } finally {
        syncingBullet = false;
      }
    }
    if (!card || !item) {
      if (mode === "vanilla" && hit?.closest?.(".ad-view") && item) clearVanillaSelection(item);
      return;
    }
    if (card.classList?.contains?.("ad-agentcard")) {
      const id = card.dataset?.agent || "";
      const meta = dropMetaFor(card, isPrimaryMod(e));
      if (mode === "vanilla") clearVanillaSelection(item);
      if (!meta.delegable) return;
      const dropItem = { path: item.path, line: item.line, lineText: item.lineText };
      setTimeout(() => {
        resolveKernelContext(plugin).delegation.delegateDrop?.(id, dropItem, card, { cli: Boolean(meta.cli), explicitAgent: true });
      }, 0);
      return;
    }
    if (card.classList?.contains?.("ad-sess")) {
      if (mode === "vanilla") clearVanillaSelection(item);
      if (!isBindableSessionCard(card)) return;
      const dropItem = { path: item.path, line: item.line, lineText: item.lineText };
      const sessionData = {
        agent: card.dataset.agent || "",
        sid: card.dataset.sid,
        title: card.dataset.title || "",
        app: card.dataset.app || "",
        state: card.dataset.state || "",
      };
      setTimeout(() => {
        resolveKernelContext(plugin).delegation.bindItemToSession?.(dropItem, sessionData, { direct: Boolean(e.altKey) });
      }, 0);
    }
  };

  const onDragStart = () => { candidate = null; clearActive(); };
  const isDirectMod = (key) => (process.platform === "darwin" ? key === "Meta" : key === "Control" || key === "Meta");
  const onKeyDown = (e) => {
    if (e.key === "Escape") { candidate = null; clearActive(); return; }
    if (active && isDirectMod(e.key) && lastPoint) updateHover(lastPoint.x, lastPoint.y, true);
  };
  const onKeyUp = (e) => {
    if (active && isDirectMod(e.key) && lastPoint) updateHover(lastPoint.x, lastPoint.y, false);
  };
  const onBlur = () => { candidate = null; clearActive(); };

  doc.addEventListener("mousedown", onMouseDown);
  doc.addEventListener("mousemove", onMouseMove);
  doc.addEventListener("mouseup", onMouseUp, true);
  doc.addEventListener("dragstart", onDragStart, true);
  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("keyup", onKeyUp, true);
  win?.addEventListener?.("blur", onBlur);

  return () => {
    candidate = null;
    clearActive();
    doc.removeEventListener("mousedown", onMouseDown);
    doc.removeEventListener("mousemove", onMouseMove);
    doc.removeEventListener("mouseup", onMouseUp, true);
    doc.removeEventListener("dragstart", onDragStart, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("keyup", onKeyUp, true);
    win?.removeEventListener?.("blur", onBlur);
  };
}
