// Agent Deck — settings: Delegation, Recording, Dreaming, Experiments, and About.

import { PluginSettingTab, Notice } from "obsidian";
import { EFFORTS, syncDelegationSettings } from "./constants.js";
import { agentIcon, setLucide } from "./icons.js";
import { t } from "./i18n.js";
import { ManagedTimers } from "./runtime-guard.js";
import { JOURNAL_PROVIDERS, fetchAgyModels } from "./llm.js";
import { settingsAgentOrder, moveSettingsAgent } from "./settings-agents.js";
import {
  renderAcpCard, renderDelegateTab, renderProjectFolders,
  setDefaultModel, setDefaultEffort, jumpToAgentModels, modelSelect, effortControl,
  modelsDraft, isDraftDirty, discardDraft, persistModelsChange,
  renderCustomAcpSection, renderAgentModels, groupAction, modelRow, moveModel, renderDraftBar, saveDraft,
} from "./settings-delegate.js";
import { renderGrokBotPicker, renderMusePicker, renderTrackingAgentCard, renderRecordTab } from "./settings-record.js";
import { renderDreamTab } from "./settings-dream.js";
import { renderMemoryMcpCard, renderExperimentalTab } from "./settings-experimental.js";
import { renderAboutDiagram, renderAboutTab } from "./settings-about.js";

export const TABS = [
  ["delegate", "委派", "send"],
  ["record", "记录", "radar"],
  ["dream", "Dreaming", "moon"],
  ["experimental", "实验功能", "flask-conical"],
  ["about", "关于", "info"],
];

export class AgentDeckSettingsTab extends PluginSettingTab {
  constructor(app, plugin) {
    super(app, plugin);
    this.plugin = plugin;
    this.tab = "delegate";
    this.draft = null;
    this.filter = "all";
    this.search = "";
    this.subOpen = {};
    this._timers = new ManagedTimers();
  }

  normalizeTab(tab) {
    if (tab === "models") return "delegate";
    if (tab === "agents" || tab === "tracking" || tab === "record") return "record";
    if (tab === "dream" || tab === "about" || tab === "delegate" || tab === "experimental") return tab;
    return "delegate";
  }

  openTab(tab) {
    if (tab === "models") {
      this.tab = "delegate";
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
    if (this.tab === "models") this._scrollToModels = true;
    this.tab = this.normalizeTab(this.tab);
    syncDelegationSettings(this.plugin.settings);
    const { containerEl } = this;
    const active = (containerEl.ownerDocument || document).activeElement;
    const focusSearch = !!(active && active.classList && active.classList.contains("ad-search__input"));
    if (this._draftBar) { try { this._draftBar.remove(); } catch { /* gone */ } this._draftBar = null; }
    containerEl.empty();
    containerEl.addClass("ad-settings");

    const sticky = containerEl.createDiv({ cls: "ad-set-sticky" });
    const nav = sticky.createDiv({ cls: "ad-set-nav" });
    const dirty = this.isDraftDirty();
    for (const [id, label, icon] of TABS) {
      const isDirtyTab = id === "delegate" && dirty;
      const text = isDirtyTab ? `${t(label)} ·` : t(label);
      const b = nav.createEl("button", { cls: "ad-set-tab" + (this.tab === id ? " is-on" : "") + (isDirtyTab ? " is-dirty" : "") });
      const ic = b.createSpan({ cls: "ad-tabicon" });
      setLucide(ic, icon);
      b.createSpan({ text });
      b.onclick = () => { this.tab = id; containerEl.scrollTop = 0; this.display(); };
    }
    const tocHost = sticky.createDiv({
      cls: "ad-set-toc",
      attr: { role: "navigation", "aria-label": t("本页目录") },
    });
    const body = containerEl.createDiv({ cls: "ad-set-body" });
    this._tocItems = [];
    this._tabBody = body;
    if (this.tab === "delegate") {
      this.renderDelegate(body);
      this.renderDraftBar(body);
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
      if (mc?.scrollIntoView) mc.scrollIntoView({ block: "start", behavior: "smooth" });
      if (this._scrollToModels === true && !focusSearch) {
        containerEl.querySelector?.(".ad-models-card .ad-search__input")?.focus?.();
      }
      this._scrollToModels = false;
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
    this._tocCleanup?.();
    this._tocCleanup = null;
    const items = (this._tocItems || []).filter((it) => it && it.el && it.label);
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
        if (target.tagName === "DETAILS" || typeof target.open === "boolean") target.open = true;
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
        this._timers?.setTimeout?.(() => target.classList?.remove?.("is-toc-flash"), 900);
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
      this._tocCleanup = () => scrollRoot.removeEventListener("scroll", onScroll);
    }
  }

  card(parent, title, sub, renderRight = null, opts = null) {
    const c = parent.createDiv({ cls: "ad-card" });
    if (parent === this._tabBody && title && opts?.toc !== false) {
      this.registerToc(c, opts?.tocLabel || title);
    }
    if (title) {
      const h = c.createDiv({ cls: "ad-card__head" + (renderRight ? " ad-card__head--bar" : "") });
      const textWrap = renderRight ? h.createDiv({ cls: "ad-card__head-text" }) : h;
      textWrap.createDiv({ cls: "ad-card__title", text: title });
      if (sub) textWrap.createDiv({ cls: "ad-card__sub", text: sub });
      if (renderRight) renderRight(h.createDiv({ cls: "ad-card__head-actions" }), h);
    }
    return c;
  }

  delegateSummaryPills(agent) {
    const p = this.plugin;
    const d = p.settings?.delegate || {};
    const cfg = d[agent] || {};
    if (agent === "t3code") {
      const pills = [t("t3 CLI"), t("在客户端选择模型")];
      if (cfg.openDesktop === true) pills.push(t("完成后自动在桌面版打开"));
      return pills;
    }
    const pills = [];
    const modelId = typeof p.defaultModel === "function" ? p.defaultModel(agent) : (cfg.model ?? "");
    if (!modelId || modelId === `${agent}-default`) {
      pills.push(t("CLI 默认"));
    } else {
      const m = typeof p.modelById === "function" ? p.modelById(modelId) : null;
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

  agentCard(parent, agent, title, sub = "", { forceOpen = false } = {}) {
    const p = this.plugin;
    const state = p.settings.ui.delegateGroups[agent];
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
      for (const text of this.delegateSummaryPills(agent)) {
        pillsEl.createSpan({ cls: "ad-delegate-pill", text });
      }
    };
    body._refreshPills();
    if (sub) body.createDiv({ cls: "ad-card__sub", text: sub });
    return body;
  }

  sortHandle(parent, grid, section, agent) {
    const grip = parent.createEl("button", { cls: "ad-settings-grip", attr: { type: "button", draggable: "true", "aria-label": t("拖动排序；方向键调整位置"), title: t("拖动排序；方向键调整位置") } });
    grip.dataset.agent = agent;
    setLucide(grip, "grip-vertical");
    grip.ondragstart = (event) => {
      event.stopPropagation();
      this._settingsDrag = { section, agent };
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("application/x-agent-deck-settings-agent", JSON.stringify(this._settingsDrag));
    };
    grip.ondragend = () => {
      this._settingsDrag = null;
      grid.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));
    };
    grip.onkeydown = async (event) => {
      if (!["ArrowUp", "ArrowLeft", "ArrowDown", "ArrowRight"].includes(event.key)) return;
      event.preventDefault(); event.stopPropagation();
      const enabled = (id) => this.plugin.agentEnabled(id);
      const order = settingsAgentOrder(this.plugin.settings, section, enabled).filter((id) => section !== "tracking" || enabled(id) === enabled(agent));
      const after = ["ArrowDown", "ArrowRight"].includes(event.key), target = order[order.indexOf(agent) + (after ? 1 : -1)];
      if (target) await this.moveSettingAgent(section, agent, target, after);
      this.containerEl?.querySelector(`.ad-settings-grip[data-agent="${agent}"]`)?.focus();
    };
    return grip;
  }

  agentReorder(grid, section, selector) {
    grid.ondragover = (event) => {
      if (this._settingsDrag?.section !== section) return;
      const target = event.target.closest(selector);
      if (!target || !grid.contains(target)) return;
      if (section === "tracking" && this.plugin.agentEnabled(this._settingsDrag.agent) !== this.plugin.agentEnabled(target.dataset.agent)) return;
      event.preventDefault(); event.dataTransfer.dropEffect = "move";
      grid.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));
      target.classList.add("is-drop-target");
    };
    grid.ondrop = async (event) => {
      const drag = this._settingsDrag;
      if (drag?.section !== section) return;
      event.preventDefault(); event.stopPropagation();
      const target = event.target.closest(selector);
      this._settingsDrag = null;
      grid.querySelectorAll(".is-drop-target").forEach((el) => el.classList.remove("is-drop-target"));
      if (!target || !grid.contains(target)) return;
      const rect = target.getBoundingClientRect();
      const after = section === "tracking" ? event.clientY > rect.top + rect.height / 2 : event.clientX > rect.left + rect.width / 2;
      await this.moveSettingAgent(section, drag.agent, target.dataset.agent, after);
    };
  }

  async moveSettingAgent(section, agent, target, after) {
    if (!moveSettingsAgent(this.plugin.settings, section, agent, target, after, (id) => this.plugin.agentEnabled(id))) return;
    await this.plugin.saveSettings();
    this.display();
  }

  subDetails(parent, key, title, defaultOpen = false) {
    const d = parent.createEl("details", { cls: "ad-subdetails" });
    d.dataset.section = key;
    d.open = this.subOpen[key] ?? defaultOpen;
    d.ontoggle = () => { if (d.isConnected) this.subOpen[key] = d.open; };
    const sum = d.createEl("summary", { cls: "ad-subdetails__head" });
    sum.createSpan({ text: title });
    return d.createDiv({ cls: "ad-subdetails__body" });
  }

  row(parent, name, desc, right) {
    const r = parent.createDiv({ cls: "ad-row" });
    const left = r.createDiv({ cls: "ad-row__left" });
    left.createDiv({ cls: "ad-row__name", text: name });
    if (desc) left.createDiv({ cls: "ad-row__desc", text: desc });
    const rr = r.createDiv({ cls: "ad-row__right" });
    if (typeof right === "function") right(rr, r);
    else if (typeof right === "string") rr.createSpan({ cls: "ad-row__value", text: right });
    else if (right) rr.appendChild(right);
    if (Array.from(rr.children || []).some((c) => c.classList?.contains?.("ad-seg--many")) || rr.querySelector?.(".ad-seg--many")) {
      r.classList?.add?.("ad-row--stack");
    }
    return r;
  }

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
    return [
      firstOption,
      ...detected.providers.map((x) => ({
        id: x.id,
        label: `${x.label} ${x.available ? t("（已登录）") : x.found ? t("（未登录）") : t("（未安装）")}`,
      })),
      { id: "api", label: t("自定义 API（OpenAI 兼容）") },
    ];
  }

  providerPresetRow(parent, { label, desc, resolved, emptyLabel, value, onChange, showAgyRefresh = false, agyPath = "" }) {
    const spec = JOURNAL_PROVIDERS[resolved];
    const presetModels = [...new Set([
      ...(resolved === "agy" && this._agyJournalModels?.length ? this._agyJournalModels : []),
      ...(spec?.models || []),
    ])];
    if (resolved === "api" || !presetModels.length) return;
    this.row(parent, label, desc, (rr) => {
      this.selectInput(
        rr,
        [{ id: "", label: emptyLabel }, ...presetModels.map((m) => ({ id: m, label: m }))],
        presetModels.includes(value) ? value : "",
        onChange,
      );
      if (showAgyRefresh && resolved === "agy") {
        this.bigButton(rr, t("刷新列表"), async () => {
          const list = await fetchAgyModels(agyPath);
          if (!list.length) return new Notice(t("没有读到可用 agy 模型"));
          this._agyJournalModels = list;
          new Notice(t("已读取 {n} 个 agy 模型", { n: list.length }));
          this.display();
        });
      }
    });
  }

  renderModelTestRow(parent, { label, desc, value, placeholder, wide, onChange, pendingText, testFn }) {
    this.row(parent, label, desc, (rr) => {
      this.textInput(rr, value, placeholder, onChange, wide ? "ad-input--wide" : "");
      this.bigButton(rr, t("测试连接"), async () => {
        new Notice(pendingText, 2500);
        try {
          const reply = await testFn();
          new Notice(t("整理模型可用：{reply}", { reply: reply.slice(0, 60) || "OK" }), 5000);
        } catch (e) {
          new Notice(t("整理模型不可用：{msg}", { msg: e?.message || String(e) }), 8000);
        }
      });
    });
  }

  renderApiCredentialsAndEffort(parent, { showApi, showEffort, urlLabel, urlValue, onUrlChange, keyLabel, keyValue, onKeyChange, effortLabel, effortValue, onEffortChange }) {
    if (showApi) {
      this.rowText(parent, urlLabel, t("填写服务商接口地址（自动补齐 /chat/completions）"), urlValue, "https://api.deepseek.com", onUrlChange, "ad-input--wide");
      const keyInput = this.rowText(parent, keyLabel, t("支持 env:变量名 或 secret:键名（推荐，避免明文进同步盘）；直接填则存于 data.json"), keyValue, t("输入 API Key、env:VAR 或 secret:key（本地 Ollama 可留空）"), onKeyChange, "ad-input--wide");
      keyInput.type = "password";
    } else if (showEffort) {
      this.rowSegmented(parent, effortLabel, "", EFFORTS.codex, effortValue, onEffortChange);
    }
  }

  renderClientWikiHint(parent) {
    const url = t("https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models");
    const hint = parent.createDiv({ cls: "ad-hint ad-client-wiki-hint" });
    hint.createSpan({ text: t("部分客户端（主要是一些国内客户端）不支持委派，部分客户端有一些前置的安装或开关配置需求，具体可查看 ") });
    hint.createEl("a", {
      cls: "external-link",
      text: t("GitHub Wiki（支持列表与前置要求）"),
      href: url,
      attr: { href: url, target: "_blank", rel: "noopener noreferrer" },
    });
  }

  toggle(parent, value, onChange, disabled = false) {
    const b = parent.createEl("button", { cls: "ad-switch" + (value ? " is-on" : "") + (disabled ? " is-disabled" : ""), attr: { role: "switch", "aria-checked": String(!!value) } });
    b.createSpan({ cls: "ad-switch__knob" });
    let on = !!value;
    b.setOn = (v) => { on = !!v; b.classList.toggle("is-on", on); b.setAttribute("aria-checked", String(on)); };
    if (!disabled) b.onclick = () => { b.setOn(!on); onChange(on); };
    return b;
  }

  segmented(parent, options, value, onChange, cls = "") {
    const box = parent.createDiv({ cls: "ad-seg " + (options.length > 2 ? "ad-seg--many " : "") + cls });
    for (const opt of options) {
      const b = box.createEl("button", { cls: "ad-seg__btn" + (opt.id === value ? " is-on" : ""), text: opt.label, attr: { "aria-pressed": String(opt.id === value) } });
      b.title = opt.hint || "";
      b.onclick = () => {
        for (const choice of box.children) {
          choice.classList.toggle("is-on", choice === b);
          choice.setAttribute("aria-pressed", String(choice === b));
        }
        onChange(opt.id);
      };
    }
    return box;
  }

  selectInput(parent, options, value, onChange, cls = "") {
    const sel = parent.createEl("select", { cls: "ad-select" + (cls ? " " + cls : "") });
    for (const opt of options) {
      const o = sel.createEl("option", { text: opt.label, attr: { value: opt.id } });
      if (opt.id === value) o.selected = true;
    }
    sel.onchange = () => onChange(sel.value);
    return sel;
  }

  textInput(parent, value, placeholder, onChange, cls = "") {
    const input = parent.createEl("input", { cls: "ad-input " + cls, attr: { value: value || "", placeholder: placeholder || "" } });
    input.onchange = () => onChange(input.value);
    return input;
  }

  numberInput(parent, value, min, max, onChange) {
    const input = parent.createEl("input", { cls: "ad-input ad-input--num", attr: { type: "number", value: String(value), min: String(min), max: String(max) } });
    input.onchange = () => { const n = Number(input.value); if (Number.isFinite(n)) onChange(Math.max(min, Math.min(max, n))); };
    return input;
  }

  bigButton(parent, label, onClick, cls = "") {
    const b = parent.createEl("button", { cls: "ad-btn " + cls, text: label });
    b.onclick = onClick;
    return b;
  }

  // ---------- Tab delegation ----------
  renderAcpCard(body, cfg, spec, modelCtx) { return renderAcpCard(this, body, cfg, spec, modelCtx); }
  renderDelegate(body) { return renderDelegateTab(this, body); }
  renderProjectFolders(card) { return renderProjectFolders(this, card); }
  setDefaultModel(agent, value) { return setDefaultModel(this, agent, value); }
  setDefaultEffort(agent, value) { return setDefaultEffort(this, agent, value); }
  jumpToAgentModels(agent) { return jumpToAgentModels(this, agent); }
  modelSelect(parent, agent, value, onChange) { return modelSelect(this, parent, agent, value, onChange); }
  effortControl(parent, agent, value, onChange) { return effortControl(this, parent, agent, value, onChange); }
  modelsDraft() { return modelsDraft(this); }
  isDraftDirty() { return isDraftDirty(this); }
  discardDraft() { return discardDraft(this); }
  persistModelsChange(mutator) { return persistModelsChange(this, mutator); }
  renderCustomAcpSection(parent) { return renderCustomAcpSection(this, parent); }
  renderAgentModels(parent, agent, modelCtx, opts) { return renderAgentModels(this, parent, agent, modelCtx, opts); }
  groupAction(head, rows, d) { return groupAction(this, head, rows, d); }
  modelRow(parent, m, d, agent, defaultId, pinned) { return modelRow(this, parent, m, d, agent, defaultId, pinned); }
  moveModel(d, m, dir) { return moveModel(this, d, m, dir); }
  renderDraftBar(parent) { return renderDraftBar(this, parent); }
  saveDraft() { return saveDraft(this); }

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
