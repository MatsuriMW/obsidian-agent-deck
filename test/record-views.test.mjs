import test from "node:test";
import assert from 'node:assert/strict';
import { loadPluginBundle } from './helpers/load-plugin.mjs';
import * as J from '../src/journal.js';
import {
  RECORD_VIEWS,
  aiRecordGroups,
  recordViewMode,
  visibleTableEntries,
  parseAiRecordRow,
  buildTableModel,
  parentTaskTitle,
  recordBadgeLabel,
  timelineSpanMeta,
} from '../src/ai-records.js';

test("record views", async () => {
// 1. View preference defaults and top-level / nested detection.
{
  assert.deepEqual([...RECORD_VIEWS], ['outline', 'table', 'cards', 'timeline']);
  assert.equal(recordViewMode({}, { key: 'ad-1' }), 'table');
  assert.equal(recordViewMode({ aiRecordDefaultView: 'outline' }, { key: 'ad-1' }), 'outline');
  assert.equal(recordViewMode({ aiRecordDefaultView: 'timeline' }, { key: 'ad-1' }), 'timeline');
  assert.equal(recordViewMode({ aiRecordViews: { 'ad-1': 'table' } }, { key: 'ad-1' }), 'table');
  assert.equal(recordViewMode({ aiRecordViews: { 'ad-1': 'cards' } }, { key: 'ad-1' }), 'cards');
  assert.equal(recordViewMode({ aiRecordViews: { 'ad-1': 'timeline' } }, { key: 'ad-1' }), 'timeline');
  assert.equal(recordViewMode({ aiRecordViews: { 'ad-1': 'unknown' } }, { key: 'ad-1' }), 'table');
  assert.equal(recordViewMode({ aiRecordDefaultView: 'cards', aiRecordViews: { 'ad-1': 'unknown' } }, { key: 'ad-1' }), 'cards');

  const note = [
    '- DOING 14:00-14:30 🤖 顶层任务 ^claude-top-1234567890',
    '  - ❓ 第1轮：先查问题 <!-- ad-turn:s1:1 -->',
    '  - 💬 第1轮：任务：查问题；结论：已定位根因 <!-- ad-turn:s1:1 -->',
    '  - 手写备注',
    '  - DOING 嵌套子任务 ^ad-child',
    '    - 💬 子任务结论 <!-- ad-turn:s2:1 -->',
    '  - 💬 多行回复标题 <!-- ad-turn:s1:2 -->',
    '    - 第一条细节',
    '    - 第二条细节',
    '  - ⏱ 14:00–14:30 · 共 30m · 12k tok · Claude <!-- ad-clock:deadbeef -->',
    '- DOING 第二个母块 ^codex-two-1234567890',
    '  - 💬 第二块结论',
  ].join('\n');

  const groups = aiRecordGroups(note);
  assert.equal(groups.length, 3);
  assert.equal(groups[0].key, 'claude-top-1234567890');
  assert.equal(groups[0].topLevel, true);
  assert.equal(groups[1].key, 'ad-child');
  assert.equal(groups[1].topLevel, false, 'nested child AI block is not top-level');
  assert.equal(groups[2].key, 'codex-two-1234567890');
  assert.equal(groups[2].topLevel, true);

  // Outline records still exclude lines with descendants, while tableEntries include pure multi-line AI records.
  assert.ok(!groups[0].records.includes(6), 'outline records skip multi-line entry with descendants');
  const multiEntry = groups[0].tableEntries.find((e) => e.line === 6);
  assert.ok(multiEntry, 'tableEntries include AI entry with non-task sub-items');
  assert.deepEqual(multiEntry.lineNumbers, [6, 7, 8]);
  assert.deepEqual(multiEntry.children, ['    - 第一条细节', '    - 第二条细节']);
  assert.ok(!groups[0].tableEntries.some((e) => e.line === 3 || e.line === 4), 'handwritten notes and nested tasks stay out of tableEntries');

  const lines = note.split('\n');
  const closedRows = visibleTableEntries(groups[0], lines, 'latest1', false);
  assert.deepEqual(closedRows.map((e) => e.line), [6], 'latest1 in table mode selects only latest conclusion');
  const openRows = visibleTableEntries(groups[0], lines, 'latest1', true);
  assert.deepEqual(openRows.map((e) => e.line), [1, 2, 6, 9], 'expanded table shows all entries');
}

// 2. Row parsing preserves reliable metadata and leaves missing fields blank.
{
  const brief = parseAiRecordRow('  - 💬 第3轮：任务：修复缓存；结论：已修复并测试 <!-- ad-turn:s1:3 -->');
  assert.deepEqual(brief, {
    kind: 'result',
    kindLabel: '结论',
    round: 3,
    content: '任务：修复缓存；结论：已修复并测试',
    task: '修复缓存',
    conclusion: '已修复并测试',
    meta: '',
    children: [],
  });

  const clock = parseAiRecordRow('  - ⏱ 14:00–14:30 · 共 30m · 12k tok · Claude <!-- ad-clock:1234abcd -->');
  assert.equal(clock.kind, 'clock');
  assert.equal(clock.round, null, 'clock row never fabricates a round number');
  assert.equal(clock.content, '14:00–14:30');
  assert.equal(clock.meta, '共 30m · 12k tok · Claude');

  const plan = parseAiRecordRow('  - 📋 第2轮：步骤 2/3 · 正在改代码');
  assert.equal(plan.kind, 'plan');
  assert.equal(plan.round, 2);
  assert.equal(plan.meta, '2/3');
  assert.equal(plan.content, '正在改代码');

  const link = parseAiRecordRow('  - 🔗 [Codex：会话](codex://threads/11111111-2222-3333-4444-555555555555) `11111111-2222-3333-4444-555555555555`', [], { codex: 'Codex' });
  assert.equal(link.kind, 'link');
  assert.equal(link.content, '[Codex：会话](codex://threads/11111111-2222-3333-4444-555555555555)');
  assert.equal(link.meta, 'Codex');

  const multi = parseAiRecordRow('  - 💬 总结', ['    - 细节 A', '      - 深层 B']);
  assert.equal(multi.round, null);
  assert.equal(multi.meta, '');
  assert.deepEqual(multi.children, [
    { level: 0, text: '细节 A' },
    { level: 1, text: '深层 B' },
  ]);

  // buildTableModel: no duplicate labels on brief rows, pairs matching ❓+💬, moves clock/link to footer.
  const briefModel = buildTableModel([{ ...brief, line: 1, sig: 'b1' }]);
  assert.equal(briefModel.hasPromptCol, true);
  assert.equal(briefModel.rows.length, 1);
  assert.equal(briefModel.rows[0].badge, '');
  assert.equal(briefModel.rows[0].prompt, '修复缓存');
  assert.equal(briefModel.rows[0].conclusion, '已修复并测试');
  assert.equal(briefModel.footer.length, 0);

  const pairedModel = buildTableModel([
    { ...parseAiRecordRow('  - ❓ 第2轮：怎么看？'), line: 2, sig: 'q2' },
    { ...parseAiRecordRow('  - 💬 第2轮：看这里'), line: 3, sig: 'r2' },
    { ...plan, line: 4, sig: 'p2' },
    { ...parseAiRecordRow('  - 💬 累计总结：全部完成'), line: 5, sig: 's1' },
    { ...clock, line: 6, sig: 'c1' },
    { ...link, line: 7, sig: 'l1' },
  ]);
  assert.equal(pairedModel.hasPromptCol, true);
  assert.equal(pairedModel.rows.length, 3);
  assert.equal(pairedModel.rows[0].prompt, '怎么看？');
  assert.equal(pairedModel.rows[0].promptLine, 2);
  assert.equal(pairedModel.rows[0].conclusion, '看这里');
  assert.equal(pairedModel.rows[0].conclusionLine, 3);
  assert.equal(pairedModel.rows[1].promptStep, true);
  assert.equal(pairedModel.rows[1].promptMeta, '2/3');
  assert.equal(pairedModel.rows[2].type, 'span');
  assert.equal(pairedModel.rows[2].badge, '总结');
  assert.equal(pairedModel.footer.length, 2, 'clock and link move into footer strip');

  const compactModel = buildTableModel([{ ...parseAiRecordRow('  - 💬 第1轮：只记结论'), line: 1, sig: 'r1' }]);
  assert.equal(compactModel.hasPromptCol, false, 'omits Task/Prompt column when empty across all rows');

  const enBrief = parseAiRecordRow('  - 💬 Round 2: Task: audit module boundaries; Result: zero circular imports');
  assert.equal(enBrief.kind, 'result');
  assert.equal(enBrief.round, 2);
  assert.equal(enBrief.task, 'audit module boundaries');
  assert.equal(enBrief.conclusion, 'zero circular imports');

  const enPaired = buildTableModel([
    { ...parseAiRecordRow('  - ❓ Round 1: Check tests?'), line: 10, sig: 'eq1' },
    { ...parseAiRecordRow('  - 💬 Round 1: All tests pass'), line: 11, sig: 'er1' },
  ]);
  assert.equal(enPaired.rows.length, 1);
  assert.equal(enPaired.rows[0].round, 1);
  assert.equal(enPaired.rows[0].prompt, 'Check tests?');
  assert.equal(enPaired.rows[0].conclusion, 'All tests pass');

  // Scheme C: collapse duplicate prompt column when it matches parent task title
  const dupTitle = parentTaskTitle('- DONE 🤖 01:47-01:54 核查邮件发件人可信度 ^ad-dup1');
  assert.equal(dupTitle, '核查邮件发件人可信度');
  const dupModel = buildTableModel(
    [{ ...parseAiRecordRow('  - 💬 第1轮：任务：核查邮件发件人可信度。；结论：当前受阻。'), line: 1, sig: 'd1' }],
    { parentTitle: dupTitle },
  );
  assert.equal(dupModel.hasPromptCol, false, 'omits prompt when it duplicates parent title');

  const projDupTitle = parentTaskTitle('- DOING 🤖 01:37-03:06 nautilus-spiral -> 移除 GIF 导出 ^ad-dup2');
  assert.equal(projDupTitle, 'nautilus-spiral -> 移除 GIF 导出');
  const projDupModel = buildTableModel(
    [{ ...parseAiRecordRow('  - 💬 第1轮：任务：移除 GIF 导出；结论：已移除。'), line: 1, sig: 'd2' }],
    { parentTitle: projDupTitle },
  );
  assert.equal(projDupModel.hasPromptCol, false, 'omits prompt when it duplicates project-prefixed parent title');

  const qOnlyDupModel = buildTableModel(
    [{ ...parseAiRecordRow('  - ❓ 第1轮：核查邮件发件人可信度'), line: 1, sig: 'q-only' }],
    { parentTitle: dupTitle },
  );
  assert.equal(qOnlyDupModel.hasPromptCol, true, 'keeps prompt on question-only row with empty conclusion');

  const multiMixedModel = buildTableModel(
    [
      { ...parseAiRecordRow('  - 💬 第1轮：任务：核查邮件发件人可信度；结论：初查。'), line: 1, sig: 'm1' },
      { ...parseAiRecordRow('  - 💬 第2轮：任务：检查发件域名 SPF；结论：通过。'), line: 2, sig: 'm2' },
    ],
    { parentTitle: dupTitle },
  );
  assert.equal(multiMixedModel.hasPromptCol, true, 'keeps prompt column when another row has a distinct prompt');
}

// 3. StateField view switching, per-parent persistence, table decorations, and the generic delegate arrow.
const cmStub = `export class WidgetType{}; export const Decoration={set:r=>r,replace:spec=>({range:(from,to)=>({from,to,spec})}),line:spec=>({range:from=>({from,to:from,spec})}),widget:spec=>({range:from=>({from,to:from,spec})})}, EditorView={}, EditorState={transactionFilter:{of:f=>f}}, StateEffect={define:()=>{const t={of:value=>({type:t,value,is:x=>x===t})};return t}}, StateField={define:c=>c}, ViewPlugin={fromClass:c=>c}, foldedRanges=s=>({between:(a,b,fn)=>{for(const f of s.folds||[])fn(f.from,f.to)}}), foldEffect={of:value=>({type:foldEffect,value,is:x=>x===foldEffect})}, unfoldEffect={of:value=>({type:unfoldEffect,value,is:x=>x===unfoldEffect})};`;
{
  const { aiRecordDisplayExtension, setRecordViewEffect, setRecordsOpenEffect, renderAIRecords } = await loadPluginBundle(
    "export * from './src/ui/record-views/record-display.js';",
    { cmStub },
  );

  const makeDoc = (src) => {
    const arr = src.split('\n');
    const starts = [];
    let off = 0;
    for (const l of arr) { starts.push(off); off += l.length + 1; }
    return {
      length: src.length,
      lines: arr.length,
      toString: () => src,
      line(n) { const from = starts[n - 1]; return { number: n, from, to: from + arr[n - 1].length, text: arr[n - 1] }; },
      lineAt(pos) { let i = 0; while (i + 1 < starts.length && starts[i + 1] <= pos) i++; return this.line(i + 1); },
    };
  };

  let savedCount = 0;
  const plugin = {
    settings: { aiRecordDisplay: 'latest1', aiRecordDefaultView: 'outline', aiRecordViews: {}, aiRecordExpanded: {}, aiRecordClosed: {} },
    agentShortNames: { claude: 'Claude', codex: 'Codex' },
    saveSettings() { savedCount++; },
    refreshUI() {},
  };
  const refreshType = {};
  const refreshEff = { is: (t) => t === refreshType };
  const [field] = aiRecordDisplayExtension(plugin, refreshType);
  const src = [
    '- DOING 母块一 ^ad-one',
    '  - ❓ 第1轮：问1 <!-- ad-turn:s1:1 -->',
    '  - 💬 第1轮：答1 <!-- ad-turn:s1:1 -->',
    '  - 手写笔记',
    '- DOING 母块二 ^ad-two',
    '  - 💬 第二块回答 <!-- ad-turn:s2:1 -->',
    '- TODO 普通手写任务',
  ].join('\n');

  const doc1 = makeDoc(src);
  const v0 = field.create({ doc: doc1 });
  assert.deepEqual([...v0.topLevelLines], [0, 4], 'both top-level AI parents are marked');
  assert.equal(v0.decorations.filter((d) => d.spec.widget?.viewMode === 'outline').length, 2, 'outline view toggles appear on top-level parents');

  // Switch only ad-one to table; ad-two remains outline.
  const v1 = field.update(v0, { docChanged: false, state: { doc: doc1 }, effects: [setRecordViewEffect.of({ key: 'ad-one', view: 'table' })] });
  assert.equal(plugin.settings.aiRecordViews['ad-one'], 'table');
  assert.equal(plugin.settings.aiRecordViews['ad-two'], undefined);
  assert.ok(savedCount > 0);

  const tableWidgets = v1.decorations.filter((d) => d.spec.block && d.spec.widget?.rows);
  assert.equal(tableWidgets.length, 1, 'only ad-one renders a table block widget');
  assert.equal(tableWidgets[0].spec.widget.rows.length, 1, 'latest1 in table mode shows 1 row when collapsed');
  assert.equal(tableWidgets[0].spec.widget.rows[0].content, '答1');

  const manualNoteLine = doc1.line(4);
  assert.ok(!v1.decorations.some((d) => d.spec.inclusive === false && d.from <= manualNoteLine.from && d.to >= manualNoteLine.to), 'handwritten note stays visible in table view');

  // Adding a new round updates the table widget cleanly.
  const src2 = src.replace('  - 手写笔记', '  - 💬 第2轮：新回答 <!-- ad-turn:s1:2 -->\n  - 手写笔记');
  const doc2 = makeDoc(src2);
  const v2 = field.update(v1, { docChanged: true, state: { doc: doc2 }, effects: [] });
  const updatedWidget = v2.decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget;
  assert.equal(updatedWidget.rows[0].content, '新回答');
  assert.equal(updatedWidget.eq(tableWidgets[0].spec.widget), false, 'new round invalidates widget equality');

  // Switch to cards & timeline and verify widget equality & DOM output for each view mode.
  const mkNode = (tag = 'div') => {
    const node = {
      tagName: tag.toUpperCase(),
      className: '',
      textContent: '',
      dataset: {},
      style: {},
      hidden: false,
      attrs: {},
      children: [],
      appendChild(child) { this.children.push(child); return child; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      addEventListener() {},
    };
    return node;
  };
  const findAll = (root, cls) => {
    const out = [];
    const tokens = String(root.className || '').split(/\s+/).filter(Boolean);
    if (tokens.includes(cls)) out.push(root);
    for (const c of root.children || []) out.push(...findAll(c, cls));
    return out;
  };
  const fakeView = {
    dom: {
      ownerDocument: {
        createElement: mkNode,
        createElementNS: (_ns, tag) => mkNode(tag),
        createTextNode: (txt) => ({ nodeType: 3, textContent: String(txt ?? ''), children: [] }),
      },
    },
  };

  // Compact RecordsToggle & icon-only ViewToggleWidget in Live Preview
  const recToggleWidget = v1.decorations.find((d) => d.spec.widget?.constructor?.name === 'RecordsToggle')?.spec.widget;
  const recToggleDom = recToggleWidget.toDOM(fakeView);
  assert.equal(recToggleDom.children.length, 2, 'RecordsToggle renders only chevron + count');
  assert.equal(recToggleDom.children[0].className, 'ad-records-chevron');
  assert.equal(recToggleDom.children[0].textContent, '⋯');
  assert.equal(recToggleDom.children[1].className, 'ad-records-count');
  const viewToggleWidget = v1.decorations.find((d) => d.spec.widget?.viewMode === 'table')?.spec.widget;
  const viewToggleDom = viewToggleWidget.toDOM(fakeView);
  assert.equal(findAll(viewToggleDom, 'ad-view-toggle__ico').length, 1);
  assert.equal(findAll(viewToggleDom, 'ad-view-toggle__label').length, 0, 'ViewToggleWidget omits text label');
  assert.equal(findAll(viewToggleDom, 'ad-view-toggle__chev').length, 0, 'ViewToggleWidget omits dropdown chevron');
  assert.match(viewToggleDom.title, /切换 AI 记录展示形式.*表格/);

  const vCards = field.update(v2, { docChanged: false, state: { doc: doc2 }, effects: [setRecordViewEffect.of({ key: 'ad-one', view: 'cards' })] });
  assert.equal(plugin.settings.aiRecordViews['ad-one'], 'cards');
  const cardsWidget = vCards.decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget;
  assert.equal(cardsWidget.viewMode, 'cards');
  assert.equal(cardsWidget.eq(updatedWidget), false, 'switching table -> cards invalidates widget equality');
  const cardsDom = cardsWidget.toDOM(fakeView);
  assert.equal(cardsDom.dataset.view, 'cards');
  assert.equal(findAll(cardsDom, 'ad-rt-cards').length, 1);
  assert.equal(findAll(cardsDom, 'ad-rt-card').length, 1);

  const vTimeline = field.update(vCards, { docChanged: false, state: { doc: doc2 }, effects: [setRecordViewEffect.of({ key: 'ad-one', view: 'timeline' })] });
  assert.equal(plugin.settings.aiRecordViews['ad-one'], 'timeline');
  const timelineWidget = vTimeline.decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget;
  assert.equal(timelineWidget.viewMode, 'timeline');
  assert.equal(timelineWidget.eq(cardsWidget), false, 'switching cards -> timeline invalidates widget equality');
  const timelineDom = timelineWidget.toDOM(fakeView);
  assert.equal(timelineDom.dataset.view, 'timeline');
  assert.equal(findAll(timelineDom, 'ad-rt-timeline').length, 1);
  assert.equal(findAll(timelineDom, 'ad-rt-tl-item').length, 1);
  assert.equal(findAll(timelineDom, 'ad-rt-timeline--timed').length, 0, 'no time axis class without round timestamps');

  // Same-day timestamps from usage.meta render HH:mm on the vertical rail and invalidate eq().
  const t1 = new Date(2026, 10, 16, 9, 5, 0).getTime();
  const t2SameDay = new Date(2026, 10, 16, 14, 27, 0).getTime();
  plugin.settings.aiRecordDisplay = 'expanded';
  plugin.settings.autoLogState = { '2026-11-16': { 's1': { blockId: 'ad-one' } } };
  plugin.usage = { meta: new Map([['s1', { rounds: [{ n: 1, at: t1 }, { n: 2, at: t2SameDay }] }]]) };
  const vTimelineTimed = field.update(vTimeline, { docChanged: false, state: { doc: doc2 }, effects: [refreshEff] });
  const timedWidget = vTimelineTimed.decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget;
  assert.equal(timedWidget.eq(timelineWidget), false, 'populating round timestamps invalidates widget equality');
  const timedDom = timedWidget.toDOM(fakeView);
  const timedRail = findAll(timedDom, 'ad-rt-timeline--timed');
  assert.equal(timedRail.length, 1);
  assert.equal(findAll(timedDom, 'ad-rt-timeline--dated').length, 0, 'same-day rounds omit date prefix');
  assert.deepEqual(findAll(timedDom, 'ad-rt-tl-time').map((el) => el.textContent), ['09:05', '14:27']);

  // Cross-day rounds add --dated and show MM-DD HH:mm.
  const t2NextDay = new Date(2026, 10, 17, 1, 8, 0).getTime();
  plugin.usage.meta.set('s1', { rounds: [{ n: 1, at: t1 }, { n: 2, at: t2NextDay }] });
  const vTimelineDated = field.update(vTimelineTimed, { docChanged: false, state: { doc: doc2 }, effects: [refreshEff] });
  const datedDom = vTimelineDated.decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget.toDOM(fakeView);
  assert.equal(findAll(datedDom, 'ad-rt-timeline--dated').length, 1);
  assert.deepEqual(findAll(datedDom, 'ad-rt-tl-time').map((el) => el.textContent), ['11-16 09:05', '11-17 01:08']);

  // Fallback to live delegation jobs when usage.meta does not have rounds yet.
  plugin.usage.meta.clear();
  plugin.jobs = {
    'j-live': {
      blockId: 'ad-one',
      sessionId: 's1',
      conversation: [
        { role: 'user', text: '问1', at: t1 },
        { role: 'assistant', text: '答1', at: t1 + 1000 },
        { role: 'user', text: '问2', at: t2SameDay },
      ],
    },
  };
  const vTimelineJob = field.update(vTimelineDated, { docChanged: false, state: { doc: doc2 }, effects: [refreshEff] });
  const jobDom = vTimelineJob.decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget.toDOM(fakeView);
  assert.deepEqual(findAll(jobDom, 'ad-rt-tl-time').map((el) => el.textContent), ['09:05', '14:27']);

  plugin.settings.aiRecordDisplay = 'latest1';
  plugin.settings.autoLogState = {};
  plugin.usage = null;
  plugin.jobs = null;

  // Switch back to outline removes sparse entry.
  const v3 = field.update(vTimeline, { docChanged: false, state: { doc: doc2 }, effects: [setRecordViewEffect.of({ key: 'ad-one', view: 'outline' })] });
  assert.equal(plugin.settings.aiRecordViews['ad-one'], undefined);
  assert.equal(v3.decorations.filter((d) => d.spec.block && d.spec.widget?.rows).length, 0);

  // The delegate arrow follows the cursor line: top-level parents, 💬 replies, plain items and manual tasks all get it.
  const { buildDecorations } = await loadPluginBundle("export { buildDecorations } from './src/ui/editor/editor.js';");
  // 和真实 RangeSetBuilder 一样要求按 from 递增加入：光标行的委派箭头如果插在行首装饰之前，会抛
  // "Ranges must be added sorted"，把整层编辑器装饰（箭头、状态药丸）一起打掉。
  class SortedRangeSetBuilder {
    constructor() { this.ranges = []; this.lastFrom = 0; }
    add(from, to, spec) {
      if (from < this.lastFrom) throw new Error("Ranges must be added sorted by `from` position and `startSide`");
      this.lastFrom = from;
      this.ranges.push(spec);
    }
    finish() { return this.ranges; }
  }
  const decorOpts = {
    BuilderClass: SortedRangeSetBuilder,
    DecorationClass: { widget: (x) => x, line: (spec) => ({ line: true, ...spec }) },
    GripClass: class { constructor() { this.grip = true; } },
    PillClass: class {},
  };
  const decorate = (view, pluginObj) => buildDecorations(view, pluginObj, decorOpts);

  const makeEditorView = (lineIndex) => ({
    state: {
      field: (f) => (f === 'displayField' ? v0 : { file: { path: 'note.md' } }),
      doc: doc1,
      selection: { main: { empty: true, head: doc1.line(lineIndex + 1).from } },
    },
    visibleRanges: [{ from: 0, to: doc1.length }],
  });
  const mkPlugin = (view) => ({
    settings: { showEditorPills: true },
    aiRecordDisplayField: 'displayField',
    _lastEditor: view,
    lineMap: () => ({ sessionByParent: new Map() }),
    jobAtLine() {},
    nautilusOwnsLine: () => false,
  });

  // 光标所在的段落一律出委派箭头：母块、回传日志、普通列表项都一样。
  const topView = makeEditorView(0);
  assert.ok(decorate(topView, mkPlugin(topView)).some((d) => d.widget?.grip), 'top-level AI parent keeps the delegate arrow');
  const childView = makeEditorView(2);
  assert.ok(decorate(childView, mkPlugin(childView)).some((d) => d.widget?.grip), 'child AI reply keeps the delegate arrow');
  const promptView = makeEditorView(1);
  assert.ok(decorate(promptView, mkPlugin(promptView)).some((d) => d.widget?.grip), '❓ prompt row keeps the delegate arrow');
  const noteView = makeEditorView(3);
  assert.ok(decorate(noteView, mkPlugin(noteView)).some((d) => d.widget?.grip), 'a plain list item keeps the delegate arrow');
  const manualView = makeEditorView(6);
  assert.ok(decorate(manualView, mkPlugin(manualView)).some((d) => d.widget?.grip), 'manual task keeps the delegate arrow');
  const emptyCursor = decorate({ ...makeEditorView(0), state: { ...makeEditorView(0).state, selection: { main: { empty: true, head: -1 } } } }, mkPlugin(makeEditorView(0)));
  assert.ok(emptyCursor, 'no cursor line is still a valid decoration set');

  // View mode and manual fold state persist across DONE stripping ^blockId and line shifts.
  const doingSrc = [
    '- DOING 🤖 修复缓存问题 ^ad-cache',
    '  - 💬 第1轮：已修复并测试 <!-- ad-turn:sc1:1 -->',
  ].join('\n');
  const doingDoc = makeDoc(doingSrc);
  const s0 = field.create({ doc: doingDoc });
  const s1 = field.update(s0, {
    docChanged: false,
    state: { doc: doingDoc },
    effects: [setRecordViewEffect.of({ key: 'ad-cache', view: 'cards' })],
  });
  assert.equal(plugin.settings.aiRecordViews['ad-cache'], 'cards');
  assert.equal(plugin.settings.aiRecordViews['task:修复缓存问题'], 'cards');

  const doneShiftedSrc = [
    '- 普通前置新行一',
    '- 普通前置新行二',
    '- DONE 🤖 修复缓存问题',
    '  - 💬 第1轮：已修复并测试 <!-- ad-turn:sc1:1 -->',
  ].join('\n');
  const doneShiftedDoc = makeDoc(doneShiftedSrc);
  const doneGroups = aiRecordGroups(doneShiftedSrc, new Set(['ad-cache']));
  assert.equal(doneGroups.length, 1);
  assert.equal(recordViewMode(plugin.settings, doneGroups[0]), 'cards', 'view persists after DONE strips blockId and lines shift');
  const s2 = field.update(s1, { docChanged: true, state: { doc: doneShiftedDoc }, effects: [] });
  assert.ok(s2.decorations.some((d) => d.spec.block && d.spec.widget?.viewMode === 'cards'), 'editor renders persisted cards widget on DONE shifted block');
  const s3 = field.update(s2, {
    docChanged: false,
    state: { doc: doneShiftedDoc },
    effects: [setRecordViewEffect.of({ key: doneGroups[0].key, view: 'outline' })],
  });
  assert.equal(plugin.settings.aiRecordViews['task:修复缓存问题'], undefined, 'reverting DONE block to outline cleans persisted view');

  // Completed DONE subagent subtree is hidden in outline Live Preview when collapsed and shown when expanded,
  // and Reading View hides the entire subagent <li> without spawning a duplicate nested toggle button.
  const subNote = [
    '- DOING 🤖 Cursor 主任务 ^cursor-sub-fold',
    '  - 🔗 [Cursor：主任务](obsidian://agent-deck?do=open&agent=cursor&sid=c1)',
    '  - 第1轮：**任务**：排查；**结论**：已完成 <!-- ad-turn:c1:1 -->',
    '  - DONE 🤖 10:05-10:08 探索子代理',
    '    - ⏱ 10:05–10:08 · 共 3m · 子代理 `sub12345`',
    '    - 💬 子代理发现根因',
  ].join('\n');
  const subDoc = makeDoc(subNote);
  plugin.settings.aiRecordDisplay = 'latest1';
  plugin.settings.aiRecordExpanded = {};
  plugin.settings.aiRecordClosed = {};
  const subCollapsed = field.create({ doc: subDoc });
  const subHeaderFrom = subDoc.line(4).from;
  const subLastTo = subDoc.line(6).to;
  assert.ok(
    subCollapsed.decorations.some((d) => d.spec.inclusive === false && d.from <= subHeaderFrom && d.to >= subLastTo),
    'Live Preview hides completed subagent header and its ⏱/💬 subtree when collapsed',
  );
  const subTable = field.update(subCollapsed, {
    docChanged: false,
    state: { doc: subDoc },
    effects: [setRecordViewEffect.of({ key: 'cursor-sub-fold', view: 'table' })],
  });
  const subExpanded = field.update(subTable, {
    docChanged: false,
    state: { doc: subDoc },
    effects: [setRecordsOpenEffect.of({ keys: ['cursor-sub-fold'], open: true })],
  });
  const subTableWidget = subExpanded.decorations.find((d) => d.spec.block && d.spec.widget?.rows)?.spec.widget;
  assert.ok(subTableWidget);
  assert.equal(subTableWidget.model.rows.some((r) => r.badgeKind === 'subagent' && r.badge === '子代理'), true);
  assert.equal(recordBadgeLabel('subagent', '子代理'), '子代理');
  plugin.settings.aiRecordViews = {};
  const subOutlineExpanded = field.update(subCollapsed, {
    docChanged: false,
    state: { doc: subDoc },
    effects: [setRecordsOpenEffect.of({ keys: ['cursor-sub-fold'], open: true })],
  });
  assert.ok(
    !subOutlineExpanded.decorations.some((d) => d.spec.inclusive === false && d.from <= subHeaderFrom && d.to >= subLastTo),
    'expanding parent reveals completed subagent subtree in Live Preview',
  );

  // Reading View (renderAIRecords) hides completed subagent <li> without creating an inner toggle button.
  const mkDomEl = (tag, doc) => {
    const el = {
      nodeName: tag.toUpperCase(),
      tagName: tag.toUpperCase(),
      ownerDocument: doc,
      parentNode: null,
      parentElement: null,
      childNodes: [],
      children: [],
      id: '',
      dataset: {},
      attrs: {},
      classList: {
        _set: new Set(),
        add(...cs) { cs.forEach((c) => this._set.add(c)); },
        remove(...cs) { cs.forEach((c) => this._set.delete(c)); },
        toggle(c, f) { if (f === undefined ? !this._set.has(c) : f) this._set.add(c); else this._set.delete(c); },
        contains(c) { return this._set.has(c); },
      },
      appendChild(c) {
        c.parentNode = this;
        c.parentElement = this;
        this.childNodes.push(c);
        if (c.nodeName !== '#text') this.children.push(c);
        return c;
      },
      insertBefore(c, ref) {
        c.parentNode = this;
        c.parentElement = this;
        const idx = this.childNodes.indexOf(ref);
        if (idx >= 0) this.childNodes.splice(idx, 0, c);
        else this.childNodes.push(c);
        if (c.nodeName !== '#text') {
          const cIdx = this.children.indexOf(ref);
          if (cIdx >= 0) this.children.splice(cIdx, 0, c);
          else this.children.push(c);
        }
        return c;
      },
      remove() {
        if (!this.parentNode) return;
        this.parentNode.childNodes = this.parentNode.childNodes.filter((x) => x !== this);
        this.parentNode.children = this.parentNode.children.filter((x) => x !== this);
      },
      replaceChildren(...nodes) {
        this.childNodes = [];
        this.children = [];
        for (const n of nodes) this.appendChild(n);
      },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      getAttribute(k) { return this.attrs[k] ?? null; },
      addEventListener() {},
      closest(sel) {
        let cur = this;
        while (cur) {
          if (sel === 'li' && cur.nodeName === 'LI') return cur;
          cur = cur.parentElement;
        }
        return null;
      },
      querySelector(sel) { return this.querySelectorAll(sel)[0] || null; },
      querySelectorAll(sel) {
        const parts = sel.split(',').map((s) => s.trim());
        const out = [];
        const matchOne = (node, p) => {
          if (p === ':scope > p') return node.parentElement === this && node.nodeName === 'P';
          if (p === 'li ul, li ol' || p === 'li ul') return node.nodeName === 'UL' && node.parentElement?.nodeName === 'LI';
          if (p === 'ul, ol') return node.nodeName === 'UL' || node.nodeName === 'OL';
          if (p === 'li') return node.nodeName === 'LI';
          if (p === 'a[href]') return node.nodeName === 'A' && Boolean(node.attrs.href);
          if (p === 'span:nth-child(2)') return node.nodeName === 'SPAN' && this.children.filter((c) => c.nodeName === 'SPAN')[1] === node;
          if (p === 'li code') return node.nodeName === 'CODE' && node.parentElement?.nodeName === 'LI';
          return false;
        };
        const walk = (node) => {
          for (const c of node.children) {
            if (parts.some((p) => matchOne(c, p)) || matchOne(c, sel)) out.push(c);
            walk(c);
          }
        };
        walk(this);
        return out;
      },
      get textContent() { return this.childNodes.map((c) => c.textContent).join(''); },
      set textContent(v) { this.childNodes = [{ nodeName: '#text', nodeType: 3, textContent: String(v ?? ''), parentNode: this }]; this.children = []; },
    };
    return el;
  };
  const rvDoc = {
    createElement(tag) { return mkDomEl(tag, rvDoc); },
    createElementNS(_ns, tag) { return mkDomEl(tag, rvDoc); },
    createTextNode(txt) { return { nodeName: '#text', nodeType: 3, textContent: String(txt ?? '') }; },
    createTreeWalker() { return { nextNode: () => null }; },
  };
  const rootUl = mkDomEl('ul', rvDoc);
  const parentLi = mkDomEl('li', rvDoc);
  parentLi.dataset.line = '0';
  const parentP = mkDomEl('p', rvDoc);
  parentP.textContent = 'DOING 🤖 Cursor 主任务 ^cursor-sub-fold';
  parentLi.appendChild(parentP);
  const childUl = mkDomEl('ul', rvDoc);
  const liLink = mkDomEl('li', rvDoc); liLink.dataset.line = '1'; liLink.textContent = '🔗 Cursor：主任务';
  const liRound = mkDomEl('li', rvDoc); liRound.dataset.line = '2'; liRound.textContent = '第1轮：任务：排查；结论：已完成';
  const liSub = mkDomEl('li', rvDoc); liSub.dataset.line = '3';
  const subP = mkDomEl('p', rvDoc); subP.textContent = 'DONE 🤖 10:05-10:08 探索子代理';
  liSub.appendChild(subP);
  const subInnerUl = mkDomEl('ul', rvDoc);
  const liSubClock = mkDomEl('li', rvDoc); liSubClock.dataset.line = '4'; liSubClock.textContent = '⏱ 10:05–10:08 · 共 3m · 子代理 sub12345';
  const liSubSaid = mkDomEl('li', rvDoc); liSubSaid.dataset.line = '5'; liSubSaid.textContent = '💬 子代理发现根因';
  subInnerUl.appendChild(liSubClock);
  subInnerUl.appendChild(liSubSaid);
  liSub.appendChild(subInnerUl);
  childUl.appendChild(liLink);
  childUl.appendChild(liRound);
  childUl.appendChild(liSub);
  parentLi.appendChild(childUl);
  rootUl.appendChild(parentLi);

  plugin.settings.aiRecordDisplay = 'latest1';
  plugin.settings.aiRecordExpanded = {};
  plugin.settings.aiRecordClosed = {};
  const rvCleanup = renderAIRecords(rootUl, plugin, { getSectionInfo: () => ({ lineStart: 0, lineEnd: 5, text: subNote }), sourcePath: 'note.md' });
  assert.equal(liSub.classList.contains('ad-record-hidden'), true, 'Reading View hides completed subagent <li> when collapsed');
  assert.equal(liRound.classList.contains('ad-record-hidden'), false, 'Reading View keeps parent round conclusion visible');
  assert.equal(subInnerUl.dataset.adRecords, 'true', 'nested subagent list is marked to prevent duplicate toggle buttons');
  assert.equal(rootUl.querySelectorAll('button').length, 0, 'Reading View creates only the single parent toggle button (inside <p>, not nested inside subagent)');
  assert.equal(parentP.children.filter((c) => c.className === 'ad-records-toggle').length, 1);
  const rvToggle = parentP.children.find((c) => c.className === 'ad-records-toggle');
  assert.equal(rvToggle.children.length, 2, 'Reading View toggle renders only chevron + count');
  assert.equal(rvToggle._chevron.textContent, '⋯');
  rvToggle.onclick();
  assert.equal(rvToggle._chevron.textContent, '›', 'Reading View toggle switches chevron to › when expanded');
  assert.equal(liSub.classList.contains('ad-record-hidden'), false, 'clicking parent toggle expands completed subagent <li> in Reading View');
  rvCleanup();
  assert.equal(subInnerUl.dataset.adRecords, undefined, 'cleanup removes adRecords marker from nested subagent list');

  // Reading View B2+C table projection: single-row collapsed omits thead & duplicate prompt, toggle expands to 2-row table with header
  const rvTableNote = [
    '- DONE 🤖 01:47-01:54 核查邮件发件人可信度 ^rv-b2-1',
    '  - 💬 第1轮：任务：核查邮件发件人可信度；结论：仍在加载 <!-- ad-turn:rv1:1 -->',
    '  - 💬 第2轮：任务：核查域名 SPF；结论：验证通过 <!-- ad-turn:rv1:2 -->',
  ].join('\n');
  const rvTableUl = mkDomEl('ul', rvDoc);
  const rvParentLi = mkDomEl('li', rvDoc); rvParentLi.dataset.line = '0';
  const rvParentP = mkDomEl('p', rvDoc); rvParentP.textContent = 'DONE 🤖 01:47-01:54 核查邮件发件人可信度';
  rvParentLi.appendChild(rvParentP);
  const rvChildUl = mkDomEl('ul', rvDoc);
  const rvR1 = mkDomEl('li', rvDoc); rvR1.dataset.line = '1'; rvR1.textContent = '第1轮：任务：核查邮件发件人可信度；结论：仍在加载';
  const rvR2 = mkDomEl('li', rvDoc); rvR2.dataset.line = '2'; rvR2.textContent = '第2轮：任务：核查域名 SPF；结论：验证通过';
  rvChildUl.appendChild(rvR1); rvChildUl.appendChild(rvR2);
  rvParentLi.appendChild(rvChildUl);
  rvTableUl.appendChild(rvParentLi);
  const rvTablePlugin = {
    settings: { aiRecordDisplay: 'latest1', aiRecordDefaultView: 'table', aiRecordViews: {}, aiRecordExpanded: {}, aiRecordClosed: {} },
    agentShortNames: { claude: 'Claude' },
    saveSettings() {},
    refreshUI() {},
  };
  const rvFindTag = (root, tag) => {
    const out = [];
    if (String(root.tagName || '').toUpperCase() === tag.toUpperCase()) out.push(root);
    for (const c of root.children || []) out.push(...rvFindTag(c, tag));
    return out;
  };
  const rvTableCleanup = renderAIRecords(rvTableUl, rvTablePlugin, { getSectionInfo: () => ({ lineStart: 0, lineEnd: 2, text: rvTableNote }), sourcePath: 'note.md' });
  const rvHost = rvParentLi.children.find((c) => c.className === 'ad-record-reading-host');
  assert.ok(rvHost, 'Reading View mounts ad-record-reading-host for table mode');
  assert.equal(rvFindTag(rvHost, 'THEAD').length, 0, 'Reading View 1-row collapsed table omits thead');
  assert.equal(findAll(rvHost, 'ad-record-table--compact').length, 1);
  assert.equal(findAll(rvHost, 'ad-rt-compact-prompt').length, 1, 'latest1 picks round 2 whose prompt differs from parent title');
  const rvTableToggle = rvParentP.children.find((c) => c.className === 'ad-records-toggle');
  assert.equal(rvTableToggle._chevron.textContent, '⋯');
  rvTableToggle.onclick();
  assert.equal(rvTableToggle._chevron.textContent, '›');
  assert.equal(rvFindTag(rvHost, 'THEAD').length, 1, 'Reading View expanded multi-row table restores thead');
  assert.deepEqual(rvFindTag(rvHost, 'TH').map((th) => th.textContent), ['#', '提问', '结论']);
  rvTableCleanup();

  console.log('\nPASS record view switcher, table rendering, per-block persistence, DONE/shift persistence, live updates and generic delegate arrow');

// Default record view ("table") and live switching via aiRecordDefaultView
{
  const defPlugin = {
    settings: { aiRecordDisplay: 'latest1', aiRecordViews: {}, aiRecordExpanded: {}, aiRecordClosed: {} },
    agentShortNames: { claude: 'Claude' },
    saveSettings() {},
    refreshUI() {},
  };
  const defSrc = [
    '- DOING 默认表格一 ^ad-d1',
    '  - 💬 第1轮：内容 A <!-- ad-turn:s1:1 -->',
    '- DOING 默认表格二 ^ad-d2',
    '  - 💬 第1轮：内容 B <!-- ad-turn:s2:1 -->',
  ].join('\n');
  const defDoc = makeDoc(defSrc);
  const [defField] = aiRecordDisplayExtension(defPlugin, {});
  const d0 = defField.create({ doc: defDoc });
  assert.equal(d0.decorations.filter((d) => d.spec.block && d.spec.widget?.viewMode === 'table').length, 2, 'top-level blocks default to table view');

  const d1 = defField.update(d0, { docChanged: false, state: { doc: defDoc }, effects: [setRecordViewEffect.of({ key: 'ad-d1', view: 'outline' })] });
  assert.equal(defPlugin.settings.aiRecordViews['ad-d1'], 'outline', 'switching away from default table persists outline');
  assert.equal(d1.decorations.filter((d) => d.spec.block && d.spec.widget?.viewMode === 'table').length, 1);

  const d2 = defField.update(d1, { docChanged: false, state: { doc: defDoc }, effects: [setRecordViewEffect.of({ key: 'ad-d1', view: 'table' })] });
  assert.equal(defPlugin.settings.aiRecordViews['ad-d1'], undefined, 'reverting to active default cleans sparse override');

  defPlugin.settings.aiRecordDefaultView = 'timeline';
  const d3 = defField.update(d2, { docChanged: false, state: { doc: defDoc }, effects: [] });
  assert.equal(d3.decorations.filter((d) => d.spec.block && d.spec.widget?.viewMode === 'timeline').length, 2, 'updating aiRecordDefaultView re-renders un-overridden blocks');

  // Tree indentation alignment: RecordViewWidget tracks child depth in host wrapper & invalidates eq() on indent change.
  const tabTopSrc = [
    '- DOING 顶层任务 ^ad-indent-1',
    '\t- 💬 第1轮：内容 <!-- ad-turn:si1:1 -->',
  ].join('\n');
  const tabNestedSrc = [
    '\t- DOING 嵌套任务 ^ad-indent-1',
    '\t\t- 💬 第1轮：内容 <!-- ad-turn:si1:1 -->',
  ].join('\n');
  const spaceNestedSrc = [
    '  - DOING 空格嵌套 ^ad-indent-2',
    '    - 💬 第1轮：内容 <!-- ad-turn:si2:1 -->',
  ].join('\n');
  const indPlugin = {
    settings: { aiRecordDisplay: 'latest1', aiRecordDefaultView: 'table', aiRecordViews: {}, aiRecordExpanded: {}, aiRecordClosed: {} },
    agentShortNames: { claude: 'Claude' },
    saveSettings() {},
    refreshUI() {},
  };
  const [indField] = aiRecordDisplayExtension(indPlugin, {});
  const indTopState = indField.create({ doc: makeDoc(tabTopSrc) });
  const indTopWidget = indTopState.decorations.find((d) => d.spec.block && d.spec.widget?.rows)?.spec.widget;
  assert.equal(indTopWidget.indentDepth, 1);
  const indTopDom = indTopWidget.toDOM(fakeView);
  assert.equal(indTopDom.className, 'ad-record-view-host');
  assert.equal(indTopDom.dataset.view, 'table');
  assert.equal(indTopDom.dataset.indentDepth, '1');
  assert.equal(findAll(indTopDom, 'ad-record-table-wrap').length, 1);

  const indNestedState = indField.create({ doc: makeDoc(tabNestedSrc) });
  const indNestedWidget = indNestedState.decorations.find((d) => d.spec.block && d.spec.widget?.rows)?.spec.widget;
  assert.equal(indNestedWidget.indentDepth, 2);
  assert.equal(indNestedWidget.eq(indTopWidget), false, 'indenting a parent block invalidates widget equality');
  const indNestedDom = indNestedWidget.toDOM(fakeView);
  assert.equal(indNestedDom.dataset.indentDepth, '2');

  const spaceNestedState = indField.create({ doc: makeDoc(spaceNestedSrc) });
  const spaceNestedWidget = spaceNestedState.decorations.find((d) => d.spec.block && d.spec.widget?.rows)?.spec.widget;
  assert.equal(spaceNestedWidget.indentDepth, 2);

  // Scheme B2+C DOM verification: 1-row headerless stacked layout vs 2+-row light header table
  const findTag = (root, tag) => {
    const out = [];
    if (String(root.tagName || '').toUpperCase() === tag.toUpperCase()) out.push(root);
    for (const c of root.children || []) out.push(...findTag(c, tag));
    return out;
  };
  const b2Plugin = {
    settings: { aiRecordDisplay: 'latest1', aiRecordDefaultView: 'table', aiRecordViews: {}, aiRecordExpanded: {}, aiRecordClosed: {} },
    agentShortNames: { claude: 'Claude' },
    saveSettings() {},
    refreshUI() {},
  };
  const [b2Field] = aiRecordDisplayExtension(b2Plugin, {});
  const b2SrcSingle = [
    '- DONE 🤖 00:00-00:03 核查一致性 ^ad-b2-single',
    '  - 💬 第1轮：任务：仓库和文件都对齐了吗；结论：均已对齐 <!-- ad-turn:s1:1 -->',
    '- DONE 🤖 01:47-01:54 核查邮件发件人可信度 ^ad-b2-dup',
    '  - 💬 第1轮：任务：核查邮件发件人可信度；结论：仍在加载 <!-- ad-turn:s2:1 -->',
    '  - 💬 第2轮：任务：核查邮件发件人可信度；结论：验证通过 <!-- ad-turn:s2:2 -->',
  ].join('\n');
  const b2State = b2Field.create({ doc: makeDoc(b2SrcSingle) });
  const b2Widgets = b2State.decorations.filter((d) => d.spec.block && d.spec.widget?.rows).map((d) => d.spec.widget);
  assert.equal(b2Widgets.length, 2);

  const singleDom = b2Widgets[0].toDOM(fakeView);
  assert.equal(findAll(singleDom, 'ad-record-table--compact').length, 1, '1-row table uses compact class');
  assert.equal(findTag(singleDom, 'THEAD').length, 0, '1-row table omits thead');
  assert.equal(findAll(singleDom, 'ad-rt-compact-prompt').length, 1, '1-row non-duplicate renders stacked prompt');
  assert.equal(findAll(singleDom, 'ad-rt-q-tag')[0]?.textContent, '问');
  assert.equal(findAll(singleDom, 'ad-rt-compact-conclusion').length, 1);

  const dupSingleDom = b2Widgets[1].toDOM(fakeView);
  assert.equal(findTag(dupSingleDom, 'THEAD').length, 0);
  assert.equal(findAll(dupSingleDom, 'ad-rt-compact-prompt').length, 0, 'Scheme C hides duplicate prompt in 1-row mode');

  b2Plugin.settings.aiRecordDisplay = 'expanded';
  const b2Expanded = b2Field.update(b2State, { docChanged: false, state: { doc: makeDoc(b2SrcSingle) }, effects: [] });
  const expWidgets = b2Expanded.decorations.filter((d) => d.spec.block && d.spec.widget?.rows).map((d) => d.spec.widget);
  const multiDupDom = expWidgets[1].toDOM(fakeView);
  assert.equal(findAll(multiDupDom, 'ad-record-table--compact').length, 0, '2-row table uses full table layout');
  assert.equal(findTag(multiDupDom, 'THEAD').length, 1, '2-row table renders thead');
  assert.deepEqual(findTag(multiDupDom, 'TH').map((th) => th.textContent), ['#', '结论'], 'Scheme C omits duplicate 提问 header in multi-row mode');

  const multiSrc = [
    '- DONE 🤖 00:00-00:03 核查一致性 ^ad-b2-multi',
    '  - 💬 第1轮：任务：第一步查仓库；结论：仓库对齐 <!-- ad-turn:s3:1 -->',
    '  - 💬 第2轮：任务：第二步查文件；结论：文件对齐 <!-- ad-turn:s3:2 -->',
  ].join('\n');
  const multiDom = b2Field.create({ doc: makeDoc(multiSrc) }).decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget.toDOM(fakeView);
  assert.deepEqual(findTag(multiDom, 'TH').map((th) => th.textContent), ['#', '提问', '结论'], 'multi-row table uses concise light headers');

  // Editing parent title invalidates RecordViewWidget.eq() and re-evaluates Scheme C
  const titleBefore = [
    '- DONE 🤖 01:47-01:54 核查邮件发件人可信度 ^ad-title-edit',
    '  - 💬 第1轮：任务：核查邮件发件人可信度；结论：仍在加载 <!-- ad-turn:te1:1 -->',
  ].join('\n');
  const titleAfter = titleBefore.replace('核查邮件发件人可信度 ^ad-title-edit', '核查发件人 ^ad-title-edit');
  const stBefore = b2Field.create({ doc: makeDoc(titleBefore) });
  const wBefore = stBefore.decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget;
  assert.equal(wBefore.model.hasPromptCol, false);
  const stAfter = b2Field.update(stBefore, { docChanged: true, state: { doc: makeDoc(titleAfter) }, effects: [] });
  const wAfter = stAfter.decorations.find((d) => d.spec.block && d.spec.widget?.rows).spec.widget;
  assert.equal(wAfter.eq(wBefore), false, 'parent title change invalidates widget equality');
  assert.equal(wAfter.model.hasPromptCol, true, 'non-matching edited title reveals prompt');
  assert.equal(findAll(wAfter.toDOM(fakeView), 'ad-rt-compact-prompt').length, 1);

  // timelineSpanMeta respects Nautilus Spiral dayCutoff so late-night rounds stay on the same business day
  const lateNightRows = [
    { startedAt: new Date(2026, 10, 16, 23, 30, 0).getTime() },
    { startedAt: new Date(2026, 10, 17, 1, 30, 0).getTime() },
  ];
  assert.deepEqual(timelineSpanMeta(lateNightRows), { timed: true, dated: true }, 'dayCutoff=0 splits 23:30 and 01:30 across midnight');
  assert.deepEqual(timelineSpanMeta(lateNightRows, { dayCutoff: 4 }), { timed: true, dated: false }, 'dayCutoff=4 keeps 23:30 and 01:30 in the same business day');
  assert.deepEqual(
    timelineSpanMeta([
      { startedAt: new Date(2026, 10, 16, 23, 30, 0).getTime() },
      { startedAt: new Date(2026, 10, 17, 9, 0, 0).getTime() },
    ], { dayCutoff: 4 }),
    { timed: true, dated: true },
    '09:00 next morning still crosses day boundary even with dayCutoff=4',
  );
}
}
});
