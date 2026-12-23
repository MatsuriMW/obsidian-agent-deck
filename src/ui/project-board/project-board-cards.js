// Card and outline item renderer for the Project Command Workbench.
import { MarkdownRenderer } from "obsidian";
import { AGENTS, fmtTok, truncate } from "../../constants.js";
import { t } from "../../i18n.js";
import { agentIcon, setLucide } from "../icons.js";
import { createKeywordIconEl } from "../keyword/keyword-icons.js";
import {
  cleanDisplayTaskTitle,
  extractConciseSummary,
  formatDisplaySummary,
  paginateSummaryList,
} from "../../project-attention-model.js";
import { suggestOptions } from "../../thread-replies.js";
import { patchAttr, patchClass, patchText, reconcileKeyed } from "../../core/ui-reactive.js";
import { formatEstimateMinutes } from "../../project-task-model.js";

/**
 * Render Markdown safely inside Project Task Board cards while keeping headless fake-DOM tests synchronous.
 */
export function renderBoardMarkdown(app, markdown, host, {
  sourcePath = "",
  component = null,
  fallbackText = "",
  stripBlockIds = true,
} = {}) {
  if (!host) return;
  const fallback = String(fallbackText ?? markdown ?? "");
  const isRealDom = typeof Element !== "undefined" && host instanceof Element;
  if (!isRealDom || typeof MarkdownRenderer?.render !== "function" || !app || !component) {
    patchText(host, fallback);
    return;
  }
  let md = String(markdown ?? fallback);
  if (stripBlockIds) md = md.replace(/\s+\^[A-Za-z0-9-]+\s*$/, "").trim();
  if (!md) {
    host._adMdSig = "";
    host.empty?.();
    return;
  }
  const sig = `${sourcePath}|${md}`;
  if (host._adMdSig === sig && host.childElementCount > 0) return;
  host._adMdSig = sig;
  const token = (host._adMdTok || 0) + 1;
  host._adMdTok = token;
  host.classList?.add?.("ad-ptb-md");
  if (!host.childElementCount) patchText(host, fallback);
  const buf = host.ownerDocument.createElement("div");
  void MarkdownRenderer.render(app, md, buf, sourcePath, component).then(() => {
    if (host._adMdTok !== token || !host.isConnected) return;
    host.empty?.();
    while (buf.firstChild) host.appendChild(buf.firstChild);
  }).catch(() => {
    if (host._adMdTok === token) patchText(host, fallback);
  });
  if (!host._adMdBoundClick) {
    host._adMdBoundClick = true;
    host.addEventListener("click", (e) => {
      const link = e?.target?.closest?.("a.internal-link");
      if (!link) return;
      e.preventDefault();
      e.stopPropagation();
      const href = link.getAttribute("data-href") || link.getAttribute("href") || link.textContent || "";
      if (href) app.workspace?.openLinkText?.(href, host._adMdSourcePath || sourcePath || "", false);
    });
  }
  host._adMdSourcePath = sourcePath;
}

export const STATUS_CHOICES = [
  "TODO", "DOING", "PAUSED", "DONE",
  "CANCELLED", "FAILED", "SUSPENDED",
  "LATER", "WAITING",
  "TOREVIEW", "NEEDOK", "ERRORED", "HITLIMIT", "DELEGATED", "todo4AI",
];

const LIVE_STATES = new Set(["run", "starting", "running", "busy"]);
const REVIEW_KWS = new Set(["NEEDOK", "TOREVIEW", "WAITING", "WAIT"]);
const FAILED_KWS = new Set(["ERRORED", "HITLIMIT", "FAILED", "PAUSED", "SUSPENDED"]);

function appendActionBtn(parent, { cls = "", icon = "", label = "", title = "", disabled = false, onClick }) {
  const btn = parent.createEl("button", {
    cls: `ad-ptb-act${cls ? ` ${cls}` : ""}`,
    attr: { type: "button", ...(title ? { title } : {}) },
  });
  btn.disabled = Boolean(disabled);
  if (icon) setLucide(btn.createSpan({ cls: "ad-ptb-act__ico" }), icon);
  if (label) btn.createSpan({ cls: "ad-ptb-act__lbl", text: label });
  btn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    return onClick?.(e);
  });
  return btn;
}

/**
 * Create a reusable Project Command Workbench card with stable test & focus handles.
 */
export function createBoardCard(parent, handlers) {
  const card = parent.createEl("article", { cls: "ad-project-task-board__card ad-ptb-card" });
  card._handlers = handlers;

  card._headRow = card.createDiv({ cls: "ad-ptb-card__head" });
  card._selectEl = card._headRow.createEl("input", {
    cls: "ad-ptb-card__check",
    attr: { type: "checkbox", title: t("多选卡片"), "aria-label": t("多选卡片") },
  });
  card._selectEl.addEventListener("mousedown", (e) => e?.stopPropagation?.());
  card._selectEl.addEventListener("click", (e) => e?.stopPropagation?.());
  card._selectEl.addEventListener("dragstart", (e) => { e?.preventDefault?.(); e?.stopPropagation?.(); });
  card._selectEl.addEventListener("change", (e) => {
    e?.stopPropagation?.();
    card._handlers?.onToggleSelect?.(card, e);
  });
  card._statusPill = card._headRow.createSpan({ cls: "ad-ptb-card__statuspill ad-tone" });
  card._statusPill.addEventListener("click", (e) => {
    const t0 = card._task;
    if (!t0 || t0.conflict) return;
    e?.stopPropagation?.();
    card._handlers?.onOpenStatusMenu?.(card, e);
  });
  card._crumbEl = card._headRow.createDiv({ cls: "ad-ptb-card__crumbs" });
  const headActs = card._headRow.createDiv({ cls: "ad-ptb-card__head-acts" });
  card._focusBtn = headActs.createEl("button", {
    cls: "ad-ptb-iconbtn ad-ptb-card__focusbtn",
    attr: { type: "button", title: t("专注批阅"), "aria-label": t("专注批阅") },
  });
  setLucide(card._focusBtn.createSpan({ cls: "ad-ptb-iconbtn__ico" }), "panel-right-open");
  card._focusBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    card._handlers?.onFocus?.(card);
  });

  card._badgesEl = card.createDiv({ cls: "ad-project-task-board__badges" });
  card._titleEl = card.createEl("h4", { cls: "ad-project-task-board__task-title" });
  card._parentEl = card.createDiv({ cls: "ad-project-task-board__parent" });
  card._promptEl = card.createDiv({ cls: "ad-ptb-card__prompt" });
  card._promptEl.hidden = true;
  card._excerptEl = card.createDiv({ cls: "ad-project-task-board__excerpt" });
  card._receiptEl = card.createDiv({ cls: "ad-ptb-card__receipt" });
  card._receiptEl.hidden = true;
  card._diagEl = card.createDiv({ cls: "ad-ptb-card__diag" });
  card._diagEl.hidden = true;
  card._replyEl = card.createDiv({ cls: "ad-ptb-card__reply" });
  card._replyEl.hidden = true;

  card._detailsBtn = card.createEl("button", {
    cls: "ad-project-task-board__details-btn",
    attr: { type: "button", "aria-expanded": "false" },
  });
  card._detailsBtn.hidden = true;
  card._detailsBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    card._handlers?.onToggleDetails?.(card);
  });
  card._recordsEl = card.createDiv({ cls: "ad-project-task-board__records" });
  card._recordsEl.hidden = true;

  card._approvalEl = card.createDiv({ cls: "ad-ptb-card__actions" });
  card._approvalEl.hidden = true;
  card._techEl = card.createDiv({ cls: "ad-ptb-card__tech" });
  card._techEl.hidden = true;

  card._sourceEl = card.createEl("button", { cls: "ad-project-task-board__source", attr: { type: "button" } });
  card._sourceEl.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    return card._handlers?.onOpenSource?.(card);
  });

  const foot = card.createDiv({ cls: "ad-project-task-board__foot" });
  card._footEl = foot;
  card._statusWrap = foot.createEl("label", { cls: "ad-project-task-board__status" });
  card._statusWrap.createSpan({ text: t("任务状态") });
  card._statusEl = card._statusWrap.createEl("select", { cls: "ad-select ad-select--xs", attr: { "aria-label": t("任务状态") } });
  card._statusEl.addEventListener("change", (e) => {
    e?.stopPropagation?.();
    return card._handlers?.onSetStatus?.(card);
  });
  card._statusEl.addEventListener("click", (e) => e?.stopPropagation?.());

  card._metaEl = foot.createSpan({ cls: "ad-project-task-board__meta" });
  const acts = foot.createDiv({ cls: "ad-project-task-board__actions" });
  card._dispatchBtn = acts.createEl("button", {
    cls: "ad-project-task-board__act",
    text: t("派发"),
    attr: { type: "button", title: t("委派给 Agent") },
  });
  card._dispatchBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    return card._handlers?.onDispatch?.(card);
  });

  card._conflictEl = card.createDiv({
    cls: "ad-project-task-board__warning",
    text: t("此任务的来源存在歧义，请打开来源笔记核对。"),
  });
  card._errorEl = card.createDiv({ cls: "ad-project-task-board__error", attr: { role: "alert" } });

  card.addEventListener("click", (e) => {
    const target = e?.target;
    if (target?.closest?.("button, input, select, textarea, a, .ad-ptb-card__statuspill")) return;
    if (card._handlers?.onCardClick) card._handlers.onCardClick(card, e);
    else card._handlers?.onSelectCard?.(card, e);
  });
  card.addEventListener("dblclick", (e) => {
    const target = e?.target;
    if (target?.closest?.("button, input, select, textarea, a")) return;
    card._handlers?.onFocus?.(card);
  });
  card.addEventListener("contextmenu", (e) => {
    if (e?.target?.closest?.("input, textarea, select")) return;
    card._handlers?.onContextMenu?.(card, e);
  });
  card.addEventListener("dragstart", (e) => card._handlers?.onDragStart?.(card, e));
  card.addEventListener("dragend", () => card._handlers?.onDragEnd?.(card));
  card.addEventListener("animationend", () => patchClass(card, "is-flash", false));

  return card;
}

function renderCrumbs(card, task, ctx) {
  const el = card._crumbEl;
  el.empty();
  const hasProject = Boolean(task.projectName && ctx.showProjectCrumb);
  const hasParent = Boolean(task.parentTitle);
  const prio = ctx.profile?.priority;
  if (hasProject) {
    const projBtn = el.createEl("button", {
      cls: "ad-ptb-card__crumb is-primary",
      text: task.projectName,
      attr: { type: "button", title: t("切换到项目：{name}", { name: task.projectName }) },
    });
    projBtn.addEventListener("click", (e) => {
      e?.stopPropagation?.();
      card._handlers?.onJumpProject?.(task);
    });
  }
  if (hasProject && hasParent) el.createSpan({ cls: "ad-ptb-card__crumbsep", text: "/" });
  if (hasParent) {
    el.createSpan({ cls: "ad-ptb-card__crumb", text: truncate(task.parentTitle, 44) });
  }
  if (prio?.code) {
    const pBadge = el.createSpan({ cls: "ad-ptb-card__prio", text: prio.code });
    pBadge.dataset.prio = prio.tier;
  }
  el.hidden = !el.children.length;
}

function renderReplyStrip(card, task, ctx) {
  const el = card._replyEl;
  const show = Boolean(task.hasPendingQuestion && task.pendingQuestion && task.kind !== "session" && !task.conflict);
  el.hidden = !show;
  if (!show) {
    el.empty();
    return;
  }
  const hideQuestionHeader = Boolean(ctx.viewMode === "decision" && task.pendingQuestion);
  const sig = `${task.key}|${task.pendingQuestion}|${ctx.canContinue ? 1 : 0}|${ctx.replySaving ? 1 : 0}|${hideQuestionHeader ? 1 : 0}`;
  if (el._adSig === sig && el.children.length) return;
  el._adSig = sig;
  el.empty();

  if (!hideQuestionHeader) {
    const qRow = el.createDiv({ cls: "ad-ptb-card__reply-q" });
    qRow.createSpan({ cls: "ad-ptb-card__reply-ico", text: "❓" });
    qRow.createSpan({ cls: "ad-ptb-card__reply-text", text: formatDisplaySummary(task.pendingQuestion) });
  }

  const opts = suggestOptions(task.pendingQuestion);
  const input = el.createEl("input", {
    cls: "ad-input ad-ptb-card__reply-input",
    attr: { type: "text", placeholder: t("写下回答，回车发送…") },
  });
  input.value = ctx.replyDraft || "";
  input.disabled = Boolean(ctx.replySaving);
  input.addEventListener("input", () => card._handlers?.onReplyDraft?.(task.key, input.value));
  input.addEventListener("click", (e) => e?.stopPropagation?.());

  if (opts.length) {
    const chips = el.createDiv({ cls: "ad-ptb-card__reply-chips" });
    for (const opt of opts) {
      const chip = chips.createEl("button", { cls: "ad-chip ad-ptb-card__reply-chip", text: opt, attr: { type: "button" } });
      chip.disabled = Boolean(ctx.replySaving);
      chip.addEventListener("click", (e) => {
        e?.stopPropagation?.();
        input.value = opt;
        card._handlers?.onReplyDraft?.(task.key, opt);
        input.focus?.();
      });
    }
  }

  const row = el.createDiv({ cls: "ad-ptb-card__reply-acts" });
  const submit = (continueSession) => {
    const val = input.value.trim();
    if (!val) {
      input.focus?.();
      return;
    }
    return card._handlers?.onReply?.(card, val, continueSession);
  };
  input.addEventListener("keydown", (e) => {
    if (e?.key === "Enter" && !e?.isComposing) {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      submit(Boolean(ctx.canContinue));
    }
  });
  appendActionBtn(row, {
    cls: "is-neutral",
    label: t("先记下"),
    disabled: ctx.replySaving,
    onClick: () => submit(false),
  });
  if (ctx.canContinue) {
    appendActionBtn(row, {
      cls: "is-primary-outline",
      icon: "send",
      label: t("回答并继续"),
      disabled: ctx.replySaving,
      onClick: () => submit(true),
    });
  }
}

function appendStatusActionBtn(parent, card, task, { busy = false, isSession = false } = {}) {
  const title = isSession ? t("记入项目笔记并设置任务状态") : t("调整任务状态");
  const btn = parent.createEl("button", {
    cls: "ad-ptb-act ad-ptb-act--status is-neutral",
    attr: { type: "button", title, "aria-label": title },
  });
  btn.disabled = Boolean(busy);
  const kwSvg = !isSession ? createKeywordIconEl(task.kw, card.ownerDocument) : null;
  if (kwSvg) {
    btn.appendChild(kwSvg);
  } else {
    setLucide(btn.createSpan({ cls: "ad-ptb-act__ico" }), isSession ? "list-plus" : "check-square");
  }
  btn.createSpan({
    cls: "ad-ptb-act__lbl",
    text: isSession ? t("记入任务") : (task.kw || t("调整状态")),
  });
  setLucide(btn.createSpan({ cls: "ad-ptb-act__chev" }), "chevron-down");
  btn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    return card._handlers?.onOpenStatusMenu?.(card, e);
  });
  return btn;
}

function renderApprovalBar(card, task, ctx) {
  const el = card._approvalEl;
  el.empty();
  const isSession = task.kind === "session";
  if (task.conflict) {
    el.hidden = true;
    return;
  }

  const altitude = Number.isInteger(ctx.altitude) ? ctx.altitude : 1;
  const compactActions = (ctx.viewMode === "board" || ctx.viewMode === "estimate") && altitude < 1;
  const kw = String(task.kw || "").toUpperCase();
  const rt = String(task.runtimeState || "");
  const busy = Boolean(ctx.saving);
  const isDecision = ctx.viewMode === "decision";
  const isReviewOrFailed = REVIEW_KWS.has(kw) || FAILED_KWS.has(kw) || rt === "needs-approval" || rt === "error" || rt === "limit";
  const canContinueAny = Boolean(ctx.canContinue || ctx.canContinueClient);

  const appendContinueBtn = () => appendActionBtn(el, {
    cls: "is-primary-outline",
    icon: ctx.canContinue ? "corner-down-right" : "external-link",
    label: t("继续"),
    title: ctx.canContinue ? t("在原会话中继续追问") : t("在客户端打开"),
    disabled: busy,
    onClick: () => card._handlers?.onRequestChange?.(card),
  });

  if (isDecision || isReviewOrFailed) {
    el.hidden = false;
    appendStatusActionBtn(el, card, task, { busy, isSession });
    if (canContinueAny) {
      appendContinueBtn();
    } else if (!isSession && ctx.canDispatch) {
      appendActionBtn(el, {
        cls: "is-primary-outline",
        icon: "send",
        label: t("派发"),
        disabled: busy,
        onClick: () => card._handlers?.onDispatch?.(card),
      });
    }
    return;
  }

  if (isSession) {
    if (task.column === "done" || !canContinueAny) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    appendContinueBtn();
    return;
  }

  if (task.column === "todo") {
    if (canContinueAny) {
      el.hidden = false;
      appendContinueBtn();
      return;
    }
    if (!ctx.canDispatch) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    appendActionBtn(el, {
      cls: "is-primary-outline",
      icon: "send",
      label: t("派发"),
      disabled: busy,
      onClick: () => card._handlers?.onDispatch?.(card),
    });
    return;
  }

  if (task.column === "doing") {
    if (!compactActions && canContinueAny) appendContinueBtn();
    el.hidden = !el.children.length;
    return;
  }

  el.hidden = true;
}

function renderTechDetails(card, task, altitude) {
  const el = card._techEl;
  const show = altitude >= 2;
  el.hidden = !show;
  if (!show) {
    el.empty();
    return;
  }
  el.empty();
  const pairs = [
    ["Agent", task.agent ? (AGENTS[task.agent]?.name || task.agent) : t("未绑定")],
    ["State", task.runtimeState || task.kw || "—"],
    ["Session", task.sid || "—"],
    ["Block ID", task.blockId || "—"],
    ["Source", task.sourcePath ? `${task.sourcePath}:${task.line + 1}` : "—"],
    ["Usage", [task.rounds > 0 ? t("{n} 轮", { n: task.rounds }) : "", task.tokens > 0 ? fmtTok(task.tokens) : ""].filter(Boolean).join(" · ") || "—"],
  ];
  for (const [k, v] of pairs) {
    const cell = el.createDiv({ cls: "ad-ptb-card__tech-cell" });
    cell.createSpan({ cls: "ad-ptb-card__tech-k", text: k });
    cell.createSpan({ cls: "ad-ptb-card__tech-v", text: v });
  }
}

export function syncCardRecords(card, task, {
  isOpen = false,
  inPlaceExpanded = false,
  stepDesc = false,
  app = null,
  mdComponent = null,
} = {}) {
  if (!card?._detailsBtn || !card?._recordsEl) return;
  const lines = task?.recordLines || [];
  card._detailsBtn.hidden = !lines.length;
  if (!lines.length) {
    card._recordsEl.hidden = true;
    card._recordsEl.empty();
    return;
  }
  const label = task.hasAiRecord ? t("查看结论与记录") : t("查看原始记录");
  patchText(card._detailsBtn, `${isOpen ? "▾" : "▸"} ${label} (${lines.length})`);
  patchAttr(card._detailsBtn, "aria-expanded", isOpen ? "true" : "false");
  card._recordsEl.hidden = !isOpen;
  card._recordsEl.empty();
  if (!isOpen) return;

  const page = paginateSummaryList(lines, { maxVisible: 5, expanded: inPlaceExpanded, desc: stepDesc });
  for (const seg of page.segments) {
    if (seg.type === "more") {
      const more = card._recordsEl.createEl("button", {
        cls: "ad-ptb-card__more-dots",
        text: t("…… 展开其余 {n} 条", { n: seg.count }),
        attr: { type: "button" },
      });
      more.addEventListener("click", (e) => {
        e?.stopPropagation?.();
        card._handlers?.onExpandAllRecords?.(card);
      });
    } else {
      const row = card._recordsEl.createDiv({ cls: "ad-project-task-board__record-line" });
      renderBoardMarkdown(app, seg.item, row, {
        sourcePath: task.sourcePath,
        component: mdComponent,
        fallbackText: formatDisplaySummary(seg.item),
      });
    }
  }
}

/** Build a complete render signature so unchanged cards skip DOM rebuilds safely. */
export function cardRenderSignature(task, ctx = {}) {
  const p = ctx.profile || {};
  const cm = ctx.cardMeta || {};
  return JSON.stringify([
    task.key, task.kind, task.column, task.kw, task.title, task.titleMarkdown, task.parentTitle,
    task.projectName, task.sourcePath, task.sourceLabel, task.sourceType, task.line,
    task.agent, task.sid, task.runtimeState, task.runtimeLabel,
    Boolean(task.hasPendingQuestion), task.pendingQuestion, task.excerpt,
    Array.isArray(task.recordLines) ? task.recordLines : [],
    task.rounds, task.tokens, task.estimateMinutes, Boolean(task.conflict), task.cwd, Boolean(task.hasAiRecord),
    ctx.viewMode, ctx.altitude, Boolean(ctx.showProjectCrumb), ctx.currentProjectName,
    Boolean(ctx.recordsExpanded), Boolean(ctx.manualCollapsed), Boolean(ctx.inPlaceExpanded),
    Boolean(ctx.isPinned), Boolean(ctx.selected), Boolean(ctx.selectedBar),
    Boolean(ctx.saving), Boolean(ctx.replySaving), ctx.replyDraft || "", ctx.error || "",
    Boolean(ctx.stepDesc),
    Boolean(ctx.canContinue), Boolean(ctx.canContinueClient), Boolean(ctx.canDispatch),
    Boolean(ctx.canOpenConv), Boolean(ctx.canReassign),
    cm.importance || "", cm.estimateMinutes || 0,
    p.tone || "", p.colorTone || "", p.height || 0, p.tier || 0, p.segment || "", p.priority?.code || "", p.signal || 0,
  ]);
}

/**
 * Patch a Project Command Workbench card in-place from a task/session model & view context.
 */
export function updateBoardCard(card, task, ctx = {}) {
  card._task = task;
  const renderSig = cardRenderSignature(task, ctx);
  if (card._adRenderSig === renderSig) return;
  card._adRenderSig = renderSig;
  const isSession = task.kind === "session";
  const profile = ctx.profile || {};
  const altitude = Number.isInteger(ctx.altitude) ? ctx.altitude : 1;
  const isSettled = profile.segment === "settled";
  const isExpanded = Boolean(ctx.recordsExpanded);
  const isManualCollapsed = Boolean(ctx.manualCollapsed);

  const isMobileRuntime = process.platform === "mobile" || Boolean(globalThis.window?.app?.isMobile);
  card.draggable = !isMobileRuntime && !isSession && !task.conflict;
  card.dataset.cardKey = task.key;
  card.dataset.tone = profile.tone || "todo";
  patchClass(card, "is-session", isSession);
  patchClass(card, "is-settled", isSettled);
  patchClass(card, "is-card-expanded", isExpanded);
  patchClass(card, "is-card-collapsed", isManualCollapsed);
  patchClass(card, "is-selected", Boolean(ctx.selected));
  patchClass(card, "is-selected-bar", Boolean(ctx.selectedBar));
  if (card._selectEl) card._selectEl.checked = Boolean(ctx.selected);

  renderCrumbs(card, task, ctx);

  const isKanban = ctx.viewMode === "board" || ctx.viewMode === "estimate";
  const calmKanban = isKanban && altitude < 1;

  const statusText = task.hasPendingQuestion
    ? "❓"
    : isSession
      ? (task.runtimeLabel || t("会话"))
      : LIVE_STATES.has(task.runtimeState)
        ? (task.runtimeLabel || task.kw || "")
        : (task.kw || task.runtimeLabel || "");
  const kwIcon = statusText && !task.hasPendingQuestion && !isSession
    ? createKeywordIconEl(task.kw, card.ownerDocument)
    : null;
  if (card._statusPill.children?.length) card._statusPill.empty?.();
  if (kwIcon) card._statusPill.appendChild(kwIcon);
  if (statusText) card._statusPill.createSpan({ cls: "ad-ptb-card__statuspill-lbl", text: statusText });
  card._statusPill.dataset.tone = profile.tone || "todo";
  card._statusPill.dataset.color = profile.colorTone || profile.tone || "todo";
  const canOpenStatus = Boolean(!task.conflict);
  patchClass(card._statusPill, "is-clickable", canOpenStatus);
  patchAttr(card._statusPill, "title", canOpenStatus ? (isSession ? t("记入项目笔记并设置任务状态") : t("调整任务状态")) : "");
  card._statusPill.hidden = !statusText;

  if (card._badgesEl) {
    card._badgesEl.empty();
    if (task.sourceLabel) {
      card._badgesEl.createSpan({
        cls: task.sourceType === "project"
          ? "ad-project-task-board__pill is-project"
          : `ad-ptb-card__datetag is-${task.sourceType || "journal"}`,
        text: task.sourceLabel,
      });
    }
    if (task.agent) {
      const glyph = card._badgesEl.createSpan({ cls: "ad-project-task-board__agent" });
      agentIcon(glyph, task.agent);
      glyph.title = AGENTS[task.agent]?.name || task.agent;
    }
    if (task.runtimeLabel && task.runtimeState !== "settled" && task.runtimeLabel !== statusText) {
      card._badgesEl.createSpan({
        cls: `ad-project-task-board__state is-${task.runtimeState || "settled"}`,
        text: task.runtimeLabel,
      });
    }
    if (task.hasPendingQuestion) {
      const q = card._badgesEl.createSpan({ cls: "ad-project-task-board__q", text: t("❓ 待回复") });
      if (task.pendingQuestion) q.title = task.pendingQuestion;
    }
    const estMins = Number(task.estimateMinutes) || Number(ctx.cardMeta?.estimateMinutes) || 0;
    if (estMins > 0) {
      card._badgesEl.createSpan({ cls: "ad-ptb-card__est", text: `~${formatEstimateMinutes(estMins)}` });
    }
    const imp = ctx.cardMeta?.importance;
    if (imp) {
      const impLabel = imp === "high" ? t("高重要") : (imp === "med" ? t("中重要") : t("低重要"));
      const impBadge = card._badgesEl.createSpan({ cls: "ad-ptb-card__imp", text: `★ ${impLabel}` });
      impBadge.dataset.imp = imp;
    }
    card._badgesEl.hidden = !card._badgesEl.children.length;
  }

  const projStrip = (ctx.showProjectCrumb || ctx.currentProjectName) ? (task.projectName || ctx.currentProjectName) : "";
  const cleanTitle = cleanDisplayTaskTitle(task.title, {
    projectName: projStrip,
    hasPriorityBadge: Boolean(profile.priority?.code),
    stripAutoPrefix: true,
  });
  const cleanMdTitle = cleanDisplayTaskTitle(task.titleMarkdown || task.title, {
    projectName: projStrip,
    hasPriorityBadge: Boolean(profile.priority?.code),
    stripAutoPrefix: true,
  });
  renderBoardMarkdown(ctx.app, truncate(cleanMdTitle || cleanTitle || task.title, 180), card._titleEl, {
    sourcePath: task.sourcePath,
    component: ctx.mdComponent,
    fallbackText: truncate(cleanTitle || task.title, 120),
  });
  patchText(card._parentEl, ctx.showProjectCrumb ? "" : (task.parentTitle || ""));
  card._parentEl.hidden = ctx.showProjectCrumb || !task.parentTitle;

  const isLive = LIVE_STATES.has(task.runtimeState);
  let promptMd = "";
  let promptFallback = "";
  if (ctx.viewMode === "decision" && (task.pendingQuestion || task.excerpt)) {
    promptMd = task.pendingQuestion ? `❓ ${task.pendingQuestion}` : task.excerpt;
    promptFallback = task.pendingQuestion ? `❓ ${formatDisplaySummary(task.pendingQuestion)}` : formatDisplaySummary(task.excerpt);
  } else if (ctx.viewMode === "progress") {
    const raw = task.excerpt || (task.recordLines?.at?.(-1) || "");
    promptMd = raw;
    promptFallback = formatDisplaySummary(raw);
  }
  renderBoardMarkdown(ctx.app, promptMd ? truncate(promptMd, 220) : "", card._promptEl, {
    sourcePath: task.sourcePath,
    component: ctx.mdComponent,
    fallbackText: promptFallback ? truncate(promptFallback, 160) : "",
  });
  patchClass(card._promptEl, "ad-ptb-live__line", Boolean(promptFallback && isLive));
  card._promptEl.hidden = !promptFallback;

  const cleanExcerpt = (calmKanban && !isExpanded)
    ? extractConciseSummary(task.excerpt || "")
    : formatDisplaySummary(task.excerpt || "");
  const showExcerpt = Boolean(cleanExcerpt && cleanExcerpt !== promptFallback && !(calmKanban && isSettled && !isExpanded));
  if (card._excerptEl) {
    renderBoardMarkdown(ctx.app, showExcerpt ? truncate((calmKanban && !isExpanded) ? cleanExcerpt : (task.excerpt || cleanExcerpt), 200) : "", card._excerptEl, {
      sourcePath: task.sourcePath,
      component: ctx.mdComponent,
      fallbackText: showExcerpt ? truncate(cleanExcerpt, 140) : "",
    });
    card._excerptEl.hidden = !showExcerpt;
  }

  // Anti-blindspot receipt & diagnostic strips (visible where needed without duplicating footer rounds)
  card._receiptEl.empty();
  const receiptItems = [];
  if (!calmKanban) {
    if (task.excerpt) receiptItems.push({ cls: "is-ok", text: t("✓ 有结论") });
    if (task.recordLines?.length) receiptItems.push({ cls: "", text: t("📄 {n} 条记录", { n: task.recordLines.length }) });
    if (task.rounds > 0 && ctx.viewMode !== "board" && altitude < 1) {
      receiptItems.push({ cls: "", text: t("{n} 轮", { n: task.rounds }) });
    }
  }
  for (const item of receiptItems) {
    card._receiptEl.createSpan({ cls: `ad-ptb-card__receipt-chip${item.cls ? ` ${item.cls}` : ""}`, text: item.text });
  }
  card._receiptEl.hidden = !receiptItems.length;

  const diagText = task.runtimeState === "limit"
    ? t("触发模型限额，建议切换可用 Agent 或稍后恢复")
    : (profile.tone === "failed" && task.runtimeState === "error" ? t("执行异常或已中断，可点击恢复或切「技术」视图查看轨迹") : "");
  patchText(card._diagEl, diagText);
  card._diagEl.hidden = !diagText;

  renderReplyStrip(card, task, ctx);
  syncCardRecords(card, task, {
    isOpen: Boolean(ctx.recordsExpanded),
    inPlaceExpanded: Boolean(ctx.inPlaceExpanded),
    stepDesc: Boolean(ctx.stepDesc),
    app: ctx.app,
    mdComponent: ctx.mdComponent,
  });
  if (calmKanban && isSettled && !ctx.recordsExpanded) card._detailsBtn.hidden = true;
  renderApprovalBar(card, task, ctx);
  renderTechDetails(card, task, isManualCollapsed ? 0 : altitude);

  const isWorkbenchStage = ctx.viewMode !== "board" && ctx.viewMode !== "list";
  const kwUpper = String(task.kw || "").toUpperCase();
  const rtState = String(task.runtimeState || "");
  const isDecisionBar = ctx.viewMode === "decision" || REVIEW_KWS.has(kwUpper) || FAILED_KWS.has(kwUpper) || rtState === "needs-approval" || rtState === "error" || rtState === "limit";
  const approvalHasDispatch = Boolean(!card._approvalEl.hidden && !isSession && task.column === "todo" && ctx.canDispatch && (!isDecisionBar || !ctx.canContinue));
  if (isSession) {
    patchText(card._sourceEl, t("查看会话记录"));
    patchAttr(card._sourceEl, "aria-label", t("查看会话记录"));
    patchAttr(card._sourceEl, "title", task.title || "");
    card._sourceEl.hidden = isWorkbenchStage && altitude < 1 && !isExpanded;
    card._statusWrap.hidden = true;
  } else {
    patchText(card._sourceEl, `${task.sourcePath}:${task.line + 1}`);
    patchAttr(card._sourceEl, "aria-label", t("来源：{path}", { path: task.sourcePath }));
    patchAttr(card._sourceEl, "title", task.sourcePath);
    card._sourceEl.hidden = isWorkbenchStage && altitude < 1 && !isExpanded;
    card._statusWrap.hidden = true;
    const keywords = STATUS_CHOICES.includes(task.kw) ? STATUS_CHOICES : [task.kw, ...STATUS_CHOICES];
    reconcileKeyed(card._statusEl, keywords, {
      keyOf: (keyword) => keyword,
      create: (keyword) => card._statusEl.createEl("option", { text: keyword, value: keyword }),
    });
    if (!ctx.saving) card._statusEl.value = task.kw;
    card._statusEl.disabled = Boolean(task.conflict || ctx.saving);
  }

  if (card._metaEl) {
    const parts = [];
    if (task.rounds > 0) parts.push(t("{n} 轮", { n: task.rounds }));
    if (task.tokens > 0) parts.push(fmtTok(task.tokens));
    patchText(card._metaEl, parts.join(" · "));
    card._metaEl.hidden = !parts.length || (isWorkbenchStage && altitude < 1 && !isExpanded);
  }

  if (card._dispatchBtn) {
    card._dispatchBtn.hidden = isSession || task.column !== "todo" || Boolean(task.sid) || !ctx.canDispatch || approvalHasDispatch;
  }
  if (card._footEl) {
    const dispatchHidden = !card._dispatchBtn || card._dispatchBtn.hidden;
    const metaHidden = !card._metaEl || card._metaEl.hidden;
    card._footEl.hidden = card._statusWrap.hidden && metaHidden && dispatchHidden;
  }

  card._conflictEl.hidden = !task.conflict;
  const err = ctx.error || "";
  patchText(card._errorEl, err);
  card._errorEl.hidden = !err;
}

export function createBoardColumnGroup(host, column, {
  sectionCls,
  titleCls,
  orientation = "horizontal",
  getDraggingCard,
  clearDraggingCard,
  onDropColumn,
  getDraggingColumn,
  setDraggingColumn,
  onReorderColumn,
  onShowMore,
} = {}) {
  const el = host.createEl("section", { cls: sectionCls, attr: { "aria-label": column.label } });
  el.dataset.columnId = column.id;
  const title = el.createEl("h3", { cls: titleCls });
  const canReorder = typeof onReorderColumn === "function";
  const clearColHints = (clearDragging = false) => {
    for (const child of host.children || []) {
      patchClass(child, "is-drop-before", false);
      patchClass(child, "is-drop-after", false);
      if (clearDragging) patchClass(child, "is-col-dragging", false);
    }
  };
  if (canReorder) {
    const grip = title.createSpan({ cls: "ad-project-task-board__col-grip", attr: { "aria-hidden": "true" } });
    setLucide(grip, "grip-vertical");
    if (process.platform !== "mobile" && !globalThis.window?.app?.isMobile) title.draggable = true;
    patchAttr(title, "title", t("拖动调整列顺序"));
    patchClass(title, "is-reorderable", true);
    title.addEventListener("dragstart", (e) => {
      e?.stopPropagation?.();
      setDraggingColumn?.(column.id);
      patchClass(el, "is-col-dragging", true);
      e?.dataTransfer?.setData?.("application/x-agent-deck-board-column", column.id);
      if (e?.dataTransfer) e.dataTransfer.effectAllowed = "move";
    });
    title.addEventListener("dragend", () => {
      setDraggingColumn?.("");
      clearColHints(true);
    });
  }
  title.createSpan({ text: column.label });
  const count = title.createSpan({ cls: "ad-project-task-board__count", text: "0" });
  el.addEventListener("dragover", (e) => {
    const dragCol = getDraggingColumn?.();
    if (dragCol) {
      if (dragCol === column.id) return;
      e?.preventDefault?.();
      if (e?.dataTransfer) e.dataTransfer.dropEffect = "move";
      let after = false;
      if (typeof el.getBoundingClientRect === "function") {
        const rect = el.getBoundingClientRect();
        if (orientation === "vertical") {
          const h = Number(rect?.height) || 0;
          if (h > 0 && typeof e?.clientY === "number") after = e.clientY > (Number(rect.top) || 0) + h / 2;
        } else {
          const w = Number(rect?.width) || 0;
          if (w > 0 && typeof e?.clientX === "number") after = e.clientX > (Number(rect.left) || 0) + w / 2;
        }
      }
      clearColHints(false);
      patchClass(el, "is-drop-before", !after);
      patchClass(el, "is-drop-after", after);
      return;
    }
    const card = getDraggingCard?.();
    if (!card?._task || card._task.kind === "session" || card._task.conflict || card._task.column === column.id) return;
    e?.preventDefault?.();
    el.addClass("is-over");
  });
  el.addEventListener("dragleave", (e) => {
    if (e?.relatedTarget && el.contains?.(e.relatedTarget)) return;
    el.removeClass("is-over");
    patchClass(el, "is-drop-before", false);
    patchClass(el, "is-drop-after", false);
  });
  el.addEventListener("drop", async (e) => {
    const dragCol = getDraggingColumn?.();
    if (dragCol) {
      const isAfter = Boolean(el.classList?.contains?.("is-drop-after"));
      setDraggingColumn?.("");
      clearColHints(true);
      if (dragCol !== column.id) {
        e?.preventDefault?.();
        e?.stopPropagation?.();
        onReorderColumn?.(dragCol, column.id, isAfter);
      }
      return;
    }
    el.removeClass("is-over");
    const card = getDraggingCard?.();
    clearDraggingCard?.();
    if (!card?._task || card._task.kind === "session" || card._task.conflict || card._task.column === column.id) return;
    e?.preventDefault?.();
    await onDropColumn?.(card, column.id);
  });
  const cards = el.createDiv({
    cls: "ad-project-task-board__cards",
    ...(orientation === "horizontal" ? { attr: { "data-ad-scroll": "y" } } : {}),
  });
  const empty = el.createEl("p", { cls: "ad-project-task-board__empty", text: t("本列暂无任务") });
  let moreBtn = null;
  if (column.id === "done") {
    moreBtn = el.createEl("button", { cls: "ad-btn ad-btn--xs ad-project-task-board__more", attr: { type: "button" } });
    moreBtn.hidden = true;
    moreBtn.addEventListener("click", () => onShowMore?.());
  }
  return { el, titleEl: title, count, cards, empty, moreBtn };
}
