import test from "node:test";
import assert from "node:assert/strict";
import * as fc from "fast-check";
import { DEFAULTS, deepMerge } from "../src/constants.js";
import { AgentUsage } from "../src/tracking/readers.js";
import { ingestClaudeLine } from "../src/adapters/claude-jsonl.js";
import { ingestCodexLine } from "../src/adapters/codex-jsonl.js";
import {
  diffCodexTokenUsage,
  extractAntigravityStepUsage,
  extractClaudeMessageUsage,
  extractCodexTokenSnapshot,
  safeNonNegFinite,
} from "../src/adapters/transcript-usage-core.js";
import {
  applyTaskTool,
  finishRound,
  recordMsgUsage,
  startRound,
} from "../src/adapters/jsonl-ingestor-core.js";
import { isPathExcluded, pickMemoriesFromEntries } from "../src/core/memory-query-core.js";
import {
  evaluateChecklist,
  iqr,
  median,
  p95,
  parseCliArgs,
  summarizeSamples,
} from "../scripts/bench-jsonl-search.mjs";

const FC_SEED = Number.parseInt(process.env.FC_SEED || "20261224", 10) || 20261224;
const FC_NUM_RUNS = Number.parseInt(process.env.FC_NUM_RUNS || "150", 10) || 150;
const FC_OPTS = { seed: FC_SEED, numRuns: FC_NUM_RUNS };

function makeTestUsage(agent) {
  const cfg = deepMerge(DEFAULTS, { dayCutoff: 0, fullHistoryDays: 365 });
  const settings = deepMerge(DEFAULTS, {
    dayCutoff: 0,
    fullHistoryDays: 365,
    agents: { [agent]: true },
    primaryAgents: [agent],
    agentHistory: { [agent]: -1 },
  });
  const usage = new AgentUsage({ cfg, settings, historyAgents: [agent] });
  const ctx = {
    usage,
    projectName: () => "fuzz-proj",
    inferWorkspaceRoot: () => "",
  };
  const fcState = {
    path: `bench/${agent}-fuzz.jsonl`,
    agent,
    sid: "seed-sid",
    id: `fuzz-${agent}`,
    cwd: "proj",
    app: agent === "codex" ? "codex" : "cli",
    model: "",
    days: new Map(),
    msgs: new Map(),
    titles: new Map(),
    live: null,
  };
  usage.files.set(fcState.path, fcState);
  return { usage, ctx, fcState };
}

function assertNonNegativeFinite(val, label) {
  assert.equal(typeof val, "number", `${label} must be number, got ${typeof val}`);
  assert.ok(Number.isFinite(val), `${label} must be finite, got ${val}`);
  assert.ok(val >= 0, `${label} must be >= 0, got ${val}`);
}

function assertUsageCountersSane(usage, fcState, context) {
  for (const [id, m] of fcState.msgs.entries()) {
    assertNonNegativeFinite(m.out, `${context} fc.msgs[${id}].out`);
    assertNonNegativeFinite(m.fresh, `${context} fc.msgs[${id}].fresh`);
    assertNonNegativeFinite(m.cached, `${context} fc.msgs[${id}].cached`);
  }
  for (const [dayKey, day] of fcState.days.entries()) {
    assertNonNegativeFinite(day.prompts, `${context} fc.days[${dayKey}].prompts`);
  }
  for (const [sid, meta] of usage.meta.entries()) {
    assertNonNegativeFinite(meta.out, `${context} meta[${sid}].out`);
    assertNonNegativeFinite(meta.fresh, `${context} meta[${sid}].fresh`);
    assertNonNegativeFinite(meta.cached, `${context} meta[${sid}].cached`);
    assertNonNegativeFinite(meta.calls, `${context} meta[${sid}].calls`);
    if (meta.turns !== undefined) assertNonNegativeFinite(meta.turns, `${context} meta[${sid}].turns`);
    if (meta.todo) {
      assertNonNegativeFinite(meta.todo.done, `${context} meta[${sid}].todo.done`);
      assertNonNegativeFinite(meta.todo.total, `${context} meta[${sid}].todo.total`);
    }
  }
}

function sumTokens(fcState) {
  let out = 0;
  let fresh = 0;
  let cached = 0;
  for (const m of fcState.msgs.values()) {
    out += m.out;
    fresh += m.fresh;
    cached += m.cached;
  }
  return { out, fresh, cached };
}

const weirdTokenArb = fc.oneof(
  fc.integer({ min: -1_000_000, max: 1_000_000 }),
  fc.constantFrom(
    -0,
    -1,
    -999999,
    0,
    Number.MAX_SAFE_INTEGER,
    1e15,
    "1e309",
    "-42",
    "NaN",
    "Infinity",
    "-Infinity",
    null,
    undefined,
    true,
    false,
    [],
    {},
  ),
);

const weirdStringArb = fc.oneof(
  fc.constantFrom(
    "",
    "\u0000",
    "abc\u0000def\r\nghi",
    "__proto__",
    "constructor",
    "toString",
    "prototype",
    "<task-notification>truncated",
    "<local-command-stdout>unclosed",
    '{"type":"user","message":',
    "null",
    "[]",
    "123",
    "true",
    '{"__proto__":{"polluted":true},"type":"user"}',
    '{"type":"assistant","message":{"content":[null,123,"str"]},"timestamp":"2026-12-01T00:00:00Z"}',
  ),
  fc.string({ maxLength: 60 }),
);

test("[fast-check] ingestClaudeLine survives malformed/truncated/hostile lines without polluting counters or adjacent valid lines", async () => {
  const protoBefore = ({}).polluted;
  const nowIso = new Date().toISOString();

  const claudeLineArb = fc.oneof(
    weirdStringArb,
    fc.record({
      type: fc.constantFrom("assistant", "user", "custom-title", "ai-title", "last-prompt", "system", "queue-operation", null, 123),
      subtype: fc.constantFrom("local_command", "other", null),
      operation: fc.constantFrom("enqueue", "dequeue", null),
      sessionId: fc.oneof(weirdStringArb, fc.constant(null)),
      timestamp: fc.oneof(fc.constant(nowIso), weirdStringArb, fc.constant(null)),
      isSidechain: fc.oneof(fc.boolean(), fc.constant("true"), fc.constant(null)),
      uuid: weirdStringArb,
      parentUuid: weirdStringArb,
      content: fc.oneof(weirdStringArb, fc.constant(null), fc.constant([])),
      message: fc.oneof(
        fc.constant(null),
        fc.constant(123),
        fc.record({
          id: weirdStringArb,
          model: weirdStringArb,
          stop_reason: fc.constantFrom("end_turn", "stop_sequence", "tool_use", null, 9),
          content: fc.oneof(
            weirdStringArb,
            fc.constant(null),
            fc.array(fc.oneof(
              fc.constant(null),
              fc.constant(42),
              fc.constant("raw"),
              fc.record({ type: fc.constantFrom("text", "tool_use", "tool_result", null), text: weirdStringArb, name: weirdStringArb, id: weirdStringArb, input: fc.oneof(fc.constant(null), fc.record({ todos: fc.oneof(fc.constant(null), fc.array(fc.constant(null))) })) }),
            ), { maxLength: 4 }),
          ),
          usage: fc.oneof(
            fc.constant(null),
            fc.record({
              output_tokens: weirdTokenArb,
              input_tokens: weirdTokenArb,
              cache_creation_input_tokens: weirdTokenArb,
              cache_read_input_tokens: weirdTokenArb,
            }),
          ),
        }),
      ),
    }).map((obj) => JSON.stringify(obj)),
  );

  await fc.assert(
    fc.property(fc.array(claudeLineArb, { minLength: 1, maxLength: 20 }), (badLines) => {
      const { usage, ctx, fcState } = makeTestUsage("claude");
      const touched = new Set();
      for (const line of badLines) {
        ingestClaudeLine(ctx, line, fcState, touched);
      }
      assertUsageCountersSane(usage, fcState, "claude-fuzz");
      assert.equal(({}).polluted, protoBefore, "Object.prototype polluted");
    }),
    FC_OPTS,
  );

  // Interleaved valid + corrupted lines: adjacent valid lines stay intact and unpolluted.
  const validUser = JSON.stringify({
    type: "user",
    sessionId: "valid-c1",
    cwd: "app",
    uuid: "u-valid-1",
    timestamp: new Date(Date.now() - 60_000).toISOString(),
    message: { role: "user", content: "Run health check now" },
  });
  const validAsst = JSON.stringify({
    type: "assistant",
    sessionId: "valid-c1",
    cwd: "app",
    uuid: "a-valid-1",
    requestId: "r-valid-1",
    timestamp: new Date(Date.now() - 50_000).toISOString(),
    message: {
      id: "m-valid-1",
      model: "claude-sonnet-4-5",
      stop_reason: "end_turn",
      content: [{ type: "text", text: "All green" }],
      usage: { output_tokens: 42, input_tokens: 100, cache_creation_input_tokens: 0, cache_read_input_tokens: 200 },
    },
  });

  await fc.assert(
    fc.property(fc.array(weirdStringArb, { minLength: 1, maxLength: 8 }), (noiseLines) => {
      const clean = makeTestUsage("claude");
      const noisy = makeTestUsage("claude");
      const t1 = new Set();
      const t2 = new Set();
      ingestClaudeLine(clean.ctx, validUser, clean.fcState, t1);
      ingestClaudeLine(clean.ctx, validAsst, clean.fcState, t1);

      ingestClaudeLine(noisy.ctx, validUser, noisy.fcState, t2);
      for (const bad of noiseLines) {
        ingestClaudeLine(noisy.ctx, `${bad}\r\n`, noisy.fcState, t2);
      }
      ingestClaudeLine(noisy.ctx, validAsst, noisy.fcState, t2);

      assert.deepEqual(sumTokens(noisy.fcState), sumTokens(clean.fcState));
      assertUsageCountersSane(noisy.usage, noisy.fcState, "claude-interleaved");
    }),
    FC_OPTS,
  );
});

test("[fast-check] ingestCodexLine survives malformed/truncated/hostile lines without polluting counters or adjacent valid lines", async () => {
  const protoBefore = ({}).polluted;
  const nowIso = new Date().toISOString();

  const codexLineArb = fc.oneof(
    weirdStringArb,
    fc.record({
      type: fc.constantFrom("session_meta", "turn_context", "event_msg", "response_item", null, 42),
      timestamp: fc.oneof(fc.constant(nowIso), weirdStringArb, fc.constant(null)),
      payload: fc.oneof(
        fc.constant(null),
        fc.constant(123),
        fc.record({
          id: weirdStringArb,
          cwd: weirdStringArb,
          model: weirdStringArb,
          originator: weirdStringArb,
          type: fc.constantFrom("token_count", "task_started", "user_message", "agent_message", "task_complete", "turn_aborted", "error", "message", "function_call", "custom_tool_call", "local_shell_call", null),
          role: fc.constantFrom("user", "assistant", null),
          name: weirdStringArb,
          message: weirdStringArb,
          arguments: fc.oneof(weirdStringArb, fc.constant("null"), fc.constant(null)),
          content: fc.oneof(
            fc.constant(null),
            weirdStringArb,
            fc.array(fc.oneof(fc.constant(null), fc.constant(7), fc.record({ type: fc.constantFrom("input_text", "output_text", "text", null), text: weirdStringArb })), { maxLength: 4 }),
          ),
          source: fc.oneof(fc.constant(null), fc.record({ subagent: fc.oneof(fc.constant(null), fc.record({ thread_spawn: fc.oneof(fc.constant(null), fc.record({ parent_thread_id: weirdStringArb })) })) })),
          info: fc.oneof(
            fc.constant(null),
            fc.record({
              total_token_usage: fc.oneof(
                fc.constant(null),
                fc.record({
                  output_tokens: weirdTokenArb,
                  input_tokens: weirdTokenArb,
                  cached_input_tokens: weirdTokenArb,
                }),
              ),
            }),
          ),
        }),
      ),
    }).map((obj) => JSON.stringify(obj)),
  );

  await fc.assert(
    fc.property(fc.array(codexLineArb, { minLength: 1, maxLength: 20 }), (badLines) => {
      const { usage, ctx, fcState } = makeTestUsage("codex");
      const touched = new Set();
      for (const line of badLines) {
        ingestCodexLine(ctx, line, fcState, touched);
      }
      assertUsageCountersSane(usage, fcState, "codex-fuzz");
      assert.equal(({}).polluted, protoBefore, "Object.prototype polluted");
    }),
    FC_OPTS,
  );

  const metaLine = JSON.stringify({ type: "session_meta", payload: { id: "valid-x1", cwd: "app", originator: "codex_cli_rs" } });
  const tokLine = JSON.stringify({
    type: "event_msg",
    timestamp: new Date(Date.now() - 40_000).toISOString(),
    payload: {
      type: "token_count",
      info: { total_token_usage: { output_tokens: 33, input_tokens: 150, cached_input_tokens: 50 } },
    },
  });

  await fc.assert(
    fc.property(fc.array(weirdStringArb, { minLength: 1, maxLength: 8 }), (noiseLines) => {
      const clean = makeTestUsage("codex");
      const noisy = makeTestUsage("codex");
      const t1 = new Set();
      const t2 = new Set();
      ingestCodexLine(clean.ctx, metaLine, clean.fcState, t1);
      ingestCodexLine(clean.ctx, tokLine, clean.fcState, t1);

      ingestCodexLine(noisy.ctx, metaLine, noisy.fcState, t2);
      for (const bad of noiseLines) {
        ingestCodexLine(noisy.ctx, `${bad}\r\n`, noisy.fcState, t2);
      }
      ingestCodexLine(noisy.ctx, tokLine, noisy.fcState, t2);

      assert.deepEqual(sumTokens(noisy.fcState), sumTokens(clean.fcState));
      assertUsageCountersSane(noisy.usage, noisy.fcState, "codex-interleaved");
    }),
    FC_OPTS,
  );
});

test("[fast-check] applyTaskTool, recordMsgUsage, startRound, and finishRound preserve numeric and prototype invariants", async () => {
  const protoBefore = ({}).polluted;

  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          name: fc.constantFrom("TaskCreate", "TaskUpdate", "Other", null),
          callId: weirdStringArb,
          input: fc.oneof(
            fc.constant(null),
            fc.record({
              taskId: fc.oneof(weirdStringArb, fc.constant(null), fc.constant(123)),
              id: weirdStringArb,
              subject: weirdStringArb,
              title: weirdStringArb,
              activeForm: weirdStringArb,
              status: fc.constantFrom("pending", "in_progress", "completed", "done", "deleted", null, 5),
            }),
          ),
        }),
        { minLength: 1, maxLength: 16 },
      ),
      (ops) => {
        const fcState = { tasks: null };
        for (const op of ops) {
          const td = applyTaskTool(fcState, op.name, op.input, op.callId);
          if (td) {
            assertNonNegativeFinite(td.done, "todo.done");
            assertNonNegativeFinite(td.total, "todo.total");
            assert.ok(td.done <= td.total, `todo.done (${td.done}) > todo.total (${td.total})`);
          }
        }
        assert.equal(({}).polluted, protoBefore);
      },
    ),
    FC_OPTS,
  );

  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          id: weirdStringArb,
          out: weirdTokenArb,
          fresh: weirdTokenArb,
          cached: weirdTokenArb,
          ms: fc.oneof(fc.integer({ min: -1e12, max: 1e14 }), fc.constantFrom(NaN, Infinity, -Infinity, 0)),
        }),
        { minLength: 1, maxLength: 12 },
      ),
      (calls) => {
        const { usage, fcState } = makeTestUsage("claude");
        const s = { text: "ok" };
        const v = { title: "t", cwd: "", model: "", state: "run", step: "", todo: null, turns: 0, rounds: [], lastText: "" };
        for (const c of calls) {
          recordMsgUsage(usage, fcState, "rec-sid", {
            id: c.id,
            key: "2026_12_01",
            proj: "p",
            msgModel: "m",
            out: c.out,
            fresh: c.fresh,
            cached: c.cached,
            ms: c.ms,
            s,
            v,
            app: "cli",
          });
        }
        assertUsageCountersSane(usage, fcState, "recordMsgUsage");
        assert.equal(({}).polluted, protoBefore);
      },
    ),
    FC_OPTS,
  );

  await fc.assert(
    fc.property(
      fc.array(
        fc.record({
          op: fc.constantFrom("start", "finish"),
          ms: fc.oneof(fc.integer({ min: -1e10, max: 1e14 }), fc.constantFrom(NaN, Infinity, -Infinity, 0)),
          text: fc.oneof(weirdStringArb, fc.constant(null), fc.constant(123), fc.constant({})),
          key: weirdStringArb,
          sid: weirdStringArb,
          isWait: fc.boolean(),
        }),
        { minLength: 1, maxLength: 20 },
      ),
      (steps) => {
        const fcState = {};
        const live = { sid: "r1", lastText: "prev" };
        for (const st of steps) {
          if (st.op === "start") {
            const count = startRound(fcState, st.ms, st.text, st.key, live, st.sid);
            assertNonNegativeFinite(count, "startRound count");
          } else {
            finishRound(fcState, st.ms, st.text, st.isWait, st.sid);
          }
        }
        assert.equal(({}).polluted, protoBefore);
      },
    ),
    FC_OPTS,
  );
});

test("[fast-check] pickMemoriesFromEntries & isPathExcluded leak zero private or excluded entries under arbitrary queries", async () => {
  const excludedDirs = ["PrivateDir", "Secrets/Nested"];
  const corpus = [
    { id: "pub-1", kind: "lesson", state: "有效", private: false, path: "notes/guide.md", tags: ["sqlite", "windows"], text: "sqlite WAL mode and windows path normalization rule" },
    { id: "priv-1", kind: "lesson", state: "有效", private: true, path: "notes/priv.md", tags: ["sqlite", "windows"], text: "SECRET_PRIVATE sqlite WAL mode and windows path normalization rule" },
    { id: "priv-2", kind: "fact", state: "有效", private: true, path: "notes/priv2.md", tags: ["esbuild"], text: "SECRET_PRIVATE esbuild external token" },
    { id: "excl-1", kind: "fact", state: "有效", private: false, path: "PrivateDir/secret.md", tags: ["sqlite", "windows"], text: "SECRET_EXCLUDED sqlite windows esbuild" },
    { id: "excl-2", kind: "fact", state: "有效", private: false, path: "Secrets/Nested/key.md", tags: ["sqlite", "windows"], text: "SECRET_EXCLUDED nested key sqlite windows" },
    { id: "rej-1", kind: "lesson", state: "已拒绝", private: false, path: "notes/old.md", tags: ["sqlite"], text: "REJECTED sqlite rule" },
  ];

  const queryArb = fc.oneof(
    fc.constantFrom(
      "sqlite windows esbuild SECRET_PRIVATE SECRET_EXCLUDED REJECTED",
      "__proto__ constructor toString",
      "a\u0000b\r\nc",
      ".*+?^${}()|[]\\",
      "增量倒排索引 windows sqlite",
    ),
    fc.string({ maxLength: 80 }),
  );

  await fc.assert(
    fc.property(queryArb, fc.integer({ min: 1, max: 10 }), (query, limit) => {
      const safeCorpus = corpus.filter((e) => !isPathExcluded(e.path, excludedDirs));
      const picked = pickMemoriesFromEntries(safeCorpus, query, { limit, maxChars: 1000 });
      for (const item of picked) {
        assert.equal(Boolean(item.private), false, `private entry leaked: ${item.id}`);
        assert.equal(isPathExcluded(item.path, excludedDirs), false, `excluded entry leaked: ${item.path}`);
        assert.notEqual(item.state, "已拒绝", `rejected entry leaked: ${item.id}`);
        assert.ok(!String(item.text).includes("SECRET_"), `secret marker leaked: ${item.id}`);
      }
      // Even when caller passes excluded entries unfiltered, private: true must never leak.
      const rawPicked = pickMemoriesFromEntries(corpus, query, { limit, maxChars: 1000 });
      for (const item of rawPicked) {
        assert.equal(Boolean(item.private), false, `private entry leaked from raw corpus: ${item.id}`);
      }
    }),
    FC_OPTS,
  );
});

test("bench-jsonl-search pure helpers compute median, iqr, p95, CLI args, and 7-question checklist accurately", () => {
  assert.equal(median([]), 0);
  assert.equal(median([9, 1, 5]), 5);
  assert.equal(median([10, 2, 4, 8]), 6);
  assert.equal(iqr([]), 0);
  assert.equal(iqr([1, 2, 3, 4, 5]), 2);
  assert.ok(Math.abs(p95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]) - 9.55) < 1e-12);
  assert.deepEqual(summarizeSamples([30, 10, 20]), {
    count: 3,
    min: 10,
    max: 30,
    median: 20,
    p95: 29,
    iqr: 10,
  });
  assert.throws(() => median([1, NaN, 2]), RangeError);

  assert.deepEqual(parseCliArgs(["--runs=3", "--warmup=1", "--json"]), { runs: 3, warmup: 1, json: true });
  assert.throws(() => parseCliArgs(["--runs=0"]), /Invalid --runs/);
  assert.throws(() => parseCliArgs(["--runs=3abc"]), /Invalid --runs/);
  assert.throws(() => parseCliArgs(["--warmup=-1"]), /Invalid --warmup/);
  assert.throws(() => parseCliArgs(["--warmup=1xyz"]), /Invalid --warmup/);
  assert.throws(() => parseCliArgs(["--bogus"]), /Unknown argument/);

  const goodStats = { count: 3, min: 1, max: 2, median: 1.5, p95: 1.9, iqr: 0.5 };
  const passReport = {
    config: { runs: 3, warmup: 1 },
    environment: { node: "v24.0.0", platform: "darwin", arch: "arm64", sqliteAvailable: true },
    isolation: { isolatedTempDirs: true, freshDbPerColdRun: true, copiedDbPerHotRun: true },
    workEquivalence: {
      claudeSessions: 2,
      claudeTokens: 100,
      codexSessions: 2,
      codexTokens: 100,
      ftsColdSynced: 100,
      ftsHotSynced: 5,
      ftsHits: 8,
      memoryRecalled: 4,
      briefOk: true,
      privacyLeaks: 0,
      consistent: true,
    },
    errors: 0,
    stages: {
      ingestClaudeLine: { unit: "lines", units: 100, unitsPerSec: 1000, stats: goodStats },
      ingestCodexLine: { unit: "lines", units: 100, unitsPerSec: 1000, stats: goodStats },
      syncFtsCold: { unit: "docs", units: 100, unitsPerSec: 1000, stats: goodStats },
      syncFtsHot: { unit: "deltaDocs", units: 5, unitsPerSec: 500, stats: goodStats },
      searchFtsIndex: { unit: "queries", units: 5, unitsPerSec: 500, stats: goodStats },
      pickMemoriesFromEntries: { unit: "queries", units: 4, unitsPerSec: 400, stats: goodStats },
      contextBriefCold: { unit: "calls", units: 1, unitsPerSec: 100, stats: goodStats },
      contextBriefHot: { unit: "calls", units: 1, unitsPerSec: 200, stats: goodStats },
      loadMemoriesCacheHit: { unit: "files", units: 40, unitsPerSec: 4000, stats: goodStats },
    },
    caveats: ["synthetic corpus", "single platform"],
  };
  assert.equal(evaluateChecklist(passReport).ok, true);

  const leakReport = { ...passReport, workEquivalence: { ...passReport.workEquivalence, privacyLeaks: 1 } };
  assert.equal(evaluateChecklist(leakReport).ok, false);
  const badColdHot = { ...passReport, workEquivalence: { ...passReport.workEquivalence, ftsHotSynced: 100 } };
  assert.equal(evaluateChecklist(badColdHot).ok, false);
});

test("deterministic regressions: hostile null elements and non-finite/negative token records cannot crash or poison fc.tot", () => {
  const now = new Date(Date.now() - 30_000).toISOString();

  // safeNonNegFinite & extractors
  assert.equal(safeNonNegFinite(-1), 0);
  assert.equal(safeNonNegFinite("1e309"), 0);
  assert.equal(safeNonNegFinite(NaN), 0);
  assert.equal(safeNonNegFinite(true), 0);
  assert.equal(safeNonNegFinite(false), 0);
  assert.equal(safeNonNegFinite(""), 0);
  assert.equal(safeNonNegFinite("   "), 0);
  assert.equal(safeNonNegFinite(42), 42);
  assert.deepEqual(
    extractClaudeMessageUsage({
      type: "assistant",
      timestamp: now,
      message: { id: "m1", usage: { output_tokens: -5, input_tokens: "Infinity", cache_creation_input_tokens: 7, cache_read_input_tokens: -10 } },
    }),
    { id: "m1:", at: Date.parse(now), model: "", out: 0, fresh: 7, cached: 0 },
  );
  assert.deepEqual(
    extractClaudeMessageUsage({
      type: "assistant",
      timestamp: now,
      message: { id: "m2", usage: { output_tokens: true, input_tokens: false, cache_creation_input_tokens: "", cache_read_input_tokens: "   " } },
    }),
    { id: "m2:", at: Date.parse(now), model: "", out: 0, fresh: 0, cached: 0 },
  );
  assert.equal(
    extractCodexTokenSnapshot({
      type: "event_msg",
      payload: { type: "token_count", info: { total_token_usage: { output_tokens: "1e309", input_tokens: 100, cached_input_tokens: 10 } } },
    }),
    null,
  );
  assert.equal(
    extractCodexTokenSnapshot({
      type: "event_msg",
      payload: { type: "token_count", info: { total_token_usage: { output_tokens: 10, input_tokens: 100, cached_input_tokens: -5 } } },
    }),
    null,
  );
  for (const badRaw of [true, false, "", "   ", "0x10", "0b10", [], [1], ["42"], {}, { valueOf: () => 5 }]) {
    assert.equal(safeNonNegFinite(badRaw), 0, `expected safeNonNegFinite to reject ${typeof badRaw}`);
    assert.equal(
      extractCodexTokenSnapshot({
        type: "event_msg",
        payload: { type: "token_count", info: { total_token_usage: { output_tokens: badRaw, input_tokens: 100, cached_input_tokens: 10 } } },
      }),
      null,
      `expected Codex snapshot to reject ${JSON.stringify(badRaw)}`,
    );
  }
  assert.deepEqual(
    diffCodexTokenUsage({ out: -5, fresh: Infinity, cached: NaN }, { out: 10, fresh: 20, cached: 5 }),
    { out: 10, fresh: 20, cached: 5 },
  );
  assert.deepEqual(
    extractAntigravityStepUsage({ created_at: now, output_tokens: -3, input_tokens: 15, cache_read_tokens: "Infinity" }),
    { at: Date.parse(now), model: "", out: 0, fresh: 15, cached: 0 },
  );
  assert.equal(
    extractAntigravityStepUsage({ created_at: now, output_tokens: true, input_tokens: "", cache_read_tokens: "   " }),
    null,
  );

  // Claude null elements in assistant/isSidechain/user content and TodoWrite todos
  {
    const { usage, ctx, fcState } = makeTestUsage("claude");
    const touched = new Set();
    for (const line of [
      JSON.stringify({ type: "assistant", sessionId: "c-reg", timestamp: now, message: { id: "m-a", content: [null, { type: "tool_use", name: "TodoWrite", input: { todos: [null, { status: "pending", content: "ok" }] } }] } }),
      JSON.stringify({ type: "assistant", isSidechain: true, sessionId: "c-reg", timestamp: now, message: { content: [null, { type: "text", text: "side" }] } }),
      JSON.stringify({ type: "user", sessionId: "c-reg", timestamp: now, message: { content: [null, { type: "text", text: "hi" }] } }),
      JSON.stringify(null),
      JSON.stringify({ type: "queue-operation", operation: "enqueue", content: "<task-notification>x" }),
    ]) {
      ingestClaudeLine(ctx, line, fcState, touched);
    }
    assertUsageCountersSane(usage, fcState, "claude-regression");
  }

  // Codex hostile token_count must not poison fc.tot for the next valid line
  {
    const { usage, ctx, fcState } = makeTestUsage("codex");
    const touched = new Set();
    ingestCodexLine(ctx, JSON.stringify({ type: "session_meta", payload: { id: "x-reg", cwd: "app" } }), fcState, touched);
    ingestCodexLine(ctx, JSON.stringify({
      type: "event_msg",
      timestamp: now,
      payload: { type: "token_count", info: { total_token_usage: { output_tokens: "1e309", input_tokens: "1e309", cached_input_tokens: "1e309" } } },
    }), fcState, touched);
    ingestCodexLine(ctx, JSON.stringify({
      type: "event_msg",
      timestamp: new Date(Date.parse(now) + 1000).toISOString(),
      payload: { type: "token_count", info: { total_token_usage: { output_tokens: 10, input_tokens: 100, cached_input_tokens: 20 } } },
    }), fcState, touched);
    assert.deepEqual(sumTokens(fcState), { out: 10, fresh: 80, cached: 20 });
    assertUsageCountersSane(usage, fcState, "codex-regression");
  }
});
