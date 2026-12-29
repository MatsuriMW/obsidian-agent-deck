#!/usr/bin/env node
// Brendan Gregg's 7-question benchmark for Agent Deck's JSONL ingestors, SQLite FTS5 index, and memory recall.
// Pure statistical and checklist helpers are exported for unit testing without triggering the CLI runner.

import path from "node:path";
import { fileURLToPath } from "node:url";

import { parseCliArgs, printHuman } from "./bench-jsonl-search/stats-and-checklist.mjs";
import { runBenchmark } from "./bench-jsonl-search/runners.mjs";

export {
  evaluateChecklist,
  iqr,
  median,
  p95,
  parseCliArgs,
  quantile,
  summarizeSamples,
} from "./bench-jsonl-search/stats-and-checklist.mjs";
export { runBenchmark } from "./bench-jsonl-search/runners.mjs";

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));
if (isCli) {
  const opts = parseCliArgs(process.argv.slice(2));
  const report = runBenchmark(opts);
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHuman(report);
  }
  if (!report.checklist.ok || report.errors > 0) {
    process.exitCode = 1;
  }
}
