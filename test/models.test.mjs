import test from "node:test";
import { register } from 'node:module';
import assert from 'node:assert/strict';

test("models", async () => {
register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s,c,n){if(s.endsWith('.png'))return {url:'data:text/javascript,export default "";',shortCircuit:true};if(s==='obsidian')return {url:'data:text/javascript,export class App{};export class PluginSettingTab{constructor(app,plugin){this.app=app;this.plugin=plugin}};export class Notice{};export class Modal{};export class Menu{};export function setIcon(){};',shortCircuit:true};return n(s,c)}`));
const {AgentDeckSettingsTab, TABS} = await import('../src/ui/settings/settings.js');
const {aboutArchitectureMermaid} = await import('../src/ui/settings/about.js');
const {AGENTS, AGENT_ORDER, DEFAULTS, EFFORTS, deepMerge, syncDelegationSettings, defaultModelFor} = await import('../src/constants.js');
const {modelCatalogAgents} = await import('../src/agent-registry.js');

assert.deepEqual(TABS.map(([id]) => id), ['record', 'delegate', 'dream', 'experimental', 'about'], 'settings put record first and include all 5 pages');

assert.equal(defaultModelFor({ delegate: { codex: { model: 'from-delegate' } }, models: { defaultByAgent: { codex: 'from-legacy' } } }, 'codex'), 'from-delegate');
assert.equal(defaultModelFor({ delegate: {}, models: { defaultByAgent: { codex: 'from-legacy' } } }, 'codex'), 'from-legacy');
assert.equal(defaultModelFor({}, 'codex'), DEFAULTS.delegate.codex.model);

const plugin = {settings:deepMerge(DEFAULTS,{}),saveSettings(){}};
const tab = new AgentDeckSettingsTab({},plugin);
assert.equal(tab.tab, 'record', 'default settings tab opens on record');
assert.equal(tab.normalizeTab('missing-tab'), 'record', 'unknown settings tab falls back to record');
tab.display = () => {};

// Legacy tab names route to the merged pages.
assert.equal(tab.normalizeTab('agents'), 'record');
assert.equal(tab.normalizeTab('tracking'), 'record');
assert.equal(tab.normalizeTab('models'), 'delegate');
assert.equal(tab.normalizeTab('delegate'), 'delegate');

// Legacy settings migration preserves defaultByAgent and effortByAgent.
const migrated = syncDelegationSettings(deepMerge(DEFAULTS, {}), {
  models: { defaultByAgent: { codex: 'legacy-codex' }, effortByAgent: { claude: 'max', dsh: 'off' } },
});
assert.equal(migrated.delegate.codex.model, 'legacy-codex');
assert.equal(migrated.delegate.claude.effort, 'max');
assert.equal(migrated.delegate.dsh.effort, 'off');
assert.equal(migrated.models.defaultByAgent, undefined);
assert.equal(migrated.models.effortByAgent, undefined);

// Catalog mutations persist immediately without overwrites to delegation defaults.
await tab.setDefaultModel('codex', 'custom-model');
await tab.setDefaultEffort('claude', 'max');
await tab.setDefaultEffort('codex', 'low');
await tab.setDefaultEffort('dsh', 'off');
assert.equal(plugin.settings.delegate.codex.model, 'custom-model');
assert.equal(plugin.settings.models.defaultByAgent, undefined);
assert.equal(plugin.settings.models.effortByAgent, undefined);
assert.ok(plugin.settings.models.enabled.includes('custom-model'));
assert.equal(plugin.settings.delegate.target, 'claude');
assert.equal(DEFAULTS.menuBarPrimaryLimit, undefined, 'dead menuBarPrimaryLimit removed from DEFAULTS');
assert.equal(DEFAULTS.menuBarOtherLimit, undefined, 'dead menuBarOtherLimit removed from DEFAULTS');
console.log('PASS defaults stay in sync without legacy catalog draft state');

// Render the unified Delegation + Models view with a small DOM surface, without launching Obsidian.
class Element {
  constructor(tag='div',options={}) { this.tag=tag;this.options=options;this.children=[];this.dataset={...(options.attr?.['data-agent']?{agent:options.attr['data-agent']}:{})};this.style={setProperty(){}};this.classes=new Set((options.cls||'').split(/\s+/).filter(Boolean));this.attrs={...options.attr};this.value=options.attr?.value??'';this.classList={add:(...v)=>v.forEach(x=>this.classes.add(x)),remove:(...v)=>v.forEach(x=>this.classes.delete(x)),contains:value=>this.classes.has(value),toggle:(value,on)=>on?this.classes.add(value):this.classes.delete(value)};this.open=false;this.isConnected=true; }
  setAttribute(key,value){this.attrs[key]=value;}
  addClass(...v){this.classList.add(...v);}
  empty(){this.children=[];}
  setText(t){this.options={...this.options,text:t};}
  appendChild(el){if(el.parentElement)el.parentElement.children=el.parentElement.children.filter(child=>child!==el);el.parentElement=this;this.children.push(el);return el;}
  addEventListener(){}
  removeEventListener(){}
  querySelector(sel){if(sel===':scope > .ad-row__right')return this.children.find(c=>c.classList.contains('ad-row__right'));if(sel===':scope > .ad-row__left')return this.children.find(c=>c.classList.contains('ad-row__left'));return null;}
  createEl(tag,options){const el=new Element(tag,options);return this.appendChild(el);}
  createDiv(options){return this.createEl('div',options);}
  createSpan(options){return this.createEl('span',options);}
  all(){return [this,...this.children.flatMap(el=>el.all())];}
}
plugin.agentEnabled=id=>plugin.settings.agents[id]!==false;
plugin.isPrimary=id=>plugin.settings.primaryAgents.includes(id);
plugin.defaultTarget=()=> plugin.settings.delegate.target || 'claude';
plugin.allModels=()=>[
  {id:'one',agent:'claude',name:'Claude one',tags:[]},
  {id:'two',agent:'claude',name:'Claude two',tags:['Reasoning']},
  {id:'three',agent:'codex',name:'Codex one',tags:[]},
  {id:'four',agent:'dsh',name:'DSH one',tags:['Fast']},
  {id:'five',agent:'antigravity',name:'AGY one',tags:[]},
  {id:'six',agent:'opencode',name:'OpenCode one',tags:[]},
  {id:'seven',agent:'qoder',name:'Qoder one',tags:[]},
  {id:'eight',agent:'hermes',name:'Hermes one',tags:[]},
  {id:'nine',agent:'minimax',name:'MiniMax one',tags:[]},
  {id:'ten',agent:'gemini',name:'Gemini one',tags:[]},
  {id:'eleven',agent:'cursor',name:'Cursor one',tags:[]},
  {id:'twelve',agent:'kimicode',name:'Kimi Code one',tags:[]},
  {id:'thirteen',agent:'trae',name:'Trae one',tags:[]},
];
plugin.modelsFor=id=>plugin.allModels().filter(m=>m.agent===id);
plugin.modelById=id=>plugin.allModels().find(m=>m.id===id)||null;
plugin.modelEnabled=id=>plugin.settings.models.enabled.includes(id);
plugin.defaultModel=id=>plugin.settings.delegate[id]?.model || plugin.allModels().find(m=>m.agent===id)?.id;
plugin.usage={meta:new Map(),files:new Map(),errors:[]};
plugin.store={days:{}};
plugin.settings.models.pinned=['two','four'];
plugin.settings.models.enabled=['one','two','three','four','five','six','seven'];
const origModelRow = tab.modelRow.bind(tab);
tab.modelRow=(parent,model,_d,_target,_defaultId,pinned)=>{const row=parent.createDiv({cls:'test-row'});row.dataset.id=model.id;row.pinned=pinned;};
const render=()=>{const body=new Element();tab.renderDelegate(body);return body;};
const delegateCard=(body,id)=>body.all().find(el=>el.classList.contains('ad-delegate-agent')&&el.dataset.agent===id);
const group=(body,id)=>body.all().find(el=>el.classList.contains('ad-modelgroup')&&el.dataset.agent===id);
let body=render();
assert.equal(delegateCard(body,'claude')?.open,true,'primary Agent card starts expanded');
assert.equal(group(body,'claude')?.open,false,'embedded Available models sub-accordion starts collapsed');
assert.deepEqual(group(body,'claude').all().filter(el=>el.dataset.id).map(el=>el.dataset.id),['two','one'],'pinned models stay first inside their Agent');
plugin.settings.agents.codex=false;
body=render();
assert.equal(delegateCard(body,'codex'),undefined,'disabled Agent is hidden from Agent configuration');
assert.equal(group(body,'codex'),undefined,'disabled Agent model group is hidden');
assert.equal(plugin.settings.ui.delegateGroups.codex.open,false,'disabled Agent group state remains folded');
assert.equal(group(body,'dsh').open,false,'embedded model group starts folded including pinned models');
assert.equal(group(body,'dsh').all().filter(el=>el.dataset.id).length,1,'folding retains its models');
const dshModels=group(body,'dsh');dshModels.open=true;dshModels.ontoggle();
assert.equal(group(render(),'dsh').open,true,'manual expansion of embedded model group survives a rerender');
const visibleCard=delegateCard(render(),'claude');visibleCard.open=false;visibleCard.ontoggle();
assert.equal(delegateCard(render(),'claude').open,false,'manual collapse of Agent card is remembered');
visibleCard.isConnected=false;visibleCard.open=true;visibleCard.ontoggle();
assert.equal(delegateCard(render(),'claude').open,false,'delayed events from a replaced settings page cannot undo the user choice');
plugin.settings.agents.claude=false;
render();
plugin.settings.agents.claude=true;
plugin.settings.agents.codex=true;
body=render();
assert.equal(delegateCard(body,'claude').open,true,'reenabling a primary Agent automatically expands its card');
assert.equal(delegateCard(body,'codex').open,false,'reenabling a non-primary Agent keeps the default folded');
const restarted=new AgentDeckSettingsTab({},plugin);restarted.display=()=>{};restarted.modelRow=tab.modelRow;
const restored=new Element();restarted.renderDelegate(restored);
assert.equal(delegateCard(restored,'claude').open,true,'Agent card fold state survives settings recreation');
assert.equal(group(restored,'dsh').open,false,'embedded model sub-accordion starts collapsed on fresh settings tab');
console.log('PASS unified embedded model groups: card visibility, tracking, manual toggles, and pinned models');

let selected;
const choices=tab.segmented(new Element(),[{id:'a',label:'A'},{id:'b',label:'B'}],'a',value=>{selected=value;});
assert.equal(choices.children[0].attrs['aria-pressed'],'true','selected settings expose their state');
assert.equal(choices.children[1].attrs['aria-pressed'],'false');
choices.children[1].onclick();
assert.equal(selected,'b');
assert.equal(choices.children[0].classList.contains('is-on'),false,'old selection clears even when the callback does not redraw');
assert.equal(choices.children[1].classList.contains('is-on'),true,'new selection is visible immediately');
assert.equal(choices.children[0].attrs['aria-pressed'],'false');
assert.equal(choices.children[1].attrs['aria-pressed'],'true');
console.log('PASS settings choices immediately reflect the selected value without requiring a redraw');

const { savePluginSettings } = await import('../src/host/scan-coordinator.js');
const save = {
  settings: plugin.settings,
  jobs: {},
  agentEnabled: plugin.agentEnabled,
  saveSettings() { return savePluginSettings(this); },
};
let persisted;save.saveData=async value=>{persisted=structuredClone(value);};
plugin.settings.ui.modelGroups.claude.open=false;
plugin.settings.ui.agentCards.hidden=['claude'];await save.saveSettings();
assert.equal(persisted.ui.modelGroups.claude.open,false);
plugin.settings.ui.agentCards.hidden=[];await save.saveSettings();
assert.equal(persisted.ui.modelGroups.claude.open,true,'card off/on is persisted even while Models is closed');
console.log('PASS real settings save keeps model groups in sync outside the Models page');

// Verify unified Delegation and Recording pages: 4 cards on Delegation, embedded model groups, and single edit locations.
tab.modelRow = origModelRow;
const origAllModels = plugin.allModels;
plugin.allModels = () => [
  ...origAllModels(),
  { id: "gpt-6.1-sol", agent: "codex", name: "GPT-6.1 Sol", tags: [] },
  { id: "gpt-6-astra", agent: "codex", name: "GPT-6 Astra", tags: [] },
];
plugin.settings.delegate.codex.model = "gpt-6.1-sol";
plugin.settings.models.enabled = ["gpt-6.1-sol"];
const delBody = new Element();
tab.renderDelegate(delBody);
const recBody = new Element();
tab.renderRecord(recBody);

assert.equal(delBody.children.filter(el => el.classList.contains('ad-card')).length, 4, 'Delegation tab consolidates into 4 cards');
assert.equal(delBody.all().filter(el => el.classList.contains('ad-models-card')).length, 1, 'Agent configuration serves as the single models card');
assert.equal(delBody.all().filter(el => el.classList.contains('ad-modelgroup')).length, 13, '13 model-catalog Agents embed their own Available models sub-accordion');
assert.equal(delBody.all().filter(el => el.tag === 'button' && el.options.text === '管理模型').length, 0, 'modelSelect no longer renders redundant Manage models jump buttons');
const passiveSection = delBody.all().find(el => el.classList.contains('ad-delegate-passive'));
assert.equal(passiveSection.tag, 'details', 'passive agents section is collapsible');
assert.equal(passiveSection.dataset.section, 'passive-agents', 'passive agents section sets disclosure key');
assert.equal(passiveSection.open, false, 'passive agents section is collapsed by default');
assert.equal(passiveSection.all().find(el => el.classList.contains('ad-delegate-passive__count'))?.options.text, '8', 'passive agents summary shows count badge');
passiveSection.isConnected = true;
passiveSection.open = true;
passiveSection.ontoggle();
const reopenedDelBody = new Element();
tab.renderDelegate(reopenedDelBody);
assert.equal(reopenedDelBody.all().find(el => el.classList.contains('ad-delegate-passive'))?.open, true, 'passive agents disclosure remembers expanded state');
tab.subOpen['passive-agents'] = false;
assert.deepEqual(passiveSection.all().filter(el => el.dataset.agent).map(el => el.dataset.agent), ['qwenwork', 'teleagent', 'grokbot', 'cindy', 'orca', 'muse', 'doubaowork', 'chatcut'], 'all enabled non-configurable Agents appear dynamically in passive row');
const dshCardEl = delBody.all().find(el => el.classList.contains('ad-delegate-agent') && el.dataset.agent === 'dsh');
const dshModelsHead = dshCardEl.all().find(el => el.classList.contains('ad-modelgroup__head'));
const dshMoreDetails = dshCardEl.all().find(el => el.tag === 'details' && el.dataset.section === 'dsh-more');
assert.ok(dshModelsHead.all().some(el => el.options.text === '读取模型'), 'ACP Fetch models button lives in Available models summary');
assert.ok(!dshMoreDetails.all().some(el => el.options.text === '读取 Harness 可用模型'), 'More settings no longer duplicates Fetch models');

// Verify factual accuracy of targetHints, T3 Code config card, EFFORTS, steward options, terminal hint, and honest modelRow meta.
const agyTargetText = delBody.all().find(el => el.classList.contains('ad-settings-target') && el.dataset.agent === 'antigravity')?.all().map(e => e.options.text).filter(Boolean).join(' ');
const t3TargetText = delBody.all().find(el => el.classList.contains('ad-settings-target') && el.dataset.agent === 't3code')?.all().map(e => e.options.text).filter(Boolean).join(' ');
assert.ok(agyTargetText?.includes('agy CLI / 终端') && !agyTargetText?.includes('ACP'), 'Antigravity target hint accurately reflects agy CLI');
assert.ok(t3TargetText?.includes('t3 CLI / 桌面版') && !t3TargetText?.includes('ACP'), 'T3 Code target hint accurately reflects t3 CLI');
assert.ok(EFFORTS.antigravity.some(x => x.id === 'max'), 'Antigravity effort includes max');
for (const a of ['cursor', 'trae', 'gemini']) {
  assert.deepEqual(EFFORTS[a].map(x => x.id), ['low', 'medium', 'high'], `${a} uses 3-stop ACP effort instead of Claude 5-stop fallback`);
}
assert.equal(modelCatalogAgents().includes('t3code'), false, 't3code is excluded from modelCatalogAgents');
const t3CardEl = delBody.all().find(el => el.classList.contains('ad-delegate-agent') && el.dataset.agent === 't3code');
assert.ok(t3CardEl, 'T3 Code renders a dedicated Agent configuration accordion');
assert.ok(t3CardEl.all().some(el => el.options.text === '完成后自动在桌面版打开'), 'T3 Code exposes openDesktop toggle');
assert.ok(t3CardEl.all().some(el => el.options.text === 't3 程序路径'), 'T3 Code exposes binary path inside More settings');
assert.ok(t3CardEl.all().some(el => el.options.text === '检查 t3'), 'T3 Code exposes Check t3 button');
const stewardSelect = delBody.all().find(el => el.tag === 'select' && el.children.some(o => o.attrs.value === 'off'));
assert.ok(!stewardSelect.children.some(o => o.attrs.value === 'teleagent'), 'Steward Agent selector excludes handoff-only TeleAgent');
const termToggleDesc = delBody.all().find(el => el.classList.contains('ad-row__desc') && String(el.options.text || '').startsWith('适用于 '));
assert.ok(termToggleDesc?.options.text.includes('Antigravity') && termToggleDesc?.options.text.includes('Gemini CLI'), 'terminal delegation description dynamically includes all enabled terminal-capable Agents');
const minimalRowWrap = new Element();
origModelRow(minimalRowWrap, { id: 'm-min', name: 'Minimal Model', context: '—', tags: [] }, plugin.settings.models, 'antigravity', '', false);
assert.equal(minimalRowWrap.all().find(el => el.classList.contains('ad-modelrow__meta')), undefined, 'modelRow hides empty/placeholder metadata instead of rendering ○○○○○');

const targetPickers = [...delBody.all(), ...recBody.all()].filter(el => el.classList.contains('ad-targetpick'));
assert.equal(targetPickers.length, 1, 'default delegation target picker appears exactly once across all pages');
assert.equal(targetPickers[0].children.length, AGENT_ORDER.filter(id => !AGENTS[id]?.trackingOnly).length, 'default target picker shows enabled delegable/handoff Agents');
assert.equal(delBody.all().filter(el => el.tag === 'select').length, 16, 'thirteen default-model selects + primary terminal select + steward agent select + wipLimit select');
assert.equal(delBody.all().filter(el => el.classList.contains('ad-codex-picker')).length, 0, 'Codex uses the standard select menu');
assert.equal(delBody.all().filter(el => el.classList.contains('ad-effort')).length, 13, 'exactly one default effort control per configurable Agent on Delegation page');
assert.equal(recBody.all().filter(el => el.classList.contains('ad-set-agent')).length, AGENT_ORDER.length, 'Recording page lists all tracked Agents');
assert.equal(recBody.all().filter(el => el.classList.contains('ad-set-agent__config')).length, 0, 'Recording agent cards have no duplicate model or default-target controls');
for (const page of [delBody, recBody]) {
  const wikiLink = page.all().find(el => el.tag === 'a' && String(el.attrs?.href || '').includes('github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models'));
  assert.ok(wikiLink, 'settings page displays a clickable GitHub Wiki prerequisites link');
  assert.ok(String(wikiLink.attrs?.href || '').includes('#%E4%B8%89'), 'settings Wiki link jumps directly to the capability matrix anchor');
}

console.log('PASS Delegation and Recording pages enforce a single editable home for every setting across all seven Agents');

for (const page of [delBody, recBody]) {
  const more = page.all().filter(el => el.tag === 'details' && el.children[0]?.children.some(child => child.options.text === '更多设置'));
  assert.ok(more.length >= 4, 'detailed options have a More settings entry in each busy area');
  assert.ok(more.every(el => el.open === false), 'More settings is collapsed initially');
}
const moreAncestor = el => { for (let p = el.parentElement; p; p = p.parentElement) if (p.tag === 'details' && p.children[0]?.children.some(child => child.options.text === '更多设置')) return p; };
for (const label of ['自动记录颗粒度', '会话计时方式', '项目前缀加双链（[[项目]]）', '整理间隔（分钟）', ...(process.platform === 'darwin' ? ['菜单栏显示哪些 Agent'] : [])]) {
  const el = recBody.all().find(el => el.options.text === label);
  assert.ok(el && moreAncestor(el), label + ' stays reachable under More settings');
}
for (const label of ['启用日记写入', '自动会话记录', '结论总结风格', ...(process.platform === 'darwin' ? ['macOS 菜单栏'] : [])]) {
  const el = recBody.all().find(el => el.options.text === label);
  assert.ok(el && !moreAncestor(el), label + ' remains visible');
}
for (const removed of ['扫描间隔（秒）', '整理超时（秒）', '每个 Agent 的小火花线', '菜单栏：其它 Agent 最多几个', '结论字数上限', 'AI 协作回顾', '把状态改成 DELEGATED', '归档顺序', 'SSH 远端同步多少天']) {
  assert.equal(recBody.all().find(el => el.options.text === removed), undefined, removed + ' is streamlined out of Recording tab');
}
assert.equal(delBody.all().find(el => el.options.text === '按项目文件夹派活'), undefined, 'autoProjectFolder toggle streamlined out');
assert.equal(delBody.all().find(el => el.options.text === '把当前库也加进可读目录'), undefined, 'addVault toggle streamlined out');
assert.equal(delBody.all().find(el => el.options.text === '管家中途看护'), undefined, 'stewardWatch hidden when steward is off');

const dispatchModeLabel = delBody.all().find(el => el.options.text === '非日记笔记派发在日记中');
assert.ok(dispatchModeLabel && moreAncestor(dispatchModeLabel), 'merged noteDispatchMode lives under More settings');
const dispatchRow = dispatchModeLabel.parentElement.parentElement;
const dispatchBtns = dispatchRow.all().filter(el => el.classList.contains('ad-seg__btn'));
assert.deepEqual(dispatchBtns.map(b => b.options.text), ['仅挂镜像（默认）', '写入完整条目', '不写入日记']);
dispatchBtns[1].onclick();
assert.equal(plugin.settings.noteDispatchJournal, true);
assert.equal(plugin.settings.noteDispatchMirror, false);
dispatchBtns[2].onclick();
assert.equal(plugin.settings.noteDispatchJournal, false);
assert.equal(plugin.settings.noteDispatchMirror, false);
dispatchBtns[0].onclick();
assert.equal(plugin.settings.noteDispatchJournal, false);
assert.equal(plugin.settings.noteDispatchMirror, true);

if (process.platform !== 'darwin') {
  for (const label of ['macOS 菜单栏', '菜单栏快捷键', '重启菜单栏']) {
    assert.equal(recBody.all().find(el => el.options.text === label), undefined, label + ' is hidden off macOS');
  }
}
const manySegRow = recBody.all().find(el => el.classList.contains('ad-row') && el.all().some(c => c.classList.contains('ad-seg--many')));
assert.ok(manySegRow?.classList.contains('ad-row--stack'), 'rows with .ad-seg--many receive .ad-row--stack without CSS :has()');
assert.equal(DEFAULTS.resultMax, 350);
assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { resultMax: 240 })).resultMax, 350, 'old default migrates');
assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { resultMax: 600 })).resultMax, 600, 'custom maximum survives');
assert.equal(syncDelegationSettings(deepMerge(DEFAULTS, { resultMax: 240, resultMaxDefault350: true })).resultMax, 240, 'migration only runs once');
console.log('PASS More settings: streamlined controls, conditional visibility, merged dispatch mode, and migration');

const delegateGroups = delBody.all().filter(el => el.classList.contains('ad-delegate-agent'));
assert.equal(delegateGroups.length, 14);
for (const card of delegateGroups) assert.equal(card.open, plugin.isPrimary(card.dataset.agent), 'delegation cards default to primary-only expansion');
const codexCard = delegateGroups.find(el => el.dataset.agent === 'codex');
const codexSelect = codexCard.all().find(el => el.tag === 'select');
const codexOptions = codexSelect.children;
assert.deepEqual(codexOptions.map(el => el.options.text), ['不指定（使用当前默认模型）', 'Codex one', 'GPT-6.1 Sol', 'GPT-6 Astra']);
assert.equal(codexOptions.filter(el => el.selected).length, 1);
codexSelect.value = 'three';
codexSelect.onchange();
assert.equal(plugin.settings.delegate.codex.model, 'three');
assert.ok(plugin.settings.models.enabled.includes('three'), 'selecting an un-enabled Codex model enables it');
codexSelect.value = '';
codexSelect.onchange();
assert.equal(plugin.settings.delegate.codex.model, '', 'can choose unspecified default model');
assert.ok(!plugin.settings.models.enabled.includes(''), 'empty model id is never stored in enabled');
syncDelegationSettings(plugin.settings);
assert.equal(plugin.settings.delegate.codex.model, '', 'syncDelegationSettings preserves explicit unspecified model');
const terminalSelect = delBody.all().filter(el => el.tag === 'select').at(-1);
const windows = process.platform === 'win32';
assert.deepEqual(terminalSelect.children.map(el => el.attrs.value), windows
  ? ['auto', 'terminal', 'warp', 'tmux', 'wezterm', 'alacritty', 'tern', 'herdr']
  : ['auto', 'terminal', 'iterm', 'warp', 'ghostty', 'cmux', 'tmux', 'wezterm', 'kitty', 'alacritty', 'tern', 'herdr']);
const preferredTerminal = windows ? 'wezterm' : 'iterm';
terminalSelect.value = preferredTerminal;
terminalSelect.onchange();
assert.equal(plugin.settings.cliTerminal, preferredTerminal);
console.log('PASS primary-only delegation folds and standard select menus for Codex and primary terminal');

// Regression: closing models auto-saves immediately and never re-enables disabled active defaults.
{
  let saves = 0;
  const s = deepMerge(DEFAULTS, {
    delegate: { dsh: { model: 'deepseek-v4-pro' } },
    models: {
      enabled: ['dsh-default', 'deepseek-v4-pro', 'deepseek-v41-flash'],
      defaultByAgent: { dsh: 'deepseek-v4-pro' },
    },
  });
  const p2 = {
    settings: s,
    saveSettings: async () => { saves++; },
    agentEnabled: (id) => id === 'dsh',
    isPrimary: () => true,
    defaultTarget: () => 'dsh',
    allModels: (custom = []) => [
      { id: 'dsh-default', agent: 'dsh', name: '不指定（使用 DSH 当前默认模型）', tags: [] },
      { id: 'deepseek-v4-pro', agent: 'dsh', name: 'DeepSeek-V4-Pro', tags: [] },
      { id: 'deepseek-v41-flash', agent: 'dsh', name: 'DeepSeek-V4.1-Flash', tags: [] },
      ...custom,
    ],
    modelsFor: (id) => p2.allModels().filter((m) => m.agent === id),
    modelById: (id) => p2.allModels().find((m) => m.id === id) || null,
    modelEnabled: (id) => s.models.enabled.includes(id),
    defaultModel: (id) => s.delegate[id]?.model ?? '',
    usage: { meta: new Map(), files: new Map(), errors: [] },
    store: { days: {} },
  };
  const t2 = new AgentDeckSettingsTab({}, p2);
  let scrolledTo = null;
  t2.containerEl = { querySelector: (sel) => ({ scrollIntoView: () => { scrolledTo = sel; } }) };
  t2.display = () => {};

  const mBody = new Element();
  t2.renderDelegate(mBody);
  const savesBeforeToggle = saves;
  const proRow = mBody.all().find((el) => el.classList.contains('ad-modelrow') && el.dataset.id === 'deepseek-v4-pro');
  const proToggle = proRow.all().find((el) => el.classList.contains('ad-switch'));
  await proToggle.onclick();
  assert.equal(saves, savesBeforeToggle + 1, 'toggling a model saves immediately without requiring draft bar');
  assert.ok(!s.models.enabled.includes('deepseek-v4-pro'), 'closed model stays disabled even when it was default');
  assert.equal(s.delegate.dsh.model, 'dsh-default', 'closing active default switches cleanly to dsh-default');

  // Re-sync must not push closed model back into enabled.
  syncDelegationSettings(s);
  assert.ok(!s.models.enabled.includes('deepseek-v4-pro'));

  // Clicking "全部开启" enables all, then "全部关闭" disables all DSH models cleanly and falls back to "".
  const mBody2 = new Element();
  t2.renderDelegate(mBody2);
  const openAllBtn = mBody2.all().find((el) => el.classList.contains('ad-linkbtn') && el.options.text === '全部开启');
  await openAllBtn.onclick();
  assert.equal(s.models.enabled.length, 3);
  const mBody3 = new Element();
  t2.renderDelegate(mBody3);
  const savesBeforeCloseAll = saves;
  const closeAllBtn = mBody3.all().find((el) => el.classList.contains('ad-linkbtn') && el.options.text === '全部关闭');
  await closeAllBtn.onclick();
  assert.equal(saves, savesBeforeCloseAll + 1);
  assert.deepEqual(s.models.enabled, []);
  assert.equal(s.delegate.dsh.model, '', 'disabling all models leaves agent unspecified ("")');

  // Legacy v1.13.3 vault upgrade migrates built-in DeepSeek presets to "dsh-default" once,
  // preserves custom/explicit user selections afterwards, and keeps dsh-default toggleable.
  const upgraded = {
    delegate: { dsh: { model: 'deepseek-v41-flash' } },
    models: { enabled: ['deepseek-v41-flash', 'deepseek-v4-pro'] },
  };
  syncDelegationSettings(upgraded, {
    delegate: { dsh: { model: 'deepseek-v41-flash' } },
    models: { enabled: ['deepseek-v41-flash', 'deepseek-v4-pro'] },
  });
  assert.ok(upgraded.models.enabled.includes('dsh-default'), 'upgraded vault receives dsh-default option once');
  assert.ok(upgraded.models.enabled.includes('minimax-default') && upgraded.models.enabled.includes('gemini-default'), 'upgraded vault seeds new built-in *-default models once');
  assert.equal(upgraded.delegate.dsh.model, 'dsh-default', 'legacy built-in DSH preset migrates to dsh-default');
  assert.equal(upgraded.models.defaultByAgent, undefined);
  assert.equal(upgraded.dshDefaultSeeded, true);

  // Explicit user override afterwards survives re-sync, as do custom third-party DSH models on upgrade.
  upgraded.delegate.dsh.model = 'deepseek-v4-pro';
  upgraded.models.enabled = upgraded.models.enabled.filter((id) => id !== 'dsh-default' && id !== 'minimax-default');
  syncDelegationSettings(upgraded, upgraded);
  assert.equal(upgraded.delegate.dsh.model, 'deepseek-v4-pro', 'explicit selection after migration is preserved');
  assert.ok(!upgraded.models.enabled.includes('dsh-default'), 'subsequent sync respects user turning off dsh-default');
  assert.ok(!upgraded.models.enabled.includes('minimax-default'), 'subsequent sync respects user turning off seeded *-default models');

  const customDsh = {
    delegate: { dsh: { model: 'custom-third-party-model' } },
    models: { enabled: ['custom-third-party-model'] },
  };
  syncDelegationSettings(customDsh, {
    delegate: { dsh: { model: 'custom-third-party-model' } },
    models: { enabled: ['custom-third-party-model'] },
  });
  assert.equal(customDsh.delegate.dsh.model, 'custom-third-party-model', 'explicit custom third-party DSH model survives upgrade');
  assert.ok(customDsh.models.enabled.includes('dsh-default'), 'dsh-default is still seeded alongside custom model');

  // jumpToAgentModels expands both the Agent card and its embedded Available models sub-accordion.
  s.ui.delegateGroups.dsh.open = false;
  s.ui.modelGroups.dsh.open = false;
  t2.subOpen['models-dsh'] = false;
  t2.jumpToAgentModels('dsh');
  assert.equal(s.ui.delegateGroups.dsh.open, true);
  assert.equal(s.ui.modelGroups.dsh.open, true);
  assert.equal(t2.subOpen['agent-config'], true);
  assert.equal(t2.subOpen['models-dsh'], true);
  assert.equal(t2._scrollToModels, 'dsh');
  console.log('PASS closing models auto-saves immediately, never snaps back, seeds dsh-default once on upgrade, and jumpToAgentModels expands target group');
}

// Search and capability filters: isolate matching Agents, expand temporarily without mutating saved folds, and restore.
{
  const prevCodexOpen = plugin.settings.ui.delegateGroups.codex.open;
  const prevCodexModelsOpen = tab.subOpen['models-codex'];
  plugin.settings.ui.delegateGroups.codex.open = false;
  tab.subOpen['models-codex'] = false;
  tab.search = 'GPT-6.1 Sol';
  const filteredBody = new Element();
  tab.renderDelegate(filteredBody);
  const shownAgents = filteredBody.all().filter(el => el.classList.contains('ad-delegate-agent'));
  assert.deepEqual(shownAgents.map(el => el.dataset.agent), ['codex'], 'search filters Agent list to matching models');
  assert.equal(shownAgents[0].open, true, 'matching Agent card opens temporarily while searching');
  assert.equal(shownAgents[0].all().find(el => el.classList.contains('ad-modelgroup'))?.open, true, 'matching Available models opens temporarily while searching');
  assert.equal(filteredBody.all().find(el => el.classList.contains('ad-delegate-passive')), undefined, 'passive section hides while filtering models');
  assert.equal(plugin.settings.ui.delegateGroups.codex.open, false, 'search auto-expand never mutates persisted delegateGroups state');
  assert.equal(tab.subOpen['models-codex'], false, 'search auto-expand never mutates subOpen state');

  tab.search = 'no-such-model-xyz';
  const emptyBody = new Element();
  tab.renderDelegate(emptyBody);
  assert.ok(emptyBody.all().find(el => el.classList.contains('ad-empty') && el.options.text === '没有符合条件的模型'), 'shows empty notice when no models match');

  tab.search = '';
  const restoredBody = new Element();
  tab.renderDelegate(restoredBody);
  const restoredCodex = restoredBody.all().find(el => el.classList.contains('ad-delegate-agent') && el.dataset.agent === 'codex');
  assert.equal(restoredCodex.open, false, 'clearing search restores collapsed Agent state');
  assert.equal(restoredCodex.all().find(el => el.classList.contains('ad-modelgroup'))?.open, false, 'clearing search restores collapsed Available models state');
  plugin.settings.ui.delegateGroups.codex.open = prevCodexOpen;
  tab.subOpen['models-codex'] = prevCodexModelsOpen;
  console.log('PASS model search/filtering expands matches non-destructively and restores fold state');
}

// Redesigned Delegation tab invariants: order sync, summary pills, cwd tucked under More settings, custom ACP switches.
{
  const savedCwd = plugin.settings.ui.agentOrders;
  plugin.settings.ui.agentOrders = { ...(savedCwd || {}), delegation: ['hermes', 'codex', 'claude'] };
  plugin.settings.customAcpAgents = [{ id: 'kiro', name: 'Kiro', command: 'kiro-cli', args: 'acp', enabled: true, autoApprove: true }];
  const reorderedBody = new Element();
  tab.renderDelegate(reorderedBody);
  const orderedAgents = reorderedBody.all().filter(el => el.classList.contains('ad-delegate-agent')).map(el => el.dataset.agent);
  assert.deepEqual(orderedAgents.slice(0, 3), ['hermes', 'codex', 'claude'], 'Agent 配置 accordion follows delegation order');

  for (const card of reorderedBody.all().filter(el => el.classList.contains('ad-delegate-agent'))) {
    const pills = card.all().filter(el => el.classList.contains('ad-delegate-pill'));
    assert.ok(pills.length >= 2, `${card.dataset.agent} summary displays live model/mode pills`);
    const cwdLabel = card.all().find(el => el.options.text === '工作目录');
    assert.ok(cwdLabel && moreAncestor(cwdLabel), `${card.dataset.agent} 工作目录 is tucked inside 更多设置`);
  }

  const customItem = reorderedBody.all().find(el => el.classList.contains('ad-custom-acp__item'));
  assert.ok(customItem, 'custom ACP entry renders inside Agent 配置 card');
  assert.ok(customItem.all().some(el => el.classList.contains('ad-switch')), 'custom ACP uses unified ad-switch toggle');
  assert.equal(customItem.all().filter(el => el.tag === 'input' && el.attrs?.type === 'checkbox').length, 0, 'custom ACP does not render raw checkbox');
  plugin.settings.customAcpAgents = [];
  plugin.settings.ui.agentOrders = savedCwd;
  console.log('PASS redesigned Delegation layout: synced order, summary pills, cwd inside More settings, unified custom ACP toggle');
}

// Verify streamlined Dreaming and Recording tab placement (Experiments hosts MCP/CLI).
{
  const recPage = new Element();
  tab.renderRecord(recPage);
  assert.ok(recPage.all().some(el => el.options.text === '展示与维护'), 'Recording tab includes Display & Maintenance');
  plugin.settings.remoteHosts = [{ id: 'gpu1', host: 'gpu-01', label: 'gpu-01', enabled: true, agents: ['claude'] }];
  const recWithRemote = new Element();
  tab.renderRecord(recWithRemote);
  assert.ok(recWithRemote.all().some(el => el.options.text === 'SSH 远端同步多少天'), 'SSH history days appears once a remote host is configured');
  plugin.settings.remoteHosts = [];

  const expPage = new Element();
  tab.renderExperimental(expPage);
  assert.ok(expPage.all().some(el => el.options.text === '外部 Agent 接入（MCP / CLI）'), 'Experiments tab hosts Memory MCP card');
  assert.ok(!expPage.all().some(el => el.options.text === 'AI 协作回顾'), 'Experiments tab no longer contains AI 协作回顾');

  const pDream = {
    ...plugin,
    app: {},
    dreaming: {
      storeMode: true,
      dir: 'Agent Deck/记忆',
      busy: false,
      progress: { phase: 'idle', message: '' },
      sharing: { busy: false, status: '' },
      loadEntries: async () => [],
      listArchivedPaths: async () => [],
    },
  };
  const dreamTab = new AgentDeckSettingsTab({}, pDream);
  const dreamPage = new Element();
  dreamTab.renderDream(dreamPage);
  dreamTab.hide();
  assert.ok(!dreamPage.all().some(el => el.options.text === '外部 Agent 接入（MCP / CLI）'), 'Dreaming tab no longer contains Memory MCP card');
  assert.equal(dreamPage.all().find(el => el.options.text === '长期记忆笔记'), undefined, 'legacy single-file path hidden in storeMode');
  assert.equal(dreamPage.all().find(el => el.options.text === 'Dream 后自动给来源行补块号（^mem-*）'), undefined, 'autoAnchor toggle streamlined out');
  assert.equal(dreamPage.all().find(el => el.options.text === '补齐 OKF 元信息'), undefined, 'legacy OKF backfill button streamlined out');
  console.log('PASS tab placement and streamlined Dreaming/Recording controls');
}

// Verify every Settings tab renders a top TOC and clicking an item scrolls and expands <details> when needed.
{
  const expectedTocByTab = {
    delegate: ['默认委派到', 'Agent 配置', '路由与发送规则', '多任务与终端'],
    record: ['来源与扫描', '日记与归档', '任务结论与总结模型', '工作日志', '展示与维护'],
    dream: ['记忆库工作区', 'Dreaming · 长期记忆', '与其他 Agent 共享记忆'],
    experimental: ['工具与隔离', '本地全文索引', '外部 Agent 提示词', '本机客户端接入', '手动复制配置'],
    about: ['Agent Deck', '其他作品', '版本与支持', '界面语言', '核心结构与信息流转', '常用操作'],
  };
  const tocTab = new AgentDeckSettingsTab({}, {
    ...plugin,
    vaultPath: '/tmp/ad-toc-test',
    manifest: { version: '1.13.38' },
    usage: { files: new Map(), meta: new Map(), errors: [] },
    app: {},
    dreaming: {
      storeMode: false,
      dir: 'Agent Deck/记忆',
      busy: false,
      progress: { phase: 'idle', message: '' },
      sharing: { busy: false, status: '' },
    },
    contextCore: {
      listMcpClients: () => [],
      installMcpClient: () => {},
      uninstallMcpClient: () => {},
      peekVaultIndexStatus: () => ({ exists: false, ftsEngine: 'sqlite-fts5' }),
    },
  });
  for (const [tabId, labels] of Object.entries(expectedTocByTab)) {
    tocTab.tab = tabId;
    tocTab.containerEl = new Element();
    tocTab.containerEl.ownerDocument = { activeElement: null };
    tocTab.display();
    const tocEl = tocTab.containerEl.all().find(el => el.classList.contains('ad-set-toc'));
    assert.ok(tocEl && !tocEl.hidden, `${tabId} renders top TOC bar`);
    const btns = tocEl.all().filter(el => el.classList.contains('ad-set-toc__item'));
    assert.deepEqual(btns.map(b => b.options.text), labels, `${tabId} TOC lists expected section labels`);
    const lastIdx = btns.length - 1;
    const scrolled = [];
    const targetCard = tocTab._tocItems.at(-1)?.el;
    assert.ok(targetCard, `${tabId} TOC target element exists`);
    targetCard.scrollIntoView = (opts) => scrolled.push(opts);
    btns[lastIdx].onclick();
    assert.equal(scrolled.length, 1, `${tabId} TOC jump scrolls to target section`);
    if (tabId === 'experimental') {
      assert.equal(targetCard.open, true, 'experimental TOC jump opens collapsed details section');
    }
  }
  tocTab.hide();
  console.log('PASS all 5 Settings tabs render top TOC with jump behavior');
}

const expectedDiagramKeywords = {
  zh: ['远端', '接力', '工作日志', '共享'],
  'zh-TW': ['遠端', '接力', '工作日誌', '共享'],
  en: ['Remote', 'Relay', 'Work Logs', 'Shared Memory'],
};
const forbiddenDiagramInternals = ['JSONL', 'node:sqlite', 'LevelDB', 'FTS5', 'stdio MCP', 'clientBridge', 'plugin.api', 'Stable-First'];
for (const lang of ['zh', 'zh-TW', 'en']) {
  const diagram = aboutArchitectureMermaid(lang);
  assert.ok(diagram.includes('22'), `${lang} about architecture diagram reflects 22 built-in agents`);
  assert.ok(diagram.includes('Dreaming'), `${lang} about architecture diagram includes Dreaming`);
  for (const kw of expectedDiagramKeywords[lang]) {
    assert.ok(diagram.includes(kw), `${lang} about architecture diagram includes ${kw}`);
  }
  for (const tech of forbiddenDiagramInternals) {
    assert.ok(!diagram.includes(tech), `${lang} about architecture diagram omits technical detail ${tech}`);
  }
  assert.ok(!diagram.includes('14 Built-in') && !diagram.includes('14 家内置'), `${lang} about architecture diagram has no stale 14-agent count`);
}
console.log('PASS about architecture mermaid reflects current capabilities cleanly across zh/zh-TW/en');

// Verify About tab renders persistent update banner & correct #wishlist Roadmap anchor.
{
  const openedUrls = [];
  let saves = 0;
  let refreshes = 0;
  const pAbout = {
    ...plugin,
    manifest: { version: '1.13.43' },
    usage: { files: new Map(), meta: new Map(), errors: [] },
    app: {},
    settings: {
      ...plugin.settings,
      updateLatestVersion: '1.13.44',
      updateLatestUrl: 'https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44',
      updateSkippedVersion: '',
    },
    openExternal(url) { openedUrls.push(url); },
    saveSettings() { saves++; return Promise.resolve(); },
    refreshUI() { refreshes++; },
  };
  const aboutTab = new AgentDeckSettingsTab({}, pAbout);
  aboutTab.tab = 'about';
  aboutTab.containerEl = new Element();
  aboutTab.containerEl.ownerDocument = { activeElement: null };
  aboutTab.display();

  const setBody = aboutTab.containerEl.all().find(el => el.classList.contains('ad-set-body'));
  assert.ok(setBody && setBody.children.length >= 3, 'About tab renders top 3 cards');
  assert.ok(setBody.children[0].classList.contains('ad-about-intro'), 'Agent Deck intro is card 1');
  assert.ok(setBody.children[0].all().some(el => el.classList.contains('ad-about-version-pill') && el.options.text === 'v1.13.43'), 'intro shows version pill');
  assert.ok(setBody.children[1].classList.contains('ad-about-works'), 'More Works is card 2');
  assert.ok(setBody.children[1].all().some(el => el.options.text === '其他作品'), 'card 2 is titled 其他作品');
  assert.ok(setBody.children[2].classList.contains('ad-about-support'), 'Version and Support is card 3');

  const banner = aboutTab.containerEl.all().find(el => el.classList.contains('ad-about-update'));
  assert.ok(banner, 'About tab displays persistent update banner when newer version is recorded');
  assert.ok(banner.all().some(el => String(el.options.text || '').includes('1.13.44')));
  const wikiBtn = aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '查看 Wiki 文档');
  assert.ok(wikiBtn, 'About tab exposes View Wiki button in Version and Support card');
  assert.ok(wikiBtn.classList.contains('ad-btn--cta'), 'View Wiki button is primary CTA');
  wikiBtn.onclick();
  assert.equal(openedUrls[0], 'https://github.com/MatsuriMW/obsidian-agent-deck/wiki');

  const repoBtn = aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '打开 GitHub 仓库');
  assert.ok(repoBtn.classList.contains('ad-about-link-btn'), 'repo button uses quiet link style');
  repoBtn.onclick();
  assert.equal(openedUrls[1], 'https://github.com/MatsuriMW/obsidian-agent-deck');

  const issueBtn = aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '反馈 Issue');
  assert.ok(issueBtn.classList.contains('ad-about-link-btn'), 'issue button uses quiet link style');
  issueBtn.onclick();
  assert.equal(openedUrls[2], 'https://github.com/MatsuriMW/obsidian-agent-deck/issues');

  const roadmapBtn = aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '查看 Roadmap');
  assert.ok(roadmapBtn.classList.contains('ad-about-link-btn'), 'roadmap button uses quiet link style');
  roadmapBtn.onclick();
  assert.equal(openedUrls[3], 'https://matsuri.site/portfolio/journal-workflow/?utm_source=agent-deck&utm_medium=settings#wishlist');

  const visionBtn = aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '我们的愿景');
  assert.ok(visionBtn, 'About tab exposes Our Vision button in Version and Support card');
  assert.ok(visionBtn.classList.contains('ad-about-link-btn'), 'vision button uses quiet link style');
  visionBtn.onclick();
  assert.equal(openedUrls[4], 'https://matsuri.site/portfolio/journal-workflow/?utm_source=agent-deck&utm_medium=settings#vision');

  const expectedWorks = [
    ['nautilus-spiral', 'obsidian', 'https://community.obsidian.md/plugins/nautilus-spiral'],
    ['whiteboard-sidebar', 'github', 'https://github.com/MatsuriMW/whiteboard-sidebar'],
    ['notchpad', 'github', 'https://github.com/MatsuriMW/notchpad'],
    ['roam-backlinks', 'obsidian', 'https://community.obsidian.md/plugins/roam-backlinks'],
    ['logseq-style-tasks', 'obsidian', 'https://community.obsidian.md/plugins/logseq-style-tasks'],
    ['blog', 'blog', 'https://matsuri.site/'],
  ];
  const workBtns = setBody.children[1].all().filter(el => el.classList.contains('ad-about-work-item'));
  assert.equal(workBtns.length, expectedWorks.length, 'More Works renders all 6 works');
  expectedWorks.forEach(([id, src, url], idx) => {
    assert.equal(workBtns[idx].attrs['data-work'], id);
    const srcEl = workBtns[idx].all().find(el => el.classList.contains('ad-about-work-src'));
    assert.equal(srcEl?.attrs['data-source'], src);
    const before = openedUrls.length;
    workBtns[idx].onclick();
    assert.equal(openedUrls[before], url);
  });
  openedUrls.length = 5;

  const aboutAuthor = aboutTab.containerEl.all().find((el) => el.classList.contains('ad-about-author') && !el.classList.contains('ad-about-community'));
  assert.ok(aboutAuthor, 'about tab renders author attribution line');
  assert.ok(aboutAuthor.all().some((el) => String(el.options.text || '').includes('马自立')), 'about tab displays author credit');
  const socialBtns = aboutAuthor.all().filter((el) => el.classList.contains('ad-about-social-btn'));
  assert.deepEqual(socialBtns.map((el) => el.attrs['data-social']), ['douyin', 'xiaohongshu'], 'about tab renders clickable Douyin and Xiaohongshu icon buttons');
  socialBtns[0].onclick();
  socialBtns[1].onclick();
  assert.deepEqual(openedUrls.slice(5, 7), [
    'https://v.douyin.com/jZEnPKH5etA/',
    'https://www.xiaohongshu.com/user/profile/622da76b00000000100083ac',
  ], 'social icon buttons open Douyin and Xiaohongshu author URLs');

  const communityRow = aboutTab.containerEl.all().find((el) => el.classList.contains('ad-about-community'));
  assert.ok(communityRow, 'about tab renders user groups row below author');
  assert.ok(communityRow.all().some((el) => String(el.options.text || '').includes('用户群')), 'about tab labels user groups row');
  const communityBtns = communityRow.all().filter((el) => el.classList.contains('ad-about-social-btn'));
  assert.deepEqual(communityBtns.map((el) => el.attrs['data-community']), ['douyin', 'xiaohongshu', 'discord'], 'community row exposes Douyin, Xiaohongshu, and Discord buttons');
  const qrPop = communityRow.all().find((el) => el.classList.contains('ad-about-qr-pop'));
  const qrImg = qrPop?.all().find((el) => el.tag === 'img' && el.classList.contains('ad-about-qr-pop__img'));
  assert.ok(qrPop && qrImg && Object.hasOwn(qrImg.attrs || {}, 'src'), 'Xiaohongshu community button includes QR hover popover image');
  communityBtns[0].onclick();
  communityBtns[1].onclick();
  communityBtns[2].onclick();
  assert.deepEqual(openedUrls.slice(7, 10), [
    'https://v.douyin.com/group/730667959339',
    'https://matsuri.site/portfolio/journal-workflow/?utm_source=agent-deck&utm_medium=settings#community',
    'https://discord.gg/hVPpAnChv7',
  ], 'community buttons open Douyin group, Xiaohongshu community page, and Discord invite');

  const skipBtn = banner.all().find(el => el.tag === 'button' && el.options.text === '跳过此版');
  assert.ok(skipBtn, 'About update banner exposes Skip button when not yet skipped');
  skipBtn.onclick();
  assert.equal(pAbout.settings.updateSkippedVersion, '1.13.44');
  assert.equal(saves, 1);
  assert.equal(refreshes, 1);

  // When skipped, About still surfaces the banner with the skipped badge, while hiding once up to date.
  const badge = aboutTab.containerEl.all().find(el => el.classList.contains('ad-about-update__badge'));
  assert.ok(badge, 'About banner remains visible with skipped badge even after skipping');
  pAbout.manifest.version = '1.13.44';
  aboutTab.display();
  assert.equal(aboutTab.containerEl.all().find(el => el.classList.contains('ad-about-update')), undefined, 'About banner disappears once current matches latest');

  pAbout.manifest.version = '1.13.43';
  pAbout.app = { hostBridge: { managesPluginUpdates: true } };
  aboutTab.display();
  assert.equal(aboutTab.containerEl.all().find(el => el.classList.contains('ad-about-update')), undefined, 'About banner is hidden when host manages plugin updates');
  assert.equal(aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '检查更新'), undefined, 'About Check for updates button is hidden when host manages plugin updates');
  assert.equal(aboutTab.containerEl.all().find(el => String(el.options.text || '') === '自动检查新版本'), undefined, 'About auto-check toggle is hidden when host manages plugin updates');
  assert.ok(aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '查看 Wiki 文档'), 'About keeps View Wiki button');
  assert.ok(aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '打开 GitHub 仓库'), 'About keeps GitHub repository button');
  assert.ok(aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '反馈 Issue'), 'About keeps Issue button');
  assert.ok(aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '查看 Roadmap'), 'About keeps Roadmap button');
  assert.ok(aboutTab.containerEl.all().find(el => el.tag === 'button' && el.options.text === '我们的愿景'), 'About keeps Our Vision button');
  aboutTab.hide();
  console.log('PASS About tab update banner, skip flow, and #wishlist Roadmap link');
}

// Verify unified collapsible client lists (defaults, forceOpen during search/scan, TOC expansion, and Wiki anchor/openExternal).
{
  const { setLanguage } = await import('../src/i18n.js');
  const openedExternal = [];
  const pCol = {
    ...plugin,
    agentEnabled: (id) => id !== 'muse',
    vaultPath: '/tmp/ad-collapse-test',
    manifest: { version: '1.21.1' },
    usage: { files: new Map(), meta: new Map(), errors: [] },
    app: {},
    openExternal(url) { openedExternal.push(url); },
    dreaming: {
      storeMode: false,
      dir: 'Agent Deck/记忆',
      busy: false,
      progress: { phase: 'idle', message: '' },
      sharing: { busy: false, status: '' },
    },
    contextCore: {
      listMcpClients: () => [
        { id: 'claude', label: 'Claude Code', configPath: '/tmp/.claude.json', status: 'connected', currentAllowWrite: false, installed: true, detected: true },
        { id: 'codex', label: 'Codex', configPath: '/tmp/.codex/config.toml', status: 'missing', installed: false, detected: false },
      ],
      installMcpClient: () => ({ label: 'Codex', restartHint: '' }),
      uninstallMcpClient: () => {},
      listRecallHookClients: () => [],
      installRecallHook: () => ({ label: 'DSH', restartHint: '' }),
      uninstallRecallHook: () => {},
      peekVaultIndexStatus: () => ({ exists: false, ftsEngine: 'sqlite-fts5' }),
    },
  };
  const colTab = new AgentDeckSettingsTab({}, pCol);
  colTab.modelRow = tab.modelRow;

  // 1. Delegation: default-target open by default, agent-config & custom-acp collapsed by default; search auto-opens without mutating subOpen.
  colTab.tab = 'delegate';
  colTab.containerEl = new Element();
  colTab.containerEl.ownerDocument = { activeElement: null };
  colTab.display();
  const findSection = (el, key) => el.all().find(n => n.tag === 'details' && n.dataset?.section === key);
  assert.equal(findSection(colTab.containerEl, 'default-target')?.open, true, 'default-target card starts expanded');
  assert.equal(findSection(colTab.containerEl, 'agent-config')?.open, false, 'agent-config card starts collapsed');
  assert.equal(findSection(colTab.containerEl, 'custom-acp')?.open, false, 'custom-acp section starts collapsed');

  colTab.search = 'GPT-6.1 Sol';
  colTab.display();
  assert.equal(findSection(colTab.containerEl, 'agent-config')?.open, true, 'agent-config expands automatically while searching models');
  assert.equal(colTab.subOpen['agent-config'], undefined, 'search forceOpen does not mutate persisted subOpen');
  colTab.search = '';
  colTab.display();
  assert.equal(findSection(colTab.containerEl, 'agent-config')?.open, false, 'clearing model search restores collapsed agent-config card');

  colTab.openTab('models');
  assert.equal(colTab.subOpen['agent-config'], true, 'openTab(models) expands agent-config');

  // 2. Recording: enabled-agents, disabled-agents, custom-tracking, remote-hosts start collapsed; scan discovery auto-opens custom-tracking cleanly.
  colTab.tab = 'record';
  colTab.containerEl = new Element();
  colTab.containerEl.ownerDocument = { activeElement: null };
  colTab.display();
  for (const key of ['enabled-agents', 'disabled-agents', 'custom-tracking', 'remote-hosts']) {
    assert.equal(findSection(colTab.containerEl, key)?.open, false, `Recording ${key} starts collapsed`);
  }
  colTab._customTrackingScan = { ran: true, candidates: [] };
  colTab.display();
  assert.equal(findSection(colTab.containerEl, 'custom-tracking')?.open, true, 'custom-tracking expands while scan discovery results are shown');
  assert.equal(colTab.subOpen['custom-tracking'], undefined, 'scan discovery forceOpen does not mutate persisted subOpen');
  colTab._customTrackingScan = null;

  // Wiki link routes click through plugin.openExternal and switches to English anchor in en locale.
  const zhWiki = colTab.containerEl.all().find(el => el.tag === 'a' && String(el.attrs?.href || '').includes('Supported-Agents-and-Models'));
  assert.ok(zhWiki);
  zhWiki.onclick({ preventDefault() {} });
  assert.ok(openedExternal[0].endsWith('#%E4%B8%89%E5%85%A8%E9%83%A8-22-%E5%AE%B6%E5%86%85%E7%BD%AE-agent--%E8%87%AA%E5%AE%9A%E4%B9%89-acp-%E8%83%BD%E5%8A%9B%E7%9F%A9%E9%98%B5'));
  try {
    setLanguage('en');
    colTab.display();
    const enWiki = colTab.containerEl.all().find(el => el.tag === 'a' && String(el.attrs?.href || '').includes('Supported-Agents-and-Models'));
    assert.equal(enWiki?.attrs?.href, 'https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Supported-Agents-and-Models.en#3-full-22-built-in-agents--custom-acp-matrix');
  } finally {
    setLanguage('zh');
  }

  // 3. Experimental: mcp-clients starts collapsed with connected count, and TOC jump opens it + persists subOpen.
  colTab.tab = 'experimental';
  colTab.containerEl = new Element();
  colTab.containerEl.ownerDocument = { activeElement: null };
  colTab.display();
  const mcpDetails = findSection(colTab.containerEl, 'mcp-clients');
  assert.equal(mcpDetails?.open, false, 'mcp-clients starts collapsed');
  const mcpCountEl = mcpDetails?.all().find(el => el.classList.contains('ad-subdetails__count'));
  assert.equal(mcpCountEl?.textContent ?? mcpCountEl?.options?.text, '已接入 1 / 2');
  const mcpTocBtn = colTab.containerEl.all().find(el => el.classList.contains('ad-set-toc__item') && el.options.text === '本机客户端接入');
  assert.ok(mcpTocBtn, 'Experimental TOC includes 本机客户端接入');
  mcpTocBtn.onclick();
  assert.equal(mcpDetails.open, true, 'clicking 本机客户端接入 TOC item opens mcp-clients');
  assert.equal(colTab.subOpen['mcp-clients'], true, 'TOC jump persists mcp-clients open state');

  // 4. About: about-agents starts collapsed with built-in agent count.
  colTab.tab = 'about';
  colTab.containerEl = new Element();
  colTab.containerEl.ownerDocument = { activeElement: null };
  colTab.display();
  const aboutAgentsDetails = findSection(colTab.containerEl, 'about-agents');
  assert.equal(aboutAgentsDetails?.open, false, 'About built-in agent list starts collapsed');
  assert.equal(aboutAgentsDetails?.all().find(el => el.classList.contains('ad-subdetails__count'))?.options?.text, String(AGENT_ORDER.length));

  colTab.hide();
  console.log('PASS collapsible client lists, forceOpen behavior, TOC persistence, and direct Wiki anchor routing');
}
});
