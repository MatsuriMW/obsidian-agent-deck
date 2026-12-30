// In-place WorkFlowy-style Fractal Kanban Board projection for parent tasks with child tasks.
// Pure Markdown remains the single source of truth; board mode only projects CM6 decorations.

import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { StateEffect, StateField } from "@codemirror/state";
import { Component, MarkdownRenderer, Menu } from "obsidian";
import { AGENTS } from "../../constants.js";
import { t } from "../../i18n.js";
import { folderExists } from "../../projects/folders.js";
import { enableMenuSafeTriangle } from "../ui-primitives.js";
import { recordRuns, trackedBlockIds } from "../../journal/ai-records.js";
import {
  extractTaskBoardGroups,
  buildTaskBoardModel,
  moveTaskBoardCardStatus,
  moveTaskBoardCardSubtree,
  insertTaskBoardCard,
  setTaskBoardCardAgent,
  buildBoardSiblingContext,
  canRedispatchBoardCard,
  delegableAgents,
  limitAgentsFromSessions,
  findActiveWaveForBoard,
  findBoardWaveBanner,
  queuedStageMapForWave,
  boardCardPinId,
  boardCardPinKey,
  applyTaskBoardPins,
  deleteTaskBoardCards,
} from "../../projects/workbench.js";
import {
  BOARD_CARD_MIME,
  renderBoardToggleDom,
  renderBoardBreadcrumbs,
  renderBoardHeader,
  renderBoardWaveBanner,
  renderBoardQuickAddBar,
  renderFractalBulkBar,
  renderBoardColumnsAndCards,
  setupBoardColumnLayout,
} from "./fractal-board-dom.js";
import { uninstalledAgentsFor } from "../../delegation/agent-binaries.js";
import { updateNote } from "../../notes/updates.js";
import { mentionTrigger } from "../../delegation/task-mentions.js";
import { findTaskByBlockId } from "../../journal/index.js";
import { applyBatchStatusChoice } from "../keyword/task-status.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export const setTaskBoardEffect = StateEffect.define();
const BOARD_LIST_BUDGET = 320;
const boardSelections = new Map();
const boardScrollPositions = new Map();

function readySortedAgents(plugin) {
  const available = resolveKernelContext(plugin).tracking?.agentEnabled ? delegableAgents(plugin) : [];
  if (!available.length) return { available: [], ordered: [], labelOf: (id) => AGENTS[id]?.short || id };
  const limited = limitAgentsFromSessions(resolveKernelContext(plugin).tracking.liveSessions?.({ hours: 6 }) || []);
  const uninstalled = uninstalledAgentsFor(plugin, available);
  const rank = (id) => (uninstalled.has(id) ? 2 : (limited.has(id) ? 1 : 0));
  const ordered = [...available].sort((a, b) => rank(a) - rank(b));
  const labelOf = (id) => {
    const base = AGENTS[id]?.short || id;
    if (uninstalled.has(id)) return `${base} (${t("未装 CLI")})`;
    if (limited.has(id)) return `${base} (${t("限额")})`;
    return base;
  };
  return { available, ordered, labelOf };
}

function boardPinIds(settings, group) {
  const pins = settings?.taskBoardPins;
  if (!pins || !group) return [];
  const list = pins[group.key] ?? pins[group.stableKey];
  return Array.isArray(list) ? list : [];
}

function boardSelectionId(card) {
  const id = boardCardPinId(card);
  return id ? `${id}#${Number.isInteger(card?.line) ? card.line : ""}` : "";
}

function taskBoardPref(settings, group) {
  const map = settings?.taskBoardViews;
  const fallback = { mode: "outline", groupBy: "status", zoomStack: [] };
  if (!map || !group) return fallback;
  for (const k of [group.key, group.stableKey]) {
    if (!k || !Object.hasOwn(map, k)) continue;
    const raw = map[k];
    if (raw === "board") return { mode: "board", groupBy: "status", zoomStack: [] };
    if (raw && typeof raw === "object") {
      return {
        mode: raw.mode === "board" ? "board" : "outline",
        groupBy: raw.groupBy === "children" ? "children" : "status",
        zoomStack: Array.isArray(raw.zoomStack) ? raw.zoomStack.filter(Boolean) : [],
      };
    }
  }
  return fallback;
}

export function taskBoardMode(settings, group) {
  return taskBoardPref(settings, group).mode;
}

function rememberBoardPref(plugin, key, patch, stableKey = "") {
  const views = (resolveKernelContext(plugin).host.settings.taskBoardViews ||= {});
  const keys = [key, stableKey].filter((k, i, a) => k && a.indexOf(k) === i);
  const current = taskBoardPref(resolveKernelContext(plugin).host.settings, { key, stableKey });
  const next = { ...current, ...patch };
  if (next.mode !== "board") {
    for (const k of keys) delete views[k];
  } else {
    const val = next.groupBy === "status" && !next.zoomStack.length
      ? "board"
      : { mode: "board", groupBy: next.groupBy, zoomStack: next.zoomStack };
    for (const k of keys) views[k] = val;
  }
  resolveKernelContext(plugin).host.saveSettings?.();
  resolveKernelContext(plugin).ui.refreshUI?.();
}

class BoardToggleWidget extends WidgetType {
  constructor(plugin, key, line, mode, count) {
    super();
    this.plugin = plugin;
    this.key = key;
    this.line = line;
    this.mode = mode;
    this.count = count;
  }
  eq(other) {
    return other.key === this.key && other.line === this.line && other.mode === this.mode && other.count === this.count;
  }
  toDOM(view) {
    return renderBoardToggleDom(view.dom.ownerDocument, {
      mode: this.mode,
      count: this.count,
      onToggle: () => {
        const next = this.mode === "board" ? "outline" : "board";
        view.dispatch({ effects: setTaskBoardEffect.of({ key: this.key, mode: next }) });
      },
    });
  }
  ignoreEvent() { return true; }
}

class TaskBoardWidget extends WidgetType {
  constructor(plugin, rootGroup, activeGroup, model, pref, breadcrumbs, sourcePath, pinnedIds = []) {
    super();
    this.plugin = plugin;
    this.rootGroup = rootGroup;
    this.activeGroup = activeGroup;
    this.model = model;
    this.pref = pref;
    this.breadcrumbs = breadcrumbs;
    this.sourcePath = sourcePath;
    this.pinnedIds = pinnedIds;
    this.pinnedSet = new Set(pinnedIds);
    this.boardKey = activeGroup.key || activeGroup.stableKey || "";
    this.selKey = `${sourcePath || ""}::${this.boardKey}`;
    this.activeWave = findActiveWaveForBoard(resolveKernelContext(plugin).host?.settings?.workbenchWaves, {
      path: sourcePath,
      parentBlockId: activeGroup.key,
      parentTitle: model.title,
    });
    this.bannerWave = findBoardWaveBanner(resolveKernelContext(plugin).host?.settings?.workbenchWaves, {
      path: sourcePath,
      parentBlockId: activeGroup.key,
      parentTitle: model.title,
    }) || this.activeWave;
    const waveSig = this.bannerWave
      ? [
          this.bannerWave.id,
          this.bannerWave.state,
          this.bannerWave.round,
          this.bannerWave.stage || 1,
          this.bannerWave.totalStages || 1,
          (this.bannerWave.queuedStages || []).length,
          this.bannerWave.dismissed ? 1 : 0,
          this.bannerWave.steward?.enabled !== false ? 1 : 0,
          this.bannerWave.steward?.agent || "",
          this.bannerWave.summary || "",
          this.bannerWave.error,
          (this.bannerWave.workers || []).map((w) => w.state).join(","),
        ]
      : null;
    this.sig = JSON.stringify({
      rootKey: rootGroup.key,
      key: model.key,
      line: model.line,
      groupBy: model.groupBy,
      wave: waveSig,
      crumbs: breadcrumbs.map((b) => b.key),
      pins: pinnedIds,
      cols: model.columns.map((c) => [c.id, c.cards.map((k) => [
        k.line, k.kw, k.title, k.titleMarkdown, k.agent, k.liveState, k.step, k.latestConclusion,
        k.endLine, k.hasLink, k.childCardCount, k.childDoneCount, k.isMirror, k.queuedStage || 0,
        k.mirrorTarget ? [k.mirrorTarget.path, k.mirrorTarget.line, k.mirrorTarget.blockId] : null,
      ])]),
    });
  }
  eq(other) {
    return other.sig === this.sig && other.sourcePath === this.sourcePath;
  }
  selectionSet() {
    let set = boardSelections.get(this.selKey);
    if (!set) boardSelections.set(this.selKey, set = new Set());
    return set;
  }
  selectedCards() {
    const ids = this.selectionSet();
    return this.model.columns.flatMap((col) => col.cards).filter((card) => ids.has(boardSelectionId(card)));
  }
  savePins(cards, pinned) {
    const ids = cards.map(boardCardPinKey).filter(Boolean);
    if (!ids.length || !this.boardKey) return;
    const legacy = cards.map(boardCardPinId).filter((id) => id && !ids.includes(id));
    applyTaskBoardPins(resolveKernelContext(this.plugin).host.settings, this.boardKey, ids, pinned);
    if (legacy.length) applyTaskBoardPins(resolveKernelContext(this.plugin).host.settings, this.boardKey, legacy, false);
    this.saveSettingsSafe();
    resolveKernelContext(this.plugin).ui.refreshUI?.();
  }
  saveSettingsSafe() {
    try {
      Promise.resolve(resolveKernelContext(this.plugin).host.saveSettings?.()).catch(() => {});
    } catch { /* settings persistence is best-effort */ }
  }
  async applyBulkStatus(keyword) {
    const selected = this.selectedCards();
    const editable = selected.filter((card) => !card.isMirror);
    if (!editable.length) {
      resolveKernelContext(this.plugin).host.notice?.(t("所选卡片中没有可改状态的卡（镜像卡请到源笔记修改）"));
      return;
    }
    const editor = resolveKernelContext(this.plugin).host.viewForPath?.(this.sourcePath)?.editor;
    if (!editor) {
      resolveKernelContext(this.plugin).host.notice?.(t("当前笔记没有可写入的编辑器"));
      return;
    }
    try {
      await applyBatchStatusChoice(this.plugin, editor, editable.map((card) => card.line), keyword);
      const skipped = selected.length - editable.length;
      if (skipped) resolveKernelContext(this.plugin).host.notice?.(t("已跳过 {n} 张镜像卡（请到源笔记修改）", { n: skipped }));
    } catch (error) {
      resolveKernelContext(this.plugin).host.notice?.(String(error?.message || error));
    }
  }
  async deleteSelectedCards() {
    const selected = this.selectedCards();
    const editable = selected.filter((card) => !card.isMirror);
    if (!editable.length) {
      resolveKernelContext(this.plugin).host.notice?.(t("镜像卡不能删除，请到源笔记修改"));
      return;
    }
    if (!this.sourcePath) return;
    try {
      await updateNote(this.plugin, this.sourcePath, (text) =>
        deleteTaskBoardCards(text, editable.map((card) => card.line)),
      );
      const ids = this.selectionSet();
      for (const card of editable) ids.delete(boardSelectionId(card));
      const pinKeys = [...new Set(editable.flatMap((card) => [boardCardPinKey(card), boardCardPinId(card)]).filter(Boolean))];
      applyTaskBoardPins(resolveKernelContext(this.plugin).host.settings, this.boardKey, pinKeys, false);
      this.saveSettingsSafe();
      resolveKernelContext(this.plugin).host.notice?.(t("已删除 {n} 张卡片", { n: editable.length }));
      const skipped = selected.length - editable.length;
      if (skipped) resolveKernelContext(this.plugin).host.notice?.(t("已跳过 {n} 张镜像卡（请到源笔记修改）", { n: skipped }));
      resolveKernelContext(this.plugin).ui.refreshUI?.();
    } catch (error) {
      resolveKernelContext(this.plugin).host.notice?.(String(error?.message || error));
    }
  }
  renderMarkdown(text, el) {
    const value = String(text || "");
    if (!value) return Promise.resolve();
    const app = resolveKernelContext(this.plugin).host?.app;
    if (!app || typeof MarkdownRenderer?.render !== "function") {
      el.textContent = value;
      return Promise.resolve();
    }
    try {
      if (!this._renderComponent) {
        this._renderComponent = new Component();
        this._renderComponent.load();
      }
      return MarkdownRenderer.render(app, value, el, this.sourcePath || "", this._renderComponent).catch(() => {
        el.textContent = value;
      });
    } catch {
      el.textContent = value;
      return Promise.resolve();
    }
  }
  openContextMenu(event, card) {
    let selected = this.selectedCards();
    const clickedId = card ? boardSelectionId(card) : "";
    const selectedIds = new Set(selected.map((item) => boardSelectionId(item)));
    if (!selected.length) {
      if (!clickedId) return;
      this.selectionSet().add(clickedId);
      this._syncBulk?.();
      selected = this.selectedCards();
    } else if (clickedId && !selectedIds.has(clickedId)) {
      this.selectionSet().clear();
      this.selectionSet().add(clickedId);
      this._syncBulk?.();
      selected = this.selectedCards();
    }
    if (!selected.length) return;
    const editable = selected.filter((item) => !item.isMirror);
    const menu = new Menu();
    menu.setUseNativeMenu?.(false);
    enableMenuSafeTriangle(menu);
    menu.addItem((item) => item.setTitle(t("已选 {n} 张", { n: selected.length })).setDisabled(true));
    menu.addSeparator();
    const singleMirror = selected.length === 1 && selected[0].isMirror ? selected[0] : null;
    const mirrorColumns = { TODO: "todo", DOING: "doing", NEEDOK: "review", DONE: "done" };
    menu.addItem((item) => {
      item.setTitle(t("改为状态"));
      const choices = [["TODO", "TODO"], ["DOING", "DOING"], ["NEEDOK", t("待确认")], ["DONE", "DONE"]];
      const choose = (keyword) => {
        if (singleMirror) {
          this.moveCard(singleMirror, { targetColumn: mirrorColumns[keyword] })
            .catch((error) => resolveKernelContext(this.plugin).host.notice?.(String(error?.message || error)));
        } else {
          this.applyBulkStatus(keyword);
        }
      };
      if (typeof item.setSubmenu === "function") {
        const sub = item.setSubmenu();
        for (const [keyword, label] of choices) {
          sub.addItem((entry) => entry.setTitle(label).onClick(() => choose(keyword)));
        }
      } else {
        item.onClick(() => {
          const sub = new Menu();
          for (const [keyword, label] of choices) {
            sub.addItem((entry) => entry.setTitle(label).onClick(() => choose(keyword)));
          }
          sub.showAtPosition({ x: event.clientX, y: event.clientY });
        });
      }
      if (!editable.length && !singleMirror) item.setDisabled(true);
    });
    if (selected.length === 1) {
      const target = selected[0];
      const addSingle = (title, onClick) => {
        menu.addItem((item) => item.setTitle(title).onClick(onClick));
      };
      if (target.activeJob && resolveKernelContext(this.plugin).journal?.cancelJob) {
        addSingle(t("停止"), () => resolveKernelContext(this.plugin).journal.cancelJob(target.activeJob.id));
      } else if (target.sid && resolveKernelContext(this.plugin).delegation?.openConversation) {
        addSingle(t("正文"), () => resolveKernelContext(this.plugin).delegation.openConversation({ sid: target.sid, agent: target.agent }));
      }
      if (target.column === "todo" && !target.hasLink && !target.activeJob && !target.isMirror && !target.queuedStage && resolveKernelContext(this.plugin).delegation?.delegateAtLine && this.sourcePath) {
        addSingle(t("派发"), () => resolveKernelContext(this.plugin).delegation.delegateAtLine(this.sourcePath, target.line, {
          ...(target.agent ? { agent: target.agent, explicitAgent: true } : {}),
          boardContext: buildBoardSiblingContext(this.model, target.line),
        }));
      } else if (canRedispatchBoardCard(target) && resolveKernelContext(this.plugin).delegation?.delegateAtLine && this.sourcePath) {
        const boardContext = buildBoardSiblingContext(this.model, target.line);
        const sessions = resolveKernelContext(this.plugin).delegation.sessionsAtTask?.(this.sourcePath, target.line) || [];
        const prevCwd = (target.cwd && folderExists(target.cwd) ? target.cwd : "")
          || sessions.find((s) => s?.cwd && folderExists(s.cwd))?.cwd
          || "";
        const handoffMeta = {
          prevAgent: target.agent || sessions.at(-1)?.agent || "",
          prevState: target.kw || target.liveState || sessions.at(-1)?.state || "",
          prevCwd,
          latestConclusion: target.latestConclusion || "",
        };
        const dispatchOpts = {
          ...(target.agent ? { agent: target.agent, explicitAgent: true } : {}),
          ...(prevCwd ? { preferredCwd: prevCwd } : {}),
          newSession: true,
          boardContext,
          handoffMeta,
        };
        addSingle(t("重新派发（新会话）"), () => resolveKernelContext(this.plugin).delegation.delegateAtLine(this.sourcePath, target.line, dispatchOpts));
        const { ordered, labelOf } = readySortedAgents(this.plugin);
        if (ordered.length > 1) {
          const switchTo = async (alt) => {
            try {
              await this.setCardAgent(target.line, alt);
              await resolveKernelContext(this.plugin).delegation.delegateAtLine(this.sourcePath, target.line, {
                agent: alt,
                explicitAgent: true,
                ...(prevCwd ? { preferredCwd: prevCwd } : {}),
                newSession: true,
                boardContext,
                handoffMeta,
              });
            } catch (error) {
              resolveKernelContext(this.plugin).host.notice?.(String(error?.message || error));
            }
          };
          menu.addItem((item) => {
            item.setTitle(t("换 Agent 重新派发（新会话）"));
            if (typeof item.setSubmenu === "function") {
              const sub = item.setSubmenu();
              for (const alt of ordered) {
                sub.addItem((entry) => entry.setTitle(labelOf(alt)).onClick(() => switchTo(alt)));
              }
            } else {
              item.onClick(() => {
                const sub = new Menu();
                for (const alt of ordered) {
                  sub.addItem((entry) => entry.setTitle(labelOf(alt)).onClick(() => switchTo(alt)));
                }
                sub.showAtPosition({ x: event.clientX, y: event.clientY });
              });
            }
          });
        }
      }
      if (this.sourcePath) {
        addSingle(t("复制交接包"), () => resolveKernelContext(this.plugin).delegation.copyTaskHandoffPack?.(this.sourcePath, target.line));
        addSingle(t("插入交接记录（自动预填）"), () => resolveKernelContext(this.plugin).delegation.insertTaskHandoffTemplate?.(this.sourcePath, target.line));
      }
    }
    menu.addSeparator();
    menu.addItem((item) => item.setTitle(t("置顶所选")).onClick(() => this.savePins(selected, true)));
    menu.addItem((item) => item.setTitle(t("取消置顶")).onClick(() => this.savePins(selected, false)));
    if (editable.length) {
      menu.addSeparator();
      menu.addItem((item) => {
        item.setTitle(t("删除 {n} 张卡片", { n: editable.length }));
        const addConfirm = (sub) => {
          sub.addItem((entry) => entry.setTitle(t("确认删除 {n} 张", { n: editable.length })).onClick(() => this.deleteSelectedCards()));
          sub.addItem((entry) => entry.setTitle(t("取消")));
        };
        if (typeof item.setSubmenu === "function") {
          addConfirm(item.setSubmenu());
        } else {
          item.onClick(() => {
            const confirm = new Menu();
            addConfirm(confirm);
            confirm.showAtPosition({ x: event.clientX, y: event.clientY });
          });
        }
      });
    }
    menu.addItem((item) => item.setTitle(t("清空选择")).onClick(() => {
      this.selectionSet().clear();
      this._syncBulk?.();
    }));
    menu.showAtMouseEvent(event);
  }
  destroy(dom) {
    this._resizeObserver?.disconnect?.();
    this._resizeObserver = null;
    this._renderComponent?.unload?.();
    this._renderComponent = null;
    this._syncBulk = null;
    this._scheduleCap = null;
    clearTimeout(this._deleteTimer);
    this._deleteTimer = 0;
    if (this._capRaf) cancelAnimationFrame(this._capRaf);
    this._capRaf = 0;
    for (const list of dom?.querySelectorAll?.(".ad-board__collist") || []) {
      const col = list.dataset.column;
      if (!col) continue;
      const key = `${this.selKey}::${col}`;
      if (list.scrollTop > 0) boardScrollPositions.set(key, list.scrollTop);
      else boardScrollPositions.delete(key);
    }
  }
  jumpTo(view, line) {
    if (!view?.dispatch) return;
    const stDoc = view.state.doc;
    const target = Math.min(Math.max(0, line), Math.max(0, (stDoc.lines || 1) - 1));
    const lineObj = stDoc.line(target + 1);
    const leading = (/^\s*/.exec(lineObj.text || "") || [""])[0].length;
    view.dispatch({
      effects: [setTaskBoardEffect.of({ key: this.rootGroup.key, mode: "outline" })],
      selection: { anchor: lineObj.from + leading },
      scrollIntoView: true,
    });
    view.focus?.();
  }
  async moveCard(card, { targetColumn = "", beforeLine = -1, targetParentLine = -1 } = {}) {
    if (card?.isMirror) {
      if (!targetColumn) return;
      if (!card.mirrorTarget?.path || !card.mirrorTarget?.blockId) {
        resolveKernelContext(this.plugin).host.notice?.(t("镜像卡还没解析到源笔记，请稍后刷新或打开源笔记修改"));
        return;
      }
      await updateNote(this.plugin, card.mirrorTarget.path, (text) => {
        const task = findTaskByBlockId(text, card.mirrorTarget.blockId);
        if (!task) throw new Error(t("镜像源任务已变化，请刷新看板后重试"));
        return moveTaskBoardCardStatus(text, task.line, targetColumn);
      });
      return;
    }
    if (!this.sourcePath) return;
    await updateNote(this.plugin, this.sourcePath, (text) =>
      moveTaskBoardCardSubtree(text, card.line, { targetColumn, beforeLine, targetParentLine }),
    );
  }
  moveCardSafe(card, opts) {
    this.moveCard(card, opts).catch((error) => resolveKernelContext(this.plugin).host.notice?.(String(error?.message || error)));
  }
  async addCard(title, column, agent) {
    if (!this.sourcePath || !String(title || "").trim()) return;
    await updateNote(this.plugin, this.sourcePath, (text) =>
      insertTaskBoardCard(text, this.activeGroup.line, { title, column, agent }),
    );
  }
  async setCardAgent(cardLine, agent) {
    if (!this.sourcePath) return;
    const trigger = mentionTrigger(this.plugin);
    await updateNote(this.plugin, this.sourcePath, (text) => setTaskBoardCardAgent(text, cardLine, agent, trigger));
  }
  toDOM(view) {
    const doc = view.dom.ownerDocument;
    const readOnly = !view?.dispatch;
    this._renderComponent?.unload?.();
    this._renderComponent = null;
    const wrap = doc.createElement("div");
    wrap.className = "ad-board-wrap" + (readOnly ? " ad-board-wrap--readonly" : "");
    wrap.setAttribute("contenteditable", "false");
    wrap.addEventListener("dragover", (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes(BOARD_CARD_MIME)) e.stopPropagation();
    });
    wrap.addEventListener("drop", (e) => {
      if (e.dataTransfer && [...e.dataTransfer.types].includes(BOARD_CARD_MIME)) e.stopPropagation();
    });

    const onZoom = (zoomStack) => {
      view.dispatch({ effects: setTaskBoardEffect.of({ key: this.rootGroup.key, zoomStack }) });
    };
    renderBoardBreadcrumbs(doc, wrap, {
      breadcrumbs: this.breadcrumbs,
      readOnly,
      canDispatch: Boolean(view?.dispatch),
      onZoom,
    });
    renderBoardHeader(doc, wrap, {
      widget: this,
      onGroupBy: (groupBy) => view.dispatch({ effects: setTaskBoardEffect.of({ key: this.rootGroup.key, groupBy }) }),
      onOutline: () => view.dispatch({ effects: setTaskBoardEffect.of({ key: this.rootGroup.key, mode: "outline" }) }),
    });
    renderBoardWaveBanner(doc, wrap, { widget: this, readySortedAgents });
    const addAgents = renderBoardQuickAddBar(doc, wrap, { widget: this });
    const cardId = (card) => boardSelectionId(card);
    const selection = this.selectionSet();
    const { checkInputs, colChecks, disarmDelete, syncBulk } = renderFractalBulkBar(doc, wrap, {
      widget: this,
      cardId,
      selection,
    });
    const { cols, renderTasks } = renderBoardColumnsAndCards(doc, wrap, {
      widget: this,
      view,
      readOnly,
      addAgents,
      cardId,
      selection,
      disarmDelete,
      syncBulk,
      checkInputs,
      colChecks,
      onZoom,
    });
    syncBulk();
    setupBoardColumnLayout(wrap, cols, {
      widget: this,
      boardScrollPositions,
      boardListBudget: BOARD_LIST_BUDGET,
      renderTasks,
    });
    return wrap;
  }
  ignoreEvent() { return true; }
}

function resolveActiveBoardAndBreadcrumbs(rootGroup, allGroups, pref) {
  const stack = pref.zoomStack || [];
  const crumbs = [rootGroup];
  let current = rootGroup;
  for (const key of stack) {
    const next = allGroups.find((g) => (g.key === key || g.stableKey === key) && g.line > current.line && g.endLine <= current.endLine);
    if (!next) break;
    crumbs.push(next);
    current = next;
  }
  return { activeGroup: current, breadcrumbs: crumbs };
}

export function taskBoardExtension(plugin, refreshEffect) {
  const build = (state, precomputedGroups = null) => {
    const ranges = [];
    const doc = state.doc;
    const text = doc.toString();
    const info = state.field?.(resolveKernelContext(plugin).host.editorInfoField, false);
    const sourcePath = info?.file?.path || "";
    const ids = trackedBlockIds(plugin);
    const trigger = mentionTrigger(plugin);
    const fileBoard = Boolean(sourcePath && resolveKernelContext(plugin).host.settings?.taskBoardFiles?.[sourcePath]);
    const groups = precomputedGroups || extractTaskBoardGroups(text, { trackedIds: ids, trigger, fileBoard });
    const boardLines = new Set();

    const mirrorCache = resolveKernelContext(plugin).ui._mirrorBoardCache || null;
    const resolveMirror = mirrorCache
      ? (ref) => mirrorCache.get(`${ref.target}#${ref.blockId}`) || null
      : null;

    if (resolveKernelContext(plugin).delegation?.primeMirrorCache && sourcePath) {
      const mirrorRefs = groups.flatMap((g) => g.cards.filter((c) => c.isMirror && c.mirror).map((c) => c.mirror));
      if (mirrorRefs.length) resolveKernelContext(plugin).delegation.primeMirrorCache(mirrorRefs, sourcePath);
    }

    for (const g of groups) {
      if (!g.topLevel) continue;
      const pref = taskBoardPref(resolveKernelContext(plugin).host.settings, g);
      ranges.push(Decoration.widget({
        widget: new BoardToggleWidget(plugin, g.key, g.line, pref.mode, g.cards.length),
        side: 4,
      }).range(doc.line(g.line + 1).to));

      if (pref.mode === "board") {
        boardLines.add(g.line);
        const { activeGroup, breadcrumbs } = resolveActiveBoardAndBreadcrumbs(g, groups, pref);
        const pinnedIds = boardPinIds(resolveKernelContext(plugin).host.settings, activeGroup);
        const activeWave = findActiveWaveForBoard(resolveKernelContext(plugin).host?.settings?.workbenchWaves, {
          path: sourcePath,
          parentBlockId: activeGroup.key,
          parentTitle: activeGroup.title,
        });
        const model = buildTaskBoardModel(activeGroup, plugin, {
          groupBy: pref.groupBy,
          resolveMirror,
          pinnedIds,
          queuedStagesByBlockId: queuedStageMapForWave(activeWave),
        });
        ranges.push(Decoration.widget({
          widget: new TaskBoardWidget(plugin, g, activeGroup, model, pref, breadcrumbs, sourcePath, pinnedIds),
          block: true,
          side: 1,
        }).range(doc.line(g.line + 1).to));
        const hidden = [];
        for (let ln = g.line + 1; ln <= g.endLine; ln++) hidden.push(ln);
        for (const run of recordRuns(hidden)) {
          const from = Math.max(0, doc.line(run.from + 1).from - 1);
          const to = doc.line(run.to + 1).to;
          ranges.push(Decoration.replace({ inclusive: false }).range(from, to));
        }
      }
    }
    return { decorations: Decoration.set(ranges, true), boardLines };
  };

  const field = StateField.define({
    create: (state) => build(state),
    update(value, tr) {
      let changed = tr.docChanged;
      const hasBoardEffect = tr.effects.some((e) => e.is(setTaskBoardEffect));
      let groups = null;
      if (hasBoardEffect) {
        const sourcePath = tr.state.field?.(resolveKernelContext(plugin).host.editorInfoField, false)?.file?.path || "";
        const fileBoard = Boolean(sourcePath && resolveKernelContext(plugin).host.settings?.taskBoardFiles?.[sourcePath]);
        groups = extractTaskBoardGroups(tr.state.doc.toString(), { trackedIds: trackedBlockIds(plugin), trigger: mentionTrigger(plugin), fileBoard });
      }
      for (const e of tr.effects) {
        if (e.is(setTaskBoardEffect)) {
          const group = groups?.find((g) => g.key === e.value.key || g.stableKey === e.value.key);
          const patch = {};
          if (e.value.mode !== undefined) patch.mode = e.value.mode;
          if (e.value.groupBy !== undefined) patch.groupBy = e.value.groupBy;
          if (e.value.zoomStack !== undefined) patch.zoomStack = e.value.zoomStack;
          rememberBoardPref(plugin, e.value.key, patch, group?.stableKey || e.value.stableKey);
          changed = true;
        }
        if (refreshEffect && e.is(refreshEffect)) changed = true;
      }
      return changed ? build(tr.state, groups) : value;
    },
    provide: (f) => [
      EditorView.decorations.from(f, (v) => v.decorations),
      EditorView.atomicRanges.of((view) => view.state.field(f).decorations),
    ],
  });

  resolveKernelContext(plugin).ui.taskBoardField = field;
  return field;
}

// Reading View: render top-level Fractal Boards as read-only visual previews.
export function renderTaskBoards(el, plugin, ctx) {
  const section = ctx?.getSectionInfo?.(el);
  if (!section?.text) return () => {};
  const sourcePath = ctx?.sourcePath || "";
  const ids = trackedBlockIds(plugin);
  const trigger = mentionTrigger(plugin);
  const fileBoard = Boolean(sourcePath && resolveKernelContext(plugin).host.settings?.taskBoardFiles?.[sourcePath]);
  const groups = extractTaskBoardGroups(section.text, { trackedIds: ids, trigger, fileBoard });
  const boardGroups = groups.filter((g) => g.topLevel && taskBoardPref(resolveKernelContext(plugin).host.settings, g).mode === "board");
  if (!boardGroups.length) return () => {};

  const srcLines = section.text.replace(/\r\n/g, "\n").split("\n");
  const mirrorCache = resolveKernelContext(plugin).ui._mirrorBoardCache || null;
  const resolveMirror = mirrorCache ? (ref) => mirrorCache.get(`${ref.target}#${ref.blockId}`) || null : null;
  if (resolveKernelContext(plugin).delegation?.primeMirrorCache && sourcePath) {
    const mirrorRefs = boardGroups.flatMap((g) => g.cards.filter((c) => c.isMirror && c.mirror).map((c) => c.mirror));
    if (mirrorRefs.length) resolveKernelContext(plugin).delegation.primeMirrorCache(mirrorRefs, sourcePath);
  }

  const cleanups = [];
  for (const list of el.querySelectorAll("li ul, li ol")) {
    if (list.dataset.adBoard || list.dataset.adRecords) continue;
    const parent = list.parentElement?.closest("li");
    if (!parent) continue;
    const parentLine = parent.dataset?.line != null ? (section.lineStart || 0) + Number(parent.dataset.line) : -1;
    const first = parentLine >= 0 ? srcLines[parentLine] : "";
    const key = parent.id || parent.dataset.blockId || (first && /\s\^([A-Za-z0-9-]+)\s*$/.exec(first)?.[1]);
    const g = boardGroups.find((item) => (key && (item.key === key || item.stableKey === key)) || (parentLine >= 0 && item.line === parentLine));
    if (!g) continue;

    list.dataset.adBoard = "true";
    const pref = taskBoardPref(resolveKernelContext(plugin).host.settings, g);
    const { activeGroup, breadcrumbs } = resolveActiveBoardAndBreadcrumbs(g, groups, pref);
    const pinnedIds = boardPinIds(resolveKernelContext(plugin).host.settings, activeGroup);
    const activeWave = findActiveWaveForBoard(resolveKernelContext(plugin).host?.settings?.workbenchWaves, {
      path: sourcePath,
      parentBlockId: activeGroup.key,
      parentTitle: activeGroup.title,
    });
    const model = buildTaskBoardModel(activeGroup, plugin, {
      groupBy: pref.groupBy,
      resolveMirror,
      pinnedIds,
      queuedStagesByBlockId: queuedStageMapForWave(activeWave),
    });
    const widget = new TaskBoardWidget(plugin, g, activeGroup, model, pref, breadcrumbs, sourcePath, pinnedIds);
    const dom = widget.toDOM({ dom: { ownerDocument: list.ownerDocument } });
    for (const cardEl of dom.querySelectorAll?.("[draggable='true']") || []) cardEl.draggable = false;
    list.classList.add("ad-record-hidden");
    list.parentNode.insertBefore(dom, list);
    cleanups.push(() => {
      widget.destroy?.();
      dom.remove();
      list.classList.remove("ad-record-hidden");
      delete list.dataset.adBoard;
    });
  }
  return () => cleanups.forEach((fn) => fn());
}
