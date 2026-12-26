import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { createMcpServer } from "../scripts/memory-mcp.mjs";

const MCP_SCRIPT = path.join(import.meta.dirname, "..", "scripts", "memory-mcp.mjs");

function makeTestVault() {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-mcp-"));
  fs.mkdirSync(path.join(vault, ".obsidian", "plugins", "agent-deck", "scripts"), { recursive: true });
  fs.writeFileSync(
    path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json"),
    JSON.stringify({
      dream: { dir: "Agent Deck/记忆" },
      delegate: { excludedDirs: ["私密"] },
    }),
  );
  const memDir = path.join(vault, "Agent Deck", "记忆");
  fs.mkdirSync(memDir, { recursive: true });
  fs.writeFileSync(
    path.join(memDir, "2026-11-20-stock.md"),
    [
      "---",
      "id: m-stock",
      'title: "用户在 A 股投资中不买红利股与国内消费板块，认为科技才是长期方向"',
      "kind: preference",
      "type: 偏好",
      "state: 有效",
      "verified: true",
      "date: 2026-11-20",
      "sources:",
      '  - "[[日记/2026_11_20#^mem-11223344]]"',
      "---",
      "",
      "用户在 A 股投资中不买红利股与国内消费板块，认为科技才是长期方向",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(memDir, "2026-11-21-deck.md"),
    [
      "---",
      "id: m-deck",
      'title: "Agent Deck 打包构建时必须保留 obsidian 为 external 依赖"',
      "kind: lesson",
      "type: 项目经验",
      "project: agent-deck",
      "tags:",
      '  - "esbuild"',
      '  - "打包"',
      "state: 有效",
      "date: 2026-11-21",
      "---",
      "",
      "Agent Deck 打包构建时必须保留 obsidian 为 external 依赖",
      "",
    ].join("\n"),
  );
  fs.writeFileSync(
    path.join(memDir, "2026-11-22-secret.md"),
    [
      "---",
      "id: m-secret",
      'title: "秘密 API Key sk-secret"',
      "kind: fact",
      "state: 有效",
      "private: true",
      "date: 2026-11-22",
      "---",
      "",
      "秘密 API Key sk-secret",
      "",
    ].join("\n"),
  );
  return vault;
}

function sendJsonlStdio(scriptArgs, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_SCRIPT, ...scriptArgs], { stdio: ["pipe", "pipe", "pipe"] });
    let out = "", err = "";
    const responses = [];
    child.stdout.on("data", (d) => {
      out += d.toString("utf8");
      const lines = out.split("\n");
      out = lines.pop();
      for (const line of lines) if (line.trim()) responses.push(JSON.parse(line));
      if (responses.length >= messages.filter((m) => m.id != null).length) child.kill();
    });
    child.stderr.on("data", (d) => { err += d.toString("utf8"); });
    child.on("error", reject);
    child.on("close", () => resolve({ responses, err }));
    for (const msg of messages) child.stdin.write(JSON.stringify(msg) + "\n");
    child.stdin.end();
  });
}

function sendLspStdio(scriptArgs, messages) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [MCP_SCRIPT, ...scriptArgs], { stdio: ["pipe", "pipe", "pipe"] });
    let buf = Buffer.alloc(0);
    const responses = [];
    const expected = messages.filter((m) => m.id != null).length;
    child.stdout.on("data", (d) => {
      buf = Buffer.concat([buf, d]);
      for (;;) {
        const sep = buf.indexOf("\r\n\r\n");
        if (sep < 0) break;
        const header = buf.subarray(0, sep).toString("utf8");
        const len = Number(/Content-Length:\s*(\d+)/i.exec(header)?.[1] || 0);
        if (buf.length < sep + 4 + len) break;
        const body = buf.subarray(sep + 4, sep + 4 + len).toString("utf8");
        buf = buf.subarray(sep + 4 + len);
        responses.push(JSON.parse(body));
      }
      if (responses.length >= expected) child.kill();
    });
    child.on("error", reject);
    child.on("close", () => resolve(responses));
    for (const msg of messages) {
      const json = Buffer.from(JSON.stringify(msg), "utf8");
      child.stdin.write(`Content-Length: ${json.length}\r\n\r\n`);
      child.stdin.write(json);
    }
    child.stdin.end();
  });
}

test("memory-mcp: newline JSON stdio 跑通 initialize / tools/list / context_brief / search / inspect / resources / prompts", async () => {
  const vault = makeTestVault();
  try {
    const { responses, err } = await sendJsonlStdio(["--vault", vault], [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", clientInfo: { name: "test-client", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "context_brief", arguments: { mode: "index" } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "memory_search", arguments: { query: "A股 投资偏好" } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "memory_inspect", arguments: { ref: "2026-11-22-secret" } } },
      { jsonrpc: "2.0", id: 6, method: "resources/read", params: { uri: "memory://index" } },
      { jsonrpc: "2.0", id: 7, method: "resources/templates/list" },
      { jsonrpc: "2.0", id: 8, method: "prompts/list" },
    ]);
    assert.equal(err, "");
    assert.equal(responses.length, 8);
    assert.equal(responses[0].result.serverInfo.name, "agent-deck-memory");
    assert.equal(responses[0].result.serverInfo.version, "30");
    assert.ok(responses[0].result.instructions.length > 0 && responses[0].result.instructions.length <= 300);
    assert.deepEqual(responses[1].result.tools.map((t) => t.name), [
      "context_brief", "memory_search", "memory_inspect",
      "vault_find", "vault_read", "vault_related",
    ]);
    assert.ok(responses[1].result.tools.every((t) => t.annotations?.readOnlyHint === true));
    assert.match(responses[2].result.content[0].text, /共 2 条有效记忆（已确认 1 条）/);
    assert.match(responses[3].result.content[0].text, /A 股投资/);
    const searchIdMatch = /ID：(m-[a-z0-9-]+)/i.exec(responses[3].result.content[0].text);
    assert.ok(searchIdMatch, "memory_search output should expose ID：m-... for memory_inspect chaining");
    const chain = await sendJsonlStdio(["--vault", vault], [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: "2025-03-26", clientInfo: { name: "test-client", version: "1" } } },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "memory_inspect", arguments: { ref: searchIdMatch[1] } } },
    ]);
    assert.equal(Boolean(chain.responses[1].result.isError), false);
    assert.match(chain.responses[1].result.content[0].text, /A 股投资/);
    assert.match(responses[4].result.content[0].text, /暂无连接到/);
    assert.ok(!responses[4].result.content[0].text.includes("sk-secret"), "private:true 记忆禁止被 memory_inspect 读出");
    assert.match(responses[5].result.contents[0].text, /agent-deck/);
    assert.ok(!responses[5].result.contents[0].text.includes("sk-secret"));
    assert.ok(responses[6].result.resourceTemplates.some((r) => r.uriTemplate === "handoff://task/{task_ref}"));
    assert.ok(responses[7].result.prompts.some((p) => p.name === "resume-task"));
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test("memory-mcp: Content-Length LSP 帧传输与默认只读拒绝写入", async () => {
  const vault = makeTestVault();
  try {
    const responses = await sendLspStdio(["--vault", vault], [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "memory_search", arguments: { query: "插件打包构建", project: "agent-deck" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "memory_propose", arguments: { text: "不应在只读模式下写入", kind: "fact" } } },
    ]);
    assert.equal(responses.length, 3);
    assert.match(responses[1].result.content[0].text, /esbuild|obsidian/);
    assert.equal(responses[2].result.isError, true, "未传 --allow-write 时拒绝写入");
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test("memory-mcp: --allow-write 支持 memory_propose 写入未确认候选并自动去重", async () => {
  const vault = makeTestVault();
  try {
    const srv = createMcpServer({ vault, allowWrite: true });
    assert.ok(srv.tools.some((t) => t.name === "memory_propose"));
    const res1 = srv.handleRequest({
      jsonrpc: "2.0",
      id: 10,
      method: "tools/call",
      params: {
        name: "memory_propose",
        arguments: { text: "MCP 写入的候选经验应在 Obsidian 中审阅确认", kind: "lesson", project: "agent-deck", tags: ["mcp"] },
      },
    });
    assert.equal(res1.result.isError, undefined);
    assert.match(res1.result.content[0].text, /已写入候选记忆/);

    const res2 = srv.handleRequest({
      jsonrpc: "2.0",
      id: 11,
      method: "tools/call",
      params: {
        name: "memory_propose",
        arguments: { text: "MCP 写入的候选经验应在 Obsidian 中审阅确认", kind: "lesson" },
      },
    });
    assert.match(res2.result.content[0].text, /已存在相同记忆/);

    // verify OKF trust/stale filters and log.md exclusion
    fs.writeFileSync(path.join(vault, "Agent Deck/记忆/log.md"), "# 记忆变更日志\n\n## 2026-11-26\n- **Creation**：测试\n");
    fs.writeFileSync(
      path.join(vault, "Agent Deck/记忆/2020-01-01-stale.md"),
      "---\nid: m-stale\ntitle: \"过期的旧打包方案\"\nkind: lesson\nstate: 有效\nstale_after: 2020-01-01\ndate: 2020-01-01\n---\n\n过期的旧打包方案\n",
    );
    const defaultSearch = srv.handleRequest({
      jsonrpc: "2.0",
      id: 12,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "打包方案" } },
    });
    assert.ok(!defaultSearch.result.content[0].text.includes("过期的旧打包方案"));
    const staleSearch = srv.handleRequest({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "打包方案", include_stale: true } },
    });
    assert.match(staleSearch.result.content[0].text, /已过复核期/);
    const idxOut = srv.handleRequest({ jsonrpc: "2.0", id: 14, method: "tools/call", params: { name: "context_brief", arguments: { mode: "index" } } });
    assert.ok(!idxOut.result.content[0].text.includes("记忆变更日志"));

    // verify memory_inspect graph mode & short_title propose
    const propGraph = srv.handleRequest({
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: {
        name: "memory_propose",
        arguments: {
          text: "图谱短命名与概念边结合后可直接零向量检索",
          short_title: "图谱零向量检索",
          kind: "lesson",
          project: "agent-deck",
          project_link: "[[Agent Deck]]",
          concepts: ["[[KnowledgeGraph]]"],
        },
      },
    });
    assert.match(propGraph.result.content[0].text, /图谱零向量检索\.md/);
    const gHidden = srv.handleRequest({
      jsonrpc: "2.0",
      id: 160,
      method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: "KnowledgeGraph" } },
    });
    assert.ok(!gHidden.result.content[0].text.includes("图谱零向量检索"), "未审阅 status: proposed 提案默认不进入 memory_inspect");
    const gRes = srv.handleRequest({
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: "KnowledgeGraph", include_proposed: true } },
    });
    assert.match(gRes.result.content[0].text, /图谱零向量检索/);

    // verify ASSET_VERSION alignment & archive retrieval
    const { ASSET_VERSION: mcpVer } = await import("../scripts/memory-mcp.mjs");
    const { MEMORY_MCP_ASSET_VERSION } = await import("../src/constants.js");
    assert.equal(mcpVer, MEMORY_MCP_ASSET_VERSION);

    const archDir = path.join(vault, "Agent Deck", "记忆", "archive");
    fs.mkdirSync(archDir, { recursive: true });
    fs.writeFileSync(
      path.join(archDir, "旧版MCP归档记忆.md"),
      "---\nid: m-mcp-arch\ntitle: \"已归档的旧 MCP 打包方案\"\nkind: lesson\nstate: 已被替代\nstatus: deprecated\ndate: 2025-02-01\n---\n\n已归档的旧 MCP 打包方案\n",
    );
    const idxArch = srv.handleRequest({ jsonrpc: "2.0", id: 17, method: "tools/call", params: { name: "context_brief", arguments: { mode: "index" } } });
    assert.match(idxArch.result.content[0].text, /已归档 1 条/);
    assert.match(idxArch.result.content[0].text, /待审提案 2/);
    const searchArch = srv.handleRequest({
      jsonrpc: "2.0",
      id: 18,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "旧 MCP 打包方案", include_inactive: true } },
    });
    assert.match(searchArch.result.content[0].text, /\[已归档\]/);
    const searchStaleArch = srv.handleRequest({
      jsonrpc: "2.0",
      id: 20,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "旧 MCP 打包方案", include_stale: true } },
    });
    assert.doesNotMatch(searchStaleArch.result.content[0].text, /\[已归档\]/, "include_stale 只放行过期有效条，不混入归档历史");

    // A3: memory_propose 写入 status: proposed + ai-derived，默认不进入搜索/提示词，显式 include_proposed 可查，log.md 有记录
    const logContent = fs.readFileSync(path.join(vault, "Agent Deck/记忆/log.md"), "utf8");
    assert.match(logContent, /MCP-Propose/);
    const hiddenByDefault = srv.handleRequest({
      jsonrpc: "2.0",
      id: 210,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "审阅确认", trust: "ai" } },
    });
    assert.ok(!hiddenByDefault.result.content[0].text.includes("MCP 写入的候选经验应在 Obsidian 中审阅确认"), "未确认 status: proposed 默认隔离");
    const aiSearch = srv.handleRequest({
      jsonrpc: "2.0",
      id: 21,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "审阅确认", trust: "ai", include_proposed: true } },
    });
    assert.ok(aiSearch.result.content[0].text.includes("MCP 写入的候选经验应在 Obsidian 中审阅确认"), "include_proposed: true 时 MCP 写入应归入 ai 可信层级");
    const readArch = srv.handleRequest({
      jsonrpc: "2.0",
      id: 19,
      method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: "旧版MCP归档记忆" } },
    });
    assert.match(readArch.result.content[0].text, /已归档的旧 MCP 打包方案/);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test("memory-mcp: vault_find / vault_outline / vault_read / vault_related 在纯 .outline-journal 库与隐私/锚点边界下正常工作", async () => {
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), "ad-oj-mcp-"));
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-oj-idx-"));
  try {
    fs.mkdirSync(path.join(vault, ".outline-journal", "plugins", "agent-deck"), { recursive: true });
    fs.writeFileSync(
      path.join(vault, ".outline-journal", "plugins", "agent-deck", "data.json"),
      JSON.stringify({ dream: { dir: "Agent Deck/记忆" }, delegate: { excludedDirs: ["机密目录"] } }),
    );
    fs.mkdirSync(path.join(vault, "Concepts"), { recursive: true });
    fs.mkdirSync(path.join(vault, "日记"), { recursive: true });
    fs.mkdirSync(path.join(vault, "机密目录"), { recursive: true });

    fs.writeFileSync(
      path.join(vault, "Concepts", "ContextLayer.md"),
      "---\ntype: 概念\ndef: 面向多 Agent 的本地上下文层\ndomain: \"[[架构领域]]\"\nfather: \"[[架构领域]]\"\naliases: [上下文层]\n---\n\n",
    );
    fs.writeFileSync(
      path.join(vault, "Concepts", "架构领域.md"),
      "---\ntype: 领域\ndef: 系统架构主干\n---\n\n# 总览\n架构总览正文。\n\n## 分层规则\n- 第一条规则 ^rule-1\n  - 补充细节\n",
    );
    fs.writeFileSync(
      path.join(vault, "日记", "2026_11_26.md"),
      "- [[ContextLayer]] 的核心是结构优先与增量索引 ^mem-ctx1\n  - 下级细节补充\n- 第1轮：**任务**：测试；**结论**：[[ContextLayer]] 内部回声不应被当成反链\n",
    );
    fs.writeFileSync(
      path.join(vault, "机密目录", "secret.md"),
      "---\naliases: [ContextLayerSecret]\n---\n绝密正文 SK_DO_NOT_LEAK\n",
    );
    fs.writeFileSync(
      path.join(vault, "Concepts", "私密概念.md"),
      "---\nprivate: true\n---\n私密正文 DO_NOT_EXPOSE\n",
    );

    const { responses, err } = await sendJsonlStdio(["--vault", vault, "--index-dir", indexDir], [
      { jsonrpc: "2.0", id: 1, method: "initialize", params: {} },
      { jsonrpc: "2.0", id: 2, method: "tools/call", params: { name: "vault_find", arguments: { query: "上下文层" } } },
      { jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "vault_read", arguments: { ref: "架构领域", mode: "outline" } } },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "vault_read", arguments: { ref: "ContextLayer" } } },
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "vault_read", arguments: { ref: "架构领域#^rule-1" } } },
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "vault_read", arguments: { ref: "架构领域#^missing" } } },
      { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "vault_read", arguments: { ref: "私密概念" } } },
      { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "vault_related", arguments: { ref: "架构领域" } } },
    ]);
    assert.equal(err, "");
    assert.equal(responses.length, 8);
    assert.match(responses[1].result.content[0].text, /ContextLayer/);
    assert.ok(!responses[1].result.content[0].text.includes("SK_DO_NOT_LEAK"));
    assert.match(responses[2].result.content[0].text, /## 分层规则/);
    assert.match(responses[2].result.content[0].text, /\^rule-1/);
    assert.match(responses[3].result.content[0].text, /面向多 Agent 的本地上下文层/);
    assert.match(responses[3].result.content[0].text, /强信号/);
    assert.ok(!responses[3].result.content[0].text.includes("内部回声不应被当成反链"));
    assert.match(responses[4].result.content[0].text, /第一条规则/);
    assert.match(responses[4].result.content[0].text, /补充细节/);
    assert.equal(responses[5].result.isError, true, "缺失块号必须报错，不得静默退回开头");
    assert.equal(responses[6].result.isError, true, "private:true 笔记必须禁止读取");
    assert.match(responses[7].result.content[0].text, /ContextLayer/);
    assert.match(responses[7].result.content[0].text, /子概念/);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("memory-mcp: toolsMode='memory-only' 动态切换暴露工具并按 excludeAiLogs 控制 AI 记录默认可见性", async () => {
  const { createMcpServer: createCoreMcpServer } = await import("../src/context-core/mcp.js");
  const vault = makeTestVault();
  const indexDir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-mcp-dyn-idx-"));
  const cfgPath = path.join(vault, ".obsidian", "plugins", "agent-deck", "data.json");
  try {
    fs.mkdirSync(path.join(vault, "日记"), { recursive: true });
    fs.writeFileSync(
      path.join(vault, "日记", "2026_11_27.md"),
      "- TODO 手写条 ^u1\n  - 💬 AI 自动日志：MCP_DYNAMIC_AI_LINE\n",
    );

    // 1. memory-only hides vault_* tools dynamically and blocks direct calls
    fs.writeFileSync(cfgPath, JSON.stringify({
      dream: { dir: "Agent Deck/记忆", mcp: { toolsMode: "memory-only", excludeAiLogs: true } },
    }));
    const srv = createCoreMcpServer({ vault, allowWrite: false, configDir: ".obsidian", indexDir });
    const list1 = srv.handleRequest({ jsonrpc: "2.0", id: 1, method: "tools/list", params: {} });
    assert.equal(list1.result.tools.length, 3);
    assert.ok(list1.result.tools.every((t) => t.name === "context_brief" || t.name.startsWith("memory_")));

    const blockedCall = srv.handleRequest({
      jsonrpc: "2.0",
      id: 2,
      method: "tools/call",
      params: { name: "vault_find", arguments: { query: "手写" } },
    });
    assert.equal(blockedCall.result.isError, true);
    assert.match(blockedCall.result.content[0].text, /仅长期记忆/);

    // 2. Switching toolsMode -> all & excludeAiLogs -> false takes effect without server restart
    fs.writeFileSync(cfgPath, JSON.stringify({
      dream: { dir: "Agent Deck/记忆", mcp: { toolsMode: "all", excludeAiLogs: false } },
    }));
    const list2 = srv.handleRequest({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} });
    assert.equal(list2.result.tools.length, 6);
    assert.ok(list2.result.tools.some((t) => t.name === "vault_find"));

    const findAi = srv.handleRequest({
      jsonrpc: "2.0",
      id: 4,
      method: "tools/call",
      params: { name: "vault_find", arguments: { query: "MCP_DYNAMIC_AI_LINE" } },
    });
    assert.match(findAi.result.content[0].text, /2026_11_27/);

    const readDefaultAi = srv.handleRequest({
      jsonrpc: "2.0",
      id: 5,
      method: "tools/call",
      params: { name: "vault_read", arguments: { ref: "日记/2026_11_27" } },
    });
    assert.match(readDefaultAi.result.content[0].text, /MCP_DYNAMIC_AI_LINE/);

    const readOverrideFalse = srv.handleRequest({
      jsonrpc: "2.0",
      id: 6,
      method: "tools/call",
      params: { name: "vault_read", arguments: { ref: "日记/2026_11_27", include_ai_logs: false } },
    });
    assert.ok(!readOverrideFalse.result.content[0].text.includes("MCP_DYNAMIC_AI_LINE"));
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
    fs.rmSync(indexDir, { recursive: true, force: true });
  }
});

test("memory-mcp B8: Content-Type 先行的 LSP 帧头也能正常解码响应", async () => {
  const { spawn } = await import("node:child_process");
  const vault = makeTestVault();
  try {
    const reqMsg = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} });
    const reqBuf = Buffer.from(reqMsg, "utf8");
    const frame = Buffer.concat([
      Buffer.from(`Content-Type: application/vscode-jsonrpc; charset=utf-8\r\nContent-Length: ${reqBuf.length}\r\n\r\n`, "utf8"),
      reqBuf,
    ]);
    const responses = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [MCP_SCRIPT, "--vault", vault], { stdio: ["pipe", "pipe", "pipe"] });
      let buf = Buffer.alloc(0);
      const out = [];
      child.stdout.on("data", (d) => {
        buf = Buffer.concat([buf, d]);
        const sep = buf.indexOf("\r\n\r\n");
        if (sep >= 0) {
          const hdr = buf.subarray(0, sep).toString("utf8");
          const len = Number(/Content-Length:\s*(\d+)/i.exec(hdr)?.[1] || 0);
          if (buf.length >= sep + 4 + len) {
            out.push(JSON.parse(buf.subarray(sep + 4, sep + 4 + len).toString("utf8")));
            child.kill();
          }
        }
      });
      child.on("error", reject);
      child.on("close", () => resolve(out));
      child.stdin.write(frame);
      child.stdin.end();
    });
    assert.equal(responses.length, 1);
    assert.equal(responses[0].error, undefined);
    assert.equal(responses[0].result.serverInfo.name, "agent-deck-memory");
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});

test("memory-mcp P0: memory_profile、memory://profile、别名扩展检索与 with_source 原文摘录", () => {
  const vault = makeTestVault();
  try {
    const memDir = path.join(vault, "Agent Deck", "记忆");
    const today = new Date().toISOString().slice(0, 10);
    fs.writeFileSync(
      path.join(memDir, "always-pref.md"),
      [
        "---",
        "id: m-always",
        'title: "所有回复默认直接先给结论"',
        "kind: preference",
        "state: 有效",
        "verified: true",
        "always_inject: true",
        `date: ${today}`,
        "---",
        "",
        "所有回复默认直接先给结论",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(memDir, "always-unverified.md"),
      [
        "---",
        "id: m-always-unv",
        'title: "未确认条目即使标注 always_inject 也不进常驻"',
        "kind: preference",
        "state: 有效",
        "verified: false",
        "always_inject: true",
        "date: 2026-01-01",
        "---",
        "",
        "未确认条目即使标注 always_inject 也不进常驻",
        "",
      ].join("\n"),
    );
    fs.writeFileSync(
      path.join(memDir, "提取规则.md"),
      "## 优先记住\n- 优先保留工具边界约束\n",
    );
    fs.mkdirSync(path.join(vault, "日记"), { recursive: true });
    fs.writeFileSync(
      path.join(vault, "日记", "2026_11_20.md"),
      "- A 股只投科技方向，不碰高股息红利股 ^mem-11223344\n\t- 补充：消费也暂时回避\n",
    );
    fs.mkdirSync(path.join(vault, "Concepts"), { recursive: true });
    fs.writeFileSync(
      path.join(vault, "Concepts", "红利股.md"),
      "---\naliases:\n  - 老登股\n---\n\n概念定义。\n",
    );

    const srv = createMcpServer({ vault });
    const profRes = srv.handleRequest({ jsonrpc: "2.0", id: 10, method: "tools/call", params: { name: "context_brief", arguments: {} } });
    const profText = profRes.result.content[0].text;
    assert.match(profText, /所有回复默认直接先给结论/);
    assert.ok(!profText.includes("未确认条目即使标注 always_inject 也不进常驻"));
    assert.ok(!profText.includes("sk-secret"));
    assert.ok(!profText.includes("优先保留工具边界约束"), "提取规则.md 不得混入记忆条");

    const resList = srv.handleRequest({ jsonrpc: "2.0", id: 11, method: "resources/list", params: {} });
    assert.ok(resList.result.resources.some((r) => r.uri === "memory://profile"));

    const resProfile = srv.handleRequest({ jsonrpc: "2.0", id: 12, method: "resources/read", params: { uri: "memory://profile" } });
    assert.match(resProfile.result.contents[0].text, /所有回复默认直接先给结论/);
    fs.writeFileSync(path.join(memDir, "scoped-profile.md"),
      `---\nid: m-scoped\nkind: lesson\nstate: 有效\nverified: true\nalways_inject: true\nproject: 项目甲\ndate: ${today}\n---\n\n项目甲专属规则\n`);
    const defaultProfile = srv.handleRequest({ jsonrpc: "2.0", id: 98, method: "resources/read", params: { uri: "memory://profile" } });
    assert.doesNotMatch(defaultProfile.result.contents[0].text, /项目甲专属规则/);
    const scopedProfile = srv.handleRequest({ jsonrpc: "2.0", id: 97, method: "tools/call",
      params: { name: "context_brief", arguments: { project: "项目甲" } } });
    assert.match(scopedProfile.result.content[0].text, /项目甲专属规则/);

    const aliasSearch = srv.handleRequest({
      jsonrpc: "2.0",
      id: 13,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "老登股 仓位", with_source: true } },
    });
    const searchText = aliasSearch.result.content[0].text;
    assert.match(searchText, /不买红利股/);
    assert.match(searchText, /别名:老登股→红利股/);
    assert.match(searchText, /原文摘录：.*A 股只投科技方向/);

    // AI 自动记录块中的 ^mem-* 溯源锚点在显式 with_source: true 时应可正常摘录原文，private 笔记仍硬拦截
    fs.writeFileSync(
      path.join(vault, "日记", "2026_12_01.md"),
      "- PAUSED 🤖 10:00-10:30 **AI 任务**\n\t- 第1轮：**结论**：AI 自动记录溯源块内容 ^mem-ai9988\n",
    );
    fs.writeFileSync(
      path.join(memDir, "ai-sourced.md"),
      [
        "---",
        "id: m-ai-src",
        'title: "AI 溯源块需支持 with_source 原文摘录"',
        "kind: lesson",
        "state: 有效",
        "provenance: ai-log",
        `date: ${today}`,
        "sources:",
        '  - "[[日记/2026_12_01#^mem-ai9988]]（AI 记录，第 2—2 行）"',
        "---",
        "",
        "AI 溯源块需支持 with_source 原文摘录",
        "",
      ].join("\n"),
    );
    const aiSrcSearch = srv.handleRequest({
      jsonrpc: "2.0",
      id: 14,
      method: "tools/call",
      params: { name: "memory_search", arguments: { query: "AI 溯源块 with_source", with_source: true } },
    });
    assert.match(aiSrcSearch.result.content[0].text, /原文摘录：.*AI 自动记录溯源块内容/);

    // P1: memory_propose 写入 extends 与 event_date + memory_graph 返回双向 extends
    const writeSrv = createMcpServer({ vault, allowWrite: true });
    const propParent = writeSrv.handleRequest({
      jsonrpc: "2.0",
      id: 15,
      method: "tools/call",
      params: {
        name: "memory_propose",
        arguments: {
          text: "P1 MCP 父原则：公共规范统一放 core",
          short_title: "P1 MCP 父原则",
          kind: "lesson",
          event_date: "2025-05-01",
        },
      },
    });
    assert.equal(propParent.result.isError, undefined);
    const parentFileMatch = /：\s*(.+)$/.exec(propParent.result.content[0].text);
    const parentRel = parentFileMatch ? parentFileMatch[1].replace(/\.md$/, "") : "";
    assert.ok(parentRel);

    const propChild = writeSrv.handleRequest({
      jsonrpc: "2.0",
      id: 16,
      method: "tools/call",
      params: {
        name: "memory_propose",
        arguments: {
          text: "P1 MCP 子细则：扩展参数走 schema",
          short_title: "P1 MCP 子细则",
          kind: "lesson",
          extends: [`[[${parentRel}]]`],
          event_date: "2025-05-02",
        },
      },
    });
    assert.equal(propChild.result.isError, undefined);

    const hidden = writeSrv.handleRequest({
      jsonrpc: "2.0", id: 99, method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: "P1 MCP 子细则" } },
    });
    assert.doesNotMatch(hidden.result.content[0].text, /扩展参数走 schema/);
    const gChild = writeSrv.handleRequest({
      jsonrpc: "2.0",
      id: 17,
      method: "tools/call",
      params: { name: "memory_inspect", arguments: { ref: "P1 MCP 子细则", include_proposed: true } },
    });
    assert.match(gChild.result.content[0].text, /延伸自：/);
    assert.match(gChild.result.content[0].text, /2025-05-02/);
  } finally {
    fs.rmSync(vault, { recursive: true, force: true });
  }
});
