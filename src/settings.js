// Agent Deck — settings: Recording, Delegation, Dreaming, Experiments, and About.

import { PluginSettingTab } from "obsidian";
import { syncDelegationSettings } from "./constants.js";
import { setLucide } from "./icons.js";
import { t } from "./i18n.js";
import { ManagedTimers } from "./runtime-guard.js";
import {
  renderSettingsToc,
  createDelegateAgentCard,
  createSettingsSortHandle,
  bindSettingsAgentReorder,
} from "./settings/navigation.js";
import {
  createSettingsCard,
  createSubDetails,
  createSettingRow,
  createToggle,
  createSegmented,
  createSelectInput,
  createTextInput,
  createNumberInput,
  createBigButton,
  detectedProviderChoices,
  renderProviderPresetRow,
  renderModelTestRow,
  renderApiCredentialsAndEffort,
  renderClientWikiHint,
} from "./settings/controls.js";
import {
  renderAcpCard, renderDelegateTab, renderProjectFolders,
  setDefaultModel, setDefaultEffort, jumpToAgentModels, modelSelect, effortControl,
  persistModelsChange,
  renderCustomAcpSection, renderAgentModels, groupAction, modelRow, moveModel,
} from "./settings/delegate.js";
import { renderGrokBotPicker, renderMusePicker, renderTrackingAgentCard, renderRecordTab } from "./settings/record.js";
import { renderDreamTab } from "./settings/dream.js";
import { renderMemoryMcpCard, renderExperimentalTab } from "./settings/experimental.js";
import { renderAboutDiagram, renderAboutTab } from "./settings/about.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

export const TABS = [
  ["record", "记录", "radar"],
  ["delegate", "委派", "send"],
  ["dream", "Dreaming", "moon"],
  ["experimental", "实验功能", "flask-conical"],
  ["about", "关于", "info"],
];

export class AgentDeckSettingsTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.tab = "record";
    this.filter = "all";
    this.search = "";
    this.subOpen = {};
    this._timers = new ManagedTimers();
  }

  normalizeTab(tab) {
    if (tab === "models" || tab === "delegate") return "delegate";
    if (tab === "agents" || tab === "tracking" || tab === "record") return "record";
    if (tab === "dream" || tab === "about" || tab === "experimental") return tab;
    return "record";
  }

  openTab(tab) {
    if (tab === "models") {
      this.tab = "delegate";
      this.subOpen["agent-config"] = true;
      this._scrollToModels = true;
    } else {
      this.tab = this.normalizeTab(tab);
    }
  }

  hide() {
    this._timers?.dispose();
    this._dreamTimer = null;
    this._tocCleanup?.();
    this._tocCleanup = null;
    this._aboutComp?.unload?.();
    this._aboutComp = null;
  }

  display() {
    this.hide();
    this._timers = new ManagedTimers();
    if (this.tab === "models") {
      this.subOpen["agent-config"] = true;
      this._scrollToModels = true;
    }
    this.tab = this.normalizeTab(this.tab);
    syncDelegationSettings(resolveKernelContext(this.plugin).host.settings);
    const { containerEl } = this;
    const active = (containerEl.ownerDocument || document).activeElement;
    const focusSearch = !!(active && active.classList && active.classList.contains("ad-search__input"));
    containerEl.empty();
    containerEl.addClass("ad-settings");

    const sticky = containerEl.createDiv({ cls: "ad-set-sticky" });
    const nav = sticky.createDiv({ cls: "ad-set-nav" });
    for (const [id, label, icon] of TABS) {
      const b = nav.createEl("button", { cls: "ad-set-tab" + (this.tab === id ? " is-on" : "") });
      const ic = b.createSpan({ cls: "ad-tabicon" });
      setLucide(ic, icon);
      b.createSpan({ text: t(label) });
      b.onclick = () => { this.tab = id; containerEl.scrollTop = 0; this.display(); };
    }
    const tocHost = sticky.createDiv({
      cls: "ad-set-toc",
      attr: { role: "navigation", "aria-label": t("本页目录") },
    });
    const body = containerEl.createDiv({ cls: "ad-set-body" });
    if (resolveKernelContext(this.plugin).host.isMobile) {
      const mb = body.createDiv({ cls: "ad-mobile-banner" });
      setLucide(mb.createSpan({ cls: "ad-mobile-banner__ico" }), "tablet");
      mb.createSpan({ text: t("平板/移动端伴生模式 · 笔记视图、状态切换、看板与 todo4AI 完整可用，本地 AI 扫描与派发由桌面端同步") });
    }
    this._tocItems = [];
    this._tabBody = body;
    if (this.tab === "delegate") {
      this.renderDelegate(body);
    } else if (this.tab === "record") {
      this.renderRecord(body);
    } else if (this.tab === "dream") {
      this.renderDream(body);
    } else if (this.tab === "experimental") {
      this.renderExperimental(body);
    } else {
      this.renderAbout(body);
    }
    this.renderTabToc(tocHost, sticky, containerEl);
    this._tabBody = null;
    if (this._scrollToModels) {
      const targetSel = typeof this._scrollToModels === "string"
        ? `.ad-modelgroup[data-agent="${this._scrollToModels}"]`
        : ".ad-models-card";
      const mc = containerEl.querySelector?.(targetSel) || containerEl.querySelector?.(".ad-models-card");
      const outerDetails = mc?.closest?.("details.ad-card--collapsible")
        || (mc?.tagName === "DETAILS" ? mc : null);
      if (outerDetails) {
        outerDetails.open = true;
        if (outerDetails.dataset?.section) this.subOpen[outerDetails.dataset.section] = true;
      }
      if (mc?.scrollIntoView) mc.scrollIntoView({ block: "start", behavior: "smooth" });
      if (this._scrollToModels === true && !focusSearch) {
        containerEl.querySelector?.(".ad-models-card .ad-search__input")?.focus?.();
      }
      this._scrollToModels = false;
    }
    if (this._scrollToExcludedDirs) {
      const rulesMore = containerEl.querySelector?.('details[data-section="rules-more"]');
      if (rulesMore) {
        rulesMore.open = true;
        this.subOpen["rules-more"] = true;
      }
      const excl = containerEl.querySelector?.(".ad-excluded-dirs");
      excl?.scrollIntoView?.({ block: "center", behavior: "smooth" });
      excl?.querySelector?.("textarea")?.focus?.();
      this._scrollToExcludedDirs = false;
    }
    if (focusSearch) {
      const i = containerEl.querySelector(".ad-search__input");
      if (i) { i.focus(); try { i.setSelectionRange(i.value.length, i.value.length); } catch { /* range */ } }
    }
  }

  // ---------- Shared UI primitives ----------
  registerToc(el, label) {
    if (!this._tocItems || !el || !label) return;
    this._tocItems.push({ el, label: String(label).trim() });
  }

  renderTabToc(tocHost, sticky, scrollRoot) {
    return renderSettingsToc(this, tocHost, sticky, scrollRoot);
  }

  card(parent, title, sub, renderRight = null, opts = null) {
    const resolvedOpts = opts?.collapsible && typeof opts.collapsible === "object"
      ? { ...opts, collapsible: { subOpen: this.subOpen, ...opts.collapsible } }
      : opts;
    return createSettingsCard(
      parent,
      title,
      sub,
      renderRight,
      resolvedOpts,
      parent === this._tabBody ? (el, label) => this.registerToc(el, label) : null,
    );
  }

  agentCard(parent, agent, title, sub = "", opts = {}) {
    return createDelegateAgentCard(this, parent, agent, title, sub, opts);
  }

  sortHandle(parent, grid, section, agent) {
    return createSettingsSortHandle(this, parent, grid, section, agent);
  }

  agentReorder(grid, section, selector) {
    return bindSettingsAgentReorder(this, grid, section, selector);
  }

  subDetails(parent, key, title, defaultOpen = false, tocLabel = "", opts = null) {
    return createSubDetails(
      parent,
      this.subOpen,
      key,
      title,
      defaultOpen,
      tocLabel ? (el) => this.registerToc(el, tocLabel) : null,
      opts,
    );
  }

  row(parent, name, desc, right) { return createSettingRow(parent, name, desc, right); }

  rowToggle(parent, name, desc, value, onChange, disabled = false) {
    let el;
    this.row(parent, name, desc, (rr) => { el = this.toggle(rr, value, onChange, disabled); });
    return el;
  }

  rowSegmented(parent, name, desc, options, value, onChange, cls = "") {
    let el;
    this.row(parent, name, desc, (rr) => { el = this.segmented(rr, options, value, onChange, cls); });
    return el;
  }

  rowSelect(parent, name, desc, options, value, onChange, cls = "") {
    let el;
    this.row(parent, name, desc, (rr) => { el = this.selectInput(rr, options, value, onChange, cls); });
    return el;
  }

  rowText(parent, name, desc, value, placeholder, onChange, cls = "") {
    let el;
    this.row(parent, name, desc, (rr) => { el = this.textInput(rr, value, placeholder, onChange, cls); });
    return el;
  }

  rowNumber(parent, name, desc, value, min, max, onChange) {
    let el;
    this.row(parent, name, desc, (rr) => { el = this.numberInput(rr, value, min, max, onChange); });
    return el;
  }

  detectedProviderChoices(detected, firstOption) {
    return detectedProviderChoices(detected, firstOption);
  }

  providerPresetRow(parent, opts) {
    return renderProviderPresetRow(this, parent, opts);
  }

  renderModelTestRow(parent, opts) {
    return renderModelTestRow(this, parent, opts);
  }

  renderApiCredentialsAndEffort(parent, opts) {
    return renderApiCredentialsAndEffort(this, parent, opts);
  }

  renderClientWikiHint(parent) {
    return renderClientWikiHint(
      parent,
      typeof this.plugin?.openExternal === "function" ? (url) => this.plugin.openExternal(url) : null,
    );
  }

  toggle(parent, value, onChange, disabled = false) { return createToggle(parent, value, onChange, disabled); }
  segmented(parent, options, value, onChange, cls = "") { return createSegmented(parent, options, value, onChange, cls); }
  selectInput(parent, options, value, onChange, cls = "") { return createSelectInput(parent, options, value, onChange, cls); }
  textInput(parent, value, placeholder, onChange, cls = "") { return createTextInput(parent, value, placeholder, onChange, cls); }
  numberInput(parent, value, min, max, onChange) { return createNumberInput(parent, value, min, max, onChange); }
  bigButton(parent, label, onClick, cls = "") { return createBigButton(parent, label, onClick, cls); }

  // ---------- Tab delegation ----------
  renderAcpCard(body, cfg, spec, modelCtx) { return renderAcpCard(this, body, cfg, spec, modelCtx); }
  renderDelegate(body) { return renderDelegateTab(this, body); }
  renderProjectFolders(card) { return renderProjectFolders(this, card); }
  setDefaultModel(agent, value) { return setDefaultModel(this, agent, value); }
  setDefaultEffort(agent, value) { return setDefaultEffort(this, agent, value); }
  jumpToAgentModels(agent) { return jumpToAgentModels(this, agent); }
  modelSelect(parent, agent, value, onChange) { return modelSelect(this, parent, agent, value, onChange); }
  effortControl(parent, agent, value, onChange) { return effortControl(this, parent, agent, value, onChange); }
  persistModelsChange(mutator) { return persistModelsChange(this, mutator); }
  renderCustomAcpSection(parent) { return renderCustomAcpSection(this, parent); }
  renderAgentModels(parent, agent, modelCtx, opts) { return renderAgentModels(this, parent, agent, modelCtx, opts); }
  groupAction(head, rows, d) { return groupAction(this, head, rows, d); }
  modelRow(parent, m, d, agent, defaultId, pinned) { return modelRow(this, parent, m, d, agent, defaultId, pinned); }
  moveModel(d, m, dir) { return moveModel(this, d, m, dir); }

  renderGrokBotPicker(card, sessCountEl, s, p) { return renderGrokBotPicker(this, card, sessCountEl, s, p); }
  renderMusePicker(card, sessCountEl, s, p) { return renderMusePicker(this, card, sessCountEl, s, p); }
  renderAgents(body) { return renderRecordTab(this, body); }
  renderTracking(body) { return renderRecordTab(this, body); }
  renderTrackingAgentCard(grid, id, opts) { return renderTrackingAgentCard(this, grid, id, opts); }
  renderRecord(body) { return renderRecordTab(this, body); }

  renderDream(body) { return renderDreamTab(this, body); }
  renderMemoryMcpCard(body) { return renderMemoryMcpCard(this, body); }
  renderExperimental(body) { return renderExperimentalTab(this, body); }
  renderAbout(body) { return renderAboutTab(this, body); }
  renderAboutDiagram(el) { return renderAboutDiagram(this, el); }
}
