import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { createMcpServer } from "../src/context-core/mcp.js";
import { clearMemoryCache, loadMemories, proposeMemory } from "../src/context-core/memory-ops.js";
import { listHandoffProposals, normalizeCanonicalTaskId, writeTaskCheckpoint } from "../src/context-core/task-handoff.js";

const FC_SEED = Number.parseInt(process.env.FC_SEED || "20261226", 10) || 20261226;
const FC_NUM_RUNS = Number.parseInt(process.env.FC_NUM_RUNS || "60", 10) || 60;
const FC_OPTS = { seed: FC_SEED, numRuns: FC_NUM_RUNS };

function makeTempVault() {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-cp-pbt-"));
  fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck"), { recursive: true });
  fs.mkdirSync(path.join(vault, "Agent Deck", "记忆"), { recursive: true });
  return { vault };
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
        const { vault } = makeTempVault();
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
        }
      },
    ),
    { ...FC_OPTS, numRuns: Math.min(FC_NUM_RUNS, 20) },
  );
});

test("equal-mtime equal-size privacy flip drops memory from loadMemories and surfaces cacheStats", () => {
  const { vault } = makeTempVault();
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
    assert.equal(second.entries.length, 1);
    assert.deepEqual(second.cacheStats, { hits: 1, misses: 0, total: 1 });

    // Flip to private with identical byte length and mtime
    fs.writeFileSync(memFile, privText, "utf8");
    fs.utimesSync(memFile, fixedTime, fixedTime);

    const after = loadMemories(vault);
    assert.equal(after.entries.length, 0);
    assert.deepEqual(after.cacheStats, { hits: 0, misses: 1, total: 1 });
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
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

test("proposeMemory warns on near-duplicate (including rejected) and round-trips supersedes/conflicts_with", () => {
  const { vault } = makeTempVault();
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

    // MCP memory_propose must safely handle similarWarning (rejected & active) without crashing or fake success
    const srv = createMcpServer({ vault, allowWrite: true });
    const dupRej = srv.handleRequest({
      jsonrpc: "2.0",
      id: 1,
      method: "tools/call",
      params: {
        name: "memory_propose",
        arguments: {
          text: "使用 esbuild 打包插件时必须保留 obsidian 为外部依赖避免报错！",
          kind: "lesson",
        },
      },
    });
    assert.equal(dupRej.result.isError, true);
    assert.match(dupRej.result.content[0].text, /SIMILAR_MEMORY_EXISTS/);
    assert.doesNotMatch(dupRej.result.content[0].text, /undefined/);

    const activeMemText = "在 CI 中跑 verify:full 之前先确认 node_modules 已按 lockfile 安装完整。";
    const firstActive = srv.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "memory_propose", arguments: { text: activeMemText, kind: "lesson" } },
    });
    assert.equal(firstActive.result.isError, undefined);

    const dupActive = srv.handleRequest({
      jsonrpc: "2.0",
      id: 3,
      method: "tools/call",
      params: {
        name: "memory_propose",
        arguments: { text: "在 CI 里面跑 verify:full 之前先确认 node_modules 已按 lockfile 完整安装好。", kind: "lesson" },
      },
    });
    assert.equal(dupActive.result.isError, true);
    assert.match(dupActive.result.content[0].text, /SIMILAR_MEMORY_EXISTS/);
    assert.doesNotMatch(dupActive.result.content[0].text, /已写入候选记忆/);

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
    assert.match(forcedMcp.result.content[0].text, /已写入候选记忆/);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
