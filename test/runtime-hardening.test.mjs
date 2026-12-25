// Runtime hardening regression tests — Batch 1 (WP1 process tree cleanup & WP5 security/auth/LLM error classification).
import "./helpers/register-obsidian-stub.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { spawnCli, killChildProcess, redactSecrets } from "../src/security.js";
import { scrubConflictingAuthEnv } from "../src/cli-env.js";
import { ClaudeRunner } from "../src/delegation-runners.js";
import {
  classifyLlmError,
  runJournalModel,
  journalProviderChain,
  resetJournalFailoverState,
} from "../src/llm.js";
import { DEFAULTS } from "../src/constants.js";
import { writeMockNodeBin, rmDirSafe } from "./helpers/mock-cli.mjs";

function isAlive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return err?.code !== "ESRCH";
  }
}

async function waitUntilGone(pids, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (pids.every((p) => !isAlive(p))) return true;
    await new Promise((r) => setTimeout(r, 25));
  }
  return pids.every((p) => !isAlive(p));
}

async function waitForDone(job, timeoutMs = 4000) {
  const deadline = Date.now() + timeoutMs;
  while (!["done", "error", "cancelled"].includes(job.state) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 15));
  }
}

function makeFakeDelegator(dir, { agent = "claude" } = {}) {
  const settings = structuredClone(DEFAULTS);
  settings.delegate[agent] = { ...(settings.delegate[agent] || {}), cwd: dir, autoApprove: false };
  const notices = [];
  const plugin = {
    settings,
    vaultPath: dir,
    notice: (msg) => notices.push(msg),
  };
  return {
    plugin,
    settings,
    vaultPath: dir,
    notices,
    notice: (msg) => notices.push(msg),
    get C() { return settings.delegate; },
    saveJobs() {},
    saveJobsSoon() {},
    refreshUI() {},
    onSession() {},
    notify() {},
    onDone() {},
    onError() {},
  };
}

// ----- WP1: POSIX process tree cleanup & SIGKILL escalation -----

test("WP1: killChildProcess kills SIGTERM-ignoring parent and setsid grandchild even after child.killed is true", { skip: process.platform === "win32" }, async () => {
  const childCode = `
    const { spawn } = require("node:child_process");
    process.on("SIGTERM", () => {});
    const grand = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], {
      detached: true,
      stdio: "ignore",
    });
    process.stdout.write(JSON.stringify({ parentPid: process.pid, grandPid: grand.pid }) + "\\n");
    setInterval(() => {}, 1000);
  `;
  const child = spawnCli(process.execPath, ["-e", childCode], { stdio: ["ignore", "pipe", "pipe"] });
  let info = null;
  try {
    info = await new Promise((resolve, reject) => {
      let buf = "";
      const timer = setTimeout(() => reject(new Error("timed out waiting for PIDs")), 5000);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (d) => {
        buf += d;
        const nl = buf.indexOf("\n");
        if (nl >= 0) {
          clearTimeout(timer);
          resolve(JSON.parse(buf.slice(0, nl)));
        }
      });
      child.once("error", reject);
    });
    assert.ok(isAlive(info.parentPid));
    assert.ok(isAlive(info.grandPid));

    // Trigger Node's child.killed = true before calling killChildProcess.
    child.kill("SIGTERM");
    assert.equal(child.killed, true);
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(isAlive(info.parentPid), "parent should ignore SIGTERM");
    assert.ok(isAlive(info.grandPid), "setsid grandchild should ignore SIGTERM");

    killChildProcess(child, "SIGTERM", { escalateMs: 250 });
    const reaped = await waitUntilGone([info.parentPid, info.grandPid], 4000);
    assert.equal(reaped, true, `expected ESRCH for parent=${info.parentPid} and grand=${info.grandPid}`);
    assert.throws(() => process.kill(info.parentPid, 0), { code: "ESRCH" });
    assert.throws(() => process.kill(info.grandPid, 0), { code: "ESRCH" });
  } finally {
    if (info?.parentPid) { try { process.kill(info.parentPid, "SIGKILL"); } catch { /* reaped */ } }
    if (info?.grandPid) { try { process.kill(info.grandPid, "SIGKILL"); } catch { /* reaped */ } }
  }
});

test("WP1: spawnCli({ detached: false }) never triggers -pid process group kill", { skip: process.platform === "win32" }, () => {
  const securityUrl = new URL("../src/security.js", import.meta.url).href;
  const driver = `
    import { spawn } from "node:child_process";
    import { spawnCli, killChildProcess } from ${JSON.stringify(securityUrl)};
    const bystander = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { detached: false, stdio: "ignore" });
    const target = spawnCli(process.execPath, ["-e", "setInterval(() => {}, 1000);"], { detached: false, stdio: "ignore" });
    await new Promise((r) => setTimeout(r, 80));
    killChildProcess(target, "SIGTERM", { escalateMs: 150 });
    await new Promise((r) => setTimeout(r, 400));
    let targetAlive = true;
    let bystanderAlive = true;
    try { process.kill(target.pid, 0); } catch (e) { if (e.code === "ESRCH") targetAlive = false; }
    try { process.kill(bystander.pid, 0); } catch (e) { if (e.code === "ESRCH") bystanderAlive = false; }
    try { process.kill(bystander.pid, "SIGKILL"); } catch {}
    console.log(JSON.stringify({ targetAlive, bystanderAlive, selfAlive: true }));
  `;
  const res = spawnSync(process.execPath, ["--input-type=module", "-e", driver], {
    encoding: "utf8",
    timeout: 8000,
    windowsHide: true,
    detached: true,
  });
  assert.equal(res.status, 0, res.stderr || res.stdout);
  const parsed = JSON.parse(res.stdout.trim());
  assert.equal(parsed.targetAlive, false, "non-detached target should be terminated");
  assert.equal(parsed.bystanderAlive, true, "sibling in the same process group must survive");
});

// ----- WP5: redactSecrets, scrubConflictingAuthEnv, classifyLlmError -----

test("WP5: redactSecrets masks PEM, JWT, AIza, credentialed URLs, Luhn cards, and SSNs idempotently", () => {
  const pem = ["-----BEGIN", " RSA PRIVATE KEY-----\n", "MIIEpAIBAAKCAQEAtestbody\n", "-----END", " RSA PRIVATE KEY-----"].join("");
  const jwt = ["eyJhbGci", "OiJIUzI1NiJ9", ".", "eyJzdWIi", "OiIxMjM0NTY3ODkwIn0", ".", "sig_1234567890_ab"].join("");
  const gkey = ["AIza", "SyD1234567890abcdefghijklmnopqrstuv"].join("");
  const url = ["postgres://", "admin", ":", "s3cr3tPass", "@db.internal:5432/app"].join("");
  const card = ["4532", "0151", "1283", "0366"].join("-");
  const cardSp = ["4532", "0151", "1283", "0366"].join(" ");
  const ssn = ["123", "45", "6789"].join("-");
  const badSsn = ["666", "45", "6789"].join("-");
  const nonLuhn = ["4532", "0151", "1283", "0367"].join("-");
  const epochMs = "1766674537000";

  const raw = [pem, jwt, gkey, url, card, cardSp, ssn, badSsn, nonLuhn, epochMs].join(" | ");
  const out = redactSecrets(raw);

  assert.equal(out.includes("MIIEpAIBAAKCAQEAtestbody"), false);
  assert.equal(out.includes("sig_1234567890_ab"), false);
  assert.equal(out.includes(gkey), false);
  assert.equal(out.includes("s3cr3tPass"), false);
  assert.ok(out.includes("postgres://admin:[REDACTED]@db.internal:5432/app"));
  assert.equal(out.includes(card), false);
  assert.equal(out.includes(cardSp), false);
  assert.equal(out.includes(ssn), false);
  assert.ok(out.includes(badSsn), "invalid SSA SSN prefix should not be over-redacted");
  assert.ok(out.includes(nonLuhn), "non-Luhn number should not be over-redacted");
  assert.ok(out.includes(epochMs), "13-digit epoch timestamp should not be over-redacted");
  assert.equal(redactSecrets(out), out, "redactSecrets must be idempotent");
});

test("WP5: scrubConflictingAuthEnv strips ANTHROPIC_API_KEY only when ANTHROPIC_AUTH_TOKEN is set for Claude", async () => {
  assert.deepEqual(
    scrubConflictingAuthEnv("claude", { ANTHROPIC_AUTH_TOKEN: "tok", ANTHROPIC_API_KEY: "key", KEEP: "1" }),
    { ANTHROPIC_AUTH_TOKEN: "tok", KEEP: "1" },
  );
  assert.deepEqual(
    scrubConflictingAuthEnv("claude", { ANTHROPIC_API_KEY: "key", KEEP: "1" }),
    { ANTHROPIC_API_KEY: "key", KEEP: "1" },
  );
  assert.deepEqual(
    scrubConflictingAuthEnv("codex", { ANTHROPIC_AUTH_TOKEN: "tok", ANTHROPIC_API_KEY: "key" }),
    { ANTHROPIC_AUTH_TOKEN: "tok", ANTHROPIC_API_KEY: "key" },
  );

  // Live check through ClaudeRunner and runJournalModel.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-claude-env-"));
  const fakeClaude = writeMockNodeBin(dir, "claude", `
    const payload = JSON.stringify({
      hasToken: Boolean(process.env.ANTHROPIC_AUTH_TOKEN),
      hasKey: Boolean(process.env.ANTHROPIC_API_KEY),
    });
    console.log(JSON.stringify({ is_error: false, result: payload }));
  `);
  const prevTok = process.env.ANTHROPIC_AUTH_TOKEN;
  const prevKey = process.env.ANTHROPIC_API_KEY;
  process.env.ANTHROPIC_AUTH_TOKEN = "test-tok-value";
  process.env.ANTHROPIC_API_KEY = "test-api-key";
  try {
    const llmOut = JSON.parse(await runJournalModel("ping", { autoLogProvider: "claude", autoLogPath: fakeClaude }));
    assert.deepEqual(llmOut, { hasToken: true, hasKey: false });

    const d = makeFakeDelegator(dir, { agent: "claude" });
    d.settings.delegate.claude = { path: fakeClaude, cwd: dir, model: "haiku", effort: "low", permission: "auto", addVault: false, useBackground: false };
    const job = { id: "jc1", agent: "claude", state: "starting" };
    const runner = new ClaudeRunner(d, job);
    await runner.start({ cwd: dir, prompt: "hi" });
    await waitForDone(job);
    assert.equal(job.state, "done", job.error || "");
    const parsed = JSON.parse(JSON.parse(job.result).result);
    assert.deepEqual(parsed, { hasToken: true, hasKey: false });
  } finally {
    if (prevTok === undefined) delete process.env.ANTHROPIC_AUTH_TOKEN;
    else process.env.ANTHROPIC_AUTH_TOKEN = prevTok;
    if (prevKey === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = prevKey;
    rmDirSafe(dir);
  }
});

test("WP5: classifyLlmError traverses up to 4 cause levels and drives runJournalModel cooldown/failover", async () => {
  assert.equal(classifyLlmError(new Error("401 unauthorized")), "auth");
  assert.equal(classifyLlmError(new Error("429 quota exceeded")), "usage-limit");
  assert.equal(classifyLlmError(Object.assign(new Error("fail"), { code: "ECONNREFUSED" })), "unreachable");
  assert.equal(classifyLlmError(Object.assign(new Error("cut"), { code: "ERR_STREAM_PREMATURE_CLOSE" })), "stream-terminated");
  assert.equal(classifyLlmError(Object.assign(new Error("bad gw"), { status: 502 })), "transient");
  assert.equal(classifyLlmError(new Error("请先填写 API Base URL")), "config");
  assert.equal(classifyLlmError(Object.assign(new Error("Missing API key"), { status: 401 })), "auth");
  assert.equal(classifyLlmError(new Error("invalid url from upstream")), "unknown");
  assert.equal(classifyLlmError(new Error("something odd")), "unknown");

  // Depth 3 (4th node) is classified; depth 4 (5th node) stops and returns unknown.
  const depth3 = new Error("outer", { cause: new Error("mid1", { cause: new Error("mid2", { cause: new Error("401 unauthorized") }) }) });
  const depth4 = new Error("outer", { cause: new Error("m1", { cause: new Error("m2", { cause: new Error("m3", { cause: new Error("401 unauthorized") }) }) }) });
  assert.equal(classifyLlmError(depth3), "auth");
  assert.equal(classifyLlmError(depth4), "unknown");

  // Circular cause terminates cleanly.
  const cyc = new Error("loop");
  cyc.cause = cyc;
  assert.equal(classifyLlmError(cyc), "unknown");

  // runJournalModel cools down auth failures and skips cooling provider on next call.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-llm-failover-"));
  const authFailBin = writeMockNodeBin(dir, "codex-unauth", "console.error('Authentication required. Please log in.'); process.exit(1);\n");
  const transientBin = writeMockNodeBin(dir, "codex-502", "console.error('HTTP 502 Bad Gateway'); process.exit(1);\n");
  const backupBin = writeMockNodeBin(dir, "claude-ok", "console.log(JSON.stringify({ is_error: false, result: 'OK_BACKUP' }));\n");
  try {
    resetJournalFailoverState();
    const authCfg = {
      autoLogProvider: "codex", autoLogPath: authFailBin, autoLogFailover: true, autoLogBackupProvider: "claude",
      delegate: { claude: { path: backupBin } },
    };
    assert.equal(await runJournalModel("hi", authCfg), "OK_BACKUP");
    assert.deepEqual(journalProviderChain(authCfg).map((x) => x.id), ["claude"], "auth failure should cool down codex");

    resetJournalFailoverState();
    const transientCfg = {
      autoLogProvider: "codex", autoLogPath: transientBin, autoLogFailover: true, autoLogBackupProvider: "claude",
      delegate: { claude: { path: backupBin } },
    };
    assert.equal(await runJournalModel("hi", transientCfg), "OK_BACKUP");
    assert.deepEqual(journalProviderChain(transientCfg).map((x) => x.id), ["claude", "codex"], "transient error fails over without long cooldown");

    resetJournalFailoverState();
    await assert.rejects(
      runJournalModel("hi", {
        autoLogProvider: "api", autoLogApiUrl: "", autoLogModel: "m",
        autoLogFailover: true, autoLogBackupProvider: "claude", delegate: { claude: { path: backupBin } },
      }),
      /请先填写/,
    );
  } finally {
    resetJournalFailoverState();
    rmDirSafe(dir);
  }
});
