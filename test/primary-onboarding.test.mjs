import assert from 'node:assert/strict';
import { register } from 'node:module';
import { test } from 'node:test';

register('data:text/javascript,' + encodeURIComponent(`export async function resolve(s,c,n){if(s==='obsidian')return {url:'data:text/javascript,export class Notice{};export class Modal{};',shortCircuit:true};return n(s,c);}`));

const { initializePrimaryAgents } = await import('../src/scan-coordinator.js');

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
