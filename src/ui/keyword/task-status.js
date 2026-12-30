import { Menu, Notice } from "obsidian";
import * as J from "../../journal/index.js";
import { collectSelectedRootLines, itemLineFor, parentItem, contentSpan, groupRowsEdit, frontmatterEnd, ignoredMarkdownLines, indentedCodeBlockLines } from "../../core/outline.js";
import { t } from "../../i18n.js";
import { readObsidianTasksStatuses } from "../../host/host-bridge.js";
import { createKeywordIconEl } from "./keyword-icons.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { enableMenuSafeTriangle } from "../ui-primitives.js";

export { itemLineFor, parentItem, contentSpan, groupRowsEdit };

const EXTRA_STATE_KWS = ["YES", "NO", "MAYBE", "ARCHIVED"];
const isValidStatusKeyword = (kw) => kw === "todo4AI" || /^[A-Z][A-Z0-9_-]*$/.test(kw);

function knownTaskKeywords(app = null) {
  const words = new Set([...J.TASK_KWS.split("|"), ...EXTRA_STATE_KWS]);
  for (const p of Object.values(app?.plugins?.plugins || {})) {
    for (const [key, value] of Object.entries(p?.settings || {})) {
      if (/^additional.*Keywords$/.test(key) && Array.isArray(value)) {
        for (const kw of value) {
          if (/^[A-Z][A-Z0-9_-]*$/.test(kw)) words.add(kw);
        }
      }
    }
  }
  return words;
}

export function replaceTaskStatus(raw, keyword, { knownKeywords = null, taskStatuses } = {}) {
  if (!isValidStatusKeyword(keyword)) return null;
  return J.rewriteTaskLineStatus(raw, keyword, {
    requireExistingKeyword: true,
    knownKeywords: knownKeywords || knownTaskKeywords(),
    taskStatuses,
  });
}

/** Set, replace, or clear ("") a task status keyword on any list item line. */
export function setTaskLineStatus(raw, keyword, { knownKeywords = null, taskStatuses } = {}) {
  if (keyword !== "" && !isValidStatusKeyword(keyword)) return null;
  return J.rewriteTaskLineStatus(raw, keyword, {
    knownKeywords: knownKeywords || knownTaskKeywords(),
    taskStatuses,
  });
}

export function selectionLineRanges(doc, selection) {
  const ranges = selection?.ranges?.length ? selection.ranges : (selection ? [selection] : []);
  return ranges.map((r) => {
    const fromLine = doc.lineAt(r.from).number - 1;
    let toLine = doc.lineAt(r.to).number - 1;
    if (toLine > fromLine && r.to === doc.line(toLine + 1).from) toLine -= 1;
    return { fromLine, toLine };
  });
}

export function selectedTaskLines(doc, selection) {
  if (!doc || !selection) return [];
  const text = doc.toString();
  const lines = text.split("\n");
  const fenced = J.fencedLines(lines);
  return collectSelectedRootLines(lines, selectionLineRanges(doc, selection), {
    fenced,
    skipLine: (line) => J.RECORD_LINE_RE.test(line),
  });
}

export function locateStatusTask(text, target) {
  const lines = String(text || '').replace(/\r\n/g, '\n').split('\n');
  const bodyStart = frontmatterEnd(lines, { requireClosed: true, requireKey: true });
  const ignored = ignoredMarkdownLines(lines, bodyStart);
  const indented = indentedCodeBlockLines(lines, bodyStart, ignored);
  const wantRaw = String(target?.raw || '').replace(/\r$/, '');
  const id = J.blockIdOf(wantRaw);
  const hits = lines.flatMap((raw, n) => n >= bodyStart && !ignored.has(n) && !indented.has(n) && J.LIST_RE.test(raw) && (id ? J.blockIdOf(raw) === id : raw === wantRaw) ? [n] : []);
  if (hits.length === 1) return hits[0];
  if (hits.length > 1 && Number.isInteger(target?.line) && hits.includes(target.line) && lines[target.line] === wantRaw) return target.line;
  return -1;
}

function liveSourceViewForTarget(plugin, target) {
  const host = resolveKernelContext(plugin).host;
  const v = target?.view;
  if (v && v.file?.path === target?.path && typeof v.editor?.getValue === "function" && (!v.getMode || v.getMode() === "source")) return v;
  const source = host.sourceViewForPath ? host.sourceViewForPath(target.path) : null;
  return source && typeof source.editor?.getValue === "function" ? source : null;
}

export function suggestedStatus(settings, usage, text, n) {
  const lines=String(text || '').replace(/\r\n/g, '\n').split('\n'), owners=J.ownersOf(lines), ids=new Set();
  for (let i=n+1;i<lines.length;i++) {
    if (lines[i].trim() && J.width(lines[i])<=J.width(lines[n])) break;
    const link=owners[i]===n && J.parseLink(lines[i]);if(link)ids.add(link.sid);
  }
  const bid=J.blockIdOf(lines[n]);
  if(bid)for(const day of Object.values(settings.autoLogState||{}))for(const [sid,r] of Object.entries(day||{}))if(r?.blockId===bid&&!r.skip&&!r.gone)ids.add(sid);
  if(!ids.size)return '';
  const isArchived = sid => typeof usage?.isArchived === 'function' ? usage.isArchived(sid) : Boolean(usage?.archived?.has(sid) || usage?.archivedClaude?.has(sid) || usage?.meta?.get?.(sid)?.archived);
  if(settings.autoLogArchiveDone!==false && [...ids].every(isArchived))return 'DONE';
  const states=[...ids].map(sid=>usage.meta.get(sid)?.state).filter(Boolean);
  if(states.some(state=>['run','running','starting'].includes(state)))return 'DOING';
  return states.map(state=>J.STATE_KW[state]).find(Boolean)||'';
}

export async function applyStatusChoice(plugin, target, keyword, { allowCheckboxOnly = false, validate = null, keepIds = null, now = Date.now() } = {}) {
  const settings=resolveKernelContext(plugin).host.settings;
  const app=resolveKernelContext(plugin).host.app;
  const taskStatuses = await readObsidianTasksStatuses(app);
  let id=J.blockIdOf(target.raw);
  if (!id && resolveKernelContext(plugin).delegation.taskBlockId && !J.DONE_KWS.includes(keyword)) {
    const text=await resolveKernelContext(plugin).host.readNote(target.path), n=locateStatusTask(text,target);
    if(n<0)throw new Error(t('任务已变化，请重新点击状态关键词'));
    const link=J.linkUnder(String(text || '').replace(/\r\n/g, '\n').split('\n'),n), task=J.kwLine(target.raw);
    if(link || task?.body.startsWith('🤖'))id=await resolveKernelContext(plugin).delegation.taskBlockId(link?.sid || "",link?.agent || "",task.body.replace(/^🤖\s*/,""));
  }
  let previous, changed=false;
  const transform=text=>{
    validate?.(text);
    const crlf=/\r\n/.test(text);
    const n=locateStatusTask(text,target);
    if(n<0)throw new Error(t('任务已变化，请重新点击状态关键词'));
    const lines=String(text || '').replace(/\r\n/g, '\n').split('\n');
    const link=J.linkUnder(lines,n);
    id ||= J.makeBlockId(link?.sid || "", link?.agent);
    const next=keyword || suggestedStatus(settings,resolveKernelContext(plugin).tracking.usage,text,n);
    if(!next)throw new Error(t('没有可跟随的会话状态'));
    const rewrite = allowCheckboxOnly ? setTaskLineStatus : replaceTaskStatus;
    const raw=rewrite(lines[n],next,{knownKeywords:knownTaskKeywords(app),taskStatuses});
    if(!raw)throw new Error(t('任务已变化，请重新点击状态关键词'));
    previous=settings.manualTaskStates?.[id];
    const locks=settings.manualTaskStates ||= {};
    if(keyword)locks[id]=next;else delete locks[id];
    changed=true;
    lines[n]=J.ensureBlockId(raw,id).line;
    if (J.DONE_KWS.includes(next)) {
      resolveKernelContext(plugin).journal.journalSync?.finalizeTaskClock?.(lines, n);
      J.markDoneCleanupPending(settings, [id, link?.sid], now);
    } else {
      J.clearDoneCleanupPending(settings, [id, link?.sid]);
    }
    const resolvedKeepIds = typeof keepIds === "function" ? keepIds(text, lines, n) : keepIds;
    const deferIds = J.collectDeferredCleanupIds({ cfg: settings, now });
    const cleaned = J.cleanCompletedIdentifiers(lines.join('\n'), undefined, resolvedKeepIds, taskStatuses, { deferIds });
    return crlf ? cleaned.replace(/\n/g, '\r\n') : cleaned;
  };
  try {
    const host=resolveKernelContext(plugin).host;
    const view=liveSourceViewForTarget(plugin,target)||(host.sourceViewForPath?null:host.viewForPath(target.path));
    if(view){const before=view.editor.getValue();const after=transform(before);const diff=J.diffLines(before,after);if(diff)view.editor.transaction({changes:[diff]});}
    else {const file=resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(target.path);if(!file)throw new Error(t('任务已变化，请重新点击状态关键词'));await resolveKernelContext(plugin).host.app.vault.process(file,transform);}
  } catch(error) {
    if(changed){if(previous===undefined)delete settings.manualTaskStates[id];else settings.manualTaskStates[id]=previous;}
    throw error;
  }
  await resolveKernelContext(plugin).host.saveSettings();resolveKernelContext(plugin).ui.refreshUI();
}

export async function applyBatchStatusChoice(plugin, editor, lineNumbers, keyword, { now = Date.now() } = {}) {
  const unique = [...new Set((lineNumbers || []).filter((n) => Number.isInteger(n) && n >= 0))].sort((a, b) => a - b);
  if (!unique.length || !editor) return 0;
  const settings = resolveKernelContext(plugin).host.settings || {};
  const app = resolveKernelContext(plugin).host.app;
  const known = knownTaskKeywords(app);
  const before = editor.getValue();
  const taskStatuses = keyword === "DONE" ? await readObsidianTasksStatuses(app) : undefined;
  if (editor.getValue() !== before) throw new Error(t('任务已变化，请重新点击状态关键词'));
  const lines = before.split("\n");
  const rollbacks = [];
  let updatedCount = 0;

  for (const n of unique) {
    if (n >= lines.length || !J.LIST_RE.test(lines[n] || "")) continue;
    const rawLine = lines[n];
    const nextKw = keyword === null ? suggestedStatus(settings, resolveKernelContext(plugin).tracking.usage, before, n) : keyword;
    if (keyword === null && !nextKw) continue;
    const replaced = setTaskLineStatus(rawLine, nextKw, { knownKeywords: known, taskStatuses });
    if (!replaced || replaced === rawLine) continue;

    let id = J.blockIdOf(rawLine);
    const link = J.linkUnder(lines, n);
    const task = J.kwLine(rawLine);
    const isAi = Boolean(id || link || task?.body?.startsWith("🤖"));
    let finalLine = replaced;
    if (isAi) {
      id ||= J.makeBlockId(link?.sid || "", link?.agent);
      rollbacks.push([id, settings.manualTaskStates?.[id]]);
      const locks = (settings.manualTaskStates ||= {});
      if (keyword) locks[id] = nextKw;
      else delete locks[id];
      if (J.DONE_KWS.includes(nextKw)) J.markDoneCleanupPending(settings, [id, link?.sid], now);
      else J.clearDoneCleanupPending(settings, [id, link?.sid]);
      if (nextKw !== "") finalLine = J.ensureBlockId(replaced, id).line;
    }
    lines[n] = finalLine;
    updatedCount += 1;
  }

  if (!updatedCount) {
    if (keyword === null) throw new Error(t("没有可跟随的会话状态"));
    return 0;
  }

  const deferIds = J.collectDeferredCleanupIds({ cfg: settings, now });
  const after = J.cleanCompletedIdentifiers(lines.join("\n"), undefined, null, taskStatuses, { deferIds });
  try {
    const diff = J.diffLines(before, after);
    if (diff) {
      if (typeof editor.transaction === "function") editor.transaction({ changes: [diff] });
      else if (editor.cm) editor.cm.dispatch({ changes: { from: editor.posToOffset(diff.from), to: editor.posToOffset(diff.to), insert: diff.text } });
    }
  } catch (error) {
    for (const [id, prev] of rollbacks) {
      if (prev === undefined) delete settings.manualTaskStates[id];
      else settings.manualTaskStates[id] = prev;
    }
    throw error;
  }
  await resolveKernelContext(plugin).host.saveSettings?.();
  resolveKernelContext(plugin).ui.refreshUI?.();
  return updatedCount;
}

const STATUS_MENU_GROUPS = [
  ["TODO", "DOING", "PAUSED", "DONE"],
  ["CANCELLED", "FAILED", "SUSPENDED"],
  ["LATER", "WAITING"],
];

function enableStyledMenu(menu) {
  menu?.setUseNativeMenu?.(false);
  menu?.dom?.classList?.add?.("ad-status-menu");
  enableMenuSafeTriangle(menu);
  return menu;
}

function addKeywordItem(menu, keyword, { currentKeyword = "", onChoose }) {
  menu.addItem((item) => {
    item
      .setTitle(keyword)
      .setChecked(Boolean(currentKeyword && keyword === currentKeyword))
      .onClick(() => onChoose(keyword));
    item.dom?.setAttribute?.("data-ad-kw", keyword);
    const iconSlot = item.dom?.querySelector?.(".menu-item-icon");
    const svg = iconSlot ? createKeywordIconEl(keyword, iconSlot.ownerDocument) : null;
    if (svg) iconSlot.appendChild(svg);
  });
}

/** Open the shared grouped Logseq/TODOseq keyword menu at a mouse event or screen position. */
export function openKeywordStatusMenu(plugin, {
  currentKeyword = "",
  suggested = "",
  hasSuggested = false,
  allowClear = false,
  includeAiSubmenu = true,
  includeAutoFollow = Boolean(suggested || hasSuggested || allowClear),
  header = "",
  event = null,
  position = null,
  onChoose,
} = {}) {
  const menu = enableStyledMenu(new Menu());
  if (header) {
    menu.addItem((item) => item.setTitle(header).setDisabled(true));
    menu.addSeparator();
  }
  const pos = position || (event ? { x: event.clientX ?? 120, y: event.clientY ?? 120 } : { x: 120, y: 120 });
  appendStatusChoices(menu, plugin, {
    currentKeyword,
    suggested,
    hasSuggested,
    allowClear,
    includeAiSubmenu,
    includeAutoFollow,
    position: pos,
    onChoose: (kw) => onChoose?.(kw),
  });
  if (event && typeof menu.showAtMouseEvent === "function") menu.showAtMouseEvent(event);
  else menu.showAtPosition(pos);
  return menu;
}

/** Populate an existing Menu (or Obsidian submenu) with the canonical grouped status items. */
export function populateKeywordStatusMenu(menu, plugin, opts = {}) {
  enableStyledMenu(menu);
  appendStatusChoices(menu, plugin, opts);
  return menu;
}

function appendStatusChoices(menu, plugin, {
  currentKeyword = "",
  suggested = "",
  hasSuggested = false,
  allowClear = false,
  includeAiSubmenu = true,
  includeAutoFollow = true,
  onChoose,
  position,
}) {
  menu?.dom?.classList?.add?.("ad-status-menu");
  for (let gi = 0; gi < STATUS_MENU_GROUPS.length; gi += 1) {
    if (gi > 0) menu.addSeparator();
    for (const keyword of STATUS_MENU_GROUPS[gi]) {
      addKeywordItem(menu, keyword, { currentKeyword, onChoose });
    }
  }
  if (includeAiSubmenu) {
    menu.addSeparator();
    const aiKeywords = [...J.AGENT_KWS];
    menu.addItem((item) => {
      item.setTitle(t("AI 状态"));
      if (typeof item.setSubmenu === "function") {
        const sub = item.setSubmenu();
        if (menu.useNativeMenu === false) sub?.setUseNativeMenu?.(false);
        sub?.dom?.classList?.add?.("ad-status-menu");
        for (const kw of aiKeywords) addKeywordItem(sub, kw, { currentKeyword, onChoose });
      } else {
        item.onClick(() => {
          const sub = enableStyledMenu(new Menu());
          for (const kw of aiKeywords) addKeywordItem(sub, kw, { currentKeyword, onChoose });
          sub.showAtPosition(position);
        });
      }
    });
  }
  if (allowClear || includeAutoFollow) {
    menu.addSeparator();
    if (allowClear) {
      menu.addItem((item) => item.setTitle(t("清除状态关键词")).onClick(() => onChoose("")));
    }
    if (includeAutoFollow) {
      menu.addItem((item) =>
        item
          .setTitle(suggested ? t("恢复自动跟随：{state}", { state: suggested }) : hasSuggested ? t("恢复自动跟随") : t("没有可跟随的会话状态"))
          .setDisabled(!suggested && !hasSuggested)
          .onClick(() => onChoose(null)),
      );
    }
  }
}

export function populateBatchStatusMenu(menu, plugin, editor, lineNumbers, position = { x: 0, y: 0 }) {
  const before = editor.getValue();
  const hasSuggested = lineNumbers.some((n) => Boolean(suggestedStatus(resolveKernelContext(plugin).host.settings || {}, resolveKernelContext(plugin).tracking.usage || { meta: new Map() }, before, n)));
  appendStatusChoices(menu, plugin, {
    hasSuggested,
    allowClear: true,
    position,
    onChoose: (kw) =>
      applyBatchStatusChoice(plugin, editor, lineNumbers, kw)
        .then((count) => { if (count && lineNumbers.length > 1) new Notice(t("已更新 {n} 个块的状态", { n: count })); })
        .catch((error) => new Notice(error.message)),
  });
}

export function openBatchStatusMenu(plugin, editor, position = null) {
  const cm = editor?.cm;
  const lineNumbers = cm ? selectedTaskLines(cm.state.doc, cm.state.selection) : [];
  if (!lineNumbers.length) {
    new Notice(t("请先选中要调整状态的列表项"));
    return null;
  }
  let pos = position;
  if (!pos && cm) {
    const coords = cm.coordsAtPos?.(cm.state.selection.main.head);
    pos = coords ? { x: coords.left, y: coords.bottom } : { x: 120, y: 120 };
  }
  const menu = enableStyledMenu(new Menu());
  menu.addItem((item) =>
    item.setTitle(lineNumbers.length > 1 ? t("批量调整 {n} 个块的任务状态", { n: lineNumbers.length }) : t("调整当前块的任务状态")).setDisabled(true),
  );
  menu.addSeparator();
  populateBatchStatusMenu(menu, plugin, editor, lineNumbers, pos);
  menu.showAtPosition(pos || { x: 120, y: 120 });
  return menu;
}

async function statusMenu(plugin,target,position) {
  const host=resolveKernelContext(plugin).host;
  const liveView=liveSourceViewForTarget(plugin,target);
  const text=liveView?liveView.editor.getValue():await host.readNote(target.path), n=locateStatusTask(text,target);
  if(n<0)return new Notice(t('任务已变化，请重新点击状态关键词'));
  const view=liveView||host.viewForPath?.(target.path);
  const cm=view?.editor?.cm;
  const selected=cm ? selectedTaskLines(cm.state.doc, cm.state.selection) : [];
  if (view?.editor && selected.length >= 2 && selected.includes(n)) {
    return openBatchStatusMenu(plugin, view.editor, position);
  }
  const suggested=suggestedStatus(resolveKernelContext(plugin).host.settings,resolveKernelContext(plugin).tracking.usage,text,n), menu=enableStyledMenu(new Menu());
  const choose=keyword=>applyStatusChoice(plugin,target,keyword).catch(error=>new Notice(error.message));
  menu.addItem(item=>item.setTitle(J.isManualTask(resolveKernelContext(plugin).host.settings,text.split('\n')[n])?t('人工管理：AI 不覆盖此任务状态'):(suggested?t('状态由会话自动同步'):t('选择一个任务状态'))).setDisabled(true));
  menu.addSeparator();
  appendStatusChoices(menu, plugin, { currentKeyword: target.keyword, suggested, position, onChoose: choose });
  menu.showAtPosition(position);
}

export function registerTaskStatusMenu(plugin) {
  // Source positions in reading view are attached only when list structures match exactly.
  resolveKernelContext(plugin).host.registerMarkdownPostProcessor((el,ctx)=>{
    const section=ctx.getSectionInfo(el);if(!section)return;
    const lines=section.text.replace(/\r\n/g,'\n').split('\n'),fenced=J.fencedLines(lines),source=[];
    for(let n=section.lineStart;n<=section.lineEnd;n++)if(!fenced.has(n)&&J.LIST_RE.test(lines[n]||''))source.push(n);
    const items=[...el.querySelectorAll('li')];if(items.length!==source.length)return;
    items.forEach((li,i)=>{li.dataset.adStatusPath=ctx.sourcePath;li.dataset.adStatusRaw=lines[source[i]];li.dataset.adStatusLine=String(source[i]);});
  });
  const locate=element=>{
    const keyword=element?.closest?.('[data-task-keyword]');if(!keyword)return null;
    let target=null;
    resolveKernelContext(plugin).host.app.workspace.iterateAllLeaves(leaf=>{
      const view=leaf.view,cm=view.editor?.cm;
      if(!cm||!view.file||!cm.dom.contains(keyword))return;
      const line=cm.state.doc.lineAt(cm.posAtDOM(keyword));
      if(J.fencedLines(cm.state.doc.toString().split('\n')).has(line.number-1))return;
      target={path:view.file.path,raw:line.text,line:line.number-1,view,keyword:keyword.dataset.taskKeyword};
    });
    if(!target){const li=keyword.closest('li[data-ad-status-path]');if(li){const ln=Number(li.dataset.adStatusLine);target={path:li.dataset.adStatusPath,raw:li.dataset.adStatusRaw,...(Number.isInteger(ln)&&ln>=0?{line:ln}:{}),keyword:keyword.dataset.taskKeyword};}}
    const matched = target && J.extractTaskStatusToken(target.raw);
    return matched && matched.toUpperCase() === String(target.keyword || "").toUpperCase() ? target : null;
  };
  if (typeof document !== "undefined") {
    const host = resolveKernelContext(plugin).host;
    let touchPending = null;
    let lastTouchHandledAt = 0;
    host.registerDomEvent(document, "touchstart", (event) => {
      if (event.touches && event.touches.length !== 1) { touchPending = null; return; }
      const target = locate(event.target);
      const t0 = event.touches?.[0];
      touchPending = target && t0 ? { x: t0.clientX, y: t0.clientY, target, at: Date.now() } : null;
    }, { capture: true, passive: true });
    host.registerDomEvent(document, "touchcancel", () => { touchPending = null; }, true);
    host.registerDomEvent(document, "touchend", (event) => {
      const pending = touchPending;
      touchPending = null;
      const tEnd = event.changedTouches?.[0];
      if (!pending || !tEnd || Date.now() - pending.at > 600) return;
      if (Math.hypot(tEnd.clientX - pending.x, tEnd.clientY - pending.y) >= 10) return;
      const target = locate(event.target) || pending.target;
      if (!target) return;
      lastTouchHandledAt = Date.now();
      event.preventDefault();
      event.stopImmediatePropagation();
      const rect = event.target?.getBoundingClientRect?.();
      const position = { x: tEnd.clientX || rect?.left || 0, y: tEnd.clientY || rect?.bottom || 0 };
      statusMenu(plugin, target, position).catch((error) => new Notice(error.message));
    }, { capture: true, passive: false });
    for (const type of ["mousedown", "click", "keydown"]) host.registerDomEvent(document, type, (event) => {
      if (type === "keydown" && !["Enter", " "].includes(event.key)) return;
      if (type !== "keydown" && event.button !== 0) return;
      const target = locate(event.target); if (!target) return;
      event.preventDefault(); event.stopImmediatePropagation();
      if (type !== "keydown" && Date.now() - lastTouchHandledAt < 500) return;
      if (type !== "mousedown") { const rect = event.target.getBoundingClientRect?.(); const position = { x: event.clientX || rect?.left || 0, y: event.clientY || rect?.bottom || 0 }; statusMenu(plugin, target, position).catch((error) => new Notice(error.message)); }
    }, true);
  }
}
