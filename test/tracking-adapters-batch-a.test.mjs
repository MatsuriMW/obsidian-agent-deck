// Consolidated test suite: tracking-adapters-batch-a.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from doubaowork-sessions.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { parseDoubaoWorkBuffer,
  snappyUncompress,
  discoverDoubaoWorkConversations,
  buildDoubaoWorkConversation } = await import('../src/adapters/doubaowork-sessions.js');

function v8OneByte(str) {
  const b = Buffer.from(str, "utf8");
  return Buffer.concat([Buffer.from([0x22, b.length]), b]);
}

function v8TwoByte(str) {
  const b = Buffer.from(str, "utf16le");
  return Buffer.concat([Buffer.from([0x63, b.length]), b]);
}

function makeRecord({ id, name, twoByte = false, botId = "7338286299411103781", createSec, updateSec }) {
  return Buffer.concat([
    Buffer.from("conversation_id", "ascii"),
    v8OneByte(id),
    Buffer.from("name", "ascii"),
    twoByte ? v8TwoByte(name) : v8OneByte(name),
    Buffer.from("bot_id", "ascii"),
    v8OneByte(botId),
    Buffer.from("create_time", "ascii"),
    v8OneByte(String(createSec)),
    Buffer.from("update_time", "ascii"),
    v8OneByte(String(updateSec)),
  ]);
}

test("parseDoubaoWorkBuffer decodes OneByte and TwoByte UTF-16LE titles and deduplicates", () => {
  const buf = Buffer.concat([
    Buffer.from("conversation-list-data-overall-v2", "ascii"),
    makeRecord({ id: "549356406166274", name: "Greeting and Asking About Day", createSec: 1734640810, updateSec: 1734641093 }),
    makeRecord({ id: "549105065905666", name: "周报总结与排期", twoByte: true, createSec: 1734641690, updateSec: 1734642000 }),
    // Newer update for the same id should win
    makeRecord({ id: "549105065905666", name: "周报总结与排期（更新）", twoByte: true, createSec: 1734641690, updateSec: 1734643000 }),
  ]);

  const list = parseDoubaoWorkBuffer(buf);
  assert.equal(list.length, 2);
  assert.equal(list[0].id, "549105065905666");
  assert.equal(list[0].title, "周报总结与排期（更新）");
  assert.equal(list[0].hasClientTitle, true);
  assert.equal(list[0].startedAt, 1734641690000);
  assert.equal(list[0].lastAt, 1734643000000);

  assert.equal(list[1].id, "549356406166274");
  assert.equal(list[1].title, "Greeting and Asking About Day");
});

test("snappyUncompress decompresses literal + copy-1 blocks", () => {
  // Uncompressed string: "abcdabcd" (len = 8)
  // varint(8) = 0x08
  // literal len=4: tag = ((4-1) << 2) | 0 = 0x0c, followed by "abcd"
  // copy-1 len=4, offset=4: tag = ((4-4) << 2) | 1 = 0x01, next byte = 0x04
  const compressed = Buffer.from([0x08, 0x0c, 0x61, 0x62, 0x63, 0x64, 0x01, 0x04]);
  const out = snappyUncompress(compressed);
  assert.ok(out);
  assert.equal(out.toString("ascii"), "abcdabcd");
});

test("discoverDoubaoWorkConversations and buildDoubaoWorkConversation read from IndexedDB dir", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-doubao-"));
  try {
    const idbDir = path.join(tmp, "chrome_doubaowork-chat_0.indexeddb.leveldb");
    fs.mkdirSync(idbDir, { recursive: true });
    fs.writeFileSync(
      path.join(idbDir, "000003.log"),
      makeRecord({ id: "987654321098765", name: "产品需求评审", twoByte: true, createSec: 1795360000, updateSec: 1795360600 }),
    );

    const res = discoverDoubaoWorkConversations({ indexedDbDir: idbDir });
    assert.equal(res.conversations.length, 1);
    assert.equal(res.conversations[0].title, "产品需求评审");

    const conv = buildDoubaoWorkConversation(`${idbDir}#987654321098765`);
    assert.equal(conv.length, 1);
    assert.match(conv[0].text, /产品需求评审/);
    assert.match(conv[0].text, /sdk_storage/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseDoubaoWorkBuffer decodes V8 double timestamps and discoverDoubaoWorkConversations finds Windows User Data & multi-profile IndexedDB", () => {
  const numBuf = Buffer.alloc(9);
  numBuf[0] = 0x4e; // V8 double tag 'N'
  numBuf.writeDoubleLE(1795430000000, 1);
  const v8NumRecord = Buffer.concat([
    Buffer.from("conversation_id", "ascii"),
    v8OneByte("777888999000111"),
    Buffer.from("title", "ascii"),
    v8TwoByte("Windows 数值时间戳会话"),
    Buffer.from("updated_at", "ascii"),
    numBuf,
  ]);
  const parsed = parseDoubaoWorkBuffer(v8NumRecord);
  assert.equal(parsed.length, 1);
  assert.equal(parsed[0].id, "777888999000111");
  assert.equal(parsed[0].title, "Windows 数值时间戳会话");
  assert.equal(parsed[0].lastAt, 1795430000000);

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-doubao-win-"));
  try {
    const localAppData = path.join(tmp, "Local");
    const appData = path.join(tmp, "Roaming");
    // Even if empty Roaming\DoubaoWork exists, discovery finds Local\DoubaoWork\User Data\Profile 1\IndexedDB
    fs.mkdirSync(path.join(appData, "DoubaoWork"), { recursive: true });
    const idbDir = path.join(localAppData, "DoubaoWork", "User Data", "Profile 1", "IndexedDB", "chrome_doubaowork-chat_0.indexeddb.leveldb");
    fs.mkdirSync(idbDir, { recursive: true });
    fs.writeFileSync(path.join(idbDir, "000003.log"), v8NumRecord);

    const res = discoverDoubaoWorkConversations({
      homeDir: tmp,
      platform: "win32",
      env: { APPDATA: appData, LOCALAPPDATA: localAppData },
    });
    assert.equal(res.conversations.length, 1);
    assert.equal(res.conversations[0].id, "777888999000111");

    // Multi-profile: Default also exists with a different conversation; Profile 1's conversation must resolve via its own dir#sid key
    const defaultIdbDir = path.join(localAppData, "DoubaoWork", "User Data", "Default", "IndexedDB", "chrome_doubaowork-chat_0.indexeddb.leveldb");
    fs.mkdirSync(defaultIdbDir, { recursive: true });
    fs.writeFileSync(
      path.join(defaultIdbDir, "000003.log"),
      makeRecord({ id: "111222333444555", name: "Default Profile 会话", twoByte: true, createSec: 1795420000, updateSec: 1795420500 }),
    );
    const multiRes = discoverDoubaoWorkConversations({
      homeDir: tmp,
      platform: "win32",
      env: { APPDATA: appData, LOCALAPPDATA: localAppData },
    });
    assert.equal(multiRes.conversations.length, 2);
    const prof1Conv = multiRes.conversations.find((c) => c.id === "777888999000111");
    assert.ok(prof1Conv?.filePath);
    const convKey = `${path.dirname(prof1Conv.filePath)}#${prof1Conv.id}`;
    const built = buildDoubaoWorkConversation(convKey);
    assert.equal(built.length, 1);
    assert.match(built[0].text, /Windows 数值时间戳会话/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

}

// --- merged from gemini-cli-sessions.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { discoverGeminiCliSessions,
  parseGeminiCliSession,
  buildGeminiCliConversation } = await import('../src/adapters/gemini-cli-sessions.js');

test("discoverGeminiCliSessions and parseGeminiCliSession handle JSONL v0.70+ with $set, $patch, $rewindTo, context stripping, and tokens", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-gemini-"));
  try {
    const base = path.join(tmp, ".gemini");
    const chatsDir = path.join(base, "tmp", "agent-deck", "chats");
    fs.mkdirSync(chatsDir, { recursive: true });
    fs.writeFileSync(
      path.join(base, "projects.json"),
      JSON.stringify({ projects: { "/Users/demo/agent-deck": "agent-deck" } }),
    );
    const jsonlPath = path.join(chatsDir, "session-2026-11-22T16-00-abcd1234.jsonl");
    fs.writeFileSync(
      jsonlPath,
      [
        JSON.stringify({ sessionId: "abcd1234-0000-4000-8000-000000000001", projectHash: "h1", startTime: "2026-11-22T16:00:00.000Z", lastUpdated: "2026-11-22T16:00:00.000Z", kind: "main" }),
        JSON.stringify({ id: "ctx-1", timestamp: "2026-11-22T16:00:00.100Z", type: "user", content: [{ text: "<session_context>\nHuge directory tree\n</session_context>" }] }),
        JSON.stringify({ id: "u-rewound", timestamp: "2026-11-22T16:00:01.000Z", type: "user", content: [{ text: "failed prompt" }] }),
        JSON.stringify({ $rewindTo: "u-rewound" }),
        JSON.stringify({ id: "u-1", timestamp: "2026-11-22T16:00:05.000Z", type: "user", content: [{ text: "<hook_context>working memory</hook_context>\n\n帮我检查 README" }] }),
        JSON.stringify({ id: "g-1", timestamp: "2026-11-22T16:00:08.000Z", type: "gemini", model: "gemini-2.5-pro", content: "README 结构清晰，已核对完毕。", toolCalls: [{ name: "read_file" }] }),
        JSON.stringify({ id: "g-1", $patch: { tokens: { input: 2000, cached: 1200, output: 300, thoughts: 150, total: 2450 } } }),
        JSON.stringify({ $set: { lastUpdated: "2026-11-22T16:00:09.000Z", summary: "核对 README 文档" } }),
      ].join("\n") + "\n",
    );

    const { sessions } = discoverGeminiCliSessions({ homeDir: tmp, env: {} });
    assert.equal(sessions.length, 1);
    assert.equal(sessions[0].cwd, "/Users/demo/agent-deck");
    assert.equal(sessions[0].isJsonl, true);

    const parsed = parseGeminiCliSession(fs.readFileSync(jsonlPath, "utf8"), sessions[0]);
    assert.equal(parsed.id, "abcd1234-0000-4000-8000-000000000001");
    assert.equal(parsed.title, "核对 README 文档");
    assert.equal(parsed.hasClientTitle, true);
    assert.equal(parsed.model, "gemini-2.5-pro");
    assert.equal(parsed.state, "wait");
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[0].text, "帮我检查 README");
    assert.equal(parsed.entries[1].text, "README 结构清晰，已核对完毕。");
    assert.equal(parsed.usages.length, 1);
    assert.deepEqual(
      { fresh: parsed.usages[0].fresh, cached: parsed.usages[0].cached, out: parsed.usages[0].out },
      { fresh: 800, cached: 1200, out: 450 },
    );

    const conv = buildGeminiCliConversation(`${jsonlPath}#abcd1234-0000-4000-8000-000000000001`);
    assert.equal(conv.length, 2);
    assert.match(conv[1].text, /\[tool: read_file\]/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseGeminiCliSession supports legacy session-*.json format", () => {
  const legacy = JSON.stringify({
    sessionId: "legacy-001",
    startTime: "2026-10-01T10:00:00.000Z",
    lastUpdated: "2026-10-01T10:02:00.000Z",
    messages: [
      { id: "m1", timestamp: "2026-10-01T10:00:05.000Z", type: "user", content: "解释一下 ACP 协议" },
      { id: "m2", timestamp: "2026-10-01T10:01:00.000Z", type: "gemini", model: "gemini-2.5-flash", content: "ACP 是 Agent Client Protocol。", tokens: { input: 500, cached: 0, output: 120 } },
    ],
  });
  const parsed = parseGeminiCliSession(legacy, { isJsonl: false, cwd: "/tmp/proj" });
  assert.equal(parsed.id, "legacy-001");
  assert.equal(parsed.title, "解释一下 ACP 协议");
  assert.equal(parsed.usages.length, 1);
  assert.equal(parsed.usages[0].fresh, 500);
  assert.equal(parsed.usages[0].out, 120);
});

}

// --- merged from chatcut-sessions.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { buildChatCutConversation,
  chatCutDataDir,
  discoverChatCutSessions,
  parseChatCutChat,
  parseChatCutRaw } = await import('../src/adapters/chatcut-sessions.js');
const { diffCodexTokenUsage,
  extractAntigravityStepUsage,
  extractClaudeMessageUsage,
  extractCodexTokenSnapshot } = await import('../src/adapters/transcript-usage-core.js');
const { AGENTS, AGENT_ORDER, DEFAULTS, deepMerge } = await import('../src/constants.js');
const { HARNESS_DETECTION_VERSION } = await import('../src/delegation/harness-detect.js');
const { AgentUsage, USAGE_CACHE_VERSION } = await import('../src/tracking/readers.js');

function writeJson(filePath, obj) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, JSON.stringify(obj));
}

function writeJsonl(filePath, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
}

test("chatCutDataDir resolves darwin, win32, linux, and CHATCUT_DATA_DIR override", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-chatcut-dir-"));
  try {
    assert.equal(
      chatCutDataDir(tmp, "darwin", { CHATCUT_DATA_DIR: path.join(tmp, "custom-chatcut") }),
      path.join(tmp, "custom-chatcut"),
    );
    assert.equal(
      chatCutDataDir("/Users/demo", "darwin", {}),
      path.join("/Users/demo", "Library", "Application Support", "ChatCut"),
    );
    assert.equal(
      chatCutDataDir("C:\\Users\\demo", "win32", { APPDATA: "C:\\Users\\demo\\AppData\\Roaming", LOCALAPPDATA: "C:\\Users\\demo\\AppData\\Local" }),
      path.join("C:\\Users\\demo\\AppData\\Roaming", "ChatCut"),
    );
    assert.equal(
      chatCutDataDir("/home/demo", "linux", { XDG_CONFIG_HOME: "/home/demo/.config" }),
      path.join("/home/demo/.config", "ChatCut"),
    );
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("discoverChatCutSessions & parseChatCutChat handle v2 turns, microsecond duration, pending-replies, and multi-provider ACP tokens", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-chatcut-v2-"));
  try {
    const dataDir = path.join(tmp, "ChatCut");
    const pid = "685af3be-90a8-4832-9c32-651ad7d93eb5";
    const cid = "f9255704-2d09-4833-a958-3f14db747903";
    const externalBundle = path.join(tmp, "ExternalProjects", "MyVideo.chatcutproject");
    const chatDir = path.join(externalBundle, "chats", cid);

    writeJson(path.join(dataDir, "project-locations.json"), {
      version: 2,
      projects: {
        [pid]: { path: externalBundle, name: "External Project" },
      },
    });
    // Also add an empty chat inside dataDir/projects that must be skipped
    const emptyPid = "d2d4aa1e-71e4-468b-ac52-19e69f528c7b";
    writeJson(path.join(dataDir, "projects", emptyPid, "project.chatcutproject", "project.json"), {
      projectId: emptyPid,
      name: "未命名项目",
    });
    writeJson(
      path.join(dataDir, "projects", emptyPid, "project.chatcutproject", "chats", "empty-chat", "conversation.json"),
      { chatId: "empty-chat", title: "" },
    );

    const t0 = 1796416793000;
    writeJson(path.join(chatDir, "conversation.json"), {
      chatId: cid,
      parentChatId: null,
      title: "Skillshare 科技视频技能",
    });
    writeJson(path.join(chatDir, "settings.json"), {
      executionTarget: { agentId: "codex-acp", kind: "acp-agent" },
    });
    // Turn 1: explicit workTiming
    writeJson(path.join(chatDir, "0000000001.json"), {
      requestId: "req-1",
      createdAt: t0,
      prompt: {
        attachments: [{ name: "IMG_1665.MOV" }],
        text: "帮我做科技口播包装",
      },
      reply: {
        model: "gpt-6.2-sol",
        status: "completed",
        duration: 25000000,
        blocks: [
          { type: "thinking", text: "思考中" },
          { type: "text", text: "第一段：先看素材。" },
          { type: "tool", name: "read_project" },
          { type: "text", text: "第二段：已生成包装模板。" },
        ],
      },
      workTiming: { startedAt: t0, completedAt: t0 + 26000 },
    });
    // Turn 2: no workTiming.completedAt, falls back to microsecond duration (45s) + attachment-only prompt
    writeJson(path.join(chatDir, "0000000002.json"), {
      requestId: "req-2",
      createdAt: t0 + 60000,
      prompt: {
        attachments: [{ metadata: { filename: "clip.mov" } }],
        text: "",
      },
      reply: {
        status: "completed",
        duration: 45000000,
        blocks: [
          { type: "tool", name: "export" },
        ],
      },
    });

    // Multi-provider ACP links on the same chat
    const codexSid = "01a242c8-c827-7b23-84b4-141e903ed62d";
    const agySid = "4298d3f4-7591-450b-8453-3ea0568c6529";
    const claudeSid = "a299c35b-df38-48b8-860e-030900ff7869";
    writeJson(path.join(chatDir, "session", "acp", "codex.json"), { sessionId: codexSid });
    writeJson(path.join(chatDir, "session", "acp", "agy.json"), { sessionId: agySid });
    writeJson(path.join(chatDir, "session", "acp", "claude.json"), { sessionId: claudeSid });

    // 1) Codex isolated rollout with cumulative total_token_usage
    writeJsonl(
      path.join(dataDir, "acp-agents", "provider-config", "codex-acp", "codex-home", "sessions", "2026", "12", "05", `rollout-2026-12-05T04-39-44-${codexSid}.jsonl`),
      [
        { timestamp: "2026-12-05T04:39:44.000Z", type: "turn_context", payload: { model: "gpt-6.2-sol" } },
        {
          timestamp: "2026-12-05T04:40:00.000Z",
          type: "event_msg",
          payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 100 } } },
        },
        {
          timestamp: "2026-12-05T04:41:00.000Z",
          type: "event_msg",
          payload: { type: "token_count", info: { total_token_usage: { input_tokens: 1800, cached_input_tokens: 1000, output_tokens: 250 } } },
        },
      ],
    );
    // 2) Antigravity isolated transcript
    writeJsonl(
      path.join(dataDir, "acp-agents", "provider-config", "antigravity-acp", "mcp-config-v1", "gemini-home", "antigravity-cli", "brain", agySid, ".system_generated", "logs", "transcript.jsonl"),
      [
        { step_index: 1, model: "gemini-4-neon-high", input_tokens: 500, cache_read_tokens: 100, output_tokens: 50, created_at: "2026-12-05T04:42:00.000Z" },
      ],
    );
    // 3) Claude isolated transcript with streaming duplicate + zero <synthetic>
    writeJsonl(
      path.join(dataDir, "acp-agents", "provider-config", "claude-acp", "projects", "ws-1", `${claudeSid}.jsonl`),
      [
        {
          type: "assistant",
          timestamp: "2026-12-05T04:43:00.000Z",
          requestId: "r-c1",
          message: { id: "m-c1", model: "claude-sonnet", usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 50, output_tokens: 10 } },
        },
        {
          type: "assistant",
          timestamp: "2026-12-05T04:43:05.000Z",
          requestId: "r-c1",
          message: { id: "m-c1", model: "claude-sonnet", usage: { input_tokens: 100, cache_creation_input_tokens: 20, cache_read_input_tokens: 50, output_tokens: 40 } },
        },
        {
          type: "assistant",
          timestamp: "2026-12-05T04:43:06.000Z",
          requestId: "r-c2",
          message: { id: "m-c2", model: "<synthetic>", usage: { input_tokens: 0, cache_creation_input_tokens: 0, cache_read_input_tokens: 0, output_tokens: 0 } },
        },
      ],
    );

    const disc = discoverChatCutSessions({ dataDir });
    assert.equal(disc.sessions.length, 1);
    const sess = disc.sessions[0];
    assert.equal(sess.id, cid);
    assert.equal(sess.acpTranscripts.length, 3);

    const parsed = parseChatCutChat(sess);
    assert.equal(parsed.title, "Skillshare 科技视频技能");
    assert.equal(parsed.hasClientTitle, true);
    assert.equal(parsed.cwd, "");
    assert.equal(parsed.lastStep, "export");
    assert.equal(parsed.state, "wait");
    assert.equal(parsed.entries.length, 4);
    assert.equal(parsed.entries[1].text, "第一段：先看素材。\n\n第二段：已生成包装模板。");
    assert.equal(parsed.entries[2].text, "[clip.mov]");
    assert.equal(parsed.entries[3].at, t0 + 105000);
    assert.equal(parsed.entries[3].text, "[export]");

    // Token sum across Codex deltas (800+1000=1800 in, 1000 cached, 250 out) + Antigravity (500/100/50) + Claude (120/50/40)
    const tot = parsed.usages.reduce((acc, u) => ({
      fresh: acc.fresh + u.fresh,
      cached: acc.cached + u.cached,
      out: acc.out + u.out,
    }), { fresh: 0, cached: 0, out: 0 });
    assert.deepEqual(tot, { fresh: 1420, cached: 1150, out: 340 });

    // Pending reply forces state="run"
    fs.mkdirSync(path.join(chatDir, "pending-replies"), { recursive: true });
    fs.writeFileSync(path.join(chatDir, "pending-replies", "req-3.json"), "{}");
    const discRunning = discoverChatCutSessions({ dataDir });
    assert.equal(parseChatCutChat(discRunning.sessions[0]).state, "run");
    assert.notEqual(discRunning.sessions[0].size, sess.size, "pending-replies changes fingerprint size");

    const conv = buildChatCutConversation(`${chatDir}#${cid}`);
    assert.equal(conv.length, 4);
    assert.equal(buildChatCutConversation(path.join(tmp, "missing-dir")).length, 0);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("parseChatCutChat handles v1 block schema, legacy acp-session-state fallback, error state, and zero-token fallback", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-chatcut-v1-"));
  try {
    const dataDir = path.join(tmp, "ChatCut");
    const pid = "5b506d12-4bf3-4bd5-9cb7-2a4af89663cc";
    const cid = "02c0407f-68a8-415b-bec2-16730a0a8f8d";
    const chatDir = path.join(dataDir, "projects", pid, "project.chatcutproject", "chats", cid);

    writeJson(path.join(dataDir, "projects", pid, "project.chatcutproject", "project.json"), {
      projectId: pid,
      name: "口播连贯剪辑",
    });
    writeJson(path.join(chatDir, "conversation.json"), { chatId: cid, title: "" });
    writeJson(path.join(chatDir, "0000000001.json"), {
      block: { id: "b1", role: "user", blockType: "text", requestId: "r1", createdAt: 1788977669966, text: "帮我剪辑口播" },
    });
    writeJson(path.join(chatDir, "0000000002.json"), {
      block: { id: "b2", role: "assistant", blockType: "tool_call", requestId: "r1", createdAt: 1788977677000, toolName: "clean_script" },
    });
    writeJson(path.join(chatDir, "0000000003.json"), {
      block: { id: "b3", role: "assistant", blockType: "text", requestId: "r1", createdAt: 1788977680000, text: "第一段输出" },
    });
    writeJson(path.join(chatDir, "0000000004.json"), {
      block: { id: "b4", role: "assistant", blockType: "text", requestId: "r1", createdAt: 1788977685000, text: "第二段输出" },
    });
    writeJson(path.join(chatDir, "0000000005.json"), {
      block: {
        id: "b5",
        role: "assistant",
        blockType: "text",
        requestId: "r2",
        createdAt: 1788977700000,
        metadata: { kind: "error", userMessage: "Sign in expired" },
      },
    });
    // Legacy acp-session-state file with no transcript on disk
    writeJson(path.join(dataDir, "acp-session-state", "legacy.json"), {
      sessionId: "a299c35b-df38-48b8-860e-030900ff7869",
      workspace: `/tmp/acp-workspaces/${pid}-7e8b718a`,
    });

    const disc = discoverChatCutSessions({ dataDir });
    assert.equal(disc.sessions.length, 1);
    assert.deepEqual(disc.sessions[0].acpSessionIds, ["a299c35b-df38-48b8-860e-030900ff7869"]);

    const parsed = parseChatCutChat(disc.sessions[0]);
    assert.equal(parsed.title, "口播连贯剪辑");
    assert.equal(parsed.hasClientTitle, true);
    assert.equal(parsed.entries.length, 2);
    assert.equal(parsed.entries[1].text, "第一段输出\n\n第二段输出");
    assert.equal(parsed.entries[1].at, 1788977685000);
    assert.deepEqual(parsed.usages, []);

    // When a new user turn fails before assistant text, state becomes "error"
    writeJson(path.join(chatDir, "0000000006.json"), {
      block: { id: "b6", role: "user", blockType: "text", requestId: "r2", createdAt: 1788977701000, text: "重试一次" },
    });
    writeJson(path.join(chatDir, "0000000007.json"), {
      block: { id: "b7", role: "assistant", blockType: "text", requestId: "r2", createdAt: 1788977702000, metadata: { kind: "error", userMessage: "Quota exceeded" } },
    });
    const parsedErr = parseChatCutChat(discoverChatCutSessions({ dataDir }).sessions[0]);
    assert.equal(parsedErr.state, "error");
    assert.equal(parsedErr.err, "Quota exceeded");

    // parseChatCutRaw stays resilient on garbage
    assert.deepEqual(parseChatCutRaw("not-json\n{}\n"), { entries: [], usages: [] });
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("End-to-end AgentUsage.scan() integrates ChatCut sessions, incremental cache, versions, and icon asset", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-chatcut-scan-"));
  const prevEnv = process.env.CHATCUT_DATA_DIR;
  try {
    const dataDir = path.join(tmp, "ChatCut");
    process.env.CHATCUT_DATA_DIR = dataDir;
    const pid = "11111111-1111-4111-8111-111111111111";
    const cid = "22222222-2222-4222-8222-222222222222";
    const acpSid = "33333333-3333-4333-8333-333333333333";
    const chatDir = path.join(dataDir, "projects", pid, "project.chatcutproject", "chats", cid);
    const now = Date.now() - 60000;

    writeJson(path.join(dataDir, "projects", pid, "project.chatcutproject", "project.json"), {
      projectId: pid,
      name: "未命名项目",
    });
    writeJson(path.join(chatDir, "conversation.json"), { chatId: cid, title: "生成发布片" });
    writeJson(path.join(chatDir, "0000000001.json"), {
      requestId: "req-e2e-1",
      createdAt: now - 30000,
      prompt: { text: "导出竖屏版成片" },
      reply: { model: "gpt-6.2-sol", status: "completed", blocks: [{ type: "text", text: "已导出竖屏版 MP4。" }] },
      workTiming: { startedAt: now - 30000, completedAt: now },
    });
    writeJson(path.join(chatDir, "session", "acp", "codex.json"), { sessionId: acpSid });
    writeJsonl(
      path.join(dataDir, "acp-agents", "provider-config", "codex-acp", "codex-home", "sessions", "2026", "12", "06", `rollout-${acpSid}.jsonl`),
      [
        { timestamp: new Date(now - 20000).toISOString(), type: "turn_context", payload: { model: "gpt-6.2-sol" } },
        { timestamp: new Date(now).toISOString(), type: "event_msg", payload: { type: "token_count", info: { total_token_usage: { input_tokens: 900, cached_input_tokens: 300, output_tokens: 150 } } } },
      ],
    );

    const cfg = deepMerge(DEFAULTS, { recentDays: 7 });
    const usage = new AgentUsage(cfg);
    await usage.scan({ onlyAgent: "chatcut" });

    assert.ok(AGENT_ORDER.includes("chatcut"));
    assert.equal(AGENTS.chatcut.trackingOnly, true);
    assert.ok(USAGE_CACHE_VERSION >= 35);
    assert.ok(HARNESS_DETECTION_VERSION >= 6);
    assert.ok(fs.existsSync(new URL("../assets/agents/chatcut.png", import.meta.url)));

    const meta = usage.meta.get(cid);
    assert.ok(meta, "ChatCut session should appear in usage.meta");
    assert.equal(meta.agent, "chatcut");
    assert.equal(meta.title, "生成发布片");
    assert.equal(meta.out, 150);
    assert.equal(meta.fresh, 600);
    assert.equal(meta.cached, 300);
    assert.equal(meta.turns, 1);

    // Second pass with no changes hits incremental skip cleanly without duplicating tokens
    usage.dirty = false;
    await usage.readChatCutSessions();
    assert.equal(usage.dirty, false);
    assert.equal(usage.meta.get(cid).out, 150);
  } finally {
    if (prevEnv === undefined) delete process.env.CHATCUT_DATA_DIR;
    else process.env.CHATCUT_DATA_DIR = prevEnv;
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("discoverChatCutSessions deduplicates Windows long-prefix / case-variant project paths and reads Claude/Antigravity ACP tokens", () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-chatcut-win-"));
  try {
    const dataDir = path.join(tmp, "ChatCut");
    const pid = "44444444-4444-4444-8444-444444444444";
    const cid = "55555555-5555-4555-8555-555555555555";
    const agSid = "66666666-6666-4666-8666-666666666666";
    const clSid = "77777777-7777-4777-8777-777777777777";
    const bundleDir = path.join(dataDir, "projects", pid, "project.chatcutproject");
    const chatDir = path.join(bundleDir, "chats", cid);
    const now = Date.now() - 20_000;

    writeJson(path.join(bundleDir, "project.json"), { projectId: pid, name: "WinProj" });
    writeJson(path.join(dataDir, "project-locations.json"), {
      projects: { [pid]: { path: `\\\\?\\${bundleDir}`, name: "WinProj" } },
    });
    writeJson(path.join(chatDir, "conversation.json"), { chatId: cid, title: "Dual ACP" });
    writeJson(path.join(chatDir, "0000000001.json"), {
      requestId: "r1",
      createdAt: now,
      prompt: { text: "Check ACP" },
      reply: { model: "claude-opus-4-6", status: "completed", blocks: [{ type: "text", text: "OK" }] },
    });
    writeJson(path.join(chatDir, "session", "acp", "claude.json"), { sessionId: clSid });
    writeJson(path.join(chatDir, "session", "acp", "agy.json"), { sessionId: agSid });
    writeJsonl(
      path.join(dataDir, "acp-agents", "provider-config", "claude-acp", "projects", "p", `${clSid}.jsonl`),
      [{
        type: "assistant",
        timestamp: new Date(now + 1000).toISOString(),
        requestId: "req-cl-1",
        message: { id: "msg-1", model: "claude-opus-4-6", usage: { input_tokens: 100, cache_creation_input_tokens: 50, cache_read_input_tokens: 20, output_tokens: 40 } },
      }],
    );
    writeJsonl(
      path.join(dataDir, "acp-agents", "provider-config", "antigravity-acp", "brain", agSid, ".system_generated", "logs", "transcript.jsonl"),
      [{ step_index: 1, created_at: new Date(now + 2000).toISOString(), model: "gemini-3-pro", input_tokens: 30, cache_read_tokens: 10, output_tokens: 15 }],
    );

    const { sessions } = discoverChatCutSessions({ dataDir });
    assert.equal(sessions.length, 1, "long-prefix path from project-locations.json must deduplicate with projects/ dir");
    const parsed = parseChatCutChat(sessions[0]);
    const totalOut = parsed.usages.reduce((k, u) => k + u.out, 0);
    const totalFresh = parsed.usages.reduce((k, u) => k + u.fresh, 0);
    const totalCached = parsed.usages.reduce((k, u) => k + u.cached, 0);
    assert.equal(totalOut, 55);
    assert.equal(totalFresh, 180);
    assert.equal(totalCached, 30);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test("transcript-usage-core handles Claude sidechain/synthetic filtering, Codex negative-reset guard, and Antigravity zero-token skip", () => {
  // Claude extractor
  assert.equal(extractClaudeMessageUsage(null), null);
  assert.equal(extractClaudeMessageUsage({ type: "user", message: { id: "m1", usage: {} } }), null);
  assert.equal(extractClaudeMessageUsage({ type: "assistant", isSidechain: true, message: { id: "m1", usage: { input_tokens: 10 } } }), null);
  assert.equal(extractClaudeMessageUsage({ type: "assistant", message: { usage: { input_tokens: 10 } } }), null);
  assert.deepEqual(
    extractClaudeMessageUsage({
      type: "assistant",
      timestamp: "2026-12-06T01:02:03.000Z",
      requestId: "req-9",
      message: { id: "msg-9", model: "<synthetic>", usage: { input_tokens: 12, cache_creation_input_tokens: 8, cache_read_input_tokens: 5, output_tokens: 3 } },
    }),
    {
      id: "msg-9:req-9",
      at: Date.parse("2026-12-06T01:02:03.000Z"),
      model: "",
      out: 3,
      fresh: 20,
      cached: 5,
    },
  );
  assert.equal(
    extractClaudeMessageUsage({
      type: "assistant",
      message: { id: "msg-u", model: "unknown", usage: { output_tokens: 1 } },
    })?.model,
    "",
  );

  // Codex cumulative snapshot + diff
  assert.equal(extractCodexTokenSnapshot({ type: "turn_context" }), null);
  const clamped = extractCodexTokenSnapshot({
    type: "event_msg",
    payload: { type: "token_count", info: { total_token_usage: { input_tokens: 100, cached_input_tokens: 150, output_tokens: 40 } } },
  });
  assert.deepEqual(clamped, { out: 40, fresh: 0, cached: 150 }, "fresh never goes negative when cached exceeds input");
  const s1 = { out: 40, fresh: 50, cached: 150 };
  assert.deepEqual(diffCodexTokenUsage(null, s1), { out: 40, fresh: 50, cached: 150 });
  assert.equal(diffCodexTokenUsage(s1, s1), null, "unchanged snapshot yields null delta");
  const resetLower = { out: 10, fresh: 5, cached: 20 };
  assert.equal(diffCodexTokenUsage(s1, resetLower), null, "downward counter reset never produces negative token delta");

  // Antigravity extractor
  assert.equal(extractAntigravityStepUsage(null), null);
  assert.equal(extractAntigravityStepUsage({ model: "gemini-3", input_tokens: 0, output_tokens: 0, cache_read_tokens: 0 }), null);
  assert.deepEqual(
    extractAntigravityStepUsage({ model: " gemini-3-pro ", input_tokens: 40, output_tokens: 12, cache_read_tokens: 8, created_at: "2026-12-06T02:00:00.000Z" }),
    {
      at: Date.parse("2026-12-06T02:00:00.000Z"),
      model: "gemini-3-pro",
      out: 12,
      fresh: 40,
      cached: 8,
    },
  );
});

}
