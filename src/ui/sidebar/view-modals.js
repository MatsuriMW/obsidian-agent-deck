// Agent Cards management modal extracted from the sidebar view.

import { Modal } from "obsidian";
import { AGENTS } from "../../constants.js";
import { agentIcon, setLucide } from "../icons.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export class AgentCardsModal extends Modal {
  constructor(view) { super(view.app); this.view = view; this.modalEl.addClass("ad-cardmanager-dialog"); }

  onOpen() { this.render(); }

  render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("ad-modal", "ad-cardmanager");
    el.createEl("h3", { text: t("管理 Agent 卡片") });
    el.createDiv({ cls: "ad-muted", text: t("置顶的 Agent 始终在最上面，未置顶时运行中的优先。同一优先级内可拖动排序。移除不影响追踪和会话。") });
    const view = this.view;
    const { hidden, pinned } = view.agentLayout();
    const visible = view.visibleAgentIds();
    const change = async (fn) => { await view.updateAgentCards(fn); this.render(); };
    const button = (parent, label, icon, run, disabled = false) => {
      const b = parent.createEl("button", { cls: "ad-linkbtn", attr: { "aria-label": label, title: label } });
      setLucide(b, icon);
      b.disabled = disabled;
      b.onclick = run;
    };
    const list = el.createDiv({ cls: "ad-cardmanager__list" });
    if (!visible.length) list.createDiv({ cls: "ad-muted", text: t("还没有 Agent 卡片，点「管理」添加。") });
    for (const id of visible) {
      const row = list.createDiv({ cls: "ad-cardmanager__row", attr: { "data-agent": id } });
      agentIcon(row.createSpan({ cls: "ad-glyph" }), id);
      row.createSpan({ cls: "ad-cardmanager__name", text: AGENTS[id].name });
      const group = visible.filter((x) => view.agentPriority(x) === view.agentPriority(id));
      const i = group.indexOf(id);
      button(row, t("上移"), "arrow-up", async () => { await view.moveAgentCard(id, group[i - 1]); this.render(); }, i === 0);
      button(row, t("下移"), "arrow-down", async () => { await view.moveAgentCard(id, group[i + 1], true); this.render(); }, i === group.length - 1);
      button(row, pinned.includes(id) ? t("取消置顶") : t("置顶卡片"), pinned.includes(id) ? "pin-off" : "pin", () => change((layout) => { layout.pinned = pinned.includes(id) ? layout.pinned.filter((x) => x !== id) : [...layout.pinned, id]; }));
      button(row, t("从侧边栏移除"), "minus", () => change((layout) => { layout.hidden.push(id); }));
    }
    el.createEl("h4", { text: t("添加卡片") });
    const addable = hidden.filter((id) => resolveKernelContext(view.plugin).tracking.agentEnabled(id));
    if (!addable.length) el.createDiv({ cls: "ad-muted", text: t("所有可用的 Agent 都已添加。") });
    for (const id of addable) {
      const row = el.createDiv({ cls: "ad-cardmanager__row", attr: { "data-agent": id } });
      agentIcon(row.createSpan({ cls: "ad-glyph" }), id);
      row.createSpan({ cls: "ad-cardmanager__name", text: AGENTS[id].name });
      const add = row.createEl("button", { cls: "ad-linkbtn", text: t("添加到侧边栏") });
      add.onclick = () => change((layout) => { layout.hidden = layout.hidden.filter((x) => x !== id); });
    }
    const foot = el.createDiv({ cls: "ad-modalfoot" });
    const settings = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("Agent 设置"), attr: { type: "button" } });
    settings.onclick = () => { this.close(); resolveKernelContext(view.plugin).ui.openSettings("record"); };
    foot.createEl("button", { cls: "ad-btn ad-btn--cta", text: t("完成"), attr: { type: "button" } }).onclick = () => this.close();
  }

  onClose() { this.contentEl.empty(); }
}
