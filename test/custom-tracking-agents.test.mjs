import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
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
} from "../src/tracking/custom-tracking.js";
import { syncCustomAcpRegistry, normalizeCustomAcpId, normalizeCustomAcpEntry } from "../src/delegation/custom-acp.js";
import {
  buildCustomTrackingPrompt,
  buildGenericJsonlConversation,
  detectCustomTrackingFormat,
  diagnoseCustomTrackingSource,
  discoverCustomTrackingCandidates,
  ingestGenericJsonlLine,
  isOpenCodeSqliteDb,
} from "../src/adapters/generic-jsonl-sessions.js";
import { AgentUsage } from "../src/tracking/readers.js";
import { buildLiveSessions } from "../src/tracking/usage-summary.js";
import { packFile, unpackFile, USAGE_CACHE_VERSION } from "../src/tracking/usage-cache.js";
import { discoverCustomSqliteDbs } from "../src/tracking/usage-adapters.js";
import { ingestClaudeLine } from "../src/tracking/agent-ingestors.js";
import { linkLine, parseLink } from "../src/journal/core.js";
import { conversationMessages, readConversation } from "../src/delegation/conversation.js";
import { applyHarnessDetection } from "../src/delegation/harness-detect.js";
import { resolveSqliteBinary } from "../src/infra/sqlite.js";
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
      export { AutoLog } from "./src/journal/autolog.js";
      export { watchCustomTrackingDirs, closeCustomTrackingWatchers } from "./src/tracking/agent-watchers.js";
      export { normalizeCustomTrackingEntry, syncCustomTrackingRegistry } from "./src/tracking/custom-tracking.js";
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

test("custom tracking bugfixes: glyph, openSession, canOpenClient, force rescan, discovery caps & 50+ count", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-fix1-"));
  const now = Date.now();
  const tenMinAgo = now - 10 * 60 * 1000;

  try {
    // 1. Custom tracking & custom ACP AGENTS[id].glyph + MenuBar state non-empty glyph
    const trackEntry = normalizeCustomTrackingEntry({ id: "corp-glyph", name: "Corp Glyph", format: "generic-jsonl", path: root });
    syncCustomTrackingRegistry([trackEntry]);
    assert.ok(typeof AGENTS["corp-glyph"]?.glyph === "string" && AGENTS["corp-glyph"].glyph.length > 0);
    syncCustomAcpRegistry([{ id: "corp-acp-g", name: "Corp ACP", command: "corp-acp", args: "acp" }]);
    assert.ok(typeof AGENTS["corp-acp-g"]?.glyph === "string" && AGENTS["corp-acp-g"].glyph.length > 0);
    syncCustomAcpRegistry([]);
    syncCustomTrackingRegistry([]);

    const bundle = await loadPluginBundle(`
      export { openSession } from "./src/notes/sessions.js";
      export { canOpenClient } from "./src/delegation/workflow.js";
      export { buildMenuBarState } from "./src/menubar/state.js";
      export { scanNow } from "./src/host/scan-coordinator.js";
      export { closeCustomTrackingWatchers } from "./src/tracking/agent-watchers.js";
      export { AgentUsage } from "./src/tracking/readers.js";
      export { normalizeCustomTrackingEntry, syncCustomTrackingRegistry } from "./src/tracking/custom-tracking.js";
      export { AGENTS, DEFAULTS, deepMerge } from "./src/constants.js";
    `);

    const bEntry = bundle.normalizeCustomTrackingEntry({ id: "corp-ui", name: "Corp UI", format: "generic-jsonl", path: root });
    bundle.syncCustomTrackingRegistry([bEntry]);
    const bAllOff = Object.fromEntries(Object.keys(bundle.AGENTS).map((k) => [k, false]));
    const bs = bundle.deepMerge(bundle.DEFAULTS, {
      customTrackingAgents: [bEntry],
      agents: { ...bAllOff, "corp-ui": true },
      primaryAgents: [],
      primaryAgentsInitialized: true,
      menuBarAgentScope: "all",
    });
    const openedConvs = [];
    const notices = [];
    const fakePlugin = {
      _unloaded: false,
      settings: bs,
      jobs: {},
      usage: {
        meta: new Map([["s-ui", { sid: "s-ui", agent: "corp-ui", title: "UI Title", cwd: "/repo/ui", lastAt: now - 1000, state: "wait" }]]),
        titles: new Map(),
        hasClientTitle: () => false,
        hidden: () => false,
      },
      store: { get: () => null, cfg: bs, merge: () => {}, prune: () => {} },
      agentEnabled: (id) => bs.agents[id] !== false,
      isLocalTrackingEnabled: () => true,
      primaryAgents: () => [],
      liveSessions: () => [{ sid: "s-ui", agent: "corp-ui", state: "wait", lastAt: now - 1000, title: "UI Title", cwd: "/repo/ui", app: "custom" }],
      sessionProgressText: () => "",
      notice: (msg) => notices.push(msg),
      openConversation: (sess) => { openedConvs.push(sess); return true; },
    };

    // MenuBar emits non-empty glyph on both sessions and agents
    const mb = bundle.buildMenuBarState(fakePlugin);
    assert.ok(mb.sessions.length === 1 && typeof mb.sessions[0].glyph === "string" && mb.sessions[0].glyph.length > 0);
    assert.ok(mb.agents.some((a) => a.id === "corp-ui" && typeof a.glyph === "string" && a.glyph.length > 0));

    // 2. openSession opens ConversationModal with merged meta; canOpenClient hides desktop button; empty sid notifies
    assert.equal(bundle.canOpenClient({ agent: "corp-ui", sid: "s-ui" }), false);
    assert.equal(bundle.openSession(fakePlugin, "corp-ui", "s-ui", "custom", { sid: "s-ui", agent: "corp-ui" }), true);
    assert.equal(openedConvs.length, 1);
    assert.equal(openedConvs[0].title, "UI Title");
    assert.equal(openedConvs[0].cwd, "/repo/ui");
    assert.equal(bundle.openSession(fakePlugin, "corp-ui", "", "custom", {}), false);
    assert.equal(notices.length, 1);

    // 3. scanNow(true) discovers newly added source modified 10 min ago, re-parses after format change, and purges on delete
    const srcDir = path.join(root, "rescan-src");
    fs.mkdirSync(srcDir, { recursive: true });
    const srcFile = path.join(srcDir, "s-10m.jsonl");
    fs.writeFileSync(srcFile, [
      JSON.stringify({ role: "user", text: "十分钟前的提问", at: tenMinAgo }),
      JSON.stringify({ role: "assistant", text: "十分钟前的回复", at: tenMinAgo + 2000, outTok: 12 }),
    ].join("\n") + "\n");
    fs.utimesSync(srcFile, tenMinAgo / 1000, tenMinAgo / 1000);

    const eClaudeFmt = bundle.normalizeCustomTrackingEntry({ id: "corp-rs", name: "RS", format: "claude-jsonl", path: srcDir });
    bundle.syncCustomTrackingRegistry([eClaudeFmt]);
    const rsAllOff = Object.fromEntries(Object.keys(bundle.AGENTS).map((k) => [k, false]));
    const rsSettings = bundle.deepMerge(bundle.DEFAULTS, {
      customTrackingAgents: [eClaudeFmt],
      agents: { ...rsAllOff, "corp-rs": true },
      agentHistory: { "corp-rs": 30 },
      primaryAgents: [],
      primaryAgentsInitialized: true,
    });
    const rsUsage = new bundle.AgentUsage({ cfg: rsSettings, settings: rsSettings });
    for (const k of ["readCodexTitles", "readCodexArchived", "readClaudeDesktop", "readClaudeSideChats", "applyClaudeDesktop", "readCursorMeta", "readGrokBotSessions", "readMuseSessions", "readKimiCodeSessions", "readDoubaoWorkSessions", "readGeminiCliSessions", "readChatCutSessions"]) {
      rsUsage[k] = async () => {};
    }
    rsUsage.desktopDatabases = () => [];
    rsUsage.maybeSaveCache = () => false;
    rsUsage.lastScan = now - 5000;
    const rsPlugin = {
      _unloaded: false,
      _usageReady: Promise.resolve(),
      settings: rsSettings,
      jobs: {},
      usage: rsUsage,
      store: { cfg: rsSettings, merge: () => {}, prune: () => {} },
      delegator: { resolveHandoffs: () => {}, retryBackgroundResults: () => {} },
      journalSync: { run: async () => {} },
      syncJournalCutoff: () => {},
      refreshUI: () => {},
      refreshExternalState: async () => false,
      scanNow: async () => {},
      agentEnabled: (id) => rsSettings.agents[id] !== false,
      isPrimary: () => false,
      isLocalTrackingEnabled: () => true,
      notice: () => {},
    };
    await bundle.scanNow(rsPlugin, true);
    assert.equal(rsUsage.files.has(srcFile), true);
    assert.equal(rsUsage.meta.has("s-10m"), false); // mismatched claude-jsonl format

    const eGenericFmt = bundle.normalizeCustomTrackingEntry({ id: "corp-rs", name: "RS", format: "generic-jsonl", path: srcDir });
    bundle.syncCustomTrackingRegistry([eGenericFmt]);
    rsSettings.customTrackingAgents = [eGenericFmt];
    await bundle.scanNow(rsPlugin, true);
    assert.equal(rsUsage.meta.get("s-10m")?.lastText, "十分钟前的回复");

    bundle.syncCustomTrackingRegistry([]);
    rsSettings.customTrackingAgents = [];
    delete rsSettings.agents["corp-rs"];
    await bundle.scanNow(rsPlugin, true);
    assert.equal(rsUsage.files.has(srcFile), false);
    assert.equal(rsUsage.meta.has("s-10m"), false);
    bundle.closeCustomTrackingWatchers(rsPlugin);
    rsPlugin._unloaded = true;

    // 4. discoverCustomTrackingCandidates finds dot-dir > 60 and XDG ~/.config even with > 100 osUserDataDir folders
    const discHome = path.join(root, "disc-home");
    const appData = path.join(root, "app-data");
    const xdgCfg = path.join(discHome, ".config", "xdg-corp-bot", "projects");
    const lateDot = path.join(discHome, ".zzz-late-corp", "projects");
    fs.mkdirSync(discHome, { recursive: true });
    fs.mkdirSync(appData, { recursive: true });
    fs.mkdirSync(xdgCfg, { recursive: true });
    fs.mkdirSync(lateDot, { recursive: true });
    for (let i = 0; i < 65; i++) {
      fs.mkdirSync(path.join(discHome, `.aaa-noise-${String(i).padStart(3, "0")}`), { recursive: true });
    }
    for (let i = 0; i < 105; i++) {
      fs.mkdirSync(path.join(appData, `AAA-NoiseApp-${String(i).padStart(3, "0")}`), { recursive: true });
    }
    fs.writeFileSync(path.join(lateDot, "d1.jsonl"), JSON.stringify({ role: "user", text: "late dot", at: now }) + "\n");
    fs.writeFileSync(path.join(xdgCfg, "x1.jsonl"), JSON.stringify({ role: "user", text: "xdg bot", at: now }) + "\n");

    const cands = await discoverCustomTrackingCandidates({
      homeDir: discHome,
      platform: "linux",
      env: { XDG_CONFIG_HOME: appData, XDG_DATA_HOME: path.join(root, "xdg-data-empty") },
    });
    assert.equal(cands.some((c) => c.path === lateDot), true);
    assert.equal(cands.some((c) => c.path === xdgCfg), true);

    // 5. diagnoseCustomTrackingSource keeps numeric fileCount === 50 while displaying "50+"
    const manyDir = path.join(root, "many-files");
    fs.mkdirSync(manyDir, { recursive: true });
    for (let i = 0; i < 52; i++) {
      fs.writeFileSync(path.join(manyDir, `f-${i}.jsonl`), JSON.stringify({ role: "user", text: `hi ${i}`, at: now }) + "\n");
    }
    const manyEntry = normalizeCustomTrackingEntry({ id: "corp-many", format: "generic-jsonl", path: manyDir });
    const manyDiag = diagnoseCustomTrackingSource(manyEntry, null, { isPrimary: true });
    assert.equal(manyDiag.fileCount, 50);
    assert.ok(manyDiag.message.includes("50+"));
  } finally {
    syncCustomTrackingRegistry([]);
    rmDirSafe(root);
  }
});

test("custom tracking bugfixes: multi-session JSONL, depth-7 Claude-3p vs audit.jsonl, .jsonl.zst, partial SQLite, and watchers", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-fix2-"));
  const now = Date.now() - 5000;
  const iso1 = new Date(now).toISOString();
  const iso2 = new Date(now + 2000).toISOString();
  const sqliteBin = resolveSqliteBinary();

  try {
    // 6. Multi-session single generic-jsonl & claude-jsonl + cache round-trip
    const multiGenDir = path.join(root, "multi-gen");
    const multiCcDir = path.join(root, "multi-cc");
    fs.mkdirSync(multiGenDir, { recursive: true });
    fs.mkdirSync(multiCcDir, { recursive: true });

    const multiGenFile = path.join(multiGenDir, "events.jsonl");
    fs.writeFileSync(multiGenFile, [
      JSON.stringify({ sid: "gen-A", role: "user", text: "问A", at: now, cwd: "/repo/A" }),
      JSON.stringify({ sid: "gen-A", role: "assistant", text: "答A", at: now + 500, outTok: 10 }),
      JSON.stringify({ sid: "gen-B", role: "user", text: "问B", at: now + 1000, cwd: "/repo/B" }),
      JSON.stringify({ sid: "gen-B", role: "assistant", text: "答B", at: now + 1500, outTok: 20 }),
    ].join("\n") + "\n");

    fs.writeFileSync(path.join(multiCcDir, "shared.jsonl"), [
      JSON.stringify({ type: "user", uuid: "cu1", session_id: "cc-A", cwd: "/repo/ccA", timestamp: iso1, message: { content: "CC问A" } }),
      JSON.stringify({ type: "assistant", uuid: "ca1", session_id: "cc-A", timestamp: iso1, message: { id: "mA", model: "claude-a", stop_reason: "end_turn", content: [{ type: "text", text: "CC答A" }], usage: { input_tokens: 10, output_tokens: 5 } } }),
      JSON.stringify({ type: "user", uuid: "cu2", session_id: "cc-B", cwd: "/repo/ccB", timestamp: iso2, message: { content: "CC问B" } }),
      JSON.stringify({ type: "assistant", uuid: "ca2", session_id: "cc-B", timestamp: iso2, message: { id: "mB", model: "claude-b", stop_reason: "end_turn", content: [{ type: "text", text: "CC答B" }], usage: { input_tokens: 20, output_tokens: 8 } } }),
    ].join("\n") + "\n");

    const eMultiGen = normalizeCustomTrackingEntry({ id: "corp-mg", name: "MG", format: "generic-jsonl", path: multiGenDir });
    const eMultiCc = normalizeCustomTrackingEntry({ id: "corp-mc", name: "MC", format: "claude-jsonl", path: multiCcDir });

    // 7. Depth-7 Claude-3p canonical transcript vs sibling audit.jsonl, plus standalone audit.jsonl fallback
    const c3pRoot = path.join(root, "Claude-3p");
    const sessDir = path.join(c3pRoot, "local-agent-mode-sessions", "org1", "u1", "wrap-id");
    const deepProj = path.join(sessDir, ".claude", "projects", "session");
    fs.mkdirSync(deepProj, { recursive: true });
    // Sibling audit.jsonl with incomplete status / zero tokens must be skipped when deep .claude/projects/*.jsonl exists
    fs.writeFileSync(path.join(sessDir, "audit.jsonl"), [
      JSON.stringify({ type: "user", uuid: "au1", session_id: "real-deep-sid", timestamp: iso1, message: { content: "wrapper ask" } }),
      JSON.stringify({ type: "assistant", uuid: "aa1", session_id: "real-deep-sid", timestamp: iso1, message: { id: "am1", model: "hy4", stop_reason: null, content: [{ type: "text", text: "partial" }], usage: { input_tokens: 0, output_tokens: 0 } } }),
    ].join("\n") + "\n");
    fs.writeFileSync(path.join(deepProj, "real-deep-sid.jsonl"), [
      JSON.stringify({ type: "user", uuid: "du1", session_id: "real-deep-sid", cwd: "/repo/c3p", timestamp: iso1, message: { content: "深层对话" } }),
      JSON.stringify({ type: "assistant", uuid: "da1", session_id: "real-deep-sid", timestamp: iso2, message: { id: "dm1", model: "hy4-preview", stop_reason: "end_turn", content: [{ type: "text", text: "深层完整回复" }], usage: { input_tokens: 100, cache_read_input_tokens: 300, output_tokens: 77 } } }),
    ].join("\n") + "\n");

    const standaloneAuditDir = path.join(root, "audit-only");
    fs.mkdirSync(standaloneAuditDir, { recursive: true });
    fs.writeFileSync(path.join(standaloneAuditDir, "audit.jsonl"), [
      JSON.stringify({ type: "user", uuid: "su1", session_id: "solo-audit-sid", timestamp: iso1, message: { content: "独立 audit 提问" } }),
      JSON.stringify({ type: "assistant", uuid: "sa1", session_id: "solo-audit-sid", timestamp: iso2, message: { id: "sm1", model: "hy4", stop_reason: "end_turn", content: [{ type: "text", text: "独立 audit 回复" }], usage: { input_tokens: 10, output_tokens: 5 } } }),
    ].join("\n") + "\n");

    const eC3p = normalizeCustomTrackingEntry({ id: "corp-c3p", name: "C3P", format: "claude-jsonl", path: c3pRoot });
    const eSolo = normalizeCustomTrackingEntry({ id: "corp-solo", name: "Solo", format: "claude-jsonl", path: standaloneAuditDir });

    // 8. Custom tracking .jsonl.zst support
    const zstDir = path.join(root, "zst-custom");
    fs.mkdirSync(zstDir, { recursive: true });
    const zstFile = path.join(zstDir, "z1.jsonl.zst");
    fs.writeFileSync(zstFile, zlib.zstdCompressSync(Buffer.from([
      JSON.stringify({ sid: "z-sess-1", role: "user", text: "压缩日志提问", at: now }),
      JSON.stringify({ sid: "z-sess-1", role: "assistant", text: "压缩日志回复", at: now + 1000, outTok: 33 }),
    ].join("\n") + "\n")));
    const eZst = normalizeCustomTrackingEntry({ id: "corp-zst", name: "Zst", format: "generic-jsonl", path: zstDir });

    // 9. Partial SQLite DB (only `session` table, missing `message`/`part`) under opencode-sqlite
    const partialSqlDir = path.join(root, "partial-sql-dir");
    fs.mkdirSync(partialSqlDir, { recursive: true });
    execFileSync(sqliteBin, [path.join(partialSqlDir, "auth.db"), "CREATE TABLE session(id TEXT, token TEXT);"]);
    const eSql = normalizeCustomTrackingEntry({ id: "corp-sqlp", name: "SqlP", format: "opencode-sqlite", path: partialSqlDir });

    const allEntries = [eMultiGen, eMultiCc, eC3p, eSolo, eZst, eSql];
    syncCustomTrackingRegistry(allEntries);
    const settings = deepMerge(DEFAULTS, {
      customTrackingAgents: allEntries,
      agents: Object.fromEntries(allEntries.map((x) => [x.id, true])),
      primaryAgents: ["corp-mg", "corp-mc", "corp-c3p"],
    });
    const usage = makeUsage(settings);
    await usage.scan();

    assert.equal(usage.errors.length, 0);

    // Multi-session generic-jsonl assertions
    assert.equal(usage.meta.get("gen-A")?.turns, 1);
    assert.equal(usage.meta.get("gen-A")?.cwd, "/repo/A");
    assert.equal(usage.meta.get("gen-B")?.turns, 1);
    assert.equal(usage.meta.get("gen-B")?.cwd, "/repo/B");
    assert.deepEqual(usage.meta.get("gen-A")?.rounds?.map((r) => r.ask), ["问A"]);
    assert.deepEqual(usage.meta.get("gen-B")?.rounds?.map((r) => r.ask), ["问B"]);

    const liveIds = new Set(buildLiveSessions(usage, { since: now - 3600000 }).map((s) => s.sid));
    assert.equal(liveIds.has("gen-A"), true);
    assert.equal(liveIds.has("gen-B"), true);
    assert.equal(liveIds.has("cc-A"), true);
    assert.equal(liveIds.has("cc-B"), true);

    const convCache = new Map();
    const convGenA = await readConversation({ jobs: {}, usage }, { agent: "corp-mg", sid: "gen-A" }, convCache);
    const convGenB = await readConversation({ jobs: {}, usage }, { agent: "corp-mg", sid: "gen-B" }, convCache);
    assert.deepEqual(convGenA.map((m) => m.text), ["问A", "答A"]);
    assert.deepEqual(convGenB.map((m) => m.text), ["问B", "答B"]);

    const convCcA = await readConversation({ jobs: {}, usage }, { agent: "corp-mc", sid: "cc-A" }, convCache);
    const convCcB = await readConversation({ jobs: {}, usage }, { agent: "corp-mc", sid: "cc-B" }, convCache);
    assert.deepEqual(convCcA.map((m) => m.text), ["CC问A", "CC答A"]);
    assert.deepEqual(convCcB.map((m) => m.text), ["CC问B", "CC答B"]);

    // packFile / unpackFile round-trip preserves lives & roundsBySid
    assert.ok(USAGE_CACHE_VERSION >= 36);
    const unpacked = unpackFile(packFile(usage.files.get(multiGenFile)));
    assert.ok(unpacked.lives instanceof Map && unpacked.lives.has("gen-A") && unpacked.lives.has("gen-B"));
    assert.ok(unpacked.roundsBySid instanceof Map && unpacked.roundsBySid.get("gen-A")?.seen instanceof Set);
    assert.deepEqual(unpacked.roundsBySid.get("gen-A")?.list.map((r) => r.ask), ["问A"]);

    // Depth-7 Claude-3p vs audit.jsonl & standalone audit.jsonl
    assert.equal(usage.meta.get("real-deep-sid")?.state, "wait");
    assert.equal(usage.meta.get("real-deep-sid")?.out, 77);
    assert.equal(usage.meta.get("real-deep-sid")?.cached, 300);
    assert.equal(usage.meta.get("real-deep-sid")?.lastText, "深层完整回复");
    assert.equal(usage.files.has(path.join(sessDir, "audit.jsonl")), false);
    assert.equal(usage.meta.get("solo-audit-sid")?.lastText, "独立 audit 回复");

    // .jsonl.zst
    assert.equal(usage.meta.get("z-sess-1")?.out, 33);
    assert.equal(usage.meta.get("z-sess-1")?.lastText, "压缩日志回复");
    const convZst = await readConversation({ jobs: {}, usage }, { agent: "corp-zst", sid: "z-sess-1" });
    assert.deepEqual(convZst.map((m) => m.text), ["压缩日志提问", "压缩日志回复"]);

    // 10. onlyMissing preserves active watchers & attaches newly created directories
    const wBundle = await loadPluginBundle(`
      export { watchCustomTrackingDirs, closeCustomTrackingWatchers } from "./src/tracking/agent-watchers.js";
      export { normalizeCustomTrackingEntry } from "./src/tracking/custom-tracking.js";
      export { DEFAULTS, deepMerge } from "./src/constants.js";
    `);
    const lateDir = path.join(root, "late-watch");
    const wExistingDir = path.join(root, "existing-watch");
    fs.mkdirSync(wExistingDir, { recursive: true });
    const w1 = wBundle.normalizeCustomTrackingEntry({ id: "corp-w1", format: "generic-jsonl", path: wExistingDir });
    const w2 = wBundle.normalizeCustomTrackingEntry({ id: "corp-w2", format: "generic-jsonl", path: lateDir });
    const wSettings = wBundle.deepMerge(wBundle.DEFAULTS, {
      customTrackingAgents: [w1, w2],
      agents: { "corp-w1": true, "corp-w2": true },
    });
    const wPlugin = {
      _unloaded: false,
      settings: wSettings,
      agentEnabled: (id) => wSettings.agents[id] !== false,
      isLocalTrackingEnabled: () => true,
      scanNow: async () => {},
    };
    wBundle.watchCustomTrackingDirs(wPlugin);
    const firstWatcher = wPlugin._customTrackingWatchers?.get("corp-w1");
    assert.ok(firstWatcher);
    assert.equal(wPlugin._customTrackingWatchers?.has("corp-w2"), false);

    // onlyMissing: true must NOT close & recreate firstWatcher
    wBundle.watchCustomTrackingDirs(wPlugin, { onlyAgent: "corp-w1", onlyMissing: true });
    assert.equal(wPlugin._customTrackingWatchers?.get("corp-w1"), firstWatcher);

    // Once lateDir exists, onlyMissing: true attaches corp-w2 without disturbing corp-w1
    fs.mkdirSync(lateDir, { recursive: true });
    wBundle.watchCustomTrackingDirs(wPlugin, { onlyAgent: "corp-w2", onlyMissing: true });
    assert.equal(wPlugin._customTrackingWatchers?.has("corp-w2"), true);
    wBundle.closeCustomTrackingWatchers(wPlugin);
  } finally {
    syncCustomTrackingRegistry([]);
    rmDirSafe(root);
  }
});

test("Pi-family nested message JSONL, autolog exclusion, and header-first JSONL diagnostics", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-pi-"));
  const now = Date.now() - 5000;
  const iso0 = new Date(now).toISOString();
  const yesterdayIso = new Date(now - 2 * 86400000).toISOString();

  try {
    // 1. Pi-agent nested JSONL with >18KB system prompt, toolUse, toolResult, and final stop usage
    const piDir = path.join(root, "home", ".pi", "agent", "sessions", "--repo--");
    fs.mkdirSync(piDir, { recursive: true });
    const piActive = path.join(piDir, "pi-active.jsonl");
    const piToolUse = path.join(piDir, "pi-tooluse.jsonl");
    const piStale = path.join(piDir, "pi-stale.jsonl");
    const hugeSystem = "S".repeat(18500);

    fs.writeFileSync(piActive, [
      JSON.stringify({ type: "session", version: 3, id: "pi-sess-1", timestamp: iso0, cwd: "/repo/pi-proj" }),
      JSON.stringify({ type: "model_change", id: "mc1", timestamp: iso0, provider: "deepseek", modelId: "deepseek-flash" }),
      JSON.stringify({ type: "message", id: "sys1", timestamp: iso0, message: { role: "system", content: hugeSystem, timestamp: now } }),
      JSON.stringify({ type: "message", id: "u1", timestamp: iso0, message: { role: "user", content: [{ type: "text", text: "检查 Pi 格式" }], timestamp: now + 100 } }),
      JSON.stringify({
        type: "message",
        id: "a1",
        timestamp: iso0,
        message: {
          role: "assistant",
          model: "deepseek-flash",
          stopReason: "toolUse",
          content: [{ type: "thinking", thinking: "..." }, { type: "toolCall", id: "tc1", name: "read", arguments: { path: "src/app.js" } }],
          usage: { input: 100, output: 20, cacheRead: 300, cacheWrite: 50 },
          timestamp: now + 200,
        },
      }),
      JSON.stringify({ type: "message", id: "tr1", timestamp: iso0, message: { role: "toolResult", content: [{ type: "text", text: "file body" }], timestamp: now + 300 } }),
      JSON.stringify({
        type: "message",
        id: "a2",
        timestamp: iso0,
        message: {
          role: "assistant",
          model: "deepseek-flash",
          stopReason: "stop",
          content: [{ type: "text", text: "Pi 检查完成" }],
          usage: { input: 200, output: 40, cacheRead: 400, cacheWrite: 0 },
          timestamp: now + 400,
        },
      }),
    ].join("\n") + "\n");

    // In-progress toolUse turn must remain state === "run"
    fs.writeFileSync(piToolUse, [
      JSON.stringify({ type: "session", version: 3, id: "pi-sess-run", timestamp: iso0, cwd: "/repo/pi-run" }),
      JSON.stringify({ type: "message", id: "ru1", timestamp: iso0, message: { role: "user", content: [{ type: "text", text: "跑个命令" }], timestamp: now + 500 } }),
      JSON.stringify({
        type: "message",
        id: "ra1",
        timestamp: iso0,
        message: {
          role: "assistant",
          model: "deepseek-flash",
          stopReason: "toolUse",
          content: [{ type: "toolCall", id: "tc2", name: "bash", arguments: { command: "npm test" } }],
          timestamp: now + 600,
        },
      }),
    ].join("\n") + "\n");

    // Stale Pi file from 2 days ago (non-primary must NOT leave ghost meta)
    fs.writeFileSync(piStale, [
      JSON.stringify({ type: "session", version: 3, id: "pi-sess-stale", timestamp: yesterdayIso, cwd: "/repo/old" }),
      JSON.stringify({ type: "message", id: "su1", timestamp: yesterdayIso, message: { role: "user", content: [{ type: "text", text: "旧消息" }] } }),
    ].join("\n") + "\n");
    const staleSec = (now - 2 * 86400000) / 1000;
    fs.utimesSync(piStale, staleSec, staleSec);

    const piRoot = path.join(root, "home", ".pi");
    const detPi = await detectCustomTrackingFormat(piRoot);
    assert.equal(detPi?.format, "generic-jsonl");

    const discCands = await discoverCustomTrackingCandidates({
      homeDir: path.join(root, "home"),
      platform: "linux",
      env: {},
    });
    assert.equal(discCands.some((c) => c.path === piRoot && c.format === "generic-jsonl"), true);

    // 2. agent-deck-autolog filtering (by path AND by cwd) + header-first DeepSeek/Gemini diagnostic
    const dsDir = path.join(root, "ds-cli");
    const dsAutolog = path.join(dsDir, ".gemini", "tmp", "agent-deck-autolog", "chats");
    const dsReal = path.join(dsDir, ".gemini", "tmp", "proj", "chats");
    fs.mkdirSync(dsAutolog, { recursive: true });
    fs.mkdirSync(dsReal, { recursive: true });

    fs.writeFileSync(path.join(dsAutolog, "auto-1.jsonl"), JSON.stringify({ sid: "auto-path-1", role: "user", text: "autolog noise", at: now }) + "\n");
    fs.writeFileSync(path.join(dsReal, "cwd-auto.jsonl"), JSON.stringify({ sid: "auto-cwd-1", role: "user", text: "cwd noise", cwd: "/tmp/agent-deck-autolog", at: now }) + "\n");
    // Header-first JSONL (like DeepSeek/Gemini): line 1 sessionId/startTime, line 2 $set, line 3 type=user
    const dsHeaderOnlyDiag = path.join(root, "ds-diag-only");
    fs.mkdirSync(dsHeaderOnlyDiag, { recursive: true });
    fs.writeFileSync(path.join(dsHeaderOnlyDiag, "session-hdr.jsonl"), [
      JSON.stringify({ sessionId: "hdr-1", startTime: iso0 }),
      JSON.stringify({ $set: { lastUpdated: iso0 } }),
      JSON.stringify({ id: "u-hdr", timestamp: new Date(now - 3 * 86400000).toISOString(), type: "user", content: "历史问题" }),
    ].join("\n") + "\n");

    fs.writeFileSync(path.join(dsReal, "real-ds.jsonl"), [
      JSON.stringify({ sessionId: "real-ds-1", startTime: iso0 }),
      JSON.stringify({ $set: { lastUpdated: iso0 } }),
      JSON.stringify({ id: "u-real", timestamp: iso0, type: "user", content: "真实问题" }),
      JSON.stringify({ id: "a-real", timestamp: new Date(now + 1000).toISOString(), type: "gemini", model: "deepseek-chat", content: "真实回答", tokens: { input: 50, output: 15, cached: 20 } }),
    ].join("\n") + "\n");

    const piEntry = normalizeCustomTrackingEntry({ id: "corp-pi", name: "Pi", format: "generic-jsonl", path: piRoot });
    const dsEntry = normalizeCustomTrackingEntry({ id: "corp-ds", name: "DS", format: "generic-jsonl", path: dsDir });
    const hdrEntry = normalizeCustomTrackingEntry({ id: "corp-hdr", name: "HDR", format: "generic-jsonl", path: dsHeaderOnlyDiag });
    syncCustomTrackingRegistry([piEntry, dsEntry, hdrEntry]);

    const settings = deepMerge(DEFAULTS, {
      customTrackingAgents: [piEntry, dsEntry, hdrEntry],
      agents: { "corp-pi": true, "corp-ds": true, "corp-hdr": true },
      primaryAgents: [], // keep non-primary to test stale Pi header ghost avoidance
    });
    const usage = makeUsage(settings);
    usage.desktopDatabases = () => [];
    await usage.scan();

    // Pi assertions
    const mPi = usage.meta.get("pi-sess-1");
    assert.ok(mPi);
    assert.equal(mPi.state, "wait");
    assert.equal(mPi.cwd, "/repo/pi-proj");
    assert.equal(mPi.model, "deepseek-flash");
    assert.equal(mPi.out, 60);
    assert.equal(mPi.fresh, 350);
    assert.equal(mPi.cached, 700);
    assert.equal(mPi.lastText, "Pi 检查完成");
    assert.equal(usage.meta.get("pi-sess-run")?.state, "run");
    assert.equal(usage.meta.has("pi-sess-stale"), false);

    const piConv = await readConversation({ jobs: {}, usage }, { agent: "corp-pi", sid: "pi-sess-1" });
    assert.deepEqual(piConv.map((m) => [m.role, m.text]), [
      ["user", "检查 Pi 格式"],
      ["assistant", "Pi 检查完成"],
    ]);

    // Autolog exclusion assertions
    assert.equal(usage.meta.has("auto-path-1"), false);
    assert.equal(usage.meta.has("auto-cwd-1"), false);
    assert.equal(usage.meta.get("real-ds-1")?.lastText, "真实回答");
    const dsDiag = diagnoseCustomTrackingSource(dsEntry, usage);
    assert.equal(dsDiag.status, "ok");
    assert.equal(dsDiag.fileCount, 2); // auto-1.jsonl skipped by SKIP_DIRS; real-ds.jsonl + cwd-auto.jsonl remain
    assert.equal(dsDiag.sessionCount, 1);

    // Header-first JSONL should NOT emit format mismatch warning
    const hdrDiag = diagnoseCustomTrackingSource(hdrEntry, null, { isPrimary: true });
    assert.equal(hdrDiag.status, "warn");
    assert.equal(hdrDiag.message.includes("不匹配"), false);
  } finally {
    syncCustomTrackingRegistry([]);
    rmDirSafe(root);
  }
});

test("Windows discoverCustomTrackingCandidates skips AppData OS noise dirs and detects .jsonl.zst sources", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-win-"));
  const homeDir = path.join(root, "home");
  const appData = path.join(homeDir, "AppData", "Roaming");
  const localAppData = path.join(homeDir, "AppData", "Local");
  const now = Date.now() - 5000;
  try {
    // High-noise Windows directories that must be skipped even if they contain .jsonl files
    for (const noise of ["Packages", "Programs", "NVIDIA", "CrashDumps", "OneDrive"]) {
      const dir = path.join(localAppData, noise, "sub");
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, "noise.jsonl"), JSON.stringify({ role: "user", text: "os noise", at: now }) + "\n");
    }
    // Real zstd-compressed custom AI source inside LocalAppData
    const realDir = path.join(localAppData, "CorpZstAgent", "sessions");
    fs.mkdirSync(realDir, { recursive: true });
    fs.writeFileSync(
      path.join(realDir, "s1.jsonl.zst"),
      zlib.zstdCompressSync(Buffer.from([
        JSON.stringify({ sid: "win-zst-1", role: "user", text: "Windows zstd prompt", at: now }),
        JSON.stringify({ sid: "win-zst-1", role: "assistant", text: "Windows zstd reply", at: now + 1000 }),
      ].join("\n") + "\n")),
    );

    const det = await detectCustomTrackingFormat(realDir);
    assert.equal(det?.format, "generic-jsonl");

    const cands = await discoverCustomTrackingCandidates({
      homeDir,
      platform: "win32",
      env: { APPDATA: appData, LOCALAPPDATA: localAppData },
    });
    assert.equal(cands.some((c) => /packages|programs|nvidia|crashdumps|onedrive/i.test(c.path)), false);
    const hit = cands.find((c) => c.path.includes("CorpZstAgent"));
    assert.ok(hit, "should discover zstd-compressed custom client on Windows");
    assert.equal(hit.format, "generic-jsonl");
  } finally {
    rmDirSafe(root);
  }
});

test("Windows custom tracking handles quoted/%VAR%/file:/// paths, EBWebView & cyclic junctions, C# '#' dirs, BOM+CRLF & uppercase .JSONL", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ad-custom-win2-"));
  const homeDir = path.join(root, "Users", "Dev");
  const appData = path.join(homeDir, "AppData", "Roaming");
  const localAppData = path.join(homeDir, "AppData", "Local");
  const now = Date.now() - 4000;
  try {
    const winEnv = {
      USERPROFILE: homeDir,
      APPDATA: appData,
      LOCALAPPDATA: localAppData,
      AGENT_DECK_HOME: path.join(root, "CustomDeckHome"),
    };

    const normalizedQuoted = normalizeCustomTrackingEntry(
      { id: "win-q", format: "claude-jsonl", path: ' "C:\\Corp\\ClaudeLogs" ' },
      { platform: "win32" },
    );
    assert.equal(normalizedQuoted.path, "C:\\Corp\\ClaudeLogs");

    assert.equal(
      resolveCustomTrackingPath(
        { id: "win-env", format: "claude-jsonl", path: '"%APPDATA%\\CorpClaude\\projects"' },
        { homeDir, platform: "win32", env: winEnv },
      ),
      `${appData}\\CorpClaude\\projects`,
    );
    assert.equal(
      resolveCustomTrackingPath(
        { id: "win-uri", format: "generic-jsonl", path: "file:///C:/Users/Dev/logs" },
        { homeDir, platform: "win32", env: winEnv },
      ),
      "C:/Users/Dev/logs",
    );
    assert.equal(
      resolveCustomTrackingPath(
        { id: "win-long", format: "generic-jsonl", path: "\\\\?\\C:\\Long\\Path" },
        { homeDir, platform: "win32", env: winEnv },
      ),
      "C:\\Long\\Path",
    );
    assert.equal(
      resolveCustomTrackingPath({ id: "win-def", format: "generic-jsonl", path: "" }, { platform: "win32", env: winEnv }),
      path.join(winEnv.AGENT_DECK_HOME, "custom-events", "win-def"),
    );
    assert.equal(
      resolveCustomTrackingPath({ id: "win-def", format: "generic-jsonl", path: "" }, { homeDir, platform: "win32", env: winEnv }),
      path.join(homeDir, ".agent-deck", "custom-events", "win-def"),
    );

    const acpQuoted = normalizeCustomAcpEntry(
      { id: "win-acp", command: ' "C:\\Program Files\\Corp\\corp-acp.exe" ', args: "acp" },
      { platform: "win32" },
    );
    assert.equal(acpQuoted.command, "C:\\Program Files\\Corp\\corp-acp.exe");

    const bomConv = buildGenericJsonlConversation([
      `\uFEFF${JSON.stringify({ role: "user", text: "第一句带 BOM 和 CRLF", at: now })}`,
      JSON.stringify({ role: "assistant", text: "第二句回复", at: now + 1000 }),
    ].join("\r\n"));
    assert.equal(bomConv.length, 2);
    assert.equal(bomConv[0].text, "第一句带 BOM 和 CRLF");

    // Populate EBWebView with >125 subdirs so maxDirs=120 would fail if EBWebView weren't skipped
    const clientDir = path.join(localAppData, "CorpForkClient");
    const webviewDir = path.join(clientDir, "EBWebView");
    fs.mkdirSync(webviewDir, { recursive: true });
    for (let i = 0; i < 130; i++) {
      fs.mkdirSync(path.join(webviewDir, `Profile_${i}`), { recursive: true });
    }
    const lowerCacheDir = path.join(clientDir, "cache");
    fs.mkdirSync(lowerCacheDir, { recursive: true });
    fs.writeFileSync(path.join(lowerCacheDir, "ignored.jsonl"), JSON.stringify({ role: "user", text: "noise", at: now }) + "\n");

    const sessionsDir = path.join(clientDir, "sessions");
    fs.mkdirSync(sessionsDir, { recursive: true });
    fs.writeFileSync(
      path.join(sessionsDir, "fork-1.jsonl"),
      JSON.stringify({ sid: "fork-win-1", role: "user", text: "发现魔改目录", at: now }) + "\n",
    );

    // Junction/symlink pointing to a forked client outside AppData + a cyclic junction inside it
    const externalClient = path.join(root, "PortableCorpAI");
    const externalSessDir = path.join(externalClient, "sessions");
    fs.mkdirSync(externalSessDir, { recursive: true });
    fs.writeFileSync(
      path.join(externalSessDir, "ext-1.jsonl"),
      JSON.stringify({ sid: "ext-win-1", role: "user", text: "portable junction", at: now }) + "\n",
    );
    fs.symlinkSync(externalClient, path.join(localAppData, "LinkedPortableAI"), process.platform === "win32" ? "junction" : "dir");
    fs.symlinkSync(externalClient, path.join(externalClient, "Application Data"), process.platform === "win32" ? "junction" : "dir");

    const cands = await discoverCustomTrackingCandidates({
      homeDir,
      platform: "win32",
      env: { APPDATA: appData, LOCALAPPDATA: localAppData },
    });
    assert.ok(cands.some((c) => c.path.includes("CorpForkClient")), "must skip EBWebView & cache and still find CorpForkClient");
    assert.ok(cands.some((c) => c.path.includes("LinkedPortableAI")), "must traverse directory symlink/junction without looping");

    // '#' in C# project directory + uppercase .JSONL + AgentUsage.walk/readJsonl + readConversation
    const sharpRoot = path.join(root, "C#Projects", "MyCorpClient", "logs");
    fs.mkdirSync(sharpRoot, { recursive: true });
    const upperJsonl = path.join(sharpRoot, "WIN-SESS.JSONL");
    fs.writeFileSync(upperJsonl, [
      `\uFEFF${JSON.stringify({ role: "user", text: "C# 目录测试", at: now })}`,
      JSON.stringify({ role: "assistant", text: "C# 目录回复", at: now + 500 }),
    ].join("\r\n"), "utf8");

    const sharpEntry = normalizeCustomTrackingEntry({ id: "csharp-bot", name: "CSharp Bot", format: "generic-jsonl", path: sharpRoot });
    syncCustomTrackingRegistry([sharpEntry]);
    const usage = makeUsage({ customTrackingAgents: [sharpEntry], agents: { "csharp-bot": true }, fullHistoryDays: 14 });
    await usage.scan({ onlyAgent: "csharp-bot", strictSince: false, skipRemoteSync: true });
    const fc = usage.files.get(upperJsonl);
    assert.ok(fc, "AgentUsage.scan should index uppercase .JSONL inside C# folder");
    assert.equal(fc.sid, "WIN-SESS");

    const plugin = {
      settings: { customTrackingAgents: [sharpEntry], agents: { "csharp-bot": true } },
      usage,
      jobs: {},
    };
    const msgs = await readConversation(plugin, { agent: "csharp-bot", sid: "WIN-SESS" });
    assert.equal(msgs.length, 2);
    assert.equal(msgs[1].text, "C# 目录回复");

    const promptText = buildCustomTrackingPrompt(
      { id: "fork-claude", name: "Fork Claude", format: "claude-jsonl", path: "C:\\Fork\\projects" },
      { homeDir },
    );
    assert.ok(promptText.includes(defaultCustomTrackingDir("fork-claude", { homeDir })));
    assert.equal(promptText.includes("~/.agent-deck/custom-events/"), false);
  } finally {
    syncCustomTrackingRegistry([]);
    rmDirSafe(root);
  }
});

test("buildGenericJsonlConversation carries session-header identity across untagged messages", () => {
  const now = Date.now() - 10_000;
  const multiStream = [
    JSON.stringify({ type: "session", id: "sess-A", timestamp: now }),
    JSON.stringify({ role: "user", text: "Prompt for A", timestamp: now + 100 }),
    JSON.stringify({ role: "assistant", text: "Answer for A", timestamp: now + 200 }),
    JSON.stringify({ type: "session", id: "sess-B", timestamp: now + 300 }),
    JSON.stringify({ role: "user", text: "Prompt for B", timestamp: now + 400 }),
    JSON.stringify({ role: "assistant", text: "Answer for B", timestamp: now + 500 }),
  ].join("\n");

  const msgsA = buildGenericJsonlConversation(multiStream, { sid: "sess-A" });
  assert.deepEqual(msgsA.map((m) => m.text), ["Prompt for A", "Answer for A"]);

  const msgsB = buildGenericJsonlConversation(multiStream, { sid: "sess-B" });
  assert.deepEqual(msgsB.map((m) => m.text), ["Prompt for B", "Answer for B"]);

  const headerless = [
    JSON.stringify({ role: "user", text: "Standalone Q", timestamp: now }),
    JSON.stringify({ role: "assistant", text: "Standalone A", timestamp: now + 100 }),
  ].join("\n");
  assert.deepEqual(
    buildGenericJsonlConversation(headerless, { sid: "file-sid" }).map((m) => m.text),
    ["Standalone Q", "Standalone A"],
  );

  const toolSidStream = [
    JSON.stringify({ type: "session", id: "sess-A", timestamp: now }),
    JSON.stringify({ type: "tool_result", sid: "sess-B", content: "tool output", timestamp: now + 50 }),
    JSON.stringify({ role: "assistant", text: "Still A", timestamp: now + 100 }),
    JSON.stringify({ role: "user", sid: "sess-B", text: "User B", timestamp: now + 150 }),
    JSON.stringify({ role: "assistant", text: "Assistant B", timestamp: now + 200 }),
  ].join("\n");
  assert.deepEqual(buildGenericJsonlConversation(toolSidStream, { sid: "sess-A" }).map((m) => m.text), ["Still A"]);
  assert.deepEqual(buildGenericJsonlConversation(toolSidStream, { sid: "sess-B" }).map((m) => m.text), ["User B", "Assistant B"]);

  // Round-5 #1: tool record carrying sid=B leaves fc.sid=A untouched for trailing sid-less assistant message
  const gUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
  const gFc = gUsage.ensureFile("/tmp/generic-tool-sid.jsonl", "generic-test");
  const gCtx = gUsage._ingestCtx();
  const gTouched = new Set();
  for (const l of toolSidStream.split("\n")) ingestGenericJsonlLine(gCtx, l, gFc, gTouched);
  assert.equal(gUsage.meta.get("sess-A")?.lastText, "Still A");
  assert.equal(gUsage.meta.get("sess-B")?.lastText, "Assistant B");

  // Round-6 #1: first explicit SID on a tool record replaces filename fallback fc.sid (e.g. audit.jsonl)
  const auditUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
  const auditFc = auditUsage.ensureFile("/tmp/audit.jsonl", "generic-test");
  const auditCtx = auditUsage._ingestCtx();
  const auditStream = [
    JSON.stringify({ type: "tool", sid: "sess-first-tool", tool: "bash", text: "init tool", timestamp: now + 10 }),
    JSON.stringify({ role: "assistant", text: "Under B", timestamp: now + 20 }),
  ].join("\n");
  for (const l of auditStream.split("\n")) ingestGenericJsonlLine(auditCtx, l, auditFc, new Set());
  assert.equal(auditFc.sid, "sess-first-tool");
  assert.equal(auditUsage.meta.get("sess-first-tool")?.lastText, "Under B");
  assert.equal(auditUsage.meta.get("audit"), undefined);
});
