// Consolidated test suite: startup.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from startup.test.mjs ---
{
// Exercise the real plugin lifecycle and lineMap, with only Obsidian/UI surfaces stubbed.
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: path } = await import('node:path');
const { default: os } = await import('node:os');
const { gzipSync } = await import('node:zlib');
const { createHash } = await import('node:crypto');
const { ingestClaudeLine, ingestWorkbuddyLine, ingestAntigravityLine, extractAntigravityPromptPath } = await import('../src/tracking/agent-ingestors.js');
const { inferWorkspaceRoot, projectName } = await import('../src/tracking/readers.js');
const { SessionTitleManager, parseSessionTitleReply } = await import('../src/tracking/session-titles.js');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

test("startup", async () => {
const {default: AgentDeckPlugin, AgentUsage, UsageStore, installRuntimeMemoryScripts} = await loadPluginBundle(
  "export {default} from './src/main.js'; export {AgentUsage, UsageStore} from './src/tracking/readers.js'; export {installRuntimeMemoryScripts} from './src/memory/commands.js';",
);
{
  const vaultPath = fs.mkdtempSync(path.join(os.tmpdir(), 'ad runtime scripts '));
  try {
    const pluginDir = path.join(vaultPath, '.obsidian', 'plugins', 'agent-deck');
    fs.mkdirSync(pluginDir, { recursive: true });
    const scripts = ['// query\n', '// mcp\n'];
    let decodes = 0;
    const payload = {
      hashes: scripts.map(text => createHash("sha256").update(text).digest("hex")),
      get compressed() {
        decodes++;
        return gzipSync(JSON.stringify(scripts)).toString('base64');
      },
    };
    const paths = ['memory-query.mjs', 'memory-mcp.mjs'].map((name) => path.join(pluginDir, 'scripts', name));
    installRuntimeMemoryScripts({ vaultPath, pluginDir }, payload);
    assert.deepEqual(paths.map((file) => fs.readFileSync(file, 'utf8')), scripts);
    assert.equal(decodes, 1);
    installRuntimeMemoryScripts({ vaultPath, pluginDir }, payload);
    assert.equal(decodes, 1, 'matching scripts need no decompression');
    fs.writeFileSync(paths[1], '// xyz\n');
    fs.utimesSync(paths[0], new Date(0), new Date(0));
    installRuntimeMemoryScripts({ vaultPath, pluginDir }, payload);
    assert.deepEqual(paths.map((file) => fs.readFileSync(file, 'utf8')), scripts);
    assert.equal(decodes, 2, 'same-size stale script must be repaired');
    assert.equal(fs.statSync(paths[0]).mtimeMs, 0, 'do not rewrite a matching script');
  } finally {
    fs.rmSync(vaultPath, { recursive: true, force: true });
  }
}

const p=new AgentDeckPlugin();
let layouts=[],reads=0,release;
const gate=new Promise(r=>release=r);
UsageStore.prototype.load=async function(file){reads++;this.file=file;await gate;};
AgentUsage.prototype.loadCache=async()=>{reads++;return false};
p.app={vault:{adapter:{getBasePath:()=>'/vault'},on(){}},workspace:{onLayoutReady(fn){layouts.push(fn)},on(){}}};p.manifest={id:'agent-deck'};p.loadData=async()=>({showMenuBar:false,importNautilus:false});p.setupRibbon=()=>{};p.refreshUI=()=>{};
const loading=p.onload();
let loaded=false;loading.then(()=>loaded=true);
await new Promise(r=>setTimeout(r,20));
assert.equal(loaded,true,'plugin registration must finish before layout or cache reads');
assert.equal(reads,0,'usage/cache IO stays off the startup barrier');
for(const ready of layouts)ready();
await new Promise(r=>setTimeout(r,0));
assert.equal(reads,1,'summary restoration starts after layout');
p.onunload();for(const fn of p.cleanups)fn();release();await new Promise(r=>setTimeout(r,0));
assert.equal(reads,1,'unload during summary read must not proceed to cache/scans');

const q=new AgentDeckPlugin();q.views=new Set();q.checkAttention=()=>{};q.app={workspace:{iterateAllLeaves(){}}};q.settings={};q._lineMaps={};q.jobs={};
let liveCalls=0;let current='wait';
q.usage={meta:new Map([['11111111-2222-3333-4444-555555555555',{sid:'11111111-2222-3333-4444-555555555555',state:'wait'}]]),liveSessions(){liveCalls++;return [{sid:'11111111-2222-3333-4444-555555555555',state:current}]}};
const doc={toString:()=>'- DOING A\n  - 🔗 [Codex](codex://threads/11111111-2222-3333-4444-555555555555)\n- DOING B\n  - 🔗 [Codex](codex://threads/11111111-2222-3333-4444-555555555555)'};
let map=q.lineMap('note.md',doc);
assert.equal(liveCalls,1,'one live snapshot per document instead of once per link');
assert.equal(map.sessionByParent.get(0).state,'wait');
current='run';q.refreshUI();await new Promise(r=>setTimeout(r,140));
map=q.lineMap('note.md',doc);
assert.equal(map.sessionByParent.get(0).state,'run','scan refresh invalidates cached session status without editing');
clearTimeout(q._refreshTimer);
console.log('PASS startup barrier, unload during restore, shared live snapshot, status invalidation');

{
 const p = new AgentDeckPlugin();
 const spiral = { journalDayCutoff: () => 7 };
 const plugins = { 'nautilus-spiral': spiral };
 p.app = { plugins: { plugins } };
 p.settings = { dayCutoff: 0 };
 p._standaloneDayCutoff = 0;
 p.syncJournalCutoff();
 assert.equal(p.settings.dayCutoff, 7, 'the installed Spiral owns the shared cutoff');
 spiral.journalDayCutoff = () => 0;
 p.syncJournalCutoff();
 assert.equal(p.settings.dayCutoff, 0, 'midnight is a valid shared cutoff');
 spiral.journalDayCutoff = () => 4.5;
 p.syncJournalCutoff();
 assert.equal(p.settings.dayCutoff, 4.5, 'changes to the shared cutoff take effect without a restart');
 delete plugins['nautilus-spiral'];
 p.syncJournalCutoff();
 assert.equal(p.settings.dayCutoff, 0, 'standalone mode restores its own cutoff');
 plugins['nautilus-spiral'] = spiral;
 p._scannedDayCutoff = 0;
 const events = [];
 p.app.workspace = { trigger: event => events.push(event) };
 p.usage = {
   files: new Map([['old-bucket', {}]]), meta: new Map(), titles: new Map(), lastScan: Date.now(),
   async scan({ since }) {
     assert.equal(since, 0, 'cutoff changes re-read cached logs with the new date');
     assert.equal(this.files.size, 0, 'the previous cutoff must not survive in parsed file caches');
     return new Set(['2026_11_20']);
   },
   maybeSaveCache() {},
 };
 p.store = { merge() {}, prune() {} };
 p.delegator = { resolveHandoffs() {} };
 p.journalSync = { run: async () => {} };
 p.refreshExternalState = async () => false;
 p.refreshUI = () => {};
 await p.scanNow(false);
 assert.deepEqual(events, ['agent-deck:sessions-changed']);
}

{
 const p=new AgentDeckPlugin();
 const notices=[], scans=[], syncs=[], writes=[];
 p.settings={};
 p.usage={files:new Map(),meta:new Map(),titles:new Map(),maybeSaveCache(){},async scan({since}){scans.push(since);return new Set(['today']);}};
 p.store={merge(){},prune(){}};
 p.delegator={resolveHandoffs(){}};
 p.journalSync={run:async(options)=>{syncs.push(options);}};
 p.logNowWithMarkerGuard=async(options)=>{writes.push(options);return {changes:['logged']};};
 p.refreshExternalState=async()=>false;
 p.refreshUI=()=>{};
 p.notice=(message)=>notices.push(message);
 await Promise.all([p.rescanAndLog(),p.rescanAndLog()]);
 assert.deepEqual(scans,[0],'manual requests perform one full scan while one is in flight');
 assert.deepEqual(syncs,[{force:true}],'manual sync bypasses the background throttle');
 assert.equal(writes.length,1,'manual scan uses the journal command path');
 assert.ok(notices.some(message=>message.includes('正在扫描')));
 assert.ok(notices.some(message=>message.includes('整理进日记 1 处')));
 p.settings.journalAutoWrite=false;
 await p.rescanAndLog();
 assert.deepEqual(scans,[0,0]);
 assert.equal(writes.length,1);
 assert.equal(syncs.length,1);
 assert.ok(notices.at(-1).includes('日记写入已关闭'));
}

{
  const sid='11111111-2222-3333-4444-555555555555';
  const mixed={toString:()=>`    - DOING parent\n\t\t- 🔗 [Codex](codex://threads/${sid})`};
  assert.ok(q.lineMap('mixed.md',mixed).sessionByParent.has(0),'shared ownership parser handles mixed tabs and spaces');
  const fenced={toString:()=>`~~~md\n- DOING example\n  - 🔗 [Codex](codex://threads/${sid})\n~~~`};
  assert.equal(q.lineMap('example.md',fenced).sessionByParent.size,0,'code examples do not bind real sessions');
}

{
 const plainCalls=liveCalls;
 q.lineMap('plain.md',{toString:()=>'- TODO no bound sessions'});
 assert.equal(liveCalls,plainCalls,'unbound notes do not compute a session snapshot');
 const s=new AgentDeckPlugin();let endScan,merged=false;
 s.usage={scan:()=>new Promise(resolve=>endScan=resolve)};
 s.store={merge(){merged=true}};s.refreshUI=()=>{};s.settings={};
 const pending=s.scanNow();await new Promise(r=>setTimeout(r,0));
 s._unloaded=true;endScan(new Set());await pending;
 assert.equal(merged,false,'a scan completing after unload must not write summaries or notes');
}

{
 const closing=new AgentDeckPlugin();let cacheFlushes=0,summaryFlushes=0;
 closing.usage={dirty:false,saving:true,saveCacheSync(){cacheFlushes++}};
 closing.store={dirty:false,saving:Promise.resolve(),saveSync(){summaryFlushes++}};
 closing.onunload();
 assert.equal(cacheFlushes,1,'unload flushes an in-flight cache even when its snapshot cleared dirty');
 assert.equal(summaryFlushes,1,'unload commits a pending summary before the next instance loads');
}

{
 const sid='11111111-2222-3333-4444-555555555555';
 const p=new AgentDeckPlugin();p.settings={};
 const provider={settings:{lineProgress:true,showAi:true},lineStatus:()=>({sid})};
 p.app={plugins:{plugins:{'nautilus-spiral':provider}}};
 const lines=['- DOING task ^ad-test',`  - 🔗 [Codex](codex://threads/${sid})`,'  - 💬 result'];
 const group={line:0,records:[1,2]};
 assert.equal(p.redundantSessionLink(group,lines),1,'same-session progress makes the link redundant');
 provider.lineStatus=()=>({sid:'different'});
 assert.equal(p.redundantSessionLink(group,lines),-1,'a progress row for another session cannot replace the link');
 provider.lineStatus=()=>({sid});provider.settings.lineProgress=false;
 assert.equal(p.redundantSessionLink(group,lines),-1,'disabled progress leaves the link usable');
 provider.settings.lineProgress=true;
 assert.equal(p.redundantSessionLink({line:0,records:[1,2,3]},[...lines,lines[1]]),-1,'multiple session links remain available');
 const far=[lines[0],...Array(12).fill('  - note'),lines[1]];
 assert.equal(p.redundantSessionLink({line:0,records:[13]},far),-1,'links outside the provider lookup range are not hidden');
 lines[0]='- DONE task ^ad-test';
 assert.equal(p.redundantSessionLink(group,lines),-1,'DONE has no replacement progress row');
}

{
 // 首次安装：面板放进右侧栏，并把右侧栏一起展开；之后不再自动打开
 const p=new AgentDeckPlugin();
 const calls=[];let expanded=0;
 p.settings={viewOpened:false};
 p.saveSettings=async()=>{calls.push('save');};
 p.app={workspace:{
  getLeavesOfType:()=>[],
  getRightLeaf:()=>({setViewState:async(state)=>{calls.push(`set:${state.type}:${state.active}`);}}),
  rightSplit:{expand:()=>{expanded++;}},
 }};
 assert.equal(p.openPanelOnce(),true,'first load opens the panel once');
 assert.equal(p.settings.viewOpened,true,'one-shot flag is persisted');
 assert.equal(calls.length,2,calls);
 assert.equal(calls[0],'save','the one-shot flag is saved before touching the layout');
 assert.ok(String(calls[1]).startsWith('set:')&&String(calls[1]).endsWith(':false'),calls[1]);
 assert.equal(expanded,1,'the right sidebar is expanded for a fresh install');
 assert.equal(p.openPanelOnce(),false,'later loads leave it alone');
 assert.equal(expanded,1,'a second load must not expand the sidebar again');

 const again=new AgentDeckPlugin();
 again.settings={viewOpened:true};
 again.saveSettings=async()=>{throw new Error('should not save');};
 again.app={workspace:{getLeavesOfType:()=>[],getRightLeaf:()=>({setViewState:async()=>{throw new Error('should not open');}}),rightSplit:{expand(){throw new Error('should not expand');}}}};
 assert.equal(again.openPanelOnce(),false,'an existing install keeps its panel position untouched');
}

{
 // 阅读视图（preview）里隐藏的 editor 内容可能是旧的：readNote / writeNote 必须读写 Vault 而不是读过期的 editor
 const q=new AgentDeckPlugin();
 let disk='- TODO 测试\n\t- 📝 [[Agent Deck/派发/draft.md|派发草稿]]\n';
 const previewView={getMode:()=>'preview',editor:{getValue(){throw new Error('must not read hidden preview editor')},transaction(){throw new Error('must not write hidden preview editor')}}};
 const sourceView={getMode:()=>'source',editor:{getValue:()=>'来自编辑器的最新内容',transaction({changes:[c]}){disk=c.text}}};
 q.viewForPath=(path)=>path==='preview.md'?previewView:sourceView;
 q.app={vault:{getAbstractFileByPath:(path)=>({path}),read:async()=>disk,process:async(_file,fn)=>{disk=fn(disk)}}};
 assert.equal(await q.readNote('preview.md'),disk);
 await q.writeNote('preview.md','磁盘新内容');
 assert.equal(disk,'磁盘新内容');
 assert.equal(await q.readNote('source.md'),'来自编辑器的最新内容');
 await q.writeNote('source.md','编辑器新内容');
 assert.equal(disk,'编辑器新内容');
}

{
 // 1. 原生客户端标题优先，WorkBuddy/Claude 的 ai-title 可更新，Antigravity 不把首句假冒成客户端标题
 const usage = new AgentUsage({});
 const claudeFc = { path: 'c.jsonl', agent: 'claude', sid: 'c1', id: 'c1', cwd: '/proj', app: 'claude', days: new Map(), msgs: new Map(), titles: new Map(), live: null };
 ingestClaudeLine({ usage }, JSON.stringify({ type: 'user', sessionId: 'c1', cwd: '/proj', timestamp: new Date().toISOString(), message: { role: 'user', content: '很长的一段第一轮原始提问，不该一直充当侧栏标题' } }), claudeFc, new Set());
 ingestClaudeLine({ usage }, JSON.stringify({ type: 'ai-title', sessionId: 'c1', aiTitle: 'Claude 自动总结标题' }), claudeFc, new Set());
 assert.equal(usage.hasClientTitle('c1'), true);
 assert.equal(usage.titles.get('c1'), 'Claude 自动总结标题');
 ingestClaudeLine({ usage }, JSON.stringify({ type: 'custom-title', sessionId: 'c1', customTitle: '用户手动重命名' }), claudeFc, new Set());
 assert.equal(usage.titles.get('c1'), '用户手动重命名');

 const wbFc = { path: 'wb.jsonl', agent: 'workbuddy', sid: 'wb1', id: 'wb1', cwd: '/proj', app: 'workbuddy', days: new Map(), msgs: new Map(), titles: new Map(), live: null };
 ingestWorkbuddyLine({ usage }, JSON.stringify({ type: 'message', role: 'user', timestamp: Date.now(), content: [{ type: 'input_text', text: 'WorkBuddy 原始首句提问' }] }), wbFc, new Set());
 assert.equal(usage.hasClientTitle('wb1'), false, 'first prompt fallback does not lock out later ai-title');
 ingestWorkbuddyLine({ usage }, JSON.stringify({ type: 'ai-title', aiTitle: 'WorkBuddy 总结名' }), wbFc, new Set());
 assert.equal(usage.hasClientTitle('wb1'), true);
 assert.equal(usage.meta.get('wb1')?.title, 'WorkBuddy 总结名');

 const agyFc = { path: 't.jsonl', agent: 'antigravity', sid: 'ag1', id: 'ag1', cwd: '/proj', app: 'antigravity', days: new Map(), msgs: new Map(), titles: new Map(), live: null };
 ingestAntigravityLine({ usage, inferWorkspaceRoot: (x) => x, projectName: () => 'proj' }, JSON.stringify({ type: 'USER_INPUT', created_at: new Date().toISOString(), content: '帮我查一下最近的记忆写入为什么变慢了' }), agyFc, new Set());
 assert.equal(usage.hasClientTitle('ag1'), false, 'Antigravity prompt excerpt must not claim to be a client summary title');

 // 2. MenuBar 置顶排序、置顶补回历史会话，以及标题有额度走模型、没额度静默退回
 const plugin = new AgentDeckPlugin();
 plugin.settings = {
  agents: { claude: true, antigravity: true },
  primaryAgents: ['claude'],
  menuBarPinnedSids: ['ag-pin'],
  menuBarAutoTitles: { 'ag-cached': { title: 'Antigravity 缓存总结名', at: Date.now() } },
 };
 plugin.store = new Map();
 plugin.usage = usage;
 plugin.jobs = {};
 plugin.extState = {};
 plugin._lineMaps = {};
 plugin.views = new Set();
 plugin.liveSessions = () => [
  { sid: 'c1', agent: 'claude', title: 'Claude 自动总结标题', clientTitle: true, text: 'raw', cwd: '/proj', state: 'run', lastAt: Date.now() },
  { sid: 'ag-cached', agent: 'antigravity', title: '原始首句很长很长', clientTitle: false, text: '原始首句很长很长', cwd: '/proj', state: 'run', lastAt: Date.now() - 1000 },
 ];
 plugin.recentSessions = () => [
  { sid: 'ag-pin', agent: 'antigravity', title: '两天前盯盘会话', clientTitle: false, text: '两天前盯盘会话', cwd: '/proj', state: 'wait', lastAt: Date.now() - 48 * 3600e3 },
 ];
 let mb = plugin.buildMenuBarState();
 assert.deepEqual(mb.sessions.map((s) => s.sid), ['ag-pin', 'c1', 'ag-cached'], 'pinned session stays first across sections and history');
 assert.equal(mb.sessions[0].pinned, true);
 assert.equal(mb.sessions[1].title, 'Claude 自动总结标题');
 assert.equal(mb.sessions[2].title, 'Antigravity 缓存总结名');

 // 有额度生成，撞限额静默退回、不报错弹窗
 let saves = 0;
 let refreshed = 0;
 const fakePlugin = {
  _unloaded: false,
  settings: { menuBarAutoTitles: {} },
  saveSettings: async () => { saves++; },
  menubar: { update: () => { refreshed++; } },
 };
 const mgr = new SessionTitleManager(fakePlugin, {
  detect: () => ({ available: [{ id: 'agy' }] }),
  model: async () => '{"title":"Antigravity 模型补齐标题"}',
 });
 mgr.maybeQueue([{ sid: 's-ok', clientTitle: false, text: '如何优化 Obsidian 插件内存占用' }]);
 await new Promise((r) => setTimeout(r, 20));
 assert.equal(mgr.cachedTitle('s-ok'), 'Antigravity 模型补齐标题');
 assert.equal(saves, 1);
 assert.equal(refreshed, 1);

 const quotaMgr = new SessionTitleManager(fakePlugin, {
  detect: () => ({ available: [{ id: 'agy' }] }),
  model: async () => { throw new Error('429 rate limit / 额度不足'); },
 });
 quotaMgr.maybeQueue([{ sid: 's-quota', clientTitle: false, text: '另一个需要总结的会话内容在这里' }]);
 await new Promise((r) => setTimeout(r, 20));
 assert.equal(quotaMgr.cachedTitle('s-quota'), '');
 assert.ok(quotaMgr.quotaBlockedUntil > Date.now(), 'quota error backs off silently');
 assert.equal(parseSessionTitleReply('```json\n{"title":"「测试标题」"}\n```'), '测试标题');
}

{
  // refreshAgentWatchers / closeAllAgentWatchers 统一刷新和关闭监听器
  const calls = [];
  const p = new AgentDeckPlugin();
  p.agentEnabled = (id) => id === 'cursor' || id === 'muse';
  p._cursorWatcher = { existing: true };
  p.watchCursorEvents = () => calls.push('watch:cursor');
  p.watchTraeEvents = () => calls.push('watch:trae');
  p.watchGrokBotPersistence = () => calls.push('watch:grokbot');
  p.watchMuseCache = () => calls.push('watch:muse');
  p.closeCursorWatcher = () => calls.push('close:cursor');
  p.closeTraeWatcher = () => calls.push('close:trae');
  p.closeGrokBotWatcher = () => calls.push('close:grokbot');
  p.closeMuseWatcher = () => calls.push('close:muse');

  p.refreshAgentWatchers({ agents: ['cursor', 'trae', 'muse'], onlyMissing: true });
  assert.deepEqual(calls, ['watch:muse'], 'onlyMissing skips existing cursor watcher and disabled trae watcher');
  calls.length = 0;
  p.refreshAgentWatchers({ agent: 'trae' });
  assert.deepEqual(calls, ['watch:trae']);
  calls.length = 0;
  p.closeAllAgentWatchers();
  assert.deepEqual(calls, ['close:cursor', 'close:trae', 'close:grokbot', 'close:muse']);

  // effectiveDayCutoff prefers Spiral api.dayCutoff() while keeping standalone dayCutoff intact
  p.settings = {};
  p.app = { plugins: { plugins: { 'nautilus-spiral': { api: { dayCutoff: () => 6 }, journalDayCutoff: () => 4 } } } };
  p._standaloneDayCutoff = 2;
  p.syncJournalCutoff();
  assert.equal(p.settings.dayCutoff, 6);
  assert.equal(p._standaloneDayCutoff, 2);
}

{
  // Antigravity prompt/tool cwd extraction: never treat URLs or .gemini/ paths as cwd,
  // strip trailing CJK punctuation, and let tool calls upgrade a weak prompt guess.
  assert.equal(extractAntigravityPromptPath('看看 https://chatgpt.com/s/cx_6b0ea8fe71e48191b747e917b020dc6d 和 obsidian://open?file=a'), '');
  assert.equal(
    extractAntigravityPromptPath('请使用 gmail skill（/Users/chenchen/.gemini/config/plugins/gmail/skills/gmail/SKILL.md）：1. 总结'),
    '',
  );
  assert.equal(
    extractAntigravityPromptPath('按 /Users/chenchen/.gemini/config/SKILL.md）：1. 再检查 /Users/alice/claude/agent-deck/src/view.js），谢谢'),
    '/Users/alice/claude/agent-deck/src/view.js',
  );
  assert.equal(
    extractAntigravityPromptPath('查看 Windows 文件 C:\\Users\\alice\\repo\\src\\main.js，再看 D:/work/app/index.js'),
    'C:\\Users\\alice\\repo\\src\\main.js',
  );

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-agy-cwd-'));
  try {
    const repo = path.join(tmp, 'agent-deck');
    const other = path.join(tmp, 'notes');
    fs.mkdirSync(path.join(repo, 'src'), { recursive: true });
    fs.mkdirSync(other, { recursive: true });
    fs.writeFileSync(path.join(repo, 'package.json'), '{}');
    const realFile = path.join(repo, 'src', 'view.js');
    fs.writeFileSync(realFile, '');
    const noteFile = path.join(other, 'todo.md');
    fs.writeFileSync(noteFile, '');

    const makeFc = (sid) => ({
      path: `${sid}.jsonl`, agent: 'antigravity', sid, id: sid, cwd: '', app: 'antigravity',
      days: new Map(), msgs: new Map(), titles: new Map(), live: null,
    });

    // 1. URLs in USER_INPUT must not poison fc.cwd; subsequent tool call resolves real repo
    const u1 = new AgentUsage({ settings: { agents: { antigravity: true }, primaryAgents: [] } });
    const fc1 = makeFc('ag-url-1');
    const ctx1 = { usage: u1, inferWorkspaceRoot, projectName };
    for (const url of [
      'https://chatgpt.com/s/cx_6b0ea8fe71e48191b747e917b020dc6d 这是审查',
      '查看 https://github.com/MatsuriMW/obsidian-agent-deck/issues/14 并实现',
      'https://mp.weixin.qq.com/s/sWNtXSgS7XptpiGrBGW9iQ 看这篇文章',
    ]) {
      ingestAntigravityLine(ctx1, JSON.stringify({
        type: 'USER_INPUT', created_at: new Date().toISOString(), content: url,
      }), fc1, new Set());
      assert.equal(fc1.cwd, '', `URL prompt must not set fc.cwd for: ${url}`);
    }
    ingestAntigravityLine(ctx1, JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: new Date().toISOString(),
      tool_calls: [{ name: 'view_file', args: { AbsolutePath: realFile, Path: realFile } }],
    }), fc1, new Set());
    assert.equal(fc1.cwd, repo);
    assert.equal(u1.meta.get('ag-url-1')?.cwd, repo);

    // 2. Weak prompt guess (cwdFromPrompt) gets upgraded by real tool-call path
    const u2 = new AgentUsage({ settings: { agents: { antigravity: true }, primaryAgents: [] } });
    const fc2 = makeFc('ag-upgrade-2');
    const ctx2 = { usage: u2, inferWorkspaceRoot, projectName };
    ingestAntigravityLine(ctx2, JSON.stringify({
      type: 'USER_INPUT',
      created_at: new Date().toISOString(),
      content: `参考 @[${noteFile}]，帮我修改`,
    }), fc2, new Set());
    assert.equal(fc2.cwd, other);
    assert.equal(fc2.cwdFromPrompt, true);
    ingestAntigravityLine(ctx2, JSON.stringify({
      type: 'PLANNER_RESPONSE',
      created_at: new Date().toISOString(),
      tool_calls: [{ name: 'view_file', args: { TargetFile: realFile } }],
    }), fc2, new Set());
    assert.equal(fc2.cwd, repo);
    assert.equal(fc2.cwdFromPrompt, false);
    assert.equal(u2.meta.get('ag-upgrade-2')?.cwd, repo);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}
});

}

// --- merged from primary-onboarding.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');



const { initializePrimaryAgents } = await import('../src/host/scan-coordinator.js');

function fixture() {
  let saved = 0;
  const meta = new Map();
  for (const [agent, count] of [['codex', 5], ['claude', 4], ['qoder', 3], ['dsh', 2]]) for (let n = 0; n < count; n++) meta.set(agent+n, {sid:agent+n, agent, lastAt:Date.now()-1000});
  const p = {
    settings:{primaryAgentsInitialized:false,primaryAgents:[]}, app:{setting:{}}, settingTab:{}, agentEnabled:()=>true,
    usage:{files:new Map(),meta,titles:new Map(),subs:new Map(),archived:new Set(),archivedClaude:new Set(),errors:[]}, saveSettings:async()=>saved++,
    initializePrimaryAgents() { return initializePrimaryAgents(this); },
  };
  return {p, saved:()=>saved};
}

test('first install recommends the top three from the history already read, once, without a separate scan', async () => {
  const f=fixture(); await f.p.initializePrimaryAgents();
  assert.deepEqual(Array.from(f.p.settings.primaryAgents),['codex','claude','qoder']);
  assert.equal(f.p.settings.primaryAgentsInitialized,true); assert.equal(f.saved(),1);
  f.p.settings.primaryAgents=['dsh']; await f.p.initializePrimaryAgents();
  assert.equal(f.saved(),1); assert.deepEqual(f.p.settings.primaryAgents,['dsh']);
});

test('a manual choice or an unloaded plugin is never overwritten by the recommendation', async () => {
  for (const unload of [false,true]) {
    const f=fixture();
    if(unload) f.p._unloaded=true; else {f.p.settings.primaryAgents=['opencode'];f.p.settings.primaryAgentsInitialized=true;}
    await f.p.initializePrimaryAgents();
    assert.equal(f.saved(),0);
    if(!unload) assert.deepEqual(f.p.settings.primaryAgents,['opencode']);
  }
});

}

// --- merged from settings-agents.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { AGENT_ORDER } = await import('../src/constants.js');
const { settingsAgentOrder, moveSettingsAgent, recommendPrimaryAgents } = await import('../src/ui/settings/agents.js');
const { syncModelGroups } = await import('../src/plugin/model-groups.js');

test('two settings orders are independent, validated and survive reload', () => {
  const settings = { ui: { agentOrders: { delegation: ['codex', 'unknown', 'codex'], tracking: ['qoder'] } } };
  const enabled = () => true;
  assert.equal(settingsAgentOrder(settings, 'delegation', enabled)[0], 'codex');
  assert.equal(settingsAgentOrder(settings, 'tracking', enabled)[0], 'qoder');
  assert.equal(settingsAgentOrder(settings, 'delegation', enabled).length, AGENT_ORDER.length);
  assert.ok(moveSettingsAgent(settings, 'delegation', 'claude', 'codex', false, enabled));
  assert.equal(settingsAgentOrder(structuredClone(settings), 'delegation', enabled)[0], 'claude');
  assert.equal(settingsAgentOrder(settings, 'tracking', enabled)[0], 'qoder');
});
test('disabled tracking sources stay at the bottom without changing delegation order', () => {
  const settings = { ui: { agentOrders: { tracking: ['qoder', 'claude', 'codex'], delegation: ['qoder', 'codex'] } } };
  const enabled = id => !['qoder', 'codex'].includes(id);
  const ordered = settingsAgentOrder(settings, 'tracking', enabled);
  assert.deepEqual(ordered.slice(-2), ['qoder', 'codex']);
  assert.equal(moveSettingsAgent(settings, 'tracking', 'qoder', 'claude', false, enabled), false, 'disabled sources cannot cross the enabled boundary');
  assert.equal(settingsAgentOrder(settings, 'delegation', enabled)[0], 'qoder');
});
test('first-use recommendation counts unique recent main sessions, not tokens or turns', () => {
  const now = Date.UTC(2026, 10, 15), day = 86400000;
  const rows = [];
  for (const [agent, count] of [['qoder', 5], ['codex', 4], ['claude', 3], ['dsh', 2]]) {
    for (let i = 0; i < count; i++) rows.push([agent + i, { sid: agent + i, agent, lastAt: now - day, turns: agent === 'dsh' ? 10000 : 1 }]);
  }
  rows.push(['duplicate', { ...rows[0][1] }]);
  rows.push(['old', { sid: 'old', agent: 'dsh', lastAt: now - 31 * day }]);
  rows.push(['sub', { sid: 'sub', agent: 'dsh', lastAt: now, parentSid: 'parent' }]);
  const usage = { meta: new Map(rows), files: new Map() };
  assert.deepEqual(recommendPrimaryAgents(usage, now), ['qoder', 'codex', 'claude']);
  assert.deepEqual(recommendPrimaryAgents({ meta: new Map(), files: new Map() }, now), [], 'empty history never invents popular agents');
});
test('both model sections default to primary-only expansion and remember manual changes', () => {
  const settings = { primaryAgents: ['codex', 'qoder', 'dsh'], ui: {} };
  syncModelGroups(settings, () => true);
  for (const section of ['modelGroups', 'delegateGroups']) {
    assert.equal(settings.ui[section].codex.open, true);
    assert.equal(settings.ui[section].claude.open, false);
    settings.ui[section].claude.open = true;
  }
  const saved = structuredClone(settings);
  syncModelGroups(saved, () => true);
  assert.ok(saved.ui.modelGroups.claude.open && saved.ui.delegateGroups.claude.open);
});

}

// --- merged from work-mode.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { sandboxFor, codexCliArgs } = await import('../src/delegation/runners.js');
const { CLAUDE_PERMISSIONS, CODEX_SANDBOXES } = await import('../src/constants.js');

// 使用与插件测试一致的 Obsidian 替身加载委派弹窗。

const { workModeOptions, defaultWorkMode } = await import("../src/ui/modals/dialog.js");

const plugin = (delegate = {}) => ({ settings: { delegate: { codex: { model: "gpt-6.1-sol", effort: "low", sandbox: "workspace-write", ...(delegate.codex || {}) }, ...delegate } } });

test("工作模式选项按 Agent 分：claude/qoder 是权限，codex 是沙箱，ACP 里的不显示", () => {
  assert.deepEqual(workModeOptions("claude"), CLAUDE_PERMISSIONS);
  assert.deepEqual(workModeOptions("qoder"), CLAUDE_PERMISSIONS);
  assert.deepEqual(workModeOptions("codex"), CODEX_SANDBOXES);
  assert.deepEqual(workModeOptions("dsh"), []);
  assert.deepEqual(workModeOptions("antigravity"), []);
});

test("默认模式来自设置：claude 读 permission，codex 读 sandbox", () => {
  assert.equal(defaultWorkMode("claude", { delegate: { claude: { permission: "manual" } } }), "manual");
  assert.equal(defaultWorkMode("claude", { delegate: { claude: { permission: "" } } }), "auto");
  assert.equal(defaultWorkMode("codex", { delegate: { codex: { sandbox: "read-only" } } }), "read-only");
  assert.equal(defaultWorkMode("dsh", { delegate: {} }), "");
});

test("codex 沙箱映射：Claude 那套词也能落到沙箱上，未知值回退设置默认", () => {
  assert.equal(sandboxFor("plan"), "read-only");
  assert.equal(sandboxFor("manual"), "read-only");
  assert.equal(sandboxFor("auto"), "workspace-write");
  assert.equal(sandboxFor("acceptEdits"), "workspace-write");
  assert.equal(sandboxFor("danger-full-access"), "danger-full-access");
  assert.equal(sandboxFor("", "read-only"), "read-only");
  assert.equal(sandboxFor("nonsense", "workspace-write"), "workspace-write");
});

test("codexCliArgs 用这一次选的模式，没选才用设置默认", () => {
  const args = codexCliArgs(plugin(), { permission: "danger-full-access", model: "gpt-6.1-sol", effort: "low" });
  assert.equal(args[args.indexOf("--sandbox") + 1], "danger-full-access");
  const fallback = codexCliArgs(plugin({ codex: { sandbox: "read-only" } }), { model: "gpt-6.1-sol" });
  assert.equal(fallback[fallback.indexOf("--sandbox") + 1], "read-only");
  const permissionWord = codexCliArgs(plugin(), { permission: "plan" });
  assert.equal(permissionWord[permissionWord.indexOf("--sandbox") + 1], "read-only", "plan 映射成只读");
});

}

// --- merged from update-check.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');

const { normalizeVersion,
  compareVersions,
  isNewerVersion,
  shouldAutoCheckUpdate,
  shouldPromptUpdate,
  getAvailableUpdate,
  checkLatestRelease,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_POLL_MS } = await import('../src/core/update-check.js');
const { majorMinorOf, shouldOpenShowcaseForVersion } = await import('../src/plugin/welcome-demo.js');

test("version normalization and comparison", () => {
  assert.equal(normalizeVersion("v1.13.14"), "1.13.14");
  assert.equal(normalizeVersion("1.13.14-beta.1"), "1.13.14");
  assert.equal(compareVersions("1.13.14", "1.13.13"), 1);
  assert.equal(compareVersions("1.14.0", "1.13.99"), 1);
  assert.equal(compareVersions("v1.13.13", "1.13.13"), 0);
  assert.equal(compareVersions("1.13.12", "1.13.13"), -1);
  assert.equal(isNewerVersion("v1.13.14", "1.13.13"), true);
  assert.equal(isNewerVersion("1.13.13", "1.13.13"), false);
});

test("auto-check throttle and skipped-version suppression", () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldAutoCheckUpdate({ updateCheck: false, updateCheckLastAt: 0 }, now), false);
  assert.equal(shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: 0 }, now), true);
  assert.equal(shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: now - 1000 }, now), false);
  assert.equal(shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: now - UPDATE_CHECK_INTERVAL_MS }, now), true);

  assert.equal(shouldPromptUpdate("1.13.14", "1.13.13", { updateSkippedVersion: "1.13.14" }), false);
  assert.equal(shouldPromptUpdate("1.13.14", "1.13.13", { updateSkippedVersion: "1.13.14" }, { manual: true }), true);
  assert.equal(shouldPromptUpdate("1.13.15", "1.13.13", { updateSkippedVersion: "1.13.14" }), true);
  assert.equal(shouldPromptUpdate("1.13.13", "1.13.13", {}), false);

  assert.equal(UPDATE_CHECK_POLL_MS, 60 * 60 * 1000);
  assert.equal(getAvailableUpdate("1.13.43", { updateLatestVersion: "" }), null);
  assert.equal(getAvailableUpdate("1.13.43", { updateLatestVersion: "1.13.43" }), null);
  assert.deepEqual(
    getAvailableUpdate("1.13.43", { updateLatestVersion: "v1.13.44" }),
    {
      currentVersion: "1.13.43",
      latestVersion: "1.13.44",
      url: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/latest",
      skipped: false,
    },
  );
  assert.equal(
    getAvailableUpdate("1.13.43", { updateLatestVersion: "1.13.44", updateSkippedVersion: "1.13.44" }),
    null,
  );
  assert.deepEqual(
    getAvailableUpdate("1.13.43", {
      updateLatestVersion: "1.13.44",
      updateLatestUrl: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44",
      updateSkippedVersion: "1.13.44",
    }, { includeSkipped: true }),
    {
      currentVersion: "1.13.43",
      latestVersion: "1.13.44",
      url: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44",
      skipped: true,
    },
  );
  assert.equal(
    getAvailableUpdate("1.13.43", { updateLatestVersion: "1.13.45", updateSkippedVersion: "1.13.44" })?.latestVersion,
    "1.13.45",
  );
});

test("checkLatestRelease parses GitHub release payload cleanly", async () => {
  const res = await checkLatestRelease({
    currentVersion: "1.13.13",
    fetchJson: async () => ({
      tag_name: "v1.13.14",
      html_url: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/v1.13.14",
      body: "Added custom ACP agents and update check.",
      published_at: "2026-11-22T12:00:00Z",
    }),
  });
  assert.equal(res.latestVersion, "1.13.14");
  assert.equal(res.currentVersion, "1.13.13");
  assert.equal(res.hasUpdate, true);
  assert.equal(res.url, "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/v1.13.14");
});

test("showcase auto-opens once on major/minor upgrade, pre-1.13.29 -> 1.13.29 upgrade, and stays quiet on subsequent patch bumps", () => {
  assert.equal(majorMinorOf("1.13.29"), "1.13");
  assert.equal(majorMinorOf("v2.0.0-beta.1"), "2.0");
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", ""), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", "1.10.0"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", "1.13.13"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", "1.13.28"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.30", "1.12.9"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.30", "1.13.28"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.30", "1.13.29"), false);
  assert.equal(shouldOpenShowcaseForVersion("1.14.0", "1.13.29"), true);
  assert.equal(shouldOpenShowcaseForVersion("2.0.0", "1.13.29"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", "1.13.29"), false);
});

test("checkForUpdates throttles failed auto-checks and awaits in-flight checks for manual callers", async () => {
  const { loadPluginBundle, DEFAULT_OBSIDIAN_STUB } = await import("./helpers/load-plugin.mjs");
  const notices = [];
  const customObsidian = DEFAULT_OBSIDIAN_STUB
    .replace(
      "export class Notice {\n  constructor(msg, ms) { this.message = msg; this.duration = ms; }\n  hide() {}\n}",
      "export class Notice {\n  constructor(msg, ms) { this.message = msg; this.duration = ms; globalThis.__adTestNotices?.push(msg); }\n  hide() {}\n}",
    )
    .replace(
      'export async function requestUrl() { throw new Error("stub requestUrl"); }',
      "export async function requestUrl(req) { return globalThis.__adTestRequestUrl(req); }",
    );
  const { checkForUpdates, promptUpdate, registerPluginCommands } = await loadPluginBundle(
    "export { checkForUpdates, promptUpdate } from './src/plugin/diagnostics.js';\nexport { registerPluginCommands } from './src/plugin/commands.js';",
    { obsidianStub: customObsidian },
  );

  globalThis.__adTestNotices = notices;
  const origRequestUrl = globalThis.__adTestRequestUrl;
  try {
    // 1. Failed automatic check still stamps updateCheckLastAt so it backs off for 24h.
    let calls = 0;
    globalThis.__adTestRequestUrl = async () => {
      calls++;
      throw new Error("HTTP 500");
    };
    const plugin1 = {
      manifest: { version: "1.13.43" },
      settings: { updateCheck: true, updateCheckLastAt: 0, updateLatestVersion: "", updateLatestUrl: "" },
      saveSettings: async () => {},
      refreshUI: () => {},
      promptUpdate: () => {},
    };
    assert.equal(await checkForUpdates(plugin1, { manual: false }), null);
    assert.equal(calls, 1);
    assert.ok(plugin1.settings.updateCheckLastAt > 0, "failed auto check records attempt timestamp");
    assert.equal(await checkForUpdates(plugin1, { manual: false }), null);
    assert.equal(calls, 1, "subsequent auto check within 24h is throttled after failure");

    // 2. Manual check during an in-flight auto check waits for it instead of being dropped.
    let releaseFirst;
    const gate = new Promise((r) => { releaseFirst = r; });
    let callSeq = 0;
    const prompts = [];
    let refreshed = 0;
    globalThis.__adTestRequestUrl = async () => {
      callSeq++;
      if (callSeq === 1) {
        await gate;
        throw new Error("transient startup failure");
      }
      return {
        json: {
          tag_name: "v1.13.44",
          html_url: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44",
          body: "Release notes",
        },
      };
    };
    const plugin2 = {
      manifest: { version: "1.13.43" },
      settings: { updateCheck: true, updateCheckLastAt: 0, updateLatestVersion: "", updateLatestUrl: "" },
      saveSettings: async () => {},
      refreshUI: () => { refreshed++; },
      promptUpdate: (info) => { prompts.push(info.latestVersion); },
    };
    const autoP = checkForUpdates(plugin2, { manual: false });
    const manualP = checkForUpdates(plugin2, { manual: true });
    releaseFirst();
    const [autoRes, manualRes] = await Promise.all([autoP, manualP]);
    assert.equal(autoRes, null);
    assert.equal(manualRes?.latestVersion, "1.13.44");
    assert.equal(plugin2.settings.updateLatestVersion, "1.13.44");
    assert.deepEqual(prompts, ["1.13.44"]);
    assert.equal(refreshed, 1);

    // 3. When host manages plugin updates, checkForUpdates, promptUpdate, and check-update command are suppressed.
    const callsBeforeHost = callSeq;
    const noticesBeforeHost = notices.length;
    const hostPlugin = {
      app: { hostBridge: { managesPluginUpdates: true } },
      manifest: { version: "1.13.43" },
      settings: { updateCheck: true, updateCheckLastAt: 0, updateLatestVersion: "", updateLatestUrl: "" },
      saveSettings: async () => {},
      refreshUI: () => {},
      promptUpdate: () => { throw new Error("should not prompt when host manages updates"); },
    };
    assert.equal(await checkForUpdates(hostPlugin, { manual: false }), null);
    assert.equal(await checkForUpdates(hostPlugin, { manual: true }), null);
    assert.equal(callSeq, callsBeforeHost, "checkForUpdates skips network requests when host manages updates");
    promptUpdate(hostPlugin, { latestVersion: "1.13.44", currentVersion: "1.13.43", url: "https://example.com" });
    assert.equal(notices.length, noticesBeforeHost, "promptUpdate does not display Notice when host manages updates");

    const standaloneCmds = [];
    registerPluginCommands({
      app: {},
      addCommand: (c) => standaloneCmds.push(c.id),
      registerEditorExtension: () => {},
    });
    assert.ok(standaloneCmds.includes("check-update"), "standalone build registers check-update command");

    const hostCmds = [];
    registerPluginCommands({
      app: { hostBridge: { managesPluginUpdates: true } },
      addCommand: (c) => hostCmds.push(c.id),
      registerEditorExtension: () => {},
    });
    assert.ok(!hostCmds.includes("check-update"), "host-managed build omits check-update command");
  } finally {
    delete globalThis.__adTestNotices;
    if (origRequestUrl === undefined) delete globalThis.__adTestRequestUrl;
    else globalThis.__adTestRequestUrl = origRequestUrl;
  }
});

}

// --- merged from persistence.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { default: zlib } = await import('node:zlib');
const { AgentUsage,UsageStore } = await import('../src/tracking/readers.js');

async function heldWrite(file, run) {
 const original=fs.promises.writeFile;
 let release, entered, first=true;
 const ready=new Promise(r=>entered=r), gate=new Promise(r=>release=r);
 fs.promises.writeFile=async function(target,...args){
  if(first && String(target).startsWith(file) && String(target).endsWith('.tmp')){first=false;entered();await gate}
  return original.call(this,target,...args);
 };
 try{await run(ready,release)}finally{release();fs.promises.writeFile=original}
}
async function fixture(run){const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-write-'));try{await run(path.join(dir,'usage.json'))}finally{fs.rmSync(dir,{recursive:true,force:true})}}
const readCache=file=>JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));

test('cache retains dirty flag for data arriving while a snapshot is being saved',()=>fixture(async file=>{
 const u=new AgentUsage();u.meta.set('s',{title:'old'});u.dirty=true;
 await heldWrite(file,async(ready,release)=>{
  const saving=u.saveCache(file);await ready;
  u.meta.set('s',{title:'new'});u.dirty=true;release();assert.equal(await saving,true);
  assert.equal(u.dirty,true,'new data must still be scheduled for persistence');
 });
}));
test('unload snapshot cannot be overwritten by an older asynchronous cache save',()=>fixture(async file=>{
 const u=new AgentUsage();u.meta.set('s',{title:'old'});
 await heldWrite(file,async(ready,release)=>{
  const saving=u.saveCache(file);await ready;
  u.meta.set('s',{title:'latest'});u.dirty=true;u.saveCacheSync(file);
  release();await saving;
  assert.equal(new Map(readCache(file).meta).get('s').title,'latest');
 });
}));
test('concurrent cache saves finish in order without sharing a temporary file',()=>fixture(async file=>{
 const u=new AgentUsage();u.meta.set('s',{title:'old'});
 await heldWrite(file,async(ready,release)=>{
  const first=u.saveCache(file);await ready;
  u.meta.set('s',{title:'latest'});u.dirty=true;const second=u.saveCache(file);release();
  assert.deepEqual(await Promise.all([first,second]),[true,true]);
  assert.equal(new Map(readCache(file).meta).get('s').title,'latest');
 });
}));
test('usage summary remains dirty after a failed write',()=>fixture(async file=>{
 const store=new UsageStore({});store.file=file;store.days={x:{out:1}};store.dirty=true;
 const original=fs.promises.writeFile;
 fs.promises.writeFile=async()=>{throw new Error('test IO failure')};
 try{await assert.rejects(store.save(),/test IO failure/);assert.equal(store.dirty,true)}finally{fs.promises.writeFile=original}
}));
test('concurrent summary saves preserve the newest summary and both callers complete',()=>fixture(async file=>{
 const store=new UsageStore({});store.file=file;store.days={x:{out:1}};
 await heldWrite(file,async(ready,release)=>{
  const first=store.save();await ready;
  store.days.x.out=2;store.dirty=true;const second=store.save();release();
  await Promise.all([first,second]);assert.equal(JSON.parse(fs.readFileSync(file)).days.x.out,2);
 });
}));

test('unload summary supersedes an older pending save',()=>fixture(async file=>{
 const store=new UsageStore({});store.file=file;store.days={x:{out:1}};
 await heldWrite(file,async(ready,release)=>{
  const pending=store.save();await ready;store.days.x.out=2;store.dirty=true;store.saveSync();
  release();await pending;assert.equal(JSON.parse(fs.readFileSync(file)).days.x.out,2);
 });
}));

test('queued cache writes from an unloaded instance cannot overwrite the next instance',()=>fixture(async file=>{
 const u=new AgentUsage();u.meta.set('s',{title:'old'});
 await heldWrite(file,async(ready,release)=>{
  const first=u.saveCache(file);await ready;const queued=u.saveCache(file);
  u.saveCacheSync(file);
  const next=new AgentUsage();next.meta.set('s',{title:'next instance'});next.saveCacheSync(file);
  release();await Promise.all([first,queued]);
  assert.equal(new Map(readCache(file).meta).get('s').title,'next instance');
 });
}));
test('queued summary writes cannot overwrite a new plugin instance',()=>fixture(async file=>{
 const store=new UsageStore({});store.file=file;store.days={x:{out:1}};
 await heldWrite(file,async(ready,release)=>{
  const first=store.save();await ready;const queued=store.save();store.saveSync();
  const next=new UsageStore({});next.file=file;next.days={x:{out:3}};next.saveSync();
  release();await Promise.all([first,queued]);assert.equal(JSON.parse(fs.readFileSync(file)).days.x.out,3);
 });
}));

}
