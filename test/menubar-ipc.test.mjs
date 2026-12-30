// Consolidated test suite: menubar-ipc.test.mjs

// --- merged from menubar-ipc.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: net } = await import('node:net');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { performance } = await import('node:perf_hooks');
const { test } = await import('node:test');
const { MenuBarIpcServer } = await import('../src/menubar/ipc.js');
const { applyClientCommand } = await import('../src/plugin/client-bridge.js');
const { syncMenuBarSwift } = await import('../scripts/sync-menubar-swift.mjs');

function connectNdjson(sockPath) {
  return new Promise((resolve, reject) => {
    const socket = net.connect(sockPath);
    const waiters = [];
    const frames = [];
    let buf = "";

    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      buf += chunk;
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (!line) continue;
        const parsed = JSON.parse(line);
        if (waiters.length) waiters.shift()(parsed);
        else frames.push(parsed);
      }
    });
    socket.once("connect", () => {
      resolve({
        socket,
        send(obj) {
          socket.write(`${JSON.stringify(obj)}\n`);
        },
        nextFrame(timeoutMs = 2000) {
          if (frames.length) return Promise.resolve(frames.shift());
          return new Promise((res, rej) => {
            const t = setTimeout(() => rej(new Error("timeout waiting for IPC frame")), timeoutMs);
            waiters.push((frame) => {
              clearTimeout(t);
              res(frame);
            });
          });
        },
        close() {
          socket.destroy();
        },
      });
    });
    socket.once("error", reject);
  });
}

test("MenuBarIpcServer achieves p95 < 15ms RTT on NDJSON ping/cmd, pushes live state/show frames, and resists malformed input", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-mb-ipc-"));
  const useNamedPipe = process.platform === "win32";
  const sockPath = useNamedPipe ? `\\\\.\\pipe\\ad-mb-ipc-${process.pid}-${Date.now()}` : path.join(dir, "menubar.sock");
  const pinned = new Set();
  const plugin = {
    settings: { ui: { nowGroupBy: "project" }, menuBarPinnedSids: [] },
    saveSettings() {},
    refreshUI() {},
    setMenuBarSessionPinned(sid, want) {
      if (want) pinned.add(sid);
      else pinned.delete(sid);
      plugin.settings.menuBarPinnedSids = [...pinned];
      return true;
    },
  };

  let seq = 0;
  const server = new MenuBarIpcServer({
    sockPath,
    forceEnable: true,
    onCommand: (cmd) => applyClientCommand(plugin, cmd),
    getState: () => ({ updatedAt: ++seq, nowGroupBy: plugin.settings.ui.nowGroupBy, sessions: [] }),
  });

  const started = await server.start();
  assert.equal(started, true);
  if (!useNamedPipe) assert.equal(fs.existsSync(sockPath), true);

  const client = await connectNdjson(sockPath);
  try {
    // Tolerate malformed JSON line without dropping connection
    client.socket.write("{invalid-ndjson\n");

    const latencies = [];
    for (let i = 0; i < 50; i++) {
      const t0 = performance.now();
      client.send({ type: "ping", id: `p-${i}` });
      const pong = await client.nextFrame();
      latencies.push(performance.now() - t0);
      assert.equal(pong.type, "pong");
      assert.equal(pong.id, `p-${i}`);
      assert.equal(pong.ok, true);
    }

    const sorted = [...latencies].sort((a, b) => a - b);
    const p95 = sorted[Math.floor(sorted.length * 0.95)];
    assert.ok(p95 < 15, `expected NDJSON ping p95 < 15ms, got ${p95.toFixed(2)}ms`);

    // Command dispatch + immediate ack + state push
    const cmdStart = performance.now();
    client.send({ type: "cmd", id: "cmd-1", action: "setNowGroupBy", mode: "status" });
    const ack = await client.nextFrame();
    const cmdRtt = performance.now() - cmdStart;
    assert.equal(ack.type, "ack");
    assert.equal(ack.ok, true);
    assert.equal(ack.changed, true);
    assert.ok(cmdRtt < 15, `expected command RTT < 15ms, got ${cmdRtt.toFixed(2)}ms`);
    assert.equal(plugin.settings.ui.nowGroupBy, "status");

    const pushed = await client.nextFrame();
    assert.equal(pushed.type, "state");
    assert.equal(pushed.payload.nowGroupBy, "status");

    // Server push "show"
    const delivered = server.broadcast({ type: "show", at: Date.now() });
    assert.equal(delivered, 1);
    const showFrame = await client.nextFrame();
    assert.equal(showFrame.type, "show");
  } finally {
    client.close();
    server.stop();
    if (!useNamedPipe) assert.equal(fs.existsSync(sockPath), false, "stop() unlinks socket file");
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("MenuBarIpcServer is silent no-op when disabled and syncMenuBarSwift stays idempotent", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-mb-noop-"));
  try {
    const off = new MenuBarIpcServer({ sockPath: "" });
    assert.equal(off.enabled, false);
    assert.equal(await off.start(), false);
    assert.equal(off.broadcast({ type: "show" }), 0);

    syncMenuBarSwift();
    assert.equal(syncMenuBarSwift(), false, "second syncMenuBarSwift is idempotent no-op");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

}

// --- merged from menubar-agents.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { visibleMenuAgents } = await import('../src/constants.js');

test("menubar agents", async () => {
const agents = [
 {id:'claude',primary:true,running:0,waiting:0},
 {id:'codex',primary:false,running:1,waiting:0},
 {id:'workbuddy',primary:false,running:0,waiting:2},
 {id:'dsh',primary:true,running:0,waiting:0},
 {id:'antigravity',primary:false,running:0,waiting:6},
];
assert.deepEqual(visibleMenuAgents(agents).map(x=>x.id),['claude','codex','dsh']);
assert.deepEqual(visibleMenuAgents(agents,'all'),agents);
assert.equal(agents.length,5);
agents[1].running=0;
assert.deepEqual(visibleMenuAgents(agents).map(x=>x.id),['claude','dsh']);
console.log('PASS menu defaults to primary/running agents, removes stopped agents and can show all');
});

}

// --- merged from menubar-startup.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { test } = await import('node:test');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

const menubarStubs = {
  define: { 'process.platform': '"darwin"' },
  extraStubs: {
    '../menubar.swift': 'export default "test Swift source";',
    '../plugin/agent-assets.js': 'export function agentImageBuffer(){return null}',
  },
};
const { MenuBarBridge } = await loadPluginBundle("export * from './src/menubar/menubar.js';", menubarStubs);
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
  const { MenuBarBridge: WinMenuBarBridge } = await loadPluginBundle("export * from './src/menubar/menubar.js';", {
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

}
