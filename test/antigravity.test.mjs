// Consolidated test suite: antigravity.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from antigravity-acp.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { Delegator } = await import('../src/delegation/delegation.js');
const { AcpRunner, parseWindowsRegProxy } = await import('../src/delegation/runners.js');
const { DEFAULTS } = await import('../src/constants.js');
const { writeMockNodeBin, cleanupDelegatorDir, rmDirSafe } = await import('./helpers/mock-cli.mjs');

function fixture(mode='normal') {
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-agy-')),invocations=path.join(dir,'invocations.jsonl'),prompts=path.join(dir,'prompts.jsonl');
 const bin=writeMockNodeBin(dir,'agy',`const fs=require('fs');
const mode=${JSON.stringify(mode)};
const argv=process.argv.slice(2);
fs.appendFileSync(${JSON.stringify(invocations)},JSON.stringify(argv)+'\\n');
if(argv[0]==='acp'){process.stderr.write('agy acp must not be invoked');process.exit(99);}
if(argv[0]==='models'){
 process.stdout.write('Fetching available models...\\ngemini-test\\tGemini Test\\ngemini-other\\tGemini Other\\n');
 process.exit(0);
}
if(mode==='auth'){process.stderr.write('Authentication required. Please log in to Antigravity CLI.');process.exit(1);}
if(mode==='bad-model'){
 process.stdout.write(JSON.stringify({event:'init',conversation_id:'agy-err'})+'\\n');
 process.stdout.write(JSON.stringify({event:'result',result:{conversation_id:'agy-err',status:'ERROR',error:'model unavailable'}})+'\\n');
 process.exit(1);
}
if(mode==='wait'){
 process.stdout.write(JSON.stringify({event:'init',conversation_id:'agy-wait'})+'\\n');
 setInterval(()=>{},1000);
 return;
}
const rIdx=argv.indexOf('--resume');
const sid=(rIdx>=0&&argv[rIdx+1])||'agy-session';
function finishTurn(promptText){
 fs.appendFileSync(${JSON.stringify(prompts)},JSON.stringify(promptText)+'\\n');
 process.stdout.write(JSON.stringify({event:'init',conversation_id:sid,init:{model:'gemini-test'}})+'\\n');
 process.stdout.write(JSON.stringify({event:'step_update',step_update:{conversation_id:sid,step_index:1,state:'ACTIVE',step_type:'agent_response',text_delta:'AGY_'}})+'\\n');
 process.stdout.write(JSON.stringify({event:'step_update',step_update:{conversation_id:sid,step_index:1,state:'DONE',step_type:'agent_response',text_delta:'OK'}})+'\\n');
 process.stdout.write(JSON.stringify({event:'result',result:{conversation_id:sid,status:'SUCCESS',response:'AGY_OK'}})+'\\n');
}
const inFmtIdx=argv.indexOf('--input-format');
if(inFmtIdx>=0&&argv[inFmtIdx+1]==='stream-json'){
 let buf='';
 process.stdin.setEncoding('utf8');
 process.stdin.on('data',chunk=>{buf+=chunk;});
 process.stdin.on('end',()=>{
  const lines=buf.split(/\\r?\\n/).map(s=>s.trim()).filter(Boolean);
  let promptText='';
  for(const line of lines){
   const msg=JSON.parse(line);
   if(msg.event!=='user'||typeof msg.message?.content!=='string'){process.stderr.write('invalid stream input');process.exit(1);}
   promptText=msg.message.content;
  }
  finishTurn(promptText);
 });
}else{
 const pArg=argv.find(a=>a.startsWith('--print='))||'';
 finishTurn(pArg.slice('--print='.length));
}
`);
 const settings=structuredClone(DEFAULTS);settings.delegate.antigravity={path:bin,model:'gemini-test',effort:'medium',cwd:dir,autoApprove:false,extraArgs:''};settings.autoWriteResult=false;settings.delegate.writeLink=false;settings.delegate.confirmFirst=false;
 const plugin={settings,jobs:{},vaultPath:dir,notice(){},saveSettings(){},saveJobs(){},refreshUI(){},readNote:async()=>'- TODO test task',modelById:()=>null};
 const d=new Delegator(plugin);d.handoff=()=>{throw new Error('Antigravity must use CLI runner, not clipboard handoff')};
 const read=()=>fs.existsSync(invocations)?fs.readFileSync(invocations,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
 const readPrompts=()=>fs.existsSync(prompts)?fs.readFileSync(prompts,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse):[];
 const cleanup=()=>cleanupDelegatorDir(d,dir);
 return{d,plugin,dir,read,readPrompts,cleanup,send:opts=>d.delegate({agent:'antigravity',file:{path:'test.md'},line:0,...opts})};
}
async function settle(j){const end=Date.now()+8000;while(!['done','error','cancelled'].includes(j.state)&&Date.now()<end)await new Promise(r=>setTimeout(r,10));}

test('Antigravity delegates via official agy CLI stream-json without invoking acp',async()=>{const f=fixture();try{const j=await f.send();await settle(j);assert.equal(j.state,'done',j.error||'');assert.equal(j.result,'AGY_OK');assert.equal(j.transport,'cli');assert.equal(j.app,'cli');assert.equal(j.handoff,undefined);const calls=f.read();assert.equal(calls.length,1);assert.equal(calls[0].includes('acp'),false);assert.ok(calls[0].includes('--output-format')&&calls[0].includes('stream-json'));assert.ok(calls[0].includes('--model')&&calls[0].includes('gemini-test'));assert.ok(calls[0].includes('--effort')&&calls[0].includes('medium'));assert.equal(calls[0].includes('--dangerously-skip-permissions'),false)}finally{f.cleanup()}});
test('Antigravity follow-up resumes same ID via --resume and refuses overlapping sends',async()=>{const f=fixture();try{const j=await f.send();await settle(j);const followUp='继续\n'+ '上下文'.repeat(5000);const again=await f.d.continueSession({agent:'antigravity',sid:j.sessionId,transport:'cli'},followUp);await settle(again);assert.equal(again.id,j.id);assert.equal(again.state,'done',again.error||'');assert.equal(again.conversation.length,4);const calls=f.read();assert.equal(calls.length,2);const rIdx=calls[1].indexOf('--resume');assert.ok(rIdx>=0&&calls[1][rIdx+1]==='agy-session');assert.equal(f.readPrompts()[1],followUp)}finally{f.cleanup()}});
test('Antigravity switches to --input-format stream-json stdin transport for large prompts',async()=>{const f=fixture();try{const bigPrompt='A'.repeat(60050);f.plugin.readNote=async()=>`- TODO ${bigPrompt}`;const j=await f.send();await settle(j);assert.equal(j.state,'done',j.error||'');const calls=f.read();assert.equal(calls.length,1);const idx=calls[0].indexOf('--input-format');assert.ok(idx>=0&&calls[0][idx+1]==='stream-json');assert.equal(calls[0].some(a=>a.startsWith('--print=')),false);assert.ok(f.readPrompts()[0].includes(bigPrompt))}finally{f.cleanup()}});
test('Antigravity discovers model choices via agy models without sending task',async()=>{const f=fixture();try{const models=await f.d.refreshAcpModels('antigravity');assert.equal(models[0].agent,'antigravity');assert.equal(models[0].value,'gemini-test');assert.equal(models[1].value,'gemini-other');assert.deepEqual(f.read(),[['models']])}finally{f.cleanup()}});
test('Antigravity surfaces auth/model errors cleanly on CLI failure',async()=>{for(const mode of ['auth','bad-model']){const f=fixture(mode);try{const j=await f.send();await settle(j);assert.equal(j.state,'error');assert.equal(f.read().some(a=>a.includes('acp')),false)}finally{f.cleanup()}}});
test('Antigravity passes --dangerously-skip-permissions only when autoApprove is enabled',async()=>{const f=fixture();try{f.plugin.settings.delegate.antigravity.autoApprove=true;const j=await f.send();await settle(j);assert.equal(j.state,'done',j.error||'');assert.ok(f.read()[0].includes('--dangerously-skip-permissions'))}finally{f.cleanup()}});
test('Antigravity cancels active CLI child and rejects legacy desktop resume',async()=>{const f=fixture('wait');try{const j=await f.send();for(let k=0;k<100&&!j.sessionId;k++)await new Promise(r=>setTimeout(r,10));await assert.rejects(()=>f.d.continueSession({agent:'antigravity',sid:j.sessionId,transport:'cli'},'next'),/当前这一轮/);const r=f.d.runners.get(j.id);r.cancel();assert.equal(j.state,'cancelled');await assert.rejects(()=>f.d.continueSession({agent:'antigravity',sid:'desktop-only'},'next'),/桌面会话/)}finally{f.cleanup()}});
test('Antigravity restores CLI job after plugin reload and keeps same conversation',async()=>{const f=fixture();try{const j=await f.send();await settle(j);const d=new Delegator(f.plugin);const next=await d.continueSession({agent:'antigravity',sid:j.sessionId,transport:'cli'},'after reload');await settle(next);assert.equal(next.state,'done',next.error||'');assert.equal(next.conversation.length,4);clearTimeout(d._saveT)}finally{f.cleanup()}});

test('OpenCode delegates via opencode-cli acp without requiring thought_level option and supports follow-up',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-oc-')),events=path.join(dir,'events.jsonl');
 const bin=writeMockNodeBin(dir,'opencode',`const fs=require('fs'),rl=require('readline').createInterface({input:process.stdin});
const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
const options=()=>[{id:'model',category:'model',type:'select',currentValue:'opencode/minimax-m2.5-free',options:[{value:'opencode/minimax-m2.5-free',name:'MiniMax M2.5 Free'}]},{id:'mode',category:'mode',type:'select',currentValue:'build',options:[{value:'build',name:'build'},{value:'plan',name:'plan'}]}];
rl.on('line',line=>{const m=JSON.parse(line);fs.appendFileSync(${JSON.stringify(events)},line+'\\n');
if(m.method==='initialize'){send({id:m.id,result:{agentCapabilities:{loadSession:true,sessionCapabilities:{resume:{}}}}});return;}
if(m.method==='session/new'||m.method==='session/resume'){send({id:m.id,result:{sessionId:m.params.sessionId||'ses_test123',configOptions:options()}});return;}
if(m.method==='session/prompt'){send({method:'session/update',params:{sessionId:m.params.sessionId,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'OPENCODE_OK'}}}});send({id:m.id,result:{stopReason:'end_turn'}});return;}
if(m.id!=null)send({id:m.id,result:{configOptions:options()}});
});
rl.on('close',()=>process.exit(0));`);
 const settings=structuredClone(DEFAULTS);settings.delegate.opencode={path:bin,model:'opencode-default',effort:'high',cwd:dir,autoApprove:true};settings.autoWriteResult=false;settings.delegate.writeLink=false;settings.delegate.confirmFirst=false;
 const plugin={settings,jobs:{},vaultPath:dir,notice(){},saveSettings(){},saveJobs(){},refreshUI(){},readNote:async()=>'- TODO test opencode',modelById:()=>null};
 const d=new Delegator(plugin);
 try{
  const j=await d.delegate({agent:'opencode',file:{path:'test.md'},line:0,effort:'high'});
  await settle(j);
  assert.equal(j.state,'done');
  assert.equal(j.result,'OPENCODE_OK');
  assert.equal(j.sessionId,'ses_test123');
  const next=await d.continueSession({agent:'opencode',sid:j.sessionId},'follow up');
  await settle(next);
  assert.equal(next.state,'done');
  assert.equal(next.conversation.length,4);
 }finally{
  cleanupDelegatorDir(d,dir);
 }
});

test('Qoder delegates via qodercli in background and uses clipboard handoff for desktop',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-qoder-')),argsFile=path.join(dir,'args.json');
 const bin=writeMockNodeBin(dir,'qodercli',`const fs=require('fs');
const argv=process.argv.slice(2);
fs.writeFileSync(${JSON.stringify(argsFile)},JSON.stringify(argv));
if(process.env.QODER_MODE==='unauth'){process.stderr.write('Not logged in. Please run "qodercli login" first.\\n');process.exit(1);}
process.stdout.write('QODER_OK\\n');`);
 const settings=structuredClone(DEFAULTS);settings.delegate.qoder={path:bin,model:'qoder-ultimate',effort:'high',permission:'auto',cwd:dir,openDesktop:false};settings.autoWriteResult=false;settings.delegate.writeLink=false;settings.delegate.confirmFirst=false;
 const plugin={settings,jobs:{},vaultPath:dir,notice(){},saveSettings(){},saveJobs(){},refreshUI(){},readNote:async()=>'- TODO test qoder',modelById:()=>null};
 const d=new Delegator(plugin);
 let copied='',openedApp='';
 d.copyText=t=>{copied=t;};
 d.openAgentApp=a=>{openedApp=a;};
 try{
  const j=await d.delegate({agent:'qoder',destination:'background',file:{path:'test.md'},line:0});
  await settle(j);
  assert.equal(j.state,'done');
  assert.equal(j.result,'QODER_OK\n');
  assert.ok(j.sessionId);
  const args=JSON.parse(fs.readFileSync(argsFile,'utf8'));
  assert.ok(args.includes('-p'));
  assert.ok(args.includes('--session-id'));
  assert.ok(args.includes('ultimate'));
  assert.equal(j.conversation.length,2);

  // Explicit desktop destination goes straight to clipboard handoff without spawning qodercli
  fs.unlinkSync(argsFile);
  const jDesk=await d.delegate({agent:'qoder',destination:'desktop',file:{path:'test.md'},line:0,newSession:true});
  assert.equal(jDesk.handoff,true);
  assert.equal(jDesk.state,'starting');
  assert.equal(jDesk.sessionId,'');
  assert.equal(openedApp,'qoder');
  assert.ok(copied.includes('test qoder'));
  assert.equal(fs.existsSync(argsFile),false);

  // Explicit background execution fails visibly without opening a desktop client.
  copied='';openedApp='';
  process.env.QODER_MODE='unauth';
  const j2=await d.delegate({agent:'qoder',destination:'background',file:{path:'test.md'},line:0,newSession:true});
  await settle(j2);
  assert.equal(j2.state,'error');
  assert.match(j2.error,/Not logged in/);
  assert.equal(openedApp,'');
  assert.equal(copied,'');
 }finally{
  delete process.env.QODER_MODE;
  cleanupDelegatorDir(d,dir);
 }
});

test('Antigravity autoApprove skips permission modal and Turn 2 writeback updates the note', async () => {
  const fPerm = fixture();
  try {
    // 1. autoApprove: true passes --dangerously-skip-permissions and skips requestAcpPermission
    fPerm.plugin.settings.delegate.antigravity.autoApprove = true;
    let prompted = 0;
    fPerm.plugin.requestAcpPermission = async () => { prompted++; return 'permit-123'; };
    const jp = await fPerm.send({ destination: 'background' });
    await settle(jp);
    assert.equal(jp.state, 'done');
    assert.equal(prompted, 0, 'autoApprove: true must not ask permission');
    assert.ok(fPerm.read()[0].includes('--dangerously-skip-permissions'));
  } finally {
    fPerm.cleanup();
  }

  const f = fixture();
  let note = '- TODO 测试自动授权和续聊 ^ad-agy1\n';
  const files = new Map();
  f.plugin.readNote = async () => note;
  f.plugin.writeNote = async (_p, next) => { note = next; };
  f.plugin.app = {
    vault: {
      getAbstractFileByPath: (p) => (p === 'test.md' ? { path: p } : files.get(p) || null),
      createFolder: async () => {},
      create: async (p, text) => { const file = { path: p, text }; files.set(p, file); return file; },
      modify: async (file, text) => { file.text = text; },
      read: async (file) => file.text,
    },
  };
  f.plugin.settings.autoWriteResult = true;
  f.plugin.settings.delegate.writeLink = true;
  try {
    const j = await f.send({ destination: 'background' });
    await settle(j);
    for (let k = 0; k < 50 && !j.resultWritten; k++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(j.state, 'done');
    assert.ok(note.includes('第1轮：AGY_OK'), 'Turn 1 wrote result back to note');

    // 2. Simulating continueSession after jobs cleanup (passing path/blockId/transport) still runs Turn 2 and writes back
    delete f.plugin.jobs[j.id];
    const next = await f.d.continueSession({
      agent: 'antigravity',
      sid: j.sessionId,
      transport: 'cli',
      path: 'test.md',
      blockId: 'ad-agy1',
      destination: 'background',
      cwd: f.dir,
    }, '第二轮追问');
    await settle(next);
    for (let k = 0; k < 50 && !next.resultWritten; k++) await new Promise((r) => setTimeout(r, 10));
    assert.equal(next.state, 'done');
    assert.ok(note.includes('第2轮：AGY_OK'), 'Turn 2 wrote result back to note');
  } finally {
    f.cleanup();
  }
});

test('parseWindowsRegProxy handles single host, multi-protocol map, ProxyOverride, and disabled ProxyEnable', () => {
  const disabled = parseWindowsRegProxy(`
HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings
    ProxyEnable    REG_DWORD    0x0
    ProxyServer    REG_SZ    127.0.0.1:7890
`);
  assert.deepEqual(disabled, {});

  const single = parseWindowsRegProxy(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    127.0.0.1:7890
    ProxyOverride    REG_SZ    *.internal;<local>;10.0.0.0/8
`);
  assert.equal(single.HTTP_PROXY, 'http://127.0.0.1:7890');
  assert.equal(single.HTTPS_PROXY, 'http://127.0.0.1:7890');
  assert.equal(single.NO_PROXY, '*.internal,10.0.0.0/8,127.0.0.1,localhost,::1');

  const multi = parseWindowsRegProxy(`
    ProxyEnable    REG_DWORD    0x1
    ProxyServer    REG_SZ    http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080
`);
  assert.equal(multi.HTTP_PROXY, 'http://127.0.0.1:8080');
  assert.equal(multi.HTTPS_PROXY, 'http://127.0.0.1:8443');
  assert.equal(multi.ALL_PROXY, 'socks5://127.0.0.1:1080');
});

test('AcpRunner strips UTF-8 BOM, supports array/string chunks, prompt result fallback, and surfaces stderr on early exit', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-acp-bom-'));
  const bin = writeMockNodeBin(dir, 'dsh', `const rl=require('readline').createInterface({input:process.stdin});
const send=m=>process.stdout.write('\\uFEFF'+JSON.stringify(m)+'\\n');
rl.on('line',line=>{const m=JSON.parse(line);
if(m.method==='initialize'){send({id:m.id,result:{agentCapabilities:{sessionCapabilities:{resume:{}}}}});return;}
if(m.method==='session/new'){send({id:m.id,result:{sessionId:'bom-sess',configOptions:[]}});return;}
if(m.method==='session/prompt'){
  if(process.env.ACP_FAIL_EARLY==='1'){process.stderr.write('proxy auth failed');process.exit(1);}
  if(process.env.ACP_RESULT_FALLBACK==='1'){send({id:m.id,result:{stopReason:'end_turn',text:'FALLBACK_OK'}});return;}
  send({method:'session/update',params:{sessionId:'bom-sess',update:{sessionUpdate:'agent_thought_chunk',content:[{type:'text',text:'thinking'}]}}});
  send({method:'session/update',params:{sessionId:'bom-sess',update:{sessionUpdate:'agent_message_chunk',content:[{type:'text',text:'A'},{type:'text',text:'B'}]}}});
  send({method:'session/update',params:{sessionId:'bom-sess',update:{sessionUpdate:'agent_message_chunk',content:'C'}}});
  send({id:m.id,result:{stopReason:'end_turn'}});
  return;
}
});
rl.on('close',()=>process.exit(0));`);
  const settings = structuredClone(DEFAULTS);
  settings.delegate.dsh = { path: bin, model: 'dsh-default', effort: '', cwd: dir, autoApprove: true };
  settings.autoWriteResult = false;
  settings.delegate.writeLink = false;
  settings.delegate.confirmFirst = false;
  const plugin = { settings, jobs: {}, vaultPath: dir, notice() {}, saveSettings() {}, saveJobs() {}, refreshUI() {}, readNote: async () => '- TODO bom test', modelById: () => null };
  const d = new Delegator(plugin);
  try {
    const j1 = await d.delegate({ agent: 'dsh', file: { path: 'test.md' }, line: 0 });
    await settle(j1);
    assert.equal(j1.state, 'done', j1.error || '');
    assert.equal(j1.result, 'ABC');

    process.env.ACP_RESULT_FALLBACK = '1';
    const j2 = await d.delegate({ agent: 'dsh', file: { path: 'test.md' }, line: 0, newSession: true });
    await settle(j2);
    assert.equal(j2.state, 'done', j2.error || '');
    assert.equal(j2.result, 'FALLBACK_OK');
    delete process.env.ACP_RESULT_FALLBACK;

    process.env.ACP_FAIL_EARLY = '1';
    const j3 = await d.delegate({ agent: 'dsh', file: { path: 'test.md' }, line: 0, newSession: true });
    await settle(j3);
    assert.equal(j3.state, 'error');
    assert.match(j3.error, /proxy auth failed/);
  } finally {
    delete process.env.ACP_RESULT_FALLBACK;
    delete process.env.ACP_FAIL_EARLY;
    cleanupDelegatorDir(d, dir);
  }
});

test('recoverJobs resolves orphaned ACP jobs instead of leaving them stuck in running', async () => {
  const { register } = await import('node:module');

  const { recoverJobs } = await import('../src/host/scan-coordinator.js');
  let saved = 0;
  let wrote = 0;
  const ctx = {
    jobs: {
      jRun: { id: 'jRun', agent: 'antigravity', transport: 'acp', sessionId: 's-run', state: 'running', startedAt: Date.now() },
      jWait: { id: 'jWait', agent: 'antigravity', transport: 'acp', sessionId: 's-wait', state: 'running', startedAt: Date.now() },
      jCli: { id: 'jCli', agent: 'claude', sessionId: 's-cli', state: 'running', startedAt: Date.now() },
    },
    delegator: { runners: new Map(), writeResult: async () => { wrote++; } },
    usage: {
      meta: new Map([
        ['s-run', { state: 'run', lastAt: Date.now(), out: 10, fresh: 5 }],
        ['s-wait', { state: 'wait', lastAt: Date.now(), out: 20, fresh: 10 }],
        ['s-cli', { state: 'run', lastAt: Date.now(), out: 30, fresh: 10 }],
      ]),
    },
    saveJobs: () => { saved++; },
    refreshUI: () => {},
  };
  recoverJobs(ctx);
  assert.equal(ctx.jobs.jRun.state, 'error');
  assert.match(ctx.jobs.jRun.error, /ACP/);
  assert.equal(ctx.jobs.jWait.state, 'done');
  assert.equal(ctx.jobs.jCli.state, 'running');
  assert.equal(wrote, 1);
  assert.ok(saved >= 3);
});

}

// --- merged from antigravity-workspace.test.mjs ---
{
// Antigravity project attribution must come from the workspace Antigravity itself
// recorded per conversation, not from paths guessed out of prompts or tool calls.

const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { pathToFileURL } = await import('node:url');



const { AgentUsage } = await import("../src/tracking/readers.js");
const { ingestAntigravityLine } = await import("../src/tracking/agent-ingestors.js");
const { loadNodeSqlite } = await import("../src/infra/sqlite.js");
const {
  antigravitySummaryDbPaths,
  applyAntigravityWorkspaces,
  parseWorkspaceUris,
  readAntigravityWorkspaces,
} = await import("../src/adapters/antigravity-workspace.js");
const { readAntigravityWorkspaceRoots } = await import("../src/tracking/aux-session-meta.js");
const { packFile, unpackFile } = await import("../src/tracking/usage-cache.js");

const SID_FDE = "ee575e61-92b9-487d-a97e-10686366ceab";
const SID_SUB = "813af4fb-1c8b-4bfd-860c-a3398538b237";
const SID_NONE = "b84b7f1e-1111-4222-9333-444455556666";

function withTempHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-agy-ws-"));
  return Promise.resolve()
    .then(() => fn(home))
    .finally(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
}

function seedSummaryDb(home, rows) {
  const { DatabaseSync } = loadNodeSqlite();
  assert.ok(DatabaseSync, "runtime should expose node:sqlite DatabaseSync");
  const dir = path.join(home, ".gemini", "antigravity");
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "conversation_summaries.db"));
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_summaries (
    conversation_id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    workspace_uris TEXT NOT NULL DEFAULT '',
    project_id TEXT NOT NULL DEFAULT '',
    parent_conversation_id TEXT NOT NULL DEFAULT '',
    nesting_depth INTEGER NOT NULL DEFAULT 0
  );`);
  const insert = db.prepare("INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, workspace_uris, project_id, parent_conversation_id, nesting_depth) VALUES (?, ?, ?, ?, ?, ?)");
  for (const row of rows) insert.run(row.sid, row.title || "", row.uris || "", row.project || "", row.parent || "", row.parent ? 1 : 0);
  db.close();
  return dir;
}

function makeUsage() {
  return new AgentUsage({ settings: { agents: { antigravity: true }, primaryAgents: [] } });
}

function makeFc(sid) {
  return {
    path: `${sid}.jsonl`, agent: "antigravity", sid, id: sid, cwd: "", app: "antigravity",
    days: new Map(), msgs: new Map(), titles: new Map(), live: null,
  };
}

test("Antigravity workspace roots come from the recorded conversation workspace", async () => {
  assert.deepEqual(parseWorkspaceUris(""), []);
  assert.deepEqual(parseWorkspaceUris("[]"), []);
  assert.deepEqual(parseWorkspaceUris("not json"), []);
  assert.deepEqual(parseWorkspaceUris('["vscode://remote/x"]'), [], "only local folders can name a project");
  assert.deepEqual(
    parseWorkspaceUris('["file:///Volumes/External%20Disk/example-course"]'),
    ["/Volumes/External Disk/example-course"],
    "percent-encoded file URIs decode to real paths",
  );

  await withTempHome(async (home) => {
    const fde = path.join(home, "example-course");
    const chengdu = path.join(home, "projects", "城市就业监测");
    fs.mkdirSync(fde, { recursive: true });
    fs.mkdirSync(path.join(chengdu, "03_会议资料"), { recursive: true });
    seedSummaryDb(home, [
      { sid: SID_FDE, uris: JSON.stringify([pathToFileURL(fde).href]), project: "p-fde" },
      { sid: SID_SUB, uris: JSON.stringify([pathToFileURL(chengdu).href]), project: "p-cd" },
      { sid: SID_NONE, uris: "", project: "outside-of-project" },
    ]);

    assert.deepEqual(antigravitySummaryDbPaths({ homeDir: home }), [
      path.join(home, ".gemini", "antigravity", "conversation_summaries.db"),
      path.join(home, ".gemini", "antigravity-cli", "conversation_summaries.db"),
    ]);

    const ws = await readAntigravityWorkspaces([SID_FDE, SID_SUB, SID_NONE, "not-a-sid"], { homeDir: home });
    assert.equal(path.normalize(ws.get(SID_FDE)), fde);
    assert.equal(path.normalize(ws.get(SID_SUB)), chengdu, "the project root wins over a subfolder mentioned in the prompt");
    assert.equal(ws.has(SID_NONE), false, "a conversation outside any project keeps no folder");
    assert.equal(ws.has("not-a-sid"), false, "malformed ids are ignored");

    // A missing DB must degrade to "no workspace", never throw.
    const empty = await readAntigravityWorkspaces([SID_FDE], { homeDir: path.join(home, "nope") });
    assert.equal(empty.size, 0);
  });
});

test("Recorded workspace overrides a cwd guessed from prompt or tool-call paths", async () => {
  await withTempHome(async (home) => {
    const project = path.join(home, "projects", "城市就业监测");
    const sub = path.join(project, "03_会议资料");
    fs.mkdirSync(sub, { recursive: true });
    const touched = path.join(sub, "纪要.md");
    fs.writeFileSync(touched, "");
    seedSummaryDb(home, [
      { sid: SID_SUB, uris: JSON.stringify([pathToFileURL(project).href]), project: "p-cd" },
    ]);

    // 1) The prompt names a file inside a subfolder, and the project has no workspace
    //    marker, so the walk-up guess stops at the subfolder — the wrong project.
    const usage = makeUsage();
    const fc = makeFc(SID_SUB);
    usage.files.set(fc.path, fc);
    const ctx = { usage, inferWorkspaceRoot: (p) => path.dirname(p), projectName: (p) => path.basename(p) };
    ingestAntigravityLine(ctx, JSON.stringify({
      type: "USER_INPUT", created_at: new Date().toISOString(), content: `请看 @[${touched}]`,
    }), fc, new Set());
    assert.equal(fc.cwd, sub, "the prompt guess is the subfolder");
    assert.equal(fc.cwdFromPrompt, true);

    const changed = await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(changed > 0, true);
    assert.equal(path.normalize(fc.cwd), project, "the recorded workspace replaces the guess");
    assert.equal(fc.cwdFromPrompt, false);
    assert.equal(path.normalize(usage.meta.get(SID_SUB)?.cwd), project);
    assert.equal(usage.dirty, true);

    // 2) A session whose prompt mentioned no local path at all still gets its project.
    const usage2 = makeUsage();
    const fc2 = makeFc(SID_FDE);
    usage2.files.set(fc2.path, fc2);
    const fde = path.join(home, "example-course");
    fs.mkdirSync(fde, { recursive: true });
    seedSummaryDb(home, [
      { sid: SID_FDE, uris: JSON.stringify([pathToFileURL(fde).href]), project: "p-fde" },
    ]);
    const ctx2 = { usage: usage2, inferWorkspaceRoot: () => "", projectName: (p) => path.basename(p) };
    ingestAntigravityLine(ctx2, JSON.stringify({
      type: "USER_INPUT", created_at: new Date().toISOString(),
      content: "看看 https://example.test/example-course 这个站",
    }), fc2, new Set());
    assert.equal(fc2.cwd, "", "a URL-only prompt must not invent a folder");
    await readAntigravityWorkspaceRoots(usage2, { homeDir: home });
    assert.equal(path.normalize(fc2.cwd), fde, "the recorded workspace fills an empty cwd");
    assert.equal(path.normalize(usage2.meta.get(SID_FDE)?.cwd), fde);
  });
});

test("applyAntigravityWorkspaces only touches Antigravity sessions and is idempotent", () => {
  const usage = makeUsage();
  const folder = "/Volumes/External Disk/example-course";
  const agyFc = makeFc(SID_FDE);
  agyFc.cwd = "/wrong/guess";
  agyFc.days.set("2026_12_10", { sess: new Map([[SID_FDE, { proj: "guess", cwd: "/wrong/guess", app: "antigravity", agent: "antigravity", ts: [], text: "" }]]), prompts: 1 });
  agyFc.msgs.set("antigravity:1", { sid: SID_FDE, proj: "guess" });
  const otherFc = makeFc("codex-1");
  otherFc.agent = "codex";
  otherFc.cwd = "/keep/me";
  usage.files.set("a.jsonl", agyFc);
  usage.files.set("c.jsonl", otherFc);
  usage.meta.set(SID_FDE, { sid: SID_FDE, agent: "antigravity", cwd: "/wrong/guess" });
  usage.meta.set("codex-1", { sid: "codex-1", agent: "codex", cwd: "/keep/me" });

  const n = applyAntigravityWorkspaces(usage, new Map([[SID_FDE, folder]]));
  assert.equal(n > 0, true);
  assert.equal(agyFc.cwd, folder);
  assert.equal(agyFc.days.get("2026_12_10").sess.get(SID_FDE).cwd, folder);
  assert.equal(agyFc.days.get("2026_12_10").sess.get(SID_FDE).proj, "example-course");
  assert.equal(agyFc.msgs.get("antigravity:1").proj, "example-course");
  assert.equal(usage.meta.get(SID_FDE).cwd, folder);
  assert.equal(otherFc.cwd, "/keep/me", "other agents are untouched");
  assert.equal(usage.meta.get("codex-1").cwd, "/keep/me");

  const again = applyAntigravityWorkspaces(usage, new Map([[SID_FDE, folder]]));
  assert.equal(again, 0, "re-applying the same workspace changes nothing");
  assert.equal(applyAntigravityWorkspaces(usage, new Map()), 0);
  assert.equal(applyAntigravityWorkspaces(usage, null), 0);
});

console.log("PASS antigravity workspace: recorded project folders win over guessed paths");

test("native child and execution receipt both resolve to their parent; unrelated UUIDs do not", async () => {
  await withTempHome(async (home) => {
    const project = path.join(home, "course");
    const dir = seedSummaryDb(home, [
      { sid: SID_FDE, uris: JSON.stringify([pathToFileURL(project).href]) },
      { sid: SID_SUB, parent: SID_FDE },
      { sid: SID_NONE, project: "outside-of-project" },
    ]);
    const usage = makeUsage();
    for (const sid of [SID_FDE, SID_SUB, SID_NONE]) {
      const fc = makeFc(sid);
      const logs = path.join(dir, "brain", sid, ".system_generated");
      fc.path = path.join(logs, "logs", "transcript.jsonl");
      usage.files.set(fc.path, fc);
      if (sid !== SID_FDE) continue;
      fs.mkdirSync(path.join(logs, "tasks"), { recursive: true });
      fs.writeFileSync(path.join(logs, "tasks", "task-8.log"), `Mentioned ${SID_NONE}
`);
    }
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_SUB).parentSid, SID_FDE);
    assert.equal(path.normalize(usage.meta.get(SID_SUB).cwd), project);
    assert.equal(usage.isSubagentSession(SID_NONE), false);
    const parent = [...usage.files.values()][0];
    fs.writeFileSync(path.resolve(path.dirname(parent.path), "../tasks/task-8.log"), `- [agent:self] shard_01: error (${SID_NONE}): retry limit
`);
    // A receipt is written inside the parent's turn, so the parent transcript grows with it.
    parent.size = 1;
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_NONE).parentSid, SID_FDE);
  });
});

test("execution receipts are rescanned only when the parent transcript grows or a child is still running", async () => {
  await withTempHome(async (home) => {
    const dir = seedSummaryDb(home, [{ sid: SID_FDE }, { sid: SID_SUB }, { sid: SID_NONE }]);
    const usage = makeUsage();
    for (const sid of [SID_FDE, SID_SUB, SID_NONE]) {
      const fc = { ...makeFc(sid), size: 10, mtime: 1 };
      fc.path = path.join(dir, "brain", sid, ".system_generated", "logs", "transcript.jsonl");
      usage.files.set(fc.path, fc);
    }
    const parent = [...usage.files.values()][0];
    const generated = path.resolve(path.dirname(parent.path), "..");
    fs.mkdirSync(path.join(generated, "steps", "3"), { recursive: true });
    fs.mkdirSync(path.join(generated, "tasks"), { recursive: true });
    const taskLog = path.join(generated, "tasks", "task-1.log");
    fs.writeFileSync(taskLog, `- [agent:self] shard_01: running (${SID_SUB})\n`);
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_SUB).parentSid, SID_FDE);
    assert.equal(usage.meta.get(SID_SUB).executionState, "running");

    // A running child may finish in its task log while the parent stays idle.
    fs.appendFileSync(taskLog, `- [agent:self] shard_01: done (${SID_SUB})\n`);
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_SUB).executionState, "done");

    // Settled and idle: step outputs are not walked again until the transcript grows.
    fs.writeFileSync(path.join(generated, "steps", "3", "output.txt"), `- [agent:self] shard_02: done (${SID_NONE})\n`);
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.isSubagentSession(SID_NONE), false);
    parent.size = 20;
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_NONE).parentSid, SID_FDE);

    // The per-parent result survives the usage cache round trip.
    const restored = unpackFile(JSON.parse(JSON.stringify(packFile(parent))));
    assert.deepEqual(restored.childReceipts, parent.childReceipts);
  });
});

test("journal reconciliation keeps the child block address and manual notes, and is idempotent", async () => {
  const { reconcileChildExecutions } = await import("../src/journal/child-executions.js");
  const { aiRecordGroups, recordStartsOpen, layoutMarkerRanges } = await import("../src/journal/ai-records.js");
  const input = "- DOING 🤖 **Parent** ^agy-parent\n\t- TODO Human decision\n- DOING 🤖 **Child** ^agy-child\n\t- ⏱ details\n";
  const args = {
    rows: [{ sid: SID_SUB, agent: "antigravity", segs: [[100, 102]] }],
    meta: new Map([[SID_SUB, { agent: "antigravity", parentSid: SID_FDE }]]),
    state: { [SID_FDE]: { blockId: "agy-parent" }, [SID_SUB]: { blockId: "agy-child", created: true, key: "🤖 **Child**" } },
    projectFor: () => ({ name: "folder", target: "registered" }),
  };
  const { text } = reconcileChildExecutions(input, args);
  assert.match(text, /TODO Human decision/);
  assert.match(text, /\[\[registered\|folder\]\] -> Child .* \^agy-child/);
  assert.doesNotMatch(text, /DOING.*Child/);
  assert.equal(reconcileChildExecutions(text, args).text, text);
  const group = aiRecordGroups(text).find((g) => g.childExecutions);
  assert.equal(group.records.length, 1);
  assert.equal(recordStartsOpen("expanded", group), false);
  assert.equal(layoutMarkerRanges(text).filter(({ from, to }) => text.slice(from, to).includes("ad-child")).length, 3);
});

test("ingestAntigravityLine ignores idle server-restart phantom replies across restarts while keeping real work", () => {
  const newAgyCtx = (usage) => ({ usage, inferWorkspaceRoot: () => "", projectName: (p) => path.basename(p) });
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const at = (dayOffset, h, m, s = 0) => new Date(day.getTime() + dayOffset * 86400000 + (h * 3600 + m * 60 + s) * 1000).toISOString();
  const usageCfg = { settings: { agents: { antigravity: true }, primaryAgents: ["antigravity"], agentHistory: { antigravity: -1 }, dayCutoff: 0 } };

  // 1) Idle session (03:07 -> 06:08) receives server restart notice at 09:48 and zero-tool ack at 18:36
  {
    const usage = new AgentUsage(usageCfg);
    const fc = makeFc(SID_FDE);
    usage.files.set(fc.path, fc);
    const touched = new Set();
    const ctx = newAgyCtx(usage);
    const lines = [
      { type: "USER_INPUT", step_index: 0, created_at: at(0, 3, 7, 37), content: "优化 UI 布局" },
      { type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 6, 8, 46), status: "DONE", content: "已完成全部三轮实机测试并交付。", output_tokens: 200, input_tokens: 1000 },
      { type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 9, 48, 24), content: "The following is a <SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-15T01:48:24Z sender=system priority=MESSAGE_PRIORITY_NORMAL content=[Notice] All your background tasks have been stopped due to server restart. Interrupted subagents are being resumed automatically.\n</SYSTEM_MESSAGE>" },
      { type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 18, 36, 4), status: "DONE", content: "前面的全部改动都已完成，目前没有需要恢复的后台任务。", output_tokens: 196, input_tokens: 238528 },
    ];
    for (const obj of lines) ingestAntigravityLine(ctx, JSON.stringify(obj), fc, touched);

    const meta = usage.meta.get(SID_FDE);
    assert.equal(meta.lastAt, Date.parse(at(0, 6, 8, 46)), "phantom reply must not move meta.lastAt to 18:36");
    assert.equal(meta.rounds[0].doneAt, Date.parse(at(0, 6, 8, 46)), "phantom reply must not overwrite round doneAt");
    assert.equal(meta.lastText, "已完成全部三轮实机测试并交付。");
    assert.equal(fc.msgs.size, 1, "phantom reply usage must not be counted");
    const summary = usage.summary([...touched][0]);
    const row = summary.list.find((r) => r.sid === SID_FDE);
    assert.equal(row.segs.at(-1)[1] <= 370, true, "no 18:36 segment added");
  }

  // 2) Second wording ("subagents and background tasks") arriving 2 days later must not resurrect a new day bucket
  {
    const usage = new AgentUsage(usageCfg);
    const fc = makeFc(SID_FDE);
    usage.files.set(fc.path, fc);
    const touched = new Set();
    const ctx = newAgyCtx(usage);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(-2, 15, 42, 14), content: "Playtest evaluation" }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(-2, 15, 52, 28), status: "DONE", content: "All done before restart.", output_tokens: 100, input_tokens: 500 }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 9, 48, 24), content: "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-15T01:48:24Z sender=system priority=MESSAGE_PRIORITY_NORMAL content=[Notice] All your subagents and background tasks have been stopped due to server restart. If resuming work, please check on status.\n</SYSTEM_MESSAGE>" }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 9, 48, 24), status: "DONE", content: "所有任务已在此前完成，当前无未完成后台任务。", output_tokens: 276, input_tokens: 286604 }), fc, touched);
    assert.equal(fc.days.size, 1, "only day -2 exists; day 0 must not be resurrected");
    assert.equal(touched.size, 1);
  }

  // 3) Incremental scan persistence: packFile/unpackFile preserves pendingServerRestart
  {
    const usage = new AgentUsage(usageCfg);
    const fc = makeFc(SID_FDE);
    usage.files.set(fc.path, fc);
    const touched = new Set();
    const ctx = newAgyCtx(usage);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 3, 7, 0), content: "Task" }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 6, 8, 0), status: "DONE", content: "Done." }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 9, 48, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fc, touched);
    assert.equal(fc.pendingServerRestart, true);

    const restoredFc = unpackFile(JSON.parse(JSON.stringify(packFile(fc))));
    assert.equal(restoredFc.pendingServerRestart, true);
    const usage2 = new AgentUsage(usageCfg);
    usage2.files.set(restoredFc.path, restoredFc);
    ingestAntigravityLine(newAgyCtx(usage2), JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 18, 36, 0), status: "DONE", content: "No pending tasks." }), restoredFc, new Set());
    assert.equal(restoredFc.pendingServerRestart, false);
    assert.equal(restoredFc.live.at, Date.parse(at(0, 6, 8, 0)), "unpacked cache still skips late zero-tool ack");
  }

  // 4) Real resumed work (tool calls), active turns, post-restart USER_INPUT, and non-restart SYSTEM_MESSAGE are preserved
  {
    const usage = new AgentUsage(usageCfg);
    const ctx = newAgyCtx(usage);

    // 4a: post-restart PLANNER_RESPONSE with tool_calls IS recorded
    const fcTool = makeFc("11111111-1111-4111-8111-111111111111");
    usage.files.set(fcTool.path, fcTool);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 1, 0, 0), content: "Work" }), fcTool, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 1, 5, 0), status: "DONE", content: "Paused." }), fcTool, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 2, 0, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fcTool, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 2, 1, 0), status: "DONE", tool_calls: [{ name: "read_file", args: { Path: "/tmp/a.js" } }] }), fcTool, new Set());
    assert.equal(usage.meta.get(fcTool.sid).lastAt, Date.parse(at(0, 2, 1, 0)));

    // 4b: active turn (state === "run") followed by server restart + 0-tool final response IS recorded
    const fcRun = makeFc("22222222-2222-4222-8222-222222222222");
    usage.files.set(fcRun.path, fcRun);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 1, 0, 0), content: "Run" }), fcRun, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 1, created_at: at(0, 1, 1, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fcRun, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 2, created_at: at(0, 1, 2, 0), status: "DONE", content: "Finished answer." }), fcRun, new Set());
    assert.equal(usage.meta.get(fcRun.sid).lastAt, Date.parse(at(0, 1, 2, 0)));

    // 4c: USER_INPUT after restart clears pendingServerRestart
    const fcUser = makeFc("33333333-3333-4333-8333-333333333333");
    usage.files.set(fcUser.path, fcUser);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 1, 0, 0), content: "First" }), fcUser, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 1, 2, 0), status: "DONE", content: "First reply." }), fcUser, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 2, 0, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fcUser, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 3, created_at: at(0, 2, 5, 0), content: "Follow-up" }), fcUser, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 4, created_at: at(0, 2, 6, 0), status: "DONE", content: "Second reply." }), fcUser, new Set());
    assert.equal(usage.meta.get(fcUser.sid).lastAt, Date.parse(at(0, 2, 6, 0)));

    // 4d: non-restart SYSTEM_MESSAGE after restart clears pendingServerRestart
    const fcSys = makeFc("44444444-4444-4444-8444-444444444444");
    usage.files.set(fcSys.path, fcSys);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 1, 0, 0), content: "Start" }), fcSys, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 1, 2, 0), status: "DONE", content: "Waiting." }), fcSys, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 2, 0, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fcSys, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 3, created_at: at(0, 2, 1, 0), content: "[Message] sender=system content=Task finished with result: ok" }), fcSys, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 4, created_at: at(0, 2, 2, 0), status: "DONE", content: "Task summary." }), fcSys, new Set());
    assert.equal(usage.meta.get(fcSys.sid).lastAt, Date.parse(at(0, 2, 2, 0)));
  }

  // 5) Stale/ancient session whose earlier lines were skipped by usage.stale() must not resurrect on server restart ack
  {
    const usage = new AgentUsage({ settings: { agents: { antigravity: true }, primaryAgents: ["antigravity"], agentHistory: { antigravity: 0 }, dayCutoff: 0 } });
    const fc = makeFc("55555555-5555-4555-8555-555555555555");
    usage.files.set(fc.path, fc);
    const touched = new Set();
    const ctx = newAgyCtx(usage);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(-10, 10, 0, 0), content: "Old task" }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(-10, 10, 5, 0), status: "DONE", content: "Old reply." }), fc, touched);
    assert.equal(fc.live, null);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 9, 48, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 9, 48, 1), status: "DONE", content: "Old task was finished." }), fc, touched);
    assert.equal(fc.days.size, 0, "stale session must not resurrect on today");
    assert.equal(usage.meta.has(fc.sid), false);
  }
});

}
