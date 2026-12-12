// Daily journal sort controls shared by the sidebar and both Markdown views.
import { StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { unregisteredJournalFolders } from "./project-folders.js";
import { openAddProjectFolder } from "./view-projects.js";
import { journalPath, isDailyJournalPath } from "./constants.js";
import { splitFrontMatterLines } from "./journal-policy.js";
import { refreshEffect } from "./editor-refresh.js";
import { KERNEL_EVENTS } from "./kernel/event-bus.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { t } from "./i18n.js";
import { patchAttr } from "./ui-reactive.js";

export function mountJournalSortControls(host, plugin, file = undefined) {
  const ctx = resolveKernelContext(plugin);
  const settings = () => ctx.host.settings;
  const order = host.createEl("select", {
    cls: "ad-select ad-select--xs", attr: { "aria-label": t("日记排序") },
  });
  for (const [value, title] of [
    ["status", t("默认排序（状态和对话轮数）")],
    ["newest", t("时间从新到旧")],
    ["oldest", t("时间从旧到新")],
  ]) order.createEl("option", { value, text: title });
  const group = host.createEl("button", {
    cls: "ad-btn ad-btn--xs", text: t("按项目分组"), attr: { type: "button" },
  });
  const pending = file && host.createSpan();
  let lastItems = "";
  let day;
  const refresh = () => {
    if (!pending) return;
    const days = ctx.tracking.store?.days || {};
    if (!day || journalPath(ctx.host.app, settings(), day) !== file.path)
      day = Object.keys(days).find(key => journalPath(ctx.host.app, settings(), key) === file.path);
    const items = unregisteredJournalFolders(settings(), days[day]?.list);
    const signature = JSON.stringify(items);
    if (lastItems === signature) return;
    lastItems = signature;
    pending.empty();
    if (!items.length) return;
    pending.createSpan({ cls: "ad-muted", text: t("尚未添加的项目文件夹") });
    for (const { name, cwd } of items) {
      const button = pending.createEl("button", { cls: "ad-btn ad-btn--xs", text: "+ " + name, attr: { type: "button", title: cwd } });
      button.onclick = () => openAddProjectFolder(plugin, cwd, () => {
        refresh();
        for (const view of ctx.ui.views) view.render();
      });
    }
  };
  const sync = () => {
    refresh();
    order.value = settings().journalTaskOrder || "status";
    patchAttr(group, "aria-pressed", String(settings().journalGroupByProject === true));
  };
  sync();
  const off = ctx.bus?.on(KERNEL_EVENTS.SETTINGS_CHANGED, sync);
  const apply = async () => {
    order.disabled = group.disabled = true;
    try {
      await ctx.host.saveSettings();
      await ctx.journal.organizeJournal(file);
    } catch (e) {
      ctx.host.notice(e.message);
    } finally {
      order.disabled = group.disabled = false;
    }
  };
  order.onchange = () => { settings().journalTaskOrder = order.value; return apply(); };
  group.onclick = () => {
    settings().journalGroupByProject = !settings().journalGroupByProject;
    sync();
    return apply();
  };
  const offScan = file && ctx.bus?.on(KERNEL_EVENTS.SCAN_COMPLETED, refresh);
  return () => { off?.(); offScan?.(); };
}

function firstJournalLine(lines) {
  const { start } = splitFrontMatterLines(lines);
  const content = lines.findIndex((line, index) => index >= start && line.trim());
  return content < 0 ? Math.min(start, lines.length - 1) : content;
}

class JournalSortWidget extends WidgetType {
  constructor(plugin, file) {
    super();
    this.plugin = plugin;
    this.file = file;
  }
  eq(other) { return this.file.path === other.file.path; }
  toDOM(view) {
    const host = view.dom.ownerDocument.createElement("div");
    host.className = "ad-journal-sort-controls";
    host.setAttribute("contenteditable", "false");
    this.cleanup = mountJournalSortControls(host, this.plugin, this.file);
    return host;
  }
  destroy() { this.cleanup?.(); }
  ignoreEvent() { return true; }
}

export function journalSortExtension(plugin) {
  const ctx = resolveKernelContext(plugin);
  const readFile = (state) => ctx.host.editorInfoField ? state.field(ctx.host.editorInfoField, false)?.file : null;
  const build = (state) => {
    const file = readFile(state);
    if (!isDailyJournalPath(ctx.host.app, ctx.host.settings, file?.path)) return Decoration.none;
    const lines = state.doc.toString().split("\n");
    const index = firstJournalLine(lines);
    const anchor = state.doc.line(index + 1);
    const heading = /^#\s/.test(anchor.text);
    return Decoration.set([Decoration.widget({
      widget: new JournalSortWidget(plugin, file), block: true, side: heading ? 1 : -1,
    }).range(heading ? anchor.to : anchor.from)]);
  };
  return StateField.define({
    create: build,
    update(value, tr) {
      if (tr.docChanged || readFile(tr.startState) !== readFile(tr.state) || tr.effects.some(e => e.is(refreshEffect))) return build(tr.state);
      return value;
    },
    provide: field => EditorView.decorations.from(field),
  });
}

export function renderJournalSortControls(el, plugin, context) {
  const ctx = resolveKernelContext(plugin);
  if (!isDailyJournalPath(ctx.host.app, ctx.host.settings, context?.sourcePath)) return;
  const section = context.getSectionInfo?.(el);
  if (!section) return;
  const first = firstJournalLine(section.text.split(/\r?\n/));
  if (section.lineStart > first || section.lineEnd < first || el.querySelector(".ad-journal-sort-controls")) return;
  const file = ctx.host.app.vault.getAbstractFileByPath(context.sourcePath);
  if (!file) return;
  const host = el.createDiv({ cls: "ad-journal-sort-controls" });
  const heading = el.querySelector("h1");
  if (heading) heading.after(host);
  else el.prepend(host);
  const cleanup = mountJournalSortControls(host, plugin, file);
  return () => { cleanup(); host.remove(); };
}
