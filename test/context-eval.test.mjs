import test from "node:test";
import assert from "node:assert/strict";
import { runContextEval } from "../scripts/eval-context.mjs";

test("offline context eval meets recall, privacy, zero-silent-loss, and prefix stability thresholds", async () => {
  const result = await runContextEval();
  assert.equal(result.memory.privacyLeaks, 0, "private or rejected memories must never leak");
  assert.equal(result.memory.budgetViolations, 0, "memory injection must respect maxChars");
  assert.ok(result.memory.recall >= 0.9, `recall=${result.memory.recall} < 0.9`);
  assert.ok(result.memory.precision >= 0.8, `precision=${result.memory.precision} < 0.8`);
  assert.equal(result.harness.privacyLeaks, 0, "excluded/private notes must never leak into payload");
  assert.equal(result.harness.silentLosses, 0, "omitted links, missing anchors, and truncated notes must emit explicit declarations");
  assert.equal(result.harness.passed, result.harness.total);
  assert.equal(result.cache.driftCount, 0, "follow-up turns must not invalidate stable KV-cache prefix");
  assert.equal(result.hygiene.ok, true, "internal anchors/comments stripped while preserving code fences, __, and ^mem-*");
  assert.ok(result.scale.corpusSize >= 5000, `scale corpusSize=${result.scale.corpusSize} < 5000`);
  assert.equal(result.scale.privacyLeaks, 0, "private notes must never leak in 5k scale benchmark");
  assert.equal(result.scale.aiLogLeaks, 0, "AI logs must never leak in 5k scale benchmark");
  assert.equal(result.scale.generatedFileLeaks, 0, "Agent Deck generated files must never leak in 5k scale benchmark");
  assert.ok(result.scale.recall >= 0.9, `scale recall=${result.scale.recall} < 0.9`);
  assert.ok(result.scale.p95Ms < 30, `scale vault_find p95Ms=${result.scale.p95Ms} >= 30ms`);
  assert.equal(result.scale.ok, true, "5,000-note adversarial scale gate must pass");
  assert.equal(result.ok, true);
});
