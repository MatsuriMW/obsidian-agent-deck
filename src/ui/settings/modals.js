// Agent Deck — settings modals (custom model, custom ACP agent & custom tracking agent).

import fs from "node:fs";
import path from "node:path";
import { Notice, Modal } from "obsidian";
import { AGENTS } from "../../constants.js";
import { modelCatalogAgents } from "../../agent-registry.js";
import { normalizeCustomAcpId, normalizeCustomAcpEntry } from "../../delegation/custom-acp.js";
import {
  CUSTOM_TRACKING_FORMATS,
  defaultCustomTrackingDir,
  normalizeCustomTrackingId,
  normalizeCustomTrackingEntry,
  resolveCustomTrackingPath,
} from "../../tracking/custom-tracking.js";
import {
  buildCustomTrackingPrompt,
  detectCustomTrackingFormat,
  suggestCustomTrackingId,
} from "../../adapters/generic-jsonl-sessions.js";
import { canPickNativeFolder, pickNativeFolder, writeClipboard } from "../../host/host-bridge.js";
import { t } from "../../i18n.js";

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

const TRACKING_FORMAT_LABELS = {
  "generic-jsonl": () => t("通用 JSONL 事件流（推荐自研/魔改/Hook）"),
  "claude-jsonl": () => t("Claude Code 兼容（JSONL 目录）"),
  "opencode-sqlite": () => t("千问办公 / OpenCode 兼容（SQLite 文件或目录）"),
  "workbuddy-jsonl": () => t("WorkBuddy 兼容（JSONL 目录）"),
  "codex-jsonl": () => t("Codex 兼容（JSONL 目录）"),
};

const TRACKING_PATH_PLACEHOLDERS = {
  "generic-jsonl": (id) => t("留空默认 {dir}", { dir: defaultCustomTrackingDir(id || "<id>") }),
  "claude-jsonl": () => t("例如 ~/.corp-claude/projects"),
  "opencode-sqlite": () => t("例如 ~/Library/Application Support/CorpWork 或 .../qwenwork.db"),
  "workbuddy-jsonl": () => t("例如 ~/.corp-workbuddy/projects"),
  "codex-jsonl": () => t("例如 ~/.corp-codex/sessions"),
};

export class CustomTrackingAgentModal extends Modal {
  constructor(app, existing, list, onSave, { customAcpList = [], prefill = null } = {}) {
    super(app);
    this.existing = existing || null;
    this.list = Array.isArray(list) ? list : [];
    this.customAcpList = Array.isArray(customAcpList) ? customAcpList : [];
    this.onSave = onSave;
    const init = existing || prefill || {};
    this.id = init.id || "";
    this.name = init.name || "";
    this.format = init.format || "generic-jsonl";
    this.path = init.path || "";
    this.color = init.color || "#6b7280";
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.addClass("ad-modal");
    contentEl.createEl("h3", { text: this.existing ? t("编辑自定义追踪源") : t("添加自定义追踪源") });
    contentEl.createDiv({
      cls: "ad-muted",
      text: t("仅本地只读追踪会话与自动记日记，不参与后台委派；魔改版可直接指目录，完全自研可用通用 JSONL 事件流"),
    });
    const form = contentEl.createDiv({ cls: "ad-form" });
    const field = (label, el) => { const f = form.createDiv({ cls: "ad-field" }); f.createDiv({ cls: "ad-field__label", text: label }); return el(f); };

    let idInput = null;
    let nameInput = null;
    let formatSelect = null;
    let pathInput = null;
    const syncPathPlaceholder = () => {
      if (!pathInput) return;
      const phFn = TRACKING_PATH_PLACEHOLDERS[this.format] || TRACKING_PATH_PLACEHOLDERS["generic-jsonl"];
      pathInput.placeholder = phFn(this.id.trim().toLowerCase() || "<id>");
    };

    field(t("追踪源 ID（小写字母/数字/-/_）"), (f) => {
      idInput = f.createEl("input", { cls: "ad-input", attr: { value: this.id, placeholder: t("例如 corp-claude、corp-qwen") } });
      idInput.disabled = Boolean(this.existing);
      idInput.oninput = () => { this.id = idInput.value; syncPathPlaceholder(); };
    });
    field(t("显示名"), (f) => {
      nameInput = f.createEl("input", { cls: "ad-input", attr: { value: this.name, placeholder: t("例如 公司 Claude") } });
      nameInput.oninput = () => { this.name = nameInput.value; };
    });
    field(t("日志格式预设"), (f) => {
      formatSelect = f.createEl("select", { cls: "ad-select" });
      for (const fmt of CUSTOM_TRACKING_FORMATS) {
        const label = TRACKING_FORMAT_LABELS[fmt] ? TRACKING_FORMAT_LABELS[fmt]() : fmt;
        const opt = formatSelect.createEl("option", { text: label, attr: { value: fmt } });
        if (fmt === this.format) opt.selected = true;
      }
      formatSelect.onchange = () => {
        this.format = formatSelect.value;
        syncPathPlaceholder();
      };
    });
    field(t("日志目录或文件路径"), (f) => {
      const row = f.createDiv({ cls: "ad-inputrow" });
      pathInput = row.createEl("input", { cls: "ad-input", attr: { value: this.path } });
      syncPathPlaceholder();
      pathInput.oninput = () => { this.path = pathInput.value; };
      if (canPickNativeFolder({ app: this.app })) {
        const pickBtn = row.createEl("button", { cls: "ad-btn ad-btn--soft ad-btn--compact", text: t("选择目录") });
        pickBtn.onclick = async () => {
          const startDir = resolveCustomTrackingPath({ id: this.id, format: this.format, path: this.path });
          const picked = await pickNativeFolder(startDir, { app: this.app, exists: (p) => fs.existsSync(p) });
          if (!picked) return;
          this.path = picked;
          pathInput.value = picked;
          const hit = await detectCustomTrackingFormat(picked);
          if (hit?.format) {
            this.format = hit.format;
            if (formatSelect) formatSelect.value = hit.format;
            syncPathPlaceholder();
            const leaf = path.basename(picked);
            const rawLabel = ["projects", "sessions", "chats", "logs"].includes(leaf.toLowerCase())
              ? (path.basename(path.dirname(picked)) || leaf)
              : leaf;
            if (!this.existing && !this.id.trim()) {
              const reserved = new Set([
                ...this.list.map((x) => x.id),
                ...this.customAcpList.map((x) => x.id),
              ]);
              this.id = suggestCustomTrackingId(rawLabel, { reservedIds: reserved });
              if (idInput) idInput.value = this.id;
              syncPathPlaceholder();
            }
            if (!this.name.trim()) {
              this.name = rawLabel.replace(/^\.+/, "") || this.id;
              if (nameInput) nameInput.value = this.name;
            }
            new Notice(t("已自动识别格式：{format}（{files} 个文件）", { format: hit.format, files: hit.fileCount }));
          } else {
            new Notice(t("未在该目录识别到已知格式日志文件，请手动选择格式或改用通用 JSONL 事件流"));
          }
        };
      }
    });
    field(t("标识颜色（Hex）"), (f) => {
      const row = f.createDiv({ cls: "ad-btnrow" });
      const picker = row.createEl("input", { attr: { type: "color", value: /^#[0-9a-fA-F]{6}$/.test(this.color) ? this.color : "#6b7280" } });
      const hex = row.createEl("input", { cls: "ad-input", attr: { value: this.color, placeholder: "#6b7280" } });
      picker.oninput = () => { this.color = picker.value; hex.value = picker.value; };
      hex.oninput = () => {
        this.color = hex.value;
        if (/^#[0-9a-fA-F]{6}$/.test(hex.value.trim())) picker.value = hex.value.trim();
      };
    });

    const bar = contentEl.createDiv({ cls: "ad-btnrow ad-btnrow--end" });
    const copyPrompt = bar.createEl("button", { cls: "ad-btn ad-btn--soft", text: t("复制接入 Prompt 给 AI") });
    copyPrompt.onclick = () => {
      const draftId = (this.existing ? this.existing.id : this.id).trim().toLowerCase() || "corp-agent";
      const prompt = buildCustomTrackingPrompt({
        id: draftId,
        name: this.name.trim() || draftId,
        format: this.format,
        path: this.path.trim(),
      });
      if (writeClipboard(prompt, { app: this.app })) {
        new Notice(t("已复制接入 Prompt，可直接发给客户端 AI 或开发助手"));
      } else {
        new Notice(t("无法写入剪贴板"));
      }
    };
    const cancel = bar.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消") });
    cancel.onclick = () => this.close();
    const save = bar.createEl("button", { cls: "ad-btn ad-btn--cta", text: this.existing ? t("保存") : t("添加") });
    save.onclick = () => {
      const acpSet = new Set(this.customAcpList.map((x) => x.id));
      const id = this.existing ? this.existing.id : normalizeCustomTrackingId(this.id, { reservedIds: acpSet });
      if (!id) return new Notice(t("追踪源 ID 需以小写字母开头（2–32 位字母/数字/-/_），且不能与现有 Agent 重名"));
      if (!this.existing && this.list.some((x) => x.id === id)) return new Notice(t("已存在同 ID 的自定义追踪源"));
      if (this.format !== "generic-jsonl" && !this.path.trim()) return new Notice(t("该格式预设需要填写本地日志目录或 SQLite 文件路径"));
      const entry = normalizeCustomTrackingEntry({
        id,
        name: this.name.trim() || id,
        format: this.format,
        path: this.path.trim(),
        color: this.color.trim(),
        enabled: this.existing ? this.existing.enabled !== false : true,
      }, { reservedIds: acpSet });
      if (!entry) return new Notice(t("自定义追踪源配置无效"));
      this.onSave(entry);
      this.close();
    };
  }

  onClose() { this.contentEl.empty(); }
}
