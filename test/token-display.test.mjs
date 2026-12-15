import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as J from '../src/journal.js';
import { dayKeyToday, journalPath } from '../src/constants.js';
import { buildLineProgressInfo } from '../src/external-state.js';
import { loadPluginBundle } from './helpers/load-plugin.mjs';

const { nautilusOwnsLine, lineMap, buildDecorations } = await loadPluginBundle(
  "export { nautilusOwnsLine, lineMap } from './src/note-sessions.js'; export { buildDecorations } from './src/ui/editor/editor.js';",
);
const sid = '11111111-2222-4333-8444-555555555555';

test('editor keeps its token display when the progress provider cannot represent the bound session', () => {
  const n = { settings: { lineProgress: true, showAi: true }, lineStatus: () => null };
  const p = { settings: {}, app: { plugins: { plugins: { 'nautilus-spiral': n } } } };
  const raw = '- DOING 🤖 测试 ^agy-journal-cleanup-0123456789';
  const s = { sid, agent: 'codex', tokens: 1234 };
  assert.equal(nautilusOwnsLine(p, raw, s), false);
  n.lineStatus = () => ({ sid: 'other-session', tok: 1234 });
  assert.equal(nautilusOwnsLine(p, raw, s), false);
  n.lineStatus = () => ({ sid, tok: 0 });
  assert.equal(nautilusOwnsLine(p, raw, s), false);
  assert.equal(nautilusOwnsLine(p, raw, s, false), true, 'background progress yields to the same session even without token data');
  n.lineStatus = () => ({ sid, tok: 1234 });
  assert.equal(nautilusOwnsLine(p, raw, s), true);
});

test('inactive session metadata retains token counts on both linked and automatic task lines', () => {
  const settings = {};
  settings.autoLogState = { [dayKeyToday(settings)]: { [sid]: { blockId: 'agy-journal-cleanup-0123456789' } } };
  const p = {
    settings,
    jobs: {},
    _lineMaps: {},
    usage: { meta: new Map([[sid, { sid, agent: 'codex', state: 'quiet', out: 100, fresh: 200, cached: 1000 }]]), liveSessions: () => [] },
  };
  const auto = { toString: () => '- DOING 🤖 测试 ^agy-journal-cleanup-0123456789' };
  assert.equal(lineMap(p, 'auto.md', auto).sessionByParent.get(0).tokens, 300);
  const linked = { toString: () => '- DOING 🤖 测试\n' + J.linkLine('  ', 'codex', '测试', sid) };
  assert.equal(lineMap(p, 'linked.md', linked).sessionByParent.get(0).tokens, 300);
});

test('an automatic record keeps its conversation link across journal dates and cache rebuilds', () => {
  const settings = { autoLogState: { '2020_01_01': { [sid]: { blockId: 'ad-historic', agent: 'codex' } } } };
  const meta = new Map([[sid, { sid, agent: 'codex', state: 'wait', turns: 4, tokens: 310000 }]]);
  const p = { settings, jobs: {}, _lineMaps: {}, usage: { meta, liveSessions: () => [] } };
  const doc = { toString: () => '- TOREVIEW 🤖 旧日记录 ^ad-historic' };
  const read = () => lineMap(p, 'old.md', doc).sessionByParent.get(0);
  assert.equal(read()?.tokens, 310000);
  meta.clear();
  assert.equal(read()?.sid, sid);
  assert.equal(read()?.agent, 'codex');
  assert.equal(read()?.tokens, 0);
  assert.equal(buildLineProgressInfo(p, doc.toString(), [doc.toString()], 0, read())?.sid, sid, 'the fallback still renders a clickable progress row');
});

test('today continuation follows its own live session without becoming an actionable task', () => {
  const blockId = 'codex-ref-' + J.shortSessionId(sid);
  const settings = { journalFolder: 'Daily', autoLogState: { past: {
    [sid]: { blockId, agent: 'codex', crossDayLinked: true },
  } } };
  const live = { sid, agent: 'codex', turns: 14, step: 'exec', state: 'run', lastAt: Date.now() };
  const p = { settings, app: {}, jobs: {}, _lineMaps: {}, usage: {
    meta: new Map([[sid, live]]), liveSessions: () => [live],
  } };
  const raw = J.crossDayRefLine({ sid, blockId, originBase: 'old', title: 'Example 90%', agent: 'codex' });
  const doc = { toString: () => [raw, '```', raw, '```', raw.replace(blockId, 'different')].join('\n') };
  const path = journalPath(p.app, settings);
  const read = () => lineMap(p, path, doc);
  assert.equal(read().sessionByParent.size, 0);
  assert.equal(read().progressByRef.size, 1);
  const info = () => buildLineProgressInfo(p, raw, read().lines, 0, read().progressByRef.get(0));
  assert.match(info().tail, /14.*exec/);
  assert.equal(info().pct, null);
  live.state = 'wait';
  live.turns = 15;
  assert.match(info().tail, /15/);
  assert.doesNotMatch(info().tail, /exec/);

  // Archived continuation stays quiet (no 100% progress bar) while non-archived stays active
  let hiddenSid = true;
  p.usage.hidden = (id) => hiddenSid && id === sid;
  assert.equal(info(), null, 'archived continuation suppresses the 100% progress bar');
  hiddenSid = false;
  assert.match(info().tail, /15/);
  delete p.usage.hidden;

  assert.equal(J.isPausedLine('- PAUSED 🤖 暂停的任务'), true);
  assert.equal(J.isPausedLine('- WAITING 等回复'), true);
  assert.equal(J.isPausedLine('- DOING 进行中'), false);
  assert.equal(J.isPausedLine('- DONE 已完成'), false);

  assert.equal(lineMap(p, 'old.md', doc).progressByRef.size, 0);
  settings.autoLogState.past[sid].gone = true;
  assert.equal(read().progressByRef.size, 0);
});

test('continuation progress forwards attached job, survives rescan window, supports ordered lists, and keeps widget DOM reuse safe', () => {
  const blockId = 'codex-ref-' + J.shortSessionId(sid);
  const settings = { showEditorPills: true, dragGrip: true, journalFolder: 'Daily', autoLogState: { past: {
    [sid]: { blockId, agent: 'codex', crossDayLinked: true },
  } } };
  const job = { id: 'job-cont-1', sessionId: sid, agent: 'codex', state: 'needs-approval', step: 'apply_patch', tokens: 240000 };
  const opened = [];
  const actions = [];
  const p = {
    settings,
    app: {},
    editorInfoField: 'editorInfo',
    jobs: { [job.id]: job },
    _lineMaps: {},
    _rescanMeta: new Map([[sid, { sid, agent: 'codex', turns: 9, tokens: 180000, permTool: 'bash' }]]),
    usage: { meta: new Map(), liveSessions: () => [] },
    lineMap(fp, d) { return lineMap(p, fp, d); },
    jobAtLine() { return null; },
    nautilusOwnsLine() { return false; },
    lineProgressInfo(txt, ls, idx, s, jb) { return buildLineProgressInfo(p, txt, ls, idx, s, jb); },
    openJob(jid, s) { opened.push(['job', jid, s]); },
    openSessionBySid(s, ag) { opened.push(['sid', s, ag]); },
    taskActions(fp, ln) { actions.push([fp, ln]); },
  };
  const orderedRef = J.crossDayRefLine({ sid, blockId, originBase: 'old', title: 'Ordered ref', agent: 'codex' }).replace(/^- /, '1. ');
  const taskLine = `- DOING 🤖 普通任务 ^other-task`;
  const path = journalPath(p.app, settings);
  const makeView = (lines) => {
    const text = lines.join('\n');
    const starts = [];
    let cur = 0;
    for (const l of lines) { starts.push(cur); cur += l.length + 1; }
    const lineObj = (idx) => ({ number: idx + 1, from: starts[idx], to: starts[idx] + lines[idx].length, length: lines[idx].length, text: lines[idx] });
    return {
      dom: { ownerDocument: makeMiniDoc() },
      state: {
        doc: {
          lines: lines.length,
          toString: () => text,
          line: (num) => lineObj(num - 1),
          lineAt: (pos) => {
            let idx = 0;
            for (let i = 0; i < starts.length; i++) if (pos >= starts[i]) idx = i;
            return lineObj(idx);
          },
        },
        selection: { main: { empty: true, head: 0 } },
        field: () => ({ file: { path } }),
      },
      visibleRanges: [{ from: 0, to: Math.max(0, text.length) }],
    };
  };
  function makeMiniDoc() {
    const win = { setInterval: () => 1, clearInterval: () => {} };
    const doc = {
      defaultView: win,
      createElement(tag) {
        const listeners = {};
        const classes = new Set();
        const styleMap = new Map();
        const el = {
          tagName: tag.toUpperCase(),
          ownerDocument: doc,
          dataset: {},
          children: [],
          title: '',
          textContent: '',
          isConnected: true,
          get childElementCount() { return this.children.length; },
          get lastElementChild() { return this.children[this.children.length - 1] || null; },
          set className(v) { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
          get className() { return [...classes].join(' '); },
          classList: {
            add: (c) => classes.add(c),
            remove: (c) => classes.delete(c),
            contains: (c) => classes.has(c),
            toggle: (c, force) => { const on = force === undefined ? !classes.has(c) : Boolean(force); if (on) classes.add(c); else classes.delete(c); return on; },
          },
          style: {
            setProperty: (k, v) => styleMap.set(k, v),
            removeProperty: (k) => styleMap.delete(k),
          },
          setAttribute(k, v) { this[k] = v; },
          appendChild(child) { child.remove = () => { const idx = this.children.indexOf(child); if (idx >= 0) this.children.splice(idx, 1); }; this.children.push(child); return child; },
          addEventListener(type, fn) { (listeners[type] ||= []).push(fn); },
          dispatch(type) {
            let prevented = false, stopped = false;
            const ev = { preventDefault() { prevented = true; }, stopPropagation() { stopped = true; } };
            for (const fn of listeners[type] || []) fn(ev);
            return { prevented, stopped };
          },
        };
        return el;
      },
    };
    return doc;
  }

  class FakeBuilder {
    constructor() { this.items = []; }
    add(from, to, dec) { this.items.push({ from, to, dec }); }
    finish() { return this.items; }
  }
  const FakeDec = { widget: (spec) => spec, line: (spec) => spec };

  const view1 = makeView([orderedRef]);
  p._lastEditor = view1;
  const items1 = buildDecorations(view1, p, { BuilderClass: FakeBuilder, DecorationClass: FakeDec });
  assert.equal(items1.length, 1, 'only LineProgressWidget renders on continuation line (no GripWidget or PillWidget)');
  const contWidget = items1[0].dec.widget;
  assert.equal(contWidget.info.continuation, true);
  assert.equal(contWidget.info.jobId, job.id, 'attached job is forwarded to continuation progress');
  assert.match(contWidget.info.tail, /9/);

  const dom = contWidget.toDOM(view1);
  assert.doesNotMatch(dom.title, /右键|Right-click/, 'continuation tooltip does not advertise right-click task menu');
  const ctxRes = dom.dispatch('contextmenu');
  assert.equal(actions.length, 0, 'right-clicking continuation progress does not open taskActions');
  assert.equal(ctxRes.prevented, false, 'right-clicking continuation progress does not swallow native context menu');
  dom.dispatch('click');
  assert.deepEqual(opened, [['job', job.id, sid]], 'clicking continuation progress opens attached job');

  // Verify updateDOM refuses cross-mode DOM reuse between continuation and normal task widgets,
  // and updates line target cleanly when normal task widgets shift lines.
  p.usage.meta.set('task-sid', { sid: 'task-sid', agent: 'codex', state: 'run', turns: 3, lastAt: Date.now() });
  settings.autoLogState.today = { 'task-sid': { blockId: 'other-task', agent: 'codex' } };
  const view2 = makeView([taskLine, '- plain note', taskLine]);
  const items2 = buildDecorations(view2, p, { BuilderClass: FakeBuilder, DecorationClass: FakeDec });
  const taskWidgets = items2.map((x) => x.dec.widget).filter((w) => w?.info && !w.info.continuation);
  assert.ok(taskWidgets.length >= 1);
  assert.equal(taskWidgets[0].updateDOM(dom), false, 'switching continuation -> task forces fresh DOM');

  const taskDom = taskWidgets[0].toDOM(view2);
  assert.match(taskDom.title, /右键|Right-click/);
  const shiftedTaskWidget = new taskWidgets[0].constructor(p, path, 5, taskWidgets[0].info);
  assert.equal(shiftedTaskWidget.updateDOM(taskDom), true, 'same-kind task progress reuses DOM');
  const taskCtx = taskDom.dispatch('contextmenu');
  assert.equal(taskCtx.prevented, true);
  assert.deepEqual(actions, [[path, 5]], 'reused task DOM dispatches taskActions with updated line number');

  // Normal task line mentioning literal `<!-- ad-cont:... -->` text is not misclassified as continuation
  const literalTask = '- DOING 🤖 排查 `<!-- ad-cont:fake:1234 -->` 90% ^literal-task';
  const literalInfo = buildLineProgressInfo(p, literalTask, [literalTask], 0, { sid: 'literal-sid', agent: 'codex' });
  assert.equal(Boolean(literalInfo?.continuation), false);
  assert.equal(literalInfo?.pct, 0.9);

  // lineProgressTokenIcons defaults to false; toggling true shows database icons and false hides them
  delete settings.lineProgressTokenIcons;
  p.usage.meta.set('tok-sid', { sid: 'tok-sid', agent: 'codex', state: 'wait', turns: 2, out: 1200000, lastAt: Date.now() });
  const tokTask = '- DOING 🤖 展示 token 图标 ^tok-task';
  settings.autoLogState.today = { 'tok-sid': { blockId: 'tok-task', agent: 'codex' } };
  const tokInfoDefault = buildLineProgressInfo(p, tokTask, [tokTask], 0, { sid: 'tok-sid', agent: 'codex', tokens: 1200000 });
  assert.equal(tokInfoDefault.showTokenIcons, false, 'lineProgressTokenIcons defaults to false');
  const tokWidgetDefault = new taskWidgets[0].constructor(p, path, 0, tokInfoDefault);
  const tokDom = tokWidgetDefault.toDOM(view2);
  assert.equal(tokDom._tokNum.textContent, '1.2M', 'numeric token count stays visible by default');
  assert.equal(tokDom._tokRow.children.length, 0, 'database icons stay hidden by default');

  settings.lineProgressTokenIcons = true;
  const tokInfoOn = buildLineProgressInfo(p, tokTask, [tokTask], 0, { sid: 'tok-sid', agent: 'codex', tokens: 1200000 });
  assert.equal(tokInfoOn.showTokenIcons, true);
  const tokWidgetOn = new taskWidgets[0].constructor(p, path, 0, tokInfoOn);
  assert.equal(tokWidgetOn.updateDOM(tokDom), true);
  assert.equal(tokDom._tokNum.textContent, '1.2M');
  assert.equal(tokDom._tokRow.children.length, 3, '1.2M renders 1 full + 2 partial database icons when enabled');

  settings.lineProgressTokenIcons = false;
  const tokInfoOff = buildLineProgressInfo(p, tokTask, [tokTask], 0, { sid: 'tok-sid', agent: 'codex', tokens: 1200000 });
  assert.equal(tokInfoOff.showTokenIcons, false);
  const tokWidgetOff = new taskWidgets[0].constructor(p, path, 0, tokInfoOff);
  assert.equal(tokWidgetOff.updateDOM(tokDom), true);
  assert.equal(tokDom._tokNum.textContent, '1.2M', 'numeric token count stays visible when icons are disabled');
  assert.equal(tokDom._tokRow.children.length, 0, 'database icons are removed when lineProgressTokenIcons is false');

  // PillWidget deduplicates agent glyph on 🤖 lines, compacts PAUSED wait text, and omits database icon
  const pausedLine = '- PAUSED 🤖 00:43-02:44 评估方案 ^ad-p1';
  const pausedView = makeView([pausedLine]);
  const pausedPlugin = {
    settings: { showEditorPills: true, dragGrip: false },
    _lastEditor: pausedView,
    editorInfoField: 'editorInfo',
    jobs: {},
    lineMap: () => ({
      lines: [pausedLine],
      sessionByParent: new Map([[0, { sid: 'p1-sid', agent: 'antigravity', state: 'wait', turns: 5, tokens: 6700000 }]]),
    }),
    jobAtLine: () => null,
    nautilusOwnsLine: () => false,
    lineProgressInfo: () => null,
    defaultTarget: () => 'claude',
    modelLabel: () => '',
    sessionProgressText: (s) => (s?.turns ? `第 ${s.turns} 轮` : ''),
    pillTitle: () => '',
  };
  const pillItems = buildDecorations(pausedView, pausedPlugin, { BuilderClass: FakeBuilder, DecorationClass: FakeDec });
  const pausedPill = pillItems.find((it) => it.dec?.widget?.info)?.dec.widget;
  assert.ok(pausedPill, 'PAUSED 🤖 line renders a PillWidget');
  const findByCls = (n, cls) => (String(n.className || '').split(/\s+/).includes(cls) ? [n] : []).concat(...(n.children || []).map((c) => findByCls(c, cls)));
  const prevDocument = globalThis.document;
  globalThis.document = pausedView.dom.ownerDocument;
  try {
    const pillDom = pausedPill.toDOM(pausedView);
    assert.equal(findByCls(pillDom, 'ad-pill__glyph').length, 0, 'no duplicate agent glyph when line already has 🤖');
    assert.equal(findByCls(pillDom, 'ad-pill__label').length, 0, 'suppresses redundant 等你 label on PAUSED line');
    assert.equal(findByCls(pillDom, 'ad-pill__meta')[0]?.textContent, '#5');
    assert.equal(findByCls(pillDom, 'ad-pill__sep')[0]?.textContent, '·');
    const tokEl = findByCls(pillDom, 'ad-pill__tok')[0];
    assert.equal(tokEl?.textContent, '6.7M');
    assert.equal(tokEl?.children.length, 0, 'PillWidget token display omits database icon');

    const approvalPlugin = {
      ...pausedPlugin,
      lineMap: () => ({
        lines: [pausedLine],
        sessionByParent: new Map([[0, { sid: 'p1-sid', agent: 'antigravity', state: 'needs-approval', turns: 5, tokens: 6700000 }]]),
      }),
    };
    const approvalPill = buildDecorations(pausedView, approvalPlugin, { BuilderClass: FakeBuilder, DecorationClass: FakeDec })
      .find((it) => it.dec?.widget?.info)?.dec.widget;
    const approvalDom = approvalPill.toDOM(pausedView);
    assert.equal(findByCls(approvalDom, 'ad-pill__label')[0]?.textContent, '等你允许', 'needs-approval keeps label even on PAUSED line');

    // Empty 0-turn / 0-token PAUSED 🤖 line falls back to 等你 instead of rendering an empty pill
    const emptyPausedPlugin = {
      ...pausedPlugin,
      lineMap: () => ({
        lines: [pausedLine],
        sessionByParent: new Map([[0, { sid: 'p1-empty', agent: 'antigravity', state: 'wait', turns: 0, tokens: 0 }]]),
      }),
    };
    const emptyPausedPill = buildDecorations(pausedView, emptyPausedPlugin, { BuilderClass: FakeBuilder, DecorationClass: FakeDec })
      .find((it) => it.dec?.widget?.info)?.dec.widget;
    const emptyPausedDom = emptyPausedPill.toDOM(pausedView);
    assert.equal(findByCls(emptyPausedDom, 'ad-pill__label')[0]?.textContent, '等你', '0-turn/0-token PAUSED line keeps 等你 fallback');

    // PAUSED line without 🤖 preserves .ad-pill__glyph
    const noRobotLine = '- PAUSED 00:43-02:44 无图标任务 ^ad-p-norobot';
    const noRobotView = makeView([noRobotLine]);
    const noRobotPlugin = {
      ...pausedPlugin,
      _lastEditor: noRobotView,
      lineMap: () => ({
        lines: [noRobotLine],
        sessionByParent: new Map([[0, { sid: 'p1-norobot', agent: 'antigravity', state: 'wait', turns: 5, tokens: 6700000 }]]),
      }),
    };
    const noRobotPill = buildDecorations(noRobotView, noRobotPlugin, { BuilderClass: FakeBuilder, DecorationClass: FakeDec })
      .find((it) => it.dec?.widget?.info)?.dec.widget;
    const noRobotDom = noRobotPill.toDOM(noRobotView);
    assert.equal(findByCls(noRobotDom, 'ad-pill__glyph').length, 1, 'preserves agent glyph when line lacks 🤖');
    assert.equal(findByCls(noRobotDom, 'ad-pill__tok')[0]?.children.length, 0, 'still omits database icon');
  } finally {
    globalThis.document = prevDocument;
  }
});
