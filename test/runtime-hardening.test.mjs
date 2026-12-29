// Runtime hardening regression tests — Batch 1 (WP1 process tree cleanup & WP5 security/auth/LLM error classification).
import "./helpers/register-obsidian-stub.mjs";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import * as fc from "fast-check";
import { spawnCli, killChildProcess, redactSecrets } from "../src/security.js";
import { scrubConflictingAuthEnv } from "../src/delegation/cli-env.js";
import {
  isAgyCliCandidate,
  resolveInstalledAgentBinary,
  AGY_MAX_PROMPT_BYTES,
  applyAgyPromptBudget,
} from "../src/delegation/agent-binaries.js";
import { AcpRunner } from "../src/delegation/acp-runner.js";
import { AntigravityRunner, ClaudeRunner } from "../src/delegation/runners.js";
import {
  classifyLlmError,
  detectJournalProviders,
  runJournalModel,
  journalProviderChain,
  resetJournalFailoverState,
} from "../src/llm.js";
import { DEFAULTS } from "../src/constants.js";
import { RunTrace } from "../src/plugin/trace.js";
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

function makeFakeDelegator(dir, { agent = "claude", requestAcpPermission = null } = {}) {
  const settings = structuredClone(DEFAULTS);
  settings.delegate[agent] = { ...(settings.delegate[agent] || {}), cwd: dir, autoApprove: false };
  const notices = [];
  const plugin = {
    settings,
    vaultPath: dir,
    notice: (msg) => notices.push(msg),
    requestAcpPermission,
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

// ----- WP2: agy binary probing & single source -----

test("WP2: isAgyCliCandidate validates native magic, rejects IDE shims, and allows clean exec wrappers", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-agy-cand-"));
  try {
    const machoLe = path.join(dir, "agy-macho-le");
    const machoBe = path.join(dir, "agy-macho-be");
    const elf = path.join(dir, "agy-elf");
    const pe = path.join(dir, "agy-pe.exe");
    const ideShim = path.join(dir, "agy-ide-shim");
    const cliJsShim = path.join(dir, "agy-clijs-shim");
    const plainShell = path.join(dir, "agy-plain-sh");
    const caskWrap = path.join(dir, "agy-cask");
    const relWrap = path.join(dir, "agy-rel");
    const badWrap = path.join(dir, "agy-bad-wrap");
    const cmdOkWrap = path.join(dir, "agy-ok.cmd");
    const cmdBadWrap = path.join(dir, "agy-bad.cmd");

    fs.writeFileSync(machoLe, Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00]));
    fs.writeFileSync(machoBe, Buffer.from([0xfe, 0xed, 0xfa, 0xcf, 0x00, 0x00]));
    fs.writeFileSync(elf, Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01]));
    fs.writeFileSync(pe, Buffer.from([0x4d, 0x5a, 0x90, 0x00]));
    fs.writeFileSync(ideShim, '#!/usr/bin/env bash\nELECTRON_RUN_AS_NODE=1 exec "$ELECTRON" "$SCRIPT" "$@"\n');
    fs.writeFileSync(cliJsShim, '#!/bin/sh\nexec node /opt/app/cli.js "$@"\n');
    fs.writeFileSync(plainShell, '#!/bin/sh\nexit 0\n');
    fs.writeFileSync(caskWrap, `#!/bin/sh\nexec "${machoLe}" "$@"\n`);
    fs.writeFileSync(relWrap, '#!/bin/sh\nexec "$(dirname "$0")/agy-elf" "$@"\n');
    fs.writeFileSync(badWrap, `#!/bin/sh\nexec "${ideShim}" "$@"\n`);
    fs.writeFileSync(cmdOkWrap, '@echo off\r\n"%~dp0\\agy-pe.exe" %*\r\n');
    fs.writeFileSync(cmdBadWrap, '@echo off\r\nset ELECTRON_RUN_AS_NODE=1\r\n"%~dp0\\agy-pe.exe" cli.js %*\r\n');

    assert.equal(isAgyCliCandidate(machoLe), true);
    assert.equal(isAgyCliCandidate(machoBe), true);
    assert.equal(isAgyCliCandidate(elf), true);
    assert.equal(isAgyCliCandidate(pe), true);
    assert.equal(isAgyCliCandidate(ideShim), false);
    assert.equal(isAgyCliCandidate(cliJsShim), false);
    assert.equal(isAgyCliCandidate(plainShell), false);
    assert.equal(isAgyCliCandidate(caskWrap), true);
    assert.equal(isAgyCliCandidate(relWrap), true);
    assert.equal(isAgyCliCandidate(badWrap), false);
    assert.equal(isAgyCliCandidate(cmdOkWrap), true);
    assert.equal(isAgyCliCandidate(cmdBadWrap), false);
    assert.equal(isAgyCliCandidate(path.join(dir, "missing")), false);

    // Auto-discovery skips IDE shim in ~/.local/bin and selects native binary from PATH.
    const fakeHome = path.join(dir, "home");
    const localBin = path.join(fakeHome, ".local", "bin");
    const pathBin = path.join(dir, "path-bin");
    fs.mkdirSync(localBin, { recursive: true });
    fs.mkdirSync(pathBin, { recursive: true });
    fs.mkdirSync(path.join(fakeHome, ".gemini", "antigravity-cli"), { recursive: true });
    const hostPlatform = process.platform === "win32" ? "win32" : "darwin";
    const agyName = hostPlatform === "win32" ? "agy.exe" : "agy";
    const nativeHeader = hostPlatform === "win32"
      ? Buffer.from([0x4d, 0x5a, 0x90, 0x00])
      : Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00, 0x00]);
    const shimPath = path.join(localBin, agyName);
    const realPath = path.join(pathBin, agyName);
    fs.writeFileSync(shimPath, '#!/usr/bin/env bash\nELECTRON_RUN_AS_NODE=1 exec node cli.js "$@"\n');
    fs.writeFileSync(realPath, nativeHeader);
    fs.chmodSync(shimPath, 0o755);
    fs.chmodSync(realPath, 0o755);

    const normCmp = (p) => (hostPlatform === "win32" ? String(p).toLowerCase() : String(p));
    const resolved = resolveInstalledAgentBinary("antigravity", "", {
      homeDir: fakeHome,
      env: { PATH: pathBin },
      platform: hostPlatform,
    });
    assert.equal(normCmp(resolved), normCmp(realPath));

    // User-configured path takes priority even if it is a wrapper/mock script.
    const configured = resolveInstalledAgentBinary("antigravity", shimPath, {
      homeDir: fakeHome,
      env: { PATH: pathBin },
      platform: hostPlatform,
    });
    assert.equal(normCmp(configured), normCmp(shimPath));

    // llm.js delegates agy detection to resolveInstalledAgentBinary.
    const detected = detectJournalProviders({
      homeDir: fakeHome,
      env: { PATH: pathBin },
      platform: hostPlatform,
    });
    assert.equal(normCmp(detected.providers.find((p) => p.id === "agy")?.bin), normCmp(realPath));
  } finally {
    rmDirSafe(dir);
  }
});

test("WP2: IDE launcher paths removed from agent-binaries.js and llm.js", () => {
  const abSrc = fs.readFileSync(new URL("../src/delegation/agent-binaries.js", import.meta.url), "utf8");
  const llmSrc = fs.readFileSync(new URL("../src/llm.js", import.meta.url), "utf8");
  assert.equal(abSrc.includes("Contents/Resources/app/bin/agy"), false);
  assert.equal(llmSrc.includes('"Antigravity", "resources", "app", "bin"'), false);
  assert.ok(abSrc.includes('"agy", "bin", "agy.exe"'));
});

// ----- WP4: UTF-8 byte threshold & 160 KB prompt budget guard -----

test("WP4: applyAgyPromptBudget enforces 160 KB UTF-8 ceiling and preserves lead + core tail verbatim", () => {
  const small = "你好世界";
  assert.equal(applyAgyPromptBudget(small).truncated, false);

  const lead = "本次任务的完整载荷：`/tmp/payload.md`";
  const tail = "\n\n核心任务：请修复登录问题 CORE_SENTINEL_XYZ";
  const huge = `${lead}\n\n${"背景".repeat(40000)}${tail}`;
  assert.ok(Buffer.byteLength(huge, "utf8") > AGY_MAX_PROMPT_BYTES);

  const res = applyAgyPromptBudget(huge);
  assert.equal(res.truncated, true);
  assert.ok(res.finalBytes <= AGY_MAX_PROMPT_BYTES);
  assert.equal(Buffer.byteLength(res.prompt, "utf8"), res.finalBytes);
  assert.ok(res.prompt.startsWith(lead));
  assert.ok(res.prompt.endsWith(tail));
  assert.ok(res.prompt.includes("160 KB"));
  assert.equal(res.prompt.includes("\uFFFD"), false);
});

test("WP4: AntigravityRunner uses stdin for CJK UTF-8 > 60 KB and trims 215 KB prompts with explicit notice", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-agy-wp4-"));
  const invLog = path.join(dir, "inv.jsonl");
  const bin = writeMockNodeBin(dir, "agy", `
    const fs = require("node:fs");
    const argv = process.argv.slice(2);
    if (argv.includes("stream-json") && argv.includes("--input-format")) {
      let buf = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (d) => { buf += d; });
      process.stdin.on("end", () => {
        const msg = JSON.parse(buf.trim());
        fs.appendFileSync(${JSON.stringify(invLog)}, JSON.stringify({ argv, content: msg.message.content }) + "\\n");
        process.stdout.write(JSON.stringify({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "OK" } }) + "\\n");
      });
    } else {
      fs.appendFileSync(${JSON.stringify(invLog)}, JSON.stringify({ argv, content: "" }) + "\\n");
      process.stdout.write(JSON.stringify({ event: "result", result: { conversation_id: "c1", status: "SUCCESS", response: "OK" } }) + "\\n");
    }
  `);
  try {
    // 1. 25,000 CJK chars => 25,000 UTF-16 code units (< 60000), 75,000 UTF-8 bytes (> 60000).
    const cjkPrompt = "中".repeat(25000);
    const d1 = makeFakeDelegator(dir, { agent: "antigravity" });
    d1.settings.delegate.antigravity = { path: bin, cwd: dir, model: "antigravity-default", effort: "", autoApprove: false, extraArgs: "" };
    const j1 = { id: "j1", agent: "antigravity", state: "starting", contextStats: { trimmedPeripheral: false } };
    const r1 = new AntigravityRunner(d1, j1);
    await r1.start({ cwd: dir, prompt: cjkPrompt });
    await waitForDone(j1);
    assert.equal(j1.state, "done", j1.error || "");

    // 2. ~215 KB prompt => trimmed <= 160 KB with explicit notice, trace frame, and tail intact.
    const lead = "载荷文件：`/tmp/full.md`";
    const tail = "\n\nCORE_TASK_KEEP_ME";
    const bigPrompt = `${lead}\n\n${"x".repeat(220000)}${tail}`;
    const d2 = makeFakeDelegator(dir, { agent: "antigravity" });
    d2.settings.delegate.antigravity = { path: bin, cwd: dir, model: "antigravity-default", effort: "", autoApprove: false, extraArgs: "" };
    const j2 = { id: "j2", agent: "antigravity", state: "starting", contextStats: { trimmedPeripheral: false } };
    const r2 = new AntigravityRunner(d2, j2);
    const tr2 = new RunTrace({ agent: "antigravity", jobId: j2.id, writeEnabled: false });
    r2.trace = tr2;
    await r2.start({ cwd: dir, prompt: bigPrompt });
    await waitForDone(j2);
    assert.equal(j2.state, "done", j2.error || "");
    assert.equal(j2.contextStats.trimmedPeripheral, true);
    assert.equal(d2.notices.length, 1);
    assert.ok(tr2.recentFrames.some((f) => f.kind === "agy.prompt_trimmed"));

    const calls = fs.readFileSync(invLog, "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(calls.length, 2);
    assert.ok(calls[0].argv.includes("--input-format"), "75 KB CJK prompt must switch to stdin");
    assert.equal(calls[0].content, cjkPrompt);
    assert.ok(Buffer.byteLength(calls[1].content, "utf8") <= AGY_MAX_PROMPT_BYTES);
    assert.ok(calls[1].content.startsWith(lead));
    assert.ok(calls[1].content.endsWith(tail));
  } finally {
    rmDirSafe(dir);
  }
});

// ----- WP3: AcpRunner wire quirks, elicitation/create, approval-paused watchdog, fast-check PBT -----

const FC_SEED = Number.parseInt(process.env.FC_SEED || "20261225", 10) || 20261225;
const FC_NUM_RUNS = Number.parseInt(process.env.FC_NUM_RUNS || "200", 10) || 200;

test("WP3: AcpRunner filters empty heartbeats, logs completed non-zero exit_code, cancels elicitation, and pauses watchdog during approval", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-acp-wp3-"));
  try {
    const sent = [];
    let settlePerm;
    const d = makeFakeDelegator(dir, {
      agent: "dsh",
      requestAcpPermission: () => new Promise((res) => { settlePerm = res; }),
    });
    const job = { id: "j-wp3", agent: "dsh", name: "WP3", state: "running", step: "Initial step" };
    const runner = new AcpRunner(d, job);
    const trace = new RunTrace({ agent: "dsh", jobId: job.id, writeEnabled: false });
    runner.trace = trace;
    let fakeNow = 1000;
    runner._watchdogNow = () => fakeNow;
    runner._watchdogCfg = {
      idleMs: 5000,
      toolIdleMs: 12000,
      maxActiveMs: 30000,
      maxRearms: 3,
      tickMs: 60000,
      sleepJumpMs: 30000,
    };
    runner.send = (m) => sent.push(m);
    runner._startWatchdog(fakeNow);

    // 1. Empty tool_call_update heartbeat must not overwrite step or reset idle timer.
    fakeNow += 2000;
    runner.onMessage({
      method: "session/update",
      params: { update: { sessionUpdate: "tool_call_update", status: "in_progress", content: [], locations: [] } },
    });
    assert.equal(job.step, "Initial step");
    assert.equal(runner._idleElapsedMs, 0, "heartbeat must not trigger watchdog accounting");

    // 2. Multi-line tool_call collapses to single line and activates tool idle limit (12s).
    runner.onMessage({
      method: "session/update",
      params: { update: { sessionUpdate: "tool_call", toolCallId: "t1", title: "run\nline2\tcmd", status: "in_progress" } },
    });
    assert.equal(job.step, "run line2 cmd");
    assert.equal(runner._activeToolIds.size, 1);

    // 3. status:"completed" with non-zero exit_code records acp.tool_error without failing job.
    fakeNow += 1000;
    runner.onMessage({
      method: "session/update",
      params: {
        update: {
          sessionUpdate: "tool_call_update",
          toolCallId: "t1",
          status: "completed",
          rawOutput: { exit_code: 2, stderr: "boom\nline2" },
        },
      },
    });
    assert.equal(runner.finished, false);
    assert.equal(runner._activeToolIds.size, 0);
    assert.equal(job.step, "run line2 cmd", "titleless completed update preserves previous tool step");
    assert.ok(trace.recentFrames.some((f) => f.kind === "acp.tool_error" && f.summary.includes("exit=2")));

    // 4. elicitation/create returns { action: "cancel" } and logs trace frame (no -32601).
    runner.onMessage({ id: 55, method: "elicitation/create", params: { message: "Enter token" } });
    assert.deepEqual(sent.at(-1), { jsonrpc: "2.0", id: 55, result: { action: "cancel" } });
    assert.ok(trace.recentFrames.some((f) => f.kind === "acp.elicitation_cancelled"));

    // 5. Watchdog pauses during needs-approval and resumes afterwards.
    runner.onMessage({
      id: 77,
      method: "session/request_permission",
      params: { toolCall: { title: "Edit file" }, options: [{ optionId: "ok", kind: "allow_once" }] },
    });
    assert.equal(job.state, "needs-approval");
    assert.equal(runner._watchdogPaused, true);
    const activeBeforePause = runner._activeElapsedMs;
    fakeNow += 600000;
    assert.deepEqual(runner._accountWatchdog(fakeNow), { paused: true });
    assert.equal(runner._activeElapsedMs, activeBeforePause);
    await Promise.resolve();
    await Promise.resolve();
    settlePerm("ok");
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(job.state, "running");
    assert.equal(runner._watchdogPaused, false);
    assert.equal(runner._idleElapsedMs, 0);

    // 6. Sleep clock-jump re-arm allows up to 3 jumps; 4th triggers timeout.
    runner._expectedDelayMs = 1000;
    for (let i = 1; i <= 3; i++) {
      fakeNow += 120000;
      const r = runner._accountWatchdog(fakeNow);
      assert.equal(r.rearmed, true);
      assert.equal(runner._sleepRearms, i);
    }
    fakeNow += 120000;
    const fourth = runner._accountWatchdog(fakeNow);
    assert.equal(fourth.expired, "max_active");

    runner.cancel();
    assert.equal(runner._watchdogTimer, null);
  } finally {
    rmDirSafe(dir);
  }
});

test("WP3: AcpRunner keeps error state when watchdog expires exactly on session/request_permission", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-acp-wp3-race-"));
  try {
    let promptCount = 0;
    const d = makeFakeDelegator(dir, {
      agent: "dsh",
      requestAcpPermission: () => {
        promptCount += 1;
        return Promise.resolve("ok");
      },
    });
    const job = { id: "j-wp3-race", agent: "dsh", name: "WP3 Race", state: "running", step: "Working" };
    const runner = new AcpRunner(d, job);
    let fakeNow = 1000;
    runner._watchdogNow = () => fakeNow;
    runner._watchdogCfg = {
      idleMs: 5000,
      toolIdleMs: 12000,
      maxActiveMs: 30000,
      maxRearms: 3,
      tickMs: 60000,
      sleepJumpMs: 30000,
    };
    runner._startWatchdog(fakeNow);
    fakeNow += 6000;
    runner.onMessage({
      id: 88,
      method: "session/request_permission",
      params: { toolCall: { title: "Edit file" }, options: [{ optionId: "ok", kind: "allow_once" }] },
    });
    await Promise.resolve();
    await Promise.resolve();
    assert.equal(runner.finished, true);
    assert.equal(job.state, "error");
    assert.equal(runner.permissionSteps.size, 0);
    assert.equal(promptCount, 0);
    assert.equal(runner._watchdogTimer, null);
  } finally {
    rmDirSafe(dir);
  }
});

test("[fast-check] WP3: AcpRunner preserves step, approval pause, elicitation cancel, and watchdog invariants under random interleaving", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-acp-pbt-"));
  const opArb = fc.oneof(
    fc.record({ type: fc.constant("chunk"), text: fc.string({ minLength: 1, maxLength: 12 }), split: fc.integer({ min: 1, max: 16 }) }),
    fc.record({ type: fc.constant("heartbeat"), hasStatus: fc.boolean() }),
    fc.record({ type: fc.constant("tool_call"), id: fc.integer({ min: 1, max: 4 }), title: fc.constantFrom("read\nfile", "exec\tcmd", "grep\r\nfoo") }),
    fc.record({ type: fc.constant("tool_err"), id: fc.integer({ min: 1, max: 4 }), code: fc.integer({ min: 1, max: 9 }), shape: fc.constantFrom("snake", "camel", "meta") }),
    fc.record({ type: fc.constant("tool_ok"), id: fc.integer({ min: 1, max: 4 }) }),
    fc.record({ type: fc.constant("perm_open") }),
    fc.record({ type: fc.constant("perm_settle") }),
    fc.record({ type: fc.constant("elicitation") }),
    fc.record({ type: fc.constant("tick"), dt: fc.integer({ min: 100, max: 120000 }) }),
    fc.record({ type: fc.constant("cancel") }),
  );
  try {
    await fc.assert(
      fc.asyncProperty(fc.array(opArb, { minLength: 1, maxLength: 40 }), async (ops) => {
        const resolvers = [];
        const sent = [];
        const d = makeFakeDelegator(dir, {
          agent: "dsh",
          requestAcpPermission: () => new Promise((resolve) => {
            resolvers.push(resolve);
          }),
        });
        const job = { id: "j-pbt", agent: "dsh", name: "PBT", state: "running", step: "Start" };
        const runner = new AcpRunner(d, job);
        const trace = new RunTrace({ agent: "dsh", jobId: job.id, writeEnabled: false });
        runner.trace = trace;
        let fakeNow = 1000;
        runner._watchdogNow = () => fakeNow;
        runner._watchdogCfg = {
          idleMs: 5000,
          toolIdleMs: 12000,
          maxActiveMs: 30000,
          maxRearms: 3,
          tickMs: 5000,
          sleepJumpMs: 30000,
        };
        runner.send = (m) => sent.push(m);
        runner._startWatchdog(fakeNow);
        runner._expectedDelayMs = 1000;

        let rpcId = 100;
        let expectedElicits = 0;
        let expectedToolErrs = 0;
        let cancelled = false;

        for (const op of ops) {
          if (op.type === "chunk") {
            const line = JSON.stringify({
              method: "session/update",
              params: { update: { sessionUpdate: "agent_message_chunk", content: op.text } },
            }) + "\n";
            const mid = Math.min(line.length, op.split);
            runner.onData(line.slice(0, mid));
            runner.onData(line.slice(mid));
          } else if (op.type === "heartbeat") {
            const beforeStep = job.step;
            const beforeIdle = runner._idleElapsedMs;
            runner.onMessage({
              method: "session/update",
              params: {
                update: {
                  sessionUpdate: "tool_call_update",
                  ...(op.hasStatus ? { status: "in_progress" } : {}),
                  content: [],
                  locations: [],
                },
              },
            });
            assert.equal(job.step, beforeStep);
            if (!runner.finished) assert.equal(runner._idleElapsedMs, beforeIdle);
          } else if (op.type === "tool_call") {
            runner.onMessage({
              method: "session/update",
              params: { update: { sessionUpdate: "tool_call", toolCallId: `t${op.id}`, title: op.title, status: "in_progress" } },
            });
            assert.equal(/[\r\n]/.test(String(job.step || "")), false);
          } else if (op.type === "tool_err") {
            const update = { sessionUpdate: "tool_call_update", toolCallId: `t${op.id}`, status: "completed" };
            if (op.shape === "snake") update.rawOutput = { exit_code: op.code, stderr: "err" };
            else if (op.shape === "camel") update.rawOutput = { exitCode: op.code, stderr: "err" };
            else update._meta = { terminal_exit: { exit_code: op.code } };
            const prevErrs = trace.recentFrames.filter((f) => f.kind === "acp.tool_error").length;
            runner.onMessage({ method: "session/update", params: { update } });
            if (!runner.finished) {
              expectedToolErrs += 1;
              const nextErrs = trace.recentFrames.filter((f) => f.kind === "acp.tool_error").length;
              assert.ok(nextErrs >= prevErrs || trace.recentFrames.length === 30);
            }
          } else if (op.type === "tool_ok") {
            runner.onMessage({
              method: "session/update",
              params: { update: { sessionUpdate: "tool_call_update", toolCallId: `t${op.id}`, status: "completed", rawOutput: { exit_code: 0 } } },
            });
          } else if (op.type === "perm_open") {
            const id = rpcId++;
            runner.onMessage({
              id,
              method: "session/request_permission",
              params: { toolCall: { title: "Tool" }, options: [{ optionId: "allow", kind: "allow_once" }] },
            });
          } else if (op.type === "perm_settle") {
            const res = resolvers.shift();
            if (res) {
              res("allow");
              await Promise.resolve();
              await Promise.resolve();
            }
          } else if (op.type === "elicitation") {
            const id = rpcId++;
            const prevSent = sent.length;
            runner.onMessage({ id, method: "elicitation/create", params: { message: "ask" } });
            if (!runner.finished) {
              expectedElicits += 1;
              assert.equal(sent.length, prevSent + 1);
              assert.deepEqual(sent.at(-1), { jsonrpc: "2.0", id, result: { action: "cancel" } });
            }
          } else if (op.type === "tick") {
            const beforeActive = runner._activeElapsedMs;
            const beforePaused = runner.permissionSteps.size > 0;
            fakeNow += op.dt;
            runner._onWatchdogTick(fakeNow);
            if (!runner.finished && beforePaused) {
              assert.equal(runner._activeElapsedMs, beforeActive, "paused watchdog must not charge active time");
            }
          } else if (op.type === "cancel") {
            if (!runner.finished) cancelled = true;
            runner.cancel();
            if (cancelled) assert.equal(job.state, "cancelled");
          }

          assert.ok(runner._sleepRearms <= 3);
          if (!runner.finished && runner.permissionSteps.size > 0) {
            assert.equal(job.state, "needs-approval");
            assert.equal(runner._watchdogPaused, true);
          }
          if (runner.finished) {
            assert.equal(runner._watchdogTimer, null);
          }
          if (cancelled) {
            assert.equal(job.state, "cancelled");
          }
        }

        const elicitReplies = sent.filter((m) => m.result?.action === "cancel").length;
        assert.equal(elicitReplies, expectedElicits);
        assert.equal(sent.some((m) => m.error?.code === -32601), false);
        if (expectedToolErrs > 0 && trace.recentFrames.length < 30) {
          assert.ok(trace.recentFrames.some((f) => f.kind === "acp.tool_error"));
        }
        runner.cancel();
        assert.equal(runner._watchdogTimer, null);
      }),
      { seed: FC_SEED, numRuns: FC_NUM_RUNS },
    );
  } finally {
    rmDirSafe(dir);
  }
});
