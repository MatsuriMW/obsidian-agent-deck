import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { loadPluginBundle } from './helpers/load-plugin.mjs';

const menubarStubs = {
  define: { 'process.platform': '"darwin"' },
  extraStubs: {
    './menubar.swift': 'export default "test Swift source";',
    './agent-assets.js': 'export function agentImageBuffer(){return null}',
  },
};
const { MenuBarBridge } = await loadPluginBundle("export * from './src/menubar.js';", menubarStubs);
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-menubar-test-'));
function fixture(settings = {}) {
  const calls = { saved: 0, launched: 0, switched: [] };
  const p = { settings, settingTab: { mbSwitch: { setOn: value => calls.switched.push(value) } }, saveSettings: async () => calls.saved++, notice() {} };
  const bridge = new MenuBarBridge(p);
  const id = Math.random().toString(36).slice(2, 8);
  bridge.dir = path.join(root, id);
  bridge.binPath = path.join(bridge.dir, 'helper');
  bridge.hashPath = path.join(bridge.dir, 'hash');
  bridge.cmdDir = path.join(bridge.dir, 'cmds');
  bridge.pidPath = path.join(bridge.dir, 'menubar.pid');
  bridge.statePath = path.join(bridge.dir, 'menubar.json');
  bridge.sockPath = path.join(root, `${id}.sock`);
  bridge.ipc.sockPath = bridge.sockPath;
  bridge.writeAgentIcons = () => {}; bridge.compile = async () => {}; bridge.launch = () => calls.launched++; bridge.update = () => {};
  bridge.show = () => assert.fail('first compilation must not open the panel');
  return { p, bridge, calls };
}
test('first successful compilation persists enabled state, updates the switch and only launches the icon helper', async () => {
  const f = fixture();
  try {
    await f.bridge.start();
    assert.equal(f.p.settings.showMenuBar, true);
    assert.equal(f.calls.saved, 1);
    assert.equal(f.calls.switched.at(-1), true);
    assert.equal(f.calls.launched, 1);
  } finally { clearInterval(f.bridge.timer); f.bridge.ipc?.stop(); }
});
test('explicitly disabled state and disabling during compilation never get overridden', async () => {
  const off = fixture({ showMenuBar: false }); await off.bridge.start(); assert.equal(off.calls.launched, 0);
  const f = fixture(); let release;
  f.bridge.compile = () => new Promise(resolve => { release = resolve; });
  const pending = f.bridge.start();
  while (!release) await new Promise(resolve => setTimeout(resolve, 1));
  f.p.settings.showMenuBar = false; release(); await pending;
  assert.equal(f.p.settings.showMenuBar, false); assert.equal(f.calls.launched, 0); assert.equal(f.calls.saved, 0);
});

test('MenuBarBridge drains togglePin commands from cmds directory without stealing focus', () => {
  const pins = new Set();
  const f = fixture({ menuBarPinnedSids: [] });
  f.p.setMenuBarSessionPinned = (sid, want) => {
    if (want) pins.add(sid); else pins.delete(sid);
    f.p.settings.menuBarPinnedSids = [...pins];
    return true;
  };
  fs.mkdirSync(f.bridge.cmdDir, { recursive: true });
  fs.writeFileSync(path.join(f.bridge.cmdDir, '001.json'), JSON.stringify({ action: 'togglePin', sid: 'ses-1', pinned: true }));
  assert.equal(f.bridge.drainCommands(), true);
  assert.deepEqual(f.p.settings.menuBarPinnedSids, ['ses-1']);
  assert.equal(fs.readdirSync(f.bridge.cmdDir).length, 0);
});

test('MenuBarBridge drains setNowGroupBy commands and ignores invalid modes', () => {
  const f = fixture({ ui: { nowGroupBy: 'project' } });
  let refreshed = 0;
  f.p.refreshUI = () => { refreshed++; };
  fs.mkdirSync(f.bridge.cmdDir, { recursive: true });
  fs.writeFileSync(path.join(f.bridge.cmdDir, '001.json'), JSON.stringify({ action: 'setNowGroupBy', mode: 'bogus' }));
  assert.equal(f.bridge.drainCommands(), false);
  assert.equal(f.p.settings.ui.nowGroupBy, 'project');

  fs.writeFileSync(path.join(f.bridge.cmdDir, '002.json'), JSON.stringify({ action: 'setNowGroupBy', mode: 'status' }));
  assert.equal(f.bridge.drainCommands(), true);
  assert.equal(f.p.settings.ui.nowGroupBy, 'status');
  assert.equal(refreshed, 1);
  assert.equal(f.calls.saved, 1);
});

test('MenuBarBridge is a silent no-op on Windows (start/update/show/stop touch nothing)', async () => {
  const { MenuBarBridge: WinMenuBarBridge } = await loadPluginBundle("export * from './src/menubar.js';", {
    ...menubarStubs,
    define: { 'process.platform': '"win32"' },
  });
  const winDir = path.join(root, 'win-menubar-noop');
  const bridge = new WinMenuBarBridge({ settings: { showMenuBar: true }, notice() { assert.fail('must not notify on Windows'); } });
  bridge.dir = winDir;
  bridge.compile = () => assert.fail('must not compile on Windows');
  bridge.launch = () => assert.fail('must not launch on Windows');
  assert.equal(bridge.enabled, false);
  await bridge.start();
  bridge.update(true);
  bridge.show();
  bridge.stop();
  assert.equal(fs.existsSync(winDir), false, 'Windows must not create menubar state dir or show-panel file');
});
process.on('exit', () => fs.rmSync(root, { recursive: true, force: true }));
