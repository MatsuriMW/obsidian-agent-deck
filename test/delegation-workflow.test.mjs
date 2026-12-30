// Consolidated test suite: delegation-workflow.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from workflow.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { destinations, defaultDestination, activeJob, canOpenClient, executionStatus, workspaceLabel } = await import('../src/delegation/workflow.js');

test("workflow", async () => {
assert.deepEqual(destinations('antigravity').map(x=>x.id),['background','terminal']);
assert.deepEqual(destinations('opencode').map(x=>x.id),['desktop','background','terminal']);
assert.deepEqual(destinations('qoder').map(x=>x.id),['desktop','background','terminal']);
assert.equal(destinations('qoder').find(x=>x.id==='desktop').hint,'复制任务并打开客户端，等待你粘贴发送。');
assert.deepEqual(destinations('workbuddy').map(x=>x.id),['background','desktop','terminal']);
assert.deepEqual(destinations('dsh').map(x=>x.id),['desktop','background']);
assert.ok(!destinations('claude').some(x=>x.id==='obsidian'));
assert.equal(canOpenClient({agent:'antigravity',transport:'acp'}),false);
assert.equal(canOpenClient({agent:'antigravity'}),true);
assert.equal(defaultDestination({settings:{delegate:{claude:{openDesktop:true}}}},'claude'),'desktop');
assert.equal(defaultDestination({settings:{delegate:{qoder:{}}}},'qoder'),'background');
assert.equal(executionStatus({agent:'claude',destination:'desktop',state:'running'}),'首轮执行中，结束后打开桌面');
assert.equal(executionStatus({agent:'workbuddy',handoff:true}),'等待你在客户端粘贴发送');
assert.equal(executionStatus({state:'done'}),'本轮结束');
assert.equal(activeJob({state:'needs-approval'}),true);
console.log('PASS destinations expose real capabilities and honest lifecycle states');

assert.equal(workspaceLabel('/Users/me/claude/agent-deck'),'agent-deck');
assert.equal(workspaceLabel('/Documents/Codex/1-5031567a-cc11-4b71-a9ec-8a290ee39dc9'),'会话工作区');
assert.equal(workspaceLabel('C:\\Users\\Thinkpad\\WorkBuddy\\2026-12-15-20-27-03'),'会话工作区');
assert.equal(workspaceLabel('C:\\Users\\Thinkpad\\2026-售前工厂'),'2026-售前工厂');
});

}

// --- merged from workflow-delegation.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { createRequire } = await import('node:module');
const { Delegator, freshTaskText, blockAt, ancestorLines, delegationText } = await import('../src/delegation/delegation.js');
const { DEFAULTS, deepMerge } = await import('../src/constants.js');
const { archiveConversation } = await import('../src/delegation/conversation.js');
const { writeMockNodeBin, cleanupDelegatorDir } = await import('./helpers/mock-cli.mjs');

test("workflow delegation", async () => {
const req=createRequire(import.meta.url),opened=[];
globalThis.require=s=>s==='electron'?{shell:{openExternal:u=>opened.push(u)}}:req(s);
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-workflow-'));
const bin=writeMockNodeBin(dir,'claude','process.stdout.write("完成");\n');
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222'];
let note='- TODO 测试 ^ad-task\n\t- 手写子任务\n';
const plugin={settings:deepMerge(DEFAULTS,{}),jobs:{},vaultPath:dir,usage:{meta:new Map()},saveSettings(){},saveJobs(){},refreshUI(){},notice(){},readNote:async()=>note,writeNote:async(p,text)=>{await new Promise(r=>setTimeout(r,5));note=text;},agentEnabled:()=>true,modelsFor:()=>[],defaultModel:()=>'',openConversation:s=>opened.push('obsidian:'+s.sid)};
plugin.settings.delegate.claude.path=bin;plugin.settings.delegate.claude.cwd=dir;plugin.settings.delegate.claude.autoTrustedCwd=false;plugin.settings.delegate.claude.openDesktop=true;
plugin.settings.autoWriteResult=false;
const d=new Delegator(plugin);
{
 // 委派发出去的是「被点的那一行 + 它下面更深的子块」，母项不进 prompt
 const lines=['- TODO 做一个博客','\t- TODO 写首页','\t\t- 要求：有搜索框','\t- TODO 写归档页'];
 assert.equal(blockAt(lines,1).text,'\t- TODO 写首页\n\t\t- 要求：有搜索框','更深的子项跟着走');
 assert.ok(!blockAt(lines,1).text.includes('做一个博客'),'blockAt 只取这一项，母项由委派时另外作为上下文加');
 assert.equal(blockAt(lines,2).text,'\t\t- 要求：有搜索框');
 assert.equal(blockAt(lines,3).text,'\t- TODO 写归档页','不会并进同级的下一个子项');
 // 混合缩进：母项 4 空格、子项 tab、子子项两个 tab，也认得出更深的子块
 const mixed=['- TODO 父项','    - TODO 子项','\t\t- 更深的说明'];
 assert.equal(blockAt(mixed,1).text,'    - TODO 子项\n\t\t- 更深的说明','混合缩进按视觉宽度算');
 // 有序列表
 const ol=['1. TODO 第一步','   1. TODO 子步骤','      - 细节'];
 assert.equal(blockAt(ol,1).text,'   1. TODO 子步骤\n      - 细节');
 // 子项委派带母项：一直带到最顶层列表项，兄弟项不带，母项和任务都保留原缩进
 const tree=['- 项目 A','\t- 子任务 A.1','\t\t- 要求','\t- 子任务 A.2','- 另一个'];
 const a1=blockAt(tree,1);
 assert.deepEqual(ancestorLines(tree,a1.start),['- 项目 A'],'直接母项');
 const deep=['- 项目','\t- 阶段','\t\t- 步骤','\t\t\t- 细节'];
 assert.deepEqual(ancestorLines(deep,2),['- 项目','\t- 阶段'],'三层都带上');
 const sent=delegationText(tree,a1);
 assert.ok(sent.includes('只做最里面这一项'));
 assert.ok(sent.includes('- 项目 A')&&sent.includes('\t- 子任务 A.1'),'母项和任务都保留原缩进');
 assert.ok(!sent.includes('子任务 A.2'),'兄弟项不带');
 const prompt=d.buildPrompt({block:a1, contextLines:ancestorLines(tree,a1.start)});
 assert.ok(prompt.includes('项目 A')&&prompt.includes('子任务 A.1')&&prompt.includes('只做最里面这一项'),'prompt 带上母项上下文');
}
const wait=async j=>{for(let i=0;i<400&&['starting','running'].includes(j.state);i++)await new Promise(r=>setTimeout(r,10));assert.equal(j.state,'done')};
try{
 const one=await d.delegate({file:{path:'task.md'},lines:note.split('\n'),line:0,agent:'claude',destination:'background'});await wait(one);assert.equal(opened.length,0,'background overrides global auto-open');assert.equal(one.destination,'background');
 const firstLink=note.match(/session=([0-9a-f-]{36})/)?.[1];assert.ok(firstLink);
 await assert.rejects(()=>d.delegate({file:{path:'task.md'},lines:note.split('\n'),line:0,agent:'claude',destination:'background'}),/已经有/);
 const two=await d.delegate({file:{path:'task.md'},lines:note.split('\n'),line:0,agent:'claude',destination:'desktop',newSession:true});await wait(two);assert.equal(opened.length,1);assert.notEqual(one.sessionId,two.sessionId);assert.ok(note.includes(firstLink));assert.ok(note.includes(two.sessionId));assert.equal(two.blockId,one.blockId);
 const codex=writeMockNodeBin(dir,'codex',`
const rl=require('readline').createInterface({input:process.stdin});
rl.on('line',s=>{const m=JSON.parse(s);if(m.id==null)return;let result={};if(m.method==='thread/start')result={thread:{id:'33333333-3333-4333-8333-333333333333'},model:m.params.model};if(m.method==='turn/start')result={turn:{id:'t'}};process.stdout.write(JSON.stringify({id:m.id,result})+'\\n');if(m.method==='turn/start')setTimeout(()=>process.stdout.write(JSON.stringify({method:'turn/completed',params:{threadId:'33333333-3333-4333-8333-333333333333',turn:{status:'completed'}}})+'\\n'),10)});`);
 plugin.settings.delegate.codex.path=codex;plugin.settings.delegate.codex.transport='terminal';
 const openBefore=opened.length;
 const bg=await d.delegate({file:{path:'task.md'},lines:note.split('\n'),line:0,agent:'codex',destination:'background',newSession:true});await wait(bg);
 assert.equal(opened.length,openBefore,'Codex background does not launch Desktop despite terminal default');
 assert.equal(bg.app,'vscode');

 await Promise.all(ids.map((sid,i)=>d.writeLink({id:'test'+i,agent:'dsh',name:'测试',path:'task.md',lineText:note.split('\n')[0],blockId:'ad-task',newSession:true},sid)));
 for(const sid of [...ids,one.sessionId,two.sessionId])assert.ok(note.includes(sid),'serialized binding keeps '+sid);
 const combined=note;
 await d.writeLink({agent:'dsh',path:'task.md',blockId:'ad-task'},ids[0]);assert.equal(note,combined,'same SID is idempotent');
 await assert.rejects(()=>d.delegate({agent:'antigravity',destination:'desktop'}),/不支持/);
 await assert.rejects(()=>d.delegate({agent:'antigravity',destination:'obsidian'}),/不支持/);
 const cleaned=freshTaskText('- TODO 测试 ^ad-task\n\t- 🔗 旧链接\n\t- 💬 旧结论\n\t- 📄 旧归档\n\t- 手写子任务');assert.equal(cleaned,'- TODO 测试\n\t- 🔗 旧链接\n\t- 💬 旧结论\n\t- 📄 旧归档\n\t- 手写子任务');
 // Saving a transcript links back to the task and leaves its state unchanged.
 const files=new Map([['task.md',{path:'task.md'}]]);
 plugin.app={vault:{getAbstractFileByPath:p=>files.get(p),createFolder:async p=>files.set(p,{path:p}),create:async(p,text)=>{const f={path:p,text};files.set(p,f);return f},read:async f=>f.text,modify:async(f,text)=>f.text=text}};
 const readTask=plugin.readNote,writeTask=plugin.writeNote;
 plugin.readNote=async path=>path==='task.md'?readTask(path):files.get(path).text;
 plugin.writeNote=async(path,text)=>path==='task.md'?writeTask(path,text):(files.get(path).text=text);
 one.conversation=[{role:'user',text:'问题'},{role:'assistant',text:'答案'}];one.state='done';
 plugin.usage.files=new Map();
 const root=note.split('\n')[0],archive=await archiveConversation(plugin,{agent:'claude',sid:one.sessionId});assert.ok(note.includes('[['+archive.path+'|对话归档'));assert.equal(note.split('\n')[0],root);const saved=note;await archiveConversation(plugin,{agent:'claude',sid:one.sessionId});assert.equal(note,saved);
 assert.ok(archive.text.includes('问题'));assert.ok(archive.text.includes('答案'));
 console.log('PASS per-dispatch destinations, real subprocess, preserved multi-session links, concurrent binding, new prompt and archive backlink');
}finally{cleanupDelegatorDir(d,dir)}
});

}

// --- merged from attention.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { attentionReason, AttentionTracker } = await import('../src/core/attention.js');

test("attention", async () => {
assert.equal(attentionReason({state:'needs-approval'}),'需要授权');
assert.equal(attentionReason({state:'wait',lastText:'已完成，请查收。'}),'');
assert.equal(attentionReason({state:'wait',lastText:'请确认是否继续删除这些文件？'}),'需要确认');
assert.equal(attentionReason({state:'running',lastText:'请确认是否继续？'}),'');
assert.equal(attentionReason({state:'wait',lastText:'此前用户说“请确认”。现在已经完成。'}),'');
const tracker = new AttentionTracker();
const job={id:'job',sessionId:'session',agent:'codex',state:'needs-approval'};
assert.equal(tracker.update([job,{sid:'session',agent:'codex',state:'needs-approval'}]).length,1);
assert.equal(tracker.update([job]).length,0);
tracker.update([{...job,state:'running'}]);
assert.equal(tracker.update([job]).length,1);
tracker.update([]);
assert.equal(tracker.update([job]).length,1);
console.log('PASS permission/confirmation detection, duplicate sessions, resolution and repeated requests');
});

}

// --- merged from default-delegate-target.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');



const { DEFAULTS, deepMerge, syncDelegationSettings } = await import("../src/constants.js");
const { pickDefaultDelegateTarget, pickBackgroundDelegateTarget } = await import("../src/delegation/harness-detect.js");
const { defaultTargetState } = await import("../src/ui/settings/delegate.js");
const { openBatchStagedModal } = await import("../src/delegation/staged-queue-controller.js");

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-default-target-"));
const missingCodebuddy = path.join(tmp, "missing-codebuddy");
const fakeCodebuddy = path.join(tmp, "codebuddy");
fs.writeFileSync(fakeCodebuddy, "");
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

function settingsWith(overrides = {}) {
  const s = deepMerge(DEFAULTS, { primaryAgents: ["dsh"], ...overrides });
  s.delegate.workbuddy.path = missingCodebuddy;
  return s;
}

test("default target: an explicitly chosen handoff-only Agent is kept; auto-pick only takes background-capable Agents", () => {
  const s = settingsWith();
  assert.equal(pickDefaultDelegateTarget(s, "teleagent"), "teleagent", "TeleAgent (copy + open handoff) may be the default target");
  assert.equal(pickDefaultDelegateTarget(s, "workbuddy"), "workbuddy", "WorkBuddy without the CLI may still be chosen (it hands off)");
  assert.equal(pickDefaultDelegateTarget(s, "qwenwork"), "dsh", "tracking-only Agents are never a default target");
  s.agents.teleagent = false;
  assert.equal(pickDefaultDelegateTarget(s, "teleagent"), "dsh", "disabled target falls back");
  assert.equal(pickDefaultDelegateTarget(settingsWith({ primaryAgents: [] }), ""), "claude", "auto-pick follows delegate order among background-capable Agents");
});

test("pickBackgroundDelegateTarget: one rule for unattended consumers — handoff-only defaults fall back to the first background-capable Agent", () => {
  const s = settingsWith();
  assert.equal(pickBackgroundDelegateTarget(s, "codex"), "codex");
  assert.equal(pickBackgroundDelegateTarget(s, "teleagent"), "dsh", "TeleAgent default → primary background Agent");
  assert.equal(pickBackgroundDelegateTarget(s, "workbuddy"), "dsh", "WorkBuddy without the CLI → fallback");
  s.delegate.workbuddy.path = fakeCodebuddy;
  assert.equal(pickBackgroundDelegateTarget(s, "workbuddy"), "workbuddy", "WorkBuddy with the CLI runs unattended itself");
  const noPrimary = settingsWith({ primaryAgents: [] });
  for (const id of ["claude", "codex"]) noPrimary.agents[id] = false;
  assert.equal(pickBackgroundDelegateTarget(noPrimary, "teleagent"), "dsh", "first enabled background Agent in delegate order");
});

test("settings load keeps a handoff-only default target instead of resetting it to Claude", () => {
  assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { delegate: { target: "teleagent" } })).delegate.target, "teleagent");
  assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { delegate: { target: "qwenwork" } })).delegate.target, "claude");
  assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { delegate: { target: "nope" } })).delegate.target, "claude");
});

test("default target picker state comes from capabilities, with a visible reason for handoff-only and unavailable Agents", () => {
  assert.deepEqual(defaultTargetState("claude"), { selectable: true, reason: "" });
  assert.deepEqual(defaultTargetState("workbuddy", { path: fakeCodebuddy }), { selectable: true, reason: "" });
  assert.deepEqual(defaultTargetState("workbuddy", { path: missingCodebuddy }), { selectable: true, reason: "没检测到命令行，暂不能后台执行：点把手会复制任务并唤起客户端" });
  assert.deepEqual(defaultTargetState("teleagent"), { selectable: true, reason: "桌面版没有后台接口：点把手会复制任务并唤起客户端" });
  assert.deepEqual(defaultTargetState("qwenwork"), { selectable: false, reason: "只追踪会话，没有委派入口" });
});

test("batch staged dispatch never fans out copy handoffs: items without an explicit @agent use the background rule", async () => {
  const settings = settingsWith({ delegate: { target: "teleagent" } });
  settings.delegate.workbuddy.path = missingCodebuddy;
  const note = "- todo4AI 整理周报\n- todo4AI @teleagent 发给同事\n";
  const file = { path: "note.md", basename: "note" };
  const plugin = {
    settings,
    vaultPath: tmp,
    jobs: {},
    app: { vault: { getAbstractFileByPath: (p) => (p === file.path ? file : null) } },
    readNote: async () => note,
    agentEnabled: (id) => settings.agents[id] !== false || settings.primaryAgents.includes(id),
    defaultTarget: () => pickDefaultDelegateTarget(settings, settings.delegate.target),
  };
  globalThis.__lastModal = null;
  await openBatchStagedModal(plugin, [
    { path: file.path, line: 0, lineText: "- todo4AI 整理周报", agent: "teleagent", hasExplicitAgent: false },
    { path: file.path, line: 1, lineText: "- todo4AI @teleagent 发给同事", agent: "teleagent", hasExplicitAgent: true },
  ]);
  const entries = globalThis.__lastModal?.entries || [];
  assert.deepEqual(entries.map((e) => e.agent), ["dsh", "teleagent"]);
  assert.equal(entries[1].destination, "desktop", "an explicit @teleagent item still hands off as the user asked");
});

}

// --- merged from confirm-send.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { DEFAULT_OBSIDIAN_STUB, loadPluginBundle } = await import('./helpers/load-plugin.mjs');

test("confirm send", async () => {
const domObsidianStub = DEFAULT_OBSIDIAN_STUB.replace(
  /export class Modal \{[\s\S]*?\}\n/,
  `class TestElement {
  constructor(tag = 'div', options = {}) {
    this.tag = tag;
    this.cls = options.cls || '';
    this.text = options.text || '';
    this.textContent = options.text || '';
    this.children = [];
    this.style = { setProperty() {} };
    this.classList = { add() {}, remove() {}, toggle() {} };
    this.ownerDocument = { createElement: (t) => new TestElement(t) };
  }
  addClass() {}
  removeClass() {}
  setAttribute() {}
  appendChild(el) { this.children.push(el); return el; }
  createEl(tag, options) { const el = new TestElement(tag, options); this.children.push(el); return el; }
  createDiv(options) { return this.createEl('div', options); }
  createSpan(options) { return this.createEl('span', options); }
  focus() { this.focused = true; }
  empty() { this.children = []; }
  all() { return [this, ...this.children.flatMap(el => el.all())]; }
}
export class Modal {
  constructor(app) { this.app = app; this.contentEl = new TestElement(); this.modalEl = new TestElement(); }
  open() { this.onOpen?.(); }
  close() { this.closed = true; this.onClose?.(); }
}
`,
);

const { ConfirmSendModal } = await loadPluginBundle(
  "export { ConfirmSendModal } from './src/ui/modals/dialog.js';",
  { obsidianStub: domObsidianStub },
);

let sends = 0;
const open = async () => {
  const modal = new ConfirmSendModal({}, { agent: 'dsh', text: '- 示例任务', path: '日记.md', where: 'model · high' }, destination => {
    sends++;
    assert.equal(destination, 'desktop');
  });
  modal.onOpen();
  await new Promise((r) => setTimeout(r, 10));
  return modal;
};

const modal = await open();
const nodes = modal.contentEl.all();
assert.equal(nodes.filter(el => el.text === '发送').length, 1, 'send appears only once');
assert.equal(nodes.filter(el => el.text === '取消').length, 1, 'cancel appears only once');
assert.equal(nodes.filter(el => el.tag === 'kbd' || el.cls === 'ad-send__keys').length, 0, 'no duplicate shortcut footer');
const buttons = nodes.filter(el => el.tag === 'button');
assert.equal(buttons.length, 2);
assert.ok(buttons[1].focused, 'send retains keyboard focus');
buttons[0].onclick();
assert.ok(modal.closed);
assert.equal(sends, 0, 'cancel never delegates');

const second = await open();
second.contentEl.all().find(el => el.cls === 'ad-btn ad-send__go').onclick();
assert.ok(second.closed);
assert.equal(sends, 1, 'send delegates once');

let staged = 0;
const third = new ConfirmSendModal({}, {
  agent: 'dsh',
  text: '- 示例任务',
  path: '日记.md',
  where: 'model · high',
  wipInfo: { active: 3, limit: 3 },
  onStage: () => { staged++; },
}, () => { sends++; });
third.onOpen();
await new Promise((r) => setTimeout(r, 10));
const thirdButtons = third.contentEl.all().filter(el => el.tag === 'button');
assert.equal(thirdButtons.length, 3, 'WIP limit shows soft stage button alongside cancel and send');
assert.ok(thirdButtons[2].focused, 'send still retains keyboard focus when WIP hint is shown');
thirdButtons[1].onclick();
assert.ok(third.closed);
assert.equal(staged, 1, 'stage button calls onStage');
assert.equal(sends, 1, 'stage button does not delegate');
console.log('PASS confirm send: one action pair, cancel and send behavior, keyboard focus');
});

}

// --- merged from delegation-context.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const J = await import('../src/journal/index.js');
const { blockAt, ancestorLines, delegationText, freshTaskText, hasLink, Delegator } = await import('../src/delegation/delegation.js');
const { aiRecordGroups } = await import('../src/journal/ai-records.js');
const { DEFAULTS, deepMerge } = await import('../src/constants.js');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

const { AutoLog } = await import('../src/journal/autolog.js');
const sid = '11111111-2222-3333-4444-555555555555';
const lines = [
  '- DOING 原始任务 ^ad-parent',
  '  - 💬 AI 分析结果 <!-- ad-turn:original:1 -->',
  '    - 用户补充：采用方案二',
  '      - TODO 验证方案 @codex',
  '        - ❓ 用户改写的验收标准',
  '        - 💬 上次验证结果',
  '    - 另一条讨论分支',
  '  - 💬 其他兄弟记录',
];
const block = blockAt(lines, 3);
const context = ancestorLines(lines, 3);
assert.deepEqual(context, lines.slice(0, 3));
const text = delegationText(lines, block, { newSession: true });
for (const required of ['原始任务', 'AI 分析结果', '用户补充', '验证方案', '用户改写的验收标准', '上次验证结果']) assert.ok(text.includes(required), required);
for (const excluded of ['另一条讨论分支', '其他兄弟记录']) assert.ok(!text.includes(excluded), excluded);
assert.equal(freshTaskText(lines.slice(1, 6).join('\n')), lines.slice(1, 6).join('\n'), 'an AI reply can itself be the new task root');
const d = new Delegator({ settings: deepMerge(DEFAULTS, {}), jobs: {}, vaultPath: '/tmp' });
assert.ok(d.buildPrompt({ block, newSession: true, contextLines: context }).includes('上次验证结果'));
const nestedLink = [...lines.slice(0, 6), `        - 🔗 [Codex](codex://threads/${sid})`];
assert.equal(hasLink(nestedLink, blockAt(nestedLink, 0)), -1, 'a child binding does not bind the parent');
assert.equal(hasLink(nestedLink, blockAt(nestedLink, 3)), 6);
assert.ok(!aiRecordGroups(lines.join('\n'))[0].records.includes(1), 'an AI reply with user descendants is never hidden independently');
const delegated = `    - DELEGATED 💬 AI 分析结果 ^ad-reply\n      - 🔗 [Codex](codex://threads/${sid})`;
assert.equal(J.taskItems(delegated)[0]?.blockId, 'ad-reply', 'a delegated reply owns its own session and results');

const args = { sid, blockId: 'ad-summary', compact: { through: 2, text: '初始总结' } };
let note = J.syncSessionEntry('- DOING 任务 ^ad-summary', args).text;
note = note.replace('初始总结', '用户改写的总结') + '\n\t\t- TODO 在总结下继续验证';
const saved = note;
assert.equal(J.syncSessionEntry(note, args).text, saved, 'same summary never overwrites user edits');
note = J.syncSessionEntry(note, { ...args, compact: { through: 3, text: '下一次总结' } }).text;
assert.ok(note.includes(saved), 'a new summary preserves the prior summary and subtree');
assert.ok(note.includes('下一次总结'));
assert.equal(J.syncSessionEntry(note, { ...args, compact: { through: 3, text: '下一次总结' } }).text, note);
const al = new AutoLog({ settings: deepMerge(DEFAULTS, {}) });
const rec = { key: '🤖 原始标题', label: '🤖 原始标题', blockId: 'ad-title', created: true };
assert.ok(al.autoLine('- DOING 10:00 🤖 用户改写的标题 ^ad-title', rec, { sid, segs: [[60, 120]] }, 'paused').text.includes('用户改写的标题'));

// Exercise the actual UI entry point without starting an agent or opening Obsidian.
const { delegateTarget } = await loadPluginBundle("export { delegateTarget } from './src/notes/delegation.js';");
const target = {
  app: { vault: { getAbstractFileByPath: () => ({ path: 'note.md' }), read: async () => '' } },
  viewForPath: () => null,
};
const auto = '- DOING 🤖 自动记录 ^ad-auto\n  - 💬 可继续的上下文\n  - ⏱ 10:00–11:00';
target.app.vault.read = async () => auto;
assert.ok(!(await delegateTarget(target, { path: 'note.md', line: 0, lineText: auto.split('\n')[0] })).error, 'auto records remain available for delegation');
target.viewForPath = () => ({ getMode: () => 'preview', editor: { getValue() { throw new Error('preview hidden editor is stale'); } } });
assert.ok(!(await delegateTarget(target, { path: 'note.md', line: 0, lineText: auto.split('\n')[0] })).error, 'preview mode reads fresh vault note instead of stale editor');
console.log('PASS accumulated AI context, subtree boundaries, protected summaries and titles, and delegation entry');

const multilines = ['- 项目', '  母块的补充说明', '  ```md', '  - 代码示例，不能当母块', '  ```', '  - 💬 分析结果', '    结果的补充说明', '    - TODO 执行'];
assert.deepEqual(ancestorLines(multilines, 7), multilines.slice(0, 7));
assert.deepEqual(ancestorLines(['- 旧项目', '## 新章节', '  - TODO 独立任务'], 2), [], 'a heading ends the former ancestor chain');
let clockNote = al.autoClock('- DONE 任务 ^ad-clock', '任务', [[60,120]], 'Codex', 0, '', 'ad-clock');
clockNote = clockNote.replace('Codex', 'Codex，用户补充了说明') + '\n\t\t- 用户在用时记录下继续写';
const beforeClock = clockNote;
clockNote = al.autoClock(clockNote, '任务', [[60,180]], 'Codex', 0, '', 'ad-clock');
assert.ok(clockNote.includes(beforeClock), 'clock updates preserve a reused record and its descendants');
const childClock = '- DONE 任务 ^ad-clock\n\t- TODO 子任务\n\t\t- ⏱ 用户写的时间';
assert.ok(al.autoClock(childClock, '任务', [[60,120]], 'Codex', 0, '', 'ad-clock').includes(J.cleanCompletedIdentifiers(childClock)), 'parent statistics never replace a nested task clock');
const editedClock = al.autoClock('- DONE 任务 ^ad-clock', '任务', [[60,120]], 'Codex', 0, '', 'ad-clock').replace('Codex', '用户改过的说明');
assert.ok(al.autoClock(editedClock, '任务', [[60,180]], 'Codex', 0, '', 'ad-clock').includes(editedClock), 'an edited clock without children is retained too');

// A reply delegated as its own task keeps the original turn identity.
let replay = J.syncSessionEntry('- DOING 原任务 ^ad-origin', {sid:'original',blockId:'ad-origin',granularity:'round',rounds:[{n:1,said:'原 AI 结果'}]}).text;
const replyIndex = replay.split('\n').findIndex(line=>line.includes('第1轮：'));
let current = replay;
const writer = new Delegator({settings:deepMerge(DEFAULTS,{}),jobs:{},vaultPath:'/tmp',readNote:async()=>current,writeNote:async(_,text)=>{current=text;},saveSettings(){}});
await writer.writeLink({agent:'codex',path:'note.md',lineText:current.split('\n')[replyIndex],name:'继续处理'},sid);
const original = current;
current=J.syncSessionEntry(current,{sid:'original',blockId:'ad-origin',granularity:'round',rounds:[{n:1,said:'原 AI 结果'}]}).text;
assert.equal(current,original,'parent sync never duplicates or overwrites a delegated reply');
const childId=J.blockIdOf(current.split('\n')[replyIndex]);
current=J.syncSessionEntry(current,{sid,blockId:childId,rounds:[{n:1,ask:'继续验证',said:'子任务验证通过'}]}).text;
assert.ok(current.includes('子任务验证通过') && J.hasRecordedTurn(current,'original',1));
assert.ok(J.width(current.split('\n').find(line=>line.includes('子任务验证通过')))>J.width(current.split('\n')[replyIndex]),'new results belong under the delegated reply');

const { buildDecorations } = await loadPluginBundle("export { buildDecorations } from './src/ui/editor/editor.js';");
const decorOpts = {
  BuilderClass: class { constructor() { this.ranges = []; } add(from, to, spec) { this.ranges.push(spec); } finish() { return this.ranges; } },
  DecorationClass: { widget: x => x },
  GripClass: class { constructor() { this.grip = true; } },
  PillClass: class {},
};
const decorate = (view, pluginObj) => buildDecorations(view, pluginObj, decorOpts);
const record='  - 💬 可再次委派的 AI 结果';
const view={state:{field:()=>({file:{path:'note.md'}}),doc:{lineAt:()=>({number:1,from:0,to:record.length,text:record})},selection:{main:{empty:true,head:0}}},visibleRanges:[{from:0,to:record.length}]};
assert.ok(decorate(view,{settings:{showEditorPills:true},_lastEditor:view,lineMap:()=>({sessionByParent:new Map()}),jobAtLine(){}}).some(item=>item.widget.grip),'reply lines expose the real paper-plane entry');
console.log('PASS nested reply delegation, parent/child writeback and AI reply paper plane');

const bgLine = '- DOING 后台任务 ^ad-background';
const bgView = {state:{field:()=>({file:{path:'note.md'}}),doc:{lineAt:()=>({number:1,from:0,to:bgLine.length,text:bgLine})},selection:{main:{empty:false,head:0}}},visibleRanges:[{from:0,to:bgLine.length}]};
const bgJob = {id:'background',destination:'background',state:'running',sessionId:'bg-session'};
let owns = false;
const bgPlugin = {settings:{showEditorPills:true},lineMap:()=>({sessionByParent:new Map()}),jobAtLine:()=>bgJob,nautilusOwnsLine:()=>owns};
assert.equal(decorate(bgView,bgPlugin).length,1,'background execution has one fallback progress widget');
owns=true;
assert.equal(decorate(bgView,bgPlugin).length,0,'a matching parent progress row suppresses the fallback');
owns=false;bgJob.state='done';
assert.equal(decorate(bgView,bgPlugin).length,0,'completed background answers have no lingering status pill');
bgJob.destination='desktop';
assert.equal(decorate(bgView,bgPlugin).length,1,'desktop sessions keep their existing pill');
console.log('PASS background progress: one provider, no finished pill, desktop behavior preserved');

test("草稿链接：从任务块子树里找出派发草稿，后者优先", async () => {
  const { findDraftLink } = await import("../src/delegation/delegation.js");
  const lines = [
    "- TODO 做事 ^ad-x",
    "\t- 📝 [[Agent Deck/派发/2026-11-18-a|派发草稿]]",
    "\t- 📝 [[Agent Deck/派发/2026-11-18-b]]",
    "- TODO 别的",
  ];
  assert.equal(findDraftLink(lines, { start: 0, end: 2 }), "Agent Deck/派发/2026-11-18-b", "后出现的优先");
  assert.equal(findDraftLink(lines, { start: 3, end: 3 }), "", "别的块不串");
  assert.equal(findDraftLink(lines, null), "");
  assert.equal(findDraftLink(["[[]]"], { start: 0, end: 0 }), "");
});

test("载荷命名：有块号按块号命名（同一任务只保留一份），无块号带时间戳", async () => {
  const { Delegator } = await import("../src/delegation/delegation.js");
  const d = Object.create(Delegator.prototype);
  const withBlock = d.payloadName({ date: "2026-11-18", time: "051234", name: "整理视频链接", anchor: "ad-wb-abc123" });
  const same = d.payloadName({ date: "2026-11-19", time: "090000", name: "整理视频链接", anchor: "ad-wb-abc123" });
  assert.match(withBlock, /^2026-11-18-ad-wb-abc123-/);
  assert.equal(withBlock.split("-").slice(3).join("-"), same.split("-").slice(3).join("-"), "同块号 → 同一身份");
  assert.notEqual(withBlock, same, "但日期不同会换文件");
  const noBlock = d.payloadName({ date: "2026-11-18", time: "051234", name: "x" });
  assert.match(noBlock, /^2026-11-18-051234-/);
});

test("光标所在的不带列表标记的普通段落也能当一项发出去", async () => {
  const { blockAt, paragraphBlock, delegationText } = await import("../src/delegation/delegation.js");
  const lines = ["# 小标题", "", "普通段落一行。", "", "- TODO 下面一条任务", "  - 💬 记录"];
  assert.equal(blockAt(lines, 2), null, "普通段落没有子块，blockAt 不认");
  const para = paragraphBlock(lines, 2);
  assert.deepEqual(para, { start: 2, end: 2, indent: 0, text: "普通段落一行。" });
  assert.ok(delegationText(lines, para).includes("普通段落一行。"));
  assert.equal(paragraphBlock(lines, 3), null, "空行不出任务");
  assert.equal(paragraphBlock(lines, 4), null, "列表项交给 blockAt");
  assert.equal(paragraphBlock(lines, -1), null);
  assert.equal(paragraphBlock(lines, 99), null);
});

}

// --- merged from project-dispatch.test.mjs ---
{
// Project-folder dispatch: the resolved folder must reach the runner, not just the job record.
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { createRequire } = await import('node:module');
const { Delegator, ancestorLines, buildWindowsPowerShellLauncher, psSingleQuote } = await import('../src/delegation/delegation.js');
const { parseCodexTrustedDirs, resetLoginShellPathCache, resolveWindowsTerminalCli } = await import('../src/delegation/runners.js');
const { DEFAULTS, deepMerge } = await import('../src/constants.js');
const { writeMockNodeBin } = await import('./helpers/mock-cli.mjs');

test("project dispatch", async () => {
const req = createRequire(import.meta.url);
globalThis.require = (s) => s === 'electron' ? { shell: { openExternal() {} } } : req(s);

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-project-dispatch-'));
const vault = path.join(root, 'vault');
const project = path.join(root, 'demo-project');
const explicitProject = path.join(root, 'explicit-project');
for (const dir of [vault, project, explicitProject]) fs.mkdirSync(dir, { recursive: true });
const cwdFile = path.join(root, 'ran-in.txt');
const bin = writeMockNodeBin(root, 'claude', `
require('fs').writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());
process.stdout.write('完成');
`);

let note = '- [[demo]]\n\t- TODO 只做这一项\n';
const plugin = {
  settings: deepMerge(DEFAULTS, {}),
  jobs: {},
  vaultPath: vault,
  usage: { meta: new Map() },
  saved: 0,
  saveSettings() { this.saved++; },
  saveJobs() {},
  refreshUI() {},
  notice() {},
  readNote: async () => note,
  writeNote: async (p, text) => { note = text; },
  agentEnabled: () => true,
  modelsFor: () => [],
  defaultModel: () => '',
};
Object.assign(plugin.settings.delegate.claude, { path: bin, cwd: "", autoTrustedCwd: false, openDesktop: false, useBackground: false });
plugin.settings.autoWriteResult = false;
plugin.settings.projectFolders = { demo: project };

const d = new Delegator(plugin);
const lines = () => note.split('\n');
const wait = async (job) => {
  for (let i = 0; i < 400 && ['starting', 'running'].includes(job.state); i++) await new Promise((r) => setTimeout(r, 10));
  assert.equal(job.state, 'done');
};
const real = (p) => fs.realpathSync(p);
const norm = (p) => String(p || '').replace(/\\/g, '/');
const ranIn = () => fs.realpathSync(fs.readFileSync(cwdFile, 'utf8'));

try {
  // A [[demo]] ancestor link selects the registered folder for an ordinary dispatch.
  const auto = await d.delegate({ file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude', destination: 'background' });
  await wait(auto);
  assert.equal(auto.cwd, norm(project));
  assert.equal(auto.project, 'demo');
  assert.equal(ranIn(), real(project), 'the runner really started in the project folder');
  assert.deepEqual(ancestorLines(lines(), 1), ['- [[demo]]']);
  assert.ok(plugin.settings.noteDispatchSessions?.[auto.sessionId], 'ordinary-note dispatch is marked for autoLog to skip');

  // An explicit folder wins and is remembered under the given project name.
  const explicit = await d.delegate({
    file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude',
    destination: 'background', cwd: explicitProject, projectName: '显式项目', newSession: true,
  });
  await wait(explicit);
  assert.equal(explicit.cwd, norm(explicitProject));
  assert.equal(explicit.project, '显式项目');
  assert.equal(ranIn(), real(explicitProject));
  assert.equal(plugin.settings.projectFolders['显式项目'], norm(explicitProject), 'explicit folder is remembered');
  assert.ok(plugin.saved >= 1);

  // The note's project outranks the per-agent default cwd.
  plugin.settings.delegate.claude.cwd = explicitProject;
  plugin.settings.projectFolders = { demo: project };
  const priority = await d.delegate({ file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude', destination: 'background', newSession: true });
  await wait(priority);
  assert.equal(priority.cwd, norm(project), 'note project wins over delegate.claude.cwd');
  assert.equal(ranIn(), real(project));
  plugin.settings.delegate.claude.cwd = '';

  // Turning the automatic lookup off keeps the vault root.
  plugin.settings.autoProjectFolder = false;
  const off = await d.delegate({ file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude', destination: 'background', newSession: true });
  await wait(off);
  assert.equal(norm(off.cwd), norm(vault));
  assert.equal(ranIn(), real(vault));
  plugin.settings.autoProjectFolder = true;

  // explicitVault: true overrides delegate[agent].cwd and note project links.
  plugin.settings.delegate.claude.cwd = explicitProject;
  const forcedVault = await d.delegate({
    file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude',
    destination: 'background', explicitVault: true, fromDialog: true, newSession: true,
  });
  await wait(forcedVault);
  assert.equal(norm(forcedVault.cwd), norm(vault));
  assert.equal(forcedVault.project, '');
  assert.equal(ranIn(), real(vault), 'explicitVault forces runner to execute inside vaultPath');
  plugin.settings.delegate.claude.cwd = '';

  // Non-existent explicit cwd fails fast with clear error instead of ENOENT from runner.
  await assert.rejects(
    () => d.delegate({
      file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'claude',
      destination: 'background', cwd: path.join(root, 'does-not-exist'), newSession: true,
    }),
    /工作目录不存在/,
  );

  // handoffCli resolves registered project folders and passes Codex -C + --add-dir vault.
  plugin.settings.delegate.codex.path = process.platform === 'win32' ? process.execPath : bin;
  const termCalls = [];
  d.openTerminal = async (cmd, cwd, ...rest) => { termCalls.push({ cmd, cwd, rest }); return 'terminal'; };
  const handoffJob = await d.handoffCli({
    file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true,
  });
  assert.equal(handoffJob.cwd, norm(project));
  assert.equal(handoffJob.project, 'demo');
  assert.equal(termCalls.length, 1);
  assert.equal(termCalls[0].cwd, norm(project));
  if (process.platform === 'win32') {
    const psMatch = /-File "([^"]+\.ps1)"/.exec(termCalls[0].cmd);
    assert.ok(psMatch, 'win32 handoffCli generates a PowerShell launcher script');
    const psNorm = fs.readFileSync(psMatch[1], 'utf8').replace(/\\/g, '/');
    assert.ok(psNorm.includes("'-C', '" + norm(project) + "'"), 'win32 codex handoffCli sets -C project cwd in ps1');
    assert.ok(psNorm.includes("'--add-dir', '" + norm(vault) + "'"), 'win32 codex handoffCli includes --add-dir vaultPath in ps1');
  } else {
    assert.ok(termCalls[0].cmd.includes(`-C '${norm(project)}'`), 'codex handoffCli sets -C project cwd');
    assert.ok(termCalls[0].cmd.includes(`--add-dir '${norm(vault)}'`), 'codex handoffCli includes --add-dir vaultPath');
  }

  const handoffOptions = { file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true };
  const priorJobIds = Object.keys(d.jobs);
  const brokenPath = path.join(root, 'missing-codex');
  plugin.settings.delegate.codex.path = brokenPath;
  await assert.rejects(() => d.handoffCli(handoffOptions), /找不到 Codex CLI/);
  assert.equal(termCalls.length, 1, 'missing CLI must not open a terminal');
  plugin.settings.delegate.codex.path = process.platform === 'win32' ? process.execPath : bin;
  d.openTerminal = async () => '';
  await assert.rejects(() => d.handoffCli(handoffOptions), /无法打开终端/);
  assert.deepEqual(Object.keys(d.jobs), priorJobIds, 'failed terminal handoffs must not leave pending jobs');

  // continueSession recovers gracefully when a job's previous cwd was removed on disk.
  const goneDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-gone-'));
  fs.rmSync(goneDir, { recursive: true, force: true });
  const notices = [];
  plugin.notice = (msg) => notices.push(msg);
  const contBin = writeMockNodeBin(root, 'dsh-cont', `
const fs = require('fs');
const rl = require('readline').createInterface({ input: process.stdin });
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
fs.writeFileSync(${JSON.stringify(cwdFile)}, process.cwd());
rl.on('line', (line) => {
  const m = JSON.parse(line);
  if (m.method === 'initialize') return send({ id: m.id, result: { agentCapabilities: { sessionCapabilities: { resume: {} } } } });
  if (m.method === 'session/resume' || m.method === 'session/new') return send({ id: m.id, result: { sessionId: m.params.sessionId || 'sid-gone-dir', configOptions: [] } });
  if (m.method === 'session/prompt') {
    send({ method: 'session/update', params: { sessionId: 'sid-gone-dir', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '续聊成功' } } } });
    return send({ id: m.id, result: { stopReason: 'end_turn' } });
  }
  if (m.id != null) send({ id: m.id, result: {} });
});
`);
  plugin.settings.delegate.dsh.path = contBin;
  const contJob = await d.continueSession({
    agent: 'dsh', sid: 'sid-gone-dir', cwd: goneDir, path: 'task.md',
  }, '继续执行');
  await wait(contJob);
  assert.equal(contJob.cwd, norm(project), 'continueSession falls back to note project when old cwd disappeared');
  assert.equal(ranIn(), real(project));
  assert.ok(notices.some((m) => /原工作目录不存在/.test(m)), 'notifies user when recovering from missing cwd');

  // Windows PowerShell UTF-8 launcher escaping & Codex TOML trusted-dirs parsing
  assert.equal(psSingleQuote("it's $var %TEMP%"), "'it''s $var %TEMP%'");
  const psScript = buildWindowsPowerShellLauncher({
    bin: 'C:\\Program Files\\Codex\\codex.exe',
    preArgs: ['exec', '--model', "o'3"],
    taskFile: 'C:\\Users\\陈\\AppData\\Local\\Temp\\prompt.txt',
    postArgs: ['--full'],
  });
  assert.equal(psScript.charCodeAt(0), 0xfeff, 'Windows PowerShell must detect UTF-8 in launcher source');
  assert.match(psScript, /\[Console\]::InputEncoding/);
  assert.match(psScript, /\[System\.IO\.File\]::ReadAllText\('C:\\Users\\陈\\AppData\\Local\\Temp\\prompt\.txt'/);
  assert.ok(psScript.includes("[Diagnostics.ProcessStartInfo]::new('C:\\Program Files\\Codex\\codex.exe')"));
  assert.ok(psScript.includes("@('exec', '--model', 'o''3', $taskText, '--full')"));
  assert.ok(psScript.includes(String.raw`(\\+)\z`), 'PowerShell native arg escaper anchors trailing backslashes at end of string');

  // resolveWindowsTerminalCli resolves sibling .exe pass-throughs, cmd-shim 6.0.3 & main, and rejects custom batch scripts.
  {
    const winDir = path.join(root, 'win-cli');
    const nodeDir = path.join(root, 'win-node');
    const pkgDir = path.join(winDir, 'node_modules', 'demo');
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.mkdirSync(nodeDir, { recursive: true });
    const nativeExe = path.join(winDir, 'codex.exe');
    const entryJs = path.join(pkgDir, 'cli.js');
    const pathNodeExe = path.join(nodeDir, 'node.exe');
    fs.writeFileSync(nativeExe, '');
    fs.writeFileSync(entryJs, '');
    fs.writeFileSync(pathNodeExe, '');

    assert.deepEqual(resolveWindowsTerminalCli(nativeExe, { platform: 'win32' }), { bin: nativeExe, prefix: [] });

    const directNoSlash = path.join(winDir, 'direct1.cmd');
    fs.writeFileSync(directNoSlash, '@echo off\r\n"%~dp0codex.exe" %*\r\n');
    assert.deepEqual(resolveWindowsTerminalCli(directNoSlash, { platform: 'win32' }), { bin: nativeExe, prefix: [] });

    const directWithSlash = path.join(winDir, 'direct2.cmd');
    fs.writeFileSync(directWithSlash, '@echo off\r\n"%~dp0\\codex.exe" %*\r\n');
    assert.deepEqual(resolveWindowsTerminalCli(directWithSlash, { platform: 'win32' }), { bin: nativeExe, prefix: [] });

    const shim603 = path.join(winDir, 'demo-603.cmd');
    fs.writeFileSync(shim603, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      '  SET PATHEXT=%PATHEXT:;.JS;=;%',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\node_modules\\demo\\cli.js" %*',
      '',
    ].join('\r\n'));
    assert.deepEqual(
      resolveWindowsTerminalCli(shim603, { platform: 'win32', pathDirs: [nodeDir] }),
      { bin: pathNodeExe, prefix: [entryJs] },
      'cmd-shim 6.0.3 layout resolves PATH node.exe and target script',
    );

    const shimMain = path.join(winDir, 'demo-main.cmd');
    fs.writeFileSync(shimMain, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\demo\\cli.js" %*',
      '',
    ].join('\r\n'));
    const localNodeExe = path.join(winDir, 'node.exe');
    fs.writeFileSync(localNodeExe, '');
    assert.deepEqual(
      resolveWindowsTerminalCli(shimMain, { platform: 'win32', pathDirs: [nodeDir] }),
      { bin: localNodeExe, prefix: [entryJs] },
      'cmd-shim main layout prefers sibling node.exe over PATH',
    );

    const prefixedCustom = path.join(winDir, 'prefixed.cmd');
    fs.writeFileSync(prefixedCustom, [
      '@ECHO off',
      'SET EXTRA=1',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & set PATHEXT=%PATHEXT:;.JS;=;% & "%_prog%"  "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'));
    assert.equal(resolveWindowsTerminalCli(prefixedCustom, { platform: 'win32', pathDirs: [nodeDir] }), null);

    const customBatch = path.join(winDir, 'custom.bat');
    fs.writeFileSync(customBatch, '@echo off\r\necho custom\r\n"%~dp0codex.exe" %*\r\n');
    assert.equal(resolveWindowsTerminalCli(customBatch, { platform: 'win32', pathDirs: [nodeDir] }), null);

    const shimFlags = path.join(winDir, 'demo-flags.cmd');
    fs.writeFileSync(shimFlags, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" --no-warnings --max-old-space-size=4096 "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'));
    assert.deepEqual(
      resolveWindowsTerminalCli(shimFlags, { platform: 'win32', pathDirs: [nodeDir] }),
      { bin: localNodeExe, prefix: ['--no-warnings', '--max-old-space-size=4096', entryJs] },
      'cmd-shim with safe Node interpreter flags preserves flags ahead of entry script',
    );

    const shimChained = path.join(winDir, 'demo-chained.cmd');
    fs.writeFileSync(shimChained, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" --no-warnings & echo evil "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'));
    assert.equal(resolveWindowsTerminalCli(shimChained, { platform: 'win32', pathDirs: [nodeDir] }), null);

    const shimEval = path.join(winDir, 'demo-eval.cmd');
    fs.writeFileSync(shimEval, [
      '@ECHO off',
      'GOTO start',
      ':find_dp0',
      'SET dp0=%~dp0',
      'EXIT /b',
      ':start',
      'SETLOCAL',
      'CALL :find_dp0',
      'IF EXIST "%dp0%\\node.exe" (',
      '  SET "_prog=%dp0%\\node.exe"',
      ') ELSE (',
      '  SET "_prog=node"',
      ')',
      'endLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%" -e evil "%dp0%\\node_modules\\demo\\cli.js" %*',
    ].join('\r\n'));
    assert.equal(resolveWindowsTerminalCli(shimEval, { platform: 'win32', pathDirs: [nodeDir] }), null);
  }

  if (process.platform !== 'win32') {
    const loginBinDir = path.join(root, 'login-shell-bin');
    fs.mkdirSync(loginBinDir, { recursive: true });
    const bareName = 'my-login-codex';
    const bareBin = path.join(loginBinDir, bareName);
    fs.writeFileSync(bareBin, '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    const mockShell = path.join(root, 'mock-login-shell.sh');
    fs.writeFileSync(mockShell, `#!/bin/sh\nprintf "__AD_PATH__%s__AD_PATH__" ${JSON.stringify(loginBinDir)}\n`, { mode: 0o755 });

    const prevShell = process.env.SHELL;
    const prevTerm = d.openTerminal;
    const prevCodexPath = plugin.settings.delegate.codex.path;
    const loginCalls = [];
    process.env.SHELL = mockShell;
    resetLoginShellPathCache();
    d.openTerminal = async (cmd, cwd) => { loginCalls.push({ cmd, cwd }); return 'terminal'; };
    try {
      plugin.settings.delegate.codex.path = bareName;
      const loginJob = await d.handoffCli({
        file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true,
      });
      assert.equal(loginCalls.length, 1);
      assert.ok(loginCalls[0].cmd.includes(bareBin), 'handoffCli resolves bare CLI name from login-shell PATH');
      assert.ok(loginJob.id);

      // Directory path or missing explicit path must still be rejected immediately.
      plugin.settings.delegate.codex.path = loginBinDir;
      await assert.rejects(() => d.handoffCli({
        file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true,
      }), /找不到 Codex CLI/);
      plugin.settings.delegate.codex.path = path.join(root, 'missing', bareName);
      await assert.rejects(() => d.handoffCli({
        file: { path: 'task.md' }, lines: lines(), line: 1, agent: 'codex', newSession: true,
      }), /找不到 Codex CLI/);
    } finally {
      if (prevShell === undefined) delete process.env.SHELL;
      else process.env.SHELL = prevShell;
      resetLoginShellPathCache();
      d.openTerminal = prevTerm;
      plugin.settings.delegate.codex.path = prevCodexPath;
    }
  }

  const parsedTrusted = parseCodexTrustedDirs([
    '[projects."C:\\\\work\\\\My Repo"]',
    'trust_level = "trusted"',
    "[projects.'D:\\另一项目']",
    'trust_level = "trusted"',
    '[projects."C:\\\\untrusted"]',
    'trust_level = "untrusted"',
  ].join('\n'));
  assert.deepEqual(parsedTrusted, ['C:\\work\\My Repo', 'D:\\另一项目']);

  console.log('PASS project dispatch: auto link folder, explicit folder + memory, explicitVault, handoffCli, continueSession recovery');
} finally {
  clearTimeout(d._saveT);
  fs.rmSync(root, { recursive: true, force: true });
}
});

}
