// 回复信箱：侧栏里的一个非模态列表，把所有"它在等你回答"的任务摆在一起。
// 不抢焦点，不占满屏；回复的动作和笔记里写 ✍️ 答 完全等价（都走 plugin.applyReply）。
import { ItemView } from "obsidian";
import { t } from "../../i18n.js";
import { AGENTS } from "../../constants.js";
import { replySubmitter } from "./reply-modal.js";
import { inboxKey, inboxSorted, stillPending, cleanInboxTitle, resolveInboxSession } from "../../notes/reply-inbox.js";
import { suggestOptions } from "../../notes/thread-replies.js";
import { canContinueSession } from "../../agent-registry.js";
import { isAmbientSession } from "../../delegation/staged-queue.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export const REPLY_INBOX_TYPE = "agent-deck-reply-inbox";

const shortPath = (path = "") => String(path).replace(/\.md$/, "");

export class ReplyInboxView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.drafts = new Map();   // key → 正在输入的内容：重绘不丢草稿
    this.signature = "";
    this.verifying = false;
  }

  getViewType() { return REPLY_INBOX_TYPE; }
  getDisplayText() { return t("回复信箱"); }
  getIcon() { return "message-square-dot"; }

  async onOpen() { await this.render(); }

  // 只在"条目集合"变了才重建 DOM：用户正在输入时不能被刷新打断，更不能抢焦点。
  async render({ force = false } = {}) {
    const isAmb = (item) => isAmbientSession(resolveKernelContext(this.plugin).host?.settings, item, resolveKernelContext(this.plugin).delegation?.jobs);
    const items = inboxSorted(resolveKernelContext(this.plugin).host.settings.replyInbox || [], { isAmbient: isAmb });
    const sig = JSON.stringify(items.map((x) => [x.path, x.questionId || x.question, x.question, x.sid || "", isAmb(x) ? 1 : 0]));
    if (!force && sig === this.signature) {
      this.paintCount(items.length);
      return;
    }
    this.signature = sig;
    const root = this.contentEl;
    const focused = document.activeElement;
    root.empty();
    root.addClass("ad-inbox");
    this.paintCount(items.length);

    const head = root.createDiv({ cls: "ad-inbox__head" });
    head.createSpan({ cls: "ad-inbox__title", text: t("回复信箱") });
    head.createSpan({ cls: "ad-inbox__hint", text: items.length ? t("{n} 条在等你", { n: String(items.length) }) : t("暂时没有要回答的") });
    const scan = head.createEl("button", { cls: "ad-chip", text: t("核对一遍") });
    scan.setAttribute("type", "button");
    scan.onclick = () => this.verify();

    if (!items.length) {
      root.createDiv({ cls: "ad-inbox__empty", text: t("Agent 提问时会自动出现在这里，不用回原文找。") });
      return;
    }

    const list = root.createDiv({ cls: "ad-inbox__list" });
    for (const item of items) this.row(list, item);
    if (focused && root.contains(focused)) focused.focus?.();
  }

  row(parent, item) {
    const key = inboxKey(item);
    const ctx = resolveKernelContext(this.plugin);
    const ambient = isAmbientSession(ctx.host?.settings, item, ctx.delegation?.jobs);
    const card = parent.createDiv({ cls: `ad-inbox__card${ambient ? " is-ambient" : ""}` });
    const top = card.createDiv({ cls: "ad-inbox__top" });
    const agent = AGENTS[item.agent]?.name || item.agent || "";
    const title = cleanInboxTitle(item.title) || shortPath(item.path);
    top.createSpan({ cls: "ad-inbox__meta", text: [agent, title].filter(Boolean).join(" · ") });
    if (ambient) top.createSpan({ cls: "ad-inbox__ambient", text: t("辅助") });
    const open = top.createEl("button", { cls: "ad-inbox__link", text: t("原文") });
    open.setAttribute("type", "button");
    open.onclick = () => ctx.delegation.openReplySource(item);
    card.createDiv({ cls: "ad-inbox__question", text: item.question });

    const options = suggestOptions(item.question);
    if (options.length) {
      const chips = card.createDiv({ cls: "ad-inbox__chips" });
      for (const option of options) {
        const chip = chips.createEl("button", { cls: "ad-chip", text: option });
        chip.setAttribute("type", "button");
        chip.onclick = () => { input.value = option; input.focus(); this.drafts.set(key, option); };
      }
    }

    const input = card.createEl("textarea", { cls: "ad-inbox__input", attr: { rows: "2", placeholder: t("写下你的回答…（不着急，写别的也行）") } });
    input.value = this.drafts.get(key) || "";
    input.addEventListener("input", () => this.drafts.set(key, input.value));

    const actions = card.createDiv({ cls: "ad-inbox__actions" });
    const targetSession = resolveInboxSession(item, {
      jobs: ctx.delegation?.jobs,
      taskBindings: ctx.host?.settings?.taskBindings,
    });
    const canContinue = canContinueSession(targetSession, ctx.delegation?.jobs, { requireSid: false });
    const submit = replySubmitter(card, (value, continueSession, selectedSession) =>
      ctx.delegation.submitInboxReply(item, value, { continueSession, selectedSession }));
    const runSubmit = async (btn, continueSession) => {
      const value = input.value.trim();
      if (!value) return input.focus();
      this.drafts.set(key, input.value);
      btn.disabled = true;
      try {
        if (await submit(value, continueSession)) this.drafts.delete(key);
      } finally {
        btn.disabled = false;
      }
    };
    const keep = actions.createEl("button", { cls: canContinue ? "ad-btn ad-btn--xs ad-btn--ghost" : "ad-btn ad-btn--xs ad-btn--cta mod-cta", text: t("先记下回答") });
    keep.setAttribute("type", "button");
    keep.onclick = () => runSubmit(keep, false);
    let send = null;
    if (canContinue) {
      send = actions.createEl("button", { cls: "ad-btn ad-btn--xs ad-btn--cta mod-cta", text: t("回答并继续") });
      send.setAttribute("type", "button");
      send.onclick = () => runSubmit(send, true);
    }
    input.addEventListener("keydown", (e) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
        e.preventDefault();
        (send || keep).click();
      }
    });
  }

  paintCount(n) {
    try { this.leaf?.setViewData?.("", true); } catch { /* 标题栏计数是可选装饰 */ }
    this.containerEl?.setAttribute?.("data-count", String(n));
  }

  // 核对一遍：笔记里已经答过 / 删掉的条目从信箱里清掉。不抢焦点，也不碰正在输入的草稿。
  async verify() {
    if (this.verifying) return;
    this.verifying = true;
    try {
      const items = resolveKernelContext(this.plugin).host.settings.replyInbox || [];
      const alive = [];
      for (const item of items) {
        let text = "";
        try { text = await resolveKernelContext(this.plugin).host.readNote(item.path); } catch { alive.push(item); continue; }
        if (this.drafts.get(inboxKey(item)) || (text && stillPending(text, item))) alive.push(item);
      }
      if (alive.length !== items.length) {
        resolveKernelContext(this.plugin).host.settings.replyInbox = alive;
        await resolveKernelContext(this.plugin).host.saveSettings();
      }
      await this.render({ force: true });
    } finally {
      this.verifying = false;
    }
  }
}
