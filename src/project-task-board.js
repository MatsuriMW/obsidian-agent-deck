// Cross-note project task projection. Markdown remains the only task store.
import { ItemView } from "obsidian";
import { AGENTS, fmtTok, truncate } from "./constants.js";
import { t } from "./i18n.js";
import { agentIcon } from "./icons.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { normalizeProjectFolder, pathKey } from "./platform.js";
import { ProjectTaskIndex } from "./project-task-index.js";
import { ManagedTimers } from "./runtime-guard.js";
import { normalizeProjectRoot } from "./session-paths.js";
import { patchAttr, patchClass, patchText, reconcileKeyed } from "./ui-reactive.js";

export const PROJECT_TASK_BOARD_TYPE = "agent-deck-project-task-board";

const STATUS_CHOICES = ["TODO", "todo4AI", "DOING", "TOREVIEW", "NEEDOK", "PAUSED", "DONE", "CANCELLED"];
const COLUMN_TARGET_KW = { todo: "TODO", doing: "DOING", review: "NEEDOK", done: "DONE", paused: "PAUSED" };
const DONE_PAGE_SIZE = 30;
const BOARD_CARD_MIME = "application/x-agent-deck-project-task";

function rootPathKey(dir = "") {
  const norm = normalizeProjectFolder(dir);
  return norm ? pathKey(normalizeProjectRoot(norm) || norm) : "";
}

function projectSelection(projects, { project = "", cwd = "", notePath = "" } = {}) {
  const exact = projects.find((entry) => project && entry.id === project);
  if (exact) return exact;
  const uniqueMatch = (predicate) => {
    const matches = projects.filter(predicate);
    return matches.length === 1 ? matches[0] : null;
  };
  const wantRoot = rootPathKey(cwd);
  return uniqueMatch((entry) => project && entry.name === project)
    || uniqueMatch((entry) => notePath && (entry.notePath === notePath || entry.notePaths?.includes(notePath)))
    || uniqueMatch((entry) => wantRoot && rootPathKey(entry.cwd) === wantRoot);
}

function boardColumns() {
  return [
    { id: "todo", label: t("待办") },
    { id: "doing", label: t("进行中") },
    { id: "review", label: t("待确认") },
    { id: "done", label: t("已完成") },
    { id: "paused", label: t("暂停 / 异常") },
  ];
}

// Board state shared by the workspace view and the embedded panel, so the two
// entry points cannot drift apart when a field is added.
function initBoardState(board, plugin, { selection = {}, viewMode = "board", embedded = false } = {}) {
  board.plugin = plugin;
  board._selection = selection;
  board._closed = true;
  board._revision = 0;
  board._saving = new Set();
  board._taskErrors = new Map();
  board._expanded = new Set();
  board._viewMode = viewMode === "list" ? "list" : "board";
  board._query = "";
  board._sourceFilter = "all";
  board._includeExternal = true;
  board._doneLimit = DONE_PAGE_SIZE;
  board._lastSnapshot = null;
  board._draggingCard = null;
  board._embedded = embedded;
}

export class ProjectTaskBoardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    initBoardState(this, plugin);
  }

  getViewType() { return PROJECT_TASK_BOARD_TYPE; }
  getDisplayText() { return t("项目任务看板"); }
  getIcon() { return "kanban"; }

  getState() {
    return { ...super.getState?.(), ...this._selection, viewMode: this._viewMode };
  }

  async setState(state, result) {
    this._selection = {
      project: state?.project || "",
      cwd: state?.cwd || "",
      notePath: state?.notePath || "",
    };
    this._viewMode = state?.viewMode === "list" ? "list" : "board";
    this._doneLimit = DONE_PAGE_SIZE;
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
    this._draggingCard = null;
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
        this._doneLimit = DONE_PAGE_SIZE;
        this._renderSnapshot({ project, projects, tasks: [], externalSessions: [], logNotes: [], unreadable: 0 });
        if (project) patchText(this._summaryEl, t("正在读取项目任务…"));
      }
      const snapshot = project
        ? await this._index.snapshot(project.id, { includeExternalSessions: this._includeExternal })
        : { project: null, projects, tasks: [], externalSessions: [], logNotes: [], unreadable: 0 };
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
    if (this._embedded) root.addClass("is-embedded");
    const head = root.createDiv({ cls: "ad-project-task-board__head" });
    if (!this._embedded) head.createEl("h2", { text: t("项目任务看板"), cls: "ad-project-task-board__title" });
    const controls = head.createDiv({ cls: "ad-project-task-board__controls" });
    const label = controls.createEl("label", { cls: "ad-project-task-board__picker" });
    label.hidden = this._embedded;
    label.createSpan({ text: t("选择项目") });
    this._projectEl = label.createEl("select", { cls: "ad-select", attr: { "aria-label": t("选择项目") } });
    this._projectEl.addEventListener("change", () => {
      this._selection = { project: this._projectEl.value };
      this._doneLimit = DONE_PAGE_SIZE;
      this.app.workspace.requestSaveLayout?.();
      void this.refresh();
    });
    this._openNoteBtn = controls.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("打开项目笔记"), attr: { type: "button" } });
    this._openNoteBtn.hidden = true;
    this._openNoteBtn.addEventListener("click", () => {
      const notePath = this._lastSnapshot?.project?.notePath;
      if (notePath) this.app?.workspace?.openLinkText?.(notePath, "", false);
    });
    this._newLogBtn = controls.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("新建梳理日志"), attr: { type: "button" } });
    this._newLogBtn.hidden = true;
    this._newLogBtn.addEventListener("click", () => this._createLog());
    const seg = controls.createDiv({ cls: "ad-seg ad-seg--sm", attr: { role: "group", "aria-label": t("视图") } });
    this._boardModeBtn = seg.createEl("button", { cls: "ad-seg__btn", text: t("看板"), attr: { type: "button" } });
    this._listModeBtn = seg.createEl("button", { cls: "ad-seg__btn", text: t("列表"), attr: { type: "button" } });
    this._boardModeBtn.addEventListener("click", () => this._setViewMode("board"));
    this._listModeBtn.addEventListener("click", () => this._setViewMode("list"));
    const refresh = controls.createEl("button", { cls: "ad-btn", text: t("刷新"), attr: { type: "button" } });
    refresh.addEventListener("click", () => {
      this._index.invalidate();
      void this.refresh();
    });

    const filters = root.createDiv({ cls: "ad-project-task-board__filters" });
    this._searchEl = filters.createEl("input", {
      cls: "ad-input ad-project-task-board__search",
      attr: { type: "search", placeholder: t("搜索任务、日期、摘要或 Agent…") },
    });
    this._searchEl.value = this._query;
    this._searchEl.addEventListener("input", () => {
      this._query = this._searchEl.value || "";
      if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
    });

    this._sourceFilterEl = filters.createEl("select", { cls: "ad-select ad-select--xs" });
    for (const [val, text] of [
      ["all", t("全部来源")],
      ["project", t("仅项目笔记")],
      ["journal", t("仅日记与关联笔记")],
      ["session", t("仅外部会话")],
    ]) {
      this._sourceFilterEl.createEl("option", { text, value: val });
    }
    this._sourceFilterEl.value = this._sourceFilter;
    this._sourceFilterEl.addEventListener("change", () => {
      this._sourceFilter = this._sourceFilterEl.value || "all";
      if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
    });

    const extLabel = filters.createEl("label", { cls: "ad-project-task-board__toggle" });
    this._extToggleEl = extLabel.createEl("input", { attr: { type: "checkbox" } });
    this._extToggleEl.checked = this._includeExternal;
    this._extToggleEl.addEventListener("change", () => {
      this._includeExternal = Boolean(this._extToggleEl.checked);
      void this.refresh();
    });
    extLabel.createSpan({ text: t("含外部会话") });

    this._logsEl = root.createDiv({ cls: "ad-project-task-board__logs" });
    this._logsEl.hidden = true;

    this._summaryEl = root.createDiv({ cls: "ad-project-task-board__summary", text: t("正在读取项目任务…"), attr: { role: "status", "aria-live": "polite" } });
    this._warningEl = root.createDiv({ cls: "ad-project-task-board__warning", attr: { role: "status" } });
    this._warningEl.hidden = true;
    this._errorEl = root.createDiv({ cls: "ad-project-task-board__error", attr: { role: "alert" } });
    this._errorEl.hidden = true;
    this._columnsEl = root.createDiv({ cls: "ad-project-task-board__columns", attr: { "aria-label": t("项目任务看板") } });
    this._listEl = root.createDiv({ cls: "ad-project-task-board__list", attr: { "aria-label": t("项目任务列表") } });
    this._listEl.hidden = true;
    this._columns = new Map();
    this._listGroups = new Map();

    const buildGroup = (host, column, sectionCls, titleCls) => {
      const el = host.createEl("section", { cls: sectionCls, attr: { "aria-label": column.label } });
      const title = el.createEl("h3", { cls: titleCls });
      title.createSpan({ text: column.label });
      const count = title.createSpan({ cls: "ad-project-task-board__count", text: "0" });
      let addInput = null;
      if (column.id === "todo" && typeof this._index?.addTodo === "function") {
        const addBox = el.createDiv({ cls: "ad-project-task-board__add" });
        addInput = addBox.createEl("input", {
          cls: "ad-input ad-project-task-board__addinput",
          attr: { type: "text", placeholder: t("添加 TODO 到项目笔记（回车）…") },
        });
        addInput.addEventListener("keydown", async (e) => {
          if (e.key !== "Enter") return;
          const val = addInput.value.trim();
          const curProj = this._lastSnapshot?.project;
          if (!val || !curProj) return;
          e.preventDefault();
          addInput.disabled = true;
          try {
            const ok = await this._index.addTodo(curProj, val);
            if (ok) {
              addInput.value = "";
              patchText(this._errorEl, "");
              this._errorEl.hidden = true;
              if (!this._closed) await this.refresh();
            }
          } catch (error) {
            patchText(this._errorEl, error?.message || String(error));
            this._errorEl.hidden = false;
          } finally {
            addInput.disabled = false;
          }
        });
      }
      el.addEventListener("dragover", (e) => {
        const card = this._draggingCard;
        if (!card?._task || card._task.kind === "session" || card._task.conflict || card._task.column === column.id) return;
        e.preventDefault();
        el.addClass("is-over");
      });
      el.addEventListener("dragleave", () => el.removeClass("is-over"));
      el.addEventListener("drop", async (e) => {
        el.removeClass("is-over");
        const card = this._draggingCard;
        this._draggingCard = null;
        const targetKw = COLUMN_TARGET_KW[column.id];
        if (!card?._task || !targetKw || card._task.kind === "session" || card._task.conflict) return;
        e.preventDefault();
        await this._setStatus(card, targetKw);
      });
      const cards = el.createDiv({ cls: "ad-project-task-board__cards" });
      const empty = el.createEl("p", { cls: "ad-project-task-board__empty", text: t("本列暂无任务") });
      let moreBtn = null;
      if (column.id === "done") {
        moreBtn = el.createEl("button", { cls: "ad-btn ad-btn--xs ad-project-task-board__more", attr: { type: "button" } });
        moreBtn.hidden = true;
        moreBtn.addEventListener("click", () => {
          this._doneLimit += DONE_PAGE_SIZE;
          if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
        });
      }
      return { count, cards, empty, addInput, moreBtn };
    };

    for (const column of boardColumns()) {
      this._columns.set(column.id, buildGroup(this._columnsEl, column, "ad-project-task-board__column", "ad-project-task-board__column-title"));
      this._listGroups.set(column.id, buildGroup(this._listEl, column, "ad-project-task-board__list-group", "ad-project-task-board__list-title"));
    }
  }

  _setViewMode(mode) {
    const next = mode === "list" ? "list" : "board";
    if (this._viewMode === next) return;
    this._viewMode = next;
    this.app?.workspace?.requestSaveLayout?.();
    if (this._lastSnapshot) this._renderSnapshot(this._lastSnapshot);
  }

  async _createLog() {
    const proj = this._lastSnapshot?.project;
    if (!proj || typeof this._index?.createProjectLog !== "function" || !this._newLogBtn) return;
    this._newLogBtn.disabled = true;
    try {
      await this._index.createProjectLog(proj);
      patchText(this._errorEl, "");
      this._errorEl.hidden = true;
      if (!this._closed) await this.refresh();
    } catch (error) {
      patchText(this._errorEl, error?.message || String(error));
      this._errorEl.hidden = false;
    } finally {
      this._newLogBtn.disabled = false;
    }
  }

  _renderProjects(projects, project) {
    if (this._embedded) {
      if (project) this._selection = { project: project.id, cwd: project.cwd, notePath: project.notePath };
      return;
    }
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

  _filteredItems(snapshot) {
    const tasks = snapshot.tasks || [];
    const ext = this._includeExternal ? (snapshot.externalSessions || []) : [];
    const all = [...tasks, ...ext];
    const q = this._query.trim().toLowerCase();
    return all.filter((item) => {
      if (this._sourceFilter !== "all") {
        const src = item.kind === "session" ? "session" : (item.sourceType || "journal");
        if (src !== this._sourceFilter) return false;
      }
      if (q) {
        const hay = `${item.title || ""} ${item.excerpt || ""} ${item.sourcePath || ""} ${item.sourceLabel || ""} ${item.agent || ""} ${AGENTS[item.agent]?.name || ""}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  _renderSnapshot(snapshot) {
    this._lastSnapshot = snapshot;
    const { project, projects, unreadable, logNotes = [] } = snapshot;
    this._renderProjects(projects, project);
    this._displayedProjectId = project?.id || "";
    if (this._openNoteBtn) this._openNoteBtn.hidden = this._embedded || !project?.notePath;
    if (this._newLogBtn) this._newLogBtn.hidden = !project?.notePath || typeof this._index?.createProjectLog !== "function";
    patchClass(this._boardModeBtn, "is-active", this._viewMode === "board");
    patchClass(this._listModeBtn, "is-active", this._viewMode === "list");

    const addPlaceholder = project?.notePath ? t("添加 TODO 到项目笔记（回车）…") : t("添加 TODO 到今日日记（回车）…");
    for (const grp of [this._columns.get("todo"), this._listGroups?.get("todo")]) {
      if (grp?.addInput) grp.addInput.placeholder = addPlaceholder;
    }

    if (this._logsEl) {
      this._logsEl.empty();
      if (project && logNotes.length) {
        this._logsEl.createSpan({ cls: "ad-project-task-board__logs-label", text: t("项目日志 ({n})", { n: logNotes.length }) });
        for (const note of logNotes) {
          const btn = this._logsEl.createEl("button", {
            cls: "ad-project-task-board__logchip",
            text: note.title || note.path,
            attr: { type: "button", title: note.path },
          });
          btn.addEventListener("click", () => this.app?.workspace?.openLinkText?.(note.path, "", false));
        }
        this._logsEl.hidden = false;
      } else {
        this._logsEl.hidden = true;
      }
    }

    const itemsAll = this._filteredItems(snapshot);
    patchText(this._summaryEl, project
      ? t("共 {n} 个任务 · 汇总全部日期", { n: itemsAll.length })
      : t("选择一个项目，查看日记与笔记中的全部关联任务。"));
    const unreadableCount = Array.isArray(unreadable) ? unreadable.length : (Number(unreadable) || 0);
    patchText(this._warningEl, unreadableCount
      ? t("{n} 个笔记未能读取，任务列表可能不完整。", { n: unreadableCount })
      : "");
    this._warningEl.hidden = !unreadableCount;
    const isList = this._viewMode === "list";
    this._columnsEl.hidden = !project || isList;
    if (this._listEl) this._listEl.hidden = !project || !isList;

    const activeMap = isList ? this._listGroups : this._columns;
    const inactiveMap = isList ? this._columns : this._listGroups;
    for (const [id, activeGroup] of activeMap) {
      const colItems = itemsAll.filter((item) => item.column === id);
      if (id === "done") colItems.sort((a, b) => (Number(b.sortTs) || 0) - (Number(a.sortTs) || 0));
      const visible = id === "done" ? colItems.slice(0, this._doneLimit) : colItems;
      const inactiveGroup = inactiveMap?.get(id);
      if (inactiveGroup) inactiveGroup.cards.empty();

      patchText(activeGroup.count, colItems.length);
      activeGroup.empty.hidden = visible.length > 0;
      if (activeGroup.moreBtn) {
        const remaining = colItems.length - visible.length;
        activeGroup.moreBtn.hidden = remaining <= 0;
        if (remaining > 0) patchText(activeGroup.moreBtn, t("显示更多（还有 {n} 条）", { n: remaining }));
      }
      reconcileKeyed(activeGroup.cards, visible, {
        keyOf: (task) => task.key,
        create: (task) => this._createCard(activeGroup.cards, task),
        update: (card, task) => this._updateCard(card, task),
      });
    }
  }

  _createCard(parent, task) {
    const card = parent.createEl("article", { cls: "ad-project-task-board__card" });
    card._badgesEl = card.createDiv({ cls: "ad-project-task-board__badges" });
    card._titleEl = card.createEl("h4", { cls: "ad-project-task-board__task-title" });
    card._parentEl = card.createDiv({ cls: "ad-project-task-board__parent" });
    card._excerptEl = card.createDiv({ cls: "ad-project-task-board__excerpt" });
    card._detailsBtn = card.createEl("button", { cls: "ad-project-task-board__details-btn", attr: { type: "button", "aria-expanded": "false" } });
    card._detailsBtn.hidden = true;
    card._detailsBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const key = card._task?.key;
      if (!key) return;
      if (this._expanded.has(key)) this._expanded.delete(key);
      else this._expanded.add(key);
      this._syncCardRecords(card, card._task);
    });
    card._recordsEl = card.createDiv({ cls: "ad-project-task-board__records" });
    card._recordsEl.hidden = true;
    card._sourceEl = card.createEl("button", { cls: "ad-project-task-board__source", attr: { type: "button" } });
    card._sourceEl.addEventListener("click", () => this._openSource(card));

    const foot = card.createDiv({ cls: "ad-project-task-board__foot" });
    card._statusWrap = foot.createEl("label", { cls: "ad-project-task-board__status" });
    card._statusWrap.createSpan({ text: t("任务状态") });
    card._statusEl = card._statusWrap.createEl("select", { cls: "ad-select ad-select--xs", attr: { "aria-label": t("任务状态") } });
    card._statusEl.addEventListener("change", () => this._setStatus(card));

    card._metaEl = foot.createSpan({ cls: "ad-project-task-board__meta" });
    const acts = foot.createDiv({ cls: "ad-project-task-board__actions" });
    card._dispatchBtn = acts.createEl("button", { cls: "ad-project-task-board__act", text: t("派发"), attr: { type: "button", title: t("委派给 Agent") } });
    card._dispatchBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const item = card._task;
      if (item?.kind !== "session") {
        resolveKernelContext(this.plugin).delegation?.gripSend?.({ path: item.sourcePath, line: item.line, lineText: item.raw });
      }
    });
    card._convBtn = acts.createEl("button", { cls: "ad-project-task-board__act", text: t("对话"), attr: { type: "button", title: t("查看会话记录") } });
    card._convBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const item = card._task;
      if (item?.session) resolveKernelContext(this.plugin).delegation?.openConversation?.(item.session);
    });

    card._conflictEl = card.createDiv({ cls: "ad-project-task-board__warning", text: t("此任务的来源存在歧义，请打开来源笔记核对。") });
    card._errorEl = card.createDiv({ cls: "ad-project-task-board__error", attr: { role: "alert" } });

    card.addEventListener("dragstart", (e) => {
      const item = card._task;
      if (!item || item.kind === "session" || item.conflict) return;
      this._draggingCard = card;
      e.dataTransfer?.setData?.(BOARD_CARD_MIME, item.key);
      e.dataTransfer?.setData?.("text/plain", item.title || "");
    });
    card.addEventListener("dragend", () => {
      this._draggingCard = null;
    });

    this._updateCard(card, task);
    return card;
  }

  _updateCard(card, task) {
    card._task = task;
    const isSession = task.kind === "session";
    card.draggable = !isSession && !task.conflict;
    patchClass(card, "is-session", isSession);

    if (card._badgesEl) {
      card._badgesEl.empty();
      if (task.sourceLabel) {
        card._badgesEl.createSpan({
          cls: `ad-project-task-board__pill is-${task.sourceType || "journal"}`,
          text: task.sourceLabel,
        });
      }
      if (task.agent) {
        const glyph = card._badgesEl.createSpan({ cls: "ad-project-task-board__agent" });
        agentIcon(glyph, task.agent);
        glyph.title = AGENTS[task.agent]?.name || task.agent;
      }
      if (task.runtimeLabel) {
        card._badgesEl.createSpan({
          cls: `ad-project-task-board__state is-${task.runtimeState || "settled"}`,
          text: task.runtimeLabel,
        });
      }
      if (task.hasPendingQuestion) {
        const q = card._badgesEl.createSpan({ cls: "ad-project-task-board__q", text: t("❓ 待回复") });
        if (task.pendingQuestion) q.title = task.pendingQuestion;
      }
      card._badgesEl.hidden = !card._badgesEl.children.length;
    }

    patchText(card._titleEl, truncate(task.title, 120));
    patchText(card._parentEl, task.parentTitle || "");
    card._parentEl.hidden = !task.parentTitle;
    if (card._excerptEl) {
      patchText(card._excerptEl, task.excerpt ? truncate(task.excerpt, 140) : "");
      card._excerptEl.hidden = !task.excerpt;
    }
    this._syncCardRecords(card, task);

    if (isSession) {
      patchText(card._sourceEl, t("查看会话记录"));
      patchAttr(card._sourceEl, "aria-label", t("查看会话记录"));
      patchAttr(card._sourceEl, "title", task.title || "");
      card._statusWrap.hidden = true;
    } else {
      patchText(card._sourceEl, `${task.sourcePath}:${task.line + 1}`);
      patchAttr(card._sourceEl, "aria-label", t("来源：{path}", { path: task.sourcePath }));
      patchAttr(card._sourceEl, "title", task.sourcePath);
      card._statusWrap.hidden = false;
      const keywords = STATUS_CHOICES.includes(task.kw) ? STATUS_CHOICES : [task.kw, ...STATUS_CHOICES];
      reconcileKeyed(card._statusEl, keywords, {
        keyOf: (keyword) => keyword,
        create: (keyword) => card._statusEl.createEl("option", { text: keyword, value: keyword }),
      });
      if (!this._saving.has(task.key)) card._statusEl.value = task.kw;
      card._statusEl.disabled = Boolean(task.conflict || this._saving.has(task.key));
    }

    if (card._metaEl) {
      const parts = [];
      if (task.rounds > 0) parts.push(t("{n} 轮", { n: task.rounds }));
      if (task.tokens > 0) parts.push(fmtTok(task.tokens));
      patchText(card._metaEl, parts.join(" · "));
      card._metaEl.hidden = !parts.length;
    }

    const delCtx = resolveKernelContext(this.plugin).delegation;
    if (card._dispatchBtn) {
      card._dispatchBtn.hidden = isSession || task.column !== "todo" || Boolean(task.sid) || typeof delCtx?.gripSend !== "function";
    }
    if (card._convBtn) {
      card._convBtn.hidden = !task.session || typeof delCtx?.openConversation !== "function";
    }

    card._conflictEl.hidden = !task.conflict;
    const error = this._taskErrors.get(task.key) || "";
    patchText(card._errorEl, error);
    card._errorEl.hidden = !error;
  }

  _syncCardRecords(card, task) {
    if (!card?._detailsBtn || !card?._recordsEl) return;
    const lines = task?.recordLines || [];
    card._detailsBtn.hidden = !lines.length;
    if (!lines.length) {
      card._recordsEl.hidden = true;
      card._recordsEl.empty();
      return;
    }
    const isOpen = this._expanded.has(task.key);
    const label = task.hasAiRecord ? t("查看结论与记录") : t("查看原始记录");
    patchText(card._detailsBtn, `${isOpen ? "▾" : "▸"} ${label} (${lines.length})`);
    patchAttr(card._detailsBtn, "aria-expanded", isOpen ? "true" : "false");
    card._recordsEl.hidden = !isOpen;
    card._recordsEl.empty();
    if (isOpen) {
      for (const line of lines) card._recordsEl.createDiv({ cls: "ad-project-task-board__record-line", text: line });
    }
  }

  async _openSource(card) {
    const task = card._task;
    if (task?.kind === "session") {
      if (task.session) resolveKernelContext(this.plugin).delegation?.openConversation?.(task.session);
      return;
    }
    try {
      await this._index.openSource(task);
      this._taskErrors.delete(task.key);
    } catch (error) {
      this._taskErrors.set(task.key, t("打开任务来源失败：{error}", { error: error?.message || String(error) }));
    }
    if (!this._closed) this._updateCard(card, card._task);
  }

  async _setStatus(card, forcedKeyword = "") {
    const task = card._task;
    if (!task || task.kind === "session") return;
    const keyword = forcedKeyword || card._statusEl.value;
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

/**
 * Mount the standalone project task board inside another Obsidian-rendered
 * container. The returned panel owns its index/timers; call `close()` when the
 * host markdown block unloads or is re-rendered.
 */
export function mountProjectTaskBoard(plugin, containerEl, { project = "", cwd = "", notePath = "", viewMode = "board" } = {}) {
  // The board only needs `app` and `contentEl` from ItemView (no leaf, no Component
  // registrations), so the embedded panel reuses the view's methods without a leaf.
  const panel = Object.create(ProjectTaskBoardView.prototype);
  panel.app = plugin.app;
  panel.contentEl = containerEl;
  initBoardState(panel, plugin, { selection: { project, cwd, notePath }, viewMode, embedded: true });
  const ready = panel.onOpen();
  return {
    element: containerEl,
    ready,
    refresh: () => panel.refresh(),
    close: () => {
      if (!panel._closed) panel.onClose();
    },
  };
}
