import assert from 'node:assert/strict';
import { createFakeElement, loadPluginBundle } from './helpers/load-plugin.mjs';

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
