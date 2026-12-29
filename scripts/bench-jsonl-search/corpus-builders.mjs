import path from "node:path";
import { DEFAULTS, deepMerge } from "../../src/constants.js";
import { AgentUsage } from "../../src/tracking/readers.js";
import { isPathExcluded } from "../../src/core/memory-query-core.js";

export function makeUsage(agent) {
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
    projectName: (cwd) => (cwd ? path.basename(cwd) : ""),
    inferWorkspaceRoot: (cwd) => cwd || "",
  };
  return { usage, ctx };
}

export function buildClaudeCorpus(baseMs, sessions = 20, turnsPerSession = 25) {
  const lines = [];
  let expectedOut = 0;
  let expectedFresh = 0;
  let expectedCached = 0;
  let expectedPrompts = 0;

  for (let s = 0; s < sessions; s++) {
    const sid = `claude-bench-${s}`;
    const cwd = `/repo/proj-${s % 4}`;
    lines.push(JSON.stringify({ type: "custom-title", sessionId: sid, customTitle: `Claude Bench ${s}` }));
    for (let t = 0; t < turnsPerSession; t++) {
      const tsUser = new Date(baseMs + (s * 2000 + t * 2) * 1000).toISOString();
      const tsAsst = new Date(baseMs + (s * 2000 + t * 2 + 1) * 1000).toISOString();
      const out = 120 + (t % 7) * 10;
      const fresh = 300 + (s % 5) * 40;
      const cached = 1000 + t * 25;
      expectedOut += out;
      expectedFresh += fresh;
      expectedCached += cached;
      expectedPrompts += 1;

      lines.push(JSON.stringify({
        type: "user",
        sessionId: sid,
        cwd,
        entrypoint: "cli",
        uuid: `u-${s}-${t}`,
        timestamp: tsUser,
        message: { role: "user", content: `Analyze module ${t} for benchmark session ${s} with esbuild sqlite.` },
      }));
      lines.push(JSON.stringify({
        type: "assistant",
        sessionId: sid,
        cwd,
        entrypoint: "cli",
        uuid: `a-${s}-${t}`,
        requestId: `req-${s}-${t}`,
        timestamp: tsAsst,
        message: {
          id: `msg-${s}-${t}`,
          model: "claude-sonnet-4-5",
          stop_reason: t % 3 === 2 ? "end_turn" : "tool_use",
          content: [
            { type: "tool_use", id: `tu-${s}-${t}`, name: "Read", input: { file_path: `${cwd}/src/f${t}.js` } },
            { type: "text", text: `Completed inspection of module ${t} in session ${s}.` },
          ],
          usage: {
            output_tokens: out,
            input_tokens: fresh,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: cached,
          },
        },
      }));
    }
  }
  return {
    lines,
    expected: { sessions, out: expectedOut, fresh: expectedFresh, cached: expectedCached, prompts: expectedPrompts },
  };
}

export function buildCodexCorpus(baseMs, sessions = 20, turnsPerSession = 25) {
  const sessionLines = [];
  let expectedOut = 0;
  let expectedFresh = 0;
  let expectedCached = 0;
  let expectedPrompts = 0;

  for (let s = 0; s < sessions; s++) {
    const sid = `codex-bench-${s}`;
    const cwd = `/repo/codex-${s % 4}`;
    const lines = [
      JSON.stringify({ type: "session_meta", payload: { id: sid, cwd, originator: "codex_cli_rs" } }),
      JSON.stringify({ type: "turn_context", payload: { model: "gpt-5-codex" } }),
    ];
    let cumOut = 0;
    let cumFresh = 0;
    let cumCached = 0;

    for (let t = 0; t < turnsPerSession; t++) {
      const tsBase = baseMs + (s * 2000 + t * 3) * 1000;
      const out = 90 + (t % 5) * 15;
      const fresh = 250 + (s % 3) * 30;
      const cached = 600 + t * 20;
      cumOut += out;
      cumFresh += fresh;
      cumCached += cached;
      expectedOut += out;
      expectedFresh += fresh;
      expectedCached += cached;
      expectedPrompts += 1;

      lines.push(JSON.stringify({
        type: "response_item",
        timestamp: new Date(tsBase).toISOString(),
        payload: {
          type: "message",
          role: "user",
          content: [{ type: "input_text", text: `Refactor codex worker ${t} for session ${s}` }],
        },
      }));
      lines.push(JSON.stringify({
        type: "response_item",
        timestamp: new Date(tsBase + 500).toISOString(),
        payload: {
          type: "function_call",
          name: "exec_command",
          arguments: JSON.stringify({ cmd: `node scripts/check-${t}.mjs` }),
        },
      }));
      lines.push(JSON.stringify({
        type: "event_msg",
        timestamp: new Date(tsBase + 1000).toISOString(),
        payload: {
          type: "token_count",
          info: {
            total_token_usage: {
              output_tokens: cumOut,
              input_tokens: cumFresh + cumCached,
              cached_input_tokens: cumCached,
            },
          },
        },
      }));
      lines.push(JSON.stringify({
        type: "event_msg",
        timestamp: new Date(tsBase + 1500).toISOString(),
        payload: { type: "task_complete" },
      }));
    }
    sessionLines.push({ sid, lines });
  }
  return {
    sessionLines,
    totalLines: sessionLines.reduce((acc, item) => acc + item.lines.length, 0),
    expected: { sessions, out: expectedOut, fresh: expectedFresh, cached: expectedCached, prompts: expectedPrompts },
  };
}

export function buildFtsCorpus(docCount = 300, deltaCount = 15) {
  const entries = {};
  const rawMap = new Map();
  const excludedDirs = ["PrivateVault"];
  const now = 1790000000000;

  for (let i = 0; i < docCount; i++) {
    const isPrivate = i % 30 === 0;
    const isExcluded = i % 40 === 1;
    const rel = isExcluded ? `PrivateVault/excl-${i}.md` : `notes/doc-${i}.md`;
    if (isPathExcluded(rel, excludedDirs)) continue;
    const topic = i % 5 === 0 ? "增量倒排索引" : i % 5 === 1 ? "windows路径规范化" : i % 5 === 2 ? "sqlite事务隔离" : "常规研发记录";
    const body = isPrivate
      ? `---\nprivate: true\n---\n绝密私钥 SECRET_BENCH_${i} ${topic}`
      : `# 笔记 ${i}\n\n主题：${topic}\n\n正文包含 esbuild 构建与跨平台兼容细则，编号 doc-token-${i}。`;
    entries[rel] = {
      name: `doc-${i}`,
      def: `${topic}说明`,
      domain: "engineering",
      tags: ["bench", i % 2 === 0 ? "sqlite" : "windows"],
      headings: [{ title: "设计要点" }],
      mtimeMs: now + i,
      size: body.length,
      private: isPrivate,
      isGenerated: false,
    };
    rawMap.set(rel, body);
  }

  const hotEntries = { ...entries };
  const hotRawMap = new Map();
  const entryKeys = Object.keys(entries).filter((k) => !entries[k].private);
  for (let i = 0; i < deltaCount; i++) {
    const rel = entryKeys[i];
    const nextBody = `# 笔记更新 ${i}\n\n主题：增量热同步基准\n\n已修改内容 doc-hot-${i} sqlite事务隔离 增量倒排索引。`;
    hotEntries[rel] = {
      ...entries[rel],
      mtimeMs: now + 100000 + i,
      size: nextBody.length,
    };
    hotRawMap.set(rel, nextBody);
  }

  const queries = [
    "增量倒排索引",
    "windows路径规范化",
    "sqlite事务隔离",
    "esbuild 构建",
    "doc-token-42",
    "SECRET_BENCH_0",
    "增量热同步基准",
  ];

  return {
    entries,
    rawMap,
    hotEntries,
    hotRawMap,
    deltaCount,
    queries,
    excludedDirs,
  };
}

export function buildMemoryCorpus(count = 240) {
  const entries = [];
  for (let i = 0; i < count; i++) {
    const isPrivate = i % 24 === 0;
    const isRejected = i % 20 === 1;
    const topic = i % 6 === 0
      ? "修改日志解析规则后必须递增 USAGE_CACHE_VERSION 避免旧缓存污染 sqlite"
      : i % 6 === 1
        ? "Windows 路径比较必须使用归一化与 pathKey 处理盘符大小写"
        : i % 6 === 2
          ? "esbuild 打包插件时必须保留 obsidian 为 external 防止运行报错"
          : `通用工程记录 #${i} 讨论代码审查与常规测试巡检流程`;
    entries.push({
      id: `mem-bench-${i}`,
      kind: i % 3 === 0 ? "lesson" : i % 3 === 1 ? "fact" : "preference",
      type: i % 3 === 0 ? "项目经验" : i % 3 === 1 ? "事实" : "偏好",
      state: isRejected ? "已拒绝" : "有效",
      private: isPrivate,
      verified: i % 2 === 0,
      project: i % 4 === 0 ? "agent-deck" : "",
      domain: i % 2 === 0 ? "engineering" : "cross-platform",
      date: "2026-10-15",
      tags: i % 3 === 0 ? ["sqlite", "cache"] : i % 3 === 1 ? ["windows", "path"] : ["esbuild"],
      text: isPrivate ? `私密令牌 SECRET_MEM_${i} sqlite windows esbuild` : topic,
    });
  }
  const queries = [
    "排查 sqlite 缓存与 USAGE_CACHE_VERSION",
    "处理 windows 路径盘符大小写兼容",
    "检查 esbuild external 打包配置",
    "SECRET_MEM_0",
  ];
  return { entries, queries };
}
