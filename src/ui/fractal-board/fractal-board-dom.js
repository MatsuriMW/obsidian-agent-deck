// Pure DOM builders for the Fractal Kanban Board widget (zero CM6 or widget-class coupling).

import { AGENTS, truncate } from "../../constants.js";
import { t } from "../../i18n.js";
import {
  boardCardPinId,
  boardCardPinKey,
  delegableAgents,
  isTerminalWorkerState,
} from "../../projects/workbench.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { extractDayFromNotePath } from "../../projects/task-model.js";
import { projectFolderForName, resolveProjectForTask } from "../../projects/folders.js";

export const BOARD_CARD_MIME = "application/x-agent-deck-board-card";

const BOARD_ICON_RECTS = [
  ["2", "2.5", "3.5", "11"],
  ["6.5", "2.5", "3.5", "7.5"],
  ["11", "2.5", "3", "9.5"],
];

function appendBoardIconSvg(doc, parent) {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  svg.setAttribute("stroke-linejoin", "round");
  for (const [x, y, width, height] of BOARD_ICON_RECTS) {
    const r = doc.createElementNS(ns, "rect");
    r.setAttribute("x", x);
    r.setAttribute("y", y);
    r.setAttribute("width", width);
    r.setAttribute("height", height);
    r.setAttribute("rx", "1");
    svg.appendChild(r);
  }
  parent.appendChild(svg);
}

export function renderBoardToggleDom(doc, { mode, count, onToggle }) {
  const btn = doc.createElement("button");
  btn.type = "button";
  btn.className = `ad-board-toggle${mode === "board" ? " is-on" : ""}`;
  btn.title = mode === "board" ? t("切回大纲视图") : t("切换为分形看板（{n} 张子卡）", { n: count });
  btn.setAttribute("aria-label", btn.title);

  const ico = btn.appendChild(doc.createElement("span"));
  ico.className = "ad-board-toggle__ico";
  appendBoardIconSvg(doc, ico);

  const label = btn.appendChild(doc.createElement("span"));
  label.textContent = mode === "board" ? t("大纲") : t("看板 {n}", { n: count });

  btn.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
  btn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    onToggle();
  });
  return btn;
}

export function renderBoardBreadcrumbs(doc, wrap, { breadcrumbs, readOnly, canDispatch, onZoom }) {
  if (breadcrumbs.length <= 1) return;
  const crumbsEl = wrap.appendChild(doc.createElement("div"));
  crumbsEl.className = "ad-board__crumbs";
  breadcrumbs.forEach((crumb, idx) => {
    if (idx > 0) {
      const sep = crumbsEl.appendChild(doc.createElement("span"));
      sep.className = "ad-board__crumbsep";
      sep.textContent = "›";
    }
    const isLast = idx === breadcrumbs.length - 1;
    const btn = crumbsEl.appendChild(doc.createElement("button"));
    btn.type = "button";
    btn.className = `ad-board__crumb${isLast ? " is-current" : ""}`;
    btn.textContent = truncate(crumb.title, 28);
    if (!readOnly && !isLast && canDispatch) {
      btn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const nextStack = idx === 0 ? [] : breadcrumbs.slice(1, idx + 1).map((b) => b.key);
        onZoom(nextStack);
      });
    }
  });
}

export function renderBoardHeader(doc, wrap, { widget, onGroupBy, onOutline }) {
  const head = wrap.appendChild(doc.createElement("div"));
  head.className = "ad-board__head";
  const titleBox = head.appendChild(doc.createElement("div"));
  titleBox.className = "ad-board__titlebox";
  const titleEl = titleBox.appendChild(doc.createElement("div"));
  titleEl.className = "ad-board__title";
  titleEl.textContent = truncate(widget.model.title || t("分形看板"), 44);
  const progMeta = titleBox.appendChild(doc.createElement("div"));
  progMeta.className = "ad-board__progress";
  const bar = progMeta.appendChild(doc.createElement("span"));
  bar.className = "ad-board__progbar";
  const fill = bar.appendChild(doc.createElement("span"));
  fill.className = "ad-board__progfill";
  fill.style.width = `${widget.model.stats.progressPct}%`;
  const pct = progMeta.appendChild(doc.createElement("span"));
  pct.className = "ad-board__progtext";
  pct.textContent = `${widget.model.stats.done}/${widget.model.stats.total} · ${widget.model.stats.progressPct}%`;

  const actions = head.appendChild(doc.createElement("div"));
  actions.className = "ad-board__actions";

  if (widget.model.canGroupByChildren) {
    const nextMode = widget.model.groupBy === "children" ? "status" : "children";
    const grpBtn = actions.appendChild(doc.createElement("button"));
    grpBtn.type = "button";
    grpBtn.className = `ad-board__btn${widget.model.groupBy === "children" ? " is-primary" : ""}`;
    grpBtn.textContent = widget.model.groupBy === "children" ? t("按状态分列") : t("按子组分列");
    grpBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onGroupBy(nextMode);
    });
  }

  if (resolveKernelContext(widget.plugin).journal?.openProjectWorkbench && widget.sourcePath) {
    const planBtn = actions.appendChild(doc.createElement("button"));
    planBtn.type = "button";
    planBtn.className = "ad-board__btn";
    planBtn.textContent = t("小队 / 拆解");
    planBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      resolveKernelContext(widget.plugin).journal.openProjectWorkbench({ path: widget.sourcePath, line: widget.activeGroup.line });
    });
  }

  const uiCtx = resolveKernelContext(widget.plugin).ui;
  if (typeof uiCtx?.openProjectTaskBoard === "function" && widget.sourcePath && !extractDayFromNotePath(widget.sourcePath)) {
    const hostCtx = resolveKernelContext(widget.plugin).host;
    const app = hostCtx?.app;
    const settings = hostCtx?.settings;
    const file = app?.vault?.getAbstractFileByPath?.(widget.sourcePath);
    const fm = file ? app?.metadataCache?.getFileCache?.(file)?.frontmatter : null;
    const base = widget.sourcePath.split("/").pop().replace(/\.md$/i, "");
    const hasBacklink = Boolean(app?.metadataCache?.resolvedLinks && Object.entries(app.metadataCache.resolvedLinks).some(([src, targets]) => src !== widget.sourcePath && targets && Object.prototype.hasOwnProperty.call(targets, widget.sourcePath)));
    const isProject = fm?.private !== true && (
      String(fm?.type || "").trim().toLowerCase() === "project"
      || Boolean(projectFolderForName(settings, base))
      || Boolean(resolveProjectForTask({ settings, notePath: widget.sourcePath }))
      || hasBacklink
    );
    if (isProject) {
      const allProjBtn = actions.appendChild(doc.createElement("button"));
      allProjBtn.type = "button";
      allProjBtn.className = "ad-board__btn";
      allProjBtn.textContent = t("全项目看板");
      allProjBtn.title = t("打开项目任务看板");
      allProjBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        uiCtx.openProjectTaskBoard({ notePath: widget.sourcePath });
      });
    }
  }

  if (widget.model.todoDispatchCount > 0 && resolveKernelContext(widget.plugin).delegation?.dispatchBoardGroup && widget.sourcePath) {
    const runBtn = actions.appendChild(doc.createElement("button"));
    runBtn.type = "button";
    runBtn.className = "ad-board__btn is-primary";
    runBtn.textContent = t("派发 TODO ({n})", { n: widget.model.todoDispatchCount });
    runBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      resolveKernelContext(widget.plugin).delegation.dispatchBoardGroup(widget.sourcePath, widget.activeGroup.line, { model: widget.model });
    });
  }

  const backBtn = actions.appendChild(doc.createElement("button"));
  backBtn.type = "button";
  backBtn.className = "ad-board__btn";
  backBtn.textContent = t("切回大纲");
  backBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    onOutline();
  });
}

export function renderBoardWaveBanner(doc, wrap, { widget, readySortedAgents }) {
  if (!widget.bannerWave) return;
  const wave = widget.bannerWave;
  const stewardName = AGENTS[wave.steward?.agent]?.short || wave.steward?.agent || "Agent";
  const workers = wave.workers || [];
  const uniqWorkers = new Set([...(wave.completedWorkers || []), ...workers].map((w) => w.jobId || w.blockId || `${w.line}:${w.title}`));
  const settled = workers.filter((w) => isTerminalWorkerState(w.state)).length;
  const failedWorkers = workers.filter((w) => w.state === "error" || w.state === "cancelled");
  const bar = wrap.appendChild(doc.createElement("div"));
  bar.className = `ad-board__steward is-${wave.state}`;
  const info = bar.appendChild(doc.createElement("span"));
  info.className = "ad-board__steward-text";

  if (wave.state === "waiting") {
    const totalStages = Math.max(1, Number(wave.totalStages) || 1);
    const stage = Math.min(totalStages, Math.max(1, Number(wave.stage) || 1));
    if (totalStages > 1 && wave.steward?.enabled !== false) {
      info.textContent = t("🧭 阶段 {stage}/{total} · 队员已完成 {done}/{totalWorkers} · 完成后由 {agent} 汇总", {
        stage,
        total: totalStages,
        done: settled,
        totalWorkers: workers.length,
        agent: stewardName,
      });
    } else if (totalStages > 1) {
      info.textContent = t("🧭 阶段 {stage}/{total} · 队员已完成 {done}/{totalWorkers}", {
        stage,
        total: totalStages,
        done: settled,
        totalWorkers: workers.length,
      });
    } else {
      info.textContent = t("🧭 管家 {agent} 待命中 · 队员已完成 {done}/{total}", {
        agent: stewardName,
        done: settled,
        total: workers.length,
      });
    }
  } else if (wave.state === "running") {
    info.textContent = t("🧭 管家 {agent} 正在收集 {total} 位队员结果并推进（第 {round} 轮）…", {
      agent: stewardName,
      total: uniqWorkers.size || workers.length,
      round: wave.round || 1,
    });
  } else if (wave.state === "error") {
    const errShort = truncate(wave.error || t("未知错误"), 60);
    const batchPaused = (wave.queuedStages || []).length > 0 || (failedWorkers.length > 0 && !wave.steward?.jobId);
    info.textContent = wave.steward?.enabled === false
      ? t("⚠️ 第 {stage} 批执行异常：{err}", { stage: wave.stage || 1, err: errShort })
      : batchPaused
        ? t("⚠️ 第 {stage} 批暂停：{err}", { stage: wave.stage || 1, err: errShort })
        : t("⚠️ 管家 {agent} 汇总失败：{err}", { agent: stewardName, err: errShort });
  } else if (wave.state === "done") {
    const stages = Math.max(1, Number(wave.totalStages) || 1);
    const total = uniqWorkers.size || workers.length;
    const sumText = truncate(String(wave.summary || "").trim(), 90);
    if (wave.steward?.enabled !== false && sumText) {
      info.textContent = t("✅ 管家 {agent} 已完成汇总（{stages} 批 · {workers} 项）：{summary}", {
        agent: stewardName,
        stages,
        workers: total,
        summary: sumText,
      });
    } else if (wave.steward?.enabled !== false) {
      info.textContent = t("✅ 管家 {agent} 已完成汇总（{stages} 批 · {workers} 项）", {
        agent: stewardName,
        stages,
        workers: total,
      });
    } else {
      info.textContent = t("✅ 全部 {stages} 批协作子任务已完成（{workers} 项）", {
        stages,
        workers: total,
      });
    }
    if ((wave.nextTaskCount || 0) > 0) {
      info.textContent += t(" · 已生成 {n} 条下一轮 TODO", { n: wave.nextTaskCount });
    }
  }

  const barBtns = bar.appendChild(doc.createElement("div"));
  barBtns.className = "ad-board__actions";
  if ((wave.state === "waiting" || wave.state === "error") && failedWorkers.length > 0 && resolveKernelContext(widget.plugin).delegation?.retryFailedWaveWorkers) {
    const rfBtn = barBtns.appendChild(doc.createElement("button"));
    rfBtn.type = "button";
    rfBtn.className = "ad-board__btn is-primary";
    rfBtn.textContent = t("重派失败项 ({n})", { n: failedWorkers.length });
    rfBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      resolveKernelContext(widget.plugin).delegation.retryFailedWaveWorkers(wave.id);
    });
  }
  if (wave.state === "error" && (wave.queuedStages || []).length > 0 && workers.some((w) => w.state === "done") && resolveKernelContext(widget.plugin).delegation?.advanceWaveToNextStage) {
    const nextStageNo = wave.queuedStages[0].stage;
    const contBtn = barBtns.appendChild(doc.createElement("button"));
    contBtn.type = "button";
    contBtn.className = "ad-board__btn";
    contBtn.textContent = t("跳过失败继续第 {stage} 批", { stage: nextStageNo });
    contBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      resolveKernelContext(widget.plugin).delegation.advanceWaveToNextStage(wave.id, { force: true });
    });
  }
  if (wave.state === "waiting" && wave.steward?.enabled !== false && resolveKernelContext(widget.plugin).delegation?.runStewardWaveNow) {
    const nowBtn = barBtns.appendChild(doc.createElement("button"));
    nowBtn.type = "button";
    nowBtn.className = "ad-board__btn is-primary";
    nowBtn.textContent = t("立即汇总");
    nowBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      resolveKernelContext(widget.plugin).delegation.runStewardWaveNow(wave.id);
    });
  }
  if ((wave.state === "waiting" || wave.state === "running") && resolveKernelContext(widget.plugin).delegation?.cancelWorkbenchWave) {
    const stopBtn = barBtns.appendChild(doc.createElement("button"));
    stopBtn.type = "button";
    stopBtn.className = "ad-board__btn";
    stopBtn.textContent = wave.state === "running" ? t("停止管家") : t("取消管家");
    stopBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      resolveKernelContext(widget.plugin).delegation.cancelWorkbenchWave(wave.id);
    });
  }
  if (wave.state === "error") {
    const { ordered, labelOf } = readySortedAgents(widget.plugin);
    let retryAgent = wave.steward?.agent || "";
    if (ordered.length > 1) {
      const agentSel = barBtns.appendChild(doc.createElement("select"));
      agentSel.className = "ad-board__stewardsel";
      agentSel.title = t("切换管家 Agent");
      agentSel.setAttribute("aria-label", t("切换管家 Agent"));
      for (const id of ordered) {
        const opt = agentSel.appendChild(doc.createElement("option"));
        opt.value = id;
        opt.textContent = labelOf(id);
      }
      agentSel.value = ordered.includes(retryAgent) ? retryAgent : ordered[0];
      retryAgent = agentSel.value;
      agentSel.addEventListener("mousedown", (e) => e.stopPropagation());
      agentSel.addEventListener("click", (e) => e.stopPropagation());
      agentSel.addEventListener("change", (e) => {
        e.stopPropagation();
        retryAgent = agentSel.value;
      });
    }
    if (resolveKernelContext(widget.plugin).delegation?.retryStewardWave) {
      const retryBtn = barBtns.appendChild(doc.createElement("button"));
      retryBtn.type = "button";
      retryBtn.className = "ad-board__btn is-primary";
      retryBtn.textContent = wave.steward?.enabled === false ? t("启动管家汇总") : t("重试汇总");
      retryBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resolveKernelContext(widget.plugin).delegation.retryStewardWave(wave.id, { agent: retryAgent });
      });
    }
    if (resolveKernelContext(widget.plugin).delegation?.cancelWorkbenchWave) {
      const closeBtn = barBtns.appendChild(doc.createElement("button"));
      closeBtn.type = "button";
      closeBtn.className = "ad-board__btn";
      closeBtn.textContent = t("忽略");
      closeBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resolveKernelContext(widget.plugin).delegation.cancelWorkbenchWave(wave.id);
      });
    }
  }
  if (wave.state === "done") {
    const nextCount = Number(wave.nextTaskCount) || 0;
    const delegation = resolveKernelContext(widget.plugin).delegation;
    if (nextCount > 0 && delegation?.dispatchBoardGroup && wave.path) {
      const nextBtn = barBtns.appendChild(doc.createElement("button"));
      nextBtn.type = "button";
      nextBtn.className = "ad-board__btn is-primary";
      nextBtn.textContent = t("派发第 {round} 轮 ({n})", { round: (wave.round || 1) + 1, n: nextCount });
      nextBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        const line = widget.activeGroup?.line ?? widget.rootGroup?.line ?? -1;
        if (line >= 0) delegation.dispatchBoardGroup(wave.path, line, { model: widget.model });
      });
    }
    const stewardJob = wave.steward?.jobId ? delegation?.jobs?.[wave.steward.jobId] : null;
    if (stewardJob?.sessionId && resolveKernelContext(widget.plugin).delegation?.openConversation) {
      const viewBtn = barBtns.appendChild(doc.createElement("button"));
      viewBtn.type = "button";
      viewBtn.className = "ad-board__btn";
      viewBtn.textContent = t("正文");
      viewBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resolveKernelContext(widget.plugin).delegation.openConversation({ sid: stewardJob.sessionId, agent: stewardJob.agent || wave.steward?.agent });
      });
    }
    if (resolveKernelContext(widget.plugin).delegation?.dismissWorkbenchWave) {
      const dismissBtn = barBtns.appendChild(doc.createElement("button"));
      dismissBtn.type = "button";
      dismissBtn.className = "ad-board__btn";
      dismissBtn.textContent = t("收起");
      dismissBtn.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resolveKernelContext(widget.plugin).delegation.dismissWorkbenchWave(wave.id);
      });
    }
  }
}

export function renderBoardQuickAddBar(doc, wrap, { widget }) {
  const addAgents = resolveKernelContext(widget.plugin).tracking?.agentEnabled ? delegableAgents(widget.plugin) : [];
  const quickBar = wrap.appendChild(doc.createElement("div"));
  quickBar.className = "ad-board__quickadd";
  const addInput = quickBar.appendChild(doc.createElement("input"));
  addInput.type = "text";
  addInput.className = "ad-board__quickinput";
  addInput.placeholder = t("新增子卡到 {title}…（回车写入 TODO）", { title: truncate(widget.model.title, 18) });
  const addAgentSel = quickBar.appendChild(doc.createElement("select"));
  addAgentSel.className = "ad-board__quickselect";
  const emptyOpt = addAgentSel.appendChild(doc.createElement("option"));
  emptyOpt.value = "";
  emptyOpt.textContent = t("不指定 Agent");
  for (const id of addAgents) {
    const opt = addAgentSel.appendChild(doc.createElement("option"));
    opt.value = id;
    opt.textContent = AGENTS[id]?.short || id;
  }
  const addBtn = quickBar.appendChild(doc.createElement("button"));
  addBtn.type = "button";
  addBtn.className = "ad-board__btn";
  addBtn.textContent = t("+ 子卡");
  const submitNew = async () => {
    const val = addInput.value.trim();
    if (!val) return;
    addInput.value = "";
    try {
      await widget.addCard(val, "todo", addAgentSel.value);
    } catch (error) {
      resolveKernelContext(widget.plugin).host.notice?.(String(error?.message || error));
    }
  };
  addInput.addEventListener("mousedown", (e) => e.stopPropagation());
  addInput.addEventListener("click", (e) => e.stopPropagation());
  addAgentSel.addEventListener("mousedown", (e) => e.stopPropagation());
  addAgentSel.addEventListener("keydown", (e) => e.stopPropagation());
  addBtn.addEventListener("click", (e) => { e.preventDefault(); e.stopPropagation(); submitNew(); });
  addInput.addEventListener("keydown", (e) => {
    e.stopPropagation();
    if (e.key === "Enter" && !e.isComposing) { e.preventDefault(); submitNew(); }
  });
  return addAgents;
}

export function renderFractalBulkBar(doc, wrap, { widget, cardId, selection }) {
  const allCards = widget.model.columns.flatMap((col) => col.cards);
  const liveIds = new Set(allCards.map(cardId).filter(Boolean));
  for (const id of [...selection]) if (!liveIds.has(id)) selection.delete(id);

  const bulk = wrap.appendChild(doc.createElement("div"));
  bulk.className = "ad-board__bulk";
  bulk.hidden = true;
  const bulkCount = bulk.appendChild(doc.createElement("span"));
  bulkCount.className = "ad-board__bulkcount";
  const bulkActs = bulk.appendChild(doc.createElement("div"));
  bulkActs.className = "ad-board__bulkacts";

  const checkInputs = [];
  const colChecks = [];
  const statusButtons = [];
  let pinOnBtn = null;
  let pinOffBtn = null;
  let deleteBtn = null;
  let deleteArmed = false;
  let deleteTimer = 0;

  const disarmDelete = () => {
    deleteArmed = false;
    clearTimeout(deleteTimer);
    widget._deleteTimer = 0;
    if (deleteBtn) {
      deleteBtn.textContent = t("删除");
      deleteBtn.classList.remove("is-armed");
    }
  };
  const syncChecks = () => {
    for (const item of checkInputs) item.input.checked = selection.has(item.id);
    for (const item of colChecks) {
      const ids = item.col.cards.filter((card) => !card.isMirror).map(cardId).filter(Boolean);
      const selected = ids.filter((id) => selection.has(id)).length;
      item.input.checked = ids.length > 0 && selected === ids.length;
      item.input.indeterminate = selected > 0 && selected < ids.length;
      item.input.disabled = ids.length === 0;
    }
  };
  const syncBulk = () => {
    const selected = allCards.filter((card) => selection.has(cardId(card)));
    const editable = selected.filter((card) => !card.isMirror);
    bulk.hidden = selected.length === 0;
    bulkCount.textContent = t("已选 {n} 张", { n: selected.length });
    for (const btn of statusButtons) btn.disabled = editable.length === 0;
    if (pinOnBtn) pinOnBtn.disabled = selected.length === 0;
    if (pinOffBtn) pinOffBtn.disabled = selected.length === 0;
    if (deleteBtn) deleteBtn.disabled = editable.length === 0;
    if (!editable.length) disarmDelete();
    syncChecks();
  };
  widget._syncBulk = syncBulk;
  const bulkButton = (label, className = "ad-board__btn") => {
    const btn = bulkActs.appendChild(doc.createElement("button"));
    btn.type = "button";
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener("mousedown", (e) => e.stopPropagation());
    return btn;
  };

  for (const [keyword, label] of [["TODO", "TODO"], ["DOING", "DOING"], ["NEEDOK", t("待确认")], ["DONE", "DONE"]]) {
    const btn = bulkButton(label);
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      widget.applyBulkStatus(keyword);
    });
    statusButtons.push(btn);
  }
  pinOnBtn = bulkButton(t("置顶所选"));
  pinOnBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    widget.savePins(widget.selectedCards(), true);
  });
  pinOffBtn = bulkButton(t("取消置顶"));
  pinOffBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    widget.savePins(widget.selectedCards(), false);
  });
  deleteBtn = bulkButton(t("删除"), "ad-board__btn is-danger");
  deleteBtn.addEventListener("click", async (e) => {
    e.preventDefault();
    e.stopPropagation();
    const editable = widget.selectedCards().filter((card) => !card.isMirror);
    if (!editable.length) return;
    if (!deleteArmed) {
      deleteArmed = true;
      deleteBtn.textContent = t("确认删除 {n} 张", { n: editable.length });
      deleteBtn.classList.add("is-armed");
      clearTimeout(deleteTimer);
      deleteTimer = setTimeout(disarmDelete, 8000);
      widget._deleteTimer = deleteTimer;
      return;
    }
    disarmDelete();
    await widget.deleteSelectedCards();
  });
  const clearBtn = bulkButton(t("清空"));
  clearBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    selection.clear();
    disarmDelete();
    syncBulk();
  });

  return { checkInputs, colChecks, disarmDelete, syncBulk };
}

function attachColumnDragHandlers(colEl, col, widget) {
  colEl.addEventListener("dragover", (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes(BOARD_CARD_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = "move";
    colEl.classList.add("is-drop");
  });
  colEl.addEventListener("dragleave", (e) => {
    if (!colEl.contains(e.relatedTarget)) colEl.classList.remove("is-drop");
  });
  colEl.addEventListener("drop", (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes(BOARD_CARD_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    colEl.classList.remove("is-drop");
    try {
      const payload = JSON.parse(e.dataTransfer.getData(BOARD_CARD_MIME));
      if (!payload || !Number.isInteger(payload.line)) return;
      const cardObj = widget.model.columns.flatMap((c) => c.cards).find((c) => c.line === payload.line);
      if (!cardObj || cardObj.isMirror) return;
      if (widget.model.groupBy === "children" && Number.isInteger(col.targetParentLine)) {
        const last = col.cards[col.cards.length - 1];
        if (!last) widget.moveCardSafe(cardObj, { targetParentLine: col.targetParentLine });
        else widget.moveCardSafe(cardObj, { beforeLine: last.endLine + 1, targetParentLine: col.targetParentLine });
        return;
      }
      if (payload.column !== col.id) {
        const last = col.cards[col.cards.length - 1];
        if (!last) widget.moveCardSafe(cardObj, { targetColumn: col.id });
        else widget.moveCardSafe(cardObj, { targetColumn: col.id, beforeLine: last.endLine + 1 });
        return;
      }
      if (col.cards.length > 1) {
        const last = col.cards[col.cards.length - 1];
        if (last.line !== cardObj.line) widget.moveCardSafe(cardObj, { beforeLine: last.endLine + 1 });
      }
    } catch { /* ignore invalid drag payload */ }
  });
}

function attachCardDragHandlers(cardEl, colEl, col, card, widget) {
  cardEl.addEventListener("dragstart", (e) => {
    if (e.target?.tagName === "INPUT") {
      e.preventDefault();
      return;
    }
    e.stopPropagation();
    e.dataTransfer.setData(BOARD_CARD_MIME, JSON.stringify({ line: card.line, column: col.id }));
    e.dataTransfer.effectAllowed = "move";
    cardEl.classList.add("is-dragging");
  });
  cardEl.addEventListener("dragend", () => cardEl.classList.remove("is-dragging"));
  cardEl.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    e.stopPropagation();
    widget.openContextMenu(e, card);
  });
  cardEl.addEventListener("dragover", (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes(BOARD_CARD_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    const rect = cardEl.getBoundingClientRect();
    const after = e.clientY > rect.top + rect.height / 2;
    cardEl.classList.toggle("is-drop-after", after);
    cardEl.classList.toggle("is-drop-before", !after);
    colEl.classList.remove("is-drop");
  });
  cardEl.addEventListener("dragleave", () => {
    cardEl.classList.remove("is-drop-before", "is-drop-after");
  });
  cardEl.addEventListener("drop", (e) => {
    if (!e.dataTransfer || ![...e.dataTransfer.types].includes(BOARD_CARD_MIME)) return;
    e.preventDefault();
    e.stopPropagation();
    cardEl.classList.remove("is-drop-before", "is-drop-after");
    try {
      const payload = JSON.parse(e.dataTransfer.getData(BOARD_CARD_MIME));
      if (!payload || !Number.isInteger(payload.line) || payload.line === card.line) return;
      const dragged = widget.model.columns.flatMap((c) => c.cards).find((c) => c.line === payload.line);
      if (!dragged || dragged.isMirror) return;
      const rect = cardEl.getBoundingClientRect();
      const after = e.clientY > rect.top + rect.height / 2;
      const beforeLine = after ? (Number.isInteger(card.endLine) ? card.endLine + 1 : card.line + 1) : card.line;
      if (widget.model.groupBy === "children" && Number.isInteger(col.targetParentLine)) {
        widget.moveCardSafe(dragged, { beforeLine, targetParentLine: col.targetParentLine });
      } else {
        widget.moveCardSafe(dragged, { targetColumn: payload.column !== col.id ? col.id : "", beforeLine });
      }
    } catch { /* ignore */ }
  });
}

function renderBoardCard(doc, list, colEl, col, card, {
  widget, view, readOnly, addAgents, cardId, selection, disarmDelete, syncBulk, checkInputs, renderTasks, onZoom,
}) {
  const pinId = boardCardPinKey(card);
  const selectId = cardId(card);
  const pinned = widget.pinnedSet.has(pinId) || widget.pinnedSet.has(boardCardPinId(card));
  const cardEl = list.appendChild(doc.createElement("div"));
  cardEl.className = `ad-board__card${card.activeJob ? " is-live" : ""}${card.isMirror ? " is-mirror" : ""}${pinned ? " is-pinned" : ""}`;
  const isMobileRuntime = Boolean(widget?.plugin && resolveKernelContext(widget.plugin).host.isMobile) || process.platform === "mobile";
  cardEl.draggable = !isMobileRuntime && !readOnly && !card.isMirror;
  if (card.agent && AGENTS[card.agent]) {
    cardEl.style.setProperty("--ad-agent", AGENTS[card.agent].color);
    cardEl.style.setProperty("--ad-agent-soft", AGENTS[card.agent].soft);
  }
  if (!readOnly) attachCardDragHandlers(cardEl, colEl, col, card, widget);

  const topRow = cardEl.appendChild(doc.createElement("div"));
  topRow.className = "ad-board__cardtop";
  const lead = topRow.appendChild(doc.createElement("div"));
  lead.className = "ad-board__cardlead";
  const check = lead.appendChild(doc.createElement("input"));
  check.type = "checkbox";
  check.className = "ad-board__check";
  check.checked = selection.has(selectId);
  check.disabled = !selectId;
  check.title = t("选择卡片");
  check.setAttribute("aria-label", check.title);
  check.addEventListener("mousedown", (e) => e.stopPropagation());
  check.addEventListener("click", (e) => e.stopPropagation());
  check.addEventListener("dragstart", (e) => { e.preventDefault(); e.stopPropagation(); });
  check.addEventListener("change", (e) => {
    e.stopPropagation();
    if (!selectId) return;
    if (check.checked) selection.add(selectId);
    else selection.delete(selectId);
    disarmDelete();
    syncBulk();
  });
  checkInputs.push({ input: check, id: selectId });

  const title = lead.appendChild(doc.createElement("div"));
  title.className = "ad-board__cardtitle ad-board__md";
  title.title = card.isMirror && card.mirrorTarget?.path
    ? t("点击打开镜像源：{path}", { path: card.mirrorTarget.path })
    : t("点击切回大纲定位编辑");
  renderTasks.push(widget.renderMarkdown(card.titleMarkdown || card.title, title));
  title.addEventListener("click", (e) => {
    if (e.target?.closest?.("a, .internal-link, .external-link, .tag, .cm-hashtag")) return;
    e.preventDefault();
    e.stopPropagation();
    if (card.isMirror && card.mirrorTarget?.path && resolveKernelContext(widget.plugin).delegation?.openMirrorSource) {
      resolveKernelContext(widget.plugin).delegation.openMirrorSource(card.mirrorTarget.path, card.mirrorTarget.line);
    } else {
      widget.jumpTo(view, card.line);
    }
  });

  if (card.subBoardKey) {
    const zoomBtn = topRow.appendChild(doc.createElement("button"));
    zoomBtn.type = "button";
    zoomBtn.className = "ad-board__zoom";
    zoomBtn.textContent = `↳ ${card.childDoneCount}/${card.childCardCount}`;
    zoomBtn.title = t("下钻聚焦到子看板");
    zoomBtn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      onZoom([...(widget.pref.zoomStack || []), card.subBoardKey]);
    });
  } else if (card.queuedStage > 1) {
    const qBadge = topRow.appendChild(doc.createElement("span"));
    qBadge.className = "ad-board__stagebadge";
    qBadge.textContent = t("第 {n} 批待接力", { n: card.queuedStage });
  } else if (card.isMirror) {
    const mBadge = topRow.appendChild(doc.createElement("span"));
    mBadge.className = "ad-board__mirror";
    mBadge.textContent = t("镜像");
    mBadge.title = card.mirrorTarget?.path || `${card.mirror?.target}#${card.mirror?.blockId}`;
  }

  const pinBtn = topRow.appendChild(doc.createElement("button"));
  pinBtn.type = "button";
  pinBtn.className = `ad-board__pin${pinned ? " is-on" : ""}`;
  pinBtn.textContent = "📌";
  pinBtn.title = pinned ? t("取消置顶") : t("置顶（移到本列最前）");
  pinBtn.setAttribute("aria-label", pinBtn.title);
  pinBtn.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
  pinBtn.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation();
    widget.savePins([card], !pinned);
  });

  if (card.step || card.latestConclusion) {
    const noteText = card.step || card.latestConclusion;
    const note = cardEl.appendChild(doc.createElement("div"));
    note.className = "ad-board__cardnote ad-board__md";
    note.title = noteText;
    renderTasks.push(widget.renderMarkdown(noteText, note));
  }

  const foot = cardEl.appendChild(doc.createElement("div"));
  foot.className = "ad-board__cardfoot";
  if (!readOnly && !card.hasLink && !card.activeJob && !card.isMirror && addAgents.length) {
    const sel = foot.appendChild(doc.createElement("select"));
    sel.className = "ad-board__agentsel";
    const none = sel.appendChild(doc.createElement("option"));
    none.value = "";
    none.textContent = t("未指定");
    for (const id of addAgents) {
      const o = sel.appendChild(doc.createElement("option"));
      o.value = id;
      o.textContent = AGENTS[id]?.short || id;
    }
    sel.value = addAgents.includes(card.agent) ? card.agent : "";
    sel.addEventListener("mousedown", (e) => e.stopPropagation());
    sel.addEventListener("click", (e) => e.stopPropagation());
    sel.addEventListener("keydown", (e) => e.stopPropagation());
    sel.addEventListener("change", (e) => {
      e.stopPropagation();
      widget.setCardAgent(card.line, sel.value)
        .catch((error) => resolveKernelContext(widget.plugin).host.notice?.(String(error?.message || error)));
    });
  } else {
    const badge = foot.appendChild(doc.createElement("span"));
    badge.className = "ad-board__agent";
    badge.textContent = card.agent ? (AGENTS[card.agent]?.short || card.agent) : t("未指定");
  }
}

export function renderBoardColumnsAndCards(doc, wrap, ctx) {
  const { widget, readOnly, cardId, selection, disarmDelete, syncBulk, colChecks } = ctx;
  const cols = wrap.appendChild(doc.createElement("div"));
  cols.className = "ad-board__cols";
  const renderTasks = [];
  if (!readOnly) {
    cols.addEventListener("contextmenu", (e) => {
      if (e.target?.closest?.(".ad-board__card")) return;
      if (!widget.selectionSet().size) return;
      e.preventDefault();
      e.stopPropagation();
      widget.openContextMenu(e, null);
    });
  }
  if (widget.model.columns.length > 4) {
    cols.style.gridTemplateColumns = `repeat(${Math.min(widget.model.columns.length, 5)}, minmax(150px, 1fr))`;
  }

  for (const col of widget.model.columns) {
    const colEl = cols.appendChild(doc.createElement("div"));
    colEl.className = `ad-board__col ad-board__col--${col.id.startsWith("parent:") ? "group" : col.id}`;
    colEl.dataset.column = col.id;

    const colHead = colEl.appendChild(doc.createElement("div"));
    colHead.className = "ad-board__colhead";
    const colNameWrap = colHead.appendChild(doc.createElement("span"));
    colNameWrap.className = "ad-board__colname";
    const colCheck = colNameWrap.appendChild(doc.createElement("input"));
    colCheck.type = "checkbox";
    colCheck.className = "ad-board__check ad-board__check--column";
    colCheck.title = t("选择本列卡片");
    colCheck.setAttribute("aria-label", colCheck.title);
    colCheck.addEventListener("mousedown", (e) => e.stopPropagation());
    colCheck.addEventListener("click", (e) => e.stopPropagation());
    colCheck.addEventListener("change", (e) => {
      e.stopPropagation();
      const ids = col.cards.filter((card) => !card.isMirror).map(cardId).filter(Boolean);
      for (const id of ids) {
        if (colCheck.checked) selection.add(id);
        else selection.delete(id);
      }
      disarmDelete();
      syncBulk();
    });
    colChecks.push({ input: colCheck, col });
    const colName = colNameWrap.appendChild(doc.createElement("span"));
    colName.textContent = col.id === "review" ? t("待确认") : col.label;
    const colCount = colHead.appendChild(doc.createElement("span"));
    colCount.className = "ad-board__colcount";
    colCount.textContent = String(col.cards.length);

    const list = colEl.appendChild(doc.createElement("div"));
    list.className = "ad-board__collist";
    list.dataset.column = col.id;
    if (!readOnly) attachColumnDragHandlers(colEl, col, widget);

    if (!col.cards.length) {
      const empty = list.appendChild(doc.createElement("div"));
      empty.className = "ad-board__empty";
      empty.textContent = t("空");
      continue;
    }

    for (const card of col.cards) {
      renderBoardCard(doc, list, colEl, col, card, { ...ctx, renderTasks });
    }
  }
  return { cols, renderTasks };
}

export function setupBoardColumnLayout(wrap, cols, { widget, boardScrollPositions, boardListBudget, renderTasks }) {
  const capColumnLists = () => {
    if (!wrap.isConnected) return;
    for (const list of cols.querySelectorAll(".ad-board__collist")) {
      const cards = [...list.querySelectorAll(".ad-board__card")];
      list.style.maxHeight = "";
      list.classList.remove("is-capped");
      if (cards.length <= 3) continue;
      const gap = parseFloat(getComputedStyle(list).rowGap) || 6;
      const heights = cards.map((el) => el.getBoundingClientRect().height);
      if (heights.some((height) => height <= 0)) continue;
      const fourHeights = heights.slice(0, 4).reduce((sum, height) => sum + height, 0) + gap * 3;
      const visible = fourHeights <= boardListBudget ? 4 : 3;
      if (cards.length <= visible) continue;
      const cap = heights.slice(0, visible).reduce((sum, height) => sum + height, 0) + gap * (visible - 1);
      list.style.maxHeight = `${Math.ceil(cap + 1)}px`;
      list.classList.add("is-capped");
    }
    for (const list of cols.querySelectorAll(".ad-board__collist")) {
      const saved = boardScrollPositions.get(`${widget.selKey}::${list.dataset.column || ""}`) || 0;
      if (saved > 0) list.scrollTop = saved;
    }
  };
  const scheduleCap = (attempt = 0) => {
    requestAnimationFrame(() => {
      if (!wrap.isConnected) {
        if (attempt < 3) scheduleCap(attempt + 1);
        return;
      }
      capColumnLists();
    });
  };
  widget._scheduleCap = scheduleCap;
  scheduleCap();
  Promise.allSettled(renderTasks).then(() => {
    for (const img of wrap.querySelectorAll("img")) {
      if (img.complete) continue;
      img.addEventListener("load", () => widget._scheduleCap?.(), { once: true });
    }
    widget._scheduleCap?.();
  });
  widget._resizeObserver?.disconnect?.();
  if (typeof ResizeObserver === "function") {
    let lastWidth = 0;
    const observer = new ResizeObserver((entries) => {
      const width = Math.round(entries[0]?.contentRect?.width || 0);
      if (!width || Math.abs(width - lastWidth) < 2) return;
      lastWidth = width;
      if (widget._capRaf) cancelAnimationFrame(widget._capRaf);
      widget._capRaf = requestAnimationFrame(() => {
        widget._capRaf = 0;
        capColumnLists();
      });
    });
    observer.observe(wrap);
    widget._resizeObserver = observer;
  }
}
