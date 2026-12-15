// Modal helpers for adding and persisting sidebar project folders.
import { Modal } from "obsidian";
import { t } from "../../i18n.js";
import { canPickNativeFolder, folderExists, normalizeProjectFolder, pickNativeFolder, sidebarProjectKey } from "../../project-folders.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

/**
 * Mutate `settings.ui.sidebarProjects`, save settings, and re-render active views.
 * @param {object} plugin
 * @param {(state: object) => void} change
 * @param {(() => void)|null} [onAfter]
 */
export function mutateSidebarProjects(plugin, change, onAfter = null) {
  const ctx = resolveKernelContext(plugin);
  const ui = ctx.host.settings.ui ||= {};
  const state = ui.sidebarProjects ||= { version: 1, folders: [], details: {}, order: {} };
  change(state);
  ctx.host.saveSettings?.();
  for (const view of ctx.ui?.views || []) view.render?.();
  onAfter?.();
}

export class ProjectInputModal extends Modal {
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
    onSave: (val) => {
      const cwd = normalizeProjectFolder(val);
      if (!cwd || !folderExists(cwd)) return t("目录不存在：{path}", { path: val });
      const key = sidebarProjectKey({ cwd });
      const state = p.settings.ui?.sidebarProjects;
      const manual = state?.folders.some((folderPath) => sidebarProjectKey({ cwd: folderPath }) === key);
      if (!manual || state?.details[key]?.hidden) {
        mutateSidebarProjects(p, (current) => {
          if (!manual) current.folders.push(cwd);
          if (current.details[key]) delete current.details[key].hidden;
        }, onAdded);
      }
    },
  }).open();
}
