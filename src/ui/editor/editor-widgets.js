// Agent Deck — CodeMirror inline widgets for task status pills, reply actions, and progress bars.

import { WidgetType } from "@codemirror/view";
import * as J from "../../journal/index.js";
import { agentIcon, setLucide } from "../icons.js";
import { lattice } from "../../core/lattice.js";
import { executionStatus } from "../../delegation/workflow.js";
import { AGENTS, fmtDur, fmtTok, truncate } from "../../constants.js";
import { formatTaskMetricsTooltip } from "../../delegation/task-metrics.js";
import { t as tr } from "../../i18n.js";
import { TOK_BLOCK_MAX } from "../../tracking/external-state.js";
import { bindConnectedInterval } from "../../core/runtime-guard.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export function idlePillMetaText(agent, modelName = "") {
  return modelName || (AGENTS[agent]?.short || agent);
}

function compactPillProgress(text) {
  const s = String(text || "").trim();
  const m = /^(?:第\s*(\d+)\s*[轮輪]|Round\s+(\d+))$/i.exec(s);
  return m ? `#${m[1] || m[2]}` : s;
}

function sigFor(x) {
  if (!x) return "none";
  const s = x.session;
  const td = s && s.todo;
  return [x.kind, x.job && x.job.id, x.job && x.job.state, s && s.sid, s && s.state, s && s.step, s && s.turns, s && s.tokens, td && `${td.done}/${td.total}:${td.cur || ""}`, x.todo && `${x.todo.done}/${x.todo.total}`, x.hasAgentMark ? 1 : 0, x.linePaused ? 1 : 0].join("|");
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

export class PillWidget extends WidgetType {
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

    const showGlyph = !info.hasAgentMark || info.kind === "running" || info.kind === "starting";
    const glyph = showGlyph ? document.createElement("span") : null;
    if (glyph) {
      glyph.className = "ad-pill__glyph";
      agentIcon(glyph, agent);
      el.appendChild(glyph);
    }

    const label = document.createElement("span");
    label.className = "ad-pill__label";

    const meta = document.createElement("span");
    meta.className = "ad-pill__meta";

    const right = document.createElement("span");
    right.className = "ad-pill__right";

    const modelName = (job && p.modelLabel(job.model)) || (session && p.modelLabel(session.model)) || "";
    const progText = p.sessionProgressText ? p.sessionProgressText(session, job) : "";
    const compactProg = compactPillProgress(progText);
    const hasTok = Boolean(session && (session.tokens || session.taskMetrics?.activeMin > 0));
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
      const suppressWaitingLabel = info.kind === "waiting" && Boolean(info.linePaused) && Boolean(compactProg || hasTok);
      if (info.kind === "needs-approval") {
        label.textContent = tr("等你允许");
        meta.textContent = compactProg || idlePillMetaText(agent, modelName);
        el.classList.add("is-pulse");
      } else if (suppressWaitingLabel) {
        label.textContent = "";
        meta.textContent = compactProg;
      } else {
        label.textContent = tr("等你");
        meta.textContent = compactProg || idlePillMetaText(agent, modelName);
        el.classList.add("is-pulse");
      }
      if (info.kind === "waiting") appendPillFollowUp(right, p, { session, job, path: this.path, line: this.line });
    } else if (info.kind === "done") {
      label.textContent = tr("本轮结束");
      const resText = job && job.result ? truncate(job.result, 28) : (session && session.lastText ? truncate(J.oneSentenceConclusion(session.lastText, 28), 28) : "");
      const elapsed = job?.endedAt && job?.startedAt ? fmtDur(Math.max(0, job.endedAt - job.startedAt)) : "";
      meta.textContent = [elapsed, compactProg, resText].filter(Boolean).join(" · ");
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
      meta.textContent = [idlePillMetaText(agent, modelName), compactProg, session && session.step ? truncate(session.step, 24) : ""].filter(Boolean).join(" · ");
    }

    if (label.textContent || info.kind === "running" || info.kind === "starting") el.appendChild(label);
    if (meta.textContent || info.kind === "running" || info.kind === "starting") el.appendChild(meta);
    el.appendChild(right);

    if (hasTok) {
      if (!right.children.length && (label.textContent || meta.textContent)) {
        const sep = document.createElement("span");
        sep.className = "ad-pill__sep";
        sep.setAttribute("aria-hidden", "true");
        sep.textContent = "·";
        right.appendChild(sep);
      }
      const tok = document.createElement("span");
      tok.className = "ad-pill__tok";
      const tm = session.taskMetrics;
      const labelParts = [];
      if (session.tokens) labelParts.push(fmtTok(session.tokens));
      if (tm?.activeMin > 0 && tm.sessionCount > 1) labelParts.push(fmtDur(tm.activeMin * 60000));
      if (tm?.sessionCount > 1) labelParts.push(`×${tm.sessionCount}`);
      tok.textContent = labelParts.join(" · ");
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

export class SendAnswerWidget extends WidgetType {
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

export class ReplyQuestionWidget extends WidgetType {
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

export class FollowUpWidget extends WidgetType {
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
  const showIcons = info.showTokenIcons === true;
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

export class LineProgressWidget extends WidgetType {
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
