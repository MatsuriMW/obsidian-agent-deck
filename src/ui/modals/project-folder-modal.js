// Modal helpers for adding and persisting sidebar project folders.
import { Modal } from "obsidian";
import { t } from "../../i18n.js";
import {
  ensureSidebarProjects,
  overlapsJournalLink,
  canLinkJournalFolder,
  journalFolderLinks,
  patchSidebarProjectDetail,
  projectFolderEntries,
  readSidebarProjectDetail,
  rememberProjectFolder,
  sameFolder,
  canPickNativeFolder,
  folderExists,
  normalizeProjectFolder,
  pickNativeFolder,
  sidebarProjectKey,
} from "../../project-folders.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

/**
 * Mutate `settings.ui.sidebarProjects`, save settings, and re-render active views.
 * @param {object} plugin
 * @param {(state: object) => void} change
 * @param {(() => void)|null} [onAfter]
 */
export function mutateSidebarProjects(plugin, change, onAfter = null) {
  const ctx = resolveKernelContext(plugin);
  change(ensureSidebarProjects(ctx.host.settings));
  ctx.host.saveSettings?.();
  for (const view of ctx.ui?.views || []) view.render?.();
  onAfter?.();
}

export class ProjectInputModal extends Modal {
  constructor(app, { title, label, value = "", folder = false, defaultPath = "", projects = [], links = [], onUnlink, onSave }) {
    super(app);
    Object.assign(this, { inputTitle: title, label, value, folder, defaultPath, projects, links, onUnlink, onSave });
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
    let target;
    if (this.projects.length) {
      const destination = el.createEl("label", { cls: "ad-field" });
      destination.createSpan({ cls: "ad-field__label", text: t("项目归属") });
      target = destination.createEl("select", { cls: "ad-input" });
      target.createEl("option", { text: t("新增独立项目文件夹") });
      for (const project of this.projects) {
        target.createEl("option", { text: t("归入已有项目") + " · " + project.name });
      }
      const preview = el.createDiv({ cls: "ad-muted" });
      target.onchange = () => {
        const entry = this.projects[target.selectedIndex - 1];
        preview.textContent = entry ? t("仅关联目录，保留原派发路径") + " · " + entry.path : "";
      };
    }
    for (const link of this.links) {
      const row = el.createDiv({ cls: "ad-field" });
      row.createSpan({ text: link.source + " → " + link.name });
      const remove = row.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("解除关联"), attr: { type: "button" } });
      remove.onclick = () => {
        remove.textContent = t("确认解除关联");
        remove.onclick = () => { this.onUnlink(link); this.close(); };
      };
    }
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
      const message = this.onSave(input.value.trim(), target && this.projects[target.selectedIndex - 1]);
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

/**
 * Open modal to add/restore a local project folder in `sidebarProjects`.
 * @param {object} p
 * @param {string} value
 * @param {(() => void)|null} [onAdded]
 */
export function openAddProjectFolder(p, value, onAdded = null) {
  new ProjectInputModal(p.app, {
    title: t("添加项目文件夹"),
    value,
    label: t("本地文件夹路径"),
    folder: true,
    defaultPath: value || p.vaultPath,
    projects: projectFolderEntries(p.settings).filter(entry => !readSidebarProjectDetail(sidebarProjectKey({ cwd: entry.path }), { cwd: entry.path }, p.settings.ui?.sidebarProjects?.details)?.hidden),
    links: value ? [] : journalFolderLinks(p.settings),
    onUnlink: link => mutateSidebarProjects(p, current => {
      current.journalLinks = journalFolderLinks(p.settings).filter(item => item !== link);
    }, onAdded),
    onSave: (val, target) => {
      const cwd = normalizeProjectFolder(val);
      if (!cwd || !folderExists(cwd)) return t("目录不存在：{path}", { path: val });
      if (target) {
        const link = { source: cwd, ...target };
        if (!canLinkJournalFolder(p.settings, link)) return t("项目已变化或目录与现有归属重叠，请重新选择");
        mutateSidebarProjects(p, current => {
          current.journalLinks = [...journalFolderLinks(p.settings), link];
        }, onAdded);
        return;
      }
      if (overlapsJournalLink(p.settings, cwd)) return t("项目已变化或目录与现有归属重叠，请重新选择");
      const key = sidebarProjectKey({ cwd });
      const state = p.settings.ui?.sidebarProjects;
      const entries = projectFolderEntries(p.settings);
      const alreadyRegistered = entries.some((e) => sameFolder(e.path, cwd));
      const inLegacyFolders = Boolean(state?.folders?.some((folderPath) => sameFolder(folderPath, cwd)));
      if (!alreadyRegistered || inLegacyFolders || readSidebarProjectDetail(key, { cwd }, state?.details)?.hidden) {
        mutateSidebarProjects(p, (current) => {
          if (!alreadyRegistered) {
            const posix = cwd.replace(/\\/g, "/").replace(/\/+$/, "");
            const base = posix.split("/").filter(Boolean).at(-1) || posix;
            const parent = posix.split("/").filter(Boolean).at(-2) || "";
            const taken = new Set(Object.keys(p.settings.projectFolders || {}).map((k) => k.toLowerCase()));
            const label = !taken.has(base.toLowerCase()) ? base : (parent && !taken.has(`${base} (${parent})`.toLowerCase()) ? `${base} (${parent})` : base);
            rememberProjectFolder(p.settings, label, cwd);
          }
          if (Array.isArray(current.folders)) current.folders = current.folders.filter((f) => !sameFolder(f, cwd));
          patchSidebarProjectDetail(current.details, key, { cwd }, (prev) => {
            delete prev.hidden;
            return prev;
          });
        }, onAdded);
      }
    },
  }).open();
}
