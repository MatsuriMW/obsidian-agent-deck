import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createFakeElement, loadPluginBundle } from "./helpers/load-plugin.mjs";

const { ProjectTaskBoardView, PROJECT_TASK_BOARD_TYPE, openProjectTaskBoard, mountProjectTaskBoard, CreateProjectModal, createBoardCard, updateBoardCard, Menu, Modal, FuzzySuggestModal, setLanguage } = await loadPluginBundle(`
  export * from "./src/ui/project-board/project-task-board.js";
  export { CreateProjectModal } from "./src/ui/project-board/project-create-modal.js";
  export { createBoardCard, updateBoardCard } from "./src/ui/project-board/project-board-cards.js";
  export { Menu, Modal, FuzzySuggestModal } from "obsidian";
  export { setLanguage } from "./src/i18n.js";
`, {
  extraStubs: {
    "src/projects/task-index.js": `
      export class ProjectTaskIndex {
        constructor(plugin) { this.driver = plugin.indexDriver; this.driver.instances.push(this); }
        projects() { return this.driver.projects; }
        snapshot(id, opts) { return this.driver.snapshot(id, opts); }
        start(onChange) { this.onChange = onChange; this.driver.starts++; }
        dispose() { this.driver.disposals++; }
        invalidate(path) { this.driver.invalidations.push(path); }
        openSource(task) { return this.driver.openSource(task); }
        setStatus(task, keyword) { return this.driver.setStatus(task, keyword); }
        addTodo(project, title, opts) { return this.driver.addTodo?.(project, title, opts); }
        bindProjectNote(project, notePath) { return this.driver.bindProjectNote?.(project, notePath); }
        createProjectNote(project, opts) { return this.driver.createProjectNote?.(project, opts); }
        createProject(opts) { return this.driver.createProject?.(opts); }
        replyToTask(task, answer, opts) { return this.driver.replyToTask?.(task, answer, opts); }
        createProjectLog(project, opts) { return this.driver.createProjectLog?.(project, opts); }
      }
    `,
  },
});
setLanguage("en");

// Add DOM mutation primitives to the shared helper so reconciliation exercises
// the production keyed path, including reparenting and stable focused controls.
function element(tag = "div", options = {}) {
  const el = createFakeElement(tag, options);
  el.createEl = (childTag, opts = {}) => el.appendChild(element(childTag, opts));
  el.appendChild = (child) => el.insertBefore(child, null);
  el.insertBefore = (child, before) => {
    if (child === before) return child;
    child.parent?.removeChild(child);
    const index = before ? el.children.indexOf(before) : el.children.length;
    assert.ok(index >= 0);
    el.children.splice(index, 0, child);
    child.parent = el;
    return child;
  };
  el.removeChild = (child) => {
    const index = el.children.indexOf(child);
    assert.ok(index >= 0);
    el.children.splice(index, 1);
    child.parent = null;
    return child;
  };
  el.empty = () => {
    for (const child of el.children) child.parent = null;
    el.children.length = 0;
    el.textContent = "";
  };
  el.remove = () => el.parent?.removeChild(el);
  Object.defineProperties(el, {
    parentNode: { get: () => el.parent },
    childNodes: { get: () => el.children },
    firstChild: { get: () => el.children[0] || null },
    nextSibling: { get: () => el.parent?.children[el.parent.children.indexOf(el) + 1] || null },
  });
  return el;
}

function deferred() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

const projectRoot = path.resolve("/projects").split(path.sep).join("/");
const projects = [
  { id: "alpha", name: "Alpha", cwd: `${projectRoot}/alpha`, notePath: "Projects/Alpha.md" },
  { id: "beta", name: "Beta", cwd: `${projectRoot}/beta`, notePath: "Projects/Beta.md" },
];

const task = (key, column = "todo", extra = {}) => ({
  key, column, sourcePath: `Journal/${key}.md`, line: 2, raw: `- TODO ${key}`,
  blockId: "", title: key, kw: "TODO", conflict: false, parentTitle: "", ...extra,
});

const snapshot = (id, tasks = [], extra = {}) => ({
  project: projects.find((project) => project.id === id), projects, tasks, unreadable: 0, ...extra,
});

function setup({ activePath = "Projects/Alpha.md", snapshotFor = (id) => snapshot(id) } = {}) {
  let nextTimer = 0;
  const pending = new Map();
  const timerHost = {
    setTimeout(fn) { const id = ++nextTimer; pending.set(id, fn); return id; },
    clearTimeout(id) { pending.delete(id); },
  };
  const indexDriver = {
    projects, instances: [], starts: 0, disposals: 0, invalidations: [],
    snapshot: snapshotFor, openSource: async () => {}, setStatus: async () => {},
  };
  const workspace = { getActiveFile: () => ({ path: activePath }), requestSaveLayout() {} };
  const app = { workspace };
  const contentEl = element();
  contentEl.ownerDocument.defaultView = timerHost;
  const plugin = { app, indexDriver };
  const view = new ProjectTaskBoardView({ app, contentEl }, plugin);
  return { view, plugin, indexDriver, pending, async flush() {
    const callbacks = [...pending.values()];
    pending.clear();
    for (const callback of callbacks) await callback();
  } };
}

function setupMount({ activePath = "Projects/Alpha.md", snapshotFor = (id) => snapshot(id, [task("embedded")]) } = {}) {
  let nextTimer = 0;
  const pending = new Map();
  const timerHost = {
    setTimeout(fn) { const id = ++nextTimer; pending.set(id, fn); return id; },
    clearTimeout(id) { pending.delete(id); },
  };
  const indexDriver = {
    projects, instances: [], starts: 0, disposals: 0, invalidations: [],
    snapshot: snapshotFor, openSource: async () => {}, setStatus: async () => {},
  };
  const app = { workspace: { getActiveFile: () => ({ path: activePath }), requestSaveLayout() {} } };
  const containerEl = element();
  containerEl.ownerDocument.defaultView = timerHost;
  const panel = mountProjectTaskBoard({ app, indexDriver }, containerEl, { notePath: "Projects/Alpha.md" });
  return { panel, containerEl, indexDriver };
}

test("project board reuses its tab and passes explicit or active-note selection", async () => {
  const calls = [];
  const leaf = { async setViewState(state) { calls.push(state); } };
  let created = 0;
  const plugin = { app: { workspace: {
    getLeavesOfType(type) { assert.equal(type, PROJECT_TASK_BOARD_TYPE); return [leaf]; },
    getLeaf() { created++; return leaf; },
    getActiveFile: () => ({ path: "Projects/Alpha.md" }),
    revealLeaf: async (target) => assert.equal(target, leaf),
  } } };
  assert.equal(await openProjectTaskBoard(plugin), leaf);
  assert.deepEqual(calls[0].state, { project: "", cwd: "", notePath: "Projects/Alpha.md" });
  await openProjectTaskBoard(plugin, { project: "Beta" });
  assert.deepEqual(calls[1].state, { project: "Beta", cwd: "", notePath: "" });
  assert.equal(created, 0);
});

test("project board infers the active project and retains cards and controls on refresh", async () => {
  let tasks = [task("past", "done", { kw: "DONE" }), task("future")];
  const { view, indexDriver } = setup({ snapshotFor: (id) => snapshot(id, tasks, { unreadable: 2 }) });
  await view.onOpen();
  assert.equal(indexDriver.starts, 1);
  assert.equal(view.getState().project, "alpha");
  assert.equal(view._columns.get("done").cards.children.length, 1);
  const card = view._columns.get("todo").cards.children[0];
  const status = card._statusEl;
  status.focus();
  tasks = [tasks[0], { ...tasks[1], title: "Revised task" }];
  await view.refresh();
  assert.equal(view._columns.get("todo").cards.children[0], card);
  assert.equal(card._statusEl, status);
  assert.equal(status.focused, true);
  assert.equal(card._titleEl.textContent, "Revised task");
  assert.match(view._warningEl.textContent, /2 notes/);
  await view.onClose();
  assert.equal(indexDriver.disposals, 1);
});

test("project board mounts the same embedded panel for workbench project pages", async () => {
  const { panel, containerEl, indexDriver } = setupMount();
  await panel.ready;
  assert.equal(containerEl.classList.contains("ad-view"), true);
  assert.equal(containerEl.classList.contains("is-embedded"), true);
  assert.equal(containerEl.querySelector(".ad-project-task-board__title"), null);
  assert.equal(containerEl.querySelector(".ad-project-task-board__picker").hidden, true);
  assert.equal(containerEl.findAll((el) => el.classList.contains("ad-project-task-board__card"))[0]._task.title, "embedded");
  panel.close();
  assert.equal(indexDriver.disposals, 1);
});

test("project board ignores an older project's delayed snapshot", async () => {
  const first = deferred();
  const { view } = setup({ snapshotFor: (id) => id === "alpha" ? first.promise : snapshot(id, [task("Beta task")]) });
  const opening = view.onOpen();
  await Promise.resolve();
  await view.setState({ project: "beta" });
  first.resolve(snapshot("alpha", [task("Stale Alpha task")]));
  await opening;
  assert.equal(view._projectEl.value, "beta");
  assert.equal(view._columns.get("todo").cards.children[0]._task.title, "Beta task");
  await view.onClose();
});

test("project board debounces change events and discards stale or post-close results", async () => {
  const { view, indexDriver, pending, flush } = setup();
  await view.onOpen();
  const first = deferred();
  indexDriver.snapshot = () => first.promise;
  const refreshing = view.refresh();
  await Promise.resolve();
  indexDriver.instances[0].onChange();
  indexDriver.instances[0].onChange();
  assert.equal(pending.size, 1);
  first.resolve(snapshot("alpha", [task("Outdated")]));
  await refreshing;
  assert.equal(view._columns.get("todo").cards.children.length, 0);
  indexDriver.snapshot = () => snapshot("alpha", [task("Current")]);
  await flush();
  assert.equal(view._columns.get("todo").cards.children[0]._task.title, "Current");
  indexDriver.snapshot = () => snapshot("alpha", [], { stale: true });
  await view.refresh();
  assert.equal(view._columns.get("todo").cards.children[0]._task.title, "Current");
  assert.equal(pending.size, 1);
  const late = deferred();
  indexDriver.snapshot = () => late.promise;
  const closingLoad = view.refresh();
  await Promise.resolve();
  await view.onClose();
  late.resolve(snapshot("alpha", [task("After close")]));
  await closingLoad;
  assert.equal(view._columns.get("todo").cards.children[0]._task.title, "Current");
  assert.equal(indexDriver.disposals, 1);
  assert.equal(pending.size, 0);
});

test("project board leaves unmatched notes at project selection and uses registered names first", async () => {
  let scans = 0;
  const { view } = setup({ activePath: "Journal/Today.md", snapshotFor: (id) => { scans++; return snapshot(id); } });
  await view.onOpen();
  assert.equal(scans, 0);
  assert.equal(view._columnsEl.hidden, true);
  await view.setState({ project: "Beta", cwd: projects[0].cwd, notePath: projects[0].notePath });
  assert.equal(view._projectEl.value, "beta");
  assert.equal(scans, 1);
  await view.onClose();
});

test("project board sends status and source actions to the canonical task service", async () => {
  let current = task("canonical");
  const { view, indexDriver } = setup({ snapshotFor: (id) => snapshot(id, [current]) });
  await view.onOpen();
  const card = view._columns.get("todo").cards.children[0];
  let opened;
  indexDriver.openSource = async (source) => { opened = source; };
  await card._sourceEl.events.click();
  assert.equal(opened, current);
  indexDriver.setStatus = async (source, keyword) => {
    assert.equal(source, current);
    assert.equal(keyword, "DONE");
    assert.equal(card._statusEl.disabled, true);
    current = { ...current, column: "done", kw: keyword };
  };
  card._statusEl.value = "DONE";
  await card._statusEl.events.change();
  assert.equal(view._columns.get("todo").cards.children.length, 0);
  const completed = view._columns.get("done").cards.children[0];
  assert.equal(completed._statusEl.value, "DONE");
  assert.equal(completed._statusEl.disabled, false);
  indexDriver.setStatus = async () => { throw new Error("Source changed"); };
  completed._statusEl.value = "TODO";
  await completed._statusEl.events.change();
  assert.equal(completed._statusEl.value, "DONE");
  assert.match(completed._errorEl.textContent, /Source changed/);
  await view.onClose();
});

test("project board matches merged note paths without guessing between duplicate project names", async () => {
  const choices = [
    { ...projects[0], notePaths: [projects[0].notePath, "Projects/Alternate-home.md"] },
    { id: "note:One/Twin.md", name: "Twin", cwd: "", notePath: "One/Twin.md" },
    { id: "note:Two/Twin.md", name: "Twin", cwd: "", notePath: "Two/Twin.md" },
  ];
  const { view, indexDriver } = setup({ activePath: "Projects/Alternate-home.md" });
  indexDriver.projects = choices;
  indexDriver.snapshot = (id) => ({ project: choices.find((entry) => entry.id === id), projects: choices, tasks: [], unreadable: 0 });
  await view.onOpen();
  assert.equal(view._projectEl.value, "alpha");
  await view.setState({ project: "Twin" });
  assert.equal(view._projectEl.value, "");
  await view.setState({ project: "Twin", notePath: "Two/Twin.md" });
  assert.equal(view._projectEl.value, "note:Two/Twin.md");
  await view.setState({ project: "alpha", notePath: "Two/Twin.md" });
  assert.equal(view._projectEl.value, "alpha");
  await view.onClose();
});

test("project board matches worktree cwd, filters/searches, paginates done column, drags cards, adds TODOs, and shows external sessions", async () => {
  const doneTasks = Array.from({ length: 35 }, (_, i) => task(`done-${i}`, "done", { kw: "DONE", sortTs: 1000 + i, sourceType: "journal" }));
  const extSession = {
    key: "ext:s1", kind: "session", sid: "s1", agent: "codex", column: "review",
    title: "External Session", excerpt: "Last summary", runtimeState: "wait", runtimeLabel: "等你",
    sourceLabel: "外部会话", session: { sid: "s1", agent: "codex" },
  };
  const items = [
    task("alpha-note", "todo", { sourcePath: "Projects/Alpha.md", sourceType: "project", sourceLabel: "项目页", excerpt: "Ship feature" }),
    task("daily-work", "doing", { kw: "DOING", sourcePath: "2026-12-09.md", sourceType: "journal", sourceLabel: "2026-12-09" }),
    ...doneTasks,
  ];
  const calls = { added: [], status: [], openedConv: [] };
  const { view, plugin, indexDriver } = setup({
    activePath: "Unrelated.md",
    snapshotFor: (id) => snapshot(id, items, { externalSessions: view._includeExternal ? [extSession] : [] }),
  });
  indexDriver.addTodo = async (proj, title) => { calls.added.push([proj.id, title]); return true; };
  indexDriver.setStatus = async (item, kw) => { calls.status.push([item.key, kw]); };
  plugin.openConversation = (sess) => { calls.openedConv.push(sess.sid); };

  await view.onOpen();
  await view.setState({ cwd: `${projects[0].cwd}/.claude/worktrees/feat-x` });
  assert.equal(view._projectEl.value, "alpha", "worktree path resolves to registered project root");

  // Done pagination (35 -> 30 + Show more -> 35)
  const doneCol = view._columns.get("done");
  assert.equal(doneCol.cards.children.length, 30);
  assert.equal(doneCol.moreBtn.hidden, false);
  await doneCol.moreBtn.events.click();
  assert.equal(doneCol.cards.children.length, 35);
  assert.equal(doneCol.moreBtn.hidden, true);

  // External session card is non-draggable and opens conversation
  const revCard = view._columns.get("review").cards.children[0];
  assert.equal(revCard.draggable, false);
  assert.equal(revCard.classList.contains("is-session"), true);
  await revCard._sourceEl.events.click();
  assert.deepEqual(calls.openedConv, ["s1"]);

  // Drag todo card onto done column
  const todoCard = view._columns.get("todo").cards.children[0];
  assert.equal(todoCard.draggable, true);
  await todoCard.events.dragstart({ dataTransfer: { setData() {} } });
  const doneSection = doneCol.cards.parent;
  await doneSection.events.drop({ preventDefault() {} });
  assert.deepEqual(calls.status, [["alpha-note", "DONE"]]);

  // Source filter & sticky quick-add TODO (Kanban/List inline addInput removed)
  assert.equal(view._columns.get("todo").addInput, undefined);
  assert.equal(view._listGroups.get("todo").addInput, undefined);
  view._sourceFilterEl.value = "project";
  await view._sourceFilterEl.events.change();
  assert.equal(view._columns.get("doing").cards.children.length, 0);
  view._sourceFilterEl.value = "all";
  await view._sourceFilterEl.events.change();

  // Sticky quick-add TODO: placeholder switches with target & IME guard + Enter submits
  const quickAdd = view._addTodoEl;
  assert.ok(quickAdd, "sticky quick-add TODO input exists");
  assert.equal(quickAdd.placeholder, "Add TODO to project note (Enter)…");
  await quickAdd.events.keydown({ key: "Enter", isComposing: true, preventDefault() {} });
  assert.equal(calls.added.length, 0, "IME composition Enter does not submit");
  quickAdd.value = "Inline task";
  await quickAdd.events.keydown({ key: "Enter", preventDefault() {} });
  assert.deepEqual(calls.added, [["alpha", "Inline task"]]);
  assert.equal(quickAdd.value, "");
  assert.equal(quickAdd.disabled, false);
  assert.equal(view._toastEl.hidden, false);

  // Placeholder adapts when target project has no bound project note vs __all__
  const unboundProj = { id: "alpha", name: "Alpha", cwd: `${projectRoot}/alpha`, notePath: "" };
  indexDriver.snapshot = (id) => id === "__all__"
    ? { project: { id: "__all__", name: "All projects", isAll: true }, projects: [unboundProj], tasks: items, unreadable: 0 }
    : { project: unboundProj, projects: [unboundProj], tasks: items, unreadable: 0 };
  await view.refresh();
  assert.equal(quickAdd.placeholder, "Add TODO to project note (unbound, Enter to choose)…");
  await view.setState({ project: "__all__" });
  assert.equal(quickAdd.placeholder, "Add TODO to \"Alpha\" (unbound project note, Enter to choose)…");

  // Unbound project opens 3-choice TodoDestinationModal (bind existing / create new / today's journal)
  const openedModals = [];
  const prevModalOpen = Modal.prototype.open;
  const prevModalClose = Modal.prototype.close;
  const prevFuzzyOpen = FuzzySuggestModal.prototype.open;
  Modal.prototype.open = function () { this.contentEl = element(); openedModals.push(this); this.onOpen?.(); };
  Modal.prototype.close = function () { this._closed = true; this.onClose?.(); };
  FuzzySuggestModal.prototype.open = function () { openedModals.push(this); };
  try {
    indexDriver.addTodo = async (proj, title, opts) => { calls.added.push([proj.id, title, opts?.target || "auto", proj.notePath]); return true; };
    indexDriver.bindProjectNote = async (_proj, p) => { unboundProj.notePath = p; return { path: p }; };
    indexDriver.createProjectNote = async (_proj, { path: p }) => { unboundProj.notePath = p; return { path: p, created: true }; };

    // 1) Journal option leaves notePath empty and writes with target: "journal"
    quickAdd.value = "Unbound task";
    await quickAdd.events.keydown({ key: "Enter", preventDefault() {} });
    assert.equal(openedModals.length, 1);
    assert.equal(quickAdd.value, "Unbound task", "input kept while modal is awaiting choice");
    await openedModals[0]._journalBtn.onclick();
    assert.deepEqual(calls.added.at(-1), ["alpha", "Unbound task", "journal", ""]);
    assert.equal(quickAdd.value, "");
    assert.equal(openedModals[0]._closed, true);

    // 2) Bind existing note option picks a Vault note, binds, and writes with target: "project"
    quickAdd.value = "Bind task";
    await quickAdd.events.keydown({ key: "Enter", preventDefault() {} });
    const destModalBind = openedModals.at(-1);
    destModalBind._bindBtn.onclick();
    const picker = openedModals.at(-1);
    picker.onChooseItem({ path: "Notes/AlphaBound.md" });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls.added.at(-1), ["alpha", "Bind task", "project", "Notes/AlphaBound.md"]);
    assert.equal(quickAdd.value, "");

    // 3) Create project note option creates & binds default note path, then writes with target: "project"
    unboundProj.notePath = "";
    await view.refresh();
    quickAdd.value = "Create note task";
    await quickAdd.events.keydown({ key: "Enter", preventDefault() {} });
    const destModalCreate = openedModals.at(-1);
    assert.equal(destModalCreate._createInput.value, "Alpha.md");
    await destModalCreate._createBtn.onclick();
    assert.deepEqual(calls.added.at(-1), ["alpha", "Create note task", "project", "Alpha.md"]);
    assert.equal(quickAdd.value, "");
  } finally {
    Modal.prototype.open = prevModalOpen;
    Modal.prototype.close = prevModalClose;
    FuzzySuggestModal.prototype.open = prevFuzzyOpen;
  }

  // Bound project submits directly and surfaces errors in _errorEl on rejection while keeping input usable
  unboundProj.notePath = "Projects/Alpha.md";
  await view.refresh();
  indexDriver.addTodo = async () => { throw new Error("Disk full"); };
  quickAdd.value = "Failing task";
  await quickAdd.events.keydown({ key: "Enter", preventDefault() {} });
  assert.equal(view._errorEl.hidden, false);
  assert.match(view._errorEl.textContent, /Disk full/);
  assert.equal(quickAdd.value, "Failing task");
  assert.equal(quickAdd.disabled, false);
  await view.onClose();
});

test("project board renders 5th paused column, list view toggle, inline record drawer, and project log creation/strip", async () => {
  const pausedTask = task("paused-item", "paused", {
    kw: "PAUSED",
    hasAiRecord: true,
    recordLines: ["第1轮：**结论**：Hit rate limit", "❓ Retry later?"],
  });
  const plainTask = task("todo-note", "todo", {
    recordLines: ["Handwritten step 1"],
  });
  const calls = { status: [], createdLog: [], openedLog: [] };
  const { view, plugin, indexDriver } = setup({
    snapshotFor: (id) => snapshot(id, [pausedTask, plainTask], {
      logNotes: [{ path: "Projects/Alpha/日志/2026-12-09 梳理.md", title: "2026-12-09 梳理", day: "2026-12-09" }],
    }),
  });
  indexDriver.setStatus = async (item, kw) => { calls.status.push([item.key, kw]); };
  indexDriver.createProjectLog = async (proj) => { calls.createdLog.push(proj.id); return { path: "Projects/Alpha/日志/new.md", created: true }; };
  plugin.app.workspace.openLinkText = async (p) => { calls.openedLog.push(p); };

  await view.onOpen();
  assert.equal(view._columns.get("paused").cards.children.length, 1);

  // Inline record accordion toggles without re-scanning
  const pCard = view._columns.get("paused").cards.children[0];
  assert.equal(pCard._detailsBtn.hidden, false);
  assert.equal(pCard._recordsEl.hidden, true);
  assert.match(pCard._detailsBtn.textContent, /View conclusions & records \(2\)/);
  await pCard._detailsBtn.events.click({ stopPropagation() {} });
  assert.equal(pCard._recordsEl.hidden, false);
  assert.equal(pCard._recordsEl.children.length, 2);

  // Open-state survives refresh
  await view.refresh();
  assert.equal(view._columns.get("paused").cards.children[0]._recordsEl.hidden, false);

  // Project log chip opens target log, New log note invokes createProjectLog
  assert.equal(view._logsEl.hidden, false);
  const logChip = view._logsEl.children.find((c) => c.classList.contains("ad-project-task-board__logchip"));
  await logChip.events.click();
  assert.deepEqual(calls.openedLog, ["Projects/Alpha/日志/2026-12-09 梳理.md"]);
  await view._newLogBtn.events.click();
  assert.deepEqual(calls.createdLog, ["alpha"]);

  // Toggle Board <-> List view
  assert.equal(view._listEl.hidden, true);
  await view._listModeBtn.events.click();
  assert.equal(view.getState().viewMode, "list");
  assert.equal(view._columnsEl.hidden, true);
  assert.equal(view._listEl.hidden, false);
  assert.equal(view._listGroups.get("paused").cards.children.length, 1);
  assert.equal(view._listGroups.get("todo").cards.children.length, 1);

  // Drag card from todo onto paused column after switching back to board
  await view._boardModeBtn.events.click();
  assert.equal(view._columns.get("todo").cards.children.length, 1);
  const tCard = view._columns.get("todo").cards.children[0];
  await tCard.events.dragstart({ dataTransfer: { setData() {} } });
  await view._columns.get("paused").cards.parent.events.drop({ preventDefault() {} });
  assert.deepEqual(calls.status, [["todo-note", "PAUSED"]]);
  await view.onClose();
});

test("workbench decision queue enforces evidence gate, undo toast, inline Q&A, and zero state", async () => {
  const reviewTask = task("rev-1", "review", {
    kw: "TOREVIEW",
    projectId: "alpha",
    projectName: "Alpha",
    hasPendingQuestion: true,
    pendingQuestion: "Choose target branch?",
    recordLines: ["Check diff summary"],
    agent: "codex",
  });
  let tasks = [reviewTask];
  const calls = { status: [], replies: [], save: 0 };
  const { view, plugin, indexDriver } = setup({
    snapshotFor: (id) => snapshot(id, tasks, {
      project: id === "__all__" ? { id: "__all__", name: "All Projects", isAll: true, notePath: "", cwd: "" } : projects.find((p) => p.id === id),
    }),
  });
  plugin.settings = { ui: { projectBoard: { altitude: 0 } } };
  plugin.saveSettings = async () => { calls.save++; };
  indexDriver.setStatus = async (item, kw) => {
    calls.status.push([item.key, kw]);
    tasks = tasks.map((t0) => (t0.key === item.key ? { ...t0, kw, column: kw === "DONE" ? "done" : "review" } : t0));
  };
  indexDriver.replyToTask = async (item, answer, opts) => {
    calls.replies.push([item.key, answer, opts]);
  };

  await view.onOpen();
  await view.setState({ project: "__all__", viewMode: "decision" });
  assert.equal(view._columnsEl.hidden, true);
  assert.equal(view._stageEl.hidden, false);

  const card = view._cardEls.get("rev-1");
  assert.ok(card);
  assert.equal(card._crumbEl.children[0].textContent, "Alpha");
  assert.equal(card._replyEl.hidden, false);

  // Inline Q&A reply
  const replyInput = card._replyEl.children.find((c) => c.tagName === "INPUT");
  assert.ok(replyInput);
  replyInput.value = "main";
  await replyInput.events.keydown({ key: "Enter", isComposing: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(calls.replies.length, 1);
  assert.equal(calls.replies[0][0], "rev-1");
  assert.equal(calls.replies[0][1], "main");

  // Decision card 1st button adjusts task status (replacing duplicate Approve/Close/Resume/Defer buttons)
  const statusActionBtn = card._approvalEl.children[0];
  assert.ok(statusActionBtn?.classList?.contains?.("ad-ptb-act--status"));
  assert.equal(card._readBtn, undefined, "mark-read button removed");
  assert.equal(card._approvalEl.children.some((b) => b.classList?.contains?.("is-defer")), false);

  let lastMenu = null;
  const origShowPos = Menu.prototype.showAtPosition;
  const origShowMouse = Menu.prototype.showAtMouseEvent;
  Menu.prototype.showAtPosition = function () { lastMenu = this; };
  Menu.prototype.showAtMouseEvent = function () { lastMenu = this; };
  try {
    await statusActionBtn.events.click({ stopPropagation() {} });
    const kws = lastMenu.items.filter((i) => !i.separator).map((i) => i.title);
    assert.deepEqual(kws.slice(0, 9), ["TODO", "DOING", "PAUSED", "DONE", "CANCELLED", "FAILED", "SUSPENDED", "LATER", "WAITING"]);
    await card._handlers.onCommitStatus(card, "DONE");
  } finally {
    Menu.prototype.showAtPosition = origShowPos;
    Menu.prototype.showAtMouseEvent = origShowMouse;
  }

  assert.deepEqual(calls.status, [["rev-1", "DONE"]]);
  assert.equal(view._toastEl.hidden, false);
  assert.ok(view._stageEl.children[0].children.some((c) => c.classList.contains("ad-ptb-zero")));

  // Undo from toast reverts to TOREVIEW
  const undoBtn = view._toastEl.children.find((c) => c.classList.contains("ad-ptb-toast__undo"));
  assert.ok(undoBtn);
  await undoBtn.events.click();
  assert.deepEqual(calls.status[1], ["rev-1", "TOREVIEW"]);
  assert.ok(view._cardEls.get("rev-1"));
  await view.onClose();
});

test("workbench removes mark-read, supports decision external session tracking, context submenu status order, pin dock, and agents filter", async () => {
  const doingA = task("doing-a", "doing", { kw: "DOING", agent: "claude", excerpt: "Step A", projectId: "alpha", projectName: "Alpha", session: { sid: "s-a", agent: "claude" } });
  const doingB = task("doing-b", "doing", { kw: "DOING", agent: "codex", excerpt: "Step B", projectId: "alpha", projectName: "Alpha" });
  const extNeed = {
    key: "sess-1",
    kind: "session",
    column: "review",
    agent: "codex",
    sid: "11111111-2222-4333-8444-555555555511",
    runtimeState: "needs-approval",
    runtimeLabel: "Waiting",
    title: "External approval session",
    projectId: "alpha",
    projectName: "Alpha",
    session: { sid: "11111111-2222-4333-8444-555555555511", agent: "codex" },
  };
  const added = [];
  const { view, plugin, indexDriver } = setup({
    snapshotFor: (id) => snapshot(id, [doingA, doingB], { externalSessions: [extNeed] }),
  });
  plugin.settings = { ui: { projectBoard: { altitude: 0 } } };
  plugin.saveSettings = async () => {};
  indexDriver.addTodo = async (proj, title, opts) => {
    added.push([proj.id, title, opts]);
    return true;
  };

  await view.onOpen();
  view._setViewMode("progress");
  const cardA = view._cardEls.get("doing-a");
  assert.ok(cardA);
  assert.equal(cardA._readBtn, undefined);
  assert.equal(cardA._pinBtn, undefined, "card header does not render a pin button");
  assert.equal(view._stageEl.children.some((s) => s.children.some((c) => c.classList.contains("ad-ptb-foldbtn"))), false, "no read progress fold");

  // Right-click context menu places status change in level-2 submenu matching Image-2 order & keeps Pin to dock
  let ctxMenu = null;
  const origShowPos = Menu.prototype.showAtPosition;
  Menu.prototype.showAtPosition = function () { ctxMenu = this; };
  try {
    cardA.events.contextmenu({ clientX: 40, clientY: 50, preventDefault() {}, stopPropagation() {} });
    assert.equal(ctxMenu.items[0]?.disabled, undefined, "board context menu does not start with a disabled task-name header");
    assert.equal(ctxMenu.items[0]?.title, "Change task status");
    assert.equal(ctxMenu.items.some((it) => it.disabled && String(it.title || "").includes(doingA.title)), false);
    const statusSubItem = ctxMenu.items.find((it) => it.title === "Change task status");
    assert.ok(statusSubItem?.submenu, "context menu has status change submenu");
    const subKws = statusSubItem.submenu.items.filter((i) => !i.separator).map((i) => i.title);
    assert.deepEqual(subKws.slice(0, 9), ["TODO", "DOING", "PAUSED", "DONE", "CANCELLED", "FAILED", "SUSPENDED", "LATER", "WAITING"]);

    const pinMenuItem = ctxMenu.items.find((it) => it.title === "Pin to dock");
    assert.ok(pinMenuItem, "context menu still provides Pin to dock");
    await pinMenuItem.handler();
    assert.equal(view._pinDockWrap.hidden, false);
    assert.equal(plugin.settings.ui.projectBoard.pinnedTasks.includes("doing-a"), true);

    // Note cards no longer render inline "对话"/"View session" buttons (overflow prevention);
    // conversation transcript lives in the card right-click menu.
    assert.equal(cardA._convBtn, undefined);
    const hasInlineConv = cardA._approvalEl.children.some((c) => /Conversation|View session|对话/.test(c.textContent || ""));
    assert.equal(hasInlineConv, false, "board cards must not render inline conversation buttons");
    const convMenuItem = ctxMenu.items.find((it) => it.title === "View session transcript");
    assert.ok(convMenuItem, "right-click context menu provides View session transcript for tasks with a session");
    let openedSid = "";
    plugin.openConversation = (sess) => { openedSid = sess.sid; };
    await convMenuItem.handler();
    assert.equal(openedSid, "s-a");

    // When canContinueSession is false, Continue conversation (follow up) is omitted.
    assert.equal(ctxMenu.items.some((it) => it.title === "Continue conversation (follow up)"), false);

    // When canContinueSession is true and openFollowUp is available, Continue conversation (follow up) appears and calls openFollowUp.
    let followUpTarget = null;
    plugin.canContinueSession = () => true;
    plugin.openFollowUp = (sess, opts) => { followUpTarget = { sess, opts }; };
    cardA.events.contextmenu({ clientX: 40, clientY: 50, preventDefault() {}, stopPropagation() {} });
    const followMenuItem = ctxMenu.items.find((it) => it.title === "Continue conversation (follow up)");
    assert.ok(followMenuItem, "right-click context menu provides Continue conversation (follow up) when resumable");
    await followMenuItem.handler();
    assert.equal(followUpTarget?.sess?.sid, "s-a");
    delete plugin.canContinueSession;
    delete plugin.openFollowUp;
  } finally {
    Menu.prototype.showAtPosition = origShowPos;
  }

  // External session card in Decision view exposes "Track as task" as 1st button & records into project note with sid
  view._setViewMode("decision");
  const extCard = view._cardEls.get("sess-1");
  assert.ok(extCard);
  assert.ok(extCard._approvalEl.children[0]?.classList?.contains?.("ad-ptb-act--status"));
  await view._commitStatus(extCard, "PAUSED");
  assert.deepEqual(added[0], ["alpha", "External approval session", { keyword: "PAUSED", agent: "codex", sid: "11111111-2222-4333-8444-555555555511" }]);
  assert.equal(view._toastEl.hidden, false);

  // Agents filter narrows stage items
  view._setViewMode("agents");
  assert.equal(view._agentBarEl.hidden, false);
  const codexChip = view._agentBarEl.children.find((c) => c.children.some((s) => /Codex/i.test(s.textContent || "")));
  assert.ok(codexChip);
  await codexChip.events.click();
  assert.equal(view._cardEls.has("doing-a"), false);
  assert.equal(view._cardEls.has("doing-b"), true);

  // Publish composer calls addTodo with keyword and agent
  view._setViewMode("publish");
  const composer = view._stageEl.children.find((c) => c.classList.contains("ad-ptb-composer"));
  assert.ok(composer);
  const input = composer.children[0];
  const bar = composer.children[1];
  const agentSel = bar.children[0];
  const kwSel = bar.children[1];
  const addBtn = bar.children[2];
  input.value = "Write release notes";
  agentSel.value = "codex";
  kwSel.value = "todo4AI";
  await addBtn.events.click();
  assert.deepEqual(added.at(-1), ["alpha", "Write release notes", { keyword: "todo4AI", agent: "codex" }]);
  await view.onClose();
});

function findByClass(root, cls) {
  if (!root?.children) return null;
  for (const child of root.children) {
    if (child.classList?.contains?.(cls)) return child;
    const hit = findByClass(child, cls);
    if (hit) return hit;
  }
  return null;
}

test("altitude dock supports global vs single-card scope, 1/2/3 keyboard flow, and embedded compact fallback", async () => {
  const tA = task("alt-a", "doing", { kw: "DOING", agent: "claude", recordLines: ["Step 1", "Step 2"] });
  const tB = task("alt-b", "doing", { kw: "DOING", agent: "codex", recordLines: ["Step B1"] });
  const { view, plugin } = setup({ snapshotFor: (id) => snapshot(id, [tA, tB]) });
  plugin.settings = { ui: { projectBoard: { altitude: 0 } } };
  plugin.saveSettings = async () => {};
  view.contentEl.clientWidth = 960;

  await view.onOpen();
  const dock = findByClass(view.contentEl, "ad-altitude-dock");
  const inlineAlt = findByClass(view.contentEl, "ad-ptb-inline-alt");
  assert.ok(dock);
  assert.equal(dock.hidden, false);
  assert.equal(inlineAlt.hidden, true);
  assert.equal(view._cardEls.get("alt-a")._recordsEl.hidden, true);
  assert.equal(view._cardEls.get("alt-a")._techEl.hidden, true);

  // Dock uses magnifying-glass icon without "Altitude" / "海拔" text
  assert.ok(findByClass(dock, "ad-altitude-dock__icon"));
  assert.equal(/Altitude|海拔/.test(dock.textContent || ""), false);

  // Press "2" globally -> altitude 1 (details open, tech still hidden)
  await view.contentEl.events.keydown({ key: "2", preventDefault() {} });
  assert.equal(plugin.settings.ui.projectBoard.altitude, 1);
  assert.equal(view._cardEls.get("alt-a")._recordsEl.hidden, false);
  assert.equal(view._cardEls.get("alt-a")._techEl.hidden, true);

  // Normal click folds/expands card without triggering multi-select
  await view._cardEls.get("alt-a").events.click({ target: view._cardEls.get("alt-a") });
  assert.equal(view._selectedKeys.size, 0);
  assert.equal(view._bulkBarEl.hidden, true);
  assert.equal(view._cardEls.get("alt-a")._recordsEl.hidden, true);
  await view._cardEls.get("alt-a").events.click({ target: view._cardEls.get("alt-a") });
  assert.equal(view._cardEls.get("alt-a")._recordsEl.hidden, false);

  // Multi-select card alt-a (via Cmd/Ctrl+click or menu/checkbox) -> single-card scope, press "3" -> only alt-a hits altitude 2
  await view._cardEls.get("alt-a").events.click({ target: view._cardEls.get("alt-a"), metaKey: true });
  const scopeEl = findByClass(dock, "ad-altitude-dock__scope");
  assert.equal(scopeEl.classList.contains("is-scoped"), true);
  assert.equal(view.contentEl.classList.contains("is-multiselect"), true);
  await view.contentEl.events.keydown({ key: "3", preventDefault() {} });
  assert.equal(plugin.settings.ui.projectBoard.altitude, 1);
  assert.equal(view._cardEls.get("alt-a")._techEl.hidden, false);
  assert.equal(view._cardEls.get("alt-b")._techEl.hidden, true);

  // Escape clears single-card selection scope
  await view.contentEl.events.keydown({ key: "Escape", preventDefault() {} });
  assert.equal(scopeEl.classList.contains("is-scoped"), false);
  await view.onClose();

  // Embedded panel hides floating dock and reveals inline segmented fallback
  const { panel, containerEl } = setupMount();
  await panel.ready;
  const embDock = findByClass(containerEl, "ad-altitude-dock");
  const embInline = findByClass(containerEl, "ad-ptb-inline-alt");
  assert.equal(embDock.hidden, true);
  assert.equal(embInline.hidden, false);
  panel.close();
});

test("focus review opens split pane with step ruler, chronological timeline filters, 6-dot expansion, and Esc exit", async () => {
  const lines = Array.from({ length: 10 }, (_, idx) => (idx === 3 ? "❓ Confirm deploy target?" : `第${idx + 1}轮：Completed step ${idx + 1}`));
  const fTask = task("focus-1", "review", {
    kw: "TOREVIEW",
    projectId: "alpha",
    projectName: "Alpha",
    agent: "claude",
    recordLines: lines,
    hasPendingQuestion: true,
    pendingQuestion: "Confirm deploy target?",
  });
  const { view, plugin } = setup({ snapshotFor: (id) => snapshot(id, [fTask]) });
  plugin.settings = { ui: { projectBoard: { altitude: 0 } } };
  plugin.saveSettings = async () => {};

  await view.onOpen();
  // Select card and press Enter to open Focus Review
  await view._cardEls.get("focus-1").events.click({ target: view._cardEls.get("focus-1") });
  await view.contentEl.events.keydown({ key: "Enter", preventDefault() {} });

  assert.equal(view.contentEl.classList.contains("is-view-focus"), true);
  assert.equal(view._stepRulerEl.hidden, false);
  const focusEl = findByClass(view.contentEl, "ad-ptb-focus");
  assert.ok(focusEl);

  // Default asc order truncates 10 steps to 8 visible + 1 more-dots button
  const stepsEl = findByClass(focusEl, "ad-ptb-focus__steps");
  const moreBtn = findByClass(stepsEl, "ad-ptb-card__more-dots");
  assert.ok(moreBtn);
  assert.equal(stepsEl.children.filter((c) => c.classList.contains("ad-ptb-focus__step")).length, 8);

  // Click 6-dot expander to reveal all 10 steps
  await moreBtn.events.click();
  assert.equal(findByClass(view.contentEl, "ad-ptb-focus__steps").children.filter((c) => c.classList.contains("ad-ptb-focus__step")).length, 10);

  // Filter only ❓ questions
  const qChip = findByClass(view.contentEl, "ad-ptb-focus__filters").children.find((c) => c.dataset.filter === "question");
  await qChip.events.click();
  assert.equal(findByClass(view.contentEl, "ad-ptb-focus__steps").children.filter((c) => c.classList.contains("ad-ptb-focus__step")).length, 1);

  // Toggle timeline desc order
  const orderBtn = findByClass(view.contentEl, "ad-ptb-focus__order");
  await orderBtn.events.click();
  assert.equal(plugin.settings.ui.projectBoard.timelineOrder, "desc");

  // Escape exits Focus Review cleanly
  await view.contentEl.events.keydown({ key: "Escape", preventDefault() {} });
  assert.equal(view.contentEl.classList.contains("is-view-focus"), false);
  assert.equal(view._stepRulerEl.hidden, true);
  await view.onClose();
});

test("workbench fixes: concise altitude 0 hiding, defer immediate reorder, grouped agents, reverse-log focus order, and CSS contracts", async () => {
  const needok = task("dec-1", "review", {
    kw: "NEEDOK",
    projectId: "alpha",
    projectName: "Alpha",
    agent: "codex",
    hasPendingQuestion: true,
    pendingQuestion: "Merge strategy? A) Squash / B) Rebase",
    recordLines: ["第2轮：**结论**：Second", "第1轮：**结论**：First", "⏱ 08:00 · 10k"],
  });
  const paused = task("dec-2", "paused", { kw: "PAUSED", projectId: "alpha", projectName: "Alpha", agent: "claude" });
  const { view, plugin } = setup({
    snapshotFor: (id) => snapshot(id, [needok, paused], {
      project: id === "__all__" ? { id: "__all__", name: "All Projects", isAll: true, notePath: "", cwd: "" } : projects.find((p) => p.id === id),
    }),
  });
  plugin.settings = { ui: { projectBoard: { altitude: 0 } } };
  plugin.saveSettings = async () => {};

  await view.onOpen();
  await view.setState({ project: "__all__", viewMode: "decision" });

  // Altitude 0 hides source & status footer on decision stage, and hides duplicate reply header
  const decCard = view._cardEls.get("dec-1");
  assert.equal(decCard._sourceEl.hidden, true);
  assert.equal(decCard._statusWrap.hidden, true);
  assert.equal(decCard._replyEl.children.some((c) => c.classList?.contains?.("ad-ptb-card__reply-q")), false);
  assert.equal(decCard._replyEl.findAll((c) => c.classList?.contains?.("ad-ptb-card__reply-chip")).length, 2);

  // Agents stage groups by agent sections
  view._setViewMode("agents");
  assert.equal(view._stageEl.children.filter((c) => c.classList?.contains?.("ad-ptb-agentgrp")).length, 2);

  // Focus Review normalizes reverse-chronological logs (第2轮..第1轮) to chronological (第1轮 first) & omits ⏱ line
  await view._cardEls.get("dec-1")._focusBtn.events.click({ stopPropagation() {} });
  const stepTexts = findByClass(view.contentEl, "ad-ptb-focus__steps")
    .children.filter((c) => c.classList?.contains?.("ad-ptb-focus__step"))
    .map((c) => c.children[1].textContent);
  assert.equal(stepTexts.length, 2);
  assert.match(stepTexts[0], /第1轮/);
  assert.match(stepTexts[1], /第2轮/);

  // Normal click folds/expands card without selecting; Cmd/Ctrl+click selects and board background clears
  view._setViewMode("board");
  assert.equal(view._cardEls.get("dec-1")._sourceEl.hidden, false);
  await view._cardEls.get("dec-1").events.click({ target: view._cardEls.get("dec-1") });
  assert.equal(view._selectedKeys.size, 0);
  assert.equal(view._cardEls.get("dec-1").classList.contains("is-card-expanded"), true);
  await view._cardEls.get("dec-1").events.click({ target: view._cardEls.get("dec-1"), metaKey: true });
  assert.equal(view._selectedKeys.size, 1);
  await view.contentEl.events.click({ target: view.contentEl });
  assert.equal(view._selectedKeys.size, 0);

  // Multi-select checkbox updates bulk bar without clearing prior selections; estimate view buckets tasks; banner collapse button removed
  await decCard._selectEl.events.change({ stopPropagation() {} });
  assert.equal(view._selectedKeys.has("dec-1"), true);
  assert.equal(view._bulkBarEl.hidden, false);
  view._setViewMode("estimate");
  assert.ok(findByClass(view._stageEl, "ad-ptb-est-summary"));
  assert.equal(view._overflowBtn.classList.contains("is-active"), true);
  assert.equal(view._bannerToggleBtn, undefined);
  await view.onClose();

  // Static CSS contract check across modularized base + view stylesheets
  const rootDir = path.resolve(process.cwd());
  const readCss = (rel) => fs.readFileSync(path.join(rootDir, "src/styles", rel), "utf8");
  const rulerCss = readCss("base/attention-ruler.css");
  const boardCss = readCss("views/project-task-board.css");
  const cardsCss = readCss("views/project-board-cards.css");
  const focusCss = readCss("views/project-board-focus.css");
  const buttonsCss = readCss("base/buttons.css");
  const formsCss = readCss("base/forms.css");
  const surfacesCss = readCss("base/surfaces.css");
  const tokensCss = readCss("base/tokens.css");

  for (const needle of [".ad-ruler__col", ".ad-ruler__base", ".ad-ruler__shingle", ".ad-ruler__tip", ".ad-pin-chip", ".ad-step-ruler__step", "width: 14px", "height: 54px", "border: 1px solid var(--ad-board-accent);", "outline: 2px solid var(--ad-board-accent);"]) {
    assert.equal(rulerCss.includes(needle), true, `Missing CSS rule ${needle} in attention-ruler.css`);
  }
  for (const needle of [".ad-toolbtn", ".ad-toolbar-sep"]) {
    assert.equal(buttonsCss.includes(needle), true, `Missing base button primitive ${needle}`);
  }
  for (const needle of [".ad-select-shell", ".ad-seg"]) {
    assert.equal(formsCss.includes(needle), true, `Missing base form primitive ${needle}`);
  }
  assert.equal(surfacesCss.includes(".ad-sr-only"), true, "Missing .ad-sr-only in base/surfaces.css");
  for (const needle of [".ad-ptb-jumpback", ".ad-ptb-bulk", ".ad-project-task-board__quickadd", "--ad-jump-pad"]) {
    assert.equal(boardCss.includes(needle), true, `Missing CSS rule ${needle} in project-task-board.css`);
  }
  for (const needle of ["left: 16px;", "bottom: 16px;"]) {
    assert.equal(focusCss.includes(needle), true, `Missing CSS rule ${needle} in project-board-focus.css`);
  }
  assert.equal(boardCss.includes(".ad-project-task-board__addinput"), false, "Deprecated Kanban inline addinput rule must stay removed");
  assert.equal(boardCss.includes("is-banner-collapsed"), false, "Removed banner collapse rule must stay absent");
  assert.equal(boardCss.includes(".ad-ptb-metabar"), false, "Removed meta banner CSS must stay absent");
  assert.equal(cardsCss.includes(".ad-ptb-card:hover .ad-ptb-card__check"), false, "Hover checkbox rule must stay removed");
  assert.equal(cardsCss.includes("& .ad-ptb-card__actions { flex-wrap: nowrap;"), false, "Board card actions must wrap instead of overflowing");
  const combinedBoardCss = `${rulerCss}\n${boardCss}\n${cardsCss}\n${focusCss}`;
  assert.equal(/var\(--ad-(?:ok|pill-ok-|prio-p[012])/.test(combinedBoardCss), false, "Undefined --ad-ok/--ad-prio-p* variables must not appear");
  assert.equal(tokensCss.includes("--ad-board-accent:"), true, "Missing neutral board accent token in base/tokens.css");
  assert.equal(boardCss.includes("--ad-accent: var(--ad-board-accent);"), true, "Project Task Board must override --ad-accent via --ad-board-accent");
  assert.equal(/var\(--interactive-accent/.test(combinedBoardCss), false, "Board views must use --ad-accent/--ad-board-accent instead of raw --interactive-accent");
  const lastHiddenIdx = boardCss.lastIndexOf("& .ad-ptb-stage[hidden]");
  const stageDisplayIdx = boardCss.indexOf("& .ad-ptb-stage {");
  assert.equal(lastHiddenIdx > stageDisplayIdx, true, "[hidden] rules must appear after display rules");
});

test("workbench exposes 6 primary tabs with 'All' replacing 'List', and syncs sidebar highlight on open/close", async () => {
  let sidebarRenders = 0;
  const { view, plugin } = setup({ snapshotFor: (id) => snapshot(id, [task("t1")]) });
  plugin.views = new Set([{ render() { sidebarRenders += 1; } }]);
  await view.onOpen();

  const tabIds = [...view._tabBtns.keys()];
  assert.deepEqual(tabIds, ["decision", "progress", "publish", "agents", "board", "list"]);
  assert.equal(view._tabBtns.get("list")._labelEl.textContent, "All");
  assert.equal(plugin.activeBoardProject?.id, "alpha");
  assert.ok(sidebarRenders >= 1);

  const prevRenders = sidebarRenders;
  await view.setState({ project: "__all__" });
  assert.equal(plugin.activeBoardProject, null);
  assert.equal(plugin.boardVisible, true);
  assert.ok(sidebarRenders > prevRenders);

  await view.setState({ project: "beta" });
  assert.equal(plugin.activeBoardProject?.id, "beta");
  assert.equal(plugin.boardVisible, true);
  await view.onClose();
  assert.equal(plugin.activeBoardProject, null);
  assert.equal(plugin.boardVisible, false);
});

test("clicking any attention ruler bar jumps, expands hidden accordions/pages, falls back to All list, and flashes target card", async () => {
  const doneTasks = Array.from({ length: 34 }, (_, i) => task(`done-${i}`, "done", {
    kw: "DONE",
    sortTs: 1000 - i,
    title: `Done item ${i}`,
  }));
  const doingRead = task("doing-read", "doing", {
    kw: "DOING",
    title: "Already read progress item",
    agent: "codex",
  });
  const decTask = task("dec-pinned", "review", {
    kw: "NEEDOK",
    title: "Pinned review task",
    hasPendingQuestion: true,
    pendingQuestion: "Ship this?",
    agent: "claude",
    recordLines: ["第1轮进展：准备就绪", "❓ 问题：Ship this?"],
  });
  const { view, plugin } = setup({
    snapshotFor: () => snapshot("alpha", [decTask, doingRead, ...doneTasks]),
  });
  plugin.settings = {
    ui: {
      projectBoard: {
        version: 2,
        pinnedTasks: ["dec-pinned"],
        altitude: 0,
        altitudeDock: { collapsed: false },
      },
    },
  };
  await view.onOpen();

  // 1. Progress view renders doing cards directly (no mark-read fold) and clicking ruler bar flashes card
  view._setViewMode("progress");
  view._jumpToCard("doing-read");
  const doingEl = view._cardEls.get("doing-read");
  assert.ok(doingEl, "progress jump renders target card");
  assert.equal(doingEl.classList.contains("is-flash"), true);
  assert.equal(doingEl.classList.contains("is-selected-bar"), true);

  // 2. Estimate view: done item is not rendered in estimate buckets -> clicking ruler bar switches to All ('list') & expands _doneLimit past 30
  view._setViewMode("estimate");
  assert.equal(view._cardEls.has("done-32"), false);
  const doneBar = view._rulerWrap._barsEl.children.find((el) => el.dataset?.rulerKey === "done-32");
  assert.ok(doneBar, "40% done bar is present on ruler");
  doneBar.events.click({ stopPropagation() {} });
  assert.equal(view._viewMode, "list", "hidden item in estimate falls back to canonical All list view");
  assert.ok(view._doneLimit >= 33, "done pagination expands so deep item renders");
  const deepDoneCard = view._cardEls.get("done-32");
  assert.ok(deepDoneCard);
  assert.equal(deepDoneCard.classList.contains("is-selected-bar"), true);
  assert.equal(deepDoneCard.classList.contains("is-flash"), true);

  // 3. Pin Dock click on item absent from publish view switches to All list; blocked filter jump resets _agentFilter
  view._setViewMode("publish");
  const pinChip = view._pinDockWrap._listEl.children[0];
  assert.ok(pinChip);
  pinChip.events.click({ stopPropagation() {} });
  assert.equal(view._viewMode, "list");
  assert.equal(view._cardEls.get("dec-pinned")?.classList?.contains?.("is-flash"), true);

  view._agentFilter = "codex";
  view._setViewMode("publish");
  view._jumpToCard("dec-pinned");
  assert.equal(view._agentFilter, "all");
  assert.equal(view._viewMode, "list");
  assert.equal(view._cardEls.get("dec-pinned")?.classList?.contains?.("is-flash"), true);

  // 4. Sidebar session fallback works cleanly with non-Array HTMLCollection children (no .find method)
  const sessEl = element("div");
  sessEl.dataset.sid = "sid-sidebar-fallback";
  sessEl.dataset.agent = "codex";
  let scrolledSidebar = false;
  sessEl.scrollIntoView = () => { scrolledSidebar = true; };
  const htmlBody = {
    children: {
      0: sessEl,
      length: 1,
      [Symbol.iterator]: function* () { yield sessEl; },
    },
  };
  plugin.views = new Set([{ _shell: { projectsSlots: { cardEls: new Map([["alpha", { _body: htmlBody }]]) } } }]);
  const extSnap = snapshot("alpha", [decTask], {
    externalSessions: [{ key: "ext-fallback", kind: "session", sid: "sid-sidebar-fallback", agent: "codex", column: "doing", session: { sid: "sid-sidebar-fallback", agent: "codex" } }],
  });
  view._lastSnapshot = extSnap;
  view._includeExternal = false;
  // Remove board card after lookup by simulating non-renderable item via _renderSnapshot clearing or calling directly when filtered out:
  view._sourceFilter = "journal";
  const origFiltered = view._filteredItems.bind(view);
  view._filteredItems = (s, opts) => origFiltered(s, opts).filter((it) => it.key !== "ext-fallback");
  assert.equal(view._jumpToCard("ext-fallback"), true);
  assert.equal(scrolledSidebar, true);
  assert.equal(sessEl.classList.contains("is-flash"), true);
  assert.equal(sessEl.classList.contains("is-selected-bar"), true);
  view._filteredItems = origFiltered;
  view._sourceFilter = "all";
  view._includeExternal = true;
  view._lastSnapshot = snapshot("alpha", [decTask, doingRead, ...doneTasks]);

  // 5. Focus Review step ruler resets filter when clicking hidden step and flashes the row
  view._zoomIntoCard("dec-pinned");
  view._timelineFilter = "question";
  view._renderSnapshot(view._lastSnapshot);
  view._stepRulerEl.children[0].events.click();
  assert.equal(view._timelineFilter, "all");
  assert.equal(view._stageEl._stepEls.get("step-0")?.classList?.contains?.("is-flash"), true);

  await view.onClose();
});

test("board column dragging persists columnOrder across board and list views, aligns attention ruler spatially, and resets via menu", async () => {
  const tasks = [
    task("t-todo", "todo", { kw: "TODO" }),
    task("t-doing", "doing", { kw: "DOING" }),
    task("t-rev", "review", { kw: "TOREVIEW" }),
    task("t-done", "done", { kw: "DONE" }),
    task("t-pause", "paused", { kw: "PAUSED" }),
  ];
  const { view, plugin } = setup({
    snapshotFor: () => snapshot("alpha", tasks),
  });
  plugin.settings = { ui: {} };
  await view.onOpen();
  await view.setState({ project: "alpha" }, {});

  const rulerGroupsOf = (targetView = view) => {
    const out = [];
    for (const child of targetView._rulerWrap._barsEl.children) {
      const g = child.dataset?.rulerGroup;
      if (g && out[out.length - 1] !== g) out.push(g);
    }
    return out;
  };
  assert.ok(view._projectEl.closest(".ad-ptb-head__lead"), "project picker is anchored in left .ad-ptb-head__lead");
  assert.equal(Boolean(view._projectEl.closest(".ad-project-task-board__controls")), false, "picker stays outside dynamic right action controls");
  assert.ok(view._overflowBtn.closest(".ad-ptb-head__utils"), "overflow menu sits in far-right header utilities");
  assert.deepEqual([...view._columns.keys()], ["todo", "doing", "review", "done", "paused"]);
  assert.deepEqual(rulerGroupsOf(), ["col:todo", "col:doing", "col:review", "col:done", "col:paused"]);

  const pausedCol = view._columns.get("paused");
  const todoCol = view._columns.get("todo");
  const reviewCol = view._columns.get("review");
  assert.equal(pausedCol.titleEl.draggable, true);

  // Drag paused before todo
  pausedCol.titleEl.events.dragstart({ stopPropagation() {}, dataTransfer: { setData() {} } });
  todoCol.el.getBoundingClientRect = () => ({ left: 0, width: 200 });
  todoCol.el.events.dragover({ preventDefault() {}, clientX: 20, dataTransfer: {} });
  await todoCol.el.events.drop({ preventDefault() {}, stopPropagation() {} });

  assert.deepEqual([...view._columns.keys()], ["paused", "todo", "doing", "review", "done"]);
  assert.deepEqual(view._columnsEl.children.map((c) => c.dataset.columnId), ["paused", "todo", "doing", "review", "done"]);
  assert.deepEqual([...view._listGroups.keys()], ["paused", "todo", "doing", "review", "done"]);
  assert.deepEqual(view._listEl.children.map((c) => c.dataset.columnId), ["paused", "todo", "doing", "review", "done"]);
  assert.deepEqual(plugin.settings.ui.projectBoard.columnOrder, ["paused", "todo", "doing", "review", "done"]);
  assert.deepEqual(rulerGroupsOf(), ["col:paused", "col:todo", "col:doing", "col:review", "col:done"]);

  // Drag todo after review
  todoCol.titleEl.events.dragstart({ stopPropagation() {}, dataTransfer: { setData() {} } });
  reviewCol.el.getBoundingClientRect = () => ({ left: 0, width: 200 });
  reviewCol.el.events.dragover({ preventDefault() {}, clientX: 180, dataTransfer: {} });
  await reviewCol.el.events.drop({ preventDefault() {}, stopPropagation() {} });

  assert.deepEqual([...view._columns.keys()], ["paused", "doing", "review", "todo", "done"]);
  assert.deepEqual(plugin.settings.ui.projectBoard.columnOrder, ["paused", "doing", "review", "todo", "done"]);
  assert.deepEqual(rulerGroupsOf(), ["col:paused", "col:doing", "col:review", "col:todo", "col:done"]);

  // List ("All") view preserves same column order and ruler spatial sync
  view._setViewMode("list");
  assert.deepEqual(rulerGroupsOf(), ["col:paused", "col:doing", "col:review", "col:todo", "col:done"]);

  // Fresh board instance restores persisted columnOrder
  await view.onClose();
  const reopenContent = element();
  reopenContent.ownerDocument.defaultView = view.contentEl.ownerDocument.defaultView;
  const reopened = new ProjectTaskBoardView({ app: plugin.app, contentEl: reopenContent }, plugin);
  await reopened.onOpen();
  await reopened.setState({ project: "alpha" }, {});
  assert.deepEqual([...reopened._columns.keys()], ["paused", "doing", "review", "todo", "done"]);
  assert.deepEqual([...reopened._listGroups.keys()], ["paused", "doing", "review", "todo", "done"]);
  assert.deepEqual(rulerGroupsOf(reopened), ["col:paused", "col:doing", "col:review", "col:todo", "col:done"]);

  // Overflow menu resets column order cleanly
  let openedMenu = null;
  const origShow = Menu.prototype.showAtMouseEvent;
  Menu.prototype.showAtMouseEvent = function showSpy() { openedMenu = this; };
  try {
    reopened._overflowBtn.events.click({});
    const resetColItem = openedMenu.items.find((it) => it.title === "Reset board column order");
    assert.ok(resetColItem);
    resetColItem.handler();
    assert.deepEqual([...reopened._columns.keys()], ["todo", "doing", "review", "done", "paused"]);
    assert.deepEqual(plugin.settings.ui.projectBoard.columnOrder, ["todo", "doing", "review", "done", "paused"]);
  } finally {
    Menu.prototype.showAtMouseEvent = origShow;
  }
  await reopened.onClose();
});

test("board cards replace Reassign with Continue, restrict re-delegation to context menu, and route Grill-me/Articulate via FollowUp when continuable", async () => {
  const desktopTask = task("paused-agy", "paused", {
    kw: "PAUSED",
    sourcePath: "Projects/Alpha.md",
    line: 5,
    agent: "antigravity",
    sid: "agy-sid-1",
    session: { sid: "agy-sid-1", agent: "antigravity", transport: "" },
  });
  const codexTask = task("paused-codex", "paused", {
    kw: "PAUSED",
    sourcePath: "Projects/Alpha.md",
    line: 9,
    agent: "codex",
    sid: "codex-sid-1",
    session: { sid: "codex-sid-1", agent: "codex", transport: "app-server" },
  });

  const { view, plugin } = setup({
    snapshotFor: (id) => snapshot(id, [desktopTask, codexTask]),
  });
  const calls = { followUp: [], openClient: [], delegateModal: [], grip: [] };
  plugin.settings = { ui: { projectBoard: { altitude: 1 } } };
  plugin.saveSettings = async () => {};
  plugin.canContinueSession = (sess) => sess?.agent === "codex";
  plugin.openFollowUp = (sess, opts) => calls.followUp.push({ sess, opts });
  plugin.openClientSession = (sess) => calls.openClient.push(sess);
  plugin.openDelegateModal = (p, l, opts) => calls.delegateModal.push({ path: p, line: l, opts });
  plugin.gripSend = (item) => calls.grip.push(item);

  await view.onOpen();
  const agyCard = view._cardEls.get("paused-agy");
  const codexCard = view._cardEls.get("paused-codex");
  assert.ok(agyCard && codexCard);

  // Neither card shows Reassign inline; both show Continue
  const labelOf = (btn) => btn.children.map((c) => c.textContent || "").join("");
  const agyBtnTexts = agyCard._approvalEl.children.map(labelOf);
  const codexBtnTexts = codexCard._approvalEl.children.map(labelOf);
  assert.equal(agyBtnTexts.includes("Reassign"), false);
  assert.equal(codexBtnTexts.includes("Reassign"), false);
  assert.equal(agyBtnTexts.includes("Continue"), true);
  assert.equal(codexBtnTexts.includes("Continue"), true);

  // Clicking Continue on desktop Antigravity card calls openClientSession (NOT openDelegateModal/gripSend)
  const agyContinueBtn = agyCard._approvalEl.children.find((b) => labelOf(b) === "Continue");
  await agyContinueBtn.events.click();
  assert.equal(calls.openClient.length, 1);
  assert.equal(calls.openClient[0].sid, "agy-sid-1");
  assert.equal(calls.delegateModal.length, 0);
  assert.equal(calls.grip.length, 0);

  // Clicking Continue on Codex card calls openFollowUp
  const codexContinueBtn = codexCard._approvalEl.children.find((b) => labelOf(b) === "Continue");
  await codexContinueBtn.events.click();
  assert.equal(calls.followUp.length, 1);
  assert.equal(calls.followUp[0].sess.sid, "codex-sid-1");

  let ctxMenu = null;
  const origShowPos = Menu.prototype.showAtPosition;
  Menu.prototype.showAtPosition = function () { ctxMenu = this; };
  try {
    // Desktop Antigravity context menu exposes Open in client + Delegate again (new session), and Grill-me falls back to openDelegateModal
    agyCard.events.contextmenu({ clientX: 40, clientY: 50, preventDefault() {}, stopPropagation() {} });
    assert.ok(ctxMenu.items.some((it) => it.title === "Open in client"));
    const reDelegateAgy = ctxMenu.items.find((it) => it.title === "Delegate again (new session)");
    assert.ok(reDelegateAgy);
    await reDelegateAgy.handler();
    assert.deepEqual(calls.delegateModal.at(-1), { path: "Projects/Alpha.md", line: 5, opts: undefined });

    const grillAgy = ctxMenu.items.find((it) => it.title === "Grill-me · Ask & clarify");
    assert.ok(grillAgy);
    await grillAgy.handler();
    assert.equal(calls.delegateModal.at(-1).line, 5);
    assert.ok(calls.delegateModal.at(-1).opts?.promptSuffix?.includes("grill-me"));

    // Codex context menu exposes Continue conversation (follow up) + Delegate again (new session),
    // and Grill-me / AI Expand route through openFollowUp with initialPrompt
    codexCard.events.contextmenu({ clientX: 40, clientY: 50, preventDefault() {}, stopPropagation() {} });
    assert.ok(ctxMenu.items.some((it) => it.title === "Continue conversation (follow up)"));
    assert.ok(ctxMenu.items.some((it) => it.title === "Delegate again (new session)"));
    const grillCodex = ctxMenu.items.find((it) => it.title === "Grill-me · Ask & clarify");
    const artCodex = ctxMenu.items.find((it) => it.title === "AI Expand / Articulate");
    assert.ok(grillCodex && artCodex);
    await grillCodex.handler();
    assert.equal(calls.followUp.at(-1).sess.sid, "codex-sid-1");
    assert.ok(calls.followUp.at(-1).opts?.initialPrompt?.includes("grill-me"));
    await artCodex.handler();
    assert.equal(calls.followUp.at(-1).sess.sid, "codex-sid-1");
    assert.ok(calls.followUp.at(-1).opts?.initialPrompt?.includes("articulate"));
  } finally {
    Menu.prototype.showAtPosition = origShowPos;
  }
  await view.onClose();
});

test("board attention ruler hover hides project name in single-project view, shows it in All Projects, and never shows Agent", async () => {
  const hoverTask = task("hover-1", "done", {
    kw: "DONE",
    title: "alpha -> 修复某个问题",
    projectId: "alpha",
    projectName: "Alpha",
    agent: "antigravity",
    excerpt: "**任务**：完整说明；**结论**：已修复",
  });
  const { view } = setup({
    snapshotFor: (id) => snapshot(id, [hoverTask], {
      project: id === "__all__" ? { id: "__all__", name: "All Projects", isAll: true, notePath: "", cwd: "" } : projects.find((p) => p.id === id),
    }),
  });

  await view.onOpen();
  const singleBar = view._rulerWrap._barsEl.children.find((el) => el.dataset?.rulerKey === "hover-1");
  assert.ok(singleBar);
  singleBar.events.mouseenter();
  assert.equal(view._rulerWrap._tipEl.hidden, false);
  assert.equal(view._rulerWrap._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-project")).length, 0);
  assert.equal(view._rulerWrap._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-meta")).length, 0);
  assert.equal(view._rulerWrap._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-title"))[0]?.textContent, "修复某个问题");
  assert.equal(view._rulerWrap._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-detail"))[0]?.textContent, "任务：完整说明；结论：已修复");
  assert.equal(/alpha|antigravity/i.test(view._rulerWrap._tipEl.textContent), false);

  await view.setState({ project: "__all__" });
  const allBar = view._rulerWrap._barsEl.children.find((el) => el.dataset?.rulerKey === "hover-1");
  assert.ok(allBar);
  allBar.events.mouseenter();
  assert.equal(view._rulerWrap._tipEl.hidden, false);
  assert.equal(view._rulerWrap._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-project"))[0]?.textContent, "Alpha");
  assert.equal(view._rulerWrap._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-meta")).length, 0);
  assert.equal(view._rulerWrap._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-title"))[0]?.textContent, "修复某个问题");
  assert.equal(view._rulerWrap._tipEl.findAll((c) => c.classList?.contains("ad-ruler__tip-detail"))[0]?.textContent, "任务：完整说明；结论：已修复");
  assert.equal(/antigravity/i.test(view._rulerWrap._tipEl.textContent), false);

  await view.onClose();
});

test("updateBoardCard skips redundant DOM rebuilds when signature matches and updates on change", () => {
  const host = element();
  const card = createBoardCard(host, {});
  const t0 = task("sig-1", "doing", { kw: "DOING", excerpt: "First summary", agent: "codex" });
  const ctx0 = { viewMode: "board", altitude: 1, profile: { tone: "doing", colorTone: "doing", segment: "active", height: 68, tier: 1 } };
  updateBoardCard(card, t0, ctx0);
  let badgeClears = 0;
  const origEmpty = card._badgesEl.empty;
  card._badgesEl.empty = () => { badgeClears++; return origEmpty.call(card._badgesEl); };

  updateBoardCard(card, { ...t0 }, { ...ctx0 });
  assert.equal(badgeClears, 0, "identical task + ctx skips DOM rebuild");

  updateBoardCard(card, { ...t0, excerpt: "Changed summary" }, { ...ctx0 });
  assert.equal(badgeClears, 1, "changed field triggers DOM update");
});

test("focus review renders timeline steps and child subtasks as collapsed subcards with expand/toggle-all/ruler-auto-expand", async () => {
  const parent = task("p-1", "doing", {
    kw: "DOING",
    sourcePath: "Projects/Alpha.md",
    line: 2,
    recordLines: ["第1轮：Step one", "第2轮：Step two"],
  });
  const child = task("c-1", "todo", {
    kw: "TODO",
    sourcePath: "Projects/Alpha.md",
    line: 5,
    parentLine: 2,
    excerpt: "Child detail preview",
  });
  const { view, plugin } = setup({ snapshotFor: (id) => snapshot(id, [parent, child]) });
  plugin.settings = { ui: { projectBoard: { altitude: 0 } } };
  plugin.saveSettings = async () => {};

  await view.onOpen();
  await view._cardEls.get("p-1")._focusBtn.events.click({ stopPropagation() {} });

  const stepCards = findByClass(view.contentEl, "ad-ptb-focus__steps").children.filter((c) => c.classList?.contains("ad-ptb-focus__step"));
  assert.equal(stepCards.length, 2);
  for (const sc of stepCards) {
    assert.equal(sc.children[0].getAttribute("aria-expanded"), "false");
    assert.equal(sc.children[1].hidden, true);
  }
  // Subtask starts collapsed
  const subCard = findByClass(view.contentEl, "ad-ptb-focus__subcard");
  assert.ok(subCard);
  const subRowBtn = findByClass(subCard, "ad-ptb-focus__subrow");
  const subBody = findByClass(subCard, "ad-ptb-focus__subbody");
  assert.equal(subRowBtn.getAttribute("aria-expanded"), "false");
  assert.equal(subBody.hidden, true);

  // Clicking first step header expands only that step
  await stepCards[0].children[0].events.click();
  const afterOne = findByClass(view.contentEl, "ad-ptb-focus__steps").children.filter((c) => c.classList?.contains("ad-ptb-focus__step"));
  assert.equal(afterOne[0].children[0].getAttribute("aria-expanded"), "true");
  assert.equal(afterOne[0].children[1].hidden, false);
  assert.equal(afterOne[1].children[0].getAttribute("aria-expanded"), "false");

  // Expand all / Collapse all button
  const toggleAll = findByClass(view.contentEl, "ad-ptb-focus__toggleall");
  await toggleAll.events.click();
  const afterAll = findByClass(view.contentEl, "ad-ptb-focus__steps").children.filter((c) => c.classList?.contains("ad-ptb-focus__step"));
  assert.equal(afterAll.every((c) => c.children[0].getAttribute("aria-expanded") === "true"), true);
  await findByClass(view.contentEl, "ad-ptb-focus__toggleall").events.click();
  const afterCollapse = findByClass(view.contentEl, "ad-ptb-focus__steps").children.filter((c) => c.classList?.contains("ad-ptb-focus__step"));
  assert.equal(afterCollapse.every((c) => c.children[0].getAttribute("aria-expanded") === "false"), true);

  // Clicking a subtask row expands its body; zooming into child starts with collapsed subcards
  await findByClass(view.contentEl, "ad-ptb-focus__subrow").events.click();
  assert.equal(findByClass(view.contentEl, "ad-ptb-focus__subbody").hidden, false);
  await findByClass(view.contentEl, "ad-ptb-focus__subgo").events.click({ stopPropagation() {} });
  assert.equal(view._focusKey, "c-1");
  assert.equal(view._focusExpandedSubtasks.size, 0);
  await view.onClose();
});

test("project-level saved layout persists per project, restores on switch, and clears via overflow menu", async () => {
  const { view, plugin } = setup({
    snapshotFor: (id) => snapshot(id, [task(`${id}-1`, "todo", { kw: "TODO" }), task(`${id}-2`, "paused", { kw: "PAUSED" })]),
  });
  plugin.settings = { ui: { projectBoard: { version: 3, altitude: 0 } } };
  plugin.saveSettings = async () => {};

  await view.onOpen();
  await view.setState({ project: "alpha" });
  view._setViewMode("list");
  view._reorderColumn("paused", "todo", false);
  view._setAltitude(2);
  view._sourceFilter = "project";
  view._includeExternal = false;
  view._focusSplitRatio = 62;
  view._saveLayoutBtn.events.click();

  assert.ok(plugin.settings.ui.projectBoard.projectLayouts);
  assert.equal(view._saveLayoutBtn.classList.contains("is-saved"), true);
  assert.equal(view._saveLayoutBtn.classList.contains("is-dirty"), false);

  // Reset global defaults so beta (with no saved layout) observes unmodified globals
  plugin.settings.ui.projectBoard.columnOrder = ["todo", "doing", "review", "done", "paused"];
  plugin.settings.ui.projectBoard.altitude = 0;
  plugin.settings.ui.projectBoard.lastViewMode = "board";

  // Calling setState with explicit viewMode on the SAME project must not leave _explicitViewMode sticky when switching away
  await view.setState({ project: "alpha", viewMode: "list" });
  assert.equal(view._explicitViewMode, false);

  // Switch to beta (no saved layout) via project switcher -> reverts to global defaults
  view._projectEl.value = "beta";
  view._projectEl.events.change();
  await view.refresh();
  assert.equal(view._viewMode, "board");
  assert.deepEqual([...view._columns.keys()], ["todo", "doing", "review", "done", "paused"]);
  assert.equal(view._effectiveAltitude(), 0);
  assert.equal(view._sourceFilter, "all");
  assert.equal(view._includeExternal, true);
  assert.equal(view._focusSplitRatio, 50);

  // Switch back to alpha -> automatically restores saved layout
  await view.setState({ project: "alpha" });
  assert.equal(view._viewMode, "list");
  assert.deepEqual([...view._columns.keys()], ["paused", "todo", "doing", "review", "done"]);
  assert.equal(view._effectiveAltitude(), 2);
  assert.equal(view._sourceFilter, "project");
  assert.equal(view._includeExternal, false);
  assert.equal(view._focusSplitRatio, 62);

  // Tweaking alpha marks save button dirty without mutating global altitude
  view._setAltitude(0);
  assert.equal(view._saveLayoutBtn.classList.contains("is-dirty"), true);
  assert.equal(plugin.settings.ui.projectBoard.altitude, 0);

  // Clear saved layout via overflow menu
  let openedMenu = null;
  const origShow = Menu.prototype.showAtMouseEvent;
  Menu.prototype.showAtMouseEvent = function spy() { openedMenu = this; };
  try {
    view._overflowBtn.events.click({});
    const restoreItem = openedMenu.items.find((it) => it.title === "Restore saved project layout");
    assert.ok(restoreItem);
    const clearItem = openedMenu.items.find((it) => it.title === "Clear saved project layout");
    assert.ok(clearItem);
    clearItem.handler();
    assert.equal(view._saveLayoutBtn.classList.contains("is-saved"), false);
  } finally {
    Menu.prototype.showAtMouseEvent = origShow;
  }
  await view.onClose();
});

test("board New project button opens CreateProjectModal and switches to created project", async () => {
  const { view, plugin, indexDriver } = setup();
  let openedModal = null;
  const origOpen = CreateProjectModal.prototype.open;
  CreateProjectModal.prototype.open = function () { openedModal = this; };
  indexDriver.createProject = async (opts) => {
    const proj = { id: `note:${opts.name}.md`, name: opts.name, cwd: "", notePath: `${opts.name}.md`, notePaths: [`${opts.name}.md`] };
    indexDriver.projects = [...indexDriver.projects, proj];
    return { ...proj, noteCreated: true, folderCreated: false };
  };
  try {
    await view.onOpen();
    assert.ok(view._newProjectBtn);
    view._newProjectBtn.events.click();
    assert.ok(openedModal);
    await openedModal.onCreated({ id: "note:Orbit.md", name: "Orbit", cwd: "", notePath: "Orbit.md" });
    assert.equal(view._selection.project, "note:Orbit.md");
  } finally {
    CreateProjectModal.prototype.open = origOpen;
    await view.onClose();
  }
});

test("Refresh status button triggers live agent rescan on desktop, skips scan on mobile, and prevents overlap", async () => {
  const { view, plugin, indexDriver } = setup();
  let extCalls = 0;
  let rescanCalls = 0;
  let releaseRescan;
  const waitRescan = new Promise((resolve) => { releaseRescan = resolve; });
  plugin.refreshExternalState = async () => { extCalls++; };
  plugin.rescanAndLog = async () => { rescanCalls++; await waitRescan; };

  await view.onOpen();
  assert.ok(view._refreshStatusBtn);
  assert.equal(view._refreshStatusBtn.getAttribute("aria-label"), "Refresh status");

  const first = view.refreshStatus();
  assert.equal(view._refreshStatusBtn.disabled, true);
  assert.equal(view._refreshStatusBtn.classList.contains("is-busy"), true);
  const overlap = await view.refreshStatus();
  assert.equal(overlap, false, "overlapping refreshStatus is ignored");
  releaseRescan();
  assert.equal(await first, true);
  assert.equal(extCalls, 1);
  assert.equal(rescanCalls, 1);
  assert.ok(indexDriver.invalidations.length >= 2);
  assert.equal(view._refreshStatusBtn.disabled, false);
  assert.equal(view._refreshStatusBtn.classList.contains("is-busy"), false);

  // Mobile skips local scan calls
  plugin.isMobile = true;
  await view.refreshStatus();
  assert.equal(extCalls, 1);
  assert.equal(rescanCalls, 1);
  await view.onClose();
});

test("board supports time-axis mode toggle, weekend bands, undated chip, bucket cycling, and /btw + Dream memory jumps", async () => {
  const now = Date.now();
  const DAY = 86_400_000;
  const tasksList = [
    task("t-undated", "todo", { kw: "TODO", title: "Backlog without date", sourcePath: "Projects/Alpha.md", eventTs: 0, sortTs: 0, tsPrecision: "none" }),
    task("t-early", "done", { kw: "DONE", title: "Early milestone", sourcePath: "Daily/2026-12-10.md", day: "2026-12-10", eventTs: now - 6 * DAY, sortTs: now - 6 * DAY, tsPrecision: "day" }),
    task("t-recent", "doing", { kw: "DOING", title: "Recent work", sourcePath: "Daily/2026-12-28.md", eventTs: now - 3600_000, sortTs: now - 3600_000, tsPrecision: "exact" }),
  ];
  const openedLinks = [];
  const openedConvs = [];
  const { view, plugin } = setup({ snapshotFor: (id) => snapshot(id, tasksList) });
  plugin.settings = { ui: { projectBoard: { version: 4, rulerMode: "status", rulerWindow: "30d" } } };
  plugin.saveSettings = async () => {};
  plugin.openConversation = (sess) => openedConvs.push(sess);
  plugin.app.workspace.openLinkText = async (p) => { openedLinks.push(p); return { view: { containerEl: element() } }; };
  plugin.usage = {
    meta: new Map([[
      "sid-btw-1",
      {
        sid: "sid-btw-1",
        agent: "codex",
        cwd: projects[0].cwd,
        lastAt: now - 1800_000,
        rounds: [{ n: 1, ask: "Why did build warn?", said: "Size budget", isBtw: true, at: now - 1800_000 }],
      },
    ]]),
  };
  const memFile = { path: "Agent Deck/记忆/alpha-rule.md", stat: { mtime: 100, size: 80 } };
  plugin.app.vault = {
    getAbstractFileByPath: (p) => (p === "Agent Deck/记忆" ? { children: [memFile] } : (p === memFile.path ? memFile : null)),
    cachedRead: async () => [
      "---",
      "id: m-alpha-1",
      "kind: lesson",
      "type: 项目经验",
      "state: 有效",
      "status: active",
      "date: 2026-12-27",
      "event_date: 2026-12-27",
      "project: Alpha",
      "verified: true",
      "---",
      "",
      "Always keep ruler DOM bounded",
      "",
    ].join("\n"),
  };

  await view.onOpen();
  // Default status mode keeps bars visible and skips timeline extras
  assert.equal(view._rulerWrap.classList.contains("is-time-mode"), false);
  assert.equal(view._rulerWrap._barsEl.hidden, false);
  assert.equal(view._timelineExtras.btw.length, 0);

  // Click Timeline toggle in header controls
  view._rulerWrap._headEl._modeBtns.get("time").events.click({ stopPropagation() {} });
  // Wait for lazy collector microtasks
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(view._rulerWrap.classList.contains("is-time-mode"), true);
  assert.equal(view._rulerWrap._timeEl.hidden, false);
  assert.equal(view._rulerWrap._headEl._undatedBtn.hidden, false);
  assert.match(view._rulerWrap._headEl._undatedBtn.textContent, /1/);
  assert.ok(view._rulerWrap._timeEl._bandsEl.children.some((b) => b.classList.contains("is-weekend")));
  assert.ok(view._rulerWrap._rulerTickEls.length >= 2);
  assert.equal(view._timelineExtras.btw.length, 1);
  assert.equal(view._timelineExtras.memories.length, 1);

  // Clicking a memory event opens its source note and records jump-back
  const memEvent = view._timelineExtras.memories[0];
  const memTick = view._rulerWrap._rulerTickEls.find((el) => el._bucket?.events?.some((e) => e.key === memEvent.key));
  assert.ok(memTick);
  // Click until memory event fires (if sharing a bucket, cycling reaches it)
  for (let i = 0; i < (memTick._bucket.events.length || 1) && !openedLinks.length; i += 1) {
    memTick.events.click({ stopPropagation() {} });
  }
  await Promise.resolve();
  assert.equal(openedLinks.includes("Agent Deck/记忆/alpha-rule.md"), true);

  // Clicking undated pill returns cleanly to status mode and selects the undated backlog task
  view._rulerWrap._headEl._undatedBtn.events.click({ stopPropagation() {} });
  assert.equal(view._rulerWrap.classList.contains("is-time-mode"), false);
  assert.equal(view._selectedBarKey, "t-undated");

  await view.onClose();
});

test("board live search bar enforces IME guard, 120ms debounce, / focus, Esc clear, Enter stepping, and dual-mode projection", async () => {
  const now = Date.now();
  const tasksList = [
    task("t-auth", "todo", { kw: "TODO", title: "Fix OAuth login", eventTs: now - 5000, sortTs: now - 5000, tsPrecision: "exact" }),
    task("t-cache", "doing", { kw: "DOING", title: "Tune cache", recordLines: ["💬 OAuth token cached cleanly"], eventTs: now - 2000, sortTs: now - 2000, tsPrecision: "exact" }),
    task("t-other", "done", { kw: "DONE", title: "Unrelated cleanup", eventTs: now - 86_400_000, sortTs: now - 86_400_000, tsPrecision: "day" }),
  ];
  const { view, plugin, flush } = setup({ snapshotFor: (id) => snapshot(id, tasksList) });
  plugin.settings = { ui: { projectBoard: { version: 4, rulerMode: "status" } } };
  plugin.saveSettings = async () => {};

  await view.onOpen();
  const searchInput = view._searchInputEl;
  assert.ok(searchInput);

  // `/` keyboard shortcut focuses search input
  view.contentEl.events.keydown({ key: "/", target: view.contentEl, preventDefault() {} });
  assert.equal(searchInput.focused, true);

  // IME composition suppresses premature input updates until compositionend
  searchInput.events.compositionstart();
  searchInput.value = "oau";
  searchInput.events.input({ isComposing: true });
  assert.equal(view._searchQuery, "");
  searchInput.value = "oauth";
  searchInput.events.compositionend();
  assert.equal(view._searchQuery, "oauth");

  // Status mode keeps ALL 3 bars on the ruler, marking 2 hits + 1 dimmed, while filtering cards below to 2
  assert.equal(view._rulerWrap._rulerBarEls.length, 3);
  assert.equal(view._rulerWrap._rulerBarEls.filter((b) => b.classList.contains("is-search-hit")).length, 2);
  assert.equal(view._rulerWrap._rulerBarEls.filter((b) => b.classList.contains("is-search-dim")).length, 1);
  assert.equal(view._rulerWrap._rulerBarEls.filter((b) => b.classList.contains("is-search-current")).length, 1);
  assert.equal(view._cardEls.size, 2);
  assert.match(view._summaryEl.textContent, /2 of 3/);

  // Enter / Shift+Enter steps current search hit
  const firstHit = view._searchOrderedHits[0];
  const secondHit = view._searchOrderedHits[1];
  searchInput.events.keydown({ key: "Enter", shiftKey: false, preventDefault() {}, stopPropagation() {} });
  assert.equal(view._selectedBarKey, secondHit);
  searchInput.events.keydown({ key: "Enter", shiftKey: true, preventDefault() {}, stopPropagation() {} });
  assert.equal(view._selectedBarKey, firstHit);

  // Debounced unmatched query shows search empty state with one-click clear button
  searchInput.value = "nonexistent-needle";
  searchInput.events.input({ isComposing: false });
  assert.equal(view._searchQuery, "oauth", "debounced before timer flush");
  await flush();
  assert.equal(view._searchQuery, "nonexistent-needle");
  assert.equal(view._searchEmptyEl.hidden, false);
  assert.equal(view._cardEls.size, 0);

  // Escape inside search input clears search immediately
  searchInput.events.keydown({ key: "Escape", preventDefault() {}, stopPropagation() {} });
  assert.equal(view._searchQuery, "");
  assert.equal(view._searchEmptyEl.hidden, true);
  assert.equal(view._cardEls.size, 3);

  await view.onClose();
});

test("time-axis search stepping into /btw (without taskKey) and Dream memory immediately re-renders hit counter and tick highlight", async () => {
  const now = Date.now();
  const DAY = 86_400_000;
  const fmtLocalDay = (ms) => {
    const d = new Date(ms);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  };
  const taskDay = fmtLocalDay(now - 3 * DAY);
  const memDay = fmtLocalDay(now - 1 * DAY);
  const tasksList = [
    task("t-sync", "doing", { kw: "DOING", title: "Sync needle pipeline", sourcePath: `Daily/${taskDay}.md`, eventTs: now - 3 * DAY, sortTs: now - 3 * DAY, tsPrecision: "exact" }),
  ];
  const { view, plugin, flush } = setup({ snapshotFor: (id) => snapshot(id, tasksList) });
  plugin.settings = { ui: { projectBoard: { version: 4, rulerMode: "time", rulerWindow: "30d" } } };
  plugin.saveSettings = async () => {};
  plugin.app.workspace.openLinkText = async () => ({ view: { containerEl: element() } });
  plugin.usage = {
    meta: new Map([[
      "sid-btw-step",
      {
        sid: "sid-btw-step",
        agent: "codex",
        cwd: projects[0].cwd,
        lastAt: now - 2 * DAY,
        rounds: [{ n: 1, ask: "needle question?", said: "needle answer", isBtw: true, at: now - 2 * DAY }],
      },
    ]]),
  };
  const memFile = { path: "Agent Deck/记忆/needle-rule.md", stat: { mtime: 200, size: 90 } };
  plugin.app.vault = {
    getAbstractFileByPath: (p) => (p === "Agent Deck/记忆" ? { children: [memFile] } : (p === memFile.path ? memFile : null)),
    cachedRead: async () => [
      "---",
      "id: m-needle-1",
      "kind: lesson",
      "type: 项目经验",
      "state: 有效",
      "status: active",
      `date: ${memDay}`,
      `event_date: ${memDay}`,
      "project: Alpha",
      "verified: true",
      "---",
      "",
      "Keep needle highlight in sync",
      "",
    ].join("\n"),
  };

  await view.onOpen();
  await new Promise((r) => setTimeout(r, 15));

  const searchInput = view._searchInputEl;
  searchInput.value = "needle";
  searchInput.events.input({ isComposing: false });
  await flush();
  await new Promise((r) => setTimeout(r, 15));

  assert.equal(view._searchOrderedHits.length, 3);
  const btwKey = view._searchOrderedHits.find((k) => view._searchHitEventMap.get(k)?.kind === "btw");
  const memKey = view._searchOrderedHits.find((k) => view._searchHitEventMap.get(k)?.kind === "memory");
  assert.ok(btwKey && memKey);

  const hitCountText = () => view._rulerWrap._headEl._hitCountEl?.textContent || "";
  const findTick = (key) => view._rulerWrap._rulerTickEls.find((el) => el._bucket?.events?.some((e) => e.key === key));

  for (let step = 0; step < 3; step++) {
    const expectedKey = view._searchOrderedHits[view._searchHitIndex];
    const expectedKind = view._searchHitEventMap.get(expectedKey)?.kind;
    if (expectedKind === "btw" || expectedKind === "memory") {
      assert.equal(view._selectedBarKey, expectedKey);
      assert.match(hitCountText(), new RegExp(`^${view._searchHitIndex + 1} / 3\\b`));
      const tick = findTick(expectedKey);
      assert.ok(tick, `expected tick for ${expectedKind}`);
      assert.equal(tick.classList.contains("is-search-current"), true);
      assert.equal(tick.classList.contains("is-selected"), true);
    }
    searchInput.events.keydown({ key: "Enter", shiftKey: false, preventDefault() {}, stopPropagation() {} });
  }

  await view.onClose();
});

test("switching to or opening an uncached empty project clears loading text even after stale retry or error", async () => {
  const firstOpen = deferred();
  const betaSwitch = deferred();
  let betaCalls = 0;
  const { view, indexDriver, flush } = setup({
    activePath: "Projects/Alpha.md",
    snapshotFor: (id) => {
      if (id === "alpha") return firstOpen.promise;
      betaCalls += 1;
      if (betaCalls === 1) return betaSwitch.promise;
      return snapshot(id, []);
    },
  });

  // 1. Initial open on an empty project shows loading placeholder, then settles to 0 tasks
  const opening = view.onOpen();
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(view._summaryEl.textContent, "Loading project tasks…");
  assert.equal(view._lastSnapshot?.loading, true);
  firstOpen.resolve(snapshot("alpha", []));
  await opening;
  assert.equal(view._summaryEl.textContent, "0 tasks · all dates");
  assert.equal(Boolean(view._lastSnapshot?.loading), false);

  // Subsequent identical empty refresh short-circuits cleanly (renderSig stable)
  const sigAfterOpen = view._lastRenderSig;
  indexDriver.snapshot = (id) => snapshot(id, []);
  await view.refresh();
  assert.equal(view._lastRenderSig, sigAfterOpen);
  assert.equal(view._summaryEl.textContent, "0 tasks · all dates");

  // 2. Switching to uncached empty project Beta: first returns stale: true, retry returns empty -> must not stick on loading
  indexDriver.snapshot = (id) => {
    betaCalls += 1;
    if (betaCalls === 1) return betaSwitch.promise;
    return snapshot(id, []);
  };
  betaCalls = 0;
  const switching = view.setState({ project: "beta" });
  await Promise.resolve();
  assert.equal(view._summaryEl.textContent, "Loading project tasks…");
  betaSwitch.resolve(snapshot("beta", [], { stale: true }));
  await switching;
  assert.equal(view._summaryEl.textContent, "Loading project tasks…", "still loading while stale retry is pending");
  await flush();
  assert.equal(view._summaryEl.textContent, "0 tasks · all dates");
  assert.equal(Boolean(view._lastSnapshot?.loading), false);

  // 3. Error while loading an uncached project clears loading placeholder and surfaces error
  const errGate = deferred();
  view._boardSnapshotCache.clear();
  indexDriver.snapshot = () => errGate.promise;
  const failing = view.setState({ project: "alpha" });
  await Promise.resolve();
  assert.equal(view._summaryEl.textContent, "Loading project tasks…");
  errGate.resolve(Promise.reject(new Error("Vault offline")));
  await failing;
  assert.notEqual(view._summaryEl.textContent, "Loading project tasks…");
  assert.equal(view._errorEl.hidden, false);
  assert.match(view._errorEl.textContent, /Vault offline/);

  await view.onClose();
});

test("multi-project all-projects quick-add picks target project, agent bar conserves counts/failure state, and compound field shells strip inner focus rings", async () => {
  const projA = { id: "alpha", name: "Alpha", cwd: `${projectRoot}/alpha`, notePath: "Notes/Alpha.md" };
  const projB = { id: "beta", name: "Beta", cwd: `${projectRoot}/beta`, notePath: "Notes/Beta.md" };
  const added = [];
  const items = [
    task("t-fail", "paused", { kw: "ERRORED", projectId: "alpha", projectName: "Alpha", agent: "codex" }),
    task("t-ok", "doing", { kw: "DOING", projectId: "beta", projectName: "Beta", agent: "claude" }),
    task("t-unassigned-att", "review", { kw: "NEEDOK", projectId: "beta", projectName: "Beta", agent: "" }),
    task("t-unassigned-todo", "todo", { kw: "TODO", projectId: "alpha", projectName: "Alpha", agent: "" }),
  ];
  const { view, indexDriver } = setup({
    snapshotFor: () => ({
      project: { id: "__all__", name: "All projects", isAll: true },
      projects: [projA, projB],
      tasks: items,
      externalSessions: [],
      unreadable: 0,
    }),
  });
  indexDriver.addTodo = async (proj, title) => { added.push([proj.id, title]); return true; };

  await view.onOpen();
  await view.setState({ project: "__all__" });
  assert.equal(view._addTodoEl.placeholder, "Add TODO (Enter to choose project)…");
  assert.equal(view._addTodoEl.disabled, false);

  // Agent bar conserves counts with "No Agent" chip and surfaces failure state on "All agents"
  const chips = view._agentBarEl.children;
  const allChip = chips[0];
  const noAgentChip = chips.find((c) => c.children.some((s) => s.textContent === "No Agent"));
  assert.ok(allChip && noAgentChip, "All agents and No Agent chips render");
  const allCnt = allChip.children.find((s) => s.classList.contains("ad-ptb-agentchip__cnt"));
  assert.equal(allCnt.classList.contains("is-bad"), true, "All agents count inherits red failed tone");
  await noAgentChip.events.click();
  assert.equal(view._agentFilter, "__unassigned__");
  assert.equal(view._cardEls.has("t-unassigned-att"), true);
  assert.equal(view._cardEls.has("t-unassigned-todo"), true);
  assert.equal(view._cardEls.has("t-fail"), false);
  assert.equal(view._cardEls.has("t-ok"), false);

  // Multi-project __all__ quick-add opens TodoProjectPickerModal and commits to chosen project
  const openedModals = [];
  const prevFuzzyOpen = FuzzySuggestModal.prototype.open;
  FuzzySuggestModal.prototype.open = function () { openedModals.push(this); };
  try {
    view._addTodoEl.value = "Pick Beta task";
    await view._addTodoEl.events.keydown({ key: "Enter", preventDefault() {} });
    assert.equal(openedModals.length, 1);
    assert.equal(view._addTodoEl.value, "Pick Beta task", "input kept until user chooses a project");
    openedModals[0].onChooseItem(projB);
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(added, [["beta", "Pick Beta task"]]);
    assert.equal(view._addTodoEl.value, "");

    // Regression: switching to a single non-writable project while async addTodo is in-flight must not re-enable quick-add
    let releasePendingAdd;
    indexDriver.addTodo = () => new Promise((resolve) => {
      releasePendingAdd = () => resolve(false);
    });
    const origResolveWritable = view._resolveWritableProject.bind(view);
    view._addTodoEl.value = "In-flight task";
    await view._addTodoEl.events.keydown({ key: "Enter", preventDefault() {} });
    assert.equal(openedModals.length, 2);
    openedModals[1].onChooseItem(projB);
    assert.equal(view._addTodoEl.disabled, true);
    view._lastSnapshot = { ...view._lastSnapshot, project: projA, projects: [projA, projB] };
    view._resolveWritableProject = () => null;
    try {
      releasePendingAdd();
      await new Promise((r) => setTimeout(r, 0));
      assert.equal(view._addTodoEl.disabled, true, "quick-add stays disabled for non-writable single project despite non-empty projects list");
    } finally {
      view._resolveWritableProject = origResolveWritable;
    }
  } finally {
    FuzzySuggestModal.prototype.open = prevFuzzyOpen;
  }

  // CSS contract: compound field shells own focus-within ring, strip inner focus/focus-visible, keep select chevron, and unify Row 3 height to 28px
  const rootDir = path.join(import.meta.dirname, "..");
  const formsCss = fs.readFileSync(path.join(rootDir, "src", "styles", "base", "forms.css"), "utf8");
  const boardCss = fs.readFileSync(path.join(rootDir, "src", "styles", "views", "project-task-board.css"), "utf8");
  assert.ok(formsCss.includes("select.ad-select.ad-select-shell__input"), "shared shell reset covers inner select specificity");
  assert.ok(formsCss.includes("&:focus-visible"), "shared shell reset strips :focus-visible");
  assert.ok(formsCss.includes("background-color: transparent"), "shared shell reset preserves select chevron background-image");
  const shellResetBlock = formsCss.match(/\.ad-field-shell__control[\s\S]*?&::-webkit-search-decoration/)?.[0] || "";
  assert.ok(shellResetBlock.length > 0, "shared shell reset block exists");
  assert.ok(!/background:\s*transparent/.test(shellResetBlock), "does not use shorthand background: transparent on shared shell controls");
  assert.match(boardCss, /ad-project-task-board__quickadd[\s\S]*?height:\s*28px/);
  assert.match(boardCss, /ad-ptb-search\s*\{[\s\S]*?height:\s*28px/);
  assert.match(boardCss, /select\.ad-select\.ad-select--xs[\s\S]*?height:\s*28px/);
  // Unified focus-visible contract in base/tokens.css; no duplicate inner reset or local focus-visible block in project-task-board.css
  const tokensCss = fs.readFileSync(path.join(rootDir, "src", "styles", "base", "tokens.css"), "utf8");
  const focusRule = tokensCss.match(/:is\([^)]+\)\s*:is\(button, input, select, textarea, summary\):focus-visible/)?.[0] || "";
  for (const sel of [".ad-view", ".ad-modal", ".ad-board-wrap"]) {
    assert.ok(focusRule.includes(sel), `tokens.css unified :focus-visible covers ${sel}`);
  }
  assert.ok(!/\.ad-ptb-search__input\s*\{[^}]*outline:\s*none/s.test(boardCss), "project-task-board.css does not duplicate .ad-ptb-search__input outline reset");
  assert.ok(!/:is\(button, select, input\):focus-visible/.test(boardCss), "project-task-board.css does not duplicate :focus-visible ring");

  await view.onClose();
});
