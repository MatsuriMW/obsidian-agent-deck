import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { test } from "node:test";
import { MenuBarIpcServer } from "../src/menubar-ipc.js";
import { applyClientCommand } from "../src/client-bridge.js";
import { syncMenuBarSwift } from "../scripts/sync-menubar-swift.mjs";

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
