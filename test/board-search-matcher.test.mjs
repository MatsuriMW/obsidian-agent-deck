import assert from "node:assert/strict";
import { test } from "node:test";
import {
  buildItemSearchHaystack,
  extractMatchSnippet,
  matchBoardSearchItem,
  matchSearchTokens,
  tokenizeBoardQuery,
} from "../src/core/board-search-matcher.js";

test("tokenizeBoardQuery and matchSearchTokens perform case-insensitive whitespace AND matching across CJK and Latin", () => {
  assert.deepEqual(tokenizeBoardQuery("  Auth   缓存  PR#12 "), ["auth", "缓存", "pr#12"]);
  assert.deepEqual(tokenizeBoardQuery("   "), []);

  assert.equal(matchSearchTokens("Anything", []), true);
  assert.equal(matchSearchTokens("Fix OAuth 缓存失效", ["oauth", "缓存"]), true);
  assert.equal(matchSearchTokens(["Title: Auth", "Note: 缓存失效"], ["auth", "缓存"]), true);
  assert.equal(matchSearchTokens("Fix OAuth only", ["oauth", "缓存"]), false);
  assert.equal(matchSearchTokens("", ["oauth"]), false);
});

test("extractMatchSnippet prefers full-token lines, strips comments/block-ids, and centers clipped window", () => {
  const lines = [
    "Unrelated header line",
    "Only mentions alpha here",
    "Detailed note mentioning alpha and beta together <!-- ad-turn:1:1 --> ^ad-abc123",
  ];
  const snip = extractMatchSnippet(lines, ["alpha", "beta"], 80);
  assert.equal(snip, "Detailed note mentioning alpha and beta together");
  assert.equal(snip.includes("^ad-abc123"), false);
  assert.equal(snip.includes("<!--"), false);

  const longLine = `${"前缀描述信息".repeat(15)} 关键错误 timeout_504 ${"后续日志内容".repeat(15)}`;
  const clipped = extractMatchSnippet(longLine, ["timeout_504"], 40);
  assert.ok(clipped.includes("timeout_504"));
  assert.ok(clipped.startsWith("…") && clipped.endsWith("…"));
  assert.equal(extractMatchSnippet(["foo"], ["bar"]), "");
});

test("matchBoardSearchItem matches tasks, sessions, /btw, and Dream memories uniformly", () => {
  const taskItem = {
    key: "t1",
    title: "Refactor ruler",
    recordLines: ["💬 Verified SQLite cache invalidation ^ad-1"],
    projectName: "Alpha",
    agent: "codex",
  };
  const hitTask = matchBoardSearchItem(taskItem, tokenizeBoardQuery("sqlite alpha"));
  assert.equal(hitTask.matched, true);
  assert.ok(hitTask.snippet.includes("SQLite"));

  const btwItem = {
    key: "btw:1",
    kind: "btw",
    ask: "Why does Safari reject regex lookbehind?",
    said: "WebKit < 16.4 lacked lookbehind support.",
  };
  const hitBtw = matchBoardSearchItem(btwItem, tokenizeBoardQuery("safari lookbehind"));
  assert.equal(hitBtw.matched, true);
  assert.ok(hitBtw.snippet.includes("Safari"));

  const memItem = {
    key: "memory:m-1",
    kind: "memory",
    text: "Never fabricate mtime for undated project backlog tasks",
    tags: ["honesty", "timestamp"],
  };
  const hitMem = matchBoardSearchItem(memItem, tokenizeBoardQuery("mtime honesty"));
  assert.equal(hitMem.matched, true);
  assert.ok(buildItemSearchHaystack(memItem).includes("honesty"));
  assert.equal(matchBoardSearchItem(memItem, tokenizeBoardQuery("nonexistent")).matched, false);
});
