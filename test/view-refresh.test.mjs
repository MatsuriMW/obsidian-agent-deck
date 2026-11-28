import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import esbuild from 'esbuild';
import {pathToFileURL} from 'node:url';
const root=path.resolve(import.meta.dirname,'..');
const stubs={
 obsidian:'export class ItemView{constructor(leaf){Object.assign(this,leaf)}registerEvent(){}};export class Menu{};export class Modal{};',
 './icons.js':'export function agentIcon(){};export function setLucide(){};export function stateIcon(){};',
 './lattice.js':'export function lattice(){};',
 './editor.js':'export const SESSION_MIME="test";'
};
const bundle=await esbuild.build({entryPoints:[path.join(root,'src/view.js')],bundle:true,format:'esm',platform:'node',write:false,plugins:[{name:'view-surfaces',setup(b){b.onResolve({filter:/.*/},a=>stubs[a.path]?{path:a.path,namespace:'ui'}:undefined);b.onLoad({filter:/.*/,namespace:'ui'},a=>({contents:stubs[a.path]}))}}]});
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-view-'));
try{
 const file=path.join(dir,'view.mjs');fs.writeFileSync(file,bundle.outputFiles[0].text);
 const {AgentDeckView}=await import(pathToFileURL(file));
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
}finally{delete globalThis.document;fs.rmSync(dir,{recursive:true,force:true})}
