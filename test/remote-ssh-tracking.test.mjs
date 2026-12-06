import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import { execFileSync } from "node:child_process";

import {
  buildRemoteSyncScript,
  buildSshArgs,
  collectHostChoices,
  defaultSshTransport,
  formatHostProjectLabel,
  listRemoteHosts,
  matchesHostFilter,
  normalizeRemoteHostEntry,
  normalizeRemoteHostId,
  packRemoteShellStdin,
  parseRemoteSyncStream,
  parseSshConfigHosts,
  purgeRemoteHostCache,
  remoteCacheRoot,
  remoteCodexDirs,
  remoteHostCacheDir,
  remoteHostDatabases,
  remoteHostLabel,
  remoteHostRoots,
  resolveRemoteHostForPath,
  resolveSshBinary,
  suggestRemoteHostId,
  syncRemoteHost,
  testRemoteHostConnection,
  validateSshHost,
} from "../src/remote-ssh-sync.js";
import { DEFAULTS, dayKey, deepMerge } from "../src/constants.js";
import { AgentUsage } from "../src/readers.js";
import { packFile, unpackFile, USAGE_CACHE_VERSION } from "../src/usage-cache.js";
import { readConversation } from "../src/conversation.js";
import { canOpenClient } from "../src/workflow.js";
import { aggregateDashboard, formatDashboardSummaryMarkdown } from "../src/analytics.js";
import { buildProjectGroups } from "../src/session-groups.js";
import { resolveSqliteBinary } from "../src/sqlite.js";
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

  const args = buildSshArgs(entry, "sh -c 'echo hi'", {
    platform: "darwin",
    tmpDir: "/var/folders/4g/zvs8chb548db6k14ws82hv5m0000gn/T",
  });
  assert.ok(args.includes("BatchMode=yes"));
  const ctrlArg = args.find((a) => a.startsWith("ControlPath=")) || "";
  assert.ok(ctrlArg.length > "ControlPath=".length && ctrlArg.slice("ControlPath=".length).length <= 84);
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

  const launcherMod = await loadPluginBundle('export * from "./src/session-launcher.js";');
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

  const viewMod = await loadPluginBundle('export * from "./src/view.js";');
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

  const mbMod = await loadPluginBundle('export * from "./src/menubar-state.js";');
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

test("src/settings/remote-hosts.js validates modal edits, probe diagnostics, Windows SSH hints, and deletes cache + status", async () => {
  const { createFakeElement } = await import("./helpers/load-plugin.mjs");
  globalThis.__rhCreateEl = createFakeElement;
  globalThis.__rhNotices = [];
  globalThis.__rhProbeMock = async () => ({ ok: true, latencyMs: 42, counts: { claude: 2, opencode: 1 } });

  const {
    RemoteHostModal,
    formatProbeSummary,
    renderRemoteHostsSection,
    winSshHintFor,
  } = await loadPluginBundle("export * from './src/settings/remote-hosts.js';", {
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
      "../remote-ssh-sync.js": `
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
