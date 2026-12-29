// Consolidated test suite: sidebar-cards-and-refresh.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from agent-cards.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { AGENT_ORDER, DEFAULTS, deepMerge } = await import('../src/constants.js');
const { createFakeElement, loadPluginBundle } = await import('./helpers/load-plugin.mjs');

test("agent cards", async () => {
globalThis.__CardElement = createFakeElement;
const { AgentDeckView, AgentCardsModal } = await loadPluginBundle("export * from './src/ui/sidebar/view.js';", {
  obsidianStub: `
    export class ItemView { constructor(leaf) { Object.assign(this, leaf); } }
    export class Modal { constructor() { this.contentEl = globalThis.__CardElement(); this.modalEl = globalThis.__CardElement(); } open() { this.onOpen(); } close() { this.onClose(); } }
    export class Menu { constructor() { globalThis.__cardMenu = this; this.items = []; } addItem(fn) { const item = { setTitle(v) { this.title = v; return this; }, setIcon() { return this; }, setDisabled(value) { this.disabled = value; return this; }, onClick(fn2) { this.run = fn2; return this; } }; fn(item); this.items.push(item); } showAtMouseEvent() {} }
  `,
  extraStubs: {
    'src/ui/icons.js': 'export function agentIcon(){};export function setLucide(){};export function setBroomIcon(){};export function stateIcon(){};',
    'src/core/lattice.js': 'export function lattice(){};',
    'src/ui/editor/editor.js': 'export const SESSION_MIME="test";',
  },
});
try {
  let persisted, scans=[], delegates=0, renders=0,live=[];
  const plugin={settings:deepMerge(DEFAULTS,{}),views:new Set(),saveSettings:async()=>{persisted=JSON.stringify(plugin.settings)},
    agentEnabled:id=>plugin.settings.primaryAgents.includes(id)||plugin.settings.agents[id]!==false,isPrimary:()=>false,usage:{liveSessions:()=>live},liveSessions:()=>live,jobs:{},
    acceptsItemDrag:e=>e.note===true,delegateDrop:()=>delegates++,readItemDrag:()=>({text:'task'}),scanNow:(...args)=>scans.push(args)};
  const view=new AgentDeckView({app:{},contentEl:createFakeElement()},plugin);
  view.render=()=>renders++; view.sparkline=()=>{}; plugin.views.add(view);
  assert.deepEqual(view.visibleAgentIds(),AGENT_ORDER,'existing installs retain all cards in the old order');
  plugin.settings.agents.workbuddy=false;
  assert.ok(!view.visibleAgentIds().includes('workbuddy'),'disabled Agents are hidden from the board');
  plugin.settings.agents.workbuddy=true;
  assert.ok(view.visibleAgentIds().includes('workbuddy'),'turning an Agent back on restores its card');
  for (const count of [1,3,4,5]) {
    plugin.settings.ui.agentCards.hidden=AGENT_ORDER.slice(count);
    const grid=view.agentSection(createFakeElement(),null);
    assert.equal(grid.dataset.layout,count<=3?'list':'grid');
    assert.equal(grid.children.length,count);
    assert.ok(grid.children.every(card=>!!card.querySelector('.ad-agentcard__detail')===(count<=3)),'list contains detail, small cards stay compact');
    assert.ok(grid.children.every(card=>!card.querySelector('.ad-agentcard__foot')),'no button row clutter');
  }
  plugin.settings.ui.agentCards.hidden=[];
  live=[{agent:'codex',state:'run',title:'Running a task'}];
  assert.equal(view.visibleAgentIds()[0],'codex','running unpinned Agent moves above idle Agents');
  plugin.settings.ui.agentCards.pinned=['antigravity'];
  assert.deepEqual(view.visibleAgentIds().slice(0,2),['antigravity','codex'],'pin always takes priority over runtime state');
  live=[];
  assert.equal(view.visibleAgentIds()[0],'antigravity','pin stays first when execution stops');
  plugin.settings.ui.agentCards.pinned=[];
  const agentsBefore=JSON.stringify(plugin.settings.agents),primariesBefore=JSON.stringify(plugin.settings.primaryAgents);
  const modal=new AgentCardsModal(view); modal.onOpen();
  const row=id=>modal.contentEl.all().find(el=>el.options.attr?.['data-agent']===id);
  const button=(el,label)=>el.all().find(el=>el.options.attr?.['aria-label']===label || el.options.text===label);
  await button(row('antigravity'),'置顶卡片').onclick();
  assert.equal(view.visibleAgentIds()[0],'antigravity','pin moves a card ahead of all unpinned cards');
  await button(row('claude'),'从侧边栏移除').onclick();
  assert.ok(!view.visibleAgentIds().includes('claude'));
  assert.equal(JSON.stringify(plugin.settings.agents),agentsBefore,'remove does not disable tracking');
  assert.equal(JSON.stringify(plugin.settings.primaryAgents),primariesBefore,'pin and remove do not change primary agents');
  await button(row('claude'),'添加到侧边栏').onclick();
  await button(row('antigravity'),'取消置顶').onclick();
  assert.deepEqual(view.visibleAgentIds(),AGENT_ORDER,'unpin restores manual order');
  await button(row('codex'),'上移').onclick();
  assert.deepEqual(view.visibleAgentIds().slice(0,2),['codex','claude']);
  const grid=createFakeElement(); view.agentCard(grid,'claude',null); view.agentCard(grid,'codex',null); view.agentReorder(grid);
  const card=grid.children[0],other=grid.children[1];
  const grip=card.querySelector('.ad-agentcard__grip');
  const event={target:other,clientX:10,dataTransfer:{setData(){},setDragImage(){}},preventDefault(){this.prevented=true},stopPropagation(){}};
  grip.ondragstart(event);
  card.events.drop({...event,note:true});
  assert.equal(delegates,0,'card sorting never delegates a note');
  grid.events.dragover(event);assert.ok(event.prevented);assert.equal(event.dataTransfer.dropEffect,'move');
  grid.events.drop(event);await new Promise(r=>setImmediate(r));
  assert.equal(view._dragAgent,null);assert.deepEqual(view.visibleAgentIds().slice(0,2),['claude','codex'],'drag moves a card before its target');
  grip.ondragend();
  grip.onkeydown({...event,key:'ArrowDown'});await new Promise(r=>setImmediate(r));
  assert.deepEqual(view.visibleAgentIds().slice(0,2),['codex','claude'],'keyboard reorders cards');
  card.querySelector('.ad-agentcard__more').onclick(event);
  await globalThis.__cardMenu.items.find(item=>item.title==='扫描最近 7 天的会话').run();
  assert.deepEqual(scans,[[false,{agent:'claude',days:7}]],'card scan defaults to 7 days for that Agent');
  card.events.drop({...event,note:true});assert.equal(delegates,1,'note delegation still works');
  card.querySelector('.ad-agentcard__more').onclick(event);
  await globalThis.__cardMenu.items.find(item=>item.title==='置顶卡片').run();
  assert.ok(view.agentLayout().pinned.includes('claude'),'card menu can pin');
  await globalThis.__cardMenu.items.find(item=>item.title==='从侧边栏移除').run();
  assert.ok(!view.visibleAgentIds().includes('claude'),'card menu can remove');
  const restarted=new AgentDeckView({}, {settings:deepMerge(DEFAULTS,JSON.parse(persisted)),agentEnabled:plugin.agentEnabled,liveSessions:()=>live});
  assert.deepEqual(restarted.visibleAgentIds(),view.visibleAgentIds(),'saved order, pin and hidden states survive reload');
  await view.updateAgentCards(layout=>{layout.hidden=[...AGENT_ORDER]});
  assert.deepEqual(view.visibleAgentIds(),[],'all cards may be hidden');
  modal.render();await button(row('codex'),'添加到侧边栏').onclick();
  assert.deepEqual(view.visibleAgentIds(),['codex'],'a card can be recovered from an empty sidebar');
  plugin.settings.ui.agentCards={order:['unknown','codex','codex'],hidden:['unknown'],pinned:['unknown']};
  assert.deepEqual(view.visibleAgentIds(),['codex',...AGENT_ORDER.filter(id=>id!=='codex')],'new Agents are added and stale IDs ignored');
  assert.ok(renders>0);
  console.log('PASS Agent cards: manage, drag, keyboard, pin/unpin, remove/add, empty state, persistence, scan scope and note delegation');
} finally { delete globalThis.__CardElement;delete globalThis.__cardMenu; }
});

test('collapseIdle hides inactive agents beyond 5 without mutating agentCards.hidden, and renderTopProjects maps "?" to 自由对话', async () => {
  globalThis.__CardElement = createFakeElement;
  try {
    const { AgentDeckView, renderTopProjects } = await loadPluginBundle("export * from './src/ui/sidebar/view.js'; export { renderTopProjects } from './src/ui/sidebar/view-charts.js';", {
      obsidianStub: `
        export class ItemView { constructor(leaf) { Object.assign(this, leaf); } }
        export class Modal { constructor() { this.contentEl = globalThis.__CardElement(); this.modalEl = globalThis.__CardElement(); } open() { this.onOpen(); } close() { this.onClose(); } }
        export class Menu { addItem() {} showAtMouseEvent() {} }
      `,
      extraStubs: {
        'src/ui/icons.js': 'export function agentIcon(){};export function setLucide(){};export function setBroomIcon(){};export function stateIcon(){};',
        'src/core/lattice.js': 'export function lattice(){};',
        'src/ui/editor/editor.js': 'export const SESSION_MIME="test";',
      },
    });
    const plugin = {
      settings: deepMerge(DEFAULTS, { primaryAgents: ['claude'], ui: { agentCards: { order: [...AGENT_ORDER], hidden: [], pinned: [] } } }),
      views: new Set(),
      saveSettings: async () => {},
      agentEnabled: () => true,
      isPrimary: (id) => id === 'claude',
      usage: { liveSessions: () => [] },
      liveSessions: () => [],
      jobs: {},
    };
    const view = new AgentDeckView({ app: {}, contentEl: createFakeElement() }, plugin);
    view.sparkline = () => {};
    const grid = createFakeElement();
    const collapseSlot = createFakeElement();
    view._renderAgentGrid(grid, null, { by: { dsh: { wall: 10, out: 100, sessions: 1 } } }, {
      recentAgents: new Set(['codex']),
      collapseIdle: true,
      collapseSlot,
    });
    assert.deepEqual(plugin.settings.ui.agentCards.hidden, [], 'does not mutate user hidden list');
    assert.equal(grid.children.length, 3, 'shows primary + today active + recent active only');
    assert.equal(collapseSlot.children.length, 1, 'renders collapsed tools toggle row');
    assert.ok(collapseSlot.all().some((el) => /其他已检测工具/.test(el.options?.text || '')));

    const projBox = createFakeElement();
    renderTopProjects(projBox, { proj: { '?': { min: 20 }, '': { min: 10 }, myblog: { min: 5 } } });
    const names = projBox.all().filter((el) => el.options?.cls === 'ad-proj__name').map((el) => el.options.text);
    assert.deepEqual(names, ['自由对话', 'myblog']);
  } finally {
    delete globalThis.__CardElement;
  }
});

}

// --- merged from card-scan.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');

test("card scan", async () => {


const {AgentUsage} = await import('../src/tracking/readers.js');
const {DEFAULTS, deepMerge} = await import('../src/constants.js');
const {scanNow} = await import('../src/host/scan-coordinator.js');

const notices=[];
class FakeNotice { constructor(text){ notices.push(text); } }
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-card-scan-'));
const original={};
try {
  const now=Date.now(),day=86400000;
  const roots=['workbuddy','claude'].map(id=>[path.join(dir,id),id]);
  for (const [root] of roots) fs.mkdirSync(root);
  function wb(name,at) {
    const file=path.join(roots[0][0],name+'.jsonl');
    const lines=[{type:'message',role:'user',timestamp:at,cwd:'/project',content:[{type:'input_text',text:'请完成这个测试任务'}]},
      {type:'message',role:'assistant',timestamp:at+1000,content:[{type:'output_text',text:'已经完成'}],providerData:{messageId:name,usage:{outputTokens:20,inputTokens:10}}}];
    fs.writeFileSync(file,lines.map(x=>JSON.stringify(x)).join('\n')+'\n');
    fs.utimesSync(file,new Date(at+1000),new Date(at+1000));return file;
  }
  const recent=wb('recent',now-3*day),old=wb('old',now-10*day);
  const other=path.join(roots[1][0],'other.jsonl');fs.writeFileSync(other,'{}\n');
  for(const key of ['roots','readCodexTitles','readCodexArchived','readClaudeDesktop','readClaudeSideChats','applyClaudeDesktop']) original[key]=AgentUsage.prototype[key];
  AgentUsage.prototype.roots=function(){return roots.filter(([,agent])=>this.enabled(agent))};
  for(const key of ['readCodexTitles','readCodexArchived','readClaudeDesktop','readClaudeSideChats','applyClaudeDesktop']) AgentUsage.prototype[key]=async()=>{};
  const settings=deepMerge(DEFAULTS,{primaryAgents:['claude']});
  const usage=new AgentUsage({settings,cfg:settings});
  // Reproduce an unchanged, non-primary file whose historical messages were skipped.
  const st=fs.statSync(recent);await usage.readJsonl(recent,'workbuddy',st,new Set());
  assert.ok(!usage.meta.has('recent'),'normal non-primary parsing skips older days');
  usage.meta.set('old',{sid:'old',agent:'workbuddy',title:'保留旧会话',out:99});
  usage.files.set(old,{sentinel:true});usage.meta.set('unrelated',{sid:'unrelated',agent:'claude'});
  usage.lastScan=now-60000;
  let merges=0,cacheWrites=0;
  usage.maybeSaveCache=()=>cacheWrites++;
  const p={settings,usage,refreshUI(){},store:{merge(touched,u){merges++;assert.ok(touched.size>0);assert.equal(u,usage)},prune(){}},
    delegator:{resolveHandoffs(){}},journalSync:{run:async()=>{}},notice(message){throw new Error(message)}};
  await scanNow(p,false,{agent:'workbuddy',days:7,NoticeClass:FakeNotice});
  assert.ok(usage.meta.has('recent'),'manual seven-day scan recovers non-primary history even with a complete parse offset');
  assert.equal(usage.meta.get('recent').out,20);
  assert.equal(usage.meta.get('old').out,99,'old session metadata is preserved');
  assert.deepEqual(usage.files.get(old),{sentinel:true},'logs outside seven days remain untouched');
  assert.ok(usage.meta.has('unrelated'),'other Agents remain intact');assert.ok(!usage.files.has(other),'other Agents are not scanned');
  assert.equal(usage.lastScan,now-60000,'scoped scan does not move the global incremental cursor');
  await scanNow(p,false,{agent:'workbuddy',days:7,NoticeClass:FakeNotice});
  assert.equal(usage.meta.get('recent').out,20,'repeated manual scans do not double token totals');
  assert.equal(merges,2);assert.equal(cacheWrites,2);assert.ok(notices.some(text=>text.includes('7')));
  const primaryOld=path.join(roots[1][0],'primary-old.jsonl');fs.writeFileSync(primaryOld,'{}\n');fs.utimesSync(primaryOld,new Date(now-10*day),new Date(now-10*day));
  const primary=new AgentUsage({settings,cfg:settings});
  await primary.scan({since:now-7*day,agent:'claude',strictSince:true});
  assert.ok(!primary.files.has(primaryOld),'primary status cannot bypass the seven-day file cutoff');
  assert.equal(primary.lastScan,0);
  const chosen = new AgentUsage({settings:{...settings,primaryAgents:[],agentHistory:{workbuddy:30}},cfg:settings});
  await chosen.scan({agent:'workbuddy'});
  assert.ok(chosen.meta.has('recent') && chosen.meta.has('old'),'a 30-day history choice reads 30 days for a non-primary Agent');
  const wbDesktopDir = path.join(dir, '.workbuddy', 'projects', 'p');
  const cbCliDir = path.join(dir, '.codebuddy', 'projects', 'p');
  fs.mkdirSync(wbDesktopDir, { recursive: true });
  fs.mkdirSync(cbCliDir, { recursive: true });
  const wbDesktopFile = path.join(wbDesktopDir, 'wb-desktop.jsonl');
  const cbCliFile = path.join(cbCliDir, 'cb-cli.jsonl');
  const sampleWbLines = [
    { type: 'message', role: 'user', timestamp: now, cwd: '/project', content: [{ type: 'input_text', text: '桌面端任务' }], providerData: { agent: 'cli' } },
    { type: 'message', role: 'assistant', timestamp: now + 1000, content: [{ type: 'output_text', text: '完成' }], providerData: { agent: 'cli', messageId: 'm1', usage: { outputTokens: 12, inputTokens: 8 } } },
  ].map((x) => JSON.stringify(x)).join('\n') + '\n';
  fs.writeFileSync(wbDesktopFile, sampleWbLines);
  fs.writeFileSync(cbCliFile, sampleWbLines);
  const wbUsage = new AgentUsage({ settings, cfg: settings });
  wbUsage.readCodexArchived = async () => {};
  await wbUsage.readJsonl(wbDesktopFile, 'workbuddy', fs.statSync(wbDesktopFile), new Set());
  await wbUsage.readJsonl(cbCliFile, 'workbuddy', fs.statSync(cbCliFile), new Set());
  assert.equal(wbUsage.meta.get('wb-desktop')?.app, 'workbuddy', 'WorkBuddy Desktop logs with providerData.agent="cli" still resolve as desktop');
  assert.equal(wbUsage.meta.get('cb-cli')?.app, 'cli', 'CodeBuddy CLI logs under .codebuddy resolve as cli');
  const winFc = wbUsage.ensureFile('C:\\Users\\demo\\.codebuddy\\projects\\p\\win-cli.jsonl', 'workbuddy');
  wbUsage.ingestWorkbuddy(JSON.stringify({ type: 'message', role: 'user', timestamp: now, cwd: 'C:\\proj', content: [{ type: 'input_text', text: 'win cli' }] }), winFc, new Set());
  assert.equal(wbUsage.meta.get(winFc.sid)?.app, 'cli', 'Windows backslash .codebuddy path resolves as cli');
  console.log('PASS card scan: Agent scope, seven-day cutoff, non-primary recovery, history preservation, repeat totals and incremental cursor');
} finally {
  for (const [key,value] of Object.entries(original)) AgentUsage.prototype[key]=value;
  fs.rmSync(dir,{recursive:true,force:true});
}
});

}

// --- merged from view-refresh.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

test("view refresh", async () => {
try {
 const { AgentDeckView } = await loadPluginBundle("export * from './src/ui/sidebar/view.js';", {
  obsidianStub: 'export class ItemView{constructor(leaf){Object.assign(this,leaf)}registerEvent(){}};export class Menu{};export class Modal{};',
  extraStubs: {
   'src/ui/icons.js': 'export function agentIcon(){};export function setLucide(){};export function setBroomIcon(){};export function stateIcon(){};',
   'src/core/lattice.js': 'export function lattice(){};',
   'src/ui/editor/editor.js': 'export const SESSION_MIME="test";',
  },
 });
 globalThis.document={activeElement:null};
 let visible=false;const events={};
 const leaf={app:{workspace:{on(name,fn){events[name]=fn;return {}}}},containerEl:{isShown:()=>visible},contentEl:{addClass(){},empty(){throw new Error('hidden view rebuilt DOM')}}};
 const p={views:new Set()};const view=new AgentDeckView(leaf,p);
 await view.onOpen();assert.equal(view._pendingRender,true,'hidden view defers its first render');
 view.render();assert.equal(view._pendingRender,true);
 let renders=0;view.render=()=>{renders++;view._pendingRender=false};visible=true;
 view.onResize();assert.equal(renders,1,'showing a dirty view renders latest data');
 view._pendingRender=true;events['layout-change']();assert.equal(renders,2,'reopening a sidebar restores pending render');
 view._pendingRender=true;events['active-leaf-change']();assert.equal(renders,3,'switching to a hidden tab restores pending render');
 await view.onClose();assert.equal(p.views.size,0);
 console.log('PASS hidden dashboard defers DOM work and refreshes on resize, layout and tab activation');

 const buttons=[];
 const makeNode=()=>({
  addClass(){},empty(){},addEventListener(){},style:{setProperty(){}},
  createDiv(){return makeNode()},createSpan(){return makeNode()},
  createEl(tag,options){const el=makeNode();if(tag==='button') buttons.push({el, options});return el;}
 });
 let rescans=0;
 const panel=new AgentDeckView({
  containerEl:{isShown:()=>true},contentEl:makeNode(),
 },{
  settings:{experimentalDashboard:false},store:{get(){}},liveSessions:()=>[],recentSessions:()=>[],
  rescanAndLog(){rescans++},
 });
 panel.search='fixture';
 panel.secHead=()=>null;
 panel.renderSearch=()=>{};
 panel.render();
 const rescan=buttons.find(({options})=>options.attr.title?.includes('日记') || options.attr.title?.includes('journal'));
 assert.ok(rescan,'the rendered button announces that it also updates the journal');
 await rescan.el.onclick();
 assert.equal(rescans,1,'the panel button uses the manual scan-and-log path');

 const treeNode=(tag='',options={})=>{
  const children=[];
  const cls=new Set(String(options.cls||'').split(/\s+/).filter(Boolean));
  const node={
   tag,options,children,
   classList:{add:(...a)=>a.forEach(c=>cls.add(c)),remove:(...a)=>a.forEach(c=>cls.delete(c)),contains:(c)=>cls.has(c)},
   addClass(c){cls.add(c)},empty(){children.length=0},addEventListener(){},style:{setProperty(){}},
   createDiv(o){const el=treeNode('div',o);children.push(el);return el},
   createSpan(o){const el=treeNode('span',o);children.push(el);return el},
   createEl(t,o){const el=treeNode(t,o);children.push(el);return el},
   all(){const out=[];for(const c of children){out.push(c,...c.all())}return out},
   querySelector(){return null},
  };
  return node;
 };
 const openedUrls=[];let updSaves=0;
 const updRoot=treeNode('div');
 const updPanel=new AgentDeckView({
  containerEl:{isShown:()=>true},contentEl:updRoot,
 },{
  manifest:{version:'1.13.43'},
  settings:{
   experimentalDashboard:false,
   updateLatestVersion:'1.13.44',
   updateLatestUrl:'https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44',
   updateSkippedVersion:'',
  },
  store:{get(){}},liveSessions:()=>[],recentSessions:()=>[],
  openExternal(u){openedUrls.push(u)},
  saveSettings(){updSaves++;return Promise.resolve()},
 });
 updPanel.search='fixture';updPanel.secHead=()=>null;updPanel.renderSearch=()=>{};
 updPanel.render();
 const banner=updRoot.all().find(el=>el.classList.contains('ad-update-banner'));
 assert.ok(banner,'sidebar renders persistent update banner when newer version exists');
 const goBtn=banner.all().find(el=>el.classList.contains('ad-update-banner__go'));
 goBtn.onclick();
 assert.equal(openedUrls[0],'https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44');
 const skipBtn=banner.all().find(el=>el.classList.contains('ad-update-banner__dismiss'));
 skipBtn.onclick();
 assert.equal(updSaves,1);
 assert.equal(updPanel.plugin.settings.updateSkippedVersion,'1.13.44');
 assert.equal(updRoot.all().find(el=>el.classList.contains('ad-update-banner')),undefined,'dismissing hides sidebar banner');

 const hostManagedRoot=treeNode('div');
 const hostManagedPanel=new AgentDeckView({
  containerEl:{isShown:()=>true},contentEl:hostManagedRoot,
 },{
  app:{hostBridge:{managesPluginUpdates:true}},
  manifest:{version:'1.13.43'},
  settings:{
   experimentalDashboard:false,
   updateLatestVersion:'1.13.44',
   updateLatestUrl:'https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44',
   updateSkippedVersion:'',
  },
  store:{get(){}},liveSessions:()=>[],recentSessions:()=>[],
 });
 hostManagedPanel.search='fixture';hostManagedPanel.secHead=()=>null;hostManagedPanel.renderSearch=()=>{};
 hostManagedPanel.render();
 assert.equal(hostManagedRoot.all().find(el=>el.classList.contains('ad-update-banner')),undefined,'sidebar hides update banner when host manages plugin updates');
}finally{delete globalThis.document;}
});

}

// --- merged from recent-panel-and-prefix.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: os } = await import('node:os');
const { test } = await import('node:test');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');



const { sessionProjectName } = await import("../src/tracking/readers.js");
const J = await import("../src/journal/index.js");
const { AutoLog } = await import("../src/journal/autolog.js");
const { AGENT_ORDER } = await import("../src/constants.js");

const {
  AgentDeckView,
  filterRecentRows,
  planRecentDisplay,
  MAX_RECENT_CARDS,
  RECENT_DAY_OPTIONS,
} = await loadPluginBundle("export * from './src/ui/sidebar/view.js';", {
  extraStubs: {
    "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function setBroomIcon(){};export function stateIcon(){};",
    "src/core/lattice.js": "export function lattice(){};",
    "src/ui/editor/editor.js": 'export const SESSION_MIME="test";',
  },
});

test("sessionProjectName distinguishes concrete workspace folders from standalone/scratch sessions", () => {
  assert.equal(sessionProjectName(""), "");
  assert.equal(sessionProjectName("~"), "");
  assert.equal(sessionProjectName("/"), "");
  assert.equal(sessionProjectName(os.homedir()), "");
  assert.equal(sessionProjectName("/Users/x/Documents/Codex/2026-11-13/w-s"), "");
  assert.equal(sessionProjectName("/Users/x/Documents/deepseek-harness/default-workspace"), "");
  assert.equal(sessionProjectName("/Users/x/.dsh/sessions/abc"), "");
  assert.equal(sessionProjectName("/Users/x/.gemini/antigravity/brain/conv-1"), "");
  assert.equal(sessionProjectName("/Users/x/WorkBuddy/2026-11-15/session-1"), "");

  assert.equal(sessionProjectName("/Users/x/claude/agent-deck"), "agent-deck");
  assert.equal(sessionProjectName("/Users/x/claude/agent-deck/.claude/worktrees/feat-x"), "agent-deck");
  assert.equal(sessionProjectName("/Users/x/work/antigravity-demo"), "antigravity-demo");
});

test("formatProjectAutoTitle prepends '项目名 -> ' cleanly without chopping project name or doubling", () => {
  assert.equal(J.formatProjectAutoTitle("修复 Cursor 追踪状态", "agent-deck"), "agent-deck -> 修复 Cursor 追踪状态");
  assert.equal(
    J.formatProjectAutoTitle("agent-deck -> 修复 Cursor 追踪状态", "agent-deck"),
    "agent-deck -> 修复 Cursor 追踪状态",
  );
  assert.equal(
    J.formatProjectAutoTitle("very-long-workspace-folder-name -> 实现新功能并运行全量测试", "very-long-workspace-folder-name"),
    "very-long-workspace-folder-name -> 实现新功能并运行全量测试",
  );
  assert.equal(J.formatProjectAutoTitle("单独聊两句", ""), "单独聊两句");
});

test("AutoLog prefixes project folder titles across all agents and keeps standalone/manual titles untouched", async () => {
  const folderSess = AGENT_ORDER.map((agent, i) => ({
    sid: `s-folder-${agent}`,
    agent,
    cwd: `/Users/x/work/proj-${agent}`,
    title: `完成 ${agent} 功能`,
    text: `完成 ${agent} 功能`,
    min: 10,
    segs: [[60 + i, 70 + i]],
  }));
  const standaloneSess = [
    {
      sid: "s-agy-solo",
      agent: "antigravity",
      cwd: "/Users/x/.gemini/antigravity/brain/solo-1",
      title: "单开 Antigravity 会话",
      text: "单开 Antigravity 会话",
      min: 8,
      segs: [[90, 98]],
    },
    {
      sid: "s-dsh-solo",
      agent: "dsh",
      cwd: "/Users/x/.dsh/sessions/solo-2",
      title: "单开 DSH 会话",
      text: "单开 DSH 会话",
      min: 8,
      segs: [[100, 108]],
    },
  ];
  const all = [...folderSess, ...standaloneSess];
  const meta = new Map(all.map((s) => [s.sid, { cwd: s.cwd, state: "wait", lastText: "已完成" }]));
  let noteText = "---\n正在做\n\n---\n还要做\n\n---\n已完成\n---\n";

  const plugin = {
    settings: { autoLogPath: "/definitely-missing-cli/claude", autoLogFallback: true, autoLogBatch: all.length },
    jobs: {},
    saveSettings: async () => {},
    usage: {
      meta,
      archivedClaude: new Set(),
      archived: new Set(),
      summary: () => ({ list: all }),
    },
    app: {
      vault: {
        getAbstractFileByPath: () => ({ path: "日记/2026-11-15.md", extension: "md" }),
        read: async () => noteText,
        process: async (_f, fn) => {
          noteText = fn(noteText);
          return noteText;
        },
      },
      workspace: { iterateAllLeaves() {} },
    },
  };

  const al = new AutoLog(plugin);
  await al.run({ fallback: true, manual: true });

  for (const agent of AGENT_ORDER) {
    assert.ok(noteText.includes(`**proj-${agent} -> 完成 ${agent} 功能**`), `${agent} folder session receives project prefix`);
  }
  assert.ok(noteText.includes("🤖 **单开 Antigravity 会话**") && noteText.includes("⏱ 01:30–01:38"));
  assert.ok(!noteText.includes("Antigravity ->"), "standalone antigravity session must not get prefix");
  assert.ok(noteText.includes("🤖 **单开 DSH 会话**") && noteText.includes("⏱ 01:40–01:48"));
  assert.ok(!noteText.includes("DSH ->"), "standalone DSH session must not get prefix");

  // Re-running with user-edited title preserves manual edits without re-prefixing or re-bolding.
  noteText = noteText.replace("**proj-cursor -> 完成 cursor 功能**", "我手动改过的 Cursor 标题");
  await al.run({ fallback: true, manual: true });
  assert.ok(noteText.includes("我手动改过的 Cursor 标题"), "user-edited title stays intact");
  assert.ok(!noteText.includes("**我手动改过的 Cursor 标题**"), "user-edited title is not forcefully bolded");
  assert.ok(!noteText.includes("proj-cursor -> 我手动改过的"));
});

test("planRecentDisplay stacks by agent, allows multi-expand, flattens single-agent filter and enforces 30-card cap", () => {
  assert.deepEqual(RECENT_DAY_OPTIONS, [7, 30, 120]);
  assert.equal(MAX_RECENT_CARDS, 30);

  const mk = (agent, count, offset = 0) =>
    Array.from({ length: count }, (_, i) => ({
      sid: `${agent}-${i}`,
      agent,
      state: i === 0 ? "run" : "wait",
      lastAt: Date.now() - (offset + i) * 60000,
      title: `${agent} task ${i}`,
    }));

  const rows = [...mk("claude", 25, 0), ...mk("codex", 20, 30), ...mk("cursor", 1, 60)];

  // Collapsed default: 1 card per group -> 3 cards total, multi-item groups are stacked.
  const collapsed = planRecentDisplay(rows, { filter: "all", expanded: new Set(), maxCards: 30 });
  assert.equal(collapsed.mode, "grouped");
  assert.equal(collapsed.renderedCount, 3);
  assert.equal(collapsed.groups[0].stacked, true);
  assert.equal(collapsed.groups[1].stacked, true);
  assert.equal(collapsed.groups[2].stacked, false);

  // Expanding both large groups simultaneously respects strict 30-card screen limit.
  const bothOpen = planRecentDisplay(rows, { filter: "all", expanded: new Set(["claude", "codex"]), maxCards: 30 });
  assert.equal(bothOpen.renderedCount, 30);
  assert.equal(bothOpen.groups[0].visibleItems.length, 25);
  assert.equal(bothOpen.groups[1].visibleItems.length, 4);
  assert.equal(bothOpen.groups[1].unshownCount, 16);
  assert.equal(bothOpen.groups[2].visibleItems.length, 1);

  // Single-agent filter switches to flat mode, also capped at 30.
  const flatRows = filterRecentRows(mk("claude", 42), "claude");
  const flat = planRecentDisplay(flatRows, { filter: "claude", expanded: new Set(), maxCards: 30 });
  assert.equal(flat.mode, "flat");
  assert.equal(flat.renderedCount, 30);
  assert.equal(flat.hiddenCount, 12);
});

class MockDomNode {
  constructor(tag = "div", opts = {}) {
    this.tag = tag;
    this.children = [];
    this.dataset = {};
    this.attrs = {};
    this.classes = new Set(String(opts.cls || "").split(/\s+/).filter(Boolean));
    this.textContent = opts.text ?? "";
    this.style = { setProperty() {} };
    this.parentElement = null;
    this.listeners = {};
    if (opts.attr) {
      for (const [k, v] of Object.entries(opts.attr)) {
        this.attrs[k] = String(v);
        if (k === "value") this.value = String(v);
      }
    }
  }
  get firstElementChild() { return this.children[0] || null; }
  addClass(c) { for (const k of String(c).split(/\s+/).filter(Boolean)) this.classes.add(k); }
  removeClass(c) { for (const k of String(c).split(/\s+/).filter(Boolean)) this.classes.delete(k); }
  toggleClass(c, on) { if (on) this.addClass(c); else this.removeClass(c); }
  hasClass(c) { return this.classes.has(c); }
  empty() { this.children = []; this.textContent = ""; }
  createEl(tag, opts = {}) {
    const n = new MockDomNode(tag, opts);
    n.parentElement = this;
    this.children.push(n);
    return n;
  }
  createDiv(opts = {}) { return this.createEl("div", opts); }
  createSpan(opts = {}) { return this.createEl("span", opts); }
  setAttr(k, v) { this.attrs[k] = String(v); }
  setText(v) { this.textContent = String(v); }
  addEventListener(ev, fn) { (this.listeners[ev] ||= []).push(fn); }
  querySelectorAll(sel) {
    const cls = sel.startsWith(".") ? sel.slice(1) : "";
    const out = [];
    const walk = (node) => {
      for (const c of node.children) {
        if (!cls || c.classes.has(cls)) out.push(c);
        walk(c);
      }
    };
    walk(this);
    return out;
  }
  querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
}

test("AgentDeckView renders 7/30/120 switcher, stacks by agent with click expand and never renders >30 cards", () => {
  globalThis.document = { activeElement: null };
  try {

    const mk = (agent, count, baseAt) =>
      Array.from({ length: count }, (_, i) => ({
        sid: `${agent}-${i}`,
        agent,
        state: "wait",
        lastAt: baseAt - i * 1000,
        title: `${agent} session ${i}`,
        cwd: `/tmp/${agent}`,
      }));

    const calls = [];
    const saved = { ui: { recentDays: 7, agentCards: { order: [...AGENT_ORDER], hidden: [], pinned: [] } } };
    const plugin = {
      views: new Set(),
      settings: saved,
      jobs: {},
      usage: { subsOf: () => [] },
      store: { get: () => null, range: () => [] },
      agentEnabled: () => true,
      isPrimary: () => false,
      liveSessions: () => [],
      recentSessions({ days }) {
        calls.push(days);
        const now = Date.now();
        if (days === 7) return [...mk("claude", 4, now), ...mk("codex", 3, now - 50000)];
        return [...mk("claude", 26, now), ...mk("codex", 26, now - 50000), ...mk("cursor", 2, now - 90000)];
      },
      saveSettings: async () => {},
      acceptsItemDrag: () => false,
      openSession: () => {},
      openConversation: () => {},
    };

    const contentEl = new MockDomNode("div");
    const leaf = { containerEl: { isShown: () => true }, contentEl };
    const view = new AgentDeckView(leaf, plugin);
    view.sparkline = () => {};
    view.render();

    assert.equal(calls[0], 7);
    const recSec = contentEl.querySelector(".ad-sec--recent");
    assert.equal(recSec.querySelectorAll(".ad-sess").length, 2, "collapsed renders only 1 top card per agent");
    assert.equal(recSec.querySelectorAll(".ad-stack").length, 2);

    // Click top card of claude stack -> expands claude to all 4 cards while codex stays stacked (4 + 1 = 5).
    recSec.querySelectorAll(".ad-stack")[0].querySelector(".ad-sess").onclick();
    assert.equal(recSec.querySelectorAll(".ad-sess").length, 5);

    // Switch to 120d -> saves setting & renders <= 30 cards across multi-expanded huge stacks.
    const rangeBtns = recSec.querySelectorAll(".ad-range__btn");
    assert.equal(rangeBtns.length, 3);
    rangeBtns[2].onclick();
    assert.equal(plugin.settings.ui.recentDays, 120);
    assert.equal(calls.at(-1), 120);

    // Re-query recSec after full render.
    const recSec120 = contentEl.querySelector(".ad-sec--recent");
    // Expand codex as well (claude already expanded with 26 items, codex has 26, cursor has 2).
    const stacks120 = recSec120.querySelectorAll(".ad-stack");
    stacks120[1].querySelector(".ad-stack__bar").onclick();
    assert.equal(recSec120.querySelectorAll(".ad-sess").length, 30, "page never renders more than 30 recent session cards");
  } finally {
    delete globalThis.document;
  }
});

test("Collapsing a high-positioned recent stack keeps its viewport Y anchored and sheds bottom slack on scroll up", async () => {
  globalThis.document = { activeElement: null };
  try {
    const mk = (agent, count, baseAt) =>
      Array.from({ length: count }, (_, i) => ({
        sid: `${agent}-${i}`,
        agent,
        state: "wait",
        lastAt: baseAt - i * 1000,
        title: `${agent} session ${i}`,
        cwd: `/tmp/${agent}`,
      }));

    class ScrollMockNode extends MockDomNode {
      constructor(tag = "div", opts = {}) {
        super(tag, opts);
        this.props = {};
        const self = this;
        this.style = {
          setProperty(k, v) { self.props[k] = String(v); },
        };
        this._scrollTop = 0;
        this._clientHeight = 700;
      }
      createEl(tag, opts = {}) {
        const n = new ScrollMockNode(tag, opts);
        n.parentElement = this;
        this.children.push(n);
        return n;
      }
      get clientHeight() { return this._clientHeight; }
      get scrollHeight() {
        const dash = this.querySelector(".ad-dash");
        if (!dash) return this._clientHeight;
        const slack = parseFloat(dash.props["--ad-slack"] || "0") || 0;
        const stacks = dash.querySelectorAll(".ad-stack");
        const sessTotal = stacks.reduce((sum, st) => sum + (st.hasClass("is-expanded") ? st.querySelectorAll(".ad-sess").length * 60 + 40 : 90), 0);
        return Math.max(this._clientHeight, 760 + sessTotal + 38 + slack);
      }
      get scrollTop() {
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        if (this._scrollTop > max) this._scrollTop = max;
        return this._scrollTop;
      }
      set scrollTop(v) {
        const max = Math.max(0, this.scrollHeight - this.clientHeight);
        this._scrollTop = Math.max(0, Math.min(max, Number(v) || 0));
      }
      getBoundingClientRect() {
        if (this.classes.has("ad-view")) return { top: 0 };
        if (this.classes.has("ad-stack")) {
          let root = this;
          while (root && !root.classes.has("ad-view")) root = root.parentElement;
          const stacks = root.querySelectorAll(".ad-stack");
          let contentTop = 760;
          for (const st of stacks) {
            if (st === this) break;
            contentTop += st.hasClass("is-expanded") ? st.querySelectorAll(".ad-sess").length * 60 + 40 + 5 : 95;
          }
          return { top: contentTop - root.scrollTop };
        }
        return { top: 0 };
      }
    }

    const now = Date.now();
    const saved = { ui: { recentDays: 30, agentCards: { order: [...AGENT_ORDER], hidden: [], pinned: [] } } };
    const plugin = {
      views: new Set(),
      settings: saved,
      jobs: {},
      usage: { subsOf: () => [] },
      store: { get: () => null, range: () => [] },
      agentEnabled: () => true,
      isPrimary: () => false,
      liveSessions: () => [],
      recentSessions: () => [...mk("claude", 20, now), ...mk("codex", 2, now - 50000)],
      saveSettings: async () => {},
      acceptsItemDrag: () => false,
      openSession: () => {},
      openConversation: () => {},
    };

    const contentEl = new ScrollMockNode("div");
    const leaf = {
      containerEl: { isShown: () => true },
      contentEl,
      app: { workspace: { on: () => ({}) } },
    };
    const view = new AgentDeckView(leaf, plugin);
    view.sparkline = () => {};
    view.app = leaf.app;
    await view.onOpen();

    // Expand Claude (20 sessions) and scroll so Claude's top bar sits high in the viewport (relTop = 60).
    const claudeBefore = contentEl.querySelectorAll(".ad-stack")[0];
    claudeBefore.querySelector(".ad-stack__bar").onclick();
    contentEl.scrollTop = 700;
    for (const fn of contentEl.listeners.scroll || []) fn();

    const claudeExpanded = contentEl.querySelectorAll(".ad-stack")[0];
    const relTopBefore = claudeExpanded.getBoundingClientRect().top - contentEl.getBoundingClientRect().top;
    assert.equal(relTopBefore, 60);

    // Click "收起 ▴" -> stack collapses, viewport Y stays 60 (zero jump) instead of clamping down.
    claudeExpanded.querySelector(".ad-stack__head").onclick();
    const claudeCollapsed = contentEl.querySelectorAll(".ad-stack")[0];
    const relTopAfter = claudeCollapsed.getBoundingClientRect().top - contentEl.getBoundingClientRect().top;
    assert.equal(relTopAfter, 60);
    assert.equal(contentEl.scrollTop, 700);
    assert.ok(view._bottomSlack > 0);

    // Background render preserves anchor while user stays scrolled there.
    view.render();
    assert.equal(contentEl.scrollTop, 700);
    assert.equal(
      contentEl.querySelectorAll(".ad-stack")[0].getBoundingClientRect().top - contentEl.getBoundingClientRect().top,
      60,
    );

    // Scrolling back up sheds the extra bottom slack down to 0.
    contentEl.scrollTop = 200;
    for (const fn of contentEl.listeners.scroll || []) fn();
    assert.equal(view._bottomSlack, 0);
    assert.equal(contentEl.querySelector(".ad-dash").props["--ad-slack"], "0px");
  } finally {
    delete globalThis.document;
  }
});

test("Sidebar simplifies Now to flat when <=2 active focus sessions and updates 0-session onboarding card on harness detection change", () => {
  globalThis.document = { activeElement: null };
  try {
    const now = Date.now();
    let live = [
      { sid: "s1", agent: "claude", state: "run", lastAt: now, title: "任务一", cwd: "/tmp/proj-a" },
      { sid: "s2", agent: "codex", state: "run", lastAt: now - 1000, title: "任务二", cwd: "/tmp/proj-b" },
    ];
    let recent = [...live];
    let today = { wall: 10, out: 100, calls: 1, sessions: 1, prompts: 1, proj: {}, by: {} };
    let detected = { claude: true };
    const plugin = {
      views: new Set(),
      settings: { ui: { nowGroupBy: "project", recentDays: 7, agentCards: { order: [...AGENT_ORDER], hidden: [], pinned: [] } } },
      jobs: {},
      usage: { subsOf: () => [] },
      store: { get: () => today, range: () => [] },
      agentEnabled: () => true,
      isPrimary: () => false,
      liveSessions: () => live,
      recentSessions: () => recent,
      detectedHarnesses: () => ({ detected }),
      saveSettings: async () => {},
      acceptsItemDrag: () => false,
      openSession: () => {},
      openConversation: () => {},
    };
    const contentEl = new MockDomNode("div");
    const view = new AgentDeckView({ containerEl: { isShown: () => true }, contentEl }, plugin);
    view.sparkline = () => {};
    view.render();

    const nowSec2 = contentEl.querySelector(".ad-sec--now");
    assert.equal(nowSec2.querySelector(".ad-range").hidden, true, "<=2 focus sessions hide nowSeg");
    assert.equal(nowSec2.querySelectorAll(".ad-projgroup").length, 0, "<=2 focus sessions render flat without project groups");
    assert.equal(nowSec2.querySelectorAll(".ad-sess").length, 2, "renders 2 flat session cards");
    assert.equal(plugin.settings.ui.nowGroupBy, "project", "saved nowGroupBy preference is preserved");

    live = [...live, { sid: "s3", agent: "dsh", state: "run", lastAt: now - 2000, title: "任务三", cwd: "/tmp/proj-c" }];
    recent = [...live];
    view.render();
    const nowSec3 = contentEl.querySelector(".ad-sec--now");
    assert.equal(nowSec3.querySelector(".ad-range").hidden, false, "3 focus sessions reveal nowSeg");
    assert.ok(nowSec3.querySelectorAll(".ad-projgroup").length >= 1, "3 focus sessions restore project grouping");

    // 0-session onboarding card updates when detectedHarnesses() changes even if today exists with wall: 0
    live = [];
    recent = [];
    today = { wall: 0, out: 0, calls: 0, sessions: 0, prompts: 0, proj: {}, by: {} };
    detected = { claude: true };
    view.render();
    assert.equal(contentEl.querySelector(".ad-onboard-card__title").textContent, "准备好了，试发第一条任务吧");

    detected = {};
    view.render();
    assert.equal(contentEl.querySelector(".ad-onboard-card__title").textContent, "还没有检测到本机 AI 客户端");
  } finally {
    delete globalThis.document;
  }
});

}

// --- merged from token-display.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const J = await import('../src/journal/index.js');
const { dayKeyToday, journalPath } = await import('../src/constants.js');
const { buildLineProgressInfo } = await import('../src/tracking/external-state.js');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

const { nautilusOwnsLine, lineMap, buildDecorations } = await loadPluginBundle(
  "export { nautilusOwnsLine, lineMap } from './src/notes/sessions.js'; export { buildDecorations } from './src/ui/editor/editor.js';",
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


}
