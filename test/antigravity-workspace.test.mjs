// Antigravity project attribution must come from the workspace Antigravity itself
// recorded per conversation, not from paths guessed out of prompts or tool calls.

import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";
import { pathToFileURL } from "node:url";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === "obsidian") {
    return {
      url: "data:text/javascript,export class Notice{constructor(){}};export class MarkdownView{};export class Menu{};",
      shortCircuit: true,
    };
  }
  return next(spec, ctx);
}`));

const { AgentUsage } = await import("../src/readers.js");
const { ingestAntigravityLine } = await import("../src/agent-ingestors.js");
const { loadNodeSqlite } = await import("../src/sqlite.js");
const {
  antigravitySummaryDbPaths,
  applyAntigravityWorkspaces,
  parseWorkspaceUris,
  readAntigravityWorkspaces,
} = await import("../src/adapters/antigravity-workspace.js");
const { readAntigravityWorkspaceRoots } = await import("../src/aux-session-meta.js");
const { packFile, unpackFile } = await import("../src/usage-cache.js");

const SID_FDE = "ee575e61-92b9-487d-a97e-10686366ceab";
const SID_SUB = "813af4fb-1c8b-4bfd-860c-a3398538b237";
const SID_NONE = "b84b7f1e-1111-4222-9333-444455556666";

function withTempHome(fn) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-agy-ws-"));
  return Promise.resolve()
    .then(() => fn(home))
    .finally(() => fs.rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }));
}

function seedSummaryDb(home, rows) {
  const { DatabaseSync } = loadNodeSqlite();
  assert.ok(DatabaseSync, "runtime should expose node:sqlite DatabaseSync");
  const dir = path.join(home, ".gemini", "antigravity");
  fs.mkdirSync(dir, { recursive: true });
  const db = new DatabaseSync(path.join(dir, "conversation_summaries.db"));
  db.exec(`CREATE TABLE IF NOT EXISTS conversation_summaries (
    conversation_id TEXT PRIMARY KEY,
    title TEXT NOT NULL DEFAULT '',
    workspace_uris TEXT NOT NULL DEFAULT '',
    project_id TEXT NOT NULL DEFAULT '',
    parent_conversation_id TEXT NOT NULL DEFAULT '',
    nesting_depth INTEGER NOT NULL DEFAULT 0
  );`);
  const insert = db.prepare("INSERT OR REPLACE INTO conversation_summaries (conversation_id, title, workspace_uris, project_id, parent_conversation_id, nesting_depth) VALUES (?, ?, ?, ?, ?, ?)");
  for (const row of rows) insert.run(row.sid, row.title || "", row.uris || "", row.project || "", row.parent || "", row.parent ? 1 : 0);
  db.close();
  return dir;
}

function makeUsage() {
  return new AgentUsage({ settings: { agents: { antigravity: true }, primaryAgents: [] } });
}

function makeFc(sid) {
  return {
    path: `${sid}.jsonl`, agent: "antigravity", sid, id: sid, cwd: "", app: "antigravity",
    days: new Map(), msgs: new Map(), titles: new Map(), live: null,
  };
}

test("Antigravity workspace roots come from the recorded conversation workspace", async () => {
  assert.deepEqual(parseWorkspaceUris(""), []);
  assert.deepEqual(parseWorkspaceUris("[]"), []);
  assert.deepEqual(parseWorkspaceUris("not json"), []);
  assert.deepEqual(parseWorkspaceUris('["vscode://remote/x"]'), [], "only local folders can name a project");
  assert.deepEqual(
    parseWorkspaceUris('["file:///Volumes/External%20Disk/example-course"]'),
    ["/Volumes/External Disk/example-course"],
    "percent-encoded file URIs decode to real paths",
  );

  await withTempHome(async (home) => {
    const fde = path.join(home, "example-course");
    const chengdu = path.join(home, "projects", "城市就业监测");
    fs.mkdirSync(fde, { recursive: true });
    fs.mkdirSync(path.join(chengdu, "03_会议资料"), { recursive: true });
    seedSummaryDb(home, [
      { sid: SID_FDE, uris: JSON.stringify([pathToFileURL(fde).href]), project: "p-fde" },
      { sid: SID_SUB, uris: JSON.stringify([pathToFileURL(chengdu).href]), project: "p-cd" },
      { sid: SID_NONE, uris: "", project: "outside-of-project" },
    ]);

    assert.deepEqual(antigravitySummaryDbPaths({ homeDir: home }), [
      path.join(home, ".gemini", "antigravity", "conversation_summaries.db"),
      path.join(home, ".gemini", "antigravity-cli", "conversation_summaries.db"),
    ]);

    const ws = await readAntigravityWorkspaces([SID_FDE, SID_SUB, SID_NONE, "not-a-sid"], { homeDir: home });
    assert.equal(path.normalize(ws.get(SID_FDE)), fde);
    assert.equal(path.normalize(ws.get(SID_SUB)), chengdu, "the project root wins over a subfolder mentioned in the prompt");
    assert.equal(ws.has(SID_NONE), false, "a conversation outside any project keeps no folder");
    assert.equal(ws.has("not-a-sid"), false, "malformed ids are ignored");

    // A missing DB must degrade to "no workspace", never throw.
    const empty = await readAntigravityWorkspaces([SID_FDE], { homeDir: path.join(home, "nope") });
    assert.equal(empty.size, 0);
  });
});

test("Recorded workspace overrides a cwd guessed from prompt or tool-call paths", async () => {
  await withTempHome(async (home) => {
    const project = path.join(home, "projects", "城市就业监测");
    const sub = path.join(project, "03_会议资料");
    fs.mkdirSync(sub, { recursive: true });
    const touched = path.join(sub, "纪要.md");
    fs.writeFileSync(touched, "");
    seedSummaryDb(home, [
      { sid: SID_SUB, uris: JSON.stringify([pathToFileURL(project).href]), project: "p-cd" },
    ]);

    // 1) The prompt names a file inside a subfolder, and the project has no workspace
    //    marker, so the walk-up guess stops at the subfolder — the wrong project.
    const usage = makeUsage();
    const fc = makeFc(SID_SUB);
    usage.files.set(fc.path, fc);
    const ctx = { usage, inferWorkspaceRoot: (p) => path.dirname(p), projectName: (p) => path.basename(p) };
    ingestAntigravityLine(ctx, JSON.stringify({
      type: "USER_INPUT", created_at: new Date().toISOString(), content: `请看 @[${touched}]`,
    }), fc, new Set());
    assert.equal(fc.cwd, sub, "the prompt guess is the subfolder");
    assert.equal(fc.cwdFromPrompt, true);

    const changed = await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(changed > 0, true);
    assert.equal(path.normalize(fc.cwd), project, "the recorded workspace replaces the guess");
    assert.equal(fc.cwdFromPrompt, false);
    assert.equal(path.normalize(usage.meta.get(SID_SUB)?.cwd), project);
    assert.equal(usage.dirty, true);

    // 2) A session whose prompt mentioned no local path at all still gets its project.
    const usage2 = makeUsage();
    const fc2 = makeFc(SID_FDE);
    usage2.files.set(fc2.path, fc2);
    const fde = path.join(home, "example-course");
    fs.mkdirSync(fde, { recursive: true });
    seedSummaryDb(home, [
      { sid: SID_FDE, uris: JSON.stringify([pathToFileURL(fde).href]), project: "p-fde" },
    ]);
    const ctx2 = { usage: usage2, inferWorkspaceRoot: () => "", projectName: (p) => path.basename(p) };
    ingestAntigravityLine(ctx2, JSON.stringify({
      type: "USER_INPUT", created_at: new Date().toISOString(),
      content: "看看 https://example.test/example-course 这个站",
    }), fc2, new Set());
    assert.equal(fc2.cwd, "", "a URL-only prompt must not invent a folder");
    await readAntigravityWorkspaceRoots(usage2, { homeDir: home });
    assert.equal(path.normalize(fc2.cwd), fde, "the recorded workspace fills an empty cwd");
    assert.equal(path.normalize(usage2.meta.get(SID_FDE)?.cwd), fde);
  });
});

test("applyAntigravityWorkspaces only touches Antigravity sessions and is idempotent", () => {
  const usage = makeUsage();
  const folder = "/Volumes/External Disk/example-course";
  const agyFc = makeFc(SID_FDE);
  agyFc.cwd = "/wrong/guess";
  agyFc.days.set("2026_12_10", { sess: new Map([[SID_FDE, { proj: "guess", cwd: "/wrong/guess", app: "antigravity", agent: "antigravity", ts: [], text: "" }]]), prompts: 1 });
  agyFc.msgs.set("antigravity:1", { sid: SID_FDE, proj: "guess" });
  const otherFc = makeFc("codex-1");
  otherFc.agent = "codex";
  otherFc.cwd = "/keep/me";
  usage.files.set("a.jsonl", agyFc);
  usage.files.set("c.jsonl", otherFc);
  usage.meta.set(SID_FDE, { sid: SID_FDE, agent: "antigravity", cwd: "/wrong/guess" });
  usage.meta.set("codex-1", { sid: "codex-1", agent: "codex", cwd: "/keep/me" });

  const n = applyAntigravityWorkspaces(usage, new Map([[SID_FDE, folder]]));
  assert.equal(n > 0, true);
  assert.equal(agyFc.cwd, folder);
  assert.equal(agyFc.days.get("2026_12_10").sess.get(SID_FDE).cwd, folder);
  assert.equal(agyFc.days.get("2026_12_10").sess.get(SID_FDE).proj, "example-course");
  assert.equal(agyFc.msgs.get("antigravity:1").proj, "example-course");
  assert.equal(usage.meta.get(SID_FDE).cwd, folder);
  assert.equal(otherFc.cwd, "/keep/me", "other agents are untouched");
  assert.equal(usage.meta.get("codex-1").cwd, "/keep/me");

  const again = applyAntigravityWorkspaces(usage, new Map([[SID_FDE, folder]]));
  assert.equal(again, 0, "re-applying the same workspace changes nothing");
  assert.equal(applyAntigravityWorkspaces(usage, new Map()), 0);
  assert.equal(applyAntigravityWorkspaces(usage, null), 0);
});

console.log("PASS antigravity workspace: recorded project folders win over guessed paths");

test("native child and execution receipt both resolve to their parent; unrelated UUIDs do not", async () => {
  await withTempHome(async (home) => {
    const project = path.join(home, "course");
    const dir = seedSummaryDb(home, [
      { sid: SID_FDE, uris: JSON.stringify([pathToFileURL(project).href]) },
      { sid: SID_SUB, parent: SID_FDE },
      { sid: SID_NONE, project: "outside-of-project" },
    ]);
    const usage = makeUsage();
    for (const sid of [SID_FDE, SID_SUB, SID_NONE]) {
      const fc = makeFc(sid);
      const logs = path.join(dir, "brain", sid, ".system_generated");
      fc.path = path.join(logs, "logs", "transcript.jsonl");
      usage.files.set(fc.path, fc);
      if (sid !== SID_FDE) continue;
      fs.mkdirSync(path.join(logs, "tasks"), { recursive: true });
      fs.writeFileSync(path.join(logs, "tasks", "task-8.log"), `Mentioned ${SID_NONE}
`);
    }
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_SUB).parentSid, SID_FDE);
    assert.equal(path.normalize(usage.meta.get(SID_SUB).cwd), project);
    assert.equal(usage.isSubagentSession(SID_NONE), false);
    const parent = [...usage.files.values()][0];
    fs.writeFileSync(path.resolve(path.dirname(parent.path), "../tasks/task-8.log"), `- [agent:self] shard_01: error (${SID_NONE}): retry limit
`);
    // A receipt is written inside the parent's turn, so the parent transcript grows with it.
    parent.size = 1;
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_NONE).parentSid, SID_FDE);
  });
});

test("execution receipts are rescanned only when the parent transcript grows or a child is still running", async () => {
  await withTempHome(async (home) => {
    const dir = seedSummaryDb(home, [{ sid: SID_FDE }, { sid: SID_SUB }, { sid: SID_NONE }]);
    const usage = makeUsage();
    for (const sid of [SID_FDE, SID_SUB, SID_NONE]) {
      const fc = { ...makeFc(sid), size: 10, mtime: 1 };
      fc.path = path.join(dir, "brain", sid, ".system_generated", "logs", "transcript.jsonl");
      usage.files.set(fc.path, fc);
    }
    const parent = [...usage.files.values()][0];
    const generated = path.resolve(path.dirname(parent.path), "..");
    fs.mkdirSync(path.join(generated, "steps", "3"), { recursive: true });
    fs.mkdirSync(path.join(generated, "tasks"), { recursive: true });
    const taskLog = path.join(generated, "tasks", "task-1.log");
    fs.writeFileSync(taskLog, `- [agent:self] shard_01: running (${SID_SUB})\n`);
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_SUB).parentSid, SID_FDE);
    assert.equal(usage.meta.get(SID_SUB).executionState, "running");

    // A running child may finish in its task log while the parent stays idle.
    fs.appendFileSync(taskLog, `- [agent:self] shard_01: done (${SID_SUB})\n`);
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_SUB).executionState, "done");

    // Settled and idle: step outputs are not walked again until the transcript grows.
    fs.writeFileSync(path.join(generated, "steps", "3", "output.txt"), `- [agent:self] shard_02: done (${SID_NONE})\n`);
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.isSubagentSession(SID_NONE), false);
    parent.size = 20;
    await readAntigravityWorkspaceRoots(usage, { homeDir: home });
    assert.equal(usage.meta.get(SID_NONE).parentSid, SID_FDE);

    // The per-parent result survives the usage cache round trip.
    const restored = unpackFile(JSON.parse(JSON.stringify(packFile(parent))));
    assert.deepEqual(restored.childReceipts, parent.childReceipts);
  });
});

test("journal reconciliation keeps the child block address and manual notes, and is idempotent", async () => {
  const { reconcileChildExecutions } = await import("../src/journal-child-executions.js");
  const { aiRecordGroups, recordStartsOpen, layoutMarkerRanges } = await import("../src/ai-records.js");
  const input = "- DOING 🤖 **Parent** ^agy-parent\n\t- TODO Human decision\n- DOING 🤖 **Child** ^agy-child\n\t- ⏱ details\n";
  const args = {
    rows: [{ sid: SID_SUB, agent: "antigravity", segs: [[100, 102]] }],
    meta: new Map([[SID_SUB, { agent: "antigravity", parentSid: SID_FDE }]]),
    state: { [SID_FDE]: { blockId: "agy-parent" }, [SID_SUB]: { blockId: "agy-child", created: true, key: "🤖 **Child**" } },
    projectFor: () => ({ name: "folder", target: "registered" }),
  };
  const { text } = reconcileChildExecutions(input, args);
  assert.match(text, /TODO Human decision/);
  assert.match(text, /\[\[registered\|folder\]\] -> Child .* \^agy-child/);
  assert.doesNotMatch(text, /DOING.*Child/);
  assert.equal(reconcileChildExecutions(text, args).text, text);
  const group = aiRecordGroups(text).find((g) => g.childExecutions);
  assert.equal(group.records.length, 1);
  assert.equal(recordStartsOpen("expanded", group), false);
  assert.equal(layoutMarkerRanges(text).filter(({ from, to }) => text.slice(from, to).includes("ad-child")).length, 3);
});

test("ingestAntigravityLine ignores idle server-restart phantom replies across restarts while keeping real work", () => {
  const newAgyCtx = (usage) => ({ usage, inferWorkspaceRoot: () => "", projectName: (p) => path.basename(p) });
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  const at = (dayOffset, h, m, s = 0) => new Date(day.getTime() + dayOffset * 86400000 + (h * 3600 + m * 60 + s) * 1000).toISOString();
  const usageCfg = { settings: { agents: { antigravity: true }, primaryAgents: ["antigravity"], agentHistory: { antigravity: -1 }, dayCutoff: 0 } };

  // 1) Idle session (03:07 -> 06:08) receives server restart notice at 09:48 and zero-tool ack at 18:36
  {
    const usage = new AgentUsage(usageCfg);
    const fc = makeFc(SID_FDE);
    usage.files.set(fc.path, fc);
    const touched = new Set();
    const ctx = newAgyCtx(usage);
    const lines = [
      { type: "USER_INPUT", step_index: 0, created_at: at(0, 3, 7, 37), content: "优化 UI 布局" },
      { type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 6, 8, 46), status: "DONE", content: "已完成全部三轮实机测试并交付。", output_tokens: 200, input_tokens: 1000 },
      { type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 9, 48, 24), content: "The following is a <SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-15T01:48:24Z sender=system priority=MESSAGE_PRIORITY_NORMAL content=[Notice] All your background tasks have been stopped due to server restart. Interrupted subagents are being resumed automatically.\n</SYSTEM_MESSAGE>" },
      { type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 18, 36, 4), status: "DONE", content: "前面的全部改动都已完成，目前没有需要恢复的后台任务。", output_tokens: 196, input_tokens: 238528 },
    ];
    for (const obj of lines) ingestAntigravityLine(ctx, JSON.stringify(obj), fc, touched);

    const meta = usage.meta.get(SID_FDE);
    assert.equal(meta.lastAt, Date.parse(at(0, 6, 8, 46)), "phantom reply must not move meta.lastAt to 18:36");
    assert.equal(meta.rounds[0].doneAt, Date.parse(at(0, 6, 8, 46)), "phantom reply must not overwrite round doneAt");
    assert.equal(meta.lastText, "已完成全部三轮实机测试并交付。");
    assert.equal(fc.msgs.size, 1, "phantom reply usage must not be counted");
    const summary = usage.summary([...touched][0]);
    const row = summary.list.find((r) => r.sid === SID_FDE);
    assert.equal(row.segs.at(-1)[1] <= 370, true, "no 18:36 segment added");
  }

  // 2) Second wording ("subagents and background tasks") arriving 2 days later must not resurrect a new day bucket
  {
    const usage = new AgentUsage(usageCfg);
    const fc = makeFc(SID_FDE);
    usage.files.set(fc.path, fc);
    const touched = new Set();
    const ctx = newAgyCtx(usage);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(-2, 15, 42, 14), content: "Playtest evaluation" }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(-2, 15, 52, 28), status: "DONE", content: "All done before restart.", output_tokens: 100, input_tokens: 500 }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 9, 48, 24), content: "<SYSTEM_MESSAGE>\n[Message] timestamp=2026-12-15T01:48:24Z sender=system priority=MESSAGE_PRIORITY_NORMAL content=[Notice] All your subagents and background tasks have been stopped due to server restart. If resuming work, please check on status.\n</SYSTEM_MESSAGE>" }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 9, 48, 24), status: "DONE", content: "所有任务已在此前完成，当前无未完成后台任务。", output_tokens: 276, input_tokens: 286604 }), fc, touched);
    assert.equal(fc.days.size, 1, "only day -2 exists; day 0 must not be resurrected");
    assert.equal(touched.size, 1);
  }

  // 3) Incremental scan persistence: packFile/unpackFile preserves pendingServerRestart
  {
    const usage = new AgentUsage(usageCfg);
    const fc = makeFc(SID_FDE);
    usage.files.set(fc.path, fc);
    const touched = new Set();
    const ctx = newAgyCtx(usage);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 3, 7, 0), content: "Task" }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 6, 8, 0), status: "DONE", content: "Done." }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 9, 48, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fc, touched);
    assert.equal(fc.pendingServerRestart, true);

    const restoredFc = unpackFile(JSON.parse(JSON.stringify(packFile(fc))));
    assert.equal(restoredFc.pendingServerRestart, true);
    const usage2 = new AgentUsage(usageCfg);
    usage2.files.set(restoredFc.path, restoredFc);
    ingestAntigravityLine(newAgyCtx(usage2), JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 18, 36, 0), status: "DONE", content: "No pending tasks." }), restoredFc, new Set());
    assert.equal(restoredFc.pendingServerRestart, false);
    assert.equal(restoredFc.live.at, Date.parse(at(0, 6, 8, 0)), "unpacked cache still skips late zero-tool ack");
  }

  // 4) Real resumed work (tool calls), active turns, post-restart USER_INPUT, and non-restart SYSTEM_MESSAGE are preserved
  {
    const usage = new AgentUsage(usageCfg);
    const ctx = newAgyCtx(usage);

    // 4a: post-restart PLANNER_RESPONSE with tool_calls IS recorded
    const fcTool = makeFc("11111111-1111-4111-8111-111111111111");
    usage.files.set(fcTool.path, fcTool);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 1, 0, 0), content: "Work" }), fcTool, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 1, 5, 0), status: "DONE", content: "Paused." }), fcTool, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 2, 0, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fcTool, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 2, 1, 0), status: "DONE", tool_calls: [{ name: "read_file", args: { Path: "/tmp/a.js" } }] }), fcTool, new Set());
    assert.equal(usage.meta.get(fcTool.sid).lastAt, Date.parse(at(0, 2, 1, 0)));

    // 4b: active turn (state === "run") followed by server restart + 0-tool final response IS recorded
    const fcRun = makeFc("22222222-2222-4222-8222-222222222222");
    usage.files.set(fcRun.path, fcRun);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 1, 0, 0), content: "Run" }), fcRun, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 1, created_at: at(0, 1, 1, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fcRun, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 2, created_at: at(0, 1, 2, 0), status: "DONE", content: "Finished answer." }), fcRun, new Set());
    assert.equal(usage.meta.get(fcRun.sid).lastAt, Date.parse(at(0, 1, 2, 0)));

    // 4c: USER_INPUT after restart clears pendingServerRestart
    const fcUser = makeFc("33333333-3333-4333-8333-333333333333");
    usage.files.set(fcUser.path, fcUser);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 1, 0, 0), content: "First" }), fcUser, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 1, 2, 0), status: "DONE", content: "First reply." }), fcUser, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 2, 0, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fcUser, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 3, created_at: at(0, 2, 5, 0), content: "Follow-up" }), fcUser, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 4, created_at: at(0, 2, 6, 0), status: "DONE", content: "Second reply." }), fcUser, new Set());
    assert.equal(usage.meta.get(fcUser.sid).lastAt, Date.parse(at(0, 2, 6, 0)));

    // 4d: non-restart SYSTEM_MESSAGE after restart clears pendingServerRestart
    const fcSys = makeFc("44444444-4444-4444-8444-444444444444");
    usage.files.set(fcSys.path, fcSys);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(0, 1, 0, 0), content: "Start" }), fcSys, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(0, 1, 2, 0), status: "DONE", content: "Waiting." }), fcSys, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 2, 0, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fcSys, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 3, created_at: at(0, 2, 1, 0), content: "[Message] sender=system content=Task finished with result: ok" }), fcSys, new Set());
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 4, created_at: at(0, 2, 2, 0), status: "DONE", content: "Task summary." }), fcSys, new Set());
    assert.equal(usage.meta.get(fcSys.sid).lastAt, Date.parse(at(0, 2, 2, 0)));
  }

  // 5) Stale/ancient session whose earlier lines were skipped by usage.stale() must not resurrect on server restart ack
  {
    const usage = new AgentUsage({ settings: { agents: { antigravity: true }, primaryAgents: ["antigravity"], agentHistory: { antigravity: 0 }, dayCutoff: 0 } });
    const fc = makeFc("55555555-5555-4555-8555-555555555555");
    usage.files.set(fc.path, fc);
    const touched = new Set();
    const ctx = newAgyCtx(usage);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: at(-10, 10, 0, 0), content: "Old task" }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 1, created_at: at(-10, 10, 5, 0), status: "DONE", content: "Old reply." }), fc, touched);
    assert.equal(fc.live, null);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: at(0, 9, 48, 0), content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart." }), fc, touched);
    ingestAntigravityLine(ctx, JSON.stringify({ type: "PLANNER_RESPONSE", step_index: 3, created_at: at(0, 9, 48, 1), status: "DONE", content: "Old task was finished." }), fc, touched);
    assert.equal(fc.days.size, 0, "stale session must not resurrect on today");
    assert.equal(usage.meta.has(fc.sid), false);
  }
});
