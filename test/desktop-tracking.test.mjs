import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadPluginBundle } from './helpers/load-plugin.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { AgentUsage } from '../src/tracking/readers.js';
import { resolveSqliteBinary } from '../src/infra/sqlite.js';
import { readConversation } from '../src/delegation/conversation.js';
import * as J from '../src/journal/index.js';
import { dayKey, dayKeyToday, fmtClock, AGENTS, DEFAULTS, deepMerge } from '../src/constants.js';
const quote = x => "'" + String(typeof x === 'object' ? JSON.stringify(x) : x).replaceAll("'", "''") + "'";
const now = Date.now() - 60000;
function fixture(agent) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-desktop-')), db = path.join(dir, 'main.sqlite');
  const sql = s => execFileSync(resolveSqliteBinary(), [db, s]);
  if (agent === 'opencode') {
    sql(`CREATE TABLE session_v2(id,title,directory,parent_id,model,time_created,time_updated,time_archived,time_busy,time_idle,idle_outcome);
      CREATE TABLE session_message(id,session_id,type,seq,time_created,time_updated,data);
      CREATE TABLE session_part(message_id,session_id,ordinal,type,time_created,time_updated,data);
      INSERT INTO session_v2 VALUES('ses_demo','测试','/project',NULL,NULL,${now},${now+2000},NULL,${now},${now+2000},'completed');`);
    const user = { text:'请检查代码',time:{created:now} };
    const assistant = { content:[],model:{modelID:'test-model'},tokens:{input:10,output:20,cache:{read:5,write:2}},time:{created:now+1000,completed:now+2000},finish:'stop' };
    sql(`INSERT INTO session_message VALUES('u','ses_demo','user',1,${now},${now},${quote(user)}),('a','ses_demo','assistant',2,${now+1000},${now+2000},${quote(assistant)});
      INSERT INTO session_part VALUES('a','ses_demo',0,'reasoning',${now},${now},${quote({type:'reasoning',text:'不要归档思考'})}),('a','ses_demo',1,'text',${now},${now},${quote({type:'text',text:'代码检查完成\n\n\u0060\u0060\u0060js\nconst a = 1;\n\u0060\u0060\u0060'})});`);
  } else {
    sql(`CREATE TABLE chat_sessions(session_id,title,cwd,owner_session_id,origin_session_id,model,created_at,updated_at,archived,deleted_at);
      CREATE TABLE chat_session_messages(session_id,message_id,sequence,payload_json,status,created_at,updated_at);
      INSERT INTO chat_sessions VALUES('q-demo','测试','/project',NULL,NULL,'qmodel',${now},${now+2000},0,NULL);`);
    const user = {role:'user',text:'请检查代码',timestamp:new Date(now).toISOString()};
    const assistant = {role:'assistant',text:'代码检查完成',timestamp:new Date(now).toISOString(),completedAt:new Date(now+2000).toISOString(),parts:[{type:'reasoning',text:'不要归档思考'}]};
    sql(`INSERT INTO chat_session_messages VALUES('q-demo','u',1,${quote(user)},'completed',${now},${now}),('q-demo','a',2,${quote(assistant)},'completed',${now},${now+2000});`);
  }
  const settings = deepMerge(DEFAULTS,{primaryAgents:[agent]});
  const usage = new AgentUsage({settings,cfg:settings});
  usage.desktopDatabases = () => [[db,agent]];
  usage.desktopDatabasesAsync = async () => [[db,agent]];
  usage.roots = () => [];
  for (const k of ['readCodexTitles','readCodexArchived','readAntigravityWorkspaces','readClaudeDesktop','readClaudeSideChats','applyClaudeDesktop','readCursorMeta','readBatchSessionDrivers']) usage[k] = async()=>{};
  return {dir,db,sql,usage,sid:agent==='opencode'?'ses_demo':'q-demo'};
}
for (const agent of ['opencode','qoder']) test(`${agent}: snapshot, repeat scan, update, archive, conversation and cache`,async()=>{
  const f=fixture(agent),{usage,sid,sql}=f;
  try {
    let touched=await usage.scan();
    assert.ok(touched.has(dayKey(now,usage.cfg)));
    const m=usage.meta.get(sid);
    assert.equal(m.agent,agent);assert.equal(m.turns,1);assert.equal(m.state,'wait');assert.equal(m.lastText.startsWith('代码检查完成'),true);
    assert.equal(m.rounds[0].ask,'请检查代码');assert.ok(m.rounds[0].doneAt);
    const out=agent==='opencode'?20:0;
    assert.equal(m.out,out);
    const total=usage.summary(dayKey(now,usage.cfg));assert.equal(total.prompts,1);assert.equal(total.out,out);
    await usage.scan();assert.equal(usage.summary(dayKey(now,usage.cfg)).prompts,1);
    const messages=await readConversation({jobs:{},usage},{agent,sid});
    assert.equal(messages.length,2);assert.equal(messages[0].role,'user');assert.ok(!messages[1].text.includes('不要归档思考'));
    const link=J.linkLine('',agent,'测试',sid);assert.deepEqual(J.parseLink(link),{agent,sid,title:'测试'});
    if(agent==='opencode') sql(`UPDATE session_part SET data=${quote({type:'text',text:'更新后的结论'})},time_updated=${now+3000} WHERE ordinal=1; UPDATE session_v2 SET time_updated=${now+3000},time_archived=${now+4000};`);
    else sql(`UPDATE chat_session_messages SET payload_json=${quote({role:'assistant',text:'更新后的结论',completedAt:new Date(now+3000).toISOString()})},updated_at=${now+3000} WHERE message_id='a'; UPDATE chat_sessions SET updated_at=${now+3000},archived=1;`);
    await usage.scan();assert.equal(usage.meta.get(sid).lastText,'更新后的结论');assert.equal(usage.meta.get(sid).out,out);assert.ok(usage.hidden(sid));
    if(agent==='opencode') {
      // Parts stream into WAL independently of session metadata revisions.
      sql(`UPDATE session_part SET data=${quote({type:'text',text:'只更新消息片段'})},time_updated=${now+5000} WHERE ordinal=1;`);
      await usage.scan();assert.equal(usage.meta.get(sid).lastText,'只更新消息片段');
    }
    const cache=path.join(f.dir,'cache.gz');await usage.saveCache(cache);
    const restored=new AgentUsage({settings:usage.settings,cfg:usage.cfg});await restored.loadCache(cache);
    assert.equal(restored.summary(dayKey(now,usage.cfg)).out,out);
    assert.equal((await readConversation({jobs:{},usage:restored},{agent,sid}))[1].text,agent==='opencode'?'只更新消息片段':'更新后的结论');
    if(agent==='opencode')sql('UPDATE session_v2 SET time_archived=NULL;');else sql('UPDATE chat_sessions SET archived=0;');
    await usage.scan();assert.ok(!usage.hidden(sid));
  } finally {fs.rmSync(f.dir,{recursive:true,force:true})}
});
test('disabled and scoped scans do not read desktop databases',async()=>{
 const f=fixture('qoder');try {f.usage.settings.primaryAgents=[];f.usage.settings.agents.qoder=false;await f.usage.scan();assert.equal(f.usage.files.size,0);f.usage.settings.agents.qoder=true;await f.usage.scan({agent:'claude'});assert.equal(f.usage.files.size,0);}finally{fs.rmSync(f.dir,{recursive:true,force:true})}
});
test('organize journal has the default Ctrl+Alt+L shortcut',async()=>{
 const { registerPluginCommands } = await loadPluginBundle("export { registerPluginCommands } from './src/plugin-commands.js';");
 const commands = [];
 registerPluginCommands({ addCommand(cmd) { commands.push(cmd); }, app: { workspace: {} }, settings: {} });
 assert.equal(commands[0]?.id, 'quick-capture-thought');
 const cmd = commands.find((c) => c.id === 'group-active-journal');
 assert.ok(cmd);
 assert.deepEqual(cmd.hotkeys, [{ modifiers: ['Ctrl', 'Alt'], key: 'L' }]);
 const jumpCmd = commands.find((c) => c.id === 'jump-running-project');
 assert.ok(jumpCmd);
 assert.deepEqual(jumpCmd.hotkeys, [{ modifiers: ['Ctrl', 'Alt'], key: 'J' }]);
});

test('About lists organize journal before other common operations',async()=>{
 const { register }=await import('node:module');
 register('data:text/javascript,'+encodeURIComponent(`export async function resolve(s,c,n){if(s.endsWith('.png'))return {url:'data:text/javascript,export default "";',shortCircuit:true};if(s==='obsidian')return {url:'data:text/javascript,export class App{};export class PluginSettingTab{constructor(a,p){this.app=a;this.plugin=p;}};export class Notice{};export class Modal{};export class Menu{};export class Component{};export const MarkdownRenderer=null;export function setIcon(){};',shortCircuit:true};return n(s,c);}`));
 const { AgentDeckSettingsTab }=await import('../src/ui/settings/settings.js');
 const el=(tag='div',opts={})=>{
  const node={tagName:tag.toUpperCase(),textContent:opts?.text||'',className:opts?.cls||'',children:[],classList:{add(){},toggle(){}},setAttribute(){},style:{setProperty(){}}};
  node.addClass=c=>{node.className+=` ${c}`;};
  node.createDiv=o=>{const d=el('div',o);node.children.push(d);return d;};
  node.createSpan=o=>{const s=el('span',o);node.children.push(s);return s;};
  node.createEl=(t,o)=>{const c=el(t,o);node.children.push(c);return c;};
  node.appendChild=c=>{node.children.push(c);return c;};
  return node;
 };
 const body=el('div');
 const tab=new AgentDeckSettingsTab({},{settings:{uiLanguage:'zh',updateCheck:true},manifest:{version:'0.0.0'},usage:{files:new Map(),meta:new Map(),errors:[]}});
 tab.renderAbout(body);
 const cards=body.children;
 const guide=cards.find(c=>c.children.some(ch=>ch.children?.some(g=>g.textContent==='常用操作')));
 const titles=guide.children.filter(c=>c.className.includes('ad-about-guide')).map(c=>c.children[0].textContent);
 assert.equal(titles[0],'整理日志版面');
 assert.ok(titles.length>=5);
});

test('OpenCode legacy desktop schema preserves text, tokens and completion',async()=>{
 const f=fixture('opencode');try {
   f.sql(`DROP TABLE session_v2; DROP TABLE session_message; DROP TABLE session_part;
     CREATE TABLE session(id,title,directory,parent_id,time_created,time_updated,time_archived);
     CREATE TABLE message(id,session_id,time_created,time_updated,data);
     CREATE TABLE part(id,message_id,session_id,time_created,time_updated,data);
     INSERT INTO session VALUES('ses_old','旧版','/project',NULL,${now},${now+1000},NULL);
     INSERT INTO message VALUES('u','ses_old',${now},${now},${quote({role:'user',time:{created:now}})}),('a','ses_old',${now+1000},${now+1000},${quote({role:'assistant',time:{created:now+1000,completed:now+2000},tokens:{input:3,output:7}})});
     INSERT INTO part VALUES('p1','u','ses_old',${now},${now},${quote({type:'text',text:'旧版问题'})}),('p2','a','ses_old',${now},${now},${quote({type:'text',text:'旧版回复'})});`);
   await f.usage.scan();assert.equal(f.usage.meta.get('ses_old').lastText,'旧版回复');assert.equal(f.usage.meta.get('ses_old').out,7);
 }finally{fs.rmSync(f.dir,{recursive:true,force:true})}
});

test('primary changes recover old history and preserve it on later non-primary updates',async()=>{
 const f=fixture('qoder');try {
   const old=now-3*86400000;
   f.sql(`UPDATE chat_sessions SET created_at=${old},updated_at=${now}; UPDATE chat_session_messages SET created_at=${old},updated_at=${now},payload_json=replace(payload_json,${quote(new Date(now).toISOString())},${quote(new Date(old).toISOString())});`);
   f.usage.settings.primaryAgents=[];
   await f.usage.scan();assert.equal(f.usage.meta.size,0);
   f.usage.settings.primaryAgents=['qoder'];
   await f.usage.scan();assert.equal(f.usage.meta.get(f.sid).turns,1);
   f.usage.settings.primaryAgents=[];
   await f.usage.scan();assert.equal(f.usage.meta.get(f.sid).turns,1);assert.deepEqual(f.usage.errors,[]);
 }finally{fs.rmSync(f.dir,{recursive:true,force:true})}
});

test('manual binding persists the note path and task identity used by conversation archive links',async()=>{
 const { bindSessionAt, MarkdownView } = await loadPluginBundle("export { bindSessionAt } from './src/notes/delegation.js'; export { MarkdownView } from 'obsidian';");
 const view=new MarkdownView();
 const cm={state:{doc:{toString:()=>'- TODO 手动绑定验收\n'}}};
 view.file={path:'Agent Deck/Tests/binding.md'};view.editor={cm,transaction(){}};
 let bound=false;
 const plugin={settings:{},app:{workspace:{iterateAllLeaves(fn){fn({view})}}},usage:{meta:new Map(),summary:()=>null},liveSessions:()=>[],
   markBound(sid,blockId,key){const b=this.settings.taskBindings[sid];assert.equal(b.path,view.file.path);assert.equal(b.sid,sid);assert.equal(b.agent,'opencode');assert.equal(b.blockId,blockId);assert.equal(b.key,key);bound=true},
   notice(){},refreshUI(){},journalSync:{run:async()=>{}}};
 await bindSessionAt(plugin,cm,0,{agent:'opencode',sid:'ses_binding_test',title:'验收'});
 assert.ok(bound);
});

test('manual drop uses the same project-prefixed auto title and never nests a duplicate session task',async()=>{
 const { bindSessionAt, MarkdownView } = await loadPluginBundle("export { bindSessionAt } from './src/notes/delegation.js'; export { MarkdownView } from 'obsidian';");
 const sid='f1231fbc-e62b-4d35-8698-e8af2b88d4d1';
 const plugin={settings:{recordRules:{boldTitle:true,projectPrefix:true,projectWikiLink:true,showTimeRange:false,titleMax:22}},
   app:{workspace:{iterateAllLeaves(fn){fn({view})}}},usage:{meta:new Map([[sid,{cwd:"/work/example-project",title:'核对任务看板',agent:'codex',state:'run'}]]),summary:()=>null},liveSessions:()=>[],
   taskBlockId:async()=> 'codex-test',markBound(){},notice(){},refreshUI(){},journalSync:{run:async()=>{}}};
 let note='\n';const view=new MarkdownView();view.file={path:'日记/2026-12-10.md'};
 const cm={state:{doc:{toString:()=>note}}};
 view.editor={cm,transaction({changes:[change]}){
   const lines=note.split('\n');const offset=p=>lines.slice(0,p.line).reduce((n,line)=>n+line.length+1,0)+p.ch;
   note=note.slice(0,offset(change.from))+change.text+note.slice(offset(change.to));
 }};
 await bindSessionAt(plugin,cm,0,{agent:'codex',sid,title:'核对任务看板'});
 assert.match(note,/^- DOING 🤖 \*\*\[\[example-project\]\] -> 核对任务看板\*\* \^codex-test/m);
 assert.equal(note.split('\n').filter(line=>line.includes('🤖')).length,1);

 note='- DOING 🤖 **核对任务看板** ^codex-test\n\t- 🔗 [Codex：核对任务看板](codex://threads/'+sid+')\n';
 await bindSessionAt(plugin,cm,1,{agent:'codex',sid,title:'核对任务看板'});
 assert.equal(note.split('\n').filter(line=>line.includes('🤖')).length,1,'same session should bind in place, not create a nested copy');
 assert.match(note,/^- DOING 🤖 \*\*\[\[example-project\]\] -> 核对任务看板\*\* \^codex-test/m);
 assert.equal(note.split(`codex://threads/${sid}`).length-1,1,'existing session link must not be duplicated');

 note='- DOING 🤖 **核对任务看板** ^different-task\n';
 plugin.taskBlockId=async()=> 'codex-new';
 await bindSessionAt(plugin,cm,0,{agent:'codex',sid,title:'核对任务看板'});
 assert.match(note,/^- DOING 🤖 \*\*核对任务看板\*\* \^different-task/m);
 assert.match(note,/^\s+- DOING .*example-project.*\^codex-new/m);

});

function claudeFixture(t, { hideArchived = true } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-claude-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const projects = path.join(dir, 'projects');
  const desktop = path.join(dir, 'desktop');
  fs.mkdirSync(projects);
  fs.mkdirSync(desktop);
  const sid = '3f24e619-d646-494c-8736-bbc021ab1234';
  const log = path.join(projects, `${sid}.jsonl`);
  const archive = (isArchived, lastActivityAt = now) => fs.writeFileSync(path.join(desktop, 'local_session.json'), JSON.stringify({
    cliSessionId: sid, sessionId: 'local_session', title: 'Claude regression', lastActivityAt, isArchived,
  }));
  const append = (at, type, message) => fs.appendFileSync(log, JSON.stringify({
    sessionId: sid, uuid: `event-${at}`, entrypoint: 'sdk', cwd: dir, timestamp: new Date(at).toISOString(), type, message,
  }) + '\n');
  const settings = deepMerge(DEFAULTS, { primaryAgents: ['claude'], hideArchived });
  const open = () => {
    const usage = new AgentUsage({ settings, cfg: settings });
    usage.roots = () => [[projects, 'claude']];
    usage.deskRoots = () => [desktop];
    for (const key of ['readCodexTitles', 'readCodexArchived', 'readDesktopDatabases', 'readAntigravityWorkspaces', 'readClaudeSideChats', 'readCursorMeta', 'readBatchSessionDrivers']) usage[key] = async () => {};
    return usage;
  };
  return { dir, sid, log, usage: open(), open, append, archive };
}

const pendingClaudeTool = { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'Bash', input: { command: 'true' } }] };

test('Claude JSONL interrupt marker stops a fresh run without adding a prompt or a completed turn', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const { usage, sid, append } = claudeFixture(t);
  append(now - 3000, 'user', { content: 'Check this file' });
  append(now - 2000, 'assistant', pendingClaudeTool);
  await usage.scan();
  assert.equal(usage.sessions()[0].state, 'run');
  append(now - 1000, 'user', { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] });
  await usage.scan();
  assert.equal(usage.sessions()[0].state, 'wait');
  assert.equal(usage.liveSessions()[0].state, 'wait');
  assert.equal(usage.sessions()[0].step, '');
  assert.equal(usage.meta.get(sid).rounds.length, 1);
  assert.ok(!usage.meta.get(sid).rounds[0].doneAt);
  assert.equal(usage.summary(dayKey(now, usage.cfg)).prompts, 1);
});

test('Claude silent user and tool tails age out while a fresh tool result or new turn is still active', async (t) => {
  let clock = now;
  t.mock.method(Date, 'now', () => clock);
  const { usage, sid, append, archive } = claudeFixture(t);
  const before = now - 19 * 60000;
  append(before, 'user', { content: 'Check this file' });
  await usage.scan();
  assert.equal(usage.sessions()[0].state, 'run');
  clock += 2 * 60000;
  assert.equal(usage.sessions()[0].state, 'quiet');
  append(before + 1000, 'assistant', pendingClaudeTool);
  await usage.scan();
  assert.equal(usage.sessions()[0].state, 'quiet');
  assert.equal(usage.liveSessions()[0].step, '');
  assert.equal(usage.meta.get(sid).state, 'run');
  append(clock - 2000, 'user', { content: [{ type: 'tool_result', tool_use_id: 'tool', content: 'Scan in progress' }] });
  await usage.scan();
  assert.equal(usage.sessions()[0].state, 'run');
  assert.equal(usage.liveSessions()[0].state, 'run');
  append(clock - 1000, 'user', { content: 'Continue checking the file' });
  await usage.scan();
  assert.equal(usage.sessions()[0].state, 'run');
  assert.equal(usage.liveSessions()[0].state, 'run');
  clock += 21 * 60000;
  archive(false, clock - 1000);
  await usage.scan();
  assert.equal(usage.sessions()[0].state, 'run');
  assert.equal(usage.liveSessions()[0].state, 'run');
});

test('Claude desktop archive hides even a fresh run and unarchiving restores tracking', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const { usage, sid, append, archive } = claudeFixture(t);
  append(now - 5000, 'user', { content: 'Check this file' });
  archive(true);
  await usage.scan();
  assert.equal(usage.isArchived(sid), true);
  assert.deepEqual(usage.sessions(), []);
  assert.deepEqual(usage.liveSessions(), []);
  usage.settings.hideArchived = false;
  assert.equal(usage.sessions()[0].state, 'done');
  assert.equal(usage.liveSessions()[0].state, 'done');
  usage.settings.hideArchived = true;
  archive(false);
  await usage.scan();
  assert.equal(usage.isArchived(sid), false);
  assert.equal(usage.sessions()[0].state, 'run');
});

test('Claude deleted JSONL stops showing as running even with a fresh cache, preserving previous usage', async (t) => {
  t.mock.method(Date, 'now', () => now);
  const { dir, usage, sid, log, append, open } = claudeFixture(t);
  append(now - 5000, 'user', { content: 'Check this file' });
  append(now - 4000, 'assistant', { ...pendingClaudeTool, id: 'call', usage: { input_tokens: 11, output_tokens: 7 } });
  await usage.scan();
  assert.equal(usage.liveSessions()[0].state, 'run');
  const cache = path.join(dir, 'parse-cache.gz');
  await usage.saveCache(cache);
  const transcript = fs.readFileSync(log);
  fs.unlinkSync(log);
  for (const reader of [usage, open()]) {
    if (reader !== usage) assert.equal(await reader.loadCache(cache), true);
    await reader.scan();
    assert.deepEqual(reader.liveSessions(), []);
    assert.equal(reader.sessions()[0].state, 'quiet');
    assert.equal(reader.sessions()[0].tokens, 18);
    assert.equal(reader.isArchived(sid), false);
    assert.equal(reader.summary(dayKey(now, reader.cfg)).out, 7);
  }
  fs.writeFileSync(log, transcript);
  append(now - 1000, 'user', { content: 'Continue checking the file' });
  await usage.scan();
  assert.equal(usage.liveSessions()[0].state, 'run');
  assert.equal(usage.sessions()[0].tokens, 18);
});
