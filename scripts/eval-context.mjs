#!/usr/bin/env node
// Offline evaluation suite for Agent Deck's context engine:
// 1) Memory recall, precision, budget & privacy-gate compliance
// 2) Harness zero-silent-loss & privacy boundary integrity
// 3) ContextBundle KV-cache prefix stability across follow-up turns

import { pathToFileURL } from "node:url";

import {
  evalHarnessIntegrity,
  evalMemoryRetrieval,
  evalP0ProfileAndAlias,
  evalP1ExtendsAndEventDate,
  evalPrefixCacheStability,
  evalPromptHygiene,
  evalVaultFts,
  evalWeightedBudgetAndEntryMap,
} from "./eval-context/memory-and-harness.mjs";
import {
  evalLongRangeBenchmark,
  evalScaleAdversarialBenchmark,
} from "./eval-context/scale-and-long-range.mjs";
import {
  evalEvidenceVerification,
  evalMcpV2Suite,
  evalOrthogonalAndAntiSaturation,
} from "./eval-context/evidence-and-mcp.mjs";

export async function runContextEval({ includeScale = true } = {}) {
  const memory = evalMemoryRetrieval();
  const harness = await evalHarnessIntegrity();
  const cache = evalPrefixCacheStability();
  const hygiene = evalPromptHygiene();
  const budget = await evalWeightedBudgetAndEntryMap();
  const fts = evalVaultFts();
  const p0 = evalP0ProfileAndAlias();
  const p1 = evalP1ExtendsAndEventDate();
  const longRange = evalLongRangeBenchmark();
  const scale = includeScale ? evalScaleAdversarialBenchmark() : { ok: true, skipped: true };
  const evidence = evalEvidenceVerification();
  const orthogonal = evalOrthogonalAndAntiSaturation();
  const mcpV2 = evalMcpV2Suite();

  const ok =
    memory.recall >= 0.9 &&
    memory.precision >= 0.8 &&
    memory.privacyLeaks === 0 &&
    memory.budgetViolations === 0 &&
    memory.orderMismatches === 0 &&
    harness.passed === harness.total &&
    harness.privacyLeaks === 0 &&
    harness.silentLosses === 0 &&
    cache.driftCount === 0 &&
    hygiene.ok &&
    budget.ok &&
    fts.ok &&
    p0.ok &&
    p1.ok &&
    longRange.ok &&
    scale.ok &&
    evidence.ok &&
    orthogonal.ok &&
    mcpV2.ok;

  return { ok, memory, harness, cache, hygiene, budget, fts, p0, p1, longRange, scale, evidence, orthogonal, mcpV2 };
}

const isCli = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isCli) {
  const res = await runContextEval();
  console.log(JSON.stringify(res, null, 2));
  if (!res.ok) process.exit(1);
}
