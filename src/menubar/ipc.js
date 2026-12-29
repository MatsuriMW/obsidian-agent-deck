// Unix domain socket NDJSON IPC server for the macOS MenuBar companion helper.
// Silent no-op on non-macOS hosts unless opt-in forceEnable is set (e.g. unit benchmarks).

import fs from "node:fs";
import net from "node:net";
import path from "node:path";

const MAX_BUFFER_BYTES = 1024 * 1024;
const isNamedPipe = (p) => /^\\\\\.\\pipe\\/i.test(String(p || ""));

export class MenuBarIpcServer {
  constructor({ sockPath = "", onCommand = null, getState = null, forceEnable = false } = {}) {
    this.sockPath = String(sockPath || "");
    this.onCommand = typeof onCommand === "function" ? onCommand : null;
    this.getState = typeof getState === "function" ? getState : null;
    this.forceEnable = Boolean(forceEnable);
    this.server = null;
    this.clients = new Set();
  }

  get enabled() {
    return (this.forceEnable || process.platform === "darwin") && Boolean(this.sockPath);
  }

  async start() {
    if (!this.enabled) return false;
    if (this.server) return true;
    const namedPipe = isNamedPipe(this.sockPath);
    if (!namedPipe) {
      await fs.promises.mkdir(path.dirname(this.sockPath), { recursive: true });
      try { await fs.promises.unlink(this.sockPath); } catch { /* not present */ }
    }

    const server = net.createServer((socket) => this._attachClient(socket));
    await new Promise((resolve, reject) => {
      const onErr = (err) => {
        server.off("listening", onListen);
        reject(err);
      };
      const onListen = () => {
        server.off("error", onErr);
        resolve();
      };
      server.once("error", onErr);
      server.once("listening", onListen);
      server.listen(this.sockPath);
    });
    server.on("error", () => { /* keep plugin alive on transient socket errors */ });
    server.unref();
    if (!namedPipe) {
      try { fs.chmodSync(this.sockPath, 0o600); } catch { /* ignore */ }
    }
    this.server = server;
    return true;
  }

  _attachClient(socket) {
    this.clients.add(socket);
    socket.setEncoding("utf8");
    let buf = "";

    const cleanup = () => {
      this.clients.delete(socket);
    };
    socket.on("close", cleanup);
    socket.on("error", cleanup);
    socket.on("data", (chunk) => {
      buf += chunk;
      if (buf.length > MAX_BUFFER_BYTES) {
        buf = "";
        socket.destroy();
        return;
      }
      let idx;
      while ((idx = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, idx).trim();
        buf = buf.slice(idx + 1);
        if (line) void this._handleLine(socket, line);
      }
    });
  }

  async _handleLine(socket, line) {
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== "object") return;

    if (msg.type === "ping") {
      if (!socket.destroyed && socket.writable) {
        socket.write(`${JSON.stringify({ type: "pong", id: msg.id || "", ok: true, ts: Date.now() })}\n`);
      }
      return;
    }

    if (msg.type === "cmd" || typeof msg.action === "string") {
      let res = { ok: false, changed: false };
      if (this.onCommand) {
        try { res = (await this.onCommand(msg)) || res; } catch { res = { ok: false, changed: false }; }
      }
      if (!socket.destroyed && socket.writable) {
        socket.write(`${JSON.stringify({ type: "ack", id: msg.id || "", ok: Boolean(res.ok), changed: Boolean(res.changed) })}\n`);
      }
      if (res.changed && this.getState) {
        const payload = this.getState();
        if (payload) this.broadcast({ type: "state", payload });
      }
    }
  }

  broadcast(frame) {
    if (!this.server || !this.clients.size || !frame) return 0;
    const line = `${JSON.stringify(frame)}\n`;
    let sent = 0;
    for (const socket of this.clients) {
      if (socket.destroyed || !socket.writable) continue;
      try {
        socket.write(line);
        sent += 1;
      } catch {
        this.clients.delete(socket);
      }
    }
    return sent;
  }

  stop() {
    for (const socket of this.clients) {
      try { socket.destroy(); } catch { /* gone */ }
    }
    this.clients.clear();
    if (this.server) {
      try { this.server.close(); } catch { /* gone */ }
      this.server = null;
    }
    if (this.sockPath && !isNamedPipe(this.sockPath)) {
      try { fs.unlinkSync(this.sockPath); } catch { /* gone */ }
    }
  }
}
