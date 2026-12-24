// Staged queue ("待派发任务") strip, ambient group, and batch dispatch modal.

import { Modal } from "obsidian";
import { AGENTS, AGENT_ORDER, agentShortLabel, truncate } from "../../constants.js";
import { agentIcon, setLucide } from "../icons.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export function renderSegControl(parent, wrapCls, btnCls, items, activeId, onPick) {
  const wrap = parent.createDiv({ cls: `ad-seg ad-seg--sm${wrapCls ? ` ${wrapCls}` : ""}` });
  for (const [id, label] of items) {
    const btn = wrap.createEl("button", {
      cls: `ad-seg__btn${btnCls ? ` ${btnCls}` : ""}${activeId === id ? " is-on" : ""}`,
      text: label,
      attr: { type: "button" },
    });
    btn.onclick = () => onPick(id);
  }
  return wrap;
}

export function renderRecentToolbar(recSec, {
  recent = [],
  recentAgents = new Set(),
  filter = "all",
  recentGroupBy = "agent",
  isEnabled = () => true,
  onGroupChange = null,
  onFilterChange = null,
} = {}) {
  const bar = recSec.createDiv({ cls: "ad-toolbar ad-recent-bar" });
  renderSegControl(bar, "", "ad-groupby__btn",
    [["agent", t("按 Agent")], ["project", t("按项目")]],
    recentGroupBy,
    (id) => onGroupChange?.(id),
  );
  renderSegControl(bar, "ad-filters", "",
    [["all", t("全部")], ["live", t("在跑")], ["wait", t("等你")]],
    filter,
    (id) => onFilterChange?.(id),
  );
  const agentCounts = new Map();
  for (const x of recent) {
    if (x?.agent) agentCounts.set(x.agent, (agentCounts.get(x.agent) || 0) + 1);
  }
  const agentOrderIdx = new Map(AGENT_ORDER.map((id, i) => [id, i]));
  const agentIds = AGENT_ORDER
    .filter((id) => isEnabled(id) || recentAgents.has(id) || filter === id)
    .sort((a, b) => (agentCounts.get(b) || 0) - (agentCounts.get(a) || 0)
      || (agentOrderIdx.get(a) ?? 999) - (agentOrderIdx.get(b) ?? 999));
  const agentSel = bar.createEl("select", {
    cls: "ad-select ad-select--xs ad-recent-agent" + (AGENTS[filter] ? " is-active" : ""),
    attr: { "aria-label": t("按 Agent 筛选") },
  });
  agentSel.createEl("option", { value: "all", text: t("全部 Agent") });
  for (const id of agentIds) {
    const label = agentShortLabel(id);
    const count = agentCounts.get(id) || 0;
    const opt = agentSel.createEl("option", { value: id, text: count > 0 ? `${label} (${count})` : label });
    if (filter === id) opt.selected = true;
  }
  agentSel.value = AGENTS[filter] ? filter : "all";
  agentSel.onchange = () => onFilterChange?.(agentSel.value || "all");
  return bar;
}

export function renderStagedStrip(parent, plugin, {
  items = [],
  expanded = false,
  onToggleExpand = null,
  focusActive = 0,
  wipLimit = 3,
} = {}) {
  if (!parent || !items.length) return null;
  const box = parent.createDiv({ cls: `ad-staged ${expanded ? "is-open" : "is-collapsed"}` });
  const head = box.createDiv({ cls: "ad-staged__head" });
  const toggle = head.createEl("button", { cls: "ad-staged__toggle", attr: { type: "button" } });
  toggle.createSpan({ cls: "ad-staged__chev", text: expanded ? "▾" : "▸" });
  toggle.createSpan({ cls: "ad-staged__title", text: t("待派发任务 ({n})", { n: items.length }) });
  if (wipLimit > 0 && focusActive < wipLimit) {
    toggle.createSpan({ cls: "ad-staged__slot", text: t("空余 {n} 槽", { n: wipLimit - focusActive }) });
  }
  toggle.onclick = () => onToggleExpand?.();

  const actions = head.createDiv({ cls: "ad-staged__actions" });
  const pullBtn = actions.createEl("button", {
    cls: "ad-chip ad-staged__btn",
    text: t("发送下一条"),
    attr: { type: "button", title: t("从待派发队列发送第一条任务") },
  });
  pullBtn.onclick = (e) => {
    e.stopPropagation();
    resolveKernelContext(plugin).delegation.dispatchStagedItem?.(items[0]);
  };
  const allBtn = actions.createEl("button", {
    cls: "ad-chip ad-staged__btn is-primary",
    text: t("批量派发"),
    attr: { type: "button", title: t("预览并一次性并发派发待派发任务") },
  });
  allBtn.onclick = (e) => {
    e.stopPropagation();
    resolveKernelContext(plugin).delegation.openBatchStagedModal?.(items);
  };

  if (expanded) {
    const list = box.createDiv({ cls: "ad-staged__list" });
    for (const item of items) {
      const row = list.createDiv({ cls: "ad-staged__row" });
      const info = row.createEl("button", {
        cls: "ad-staged__info",
        attr: { type: "button", title: item.lineText || item.title },
      });
      const iconWrap = info.createSpan({ cls: "ad-glyph ad-staged__glyph" });
      agentIcon(iconWrap, item.agent || "claude");
      info.createSpan({ cls: "ad-staged__name", text: truncate(item.title, 48) });
      if (item.draftPath) {
        info.createSpan({ cls: "ad-staged__meta", text: t("📝 草稿") });
      } else if (item.childCount > 0) {
        info.createSpan({ cls: "ad-staged__meta", text: t("+{n} 行", { n: item.childCount }) });
      }
      if (item.sourceLabel) {
        info.createSpan({ cls: "ad-staged__src", text: truncate(item.sourceLabel, 18), attr: { title: item.path } });
      }
      info.onclick = () => resolveKernelContext(plugin).delegation.openMirrorSource?.(item.path, item.line);
      const sendBtn = row.createEl("button", {
        cls: "ad-chip ad-staged__send",
        text: t("派发"),
        attr: { type: "button" },
      });
      sendBtn.onclick = (e) => {
        e.stopPropagation();
        resolveKernelContext(plugin).delegation.dispatchStagedItem?.(item);
      };
    }
  }
  return box;
}

export function renderAmbientSection(parent, sessions = [], {
  expanded = false,
  onToggle = null,
  renderCard = null,
} = {}) {
  if (!parent || !sessions.length) return null;
  const card = parent.createDiv({ cls: `ad-projgroup ad-ambient-group ${expanded ? "is-open" : "is-collapsed"}` });
  const head = card.createDiv({ cls: "ad-projgroup__head" });
  const toggle = head.createEl("button", { cls: "ad-projgroup__toggle", attr: { type: "button" } });
  toggle.createSpan({ cls: "ad-projgroup__chev", text: expanded ? "▾" : "▸" });
  toggle.createSpan({ cls: "ad-projgroup__name", text: t("辅助并发") });
  const badges = toggle.createSpan({ cls: "ad-projgroup__badges" });
  badges.createSpan({ cls: "ad-projbadge", text: String(sessions.length) });
  toggle.onclick = () => onToggle?.();
  if (expanded && typeof renderCard === "function") {
    const body = card.createDiv({ cls: "ad-projgroup__list" });
    for (const s of sessions) renderCard(body, s, true);
  }
  return card;
}

export class BatchStagedModal extends Modal {
  constructor(app, plugin, entries = [], onConfirm = null, { availableAgents = [], onAgentChange = null } = {}) {
    super(app);
    this.plugin = plugin;
    this.entries = (entries || []).map((e) => ({ ...e, checked: e.checked !== false }));
    this.onConfirm = onConfirm;
    this.availableAgents = Array.isArray(availableAgents) ? availableAgents : [];
    this.onAgentChange = onAgentChange;
    this.ambient = true;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass("ad-batch-modal");
    contentEl.addClass("ad-modal", "ad-batch");
    this.render();
  }

  render() {
    const { contentEl } = this;
    contentEl.empty();
    const head = contentEl.createDiv({ cls: "ad-modalhead" });
    head.createDiv({ cls: "ad-modalhead__title", text: t("批量派发（{n} 条任务）", { n: this.entries.length }) });
    head.createDiv({
      cls: "ad-modalhead__sub",
      text: t("确认每条任务的 Agent 与目标目录，勾选后一次性并发派发。"),
    });

    const list = contentEl.createDiv({ cls: "ad-batch__list" });
    for (const entry of this.entries) {
      const row = list.createEl("label", { cls: "ad-batch__row" });
      const cb = row.createEl("input", { type: "checkbox" });
      cb.checked = entry.checked;
      cb.onchange = () => {
        entry.checked = cb.checked;
        this.syncGoButton();
      };
      const body = row.createDiv({ cls: "ad-batch__body" });
      const top = body.createDiv({ cls: "ad-batch__top" });
      if (this.availableAgents.length > 1) {
        const opts = this.availableAgents.includes(entry.agent)
          ? this.availableAgents
          : [entry.agent, ...this.availableAgents];
        const sel = top.createEl("select", { cls: "ad-select ad-select--xs ad-batch__agent-sel" });
        for (const id of opts) {
          const opt = sel.createEl("option", { value: id, text: AGENTS[id]?.short || id });
          if (id === entry.agent) opt.selected = true;
        }
        sel.value = entry.agent;
        sel.onclick = (e) => e.stopPropagation();
        sel.onchange = () => {
          entry.agent = sel.value;
          this.onAgentChange?.(entry, sel.value);
        };
      } else {
        const agentShort = AGENTS[entry.agent]?.short || entry.agent;
        top.createSpan({ cls: "ad-batch__agent", text: agentShort });
      }
      top.createSpan({ cls: "ad-batch__title", text: truncate(entry.item.title, 56) });
      const meta = body.createDiv({ cls: "ad-batch__meta" });
      const loc = entry.projectName || entry.cwd || resolveKernelContext(this.plugin).host?.vaultPath || "";
      meta.createSpan({ text: loc });
      if (entry.item.sourceLabel) meta.createSpan({ cls: "ad-batch__tag", text: entry.item.sourceLabel });
      if (entry.item.draftPath) meta.createSpan({ cls: "ad-batch__tag", text: t("📝 草稿") });
      if (entry.projectConflict) {
        meta.createSpan({ cls: "ad-batch__warn", text: t("目录待确认（可取消勾选单条派发）") });
      }
    }

    const optRow = contentEl.createEl("label", { cls: "ad-batch__ambient" });
    const ambCb = optRow.createEl("input", { type: "checkbox" });
    ambCb.checked = this.ambient;
    ambCb.onchange = () => { this.ambient = ambCb.checked; };
    optRow.createSpan({ text: t("以辅助并发模式派出（静默不抢主线通知）") });

    const foot = contentEl.createDiv({ cls: "ad-modalfoot" });
    const cancel = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    cancel.onclick = () => this.close();
    const go = foot.createEl("button", { cls: "ad-btn ad-btn--cta", attr: { type: "button" } });
    setLucide(go.createSpan({ cls: "ad-btn__icon" }), "send");
    this._goLabel = go.createSpan({ text: "" });
    this._goBtn = go;
    go.onclick = async () => {
      const selected = this.entries.filter((e) => e.checked);
      if (!selected.length) return resolveKernelContext(this.plugin).host?.notice?.(t("请至少勾选一条待派发任务"));
      go.disabled = true;
      this.close();
      await this.onConfirm?.(selected, { ambient: this.ambient });
    };
    this.syncGoButton();
  }

  syncGoButton() {
    const count = this.entries.filter((e) => e.checked).length;
    if (this._goLabel) this._goLabel.textContent = t("派发选中 ({n})", { n: count });
    if (this._goBtn) this._goBtn.disabled = count === 0;
  }

  onClose() { this.contentEl.empty(); }
}

export class QuickCaptureModal extends Modal {
  constructor(app, plugin, onSubmit = null, { initialText = "" } = {}) {
    super(app);
    this.plugin = plugin;
    this.onSubmit = onSubmit;
    this.initialText = initialText;
    this.submitting = false;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass("ad-capture-modal");
    contentEl.addClass("ad-modal", "ad-capture");
    const head = contentEl.createDiv({ cls: "ad-modalhead" });
    head.createDiv({ cls: "ad-modalhead__title", text: t("快速记录到今日日记") });
    head.createDiv({
      cls: "ad-modalhead__sub",
      text: t("直接追加到今日日记手写区，不切换当前笔记；按 ⌘Enter / Ctrl+Enter 保存为待派发任务。"),
    });

    const input = contentEl.createEl("textarea", {
      cls: "ad-textarea ad-capture__input",
      attr: { rows: "3", placeholder: t("输入想法或任务；换行自动存为缩进子项，可写 @agent…") },
    });
    if (this.initialText) input.value = this.initialText;

    const foot = contentEl.createDiv({ cls: "ad-modalfoot ad-capture__foot" });
    const cancel = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    const stageBtn = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("加入待派发"), attr: { type: "button" } });
    const sendBtn = foot.createEl("button", { cls: "ad-btn ad-btn--cta", attr: { type: "button" } });
    setLucide(sendBtn.createSpan({ cls: "ad-btn__icon" }), "plus");
    sendBtn.createSpan({ text: t("记入今日日记") });

    const submit = async (asTodo4Ai) => {
      if (this.submitting) return;
      const value = input.value;
      if (!value.trim()) { input.focus(); return; }
      this.submitting = true;
      cancel.disabled = true;
      stageBtn.disabled = true;
      sendBtn.disabled = true;
      try {
        const ok = await this.onSubmit?.(value, { asTodo4Ai });
        if (ok !== false) this.close();
      } finally {
        this.submitting = false;
        cancel.disabled = false;
        stageBtn.disabled = false;
        sendBtn.disabled = false;
      }
    };

    cancel.onclick = () => this.close();
    stageBtn.onclick = () => submit(true);
    sendBtn.onclick = () => submit(false);
    input.addEventListener("keydown", (e) => {
      if (e.isComposing) return;
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        submit(true);
      } else if (e.key === "Enter" && !e.shiftKey) {
        e.preventDefault();
        submit(false);
      }
    });
    setTimeout(() => input.focus(), 0);
  }

  onClose() { this.contentEl.empty(); }
}

export function renderHistorySeedBanner(parent, plugin, onRefresh = null) {
  const host = resolveKernelContext(plugin).host;
  const banner = host?.settings?.ui?.historySeedBanner;
  if (!banner?.days) return null;
  const wrap = parent.createDiv({ cls: "ad-update-banner ad-history-banner" });
  const info = wrap.createDiv({ cls: "ad-update-banner__text" });
  setLucide(info.createSpan({ cls: "ad-update-banner__ico" }), "history");
  info.createSpan({ text: t("已载入最近 {days} 天对话", { days: banner.days }) });
  const acts = wrap.createDiv({ cls: "ad-update-banner__actions" });
  const clear = () => {
    if (host.settings?.ui) delete host.settings.ui.historySeedBanner;
    host.saveSettings?.()?.catch?.(() => {});
    onRefresh?.();
  };
  const moreBtn = acts.createEl("button", {
    cls: "ad-update-banner__go",
    text: t("导入更多历史"),
    attr: { type: "button" },
  });
  moreBtn.onclick = () => {
    clear();
    resolveKernelContext(plugin).tracking.openHistoryScopeModal?.()?.catch?.(() => {});
  };
  const dismissBtn = acts.createEl("button", {
    cls: "ad-update-banner__dismiss",
    attr: { type: "button", "aria-label": t("关闭提示"), title: t("关闭提示") },
  });
  setLucide(dismissBtn, "x");
  dismissBtn.onclick = clear;
  return wrap;
}

export function renderCollapsedAgentsRow(parent, { hiddenCount = 0, expanded = false, onToggle = null } = {}) {
  if (!parent) return null;
  parent.empty();
  if (hiddenCount <= 0 && !expanded) return null;
  const btn = parent.createEl("button", {
    cls: "ad-agentgrid-more",
    attr: { type: "button", "aria-expanded": String(Boolean(expanded)) },
  });
  btn.createSpan({
    text: expanded
      ? t("收起未活跃工具 ▴")
      : t("其他已检测工具 ({n}) ▾", { n: hiddenCount }),
  });
  btn.onclick = () => onToggle?.();
  return btn;
}

export function renderSidebarOnboardingCard(parent, plugin) {
  if (!parent) return null;
  const ctx = resolveKernelContext(plugin);
  const detectedDelegable = Object.values(ctx.tracking.detectedHarnesses?.()?.detected || {}).some(Boolean);
  const card = parent.createDiv({ cls: "ad-onboard-card" });
  card.createDiv({
    cls: "ad-onboard-card__title",
    text: detectedDelegable ? t("准备好了，试发第一条任务吧") : t("还没有检测到本机 AI 客户端"),
  });
  card.createDiv({
    cls: "ad-onboard-card__desc",
    text: detectedDelegable
      ? t("已检测到本机客户端。照常和 AI 对话会自动记回日记，也可以从这里快速试一条。")
      : t("网页版聊天无法自动追踪。可以把日记里的任务复制成交接包贴到网页版，或安装本机客户端后自动记录。"),
  });
  const acts = card.createDiv({ cls: "ad-onboard-card__actions" });
  const button = (text, cta, onClick) => {
    const btn = acts.createEl("button", { cls: `ad-btn ad-btn--xs ${cta ? "ad-btn--cta" : "ad-btn--ghost"}`, text, attr: { type: "button" } });
    btn.onclick = onClick;
  };
  if (detectedDelegable) {
    button(t("发一条测试任务试试"), true, () => {
      new QuickCaptureModal(ctx.host.app, plugin, (content, opts) => ctx.delegation.captureToTodayJournal(content, opts), {
        initialText: t("用三句话介绍一下你能帮我做什么"),
      }).open();
    });
    button(t("3 分钟上手指南"), false, () => ctx.ui.openStarterGuide?.({ force: true }));
  } else {
    button(t("复制交接包给网页版用"), true, () => {
      const workspace = ctx.host.app?.workspace;
      const file = workspace?.getActiveFile?.();
      const editor = workspace?.activeEditor?.editor;
      if (file && editor) ctx.delegation.copyTaskHandoffPack(file.path, editor.getCursor().line, { editor });
      else ctx.host.notice(t("先在日记里写一条任务并把光标放上去，再点这里复制交接包，粘贴到网页版即可"), 6000);
    });
    button(t("查看安装 Claude Code / DeepSeek 指南"), false, () => ctx.ui.openExternal?.("https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Beginner-Guide"));
  }
  return card;
}
