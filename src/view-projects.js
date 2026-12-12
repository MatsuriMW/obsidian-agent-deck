// Local organization and actions for the sidebar Projects page.
import * as obsidian from "obsidian";
import { setLucide } from "./icons.js";
import { t } from "./i18n.js";
import { ConfirmDialogModal } from "./confirm-dialog.js";
import { planProjectRoute } from "./project-route.js";
import { canPickNativeFolder, folderExists, normalizeProjectFolder, pickNativeFolder, projectKey, resolveProjectNote, sidebarProjectKey } from "./project-folders.js";
import { matchesHostFilter } from "./remote-ssh-config.js";
import { buildProjectFolderTree } from "./session-groups.js";
import { fillProjectFolderCard } from "./view-cards.js";
import { patchText, reconcileKeyed } from "./ui-reactive.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

const { Modal } = obsidian;
const FuzzyPicker = obsidian.FuzzySuggestModal || Modal;
const PRIORITIES = ["A", "B", "C", ""];
const PROJECT_DRAG = "application/x-agent-deck-project-folder";

function emptyFolder({ id, name, cwd, remoteHost = "" }) {
  return { id, name, rawBaseName: name, cwd, remoteHost, counts: {}, totalCount: 0, latestAt: 0, sessions: [] };
}

function mutateSidebarProjects(plugin, change, onAfter = null) {
  const ctx = resolveKernelContext(plugin);
  const ui = ctx.host.settings.ui ||= {};
  const state = ui.sidebarProjects ||= { version: 1, folders: [], details: {}, order: {} };
  change(state);
  ctx.host.saveSettings?.();
  for (const view of ctx.ui?.views || []) view.render?.();
  onAfter?.();
}

function updateProjects(view, change) {
  mutateSidebarProjects(view.plugin, change, () => {
    const views = resolveKernelContext(view.plugin).ui?.views;
    if (!views?.has?.(view)) view.render?.();
  });
}

class ProjectInputModal extends Modal {
  constructor(app, { title, label, value = "", folder = false, defaultPath = "", onSave }) {
    super(app);
    Object.assign(this, { inputTitle: title, label, value, folder, defaultPath, onSave });
  }

  onOpen() {
    const el = this.contentEl;
    el.addClass("ad-modal");
    el.createEl("h3", { text: this.inputTitle });
    const field = el.createEl("label", { cls: "ad-field" });
    field.createSpan({ cls: "ad-field__label", text: this.label });
    const input = field.createEl(this.folder ? "input" : "textarea", { cls: "ad-input" });
    input.value = this.value;
    if (!this.folder) input.rows = 3;
    const error = el.createDiv({ cls: "ad-muted", attr: { role: "status" } });
    const foot = el.createDiv({ cls: "ad-modalfoot" });
    const button = (label, run, primary = false) => {
      const b = foot.createEl("button", { text: label, cls: primary ? "ad-btn ad-btn--cta" : "ad-btn ad-btn--ghost", attr: { type: "button" } });
      b.onclick = run;
    };
    if (this.folder && canPickNativeFolder({ app: this.app })) {
      button(t("浏览…"), async () => {
        const picked = await pickNativeFolder(input.value || this.defaultPath, { app: this.app });
        if (picked) input.value = picked;
      });
    }
    const save = () => {
      const message = this.onSave(input.value.trim());
      if (message) error.textContent = message;
      else this.close();
    };
    button(t("取消"), () => this.close());
    button(this.folder ? t("添加") : t("保存"), save, true);
    input.onkeydown = (e) => {
      if (this.folder && e.key === "Enter" && !e.isComposing) { e.preventDefault(); save(); }
    };
    input.focus();
  }

  onClose() { this.contentEl.empty(); }
}

class ProjectNotePicker extends FuzzyPicker {
  constructor(app, name, onChoose) {
    super(app);
    this.projectName = projectKey(name);
    this.onChoose = onChoose;
    this.setPlaceholder(t("搜索库内笔记…"));
  }

  getItems() {
    const name = this.projectName;
    const rank = (file) => {
      const key = projectKey(file.basename);
      if (key && key === name) return 0;
      return key && name && (key.includes(name) || name.includes(key)) ? 1 : 2;
    };
    const files = this.app.vault.getMarkdownFiles();
    return [...files].sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
  }

  getItemText(file) { return file.path; }
  onChooseItem(file) { this.onChoose(file); }
}

export function openAddProjectFolder(p, value, onAdded = null) {
  new ProjectInputModal(p.app, {
    title: t("添加项目文件夹"),
    value,
    label: t("本地文件夹路径"),
    folder: true,
    defaultPath: value || p.vaultPath,
    onSave: (value) => {
      const cwd = normalizeProjectFolder(value);
      if (!cwd || !folderExists(cwd)) return t("目录不存在：{path}", { path: value });
      const key = sidebarProjectKey({ cwd });
      const state = p.settings.ui?.sidebarProjects;
      const manual = state?.folders.some((path) => sidebarProjectKey({ cwd: path }) === key);
      if (!manual || state?.details[key]?.hidden) {
        mutateSidebarProjects(p, (current) => {
          if (!manual) current.folders.push(cwd);
          if (current.details[key]) delete current.details[key].hidden;
        }, onAdded);
      }
    },
  }).open();
}

export function renderProjectFolderActions(view, parent) {
  const p = view.plugin;
  const label = t("添加项目文件夹");
  const button = parent.createEl("button", {
    cls: "ad-iconbtn ad-iconbtn--xs", attr: { type: "button", title: label, "aria-label": label },
  });
  setLucide(button.createSpan({ cls: "ad-iconbtn__icon" }), "folder-plus");
  button.onclick = () => openAddProjectFolder(p, "", () => {
    const views = resolveKernelContext(p).ui?.views;
    if (!views?.has?.(view)) view.render?.();
  });
  const restoreLabel = t("恢复已移除的项目");
  const restore = parent.createEl("button", {
    cls: "ad-iconbtn ad-iconbtn--xs", attr: { type: "button", title: restoreLabel, "aria-label": restoreLabel },
  });
  setLucide(restore.createSpan({ cls: "ad-iconbtn__icon" }), "undo-2");
  restore.onclick = (event) => {
    const details = p.settings.ui?.sidebarProjects?.details || {};
    const menu = new obsidian.Menu();
    for (const [key, detail] of Object.entries(details)) {
      if (!detail.hidden) continue;
      menu.addItem((item) => item.setTitle(detail.hidden).setIcon("folder").onClick(() => {
        updateProjects(view, (state) => { delete state.details[key].hidden; });
      }));
    }
    menu.showAtMouseEvent(event);
  };
  return restore;
}

export function renderSidebarProjects(view, slots, allLive, recent, days, now) {
  // A background session refresh must not replace the grip during a native drag.
  if (slots.dragged) return;
  const p = view.plugin;
  const state = p.settings.ui?.sidebarProjects;
  const { details = {}, order = {}, folders: manual = [] } = state || {};
  slots.restoreButton.toggleClass("is-hidden", !Object.values(details).some((detail) => detail.hidden));
  const matches = (row) => matchesHostFilter(row, view.hostFilter);
  const folders = buildProjectFolderTree(allLive.filter(matches), recent.filter(matches), {
    jobs: p.jobs || {},
    projectFolders: p.settings.projectFolders || {},
    agentEnabled: (id) => p.agentEnabled(id),
    now,
  }).filter(matches);
  const byKey = new Map(folders.map((folder) => [sidebarProjectKey(folder), folder]));
  if (matches({})) {
    for (const cwd of manual) {
      const key = sidebarProjectKey({ cwd });
      const name = cwd.replace(/\\/g, "/").split("/").filter(Boolean).at(-1) || cwd;
      if (!byKey.has(key)) byKey.set(key, emptyFolder({ id: name, name, cwd }));
    }
  }
  for (const [key, detail] of Object.entries(details)) {
    if (detail.pinned && detail.folder && matches(detail.folder) && !byKey.has(key)) {
      byKey.set(key, emptyFolder(detail.folder));
    }
  }

  const groups = Array.from({ length: 9 }, () => []);
  for (const [key, folder] of byKey) {
    const detail = details[key] || {};
    if (detail.hidden) continue;
    const priority = PRIORITIES.includes(detail.priority) ? detail.priority : "";
    const group = folder.isStandalone ? 8 : (detail.pinned ? 0 : 4) + PRIORITIES.indexOf(priority);
    groups[group].push({ folder, key, group, priority, detail });
  }
  for (const [group, items] of groups.entries()) {
    const position = new Map((order[group] || []).map((key, index) => [key, index]));
    items.sort((a, b) => (position.get(a.key) ?? -1) - (position.get(b.key) ?? -1)
      || b.folder.latestAt - a.folder.latestAt || a.folder.name.localeCompare(b.folder.name));
  }

  const rows = groups.flat();
  patchText(slots.head._sub, t("{n} 个项目 · 最近 {days} 天", { n: rows.length, days }));
  const update = (card, row) => patchProjectCard(view, slots, card, row, groups[row.group], order[row.group], days);
  reconcileKeyed(slots.list, rows, {
    keyOf: (row) => row.key,
    create: (row) => {
      const card = slots.list.createDiv({ cls: "ad-projgroup ad-projfolder" });
      update(card, row);
      return card;
    },
    update,
  });
  view._syncEmpty(slots.list, !rows.length, t("还没有项目会话或已登记文件夹"));
}

function manageProjectRoute(p, cwd, notePath, bind = null) {
  const report = error => p.notice?.(error.code === "EPERM"
    ? t("请检查项目写入权限。Windows 创建软链接可能需要开启开发者模式。")
    : error.message, 8000);
  try {
    const route = planProjectRoute({
      cwd, vaultPath: p.vaultPath, notePath,
      get excludedDirs() { return p.settings.delegate?.excludedDirs; },
      get privateNote() {
        const file = notePath && p.app.vault.getAbstractFileByPath(notePath);
        return !file || p.app.metadataCache.getFileCache(file)?.frontmatter?.private === true;
      },
    });
    if (bind && route.remove) {
      p.notice?.(t("更换绑定前，请先在项目菜单中解除项目笔记软链接"));
      return;
    }
    const title = bind ? t("绑定项目笔记") : route.remove ? t("解除项目笔记软链接") : t("创建项目笔记软链接");
    new ConfirmDialogModal(p.app, {
      title, subtitle: route.root,
      checkedLabel: bind ? t("自动注入项目笔记（Codex / DeepSeek Harness）") : "",
      hints: [
        route.target,
        route.remove
          ? t("移除 AGENTS.local.md 和 AGENTS.md 中的读取提示，保留原笔记和其他规则。")
          : t("开启后将在项目根目录创建 AGENTS.local.md 软链接，并向 AGENTS.md 追加提示。DeepSeek Harness 会把笔记载入规则上下文，请只选可信笔记。"),
        !route.remove && t("通过链接编辑会改动原笔记。请勿将链接提交到 Git。笔记改为私密或更换绑定前，请先解除链接。"),
      ],
      cancelText: t("取消"), confirmText: title, focusAction: "cancel",
    }, (confirmed, inject) => {
      if (!confirmed) return;
      bind?.();
      if (bind && !inject) return;
      try {
        route.apply();
        p.notice?.(route.remove ? t("已解除项目笔记软链接") : t("已开启项目笔记自动注入，请在项目目录新开会话"));
      } catch (error) { report(error); }
    }).open();
  } catch (error) {
    if (error.code !== "ROUTE_CONFLICT") bind?.();
    report(error);
  }
}

function patchProjectCard(view, slots, card, row, siblings, savedOrder, days) {
  const { folder, key, group, detail, priority } = row;
  const p = view.plugin;
  const lookupName = folder.rawBaseName || folder.name;
  const collapsed = view.collapsedProjectFolders.has(key);
  const limit = view.projectFolderLimits.get(key) || folder.defaultLimit || 8;
  const openTasks = resolveKernelContext(p).ui?.openProjectTaskBoard;
  const inferred = !folder.isStandalone && resolveProjectNote(p.app, p.settings, { cwd: folder.cwd, project: lookupName });
  const bound = detail.notePath && p.app.vault?.getAbstractFileByPath?.(detail.notePath)?.extension === "md";
  const openNote = (path) => p.app.workspace.openLinkText(path, "", false);
  const edit = (patch) => updateProjects(view, (state) => { state.details[key] = { ...state.details[key], ...patch }; });
  const bind = () => new ProjectNotePicker(p.app, lookupName, (file) => {
    const save = () => {
      edit({ notePath: file.path });
      openNote(file.path);
    };
    if (folder.cwd && !folder.remoteHost) manageProjectRoute(p, folder.cwd, file.path, save);
    else save();
  }).open();
  const index = siblings.indexOf(row);
  const ids = siblings.map((item) => item.key);

  const move = (source, target, after = false) => {
    const reordered = ids.filter((id) => id !== source);
    reordered.splice(reordered.indexOf(target) + Number(after), 0, source);
    if (ids.every((id, i) => id === reordered[i])) return;
    updateProjects(view, (state) => {
      state.order[group] = [...reordered, ...(state.order[group] || []).filter((id) => !ids.includes(id))];
    });
  };
  const canDrop = () => slots.dragged && slots.dragged !== key && ids.includes(slots.dragged);
  const after = (event) => {
    const rect = card.getBoundingClientRect();
    return event.clientY > rect.top + rect.height / 2;
  };
  const clearDrop = () => {
    slots.dropTarget?.removeClass("is-drop-before", "is-drop-after");
    slots.dropTarget = null;
  };
  card.ondragover = (event) => {
    if (!canDrop()) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    if (slots.dropTarget !== card) clearDrop();
    slots.dropTarget = card;
    const below = after(event);
    card.toggleClass("is-drop-before", !below);
    card.toggleClass("is-drop-after", below);
  };
  card.ondragleave = (event) => { if (slots.dropTarget === card && !card.contains(event.relatedTarget)) clearDrop(); };
  card.ondrop = (event) => {
    clearDrop();
    if (!canDrop()) return;
    event.preventDefault();
    event.stopPropagation();
    const source = slots.dragged;
    slots.dragged = null;
    move(source, key, after(event));
  };

  fillProjectFolderCard(view, card, folder, {
    collapsed,
    limit,
    days,
    priority,
    pinned: detail.pinned,
    remark: detail.remark,
    notePath: bound ? detail.notePath : "",
    onOpenNote: !folder.isStandalone ? () => (bound ? openNote(detail.notePath) : bind()) : null,
    onBindNote: bound ? bind : null,
    onProjectRoute: !folder.isStandalone && !folder.remoteHost && folder.cwd
      ? () => manageProjectRoute(p, folder.cwd, detail.notePath || inferred?.path)
      : null,
    onOpenTasks: !folder.isStandalone && typeof openTasks === "function"
      ? () => openTasks({ project: lookupName, cwd: folder.cwd, notePath: inferred?.path || "" })
      : null,
    onToggle: () => {
      if (collapsed) view.collapsedProjectFolders.delete(key);
      else view.collapsedProjectFolders.add(key);
      view.render();
    },
    onShowMore: () => { view.projectFolderLimits.set(key, limit + 12); view.render(); },
    onSyncMirrors: inferred ? async () => {
      if (!folder.registered) {
        p.notice?.(t("请先在「设置 → 委派 → 项目文件夹」登记「{name}」，再同步会话镜像到项目笔记", { name: lookupName }), 6000);
        return;
      }
      const added = await p.autoLog?.syncProjectNoteMirrorsFor?.(lookupName, folder.cwd);
      p.notice?.(added ? t("已把今日 {n} 条会话挂到项目笔记", { n: added }) : t("今日该项目的会话已经都挂上了"), 5000);
    } : null,
    onEditRemark: !folder.isStandalone ? () => new ProjectInputModal(p.app, {
      title: lookupName,
      label: t("项目备注"),
      value: detail.remark,
      onSave: (remark) => edit({ remark }),
    }).open() : null,
    onPin: !folder.isStandalone ? () => edit({
      pinned: !detail.pinned,
      folder: detail.pinned ? null : { id: folder.id, name: lookupName, cwd: folder.cwd, remoteHost: folder.remoteHost },
    }) : null,
    priorities: PRIORITIES,
    onPriority: (value) => edit({ priority: value }),
    onDragStart: !folder.isStandalone && ids.length > 1 ? (event) => {
      slots.dragged = key;
      event.dataTransfer.setData(PROJECT_DRAG, key);
      event.dataTransfer.effectAllowed = "move";
    } : null,
    onDragEnd: () => { slots.dragged = null; clearDrop(); },
    onMoveUp: index > 0 && !folder.isStandalone ? () => move(key, ids[index - 1]) : null,
    onMoveDown: index < ids.length - 1 && !folder.isStandalone ? () => move(key, ids[index + 1], true) : null,
    onResetOrder: savedOrder?.length ? () => updateProjects(view, (state) => { delete state.order[group]; }) : null,
    onRemoveFolder: !folder.isStandalone ? () => edit({ hidden: folder.name }) : null,
  });
}
