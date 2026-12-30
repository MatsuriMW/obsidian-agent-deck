// Shared vault Markdown note & folder fuzzy pickers reused across project rules, TODO destination, sidebar, and journal setup.

import * as obsidian from "obsidian";
import { t } from "../../i18n.js";
import { projectKey } from "../../projects/folders.js";

const { Modal } = obsidian;
const FuzzyPicker = obsidian.FuzzySuggestModal || Modal;

/**
 * Pick a Markdown note from the vault.
 * When `projectName` is provided, matching basenames are ranked first.
 */
export class VaultNotePickerModal extends FuzzyPicker {
  constructor(app, projectName = "", onChoose = null, { placeholder = "", returnFile = false } = {}) {
    super(app);
    this.projectKey = projectKey(projectName || "");
    this.onChoose = onChoose;
    this.returnFile = Boolean(returnFile);
    this.setPlaceholder?.(placeholder || t("搜索库内笔记…"));
  }

  getItems() {
    const files = this.app?.vault?.getMarkdownFiles?.() || [];
    const k = this.projectKey;
    if (!k) return [...files].sort((a, b) => a.path.localeCompare(b.path));
    const rank = (f) => {
      const fKey = projectKey(f.basename);
      if (fKey === k) return 0;
      return fKey && (fKey.includes(k) || k.includes(fKey)) ? 1 : 2;
    };
    return [...files].sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
  }

  getItemText(file) { return file.path; }

  onChooseItem(file) {
    this.onChoose?.(this.returnFile ? file : file.path);
  }
}

/**
 * Pick a folder path from the vault.
 */
export class VaultFolderPickerModal extends FuzzyPicker {
  constructor(app, onChoose = null, { placeholder = "" } = {}) {
    super(app);
    this.onChoose = onChoose;
    this.setPlaceholder?.(placeholder || t("搜索库内参考文件夹…"));
  }

  getItems() {
    const files = this.app?.vault?.getAllLoadedFiles?.() || [];
    return files
      .filter((f) => Array.isArray(f?.children) && f.path && f.path !== "/")
      .map((f) => f.path)
      .sort((a, b) => a.localeCompare(b));
  }

  getItemText(p) { return p; }
  onChooseItem(p) { this.onChoose?.(p); }
}
