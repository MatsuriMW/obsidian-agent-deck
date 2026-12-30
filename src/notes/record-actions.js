// AI record pin, copy, delete, link-open, 4-view switcher, export menu, and row context menu helpers.
import { Menu } from "obsidian";
import { AGENT_ORDER } from "../constants.js";
import { openExternal, openLocalPath, writeClipboard } from "../host/host-bridge.js";
import { detectEol, normalizeEol } from "../infra/platform.js";
import { setLucide } from "../ui/icons.js";
import { blockSessionMap } from "../journal/ai-records.js";
import { parentTimelineLine as findParentTimelineLine, recordCopyText, recordDeleteRange } from "../ui/record-views/record-menu.js";
import * as J from "../journal/index.js";
import { t } from "../i18n.js";
import {
  copyTaskJson,
  copyTaskMarkdown,
  copyTaskMarkdownTable,
  copyTaskPlainText,
  exportTaskToCsv,
  exportTaskToHtml,
  exportTaskToJson,
  exportTaskToMarkdown,
  exportTaskToPdf,
  saveTaskAsFile,
} from "../ui/record-views/task-export.js";
import { canDelegateDrop } from "../agent-registry.js";
import { updateNote } from "./updates.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export async function toggleRecordPin(plugin, path, lineIndex, { editor = null } = {}) {
  if (!path || !Number.isInteger(lineIndex) || lineIndex < 0) return false;
  let nowPinned = false;
  if (editor?.cm?.state?.doc && lineIndex < editor.cm.state.doc.lines) {
    const lineObj = editor.cm.state.doc.line(lineIndex + 1);
    const next = J.togglePinMarker(lineObj.text);
    nowPinned = J.hasPinMarker(next);
    if (next !== lineObj.text) {
      editor.cm.dispatch({ changes: { from: lineObj.from, to: lineObj.to, insert: next } });
    }
    resolveKernelContext(plugin).host.notice(nowPinned ? t("已 Pin 关键记录") : t("已取消 Pin"), 3000);
    return nowPinned;
  }
  await updateNote(plugin, path, (text) => {
    const eol = detectEol(text);
    const lines = normalizeEol(text).split("\n");
    if (lineIndex >= lines.length) return text;
    const next = J.togglePinMarker(lines[lineIndex]);
    nowPinned = J.hasPinMarker(next);
    lines[lineIndex] = next;
    return lines.join(eol);
  });
  resolveKernelContext(plugin).host.notice(nowPinned ? t("已 Pin 关键记录") : t("已取消 Pin"), 3000);
  return nowPinned;
}

export function parentTimelineLine(lines, line) {
  return findParentTimelineLine(lines, line);
}

export function recordSessionAt(plugin, lines, parentLine) {
  const bid = J.blockIdOf(lines[parentLine] || "");
  if (!bid) return null;
  const sids = blockSessionMap(plugin).get(bid);
  if (!sids || !sids.size) return null;
  return [...sids]
    .map((sid) => resolveKernelContext(plugin).tracking.usage.meta.get(sid))
    .filter(Boolean)
    .sort((a, b) => (b.lastAt || 0) - (a.lastAt || 0))[0] || null;
}

export async function copyRecordLine(plugin, line, mode = "all") {
  const out = recordCopyText(line, mode);
  const copied = writeClipboard(out, { app: resolveKernelContext(plugin).host.app });
  resolveKernelContext(plugin).host.notice(copied ? t("已复制这一轮记录") : t("复制失败，请手动选择文本"), 3000);
}

export function deleteRecordBlock(plugin, editor, line) {
  const lines = editor.getValue().split("\n");
  const range = recordDeleteRange(lines, line);
  if (!range) return false;
  editor.replaceRange("", range.from, range.to);
  resolveKernelContext(plugin).host.notice(t("已删除这一轮记录"), 3000);
  return true;
}

export function setRecordViewIcon(el, viewMode) {
  const icons = { outline: "list-tree", table: "table", cards: "layout-grid", timeline: "history" };
  setLucide(el, icons[viewMode] || "list-tree");
}

export function populateRecordExportMenu(plugin, sub, { path = "", line = 0, viewMode = "outline" } = {}) {
  const viewLabels = {
    outline: t("大纲"),
    table: t("表格"),
    cards: t("卡片"),
    timeline: t("时间线"),
  };
  const activeViewLabel = viewLabels[viewMode] || viewLabels.outline;
  sub.addItem((si) => si
    .setTitle(t("导出为 PDF（{view}）", { view: activeViewLabel }))
    .setIcon("file-text")
    .onClick(() => exportTaskToPdf(plugin, path, line, { viewMode })));
  sub.addItem((si) => si
    .setTitle(t("导出为 HTML（{view}）", { view: activeViewLabel }))
    .setIcon("globe")
    .onClick(() => exportTaskToHtml(plugin, path, line, { viewMode })));
  sub.addItem((si) => si
    .setTitle(t("导出为 Markdown (.md)"))
    .setIcon("file-code")
    .onClick(() => exportTaskToMarkdown(plugin, path, line)));
  sub.addItem((si) => si
    .setTitle(t("导出为 JSON (.json)"))
    .setIcon("braces")
    .onClick(() => exportTaskToJson(plugin, path, line, { viewMode })));
  sub.addItem((si) => si
    .setTitle(t("导出为 CSV (.csv)"))
    .setIcon("table")
    .onClick(() => exportTaskToCsv(plugin, path, line)));

  sub.addSeparator();
  sub.addItem((si) => si
    .setTitle(t("复制为 Markdown"))
    .setIcon("clipboard-copy")
    .onClick(() => copyTaskMarkdown(plugin, path, line)));
  sub.addItem((si) => si
    .setTitle(t("复制为 Markdown 表格"))
    .setIcon("table")
    .onClick(() => copyTaskMarkdownTable(plugin, path, line)));
  sub.addItem((si) => si
    .setTitle(t("复制为纯文本"))
    .setIcon("align-left")
    .onClick(() => copyTaskPlainText(plugin, path, line)));
  sub.addItem((si) => si
    .setTitle(t("复制为 JSON"))
    .setIcon("copy")
    .onClick(() => copyTaskJson(plugin, path, line, { viewMode })));

  sub.addSeparator();
  sub.addItem((si) => si
    .setTitle(t("另存为并移出原文…"))
    .setIcon("folder-output")
    .onClick(() => saveTaskAsFile(plugin, path, line)));
}

export function openRecordViewMenu(plugin, event, { path = "", line = 0, viewMode = "outline", onSelect } = {}) {
  const menu = new Menu();
  const views = [
    ["outline", t("大纲"), "list-tree"],
    ["table", t("表格"), "table"],
    ["cards", t("卡片"), "layout-grid"],
    ["timeline", t("时间线"), "history"],
  ];
  for (const [id, label, icon] of views) {
    menu.addItem((mi) => {
      mi.setTitle(label).setIcon(icon).setChecked(viewMode === id).onClick(() => onSelect?.(id));
    });
  }
  if (path) {
    menu.addSeparator();
    const opts = { path, line, viewMode };
    menu.addItem((mi) => {
      mi.setTitle(t("导出")).setIcon("download");
      if (typeof mi.setSubmenu === "function") {
        resolveKernelContext(plugin).delegation.populateRecordExportMenu(mi.setSubmenu(), opts);
      } else {
        mi.onClick(() => {
          const sub = new Menu();
          resolveKernelContext(plugin).delegation.populateRecordExportMenu(sub, opts);
          if (event) sub.showAtMouseEvent(event);
        });
      }
    });
  }
  if (event) menu.showAtMouseEvent(event);
  return menu;
}

export function openRecordLink(plugin, href, sourcePath = "") {
  if (!href) return;
  if (href.startsWith("/") || /^[a-z]:[\\/]/i.test(href)) {
    openLocalPath(href, { app: resolveKernelContext(plugin).host.app });
    return;
  }
  if (/^[a-z][a-z0-9+.-]*:/i.test(href)) {
    openExternal(href, { app: resolveKernelContext(plugin).host.app });
    return;
  }
  let target = href;
  try { target = decodeURI(href); } catch { /* keep raw href */ }
  resolveKernelContext(plugin).host.app.workspace.openLinkText(target, sourcePath || "", false);
}

// 四视图（表格 / 卡片 / 时间线）和阅读视图的行右键菜单：Pin 与委派都收在这里。
export async function recordRowMenu(plugin, event, { path, line } = {}) {
  if (!path || !Number.isInteger(line) || line < 0) return null;
  let text;
  try { text = await resolveKernelContext(plugin).host.readNote(path); } catch { return null; }
  const lines = text.split("\n");
  const raw = lines[line];
  if (raw === undefined) return null;
  const menu = new Menu();
  if (J.CONTEXT_RECORD_RE.test(raw)) {
    const pinned = J.hasPinMarker(raw);
    menu.addItem((item) => item
      .setTitle(pinned ? t("取消 Pin（恢复常规折叠）") : t("Pin 为关键记录（折叠不隐藏 · Dreaming 优先）"))
      .onClick(() => resolveKernelContext(plugin).delegation.toggleRecordPin(path, line)));
    menu.addSeparator();
  }
  resolveKernelContext(plugin).delegation.addDelegateMenuItems(menu, path, line, null, { lines });
  menu.showAtMouseEvent(event);
  return menu;
}

export function delegateModelLabel(plugin, id = "") {
  const model = resolveKernelContext(plugin).tracking.modelById(id);
  if (!model) return id || t("客户端模型");
  return model.value === "" ? t("CLI 默认") : model.name;
}

// 二级菜单里列哪些模型：只看已启用、能委派的 Agent 的启用模型。
export function recordMenuModels(plugin) {
  const out = [];
  for (const agent of AGENT_ORDER) {
    if (!resolveKernelContext(plugin).tracking.agentEnabled(agent) || !canDelegateDrop(agent)) continue;
    for (const model of resolveKernelContext(plugin).tracking.modelsFor(agent)) if (resolveKernelContext(plugin).tracking.modelEnabled(model.id)) out.push({ agent, model });
  }
  return out;
}

export function delegateViewRow(plugin, path, line, agent = "", model = "") {
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(path);
  if (!file) return resolveKernelContext(plugin).host.notice(t("找不到这篇笔记"));
  return resolveKernelContext(plugin).host.readNote(path).then((text) => {
    const lines = text.split(/\r?\n/);
    if (!(line >= 0 && line < lines.length)) return undefined;
    return resolveKernelContext(plugin).delegation.delegateDrop(agent || resolveKernelContext(plugin).tracking.defaultTarget(), { path, line, lineText: lines[line] }, null, { model });
  });
}
