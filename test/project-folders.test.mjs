// Consolidated test suite: project-folders.test.mjs

// --- merged from project-folders.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { pathKey } = await import('../src/infra/platform.js');
const { stripWinLongPrefix, isTempPath,
  normalizeProjectFolder, sameFolder, projectFolderEntries, projectKey,
  projectNameForFolder, rememberProjectFolder, resolveProjectForTask, resolveDispatchFolder,
  projectCandidatesFromTask, recentProjectFolders, suggestProjectForTask,
  registeredProjectRoot, normalizeClientProjectFolders, isRestorableHiddenProject,
  hygieneProjectRegistry, patchSidebarProjectDetail, resolveProjectNote, sidebarProjectKey, uniqueProjectLabelForFolder } = await import('../src/projects/folders.js');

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
  assert.equal(pathKey('/private/tmp/ad-dead-tombstone/', 'win32'), '/private/tmp/ad-dead-tombstone');
  assert.equal(pathKey('/Users/Alice/Repo/', 'win32'), '/Users/Alice/Repo');

  // Unified project registry hygiene, empty-detail cleanup & bound notePath precedence
  {
    const rootDir = process.platform === 'win32' ? 'C:/Users/example/work/ad-hyg' : '/Users/example/work/ad-hyg';
    const dirProj = normalizeProjectFolder(path.posix.join(rootDir, 'demo-proj'));
    const dirManual = normalizeProjectFolder(path.posix.join(rootDir, 'manual-proj'));
    const dirHidden = normalizeProjectFolder(path.posix.join(rootDir, 'hidden-proj'));
    const dirDup = normalizeProjectFolder(path.posix.join(rootDir, 'dup-proj'));
    const keyProj = sidebarProjectKey({ cwd: dirProj });
    const keyManual = sidebarProjectKey({ cwd: dirManual });
    const keyHidden = sidebarProjectKey({ cwd: dirHidden });
    const settings = {
      projectFolders: {
        'demo-proj': dirProj,
        'dup-a': dirDup,
        'dup-b': dirDup + '/',
      },
      ui: {
        sidebarProjects: {
          version: 2,
          folders: [dirProj, dirManual, dirHidden],
          details: {
            [keyHidden]: { hidden: 'hidden-proj' },
            [keyManual]: { priority: '' },
            'path:/private/tmp/ad-dead-tombstone': { hidden: 'ad-dead-tombstone' },
            'path:/private/var/folders/xx/yy/T/ad-relay-e2e-123/wt': { hidden: 'wt' },
            'path:C:\\Users\\alice\\AppData\\Local\\Temp\\ad-win-tmp': { hidden: 'ad-win-tmp' },
          },
          order: { 7: [keyProj, `${keyProj}/`] },
        },
      },
    };
    const first = hygieneProjectRegistry(settings);
    assert.equal(first.changed, true);
    assert.equal(first.promoted, 1);
    assert.equal(first.prunedTombstones, 3);
    assert.equal(first.prunedEmptyDetails, 1);
    assert.equal(settings.ui.sidebarProjects.version, 3);
    assert.deepEqual(settings.ui.sidebarProjects.folders, []);
    assert.equal(settings.projectFolders['manual-proj'], dirManual);
    assert.equal(Object.values(settings.projectFolders).filter((p) => p === dirDup).length, 1);
    assert.equal(Boolean(settings.ui.sidebarProjects.details[keyHidden]?.hidden), true, 'non-temp hidden project stays hidden');
    assert.equal(settings.ui.sidebarProjects.details['path:/private/tmp/ad-dead-tombstone'], undefined);
    assert.equal(settings.ui.sidebarProjects.details['path:c:/users/alice/appdata/local/temp/ad-win-tmp'], undefined);
    assert.equal(settings.ui.sidebarProjects.details[keyManual], undefined);
    assert.equal(settings.ui.sidebarProjects.order[7].length, 1);
    assert.equal(hygieneProjectRegistry(settings).changed, false, 'hygieneProjectRegistry is idempotent');

    const det = {};
    patchSidebarProjectDetail(det, sidebarProjectKey({ cwd: dirProj }), { cwd: dirProj }, { priority: '' });
    assert.deepEqual(det, {}, 'patchSidebarProjectDetail removes empty detail objects');

    const boundNote = { path: 'Agent Deck.md', extension: 'md' };
    const slugNote = { path: 'agent-deck.md', extension: 'md' };
    const fakeApp = {
      vault: { getAbstractFileByPath: (p) => (p === 'Agent Deck.md' ? boundNote : p === 'agent-deck.md' ? slugNote : null) },
      metadataCache: {
        getFirstLinkpathDest: (name) => (name === 'agent-deck' ? slugNote : name === 'Agent Deck' ? boundNote : null),
        getFileCache: () => ({ frontmatter: {} }),
      },
    };
    const noteSettings = {
      projectFolders: { 'agent-deck': dirProj },
      ui: { sidebarProjects: { details: { [sidebarProjectKey({ cwd: dirProj })]: { notePath: 'Agent Deck.md' } } } },
    };
    assert.equal(resolveProjectNote(fakeApp, noteSettings, { cwd: dirProj, project: 'agent-deck' })?.path, 'Agent Deck.md');

    const collisionFolders = {
      app: '/a/app',
      'app (b)': '/b/app',
      'app (c)': '/c/app',
    };
    assert.equal(uniqueProjectLabelForFolder(collisionFolders, '/b/app'), 'app-2');
    assert.equal(uniqueProjectLabelForFolder(collisionFolders, '/d/app'), 'app (d)');
  }

  console.log('PASS project folders: normalize, register, rename, link/path/title resolution, dispatch folder precedence');
} finally {
  fs.rmSync(dirA, { recursive: true, force: true });
  fs.rmSync(dirB, { recursive: true, force: true });
}
});

test("moved session uses assigned project while retaining its launch directory", async () => {
  const { sessionProjectRoot, sessionProjectLabel } = await import("../src/projects/folders.js");
  const { buildProjectGroups } = await import("../src/projects/session-groups.js");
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
  const { buildProjectGroups } = await import("../src/projects/session-groups.js");
  const { summarizeDay } = await import("../src/tracking/usage-summary.js");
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
  const { unregisteredJournalFolders, sidebarProjectKey } = await import("../src/projects/folders.js");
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
  const { canLinkJournalFolder, journalFolderResolver, sessionProjectLabel, unregisteredJournalFolders } = await import("../src/projects/folders.js");
  const { buildVisibleProjectRows } = await import("../src/projects/session-groups.js");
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
  const { buildVisibleProjectRows } = await import("../src/projects/session-groups.js");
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
  const { buildJournalOrdering } = await import("../src/journal/ordering.js");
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
  const { sessionProjectResolver, sidebarProjectKey } = await import("../src/projects/folders.js");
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
  const { canLinkJournalFolder, journalFolderResolver, sessionProjectResolver } = await import("../src/projects/folders.js");
  const { buildVisibleProjectRows } = await import("../src/projects/session-groups.js");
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
  } = await import("../src/projects/folders.js");
  const { buildVisibleProjectRows } = await import("../src/projects/session-groups.js");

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
  const { buildProjectFolderTree } = await import("../src/projects/session-groups.js");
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
    isScratchCwd,
    normalizeProjectRoot,
    projectName,
    resolveGitWorktreeMainRoot,
  } = await import("../src/host/session-paths.js");
  const { registeredProjectRoot, sessionProjectResolver, unregisteredJournalFolders } = await import("../src/projects/folders.js");
  const { buildVisibleProjectRows } = await import("../src/projects/session-groups.js");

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

    // Live bare-mirror worktree (e.g. pr-review-daemon checking out from mirrors/<owner>__<repo>.git)
    const bareMirror = path.join(tmpBase, "mirrors", "MatsuriMW__demo-project.git");
    const bareWtGitDir = path.join(bareMirror, "worktrees", "MatsuriMW__demo-project-pr44-3f336c39-bfc7ed");
    const bareWt = path.join(tmpBase, ".local", "state", "pr-review-daemon", "worktrees", "MatsuriMW__demo-project-pr44-3f336c39-bfc7ed");
    fs.mkdirSync(bareWtGitDir, { recursive: true });
    fs.mkdirSync(bareWt, { recursive: true });
    fs.writeFileSync(path.join(bareMirror, "config"), '[remote "origin"]\n\turl = https://github.com/MatsuriMW/demo-project.git\n');
    fs.writeFileSync(path.join(bareWtGitDir, "commondir"), "../..\n");
    fs.writeFileSync(path.join(bareWt, ".git"), `gitdir: ${bareWtGitDir}\n`);

    clearWorktreeRootCache();
    assert.equal(resolveGitWorktreeMainRoot(bareWt), "", "bare .git mirror must never be returned as dispatchable main root");
    assert.equal(extractWorktreeRepoHint(bareWt), "demo-project");
    const bareRes = resolve({ cwd: bareWt });
    assert.equal(bareRes.matchedBy, "worktree");
    assert.equal(bareRes.projectName, "demo-project");
    assert.equal(bareRes.dispatchRoot, normMain);
    assert.equal(bareRes.sourceCwd, bareWt);

    // Bare mirror whose directory name lacks __ but remote "origin" URL names the repo
    const customMirror = path.join(tmpBase, "mirrors", "custom-mirror.git");
    const customMirrorWtGitDir = path.join(customMirror, "worktrees", "review-slot-1");
    const customMirrorWt = path.join(tmpBase, ".local", "state", "pr-review-daemon", "worktrees", "review-slot-1");
    fs.mkdirSync(customMirrorWtGitDir, { recursive: true });
    fs.mkdirSync(customMirrorWt, { recursive: true });
    fs.writeFileSync(path.join(customMirror, "config"), '[remote "origin"]\n\turl = git@github.com:MatsuriMW/demo-project.git\n');
    fs.writeFileSync(path.join(customMirrorWtGitDir, "commondir"), "../..\n");
    fs.writeFileSync(path.join(customMirrorWt, ".git"), `gitdir: ${customMirrorWtGitDir}\n`);

    clearWorktreeRootCache();
    assert.equal(resolveGitWorktreeMainRoot(customMirrorWt), "");
    assert.equal(extractWorktreeRepoHint(customMirrorWt), "demo-project");
    assert.equal(resolve({ cwd: customMirrorWt }).projectName, "demo-project");

    // Deleted ephemeral daemon worktree fallback (unique match vs unregistered vs ambiguous)
    const deletedDaemonWt = path.join(tmpBase, ".local", "state", "pr-review-daemon", "worktrees", "MatsuriMW__demo-project-pr44-3f336c39-bfc7ed");
    fs.rmSync(bareWt, { recursive: true, force: true });
    clearWorktreeRootCache();
    assert.equal(extractWorktreeRepoHint(deletedDaemonWt), "demo-project");
    assert.equal(projectName(deletedDaemonWt), "demo-project");
    assert.equal(isScratchCwd(deletedDaemonWt), true);
    assert.equal(normalizeProjectRoot(deletedDaemonWt), "");

    const delDaemonRes = resolve({ cwd: deletedDaemonWt });
    assert.equal(delDaemonRes.matchedBy, "worktree");
    assert.equal(delDaemonRes.projectName, "demo-project");
    assert.equal(delDaemonRes.dispatchRoot, normMain);
    assert.equal(delDaemonRes.sourceCwd, deletedDaemonWt);

    const emptySettings = { projectFolders: {}, ui: { sidebarProjects: { details: {}, folders: [] } } };
    const unregRes = sessionProjectResolver(emptySettings)({ cwd: deletedDaemonWt });
    assert.equal(unregRes.projectName, "");
    assert.equal(unregRes.dispatchRoot, "");
    assert.deepEqual(unregisteredJournalFolders(emptySettings, [{ cwd: deletedDaemonWt, agent: "antigravity" }]), []);
    const { rows: unregRows } = buildVisibleProjectRows(
      [{ sid: "s-pr", agent: "antigravity", cwd: deletedDaemonWt, state: "quiet", lastAt: Date.now() }],
      [],
      { settings: emptySettings, excludeTempFolders: true },
    );
    assert.equal(
      unregRows.some((r) => /MatsuriMW__|demo-project/i.test(r.folder.name)),
      false,
      "unregistered deleted daemon worktree must not create a ghost project row",
    );

    const ambDaemonRes = ambResolve({ cwd: deletedDaemonWt });
    assert.equal(ambDaemonRes.projectName, "");
    assert.equal(ambDaemonRes.dispatchRoot, "");

    // False-positive protection: ordinary non-worktree directory with __ and PR suffix
    const ordinaryDir = "/Users/x/work/owner__my-app-pr12-abcdef12";
    assert.equal(isScratchCwd(ordinaryDir), false);
    assert.equal(extractWorktreeRepoHint(ordinaryDir), "");

    // Windows-style ephemeral daemon worktree path
    const winDaemonWt = "C:\\Users\\alice\\.local\\state\\pr-review-daemon\\worktrees\\MatsuriMW__demo-project-pr44-3f336c39-bfc7ed";
    assert.equal(extractWorktreeRepoHint(winDaemonWt), "demo-project");
    assert.equal(isScratchCwd(winDaemonWt), true);
  } finally {
    clearWorktreeRootCache();
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

}

// --- merged from project-route.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { planProjectRoute } = await import('../src/projects/route.js');

function fixture(t) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), "ad-route-"));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const cwd = path.join(base, "repo with spaces"), vaultPath = path.join(base, "vault");
  const notePath = "项目/笔记.md", target = path.join(vaultPath, notePath);
  const rules = path.join(cwd, "AGENTS.md"), link = path.join(cwd, "AGENTS.local.md");
  fs.mkdirSync(cwd);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, "# First");
  const plan = opts => planProjectRoute({ cwd, vaultPath, notePath, ...opts });
  return { cwd, vaultPath, target, rules, link, plan };
}

test("route follows a replaced note, preserves existing instructions and removes only its own block", t => {
  const { target, rules, link, plan } = fixture(t);
  const original = "\uFEFF# Rules\r\nKeep this";
  fs.writeFileSync(rules, original);
  const preview = plan();
  assert.equal(preview.remove, false);
  assert.equal(fs.existsSync(link), false);
  try { preview.apply(); } catch (e) {
    if (process.platform !== "win32" || e.code !== "EPERM") throw e;
    assert.equal(fs.existsSync(link), false);
    assert.equal(fs.readFileSync(rules, "utf8"), original);
    return;
  }
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  assert.equal(fs.readFileSync(link, "utf8"), "# First");
  fs.writeFileSync(target + ".next", "# Second");
  fs.renameSync(target + ".next", target);
  assert.equal(fs.readFileSync(link, "utf8"), "# Second");
  assert.ok(fs.readFileSync(rules, "utf8").startsWith(original));
  assert.match(fs.readFileSync(rules, "utf8"), /AGENTS\.local\.md/);
  fs.appendFileSync(rules, "\r\nNew user rules");
  const undo = plan({ notePath: "other.md" });
  assert.equal(undo.remove, true);
  undo.apply();
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.readFileSync(rules, "utf8"), original + "\r\nNew user rules");
  assert.equal(fs.readFileSync(target, "utf8"), "# Second");
});

test("route refuses private, excluded, escaped or changed targets even after preview", t => {
  const { rules, link, target, plan } = fixture(t);
  assert.throws(() => plan({ notePath: "../outside.md" }));
  assert.throws(() => plan({ excludedDirs: ["项目"] }));
  const preview = plan();
  fs.writeFileSync(target, "---\nprivate: true\n---\nsecret");
  assert.throws(() => preview.apply());
  assert.throws(() => plan());
  assert.equal(fs.existsSync(rules), false);
  assert.equal(fs.existsSync(link), false);
});

test("route never clobbers collisions or changed instructions", t => {
  const { rules, link, cwd, plan } = fixture(t);
  const preview = plan();
  fs.writeFileSync(rules, "manual");
  assert.throws(() => preview.apply());
  assert.equal(fs.readFileSync(rules, "utf8"), "manual");
  fs.writeFileSync(link, "mine");
  assert.throws(() => plan());
  assert.equal(fs.readFileSync(link, "utf8"), "mine");
  fs.unlinkSync(link);
  fs.writeFileSync(path.join(cwd, "AGENTS.override.md"), "override");
  assert.throws(() => plan());
});

test("route refuses symlink rules and altered links, allows cleanup after a note is moved", t => {
  const { rules, link, target, plan } = fixture(t);
  try { fs.symlinkSync(target, rules, "file"); } catch (e) {
    if (process.platform === "win32" && e.code === "EPERM") return;
    throw e;
  }
  assert.throws(() => plan());
  fs.unlinkSync(rules);
  plan().apply();
  const existing = fs.readFileSync(rules, "utf8"), dest = fs.readlinkSync(link);
  fs.unlinkSync(link);
  fs.symlinkSync(rules, link, "file");
  assert.throws(() => plan());
  assert.equal(fs.readFileSync(rules, "utf8"), existing);
  fs.unlinkSync(link);
  fs.symlinkSync(dest, link, "file");
  fs.renameSync(target, target + ".moved");
  plan({ notePath: "" }).apply();
  assert.equal(fs.lstatSync(link, { throwIfNoEntry: false }), undefined);
  assert.equal(fs.existsSync(rules), false);
});

test("an empty pre-existing rules file survives removal and hand edits prevent deletion", t => {
  const { rules, link, plan } = fixture(t);
  fs.writeFileSync(rules, "");
  try { plan().apply(); } catch (e) {
    if (process.platform === "win32" && e.code === "EPERM") return;
    throw e;
  }
  const managed = fs.readFileSync(rules, "utf8");
  fs.writeFileSync(rules, managed.replace("read-only", "edited"));
  assert.throws(() => plan());
  assert.ok(fs.lstatSync(link).isSymbolicLink());
  fs.writeFileSync(rules, managed);
  plan().apply();
  assert.equal(fs.readFileSync(rules, "utf8"), "");
});

test("do not shadow existing Harness fallback instructions", t => {
  const { cwd, plan } = fixture(t);
  for (const name of ["CLAUDE.md", "CLAUDE.local.md"]) {
    const file = path.join(cwd, name);
    fs.writeFileSync(file, "keep");
    assert.throws(() => plan());
    fs.unlinkSync(file);
  }
});

test("binding can opt out of injection while keeping the project note", async t => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { ConfirmDialogModal } = await loadPluginBundle('export { ConfirmDialogModal } from "./src/ui/modals/confirm-dialog.js";');
  const { plan, rules, link } = fixture(t);
  const buttons = [];
  const el = {
    addClass() {}, empty() {}, createSpan() {}, createDiv() { return this; },
    createEl(tag) {
      if (tag === "label") return this;
      const input = {};
      if (tag === "button") buttons.push(input);
      return input;
    },
  };
  const preview = plan();
  let bound = false;
  const modal = new ConfirmDialogModal({}, { checkedLabel: "Auto" }, (ok, inject) => {
    if (!ok) return;
    bound = true;
    if (inject) preview.apply();
  });
  modal.contentEl = el;
  modal.close = () => modal.onClose();
  modal.onOpen();
  assert.equal(modal.checkbox.checked, true);
  modal.checkbox.checked = false;
  buttons[1].onclick();
  assert.equal(bound, true);
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.existsSync(rules), false);

  buttons.length = 0;
  const optOutDefault = new ConfirmDialogModal({}, { checkedLabel: "Auto", defaultChecked: false });
  optOutDefault.contentEl = el;
  optOutDefault.onOpen();
  assert.equal(optOutDefault.checkbox.checked, false);
});

test("route removes formatted AGENTS.md block, guards edited text with ROUTE_CONFLICT, and localizes missing dirs", t => {
  const { cwd, vaultPath, rules, link, plan } = fixture(t);
  assert.throws(() => planProjectRoute({ cwd: path.join(cwd, "missing"), vaultPath, notePath: "项目/笔记.md" }), (err) => !/ENOENT/.test(err.message));

  fs.writeFileSync(rules, "# Existing\n");
  try { plan().apply(); } catch (e) {
    if (process.platform === "win32" && e.code === "EPERM") return;
    throw e;
  }
  const managed = fs.readFileSync(rules, "utf8");
  // Simulate Markdown formatter collapsing all blank lines before marker and trimming trailing newline
  const formatted = managed.replace(/\n+<!-- agent-deck-project:/, "\n<!-- agent-deck-project:").trimEnd();
  fs.writeFileSync(rules, formatted + "\n# After");
  plan().apply();
  assert.equal(fs.existsSync(link), false);
  assert.equal(fs.readFileSync(rules, "utf8"), "# Existing\n# After");

  // Re-apply and verify edited prompt text throws ROUTE_CONFLICT
  fs.writeFileSync(rules, "# Existing\n");
  plan().apply();
  fs.writeFileSync(rules, fs.readFileSync(rules, "utf8").replace("read-only", "tampered"));
  assert.throws(() => plan(), (err) => err.code === "ROUTE_CONFLICT");
});

}

// --- merged from project-rules.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { test } = await import('node:test');
const { createFakeElement, loadPluginBundle } = await import('./helpers/load-plugin.mjs');

const {
  ProjectMetaModal,
  applyStructuredRuleEdits,
  canPickNativeFile,
  countProjectRefs,
  createProjectRuleFile,
  invalidateProjectRuleCache,
  normalizeProjectRefs,
  parseProjectRuleMarkdown,
  pickNativeFile,
  readProjectRuleSnapshot,
  resolveEffectiveProjectMeta,
  resolveProjectRuleFiles,
  setLanguage,
  writeProjectRuleFile,
} = await loadPluginBundle(`
  export * from "./src/projects/rules.js";
  export * from "./src/ui/modals/project-rules-modal.js";
  export * from "./src/ui/modals/vault-pickers.js";
  export { canPickNativeFile, pickNativeFile } from "./src/projects/folders.js";
  export { setLanguage } from "./src/i18n.js";
`);
setLanguage("en");

function element(tag = "div", opts = {}) {
  const el = createFakeElement(tag, opts);
  el.createEl = (childTag, o = {}) => el.appendChild(element(childTag, o));
  el.createDiv = (o = {}) => el.createEl("div", o);
  el.createSpan = (o = {}) => el.createEl("span", o);
  el.appendChild = (child) => {
    child.parent = el;
    el.children.push(child);
    return child;
  };
  el.empty = () => {
    for (const c of el.children) c.parent = null;
    el.children.length = 0;
    el.textContent = "";
  };
  return el;
}

function makeTempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "ad-projrules-"));
}

test("resolveProjectRuleFiles detects AGENTS.md/CLAUDE.md and deduplicates symlinks", () => {
  const dir = makeTempDir();
  try {
    const empty = resolveProjectRuleFiles(dir);
    assert.equal(empty.hasLocalDir, true);
    assert.deepEqual(empty.files, []);
    assert.equal(empty.activeFile, "");

    fs.writeFileSync(path.join(dir, "CLAUDE.md"), "# Claude Only\n");
    const claudeOnly = resolveProjectRuleFiles(dir);
    assert.equal(claudeOnly.activeFile, "CLAUDE.md");

    // Symlinked AGENTS.md -> CLAUDE.md deduplicates to one target
    fs.symlinkSync(path.join(dir, "CLAUDE.md"), path.join(dir, "AGENTS.md"));
    const linked = resolveProjectRuleFiles(dir);
    assert.equal(linked.files.length, 1);
    assert.equal(linked.activeFile, "AGENTS.md");

    // Independent AGENTS.md + CLAUDE.md exposes both and honors preferredFile
    fs.unlinkSync(path.join(dir, "AGENTS.md"));
    fs.writeFileSync(path.join(dir, "AGENTS.md"), "# Agents\n");
    const both = resolveProjectRuleFiles(dir, { preferredFile: "CLAUDE.md" });
    assert.deepEqual(both.files.map((f) => f.name), ["AGENTS.md", "CLAUDE.md"]);
    assert.equal(both.activeFile, "CLAUDE.md");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("parseProjectRuleMarkdown extracts Goals/Non-Goals, skips code fences & route blocks, and computes fallback summary", () => {
  const md = [
    "# Demo Repo",
    "",
    "```markdown",
    "## Goals",
    "- Ignored inside code block",
    "```",
    "",
    "## 项目目标（Goals）",
    "- **Markdown** stays canonical",
    "- Fast tests",
    "",
    "## 非目标（Non-Goals）",
    "- No UI frameworks",
    "",
    "## Architecture",
    "- Kept untouched",
    "",
    "<!-- agent-deck-project:v1 abc123 new -->",
    "Before answering, read `AGENTS.local.md`.",
    "<!-- /agent-deck-project -->",
    "",
  ].join("\n");

  const parsed = parseProjectRuleMarkdown(md);
  assert.equal(parsed.hasGoalsSection, true);
  assert.equal(parsed.hasNonGoalsSection, true);
  assert.equal(parsed.goals, "- **Markdown** stays canonical\n- Fast tests");
  assert.equal(parsed.nonGoals, "- No UI frameworks");
  assert.equal(parsed.goalsPreview, "Markdown stays canonical · Fast tests");
  assert.equal(parsed.nonGoalsPreview, "No UI frameworks");

  const fallback = parseProjectRuleMarkdown("# Plain Repo\n\nAlways run `npm test` before merge.\nUse TypeScript strict mode.\n");
  assert.equal(fallback.hasGoalsSection, false);
  assert.equal(fallback.hasNonGoalsSection, false);
  assert.equal(fallback.summary, "Always run npm test before merge. · Use TypeScript strict mode.");
});

test("applyStructuredRuleEdits updates losslessly, preserves CRLF & route block, and avoids empty dirty diffs", () => {
  const original = [
    "# Repo",
    "",
    "## Goals",
    "- Old goal",
    "",
    "## Non-Goals",
    "- Old nongoal",
    "",
    "## Notes",
    "Keep formatting intact.",
    "",
    "<!-- agent-deck-project:v1 0123456789abcdef keep -->",
    "Before answering, read `AGENTS.local.md`.",
    "<!-- /agent-deck-project -->",
    "",
  ].join("\r\n");

  const updated = applyStructuredRuleEdits(original, {
    goals: "- New goal A\n- New goal B",
    updateGoals: true,
    updateNonGoals: false,
  });
  assert.equal(updated.changed, true);
  assert.equal(updated.content.includes("\r\n"), true, "CRLF line endings preserved");
  assert.equal(updated.content.includes("- New goal A\r\n- New goal B"), true);
  assert.equal(updated.content.includes("- Old nongoal"), true);
  assert.equal(updated.content.includes("Keep formatting intact."), true);
  assert.equal(updated.content.includes("<!-- agent-deck-project:v1 0123456789abcdef keep -->"), true);

  // Plain rule file without Goals/Non-Goals: empty structured save makes zero edits
  const plain = "# Repo\n\nFollow ESLint rules.\n";
  const noop = applyStructuredRuleEdits(plain, { goals: "", nonGoals: "", updateGoals: true, updateNonGoals: true });
  assert.equal(noop.changed, false);
  assert.equal(noop.content, plain);

  // Providing Goals inserts ## Goals right below # Repo
  const inserted = applyStructuredRuleEdits(plain, { goals: "- Ship cleanly", updateGoals: true });
  assert.equal(inserted.changed, true);
  assert.equal(inserted.content, "# Repo\n\n## Goals\n\n- Ship cleanly\n\nFollow ESLint rules.\n");
});

test("readProjectRuleSnapshot, writeProjectRuleFile, createProjectRuleFile, and resolveEffectiveProjectMeta sync live with conflict detection", () => {
  const dir = makeTempDir();
  try {
    const missing = resolveEffectiveProjectMeta({ remark: "Local memo", goals: "Old local goal" }, dir);
    assert.equal(missing.ruleFile, "");
    assert.equal(missing.goals, "Old local goal");
    assert.equal(missing.remark, "Local memo");

    const created = createProjectRuleFile(dir, "AGENTS.md", { title: "Alpha", goals: "- Goal 1", nonGoals: "- NG 1" });
    assert.equal(created.exists, true);
    assert.equal(created.activeFile, "AGENTS.md");
    assert.equal(created.parsed.goals, "- Goal 1");
    assert.throws(() => createProjectRuleFile(dir, "AGENTS.md", {}), { code: "EEXIST" });

    // External edit invalidates mtime/size cache cleanly
    const rulePath = path.join(dir, "AGENTS.md");
    const snap1 = readProjectRuleSnapshot(dir);
    fs.writeFileSync(rulePath, "# Alpha\n\n## Goals\n\n- Goal from CLI\n", "utf8");
    const future = new Date(Date.now() + 2000);
    fs.utimesSync(rulePath, future, future);
    const snap2 = readProjectRuleSnapshot(dir);
    assert.equal(snap2.parsed.goals, "- Goal from CLI");

    const eff = resolveEffectiveProjectMeta({ remark: "Obsidian note", refNotes: ["Projects/Alpha.md"] }, dir);
    assert.equal(eff.goalsPreview, "Goal from CLI");
    assert.equal(eff.ruleFile, "AGENTS.md");
    assert.equal(eff.remark, "Obsidian note");
    assert.deepEqual(eff.refNotes, ["Projects/Alpha.md"]);

    // Stale hash raises RULE_CONFLICT; force overwrites cleanly
    assert.throws(
      () => writeProjectRuleFile(rulePath, "# Overwrite\n", { expectedHash: snap1.hash }),
      (err) => err?.code === "RULE_CONFLICT",
    );
    const forced = writeProjectRuleFile(rulePath, "# Alpha\n\nRun `npm test`.\n", { expectedHash: snap1.hash, force: true });
    assert.ok(forced.hash);
    const fallbackEff = resolveEffectiveProjectMeta({}, dir);
    assert.equal(fallbackEff.ruleFile, "AGENTS.md");
    assert.equal(fallbackEff.ruleSummary, "Run npm test.");
  } finally {
    invalidateProjectRuleCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("ProjectMetaModal defaults to raw tab when rule lacks Goals/Non-Goals, avoids dirty writes on remark-only edits, and exposes rule summary on banner", () => {
  const dir = makeTempDir();
  try {
    const rulePath = path.join(dir, "CLAUDE.md");
    const plainContent = "# Plain Rule\n\nAlways keep tests green.\n";
    fs.writeFileSync(rulePath, plainContent, "utf8");
    const app = { vault: { getMarkdownFiles: () => [], getAllLoadedFiles: () => [] }, fileManager: {} };
    const plugin = { settings: { ui: { sidebarProjects: { details: {} } } }, views: [] };

    const savedPayloads = [];
    const modal = new ProjectMetaModal(app, plugin, {
      title: "Plain Project",
      cwd: dir,
      detail: { remark: "Before" },
      onSave: (next) => savedPayloads.push(next),
    });
    modal.contentEl = element();
    modal.onOpen();
    assert.equal(modal.mode, "raw", "plain CLAUDE.md opens directly in Raw editor tab");
    const segBtns = modal.contentEl.findAll((el) => el.classList.contains("ad-seg__btn"));
    assert.ok(segBtns.some((b) => b.textContent === "Source" && b.classList.contains("is-on")), "reuses shared .ad-seg__btn.is-on for mode tabs");

    // Switch to Structured, edit only remark, and save -> CLAUDE.md untouched
    modal._switchMode("structured");
    const tas = modal.contentEl.findAll((el) => el.tagName === "TEXTAREA");
    assert.equal(tas.length, 3);
    tas[2].value = "Updated local remark";
    tas[2].oninput();
    modal.contentEl.findAll((el) => el.tagName === "BUTTON" && el.textContent === "Save")[0].onclick();
    assert.equal(fs.readFileSync(rulePath, "utf8"), plainContent);
    assert.equal(savedPayloads[0].remark, "Updated local remark");

    // Edit in Raw mode and verify write-back + banner fallback summary
    const modal2 = new ProjectMetaModal(app, plugin, {
      title: "Plain Project",
      cwd: dir,
      detail: {},
      onSave: () => {},
    });
    modal2.contentEl = element();
    modal2.onOpen();
    const rawTa = modal2.contentEl.findAll((el) => el.tagName === "TEXTAREA")[0];
    rawTa.value = "# Plain Rule\n\nUpdated rule body line.\n";
    rawTa.oninput();
    modal2.contentEl.findAll((el) => el.tagName === "BUTTON" && el.textContent === "Save")[0].onclick();
    assert.equal(fs.readFileSync(rulePath, "utf8"), "# Plain Rule\n\nUpdated rule body line.\n");

    const effRule = resolveEffectiveProjectMeta({}, dir);
    assert.equal(effRule.ruleFile, "CLAUDE.md");
    assert.equal(effRule.ruleSummary, "Updated rule body line.");
  } finally {
    invalidateProjectRuleCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("normalizeProjectRefs, pickNativeFile, and ProjectMetaModal support 4-source references including external local files", async () => {
  const dir = makeTempDir();
  const extDir = makeTempDir();
  try {
    const extFile = path.join(extDir, "design-spec.pdf");
    fs.writeFileSync(extFile, "pdf-bytes");

    const refs = normalizeProjectRefs({
      refNotes: ["Notes/A.md", "Notes/A.md", " "],
      refFiles: [extFile, `${extFile}`, ""],
      refFolders: [extDir, `${extDir}/`],
    });
    assert.deepEqual(refs, {
      refNotes: ["Notes/A.md"],
      refFiles: [extFile],
      refFolders: [extDir],
    });
    assert.equal(countProjectRefs(refs), 3);

    const app = {
      vault: { getMarkdownFiles: () => [], getAllLoadedFiles: () => [] },
      fileManager: {},
      hostBridge: {
        pickFile: async ({ defaultPath }) => {
          assert.equal(defaultPath, dir);
          return extFile;
        },
        pickFolder: async () => extDir,
      },
    };
    const plugin = { settings: { ui: { sidebarProjects: { details: {} } } }, views: [] };

    const extFileNorm = extFile.replace(/\\/g, "/");
    assert.equal(canPickNativeFile({ app }), true);
    assert.equal(await pickNativeFile(dir, { app }), extFileNorm);

    const saved = [];
    const modal = new ProjectMetaModal(app, plugin, {
      title: "Four Refs",
      cwd: dir,
      detail: {},
      onSave: (next) => saved.push(next),
    });
    modal.contentEl = element();
    modal.onOpen();

    const addBar = modal.contentEl.findAll((el) => el.classList.contains("ad-projmeta__adds"))[0];
    assert.ok(addBar, "reference add toolbar renders");
    assert.deepEqual(
      addBar.children.map((btn) => btn.textContent),
      ["+ Reference note", "+ Local file", "+ Vault folder", "+ Local folder"],
    );

    // Click "+ Local file", confirm chip rendered, and save
    await addBar.children[1].onclick();
    const chipLabels = modal.contentEl.findAll((el) => el.classList.contains("ad-projmeta__label")).map((el) => el.textContent);
    assert.deepEqual(chipLabels, ["design-spec.pdf"]);

    modal.contentEl.findAll((el) => el.tagName === "BUTTON" && el.textContent === "Save")[0].onclick();
    assert.deepEqual(saved[0].refFiles, [extFileNorm]);
    assert.deepEqual(resolveEffectiveProjectMeta(saved[0], dir).refFiles, [extFileNorm]);
  } finally {
    invalidateProjectRuleCache();
    fs.rmSync(dir, { recursive: true, force: true });
    fs.rmSync(extDir, { recursive: true, force: true });
  }
});

test("ProjectMetaModal renders collapsed Advanced options with symlink action only when onProjectRoute is provided", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-projmeta-adv-"));
  try {
    const app = { vault: { getMarkdownFiles: () => [] }, metadataCache: {} };
    const plugin = { settings: { ui: { sidebarProjects: { details: {} } } } };
    const calls = [];

    const withRoute = new ProjectMetaModal(app, plugin, {
      title: "With Route",
      cwd: dir,
      detail: {},
      onProjectRoute: () => calls.push("routed"),
      onSave: () => {},
    });
    withRoute.contentEl = element();
    withRoute.onOpen();

    const adv = withRoute.contentEl.findAll((el) => el.tagName === "DETAILS" && el.classList.contains("ad-projmeta__advanced"))[0];
    assert.ok(adv, "advanced <details> renders when onProjectRoute is supplied");
    assert.equal(adv.getAttribute("open"), undefined, "advanced <details> starts collapsed");
    const summary = adv.findAll((el) => el.tagName === "SUMMARY")[0];
    assert.equal(summary?.textContent, "Advanced options");
    const btn = adv.findAll((el) => el.tagName === "BUTTON" && el.classList.contains("ad-projmeta__advbtn"))[0];
    assert.ok(btn, "symlink action button renders inside collapsed details");
    assert.equal(btn.all().some((el) => el.textContent.includes("Project note symlink")), true);
    btn.onclick();
    assert.deepEqual(calls, ["routed"]);

    const withoutRoute = new ProjectMetaModal(app, plugin, {
      title: "Without Route",
      cwd: dir,
      detail: {},
      onSave: () => {},
    });
    withoutRoute.contentEl = element();
    withoutRoute.onOpen();
    assert.equal(
      withoutRoute.contentEl.findAll((el) => el.classList.contains("ad-projmeta__advanced")).length,
      0,
      "advanced <details> omitted when onProjectRoute is absent",
    );
  } finally {
    invalidateProjectRuleCache();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

}

// --- merged from project-label.test.mjs ---
{
// Project labels in the day summary: a real project folder keeps its name, a
// machine-generated workspace (Codex per-task folder, DSH default workspace)
// is labelled with the session title so the ranking reads as tasks.

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { AgentUsage, UsageStore, isScratchCwd, inferWorkspaceRoot, normalizeProjectRoot, projectName, sessionProjectName, SUMMARY_VERSION, USAGE_CACHE_VERSION } = await import('../src/tracking/readers.js');

test("project label", async () => {
// --- which directories are machine workspaces -------------------------------
for (const cwd of [
  '/Users/x/Documents/Codex/2026-11-13/zhe',
  '/Users/x/Documents/Codex/2026-11-13/zhe/work',
  '/Users/x/Documents/Codex/2026-11-13/w-s',
  '/Users/x/Documents/Codex/2026-11-13/a',
  '/Users/x/Documents/Codex/2026-11-13/1-5031567a-cc11-4b71-a9ec-8a290ee39dc9',
  '/Users/x/Documents/deepseek-harness/default-workspace',
]) assert.equal(isScratchCwd(cwd), true, cwd);

for (const cwd of [
  '/Users/x/claude/agent-deck',
  '/Users/x/claude/nautilus-spiral',
  '/Users/x/Library/Mobile Documents/iCloud~md~obsidian/Documents/马自立',
  '',
  // Short names are only treated as machine slugs when they look like one:
  // a real project called "api", "web", "app", "ui" or "go" keeps its name.
  '/Users/x/work/api',
  '/Users/x/work/web',
  '/Users/x/work/app',
  '/Users/x/work/ui',
  '/Users/x/work/go',
  '/Users/x/work/AI',
]) assert.equal(isScratchCwd(cwd), false, cwd);

// --- the summary groups scratch sessions under their title -------------------
const KEY = '2026-11-13';
const day = (sessions) => ({
  sess: new Map(sessions.map(([sid, cwd, ts]) => [sid, { proj: cwd.split('/').pop(), cwd, app: 'codex', agent: 'codex', ts, text: '' }])),
  prompts: 1,
});

function usage(sessions, titles) {
  const u = new AgentUsage({ settings: { agents: {}, primaryAgents: [] } });
  u.files.set('/logs/one.jsonl', {
    path: '/logs/one.jsonl', agent: 'codex', size: 1, offset: 1, mtime: 1,
    days: new Map([[KEY, day(sessions)]]), msgs: new Map(), titles: new Map(), live: null,
  });
  for (const [sid, title] of Object.entries(titles)) u.meta.set(sid, { sid, agent: 'codex', title });
  return u;
}

{
  const u = usage(
    [
      ['a', '/Users/x/Documents/Codex/2026-11-13/zhe', [600, 601, 602, 603, 604]],
      ['b', '/Users/x/claude/agent-deck', [600, 601, 602]],
    ],
    { a: '增强长期记忆共享' },
  );
  const summary = u.summary(KEY);
  assert.deepEqual(Object.keys(summary.proj).sort(), ['agent-deck', '增强长期记忆共享'].sort());
  assert.equal(summary.proj['增强长期记忆共享'].min, 4, 'scratch session keeps its minutes under the title');
  assert.equal(summary.proj['agent-deck'].min, 2, 'a real project folder keeps its name');
}

// A scratch session without a title falls back to the folder name.
{
  const u = usage([['c', '/Users/x/Documents/Codex/2026-11-13/dui', [600, 601]]], {});
  assert.deepEqual(Object.keys(u.summary(KEY).proj), ['dui']);
}

// A stored day keeps the labels it was written with until something touches it.
// When SUMMARY_VERSION moves, rebuild() must refresh every cached day — that is
// what makes a label change visible without waiting for new log lines.
{
  const u = usage([['a', '/Users/x/Documents/Codex/2026-11-13/zhe', [600, 601, 602]]], { a: '增强长期记忆共享' });
  const store = new UsageStore({}, {});
  store.days[KEY] = { proj: { zhe: { min: 2, out: 0, agents: {} } }, wall: 2, sessions: 1 };
  assert.equal(store.summary, undefined);
  assert.equal(store.rebuild(u), true, 'old labels are replaced');
  assert.deepEqual(Object.keys(store.days[KEY].proj), ['增强长期记忆共享']);
  assert.equal(store.summary, SUMMARY_VERSION);
}

// inferWorkspaceRoot resolves a file in a subdirectory (e.g. repo/src/view.js)
// up to the repository root so Antigravity tracks `agent-deck`, not `src`.
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-ws-root-'));
  try {
    const repo = path.join(tmp, 'agent-deck');
    const src = path.join(repo, 'src');
    fs.mkdirSync(src, { recursive: true });
    fs.writeFileSync(path.join(repo, 'package.json'), '{}');
    fs.writeFileSync(path.join(src, 'view.js'), '');
    assert.equal(inferWorkspaceRoot(path.join(src, 'view.js')), repo);
    assert.equal(sessionProjectName(inferWorkspaceRoot(src)), 'agent-deck');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// URL schemes and Gemini internal paths must never be turned into project names,
// while real paths with CJK punctuation or Windows drive letters remain valid.
{
  assert.ok(USAGE_CACHE_VERSION >= 32);
  for (const bad of [
    'https://chatgpt.com/s/cx_6b0ea8fe71e48191b747e917b020dc6d',
    's://chatgpt.com/s/cx_6b0ea8fe71e48191b747e917b020dc6d',
    's://github.com/MatsuriMW/obsidian-agent-deck/issues/14',
    's://mp.weixin.qq.com/s/sWNtXSgS7XptpiGrBGW9iQ',
    'n://f8406ecc-a0f4-4d10-a3f7-39fd281d0888',
    '/Users/chenchen/.gemini/config/plugins/gmail/skills/gmail/SKILL.md',
    '/Users/chenchen/.gemini/antigravity-cli/brain/abc',
  ]) {
    assert.equal(isScratchCwd(bad), true, `isScratchCwd(${bad})`);
    assert.equal(normalizeProjectRoot(bad), '', `normalizeProjectRoot(${bad})`);
    assert.equal(sessionProjectName(bad), '', `sessionProjectName(${bad})`);
    assert.equal(inferWorkspaceRoot(bad), '', `inferWorkspaceRoot(${bad})`);
  }
  assert.equal(projectName('s://chatgpt.com/s/cx_6b0ea8fe71e48191b747e917b020dc6d'), '?');
  assert.equal(projectName('/Users/chenchen/.gemini/config/plugins/gmail/skills/gmail/SKILL.md'), 'Antigravity');
  assert.equal(projectName('/Users/chenchen/.gemini/antigravity-cli/brain/abc'), 'Antigravity');

  assert.equal(isScratchCwd('/Users/x/work/项目（测试）'), false);
  assert.equal(sessionProjectName('/Users/x/work/项目（测试）'), '项目（测试）');
  assert.equal(isScratchCwd('C:\\Users\\alice\\repo'), false);
  assert.equal(sessionProjectName('C:\\Users\\alice\\repo'), 'repo');
}

console.log('PASS project labels: scratch workspaces use the session title, real folders keep their name');
});

}
