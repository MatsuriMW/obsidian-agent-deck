// Per-agent history scope: floors, cache tokens, legacy migration, first-connection
// prompt, scope changes with backfill progress, and the worker progress heartbeat.
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === "obsidian") return { url: "data:text/javascript,export class Notice{constructor(m){this.m=m;}setMessage(m){this.m=m;}hide(){}};export class Modal{constructor(app){this.app=app;}};export class MarkdownView{};export class Menu{};export function setIcon(){};", shortCircuit: true };
  if (spec.endsWith(".png") || spec.endsWith(".svg")) return { url: "data:text/javascript,export default ''", shortCircuit: true };
  return next(spec, ctx);
}`));

const scope = await import("../src/tracking/history-scope.js");
const { startOfDay } = await import("../src/constants.js");
const { AgentUsage } = await import("../src/tracking/readers.js");
const onboarding = await import("../src/ui/modals/history-onboarding.js");
const { ScanWorkerClient } = await import("../src/tracking/scan-worker-client.js");

const DAY = 86400e3;

test("history floor and cache token follow the per-agent scope; unconfirmed reads today only", () => {
  const now = Date.UTC(2026, 11, 10, 12);
  const today = startOfDay(now, {});
  const settings = { agentHistory: { codex: 30, claude: scope.HISTORY_ALL, dsh: 0 } };
  assert.equal(scope.historyFloorMs(settings, "codex", {}, now), today - 30 * DAY);
  assert.equal(scope.historyFloorMs(settings, "claude", {}, now), 0);
  assert.equal(scope.historyFloorMs(settings, "dsh", {}, now), today);
  assert.equal(scope.historyFloorMs(settings, "qoder", {}, now), today, "no choice yet means today only");
  const migrated = { historyScopeVersion: scope.HISTORY_SCOPE_VERSION, agentHistory: {} };
  assert.equal(scope.historyFloorMs(migrated, "codex", {}, now, { primary: true }), today, "a primary without a choice does not silently read everything");
  assert.equal(scope.historyFloorMs({}, "codex", {}, now, { primary: true }), 0, "pre-migration settings keep the legacy primary rule");
  assert.equal(scope.hasHistoryChoice(settings, "qoder"), false);
  assert.equal(scope.historyScopeToken(settings, "claude"), -1);
  assert.equal(scope.historyScopeToken(settings, "codex"), 30);
  assert.ok(scope.historyScopeToken(settings, "dsh") > 19700101, "today-only turns over daily");
  assert.equal(scope.normalizeHistoryDays("-5"), scope.HISTORY_ALL);
  assert.equal(scope.normalizeHistoryDays(""), null);
  assert.deepEqual(scope.withHistoryAtLeast(settings, "dsh", 7).agentHistory.dsh, 7);
  assert.equal(scope.withHistoryAtLeast(settings, "claude", 7).agentHistory.claude, scope.HISTORY_ALL);
  assert.deepEqual(scope.historyChoiceOptions(14).map((o) => o.value), [30, 90, 14, scope.HISTORY_ALL, 0]);
});

test("existing vaults keep their previous behaviour: primaries all, desktop databases fullHistoryDays, others today", () => {
  const settings = { fullHistoryDays: 21, agentHistory: { gemini: 90 } };
  const usage = {
    files: new Map([
      ["a", { agent: "claude" }], ["b", { agent: "teleagent" }], ["c", { agent: "qoder" }],
      ["d", { agent: "gemini" }], ["e", { agent: "codex", remoteHost: "box" }],
    ]),
    desktopDatabases: () => [["/x.db", "teleagent"]],
  };
  assert.equal(scope.ensureHistoryScopes(settings, usage, ["claude", "teleagent", "dsh"]), true);
  assert.deepEqual(settings.agentHistory, { gemini: 90, claude: scope.HISTORY_ALL, teleagent: 21, qoder: 0, dsh: scope.HISTORY_ALL });
  assert.equal(settings.historyScopeVersion, scope.HISTORY_SCOPE_VERSION);
  assert.equal(scope.ensureHistoryScopes(settings, usage, []), false, "runs once");
  const full = { desktopFullHistory: true };
  scope.migrateHistoryScopes(full, { cachedAgents: ["teleagent"], primaries: ["teleagent"], desktopDbAgents: ["teleagent"] });
  assert.equal(full.agentHistory.teleagent, scope.HISTORY_ALL);
});

test("AgentUsage drops records before the scope floor and invalidation recomputes the agent's days", () => {
  const usage = new AgentUsage({ settings: { agentHistory: { codex: 30 } } });
  usage._historyFloors = null;
  assert.equal(usage.stale("codex", Date.now() - 10 * DAY), false);
  assert.equal(usage.stale("codex", Date.now() - 40 * DAY), true);
  assert.equal(usage.stale("claude", Date.now() - 2 * DAY), true, "unconfirmed agent keeps today only");
  usage.files.set("/c.jsonl", { agent: "codex", days: new Map([["2026-12-01", {}]]) });
  usage.files.set("/r.jsonl", { agent: "codex", remoteHost: "box", days: new Map([["2026-11-01", {}]]) });
  usage.files.set("/k.jsonl", { agent: "claude", days: new Map([["2026-12-02", {}]]) });
  usage.invalidateAgentHistory("codex");
  assert.deepEqual([...usage.files.keys()], ["/r.jsonl", "/k.jsonl"], "remote mirrors and other agents stay");
  assert.ok(usage._invalidatedDays.has("2026-12-01"));
});

test("estimate buckets log files by age and counts desktop database bytes", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-hist-"));
  try {
    const mk = (name, ageDays) => {
      const file = path.join(dir, name);
      fs.writeFileSync(file, "x".repeat(10));
      const at = (Date.now() - ageDays * DAY) / 1000;
      fs.utimesSync(file, at, at);
      return file;
    };
    const files = [mk("a.jsonl", 1), mk("b.jsonl", 45), mk("c.jsonl", 400)];
    const db = mk("s.db", 1);
    const usage = {
      roots: () => [[dir, "codex"], ["/other", "claude"]],
      walk: async () => files,
      walkDepth: () => 5,
      desktopDatabases: () => [[db, "codex"]],
    };
    const est = await scope.estimateAgentHistory(usage, "codex");
    assert.deepEqual(est.files, { 30: 1, 90: 2, all: 3 });
    assert.equal(est.dbBytes, 10);
    assert.equal(est.hasHistory, true);
    assert.match(onboarding.describeHistoryEstimate(est), /30/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

function fakePlugin({ enabled = ["codex", "claude", "qoder"], settings = {}, detected = {} } = {}) {
  const calls = { scans: [], saves: 0, primaries: 0 };
  const plugin = {
    settings: { primaryAgentsInitialized: true, agentHistory: {}, ...settings },
    app: {},
    usage: { files: new Map(), meta: new Map() },
    agentEnabled: (id) => enabled.includes(id),
    detectedHarnesses: () => ({ detected }),
    saveSettings: async () => { calls.saves++; },
    initializePrimaryAgents: async () => { calls.primaries++; },
    scanNow: async (force, opts) => {
      calls.scans.push(opts);
      opts.onProgress?.({ agent: opts.agent, phase: "files", done: 4, total: 10 });
      return { files: 1, days: 1 };
    },
  };
  return { plugin, calls };
}

test("first connection offers only enabled agents with local history, once per session", async () => {
  const { plugin, calls } = fakePlugin({ settings: { agentHistory: { claude: 30 } }, detected: { qoder: true } });
  const opened = [];
  class ModalClass { constructor(app, p, estimates) { opened.push(estimates.map((e) => [e.agent, Boolean(e.unknown)])); } open() {} }
  const estimate = async (usage, agent) => ({ agent, files: { 30: agent === "codex" ? 3 : 0, 90: 0, all: agent === "codex" ? 3 : 0 }, bytes: { all: 0 }, dbBytes: 0, hasHistory: agent === "codex" });
  assert.equal(await onboarding.maybePromptHistoryScopes(plugin, { ModalClass, estimate }), true);
  assert.deepEqual(opened, [[["codex", false], ["qoder", true]]], "claude already chose; detected qoder without an estimator is still offered");
  assert.equal(await onboarding.maybePromptHistoryScopes(plugin, { ModalClass, estimate }), false, "not asked twice in a session");
  assert.equal(opened.length, 1);
  assert.equal(calls.primaries, 0);
});

test("first run with nothing to ask still recommends primaries", async () => {
  const { plugin, calls } = fakePlugin({ enabled: ["codex"], settings: { primaryAgentsInitialized: false } });
  const estimate = async (usage, agent) => ({ agent, files: { all: 0 }, bytes: {}, dbBytes: 0, hasHistory: false });
  assert.equal(await onboarding.maybePromptHistoryScopes(plugin, { ModalClass: class { open() { throw new Error("no modal"); } }, estimate }), false);
  assert.equal(calls.primaries, 1);
});

test("fresh install seeds 7-day history quietly with a dismissible banner instead of blocking modal", async () => {
  const { plugin, calls } = fakePlugin({ enabled: ["claude", "dsh"], settings: { primaryAgentsInitialized: false, agentHistory: {} } });
  const estimate = async (_usage, agent) => ({ agent, files: { 30: 2, 90: 2, all: 2 }, bytes: { all: 20 }, dbBytes: 0, hasHistory: true });
  const ok = await onboarding.maybePromptHistoryScopes(plugin, {
    ModalClass: class { open() { throw new Error("must not open blocking modal on fresh install"); } },
    estimate,
    quietFreshInstall: true,
  });
  assert.equal(ok, true);
  assert.deepEqual(plugin.settings.agentHistory, { claude: 7, dsh: 7 });
  assert.deepEqual(plugin.settings.ui.historySeedBanner, { days: 7, agents: ["claude", "dsh"] });
  assert.equal(calls.primaries, 1);
});

test("existing vault upgrade skips hidden agents, seeds quietly without blocking modal or banner, and keeps primaries", async () => {
  const { plugin, calls } = fakePlugin({
    enabled: ["claude", "codex", "dsh", "qoder"],
    settings: {
      primaryAgentsInitialized: true,
      primaryAgents: ["dsh"],
      agentHistory: { claude: 30 },
      ui: { agentCards: { hidden: ["qoder"] } },
    },
  });
  const estimate = async (_usage, agent) => ({ agent, files: { 30: 2, 90: 2, all: 2 }, bytes: { all: 20 }, dbBytes: 0, hasHistory: true });
  const ok = await onboarding.maybePromptHistoryScopes(plugin, { estimate });
  assert.equal(ok, true);
  assert.equal(plugin.settings.agentHistory.claude, 30, "keeps existing scope");
  assert.equal(plugin.settings.agentHistory.codex, 7, "seeds newly detected visible agent quietly");
  assert.equal(plugin.settings.agentHistory.dsh, 7, "seeds newly detected visible agent quietly");
  assert.equal(plugin.settings.agentHistory.qoder, undefined, "skips agents hidden by user");
  assert.equal(plugin.settings.ui.historySeedBanner, undefined, "does not show newcomer banner on upgrade");
  assert.deepEqual(plugin.settings.primaryAgents, ["dsh"], "preserves user primaryAgents");
  assert.equal(calls.primaries, 0);
});

test("changing a scope saves it and re-reads only that agent with visible progress", async () => {
  const { plugin, calls } = fakePlugin();
  const notices = [];
  class NoticeClass { constructor(m) { this.m = m; notices.push(this); } setMessage(m) { this.m = m; } hide() { this.hidden = true; } }
  assert.equal(await onboarding.setAgentHistoryScope(plugin, "codex", 90, { NoticeClass }), true);
  assert.equal(plugin.settings.agentHistory.codex, 90);
  assert.equal(calls.saves, 1);
  assert.deepEqual(calls.scans.map((o) => [o.agent, o.invalidateAgents]), [["codex", ["codex"]]]);
  assert.match(notices[0].m, /5 \/ 10/);
  assert.equal(notices[0].hidden, true);
  assert.equal(await onboarding.setAgentHistoryScope(plugin, "codex", 90, { NoticeClass }), false, "same scope is a no-op");
  assert.equal(calls.scans.length, 1);
});

test("worker progress reaches the caller and keeps a long scan alive past the timeout", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-worker-"));
  const script = path.join(dir, "w.mjs");
  fs.writeFileSync(script, `import { parentPort } from "node:worker_threads";
parentPort.on("message", async ({ id }) => {
  for (let i = 0; i < 4; i++) { await new Promise((r) => setTimeout(r, 140)); parentPort.postMessage({ id, progress: { phase: "files", done: i, total: 4 } }); }
  parentPort.postMessage({ id, ok: true, touched: [] });
});`);
  const client = new ScanWorkerClient({ workerScriptPath: script, timeoutMs: 400 });
  try {
    const seen = [];
    const res = await client.scan({ scanOpts: { progress: true } }, { onProgress: (p) => seen.push(p.done) });
    assert.equal(res.ok, true, "four 140 ms gaps finish although the whole run exceeds the 400 ms timeout");
    assert.deepEqual(seen, [0, 1, 2, 3]);
  } finally {
    await client.dispose();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
