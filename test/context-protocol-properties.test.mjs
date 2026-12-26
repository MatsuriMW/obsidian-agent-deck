import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { assembleContextBrief } from "../src/context-core/context-assembler.js";
import { createMcpServer } from "../src/context-core/mcp.js";
import { clearMemoryCache, loadMemories, proposeMemory } from "../src/context-core/memory-ops.js";
import {
  mergeHitStats,
  pruneOldMcpTraces,
  readExternalHitStats,
  recordExternalHits,
  recordMcpCall,
  summarizeMcpTelemetry,
} from "../src/context-core/mcp-telemetry.js";
import { listHandoffProposals, normalizeCanonicalTaskId, writeTaskCheckpoint } from "../src/context-core/task-handoff.js";

const FC_SEED = Number.parseInt(process.env.FC_SEED || "20261226", 10) || 20261226;
const FC_NUM_RUNS = Number.parseInt(process.env.FC_NUM_RUNS || "60", 10) || 60;
const FC_OPTS = { seed: FC_SEED, numRuns: FC_NUM_RUNS };

function makeTempVault() {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cp-pbt-"));
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cp-idx-"));
  const traceDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cp-trc-"));
  fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Agent Deck", "记忆"), { recursive: true });
  return { vault, indexDir, traceDir };
}

test("[fast-check] task_checkpoint CAS prevents silent overwrites, prefix collisions, and duplicate replays", async () => {
  const taskPairs = [
    ["[[Tasks#^task-1]]", "[[Tasks#^task-10]]"],
    ["[[Tasks#^abc]]", "[[Tasks#^abcdef]]"],
  ];
  await fc.assert(
    fc.asyncProperty(
      fc.constantFrom(...taskPairs),
      fc.array(
        fc.record({
          taskIdx: fc.constantFrom(0, 1),
          key: fc.constantFrom("k1", "k2", "k3"),
          useStaleRev: fc.boolean(),
          summary: fc.stringMatching(/^[a-z0-9]{4,12}$/),
        }),
        { minLength: 3, maxLength: 10 },
      ),
      async ([tA, tB], ops) => {
        const { vault, indexDir, traceDir } = makeTempVault();
        try {
          const tasks = [tA, tB];
          const seenKeys = [new Map(), new Map()];
          const rev = [0, 0];

          for (const op of ops) {
            const taskRef = tasks[op.taskIdx];
            const expectedRevision = op.useStaleRev && rev[op.taskIdx] > 0 ? rev[op.taskIdx] - 1 : rev[op.taskIdx];
            const res = writeTaskCheckpoint(vault, {
              taskRef,
              expectedRevision,
              idempotencyKey: op.key,
              summary: `${op.key}-${op.summary}`,
            });

            if (seenKeys[op.taskIdx].has(op.key)) {
              assert.equal(res.ok, true);
              assert.equal(res.idempotent, true);
              assert.equal(res.revision, seenKeys[op.taskIdx].get(op.key));
            } else if (expectedRevision !== rev[op.taskIdx]) {
              assert.equal(res.ok, false);
              assert.equal(res.code, "REVISION_CONFLICT");
              assert.equal(res.currentRevision, rev[op.taskIdx]);
            } else {
              assert.equal(res.ok, true);
              assert.equal(res.idempotent, false);
              rev[op.taskIdx] += 1;
              assert.equal(res.revision, rev[op.taskIdx]);
              seenKeys[op.taskIdx].set(op.key, rev[op.taskIdx]);
            }
          }

          const listA = listHandoffProposals(vault, { taskRef: tA });
          const listB = listHandoffProposals(vault, { taskRef: tB });
          assert.equal(listA.length, rev[0]);
          assert.equal(listB.length, rev[1]);
          assert.ok(listA.every((item) => item.status === "proposed"));
          assert.ok(listB.every((item) => item.status === "proposed"));
        } finally {
          fs.rmSync(vault, { recursive: true, force: true });
          fs.rmSync(indexDir, { recursive: true, force: true });
          fs.rmSync(traceDir, { recursive: true, force: true });
        }
      },
    ),
    { ...FC_OPTS, numRuns: Math.min(FC_NUM_RUNS, 20) },
  );
});

test("[fast-check] context_brief honors random budget_chars bounds without crashing", async () => {
  const { vault, indexDir, traceDir } = makeTempVault();
  try {
    const memDir = path.join(vault, "Agent Deck", "记忆");
    for (let i = 0; i < 12; i++) {
      fs.writeFileSync(
        path.join(memDir, `2026-12-01-b-${i}.md`),
        `---\nid: m-b-${i}\nkind: lesson\nstate: 有效\nverified: true\nalways_inject: ${i < 4}\nproject: agent-deck\ndate: 2026-12-20\n---\n\n测试规则编号 ${i}：这是一个用于验证预算上限裁剪行为的长期记忆条目内容。\n`,
        "utf8",
      );
    }
    await fc.assert(
      fc.property(fc.integer({ min: 400, max: 12000 }), (budget) => {
        const res = assembleContextBrief(vault, {
          project: "agent-deck",
          query: "预算上限",
          budgetChars: budget,
          indexDir,
        });
        assert.equal(res.ok, true);
        assert.ok(res.text.length <= budget + 120, `output ${res.text.length} exceeded budget ${budget}`);
      }),
      FC_OPTS,
    );
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(traceDir, { recursive: true, force: true });
  }
});

test("equal-mtime equal-size privacy flip blocks memory in loadMemories, context_brief, memory_search, and memory_inspect", () => {
  const { vault, indexDir, traceDir } = makeTempVault();
  try {
    const memFile = path.join(vault, "Agent Deck", "记忆", "2026-12-10-flip.md");
    const pubText = "---\nid: m-flip\nkind: fact\nstate: 有效\nverified: true\nprivate: false\ndate: 2026-12-20\n---\n\nFLIP_TOKEN_9911 公开版本规则\n";
    const privText = "---\nid: m-flip\nkind: fact\nstate: 有效\nverified: true\nprivate: true \ndate: 2026-12-20\n---\n\nFLIP_TOKEN_9911 公开版本规则\n";
    assert.equal(Buffer.byteLength(pubText), Buffer.byteLength(privText), "must have identical byte size");

    fs.writeFileSync(memFile, pubText, "utf8");
    const fixedTime = new Date("2026-12-20T12:00:00Z");
    fs.utimesSync(memFile, fixedTime, fixedTime);

    clearMemoryCache();
    const first = loadMemories(vault);
    assert.equal(first.entries.length, 1);
    assert.deepEqual(first.cacheStats, { hits: 0, misses: 1, total: 1 });
    const second = loadMemories(vault);
    assert.deepEqual(second.cacheStats, { hits: 1, misses: 0, total: 1 });

    const srv = createMcpServer({ vault, allowWrite: true, indexDir, traceDir });
    const before = srv.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "FLIP_TOKEN_9911" } },
    });
    assert.ok(before.result.content[0].text.includes("FLIP_TOKEN_9911"));

    fs.writeFileSync(memFile, privText, "utf8");
    fs.utimesSync(memFile, fixedTime, fixedTime);

    const briefAfter = srv.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "context_brief", arguments: { query: "FLIP_TOKEN_9911" } },
    });
    const searchAfter = srv.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "FLIP_TOKEN_9911" } },
    });
    const inspectAfter = srv.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: "m-flip" } },
    });

    assert.ok(!briefAfter.result.content[0].text.includes("公开版本规则"));
    assert.ok(!searchAfter.result.content[0].text.includes("公开版本规则"));
    assert.ok(!inspectAfter.result.content[0].text.includes("公开版本规则"));
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(traceDir, { recursive: true, force: true });
  }
});

test("normalizeCanonicalTaskId strips brackets, preserves exact task ID, and isolates prefixes", () => {
  const t1 = normalizeCanonicalTaskId("[[Tasks#^task-1]]");
  const t10 = normalizeCanonicalTaskId("[[Tasks#^task-10]]");
  assert.ok(t1.canonicalTaskId);
  assert.ok(t10.canonicalTaskId);
  assert.notEqual(t1.canonicalTaskId, t10.canonicalTaskId);
  assert.equal(normalizeCanonicalTaskId("Tasks#^task-1").canonicalTaskId, t1.canonicalTaskId);
});

test("proposeMemory warns on near-duplicate (including rejected) and round-trips supersedes/conflicts_with via API and MCP", () => {
  const { vault, indexDir, traceDir } = makeTempVault();
  try {
    const memDir = path.join(vault, "Agent Deck", "记忆");
    const oldId = "m-0123456789abcdef";
    fs.writeFileSync(
      path.join(memDir, "2026-12-01-old.md"),
      `---\nid: ${oldId}\nkind: lesson\nstate: 已拒绝\nstatus: rejected\ndate: 2026-12-01\n---\n\n使用 esbuild 打包插件时必须保留 obsidian 作为外部依赖避免报错。\n`,
      "utf8",
    );
    const warn = proposeMemory(vault, {
      text: "使用 esbuild 打包插件时必须保留 obsidian 为外部依赖避免运行报错。",
      kind: "lesson",
    });
    assert.equal(warn.created, false);
    assert.equal(warn.similarWarning, true);
    assert.equal(warn.rejected, true);
    assert.equal(warn.candidates[0].id, oldId);

    const forced = proposeMemory(vault, {
      text: "使用 esbuild 打包插件时必须保留 obsidian 为外部依赖避免运行报错。",
      kind: "lesson",
      supersedes: [oldId],
      conflictsWith: ["[[旧规范]]"],
      force: true,
    });
    assert.equal(forced.created, true);
    const raw = fs.readFileSync(forced.path, "utf8");
    assert.match(raw, /supersedes:\n  - "m-0123456789abcdef"/);
    assert.match(raw, /conflicts_with:\n  - "\[\[旧规范\]\]"/);

    const srv = createMcpServer({ vault, allowWrite: true, indexDir, traceDir });
    const dupRej = srv.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "memory_propose", arguments: { text: "使用 esbuild 打包插件时必须保留 obsidian 为外部依赖避免报错！", kind: "lesson" } },
    });
    assert.equal(dupRej.result.isError, true);
    assert.equal(dupRej.result.structuredContent?.code, "SIMILAR_MEMORY_EXISTS");

    const activeText = "在 CI 中跑 verify:full 之前先确认 node_modules 已按 lockfile 安装完整。";
    const firstActive = srv.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "memory_propose", arguments: { text: activeText, kind: "lesson" } },
    });
    assert.equal(firstActive.result.isError, undefined);

    const dupActive = srv.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "memory_propose", arguments: { text: "在 CI 里面跑 verify:full 之前先确认 node_modules 已按 lockfile 完整安装好。", kind: "lesson" } },
    });
    assert.equal(dupActive.result.isError, true);
    assert.equal(dupActive.result.structuredContent?.code, "SIMILAR_MEMORY_EXISTS");

    const forcedMcp = srv.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: {
        name: "memory_propose",
        arguments: {
          text: "在 CI 里面跑 verify:full 之前先确认 node_modules 已按 lockfile 完整安装好。",
          kind: "lesson",
          supersedes: [oldId],
          conflicts_with: ["[[旧规范]]"],
          force: true,
        },
      },
    });
    assert.equal(forcedMcp.result.isError, undefined);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(traceDir, { recursive: true, force: true });
  }
});

test("mcp-telemetry redacts raw queries, prunes only old mcp-*.jsonl, and merges external hit ledger purely", () => {
  const { vault, indexDir, traceDir } = makeTempVault();
  try {
    const nowMs = Date.parse("2026-12-26T04:00:00Z");
    const oldMcpFile = path.join(traceDir, "mcp-2026-12-01.jsonl");
    const traceFile = path.join(traceDir, "2026-12-01.jsonl");
    fs.writeFileSync(oldMcpFile, "{\"v\":1}\n", "utf8");
    fs.writeFileSync(traceFile, "{\"schemaVersion\":1}\n", "utf8");

    const removed = pruneOldMcpTraces({ traceDir, keepDays: 14, nowMs });
    assert.equal(removed, 1);
    assert.equal(fs.existsSync(oldMcpFile), false);
    assert.equal(fs.existsSync(traceFile), true, "must never delete non-mcp trace files");

    const secretQuery = "SUPER_SECRET_QUERY_SK_987654";
    assert.equal(recordMcpCall({
      source: "mcp",
      client: "claude-code",
      tool: "memory_search",
      query: secretQuery,
      hitIds: ["m-1", "m-2"],
      resultCount: 2,
      outputChars: 420,
      latencyMs: 9,
    }, { traceDir, nowMs }), true);

    const todayFile = fs.readdirSync(traceDir).find((f) => /^mcp-2026-12-26\.jsonl$/.test(f));
    assert.ok(todayFile);
    const rawTrace = fs.readFileSync(path.join(traceDir, todayFile), "utf8");
    assert.ok(!rawTrace.includes(secretQuery), "raw query string must never hit disk");
    const parsed = JSON.parse(rawTrace.trim());
    assert.equal(parsed.query_chars, secretQuery.length);
    assert.equal(parsed.query_hash8.length, 8);

    const summary = summarizeMcpTelemetry({ traceDir, days: 7, nowMs });
    assert.equal(summary.totalCalls, 1);
    assert.equal(summary.avgOutputChars, 420);
    assert.equal(summary.topHitIds[0].id, "m-1");

    assert.equal(recordExternalHits(vault, ["m-1", "m-1", "m-3"], { indexDir, source: "mcp", tool: "context_brief", nowMs }), true);
    const extStats = readExternalHitStats(vault, { indexDir });
    assert.equal(extStats["m-1"].count, 1, "dedupes within same record");
    const baseStats = { "m-1": { count: 2, lastAt: "2026-12-20" } };
    const merged = mergeHitStats(baseStats, extStats);
    assert.equal(merged["m-1"].count, 3);
    assert.equal(merged["m-1"].lastAt, "2026-12-26");
    assert.equal(merged["m-3"].count, 1);
    assert.equal(baseStats["m-1"].count, 2, "must not mutate baseStats");

    // Bounded tail-window reading skips oversized old prefix without loading full history
    const oldLines = Array.from({ length: 50 }, (_, i) => JSON.stringify({ ts: "2026-12-01T00:00:00Z", ids: [`m-old-${i}`] })).join("\n") + "\n";
    const freshLine = JSON.stringify({ ts: "2026-12-26T05:00:00Z", ids: ["m-fresh-tail"] }) + "\n";
    const hitFile = fs.readdirSync(indexDir).find((f) => f.endsWith(".hits.jsonl"));
    assert.ok(hitFile);
    fs.writeFileSync(path.join(indexDir, hitFile), oldLines + freshLine, "utf8");
    const tailStats = readExternalHitStats(vault, { indexDir, maxBytes: freshLine.length + 10 });
    assert.equal(tailStats["m-fresh-tail"]?.count, 1);
    assert.equal(tailStats["m-old-0"], undefined, "tail reader must drop lines outside byte window");
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(traceDir, { recursive: true, force: true });
  }
});

test("shared/memory-only isolation blocks task handoff state, zero-hit respects date window, and error telemetry omits raw task_ref", () => {
  const { vault, indexDir, traceDir } = makeTempVault();
  try {
    const secretTaskTitle = "SECRET_PRIVATE_TASK_TITLE_7788";
    writeTaskCheckpoint(vault, {
      taskRef: `[[Notes/${secretTaskTitle}#^t1]]`,
      agent: "claude-code",
      constraints: ["PRIVATE_LOCAL_CONSTRAINT_9900"],
      summary: "local checkpoint",
    });
    fs.writeFileSync(
      path.join(vault, "Agent Deck", "记忆", "2020-01-01-old.md"),
      "---\nid: m-old-date\nkind: lesson\nstate: 有效\nverified: true\nproject: other-proj\ndate: 2020-01-01\n---\n\nDATEWINDOW_NEEDLE_4455 历史规则\n",
      "utf8",
    );

    const sharedSrv = createMcpServer({ vault, allowWrite: false, defaultScope: "shared", indexDir, traceDir });
    const sharedBrief = sharedSrv.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: { name: "context_brief", arguments: { task_ref: `[[Notes/${secretTaskTitle}#^t1]]`, scope: "shared" } },
    });
    assert.ok(!sharedBrief.result.content[0].text.includes("PRIVATE_LOCAL_CONSTRAINT_9900"));

    const sharedRes = sharedSrv.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "resources/read",
      params: { uri: `handoff://task/${encodeURIComponent(`[[Notes/${secretTaskTitle}#^t1]]`)}` },
    });
    assert.match(sharedRes.result.contents[0].text, /TOOL_DISABLED_BY_MODE/);
    assert.ok(!sharedRes.result.contents[0].text.includes("PRIVATE_LOCAL_CONSTRAINT_9900"));

    const srv = createMcpServer({ vault, allowWrite: false, indexDir, traceDir });
    const zh = srv.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "DATEWINDOW_NEEDLE_4455", project: "agent-deck", since: "2026-01-01" } },
    });
    assert.ok(!zh.result.content[0].text.includes("去掉 project 过滤 → 1 条"), "zero-hit relaxation must respect since/until");

    const badInspect = srv.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: "m-zzz-nonhex" } },
    });
    assert.equal(badInspect.result.isError, true);
    assert.equal(badInspect.result.structuredContent?.code, "NOT_FOUND");

    // Error path must not persist raw task_ref in mcp-*.jsonl
    srv.handleRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "context_brief", arguments: { task_ref: `[[Notes/${secretTaskTitle}#^t1]]`, since: "bad-date" } },
    });
    const traceFile = fs.readdirSync(traceDir).find((f) => /^mcp-\d{4}-\d{2}-\d{2}\.jsonl$/.test(f));
    assert.ok(traceFile);
    const traceRaw = fs.readFileSync(path.join(traceDir, traceFile), "utf8");
    assert.ok(!traceRaw.includes(secretTaskTitle), "raw task_ref must never leak into telemetry on error paths");
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
    fs.rmSync(traceDir, { recursive: true, force: true });
  }
});
