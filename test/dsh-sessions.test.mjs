// Consolidated test suite: dsh-sessions.test.mjs

// --- merged from dsh-feedback.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { Delegator } = await import('../src/delegation/delegation.js');
const { DEFAULTS } = await import('../src/constants.js');
const { writeMockNodeBin, cleanupDelegatorDir } = await import('./helpers/mock-cli.mjs');

function fixture(mode = 'normal') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-dsh-'));
  const events = path.join(dir, 'events.jsonl');
  const bin = writeMockNodeBin(dir, 'dsh', `const fs=require('fs'), rl=require('readline').createInterface({input:process.stdin});
const mode=${JSON.stringify(mode)};
const send=m=>process.stdout.write(JSON.stringify(m)+'\\n');
const configOptions=[{id:'model',category:'model',type:'select',currentValue:'["custom","private-model"]',options:[{group:'custom',name:'My Provider',options:[{value:'["custom","private-model"]',name:'Private Model'}]}]},{id:'reasoning_effort',options:[{value:'high',name:'High'}]}];
rl.on('line',line=>{const m=JSON.parse(line); fs.appendFileSync(${JSON.stringify(events)},line+'\\n');
if(m.method==='initialize'){if(mode==='exit'){process.exit(0)};send({id:m.id,result:{agentCapabilities:{sessionCapabilities:{resume:{},close:{}}}}});return;}
if(m.method==='session/new'||m.method==='session/resume'){send({id:m.id,result:{sessionId:m.params.sessionId||'test-session',configOptions}});return;}
if(m.method==='session/set_config_option'){if(mode==='bad-model'&&m.params.configId==='model')send({id:m.id,error:{message:'selected model unavailable'}});else send({id:m.id,result:{configOptions}});return;}
if(m.method==='session/prompt'){
 if(mode==='wait')return;
 if(mode==='permission'){global.promptId=m.id;send({id:999,method:'session/request_permission',params:{options:[{optionId:'permit-tool-42',kind:'allow_once'},{optionId:'deny-tool-42',kind:'reject_once'}]}});return;}
 send({method:'session/update',params:{sessionId:'test-session',update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text:'完整中文回复'}}}});send({id:m.id,result:{stopReason:'end_turn'}});return;
}
if(m.id===999){send({id:global.promptId,result:{stopReason:'end_turn'}});return;}
if(m.id!=null)send({id:m.id,result:{}});
});
rl.on('close',()=>process.exit(0));`);
  const settings = structuredClone(DEFAULTS);
  settings.delegate.dsh.path = bin; settings.delegate.dsh.autoApprove = true;
  settings.delegate.dsh.model = '["custom","private-model"]';
  settings.delegate.writeLink = false;
  let note = '- TODO feedback task';
  const plugin = { settings, jobs: {}, vaultPath: dir, notice(){}, refreshUI(){}, saveJobs(){}, saveSettings(){}, readNote:async()=>note, writeNote:async(_,t)=>{note=t}, modelById:()=>null };
  const d = new Delegator(plugin);
  const readEvents = () => fs.existsSync(events) ? fs.readFileSync(events,'utf8').trim().split('\n').filter(Boolean).map(JSON.parse) : [];
  const cleanup=()=>cleanupDelegatorDir(d,dir);
  return {d,plugin,dir,readEvents,cleanup,send:()=>d.delegate({agent:'dsh',file:{path:'task.md'},line:0})};
}
async function settled(job) {
  const end=Date.now()+1500;
  while(!['done','error','cancelled'].includes(job.state)&&Date.now()<end)await new Promise(r=>setTimeout(r,10));
}

test('DSH: configured model failure must stop before prompt',async()=>{
 const f=fixture('bad-model');try{const j=await f.send();await settled(j);assert.equal(j.state,'error');assert.match(j.error,/model unavailable/);assert.equal(f.readEvents().some(m=>m.method==='session/prompt'),false)}finally{f.cleanup()}
});
test('DSH: permission selects advertised option ID',async()=>{
 const f=fixture('permission');try{const j=await f.send();await settled(j);assert.equal(j.state,'done');assert.equal(f.readEvents().find(m=>m.id===999)?.result?.outcome?.optionId,'permit-tool-42')}finally{f.cleanup()}
});
test('DSH: clean early process exit fails immediately',async()=>{
 const f=fixture('exit');try{const j=await Promise.race([f.send(),new Promise(r=>setTimeout(()=>r(null),3000))]);assert.ok(j,'initialize must not hang until the request timeout');assert.equal(j.state,'error')}finally{f.cleanup()}
});
test('DSH: cancellation sends notification and drains pending requests',async()=>{
 const f=fixture('wait');try{const j=await f.send();const r=f.d.runners.get(j.id);r.cancel();const end=Date.now()+1500;while(!f.readEvents().some(m=>m.method==='session/cancel')&&Date.now()<end)await new Promise(r=>setTimeout(r,10));assert.ok(f.readEvents().some(m=>m.method==='session/cancel'));assert.equal(r.pending.size,0)}finally{f.cleanup()}
});

test('DSH: discovers grouped custom models without sending a prompt',async()=>{
 const f=fixture();try{const models=await f.d.refreshDshModels();assert.equal(models[0].name,'Private Model');assert.match(models[0].id,/^dsh-acp-[A-Za-z0-9_-]+$/);assert.equal(models[0].value,'["custom","private-model"]');assert.equal(f.readEvents().some(m=>m.method==='session/prompt'),false)}finally{f.cleanup()}
});
test('DSH: second turn resumes the same session and preserves full messages',async()=>{
 const f=fixture();try{const j=await f.send();await settled(j);const prompt='继续追问\n'+ '完整内容'.repeat(4000);const again=await f.d.continueSession({agent:'dsh',sid:j.sessionId},prompt);await settled(again);assert.equal(again.id,j.id);assert.equal(again.state,'done');assert.equal(again.conversation.length,4);assert.equal(again.conversation[2].text,prompt);assert.equal(f.readEvents().filter(m=>m.method==='session/new').length,1);assert.equal(f.readEvents().find(m=>m.method==='session/resume').params.sessionId,'test-session');assert.equal(f.readEvents().filter(m=>m.method==='session/prompt').length,2)}finally{f.cleanup()}
});
test('DSH: active turn refuses a concurrent follow-up',async()=>{
 const f=fixture('wait');try{
  const j=await f.send();
  const end=Date.now()+1500;
  while(!f.readEvents().some(m=>m.method==='session/prompt')&&Date.now()<end)await new Promise(r=>setTimeout(r,10));
  assert.equal(f.readEvents().filter(m=>m.method==='session/prompt').length,1,'the fixture received the active prompt');
  await assert.rejects(()=>f.d.continueSession({agent:'dsh',sid:j.sessionId},'追问'),/当前这一轮/);
  assert.equal(f.readEvents().filter(m=>m.method==='session/prompt').length,1);
 }finally{f.cleanup()}
});
test('DSH: plugin reload can resume a historic session without creating a new one',async()=>{
 const f=fixture();try{const j=await f.d.continueSession({agent:'dsh',sid:'historic-session',cwd:f.dir,title:'旧对话'},'接着说');await settled(j);assert.equal(j.sessionId,'historic-session');assert.equal(j.state,'done');assert.equal(f.readEvents().some(m=>m.method==='session/new'),false);assert.equal(f.readEvents().some(m=>m.method==='session/set_config_option'),false)}finally{f.cleanup()}
});

// Use the same real ACP stream for manual permissions as Antigravity.
test('DSH: manual permission waits for Obsidian and returns the chosen option',async()=>{
 const f=fixture('permission');try{f.plugin.settings.delegate.dsh.autoApprove=false;let called=false;f.plugin.requestAcpPermission=async({agent,options})=>{called=true;assert.equal(agent,'dsh');return options[0].optionId};const j=await f.send();await settled(j);assert.equal(called,true);assert.equal(j.state,'done');assert.equal(f.readEvents().find(m=>m.id===999).result.outcome.outcome,'selected')}finally{f.cleanup()}
});

test('DSH: default (unspecified) model skips session/set_config_option for model so third-party DSH default is used', async () => {
  const f = fixture();
  try {
    f.plugin.settings.delegate.dsh.model = DEFAULTS.delegate.dsh.model;
    assert.equal(DEFAULTS.delegate.dsh.model, 'dsh-default');
    const j = await f.send();
    await settled(j);
    assert.equal(j.state, 'done');
    const modelCfgCalls = f.readEvents().filter((m) => m.method === 'session/set_config_option' && m.params?.configId === 'model');
    assert.equal(modelCfgCalls.length, 0, 'does not force deepseek-v4-pro when using default/unspecified model');
    const effortCfgCalls = f.readEvents().filter((m) => m.method === 'session/set_config_option' && m.params?.configId === 'reasoning_effort');
    assert.equal(effortCfgCalls.length, 1);
  } finally {
    f.cleanup();
  }
});

}

// --- merged from dsh-prompt.test.mjs ---
{
const { test: __wrapTest } = await import("node:test");
__wrapTest('merged suite: dsh-prompt.test.mjs', async () => {
// DSH writes its own bookkeeping as user-role messages. Those must never be
// recorded as "what the user asked": the folded 「最新一条」 view shows that
// line, and it once ended up holding a timestamp sentence.

const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { default: zlib } = await import('node:zlib');
const { AgentUsage, isPromptText, cleanUserPrompt } = await import('../src/tracking/readers.js');
const { DEFAULTS, deepMerge } = await import('../src/constants.js');

const now = Date.now();
const log = (type, seq, data) => JSON.stringify({ type, seq, time: now - 60000 + seq, data });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-dsh-log-"));
const file = path.join(dir, "session.v4.jsonl.zstd");
fs.writeFileSync(file, zlib.zstdCompressSync(Buffer.from([
  log("session", 0, null).replace('"data":null', '"id":"s1","cwd":"/tmp/x"'),
  log("user/message", 1, {
    content: [{ type: "text", text: "Time sampled while preparing turn 5, step 1: 2026-11-14T02:33:04+08:00[Asia/Shanghai]\nBrowser time zone for this request: Asia/Shanghai.\nElapsed since the preceding model-visible message: 8m 10s." }],
    source: { kind: "time-context" },
  }),
  log("user/message", 2, {
    content: [{ type: "text", text: "<system-reminder>\nskills…\n</system-reminder>" }],
    source: { kind: "skill-catalog" },
  }),
  log("user/message", 3, {
    content: [{ type: "text", text: "把周报写完并发给组长" }],
    source: { kind: "user" },
  }),
  log("assistant/message", 4, {
    message: { content: [{ type: "text", text: "周报写完了，还差下周计划。" }] },
  }),
  log("turn/end", 5, { reason: { kind: "end" } }),
].join("\n") + "\n")));

const settings = deepMerge(DEFAULTS, {});
const usage = new AgentUsage({ settings, cfg: settings });
await usage.readDsh(file, { mtimeMs: fs.statSync(file).mtimeMs, size: fs.statSync(file).size }, new Set());

const fc = usage.files.get(file);
assert.ok(fc, "the log was read");
const rounds = (fc.rounds && fc.rounds.list) || [];
assert.equal(rounds.length, 1, "one round: the harness notes are not prompts");
assert.equal(rounds[0].ask, "把周报写完并发给组长", "the round keeps what the user actually asked");
assert.ok(String(rounds[0].said || "").includes("周报写完了"), "and the agent's conclusion");

// The same guards hold for logs that inline the runtime note with the prompt.
assert.equal(isPromptText("Time sampled while preparing turn 1, step 1: 2026-11-14T00:00:00+08:00"), false);
assert.equal(isPromptText("Elapsed since the preceding model-visible message: 2m"), false);
assert.equal(cleanUserPrompt("Time sampled while preparing turn 1, step 1: x\nBrowser time zone for this request: Asia/Shanghai.\n\n做这件事"), "做这件事");
assert.equal(isPromptText("把周报写完并发给组长"), true, "a normal prompt still counts");

// DSH subagents (parentSession / delegationDepth >= 1) settle to "done" on turn/end,
// aborted turns settle to "cancelled", and parentCwd is exposed for project inheritance.
{
  const subDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-dsh-sub-"));
  const parentFile = path.join(subDir, "session-parent.jsonl.zstd");
  const childFile = path.join(subDir, "sub-1.jsonl.zstd");
  const abortedFile = path.join(subDir, "session-aborted.jsonl.zstd");
  fs.writeFileSync(parentFile, zlib.zstdCompressSync(Buffer.from([
    JSON.stringify({ type: "session", seq: 0, time: now - 50000, id: "session-parent", cwd: "/Users/x/work/alpha" }),
    JSON.stringify({ type: "user/message", seq: 1, time: now - 49000, data: { content: [{ type: "text", text: "重构模块" }], source: { kind: "user" } } }),
    JSON.stringify({ type: "turn/end", seq: 2, time: now - 48000, data: { reason: { kind: "completed" } } }),
  ].join("\n") + "\n")));
  fs.writeFileSync(childFile, zlib.zstdCompressSync(Buffer.from([
    JSON.stringify({ type: "session", seq: 0, time: now - 40000, id: "sub-1", cwd: "/Users/x/Documents/deepseek-harness/default-workspace", parentSession: "session-parent", delegationDepth: 1 }),
    JSON.stringify({ type: "user/message", seq: 1, time: now - 39000, data: { content: [{ type: "text", text: "跑单测" }], source: { kind: "user" } } }),
    JSON.stringify({ type: "assistant/message", seq: 2, time: now - 38000, data: { message: { content: [{ type: "text", text: "全部通过" }] } } }),
    JSON.stringify({ type: "turn/end", seq: 3, time: now - 37000, data: { reason: { kind: "completed" } } }),
  ].join("\n") + "\n")));
  fs.writeFileSync(abortedFile, zlib.zstdCompressSync(Buffer.from([
    JSON.stringify({ type: "session", seq: 0, time: now - 30000, id: "session-aborted", cwd: "/Users/x/work/alpha" }),
    JSON.stringify({ type: "user/message", seq: 1, time: now - 29000, data: { content: [{ type: "text", text: "取消这轮" }], source: { kind: "user" } } }),
    JSON.stringify({ type: "turn/end", seq: 2, time: now - 28000, data: { reason: { kind: "aborted", reason: { kind: "user" } } } }),
  ].join("\n") + "\n")));

  const u2 = new AgentUsage({ settings, cfg: settings });
  for (const f of [parentFile, childFile, abortedFile]) {
    await u2.readDsh(f, { mtimeMs: fs.statSync(f).mtimeMs, size: fs.statSync(f).size }, new Set());
  }
  const live = u2.liveSessions({ since: now - 100000, limit: 20 });
  const parent = live.find((s) => s.sid === "session-parent");
  const child = live.find((s) => s.sid === "sub-1");
  const aborted = live.find((s) => s.sid === "session-aborted");
  assert.equal(parent.state, "wait");
  assert.equal(child.state, "done", "DSH subagent completed turn settles to done, not wait");
  assert.equal(child.parentCwd, "/Users/x/work/alpha", "child exposes parentCwd for project grouping");
  assert.equal(aborted.state, "cancelled", "DSH aborted turn settles to cancelled, not wait");
  fs.rmSync(subDir, { recursive: true, force: true });
}

fs.rmSync(dir, { recursive: true, force: true });
console.log("PASS DSH logs: time-context and skill-catalogue messages never become the user's question");

});
}

// --- merged from dsh-rounds.test.mjs ---
{
// 多步轮次：上一轮最后那句话不能漏进下一轮的结论；没有文字的轮次结论为空。
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { startRound, finishRound, ingestDshLine } = await import('../src/tracking/agent-ingestors.js');

test("dsh rounds", async () => {
// 1) startRound 换轮时把 live 上的上轮文本清掉
{
  const fc = {};
  const live = { lastText: '上一轮最后一句话' };
  startRound(fc, 1000, '第一个问题', 'k1', live);
  assert.equal(fc.rounds.list.at(-1).said, '');
  live.lastText = '第一轮的回答';
  finishRound(fc, 1100, live.lastText, true);
  startRound(fc, 2000, '第二个问题', 'k2', live);
  assert.equal(live.lastText, '', 'new round starts with no carried-over text');
  finishRound(fc, 2100, live.lastText, true);
  assert.equal(fc.rounds.list[0].said, '第一轮的回答');
  assert.equal(fc.rounds.list[1].said, '', 'a tool-only round has no conclusion');
}

// 2) 真跑 DSH 行：第二轮只有工具调用，不能继承第一轮的回答
{
  const live = { state: 'run' };
  const meta = new Map();
  const usage = {
    stale: () => false,
    touchSess: (fc) => ({ key: fc.sid, day: { prompts: 0 }, s: { text: '', proj: '' } }),
    liveOf: () => live,
    noteMeta: () => {},
    meta,
    titles: new Map(),
  };
  const fc = { sid: 'session-test-1', cwd: '~', days: new Map(), titles: new Map(), msgs: new Map() };
  const feed = (obj) => ingestDshLine({ usage }, JSON.stringify({ time: obj.time, type: obj.type, data: obj.data, seq: obj.seq }), fc, new Set());
  feed({ type: 'user/message', time: 1000, seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一个问题是什么' }] } });
  feed({ type: 'assistant/message', time: 1100, seq: 2, data: { message: { role: 'assistant', content: [{ type: 'text', text: '第一轮的回答内容。' }] } } });
  feed({ type: 'turn/end', time: 1200, seq: 3, data: { reason: { kind: 'done' } } });
  feed({ type: 'user/message', time: 2000, seq: 4, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二个问题是什么' }] } });
  feed({ type: 'assistant/message', time: 2100, seq: 5, data: { message: { role: 'assistant', content: [{ type: 'tool-call', id: 't1', name: 'bash', arguments: '{}' }] } } });
  feed({ type: 'turn/end', time: 2200, seq: 6, data: { reason: { kind: 'done' } } });
  const rounds = fc.rounds.list;
  assert.equal(rounds.length, 2);
  assert.equal(rounds[0].said, '第一轮的回答内容。');
  assert.equal(rounds[1].said, '', 'tool-only round must not reuse the previous reply');
}

// 3) 被中断 / 额度不足的轮次：正文为空也要在日记里留一句为什么，额度类落到 HITLIMIT
{
  const live = { state: 'run' };
  const usage = {
    stale: () => false,
    touchSess: (fc) => ({ key: fc.sid, day: { prompts: 0 }, s: { text: '', proj: '' } }),
    liveOf: () => live,
    noteMeta: () => {},
    meta: new Map(),
    titles: new Map(),
  };
  const fc = { sid: 'session-test-2', cwd: '~', days: new Map(), titles: new Map(), msgs: new Map() };
  const feed = (obj) => ingestDshLine({ usage }, JSON.stringify({ time: obj.time, type: obj.type, data: obj.data, seq: obj.seq }), fc, new Set());
  feed({ type: 'user/message', time: 1000, seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第一件要做的事' }] } });
  feed({ type: 'turn/end', time: 1100, seq: 2, data: { reason: { kind: 'aborted', reason: { kind: 'user' } } } });
  feed({ type: 'user/message', time: 2000, seq: 3, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '第二件要做的事' }] } });
  feed({ type: 'turn/end', time: 2100, seq: 4, data: { reason: { kind: 'error', error: { message: 'Insufficient Balance', code: 'ACCOUNT_QUOTA', status: 402 } } } });
  assert.equal(fc.rounds.list[0].aborted, true);
  assert.equal(fc.rounds.list[1].quota, true);
  assert.equal(live.state, 'limit', 'a quota error maps to limit / HITLIMIT, not error');

  const { syncSessionEntry } = await import('../src/journal/index.js');
  const base = '- DOING 占位 ^ad-roundflags';
  const line = (r) => syncSessionEntry(base, { sid: 'r', blockId: 'ad-roundflags', detail: 'brief', granularity: 'round', rounds: [r] }).text.split('\n').find((l) => /第\d+轮：/.test(l));
  assert.ok(line(fc.rounds.list[0]).includes('**结论**：本轮被中断，没有结论。'), line(fc.rounds.list[0]));
  assert.ok(line(fc.rounds.list[1]).includes('**结论**：额度不足，本轮未完成。'), line(fc.rounds.list[1]));
}
{
  // 普通报错仍然记 ERRORED，不要都算成限额
  const live = { state: 'run' };
  const usage = { stale: () => false, touchSess: (fc) => ({ key: fc.sid, day: { prompts: 0 }, s: { text: '', proj: '' } }), liveOf: () => live, noteMeta: () => {}, meta: new Map(), titles: new Map() };
  const fc = { sid: 'session-test-3', cwd: '~', days: new Map(), titles: new Map(), msgs: new Map() };
  const feed = (obj) => ingestDshLine({ usage }, JSON.stringify({ time: obj.time, type: obj.type, data: obj.data, seq: obj.seq }), fc, new Set());
  feed({ type: 'user/message', time: 1000, seq: 1, data: { source: { kind: 'user' }, content: [{ type: 'text', text: '一件会报错的事' }] } });
  feed({ type: 'turn/end', time: 1100, seq: 2, data: { reason: { kind: 'error', error: { message: 'tool crashed' } } } });
  assert.equal(live.state, 'error');
  assert.equal(fc.rounds.list[0].quota, undefined);
}

// 3) 会话认领：标题被改、块号被清，也能按 ad-turn 注释找回同一条目
{
  const { findSessionTask, findTask, turnMarker } = await import('../src/journal/index.js');
  const sid = '11111111-2222-3333-4444-555555555555';
  const note = [
    '- DONE 🤖 18:15-18:18 **旧的标题 A**',
    `\t- 💬 第2轮：任务：问题；结论：旧结论 ${turnMarker(sid, 2)}`,
    '\t- ⏱ 18:15–18:18 · 共 3m',
    '- DOING 别的事',
  ].join('\n');
  const hit = findSessionTask(note, sid);
  assert.ok(hit && hit.body.includes('旧的标题 A'), `hit=${JSON.stringify(hit?.body)}`);
  assert.ok(findTask(note, '全新的标题 B', '', sid)?.body.includes('旧的标题 A'), 'label change still finds the entry');
  assert.equal(findSessionTask(note, '99999999-0000-0000-0000-000000000000'), null);
}
console.log('PASS dsh rounds + session ownership');
});

}
