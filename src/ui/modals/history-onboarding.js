// First-connection history prompt: when an agent is connected for the first time,
// ask how much of its local history to read, then backfill it with progress.
// After that every scan stays incremental (unchanged files are skipped).
import { Modal, Notice } from "obsidian";
import { AGENTS } from "../../constants.js";
import { agentIcon } from "../icons.js";
import { focusLater, renderModalHead } from "../ui-primitives.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import {
  DEFAULT_HISTORY_CHOICE, estimateAgentHistory, hasHistoryChoice, historyChoiceLabel, historyChoiceOptions,
  historyDays, normalizeHistoryDays,
} from "../../history-scope.js";

const fmtBytes = (n) => (n >= 1048576 ? `${(n / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

export function describeHistoryEstimate(est) {
  if (est.unknown) return t("日志位置由客户端管理，无法预估大小");
  const parts = [];
  if (est.files.all) {
    parts.push(t("30 天 {a} 个日志 · 90 天 {b} 个 · 全部 {c} 个（{size}）", {
      a: est.files[30], b: est.files[90], c: est.files.all, size: fmtBytes(est.bytes.all),
    }));
  }
  if (est.dbBytes) parts.push(t("数据库 {size}", { size: fmtBytes(est.dbBytes) }));
  return parts.join(" · ");
}

export function historyProgressText(progress) {
  if (progress?.phase === "files" && progress.total) return t("{done} / {total} 个日志", { done: progress.done + 1, total: progress.total });
  return t("正在读取数据库…");
}

async function waitForIdleScan(tracking) {
  while (tracking._scanning && tracking._scanDone) await tracking._scanDone;
}

/** Re-read one agent under its current scope: its parse cache is dropped first. */
export async function backfillAgentHistory(plugin, agent, { onProgress } = {}) {
  const ctx = resolveKernelContext(plugin);
  await waitForIdleScan(ctx.tracking);
  if (ctx.host._unloaded) return null;
  return ctx.tracking.scanNow(false, { agent, invalidateAgents: [agent], onProgress });
}

/** Change an agent's scope from its settings card and re-read with a progress notice. */
export async function setAgentHistoryScope(plugin, agent, value, { NoticeClass = Notice } = {}) {
  const ctx = resolveKernelContext(plugin);
  const days = normalizeHistoryDays(value);
  if (days === null || historyDays(ctx.host.settings, agent) === days) return false;
  ctx.host.settings.agentHistory = { ...(ctx.host.settings.agentHistory || {}), [agent]: days };
  await ctx.host.saveSettings();
  if (!ctx.tracking.agentEnabled(agent)) return true;
  const name = AGENTS[agent]?.name || agent;
  const notice = new NoticeClass(t("正在读取 {name} 的历史…", { name }), 0);
  try {
    await backfillAgentHistory(plugin, agent, {
      onProgress: (progress) => notice.setMessage?.(`${t("正在读取 {name} 的历史…", { name })} ${historyProgressText(progress)}`),
    });
  } finally {
    notice.hide?.();
  }
  new NoticeClass(t("{name}：已按「{scope}」读取历史", { name, scope: historyChoiceLabel(days) }), 4000);
  return true;
}

async function finishFirstRun(plugin) {
  const ctx = resolveKernelContext(plugin);
  if (ctx.host.settings.primaryAgentsInitialized === false) await ctx.tracking.initializePrimaryAgents();
}

export async function openHistoryScopeModal(plugin, { ModalClass = HistoryScopeModal, estimate = estimateAgentHistory } = {}) {
  const ctx = resolveKernelContext(plugin);
  const tracking = ctx.tracking;
  if (ctx.host._unloaded) return false;
  const detected = tracking.detectedHarnesses?.()?.detected || {};
  const pending = Object.keys(AGENTS).filter((id) => tracking.agentEnabled(id));
  const estimates = [];
  for (const agent of pending) {
    const est = await estimate(tracking.usage, agent);
    if (!est.hasHistory && detected[agent] && !AGENTS[agent]?.customTracking) Object.assign(est, { hasHistory: true, unknown: true });
    if (est.hasHistory) estimates.push(est);
  }
  if (!estimates.length || ctx.host._unloaded) return false;
  new ModalClass(ctx.host.app, plugin, estimates).open();
  return true;
}

/**
 * After a full scan: agents that are enabled but have no history choice yet and
 * do have local history are offered in one dialog. On a brand-new install, seed
 * a calm 7-day window silently with a dismissible sidebar banner instead of
 * popping a blocking modal on minute 1.
 */
export async function maybePromptHistoryScopes(plugin, { ModalClass = HistoryScopeModal, estimate = estimateAgentHistory, quietFreshInstall } = {}) {
  const ctx = resolveKernelContext(plugin);
  const tracking = ctx.tracking;
  if (ctx.host._unloaded || tracking._historyPrompting) return false;
  const checked = (tracking._historyChecked ||= new Set());
  const settings = ctx.host.settings;
  const hidden = new Set(Array.isArray(settings.ui?.agentCards?.hidden) ? settings.ui.agentCards.hidden : []);
  const pending = Object.keys(AGENTS).filter((id) => tracking.agentEnabled(id) && !hidden.has(id) && !hasHistoryChoice(settings, id) && !checked.has(id));
  if (!pending.length) {
    await finishFirstRun(plugin);
    return false;
  }
  const isBrandNew = settings.primaryAgentsInitialized === false && Object.keys(settings.agentHistory || {}).length === 0;
  const quiet = quietFreshInstall ?? (ModalClass === HistoryScopeModal);
  tracking._historyPrompting = true;
  try {
    const detected = tracking.detectedHarnesses?.()?.detected || {};
    const estimates = [];
    for (const agent of pending) {
      checked.add(agent);
      const est = await estimate(tracking.usage, agent);
      if (!est.hasHistory && detected[agent] && !AGENTS[agent]?.customTracking) Object.assign(est, { hasHistory: true, unknown: true });
      if (est.hasHistory) estimates.push(est);
    }
    if (ctx.host._unloaded) return false;
    if (!estimates.length) {
      await finishFirstRun(plugin);
      return false;
    }
    if (quiet) {
      const seedDays = 7;
      const map = { ...(settings.agentHistory || {}) };
      for (const est of estimates) map[est.agent] = seedDays;
      settings.agentHistory = map;
      if (isBrandNew || quietFreshInstall === true) {
        (settings.ui ||= {}).historySeedBanner = { days: seedDays, agents: estimates.map((e) => e.agent) };
      }
      await ctx.host.saveSettings();
      await finishFirstRun(plugin);
      (async () => {
        for (const est of estimates) {
          if (ctx.host._unloaded) break;
          try { await backfillAgentHistory(plugin, est.agent); } catch { /* ignore */ }
        }
        if (!ctx.host._unloaded && isBrandNew && !(settings.primaryAgents?.length)) {
          settings.primaryAgentsInitialized = false;
          await finishFirstRun(plugin);
          ctx.ui?.refreshUI?.();
        }
      })();
      ctx.ui?.refreshUI?.();
      return true;
    }
    new ModalClass(ctx.host.app, plugin, estimates).open();
    return true;
  } finally {
    tracking._historyPrompting = false;
  }
}

export class HistoryScopeModal extends Modal {
  constructor(app, plugin, estimates) {
    super(app);
    this.plugin = plugin;
    this.estimates = estimates;
    this.choices = new Map(estimates.map((est) => [est.agent, DEFAULT_HISTORY_CHOICE]));
    this.rows = new Map();
    this.started = false;
    this.finished = false;
  }

  onOpen() {
    const el = this.contentEl;
    el.addClass("ad-modal", "ad-history-modal");
    renderModalHead(el, {
      title: t("要读取多少历史对话？"),
      subtitle: t("这些 Agent 是第一次接入。读完这一次后，只增量读取有变化的日志；以后可在设置的 Agent 卡片里修改范围。"),
    });
    const list = el.createDiv({ cls: "ad-history-list" });
    for (const est of this.estimates) {
      const row = list.createDiv({ cls: "ad-history-row" });
      agentIcon(row.createSpan({ cls: "ad-history-row__icon" }), est.agent);
      const info = row.createDiv({ cls: "ad-history-row__info" });
      info.createDiv({ cls: "ad-history-row__name", text: AGENTS[est.agent]?.name || est.agent });
      const detail = info.createDiv({ cls: "ad-history-row__detail ad-hint", text: describeHistoryEstimate(est) });
      const select = row.createEl("select", { cls: "dropdown ad-history-row__select", attr: { "aria-label": t("{name} 的历史范围", { name: AGENTS[est.agent]?.name || est.agent }) } });
      for (const { value, label } of historyChoiceOptions(null)) select.createEl("option", { text: label, value: String(value) });
      select.value = String(DEFAULT_HISTORY_CHOICE);
      select.onchange = () => this.choices.set(est.agent, normalizeHistoryDays(select.value));
      const bar = info.createEl("progress", { cls: "ad-history-row__progress" });
      bar.hidden = true;
      this.rows.set(est.agent, { select, detail, bar });
    }
    const foot = el.createDiv({ cls: "ad-modalfoot ad-btnrow" });
    this.laterBtn = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("下次再说"), attr: { type: "button" } });
    this.laterBtn.onclick = () => this.close();
    this.startBtn = foot.createEl("button", { cls: "ad-btn ad-btn--cta", text: t("开始读取"), attr: { type: "button" } });
    this.startBtn.onclick = () => this.start();
    focusLater(this.startBtn);
  }

  async start() {
    if (this.started) return;
    this.started = true;
    const ctx = resolveKernelContext(this.plugin);
    this.startBtn.hidden = true;
    this.laterBtn.setText(t("在后台继续"));
    const map = { ...(ctx.host.settings.agentHistory || {}) };
    for (const [agent, days] of this.choices) map[agent] = days;
    ctx.host.settings.agentHistory = map;
    await ctx.host.saveSettings();
    for (const row of this.rows.values()) row.select.disabled = true;
    for (const [agent, row] of this.rows) {
      if (ctx.host._unloaded) return;
      row.bar.hidden = false;
      row.bar.removeAttribute?.("value");
      row.detail.setText(t("准备读取…"));
      try {
        await backfillAgentHistory(this.plugin, agent, {
          onProgress: (progress) => {
            if (progress.phase === "files" && progress.total) {
              row.bar.max = progress.total;
              row.bar.value = progress.done + 1;
            }
            row.detail.setText(historyProgressText(progress));
          },
        });
        row.bar.max = 1;
        row.bar.value = 1;
        row.detail.setText(t("已完成 · {scope}", { scope: historyChoiceLabel(this.choices.get(agent)) }));
      } catch (e) {
        row.detail.setText(t("读取失败：{error}", { error: e?.message || String(e) }));
      }
    }
    this.finished = true;
    await finishFirstRun(this.plugin);
    if (this.contentEl.isConnected) this.laterBtn.setText(t("完成"));
    else new Notice(t("Agent Deck：历史对话已读取完成"), 4000);
  }

  onClose() {
    // Not started: nothing is saved, so the agents are offered again next launch.
    if (!this.started) finishFirstRun(this.plugin).catch(() => {});
    this.contentEl.empty();
  }
}
