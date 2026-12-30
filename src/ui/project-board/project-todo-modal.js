// Dedicated TODO destination modal (bind existing / create project note / add to today's journal)
// and board TODO creation flow for single-project & cross-project workbenches.
import * as obsidian from "obsidian";
import { t } from "../../i18n.js";
import { VaultNotePickerModal } from "./project-meta-modal.js";
import { defaultProjectNotePath } from "../../projects/task-model.js";
import { focusLater, renderModalHead } from "../ui-primitives.js";
import { patchText } from "../../core/ui-reactive.js";

const { Modal } = obsidian;
const FuzzyPicker = obsidian.FuzzySuggestModal || Modal;

/**
 * Pick a target project when submitting quick-add TODO from multi-project `全部项目` mode.
 */
export class TodoProjectPickerModal extends FuzzyPicker {
  constructor(app, projects = [], onChoose = null) {
    super(app);
    this.projects = Array.isArray(projects) ? projects : [];
    this.onChoose = onChoose;
    this.setPlaceholder?.(t("搜索目标项目…"));
  }
  getItems() {
    return this.projects;
  }
  getItemText(proj) {
    if (!proj) return "";
    return proj.notePath ? `${proj.name} · ${proj.notePath}` : String(proj.name || proj.id || "");
  }
  onChooseItem(proj) {
    if (proj) this.onChoose?.(proj);
  }
}

/**
 * Prompt the user when adding a TODO to a project without a bound project note:
 * bind an existing note, create a new project note, or add to today's journal.
 */
export class TodoDestinationModal extends Modal {
  constructor(app, {
    project,
    todoText = "",
    defaultNotePath = "",
    onBindNote,
    onCreateNote,
    onAddToJournal,
  } = {}) {
    super(app);
    this.project = project;
    this.todoText = todoText;
    this.defaultNotePath = defaultNotePath;
    this.onBindNote = onBindNote;
    this.onCreateNote = onCreateNote;
    this.onAddToJournal = onAddToJournal;
  }

  onOpen() {
    this.modalEl?.addClass?.("ad-projmeta-dialog");
    const el = this.contentEl;
    el.empty();
    el.addClass("ad-modal", "ad-projmeta-modal", "ad-tododest-modal");
    renderModalHead(el, {
      title: t("尚未绑定项目笔记"),
      subtitle: t("项目「{name}」还没有绑定项目笔记，请选择添加方式", { name: this.project?.name || "" }),
    });

    const preview = el.createDiv({ cls: "ad-card ad-tododest__preview" });
    preview.createDiv({ cls: "ad-card__title", text: `TODO: ${this.todoText}` });

    const errorEl = el.createDiv({ cls: "ad-tododest__error", attr: { role: "alert" } });
    errorEl.hidden = true;
    this._errorEl = errorEl;

    const bindCard = el.createDiv({ cls: "ad-card ad-tododest__option" });
    const bindHead = bindCard.createDiv({ cls: "ad-card__head" });
    bindHead.createDiv({ cls: "ad-card__title", text: t("绑定已有项目笔记") });
    bindHead.createDiv({ cls: "ad-card__sub", text: t("从库内选择一篇笔记作为该项目的长期项目笔记，并将此 TODO 写入其中") });
    const bindBtn = bindCard.createEl("button", { cls: "ad-btn ad-btn--cta", text: t("绑定已有项目笔记并添加"), attr: { type: "button" } });
    this._bindBtn = bindBtn;

    const createCard = el.createDiv({ cls: "ad-card ad-tododest__option" });
    const createHead = createCard.createDiv({ cls: "ad-card__head" });
    createHead.createDiv({ cls: "ad-card__title", text: t("新建项目笔记") });
    createHead.createDiv({ cls: "ad-card__sub", text: t("创建并自动绑定一篇新的项目笔记，并将此 TODO 写入其中") });
    const createRow = createCard.createDiv({ cls: "ad-tododest__createrow" });
    const pathInput = createRow.createEl("input", {
      cls: "ad-input ad-tododest__pathinput",
      attr: { type: "text", placeholder: this.defaultNotePath || "Project.md" },
    });
    pathInput.value = this.defaultNotePath || "";
    this._createInput = pathInput;
    const createBtn = createRow.createEl("button", { cls: "ad-btn", text: t("新建项目笔记并添加"), attr: { type: "button" } });
    this._createBtn = createBtn;

    const foot = el.createDiv({ cls: "ad-modalfoot" });
    const journalBtn = foot.createEl("button", { cls: "ad-btn", text: t("添加到今日日记"), attr: { type: "button" } });
    this._journalBtn = journalBtn;
    const cancelBtn = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    cancelBtn.onclick = () => this.close();

    const controls = [bindBtn, createBtn, journalBtn, pathInput];
    const runAction = async (fn) => {
      for (const c of controls) c.disabled = true;
      errorEl.hidden = true;
      errorEl.textContent = "";
      try {
        const ok = await fn();
        if (ok) this.close();
        return Boolean(ok);
      } catch (err) {
        errorEl.textContent = err?.message || String(err);
        errorEl.hidden = false;
        return false;
      } finally {
        for (const c of controls) c.disabled = false;
      }
    };

    bindBtn.onclick = () => new VaultNotePickerModal(this.app, this.project?.name || "", (pickedPath) => {
      if (pickedPath) void runAction(() => this.onBindNote?.(pickedPath));
    }).open();

    const submitCreate = () => runAction(() => this.onCreateNote?.(pathInput.value.trim()));
    createBtn.onclick = submitCreate;
    pathInput.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && !e.isComposing) {
        e?.preventDefault?.();
        void submitCreate();
      }
    });
    journalBtn.onclick = () => runAction(() => this.onAddToJournal?.());
    focusLater(bindBtn);
  }

  onClose() { this.contentEl.empty(); }
}

/** Open TodoDestinationModal for an unbound project TODO submission. */
function openTodoDestinationModal(app, opts) {
  const modal = new TodoDestinationModal(app, opts);
  modal.open();
  return modal;
}

/**
 * Add a TODO for `curProj`: writes straight to its bound project note, or opens the
 * 3-option destination modal (bind existing note / create project note / add to today's journal).
 */
export async function addBoardTodoForProject(board, curProj, rawTitle, {
  keyword = "TODO",
  agent = "",
  onCommitted = null,
} = {}) {
  const val = String(rawTitle || "").trim();
  if (!val || !curProj || typeof board?._index?.addTodo !== "function") return false;
  const finish = async (ok, toastMsg) => {
    if (!ok) return false;
    patchText(board._errorEl, "");
    if (board._errorEl) board._errorEl.hidden = true;
    onCommitted?.();
    if (toastMsg) board._showUndoToast?.(toastMsg);
    if (!board._closed) await board.refresh();
    return true;
  };
  if (curProj.notePath) {
    const ok = keyword === "TODO" && !agent
      ? await board._index.addTodo(curProj, val)
      : await board._index.addTodo(curProj, val, { keyword, agent });
    return finish(ok, t("已添加 TODO 到项目笔记"));
  }

  const defaultFolder = board.app?.fileManager?.getNewFileParent?.("")?.path || "";
  const defaultNotePath = defaultProjectNotePath(curProj, { defaultFolder });
  const commitToNote = async (boundRes, created = false) => {
    if (!boundRes?.path) return false;
    const ok = await board._index.addTodo({ ...curProj, notePath: boundRes.path }, val, {
      keyword,
      agent,
      target: "project",
    });
    if (!ok) return false;
    if (board._selection && !board._lastSnapshot?.project?.isAll) {
      board._selection.notePath = boundRes.path;
    }
    return finish(true, created ? t("已创建项目笔记并添加 TODO") : t("已绑定项目笔记并添加 TODO"));
  };
  openTodoDestinationModal(board.app, {
    project: curProj,
    todoText: val,
    defaultNotePath,
    onBindNote: async (notePath) => {
      if (typeof board._index.bindProjectNote !== "function") return false;
      return commitToNote(await board._index.bindProjectNote(curProj, notePath), false);
    },
    onCreateNote: async (notePath) => {
      if (typeof board._index.createProjectNote !== "function") return false;
      const res = await board._index.createProjectNote(curProj, { path: notePath });
      return commitToNote(res, Boolean(res?.created));
    },
    onAddToJournal: async () => finish(
      await board._index.addTodo(curProj, val, { keyword, agent, target: "journal" }),
      t("已添加 TODO 到今日日记"),
    ),
  });
  return false;
}
