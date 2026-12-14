// Agent Deck — settings tab: Recording, Sources, Journal, Summary Models & UI Maintenance.

import { Notice } from "obsidian";
import {
  AGENTS, AGENT_ORDER, DEFAULTS, DEFAULT_RECORD_RULES, resolveRecordRules, fmtTok, journalPath, detectJournalFormat,
} from "../constants.js";
import { hasAgentCapability } from "../agent-registry.js";
import { DELEGATING_SQLITE_AGENTS } from "../desktop-sessions.js";
import { changeLogDetail } from "../log-detail.js";
import { JOURNAL_LAYOUT_DEFAULT, journalLayout, builtinJournalLayout, configuredJournalLayout } from "../journal-layout.js";
import { archivePath } from "../journal-archive.js";
import { agentIcon, setLucide } from "../icons.js";
import { defaultRecordViewMode } from "../ai-records.js";
import { t, currentLanguage } from "../i18n.js";
import { settingsAgentOrder } from "./agents.js";
import { detectInstalledHarnesses } from "../harness-detect.js";
import { detectJournalProviders, resolveJournalProvider, JOURNAL_PROVIDERS, API_PRESETS, testJournalModel } from "../llm.js";
import { DEFAULT_CUSTOM_CONCLUSION_PROMPT, previewConclusion } from "../conclusion.js";
import { detectObsidianDailyTemplate } from "../journal-policy.js";
import { worklogInstruction } from "../daily-worklog.js";
import { VaultMarkdownPickerModal } from "../journal-setup-modal.js";
import { discoverGrokBotStorage } from "../adapters/grok-bot-sessions.js";
import { discoverMuseConversations } from "../adapters/muse-sessions.js";
import { isDesktopHost, writeClipboard } from "../host-bridge.js";
import { isSpiralInstalled } from "../spiral-compat.js";
import { CustomTrackingAgentModal } from "./modals.js";
import { renderRemoteHostsSection } from "./remote-hosts.js";
import { historyChoiceOptions, historyDays } from "../history-scope.js";
import { normalizeCustomTrackingEntry, resolveCustomTrackingPath } from "../custom-tracking.js";
import { pathKey } from "../platform.js";
import {
  diagnoseCustomTrackingSource,
  buildCustomTrackingPrompt,
  discoverCustomTrackingCandidates,
} from "../adapters/generic-jsonl-sessions.js";

const HOTKEY_MOD_SYMBOL = { control: "⌃", option: "⌥", shift: "⇧", command: "⌘", ctrl: "⌃", alt: "⌥", cmd: "⌘" };

function hotkeyDisplay(spec) {
  const parts = String(spec || DEFAULTS.menuBarHotkey).split("+").map((x) => x.trim()).filter(Boolean);
  return parts.map((p) => HOTKEY_MOD_SYMBOL[p.toLowerCase()] || p.toUpperCase()).join("");
}

function hotkeyKeyFromEvent(event) {
  const key = String(event.key || "");
  if (/^[a-zA-Z]$/.test(key)) return key.toUpperCase();
  if (/^[0-9]$/.test(key)) return key;
  if (/^F([1-9]|1[0-2])$/i.test(key)) return key.toUpperCase();
  return null;
}

function hotkeySpecFromEvent(event, key) {
  const mods = [];
  if (event.ctrlKey) mods.push("control");
  if (event.altKey) mods.push("option");
  if (event.shiftKey) mods.push("shift");
  if (event.metaKey) mods.push("command");
  return [...mods, key].join("+");
}

export function renderGrokBotPicker(tab, card, sessCountEl, s, p) {
  const selected = new Set(Array.isArray(s.grokBotTrackedBotIds) ? s.grokBotTrackedBotIds : []);
  const allBots = typeof p.grokBotBots === "function"
    ? p.grokBotBots()
    : discoverGrokBotStorage(s.grokBotPersistenceDir ? { persistenceDir: s.grokBotPersistenceDir } : {}).bots;
  const bots = allBots.filter((bot) => bot.inRoster !== false || selected.has(bot.id));
  const details = card.createEl("details", { cls: "ad-subdetails ad-grokbot-picker" });
  details.open = typeof tab._grokBotsOpen === "boolean" ? tab._grokBotsOpen : selected.size === 0;
  details.ontoggle = () => { tab._grokBotsOpen = details.open; };
  const summary = details.createEl("summary", { cls: "ad-subdetails__head" });
  const summaryTitle = summary.createSpan({ cls: "ad-grokbot-picker__title" });
  const updateSummary = () => {
    if (!selected.size) {
      summaryTitle.textContent = t("追踪 Bot · 未选择（点击勾选）");
      return;
    }
    const names = bots.filter((b) => selected.has(b.id)).map((b) => b.name);
    const preview = names.length > 3 ? t("{names} 等 {n} 个", { names: names.slice(0, 3).join("、"), n: names.length }) : names.join("、");
    summaryTitle.textContent = preview
      ? t("追踪 Bot · 已选 {n} 个（{preview}）", { n: selected.size, preview })
      : t("追踪 Bot · 已选 {n} 个", { n: selected.size });
  };
  updateSummary();

  const body = details.createDiv({ cls: "ad-grokbot-picker__body" });
  if (!bots.length) {
    body.createSpan({ cls: "ad-muted", text: t("未检测到本机 Grok Bot 对话缓存") });
    return;
  }

  const activeBots = bots.filter((bot) => (!bot.isHidden && !bot.isRemoved) || selected.has(bot.id));
  const hiddenBots = bots.filter((bot) => (bot.isHidden || bot.isRemoved) && !selected.has(bot.id));
  const chips = body.createDiv({ cls: "ad-seg ad-seg--many ad-grokbot-picker__chips" });
  const renderChips = () => {
    chips.textContent = "";
    const shown = tab._showHiddenGrokBots ? [...activeBots, ...hiddenBots] : activeBots;
    for (const bot of shown) {
      const on = selected.has(bot.id);
      const label = bot.isHidden || bot.isRemoved ? `${bot.name} (${t("已隐藏")})` : bot.name;
      const b = chips.createEl("button", { cls: "ad-seg__btn ad-grokbot-chip" + (on ? " is-on" : ""), text: label, attr: { "aria-pressed": String(on), "data-bot-id": bot.id } });
      b.onclick = async () => {
        if (selected.has(bot.id)) selected.delete(bot.id);
        else selected.add(bot.id);
        s.grokBotTrackedBotIds = [...selected];
        const nowOn = selected.has(bot.id);
        b.classList.toggle("is-on", nowOn);
        b.setAttribute("aria-pressed", String(nowOn));
        updateSummary();
        await p.saveSettings?.();
        p.watchGrokBotPersistence?.();
        await p.scanNow?.(false, { agent: "grokbot" });
        const nextCount = [...(p.usage?.meta?.values?.() || [])].filter((x) => x.agent === "grokbot").length;
        if (sessCountEl) sessCountEl.textContent = t("{n} 个会话", { n: nextCount });
      };
    }
  };
  renderChips();

  if (hiddenBots.length) {
    const foot = body.createDiv({ cls: "ad-grokbot-picker__foot" });
    const toggleHidden = foot.createEl("button", {
      cls: "ad-linkbtn",
      text: tab._showHiddenGrokBots ? t("收起已隐藏 Bot") : t("显示已隐藏（{n}）", { n: hiddenBots.length }),
    });
    toggleHidden.onclick = () => {
      tab._showHiddenGrokBots = !tab._showHiddenGrokBots;
      toggleHidden.textContent = tab._showHiddenGrokBots ? t("收起已隐藏 Bot") : t("显示已隐藏（{n}）", { n: hiddenBots.length });
      renderChips();
    };
  }
}

export function renderMusePicker(tab, card, sessCountEl, s, p) {
  const maxTracked = Math.max(1, Math.min(20, Number(s.museMaxTracked) || 5));
  const configured = Array.isArray(s.museTrackedIds) ? s.museTrackedIds : ["hatch-main"];
  const selected = new Set(configured.map((x) => String(x || "").trim()).filter(Boolean).slice(0, maxTracked));
  const conversations = typeof p.museConversations === "function"
    ? p.museConversations()
    : discoverMuseConversations(s.museCacheDir ? { cacheDir: s.museCacheDir } : {}).conversations;

  const details = card.createEl("details", { cls: "ad-subdetails ad-grokbot-picker" });
  details.open = typeof tab._museThreadsOpen === "boolean" ? tab._museThreadsOpen : conversations.length > 1;
  details.ontoggle = () => { tab._museThreadsOpen = details.open; };
  const summary = details.createEl("summary", { cls: "ad-subdetails__head" });
  const summaryTitle = summary.createSpan({ cls: "ad-grokbot-picker__title" });
  const updateSummary = () => {
    if (!selected.size) {
      summaryTitle.textContent = t("追踪对话流 · 未选择（上限 {max} 个）", { max: maxTracked });
      return;
    }
    const names = conversations.filter((c) => selected.has(c.id)).map((c) => (c.isMain ? "Main Chat" : c.title));
    const preview = names.length > 3 ? t("{names} 等 {n} 个", { names: names.slice(0, 3).join("、"), n: names.length }) : names.join("、");
    summaryTitle.textContent = preview
      ? t("追踪对话流 · 已选 {n}/{max}（{preview}）", { n: selected.size, max: maxTracked, preview })
      : t("追踪对话流 · 已选 {n}/{max}", { n: selected.size, max: maxTracked });
  };
  updateSummary();

  const body = details.createDiv({ cls: "ad-grokbot-picker__body" });
  if (!conversations.length) {
    body.createSpan({ cls: "ad-muted", text: t("未检测到本机 Muse 对话缓存") });
  } else {
    const chips = body.createDiv({ cls: "ad-seg ad-seg--many ad-grokbot-picker__chips" });
    for (const conv of conversations) {
      const on = selected.has(conv.id);
      const label = conv.isMain ? "Main Chat (Muse)" : conv.title;
      const b = chips.createEl("button", { cls: "ad-seg__btn ad-grokbot-chip" + (on ? " is-on" : ""), text: label, attr: { "aria-pressed": String(on), "data-muse-id": conv.id } });
      b.onclick = async () => {
        if (selected.has(conv.id)) {
          selected.delete(conv.id);
        } else {
          if (selected.size >= maxTracked) {
            new Notice(t("最多同时追踪 {max} 个 Muse 对话流，请先取消一个", { max: maxTracked }));
            return;
          }
          selected.add(conv.id);
        }
        s.museTrackedIds = [...selected];
        const nowOn = selected.has(conv.id);
        b.classList.toggle("is-on", nowOn);
        b.setAttribute("aria-pressed", String(nowOn));
        updateSummary();
        await p.saveSettings?.();
        p.watchMuseCache?.();
        await p.scanNow?.(false, { agent: "muse" });
        const nextCount = [...(p.usage?.meta?.values?.() || [])].filter((x) => x.agent === "muse").length;
        if (sessCountEl) sessCountEl.textContent = t("{n} 个会话", { n: nextCount });
      };
    }
  }
  tab.rowToggle(
    body,
    t("追踪 Muse 主动推送消息"),
    t("默认仅追踪你发起的对话；开启后连同 Muse 主动发送的消息一起记录"),
    s.museTrackProactive === true,
    async (v) => {
      s.museTrackProactive = v;
      await p.saveSettings?.();
      await p.scanNow?.(false, { agent: "muse" });
      const nextCount = [...(p.usage?.meta?.values?.() || [])].filter((x) => x.agent === "muse").length;
      if (sessCountEl) sessCountEl.textContent = t("{n} 个会话", { n: nextCount });
    },
  );
  card.createDiv({ cls: "ad-hint", text: t("Muse 仅在重启或刷新历史时写入本地缓存，缓存更新后 Agent Deck 会自动追踪。") });
}

export function renderTrackingAgentCard(tab, grid, id, { enabled, primary, detected }) {
  const p = tab.plugin;
  const s = p.settings;
  const a = AGENTS[id];
  const card = grid.createDiv({ cls: `ad-set-agent ${enabled ? "" : "is-off"} ${primary ? "is-primary" : ""}` });
  card.dataset.agent = id;
  card.style.setProperty("--ad-agent", a.color);
  card.style.setProperty("--ad-agent-soft", a.soft);
  const top = card.createDiv({ cls: "ad-set-agent__top" });
  agentIcon(top.createSpan({ cls: "ad-set-agent__icon" }), id);
  const name = top.createDiv({ cls: "ad-set-agent__identity" });
  name.createDiv({ cls: "ad-set-agent__name", text: a.name });
  const controls = top.createDiv({ cls: "ad-set-agent__controls" });
  const star = controls.createEl("button", { cls: "ad-star" + (primary ? " is-on" : ""), attr: { "aria-label": primary ? t("取消主力") : t("设为主力（最多三个）"), "aria-pressed": String(primary) } });
  setLucide(star, primary ? "star" : "star-off");
  star.title = primary ? t("取消主力") : t("设为主力（最多三个）");
  star.onclick = () => p.togglePrimary(id);
  tab.toggle(controls, enabled, (v) => p.setAgentEnabled(id, v), primary);
  if (enabled) tab.sortHandle(controls, grid, "tracking", id);
  const sessions = [...p.usage.meta.values()].filter((x) => x.agent === id && !p.usage.delegatedOwnerOf?.(x.sid, x.agent));
  const stats = card.createDiv({ cls: "ad-set-agent__meta" });
  const sessCountEl = stats.createSpan({ text: t("{n} 个会话", { n: sessions.length }) });
  stats.createSpan({ text: hasAgentCapability(id, "noLocalTokenUsage") ? t("用量未提供") : fmtTok(sessions.reduce((n, x) => n + (x.out || 0), 0)) + " tok" });
  const stateText = primary
    ? t("主力")
    : enabled
      ? t("追踪中")
      : (detected ? t("已关闭 · 本机已安装") : t("已关闭 · 未检测到"));
  stats.createSpan({ cls: "ad-set-agent__state", text: stateText });
  if (enabled) renderHistoryScopeSelect(card, p, id);
  if (id === "grokbot" && enabled) tab.renderGrokBotPicker(card, sessCountEl, s, p);
  if (id === "muse" && enabled) tab.renderMusePicker(card, sessCountEl, s, p);
  if (enabled && DELEGATING_SQLITE_AGENTS.includes(id)) {
    let dedupCount = 0;
    for (const owners of p.usage?.delegatedOwners?.values?.() || []) {
      if (owners?.has?.(id)) dedupCount++;
    }
    card.createDiv({
      cls: "ad-hint",
      text: dedupCount > 0
        ? t("已自动去重 {n} 个底层 Agent 会话，统一归入 {agent}；关闭追踪可随时恢复", { n: dedupCount, agent: a.short })
        : t("由 {agent} 拉起的底层 Agent 会话会自动去重，统一归入 {agent} 不重复统计", { agent: a.short }),
    });
  }
}

// How far back this agent's local logs are read; widening re-reads with progress.
function renderHistoryScopeSelect(card, p, id) {
  const row = card.createDiv({ cls: "ad-set-agent__history" });
  row.createSpan({ cls: "ad-set-agent__history-label", text: t("历史范围") });
  const current = historyDays(p.settings, id);
  const select = row.createEl("select", { cls: "dropdown ad-select--xs", attr: { "aria-label": t("{name} 的历史范围", { name: AGENTS[id].name }) } });
  if (current === null) select.createEl("option", { text: t("未选择（先只读今天）"), value: "" });
  for (const { value, label } of historyChoiceOptions(current)) select.createEl("option", { text: label, value: String(value) });
  select.value = current === null ? "" : String(current);
  select.onchange = async () => {
    if (select.value === "") return;
    select.disabled = true;
    try { await p.setAgentHistoryScope?.(id, Number(select.value)); } finally { select.disabled = false; }
  };
}

const TRACKING_FORMAT_SHORT = {
  "generic-jsonl": () => t("通用 JSONL"),
  "claude-jsonl": () => "Claude JSONL",
  "opencode-sqlite": () => "OpenCode SQLite",
  "workbuddy-jsonl": () => "WorkBuddy JSONL",
  "codex-jsonl": () => "Codex JSONL",
};

function renderCustomTrackingSection(tab, parent) {
  const p = tab.plugin;
  const s = p.settings;
  const list = (s.customTrackingAgents ||= []);
  const persist = async () => {
    p.syncCustomTrackingAgents?.();
    await p.saveSettings?.();
    p.refreshAgentWatchers?.();
    await p.scanNow?.(true);
    p.refreshUI?.();
    tab.display();
  };
  const scanState = tab._customTrackingScan;
  const box = tab.subDetails(parent, "custom-tracking", t("自定义追踪源"), false, "", {
    cls: "ad-custom-acp",
    count: list.length,
    forceOpen: Boolean(scanState?.ran),
    sub: t("接入公司魔改版或自研客户端的本地对话日志（仅追踪与自动记日记）；可直接复用预设格式，或输出通用 JSONL 事件流"),
    renderRight: (headActions) => {
      const scanBtn = tab.bigButton(headActions, t("扫描发现"), async () => {
        scanBtn.disabled = true;
        scanBtn.textContent = t("扫描中…");
        try {
          const builtinPaths = [
            ...(p.usage?.roots?.() || []).map(([d]) => d),
            ...(p.usage?.desktopDatabases?.() || []).map(([d]) => d),
          ];
          const candidates = await discoverCustomTrackingCandidates({
            existingEntries: list,
            customAcpList: s.customAcpAgents || [],
            builtinPaths,
          });
          tab._customTrackingScan = { ran: true, candidates };
          new Notice(
            candidates.length
              ? t("扫描发现 {n} 个可接入的本地追踪源", { n: candidates.length })
              : t("未在常见目录发现未接入的本地日志"),
          );
          tab.display();
        } catch (e) {
          new Notice(t("扫描失败：{error}", { error: e?.message || String(e) }));
          scanBtn.disabled = false;
          scanBtn.textContent = t("扫描发现");
        }
      }, "ad-btn--soft ad-btn--compact");
      tab.bigButton(headActions, t("+ 添加自定义追踪源"), () => new CustomTrackingAgentModal(tab.app, null, list, (entry) => {
        list.push(entry);
        tab.subOpen["custom-tracking"] = true;
        persist();
      }, { customAcpList: s.customAcpAgents || [] }).open(), "ad-btn--soft ad-btn--compact");
    },
  });

  if (scanState?.ran) {
    const existingIds = new Set(list.map((x) => x.id));
    const existingPaths = new Set(list.map((x) => pathKey(resolveCustomTrackingPath(x))).filter(Boolean));
    const pending = (scanState.candidates || []).filter(
      (c) => !existingIds.has(c.id) && !existingPaths.has(pathKey(c.path)),
    );
    const scanBox = box.createDiv({ cls: "ad-custom-track__scan" });
    const scanHead = scanBox.createDiv({ cls: "ad-custom-acp__head" });
    scanHead.createSpan({
      cls: "ad-custom-acp__name",
      text: pending.length
        ? t("发现 {n} 个可接入的本地追踪源", { n: pending.length })
        : t("未发现新的可接入本地日志"),
    });
    const scanHeadBtns = scanHead.createDiv({ cls: "ad-custom-track__head-actions" });
    const acpSet = new Set((s.customAcpAgents || []).map((x) => x.id));
    const addCandidate = (cand) => {
      const entry = normalizeCustomTrackingEntry(cand, { reservedIds: acpSet });
      if (!entry || list.some((x) => x.id === entry.id)) return false;
      list.push(entry);
      return true;
    };
    if (pending.length > 1) {
      tab.bigButton(scanHeadBtns, t("全部一键添加"), () => {
        let added = 0;
        for (const cand of pending) if (addCandidate(cand)) added++;
        if (added) persist();
      }, "ad-btn--cta ad-btn--compact");
    }
    tab.bigButton(scanHeadBtns, t("收起"), () => {
      tab._customTrackingScan = null;
      tab.display();
    }, "ad-btn--ghost ad-btn--compact");

    if (pending.length) {
      const candList = scanBox.createDiv({ cls: "ad-custom-acp__list" });
      for (const cand of pending) {
        const row = candList.createDiv({ cls: "ad-custom-acp__item" });
        const info = row.createDiv({ cls: "ad-custom-acp__info" });
        const top = info.createDiv({ cls: "ad-custom-acp__top" });
        top.createSpan({ cls: "ad-custom-acp__name", text: cand.name });
        top.createSpan({ cls: "ad-delegate-pill", text: cand.id });
        const fmtLabel = TRACKING_FORMAT_SHORT[cand.format] ? TRACKING_FORMAT_SHORT[cand.format]() : cand.format;
        top.createSpan({ cls: "ad-delegate-pill", text: fmtLabel });
        top.createSpan({ cls: "ad-muted", text: t("发现 {n} 个文件", { n: cand.fileCount }) });
        info.createDiv({ cls: "ad-custom-acp__cmd", text: cand.path });
        const acts = row.createDiv({ cls: "ad-custom-acp__actions" });
        tab.bigButton(acts, t("一键添加"), () => {
          if (addCandidate(cand)) persist();
        }, "ad-btn--cta ad-btn--compact");
        tab.bigButton(acts, t("编辑后添加"), () => new CustomTrackingAgentModal(tab.app, null, list, (entry) => {
          list.push(entry);
          persist();
        }, { customAcpList: s.customAcpAgents || [], prefill: cand }).open(), "ad-btn--ghost ad-btn--compact");
      }
    } else {
      const emptyWrap = scanBox.createDiv({ cls: "ad-custom-track__empty" });
      emptyWrap.createDiv({
        cls: "ad-hint",
        text: t("未在常见目录发现未接入的魔改客户端日志。可点「+ 添加自定义追踪源」手动选目录自动识别，或复制通用接入 Prompt 发给你的客户端 AI。"),
      });
      tab.bigButton(emptyWrap, t("复制通用接入 Prompt"), () => {
        const prompt = buildCustomTrackingPrompt({ id: "corp-agent", name: "公司 AI 助手", format: "generic-jsonl" });
        if (writeClipboard(prompt, { app: p.app })) {
          new Notice(t("已复制接入 Prompt，可直接发给客户端 AI 或开发助手"));
        } else {
          new Notice(t("无法写入剪贴板"));
        }
      }, "ad-btn--soft ad-btn--compact");
    }
  }

  if (!list.length) {
    box.createDiv({ cls: "ad-hint", text: t("尚未添加自定义追踪源（可先点右上角「扫描发现」自动识别，或手动添加）") });
    return;
  }
  const floor = p.usage?.sinceMs?.() || 0;
  const listEl = box.createDiv({ cls: "ad-custom-acp__list" });
  for (const entry of list) {
    const item = listEl.createDiv({ cls: "ad-custom-acp__item" });
    const info = item.createDiv({ cls: "ad-custom-acp__info" });
    const top = info.createDiv({ cls: "ad-custom-acp__top" });
    top.createSpan({ cls: "ad-custom-acp__name", text: entry.name || entry.id });
    top.createSpan({ cls: "ad-delegate-pill", text: entry.id });
    const fmtLabel = TRACKING_FORMAT_SHORT[entry.format] ? TRACKING_FORMAT_SHORT[entry.format]() : entry.format;
    top.createSpan({ cls: "ad-delegate-pill", text: fmtLabel });
    const resolved = resolveCustomTrackingPath(entry) || entry.path || "";
    info.createDiv({ cls: "ad-custom-acp__cmd", text: resolved });
    const diag = diagnoseCustomTrackingSource(entry, p.usage, {
      floor,
      isPrimary: p.isPrimary?.(entry.id),
    });
    const diagCls = diag.status === "ok" ? " is-ok" : diag.status === "warn" ? " is-warn" : diag.status === "missing" ? " is-missing" : "";
    info.createDiv({ cls: `ad-custom-track__diag${diagCls}`, text: diag.message });
    const actions = item.createDiv({ cls: "ad-custom-acp__actions" });
    tab.toggle(actions, entry.enabled !== false, (v) => {
      entry.enabled = v;
      if (!v && Array.isArray(s.primaryAgents)) s.primaryAgents = s.primaryAgents.filter((x) => x !== entry.id);
      persist();
    });
    tab.bigButton(actions, t("复制接入说明"), () => {
      const prompt = buildCustomTrackingPrompt(entry);
      if (writeClipboard(prompt, { app: p.app })) {
        new Notice(t("已复制接入 Prompt，可直接发给客户端 AI 或开发助手"));
      } else {
        new Notice(t("无法写入剪贴板"));
      }
    }, "ad-btn--compact ad-btn--ghost");
    tab.bigButton(actions, t("编辑"), () => new CustomTrackingAgentModal(tab.app, entry, list, (next) => {
      Object.assign(entry, next);
      persist();
    }, { customAcpList: s.customAcpAgents || [] }).open(), "ad-btn--compact ad-btn--ghost");
    tab.bigButton(actions, t("删除"), () => {
      const idx = list.indexOf(entry);
      if (idx >= 0) list.splice(idx, 1);
      if (s.agents) delete s.agents[entry.id];
      if (s.autoLogAgents) delete s.autoLogAgents[entry.id];
      if (Array.isArray(s.primaryAgents)) s.primaryAgents = s.primaryAgents.filter((x) => x !== entry.id);
      persist();
    }, "ad-btn--compact ad-btn--ghost");
  }
}

function renderSourceScanCard(tab, body, s, p) {
  const detection = typeof p.detectedHarnesses === "function"
    ? p.detectedHarnesses()
    : detectInstalledHarnesses({ cfg: s });
  const detectedMap = detection?.detected || {};
  const orderedIds = settingsAgentOrder(s, "tracking", (id) => p.agentEnabled(id));
  const enabledIds = orderedIds.filter((id) => p.agentEnabled(id));
  const disabledIds = orderedIds.filter((id) => !p.agentEnabled(id));

  const sourceCard = tab.card(body, t("来源与扫描"), t("默认只开启本机已安装的 Harness；最多三位主力读取全部历史"));
  if (enabledIds.length) {
    const enabledBody = tab.subDetails(
      sourceCard,
      "enabled-agents",
      t("已启用的 Harness（{n}）", { n: enabledIds.length }),
    );
    const grid = enabledBody.createDiv({ cls: "ad-set-agents" });
    for (const id of enabledIds) {
      tab.renderTrackingAgentCard(grid, id, {
        enabled: true,
        primary: p.isPrimary(id),
        detected: !!detectedMap[id],
      });
    }
    tab.agentReorder(grid, "tracking", ".ad-set-agent");
  } else {
    const grid = sourceCard.createDiv({ cls: "ad-set-agents" });
    grid.createDiv({ cls: "ad-hint", text: t("当前没有已启用的 Harness，点击下方「重新检测 Harness」自动识别本机工具，或展开下方列表手动开启。") });
  }

  if (disabledIds.length) {
    const disabledBody = tab.subDetails(
      sourceCard,
      "disabled-agents",
      t("未安装或已关闭的 Harness（{n}）", { n: disabledIds.length }),
    );
    const disabledGrid = disabledBody.createDiv({ cls: "ad-set-agents ad-set-agents--disabled" });
    for (const id of disabledIds) {
      tab.renderTrackingAgentCard(disabledGrid, id, {
        enabled: false,
        primary: false,
        detected: !!detectedMap[id],
      });
    }
  }

  tab.renderClientWikiHint(sourceCard);
  const scanBar = sourceCard.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(scanBar, t("立即扫描"), () => p.scanNow(), "mod-cta");
  tab.bigButton(scanBar, t("重新检测 Harness"), () => p.redetectHarnesses?.());
  renderCustomTrackingSection(tab, sourceCard);
  renderRemoteHostsSection(tab, sourceCard);

  const sourceMore = tab.subDetails(sourceCard, "source-more", t("更多设置"));
  const spiralCutoff = p.spiralJournalCutoff?.();
  const cutoff = tab.rowNumber(sourceMore, t("日记日期分界"),
    spiralCutoff == null ? t("此时刻之前计入前一天") : t("已跟随螺旋日程，请在螺旋日程中修改"),
    spiralCutoff ?? s.dayCutoff, 0, 23.99, (v) => p.setStandaloneDayCutoff(v));
  cutoff.disabled = spiralCutoff != null;
  tab.rowNumber(sourceMore, t("扫描间隔（秒）"), "", s.pollSeconds, 5, 300, (v) => { s.pollSeconds = v; p.saveSettings(); p.scheduleScan(); });
  tab.rowNumber(sourceMore, t("SSH 远端同步多少天"), t("本机各 Agent 读多少历史，在上方 Agent 卡片的「历史范围」里设置"), s.fullHistoryDays, 1, 365, (v) => { s.fullHistoryDays = v; p.saveSettings(); p.scanNow(true); });
  tab.rowToggle(sourceMore, t("识别 side chat 和母子关系"), t("Claude 桌面版子会话与母子关联"), s.claudeDesktop !== false, (v) => { s.claudeDesktop = v; p.saveSettings(); p.scanNow(true); });
  for (const [statusFn, installFn, uninstallFn, agentId, label, outdatedMsg, installedMsg, missingMsg] of [
    [
      "cursorHooksStatus", "installCursorHooks", "uninstallCursorHooks", "cursor", "Grok Build Hooks",
      "Grok Build Hooks 需要更新（{matched}/{total}）",
      "已配置 Grok Build（原 Cursor）3.30.14+ Hooks（{matched}/{total}）",
      "未安装 Grok Build Hooks；仅追踪安装后的 Grok Build（原 Cursor）3.30.14+ 新会话或新对话轮次",
    ],
    [
      "traeHooksStatus", "installTraeHooks", "uninstallTraeHooks", "trae", "Trae Hooks",
      "Trae Hooks 需要更新（{matched}/{total}）",
      "已配置 Trae Hooks（{matched}/{total}）；需在 Trae 设置 → Hooks 开启「全局 Hooks」（若沙箱拦截写盘请切到「本地自动运行」）",
      "未安装 Trae Hooks；安装并在 Trae 设置 → Hooks 开启「全局 Hooks」后可追踪 Trae 会话",
    ],
  ]) {
    if (typeof p[statusFn] !== "function" || !p.agentEnabled(agentId)) continue;
    const h = p[statusFn]();
    const statusText = h.outdated
      ? t(outdatedMsg, { matched: h.matchedEvents, total: h.totalEvents })
      : h.installed
        ? t(installedMsg, { matched: h.matchedEvents, total: h.totalEvents })
        : t(missingMsg);
    tab.row(sourceMore, label, statusText, (right) => {
      tab.bigButton(right, h.installed && !h.outdated ? t("更新 Hooks") : t("安装 Hooks"), () => {
        try { p[installFn](); } catch (e) { p.notice?.(e.message || String(e)); }
        tab.display();
      });
      if (h.installed || h.matchedEvents > 0 || h.scriptExists) {
        tab.bigButton(right, t("卸载 Hooks"), () => {
          try { p[uninstallFn](); } catch (e) { p.notice?.(e.message || String(e)); }
          tab.display();
        });
      }
    });
  }
  tab.bigButton(sourceMore.createDiv({ cls: "ad-btnrow" }), t("导入螺旋日程的历史"), () => p.importNautilus());
  const logDetails = tab.subDetails(sourceMore, "log-paths", t("本机日志"));
  const paths = logDetails.createDiv({ cls: "ad-pathlist" });
  for (const [id, a] of Object.entries(AGENTS)) {
    const r = paths.createDiv({ cls: "ad-pathrow" });
    agentIcon(r.createSpan({ cls: "ad-glyph", attr: { style: `color:${a.color}` } }), id);
    r.createSpan({ cls: "ad-pathrow__name", text: a.name });
    r.createSpan({ cls: "ad-pathrow__path", text: a.where[0] });
    r.createSpan({ cls: "ad-muted", text: p.agentEnabled(id) ? t("读") : t("不读") });
  }
  const errs = p.usage.errors || [];
  if (errs.length) {
    for (const x of errs.slice(-6)) logDetails.createDiv({ cls: "ad-error-line", text: `${x.path}: ${x.message}` });
  }
}

function renderJournalArchiveCard(tab, body, s, p, d) {
  const jr = tab.card(body, t("日记与归档"), t("将会话记录写入今天的日记"));
  tab.rowToggle(jr, t("启用日记写入"), "", s.journalAutoWrite !== false, (v) => { s.journalAutoWrite = v; p.saveSettings(); });
  const det = detectJournalFormat(tab.app, s);
  tab.rowText(jr, t("日记目录"), t("当前：{folder}；今天：{path}", { folder: det.folder || t("库根目录"), source: det.folderSource, path: journalPath(tab.app, s) }), s.journalFolder || "", t("自动：{folder}", { folder: det.folder || t("库根目录") }), (v) => { s.journalFolder = v.trim(); p.saveSettings(); tab.display(); });
  tab.rowText(jr, t("日记文件名格式"), t("例如 YYYY-MM-DD；当前：{format}", { format: det.format, source: det.source }), s.journalFormat || "", t("自动：{format}", { format: det.format }), (v) => { s.journalFormat = v.trim(); p.saveSettings(); tab.display(); });
  const policy = typeof p.getJournalPolicy === "function" ? p.getJournalPolicy() : (s.journalPolicy || {});
  const hasSpiral = isSpiralInstalled(tab.app);
  const obsTpl = detectObsidianDailyTemplate(tab.app);
  tab.row(
    jr,
    t("今日日记创建方式"),
    hasSpiral
      ? t("与螺旋日程共用同一套设定；选「手动新建」时两款插件都会等你建好后再读写")
      : t("今日日记不存在时的处理方式；选「手动新建」时会等你建好后再写入"),
    (rr) => {
      const box = rr.createDiv({ cls: "ad-jpolicy-inline" });
      tab.segmented(
        box,
        [{ id: "auto", label: t("自动新建") }, { id: "manual", label: t("手动新建") }],
        policy.mode === "manual" ? "manual" : "auto",
        (v) => {
          if (typeof p.updateJournalPolicy === "function") {
            p.updateJournalPolicy({ mode: v, configured: true }).then(() => tab.display());
          } else {
            s.journalPolicy = { ...(s.journalPolicy || {}), mode: v, configured: true };
            p.saveSettings();
            tab.display();
          }
        },
      );
      if (typeof p.promptJournalPolicyIfNeeded === "function") {
        const wizardBtn = box.createEl("button", { cls: "ad-linkbtn", text: t("打开引导弹窗"), attr: { type: "button" } });
        wizardBtn.onclick = async () => {
          const res = await p.promptJournalPolicyIfNeeded({ caller: "settings", manualTrigger: true });
          if (res?.saved && res?.policy?.mode === "auto" && p.autoLog) {
            const day = p.autoLog.dayKey();
            if (!p.autoLog.journalFile(day)) {
              const created = await p.autoLog.createJournal(day);
              if (created) new Notice(t("已新建今日日记：{path}", { path: created.path }));
            }
          }
          tab.display();
        };
      }
    },
  );
  if (policy.mode !== "manual") {
    tab.rowSelect(
      jr,
      t("新建日记模板"),
      t("指定要套用的模板内容；支持 {{title}}、{{date}}、{{date:YYYY-MM-DD}}、{{time}} 和 {{ai}}"),
      [
        { id: "obsidian", label: obsTpl ? t("跟随 Obsidian 模板（{name}）", { name: obsTpl }) : t("跟随 Obsidian 模板（当前未配置）") },
        { id: "file", label: t("指定库内文件") },
        { id: "custom", label: t("手动输入模板") },
        { id: "none", label: t("空白日记") },
      ],
      policy.templateSource || "obsidian",
      (v) => {
        p.updateJournalPolicy?.({ templateSource: v, configured: true }).then(() => tab.display());
      },
    );
    if (policy.templateSource === "file") {
      tab.row(jr, t("模板文件路径"), t("选择库内 Markdown 文件作为新建日记的模板"), (rr) => {
        const row = rr.createDiv({ cls: "ad-jpolicy-filerow" });
        const inp = row.createEl("input", {
          cls: "ad-input",
          type: "text",
          value: policy.templatePath || "",
          attr: { placeholder: t("输入库内模板路径，如：Templates/Daily.md") },
        });
        inp.onchange = () => { p.updateJournalPolicy?.({ templatePath: inp.value.trim(), configured: true }); };
        const pick = row.createEl("button", { cls: "ad-btn", text: t("选择文件"), attr: { type: "button" } });
        pick.onclick = () => {
          new VaultMarkdownPickerModal(tab.app, (file) => {
            p.updateJournalPolicy?.({ templatePath: file.path, configured: true }).then(() => tab.display());
          }).open();
        };
      });
    } else if (policy.templateSource === "custom") {
      tab.row(jr, t("模板内容"), t("输入模板正文（支持 {{title}}、{{date}}、{{date:YYYY-MM-DD}}、{{time}}、{{ai}}）"), (rr) => {
        const placeholderText = t("例如：用 YAML 属性头、## 今日计划 与 {{ai}} 占位标记自定义模板");
        const ta = rr.createEl("textarea", {
          cls: "ad-textarea ad-jpolicy-textarea",
          attr: { rows: "4", placeholder: placeholderText },
        });
        ta.value = policy.templateText || "";
        ta.onchange = () => { p.updateJournalPolicy?.({ templateText: ta.value, configured: true }); };
      });
    }
  }
  tab.rowSelect(
    jr,
    t("AI 自动记录区域位置"),
    t("决定首次自动写入或整理时，AI 区块插在日记的哪个位置"),
    [
      { id: "bottom", label: t("日记末尾（默认）") },
      { id: "top", label: t("日记开头（属性头下方）") },
      { id: "after-heading", label: t("指定标题下方") },
      { id: "placeholder", label: t("模板里的 {{ai}} 位置") },
    ],
    policy.aiPlacement || "bottom",
    (v) => { p.updateJournalPolicy?.({ aiPlacement: v, configured: true }).then(() => tab.display()); },
  );
  if (policy.aiPlacement === "after-heading") {
    tab.rowText(
      jr,
      t("目标标题名称"),
      t("输入模板中的标题（如 ## AI 记录），找不到时自动落到日记末尾"),
      policy.aiAnchorHeading || "",
      t("如：## AI 记录 或 今日工作"),
      (v) => { p.updateJournalPolicy?.({ aiAnchorHeading: v.trim(), configured: true }); },
    );
  }
  tab.rowToggle(jr, t("自动会话记录"), t("自动将活跃会话建项并记入今日日记"), s.autoLog === true, (v) => { s.autoLog = v; p.saveSettings(); });
  const autoLogDetails = jr.createEl("details", { cls: "ad-subdetails ad-autolog-picker" });
  autoLogDetails.dataset.section = "auto-log-agents";
  autoLogDetails.open = tab.subOpen["auto-log-agents"] ?? false;
  autoLogDetails.ontoggle = () => { if (autoLogDetails.isConnected) tab.subOpen["auto-log-agents"] = autoLogDetails.open; };
  const agOn = (s.autoLogAgents ||= {});
  const logAgents = AGENT_ORDER.filter((id) => p.agentEnabled(id));
  const enabledCount = () => logAgents.filter((id) => agOn[id] !== false).length;
  const countText = () => (logAgents.length ? t("已启用 {n} / {total}", { n: enabledCount(), total: logAgents.length }) : t("暂无已启用的 Harness"));
  const autoLogSum = autoLogDetails.createEl("summary", { cls: "ad-subdetails__head" });
  autoLogSum.createSpan({ cls: "ad-autolog-picker__title", text: t("记哪几个 Agent") });
  const countEl = autoLogSum.createSpan({ cls: "ad-autolog-picker__count", text: countText() });
  const toggleAllBtn = logAgents.length
    ? autoLogSum.createEl("button", {
      cls: "ad-linkbtn ad-autolog-picker__toggle",
      text: enabledCount() === logAgents.length ? t("全部关闭") : t("全部开启"),
      attr: { type: "button" },
    })
    : null;
  const autoLogBody = autoLogDetails.createDiv({ cls: "ad-subdetails__body" });
  autoLogBody.createDiv({ cls: "ad-row__desc ad-autolog-picker__desc", text: t("选择自动建项的 Agent") });
  const agBox = autoLogBody.createDiv({ cls: "ad-seg ad-seg--many" });
  const btns = [];
  const syncHeader = () => {
    const n = enabledCount();
    countEl.textContent = countText();
    if (toggleAllBtn) toggleAllBtn.textContent = n === logAgents.length ? t("全部关闭") : t("全部开启");
  };
  for (const id of logAgents) {
    const on = agOn[id] !== false;
    const b = agBox.createEl("button", { cls: "ad-seg__btn" + (on ? " is-on" : ""), text: AGENTS[id]?.short || id, attr: { "aria-pressed": String(on) } });
    b.onclick = () => {
      const nextOn = agOn[id] === false;
      agOn[id] = nextOn;
      b.classList.toggle("is-on", nextOn);
      b.setAttribute("aria-pressed", String(nextOn));
      syncHeader();
      p.saveSettings();
    };
    btns.push({ id, b });
  }
  if (toggleAllBtn) {
    toggleAllBtn.onclick = (e) => {
      e?.preventDefault?.();
      e?.stopPropagation?.();
      const turnOn = enabledCount() < logAgents.length;
      for (const { id, b } of btns) {
        agOn[id] = turnOn;
        b.classList.toggle("is-on", turnOn);
        b.setAttribute("aria-pressed", String(turnOn));
      }
      syncHeader();
      p.saveSettings();
    };
  }
  if (!logAgents.length) agBox.createSpan({ cls: "ad-muted", text: t("暂无已启用的 Harness") });
  const rules = (s.recordRules = resolveRecordRules(s));
  const timingRow = tab.row(jr, t("会话计时方式"), "", (rr) => {
    tab.segmented(
      rr,
      [
        { id: "child", label: t("子块 ⏱（默认 · 与螺旋日程一致）") },
        { id: "inline", label: t("行首 HH:MM-HH:MM（传统）") },
      ],
      rules.showTimeRange ? "inline" : "child",
      (v) => { rules.showTimeRange = v === "inline"; p.saveSettings(); },
    );
  });
  const timingDesc = timingRow.querySelector(":scope > .ad-row__left");
  timingDesc.createDiv({ cls: "ad-row__desc", text: t("子块 ⏱：母块保留原样（预估时长、预约时段或间歇时间戳），子块 ⏱ 记实际用时，便于在螺旋日程中对照「预计 vs 实际」") });
  timingDesc.createDiv({ cls: "ad-row__desc", text: t("行首时段：按旧版在任务行首写入 HH:MM-HH:MM 起止时间段") });
  tab.rowSegmented(jr, t("AI 记录显示方式"), t("控制笔记中默认展开的记录"), [
    { id: "collapsed", label: t("默认折叠") },
    { id: "expanded", label: t("默认展开") },
    { id: "latest5", label: t("最新五条") },
    { id: "latest3", label: t("最新三条") },
    { id: "latest1", label: t("最新一条") },
  ], s.aiRecordDisplay || DEFAULTS.aiRecordDisplay, (v) => { s.aiRecordDisplay = v; p.saveSettings(); p.refreshUI(); tab.display(); });
  tab.rowSegmented(jr, t("AI 记录默认视图"), t("控制顶层 AI 自动记录默认以哪种形式展示；单条记录仍可在行尾单独切换"), [
    { id: "table", label: t("表格") },
    { id: "outline", label: t("大纲") },
    { id: "cards", label: t("卡片") },
    { id: "timeline", label: t("时间线") },
  ], defaultRecordViewMode(s), (v) => {
    s.aiRecordDefaultView = v;
    p.saveSettings();
    p.refreshUI();
    p.app?.workspace?.iterateAllLeaves?.((leaf) => {
      if (leaf?.view?.getMode?.() === "preview") leaf.view.previewMode?.rerender?.(true);
    });
    tab.display();
  });
  tab.rowToggle(jr, t("关键词配色与图标"), t("Logseq 风格的关键词颜色与图标；同时开着 Logseq Style Tasks 时，请关掉它的「格式化任务关键词」"), s.keywordStyle !== false, (v) => { s.keywordStyle = v; p.saveSettings(); p.refreshUI(); tab.display(); });
  const jrBtns = jr.createDiv({ cls: "ad-btnrow" });
  tab.bigButton(jrBtns, t("现在整理一次"), () => p.autoLog.logNow());

  const jrMore = tab.subDetails(jr, "recording-more", t("更多设置"));
  tab.row(jrMore, t("自动记录颗粒度"), t("选择记录的时机"), (rr) => {
    tab.segmented(rr, [{ id: "latest", label: t("最新进展") }, { id: "round", label: t("每轮记录") }, { id: "paused", label: t("停歇或归档") }], s.autoLogGranularity || DEFAULTS.autoLogGranularity, (v) => { s.autoLogGranularity = v; p.saveSettings(); tab.display(); });
  });
  tab.rowNumber(jrMore, t("首次记录最近多少轮"), t("第一次接入某个会话 / Bot 时只补最近几轮；之后只记当天产生的新轮次"), s.autoLogFirstRounds || DEFAULTS.autoLogFirstRounds, 1, 100, (v) => { s.autoLogFirstRounds = Math.max(1, Math.round(v)); p.saveSettings(); });

  tab.rowToggle(jrMore, t("把状态改成 DELEGATED"), "", d.markStatus !== false, (v) => { d.markStatus = v; p.saveSettings(); });
  tab.rowToggle(jrMore, t("写 🔗 绑定行"), t("删除绑定行可解除关联"), d.writeLink !== false, (v) => { d.writeLink = v; p.saveSettings(); });
  tab.rowToggle(jrMore, t("委派任务回写"), t("委派完成后写 💬 结论"), s.autoWriteResult !== false, (v) => { s.autoWriteResult = v; p.saveSettings(); });
  tab.rowToggle(jrMore, t("回写日记"), t("更新已绑定任务的状态与结论"), s.journalSync !== false, (v) => { s.journalSync = v; p.saveSettings(); });
  for (const [key, label, desc] of [
    ["resultBack", t("会话结论写回（💬）"), ""],
    ["agentKw", t("状态关键词跟着会话"), ""],
    ["autoLogKw", t("自动记的条目也跟着切状态"), ""],
    ["kidBlocks", t("子会话和 side chat 子块"), ""],
  ]) {
    tab.rowToggle(jrMore, label, desc, s[key] !== false, (v) => { s[key] = v; p.saveSettings(); });
  }
  tab.rowToggle(jrMore, t("归档的会话记成 DONE"), "", s.autoLogArchiveDone !== false, (v) => { s.autoLogArchiveDone = v; p.saveSettings(); });
  tab.rowToggle(jrMore, t("整理完弹通知"), "", s.autoLogNotify !== false, (v) => { s.autoLogNotify = v; p.saveSettings(); });

  const rulesBox = tab.subDetails(jrMore, "record-rules", t("记录规则细则"));
  tab.rowToggle(rulesBox, t("母块标题自动加粗"), t("生成 AI 自动记录时用 **标题** 突出显示"), rules.boldTitle !== false, (v) => { rules.boldTitle = v; p.saveSettings(); });
  tab.rowToggle(rulesBox, t("标题自动带项目 / Bot 前缀"), t("工作区项目或 Grok Bot 自动加上「名称 -> 」"), rules.projectPrefix !== false, (v) => { rules.projectPrefix = v; p.saveSettings(); });
  tab.rowToggle(rulesBox, t("项目前缀加双链（[[项目]]）"), t("自动记录标题里的项目前缀写成 [[项目]] -> 任务名"), rules.projectWikiLink === true, (v) => { rules.projectWikiLink = v; p.saveSettings(); });
  tab.rowNumber(rulesBox, t("生成标题最大字数"), t("10–60 字，默认 22"), rules.titleMax || DEFAULT_RECORD_RULES.titleMax, 10, 60, (v) => { rules.titleMax = Math.max(10, Math.min(60, Math.round(v))); p.saveSettings(); });
  tab.rowNumber(rulesBox, t("Grok Bot 无新对话自动 DONE（分钟）"), t("0 表示不自动标为 DONE；默认 120 分钟"), s.autoLogGrokBotDoneMinutes ?? DEFAULTS.autoLogGrokBotDoneMinutes, 0, 1440, (v) => { s.autoLogGrokBotDoneMinutes = Math.max(0, Math.round(v)); p.saveSettings(); });

  const tpl = tab.subDetails(jrMore, "template-archive", t("整理日志模板与归档"));
  tab.rowToggle(tpl, t("日志杂乱时提醒整理"), t("每新增 4 条记录提醒，每天最多 2 次"), s.organizeJournalSuggest !== false, (v) => { s.organizeJournalSuggest = v; p.saveSettings(); });
  tab.rowSelect(
    tpl,
    t("整理模板"),
    t("设置笔记分区的标题和顺序"),
    [["auto", t("跟随界面（默认）")], ["zh", t("中文模板")], ["en", "English template"], ["custom", t("自定义模板")]].map(([id, label]) => ({ id, label })),
    s.journalLayout ? "custom" : s.journalLayoutLanguage || "auto",
    (val) => {
      if (val === "custom") s.journalLayout = builtinJournalLayout(s.journalLayoutLanguage === "auto" ? currentLanguage() : s.journalLayoutLanguage || currentLanguage());
      else { s.journalLayout = null; s.journalLayoutLanguage = val; }
      p.saveSettings(); tab.display();
    },
  );
  if (s.journalLayout) {
    s.journalLayout = configuredJournalLayout(s);
    const names = { active: t("正在做"), todo: t("还要做"), done: t("已完成") };
    tab.rowSelect(
      tpl,
      t("分区顺序"),
      "",
      [["active", "todo", "done"], ["active", "done", "todo"], ["todo", "active", "done"], ["todo", "done", "active"], ["done", "active", "todo"], ["done", "todo", "active"]].map((keys) => ({ id: keys.join(","), label: keys.map((key) => names[key]).join(" → ") })),
      s.journalLayout.order.join(","),
      (val) => { s.journalLayout = journalLayout({ ...s.journalLayout, order: val.split(",") }); p.saveSettings(); },
    );
    for (const key of JOURNAL_LAYOUT_DEFAULT.order) {
      const input = tab.rowText(tpl, t("{section}标题", { section: names[key] }), "", s.journalLayout.titles[key], names[key], (value) => {
        try { s.journalLayout = journalLayout({ ...s.journalLayout, titles: { ...s.journalLayout.titles, [key]: value } }); p.saveSettings(); }
        catch (error) { input.value = s.journalLayout.titles[key]; new Notice(error.message); }
      });
    }
  }
  tab.rowText(tpl, t("默认归档位置"), t("库内 Markdown 路径"), s.doneArchivePath, DEFAULTS.doneArchivePath, (v) => { try { s.doneArchivePath = archivePath(v); p.saveSettings(); } catch (e) { new Notice(e.message); } }, "ad-input--wide");
  tab.rowSegmented(tpl, t("归档顺序"), "", [{ id: "prepend", label: t("插到开头") }, { id: "append", label: t("追加到末尾") }], s.archiveOrder || "prepend", (v) => { s.archiveOrder = v; p.saveSettings(); });
  tab.bigButton(tpl.createDiv({ cls: "ad-btnrow" }), t("恢复默认整理模板"), () => { s.journalLayout = null; s.journalLayoutLanguage = "auto"; p.saveSettings(); tab.display(); });
}

function renderSummaryModelCard(tab, body, s, p) {
  const detected = detectJournalProviders({ cfg: s });
  const detectedNames = detected.available.map((x) => x.label).join("、");
  const modelSub = detected.available.length
    ? t("可单独指定用于总结的 Agent 或 API（不影响委派主力）· 已检测到：{list}", { list: detectedNames })
    : t("可单独指定用于总结的 Agent 或 API（不影响委派主力）· 未检测到已登录 CLI");
  const modelCard = tab.card(body, t("任务结论与总结模型"), modelSub);
  const curProvider = s.autoLogProvider || "auto";
  const resolved = resolveJournalProvider(s);
  const autoTarget = detected.providers.find((x) => x.id === detected.recommended);
  const providerOptions = tab.detectedProviderChoices(detected, {
    id: "auto",
    label: autoTarget?.available
      ? t("自动挑选本机 CLI（当前：{name}）", { name: autoTarget.label })
      : t("自动挑选本机 CLI"),
  });
  tab.rowSelect(modelCard, t("总结使用的 Agent / 来源"), t("单独为日志整理与结论总结指定本机已登录 CLI，或自填兼容 OpenAI 格式的 API"), providerOptions, curProvider, (v) => {
    s.autoLogProvider = v;
    s.autoLogModel = v === "auto" ? "" : (JOURNAL_PROVIDERS[v]?.defaultModel || "");
    s.roundPolishModel = "";
    s.autoLogPath = "";
    p.saveSettings();
    tab.display();
  });

  if (resolved === "api") {
    const matchedPreset = API_PRESETS.find((x) => x.url === (s.autoLogApiUrl || "").trim())?.id || "custom";
    tab.rowSelect(
      modelCard,
      t("API 预设"),
      t("快捷填入地址与默认模型"),
      [{ id: "custom", label: t("手动填写") }, ...API_PRESETS.map((x) => ({ id: x.id, label: x.id === "ollama" ? t("本地 Ollama") : x.label }))],
      matchedPreset,
      (id) => {
        const hit = API_PRESETS.find((x) => x.id === id);
        if (!hit) return;
        s.autoLogApiUrl = hit.url;
        s.autoLogModel = hit.model;
        p.saveSettings();
        tab.display();
      },
    );
  }
  tab.renderApiCredentialsAndEffort(modelCard, {
    showApi: resolved === "api",
    showEffort: resolved === "codex",
    urlLabel: "API Base URL",
    urlValue: s.autoLogApiUrl || "",
    onUrlChange: (v) => { s.autoLogApiUrl = v.trim(); p.saveSettings(); },
    keyLabel: "API Key",
    keyValue: s.autoLogApiKey || "",
    onKeyChange: (v) => { s.autoLogApiKey = v.trim(); p.saveSettings(); },
    effortLabel: t("整理与润色的推理强度"),
    effortValue: s.autoLogEffort || "low",
    onEffortChange: (v) => { s.autoLogEffort = v; p.saveSettings(); tab.display(); },
  });

  const spec = JOURNAL_PROVIDERS[resolved];
  tab.providerPresetRow(modelCard, {
    label: t("常用模型预设"),
    desc: t("点选可填入下方模型框"),
    resolved,
    emptyLabel: t("自定义输入"),
    value: s.autoLogModel || spec?.defaultModel || "",
    onChange: (m) => { if (m) { s.autoLogModel = m; p.saveSettings(); tab.display(); } },
    showAgyRefresh: true,
    agyPath: s.autoLogPath || s.delegate?.antigravity?.path || "",
  });

  const modelPlaceholder = resolved === "api" ? "deepseek-chat" : (spec?.defaultModel || t("留空用 CLI 默认模型"));
  tab.renderModelTestRow(modelCard, {
    label: t("整理用的模型"),
    desc: t("填写模型名或别名；留空使用当前方式默认模型"),
    value: s.autoLogModel || "",
    placeholder: modelPlaceholder,
    wide: resolved === "api",
    onChange: (v) => { s.autoLogModel = v.trim(); p.saveSettings(); },
    pendingText: t("正在测试整理模型连接…"),
    testFn: () => testJournalModel(s),
  });
  tab.rowToggle(modelCard, t("每轮结论让模型润色"), t("适用于简略和标准记录；关闭后直接按本地规则截取"), s.roundPolish !== false, (v) => { s.roundPolish = v; p.saveSettings(); });

  tab.rowSegmented(
    modelCard,
    t("自动日志详细程度"),
    t("简略：任务+结论合一段｜标准：问答各一句｜详细：保留摘录与步骤"),
    [{ id: "brief", label: t("简略（默认）") }, { id: "standard", label: t("标准") }, { id: "detailed", label: t("详细") }],
    s.autoLogDetail || "brief",
    (v) => { changeLogDetail(s, v); p.saveSettings(); tab.display(); },
  );

  const curStyle = s.conclusionStyle || DEFAULTS.conclusionStyle;
  tab.rowSegmented(
    modelCard,
    t("结论总结风格"),
    t("决定 AI 提炼任务结论时的表达方式；选「自定义」可完全接管提示词模板"),
    [
      { id: "balanced", label: t("精准完整") },
      { id: "concise", label: t("极简要点") },
      { id: "structured", label: t("结构化") },
      { id: "custom", label: t("自定义") },
    ],
    curStyle,
    (v) => { s.conclusionStyle = v; p.saveSettings(); tab.display(); },
  );

  tab.row(modelCard, t("结论字数上限"), t("分别控制编码、问答、多轮合并与兜底上限（字）"), (rr) => {
    const gridEl = rr.createDiv({ cls: "ad-num-grid" });
    const addCell = (lbl, val, min, max, onSet) => {
      const cell = gridEl.createDiv({ cls: "ad-num-cell" });
      cell.createSpan({ cls: "ad-num-cell__label", text: lbl });
      tab.numberInput(cell, val, min, max, onSet);
    };
    addCell(t("编码"), s.conclusionMaxCode || DEFAULTS.conclusionMaxCode, 20, 400, (v) => { s.conclusionMaxCode = Math.max(20, Math.round(v)); p.saveSettings(); });
    addCell(t("问答"), s.conclusionMaxQA || DEFAULTS.conclusionMaxQA, 40, 800, (v) => { s.conclusionMaxQA = Math.max(40, Math.round(v)); p.saveSettings(); });
    addCell(t("合并"), s.conclusionMaxMerge || DEFAULTS.conclusionMaxMerge, 60, 600, (v) => { s.conclusionMaxMerge = Math.max(60, Math.round(v)); p.saveSettings(); });
    addCell(t("兜底"), s.resultMax || DEFAULTS.resultMax, 40, 2000, (v) => { s.resultMax = Math.max(40, Math.round(v)); p.saveSettings(); });
  });

  let tplTa = null;
  if (curStyle === "custom") {
    const tplField = modelCard.createDiv({ cls: "ad-field" });
    tplField.createDiv({ cls: "ad-field__label", text: t("自定义总结提示词模板") });
    tplField.createDiv({ cls: "ad-field__desc", text: t("支持占位符 {{task}}、{{reply}}、{{codeMax}}、{{qaMax}}；不写占位符也会自动在末尾附上任务和回复。") });
    tplTa = tplField.createEl("textarea", { cls: "ad-textarea", attr: { rows: "6" } });
    tplTa.value = s.conclusionPromptTemplate || DEFAULT_CUSTOM_CONCLUSION_PROMPT;
    tplTa.onchange = () => {
      const val = tplTa.value.trim();
      s.conclusionPromptTemplate = val === DEFAULT_CUSTOM_CONCLUSION_PROMPT.trim() ? "" : val;
      p.saveSettings();
    };
  } else {
    tab.rowText(modelCard, t("结论总结补充要求"), t("可选，附加到整理与每轮润色提示词末尾（例如「先写改动文件再写验证结果」）；留空使用默认规则"), s.summaryPrompt || "", t("例如：先写核心结论，再写未验证项"), (v) => { s.summaryPrompt = v.trim(); p.saveSettings(); }, "ad-input--wide");
  }
  const previewRow = modelCard.createDiv({ cls: "ad-btnrow" });
  const previewOut = modelCard.createDiv({ cls: "ad-hint" });
  tab.bigButton(previewRow, t("用样例试跑总结"), async () => {
    previewOut.textContent = t("生成中…");
    try {
      const res = await previewConclusion(s);
      previewOut.textContent = res.result
        ? t("样例总结（{ms}ms · {kind}）：{result}", { ms: res.ms, kind: res.kind || "-", result: res.result })
        : t("样例总结（{ms}ms · {kind}）：未提取到有效结论（已回退本地规则）", { ms: res.ms, kind: res.kind || "-" });
    } catch (e) {
      previewOut.textContent = t("试跑失败：{error}", { error: e?.message || String(e) });
    }
  }, "ad-btn--soft");
  if (curStyle === "custom" && tplTa) {
    tab.bigButton(previewRow, t("恢复默认提示词"), () => {
      s.conclusionPromptTemplate = "";
      tplTa.value = DEFAULT_CUSTOM_CONCLUSION_PROMPT;
      p.saveSettings();
      new Notice(t("已恢复默认总结提示词"));
    }, "ad-btn--ghost");
  }
  const lastErr = p.autoLog?._err || p.journalSync?._lastPolishErr || "";
  if (lastErr) modelCard.createDiv({ cls: "ad-error-line", text: t("最近一次整理 / 润色失败（已回退本地规则）：{error}", { error: lastErr }) });

  tab.rowToggle(modelCard, t("累积后自动合并总结"), t("长任务达到阈值后自动合并多轮记录为一段总结"), !!s.autoLogMerge, (v) => { s.autoLogMerge = v; p.saveSettings(); tab.display(); });
  if (s.autoLogMerge) {
    tab.rowNumber(modelCard, t("累积多少条结论后合并"), t("至少 2 条"), s.autoLogMergeThreshold || 10, 2, 100, (v) => { s.autoLogMergeThreshold = Math.round(v); p.saveSettings(); });
  }

  const modelMore = tab.subDetails(modelCard, "model-more", t("更多设置"));
  tab.rowNumber(modelMore, t("整理超时（秒）"), "", s.autoLogTimeout || 120, 10, 600, (v) => { s.autoLogTimeout = v; p.saveSettings(); });
  tab.rowToggle(modelMore, t("整理失败时使用会话标题"), "", s.autoLogFallback !== false, (v) => { s.autoLogFallback = v; p.saveSettings(); });
  tab.rowToggle(modelMore, t("用 API 前先问我"), t("API 调用会产生费用；同意后 30 分钟内不再问"), s.autoLogApiConfirm !== false, (v) => { s.autoLogApiConfirm = v; p.saveSettings(); });
  tab.rowToggle(modelMore, t("主来源不可用时换备用"), t("撞限额、超时或起不来时换下一个来源，换不上再用会话标题记"), !!s.autoLogFailover, (v) => { s.autoLogFailover = v; p.saveSettings(); tab.display(); });
  if (s.autoLogFailover) {
    const backupOptions = [
      { id: "auto", label: t("自动挑下一个已登录 CLI（没有就用 API）") },
      ...detected.providers.map((x) => ({ id: x.id, label: `${x.label} ${x.available ? t("（已登录）") : x.found ? t("（未登录）") : t("（未安装）")}` })),
      { id: "api", label: t("自定义 API（OpenAI 兼容）") },
    ];
    tab.rowSelect(modelMore, t("备用来源"), "", backupOptions, s.autoLogBackupProvider || "auto", (v) => { s.autoLogBackupProvider = v; p.saveSettings(); });
    tab.rowNumber(modelMore, t("撞限额后冷却（分钟）"), t("冷却期内直接用备用来源"), s.autoLogCooldownMin || 30, 1, 240, (v) => { s.autoLogCooldownMin = Math.max(1, Math.round(v)); p.saveSettings(); });
  }
  if (resolved !== "api") {
    tab.rowText(modelMore, t("整理 CLI 路径"), t("留空自动查找或沿用委派路径"), s.autoLogPath || "", t("自动找"), (v) => { s.autoLogPath = v.trim(); p.saveSettings(); }, "ad-input--wide");
  }
  tab.rowText(modelMore, t("润色用的模型"), t("留空沿用整理模型"), s.roundPolishModel || "", t("同整理用的模型"), (v) => { s.roundPolishModel = v.trim(); p.saveSettings(); });
  tab.rowNumber(modelMore, t("润色超时（秒）"), "", s.roundPolishTimeout || DEFAULTS.roundPolishTimeout, 5, 300, (v) => { s.roundPolishTimeout = v; p.saveSettings(); });
  tab.rowNumber(modelMore, t("整理间隔（分钟）"), t("至少 5 分钟"), s.autoLogEvery || 20, 5, 240, (v) => { s.autoLogEvery = v; p.saveSettings(); });
  tab.rowNumber(modelMore, t("首次整理延迟（分钟）"), "", s.autoLogStartDelay ?? 1, 1, 240, (v) => { s.autoLogStartDelay = v; p.saveSettings(); });
  tab.rowNumber(modelMore, t("最短记录时长（分钟）"), t("0 表示立即记录"), s.autoLogMinMinutes ?? 1, 0, 120, (v) => { s.autoLogMinMinutes = v; p.saveSettings(); });
  tab.rowNumber(modelMore, t("暂停判定（分钟）"), t("至少 5 分钟"), s.autoLogIdle || 10, 5, 480, (v) => { s.autoLogIdle = v; p.saveSettings(); });
  tab.rowNumber(modelMore, t("每批会话数"), "", s.autoLogBatch || 8, 1, 20, (v) => { s.autoLogBatch = v; p.saveSettings(); });
}

function renderWorklogCard(tab, body, s, p) {
  const card = tab.card(body, t("工作日志"), t("生成日报 / 周报 / 月报的整理指令；留空使用内置提示词（跟随界面语言）"));
  const field = card.createDiv({ cls: "ad-field" });
  field.createDiv({ cls: "ad-field__label", text: t("工作日志提示词") });
  field.createDiv({ cls: "ad-field__desc", text: t("整段替换默认指令；工作记录由程序自动追加，修改后立即用于下一次生成") });
  const area = field.createEl("textarea", { cls: "ad-textarea", attr: { rows: "5", placeholder: worklogInstruction({}) } });
  area.value = s.worklogPrompt || "";
  area.onchange = () => { s.worklogPrompt = area.value.trim(); p.saveSettings(); };
  const row = card.createDiv({ cls: "ad-btnrow" });
  const reset = row.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("重置为内置提示词") });
  reset.onclick = () => { s.worklogPrompt = ""; p.saveSettings(); tab.display(); };
}

function renderDisplayMaintCard(tab, body, s, p) {
  const ui = tab.card(body, t("展示与维护"), t("会话打开方式、面板、编辑器与菜单栏显示、缓存维护"));
  tab.rowSegmented(ui, t("终端会话打开方式"), "", [{ id: "terminal", label: t("终端") }, { id: "desktop", label: t("桌面版") }], s.cliOpen === "desktop" ? "desktop" : "terminal", (v) => { s.cliOpen = v; p.saveSettings(); tab.display(); });
  tab.rowToggle(ui, t("归档的会话不再列出"), "", s.hideArchived !== false, (v) => { s.hideArchived = v; p.saveSettings(); p.refreshUI(); });
  for (const [key, label, desc, fallback, rebuildTab] of [
    ["showEditorPills", t("任务行上的会话状态按钮"), "", true, false],
    ["lineProgress", t("显示任务行进度条与 token 块"), t("在 AI 任务行下方渲染 ASCII 进度条与 token 消耗"), true, true],
    ["lineProgressTokenIcons", t("显示进度条右侧的 token 图标"), t("在进度条右侧用实心 / 空心数据库图标可视化 token 消耗量；关闭后仅保留数字"), true, false],
    ["dragGrip", t("段落尾巴上的小箭头"), t("单击委派；双击或 ⌘ 单击选择 Agent"), true, false],
    ["showRibbonIcon", t("左侧栏图标"), "", true, false],
    ["openDashboardOnStartup", t("启动时打开面板"), "", false, false],
  ]) {
    if (key === "lineProgressTokenIcons" && s.lineProgress === false) continue;
    tab.rowToggle(ui, label, desc, s[key] === undefined ? fallback : s[key] !== false, (v) => {
      s[key] = v;
      p.saveSettings();
      p.applyUiSettings();
      if (rebuildTab) tab.display();
    });
  }
  tab.rowToggle(ui, t("AI 协作回顾"), t("默认开启。查看 token 热力图、项目投入和历史记录；关闭后隐藏入口并关闭回顾页，保留统计数据。"), s.experimentalDashboard !== false, async (enabled) => {
    try { await p.setExperimentalDashboard(enabled); }
    catch (error) { new Notice(t("设置保存失败：{error}", { error: error.message })); }
    tab.display();
  });

  const isMac = process.platform === "darwin" && !isDesktopHost(tab.app);
  tab.mbSwitch = null;
  if (isMac) {
    tab.mbSwitch = tab.rowToggle(ui, t("macOS 菜单栏"), "", s.showMenuBar !== false, (v) => { s.showMenuBar = v; p.saveSettings(); p.applyUiSettings(); });
    tab.row(ui, t("菜单栏快捷键"), t("点输入框后按组合键，需包含 ⌃、⌥ 或 ⌘"), (hkRight) => {
      const hkInput = hkRight.createEl("input", { cls: "ad-hotkey", attr: { type: "text", spellcheck: "false", tabindex: "0", "aria-label": t("菜单栏快捷键") } });
      hkInput.value = hotkeyDisplay(s.menuBarHotkey);
      hkInput.addEventListener("focus", () => {
        hkInput.value = t("按下组合键…");
        hkInput.classList.add("is-capturing");
      });
      hkInput.addEventListener("blur", () => {
        hkInput.value = hotkeyDisplay(s.menuBarHotkey);
        hkInput.classList.remove("is-capturing");
      });
      hkInput.addEventListener("input", () => {
        hkInput.value = hotkeyDisplay(s.menuBarHotkey);
      });
      hkInput.addEventListener("keydown", (event) => {
        event.preventDefault();
        event.stopPropagation();
        if (event.key === "Escape") { hkInput.blur(); return; }
        if (["Control", "Alt", "Shift", "Meta"].includes(event.key)) return;
        const key = hotkeyKeyFromEvent(event);
        if (!key) { hkInput.value = t("只支持 A–Z / 0–9 / F1–F12"); return; }
        if (!event.ctrlKey && !event.altKey && !event.metaKey) { hkInput.value = t("至少加 ⌃ / ⌥ / ⌘"); return; }
        s.menuBarHotkey = hotkeySpecFromEvent(event, key);
        p.saveSettings();
        p.menubar?.update(true);
        new Notice(t("菜单栏快捷键已保存，约 2 秒内生效"));
        hkInput.value = hotkeyDisplay(s.menuBarHotkey);
        hkInput.classList.remove("is-capturing");
        hkInput.blur();
      }, true);
      const hkReset = hkRight.createEl("button", { cls: "ad-btn", text: t("默认") });
      hkReset.onclick = () => {
        s.menuBarHotkey = DEFAULTS.menuBarHotkey;
        p.saveSettings();
        p.menubar?.update(true);
        hkInput.value = hotkeyDisplay(s.menuBarHotkey);
      };
    });
  }

  const uiMore = tab.subDetails(ui, "display-more", t("更多设置"));
  tab.rowToggle(uiMore, t("最近 14 天的条形图"), "", s.ui.showUsageBars !== false, (v) => { s.ui.showUsageBars = v; p.saveSettings(); p.refreshUI(); });
  tab.rowToggle(uiMore, t("每个 Agent 的小火花线"), "", s.ui.showSparkline !== false, (v) => { s.ui.showSparkline = v; p.saveSettings(); p.refreshUI(); });
  if (isMac) {
    tab.rowSegmented(uiMore, t("菜单栏显示哪些 Agent"), "", [{ id: "primary-running", label: t("主力与在跑的") }, { id: "all", label: t("全部已启用") }], s.menuBarAgentScope || "primary-running", (v) => { s.menuBarAgentScope = v; p.saveSettings(); p.menubar?.update(true); tab.display(); });
    for (const [key, label, desc, min, max] of [
      ["menuBarPrimaryLimit", t("菜单栏：主力最多几个"), "", 3, 12],
      ["menuBarOtherLimit", t("菜单栏：其它 Agent 最多几个"), "", 1, 6],
    ]) {
      tab.rowNumber(uiMore, label, desc, s[key] || (key === "menuBarPrimaryLimit" ? 6 : 3), min, max, (v) => { s[key] = v; p.saveSettings(); p.refreshUI(); });
    }
  }
  tab.rowToggle(uiMore, t("使用螺旋日程的进度显示"), "", s.yieldToNautilus !== false, (v) => { s.yieldToNautilus = v; p.saveSettings(); p.refreshUI(); });
  if (isMac) {
    tab.rowToggle(uiMore, t("关闭螺旋日程右下角的 Agent 汇总"), "", s.menuBarHideNautilus !== false, (v) => { s.menuBarHideNautilus = v; p.saveSettings(); if (v) p.hideNautilusAgentBar().catch(() => {}); else p.restoreNautilusAgentBar().catch(() => {}); });
  }

  const btn = uiMore.createDiv({ cls: "ad-btnrow" });
  if (isMac) tab.bigButton(btn, t("重启菜单栏"), () => p.menubar?.restart());
  tab.bigButton(btn, t("重新计算全部历史"), () => p.rebuildUsage(), "mod-warning");
  tab.bigButton(btn, t("打开插件目录"), () => p.openPluginDir());
  const stats = uiMore.createDiv({ cls: "ad-statline" });
  const days = Object.keys(p.store.days).length;
  stats.createSpan({ text: t("{n} 天记录", { n: days }) });
  stats.createSpan({ cls: "ad-dot", text: "·" });
  stats.createSpan({ text: t("{n} 个会话索引", { n: p.usage.meta.size }) });
  stats.createSpan({ cls: "ad-dot", text: "·" });
  stats.createSpan({ text: t("{n} 个日志文件", { n: p.usage.files.size }) });
}

export function renderRecordTab(tab, body) {
  const p = tab.plugin;
  const s = p.settings;
  const d = s.delegate;
  renderSourceScanCard(tab, body, s, p);
  renderJournalArchiveCard(tab, body, s, p, d);
  renderSummaryModelCard(tab, body, s, p);
  renderWorklogCard(tab, body, s, p);
  renderDisplayMaintCard(tab, body, s, p);
}
