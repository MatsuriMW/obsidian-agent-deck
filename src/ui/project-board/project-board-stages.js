// Workbench stage & filter-bar renderers (Decision, Progress, Publish, Agents, Estimate, and Agent filter bar).
import { AGENTS, AGENT_ORDER } from "../../constants.js";
import { t } from "../../i18n.js";
import { agentIcon, setLucide } from "../icons.js";
import { collectAgentSummaries, groupRulerBars } from "../../projects/attention-model.js";
import { createBoardCard, updateBoardCard } from "./project-board-cards.js";
import { formatEstimateMinutes } from "../../projects/task-model.js";

/**
 * Render the Agent filter chip bar for project & cross-project workbench views.
 */
export function renderAgentBar(host, itemsAllNoAgent, profilesByKey, {
  show = false,
  agentFilter = "all",
  onSelect,
} = {}) {
  if (!host) return agentFilter;
  host.hidden = !show;
  if (!show) return agentFilter;
  const summary = collectAgentSummaries(itemsAllNoAgent, profilesByKey);
  const chips = [
    { id: "all", label: t("全部 Agent"), total: summary.total, attention: summary.attention, failed: summary.failed },
    ...summary.agents.map((a) => ({
      id: a.id,
      label: AGENTS[a.id]?.name || a.id,
      total: a.total,
      attention: a.attention,
      failed: a.failed,
    })),
    ...(summary.unassigned?.total > 0
      ? [{
        id: "__unassigned__",
        label: t("未指定 Agent"),
        total: summary.unassigned.total,
        attention: summary.unassigned.attention,
        failed: summary.unassigned.failed,
      }]
      : []),
  ];
  const activeFilter = (agentFilter !== "all" && !chips.some((c) => c.id === agentFilter)) ? "all" : agentFilter;
  host.empty();
  for (const c of chips) {
    const btn = host.createEl("button", {
      cls: `ad-chip ad-ptb-agentchip${activeFilter === c.id ? " is-on" : ""}`,
      attr: { type: "button" },
    });
    if (c.id !== "all" && c.id !== "__unassigned__") agentIcon(btn.createSpan({ cls: "ad-ptb-agentchip__ico" }), c.id);
    btn.createSpan({ text: c.label });
    const countText = c.attention > 0 ? `${c.attention}/${c.total}` : String(c.total);
    btn.createSpan({
      cls: `ad-ptb-agentchip__cnt${c.failed > 0 ? " is-bad" : (c.attention > 0 ? " is-warn" : "")}`,
      text: countText,
    });
    btn.addEventListener("click", () => onSelect?.(c.id));
  }
  return activeFilter;
}

function appendStageCards(container, items, { cardEls, handlers, buildCardContext }) {
  const list = container.createDiv({ cls: "ad-ptb-stack" });
  for (const item of items) {
    const card = createBoardCard(list, handlers);
    cardEls?.set(item.key, card);
    updateBoardCard(card, item, buildCardContext(item));
  }
  return list;
}

export function renderDecisionStage(stageEl, {
  itemsScoped,
  profilesByKey,
  pb,
  frozenOrder,
  cardEls,
  handlers,
  buildCardContext,
  sessionDecided = [],
  onUndoDecision,
}) {
  stageEl.empty();
  const att = itemsScoped.filter((it) => profilesByKey.get(it.key)?.segment === "attention");
  const orderedGroups = groupRulerBars(
    att.map((it) => profilesByKey.get(it.key)),
    { manualOrder: pb.manualOrder || {}, frozenOrder, groupBy: "single" },
  );
  const orderedKeys = orderedGroups[0]?.bars.map((b) => b.key) || [];
  const byKey = new Map(att.map((it) => [it.key, it]));
  const pending = orderedKeys.map((k) => byKey.get(k)).filter(Boolean);

  const pendingSec = stageEl.createDiv({ cls: "ad-ptb-section" });
  const pHead = pendingSec.createDiv({ cls: "ad-ptb-section__head" });
  pHead.createSpan({ cls: "ad-ptb-section__title", text: t("待决策与阻塞队列") });
  pHead.createSpan({ cls: "ad-project-task-board__count", text: String(pending.length) });

  if (!pending.length) {
    const zero = pendingSec.createDiv({ cls: "ad-ptb-zero" });
    setLucide(zero.createSpan({ cls: "ad-ptb-zero__ico" }), "check-circle-2");
    zero.createSpan({ cls: "ad-ptb-zero__text", text: t("✓ 已清零 · 当前没有待审批或异常阻塞任务") });
  } else {
    appendStageCards(pendingSec, pending, { cardEls, handlers, buildCardContext });
  }

  if (sessionDecided.length) {
    const decSec = stageEl.createDiv({ cls: "ad-ptb-section ad-ptb-decided" });
    const dHead = decSec.createDiv({ cls: "ad-ptb-section__head" });
    dHead.createSpan({ cls: "ad-ptb-section__title", text: t("已决策记录") });
    dHead.createSpan({ cls: "ad-project-task-board__count", text: String(sessionDecided.length) });
    const dList = decSec.createDiv({ cls: "ad-ptb-decided__list" });
    for (const rec of [...sessionDecided].reverse()) {
      const row = dList.createDiv({ cls: "ad-ptb-decided__row" });
      row.createSpan({ cls: "ad-ptb-decided__kw", text: `${rec.prevKw} → ${rec.nextKw}` });
      row.createSpan({ cls: "ad-ptb-decided__title", text: rec.title });
      const undoBtn = row.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("撤回"), attr: { type: "button" } });
      undoBtn.addEventListener("click", () => onUndoDecision?.(rec));
    }
  }
}

export function renderProgressStage(stageEl, {
  itemsScoped,
  wipLimit = 0,
  altitude = 0,
  cardEls,
  handlers,
  buildCardContext,
}) {
  stageEl.empty();
  const doing = itemsScoped.filter((it) => it.column === "doing");
  const limit = Number(wipLimit) > 0 ? Number(wipLimit) : 0;

  if (altitude >= 1 && limit > 0 && doing.length) {
    const executing = [];
    const queued = [];
    for (const item of doing) {
      if (item.runtimeState === "queued" || executing.length >= limit) queued.push(item);
      else executing.push(item);
    }
    const exSec = stageEl.createDiv({ cls: "ad-ptb-section" });
    const exHead = exSec.createDiv({ cls: "ad-ptb-section__head" });
    exHead.createSpan({ cls: "ad-ptb-section__title", text: t("正在执行 ({n}/{limit})", { n: executing.length, limit }) });
    appendStageCards(exSec, executing, { cardEls, handlers, buildCardContext });
    if (queued.length) {
      const qSec = stageEl.createDiv({ cls: "ad-ptb-section" });
      qSec.createDiv({ cls: "ad-ptb-section__head" }).createSpan({ cls: "ad-ptb-section__title", text: t("排队等待 ({n})", { n: queued.length }) });
      appendStageCards(qSec, queued, { cardEls, handlers, buildCardContext });
    }
    return;
  }

  const runSec = stageEl.createDiv({ cls: "ad-ptb-section" });
  const rHead = runSec.createDiv({ cls: "ad-ptb-section__head" });
  rHead.createSpan({ cls: "ad-ptb-section__title", text: t("进行中") });
  rHead.createSpan({ cls: "ad-project-task-board__count", text: String(doing.length) });
  if (!doing.length) {
    runSec.createEl("p", { cls: "ad-project-task-board__empty", text: t("当前没有进行中任务") });
  } else {
    appendStageCards(runSec, doing, { cardEls, handlers, buildCardContext });
  }
}

export function renderPublishStage(stageEl, {
  project,
  projects,
  itemsScoped,
  publishDraft,
  resolveWritableProject,
  onAddTodo,
  openWorkbench,
  onError,
  cardEls,
  handlers,
  buildCardContext,
}) {
  stageEl.empty();
  const composer = stageEl.createDiv({ cls: "ad-ptb-composer" });
  const titleInput = composer.createEl("input", {
    cls: "ad-input ad-ptb-composer__input",
    attr: { type: "text", placeholder: t("输入待派发任务或目标…") },
  });
  titleInput.value = publishDraft.title;
  titleInput.addEventListener("input", () => { publishDraft.title = titleInput.value; });

  const bar = composer.createDiv({ cls: "ad-ptb-composer__bar" });
  let projSelect = null;
  if (project.isAll && projects.length) {
    projSelect = bar.createEl("select", { cls: "ad-select ad-select--xs" });
    for (const p of projects) projSelect.createEl("option", { text: p.name, value: p.id });
    projSelect.value = publishDraft.projectId || projects[0].id;
    projSelect.addEventListener("change", () => { publishDraft.projectId = projSelect.value; });
  }
  const agentSel = bar.createEl("select", { cls: "ad-select ad-select--xs" });
  agentSel.createEl("option", { text: t("不指定 Agent"), value: "" });
  for (const id of AGENT_ORDER) agentSel.createEl("option", { text: AGENTS[id]?.name || id, value: id });
  agentSel.value = publishDraft.agent;
  agentSel.addEventListener("change", () => { publishDraft.agent = agentSel.value; });

  const kwSel = bar.createEl("select", { cls: "ad-select ad-select--xs" });
  kwSel.createEl("option", { text: "TODO", value: "TODO" });
  kwSel.createEl("option", { text: "todo4AI", value: "todo4AI" });
  kwSel.value = publishDraft.keyword;
  kwSel.addEventListener("change", () => { publishDraft.keyword = kwSel.value; });

  const addBtn = bar.createEl("button", { cls: "ad-btn ad-btn--xs ad-btn--cta", text: t("加入队列"), attr: { type: "button" } });
  addBtn.addEventListener("click", async () => {
    const val = titleInput.value.trim();
    const targetProj = resolveWritableProject(projSelect?.value || publishDraft.projectId);
    if (!val || !targetProj) return;
    addBtn.disabled = true;
    try {
      await onAddTodo(targetProj, val, {
        keyword: kwSel.value,
        agent: agentSel.value,
        onCommitted: () => {
          publishDraft.title = "";
          titleInput.value = "";
        },
      });
    } catch (error) {
      onError?.(error);
    } finally {
      addBtn.disabled = false;
    }
  });

  if (typeof openWorkbench === "function") {
    const wbBtn = bar.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("交给小队拆解"), attr: { type: "button" } });
    wbBtn.addEventListener("click", () => {
      const targetProj = resolveWritableProject(projSelect?.value || publishDraft.projectId);
      openWorkbench({
        projectName: targetProj?.name || "",
        cwd: targetProj?.cwd || "",
        path: targetProj?.notePath || "",
        goal: titleInput.value.trim(),
      });
    });
  }

  const todos = itemsScoped.filter((it) => it.column === "todo");
  const sec = stageEl.createDiv({ cls: "ad-ptb-section" });
  const head = sec.createDiv({ cls: "ad-ptb-section__head" });
  head.createSpan({ cls: "ad-ptb-section__title", text: t("待派发队列") });
  head.createSpan({ cls: "ad-project-task-board__count", text: String(todos.length) });
  if (!todos.length) {
    sec.createEl("p", { cls: "ad-project-task-board__empty", text: t("当前没有待派发任务") });
  } else {
    appendStageCards(sec, todos, { cardEls, handlers, buildCardContext });
  }
}

export function renderAgentsStage(stageEl, {
  itemsScoped,
  profilesByKey,
  settledOpenSet = new Set(),
  onToggleSettled,
  cardEls,
  handlers,
  buildCardContext,
}) {
  stageEl.empty();
  if (!itemsScoped.length) {
    stageEl.createEl("p", { cls: "ad-project-task-board__empty", text: t("当前筛选下没有关联任务或会话") });
    return;
  }
  const byAgent = new Map();
  for (const item of itemsScoped) {
    const id = item.agent || "__unassigned__";
    if (!byAgent.has(id)) byAgent.set(id, []);
    byAgent.get(id).push(item);
  }
  const summary = collectAgentSummaries(itemsScoped, profilesByKey);
  const groupIds = summary.agents.map((a) => a.id).filter((id) => byAgent.has(id));
  if (byAgent.has("__unassigned__")) groupIds.push("__unassigned__");

  const sortItems = (list) => [...list].sort((a, b) => {
    const ha = profilesByKey.get(a.key)?.height || 0;
    const hb = profilesByKey.get(b.key)?.height || 0;
    return (hb - ha) || ((Number(b.sortTs) || 0) - (Number(a.sortTs) || 0));
  });

  for (const id of groupIds) {
    const items = byAgent.get(id) || [];
    const active = sortItems(items.filter((it) => profilesByKey.get(it.key)?.segment !== "settled"));
    const settled = sortItems(items.filter((it) => profilesByKey.get(it.key)?.segment === "settled"));
    const sec = stageEl.createDiv({ cls: "ad-ptb-section ad-ptb-agentgrp" });
    sec.dataset.agentGroup = id;
    const head = sec.createDiv({ cls: "ad-ptb-agentgrp__head" });
    if (id !== "__unassigned__") agentIcon(head.createSpan({ cls: "ad-ptb-agentgrp__ico" }), id);
    head.createSpan({ cls: "ad-ptb-agentgrp__name", text: id === "__unassigned__" ? t("未绑定") : (AGENTS[id]?.name || id) });
    head.createSpan({ cls: "ad-project-task-board__count", text: String(items.length) });
    if (active.length) appendStageCards(sec, active, { cardEls, handlers, buildCardContext });
    if (settled.length) {
      if (active.length && settled.length > 2) {
        const isOpen = settledOpenSet.has(id);
        const foldBtn = sec.createEl("button", {
          cls: "ad-ptb-foldbtn",
          text: `${isOpen ? "▾" : "▸"} ${t("已完成")} (${settled.length})`,
          attr: { type: "button", "aria-expanded": String(isOpen) },
        });
        foldBtn.addEventListener("click", () => onToggleSettled?.(id));
        if (isOpen) appendStageCards(sec, settled, { cardEls, handlers, buildCardContext });
      } else {
        appendStageCards(sec, settled, { cardEls, handlers, buildCardContext });
      }
    }
  }
}

/**
 * Render the "预估时间" grouping view with honest totals (no synthetic estimates).
 */
export function renderEstimateStage(stageEl, {
  itemsScoped = [],
  cardMeta = {},
  cardEls,
  handlers,
  buildCardContext,
  createCard,
  updateCard,
  onQuickEstimate,
} = {}) {
  if (!stageEl) return;
  stageEl.empty();
  const estOf = (it) => {
    const m = Number(it.estimateMinutes) || Number(cardMeta?.[it.key]?.estimateMinutes) || 0;
    return m > 0 ? m : 0;
  };
  const open = itemsScoped.filter((it) => it.column !== "done" && it.kw !== "CANCELLED");
  const done = itemsScoped.filter((it) => !open.includes(it));

  const buckets = [
    { id: "quick", label: t("快赢（≤ 30m）"), items: [] },
    { id: "medium", label: t("标准块（31m – 1.5h）"), items: [] },
    { id: "deep", label: t("深度块（> 1.5h）"), items: [] },
    { id: "unset", label: t("未估时"), items: [] },
  ];
  let totalMinutes = 0;
  let estimatedCount = 0;
  for (const it of open) {
    const mins = estOf(it);
    if (mins > 0) {
      totalMinutes += mins;
      estimatedCount += 1;
      if (mins <= 30) buckets[0].items.push(it);
      else if (mins <= 90) buckets[1].items.push(it);
      else buckets[2].items.push(it);
    } else {
      buckets[3].items.push(it);
    }
  }

  const summaryBar = stageEl.createDiv({ cls: "ad-ptb-est-summary" });
  summaryBar.createSpan({
    cls: "ad-ptb-est-summary__total",
    text: estimatedCount > 0
      ? t("已估时 {n}/{total} 项 · 合计 {time}", { n: estimatedCount, total: open.length, time: formatEstimateMinutes(totalMinutes) })
      : t("未设预估时间（共 {total} 项未完成，仅统计显式估时）", { total: open.length }),
  });

  if (!open.length) {
    const zero = stageEl.createDiv({ cls: "ad-ptb-zero" });
    setLucide(zero.createSpan({ cls: "ad-ptb-zero__ico" }), "clock");
    zero.createSpan({ cls: "ad-ptb-zero__text", text: t("当前没有未完成任务") });
  }

  for (const b of buckets) {
    if (!b.items.length) continue;
    const sec = stageEl.createDiv({ cls: "ad-ptb-section" });
    const head = sec.createDiv({ cls: "ad-ptb-section__head" });
    head.createSpan({ cls: "ad-ptb-section__title", text: b.label });
    head.createSpan({ cls: "ad-project-task-board__count", text: String(b.items.length) });
    const stack = sec.createDiv({ cls: "ad-ptb-stack" });
    for (const item of b.items) {
      if (typeof createCard !== "function" || typeof updateCard !== "function") continue;
      const card = createCard(stack, handlers);
      cardEls?.set(item.key, card);
      updateCard(card, item, buildCardContext(item));
      if (b.id === "unset" && item.kind !== "session" && !item.conflict && typeof onQuickEstimate === "function") {
        const quickRow = card.createDiv({ cls: "ad-ptb-est-quick" });
        quickRow.createSpan({ cls: "ad-ptb-est-quick__lbl", text: t("快速估时") });
        for (const [mins, lbl] of [[15, "15m"], [30, "30m"], [60, "1h"], [120, "2h"]]) {
          const qBtn = quickRow.createEl("button", { cls: "ad-chip ad-ptb-est-quick__btn", text: lbl, attr: { type: "button" } });
          qBtn.addEventListener("click", (e) => {
            e?.stopPropagation?.();
            void onQuickEstimate(item, mins);
          });
        }
      }
    }
  }

  if (done.length) {
    const dSec = stageEl.createDiv({ cls: "ad-ptb-section" });
    dSec.createDiv({ cls: "ad-ptb-section__head" }).createSpan({ cls: "ad-ptb-section__title", text: t("已完成 ({n})", { n: done.length }) });
  }
}
