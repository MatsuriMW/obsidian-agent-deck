// Focus review split-pane, monochrome draggable altitude dock, and focus timeline helpers.
import { truncate } from "../../constants.js";
import { t } from "../../i18n.js";
import { setLucide } from "../icons.js";
import {
  ALTITUDE_LEVELS,
  cleanDisplayTaskTitle,
  formatDisplaySummary,
  paginateSummaryList,
} from "../../projects/attention-model.js";
import { flashRulerTarget, renderStepRuler } from "../attention-ruler/attention-ruler.js";
import { triggerCardAiPrompt } from "./project-board-actions.js";
import { createBoardCard, renderBoardMarkdown, updateBoardCard } from "./project-board-cards.js";
import { patchAttr, patchClass, patchText } from "../../core/ui-reactive.js";

const ALTITUDE_CLASSES = ["is-alt-0", "is-alt-1", "is-alt-2"];

function altitudeLabel(level) {
  switch (level) {
    case 0: return t("简洁");
    case 2: return t("技术");
    default: return t("详情");
  }
}

function formatScopeLabel(scopeCount) {
  if (!scopeCount) return t("全局");
  if (scopeCount === 1) return t("仅此卡");
  return t("已选 {n} 项", { n: scopeCount });
}

function clampRatio(val) {
  const n = Number(val);
  if (!Number.isFinite(n)) return 50;
  return Math.max(30, Math.min(70, Math.round(n)));
}

/**
 * Mount the fixed bottom-left monochrome density (magnifying glass) dock with embedded/narrow compact fallback.
 */
export function mountAltitudeControl({
  root,
  inlineHost,
  embedded = false,
  getState,
  onChangeAltitude,
  onToggleCollapse,
  onClearScope,
} = {}) {
  if (!root) return { sync() {}, dispose() {} };
  const doc = root.ownerDocument || null;
  const win = doc?.defaultView || null;

  const dock = root.createDiv({ cls: "ad-altitude-dock", attr: { role: "region", "aria-label": t("视图密度") } });
  const head = dock.createDiv({ cls: "ad-altitude-dock__head" });
  const iconEl = head.createSpan({ cls: "ad-altitude-dock__icon", attr: { "aria-hidden": "true" } });
  setLucide(iconEl, "search");
  const scopeBadge = head.createSpan({ cls: "ad-altitude-dock__scope", text: t("全局") });
  const clearBtn = head.createEl("button", {
    cls: "ad-altitude-dock__clear",
    text: "×",
    attr: { type: "button", title: t("切回全局海拔"), "aria-label": t("切回全局海拔") },
  });
  clearBtn.hidden = true;
  clearBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    onClearScope?.();
  });
  scopeBadge.addEventListener("click", (e) => {
    if (!scopeBadge.classList?.contains?.("is-scoped")) return;
    e?.stopPropagation?.();
    onClearScope?.();
  });

  const collapseBtn = head.createEl("button", {
    cls: "ad-altitude-dock__collapse",
    attr: { type: "button", title: t("折叠或展开海拔浮窗"), "aria-label": t("折叠或展开海拔浮窗") },
  });
  const collapseIco = collapseBtn.createSpan({ cls: "ad-altitude-dock__collapse-ico" });
  collapseBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    onToggleCollapse?.();
  });

  const body = dock.createDiv({ cls: "ad-altitude-dock__body" });
  const track = body.createDiv({ cls: "ad-altitude-track" });
  const fill = track.createSpan({ cls: "ad-altitude-fill" });

  const segs = body.createDiv({ cls: "ad-altitude-segs", attr: { role: "group", "aria-label": t("信息密度") } });
  const dockBtns = ALTITUDE_LEVELS.map(({ level }) => {
    const btn = segs.createEl("button", {
      cls: "ad-altitude-seg",
      text: `${level + 1} ${altitudeLabel(level)}`,
      attr: { type: "button", "data-altitude": String(level) },
    });
    btn.addEventListener("click", (e) => {
      e?.stopPropagation?.();
      onChangeAltitude?.(level);
    });
    return { level, btn };
  });

  const miniPill = dock.createEl("button", {
    cls: "ad-altitude-dock__pill",
    attr: { type: "button", title: t("视图密度"), "aria-label": t("视图密度") },
  });
  const miniIco = miniPill.createSpan({ cls: "ad-altitude-dock__pill-ico", attr: { "aria-hidden": "true" } });
  setLucide(miniIco, "search");
  const miniLabel = miniPill.createSpan({ cls: "ad-altitude-dock__pill-label" });
  miniPill.hidden = true;
  miniPill.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    onToggleCollapse?.();
  });

  // Compact inline segmented fallback for embedded panels or narrow viewports.
  const inlineBtns = [];
  let inlineClearBtn = null;
  let inlineScopeEl = null;
  if (inlineHost) {
    inlineHost.empty();
    const segWrap = inlineHost.createDiv({ cls: "ad-seg ad-seg--sm ad-ptb-altseg", attr: { role: "group", "aria-label": t("视图密度") } });
    for (const { level } of ALTITUDE_LEVELS) {
      const btn = segWrap.createEl("button", {
        cls: "ad-seg__btn",
        text: altitudeLabel(level),
        attr: { type: "button", "data-altitude": String(level) },
      });
      btn.addEventListener("click", (e) => {
        e?.stopPropagation?.();
        onChangeAltitude?.(level);
      });
      inlineBtns.push({ level, btn });
    }
    inlineScopeEl = inlineHost.createSpan({ cls: "ad-ptb-alt-scope" });
    inlineScopeEl.hidden = true;
    inlineClearBtn = inlineHost.createEl("button", {
      cls: "ad-btn ad-btn--xs ad-ptb-alt-clear",
      text: "×",
      attr: { type: "button", title: t("切回全局海拔"), "aria-label": t("切回全局海拔") },
    });
    inlineClearBtn.hidden = true;
    inlineClearBtn.addEventListener("click", (e) => {
      e?.stopPropagation?.();
      onClearScope?.();
    });
  }

  const sync = () => {
    const st = getState?.() || {};
    const alt = [0, 1, 2].includes(st.altitude) ? st.altitude : 0;
    const scopeCount = Number(st.scopeCount) || 0;
    const width = Number(root.clientWidth) || 0;
    const useCompact = Boolean(embedded || (width > 0 && width <= 680));

    dock.hidden = useCompact;
    if (inlineHost) inlineHost.hidden = !useCompact;

    const scopeText = formatScopeLabel(scopeCount);
    patchText(scopeBadge, scopeText);
    patchClass(scopeBadge, "is-scoped", scopeCount > 0);
    clearBtn.hidden = scopeCount === 0;

    for (const cls of ALTITUDE_CLASSES) patchClass(fill, cls, false);
    patchClass(fill, ALTITUDE_CLASSES[alt], true);

    const collapsed = Boolean(st.collapsed);
    patchClass(dock, "is-collapsed", collapsed);
    body.hidden = collapsed;
    head.hidden = collapsed;
    miniPill.hidden = !collapsed;
    const label = altitudeLabel(alt);
    patchText(miniLabel, label);
    patchAttr(miniPill, "title", t("视图密度：{level}", { level: label }));
    patchAttr(miniPill, "aria-label", t("视图密度：{level}", { level: label }));
    collapseIco.empty?.();
    setLucide(collapseIco, collapsed ? "maximize-2" : "minus");

    for (const { level, btn } of dockBtns) {
      patchClass(btn, "is-on", level === alt);
      patchAttr(btn, "aria-pressed", level === alt ? "true" : "false");
    }
    for (const { level, btn } of inlineBtns) {
      patchClass(btn, "is-active", level === alt);
      patchAttr(btn, "aria-pressed", level === alt ? "true" : "false");
    }
    if (inlineScopeEl && inlineClearBtn) {
      inlineScopeEl.hidden = scopeCount === 0;
      inlineClearBtn.hidden = scopeCount === 0;
      if (scopeCount > 0) patchText(inlineScopeEl, scopeText);
    }
  };

  win?.addEventListener?.("resize", sync);

  return {
    dockEl: dock,
    inlineHost,
    sync,
    dispose() {
      win?.removeEventListener?.("resize", sync);
      dock.remove?.();
    },
  };
}

/**
 * Derive chronological timeline steps from genuine task records or excerpt.
 */
function buildTimelineSteps(task) {
  if (!task) return [];
  const rawLines = Array.isArray(task.recordLines) ? task.recordLines : [];
  const nonClock = rawLines.filter((line) => !/^\s*⏱/u.test(String(line || "")));
  const lines = nonClock.length ? nonClock : rawLines;
  if (!lines.length) {
    if (!task.excerpt) return [];
    const clean = formatDisplaySummary(task.excerpt);
    return [{
      id: "step-0",
      index: 0,
      label: t("结论摘要"),
      text: clean || task.excerpt,
      kind: "log",
      tone: task.runtimeState === "error" || task.runtimeState === "limit" ? "failed" : "done",
      agent: task.agent || "",
    }];
  }
  const mapped = lines.map((rawLine, index) => {
    const raw = String(rawLine || "");
    const text = formatDisplaySummary(raw) || raw;
    const isQ = raw.includes("❓") || /待回复/.test(raw);
    const isA = raw.includes("✍️") || /^\s*答[:：]/.test(raw);
    const isErr = /error|failed|hit\s*limit|限额|异常|中断|失败/i.test(raw);
    const roundMatch = raw.match(/第\s*(\d+)\s*轮|Round\s*(\d+)/i);
    const roundNum = roundMatch ? Number(roundMatch[1] || roundMatch[2]) : null;
    const roundLabel = roundMatch ? t("第 {n} 轮", { n: roundMatch[1] || roundMatch[2] }) : `#${index + 1}`;
    const kind = isQ ? "question" : (isA ? "answer" : (isErr ? "error" : "log"));
    const tone = isErr ? "failed" : (isQ ? "review" : (isA ? "done" : "doing"));
    return {
      id: `step-${index}`,
      index,
      roundNum,
      label: `${roundLabel} · ${text}`,
      text,
      kind,
      tone,
      resolved: kind === "answer" || (!isQ && !isErr),
      agent: task.agent || "",
    };
  });
  const numbered = mapped.filter((s) => Number.isFinite(s.roundNum));
  if (numbered.length >= 2 && numbered[0].roundNum > numbered[numbered.length - 1].roundNum) {
    mapped.reverse();
    mapped.forEach((s, i) => {
      s.index = i;
      s.id = `step-${i}`;
    });
  }
  return mapped;
}

/**
 * Render Focus Review split-pane with synchronized top step ruler and chronological timeline.
 */
export function renderFocusReview(stageEl, stepRulerEl, {
  task,
  cardContext,
  cardHandlers,
  focusStack = [],
  childTasks = [],
  timelineOrder = "asc",
  timelineFilter = "all",
  selectedStepId = "",
  inPlaceExpanded = false,
  expandedStepIds = new Set(),
  expandedSubtaskKeys = new Set(),
  splitRatio = 50,
  refreshingStatus = false,
  onBack,
  onSelectBreadcrumb,
  onZoomChild,
  onToggleSubtask,
  onOpenSubtaskSource,
  onAddSubtask,
  onToggleOrder,
  onChangeFilter,
  onSelectStep,
  onToggleStep,
  onToggleAllSteps,
  onExpandSteps,
  onRefreshStatus,
  onResizeSplit,
} = {}) {
  stageEl.empty();
  const steps = buildTimelineSteps(task);
  const filteredSteps = steps.filter((step) => {
    if (timelineFilter === "question") return step.kind === "question";
    if (timelineFilter === "answer") return step.kind === "answer" || step.kind === "question";
    return true;
  });
  const activeStepId = selectedStepId && filteredSteps.some((s) => s.id === selectedStepId)
    ? selectedStepId
    : (filteredSteps[0]?.id || "");

  if (stepRulerEl) {
    stepRulerEl.hidden = steps.length === 0;
    if (steps.length) {
      renderStepRuler(stepRulerEl, steps, {
        selectedId: activeStepId,
        onSelect: (step) => onSelectStep?.(step.id),
      });
    } else {
      stepRulerEl.empty();
    }
  }

  const wrap = stageEl.createDiv({ cls: "ad-ptb-focus" });
  const head = wrap.createDiv({ cls: "ad-ptb-focus__head" });
  const backBtn = head.createEl("button", {
    cls: "ad-btn ad-btn--xs ad-ptb-focus__back",
    text: `← ${t("返回")}`,
    attr: { type: "button" },
  });
  backBtn.addEventListener("click", () => onBack?.());
  const cleanFocusTitle = cleanDisplayTaskTitle(task.title, {
    projectName: task.projectName,
    hasPriorityBadge: false,
  }) || task.title || "";
  if (focusStack.length > 1) {
    const crumbs = head.createDiv({ cls: "ad-ptb-focus__crumbs" });
    focusStack.forEach((entry, idx) => {
      if (idx > 0) crumbs.createSpan({ cls: "ad-ptb-focus__crumbsep", text: "›" });
      const btn = crumbs.createEl("button", {
        cls: `ad-ptb-focus__crumb${idx === focusStack.length - 1 ? " is-current" : ""}`,
        text: truncate(entry.title || entry.key, 24),
        attr: { type: "button" },
      });
      if (idx < focusStack.length - 1) btn.addEventListener("click", () => onSelectBreadcrumb?.(idx));
    });
  }
  head.createEl("h3", { cls: "ad-ptb-focus__title", text: cleanFocusTitle });
  if (task.projectName) {
    head.createSpan({ cls: "ad-ptb-focus__proj", text: task.projectName });
  }
  const hasAiActs = ((task.kind !== "session" && !task.conflict && task.sourcePath) || cardContext?.canContinue) && cardContext?.plugin;
  let focusRefreshBtn = null;
  let focusRefreshIcon = null;
  if (hasAiActs || typeof onRefreshStatus === "function") {
    const aiActs = head.createDiv({ cls: "ad-ptb-focus__aiacts" });
    if (hasAiActs) {
      const grillBtn = aiActs.createEl("button", { cls: "ad-btn ad-btn--xs", text: "Grill-me", attr: { type: "button", title: t("发起追问澄清") } });
      grillBtn.addEventListener("click", () => triggerCardAiPrompt(cardContext.plugin, task, "grill-me"));
      const artBtn = aiActs.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("AI 拓展"), attr: { type: "button", title: t("基于卡片内容做结构化拓展") } });
      artBtn.addEventListener("click", () => triggerCardAiPrompt(cardContext.plugin, task, "articulate"));
    }
    if (typeof onRefreshStatus === "function") {
      focusRefreshBtn = aiActs.createEl("button", {
        cls: `ad-btn ad-btn--xs ad-ptb-focus__refresh${refreshingStatus ? " is-busy" : ""}`,
        attr: { type: "button", title: t("重新扫描会话运行状态并刷新看板"), "aria-label": t("刷新状态") },
      });
      focusRefreshBtn.disabled = Boolean(refreshingStatus);
      focusRefreshIcon = focusRefreshBtn.createSpan({
        cls: `ad-ptb-focus__refresh-ico${refreshingStatus ? " ad-spin" : ""}`,
        attr: { "aria-hidden": "true" },
      });
      setLucide(focusRefreshIcon, "refresh-cw");
      focusRefreshBtn.createSpan({ text: t("刷新状态") });
      focusRefreshBtn.addEventListener("click", () => onRefreshStatus());
    }
  }

  const body = wrap.createDiv({ cls: "ad-ptb-focus__body" });
  const ratio = clampRatio(splitRatio);
  body.style?.setProperty?.("--ad-focus-left", `${ratio}%`);

  const left = body.createDiv({ cls: "ad-ptb-focus__left" });
  const leftCard = createBoardCard(left, cardHandlers);
  updateBoardCard(leftCard, task, {
    ...cardContext,
    viewMode: "focus",
    recordsExpanded: steps.length ? false : cardContext?.recordsExpanded,
    stepDesc: timelineOrder === "desc",
  });

  if (childTasks.length || (task.kind !== "session" && !task.conflict && typeof onAddSubtask === "function")) {
    const subSec = left.createDiv({ cls: "ad-ptb-focus__subtasks" });
    const subHead = subSec.createDiv({ cls: "ad-ptb-focus__subhead" });
    subHead.createSpan({ cls: "ad-ptb-section__title", text: t("子任务下钻 ({n})", { n: childTasks.length }) });
    if (childTasks.length) {
      const subList = subSec.createDiv({ cls: "ad-ptb-focus__sublist" });
      for (const ch of childTasks) {
        const isSubOpen = Boolean(expandedSubtaskKeys?.has?.(ch.key));
        const subCard = subList.createDiv({
          cls: `ad-ptb-focus__subcard${isSubOpen ? " is-expanded" : ""}`,
          attr: { "data-subtask-key": ch.key },
        });
        const bar = subCard.createDiv({ cls: "ad-ptb-focus__subcard-bar" });
        const row = bar.createEl("button", {
          cls: "ad-ptb-focus__subrow",
          attr: { type: "button", "aria-expanded": isSubOpen ? "true" : "false" },
        });
        const chev = row.createSpan({ cls: "ad-ptb-focus__subcard-chev", attr: { "aria-hidden": "true" } });
        setLucide(chev, isSubOpen ? "chevron-down" : "chevron-right");
        row.createSpan({ cls: "ad-ptb-focus__subkw", text: ch.kw || "TODO" });
        row.createSpan({ cls: "ad-ptb-focus__subtitle", text: truncate(ch.title || "", 60) });
        row.addEventListener("click", () => (onToggleSubtask ? onToggleSubtask(ch.key) : onZoomChild?.(ch.key)));
        const goBtn = bar.createEl("button", {
          cls: "ad-ptb-focus__subgo",
          text: "↳",
          attr: { type: "button", title: t("下钻查看子任务"), "aria-label": t("下钻查看子任务") },
        });
        goBtn.addEventListener("click", (e) => {
          e?.stopPropagation?.();
          onZoomChild?.(ch.key);
        });
        const subBody = subCard.createDiv({ cls: "ad-ptb-focus__subbody" });
        subBody.hidden = !isSubOpen;
        const summary = ch.excerpt ? formatDisplaySummary(ch.excerpt) : "";
        const descEl = subBody.createDiv({ cls: "ad-ptb-focus__subbody-desc" });
        renderBoardMarkdown(cardContext?.app, summary || t("暂无过程摘要"), descEl, {
          sourcePath: ch.sourcePath || task.sourcePath,
          component: cardContext?.mdComponent,
          fallbackText: summary || t("暂无过程摘要"),
        });
        const metaParts = [];
        if (ch.agent) metaParts.push(ch.agent);
        if (ch.recordLines?.length) metaParts.push(t("📄 {n} 条记录", { n: ch.recordLines.length }));
        if (ch.sourcePath) metaParts.push(`${ch.sourcePath}:${(ch.line || 0) + 1}`);
        if (metaParts.length) {
          subBody.createDiv({ cls: "ad-ptb-focus__subbody-meta", text: metaParts.join(" · ") });
        }
        const subActs = subBody.createDiv({ cls: "ad-ptb-focus__subbody-acts" });
        const zoomBtn = subActs.createEl("button", {
          cls: "ad-btn ad-btn--xs",
          text: t("继续下钻"),
          attr: { type: "button" },
        });
        zoomBtn.addEventListener("click", () => onZoomChild?.(ch.key));
        if (ch.sourcePath && typeof onOpenSubtaskSource === "function") {
          const srcBtn = subActs.createEl("button", {
            cls: "ad-btn ad-btn--xs ad-btn--ghost",
            text: t("打开来源"),
            attr: { type: "button" },
          });
          srcBtn.addEventListener("click", () => onOpenSubtaskSource(ch));
        }
      }
    }
    if (task.kind !== "session" && !task.conflict && typeof onAddSubtask === "function") {
      const addInput = subSec.createEl("input", {
        cls: "ad-input ad-ptb-focus__subadd",
        attr: { type: "text", placeholder: t("+ 添加子任务（回车）…") },
      });
      addInput.addEventListener("keydown", async (e) => {
        if (e.key === "Enter" && !e.isComposing && addInput.value.trim()) {
          e.preventDefault();
          const val = addInput.value.trim();
          addInput.disabled = true;
          try {
            const ok = await onAddSubtask(val);
            if (ok !== false) addInput.value = "";
          } finally {
            addInput.disabled = false;
          }
        }
      });
    }
  }

  const splitter = body.createDiv({
    cls: "ad-ptb-focus__splitter",
    attr: { role: "separator", "aria-orientation": "vertical", "aria-label": t("调整批阅分栏宽度") },
  });
  let dragging = false;
  let lastRatio = ratio;
  const win = stageEl.ownerDocument?.defaultView || null;
  const moveSplit = (e) => {
    if (!dragging) return;
    const rect = body.getBoundingClientRect?.();
    if (!rect || !rect.width) return;
    lastRatio = clampRatio(((e.clientX - rect.left) / rect.width) * 100);
    body.style?.setProperty?.("--ad-focus-left", `${lastRatio}%`);
  };
  const endSplit = () => {
    if (!dragging) return;
    dragging = false;
    win?.removeEventListener?.("pointermove", moveSplit);
    win?.removeEventListener?.("pointerup", endSplit);
    onResizeSplit?.(lastRatio);
  };
  splitter.addEventListener("pointerdown", (e) => {
    e?.preventDefault?.();
    dragging = true;
    win?.addEventListener?.("pointermove", moveSplit);
    win?.addEventListener?.("pointerup", endSplit);
  });

  const right = body.createDiv({ cls: "ad-ptb-focus__right" });
  const tlBar = right.createDiv({ cls: "ad-ptb-focus__tlbar" });
  const orderBtn = tlBar.createEl("button", {
    cls: "ad-btn ad-btn--xs ad-ptb-focus__order",
    text: timelineOrder === "desc" ? t("新 ↓ 旧") : t("旧 ↓ 新"),
    attr: { type: "button", title: t("切换时间轴排序方向") },
  });
  orderBtn.addEventListener("click", () => onToggleOrder?.());

  const filters = tlBar.createDiv({ cls: "ad-ptb-focus__filters" });
  for (const [id, label] of [
    ["all", t("全部步骤")],
    ["question", t("❓ 提问")],
    ["answer", t("💬 问答")],
  ]) {
    const chip = filters.createEl("button", {
      cls: `ad-chip ad-ptb-focus__chip${timelineFilter === id ? " is-on" : ""}`,
      text: label,
      attr: { type: "button" },
    });
    chip.dataset.filter = id;
    chip.addEventListener("click", () => onChangeFilter?.(id));
  }

  const list = right.createDiv({ cls: "ad-ptb-focus__steps" });
  const stepEls = new Map();
  stageEl._stepEls = stepEls;
  if (filteredSteps.length && typeof onToggleAllSteps === "function") {
    const allOpen = filteredSteps.every((s) => expandedStepIds?.has?.(s.id));
    const toggleAllBtn = tlBar.createEl("button", {
      cls: "ad-btn ad-btn--xs ad-ptb-focus__toggleall",
      text: allOpen ? t("全部折叠") : t("全部展开"),
      attr: { type: "button" },
    });
    toggleAllBtn.addEventListener("click", () => onToggleAllSteps(filteredSteps.map((s) => s.id), !allOpen));
  }
  if (!filteredSteps.length) {
    list.createEl("p", { cls: "ad-project-task-board__empty", text: t("当前筛选下暂无过程记录") });
  } else {
    const page = paginateSummaryList(filteredSteps, {
      maxVisible: 8,
      expanded: inPlaceExpanded,
      desc: timelineOrder === "desc",
    });
    for (const seg of page.segments) {
      if (seg.type === "more") {
        const more = list.createEl("button", {
          cls: "ad-ptb-card__more-dots",
          text: t("…… 展开其余 {n} 条", { n: seg.count }),
          attr: { type: "button" },
        });
        more.addEventListener("click", () => onExpandSteps?.());
      } else {
        const step = seg.item;
        const isOpen = Boolean(expandedStepIds?.has?.(step.id));
        const row = list.createDiv({
          cls: `ad-ptb-focus__step is-subcard${step.id === activeStepId ? " is-selected" : ""}${isOpen ? " is-expanded" : ""}`,
          attr: { "data-step-id": step.id, "data-kind": step.kind },
        });
        stepEls.set(step.id, row);
        const headBtn = row.createEl("button", {
          cls: "ad-ptb-focus__subcard-head",
          attr: { type: "button", "aria-expanded": isOpen ? "true" : "false" },
        });
        const chev = headBtn.createSpan({ cls: "ad-ptb-focus__subcard-chev", attr: { "aria-hidden": "true" } });
        setLucide(chev, isOpen ? "chevron-down" : "chevron-right");
        headBtn.createSpan({ cls: "ad-ptb-focus__step-idx", text: `#${step.index + 1}` });
        const summaryRaw = String(step.text || step.label || "").replace(/^\s*(?:❓|⚠️?|💬)\s*/u, "").trim();
        headBtn.createSpan({ cls: "ad-ptb-focus__subcard-summary", text: truncate(summaryRaw || step.text || step.label, 72) });
        if (step.kind === "question") headBtn.createSpan({ cls: "ad-ptb-focus__subcard-tag", text: "❓" });
        else if (step.kind === "error") headBtn.createSpan({ cls: "ad-ptb-focus__subcard-tag", text: "⚠" });
        else if (step.kind === "answer") headBtn.createSpan({ cls: "ad-ptb-focus__subcard-tag", text: "💬" });
        const stepTextEl = row.createDiv({ cls: "ad-ptb-focus__step-text ad-ptb-focus__subcard-body" });
        stepTextEl.hidden = !isOpen;
        renderBoardMarkdown(cardContext?.app, step.text, stepTextEl, {
          sourcePath: task.sourcePath,
          component: cardContext?.mdComponent,
          fallbackText: step.text,
        });
        const handleToggle = () => (onToggleStep ? onToggleStep(step.id) : onSelectStep?.(step.id));
        headBtn.addEventListener("click", handleToggle);
        row.addEventListener("click", (e) => {
          if (e?.target?.closest?.("button, a, .ad-ptb-focus__subcard-body")) return;
          handleToggle();
        });
      }
    }
  }

  return { card: leftCard, stepEls, refreshBtn: focusRefreshBtn, refreshIcon: focusRefreshIcon };
}

/**
 * Build arguments for `renderFocusReview` from live board state and snapshot items.
 */
export function buildBoardFocusReviewArgs(board, task, itemsAll, profilesByKey, pb) {
  if (!board._focusStack.includes(task.key)) board._focusStack = [task.key];
  const focusStack = board._focusStack.map((k) => {
    const it = itemsAll.find((x) => x.key === k);
    return { key: k, title: it?.title || k };
  });
  const childTasks = task.kind === "session"
    ? []
    : itemsAll.filter((it) => it.kind !== "session" && it.sourcePath === task.sourcePath && it.parentLine === task.line);
  const effLayout = typeof board._effectiveLayout === "function" ? board._effectiveLayout(pb) : pb;
  const order = board._timelineOrder || effLayout.timelineOrder || pb.timelineOrder || "asc";
  return {
    task,
    cardContext: board._buildCardContext(task, profilesByKey, pb),
    cardHandlers: board._cardHandlers(),
    focusStack,
    childTasks,
    timelineOrder: order,
    timelineFilter: board._timelineFilter,
    selectedStepId: board._selectedStepId,
    inPlaceExpanded: board._inPlaceExpanded.has(task.key),
    expandedStepIds: board._focusExpandedSteps,
    expandedSubtaskKeys: board._focusExpandedSubtasks,
    splitRatio: board._focusSplitRatio,
    refreshingStatus: Boolean(board._refreshingStatus),
    onBack: () => board._exitZoomFocus(-1),
    onSelectBreadcrumb: (idx) => board._exitZoomFocus(idx),
    onZoomChild: (childKey) => board._zoomIntoCard(childKey),
    onToggleSubtask: (childKey) => {
      if (board._focusExpandedSubtasks.has(childKey)) board._focusExpandedSubtasks.delete(childKey);
      else board._focusExpandedSubtasks.add(childKey);
      board._lastRenderSig = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onOpenSubtaskSource: (ch) => { void board._openSource?.({ _task: ch }); },
    onAddSubtask: task.kind === "session" ? null : async (title) => {
      await board._index.addSubtask(task, title);
      if (!board._closed) await board.refresh({ force: true });
      return true;
    },
    onToggleOrder: () => {
      const next = order === "desc" ? "asc" : "desc";
      board._timelineOrder = next;
      board._lastRenderSig = "";
      if (board._projectLayoutOverride) {
        board._projectLayoutOverride.timelineOrder = next;
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      } else {
        board._mutateBoardSettings((s) => { s.timelineOrder = next; }, { rerender: true });
      }
    },
    onChangeFilter: (filterId) => {
      board._timelineFilter = filterId;
      board._lastRenderSig = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onSelectStep: (stepId) => {
      board._selectedStepId = stepId;
      board._focusExpandedSteps.add(stepId);
      board._lastRenderSig = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
      let stepEls = board._stageEl?._stepEls;
      if (!stepEls?.has(stepId)) {
        board._timelineFilter = "all";
        board._inPlaceExpanded.add(task.key);
        board._lastRenderSig = "";
        if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
        stepEls = board._stageEl?._stepEls;
      }
      const stepEl = stepEls?.get(stepId);
      if (stepEl) flashRulerTarget(stepEl, { block: "start", selectedClass: "is-selected", siblings: stepEls.values() });
    },
    onToggleStep: (stepId) => {
      board._selectedStepId = stepId;
      if (board._focusExpandedSteps.has(stepId)) board._focusExpandedSteps.delete(stepId);
      else board._focusExpandedSteps.add(stepId);
      board._lastRenderSig = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onToggleAllSteps: (stepIds, expand) => {
      if (expand) {
        for (const id of stepIds) board._focusExpandedSteps.add(id);
      } else {
        for (const id of stepIds) board._focusExpandedSteps.delete(id);
      }
      board._lastRenderSig = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onExpandSteps: () => {
      board._inPlaceExpanded.add(task.key);
      board._lastRenderSig = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
    onRefreshStatus: () => { void board.refreshStatus?.(); },
    onResizeSplit: (ratio) => {
      board._focusSplitRatio = ratio;
      board._lastRenderSig = "";
      if (board._lastSnapshot) board._renderSnapshot(board._lastSnapshot);
    },
  };
}
