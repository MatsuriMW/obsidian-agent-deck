import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { createFakeElement, loadPluginBundle } from "./helpers/load-plugin.mjs";

const { ProjectTaskBoardView, PROJECT_TASK_BOARD_TYPE, openProjectTaskBoard, mountProjectTaskBoard, setLanguage } = await loadPluginBundle(`
  export * from "./src/project-task-board.js";
  export { setLanguage } from "./src/i18n.js";
`, {
  extraStubs: {
    "./project-task-index.js": `
      export class ProjectTaskIndex {
        constructor(plugin) { this.driver = plugin.indexDriver; this.driver.instances.push(this); }
        projects() { return this.driver.projects; }
        snapshot(id) { return this.driver.snapshot(id); }
        start(onChange) { this.onChange = onChange; this.driver.starts++; }
        dispose() { this.driver.disposals++; }
        invalidate(path) { this.driver.invalidations.push(path); }
        openSource(task) { return this.driver.openSource(task); }
        setStatus(task, keyword) { return this.driver.setStatus(task, keyword); }
        addTodo(project, title) { return this.driver.addTodo?.(project, title); }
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

  // Source filter & search query
  view._sourceFilterEl.value = "project";
  await view._sourceFilterEl.events.change();
  assert.equal(view._columns.get("doing").cards.children.length, 0);
  view._sourceFilterEl.value = "all";
  await view._sourceFilterEl.events.change();
  view._searchEl.value = "Ship feature";
  await view._searchEl.events.input();
  assert.equal(view._columns.get("todo").cards.children.length, 1);
  assert.equal(view._columns.get("doing").cards.children.length, 0);

  // Inline + TODO Enter
  view._searchEl.value = "";
  await view._searchEl.events.input();
  const addInput = view._columns.get("todo").addInput;
  addInput.value = "Inline task";
  await addInput.events.keydown({ key: "Enter", preventDefault() {} });
  assert.deepEqual(calls.added, [["alpha", "Inline task"]]);
  assert.equal(addInput.value, "");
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
