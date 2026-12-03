import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";

import { AGENTS, AGENT_ORDER, DEFAULTS, dayKey, deepMerge } from "../src/constants.js";
import { getAgentCapability, delegateAgents } from "../src/agent-registry.js";
import {
  CUSTOM_TRACKING_FORMATS,
  defaultCustomTrackingDir,
  listCustomTrackingAgents,
  normalizeCustomTrackingEntry,
  normalizeCustomTrackingId,
  resolveCustomTrackingPath,
  syncCustomTrackingRegistry,
} from "../src/custom-tracking.js";
import { syncCustomAcpRegistry, normalizeCustomAcpId } from "../src/custom-acp.js";
import {
  buildCustomTrackingPrompt,
  detectCustomTrackingFormat,
  diagnoseCustomTrackingSource,
  discoverCustomTrackingCandidates,
  isOpenCodeSqliteDb,
} from "../src/adapters/generic-jsonl-sessions.js";
import { AgentUsage } from "../src/readers.js";
import { discoverCustomSqliteDbs } from "../src/usage-adapters.js";
import { ingestClaudeLine } from "../src/agent-ingestors.js";
import { linkLine, parseLink } from "../src/journal-core.js";
import { conversationMessages, readConversation } from "../src/conversation.js";
import { applyHarnessDetection } from "../src/harness-detect.js";
import { resolveSqliteBinary } from "../src/sqlite.js";
import { rmDirSafe } from "./helpers/mock-cli.mjs";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

const quoteSql = (x) => "'" + String(typeof x === "object" ? JSON.stringify(x) : x).replaceAll("'", "''") + "'";

function makeUsage(settings) {
  const usage = new AgentUsage({ settings, cfg: settings });
  for (const k of ["readCodexTitles", "readCodexArchived", "readClaudeDesktop", "readClaudeSideChats", "applyClaudeDesktop", "readCursorMeta", "readGrokBotSessions", "readMuseSessions", "readKimiCodeSessions", "readDoubaoWorkSessions", "readGeminiCliSessions"]) {
    usage[k] = async () => {};
  }
  return usage;
}

test("custom tracking id, entry normalization, collision guards, and registry lifecycle", () => {
  const prevLen = AGENT_ORDER.length;
  try {
    assert.equal(normalizeCustomTrackingId("Corp-Claude_1"), "corp-claude_1");
    assert.equal(normalizeCustomTrackingId("claude"), "");
    assert.equal(normalizeCustomTrackingId("qwenwork"), "");
    assert.equal(normalizeCustomTrackingId("1bad"), "");
    assert.equal(normalizeCustomTrackingId("a"), "");

    syncCustomAcpRegistry([{ id: "my-acp", name: "MyACP", command: "my-acp", args: "acp" }]);
    assert.equal(normalizeCustomTrackingId("my-acp"), "");
    syncCustomAcpRegistry([]);

    assert.equal(normalizeCustomTrackingEntry({ id: "corp-claude", format: "claude-jsonl", path: "" }), null);
    assert.equal(normalizeCustomTrackingEntry({ id: "corp-bad", format: "unknown-fmt", path: "/tmp" }), null);

    const generic = normalizeCustomTrackingEntry({ id: "corp-custom", name: "公司助手", format: "generic-jsonl", color: "#2563eb" });
    assert.ok(generic);
    assert.equal(generic.format, "generic-jsonl");
    assert.ok(resolveCustomTrackingPath(generic, { homeDir: "/tmp/home" }).endsWith(path.join(".agent-deck", "custom-events", "corp-custom")));
    assert.ok(CUSTOM_TRACKING_FORMATS.includes("opencode-sqlite"));

    const reg = syncCustomTrackingRegistry([
      generic,
      { id: "claude", format: "claude-jsonl", path: "/tmp/ignored" },
    ]);
    assert.equal(reg.length, 1);
    assert.equal(AGENTS["corp-custom"]?.customTracking, true);
    assert.equal(AGENTS["corp-custom"]?.trackingOnly, true);
    assert.equal(AGENTS["corp-custom"]?.customTrackingFormat, "generic-jsonl");
    assert.ok(AGENT_ORDER.includes("corp-custom"));
    assert.equal(delegateAgents().includes("corp-custom"), false);
    assert.equal(getAgentCapability("corp-custom").delegate, false);
    assert.equal(normalizeCustomAcpId("corp-custom"), "");

    const list = listCustomTrackingAgents({ customTrackingAgents: [generic, { id: "corp-custom", format: "generic-jsonl" }] });
    assert.equal(list.length, 1);

    const settings = deepMerge(DEFAULTS, {
      customTrackingAgents: [generic],
      agents: { "corp-custom": true },
      autoLogAgents: { "corp-custom": true },
    });
    applyHarnessDetection(settings, {
      mode: "redetect",
      detection: { detected: {}, details: {}, installed: [], missing: [] },
    });
    assert.equal(settings.agents["corp-custom"], true);
    assert.equal(settings.autoLogAgents["corp-custom"], true);
  } finally {
    syncCustomAcpRegistry([]);
    syncCustomTrackingRegistry([]);
    assert.equal(AGENT_ORDER.length, prevLen);
    assert.equal(AGENTS["corp-custom"], undefined);
  }
});

test("generic-jsonl supports minimal schema, Unix seconds, ISO timestamps, missing sid/trailing newline, Hook passthrough, archive & conversation", async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-generic-"));
  const now = Date.now() - 30000;
  const nowSec = Math.floor(now / 1000);
  const laterIso = new Date(now + 10000).toISOString();

  try {
    const entry = normalizeCustomTrackingEntry({
      id: "corp-bot",
      name: "Corp Bot",
      format: "generic-jsonl",
      path: dir,
    });
    syncCustomTrackingRegistry([entry]);

    // File 1: minimal schema without sid, using Unix seconds & ISO8601, and NO trailing newline
    const minimalFile = path.join(dir, "minimal-sess.jsonl");
    const minLines = [
      JSON.stringify({ role: "user", text: "帮我查一下网关超时", at: nowSec, cwd: "/repo/gateway", title: "网关超时排查" }),
      JSON.stringify({ role: "assistant", text: "已定位是 upstream keepalive 超时", at: laterIso, model: "corp-llm-v2", inTok: 120, outTok: 45 }),
    ];
    fs.writeFileSync(minimalFile, minLines.join("\n")); // intentionally omit trailing \n

    // File 2: Claude/Cursor style Hook stdin passthrough + archival
    const hookFile = path.join(dir, "hook-sess.jsonl");
    const hookLines = [
      JSON.stringify({ hook_event_name: "SessionStart", session_id: "hk-1", cwd: "/repo/app", timestamp: now }),
      JSON.stringify({ hook_event_name: "UserPromptSubmit", session_id: "hk-1", prompt: "修复登录鉴权", timestamp: now + 1000 }),
      JSON.stringify({ hook_event_name: "PreToolUse", session_id: "hk-1", tool_name: "read_file", tool_input: { path: "src/auth.js" }, timestamp: now + 2000 }),
      JSON.stringify({ hook_event_name: "Stop", session_id: "hk-1", last_assistant_message: "已修复 token 过期校验", timestamp: now + 3000, usage: { input_tokens: 200, output_tokens: 80, cache_read_input_tokens: 50 } }),
      JSON.stringify({ session_id: "hk-1", archived: true, timestamp: now + 4000 }),
    ];
    fs.writeFileSync(hookFile, hookLines.join("\n") + "\n");

    const settings = deepMerge(DEFAULTS, {
      customTrackingAgents: [entry],
      agents: { "corp-bot": true },
      primaryAgents: ["corp-bot"],
    });
    const usage = makeUsage(settings);
    usage.desktopDatabases = () => [];

    const touched = await usage.scan();
    assert.ok(touched.has(dayKey(now, usage.cfg)));

    const m1 = usage.meta.get("minimal-sess");
    assert.ok(m1);
    assert.equal(m1.agent, "corp-bot");
    assert.equal(m1.title, "网关超时排查");
    assert.equal(m1.cwd, "/repo/gateway");
    assert.equal(m1.model, "corp-llm-v2");
    assert.equal(m1.state, "wait");
    assert.equal(m1.out, 45);
    assert.equal(m1.fresh, 120);
    assert.equal(m1.rounds?.[0]?.ask, "帮我查一下网关超时");
    assert.equal(m1.lastText, "已定位是 upstream keepalive 超时");

    const m2 = usage.meta.get("hk-1");
    assert.ok(m2);
    assert.equal(m2.agent, "corp-bot");
    assert.equal(m2.state, "wait");
    assert.equal(m2.out, 80);
    assert.equal(m2.fresh, 200);
    assert.equal(m2.cached, 50);
    assert.equal(m2.lastText, "已修复 token 过期校验");
    assert.equal(usage.hidden("hk-1"), true);

    const conv1 = await readConversation({ jobs: {}, usage }, { agent: "corp-bot", sid: "minimal-sess" });
    assert.equal(conv1.length, 2);
    assert.equal(conv1[0].role, "user");
    assert.equal(conv1[1].text, "已定位是 upstream keepalive 超时");

    const conv2 = conversationMessages("corp-bot", fs.readFileSync(hookFile, "utf8"));
    assert.equal(conv2.length, 2);
    assert.equal(conv2[0].text, "修复登录鉴权");
    assert.equal(conv2[1].text, "已修复 token 过期校验");

    const okDiag = diagnoseCustomTrackingSource(entry, usage);
    assert.equal(okDiag.status, "ok");
    assert.equal(okDiag.fileCount, 2);
    assert.equal(okDiag.sessionCount, 2);
  } finally {
    syncCustomTrackingRegistry([]);
    rmDirSafe(dir);
  }
});

test("reused presets: claude-jsonl spaced JSON, workbuddy-jsonl, codex-jsonl, and opencode-sqlite directory discovery", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-presets-"));
  const now = Date.now() - 45000;
  const isoNow = new Date(now).toISOString();
  const isoDone = new Date(now + 5000).toISOString();

  try {
    const claudeDir = path.join(root, "corp-claude");
    const wbDir = path.join(root, "corp-wb");
    const codexDir = path.join(root, "corp-codex");
    const sqliteDir = path.join(root, "corp-qwen");
    fs.mkdirSync(path.join(claudeDir, "proj-a"), { recursive: true });
    fs.mkdirSync(path.join(wbDir, "proj-b"), { recursive: true });
    fs.mkdirSync(path.join(codexDir, "2026", "12"), { recursive: true });
    fs.mkdirSync(path.join(sqliteDir, "sub"), { recursive: true });

    // Spaced JSON (like Python json.dumps default!) for claude-jsonl
    const claudeSid = "11111111-1111-1111-1111-111111111111";
    const spacedJson = (obj) => JSON.stringify(obj).replace(/"([^"]+)":/g, '"$1": ').replace(/,/g, ", ");
    fs.writeFileSync(
      path.join(claudeDir, "proj-a", `${claudeSid}.jsonl`),
      [
        spacedJson({ type: "user", uuid: "u1", sessionId: claudeSid, cwd: "/repo/cc", timestamp: isoNow, message: { content: "检查spaced json" } }),
        spacedJson({ type: "assistant", uuid: "a1", sessionId: claudeSid, cwd: "/repo/cc", timestamp: isoDone, message: { id: "m1", model: "claude-corp", stop_reason: "end_turn", content: [{ type: "text", text: "已兼容空格 JSON" }], usage: { input_tokens: 30, output_tokens: 15 } } }),
      ].join("\n") + "\n",
    );

    // WorkBuddy JSONL in custom dir
    const wbSid = "22222222-2222-2222-2222-222222222222";
    fs.writeFileSync(
      path.join(wbDir, "proj-b", `${wbSid}.jsonl`),
      [
        JSON.stringify({ type: "message", role: "user", id: "wb-u1", cwd: "/repo/wb", timestamp: now, content: [{ type: "input_text", text: "生成周报" }] }),
        JSON.stringify({ type: "message", role: "assistant", id: "wb-a1", cwd: "/repo/wb", timestamp: now + 2000, status: "completed", content: [{ type: "output_text", text: "周报已生成" }], providerData: { messageId: "pm1", model: "hunyuan-pro", usage: { inputTokens: 50, outputTokens: 25 } } }),
      ].join("\n") + "\n",
    );

    // Codex JSONL in custom dir
    const cxSid = "33333333-3333-3333-3333-333333333333";
    fs.writeFileSync(
      path.join(codexDir, "2026", "12", `rollout-${cxSid}.jsonl`),
      [
        JSON.stringify({ type: "session_meta", timestamp: isoNow, payload: { id: cxSid, cwd: "/repo/cx", originator: "corp-codex" } }),
        JSON.stringify({ type: "turn_context", timestamp: isoNow, payload: { model: "gpt-corp" } }),
        JSON.stringify({ type: "response_item", timestamp: isoNow, payload: { type: "message", role: "user", id: "cx-u1", content: [{ type: "input_text", text: "补单测" }] } }),
        JSON.stringify({ type: "response_item", timestamp: isoDone, payload: { type: "message", role: "assistant", id: "cx-a1", content: [{ type: "output_text", text: "单测已完成" }] } }),
        JSON.stringify({ type: "event_msg", timestamp: isoDone, payload: { type: "task_complete" } }),
      ].join("\n") + "\n",
    );

    // Unrelated dummy SQLite + real OpenCode SQLite in nested dir
    const sqliteBin = resolveSqliteBinary();
    const dummyDb = path.join(sqliteDir, "other.sqlite");
    execFileSync(sqliteBin, [dummyDb, "CREATE TABLE prefs(k TEXT, v TEXT); INSERT INTO prefs VALUES('a','b');"]);
    const validDb = path.join(sqliteDir, "sub", "qwenwork.db");
    execFileSync(sqliteBin, [
      validDb,
      `CREATE TABLE session_v2(id,title,directory,parent_id,model,time_created,time_updated,time_archived,time_busy,time_idle,idle_outcome);
       CREATE TABLE session_message(id,session_id,type,seq,time_created,time_updated,data);
       CREATE TABLE session_part(message_id,session_id,ordinal,type,time_created,time_updated,data);
       INSERT INTO session_v2 VALUES('qw-1','魔改千问测试','/repo/qw',NULL,NULL,${now},${now + 3000},NULL,${now},${now + 3000},'completed');
       INSERT INTO session_message VALUES('u1','qw-1','user',1,${now},${now},${quoteSql({ text: "整理会议纪要", time: { created: now } })});
       INSERT INTO session_message VALUES('a1','qw-1','assistant',2,${now + 1000},${now + 3000},${quoteSql({ content: [], model: { modelID: "qwen-max" }, tokens: { input: 60, output: 30 }, time: { created: now + 1000, completed: now + 3000 }, finish: "stop" })});
       INSERT INTO session_part VALUES('a1','qw-1',0,'text',${now + 1000},${now + 3000},${quoteSql({ type: "text", text: "会议纪要已整理完成" })});`,
    ]);

    const entries = [
      normalizeCustomTrackingEntry({ id: "corp-cc", name: "Corp CC", format: "claude-jsonl", path: claudeDir }),
      normalizeCustomTrackingEntry({ id: "corp-wb", name: "Corp WB", format: "workbuddy-jsonl", path: wbDir }),
      normalizeCustomTrackingEntry({ id: "corp-cx", name: "Corp CX", format: "codex-jsonl", path: codexDir }),
      normalizeCustomTrackingEntry({ id: "corp-qw", name: "Corp QW", format: "opencode-sqlite", path: sqliteDir }),
    ];
    syncCustomTrackingRegistry(entries);

    const settings = deepMerge(DEFAULTS, {
      customTrackingAgents: entries,
      agents: { "corp-cc": true, "corp-wb": true, "corp-cx": true, "corp-qw": true },
      primaryAgents: ["corp-cc", "corp-qw"],
    });
    const usage = makeUsage(settings);
    await usage.scan();

    assert.equal(usage.meta.get(claudeSid)?.agent, "corp-cc");
    assert.equal(usage.meta.get(claudeSid)?.lastText, "已兼容空格 JSON");
    assert.equal(usage.meta.get(claudeSid)?.out, 15);

    assert.equal(usage.meta.get(wbSid)?.agent, "corp-wb");
    assert.equal(usage.meta.get(wbSid)?.lastText, "周报已生成");
    assert.equal(usage.meta.get(wbSid)?.out, 25);

    assert.equal(usage.meta.get(cxSid)?.agent, "corp-cx");
    assert.equal(usage.meta.get(cxSid)?.lastText, "单测已完成");

    assert.equal(usage.meta.get("qw-1")?.agent, "corp-qw");
    assert.equal(usage.meta.get("qw-1")?.lastText, "会议纪要已整理完成");
    assert.equal(usage.meta.get("qw-1")?.out, 30);
    assert.equal(usage.errors.length, 0);

    const ccConv = await readConversation({ jobs: {}, usage }, { agent: "corp-cc", sid: claudeSid });
    assert.equal(ccConv.length, 2);
    const qwConv = await readConversation({ jobs: {}, usage }, { agent: "corp-qw", sid: "qw-1" });
    assert.equal(qwConv.length, 2);
    assert.equal(qwConv[1].text, "会议纪要已整理完成");
  } finally {
    syncCustomTrackingRegistry([]);
    rmDirSafe(root);
  }
});

test("diagnostics cover missing, empty, malformed JSON, schema mismatch, stale window, and prompt builder", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-diag-"));
  try {
    const missing = normalizeCustomTrackingEntry({ id: "corp-m", format: "generic-jsonl", path: path.join(dir, "nope") });
    assert.equal(diagnoseCustomTrackingSource(missing, null).status, "missing");

    const emptyDir = path.join(dir, "empty");
    fs.mkdirSync(emptyDir);
    const emptyEntry = normalizeCustomTrackingEntry({ id: "corp-e", format: "generic-jsonl", path: emptyDir });
    assert.equal(diagnoseCustomTrackingSource(emptyEntry, null).status, "empty");

    const badJsonDir = path.join(dir, "bad-json");
    fs.mkdirSync(badJsonDir);
    fs.writeFileSync(path.join(badJsonDir, "a.jsonl"), "not-json\n");
    const badEntry = normalizeCustomTrackingEntry({ id: "corp-b", format: "generic-jsonl", path: badJsonDir });
    const badDiag = diagnoseCustomTrackingSource(badEntry, null);
    assert.equal(badDiag.status, "warn");
    assert.ok(badDiag.message.includes("JSON"));

    const mismatchDir = path.join(dir, "mismatch");
    fs.mkdirSync(mismatchDir);
    fs.writeFileSync(path.join(mismatchDir, "a.jsonl"), JSON.stringify({ role: "user", text: "hi" }) + "\n");
    const mismatchEntry = normalizeCustomTrackingEntry({ id: "corp-mm", format: "claude-jsonl", path: mismatchDir });
    const mmDiag = diagnoseCustomTrackingSource(mismatchEntry, null);
    assert.equal(mmDiag.status, "warn");
    assert.ok(mmDiag.message.includes("claude-jsonl"));

    const staleDiag = diagnoseCustomTrackingSource(badEntry, null, { floor: Date.now() + 60000, isPrimary: false });
    assert.equal(staleDiag.status, "warn");

    const prompt = buildCustomTrackingPrompt({ id: "corp-ai", name: "公司 AI", format: "generic-jsonl", path: "" }, { homeDir: "/tmp/u" });
    assert.ok(prompt.includes("corp-ai"));
    assert.ok(prompt.includes(defaultCustomTrackingDir("corp-ai", { homeDir: "/tmp/u" })));
    assert.ok(prompt.includes("UserPromptSubmit"));
  } finally {
    rmDirSafe(dir);
  }
});

test("discoverCustomTrackingCandidates auto-fingerprints forked clients, skips builtins/encrypted DBs/unrelated DBs, and respects existing entries", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-discover-"));
  const homeDir = path.join(root, "home");
  const xdgConfig = path.join(root, "xdg-config");
  const xdgData = path.join(root, "xdg-data");
  const now = Date.now() - 15000;

  try {
    // Built-in ~/.claude/projects must be ignored
    fs.mkdirSync(path.join(homeDir, ".claude", "projects", "p0"), { recursive: true });
    fs.writeFileSync(
      path.join(homeDir, ".claude", "projects", "p0", "b.jsonl"),
      JSON.stringify({ type: "user", uuid: "b1", sessionId: "b1", message: { content: "builtin" } }) + "\n",
    );

    // 1. Generic JSONL drop folder inside ~/.agent-deck/custom-events/my-hook-bot
    const dropDir = path.join(homeDir, ".agent-deck", "custom-events", "my-hook-bot");
    fs.mkdirSync(dropDir, { recursive: true });
    fs.writeFileSync(
      path.join(dropDir, "s1.jsonl"),
      JSON.stringify({ role: "user", text: "hello hook", at: now }) + "\n",
    );

    // 2. Modified Claude Code under ~/.corp-claude/projects
    const corpCcProjects = path.join(homeDir, ".corp-claude", "projects", "repo1");
    fs.mkdirSync(corpCcProjects, { recursive: true });
    fs.writeFileSync(
      path.join(corpCcProjects, "c1.jsonl"),
      JSON.stringify({ type: "user", uuid: "u1", sessionId: "c1", message: { content: "hi corp claude" } }) + "\n",
    );

    // 3. Modified WorkBuddy under ~/.corp-wb/projects
    const corpWbProjects = path.join(homeDir, ".corp-wb", "projects", "repo2");
    fs.mkdirSync(corpWbProjects, { recursive: true });
    fs.writeFileSync(
      path.join(corpWbProjects, "w1.jsonl"),
      JSON.stringify({ type: "message", role: "user", content: [{ type: "input_text", text: "hi corp wb" }] }) + "\n",
    );

    // 4. Modified QwenWork / OpenCode SQLite under ~/.corp-qwen/.harness/u1/qwenwork/qwenwork.db
    const corpQwenDir = path.join(homeDir, ".corp-qwen", ".harness", "u1", "qwenwork");
    fs.mkdirSync(corpQwenDir, { recursive: true });
    const sqliteBin = resolveSqliteBinary();
    const qwenDb = path.join(corpQwenDir, "qwenwork.db");
    execFileSync(sqliteBin, [
      qwenDb,
      `CREATE TABLE session_v2(id,title,directory,parent_id,model,time_created,time_updated,time_archived,time_busy,time_idle,idle_outcome);
       CREATE TABLE session_message(id,session_id,type,seq,time_created,time_updated,data);
       CREATE TABLE session_part(message_id,session_id,ordinal,type,time_created,time_updated,data);`,
    ]);

    // 5. Encrypted / non-SQLite .db file + unrelated SQLite DB in xdgConfig should be safely skipped
    const noiseAppDir = path.join(xdgConfig, "NoiseApp");
    fs.mkdirSync(noiseAppDir, { recursive: true });
    fs.writeFileSync(path.join(noiseAppDir, "encrypted.db"), Buffer.from("NOT_SQLITE_CIPHER_BYTES_0123456789"));
    execFileSync(sqliteBin, [path.join(noiseAppDir, "prefs.sqlite"), "CREATE TABLE kv(k TEXT, v TEXT);"]);

    // 6. Desktop app folder in xdgConfig with valid OpenCode SQLite
    const corpDeskDir = path.join(xdgConfig, "CorpWorkDesk");
    fs.mkdirSync(corpDeskDir, { recursive: true });
    execFileSync(sqliteBin, [
      path.join(corpDeskDir, "work.db"),
      `CREATE TABLE session(id,title,directory,parent_id,model,time_created,time_updated,time_busy,time_idle,idle_outcome);
       CREATE TABLE message(id,session_id,time_created,time_updated,data);
       CREATE TABLE part(id,session_id,message_id,time_created,time_updated,data);`,
    ]);

    // Direct format detection check
    const detCc = await detectCustomTrackingFormat(path.join(homeDir, ".corp-claude", "projects"));
    assert.equal(detCc?.format, "claude-jsonl");
    const detSql = await detectCustomTrackingFormat(corpDeskDir);
    assert.equal(detSql?.format, "opencode-sqlite");
    const detNoise = await detectCustomTrackingFormat(noiseAppDir);
    assert.equal(detNoise, null);

    // Discovery run
    const cands = await discoverCustomTrackingCandidates({
      homeDir,
      platform: "linux",
      env: { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData },
      customAcpList: [{ id: "corp-wb" }], // test ID collision avoidance
      builtinPaths: [path.join(homeDir, ".claude", "projects")],
    });

    const byFormat = new Map(cands.map((c) => [c.path, c]));
    assert.equal(byFormat.get(dropDir)?.format, "generic-jsonl");
    assert.equal(byFormat.get(dropDir)?.id, "my-hook-bot");

    assert.equal(byFormat.get(path.join(homeDir, ".corp-claude", "projects"))?.format, "claude-jsonl");
    assert.equal(byFormat.get(path.join(homeDir, ".corp-claude", "projects"))?.id, "corp-claude");

    const wbCand = byFormat.get(path.join(homeDir, ".corp-wb", "projects"));
    assert.equal(wbCand?.format, "workbuddy-jsonl");
    assert.notEqual(wbCand?.id, "corp-wb"); // avoided collision with customAcpList

    assert.equal(byFormat.get(path.join(homeDir, ".corp-qwen"))?.format, "opencode-sqlite");
    assert.equal(byFormat.get(corpDeskDir)?.format, "opencode-sqlite");

    // Ensure noise/builtin folders were NOT included
    assert.equal(cands.some((c) => c.path.includes(".claude") || c.path.includes("NoiseApp")), false);

    // Re-running with existingEntries skips already configured sources
    const afterExisting = await discoverCustomTrackingCandidates({
      homeDir,
      platform: "linux",
      env: { XDG_CONFIG_HOME: xdgConfig, XDG_DATA_HOME: xdgData },
      existingEntries: [
        { id: "corp-claude", format: "claude-jsonl", path: path.join(homeDir, ".corp-claude", "projects") },
      ],
    });
    assert.equal(afterExisting.some((c) => c.id === "corp-claude"), false);
  } finally {
    rmDirSafe(root);
  }
});

test("enterprise edge cases: dual QwenWork storage prefers newer SQLite, runtime skips encrypted DBs, macOS XDG paths, message.parts & Electron noise skip", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-edge-"));
  const homeDir = path.join(root, "home");
  const now = Date.now() - 10000;
  const sqliteBin = resolveSqliteBinary();

  try {
    // 1. Dual storage in ~/.corp-qwen2: stale projects/old.jsonl + newer 4-level .harness/org/u1/qwenwork/qwenwork.db
    const qwen2Root = path.join(homeDir, ".corp-qwen2");
    const staleJsonl = path.join(qwen2Root, "projects", "old.jsonl");
    fs.mkdirSync(path.dirname(staleJsonl), { recursive: true });
    fs.writeFileSync(staleJsonl, JSON.stringify({ type: "user", uuid: "o1", sessionId: "o1", message: { content: "old" } }) + "\n");
    const pastSec = (Date.now() - 86400000) / 1000;
    fs.utimesSync(staleJsonl, pastSec, pastSec);

    const deepDbDir = path.join(qwen2Root, ".harness", "org", "u1", "qwenwork");
    fs.mkdirSync(deepDbDir, { recursive: true });
    const qwen2Db = path.join(deepDbDir, "qwenwork.db");
    execFileSync(sqliteBin, [
      qwen2Db,
      `CREATE TABLE session_v2(id,title,directory,parent_id,model,time_created,time_updated,time_archived,time_busy,time_idle,idle_outcome);
       CREATE TABLE session_message(id,session_id,type,seq,time_created,time_updated,data);
       CREATE TABLE session_part(message_id,session_id,ordinal,type,time_created,time_updated,data);
       INSERT INTO session_v2 VALUES('qw2-1','新版本对话','/repo/qw2',NULL,NULL,${now},${now + 2000},NULL,${now},${now + 2000},'completed');
       INSERT INTO session_message VALUES('u1','qw2-1','user',1,${now},${now},${quoteSql({ text: "查新版库", time: { created: now } })});
       INSERT INTO session_message VALUES('a1','qw2-1','assistant',2,${now + 1000},${now + 2000},${quoteSql({ content: [], model: { modelID: "qwen-max" }, time: { created: now + 1000, completed: now + 2000 }, finish: "stop" })});
       INSERT INTO session_part VALUES('a1','qw2-1',0,'text',${now + 1000},${now + 2000},${quoteSql({ type: "text", text: "命中新版 SQLite" })});`,
    ]);
    // Also place an encrypted SQLCipher-like DB in the same dir + Electron noise dirs
    fs.writeFileSync(path.join(qwen2Root, "auth_encrypted.db"), Buffer.from("CIPHER_HEADER_NOT_SQLITE_123456"));
    fs.mkdirSync(path.join(qwen2Root, "IndexedDB", "chrome_0.indexeddb.leveldb"), { recursive: true });
    fs.writeFileSync(path.join(qwen2Root, "IndexedDB", "chrome_0.indexeddb.leveldb", "0001.jsonl"), JSON.stringify({ role: "user", text: "noise" }) + "\n");

    // 2. macOS XDG paths (~/.config/corp-cli/projects + ~/.local/share/corp-oc/app.db)
    const xdgCliDir = path.join(homeDir, ".config", "corp-cli", "projects");
    fs.mkdirSync(xdgCliDir, { recursive: true });
    fs.writeFileSync(
      path.join(xdgCliDir, "p1.jsonl"),
      JSON.stringify({ type: "user", sessionId: "q-parts-1", timestamp: now, message: { parts: [{ text: "来自 message.parts 的提问" }] } }) + "\n"
      + JSON.stringify({ type: "assistant", sessionId: "q-parts-1", timestamp: now + 1000, message: { parts: [{ text: "来自 parts 的回答" }] } }) + "\n",
    );

    const xdgShareDir = path.join(homeDir, ".local", "share", "corp-oc");
    fs.mkdirSync(xdgShareDir, { recursive: true });
    execFileSync(sqliteBin, [
      path.join(xdgShareDir, "app.db"),
      `CREATE TABLE session(id,title,directory,parent_id,model,time_created,time_updated,time_busy,time_idle,idle_outcome);
       CREATE TABLE message(id,session_id,time_created,time_updated,data);
       CREATE TABLE part(id,session_id,message_id,time_created,time_updated,data);`,
    ]);

    // Ensure message.parts JSONL is detected as generic-jsonl, NOT claude-jsonl
    const partsDet = await detectCustomTrackingFormat(xdgCliDir);
    assert.equal(partsDet?.format, "generic-jsonl");

    // Discover on darwin: must find qwen2Root as opencode-sqlite, plus both macOS XDG dirs
    const cands = await discoverCustomTrackingCandidates({
      homeDir,
      platform: "darwin",
      env: {},
    });
    const byPath = new Map(cands.map((c) => [c.path, c]));
    assert.equal(byPath.get(qwen2Root)?.format, "opencode-sqlite");
    assert.equal(byPath.get(xdgCliDir)?.format, "generic-jsonl");
    assert.equal(byPath.get(xdgShareDir)?.format, "opencode-sqlite");

    // Runtime AgentUsage.scan() on qwen2Root + xdgCliDir must parse valid DB & message.parts cleanly with 0 errors
    const qwEntry = normalizeCustomTrackingEntry({ id: "corp-qw2", format: "opencode-sqlite", path: qwen2Root });
    const partsEntry = normalizeCustomTrackingEntry({ id: "corp-parts", format: "generic-jsonl", path: xdgCliDir });
    syncCustomTrackingRegistry([qwEntry, partsEntry]);
    const settings = deepMerge(DEFAULTS, {
      customTrackingAgents: [qwEntry, partsEntry],
      agents: { "corp-qw2": true, "corp-parts": true },
      primaryAgents: ["corp-qw2", "corp-parts"],
    });
    const usage = makeUsage(settings);
    await usage.scan();

    assert.equal(usage.errors.length, 0);
    assert.equal(usage.meta.get("qw2-1")?.lastText, "命中新版 SQLite");
    assert.equal(usage.meta.get("q-parts-1")?.lastText, "来自 parts 的回答");
    assert.equal(usage.meta.get("q-parts-1")?.rounds?.[0]?.ask, "来自 message.parts 的提问");
  } finally {
    syncCustomTrackingRegistry([]);
    rmDirSafe(root);
  }
});

test("QA regressions: journal link round-trip, AutoLog.agentOn, snake_case session_id, gemini-style tokens, watcher cleanup & partial OpenCode DB rejection", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-qa-"));
  const now = Date.now() - 5000;
  const iso = new Date(now).toISOString();
  const sqliteBin = resolveSqliteBinary();

  try {
    // 1. Journal linkLine + parseLink round-trip for custom tracking agent
    const customEntry = normalizeCustomTrackingEntry({
      id: "corp-link",
      name: "Corp Link Bot",
      format: "generic-jsonl",
      path: root,
    });
    syncCustomTrackingRegistry([customEntry]);
    const line = linkLine("  ", "corp-link", "排查网关超时", "sess-link-1");
    assert.ok(line.includes("obsidian://agent-deck?do=open&agent=corp-link&sid=sess-link-1"));
    const parsedLink = parseLink(line);
    assert.deepEqual(parsedLink, { agent: "corp-link", sid: "sess-link-1", title: "排查网关超时" });

    // 2. ingestClaudeLine with snake_case session_id (e.g. Claude-3p audit.jsonl)
    const usage = makeUsage(deepMerge(DEFAULTS, {
      customTrackingAgents: [customEntry],
      agents: { "corp-link": true },
      primaryAgents: ["corp-link"],
    }));
    const fc = usage.ensureFile(path.join(root, "audit.jsonl"), "corp-link");
    const touched = new Set();
    ingestClaudeLine({ usage }, JSON.stringify({
      type: "user",
      uuid: "u-snake",
      session_id: "real-snake-sid-1",
      timestamp: iso,
      message: { content: "检查 audit 蛇形 session_id" },
    }), fc, touched);
    assert.equal(fc.sid, "real-snake-sid-1");
    assert.equal(usage.meta.get("real-snake-sid-1")?.rounds?.[0]?.ask, "检查 audit 蛇形 session_id");

    // 3. generic-jsonl Gemini-CLI-style type=gemini + tokens={input, output, cached}
    const gemDir = path.join(root, "gem-fork");
    fs.mkdirSync(gemDir, { recursive: true });
    fs.writeFileSync(
      path.join(gemDir, "s1.jsonl"),
      [
        JSON.stringify({ type: "user", id: "gu1", timestamp: iso, content: "帮我检查日志" }),
        JSON.stringify({
          type: "gemini",
          id: "ga1",
          timestamp: new Date(now + 2000).toISOString(),
          model: "gemini-2.5-pro",
          content: "已完成检查",
          tokens: { input: 100, output: 40, cached: 60 },
        }),
      ].join("\n") + "\n",
    );
    const gemEntry = normalizeCustomTrackingEntry({ id: "corp-gem", name: "Corp Gem", format: "generic-jsonl", path: gemDir });
    syncCustomTrackingRegistry([gemEntry]);
    const gemUsage = makeUsage(deepMerge(DEFAULTS, {
      customTrackingAgents: [gemEntry],
      agents: { "corp-gem": true },
      primaryAgents: ["corp-gem"],
    }));
    gemUsage.desktopDatabases = () => [];
    await gemUsage.scan();
    const gemMeta = gemUsage.meta.get("s1");
    assert.equal(gemMeta?.lastText, "已完成检查");
    assert.equal(gemMeta?.model, "gemini-2.5-pro");
    assert.equal(gemMeta?.fresh, 100);
    assert.equal(gemMeta?.out, 40);
    assert.equal(gemMeta?.cached, 60);

    // 4. AutoLog.agentOn & watchCustomTrackingDirs cleanup on disable
    const bundle = await loadPluginBundle(`
      export { AutoLog } from "./src/autolog.js";
      export { watchCustomTrackingDirs, closeCustomTrackingWatchers } from "./src/agent-watchers.js";
      export { normalizeCustomTrackingEntry, syncCustomTrackingRegistry } from "./src/custom-tracking.js";
      export { DEFAULTS, deepMerge } from "./src/constants.js";
    `);
    const bEntry = bundle.normalizeCustomTrackingEntry({
      id: "corp-watch",
      name: "Corp Watch",
      format: "generic-jsonl",
      path: gemDir,
    });
    bundle.syncCustomTrackingRegistry([bEntry]);
    const bSettings = bundle.deepMerge(bundle.DEFAULTS, {
      customTrackingAgents: [bEntry],
      agents: { "corp-watch": true },
    });
    const fakePlugin = {
      settings: bSettings,
      agentEnabled: (id) => bSettings.agents[id] !== false,
      isLocalTrackingEnabled: () => true,
      scanNow: async () => {},
      _unloaded: false,
    };
    const autoLog = new bundle.AutoLog(fakePlugin);
    assert.equal(autoLog.agentOn("corp-watch"), true);
    bSettings.agents["corp-watch"] = false;
    assert.equal(autoLog.agentOn("corp-watch"), false);
    bSettings.agents["corp-watch"] = true;

    bundle.watchCustomTrackingDirs(fakePlugin);
    assert.equal(fakePlugin._customTrackingWatchers?.has("corp-watch"), true);
    bSettings.agents["corp-watch"] = false;
    bSettings.customTrackingAgents[0].enabled = false;
    bundle.watchCustomTrackingDirs(fakePlugin, { onlyAgent: "corp-watch" });
    assert.equal(fakePlugin._customTrackingWatchers?.has("corp-watch"), false);
    bundle.closeCustomTrackingWatchers(fakePlugin);
    bundle.syncCustomTrackingRegistry([]);

    // 5. isOpenCodeSqliteDb requires `part` / `session_part` & skips Electron telemetry DB names
    const partialDb = path.join(root, "partial.db");
    execFileSync(sqliteBin, [
      partialDb,
      `CREATE TABLE session(id,title); CREATE TABLE message(id,session_id);`,
    ]);
    assert.equal(await isOpenCodeSqliteDb(partialDb), false);

    const telemetryDir = path.join(root, "telemetry-app");
    fs.mkdirSync(telemetryDir, { recursive: true });
    execFileSync(sqliteBin, [
      path.join(telemetryDir, "declarative_performance_observer.db"),
      `CREATE TABLE session(id); CREATE TABLE message(id); CREATE TABLE part(id);`,
    ]);
    assert.equal(await detectCustomTrackingFormat(telemetryDir), null);
    assert.deepEqual(discoverCustomSqliteDbs(telemetryDir), []);
  } finally {
    syncCustomTrackingRegistry([]);
    rmDirSafe(root);
  }
});
