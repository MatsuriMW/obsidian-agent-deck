// 记录留存与显示独立：收起时按最近 N 条 AI 结论展示，展开时显示全部记录。
// 编辑和阅读视图共用 ai-records.js 的选择规则；手动开合状态持久保存。

import { Decoration, EditorView, ViewPlugin, WidgetType } from "@codemirror/view";
import { EditorState, StateEffect, StateField } from "@codemirror/state";
import { foldedRanges, foldEffect, unfoldEffect } from "@codemirror/language";
import {
  aiRecordGroups, recordRuns, adBlockIdRanges, layoutMarkerRanges, hiddenBlockId, redirectHiddenTailTransaction,
  recordIsOpen, recordStartsOpen, visibleRecords, visibleTableEntries, RECORD_VIEWS, RECORD_MARKER_BODY_RE, DONE_SUBAGENT_BODY_RE,
  defaultRecordViewMode, recordViewMode, recordViewLabel, recordBadgeLabel, recordStepLabel, timelineSpanMeta, footerMetaText,
  buildTableModel, buildGroupTableRows, parentTaskTitle, tokenizeInlineMarkdown, isBriefRecord, isPinnedLine,
  trackedBlockIds, blockSessionMap, formatTimelineAt, formatTimelineFull,
} from "../../journal/ai-records.js";
import { isDeckBlockId, hasPinMarker, CONTEXT_RECORD_RE, width } from "../../journal/index.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { resolveEffectiveDayCutoff } from "../../journal/spiral-compat.js";

const MODES = new Set(["collapsed", "expanded", "latest5", "latest3", "latest1"]);
const LIMITED = new Set(["latest5", "latest3", "latest1"]);

const displayMode = (plugin) => (MODES.has(resolveKernelContext(plugin).host.settings?.aiRecordDisplay) ? resolveKernelContext(plugin).host.settings.aiRecordDisplay : "latest1");

const toggleRecords = StateEffect.define();
export const setRecordsOpenEffect = StateEffect.define();
export const setRecordViewEffect = StateEffect.define();

const groupPrefKeys = (key, stableKey = "") => [key, stableKey].filter((k, i, arr) => k && arr.indexOf(k) === i);

// Opening or folding by hand is stored as an exception to the mode default, so
// switching modes later keeps a sane baseline.
function rememberOpen(plugin, key, open, startsOpen, stableKey = "") {
  const expanded = (resolveKernelContext(plugin).host.settings.aiRecordExpanded ||= {});
  const closed = (resolveKernelContext(plugin).host.settings.aiRecordClosed ||= {});
  for (const k of groupPrefKeys(key, stableKey)) {
    delete expanded[k];
    delete closed[k];
    if (open !== startsOpen) (open ? expanded : closed)[k] = true;
  }
  resolveKernelContext(plugin).host.saveSettings();
  resolveKernelContext(plugin).ui.refreshUI();
}

function rememberView(plugin, key, viewMode, stableKey = "") {
  const host = resolveKernelContext(plugin).host;
  const views = (host.settings.aiRecordViews ||= {});
  const defView = defaultRecordViewMode(host.settings);
  const keys = groupPrefKeys(key, stableKey);
  if (viewMode && viewMode !== defView && RECORD_VIEWS.has(viewMode)) {
    for (const k of keys) views[k] = viewMode;
  } else {
    for (const k of keys) delete views[k];
  }
  host.saveSettings();
  resolveKernelContext(plugin).ui.refreshUI();
}

const trackedIds = (plugin) => trackedBlockIds(plugin);

function syncRecordControl(el, count, open, mode) {
  el.dataset.open = String(open);
  const arrow = el._chevron || el.querySelector?.(".ad-records-chevron");
  if (arrow) arrow.textContent = !open && LIMITED.has(mode) ? "⋯" : "›";
  const title = open ? t("折叠 {n} 条 AI 记录", { n: count }) : t("展开 {n} 条 AI 记录", { n: count });
  el.title = title;
  el.setAttribute("aria-label", title);
  el.setAttribute("aria-expanded", String(open));
}

function recordControl(doc, count, open, mode) {
  const el = doc.createElement("button");
  el.className = "ad-records-toggle";
  el.type = "button";
  const arrow = el.appendChild(doc.createElement("span"));
  arrow.className = "ad-records-chevron";
  arrow.setAttribute("aria-hidden", "true");
  el._chevron = arrow;
  const badge = el.appendChild(doc.createElement("span"));
  badge.className = "ad-records-count";
  badge.textContent = String(count);
  syncRecordControl(el, count, open, mode);
  return el;
}

class RecordsToggle extends WidgetType {
  constructor(key, count, open, mode) { super(); Object.assign(this, { key, count, open, mode }); }
  eq(other) { return other.key === this.key && other.count === this.count && other.open === this.open && other.mode === this.mode; }
  toDOM(view) {
    const el = recordControl(view.dom.ownerDocument, this.count, this.open, this.mode);
    el.onclick = (e) => {
      e.preventDefault(); e.stopPropagation();
      view.dispatch({ effects: toggleRecords.of(this.key), selection: { anchor: view.state.doc.lineAt(view.posAtDOM(el)).from } });
    };
    return el;
  }
  ignoreEvent() { return true; }
}

const EMPTY_VIEW_LABELS = {
  table: "表格视图 · 已收起 {n} 条记录",
  cards: "卡片视图 · 已收起 {n} 条记录",
  timeline: "时间线视图 · 已收起 {n} 条记录",
};
const SVG_NS = "http://www.w3.org/2000/svg";
const VIEW_FALLBACK_ICON = {
  outline: {
    attrs: { strokeLinecap: "round" },
    shapes: [["path", { d: "M5 4h8M5 8h8M5 12h8M2.5 4h.01M2.5 8h.01M2.5 12h.01" }]],
  },
  table: {
    attrs: { strokeLinecap: "round", strokeLinejoin: "round" },
    shapes: [
      ["rect", { x: "2", y: "3", width: "12", height: "10", rx: "1.5" }],
      ["path", { d: "M2 6.5h12M6.5 6.5V13" }],
    ],
  },
  cards: {
    attrs: { strokeLinejoin: "round" },
    shapes: [
      ["rect", { x: "2", y: "2.5", width: "5", height: "4.5", rx: "1" }],
      ["rect", { x: "9", y: "2.5", width: "5", height: "4.5", rx: "1" }],
      ["rect", { x: "2", y: "9", width: "5", height: "4.5", rx: "1" }],
      ["rect", { x: "9", y: "9", width: "5", height: "4.5", rx: "1" }],
    ],
  },
  timeline: {
    attrs: { strokeLinecap: "round" },
    shapes: [["path", { d: "M5 3v10M5 4.5h8M5 8h6M5 11.5h8" }]],
  },
};

function renderFallbackViewIcon(doc, parent, mode) {
  const spec = VIEW_FALLBACK_ICON[mode] || VIEW_FALLBACK_ICON.outline;
  const svg = doc.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 16 16");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "1.5");
  if (spec.attrs.strokeLinecap) svg.setAttribute("stroke-linecap", spec.attrs.strokeLinecap);
  if (spec.attrs.strokeLinejoin) svg.setAttribute("stroke-linejoin", spec.attrs.strokeLinejoin);
  for (const [tag, attrs] of spec.shapes) {
    const node = doc.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
    svg.appendChild(node);
  }
  parent.appendChild(svg);
}

function renderInlineText(doc, container, text, sourcePath, plugin) {
  for (const tok of tokenizeInlineMarkdown(text)) {
    if (tok.type === "text") {
      container.appendChild(doc.createTextNode(tok.text));
    } else if (tok.type === "link") {
      const a = doc.createElement("a");
      a.className = "ad-rt-link";
      a.textContent = tok.label;
      a.href = tok.href;
      a.title = tok.href;
      a.addEventListener("click", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resolveKernelContext(plugin).delegation.openRecordLink?.(tok.href, sourcePath);
      });
      container.appendChild(a);
    } else if (tok.type === "wikilink") {
      const span = doc.createElement("span");
      span.className = "ad-wikilink";
      span.textContent = tok.label;
      container.appendChild(span);
    } else if (tok.type === "code") {
      const code = doc.createElement("code");
      code.className = "ad-rt-code";
      code.textContent = tok.text;
      container.appendChild(code);
    } else if (tok.type === "bold") {
      const strong = doc.createElement("strong");
      strong.textContent = tok.text;
      container.appendChild(strong);
    } else if (tok.type === "italic") {
      const em = doc.createElement("em");
      em.textContent = tok.text;
      container.appendChild(em);
    }
  }
}

class ViewToggleWidget extends WidgetType {
  constructor(plugin, key, line, viewMode) {
    super();
    this.plugin = plugin;
    this.key = key;
    this.line = line;
    this.viewMode = viewMode;
  }
  eq(other) { return other.key === this.key && other.line === this.line && other.viewMode === this.viewMode; }
  toDOM(view) {
    const doc = view.dom.ownerDocument;
    const btn = doc.createElement("button");
    btn.type = "button";
    btn.className = "ad-view-toggle";
    btn.dataset.view = this.viewMode;
    const tip = `${t("切换 AI 记录展示形式")} · ${recordViewLabel(this.viewMode)}`;
    btn.title = tip;
    btn.setAttribute("aria-label", tip);
    btn.setAttribute("aria-haspopup", "menu");

    const ico = btn.appendChild(doc.createElement("span"));
    ico.className = "ad-view-toggle__ico";
    ico.setAttribute("aria-hidden", "true");
    if (resolveKernelContext(this.plugin).delegation.setRecordViewIcon) resolveKernelContext(this.plugin).delegation.setRecordViewIcon(ico, this.viewMode);
    else renderFallbackViewIcon(doc, ico, this.viewMode);

    btn.addEventListener("mousedown", (e) => { e.preventDefault(); e.stopPropagation(); });
    btn.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const select = (nextView) => {
        if (nextView === this.viewMode) return;
        view.dispatch({ effects: setRecordViewEffect.of({ key: this.key, view: nextView }) });
      };
      if (resolveKernelContext(this.plugin).delegation.openRecordViewMenu) {
        const info = view.state.field?.(resolveKernelContext(this.plugin).host.editorInfoField, false);
        const path = info?.file?.path || "";
        resolveKernelContext(this.plugin).delegation.openRecordViewMenu(e, { path, line: this.line, key: this.key, viewMode: this.viewMode, onSelect: select });
      } else {
        select(this.viewMode === "table" ? "outline" : "table");
      }
    });
    return btn;
  }
  ignoreEvent() { return true; }
}

function recordIndentDepth(lines, group) {
  const parentLine = lines[group?.line] || "";
  const firstChildIdx = group?.tableEntries?.[0]?.line ?? group?.records?.[0] ?? -1;
  const childLine = firstChildIdx >= 0 ? (lines[firstChildIdx] || "") : "";
  const leading = (/^[ \t]*/.exec(childLine || parentLine) || [""])[0];
  if (!leading) return 1;
  const tabs = (leading.match(/\t/g) || []).length;
  const spaces = leading.length - tabs;
  if (spaces === 0) return Math.max(1, childLine ? tabs : tabs + 1);
  const parentW = width(parentLine);
  const childW = childLine ? width(childLine) : parentW + 2;
  const step = childW > parentW ? Math.max(2, Math.min(4, childW - parentW)) : 2;
  return Math.max(1, Math.round(childW / step));
}

class RecordViewWidget extends WidgetType {
  constructor(plugin, viewMode, key, groupLine, rows, totalCount, open, mode, sourcePath, options = {}) {
    super();
    this.plugin = plugin;
    this.viewMode = viewMode;
    this.key = key;
    this.groupLine = groupLine;
    this.rows = rows;
    this.totalCount = totalCount;
    this.open = open;
    this.mode = mode;
    this.sourcePath = sourcePath;
    this.readOnly = Boolean(options.readOnly);
    this.onExpand = typeof options.onExpand === "function" ? options.onExpand : null;
    this.indentDepth = Math.max(1, Number(options.indentDepth) || 1);
    this.parentTitle = String(options.parentTitle || "");
    this.model = buildTableModel(rows, { parentTitle: this.parentTitle });
    this.sig = `${viewMode}|${key}|${open}|${mode}|${totalCount}|${this.indentDepth}|${this.parentTitle}|${rows.map((r) => `${r.line}:${r.startedAt || 0}:${r.sig}`).join("\n")}`;
  }
  eq(other) { return other.sig === this.sig && other.sourcePath === this.sourcePath; }
  jumpTo(view, line) {
    if (this.readOnly || !view?.dispatch) return;
    const stDoc = view.state.doc;
    const target = Math.min(Math.max(0, line), Math.max(0, (stDoc.lines || 1) - 1));
    const lineObj = stDoc.line(target + 1);
    const leading = (/^\s*/.exec(lineObj.text || "") || [""])[0].length;
    const effects = [setRecordViewEffect.of({ key: this.key, view: "outline" })];
    if (!this.open) effects.push(setRecordsOpenEffect.of({ keys: [this.key], open: true }));
    view.dispatch({
      effects,
      selection: { anchor: lineObj.from + leading },
      scrollIntoView: true,
    });
    view.focus?.();
  }
  bindJump(el, view, line) {
    if (this.readOnly || !view?.dispatch) return;
    el.addEventListener("click", (e) => {
      if (e.target.closest("a, button")) return;
      e.preventDefault();
      e.stopPropagation();
      this.jumpTo(view, line);
    });
  }
  renderRoundMarker(doc, parent, row) {
    if (row.type === "span" || row.round == null) {
      const badge = parent.appendChild(doc.createElement("span"));
      badge.className = `ad-rt-badge ad-rt-badge--${row.badgeKind || "result"}`;
      badge.textContent = recordBadgeLabel(row.badgeKind, row.badge);
      return badge;
    }
    const label = parent.appendChild(doc.createElement("span"));
    label.className = "ad-rt-round-num";
    label.textContent = `#${row.round}`;
    return label;
  }
  appendStepTag(doc, parent, row) {
    const label = recordStepLabel(row);
    if (!label) return;
    const stepTag = parent.appendChild(doc.createElement("span"));
    stepTag.className = "ad-rt-step";
    stepTag.textContent = label;
  }
  appendInline(doc, parent, text, cls = "ad-rt-text") {
    const el = parent.appendChild(doc.createElement("div"));
    el.className = cls;
    renderInlineText(doc, el, text, this.sourcePath, this.plugin);
    return el;
  }
  appendPromptBlock(doc, view, parent, row, cls) {
    if (!row.prompt) return null;
    const el = this.appendInline(doc, parent, row.prompt, cls);
    this.bindJump(el, view, row.promptLine ?? row.line);
    return el;
  }
  appendConclusionAndChildren(doc, view, parent, row, wrapperCls = "") {
    if (!row.conclusion && !row.children?.length) return;
    const host = wrapperCls ? parent.appendChild(doc.createElement("div")) : parent;
    if (wrapperCls) host.className = wrapperCls;
    if (row.conclusion) this.appendInline(doc, host, row.conclusion);
    this.appendChildren(doc, view, host, row.children);
  }
  // 四视图的行不再放行内 📌：Pin 与委派都收进右键菜单（和编辑器里一致）。
  bindRowMenu(el, row) {
    if (this.readOnly) return;
    const line = Number.isInteger(row?.pinLine) && row.pinLine >= 0 ? row.pinLine : -1;
    if (line < 0) return;
    el.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      e.stopPropagation();
      resolveKernelContext(this.plugin).delegation?.recordRowMenu?.(e, { path: this.sourcePath, line });
    });
  }
  appendChildren(doc, view, td, children) {
    if (!children?.length) return;
    const subToggle = td.appendChild(doc.createElement("button"));
    subToggle.type = "button";
    subToggle.className = "ad-rt-sub-toggle";
    subToggle.setAttribute("aria-expanded", "false");
    subToggle.textContent = `▸ ${t("{n} 条子项", { n: children.length })}`;
    const subList = td.appendChild(doc.createElement("div"));
    subList.className = "ad-rt-sub-list";
    subList.hidden = true;
    for (const child of children) {
      const item = subList.appendChild(doc.createElement("div"));
      item.className = "ad-rt-sub-item";
      if (child.level) item.style.paddingLeft = `${child.level * 14}px`;
      renderInlineText(doc, item, child.text, this.sourcePath, this.plugin);
    }
    subToggle.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const expanded = subList.hidden;
      subList.hidden = !expanded;
      subToggle.setAttribute("aria-expanded", String(expanded));
      subToggle.textContent = `${expanded ? "▾" : "▸"} ${t("{n} 条子项", { n: children.length })}`;
      view.requestMeasure?.();
    });
  }
  renderTable(doc, view, wrap, { rows, hasPromptCol }) {
    const compactSingle = rows.length === 1;
    const table = wrap.appendChild(doc.createElement("table"));
    table.className = compactSingle ? "ad-record-table ad-record-table--compact" : "ad-record-table";
    if (!compactSingle) {
      const thead = table.appendChild(doc.createElement("thead"));
      const headRow = thead.appendChild(doc.createElement("tr"));
      const cols = hasPromptCol
        ? ["#", t("提问"), t("结论")]
        : ["#", t("结论")];
      for (const col of cols) {
        const th = headRow.appendChild(doc.createElement("th"));
        th.textContent = col;
      }
    }
    const tbody = table.appendChild(doc.createElement("tbody"));
    for (const row of rows) {
      const tr = tbody.appendChild(doc.createElement("tr"));
      tr.className = "ad-rt-row";
      if (!this.readOnly) tr.title = t("点击定位并回到原块编辑");
      const tdRound = tr.appendChild(doc.createElement("td"));
      tdRound.className = "ad-rt-round";
      this.renderRoundMarker(doc, tdRound, row);
      this.bindRowMenu(tr, row);
      if (row.pinned) tr.classList.add("is-pinned");
      if (row.type === "span") {
        const tdSpan = tr.appendChild(doc.createElement("td"));
        tdSpan.className = "ad-rt-span";
        if (!compactSingle) tdSpan.colSpan = hasPromptCol ? 2 : 1;
        this.appendInline(doc, tdSpan, row.conclusion);
        this.appendChildren(doc, view, tdSpan, row.children);
      } else if (compactSingle) {
        const tdBody = tr.appendChild(doc.createElement("td"));
        tdBody.className = "ad-rt-compact-body";
        if (hasPromptCol && (row.prompt || row.promptStep)) {
          const promptWrap = tdBody.appendChild(doc.createElement("div"));
          promptWrap.className = "ad-rt-compact-prompt";
          if (row.promptStep) this.appendStepTag(doc, promptWrap, row);
          if (row.prompt) {
            const qTag = promptWrap.appendChild(doc.createElement("span"));
            qTag.className = "ad-rt-q-tag";
            qTag.setAttribute("aria-hidden", "true");
            qTag.textContent = t("问");
            this.appendInline(doc, promptWrap, row.prompt, "ad-rt-compact-prompt-text");
          }
          this.bindJump(promptWrap, view, row.promptLine ?? row.line);
        }
        this.appendConclusionAndChildren(doc, view, tdBody, row, "ad-rt-compact-conclusion");
      } else {
        if (hasPromptCol) {
          const tdPrompt = tr.appendChild(doc.createElement("td"));
          tdPrompt.className = "ad-rt-prompt";
          this.appendStepTag(doc, tdPrompt, row);
          this.appendPromptBlock(doc, view, tdPrompt, row, "ad-rt-text");
          this.bindJump(tdPrompt, view, row.promptLine ?? row.line);
        }
        const tdConclusion = tr.appendChild(doc.createElement("td"));
        tdConclusion.className = "ad-rt-conclusion";
        this.appendConclusionAndChildren(doc, view, tdConclusion, row);
      }
      this.bindJump(tr, view, row.conclusionLine ?? row.line);
    }
  }
  renderCards(doc, view, wrap, { rows }) {
    const grid = wrap.appendChild(doc.createElement("div"));
    grid.className = "ad-rt-cards";
    for (const row of rows) {
      const card = grid.appendChild(doc.createElement("div"));
      card.className = `ad-rt-card${row.type === "span" ? " is-span" : ""}${row.pinned ? " is-pinned" : ""}`;
      if (!this.readOnly) card.title = t("点击定位并回到原块编辑");
      const head = card.appendChild(doc.createElement("div"));
      head.className = "ad-rt-card__head";
      this.renderRoundMarker(doc, head, row);
      this.appendStepTag(doc, head, row);
      this.bindRowMenu(card, row);
      this.appendPromptBlock(doc, view, card, row, "ad-rt-card__prompt");
      this.appendConclusionAndChildren(doc, view, card, row, "ad-rt-card__body");
      this.bindJump(card, view, row.conclusionLine ?? row.line);
    }
  }
  renderTimeline(doc, view, wrap, { rows }) {
    const ctx = resolveKernelContext(this.plugin);
    const dayCutoff = resolveEffectiveDayCutoff(ctx.host?.app, ctx.host?.settings, ctx.tracking?._standaloneDayCutoff);
    const { timed, dated } = timelineSpanMeta(rows, { dayCutoff });
    const list = wrap.appendChild(doc.createElement("div"));
    list.className = "ad-rt-timeline" + (timed ? " ad-rt-timeline--timed" : "") + (dated ? " ad-rt-timeline--dated" : "");
    for (const row of rows) {
      const item = list.appendChild(doc.createElement("div"));
      item.className = `ad-rt-tl-item ad-rt-tl-item--${row.badgeKind || "result"}${row.pinned ? " is-pinned" : ""}`;
      if (!this.readOnly) item.title = t("点击定位并回到原块编辑");
      const dot = item.appendChild(doc.createElement("span"));
      dot.className = "ad-rt-tl-dot";
      dot.setAttribute("aria-hidden", "true");
      if (row.startedAt > 0) {
        const timeEl = item.appendChild(doc.createElement("time"));
        timeEl.className = "ad-rt-tl-time";
        timeEl.setAttribute("datetime", new Date(row.startedAt).toISOString());
        timeEl.textContent = formatTimelineAt(row.startedAt, dated);
        timeEl.title = t("提问时间：{time}", { time: formatTimelineFull(row.startedAt) });
      }
      const head = item.appendChild(doc.createElement("div"));
      head.className = "ad-rt-tl-head";
      this.renderRoundMarker(doc, head, row);
      this.appendStepTag(doc, head, row);
      this.bindRowMenu(item, row);
      this.appendPromptBlock(doc, view, item, row, "ad-rt-tl-prompt");
      this.appendConclusionAndChildren(doc, view, item, row, "ad-rt-tl-reply");
      this.bindJump(item, view, row.conclusionLine ?? row.line);
    }
  }
  renderFooter(doc, view, wrap, footer) {
    if (!footer.length) return;
    const foot = wrap.appendChild(doc.createElement("div"));
    foot.className = "ad-rt-footer";
    for (const item of footer) {
      const lineEl = foot.appendChild(doc.createElement("div"));
      lineEl.className = "ad-rt-footer-item";
      if (!this.readOnly) lineEl.title = t("点击定位并回到原块编辑");
      const icon = lineEl.appendChild(doc.createElement("span"));
      icon.className = "ad-rt-footer-ico";
      icon.textContent = item.kind === "clock" ? "⏱" : "🔗";
      const body = lineEl.appendChild(doc.createElement("span"));
      body.className = "ad-rt-footer-body";
      renderInlineText(doc, body, item.content, this.sourcePath, this.plugin);
      const metaText = footerMetaText(item);
      if (metaText) {
        const metaEl = lineEl.appendChild(doc.createElement("span"));
        metaEl.className = "ad-rt-footer-meta";
        metaEl.textContent = metaText;
      }
      this.bindJump(lineEl, view, item.line);
    }
  }
  toDOM(view) {
    const doc = view.dom.ownerDocument;
    const host = doc.createElement("div");
    host.className = "ad-record-view-host";
    host.dataset.view = this.viewMode;
    host.dataset.indentDepth = String(this.indentDepth);
    host.setAttribute("contenteditable", "false");
    host.style?.setProperty?.("--ad-record-depth", String(this.indentDepth));

    const wrap = host.appendChild(doc.createElement("div"));
    wrap.className = "ad-record-table-wrap ad-record-view-wrap" + (this.readOnly ? " ad-record-view-wrap--readonly" : "");
    wrap.dataset.view = this.viewMode;

    const { rows, footer } = this.model;
    if (!rows.length && !footer.length) {
      const bar = wrap.appendChild(doc.createElement("div"));
      bar.className = "ad-record-table-empty";
      const note = bar.appendChild(doc.createElement("span"));
      note.textContent = t(EMPTY_VIEW_LABELS[this.viewMode] || EMPTY_VIEW_LABELS.table, { n: this.totalCount });
      if (this.onExpand || view?.dispatch) {
        const expand = bar.appendChild(doc.createElement("button"));
        expand.type = "button";
        expand.className = "ad-record-table-expand";
        expand.textContent = t("展开");
        expand.addEventListener("click", (e) => {
          e.preventDefault();
          e.stopPropagation();
          if (this.onExpand) this.onExpand();
          else view.dispatch({ effects: setRecordsOpenEffect.of({ keys: [this.key], open: true }) });
        });
      }
      return host;
    }

    if (rows.length) {
      const renderer = this.viewMode === "cards"
        ? this.renderCards
        : this.viewMode === "timeline"
          ? this.renderTimeline
          : this.renderTable;
      renderer.call(this, doc, view, wrap, this.model);
    }
    this.renderFooter(doc, view, wrap, footer);
    return host;
  }
  ignoreEvent() { return true; }
}

// The record layer owns folding for these blocks. A native fold (⌘⇧[, the list
// arrow, a leftover fold restored on open, another fold plugin's marker) would
// put Obsidian's own “…” placeholder next to our “⋯ 更多 3” button — two
// ellipses for one block. So unfold anything folded inside a managed record
// block and let our button be the only control.
function aiRecordUnfoldExtension(plugin, refreshEffect) {
  const foldedInGroups = (view) => {
    const state = view.state;
    const folds = [];
    foldedRanges(state).between(0, state.doc.length, (from, to) => folds.push({ from, to }));
    if (!folds.length) return [];   // 没折叠就什么都不用算
    const groups = aiRecordGroups(state.doc.toString(), trackedIds(plugin));
    if (!groups.length) return [];
    const out = [];
    for (const g of groups) {
      if (!g.records.length) continue;
      const start = state.doc.line(g.records[0] + 1).from;
      const lastLine = g.recordEndLine ?? g.records[g.records.length - 1];
      const end = state.doc.line(lastLine + 1).to;
      for (const f of folds) {
        // 只收记录块内部的折叠；母项自身与更上层的折叠是用户自己的，不碰
        if (f.from >= start && f.from <= end) out.push(unfoldEffect.of(f));
      }
    }
    return out;
  };
  return ViewPlugin.fromClass(class {
    constructor(view) { this._t = setTimeout(() => this.run(view), 0); }
    update(u) {
      const touched = u.transactions.some((tr) => tr.effects.some((e) => e.is(toggleRecords) || e.is(setRecordsOpenEffect) || e.is(setRecordViewEffect) || e.is(refreshEffect)));
      if (u.docChanged || touched) {
        clearTimeout(this._t);
        this._t = setTimeout(() => this.run(u.view), 0);
      }
    }
    run(view) {
      let effects = [];
      try { effects = foldedInGroups(view); } catch { return; }
      if (effects.length) view.dispatch({ effects });
    }
    destroy() { clearTimeout(this._t); }
  });
}

export function aiRecordDisplayExtension(plugin, refreshEffect) {
  const build = (state, mode) => {
    const ranges = [], doc = state.doc, text = doc.toString();
    const ids = trackedIds(plugin);
    const lines = text.split("\n");
    const topLevelLines = new Set();
    const info = state.field?.(resolveKernelContext(plugin).host.editorInfoField, false);
    const sourcePath = info?.file?.path || "";
    const agentNames = resolveKernelContext(plugin).tracking.agentShortNames || null;
    let sidsByBlock = null;
    for (const { from, to } of adBlockIdRanges(text, ids)) ranges.push(Decoration.replace({}).range(from, to));
    for (const { from, to } of layoutMarkerRanges(text)) ranges.push(Decoration.replace({ inclusive: false }).range(from, to));
    for (const group of aiRecordGroups(text, ids)) {
      const open = recordIsOpen(resolveKernelContext(plugin).host.settings, mode, group);
      const duplicate = resolveKernelContext(plugin).delegation.redundantSessionLink?.(group, lines) ?? -1;
      const available = group.records.filter(n => n !== duplicate);
      const tableAll = (group.tableEntries || []).filter(e => e.line !== duplicate);
      const isTopLevel = Boolean(group.topLevel) && tableAll.length > 0;
      const viewMode = isTopLevel ? recordViewMode(resolveKernelContext(plugin).host.settings, group) : "outline";
      if (isTopLevel) topLevelLines.add(group.line);

      if (viewMode !== "outline") {
        const visibleEntries = visibleTableEntries(group, lines, mode, open, duplicate);
        const rows = buildGroupTableRows(group, visibleEntries, lines, plugin, {
          includeTime: viewMode === "timeline",
          blockMap: viewMode === "timeline" ? (sidsByBlock ||= blockSessionMap(plugin)) : null,
          agentNames,
        });
        ranges.push(Decoration.widget({ widget: new RecordsToggle(group.key, tableAll.length, open, mode), side: 2 }).range(doc.line(group.line + 1).to));
        ranges.push(Decoration.widget({ widget: new ViewToggleWidget(plugin, group.key, group.line, viewMode), side: 3 }).range(doc.line(group.line + 1).to));
        ranges.push(Decoration.widget({
          widget: new RecordViewWidget(plugin, viewMode, group.key, group.line, rows, tableAll.length, open, mode, sourcePath, {
            indentDepth: recordIndentDepth(lines, group),
            parentTitle: parentTaskTitle(lines[group.line]),
          }),
          block: true,
          side: 1,
        }).range(doc.line(group.line + 1).to));
        const hiddenLines = [...new Set((group.tableEntries || []).flatMap((e) => e.lineNumbers))].sort((a, b) => a - b);
        for (const run of recordRuns(hiddenLines)) {
          const from = Math.max(0, doc.line(run.from + 1).from - 1), to = doc.line(run.to + 1).to;
          ranges.push(Decoration.replace({ inclusive: false }).range(from, to));
        }
        continue;
      }

      const outlineEntries = tableAll.length ? tableAll : available.map((n) => ({ line: n, lineNumbers: group.recordSubtrees?.[n] || [n] }));
      const visibleEntries = open ? outlineEntries : visibleTableEntries(group, lines, mode, false, duplicate);
      if (outlineEntries.length) {
        ranges.push(Decoration.widget({ widget: new RecordsToggle(group.key, outlineEntries.length, open, mode), side: 2 }).range(doc.line(group.line + 1).to));
      }
      if (isTopLevel) ranges.push(Decoration.widget({ widget: new ViewToggleWidget(plugin, group.key, group.line, viewMode), side: 3 }).range(doc.line(group.line + 1).to));
      const recordSet = new Set(group.records);
      const outlineLineSet = new Set(outlineEntries.map((e) => e.line));
      for (const entry of outlineEntries) {
        const n = entry.line;
        const sub = entry.lineNumbers?.length > 1 ? entry.lineNumbers : group.recordSubtrees?.[n];
        const pinned = isPinnedLine(lines[n]) || Boolean(sub?.some((k) => isPinnedLine(lines[k])));
        const isMultiline = Boolean(sub && sub.length > 1);
        ranges.push(Decoration.line({
          class: "ad-record-line"
            + (!open && (isBriefRecord(lines[n]) || isMultiline) ? " ad-record-brief-clamped" : "")
            + (pinned ? " ad-record-line--pinned" : ""),
        }).range(doc.line(n + 1).from));
      }
      for (const entry of tableAll) {
        const n = entry.line;
        if (recordSet.has(n) || outlineLineSet.has(n) || !CONTEXT_RECORD_RE.test(lines[n])) continue;
        if (isPinnedLine(lines[n])) ranges.push(Decoration.line({ class: "ad-record-line--pinned" }).range(doc.line(n + 1).from));
      }
      const visibleSet = new Set(visibleEntries.map((e) => e.line));
      const hidden = duplicate >= 0 ? [duplicate] : [];
      for (const entry of outlineEntries) {
        const n = entry.line;
        const sub = entry.lineNumbers?.length > 1 ? entry.lineNumbers : group.recordSubtrees?.[n];
        if (!visibleSet.has(n)) {
          if (sub?.length) hidden.push(...sub);
          else hidden.push(n);
          continue;
        }
        if (!open && sub && sub.length > 1 && !DONE_SUBAGENT_BODY_RE.test(lines[n].replace(/^\s*(?:[-*+]|\d+[.)])\s+/, ""))) {
          for (const k of sub.slice(1)) {
            if (!isPinnedLine(lines[k])) hidden.push(k);
          }
        }
      }
      for (const run of recordRuns(hidden)) {
        const from = Math.max(0, doc.line(run.from + 1).from - 1), to = doc.line(run.to + 1).to;
        ranges.push(Decoration.replace({ inclusive: false }).range(from, to));
      }
    }
    return { decorations: Decoration.set(ranges, true), topLevelLines };
  };
  const field = StateField.define({
    create(state) {
      const mode = displayMode(plugin);
      const defaultView = defaultRecordViewMode(resolveKernelContext(plugin).host.settings);
      const { decorations, topLevelLines } = build(state, mode);
      return { mode, defaultView, topLevelLines, decorations };
    },
    update(value, tr) {
      const mode = displayMode(plugin);
      const defaultView = defaultRecordViewMode(resolveKernelContext(plugin).host.settings);
      let changed = mode !== value.mode || defaultView !== value.defaultView;
      const setOpen = (keys, open) => {
        const groups = aiRecordGroups(tr.state.doc.toString(), trackedIds(plugin));
        for (const key of keys) {
          const group = groups.find((g) => g.key === key || g.stableKey === key);
          rememberOpen(plugin, key, open, group ? recordStartsOpen(mode, group) : false, group?.stableKey);
        }
        changed = true;
      };
      for (const e of tr.effects) {
        if (e.is(setRecordsOpenEffect)) setOpen(e.value.keys, e.value.open);
        if (e.is(setRecordViewEffect)) {
          const group = aiRecordGroups(tr.state.doc.toString(), trackedIds(plugin)).find((g) => g.key === e.value.key || g.stableKey === e.value.key);
          rememberView(plugin, e.value.key, e.value.view, group?.stableKey || e.value.stableKey);
          changed = true;
        }
        if (e.is(refreshEffect)) changed = true;
        if (e.is(toggleRecords)) {
          const group = aiRecordGroups(tr.state.doc.toString(), trackedIds(plugin)).find((g) => g.key === e.value);
          const open = recordIsOpen(resolveKernelContext(plugin).host.settings, mode, group || { key: e.value, summaries: [] });
          setOpen([e.value], !open);
        }
      }
      if (!changed && !tr.docChanged) return value;
      const { decorations, topLevelLines } = build(tr.state, mode);
      return { mode, defaultView, topLevelLines, decorations };
    },
    provide: (f) => [EditorView.decorations.from(f, (v) => v.decorations), EditorView.atomicRanges.of((view) => view.state.field(f).decorations)],
  });
  const guardHiddenTail = EditorState.transactionFilter.of((tr) => {
    const startDoc = tr.startState.doc;
    const prevSel = tr.startState.selection.main;
    // Cursor moves and typing only need the affected line, not the whole diary.
    const redirectAt = (pos, options) => {
      const line = startDoc.lineAt(pos);
      const text = line.text + (line.to < startDoc.length ? "\n" : "");
      const local = options.change ? { change: { ...options.change, from: options.change.from - line.from, to: options.change.to - line.from } }
        : { ...options, prevHead: options.prevHead - line.from, nextHead: options.nextHead - line.from };
      const result = redirectHiddenTailTransaction(text, trackedIds(plugin), local);
      if (!result) return null;
      return { ...result, head: result.head + line.from,
        ...(result.change ? { change: { ...result.change, from: result.change.from + line.from, to: result.change.to + line.from } } : {}) };
    };
    if (!tr.docChanged && tr.effects.some((e) => e.is(foldEffect)) && !tr.effects.some((e) => e.is(unfoldEffect) || e.is(setRecordsOpenEffect))) {
      const mode = displayMode(plugin);
      if (mode !== "expanded") {
        const groups = aiRecordGroups(startDoc.toString(), trackedIds(plugin));
        const openByLine = new Map();
        for (const g of groups) {
          if (g.records.length && recordIsOpen(resolveKernelContext(plugin).host.settings, mode, g)) openByLine.set(g.line, g.key);
        }
        if (openByLine.size) {
          const keys = [], kept = [];
          for (const e of tr.effects) {
            const key = e.is(foldEffect) ? openByLine.get(startDoc.lineAt(e.value.from).number - 1) : null;
            if (key) keys.push(key);
            else kept.push(e);
          }
          if (keys.length) return { effects: [...kept, setRecordsOpenEffect.of({ keys, open: false })], selection: tr.selection, scrollIntoView: tr.scrollIntoView };
        }
      }
    }
    if (tr.docChanged) {
      let count = 0, single = null;
      tr.changes.iterChanges((fromA, toA, _fromB, _toB, inserted) => {
        count++;
        single = { from: fromA, to: toA, insert: inserted.toString() };
      });
      if (count !== 1 || !single || single.from !== single.to || !single.insert) return tr;
      const redirected = redirectAt(single.from, { change: single });
      if (!redirected?.change) return tr;
      return [{ changes: redirected.change, selection: { anchor: redirected.head } }];
    }
    if (tr.selection && tr.newSelection.ranges.length === 1 && tr.newSelection.main.empty) {
      const redirected = redirectAt(tr.newSelection.main.head, {
        prevHead: prevSel.empty ? prevSel.head : -1,
        nextHead: tr.newSelection.main.head,
        selectionEmpty: true,
      });
      if (redirected?.head != null) return [tr, { selection: { anchor: redirected.head } }];
    }
    return tr;
  });
  resolveKernelContext(plugin).ui.aiRecordDisplayField = field;
  resolveKernelContext(plugin).tracking.recordTrackedIds = () => trackedIds(plugin);
  return [field, guardHiddenTail, aiRecordUnfoldExtension(plugin, refreshEffect)];
}

// Reading view only toggles visibility of the record elements; the note text is
// not touched.
export function renderAIRecords(el, plugin, ctx) {
  const mode = displayMode(plugin), ids = trackedIds(plugin), cleanups = [];
  const walker = el.ownerDocument.createTreeWalker(el, 4);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const node of nodes) {
    if (node.parentElement?.closest("pre, code, .ad-block-id-hidden")) continue;
    const match = /(?:[ \t]+|^)\^([a-z0-9-]+)(?:\S*)?[ \t]*$/i.exec(node.textContent);
    if (!match || !hiddenBlockId(match[1], ids)) continue;
    const tail = node.splitText(match.index);
    const hidden = el.ownerDocument.createElement("span");
    hidden.className = "ad-block-id-hidden";
    tail.replaceWith(hidden); hidden.appendChild(tail);
    cleanups.push(() => hidden.replaceWith(tail));
  }
  for (const code of el.querySelectorAll("li code")) {
    if (!/^(?:session-)?[0-9a-f-]{36}$/i.test(code.textContent)) continue;
    const li = code.closest("li");
    if (!li.textContent.trim().startsWith("🔗") || !li.querySelector('a[href^="dsh:"], a[href^="antigravity:"]')) continue;
    code.classList.add("ad-block-id-hidden");
    cleanups.push(() => code.classList.remove("ad-block-id-hidden"));
  }
  const section = ctx?.getSectionInfo?.(el);
  const srcLines = section?.text ? section.text.replace(/\r\n/g, "\n").split("\n") : [];
  const srcGroups = section?.text ? aiRecordGroups(section.text, ids) : [];
  const agentNames = resolveKernelContext(plugin).tracking.agentShortNames || null;
  let sidsByBlock = null;
  const ownText = (li) => [...(li?.childNodes || [])]
    .filter((n) => n.nodeName !== "UL" && n.nodeName !== "OL")
    .map((n) => n.textContent)
    .join("")
    .trim();
  const SESSION_HREF_RE = /^(?:obsidian:\/\/agent-deck|claude:\/\/|codex:\/\/|workbuddy:\/\/|dsh:\/\/|antigravity:\/\/)/i;
  const ROUND_OR_SUMMARY_RE = /^\s*(?:(?:💬\s+)?(?:第\d+轮|Round\s+\d+)[：:]|💬\s+累计总结[：:]|💡\s*(?:旁问|Side Q)[：:])/;
  const KID_MARKER_RE = /^(?:⏱.*·\s*(?:子代理|side chat)\s*|🔗\s*(?:子代理|side chat)\s*)/;
  const isCompletedSubagentLi = (li, parentIsContainer) => {
    if (!li || li.id || li.dataset?.blockId) return false;
    const head = ownText(li);
    const matchesHeader = DONE_SUBAGENT_BODY_RE.test(head) || (Boolean(li.classList?.contains("is-checked")) && /^🤖(?:\s|$)/.test(head));
    if (!matchesHeader) return false;
    const descendants = [...(li.querySelectorAll?.("li") || [])];
    if (!descendants.length) return true;
    let hasKidMarker = false;
    for (const sub of descendants) {
      if (sub.id || sub.dataset?.blockId) return false;
      const subHead = ownText(sub);
      if (!RECORD_MARKER_BODY_RE.test(subHead) || ROUND_OR_SUMMARY_RE.test(subHead)) return false;
      if ([...(sub.querySelectorAll?.("a[href]") || [])].some((a) => SESSION_HREF_RE.test(a.getAttribute?.("href") || ""))) return false;
      if (KID_MARKER_RE.test(subHead)) hasKidMarker = true;
    }
    if (parentIsContainer && !hasKidMarker) return false;
    return true;
  };
  const markNestedLists = (lis) => {
    const marked = [];
    for (const li of lis) {
      for (const nested of li.querySelectorAll?.("ul, ol") || []) {
        if (!nested.dataset.adRecords) {
          nested.dataset.adRecords = "true";
          marked.push(nested);
        }
      }
    }
    return marked;
  };
  for (const list of el.querySelectorAll("li ul, li ol")) {
    if (list.dataset.adRecords) continue;
    const parent = list.parentElement.closest("li");
    if (!parent) continue;
    const own = ownText(parent);
    const parentIsContainer = /^🤖(?:\s|$)/.test(own);
    const parentLine = section && parent.dataset?.line != null ? (section.lineStart || 0) + Number(parent.dataset.line) : -1;
    const first = srcLines[parentLine >= 0 ? parentLine : (section?.lineStart || 0) + (Number(parent.dataset.line) || 0)];
    const key = parent.id || parent.dataset.blockId || (first && /\s\^([A-Za-z0-9-]+)\s*$/.exec(first)?.[1]);
    const sectionGroups = section ? srcGroups.filter((g) => g.line >= (section.lineStart || 0) && g.line <= (section.lineEnd ?? srcLines.length)) : [];
    const srcGroup = srcGroups.find((g) =>
      (key && (g.key === key || g.stableKey === key))
      || (parentLine >= 0 && g.line === parentLine)
    ) || (sectionGroups.length === 1 && !key && parentLine < 0 ? sectionGroups[0] : null);
    const tableByLine = new Map((srcGroup?.tableEntries || []).map((e) => [e.line, e]));
    const records = [...list.children].filter((li) => {
      if (li.nodeName !== "LI") return false;
      const liLine = section && li.dataset?.line != null ? (section.lineStart || 0) + Number(li.dataset.line) : -1;
      if (liLine >= 0 && tableByLine.has(liLine)) return true;
      const body = li.textContent.trim();
      if (srcGroup && liLine >= 0 && /^(?:❓|✍️)(?:\s|$)/.test(body)) return false;
      return (!li.querySelector("ul, ol") && !li.id && !li.dataset.blockId && !/^(?:✍️|❓)(?:\s|$)/.test(body) && RECORD_MARKER_BODY_RE.test(body))
        || isCompletedSubagentLi(li, parentIsContainer);
    });
    const duplicate = srcGroup ? (resolveKernelContext(plugin).delegation.redundantSessionLink?.(srcGroup, srcLines) ?? -1) : -1;
    const tableAll = srcGroup ? (srcGroup.tableEntries || []).filter((e) => e.line !== duplicate) : [];
    const isTopLevel = Boolean(srcGroup?.topLevel) && tableAll.length > 0;
    const viewMode = isTopLevel ? recordViewMode(resolveKernelContext(plugin).host.settings, srcGroup) : "outline";

    if (viewMode !== "outline" && srcGroup) {
      list.dataset.adRecords = "true";
      const startsOpen = recordStartsOpen(mode, srcGroup);
      let open = recordIsOpen(resolveKernelContext(plugin).host.settings, mode, srcGroup);
      const doc = list.ownerDocument;
      const button = recordControl(doc, tableAll.length, open, mode);
      const hiddenEntryLines = new Set((srcGroup.tableEntries || []).map((e) => e.line));
      const hiddenLis = [];
      const directLis = [...list.children].filter((c) => c.nodeName === "LI");
      for (const li of directLis) {
        const liLine = section && li.dataset?.line != null ? (section.lineStart || 0) + Number(li.dataset.line) : -1;
        const isAiLi = (liLine >= 0 && hiddenEntryLines.has(liLine))
          || RECORD_MARKER_BODY_RE.test(li.textContent.trim())
          || isCompletedSubagentLi(li, parentIsContainer);
        if (isAiLi) {
          li.classList.add("ad-record-hidden");
          hiddenLis.push(li);
        }
      }
      const markedNested = markNestedLists(hiddenLis);
      const hideWholeList = directLis.length > 0 && hiddenLis.length === directLis.length;
      if (hideWholeList) list.classList.add("ad-record-hidden");

      const viewHost = doc.createElement("div");
      viewHost.className = "ad-record-reading-host";
      const renderView = () => {
        const visibleEntries = visibleTableEntries(srcGroup, srcLines, mode, open, duplicate);
        const rows = buildGroupTableRows(srcGroup, visibleEntries, srcLines, plugin, {
          includeTime: viewMode === "timeline",
          blockMap: viewMode === "timeline" ? (sidsByBlock ||= blockSessionMap(plugin)) : null,
          agentNames,
        });
        const widget = new RecordViewWidget(plugin, viewMode, srcGroup.key, srcGroup.line, rows, tableAll.length, open, mode, ctx?.sourcePath || "", {
          readOnly: true,
          indentDepth: recordIndentDepth(srcLines, srcGroup),
          parentTitle: parentTaskTitle(srcLines[srcGroup.line]),
          onExpand: () => {
            open = true;
            rememberOpen(plugin, srcGroup.key, true, startsOpen, srcGroup.stableKey);
            renderView();
          },
        });
        const nextDom = widget.toDOM({ dom: { ownerDocument: doc } });
        viewHost.replaceChildren(nextDom);
        syncRecordControl(button, tableAll.length, open, mode);
      };
      button.onclick = () => {
        open = !open;
        rememberOpen(plugin, srcGroup.key, open, startsOpen, srcGroup.stableKey);
        renderView();
      };
      const paragraph = parent.querySelector(":scope > p");
      if (paragraph) paragraph.appendChild(button); else list.parentNode.insertBefore(button, list);
      list.parentNode.insertBefore(viewHost, list);
      renderView();
      cleanups.push(() => {
        viewHost.remove();
        button.remove();
        if (hideWholeList) list.classList.remove("ad-record-hidden");
        for (const li of hiddenLis) li.classList.remove("ad-record-hidden");
        for (const nested of markedNested) delete nested.dataset.adRecords;
        delete list.dataset.adRecords;
      });
      continue;
    }

    const bound = records.some((li) => /^🔗\s|^💬\s+累计总结[：:]/.test(li.textContent.trim()));
    if (!records.length || !(bound || isDeckBlockId(key) || ids.has(key) || own.includes("🤖") || isDeckBlockId(parent.id) || ids.has(parent.id) || ids.has(parent.dataset.blockId))) continue;
    list.dataset.adRecords = "true";
    const markedNested = markNestedLists(records);
    const summaries = records.filter((li) => /^💬\s+累计总结[：:]/.test(li.textContent.trim()));
    const done = /^(?:DONE|CANCELED|CANCELLED|FAILED)\b/i.test(parent.textContent.trim());
    // Map rendered list items back to raw Markdown lines so Reading View preserves <!-- ad-pin -->.
    const pinnedSet = new Set();
    const subtreeMap = {};
    const recordLineNums = records.map((li, i) => {
      const explicit = li.dataset?.line != null ? (section?.lineStart || 0) + Number(li.dataset.line) : -1;
      const lineNum = explicit >= 0 && explicit < srcLines.length ? explicit : (srcGroup?.records?.[i] ?? -1);
      const entry = lineNum >= 0 ? tableByLine.get(lineNum) : null;
      const subLines = lineNum >= 0 ? (entry?.lineNumbers?.length > 1 ? entry.lineNumbers : srcGroup?.recordSubtrees?.[lineNum]) : null;
      if (subLines?.length > 1) subtreeMap[i] = subLines;
      if (lineNum >= 0 && (hasPinMarker(srcLines[lineNum]) || subLines?.some((k) => hasPinMarker(srcLines[k])))) pinnedSet.add(i);
      return lineNum;
    });
    // The selection helper works on line numbers, so the DOM list is indexed.
    const texts = records.map((li) => ownText(li));
    const group = { key, records: records.map((_, i) => i), summaries: summaries.map((li) => records.indexOf(li)), state: done ? "done" : "doing" };
    const startsOpen = recordStartsOpen(mode, group);
    let open = recordIsOpen(resolveKernelContext(plugin).host.settings, mode, group);
    const button = recordControl(list.ownerDocument, records.length, open, mode);
    const update = () => {
      const kept = open ? group.records : visibleRecords(group, texts, mode, pinnedSet);
      for (const [i, li] of records.entries()) {
        const pinned = pinnedSet.has(i);
        const multi = Boolean(subtreeMap[i]?.length > 1 || li.querySelectorAll("p, pre, ul, ol, blockquote, h1, h2, h3, h4, h5, h6, br").length > 1);
        li.classList.add("ad-record-item");
        li.classList.toggle("ad-record-pinned", pinned);
        li.classList.toggle("ad-record-hidden", !kept.includes(i));
        li.classList.toggle("ad-record-brief-clamped", !open && isBriefRecord(texts[i]));
        li.classList.toggle("ad-record-multiline-clamped", !open && kept.includes(i) && multi);
      }
      syncRecordControl(button, records.length, open, mode);
    };
    // 阅读视图的条目也不放行内 📌：右键菜单里既有 Pin 也有委派。
    const menuAbort = new AbortController();
    for (const [i, li] of records.entries()) {
      const line = recordLineNums[i];
      if (!(line >= 0)) continue;
      li.addEventListener("contextmenu", (e) => {
        e.preventDefault();
        e.stopPropagation();
        resolveKernelContext(plugin).delegation?.recordRowMenu?.(e, { path: ctx?.sourcePath, line });
      }, { signal: menuAbort.signal });
    }
    button.onclick = () => { open = !open; rememberOpen(plugin, key, open, startsOpen); update(); };
    const paragraph = parent.querySelector(":scope > p");
    if (paragraph) paragraph.appendChild(button); else list.parentNode.insertBefore(button, list);
    update();
    cleanups.push(() => { menuAbort.abort(); for (const li of records) li.classList.remove("ad-record-hidden", "ad-record-item", "ad-record-brief-clamped", "ad-record-multiline-clamped", "ad-record-pinned"); for (const nested of markedNested) delete nested.dataset.adRecords; button.remove(); delete list.dataset.adRecords; });
  }
  return () => cleanups.forEach((cleanup) => cleanup());
}
