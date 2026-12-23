// Daily journal sort controls shared by the sidebar and both Markdown views.
import { Menu } from "obsidian";
import { StateField } from "@codemirror/state";
import { Decoration, EditorView, WidgetType } from "@codemirror/view";
import { unregisteredJournalFolders } from "../../project-folders.js";
import { openAddProjectFolder } from "../modals/project-folder-modal.js";
import { journalPath, isDailyJournalPath } from "../../constants.js";
import { splitFrontMatterLines } from "../../journal-policy.js";
import { LAYOUT_MARKER_EXACT_RE } from "../../core/outline.js";
import { setLucide } from "../icons.js";
import { refreshEffect } from "./editor-refresh.js";
import { KERNEL_EVENTS } from "../../kernel/event-bus.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { t } from "../../i18n.js";
import { patchAttr } from "../../core/ui-reactive.js";

const ORDER_OPTIONS = [
  { value: "status", label: () => t("排序: 按状态排序"), menuLabel: () => t("默认排序（状态和对话轮数）") },
  { value: "newest", label: () => t("排序: 时间倒序"), menuLabel: () => t("时间从新到旧") },
  { value: "oldest", label: () => t("排序: 时间正序"), menuLabel: () => t("时间从旧到新") },
];

export function mountJournalSortControls(host, plugin, file = undefined, { compact = false } = {}) {
  const ctx = resolveKernelContext(plugin);
  const settings = () => ctx.host.settings;
  const order = host.createEl("button", {
    cls: "ad-btn ad-btn--xs ad-journal-sort__order",
    attr: {
      type: "button",
      "aria-label": t("日记排序"),
      "aria-haspopup": "menu",
      title: t("日记默认排序（更改后自动保存并沿用）"),
    },
  });
  setLucide(order.createSpan({ cls: "ad-journal-bar__ico" }), "arrow-up-down");
  const orderLabel = order.createSpan({ cls: "ad-journal-sort__label" });
  setLucide(order.createSpan({ cls: "ad-journal-sort__chev" }), "chevron-down");
  const group = host.createEl("button", {
    cls: "ad-btn ad-btn--xs ad-journal-sort__group",
    attr: {
      type: "button",
      "aria-label": t("按项目分组"),
      title: t("按项目分组（更改后自动保存并沿用）"),
    },
  });
  setLucide(group.createSpan({ cls: "ad-journal-bar__ico" }), "folder-tree");
  group.createSpan({ cls: "ad-journal-sort__label", text: compact ? t("按项目") : t("按项目分组") });
  const pending = file && host.createSpan({ cls: "ad-journal-sort__pending" });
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
    pending.createSpan({ cls: "ad-muted ad-journal-sort__pending-label", text: t("尚未添加的项目文件夹") });
    for (const { name, cwd } of items) {
      const button = pending.createEl("button", { cls: "ad-btn ad-btn--xs ad-journal-sort__add", text: "+ " + name, attr: { type: "button", title: cwd } });
      button.onclick = () => openAddProjectFolder(plugin, cwd, refresh);
    }
  };
  const sync = () => {
    refresh();
    const currentOrder = settings().journalTaskOrder || "status";
    const opt = ORDER_OPTIONS.find((item) => item.value === currentOrder) || ORDER_OPTIONS[0];
    orderLabel.textContent = opt.label();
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
  order.onclick = (event) => {
    event?.stopPropagation?.();
    const menu = new Menu();
    menu.setUseNativeMenu?.(false);
    const current = settings().journalTaskOrder || "status";
    for (const opt of ORDER_OPTIONS) {
      menu.addItem((item) => {
        item.setTitle(opt.menuLabel());
        item.setChecked?.(current === opt.value);
        item.onClick(() => {
          if ((settings().journalTaskOrder || "status") === opt.value) return;
          settings().journalTaskOrder = opt.value;
          sync();
          return apply();
        });
      });
    }
    const rect = order.getBoundingClientRect?.();
    if (rect && typeof menu.showAtPosition === "function") menu.showAtPosition({ x: rect.left, y: rect.bottom + 4 });
    else menu.showAtMouseEvent?.(event);
  };
  group.onclick = () => {
    settings().journalGroupByProject = !settings().journalGroupByProject;
    sync();
    return apply();
  };
  const offScan = file && ctx.bus?.on(KERNEL_EVENTS.SCAN_COMPLETED, refresh);
  return () => { off?.(); offScan?.(); };
}

export function firstJournalLine(lines) {
  const { start } = splitFrontMatterLines(lines);
  let commentMode = "";
  for (let index = start; index < lines.length; index++) {
    const trimmed = String(lines[index] || "").trim();
    if (commentMode === "html") {
      const end = trimmed.indexOf("-->");
      if (end < 0) continue;
      commentMode = "";
      if (!trimmed.slice(end + 3).trim()) continue;
      return index;
    }
    if (commentMode === "obsidian") {
      const end = trimmed.indexOf("%%");
      if (end < 0) continue;
      commentMode = "";
      if (!trimmed.slice(end + 2).trim()) continue;
      return index;
    }
    if (!trimmed || LAYOUT_MARKER_EXACT_RE.test(trimmed)) continue;
    if (trimmed.startsWith("<!--")) {
      const end = trimmed.indexOf("-->", 4);
      if (end < 0) {
        commentMode = "html";
        continue;
      }
      if (!trimmed.slice(end + 3).trim()) continue;
      return index;
    }
    if (trimmed.startsWith("%%")) {
      const end = trimmed.indexOf("%%", 2);
      if (end < 0) {
        commentMode = "obsidian";
        continue;
      }
      if (!trimmed.slice(end + 2).trim()) continue;
      return index;
    }
    return index;
  }
  return -1;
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
    const path = file?.path || "";
    const enabled = ctx.host.settings?.journalTopSortControls !== false;
    if (!enabled || !isDailyJournalPath(ctx.host.app, ctx.host.settings, path)) {
      return { path, enabled, deco: Decoration.none };
    }
    const lines = state.doc.toString().split("\n");
    const index = firstJournalLine(lines);
    if (index < 0) {
      return {
        path,
        enabled,
        deco: Decoration.set([Decoration.widget({
          widget: new JournalSortWidget(plugin, file), block: true, side: 1,
        }).range(state.doc.length)]),
      };
    }
    const anchor = state.doc.line(index + 1);
    const heading = /^#\s/.test(anchor.text);
    return {
      path,
      enabled,
      deco: Decoration.set([Decoration.widget({
        widget: new JournalSortWidget(plugin, file), block: true, side: heading ? 1 : -1,
      }).range(heading ? anchor.to : anchor.from)]),
    };
  };
  return StateField.define({
    create: build,
    update(value, tr) {
      const nextPath = readFile(tr.state)?.path || "";
      const nextEnabled = ctx.host.settings?.journalTopSortControls !== false;
      if (tr.docChanged || value.path !== nextPath || value.enabled !== nextEnabled || tr.effects.some(e => e.is(refreshEffect))) {
        return build(tr.state);
      }
      return value;
    },
    provide: field => EditorView.decorations.from(field, v => v.deco),
  });
}

export function renderJournalSortControls(el, plugin, context) {
  const ctx = resolveKernelContext(plugin);
  if (ctx.host.settings?.journalTopSortControls === false) return;
  if (!isDailyJournalPath(ctx.host.app, ctx.host.settings, context?.sourcePath)) return;
  const section = context.getSectionInfo?.(el);
  if (!section) return;
  const lines = section.text.split(/\r?\n/);
  const visible = firstJournalLine(lines);
  const first = visible < 0 ? Math.min(splitFrontMatterLines(lines).start, lines.length - 1) : visible;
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
