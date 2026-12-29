// CodeMirror 6 drag-and-drop bridge between sidebar sessions, outline lines, and task items.

import { Decoration, WidgetType, EditorView } from "@codemirror/view";
import { StateEffect, StateField, Prec } from "@codemirror/state";
import * as J from "../../journal/index.js";
import { setLucide } from "../icons.js";
import { AGENTS, SESSION_MIME, ITEM_MIME } from "../../constants.js";
import { isPrimaryMod } from "../../host/host-bridge.js";
import { t as tr } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export { SESSION_MIME, ITEM_MIME };

const DROP_LABEL = { child: "挂为子块", bind: "绑定", fill: "新建一项", new: "新建一项", below: "在下面新建", after: "在下面新建", merge: "合并到这一项" };
export const setDrop = StateEffect.define();
export const dropField = StateField.define({
  create: () => Decoration.none,
  update(deco, tx) {
    deco = deco.map(tx.changes);
    for (const e of tx.effects) {
      if (!e.is(setDrop)) continue;
      if (!e.value) { deco = Decoration.none; continue; }
      const line = tx.state.doc.line(e.value.line + 1);
      deco = Decoration.set([Decoration.line({ class: `ad-drop-line ad-drop-line--${e.value.kind}`, attributes: { "data-ad-drop": tr(DROP_LABEL[e.value.kind] || "") } }).range(line.from)]);
    }
    return deco;
  },
  provide: (f) => EditorView.decorations.from(f),
});

const hasType = (e, type) => !!(e.dataTransfer && [...e.dataTransfer.types].includes(type));

function dropTarget(view, e) {
  const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
  if (pos == null) return null;
  const n = view.state.doc.lineAt(pos).number - 1;
  return J.dropKind(view.state.doc.toString().split("\n"), n, isPrimaryMod(e), !!e.altKey);   // Cmd/Ctrl: new below; Alt: direct bind
}

function mergeTarget(view, e, plugin) {
  const pos = view.posAtCoords({ x: e.clientX, y: e.clientY }, false);
  if (pos == null) return null;
  const lines = view.state.doc.toString().split("\n");
  let n = view.state.doc.lineAt(pos).number - 1;
  if (!J.kwLine(lines[n])) {
    const owner = J.markOwner(lines, n);
    if (owner >= 0 && J.kwLine(lines[owner])) n = owner;
    else return null;
  }
  const src = resolveKernelContext(plugin).ui._dragItem;
  if (src && src.line === n) return null;
  return { line: n, kind: e.altKey ? "merge" : "child" };
}

export function dndHandlers(plugin) {
  let last = "";
  const show = (view, target) => {
    const key = target ? `${target.line}:${target.kind}` : "";   // ⌘ 按下 / 松开时 kind 变了，提示跟着换
    if (key === last) return;
    last = key;
    view.dispatch({ effects: setDrop.of(target) });
  };
  return Prec.highest(EditorView.domEventHandlers({
    dragover(e, view) {
      if (hasType(e, SESSION_MIME)) {
        e.preventDefault();
        e.dataTransfer.dropEffect = "link";
        show(view, dropTarget(view, e));
        return true;
      }
      if (hasType(e, ITEM_MIME)) {
        const target = mergeTarget(view, e, plugin);
        if (!target) { show(view, null); return false; }
        e.preventDefault();
        e.dataTransfer.dropEffect = "move";
        show(view, target);
        return true;
      }
      return false;
    },
    dragleave(e, view) {
      if (!hasType(e, SESSION_MIME) && !hasType(e, ITEM_MIME)) return false;
      if (e.relatedTarget && view.dom.contains(e.relatedTarget)) return false;
      show(view, null);
      return false;
    },
    drop(e, view) {
      if (hasType(e, SESSION_MIME)) {
        e.preventDefault();
        e.stopPropagation();
        const target = dropTarget(view, e);
        show(view, null);
        let data = null;
        try { data = JSON.parse(e.dataTransfer.getData(SESSION_MIME)); } catch { /* bad payload */ }
        if (data && target) resolveKernelContext(plugin).delegation.bindSessionAt(view, target.line, data, { below: isPrimaryMod(e), direct: !!e.altKey });
        else if (data) resolveKernelContext(plugin).host.notice(tr("这一行放不了会话：拖到列表项、空的列表项或空行上"));
        return true;
      }
      if (hasType(e, ITEM_MIME)) {
        const target = mergeTarget(view, e, plugin);
        show(view, null);
        if (!target) return false;
        e.preventDefault();
        e.stopPropagation();
        const item = resolveKernelContext(plugin).delegation.readItemDrag(e);
        if (item && item.line !== target.line) {
          if (target.kind === "merge") resolveKernelContext(plugin).delegation.mergeTaskLines(view, item.line, target.line, item.lineText);
          else resolveKernelContext(plugin).delegation.nestTaskLines(view, item.line, target.line, item.lineText);
        }
        return true;
      }
      return false;
    },
    // 选中一段文字拖出去：记下它从哪一行来，拖到 Agent 卡片上也能委派
    dragstart(e, view) {
      const sel = view.state.selection.main;
      if (sel.empty) return false;
      const info = view.state.field(resolveKernelContext(plugin).host.editorInfoField, false);
      const path = info && info.file && info.file.path;
      if (!path) return false;
      const n = view.state.doc.lineAt(sel.from).number - 1;
      resolveKernelContext(plugin).delegation.noteDragItem({ path, line: n, lineText: view.state.doc.line(n + 1).text });
      return false;
    },
  }));
}

// 光标所在的列表项尾巴上的小把手：单击确认后连同子块发给主力，双击或 ⌘ 单击选 Agent，拖到面板里的 Agent 卡片上也是委派
export class GripWidget extends WidgetType {
  constructor(plugin, path, line, text) {
    super();
    this.plugin = plugin;
    this.path = path;
    this.line = line;
    this.text = text;
  }
  eq(o) { return o.path === this.path && o.line === this.line && o.text === this.text; }
  toDOM() {
    const el = document.createElement("span");
    el.className = "ad-grip";
    el.setAttribute("contenteditable", "false");
    el.draggable = true;
    setLucide(el, "send");
    const main = AGENTS[resolveKernelContext(this.plugin).tracking.defaultTarget()] || AGENTS.claude;
    el.setAttribute("aria-label", tr("单击发给 {agent} · 双击或 ⌘ 单击选 Agent / 合并条目 · 拖到另一条任务上挂为子块（按住 ⌥ 合并）", { agent: main.short }));
    const item = { path: this.path, line: this.line, lineText: this.text };
    // 单击要等一下看是不是双击，免得双击时先把任务发给了主力
    let clickTimer = null;
    el.addEventListener("mousedown", (e) => e.stopPropagation());
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.detail > 1) return;
      clearTimeout(clickTimer);
      if (isPrimaryMod(e)) return resolveKernelContext(this.plugin).delegation.gripPick(item, e);
      clickTimer = setTimeout(() => resolveKernelContext(this.plugin).delegation.gripSend(item), 260);
    });
    el.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      clearTimeout(clickTimer);
      resolveKernelContext(this.plugin).delegation.gripPick(item, e);
    });
    el.addEventListener("dragstart", (e) => {
      clearTimeout(clickTimer);
      e.dataTransfer.setData(ITEM_MIME, JSON.stringify(item));
      e.dataTransfer.setData("text/plain", this.text.replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""));
      e.dataTransfer.effectAllowed = "all";
      resolveKernelContext(this.plugin).delegation.noteDragItem(item);
      e.stopPropagation();
    });
    return el;
  }
  ignoreEvent() { return true; }
}
