import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";
import { parseFrontmatterBlock } from "../src/outline.js";
import { TypedEventBus } from "../src/kernel/event-bus.js";

const { ProjectTaskIndex } = await loadPluginBundle('export { ProjectTaskIndex } from "./src/project-task-index.js";');

function eventSource() {
  const refs = new Set();
  return {
    on(name, fn) { const ref = { name, fn }; refs.add(ref); return ref; },
    offref(ref) { refs.delete(ref); },
    emit(name, ...args) { for (const ref of [...refs]) if (ref.name === name) ref.fn(...args); },
    get size() { return refs.size; },
  };
}

function fixture(notes = {}) {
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
    settings: { projectFolders: { Alpha: "/work/alpha", Beta: "/work/beta" }, delegate: { excludedDirs: [] }, manualTaskStates: {} },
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
  f.plugin.settings.projectFolders = { Alpha: "/work/alpha" };
  assert.equal((await f.index.snapshot("Alpha")).tasks.length, 1);
  f.plugin.settings.projectFolders = { Beta: "/work/beta" };
  const beta = await f.index.snapshot("Beta");
  assert.equal(beta.tasks.length, 1);
  assert.match(beta.tasks[0].title, /Beta work/);
  f.plugin.settings.delegate.excludedDirs = ["Notes"];
  assert.deepEqual((await f.index.snapshot("Beta")).tasks, []);
});

for (const { field, diskValue, bufferValue, diskMetadata } of [
  { field: "project", diskValue: '"[[Alpha]]"', bufferValue: '"[[Beta]]"', diskMetadata: "[[Alpha]]" },
  { field: "project-folder", diskValue: "/work/alpha", bufferValue: "/work/beta", diskMetadata: "/work/alpha" },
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
