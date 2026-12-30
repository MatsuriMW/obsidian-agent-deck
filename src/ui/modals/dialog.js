// Agent Deck — shared confirmation/archive modals and dialog barrel re-exports.

import { resolveDataPaths } from "../../data-paths.js";
import { Menu, Modal } from "obsidian";
import { ConfirmDialogModal } from "./confirm-dialog.js";
export { ConfirmDialogModal };
import { dayKeyToday, resolveRecordRules } from "../../constants.js";
import { setLucide } from "../icons.js";
import { archivePath } from "../../journal/archive.js";
import {
  worklogDir,
  isoWeekInfo,
  listJournalDays,
  updateWorklog,
  wikifyJournalProjects,
  worklogDayFromFile,
  worklogLabel,
  worklogProviders,
} from "../../journal/daily-worklog.js";
import { focusLater, renderModalHead } from "../ui-primitives.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export {
  collectFolderOptions,
  resolveTaskProjectState,
  projectNameForSelection,
  validateSelectedProjectState,
} from "../../projects/task-attribution.js";
export { renderProjectFolderPicker } from "../project-folder-picker.js";

export {
  DelegateOptionsModal,
  ConfirmSendModal,
  FollowUpModal,
  workModeOptions,
  defaultWorkMode,
} from "./delegate-modals.js";
export function openJournalMore(plugin, event) {
  event.stopPropagation();
  const ctx = resolveKernelContext(plugin);
  const s = ctx.host.settings;
  const menu = new Menu();
  menu.setUseNativeMenu?.(false);
  menu.addItem(item => item.setTitle(t("归档已完成的日志到…")).setIcon("archive").onClick(() => {
    Promise.resolve(ctx.journal.archiveCompletedJournal()).catch((e) => ctx.host.notice(e.message));
  }));
  menu.addItem(item => item.setTitle(t("工作日志")).setIcon("file-text").onClick(() => {
    new DailyWorklogModal(ctx.host.app, plugin).open();
  }));
  menu.addItem(item => item.setTitle(t("自动记录项目加双链")).setIcon("link").onClick(() => {
    new ProjectWikiModal(ctx.host.app, plugin).open();
  }));
  menu.addSeparator?.();
  const curOrder = s.journalTaskOrder || "status";
  for (const [val, label] of [
    ["status", t("默认排序（状态和对话轮数）")],
    ["newest", t("时间从新到旧")],
    ["oldest", t("时间从旧到新")],
  ]) {
    menu.addItem(item => item.setTitle(label).setChecked?.(curOrder === val).onClick(async () => {
      if (s.journalTaskOrder === val) return;
      s.journalTaskOrder = val;
      await ctx.host.saveSettings?.();
      await ctx.journal.organizeJournal?.();
    }));
  }
  menu.addItem(item => item.setTitle(t("按项目分组")).setChecked?.(s.journalGroupByProject === true).onClick(async () => {
    s.journalGroupByProject = !s.journalGroupByProject;
    await ctx.host.saveSettings?.();
    await ctx.journal.organizeJournal?.();
  }));
  menu.addSeparator?.();
  if (s.experimentalDashboard !== false) {
    menu.addItem(item => item.setTitle(t("打开 Agent Deck 回顾 Dashboard")).setIcon("chart-no-axes-combined").onClick(() => {
      ctx.ui.activateDashboard?.();
    }));
  }
  menu.addItem(item => item.setTitle(t("跳到正在做")).setIcon("locate-fixed").onClick(() => {
    ctx.journal.jumpRunningProject();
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
    renderModalHead(contentEl, { title: t("工作日志"), subtitle: t("保存到 {dir}（按当前日记格式命名）", { dir: worklogDir(host.settings) }) });

    const today = dayKeyToday(host.settings);
    const todayIso = today.replace(/_/g, "-");
    const todayMonth = todayIso.slice(0, 7);
    const opened = worklogDayFromFile(host.app, host.settings, host.app.workspace.getActiveFile()) || today;
    const openedIso = opened.replace(/_/g, "-");

    let kind = ["daily", "weekly", "monthly"].includes(host.settings.dailyWorklog?.kind)
      ? host.settings.dailyWorklog.kind
      : "daily";

    const kindField = contentEl.createDiv({ cls: "ad-field" });
    kindField.createDiv({ cls: "ad-field__label", text: t("报告类型") });
    const kindSeg = kindField.createDiv({ cls: "ad-seg" });
    const kindButtons = [];
    for (const opt of [
      { id: "daily", label: t("日志") },
      { id: "weekly", label: t("周报") },
      { id: "monthly", label: t("月报") },
    ]) {
      const btn = kindSeg.createEl("button", {
        cls: "ad-seg__btn" + (kind === opt.id ? " is-on" : ""),
        text: opt.label,
        attr: { type: "button" },
      });
      btn.onclick = () => {
        kind = opt.id;
        syncKindUI();
      };
      kindButtons.push({ id: opt.id, btn });
    }

    const periodField = contentEl.createEl("label", { cls: "ad-field" });
    const periodLabel = periodField.createDiv({ cls: "ad-field__label" });
    const dayInput = periodField.createEl("input", { cls: "ad-input", attr: { type: "date", max: todayIso } });
    dayInput.value = openedIso;
    const monthInput = periodField.createEl("input", { cls: "ad-input", attr: { type: "month", max: todayMonth } });
    monthInput.value = openedIso.slice(0, 7);
    const preview = periodField.createDiv({ cls: "ad-hint" });

    const updatePreview = () => {
      if (kind === "monthly") {
        const mv = String(monthInput.value || "").trim();
        const mMatch = /^(\d{4})-(\d{2})$/.exec(mv);
        if (!mMatch) { preview.setText(""); return; }
        const label = worklogLabel(host.app, host.settings, { kind: "monthly", year: Number(mMatch[1]), month: Number(mMatch[2]) });
        preview.setText(t("将写入 {file}", { file: `${label}.md` }));
        return;
      }
      const dv = String(dayInput.value || "").trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(dv)) { preview.setText(""); return; }
      const dk = dv.replace(/-/g, "_");
      if (kind === "weekly") {
        const info = isoWeekInfo(dk);
        const label = worklogLabel(host.app, host.settings, { kind: "weekly", day: dk });
        preview.setText(t("将写入 {file}（{from} ~ {to}）", {
          file: `${label}.md`,
          from: info.monday.replace(/_/g, "-"),
          to: info.sunday.replace(/_/g, "-"),
        }));
        return;
      }
      const label = worklogLabel(host.app, host.settings, { kind: "daily", day: dk });
      preview.setText(t("将写入 {file}", { file: `${label}.md` }));
    };

    const syncKindUI = () => {
      for (const item of kindButtons) item.btn.toggleClass("is-on", item.id === kind);
      const isMonthly = kind === "monthly";
      dayInput.hidden = isMonthly;
      monthInput.hidden = !isMonthly;
      periodLabel.setText(kind === "weekly" ? t("所在周（任选该周一天）") : isMonthly ? t("月份") : t("日志日期"));
      updatePreview();
    };
    dayInput.addEventListener("input", updatePreview);
    monthInput.addEventListener("input", updatePreview);
    syncKindUI();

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
      provider.disabled = dayInput.disabled = monthInput.disabled = run.disabled = true;
      for (const item of kindButtons) item.btn.disabled = true;
      try {
        if (!provider.value) throw new Error(t("请先选择工作日志 Agent"));
        let day = "";
        let month = "";
        if (kind === "monthly") {
          month = String(monthInput.value || "").trim();
          if (!/^\d{4}-\d{2}$/.test(month)) throw new Error(t("请选择月份"));
          if (month > todayMonth) throw new Error(t("月份不能晚于本月"));
        } else {
          const picked = String(dayInput.value || "").trim();
          if (!/^\d{4}-\d{2}-\d{2}$/.test(picked)) throw new Error(t("请选择日志日期"));
          day = picked.replace(/-/g, "_");
          if (day > today) throw new Error(t("日志日期不能晚于今天"));
        }
        feedback.setText(kind === "weekly" ? t("正在更新工作周报…") : kind === "monthly" ? t("正在更新工作月报…") : t("正在更新工作日志…"));
        if (provider.value !== host.settings.dailyWorklog?.provider || kind !== host.settings.dailyWorklog?.kind) {
          host.settings.dailyWorklog = { ...(host.settings.dailyWorklog || {}), provider: provider.value, kind };
          await host.saveSettings();
        }
        const file = await updateWorklog(this.plugin, { kind, day, month });
        if (file) await host.app.workspace.getLeaf(true).openFile(file);
        this.close();
      } catch (error) {
        feedback.setText(error.message);
      } finally {
        provider.disabled = dayInput.disabled = monthInput.disabled = run.disabled = false;
        for (const item of kindButtons) item.btn.disabled = false;
      }
    };
  }

  onClose() { this.contentEl.empty(); }
}

class ProjectWikiModal extends Modal {
  constructor(app, plugin) { super(app); this.plugin = plugin; }

  onOpen() {
    const { host } = resolveKernelContext(this.plugin);
    const { contentEl, modalEl } = this;
    modalEl.addClass("ad-send-modal");
    contentEl.addClass("ad-modal", "ad-send");
    renderModalHead(contentEl, {
      title: t("自动记录项目加双链"),
      subtitle: t("把自动记录中的项目前缀统一写成 [[项目]] -> 任务名"),
    });

    const rules = resolveRecordRules(host.settings);
    let enabled = rules.projectWikiLink === true;

    const toggleField = contentEl.createDiv({ cls: "ad-field" });
    toggleField.createDiv({ cls: "ad-field__label", text: t("新自动记录自动加双链") });
    const toggleSeg = toggleField.createDiv({ cls: "ad-seg" });
    const offBtn = toggleSeg.createEl("button", { cls: "ad-seg__btn" + (!enabled ? " is-on" : ""), text: t("关闭"), attr: { type: "button" } });
    const onBtn = toggleSeg.createEl("button", { cls: "ad-seg__btn" + (enabled ? " is-on" : ""), text: t("开启"), attr: { type: "button" } });
    toggleField.createDiv({ cls: "ad-hint", text: t("开启后，后续新写入的自动记录自动用 [[项目]] 包裹项目前缀（也可在 设置 → 记录 → 记录规则细则 中切换）") });

    const setWikiEnabled = async (next) => {
      enabled = next;
      offBtn.toggleClass("is-on", !enabled);
      onBtn.toggleClass("is-on", enabled);
      host.settings.recordRules = { ...resolveRecordRules(host.settings), projectWikiLink: enabled };
      await host.saveSettings();
    };
    offBtn.onclick = () => { setWikiEnabled(false); };
    onBtn.onclick = () => { setWikiEnabled(true); };

    const today = dayKeyToday(host.settings);
    const opened = worklogDayFromFile(host.app, host.settings, host.app.workspace.getActiveFile()) || today;
    const allJournals = listJournalDays(host.app, host.settings);
    const currentLabel = worklogLabel(host.app, host.settings, { kind: "daily", day: opened });

    const scopeField = contentEl.createEl("label", { cls: "ad-field" });
    scopeField.createDiv({ cls: "ad-field__label", text: t("补齐已有日记") });
    const scopeSelect = scopeField.createEl("select", { cls: "ad-input" });
    scopeSelect.createEl("option", { value: "current", text: t("仅当前日记（{label}）", { label: currentLabel }) });
    scopeSelect.createEl("option", { value: "recent7", text: t("最近 7 篇日记") });
    scopeSelect.createEl("option", { value: "recent30", text: t("最近 30 篇日记") });
    scopeSelect.createEl("option", { value: "all", text: t("全部往期日记（共 {n} 篇）", { n: allJournals.length }) });
    scopeSelect.createEl("option", { value: "pick", text: t("自选往期日记…") });

    const pickWrap = contentEl.createDiv({ cls: "ad-send__memories" });
    pickWrap.hidden = true;
    const pickBar = pickWrap.createDiv({ cls: "ad-btnrow" });
    const selAll = pickBar.createEl("button", { cls: "ad-btn ad-btn--xs ad-btn--ghost", text: t("全选"), attr: { type: "button" } });
    const selNone = pickBar.createEl("button", { cls: "ad-btn ad-btn--xs ad-btn--ghost", text: t("清空"), attr: { type: "button" } });
    const pickList = pickWrap.createDiv({ cls: "ad-send__memlist" });
    const checkboxes = [];
    if (!allJournals.length) {
      pickList.createDiv({ cls: "ad-hint", text: t("未找到符合当前格式的日记文件") });
    } else {
      for (const entry of allJournals) {
        const row = pickList.createEl("label", { cls: "ad-send__memrow" });
        const cb = row.createEl("input", { attr: { type: "checkbox" } });
        cb.checked = entry.day === opened;
        row.createSpan({ cls: "ad-send__memtext", text: entry.path });
        checkboxes.push({ day: entry.day, cb });
      }
    }
    selAll.onclick = () => { for (const x of checkboxes) x.cb.checked = true; };
    selNone.onclick = () => { for (const x of checkboxes) x.cb.checked = false; };

    scopeSelect.onchange = () => {
      pickWrap.hidden = scopeSelect.value !== "pick";
    };

    const feedback = contentEl.createDiv({ cls: "ad-hint", attr: { role: "status" } });
    const foot = contentEl.createDiv({ cls: "ad-send__foot" });
    const buttons = foot.createDiv({ cls: "ad-send__btns" });
    buttons.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("关闭"), attr: { type: "button" } }).onclick = () => this.close();
    const run = buttons.createEl("button", { cls: "ad-btn ad-send__go", text: t("一键补齐"), attr: { type: "button" } });
    run.onclick = async () => {
      let targetDays = [];
      if (scopeSelect.value === "current") targetDays = [opened];
      else if (scopeSelect.value === "recent7") targetDays = allJournals.slice(0, 7).map((x) => x.day);
      else if (scopeSelect.value === "recent30") targetDays = allJournals.slice(0, 30).map((x) => x.day);
      else if (scopeSelect.value === "all") targetDays = allJournals.map((x) => x.day);
      else targetDays = checkboxes.filter((x) => x.cb.checked).map((x) => x.day);

      if (!targetDays.length) {
        feedback.setText(t("请至少选择一篇日记"));
        return;
      }
      scopeSelect.disabled = run.disabled = true;
      try {
        feedback.setText(t("正在补齐项目双链…"));
        const res = await wikifyJournalProjects(this.plugin, { days: targetDays });
        if (res.updatedLines > 0) {
          feedback.setText(t("已补齐 {files} 篇日记，共 {lines} 条自动记录", { files: res.updatedFiles, lines: res.updatedLines }));
        } else {
          feedback.setText(t("已扫描 {files} 篇日记，无需修改", { files: res.scanned }));
        }
      } catch (error) {
        feedback.setText(error.message);
      } finally {
        scopeSelect.disabled = run.disabled = false;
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
    this.path = resolveDataPaths(resolveKernelContext(plugin).host.settings).doneArchive;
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
    meta.createSpan({ text: t("{n} 个已完成的 AI 任务将移出这篇日记，仍保留在归档笔记里可随时检索", { n: count }) });

    const field = contentEl.createDiv({ cls: "ad-field" });
    field.createDiv({ cls: "ad-field__label", text: t("归档到哪个文件") });
    const input = field.createEl("input", { cls: "ad-input ad-input--wide", attr: { type: "text", spellcheck: "false", placeholder: resolveDataPaths({ dataDir: this.plugin.settings.dataDir }).doneArchive } });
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

class ApiConsentModal extends ConfirmDialogModal {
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

class JournalMarkerModal extends ConfirmDialogModal {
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
