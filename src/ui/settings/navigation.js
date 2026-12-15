// Agent Deck — shared Settings tab navigation (TOC), drag/keyboard reordering, and delegate agent accordions.
// Zero import back to src/settings.js.

import { agentIcon, setLucide } from "../icons.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { settingsAgentOrder, moveSettingsAgent } from "./agents.js";

/**
 * Render the sticky section TOC pills with click-to-expand scrolling and scroll-spy tracking.
 */
export function renderSettingsToc(tab, tocHost, sticky, scrollRoot) {
  tab._tocCleanup?.();
  tab._tocCleanup = null;
  const items = (tab._tocItems || []).filter((it) => it && it.el && it.label);
  if (!items.length) {
    tocHost.hidden = true;
    return;
  }
  tocHost.hidden = false;
  tocHost.createSpan({ cls: "ad-set-toc__label", text: t("本页目录") });
  const btns = [];
  const setActive = (idx) => {
    btns.forEach((b, i) => {
      const on = i === idx;
      b.classList?.toggle?.("is-on", on);
      b.setAttribute?.("aria-current", on ? "true" : "false");
    });
  };
  const headerOffset = () => (sticky?.getBoundingClientRect?.().height || 88) + 12;
  let lockUntil = 0;
  let lockedIdx = -1;

  items.forEach((item, idx) => {
    const btn = tocHost.createEl("button", {
      cls: "ad-set-toc__item" + (idx === 0 ? " is-on" : ""),
      text: item.label,
      attr: { type: "button", "aria-current": idx === 0 ? "true" : "false" },
    });
    btn.onclick = () => {
      const target = item.el;
      if (target.tagName === "DETAILS" || typeof target.open === "boolean") {
        target.open = true;
        if (target.dataset?.section) tab.subOpen[target.dataset.section] = true;
      }
      const offset = headerOffset();
      if (target.style) target.style.scrollMarginTop = `${Math.ceil(offset)}px`;
      lockedIdx = idx;
      lockUntil = Date.now() + 800;
      setActive(idx);
      const canCustomScroll = scrollRoot
        && typeof scrollRoot.scrollTo === "function"
        && typeof target.getBoundingClientRect === "function"
        && typeof scrollRoot.getBoundingClientRect === "function"
        && scrollRoot.scrollHeight > scrollRoot.clientHeight;
      if (canCustomScroll) {
        const top = idx === 0
          ? 0
          : Math.max(0, scrollRoot.scrollTop + (target.getBoundingClientRect().top - scrollRoot.getBoundingClientRect().top) - offset);
        const behavior = Math.abs(top - scrollRoot.scrollTop) > 1200 ? "auto" : "smooth";
        scrollRoot.scrollTo({ top, behavior });
      } else {
        target.scrollIntoView?.({ behavior: "smooth", block: "start" });
      }
      target.classList?.add?.("is-toc-flash");
      tab._timers?.setTimeout?.(() => target.classList?.remove?.("is-toc-flash"), 900);
    };
    btns.push(btn);
  });

  if (scrollRoot && typeof scrollRoot.addEventListener === "function") {
    const onScroll = () => {
      if (Date.now() < lockUntil && lockedIdx >= 0) {
        setActive(lockedIdx);
        return;
      }
      const atBottom = scrollRoot.scrollHeight > scrollRoot.clientHeight
        && (scrollRoot.scrollTop + scrollRoot.clientHeight >= scrollRoot.scrollHeight - 4);
      if (atBottom && items.length) {
        setActive(items.length - 1);
        return;
      }
      const threshold = (sticky?.getBoundingClientRect?.().bottom || scrollRoot.getBoundingClientRect?.().top || 0) + 28;
      let activeIdx = 0;
      for (let i = 0; i < items.length; i++) {
        const rect = items[i].el.getBoundingClientRect?.();
        if (rect && rect.top <= threshold) activeIdx = i;
      }
      setActive(activeIdx);
    };
    scrollRoot.addEventListener("scroll", onScroll, { passive: true });
    tab._tocCleanup = () => scrollRoot.removeEventListener("scroll", onScroll);
  }
}

export function buildDelegateSummaryPills(p, agent) {
  const ctx = resolveKernelContext(p);
  const d = ctx.host?.settings?.delegate || p?.settings?.delegate || {};
  const cfg = d[agent] || {};
  if (agent === "t3code") {
    const pills = [t("t3 CLI"), t("在客户端选择模型")];
    if (cfg.openDesktop === true) pills.push(t("完成后自动在桌面版打开"));
    return pills;
  }
  const pills = [];
  const modelId = typeof p?.defaultModel === "function"
    ? p.defaultModel(agent)
    : (typeof ctx.tracking?.defaultModel === "function" ? ctx.tracking.defaultModel(agent) : (cfg.model ?? ""));
  if (!modelId || modelId === `${agent}-default`) {
    pills.push(t("CLI 默认"));
  } else {
    const m = typeof p?.modelById === "function"
      ? p.modelById(modelId)
      : (typeof ctx.tracking?.modelById === "function" ? ctx.tracking.modelById(modelId) : null);
    pills.push(m?.name || modelId);
  }
  if (cfg.effort) pills.push(cfg.effort);
  if (agent === "claude" || agent === "qoder") {
    pills.push(cfg.permission || "auto");
  } else if (agent === "codex") {
    const transport = (cfg.transport || "desktop") === "terminal" ? t("终端") : t("桌面版");
    pills.push(`${transport} · ${cfg.sandbox || "workspace-write"}`);
  } else {
    pills.push(cfg.autoApprove === true ? t("自动允许") : t("逐次确认"));
  }
  return pills;
}

export function createDelegateAgentCard(tab, parent, agent, title, sub = "", { forceOpen = false } = {}) {
  const p = tab.plugin;
  const ctx = resolveKernelContext(p);
  const state = (ctx.host?.settings || p.settings).ui.delegateGroups[agent];
  const card = parent.createEl("details", { cls: "ad-delegate-agent" });
  card.dataset.agent = agent;
  card.open = forceOpen ? true : state.open;
  card.ontoggle = () => {
    if (forceOpen || !card.isConnected || p.settings.ui.delegateGroups[agent] !== state || state.open === card.open) return;
    state.open = card.open;
    p.saveSettings();
  };
  const head = card.createEl("summary", { cls: "ad-delegate-agent__head" });
  agentIcon(head.createSpan({ cls: "ad-glyph" }), agent);
  head.createSpan({ cls: "ad-delegate-agent__name", text: title });
  if (p.defaultTarget?.() === agent) {
    head.createSpan({ cls: "ad-delegate-tag is-default", text: t("默认") });
  } else if (p.isPrimary?.(agent)) {
    head.createSpan({ cls: "ad-delegate-tag", text: t("主力") });
  }
  const pillsEl = head.createSpan({ cls: "ad-delegate-agent__pills" });
  const body = card.createDiv({ cls: "ad-delegate-agent__body" });
  body._refreshPills = () => {
    if (typeof pillsEl.empty === "function") pillsEl.empty();
    else {
      pillsEl.textContent = "";
      if (Array.isArray(pillsEl.children)) pillsEl.children = [];
    }
    for (const text of buildDelegateSummaryPills(p, agent)) {
      pillsEl.createSpan({ cls: "ad-delegate-pill", text });
    }
  };
  body._refreshPills();
  if (sub) body.createDiv({ cls: "ad-card__sub", text: sub });
  return body;
}

async function moveSettingsAgentOrder(tab, section, agent, target, after) {
  const ctx = resolveKernelContext(tab.plugin);
  if (!moveSettingsAgent(ctx.host.settings, section, agent, target, after, (id) => ctx.tracking.agentEnabled(id))) return;
  await ctx.host.saveSettings();
  tab.display();
}

export function createSettingsSortHandle(tab, parent, grid, section, agent) {
  const isMobile = resolveKernelContext(tab.plugin).host.isMobile;
  const grip = parent.createEl("button", {
    cls: "ad-settings-grip",
    attr: { type: "button", ...(isMobile ? {} : { draggable: "true" }), "aria-label": t("拖动排序；方向键调整位置"), title: t("拖动排序；方向键调整位置") },
  });
  grip.dataset.agent = agent;
  setLucide(grip, "grip-vertical");
  grip.ondragstart = (event) => {
    event.stopPropagation();
    tab._settingsDrag = { section, agent };
    event.dataTransfer.effectAllowed = "move";
    event.dataTransfer.setData("application/x-agent-deck-settings-agent", JSON.stringify(tab._settingsDrag));
  };
  grip.ondragend = () => {
    tab._settingsDrag = null;
    grid.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));
  };
  grip.onkeydown = async (event) => {
    if (!["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    const ctx = resolveKernelContext(tab.plugin);
    const enabled = (id) => ctx.tracking.agentEnabled(id);
    const order = settingsAgentOrder(ctx.host.settings, section, enabled)
      .filter((id) => section !== "tracking" || enabled(id) === enabled(agent));
    const after = ["ArrowDown", "ArrowRight"].includes(event.key);
    const target = order[order.indexOf(agent) + (after ? 1 : -1)];
    if (target) await moveSettingsAgentOrder(tab, section, agent, target, after);
    tab.containerEl?.querySelector(`.ad-settings-grip[data-agent="${agent}"]`)?.focus();
  };
  return grip;
}

export function bindSettingsAgentReorder(tab, grid, section, selector) {
  grid.ondragover = (event) => {
    if (tab._settingsDrag?.section !== section) return;
    const target = event.target.closest(selector);
    if (!target || !grid.contains(target)) return;
    const ctx = resolveKernelContext(tab.plugin);
    if (section === "tracking" && ctx.tracking.agentEnabled(tab._settingsDrag.agent) !== ctx.tracking.agentEnabled(target.dataset.agent)) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "move";
    grid.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));
    target.classList.add("is-drop-target");
  };
  grid.ondrop = async (event) => {
    const drag = tab._settingsDrag;
    if (drag?.section !== section) return;
    event.preventDefault();
    event.stopPropagation();
    const target = event.target.closest(selector);
    tab._settingsDrag = null;
    grid.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));
    if (!target || !grid.contains(target)) return;
    const rect = target.getBoundingClientRect();
    const after = section === "tracking" ? event.clientY > rect.top + rect.height / 2 : event.clientX > rect.left + rect.width / 2;
    await moveSettingsAgentOrder(tab, section, drag.agent, target.dataset.agent, after);
  };
}
