import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { parseFrontmatterBlock } from "../src/core/outline.js";
import { TypedEventBus } from "../src/kernel/event-bus.js";

const { ProjectTaskIndex, ProjectTimelineCollector } = await loadPluginBundle(`
  export { ProjectTaskIndex } from "./src/projects/task-index.js";
  export { ProjectTimelineCollector } from "./src/host/project-timeline-collector.js";
`);

const workRoot = path.resolve("/work").split(path.sep).join("/");

function eventSource() {
  const refs = new Set();
  return {
    on(name, fn) { const ref = { name, fn }; refs.add(ref); return ref; },
    offref(ref) { refs.delete(ref); },
    emit(name, ...args) { for (const ref of [...refs]) if (ref.name === name) ref.fn(...args); },
    get size() { return refs.size; },
  };
}

function fixture(notes = {}, { projectFolders = { Alpha: `${workRoot}/alpha`, Beta: `${workRoot}/beta` } } = {}) {
  let clock = 1;
  const files = new Map();
  const editors = new Map();
  const failedReads = new Set();
  const reads = new Map();
  const writes = [];
  const opened = [];
  const vaultEvents = eventSource();
  const metadataEvents = eventSource();
  const workspaceEvents = eventSource();
  const put = (name, text) => {
    const file = files.get(name) || { path: name, basename: path.posix.basename(name, ".md"), extension: "md" };
    file.text = text;
    file.stat = { mtime: clock++, size: text.length };
    files.set(name, file);
    return file;
  };
  for (const [name, text] of Object.entries(notes)) put(name, text);
  const read = async (file) => {
    reads.set(file.path, (reads.get(file.path) || 0) + 1);
    if (failedReads.has(file.path)) throw new Error("fixture read failure");
    return file.text;
  };
  const resolveLink = (link, from = "") => {
    const target = String(link).split("#")[0].replace(/\.md$/i, "");
    if (!target) return files.get(from) || null;
    const exact = files.get(target + ".md");
    if (exact) return exact;
    const relative = files.get(path.posix.normalize(path.posix.join(path.posix.dirname(from), target + ".md")));
    if (relative) return relative;
    const matches = [...files.values()].filter((file) => file.basename === target);
    return matches.length === 1 ? matches[0] : null;
  };
  const metadata = (file) => {
    const { meta } = parseFrontmatterBlock(file.text.split(/\r?\n/));
    return { frontmatter: { ...meta, ...(meta.private === "true" ? { private: true } : {}) } };
  };
  const plugin = {
    settings: { projectFolders: { ...projectFolders }, delegate: { excludedDirs: [] }, manualTaskStates: {} },
    jobs: {},
    usage: { meta: new Map() },
    bus: new TypedEventBus(),
    app: {
      vault: {
        ...vaultEvents,
        configDir: ".obsidian",
        getMarkdownFiles: () => [...files.values()],
        getAbstractFileByPath: (name) => files.get(name) || null,
        getFiles: () => [...files.values()],
        read,
        cachedRead: read,
        process: async (file, transform) => { const text = transform(file.text); writes.push(file.path); put(file.path, text); },
        modify: async (file, text) => { writes.push(file.path); put(file.path, text); },
        create: async () => assert.fail("index must not create notes"),
      },
      metadataCache: {
        ...metadataEvents,
        getFileCache: metadata,
        getFirstLinkpathDest: resolveLink,
      },
      workspace: {
        ...workspaceEvents,
        iterateAllLeaves: (fn) => { for (const view of editors.values()) fn({ view }); },
        getLeavesOfType: () => [...editors.values()].map((view) => ({ view })),
        openLinkText: async (...args) => { opened.push(args); },
        getLeaf: () => ({
          openFile: async (file, options) => { opened.push([file.path, options]); },
          setViewState: async (state) => { opened.push([state]); },
        }),
      },
      internalPlugins: { plugins: { templates: { instance: { options: { folder: "Templates" } } } } },
      plugins: { plugins: {} },
    },
    sourceViewForPath: (name) => editors.get(name) || null,
    viewForPath: (name) => editors.get(name) || null,
    readNote: async (name) => editors.get(name)?.editor.getValue() ?? read(files.get(name)),
    saveSettings: async () => {},
    refreshUI: () => {},
  };
  const edit = (name, value) => {
    let buffer = value;
    const view = {
      file: files.get(name),
      getViewType: () => "markdown",
      getMode: () => "source",
      editor: {
        getValue: () => buffer,
        transaction: ({ changes: [change] }) => {
          const lines = buffer.split("\n");
          const offset = (pos) => lines.slice(0, pos.line).reduce((sum, line) => sum + line.length + 1, 0) + pos.ch;
          buffer = buffer.slice(0, offset(change.from)) + change.text + buffer.slice(offset(change.to));
          writes.push(name);
        },
        setCursor: () => {},
        scrollIntoView: () => {},
      },
    };
    editors.set(name, view);
    return view;
  };
  const index = new ProjectTaskIndex(plugin);
  return { index, plugin, files, editors, reads, writes, opened, failedReads, put, edit, vaultEvents, metadataEvents, workspaceEvents };
}

const titles = (snapshot) => snapshot.tasks.map((task) => task.title);
const taskIds = (snapshot) => snapshot.tasks.map((task) => task.blockId).sort();

test("project board includes project notes, old and future journals, and canonical mirrored tasks without writes", async () => {
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n- TODO Local plan ^local\n- ![[Daily/2020-01-01#^captured]]\n",
    "Projects/Beta.md": "# Beta\n- TODO Other project\n",
    "Daily/2019-01-01.md": "- DONE [[Alpha]] Repeat task ^old\n",
    "Daily/2020-01-01.md": "- TODO Captured elsewhere ^captured\n",
    "Daily/2099-01-01.md": "- TODO [[Alpha]] Repeat task ^future\n",
    "Agent Deck/任务/plan.md": "## [[Alpha]]\n- TODO Planned task ^planned\n",
  });
  const result = await f.index.snapshot("Alpha");
  assert.equal(result.tasks.length, 5);
  assert.equal(result.tasks.filter((task) => task.title.includes("Repeat task")).length, 2, "same title on different dates is not duplicate work");
  assert.equal(result.tasks.filter((task) => task.blockId === "captured").length, 1, "a project mirror points to one canonical source");
  assert.equal(result.tasks.find((task) => task.blockId === "captured").sourcePath, "Daily/2020-01-01.md");
  assert.equal(result.tasks.find((task) => task.blockId === "old").column, "done");
  assert.ok(titles(result).some((title) => title.includes("Planned task")));
  assert.deepEqual(f.writes, []);
  assert.equal(result.unreadable, 0);
  assert.equal(f.index.projects().find((project) => project.id === "Alpha").notePath, "Projects/Alpha.md", "historical projects remain available when their working directory is offline");
});

test("registered and discovered existing projects each aggregate their own notes and journals", async () => {
  const f = fixture({
    "Projects/Alpha.md": "---\ntype: project\nproject-name: Alpha display\n---\n- TODO Alpha plan ^alpha-plan\n",
    "Projects/Beta.md": "# Beta\n- TODO Beta plan ^beta-plan\n",
    "Projects/roadmap.md": "---\ntype: project\nproject-name: Gamma\n---\n- TODO Gamma plan ^gamma-plan\n",
    "Daily/history.md": "- TODO [[Projects/Alpha]] Alpha journal ^alpha-daily\n- DOING [[Projects/Beta]] Beta journal ^beta-daily\n- DONE [[Projects/roadmap|Gamma display]] Gamma journal ^gamma-daily\n",
  });
  const projects = f.index.projects();
  assert.deepEqual(projects.map((project) => project.id).sort(), ["Alpha", "Beta", "note:Projects/roadmap.md"]);
  const gamma = projects.find((project) => project.id === "note:Projects/roadmap.md");
  assert.equal(gamma.name, "Gamma");
  assert.equal(gamma.cwd, "");
  assert.equal(gamma.notePath, "Projects/roadmap.md");
  assert.deepEqual(taskIds(await f.index.snapshot("Alpha")), ["alpha-daily", "alpha-plan"]);
  assert.deepEqual(taskIds(await f.index.snapshot("Beta")), ["beta-daily", "beta-plan"]);
  assert.deepEqual(taskIds(await f.index.snapshot(gamma.id)), ["gamma-daily", "gamma-plan"]);
  assert.deepEqual(f.writes, []);
});

test("projects with the same name follow resolved note paths without guessing an ambiguous name", async () => {
  const f = fixture({
    "One/Twin.md": "---\ntype: project\n---\n- TODO First project plan ^one-plan\n",
    "Two/Twin.md": "---\ntype: project\n---\n- TODO Second project plan ^two-plan\n",
    "Daily/today.md": "- TODO [[One/Twin]] First journal task ^one-daily\n- TODO [[Two/Twin]] Second journal task ^two-daily\n- TODO [[Twin]] Ambiguous task ^ambiguous\n",
  }, { projectFolders: {} });
  assert.equal(f.index.projects().length, 2);
  assert.deepEqual(taskIds(await f.index.snapshot("note:One/Twin.md")), ["one-daily", "one-plan"]);
  assert.deepEqual(taskIds(await f.index.snapshot("note:Two/Twin.md")), ["two-daily", "two-plan"]);
  assert.deepEqual(f.writes, []);
});

test("a copied project template is discovered live and later registration merges it by its working folder", async () => {
  const template = `---\ntype: project\nproject-name: Launch\nproject-folder: ${workRoot}/launch\n---\n- TODO Launch plan ^launch-plan\n`;
  const notePath = "Projects/2026-launch-plan.md";
  const f = fixture({
    "Templates/Project.md": template,
    "Daily/today.md": `- TODO [[${notePath.replace(/\.md$/, "")}|Launch]] Journal action ^launch-daily\n`,
  }, { projectFolders: {} });
  assert.deepEqual(f.index.projects(), []);
  let notifications = 0;
  f.index.start(() => { notifications++; });
  const created = f.put(notePath, template);
  f.vaultEvents.emit("create", created);
  const discovered = f.index.projects();
  assert.equal(discovered.length, 1);
  assert.equal(discovered[0].id, `note:${notePath}`);
  assert.equal(discovered[0].name, "Launch");
  assert.deepEqual(taskIds(await f.index.snapshot(discovered[0].id)), ["launch-daily", "launch-plan"]);
  f.plugin.settings.projectFolders = { "Launch workspace": `${workRoot}/launch` };
  f.plugin.bus.emit("settings:changed", {});
  const registered = f.index.projects();
  assert.equal(registered.length, 1, "registration must not duplicate the discovered project");
  assert.equal(registered[0].id, "Launch workspace");
  assert.equal(registered[0].notePath, notePath);
  assert.deepEqual(taskIds(await f.index.snapshot("Launch workspace")), ["launch-daily", "launch-plan"]);
  assert.ok(notifications >= 2);
  assert.deepEqual(f.writes, []);
  f.index.dispose();
});

test("adding a registration makes an existing project available without recreating its index", async () => {
  const f = fixture({
    "Projects/Delta.md": "# Delta\n- TODO Local plan ^delta-plan\n",
    "Daily/today.md": "- TODO [[Projects/Delta]] Journal action ^delta-daily\n",
  }, { projectFolders: {} });
  assert.deepEqual(f.index.projects(), []);
  assert.deepEqual((await f.index.snapshot("Delta")).tasks, []);
  let notifications = 0;
  f.index.start(() => { notifications++; });
  f.plugin.settings.projectFolders.Delta = `${workRoot}/delta`;
  f.plugin.bus.emit("settings:changed", {});
  assert.deepEqual(f.index.projects().map((project) => project.id), ["Delta"]);
  assert.deepEqual(taskIds(await f.index.snapshot("Delta")), ["delta-daily", "delta-plan"]);
  assert.ok(notifications > 0);
  assert.deepEqual(f.writes, []);
  f.index.dispose();
});

test("unsaved project frontmatter overrides cached discovery metadata", async () => {
  const notePath = "Projects/draft.md";
  const original = `---\ntype: project\nproject-name: Old name\nproject-folder: ${workRoot}/old\n---\n- TODO Saved plan ^plan\n`;
  const f = fixture({ [notePath]: original }, { projectFolders: {} });
  const projectId = `note:${notePath}`;
  assert.equal(f.index.projects()[0].name, "Old name");
  await f.index.snapshot(projectId);
  f.edit(notePath, `---\ntype: project\nproject-name: New name\nproject-folder: ${workRoot}/new\n---\n- DOING Unsaved plan ^plan\n`);
  const edited = f.index.projects();
  assert.equal(edited.length, 1);
  assert.equal(edited[0].id, projectId);
  assert.equal(edited[0].name, "New name");
  assert.equal(edited[0].cwd, `${workRoot}/new`);
  assert.deepEqual(titles(await f.index.snapshot(projectId)), ["Unsaved plan"]);
  f.edit(notePath, "---\ntype: note\nproject: Other project\n---\n- TODO Ordinary note ^plan\n");
  assert.deepEqual(f.index.projects(), [], "cached type: project must not survive its removal in the editor");
  assert.deepEqual((await f.index.snapshot(projectId)).tasks, []);
  assert.equal(f.files.get(notePath).text, original);
  assert.deepEqual(f.writes, []);
});

test("project discovery excludes private and filtered notes and requires an explicit project type", async () => {
  const project = "---\ntype: project\n---\n- TODO Project task ^project-task\n";
  const f = fixture({
    "Projects/Visible.md": project,
    "Templates/Project.md": project,
    "Excluded/Project.md": project,
    "Private.md": "---\ntype: project\nprivate: true\n---\n- TODO Private plan ^secret\n",
    "Notes/linked.md": `---\nproject: '[[Projects/Visible]]'\nproject-folder: ${workRoot}/associated\n---\n- TODO Related task ^related\n`,
  }, { projectFolders: {} });
  f.plugin.settings.delegate.excludedDirs = ["Excluded"];
  const projects = f.index.projects();
  assert.equal(projects.length, 1);
  assert.equal(projects[0].id, "note:Projects/Visible.md");
  assert.equal(projects[0].name, "Visible");
  assert.deepEqual(taskIds(await f.index.snapshot(projects[0].id)), ["project-task", "related"]);
  assert.deepEqual(f.writes, []);
});

test("unsaved source editor content replaces cached disk text and is never saved by a board read", async () => {
  const f = fixture({ "Projects/Alpha.md": "# Alpha\n- TODO Saved title ^task\n" });
  await f.index.snapshot("Alpha");
  let notifications = 0;
  f.index.start(() => { notifications++; });
  const view = f.edit("Projects/Alpha.md", "# Alpha\n- DOING Unsaved title ^task\n");
  f.workspaceEvents.emit("editor-change", view.editor, view);
  const result = await f.index.snapshot("Alpha");
  assert.deepEqual(titles(result), ["Unsaved title"]);
  assert.equal(result.tasks[0].column, "doing");
  assert.match(f.files.get("Projects/Alpha.md").text, /Saved title/);
  assert.ok(notifications > 0);
  assert.deepEqual(f.writes, []);
  f.index.dispose();
});

test("an empty unsaved editor clears cached tasks before the editor-change event arrives", async () => {
  const f = fixture({ "Projects/Alpha.md": "# Alpha\n- TODO Saved task ^task\n" });
  assert.equal((await f.index.snapshot("Alpha")).tasks.length, 1);
  f.edit("Projects/Alpha.md", "");
  assert.deepEqual((await f.index.snapshot("Alpha")).tasks, []);
  assert.match(f.files.get("Projects/Alpha.md").text, /Saved task/);
  assert.deepEqual(f.writes, []);
});

test("private notes, excluded folders, templates, and dispatch snapshots cannot enter via task links or mirrors", async () => {
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n- TODO Visible ^visible\n- ![[Private#^secret]]\n",
    "Private.md": "---\nprivate: true\n---\n- TODO [[Alpha]] Secret ^secret\n",
    "Excluded/task.md": "- TODO [[Alpha]] Excluded\n",
    "Templates/task.md": "- TODO [[Alpha]] Template\n",
    "Agent Deck/派发/snapshot.md": "- TODO [[Alpha]] Snapshot\n",
    ".hidden/task.md": "- TODO [[Alpha]] Hidden\n",
  });
  f.plugin.settings.delegate.excludedDirs = ["Excluded"];
  const result = await f.index.snapshot("Alpha");
  assert.deepEqual(titles(result), ["Visible"]);
  assert.equal(result.unreadable, 0, "excluded notes are not reported as read failures");
  assert.deepEqual(f.writes, []);
});

test("privacy changes invalidate old results even before metadata catches up", async () => {
  const f = fixture({ "Projects/Alpha.md": "# Alpha\n- TODO Visible ^task\n" });
  assert.equal((await f.index.snapshot("Alpha")).tasks.length, 1);
  f.plugin.app.metadataCache.getFileCache = () => ({ frontmatter: {} });
  f.edit("Projects/Alpha.md", "---\nprivate: true\n---\n- TODO Hidden now ^task\n");
  f.index.invalidate("Projects/Alpha.md");
  assert.deepEqual((await f.index.snapshot("Alpha")).tasks, []);
  assert.deepEqual(f.writes, []);
});

test("changing excluded directories or project registration does not reuse previous project associations", async () => {
  const f = fixture({
    "Notes/work.md": "- TODO [[Alpha]] Alpha work\n- TODO [[Beta]] Beta work\n",
  });
  f.plugin.settings.projectFolders = { Alpha: `${workRoot}/alpha` };
  assert.equal((await f.index.snapshot("Alpha")).tasks.length, 1);
  f.plugin.settings.projectFolders = { Beta: `${workRoot}/beta` };
  const beta = await f.index.snapshot("Beta");
  assert.equal(beta.tasks.length, 1);
  assert.match(beta.tasks[0].title, /Beta work/);
  f.plugin.settings.delegate.excludedDirs = ["Notes"];
  assert.deepEqual((await f.index.snapshot("Beta")).tasks, []);
});

for (const { field, diskValue, bufferValue, diskMetadata } of [
  { field: "project", diskValue: '"[[Alpha]]"', bufferValue: '"[[Beta]]"', diskMetadata: "[[Alpha]]" },
  { field: "project-folder", diskValue: `${workRoot}/alpha`, bufferValue: `${workRoot}/beta`, diskMetadata: `${workRoot}/alpha` },
]) {
  test(`commented ${field} metadata associates tasks and an unsaved buffer overrides disk metadata`, async () => {
    const notePath = "Notes/planning.md";
    const original = `---\n${field}: ${diskValue} # project association\n---\n- TODO Plan migration ^plan\n`;
    const f = fixture({
      "Projects/Alpha.md": "# Alpha\n",
      "Projects/Beta.md": "# Beta\n",
      [notePath]: original,
    });
    const cachedMetadata = f.plugin.app.metadataCache.getFileCache;
    f.plugin.app.metadataCache.getFileCache = (file) => file.path === notePath
      ? { frontmatter: { [field]: diskMetadata } }
      : cachedMetadata(file);
    assert.deepEqual(titles(await f.index.snapshot("Alpha")), ["Plan migration"]);
    f.edit(notePath, original.replace(diskValue, bufferValue));
    assert.deepEqual((await f.index.snapshot("Alpha")).tasks, []);
    assert.deepEqual(titles(await f.index.snapshot("Beta")), ["Plan migration"]);
    assert.equal(f.files.get(notePath).text, original);
    assert.deepEqual(f.writes, []);
  });
}

test("modify, rename, and delete events remove stale sources and retain the current original path", async () => {
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n",
    "Daily/old.md": "- TODO [[Alpha]] Old title ^task\n",
  });
  f.index.start(() => {});
  await f.index.snapshot("Alpha");
  let file = f.put("Daily/old.md", "- DOING [[Alpha]] Changed title ^task\n");
  f.vaultEvents.emit("modify", file);
  assert.match((await f.index.snapshot("Alpha")).tasks[0].title, /Changed title/);
  f.files.delete("Daily/old.md");
  file = f.put("Daily/renamed.md", file.text);
  f.vaultEvents.emit("rename", file, "Daily/old.md");
  assert.deepEqual((await f.index.snapshot("Alpha")).tasks.map((task) => task.sourcePath), ["Daily/renamed.md"]);
  f.files.delete(file.path);
  f.vaultEvents.emit("delete", file);
  assert.deepEqual((await f.index.snapshot("Alpha")).tasks, []);
  f.index.dispose();
});

test("read failures are reported instead of silently presenting a complete project", async () => {
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n- TODO Visible\n",
    "Daily/unreadable.md": "- TODO [[Alpha]] Cannot read\n",
  });
  f.failedReads.add("Daily/unreadable.md");
  const result = await f.index.snapshot("Alpha");
  assert.deepEqual(titles(result), ["Visible"]);
  assert.equal(result.unreadable, 1);
  f.failedReads.clear();
  f.index.invalidate("Daily/unreadable.md");
  assert.equal((await f.index.snapshot("Alpha")).tasks.length, 2);
});

test("board status changes update the canonical source while preserving notes and manual state protection", async () => {
  const original = "# Alpha\r\n- TODO Keep **my title** ^user-task\r\n  - Handwritten context\r\n";
  const f = fixture({ "Projects/Alpha.md": original });
  const task = (await f.index.snapshot("Alpha")).tasks[0];
  await f.index.setStatus(task, "PAUSED");
  assert.equal(f.files.get(task.sourcePath).text, original.replace("- TODO", "- PAUSED"));
  assert.equal(f.plugin.settings.manualTaskStates["user-task"], "PAUSED");
  assert.deepEqual(f.writes, [task.sourcePath]);
});

test("completing a mirrored journal task preserves its anchor and other completed task anchors", async () => {
  const projectNote = "# Alpha\n- ![[Daily/history#^ad-earlier]]\n- ![[Daily/history#^ad-current]]\n";
  const journal = "- DONE Earlier task ^ad-earlier\n- TODO Finish now ^ad-current\n";
  const f = fixture({ "Projects/Alpha.md": projectNote, "Daily/history.md": journal });
  const before = await f.index.snapshot("Alpha");
  assert.equal(before.tasks.length, 2);
  const current = before.tasks.find((task) => task.blockId === "ad-current");
  assert.ok(current);
  await f.index.setStatus(current, "DONE");
  assert.equal(f.files.get("Daily/history.md").text, journal.replace("- TODO", "- DONE"));
  assert.equal(f.files.get("Projects/Alpha.md").text, projectNote);
  const after = await f.index.snapshot("Alpha");
  assert.deepEqual(after.tasks.map((task) => [task.blockId, task.column]).sort(), [
    ["ad-current", "done"],
    ["ad-earlier", "done"],
  ]);
  assert.deepEqual(f.writes, ["Daily/history.md"]);
});

for (const [title, blockId] of [["API migration", "api"], ["Buy milk", "milk"], ["中文任务", "cn"]]) {
  test(`plain checkbox title "${title}" survives a board status update`, async () => {
    const original = `# Alpha\n- [ ] ${title} ^${blockId}\n`;
    const f = fixture({ "Projects/Alpha.md": original });
    const task = (await f.index.snapshot("Alpha")).tasks[0];
    await f.index.setStatus(task, "DOING");
    const updated = (await f.index.snapshot("Alpha")).tasks[0];
    assert.equal(updated.title, title);
    assert.equal(updated.column, "doing");
    assert.equal(updated.blockId, blockId);
    assert.ok(f.files.get(task.sourcePath).text.includes(`${title} ^${blockId}\n`), "the complete original title and block ID remain intact");
    assert.equal(f.plugin.settings.manualTaskStates[blockId], "DOING");
    assert.deepEqual(f.writes, [task.sourcePath]);
  });
}

test("custom Tasks checkboxes can open their source and complete through the configured done symbol", async () => {
  const original = "# Alpha\n- [i] Keep [[reference]] 📅 2026-12-10 ^user-checkbox\n- [n] Ordinary note\n";
  const f = fixture({ "Projects/Alpha.md": original });
  f.plugin.app.plugins.plugins["obsidian-tasks-plugin"] = {
    loadData: async () => ({ statusSettings: { customStatuses: [
      { symbol: "i", type: "IN_PROGRESS", nextStatusSymbol: "v" },
      { symbol: "v", type: "DONE" },
      { symbol: "n", type: "NON_TASK" },
    ] } }),
  };
  const result = await f.index.snapshot("Alpha");
  assert.equal(result.tasks.length, 1);
  const task = result.tasks[0];
  assert.equal(task.column, "doing");
  await f.index.openSource(task);
  assert.deepEqual(f.opened, [[task.sourcePath, { eState: { line: 1 } }]]);
  await f.index.setStatus(task, "DONE");
  assert.equal(f.files.get(task.sourcePath).text, original.replace("[i]", "[v]"));
  assert.equal(f.plugin.settings.manualTaskStates["user-checkbox"], "DONE");
  assert.deepEqual(f.writes, [task.sourcePath]);
});

test("changing Tasks status configuration reclassifies cached tasks without editing Markdown", async () => {
  const original = "# Alpha\n- [i] Custom task ^user-checkbox\n";
  const f = fixture({ "Projects/Alpha.md": original });
  let type = "IN_PROGRESS";
  f.plugin.app.plugins.plugins["obsidian-tasks-plugin"] = {
    loadData: async () => ({ statusSettings: { customStatuses: [{ symbol: "i", type }] } }),
  };
  assert.equal((await f.index.snapshot("Alpha")).tasks[0].column, "doing");
  type = "DONE";
  assert.equal((await f.index.snapshot("Alpha")).tasks[0].column, "done");
  type = "NON_TASK";
  assert.deepEqual((await f.index.snapshot("Alpha")).tasks, []);
  assert.equal(f.files.get("Projects/Alpha.md").text, original);
  assert.deepEqual(f.writes, []);
});

test("stale board cards cannot edit private sources or ambiguous duplicate task lines", async () => {
  const f = fixture({ "Projects/Alpha.md": "# Alpha\n- TODO Public task ^task\n" });
  const task = (await f.index.snapshot("Alpha")).tasks[0];
  f.put(task.sourcePath, "---\nprivate: true\n---\n- TODO Public task ^task\n");
  await assert.rejects(f.index.setStatus(task, "DONE"));
  assert.deepEqual(f.writes, []);
  assert.deepEqual(f.plugin.settings.manualTaskStates, {});

  const duplicates = fixture({ "Projects/Alpha.md": "# Alpha\n- TODO Same title\n- TODO Same title\n" });
  const first = (await duplicates.index.snapshot("Alpha")).tasks[0];
  await assert.rejects(duplicates.index.setStatus(first, "DONE"));
  assert.deepEqual(duplicates.writes, []);
  assert.match(duplicates.files.get("Projects/Alpha.md").text, /- TODO Same title\n- TODO Same title/);
});

test("a DONE action cannot write a source made private while its Tasks configuration is loading", async () => {
  const original = "# Alpha\n- TODO Public task ^task\n";
  const f = fixture({ "Projects/Alpha.md": original });
  const task = (await f.index.snapshot("Alpha")).tasks[0];
  let release;
  let started;
  let reads = 0;
  const entered = new Promise((resolve) => { started = resolve; });
  const held = new Promise((resolve) => { release = resolve; });
  f.plugin.app.plugins.plugins["obsidian-tasks-plugin"] = {
    loadData: async () => {
      // Target parsing reads first; hold DONE's completion-symbol lookup before the write.
      if (++reads === 2) { started(); await held; }
      return {};
    },
  };
  const pending = f.index.setStatus(task, "DONE");
  await entered;
  const privateText = `---\nprivate: true\n---\n${original}`;
  f.put(task.sourcePath, privateText);
  release();
  await assert.rejects(pending);
  assert.equal(f.files.get(task.sourcePath).text, privateText);
  assert.deepEqual(f.plugin.settings.manualTaskStates, {});
  assert.deepEqual(f.writes, []);
});

test("duplicate block IDs block status writes while allowing read-only source inspection", async () => {
  const original = "# Alpha\n- TODO First task ^duplicate\n- DOING Second task ^duplicate\n";
  const f = fixture({ "Projects/Alpha.md": original });
  const task = (await f.index.snapshot("Alpha")).tasks.find((item) => item.conflict);
  assert.ok(task, "duplicate source IDs are exposed as a conflict");
  await assert.rejects(f.index.setStatus(task, "DONE"));
  await f.index.openSource(task);
  assert.deepEqual(f.opened, [[task.sourcePath, { eState: { line: task.line } }]]);
  assert.equal(f.files.get(task.sourcePath).text, original);
  assert.deepEqual(f.plugin.settings.manualTaskStates, {});
  assert.deepEqual(f.writes, []);
});

test("a source deleted after the board snapshot is not recreated by source navigation", async () => {
  const f = fixture({ "Projects/Alpha.md": "# Alpha\n- TODO Source task ^task\n" });
  const task = (await f.index.snapshot("Alpha")).tasks[0];
  f.files.delete(task.sourcePath);
  await assert.rejects(f.index.openSource(task));
  assert.deepEqual(f.opened, []);
  assert.deepEqual(f.writes, []);
});

test("disposing a view drops a late scan and unregisters its event listeners", async () => {
  const f = fixture({ "Projects/Alpha.md": "# Alpha\n- TODO Late result ^late\n" });
  let release;
  let started;
  const entered = new Promise((resolve) => { started = resolve; });
  const held = new Promise((resolve) => { release = resolve; });
  f.plugin.readNote = async (name) => { started(); await held; return f.files.get(name).text; };
  let notifications = 0;
  f.index.start(() => { notifications++; });
  const pending = f.index.snapshot("Alpha");
  await entered;
  f.index.dispose();
  release();
  const result = await pending;
  assert.equal(result.stale, true);
  assert.deepEqual(result.tasks, []);
  const before = notifications;
  f.vaultEvents.emit("modify", f.files.get("Projects/Alpha.md"));
  f.plugin.bus.emit("settings:changed", {});
  assert.equal(notifications, before);
  assert.equal(f.vaultEvents.size + f.metadataEvents.size + f.workspaceEvents.size, 0);
});

test("resolvedLinks candidate pruning skips unrelated notes while reading 1-hop mirrors and excluding 共享记忆", async () => {
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n- TODO Core ^a1\n",
    "Daily/2021-01-01.md": "## [[Alpha]]\n- ![[Backlog/Feature#^f1]]\n",
    "Backlog/Feature.md": "- TODO Mirrored from old daily ^f1\n",
    "Misc/Tagged.md": "---\nproject: Alpha\n---\n- TODO Tagged task ^tag1\n",
    "Notes/Unrelated.md": "# Random note\n- TODO Should not be scanned ^u1\n",
    "Agent Deck/共享记忆/m1.md": "- TODO [[Alpha]] shared memory leaked task\n",
  });
  f.plugin.app.metadataCache.resolvedLinks = {
    "Daily/2021-01-01.md": { "Projects/Alpha.md": 1, "Backlog/Feature.md": 1 },
  };
  assert.equal(f.index.accepts("Agent Deck/共享记忆/m1.md"), false);
  const res = await f.index.snapshot("Alpha", { includeExternalSessions: false });
  assert.equal(f.reads.get("Notes/Unrelated.md"), undefined, "unrelated note was pruned and never read");
  assert.ok(titles(res).includes("Core"));
  assert.ok(titles(res).includes("Mirrored from old daily"), "1-hop mirror from backlinking journal is included");
  assert.ok(titles(res).includes("Tagged task"));
  assert.equal(titles(res).some((x) => x.includes("shared memory")), false);
});

test("addTodo writes to project note when present or falls back to today's journal", async () => {
  const { journalPath, dayKeyToday } = await loadPluginBundle('export { journalPath, dayKeyToday } from "./src/constants.js";');
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n\n## 任务看板\n- TODO Existing ^ex\n",
  }, { projectFolders: { Alpha: `${workRoot}/alpha`, Gamma: `${workRoot}/gamma` } });
  const okAlpha = await f.index.addTodo({ id: "Alpha", name: "Alpha", notePath: "Projects/Alpha.md" }, "New card");
  assert.equal(okAlpha, true);
  assert.ok(f.files.get("Projects/Alpha.md").text.includes("- TODO New card"));

  const todayFile = journalPath(f.plugin.app, f.plugin.settings, dayKeyToday(f.plugin.settings));
  f.put(todayFile, `## 今日要做的事\n\n`);
  const okGamma = await f.index.addTodo({ id: "Gamma", name: "Gamma", notePath: "" }, "Gamma item");
  assert.equal(okGamma, true);
  assert.ok(f.files.get(todayFile).text.includes("- TODO [[Gamma]] Gamma item"));
});

test("setStatus keeps concurrent block IDs added while async status metadata loads", async () => {
  const original = "# Alpha\n- DOING Finish this ^finish-me\n";
  const f = fixture({ "Projects/Alpha.md": original });
  const task = (await f.index.snapshot("Alpha")).tasks[0];
  let started;
  let release;
  let calls = 0;
  const entered = new Promise((r) => { started = r; });
  const held = new Promise((r) => { release = r; });
  f.plugin.app.plugins.plugins["obsidian-tasks-plugin"] = {
    loadData: async () => {
      if (++calls === 2) { started(); await held; }
      return {};
    },
  };
  const pending = f.index.setStatus(task, "DONE");
  await entered;
  f.put("Projects/Alpha.md", "# Alpha\n- DOING Finish this ^finish-me\n- TODO Added concurrently ^race-keep\n");
  release();
  await pending;
  const finalText = f.files.get("Projects/Alpha.md").text;
  assert.ok(finalText.includes("- DONE Finish this"));
  assert.ok(finalText.includes("- TODO Added concurrently ^race-keep"), "concurrently added block ID stays intact");
});

test("5A: exclusive project folder and explicit log-folder auto-own sub-notes while shared directories stay isolated", async () => {
  const f = fixture({
    "MemoryOS/MemoryOS.md": "---\ntype: project\n---\n# MemoryOS\n- TODO Top-level ^m1\n",
    "MemoryOS/日志性文件夹/2026-12-01 梳理.md": "# 2026-12-01 梳理\n- DONE Subfolder task without wikilink ^sub1\n- TODO [[Beta]] Explicit other project ^sub2\n",
    "Projects/Beta.md": "---\ntype: project\n---\n# Beta\n",
    "Projects/Alpha.md": "---\ntype: project\nlog-folder: Alpha-Logs\n---\n# Alpha\n",
    "Projects/Alpha-Logs/2026-12-02 梳理.md": "- PAUSED Shared-dir custom log task ^alog1\n",
    "Projects/OtherShared.md": "# Unrelated shared note\n- TODO Should not leak into Alpha or Beta ^shared1\n",
  }, { projectFolders: {} });
  f.plugin.app.metadataCache.resolvedLinks = {
    "MemoryOS/MemoryOS.md": {},
    "Projects/Alpha.md": {},
  };
  const memSnap = await f.index.snapshot("note:MemoryOS/MemoryOS.md");
  assert.deepEqual(titles(memSnap).sort(), ["Subfolder task without wikilink", "Top-level"]);
  assert.equal(memSnap.logNotes.length, 1);
  assert.equal(memSnap.logNotes[0].path, "MemoryOS/日志性文件夹/2026-12-01 梳理.md");

  const alphaSnap = await f.index.snapshot("note:Projects/Alpha.md");
  assert.deepEqual(titles(alphaSnap), ["Shared-dir custom log task"]);
  assert.equal(alphaSnap.tasks[0].column, "paused");
  assert.equal(alphaSnap.logNotes[0].path, "Projects/Alpha-Logs/2026-12-02 梳理.md");
});

test("5B: createProjectLog creates dated log file, updates top-level index idempotently, and blocks private notes", async () => {
  const f = fixture({
    "MemoryOS/MemoryOS.md": "---\ntype: project\n---\n# MemoryOS\n\n## 项目概述\n\n",
    "Projects/Secret.md": "---\ntype: project\nprivate: true\n---\n# Secret\n",
  }, { projectFolders: {} });
  const foldersCreated = [];
  f.plugin.app.vault.createFolder = async (dir) => { foldersCreated.push(dir); };
  f.plugin.app.vault.create = async (notePath, content) => f.put(notePath, content);

  const memProj = f.index.projects().find((p) => p.notePath === "MemoryOS/MemoryOS.md");
  const r1 = await f.index.createProjectLog(memProj, { title: "现状梳理", summary: "初次建立" });
  assert.equal(r1.created, true);
  assert.match(r1.path, /^MemoryOS\/日志\/\d{4}-\d{2}-\d{2} 现状梳理\.md$/);
  assert.ok(f.files.get(r1.path)?.text.includes('project: "MemoryOS"'));
  const targetNoExt = r1.path.replace(/\.md$/, "");
  assert.ok(f.files.get("MemoryOS/MemoryOS.md").text.includes(`## 日志索引\n- [[${targetNoExt}|`));
  assert.equal(f.opened.at(-1)[0], r1.path);

  const projTextAfter1 = f.files.get("MemoryOS/MemoryOS.md").text;
  const r2 = await f.index.createProjectLog(memProj, { title: "现状梳理" });
  assert.equal(r2.created, false);
  assert.equal(f.files.get("MemoryOS/MemoryOS.md").text, projTextAfter1, "repeat call never duplicates index link");

  await assert.rejects(f.index.createProjectLog({ id: "Secret", name: "Secret", notePath: "Projects/Secret.md" }));
});

test("auto-logged project tasks resolve their own conversation without exposing child executions", async () => {
  const daily = "Daily/2026-12-10.md";
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n",
    [daily]: "- PAUSED 🤖 **[[Alpha]] -> Main session** ^main-session\n\t- 子代理 · 1 <!-- ad-child-group:group1 -->\n\t\t- DOING Child detail ^child-session\n",
    "Projects/other.md": "- TODO [[Alpha]] Other note ^main-session\n",
  });
  f.plugin.autoLog = { journalPath: () => daily };
  f.plugin.settings.autoLogState = {
    "2026_12_10": { main: { blockId: "main-session", agent: "antigravity" } },
  };
  const snapshot = await f.index.snapshot("Alpha");
  assert.equal(snapshot.tasks.length, 2);
  assert.equal(snapshot.tasks.find((task) => task.sourcePath === daily).session.sid, "main");
  assert.equal(snapshot.tasks.find((task) => task.sourcePath !== daily).session, null);
});

test("moved sessions use the assigned project on bound tasks unless Markdown names a project", async () => {
  const daily = "Daily/2026-12-10.md";
  const f = fixture({
    [daily]: "- DOING 🤖 **Inferred** ^inferred\n- TODO [[Alpha]] Explicit ^explicit\n",
    "Notes/other.md": "- TODO Bound job ^job-task\n",
  });
  const meta = { sid: "moved", agent: "codex", cwd: workRoot + "/alpha", assignedProject: { root: workRoot + "/beta", name: "Beta" } };
  f.plugin.usage.meta.set(meta.sid, meta);
  f.plugin.autoLog = { journalPath: () => daily };
  f.plugin.settings.autoLogState = { "2026_12_10": {
    moved: { blockId: "inferred", agent: "codex" },
    pinned: { blockId: "explicit", agent: "codex" },
  } };
  f.plugin.usage.meta.set("pinned", { ...meta, sid: "pinned" });
  f.plugin.jobs.job = { agent: "codex", cwd: meta.cwd, sessionId: meta.sid, path: "Notes/other.md", blockId: "job-task" };
  assert.deepEqual(taskIds(await f.index.snapshot("Alpha")), ["explicit"]);
  assert.deepEqual(taskIds(await f.index.snapshot("Beta")), ["inferred", "job-task"]);
  delete meta.assignedProject;
  assert.deepEqual(taskIds(await f.index.snapshot("Alpha")), ["explicit", "inferred", "job-task"]);
  assert.deepEqual(taskIds(await f.index.snapshot("Beta")), []);
  assert.deepEqual(f.writes, []);
});

test("cross-project __all__ snapshot, pendingQuestionId, inline priority, todo4AI/@agent, and replyToTask", async () => {
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n- NEEDOK [#A] Ship release ^rel\n\t- ❓ Confirm version? ^q-rel\n",
    "Projects/Beta.md": "# Beta\n- TODO P1 Refactor core ^ref\n",
  });
  f.plugin.settings.ui = {
    sidebarProjects: { details: { [`path:${workRoot}/beta`]: { priority: "B" } } },
  };
  const replyCalls = [];
  f.plugin.applyReply = async (notePath, line, opts) => {
    replyCalls.push({ notePath, line, ...opts });
    return true;
  };

  const all = await f.index.snapshot("__all__");
  assert.equal(all.project.isAll, true);
  assert.equal(all.tasks.length, 2);
  const rel = all.tasks.find((t) => t.blockId === "rel");
  assert.equal(rel.projectName, "Alpha");
  assert.equal(rel.priority, "A");
  assert.equal(rel.pendingQuestionId, "q-rel");
  const ref = all.tasks.find((t) => t.blockId === "ref");
  assert.equal(ref.projectName, "Beta");
  assert.equal(ref.priority, "P1");
  assert.equal(ref.projectPriority, "B");

  assert.equal(await f.index.replyToTask(rel, "v2.0", { continueSession: true }), true);
  assert.deepEqual(replyCalls, [{
    notePath: "Projects/Alpha.md",
    line: 1,
    questionText: "Confirm version?",
    questionId: "q-rel",
    answer: "v2.0",
    continueSession: true,
  }]);

  await f.index.addTodo({ id: "Alpha", name: "Alpha", notePath: "Projects/Alpha.md" }, "Add tests", {
    keyword: "todo4AI",
    agent: "codex",
  });
  assert.ok(f.files.get("Projects/Alpha.md").text.includes("- todo4AI Add tests @codex"));
});

test("projects() honors sidebar project-note binding, and bindProjectNote / createProjectNote / addTodo target work cleanly", async () => {
  const { journalPath, dayKeyToday } = await loadPluginBundle('export { journalPath, dayKeyToday } from "./src/constants.js";');
  const { sidebarProjectKey } = await import("../src/projects/folders.js");
  const cardWalkCwd = `${workRoot}/card-walk`;
  const spKey = sidebarProjectKey({ cwd: cardWalkCwd, id: "card-walk", name: "card-walk" });

  const f = fixture({
    "Notes/Custom CardWalk.md": "# CardWalk Custom\n\n## Tasks\n- TODO Existing task ^cw-1\n",
    "Notes/Secret.md": "---\nprivate: true\n---\n# Secret\n",
  }, { projectFolders: { "card-walk": cardWalkCwd, orphan: `${workRoot}/orphan` } });
  f.plugin.app.vault.create = async (p, text) => f.put(p, text);
  f.plugin.app.vault.createFolder = async () => {};

  // 1. projects() resolves explicit sidebarProjects.details[key].notePath even without type: project
  f.plugin.settings.ui = {
    sidebarProjects: { version: 1, folders: [], details: { [spKey]: { notePath: "Notes/Custom CardWalk.md" } }, order: {} },
  };
  let list = f.index.projects();
  const cw = list.find((p) => p.name === "card-walk");
  assert.equal(cw.notePath, "Notes/Custom CardWalk.md");

  // 2. bindProjectNote rejects private notes and binds valid notes + target: "project" fails cleanly when unbound
  await assert.rejects(() => f.index.bindProjectNote({ id: "orphan", name: "orphan", cwd: `${workRoot}/orphan` }, "Notes/Secret.md"));
  const orphan = { id: "orphan", name: "orphan", cwd: `${workRoot}/orphan`, notePath: "" };
  assert.equal(await f.index.addTodo(orphan, "Should not fall back", { target: "project" }), false);

  // 3. createProjectNote creates native Markdown note, binds it in sidebarProjects, and never overwrites existing files
  const createdRes = await f.index.createProjectNote(orphan, { path: "Projects/Orphan" });
  assert.deepEqual(createdRes, { path: "Projects/Orphan.md", created: true });
  const orphanText = f.files.get("Projects/Orphan.md").text;
  assert.ok(orphanText.includes("type: project"));
  assert.ok(orphanText.includes('project-name: "orphan"'));
  assert.equal(await f.index.addTodo({ ...orphan, notePath: createdRes.path }, "First bound TODO", { target: "project" }), true);
  assert.ok(f.files.get("Projects/Orphan.md").text.includes("- TODO First bound TODO"));

  // Existing file is bound without overwriting its existing content
  const secondBind = await f.index.createProjectNote(orphan, { path: "Projects/Orphan.md" });
  assert.deepEqual(secondBind, { path: "Projects/Orphan.md", created: false });
  assert.ok(f.files.get("Projects/Orphan.md").text.includes("- TODO First bound TODO"));

  // 4. target: "journal" writes explicitly to today's journal even if project has notePath
  const todayFile = journalPath(f.plugin.app, f.plugin.settings, dayKeyToday(f.plugin.settings));
  f.put(todayFile, "## 今日要做的事\n\n");
  assert.equal(await f.index.addTodo({ ...orphan, notePath: createdRes.path }, "Today journal item", { target: "journal" }), true);
  assert.ok(f.files.get(todayFile).text.includes("- TODO [[orphan]] Today journal item"));

  // 5. Private sidebar binding is ignored
  f.plugin.settings.ui.sidebarProjects.details[spKey].notePath = "Notes/Secret.md";
  list = f.index.projects();
  assert.equal(list.find((p) => p.name === "card-walk"), undefined);
});

test("projects() mirrors sidebar manual folders, pinned/hidden/order rules (with /private alias), recentDays window, and auto-discovered folders", async () => {
  const { sidebarProjectKey } = await import("../src/projects/folders.js");
  const { KERNEL_EVENTS } = await import("../src/kernel/event-bus.js");

  const manualDir = `${workRoot}/quant-bot`;
  const pinnedDir = `${workRoot}/pinned-repo`;
  const activeDir = `${workRoot}/fresh-unnamed`;
  const varHiddenRaw = "/var/folders/zz/hidden-temp";
  const privateHiddenKey = sidebarProjectKey({ cwd: `/private${varHiddenRaw}`, id: "hidden-temp", name: "hidden-temp" });

  let liveList = [
    { sid: "s-active", agent: "codex", cwd: activeDir, state: "run", lastAt: 200 },
    { sid: "s-hidden", agent: "claude", cwd: varHiddenRaw, state: "idle", lastAt: 100 },
  ];
  let recentCalls = [];

  const f = fixture({}, { projectFolders: {} });
  f.plugin.usage.liveSessions = () => liveList;
  f.plugin.usage.sessions = () => [];
  f.plugin.liveSessions = () => liveList;
  f.plugin.recentSessions = (opts) => {
    recentCalls.push(opts);
    return [];
  };
  f.plugin.agentEnabled = () => true;

  const pinnedKey = sidebarProjectKey({ cwd: pinnedDir, id: "pinned-repo", name: "pinned-repo" });
  f.plugin.settings.ui = {
    recentDays: 120,
    projectsDays: 30,
    sidebarProjects: {
      version: 1,
      folders: [manualDir],
      details: {
        [privateHiddenKey]: { hidden: "hidden-temp" },
        [pinnedKey]: { pinned: true, priority: "A", folder: { id: "pinned-repo", name: "pinned-repo", cwd: pinnedDir } },
      },
      order: { 7: [sidebarProjectKey({ cwd: manualDir, id: "quant-bot", name: "quant-bot" })] },
    },
  };

  let boardChanges = 0;
  f.index.start(() => { boardChanges += 1; });

  const listed = f.index.projects();
  assert.deepEqual(recentCalls, [{ days: 30, limit: 1000 }]);
  assert.deepEqual(listed.map((p) => p.name), ["pinned-repo", "quant-bot", "fresh-unnamed"]);
  assert.equal(listed.some((p) => p.name === "hidden-temp"), false, "hidden folder excluded across /var <-> /private/var alias");

  // Switching projectsDays off defaults back to 7 days even if overview recentDays is 120
  delete f.plugin.settings.ui.projectsDays;
  recentCalls = [];
  f.plugin.usage.clientProjectFolders = () => [
    { cwd: `${workRoot}/client-zero`, name: "client-zero", rawBaseName: "client-zero", agents: ["codex"] },
  ];
  const withClient = f.index.projects();
  assert.deepEqual(recentCalls, [{ days: 7, limit: 1000 }], "projects() defaults to 7 days independently of overview recentDays");
  assert.equal(withClient.some((p) => p.name === "client-zero"), true, "0-session client project surfaces in board selector");
  assert.equal(withClient.some((p) => p.name === "fresh-unnamed"), false, "unknown non-client cwd folds out of project selector");

  // Starting work in an explicit/registered folder triggers board refresh & immediately surfaces it
  const brandNewDir = `${workRoot}/new-scratch-work`;
  f.plugin.settings.ui.sidebarProjects.folders.push(brandNewDir);
  liveList = [...liveList, { sid: "s-new", agent: "codex", cwd: brandNewDir, state: "run", lastAt: 500 }];
  f.plugin.bus.emit(KERNEL_EVENTS.SCAN_COMPLETED, {});
  assert.ok(boardChanges >= 1);
  const updated = f.index.projects();
  assert.ok(updated.some((p) => p.name === "new-scratch-work"), "user-added folder with new active work syncs into board selector");
  f.index.dispose();
});

test("linked folder jobs enter the board before backlink pruning, independent of open editors", async () => {
  const note = "Notes/Closed.md";
  const text = "- TODO Implicit ^implicit\n- TODO [[Beta]] Explicit ^explicit\n";
  const f = fixture({ [note]: text, "Notes/Private.md": "---\nprivate: true\n---\n- TODO Hidden ^hidden\n" });
  const source = workRoot + "/secondary";
  const link = { source, path: workRoot + "/alpha", name: "Alpha" };
  f.plugin.settings.ui = { sidebarProjects: { journalLinks: [link] } };
  f.plugin.app.metadataCache.resolvedLinks = { [note]: { "Beta.md": 1 } };
  for (const blockId of ["implicit", "explicit", "hidden"]) {
    f.plugin.jobs[blockId] = { state: "done", agent: "codex", cwd: source + "/child", blockId, path: blockId === "hidden" ? "Notes/Private.md" : note };
  }
  assert.deepEqual(taskIds(await f.index.snapshot("Alpha")), ["implicit"]);
  f.edit(note, text);
  assert.deepEqual(taskIds(await f.index.snapshot("Alpha")), ["implicit"]);
  assert.deepEqual(taskIds(await f.index.snapshot("Beta")), ["explicit"]);
  assert.equal(f.plugin.jobs.implicit.cwd, source + "/child");
  f.plugin.settings.ui.sidebarProjects.journalLinks = [];
  assert.deepEqual(taskIds(await f.index.snapshot("Alpha")), []);
  assert.deepEqual(f.writes, []);
});

test("项目快照仅按批次解析生成目录，变更设置后立即生效", async () => {
  const f=fixture({"A/Answers/任务.md":"- TODO [[Alpha]] A ^alpha-task", "B/Answers/任务.md":"- TODO [[Alpha]] B ^beta-task"});
  for(let i=0;i<500;i++) f.put("Notes/"+i+".md","日常笔记");
  let reads=0, root="A";
  Object.defineProperty(f.plugin.settings,"dataDir",{get(){reads++;return root}});
  for(const dir of ["A","B"]) {
    root=dir;reads=0;
    await f.index.snapshot("Alpha");
    assert(reads<25,"目录读取次数 "+reads);
    assert(!f.index.accepts(dir+"/Answers/任务.md"));
    assert(f.index.accepts((dir==="A"?"B":"A")+"/Answers/任务.md"));
  }
});

test("同一笔记和会话在关联、改名、重连、解绑后同步更新侧栏、看板和日记，派发仍用选定目录", async () => {
  const { buildVisibleProjectRows, buildProjectGroups } = await import("../src/projects/session-groups.js");
  const { buildJournalOrdering } = await import("../src/journal/ordering.js");
  const { planJournal, renderJournal } = await import("../src/journal/organize.js");
  const { resolveDispatchFolder, rememberProjectFolder } = await import("../src/projects/folders.js");
  const primary = workRoot + "/primary", source = workRoot + "/secondary";
  const daily = "Daily/2026-12-10.md";
  const sessions = [primary + "/src", source].map((cwd, i) => ({
    sid: (i + 1) + "1111111-2222-4333-8444-555555555555", agent: "codex", state: "run", cwd,
  }));
  const note = sessions.map((s, i) => `- DOING 🤖 **任务 ${i}** ^ad-task${i}\n  - 🔗 [Codex](codex://threads/${s.sid})`).join("\n");
  const f = fixture({ [daily]: note }, { projectFolders: { Alpha: primary } });
  const { settings, usage } = f.plugin;
  usage.meta = new Map(sessions.map(s => [s.sid, s]));
  usage.liveSessions = f.plugin.liveSessions = () => sessions;
  settings.journalGroupByProject = true;
  const link = { source, name: "Alpha", path: primary };
  settings.ui = { sidebarProjects: { journalLinks: [link] } };
  const check = async (name, linked) => {
    const names = linked ? [name] : [name, "secondary"];
    const { rows } = buildVisibleProjectRows(sessions, [], { settings });
    assert.deepEqual(rows.map(r => r.folder.name).sort(), names, "侧栏项目");
    assert.deepEqual(buildProjectGroups(sessions, { settings }).map(g => g.name).sort(), names, "侧栏现在");
    assert.equal(rows.find(r => r.folder.cwd === primary).folder.sessions.find(s => s.sid === sessions[0].sid).cwd, primary + "/src");
    assert.deepEqual(taskIds(await f.index.snapshot(name)), linked ? ["ad-task0", "ad-task1"] : ["ad-task0"], "主看板");
    if (!linked) assert.deepEqual(taskIds(await f.index.snapshot("secondary")), ["ad-task1"], "解绑目录看板");
    const ordering = buildJournalOrdering({ settings, meta: usage.meta, filePath: daily });
    const out = renderJournal(planJournal(note, { ordering }));
    assert.deepEqual([...out.matchAll(/^### (.+) <!-- ad-journal-project -->/gm)].map(m => m[1]).sort(), names, "日记分组");
    assert.equal(resolveDispatchFolder({ settings, explicitCwd: source, blockText: `[[${name}]]` }).folder, source);
    assert.equal(resolveDispatchFolder({ settings, agentCwd: source }).folder, source);
  };
  await check("Alpha", true);
  rememberProjectFolder(settings, "Renamed", primary);
  await check("Renamed", false);
  link.name = "Renamed";
  await check("Renamed", true);
  settings.ui.sidebarProjects.journalLinks = [];
  await check("Renamed", false);
  assert.deepEqual(sessions.map(s => s.cwd), [primary + "/src", source]);
  assert.deepEqual(f.writes, []);
  f.index.dispose();
});

for (const source of ["客户端", "固定"]) {
  test(`登记目录下的${source}子项目按最长目录匹配，侧栏、看板和日记归属一致`, async () => {
    const { buildVisibleProjectRows, buildProjectGroups } = await import("../src/projects/session-groups.js");
    const { AutoLog } = await loadPluginBundle('export { AutoLog } from "./src/journal/autolog.js";');
    const root = workRoot + "/alpha", child = root + "/Child";
    const folder = { cwd: child, name: "Child" };
    const clients = source === "客户端" ? [folder] : [];
    const details = source === "固定" ? { ["path:" + child]: { pinned: true, folder } } : {};
    const sid = "11111111-2222-4333-8444-555555555555", daily = "Daily/2026-12-10.md";
    const note = `- DOING 🤖 **任务** ^ad-child\n  - 🔗 [Codex](codex://threads/${sid})`;
    const f = fixture({ [daily]: note }, { projectFolders: { Alpha: root } });
    const { settings, usage } = f.plugin;
    settings.journalGroupByProject = true;
    settings.ui = { sidebarProjects: { details } };
    const sessions = [sid, "external"].map(id => ({ sid: id, agent: "codex", cwd: child + "/src", state: "run", lastAt: Date.now() }));
    usage.meta = new Map(sessions.map(s => [s.sid, s]));
    usage.liveSessions = f.plugin.liveSessions = () => sessions;
    usage.clientProjectFolders = () => clients;
    const options = { settings, clientProjects: clients };
    const { rows } = buildVisibleProjectRows(sessions, [], options);
    assert.equal(rows.find(r => r.folder.sessions.length).folder.cwd, child);
    const childId = f.index.projects().find(p => p.cwd === child).id;
    const board = await f.index.snapshot(childId, { includeExternalSessions: true });
    assert.deepEqual(taskIds(board), ["ad-child"]);
    assert.equal(board.externalSessions.length, 1);
    const parent = await f.index.snapshot("Alpha", { includeExternalSessions: true });
    assert.deepEqual([parent.tasks.length, parent.externalSessions.length], [0, 0]);
    assert.deepEqual(buildProjectGroups(sessions, options)[0].cwds, [child]);
    const auto = new AutoLog(f.plugin);
    const order = auto.buildOrdering(daily);
    assert.equal(order.sessions.get(sid).project, "Child");
    assert.equal(auto.projectOf(sessions[0]), "Child");
    assert.equal(order.projectFromLink("Alpha"), "Alpha");
    f.index.dispose();
  });
}

test("同名本地目录和同路径远端会话不能进入登记项目看板", async () => {
  const primary = workRoot + "/primary";
  const f = fixture({}, { projectFolders: { Alpha: primary } });
  const sessions = [
    { sid: "local", cwd: workRoot + "/other/Alpha", agent: "codex", state: "run" },
    { sid: "remote", cwd: primary, remoteHost: "server", agent: "codex", state: "run" },
  ];
  f.plugin.usage.liveSessions = f.plugin.liveSessions = () => sessions;
  const projects = f.index.projects();
  assert.equal(new Set(projects.map(p => p.id)).size, 2);
  assert.equal(projects.find(p => p.id === "Alpha").cwd, primary);
  assert.deepEqual((await f.index.snapshot("Alpha", { includeExternalSessions: true })).externalSessions, []);
  f.index.dispose();
});

test("setPriority / setEstimate / editTitle / addSubtask 保持换行与定位，并拦截私密和冲突任务", async () => {
  const initial = [
    "---",
    "type: project",
    'project-name: "Alpha"',
    "---",
    "- TODO 初始标题 ^ad-edit1",
    "- TODO 兄弟任务",
    "",
  ].join("\r\n");
  const f = fixture({ "Projects/Alpha.md": initial });
  try {
    let snap = await f.index.snapshot("Alpha");
    let task = snap.tasks.find((item) => item.blockId === "ad-edit1");
    assert.ok(task);

    assert.equal(await f.index.setPriority(task, "A"), true);
    assert.ok(f.files.get("Projects/Alpha.md").text.includes("\r\n"));
    snap = await f.index.snapshot("Alpha");
    task = snap.tasks.find((item) => item.blockId === "ad-edit1");
    assert.equal(task.priority, "A");

    assert.equal(await f.index.setEstimate(task, 30), true);
    assert.ok(f.files.get("Projects/Alpha.md").text.includes("30m"));
    snap = await f.index.snapshot("Alpha");
    task = snap.tasks.find((item) => item.blockId === "ad-edit1");
    assert.equal(task.estimateMinutes, 30);

    assert.equal(await f.index.editTitle(task, "改后标题"), true);
    let text = f.files.get("Projects/Alpha.md").text;
    assert.ok(text.includes("改后标题"));
    assert.ok(text.includes("\r\n- TODO 兄弟任务\r\n"));
    snap = await f.index.snapshot("Alpha");
    task = snap.tasks.find((item) => item.blockId === "ad-edit1");

    assert.equal(await f.index.addSubtask(task, "子步骤"), true);
    text = f.files.get("Projects/Alpha.md").text;
    const lines = text.split("\r\n");
    const idx = lines.findIndex((l) => l.includes("^ad-edit1"));
    assert.ok(idx >= 0);
    assert.equal(lines[idx + 1], "\t- TODO 子步骤");
    assert.ok(lines.includes("- TODO 兄弟任务"));
    assert.equal(text.replace(/\r\n/g, "").includes("\n"), false, "CRLF preserved");

    const beforeConflict = text;
    assert.equal(await f.index.setPriority({ ...task, conflict: true }, "B"), false);
    assert.equal(f.files.get("Projects/Alpha.md").text, beforeConflict);

    snap = await f.index.snapshot("Alpha");
    task = snap.tasks.find((item) => item.blockId === "ad-edit1");
    const sibling = snap.tasks.find((item) => item.title.includes("兄弟任务"));
    assert.ok(sibling);
    const concurrent = await Promise.all([
      f.index.setPriority(task, "B"),
      f.index.setEstimate(sibling, 15),
    ]);
    assert.deepEqual(concurrent, [true, true]);
    text = f.files.get("Projects/Alpha.md").text;
    const updatedLines = text.split("\r\n");
    assert.ok(updatedLines.find((l) => l.includes("^ad-edit1"))?.includes("[#B]"));
    assert.ok(updatedLines.find((l) => l.includes("兄弟任务"))?.includes("~15m"));

    const privateText = text.replace('project-name: "Alpha"', 'project-name: "Alpha"\r\nprivate: true');
    f.files.get("Projects/Alpha.md").text = privateText;
    await assert.rejects(() => f.index.setPriority(task, "B"));
    await assert.rejects(() => f.index.addSubtask(task, "不应写入"));
    assert.equal(f.files.get("Projects/Alpha.md").text, privateText);
  } finally {
    f.index.dispose();
  }
});

test("createProjectNote enforces private guard on case-insensitive vaults when lookup differs in case", async () => {
  const f = fixture({ "Projects/MyApp.md": "---\nprivate: true\n---\n# Secret\n" });
  try {
    f.plugin.app.vault.adapter = { insensitive: true };
    f.plugin.app.vault.getAbstractFileByPathInsensitive = (p) => {
      const target = String(p || "").toLowerCase();
      for (const [k, v] of f.files) {
        if (k.toLowerCase() === target) return v;
      }
      return null;
    };
    await assert.rejects(
      () => f.index.createProjectNote({ id: "myapp", name: "MyApp", cwd: `${workRoot}/myapp` }, { path: "projects/myapp.md" }),
      /私密/,
    );
    assert.equal(f.writes.length, 0);
  } finally {
    f.index.dispose();
  }
});

test("snapshot caches identical state, invalidates on mutation, and ignores excluded file events", async () => {
  const f = fixture({ "Projects/Alpha.md": "# Alpha\n- TODO Cached task ^c1\n" });
  let reads = 0;
  const origRead = f.index.read.bind(f.index);
  f.index.read = async (file, opts) => { reads++; return origRead(file, opts); };
  let changeHits = 0;
  f.index.start(() => { changeHits++; });
  try {
    const s1 = await f.index.snapshot("Alpha");
    assert.equal(s1.tasks.length, 1);
    const readsAfterFirst = reads;
    const s2 = await f.index.snapshot("Alpha");
    assert.equal(s2, s1, "identical state returns cached snapshot instance");
    assert.equal(reads, readsAfterFirst, "no extra file reads on cache hit");

    // Excluded / non-md file events must not trigger refresh or bump revision
    const revBefore = f.index.revision;
    f.plugin.app.vault.emit("modify", { path: "assets/diagram.png" });
    f.plugin.app.vault.emit("modify", { path: ".obsidian/workspace.json" });
    assert.equal(f.index.revision, revBefore);
    assert.equal(changeHits, 0);

    // Modifying a real markdown file invalidates snapshot cache and returns updated task
    f.put("Projects/Alpha.md", "# Alpha\n- DONE Cached task ^c1\n");
    f.plugin.app.vault.emit("modify", { path: "Projects/Alpha.md" });
    assert.ok(changeHits >= 1);
    const s3 = await f.index.snapshot("Alpha");
    assert.notEqual(s3, s1);
    assert.equal(s3.tasks[0]?.kw, "DONE");

    // Mutating live session meta without firing an event still misses cache signature
    const revBeforeMeta = f.index.revision;
    f.plugin.usage.meta.set("sess-cache-1", { sid: "sess-cache-1", agent: "codex", cwd: `${workRoot}/alpha`, state: "running", lastAt: Date.now() });
    const s4 = await f.index.snapshot("Alpha");
    assert.equal(f.index.revision, revBeforeMeta);
    assert.notEqual(s4, s3);
  } finally {
    f.index.dispose();
  }
});

test("createProject creates vault-only and folder-backed projects with private guard", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-create-proj-"));
  const newFolder = path.join(tmpDir, "rocket-app");
  const f = fixture({ "Projects/Secret.md": "---\nprivate: true\n---\n# Secret\n" });
  f.plugin.app.vault.createFolder = async () => {};
  f.plugin.app.vault.create = async (p, content) => {
    f.put(p, content);
    return f.files.get(p);
  };
  try {
    // Vault-only project
    const orbit = await f.index.createProject({ name: "Orbit", createNote: true });
    assert.equal(orbit.id, "note:Orbit.md");
    assert.equal(orbit.noteCreated, true);
    assert.equal(orbit.folderCreated, false);
    assert.match(f.files.get("Orbit.md")?.text || "", /type:\s*project/);
    assert.ok(f.index.projects().some((p) => p.name === "Orbit"));

    // Folder-backed project creating directory on disk
    const rocket = await f.index.createProject({
      name: "Rocket",
      cwd: newFolder,
      notePath: "Projects/Rocket.md",
      createNote: true,
      createFolder: true,
    });
    assert.equal(rocket.id, "Rocket");
    assert.equal(rocket.folderCreated, true);
    assert.equal(rocket.noteCreated, true);
    assert.equal(fs.existsSync(newFolder), true);
    assert.equal(f.plugin.settings.projectFolders.Rocket, newFolder.replace(/\\/g, "/"));
    assert.ok(f.index.projects().some((p) => p.name === "Rocket" && p.notePath === "Projects/Rocket.md"));

    // Private note collision is rejected
    await assert.rejects(
      () => f.index.createProject({ name: "Secret", notePath: "Projects/Secret.md", createNote: true }),
      /私密/,
    );
  } finally {
    f.index.dispose();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Shift-Left invariant 1: undated project tasks never read file.stat.mtime even after edits", async () => {
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n- TODO Undated backlog A ^u-a\n- TODO Undated backlog B ^u-b\n",
    "Projects/Alpha/日志/Review.md": "---\nproject: Alpha\ndate: 2026-12-10\n---\n- TODO Log note task ^log-1\n",
  });
  try {
    // Force a very recent realistic mtime on the undated project note
    f.files.get("Projects/Alpha.md").stat = { mtime: Date.now(), size: 120 };
    const snap1 = await f.index.snapshot("Alpha");
    const uA = snap1.tasks.find((t) => t.blockId === "u-a");
    const uB = snap1.tasks.find((t) => t.blockId === "u-b");
    const logTask = snap1.tasks.find((t) => t.blockId === "log-1");

    assert.equal(uA.tsPrecision, "none");
    assert.equal(uA.eventTs, 0);
    assert.equal(uA.sortTs, 0);
    assert.equal(uB.tsPrecision, "none");
    assert.equal(uB.eventTs, 0);
    assert.equal(logTask.tsPrecision, "day");
    assert.equal(logTask.tsSource, "note-date");
    assert.equal(logTask.day, "2026-12-10");

    // Editing one line updates mtime, yet existing undated tasks remain strictly tsPrecision === "none"
    f.put("Projects/Alpha.md", "# Alpha\n- TODO Undated backlog A ^u-a\n- TODO Undated backlog B ^u-b\n- TODO New line ^u-c\n");
    f.files.get("Projects/Alpha.md").stat = { mtime: Date.now() + 60_000, size: 160 };
    f.index.invalidate("Projects/Alpha.md");
    const snap2 = await f.index.snapshot("Alpha");
    for (const bid of ["u-a", "u-b", "u-c"]) {
      const item = snap2.tasks.find((t) => t.blockId === bid);
      assert.equal(item.tsPrecision, "none", `undated task ${bid} must never inherit file.stat.mtime`);
      assert.equal(item.eventTs, 0);
    }
  } finally {
    f.index.dispose();
  }
});

test("Shift-Left invariant 2: ProjectTimelineCollector lazily skips status mode, caches mtime, and isolates private/excludedDirs/proposed memories", async () => {
  const memDir = "Agent Deck/记忆";
  const confirmedMd = [
    "---",
    "id: m-confirmed",
    "kind: lesson",
    "type: 项目经验",
    "state: 有效",
    "status: active",
    "date: 2026-12-20",
    "event_date: 2026-12-15",
    "project: Alpha",
    "verified: true",
    "verified_by: human:user",
    "---",
    "",
    "Confirmed Alpha architecture lesson",
    "",
  ].join("\n");
  const proposedMd = [
    "---",
    "id: m-proposed",
    "kind: lesson",
    "type: 项目经验",
    "state: 有效",
    "status: proposed",
    "date: 2026-12-20",
    "project: Alpha",
    "---",
    "",
    "Unreviewed MCP proposal must stay isolated",
    "",
  ].join("\n");
  const privateMd = [
    "---",
    "id: m-private",
    "kind: fact",
    "type: 事实",
    "state: 有效",
    "status: active",
    "date: 2026-12-20",
    "project: Alpha",
    "private: true",
    "verified: true",
    "---",
    "",
    "Private secret must never leak",
    "",
  ].join("\n");
  const otherProjMd = [
    "---",
    "id: m-beta",
    "kind: lesson",
    "type: 项目经验",
    "state: 有效",
    "status: active",
    "date: 2026-12-20",
    "project: Beta",
    "verified: true",
    "---",
    "",
    "Beta lesson belongs only to Beta or All",
    "",
  ].join("\n");

  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n- TODO Task ^t1\n",
    [`${memDir}/confirmed.md`]: confirmedMd,
    [`${memDir}/proposed.md`]: proposedMd,
    [`${memDir}/private.md`]: privateMd,
    [`${memDir}/beta.md`]: otherProjMd,
  });
  const now = new Date(2026, 11, 25, 10, 0, 0, 0).getTime();
  f.plugin.usage.meta.set("sid-alpha", {
    sid: "sid-alpha",
    agent: "codex",
    cwd: `${workRoot}/alpha`,
    lastAt: now - 3600_000,
    rounds: [
      { n: 1, ask: "Main turn", said: "Main answer", at: now - 7200_000 },
      { n: 2, ask: "Why did FTS stall?", said: "Lock contention", isBtw: true, at: now - 3600_000 },
    ],
  });
  const projectAlpha = { id: "Alpha", name: "Alpha", cwd: `${workRoot}/alpha`, notePath: "Projects/Alpha.md", notePaths: ["Projects/Alpha.md"] };
  const projectAll = { id: "__all__", name: "All", isAll: true, cwd: "", notePath: "" };
  const collector = new ProjectTimelineCollector(f.plugin);

  try {
    // 1. Completely skipped in status mode with blank search query (0 vault reads)
    const skipped = await collector.collect(projectAlpha, { rulerMode: "status", searchQuery: "" });
    assert.equal(skipped.skipped, true);
    assert.equal(f.reads.size, 0, "status mode without search performs zero memory reads");

    // 2. Active in time mode: collects /btw + ONLY confirmed non-private Alpha memory
    const res1 = await collector.collect(projectAlpha, {
      rulerMode: "time",
      tasks: [{ key: "k1", title: "Parent", sourcePath: "Daily/2026-12-21.md", eventTs: now - 86_400_000, tsPrecision: "day", recordLines: ["💡 旁问：Note side question"] }],
      now,
    });
    assert.equal(res1.skipped, false);
    assert.equal(res1.btw.length, 2);
    assert.ok(res1.btw.some((x) => x.ask.includes("Why did FTS stall?")));
    assert.ok(res1.btw.some((x) => x.ask.includes("Note side question")));
    assert.deepEqual(res1.memories.map((m) => m.key), ["memory:m-confirmed"]);
    assert.equal(res1.memories[0].day, "2026-12-15", "prioritizes eventDate over date");
    assert.equal(res1.memories[0].tsPrecision, "day");

    // 3. mtime fingerprint cache prevents redundant disk reads on repeat collect
    const readsAfterFirst = f.reads.get(`${memDir}/confirmed.md`) || 0;
    const res2 = await collector.collect(projectAll, { rulerMode: "time", now });
    assert.equal(f.reads.get(`${memDir}/confirmed.md`), readsAfterFirst, "cache hit performs zero re-reads");
    assert.deepEqual(res2.memories.map((m) => m.key).sort(), ["memory:m-beta", "memory:m-confirmed"]);

    // 4. excludedDirs fail-closed isolation
    f.plugin.settings.delegate.excludedDirs = [memDir];
    const resExcluded = await collector.collect(projectAll, { rulerMode: "time", now });
    assert.deepEqual(resExcluded.memories, [], "excludedDirs drops all memories fail-closed");
  } finally {
    collector.dispose();
    f.index.dispose();
  }
});

test("cold scan uses bounded concurrency, deduplicates overlapping reads, and prunes other projects and non-mirror links", async () => {
  const notes = {
    "Projects/Alpha.md": "# Alpha\n- TODO Core Alpha ^alpha-core\n",
    "Projects/Beta.md": "# Beta\n- TODO Core Beta ^beta-core\n",
    "BetaNotes/Spec.md": "---\nproject: Beta\n---\n- TODO Beta frontmatter task ^beta-fm\n",
    "Reading/UnrelatedBook.md": "# Book\n- TODO Not a mirror ^book-todo\n",
    "Backlog/Mirrored.md": "- TODO Mirrored via embed ^mir1\n",
    "Backlog/LinkMirror.md": "- TODO Mirrored via block link ^mir2\n",
  };
  const resolvedLinks = {
    "Projects/Alpha.md": {},
    "Projects/Beta.md": {},
  };
  for (let i = 0; i < 24; i++) {
    const p = `Daily/2026-11-${String(i + 1).padStart(2, "0")}.md`;
    notes[p] = i === 0
      ? "## [[Alpha]]\n- ![[Backlog/Mirrored#^mir1]]\n- [[Backlog/LinkMirror#^mir2]]\n- See [[Reading/UnrelatedBook]]\n"
      : `- TODO [[Alpha]] Day task ${i} ^day-${i}\n- See [[Reading/UnrelatedBook]]\n`;
    resolvedLinks[p] = i === 0
      ? { "Projects/Alpha.md": 1, "Backlog/Mirrored.md": 1, "Backlog/LinkMirror.md": 1, "Reading/UnrelatedBook.md": 1 }
      : { "Projects/Alpha.md": 1, "Reading/UnrelatedBook.md": 1 };
  }

  const f = fixture(notes);
  f.plugin.app.metadataCache.resolvedLinks = resolvedLinks;
  const baseCache = f.plugin.app.metadataCache.getFileCache;
  f.plugin.app.metadataCache.getFileCache = (file) => {
    const base = baseCache(file);
    if (file.path === "Daily/2026-11-01.md") {
      return {
        ...base,
        embeds: [{ link: "Backlog/Mirrored#^mir1" }],
        links: [{ link: "Alpha" }, { link: "Backlog/LinkMirror#^mir2" }, { link: "Reading/UnrelatedBook" }],
      };
    }
    if (file.path.startsWith("Daily/2026-11-")) {
      return { ...base, links: [{ link: "Alpha" }, { link: "Reading/UnrelatedBook" }] };
    }
    return base;
  };

  let inFlight = 0;
  let peakInFlight = 0;
  const origRead = f.plugin.readNote;
  f.plugin.readNote = async (p) => {
    inFlight += 1;
    if (inFlight > peakInFlight) peakInFlight = inFlight;
    await new Promise((r) => setTimeout(r, 12));
    try {
      return await origRead(p);
    } finally {
      inFlight -= 1;
    }
  };

  try {
    const t0 = Date.now();
    // Overlapping cold snapshots must share in-flight reads instead of duplicating disk I/O
    const [snapA, snapB] = await Promise.all([
      f.index.snapshot("Alpha", { includeExternalSessions: false }),
      f.index.snapshot("Alpha", { includeExternalSessions: false }),
    ]);
    const elapsedMs = Date.now() - t0;

    assert.equal(snapA.stale, false);
    assert.equal(snapB.stale, false);
    assert.ok(peakInFlight >= 2 && peakInFlight <= 8, `expected bounded concurrency in [2..8], got ${peakInFlight}`);
    // 27 candidate files at 12ms serial would take >= 324ms; concurrent 8-way should finish far faster
    assert.ok(elapsedMs < 260, `concurrent cold scan should beat serial latency (got ${elapsedMs}ms)`);
    assert.equal(f.reads.get("BetaNotes/Spec.md"), undefined, "other project frontmatter note must be pruned");
    assert.equal(f.reads.get("Reading/UnrelatedBook.md"), undefined, "non-mirror outgoing wikilink must be pruned");
    assert.equal(f.reads.get("Daily/2026-11-02.md"), 1, "overlapping snapshots deduplicate per-file reads");
    assert.ok(titles(snapA).includes("Mirrored via embed"));
    assert.ok(titles(snapA).includes("Mirrored via block link"));
    assert.equal(snapA.tasks.length, 26); // core + 23 daily tasks + 2 mirrors
    const core = snapA.tasks.find((t) => t.blockId === "alpha-core");
    assert.equal(core.tsPrecision, "none", "undated project task still never inherits mtime");
    assert.equal(core.eventTs, 0);
  } finally {
    f.index.dispose();
  }
});

test("mid-scan unrelated edits, UI settings saves, resolved events, and single-file updates do not starve cold scan or leak private notes", async () => {
  const f = fixture({
    "Projects/Alpha.md": "# Alpha\n- TODO Core ^a1\n",
    "Daily/2026-12-20.md": "- TODO [[Alpha]] Day one ^d1\n",
    "Daily/2026-12-21.md": "- TODO [[Alpha]] Day two ^d2\n",
    "Notes/Unrelated.md": "# Random essay\nNo tasks here.\n",
  });
  f.plugin.app.metadataCache.resolvedLinks = {
    "Projects/Alpha.md": {},
    "Daily/2026-12-20.md": { "Projects/Alpha.md": 1 },
    "Daily/2026-12-21.md": { "Projects/Alpha.md": 1 },
    "Notes/Unrelated.md": {},
  };

  let notifications = 0;
  f.index.start(() => { notifications += 1; });

  try {
    // Seed initial topology so _hasScanned is true, then clear cache for a controlled cold scan
    await f.index.snapshot("Alpha", { includeExternalSessions: false });
    f.index.cache.clear();
    f.index._snapshotCache.clear();
    notifications = 0;

    let releaseFirst;
    let enteredFirst;
    const firstEntered = new Promise((r) => { enteredFirst = r; });
    const firstHeld = new Promise((r) => { releaseFirst = r; });
    let blockedOnce = false;
    const origRead = f.plugin.readNote;
    f.plugin.readNote = async (p) => {
      if (p === "Daily/2026-12-20.md" && !blockedOnce) {
        blockedOnce = true;
        enteredFirst();
        await firstHeld;
      }
      return origRead(p);
    };

    const revBefore = f.index.revision;
    const scanPromise = f.index.snapshot("Alpha", { includeExternalSessions: false });
    await firstEntered;
    await new Promise((r) => setTimeout(r, 0));
    assert.ok(f.index.cache.size >= 2, "concurrent sibling workers already populated cache while one file is in flight");

    // 1. Unrelated file modify + metadataCache.changed + metadataCache.resolved must NOT abort or notify
    const unrelated = f.put("Notes/Unrelated.md", "# Random essay\nUpdated text.\n");
    f.vaultEvents.emit("modify", unrelated);
    f.metadataEvents.emit("changed", unrelated);
    f.metadataEvents.emit("resolved");
    assert.equal(f.index.revision, revBefore, "unrelated note events must not bump revision");
    assert.equal(notifications, 0, "unrelated note events must not notify board");

    // 2. Unrelated UI board settings save (e.g. lastProject / rulerMode) must NOT clear cache or bump revision
    f.plugin.settings.ui = { projectBoard: { lastProject: "Alpha", rulerMode: "time" } };
    f.plugin.bus.emit("settings:changed", {});
    assert.equal(f.index.revision, revBefore, "unrelated projectBoard settings save must not bump revision");
    assert.equal(notifications, 0, "unrelated projectBoard settings save must not notify board");
    assert.ok(f.index.cache.size >= 1, "already-parsed files remain cached across unrelated settings saves");

    // 3. Snapshot-only settings change (autoLogState) preserves per-file cache
    const cacheSizeBeforeAuto = f.index.cache.size;
    f.plugin.settings.autoLogState = { "2026_12_21": { s1: { blockId: "d2", agent: "codex" } } };
    f.plugin.bus.emit("settings:changed", {});
    assert.equal(f.index.cache.size, cacheSizeBeforeAuto, "snapshot-only settings change preserves parsed file cache");

    // 4. Mid-scan modification on an active candidate file re-reads only that file without starving the scan
    const updatedDay = f.put("Daily/2026-12-20.md", "- DOING [[Alpha]] Day one updated ^d1\n");
    f.vaultEvents.emit("modify", updatedDay);
    // 5. Mid-scan privacy flip on another candidate file drops it fail-closed with zero cache entry
    const nowPrivate = f.put("Daily/2026-12-21.md", "---\nprivate: true\n---\n- TODO [[Alpha]] Secret now ^d2\n");
    f.vaultEvents.emit("modify", nowPrivate);

    releaseFirst();
    const res = await scanPromise;
    assert.equal(res.stale, false, "cold scan completes cleanly instead of starving");
    assert.equal(res.tasks.find((t) => t.blockId === "d1")?.kw, "DOING", "dirty candidate file is re-read with latest content");
    assert.equal(res.tasks.some((t) => t.blockId === "d2"), false, "mid-scan private flip must never leak tasks");
    assert.equal(f.index.cache.has("Daily/2026-12-21.md"), false, "private file must never enter cache");
    assert.deepEqual(f.writes, [], "read scan performs zero vault writes");
  } finally {
    f.index.dispose();
  }
});
