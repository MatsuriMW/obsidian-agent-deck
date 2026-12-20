import test from "node:test";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  stripWinLongPrefix, isTempPath,
  normalizeProjectFolder, sameFolder, projectFolderEntries, projectKey,
  projectNameForFolder, rememberProjectFolder, resolveProjectForTask, resolveDispatchFolder,
  projectCandidatesFromTask, recentProjectFolders, suggestProjectForTask,
  registeredProjectRoot, normalizeClientProjectFolders, isRestorableHiddenProject,
} from '../src/project-folders.js';

test("project folders", async () => {
const home = os.homedir();
assert.equal(normalizeProjectFolder('~/claude/agent-deck/'), path.join(home, 'claude/agent-deck').replace(/\\/g, '/'));
assert.equal(normalizeProjectFolder('~'), '');
assert.equal(normalizeProjectFolder('/'), '');
assert.equal(normalizeProjectFolder(''), '');
assert.equal(normalizeProjectFolder('relative/dir'), '', 'relative paths are not project folders');
assert.equal(normalizeProjectFolder(home), '');

const dirA = normalizeProjectFolder(fs.mkdtempSync(path.join(os.tmpdir(), 'ad-project-a-')));
const dirB = normalizeProjectFolder(fs.mkdtempSync(path.join(os.tmpdir(), 'ad-project-b-')));
try {
  assert.ok(sameFolder(dirA, dirA + '/'));
  assert.ok(sameFolder(dirA, path.join(dirA, '..', path.basename(dirA))));

  const settings = { projectFolders: { 'agent-deck': dirA, '第二大脑': dirB, bad: 'not/absolute' } };
  assert.deepEqual(projectFolderEntries(settings).map((e) => e.name).sort(), ['agent-deck', '第二大脑'].sort());
  assert.equal(projectNameForFolder(settings, dirA), 'agent-deck');
  assert.equal(projectNameForFolder(settings, path.join(dirA, 'src')), '', 'subfolders are not the project root');

  // remember: same folder keeps one name, a new folder adds one
  assert.equal(rememberProjectFolder(settings, 'Agent Deck', dirA), true);
  assert.equal(settings.projectFolders['Agent Deck'], dirA);
  assert.equal(settings.projectFolders['agent-deck'], undefined);
  assert.equal(rememberProjectFolder(settings, 'Agent Deck', dirA), false, 'unchanged mapping reports no write');

  const byLink = resolveProjectForTask({
    settings,
    notePath: '日记/2026-11-17.md',
    contextLines: ['- [[Agent Deck]] 的迭代'],
    blockText: '- TODO 把派发默认目录改成项目目录',
  });
  assert.deepEqual(byLink, { name: 'Agent Deck', path: dirA, source: 'link' });

  const byAlias = resolveProjectForTask({
    settings,
    contextLines: ['- [[agent-deck|项目笔记]]'],
    blockText: '- TODO x',
  });
  assert.equal(byAlias?.name, 'Agent Deck');

  const byPath = resolveProjectForTask({
    settings,
    notePath: 'Projects/agent-deck/任务.md',
    contextLines: [],
    blockText: '- TODO x',
  });
  assert.deepEqual(byPath, { name: 'Agent Deck', path: dirA, source: 'path' });

  const byTitle = resolveProjectForTask({
    settings,
    notePath: '日记/2026-11-17.md',
    contextLines: [],
    blockText: '- DOING agent-deck -> 修复 Codex 无项目',
  });
  assert.equal(byTitle?.name, 'Agent Deck');
  assert.equal(byTitle?.source, 'title');

  // Task-level "Project -> …" beats the note's own path (Agent Deck.md case).
  const conflict = resolveProjectForTask({
    settings: { projectFolders: { 'agent-deck': dirA, 'wuxi-english-prep': dirB } },
    notePath: 'Agent Deck.md',
    contextLines: [],
    blockText: '- wuxi-english-prep -> 测试文本',
  });
  assert.equal(conflict?.name, 'wuxi-english-prep');
  assert.equal(conflict?.source, 'title');

  assert.equal(resolveProjectForTask({
    settings: { projectFolders: {} },
    notePath: '日记/x.md',
    contextLines: ['- [[Agent Deck]]'],
    blockText: '- TODO x',
  }), null, 'no registry, no folder');

  const byBoldTitle = resolveProjectForTask({
    settings,
    notePath: '日记/2026-11-17.md',
    contextLines: [],
    blockText: '- **agent-deck -> 修复 Codex 无项目**',
  });
  assert.equal(byBoldTitle?.source, 'title');
  assert.equal(byBoldTitle?.name, 'Agent Deck');

  assert.equal(resolveProjectForTask({
    settings: { projectFolders: { 'agent-deck': path.join(dirA, 'missing') } },
    notePath: '日记/x.md',
    contextLines: ['- [[agent-deck]]'],
    blockText: '- TODO x',
  }), null, 'a registered folder that no longer exists is not used');

  assert.equal(projectKey('Agent Deck'), projectKey('agent-deck'));
  assert.ok(projectKey('第二 大脑') === '第二大脑');

  const vault = normalizeProjectFolder(path.join(dirB, 'vault'));
  const task = { notePath: '日记/2026-11-17.md', contextLines: ['- [[ad-ui-test]]'], blockText: '- TODO x' };
  const byNote = resolveDispatchFolder({ settings: { projectFolders: { 'ad-ui-test': dirA } }, vaultPath: vault, ...task });
  assert.deepEqual([byNote.folder, byNote.projectName, byNote.auto?.name], [dirA, 'ad-ui-test', 'ad-ui-test']);
  assert.equal(byNote.explicit, '');

  const explicit = resolveDispatchFolder({
    settings: { projectFolders: { 'ad-ui-test': dirA, 'other': dirB } },
    explicitCwd: dirB, vaultPath: vault, ...task,
  });
  assert.equal(explicit.folder, dirB);
  assert.equal(explicit.projectName, 'other');
  assert.equal(explicit.auto, null);

  // The note's project outranks the per-agent default cwd.
  const projectOverDefault = resolveDispatchFolder({ settings: { projectFolders: { 'ad-ui-test': dirA, other: dirB } }, agentCwd: dirB, vaultPath: vault, ...task });
  assert.equal(projectOverDefault.folder, dirA);
  assert.equal(projectOverDefault.projectName, 'ad-ui-test');
  assert.equal(projectOverDefault.auto?.name, 'ad-ui-test');

  // No project in the note: the agent default is the fallback.
  const defaultCwd = resolveDispatchFolder({ settings: { projectFolders: { other: dirB } }, agentCwd: dirB, vaultPath: vault, notePath: '日记/x.md', blockText: '- TODO x' });
  assert.equal(defaultCwd.folder, dirB);
  assert.equal(defaultCwd.projectName, 'other');
  assert.equal(defaultCwd.auto, null);

  // Turning the project lookup off leaves the agent default in charge.
  const offWithDefault = resolveDispatchFolder({ settings: { projectFolders: { 'ad-ui-test': dirA }, autoProjectFolder: false }, agentCwd: dirB, vaultPath: vault, ...task });
  assert.equal(offWithDefault.folder, dirB);

  const off = resolveDispatchFolder({ settings: { projectFolders: { 'ad-ui-test': dirA }, autoProjectFolder: false }, vaultPath: vault, ...task });
  assert.equal(off.folder, vault);
  assert.equal(off.projectName, '');

  const named = resolveDispatchFolder({ settings: {}, explicitCwd: dirA, explicitName: '自定义名' });
  assert.equal(named.projectName, '自定义名');


  const meta = new Map([
    ['s1', { cwd: dirA, lastAt: 2 }],
    ['s2', { cwd: dirB, lastAt: 1 }],
    ['s3', { cwd: '/tmp/a', lastAt: 9 }],
    ['s4', { cwd: os.homedir(), lastAt: 9 }],
    ['s5', { cwd: 's://x.com/Arcadia_Bao/status/123', lastAt: 10 }],
    ['s6', { cwd: path.join(dirA, 'nonexistent-sub'), lastAt: 10 }],
    ['s7', { cwd: (() => { const f = path.join(dirA, 'SKILL.md'); fs.writeFileSync(f, '# x'); return f; })(), lastAt: 10 }],
  ]);
  const recent = recentProjectFolders(meta);
  assert.equal(recent.length, 2, 'scratch, home, URLs, missing paths, and files are filtered out');
  assert.deepEqual(recent.map((r) => r.path), [dirA, dirB], 'newest first');

  const moved = { cwd: dirA, assignedProject: { root: dirB, name: "Editorial" }, lastAt: 1 };
  const local = { cwd: dirB, lastAt: 2 };
  for (const sessions of [[local, moved], [moved, local]]) {
    assert.deepEqual(recentProjectFolders(sessions), [{ path: dirB, name: "Editorial", lastAt: 2 }]);
  }
  assert.deepEqual(recentProjectFolders([{ ...moved, remoteHost: "server" }]), []);

  // explicitVault: true overrides note project link and per-agent default cwd.
  const forcedVault = resolveDispatchFolder({
    settings: { projectFolders: { 'ad-ui-test': dirA, other: dirB } },
    agentCwd: dirB,
    explicitVault: true,
    vaultPath: vault,
    ...task,
  });
  assert.equal(forcedVault.folder, vault);
  assert.equal(forcedVault.projectName, '');
  assert.equal(forcedVault.auto, null);
  assert.equal(forcedVault.explicitVault, true);

  assert.deepEqual(projectCandidatesFromTask({ notePath: '日记/x.md', contextLines: ['- [[agent-deck]]'], blockText: '- TODO x' }), ['agent-deck', 'x', '日记']);
  assert.ok(projectCandidatesFromTask({ notePath: 'Projects/agent-deck/task.md', blockText: '- agent-deck -> x' }).includes('agent-deck'));

  const suggestion = suggestProjectForTask({
    settings: {},
    recent: [{ name: 'agent-deck', path: dirA, lastAt: 1 }],
    notePath: '日记/x.md',
    contextLines: ['- [[agent-deck]]'],
    blockText: '- TODO x',
  });
  assert.deepEqual([suggestion?.name, suggestion?.path, suggestion?.candidate], ['agent-deck', dirA, 'agent-deck']);
  assert.equal(suggestProjectForTask({
    settings: { projectFolders: { 'agent-deck': dirA } },
    recent: [{ name: 'agent-deck', path: dirA, lastAt: 1 }],
    notePath: '日记/x.md',
    contextLines: ['- [[agent-deck]]'],
    blockText: '- TODO x',
  }), null, 'already registered projects are not suggested');
  assert.equal(suggestProjectForTask({
    settings: {},
    recent: [{ name: 'agent-deck', path: dirA, lastAt: 1 }],
    notePath: '日记/x.md',
    contextLines: [],
    blockText: '- TODO 一个和项目无关的任务',
  }), null, 'no project signal, no suggestion');

  assert.equal(stripWinLongPrefix('\\\\?\\C:\\repo'), 'C:\\repo');
  assert.equal(stripWinLongPrefix('\\\\?\\UNC\\srv\\share\\sub'), '\\\\srv\\share\\sub');
  assert.equal(normalizeProjectFolder('\\\\?\\c:\\work\\repo\\'), 'C:/work/repo');
  assert.equal(normalizeProjectFolder('\\\\?\\UNC\\filesrv\\proj\\'), '//filesrv/proj');
  assert.equal(normalizeProjectFolder('C:\\'), '', 'bare drive root should not become project root');
  assert.ok(sameFolder('c:\\work\\Repo', 'C:/work/repo/'));
  assert.ok(sameFolder('\\\\?\\C:\\work\\Repo', 'C:/work/repo'));
  assert.ok(isTempPath('C:\\Users\\alice\\AppData\\Local\\Temp\\ad-tmp'));
  assert.ok(isTempPath('C:\\Windows\\Temp\\ad-tmp'));
  assert.equal(isTempPath('C:\\work\\repo'), false);

  console.log('PASS project folders: normalize, register, rename, link/path/title resolution, dispatch folder precedence');
} finally {
  fs.rmSync(dirA, { recursive: true, force: true });
  fs.rmSync(dirB, { recursive: true, force: true });
}
});

test("moved session uses assigned project while retaining its launch directory", async () => {
  const { sessionProjectRoot, sessionProjectLabel } = await import("../src/project-folders.js");
  const { buildProjectGroups } = await import("../src/session-groups.js");
  const cwd = path.join(os.tmpdir(), "old-workspace");
  const root = path.join(os.tmpdir(), "new-workspace");
  const session = { agent: "codex", sid: "moved", cwd, assignedProject: { root, name: "Editorial" } };
  assert.equal(sessionProjectRoot({}, session), root);
  assert.equal(sessionProjectLabel({}, session), "Editorial");
  const groups = buildProjectGroups([session, { agent: "codex", sid: "stayed", cwd }]);
  assert.equal(groups.length, 2);
  assert.equal(groups.find(g => g.name === "Editorial").sessions[0].cwd, cwd);
});

test("Codex assignment refresh reattributes cached days without transcript changes", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { refreshCodexMembership } = await import("../src/drivers/codex.js");
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-membership-"));
  const sub = path.join(dir, "packages/app");
  fs.mkdirSync(sub, { recursive: true });
  const db = new DatabaseSync(path.join(dir, ".codex-global-state.sqlite"));
  try {
    db.exec("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT)");
    const put = db.prepare("INSERT OR REPLACE INTO settings VALUES(?,?)");
    put.run("local-projects", JSON.stringify({ p: { name: "Editorial", rootPaths: [dir, sub] } }));
    put.run("thread-project-assignments", JSON.stringify({
      moved: { projectKind: "local", projectId: "p" },
      nested: { projectKind: "local", projectId: "p" },
    }));
    const meta = { agent: "codex", cwd: "/original" };
    const nested = { agent: "codex", cwd: path.join(sub, "src") };
    const usage = {
      meta: new Map([["moved", meta], ["nested", nested]]),
      files: new Map([["file", { sid: "moved", agent: "codex", days: new Map([["day", {}]]) }]]),
    };
    const touched = new Set();
    await refreshCodexMembership(usage, touched, dir);
    assert.deepEqual(meta.assignedProject, { name: "Editorial", root: normalizeProjectFolder(dir) });
    assert.deepEqual(nested.assignedProject, { name: "Editorial", root: normalizeProjectFolder(sub) });
    assert.deepEqual([...touched], ["day"]);
    assert.equal(meta.cwd, "/original");
    assert.equal("_membershipStamp" in usage, false, "cache state stays private to module WeakMap");

    // Unchanged stamp + untouched meta skips O(1) without touching assignedProject
    const emptyTouched = new Set();
    usage.dirty = false;
    await refreshCodexMembership(usage, emptyTouched, dir);
    assert.equal(usage.dirty, false);

    put.run("thread-project-assignments", "{}");
    await refreshCodexMembership(usage, touched, dir, { force: true });
    assert.equal(meta.assignedProject, undefined);
    assert.equal(nested.assignedProject, undefined);
  } finally {
    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("an explicit project wins over an inferred name in either scan order", async () => {
  const { buildProjectGroups } = await import("../src/session-groups.js");
  const { summarizeDay } = await import("../src/usage-summary.js");
  const root = normalizeProjectFolder(path.join(os.tmpdir(), "workspace"));
  const agent = "codex";
  const moved = { sid: "moved", agent, cwd: root + "-old", assignedProject: { name: "Editorial", root } };
  const stayed = { sid: "stayed", agent, cwd: root };
  for (const rows of [[stayed, moved], [moved, stayed], [{ ...moved, assignedProject: { name: "Editorial", root: root + "/a" } }]]) {
    const sess = new Map(rows.map(s => [s.sid, { ...s, ts: [10], text: "" }]));
    const fc = { agent, titles: [], days: new Map([["day", { sess, prompts: 1 }]]), msgs: [] };
    const usage = { meta: sess, files: new Map([["file", fc]]), titles: new Map(), delegatedOwnerOf: () => false, _resolveParentInfo: () => ({}) };
    const summary = summarizeDay(usage, "day");
    assert.deepEqual(buildProjectGroups(rows).map(g => [g.name, g.id]), [["Editorial", "Editorial"]]);
    assert.deepEqual(Object.keys(summary.proj), ["Editorial"]);
    assert.equal(summary.proj.Editorial.cwd, sess.get("moved").assignedProject.root);
    assert.equal(summary.list.find(s => s.sid === "moved").cwd, moved.cwd);
  }
});

test("daily folder suggestions omit registered descendants, hidden, remote and duplicate sessions", async () => {
  const { unregisteredJournalFolders, sidebarProjectKey } = await import("../src/project-folders.js");
  const root = path.join(os.homedir(), "workspace");
  const fresh = path.join(root, "new");
  const known = path.join(root, "known");
  const hidden = path.join(root, "hidden");
  assert.equal(sidebarProjectKey({ cwd: hidden + "/" }), sidebarProjectKey({ cwd: hidden }));
  const settings = { projectFolders: { alias: known }, ui: { sidebarProjects: {
    folders: [path.join(root, "manual")], details: { [sidebarProjectKey({ cwd: hidden + "/" })]: { hidden: "hidden" } },
  } } };
  const rows = [fresh, fresh, path.join(known,"sub"), hidden, path.join(root,"manual")].map(cwd => ({cwd}));
  rows.push({ cwd: path.join(known, "..notes") }, { cwd: "relative/folder" }, { cwd: "." });
  rows.push({cwd: root, remoteHost:"server"}, {cwd: root, childExecution:true});
  assert.deepEqual(unregisteredJournalFolders(settings, rows), [{ cwd: normalizeProjectFolder(fresh), name: "new" }]);
  const moved = { cwd: known, assignedProject: { root: fresh, name: "Editorial" } };
  for (const list of [[moved, ...rows], [...rows, moved]]) {
    assert.deepEqual(unregisteredJournalFolders(settings, list), [{ cwd: normalizeProjectFolder(fresh), name: "Editorial" }]);
  }
});

test("normalizeClientProjectFolders & registeredProjectRoot support sidebar/extra roots and reject temp paths", () => {
  const root = path.join(os.homedir(), "work");
  const appDir = path.join(root, "alpha");
  const subDir = path.join(appDir, "packages/ui");
  const normalized = normalizeClientProjectFolders([
    { cwd: appDir, name: "Alpha Alias", agent: "codex" },
    { cwd: `${appDir}/`, name: "", agent: "dsh" },
    { cwd: "/tmp/ad-temp-work", name: "temp", agent: "codex" },
    { cwd: os.homedir(), name: "home", agent: "opencode" },
    { cwd: "/Users/x/Documents/deepseek-harness/default-workspace", name: "default", agent: "dsh" },
  ], { checkExists: false });

  assert.equal(normalized.length, 1);
  assert.equal(normalized[0].name, "Alpha Alias");
  assert.equal(normalized[0].rawBaseName, "alpha");
  assert.deepEqual(normalized[0].agents, ["codex", "dsh"]);

  assert.equal(
    registeredProjectRoot({ ui: { sidebarProjects: { folders: [appDir] } } }, subDir),
    normalizeProjectFolder(appDir),
  );
  assert.equal(
    registeredProjectRoot({}, subDir, { extraRoots: [{ cwd: appDir }] }),
    normalizeProjectFolder(appDir),
  );
  assert.equal(isRestorableHiddenProject("path:/var/folders/xx/tmp", { hidden: "tmp" }), false);
  assert.equal(isRestorableHiddenProject(`path:${normalizeProjectFolder(appDir)}`, { hidden: "alpha" }), true);
});

test("AI client project discovery reads plaintext workspaces from Codex, DSH, Antigravity, OpenCode, T3 Code, and Cursor", async () => {
  const { DatabaseSync } = await import("node:sqlite");
  const { discoverCodexProjects } = await import("../src/drivers/codex.js");
  const { discoverDshProjects } = await import("../src/drivers/dsh.js");
  const { discoverAntigravityProjects } = await import("../src/adapters/antigravity-workspace.js");
  const { discoverOpenCodeProjects } = await import("../src/drivers/opencode.js");
  const { discoverT3CodeProjects } = await import("../src/drivers/t3code.js");
  const { discoverCursorProjects } = await import("../src/adapters/cursor-sessions.js");

  const homeDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-client-proj-home-"));
  const env = { HOME: homeDir, XDG_CONFIG_HOME: path.join(homeDir, "Library", "Application Support"), APPDATA: path.join(homeDir, "AppData", "Roaming") };
  try {
    // 1. Codex
    fs.mkdirSync(path.join(homeDir, ".codex"), { recursive: true });
    const codexDb = new DatabaseSync(path.join(homeDir, ".codex", ".codex-global-state.sqlite"));
    codexDb.exec("CREATE TABLE settings(key TEXT PRIMARY KEY, value TEXT)");
    codexDb.prepare("INSERT INTO settings VALUES(?,?)").run("local-projects", JSON.stringify({
      "local-seed": { id: "local-seed", name: "New project", rootPaths: ["/Users/x/Documents/New project"] },
      "proj-1": { id: "proj-1", name: "螺旋日志", rootPaths: ["/Users/x/claude/nautilus-spiral"] },
    }));
    codexDb.prepare("INSERT INTO settings VALUES(?,?)").run("project-order", JSON.stringify(["proj-1"]));
    codexDb.close();
    assert.deepEqual(await discoverCodexProjects({ homeDir, env: {} }), [
      { cwd: "/Users/x/claude/nautilus-spiral", name: "螺旋日志", agent: "codex" },
    ]);

    // 2. DeepSeek Harness
    fs.mkdirSync(path.join(homeDir, ".dsh", "storages"), { recursive: true });
    fs.writeFileSync(path.join(homeDir, ".dsh", "storages", "workspace.json"), JSON.stringify({
      global: { defaultWorkspaceId: "ws-default", workspaceIds: ["ws-default", "ws-real"] },
      tables: {
        workspaces: {
          "ws-default": { path: "/Users/x/Documents/deepseek-harness/default-workspace", title: "default-workspace" },
          "ws-real": { path: "/Users/x/claude/agent-deck", title: "agent-deck" },
        },
      },
    }));
    assert.deepEqual(await discoverDshProjects({ homeDir }), [
      { cwd: "/Users/x/claude/agent-deck", name: "agent-deck", agent: "dsh" },
    ]);

    // 3. Antigravity
    fs.mkdirSync(path.join(homeDir, ".gemini", "antigravity"), { recursive: true });
    const agyDb = new DatabaseSync(path.join(homeDir, ".gemini", "antigravity", "conversation_summaries.db"));
    agyDb.exec("CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, workspace_uris TEXT, project_id TEXT)");
    agyDb.prepare("INSERT INTO conversation_summaries VALUES(?,?,?)").run("c1", JSON.stringify(["file:///Users/x/claude/card-walk"]), "b8347b28-31c0-4cfb-b208-de033e4d30af");
    agyDb.prepare("INSERT INTO conversation_summaries VALUES(?,?,?)").run("c2", JSON.stringify(["file:///tmp/cli-temp"]), "default-cli-project");
    agyDb.prepare("INSERT INTO conversation_summaries VALUES(?,?,?)").run("c3", JSON.stringify(["file:///Users/x/foo"]), "outside-of-project");
    agyDb.close();
    assert.deepEqual(await discoverAntigravityProjects({ homeDir, platform: "darwin", env }), [
      { cwd: "/Users/x/claude/card-walk", name: "", agent: "antigravity" },
    ]);

    // 4. OpenCode
    fs.mkdirSync(path.join(homeDir, ".local", "share", "opencode"), { recursive: true });
    const ocDb = new DatabaseSync(path.join(homeDir, ".local", "share", "opencode", "opencode.db"));
    ocDb.exec("CREATE TABLE project(id TEXT PRIMARY KEY, worktree TEXT, name TEXT, time_archived INTEGER)");
    ocDb.prepare("INSERT INTO project VALUES(?,?,?,?)").run("1", "/Users/x/Documents/Default Project", null, null);
    ocDb.prepare("INSERT INTO project VALUES(?,?,?,?)").run("2", "/tmp/archived-tmp", null, 12345);
    ocDb.prepare("INSERT INTO project VALUES(?,?,?,?)").run("3", "/Users/x/claude/myblog", null, null);
    ocDb.close();
    assert.deepEqual(await discoverOpenCodeProjects({ homeDir }), [
      { cwd: "/Users/x/claude/myblog", name: "", agent: "opencode" },
    ]);

    // 5. T3 Code
    fs.mkdirSync(path.join(homeDir, ".t3", "userdata"), { recursive: true });
    const t3Db = new DatabaseSync(path.join(homeDir, ".t3", "userdata", "statev2.sqlite"));
    t3Db.exec("CREATE TABLE projection_projects(project_id TEXT PRIMARY KEY, title TEXT, workspace_root TEXT, deleted_at TEXT, archived_at TEXT)");
    t3Db.prepare("INSERT INTO projection_projects VALUES(?,?,?,?,?)").run("1", "Deleted", "/Users/x/deleted", "2026-01-01", null);
    t3Db.prepare("INSERT INTO projection_projects VALUES(?,?,?,?,?)").run("2", "ActiveRepo", "/Users/x/claude/outline-journal-app", null, null);
    t3Db.close();
    assert.deepEqual(await discoverT3CodeProjects({ homeDir, env: {} }), [
      { cwd: "/Users/x/claude/outline-journal-app", name: "ActiveRepo", agent: "t3code" },
    ]);

    // 6. Cursor
    const cursorGlobal = path.join(homeDir, "Library", "Application Support", "Cursor", "User", "globalStorage");
    fs.mkdirSync(cursorGlobal, { recursive: true });
    const cDb = new DatabaseSync(path.join(cursorGlobal, "state.vscdb"));
    cDb.exec("CREATE TABLE ItemTable(key TEXT PRIMARY KEY, value TEXT)");
    cDb.prepare("INSERT INTO ItemTable VALUES(?,?)").run("history.recentlyOpenedPathsList", JSON.stringify({
      entries: [
        { folderUri: "file:///Users/x/.cursor-tutor" },
        { folderUri: "file:///Users/x/Downloads/workbench" },
      ],
    }));
    cDb.close();
    assert.deepEqual(await discoverCursorProjects({ homeDir, platform: "darwin", env }), [
      { cwd: "/Users/x/Downloads/workbench", name: "", agent: "cursor" },
    ]);
  } finally {
    fs.rmSync(homeDir, { recursive: true, force: true });
  }
});

test("journal folder links group local sessions without changing execution paths", async () => {
  const { canLinkJournalFolder, journalFolderResolver, sessionProjectLabel, unregisteredJournalFolders } = await import("../src/project-folders.js");
  const { buildVisibleProjectRows } = await import("../src/session-groups.js");
  const base = path.join(os.homedir(), "link-fixture");
  const primary = normalizeProjectFolder(path.join(base, "primary"));
  const source = normalizeProjectFolder(path.join(base, "source"));
  const settings = { projectFolders: { Alpha: primary }, ui: { sidebarProjects: { journalLinks: [] } } };
  const link = { source, name: "Alpha", path: primary };
  const session = { agent: "codex", sid: "s", cwd: source + "/child", state: "run", lastAt: Date.now() };
  const before = structuredClone(session);
  assert.equal(canLinkJournalFolder(settings, link), true);
  settings.ui.sidebarProjects.journalLinks.push(link);
  assert.deepEqual(unregisteredJournalFolders(settings, [session]), []);
  assert.equal(sessionProjectLabel(settings, session), "Alpha");
  const { rows } = buildVisibleProjectRows([session], [session], { settings, clientProjects: [{ cwd: source }] });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].folder.cwd, primary);
  assert.deepEqual(rows[0].folder.sessions.map(s => s.sid), ["s"]);
  assert.deepEqual(session, before);
  assert.deepEqual(settings.projectFolders, { Alpha: primary });
  const resolve = journalFolderResolver(settings);
  assert.equal(resolve({ ...session, remoteHost: "other" }), null);
  assert.equal(resolve({ ...session, assignedProject: { root: primary, name: "Moved" } }), null);
  assert.equal(resolve({ cwd: source + "-other" }), null);
  for (const cwd of [primary, source, session.cwd, base]) {
    assert.equal(canLinkJournalFolder(settings, { ...link, source: cwd }), false);
  }
  settings.projectFolders.Alpha = primary + "-moved";
  assert.equal(journalFolderResolver(settings)(session), null);
  settings.projectFolders.Alpha = primary;
  settings.ui.sidebarProjects.journalLinks = [];
  assert.equal(unregisteredJournalFolders(settings, [session]).length, 1);
});

test("linked pending jobs keep the same project when the first session arrives", async () => {
  const { buildVisibleProjectRows } = await import("../src/session-groups.js");
  const source = normalizeProjectFolder(path.join(os.homedir(), "work", "secondary"));
  const primary = normalizeProjectFolder(path.join(os.homedir(), "work", "primary"));
  const settings = { projectFolders: { Alpha: primary }, ui: { sidebarProjects: { journalLinks: [{ source, path: primary, name: "Alpha" }] } } };
  const job = { id: "j", agent: "codex", cwd: source, state: "running" };
  for (const live of [[], [{ sid: "s", agent: "codex", cwd: source, state: "run" }]]) {
    if (live.length) job.sessionId = "s";
    const { rows } = buildVisibleProjectRows(live, [], { settings, jobs: { j: job } });
    assert.deepEqual(rows.map(r => r.folder.cwd), [primary]);
    assert.equal(rows[0].folder.sessions[0].cwd, source);
    assert.equal(job.cwd, source);
    assert.equal(job.assignedProject, undefined);
  }
});

test("journal group ordering validates associations once per pass and picks up changes", async () => {
  const { buildJournalOrdering } = await import("../src/journal-ordering.js");
  const source = normalizeProjectFolder(path.join(os.homedir(), "work", "secondary"));
  const primary = normalizeProjectFolder(path.join(os.homedir(), "work", "primary"));
  let reads = 0;
  const settings = { journalGroupByProject: true, get projectFolders() { reads++; return { Alpha: primary }; },
    ui: { sidebarProjects: { journalLinks: [{ source, path: primary, name: "Alpha" }] } } };
  const meta = new Map(Array.from({ length: 100 }, (_, i) => ["s" + i, { cwd: source }]));
  const order = () => buildJournalOrdering({ settings, meta, filePath: "today.md" });
  assert.equal(order().sessions.get("s0").project, "Alpha");
  assert.equal(reads, 1);
  settings.ui.sidebarProjects.journalLinks = [];
  assert.equal(order().sessions.get("s0").project, "secondary");
});

test("项目解析保留原目录、远端身份与同名根目录，隐藏和重绑使旧关联失效", async () => {
  const { sessionProjectResolver, sidebarProjectKey } = await import("../src/project-folders.js");
  const primary = normalizeProjectFolder(path.resolve("/work/primary"));
  const source = normalizeProjectFolder(path.resolve("/work/secondary"));
  const settings = { projectFolders: { Alpha: primary }, ui: { sidebarProjects: {
    journalLinks: [{ name: "Alpha", path: primary, source }], details: {},
  } } };
  const session = { cwd: source + "/src" };
  const resolve = sessionProjectResolver(settings);
  assert.deepEqual(resolve(session), {
    projectId: resolve({ cwd: primary }).projectId, projectName: "Alpha", dispatchRoot: primary,
    sourceCwd: session.cwd, matchedBy: "journal-link",
  });
  assert.notEqual(resolve({ cwd: source + "/src", remoteHost: "one" }).projectId,
    resolve({ cwd: source + "/src", remoteHost: "two" }).projectId);
  assert.notEqual(resolve({ cwd: primary + "-other/src" }).projectId, resolve({ cwd: primary + "-third/src" }).projectId);
  const key = sidebarProjectKey({ cwd: primary });
  settings.ui.sidebarProjects.details[key] = { hidden: true };
  assert.equal(sessionProjectResolver(settings)(session).projectName, "src");
  delete settings.ui.sidebarProjects.details[key];
  settings.projectFolders.Alpha += "-moved";
  assert.equal(sessionProjectResolver(settings)(session).projectName, "src");
});

test("关联、改名和解绑不会把自动派发改到来源目录，显式工作目录优先", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-dispatch-"));
  try {
    const [primary, source, moved] = ["primary", "secondary", "moved"].map(name => {
      const dir = path.join(tmp, name);
      fs.mkdirSync(dir);
      return normalizeProjectFolder(dir);
    });
    const settings = { projectFolders: { Alpha: primary }, ui: { sidebarProjects: { journalLinks: [] } } };
    const links = settings.ui.sidebarProjects.journalLinks;
    const check = (name, root) => {
      const task = { settings, blockText: `- TODO [[${name}]] work`, vaultPath: tmp };
      assert.equal(resolveDispatchFolder(task).folder, root);
      assert.equal(resolveDispatchFolder({ ...task, explicitCwd: source }).folder, source);
    };
    check("Alpha", primary);
    links.push({ name: "Alpha", source, path: primary });
    check("Alpha", primary);
    rememberProjectFolder(settings, "Renamed", primary);
    check("Renamed", primary);
    links.pop();
    check("Renamed", primary);
    rememberProjectFolder(settings, "Renamed", moved);
    check("Renamed", moved);
  } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
});

test("Windows backslash and lowercase drive-letter journalLinks match registered projects", async () => {
  const { canLinkJournalFolder, journalFolderResolver, sessionProjectResolver } = await import("../src/project-folders.js");
  const { buildVisibleProjectRows } = await import("../src/session-groups.js");
  const primary = "D:\\work\\primary";
  const source = "D:\\work\\secondary";
  const link = { source, path: "d:\\work\\primary\\", name: "Alpha" };
  const settings = {
    projectFolders: { Alpha: primary },
    ui: { sidebarProjects: { journalLinks: [link] } },
  };
  const session = { sid: "s-win-link", cwd: "d:\\work\\secondary\\src", agent: "codex", state: "run", lastAt: Date.now() };
  assert.equal(canLinkJournalFolder(settings, link), true);
  assert.equal(journalFolderResolver(settings)(session)?.path, "D:/work/primary");
  const resolved = sessionProjectResolver(settings)(session);
  assert.equal(resolved.projectName, "Alpha");
  assert.equal(resolved.dispatchRoot, "D:/work/primary");
  assert.equal(resolved.matchedBy, "journal-link");
  const sessions = [
    { sid: "s-win-primary", cwd: primary, agent: "codex", state: "run", lastAt: Date.now() },
    session,
  ];
  const { rows } = buildVisibleProjectRows(sessions, [], { settings });
  const alphaRow = rows.find((row) => row.folder.name === "Alpha");
  assert.ok(alphaRow, "Alpha project row should exist");
  assert.equal(alphaRow.folder.sessions.length, 2);
});

test("sidebar detail and order helpers normalize Windows drive casing and migrate legacy keys", async () => {
  const {
    canonicalSidebarProjectKey,
    canLinkJournalFolder,
    patchSidebarProjectDetail,
    readSidebarProjectDetail,
  } = await import("../src/project-folders.js");
  const { buildVisibleProjectRows } = await import("../src/session-groups.js");

  assert.equal(canonicalSidebarProjectKey("path:D:\\work\\Primary\\"), "path:d:/work/primary");
  const legacyKey = "path:D:\\work\\Primary";
  const details = { [legacyKey]: { hidden: "Alpha", remark: "kept" } };
  assert.equal(readSidebarProjectDetail("path:d:/work/primary", { cwd: "d:/work/primary" }, details)?.remark, "kept");
  assert.equal(
    canLinkJournalFolder(
      { projectFolders: { Alpha: "d:/work/primary" }, ui: { sidebarProjects: { details } } },
      { name: "Alpha", path: "D:\\work\\primary", source: "D:\\work\\secondary" },
    ),
    false,
    "legacy-cased hidden detail must suspend journal link",
  );

  patchSidebarProjectDetail(details, "path:d:/work/primary", { cwd: "d:/work/primary" }, (prev) => {
    delete prev.hidden;
    return prev;
  });
  assert.equal(Object.hasOwn(details, legacyKey), false, "legacy alias key migrated");
  assert.deepEqual(details["path:d:/work/primary"], { remark: "kept" });

  const now = Date.now();
  const dirA = "D:\\work\\alpha";
  const dirB = "D:\\work\\beta";
  const { rows } = buildVisibleProjectRows(
    [
      { sid: "wa", agent: "codex", cwd: dirA, state: "idle", lastAt: now - 5000 },
      { sid: "wb", agent: "codex", cwd: dirB, state: "idle", lastAt: now - 100 },
    ],
    [],
    {
      settings: {
        projectFolders: { Alpha: dirA },
        ui: { sidebarProjects: { details: {}, order: { 7: ["path:D:\\work\\alpha"] } } },
      },
    },
  );
  const ids = rows.map((r) => r.folder.name);
  assert.ok(ids.includes("Alpha") && ids.includes("beta"));
  assert.ok(ids.indexOf("Alpha") < ids.indexOf("beta"), "Windows uppercase/backslash order key keeps Alpha ahead");
});

test("buildProjectFolderTree normalizes tilde projectFolders and drops bare drive roots", async () => {
  const { buildProjectFolderTree } = await import("../src/session-groups.js");
  const expanded = path.join(os.homedir(), "Projects", "DemoApp");
  const rows = buildProjectFolderTree(
    [{ sid: "s-demo", agent: "codex", cwd: expanded, state: "idle", lastAt: Date.now() }],
    [],
    { projectFolders: { DemoApp: "~/Projects/DemoApp", BadDrive: "C:\\" } },
  );
  const demoRows = rows.filter((r) => r.name === "DemoApp");
  assert.equal(demoRows.length, 1, "tilde and expanded home paths must merge into one row");
  assert.equal(demoRows[0].registered, true);
  assert.equal(rows.some((r) => r.name === "BadDrive"), false, "bare drive root must be dropped");
});

test("generic and Cursor git worktrees auto-attribute to main repo without merging submodules", async () => {
  const {
    clearWorktreeRootCache,
    extractWorktreeRepoHint,
    normalizeProjectRoot,
    projectName,
    resolveGitWorktreeMainRoot,
  } = await import("../src/session-paths.js");
  const { registeredProjectRoot, sessionProjectResolver, unregisteredJournalFolders } = await import("../src/project-folders.js");
  const { buildVisibleProjectRows } = await import("../src/session-groups.js");

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wt-attr-"));
  try {
    const mainRepo = path.join(tmpBase, "demo-project");
    const wtDir = path.join(tmpBase, ".cursor", "worktrees", "demo-project", "ab-cd");
    const wtSub = path.join(wtDir, "packages", "ui");
    const relWtDir = path.join(tmpBase, "rel-wt");
    const commondirWt = path.join(tmpBase, "common-wt");
    const customGitDir = path.join(tmpBase, "custom-meta", "worktrees", "wt-common");
    const submodDir = path.join(tmpBase, "demo-project", "vendor", "submod");

    fs.mkdirSync(path.join(mainRepo, ".git", "worktrees", "ab-cd"), { recursive: true });
    fs.mkdirSync(path.join(mainRepo, ".git", "worktrees", "rel-wt"), { recursive: true });
    fs.mkdirSync(wtSub, { recursive: true });
    fs.mkdirSync(relWtDir, { recursive: true });
    fs.mkdirSync(commondirWt, { recursive: true });
    fs.mkdirSync(customGitDir, { recursive: true });
    fs.mkdirSync(path.join(mainRepo, ".git", "modules", "submod"), { recursive: true });
    fs.mkdirSync(submodDir, { recursive: true });

    fs.writeFileSync(path.join(wtDir, ".git"), `gitdir: ${path.join(mainRepo, ".git", "worktrees", "ab-cd")}\n`);
    const relGitDir = path.relative(relWtDir, path.join(mainRepo, ".git", "worktrees", "rel-wt"));
    fs.writeFileSync(path.join(relWtDir, ".git"), `gitdir: ${relGitDir}\n`);
    fs.writeFileSync(path.join(commondirWt, ".git"), `gitdir: ${customGitDir}\n`);
    fs.writeFileSync(path.join(customGitDir, "commondir"), path.relative(customGitDir, path.join(mainRepo, ".git")) + "\n");
    fs.writeFileSync(path.join(submodDir, ".git"), `gitdir: ${path.join(mainRepo, ".git", "modules", "submod")}\n`);

    clearWorktreeRootCache();
    const normMain = mainRepo.replace(/\\/g, "/");

    assert.equal(resolveGitWorktreeMainRoot(wtDir), normMain);
    assert.equal(resolveGitWorktreeMainRoot(wtSub), normMain);
    assert.equal(resolveGitWorktreeMainRoot(relWtDir), normMain);
    assert.equal(resolveGitWorktreeMainRoot(commondirWt), normMain);
    assert.equal(resolveGitWorktreeMainRoot(submodDir), "", "git submodule must never merge into parent repo");
    assert.equal(resolveGitWorktreeMainRoot(mainRepo), "");

    assert.equal(normalizeProjectRoot(wtDir), normMain, "short worktree slug ab-cd resolves to main repo before isScratchCwd");
    assert.equal(normalizeProjectRoot(wtSub), normMain);
    assert.equal(projectName(wtSub), "demo-project");

    const settings = { projectFolders: { "demo-project": mainRepo }, ui: { sidebarProjects: { details: {}, folders: [] } } };
    assert.equal(registeredProjectRoot(settings, wtSub), normMain);

    const resolve = sessionProjectResolver(settings);
    const liveRes = resolve({ cwd: wtSub });
    assert.equal(liveRes.projectName, "demo-project");
    assert.equal(liveRes.dispatchRoot, normMain);
    assert.equal(liveRes.sourceCwd, wtSub, "sourceCwd stays untouched");

    // Deleted Cursor/Codex worktree fallback (unique match vs ambiguous match)
    const deletedCursor = path.join(tmpBase, ".cursor", "worktrees", "demo-project", "xyz99");
    const deletedCodex = path.join(tmpBase, ".codex", "worktrees", "abc123", "demo-project");
    assert.equal(extractWorktreeRepoHint(deletedCursor), "demo-project");
    assert.equal(extractWorktreeRepoHint(deletedCodex), "demo-project");
    assert.equal(projectName(deletedCursor), "demo-project");

    const delRes = resolve({ cwd: deletedCursor });
    assert.equal(delRes.matchedBy, "worktree");
    assert.equal(delRes.projectName, "demo-project");
    assert.equal(delRes.dispatchRoot, normMain);
    assert.equal(delRes.sourceCwd, deletedCursor);

    const codexRes = resolve({ cwd: deletedCodex });
    assert.equal(codexRes.matchedBy, "worktree");
    assert.equal(codexRes.projectName, "demo-project");

    // Duplicate distinct roots with same name must not guess
    const otherRepo = path.join(tmpBase, "other", "demo-project");
    const ambResolve = sessionProjectResolver(
      { projectFolders: { Alpha: mainRepo, Beta: otherRepo } },
      [{ cwd: mainRepo, name: "demo-project" }, { cwd: otherRepo, name: "demo-project" }],
    );
    const ambRes = ambResolve({ cwd: deletedCursor });
    assert.notEqual(ambRes.matchedBy, "worktree", "ambiguous worktree hint must not guess between two distinct roots");

    // Same root registered in both projectFolders and clientProjects counts as 1 unique root
    const dedupResolve = sessionProjectResolver(
      { projectFolders: { "demo-project": mainRepo } },
      [{ cwd: mainRepo, name: "demo-project" }],
    );
    assert.equal(dedupResolve({ cwd: deletedCursor }).matchedBy, "worktree");

    // unregisteredJournalFolders sees worktree as already belonging to registered demo-project
    assert.deepEqual(unregisteredJournalFolders(settings, [{ cwd: wtSub, agent: "cursor" }]), []);

    // buildVisibleProjectRows merges parallel worktree sessions into one row even with excludeTempFolders & clientProjects
    const { rows } = buildVisibleProjectRows(
      [
        { sid: "s-main", agent: "cursor", cwd: mainRepo, state: "running", lastAt: Date.now() },
        { sid: "s-wt", agent: "cursor", cwd: wtSub, state: "running", lastAt: Date.now() },
      ],
      [],
      {
        settings,
        excludeTempFolders: true,
        clientProjects: [{ cwd: mainRepo, name: "demo-project" }],
      },
    );
    const appRows = rows.filter((r) => r.folder.name === "demo-project");
    assert.equal(appRows.length, 1);
    assert.equal(appRows[0].folder.sessions.length, 2);
  } finally {
    clearWorktreeRootCache();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
