import test from "node:test";
import assert from 'node:assert/strict';
import {register} from 'node:module';

test("task status", async () => {
register('data:text/javascript,'+encodeURIComponent(`export async function resolve(s,c,n){if(s==='obsidian')return {url:'data:text/javascript,export class Notice{};export class Menu{constructor(){(globalThis.__statusMenus ||= []).push(this);this.items=[];this.entries=[];this.useNativeMenu=true;const classes=new Set();this.dom={classes,classList:{add(c){classes.add(c)}}}}setUseNativeMenu(v){this.useNativeMenu=v;return this}addItem(fn){const attrs={};const i={dom:{attrs,setAttribute(k,v){attrs[k]=v}},setTitle(v){this.title=v;return this},setChecked(){return this},setDisabled(){return this},onClick(fn){this.click=fn;return this}};fn(i);this.items.push(i);this.entries.push(i);return this}addSeparator(){this.entries.push({separator:true});return this}showAtPosition(){}};export class MarkdownView{};',shortCircuit:true};return n(s,c)}`));
const {replaceTaskStatus,locateStatusTask,suggestedStatus,applyStatusChoice}=await import('../src/ui/keyword/task-status.js');
const {JournalSync}=await import('../src/journal/sync.js');
const {AutoLog}=await import('../src/journal/autolog.js');
const J=await import('../src/journal/index.js');
const sid='11111111-2222-3333-4444-555555555555';
let note=`- DOING task ^ad-status\n  - 🔗 [Codex](codex://threads/${sid})\n  - 💬 old result`;
const settings={manualTaskStates:{}};
const usage={meta:new Map([[sid,{state:'run'}]]),archived:new Set(),archivedClaude:new Set(),summary:()=>null};
const p={settings,usage,viewForPath:()=>null,app:{vault:{getAbstractFileByPath:()=>({}),async process(f,fn){note=fn(note)}}},saveSettings:async()=>{},refreshUI(){}};
const target={path:'test.md',raw:note.split('\n')[0]};
await applyStatusChoice(p,target,'PAUSED');
assert.ok(note.startsWith('- PAUSED')&&settings.manualTaskStates['ad-status']);
const sync=new JournalSync(p);
assert.equal(sync.keywords(note),note,'AI running state must not override a manual pause');
usage.archived.add(sid);
assert.equal(sync.keywords(note),note,'archive also respects the explicit manual override');
const auto=new AutoLog(p);
assert.equal(auto.autoLine(note,{key:'task',blockId:'ad-status'},{sid},'doing').text,note,'AutoLog follows the same manual policy');
usage.archived.clear();
await applyStatusChoice(p,target,null);
assert.ok(note.startsWith('- DOING')&&!settings.manualTaskStates['ad-status']);
usage.meta.get(sid).state='wait';assert.ok(sync.keywords(note).startsWith('- TOREVIEW'),'automatic following resumes');
assert.equal(replaceTaskStatus('  2. [ ] TODO text ^id','DONE'),'  2. [x] DONE text ^id');
assert.equal(replaceTaskStatus('- MAYBE custom','TODO'),'- TODO custom');
assert.equal(replaceTaskStatus('- todo text','DONE'),'- DONE text');
assert.equal(replaceTaskStatus('  2. [ ] doing text ^id','DONE'),'  2. [x] DONE text ^id');
assert.equal(replaceTaskStatus('- hello world','TODO'),null);
assert.equal(replaceTaskStatus('- Todo text','DONE'),null);
assert.equal(locateStatusTask('- TODO duplicate\n- TODO duplicate',{raw:'- TODO duplicate'}),-1,'ambiguous tasks are not edited');
assert.equal(locateStatusTask('```\n- TODO example\n```',{raw:'- TODO example'}),-1,'code examples are never changed');
const other='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';usage.meta.set(other,{state:'run'});
assert.equal(suggestedStatus(settings,usage,note+`\n  - 🔗 [Codex](codex://threads/${other})`,0),'DOING');
const before=note;const old=settings.manualTaskStates['ad-status'];
p.app.vault.process=async(f,fn)=>{fn(note);throw new Error('test conflict')};
await assert.rejects(applyStatusChoice(p,target,'DONE'),/test conflict/);
assert.equal(note,before);assert.equal(settings.manualTaskStates['ad-status'],old,'failed edits roll back the lock');
assert.ok(J.isManualTask({manualTaskStates:{'ad-status':'PAUSED'}},target.raw));
console.log('PASS manual status, automatic resume, AutoLog/archive protection and safe task location');

{
 const {registerTaskStatusMenu}=await import('../src/ui/keyword/task-status.js');
 globalThis.document={};const handlers={};
 const token={dataset:{taskKeyword:'DOING'},closest(selector){return selector==='[data-task-keyword]'?this:null},getBoundingClientRect:()=>({left:10,bottom:20})};
 const cm={dom:{contains:el=>el===token},posAtDOM:()=>0,state:{doc:{toString:()=>note,lineAt:()=>({number:1,text:note.split('\n')[0]})}}};
 p.app.workspace={iterateAllLeaves(fn){fn({view:{file:{path:'test.md'},editor:{cm}}})}};
 p.app.plugins={plugins:{tasks:{settings:{additionalInactiveKeywords:['MAYBE','TODOFORAI','TODO4AI','TODO2AI','TODOTOAI','NOW']}}}};
 p.readNote=async()=>note;p.registerDomEvent=(el,type,fn)=>handlers[type]=fn;p.registerMarkdownPostProcessor=()=>{};
 registerTaskStatusMenu(p);
 let stopped=false;handlers.click({target:token,button:0,clientX:10,clientY:20,preventDefault(){},stopImmediatePropagation(){stopped=true}});
 await new Promise(r=>setTimeout(r,0));assert.ok(stopped,'keyword clicks must not reach the Query handler');
 const menu=globalThis.__statusMenus.at(-1);
 assert.equal(menu.useNativeMenu, false, "status menu disables native menu so CSS colors render");
 assert.ok(menu.dom.classes.has("ad-status-menu"), "status menu gets ad-status-menu class");
 const actualLayout = menu.entries.map((entry) => (entry.separator ? "---" : entry.title));
 assert.deepEqual(actualLayout.slice(1, -1), [
   "---",
   "TODO",
   "DOING",
   "PAUSED",
   "DONE",
   "---",
   "CANCELLED",
   "FAILED",
   "SUSPENDED",
   "---",
   "LATER",
   "WAITING",
   "---",
   "AI 状态",
   "---",
 ]);
 assert.match(actualLayout.at(-1), /恢复自动跟随|Resume automatic status/);
 const topKeywords = ["TODO", "DOING", "PAUSED", "DONE", "CANCELLED", "FAILED", "SUSPENDED", "LATER", "WAITING"];
 for (const item of menu.items) {
   if (topKeywords.includes(item.title)) {
     assert.equal(item.dom.attrs["data-ad-kw"], item.title, `${item.title} carries color attribute`);
   } else {
     assert.equal(item.dom.attrs["data-ad-kw"], undefined, `${item.title} has no keyword color attribute`);
   }
 }
 const aiMenuEntry = menu.items.find((i) => /AI 状态|AI states/.test(i.title));
 assert.ok(aiMenuEntry, "only the AI states submenu exists");
 aiMenuEntry.click();
 const aiSubmenu = globalThis.__statusMenus.at(-1);
 assert.equal(aiSubmenu.useNativeMenu, false, "AI states submenu disables native menu");
 assert.ok(aiSubmenu.dom.classes.has("ad-status-menu"), "AI states submenu gets ad-status-menu class");
 const aiSubmenuOptions = aiSubmenu.items.map((i) => i.title);
 assert.deepEqual(aiSubmenuOptions, J.AGENT_KWS);
 for (const item of aiSubmenu.items) {
   assert.equal(item.dom.attrs["data-ad-kw"], item.title, `${item.title} carries color attribute in AI submenu`);
 }
 const allRenderedTitles = [...menu.items.map((i) => i.title), ...aiSubmenuOptions];
 for (const removed of ["WAIT", "IN-PROGRESS", "CANCELED", "TODOFORAI", "TODO4AI", "TODO2AI", "TODOTOAI", "NOW", "MAYBE", "等待与稍后", "Waiting and later", "其他关键词", "Other keywords"]) {
   assert.ok(!allRenderedTitles.includes(removed), `removed item ${removed} must not appear in status menu`);
 }
 delete globalThis.document;delete globalThis.__statusMenus;
}

{
  const { setTaskLineStatus, selectedTaskLines, applyBatchStatusChoice, registerTaskStatusMenu } = await import('../src/ui/keyword/task-status.js');
  // setTaskLineStatus handles plain bullets, checkboxes, known keywords, and clearing without eating plain uppercase words like API.
  assert.equal(setTaskLineStatus('- API 设计', 'TODO'), '- TODO API 设计');
  assert.equal(setTaskLineStatus('- [ ] API 设计', 'DOING'), '- [/] DOING API 设计');
  assert.equal(setTaskLineStatus('- DOING API 设计', 'DONE'), '- DONE API 设计');
  assert.equal(setTaskLineStatus('- [x] DONE 任务', ''), '- [ ] 任务');
  assert.equal(setTaskLineStatus('- todo 任务', 'DONE'), '- DONE 任务');
  assert.equal(setTaskLineStatus('- [x] done 任务', ''), '- [ ] 任务');
  assert.equal(setTaskLineStatus('- api 设计', 'TODO'), '- TODO api 设计');
  assert.equal(setTaskLineStatus('- Done 任务', 'TODO'), '- TODO Done 任务');
  assert.equal(setTaskLineStatus('- 任务', 'todo4AI'), '- todo4AI 任务');
  assert.equal(replaceTaskStatus('- todo4AI 任务', 'DOING'), '- DOING 任务');

  // Batch update across multiple selected blocks (mixed AI + manual + plain + nested record lines skipped).
  const batchLines = [
    '- DOING 任务甲 ^ad-b1',
    `  - 🔗 [Codex](codex://threads/${sid})`,
    '  - 💬 结论甲',
    '- [ ] 任务乙',
    '- API 规划 ^ad-b3',
  ];
  let batchText = batchLines.join('\n');
  const makeDoc = (str) => {
    const arr = str.split('\n');
    const starts = [];
    let off = 0;
    for (const l of arr) { starts.push(off); off += l.length + 1; }
    return {
      length: str.length,
      lines: arr.length,
      toString: () => str,
      line(n) { const from = starts[n - 1]; return { number: n, from, to: from + arr[n - 1].length, text: arr[n - 1] }; },
      lineAt(pos) {
        let idx = arr.length - 1;
        for (let i = 0; i < starts.length; i++) if (pos >= starts[i]) idx = i;
        return this.line(idx + 1);
      },
    };
  };
  let doc = makeDoc(batchText);
  const picked = selectedTaskLines(doc, { ranges: [{ from: 0, to: batchText.length }] });
  assert.deepEqual(picked, [0, 3, 4], 'selects all three root blocks while ignoring 🔗 and 💬 children');

  let txCount = 0;
  const fakeEditor = {
    getValue: () => batchText,
    transaction({ changes }) {
      txCount += 1;
      for (const c of changes) {
        const lines = batchText.split('\n');
        const fromOff = lines.slice(0, c.from.line).reduce((s, l) => s + l.length + 1, 0) + c.from.ch;
        const toOff = lines.slice(0, c.to.line).reduce((s, l) => s + l.length + 1, 0) + c.to.ch;
        batchText = batchText.slice(0, fromOff) + c.text + batchText.slice(toOff);
        doc = makeDoc(batchText);
      }
    },
    cm: {
      dom: { contains: () => false },
      state: { get doc() { return doc; }, selection: { ranges: [{ from: 0, to: batchText.length }], main: { head: 0 } } },
    },
  };
  const batchPlugin = {
    settings: { manualTaskStates: {} },
    usage,
    app: { plugins: { plugins: {} }, workspace: { iterateAllLeaves() {} } },
    saveSettings: async () => {},
    refreshUI() {},
  };
  const count = await applyBatchStatusChoice(batchPlugin, fakeEditor, picked, 'PAUSED');
  assert.equal(count, 3);
  assert.equal(txCount, 1, 'entire batch applies in a single undoable editor transaction');
  assert.deepEqual(batchText.split('\n')[0], '- PAUSED 任务甲 ^ad-b1');
  assert.deepEqual(batchText.split('\n')[3], '- [ ] PAUSED 任务乙');
  assert.deepEqual(batchText.split('\n')[4], '- PAUSED API 规划 ^ad-b3');
  assert.equal(batchPlugin.settings.manualTaskStates['ad-b1'], 'PAUSED');
  assert.equal(batchPlugin.settings.manualTaskStates['ad-b3'], 'PAUSED');

  // Marking batch DONE flips checkboxes and preserves internal ^ad-* IDs inside the 10m grace window (cleans after 10m).
  const batchT0 = 1_700_000_000_000;
  const doneCount = await applyBatchStatusChoice(batchPlugin, fakeEditor, [0, 3, 4], 'DONE', { now: batchT0 });
  assert.equal(doneCount, 3);
  assert.ok(batchText.includes('- DONE 任务甲 ^ad-b1\n'));
  assert.ok(batchText.includes('- [x] DONE 任务乙\n'));
  assert.ok(batchText.endsWith('- DONE API 规划 ^ad-b3'));
  assert.ok(J.cleanCompletedIdentifiers(batchText, undefined, null, undefined, { deferIds: J.collectDeferredCleanupIds({ cfg: batchPlugin.settings, now: batchT0 + 11 * 60 * 1000 }) }).endsWith('- DONE API 规划'));

  // Clicking a status badge while multiple blocks are selected opens batch menu for all selected blocks.
  globalThis.document = {};
  const handlers = {};
  const token = { dataset: { taskKeyword: 'DONE' }, closest(s) { return s === '[data-task-keyword]' ? this : null; }, getBoundingClientRect: () => ({ left: 5, bottom: 10 }) };
  fakeEditor.cm.dom.contains = (el) => el === token;
  fakeEditor.cm.posAtDOM = () => 0;
  fakeEditor.cm.state.selection = { ranges: [{ from: 0, to: batchText.length }], main: { head: 0 } };
  batchPlugin.viewForPath = () => ({ editor: fakeEditor });
  batchPlugin.readNote = async () => batchText;
  batchPlugin.registerDomEvent = (el, type, fn) => { handlers[type] = fn; };
  batchPlugin.registerMarkdownPostProcessor = () => {};
  batchPlugin.app.workspace.iterateAllLeaves = (fn) => fn({ view: { file: { path: 'batch.md' }, editor: fakeEditor } });
  registerTaskStatusMenu(batchPlugin);
  handlers.click({ target: token, button: 0, clientX: 5, clientY: 10, preventDefault() {}, stopImmediatePropagation() {} });
  await new Promise((r) => setTimeout(r, 0));
  const batchMenu = globalThis.__statusMenus.at(-1);
  assert.match(batchMenu.items[0].title, /3/);
  await batchMenu.items.find((i) => i.title === 'TODO').click();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(batchText.includes('- TODO 任务甲'));
  assert.ok(batchText.includes('- [ ] TODO 任务乙'));
  assert.ok(batchText.includes('- TODO API 规划'));

  // Clicking a lowercase status badge (`- doing task ^ad-status`) locates the line and opens the menu.
  let lowerNote = `- doing task ^ad-status\n  - 🔗 [Codex](codex://threads/${sid})`;
  const lowerToken = { dataset: { taskKeyword: 'DOING' }, closest(s) { return s === '[data-task-keyword]' ? this : null; }, getBoundingClientRect: () => ({ left: 5, bottom: 10 }) };
  const lowerCm = { dom: { contains: (el) => el === lowerToken }, posAtDOM: () => 0, state: { doc: { toString: () => lowerNote, lineAt: () => ({ number: 1, text: lowerNote.split('\n')[0] }) } } };
  const lowerPlugin = {
    settings: { manualTaskStates: {} },
    usage,
    viewForPath: () => null,
    readNote: async () => lowerNote,
    registerDomEvent: (el, type, fn) => { handlers[type] = fn; },
    registerMarkdownPostProcessor: () => {},
    app: {
      plugins: { plugins: {} },
      workspace: { iterateAllLeaves: (fn) => fn({ view: { file: { path: 'lower.md' }, editor: { cm: lowerCm } } }) },
      vault: { getAbstractFileByPath: () => ({}), async process(f, fn) { lowerNote = fn(lowerNote); } },
    },
    saveSettings: async () => {},
    refreshUI() {},
  };
  registerTaskStatusMenu(lowerPlugin);
  let lowerStopped = false;
  handlers.click({ target: lowerToken, button: 0, clientX: 5, clientY: 10, preventDefault() {}, stopImmediatePropagation() { lowerStopped = true; } });
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(lowerStopped, 'lowercase keyword click opens status menu');
  const lowerMenu = globalThis.__statusMenus.at(-1);
  await lowerMenu.items.find((i) => i.title === 'DONE').click();
  await new Promise((r) => setTimeout(r, 0));
  assert.ok(lowerNote.startsWith('- DONE task'), `expected lowercase doing replaced by DONE, got: ${lowerNote}`);

  delete globalThis.document;
  delete globalThis.__statusMenus;
}

{
  const text = '- DOING 运行中 ^ad-run\n- TOREVIEW 等待 ^ad-wait\n- DONE 已结束 ^ad-done\n- DOING 委派中 ^ad-job\n- TODO 人工任务\n';
  const sessions = new Map([[0, { state: 'run' }], [1, { state: 'wait' }], [2, { state: 'run' }]]);
  assert.deepEqual(J.runningTaskLines(text, sessions, [{ blockId: 'ad-job', state: 'starting' }]).map(t => t.line), [0, 3]);
  assert.deepEqual(J.runningTaskLines(text, new Map()), []);

  // CRLF Windows vaults preserve CRLF endings and locate status tasks accurately
  let crlfNote = `- DOING Windows 任务 ^ad-win-crlf\r\n  - 🔗 [Codex](codex://threads/${sid})\r\n  - 💬 结果 <!-- ad-turn:s1:1 -->\r\n`;
  const crlfTarget = { path: 'win.md', raw: '- DOING Windows 任务 ^ad-win-crlf' };
  assert.equal(locateStatusTask(crlfNote, crlfTarget), 0);
  const crlfPlugin = {
    settings: { manualTaskStates: {} },
    usage,
    viewForPath: () => null,
    app: { vault: { getAbstractFileByPath: () => ({}), async process(_f, fn) { crlfNote = fn(crlfNote); } } },
    saveSettings: async () => {},
    refreshUI() {},
  };
  await applyStatusChoice(crlfPlugin, crlfTarget, 'DONE');
  assert.ok(crlfNote.includes('\r\n'), 'CRLF line endings are preserved on DONE transition');
  assert.equal(/[^\r]\n/.test(crlfNote), false, 'no bare LF introduced into CRLF note');
  assert.ok(crlfNote.startsWith('- DONE Windows 任务 ^ad-win-crlf\r\n'), crlfNote);

  // locateStatusTask skips 4-space indented code blocks
  const codeBlockDoc = "Example:\n\n    - TODO Buy milk\n\n- TODO Buy milk\n";
  assert.equal(locateStatusTask(codeBlockDoc, { raw: "- TODO Buy milk" }), 4);

  // Plain & custom Obsidian Tasks checkboxes round-trip without polluting title
  let cbNote = "- [ ] Buy milk ^cb-milk\n- [i] Custom item ^cb-cust\n- [v] Done item ^cb-done\n";
  const customStatuses = new Map([
    ["i", { type: "IN_PROGRESS", nextStatusSymbol: "v" }],
    ["v", { type: "DONE", nextStatusSymbol: " " }],
  ]);
  const cbPlugin = {
    settings: { manualTaskStates: {} },
    usage,
    viewForPath: () => null,
    app: {
      plugins: { plugins: { "obsidian-tasks-plugin": { loadData: async () => ({ statusSettings: { customStatuses: [
        { symbol: "i", type: "IN_PROGRESS", nextStatusSymbol: "v" },
        { symbol: "v", type: "DONE", nextStatusSymbol: " " },
      ] } }) } } },
      vault: { getAbstractFileByPath: () => ({}), async process(_f, fn) { cbNote = fn(cbNote); } },
    },
    saveSettings: async () => {},
    refreshUI() {},
  };
  await applyStatusChoice(cbPlugin, { path: "cb.md", raw: "- [ ] Buy milk ^cb-milk" }, "PAUSED", { allowCheckboxOnly: true, taskStatuses: customStatuses });
  assert.ok(cbNote.includes("- [ ] PAUSED Buy milk ^cb-milk"), `expected PAUSED preserving Buy milk: ${cbNote}`);
  await applyStatusChoice(cbPlugin, { path: "cb.md", raw: "- [i] Custom item ^cb-cust" }, "TODO", { allowCheckboxOnly: true, taskStatuses: customStatuses });
  assert.ok(cbNote.includes("- [ ] TODO Custom item ^cb-cust"), `custom [i] -> TODO restores clean title: ${cbNote}`);
  assert.equal(J.kwLine("- [ ] TODO Custom item ^cb-cust", customStatuses)?.body, "Custom item");
  await applyStatusChoice(cbPlugin, { path: "cb.md", raw: "- [v] Done item ^cb-done" }, "TODO", { allowCheckboxOnly: true, taskStatuses: customStatuses });
  assert.ok(cbNote.includes("- [ ] TODO Done item ^cb-done"), `custom [v] -> TODO reopens cleanly: ${cbNote}`);

  // Frontmatter-less journal starting with top rule `---` above `## 正在做` (even with `14:09` / `备注: x`) and `\<!--` in AI records
  let ruleJournal = [
    "---",
    "## 正在做",
    "- DOING 14:09 备注: test",
    "\t- DOING 🤖 项目管理工作台 ^ad-wb1",
    "\t\t- 💬 结果 \\<!-- escaped",
    "- DOING 跟踪任务 ^ad-wb2",
    "---",
    "## 还要做",
    "- TODO 待办",
  ].join("\n");
  assert.equal(locateStatusTask(ruleJournal, { raw: "\t- DOING 🤖 项目管理工作台 ^ad-wb1" }), 3);
  assert.equal(locateStatusTask(ruleJournal, { raw: "- DOING 跟踪任务 ^ad-wb2" }), 5);
  const rulePlugin = {
    settings: { manualTaskStates: {} },
    usage,
    viewForPath: () => null,
    app: { vault: { getAbstractFileByPath: () => ({}), async process(_f, fn) { ruleJournal = fn(ruleJournal); } } },
    saveSettings: async () => {},
    refreshUI() {},
  };
  await applyStatusChoice(rulePlugin, { path: "journal.md", raw: "\t- DOING 🤖 项目管理工作台 ^ad-wb1" }, "PAUSED");
  assert.ok(ruleJournal.includes("\t- PAUSED 🤖 项目管理工作台 ^ad-wb1"), ruleJournal);

  // Duplicate task lines disambiguate when live editor line is provided, but stay fail-closed without line
  const dupNote = "- DOING 重复任务 ^ad-dup\n- DOING 重复任务 ^ad-dup\n";
  assert.equal(locateStatusTask(dupNote, { raw: "- DOING 重复任务 ^ad-dup" }), -1);
  assert.equal(locateStatusTask(dupNote, { raw: "- DOING 重复任务 ^ad-dup", line: 1 }), 1);
  assert.equal(locateStatusTask(dupNote, { raw: "- DOING 重复任务 ^ad-dup", line: 9 }), -1);

  // sourceViewForPath finds a source-mode leaf even if an earlier leaf for the same path is in preview mode
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { sourceViewForPath } = await loadPluginBundle("export { sourceViewForPath } from './src/notes/sessions.js';");
  const previewView = { file: { path: "split.md" }, editor: { getValue: () => "stale" }, getMode: () => "preview" };
  const sourceView = { file: { path: "split.md" }, editor: { getValue: () => "live" }, getMode: () => "source" };
  const splitPlugin = {
    app: {
      workspace: {
        iterateAllLeaves(fn) {
          fn({ view: previewView });
          fn({ view: sourceView });
        },
      },
    },
  };
  assert.equal(sourceViewForPath(splitPlugin, "split.md"), sourceView);

  // Live CM6 click on a duplicate task line inside a frontmatter-less `---` journal opens menu & updates the clicked line
  const { registerTaskStatusMenu } = await import("../src/ui/keyword/task-status.js");
  let liveDup = "---\n## 正在做\n- DOING 重复任务 ^ad-dup\n- DOING 重复任务 ^ad-dup\n---\n";
  const line2Offset = liveDup.indexOf("- DOING 重复任务", liveDup.indexOf("- DOING 重复任务") + 1);
  const dupToken = {
    dataset: { taskKeyword: "DOING" },
    closest(s) { return s === "[data-task-keyword]" ? this : null; },
    getBoundingClientRect: () => ({ left: 5, bottom: 10 }),
  };
  const dupHandlers = {};
  const dupEditor = {
    getValue: () => liveDup,
    transaction({ changes }) {
      for (const c of changes) {
        const ls = liveDup.split("\n");
        const fromOff = ls.slice(0, c.from.line).reduce((s, l) => s + l.length + 1, 0) + c.from.ch;
        const toOff = ls.slice(0, c.to.line).reduce((s, l) => s + l.length + 1, 0) + c.to.ch;
        liveDup = liveDup.slice(0, fromOff) + c.text + liveDup.slice(toOff);
      }
    },
    cm: {
      dom: { contains: (el) => el === dupToken },
      posAtDOM: () => line2Offset,
      state: {
        doc: {
          toString: () => liveDup,
          lineAt: (pos) => {
            const idx = pos >= line2Offset ? 3 : 2;
            return { number: idx + 1, text: liveDup.split("\n")[idx] };
          },
        },
        selection: { ranges: [{ from: line2Offset, to: line2Offset }], main: { head: line2Offset } },
      },
    },
  };
  const dupPlugin = {
    settings: { manualTaskStates: {} },
    usage,
    viewForPath: () => ({ file: { path: "dup.md" }, editor: dupEditor }),
    readNote: async () => liveDup,
    registerDomEvent: (_el, type, fn) => { dupHandlers[type] = fn; },
    registerMarkdownPostProcessor: () => {},
    app: {
      plugins: { plugins: {} },
      workspace: { iterateAllLeaves: (fn) => fn({ view: { file: { path: "dup.md" }, editor: dupEditor } }) },
      vault: { getAbstractFileByPath: () => ({}) },
    },
    saveSettings: async () => {},
    refreshUI() {},
  };
  globalThis.document = {};
  globalThis.__statusMenus = [];
  registerTaskStatusMenu(dupPlugin);
  dupHandlers.click({ target: dupToken, button: 0, clientX: 5, clientY: 10, preventDefault() {}, stopImmediatePropagation() {} });
  await new Promise((r) => setTimeout(r, 0));
  const dupMenu = globalThis.__statusMenus.at(-1);
  assert.ok(dupMenu, "clicking duplicate line in live CM6 editor opens status menu");
  await dupMenu.items.find((i) => i.title === "PAUSED").click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(liveDup.split("\n").slice(0, 5), [
    "---",
    "## 正在做",
    "- DOING 重复任务 ^ad-dup",
    "- PAUSED 重复任务 ^ad-dup",
    "---",
  ]);
  delete globalThis.document;
  delete globalThis.__statusMenus;

  // Same-class regressions: splitFrontMatterLines, wikifyAutoLogProjects, isPrivateFrontmatter, and Reading View duplicate line disambiguation
  const { splitFrontMatterLines } = await import("../src/journal/policy.js");
  assert.deepEqual(
    splitFrontMatterLines(["---", "## 正在做", "- DOING 14:09 https://example.com", "---", "## 还要做"]),
    { head: [], start: 0 },
    "splitFrontMatterLines must not treat frontmatter-less `---` section containing time/url colons as YAML frontmatter",
  );

  const { wikifyAutoLogProjects } = await import("../src/journal/text.js");
  const wikified = wikifyAutoLogProjects(
    "---\n## 正在做\n- DOING 🤖 **2026-售前工厂 -> 任务**\n\t- 第1轮：\\<!-- unclosed\n- PAUSED 🤖 **2026-售前工厂 -> 第二条**\n---\n## 还要做\n",
  );
  assert.equal(wikified.changed, true);
  assert.equal(wikified.count, 2);
  assert.match(wikified.text, /\[\[2026-售前工厂\]\] -> 任务/);
  assert.match(wikified.text, /\[\[2026-售前工厂\]\] -> 第二条/);

  const { isPrivateFrontmatter } = await import("../src/core/memory-query-core.js");
  assert.equal(
    isPrivateFrontmatter("---\n## 正在做\n- DOING x\nprivate: true\n---\n"),
    false,
    "isPrivateFrontmatter ignores `private: true` inside a frontmatter-less `---` body section",
  );
  assert.equal(
    isPrivateFrontmatter("---\ntype: 笔记\nbroken_line\nprivate: true\n---\n"),
    true,
    "isPrivateFrontmatter recognizes valid YAML frontmatter even with an isolated broken line",
  );

  let readingDup = "---\n## 正在做\n- DOING 重复任务 ^ad-dup\n- DOING 重复任务 ^ad-dup\n---\n";
  let readingProcessor = null;
  const readingHandlers = {};
  const readingPlugin = {
    settings: { manualTaskStates: {} },
    usage,
    viewForPath: () => null,
    readNote: async () => readingDup,
    registerDomEvent: (_el, type, fn) => { readingHandlers[type] = fn; },
    registerMarkdownPostProcessor: (fn) => { readingProcessor = fn; },
    app: {
      plugins: { plugins: {} },
      workspace: { iterateAllLeaves: () => {} },
      vault: {
        getAbstractFileByPath: () => ({ path: "reading.md" }),
        async process(_file, fn) { readingDup = fn(readingDup); },
      },
    },
    saveSettings: async () => {},
    refreshUI() {},
  };
  globalThis.document = {};
  globalThis.__statusMenus = [];
  registerTaskStatusMenu(readingPlugin);
  const li1 = { dataset: {} };
  const li2 = { dataset: {} };
  readingProcessor(
    { querySelectorAll: (sel) => (sel === "li" ? [li1, li2] : []) },
    { sourcePath: "reading.md", getSectionInfo: () => ({ text: readingDup, lineStart: 2, lineEnd: 3 }) },
  );
  assert.equal(li2.dataset.adStatusLine, "3");
  const readingToken2 = {
    dataset: { taskKeyword: "DOING" },
    closest(s) { return s === "[data-task-keyword]" ? this : s === "li[data-ad-status-path]" ? li2 : null; },
    getBoundingClientRect: () => ({ left: 12, bottom: 20 }),
  };
  readingHandlers.click({ target: readingToken2, button: 0, clientX: 12, clientY: 20, preventDefault() {}, stopImmediatePropagation() {} });
  await new Promise((r) => setTimeout(r, 0));
  const readingMenu = globalThis.__statusMenus.at(-1);
  assert.ok(readingMenu, "clicking duplicate line in Reading View opens status menu via adStatusLine");
  await readingMenu.items.find((i) => i.title === "PAUSED").click();
  await new Promise((r) => setTimeout(r, 0));
  assert.deepEqual(readingDup.split("\n").slice(0, 5), [
    "---",
    "## 正在做",
    "- DOING 重复任务 ^ad-dup",
    "- PAUSED 重复任务 ^ad-dup",
    "---",
  ]);
  delete globalThis.document;
  delete globalThis.__statusMenus;

  console.log('PASS jump targets include running/beginning projects and exclude waiting, finished and unbound manual tasks');
}
});
