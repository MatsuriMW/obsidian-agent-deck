import assert from "node:assert/strict";
import test from "node:test";
import { register } from "node:module";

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

const { DEFAULTS, deepMerge, dayKey, dayMinute, fmtClock, pad } = await import("../src/constants.js");
const { AgentUsage } = await import("../src/tracking/readers.js");
const { ingestAntigravityLine } = await import("../src/tracking/agent-ingestors.js");
const { packFile, unpackFile } = await import("../src/tracking/usage-cache.js");
const J = await import("../src/journal/index.js");
const { AutoLog } = await import("../src/journal/autolog.js");
const { JournalSync } = await import("../src/journal/sync.js");
const { dayKeyDiff, shiftDayKey, mergeOriginDaySession } = await import("../src/journal/session-state.js");

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];
const randInt = (rng, min, max) => min + Math.floor(rng() * (max - min + 1));

function snapshotFcAndMeta(usage, fc, sid) {
  const meta = usage.meta.get(sid);
  return {
    days: [...fc.days.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([k, d]) => [
      k,
      {
        prompts: d.prompts,
        sess: [...d.sess.entries()].map(([sKey, s]) => [sKey, { ...s, ts: [...s.ts] }]),
      },
    ]),
    msgs: [...fc.msgs.entries()].sort(([a], [b]) => a.localeCompare(b)),
    live: fc.live ? { ...fc.live } : null,
    pendingServerRestart: Boolean(fc.pendingServerRestart),
    metaLastAt: meta?.lastAt || 0,
    metaState: meta?.state || "",
    metaLastText: meta?.lastText || "",
    rounds: (meta?.rounds || []).map((r) => ({ ...r })),
  };
}

function makeAgyUsage(sid, floorMs = 0) {
  const usage = new AgentUsage({
    settings: {
      agents: { antigravity: true },
      primaryAgents: ["antigravity"],
      agentHistory: { antigravity: -1 },
      dayCutoff: 0,
    },
  });
  if (floorMs > 0) usage.historyFloor = () => floorMs;
  const fc = {
    path: `/brain/${sid}/transcript.jsonl`,
    agent: "antigravity",
    sid,
    id: sid,
    cwd: "",
    app: "antigravity",
    days: new Map(),
    msgs: new Map(),
    titles: new Map(),
    live: null,
  };
  usage.files.set(fc.path, fc);
  return { usage, fc, ctx: { usage, inferWorkspaceRoot: () => "", projectName: () => "" } };
}

function genAgyStream(rng, sid, baseMs) {
  const len = randInt(rng, 4, 16);
  const events = [];
  let t = baseMs;
  for (let i = 0; i < len; i++) {
    t += randInt(rng, 1000, 4 * 3600e3);
    const created_at = new Date(t).toISOString();
    const kind = rng();
    if (kind < 0.25) {
      events.push({ type: "USER_INPUT", step_index: i, created_at, content: `prompt ${i}` });
    } else if (kind < 0.55) {
      const nTools = rng() < 0.45 ? randInt(rng, 1, 2) : 0;
      const tool_calls = Array.from({ length: nTools }, (_, k) => ({
        name: "read_file",
        args: { Path: `/tmp/f${k}.js` },
      }));
      const status = tool_calls.length ? "DONE" : pick(rng, ["DONE", "DONE", "DONE", "ERROR", "RUNNING", "CANCELED"]);
      events.push({
        type: "PLANNER_RESPONSE",
        step_index: i,
        created_at,
        status,
        tool_calls,
        content: tool_calls.length ? "" : `reply ${i}`,
        output_tokens: 10 + i,
        input_tokens: 100 + i,
      });
    } else if (kind < 0.85) {
      const isRestart = rng() < 0.7;
      const content = isRestart
        ? (rng() < 0.5
          ? `[Message] timestamp=${created_at} sender=system content=[Notice] All your background tasks have been stopped due to server restart.`
          : `[Message] timestamp=${created_at} sender=system content=[Notice] All your subagents and background tasks have been stopped due to server restart.`)
        : `[Message] timestamp=${created_at} sender=system content=Task ${i} finished with result`;
      events.push({ type: "SYSTEM_MESSAGE", step_index: i, created_at, content });
    } else {
      events.push({ type: "GENERIC", step_index: i, created_at, content: "step output" });
    }
  }
  return events;
}

test("P1: Antigravity server-restart state machine invariants (non-interference, cache homomorphism, completeness, history-floor invariance)", () => {
  const rng = mulberry32(0xa9170001);
  const baseDay = new Date(2026, 11, 14, 0, 0, 0, 0).getTime();

  // Fixed adversarial CE-1 stream: stale USER_INPUT -> stale SYSTEM_MESSAGE(restart) -> fresh 0-tool PLANNER_RESPONSE
  const ce1Sid = "ce111111-1111-4111-8111-111111111111";
  const floorDay = new Date(2026, 11, 15, 0, 0, 0, 0).getTime();
  const ce1Events = [
    { type: "USER_INPUT", step_index: 0, created_at: new Date(floorDay - 300e3).toISOString(), content: "old prompt" },
    { type: "PLANNER_RESPONSE", step_index: 1, created_at: new Date(floorDay - 200e3).toISOString(), status: "DONE", content: "old reply", output_tokens: 50, input_tokens: 200 },
    {
      type: "SYSTEM_MESSAGE",
      step_index: 2,
      created_at: new Date(floorDay - 60e3).toISOString(),
      content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart.",
    },
    {
      type: "PLANNER_RESPONSE",
      step_index: 3,
      created_at: new Date(floorDay + 300e3).toISOString(),
      status: "DONE",
      tool_calls: [],
      content: "no tasks to resume",
      output_tokens: 99,
      input_tokens: 999,
    },
  ];
  {
    const noFloor = makeAgyUsage(ce1Sid, 0);
    const withFloor = makeAgyUsage(ce1Sid, floorDay);
    for (const ev of ce1Events) {
      ingestAntigravityLine(noFloor.ctx, JSON.stringify(ev), noFloor.fc, new Set());
      ingestAntigravityLine(withFloor.ctx, JSON.stringify(ev), withFloor.fc, new Set());
    }
    const freshKey = dayKey(floorDay, { dayCutoff: 0 });
    assert.equal(
      Boolean(withFloor.fc.days.get(freshKey)),
      Boolean(noFloor.fc.days.get(freshKey)),
      `I1.4 history-floor invariance failed (CE-1): stale restart notice before floor ${freshKey} let fresh zero-tool ack resurrect session`,
    );
  }

  for (let trial = 0; trial < 300; trial++) {
    const sid = `11111111-1111-4111-8111-${String(trial).padStart(12, "0")}`;
    const events = genAgyStream(rng, sid, baseDay);

    // 1) Continuous ingestion with floor = 0
    const full = makeAgyUsage(sid, 0);
    for (const ev of events) {
      ingestAntigravityLine(full.ctx, JSON.stringify(ev), full.fc, new Set());
    }

    // 2) I1.2 Cache serialization homomorphism at random split k
    const k = randInt(rng, 1, events.length - 1);
    const split = makeAgyUsage(sid, 0);
    for (let i = 0; i < k; i++) {
      ingestAntigravityLine(split.ctx, JSON.stringify(events[i]), split.fc, new Set());
    }
    const restoredFc = unpackFile(JSON.parse(JSON.stringify(packFile(split.fc))));
    split.usage.files.set(restoredFc.path, restoredFc);
    for (let i = k; i < events.length; i++) {
      ingestAntigravityLine(split.ctx, JSON.stringify(events[i]), restoredFc, new Set());
    }
    const snapFull = snapshotFcAndMeta(full.usage, full.fc, sid);
    const snapSplit = snapshotFcAndMeta(split.usage, restoredFc, sid);
    assert.deepEqual(snapSplit.days, snapFull.days, `I1.2 days mismatch at trial ${trial}`);
    assert.deepEqual(snapSplit.msgs, snapFull.msgs, `I1.2 msgs mismatch at trial ${trial}`);
    assert.equal(snapSplit.metaLastAt, snapFull.metaLastAt, `I1.2 lastAt mismatch at trial ${trial}`);
    assert.equal(snapSplit.pendingServerRestart, snapFull.pendingServerRestart, `I1.2 psr mismatch at trial ${trial}`);

    // 3) I1.1 Idle phantom non-interference
    const curState = full.fc.live?.state || full.usage.meta.get(sid)?.state || "";
    const lastTs = Date.parse(events.at(-1).created_at);
    const phantomNotice = {
      type: "SYSTEM_MESSAGE",
      step_index: events.length,
      created_at: new Date(lastTs + 3600e3).toISOString(),
      content: "[Message] sender=system content=[Notice] All your background tasks have been stopped due to server restart.",
    };
    const phantomAck = {
      type: "PLANNER_RESPONSE",
      step_index: events.length + 1,
      created_at: new Date(lastTs + 7200e3).toISOString(),
      status: "DONE",
      tool_calls: [],
      content: "Everything already completed.",
      output_tokens: 150,
      input_tokens: 50000,
    };
    if (curState !== "run") {
      const probe = makeAgyUsage(sid, 0);
      for (const ev of [...events, phantomNotice, phantomAck]) {
        ingestAntigravityLine(probe.ctx, JSON.stringify(ev), probe.fc, new Set());
      }
      const afterPhantom = snapshotFcAndMeta(probe.usage, probe.fc, sid);
      assert.deepEqual(afterPhantom.days, snapFull.days, `I1.1 days polluted at trial ${trial}`);
      assert.deepEqual(afterPhantom.msgs, snapFull.msgs, `I1.1 msgs polluted at trial ${trial}`);
      assert.equal(afterPhantom.metaLastAt, snapFull.metaLastAt, `I1.1 lastAt polluted at trial ${trial}`);
      assert.equal(afterPhantom.metaLastText, snapFull.metaLastText, `I1.1 lastText polluted at trial ${trial}`);
    } else {
      // I1.3 Active-work completeness: when curState === "run", reply must NOT be dropped
      const probe = makeAgyUsage(sid, 0);
      for (const ev of [...events, phantomNotice, phantomAck]) {
        ingestAntigravityLine(probe.ctx, JSON.stringify(ev), probe.fc, new Set());
      }
      assert.equal(probe.usage.meta.get(sid)?.lastAt, Date.parse(phantomAck.created_at), `I1.3 active run dropped at trial ${trial}`);
    }

    // 4) I1.4 History-floor invariance on fresh day events
    const pivot = Date.parse(events[Math.floor(events.length / 2)].created_at);
    const floored = makeAgyUsage(sid, pivot);
    for (const ev of events) {
      ingestAntigravityLine(floored.ctx, JSON.stringify(ev), floored.fc, new Set());
    }
    const freshMsgsFull = [...full.fc.msgs.entries()].filter(([, m]) => m.at >= pivot).sort(([a], [b]) => a.localeCompare(b));
    const freshMsgsFloored = [...floored.fc.msgs.entries()].filter(([, m]) => m.at >= pivot).sort(([a], [b]) => a.localeCompare(b));
    assert.deepEqual(freshMsgsFloored, freshMsgsFull, `I1.4 history-floor changed fresh message verdicts at trial ${trial}`);
  }
});

test("P2: sessionRecordSpan invariants (finite segment safety, end-time upper bound, live non-regression, idempotency)", () => {
  const rng = mulberry32(0xb2220002);
  const oldOff = J.dayOffset();
  const baseDay = new Date(2026, 11, 15, 0, 0, 0, 0).getTime();

  try {
    // Explicit CE-2: malformed segment [null, 600] must never turn start into "00:00"
    J.setDayOffset(0);
    const ce2 = J.sessionRecordSpan({
      segs: [[null, 600]],
      meta: { state: "wait", startedAt: baseDay + 9 * 3600e3, lastAt: baseDay + 10 * 3600e3 },
      kw: "TOREVIEW",
    });
    assert.equal(ce2.start, "09:00", `I2.1 malformed segment polluted start (CE-2): ${JSON.stringify(ce2)}`);
    assert.equal(ce2.end, "10:00", `I2.1 malformed segment polluted end (CE-2): ${JSON.stringify(ce2)}`);

    // Explicit CE-3: running session with t0 at :45s (dayMinute rounds up to 03:08) and now 5s later (fmtClock=03:07)
    const t0 = baseDay + 3 * 3600e3 + 7 * 60e3 + 45e3; // 03:07:45 -> dayMinute = 188 (03:08)
    const ce3 = J.sessionRecordSpan({
      segs: [[dayMinute(t0, { dayCutoff: 0 }), dayMinute(t0, { dayCutoff: 0 }) + 1]],
      meta: { state: "run", lastAt: t0 },
      kw: "DOING",
      now: t0 + 5e3, // 03:07:50 -> fmtClock = "03:07"
      idleMinutes: 10,
    });
    assert.ok(ce3.end >= ce3.start, `I2.3 live endpoint regressed before start (CE-3): ${JSON.stringify(ce3)}`);

    for (let trial = 0; trial < 500; trial++) {
      const offset = pick(rng, [0, 240, 480]);
      J.setDayOffset(offset);
      const cfg = { dayCutoff: offset / 60 };
      const tStart = baseDay + randInt(rng, 9 * 3600e3, 18 * 3600e3);
      const tEnd = tStart + randInt(rng, 0, 3 * 3600e3);
      const kw = pick(rng, ["DOING", "DELEGATED", "TOREVIEW", "PAUSED", "DONE", "NEEDOK"]);
      const state = pick(rng, ["run", "running", "wait", "quiet", "needs-approval", "error"]);
      const rounds = Array.from({ length: randInt(rng, 0, 3) }, (_, idx) => {
        const at = tStart + idx * 60e3;
        const doneAt = rng() < 0.5 ? 0 : Math.min(tEnd, at + randInt(rng, 5e3, 120e3));
        return { n: idx + 1, at, doneAt };
      });
      const segChoice = rng();
      let segs = [];
      if (segChoice < 0.2) {
        segs = [[null, 600], [NaN, 610], [700, 650]];
      } else if (segChoice < 0.65) {
        const m1 = dayMinute(tStart, cfg);
        const m2 = Math.max(m1 + 1, dayMinute(tEnd, cfg));
        segs = [[m1, m2]];
      }
      const now = rng() < 0.5 ? tEnd + randInt(rng, 0, 25e3) : tEnd + randInt(rng, 60e3, 20 * 60e3);
      const res = J.sessionRecordSpan({
        segs,
        meta: { state, startedAt: tStart, lastAt: tEnd, rounds },
        kw,
        now,
        idleMinutes: 10,
      });

      // I2.1 format safety
      assert.match(res.start, /^(?:\d{2}:\d{2})?$/, `I2.1 invalid start ${res.start}`);
      assert.match(res.end, /^(?:\d{2}:\d{2})?$/, `I2.1 invalid end ${res.end}`);

      // I2.2 upper bound when empty/malformed segs and non-running
      const validSegs = segs.filter((s) => Array.isArray(s) && Number.isFinite(s[0]) && Number.isFinite(s[1]) && s[1] >= s[0]);
      if (!validSegs.length && state !== "run" && state !== "running") {
        const roundMax = rounds.reduce((mx, r) => Math.max(mx, r.doneAt || r.at || 0), 0);
        const maxTs = Math.max(tEnd, roundMax);
        assert.equal(res.end, fmtClock(maxTs), `I2.2 end mismatch on trial ${trial}`);
      }

      // I2.3 non-regression when single-day running session has rounded segs near now
      if (validSegs.length && (kw === "DOING" || kw === "DELEGATED") && (state === "run" || state === "running") && now - tEnd <= 10 * 60e3) {
        const toClockMin = (hhmm) => {
          const [h, m] = hhmm.split(":").map(Number);
          return ((h * 60 + m - offset) % 1440 + 1440) % 1440;
        };
        if (validSegs.at(-1)[1] < 1435 && validSegs[0][0] >= 0) {
          assert.ok(toClockMin(res.end) >= toClockMin(res.start), `I2.3 live end regressed: ${JSON.stringify(res)} offset=${offset}`);
        }
      }

      // I2.4 fixed-point idempotency
      const res2 = J.sessionRecordSpan({
        segs,
        meta: { state, startedAt: tStart, lastAt: tEnd, rounds },
        saved: { since: res.start, until: res.end },
        kw,
        now,
        idleMinutes: 10,
      });
      assert.deepEqual(res2, res, `I2.4 not idempotent at trial ${trial}`);
    }
  } finally {
    J.setDayOffset(oldOff);
  }
});

function formatDayStr(utcMs, sep = "_") {
  const d = new Date(utcMs);
  return `${d.getUTCFullYear()}${sep}${pad(d.getUTCMonth() + 1)}${sep}${pad(d.getUTCDate())}`;
}

test("P3: multi-day origin continuity, transitive split barrier, and DST calendar invariants", async () => {
  const rng = mulberry32(0xc3330003);

  const runMultiDaySync = ({ days, perDay, splitDays, realToday }) => {
    const sid = "multi-day-prop-sid";
    const files = {};
    const summaryMap = {};
    const autoLogState = {};
    const originDay = days[0];
    files[`日记/${originDay}.md`] = `---\n## 正在做\n- DOING 🤖 22:10-23:00 **跨多日任务** ^agy-prop1\n---\n`;
    autoLogState[originDay] = {
      [sid]: { key: "🤖 **跨多日任务**", label: "🤖 **跨多日任务**", blockId: "agy-prop1", agent: "antigravity", status: "doing" },
    };
    for (let i = 0; i < days.length; i++) {
      const d = days[i];
      const info = perDay[i];
      if (info) {
        summaryMap[d] = { list: [{ sid, agent: "antigravity", segs: info.segs, out: info.out, fresh: info.fresh }] };
      } else {
        summaryMap[d] = { list: [] };
      }
      if (i > 0 && splitDays.has(i)) {
        autoLogState[d] = {
          [sid]: { key: `🤖 **拆分日${i}**`, label: `🤖 **拆分日${i}**`, blockId: `agy-split-${i}`, agent: "antigravity", status: "doing" },
        };
      }
    }
    const cfg = deepMerge(DEFAULTS, { dayCutoff: 0, recordRules: { showTimeRange: true }, autoLogState });
    const meta = new Map([[sid, { sid, agent: "antigravity", state: "wait", lastAt: Date.now() }]]);
    const p = {
      settings: cfg,
      jobs: {},
      app: {
        vault: {
          getAbstractFileByPath: (path) => (Object.hasOwn(files, path) ? { path, extension: "md" } : null),
          read: async (f) => files[f.path],
          process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
        },
        workspace: { iterateAllLeaves() {} },
        plugins: { plugins: {} },
      },
      usage: { summary: (d) => summaryMap[d] || { list: [] }, meta, archived: new Set(), archivedClaude: new Set() },
      saveSettings: async () => {},
      refreshUI() {},
      scanNow: async () => {},
    };
    const origNow = Date.now;
    Date.now = () => realToday;
    try {
      const js = new JournalSync(p);
      return js.transformNoteText(files[`日记/${originDay}.md`], new Map(), { isJournal: false, noteDay: originDay }).next;
    } finally {
      Date.now = origNow;
    }
  };

  // Explicit CE-4 + CE-5 on 3-day span [D0, D1, D2]:
  // D0 = today-2 (out=100), D1 = today-1 (out=200), D2 = today (out=400)
  const nowDay = new Date();
  nowDay.setHours(12, 0, 0, 0);
  const todayUtc = Date.UTC(nowDay.getFullYear(), nowDay.getMonth(), nowDay.getDate());
  const d0 = formatDayStr(todayUtc - 2 * 86400e3);
  const d1 = formatDayStr(todayUtc - 1 * 86400e3);
  const d2 = formatDayStr(todayUtc);

  // CE-4: unsplit 3-day continuation must include D1's tokens (100+200+400 = 700), not drop intermediate D1
  const ce4Out = runMultiDaySync({
    days: [d0, d1, d2],
    perDay: [
      { segs: [[22 * 60, 23 * 60]], out: 100, fresh: 0 },
      { segs: [[10, 20]], out: 200, fresh: 0 },
      { segs: [[30, 40]], out: 400, fresh: 0 },
    ],
    splitDays: new Set(),
    realToday: nowDay.getTime(),
  });
  assert.ok(ce4Out.includes("700 tok"), `I3.3 intermediate day D1 dropped from token sum (CE-4):\n${ce4Out}`);

  // CE-5: split on D1, unsplit on D2 -> D0 must stop at D1 and NOT absorb D2's 400 tok
  const ce5Out = runMultiDaySync({
    days: [d0, d1, d2],
    perDay: [
      { segs: [[22 * 60, 23 * 60]], out: 100, fresh: 0 },
      { segs: [[10, 20]], out: 200, fresh: 0 },
      { segs: [[30, 40]], out: 400, fresh: 0 },
    ],
    splitDays: new Set([1]),
    realToday: nowDay.getTime(),
  });
  assert.ok(ce5Out.includes("100 tok"), `I3.2 transitive split barrier breached on D0 (CE-5):\n${ce5Out}`);

  // Randomized 2..5 day property loop
  for (let trial = 0; trial < 200; trial++) {
    const nDays = randInt(rng, 2, 5);
    const days = Array.from({ length: nDays }, (_, i) => formatDayStr(todayUtc - (nDays - 1 - i) * 86400e3));
    const perDay = days.map((_, i) => {
      if (i > 0 && rng() < 0.25) return null;
      const a = i === 0 ? randInt(rng, 20 * 60, 23 * 60) : randInt(rng, 0, 12 * 60);
      const b = Math.min(1440, a + randInt(rng, 5, 60));
      return { segs: [[a, b]], out: randInt(rng, 10, 120), fresh: randInt(rng, 0, 50) };
    });
    const splitDays = new Set();
    for (let i = 1; i < nDays; i++) if (rng() < 0.35) splitDays.add(i);

    const outText = runMultiDaySync({ days, perDay, splitDays, realToday: nowDay.getTime() });
    // Compute expected barrier and token sum
    let barrier = nDays;
    for (let i = 1; i < nDays; i++) {
      if (splitDays.has(i)) { barrier = i; break; }
    }
    let expectedTok = 0;
    for (let i = 0; i < barrier; i++) {
      if (perDay[i]) expectedTok += perDay[i].out + perDay[i].fresh;
    }
    if (perDay[0]) {
      const originStart = `${pad(Math.floor(perDay[0].segs[0][0] / 60))}:${pad(perDay[0].segs[0][0] % 60)}`;
      assert.ok(outText.includes(`TOREVIEW 🤖 ${originStart}-`), `I3.1 origin start ${originStart} lost at trial ${trial}:\n${outText}`);
      if (expectedTok >= 10 && expectedTok < 1000) {
        assert.ok(outText.includes(`${expectedTok} tok`), `I3.2/I3.3 expected ${expectedTok} tok at trial ${trial}:\n${outText}`);
      }
    }
  }

  // I3.5 DST & leap-year calendar exactness: dayKeyDiff(d, shiftDayKey(d, k)) === k
  for (const seedDay of ["2026_03_07", "2026_10_31", "2028_02_28", "2026-12-30"]) {
    for (let k = -30; k <= 30; k++) {
      const shifted = shiftDayKey(seedDay, k);
      assert.equal(dayKeyDiff(seedDay, shifted), k, `I3.5 DST/leap calendar mismatch: ${seedDay} + ${k} -> ${shifted}`);
    }
  }

  // I3.4 Day-agnostic mock safety: identical array reference across days never double-counts or shifts +1440
  {
    const sharedList = [{ sid: "mock-sid", agent: "antigravity", segs: [[600, 620]], out: 100, fresh: 50 }];
    const mergedMock = mergeOriginDaySession({
      sid: "mock-sid",
      originDay: d0,
      today: d2,
      autoLogState: {},
      getDayList: () => sharedList,
      getDayRow: (_d, sid) => sharedList.find((r) => r.sid === sid) || null,
    });
    assert.deepEqual(mergedMock, { segs: [[600, 620]], out: 100, fresh: 50, agent: "antigravity" });
  }
});

test("P4: AutoLog x JournalSync state machine (cross-controller hold soundness, stopped-state clock completeness, idempotency)", async () => {
  const rng = mulberry32(0xd4440004);
  const today = dayKey(Date.now(), { dayCutoff: 0 });
  const baseDay = new Date();
  baseDay.setHours(0, 0, 0, 0);

  const makeHarness = ({ showTimeRange, initialLine, initialRec, segs, state }) => {
    const sid = "p4-sid-1";
    const filePath = `日记/${today}.md`;
    const list = [{ sid, agent: "antigravity", min: 15, segs, out: 120, fresh: 30, title: "状态机测试" }];
    const meta = new Map([[sid, { sid, agent: "antigravity", state, lastAt: baseDay.getTime() + 10 * 3600e3 + 15 * 60e3 }]]);
    const files = { [filePath]: `---\n## 正在做\n${initialLine}\n---\n` };
    const p = {
      settings: deepMerge(DEFAULTS, {
        dayCutoff: 0,
        recordRules: { showTimeRange },
        autoLogState: { [today]: { [sid]: { ...initialRec } } },
      }),
      jobs: {},
      app: {
        vault: {
          getAbstractFileByPath: (path) => (Object.hasOwn(files, path) ? { path, extension: "md" } : null),
          read: async (f) => files[f.path],
          process: async (f, fn) => { files[f.path] = fn(files[f.path]); },
        },
        workspace: { iterateAllLeaves() {} },
        plugins: { plugins: {} },
      },
      ensureNoteFile: async (path) => ({ path, file: { path, extension: "md" } }),
      usage: { summary: () => ({ list }), meta, archived: new Set(), archivedClaude: new Set() },
      saveSettings: async () => {},
      refreshUI() {},
      scanNow: async () => {},
    };
    const al = new AutoLog(p);
    al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, { label: "状态机测试", summary: "", matchKey: null, done: true, todos: [], skip: false }]));
    const js = new JournalSync(p);
    return { p, files, filePath, sid, al, js };
  };

  // Explicit CE-6: AutoLog sets NEEDOK -> session recovers to wait -> JournalSync flips NEEDOK->TOREVIEW -> next AutoLog must NOT set rec.hold
  {
    const h = makeHarness({
      showTimeRange: true,
      initialLine: "- NEEDOK 🤖 10:00-10:15 **状态机测试** ^agy-ce6",
      initialRec: { key: "🤖 **状态机测试**", label: "🤖 **状态机测试**", blockId: "agy-ce6", agent: "antigravity", status: "paused", autoPaused: true, autoKw: "NEEDOK", parkedAt: 615 },
      segs: [[600, 615]],
      state: "wait",
    });
    h.files[h.filePath] = h.js.keywords(h.files[h.filePath], null, { noteDay: today });
    assert.ok(h.files[h.filePath].includes("- TOREVIEW 🤖"), h.files[h.filePath]);
    h.al.nowMin = () => 700;
    await h.al.run();
    const rec = h.p.settings.autoLogState[today][h.sid];
    assert.equal(Boolean(rec.hold), false, `I4.1 JournalSync agent-kw flip triggered false AutoLog rec.hold (CE-6): ${JSON.stringify(rec)}`);
  }

  // Randomized 160-trace state-machine interleaving
  for (let trial = 0; trial < 160; trial++) {
    const showTimeRange = rng() < 0.5;
    const h = makeHarness({
      showTimeRange,
      initialLine: showTimeRange ? "- DOING 🤖 10:00-10:10 **状态机测试** ^agy-p4" : "- DOING 🤖 **状态机测试** ^agy-p4",
      initialRec: { key: "🤖 **状态机测试**", label: "🤖 **状态机测试**", blockId: "agy-p4", agent: "antigravity", status: "doing", doneHint: true },
      segs: [[600, 615]],
      state: pick(rng, ["run", "wait", "needs-approval", "error", "limit", "queued"]),
    });

    const steps = randInt(rng, 3, 7);
    for (let s = 0; s < steps; s++) {
      const m = h.p.usage.meta.get(h.sid);
      m.state = pick(rng, ["run", "wait", "needs-approval", "error", "limit", "queued"]);
      const active = m.state === "run" ? rng() < 0.85 : rng() < 0.25;
      h.al.nowMin = () => (active ? 618 : 700);
      if (rng() < 0.5) {
        h.files[h.filePath] = h.js.keywords(h.files[h.filePath], null, { noteDay: today });
      } else {
        await h.al.run();
      }
      const rec = h.p.settings.autoLogState[today][h.sid];
      assert.equal(Boolean(rec.hold), false, `I4.1 unexpected rec.hold without manual edit at trial ${trial} step ${s}`);
      const clockLines = h.files[h.filePath].split("\n").filter((l) => l.includes("- ⏱ "));
      assert.ok(clockLines.length <= 1, `I4.3 duplicate clock lines at trial ${trial}: ${h.files[h.filePath]}`);
    }

    // Settle to non-DOING and verify I4.3 clock completeness & idempotency
    h.p.usage.meta.get(h.sid).state = pick(rng, ["wait", "needs-approval", "error", "limit", "queued"]);
    h.al.nowMin = () => 700;
    h.files[h.filePath] = h.js.keywords(h.files[h.filePath], null, { noteDay: today });
    await h.al.run();
    const settled = h.files[h.filePath];
    assert.ok(settled.includes("\t- ⏱ 10:00–10:15"), `I4.3 missing ⏱ on settled task at trial ${trial}:\n${settled}`);
    const settledAgain = h.js.keywords(settled, null, { noteDay: today });
    assert.equal(settledAgain, settled, `I4.3 JournalSync not idempotent at trial ${trial}`);
    await h.al.run();
    assert.equal(h.files[h.filePath], settled, `I4.3 AutoLog not idempotent at trial ${trial}`);
  }

  // I4.2 Manual edit of TOREVIEW -> DOING DOES set rec.hold
  {
    const h = makeHarness({
      showTimeRange: true,
      initialLine: "- DOING 🤖 10:00-10:15 **状态机测试** ^agy-manual",
      initialRec: { key: "🤖 **状态机测试**", label: "🤖 **状态机测试**", blockId: "agy-manual", agent: "antigravity", status: "paused", autoPaused: true, autoKw: "TOREVIEW", parkedAt: 615 },
      segs: [[600, 615]],
      state: "wait",
    });
    h.al.nowMin = () => 700;
    await h.al.run();
    assert.ok(h.p.settings.autoLogState[today][h.sid].hold > Date.now(), "I4.2 manual DOING edit should set rec.hold");
  }

  // I4.4 External / hand-edited clock lines stay verbatim, while valid signed agent clocks update
  {
    const signedClock = J.clockLine("\t", [[600, 610]], "Antigravity", 150, true);
    const h = makeHarness({
      showTimeRange: true,
      initialLine: `- DOING 🤖 10:00-10:10 **状态机测试** ^agy-ext\n\t- ⏱ 09:00–09:25 · 共 25m\n${signedClock}`,
      initialRec: { key: "🤖 **状态机测试**", label: "🤖 **状态机测试**", blockId: "agy-ext", agent: "antigravity", status: "doing", doneHint: true },
      segs: [[600, 615]],
      state: "wait",
    });
    h.files[h.filePath] = h.js.keywords(h.files[h.filePath], null, { noteDay: today });
    h.al.nowMin = () => 700;
    await h.al.run();
    assert.ok(h.files[h.filePath].includes("\t- ⏱ 09:00–09:25 · 共 25m"), "I4.4 Spiral Pomodoro clock untouched");
    assert.ok(h.files[h.filePath].includes("\t- ⏱ 10:00–10:15 · 共 15m · 150 tok · Antigravity"), "I4.4 signed agent clock updated");

    const hHand = makeHarness({
      showTimeRange: true,
      initialLine: "- DOING 🤖 10:00-10:10 **状态机测试** ^agy-ext2\n\t- ⏱ 10:00–10:10 · 共 10m · Antigravity <!-- ad-clock:deadbeef -->",
      initialRec: { key: "🤖 **状态机测试**", label: "🤖 **状态机测试**", blockId: "agy-ext2", agent: "antigravity", status: "doing", doneHint: true },
      segs: [[600, 615]],
      state: "wait",
    });
    hHand.files[hHand.filePath] = hHand.js.keywords(hHand.files[hHand.filePath], null, { noteDay: today });
    hHand.al.nowMin = () => 700;
    await hHand.al.run();
    assert.ok(hHand.files[hHand.filePath].includes("\t- ⏱ 10:00–10:10 · 共 10m · Antigravity <!-- ad-clock:deadbeef -->"), "I4.4 hand-edited ad-clock untouched");
  }
});
