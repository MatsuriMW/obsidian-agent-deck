import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { isCodexDesktop } from '../src/delegation.js';
import { CodexDesktopRunner, codexDesktopBinary } from '../src/adapters/codex-desktop.js';
import { writeMockNodeBin, rmDirSafe } from './helpers/mock-cli.mjs';
assert.equal(isCodexDesktop('agent_deck'),true);
assert.equal(isCodexDesktop('codex_cli_rs'),false);
assert.ok(typeof codexDesktopBinary('') === 'string' && codexDesktopBinary('').length > 0);
{
 const job={sessionId:'multi'};
 const runner=new CodexDesktopRunner({},job,()=>{});
 const message=(id,text)=>runner.receive({method:'item/completed',params:{threadId:'multi',item:{id,type:'agentMessage',text}}});
 message('progress','先完成了第一步');message('final','完整结果与尚未完成的事项');message('final','完整结果与尚未完成的事项（更新）');
 assert.equal(job.result,'先完成了第一步\n\n完整结果与尚未完成的事项（更新）');
}
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-desktop-'));
const events=path.join(dir,'events.jsonl'), modeFile=path.join(dir,'mode.txt');
const bin=writeMockNodeBin(dir,'codex',`const fs=require('fs'),rl=require('readline').createInterface({input:process.stdin});
const mode=()=>{try{return fs.readFileSync(${JSON.stringify(modeFile)},'utf8').trim()}catch{return 'existing'}};
let nameCalls=0;
rl.on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(events)},line+'\\n');if(m.id==null)return;let result={};
if(m.method==='project/list'){
  if(mode()==='unsupported'){process.stdout.write(JSON.stringify({id:m.id,error:{code:-32601,message:'Method not found'}})+'\\n');return}
  result={data:mode()==='create'?[]:[{id:'proj-existing',name:'桌面测试',roots:[{path:${JSON.stringify(dir)}}]}],nextCursor:null};
}
if(m.method==='project/create')result={project:{id:'proj-new',name:m.params.name,roots:m.params.roots}};
if(m.method==='thread/start'){if(m.params.model==='bad-model'){process.stdout.write(JSON.stringify({id:m.id,error:{message:'model unavailable'}})+'\\n');return}result={thread:{id:'desktop-session',projectId:m.params.projectId},model:m.params.model||'gpt-6.2-sol'}}
if(m.method==='thread/resume'){result={thread:{id:m.params.threadId},model:m.params.model||'gpt-6.2-sol'}}
if(m.method==='turn/start'){if(m.params.input[0].text==='turn-fail'){process.stdout.write(JSON.stringify({id:m.id,error:{message:'turn rejected'}})+'\\n');return}result={turn:{id:'turn-1'}}}
if(m.method==='thread/name/set'){
  nameCalls++;
  if(mode()==='name-race'&&nameCalls===1){process.stdout.write(JSON.stringify({id:m.id,error:{code:-32603,message:'failed to set thread name: rollout at /tmp/mock.jsonl is empty'}})+'\\n');return}
}
process.stdout.write(JSON.stringify({id:m.id,result})+'\\n');
if(m.method==='turn/start'){
  if(m.params.input[0].text==='wait')return;
  if(m.params.input[0].text==='approval'){process.stdout.write(JSON.stringify({id:999,method:'item/commandExecution/requestApproval',params:{threadId:m.params.threadId}})+'\\n');return;}
  if(mode()==='name-race')process.stdout.write(JSON.stringify({method:'turn/started',params:{threadId:m.params.threadId,turn:{id:'turn-1'}}})+'\\n');
  setTimeout(()=>{process.stdout.write(JSON.stringify({method:'item/completed',params:{threadId:m.params.threadId,item:{type:'agentMessage',text:'DESKTOP_OK'}}})+'\\n');process.stdout.write(JSON.stringify({method:'turn/completed',params:{threadId:m.params.threadId,turn:{id:'turn-1',status:'completed'}}})+'\\n')},20);
}
});`);
const all=()=>fs.existsSync(events)?fs.readFileSync(events,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
const count=(method)=>all().filter(x=>x.method===method).length;
function fixture({model='gpt-6.1-sol',mode='existing',cwd=dir,project='',codex={}}={}){
 fs.writeFileSync(modeFile,mode);
 const job={model,effort:'high',cwd,name:'桌面测试',project};let opened=0;let finish;
 const ended=new Promise(r=>finish=r);
 const d={settings:{delegate:{codex:{path:bin,sandbox:'read-only',...codex}}},saveJobs(){},refreshUI(){},onSession(j,id){j.sessionId=id},onDone(){finish()},onError(){finish()}};
 const runner=new CodexDesktopRunner(d,job,()=>{opened++});
 return {job,runner,ended,opened:()=>opened};
}
try{
 const f=fixture();await f.runner.start({prompt:'只回复 DESKTOP_OK'});await f.ended;
 assert.equal(f.job.state,'done');assert.equal(f.job.result,'DESKTOP_OK');assert.equal(f.opened(),1);
 const requests=all();
 assert.deepEqual(requests.find(x=>x.method==='thread/start').params,{model:'gpt-6.1-sol',cwd:dir,ephemeral:false,sandbox:'read-only',approvalPolicy:'on-request',projectId:'proj-existing',config:{model_reasoning_effort:'high'}});
 const firstNameCall=requests.find(x=>x.method==='thread/name/set');
 assert.deepEqual(firstNameCall?.params,{threadId:'desktop-session',name:'桌面测试'});

 // Empty-rollout failure on early turn/started retry still sets clean thread name before handoff.
 const raceNameBefore=count('thread/name/set');
 const nameRace=fixture({mode:'name-race'});
 await nameRace.runner.start({prompt:'只回复 DESKTOP_OK'});await nameRace.ended;
 assert.equal(nameRace.job.state,'done');assert.equal(nameRace.opened(),1);
 assert.equal(count('thread/name/set'),raceNameBefore+2,'retries thread/name/set after initial empty rollout error');
 // Verify CodexDesktopRunner passes expanded PATH via cleanEnv even when process PATH is minimal.
 const origPath=process.env.PATH;
 process.env.PATH='/usr/bin:/bin';
 try{
  const gui=fixture();await gui.runner.start({prompt:'只回复 DESKTOP_OK'});await gui.ended;
  assert.equal(gui.job.state,'done');
 }finally{process.env.PATH=origPath;}
 const turn=requests.find(x=>x.method==='turn/start').params;
 assert.equal(turn.model,'gpt-6.1-sol');assert.equal(turn.effort,'high');assert.equal(turn.input[0].text,'只回复 DESKTOP_OK');

 // No project owns the folder: create one and pass its id to thread/start.
 const created=fixture({mode:'create',project:'Agent Deck'});
 const createBefore=count('project/create');
 await created.runner.start({prompt:'x'});await created.ended;
 assert.equal(count('project/create'),createBefore+1);
 const createCall=all().filter(x=>x.method==='project/create').pop();
 assert.equal(createCall.params.name,'Agent Deck');
 assert.equal(createCall.params.roots[0].path,dir);
 const createdStart=all().filter(x=>x.method==='thread/start').pop();
 assert.equal(createdStart.params.projectId,'proj-new');

 // Experimental project API missing: dispatch still works, just ungrouped.
 const unsupported=fixture({mode:'unsupported'});
 await unsupported.runner.start({prompt:'x'});await unsupported.ended;
 assert.equal(unsupported.job.state,'done');
 assert.equal(unsupported.job.result,'DESKTOP_OK');
 assert.equal(all().filter(x=>x.method==='thread/start').pop().params.projectId,undefined);

 // Project grouping switched off: never calls project/list.
 const off=fixture({codex:{project:false}});
 const listBefore=count('project/list');
 await off.runner.start({prompt:'x'});await off.ended;
 assert.equal(count('project/list'),listBefore);
 assert.equal(all().filter(x=>x.method==='thread/start').pop().params.projectId,undefined);

 // Scratch cwd (a Codex temp folder) is not a project.
 const scratch=path.join(dir,'a');
 fs.mkdirSync(scratch,{recursive:true});
 const scratchFix=fixture({cwd:scratch});
 const scratchListBefore=count('project/list');
 await scratchFix.runner.start({prompt:'x'});await scratchFix.ended;
 assert.equal(count('project/list'),scratchListBefore);
 assert.equal(all().filter(x=>x.method==='thread/start').pop().params.projectId,undefined);

 const bad=fixture({model:'bad-model'});await bad.runner.start({prompt:'x'});await bad.ended;assert.equal(bad.job.state,'error');assert.match(bad.job.error,/model unavailable/);assert.equal(bad.opened(),0);
 const approvalBefore=count('thread/name/set');
 const approval=fixture();await approval.runner.start({prompt:'approval'});await approval.ended;assert.equal(approval.job.state,'error');assert.match(approval.job.error,/审批/);assert.equal(approval.opened(),1);
 assert.equal(count('thread/name/set'),approvalBefore+1,'approval handoff still names thread before Desktop opens');
 const cancelBefore=count('thread/name/set');
 const cancel=fixture();await cancel.runner.start({prompt:'wait'});await cancel.runner.cancel();assert.equal(cancel.job.state,'cancelled');assert.equal(cancel.opened(),0);
 assert.equal(count('thread/name/set'),cancelBefore,'cancelled run skips thread/name/set');
 const missing=fixture();missing.runner.d.settings.delegate.codex.path=path.join(dir,'missing');await missing.runner.start({prompt:'x'});await missing.ended;assert.equal(missing.job.state,'error');assert.match(missing.job.error,/ENOENT/);

 // Failing turn/start after thread/start must not persist sessionId, name thread, or open Desktop on an unmaterialized ghost thread.
 const failNameBefore=count('thread/name/set');
 const turnFail=fixture();
 await turnFail.runner.start({prompt:'turn-fail'});
 await turnFail.ended;
 assert.equal(turnFail.job.state,'error');
 assert.match(turnFail.job.error,/turn rejected/);
 assert.equal(turnFail.job.sessionId,undefined);
 assert.equal(turnFail.opened(),0);
 assert.equal(count('thread/name/set'),failNameBefore);

 // Follow-up resume uses thread/resume without thread/start, project/list, or thread/name/set, and preserves conversation.
 const startBefore=count('thread/start'), resumeListBefore=count('project/list'), nameBefore=count('thread/name/set');
 const follow=fixture();
 follow.job.conversation=[{role:'user',text:'首轮',at:1},{role:'assistant',text:'首轮答复',at:2}];
 await follow.runner.start({sessionId:'existing-thread',prompt:'继续查'});await follow.ended;
 assert.equal(follow.job.state,'done');assert.equal(follow.job.result,'DESKTOP_OK');assert.equal(follow.job.sessionId,'existing-thread');
 assert.equal(count('thread/start'),startBefore);assert.equal(count('project/list'),resumeListBefore);assert.equal(count('thread/name/set'),nameBefore);
 const resumeReq=all().filter(x=>x.method==='thread/resume').pop();
 assert.equal(resumeReq.params.threadId,'existing-thread');
 const followTurn=all().filter(x=>x.method==='turn/start').pop();
 assert.equal(followTurn.params.threadId,'existing-thread');
 assert.equal(follow.job.conversation.length,4);
 assert.equal(follow.job.conversation[0].text,'首轮');
 assert.equal(follow.job.conversation[2].text,'继续查');
 assert.equal(follow.job.conversation[3].text,'DESKTOP_OK');

 // Follow-up approval error avoids "首轮" wording; missing openDesktop callback sets no desktopError.
 let followErrEnd; const followErrEnded=new Promise(r=>followErrEnd=r);
 const followErrJob={model:'gpt-6.1-sol',effort:'high',cwd:dir,name:'续聊审批',sessionId:'existing-thread'};
 const followErrRunner=new CodexDesktopRunner({settings:{delegate:{codex:{path:bin,sandbox:'read-only'}}},saveJobs(){},refreshUI(){},onSession(){},onDone(){followErrEnd()},onError(){followErrEnd()}},followErrJob);
 await followErrRunner.start({sessionId:'existing-thread',prompt:'approval'});await followErrEnded;
 assert.equal(followErrJob.state,'error');
 assert.match(followErrJob.error,/审批/);
 assert.ok(!followErrJob.error.includes('首轮'),`follow-up approval error should not say 首轮: ${followErrJob.error}`);
 assert.equal(followErrJob.desktopError,undefined);

 // Explicit empty model/effort (Magpie / follow native default) clears stale job.model and omits config on empty effort.
 const magpieResume = fixture({ model: 'gpt-6.1-sol' });
 magpieResume.job.effort = '';
 await magpieResume.runner.start({ sessionId: 'existing-thread', prompt: '按 Magpie 默认模型继续', model: '', effort: '' });
 await magpieResume.ended;
 assert.equal(magpieResume.job.state, 'done');
 const magpieResumeReq = all().filter((x) => x.method === 'thread/resume').pop();
 assert.equal('model' in magpieResumeReq.params, false, 'thread/resume omits model when model:"" overrides stale job.model');
 const magpieFollowTurn = all().filter((x) => x.method === 'turn/start').pop();
 assert.equal('model' in magpieFollowTurn.params, false, 'turn/start omits model when model:"" is passed');

 const magpieStart = fixture({ model: 'gpt-6.1-sol' });
 magpieStart.job.effort = '';
 await magpieStart.runner.start({ prompt: '按本机默认启动', model: '', effort: '' });
 await magpieStart.ended;
 assert.equal(magpieStart.job.state, 'done');
 const magpieStartReq = all().filter((x) => x.method === 'thread/start').pop();
 assert.equal('model' in magpieStartReq.params, false, 'thread/start omits model when model:""');
 assert.equal('config' in magpieStartReq.params, false, 'thread/start omits config when effort:""');

 console.log('PASS Codex Desktop: persisted session, model/effort, response, desktop handoff, project group attach/reuse/create/skip, follow-up thread/resume, no fallback on model/connection failure');
}finally{rmDirSafe(dir)}
