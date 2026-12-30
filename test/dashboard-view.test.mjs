// Consolidated test suite: dashboard-view.test.mjs

// --- merged from dashboard-view.test.mjs ---
{
const { test: __wrapTest } = await import("node:test");
__wrapTest('merged suite: dashboard-view.test.mjs', async () => {
const { default: assert } = await import('node:assert/strict');
const { createFakeElement, loadPluginBundle } = await import('./helpers/load-plugin.mjs');

const makeEl = (tag = 'div', opts = {}) => createFakeElement(tag, opts);
try {
  const { DashboardView } = await loadPluginBundle("export * from './src/ui/review/review-view.js';", {
    pngLoader: 'dataurl',
    obsidianStub: 'export class ItemView { constructor(leaf){Object.assign(this,leaf)} register(){} registerEvent(){} } export class FuzzySuggestModal {} export function setIcon() {}',
  });
  globalThis.document = { activeElement: null };
  let visible = false, paints = 0, loads = 0, resolve;
  const view = new DashboardView({ containerEl: { isShown: () => visible }, contentEl: { contains: () => false, setText() {} } }, { settings: {}, views: new Set() });
  view.paint = () => paints++;
  view.loader.load = () => { loads++; return new Promise(r => resolve = r); };
  await view.render(); assert.equal(loads, 0); assert.equal(view._pendingRender, true);
  visible = true;
  const pending = view.render(); await view.render();
  assert.equal(loads, 1, '并发刷新共用一次加载');
  await view.onClose(); resolve({ rows: [] }); await pending;
  assert.equal(paints, 0, '关闭后不重建 DOM');
  const focused = new DashboardView({ containerEl: { isShown: () => true }, contentEl: { contains: () => true } }, { settings: {} });
  document.activeElement = { tagName: 'INPUT' };
  focused.loader.load = () => { throw Error('must not load'); };
  await focused.render(); assert.equal(focused._pendingRender, true, '扫描不打断正在编辑的日期输入');
  let detached=0;
  const disabled=new DashboardView({leaf:{detach(){detached++}},containerEl:{},contentEl:{}},{settings:{experimentalDashboard:false},views:new Set()});
  disabled.loader.load=()=>assert.fail('disabled review must not load history');
  await disabled.onOpen();await disabled.render();assert.equal(detached,1,'restored disabled review tabs close before reading data');

  // Agent 分布使用图标而非文本 dot，且项目排序支持字段与升降序切换
  const uiView = new DashboardView({ containerEl: { isShown: () => true }, contentEl: makeEl() }, { settings: {} });
  let updated = 0;
  uiView.update = () => { updated++; };
  const agentHost = makeEl();
  uiView.agentBreakdown(agentHost, {
    tokens: 1000,
    agents: [{ agent: 'claude', tokens: 1000, share: 1, wall: 20, sessions: 2 }],
  });
  const hasCls = (n, c) => n.classList.has(c) || String(n.className).split(/\s+/).includes(c);
  assert.equal(agentHost.findAll(n => hasCls(n, 'ad-review__agent-icon')).length, 1);
  assert.equal(agentHost.findAll(n => n.tagName === 'IMG' && hasCls(n, 'ad-agentimg')).length, 1);
  assert.equal(agentHost.findAll(n => hasCls(n, 'ad-review__agent-dot')).length, 0);

  const projHost = makeEl();
  uiView.projects(projHost, {
    tokens: 300,
    projectsMaxTokens: 200,
    projects: [
      { path: 'p1.md', name: 'Alpha', tokens: 200, share: 2 / 3, wall: 10, sessions: 1, agents: ['claude', 'codex'] },
      { path: 'p2.md', name: 'Beta', tokens: 100, share: 1 / 3, wall: 30, sessions: 3, agents: ['dsh'] },
    ],
  });
  assert.equal(projHost.findAll(n => n.classList.has('ad-review__agent-badge')).length, 3);
  assert.equal(projHost.findAll(n => n.classList.has('ad-review__th-sort')).length, 4);
  const sortDirBtn = projHost.findAll(n => n.classList.has('ad-review__sortdir'))[0];
  assert.ok(sortDirBtn);
  uiView.setProjectSort('name');
  assert.equal(uiView.projectSortBy, 'name');
  assert.equal(uiView.projectSortDir, 'asc');
  uiView.setProjectSort('name');
  assert.equal(uiView.projectSortDir, 'desc');
  assert.equal(updated, 2);

  // 无 token 的 Agent（如 Muse）不显示误导性的 (0%)
  const noTokHost = makeEl();
  uiView.agentBreakdown(noTokHost, {
    tokens: 1000,
    agents: [
      { agent: 't3code', tokens: 1000, share: 1, wall: 15, sessions: 1 },
      { agent: 'muse', tokens: 0, share: 0, wall: 8, sessions: 2 },
    ],
  });
  const agentMetas = noTokHost.findAll(n => hasCls(n, 'ad-review__agent-meta')).map(n => n.textContent);
  assert.ok(agentMetas[0].includes('(100%)'));
  assert.ok(!agentMetas[1].includes('(0%)'), '无 token 用量的 Agent 不显示 (0%)');

  // 跨会话任务投入：合并多会话 token、去重重叠耗时，并使用真实子任务标题而非父级大纲
  const taskHost = makeEl();
  uiView.multiSessionTasks(taskHost, {
    rows: [
      {
        sid: 's1', agent: 'claude', day: '2026-11-22', tokens: 600, segs: [[0, 10]],
        sources: [
          { path: '日记/2026-11-22.md', blockId: 'ad-t1', line: 2, title: 'DOING 真实子任务', text: '- 父标题\n  - DOING 真实子任务 ^ad-t1' },
          { path: '日记/2026-11-22.md', blockId: 'ad-t1', line: 2, title: 'DOING 真实子任务', text: '- 父标题\n  - DOING 真实子任务 ^ad-t1' },
        ],
      },
      {
        sid: 's2', agent: 't3code', day: '2026-11-22', tokens: 400, segs: [[5, 15]],
        sources: [{ path: '日记/2026-11-22.md', blockId: 'ad-t1', line: 2, title: 'DOING 真实子任务', text: '- 父标题\n  - DOING 真实子任务 ^ad-t1' }],
      },
      {
        sid: 's3', agent: 'codex', day: '2026-11-22', tokens: 200, segs: [[20, 25]],
        sources: [{ path: '日记/2026-11-22.md', blockId: 'ad-single', line: 5, title: '单会话任务', text: '- DOING 单会话任务 ^ad-single' }],
      },
    ],
  });
  const taskBtns = taskHost.findAll(n => hasCls(n, 'ad-review__source'));
  assert.equal(taskBtns.length, 1, '只展示 >=2 会话的任务');
  assert.equal(taskBtns[0].textContent, 'DOING 真实子任务');
  assert.equal(taskHost.findAll(n => hasCls(n, 'ad-review__project-sub')).length, 1);
  assert.equal(taskHost.findAll(n => hasCls(n, 'ad-review__agent-badge')).length, 2);
  const taskCells = taskHost.findAll(n => n.tagName === 'TD').map(n => n.textContent);
  const taskSpans = taskHost.findAll(n => n.tagName === 'SPAN').map(n => n.textContent);
  assert.ok(taskSpans.some(t => t === '1k' || t === '1.0k'), `同会话重复 source 不应重复累加 Token（600 + 400 = 1k），实际：${taskSpans.join(', ')}`);
  assert.ok(taskCells.some(t => t === '15m'), '重叠时段 [0,10] + [5,15] 去重后应为 15m');

  // 安全回放与护栏区块：空态与有报告态均正常渲染
  const secEmptyHost = makeEl();
  uiView.data = { rows: [], securityAudit: null };
  uiView.plugin.settings = { securityAllowlist: ['cmd:ls'] };
  uiView.securityAuditSection(secEmptyHost);
  assert.ok(secEmptyHost.findAll(n => hasCls(n, 'ad-review__note'))[0].textContent.includes('1'));

  const secHost = makeEl();
  uiView.data = {
    rows: [],
    securityAudit: {
      generatedAt: '2026-11-22 20:00',
      days: 30,
      scannedSessions: 12,
      totalToolCalls: 88,
      totalFindings: 3,
      suppressedByAllowlist: 2,
      suppressedNoise: 5,
      allowlistCount: 1,
    },
  };
  uiView.securityAuditSection(secHost);
  const secStrongs = secHost.findAll(n => n.tagName === 'STRONG').map(n => n.textContent);
  assert.deepEqual(secStrongs, ['2026-11-22 20:00', '88', '3', '1']);

  // 区块折叠：安全与跨会话任务默认折叠；切换只保存与默认不同的项；slot 重建后状态不丢
  const sectionOf = host => host.findAll(n => n.tagName === 'SECTION')[0];
  const foldOf = host => host.findAll(n => hasCls(n, 'ad-review__fold'))[0];
  const foldSettings = {};
  let saves = 0;
  const foldView = new DashboardView({ containerEl: { isShown: () => true }, contentEl: makeEl() }, { settings: foldSettings, saveSettings: async () => { saves++; } });
  foldView.data = { rows: [], securityAudit: null };
  const secFold = makeEl();
  foldView.securityAuditSection(secFold);
  assert.ok(hasCls(sectionOf(secFold), 'is-collapsed'), '安全区块默认折叠');
  assert.equal(foldOf(secFold).getAttribute('aria-expanded'), 'false');
  const secBody = secFold.findAll(n => hasCls(n, 'ad-review__sectionbody'))[0];
  assert.equal(foldOf(secFold).getAttribute('aria-controls'), secBody.getAttribute('id'));
  assert.equal(secFold.findAll(n => n.tagName === 'H2')[0].children[0], foldOf(secFold), '折叠按钮在 h2 内');
  const taskFold = makeEl();
  foldView.multiSessionTasks(taskFold, { rows: [
    { sid: 'a', day: 'd', tokens: 1, sources: [{ path: 'n.md', line: 1, title: 'T' }] },
    { sid: 'b', day: 'd', tokens: 1, sources: [{ path: 'n.md', line: 1, title: 'T' }] },
  ] });
  assert.ok(hasCls(sectionOf(taskFold), 'is-collapsed'), '跨会话任务默认折叠');
  const agentFold = makeEl();
  foldView.agentBreakdown(agentFold, { tokens: 10, agents: [{ agent: 'claude', tokens: 10, share: 1, wall: 1, sessions: 1 }] });
  assert.ok(!hasCls(sectionOf(agentFold), 'is-collapsed'), 'Agent 分布默认展开');
  await foldOf(agentFold).onclick();
  assert.ok(hasCls(sectionOf(agentFold), 'is-collapsed'));
  assert.equal(foldOf(agentFold).getAttribute('aria-expanded'), 'false');
  assert.deepEqual(foldSettings.dashboardCollapsed, { agents: true });
  await foldOf(secFold).onclick();
  assert.deepEqual(foldSettings.dashboardCollapsed, { agents: true, security: false });
  await foldOf(agentFold).onclick();
  assert.deepEqual(foldSettings.dashboardCollapsed, { security: false }, '回到默认值即删除例外');
  assert.equal(saves, 3);
  secFold.empty();
  foldView.securityAuditSection(secFold);
  assert.ok(!hasCls(sectionOf(secFold), 'is-collapsed'), 'slot 重建后保持用户展开的安全区块');
  assert.equal(foldOf(secFold).getAttribute('aria-expanded'), 'true');

  let notices = 0;
  const failSettings = { dashboardCollapsed: { rhythm: true } };
  const failView = new DashboardView({ containerEl: { isShown: () => true }, contentEl: makeEl() }, { settings: failSettings, saveSettings: async () => { throw Error('disk'); }, notice: () => { notices++; } });
  const rhythmFold = makeEl();
  failView.rhythm(rhythmFold, { hours: [{ hour: 0, label: '00', minutes: 5, sessions: 1 }] });
  assert.ok(hasCls(sectionOf(rhythmFold), 'is-collapsed'), '读取已保存的例外');
  await foldOf(rhythmFold).onclick();
  assert.ok(hasCls(sectionOf(rhythmFold), 'is-collapsed'), '保存失败时回滚');
  assert.deepEqual(failSettings.dashboardCollapsed, { rhythm: true });
  assert.equal(notices, 1);

  // 长表：项目默认前 10 行、模型前 5 行，「展开全部」只切类名且跨排序重建保持
  assert.equal(projHost.findAll(n => hasCls(n, 'ad-review__more')).length, 0, '短表不显示展开按钮');
  const manyProjects = Array.from({ length: 12 }, (_, i) => ({ path: `p${i}.md`, name: `P${i}`, tokens: 120 - i, share: 0.05, wall: i, sessions: 1, agents: [] }));
  const projData = { tokens: 1000, projectsMaxTokens: 120, projects: manyProjects };
  const bodyRows = host => host.findAll(n => n.tagName === 'TR' && n.parent.tagName === 'TBODY');
  const topHost = makeEl();
  foldView.projects(topHost, projData);
  assert.equal(bodyRows(topHost).length, 12);
  assert.equal(bodyRows(topHost).filter(r => !hasCls(r, 'ad-review__row-extra')).length, 10);
  const moreOf = host => host.findAll(n => hasCls(n, 'ad-review__more'))[0];
  const scrollOf = host => host.findAll(n => hasCls(n, 'ad-review__table-scroll'))[0];
  assert.equal(moreOf(topHost).textContent, '展开全部 12 个');
  assert.equal(moreOf(topHost).getAttribute('aria-expanded'), 'false');
  moreOf(topHost).onclick();
  assert.ok(hasCls(scrollOf(topHost), 'is-expanded'));
  assert.equal(moreOf(topHost).textContent, '收起');
  foldView.update = () => {};
  foldView.setProjectSort('name');
  const resorted = makeEl();
  foldView.projects(resorted, projData);
  assert.ok(hasCls(scrollOf(resorted), 'is-expanded'), '排序重建后保持展开');
  assert.equal(resorted.findAll(n => hasCls(n, 'ad-review__th-sort') && hasCls(n, 'is-active'))[0].textContent, '项目 ↑');
  moreOf(resorted).onclick();
  assert.ok(!hasCls(scrollOf(resorted), 'is-expanded'));
  assert.equal(moreOf(resorted).textContent, '展开全部 12 个');

  const modelHost = makeEl();
  foldView.modelBreakdown(modelHost, { tokens: 70, models: Array.from({ length: 7 }, (_, i) => ({ model: `m${i}`, tokens: 10, share: 1 / 7, turns: 0, cacheHitRate: null, wall: 1, sessions: 1, agents: [] })) });
  assert.equal(bodyRows(modelHost).filter(r => !hasCls(r, 'ad-review__row-extra')).length, 5);
  assert.equal(moreOf(modelHost).textContent, '展开全部 7 个');

  console.log('PASS review lifecycle, agent icons, project sort, multi-session tasks & security audit');
  console.log('PASS review section folding (defaults, exceptions-only persistence, rollback, rebuild) & top-N tables');
} finally { delete globalThis.document; }

});
}

// --- merged from dashboard-data.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { DashboardData } = await import('../src/ui/review/review-data.js');

test('加载日记、绑定与归档，缓存不漏编辑器草稿，历史日桶不用会话终身 token', async () => {
  const sid = '11111111-1111-1111-1111-111111111111';
  const note = name => `- DOING ${name}\n  - 🔗 [Codex](codex://threads/${sid})\n  - 💬 完成图表`;
  const journal = { path: '日记/2026-11-14.md', extension: 'md', basename: '2026-11-14', stat: { mtime: 1, size: 100 } };
  const page = { path: '项目/Agent Deck.md', extension: 'md', basename: 'Agent Deck' };
  let reads = 0, draft;
  const p = {
    settings: { journalFolder: '日记', journalFormat: 'YYYY-MM-DD' }, jobs: {},
    store: { days: { '2026_11_14': { list: [{ sid, agent: 'codex', out: 10, fresh: 20, segs: [[0, 10]] }] } } },
    usage: { meta: new Map([[sid, { out: 90000 }]]) },
    autoLog: { viewFor: () => draft === undefined ? null : { editor: { getValue: () => draft } } },
    app: {
      vault: { getAbstractFileByPath: path => path === journal.path ? journal : null, getMarkdownFiles: () => [journal, page], cachedRead: async () => { reads++; return note('[[Agent Deck]]'); } },
      metadataCache: { getFirstLinkpathDest: () => page, getFileCache: () => ({ frontmatter: { aliases: ['智能体甲板'] } }) },
    },
  };
  const loader = new DashboardData(p);
  const first = await loader.load();
  assert.equal(first.rows[0].out, 10);
  assert.equal(first.rows[0].day, '2026-11-14', '内部下划线日期转成日历日期');
  assert.equal(first.rows[0].project, page.path);
  assert.equal(first.rows[0].sources.length, 1);
  assert.equal(first.pages.length, 1, '日记不作为项目候选');
  await loader.load(); assert.equal(reads, 1, '未变化的来源不重读');
  draft = note('手写新草稿');
  const next = await loader.load();
  assert.ok(next.rows[0].sources[0].text.includes('手写新草稿'));
  assert.equal(reads, 1, '优先读未保存的编辑器内容');
  p.settings.dashboardProjects = { [sid]: '' };
  assert.equal((await loader.load()).rows[0].project, '', '更正持久设置优先');
  draft = undefined; journal.stat.mtime++;
  await loader.load(); assert.equal(reads, 2);
  p.store.days['2026-11-13'] = { out: 40, fresh: 50, cached: 60, segs: [[0, 5]] };
  const legacy = (await loader.load()).rows.find(r => r.legacy);
  assert.equal(legacy.out, 40); assert.equal(legacy.cached, 60);
  p.store.days['2026_11_14'].out = 25;
  const remainder = (await loader.load()).rows.find(r => r.residual);
  assert.equal(remainder.out, 15, '旧汇总中没有会话明细的已知用量仍参与统计');

  // 单模型按天汇总可直接填充模型名，多模型混用时不强猜
  p.store.days['2026_11_14'].by = { codex: { models: { 'gpt-5-codex': 25 } } };
  assert.equal((await loader.load()).rows.find(r => r.sid === sid).model, 'gpt-5-codex');
  p.store.days['2026_11_14'].by = { codex: { models: { 'gpt-5-codex': 15, 'gpt-4o': 10 } } };
  assert.equal((await loader.load()).rows.find(r => r.sid === sid).model, '');
});

test('来源读取失败不伪装为完整数据，其他日记录仍然可用', async () => {
  const p = { settings: { journalFolder: '日记', journalFormat: 'YYYY-MM-DD' }, store: { days: { '2026-11-14': { list: [{ sid: 'a', out: 5 }] } } }, usage: { meta: new Map() }, app: {
    vault: { getAbstractFileByPath: path => ({ path, extension: 'md', stat: { mtime: 1, size: 1 } }), cachedRead: async () => { throw Error('no access'); }, getMarkdownFiles: () => [] }, metadataCache: {} } };
  const data = await new DashboardData(p).load();
  assert.equal(data.unreadable, 1); assert.equal(data.rows.length, 1); assert.equal(data.rows[0].out, 5);
});

test('T3 Code 转发会话自动去重且不泄漏为历史残余；加载安全审计摘要', async () => {
  const auditFile = { path: 'Agent Deck/安全审计.md', extension: 'md', basename: '安全审计' };
  const auditMd = [
    '---',
    'days: 30',
    'agent: ""',
    'ignore_temp_noise: true',
    'generated_at: "2026-11-22 20:00"',
    'scanned_sessions: 12',
    'tool_calls: 88',
    'findings: 3',
    'suppressed_allowlist: 2',
    'suppressed_noise: 5',
    'allowlist:',
    '  - "cmd:rm -rf dist"',
    '---',
    '# 安全回放与审计报告',
  ].join('\n');
  const p = {
    settings: { journalFolder: '日记', journalFormat: 'YYYY-MM-DD' },
    store: {
      days: {
        '2026-11-22': {
          out: 150,
          fresh: 300,
          cached: 0,
          list: [
            { sid: 'thread:t3:1', agent: 't3code', out: 100, fresh: 200, segs: [[10, 20]] },
            { sid: 'codex-forwarded-1', agent: 'codex', out: 50, fresh: 100, segs: [[10, 20]] },
            { sid: 'hatch-main', agent: 'muse', out: 0, fresh: 0, segs: [[30, 35]] },
          ],
        },
      },
    },
    usage: {
      meta: new Map(),
      t3OwnerOf: (sid) => (sid === 'codex-forwarded-1' ? 'thread:t3:1' : ''),
    },
    app: {
      vault: {
        getAbstractFileByPath: (path) => (path === auditFile.path ? auditFile : null),
        cachedRead: async (file) => (file === auditFile ? auditMd : ''),
        getMarkdownFiles: () => [],
      },
      metadataCache: {},
    },
  };
  const data = await new DashboardData(p).load();
  assert.deepEqual(data.rows.map((r) => `${r.agent}:${r.sid}`), ['t3code:thread:t3:1', 'muse:hatch-main']);
  assert.equal(data.rows.some((r) => r.residual), false, '被 T3 Code 去重的转发会话不应变成历史残余');
  assert.ok(data.securityAudit);
  assert.equal(data.securityAudit.scannedSessions, 12);
  assert.equal(data.securityAudit.totalToolCalls, 88);
  assert.equal(data.securityAudit.totalFindings, 3);
  assert.equal(data.securityAudit.allowlistCount, 1);
});

}

// --- merged from experimental-dashboard.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { DEFAULTS, deepMerge } = await import('../src/constants.js');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

const { activateDashboard, setExperimentalDashboard } = await loadPluginBundle(
  "export { activateDashboard, setExperimentalDashboard } from './src/plugin-diagnostics.js';",
);

test('review is enabled by default and existing off choices survive settings migration', () => {
  assert.equal(DEFAULTS.experimentalDashboard, true);
  assert.equal(deepMerge(DEFAULTS, { experimentalDashboard: false }).experimentalDashboard, false);
});

test('disabled review refuses opening through buttons, protocol calls and restored commands', async () => {
  let opened = 0;
  const p = { settings: { experimentalDashboard: false }, app: { workspace: { getLeavesOfType() { opened++; return []; } } } };
  await activateDashboard(p);
  assert.equal(opened, 0);
});

test('switching review off saves the choice, closes review tabs, refreshes entries and preserves data', async () => {
  const projects = { sid: 'Project.md' };
  let saved = 0, closed = 0, refreshed = 0;
  const p = {
    settings: { experimentalDashboard: true, dashboardProjects: projects },
    saveSettings: async () => { saved++; },
    refreshUI() { refreshed++; },
    app: { workspace: { getLeavesOfType: () => [{ detach() { closed++; } }, { detach() { closed++; } }] } },
  };
  await setExperimentalDashboard(p, false);
  assert.equal(p.settings.experimentalDashboard, false);
  assert.equal(saved, 1);
  assert.equal(closed, 2);
  assert.equal(refreshed, 1);
  assert.equal(p.settings.dashboardProjects, projects);
  await setExperimentalDashboard(p, true);
  assert.equal(p.settings.experimentalDashboard, true);
  assert.equal(closed, 2);
});

test('a failed settings write restores the choice without closing existing review tabs', async () => {
  let closed = 0;
  const p = {
    settings: { experimentalDashboard: true },
    saveSettings: async () => { throw Error('disk failure'); },
    app: { workspace: { getLeavesOfType: () => [{ detach() { closed++; } }] } },
  };
  await assert.rejects(setExperimentalDashboard(p, false), /disk failure/);
  assert.equal(p.settings.experimentalDashboard, true);
  assert.equal(closed, 0);
});

}

// --- merged from analytics.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { aggregateDashboard, formatDashboardSummaryMarkdown, journalSources, calendarDays, heatLevel, resolveProjects } = await import('../src/tracking/analytics.js');

const pages = [{ path: '项目/Agent Deck.md', name: 'Agent Deck', aliases: ['智能体甲板'] }, { path: '写作.md', name: '写作' }];
const row = (sid, day, segs, out = 10) => ({ sid, day, agent: 'codex', title: 'Agent Deck 开发', out, fresh: 20, cached: 30, segs });

test('跨日按原始日桶记 token；同项目、全局分别合并重叠时段', () => {
  const rows = resolveProjects([row('a', '2026-11-14', [[0, 30]]), row('b', '2026-11-14', [[15, 45]]), row('a', '2026-11-15', [[0, 10]], 40)], pages);
  const data = aggregateDashboard(rows, '2026-11-14', '2026-11-15');
  assert.equal(data.tokens, 210);
  assert.equal(data.wall, 55);
  assert.equal(data.sessions, 2);
  assert.equal(data.projects[0].wall, 55);
  assert.equal(data.days['2026-11-14'].tokens, 120);
  assert.equal(data.days['2026-11-15'].tokens, 90);
  assert.equal(aggregateDashboard(rows, '2026-11-15', '2026-11-15').tokens, 90);
});

test('重复会话日桶只计一次，未知 token 不估算；缺少时段保留标记', () => {
  const a = row('a', '2026-11-14', [[0, 10]]);
  const data = aggregateDashboard(resolveProjects([a, a, { sid: 'b', day: a.day, agent: 'qoder', min: 20 }], pages), a.day, a.day);
  assert.equal(data.tokens, 60);
  assert.equal(data.sessions, 2);
  assert.equal(data.missingTokens, 1);
  assert.equal(data.missingSpans, 1);
  assert.equal(data.wall, 10);
});

test('页面链接优先；别名、目录和反复出现的正文关键词可匹配，短英文不误撞', () => {
  const rows = resolveProjects([
    { sid: 'a', title: '写作', sources: [{ text: '[[Agent Deck]]', links: ['项目/Agent Deck.md'] }] },
    { sid: 'b', title: '智能体甲板调整' },
    { sid: 'c', cwd: '/repo/agent-deck' },
    { sid: 'd', title: '任务', sources: [{ text: '准备 Agent Deck 的功能' }] },
    { sid: 'e', title: '任务', sources: [{ text: '完善 Agent Deck 的功能' }] },
    { sid: 'f', title: 'started working' },
  ], [...pages, { path: 'art.md', name: 'art' }]);
  assert.deepEqual(rows.slice(0, 5).map(r => r.project), Array(5).fill('项目/Agent Deck.md'));
  assert.equal(rows[5].project, '');
});

test('同名页面及同强度冲突不强行归类，手动更正与恢复自动', () => {
  const twins = [{ path: 'a/Agent Deck.md', name: 'Agent Deck' }, { path: 'b/Agent Deck.md', name: 'Agent Deck' }];
  assert.equal(resolveProjects([{ sid: 'a', title: 'Agent Deck' }], twins)[0].project, '');
  assert.equal(resolveProjects([{ sid: 'a', title: 'Agent Deck' }], twins, { a: 'b/Agent Deck.md' })[0].project, 'b/Agent Deck.md');
  assert.equal(resolveProjects([{ sid: 'a', title: 'Agent Deck' }], pages, { a: '' })[0].project, '');
  assert.equal(resolveProjects([{ sid: 'a', title: 'Agent Deck' }], pages)[0].project, pages[0].path);
  assert.equal(resolveProjects([{ sid: 'a' }], pages, { a: 'deleted.md' })[0].project, '');
});

test('中英文相邻的项目名可识别；数字目录和任务前缀不冒充项目', () => {
  const result = resolveProjects([{ sid: 'a', title: '回复agent deck英文版PR' }, { sid: 'b', title: '- TODO 测试文本 （来自 Obsidian：日记）', cwd: '/Codex/2026/task' }], [...pages, { path: 'TODO.md', name: 'TODO' }, { path: '2026.md', name: '2026' }]);
  assert.equal(result[0].project, pages[0].path);
  assert.equal(result[1].project, '');
});

test('日记条目按会话链接与最近母项提取，隔离兄弟项和代码示例，保留父项上下文', () => {
  const text = '- DOING [[Agent Deck]]\n  - DOING 子任务 ^ad-test\n    - 🔗 [Codex](codex://threads/11111111-1111-1111-1111-111111111111)\n    - 💬 修复热力图\n  - DOING [[写作]]\n    - 🔗 [Codex](codex://threads/22222222-2222-2222-2222-222222222222)\n```md\n- DOING 示例\n  - 🔗 [Codex](codex://threads/33333333-3333-3333-3333-333333333333)\n```';
  const sources = journalSources(text, '日记/2026-11-14.md');
  assert.equal(sources.length, 2);
  assert.ok(sources[0].text.includes('[[Agent Deck]]'));
  assert.ok(!sources[0].text.includes('[[写作]]'));
  assert.equal(sources[0].blockId, 'ad-test');
  assert.equal(sources[0].line, 1);
});

test('热力图按本地日历连续生成，零值独立，颜色随 token 单调加深', () => {
  assert.deepEqual(calendarDays('2024-02-28', '2024-03-01'), ['2024-02-28', '2024-02-29', '2024-03-01']);
  assert.equal(heatLevel(0, 100), 0);
  const levels = [1, 10, 25, 50, 100].map(n => heatLevel(n, 100));
  assert.deepEqual(levels, [...levels].sort());
  assert.equal(levels.at(-1), 4);
});

test('AI 自动记录（无 🔗）也能通过 autoLogState 归属到对应日记项目与会话', async () => {
  const { dayFromNotePath } = await import('../src/tracking/analytics.js');
  assert.equal(dayFromNotePath('日记/2026_11_15.md'), '2026-11-15');
  const sid = 'auto-1111';
  const note = '- DOING [[Agent Deck]]\n  - DONE 🤖 09:00-09:20 清理构建 ^agy-cleanup-1234567890\n    - 💬 完成构建验证\n';
  const autoState = { [sid]: { key: '🤖 清理构建', blockId: 'agy-cleanup-1234567890', status: 'done' } };
  const sources = journalSources(note, '日记/2026_11_15.md', { autoState });
  assert.equal(sources.length, 1);
  assert.equal(sources[0].sid, sid);
  assert.ok(sources[0].text.includes('[[Agent Deck]]'));
  const rows = resolveProjects([{ sid, title: '杂项会话', sources: [{ text: sources[0].text, links: ['项目/Agent Deck.md'] }] }], pages);
  assert.equal(rows[0].project, '项目/Agent Deck.md');
});

test('Agent 分布、缓存占比、日均与峰值日、记录筛选排序及简报导出正确计算', () => {
  const mixed = resolveProjects([
    { sid: 's1', day: '2026-11-14', agent: 'claude', model: 'claude-opus-4-6', title: '重构核心管道', turns: 4, out: 100, fresh: 200, cached: 800, segs: [[10, 40]], sources: [{ path: '日记/2026-11-14.md', line: 1, links: ['项目/Agent Deck.md'], text: '[[Agent Deck]] 修复路由' }] },
    { sid: 's2', day: '2026-11-14', agent: 'codex', model: 'gpt-5-codex', title: '写作润色', turns: 2, out: 50, fresh: 100, cached: 50, segs: [[25, 55]], sources: [] },
    { sid: 's3', day: '2026-11-15', agent: 'claude', model: 'claude-sonnet-4-6', title: '杂项实验', turns: 1, out: 20, fresh: 30, cached: 50, segs: [[60, 70]], sources: [] },
  ], pages);

  const full = aggregateDashboard(mixed, '2026-11-14', '2026-11-15');
  assert.equal(full.agents.length, 2);
  assert.equal(full.agents[0].agent, 'claude');
  assert.equal(full.agents[0].tokens, 1200);
  assert.equal(full.agents[0].wall, 40);
  assert.equal(full.agents[0].sessions, 2);
  assert.equal(full.peakDay.day, '2026-11-14');
  assert.equal(full.peakDay.tokens, 1300);
  assert.equal(full.avgDailyTokens, Math.round(1400 / 2));
  assert.equal(full.journalLinked, 1);
  assert.equal(full.unclassifiedCount, 1);
  assert.ok(Math.abs(full.cacheHitRate - (900 / 1230)) < 1e-9);

  const byAgent = aggregateDashboard(mixed, '2026-11-14', '2026-11-15', { agent: 'codex' });
  assert.equal(byAgent.rows.length, 1);
  assert.equal(byAgent.tokens, 200);

  const onlyJournal = aggregateDashboard(mixed, '2026-11-14', '2026-11-15', { onlyJournaled: true });
  assert.equal(onlyJournal.rows.map((r) => r.sid).join(','), 's1');

  const onlyUnclassified = aggregateDashboard(mixed, '2026-11-14', '2026-11-15', { onlyUnclassified: true });
  assert.equal(onlyUnclassified.rows.map((r) => r.sid).join(','), 's3');

  const byQueryAndSort = aggregateDashboard(mixed, '2026-11-14', '2026-11-15', { query: 'sonnet', sortBy: 'tokens' });
  assert.equal(byQueryAndSort.rows.map((r) => r.sid).join(','), 's3');

  const sortedByWall = aggregateDashboard(mixed, '2026-11-14', '2026-11-15', { sortBy: 'wall' });
  assert.equal(sortedByWall.rows[0].min, 30);

  const md = formatDashboardSummaryMarkdown(full, { rangeLabel: '2026-11-14 — 2026-11-15' });
  assert.ok(md.includes('claude'));
  assert.ok(md.includes('2026-11-14'));
  assert.ok(md.includes('Agent Deck'));
  assert.ok(md.includes('claude-opus-4-6'));

  // 模型分布与筛选
  assert.equal(full.models.length, 3);
  assert.equal(full.models[0].model, 'claude-opus-4-6');
  assert.equal(full.models[0].tokens, 1100);
  assert.equal(full.models[0].turns, 4);
  assert.equal(full.models[0].tokensPerTurn, 275);
  assert.ok(Math.abs(full.models[0].cacheHitRate - 0.8) < 1e-9);
  const byModel = aggregateDashboard(mixed, '2026-11-14', '2026-11-15', { model: 'gpt-5-codex' });
  assert.equal(byModel.rows.length, 1);
  assert.equal(byModel.tokens, 200);
});

test('24 小时作息、多会话并发检测与跨日界线小时换算精确无误', () => {
  const rows = [
    // 同日同小时交叉（[600, 640] 与 [620, 650]）：0..1440 下为 10:00-11:00，总去重 50m，并行 20m（2 并发）
    { sid: 'a', day: '2026-11-14', agent: 'claude', model: 'm1', out: 10, segs: [[600, 640]] },
    { sid: 'b', day: '2026-11-14', agent: 'codex', model: 'm2', out: 10, segs: [[620, 650]] },
    // 紧邻片段 [650, 660] 不应算并发
    { sid: 'c', day: '2026-11-14', agent: 'dsh', model: 'm3', out: 10, segs: [[650, 660]] },
  ];
  const r = aggregateDashboard(rows, '2026-11-14', '2026-11-14');
  assert.equal(r.hours[10].minutes, 60);
  assert.equal(r.hours[10].concurrentMinutes, 20);
  assert.equal(r.hours[10].maxConcurrent, 2);
  assert.equal(r.peakHour.hour, 10);
  assert.equal(r.concurrentMinutes, 20);
  assert.equal(r.maxConcurrent, 2);

  // dayCutoff = 4 时：1190..1210（即 04:00 后 19h50m..20h10m = 23:50..00:10）应分别落入 23 时(10m) 和 00 时(10m)
  const shifted = aggregateDashboard([
    { sid: 'd', day: '2026-11-14', agent: 'claude', model: 'm1', out: 10, segs: [[1190, 1210]] },
  ], '2026-11-14', '2026-11-14', { dayCutoff: 4 });
  assert.equal(shifted.hours[23].minutes, 10);
  assert.equal(shifted.hours[0].minutes, 10);
  assert.equal(shifted.concurrentMinutes, 0);
  assert.equal(shifted.hours[23].range, '23:00–00:00');
  assert.equal(shifted.peakHour.range, '00:00–01:00');
});

test('项目投入排序支持按 Token / 耗时 / 会话数 / 名称与升降序切换，未归类按名称始终置后', () => {
  const rows = [
    { sid: 's1', day: '2026-11-14', agent: 'claude', project: 'a.md', projectName: 'Beta', out: 500, segs: [[0, 10]] },
    { sid: 's2', day: '2026-11-14', agent: 'codex', project: 'b.md', projectName: 'Alpha', out: 100, segs: [[0, 50]] },
    { sid: 's3', day: '2026-11-15', agent: 'codex', project: 'b.md', projectName: 'Alpha', out: 50, segs: [[0, 5]] },
    { sid: 's4', day: '2026-11-14', agent: 'dsh', project: 'c.md', projectName: 'Gamma', out: 300, segs: [[0, 20]] },
    { sid: 's5', day: '2026-11-14', agent: 'dsh', project: 'c.md', projectName: 'Gamma', out: 10, segs: [[10, 15]] },
    { sid: 's6', day: '2026-11-15', agent: 'dsh', project: 'c.md', projectName: 'Gamma', out: 10, segs: [[20, 25]] },
    { sid: 's7', day: '2026-11-14', agent: 'cursor', project: '', projectName: '', out: 50, segs: [[0, 5]] },
  ];
  const byTokDesc = aggregateDashboard(rows, '2026-11-14', '2026-11-15', { projectSortBy: 'tokens', projectSortDir: 'desc' });
  assert.deepEqual(byTokDesc.projects.map(p => p.name), ['Beta', 'Gamma', 'Alpha', '']);
  assert.equal(byTokDesc.projectsMaxTokens, 500);

  const byTokAsc = aggregateDashboard(rows, '2026-11-14', '2026-11-15', { projectSortBy: 'tokens', projectSortDir: 'asc' });
  assert.deepEqual(byTokAsc.projects.map(p => p.name), ['', 'Alpha', 'Gamma', 'Beta']);
  assert.equal(byTokAsc.projectsMaxTokens, 500);

  const byWallDesc = aggregateDashboard(rows, '2026-11-14', '2026-11-15', { projectSortBy: 'wall', projectSortDir: 'desc' });
  assert.deepEqual(byWallDesc.projects.map(p => p.name), ['Alpha', 'Gamma', 'Beta', '']);

  const bySessDesc = aggregateDashboard(rows, '2026-11-14', '2026-11-15', { projectSortBy: 'sessions', projectSortDir: 'desc' });
  assert.deepEqual(bySessDesc.projects.map(p => p.name), ['Gamma', 'Alpha', 'Beta', '']);

  const byNameAsc = aggregateDashboard(rows, '2026-11-14', '2026-11-15', { projectSortBy: 'name', projectSortDir: 'asc' });
  assert.deepEqual(byNameAsc.projects.map(p => p.name), ['Alpha', 'Beta', 'Gamma', '']);

  const byNameDesc = aggregateDashboard(rows, '2026-11-14', '2026-11-15', { projectSortBy: 'name', projectSortDir: 'desc' });
  assert.deepEqual(byNameDesc.projects.map(p => p.name), ['Gamma', 'Beta', 'Alpha', '']);
});

}
