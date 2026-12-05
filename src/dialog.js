// Agent Deck — shared confirmation/archive modals and dialog barrel re-exports.

import { Menu, Modal } from "obsidian";
import { DEFAULTS, dayKeyToday } from "./constants.js";
import { setLucide } from "./icons.js";
import { archivePath } from "./journal-archive.js";
import { updateDailyWorklog, WORKLOG_DIR, worklogDayFromFile, worklogProviders } from "./daily-worklog.js";
import { focusLater, renderModalHead } from "./ui-primitives.js";
import { t } from "./i18n.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

export {
  collectFolderOptions,
  resolveTaskProjectState,
  projectNameForSelection,
  validateSelectedProjectState,
  renderProjectFolderPicker,
} from "./project-folder-picker.js";

export {
  DelegateOptionsModal,
  ConfirmSendModal,
  FollowUpModal,
  workModeOptions,
  defaultWorkMode,
} from "./delegate-modals.js";
export function openJournalMore(plugin, event) {
  event.stopPropagation();
  const menu = new Menu();
  menu.setUseNativeMenu?.(false);
  menu.addItem(item => item.setTitle(t("工作日志")).setIcon("file-text").onClick(() => {
    new DailyWorklogModal(resolveKernelContext(plugin).host.app, plugin).open();
  }));
  const rect = event.currentTarget.getBoundingClientRect();
  menu.showAtPosition({ x: rect.left, y: rect.bottom });
}

class DailyWorklogModal extends Modal {
  constructor(app, plugin) { super(app); this.plugin = plugin; }

  onOpen() {
    const { host } = resolveKernelContext(this.plugin);
    const { contentEl, modalEl } = this;
    modalEl.addClass("ad-send-modal");
    contentEl.addClass("ad-modal", "ad-send");
    renderModalHead(contentEl, { title: t("工作日志"), subtitle: t("每日日报保存到 {dir}", { dir: WORKLOG_DIR }) });

    const today = dayKeyToday(host.settings);
    const opened = worklogDayFromFile(host.app, host.settings, host.app.workspace.getActiveFile()) || today;
    const dayField = contentEl.createEl("label", { cls: "ad-field" });
    dayField.createDiv({ cls: "ad-field__label", text: t("日志日期") });
    const dayInput = dayField.createEl("input", { cls: "ad-input", attr: { type: "date", max: today.replace(/_/g, "-") } });
    dayInput.value = opened.replace(/_/g, "-");

    const agentField = contentEl.createEl("label", { cls: "ad-field" });
    agentField.createDiv({ cls: "ad-field__label", text: t("工作日志 Agent") });
    const provider = agentField.createEl("select", { cls: "ad-input" });
    for (const item of worklogProviders()) provider.createEl("option", { value: item.id, text: item.label });
    provider.value = host.settings.dailyWorklog?.provider || "codex";

    const feedback = contentEl.createDiv({ cls: "ad-hint", attr: { role: "status" } });
    const foot = contentEl.createDiv({ cls: "ad-send__foot" });
    const buttons = foot.createDiv({ cls: "ad-send__btns" });
    const run = buttons.createEl("button", { cls: "ad-btn ad-send__go", text: t("生成或更新"), attr: { type: "button" } });
    run.onclick = async () => {
      provider.disabled = dayInput.disabled = run.disabled = true;
      try {
        if (!provider.value) throw new Error(t("请先选择工作日志 Agent"));
        const picked = String(dayInput.value || "").trim();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(picked)) throw new Error(t("请选择日志日期"));
        const day = picked.replace(/-/g, "_");
        if (day > today) throw new Error(t("日志日期不能晚于今天"));
        feedback.setText(t("正在更新工作日志…"));
        if (provider.value !== host.settings.dailyWorklog?.provider) {
          host.settings.dailyWorklog = { provider: provider.value };
          await host.saveSettings();
        }
        const file = await updateDailyWorklog(this.plugin, { day });
        if (file) await host.app.workspace.getLeaf(true).openFile(file);
        this.close();
      } catch (error) {
        feedback.setText(error.message);
      } finally {
        provider.disabled = dayInput.disabled = run.disabled = false;
      }
    };
  }

  onClose() { this.contentEl.empty(); }
}

// Pick where finished AI blocks go. The order (prepend/append) lives in the
// settings; this sheet only chooses the file, defaulting to the last used one.
export class ArchiveTargetModal extends Modal {
  constructor(app, plugin, file, base, plan) {
    super(app);
    this.plugin = plugin;
    this.file = file;
    this.base = base;
    this.plan = plan;
    this.path = resolveKernelContext(plugin).host.settings.doneArchivePath || DEFAULTS.doneArchivePath;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass("ad-send-modal");
    contentEl.addClass("ad-modal", "ad-send");

    const head = contentEl.createDiv({ cls: "ad-send__head" });
    const tt = head.createDiv({ cls: "ad-send__titles" });
    tt.createDiv({ cls: "ad-send__title", text: t("归档已完成的日志") });
    tt.createDiv({ cls: "ad-send__sub", text: this.file.path });

    const count = (this.plan.done || []).filter((entry) => entry.ai).length;
    const meta = contentEl.createDiv({ cls: "ad-send__meta" });
    meta.createSpan({ text: t("{n} 个已完成的 AI 任务将被移出这篇日记", { n: count }) });

    const field = contentEl.createDiv({ cls: "ad-field" });
    field.createDiv({ cls: "ad-field__label", text: t("归档到哪个文件") });
    const input = field.createEl("input", { cls: "ad-input ad-input--wide", attr: { type: "text", spellcheck: "false", placeholder: DEFAULTS.doneArchivePath } });
    input.value = this.path;
    const error = field.createDiv({ cls: "ad-hint" });

    const order = resolveKernelContext(this.plugin).host.settings.archiveOrder === "append" ? t("追加到文件末尾") : t("插到文件开头");
    field.createDiv({ cls: "ad-hint", text: t("写入顺序：{order}（在 设置 → 记录 里改）", { order }) });

    // Vault suggestions; the first few matches are enough, the field stays free text.
    const sugg = contentEl.createDiv({ cls: "ad-hint" });
    const files = this.app.vault.getMarkdownFiles().map((f) => f.path).sort();
    const render = () => {
      sugg.empty();
      const q = input.value.trim().toLowerCase();
      const hits = files.filter((p) => !q || p.toLowerCase().includes(q)).slice(0, 6);
      for (const p of hits) {
        if (p === input.value.trim()) continue;
        const b = sugg.createEl("button", { cls: "ad-btn ad-btn--ghost", text: p });
        b.onclick = (e) => { e.preventDefault(); input.value = p; render(); };
      }
    };
    input.addEventListener("input", render);
    render();

    const foot = contentEl.createDiv({ cls: "ad-send__foot" });
    const btns = foot.createDiv({ cls: "ad-send__btns" });
    btns.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消") }).onclick = () => this.close();
    const go = btns.createEl("button", { cls: "ad-btn ad-send__go" });
    setLucide(go.createSpan({ cls: "ad-btn__icon" }), "archive");
    go.createSpan({ text: t("归档") });
    go.onclick = () => {
      let target;
      try { target = archivePath(input.value); } catch (e) { error.setText(e.message); return; }
      this.close();
      resolveKernelContext(this.plugin).journal.archiveJournalTo(this.file, this.base, this.plan, target);
    };
    focusLater(input);
  }

  onClose() { this.contentEl.empty(); }
}

/** Shared two-choice confirmation dialog used by API consent and journal marker repair prompts. */
export class ConfirmDialogModal extends Modal {
  constructor(app, {
    title = "",
    subtitle = "",
    hints = [],
    cancelText = "",
    confirmText = "",
    cancelCls = "ad-btn ad-btn--ghost",
    confirmCls = "ad-btn ad-btn--cta",
    focusAction = "confirm",
  } = {}, resolve = () => {}) {
    super(app);
    this._cfg = { title, subtitle, hints, cancelText, confirmText, cancelCls, confirmCls, focusAction };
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
    const row = el.createDiv({ cls: "ad-modalfoot ad-btnrow" });
    const cancelBtn = row.createEl("button", { cls: this._cfg.cancelCls, text: this._cfg.cancelText, attr: { type: "button" } });
    cancelBtn.onclick = () => { this.choice = false; this.close(); };
    const confirmBtn = row.createEl("button", { cls: this._cfg.confirmCls, text: this._cfg.confirmText, attr: { type: "button" } });
    confirmBtn.onclick = () => { this.choice = true; this.close(); };
    focusLater(this._cfg.focusAction === "cancel" ? cancelBtn : confirmBtn);
  }

  onClose() { this.resolve(this.choice); this.contentEl.empty(); }
}

export class ApiConsentModal extends ConfirmDialogModal {
  constructor(app, message, resolve) {
    super(app, {
      title: t("要调用 API 吗"),
      subtitle: message,
      cancelText: t("这次不用"),
      confirmText: t("允许"),
      cancelCls: "ad-btn ad-btn--cta",
      confirmCls: "ad-btn ad-btn--ghost",
      focusAction: "cancel", // 回车误触不该把钱花掉
    }, resolve);
  }
}

export class JournalMarkerModal extends ConfirmDialogModal {
  constructor(app, { mode, firstTime, notes }, resolve) {
    const rebuild = mode === "rebuild";
    const hints = [];
    if (notes?.length) hints.push(t("涉及：{notes}", { notes: notes.join("、") }));
    if (firstTime) {
      hints.push(t("整理日志靠一组隐藏标记和 --- 分割线认「正在做 / 还要做 / 已完成」三个分区。这些标记被删掉、被复制串行或跟着正文一起挪动时，整理会停下来，不会自己猜着搬内容。"));
    }
    super(app, {
      title: t("日记分区标记不完整"),
      subtitle: rebuild
        ? t("这篇日记的 AI 分区标记已经补不回来了。要按任务关键字重新分一次区吗？正文一行不删，只重新归区。")
        : t("这篇日记的 AI 分区标记被删掉或串行了一部分。插件不会猜内容该归哪一区，所以刚才没动原文。"),
      hints,
      cancelText: t("我自己改"),
      confirmText: rebuild ? t("帮我重建分区") : t("帮我补齐分区"),
    }, resolve);
  }
}

// API 会算钱：自动整理 / 润色真要调用 API 前先问一句。
export function askApiConsentInApp(app, message) {
  return new Promise((resolve) => { new ApiConsentModal(app, message, resolve).open(); });
}

// 日记分区标记被删/串行时，整理会停下来。这里问一句要不要补（补不了就重建），第一次顺带解释标记规则。
export function askJournalMarkerRepair(app, { mode = "repair", firstTime = false, notes = [] } = {}) {
  return new Promise((resolve) => { new JournalMarkerModal(app, { mode, firstTime, notes }, resolve).open(); });
}
