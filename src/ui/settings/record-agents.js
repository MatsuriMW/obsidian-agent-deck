// Agent Deck — settings tab (Recording): built-in harnesses, custom tracking sources & scan diagnostics.

import { Notice } from "obsidian";
import { AGENTS, fmtTok } from "../../constants.js";
import { hasAgentCapability } from "../../agent-registry.js";
import { DELEGATING_SQLITE_AGENTS } from "../../tracking/desktop-sessions.js";
import { agentIcon, setLucide } from "../icons.js";
import { t } from "../../i18n.js";
import { settingsAgentOrder } from "./agents.js";
import { detectInstalledHarnesses } from "../../delegation/harness-detect.js";
import { discoverGrokBotStorage } from "../../adapters/grok-bot-sessions.js";
import { discoverMuseConversations } from "../../adapters/muse-sessions.js";
import { writeClipboard } from "../../host/host-bridge.js";
import { CustomTrackingAgentModal } from "./modals.js";
import { renderRemoteHostsSection } from "./remote-hosts.js";
import { historyChoiceOptions, historyDays } from "../../tracking/history-scope.js";
import { normalizeCustomTrackingEntry, resolveCustomTrackingPath } from "../../tracking/custom-tracking.js";
import { pathKey } from "../../infra/platform.js";
import {
  diagnoseCustomTrackingSource,
  buildCustomTrackingPrompt,
  discoverCustomTrackingCandidates,
} from "../../adapters/generic-jsonl-sessions.js";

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
        const prompt = buildCustomTrackingPrompt({ id: "corp-agent", name: t("公司 AI 助手"), format: "generic-jsonl" });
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

export function renderSourceScanCard(tab, body, s, p) {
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
