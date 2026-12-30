// Modal for creating a brand-new project (vault note only, local folder, or both).
import { Modal } from "obsidian";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { canPickNativeFolder, pickNativeFolder } from "../../projects/folders.js";
import { defaultProjectNotePath } from "../../projects/task-model.js";
import { focusLater, renderModalHead } from "../ui-primitives.js";

/**
 * Create a new project directly from Project Task Board or Sidebar Projects.
 */
export class CreateProjectModal extends Modal {
  constructor(app, plugin, { index = null, onCreated = null } = {}) {
    super(app);
    this.plugin = plugin;
    this.index = index;
    this.onCreated = onCreated;
  }

  onOpen() {
    this.modalEl?.addClass?.("ad-projmeta-dialog");
    const el = this.contentEl;
    el.empty();
    el.addClass("ad-modal", "ad-projmeta-modal", "ad-ptb-create-modal");
    renderModalHead(el, {
      title: t("新建项目"),
      subtitle: t("可仅创建项目笔记（双端可用），或同时绑定/新建本地工作目录"),
    });

    const isMobile = process.platform === "mobile" || Boolean(this.app?.isMobile);
    const defaultFolder = this.app?.fileManager?.getNewFileParent?.("")?.path || "";
    const form = el.createDiv({ cls: "ad-form" });

    const nameField = form.createDiv({ cls: "ad-field" });
    nameField.createDiv({ cls: "ad-field__label", text: t("项目名称") });
    const nameInput = nameField.createEl("input", {
      cls: "ad-input",
      attr: { type: "text", placeholder: t("例如：Orbit") },
    });
    this._nameInput = nameInput;

    const noteField = form.createDiv({ cls: "ad-field" });
    const noteToggleRow = noteField.createEl("label", { cls: "ad-ptb-create__check" });
    const createNoteChk = noteToggleRow.createEl("input", { attr: { type: "checkbox" } });
    createNoteChk.checked = true;
    noteToggleRow.createSpan({ text: t("创建项目笔记") });
    const notePathInput = noteField.createEl("input", {
      cls: "ad-input",
      attr: { type: "text", placeholder: defaultFolder ? `${defaultFolder}/Project.md` : "Project.md" },
    });
    this._createNoteChk = createNoteChk;
    this._notePathInput = notePathInput;
    let notePathTouched = false;
    notePathInput.addEventListener("input", () => { notePathTouched = true; });
    createNoteChk.addEventListener("change", () => {
      notePathInput.disabled = !createNoteChk.checked;
    });

    const cwdField = form.createDiv({ cls: "ad-field" });
    cwdField.createDiv({ cls: "ad-field__label", text: t("本地工作目录（可选）") });
    const cwdRow = cwdField.createDiv({ cls: "ad-ptb-create__row" });
    const cwdInput = cwdRow.createEl("input", {
      cls: "ad-input",
      attr: { type: "text", placeholder: t("留空则创建纯笔记项目") },
    });
    this._cwdInput = cwdInput;
    if (canPickNativeFolder({ app: this.app })) {
      const browseBtn = cwdRow.createEl("button", {
        cls: "ad-btn ad-btn--ghost",
        text: t("浏览…"),
        attr: { type: "button" },
      });
      browseBtn.addEventListener("click", async () => {
        const picked = await pickNativeFolder(cwdInput.value.trim() || resolveKernelContext(this.plugin).host.vaultPath || "", { app: this.app });
        if (picked) {
          cwdInput.value = picked;
          if (!nameInput.value.trim()) {
            const leaf = picked.replace(/\\/g, "/").replace(/\/+$/, "").split("/").pop() || "";
            if (leaf) {
              nameInput.value = leaf;
              syncDefaultNotePath();
            }
          }
        }
      });
    }

    let createFolderChk = null;
    if (!isMobile) {
      const folderToggleRow = cwdField.createEl("label", { cls: "ad-ptb-create__check" });
      createFolderChk = folderToggleRow.createEl("input", { attr: { type: "checkbox" } });
      createFolderChk.checked = true;
      folderToggleRow.createSpan({ text: t("目录不存在时自动创建") });
    }
    this._createFolderChk = createFolderChk;

    const syncDefaultNotePath = () => {
      if (notePathTouched) return;
      const n = nameInput.value.trim();
      notePathInput.value = n
        ? defaultProjectNotePath({ name: n, cwd: cwdInput.value.trim() }, { defaultFolder })
        : "";
    };
    nameInput.addEventListener("input", syncDefaultNotePath);

    const errorEl = el.createDiv({ cls: "ad-ptb-create__error", attr: { role: "alert" } });
    errorEl.hidden = true;
    this._errorEl = errorEl;

    const foot = el.createDiv({ cls: "ad-modalfoot" });
    const cancelBtn = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    cancelBtn.onclick = () => this.close();
    const submitBtn = foot.createEl("button", { cls: "ad-btn ad-btn--cta", text: t("创建项目"), attr: { type: "button" } });
    this._submitBtn = submitBtn;

    const submit = async () => {
      const name = nameInput.value.trim();
      const createNote = Boolean(createNoteChk.checked);
      const notePath = notePathInput.value.trim();
      const cwd = cwdInput.value.trim();
      const createFolder = Boolean(createFolderChk?.checked);
      errorEl.hidden = true;
      errorEl.textContent = "";
      submitBtn.disabled = true;
      try {
        const createFn = this.index?.createProject
          ? (payload) => this.index.createProject(payload)
          : (payload) => resolveKernelContext(this.plugin).ui.createProject(payload);
        const res = await createFn({ name, notePath, cwd, createNote, createFolder });
        await this.onCreated?.(res);
        this.close();
      } catch (err) {
        errorEl.textContent = err?.message || String(err);
        errorEl.hidden = false;
      } finally {
        submitBtn.disabled = false;
      }
    };

    submitBtn.onclick = () => void submit();
    for (const inp of [nameInput, notePathInput, cwdInput]) {
      inp.addEventListener("keydown", (e) => {
        if (e.key === "Enter" && !e.isComposing) {
          e?.preventDefault?.();
          void submit();
        }
      });
    }
    focusLater(nameInput);
  }

  onClose() {
    this.contentEl.empty();
  }
}

/** Open CreateProjectModal and return the modal instance. */
export function openCreateProjectModal(app, plugin, opts = {}) {
  const modal = new CreateProjectModal(app, plugin, opts);
  modal.open();
  return modal;
}
