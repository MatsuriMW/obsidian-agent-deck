// Agent Deck — settings modals (custom model & custom ACP agent).

import { Notice, Modal } from "obsidian";
import { AGENTS } from "../constants.js";
import { modelCatalogAgents } from "../agent-registry.js";
import { normalizeCustomAcpId, normalizeCustomAcpEntry } from "../custom-acp.js";
import { t } from "../i18n.js";

export class AddModelModal extends Modal {
  constructor(app, plugin, onAdd, existing = null, { defaultAgent = "" } = {}) {
    super(app);
    this.plugin = plugin;
    this.onAdd = onAdd;
    const enabledAgents = modelCatalogAgents().filter((id) => plugin?.agentEnabled?.(id) ?? true);
    this.agent = defaultAgent || (enabledAgents.includes("dsh") ? "dsh" : (enabledAgents[0] || "dsh"));
    this.name = "";
    this.route = "";
    this.model = "";
    this.context = "128K";
    this.tags = "Reasoning";
    this.existing = existing;
    if (existing) {
      this.agent = existing.agent; this.name = existing.name;
      this.route = existing.providerRoute || "";
      this.model = existing.model || existing.cli || existing.value || "";
      this.context = existing.context || ""; this.tags = (existing.tags || []).join(", ");
    }
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass("ad-modal");
    contentEl.createEl("h3", { text: this.existing ? t("编辑模型") : t("添加模型") });
    contentEl.createDiv({ cls: "ad-muted", text: t("Claude / Codex / 第三方模型填模型名即可；DSH 官方或指定路由可填 Provider route") });
    const form = contentEl.createDiv({ cls: "ad-form" });
    const field = (label, el) => { const f = form.createDiv({ cls: "ad-field" }); f.createDiv({ cls: "ad-field__label", text: label }); el(f); };
    field(t("显示名"), (f) => { const i = f.createEl("input", { cls: "ad-input", attr: { value: this.name, placeholder: t("例如 GPT-6-Luna") } }); i.oninput = () => this.name = i.value; });
    field("Agent", (f) => {
      const s = f.createEl("select", { cls: "ad-select" });
      const enabledDel = modelCatalogAgents().filter((id) => this.plugin?.agentEnabled?.(id) ?? true);
      const choices = enabledDel.length ? enabledDel : modelCatalogAgents();
      if (this.existing && !choices.includes(this.existing.agent)) choices.unshift(this.existing.agent);
      for (const id of choices) s.createEl("option", { text: AGENTS[id]?.name || id, attr: { value: id } });
      s.value = this.agent;
      s.disabled = !!this.existing;
      s.onchange = () => { this.agent = s.value; };
    });
    field(t("Provider route（DSH，可选）"), (f) => { const i = f.createEl("input", { cls: "ad-input", attr: { value: this.route, placeholder: t("留空直接使用模型名；官方路由填 deepseek-account") } }); i.oninput = () => this.route = i.value; });
    field(t("模型名或别名"), (f) => { const i = f.createEl("input", { cls: "ad-input", attr: { value: this.model, placeholder: t("例如 gpt-6-luna、deepseek-v4-pro 或 opus") } }); i.oninput = () => this.model = i.value; });
    field(t("上下文"), (f) => { const i = f.createEl("input", { cls: "ad-input", attr: { value: this.context } }); i.oninput = () => this.context = i.value; });
    field(t("能力标签"), (f) => { const i = f.createEl("input", { cls: "ad-input", attr: { value: this.tags, placeholder: "Reasoning, Fast, Vision" } }); i.oninput = () => this.tags = i.value; });
    const bar = contentEl.createDiv({ cls: "ad-btnrow ad-btnrow--end" });
    const cancel = bar.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消") });
    cancel.onclick = () => this.close();
    const add = bar.createEl("button", { cls: "ad-btn ad-btn--cta", text: this.existing ? t("保存") : t("添加") });
    add.onclick = () => {
      const rawModel = this.model.trim();
      if (!rawModel) return new Notice(t("请填写模型名或别名"));
      const name = this.name.trim() || rawModel;
      const id = this.existing?.id || `custom-${this.agent}-${Date.now().toString(36)}`;
      const route = this.route.trim();
      const m = {
        id, agent: this.agent, name,
        cli: this.agent !== "dsh" ? rawModel : undefined,
        model: rawModel,
        providerRoute: this.agent === "dsh" ? route : undefined,
        value: this.agent === "dsh" ? (route ? JSON.stringify([route, rawModel]) : rawModel) : rawModel,
        provider: this.agent === "dsh" ? (route || AGENTS[this.agent].name) : AGENTS[this.agent].name,
        context: this.context.trim() || "—",
        strength: 3, speed: 3,
        tags: this.tags.split(/[,，]/).map((x) => x.trim()).filter(Boolean),
        cost: "",
        note: "Custom model",
        custom: true,
      };
      this.onAdd(m);
      this.close();
    };
  }

  onClose() { this.contentEl.empty(); }
}

export class CustomAcpAgentModal extends Modal {
  constructor(app, existing, list, onSave) {
    super(app);
    this.existing = existing || null;
    this.list = Array.isArray(list) ? list : [];
    this.onSave = onSave;
    this.id = existing?.id || "";
    this.name = existing?.name || "";
    this.command = existing?.command || "";
    this.args = existing ? String(existing.args ?? "") : "acp";
    this.env = existing?.env || "";
    this.autoApprove = Boolean(existing?.autoApprove);
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass("ad-modal");
    contentEl.createEl("h3", { text: this.existing ? t("编辑自定义 ACP Agent") : t("添加自定义 ACP Agent") });
    const form = contentEl.createDiv({ cls: "ad-form" });
    const field = (label, el) => { const f = form.createDiv({ cls: "ad-field" }); f.createDiv({ cls: "ad-field__label", text: label }); el(f); };
    field(t("Agent ID（用于 @ 路由）"), (f) => {
      const i = f.createEl("input", { cls: "ad-input", attr: { value: this.id, placeholder: t("例如 kiro、pi、mistral-vibe（小写字母/数字/-/_）") } });
      i.disabled = Boolean(this.existing);
      i.oninput = () => { this.id = i.value; };
    });
    field(t("显示名"), (f) => {
      const i = f.createEl("input", { cls: "ad-input", attr: { value: this.name, placeholder: t("例如 Kiro") } });
      i.oninput = () => { this.name = i.value; };
    });
    field(t("命令或绝对路径"), (f) => {
      const i = f.createEl("input", { cls: "ad-input", attr: { value: this.command, placeholder: t("例如 kiro-cli 或 /usr/local/bin/pi") } });
      i.oninput = () => { this.command = i.value; };
    });
    field(t("启动参数（空格分隔，留空不传子命令）"), (f) => {
      const i = f.createEl("input", { cls: "ad-input", attr: { value: this.args, placeholder: "acp" } });
      i.oninput = () => { this.args = i.value; };
    });
    field(t("环境变量（可选，每行 KEY=VALUE，支持 secret:KEY / env:VAR）"), (f) => {
      const ta = f.createEl("textarea", { cls: "ad-input", attr: { rows: "3", placeholder: "OPENAI_API_KEY=secret:my_key" } });
      ta.value = this.env;
      ta.oninput = () => { this.env = ta.value; };
    });
    field(t("自动允许常规工具调用"), (f) => {
      const cb = f.createEl("input", { type: "checkbox" });
      cb.checked = this.autoApprove;
      cb.onchange = () => { this.autoApprove = cb.checked; };
    });
    const bar = contentEl.createDiv({ cls: "ad-btnrow ad-btnrow--end" });
    const cancel = bar.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消") });
    cancel.onclick = () => this.close();
    const save = bar.createEl("button", { cls: "ad-btn ad-btn--cta", text: this.existing ? t("保存") : t("添加") });
    save.onclick = () => {
      const id = this.existing ? this.existing.id : normalizeCustomAcpId(this.id);
      if (!id) return new Notice(t("Agent ID 需以小写字母开头（2–32 位字母/数字/-/_），且不能与内置 Agent 重名"));
      if (!this.existing && this.list.some((x) => x.id === id)) return new Notice(t("已存在同 ID 的自定义 ACP Agent"));
      if (!this.command.trim()) return new Notice(t("请填写命令或可执行文件路径"));
      const entry = normalizeCustomAcpEntry({
        id,
        name: this.name.trim() || id,
        command: this.command.trim(),
        args: this.args.trim(),
        env: this.env,
        color: this.existing?.color,
        autoApprove: this.autoApprove,
        enabled: this.existing ? this.existing.enabled !== false : true,
      });
      if (!entry) return new Notice(t("自定义 ACP Agent 配置无效"));
      this.onSave(entry);
      this.close();
    };
  }

  onClose() { this.contentEl.empty(); }
}
