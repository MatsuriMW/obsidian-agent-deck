import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { writeMockNodeBin, cleanupDelegatorDir } from "./helpers/mock-cli.mjs";

register("data:text/javascript," + encodeURIComponent(
  `export async function resolve(s, c, next) {
    if (s === "obsidian") return { url: "data:text/javascript,export class MarkdownView{};export class Notice{};", shortCircuit: true };
    return next(s, c);
  }`,
));

const { DEFAULTS, deepMerge } = await import("../src/constants.js");
const { Delegator } = await import("../src/delegation.js");
const { canRunInBackground } = await import("../src/agent-binaries.js");
const { acpSpawnArgs } = await import("../src/acp-runner.js");
const { canDelegateDrop, hasAgentCapability, usesDeckSessionLink } = await import("../src/agent-registry.js");
const { destinations, defaultDestination, agentDropMeta } = await import("../src/workflow.js");

const TASK = "- TODO 整理周报";

function makeDelegation(vault, workbuddy = {}) {
  const settings = deepMerge(DEFAULTS, { delegate: { workbuddy: { path: "", ...workbuddy } }, dispatchSnapshot: false });
  let noteText = `${TASK}\n`;
  const file = { path: "2026_12_10.md", basename: "2026_12_10" };
  const plugin = {
    settings,
    jobs: {},
    app: {
      vault: {
        adapter: { basePath: vault },
        getAbstractFileByPath: (p) => (p === file.path ? file : null),
        read: async () => noteText,
        process: async (_f, fn) => { noteText = fn(noteText); },
      },
      workspace: { getActiveViewOfType: () => null },
    },
    readNote: async () => noteText,
    saveJobs: () => {},
    saveJobsSoon: () => {},
    saveSettings: () => {},
    refreshUI: () => {},
    notice: () => {},
    usage: { meta: new Map() },
    modelById: () => null,
    modelsFor: () => [],
  };
  return { d: new Delegator(plugin), file };
}

test("WorkBuddy declares a CodeBuddy CLI ACP runner while keeping desktop copy-handoff and terminal", () => {
  assert.equal(hasAgentCapability("workbuddy", "delegate"), true);
  assert.equal(hasAgentCapability("workbuddy", "acp"), true);
  assert.equal(hasAgentCapability("workbuddy", "handoffFallback"), true);
  assert.equal(hasAgentCapability("workbuddy", "desktopHandoffOnly"), false);
  assert.equal(canDelegateDrop("workbuddy"), true);
  assert.deepEqual(acpSpawnArgs("workbuddy", "/opt/homebrew/bin/codebuddy", ""), ["--acp"]);
  assert.deepEqual(destinations("workbuddy").map((d) => d.id), ["background", "desktop", "terminal"]);
  assert.equal(defaultDestination({ settings: DEFAULTS }, "workbuddy"), "background");
  assert.equal(agentDropMeta({ settings: DEFAULTS }, "workbuddy").hint, "委派给 WorkBuddy");
  assert.equal(DEFAULTS.delegate.workbuddy.model, "workbuddy-default");
  // ACP 跑出来的是 CLI 会话，桌面版深链打不开，回链必须走 Deck 自己的 obsidian:// 链接。
  assert.equal(usesDeckSessionLink("workbuddy", { transport: "acp" }), true);
  assert.equal(usesDeckSessionLink("workbuddy", { app: "workbuddy" }), false);
});

test("canRunInBackground: handoffFallback agents need their CLI; plain runners and handoff-only agents do not depend on it", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wb-bg-"));
  try {
    const fakeCli = path.join(dir, "codebuddy");
    fs.writeFileSync(fakeCli, "");
    assert.equal(canRunInBackground("workbuddy", fakeCli), true);
    assert.equal(canRunInBackground("workbuddy", path.join(dir, "missing-codebuddy")), false);
    assert.equal(canRunInBackground("claude", path.join(dir, "missing-claude")), true);
    assert.equal(canRunInBackground("teleagent"), false);
    assert.equal(canRunInBackground("qwenwork"), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("WorkBuddy delegation runs `codebuddy --acp` in the background when the CLI is installed", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wb-acp-"));
  const argsFile = path.join(dir, "args.json");
  const mockAcp = writeMockNodeBin(dir, "codebuddy", `
    const fs = require("fs");
    const readline = require("readline");
    fs.writeFileSync(${JSON.stringify(argsFile)}, JSON.stringify(process.argv.slice(2)));
    const rl = readline.createInterface({ input: process.stdin });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      const send = (obj) => process.stdout.write(JSON.stringify(obj) + "\\n");
      if (msg.method === "initialize") {
        send({ jsonrpc: "2.0", id: msg.id, result: { protocolVersion: 1, agentCapabilities: { loadSession: true } } });
      } else if (msg.method === "session/new") {
        send({ jsonrpc: "2.0", id: msg.id, result: { sessionId: "cb-acp-1", configOptions: [] } });
      } else if (msg.method === "session/prompt") {
        send({ jsonrpc: "2.0", method: "session/update", params: { sessionId: "cb-acp-1", update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "周报已整理" } } } });
        send({ jsonrpc: "2.0", id: msg.id, result: { stopReason: "end_turn" } });
        process.exit(0);
      }
    });
  `);
  const { d, file } = makeDelegation(dir, { path: mockAcp });
  try {
    let opened = "";
    d.openAgentApp = async (agent) => { opened = agent; return true; };
    const job = await d.delegate({ agent: "workbuddy", destination: "background", file, line: 0, lineText: TASK });
    await new Promise((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const poll = () => {
        if (job.state === "done" || job.state === "error") return resolve();
        if (Date.now() > deadline) return reject(new Error(`timeout in state ${job.state}`));
        setTimeout(poll, 30);
      };
      poll();
    });
    assert.equal(job.state, "done", job.error || "");
    assert.equal(job.handoff, undefined);
    assert.equal(job.transport, "acp");
    assert.equal(job.sessionId, "cb-acp-1");
    assert.match(job.result, /周报已整理/);
    assert.deepEqual(JSON.parse(fs.readFileSync(argsFile, "utf8")), ["--acp"]);
    assert.equal(opened, "", "background run does not open the WorkBuddy desktop app");
  } finally {
    cleanupDelegatorDir(d, dir);
  }
});

test("WorkBuddy without the CLI keeps today's copy + open handoff; scheduled runs refuse instead of silently handing off", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wb-handoff-"));
  const { d, file } = makeDelegation(dir, { path: path.join(dir, "missing-codebuddy") });
  try {
    let copied = "";
    let opened = "";
    d.copyText = (txt) => { copied = txt; return true; };
    d.openAgentApp = async (agent) => { opened = agent; return true; };
    const job = await d.delegate({ agent: "workbuddy", destination: "background", file, line: 0, lineText: TASK });
    assert.equal(job.handoff, true);
    assert.equal(opened, "workbuddy");
    assert.match(copied, /整理周报/);
    await assert.rejects(
      d.delegate({ agent: "workbuddy", destination: "background", file, line: 0, lineText: TASK, scheduledAt: Date.now() }),
      /预约派发需要可用的后台 Agent/,
    );
    copied = "";
    const desktop = await d.delegate({ agent: "workbuddy", destination: "desktop", file, line: 0, lineText: TASK });
    assert.equal(desktop.handoff, true, "desktop destination stays a copy + open handoff");
    assert.match(copied, /整理周报/);
  } finally {
    cleanupDelegatorDir(d, dir);
  }
});

test("the delegate dialog preselects desktop when a handoffFallback CLI is missing, background when present", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wb-dest-"));
  try {
    const bin = path.join(dir, "codebuddy");
    fs.writeFileSync(bin, "#!/bin/sh\n");
    const plugin = (p) => ({ settings: deepMerge(DEFAULTS, { delegate: { workbuddy: { path: p } } }) });
    assert.equal(defaultDestination(plugin(path.join(dir, "missing-codebuddy")), "workbuddy"), "desktop");
    assert.equal(defaultDestination(plugin(bin), "workbuddy"), "background");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("WorkBuddy continues ACP sessions in Obsidian; desktop-app sessions stay in the app", async () => {
  const { canContinueInApp } = await import("../src/agent-registry.js");
  assert.equal(canContinueInApp("workbuddy"), true);
  assert.equal(hasAgentCapability("workbuddy", "continueRequiresAcp"), true);
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wb-cont-"));
  try {
    const { d } = makeDelegation(vault);
    await assert.rejects(
      d.continueSession({ agent: "workbuddy", sid: "wb-desktop-1", transport: "" }, "继续"),
      /WorkBuddy/,
    );
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
