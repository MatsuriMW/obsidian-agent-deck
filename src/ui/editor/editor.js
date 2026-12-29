// Agent Deck — the delegate button that lives on the task line.
//
// A CodeMirror widget at the end of a bound/delegated line. While a delegation is
// running the button itself becomes the progress surface: a liquid fill plus an
// elapsed clock and a cancel control. Bound sessions get a compact status pill.
//
// Drag and drop between the note and the panel also lives here:
//   · a session card dropped on a line binds it (🔗 child) or starts a new item there;
//     the target line is highlighted while dragging, with what will happen;
//   · the paragraph under the cursor gets a small arrow: click sends it (a list item goes
//     with its children, a plain paragraph goes alone) to the primary agent after a confirm,
//     double-click or ⌘-click picks the agent, drag it onto an agent card to delegate.

import { Decoration, ViewPlugin, EditorView } from "@codemirror/view";
import { RangeSetBuilder } from "@codemirror/state";
import { refreshEffect, dispatchRefresh } from "./editor-refresh.js";
import * as J from "../../journal/index.js";
import { hasCrossDayRefMarker } from "../../core/outline.js";
import { aiRecordDisplayExtension } from "../record-views/record-display.js";
import { matchRobotMark } from "../record-views/record-icons.js";
import { taskBoardExtension } from "../fractal-board/fractal-board.js";
import { activeJob, agentDropMeta } from "../../delegation/workflow.js";
import { ANSWER_RE, QUESTION_RE, latestWrittenAnswer, openQuestionAtLine } from "../../notes/thread-replies.js";
import { owningSessionTask } from "../../delegation/payload.js";
import { isPrimaryMod } from "../../host/host-bridge.js";
import { RESULT_LINE_RE, SUB_LINE_RE } from "../../tracking/external-state.js";
import {
  SESSION_MIME,
  ITEM_MIME,
  setDrop,
  dropField,
  dndHandlers,
  GripWidget,
} from "./editor-drag-bridge.js";
import {
  idlePillMetaText,
  PillWidget,
  SendAnswerWidget,
  ReplyQuestionWidget,
  FollowUpWidget,
  LineProgressWidget,
} from "./editor-widgets.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export { SESSION_MIME, ITEM_MIME, setDrop, dropField, refreshEffect, dispatchRefresh, idlePillMetaText };

function saidHandlers(plugin) {
  return EditorView.domEventHandlers({
    dblclick(ev, view) {
      const lineEl = ev.target && ev.target.closest && ev.target.closest(".cm-line.ad-said");
      if (!lineEl) return false;
      const doc = view.state.doc;
      const n = doc.lineAt(view.posAtDOM(lineEl)).number;
      const own = J.width(doc.line(n).text);
      for (let i = n - 1; i >= Math.max(1, n - 30); i--) {
        const lineText = doc.line(i).text;
        const w = J.width(lineText);
        const k = w === own ? J.parseLink(lineText) : null;
        if (k && k.sid) {
          ev.preventDefault();
          resolveKernelContext(plugin).delegation.openSession(k.agent || "claude", k.sid);
          return true;
        }
        if (w < own && lineText.trim()) break;
      }
      return false;
    },
  });
}

export function buildDecorations(view, plugin, {
  BuilderClass = RangeSetBuilder,
  DecorationClass = Decoration,
  GripClass = GripWidget,
  PillClass = PillWidget,
  AnswerSendClass = SendAnswerWidget,
  QuestionReplyClass = ReplyQuestionWidget,
  FollowUpClass = FollowUpWidget,
} = {}) {
  const builder = new BuilderClass();
  const info = view.state.field(resolveKernelContext(plugin).host.editorInfoField, false);
  const path = info && info.file && info.file.path;
  if (!path || !resolveKernelContext(plugin).host.settings.showEditorPills) return builder.finish();
  const doc = view.state.doc;
  const map = resolveKernelContext(plugin).delegation.lineMap(path, doc);
  const seen = new Set();
  const sel = view.state.selection.main;
  // 委派箭头只放在最近用过的那个编辑器的光标行上：点到侧栏面板里再回来，它还在
  const cursorLine = resolveKernelContext(plugin).ui._lastEditor === view && sel.empty ? doc.lineAt(sel.head).number - 1 : -1;
  for (const { from, to } of view.visibleRanges) {
    let pos = from;
    while (pos <= to) {
      const line = doc.lineAt(pos);
      const n = line.number - 1;
      if (!seen.has(n)) {
        seen.add(n);
        const text = line.text;
        const continued = map.progressByRef?.get(n);
        if (continued) {
          const info = line.length < 2000 && resolveKernelContext(plugin).tracking.lineProgressInfo
            ? resolveKernelContext(plugin).tracking.lineProgressInfo(text, map.lines, n, continued, continued.job || null)
            : null;
          if (info) builder.add(line.to, line.to, DecorationClass.widget({
            widget: new LineProgressWidget(plugin, path, n, info), side: 6, block: false,
          }));
          if (line.to >= to) break;
          pos = line.to + 1;
          continue;
        }
        const job = resolveKernelContext(plugin).delegation.jobAtLine(path, n, text);
        const session = map.sessionByParent.get(n) || null;
        // 螺旋日程已接管进度显示时，行尾不重复画 pill。
        if ((session || job?.sessionId) && resolveKernelContext(plugin).delegation.nautilusOwnsLine(text, session || { sid: job.sessionId }, job?.destination !== "background")) { if (line.to >= to) break; pos = line.to + 1; continue; }
        let state = null;
        if (job && ["starting", "running"].includes(job.state)) state = { kind: job.state === "starting" ? "starting" : "running", job };
        else if (job && job.state === "needs-approval") state = { kind: "needs-approval", job, session };
        else if (job && job.state === "done") state = { kind: "done", job, session };
        else if (job && job.state === "error") state = { kind: "error", job, session };
        else if (job && job.state === "cancelled") state = null;
        else if (session) {
          const st = session.state || "idle";
          if (st === "run") state = { kind: "running", job, session };
          else if (st === "needs-approval") state = { kind: "needs-approval", job, session };
          else if (st === "wait" || st === "quiet" || st === "queued") state = { kind: "waiting", job, session };
          else if (st === "error" || st === "limit") state = { kind: "error", job, session };
          else state = { kind: "bound", job, session };
        }
        // A finished task keeps no status pill: 「正在执行」「等你」 under a line
        // that is already marked DONE is only noise.
        const isBgDone = Boolean(job?.destination === "background" && state?.kind === "done");
        if (isBgDone) state = null;
        if (state) {
          state.hasAgentMark = Boolean(matchRobotMark(text));
          state.linePaused = J.isPausedLine(text);
        }
        const prog = line.length < 2000 && resolveKernelContext(plugin).tracking.lineProgressInfo ? resolveKernelContext(plugin).tracking.lineProgressInfo(text, map.lines, n, session, job) : null;
        if (!prog && typeof DecorationClass.line === "function" && (RESULT_LINE_RE.test(text) || SUB_LINE_RE.test(text))) {
          builder.add(line.from, line.from, DecorationClass.line({ class: "ad-said" }));
        }
        const isBgJob = state?.job?.destination === "background";
        if (!prog && state && !J.isDoneLine(text) && !isBgJob) {
          const widget = new PillClass(plugin, path, n, state);
          builder.add(line.to, line.to, DecorationClass.widget({ widget, side: 1, block: false }));
        }
        let showAnswerSend = false;
        const delegation = resolveKernelContext(plugin).delegation;
        if (
          Array.isArray(map?.lines)
          && ANSWER_RE.test(text)
          && typeof delegation?.sessionsAtTask === "function"
          && typeof delegation?.canContinueSession === "function"
        ) {
          const owned = owningSessionTask(plugin, path, map.lines, n);
          if (owned?.sessions?.length) {
            const continuable = owned.sessions.filter((s) => delegation.canContinueSession(s));
            if (continuable.length && continuable.every((s) => !activeJob(s))) {
              const written = latestWrittenAnswer(map.lines, owned.block);
              if (written && written.question && written.line === n && !written.hasResultAfter) {
                showAnswerSend = true;
              }
            }
          }
        }
        if (showAnswerSend) {
          builder.add(line.to, line.to, DecorationClass.widget({ widget: new AnswerSendClass(plugin, path, n), side: 1, block: false }));
        }
        let showQuestionReply = false;
        if (
          !showAnswerSend
          && Array.isArray(map?.lines)
          && QUESTION_RE.test(text)
          && typeof delegation?.sessionsAtTask === "function"
        ) {
          const ownedQ = owningSessionTask(plugin, path, map.lines, n, { includeRecords: true });
          if (ownedQ?.sessions?.length && !J.isDoneLine(map.lines[ownedQ.block.start]) && openQuestionAtLine(map.lines, ownedQ.block, n)) {
            showQuestionReply = true;
          }
        }
        if (showQuestionReply) {
          builder.add(line.to, line.to, DecorationClass.widget({ widget: new QuestionReplyClass(plugin, path, n), side: 1, block: false }));
        }
        let showFollowUp = false;
        const followTarget = session || (job?.sessionId ? { ...job, sid: job.sessionId } : null);
        if (
          n === cursorLine
          && !showAnswerSend
          && !showQuestionReply
          && isBgDone
          && !J.isDoneLine(text)
          && followTarget
          && typeof delegation?.canContinueSession === "function"
          && delegation.canContinueSession(followTarget)
        ) {
          showFollowUp = true;
          builder.add(line.to, line.to, DecorationClass.widget({
            widget: new FollowUpClass(plugin, path, n, followTarget, job?.name || session?.title || ""),
            side: 1,
            block: false,
          }));
        }
        // 光标所在的段落都出委派箭头：任务行、AI 记录行（💬 / ⏱ / 🔗 回传日志）、普通段落一视同仁，
        // 顶层的 AI 记录父行也照给。RangeSetBuilder 要求按 from/side 递增加入：行尾小图标与折叠/视图切换按钮（side 1..4）
        // 紧跟标题文字同行显示，全宽进度条或后台进度块置于最后（side: 6）单独换落下一行，避免把标题小箭头挤到下一行。
        if (n === cursorLine && !showAnswerSend && !showQuestionReply && !showFollowUp && resolveKernelContext(plugin).host.settings.dragGrip !== false && isGripEligibleLine(text)) {
          builder.add(line.to, line.to, DecorationClass.widget({ widget: new GripClass(plugin, path, n, text), side: 1, block: false }));
        }
        if (prog) {
          builder.add(line.to, line.to, DecorationClass.widget({ widget: new LineProgressWidget(plugin, path, n, prog), side: 6, block: false }));
        } else if (state && !J.isDoneLine(text) && isBgJob) {
          const widget = new PillClass(plugin, path, n, state);
          builder.add(line.to, line.to, DecorationClass.widget({ widget, side: 6, block: false }));
        }
      }
      if (line.to >= to) break;
      pos = line.to + 1;
    }
  }
  return builder.finish();
}

const SIMPLE_BULLET_RE = /^\s*(?:[-*+]|\d+[.)])\s/;

function cursorLineOf(view, plugin) {
  const sel = view.state.selection.main;
  return resolveKernelContext(plugin).ui._lastEditor === view && sel.empty ? view.state.doc.lineAt(sel.head).number - 1 : -1;
}

export function isGripEligibleLine(text) {
  const s = String(text || "");
  if (!s.trim() || /^\s*<!--/.test(s) || hasCrossDayRefMarker(s)) return false;
  if (/^\s*#{1,6}\s/.test(s)) return false;
  if (/^\s*(?:`{3,}|~{3,})/.test(s)) return false;
  if (/^\s*(?:(?:-\s*){3,}|(?:\*\s*){3,}|(?:_\s*){3,}|===+)\s*$/.test(s)) return false;
  if (/^\s*>\s*\[!/.test(s)) return false;
  if (/^\s*\|/.test(s)) return false;
  return true;
}

function lineHasGripTarget(doc, lineZero) {
  if (lineZero < 0 || lineZero >= doc.lines) return false;
  return isGripEligibleLine(doc.line(lineZero + 1).text);
}

export function createEditorExtension(plugin) {
  const pluginClass = class {
    constructor(view) {
      if (view.hasFocus) resolveKernelContext(plugin).ui._lastEditor = view;
      this._cursorLine = cursorLineOf(view, plugin);
      this.decorations = buildDecorations(view, plugin);
    }
    update(update) {
      if (update.focusChanged && update.view.hasFocus && resolveKernelContext(plugin).ui._lastEditor !== update.view) {
        const prev = resolveKernelContext(plugin).ui._lastEditor;
        resolveKernelContext(plugin).ui._lastEditor = update.view;
        if (prev && prev !== update.view) { try { prev.dispatch({ effects: refreshEffect.of(null) }); } catch { /* closed */ } }
      }
      const refresh = update.transactions.some((tr) => tr.effects.some((e) => e.is(refreshEffect)));
      if (update.docChanged || update.viewportChanged || update.focusChanged || refresh) {
        this._cursorLine = cursorLineOf(update.view, plugin);
        this.decorations = buildDecorations(update.view, plugin);
        return;
      }
      if (update.selectionSet) {
        const nextLine = cursorLineOf(update.view, plugin);
        const prevLine = this._cursorLine;
        this._cursorLine = nextLine;
        if (nextLine === prevLine || resolveKernelContext(plugin).host.settings.dragGrip === false) return;
        const doc = update.view.state.doc;
        if (!lineHasGripTarget(doc, prevLine) && !lineHasGripTarget(doc, nextLine)) return;
        this.decorations = buildDecorations(update.view, plugin);
      }
    }
  };
  if (typeof resolveKernelContext(plugin).host?.register === "function" && !resolveKernelContext(plugin).ui._listDragBridgeInstalled) {
    resolveKernelContext(plugin).ui._listDragBridgeInstalled = true;
    const off = installListDragBridge(plugin);
    if (typeof off === "function") resolveKernelContext(plugin).host.register(() => {
      off();
      resolveKernelContext(plugin).ui._listDragBridgeInstalled = false;
    });
  }
  return [ViewPlugin.fromClass(pluginClass, { decorations: (v) => v.decorations }), dropField, dndHandlers(plugin), saidHandlers(plugin), aiRecordDisplayExtension(plugin, refreshEffect), taskBoardExtension(plugin, refreshEffect)];
}

export function resolveListItemFromElement(lineEl, plugin, findView = EditorView.findFromDOM) {
  if (!lineEl) return null;
  const cmEl = lineEl.closest?.(".cm-editor");
  const view = cmEl ? findView?.(cmEl) : null;
  if (!view?.state?.doc || typeof view.posAtDOM !== "function") return null;
  const info = view.state.field?.(resolveKernelContext(plugin).host.editorInfoField, false);
  const path = info?.file?.path;
  if (!path) return null;
  let pos = null;
  try { pos = view.posAtDOM(lineEl, 0); } catch { pos = null; }
  if (pos == null) return null;
  const docLine = view.state.doc.lineAt(pos);
  if (!docLine || !SIMPLE_BULLET_RE.test(docLine.text)) return null;
  return { path, line: docLine.number - 1, lineText: docLine.text, view };
}

// 列表块直接拖到侧栏 Agents 看板：
// 1. 装了 bullet 插件时，它用 mousedown/mousemove/mouseup 接管了列表符号拖拽并给 body 加 .bullet-plugin-dragging；
// 2. 未装 bullet 插件时，直接从原生 .cm-formatting-list / .list-bullet 拖出编辑器进入 .ad-view。
export function installListDragBridge(plugin, {
  doc = globalThis.document,
  win = globalThis.window,
  resolveDropMeta = (id, metaKey) => agentDropMeta(plugin, id, metaKey),
  findView = EditorView.findFromDOM,
} = {}) {
  if (!doc?.addEventListener || resolveKernelContext(plugin).host.isMobile) return () => {};
  let candidate = null;
  let active = null;
  let hoveredCard = null;
  let hoveredMetaKey = null;
  let lastPoint = null;
  let syncingBullet = false;

  const restoreCard = (el) => {
    if (!el) return;
    el.classList?.remove?.("is-drop", "is-cli", "is-drop-blocked");
    if (el.dataset && Object.prototype.hasOwnProperty.call(el.dataset, "adPrevHint")) {
      el.setAttribute?.("data-drop-hint", el.dataset.adPrevHint);
      delete el.dataset.adPrevHint;
    }
  };

  const dropMetaFor = (card, metaKey) => {
    const id = card.dataset?.agent || "";
    return resolveDropMeta
      ? resolveDropMeta(id, metaKey)
      : { delegable: !card.classList?.contains?.("is-no-drop"), cli: false, hint: "" };
  };

  const isBindableSessionCard = (card) => Boolean(
    card?.dataset?.sid && card.dataset.pending !== "1" && !card.classList?.contains?.("is-no-drop"),
  );

  const flushPendingViews = () => {
    if (doc.body?.classList?.contains?.("ad-dragging-item")) return;
    for (const v of resolveKernelContext(plugin).ui?.views || []) {
      if (v?._pendingRender && typeof v.render === "function") v.render();
    }
  };

  const clearVanillaSelection = (item) => {
    try {
      const sel = item?.view?.state?.selection?.main;
      if (sel && !sel.empty && typeof item.view.dispatch === "function") {
        const lineObj = item.view.state.doc.line(item.line + 1);
        item.view.dispatch({ selection: { anchor: lineObj.from } });
      }
      win?.getSelection?.()?.removeAllRanges?.();
    } catch { /* ignore selection cleanup */ }
  };

  const dropTargetKind = (el) => el?.dataset?.adDropTarget ?? el?.getAttribute?.("data-ad-drop-target") ?? "";

  const clearActive = () => {
    restoreCard(hoveredCard);
    hoveredCard = null;
    hoveredMetaKey = null;
    lastPoint = null;
    if (active) {
      active = null;
      doc.body?.classList?.remove?.("ad-dragging-item");
      for (const el of doc.querySelectorAll?.("[data-ad-drop-target]") || []) restoreCard(el);
      setTimeout(flushPendingViews, 0);
    }
  };

  const updateHover = (x, y, metaKey = false) => {
    lastPoint = { x, y };
    const hit = doc.elementFromPoint?.(x, y);
    const nextCard = hit?.closest?.("[data-ad-drop-target]") || null;
    if (nextCard === hoveredCard && hoveredMetaKey === metaKey) return;
    if (hoveredCard && hoveredCard !== nextCard) restoreCard(hoveredCard);
    hoveredCard = nextCard;
    hoveredMetaKey = metaKey;
    if (!nextCard) return;
    if (dropTargetKind(nextCard) === "agent") {
      const meta = dropMetaFor(nextCard, metaKey);
      if (!meta.delegable) {
        nextCard.classList?.add?.("is-drop-blocked");
      } else {
        if (nextCard.dataset && !Object.prototype.hasOwnProperty.call(nextCard.dataset, "adPrevHint")) {
          nextCard.dataset.adPrevHint = nextCard.getAttribute?.("data-drop-hint") || "";
        }
        nextCard.classList?.add?.("is-drop");
        nextCard.classList?.toggle?.("is-cli", Boolean(meta.cli));
        if (meta.hint) nextCard.setAttribute?.("data-drop-hint", meta.hint);
      }
      return;
    }
    if (dropTargetKind(nextCard) === "session" && isBindableSessionCard(nextCard)) {
      nextCard.classList?.add?.("is-drop");
    }
  };

  const onMouseDown = (e) => {
    if (e.button !== 0) return;
    if (doc.body?.classList?.contains?.("bullet-plugin-dnd")) return;
    const target = e.target;
    const editorEl = target?.closest?.(".markdown-source-view.mod-cm6");
    if (!editorEl) return;
    if (target.closest?.(".task-list-item-checkbox, .ad-grip")) return;
    const bulletEl = target.closest?.(".cm-formatting-list, .list-bullet");
    if (!bulletEl) return;
    const lineEl = bulletEl.closest?.(".cm-line");
    const item = resolveListItemFromElement(lineEl, plugin, findView);
    if (!item) return;
    candidate = {
      x: e.clientX,
      y: e.clientY,
      item,
      contentEl: editorEl.querySelector?.(".cm-content") || editorEl,
    };
  };

  const onMouseMove = (e) => {
    if (syncingBullet) return;
    if (e?.isTrusted && typeof e.buttons === "number" && (e.buttons & 1) === 0) {
      if (candidate || active) { candidate = null; clearActive(); }
      return;
    }
    const bulletDragging = Boolean(doc.body?.classList?.contains?.("bullet-plugin-dragging"));
    if (bulletDragging) {
      candidate = null;
      if (!active || active.mode !== "bullet") {
        const srcLine = doc.querySelector?.(".cm-line.bullet-plugin-dragging-source-line");
        const item = resolveListItemFromElement(srcLine, plugin, findView);
        if (item) {
          active = { mode: "bullet", item };
          doc.body?.classList?.add?.("ad-dragging-item");
        }
      }
      if (active) updateHover(e.clientX, e.clientY, isPrimaryMod(e));
      return;
    }
    if (active?.mode === "bullet") clearActive();

    if (!active && candidate) {
      if (doc.body?.classList?.contains?.("bullet-plugin-dnd")) {
        candidate = null;
        return;
      }
      const dist = Math.hypot(e.clientX - candidate.x, e.clientY - candidate.y);
      if (dist >= 6) {
        const hit = doc.elementFromPoint?.(e.clientX, e.clientY);
        const overSidebar = Boolean(hit?.closest?.(".ad-view"));
        const leftEditor = Boolean(candidate.contentEl && hit && !candidate.contentEl.contains?.(hit));
        if (overSidebar || leftEditor) {
          active = { mode: "vanilla", item: candidate.item };
          candidate = null;
          doc.body?.classList?.add?.("ad-dragging-item");
        }
      }
    }
    if (active) updateHover(e.clientX, e.clientY, isPrimaryMod(e));
  };

  const onMouseUp = (e) => {
    candidate = null;
    if (!active) return;
    const { mode, item } = active;
    const hit = doc.elementFromPoint?.(e.clientX, e.clientY);
    const card = hit?.closest?.("[data-ad-drop-target]") || null;
    clearActive();
    // 快速把块从编辑器拖到侧栏时，bullet 插件的冒泡阶段 mouseup 会按上一次 mousemove 的 dropVariant 改笔记：
    // 先在捕获阶段给 document 同步一次当前鼠标坐标的 mousemove，让 bullet 在冒泡执行前把 dropVariant 清空。
    if (mode === "bullet" && hit?.closest?.(".ad-view") && typeof doc.dispatchEvent === "function") {
      syncingBullet = true;
      try {
        const ev = typeof MouseEvent === "function"
          ? new MouseEvent("mousemove", { clientX: e.clientX, clientY: e.clientY, bubbles: false })
          : { type: "mousemove", clientX: e.clientX, clientY: e.clientY, x: e.clientX, y: e.clientY };
        doc.dispatchEvent(ev);
      } catch { /* ignore */ } finally {
        syncingBullet = false;
      }
    }
    if (!card || !item) {
      if (mode === "vanilla" && hit?.closest?.(".ad-view") && item) clearVanillaSelection(item);
      return;
    }
    if (dropTargetKind(card) === "agent") {
      const id = card.dataset?.agent || "";
      const meta = dropMetaFor(card, isPrimaryMod(e));
      if (mode === "vanilla") clearVanillaSelection(item);
      if (!meta.delegable) return;
      const dropItem = { path: item.path, line: item.line, lineText: item.lineText };
      setTimeout(() => {
        resolveKernelContext(plugin).delegation.delegateDrop?.(id, dropItem, card, { cli: Boolean(meta.cli), explicitAgent: true });
      }, 0);
      return;
    }
    if (dropTargetKind(card) === "session") {
      if (mode === "vanilla") clearVanillaSelection(item);
      if (!isBindableSessionCard(card)) return;
      const dropItem = { path: item.path, line: item.line, lineText: item.lineText };
      const sessionData = {
        agent: card.dataset.agent || "",
        sid: card.dataset.sid,
        title: card.dataset.title || "",
        app: card.dataset.app || "",
        state: card.dataset.state || "",
      };
      setTimeout(() => {
        resolveKernelContext(plugin).delegation.bindItemToSession?.(dropItem, sessionData, { direct: Boolean(e.altKey) });
      }, 0);
    }
  };

  const onDragStart = () => { candidate = null; clearActive(); };
  const isDirectMod = (key) => (process.platform === "darwin" ? key === "Meta" : key === "Control" || key === "Meta");
  const onKeyDown = (e) => {
    if (e.key === "Escape") { candidate = null; clearActive(); return; }
    if (active && isDirectMod(e.key) && lastPoint) updateHover(lastPoint.x, lastPoint.y, true);
  };
  const onKeyUp = (e) => {
    if (active && isDirectMod(e.key) && lastPoint) updateHover(lastPoint.x, lastPoint.y, false);
  };
  const onBlur = () => { candidate = null; clearActive(); };

  doc.addEventListener("mousedown", onMouseDown);
  doc.addEventListener("mousemove", onMouseMove);
  doc.addEventListener("mouseup", onMouseUp, true);
  doc.addEventListener("dragstart", onDragStart, true);
  doc.addEventListener("keydown", onKeyDown, true);
  doc.addEventListener("keyup", onKeyUp, true);
  win?.addEventListener?.("blur", onBlur);

  return () => {
    candidate = null;
    clearActive();
    doc.removeEventListener("mousedown", onMouseDown);
    doc.removeEventListener("mousemove", onMouseMove);
    doc.removeEventListener("mouseup", onMouseUp, true);
    doc.removeEventListener("dragstart", onDragStart, true);
    doc.removeEventListener("keydown", onKeyDown, true);
    doc.removeEventListener("keyup", onKeyUp, true);
    win?.removeEventListener?.("blur", onBlur);
  };
}
