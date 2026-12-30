import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === "obsidian") {
    return {
      url: "data:text/javascript,export class Notice{constructor(){}};export class MarkdownView{};export class Menu{};export class Modal{};export class Component{};export class ItemView{};export function setIcon(){};export const Platform={isMobile:false};",
      shortCircuit: true,
    };
  }
  if (/\\.(?:png|webp|jpg|jpeg|svg|gif)$/i.test(spec)) {
    return { url: "data:text/javascript,export default '';", shortCircuit: true };
  }
  return next(spec, ctx);
}`));

const { DEFAULTS, deepMerge, dayKey, dayKeyToday, dayMinute, startOfDay } = await import("../src/constants.js");
const { AgentUsage, UsageStore } = await import("../src/tracking/readers.js");
const { loadNodeSqlite } = await import("../src/infra/sqlite.js");
const { AutoLog } = await import("../src/journal/autolog.js");
const { JournalSync } = await import("../src/journal/sync.js");
const { spiralUsageSnapshot } = await import("../src/host/scan-coordinator.js");
const { resolveSessionDisplayTitle } = await import("../src/core/session-title-core.js");
const { sessionDisplayTitle } = await import("../src/ui/sidebar/view-cards.js");
const { menuBarSessionTitle } = await import("../src/menubar/state.js");
const { buildExternalSessionCards, parseProjectTaskSource } = await import("../src/projects/task-model.js");
const { taskAttentionProfile, sessionAttentionProfile } = await import("../src/projects/attention-model.js");
const { buildClientSessions } = await import("../src/plugin/client-bridge.js");
const { conversationTitle } = await import("../src/delegation/conversation.js");
const { buildLineProgressInfo } = await import("../src/tracking/external-state.js");
const { buildRecentQuestions } = await import("../src/notes/recent-questions.js");
const { SessionTitleManager } = await import("../src/tracking/session-titles.js");
const { DashboardData } = await import("../src/ui/review/review-data.js");
const { workspaceLabel } = await import("../src/delegation/workflow.js");
const J = await import("../src/journal/index.js");

function withTempHome(fn) {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-title-align-"));
  const prev = {
    HOME: process.env.HOME,
    USERPROFILE: process.env.USERPROFILE,
    CODEX_HOME: process.env.CODEX_HOME,
    APPDATA: process.env.APPDATA,
    LOCALAPPDATA: process.env.LOCALAPPDATA,
    XDG_CONFIG_HOME: process.env.XDG_CONFIG_HOME,
    XDG_DATA_HOME: process.env.XDG_DATA_HOME,
    CLAUDE_CONFIG_DIR: process.env.CLAUDE_CONFIG_DIR,
  };
  process.env.HOME = tmpHome;
  process.env.CODEX_HOME = path.join(tmpHome, ".codex");
  process.env.CLAUDE_CONFIG_DIR = path.join(tmpHome, ".claude");
  if (process.platform === "win32") {
    process.env.USERPROFILE = tmpHome;
    process.env.APPDATA = path.join(tmpHome, "AppData", "Roaming");
    process.env.LOCALAPPDATA = path.join(tmpHome, "AppData", "Local");
  } else if (process.platform === "linux") {
    process.env.XDG_CONFIG_HOME = path.join(tmpHome, ".config");
    process.env.XDG_DATA_HOME = path.join(tmpHome, ".local", "share");
  }
  return Promise.resolve()
    .then(() => fn(tmpHome))
    .finally(() => {
      for (const [k, v] of Object.entries(prev)) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
      fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
    });
}

function cursorUserDataDir(tmpHome) {
  if (process.platform === "darwin") return path.join(tmpHome, "Library", "Application Support");
  if (process.platform === "win32") return path.join(tmpHome, "AppData", "Roaming");
  return path.join(tmpHome, ".config");
}

function makeHarnessPlugin(cfgOverrides = {}, initialFiles = {}) {
  const settings = deepMerge(DEFAULTS, {
    agents: { claude: true, codex: true, workbuddy: true, antigravity: true, cursor: true },
    primaryAgents: ["claude", "codex"],
    fullHistoryDays: 14,
    autoLogMinMinutes: 1,
    journalFormat: "YYYY_MM_DD",
    journalFolder: "日记",
    recordRules: { projectPrefix: true, projectWikiLink: false, boldTitle: true, showTimeRange: false, titleMax: 30 },
    ...cfgOverrides,
  });
  const usage = new AgentUsage({ cfg: settings, settings, historyAgents: ["claude", "codex", "workbuddy", "antigravity", "cursor"] });
  const files = { ...initialFiles };
  const plugin = {
    settings,
    usage,
    store: new UsageStore(null, settings),
    jobs: {},
    extState: { perm: new Map(), queue: new Map(), sig: "" },
    app: {
      vault: {
        getName: () => "TestVault",
        getAbstractFileByPath: (p) => (Object.hasOwn(files, p) ? { path: p, basename: path.basename(p, ".md"), extension: "md", stat: { mtime: 1000, size: String(files[p] || "").length } } : null),
        read: async (f) => files[f.path] || "",
        cachedRead: async (f) => files[f.path] || "",
        process: async (f, fn) => { files[f.path] = fn(files[f.path] || ""); },
        create: async (p, content) => { files[p] = content; return { path: p, basename: path.basename(p, ".md"), extension: "md", stat: { mtime: 1000, size: content.length } }; },
        createFolder: async () => {},
        getMarkdownFiles: () => Object.keys(files).map((p) => ({ path: p, basename: path.basename(p, ".md"), extension: "md", stat: { mtime: 1000, size: String(files[p] || "").length } })),
      },
      metadataCache: {
        getFileCache: () => ({}),
        getFirstLinkpathDest: () => null,
      },
      workspace: { iterateAllLeaves() {}, trigger() {} },
      plugins: { plugins: {} },
    },
    readNote: async (p) => files[p] || "",
    writeNote: async (p, content) => { files[p] = content; },
    ensureNoteFile: async (p, content = "") => {
      if (!Object.hasOwn(files, p)) files[p] = content;
      return { path: p, file: { path: p, basename: path.basename(p, ".md"), extension: "md" } };
    },
    saveSettings: async () => {},
    saveRuntimeState: async () => true,
    refreshUI() {},
    agentEnabled: (id) => Boolean(settings.primaryAgents?.includes(id) || settings.agents?.[id] !== false),
    liveSessions: (opts) => usage.liveSessions(opts),
    recentSessions: (opts) => usage.sessions(opts),
    notifySpiral() {},
    __files: files,
  };
  plugin.store.plugin = plugin;
  return plugin;
}

test("Multi-client title creation and rename alignment across Antigravity, Codex, WorkBuddy, Claude Code, and Cursor", async () => {
  const { DatabaseSync } = loadNodeSqlite();
  await withTempHome(async (tmpHome) => {
    const now = Date.now();
    const nowIso = new Date(now - 2 * 60000).toISOString();
    const nowSec = Math.floor(now / 1000);
    const today = dayKeyToday(DEFAULTS);
    const yesterday = dayKey(startOfDay(now, DEFAULTS) - 12 * 3600e3, DEFAULTS);
    const repoPath = path.join(tmpHome, "ws", "2026-售前工厂");
    fs.mkdirSync(repoPath, { recursive: true });

    const sidAgyAnn = "11111111-1111-4111-8111-111111111111";
    const sidAgyDb = "22222222-2222-4222-8222-222222222222";
    const sidCodex = "33333333-3333-4333-8333-333333333333";
    const sidWb = "44444444-4444-4444-8444-444444444444";
    const sidClaude = "55555555-5555-4555-8555-555555555555";
    const sidCursor = "66666666-6666-4666-8666-666666666666";

    // 1. Antigravity (.pbtxt + conversation_summaries.db fallback)
    const agyAnnDir = path.join(tmpHome, ".gemini", "antigravity", "annotations");
    fs.mkdirSync(agyAnnDir, { recursive: true });
    fs.writeFileSync(path.join(agyAnnDir, `${sidAgyAnn}.pbtxt`), 'title:"AGY初始标注名" last_user_view_time:{seconds:10}\n');
    for (const [sid, prompt] of [[sidAgyAnn, "Antigravity prompt A"], [sidAgyDb, "Antigravity prompt DB only"]]) {
      const trDir = path.join(tmpHome, ".gemini", "antigravity", "brain", sid, ".system_generated", "logs");
      fs.mkdirSync(trDir, { recursive: true });
      fs.writeFileSync(path.join(trDir, "transcript.jsonl"), [
        JSON.stringify({ type: "USER_INPUT", content: prompt, created_at: new Date(now - 10 * 60000).toISOString(), step_index: 0 }),
        JSON.stringify({ type: "PLANNER_RESPONSE", content: "已完成分析。", created_at: nowIso, status: "DONE", step_index: 1 }),
      ].join("\n") + "\n");
    }
    const agyDb = new DatabaseSync(path.join(tmpHome, ".gemini", "antigravity", "conversation_summaries.db"));
    agyDb.exec("CREATE TABLE conversation_summaries (conversation_id TEXT PRIMARY KEY, title TEXT, workspace_uris TEXT, project_id TEXT);");
    agyDb.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)").run(
      sidAgyDb, "AGY摘要库初始名", JSON.stringify([`file://${repoPath}`]), sidAgyDb,
    );
    agyDb.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?)").run(
      sidAgyAnn, "AGY旧摘要不应盖过pbtxt", JSON.stringify([`file://${repoPath}`]), sidAgyAnn,
    );
    agyDb.close();

    // 2. Codex (rollout + state_5.sqlite + session_index.jsonl)
    const codexSessDir = path.join(tmpHome, ".codex", "sessions", "2026", "12", "15");
    fs.mkdirSync(codexSessDir, { recursive: true });
    fs.writeFileSync(path.join(codexSessDir, `rollout-2026-12-15T10-00-00-${sidCodex}.jsonl`), [
      JSON.stringify({ timestamp: new Date(now - 10 * 60000).toISOString(), type: "session_meta", payload: { id: sidCodex, cwd: repoPath, originator: "Codex Desktop" } }),
      JSON.stringify({ timestamp: new Date(now - 9 * 60000).toISOString(), type: "response_item", payload: { type: "message", role: "user", content: [{ type: "input_text", text: "请检查仓库" }] } }),
      JSON.stringify({ timestamp: nowIso, type: "event_msg", payload: { type: "task_complete" } }),
    ].join("\n") + "\n");
    const codexDb = new DatabaseSync(path.join(tmpHome, ".codex", "state_5.sqlite"));
    codexDb.exec("CREATE TABLE threads (id TEXT PRIMARY KEY, name TEXT, title TEXT, first_user_message TEXT, archived INTEGER DEFAULT 0, updated_at INTEGER);");
    codexDb.prepare("INSERT INTO threads VALUES (?, ?, ?, ?, 0, ?)").run(sidCodex, "Codex初始名", "请检查仓库", "请检查仓库", nowSec);
    codexDb.close();
    fs.writeFileSync(path.join(tmpHome, ".codex", "session_index.jsonl"), JSON.stringify({ id: sidCodex, thread_name: "Codex初始名", updated_at: nowIso }) + "\n");

    // 3. WorkBuddy (workbuddy.db + scratch workspace + JSONL)
    const wbSessionDir = path.join(tmpHome, ".workbuddy", "projects", "test-ws");
    fs.mkdirSync(wbSessionDir, { recursive: true });
    const wbScratch = path.join(tmpHome, "WorkBuddy", "2026-12-15-20-27-03");
    fs.writeFileSync(path.join(wbSessionDir, `${sidWb}.jsonl`), [
      JSON.stringify({ type: "message", role: "user", cwd: wbScratch, timestamp: now - 10 * 60000, content: [{ type: "input_text", text: "解释开源许可证差异" }] }),
      JSON.stringify({ type: "message", role: "assistant", cwd: wbScratch, timestamp: now - 2 * 60000, status: "completed", content: [{ type: "output_text", text: "GPL 有传染性。" }] }),
    ].join("\n") + "\n");
    const wbDb = new DatabaseSync(path.join(tmpHome, ".workbuddy", "workbuddy.db"));
    wbDb.exec("CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, custom_title TEXT, cwd TEXT, model TEXT, group_title TEXT, status TEXT, deleted_at INTEGER DEFAULT 0);");
    wbDb.prepare("INSERT INTO sessions VALUES (?, ?, ?, ?, ?, ?, ?, 0)").run(sidWb, "WorkBuddy初始AI标题", null, wbScratch, "glm-5", "", "completed");
    wbDb.close();
    assert.equal(workspaceLabel(wbScratch), "会话工作区");

    // 4. Claude Code (projects jsonl with ai-title)
    const claudeProjDir = path.join(tmpHome, ".claude", "projects", "test-proj");
    fs.mkdirSync(claudeProjDir, { recursive: true });
    const claudeLogPath = path.join(claudeProjDir, `${sidClaude}.jsonl`);
    fs.writeFileSync(claudeLogPath, [
      JSON.stringify({ type: "user", sessionId: sidClaude, cwd: repoPath, timestamp: new Date(now - 10 * 60000).toISOString(), uuid: "u1", message: { content: "帮我检查部署脚本" } }),
      JSON.stringify({ type: "assistant", sessionId: sidClaude, cwd: repoPath, timestamp: nowIso, uuid: "a1", parentUuid: "u1", message: { model: "claude-sonnet-4-5", stop_reason: "end_turn", content: [{ type: "text", text: "部署脚本已核对。" }] } }),
      JSON.stringify({ type: "ai-title", sessionId: sidClaude, aiTitle: "Claude初始自动标题" }),
    ].join("\n") + "\n");

    // 5. Grok Build / Cursor (hook events + state.vscdb)
    const cursorDir = path.join(tmpHome, ".agent-deck", "cursor-events");
    fs.mkdirSync(cursorDir, { recursive: true });
    fs.writeFileSync(path.join(cursorDir, `${sidCursor}.jsonl`), [
      JSON.stringify({ v: 4, at: now - 10 * 60000, event: "sessionStart", sid: sidCursor, gen: "g1", cwd: repoPath, model: "grok-4", brand: "grok-build", version: "3.33.34" }),
      JSON.stringify({ v: 4, at: now - 9 * 60000, event: "beforeSubmitPrompt", sid: sidCursor, gen: "g1", cwd: repoPath, prompt: "排查标题同步", brand: "grok-build" }),
      JSON.stringify({ v: 4, at: now - 2 * 60000, event: "afterAgentResponse", sid: sidCursor, gen: "g1", cwd: repoPath, text: "已排查完成", outTok: 100, brand: "grok-build" }),
      JSON.stringify({ v: 4, at: now - 110000, event: "stop", sid: sidCursor, gen: "g1", cwd: repoPath, status: "completed", brand: "grok-build" }),
    ].join("\n") + "\n");
    const cursorStateDbPath = path.join(cursorUserDataDir(tmpHome), "Grok Build", "User", "globalStorage", "state.vscdb");
    fs.mkdirSync(path.dirname(cursorStateDbPath), { recursive: true });
    const cDb = new DatabaseSync(cursorStateDbPath);
    cDb.exec("CREATE TABLE cursorDiskKV (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE composerHeaders (composerId TEXT PRIMARY KEY, isArchived INTEGER, value TEXT); CREATE TABLE ItemTable (key TEXT PRIMARY KEY, value TEXT);");
    cDb.prepare("INSERT INTO cursorDiskKV VALUES (?, ?)").run(`composerData:${sidCursor}`, JSON.stringify({ name: "Grok初始会话名", isArchived: false, modelConfig: { modelName: "grok-4" } }));
    cDb.close();

    const plugin = makeHarnessPlugin({
      projects: [{ name: "2026-售前工厂", path: repoPath }],
    });
    const touched1 = await plugin.usage.scan({ force: true, skipRemoteSync: true });
    plugin.store.merge(touched1, plugin.usage);

    const expectedInitial = {
      [sidAgyAnn]: "AGY初始标注名",
      [sidAgyDb]: "AGY摘要库初始名",
      [sidCodex]: "Codex初始名",
      [sidWb]: "WorkBuddy初始AI标题",
      [sidClaude]: "Claude初始自动标题",
      [sidCursor]: "Grok初始会话名",
    };

    const assertEverySurface = (expectedMap, label) => {
      const liveBySid = new Map(plugin.liveSessions({ hours: 24 }).map((s) => [s.sid, s]));
      const bridgeBySid = new Map(buildClientSessions(plugin, { hours: 24 }).map((s) => [s.sid, s]));
      const spiralSnap = spiralUsageSnapshot(plugin);
      const spiralTodayBySid = new Map((spiralSnap.days[today]?.list || []).map((r) => [r.sid, r]));
      const extCards = buildExternalSessionCards({
        project: { id: "2026-售前工厂", name: "2026-售前工厂", cwd: repoPath },
        sessions: [...liveBySid.values()],
        seenSids: new Set(),
        usageMeta: plugin.usage.meta,
        usage: plugin.usage,
        autoTitles: plugin.settings.menuBarAutoTitles,
        now,
      });
      const boardBySid = new Map(extCards.map((c) => [c.sid, c]));

      for (const [sid, expected] of Object.entries(expectedMap)) {
        const s = liveBySid.get(sid);
        assert.ok(s, `${label}: live session present for ${sid}`);
        assert.equal(sessionDisplayTitle(plugin, s), expected, `${label}: sidebar card for ${sid}`);
        assert.equal(menuBarSessionTitle(plugin, s), expected, `${label}: menubar for ${sid}`);
        assert.equal(bridgeBySid.get(sid)?.title, expected, `${label}: clientBridge for ${sid}`);
        assert.equal(spiralTodayBySid.get(sid)?.title, expected, `${label}: spiralUsageSnapshot for ${sid}`);
        assert.equal(conversationTitle(s, [], { usage: plugin.usage, autoTitles: plugin.settings.menuBarAutoTitles }), expected, `${label}: conversationTitle for ${sid}`);
        assert.equal(sessionAttentionProfile(s, { usage: plugin.usage, autoTitles: plugin.settings.menuBarAutoTitles }).title, expected, `${label}: attention profile for ${sid}`);
        const rawLine = `- DOING ${expected}`;
        assert.ok(buildLineProgressInfo(plugin, rawLine, [rawLine], 0, s).tip.includes(expected), `${label}: inline tip for ${sid}`);
        const bc = boardBySid.get(sid);
        if (bc) assert.equal(bc.title, expected, `${label}: project board for ${sid}`);
      }
    };

    assertEverySurface(expectedInitial, "initial");

    // URL schemes like https:// must never be stripped as Windows drive paths
  const urlPreserved = resolveSessionDisplayTitle({
    sid: "url-1",
    title: "请帮我克隆 https://github.com/Anarcadia/chuanhugpt，位置在 /Users/foo/bar",
  }, { max: 120 });
  assert.ok(urlPreserved.includes("https://github.com/Anarcadia/chuanhugpt"), urlPreserved);

  // Verify project prefix stripping inside specific project board while preserving task title
  const strippedProfile = taskAttentionProfile(
    { title: "🤖 **2026-售前工厂 -> Codex初始名**", kw: "DOING", column: "doing" },
    { projectName: "2026-售前工厂", usage: plugin.usage, autoTitles: plugin.settings.menuBarAutoTitles },
  );
  assert.equal(strippedProfile.title, "Codex初始名");

    // AutoLog creates daily note entries aligned with client titles
    const al = new AutoLog(plugin);
    al.nowMin = () => dayMinute(now, DEFAULTS);
    al.ask = async (askItems) => new Map(
      askItems.map(({ x }) => [x.sid, { label: `模型另起名-${x.sid.slice(0, 4)}`, slug: "task", summary: "ok", matchKey: null, done: false, todos: [], skip: false, fromLlm: true }]),
    );
    await al.runOnce({ fallback: true, manual: true, notify: false });
    const jPath = `日记/${today}.md`;
    for (const [sid, title] of Object.entries(expectedInitial)) {
      assert.ok(plugin.__files[jPath].includes(title), `initial journal should align with ${sid}: ${title}\n${plugin.__files[jPath]}`);
    }

    // Seed a cross-day entry for sidCodex anchored yesterday + ad-cont ref today
    const yPath = `日记/${yesterday}.md`;
    const codexOriginId = plugin.settings.autoLogState[today][sidCodex].blockId;
    plugin.__files[yPath] = `- PAUSED 🤖 **2026-售前工厂 -> Codex初始名** ^${codexOriginId}\n`;
    plugin.settings.autoLogState[yesterday] = {
      [sidCodex]: { ...plugin.settings.autoLogState[today][sidCodex] },
    };
    delete plugin.settings.autoLogState[today][sidCodex];
    const strippedLines = [];
    let skippingCodexSubtree = false;
    for (const rawLine of plugin.__files[jPath].split("\n")) {
      if (rawLine.includes(`^${codexOriginId}`)) {
        skippingCodexSubtree = true;
        continue;
      }
      if (skippingCodexSubtree) {
        if (!rawLine.trim() || /^\s+/.test(rawLine)) continue;
        skippingCodexSubtree = false;
      }
      strippedLines.push(rawLine);
    }
    plugin.__files[jPath] = strippedLines
      .concat([J.crossDayRefLine({ sid: sidCodex, originBase: yesterday, blockId: codexOriginId, title: "2026-售前工厂 -> Codex初始名", segs: [[600, 610]], agent: "Codex", rounds: { from: 1, to: 2 } })])
      .join("\n");

    // Seed an open DashboardData snapshot
    const dash = new DashboardData(plugin);
    let dashRes = await dash.load();
    assert.equal(dashRes.rows.find((r) => r.sid === sidWb)?.title, "WorkBuddy初始AI标题");

    // Now rename ALL 5 clients on disk WITHOUT adding any new conversation turns!
    const laterSec = nowSec + 120;
    const laterIso = new Date(laterSec * 1000).toISOString();

    // Antigravity pbtxt renamed + conversation_summaries.db renamed
    fs.writeFileSync(path.join(agyAnnDir, `${sidAgyAnn}.pbtxt`), 'title:"AGY修订后标题" last_user_view_time:{seconds:20}\n');
    const agyDb2 = new DatabaseSync(path.join(tmpHome, ".gemini", "antigravity", "conversation_summaries.db"));
    agyDb2.prepare("UPDATE conversation_summaries SET title = ? WHERE conversation_id = ?").run("AGY摘要库修订名", sidAgyDb);
    agyDb2.close();

    // Codex renamed via session_index.jsonl
    fs.appendFileSync(path.join(tmpHome, ".codex", "session_index.jsonl"), JSON.stringify({ id: sidCodex, thread_name: "Codex修订后标题", updated_at: laterIso }) + "\n");

    // WorkBuddy renamed via custom_title
    const wbDb2 = new DatabaseSync(path.join(tmpHome, ".workbuddy", "workbuddy.db"));
    wbDb2.prepare("UPDATE sessions SET custom_title = ? WHERE id = ?").run("开源软件许可传染性", sidWb);
    wbDb2.close();

    // Claude renamed via custom-title event
    fs.appendFileSync(claudeLogPath, JSON.stringify({ type: "custom-title", sessionId: sidClaude, customTitle: "Claude用户改名" }) + "\n");

    // Grok Build / Cursor renamed in state.vscdb
    const cDb2 = new DatabaseSync(cursorStateDbPath);
    cDb2.prepare("UPDATE cursorDiskKV SET value = ? WHERE key = ?").run(JSON.stringify({ name: "Grok修订后标题", isArchived: false }), `composerData:${sidCursor}`);
    cDb2.close();

    // Advance DB poll throttle clock to simulate normal 30s background poll without force:true
    plugin.usage._dbAt = now - 20000;
    const touched2 = await plugin.usage.scan({ force: false, skipRemoteSync: true });
    assert.ok(touched2.has(today), "rename-only scan marks active day as touched");
    plugin.store.merge(touched2, plugin.usage);

    const expectedRevised = {
      [sidAgyAnn]: "AGY修订后标题",
      [sidAgyDb]: "AGY摘要库修订名",
      [sidCodex]: "Codex修订后标题",
      [sidWb]: "开源软件许可传染性",
      [sidClaude]: "Claude用户改名",
      [sidCursor]: "Grok修订后标题",
    };

    assertEverySurface(expectedRevised, "revised");
    dashRes = await dash.load();
    assert.equal(dashRes.rows.find((r) => r.sid === sidWb)?.title, "开源软件许可传染性");
    assert.equal(dashRes.rows.find((r) => r.sid === sidAgyAnn)?.title, "AGY修订后标题");

    // Verify recent-questions parentTitle also gets renamed title
    const sidSide = "77777777-7777-4777-8777-777777777777";
    plugin.usage.meta.set(sidSide, {
      sid: sidSide,
      agent: "claude",
      parentSid: sidClaude,
      isSideQuestion: true,
      lastAt: now,
      rounds: [{ n: 1, at: now, ask: "/btw 测个旁问", said: "好了", isBtw: true }],
    });
    const rq = await buildRecentQuestions(plugin, { days: 7, includeBtw: true });
    assert.equal(rq.find((x) => x.sid === sidSide)?.parentTitle, "Claude用户改名");

    // JournalSync propagates revised titles to today's journal AND cross-day origin + ad-cont
    const js = new JournalSync(plugin);
    await js.run({ force: true });
    for (const [sid, title] of Object.entries(expectedRevised)) {
      if (sid === sidCodex) {
        assert.ok(plugin.__files[yPath].includes(`Codex修订后标题`), `origin day should update for codex:\n${plugin.__files[yPath]}`);
        assert.ok(plugin.__files[jPath].includes(`[[${yesterday}#^${codexOriginId}|2026-售前工厂 -> Codex修订后标题]]`), `ad-cont alias should update:\n${plugin.__files[jPath]}`);
      } else {
        assert.ok(plugin.__files[jPath].includes(title), `revised journal should align with ${sid}: ${title}\n${plugin.__files[jPath]}`);
      }
    }

    // WorkBuddy clearing custom_title reverts cleanly to title
    const wbDb3 = new DatabaseSync(path.join(tmpHome, ".workbuddy", "workbuddy.db"));
    wbDb3.prepare("UPDATE sessions SET custom_title = NULL, title = ? WHERE id = ?").run("WorkBuddy恢复默认AI名", sidWb);
    wbDb3.close();
    plugin.usage._dbAt = 0; // bypass 15s test throttle
    const touched3 = await plugin.usage.scan({ force: false, skipRemoteSync: true });
    plugin.store.merge(touched3, plugin.usage);
    await js.run({ force: true });
    assert.equal(sessionDisplayTitle(plugin, plugin.liveSessions({ hours: 24 }).find((s) => s.sid === sidWb)), "WorkBuddy恢复默认AI名");
    assert.ok(plugin.__files[jPath].includes("WorkBuddy恢复默认AI名"));
  });
});

test("SessionTitleManager auto-generated title aligns everywhere including Spiral & Journal, while preserving user edits", async () => {
  const sidAuto = "88888888-8888-4888-8888-888888888888";
  const plugin = makeHarnessPlugin({
    autoLogProvider: "auto",
  });
  const now = Date.now();
  const minNow = dayMinute(now, DEFAULTS);
  const blockId = J.makeBlockId(sidAuto, "antigravity", "auto-gen");
  const today = dayKeyToday(DEFAULTS);
  const jPath = `日记/${today}.md`;
  plugin.__files[jPath] = `- DOING 🤖 **原始首句非常长非常长** ^${blockId}\n\t- ⏱ 10:00–10:05 · 共 5m · Antigravity\n`;
  plugin.settings.autoLogState = {
    [today]: {
      [sidAuto]: {
        key: "🤖 **原始首句非常长非常长**",
        label: "🤖 **原始首句非常长非常长**",
        blockId,
        agent: "antigravity",
        status: "doing",
        created: true,
      },
    },
  };
  plugin.usage.files.set("/tmp/agy.jsonl", {
    path: "/tmp/agy.jsonl",
    agent: "antigravity",
    sid: sidAuto,
    cwd: "~",
    days: new Map([[today, { sess: new Map([[sidAuto, { proj: "Antigravity", cwd: "~", app: "antigravity", agent: "antigravity", ts: [minNow - 5, minNow], text: "原始首句非常长非常长" }]]), prompts: 1 }]]),
    msgs: new Map(),
    titles: new Map(),
    live: { sid: sidAuto, agent: "antigravity", at: now, state: "run", title: "原始首句非常长非常长" },
  });
  plugin.usage.meta.set(sidAuto, {
    sid: sidAuto,
    agent: "antigravity",
    cwd: "~",
    title: "原始首句非常长非常长",
    text: "原始首句非常长非常长",
    state: "run",
    lastAt: now,
    rounds: [{ n: 1, at: now, ask: "原始首句非常长非常长", said: "已完成设计" }],
  });

  let spiralNotified = 0;
  let journalSynced = false;
  plugin.notifySpiral = () => { spiralNotified++; };
  plugin.journalSync = {
    run: async () => {
      journalSynced = true;
      await new JournalSync(plugin).run({ force: true });
    },
  };

  const mgr = new SessionTitleManager(plugin, {
    detect: () => ({ available: [{ id: "agy" }] }),
    model: async () => '{"title":"模型统一生成的会话名"}',
  });
  mgr.maybeQueue([{ sid: sidAuto, clientTitle: false, text: "原始首句非常长非常长", lastText: "已完成设计" }]);
  await new Promise((r) => setTimeout(r, 40));

  assert.equal(mgr.cachedTitle(sidAuto), "模型统一生成的会话名");
  assert.ok(spiralNotified >= 1);
  assert.equal(journalSynced, true);
  assert.ok(plugin.__files[jPath].includes("**模型统一生成的会话名**"), plugin.__files[jPath]);
  const snap = spiralUsageSnapshot(plugin);
  assert.equal(snap.days[today].list.find((r) => r.sid === sidAuto)?.title, "模型统一生成的会话名");
  const parsedSource = parseProjectTaskSource(plugin.__files[jPath], { sourcePath: jPath });
  assert.equal(parsedSource.tasks.length, 1);
  assert.equal(taskAttentionProfile({ ...parsedSource.tasks[0], session: { sid: sidAuto } }, { usage: plugin.usage, autoTitles: plugin.settings.menuBarAutoTitles }).title, "模型统一生成的会话名");
  assert.equal(resolveSessionDisplayTitle({ sid: sidAuto }, { usage: plugin.usage, autoTitles: plugin.settings.menuBarAutoTitles }), "模型统一生成的会话名");

  // Once user hand-edits the journal title, further native/auto title changes must NOT overwrite it
  plugin.__files[jPath] = `- DOING 🤖 **用户自己敲定的最终名称** ^${blockId}\n`;
  plugin.usage.noteClientTitle(sidAuto, "客户端新名字不得覆盖手改行");
  await new JournalSync(plugin).run({ force: true });
  assert.ok(plugin.__files[jPath].includes("**用户自己敲定的最终名称**"));
  assert.equal(plugin.__files[jPath].includes("客户端新名字不得覆盖手改行"), false);
});
