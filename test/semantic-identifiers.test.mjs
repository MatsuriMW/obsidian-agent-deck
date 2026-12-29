// Consolidated test suite: semantic-identifiers.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from semantic-identifiers.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const J = await import('../src/journal/index.js');
const { adBlockIdRanges } = await import('../src/journal/ai-records.js');
const { planJournal, renderJournal } = await import('../src/journal/organize.js');
const sid='11111111-2222-4333-8444-555555555555';
test('semantic IDs include agent, short task name and a collision-resistant suffix',()=>{
 const id=J.makeBlockId(sid,'antigravity','journal-cleanup');
 assert.match(id,/^agy-journal-cleanup-[a-z0-9]{10}$/);
 assert.equal(id,J.makeBlockId(sid,'antigravity','journal-cleanup'));
 assert.notEqual(id,J.makeBlockId('different-session','antigravity','journal-cleanup'));
});
test('semantic and legacy IDs share tracking, hiding and DONE cleanup without changing user IDs',()=>{
 const id=J.makeBlockId(sid,'qoder','journal-cleanup');
 assert.ok(J.isDeckBlockId(id));
 const note=`- DOING 🤖 整理日志 ^${id}\n  - 💬 结论`;
 assert.equal(adBlockIdRanges(note).length,1);
 assert.equal(planJournal(note).active.length,1);
 assert.ok(!renderJournal(planJournal(note.replace('DOING','DONE'))).includes('^'+id));
 for(const old of ['ad-old','qoder-0123456789','agy-0123456789'])assert.ok(J.isDeckBlockId(old));
 assert.equal(J.isDeckBlockId('qoder-my-personal-note'),false);
 const legacy=J.syncSessionEntry('- DOING 🤖 原任务 ^ad-legacy',{sid,agent:'qoder',slug:'new-task',blockId:'ad-legacy',rounds:[{n:1,said:'结论'}]});
 assert.equal(legacy.blockId,'ad-legacy');
});
test('Chinese names use the configured naming model once and remain stable across renames and concurrent calls',async()=>{
 const {semanticTaskId}=await import('../src/delegation/task-id.js');
 const plugin={settings:{autoLogProvider:'codex'}};let calls=0;
 const model=async(prompt,settings)=>{calls++;assert.equal(settings,plugin.settings);assert.ok(prompt.includes('整理日志'));return '{"slug":"journal-cleanup"}'};
 const [one,two]=await Promise.all([semanticTaskId(plugin,sid,'antigravity','整理日志',model),semanticTaskId(plugin,sid,'antigravity','整理日志',model)]);
 assert.equal(one,two);assert.match(one,/^agy-journal-cleanup-/);assert.equal(calls,1);
 assert.equal(await semanticTaskId(plugin,sid,'antigravity','修改后的任务标题',model),one);assert.equal(calls,1);
});
test('short English labels need no model call; failed or invalid translations preserve delegation with stable legacy IDs',async()=>{
 const {semanticTaskId}=await import('../src/delegation/task-id.js');
 const plugin={settings:{}};
 const id=await semanticTaskId(plugin,'english','codex','Journal cleanup',()=>assert.fail('already a short English label'));
 assert.match(id,/^codex-journal-cleanup-/);
 let calls=0;
 const failure=async()=>{calls++;throw Error('offline')};
 const one=await semanticTaskId(plugin,'offline','qoder','整理日志',failure);
 assert.equal(one,J.makeBlockId('offline','qoder'));
 assert.equal(await semanticTaskId(plugin,'offline','qoder','新标题',failure),one);assert.equal(calls,1);
 for(const value of ['{"slug":"这是中文"}','{"slug":"one-two-three"}','{"slug":"../../secret"}']){
  const p={settings:{}};
  assert.equal(await semanticTaskId(p,sid,'qoder','整理日志',async()=>value),J.makeBlockId(sid,'qoder'));
 }
});
test('delegation writes the prepared semantic ID against fresh note contents and preserves existing IDs',async()=>{
 const {Delegator}=await import('../src/delegation/delegation.js');
 const {DEFAULTS,deepMerge}=await import('../src/constants.js');
 let note='- TODO 整理日志';let names=0;
 const expected=J.makeBlockId(sid,'qoder','journal-cleanup');
 const p={settings:deepMerge(DEFAULTS,{}),jobs:{},readNote:async()=>note,writeNote:async(path,text)=>{note=text},saveSettings(){},refreshUI(){},notice(){},
  taskBlockId:async()=>{names++;note+='\n  - 用户刚输入的补充';return expected}};
 const d=new Delegator(p);
 const job={agent:'qoder',name:'整理日志',path:'test.md',lineText:'- TODO 整理日志'};
 await d.writeLink(job,sid);
 assert.equal(job.blockId,expected);assert.ok(note.includes('用户刚输入的补充'));
 await d.writeLink(job,'another-session');assert.equal(job.blockId,expected);assert.equal(names,1);
 assert.ok(note.includes(sid)&&note.includes('another-session'));
});
test('manual binding waits for naming, relocates the task after edits and preserves the new text',async()=>{
 const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');
 const { bindSessionAt, MarkdownView } = await loadPluginBundle("export { bindSessionAt } from './src/notes/delegation.js'; export { MarkdownView } from 'obsidian';");
 let note='- TODO 整理日志';const cm={state:{doc:{toString:()=>note}}};
 const view=new MarkdownView();view.file={path:'test.md'};view.editor={cm,transaction({changes:[change]}){
  const lines=note.split('\n');const offset=p=>lines.slice(0,p.line).reduce((n,line)=>n+line.length+1,0)+p.ch;
  note=note.slice(0,offset(change.from))+change.text+note.slice(offset(change.to));
 }};
 const id=J.makeBlockId(sid,'antigravity','journal-cleanup');
 const p={settings:{},app:{workspace:{iterateAllLeaves(fn){fn({view})}}},usage:{meta:new Map(),summary:()=>null},liveSessions:()=>[],
  taskBlockId:async()=>{note='- 用户新增笔记\n'+note;return id},markBound(){},notice(){},refreshUI(){},journalSync:{run:async()=>{}}};
 await bindSessionAt(p,cm,0,{agent:'antigravity',sid,title:'整理日志'});
 assert.ok(note.startsWith('- 用户新增笔记\n'));assert.ok(note.includes('^'+id));assert.equal(p.settings.taskBindings[sid].blockId,id);
});
test('scan writeback prepares a semantic ID before saving the first result',async()=>{
 const {register}=await import('node:module');


 const {JournalSync}=await import('../src/journal/sync.js');
 const text='- DOING 🤖 整理日志\n'+J.linkLine('  ','qoder','整理日志',sid);
 const id=J.makeBlockId(sid,'qoder','journal-cleanup');let calls=0;
 const p={settings:{roundPolish:false},usage:{archived:new Set(),meta:new Map([[sid,{agent:'qoder',state:'wait',lastText:'完成整理',rounds:[{n:1,said:'完成整理'}]}]])},taskBlockId:async()=>{calls++;return id}};
 const sync=new JournalSync(p);sync.queueRefineTurn=()=>{};sync.queueMerge=()=>{};
 const ids=await sync.prepareTaskIds(text);const output=sync.results(text,ids);
  assert.ok(output.includes('^'+id));assert.ok(output.includes('完成整理'));assert.equal(calls,1);
  await sync.prepareTaskIds(output);await sync.prepareTaskIds(output.replace('DOING','DONE'));assert.equal(calls,1);
});

test('块号里的人读提示：英文标题给语义词，中文标题给日期', () => {
  assert.equal(J.readableSlug('journal cleanup'), 'journal-cleanup');
  assert.equal(J.normalizeTaskSlug('重构看板'), '', '中文无法直接做 slug');
  assert.match(J.readableSlug('重构看板', Date.parse('2026-11-18T12:00:00Z')), /^d\d{4}$/);
  assert.equal(J.readableSlug('重构看板', Date.parse('2026-11-18T12:00:00+08:00')), 'd1118');
});

test('生成的块号仍能被识别为内部块号（会被隐藏和剥除），但前缀可读', () => {
  const zh = J.makeBlockId('', 'ad', J.readableSlug('重构看板'));
  const en = J.makeBlockId('', 'ad', J.readableSlug('journal cleanup'));
  assert.match(zh, /^ad-d\d{4}-[a-z0-9]{10}$/);
  assert.match(en, /^ad-journal-cleanup-[a-z0-9]{10}$/);
  assert.ok(J.isDeckBlockId(zh) && J.isDeckBlockId(en), '仍然是内部标识，注入时会被剥掉');
  assert.notEqual(zh, J.makeBlockId('', 'ad', J.readableSlug('重构看板')), '唯一性不变');
});

}

// --- merged from completed-identifiers.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');

const J=await import('../src/journal/index.js');
const {planJournal,renderJournal}=await import('../src/journal/organize.js');
const {mergeArchive}=await import('../src/journal/archive.js');
const {JournalSync}=await import('../src/journal/sync.js');
const {applyStatusChoice}=await import('../src/ui/keyword/task-status.js');
const {adBlockIdRanges}=await import('../src/journal/ai-records.js');
const sid='11111111-2222-4333-8444-555555555555';
const link=J.linkLine('  ','qoder','测试',sid);
const done=`- DONE 🤖 测试 ^${sid}\n${link}\n  - 💬 结果 <!-- ad-turn:${sid}:1 -->\n  - ⏱ 09:00–09:01 <!-- ad-clock:abc -->\n  - 手写备注 ^my-note\n  - 示例 \`<!-- ad-turn:${sid}:1 -->\`\n  - DOING 🤖 后续任务 ^ad-active\n    - 💬 活跃记录 <!-- ad-turn:other:1 -->\n  - 代码\n    ~~~md\n    - DONE 🤖 示例 ^ad-example\n    - 💬 示例 <!-- ad-turn:example:1 -->\n    ~~~`;
test('organize cleans finished AI identifiers and preserves links, notes, code, active children and handwritten tasks',()=>{
 const input=done+'\n- DONE 手写任务 ^personal\n  - 手写内容\n- DOING 🤖 活跃任务 ^ad-running';
 const output=renderJournal(planJournal(input));
 assert.ok(!output.includes('^'+sid));assert.ok(!output.includes(`结果 <!-- ad-turn:`));assert.ok(!output.includes('ad-clock:abc'));
 for(const text of [link,'手写备注 ^my-note',`示例 \`<!-- ad-turn:${sid}:1 -->\``,'^ad-active','活跃记录 <!-- ad-turn:other:1 -->','^ad-example','示例 <!-- ad-turn:example:1 -->','手写任务 ^personal','^ad-running'])assert.ok(output.includes(text),text);
 assert.equal(renderJournal(planJournal(output)),output);
});
test('new task IDs and provenance are compact, legacy rounds are recognized and sessions sharing a task stay distinct',()=>{
 const id=J.makeBlockId(sid);assert.match(id,/^ad-[a-z0-9]{10}$/);
 const options={sid,blockId:'ad-task',granularity:'round',rounds:[{n:1,said:'结果一'}]};
 let note=J.syncSessionEntry('- DOING 测试 ^ad-task',options).text;
 assert.ok(!note.includes(sid));assert.ok(note.includes(J.turnMarker(sid,1)));
 assert.equal(J.syncSessionEntry(note,options).text,note);
 const old=`- DOING 测试 ^ad-task\n  - 💬 保留旧记录 <!-- ad-turn:${sid}:1 -->`;
 assert.equal(J.syncSessionEntry(old,options).text,old);
 note=J.syncSessionEntry(note,{...options,sid:'other',rounds:[{n:1,said:'结果二'}]}).text;
 assert.ok(note.includes('结果一')&&note.includes('结果二'));
 assert.equal(J.syncSessionEntry(note,options).text,note);
});
test('each agent prefix works in binding, source hiding, organization and completion cleanup',()=>{
 for(const [agent,prefix] of Object.entries({antigravity:'agy',claude:'claude',codex:'codex',dsh:'dsh',workbuddy:'wb',opencode:'oc',qoder:'qoder'})){
  const id=J.makeBlockId(sid,agent);assert.match(id,new RegExp(`^${prefix}-[a-z0-9]{10}$`));
  const bound=J.bindInto('- TODO 测试',0,{sid,agent,title:'测试',ensureBlockId:true},{direct:true});
  assert.equal(bound.blockId,id);
  assert.equal(adBlockIdRanges(bound.text).filter(r=>bound.text.slice(r.from,r.to).includes('^'+id)).length,1);
  assert.equal(planJournal(bound.text).active.length,1);
  const done=J.cleanCompletedIdentifiers(bound.text.replace('DOING','DONE'));
  assert.ok(!done.includes('^'+id));assert.ok(J.parseLink(done.split('\n')[1]));
  const childBound=J.bindInto('- TODO 测试',0,{sid,agent,title:'测试',ensureBlockId:true});
  assert.equal(childBound.kind,'child');
  assert.equal(childBound.blockId,id);
  assert.ok(childBound.text.startsWith('- TODO 测试\n\t- DOING 🤖 '));
  const childDone=J.cleanCompletedIdentifiers(childBound.text.replace('DOING','DONE'));
  assert.ok(!childDone.includes('^'+id));assert.ok(J.parseLink(childDone.split('\n')[2]));
 }
 assert.equal(J.isDeckBlockId('codex-personal'),false,'custom IDs do not become generated IDs');
});
test('manual DONE preserves identifiers during the 10m grace period and cleans them after expiry',async()=>{
 const t0=1_700_000_000_000;
 let note=`- DOING 🤖 测试 ^ad-status\n${link}\n  - 💬 结果 <!-- ad-turn:${sid}:1 -->`;
 const p={settings:{manualTaskStates:{}},usage:{meta:new Map([[sid,{state:'run'}]]),archived:new Set()},viewForPath:()=>null,app:{vault:{getAbstractFileByPath:()=>({}),async process(f,fn){note=fn(note)}}},saveSettings:async()=>{},refreshUI(){}};
 await applyStatusChoice(p,{path:'test.md',raw:note.split('\n')[0]},'DONE',{now:t0});
 assert.ok(note.startsWith('- DONE'));
 assert.ok(note.includes('^ad-status'),'IDs kept inside 10m grace period for quick undo');
 assert.ok(note.includes('<!-- ad-turn:'));
 const during=new JournalSync(p).keywords(note,null,{now:t0+5*60*1000});
 assert.equal(during,note,'within 10m grace period, sync keeps IDs intact');
 const clean=new JournalSync(p).keywords(note,null,{now:t0+J.DONE_CLEANUP_GRACE_MS+1000});
 assert.ok(!clean.includes('^ad-'));assert.ok(!clean.includes('<!-- ad-'));assert.ok(clean.includes(link));
 assert.equal(new JournalSync(p).keywords(clean,null,{now:t0+J.DONE_CLEANUP_GRACE_MS+2000}),clean);
 assert.equal(J.syncSessionEntry(clean,{sid,blockId:'ad-status',rounds:[{n:1,said:'结果'}]}).text,clean);
});
test('desktop archive completion waits 10m grace period before cleaning IDs and supports instant unarchive reopen',()=>{
 const t0=1_700_000_000_000;
 const p={settings:{},usage:{summary:()=>({list:[]}),meta:new Map([[sid,{agent:'qoder',state:'wait'}]]),archived:new Set([sid])}};
 const sync=new JournalSync(p);
 const noteDuring=sync.keywords(`- DOING 🤖 测试 ^ad-complete\n${link}\n  - 💬 结果 <!-- ad-turn:${sid}:1 -->`,null,{now:t0});
 assert.ok(noteDuring.startsWith('- DONE'));assert.ok(noteDuring.includes(link));
 assert.ok(noteDuring.includes('^ad-complete'),'archived DONE keeps IDs during 10m grace window');
 assert.ok(noteDuring.includes('<!-- ad-turn:'));
 const noteCleaned=sync.keywords(noteDuring,null,{now:t0+J.DONE_CLEANUP_GRACE_MS+1000});
 assert.ok(!noteCleaned.includes('^ad-'));assert.ok(!noteCleaned.includes('<!-- ad-'));assert.ok(noteCleaned.includes(link));
 assert.equal(sync.keywords(noteCleaned,null,{now:t0+J.DONE_CLEANUP_GRACE_MS+2000}),noteCleaned);
});
test('archive stores clean Markdown, dedupes retries after ID removal and detects edits',()=>{
 const body=`- DONE 🤖 测试 ^ad-done\n${link}\n  - 💬 结果 <!-- ad-turn:${sid}:1 -->`;
 const one=mergeArchive('',{date:'2026-11-15',blocks:[body]});
 assert.ok(!one.includes('^ad-'));assert.ok(!one.includes('<!-- ad-'));assert.ok(one.includes(link));
 assert.equal(mergeArchive(one,{date:'2026-11-15',blocks:[body]}),one);
 assert.throws(()=>mergeArchive(one,{date:'2026-11-15',blocks:[body.replace('结果','修改后的结果')]}),/内容不同/);
});
test('clean completed shared sessions stay stable and preserve CRLF, custom IDs and user text',()=>{
 const other=J.linkLine('  ','codex','另一个会话','other-session');
 const before=`- DONE 🤖 测试 ^ad-shared\n${link}\n${other}\n  - 💬 结果一 <!-- ad-turn:${sid}:1 -->\n  - 💬 结果二 <!-- ad-turn:other-session:1 -->\n- DONE 手写 ^custom\n  - 手写记录`;
 const clean=J.cleanCompletedIdentifiers(before.replaceAll('\n','\r\n'));
 assert.ok(!/[^\r]\n/.test(clean));assert.ok(clean.includes('手写 ^custom'));assert.ok(clean.includes(other));
 let note=J.cleanCompletedIdentifiers(before);
 for(const owner of [sid,'other-session'])note=J.syncSessionEntry(note,{sid:owner,blockId:'ad-shared',rounds:[{n:1,said:'重新扫描的结果'}]}).text;
 assert.equal(note,J.cleanCompletedIdentifiers(before));
});
test('syncSessionEntry on active sibling preserves deferred DONE identifiers during grace period',()=>{
 const siblingSid='22222222-3333-4444-8555-666666666666';
 const deferredNote=`- DONE 🤖 已完成 ^ad-defer1\n${link}\n  - 💬 结果 <!-- ad-turn:${sid}:1 -->\n- DOING 🤖 兄弟任务 ^ad-sib1\n${J.linkLine('  ','codex','兄弟',siblingSid)}`;
 const kept=J.syncSessionEntry(deferredNote,{sid:siblingSid,blockId:'ad-sib1',rounds:[{n:1,said:'进行中'}],deferIds:new Set(['ad-defer1',sid])}).text;
 assert.ok(kept.includes('^ad-defer1'),'deferred sibling DONE ^id stays intact while active sibling updates');
 assert.ok(kept.includes(`<!-- ad-turn:${sid}:1 -->`),'deferred sibling DONE turn provenance stays intact');
 assert.ok(kept.includes('进行中'));
 const expired=J.syncSessionEntry(kept,{sid:siblingSid,blockId:'ad-sib1',rounds:[{n:1,said:'进行中'}]}).text;
 assert.ok(!expired.includes('^ad-defer1'),'cleared once deferIds is empty/expired');
 assert.ok(!expired.includes(`<!-- ad-turn:${sid}:1 -->`));
});

}

// --- merged from round-order.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { syncSessionEntry, makeBlockId, findTask } = await import('../src/journal/index.js');
const { aiRecordGroups, visibleRecords } = await import('../src/journal/ai-records.js');
const sid='01a1da68-9fa5-7c61-809c-cb42b8a3a43a';
const rounds=[1,2,3].map(n=>({n,at:n*100,ask:`问题${n}`,said:`结论${n}`}));
const write=(text,detail='brief')=>syncSessionEntry(text,{sid,blockId:'ad-order',granularity:'round',detail,rounds}).text;
test('recover missing early rounds and sort newest first without changing saved content',()=>{
 const old=`- DOING task ^ad-order\n\t- 手写说明\n\t- 💬 第3轮：保留这条用户编辑的结论 <!-- ad-turn:${sid}:3 -->\n\t- TODO 子任务\n\t\t- 💬 第99轮：子任务记录\n`;
 const result=write(old);
 for(const line of old.trimEnd().split('\n')) assert.ok(result.split('\n').includes(line));
 const nums=[...result.matchAll(/<!-- ad-turn:[^:]+:(\d+) -->/g)].map(m=>+m[1]);
 assert.deepEqual(nums,[3,2,1]);assert.equal(write(result),result);
});
test('detailed records keep questions and answers together in descending order',()=>{
 const text=write('- DOING task ^ad-order','detailed');
 assert.ok(text.indexOf('❓ 第3轮')<text.indexOf('- 第3轮：'));
 assert.ok(text.indexOf('- 第3轮：')<text.indexOf('❓ 第2轮'));
 assert.ok(text.indexOf('- 第2轮：')<text.indexOf('❓ 第1轮'));
});
test('latest display selects the newest conclusion in both source orders',()=>{
 const descending=write('- DOING task ^ad-order');
 for(const text of [descending,descending.split('\n').slice(0,1).concat(descending.split('\n').slice(1).reverse()).join('\n')]) {
  const lines=text.split('\n'),group=aiRecordGroups(text)[0];
  const shown=visibleRecords(group,lines,'latest1');assert.equal(shown.length,1);assert.ok(lines[shown[0]].includes('结论3'));
 }
});
test('timestamp UUIDs from different sessions cannot share the same task ID',()=>{
 const other='01a1da61-bd3d-7ce3-bb9e-162c2e928b34';
 assert.notEqual(makeBlockId(sid),makeBlockId(other));assert.equal(makeBlockId(sid),makeBlockId(sid));
});
test('explicit session links override a legacy colliding block ID',()=>{
 const other='01a1da61-bd3d-7ce3-bb9e-162c2e928b34';
 const text=`- DOING other ^ad-legacy\n\t- 🔗 [Codex](codex://threads/${other})\n- DOING task ^ad-current\n\t- 🔗 [Codex](codex://threads/${sid})`;
 assert.equal(findTask(text,'task','ad-legacy',sid).line,2);
 const result=syncSessionEntry(text,{sid,blockId:'ad-legacy',rounds:[rounds[0]],granularity:'round'}).text;
 assert.ok(result.indexOf('结论1')>result.indexOf('- DOING task'));
});

}

// --- merged from session-tree.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { treePlan, treeOrder } = await import('../src/core/session-tree.js');

const s = (sid, parentSid = "") => ({ sid, parentSid });

test("构树：子卡排在父卡后面，层级按嵌套算", () => {
  const rows = [s("a"), s("b", "a"), s("c", "b"), s("d")];
  const plan = treePlan(rows);
  assert.deepEqual(treeOrder(rows, plan).map((x) => x.sid), ["a", "b", "c", "d"], "先序：父→子→孙，再下一个根");
  assert.deepEqual([...plan.depth].sort(), [["a", 0], ["b", 1], ["c", 2], ["d", 0]].sort());
});

test("乱序输入也能把子卡挪到父卡后面，兄弟保持入参顺序", () => {
  const rows = [s("child1", "p"), s("p"), s("child2", "p"), s("other")];
  const plan = treePlan(rows);
  assert.deepEqual(treeOrder(rows, plan).map((x) => x.sid), ["p", "child1", "child2", "other"]);
});

test("孤儿：父不在列表里就留在顶层，不缩进、不丢卡", () => {
  const rows = [s("x", "已归档的父"), s("y")];
  const plan = treePlan(rows);
  assert.equal(plan.depth.get("x"), 0, "父不在列表 → 顶层");
  assert.deepEqual(treeOrder(rows, plan).map((x) => x.sid), ["x", "y"]);
});

test("环安全：A↔B 互相当父，只展开一次、深度有限、卡片都在", () => {
  const rows = [s("a", "b"), s("b", "a"), s("c")];
  const plan = treePlan(rows);
  assert.equal(treeOrder(rows, plan).length, 3, "三张卡一条不少");
  assert.equal(plan.depth.get("a"), 0, "环里第一个当根");
  assert.ok(plan.depth.get("b") <= 1, "环不展开成无限层级");
  assert.equal(plan.depth.get("c"), 0);
});

test("三节点环 + 正常父子混在一起：正常的仍按层级，环里的铺平", () => {
  const rows = [s("p"), s("k", "p"), s("x", "y"), s("y", "z"), s("z", "x")];
  const plan = treePlan(rows);
  const ordered = treeOrder(rows, plan).map((x) => x.sid);
  assert.equal(ordered.slice(0, 2).join(","), "p,k");
  assert.equal(new Set(ordered).size, 5);
  assert.equal(plan.depth.get("k"), 1);
});

test("重复 sid 与空 sid 不会把计划弄坏", () => {
  const rows = [s("a"), s("a"), s(""), s("b", "")];
  const plan = treePlan(rows);
  assert.equal(plan.order.size, 2, "只记两条有 sid 的");
  assert.equal(treeOrder(rows, plan).length, 4, "排序不丢条目");
});

}

// --- merged from external-state.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { test } = await import('node:test');
const { AGENT_LINE_RE,
  scanAgentWait,
  scanLimitQueue,
  resolveExternalState,
  parseTaskProgress,
  buildLineProgressInfo } = await import('../src/tracking/external-state.js');

test("scanAgentWait reads state files and releases entries once parent pid spawns shell-snapshot", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wait-"));
  const now = 1_700_000_100_000;
  try {
    fs.writeFileSync(
      path.join(dir, "s1.json"),
      JSON.stringify({ sid: "sid-1", pid: 4321, at: now - 10_000, tool: "Bash" }),
      "utf8",
    );
    fs.writeFileSync(
      path.join(dir, "s2.json"),
      JSON.stringify({ sid: "sid-2", pid: 9999, at: now - 5_000, tool: "Edit" }),
      "utf8",
    );
    const psText = [
      " 5001  4321 00:05 /bin/zsh -c source ~/.claude/shell-snapshots/snapshot-zsh-1.sh && npm test",
      " 5002  9999 01:00 /bin/zsh -c source ~/.claude/shell-snapshots/snapshot-zsh-2.sh && stale",
    ].join("\n");
    const first = await scanAgentWait({ dir, psText, now });
    assert.equal(first.get("sid-1")?.released, true);
    assert.equal(Boolean(first.get("sid-2")?.released), false);

    // Keeps released state even when ps snapshot process later exits.
    const second = await scanAgentWait({ dir, prev: first, psText: "", now: now + 30_000 });
    assert.equal(second.get("sid-1")?.released, true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("scanLimitQueue indexes pending queued sessions and skips running items", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-queue-"));
  const file = path.join(dir, "queue.json");
  try {
    fs.writeFileSync(
      file,
      JSON.stringify([
        { session_id: "sid-q1", reset_at: 1_700_005_000, running: false },
        { session_id: "sid-q2", reset_at: 1_700_005_000, running: true },
      ]),
      "utf8",
    );
    const queue = await scanLimitQueue({ file });
    assert.equal(queue.has("sid-q1"), true);
    assert.equal(queue.get("sid-q1")?.reset_at, 1_700_005_000);
    assert.equal(queue.has("sid-q2"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("resolveExternalState maps limit+queue to queued and active perm to needs-approval", () => {
  const now = 1_700_000_000_000;
  assert.deepEqual(
    resolveExternalState({ baseState: "limit", queue: { reset_at: 1_700_003_600 }, now }),
    { state: "queued", queueResetAt: 1_700_003_600 },
  );
  assert.deepEqual(
    resolveExternalState({ baseState: "limit", resets: now - 1000, now }),
    { state: "wait" },
  );
  assert.deepEqual(
    resolveExternalState({ baseState: "run", lastAt: now - 500, perm: { at: now, tool: "Bash" }, now }),
    { state: "needs-approval", permTool: "Bash" },
  );
  assert.deepEqual(
    resolveExternalState({ baseState: "run", lastAt: now, archived: true, perm: { at: now, tool: "Bash" }, now }),
    { state: "run" },
  );
  assert.deepEqual(
    resolveExternalState({ baseState: "error", queue: { reset_at: 1_700_003_600 }, perm: { at: now, tool: "Bash" }, now }),
    { state: "error" },
  );
});

test("parseTaskProgress parses percentage, ascii fractions, Chinese fractions, and half", () => {
  assert.equal(parseTaskProgress("- DOING 整理脚本 40%"), 0.4);
  assert.equal(parseTaskProgress("- DOING 迁移模块 2/5"), 0.4);
  assert.equal(parseTaskProgress("- DOING 完成三分之二了"), 2 / 3);
  assert.equal(parseTaskProgress("- DOING 做了一半"), 0.5);
  assert.equal(parseTaskProgress("- DOING 没有进度数字 150%"), null);
});

test("buildLineProgressInfo produces bar, running bounce, external approval/queued, and subagent rows", () => {
  const now = 1_700_000_000_000;
  const subMap = new Map([
    ["a7de3cf8", { id: "a7de3cf8", desc: "Inspect CSS", type: "Explore", bg: false, at: now - 10_000, state: "run", step: "Read styles.css", tok: new Map([["m", 250_000]]) }],
  ]);
  const plugin = {
    settings: { dayCutoff: 8 },
    usage: {
      hidden: () => false,
      meta: new Map([["sid-parent", { sid: "sid-parent", state: "run", agent: "claude" }]]),
      subs: new Map([["sid-parent", subMap]]),
      subsOf: () => [],
    },
    applyExternalState: (s) => s,
  };

  const lines = [
    "- DOING 🤖 10:00-10:30 修复导出 ^b1",
    "- DOING **10:35** 查 CSS",
    "  - 🔗 子代理 `a7de3cf8`",
  ];

  const barInfo = buildLineProgressInfo(plugin, lines[0], lines, 0, {
    sid: "sid-1",
    agent: "claude",
    state: "run",
    lastAt: now - 10_000,
    todo: { done: 2, total: 5, cur: "跑单测" },
    turns: 3,
    tokens: 1_250_000,
  }, null, now);
  assert.equal(barInfo.mode, "bar");
  assert.equal(barInfo.pct, 0.4);
  assert.equal(barInfo.tok, 1_250_000);
  assert.match(barInfo.tail, /2\/5 步/);
  assert.match(barInfo.tail, /第 3 轮/);

  const approvalInfo = buildLineProgressInfo(plugin, lines[0], lines, 0, {
    sid: "sid-2",
    agent: "codex",
    state: "needs-approval",
    permTool: "Bash",
    lastAt: now - 5_000,
  }, null, now);
  assert.equal(approvalInfo.mode, "wait");
  assert.match(approvalInfo.tail, /等你允许 · Bash/);

  const queuedInfo = buildLineProgressInfo(plugin, lines[0], lines, 0, {
    sid: "sid-3",
    agent: "claude",
    state: "queued",
    queueResetAt: Math.floor((now + 3600_000) / 1000),
    lastAt: now - 5_000,
  }, null, now);
  assert.equal(queuedInfo.mode, "wait");
  assert.match(queuedInfo.tail, /⏳ 排队续跑/);

  const subInfo = buildLineProgressInfo(plugin, lines[1], lines, 1, null, null, now);
  assert.equal(subInfo.mode, "run");
  assert.equal(subInfo.sid, "sid-parent");
  assert.equal(subInfo.tok, 250_000);
  assert.match(subInfo.tail, /子代理.*在跑/);

  assert.equal(AGENT_LINE_RE.test("- doing 整理脚本 40%"), true);
  assert.equal(AGENT_LINE_RE.test("- Doing 整理脚本 40%"), false);
  const lowerBar = buildLineProgressInfo(plugin, "- doing 整理脚本 40%", ["- doing 整理脚本 40%"], 0, {
    sid: "sid-lower",
    agent: "claude",
    state: "run",
    lastAt: now - 10_000,
    tokens: 50_000,
  }, null, now);
  assert.equal(lowerBar.mode, "bar");
  assert.equal(lowerBar.pct, 0.4);
});

}
