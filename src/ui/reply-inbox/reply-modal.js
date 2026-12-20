// 回复提问：单字段弹窗。它只干一件事——把一句话写回笔记里那行 `✍️ 答：`。
// 不是聊天窗：关掉它笔记里也有那一行，你去别处（手机、另一台机器）手写效果一样。
import { Menu, Modal, Notice } from "obsidian";
import { t } from "../../i18n.js";
import { AGENTS } from "../../constants.js";

const sessionLabel = s => [AGENTS[s.agent]?.name || s.agent, s.title, s.sid].filter(Boolean).join(" · ");

export function chooseReplySession(choices, onChoose) {
  const menu = new Menu();
  for (const session of choices) menu.addItem(item => item.setTitle(sessionLabel(session)).onClick(() => onChoose(session)));
  menu.showAtPosition({ x: window.innerWidth / 2, y: window.innerHeight / 3 });
}

// Keep a draft until the note confirms the write. A single replacement still needs consent.
export function replySubmitter(parent, submit) {
  let select, choices, busy = false;
  return async (value, keepGoing) => {
    if (busy) return false;
    const selected = keepGoing && select?.value ? choices[Number(select.value)] : null;
    if (keepGoing && choices?.length && !selected) {
      select.focus();
      return false;
    }
    busy = true;
    try {
      const result = await submit(value, keepGoing, selected && { agent: selected.agent, sid: selected.sid });
      if (result?.choices) {
        choices = result.choices;
        const label = t("选择续聊会话");
        select ||= parent.createEl("select", { cls: "dropdown", attr: { "aria-label": label } });
        select.empty();
        select.createEl("option", { text: label }).value = "";
        choices.forEach((s, i) => {
          select.createEl("option", { text: sessionLabel(s) }).value = String(i);
        });
        select.value = "";
        select.hidden = !choices.length;
        return false;
      }
      return result === true;
    } catch (error) {
      new Notice(t("提交回答失败，已保留草稿：{error}", { error: String(error.message || error) }));
      return false;
    } finally {
      busy = false;
    }
  };
}

export class ReplyModal extends Modal {
  constructor(app, { question = "", options = [], value = "", hint = "", workspace = "", canContinue = false, onSubmit } = {}) {
    super(app);
    this.question = question;
    this.options = options;
    this.value = value;
    this.hint = hint;
    this.workspace = workspace;
    this.canContinue = canContinue;
    this.onSubmit = onSubmit;
  }

  onOpen() {
    const { contentEl } = this;
    contentEl.empty();
    contentEl.addClass("ad-modal", "ad-reply-modal");
    contentEl.createDiv({ cls: "ad-modalhead__title", text: t("回答这一问") });
    if (this.workspace) contentEl.createDiv({ cls: "ad-muted", text: t("工作目录：{workspace}", { workspace: this.workspace }) });
    if (this.question) contentEl.createEl("p", { cls: "ad-reply-modal__question", text: this.question });
    if (this.hint) contentEl.createDiv({ cls: "ad-muted", text: this.hint });

    if (this.options.length) {
      const chips = contentEl.createDiv({ cls: "ad-reply-modal__chips" });
      for (const option of this.options) {
        const chip = chips.createEl("button", { cls: "ad-chip", text: option });
        chip.setAttribute("type", "button");
        chip.addEventListener("click", () => {
          this.input.value = option;
          this.input.focus();
        });
      }
    }

    const field = contentEl.createDiv({ cls: "ad-field" });
    this.input = field.createEl("textarea", { cls: "ad-reply-modal__input", attr: { rows: "3" } });
    this.input.value = this.value || "";
    this.input.addEventListener("keydown", (e) => {
      if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.submit({ continue: this.canContinue }); }
    });

    this.send = replySubmitter(field, (value, keepGoing, selectedSession) =>
      this.onSubmit(value, { continue: keepGoing, ...(selectedSession ? { selectedSession } : {}) }));
    const row = contentEl.createDiv({ cls: "ad-modalfoot" });
    row.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } }).addEventListener("click", () => this.close());
    if (this.canContinue) {
      row.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("先记下回答"), attr: { type: "button" } }).addEventListener("click", () => this.submit({ continue: false }));
      row.createEl("button", { cls: "ad-btn ad-btn--cta mod-cta", text: t("回答并继续"), attr: { type: "button" } }).addEventListener("click", () => this.submit({ continue: true }));
    } else {
      row.createEl("button", { text: t("记下回答"), cls: "ad-btn ad-btn--cta mod-cta", attr: { type: "button" } }).addEventListener("click", () => this.submit({ continue: false }));
    }
    window.setTimeout(() => this.input?.focus(), 0);
  }

  async submit({ continue: keepGoing = false } = {}) {
    const value = String(this.input?.value || "").trim();
    if (!value) return;
    if (await this.send(value, keepGoing)) this.close();
  }

  onClose() { this.contentEl.empty(); }
}
