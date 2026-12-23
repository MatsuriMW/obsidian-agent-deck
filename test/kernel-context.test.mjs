import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as espree from "espree";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

const { KERNEL_EVENTS, TypedEventBus } = await import("../src/kernel/event-bus.js");
const { resolveKernelContext } = await import("../src/kernel/resolve-context.js");
const { AgentDeckPlugin } = await loadPluginBundle("export { default as AgentDeckPlugin } from './src/main.js';");
const { buildImportGraph, isL0LeafRel } = await import("../scripts/lint-arch.mjs");

function walkJs(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith(".")) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walkJs(p, out);
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

function walkAst(node, fn) {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) { for (const x of node) walkAst(x, fn); return; }
  if (typeof node.type === "string") fn(node);
  for (const [k, v] of Object.entries(node)) {
    if (k !== "type" && k !== "start" && k !== "end" && k !== "loc" && k !== "range" && v && typeof v === "object") {
      walkAst(v, fn);
    }
  }
}

test("TypedEventBus supports on/once/emit, unsubscribe, listener isolation, and clear", () => {
  assert.ok(Object.isFrozen(KERNEL_EVENTS));
  const bus = new TypedEventBus();
  const seen = [];
  const off = bus.on(KERNEL_EVENTS.SCAN_COMPLETED, (p) => seen.push(`on:${p.files}`));
  bus.once(KERNEL_EVENTS.SCAN_COMPLETED, (p) => seen.push(`once:${p.files}`));
  assert.equal(bus.listenerCount(KERNEL_EVENTS.SCAN_COMPLETED), 2);

  // One throwing listener must never break subsequent listeners.
  const origErr = console.error;
  console.error = () => {};
  try {
    bus.on(KERNEL_EVENTS.SCAN_COMPLETED, () => { throw new Error("boom"); });
    const count = bus.emit(KERNEL_EVENTS.SCAN_COMPLETED, { files: 42 });
    assert.equal(count, 2);
  } finally {
    console.error = origErr;
  }
  assert.deepEqual(seen, ["on:42", "once:42"]);

  off();
  bus.emit(KERNEL_EVENTS.SCAN_COMPLETED, { files: 99 });
  assert.deepEqual(seen, ["on:42", "once:42"]);

  bus.clear();
  assert.equal(bus.listenerCount(KERNEL_EVENTS.SCAN_COMPLETED), 0);
});

test("resolveKernelContext handles plain mocks, own-property overrides, and AgentDeckPlugin prototypes", () => {
  const notices = [];
  const mock = {
    settings: { dayCutoff: "04:00" },
    views: new Set(),
    notice: (msg) => notices.push(msg),
    customCheck: () => "ok",
  };
  const ctxA = resolveKernelContext(mock);
  const ctxB = resolveKernelContext(mock);
  assert.equal(ctxA, ctxB, "plain mock resolution is cached");
  assert.equal(ctxA.host.settings.dayCutoff, "04:00");
  ctxA.host.notice("hello");
  assert.deepEqual(notices, ["hello"]);
  assert.equal(ctxA.tracking.customCheck(), "ok");
  assert.equal(ctxA.tracking.saveRuntimeState, undefined, "missing mock methods stay undefined");

  // Prototype-created plugin instances inherit facade methods and respect own-property test overrides.
  const protoInstance = Object.create(AgentDeckPlugin.prototype);
  let attentionCalls = 0;
  protoInstance.views = new Set();
  protoInstance.checkAttention = () => { attentionCalls++; };
  assert.equal(typeof protoInstance.refreshUI, "function", "facade method attached on prototype");
  resolveKernelContext(protoInstance).ui.checkAttention();
  assert.equal(attentionCalls, 1, "own-property override takes precedence over bound default handler");
});

test("Micro-kernel architecture invariants: main.js <= 420 lines, zero manual stub sprawl, compressed plugin.<prop> & flattened DAG", () => {
  const mainSrc = fs.readFileSync(path.resolve("src/main.js"), "utf8");
  const mainLines = mainSrc.split("\n").length;
  assert.ok(mainLines <= 420, `src/main.js should be <= 420 lines (got ${mainLines})`);
  assert.equal(
    /return\s+(?:scanCoord|memCmds|waveCmds|noteSessions|noteDelegation|replyActions|journalActions|pluginDiag|watchers)\./.test(mainSrc),
    false,
    "src/main.js must not contain manual controller forwarding stubs",
  );
  assert.ok(mainSrc.includes("createKernelContext") && mainSrc.includes("bindContextFacade"));
  assert.ok(isL0LeafRel("kernel/event-bus.js"), "event-bus must be guarded as L0 leaf");
  assert.ok(isL0LeafRel("core/outline.js"), "src/core/* must be guarded as L0 leaf");
  assert.ok(isL0LeafRel("infra/platform.js"), "src/infra/* must be guarded as L0 leaf");

  const filesByRel = {};
  const distinctProps = new Set();
  for (const abs of walkJs(path.resolve("src"))) {
    const rel = path.relative(path.resolve("src"), abs).replace(/\\/g, "/");
    const src = fs.readFileSync(abs, "utf8");
    filesByRel[rel] = src;
    if (rel === "main.js" || rel.startsWith("kernel/") || rel.startsWith("locales/") || rel.startsWith("context-core/")) continue;
    const ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "module" });
    walkAst(ast, (n) => {
      if (n.type === "MemberExpression" && !n.computed && n.property?.type === "Identifier") {
        const o = n.object;
        const isPlug = (o.type === "Identifier" && o.name === "plugin")
          || (o.type === "MemberExpression" && !o.computed && o.property?.type === "Identifier" && o.property.name === "plugin");
        if (isPlug) distinctProps.add(n.property.name);
      }
    });
  }

  assert.ok(
    distinctProps.size < 20,
    `cross-file distinct plugin.<prop> should stay < 20 (got ${distinctProps.size}: ${[...distinctProps].join(", ")})`,
  );

  const graph = buildImportGraph(filesByRel);
  const memo = new Map();
  const depth = (u) => {
    if (memo.has(u)) return memo.get(u);
    let best = 1;
    for (const v of graph.get(u) || []) {
      if (graph.has(v)) best = Math.max(best, depth(v) + 1);
    }
    memo.set(u, best);
    return best;
  };
  const maxDepth = Math.max(...Object.keys(filesByRel).map(depth));
  assert.ok(maxDepth <= 18, `src/ import DAG depth should stay flattened (got ${maxDepth})`);
});
