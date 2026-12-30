// Per-delegation options sheet, send confirmation modal, and session follow-up modal.

import { Modal, Notice } from "obsidian";
import { replaceSkillCardSection } from "../../delegation/skill-card-context.js";
import { AGENTS, EFFORTS, CLAUDE_PERMISSIONS, CODEX_SANDBOXES, DEFAULTS } from "../../constants.js";
import { getAgentCapability, delegateAgents, hasAgentCapability } from "../../agent-registry.js";
import { agentIcon, setLucide } from "../icons.js";
import { lattice } from "../../core/lattice.js";
import { blockAt, blockTitle, BULLET_RE, delegationText } from "../../delegation/payload.js";
import { mentionOptions, mentionTrigger } from "../../delegation/task-mentions.js";
import { destinations, defaultDestination } from "../../delegation/workflow.js";
import { kwLine, fencedLines } from "../../journal/index.js";
import {
  resolveTaskProjectState,
  validateSelectedProjectState,
} from "../../projects/task-attribution.js";
import { renderProjectFolderPicker } from "../project-folder-picker.js";
import { focusLater, renderModalHead } from "../ui-primitives.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

// 这个 Agent 一次派发能选的工作模式；没有权限控制的（ACP 里由客户端管）就返回空。
export function workModeOptions(agent) {
  // codex 没有"权限模式"，但有沙箱；其余按 permissionControl 决定要不要给选择。
  if (agent === "codex") return CODEX_SANDBOXES;
  if (!getAgentCapability(agent).permissionControl) return [];
  if (["claude", "qoder"].includes(agent)) return CLAUDE_PERMISSIONS;
  return [];
}

export function defaultWorkMode(agent, settings) {
  const cfg = settings?.delegate?.[agent] || DEFAULTS.delegate?.[agent] || {};
  const options = workModeOptions(agent);
  if (!options.length) return "";
  if (agent === "codex") return cfg.sandbox || "workspace-write";
  return cfg.permission || "auto";
}

function workModePicker(parent, agent, value, onChange) {
  const options = workModeOptions(agent);
  if (!options.length) return;
  const field = parent.createDiv({ cls: "ad-field" });
  field.createDiv({ cls: "ad-field__label", text: t("这一次的权限 / 工作模式") });
  const row = field.createDiv({ cls: "ad-send__modes" });
  let picked = options.some((o) => o.id === value) ? value : options[0].id;
  let hint = null;
  for (const option of options) {
    const b = row.createEl("button", { cls: "ad-chip" + (option.id === picked ? " is-on" : ""), attr: { type: "button" } });
    b.createSpan({ text: t(option.label) });
    b.onclick = () => {
      picked = option.id;
      for (const other of row.children) other.removeClass?.("is-on");
      b.addClass("is-on");
      if (hint) hint.textContent = t(option.hint || "");
      onChange(option.id);
    };
  }
  const activeOption = options.find((o) => o.id === picked) || options[0];
  hint = field.createDiv({ cls: "ad-hint", text: t(activeOption?.hint || "") });
}

// 缩进层级：一个 tab 或两个空格算一层
function indentOf(line) {
  const ws = (line.match(/^[ \t]*/) || [""])[0];
  return ws.replace(/\t/g, "  ").length / 2;
}

function destinationPicker(parent, agent, value, onChange) {
  const field = parent.createDiv({ cls: "ad-field" });
  field.createDiv({ cls: "ad-field__label", text: t("接下来在哪里工作") });
  const options = destinations(agent);
  const select = field.createEl("select", { cls: "ad-input ad-input--wide", attr: { "aria-label": t("接下来在哪里工作") } });
  for (const option of options) select.createEl("option", { text: option.label, attr: { value: option.id } });
  select.value = options.some((o) => o.id === value) ? value : options[0]?.id;
  const hint = field.createDiv({ cls: "ad-hint" });
  const update = () => { hint.textContent = options.find((o) => o.id === select.value)?.hint || ""; onChange(select.value); };
  select.onchange = update;
  update();
}

export class DelegateOptionsModal extends Modal {
  constructor(app, plugin, path, line, opts = {}) {
    super(app);
    this.plugin = plugin;
    this.path = path;
    this.line = line;
    this.agent = resolveKernelContext(plugin).tracking.defaultTarget();
    this.model = resolveKernelContext(plugin).tracking.defaultModel(this.agent);
    this.effort = resolveKernelContext(plugin).host.settings.delegate[this.agent]?.effort || "high";
    this.permission = resolveKernelContext(plugin).host.settings.delegate[this.agent]?.permission || resolveKernelContext(plugin).host.settings.delegate.claude.permission || "auto";
    this.destination = defaultDestination(plugin, this.agent);
    this.cwd = "";
    this.projectState = { projectHint: null, projectSuggest: null, projectConflict: false, projectAlt: null, cwd: "", customCwd: false };
    this.suffix = String(opts?.promptSuffix || resolveKernelContext(plugin).host.settings.delegate.promptSuffix || "");
    this.block = null;
    this.file = null;
  }

  async onOpen() {
    const { contentEl } = this;
    contentEl.addClass("ad-modal");
    contentEl.addClass("ad-delegate");
    const file = this.app.vault.getAbstractFileByPath(this.path);
    if (!file) { contentEl.createDiv({ text: t("找不到这篇笔记") }); return; }
    this.file = file;
    const text = await resolveKernelContext(this.plugin).host.readNote(file.path);
    const lines = text.split("\n");
    this.block = blockAt(lines, this.line);
    this.lines = lines;
    if (!this.block) { contentEl.createDiv({ text: t("光标要放在一个列表项里") }); return; }
    this.projectState = resolveTaskProjectState(this.plugin, this.path, lines, this.block);
    this.cwd = this.projectState.cwd;
    try {
      const selected = mentionOptions(this.plugin, { block: this.block, agent: this.agent });
      this.agent = selected.agent;
      this.model = selected.model || resolveKernelContext(this.plugin).tracking.defaultModel(this.agent);
      this.effort = selected.effort || resolveKernelContext(this.plugin).host.settings.delegate[this.agent]?.effort || "high";
    } catch (e) { new Notice(e.message); this.close(); return; }
    this.render();
  }

  render() {
    const { contentEl } = this;
    const p = this.plugin;
    contentEl.empty();
    renderModalHead(contentEl, {
      title: t("委派这一项"),
      subtitle: `${blockTitle(this.block, mentionTrigger(p)).slice(0, 80)} · ${this.path}`,
    });

    const preview = contentEl.createDiv({ cls: "ad-preview" });
    const pre = preview.createEl("pre", { cls: "ad-preview__text" });
    const full = delegationText(this.lines || [], this.block);
    const fullLines = full.split("\n");
    pre.textContent = fullLines.slice(0, 6).join("\n") + (fullLines.length > 6 ? "\n…" : "");

    // Target
    const target = contentEl.createDiv({ cls: "ad-field" });
    target.createDiv({ cls: "ad-field__label", text: t("委派到") });
    const targets = target.createDiv({ cls: "ad-targetpick" });
    const enabledTargets = delegateAgents().filter((id) => typeof p.agentEnabled !== "function" || p.agentEnabled(id));
    const visibleTargets = enabledTargets.length ? enabledTargets : delegateAgents();
    if (this.agent && !visibleTargets.includes(this.agent)) visibleTargets.unshift(this.agent);
    for (const id of visibleTargets) {
      const a = AGENTS[id];
      const b = targets.createEl("button", { cls: "ad-target ad-target--sm" + (this.agent === id ? " is-on" : "") });
      b.style.setProperty("--ad-agent", a.color);
      b.style.setProperty("--ad-agent-soft", a.soft);
      agentIcon(b.createSpan({ cls: "ad-glyph" }), id);
      b.createSpan({ text: a.short });
      const cap = getAgentCapability(id);
      const hintText = id === "claude"
        ? t("桌面版")
        : id === "codex"
          ? (p.settings.delegate.codex.transport === "terminal" ? t("CLI / 终端") : t("首轮后打开桌面版"))
          : id === "qoder" || id === "t3code"
            ? t("桌面版 / CLI")
            : !cap.delegate ? t("客户端交接") : (cap.acp && cap.terminalHandoff ? "ACP / CLI" : "ACP");
      b.createSpan({ cls: "ad-target__hint", text: hintText });
      b.onclick = () => { this.agent = id; this.model = p.defaultModel(id); this.effort = p.settings.delegate[id]?.effort || "high"; this.permission = p.settings.delegate[id]?.permission || p.settings.delegate.claude.permission || "auto"; this.destination = defaultDestination(p, id); this.render(); };
    }

    destinationPicker(contentEl, this.agent, this.destination, (v) => { this.destination = v; });

    // Model
    const mf = contentEl.createDiv({ cls: "ad-field" });
    mf.createDiv({ cls: "ad-field__label", text: t("模型") });
    const enabledModels = p.modelsFor(this.agent).filter((m) => p.modelEnabled(m.id) || (this.model && m.id === this.model));
    const hasDefaultEntry = enabledModels.some((m) => m.id === `${this.agent}-default` || m.id === "");
    const models = hasDefaultEntry
      ? enabledModels
      : [{ id: "", name: t("不指定（使用当前默认模型）"), context: "—", tags: [] }, ...enabledModels];
    const grid = mf.createDiv({ cls: "ad-modelpick" });
    for (const m of models) {
      const active = this.model === m.id || (!this.model && m.id === `${this.agent}-default`);
      const b = grid.createEl("button", { cls: "ad-modelpick__item" + (active ? " is-on" : "") });
      const top = b.createDiv({ cls: "ad-modelpick__top" });
      top.createSpan({ cls: "ad-modelpick__name", text: m.name });
      if (m.cost) top.createSpan({ cls: "ad-modelpick__cost", text: m.cost.replace(" cost", "") });
      const meta = b.createDiv({ cls: "ad-modelpick__meta" });
      meta.createSpan({ text: m.context });
      for (const tag of m.tags || []) meta.createSpan({ cls: "ad-cap", text: tag });
      b.onclick = () => { this.model = m.id; this.render(); };
    }

    if (hasAgentCapability(this.agent, "acp")) {
      const refresh = mf.createEl("button", { cls: "ad-btn", text: t("读取 {agent} 可用模型", { agent: AGENTS[this.agent].name }) });
      refresh.onclick = async () => {
        refresh.disabled = true;
        try { await p.refreshAcpModels(this.agent); this.render(); }
        catch (e) { new Notice(e.message); refresh.disabled = false; }
      };
    }

    // Effort
    const ef = contentEl.createDiv({ cls: "ad-field" });
    ef.createDiv({ cls: "ad-field__label", text: t("思考强度") });
    const opts = EFFORTS[this.agent] || EFFORTS.claude;
    const ewrap = ef.createDiv({ cls: "ad-effort ad-effort--big" });
    const track = ewrap.createDiv({ cls: "ad-effort__track" });
    const idx = Math.max(0, opts.findIndex((x) => x.id === this.effort));
    track.createDiv({ cls: "ad-effort__fill" }).style.width = `${(idx / Math.max(1, opts.length - 1)) * 100}%`;
    const stops = track.createDiv({ cls: "ad-effort__stops" });
    opts.forEach((o, i) => {
      const b = stops.createEl("button", { cls: "ad-effort__stop" + (o.id === this.effort ? " is-on" : "") });
      b.createSpan({ cls: "ad-effort__dot" });
      b.onclick = () => { this.effort = o.id; this.render(); };
      ewrap.createSpan({ cls: "ad-effort__lab", attr: { style: `left:${(i / Math.max(1, opts.length - 1)) * 100}%` }, text: o.label });
    });

    // Permission / 工作模式：claude、qoder 是权限模式，codex 是沙箱；没有权限控制的 Agent 不显示。
    const modes = workModeOptions(this.agent);
    if (modes.length) {
      if (!modes.some((o) => o.id === this.permission)) this.permission = defaultWorkMode(this.agent, p.settings);
      const pf = contentEl.createDiv({ cls: "ad-field" });
      pf.createDiv({ cls: "ad-field__label", text: t("工作模式") });
      const seg = pf.createDiv({ cls: "ad-seg" });
      for (const o of modes) {
        const b = seg.createEl("button", { cls: "ad-seg__btn" + (this.permission === o.id ? " is-on" : ""), text: o.label });
        b.title = o.hint;
        b.onclick = () => { this.permission = o.id; this.render(); };
      }
      pf.createDiv({ cls: "ad-hint", text: modes.find((x) => x.id === this.permission)?.hint || "" });
    } else if (hasAgentCapability(this.agent, "acpAutoApprove")) {
      const cfg = ((p.settings.delegate ||= {})[this.agent] ||= {});
      const af = contentEl.createDiv({ cls: "ad-field" });
      const row = af.createDiv({ cls: "ad-minirow" });
      row.createSpan({ text: t("自动允许工具调用") });
      const b = row.createEl("button", { cls: "ad-switch" + (cfg.autoApprove ? " is-on" : "") });
      b.createSpan({ cls: "ad-switch__knob" });
      b.onclick = () => { cfg.autoApprove = !cfg.autoApprove; p.saveSettings(); this.render(); };
      af.createDiv({ cls: "ad-hint", text: t("ACP 模式没有 plan/auto 这个切换；关掉自动允许时，权限请求会在 Obsidian 中逐次确认。") });
    }

    if (this.agent === "antigravity") contentEl.createDiv({ cls: "ad-hint", text: t("通过 agy CLI 后台委派；完成后可查看或归档正文。") });

    // Project folder: registered projects first, then a free path for one-offs.
    this.projectState.cwd = this.cwd;
    renderProjectFolderPicker(contentEl, p, this.projectState, {
      onRender: () => { this.cwd = this.projectState.cwd; this.render(); },
    });
    this.cwd = this.projectState.cwd;

    // Working directory
    const cf = contentEl.createDiv({ cls: "ad-field" });
    cf.createDiv({ cls: "ad-field__label", text: t("工作目录") });
    const cwd = cf.createEl("input", { cls: "ad-input", attr: { placeholder: p.vaultPath, value: this.cwd } });
    cwd.oninput = () => {
      this.cwd = cwd.value;
      this.projectState.cwd = cwd.value;
      this.projectState.cwdError = "";
      this.projectState.selectedName = "";
    };
    cf.createDiv({ cls: "ad-hint", text: t("留空 = 插件设置里的目录（默认是库根目录）。") });

    // Suffix
    const sf = contentEl.createDiv({ cls: "ad-field" });
    sf.createDiv({ cls: "ad-field__label", text: t("提示词后缀") });
    const ta = sf.createEl("textarea", { cls: "ad-textarea", attr: { rows: "2", placeholder: t("加在这次委派最后的话") } });
    ta.value = this.suffix;
    ta.oninput = () => { this.suffix = ta.value; };

    const foot = contentEl.createDiv({ cls: "ad-modalfoot" });
    const cancel = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消") });
    cancel.onclick = () => this.close();
    const go = foot.createEl("button", { cls: "ad-btn ad-btn--cta ad-btn--delegate" });
    go.createSpan({ cls: "ad-btn__fill" });
    const goIcon = go.createSpan({ cls: "ad-btn__icon" });
    setLucide(goIcon, "send");
    go.createSpan({ cls: "ad-btn__label", text: t("委派") });
    go.onclick = async () => {
      this.projectState.cwd = this.cwd;
      const check = validateSelectedProjectState(p, this.projectState);
      if (!check.ok) {
        this.render();
        new Notice(check.error, 6000);
        return;
      }
      this.cwd = check.cwd;
      go.classList.add("is-busy");
      go.setAttr("disabled", "true");
      const label = go.querySelector(".ad-btn__label");
      label.textContent = t("正在委派…");
      goIcon.textContent = "";
      lattice(goIcon, "orbit");
      try {
        await p.delegator.delegate({
          ignoreMention: true,
          destination: this.destination,
          file: this.file,
          lines: this.lines,
          block: this.block,
          agent: this.agent,
          model: this.model,
          effort: this.effort,
          permission: workModeOptions(this.agent).length ? this.permission : "",
          cwd: check.cwd,
          explicitVault: check.explicitVault,
          projectName: check.projectName,
          fromDialog: true,
          promptSuffix: this.suffix,
          name: blockTitle(this.block, mentionTrigger(p)),
        });
        this.close();
      } catch (e) {
        go.classList.remove("is-busy");
        go.removeAttribute("disabled");
        setLucide(goIcon, "send");
        label.textContent = t("委派");
        new Notice(String(e.message || e), 6000);
      }
    };
  }

  onClose() { this.contentEl.empty(); }
}

// 把手单击后的确认：看一眼要发出去的整块，再发给主力
export class ConfirmSendModal extends Modal {
  constructor(app, { agent, text, path, where, destination, permission = "", newSession = false, context = [], draft = null, plugin = null, projectState = null, memories = [], previewMemoryLoader = null, skillPreviewLoader = null, wipInfo = null, onStage = null }, onSend) {
    super(app);
    this.agent = agent;
    this.text = text;
    this.path = path;
    this.where = where;
    this.destination = destination || destinations(agent)[0]?.id;
    this.permission = permission || defaultWorkMode(agent);
    this.newSession = newSession;
    this.context = context || [];
    this.draft = draft || null;
    this.plugin = plugin;
    this.projectState = projectState;
    this.memories = Array.isArray(memories) ? memories : [];
    this.previewMemoryLoader = previewMemoryLoader;
    this.skillPreviewLoader = skillPreviewLoader;
    this.wipInfo = wipInfo;
    this.onStage = onStage;
    this._memSeq = 0;
    this.excludedMemoryIds = new Set();
    this.skipConfirmChecked = false;
    this.advancedOpen = Boolean(projectState?.projectConflict || projectState?.cwdError);
    this.onSend = onSend;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    const a = AGENTS[this.agent] || AGENTS.claude;
    modalEl.addClass("ad-send-modal");
    contentEl.addClass("ad-modal", "ad-send");
    contentEl.style.setProperty("--ad-agent", a.color);
    contentEl.style.setProperty("--ad-agent-soft", a.soft);
    this.render();
  }

  async loadSkillPreview() {
    if (!this.skillPreviewLoader || !this.skillPreviewEl) return;
    const el = this.skillPreviewEl;
    const destination = this.destination;
    const agent = this.agent;
    const section = await Promise.resolve(this.skillPreviewLoader(destination, agent)).catch(() => "");
    if (destination !== this.destination || agent !== this.agent || el !== this.skillPreviewEl || el.isConnected === false) return;
    el.empty();
    if (!section) return;
    const details = el.createEl("details", { cls: "ad-send__memories" });
    details.createEl("summary", { cls: "ad-send__memsum", text: t("预览随任务发送的技能卡") });
    const lines = section.split("\n").filter((line) => !/^<!-- agent-deck:skills:/.test(line));
    details.createEl("pre", { cls: "ad-send__draft", text: lines.join("\n").trim() });
  }

  render() {
    const { contentEl } = this;
    const a = AGENTS[this.agent] || AGENTS.claude;
    contentEl.empty();
    contentEl.style.setProperty("--ad-agent", a.color);
    contentEl.style.setProperty("--ad-agent-soft", a.soft);

    const head = contentEl.createDiv({ cls: "ad-send__head" });
    agentIcon(head.createSpan({ cls: "ad-send__mark" }), this.agent);
    const tt = head.createDiv({ cls: "ad-send__titles" });
    tt.createDiv({ cls: "ad-send__title", text: this.newSession ? t("重新委派给 {agent}", { agent: a.name }) : t("发给 {agent}", { agent: a.name }) });
    tt.createDiv({ cls: "ad-send__sub", text: this.where });

    // Quick agent switcher (e.g. Claude <-> DeepSeek) without closing the modal
    if (this.plugin && !this.newSession) {
      const p = this.plugin;
      const enabledIds = delegateAgents().filter((id) => typeof p.agentEnabled !== "function" || p.agentEnabled(id));
      if (enabledIds.length >= 2) {
        const primaries = Array.isArray(p.settings?.primaryAgents) ? p.settings.primaryAgents : [];
        const rank = (id) => (primaries.includes(id) ? primaries.indexOf(id) : primaries.length);
        const switchIds = (enabledIds.includes(this.agent) ? enabledIds : [this.agent, ...enabledIds]).slice().sort((a, b) => rank(a) - rank(b));
        const row = contentEl.createDiv({ cls: "ad-send__agents" });
        for (const id of switchIds) {
          const info = AGENTS[id] || { short: id };
          const chip = row.createEl("button", {
            cls: "ad-chip ad-send__agent-chip" + (id === this.agent ? " is-on" : ""),
            attr: { type: "button", "aria-pressed": String(id === this.agent) },
          });
          agentIcon(chip.createSpan({ cls: "ad-send__agent-ico" }), id);
          chip.createSpan({ text: info.short || info.name || id });
          chip.onclick = () => {
            if (id === this.agent) return;
            this.agent = id;
            this.destination = defaultDestination(p, id);
            this.permission = defaultWorkMode(id, p.settings);
            const m = p.defaultModel?.(id) || "";
            const eff = p.settings?.delegate?.[id]?.effort || t("客户端强度");
            this.where = `${p.modelLabel?.(m) || t("客户端模型")} · ${eff}`;
            this.render();
          };
        }
      }
    }

    if (this.newSession) contentEl.createDiv({ cls: "ad-hint", text: t("这次将新建会话，原会话及记录保留。") });
    if (this.draft) contentEl.createDiv({ cls: "ad-hint", text: t("将发送已编辑草稿：{path}", { path: this.draft.path }) });
    const showStageBtn = Boolean(
      this.wipInfo && this.wipInfo.limit > 0 && this.wipInfo.active >= this.wipInfo.limit && typeof this.onStage === "function",
    );
    if (showStageBtn) {
      contentEl.createDiv({
        cls: "ad-hint ad-send__wip",
        text: t("当前主线已有 {active}/{limit} 个活跃会话，可先暂存为待派发任务，避免并行过多。", {
          active: this.wipInfo.active,
          limit: this.wipInfo.limit,
        }),
      });
    }

    // 要发出去的整块：优先展示预览卡片，让用户一眼确认发什么。
    const card = contentEl.createDiv({ cls: "ad-send__card" });
    if (this.draft) {
      card.createEl("pre", { cls: "ad-send__draft", text: replaceSkillCardSection(this.draft.body) });
      const meta = contentEl.createDiv({ cls: "ad-send__meta" });
      meta.createSpan({ text: t("来自派发草稿（发送时以草稿文件为准）") });
      meta.createSpan({ cls: "ad-send__path", text: this.path });
    } else {
      const ctx = this.context.filter((l) => l && l.trim());
      const lines = [...ctx, ...this.text.split("\n")].filter((l) => l.trim());
      const base = lines.length ? indentOf(lines[0]) : 0;
      lines.forEach((raw, i) => {
        const m = BULLET_RE.exec(raw);
        const k = kwLine(raw);
        const body = k ? k.body : (m ? m[3] : raw.trim());
        const row = card.createDiv({ cls: "ad-send__line" + (i === ctx.length ? " is-title" : "") });
        row.style.setProperty("--lvl", String(Math.max(0, indentOf(raw) - base)));
        row.createSpan({ cls: "ad-send__dot" });
        if (i === ctx.length && k && k.kw) row.createSpan({ cls: "ad-send__kw", text: k.kw });
        row.createSpan({ cls: "ad-send__text", text: body });
      });
      const more = this.text.split("\n").filter((l) => l.trim()).length - 1;
      const meta = contentEl.createDiv({ cls: "ad-send__meta" });
      if (ctx.length) {
        const fenced = fencedLines(ctx);
        meta.createSpan({ text: t("带上 {n} 层母项作为上下文", { n: ctx.filter((line, i) => !fenced.has(i) && BULLET_RE.test(line)).length }) });
      }
      meta.createSpan({ text: more > 0 ? t("连同 {n} 行子块，作为一条消息", { n: more }) : t("作为一条消息") });
      meta.createSpan({ cls: "ad-send__path", text: this.path });
    }

    // 低频工程选项收进可折叠条，默认展示当前配置摘要。
    const destLabel = destinations(this.agent).find((o) => o.id === this.destination)?.label || this.destination;
    const modeLabel = workModeOptions(this.agent).find((o) => o.id === this.permission)?.label || "";
    const projLabel = this.projectState?.selectedName || (this.projectState?.cwd ? this.projectState.cwd.split(/[\\/]/).pop() : t("当前库"));
    const advSummary = [destLabel, modeLabel ? t(modeLabel) : "", projLabel].filter(Boolean).join(" · ");
    const adv = contentEl.createEl("details", { cls: "ad-send__advanced" });
    if (this.advancedOpen) adv.open = true;
    adv.ontoggle = () => { this.advancedOpen = Boolean(adv.open); };
    adv.createEl("summary", { cls: "ad-send__advsum", text: t("更多选项：{summary}", { summary: advSummary }) });
    const advBody = adv.createDiv({ cls: "ad-send__advbody" });

    destinationPicker(advBody, this.agent, this.destination, (v) => { this.destination = v; this.loadSkillPreview(); });
    // 这一次的权限 / 工作模式：默认值来自设置页，这里可以临时改。
    workModePicker(advBody, this.agent, this.permission, (v) => { this.permission = v; });
    if (this.plugin && this.projectState) {
      renderProjectFolderPicker(advBody, this.plugin, this.projectState, {
        compact: true,
        onRender: () => {
          if (typeof this.previewMemoryLoader === "function") {
            const seq = ++this._memSeq;
            Promise.resolve(this.previewMemoryLoader(this.projectState)).then((nextMems) => {
              if (seq !== this._memSeq || !Array.isArray(nextMems)) return;
              this.memories = nextMems;
              this.excludedMemoryIds.clear();
              this.render();
            }).catch(() => {});
          }
          this.render();
        },
      });
    }

    this.skillPreviewEl = contentEl.createDiv();
    this.loadSkillPreview();
    if (this.memories.length) {
      const details = contentEl.createEl("details", { cls: "ad-send__memories" });
      details.createEl("summary", {
        cls: "ad-send__memsum",
        text: t("本次携带 {n} 条长期记忆（点击展开或取消勾选）", { n: this.memories.length }),
      });
      const list = details.createDiv({ cls: "ad-send__memlist" });
      for (const item of this.memories) {
        const entry = item.entry || item;
        const row = list.createEl("label", { cls: "ad-send__memrow" });
        const cb = row.createEl("input", { type: "checkbox" });
        cb.checked = !this.excludedMemoryIds.has(entry.id);
        cb.onchange = () => {
          if (cb.checked) this.excludedMemoryIds.delete(entry.id);
          else this.excludedMemoryIds.add(entry.id);
        };
        const badge = `[${entry.type || entry.kind || ""}${entry.verified ? " ✓" : ""}]`;
        row.createSpan({ cls: "ad-send__memkind", text: badge });
        const body = row.createDiv({ cls: "ad-send__membody" });
        body.createDiv({ cls: "ad-send__memtext", text: entry.text });
        if (item.why?.length) {
          body.createDiv({ cls: "ad-muted", text: t("命中：{why}", { why: item.why.join("、") }) });
        }
      }
    }

    const foot = contentEl.createDiv({ cls: "ad-send__foot" });
    let skipConfirmCb = null;
    if (this.plugin && !this.newSession && !this.draft) {
      const skipWrap = foot.createEl("label", { cls: "ad-send__direct" });
      skipConfirmCb = skipWrap.createEl("input", { attr: { type: "checkbox" } });
      skipConfirmCb.checked = Boolean(this.skipConfirmChecked);
      skipConfirmCb.onchange = () => { this.skipConfirmChecked = Boolean(skipConfirmCb.checked); };
      skipWrap.createSpan({ text: t("以后点纸飞机直接发给当前主力（右键或双击仍可切换）") });
    }
    const btns = foot.createDiv({ cls: "ad-send__btns" });
    btns.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消") }).onclick = () => this.close();
    if (this.wipInfo && this.wipInfo.limit > 0 && this.wipInfo.active >= this.wipInfo.limit && typeof this.onStage === "function") {
      btns.createEl("button", { cls: "ad-btn ad-btn--ghost ad-send__stage", text: t("暂存待派发") }).onclick = () => {
        this.close();
        this.onStage();
      };
    }
    const go = btns.createEl("button", { cls: "ad-btn ad-send__go" });
    setLucide(go.createSpan({ cls: "ad-btn__icon" }), "send");
    go.createSpan({ text: t("发送") });
    go.onclick = () => {
      let project = null;
      if (this.plugin && this.projectState) {
        const check = validateSelectedProjectState(this.plugin, this.projectState);
        if (!check.ok) {
          this.render();
          new Notice(check.error, 6000);
          return;
        }
        project = {
          cwd: check.cwd,
          projectName: check.projectName,
          explicitVault: check.explicitVault,
          fromDialog: true,
        };
      }
      if ((skipConfirmCb?.checked || this.skipConfirmChecked) && this.plugin) {
        const host = resolveKernelContext(this.plugin).host;
        if (host?.settings?.delegate) {
          host.settings.delegate.confirmBeforeSend = false;
          host.saveSettings?.()?.catch?.(() => {});
        }
      }
      const extra = {
        ...(this.excludedMemoryIds.size ? { excludeMemoryIds: [...this.excludedMemoryIds] } : {}),
        agent: this.agent,
      };
      this.close();
      this.onSend(this.destination, this.permission, project, extra);
    };
    focusLater(go);
  }

  onClose() { this.contentEl.empty(); }
}

// 轻量单框追问：从任务操作菜单直接给原会话发下一轮，不改动只读的 ConversationModal。
export class FollowUpModal extends Modal {
  constructor(app, { session = {}, title = "", workspace = "", initialPrompt = "", onSubmit } = {}) {
    super(app);
    this.session = session;
    this.title = title;
    this.workspace = workspace;
    this.initialPrompt = String(initialPrompt || "");
    this.onSubmit = onSubmit;
  }

  onOpen() {
    const { contentEl, modalEl } = this;
    const a = AGENTS[this.session.agent] || { name: this.session.agent || "Agent", color: "#746d94", soft: "rgba(116,109,148,.13)" };
    modalEl.addClass("ad-send-modal");
    contentEl.addClass("ad-modal", "ad-send");
    contentEl.style.setProperty("--ad-agent", a.color);
    contentEl.style.setProperty("--ad-agent-soft", a.soft);

    const head = contentEl.createDiv({ cls: "ad-send__head" });
    agentIcon(head.createSpan({ cls: "ad-send__mark" }), this.session.agent);
    const tt = head.createDiv({ cls: "ad-send__titles" });
    tt.createDiv({ cls: "ad-send__title", text: t("在原会话中继续追问") });
    const sid = String(this.session.sid || this.session.sessionId || "").slice(0, 8);
    const sub = [a.name, this.title || this.session.title || this.session.name, sid].filter(Boolean).join(" · ");
    if (sub) tt.createDiv({ cls: "ad-send__sub", text: sub });
    if (this.workspace) tt.createDiv({ cls: "ad-muted", text: t("工作目录：{workspace}", { workspace: this.workspace }) });

    const field = contentEl.createDiv({ cls: "ad-field" });
    const ta = field.createEl("textarea", { cls: "ad-textarea", attr: { rows: "4", placeholder: t("在原会话中继续追问…") } });
    if (this.initialPrompt) ta.value = this.initialPrompt;
    field.createDiv({ cls: "ad-hint", text: t("发送到当前绑定的原会话（⌘Enter / Ctrl+Enter 发送），结果会继续写回这一条任务。") });

    const foot = contentEl.createDiv({ cls: "ad-send__foot" });
    const btns = foot.createDiv({ cls: "ad-send__btns" });
    const cancel = btns.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    cancel.onclick = () => this.close();
    const go = btns.createEl("button", { cls: "ad-btn ad-send__go", attr: { type: "button" } });
    setLucide(go.createSpan({ cls: "ad-btn__icon" }), "send");
    const label = go.createSpan({ text: t("发送到原会话") });

    const submit = async () => {
      const value = String(ta.value || "").trim();
      if (!value) { ta.focus(); return; }
      go.disabled = true;
      label.textContent = t("正在发送…");
      try {
        await this.onSubmit?.(value);
        this.close();
      } catch (e) {
        go.disabled = false;
        label.textContent = t("发送到原会话");
        new Notice(String(e?.message || e), 6000);
      }
    };
    go.onclick = submit;
    ta.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); }
    });
    focusLater(ta);
  }

  onClose() { this.contentEl.empty(); }
}
