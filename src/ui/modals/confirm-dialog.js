import { Modal } from "obsidian";
import { focusLater, renderModalHead } from "../ui-primitives.js";

export class ConfirmDialogModal extends Modal {
  constructor(app, {
    title = "",
    subtitle = "",
    hints = [],
    checkedLabel = "",
    defaultChecked = true,
    cancelText = "",
    confirmText = "",
    cancelCls = "ad-btn ad-btn--ghost",
    confirmCls = "ad-btn ad-btn--cta",
    focusAction = "confirm",
  } = {}, resolve = () => {}) {
    super(app);
    this._cfg = { title, subtitle, hints, checkedLabel, defaultChecked, cancelText, confirmText, cancelCls, confirmCls, focusAction };
    this.choice = false;
    this.resolve = resolve;
  }

  onOpen() {
    const el = this.contentEl;
    el.addClass("ad-modal");
    renderModalHead(el, { title: this._cfg.title, subtitle: this._cfg.subtitle });
    for (const hint of this._cfg.hints || []) {
      if (hint) el.createDiv({ cls: "ad-hint" }).setText(hint);
    }
    if (this._cfg.checkedLabel) {
      const label = el.createEl("label", { cls: "ad-field" });
      this.checkbox = label.createEl("input", { attr: { type: "checkbox" } });
      this.checkbox.checked = Boolean(this._cfg.defaultChecked);
      label.createSpan({ text: this._cfg.checkedLabel });
    }
    const row = el.createDiv({ cls: "ad-modalfoot ad-btnrow" });
    const cancelBtn = row.createEl("button", { cls: this._cfg.cancelCls, text: this._cfg.cancelText, attr: { type: "button" } });
    cancelBtn.onclick = () => { this.choice = false; this.close(); };
    const confirmBtn = row.createEl("button", { cls: this._cfg.confirmCls, text: this._cfg.confirmText, attr: { type: "button" } });
    confirmBtn.onclick = () => { this.choice = true; this.close(); };
    focusLater(this._cfg.focusAction === "cancel" ? cancelBtn : confirmBtn);
  }

  onClose() { this.resolve(this.choice, this.checkbox?.checked); this.contentEl.empty(); }
}
