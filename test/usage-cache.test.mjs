// The on-disk parse cache: packing, restoring, and refusing to trust a cache it
// did not write. The point is that a reload does not re-parse every log again.

import test from "node:test";
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import zlib from 'node:zlib';
import { dayKey, dayMinute, sessionDay } from "../src/constants.js";
import { AgentUsage, USAGE_CACHE_VERSION } from '../src/tracking/readers.js';
import { applyScanDelta } from '../src/tracking/scan-worker-client.js';
import { UsageStore } from '../src/tracking/usage-store.js';
import { compactSettledUsage, packFile, unpackFile, usageCachePath } from '../src/tracking/usage-cache.js';

test("usage cache", async () => {
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ad-cache-'));
const cache = path.join(dir, 'usage-cache.json.gz');

function usageWith(sessionCount = 3) {
  const u = new AgentUsage({ settings: { agents: {}, primaryAgents: [] } });
  for (let i = 0; i < sessionCount; i++) {
    const p = `/logs/session-${i}.jsonl`;
    u.files.set(p, {
      path: p, agent: 'claude', size: 1000 + i, offset: 900 + i, mtime: 1700000000000 + i,
      sid: `sid-${i}`, id: `sid-${i}`, cwd: `/work/${i}`, app: 'cli', model: 'claude',
      days: new Map([[`2026-11-0${i + 1}`, {
        sess: new Map([[`sid-${i}`, { proj: `/work/${i}`, cwd: `/work/${i}`, app: 'cli', agent: 'claude', ts: [600, 620], text: '会话' }]]),
        prompts: 2, out: 10 + i, fresh: 2, cached: 0, calls: 1, wall: 5,
      }]]),
      msgs: new Map([['m1', { out: 1, fresh: 0, cached: 0 }]]),
      titles: new Map([[`sid-${i}`, `标题 ${i}`]]),
      tasks: { seq: 3, seen: new Set(['a']), map: new Map([['a', { done: 1 }]]) },
      rounds: { seen: new Set([1]), list: [{ n: 1, at: 1, said: '问' }] },
      live: null, zstd: false, sub: '', parentSid: '', metaRead: false,
    });
    u.meta.set(`sid-${i}`, { sid: `sid-${i}`, agent: 'claude', title: `标题 ${i}`, app: 'cli', lastAt: 1700000000000 + i, out: 10 + i, state: 'idle', segs: [[1, 2]] });
  }
  return u;
}

// --- round trip --------------------------------------------------------------
const first = usageWith();
assert.equal(await first.saveCache(cache), true);
assert.ok(fs.statSync(cache).size > 0);
assert.equal(fs.readFileSync(cache).subarray(0, 2).toString('hex'), '1f8b', 'cache is gzip');

const second = new AgentUsage({ settings: { agents: {}, primaryAgents: [] } });
assert.equal(await second.loadCache(cache), true);
assert.equal(second.files.size, 3);
assert.equal(second.meta.size, 3);
const restored = second.files.get('/logs/session-1.jsonl');
assert.equal(restored.size, 1001);
assert.equal(restored.offset, 901);
assert.equal(restored.mtime, 1700000000001);
assert.deepEqual([...restored.days], [...first.files.get('/logs/session-1.jsonl').days]);
assert.equal(restored.msgs.get('m1').out, 1);
assert.equal(second.meta.get('sid-2').title, '标题 2');
assert.deepEqual(second.meta.get('sid-0').segs, [[1, 2]], 'timeline segments survive');

// Nested containers must come back as Map/Set, not plain objects: the day
// bucket iterates day.sess, and tasks/rounds use .has(). Restoring them as
// objects made every later scan die with "day.sess is not iterable".
const day = restored.days.get('2026-11-02');
assert.ok(day.sess instanceof Map, 'day.sess is a Map again');
assert.deepEqual([...day.sess][0][1].ts, [600, 620], 'per-session minutes survive');
for (const [sid, entry] of day.sess) assert.equal(entry.proj, '/work/1', 'iterating day.sess works');
assert.ok(restored.tasks.seen instanceof Set, 'tasks.seen is a Set again');
assert.ok(restored.tasks.map instanceof Map, 'tasks.map is a Map again');
assert.equal(restored.tasks.seen.has('a'), true);
assert.ok(restored.rounds.seen instanceof Set, 'rounds.seen is a Set again');
assert.equal(restored.rounds.seen.has(1), true);

// A restored cache means an unchanged file is not read again: scan skips it,
// which is what makes the next cold start cheap.
const entry = second.files.get('/logs/session-0.jsonl');
const kept = entry.offset;
await second.readJsonl('/logs/session-0.jsonl', 'claude', { size: entry.size, mtimeMs: entry.mtime }, new Set()).catch(() => {});
assert.equal(second.files.get('/logs/session-0.jsonl').offset, kept, 'unchanged file is not re-read');

// Cached and uncached summaries must agree even after more than ten messages.
{
  const u = usageWith(1), fc = [...u.files.values()][0], key = '2026-11-01';
  fc.msgs = new Map(Array.from({length:25}, (_,i)=>['msg-'+i,{sid:'sid-0',key,proj:'/work/0',out:i+1,fresh:2,cached:3,model:'model'}]));
  fc.live = {at:Date.now(),state:'wait',title:'Waiting for user'};
  const expected=u.summary(key);
  await u.saveCache(cache);
  const v=new AgentUsage(); await v.loadCache(cache);
  assert.deepEqual(v.summary(key),expected,'cache reload must preserve all token totals and calls');
  assert.equal(v.liveSessions().length,1,'unchanged waiting sessions remain available after reload');
}

// --- it must fail open -------------------------------------------------------
const broken = path.join(dir, 'broken.json.gz');
fs.writeFileSync(broken, 'not gzip at all');
const third = new AgentUsage({ settings: { agents: {}, primaryAgents: [] } });
assert.equal(await third.loadCache(broken), false, 'a corrupt cache is ignored');
assert.equal(third.files.size, 0);

const old = path.join(dir, 'old.json.gz');
fs.writeFileSync(old, zlib.gzipSync(JSON.stringify({ v: USAGE_CACHE_VERSION + 1, files: [], meta: [] })));
assert.equal(await third.loadCache(old), false, 'a cache from another version is ignored');

assert.equal(await third.loadCache(path.join(dir, 'missing.json.gz')), false);

// --- throttling --------------------------------------------------------------
const fourth = usageWith();
fourth.dirty = true;
assert.equal(fourth.maybeSaveCache(path.join(dir, 'throttled.json.gz'), 300000), true, 'first save goes through');
fourth.dirty = true;
assert.equal(fourth.maybeSaveCache(path.join(dir, 'throttled.json.gz'), 300000), false, 'a second save is throttled');
fourth.dirty = false;
assert.equal(fourth.maybeSaveCache(path.join(dir, 'throttled.json.gz'), 0), false, 'nothing new, nothing written');

while (fourth.saving) await new Promise((r) => setTimeout(r, 5));
fs.rmSync(dir, { recursive: true, force: true });
console.log('PASS usage cache: gzip round trip, meta and timeline restore, unchanged files skipped, corrupt and stale caches ignored, saves throttled');
});

test("packFile strips live.rounds, compactSettledUsage losslessly compacts history, and compacted logs re-parse cleanly on growth", async () => {
  const now = 1_800_000_000_000;
  const oldMtime = now - 10 * 86400000;
  const twoDayMtime = now - 2 * 86400000;
  const recentMtime = now - 6 * 3600 * 1000;
  const oldMetaAt = now - 20 * 86400000;

  // 1) packFile/unpackFile strip live.rounds & lives[*].rounds without losing meta.rounds
  const u0 = new AgentUsage({ settings: { agents: {}, primaryAgents: [] } });
  const packed = packFile({
    path: "/logs/live.jsonl",
    agent: "codex",
    size: 10,
    offset: 10,
    mtime: now,
    id: "live-1",
    sid: "s-live",
    cwd: "/proj/a",
    app: "cli",
    model: "gpt-5",
    days: new Map(),
    titles: new Map(),
    msgs: new Map(),
    live: { sid: "s-live", at: now, state: "wait", rounds: [{ n: 1, said: "q" }], lastText: "hi" },
    lives: new Map([["s-live", { sid: "s-live", at: now, state: "wait", rounds: [{ n: 1, said: "q" }] }]]),
  });
  assert.equal(Object.hasOwn(packed.live, "rounds"), false);
  assert.equal(Object.hasOwn(packed.ls[0][1], "rounds"), false);
  const unpacked = unpackFile(packed);
  assert.equal(Object.hasOwn(unpacked.live, "rounds"), false);
  u0.files.set(unpacked.path, unpacked);
  u0.meta.set("s-live", { sid: "s-live", agent: "codex", rounds: [{ n: 1, said: "q" }], lastAt: now });
  const liveList = u0.liveSessions({ since: now - 60_000 });
  assert.equal(liveList.length, 1);
  assert.deepEqual(liveList[0].rounds, [{ n: 1, said: "q" }]);

  // 2) compactSettledUsage: lossless rollup (>7d), cross-file dup IDs preserved, meta.rounds (>14d) trimmed with turns kept
  const u = new AgentUsage({ settings: { agents: {}, primaryAgents: [] } });
  const dayKey = "2026_11_01";
  const sharedDupId = "dup-across-files";
  u.files.set("/logs/old.jsonl", {
    path: "/logs/old.jsonl",
    agent: "claude",
    size: 500,
    offset: 500,
    mtime: oldMtime,
    id: "f-old",
    sid: "s-old",
    cwd: "/proj/a",
    app: "cli",
    model: "claude",
    days: new Map([[dayKey, {
      sess: new Map([["s-old", { proj: "a", cwd: "/proj/a", app: "cli", agent: "claude", ts: [10, 20], text: "task" }]]),
      prompts: 2, out: 35, fresh: 11, cached: 4, calls: 3, wall: 10,
    }]]),
    msgs: new Map([
      ["m1", { key: dayKey, sid: "s-old", proj: "a", model: "claude-sonnet", out: 10, fresh: 3, cached: 1, at: oldMtime }],
      ["m2", { key: dayKey, sid: "s-old", proj: "a", model: "claude-sonnet", out: 15, fresh: 5, cached: 2, at: oldMtime + 1 }],
      ["m3", { key: dayKey, sid: "s-old", proj: "a", model: "claude-opus", out: 10, fresh: 3, cached: 1, at: oldMtime + 2 }],
      [sharedDupId, { key: dayKey, sid: "s-old", proj: "a", model: "claude-opus", out: 5, fresh: 1, cached: 0, at: oldMtime + 3 }],
    ]),
    titles: new Map(),
    live: { sid: "s-old", at: oldMtime, state: "done", rounds: [{ n: 1 }], lastText: "very long final output" },
    rounds: { seen: new Set([1, 2]), list: [{ n: 1 }, { n: 2 }] },
    roundsSid: "s-old",
    roundsBySid: new Map([["s-old", { seen: new Set([1]), list: [{ n: 1 }] }]]),
    tasks: { seq: 2, seen: new Set(["t1"]), map: new Map() },
  });
  u.files.set("/logs/two-day.jsonl", {
    path: "/logs/two-day.jsonl",
    agent: "claude",
    size: 300,
    offset: 300,
    mtime: twoDayMtime,
    id: "f-2d",
    sid: "s-2d",
    cwd: "/proj/c",
    app: "cli",
    model: "claude",
    days: new Map(),
    msgs: new Map(),
    titles: new Map(),
    live: null,
    roundsSid: "s-2d",
    rounds: { seen: new Set([1]), list: [{ n: 1, said: "2d round preserved on meta" }] },
    tasks: { seq: 1, seen: new Set(["t2"]), map: new Map() },
  });
  u.meta.set("s-2d", {
    sid: "s-2d", agent: "claude", lastAt: twoDayMtime, turns: 1,
  });
  u.files.set("/logs/recent.jsonl", {
    path: "/logs/recent.jsonl",
    agent: "claude",
    size: 200,
    offset: 200,
    mtime: recentMtime,
    id: "f-recent",
    sid: "s-recent",
    cwd: "/proj/b",
    app: "cli",
    model: "claude",
    days: new Map([[dayKey, {
      sess: new Map([["s-recent", { proj: "b", cwd: "/proj/b", app: "cli", agent: "claude", ts: [30, 35], text: "recent" }]]),
      prompts: 1, out: 5, fresh: 1, cached: 0, calls: 1, wall: 5,
    }]]),
    msgs: new Map([
      [sharedDupId, { key: dayKey, sid: "s-recent", proj: "b", model: "claude-opus", out: 5, fresh: 1, cached: 0, at: recentMtime }],
    ]),
    titles: new Map(),
    live: { sid: "s-recent", at: recentMtime, state: "wait", lastText: "keep recent" },
    rounds: { seen: new Set([1]), list: [{ n: 1, said: "recent q" }] },
  });
  u.meta.set("s-old", {
    sid: "s-old", agent: "claude", lastAt: oldMetaAt, out: 40, fresh: 12, cached: 4, calls: 4,
    turns: 3, rounds: [{ n: 1, said: "q1" }, { n: 2, said: "q2" }, { n: 3, said: "q3" }],
  });
  u.meta.set("s-recent", {
    sid: "s-recent", agent: "claude", lastAt: recentMtime,
    rounds: [{ n: 1, said: "recent q" }],
  });

  const before = u.summary(dayKey);
  const stats = compactSettledUsage(u, { now });
  assert.equal(stats.changed, true);
  assert.equal(stats.compactedFiles, 2);
  assert.equal(stats.trimmedMetaRounds, 1);

  const oldFc = u.files.get("/logs/old.jsonl");
  assert.equal(oldFc.compacted, true);
  assert.equal(oldFc.rounds, null);
  assert.equal(oldFc.roundsBySid, null);
  assert.equal(oldFc.tasks, null);
  assert.equal(Object.hasOwn(oldFc.live, "lastText"), false);
  assert.equal(oldFc.msgs.has(sharedDupId), true, "cross-file duplicate msg id is preserved verbatim");
  assert.equal(oldFc.msgs.size, 3, "m1+m2 merged into 1 sonnet bucket, m3 in opus bucket, dup kept");

  const twoDayFc = u.files.get("/logs/two-day.jsonl");
  assert.equal(twoDayFc.compacted, true, "2-day-old file compacts under 24h threshold");
  assert.equal(twoDayFc.tasks, null);
  assert.deepEqual(u.meta.get("s-2d").rounds, [{ n: 1, said: "2d round preserved on meta" }], "recent (<14d) meta retains rounds copied before clearing fc.rounds");

  const recentFc = u.files.get("/logs/recent.jsonl");
  assert.equal(Boolean(recentFc.compacted), false);
  assert.equal(recentFc.rounds.list.length, 1);
  assert.equal(recentFc.live.lastText, "keep recent");

  const oldMeta = u.meta.get("s-old");
  assert.equal(oldMeta.turns, 3, "turns preserves max round count");
  assert.equal(Object.hasOwn(oldMeta, "rounds"), false);
  assert.equal(u.meta.get("s-recent").rounds.length, 1, "<14d meta.rounds stays intact");

  const after = u.summary(dayKey);
  assert.deepEqual(after, before, "summarizeDay is bit-for-bit identical after compaction");

  // 3) Re-reading a compacted JSONL or zstd file when it grows on disk resets cleanly from byte 0 without negative meta counts
  const dir2 = fs.mkdtempSync(path.join(os.tmpdir(), "ad-compact-reread-"));
  try {
    const liveNow = Date.now();
    const recentTs = liveNow - 120_000;
    const staleMtime = liveNow - 10 * 86400000;
    const jsonlFile = path.join(dir2, "session-grow.jsonl");
    const l1 = JSON.stringify({
      type: "assistant",
      sessionId: "s-grow",
      timestamp: new Date(recentTs).toISOString(),
      message: { id: "msg-1", model: "claude-sonnet", usage: { output_tokens: 10, input_tokens: 4, cache_read_input_tokens: 2 } },
    }) + "\n";
    const l2 = JSON.stringify({
      type: "assistant",
      sessionId: "s-grow",
      timestamp: new Date(recentTs + 10_000).toISOString(),
      message: { id: "msg-2", model: "claude-sonnet", usage: { output_tokens: 20, input_tokens: 6, cache_read_input_tokens: 3 } },
    }) + "\n";
    fs.writeFileSync(jsonlFile, l1 + l2, "utf8");
    const uRead = new AgentUsage({ settings: { agents: {}, primaryAgents: [] } });
    const st1 = fs.statSync(jsonlFile);
    await uRead.readJsonl(jsonlFile, "claude", st1, new Set());
    assert.equal(uRead.meta.get("s-grow").calls, 2);
    assert.equal(uRead.meta.get("s-grow").out, 30);

    // Force age >7d and compact
    const growFc = uRead.files.get(jsonlFile);
    growFc.mtime = staleMtime;
    compactSettledUsage(uRead, { now: liveNow });
    assert.equal(growFc.compacted, true);
    assert.equal(growFc.msgs.size, 1);

    // Append line 3 on disk -> must reset compacted flag and re-parse all 3 cleanly
    const l3 = JSON.stringify({
      type: "assistant",
      sessionId: "s-grow",
      timestamp: new Date(recentTs + 20_000).toISOString(),
      message: { id: "msg-3", model: "claude-sonnet", usage: { output_tokens: 5, input_tokens: 2, cache_read_input_tokens: 1 } },
    }) + "\n";
    fs.writeFileSync(jsonlFile, l1 + l2 + l3, "utf8");
    const st2 = fs.statSync(jsonlFile);
    await uRead.readJsonl(jsonlFile, "claude", st2, new Set());
    assert.equal(uRead.files.get(jsonlFile).compacted, false);
    assert.equal(uRead.meta.get("s-grow").out, 35);
    assert.equal(uRead.meta.get("s-grow").calls, 3);

    // Zstd file growth after compaction also resets cleanly from byte 0
    const zstFile = path.join(dir2, "dsh-grow.jsonl.zst");
    const z0 = JSON.stringify({ type: "session", id: "s-z", cwd: "/proj/z", seq: 0, time: recentTs }) + "\n";
    const z1 = JSON.stringify({
      type: "assistant/message",
      seq: 1,
      time: recentTs + 10_000,
      data: { message: { id: "zm-1", content: [{ type: "text", text: "hi" }] }, usage: { outputTokens: 12, inputTokens: 4 } },
    }) + "\n";
    fs.writeFileSync(zstFile, zlib.zstdCompressSync(Buffer.from(z0 + z1, "utf8")));
    const zSt1 = fs.statSync(zstFile);
    await uRead.readZstdJsonl(zstFile, "dsh", zSt1, new Set());
    const zFc = uRead.files.get(zstFile);
    zFc.mtime = staleMtime;
    compactSettledUsage(uRead, { now: liveNow });
    assert.equal(zFc.compacted, true);

    const z2 = JSON.stringify({
      type: "assistant/message",
      seq: 2,
      time: recentTs + 20_000,
      data: { message: { id: "zm-2", content: [{ type: "text", text: "more" }] }, usage: { outputTokens: 8, inputTokens: 2 } },
    }) + "\n";
    fs.writeFileSync(zstFile, zlib.zstdCompressSync(Buffer.from(z0 + z1 + z2, "utf8")));
    await uRead.readZstdJsonl(zstFile, "dsh", fs.statSync(zstFile), new Set());
    assert.equal(uRead.files.get(zstFile).compacted, false);
    assert.equal(uRead.files.get(zstFile).msgs.size, 2);
    assert.equal(uRead.meta.get("s-z").out, 20);
    assert.equal(uRead.meta.get("s-z").calls, 2);
  } finally {
    fs.rmSync(dir2, { recursive: true, force: true });
  }

  // 4) UsageStore incremental _dayJson cache invalidates safely on direct replacement and ignores in-place test fixtures
  const store = new UsageStore({}, { dayCutoff: 0 });
  const histKey = "2020_01_01";
  const storeFile = path.join(os.tmpdir(), `ad-ustore-${Date.now()}.json`);
  try {
    fs.writeFileSync(storeFile, JSON.stringify({ version: 1, summary: 5, days: { [histKey]: { out: 10, wall: 2 } }, imported: {} }));
    await store.load(storeFile);
    assert.equal(JSON.parse(store.snapshotJSON()).days[histKey].out, 10);
    store.days[histKey] = { out: 99, wall: 5 };
    assert.equal(JSON.parse(store.snapshotJSON()).days[histKey].out, 99, "direct object replacement invalidates _dayJson cache");
  } finally {
    fs.rmSync(storeFile, { force: true });
  }

  // 5) packFile / unpackFile round-trips pendingServerRestart (psr) only when truthy
  const packedPsr = packFile({
    path: "/logs/psr.jsonl", agent: "antigravity", size: 1, offset: 1, mtime: 1,
    id: "p1", sid: "s-p1", cwd: "", app: "antigravity", model: "",
    days: new Map(), titles: new Map(), msgs: new Map(), live: null,
    pendingServerRestart: true,
  });
  assert.equal(packedPsr.psr, 1);
  assert.equal(unpackFile(packedPsr).pendingServerRestart, true);
  const packedNoPsr = packFile({
    path: "/logs/nopsr.jsonl", agent: "antigravity", size: 1, offset: 1, mtime: 1,
    id: "p2", sid: "s-p2", cwd: "", app: "antigravity", model: "",
    days: new Map(), titles: new Map(), msgs: new Map(), live: null,
  });
  assert.equal(Object.hasOwn(packedNoPsr, "psr"), false);
  assert.equal(unpackFile(packedNoPsr).pendingServerRestart, false);
});

const codexLine = (type, payload) => JSON.stringify({ timestamp: new Date().toISOString(), type, payload }) + "\n";
const codexHead = (id, parent = "") => codexLine("session_meta", { id, cwd: "/work/" + id, parent_thread_id: parent });
const codexEvent = (text) => codexLine("response_item", { type: "message", role: "user", content: [{ type: "input_text", text }] });
const codexUsage = () => new AgentUsage({ cfg: { dayCutoff: 0 }, settings: { agents: { codex: true }, primaryAgents: ["codex"] } });

for (const compressed of [false, true]) test("Codex header belongs to one log generation " + (compressed ? "zstd" : "plain"), async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-generation-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "rollout.jsonl" + (compressed ? ".zst" : ""));
  const cache = path.join(dir, "cache.gz");
  let u = codexUsage();
  const read = async (data, append = false) => {
    fs.writeFileSync(file, compressed ? zlib.zstdCompressSync(Buffer.from(data)) : data, { flag: append ? "a" : "w" });
    await u[compressed ? "readZstdJsonl" : "readJsonl"](file, "codex", fs.statSync(file), new Set());
    return u.files.get(file);
  };
  await read(codexHead("child", "parent") + codexEvent("first"));
  await u.saveCache(cache);
  u = codexUsage();
  assert.ok(await u.loadCache(cache));
  const child = await read(codexHead("parent") + codexEvent("second"), true);
  assert.equal(child.live.sid, "child");
  assert.equal(child.cwd, "/work/child");
  assert.equal(u.isSubagentSession("parent"), false);
  const next = await read(codexHead("new") + codexEvent("replacement"));
  assert.equal(next.live.sid, "new");
  assert.equal(next.cwd, "/work/new");
  assert.equal(next.parentSid, "");
  assert.equal(u.isSubagentSession("new"), false);
  assert.equal(u.meta.has("child"), false, "replaced session must leave the sidebar index");
  assert.equal(u.subagentSids.has("child"), false);
  await u.saveCache(cache);
  u = codexUsage();
  assert.ok(await u.loadCache(cache));
  assert.deepEqual([...u.meta.keys()], ["new"]);
});

test("Codex first explicit ID wins over a subagents path hint", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-subpath-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const parent = "11111111-2222-3333-4444-555555555555";
  const file = path.join(dir, parent, "subagents", "agent-child.jsonl");
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, codexHead("child", parent) + codexHead(parent) + codexEvent("hello"));
  const u = codexUsage();
  await u.readJsonl(file, "codex", fs.statSync(file), new Set());
  assert.equal(u.files.get(file).live.sid, "child");
  assert.equal(u.files.get(file).cwd, "/work/child");
  assert.equal(u.parentSidOf("child"), parent);
  assert.equal(u.isSubagentSession(parent), false);
});

test("普通缓存缺源只暂停最后一份有效 Codex 日志消失的会话，缩小扫描范围不误判", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-missing-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = path.join(dir, "cache.gz");
  const seed = codexUsage();
  const files = ["a", "b"].map(name => path.join(dir, name + ".jsonl"));
  for (const file of files) {
    fs.writeFileSync(file, codexHead("shared") + codexEvent(path.basename(file)));
    await seed.readJsonl(file, "codex", fs.statSync(file), new Set());
  }
  await seed.saveCache(cache);
  fs.unlinkSync(files[0]);
  const other = codexUsage();
  assert.ok(await other.loadCache(cache));
  other.roots = () => [[dir, "codex"]];
  await other.scan({ agent: "codex", strictSince: true, since: Date.now() + 60000 });
  assert.equal(other.pendingReplaySids.has("shared"), false);
  assert.ok(other.meta.has("shared"));
  fs.unlinkSync(files[1]);
  const missing = codexUsage();
  assert.ok(await missing.loadCache(cache));
  assert.ok(missing.pendingReplaySids.has("shared"));
  assert.equal(missing.meta.has("shared"), false);
  fs.writeFileSync(files[0], codexHead("shared") + codexEvent("a.jsonl"));
  missing.roots = () => [[dir, "codex"]];
  await missing.scan({ agent: "codex" });
  assert.equal(missing.pendingReplaySids.has("shared"), false);
  assert.ok(missing.meta.has("shared"));
});

test("Codex cache upgrade retains missing usage until the source returns exactly once", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-upgrade-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = path.join(dir, "cache.gz");
  const file = id => path.join(dir, id + ".jsonl");
  const before = codexUsage();
  for (const id of ["one", "two"]) {
    fs.writeFileSync(file(id), codexHead(id) + codexEvent("prompt " + id));
    await before.readJsonl(file(id), "codex", fs.statSync(file(id)), new Set());
  }
  const [day] = before.files.get(file("one")).days.keys();
  await before.saveCache(cache);
  const old = JSON.parse(zlib.gunzipSync(fs.readFileSync(cache)));
  old.v = 45;
  old.meta.find(([id]) => id === "one")[1].isSubagent = true;
  fs.writeFileSync(cache, zlib.gzipSync(JSON.stringify(old)));
  const moved = path.join(dir, "hidden");
  fs.renameSync(file("two"), moved);
  for (const restored of [false, true]) {
    const u = codexUsage();
    assert.ok(await u.loadCache(cache));
    if (restored) fs.renameSync(moved, file("two"));
    u.roots = () => [[dir, "codex"]];
    await u.scan({ agent: "codex" });
    assert.equal(u.summary(day).prompts, 2);
    assert.equal(u.isSubagentSession("one"), false);
    assert.ok(u.meta.get("one"));
    assert.equal(u.pendingReplaySids.has("two"), !restored);
    assert.equal(u.meta.has("two"), restored);
    await u.saveCache(cache);
  }
});

test("rejected Codex replay rolls back partial metadata and accepts retry without double-counting tokens", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-replay-rollback-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cache = path.join(dir, "cache.gz");
  const target = path.join(dir, "two.jsonl");
  const tokLine = (out) => codexLine("event_msg", {
    type: "token_count",
    info: { total_token_usage: { input_tokens: 5, cached_input_tokens: 0, output_tokens: out } },
  });
  const seed = codexUsage();
  fs.writeFileSync(target, codexHead("two") + codexEvent("initial") + tokLine(10));
  await seed.readJsonl(target, "codex", fs.statSync(target), new Set());
  await seed.saveCache(cache);
  const old = JSON.parse(zlib.gunzipSync(fs.readFileSync(cache)));
  old.v = 45;
  fs.writeFileSync(cache, zlib.gzipSync(JSON.stringify(old)));

  // Headerless partial file with a JSON null line must stay pending and contribute zero meta tokens
  fs.writeFileSync(target, codexEvent("no header yet") + tokLine(10) + "null\n");
  const u = codexUsage();
  assert.ok(await u.loadCache(cache));
  u.roots = () => [[dir, "codex"]];
  await u.scan({ agent: "codex" });
  assert.equal(u.pendingReplaySids.has("two"), true);
  assert.equal(u.meta.has("two"), false);

  // Restoring valid header + tokens must count tokens once (10, not 20)
  fs.writeFileSync(target, codexHead("two") + codexEvent("restored") + tokLine(10));
  await u.scan({ agent: "codex" });
  assert.equal(u.pendingReplaySids.has("two"), false);
  assert.equal(u.meta.get("two")?.out, 10);
});

test("cold non-forced scan worker without SQLite preserves pending replay protection", async t => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cold-worker-"));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const codexDir = path.join(home, ".codex", "sessions");
  fs.mkdirSync(codexDir, { recursive: true });
  const target = path.join(codexDir, "rollout-pending.jsonl");
  const cache = path.join(home, "cache.gz");

  const seed = codexUsage();
  fs.writeFileSync(target, codexHead("pend-1") + codexEvent("before upgrade"));
  await seed.readJsonl(target, "codex", fs.statSync(target), new Set());
  await seed.saveCache(cache);
  const old = JSON.parse(zlib.gunzipSync(fs.readFileSync(cache)));
  old.v = 45;
  fs.writeFileSync(cache, zlib.gzipSync(JSON.stringify(old)));

  fs.writeFileSync(target, codexEvent("headerless dialogue"));
  const main = codexUsage();
  assert.ok(await main.loadCache(cache));
  assert.equal(main.pendingReplaySids.has("pend-1"), true);

  const worker = new Worker(new URL("../src/tracking/scan-worker.js", import.meta.url), {
    env: { ...process.env, HOME: home, USERPROFILE: home, CODEX_HOME: path.join(home, ".codex") },
  });
  t.after(() => worker.terminate());
  const res = await new Promise((resolve, reject) => {
    worker.once("error", reject);
    worker.on("message", (m) => { if (m?.id === 1 && !m.progress) resolve(m); });
    worker.postMessage({
      id: 1,
      type: "scan",
      payload: {
        cfg: { dayCutoff: 0 },
        settings: { agents: { codex: true }, primaryAgents: ["codex"] },
        historyAgents: ["codex"],
        scanOpts: { since: 0, agent: "codex", force: false },
        dbPath: "",
        pendingFiles: [...main.files].filter(([, f]) => f?.pendingReplay),
      },
    });
  });
  assert.equal(res.ok, true);
  applyScanDelta(main, res.delta);
  assert.equal(main.pendingReplaySids.has("pend-1"), true);
  assert.equal(main.meta.has("pend-1"), false);
});

test("Codex replacement preserves an ID owned by a second rollout until the last owner changes", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-shared-rollout-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const u = codexUsage();
  const read = async (file, id) => {
    const p = path.join(dir, file);
    fs.writeFileSync(p, codexHead(id) + codexEvent(id === "shared" ? "a long original prompt" : "new"));
    await u.readJsonl(p, "codex", fs.statSync(p), new Set());
  };
  await read("a", "shared");
  await read("b", "shared");
  await read("a", "one");
  assert.ok(u.meta.has("shared"));
  await read("b", "two");
  assert.deepEqual([...u.meta.keys()].sort(), ["one", "two"]);
});

test("a cold worker replacing a rollout evicts the previous main-thread identity without seeded stamps", () => {
  const main = codexUsage();
  const old = main.ensureFile("same", "codex");
  main.ingestCodex(codexHead("old"), old, new Set());
  main.ingestCodex(codexEvent("old message"), old, new Set());
  const worker = codexUsage();
  const next = worker.ensureFile("same", "codex");
  worker.ingestCodex(codexHead("new"), next, new Set());
  worker.ingestCodex(codexEvent("new message"), next, new Set());
  applyScanDelta(main, { upsertedFiles: [packFile(next)], upsertedMeta: [...worker.meta] });
  assert.deepEqual([...main.meta.keys()], ["new"]);
});

test("partitioned gzip copies legacy counters and never overwrites the old writer", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-gzip-upgrade-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const old = path.join(dir, "usage-cache.json.gz");
  const seed = codexUsage();
  const fc = seed.ensureFile("rollout", "codex");
  seed.ingestCodex(codexHead("one"), fc, new Set());
  seed.ingestCodex(codexEvent("first"), fc, new Set());
  const legacy = { ...JSON.parse(seed.cacheJSON()), v: 44 };
  fs.writeFileSync(old, zlib.gzipSync(JSON.stringify(legacy)));
  const u = codexUsage();
  const scoped = usageCachePath(u, dir);
  assert.ok(await u.loadCache(scoped));
  assert.ok(u.pendingReplaySids.has("one"));
  assert.equal(u.summary([...fc.days.keys()][0]).prompts, 1);
  u.saveCacheSync(scoped);
  assert.equal(JSON.parse(zlib.gunzipSync(fs.readFileSync(old))).v, 44);
  fs.writeFileSync(old, "old writer changed");
  assert.ok(await codexUsage().loadCache(scoped));
  u.settings.agentHistory = { codex: 30 };
  assert.notEqual(usageCachePath(u, dir), scoped);
});

test("Codex detects a larger replacement, an equal-size rewrite and truncate-then-write", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-size-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const u = codexUsage();
  const file = path.join(dir, "rollout.jsonl");
  const write = async text => {
    fs.writeFileSync(file, text);
    await u.readJsonl(file, "codex", fs.statSync(file), new Set());
  };
  await write(codexHead("one") + codexEvent("short"));
  await write(codexHead("two") + codexEvent("longer data"));
  assert.deepEqual([...u.meta.keys()], ["two"]);
  await write(codexHead("new") + codexEvent("longer data"));
  assert.deepEqual([...u.meta.keys()], ["new"]);
  await write("");
  await write(codexHead("last") + codexEvent("after truncation"));
  assert.deepEqual([...u.meta.keys()], ["last"]);
});

test("Claude 子代理元数据、状态、Token、交接、通知与侧问解析一致", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-claude-sub-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const parentSid = "11111111-2222-4333-8444-555555555555";
  const subDir = path.join(dir, parentSid, "subagents");
  fs.mkdirSync(subDir, { recursive: true });
  const subFile = path.join(subDir, "agent-sub1.jsonl");
  const metaFile = path.join(subDir, "agent-sub1.meta.json");
  fs.writeFileSync(metaFile, JSON.stringify({
    description: "分析架构",
    agentType: "Explore",
    requestShape: "background",
  }));
  const t0 = Date.parse("2026-12-20T01:00:00.000Z");
  const iso = (offsetMs) => new Date(t0 + offsetMs).toISOString();
  const lines = [
    { type: "assistant", isSidechain: false, timestamp: iso(0), message: { id: "ignored", content: [{ type: "text", text: "ignore" }] } },
    { type: "user", isSidechain: true, uuid: "u-btw", timestamp: iso(1000), message: { content: "/btw 怎么拆分" } },
    {
      type: "assistant", isSidechain: true, uuid: "a-1", parentUuid: "u-btw", timestamp: iso(2000),
      message: {
        id: "m1",
        content: [
          { type: "tool_use", name: "Read", input: { file_path: "/work/src/tracking/readers.js" } },
          { type: "text", text: "按职责拆分即可" },
        ],
        usage: { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 3 },
      },
    },
    {
      type: "assistant", isSidechain: true, uuid: "a-2", timestamp: iso(3000),
      message: {
        id: "m2",
        stop_reason: "end_turn",
        content: [
          { type: "tool_use", name: "SubagentHandback", input: { report: "完成报告" } },
        ],
        usage: { input_tokens: 20, output_tokens: 7, cache_creation_input_tokens: 0 },
      },
    },
  ];
  fs.writeFileSync(subFile, lines.map((l) => JSON.stringify(l)).join("\n") + "\n");

  const u = new AgentUsage({ dayCutoff: 0 }, {});
  await u.readJsonl(subFile, "claude", fs.statSync(subFile), new Set());
  const fc = u.files.get(subFile);
  await u.readSubMeta(subFile, fc);

  const subs = u.subsOf(parentSid);
  assert.equal(subs.length, 1);
  assert.equal(subs[0].id, "sub1");
  assert.equal(subs[0].desc, "分析架构");
  assert.equal(subs[0].type, "Explore");
  assert.equal(subs[0].bg, true);
  assert.equal(subs[0].state, "done");
  assert.equal(subs[0].handed, true);
  assert.equal(subs[0].last, "完成报告");
  assert.ok(subs[0].step, "step should be populated from Read tool_use");
  assert.equal(subs[0].tok.get("m1"), 18);
  assert.equal(subs[0].tok.get("m2"), 27);
  assert.ok(fc.sideBtw?.some((b) => b.parentSid === parentSid && b.said?.includes("按职责拆分即可")));

  const t2 = t0 + 10000;
  const t1 = t0 + 5000;
  u.subNotice(parentSid, '<task-notification><task-id>sub2</task-id><status>failed</status><summary>Agent "核对日志"</summary></task-notification>', t2);
  u.subNotice(parentSid, '<task-notification><task-id>sub2</task-id><status>completed</status><summary>Agent "旧通知"</summary></task-notification>', t1);
  const sub2 = u.subsOf(parentSid).find((r) => r.id === "sub2");
  assert.ok(sub2);
  assert.equal(sub2.desc, "核对日志");
  assert.equal(sub2.state, "fail");
  assert.equal(sub2.endAt, t2);
});

test("Claude fork metadata and harness delegation survive desktop refresh, cache upgrade and append", async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-fork-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "child.jsonl");
  const cache = usageCachePath(new AgentUsage(), dir);
  const row = { type: "user", sessionId: "child", isSidechain: false, timestamp: new Date().toISOString(),
    entrypoint: "opencode", promptSource: "sdk", message: { content: "继续" } };
  const derived = { type: "derived-from", v: 1, sessionId: "child",
    sessions: [null, { type: "claude_code_session", id: "root", via: "fork" }] };
  fs.writeFileSync(file, JSON.stringify(derived) + "\n" + JSON.stringify(row) + "\n");
  let u = new AgentUsage();
  const read = () => u.readJsonl(file, "claude", fs.statSync(file), new Set());
  await read();
  const old = JSON.parse(u.cacheJSON());
  old.v = 48;
  delete old.meta[0][1].continuationOf;
  fs.writeFileSync(usageCachePath(u, dir, old.v), zlib.gzipSync(JSON.stringify(old)));
  u = new AgentUsage();
  assert.ok(await u.loadCache(cache));
  await read();
  assert.equal(u.meta.get("child").continuationOf, "root");
  await u.saveCache(cache);
  u = new AgentUsage();
  assert.ok(await u.loadCache(cache));
  fs.appendFileSync(file, JSON.stringify({ ...row, type: "assistant", message: { id: "m", usage: { output_tokens: 5 } } }) + "\n");
  await read();
  u.applyClaudeDesktop();
  assert.equal(u.meta.get("child").continuationOf, "root");
  assert.equal(u.meta.get("child").out, 5);
  assert.equal(u.isSubagentSession("child"), false);

  const intro = "The user does not interact with this session. Your parent agent started it to inspect files.";
  const add = (sessionId, patch, agent = "claude") => u.ingestJsonl(JSON.stringify({ ...row, sessionId, ...patch }),
    u.ensureFile(sessionId + ".jsonl", agent), new Set());
  add("fork", { forkedFrom: { sessionId: "child", messageUuid: "u-1" } });
  assert.equal(u.meta.get("fork").continuationOf, "child");
  add("fork", { ...derived, sessionId: "fork" });
  add("fork", { forkedFrom: { sessionId: "child" } });
  assert.equal(u.meta.get("fork").continuationOf, "root");
  add("delegate", { message: { content: [{ type: "text", text: intro }] } });
  add("ordinary", { message: { content: "<conversation-checkpoint>text" } });
  add("ordinary", { message: { content: intro }, timestamp: new Date(Date.now() + 3000).toISOString() });
  add("ordinary", { ...derived, sessionId: "ordinary", sessions: [{ type: "claude_code_session", via: "copy", id: "other" }] });
  add("self", { forkedFrom: { sessionId: "self" } });
  add("qoder", { forkedFrom: { sessionId: "root" } }, "qoder");
  add("side", { isSidechain: true, forkedFrom: { sessionId: "root" } });
  u.applyClaudeDesktop();
  assert.equal(u.isSubagentSession("delegate"), true);
  for (const sid of ["ordinary", "self", "qoder", "side"]) {
    assert.equal(u.isSubagentSession(sid), false);
    assert.equal(u.meta.get(sid)?.continuationOf, undefined);
  }
});

test("小日志限量并读，忽略过期文件，按发现顺序解析并保留半行", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-prefetch-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const files = Array.from({ length: 36 }, (_, i) => path.join(root, i + ".jsonl"));
  const u = new AgentUsage({ settings: { primaryAgents: ["claude"], agentHistory: { claude: -1 } } });
  u.roots = () => [[root, "claude"]];
  u.walk = async () => files;
  const now = Date.now();
  const row = i => JSON.stringify({ type: "user", sessionId: String(i), timestamp: new Date(now).toISOString(),
    uuid: "u" + i, message: { content: "检查 " + i } });
  for (const [i, file] of files.entries()) if (i !== 7) fs.writeFileSync(file, row(i) + "\n");
  fs.utimesSync(files[4], 1, 1);
  fs.appendFileSync(files[2], row(2).slice(0, 20));
  const open = fs.open;
  let active = 0, peak = 0;
  const opened = [];
  t.mock.method(fs, "open", (file, flags, callback) => {
    if (!files.includes(file)) return open(file, flags, callback);
    opened.push(file);
    peak = Math.max(peak, ++active);
    open(file, flags, (...args) => {
      active--;
      if (file === files[0]) setImmediate(callback, ...args);
      else callback(...args);
    });
  });
  const original = fs.promises.open;
  t.mock.method(fs.promises, "open", async (file, ...args) => {
    if (files.includes(file)) opened.push(file);
    return original(file, ...args);
  });
  const stat = fs.stat;
  t.mock.method(fs, "stat", (file, ...args) => stat(file === files[7] ? files[6] : file, ...args));
  await u.scan({ agent: "claude", since: now - 60000, strictSince: true, skipRemoteSync: true });
  assert.ok(peak > 1 && peak <= 16, "peak opens " + peak);
  assert.ok(!opened.includes(files[4]));
  assert.equal(opened.length, files.length - 1);
  assert.deepEqual([...u.meta.keys()], files.map((_, i) => String(i)).filter(i => !["4", "7"].includes(i)));
  assert.deepEqual(u.errors.map(e => e.path), [files[7]]);
  assert.equal(u.files.get(files[2]).offset, Buffer.byteLength(row(2) + "\n"));
});

test("旁聊检测与扫描并行，结果在桌面信息就绪后应用，过期结果须重查", async t => {
  if (process.platform === "win32") return t.skip("Windows 无 ps 旁聊检测");
  const usage = new AgentUsage({ settings: { primaryAgents: ["claude"] } });
  usage.roots = () => [];
  for (const key of ["readCodexTitles", "readCodexArchived", "readCursorMeta", "readBatchSessionDrivers",
    "readDesktopDatabases", "readAntigravityWorkspaces"]) usage[key] = async () => {};
  let now = 100000;
  t.mock.method(Date, "now", () => now);
  const seen = [];
  let probes = 0;
  usage.readClaudeSideChats = async () => {
    seen.push("probe");
    return new Map([["sid", [{ pid: ++probes, since: now }]]]);
  };
  usage.readClaudeDesktop = async () => {
    seen.push("desktop");
    assert.equal(usage.sideChats.size, 0);
    now += 10001;
  };
  usage.applyClaudeDesktop = () => seen.push(usage.sideChats.get("sid")?.[0].pid);
  const scan = () => usage.scan({ agent: "claude", skipRemoteSync: true });
  await scan();
  assert.deepEqual(seen, ["probe", "desktop", "probe", 2]);
  usage.readClaudeDesktop = async () => {};
  await scan();
  assert.equal(probes, 2);
  assert.equal(usage.sideChats.get("sid")[0].pid, 2);
  now += 10001;
  usage.readClaudeDesktop = async () => { usage.settings.claudeDesktop = false; };
  await scan();
  assert.equal(probes, 3);
  assert.equal(usage.sideChats.size, 0);
});

test("批量汇总与逐日一致，跨日标题、同目录单独指派和下一轮变动互不串用", () => {
  const u = new AgentUsage();
  const keys = new Set(["2026_12_30", "2026_12_31"]);
  const root = path.join(os.tmpdir(), "ad-summary");
  const [a, b] = [...keys];
  for (const [sid, key] of [["original", a], ["fork", b], ["another", b]]) {
    const fc = u.ensureFile(path.join(root, sid + ".jsonl"), "claude");
    const d = u.dayFor(fc, key);
    d.sess.set(sid, { cwd: root, proj: "ad-summary", ts: [12, 16], agent: "claude", text: sid });
    fc.msgs.set(sid, { key, sid, out: 12, fresh: 2, cached: 1 });
    if (sid === "another") fc.titles.set("original", "跨天标题");
    u.meta.set(sid, { sid, ...(sid === "fork" && { continuationOf: "original",
      assignedProject: { name: "手动归属", root: path.join(root, "custom") } }) });
  }
  u.clientTitles.add("original");
  const store = new UsageStore({});
  store.queueSave = () => {};
  store.rebuild(u);
  assert.equal(store.days[a].list[0].title, "跨天标题");
  assert.equal(store.days[b].proj["手动归属"].out, 12);
  for (const key of keys) assert.deepEqual(store.days[key], u.summary(key));
  delete u.meta.get("fork").assignedProject;
  assert.ok(store.merge(keys, u));
  for (const key of keys) assert.deepEqual(store.days[key], u.summary(key));
  assert.equal(store.days[b].out, 24);
});

test("扫描日历与逐行日期、分钟一致，包括跨年、夏令时、非整数切日和倒序日志", () => {
  let previous;
  for (const dayCutoff of [0, 4.5, 8]) for (const format of ["YYYY_MM_DD", "YYYY-MM-DD"]) {
    const cfg = { dayCutoff, format };
    for (const base of [Date.UTC(2026, 2, 8), Date.UTC(2026, 10, 1), Date.UTC(2027, 0, 1)]) {
      for (let step = 120; step >= -120; step--) {
        const ms = base + step * 900000 + 30000;
        previous = sessionDay(ms, cfg, previous);
        assert.equal(previous.key, dayKey(ms, cfg));
        assert.equal(dayMinute(ms, cfg, previous.start), dayMinute(ms, cfg));
      }
    }
  }
});
