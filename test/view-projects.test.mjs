import assert from "node:assert/strict";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { createFakeElement, loadPluginBundle } from "./helpers/load-plugin.mjs";

const {
  AGENTS,
  Menu,
  ProjectInputModal,
  openAddProjectFolder,
  buildVisibleProjectRows,
  dismissSidebarSession,
  isRestorableHiddenProject,
  renderProjectFolderActions,
  renderSidebarProjects,
  resolveProjectsDays,
  setLanguage,
  sidebarProjectKey,
} = await loadPluginBundle(`
  export { ProjectInputModal, openAddProjectFolder } from "./src/ui/modals/project-folder-modal.js";
  export { Menu } from "obsidian";
  export * from "./src/ui/sidebar/view-projects.js";
  export { AGENTS } from "./src/constants.js";
  export { setLanguage } from "./src/i18n.js";
  export { buildVisibleProjectRows, dismissSidebarSession, resolveProjectsDays } from "./src/projects/session-groups.js";
  export { isRestorableHiddenProject, sidebarProjectKey } from "./src/projects/folders.js";
`);
setLanguage("en");

function element(tag = "div", opts = {}) {
  const el = createFakeElement(tag, opts);
  el.style = { vars: {}, setProperty(k, v) { this.vars[k] = v; } };
  el.createEl = (childTag, o = {}) => el.appendChild(element(childTag, o));
  el.createDiv = (o = {}) => el.createEl("div", o);
  el.createSpan = (o = {}) => el.createEl("span", o);
  el.appendChild = (child) => el.insertBefore(child, null);
  el.insertBefore = (child, before) => {
    if (child === before) return child;
    child.parent?.removeChild?.(child);
    const idx = before ? el.children.indexOf(before) : el.children.length;
    el.children.splice(idx >= 0 ? idx : el.children.length, 0, child);
    child.parent = el;
    return child;
  };
  el.removeChild = (child) => {
    const idx = el.children.indexOf(child);
    if (idx >= 0) el.children.splice(idx, 1);
    child.parent = null;
    return child;
  };
  el.remove = () => el.parent?.removeChild?.(el);
  Object.defineProperties(el, {
    parentNode: { get: () => el.parent },
    firstChild: { get: () => el.children[0] || null },
    nextSibling: { get: () => el.parent?.children[el.parent.children.indexOf(el) + 1] || null },
  });
  return el;
}

test("renderSidebarProjects renders cross-project ruler, pin dock, read-only priority badge, attention jump, and activity classes", () => {
  const root = path.resolve("/projects").split(path.sep).join("/");
  const dirA = `${root}/alpha`;
  const dirB = `${root}/beta`;
  const keyB = sidebarProjectKey({ cwd: dirB });
  const openedBoards = [];
  const view = {
    hostFilter: "all",
    collapsedProjectFolders: new Set([keyB]),
    projectFolderLimits: new Map(),
    _projectBarHeights: new Map(),
    _selectedProjectBar: "",
    _syncEmpty() {},
    render() {
      renderSidebarProjects(view, slots, live, [], 7, Date.now());
    },
    plugin: {
      app: {
        vault: { getAbstractFileByPath: () => null },
        metadataCache: { getFirstLinkpathDest: () => null },
        workspace: { openLinkText() {} },
      },
      settings: {
        projectFolders: { Alpha: dirA, Beta: dirB },
        ui: {
          sidebarProjects: {
            version: 1,
            folders: [],
            details: {
              [`path:${dirA}`]: { pinned: true, priority: "A" },
            },
            order: {},
          },
        },
      },
      jobs: {},
      agentEnabled: () => true,
      saveSettings() {},
      openProjectTaskBoard: (opts) => openedBoards.push(opts),
    },
  };
  const live = [
    { sid: "s1", agent: "codex", cwd: dirA, state: "needs-approval", lastAt: 200 },
    { sid: "s2", agent: "claude", cwd: dirB, state: "idle", lastAt: 100 },
  ];
  const slots = {
    dragged: null,
    restoreButton: element("button"),
    head: { _sub: element("span") },
    rulerWrap: element(),
    pinDock: element(),
    cardEls: new Map(),
    list: element(),
  };

  view.render();

  assert.equal(slots.rulerWrap.hidden, false);
  assert.equal(slots.pinDock.hidden, false);
  assert.equal(slots.pinDock._listEl.children.length, 1);

  const cards = slots.list.children;
  assert.equal(cards.length, 2);
  const alphaCard = cards.find((c) => c.dataset.project?.toLowerCase() === "alpha");
  const betaCard = cards.find((c) => c.dataset.project?.toLowerCase() === "beta");
  assert.equal(alphaCard.classList.contains("is-attention"), true);
  assert.equal(betaCard.classList.contains("is-quiet"), true);

  // Clicking Beta bar uncollapses Beta and selects it
  const betaBar = slots.rulerWrap._barsEl.children.find((el) => el.dataset?.rulerKey === keyB);
  assert.ok(betaBar);
  betaBar.events.mouseenter();
  assert.equal(slots.rulerWrap._tipEl.hidden, false);
  assert.equal(slots.rulerWrap._tipEl.findAll((el) => el.classList?.contains("ad-ruler__tip-title"))[0]?.textContent, "Beta");
  assert.equal(slots.rulerWrap._tipEl.findAll((el) => el.classList?.contains("ad-ruler__tip-meta"))[0]?.textContent, "1 sessions");
  assert.equal(/claude|codex/i.test(slots.rulerWrap._tipEl.textContent), false);
  betaBar.events.click({ stopPropagation() {} });
  assert.equal(view.collapsedProjectFolders.has(keyB), false);
  assert.equal(view._selectedProjectBar, keyB);

  // Hovering a 0-session sidebar project bar never falls back to duplicate project name or agent info
  const emptyDir = `${root}/gamma`;
  const keyG = sidebarProjectKey({ cwd: emptyDir });
  view.plugin.settings.projectFolders.Gamma = emptyDir;
  view.render();
  const gammaBar = slots.rulerWrap._barsEl.children.find((el) => el.dataset?.rulerKey === keyG);
  assert.ok(gammaBar);
  gammaBar.events.mouseenter();
  assert.equal(slots.rulerWrap._tipEl.findAll((el) => el.classList?.contains("ad-ruler__tip-title"))[0]?.textContent, "Gamma");
  assert.equal(slots.rulerWrap._tipEl.findAll((el) => el.classList?.contains("ad-ruler__tip-meta")).length, 0);

  // Clicking attention badge on Alpha opens workbench directly in decision mode
  const waitBadge = alphaCard.findAll((el) => el.classList.contains("ad-projbadge") && el.classList.contains("is-wait"))[0];
  assert.ok(waitBadge);
  waitBadge.onclick({ stopPropagation() {} });
  assert.equal(openedBoards[0].viewMode, "decision");
  assert.equal(openedBoards[0].project.toLowerCase(), "alpha");

  // Explicit priority renders as read-only span; unprioritized Beta renders no inline dot button
  const prioEl = alphaCard.findAll((el) => el.classList.contains("ad-projfolder__priority"))[0];
  assert.equal(prioEl?.tagName, "SPAN");
  assert.equal(prioEl?.textContent, "A");
  assert.equal(prioEl?.onclick, undefined);
  assert.equal(betaCard.findAll((el) => el.classList.contains("ad-projfolder__priority")).length, 0);

  // Project card ⋯ menu omits top-level "Project note symlink…" (moved inside Edit project rules → Advanced options)
  const capturedMenus = [];
  const origShow = Menu.prototype.showAtMouseEvent;
  Menu.prototype.showAtMouseEvent = function () { capturedMenus.push(this); };
  try {
    const moreBtn = alphaCard.findAll((el) => el.tagName === "BUTTON" && el.getAttribute("aria-label") === "More project actions")[0];
    assert.ok(moreBtn);
    moreBtn.onclick({ stopPropagation() {} });
  } finally {
    Menu.prototype.showAtMouseEvent = origShow;
  }
  const menuTitles = capturedMenus[0]?.items.map((it) => it.title).filter(Boolean) || [];
  assert.equal(menuTitles.includes("Edit project rules"), true);
  assert.equal(menuTitles.some((title) => title.includes("symlink")), false);
});

test("renderSidebarProjects keeps active/saved projects ahead of unsaved newer quiet dirs and makes standalone badges clickable", () => {
  const root = path.resolve("/projects").split(path.sep).join("/");
  const dirActive = `${root}/active-proj`;
  const dirTemp = `${root}/tmp-omega`;
  const openedBoards = [];
  const view = {
    hostFilter: "all",
    collapsedProjectFolders: new Set(),
    projectFolderLimits: new Map(),
    _projectBarHeights: new Map(),
    _selectedProjectBar: "",
    _syncEmpty() {},
    render() {
      renderSidebarProjects(view, slots, live, [], 7, Date.now());
    },
    plugin: {
      app: {
        vault: { getAbstractFileByPath: () => null },
        metadataCache: { getFirstLinkpathDest: () => null },
        workspace: { openLinkText() {} },
      },
      settings: { projectFolders: { Active: dirActive }, ui: { sidebarProjects: { version: 1, folders: [], details: {}, order: { 7: [`path:${process.platform === "win32" ? `${dirActive.replace(/^[a-z]:/i, (m) => m.toUpperCase()).replace(/\//g, "\\")}\\` : `${dirActive}/`}`] } } } },
      jobs: {},
      agentEnabled: () => true,
      saveSettings() {},
      openProjectTaskBoard: (opts) => openedBoards.push(opts),
    },
  };
  const now = Date.now();
  const live = [
    { sid: "s-active", agent: "codex", cwd: dirActive, state: "running", lastAt: now - 200 },
    { sid: "s-tmp", agent: "codex", cwd: dirTemp, state: "idle", lastAt: now - 50 },
    { sid: "s-alone", agent: "claude", cwd: "", state: "wait", lastAt: now - 100 },
  ];
  const slots = {
    dragged: null,
    restoreButton: element("button"),
    head: { _sub: element("span") },
    rulerWrap: element(),
    pinDock: element(),
    cardEls: new Map(),
    list: element(),
  };

  view.render();
  const ids = slots.list.children.map((c) => c.dataset.project);
  assert.ok(ids.indexOf("Active") >= 0 && ids.indexOf("tmp-omega") >= 0, "both projects rendered");
  assert.equal(ids.indexOf("Active") < ids.indexOf("tmp-omega"), true, "saved order stays ahead of newer unsaved temp dir");

  const standaloneCard = slots.list.children.find((c) => c.dataset.project === "__standalone__");
  const waitBadge = standaloneCard?.findAll((el) => el.classList.contains("ad-projbadge") && el.classList.contains("is-clickable"))[0];
  assert.ok(waitBadge, "standalone attention badge must be clickable");
  waitBadge.onclick({ stopPropagation() {} });
  assert.equal(openedBoards[0].project, "__all__");
  assert.equal(openedBoards[0].viewMode, "decision");
});

test("renderSidebarProjects hides dual ruler while Task Board is visible and restores clickable project jump when cleared", () => {
  const root = path.resolve("/projects").split(path.sep).join("/");
  const dirA = `${root}/alpha`;
  const dirB = `${root}/beta`;
  const keyA = sidebarProjectKey({ cwd: dirA });
  const keyB = sidebarProjectKey({ cwd: dirB });
  const opened = [];
  const view = {
    hostFilter: "all",
    collapsedProjectFolders: new Set([keyA, keyB]),
    projectFolderLimits: new Map(),
    _projectBarHeights: new Map(),
    _selectedProjectBar: "",
    _syncEmpty() {},
    render() {
      renderSidebarProjects(view, slots, live, [], 7, Date.now());
    },
    plugin: {
      app: {
        vault: { getAbstractFileByPath: () => null },
        metadataCache: { getFirstLinkpathDest: () => null },
        workspace: { openLinkText() {}, getLeavesOfType: () => [] },
      },
      activeBoardProject: { id: "alpha", name: "Alpha", cwd: dirA, key: keyA },
      boardVisible: true,
      settings: {
        projectFolders: { Alpha: dirA, Beta: dirB },
        ui: {
          sidebarProjects: {
            version: 1,
            folders: [],
            details: {
              [`path:${dirB}`]: { pinned: true, priority: "A" },
            },
            order: {},
          },
        },
      },
      jobs: {},
      agentEnabled: () => true,
      saveSettings() {},
      openProjectTaskBoard: (opts) => opened.push(opts),
    },
  };
  const live = [
    { sid: "s1", agent: "codex", cwd: dirA, state: "needs-approval", title: "Session One", lastAt: 200 },
    { sid: "s2", agent: "claude", cwd: dirA, state: "running", title: "Session Two", lastAt: 150 },
    { sid: "s3", agent: "claude", cwd: dirB, state: "idle", title: "Beta Session", lastAt: 100 },
  ];
  const slots = {
    dragged: null,
    restoreButton: element("button"),
    head: { _sub: element("span") },
    rulerWrap: element(),
    pinDock: element(),
    cardEls: new Map(),
    list: element(),
  };

  view.render();
  assert.equal(slots.list.children.length, 1);
  const alphaCard = slots.list.children[0];
  assert.equal(alphaCard.dataset.project.toLowerCase(), "alpha");
  assert.equal(alphaCard.classList.contains("is-board-locked"), true);
  assert.equal(alphaCard.classList.contains("is-open"), true, "locked project stays expanded even if in collapsedProjectFolders");
  assert.equal(slots.pinDock.hidden, true);
  assert.equal(slots.rulerWrap.hidden, true, "sidebar ruler hides when Task Board is visible");

  // Synthetic fallback when locked project has 0 sessions still suppresses sidebar ruler
  view.plugin.activeBoardProject = { id: "gamma", name: "Gamma", cwd: `${root}/gamma`, key: sidebarProjectKey({ cwd: `${root}/gamma` }) };
  view.render();
  assert.equal(slots.list.children.length, 1);
  assert.equal(slots.list.children[0].dataset.project, "gamma");
  assert.equal(slots.list.children[0].classList.contains("is-board-locked"), true);
  assert.equal(slots.rulerWrap.hidden, true);

  // __all__ board mode shows full list but continues suppressing dual sidebar ruler
  view.plugin.activeBoardProject = null;
  view.plugin.boardVisible = true;
  view.render();
  assert.equal(slots.list.children.length, 2);
  assert.equal(slots.pinDock.hidden, false);
  assert.equal(slots.rulerWrap.hidden, true, "sidebar ruler stays hidden even when __all__ board is visible");

  // Clearing boardVisible restores full list + ruler, and bar click uncollapses & flashes target card
  view.plugin.boardVisible = false;
  view.render();
  assert.equal(slots.rulerWrap.hidden, false);
  const betaBar = slots.rulerWrap._barsEl.children.find((el) => el.dataset?.rulerKey === keyB);
  assert.ok(betaBar);
  betaBar.events.click({ stopPropagation() {} });
  assert.equal(view.collapsedProjectFolders.has(keyB), false);
  const betaCard = slots.cardEls.get(keyB);
  assert.equal(betaCard.classList.contains("is-selected-bar"), true);
  assert.equal(betaCard.classList.contains("is-flash"), true);
  assert.equal(opened.length, 0);
});

test("sidebar cards and Antigravity brand use charcoal/cerulean accents instead of purple", () => {
  assert.equal(AGENTS.antigravity.color, "#4d7fd6");
  assert.equal(AGENTS.antigravity.soft, "rgba(77,127,214,.14)");

  const cardsCss = fs.readFileSync(path.resolve("src/styles/views/sidebar-cards.css"), "utf8");
  const isNowBlock = cardsCss.match(/&\.is-now\s*\{[^}]*\}/)?.[0] || "";
  assert.equal(isNowBlock.includes("--ad-ink"), true, ".ad-sess.is-now uses charcoal --ad-ink gradient");
  assert.equal(isNowBlock.includes("--ad-agent-soft"), false, ".ad-sess.is-now does not paint purple/agent tint gradient");

  const boardLinkedBlock = cardsCss.match(/&\.is-board-linked\s*\{[^}]*\}/)?.[0] || "";
  assert.equal(boardLinkedBlock.includes("--ad-ink"), true, ".ad-projfolder.is-board-linked uses charcoal --ad-ink bar");
  assert.equal(boardLinkedBlock.includes("--interactive-accent"), false, ".ad-projfolder.is-board-linked does not use purple --interactive-accent");
});

test("buildVisibleProjectRows honors nowHidden, excludes temp folders, restricts auto-folders to clientProjects, and resolves projectsDays independently", () => {
  const root = path.resolve("/projects").split(path.sep).join("/");
  const clientApp = `${root}/client-app`;
  const clientZero = `${root}/client-zero`;
  const tempRun = "/tmp/ad-codex-live-verify-abc123";
  const strayBin = "/Users/tester/.local/bin";
  const now = Date.now();

  assert.equal(resolveProjectsDays({ ui: { recentDays: 120 } }), 7, "projectsDays defaults to 7 even when recentDays is 120");
  assert.equal(resolveProjectsDays({ ui: { projectsDays: 30, recentDays: 7 } }), 30);

  const settings = {
    projectFolders: {},
    nowHidden: { "s-hidden": now - 1000 },
    ui: {
      recentDays: 120,
      sidebarProjects: {
        version: 1,
        folders: [],
        details: {
          "path:/tmp/ad-dead-tombstone": { hidden: "ad-dead-tombstone" },
          [`path:${root}/real-hidden`]: { hidden: "real-hidden" },
        },
        order: {},
      },
    },
  };

  assert.equal(isRestorableHiddenProject("path:/tmp/ad-dead-tombstone", { hidden: "ad-dead-tombstone" }), false);
  assert.equal(isRestorableHiddenProject(`path:${root}/real-hidden`, { hidden: "real-hidden" }), true);

  const live = [
    { sid: "s-hidden", agent: "antigravity", cwd: "", state: "run", lastAt: now - 500, title: "Stuck Gmail" },
    { sid: "s-keep", agent: "codex", cwd: `${clientApp}/packages/web`, state: "wait", lastAt: now - 200, title: "Inside client subfolder" },
    { sid: "s-temp", agent: "codex", cwd: tempRun, state: "run", lastAt: now - 100, title: "Temp verify" },
    { sid: "s-stray", agent: "antigravity", cwd: strayBin, state: "idle", lastAt: now - 300, title: "CLI helper" },
  ];

  const { rows } = buildVisibleProjectRows(live, [], {
    settings,
    now,
    clientProjects: [
      { cwd: clientApp, name: "client-app", rawBaseName: "client-app", agents: ["codex"] },
      { cwd: clientZero, name: "Client Zero", rawBaseName: "client-zero", agents: ["dsh"] },
    ],
  });

  const names = rows.map((r) => r.folder.name);
  assert.equal(names.includes("ad-codex-live-verify-abc123"), false, "temp dir never becomes a Project Folder card");
  assert.equal(names.includes("bin"), false, "stray non-client dir does not auto-create a Project Folder");
  assert.equal(names.includes("client-app"), true);
  assert.equal(names.includes("Client Zero"), true, "0-session client project is shown automatically");

  const appRow = rows.find((r) => r.folder.name === "client-app");
  assert.deepEqual(appRow.folder.sessions.map((s) => s.sid), ["s-keep"], "subfolder session folds into parent client project");

  const standaloneRow = rows.find((r) => r.folder.isStandalone);
  assert.ok(standaloneRow);
  const standaloneSids = standaloneRow.folder.sessions.map((s) => s.sid);
  assert.equal(standaloneSids.includes("s-hidden"), false, "nowHidden session is removed from Project Folders");
  assert.equal(standaloneSids.includes("s-temp"), true, "temp session folds into standalone instead of spawning a project folder");
  assert.equal(standaloneSids.includes("s-stray"), true, "unknown non-client cwd folds into standalone");

  // Removing another session via dismissSidebarSession persists with >= 30d retention
  dismissSidebarSession(settings, "s-stray", now);
  assert.ok(settings.nowHidden["s-stray"]);
  assert.ok(settings.nowHidden["s-hidden"], "recently hidden session is kept by >=30d retention");
});

test("add folder dialog prevents duplicate registration and allows unlinking", () => {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), "ad-link-"));
  const original = ProjectInputModal.prototype.open;
  let dialog;
  ProjectInputModal.prototype.open = function () { dialog = this; };
  try {
    const primary = path.join(os.homedir(), "primary");
    const p = { app: {}, settings: { projectFolders: { Alpha: primary }, ui: {} }, saveSettings() {} };
    openAddProjectFolder(p, source);
    const target = dialog.projects[0];
    assert.ok(target);
    assert.equal(dialog.onSave(source, target), undefined);
    assert.equal(p.settings.ui.sidebarProjects.version, 3);
    assert.ok(dialog.onSave(source, target));
    assert.ok(dialog.onSave(source));
    openAddProjectFolder(p, "");
    assert.equal(dialog.links.length, 1);
    dialog.onUnlink(dialog.links[0]);
    assert.deepEqual(p.settings.ui.sidebarProjects.journalLinks, []);
    assert.equal(dialog.onSave(source), undefined);
    assert.equal(p.settings.ui.sidebarProjects.folders.length, 0, "registers into projectFolders instead of duplicating sidebarProjects.folders");
    assert.equal(Object.values(p.settings.projectFolders).includes(source.replace(/\\/g, "/")), true);
    assert.equal(p.settings.projectFolders.Alpha, primary);
  } finally {
    ProjectInputModal.prototype.open = original;
    fs.rmdirSync(source);
  }
});

test("renderProjectFolderActions exposes New project alongside Add folder and Restore", () => {
  const parent = element();
  const view = {
    plugin: { app: {}, settings: { ui: { sidebarProjects: { details: {} } } } },
    render() {},
  };
  renderProjectFolderActions(view, parent);
  const labels = parent.children.map((b) => b.getAttribute?.("aria-label") || b.title || "");
  assert.ok(labels.some((l) => /New project|新建项目/i.test(l)), `expected New project button, got ${labels.join(", ")}`);
  assert.ok(labels.some((l) => /Add project folder|添加项目文件夹/i.test(l)));
  assert.ok(labels.some((l) => /Restore removed projects|恢复已移除的项目/i.test(l)));
});

test("zero-duplicate-ruler invariant: sidebar hides its ruler when Project Task Board is visible in either status or time mode", () => {
  const root = path.resolve("/projects").split(path.sep).join("/");
  const dirA = `${root}/alpha`;
  for (const boardRulerMode of ["status", "time"]) {
    const boardView = {
      _closed: false,
      _viewMode: "board",
      containerEl: { isShown: () => true },
    };
    const slots = {
      dragged: null,
      restoreButton: element("button"),
      head: { _sub: element("span") },
      rulerWrap: element(),
      pinDock: element(),
      cardEls: new Map(),
      list: element(),
    };
    const view = {
      hostFilter: "all",
      collapsedProjectFolders: new Set(),
      projectFolderLimits: new Map(),
      _projectBarHeights: new Map(),
      _selectedProjectBar: "",
      _syncEmpty() {},
      plugin: {
        app: {
          vault: { getAbstractFileByPath: () => null },
          metadataCache: { getFirstLinkpathDest: () => null },
          workspace: {
            openLinkText() {},
            getLeavesOfType: (type) => (type === "agent-deck-project-task-board" ? [{ view: boardView }] : []),
          },
        },
        settings: {
          projectFolders: { Alpha: dirA },
          ui: {
            projectBoard: { version: 4, rulerMode: boardRulerMode },
            sidebarProjects: { version: 3, folders: [], details: {}, order: {} },
          },
        },
        jobs: {},
        agentEnabled: () => true,
        saveSettings() {},
      },
    };
    const live = [{ sid: "s1", agent: "codex", cwd: dirA, state: "needs-approval", lastAt: 200 }];
    renderSidebarProjects(view, slots, live, [], 7, Date.now());
    assert.equal(slots.rulerWrap.hidden, true, `sidebar ruler must stay hidden while board is visible in ${boardRulerMode} mode`);
  }
});
