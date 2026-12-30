import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

import {
  REMOTE_MANIFEST_VERSION,
  REMOTE_SSH_PROTOCOL_VERSION,
  buildRemoteSyncScript,
  buildSshArgs,
  collectHostChoices,
  defaultSshTransport,
  ensureRemoteHostCachePurged,
  formatHostProjectLabel,
  isRemoteCacheSourceMatched,
  listRemoteHosts,
  matchesHostFilter,
  migrateLegacyRemoteHostIds,
  normalizeRemoteHostEntry,
  normalizeRemoteHostId,
  packRemoteShellStdin,
  parseRemoteSyncStream,
  parseSshConfigHosts,
  purgeRemoteHostCache,
  remoteCacheRoot,
  remoteCodexDirs,
  remoteGeminiDirs,
  remoteHostCacheDir,
  remoteHostDatabases,
  remoteHostLabel,
  remoteHostRoots,
  remoteHostSourceSignature,
  remoteKimiCodeDirGroups,
  resolveRemoteHostForPath,
  resolveSshBinary,
  suggestRemoteHostId,
  syncRemoteHost,
  syncRemoteHosts,
  testRemoteHostConnection,
  validateSshHost,
} from "../src/remote-ssh/sync.js";
import { isSafeRelPath } from "../src/remote-ssh/config.js";
import { buildUsedTargetMap, readSyncManifest, resolveMirrorRelPath } from "../src/remote-ssh/manifest.js";
import { DEFAULTS, dayKey, deepMerge } from "../src/constants.js";
import { AgentUsage } from "../src/tracking/readers.js";
import { UsageStore } from "../src/tracking/usage-store.js";
import { mergeRetainedRemoteDays } from "../src/tracking/scan-worker.js";
import { loadUsageCache, packFile, saveUsageCache, unpackFile, USAGE_CACHE_VERSION, usageCacheKey } from "../src/tracking/usage-cache.js";
import { readConversation } from "../src/delegation/conversation.js";
import { canOpenClient } from "../src/delegation/workflow.js";
import { aggregateDashboard, formatDashboardSummaryMarkdown } from "../src/tracking/analytics.js";
import { buildProjectGroups, STANDALONE_PROJECT_ID } from "../src/projects/session-groups.js";
import { resolveSqliteBinary } from "../src/infra/sqlite.js";
import { rmDirSafe } from "./helpers/mock-cli.mjs";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

const quoteSql = (x) => "'" + String(typeof x === "object" ? JSON.stringify(x) : x).replaceAll("'", "''") + "'";

function frameFile(agent, relPath, offset, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  return Buffer.concat([
    Buffer.from(`F\t${agent}\t${relPath}\t${offset}\t${buf.length}\n`, "utf8"),
    buf,
    Buffer.from("\n", "utf8"),
  ]);
}

function frameWhole(agent, relPath, stamp, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, "utf8");
  return Buffer.concat([
    Buffer.from(`W\t${agent}\t${relPath}\t${stamp}\t${buf.length}\n`, "utf8"),
    buf,
    Buffer.from("\n", "utf8"),
  ]);
}

function frameBinary(agent, relPath, stamp, rawBytes) {
  const gz = zlib.gzipSync(rawBytes);
  return Buffer.concat([
    Buffer.from(`B\t${agent}\t${relPath}\t${stamp}\t${gz.length}\n`, "utf8"),
    gz,
    Buffer.from("\n", "utf8"),
  ]);
}

function createOpenCodeSqliteBuffer(tmpDir, { sid = "oc-remote-1", cwd = "/home/dev/demo-project", title = "Remote OC", ts = Date.now() - 5000 } = {}) {
  const db = path.join(tmpDir, `oc-${Math.random().toString(36).slice(2)}.db`);
  const sql = (s) => execFileSync(resolveSqliteBinary(), [db, s]);
  sql(`CREATE TABLE session_v2(id,title,directory,parent_id,model,time_created,time_updated,time_archived,time_busy,time_idle,idle_outcome);
    CREATE TABLE session_message(id,session_id,type,seq,time_created,time_updated,data);
    CREATE TABLE session_part(message_id,session_id,ordinal,type,time_created,time_updated,data);
    INSERT INTO session_v2 VALUES(${quoteSql(sid)},${quoteSql(title)},${quoteSql(cwd)},NULL,NULL,${ts},${ts + 2000},NULL,${ts},${ts + 2000},'completed');`);
  const user = { text: "Check remote OpenCode session", time: { created: ts } };
  const assistant = {
    content: [],
    model: { modelID: "claude-sonnet-4" },
    tokens: { input: 120, output: 45, cache: { read: 10, write: 0 } },
    time: { created: ts + 1000, completed: ts + 2000 },
    finish: "stop",
  };
  sql(`INSERT INTO session_message VALUES('u1',${quoteSql(sid)},'user',1,${ts},${ts},${quoteSql(user)}),('a1',${quoteSql(sid)},'assistant',2,${ts + 1000},${ts + 2000},${quoteSql(assistant)});
    INSERT INTO session_part VALUES('a1',${quoteSql(sid)},0,'text',${ts},${ts + 2000},${quoteSql({ type: "text", text: "Remote OpenCode answer ready." })});`);
  return fs.readFileSync(db);
}

test("remote host normalization, SSH host injection guard, and ~/.ssh/config parsing", () => {
  assert.equal(normalizeRemoteHostId("GPU-01"), "gpu-01");
  assert.equal(normalizeRemoteHostId("all"), "");
  assert.equal(normalizeRemoteHostId("local"), "");
  assert.equal(normalizeRemoteHostId("../etc"), "");
  assert.equal(normalizeRemoteHostId("a/b"), "");
  assert.equal(suggestRemoteHostId("dev@Prod-GPU_01"), "dev-prod-gpu_01");

  // Reject SSH option injection and shell metacharacters
  assert.equal(validateSshHost("-oProxyCommand=id"), "");
  assert.equal(validateSshHost("gpu-01;rm -rf /"), "");
  assert.equal(validateSshHost("gpu 01"), "");
  assert.equal(validateSshHost("gpu`id`"), "");
  assert.equal(validateSshHost("gpu\n01"), "");
  assert.equal(validateSshHost("dev@10.0.0.8"), "dev@10.0.0.8");
  assert.equal(validateSshHost("prod-gpu"), "prod-gpu");

  const entry = normalizeRemoteHostEntry({ host: "prod-gpu", label: "Prod GPU", agents: ["claude", "bogus", "opencode"] });
  assert.deepEqual(entry.agents, ["claude", "opencode"]);
  assert.equal(entry.id, "prod-gpu");
  assert.equal(entry.syncIntervalSec, 60);

  const args = buildSshArgs(entry, "sh -c 'echo hi'", { platform: "win32" });
  assert.ok(args.includes("BatchMode=yes"));
  assert.equal(args.some((arg) => arg.startsWith("Control")), false);
  assert.equal(args[args.length - 3], "--");
  assert.equal(args[args.length - 2], "prod-gpu");

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-sshcfg-"));
  try {
    const sub = path.join(tmp, "sub.conf");
    fs.writeFileSync(sub, "Host orb\n  Hostname 127.0.0.1\nHost nested-box\n");
    const cfg = path.join(tmp, "config");
    fs.writeFileSync(cfg, [
      "# comment",
      "Include sub.conf",
      "Host *",
      "  ServerAliveInterval 60",
      "Host gpu-01 gpu-02 *.internal !bad-host",
      "  User dev",
      "Host box?",
      "Host prod-box",
    ].join("\n"));
    assert.deepEqual(parseSshConfigHosts(cfg), ["gpu-01", "gpu-02", "nested-box", "orb", "prod-box"]);
  } finally {
    rmDirSafe(tmp);
  }
});

test("parseRemoteSyncStream handles incremental frames, truncation, binaries, and path traversal", () => {
  const payload = Buffer.concat([
    frameFile("claude", "default/proj/s1.jsonl", 0, '{"a":1}\n'),
    frameFile("claude", "../escape.jsonl", 0, "evil"),
    frameFile("codex", "/abs/path.jsonl", 0, "evil2"),
    frameFile("codex", "sessions\\win.jsonl", 0, "evil3"),
    frameFile("codex", "sessions/2026/s2.jsonl", 10, '{"b":2}\n'),
    frameWhole("gemini", "projects.json", "17:1700", '{"projects":{}}\n'),
    frameBinary("opencode", "opencode.db", "100:200:0:0", Buffer.from("SQLite format 3\0")),
    frameBinary("hermes", "state.db", "200:300:0:0", Buffer.from("SQLite format 3\0")),
    Buffer.from("DONE\n", "utf8"),
  ]);
  const parsed = parseRemoteSyncStream(payload);
  assert.equal(parsed.completed, true);
  assert.equal(parsed.files.length, 2);
  assert.equal(parsed.files[0].relPath, "default/proj/s1.jsonl");
  assert.equal(parsed.files[1].offset, 10);
  assert.equal(parsed.wholes.length, 1);
  assert.equal(parsed.wholes[0].agent, "gemini");
  assert.equal(parsed.wholes[0].relPath, "projects.json");
  assert.equal(parsed.binaries.length, 2);
  assert.equal(zlib.gunzipSync(parsed.binaries[0].gzipData).toString("utf8"), "SQLite format 3\0");
  assert.equal(parsed.binaries[1].agent, "hermes");
  assert.equal(parsed.errors.length, 3);

  const script = buildRemoteSyncScript({
    agents: ["claude", "codex", "opencode", "antigravity", "gemini", "hermes", "kimicode", "dsh"],
    days: 7,
  });
  assert.ok(script.includes("emit_jsonl_dir claude"));
  assert.ok(script.includes("emit_jsonl_dir codex"));
  assert.ok(script.includes("opencode.db"));
  assert.ok(script.includes("emit_ag_dir"));
  assert.ok(script.includes("emit_kimi_dir"));
  assert.ok(script.includes("hermes"));
  assert.ok(script.includes(".dsh/sessions"));
  assert.ok(!script.includes("stat -c %s"));
});

test("syncRemoteHost incremental append, truncation reset, manifest reconciliation, OpenCode snapshot, and offline backoff", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ssh-sync-"));
  try {
    const entry = normalizeRemoteHostEntry({ host: "gpu-01", label: "GPU 01" });
    const stateMap = new Map();
    const seenManifests = [];
    const ocDb1 = createOpenCodeSqliteBuffer(tmp, { sid: "oc-1", title: "First OC" });

    // 1. Initial sync
    const st1 = await syncRemoteHost(entry, {
      homeDir: tmp,
      sinceDays: 14,
      now: 1_000_000,
      stateMap,
      transport: async ({ stdin }) => {
        seenManifests.push(stdin);
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([
            frameFile("claude", "default/app/s1.jsonl", 0, '{"line":1}\n'),
            frameBinary("opencode", "opencode.db", "s1", ocDb1),
            Buffer.from("DONE\n"),
          ]),
        };
      },
    });
    assert.equal(st1.status, "ok");
    const cachedClaude = path.join(remoteHostCacheDir("gpu-01", { homeDir: tmp }), "claude", "default", "app", "s1.jsonl");
    const cachedOc = path.join(remoteHostCacheDir("gpu-01", { homeDir: tmp }), "opencode", "opencode.db");
    assert.equal(fs.readFileSync(cachedClaude, "utf8"), '{"line":1}\n');
    assert.ok(fs.readFileSync(cachedOc).equals(ocDb1));

    // 2. Second sync inside syncIntervalSec without force -> skips transport
    let called = false;
    await syncRemoteHost(entry, {
      homeDir: tmp,
      now: 1_005_000,
      stateMap,
      transport: async () => { called = true; return { ok: true, code: 0, stdout: Buffer.from("DONE\n"), stderr: "" }; },
    });
    assert.equal(called, false);

    // 3. Third sync after interval -> sends offset in manifest and appends delta bytes
    const line1Bytes = Buffer.byteLength('{"line":1}\n', "utf8");
    await syncRemoteHost(entry, {
      homeDir: tmp,
      now: 1_100_000,
      stateMap,
      transport: async ({ stdin }) => {
        seenManifests.push(stdin);
        assert.ok(stdin.includes(`J\tclaude\tdefault/app/s1.jsonl\t${line1Bytes}`));
        assert.ok(stdin.includes("S\topencode\topencode.db\ts1"));
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([
            frameFile("claude", "default/app/s1.jsonl", line1Bytes, '{"line":2}\n'),
            Buffer.from("DONE\n"),
          ]),
        };
      },
    });
    assert.equal(fs.readFileSync(cachedClaude, "utf8"), '{"line":1}\n{"line":2}\n');

    // 4. Delete cached file manually -> manifest reconciliation clears stale offset before sending
    fs.unlinkSync(cachedClaude);
    await syncRemoteHost(entry, {
      homeDir: tmp,
      force: true,
      now: 1_200_000,
      stateMap,
      transport: async ({ stdin }) => {
        assert.ok(!stdin.includes("J\tclaude\tdefault/app/s1.jsonl"));
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([
            frameFile("claude", "default/app/s1.jsonl", 0, '{"line":1}\n{"line":2}\n'),
            Buffer.from("DONE\n"),
          ]),
        };
      },
    });
    assert.equal(fs.readFileSync(cachedClaude, "utf8"), '{"line":1}\n{"line":2}\n');

    // 5. Offline failure -> records backoff and preserves local cached files
    const stFail = await syncRemoteHost(entry, {
      homeDir: tmp,
      force: true,
      now: 1_300_000,
      stateMap,
      transport: async () => ({ ok: false, code: 255, stdout: Buffer.alloc(0), stderr: "ssh: connect to host gpu-01: Connection timed out" }),
    });
    assert.equal(stFail.status, "offline");
    assert.equal(stFail.consecutiveErrors, 1);
    assert.ok(stFail.nextRetryAt > 1_300_000);
    assert.equal(fs.existsSync(cachedClaude), true);
    assert.equal(fs.existsSync(cachedOc), true);

    // 6. Probe helper
    const probe = await testRemoteHostConnection(entry, {
      transport: async () => ({ ok: true, code: 0, stdout: Buffer.from("OK\t4\t2\t1\t1\n"), stderr: "" }),
    });
    assert.equal(probe.ok, true);
    assert.equal(probe.claudeCount, 4);
    assert.equal(probe.codexCount, 2);
    assert.equal(probe.opencodeExists, true);
  } finally {
    rmDirSafe(tmp);
  }
});

test("AgentUsage.scan parses remote Claude, Codex, and OpenCode sessions, separates same-named projects, and preserves cache", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ssh-e2e-"));
  const prevAdHome = process.env.AGENT_DECK_HOME;
  process.env.AGENT_DECK_HOME = path.join(tmp, ".agent-deck");
  try {
    const now = Date.now() - 10_000;
    const iso = new Date(now).toISOString();
    const claudeSid = "11111111-1111-4111-8111-111111111111";
    const codexSid = "22222222-2222-4222-8222-222222222222";
    const localClaudeSid = "33333333-3333-4333-8333-333333333333";

    const claudeJsonl = [
      JSON.stringify({
        type: "user",
        sessionId: claudeSid,
        cwd: "/home/dev/demo-project",
        timestamp: iso,
        message: { role: "user", content: "Remote Claude task" },
      }),
      JSON.stringify({
        type: "assistant",
        sessionId: claudeSid,
        cwd: "/home/dev/demo-project",
        timestamp: new Date(now + 1000).toISOString(),
        message: {
          id: "msg-r1",
          role: "assistant",
          model: "claude-sonnet-4-5",
          stop_reason: "end_turn",
          usage: { input_tokens: 100, output_tokens: 50, cache_read_input_tokens: 20, cache_creation_input_tokens: 0 },
          content: [{ type: "text", text: "Done on remote Claude." }],
        },
      }),
    ].join("\n") + "\n";

    const codexJsonl = [
      JSON.stringify({
        timestamp: iso,
        type: "session_meta",
        payload: { id: codexSid, timestamp: iso, cwd: "/home/dev/demo-project", originator: "codex_cli_rs", source: "cli" },
      }),
      JSON.stringify({
        timestamp: iso,
        type: "event_msg",
        payload: { type: "user_message", message: "Remote Codex prompt" },
      }),
      JSON.stringify({
        timestamp: new Date(now + 1000).toISOString(),
        type: "event_msg",
        payload: {
          type: "token_count",
          info: { last_token_usage: { input_tokens: 80, cached_input_tokens: 10, output_tokens: 30 } },
        },
      }),
      JSON.stringify({
        timestamp: new Date(now + 2000).toISOString(),
        type: "event_msg",
        payload: { type: "agent_message", message: "Remote Codex finished." },
      }),
    ].join("\n") + "\n";

    const ocDbBuf = createOpenCodeSqliteBuffer(tmp, { sid: "oc-remote-1", cwd: "/home/dev/demo-project", title: "Remote OC", ts: now });

    // Local Claude session sharing the same folder name `demo-project`
    const localClaudeDir = path.join(tmp, "local-claude", "demo-project");
    fs.mkdirSync(localClaudeDir, { recursive: true });
    fs.writeFileSync(path.join(localClaudeDir, `${localClaudeSid}.jsonl`), [
      JSON.stringify({
        type: "user",
        sessionId: localClaudeSid,
        cwd: "/Users/local/demo-project",
        timestamp: iso,
        message: { role: "user", content: "Local Claude task" },
      }),
      JSON.stringify({
        type: "assistant",
        sessionId: localClaudeSid,
        cwd: "/Users/local/demo-project",
        timestamp: new Date(now + 1000).toISOString(),
        message: {
          id: "msg-l1",
          role: "assistant",
          model: "claude-sonnet-4-5",
          stop_reason: "end_turn",
          usage: { input_tokens: 40, output_tokens: 20, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          content: [{ type: "text", text: "Done locally." }],
        },
      }),
    ].join("\n") + "\n");

    const settings = deepMerge(DEFAULTS, {
      primaryAgents: ["claude", "codex", "opencode"],
      remoteHosts: [{ id: "gpu-01", host: "gpu-01", label: "GPU-01", enabled: true }],
    });

    assert.ok(remoteCacheRoot().endsWith(path.join(".agent-deck", "remote-cache")));
    assert.equal(listRemoteHosts(settings).length, 1);
    assert.equal(remoteHostLabel("gpu-01", settings), "GPU-01");
    assert.equal(remoteHostRoots(settings).length, 6);
    assert.equal(remoteCodexDirs(settings).length, 1);
    assert.equal(remoteHostDatabases(settings).length, 2);

    const usage = new AgentUsage({ settings, cfg: settings });
    for (const k of [
      "readCodexTitles", "readCodexArchived", "readClaudeDesktop", "readClaudeSideChats",
      "applyClaudeDesktop", "readCursorMeta", "readGrokBotSessions", "readMuseSessions",
      "readKimiCodeSessions", "readDoubaoWorkSessions", "readGeminiCliSessions", "readChatCutSessions",
    ]) {
      usage[k] = async () => {};
    }
    usage.roots = () => [[localClaudeDir, "claude"], ...remoteHostRoots(settings).map(([d, a]) => [d, a])];
    usage.desktopDatabases = () => remoteHostDatabases(settings).map(([d, a]) => [d, a]);

    const touched = await usage.scan({
      remoteTransport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", `default/demo-project/${claudeSid}.jsonl`, 0, claudeJsonl),
          frameFile("codex", `sessions/2026/12/06/rollout-${codexSid}.jsonl`, 0, codexJsonl),
          frameBinary("opencode", "opencode.db", "oc-1", ocDbBuf),
          Buffer.from("DONE\n"),
        ]),
      }),
    });

    assert.ok(touched.has(dayKey(now, settings)));
    assert.equal(usage.remoteHostStatus.get("gpu-01")?.status, "ok");

    assert.equal(usage.meta.get(claudeSid)?.remoteHost, "gpu-01");
    assert.equal(usage.meta.get(codexSid)?.remoteHost, "gpu-01");
    assert.equal(usage.meta.get("oc-remote-1")?.remoteHost, "gpu-01");
    assert.equal(usage.meta.get(localClaudeSid)?.remoteHost || "", "");
    assert.equal(resolveRemoteHostForPath(path.join(remoteHostCacheDir("gpu-01"), "claude", "a.jsonl"), settings), "gpu-01");

    const daySum = usage.summary(dayKey(now, settings));
    assert.ok(daySum.proj["demo-project"], "local project bucket preserved");
    assert.ok(daySum.proj["GPU-01:demo-project"], "remote project separated with host prefix");
    assert.equal(daySum.list.find((x) => x.sid === claudeSid)?.remoteHost, "gpu-01");
    assert.equal(daySum.list.find((x) => x.sid === localClaudeSid)?.remoteHost, undefined);

    // Cache pack/unpack preserves remoteHost
    assert.equal(USAGE_CACHE_VERSION >= 37, true);
    for (const fc of usage.files.values()) {
      const roundtrip = unpackFile(packFile(fc));
      assert.equal(roundtrip.remoteHost, fc.remoteHost || "");
    }

    // Conversation reader reads remote transcripts cleanly
    const claudeMsgs = await readConversation({ jobs: {}, usage }, { agent: "claude", sid: claudeSid });
    assert.equal(claudeMsgs.length, 2);
    assert.equal(claudeMsgs[0].text, "Remote Claude task");

    const ocMsgs = await readConversation({ jobs: {}, usage }, { agent: "opencode", sid: "oc-remote-1" });
    assert.equal(ocMsgs.length, 2);
    assert.equal(ocMsgs[1].text, "Remote OpenCode answer ready.");
  } finally {
    if (prevAdHome === undefined) delete process.env.AGENT_DECK_HOME;
    else process.env.AGENT_DECK_HOME = prevAdHome;
    rmDirSafe(tmp);
  }
});

test("remote sessions stay read-only in openSession/canOpenClient and host filters work in sidebar & dashboard", async () => {
  assert.equal(canOpenClient({ agent: "claude", remoteHost: "gpu-01" }), false);
  assert.equal(canOpenClient({ agent: "claude", remoteHost: "" }), true);

  const launcherMod = await loadPluginBundle('export * from "./src/delegation/session-launcher.js";');
  let openedConv = null;
  const fakePlugin = {
    jobs: {},
    usage: { meta: new Map([["s-remote", { sid: "s-remote", agent: "claude", remoteHost: "gpu-01", cwd: "/home/dev/app" }]]) },
    settings: DEFAULTS,
    openConversation: (s) => { openedConv = s; },
    notice: () => {},
  };
  const ok = launcherMod.openSession(fakePlugin, "claude", "s-remote", "cli");
  assert.equal(ok, true);
  assert.equal(openedConv?.sid, "s-remote");
  assert.equal(openedConv?.remoteHost, "gpu-01");

  const viewMod = await loadPluginBundle('export * from "./src/ui/sidebar/view.js";');
  const rows = [
    { sid: "l1", agent: "claude", state: "wait", lastAt: Date.now() },
    { sid: "r1", agent: "codex", state: "run", remoteHost: "gpu-01", lastAt: Date.now() },
    { sid: "r2", agent: "opencode", state: "wait", remoteHost: "gpu-02", lastAt: Date.now() },
  ];
  assert.equal(viewMod.filterRecentRows(rows, "all", Date.now(), "all").length, 3);
  assert.deepEqual(viewMod.filterRecentRows(rows, "all", Date.now(), "local").map((x) => x.sid), ["l1"]);
  assert.deepEqual(viewMod.filterRecentRows(rows, "all", Date.now(), "gpu-01").map((x) => x.sid), ["r1"]);
  assert.equal(viewMod.matchesHostFilter(rows[0], "local"), true);
  assert.equal(viewMod.matchesHostFilter(rows[1], "local"), false);

  const dashRows = [
    { sid: "l1", agent: "claude", day: "2026-12-06", project: "p1", projectName: "app", out: 10, fresh: 20, cached: 0, segs: [[60, 65]] },
    { sid: "r1", agent: "codex", remoteHost: "gpu-01", day: "2026-12-06", project: "p2", projectName: "GPU-01:app", out: 30, fresh: 40, cached: 0, segs: [[70, 80]] },
  ];
  const allAgg = aggregateDashboard(dashRows, "2026-12-01", "2026-12-06", {});
  assert.equal(allAgg.tokens, 100);
  assert.equal(allAgg.hosts.length, 2);

  const localAgg = aggregateDashboard(dashRows, "2026-12-01", "2026-12-06", { host: "" });
  assert.equal(localAgg.tokens, 30);
  assert.equal(localAgg.sessions, 1);

  const remoteAgg = aggregateDashboard(dashRows, "2026-12-01", "2026-12-06", { host: "gpu-01" });
  assert.equal(remoteAgg.tokens, 70);
  assert.equal(remoteAgg.sessions, 1);

  const md = formatDashboardSummaryMarkdown(remoteAgg, {
    rangeLabel: "2026-12-01 — 2026-12-06",
    hostName: "GPU-01",
    labels: { host: "主机筛选" },
  });
  assert.ok(md.includes("**主机筛选**：GPU-01"));

  const projGroups = buildProjectGroups([
    { sid: "l1", agent: "claude", cwd: "/Users/local/demo-project", state: "run", lastAt: Date.now() },
    { sid: "r1", agent: "codex", remoteHost: "gpu-01", cwd: "/home/dev/demo-project", state: "run", lastAt: Date.now() },
  ]);
  assert.equal(projGroups.length, 2);
  const remoteGroup = projGroups.find((g) => g.remoteHost === "gpu-01");
  assert.equal(remoteGroup?.name, "gpu-01:demo-project");
  assert.equal(remoteGroup?.rawBaseName, "demo-project");
  assert.equal(projGroups.find((g) => !g.remoteHost)?.name, "demo-project");

  const mbMod = await loadPluginBundle('export * from "./src/menubar/state.js";');
  const mbState = mbMod.buildMenuBarState({
    settings: deepMerge(DEFAULTS, {
      remoteHosts: [{ id: "gpu-01", host: "gpu-01", label: "GPU-01", enabled: true }],
    }),
    store: { get: () => null },
    usage: {
      meta: new Map(),
      titles: new Map(),
      hasClientTitle: () => false,
    },
    jobs: {},
    isLocalTrackingEnabled: () => true,
    liveSessions: () => [
      { sid: "r-claude", agent: "claude", remoteHost: "gpu-01", cwd: "/home/dev/demo-project", state: "run", lastAt: Date.now(), title: "Remote job" },
    ],
    primaryAgents: () => ["claude"],
    agentEnabled: () => true,
    sessionProgressText: () => "",
  });
  const mbSess = mbState.sessions[0];
  assert.ok(mbSess.url.startsWith("obsidian://agent-deck?do=open"));
  assert.ok(!mbSess.url.startsWith("claude://"));
  assert.ok(mbSess.detail.includes("GPU-01"));
  assert.equal(mbSess.copy, "r-claude");
});

if (process.platform !== "win32") {
  test("real /bin/sh end-to-end sync handles spaces in paths, Codex titles/archives, WAL OpenCode DB, and cache purge", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-sh-e2e-"));
    const remoteHome = path.join(tmp, "remote-home");
    const localHome = path.join(tmp, "local-home");
    const prevAdHome = process.env.AGENT_DECK_HOME;
    process.env.AGENT_DECK_HOME = path.join(localHome, ".agent-deck");
    try {
      const now = Date.now() - 20_000;
      const iso = new Date(now).toISOString();
      const claudeSid = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
      const codexSid = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
      const archivedCodexSid = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

      // 1. Remote Claude JSONL inside a path with spaces
      const claudeProj = path.join(remoteHome, ".claude", "projects", "my remote proj");
      fs.mkdirSync(claudeProj, { recursive: true });
      const claudeFile = path.join(claudeProj, `${claudeSid}.jsonl`);
      fs.writeFileSync(claudeFile, JSON.stringify({
        type: "user",
        sessionId: claudeSid,
        cwd: "/home/dev/space project",
        timestamp: iso,
        message: { role: "user", content: "First remote turn" },
      }) + "\n");

      // 2. Remote Codex sessions + archived_sessions + session_index.jsonl
      const codexSessDir = path.join(remoteHome, ".codex", "sessions", "2026", "12", "06");
      const codexArchDir = path.join(remoteHome, ".codex", "archived_sessions");
      fs.mkdirSync(codexSessDir, { recursive: true });
      fs.mkdirSync(codexArchDir, { recursive: true });
      fs.writeFileSync(path.join(codexSessDir, `rollout-${codexSid}.jsonl`), [
        JSON.stringify({ timestamp: iso, type: "session_meta", payload: { id: codexSid, timestamp: iso, cwd: "/home/dev/codex-repo", source: "cli" } }),
        JSON.stringify({ timestamp: iso, type: "event_msg", payload: { type: "user_message", message: "Run codex" } }),
      ].join("\n") + "\n");
      fs.writeFileSync(path.join(codexArchDir, `rollout-${archivedCodexSid}.jsonl`), [
        JSON.stringify({ timestamp: iso, type: "session_meta", payload: { id: archivedCodexSid, timestamp: iso, cwd: "/home/dev/codex-repo", source: "cli" } }),
        JSON.stringify({ timestamp: iso, type: "event_msg", payload: { type: "user_message", message: "Old codex" } }),
      ].join("\n") + "\n");
      fs.writeFileSync(path.join(remoteHome, ".codex", "session_index.jsonl"), [
        JSON.stringify({ id: codexSid, thread_name: "Remote Codex Native Title", updated_at: iso }),
      ].join("\n") + "\n");

      // 3. Remote OpenCode WAL-mode SQLite
      const ocDir = path.join(remoteHome, ".local", "share", "opencode");
      fs.mkdirSync(ocDir, { recursive: true });
      const ocDb = path.join(ocDir, "opencode.db");
      const ocSql = (s) => execFileSync(resolveSqliteBinary(), [ocDb, s]);
      ocSql(`PRAGMA journal_mode=WAL;
        CREATE TABLE session_v2(id,title,directory,parent_id,model,time_created,time_updated,time_archived,time_busy,time_idle,idle_outcome);
        CREATE TABLE session_message(id,session_id,type,seq,time_created,time_updated,data);
        CREATE TABLE session_part(message_id,session_id,ordinal,type,time_created,time_updated,data);
        INSERT INTO session_v2 VALUES('oc-sh-1','Shell OC','/home/dev/oc-repo',NULL,NULL,${now},${now + 1000},NULL,${now},${now + 1000},'completed');`);
      ocSql(`INSERT INTO session_message VALUES('u1','oc-sh-1','user',1,${now},${now},${quoteSql({ text: "Hi OC", time: { created: now } })}),('a1','oc-sh-1','assistant',2,${now + 500},${now + 1000},${quoteSql({ content: [], model: { modelID: "gpt-5" }, tokens: { input: 20, output: 10, cache: { read: 0, write: 0 } }, time: { created: now + 500, completed: now + 1000 }, finish: "stop" })});
        INSERT INTO session_part VALUES('a1','oc-sh-1',0,'text',${now},${now + 1000},${quoteSql({ type: "text", text: "WAL ok" })});`);

      const settings = deepMerge(DEFAULTS, {
        primaryAgents: ["claude", "codex", "opencode"],
        remoteHosts: [{ id: "sh-box", host: "sh-box", label: "SH Box", enabled: true }],
      });

      const shTransport = async ({ args, stdin }) => {
        const remoteCmd = args[args.length - 1];
        try {
          const stdout = execFileSync("/bin/sh", ["-c", remoteCmd], {
            env: { ...process.env, HOME: remoteHome },
            input: stdin || "",
          });
          return { ok: true, code: 0, stdout, stderr: "" };
        } catch (err) {
          return { ok: false, code: err.status ?? 1, stdout: err.stdout || Buffer.alloc(0), stderr: String(err.stderr || err.message) };
        }
      };

      const usage = new AgentUsage({ settings, cfg: settings });
      for (const k of [
        "readClaudeDesktop", "readClaudeSideChats", "applyClaudeDesktop", "readCursorMeta",
        "readGrokBotSessions", "readMuseSessions", "readKimiCodeSessions",
        "readDoubaoWorkSessions", "readGeminiCliSessions", "readChatCutSessions",
      ]) {
        usage[k] = async () => {};
      }
      usage.roots = () => remoteHostRoots(settings).map(([d, a]) => [d, a]);
      usage.desktopDatabases = () => remoteHostDatabases(settings).map(([d, a]) => [d, a]);

      await usage.scan({ remoteTransport: shTransport });
      assert.equal(usage.remoteHostStatus.get("sh-box")?.status, "ok");
      assert.equal(usage.meta.get(claudeSid)?.remoteHost, "sh-box");
      assert.equal(usage.meta.get(codexSid)?.title, "Remote Codex Native Title");
      assert.equal(usage.isArchived(archivedCodexSid), true);
      assert.equal(usage.meta.get("oc-sh-1")?.lastText, "WAL ok");

      // Append 1 line to remote Claude JSONL -> second sync transfers only the new tail bytes
      const appendLine = JSON.stringify({
        type: "assistant",
        sessionId: claudeSid,
        cwd: "/home/dev/space project",
        timestamp: new Date(now + 3000).toISOString(),
        message: {
          id: "msg-sh-2",
          role: "assistant",
          model: "claude-sonnet-4-5",
          stop_reason: "end_turn",
          usage: { input_tokens: 15, output_tokens: 9, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 },
          content: [{ type: "text", text: "Second turn delta" }],
        },
      }) + "\n";
      fs.appendFileSync(claudeFile, appendLine);

      let secondStdoutLen = 0;
      await usage.scan({
        force: true,
        remoteTransport: async (req) => {
          const r = await shTransport(req);
          secondStdoutLen = r.stdout.length;
          return r;
        },
      });
      const claudeSize = fs.statSync(claudeFile).size;
      assert.ok(
        secondStdoutLen > 0 && secondStdoutLen < claudeSize + 128,
        `second sync only sends incremental delta (got ${secondStdoutLen}, total=${claudeSize}, delta=${Buffer.byteLength(appendLine)})`,
      );
      assert.equal(usage.meta.get(claudeSid)?.lastText, "Second turn delta");

      // Purge cache
      const hostDir = remoteHostCacheDir("sh-box");
      assert.equal(fs.existsSync(hostDir), true);
      assert.equal(purgeRemoteHostCache("sh-box"), true);
      assert.equal(fs.existsSync(hostDir), false);
      assert.equal(purgeRemoteHostCache("../bad"), false);
    } finally {
      if (prevAdHome === undefined) delete process.env.AGENT_DECK_HOME;
      else process.env.AGENT_DECK_HOME = prevAdHome;
      rmDirSafe(tmp);
    }
  });

  test("real /bin/sh sync covers remote Antigravity, Gemini CLI, Hermes, Kimi CLI, and DSH end-to-end", async () => {
    const crypto = await import("node:crypto");
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-sh8-e2e-"));
    const remoteHome = path.join(tmp, "remote-home");
    const localHome = path.join(tmp, "local-home");
    const prevEnv = {
      HOME: process.env.HOME,
      AGENT_DECK_HOME: process.env.AGENT_DECK_HOME,
      GEMINI_CLI_HOME: process.env.GEMINI_CLI_HOME,
      HERMES_HOME: process.env.HERMES_HOME,
      KIMI_HOME: process.env.KIMI_HOME,
      KIMI_CODE_HOME: process.env.KIMI_CODE_HOME,
    };
    process.env.HOME = localHome;
    process.env.AGENT_DECK_HOME = path.join(localHome, ".agent-deck");
    delete process.env.GEMINI_CLI_HOME;
    delete process.env.HERMES_HOME;
    delete process.env.KIMI_HOME;
    delete process.env.KIMI_CODE_HOME;
    try {
      fs.mkdirSync(localHome, { recursive: true });
      const now = Date.now() - 20_000;
      const nowSec = Math.floor(now / 1000);
      const iso = new Date(now).toISOString();
      const iso2 = new Date(now + 4000).toISOString();

      // 1. Remote Antigravity CLI transcript
      const agSid = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
      const agLogDir = path.join(remoteHome, ".gemini", "antigravity-cli", "brain", agSid, ".system_generated", "logs");
      fs.mkdirSync(agLogDir, { recursive: true });
      fs.writeFileSync(path.join(agLogDir, "transcript.jsonl"), [
        JSON.stringify({
          type: "USER_INPUT",
          step_index: 0,
          created_at: iso,
          content: "Inspect remote `/home/dev/agy-proj/app.js`",
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          step_index: 1,
          created_at: new Date(now + 2000).toISOString(),
          model: "gemini-3.8-flash",
          tool_calls: [{ name: "read_file", args: { Path: "/home/dev/agy-proj/app.js" } }],
          usage: { input_tokens: 60, output_tokens: 20, cache_read_tokens: 10 },
        }),
        JSON.stringify({
          type: "PLANNER_RESPONSE",
          step_index: 2,
          created_at: iso2,
          status: "DONE",
          model: "gemini-3.8-flash",
          content: "Antigravity remote check complete.",
          usage: { input_tokens: 40, output_tokens: 20, cache_read_tokens: 10 },
        }),
      ].join("\n") + "\n");

      // 2. Remote Gemini CLI JSONL + projects.json
      const gemSid = "gem-remote-001";
      const gemChats = path.join(remoteHome, ".gemini", "tmp", "remote-gem-slug", "chats");
      fs.mkdirSync(gemChats, { recursive: true });
      fs.writeFileSync(
        path.join(remoteHome, ".gemini", "projects.json"),
        JSON.stringify({ projects: { "/home/dev/gemini-proj": "remote-gem-slug" } }),
      );
      fs.writeFileSync(path.join(gemChats, "session-2026-12-06.jsonl"), [
        JSON.stringify({ sessionId: gemSid, startTime: iso, summary: "Remote Gemini Session" }),
        JSON.stringify({ id: "gu1", type: "user", timestamp: iso, content: "Audit remote Gemini repo" }),
        JSON.stringify({
          id: "ga1",
          type: "gemini",
          timestamp: iso2,
          model: "gemini-2.5-pro",
          content: "Remote Gemini audit clean.",
          tokens: { input: 200, cached: 50, output: 60 },
        }),
      ].join("\n") + "\n");

      // 3. Remote Hermes WAL SQLite
      const hermesSid = "hermes-remote-001";
      const hermesDir = path.join(remoteHome, ".hermes");
      fs.mkdirSync(hermesDir, { recursive: true });
      const hmDb = path.join(hermesDir, "state.db");
      const hmSql = (s) => execFileSync(resolveSqliteBinary(), [hmDb, s]);
      hmSql(`PRAGMA journal_mode=WAL;
        CREATE TABLE sessions(id TEXT PRIMARY KEY,title TEXT,cwd TEXT,parent_session_id TEXT,model TEXT,source TEXT,started_at REAL,ended_at REAL,end_reason TEXT,last_activity_at REAL,archived INTEGER,hidden INTEGER,message_count INTEGER,input_tokens INTEGER,output_tokens INTEGER,cache_read_tokens INTEGER,cache_write_tokens INTEGER);
        CREATE TABLE messages(id INTEGER PRIMARY KEY AUTOINCREMENT,session_id TEXT,role TEXT,content TEXT,tool_calls TEXT,tool_name TEXT,timestamp REAL,finish_reason TEXT,active INTEGER DEFAULT 1,compacted INTEGER DEFAULT 0);
        INSERT INTO sessions VALUES(${quoteSql(hermesSid)},'Remote Hermes Task','/home/dev/hermes-proj','','claude-sonnet-4','cli',${nowSec},${nowSec + 10},'completed',${nowSec + 10},0,0,2,80,35,10,0);
        INSERT INTO messages(session_id,role,content,timestamp,finish_reason,active,compacted) VALUES(${quoteSql(hermesSid)},'user','Inspect remote Hermes state',${nowSec},NULL,1,0),(${quoteSql(hermesSid)},'assistant','Hermes remote WAL synced.',${nowSec + 5},'stop',1,0);`);

      // 4. Remote Kimi CLI (`~/.kimi`) + kimi.json + state.json + wire.jsonl
      const kimiSid = "kimi-remote-001";
      const kimiCwd = "/home/dev/kimi-proj";
      const kimiHash = crypto.createHash("md5").update(kimiCwd).digest("hex");
      const kimiBase = path.join(remoteHome, ".kimi");
      const kimiSessDir = path.join(kimiBase, "sessions", kimiHash, kimiSid);
      fs.mkdirSync(kimiSessDir, { recursive: true });
      fs.writeFileSync(path.join(kimiBase, "kimi.json"), JSON.stringify({ work_dirs: [{ path: kimiCwd }] }));
      fs.writeFileSync(path.join(kimiSessDir, "state.json"), JSON.stringify({ title: "Remote Kimi CLI", isCustomTitle: true, model: "kimi-k2" }));
      fs.writeFileSync(path.join(kimiSessDir, "wire.jsonl"), [
        JSON.stringify({ type: "metadata", protocol_version: "1.5", created_at: now }),
        JSON.stringify({ type: "turn.prompt", time: nowSec, input: [{ type: "text", text: "Check Kimi server code" }], origin: { kind: "user" } }),
        JSON.stringify({ type: "step.begin", uuid: "ks1", turnId: "kt1", step: 1, time: nowSec + 1 }),
        JSON.stringify({ type: "content.part", stepUuid: "ks1", part: { type: "text", text: "Kimi remote wire ok." }, time: nowSec + 2 }),
        JSON.stringify({ type: "step.end", uuid: "ks1", turnId: "kt1", step: 1, finishReason: "stop", time: nowSec + 3, usage: { inputOther: 110, inputCacheCreation: 0, inputCacheRead: 20, output: 30 } }),
        JSON.stringify({ type: "turn.end", turnId: "kt1", time: nowSec + 4 }),
      ].join("\n") + "\n");

      // 5. Remote DSH (`~/.dsh/sessions` zstd format)
      const dshSid = "session-dsh-remote-001";
      const dshDir = path.join(remoteHome, ".dsh", "sessions");
      fs.mkdirSync(dshDir, { recursive: true });
      fs.writeFileSync(path.join(dshDir, `${dshSid}.jsonl.zstd`), zlib.zstdCompressSync(Buffer.from([
        JSON.stringify({ type: "session", id: dshSid, cwd: "/home/dev/dsh-proj", createdAt: now }),
        JSON.stringify({ type: "session/title", time: now + 500, data: { title: "Remote DSH Session" } }),
        JSON.stringify({ type: "user/message", time: now + 1000, seq: 1, data: { source: { kind: "user" }, content: [{ type: "text", text: "Check DSH remote host" }] } }),
        JSON.stringify({
          type: "assistant/message",
          time: now + 2000,
          seq: 2,
          data: {
            message: { source: { model: "deepseek-chat" }, content: [{ type: "text", text: "DSH remote host ok." }] },
            usage: { inputTokens: 90, outputTokens: 25, cacheReadTokens: 0 },
          },
        }),
        JSON.stringify({ type: "turn/end", time: now + 3000, seq: 3, data: { reason: { kind: "completed" } } }),
      ].join("\n") + "\n")));

      const settings = deepMerge(DEFAULTS, {
        primaryAgents: ["antigravity", "gemini", "hermes"],
        remoteHosts: [{ id: "sh-8", host: "sh-8", label: "SH All 8", enabled: true }],
      });

      const shTransport = async ({ args, stdin }) => {
        const remoteCmd = args[args.length - 1];
        try {
          const stdout = execFileSync("/bin/sh", ["-c", remoteCmd], {
            env: {
              ...process.env,
              HOME: remoteHome,
              GEMINI_CLI_HOME: "",
              HERMES_HOME: "",
              KIMI_HOME: "",
              KIMI_CODE_HOME: "",
            },
            input: stdin || "",
          });
          return { ok: true, code: 0, stdout, stderr: "" };
        } catch (err) {
          return { ok: false, code: err.status ?? 1, stdout: err.stdout || Buffer.alloc(0), stderr: String(err.stderr || err.message) };
        }
      };

      const probe = await testRemoteHostConnection(settings.remoteHosts[0], { transport: shTransport });
      assert.equal(probe.ok, true);
      assert.equal(probe.counts.antigravity, 1);
      assert.equal(probe.counts.gemini, 1);
      assert.equal(probe.counts.hermes, 1);
      assert.equal(probe.counts.kimicode, 1);
      assert.equal(probe.counts.dsh, 1);

      const usage = new AgentUsage({ settings, cfg: settings });
      for (const k of [
        "readClaudeDesktop", "readClaudeSideChats", "applyClaudeDesktop", "readCursorMeta",
        "readGrokBotSessions", "readMuseSessions", "readDoubaoWorkSessions", "readChatCutSessions",
      ]) {
        usage[k] = async () => {};
      }
      usage.roots = () => remoteHostRoots(settings).map(([d, a]) => [d, a]);
      usage.desktopDatabases = () => remoteHostDatabases(settings).map(([d, a]) => [d, a]);

      await usage.scan({ remoteTransport: shTransport });
      assert.equal(usage.remoteHostStatus.get("sh-8")?.status, "ok");

      assert.equal(usage.meta.get(agSid)?.remoteHost, "sh-8");
      assert.equal(usage.meta.get(agSid)?.lastText, "Antigravity remote check complete.");
      const agFile = [...usage.files.values()].find((f) => f.sid === agSid && f.agent === "antigravity");
      assert.equal(agFile?.app, "cli");
      assert.equal(usage.meta.get(gemSid)?.remoteHost, "sh-8");
      assert.equal(usage.meta.get(gemSid)?.cwd, "/home/dev/gemini-proj");
      assert.equal(usage.meta.get(hermesSid)?.remoteHost, "sh-8");
      assert.equal(usage.meta.get(hermesSid)?.lastText, "Hermes remote WAL synced.");
      assert.equal(usage.meta.get(kimiSid)?.remoteHost, "sh-8");
      assert.equal(usage.meta.get(kimiSid)?.cwd, kimiCwd);
      assert.equal(usage.meta.get(kimiSid)?.title, "Remote Kimi CLI");
      assert.equal(usage.meta.get(dshSid)?.remoteHost, "sh-8");
      assert.equal(usage.meta.get(dshSid)?.title, "Remote DSH Session");

      const agMsgs = await readConversation({ jobs: {}, usage }, { agent: "antigravity", sid: agSid });
      assert.equal(agMsgs.length, 2);
      assert.equal(agMsgs[1].text, "Antigravity remote check complete.");

      const gemMsgs = await readConversation({ jobs: {}, usage }, { agent: "gemini", sid: gemSid });
      assert.equal(gemMsgs.length, 2);
      assert.equal(gemMsgs[1].text, "Remote Gemini audit clean.");

      const hermesMsgs = await readConversation({ jobs: {}, usage }, { agent: "hermes", sid: hermesSid });
      assert.equal(hermesMsgs.length, 2);
      assert.equal(hermesMsgs[1].text, "Hermes remote WAL synced.");

      const kimiMsgs = await readConversation({ jobs: {}, usage }, { agent: "kimicode", sid: kimiSid });
      assert.equal(kimiMsgs.length, 2);
      assert.equal(kimiMsgs[1].text, "Kimi remote wire ok.");

      const dshMsgs = await readConversation({ jobs: {}, usage }, { agent: "dsh", sid: dshSid });
      assert.equal(dshMsgs.length, 2);
      assert.equal(dshMsgs[1].text, "DSH remote host ok.");

      assert.equal(purgeRemoteHostCache("sh-8"), true);
      assert.equal(fs.existsSync(remoteHostCacheDir("sh-8")), false);
    } finally {
      for (const [k, v] of Object.entries(prevEnv)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      rmDirSafe(tmp);
    }
  });
}

test("Windows SSH hardening: BOM + glob Include parsing, stdin script transport, resolveSshBinary, and unified host filters", async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-ssh-win-"));
  try {
    const confDir = path.join(tmp, "conf.d");
    fs.mkdirSync(confDir, { recursive: true });
    fs.writeFileSync(path.join(confDir, "01-gpu.conf"), "Host win-gpu-01\n  Hostname 10.1.0.2\n");
    fs.writeFileSync(path.join(confDir, "ignored.txt"), "Host ignored-txt\n");
    const cfg = path.join(tmp, "config");
    fs.writeFileSync(cfg, "\uFEFFInclude conf.d/*.conf\nHost win-main\n  User dev\n");
    assert.deepEqual(parseSshConfigHosts(cfg), ["win-gpu-01", "win-main"]);

    const customSshDir = path.join(tmp, "bin");
    fs.mkdirSync(customSshDir, { recursive: true });
    const fakeWinSsh = path.join(customSshDir, "ssh.exe");
    fs.writeFileSync(fakeWinSsh, "");
    assert.equal(resolveSshBinary({ platform: "win32", env: { PATH: customSshDir } }), fakeWinSsh);
    assert.equal(
      resolveSshBinary({
        platform: "win32",
        env: { PATH: "", SystemRoot: "C:\\Windows" },
        isFile: (p) => p.replace(/\\/g, "/") === "C:/Windows/System32/OpenSSH/ssh.exe",
      }).replace(/\\/g, "/"),
      "C:/Windows/System32/OpenSSH/ssh.exe",
    );

    // syncRemoteHost and testRemoteHostConnection pass single-line `sh -s` in argv and stream script via stdin
    const entry = normalizeRemoteHostEntry({ host: "win-gpu-01", label: "Win GPU" });
    let capturedSyncArgs = null;
    let capturedSyncStdin = "";
    await syncRemoteHost(entry, {
      homeDir: tmp,
      force: true,
      transport: async ({ args, stdin }) => {
        capturedSyncArgs = args;
        capturedSyncStdin = stdin;
        return { ok: true, code: 0, stdout: Buffer.from("DONE\n"), stderr: "" };
      },
    });
    assert.equal(capturedSyncArgs.at(-1), "sh -s");
    assert.ok(!capturedSyncArgs.some((a) => a.includes("\n")));
    assert.ok(capturedSyncStdin.includes("emit_jsonl_dir") && capturedSyncStdin.includes("<<'__AD_MANIFEST_"));
    assert.ok(packRemoteShellStdin(buildRemoteSyncScript(), "J\tclaude\ta.jsonl\t42\n").includes("J\tclaude\ta.jsonl\t42\n"));

    let capturedProbeArgs = null;
    let capturedProbeStdin = "";
    await testRemoteHostConnection(entry, {
      transport: async ({ args, stdin }) => {
        capturedProbeArgs = args;
        capturedProbeStdin = stdin;
        return { ok: true, code: 0, stdout: Buffer.from("OK\t1\t0\t0\t1\n"), stderr: "" };
      },
    });
    assert.equal(capturedProbeArgs.at(-1), "sh -s");
    assert.ok(capturedProbeStdin.includes("expand_tilde()"));

    // Unified host filter & choice helpers accept both sidebar ("all"/"local") and dashboard (null/"") conventions
    const settings = { remoteHosts: [entry] };
    const rows = [{ sid: "l1", remoteHost: "" }, { sid: "r1", remoteHost: "win-gpu-01" }];
    assert.deepEqual(rows.filter((r) => matchesHostFilter(r, null)).length, 2);
    assert.deepEqual(rows.filter((r) => matchesHostFilter(r, "all")).length, 2);
    assert.deepEqual(rows.filter((r) => matchesHostFilter(r, "")).map((r) => r.sid), ["l1"]);
    assert.deepEqual(rows.filter((r) => matchesHostFilter(r, "local")).map((r) => r.sid), ["l1"]);
    assert.deepEqual(rows.filter((r) => matchesHostFilter(r, "win-gpu-01")).map((r) => r.sid), ["r1"]);
    assert.deepEqual(collectHostChoices(settings, [...rows, { sid: "r2", remoteHost: "extra-box" }]), ["win-gpu-01", "extra-box"]);
    assert.equal(formatHostProjectLabel("win-gpu-01", "repo", settings), "Win GPU:repo");
    assert.equal(formatHostProjectLabel("", "repo", settings), "repo");
  } finally {
    rmDirSafe(tmp);
  }
});

test("defaultSshTransport handles exit 0 stdin echo, non-zero stderr, timeout ETIMEDOUT, maxBuffer overflow, and ENOENT", async () => {
  const ok = await defaultSshTransport({
    bin: process.execPath,
    args: ["-e", "let s=''; process.stdin.on('data', d => s += d); process.stdin.on('end', () => process.stdout.write(s));"],
    stdin: "hello-ssh-stdin",
    timeoutMs: 5000,
  });
  assert.equal(ok.ok, true);
  assert.equal(ok.code, 0);
  assert.equal(ok.stdout.toString("utf8"), "hello-ssh-stdin");
  assert.equal(ok.timedOut, false);

  const denied = await defaultSshTransport({
    bin: process.execPath,
    args: ["-e", "process.stderr.write('Permission denied (publickey)'); process.exit(255);"],
    timeoutMs: 5000,
  });
  assert.equal(denied.ok, false);
  assert.equal(denied.code, 255);
  assert.match(denied.stderr, /Permission denied \(publickey\)/);
  assert.equal(denied.timedOut, false);

  const timedOut = await defaultSshTransport({
    bin: process.execPath,
    args: ["-e", "setTimeout(() => {}, 10000);"],
    timeoutMs: 120,
  });
  assert.equal(timedOut.ok, false);
  assert.equal(timedOut.timedOut, true);
  assert.equal(timedOut.error?.code, "ETIMEDOUT");

  const overflow = await defaultSshTransport({
    bin: process.execPath,
    args: ["-e", "process.stdout.write('x'.repeat(512));"],
    maxBuffer: 64,
    timeoutMs: 5000,
  });
  assert.equal(overflow.ok, false);
  assert.match(overflow.error?.message || "", /exceeded 64 bytes/);

  const missing = await defaultSshTransport({
    bin: path.join(os.tmpdir(), "nonexistent-ssh-binary-agent-deck-test"),
    args: ["-V"],
    timeoutMs: 2000,
  });
  assert.equal(missing.ok, false);
  assert.equal(missing.error?.code, "ENOENT");
});

test("src/ui/settings/remote-hosts.js validates modal edits, probe diagnostics, Windows SSH hints, and deletes cache + status", async () => {
  const { createFakeElement } = await import("./helpers/load-plugin.mjs");
  globalThis.__rhCreateEl = createFakeElement;
  globalThis.__rhNotices = [];
  globalThis.__rhProbeMock = async () => ({ ok: true, latencyMs: 42, counts: { claude: 2, opencode: 1 } });

  const {
    RemoteHostModal,
    formatProbeSummary,
    renderRemoteHostsSection,
    winSshHintFor,
  } = await loadPluginBundle("export * from './src/ui/settings/remote-hosts.js';", {
    obsidianStub: `
      export class Notice { constructor(msg) { (globalThis.__rhNotices ||= []).push(String(msg)); } }
      export class Modal {
        constructor(app) {
          this.app = app;
          this.contentEl = globalThis.__rhCreateEl("div");
          this.closed = false;
        }
        open() { this.onOpen?.(); }
        close() { this.closed = true; this.onClose?.(); }
      }
    `,
    extraStubs: {
      "src/remote-ssh/sync.js": `
        export async function testRemoteHostConnection(entry) {
          return globalThis.__rhProbeMock(entry);
        }
      `,
    },
  });

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ad-rh-ui-"));
  const prevHome = process.env.AGENT_DECK_HOME;
  const prevHomeEnv = process.env.HOME;
  process.env.AGENT_DECK_HOME = path.join(tmp, ".agent-deck");
  process.env.HOME = tmp;
  try {
    assert.match(formatProbeSummary({ counts: { claude: 3, codex: 2, opencode: 1, hermes: 1 } }), /3.*2/);
    assert.match(formatProbeSummary({ counts: {} }), /暂未发现已有日志|No existing logs/);

    assert.ok(winSshHintFor("Permission denied (publickey)", "win32").length > 0);
    assert.ok(winSshHintFor("spawn ssh.exe ENOENT", "win32").length > 0);
    assert.equal(winSshHintFor("Permission denied (publickey)", "darwin"), "");
    assert.equal(winSshHintFor("Connection refused", "win32"), "");

    // Validation & live probe test inside RemoteHostModal
    const savedEntries = [];
    const existingList = [{ id: "gpu-dup", host: "gpu-dup" }];
    const modal = new RemoteHostModal({}, null, existingList, (entry) => savedEntries.push(entry));
    modal.open();
    const btns = modal.contentEl.all().filter((el) => el.tag === "button");
    const testBtn = btns.find((b) => /测试连接|Test Connection/.test(b.options.text || ""));
    const saveBtn = btns.find((b) => /添加|Add/.test(b.options.text || ""));
    const hostInput = modal.contentEl.all().find((el) => el.tag === "input" && /gpu-01/.test(el.placeholder || ""));

    // Invalid host blocked with Notice
    modal.host = "-oProxyCommand=bad";
    saveBtn.onclick();
    assert.equal(savedEntries.length, 0);
    assert.ok(globalThis.__rhNotices.length >= 1);

    // Duplicate ID blocked with Notice
    modal.host = "gpu-dup";
    saveBtn.onclick();
    assert.equal(savedEntries.length, 0);

    // Deselecting all agents blocked with Notice
    const agentBtns = btns.filter((b) => (b.options.cls || "").includes("ad-seg__btn"));
    for (const ab of agentBtns) ab.onclick();
    modal.host = "gpu-02";
    saveBtn.onclick();
    assert.equal(savedEntries.length, 0);
    agentBtns[0].onclick(); // re-enable 1 agent

    // Probe success then probe failure updates diagnostic line
    globalThis.__rhProbeMock = async () => ({ ok: true, latencyMs: 37, counts: { claude: 2 } });
    await testBtn.onclick();
    const diagEl = modal.contentEl.querySelector(".ad-custom-track__diag");
    assert.ok(diagEl.classList.contains("is-ok"));
    assert.match(diagEl.textContent, /37ms/);

    globalThis.__rhProbeMock = async () => ({ ok: false, error: "Permission denied (publickey)" });
    await testBtn.onclick();
    assert.ok(diagEl.classList.contains("is-missing"));
    assert.match(diagEl.textContent, /Permission denied/);

    // Valid submit normalizes and closes modal
    if (hostInput) {
      hostInput.value = "gpu-02";
      hostInput.oninput();
    }
    saveBtn.onclick();
    assert.equal(savedEntries.length, 1);
    assert.equal(savedEntries[0].id, "gpu-02");
    assert.equal(modal.closed, true);

    // Editing an entry with an invalid legacy ID cannot collide with another entry's ID, while keeping own valid ID works
    const legacyInvalid = { id: "local", host: "gpu-dup" };
    const ownValid = { id: "gpu-self", host: "gpu-self" };
    const editSaved = [];
    const dupEditModal = new RemoteHostModal({}, legacyInvalid, [existingList[0], legacyInvalid, ownValid], (entry) => editSaved.push(entry));
    dupEditModal.open();
    dupEditModal.contentEl.all().find((el) => el.tag === "button" && /^(保存|Save)$/.test(el.options.text || "")).onclick();
    assert.equal(editSaved.length, 0, "editing invalid ID into another entry's ID is blocked");

    const selfEditModal = new RemoteHostModal({}, ownValid, [existingList[0], ownValid], (entry) => editSaved.push(entry));
    selfEditModal.open();
    selfEditModal.label = "Updated Self";
    selfEditModal.contentEl.all().find((el) => el.tag === "button" && /^(保存|Save)$/.test(el.options.text || "")).onclick();
    assert.equal(editSaved.length, 1, "editing own entry keeping its valid ID succeeds");
    assert.equal(editSaved[0].id, "gpu-self");

    // Round-7 #8: duplicate check catches non-canonical case stored IDs while allowing editing self
    const upperSaved = [];
    const upperExisting = { id: "GPU", host: "gpu-a.example", agents: ["claude"] };
    const upperAddModal = new RemoteHostModal({}, null, [upperExisting], (entry) => upperSaved.push(entry));
    upperAddModal.open();
    upperAddModal.host = "gpu";
    upperAddModal.contentEl.all().find((el) => el.tag === "button" && /^(添加|Add)$/.test(el.options.text || "")).onclick();
    assert.equal(upperSaved.length, 0, "adding normalized ID 'gpu' colliding with stored 'GPU' is blocked");
    const upperEditModal = new RemoteHostModal({}, upperExisting, [upperExisting], (entry) => upperSaved.push(entry));
    upperEditModal.open();
    upperEditModal.host = "gpu";
    upperEditModal.contentEl.all().find((el) => el.tag === "button" && /^(保存|Save)$/.test(el.options.text || "")).onclick();
    assert.equal(upperSaved.length, 1, "editing own stored non-canonical entry is allowed");

    // renderRemoteHostsSection empty & populated + delete purges cache & status map
    const parent = createFakeElement("div");
    let saves = 0;
    let scans = 0;
    let displays = 0;
    const hostEntry = normalizeRemoteHostEntry({ id: "gpu-del", host: "gpu-del", label: "GPU Del" });
    const cacheDir = remoteHostCacheDir("gpu-del");
    fs.mkdirSync(cacheDir, { recursive: true });
    fs.writeFileSync(path.join(cacheDir, ".sync-manifest.json"), "{}");

    const fakeTab = {
      app: {},
      containerEl: { isConnected: false },
      plugin: {
        settings: { remoteHosts: [hostEntry] },
        usage: { remoteHostStatus: new Map([["gpu-del", { status: "ok", lastSyncAt: Date.now() - 5000 }]]) },
        saveSettings: async () => { saves += 1; },
        scanNow: async () => { scans += 1; },
        refreshUI: () => {},
      },
      display: () => { displays += 1; },
      bigButton: (el, label, cb, cls = "") => {
        const b = el.createEl("button", { text: label, cls });
        b.onclick = cb;
        return b;
      },
      toggle: (el, val, cb) => {
        const tgl = el.createEl("input", { type: "checkbox" });
        tgl.checked = val;
        tgl.onchange = () => cb(tgl.checked);
        return tgl;
      },
    };
    renderRemoteHostsSection(fakeTab, parent);
    assert.ok(parent.querySelector(".ad-custom-track__diag")?.classList.contains("is-ok"));

    const delBtn = parent.all().find((el) => el.tag === "button" && /^(删除|Delete)$/.test(el.options.text || ""));
    await delBtn.onclick();
    assert.equal(fakeTab.plugin.settings.remoteHosts.length, 0);
    assert.equal(fs.existsSync(cacheDir), false, "delete button purges remote host local cache");
    assert.equal(fakeTab.plugin.usage.remoteHostStatus.has("gpu-del"), false, "delete button clears remoteHostStatus");
    assert.equal(saves, 1);
    assert.equal(scans, 1);
    assert.ok(displays >= 1);

    const emptyParent = createFakeElement("div");
    renderRemoteHostsSection(fakeTab, emptyParent);
    assert.ok(emptyParent.querySelector(".ad-hint"), "empty remoteHosts renders onboarding hint");

    // Edit label-only preserves cache; edit host or override path purges cache before scanNow
    const editHost = normalizeRemoteHostEntry({ id: "gpu-edit", host: "old.example.com", label: "Old Label" });
    const editCacheDir = remoteHostCacheDir("gpu-edit");
    fs.mkdirSync(path.join(editCacheDir, "claude"), { recursive: true });
    fs.writeFileSync(path.join(editCacheDir, ".sync-manifest.json"), "{}");
    fs.writeFileSync(path.join(editCacheDir, "claude", "stale.jsonl"), "{}\n");
    fakeTab.plugin.settings.remoteHosts = [editHost];
    fakeTab.plugin.usage.remoteHostStatus.set("gpu-edit", { status: "ok", lastSyncAt: Date.now() - 1000 });

    const beforeModalOpen = RemoteHostModal.prototype.open;
    let lastModal = null;
    RemoteHostModal.prototype.open = function patchedOpen() {
      lastModal = this;
      return beforeModalOpen.call(this);
    };
    try {
      const editParent2 = createFakeElement("div");
      renderRemoteHostsSection(fakeTab, editParent2);
      const editBtn = editParent2.all().find((el) => el.tag === "button" && /^(编辑|Edit)$/.test(el.options.text || ""));
      editBtn.onclick();
      lastModal.label = "Label Two";
      lastModal.contentEl.all().find((el) => el.tag === "button" && /^(保存|Save)$/.test(el.options.text || "")).onclick();
      assert.equal(fs.existsSync(editCacheDir), true, "label-only edit keeps cache");
      assert.equal(fakeTab.plugin.usage.remoteHostStatus.has("gpu-edit"), true);

      const editParent3 = createFakeElement("div");
      renderRemoteHostsSection(fakeTab, editParent3);
      editParent3.all().find((el) => el.tag === "button" && /^(编辑|Edit)$/.test(el.options.text || "")).onclick();
      lastModal.host = "new.example.com";
      lastModal.contentEl.all().find((el) => el.tag === "button" && /^(保存|Save)$/.test(el.options.text || "")).onclick();
      assert.equal(fs.existsSync(editCacheDir), false, "host edit purges old cache");
      assert.equal(fakeTab.plugin.usage.remoteHostStatus.has("gpu-edit"), false, "host edit clears remoteHostStatus");

      // Override path edit also purges cache
      fs.mkdirSync(editCacheDir, { recursive: true });
      fs.writeFileSync(path.join(editCacheDir, ".sync-manifest.json"), "{}");
      fakeTab.plugin.usage.remoteHostStatus.set("gpu-edit", { status: "ok", lastSyncAt: Date.now() });
      const editParent4 = createFakeElement("div");
      renderRemoteHostsSection(fakeTab, editParent4);
      editParent4.all().find((el) => el.tag === "button" && /^(编辑|Edit)$/.test(el.options.text || "")).onclick();
      lastModal.claudeDir = "/custom/claude/projects";
      lastModal.contentEl.all().find((el) => el.tag === "button" && /^(保存|Save)$/.test(el.options.text || "")).onclick();
      assert.equal(fs.existsSync(editCacheDir), false, "override path edit purges old cache");

      // Partial sync status renders warning class + lastError in settings UI
      fakeTab.plugin.usage.remoteHostStatus.set("gpu-edit", { status: "partial", lastSyncAt: Date.now(), lastError: "snapshot limit" });
      const partialParent = createFakeElement("div");
      renderRemoteHostsSection(fakeTab, partialParent);
      const partialDiag = partialParent.querySelector(".ad-custom-track__diag");
      assert.ok(partialDiag?.classList.contains("is-missing"), "partial status uses warning/missing style");
      assert.match(partialDiag?.textContent || "", /snapshot limit/);

      // Round-4 #6: failed purge aborts source-changing edit and keeps old host + cache + open modal
      const lockedHost = normalizeRemoteHostEntry({ id: "gpu-lock", host: "locked-old.example", label: "Locked" });
      const lockedDir = remoteHostCacheDir("gpu-lock");
      fs.mkdirSync(path.join(lockedDir, "claude"), { recursive: true });
      fs.writeFileSync(path.join(lockedDir, "claude", "keep.jsonl"), "{}\n");
      fakeTab.plugin.settings.remoteHosts = [lockedHost];
      const preLockSaves = saves;
      const preLockScans = scans;
      const lockParent = createFakeElement("div");
      renderRemoteHostsSection(fakeTab, lockParent, { purgeHostCache: () => false });
      lockParent.all().find((el) => el.tag === "button" && /^(编辑|Edit)$/.test(el.options.text || "")).onclick();
      lastModal.host = "locked-new.example";
      lastModal.contentEl.all().find((el) => el.tag === "button" && /^(保存|Save)$/.test(el.options.text || "")).onclick();
      assert.equal(lockedHost.host, "locked-old.example", "host edit aborted when purge fails");
      assert.equal(lastModal.closed, false, "modal stays open when purge fails");
      assert.equal(saves, preLockSaves, "settings not saved when purge fails");
      assert.equal(scans, preLockScans, "scan not triggered when purge fails");
      assert.equal(ensureRemoteHostCachePurged("gpu-lock"), true);
      assert.equal(fs.existsSync(lockedDir), false);

      // Round-5 #5: editing a saved host with an invalid prior ID skips purging the invalid ID and succeeds
      const invalidPrior = { id: "bad id", host: "lab" };
      fakeTab.plugin.settings.remoteHosts = [invalidPrior];
      const preBadSaves = saves;
      const badParent = createFakeElement("div");
      renderRemoteHostsSection(fakeTab, badParent);
      badParent.all().find((el) => el.tag === "button" && /^(编辑|Edit)$/.test(el.options.text || "")).onclick();
      lastModal.contentEl.all().find((el) => el.tag === "button" && /^(保存|Save)$/.test(el.options.text || "")).onclick();
      assert.equal(invalidPrior.id, "lab", "invalid prior ID edited into suggested valid ID without failing purge");
      assert.equal(lastModal.closed, true);
      assert.equal(saves, preBadSaves + 1);
    } finally {
      RemoteHostModal.prototype.open = beforeModalOpen;
    }
  } finally {
    delete globalThis.__rhCreateEl;
    delete globalThis.__rhNotices;
    delete globalThis.__rhProbeMock;
    if (prevHome === undefined) delete process.env.AGENT_DECK_HOME;
    else process.env.AGENT_DECK_HOME = prevHome;
    if (prevHomeEnv === undefined) delete process.env.HOME;
    else process.env.HOME = prevHomeEnv;
    rmDirSafe(tmp);
  }
});

async function withTempAdHome(prefix, fn, { nested = false, setHome = false } = {}) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  const prevAdHome = process.env.AGENT_DECK_HOME;
  const prevHome = process.env.HOME;
  process.env.AGENT_DECK_HOME = nested ? path.join(tmp, ".agent-deck") : tmp;
  if (setHome) process.env.HOME = tmp;
  try {
    return await fn(tmp);
  } finally {
    if (prevAdHome === undefined) delete process.env.AGENT_DECK_HOME;
    else process.env.AGENT_DECK_HOME = prevAdHome;
    if (setHome) {
      if (prevHome === undefined) delete process.env.HOME;
      else process.env.HOME = prevHome;
    }
    rmDirSafe(tmp);
  }
}

let _scanCoordinatorBundlePromise = null;
function loadScanCoordinatorBundle() {
  if (!_scanCoordinatorBundlePromise) {
    _scanCoordinatorBundlePromise = loadPluginBundle(
      "export { scanNow } from './src/host/scan-coordinator.js'; export { AgentUsage } from './src/tracking/readers.js'; export { UsageStore } from './src/tracking/usage-store.js';",
    );
  }
  return _scanCoordinatorBundlePromise;
}

test("remote host IDs reject Windows reserved device names and sanitize suggestions", () => {
  // #17 Windows device names in remote host IDs
  for (const bad of ["aux", "CON", "con.prod", "com1", "lpt\u00b2", "aux."]) {
    assert.equal(normalizeRemoteHostId(bad), "", `reject reserved host id ${bad}`);
  }
  assert.equal(suggestRemoteHostId("aux"), "aux_");
  assert.equal(suggestRemoteHostId("con.example.com"), "con_.example.com");
  assert.equal(validateSshHost("aux"), "aux");
  assert.equal(normalizeRemoteHostEntry({ host: "aux" })?.id, "aux_");
  assert.equal(normalizeRemoteHostEntry({ id: "aux", host: "gpu-01" }), null);
});

test("buildProjectGroups assigns host-qualified IDs to remote standalone sessions", () => {
  // #18 Standalone groups get host-qualified public IDs
  const standaloneGroups = buildProjectGroups([
    { sid: "loc-1", agent: "claude", cwd: "", state: "wait", lastAt: Date.now() },
    { sid: "rem-1", agent: "claude", remoteHost: "gpu-01", cwd: "", state: "wait", lastAt: Date.now() },
    { sid: "rem-2", agent: "codex", remoteHost: "gpu-02", cwd: "", state: "run", lastAt: Date.now() },
  ]);
  assert.deepEqual(
    standaloneGroups.map((g) => g.id).sort(),
    [STANDALONE_PROJECT_ID, `${STANDALONE_PROJECT_ID}:gpu-01`, `${STANDALONE_PROJECT_ID}:gpu-02`].sort(),
  );
});

test("buildSshArgs ControlPath includes %C, varies with host/id, and stays within sun_path limit", () => {
  // #8 ControlPath includes %C and changes with host or id
  const ctrlA = buildSshArgs({ id: "box", host: "alice@old-host" }, "sh -s", { platform: "darwin", tmpDir: "/tmp" })
    .find((a) => a.startsWith("ControlPath="));
  const ctrlB = buildSshArgs({ id: "box", host: "bob@new-host" }, "sh -s", { platform: "darwin", tmpDir: "/tmp" })
    .find((a) => a.startsWith("ControlPath="));
  const ctrlC = buildSshArgs({ id: "box2", host: "alice@old-host" }, "sh -s", { platform: "darwin", tmpDir: "/tmp" })
    .find((a) => a.startsWith("ControlPath="));
  assert.ok(ctrlA.includes("%C"));
  assert.notEqual(ctrlA, ctrlB);
  assert.notEqual(ctrlA, ctrlC);
  assert.ok(ctrlA.slice("ControlPath=".length).length + 38 <= 84);
});

test("buildRemoteSyncScript uses read-only SQLite snapshots without raw cp fallback", () => {
  // #7 & #10 Generated script has no non-readonly sqlite3 or raw cp fallback
  const fullScript = buildRemoteSyncScript();
  assert.equal(/sqlite3\s+"\$_db"/.test(fullScript), false);
  assert.equal(fullScript.includes('cp "$_db"'), false);
});

test("syncRemoteHost disambiguates colliding Windows mirror paths and preserves manifest offsets", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #5 & #6 Windows mirror path collisions + consistent manifest validation
    const winEntry = normalizeRemoteHostEntry({ id: "win-box", host: "win-box" });
    const winState = new Map();
    await syncRemoteHost(winEntry, {
      homeDir: tmp,
      platform: "win32",
      now: 1_000,
      stateMap: winState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "default/project:a/session.jsonl", 0, '{"k":1}\n'),
          frameFile("claude", "default/project_a/session.jsonl", 0, '{"k":2}\n'),
          frameFile("claude", "default/Proj/s.jsonl", 0, '{"k":3}\n'),
          frameFile("claude", "default/proj/s.jsonl", 0, '{"k":4}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    const winHostDir = remoteHostCacheDir("win-box", { homeDir: tmp });
    const winManifest = JSON.parse(fs.readFileSync(path.join(winHostDir, ".sync-manifest.json"), "utf8"));
    const mappedPaths = [
      winManifest.localPaths?.["claude:default/project:a/session.jsonl"],
      winManifest.localPaths?.["claude:default/project_a/session.jsonl"] || "default/project_a/session.jsonl",
      winManifest.localPaths?.["claude:default/Proj/s.jsonl"] || "default/Proj/s.jsonl",
      winManifest.localPaths?.["claude:default/proj/s.jsonl"] || "default/proj/s.jsonl",
    ];
    assert.equal(new Set(mappedPaths.map((p) => p.toLowerCase())).size, 4, "4 distinct mirror files on Windows");
    for (const rel of mappedPaths) {
      assert.equal(fs.existsSync(path.join(winHostDir, "claude", ...rel.split("/"))), true);
    }

    let winSecondStdin = "";
    await syncRemoteHost(winEntry, {
      homeDir: tmp,
      platform: "win32",
      force: true,
      now: 2_000,
      stateMap: winState,
      transport: async ({ stdin }) => {
        winSecondStdin = stdin;
        return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") };
      },
    });
    assert.ok(winSecondStdin.includes("J\tclaude\tdefault/project:a/session.jsonl\t8"));
    assert.ok(winSecondStdin.includes("J\tclaude\tdefault/project_a/session.jsonl\t8"));
  }, { nested: true });
});

test("syncRemoteHost tracks remote cursor separately from local mirror size for capped initial files", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #11 Separate remote cursor from local mirror size for capped initial file
    const capEntry = normalizeRemoteHostEntry({ id: "cap-box", host: "cap-box" });
    const capState = new Map();
    await syncRemoteHost(capEntry, {
      homeDir: tmp,
      now: 1_000,
      stateMap: capState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "default/big.jsonl", 80, '{"tail":1}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    const capCache = path.join(remoteHostCacheDir("cap-box", { homeDir: tmp }), "claude", "default", "big.jsonl");
    assert.equal(fs.readFileSync(capCache, "utf8"), '{"tail":1}\n');
    let capStdin = "";
    await syncRemoteHost(capEntry, {
      homeDir: tmp,
      force: true,
      now: 2_000,
      stateMap: capState,
      transport: async ({ stdin }) => {
        capStdin = stdin;
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([
            frameFile("claude", "default/big.jsonl", 91, '{"tail":2}\n'),
            Buffer.from("DONE\n"),
          ]),
        };
      },
    });
    assert.ok(capStdin.includes("J\tclaude\tdefault/big.jsonl\t91"));
    assert.equal(fs.readFileSync(capCache, "utf8"), '{"tail":1}\n{"tail":2}\n');
  }, { nested: true });
});

test("syncRemoteHost continues across MORE batches and marks immediate retry when maxBatches is hit", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #9 MORE batching continuation + maxBatches retry behavior
    const batchEntry = normalizeRemoteHostEntry({ id: "batch-box", host: "batch-box" });
    const batchState = new Map();
    let batchCalls = 0;
    const batchRes = await syncRemoteHost(batchEntry, {
      homeDir: tmp,
      now: 1_000,
      stateMap: batchState,
      transport: async ({ stdin }) => {
        batchCalls += 1;
        if (batchCalls === 1) {
          return {
            ok: true,
            code: 0,
            stderr: "",
            stdout: Buffer.concat([frameFile("claude", "default/b1.jsonl", 0, '{"b":1}\n'), Buffer.from("MORE\n")]),
          };
        }
        assert.ok(stdin.includes("J\tclaude\tdefault/b1.jsonl\t8"));
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameFile("claude", "default/b2.jsonl", 0, '{"b":2}\n'), Buffer.from("DONE\n")]),
        };
      },
    });
    assert.equal(batchCalls, 2);
    assert.equal(batchRes.status, "ok");
    assert.equal(batchRes.updatedFiles, 2);

    const cappedBatchRes = await syncRemoteHost(normalizeRemoteHostEntry({ id: "batch-cap", host: "batch-cap" }), {
      homeDir: tmp,
      now: 1_000,
      maxBatches: 1,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameFile("claude", "default/b1.jsonl", 0, '{"b":1}\n'), Buffer.from("MORE\n")]),
      }),
    });
    assert.equal(cappedBatchRes.status, "offline");
    assert.equal(cappedBatchRes.nextRetryAt, 0);
  }, { nested: true });
});

test("syncRemoteHost enforces maxSqliteUnzipBytes, preserves prior DB/stamp, and marks host partial", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #13 & partial status: gunzipSync maxOutputLength limit preserves prior mirror DB/stamp, marks partial, and does not mark opencode fresh
    const gzEntry = normalizeRemoteHostEntry({ id: "gz-box", host: "gz-box", agents: ["claude", "opencode"], syncIntervalSec: 60 });
    const gzState = new Map();
    const validDb = Buffer.from("SQLite format 3\0valid");
    await syncRemoteHost(gzEntry, {
      homeDir: tmp,
      now: 1_000,
      stateMap: gzState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameBinary("opencode", "opencode.db", "stamp-1", validDb), Buffer.from("DONE\n")]),
      }),
    });
    const bombBytes = Buffer.alloc(2048, 0);
    const gzRes = await syncRemoteHost(gzEntry, {
      homeDir: tmp,
      force: true,
      now: 2_000,
      stateMap: gzState,
      maxSqliteUnzipBytes: 256,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "default/ok.jsonl", 0, '{"ok":1}\n'),
          frameBinary("opencode", "opencode.db", "stamp-2", bombBytes),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    assert.equal(gzRes.status, "partial");
    assert.deepEqual(gzRes.failedAgents, ["opencode"]);
    assert.equal(gzRes.agentSyncAt.claude, 2_000);
    assert.equal(gzRes.agentSyncAt.opencode, undefined);
    assert.match(gzRes.lastError, /limit/i);
    const gzDbPath = path.join(remoteHostCacheDir("gz-box", { homeDir: tmp }), "opencode", "opencode.db");
    assert.ok(fs.readFileSync(gzDbPath).equals(validDb));
    const gzManifest = JSON.parse(fs.readFileSync(path.join(remoteHostCacheDir("gz-box", { homeDir: tmp }), ".sync-manifest.json"), "utf8"));
    assert.equal(gzManifest.sqlite["opencode:opencode.db"], "stamp-1");

    let gzClaudeCalls = 0;
    await syncRemoteHost(gzEntry, {
      homeDir: tmp,
      onlyAgent: "claude",
      now: 5_000,
      stateMap: gzState,
      transport: async () => { gzClaudeCalls += 1; return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }; },
    });
    assert.equal(gzClaudeCalls, 0, "succeeded agent retains freshness throttle after partial sync");

    let gzOcCalls = 0;
    await syncRemoteHost(gzEntry, {
      homeDir: tmp,
      onlyAgent: "opencode",
      now: 5_000,
      stateMap: gzState,
      transport: async () => { gzOcCalls += 1; return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }; },
    });
    assert.equal(gzOcCalls, 1, "failed snapshot agent is not marked fresh");
  }, { nested: true });
});

test("syncRemoteHost requires DONE frame before marking sync ok", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #14 Require DONE frame before marking sync ok
    const doneEntry = normalizeRemoteHostEntry({ id: "done-box", host: "done-box" });
    const doneState = new Map();
    const emptyRes = await syncRemoteHost(doneEntry, {
      homeDir: tmp,
      now: 1_000,
      stateMap: doneState,
      transport: async () => ({ ok: true, code: 0, stderr: "", stdout: Buffer.alloc(0) }),
    });
    assert.equal(emptyRes.status, "offline");
    assert.equal(emptyRes.lastSyncAt, 0);

    const truncRes = await syncRemoteHost(doneEntry, {
      homeDir: tmp,
      force: true,
      now: 2_000,
      stateMap: doneState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: frameFile("claude", "default/part.jsonl", 0, '{"p":1}\n'),
      }),
    });
    assert.equal(truncRes.status, "offline");
    assert.equal(fs.existsSync(path.join(remoteHostCacheDir("done-box", { homeDir: tmp }), "claude", "default", "part.jsonl")), true);

    const doneOnlyRes = await syncRemoteHost(doneEntry, {
      homeDir: tmp,
      force: true,
      now: 3_000,
      stateMap: doneState,
      transport: async () => ({ ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }),
    });
    assert.equal(doneOnlyRes.status, "ok");
  }, { nested: true });
});

test("syncRemoteHost tracks per-agent freshness so single-agent sync does not suppress others", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #16 Single-agent sync does not suppress full sync or another agent
    const freshEntry = normalizeRemoteHostEntry({ id: "fresh-box", host: "fresh-box", agents: ["claude", "codex", "opencode"], syncIntervalSec: 60 });
    const freshState = new Map();
    let freshCalls = 0;
    const countTransport = async () => { freshCalls += 1; return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }; };
    await syncRemoteHost(freshEntry, { homeDir: tmp, onlyAgent: "claude", now: 10_000, stateMap: freshState, transport: countTransport });
    assert.equal(freshCalls, 1);
    await syncRemoteHost(freshEntry, { homeDir: tmp, onlyAgent: "claude", now: 15_000, stateMap: freshState, transport: countTransport });
    assert.equal(freshCalls, 1, "consecutive same-agent sync is throttled");
    await syncRemoteHost(freshEntry, { homeDir: tmp, onlyAgent: "codex", now: 16_000, stateMap: freshState, transport: countTransport });
    assert.equal(freshCalls, 2, "other agent is not suppressed");
    await syncRemoteHost(freshEntry, { homeDir: tmp, now: 17_000, stateMap: freshState, transport: countTransport });
    assert.equal(freshCalls, 3, "full sync is not suppressed when another enabled agent has not synced");
    await syncRemoteHost(freshEntry, { homeDir: tmp, onlyAgent: "opencode", now: 20_000, stateMap: freshState, transport: countTransport });
    assert.equal(freshCalls, 3, "full sync throttles subsequent single-agent sync");
    await syncRemoteHost(freshEntry, { homeDir: tmp, now: 25_000, stateMap: freshState, transport: countTransport });
    assert.equal(freshCalls, 3, "consecutive full sync is throttled");
  }, { nested: true });
});

test("syncRemoteHost purges cache on host change, aborts on purge failure, and keeps cache on label edit", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #4 Changing host or override purges old mirror & bypasses throttle; label-only preserves mirror
    const srcState = new Map();
    const srcV1 = normalizeRemoteHostEntry({ id: "src-box", host: "host-a.example", label: "Label A", agents: ["claude"] });
    await syncRemoteHost(srcV1, {
      homeDir: tmp,
      now: 10_000,
      stateMap: srcState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameFile("claude", "default/old.jsonl", 0, '{"old":1}\n'), Buffer.from("DONE\n")]),
      }),
    });
    const oldFile = path.join(remoteHostCacheDir("src-box", { homeDir: tmp }), "claude", "default", "old.jsonl");
    assert.equal(fs.existsSync(oldFile), true);
    let srcCalls = 0;
    await syncRemoteHost(
      normalizeRemoteHostEntry({ id: "src-box", host: "host-a.example", label: "Label B", agents: ["claude"] }),
      { homeDir: tmp, now: 15_000, stateMap: srcState, transport: async () => { srcCalls += 1; return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }; } },
    );
    assert.equal(srcCalls, 0, "label-only change stays throttled and preserves cache");
    assert.equal(fs.existsSync(oldFile), true);

    await syncRemoteHost(
      normalizeRemoteHostEntry({ id: "src-box", host: "host-b.example", label: "Label B", agents: ["claude"] }),
      {
        homeDir: tmp,
        now: 16_000,
        stateMap: srcState,
        transport: async () => {
          srcCalls += 1;
          return {
            ok: true,
            code: 0,
            stderr: "",
            stdout: Buffer.concat([frameFile("claude", "default/new.jsonl", 0, '{"new":1}\n'), Buffer.from("DONE\n")]),
          };
        },
      },
    );
    assert.equal(srcCalls, 1, "host change bypasses throttle and purges old mirror");
    assert.equal(fs.existsSync(oldFile), false);
    const midFile = path.join(remoteHostCacheDir("src-box", { homeDir: tmp }), "claude", "default", "new.jsonl");
    assert.equal(fs.existsSync(midFile), true);

    // Failed cache purge on source change aborts switch, preserves old manifest source, and retries on next sync
    const failPurgeRes = await syncRemoteHost(
      normalizeRemoteHostEntry({ id: "src-box", host: "host-c.example", label: "Label B", agents: ["claude"] }),
      {
        homeDir: tmp,
        now: 17_000,
        stateMap: srcState,
        purgeCache: () => false,
        transport: async () => { throw new Error("transport must not run when cache purge fails"); },
      },
    );
    assert.equal(failPurgeRes.status, "offline");
    assert.match(failPurgeRes.lastError, /purge/i);
    assert.equal(fs.existsSync(midFile), true);
    const retainedManifest = JSON.parse(fs.readFileSync(path.join(remoteHostCacheDir("src-box", { homeDir: tmp }), ".sync-manifest.json"), "utf8"));
    assert.equal(JSON.parse(retainedManifest.source).host, "host-b.example");

    const retryPurgeRes = await syncRemoteHost(
      normalizeRemoteHostEntry({ id: "src-box", host: "host-c.example", label: "Label B", agents: ["claude"] }),
      {
        homeDir: tmp,
        force: true,
        now: 18_000,
        stateMap: srcState,
        transport: async () => ({
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameFile("claude", "default/final.jsonl", 0, '{"final":1}\n'), Buffer.from("DONE\n")]),
        }),
      },
    );
    assert.equal(retryPurgeRes.status, "ok");
    assert.equal(fs.existsSync(midFile), false);
    assert.equal(fs.existsSync(path.join(remoteHostCacheDir("src-box", { homeDir: tmp }), "claude", "default", "final.jsonl")), true);
  }, { nested: true });
});

test("AgentUsage.scan and readConversation support plain, .zst, legacy zstd, and skippable-frame DSH logs", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #12 Plain DSH .jsonl + .jsonl.zstd + legacy zstd-in-.jsonl in AgentUsage.scan & readConversation
    const dshDir = path.join(tmp, "dsh-mixed");
    fs.mkdirSync(dshDir, { recursive: true });
    const now = Date.now() - 5000;
    const mkDshLines = (sid, title, q, a) => [
      JSON.stringify({ type: "session", id: sid, cwd: "/tmp/dsh-proj", createdAt: now }),
      JSON.stringify({ type: "session/title", time: now + 100, data: { title } }),
      JSON.stringify({ type: "user/message", time: now + 200, seq: 1, data: { source: { kind: "user" }, content: [{ type: "text", text: q }] } }),
      JSON.stringify({ type: "assistant/message", time: now + 300, seq: 2, data: { message: { source: { model: "deepseek-chat" }, content: [{ type: "text", text: a }] }, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 } } }),
      JSON.stringify({ type: "turn/end", time: now + 400, seq: 3, data: { reason: { kind: "completed" } } }),
    ].join("\n") + "\n";

    fs.writeFileSync(path.join(dshDir, "session-plain.jsonl"), mkDshLines("session-plain", "Plain DSH", "Plain Q", "Plain A"));
    fs.writeFileSync(path.join(dshDir, "session-zst.jsonl.zst"), zlib.zstdCompressSync(Buffer.from(mkDshLines("session-zst", "Zst DSH", "Zst Q", "Zst A"))));
    fs.writeFileSync(path.join(dshDir, "session-legacy.jsonl"), zlib.zstdCompressSync(Buffer.from(mkDshLines("session-legacy", "Legacy Zstd", "Legacy Q", "Legacy A"))));

    const dshSettings = deepMerge(DEFAULTS, { primaryAgents: ["dsh"] });
    const dshUsage = new AgentUsage({ settings: dshSettings, cfg: dshSettings });
    for (const k of [
      "readCodexTitles", "readCodexArchived", "readClaudeDesktop", "readClaudeSideChats",
      "applyClaudeDesktop", "readCursorMeta", "readGrokBotSessions", "readMuseSessions",
      "readKimiCodeSessions", "readDoubaoWorkSessions", "readGeminiCliSessions", "readChatCutSessions",
    ]) {
      dshUsage[k] = async () => {};
    }
    dshUsage.roots = () => [[dshDir, "dsh"]];
    dshUsage.desktopDatabases = () => [];
    await dshUsage.scan({ onlyAgent: "dsh", strictSince: false, skipRemoteSync: true });
    assert.equal(dshUsage.meta.get("session-plain")?.lastText, "Plain A");
    assert.equal(dshUsage.meta.get("session-zst")?.lastText, "Zst A");
    assert.equal(dshUsage.meta.get("session-legacy")?.lastText, "Legacy A");

    const plainConv = await readConversation({ jobs: {}, usage: dshUsage }, { agent: "dsh", sid: "session-plain" });
    assert.deepEqual(plainConv.map((m) => m.text), ["Plain Q", "Plain A"]);
    const legacyConv = await readConversation({ jobs: {}, usage: dshUsage }, { agent: "dsh", sid: "session-legacy" });
    assert.deepEqual(legacyConv.map((m) => m.text), ["Legacy Q", "Legacy A"]);

    // Round-2 #2: DSH skippable Zstd frame in .jsonl scanned via AgentUsage.scan & replayed
    const skipFrame = Buffer.from([0x50, 0x2a, 0x4d, 0x18, 0x04, 0x00, 0x00, 0x00, 0x61, 0x62, 0x63, 0x64]);
    const skipZstdBody = zlib.zstdCompressSync(Buffer.from(mkDshLines("session-skip", "Skip Frame DSH", "Skip Q", "Skip A")));
    const skipDir = path.join(tmp, "dsh-skip");
    fs.mkdirSync(skipDir, { recursive: true });
    fs.writeFileSync(path.join(skipDir, "session-skip.jsonl"), Buffer.concat([skipFrame, skipZstdBody]));
    const skipUsage = new AgentUsage({ settings: dshSettings, cfg: dshSettings });
    for (const k of [
      "readCodexTitles", "readCodexArchived", "readClaudeDesktop", "readClaudeSideChats",
      "applyClaudeDesktop", "readCursorMeta", "readGrokBotSessions", "readMuseSessions",
      "readKimiCodeSessions", "readDoubaoWorkSessions", "readGeminiCliSessions", "readChatCutSessions",
    ]) {
      skipUsage[k] = async () => {};
    }
    skipUsage.roots = () => [[skipDir, "dsh"]];
    skipUsage.desktopDatabases = () => [];
    await skipUsage.scan({ onlyAgent: "dsh", strictSince: false, skipRemoteSync: true });
    assert.equal(skipUsage.meta.get("session-skip")?.lastText, "Skip A");
    const skipConv = await readConversation({ jobs: {}, usage: skipUsage }, { agent: "dsh", sid: "session-skip" });
    assert.deepEqual(skipConv.map((m) => m.text), ["Skip Q", "Skip A"]);
  }, { nested: true });
});

test("syncRemoteHost via /bin/sh keeps mirror DB when sqlite3 and python3 read-only snapshot fail", async () => {
  if (process.platform === "win32") return;
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // #7 & #10 real /bin/sh: failing sqlite3/python3 never falls back to non-readonly or cp, preserving local mirror & stamp
    const shRegHome = path.join(tmp, "sh-reg-remote");
    const ocDir = path.join(shRegHome, ".local", "share", "opencode");
    fs.mkdirSync(ocDir, { recursive: true });
    fs.writeFileSync(path.join(ocDir, "opencode.db"), createOpenCodeSqliteBuffer(tmp, { sid: "oc-ro" }));
    const failBin = path.join(tmp, "fail-bin");
    fs.mkdirSync(failBin, { recursive: true });
    for (const tool of ["sqlite3", "python3"]) {
      const p = path.join(failBin, tool);
      fs.writeFileSync(p, "#!/bin/sh\nexit 1\n", { mode: 0o755 });
    }
    const roEntry = normalizeRemoteHostEntry({ id: "ro-box", host: "ro-box", agents: ["opencode"] });
    const roHostDir = remoteHostCacheDir("ro-box", { homeDir: tmp });
    fs.mkdirSync(path.join(roHostDir, "opencode"), { recursive: true });
    fs.writeFileSync(path.join(roHostDir, "opencode", "opencode.db"), "existing-mirror");
    fs.writeFileSync(path.join(roHostDir, ".sync-manifest.json"), JSON.stringify({
      source: remoteHostSourceSignature(roEntry),
      files: {},
      stamps: {},
      sqlite: { "opencode:opencode.db": "old-stamp" },
    }));
    const roRes = await syncRemoteHost(roEntry, {
      homeDir: tmp,
      force: true,
      now: 1_000,
      transport: async ({ args, stdin }) => {
        const remoteCmd = args[args.length - 1];
        const stdout = execFileSync("/bin/sh", ["-c", remoteCmd], {
          env: { ...process.env, HOME: shRegHome, PATH: `${failBin}:${process.env.PATH}` },
          input: stdin || "",
        });
        return { ok: true, code: 0, stdout, stderr: "" };
      },
    });
    assert.equal(roRes.status, "offline");
    assert.deepEqual(roRes.failedAgents, ["opencode"]);
    assert.equal(roRes.updatedDbs, 0);
    assert.match(roRes.lastError, /SQLite read-only snapshot failed/);
    assert.equal(fs.readFileSync(path.join(roHostDir, "opencode", "opencode.db"), "utf8"), "existing-mirror");
    const roManifest = JSON.parse(fs.readFileSync(path.join(roHostDir, ".sync-manifest.json"), "utf8"));
    assert.equal(roManifest.sqlite["opencode:opencode.db"], "old-stamp");
  }, { nested: true });
});

test("syncRemoteHost via /bin/sh splits files across MORE batches under small maxBatchBytes", async () => {
  if (process.platform === "win32") return;
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    const shRegHome = path.join(tmp, "sh-reg-remote");
    // #9 real /bin/sh MORE batching with tiny maxBatchBytes
    const claudeProj = path.join(shRegHome, ".claude", "projects", "batch-proj");
    fs.mkdirSync(claudeProj, { recursive: true });
    fs.writeFileSync(path.join(claudeProj, "s1.jsonl"), '{"msg":1}\n'.repeat(30));
    fs.writeFileSync(path.join(claudeProj, "s2.jsonl"), '{"msg":2}\n'.repeat(30));
    const realBatchEntry = normalizeRemoteHostEntry({ id: "sh-batch", host: "sh-batch", agents: ["claude"] });
    let realBatchTrips = 0;
    const realBatchRes = await syncRemoteHost(realBatchEntry, {
      homeDir: tmp,
      force: true,
      now: 2_000,
      maxBatchBytes: 400,
      transport: async ({ args, stdin }) => {
        realBatchTrips += 1;
        const remoteCmd = args[args.length - 1];
        const stdout = execFileSync("/bin/sh", ["-c", remoteCmd], {
          env: { ...process.env, HOME: shRegHome },
          input: stdin || "",
        });
        return { ok: true, code: 0, stdout, stderr: "" };
      },
    });
    assert.equal(realBatchRes.status, "ok");
    assert.ok(realBatchTrips >= 2, `expected multi-batch MORE trips, got ${realBatchTrips}`);
    assert.equal(realBatchRes.updatedFiles, 2);
  }, { nested: true });
});

test("syncRemoteHost separates case-colliding mirror files on case-insensitive volumes and replays aliased manifests", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // Round-2 #1: case-insensitive volume equivalence & aliased replay vs case-sensitive volume
    const caseEntry = normalizeRemoteHostEntry({ id: "case-box", host: "case-box", agents: ["claude"] });
    const caseState = new Map();
    await syncRemoteHost(caseEntry, {
      homeDir: tmp,
      platform: "darwin",
      caseInsensitive: true,
      now: 1_000,
      stateMap: caseState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "default/Chat.jsonl", 0, '{"v":1}\n'),
          frameFile("claude", "default/chat.jsonl", 0, '{"v":2}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    const caseHostDir = remoteHostCacheDir("case-box", { homeDir: tmp });
    const caseManifest = JSON.parse(fs.readFileSync(path.join(caseHostDir, ".sync-manifest.json"), "utf8"));
    const caseMapped = [
      caseManifest.localPaths?.["claude:default/Chat.jsonl"] || "default/Chat.jsonl",
      caseManifest.localPaths?.["claude:default/chat.jsonl"] || "default/chat.jsonl",
    ];
    assert.equal(new Set(caseMapped.map((p) => p.toLowerCase())).size, 2, "case-insensitive volume separates Chat.jsonl and chat.jsonl");

    // Pre-existing aliased manifest entries are cleared and replayed on next sync
    fs.writeFileSync(path.join(caseHostDir, ".sync-manifest.json"), JSON.stringify({
      source: remoteHostSourceSignature(caseEntry),
      files: { "claude:default/Chat.jsonl": 8, "claude:default/chat.jsonl": 8 },
      stamps: {},
      sqlite: {},
    }));
    for (const name of ["Chat.jsonl", "chat.jsonl"]) {
      fs.writeFileSync(path.join(caseHostDir, "claude", "default", name), '{"v":1}\n');
    }
    let aliasStdin = "";
    await syncRemoteHost(caseEntry, {
      homeDir: tmp,
      platform: "darwin",
      caseInsensitive: true,
      force: true,
      now: 2_000,
      stateMap: caseState,
      transport: async ({ stdin }) => {
        aliasStdin = stdin;
        return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") };
      },
    });
    assert.equal(aliasStdin.includes("default/Chat.jsonl"), false);
    assert.equal(aliasStdin.includes("default/chat.jsonl"), false);

    // Case-sensitive volume keeps both distinct paths unremapped
    const csEntry = normalizeRemoteHostEntry({ id: "cs-box", host: "cs-box", agents: ["claude"] });
    await syncRemoteHost(csEntry, {
      homeDir: tmp,
      platform: "darwin",
      caseInsensitive: false,
      now: 1_000,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "default/Chat.jsonl", 0, '{"v":1}\n'),
          frameFile("claude", "default/chat.jsonl", 0, '{"v":2}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    const csManifest = JSON.parse(fs.readFileSync(path.join(remoteHostCacheDir("cs-box", { homeDir: tmp }), ".sync-manifest.json"), "utf8"));
    assert.equal(csManifest.localPaths, undefined, "case-sensitive volume preserves original case without localPaths remapping");
  }, { nested: true });
});

test("syncRemoteHost stops batching before scan deadline and schedules immediate resume", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // Round-2 #3: bound remote batching by scan deadline
    let clockMs = 10_000;
    let dlCalls = 0;
    const dlEntry = normalizeRemoteHostEntry({ id: "dl-box", host: "dl-box", agents: ["claude"] });
    const dlRes = await syncRemoteHost(dlEntry, {
      homeDir: tmp,
      now: 10_000,
      maxDurationMs: 25_000,
      clock: () => clockMs,
      transport: async () => {
        dlCalls += 1;
        clockMs += 24_000;
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameFile("claude", "default/d1.jsonl", 0, '{"d":1}\n'), Buffer.from("MORE\n")]),
        };
      },
    });
    assert.equal(dlCalls, 1, "stops batching before scan worker deadline");
    assert.equal(dlRes.status, "offline");
    assert.equal(dlRes.nextRetryAt, 0);
    assert.match(dlRes.lastError, /deadline/i);
    assert.equal(fs.existsSync(path.join(remoteHostCacheDir("dl-box", { homeDir: tmp }), "claude", "default", "d1.jsonl")), true);
  }, { nested: true });
});

test("syncRemoteHost skips rejected frame via transient sessionSkip across MORE batches without committing stamp", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    const validDb = Buffer.from("SQLite format 3\0valid");
    const bombBytes = Buffer.alloc(2048, 0);
    // Round-2 #4: rejected frame does not starve later agents across MORE batches and never commits rejected stamp
    const skipEntry = normalizeRemoteHostEntry({ id: "skip-box", host: "skip-box", agents: ["opencode", "dsh"], syncIntervalSec: 60 });
    const skipState = new Map();
    await syncRemoteHost(skipEntry, {
      homeDir: tmp,
      now: 1_000,
      stateMap: skipState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameBinary("opencode", "opencode.db", "stamp-1", validDb), Buffer.from("DONE\n")]),
      }),
    });
    let skipBatch = 0;
    const skipRes = await syncRemoteHost(skipEntry, {
      homeDir: tmp,
      force: true,
      now: 2_000,
      stateMap: skipState,
      maxSqliteUnzipBytes: 256,
      transport: async ({ stdin }) => {
        skipBatch += 1;
        if (skipBatch === 1) {
          return {
            ok: true,
            code: 0,
            stderr: "",
            stdout: Buffer.concat([frameBinary("opencode", "opencode.db", "stamp-2", bombBytes), Buffer.from("MORE\n")]),
          };
        }
        assert.ok(stdin.includes("S\topencode\topencode.db\tstamp-2"), "transient sessionSkip skips rejected frame in batch 2");
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameFile("dsh", "sessions/s1.jsonl", 0, '{"type":"session","id":"s1"}\n'), Buffer.from("DONE\n")]),
        };
      },
    });
    assert.equal(skipBatch, 2);
    assert.equal(skipRes.status, "partial");
    assert.deepEqual(skipRes.failedAgents, ["opencode"]);
    assert.equal(skipRes.agentSyncAt.dsh, 2_000);
    assert.equal(skipRes.agentSyncAt.opencode, undefined);
    const skipManifest = JSON.parse(fs.readFileSync(path.join(remoteHostCacheDir("skip-box", { homeDir: tmp }), ".sync-manifest.json"), "utf8"));
    assert.equal(skipManifest.sqlite["opencode:opencode.db"], "stamp-1", "rejected snapshot stamp is never committed");
  }, { nested: true });
});

test("AgentUsage.scan invalidates cached remote file offsets on source switch even with identical byte size", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    const now = Date.now() - 5000;
    // Round-2 #5: AgentUsage.scan invalidates cached file offsets on source switch even when size matches
    const sameSizeMsg1 = JSON.stringify({
      type: "assistant",
      sessionId: "11111111-1111-4111-8111-111111111112",
      cwd: "/home/dev/proj-a",
      timestamp: new Date(now).toISOString(),
      message: { id: "m1", role: "assistant", model: "claude-sonnet-4-5", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "text", text: "Source Alpha!" }] },
    }) + "\n";
    const sameSizeMsg2 = JSON.stringify({
      type: "assistant",
      sessionId: "22222222-2222-4222-8222-222222222223",
      cwd: "/home/dev/proj-b",
      timestamp: new Date(now + 1000).toISOString(),
      message: { id: "m2", role: "assistant", model: "claude-sonnet-4-5", stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 }, content: [{ type: "text", text: "Source Bravo!" }] },
    }) + "\n";
    assert.equal(Buffer.byteLength(sameSizeMsg1), Buffer.byteLength(sameSizeMsg2));
    const swSettings = deepMerge(DEFAULTS, {
      primaryAgents: ["claude"],
      remoteHosts: [{ id: "sw-box", host: "host-a.local", agents: ["claude"], enabled: true }],
    });
    const swUsage = new AgentUsage({ settings: swSettings, cfg: swSettings });
    for (const k of [
      "readCodexTitles", "readCodexArchived", "readClaudeDesktop", "readClaudeSideChats",
      "applyClaudeDesktop", "readCursorMeta", "readGrokBotSessions", "readMuseSessions",
      "readKimiCodeSessions", "readDoubaoWorkSessions", "readGeminiCliSessions", "readChatCutSessions",
    ]) {
      swUsage[k] = async () => {};
    }
    swUsage.roots = () => remoteHostRoots(swSettings).map(([d, a]) => [d, a]);
    swUsage.desktopDatabases = () => [];
    await swUsage.scan({
      remoteTransport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameFile("claude", "default/same.jsonl", 0, sameSizeMsg1), Buffer.from("DONE\n")]),
      }),
    });
    assert.equal(swUsage.meta.get("11111111-1111-4111-8111-111111111112")?.lastText, "Source Alpha!");

    swSettings.remoteHosts[0].host = "host-b.local";
    await swUsage.scan({
      remoteTransport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameFile("claude", "default/same.jsonl", 0, sameSizeMsg2), Buffer.from("DONE\n")]),
      }),
    });
    assert.equal(swUsage.meta.get("11111111-1111-4111-8111-111111111112"), undefined, "stale meta cleared on source reset");
    assert.equal(swUsage.meta.get("22222222-2222-4222-8222-222222222223")?.lastText, "Source Bravo!");
  }, { nested: true });
});

test("buildSshArgs disables ControlPath when fallback socket dir is a symlink or group/world accessible", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    if (process.platform === "win32") return;
    // Round-2 #7: validate fallback socket dir in buildSshArgs
    const uid = typeof process.getuid === "function" ? process.getuid() : 0;
    const longTmp = "/var/folders/4g/zvs8chb548db6k14ws82hv5m0000gn/T";
    const fbBase = fs.mkdtempSync("/tmp/adfb-");
    try {
      const fbSym = path.join(fbBase, "s");
      fs.mkdirSync(fbSym, { recursive: true });
      fs.symlinkSync(tmp, path.join(fbSym, `ad-${uid}`));
      const symArgs = buildSshArgs({ id: "s1", host: "h1" }, "sh -s", { platform: "darwin", tmpDir: longTmp, fallbackRoot: fbSym });
      assert.equal(symArgs.some((a) => a.startsWith("ControlPath=")), false, "symlink fallback socket dir disables ControlPath");

      const fbPerm = path.join(fbBase, "p");
      fs.mkdirSync(path.join(fbPerm, `ad-${uid}`), { recursive: true });
      fs.chmodSync(path.join(fbPerm, `ad-${uid}`), 0o755);
      const permArgs = buildSshArgs({ id: "s1", host: "h1" }, "sh -s", { platform: "darwin", tmpDir: longTmp, fallbackRoot: fbPerm });
      assert.equal(permArgs.some((a) => a.startsWith("ControlPath=")), false, "group/world accessible fallback socket dir disables ControlPath");

      const fbOk = path.join(fbBase, "o");
      fs.mkdirSync(fbOk, { recursive: true });
      const okArgs = buildSshArgs({ id: "s1", host: "h1" }, "sh -s", { platform: "darwin", tmpDir: longTmp, fallbackRoot: fbOk });
      const okCtrl = okArgs.find((a) => a.startsWith("ControlPath=")) || "";
      assert.ok(okCtrl.includes("%C"));
      assert.ok(okCtrl.slice("ControlPath=".length).length + 38 <= 84);
    } finally {
      rmDirSafe(fbBase);
    }
  }, { nested: true });
});

test("remote cache enumerators skip directories whose manifest source mismatches configured host", async () => {
  await withTempAdHome("ad-ssh-reg-", async (tmp) => {
    // Round-2 #8: cache enumerators skip directories whose recorded manifest source mismatches edited entry
    const staleEntry = normalizeRemoteHostEntry({ id: "stale-src", host: "host-new.example" });
    const staleDir = remoteHostCacheDir("stale-src", { homeDir: tmp });
    fs.mkdirSync(staleDir, { recursive: true });
    fs.writeFileSync(path.join(staleDir, ".sync-manifest.json"), JSON.stringify({
      source: remoteHostSourceSignature({ host: "host-old.example" }),
      files: {},
      stamps: {},
      sqlite: {},
    }));
    const staleSettings = { remoteHosts: [staleEntry] };
    assert.deepEqual(remoteHostRoots(staleSettings, { homeDir: tmp }), []);
    assert.deepEqual(remoteCodexDirs(staleSettings, { homeDir: tmp }), []);
    assert.deepEqual(remoteHostDatabases(staleSettings, { homeDir: tmp }), []);
    assert.deepEqual(remoteGeminiDirs(staleSettings, { homeDir: tmp }), []);
    assert.deepEqual(remoteKimiCodeDirGroups(staleSettings, { homeDir: tmp }), []);
  }, { nested: true });
});

test("buildSshArgs measures ControlPath length in UTF-8 bytes for multibyte tmpDir", () => {
  if (process.platform === "win32") return;
  // 1. #1 Measure SSH ControlPath in UTF-8 bytes
  const utf8Tmp = `/tmp/${"中".repeat(11)}`;
  const fbBase = fs.mkdtempSync("/tmp/adfb-r3-");
  try {
    const mbArgs = buildSshArgs({ id: "mb1", host: "h1" }, "sh -s", {
      platform: "darwin",
      tmpDir: utf8Tmp,
      fallbackRoot: fbBase,
    });
    const ctrl = mbArgs.find((a) => a.startsWith("ControlPath=")) || "";
    assert.ok(ctrl.includes(fbBase), `multibyte tmpDir must fall back to short dir (got ${ctrl})`);
    assert.ok(Buffer.byteLength(ctrl.slice("ControlPath=".length), "utf8") + 38 <= 84);
  } finally {
    rmDirSafe(fbBase);
  }
});

test("syncRemoteHost persists rejected frames across scans and retries one due entry at a time", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // 2. #2 Persisted rejected continuation across scans, single-item due retry, and gapped append guard
    const validDb = createOpenCodeSqliteBuffer(tmp, { sid: "oc-r3-ok", cwd: "/srv/app", title: "Hermes R3" });
    const bombBytes = Buffer.alloc(2048, 0);
    const rejEntry = normalizeRemoteHostEntry({ id: "rej-box", host: "rej-box", agents: ["hermes", "dsh"], syncIntervalSec: 60 });
    const rejState = new Map();
    let rejBatch = 0;
    const scan1 = await syncRemoteHost(rejEntry, {
      homeDir: tmp,
      now: 1_000,
      maxBatches: 2,
      maxSqliteUnzipBytes: 256,
      stateMap: rejState,
      transport: async () => {
        rejBatch += 1;
        if (rejBatch === 1) {
          return {
            ok: true,
            code: 0,
            stderr: "",
            stdout: Buffer.concat([frameBinary("hermes", "state.db", "st-bad-1", bombBytes), Buffer.from("MORE\n")]),
          };
        }
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameBinary("hermes", "profiles/p1/state.db", "st-bad-2", bombBytes), Buffer.from("MORE\n")]),
        };
      },
    });
    assert.equal(scan1.status, "offline");
    assert.equal(scan1.nextRetryAt, 0);
    assert.equal(scan1.resumePending, true);

    const rejManifestPath = path.join(remoteHostCacheDir("rej-box", { homeDir: tmp }), ".sync-manifest.json");
    const mAfter1 = JSON.parse(fs.readFileSync(rejManifestPath, "utf8"));
    assert.equal(mAfter1.version, REMOTE_MANIFEST_VERSION);
    assert.equal(REMOTE_SSH_PROTOCOL_VERSION, 2);
    assert.equal(mAfter1.rejected.sqlite["hermes:state.db"].value, "st-bad-1");
    assert.equal(mAfter1.rejected.sqlite["hermes:profiles/p1/state.db"].value, "st-bad-2");
    assert.deepEqual(mAfter1.sqlite, {});

    let scan2Stdin = "";
    const scan2 = await syncRemoteHost(rejEntry, {
      homeDir: tmp,
      now: 2_000,
      maxBatches: 2,
      maxSqliteUnzipBytes: 256,
      stateMap: rejState,
      transport: async ({ stdin }) => {
        scan2Stdin = stdin;
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameFile("dsh", "sessions/ok.jsonl", 0, '{"type":"session","id":"d1"}\n'), Buffer.from("DONE\n")]),
        };
      },
    });
    assert.ok(scan2Stdin.includes("S\thermes\tstate.db\tst-bad-1"));
    assert.ok(scan2Stdin.includes("S\thermes\tprofiles/p1/state.db\tst-bad-2"));
    assert.equal(scan2.status, "partial");
    assert.equal(scan2.agentSyncAt.dsh, 2_000);
    assert.equal(scan2.agentSyncAt.hermes, undefined);

    let scan3Stdin = "";
    const scan3 = await syncRemoteHost(rejEntry, {
      homeDir: tmp,
      force: true,
      now: 2_000 + 6 * 60_000,
      maxSqliteUnzipBytes: 1024 * 1024,
      stateMap: rejState,
      transport: async ({ stdin }) => {
        scan3Stdin = stdin;
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameBinary("hermes", "profiles/p1/state.db", "st-bad-2", validDb), Buffer.from("DONE\n")]),
        };
      },
    });
    assert.equal(scan3Stdin.includes("S\thermes\tprofiles/p1/state.db\tst-bad-2"), false, "one due rejected entry is unmasked for retry");
    assert.equal(scan3Stdin.includes("S\thermes\tstate.db\tst-bad-1"), true, "second rejected entry remains masked");
    const mAfter3 = JSON.parse(fs.readFileSync(rejManifestPath, "utf8"));
    assert.equal(mAfter3.sqlite["hermes:profiles/p1/state.db"], "st-bad-2");
    assert.equal(mAfter3.rejected.sqlite["hermes:profiles/p1/state.db"], undefined);
    assert.equal(mAfter3.rejected.sqlite["hermes:state.db"].value, "st-bad-1");
    assert.equal(scan3.status, "partial");
  });
});

test("syncRemoteHost guards against gapped append while advancing rejected offset without resetting backoff", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // Gapped append guard: keep local mirror prefix untouched and advance rejected offset without resetting backoff
    const gapEntry = normalizeRemoteHostEntry({ id: "gap-box", host: "gap-box", agents: ["claude"] });
    const gapDir = remoteHostCacheDir("gap-box", { homeDir: tmp });
    const gapTarget = path.join(gapDir, "claude", "default", "gap.jsonl");
    fs.mkdirSync(path.dirname(gapTarget), { recursive: true });
    fs.writeFileSync(gapTarget, "abcd\n");
    fs.writeFileSync(path.join(gapDir, ".sync-manifest.json"), JSON.stringify({
      version: REMOTE_MANIFEST_VERSION,
      source: remoteHostSourceSignature(gapEntry),
      files: { "claude:default/gap.jsonl": 5 },
      stamps: {},
      sqlite: {},
      rejected: {
        files: {
          "claude:default/gap.jsonl": { value: 15, attempts: 1, nextRetryAt: 500_000, error: "write error" },
        },
      },
    }));
    const gapRes = await syncRemoteHost(gapEntry, {
      homeDir: tmp,
      force: true,
      now: 10_000,
      transport: async ({ stdin }) => {
        assert.ok(stdin.includes("J\tclaude\tdefault/gap.jsonl\t15"));
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameFile("claude", "default/gap.jsonl", 15, "TAIL\n"), Buffer.from("DONE\n")]),
        };
      },
    });
    assert.equal(gapRes.status, "offline");
    assert.equal(fs.readFileSync(gapTarget, "utf8"), "abcd\n", "must not overwrite 5B mirror with gapped offset-15 append");
    const gapManifest = JSON.parse(fs.readFileSync(path.join(gapDir, ".sync-manifest.json"), "utf8"));
    assert.equal(gapManifest.files["claude:default/gap.jsonl"], 5);
    assert.equal(gapManifest.rejected.files["claude:default/gap.jsonl"].value, 20);
    assert.equal(gapManifest.rejected.files["claude:default/gap.jsonl"].nextRetryAt, 500_000);
  });
});

test("syncRemoteHost resolves file vs directory mirror path collisions in both arrival orders and prunes directory stamps", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // 3. #3 File vs directory path collisions (both arrival orders) and readSyncManifest alias cleanup
    const colA = normalizeRemoteHostEntry({ id: "col-a", host: "col-a", agents: ["claude"] });
    const colARes = await syncRemoteHost(colA, {
      homeDir: tmp,
      platform: "win32",
      caseInsensitive: true,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "logs/a?.jsonl", 0, '{"seq":1}\n'),
          frameFile("claude", "logs/a_.jsonl/b.jsonl", 0, '{"seq":2}\n'),
          frameFile("claude", "logs/a_.jsonl/c.jsonl", 0, '{"seq":3}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    assert.equal(colARes.status, "ok");
    const colADir = remoteHostCacheDir("col-a", { homeDir: tmp });
    const { manifest: colAMan } = readSyncManifest(path.join(colADir, ".sync-manifest.json"), colADir, { platform: "win32", caseInsensitive: true });
    assert.equal(colAMan.localPaths["claude:logs/a?.jsonl"], "logs/a_.jsonl");
    assert.notEqual(colAMan.localPaths["claude:logs/a_.jsonl/b.jsonl"], "logs/a_.jsonl/b.jsonl");
    assert.equal(
      path.dirname(colAMan.localPaths["claude:logs/a_.jsonl/b.jsonl"]),
      path.dirname(colAMan.localPaths["claude:logs/a_.jsonl/c.jsonl"]),
      "siblings inside disambiguated dir share target directory",
    );

    const colB = normalizeRemoteHostEntry({ id: "col-b", host: "col-b", agents: ["claude"] });
    const colBRes = await syncRemoteHost(colB, {
      homeDir: tmp,
      platform: "win32",
      caseInsensitive: true,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "logs/a_.jsonl/b.jsonl", 0, '{"seq":1}\n'),
          frameFile("claude", "logs/a?.jsonl", 0, '{"seq":2}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    assert.equal(colBRes.status, "ok");
    const colBDir = remoteHostCacheDir("col-b", { homeDir: tmp });
    const { manifest: colBMan } = readSyncManifest(path.join(colBDir, ".sync-manifest.json"), colBDir, { platform: "win32", caseInsensitive: true });
    assert.ok(colBMan.localPaths["claude:logs/a?.jsonl"] && colBMan.localPaths["claude:logs/a?.jsonl"] !== "logs/a_.jsonl");

    const aliasDir = path.join(tmp, "alias-manifest");
    fs.mkdirSync(path.join(aliasDir, "claude", "dirTarget"), { recursive: true });
    const aliasManPath = path.join(aliasDir, ".sync-manifest.json");
    fs.writeFileSync(aliasManPath, JSON.stringify({
      version: REMOTE_MANIFEST_VERSION,
      source: "s",
      files: {},
      stamps: { "claude:dirTarget": "st-dir" },
      sqlite: {},
    }));
    const { manifest: aliasMan } = readSyncManifest(aliasManPath, aliasDir, { expectedSource: "s" });
    assert.equal(aliasMan.stamps["claude:dirTarget"], undefined, "saved stamp pointing at a directory is pruned");
  });
});

test("migrateLegacyRemoteHostIds migrates reserved and trailing-dot IDs and moves or purges cache dirs", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // 4. #4 Legacy host ID migration before normalizeRemoteHostEntry rejects them
    assert.equal(normalizeRemoteHostEntry({ id: "con.txt", host: "buildbox" }), null);
    const legConDir = path.join(remoteCacheRoot({ homeDir: tmp }), "con");
    fs.mkdirSync(path.join(legConDir, "claude"), { recursive: true });
    fs.writeFileSync(path.join(legConDir, "claude", "saved.jsonl"), '{"migrated":true}\n');
    const legBoxDir = path.join(remoteCacheRoot({ homeDir: tmp }), "box.");
    fs.mkdirSync(legBoxDir, { recursive: true });
    fs.mkdirSync(path.join(remoteCacheRoot({ homeDir: tmp }), "box"), { recursive: true });
    const legSettings = {
      remoteHosts: [
        { id: "con", host: "b1" },
        { id: "con.txt", host: "b2" },
        { id: "box.", host: "b3" },
        { id: "con_", host: "b4" },
        { id: "../bad", host: "b5" },
      ],
    };
    const mig = migrateLegacyRemoteHostIds(legSettings, { homeDir: tmp, platform: "darwin" });
    assert.equal(mig.changed, true);
    assert.equal(legSettings.remoteHosts[0].id, "con__2");
    assert.equal(legSettings.remoteHosts[1].id, "con_.txt");
    assert.equal(legSettings.remoteHosts[2].id, "box");
    assert.equal(legSettings.remoteHosts[3].id, "con_");
    assert.equal(legSettings.remoteHosts[4].id, "../bad");
    assert.equal(fs.existsSync(path.join(remoteCacheRoot({ homeDir: tmp }), "con__2", "claude", "saved.jsonl")), true);
    assert.equal(fs.existsSync(legBoxDir), false, "conflicting legacy dir purged cleanly");
  });
});

test("AgentUsage.scan source reset clears stale past day totals while preserving unrelated and imported days", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // 5. #5 Source reset clears stale past day total when replacement has no transcripts for that day
    const sw2Settings = deepMerge(DEFAULTS, {
      primaryAgents: ["claude"],
      remoteHosts: [{ id: "sw2-box", host: "src-a.example", agents: ["claude"], enabled: true }],
    });
    const pastTs = Date.now() - 3 * 86400_000;
    const pastKey = dayKey(pastTs, sw2Settings);
    const keepKey = dayKey(Date.now() - 5 * 86400_000, sw2Settings);
    const impKey = dayKey(Date.now() - 4 * 86400_000, sw2Settings);
    const sw2Usage = new AgentUsage({ settings: sw2Settings, cfg: sw2Settings });
    for (const k of [
      "readCodexTitles", "readCodexArchived", "readClaudeDesktop", "readClaudeSideChats",
      "applyClaudeDesktop", "readCursorMeta", "readGrokBotSessions", "readMuseSessions",
      "readKimiCodeSessions", "readDoubaoWorkSessions", "readGeminiCliSessions", "readChatCutSessions",
    ]) {
      sw2Usage[k] = async () => {};
    }
    sw2Usage.roots = () => remoteHostRoots(sw2Settings).map(([d, a]) => [d, a]);
    sw2Usage.desktopDatabases = () => [];
    const oldDayMsg = JSON.stringify({
      type: "assistant",
      sessionId: "33333333-3333-4333-8333-333333333333",
      cwd: "/srv/old",
      timestamp: new Date(pastTs).toISOString(),
      message: { id: "m-old", role: "assistant", model: "claude-sonnet-4-5", stop_reason: "end_turn", usage: { input_tokens: 50, output_tokens: 25 }, content: [{ type: "text", text: "Old Day!" }] },
    }) + "\n";
    const t1 = await sw2Usage.scan({
      remoteTransport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameFile("claude", "default/old.jsonl", 0, oldDayMsg), Buffer.from("DONE\n")]),
      }),
    });
    const sw2Store = new UsageStore(null, sw2Settings);
    sw2Store.days = {
      [keepKey]: { wall: 1000, sessions: 1, out: 10, tok: 10, cost: 0, msgs: 1, by: {}, segs: [] },
      [impKey]: { wall: 2000, sessions: 1, out: 20, tok: 20, cost: 0, msgs: 1, by: {}, segs: [], imported: "nautilus" },
    };
    sw2Store.imported = { nautilus: Date.now() };
    sw2Store.merge(t1, sw2Usage);
    assert.ok(sw2Store.days[pastKey], "initial scan populates pastKey");

    sw2Settings.remoteHosts[0].host = "src-b.example";
    const t2 = await sw2Usage.scan({
      remoteTransport: async () => ({ ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }),
    });
    assert.equal(t2.has(pastKey), true);
    assert.equal(sw2Usage.lastClearedDays.has(pastKey), true);
    sw2Store.merge(t2, sw2Usage);
    assert.equal(sw2Store.days[pastKey], undefined, "cleared past day removed when no contribution remains");
    assert.ok(sw2Store.days[keepKey], "unrelated past day remains preserved");
    assert.ok(sw2Store.days[impKey], "imported historical day remains preserved");
    sw2Store.merge(new Set([impKey]), sw2Usage, { pruneDays: new Set([impKey]) });
    assert.ok(sw2Store.days[impKey], "imported day.imported stays protected even when marked in pruneDays");
  });
});

test("readSyncManifest resets file cursors when downgrading from a newer manifest version", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // 6. #6 Manifest version downgrade safety
    const futureFile = path.join(tmp, "future-manifest.json");
    fs.writeFileSync(futureFile, JSON.stringify({
      version: REMOTE_MANIFEST_VERSION + 10,
      source: "sig",
      files: { "claude:default/a.jsonl": 10 },
      stamps: {},
      sqlite: {},
    }));
    const { manifest: downgraded } = readSyncManifest(futureFile, tmp, { expectedSource: "sig" });
    assert.deepEqual(downgraded.files, {});
  });
});

test("syncRemoteHosts marks host offline on manifest commit failure without blocking subsequent hosts", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // 7. #7 Failed manifest commit returns offline state and does not block subsequent hosts
    const failCommitSettings = {
      remoteHosts: [
        { id: "commit-fail", host: "cf.example", agents: ["claude"], enabled: true },
        { id: "commit-ok", host: "co.example", agents: ["claude"], enabled: true },
      ],
    };
    const commitStates = await syncRemoteHosts(failCommitSettings, {
      homeDir: tmp,
      concurrency: 1,
      writeManifest: (filePath, content) => {
        if (filePath.includes("commit-fail")) throw new Error("EACCES disk full");
        fs.writeFileSync(filePath, content, "utf8");
      },
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameFile("claude", "default/a.jsonl", 0, '{"a":1}\n'), Buffer.from("DONE\n")]),
      }),
    });
    assert.equal(commitStates.get("commit-fail")?.status, "offline");
    assert.match(commitStates.get("commit-fail")?.lastError || "", /manifest/i);
    assert.equal(commitStates.get("commit-ok")?.status, "ok");
  });
});

test("syncRemoteHosts prioritizes previously deferred hosts on next run without mutating prevState", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // 8. #8 Deferred hosts get priority in next syncRemoteHosts run without mutating prevState
    const schedSettings = {
      remoteHosts: [
        { id: "h1", host: "h1.example", agents: ["claude"], enabled: true, syncIntervalSec: 15 },
        { id: "h2", host: "h2.example", agents: ["claude"], enabled: true, syncIntervalSec: 15 },
        { id: "h3", host: "h3.example", agents: ["claude"], enabled: true, syncIntervalSec: 15 },
      ],
    };
    const schedState = new Map([
      ["h3", { id: "h3", host: "h3.example", label: "h3", source: remoteHostSourceSignature(normalizeRemoteHostEntry(schedSettings.remoteHosts[2])), status: "ok", lastSyncAt: 100 }],
    ]);
    const h3PrevRef = schedState.get("h3");
    let fakeClock = 1_000;
    const callOrder1 = [];
    await syncRemoteHosts(schedSettings, {
      homeDir: tmp,
      concurrency: 1,
      force: true,
      now: 20_000,
      stateMap: schedState,
      clock: () => fakeClock,
      deadlineAt: 5_500,
      transport: async ({ entry }) => {
        callOrder1.push(entry.id);
        fakeClock += 2_000;
        return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") };
      },
    });
    assert.deepEqual(callOrder1, ["h1", "h2"]);
    assert.equal(h3PrevRef.deferredAt, undefined, "prevState must not be mutated in place");
    assert.equal(schedState.get("h3")?.deferredAt, 20_000);

    fakeClock = 20_000;
    const callOrder2 = [];
    await syncRemoteHosts(schedSettings, {
      homeDir: tmp,
      concurrency: 1,
      force: true,
      now: 40_000,
      stateMap: schedState,
      clock: () => fakeClock,
      deadlineAt: 22_500,
      transport: async ({ entry }) => {
        callOrder2.push(entry.id);
        fakeClock += 2_000;
        return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") };
      },
    });
    assert.equal(callOrder2[0], "h3", "previously deferred host gets first slot on next scan");
    assert.equal(schedState.get("h3")?.deferredAt, undefined, "deferredAt clears after transport attempt");
  });
});

test("readDsh resets zstd state cleanly when a larger plain JSONL replaces a compressed file at the same path", async () => {
  await withTempAdHome("ad-ssh-r3-", async (tmp) => {
    // 9. #9 Plain JSONL replacing compressed DSH at same path (even when larger) resets zstd state cleanly
    const dshSwapDir = path.join(tmp, "dsh-swap");
    fs.mkdirSync(dshSwapDir, { recursive: true });
    const dshSwapPath = path.join(dshSwapDir, "swap.jsonl");
    const dshSettings = deepMerge(DEFAULTS, { primaryAgents: ["dsh"] });
    const dshDay1Ts = Date.now() - 2 * 86400_000;
    const dshDay2Ts = Date.now() - 86400_000;
    const dshDay1Key = dayKey(dshDay1Ts, dshSettings);
    const dshDay2Key = dayKey(dshDay2Ts, dshSettings);
    const dshOldZstd = zlib.zstdCompressSync(Buffer.from([
      JSON.stringify({ type: "session", id: "dsh-old", cwd: "/tmp/dsh-swap", createdAt: dshDay1Ts }),
      JSON.stringify({ type: "user/message", time: dshDay1Ts + 200, seq: 1, data: { source: { kind: "user" }, content: [{ type: "text", text: "Zstd Prompt" }] } }),
      JSON.stringify({ type: "assistant/message", time: dshDay1Ts + 300, seq: 2, data: { message: { source: { model: "deepseek-chat" }, content: [{ type: "text", text: "Zstd Reply" }] }, usage: { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0 } } }),
    ].join("\n") + "\n"));
    fs.writeFileSync(dshSwapPath, dshOldZstd);
    const dshUsage = new AgentUsage({ settings: dshSettings, cfg: dshSettings });
    await dshUsage.readDsh(dshSwapPath, fs.statSync(dshSwapPath), new Set());
    const swapFc = dshUsage.files.get(dshSwapPath);
    assert.equal(swapFc.zstd, true);
    assert.ok(swapFc.zOff > 0);
    assert.equal(swapFc.days.has(dshDay1Key), true);
    assert.equal(swapFc.msgs.size, 1);

    const plainLine1 = [
      JSON.stringify({ type: "session", id: "dsh-new", cwd: "/tmp/dsh-swap", createdAt: dshDay2Ts }),
      JSON.stringify({ type: "user/message", time: dshDay2Ts + 200, seq: 1, data: { source: { kind: "user" }, content: [{ type: "text", text: `Larger Plain Prompt ${"x".repeat(400)}` }] } }),
    ].join("\n") + "\n";
    assert.ok(Buffer.byteLength(plainLine1) > dshOldZstd.length);
    fs.writeFileSync(dshSwapPath, plainLine1);
    const swapTouched = new Set();
    await dshUsage.readDsh(dshSwapPath, fs.statSync(dshSwapPath), swapTouched);
    assert.equal(swapFc.zstd, false);
    assert.equal(swapFc.zOff, 0);
    assert.equal(swapFc.zHead, "");
    assert.equal(swapFc.zCarry, "");
    assert.equal(swapFc.days.has(dshDay1Key), false, "old compressed day state is cleared");
    assert.equal(swapFc.days.has(dshDay2Key), true, "new plain day state is ingested");
    assert.equal(swapTouched.has(dshDay1Key), true);
    assert.equal(swapFc.msgs.size, 0, "old zstd assistant usage dropped");

    const plainLine2 = JSON.stringify({
      type: "assistant/message",
      time: dshDay2Ts + 5000,
      seq: 2,
      data: {
        message: { source: { model: "deepseek-chat" }, content: [{ type: "text", text: "Appended Plain Reply" }] },
        usage: { inputTokens: 12, outputTokens: 8, cacheReadTokens: 0 },
      },
    }) + "\n";
    fs.appendFileSync(dshSwapPath, plainLine2);
    await dshUsage.readDsh(dshSwapPath, fs.statSync(dshSwapPath), new Set());
    assert.equal(swapFc.offset, Buffer.byteLength(plainLine1 + plainLine2));
    assert.equal(swapFc.msgs.size, 1, "incremental append parses only new assistant message");
  });
});

test("syncRemoteHost retains and backs off rejected SQLite retry on frame-limit error and clears on clean DONE", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // 1. #1 Explicit error on oversized SQLite/whole frames + retain rejected SQLite retry when oversized on retry
    const genScript = buildRemoteSyncScript({ agents: ["opencode", "hermes"] });
    assert.match(genScript, /SQLite compressed snapshot exceeded frame limit for %s:%s/);
    assert.match(genScript, /Mirror metadata exceeded frame limit for %s:%s/);

    const retryEntry = normalizeRemoteHostEntry({ id: "ret-db", host: "ret-db", agents: ["hermes"] });
    const retDir = remoteHostCacheDir("ret-db", { homeDir: tmp });
    fs.mkdirSync(path.join(retDir, "hermes"), { recursive: true });
    fs.writeFileSync(path.join(retDir, "hermes", "state.db"), "SQLite format 3\0old");
    fs.writeFileSync(path.join(retDir, ".sync-manifest.json"), JSON.stringify({
      version: REMOTE_MANIFEST_VERSION,
      source: remoteHostSourceSignature(retryEntry),
      files: {},
      stamps: {},
      sqlite: { "hermes:state.db": "old-st" },
      rejected: {
        sqlite: {
          "hermes:state.db": { value: "big-st", attempts: 1, nextRetryAt: 5_000, error: "unzip limit" },
        },
      },
    }));
    const retState = new Map();
    const retRes = await syncRemoteHost(retryEntry, {
      homeDir: tmp,
      force: true,
      now: 10_000,
      stateMap: retState,
      transport: async ({ stdin }) => {
        assert.equal(stdin.includes("S\thermes\tstate.db\tbig-st"), false, "due sqlite key is unmasked for retry");
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.from("E\tSQLite compressed snapshot exceeded frame limit for hermes:state.db\nDONE\n"),
        };
      },
    });
    assert.equal(retRes.status, "offline");
    const retMan = JSON.parse(fs.readFileSync(path.join(retDir, ".sync-manifest.json"), "utf8"));
    assert.equal(retMan.rejected.sqlite["hermes:state.db"].attempts, 2, "rejected sqlite entry retained & backed off");
    assert.ok(retMan.rejected.sqlite["hermes:state.db"].nextRetryAt > 10_000);

    // Clean DONE with no frame or error still clears stale rejected record
    const clearRes = await syncRemoteHost(retryEntry, {
      homeDir: tmp,
      force: true,
      now: retMan.rejected.sqlite["hermes:state.db"].nextRetryAt + 1000,
      stateMap: retState,
      transport: async () => ({ ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }),
    });
    assert.equal(clearRes.status, "ok");
    const clearedMan = JSON.parse(fs.readFileSync(path.join(retDir, ".sync-manifest.json"), "utf8"));
    assert.equal(clearedMan.rejected, undefined);
  });
});

test("syncRemoteHost disambiguates Unicode NFC/NFD aliases on darwin APFS while keeping them distinct on Linux", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // 2. #2 Unicode NFC/NFD aliases on case-sensitive APFS (darwin) vs distinct on Linux
    const apfsEntry = normalizeRemoteHostEntry({ id: "apfs-u", host: "apfs-u", agents: ["claude"] });
    const apfsRes = await syncRemoteHost(apfsEntry, {
      homeDir: tmp,
      platform: "darwin",
      caseInsensitive: false,
      unicodeNormalize: true,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "default/caf\u00e9.jsonl", 0, '{"n":"nfc"}\n'),
          frameFile("claude", "default/cafe\u0301.jsonl", 0, '{"n":"nfd"}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    assert.equal(apfsRes.status, "ok");
    const apfsDir = remoteHostCacheDir("apfs-u", { homeDir: tmp });
    const apfsMan = JSON.parse(fs.readFileSync(path.join(apfsDir, ".sync-manifest.json"), "utf8"));
    assert.notEqual(
      apfsMan.localPaths["claude:default/cafe\u0301.jsonl"],
      undefined,
      "NFD alias disambiguated against NFC on darwin even when caseInsensitive is false",
    );
    assert.notEqual(
      apfsMan.localPaths["claude:default/cafe\u0301.jsonl"],
      "default/cafe\u0301.jsonl",
    );

    const linuxEntry = normalizeRemoteHostEntry({ id: "linux-u", host: "linux-u", agents: ["claude"] });
    const linuxRes = await syncRemoteHost(linuxEntry, {
      homeDir: tmp,
      platform: "linux",
      caseInsensitive: false,
      unicodeNormalize: false,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameFile("claude", "default/caf\u00e9.jsonl", 0, '{"n":"nfc"}\n'),
          frameFile("claude", "default/cafe\u0301.jsonl", 0, '{"n":"nfd"}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    assert.equal(linuxRes.status, "ok");
    const linuxMan = JSON.parse(fs.readFileSync(path.join(remoteHostCacheDir("linux-u", { homeDir: tmp }), ".sync-manifest.json"), "utf8"));
    assert.equal(linuxMan.localPaths, undefined, "Linux keeps distinct NFC and NFD paths");

    const nfdCollisionDir = path.join(tmp, "nfd-col");
    fs.mkdirSync(path.join(nfdCollisionDir, "claude", "default"), { recursive: true });
    fs.writeFileSync(path.join(nfdCollisionDir, "claude", "default", "caf\u00e9.jsonl"), "12345");
    fs.writeFileSync(path.join(nfdCollisionDir, "claude", "default", "cafe\u0301.jsonl"), "12345");
    const nfdManPath = path.join(nfdCollisionDir, ".sync-manifest.json");
    fs.writeFileSync(nfdManPath, JSON.stringify({
      version: REMOTE_MANIFEST_VERSION,
      source: "u",
      files: { "claude:default/caf\u00e9.jsonl": 5, "claude:default/cafe\u0301.jsonl": 5 },
      stamps: {},
      sqlite: {},
    }));
    const { manifest: nfdVal } = readSyncManifest(nfdManPath, nfdCollisionDir, {
      platform: "darwin",
      caseInsensitive: false,
      unicodeNormalize: true,
    });
    assert.deepEqual(nfdVal.files, {}, "darwin manifest validation drops aliased NFC/NFD pair");
  });
});

test("migrateLegacyRemoteHostIds reserves inferred host IDs when migrating explicit legacy IDs", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // 3. #3 Reserve inferred IDs when migrating legacy explicit IDs
    const infSettings = {
      remoteHosts: [
        { id: "aux.lab", host: "b1" },
        { host: "aux_.lab" },
      ],
    };
    const infMig = migrateLegacyRemoteHostIds(infSettings, { homeDir: tmp });
    assert.equal(infMig.changed, true);
    assert.equal(infSettings.remoteHosts[0].id, "aux_.lab_2");
    assert.equal(listRemoteHosts(infSettings).length, 2);
  });
});

test("invalidateRemoteHostCache removes host-only titles while preserving titles backed by other sources", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // 4. #4 invalidateRemoteHostCache invalidates source-owned titles while preserving titles backed by other sources
    const titleUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
    const fcA = titleUsage.ensureFile(path.join(tmp, "remote-cache", "h-a", "claude", "a.jsonl"), "claude");
    fcA.remoteHost = "h-a";
    fcA.sid = "sid-sole";
    fcA.titles.set("sid-sole", "Sole Title");
    const fcB = titleUsage.ensureFile(path.join(tmp, "remote-cache", "h-a", "claude", "b.jsonl"), "claude");
    fcB.remoteHost = "h-a";
    fcB.sid = "sid-shared";
    fcB.titles.set("sid-shared", "Shared Title");
    const fcLocal = titleUsage.ensureFile(path.join(tmp, "local", "c.jsonl"), "claude");
    fcLocal.sid = "sid-shared";
    fcLocal.titles.set("sid-shared", "Shared Title");
    titleUsage.meta.set("sid-sole", { sid: "sid-sole", agent: "claude", remoteHost: "h-a", title: "Sole Title", clientTitle: true });
    titleUsage.meta.set("sid-shared", { sid: "sid-shared", agent: "claude", title: "Shared Title", clientTitle: true, customTitle: true });
    titleUsage.titles.set("sid-sole", "Sole Title");
    titleUsage.titles.set("sid-shared", "Shared Title");
    titleUsage.clientTitles.add("sid-sole").add("sid-shared");
    titleUsage.customTitles.add("sid-sole").add("sid-shared");

    titleUsage.invalidateRemoteHostCache("h-a");
    assert.equal(titleUsage.titles.has("sid-sole"), false);
    assert.equal(titleUsage.clientTitles.has("sid-sole"), false);
    assert.equal(titleUsage.customTitles.has("sid-sole"), false);
    assert.equal(titleUsage.titles.get("sid-shared"), "Shared Title");
    assert.equal(titleUsage.clientTitles.has("sid-shared"), true);
    assert.equal(titleUsage.customTitles.has("sid-shared"), true);
  });
});

test("loadUsageCache prunes legacy invalid remoteHost entries and records invalidated days", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // 5. #5 Usage cache loading prunes legacy invalid remoteHost entries across restart/toggle paths
    const legacyUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
    const legFc = legacyUsage.ensureFile(path.join(tmp, "remote-cache", "con", "claude", "a.jsonl"), "claude");
    legFc.remoteHost = "con";
    legFc.sid = "sid-legacy-con";
    legFc.days.set("2026_12_01", { sess: new Map(), prompts: 1 });
    legacyUsage.meta.set("sid-legacy-con", { sid: "sid-legacy-con", agent: "claude", remoteHost: "con", title: "Old CON", clientTitle: true, lastAt: 1000 });
    legacyUsage.titles.set("sid-legacy-con", "Old CON");
    legacyUsage.clientTitles.add("sid-legacy-con");
    legacyUsage.customTitles.add("sid-legacy-con");
    const keepFc = legacyUsage.ensureFile(path.join(tmp, "remote-cache", "con_", "claude", "b.jsonl"), "claude");
    keepFc.remoteHost = "con_";
    keepFc.sid = "sid-valid";
    legacyUsage.meta.set("sid-valid", { sid: "sid-valid", agent: "claude", remoteHost: "con_", title: "Keep Me", clientTitle: true, lastAt: 2000 });
    legacyUsage.titles.set("sid-valid", "Keep Me");
    legacyUsage.clientTitles.add("sid-valid");

    const ucPath = path.join(tmp, "usage-cache.json.gz");
    await saveUsageCache(legacyUsage, ucPath);
    const reloaded = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
    const loadedOk = await loadUsageCache(reloaded, ucPath);
    assert.equal(loadedOk, true);
    assert.equal(reloaded.dirty, true);
    assert.equal(reloaded.files.has(legFc.path), false);
    assert.equal(reloaded.meta.has("sid-legacy-con"), false);
    assert.equal(reloaded.titles.has("sid-legacy-con"), false);
    assert.equal(reloaded.clientTitles.has("sid-legacy-con"), false);
    assert.equal(reloaded.customTitles.has("sid-legacy-con"), false);
    assert.equal(reloaded._invalidatedDays.has("2026_12_01"), true);
    assert.equal(reloaded.files.has(keepFc.path), true);
    assert.equal(reloaded.meta.has("sid-valid"), true);
    assert.equal(reloaded.titles.get("sid-valid"), "Keep Me");
  });
});

test("scanNow drains pre-await and in-flight invalidated days during concurrent worker scan", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // 7. #7 Concurrent worker scan deletes only pre-captured pendingCleared days from _invalidatedDays
    const { scanNow, AgentUsage: BundledUsage } = await loadScanCoordinatorBundle();
    const scSettings = deepMerge(DEFAULTS, { primaryAgents: [], primaryAgentsInitialized: true });
    const scUsage = new BundledUsage({ cfg: scSettings, settings: scSettings });
    const scPreFc = scUsage.ensureFile(path.join(tmp, "pre.jsonl"), "claude");
    scPreFc.remoteHost = "h-pre";
    scPreFc.days.set("2026_12_02", { sess: new Map(), prompts: 1 });
    scUsage.invalidateRemoteHostCache("h-pre");
    const scDurFc = scUsage.ensureFile(path.join(tmp, "dur.jsonl"), "claude");
    scDurFc.remoteHost = "h-dur";
    scDurFc.days.set("2026_12_03", { sess: new Map(), prompts: 1 });

    const mergeCalls = [];
    const scPlugin = {
      app: { vault: { on: () => {} } },
      settings: scSettings,
      usage: scUsage,
      usageCacheFile: "",
      _enableScanWorker: true,
      scanWorker: {
        scan: async () => {
          scUsage.invalidateRemoteHostCache("h-dur");
          return {
            ok: true,
            touched: [],
            clearedDays: [],
            lastScan: Date.now(),
            errors: [],
            persistedInWorker: true,
            delta: {
              upsertedFiles: [],
              deletedFiles: [],
              upsertedMeta: [],
              deletedMeta: [],
            },
          };
        },
      },
      localStateDb: null,
      _timers: null,
      _unloaded: false,
      store: {
        cfg: scSettings,
        merge: (touched, _u, opts) => mergeCalls.push({ touched: new Set(touched), pruneDays: new Set(opts?.pruneDays || []) }),
        prune() {},
      },
      delegator: { resolveHandoffs() {}, retryBackgroundResults() {} },
      journalSync: { run: async () => {} },
      notice() {},
      agentEnabled: () => false,
      isLocalTrackingEnabled: () => true,
      syncJournalCutoff() {},
      refreshUI() {},
      updateExtState: async () => {},
      sync() {},
      saveUsageSoon() {},
      applyAutoLog: async () => {},
      applyStagedQueue: async () => {},
      applyScheduledDelegations: async () => {},
    };
    await scanNow(scPlugin, false);
    assert.equal(mergeCalls.length, 1);
    assert.equal(mergeCalls[0].pruneDays.has("2026_12_02"), true);
    assert.equal(mergeCalls[0].pruneDays.has("2026_12_03"), true, "in-flight invalidated day merged in same scan");
    assert.equal(scUsage._invalidatedDays.has("2026_12_02"), false, "pre-await invalidated day deleted after merge");
    assert.equal(scUsage._invalidatedDays.has("2026_12_03"), false, "in-flight invalidated day deleted after merge");
  });
});

test("readDsh replaces instead of doubling meta tokens when plain JSONL replaces compressed log with same sid", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-5 #2: reparsing DSH on compressed -> plain swap with SAME sid does not double meta token usage or calls
    const r5DshDir = path.join(tmp, "dsh-reparse");
    fs.mkdirSync(r5DshDir, { recursive: true });
    const r5DshPath = path.join(r5DshDir, "same-sid.jsonl");
    const r5DshSettings = deepMerge(DEFAULTS, { primaryAgents: ["dsh"] });
    const r5Ts = Date.now() - 2 * 86400_000;
    const mkSameSidDsh = (outTok, tag) => [
      JSON.stringify({ type: "session", id: "dsh-same-sid", cwd: "/tmp/dsh-same", createdAt: r5Ts }),
      JSON.stringify({ type: "user/message", time: r5Ts + 100, seq: 1, data: { source: { kind: "user" }, content: [{ type: "text", text: `Prompt ${tag}` }] } }),
      JSON.stringify({
        type: "assistant/message",
        time: r5Ts + 200,
        seq: 2,
        data: {
          message: { id: `msg-${tag}`, source: { model: "deepseek-chat" }, content: [{ type: "text", text: `Reply ${tag}` }] },
          usage: { inputTokens: 15, outputTokens: outTok, cacheReadTokens: 5 },
        },
      }),
    ].join("\n") + "\n";
    fs.writeFileSync(r5DshPath, zlib.zstdCompressSync(Buffer.from(mkSameSidDsh(7, "v1"))));
    const r5Usage = new AgentUsage({ settings: r5DshSettings, cfg: r5DshSettings });
    await r5Usage.readDsh(r5DshPath, fs.statSync(r5DshPath), new Set());
    assert.equal(r5Usage.meta.get("dsh-same-sid")?.out, 7);
    assert.equal(r5Usage.meta.get("dsh-same-sid")?.calls, 1);

    const largerPlainSameSid = mkSameSidDsh(11, `v2-${"y".repeat(300)}`);
    fs.writeFileSync(r5DshPath, largerPlainSameSid);
    await r5Usage.readDsh(r5DshPath, fs.statSync(r5DshPath), new Set());
    assert.equal(r5Usage.meta.get("dsh-same-sid")?.out, 11, "reparse must replace, not double, meta.out");
    assert.equal(r5Usage.meta.get("dsh-same-sid")?.calls, 1, "reparse must replace, not double, meta.calls");
  });
});

test("syncRemoteHost clears transient sessionSkip override when a rejected file recovers in a later batch", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-5 #3: recovered rejected file drops sessionSkip override in subsequent batches
    const recEntry = normalizeRemoteHostEntry({ id: "rec-skip", host: "rec-skip", agents: ["claude"] });
    const recDir = remoteHostCacheDir("rec-skip", { homeDir: tmp });
    let recBatch = 0;
    let recStdin3 = "";
    await syncRemoteHost(recEntry, {
      homeDir: tmp,
      maxBatches: 3,
      transport: async ({ stdin }) => {
        recBatch += 1;
        if (recBatch === 1) {
          fs.mkdirSync(path.join(recDir, "claude"), { recursive: true });
          fs.writeFileSync(path.join(recDir, "claude", "block"), "blocker-file");
          return {
            ok: true,
            code: 0,
            stderr: "",
            stdout: Buffer.concat([frameFile("claude", "block/log.jsonl", 0, "x".repeat(100)), Buffer.from("MORE\n")]),
          };
        }
        if (recBatch === 2) {
          fs.unlinkSync(path.join(recDir, "claude", "block"));
          return {
            ok: true,
            code: 0,
            stderr: "",
            stdout: Buffer.concat([frameFile("claude", "block/log.jsonl", 0, "y".repeat(40)), Buffer.from("MORE\n")]),
          };
        }
        recStdin3 = stdin;
        return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") };
      },
    });
    assert.equal(recBatch, 3);
    assert.ok(recStdin3.includes("J\tclaude\tblock/log.jsonl\t40\n"), "recovered file advertises new offset 40");
    assert.equal(recStdin3.includes("\t100\n"), false, "stale sessionSkip 100 was cleared on recovery");
    assert.equal(fs.readFileSync(path.join(recDir, "claude", "block", "log.jsonl"), "utf8"), "y".repeat(40));
    const recMan = JSON.parse(fs.readFileSync(path.join(recDir, ".sync-manifest.json"), "utf8"));
    assert.equal(recMan.files["claude:block/log.jsonl"], 40);
    assert.equal(recMan.rejected, undefined);
  });
});

test("syncRemoteHosts computes multi-batch SSH failure backoff from clock() failure timestamp", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-5 #4: multi-batch SSH failure starts backoff from clock() failure timestamp
    const boEntry = normalizeRemoteHostEntry({ id: "bo-clk", host: "bo-clk", agents: ["claude"] });
    let boClock = 1_000;
    let boCalls = 0;
    const boRes = await syncRemoteHosts({ remoteHosts: [boEntry] }, {
      homeDir: tmp,
      concurrency: 1,
      now: 100_000,
      clock: () => boClock,
      transport: async () => {
        boCalls += 1;
        if (boCalls === 1) {
          boClock += 14_000;
          return { ok: true, code: 0, stderr: "", stdout: Buffer.concat([frameFile("claude", "default/a.jsonl", 0, '{"a":1}\n'), Buffer.from("MORE\n")]) };
        }
        boClock += 20_000;
        return { ok: false, code: 255, stderr: "Connection reset", stdout: Buffer.alloc(0) };
      },
    });
    const boState = boRes.get("bo-clk");
    assert.equal(boState?.status, "offline");
    assert.equal(boState?.lastAttemptAt, 134_000);
    assert.equal(boState?.nextRetryAt, 164_000);
  });
});

test("isRemoteCacheSourceMatched allows missing/empty cache dirs and rejects non-empty or unsigned manifests", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-5 #6 & Round-6 #6: empty/missing dir keeps compatibility; non-empty dir without manifest or unsigned manifest mismatches
    const unsEntry = normalizeRemoteHostEntry({ id: "uns-src", host: "uns.example", agents: ["claude"] });
    const unsDir = remoteHostCacheDir("uns-src", { homeDir: tmp });
    assert.equal(isRemoteCacheSourceMatched(unsEntry, unsDir), true, "nonexistent dir keeps compatibility");
    fs.mkdirSync(unsDir, { recursive: true });
    assert.equal(isRemoteCacheSourceMatched(unsEntry, unsDir), true, "empty dir keeps compatibility");
    fs.mkdirSync(path.join(unsDir, "claude", "default"), { recursive: true });
    assert.equal(isRemoteCacheSourceMatched(unsEntry, unsDir), false, "non-empty dir missing manifest is rejected");
    fs.writeFileSync(path.join(unsDir, "claude", "default", "stale.jsonl"), '{"stale":1}\n');
    const unsManPath = path.join(unsDir, ".sync-manifest.json");
    fs.writeFileSync(unsManPath, JSON.stringify({ files: { "claude:default/stale.jsonl": 12 }, stamps: {}, sqlite: {} }));
    assert.equal(isRemoteCacheSourceMatched(unsEntry, unsDir), false, "unsigned manifest treated as mismatch");
    const unsRes = await syncRemoteHost(unsEntry, {
      homeDir: tmp,
      transport: async () => ({ ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }),
    });
    assert.equal(unsRes.status, "ok");
    assert.equal(fs.existsSync(path.join(unsDir, "claude", "default", "stale.jsonl")), false, "unsigned cache purged before sync");
  });
});

test("syncRemoteHosts discards stale SSH transport result after mid-flight host source change", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-5 #7: mid-flight source change discards stale SSH transport result and filters stale worker delta
    const midSettings = {
      remoteHosts: [{ id: "mid-src", host: "host-a.example", agents: ["claude"], enabled: true }],
    };
    const midDir = remoteHostCacheDir("mid-src", { homeDir: tmp });
    const midStates = new Map();
    await syncRemoteHosts(midSettings, {
      homeDir: tmp,
      concurrency: 1,
      stateMap: midStates,
      transport: async () => {
        midSettings.remoteHosts[0].host = "host-b.example";
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameFile("claude", "default/from-a.jsonl", 0, '{"a":1}\n'), Buffer.from("DONE\n")]),
        };
      },
    });
    assert.equal(fs.existsSync(path.join(midDir, "claude", "default", "from-a.jsonl")), false, "stale SSH frame discarded");
    assert.equal(midStates.has("mid-src"), false, "stale SSH status not committed");
  });
});

test("scanNow filters stale remote worker delta and re-syncs SQLite cache after mid-flight source change", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    const { scanNow, AgentUsage: BundledUsage } = await loadScanCoordinatorBundle();
    const wSettings = deepMerge(DEFAULTS, {
      primaryAgents: [],
      primaryAgentsInitialized: true,
      remoteHosts: [{ id: "mid-w", host: "worker-a.example", agents: ["claude"], enabled: true }],
    });
    const wUsage = new BundledUsage({ cfg: wSettings, settings: wSettings });
    const wMerge = [];
    const syncedCache = [];
    const wPlugin = {
      app: { vault: { on: () => {} } },
      settings: wSettings,
      usage: wUsage,
      usageCacheFile: "",
      _enableScanWorker: true,
      scanWorker: {
        scan: async () => {
          wSettings.remoteHosts[0].host = "worker-b.example";
          return {
            ok: true,
            touched: [],
            clearedDays: [],
            lastScan: Date.now(),
            errors: [],
            persistedInWorker: true,
            delta: {
              upsertedFiles: [{ p: path.join(tmp, "a.jsonl"), a: "claude", s: 10, o: 10, m: 1, d: [], tm: [], ms: [], rh: "mid-w" }],
              deletedFiles: [],
              upsertedMeta: [["sid-stale", { sid: "sid-stale", agent: "claude", remoteHost: "mid-w" }]],
              deletedMeta: [],
              remoteHostStatus: [["mid-w", { id: "mid-w", status: "ok" }]],
            },
          };
        },
      },
      localStateDb: {
        isOpen: () => true,
        dbPath: "",
        syncUsageCache: (_k, payload) => syncedCache.push(payload),
      },
      _timers: null,
      _unloaded: false,
      store: { cfg: wSettings, merge: (t) => wMerge.push(t), prune() {} },
      delegator: { resolveHandoffs() {}, retryBackgroundResults() {} },
      journalSync: { run: async () => {} },
      notice() {},
      agentEnabled: () => false,
      isLocalTrackingEnabled: () => true,
      syncJournalCutoff() {},
      refreshUI() {},
      updateExtState: async () => {},
      sync() {},
      saveUsageSoon() {},
      applyAutoLog: async () => {},
      applyStagedQueue: async () => {},
      applyScheduledDelegations: async () => {},
    };
    await scanNow(wPlugin, false);
    assert.equal(wUsage.files.size, 0, "stale remote worker file filtered out");
    assert.equal(wUsage.meta.has("sid-stale"), false, "stale remote worker meta filtered out");
    assert.equal(wUsage.remoteHostStatus.has("mid-w"), false, "stale remote worker status filtered out");
    assert.equal(syncedCache.length, 1, "local SQLite usage cache re-synced without stale worker data");
    assert.equal(syncedCache[0].upsertedFiles.length, 0);
    assert.equal(syncedCache[0].upsertedMeta.length, 0);
  });
});

test("readJsonl stops immediately when invalidateRemoteHostCache detaches file cache mid-read", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-6 #2: detached fc after invalidateRemoteHostCache stops readJsonl across setImmediate yield
    const detDir = path.join(tmp, "detached-read");
    fs.mkdirSync(detDir, { recursive: true });
    const detPath = path.join(detDir, "big.jsonl");
    const detLines = Array.from({ length: 505 }, (_, idx) => JSON.stringify({
      type: "assistant",
      sessionId: `det-sid-${idx}`,
      cwd: "/tmp/det",
      timestamp: new Date(Date.now() - 1000).toISOString(),
      message: { id: `m-${idx}`, role: "assistant", model: "claude-sonnet-4-5", stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 }, content: [{ type: "text", text: "det" }] },
    })).join("\n") + "\n";
    fs.writeFileSync(detPath, detLines);
    const detUsage = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
    const detFc = detUsage.ensureFile(detPath, "claude");
    detFc.remoteHost = "det-host";
    const origIngest = detUsage.ingestJsonl.bind(detUsage);
    let seenCount = 0;
    detUsage.ingestJsonl = (line, fc, touched) => {
      seenCount += 1;
      origIngest(line, fc, touched);
      if (seenCount === 1) detUsage.invalidateRemoteHostCache("det-host");
    };
    await detUsage.readJsonl(detPath, "claude", fs.statSync(detPath), new Set());
    assert.equal(seenCount, 1, "detached fc stops immediately without recreating metadata");
    assert.equal(detUsage.meta.has("det-sid-1"), false);
  });
});

test("loadUsageCache drops remote clientTitle/customTitle provenance flags for fallback-only surviving file", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-6 #4: surviving fallback-only title drops remote clientTitle/customTitle provenance flags
    const flSrc = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
    const flBad = flSrc.ensureFile(path.join(tmp, "remote-cache", "con", "claude", "f.jsonl"), "claude");
    flBad.remoteHost = "con";
    flBad.sid = "shared-title-sid";
    flBad.titles.set("shared-title-sid", "Remote Client Title");
    flSrc.meta.set("shared-title-sid", { sid: "shared-title-sid", agent: "claude", remoteHost: "con", title: "Remote Client Title", clientTitle: true, customTitle: true, lastAt: 1000 });
    const flKeep = flSrc.ensureFile(path.join(tmp, "local", "keep.jsonl"), "claude");
    flKeep.sid = "shared-title-sid";
    flSrc.meta.set("shared-title-sid", { sid: "shared-title-sid", agent: "claude", title: "Fallback Only", lastAt: 2000 });
    // Build raw cache payload containing BOTH legacy meta and surviving local file with fallback title
    const flCacheFile = path.join(tmp, "flag-cache.json.gz");
    fs.writeFileSync(flCacheFile, zlib.gzipSync(Buffer.from(JSON.stringify({
      v: USAGE_CACHE_VERSION,
      cutoff: 0,
      lastScan: 2000,
      files: [packFile(flBad), packFile(flKeep)],
      meta: [
        ["shared-title-sid", { sid: "shared-title-sid", agent: "claude", remoteHost: "con", title: "Remote Client Title", clientTitle: true, customTitle: true, lastAt: 1000 }],
      ],
      clientTitles: ["shared-title-sid"],
      customTitles: ["shared-title-sid"],
    }))));
    const flReloaded = new AgentUsage({ settings: DEFAULTS, cfg: DEFAULTS });
    await loadUsageCache(flReloaded, flCacheFile);
    assert.equal(flReloaded.clientTitles.has("shared-title-sid"), false, "fallback-only surviving file drops remote clientTitle flag");
    assert.equal(flReloaded.customTitles.has("shared-title-sid"), false, "fallback-only surviving file drops remote customTitle flag");
  });
});

test("syncRemoteHost reports local SQLite write failure separately from snapshot unpack errors", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-6 #5: local SQLite write failure reports write error separately from unpack error
    const wrEntry = normalizeRemoteHostEntry({ id: "wr-sql", host: "wr-sql", agents: ["opencode"] });
    const wrDir = remoteHostCacheDir("wr-sql", { homeDir: tmp });
    const wrDbBytes = Buffer.from("SQLite format 3\0wr-db");
    const wrRes = await syncRemoteHost(wrEntry, {
      homeDir: tmp,
      transport: async () => {
        fs.mkdirSync(wrDir, { recursive: true });
        fs.writeFileSync(path.join(wrDir, "opencode"), "regular-file-blocking-mkdir");
        return {
          ok: true,
          code: 0,
          stderr: "",
          stdout: Buffer.concat([frameBinary("opencode", "opencode.db", "wr-st", wrDbBytes), Buffer.from("DONE\n")]),
        };
      },
    });
    assert.equal(wrRes.status, "offline");
    assert.match(wrRes.lastError, /Failed to write SQLite snapshot for opencode:opencode\.db/);
  });
});

test("syncRemoteHost keeps colliding Gemini project .project_root and chats under one disambiguated directory", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-6 #8: case-colliding directory prefix keeps .project_root and chats/ files together on case-insensitive destination
    const gemCol = normalizeRemoteHostEntry({ id: "gem-col", host: "gem-col", agents: ["gemini"] });
    const gemRes = await syncRemoteHost(gemCol, {
      homeDir: tmp,
      platform: "darwin",
      caseInsensitive: true,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([
          frameWhole("gemini", "tmp/Alpha/.project_root", "st-1", "/srv/Alpha"),
          frameFile("gemini", "tmp/Alpha/chats/session-1.jsonl", 0, '{"p":"Alpha"}\n'),
          frameWhole("gemini", "tmp/alpha/.project_root", "st-2", "/srv/alpha"),
          frameFile("gemini", "tmp/alpha/chats/session-2.jsonl", 0, '{"p":"alpha"}\n'),
          Buffer.from("DONE\n"),
        ]),
      }),
    });
    assert.equal(gemRes.status, "ok");
    const gemMan = JSON.parse(fs.readFileSync(path.join(remoteHostCacheDir("gem-col", { homeDir: tmp }), ".sync-manifest.json"), "utf8"));
    const alphaRootRel = gemMan.localPaths["gemini:tmp/alpha/.project_root"];
    const alphaChatRel = gemMan.localPaths["gemini:tmp/alpha/chats/session-2.jsonl"];
    assert.ok(alphaRootRel && alphaRootRel !== "tmp/alpha/.project_root", "colliding project directory renamed");
    assert.ok(alphaChatRel && path.dirname(path.dirname(alphaChatRel)) === path.dirname(alphaRootRel), "colliding project chats live under same disambiguated dir as .project_root");
  });
});

test("syncRemoteHosts skips stale queued host before purging new-source mirror cache", async () => {
  await withTempAdHome("ad-ssh-r4-", async (tmp) => {
    // Round-6 #9: stale queued host skipped BEFORE syncRemoteHost purges new-source mirror
    const qSettings = {
      remoteHosts: [
        { id: "q1", host: "q1.example", agents: ["claude"], enabled: true },
        { id: "q2", host: "q2-old.example", agents: ["claude"], enabled: true },
      ],
    };
    const q2Dir = remoteHostCacheDir("q2", { homeDir: tmp });
    fs.mkdirSync(path.join(q2Dir, "claude", "default"), { recursive: true });
    fs.writeFileSync(path.join(q2Dir, "claude", "default", "new-vault.jsonl"), '{"new":true}\n');
    fs.writeFileSync(path.join(q2Dir, ".sync-manifest.json"), JSON.stringify({
      version: REMOTE_MANIFEST_VERSION,
      source: remoteHostSourceSignature({ host: "q2-new.example" }),
      files: { "claude:default/new-vault.jsonl": 13 },
      stamps: {},
      sqlite: {},
    }));
    const qTransportHosts = [];
    await syncRemoteHosts(qSettings, {
      homeDir: tmp,
      concurrency: 1,
      transport: async ({ entry }) => {
        qTransportHosts.push(entry.id);
        if (entry.id === "q1") qSettings.remoteHosts[1].host = "q2-new.example";
        return { ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") };
      },
    });
    assert.deepEqual(qTransportHosts, ["q1"], "stale queued q2 skipped before sync");
    assert.equal(fs.existsSync(path.join(q2Dir, "claude", "default", "new-vault.jsonl")), true, "new-source mirror untouched when queued host skipped");
  });
});

test("AgentUsage and scanNow keep in-flight invalidated days pending across await errors and early unload", async () => {
  await withTempAdHome("ad-ssh-r7-", async (tmp) => {
    // 1. #1 In-flight invalidations stay visible via hasPendingInvalidatedDays during async scan and unload
    const { scanNow, AgentUsage: BundledUsage } = await loadScanCoordinatorBundle();
    const r7Settings = deepMerge(DEFAULTS, {
      primaryAgents: [],
      primaryAgentsInitialized: true,
      remoteHosts: [{ id: "r7-inflight", host: "r7.example", agents: ["claude"], enabled: true }],
    });
    const infUsage = new BundledUsage({ cfg: r7Settings, settings: r7Settings });
    const infFc = infUsage.ensureFile(path.join(tmp, "inf.jsonl"), "claude");
    infFc.remoteHost = "r7-inflight";
    infFc.days.set("2026_12_01", { sess: new Map(), prompts: 1 });
    infUsage.invalidateRemoteHostCache("r7-inflight");
    assert.equal(infUsage.hasPendingInvalidatedDays(), true);

    let pendingDuringAwait = false;
    const origReadDb = infUsage.readDesktopDatabases.bind(infUsage);
    infUsage.readDesktopDatabases = async () => {
      pendingDuringAwait = infUsage.hasPendingInvalidatedDays() && infUsage._invalidatedDays.size === 0;
      throw new Error("read abort");
    };
    await assert.rejects(async () => {
      await infUsage.scan({ onlyAgent: "claude", strictSince: true, skipRemoteSync: true });
    }, /read abort/);
    infUsage.readDesktopDatabases = origReadDb;
    assert.equal(pendingDuringAwait, true, "hasPendingInvalidatedDays remains true while scan awaits reads");
    assert.equal(infUsage._invalidatedDays.has("2026_12_01"), true, "failed scan restores drained day to _invalidatedDays");

    await infUsage.scan({ skipRemoteSync: true, onlyAgent: "claude", strictSince: true });
    assert.equal(infUsage.hasPendingInvalidatedDays(), false, "completed standalone scan clears _inFlightInvalidatedDays");

    // Coordinator unload before store.merge restores deferred in-flight invalidated days
    const unlUsage = new BundledUsage({ cfg: r7Settings, settings: r7Settings });
    const unlFc = unlUsage.ensureFile(path.join(tmp, "unl.jsonl"), "claude");
    unlFc.remoteHost = "r7-inflight";
    unlFc.days.set("2026_12_02", { sess: new Map(), prompts: 1 });
    unlUsage.invalidateRemoteHostCache("r7-inflight");
    let unlPendingMidScan = false;
    const unlPlugin = {
      app: { vault: { on: () => {} } },
      settings: r7Settings,
      usage: unlUsage,
      usageCacheFile: "",
      _unloaded: false,
      store: { cfg: r7Settings, merge() {}, prune() {} },
      delegator: { resolveHandoffs() {}, retryBackgroundResults() {} },
      journalSync: { run: async () => {} },
      notice() {},
      agentEnabled: () => false,
      isLocalTrackingEnabled: () => true,
      syncJournalCutoff() {},
      refreshUI() {},
      updateExtState: async () => {},
      sync() {},
      saveUsageSoon() {},
      applyAutoLog: async () => {},
      applyStagedQueue: async () => {},
      applyScheduledDelegations: async () => {},
    };
    const origScan = unlUsage.scan.bind(unlUsage);
    unlUsage.scan = async (opts) => {
      unlPlugin._unloaded = true;
      const res = await origScan({ ...opts, skipRemoteSync: true });
      unlPendingMidScan = unlUsage.hasPendingInvalidatedDays();
      return res;
    };
    await scanNow(unlPlugin, false);
    assert.equal(unlPendingMidScan, true, "deferred scan preserves in-flight marker until merge");
    assert.equal(unlUsage._invalidatedDays.has("2026_12_02"), true, "early unload restores deferred day to _invalidatedDays");
  }, { setHome: true });
});

test("scanNow forced scan prunes past days only for remote hosts whose source resets", async () => {
  await withTempAdHome("ad-ssh-r7-", async (tmp) => {
    // 2. #2 Forced scan retains affected day keys ONLY for hosts whose source resets
    const { scanNow, AgentUsage: BundledUsage, UsageStore: BundledStore } = await loadScanCoordinatorBundle();
    const pastTsReset = Date.now() - 3 * 86400_000;
    const pastTsKeep = Date.now() - 4 * 86400_000;
    const fsSettings = deepMerge(DEFAULTS, {
      primaryAgents: [],
      primaryAgentsInitialized: true,
      remoteHosts: [{ id: "h-keep", host: "keep.example", agents: ["claude"], enabled: true }],
    });
    const retDayA = dayKey(pastTsReset, fsSettings);
    const retDayB = dayKey(pastTsKeep, fsSettings);
    const fsUsage = new BundledUsage({ cfg: fsSettings, settings: fsSettings });
    const resetFc = fsUsage.ensureFile(path.join(tmp, "remote-cache", "h-reset", "claude", "a.jsonl"), "claude");
    resetFc.remoteHost = "h-reset";
    resetFc.days.set(retDayA, { sess: new Map(), prompts: 2 });
    const keepDayFc = fsUsage.ensureFile(path.join(tmp, "remote-cache", "h-keep", "claude", "b.jsonl"), "claude");
    keepDayFc.remoteHost = "h-keep";
    keepDayFc.days.set(retDayB, { sess: new Map(), prompts: 3 });

    // Trigger unsigned non-empty cache reset on h-reset, keep h-keep clean
    fsSettings.remoteHosts = [
      { id: "h-reset", host: "new-src.example", agents: ["claude"], enabled: true },
      { id: "h-keep", host: "keep.example", agents: ["claude"], enabled: true },
    ];
    const hResetDir = remoteHostCacheDir("h-reset");
    fs.mkdirSync(path.join(hResetDir, "claude", "default"), { recursive: true });
    fs.writeFileSync(path.join(hResetDir, "claude", "default", "stale.jsonl"), '{"stale":1}\n');
    const hKeepDir = remoteHostCacheDir("h-keep");
    fs.mkdirSync(hKeepDir, { recursive: true });
    fs.writeFileSync(path.join(hKeepDir, ".sync-manifest.json"), JSON.stringify({
      version: REMOTE_MANIFEST_VERSION,
      source: remoteHostSourceSignature(fsSettings.remoteHosts[1]),
      files: {},
      stamps: {},
      sqlite: {},
    }));
    const retStore = new BundledStore(null, fsSettings);
    retStore.days[retDayA] = { calls: 2, out: 100 };
    retStore.days[retDayB] = { calls: 3, out: 150 };
    const origFsScan = fsUsage.scan.bind(fsUsage);
    fsUsage.scan = (opts) => origFsScan({
      ...opts,
      remoteTransport: async () => ({ ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }),
    });
    await scanNow({
      app: { vault: { on: () => {} } },
      settings: fsSettings,
      usage: fsUsage,
      usageCacheFile: path.join(tmp, "ret-usage-cache.json.gz"),
      store: retStore,
      delegator: { resolveHandoffs() {}, retryBackgroundResults() {} },
      journalSync: { run: async () => {} },
      notice() {},
      agentEnabled: () => false,
      isLocalTrackingEnabled: () => true,
      syncJournalCutoff() {},
      refreshUI() {},
      updateExtState: async () => {},
      sync() {},
      saveUsageSoon() {},
      applyAutoLog: async () => {},
      applyStagedQueue: async () => {},
      applyScheduledDelegations: async () => {},
    }, true);
    assert.equal(retStore.days[retDayA], undefined, "forced scan prunes past day owned only by reset host");
    assert.deepEqual(retStore.days[retDayB], { calls: 3, out: 150 }, "forced scan keeps past day for non-reset host");
  }, { setHome: true });
});

test("migrateLegacyRemoteHostIds migrates legacy host-fallback IDs while leaving traversal IDs untouched", async () => {
  await withTempAdHome("ad-ssh-r7-", async (tmp) => {
    // 3. #3 Migrate saved IDs that previously fell back to suggestRemoteHostId(host)
    assert.equal(normalizeRemoteHostEntry({ id: "build host", host: "gpu" }), null, "new entries stay strict");
    const fbSettings = {
      remoteHosts: [
        { id: "build host", host: "gpu" },
        { id: "second host", host: "gpu" },
        { id: "../bad", host: "b5" },
      ],
    };
    const fbMig = migrateLegacyRemoteHostIds(fbSettings, { homeDir: tmp });
    assert.equal(fbMig.changed, true);
    assert.equal(fbSettings.remoteHosts[0].id, "gpu");
    assert.equal(fbSettings.remoteHosts[1].id, "gpu_2");
    assert.equal(fbSettings.remoteHosts[2].id, "../bad", "traversal ID stays unmigrated");
    assert.equal(listRemoteHosts(fbSettings).map((h) => h.id).join(","), "gpu,gpu_2");
  }, { setHome: true });
});

test("resolveMirrorRelPath shortens colliding 512-char filenames while preserving extension", () => {
  // 4. #4 Leave room for hash suffix + extension when 512-char paths collide in case
  const dirPart = "d".repeat(20);
  const stemLen = 512 - dirPart.length - 1 - ".jsonl".length;
  const longPathA = `${dirPart}/${"a".repeat(stemLen)}.jsonl`;
  const longPathB = `${dirPart}/${"A".repeat(stemLen)}.jsonl`;
  assert.equal(longPathA.length, 512);
  assert.equal(longPathB.length, 512);
  const longManifest = { files: {}, stamps: {}, sqlite: {}, localPaths: {} };
  const longTargets = buildUsedTargetMap(longManifest, "win32", true, false);
  const resLongA = resolveMirrorRelPath(longManifest, longTargets, "claude", longPathA, "win32", true, false);
  const resLongB = resolveMirrorRelPath(longManifest, longTargets, "claude", longPathB, "win32", true, false);
  assert.equal(resLongA, longPathA);
  assert.ok(resLongB && resLongB !== resLongA && resLongB.toLowerCase() !== resLongA.toLowerCase(), "colliding 512-char paths disambiguated");
  assert.ok(resLongB.length <= 512 && isSafeRelPath(resLongB), `shortened collision stays <= 512 (${resLongB.length})`);
  assert.ok(resLongB.endsWith(".jsonl"), "extension preserved on shortened filename");
});

test("syncRemoteHost onlyAgent sync preserves failedAgents outside requested scope until recovered", async () => {
  await withTempAdHome("ad-ssh-r7-", async (tmp) => {
    // 5. #5 onlyAgent sync preserves failures for enabled agents outside requested scope
    const scopeEntry = normalizeRemoteHostEntry({ id: "scope-host", host: "scope.example", agents: ["claude", "codex"] });
    const scopeState = new Map();
    await syncRemoteHost(scopeEntry, {
      homeDir: tmp,
      force: true,
      onlyAgent: "codex",
      now: 10_000,
      stateMap: scopeState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.from("E\tSQLite read-only snapshot failed for codex:db\nDONE\n"),
      }),
    });
    assert.equal(scopeState.get("scope-host")?.status, "offline");
    const claudeOnlyState = await syncRemoteHost(scopeEntry, {
      homeDir: tmp,
      force: true,
      onlyAgent: "claude",
      now: 20_000,
      stateMap: scopeState,
      transport: async () => ({
        ok: true,
        code: 0,
        stderr: "",
        stdout: Buffer.concat([frameFile("claude", "default/ok.jsonl", 0, '{"ok":1}\n'), Buffer.from("DONE\n")]),
      }),
    });
    assert.equal(claudeOnlyState.status, "partial", "claude-only success does not overwrite codex failure");
    assert.deepEqual(claudeOnlyState.failedAgents, ["codex"]);
    assert.match(claudeOnlyState.lastError, /codex:db/);
    const codexRecovered = await syncRemoteHost(scopeEntry, {
      homeDir: tmp,
      force: true,
      onlyAgent: "codex",
      now: 30_000,
      stateMap: scopeState,
      transport: async () => ({ ok: true, code: 0, stderr: "", stdout: Buffer.from("DONE\n") }),
    });
    assert.equal(codexRecovered.status, "ok");
    assert.equal(codexRecovered.failedAgents, undefined);
  }, { setHome: true });
});

test("readSyncManifest and syncRemoteHost refuse unreadable cache directory without treating it as empty", async () => {
  await withTempAdHome("ad-ssh-r7-", async (tmp) => {
    if (process.platform === "win32" || typeof process.getuid !== "function" || process.getuid() === 0) return;
    // 6. #6 Unreadable cache dir (chmod 0111, missing manifest) is not treated as empty
    const eaccEntry = normalizeRemoteHostEntry({ id: "eacces-box", host: "eacces.example", agents: ["claude"] });
    const eaccDir = remoteHostCacheDir("eacces-box", { homeDir: tmp });
    fs.mkdirSync(eaccDir, { recursive: true });
    fs.chmodSync(eaccDir, 0o111);
    try {
      assert.equal(isRemoteCacheSourceMatched(eaccEntry, eaccDir), false, "unreadable dir rejected by cache source check");
      const manCheck = readSyncManifest(path.join(eaccDir, ".sync-manifest.json"), eaccDir, { expectedSource: remoteHostSourceSignature(eaccEntry) });
      assert.equal(manCheck.sourceChanged, false);
      assert.match(manCheck.verifyError, /EACCES|Cannot verify/);
      let ranEaccTransport = false;
      const eaccRes = await syncRemoteHost(eaccEntry, {
        homeDir: tmp,
        transport: async () => { ranEaccTransport = true; return { ok: true, code: 0, stdout: Buffer.from("DONE\n"), stderr: "" }; },
      });
      assert.equal(ranEaccTransport, false, "unverified dir withholds remote transport");
      assert.equal(eaccRes.status, "offline");
      assert.match(eaccRes.lastError, /EACCES|Cannot verify/);
    } finally {
      fs.chmodSync(eaccDir, 0o700);
    }
  }, { setHome: true });
});

test("buildRemoteSyncScript accounts for exact frame header, delimiter, and marker bytes within maxBatchBytes", {
  skip: process.platform === "win32" && "requires local /bin/sh to simulate a Unix remote",
}, async () => {
  await withTempAdHome("ad-ssh-r7-", async (tmp) => {
    // 7. #7 Exact frame header + delimiter + 5-byte marker accounting prevents second frame overflowing maxBatchBytes
    const exactHome = path.join(tmp, "exact-home");
    const longSubDir = `${"x".repeat(130)}/${"y".repeat(130)}`;
    const exactClaudeDir = path.join(exactHome, ".claude", "projects", longSubDir);
    fs.mkdirSync(exactClaudeDir, { recursive: true });
    fs.writeFileSync(path.join(exactClaudeDir, "f1.jsonl"), '{"n":1}\n');
    fs.writeFileSync(path.join(exactClaudeDir, "f2.jsonl"), '{"n":2}\n');
    const rel1 = `default/${longSubDir}/f1.jsonl`;
    const frame1Bytes = Buffer.byteLength(`F\tclaude\t${rel1}\t0\t8\n`, "utf8") + 8 + 1;
    // Tight limit: frame1 + marker fits, frame1 + frame2 + marker fits old +256 estimate only if frame1+256+frame2+256 <= budget;
    // pick budget = 2 * (8 + 256) + 5 + 10 = 543, while true 2 frames + marker = 2 * frame1Bytes + 5 (> 580)!
    const exactEntry = normalizeRemoteHostEntry({ id: "exact-b", host: "exact-b", agents: ["claude"] });
    const batchSizes = [];
    const exactRes = await syncRemoteHost(exactEntry, {
      homeDir: tmp,
      force: true,
      maxBatchBytes: frame1Bytes + 8 + 256 + 10,
      transport: async ({ args, stdin }) => {
        const stdout = execFileSync("/bin/sh", ["-c", args[args.length - 1]], {
          env: { ...process.env, HOME: exactHome },
          input: stdin || "",
        });
        batchSizes.push(stdout.length);
        return { ok: true, code: 0, stdout, stderr: "" };
      },
    });
    assert.equal(exactRes.status, "ok");
    assert.equal(exactRes.updatedFiles, 2);
    assert.ok(batchSizes.length >= 2, `long-header frames split cleanly (${batchSizes.join(",")})`);
    for (const sz of batchSizes) assert.ok(sz <= frame1Bytes + 8 + 256 + 10, `batch stdout ${sz} stayed within tight budget`);
  }, { setHome: true });
});

test("scanNow forces immediate SQLite cache reset after mid-flight source change even inside throttle window", async () => {
  await withTempAdHome("ad-ssh-r7-", async (tmp) => {
    const { scanNow, AgentUsage: BundledUsage } = await loadScanCoordinatorBundle();
    // 9. #9 Mid-flight source change forces immediate full SQLite cache reset even inside save throttle window
    const sqSettings = deepMerge(DEFAULTS, {
      primaryAgents: [],
      primaryAgentsInitialized: true,
      remoteHosts: [{ id: "sq-mid", host: "sq-a.example", agents: ["claude"], enabled: true }],
    });
    const sqUsage = new BundledUsage({ cfg: sqSettings, settings: sqSettings });
    sqUsage.savedAt = Date.now();
    sqUsage._sqliteCacheKey = usageCacheKey(sqUsage);
    const sqSyncs = [];
    await scanNow({
      app: { vault: { on: () => {} } },
      settings: sqSettings,
      usage: sqUsage,
      usageCacheFile: "",
      _enableScanWorker: true,
      scanWorker: {
        scan: async () => {
          sqSettings.remoteHosts[0].host = "sq-b.example";
          return {
            ok: true,
            touched: [],
            clearedDays: [],
            lastScan: Date.now(),
            errors: [],
            persistedInWorker: true,
            delta: { upsertedFiles: [], deletedFiles: [], upsertedMeta: [], deletedMeta: [], remoteHostStatus: [] },
          };
        },
      },
      localStateDb: { isOpen: () => true, dbPath: "", syncUsageCache: (_k, payload) => sqSyncs.push(payload) },
      store: { cfg: sqSettings, merge() {}, prune() {} },
      delegator: { resolveHandoffs() {}, retryBackgroundResults() {} },
      journalSync: { run: async () => {} },
      notice() {},
      agentEnabled: () => false,
      isLocalTrackingEnabled: () => true,
      syncJournalCutoff() {},
      refreshUI() {},
      updateExtState: async () => {},
      sync() {},
      saveUsageSoon() {},
      applyAutoLog: async () => {},
      applyStagedQueue: async () => {},
      applyScheduledDelegations: async () => {},
    }, false);
    assert.equal(sqSyncs.length, 1, "throttle bypassed for forced SQLite cache reset after mid-flight replacement");
    assert.equal(sqSyncs[0].reset, true, "forced save resets SQLite rows written by worker for replaced host");
  }, { setHome: true });
});

test("mergeRetainedRemoteDays handles prototype-colliding host IDs via null-prototype object", () => {
  // Incremental CodeRabbit minor #1: mergeRetainedRemoteDays handles prototype-colliding host IDs like "constructor"
  const protoMerged = mergeRetainedRemoteDays({ constructor: ["2026_12_01"] }, { constructor: ["2026_12_02"], toString: ["2026_12_03"] });
  assert.equal(Object.getPrototypeOf(protoMerged), null);
  assert.deepEqual(protoMerged.constructor, ["2026_12_01", "2026_12_02"]);
  assert.deepEqual(protoMerged.toString, ["2026_12_03"]);
});

test("resolveMirrorRelPath returns empty string instead of dropping extension when disambiguation exceeds 512 chars", () => {
  // Incremental CodeRabbit minor #2: return unresolved collision instead of dropping .jsonl when tag + ext exceed remaining budget
  const tightDir = `${"d".repeat(248)}/${"e".repeat(248)}`;
  const tightMan = { files: {}, stamps: {}, sqlite: {}, localPaths: {} };
  const tightTargets = buildUsedTargetMap(tightMan, "win32", true, false);
  assert.equal(resolveMirrorRelPath(tightMan, tightTargets, "claude", `${tightDir}/foo.jsonl`, "win32", true, false), `${tightDir}/foo.jsonl`);
  assert.equal(resolveMirrorRelPath(tightMan, tightTargets, "claude", `${tightDir}/Foo.jsonl`, "win32", true, false), "");
});
