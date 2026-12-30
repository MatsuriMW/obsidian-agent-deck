import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

export function resolveExecutable(cmd, args) {
  if (cmd === "node") {
    return { bin: process.execPath, args };
  }
  if (cmd === "npm") {
    const npmExecPath = process.env.npm_execpath;
    if (npmExecPath && /\.(?:js|cjs|mjs)$/i.test(npmExecPath) && fs.existsSync(npmExecPath)) {
      return { bin: process.execPath, args: [npmExecPath, ...args] };
    }
    if (process.platform === "win32") {
      const bundledCli = path.join(path.dirname(process.execPath), "node_modules", "npm", "bin", "npm-cli.js");
      if (fs.existsSync(bundledCli)) {
        return { bin: process.execPath, args: [bundledCli, ...args] };
      }
      return { bin: "cmd.exe", args: ["/d", "/s", "/c", "npm", ...args] };
    }
    return { bin: "npm", args };
  }
  return { bin: cmd, args };
}

export function commandAvailable(bin, probeArgs = ["--version"]) {
  const res = spawnSync(bin, probeArgs, {
    encoding: "utf8",
    windowsHide: true,
    stdio: "ignore",
  });
  return !res.error && res.status === 0;
}

export function runCommandCapture(bin, args, { cwd, env, timeoutMs = 600_000, maxBytes = 64 * 1024 * 1024 } = {}) {
  return new Promise((resolve) => {
    const chunks = [];
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;
    let killTimer = null;

    const finish = (status, err = null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      const output = Buffer.concat(chunks).toString("utf8")
        + (truncated ? "\n[output truncated at 64 MiB]\n" : "")
        + (timedOut ? `\nTimed out after ${Math.round(timeoutMs / 1000)}s\n` : "")
        + (err ? `\n${String(err)}\n` : "");
      resolve({ status, output, error: err, timedOut });
    };

    const child = spawn(bin, args, {
      cwd,
      env,
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });

    const appendChunk = (buf) => {
      if (truncated) return;
      const remaining = maxBytes - totalBytes;
      if (remaining <= 0) {
        truncated = true;
        return;
      }
      if (buf.length > remaining) {
        chunks.push(buf.subarray(0, remaining));
        totalBytes += remaining;
        truncated = true;
      } else {
        chunks.push(buf);
        totalBytes += buf.length;
      }
    };

    child.stdout?.on("data", appendChunk);
    child.stderr?.on("data", appendChunk);
    child.on("error", (err) => finish(127, err));
    child.on("close", (code) => finish(timedOut ? 124 : (code ?? 1)));

    const timer = setTimeout(() => {
      timedOut = true;
      try {
        child.kill("SIGTERM");
      } catch {
        // Ignore kill failures on already-exited processes.
      }
      killTimer = setTimeout(() => {
        if (settled) return;
        try {
          child.kill("SIGKILL");
        } catch {
          // Ignore kill failures on already-exited processes.
        }
      }, 2000);
      killTimer.unref();
    }, timeoutMs);
  });
}

export function parseArgs(argv) {
  let mode = "fast";
  let base = null;
  let json = false;
  let dryRun = false;
  let hostSmoke = false;
  let bench = false;
  let skipBench = false;
  let skipDead = false;
  let worktreeOnly = false;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--mode" && argv[i + 1]) {
      mode = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--mode=")) {
      mode = arg.slice("--mode=".length);
    } else if (arg === "--base" && argv[i + 1]) {
      base = argv[i + 1];
      i += 1;
    } else if (arg.startsWith("--base=")) {
      base = arg.slice("--base=".length);
    } else if (arg === "--json") {
      json = true;
    } else if (arg === "--dry-run") {
      dryRun = true;
    } else if (arg === "--host-smoke") {
      hostSmoke = true;
    } else if (arg === "--bench") {
      bench = true;
    } else if (arg === "--skip-bench") {
      skipBench = true;
    } else if (arg === "--skip-dead") {
      skipDead = true;
    } else if (arg === "--worktree-only") {
      worktreeOnly = true;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (mode !== "fast" && mode !== "full") {
    throw new Error(`Invalid --mode "${mode}" (expected "fast" or "full")`);
  }
  return { mode, base, json, dryRun, hostSmoke, bench, skipBench, skipDead, worktreeOnly };
}

export function formatDuration(ms) {
  return `${(ms / 1000).toFixed(2)}s`;
}

export function formatKiB(bytes) {
  return `${(bytes / 1024).toFixed(1)} KiB`;
}
