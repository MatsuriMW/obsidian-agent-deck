// Cross-note project task projection. Markdown remains the only task store.
import { ItemView } from "obsidian";
import { t } from "./i18n.js";
import { ProjectTaskIndex } from "./project-task-index.js";
import { ManagedTimers } from "./runtime-guard.js";
import { patchAttr, patchText, reconcileKeyed } from "./ui-reactive.js";

export const PROJECT_TASK_BOARD_TYPE = "agent-deck-project-task-board";

const STATUS_CHOICES = ["TODO", "todo4AI", "DOING", "TOREVIEW", "NEEDOK", "PAUSED", "DONE", "CANCELLED"];

function projectSelection(projects, { project = "", cwd = "", notePath = "" } = {}) {
  const exact = projects.find((entry) => project && entry.id === project);
  if (exact) return exact;
  const uniqueMatch = (predicate) => {
    const matches = projects.filter(predicate);
    return matches.length === 1 ? matches[0] : null;
  };
  return uniqueMatch((entry) => project && entry.name === project)
    || uniqueMatch((entry) => notePath && (entry.notePath === notePath || entry.notePaths?.includes(notePath)))
    || uniqueMatch((entry) => cwd && entry.cwd === cwd);
}

function boardColumns() {
  return [
    { id: "todo", label: t("待办") },
    { id: "doing", label: t("进行中") },
    { id: "review", label: t("待确认") },
    { id: "done", label: t("已完成") },
  ];
}

export class ProjectTaskBoardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this._selection = {};
    this._closed = true;
    this._revision = 0;
    this._saving = new Set();
    this._taskErrors = new Map();
  }

  getViewType() { return PROJECT_TASK_BOARD_TYPE; }
  getDisplayText() { return t("项目任务看板"); }
  getIcon() { return "kanban"; }

  getState() {
    return { ...super.getState?.(), ...this._selection };
  }

  async setState(state, result) {
    this._selection = {
      project: state?.project || "",
      cwd: state?.cwd || "",
      notePath: state?.notePath || "",
    };
    if (!this._closed) await this.refresh();
    await super.setState?.(state, result);
  }

  async onOpen() {
    this._closed = false;
    this._timers = new ManagedTimers(this.contentEl.ownerDocument?.defaultView);
    this._index = new ProjectTaskIndex(this.plugin);
    if (!Object.keys(this._selection).length) {
      this._selection = { notePath: this.app.workspace.getActiveFile?.()?.path || "" };
    }
    this._createLayout();
    this._index.start(() => this.scheduleRefresh());
    await this.refresh();
  }

  async onClose() {
    this._closed = true;
    this._revision += 1;
    this._timers?.dispose();
    this._index?.dispose();
    this._saving.clear();
    this._taskErrors.clear();
  }

  scheduleRefresh() {
    if (this._closed) return;
    this._revision += 1;
    this._timers.clear(this._refreshTimer);
    this._refreshTimer = this._timers.setTimeout(() => this.refresh(), 180);
  }

  async refresh() {
    if (this._closed) return;
    this._timers.clear(this._refreshTimer);
    const revision = ++this._revision;
    patchAttr(this._columnsEl, "aria-busy", "true");
    try {
      const projects = await this._index.projects();
      if (this._closed || revision !== this._revision) return;
      const project = projectSelection(projects, this._selection);
      this._renderProjects(projects, project);
      if ((project?.id || "") !== this._displayedProjectId) {
        this._renderSnapshot({ project, projects, tasks: [], unreadable: 0 });
        if (project) patchText(this._summaryEl, t("正在读取项目任务…"));
      }
      const snapshot = project
        ? await this._index.snapshot(project.id)
        : { project: null, projects, tasks: [], unreadable: 0 };
      if (this._closed || revision !== this._revision) return;
      if (snapshot.stale) {
        this.scheduleRefresh();
        return;
      }
      this._renderSnapshot(snapshot);
      patchText(this._errorEl, "");
      this._errorEl.hidden = true;
    } catch (error) {
      if (this._closed || revision !== this._revision) return;
      patchText(this._errorEl, t("读取项目任务失败：{error}", { error: error?.message || String(error) }));
      this._errorEl.hidden = false;
    } finally {
      if (!this._closed && revision === this._revision) patchAttr(this._columnsEl, "aria-busy", "false");
    }
  }

  _createLayout() {
    const root = this.contentEl;
    root.empty();
    root.addClass("ad-view", "ad-project-task-board");
    const head = root.createDiv({ cls: "ad-project-task-board__head" });
    head.createEl("h2", { text: t("项目任务看板"), cls: "ad-project-task-board__title" });
    const controls = head.createDiv({ cls: "ad-project-task-board__controls" });
    const label = controls.createEl("label", { cls: "ad-project-task-board__picker" });
    label.createSpan({ text: t("选择项目") });
    this._projectEl = label.createEl("select", { cls: "ad-select", attr: { "aria-label": t("选择项目") } });
    this._projectEl.addEventListener("change", () => {
      this._selection = { project: this._projectEl.value };
      this.app.workspace.requestSaveLayout?.();
      void this.refresh();
    });
    const refresh = controls.createEl("button", { cls: "ad-btn", text: t("刷新"), attr: { type: "button" } });
    refresh.addEventListener("click", () => {
      this._index.invalidate();
      void this.refresh();
    });
    this._summaryEl = root.createDiv({ cls: "ad-project-task-board__summary", text: t("正在读取项目任务…"), attr: { role: "status", "aria-live": "polite" } });
    this._warningEl = root.createDiv({ cls: "ad-project-task-board__warning", attr: { role: "status" } });
    this._warningEl.hidden = true;
    this._errorEl = root.createDiv({ cls: "ad-project-task-board__error", attr: { role: "alert" } });
    this._errorEl.hidden = true;
    this._columnsEl = root.createDiv({ cls: "ad-project-task-board__columns", attr: { "aria-label": t("项目任务看板") } });
    this._columns = new Map();
    for (const column of boardColumns()) {
      const el = this._columnsEl.createEl("section", { cls: "ad-project-task-board__column", attr: { "aria-label": column.label } });
      const title = el.createEl("h3", { cls: "ad-project-task-board__column-title" });
      title.createSpan({ text: column.label });
      const count = title.createSpan({ cls: "ad-project-task-board__count", text: "0" });
      const cards = el.createDiv({ cls: "ad-project-task-board__cards" });
      const empty = el.createEl("p", { cls: "ad-project-task-board__empty", text: t("本列暂无任务") });
      this._columns.set(column.id, { count, cards, empty });
    }
  }

  _renderProjects(projects, project) {
    reconcileKeyed(this._projectEl, [{ id: "", name: t("选择项目") }, ...projects], {
      keyOf: (entry) => entry.id,
      create: (entry) => this._projectEl.createEl("option", { text: entry.name, value: entry.id }),
      update: (option, entry) => patchText(option, entry.name),
    });
    this._projectEl.value = project?.id || "";
    if (project) {
      this._selection = { project: project.id, cwd: project.cwd, notePath: project.notePath };
    }
  }

  _renderSnapshot({ project, projects, tasks, unreadable }) {
    this._renderProjects(projects, project);
    this._displayedProjectId = project?.id || "";
    patchText(this._summaryEl, project
      ? t("共 {n} 个任务 · 汇总全部日期", { n: tasks.length })
      : t("选择一个项目，查看日记与笔记中的全部关联任务。"));
    const unreadableCount = Array.isArray(unreadable) ? unreadable.length : (Number(unreadable) || 0);
    patchText(this._warningEl, unreadableCount
      ? t("{n} 个笔记未能读取，任务列表可能不完整。", { n: unreadableCount })
      : "");
    this._warningEl.hidden = !unreadableCount;
    this._columnsEl.hidden = !project;
    for (const [id, column] of this._columns) {
      const items = tasks.filter((task) => task.column === id);
      patchText(column.count, items.length);
      column.empty.hidden = items.length > 0;
      reconcileKeyed(column.cards, items, {
        keyOf: (task) => task.key,
        create: (task) => this._createCard(column.cards, task),
        update: (card, task) => this._updateCard(card, task),
      });
    }
  }

  _createCard(parent, task) {
    const card = parent.createEl("article", { cls: "ad-project-task-board__card" });
    card._titleEl = card.createEl("h4", { cls: "ad-project-task-board__task-title" });
    card._parentEl = card.createDiv({ cls: "ad-project-task-board__parent" });
    card._sourceEl = card.createEl("button", { cls: "ad-project-task-board__source", attr: { type: "button" } });
    card._sourceEl.addEventListener("click", () => this._openSource(card));
    const status = card.createEl("label", { cls: "ad-project-task-board__status" });
    status.createSpan({ text: t("任务状态") });
    card._statusEl = status.createEl("select", { cls: "ad-select ad-select--xs", attr: { "aria-label": t("任务状态") } });
    card._statusEl.addEventListener("change", () => this._setStatus(card));
    card._conflictEl = card.createDiv({ cls: "ad-project-task-board__warning", text: t("此任务的来源存在歧义，请打开来源笔记核对。") });
    card._errorEl = card.createDiv({ cls: "ad-project-task-board__error", attr: { role: "alert" } });
    this._updateCard(card, task);
    return card;
  }

  _updateCard(card, task) {
    card._task = task;
    patchText(card._titleEl, task.title);
    patchText(card._parentEl, task.parentTitle || "");
    card._parentEl.hidden = !task.parentTitle;
    patchText(card._sourceEl, `${task.sourcePath}:${task.line + 1}`);
    patchAttr(card._sourceEl, "aria-label", t("来源：{path}", { path: task.sourcePath }));
    patchAttr(card._sourceEl, "title", task.sourcePath);
    const keywords = STATUS_CHOICES.includes(task.kw) ? STATUS_CHOICES : [task.kw, ...STATUS_CHOICES];
    reconcileKeyed(card._statusEl, keywords, {
      keyOf: (keyword) => keyword,
      create: (keyword) => card._statusEl.createEl("option", { text: keyword, value: keyword }),
    });
    if (!this._saving.has(task.key)) card._statusEl.value = task.kw;
    card._statusEl.disabled = Boolean(task.conflict || this._saving.has(task.key));
    card._conflictEl.hidden = !task.conflict;
    const error = this._taskErrors.get(task.key) || "";
    patchText(card._errorEl, error);
    card._errorEl.hidden = !error;
  }

  async _openSource(card) {
    const task = card._task;
    try {
      await this._index.openSource(task);
      this._taskErrors.delete(task.key);
    } catch (error) {
      this._taskErrors.set(task.key, t("打开任务来源失败：{error}", { error: error?.message || String(error) }));
    }
    if (!this._closed) this._updateCard(card, card._task);
  }

  async _setStatus(card) {
    const task = card._task;
    const keyword = card._statusEl.value;
    if (task.conflict || this._saving.has(task.key) || keyword === task.kw) return;
    this._saving.add(task.key);
    this._taskErrors.delete(task.key);
    this._updateCard(card, task);
    try {
      await this._index.setStatus(task, keyword);
    } catch (error) {
      this._taskErrors.set(task.key, t("更新任务状态失败：{error}", { error: error?.message || String(error) }));
    } finally {
      this._saving.delete(task.key);
      if (!this._closed) {
        this._updateCard(card, card._task);
        await this.refresh();
      }
    }
  }
}

export async function openProjectTaskBoard(plugin, { project = "", cwd = "", notePath = "" } = {}) {
  const workspace = plugin.app.workspace;
  const selection = { project, cwd, notePath: notePath || (!project && !cwd ? workspace.getActiveFile?.()?.path || "" : "") };
  const leaf = workspace.getLeavesOfType(PROJECT_TASK_BOARD_TYPE)[0] || workspace.getLeaf("tab");
  await leaf.setViewState({ type: PROJECT_TASK_BOARD_TYPE, active: true, state: selection });
  await workspace.revealLeaf(leaf);
  return leaf;
}
