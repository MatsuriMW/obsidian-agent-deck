// Consolidated test suite: record-views.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from record-views.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');
const J = await import('../src/journal/index.js');
const { RECORD_VIEWS,
  aiRecordGroups,
  recordViewMode,
  visibleTableEntries,
  parseAiRecordRow,
  buildTableModel,
  parentTaskTitle,
  recordBadgeLabel,
  timelineSpanMeta } = await import('../src/journal/ai-records.js');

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

}

// --- merged from record-menu.test.mjs ---
{
// 记录右键菜单的纯逻辑：置顶分区、母任务定位、复制与删除范围。
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');

const { RECORD_MENU_SECTION,
  createRecordMenuSection,
  parentTimelineLine,
  recordCopyText,
  recordDeleteRange } = await import('../src/ui/record-views/record-menu.js');

const lines = [
  "- DOING 03:59-04:36 **agent-deck -> 修千问** ^dsh-0sutfssgux",
  "\t- 💬 第13轮：任务：提取信息增量；结论：已写入 2026_11_18.md。 <!-- ad-turn:0sutfssgux:13 -->",
  "\t\t- ⏱ 03:59–04:36 · 共 37m · 27k tok · DSH <!-- ad-clock:abc123 -->",
  "\t- 💬 第12轮：任务：继续说明 compact；结论：各家机制不同。",
  "- TODO 下一件事",
];

test("createRecordMenuSection puts the record section first and keeps it unique", () => {
  const menu = { sections: ["action", "selection"] };
  assert.equal(createRecordMenuSection(menu), true);
  assert.deepEqual(menu.sections, [RECORD_MENU_SECTION, "action", "selection"]);
  // 再调用一次不会重复插入
  assert.equal(createRecordMenuSection(menu), true);
  assert.deepEqual(menu.sections, [RECORD_MENU_SECTION, "action", "selection"]);
  // 不在第一位时会被移到第一位
  const again = { sections: ["action", RECORD_MENU_SECTION, "selection"] };
  createRecordMenuSection(again);
  assert.deepEqual(again.sections, [RECORD_MENU_SECTION, "action", "selection"]);
});

test("createRecordMenuSection degrades when the Menu API has no sections array", () => {
  assert.equal(createRecordMenuSection({}), false);
  assert.equal(createRecordMenuSection({ sections: null }), false);
});

test("parentTimelineLine finds the owning task line, not the nested clock line", () => {
  assert.equal(parentTimelineLine(lines, 1), 0);
  assert.equal(parentTimelineLine(lines, 2), 1);
  assert.equal(parentTimelineLine(lines, 0), -1);
});

test("recordCopyText strips the bullet and hidden turn marker, and can keep only the result", () => {
  const record = "  - 💬 第13轮：任务：提取信息增量；结论：已写入 2026_11_18.md。 <!-- ad-turn:0sutfssgux:13 -->";
  assert.equal(recordCopyText(record), "💬 第13轮：任务：提取信息增量；结论：已写入 2026_11_18.md。");
  assert.equal(recordCopyText(record, "conclusion"), "已写入 2026_11_18.md。");
  assert.equal(recordCopyText("💬 没有结论标记", "conclusion"), "💬 没有结论标记");
});

test("recordDeleteRange removes a record with its children but stops at the next sibling", () => {
  const range = recordDeleteRange(lines, 1);
  assert.deepEqual(range, { from: { line: 1, ch: 0 }, to: { line: 3, ch: 0 } });
  // 最后一行没有后继时删到行尾
  const tail = recordDeleteRange(["  - 💬 第一轮", "  - 💬 第二轮"], 1);
  assert.deepEqual(tail, { from: { line: 1, ch: 0 }, to: { line: 1, ch: "  - 💬 第二轮".length } });
  assert.deepEqual(recordDeleteRange(lines, 0)?.to, { line: 4, ch: 0 });
});

test("recordDeleteRange ignores non-list lines", () => {
  assert.equal(recordDeleteRange(["普通段落", "- 💬 记录"], 0), null);
  assert.equal(recordDeleteRange(undefined, 0), null);
});

}

// --- merged from record-refresh.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

test("record refresh", async () => {
const cmStub = `export class WidgetType{}; export const Decoration={set:r=>r,replace:spec=>({range:(from,to)=>({from,to,spec})}),line:spec=>({range:from=>({from,to:from,spec})}),widget:spec=>({range:from=>({from,to:from,spec})})}, EditorView={}, EditorState={transactionFilter:{of:f=>f}}, StateEffect={define:()=>{const t={of:value=>({type:t,value,is:x=>x===t})};return t}}, StateField={define:c=>c}, ViewPlugin={fromClass:c=>c}, foldedRanges=s=>({between:(a,b,fn)=>{for(const f of s.folds||[])fn(f.from,f.to)}}), foldEffect={of:value=>({type:foldEffect,value,is:x=>x===foldEffect})}, unfoldEffect={of:value=>({type:unfoldEffect,value,is:x=>x===unfoldEffect})};`;
const { aiRecordDisplayExtension, setRecordsOpenEffect, foldEffect } = await loadPluginBundle(
  "export * from './src/ui/record-views/record-display.js'; export {foldEffect,unfoldEffect} from '@codemirror/language';",
  { cmStub },
);
{
 const plugin={settings:{aiRecordDefaultView:'outline'},saveSettings(){},refreshUI(){}};
 const [field,guardHiddenTail,UnfoldPlugin]=aiRecordDisplayExtension(plugin,{});
 const state={doc:{toString:()=>'',line:()=>({from:0,to:0})}};
 const value=field.create(state);
 const after=field.update(value,{state,effects:[],docChanged:false,selection:{}});
 assert.equal(after,value,'moving the cursor must reuse record decorations instead of parsing the whole note');

 const text='- DOING task ^ad-test\n  - 🔗 [Codex](codex://threads/11111111-2222-3333-4444-555555555555)\n  - 💬 result';
 const lines=text.split('\n');
 const doc={toString:()=>text,line(n){const from=lines.slice(0,n-1).reduce((sum,l)=>sum+l.length+1,0);return {from,to:from+lines[n-1].length}}};
 plugin.settings.aiRecordExpanded={'ad-test':true};
 plugin.redundantSessionLink=()=>1;
 const decos=field.create({doc}).decorations;
 const link=doc.line(2);
 assert.ok(decos.some(r=>r.from<=link.from&&r.to>=link.to),'duplicate link stays hidden even with history expanded');
 assert.equal(decos.find(r=>r.spec.widget)?.spec.widget.count,1,'duplicate binding is excluded from the record count');
 plugin.redundantSessionLink=()=>-1;
 const fallback=field.create({doc}).decorations;
 assert.ok(!fallback.some(r=>r.from<=link.from&&r.to>=link.to),'a unique fallback link stays visible');
 assert.ok(text.includes('codex://threads/'),'display filtering keeps source binding unchanged');
 const briefLines=['- DOING Brief ^ad-brief','  - 💬 任务：缓存、兼容；结论：修复、待发布','  - 💬 有用户子块的回复','    - TODO 用户的下一步'];
 const briefDoc={toString:()=>briefLines.join('\n'),line(n){const from=briefLines.slice(0,n-1).reduce((sum,l)=>sum+l.length+1,0);return {from,to:from+briefLines[n-1].length}}};
 plugin.settings.aiRecordExpanded={};
 const closedBrief=field.create({doc:briefDoc}).decorations;
 assert.ok(closedBrief.some(r=>r.spec.class?.includes('ad-record-brief-clamped')),'closed brief task/result gets the three-line display class');
 const protectedLine=briefDoc.line(3);
 assert.ok(!closedBrief.some(r=>r.from<=protectedLine.from&&r.to>=protectedLine.to),'the reply above user descendants is never hidden');
 plugin.settings.aiRecordExpanded={'ad-brief':true};
 assert.ok(!field.create({doc:briefDoc}).decorations.some(r=>r.spec.class?.includes('ad-record-brief-clamped')),'expanding history removes the line clamp');

 const layoutLines=['个人笔记','','<!-- agent-deck:layout:start -->','','---','<!-- agent-deck:section:active:heading -->','## 正在做','- DOING 跑着','','<!-- agent-deck:section:active:end -->','---','<!-- agent-deck:layout:end -->'];
 const layoutDoc={toString:()=>layoutLines.join('\n'),line(n){const from=layoutLines.slice(0,n-1).reduce((sum,l)=>sum+l.length+1,0);return {from,to:from+layoutLines[n-1].length}}};
 const layoutDecos=field.create({doc:layoutDoc}).decorations;
 const startLine=layoutDoc.line(3), ruleLine=layoutDoc.line(5), headingComment=layoutDoc.line(6), headingLine=layoutDoc.line(7);
 assert.ok(layoutDecos.some(r=>r.from<=startLine.from&&r.to>=startLine.to),'layout start comment is hidden');
 assert.ok(layoutDecos.some(r=>r.from<=headingComment.from&&r.to>=headingComment.to),'section heading comment is hidden');
 assert.ok(!layoutDecos.some(r=>r.from<=ruleLine.from&&r.to>ruleLine.from),'horizontal rule line start stays outside replacement range');
 assert.ok(!layoutDecos.some(r=>r.from<=headingLine.from&&r.to>headingLine.from),'section heading line start stays outside replacement range');

 const makeDoc=src=>{
  const arr=src.split('\n');
  const starts=[];let off=0;for(const l of arr){starts.push(off);off+=l.length+1;}
  return {
   length:src.length,
   toString:()=>src,
   line(n){const from=starts[n-1];return {number:n,from,to:from+arr[n-1].length,text:arr[n-1]};},
   lineAt(pos){let i=0;while(i+1<starts.length&&starts[i+1]<=pos)i++;return this.line(i+1);},
  };
 };
 const foldDoc=makeDoc('- DOING fold task ^ad-fold\n  - 💬 older\n  - 💬 latest');
 plugin.settings.aiRecordDisplay='latest1';
 plugin.settings.aiRecordExpanded={'ad-fold':true};
 const foldOpenTr={docChanged:false,effects:[foldEffect.of({from:foldDoc.line(1).to,to:foldDoc.line(3).to})],startState:{doc:foldDoc,selection:{main:{empty:true,head:0}}},selection:null,scrollIntoView:false};
 const collapsedTr=guardHiddenTail(foldOpenTr);
 assert.ok(collapsedTr.effects.some(e=>e.is(setRecordsOpenEffect)&&e.value.open===false&&e.value.keys.includes('ad-fold')),'native fold on an expanded latest1 group collapses to latest1 instead of folding the task');
 plugin.settings.aiRecordExpanded={};
 const passedFoldTr=guardHiddenTail(foldOpenTr);
 assert.equal(passedFoldTr,foldOpenTr,'native fold passes through once the group is already collapsed to latest1');

 const dispatched=[];
 const mockView={state:{doc:foldDoc,folds:[{from:foldDoc.line(1).to,to:foldDoc.line(3).to}]},dispatch:spec=>dispatched.push(spec)};
 const up=new UnfoldPlugin(mockView);up.destroy();up.run(mockView);
 assert.equal(dispatched.length,0,'parent task fold (including logseq-style-fold marker lines) is never forcefully unfolded');
 mockView.state.folds=[{from:foldDoc.line(2).from,to:foldDoc.line(3).to}];
 up.run(mockView);
 assert.equal(dispatched.length,1,'folds starting inside the AI record range are still unfolded');
 console.log('PASS selection-only transactions reuse AI record decorations and native fold interop');
}
});

}

// --- merged from record-icons.test.mjs ---
{
// node test/record-icons.test.mjs —— AI 日志圆圈轮次 icon、Agent 桌面小图标与新旧格式兼容测试
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: path } = await import('node:path');

test("record icons", async () => {
// Stub CodeMirror / Obsidian / PNG asset imports for headless Node testing.


const {
  matchRoundPrefix,
  matchRoundTextPrefix,
  matchBriefLabels,
  matchRobotMark,
  matchMemAnchor,
  matchContRef,
  agentFromClockLine,
  resolveLineAgent,
  recordIconsExtension,
  applyRecordIcons,
} = await import("../src/ui/record-views/record-icons.js");
const { syncSessionEntry } = await import("../src/journal/index.js");
const { isBriefRecord, parseAiRecordRow, aiRecordGroups, adBlockIdRanges } = await import("../src/journal/ai-records.js");
const { recordCopyText } = await import("../src/ui/record-views/record-menu.js");

// 1. 圆圈轮次前缀匹配：新格式 + 历史 💬 格式，跳过 ❓ / 📋 / 累计总结
{
  const m1 = matchRoundPrefix("\t- 第1轮：**任务**：修日志；**结论**：已完成");
  assert.deepEqual(m1, { from: 3, to: 7, round: 1 });

  const m2 = matchRoundPrefix("  - 💬 第12轮：任务：旧格式；结论：仍渲染圆圈");
  assert.deepEqual(m2, { from: 4, to: 12, round: 12 });

  const m3 = matchRoundPrefix("- Round 3: Done");
  assert.deepEqual(m3, { from: 2, to: 11, round: 3 });

  assert.equal(matchRoundPrefix("  - ❓ 第2轮：用户提问不换圆圈"), null);
  assert.equal(matchRoundPrefix("  - 📋 第2轮：步骤 1/3"), null);
  assert.equal(matchRoundPrefix("  - 💬 累计总结：阶段性汇总"), null);
  assert.equal(matchRoundPrefix("  - 普通笔记：第2轮讨论"), null);

  assert.deepEqual(matchRoundTextPrefix("第4轮：**任务**：测试"), { from: 0, to: 4, round: 4 });
  assert.deepEqual(matchRoundTextPrefix("💬 第5轮：旧记录"), { from: 0, to: 7, round: 5 });
  assert.equal(matchRoundTextPrefix("❓ 第4轮：提问"), null);

  const legacyLine = "\t- 💬 第2轮：任务：旧任务；结论：旧结论";
  const lbls = matchBriefLabels(legacyLine);
  assert.equal(lbls.length, 2);
  assert.equal(legacyLine.slice(lbls[0].from, lbls[0].to), "任务");
  assert.equal(legacyLine.slice(lbls[1].from, lbls[1].to), "结论");
  assert.equal(matchBriefLabels("\t- 第1轮：**任务**：已加粗；**结论**：不重复").length, 0);
}

// 2. 任务行 🤖 定位
{
  const hit1 = matchRobotMark("- DOING 🤖 09:00-09:30 **agent-deck -> 优化日志** ^claude-abc1234567");
  assert.ok(hit1);
  assert.equal("- DOING 🤖 09:00-09:30 **agent-deck -> 优化日志** ^claude-abc1234567".slice(hit1.from, hit1.to), "🤖");

  const hit2 = matchRobotMark("\t- DONE 09:00 🤖 旧格式任务");
  assert.ok(hit2);
  assert.equal("\t- DONE 09:00 🤖 旧格式任务".slice(hit2.from, hit2.to), "🤖");

  const hitLower = matchRobotMark("- doing 🤖 09:00-09:30 任务");
  assert.ok(hitLower);
  assert.equal("- doing 🤖 09:00-09:30 任务".slice(hitLower.from, hitLower.to), "🤖");

  assert.equal(matchRobotMark("普通段落里聊到 🤖 图标"), null);
  assert.equal(matchRobotMark("- 普通手写项里提到 🤖 符号"), null);
}

// 2b. Dream ^mem-* 锚点识别：仅匹配行尾带前置空白（或行首）的 ^mem-* 块号
{
  const sampleMemLine = "\t- 第13轮：**任务**：x；**结论**：y ^mem-415481c8";
  const m = matchMemAnchor(sampleMemLine);
  assert.deepEqual(m, { from: sampleMemLine.indexOf(" ^mem-"), to: sampleMemLine.length, id: "^mem-415481c8" });
  assert.deepEqual(matchMemAnchor("^mem-solo123 "), { from: 0, to: 12, id: "^mem-solo123" });
  assert.equal(matchMemAnchor("- DOING 🤖 **任务** ^ad-123456"), null);
  assert.equal(matchMemAnchor("- 普通文本 ^mem-1234 后面还有正文"), null);
  assert.equal(matchMemAnchor("- 无空格粘连^mem-1234"), null);
}

// 3. Agent 归属推断：blockId → 🔗 → ⏱ → autoLogState → 空（保留 🤖）
{
  const byId = resolveLineAgent(["- DOING 🤖 09:00 **任务** ^agy-fix-1234567890"], 0);
  assert.equal(byId, "antigravity");

  const byLink = resolveLineAgent([
    "- DONE 🤖 09:00-09:20 **任务**",
    "\t- 🔗 [Codex：修构建](codex://threads/11111111-2222-3333-4444-555555555555)",
  ], 0);
  assert.equal(byLink, "codex");

  assert.equal(agentFromClockLine("\t- ⏱ 09:00–09:20 · 共 20m · 12k tok · Claude"), "claude");
  assert.equal(agentFromClockLine("\t- ⏱ 09:00–09:20 · 共 20m · DSH"), "dsh");

  const byClockAfterDoneClean = resolveLineAgent([
    "- DONE 🤖 09:00-09:20 **已清理块号的任务**",
    "\t- 第1轮：**任务**：修样式；**结论**：已修复",
    "\t- ⏱ 09:00–09:20 · 共 20m · 8k tok · Cursor",
  ], 0);
  assert.equal(byClockAfterDoneClean, "cursor");

  const byState = resolveLineAgent(["- DONE 🤖 09:00 **状态表里的任务**"], 0, {
    plugin: {
      settings: {
        autoLogState: {
          "2026-11-23": {
            "sid-1": { key: "🤖 **状态表里的任务**", agent: "opencode" },
          },
        },
      },
    },
  });
  assert.equal(byState, "opencode");

  const unknown = resolveLineAgent(["- DONE 🤖 09:00 **未知来源**"], 0);
  assert.equal(unknown, "");
}

// 4. 新格式写入与解析、复制兼容
{
  const out = syncSessionEntry("- DOING 🤖 10:00 **调整日志格式** ^claude-log-1234567890", {
    sid: "s-log",
    agent: "claude",
    blockId: "claude-log-1234567890",
    detail: "brief",
    granularity: "round",
    rounds: [{ n: 1, ask: "调整日志格式", said: "已完成调整。" }],
  }).text;
  const line = out.split("\n")[1];
  assert.ok(line.includes("- 第1轮：**任务**：调整日志格式；**结论**：已完成调整。"), line);
  assert.ok(!line.includes("💬"), line);
  assert.equal(isBriefRecord(line), true);
  const parsed = parseAiRecordRow(line);
  assert.equal(parsed.kind, "result");
  assert.equal(parsed.round, 1);
  assert.equal(parsed.task, "调整日志格式");
  assert.equal(parsed.conclusion, "已完成调整。");
  assert.equal(recordCopyText(line, "conclusion"), "已完成调整。");
  assert.equal(aiRecordGroups(out).length, 1);
}

// 5. CM6 装饰器：替换圆圈、Agent 桌面 icon 与 ^mem-* 徽标，光标落入区间时让位给源码
{
  const lines = [
    "- DOING 🤖 10:00 **任务** ^codex-fix-1234567890",
    "\t- 第1轮：**任务**：改样式；**结论**：已完成 ^mem-415481c8",
    "\t- 💬 第2轮：老格式结论",
    "\t- ❓ 第3轮：追问保持原样",
    "- DONE 🤖 11:00 **未知来源保留机器人**",
  ];
  const fullText = lines.join("\n");
  const offsets = [];
  let cursor = 0;
  for (const l of lines) {
    offsets.push({ from: cursor, to: cursor + l.length, text: l });
    cursor += l.length + 1;
  }
  const makeView = (selFrom, selTo) => ({
    state: {
      doc: {
        toString: () => fullText,
        lineAt(pos) {
          for (let i = 0; i < offsets.length; i++) {
            if (pos <= offsets[i].to) return { number: i + 1, ...offsets[i] };
          }
          const last = offsets.length - 1;
          return { number: last + 1, ...offsets[last] };
        },
      },
      selection: { ranges: [{ from: selFrom, to: selTo }] },
      field: () => null,
    },
    visibleRanges: [{ from: 0, to: fullText.length }],
  });

  const ext = recordIconsExtension({}, { codex: "data:image/png;base64,AAA" });
  const inst = new ext.cls(makeView(fullText.length, fullText.length));
  assert.equal(inst.decorations.length, 4, "replaces codex 🤖 + round 1 + ^mem-* + legacy round 2, skips ❓ and unknown 🤖");
  assert.equal(inst.decorations[0].value.widget.agent, "codex");
  assert.equal(inst.decorations[1].value.widget.round, 1);
  assert.equal(inst.decorations[2].value.widget.id, "^mem-415481c8");
  assert.equal(inst.decorations[3].value.widget.round, 2);
  for (let i = 1; i < inst.decorations.length; i++) {
    assert.ok(inst.decorations[i].from >= inst.decorations[i - 1].to, "decorations remain strictly ascending");
  }

  // 光标停在「第1轮：」内部时，该项退回源码
  const round1From = offsets[1].from + 3;
  const instEditing = new ext.cls(makeView(round1From, round1From));
  assert.equal(instEditing.decorations.length, 3, "selection touching round 1 reveals raw markdown");

  // 光标停在 ^mem-415481c8 内部时，块号退回源码
  const memPos = offsets[1].to - 3;
  const instEditingMem = new ext.cls(makeView(memPos, memPos));
  assert.equal(instEditingMem.decorations.length, 3, "selection touching ^mem-* reveals raw block id");

  // 圆圈徽章与记忆锚点徽章 DOM 结构
  const makeEl = (tag) => ({
    tagName: tag.toUpperCase(),
    className: "",
    dataset: {},
    attrs: {},
    children: [],
    _text: "",
    appendChild(c) { this.children.push(c); return c; },
    setAttribute(k, v) { this.attrs[k] = String(v); },
    get textContent() { return this.children.length ? this.children.map((c) => c.textContent).join("") : this._text; },
    set textContent(v) { this._text = String(v); },
  });
  const fakeDoc = {
    createElement: makeEl,
    createElementNS: (_ns, tag) => makeEl(tag),
  };
  const RoundBadgeWidgetCls = inst.decorations[1].value.widget.constructor;
  const badgeEl = new RoundBadgeWidgetCls(9).toDOM({ dom: { ownerDocument: fakeDoc } });
  assert.equal(badgeEl.className, "ad-round-badge");
  assert.equal(badgeEl.dataset.round, "9");
  assert.equal(badgeEl.children.length, 1);
  assert.equal(badgeEl.children[0].className, "ad-round-badge__num");
  assert.equal(badgeEl.children[0].textContent, "9");
  assert.equal(badgeEl.textContent, "9");
  assert.equal(badgeEl.title, "第 9 轮");
  assert.equal(badgeEl.attrs["aria-label"], "第 9 轮");

  const MemAnchorWidgetCls = inst.decorations[2].value.widget.constructor;
  const memEl = new MemAnchorWidgetCls("^mem-415481c8").toDOM({ dom: { ownerDocument: fakeDoc } });
  assert.equal(memEl.className, "ad-mem-anchor");
  assert.equal(memEl.dataset.memId, "^mem-415481c8");
  assert.equal(memEl.children.length, 1);
  assert.equal(memEl.children[0].tagName, "SVG");
  assert.equal(memEl.children[0].attrs.class, "ad-mem-anchor__icon");
  assert.match(memEl.title, /\^mem-415481c8/);

  // 跨天续聊引用匹配、注释隐藏与徽标装饰（Live Preview + Reading View）
  const contLine = "- 📎 续聊 [[2026_12_01#^abc123|优化三件套并制作推广卡片]] · 00:01–01:24 · 第 9–20 轮 · Antigravity <!-- ad-cont:0ydq2rxvs1:8704c85e -->";
  const contHit = matchContRef(contLine);
  assert.ok(contHit);
  assert.equal(contLine.slice(contHit.prefixFrom, contHit.prefixTo), "📎 续聊 ");
  assert.equal(contLine.slice(contHit.metaFrom, contHit.metaTo), " · 00:01–01:24 · 第 9–20 轮 · Antigravity");
  assert.equal(contLine.slice(contHit.agentTailFrom, contHit.agentTailTo), " · Antigravity");
  assert.equal(contHit.agent, "antigravity");

  const enContLine = "- 📎 Continued [[2026_12_01#^abc123|Spiral polish]] · 00:01–01:24 · Claude <!-- ad-cont:abc:def1 -->";
  const enHit = matchContRef(enContLine);
  assert.ok(enHit);
  assert.equal(enHit.agent, "claude");

  const hiddenOnlyCont = adBlockIdRanges(contLine);
  assert.equal(hiddenOnlyCont.length, 1, "adBlockIdRanges hides trailing <!-- ad-cont:... --> even without ^ on line");
  assert.equal(contLine.slice(hiddenOnlyCont[0].from, hiddenOnlyCont[0].to), " <!-- ad-cont:0ydq2rxvs1:8704c85e -->");

  const contExt = recordIconsExtension({}, { antigravity: "data:image/png;base64,AAA" });
  const contView = {
    visibleRanges: [{ from: 0, to: contLine.length }],
    state: {
      doc: {
        lines: 1,
        lineAt() { return { from: 0, to: contLine.length, text: contLine, number: 1 }; },
        line() { return { from: 0, to: contLine.length, text: contLine, number: 1 }; },
      },
      selection: { ranges: [{ from: contLine.length, to: contLine.length }] },
    },
  };
  const contInst = new contExt.cls(contView);
  assert.equal(contInst.decorations[0].value.kind, "line");
  assert.equal(contInst.decorations[0].value.class, "ad-cont-line");
  assert.equal(contInst.decorations[1].value.kind, "replace");
  assert.equal(contInst.decorations[2].value.kind, "mark");
  assert.equal(contInst.decorations[2].value.class, "ad-cont-meta");
  assert.equal(contLine.slice(contInst.decorations[2].from, contInst.decorations[2].to), " · 00:01–01:24 · 第 9–20 轮");
  assert.equal(contInst.decorations[3].value.kind, "replace", "hides redundant trailing agent label when agent icon is shown");
  assert.equal(contLine.slice(contInst.decorations[3].from, contInst.decorations[3].to), " · Antigravity");

  const contCursorInTailView = {
    ...contView,
    state: {
      ...contView.state,
      selection: { ranges: [{ from: contHit.agentTailFrom + 3, to: contHit.agentTailFrom + 3 }] },
    },
  };
  const contCursorTailInst = new contExt.cls(contCursorInTailView);
  assert.equal(contCursorTailInst.decorations[3].value.kind, "mark", "reveals raw agent tail when cursor is inside it");
  assert.equal(contCursorTailInst.decorations[3].value.class, "ad-cont-meta");

  const contBadgeEl = contInst.decorations[1].value.widget.toDOM({ dom: { ownerDocument: fakeDoc } });
  assert.equal(contBadgeEl.className, "ad-cont-badge");
  assert.equal(contBadgeEl.children.some((c) => c.className === "ad-cont-badge__agent"), true);
  assert.equal(contBadgeEl.children.every((c) => !c.textContent), true, "ContBadgeWidget omits visible 续聊 text");
  assert.match(contBadgeEl.title, /跨天续聊.*Antigravity/);

  // Reading View post-processor on continuation ref <li>
  const makeNode = (tag, text = "") => {
    const node = {
      tagName: tag.toUpperCase(),
      nodeType: tag === "#text" ? 3 : 1,
      className: "",
      _cls: new Set(),
      dataset: {},
      attrs: {},
      children: [],
      childNodes: [],
      _text: text,
      classList: {
        add(...cs) { cs.forEach((c) => node._cls.add(c)); node.className = [...node._cls].join(" "); },
        contains(c) { return node._cls.has(c); },
      },
      appendChild(c) { this.children.push(c); this.childNodes.push(c); return c; },
      setAttribute(k, v) { this.attrs[k] = String(v); },
      matches(sel) { return sel === "a.internal-link" && this.tagName === "A" && this._cls.has("internal-link"); },
      closest() { return null; },
      querySelector() { return null; },
      querySelectorAll(sel) { return sel === "li" && this.tagName === "UL" ? this.children : []; },
      replaceWith(rep) {
        if (!this.parent) return;
        const idx = this.parent.childNodes.indexOf(this);
        if (idx >= 0) this.parent.childNodes[idx] = rep;
      },
      get textContent() { return this.nodeType === 3 ? this._text : (this.childNodes.length ? this.childNodes.map((c) => c.textContent).join("") : this._text); },
      set textContent(v) { this._text = String(v); },
    };
    return node;
  };
  const ul2 = makeNode("ul");
  ul2.ownerDocument = {
    createElement: (tag) => makeNode(tag),
    createElementNS: (_ns, tag) => makeNode(tag),
  };
  const li2 = makeNode("li");
  li2.parent = ul2;
  const tLead = makeNode("#text", "📎 续聊 ");
  tLead.parent = li2;
  const aLink = makeNode("a", "设计番茄骰子插件方案");
  aLink.classList.add("internal-link");
  aLink.parent = li2;
  const tTail = makeNode("#text", " · 00:01–01:24 · Antigravity");
  tTail.parent = li2;
  li2.childNodes.push(tLead, aLink, tTail);
  ul2.children.push(li2);
  applyRecordIcons(ul2, { images: { antigravity: "data:image/png;base64,iVBORw0KGgo=" } });
  assert.ok(li2.classList.contains("ad-cont-item"));
  assert.equal(li2.childNodes[0].className, "ad-cont-badge");
  assert.equal(li2.childNodes[2].className, "ad-cont-meta");
  assert.equal(li2.childNodes[2].textContent, " · 00:01–01:24", "Reading View strips redundant trailing agent name when icon is shown");
}

{
  const rootDir = path.resolve(import.meta.dirname, "..");
  const recordCss = fs.readFileSync(path.join(rootDir, "src/styles/views/record-views.css"), "utf8");
  const editorCss = fs.readFileSync(path.join(rootDir, "src/styles/views/editor.css"), "utf8");
  const inlineCss = fs.readFileSync(path.join(rootDir, "src/styles/base/inline-note.css"), "utf8");
  const pillsCss = fs.readFileSync(path.join(rootDir, "src/styles/base/pills.css"), "utf8");
  for (const selector of [
    ".markdown-source-view.mod-cm6 .cm-line.ad-record-line,",
    ".markdown-source-view.mod-cm6 .cm-line.ad-cont-line,",
    ".ad-cont-meta {",
  ]) {
    const start = recordCss.indexOf(selector);
    assert.ok(start >= 0, `Expected CSS block for ${selector}`);
    const end = recordCss.indexOf("}", start);
    assert.equal(recordCss.slice(start, end).includes("font-size:"), false, `${selector} must not override body font-size`);
  }
  assert.equal(pillsCss.includes(".ad-cont-badge"), false, "borderless .ad-cont-badge must not use capsule tokens from pills.css");
  const contBadgeStart = inlineCss.indexOf(".ad-cont-badge {");
  assert.ok(contBadgeStart >= 0, "Expected .ad-cont-badge rule in base/inline-note.css");
  const contBadgeBlock = inlineCss.slice(contBadgeStart, inlineCss.indexOf("}", contBadgeStart));
  assert.equal(/\b(?:border|background)\s*:/.test(contBadgeBlock), false, ".ad-cont-badge is borderless and transparent");
  assert.equal(inlineCss.includes(".ad-agent-mark__img,\n.ad-cont-badge__agent"), true, "Agent and continuation icons share unified size/radius rules");
  assert.equal(recordCss.includes(".cm-underline") && recordCss.includes("text-decoration: none"), true, "continuation links clear CM6 default underline at rest");
  const progStart = editorCss.indexOf(".ad-prog {");
  assert.ok(progStart >= 0, "Expected .ad-prog rule in editor.css");
  const progBlock = editorCss.slice(progStart, editorCss.indexOf("\n  &", progStart));
  assert.equal(progBlock.includes("var(--font-text-size"), true, ".ad-prog should anchor size to --font-text-size rather than parent em");

  const tokStart = editorCss.indexOf(".ad-tok-dbs {");
  assert.ok(tokStart >= 0, "Expected .ad-tok-dbs rule in editor.css");
  const tokBlock = editorCss.slice(tokStart, editorCss.indexOf("\n  &:", tokStart));
  assert.equal(tokBlock.includes("var(--color-purple)"), false, ".ad-tok-dbs must not use purple");
  assert.equal(tokBlock.includes("var(--ad-board-accent"), true, ".ad-tok-dbs must use neutral slate --ad-board-accent");
  assert.equal(editorCss.includes(".ad-pill__reply") && editorCss.includes("var(--ad-board-accent"), true);
  assert.equal(recordCss.includes("color: var(--ad-board-accent") && recordCss.includes(".ad-mem-anchor") && recordCss.includes(".ad-record-line--pinned"), true);
}

console.log("PASS record-icons: round badge, agent desktop mark, bold task/conclusion and legacy compatibility");
});

}

// --- merged from universal-record-rules.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');

const J=await import('../src/journal/index.js');const {AutoLog}=await import('../src/journal/autolog.js');
const {JournalSync}=await import('../src/journal/sync.js');
const {planJournal,renderJournal}=await import('../src/journal/organize.js');
const {DEFAULT_RECORD_RULES,resolveRecordRules}=await import('../src/constants.js');
const agents=['claude','codex','dsh','workbuddy','antigravity','opencode','qoder','cursor','grokbot'];
const url='https://example.com/project/very-long-reference-document?source=all-agent-clients';
const title='10:30 前检查  [[工作计划|我的计划]]，保留用户改名';
for(const agent of agents)test(`${agent}: shared journal rules preserve semantics, compact links, edited titles and cleanup`,()=>{
 const sid=agent+'-universal-rules',blockId=J.makeBlockId(sid,agent,'journal-rules');
 const al=new AutoLog({settings:{}}),rec={key:'旧标题',label:'旧标题',created:true,agent,blockId};
 let note=`- DOING 🤖 09:00-09:30 ${title} ^${blockId}\n`+J.linkLine('  ',agent,'任务',sid);
 note=al.autoLine(note,rec,{sid,agent,segs:[[540,600]]},'paused').text;
 assert.ok(note.includes(title),'edited title is verbatim');
 const options={sid,agent,blockId,detail:'brief',granularity:'round',rounds:[{n:1,ask:'参考 '+url+' 修复缓存',summary:'缓存修复完成，尚未发布。',said:'原始回复与模型名称不影响公共格式'}]};
 note=J.syncSessionEntry(note,options).text;
 assert.ok(note.includes(`[🔗](${url})`),'full link remains clickable');
 assert.ok(note.includes('修复缓存')&&note.includes('缓存修复完成，尚未发布'),'task and outcome retain their meaning');
 assert.ok(note.includes(title));assert.equal(J.syncSessionEntry(note,options).text,note,'repeat scan is stable');
 note=al.autoLine(note,rec,{sid,agent,segs:[[540,600]]},'done').text;
 note=J.cleanCompletedIdentifiers(note);
 assert.ok(note.includes(title)&&note.includes(sid));assert.ok(!note.includes('^'+blockId)&&!note.includes('<!-- ad-turn:'));
});

test('recordRules layer: defaults, clamping, boldAutoTitle idempotency, mergeTasks, bindInto & AutoLog toggles', async () => {
 assert.deepEqual(DEFAULT_RECORD_RULES, { boldTitle: true, projectPrefix: true, projectWikiLink: false, showTimeRange: false, titleMax: 22 });
 assert.deepEqual(resolveRecordRules({}), DEFAULT_RECORD_RULES);
 assert.deepEqual(resolveRecordRules({ recordRules: { boldTitle: false, projectPrefix: false, projectWikiLink: true, showTimeRange: true, titleMax: 99 } }), { boldTitle: false, projectPrefix: false, projectWikiLink: true, showTimeRange: true, titleMax: 60 });
 assert.equal(resolveRecordRules({ recordRules: { titleMax: 3 } }).titleMax, 22);
 assert.equal(J.boldAutoTitle('修复缓存'), '**修复缓存**');
 assert.equal(J.boldAutoTitle('**修复缓存**'), '**修复缓存**', 'boldAutoTitle must not double-wrap ****');
 assert.equal(J.formatProjectAutoTitle('**agent-deck -> 修复缓存问题**', 'agent-deck', 22), 'agent-deck -> 修复缓存问题');

 // bindInto honors recordRules (default showTimeRange=false, explicit showTimeRange=true, boldTitle off, custom titleMax)
 const longTitle = '实现一套可配置且极其详细的自动记录格式规则系统以便测试长度限制';
 const bindDefault = J.bindInto('', 0, { agent: 'codex', sid: '00000000-0000-0000-0000-000000000001', title: '修复缓存', since: '09:00', until: '09:15', state: 'run' });
 assert.ok(bindDefault.text.startsWith('- DOING 🤖 **修复缓存**'));
 const bindWithRange = J.bindInto('', 0, { agent: 'codex', sid: '00000000-0000-0000-0000-000000000003', title: '修复缓存', since: '09:00', until: '09:15', state: 'run' }, { rules: { showTimeRange: true } });
 assert.ok(bindWithRange.text.startsWith('- DOING 🤖 09:00-09:15 **修复缓存**'));
 const bindCustom = J.bindInto('', 0, { agent: 'codex', sid: '00000000-0000-0000-0000-000000000002', title: longTitle, since: '09:00', until: '09:15', state: 'run' }, { rules: { boldTitle: false, showTimeRange: false, titleMax: 10 } });
 const firstLine = bindCustom.text.split('\n')[0];
 assert.equal(firstLine, '- DOING 🤖 实现一套可配置且极其', `got: ${firstLine}`);
 assert.ok(!firstLine.includes('**') && !firstLine.includes('09:00-09:15'));

 // mergeTasks between two AI lines honors showTimeRange and does not duplicate 🤖 / HH:MM-HH:MM
 const merged = J.mergeTasks('- DOING 🤖 09:05-09:20 **任务B** ^ad-b\n', 0, 1, {});
 assert.equal(merged.error !== undefined, true);
 const twoTasks = '- DOING 🤖 09:00-09:10 **任务A** ^ad-a\n- DOING 🤖 09:05-09:20 **任务B** ^ad-b\n';
 const mDefault = J.mergeTasks(twoTasks, 1, 0);
 assert.equal(mDefault.text.split('\n')[0], '- DOING 🤖 **任务A** ^ad-a');
 const mOk = J.mergeTasks(twoTasks, 1, 0, { showTimeRange: true });
 assert.equal(mOk.text.split('\n')[0], '- DOING 🤖 09:00-09:20 **任务A** ^ad-a');

 // AutoLog honors recordRules: boldTitle=false, projectPrefix=false, showTimeRange=false across multiple ticks
 let note = '';
 const sid = 'codex-rules-toggle';
 const rec = { fresh: true, created: true, agent: 'codex', label: '测试规则开关持久化验证超过二十字' };
 const x = { sid, agent: 'codex', cwd: '/Users/chenchen/claude/agent-deck', segs: [[540, 555]] };
 const alOff = new AutoLog({ settings: { recordRules: { boldTitle: false, projectPrefix: false, showTimeRange: false, titleMax: 10 } } });
 alOff.placeBlock = (t, ls) => (t ? `${t}\n${ls.join('\n')}\n` : `${ls.join('\n')}\n`);
 let res = alOff.autoLine(note, rec, x, 'doing');
 note = res.text;
 assert.ok(note.startsWith('- DOING 🤖 测试规则开关持久化验 ^codex-'), `tick 1: ${note}`);
 // Tick 2 transitioning to paused must NOT re-inject HH:MM-HH:MM or bold when disabled
 delete rec.fresh;
 res = alOff.autoLine(note, rec, { ...x, segs: [[540, 560]] }, 'paused');
 assert.ok(res.text.startsWith('- PAUSED 🤖 测试规则开关持久化验 ^codex-'), `tick 2: ${res.text}`);

 // showTimeRange=false strips old parent time range and syncs live - ⏱ child; showTimeRange=true restores legacy inline HH:MM-HH:MM on both auto and direct lines
 const stripped = J.formatSessionTaskLine(J.splitTask('- DOING 🤖 09:00-09:15 **老任务** ^ad-old'), { kw: 'DOING', start: '09:00', end: '09:20', showTimeRange: false });
 assert.equal(stripped, '- DOING 🤖 **老任务** ^ad-old');
 const strippedManual = J.formatSessionTaskLine(J.splitTask('- TODO 手动任务'), { kw: 'DOING', start: '09:00', end: '09:20', showTimeRange: false });
 assert.equal(strippedManual, '- DOING 手动任务');
 const legacyInlineManual = J.formatSessionTaskLine(J.splitTask('- TODO 手动任务'), { kw: 'DOING', start: '09:00', end: '09:20', showTimeRange: true });
 assert.equal(legacyInlineManual, '- DOING 09:00-09:20 手动任务');

 const liveSid = '00000000-0000-0000-0000-000000000099';
 const syncPlugin = {
   settings: { dayCutoff: 0, recordRules: { showTimeRange: false } },
   usage: {
     archived: new Set(),
     meta: new Map([[liveSid, { agent: 'codex', state: 'run', startedAt: Date.now() - 10 * 60000, lastAt: Date.now() }]]),
     summary: () => ({ list: [{ sid: liveSid, agent: 'codex', segs: [[540, 555]], out: 1200, fresh: 300 }] }),
   },
 };
 const js = new JournalSync(syncPlugin);
 const syncIn = `- DOING 🤖 09:00-09:10 **实时会话** ^ad-live\n\t- 🔗 [Codex：实时会话](codex://threads/${liveSid})\n`;
 const syncOut = js.keywords(syncIn);
 assert.ok(syncOut.startsWith('- DOING 🤖 **实时会话** ^ad-live\n'), syncOut);
 assert.ok(syncOut.includes('\t- ⏱ 09:00–09:15 · 共 15m · 2k tok · Codex'), syncOut);

 const organized = renderJournal(planJournal(syncOut, { showTimeRange: false }));
 assert.ok(organized.includes('- DOING 🤖 **实时会话** ^ad-live'), organized);
 assert.ok(!organized.includes('DOING 🤖 09:00-09:15'), organized);
});

}

// --- merged from log-detail.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { syncSessionEntry } = await import('../src/journal/index.js');

test("log detail", async () => {
const base='- DOING task ^ad-detail-new';
const round={n:1,at:100,ask:'请调整入口。保留旧数据。',said:'入口已经调整。旧数据完整保留。验证全部通过。'};
const write=(text,detail,rounds=[round],extra={})=>syncSessionEntry(text,{blockId:'ad-detail-new',detail,granularity:'round',rounds,...extra}).text;
const brief=write(base,'brief');
assert.ok(!brief.includes('❓') && brief.includes('**任务**：') && brief.includes('；**结论**：'),'brief combines task and result in one record');
const standard=write(base,'standard');
assert.ok(standard.includes('❓')&&standard.includes('第1轮：')&&!standard.includes('💬'));
assert.ok(!standard.includes('旧数据完整保留。'),'standard keeps one sentence from the reply');
const detailed=write(base,'detailed');
assert.ok(detailed.includes('旧数据完整保留。')&&detailed.includes('保留旧数据。'),'detailed retains more of both sides');
assert.equal(write(brief,'detailed'),brief,'changing detail must not rewrite an existing round');
const next={n:2,at:300,ask:'下一轮问题。第二句。',said:'下一轮回答。额外细节。'};
const mixed=write(brief,'detailed',[round,next]);
assert.ok(mixed.includes(brief.split('\n')[1]),'old conclusion remains byte-for-byte');
assert.ok(!mixed.includes('❓ 第1轮')&&mixed.includes('❓ 第2轮'));
assert.equal(write(mixed,'brief',[round,next]),mixed,'lowering detail preserves previously saved questions and text');
console.log('PASS distinct log detail and append-only existing rounds');

const {changeLogDetail,detailForRound}=await import('../src/core/log-detail.js');
const settings={autoLogDetail:'brief',autoLogDetailHistory:[]};changeLogDetail(settings,'detailed',200);
assert.equal(detailForRound(settings.autoLogDetail,settings.autoLogDetailHistory,{at:100}),'brief');
assert.equal(detailForRound(settings.autoLogDetail,settings.autoLogDetailHistory,{at:300}),'detailed');
changeLogDetail(settings,'standard',400);
assert.equal(detailForRound(settings.autoLogDetail,settings.autoLogDetailHistory,{at:300}),'detailed','round already started retains its own policy');
assert.equal(detailForRound(settings.autoLogDetail,settings.autoLogDetailHistory,{at:500}),'standard');

const {evidenceBlocks,parseMemories}=await import('../src/dream/dream.js');
const evidence=evidenceBlocks(detailed,'copy/development-log.md');
assert.ok(evidence.some(b=>b.kind==='user'&&b.text.includes('❓')));
assert.ok(evidence.some(b=>b.kind==='ai'&&b.text.includes('第1轮：')));
assert.ok(evidence.every(b=>b.path==='copy/development-log.md'),'copied logs keep an explicit source note for Dreaming');

{
 const a='11111111-2222-3333-4444-555555555555',b='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';
 let text=`- DOING multi ^ad-multi-log\n  - 🔗 [Codex](codex://threads/${a})\n  - 🔗 [Codex](codex://threads/${b})`;
 text=syncSessionEntry(text,{sid:a,granularity:'round',detail:'brief',rounds:[{n:1,said:'会话甲的结论。'}]}).text;
 text=syncSessionEntry(text,{sid:b,granularity:'round',detail:'brief',rounds:[{n:1,said:'会话乙的结论。'}]}).text;
 assert.ok(text.includes('会话甲的结论。')&&text.includes('会话乙的结论。'),'round one from a second session cannot disappear behind the first session');
}

const code=write(base,'detailed',[{n:1,ask:'请验证',said:'运行验证：\n```sh\nnpm test\n```\n结果全部通过。'}]);
assert.ok(code.includes('npm test'),'detailed excerpts preserve commands inside code blocks');

const {adBlockIdRanges}=await import('../src/journal/ai-records.js');
const marked=syncSessionEntry(base,{blockId:'ad-detail-new',sid:'11111111-2222-3333-4444-555555555555',detail:'standard',granularity:'round',rounds:[round]}).text;
assert.ok(adBlockIdRanges(marked).some(r=>marked.slice(r.from,r.to).includes('ad-turn:')),'source identities are hidden in the editor');

// Changing retention must never delete saved conclusions, prompts or steps.
{
  const sid = '11111111-2222-3333-4444-555555555555';
  const rounds = [round, next, { n: 3, at: 500, ask: '第三轮问题。', said: '第三轮回答。' }];
  const old = syncSessionEntry(base, { sid, blockId: 'ad-detail-new', detail: 'detailed', granularity: 'round', rounds: rounds.slice(0, 2), taskTodo: { total: 2, done: 1, cur: '验证入口' } }).text;
  const update = (text, rs) => syncSessionEntry(text, { sid, blockId: 'ad-detail-new', detail: 'brief', detailHistory: [{ at: 0, detail: 'detailed' }, { at: 400, detail: 'brief' }], granularity: 'latest', rounds: rs }).text;
  assert.equal(update(old, rounds.slice(0, 2)), old, 'switching settings alone changes no saved text');
  const appended = update(old, rounds);
  for (const line of old.split('\n')) assert.ok(appended.split('\n').includes(line), 'saved line survives latest progress: ' + line);
  assert.ok(appended.includes('**任务**：第三轮问题。；**结论**：第三轮回答。') && !appended.includes('❓ 第3轮'), 'new brief round combines task and result');
  assert.equal(update(appended, rounds), appended, 'repeated scans are idempotent');
  const more = update(appended, [...rounds, { n: 4, at: 600, ask: '第四轮问题。', said: '第四轮回答。' }]);
  for (const line of appended.split('\n')) assert.ok(more.split('\n').includes(line), 'later latest-progress writes also retain saved text');
  assert.ok(more.includes('第四轮回答。'));
}
console.log('PASS latest-progress transitions preserve all saved records and use new detail for new rounds');
});

}

// --- merged from fold-actions.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { RECORD_FOLD_COMMANDS,foldTargets } = await import('../src/core/fold-actions.js');

test("fold actions", async () => {
const groups=[{key:'parent',line:0,records:[1,2,3,4]},{key:'child',line:2,records:[3,4]},{key:'next',line:8,records:[9]}];
assert.equal(foldTargets(groups,3)[0].key,'child');
assert.equal(foldTargets(groups,0)[0].key,'parent');
assert.equal(foldTargets(groups,6).length,0);
assert.equal(foldTargets(groups,6,true).length,3);
assert.equal(RECORD_FOLD_COMMANDS['bullet:unfold'].open,true);
assert.equal(RECORD_FOLD_COMMANDS['editor:unfold-all'].all,true);
console.log('PASS native/Bullet command mapping without Logseq dependency and nested AI record fold targeting');

assert.ok(!Object.keys(RECORD_FOLD_COMMANDS).some(id=>id.startsWith("logseq-style-fold:")));

const groupsWithSub = [{ key: 'parent', line: 0, records: [1, 2], recordEndLine: 4 }];
assert.equal(foldTargets(groupsWithSub, 4)[0]?.key, 'parent', 'cursor inside absorbed subagent subtree still targets parent fold group');
});

}
