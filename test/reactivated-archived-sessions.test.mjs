import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { register } from "node:module";

register("data:text/javascript," + encodeURIComponent(`
export async function resolve(spec, ctx, next) {
  if (spec === "obsidian") {
    return {
      url: "data:text/javascript,export class Notice{constructor(){}};export class MarkdownView{};export class Menu{};",
      shortCircuit: true,
    };
  }
  return next(spec, ctx);
}`));

const { DEFAULTS, deepMerge, dayKey, dayKeyToday, dayMinute, startOfDay } = await import("../src/constants.js");
const { AgentUsage, USAGE_CACHE_VERSION } = await import("../src/tracking/readers.js");
const { parseAntigravityAnnotation } = await import("../src/tracking/usage-adapters.js");
const { AutoLog } = await import("../src/journal/autolog.js");
const { JournalSync } = await import("../src/journal/sync.js");
const { planJournal, renderJournal } = await import("../src/journal/organize.js");
const { archiveCompletedTo } = await import("../src/journal/archive.js");
const { applyStatusChoice, suggestedStatus } = await import("../src/ui/keyword/task-status.js");
const { resolveSqliteBinary } = await import("../src/infra/sqlite.js");
const J = await import("../src/journal/index.js");

function makeVaultPlugin({ files = {}, meta = {}, summaryByDay = {}, cfg = {}, archived = [], archivedClaude = [] } = {}) {
  const settings = deepMerge(DEFAULTS, cfg);
  const store = { ...files };
  const fileObjs = new Map(Object.keys(store).map((p) => [p, { path: p, basename: path.basename(p, ".md"), extension: "md" }]));
  const metaMap = new Map(Object.entries(meta));
  const archivedSet = new Set(archived);
  const archivedClaudeSet = new Set(archivedClaude);
  const usage = {
    meta: metaMap,
    archived: archivedSet,
    archivedClaude: archivedClaudeSet,
    summary: (d) => summaryByDay[d] || null,
    isArchived: (sid) => archivedClaudeSet.has(sid) || archivedSet.has(sid) || !!metaMap.get(sid)?.archived,
    hidden: (sid) => (settings.hideArchived === false ? false : usage.isArchived(sid)),
  };
  const plugin = {
    settings,
    usage,
    jobs: {},
    app: {
      vault: {
        getAbstractFileByPath: (p) => fileObjs.get(p) || null,
        read: async (f) => store[f.path] ?? "",
        process: async (f, fn) => { store[f.path] = fn(store[f.path] ?? ""); },
        createFolder: async () => {},
        create: async (p, content) => {
          const f = { path: p, basename: path.basename(p, ".md"), extension: "md" };
          fileObjs.set(p, f);
          store[p] = content;
          return f;
        },
      },
      workspace: { iterateAllLeaves() {} },
      plugins: { plugins: {} },
    },
    readNote: async (p) => store[p] ?? "",
    viewForPath: () => null,
    saveSettings: async () => {},
    refreshUI() {},
    markBound(sid, blockId = "", key = "", extra = null) {
      if (!sid) return;
      const day = dayKeyToday(settings);
      const st = ((settings.autoLogState ||= {})[day] ||= {});
      const prev = st[sid] || {};
      st[sid] = {
        ...prev,
        skip: true,
        bound: true,
        ...(blockId ? { blockId } : {}),
        ...(key ? { key } : {}),
        ...(extra && typeof extra === "object" ? extra : {}),
      };
    },
    _store: store,
  };
  return plugin;
}

test("WorkBuddy DB deleted_at=-1 is not archived and force refresh clears unarchived sessions without wiping desktop DB IDs", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-wb-arch-"));
  const origHome = process.env.HOME;
  const origUserProfile = process.env.USERPROFILE;
  try {
    process.env.HOME = tmpHome;
    if (process.platform === "win32") process.env.USERPROFILE = tmpHome;
    const wbDir = path.join(tmpHome, ".workbuddy");
    fs.mkdirSync(wbDir, { recursive: true });
    const wbDb = path.join(wbDir, "workbuddy.db");
    const sqlite = resolveSqliteBinary();
    execFileSync(sqlite, [
      wbDb,
      `CREATE TABLE sessions (
        id TEXT PRIMARY KEY,
        cwd TEXT NOT NULL DEFAULT '',
        user_id TEXT NOT NULL DEFAULT 'u1',
        title TEXT,
        custom_title TEXT,
        status TEXT NOT NULL DEFAULT 'completed',
        created_at INTEGER NOT NULL DEFAULT 1,
        updated_at INTEGER NOT NULL DEFAULT 1,
        deleted_at INTEGER,
        model TEXT DEFAULT '',
        group_title TEXT DEFAULT ''
      );
      INSERT INTO sessions (id, title, status, deleted_at) VALUES
        ('wb-arch', 'Archived WB', 'archived', NULL),
        ('wb-cloud', 'Cloud WB', 'completed', -1),
        ('wb-del', 'Deleted WB', 'completed', 1791402389326),
        ('wb-active', 'Active WB', 'completed', NULL);`,
    ]);

    const usage = new AgentUsage({ cfg: deepMerge(DEFAULTS, {}), settings: deepMerge(DEFAULTS, {}) });
    usage.archived.add("desktop-t3-arch");
    usage.meta.set("wb-arch", { sid: "wb-arch", agent: "workbuddy", archived: false });
    usage.meta.set("wb-cloud", { sid: "wb-cloud", agent: "workbuddy", archived: true });

    await usage.readCodexArchived();
    assert.equal(usage.isArchived("wb-arch"), true);
    assert.equal(usage.isArchived("wb-del"), true);
    assert.equal(usage.isArchived("wb-cloud"), false, "deleted_at = -1 sentinel must not mark cloud session archived");
    assert.equal(usage.isArchived("wb-active"), false);
    assert.equal(usage.isArchived("desktop-t3-arch"), true, "desktop DB archived IDs survive readCodexArchived");
    assert.equal(usage.meta.get("wb-arch").archived, true);
    assert.equal(usage.meta.get("wb-cloud").archived, false);

    // Unarchive wb-arch in workbuddy.db and force immediate refresh within 15s throttle window
    execFileSync(sqlite, [wbDb, `UPDATE sessions SET status = 'completed' WHERE id = 'wb-arch';`]);
    await usage.readCodexArchived({ force: false });
    assert.equal(usage.isArchived("wb-arch"), true, "throttled read keeps cached value");
    await usage.readCodexArchived({ force: true });
    assert.equal(usage.isArchived("wb-arch"), false, "force refresh immediately detects WorkBuddy unarchive");
    assert.equal(usage.meta.get("wb-arch").archived, false);
    assert.equal(usage.isArchived("desktop-t3-arch"), true);
  } finally {
    if (origHome === undefined) delete process.env.HOME; else process.env.HOME = origHome;
    if (origUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = origUserProfile;
    fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test("isArchived, AutoLog.archived, JournalSync.archived and suggestedStatus respect archived/archivedClaude/meta.archived across all agents", () => {
  const agents = ["workbuddy", "claude", "codex", "qoder", "cindy", "orca", "t3code", "kimicode", "cursor", "dsh", "hermes", "minimax", "opencode", "antigravity"];
  const usage = new AgentUsage({ cfg: deepMerge(DEFAULTS, {}), settings: deepMerge(DEFAULTS, {}) });
  const settings = deepMerge(DEFAULTS, {});
  const plugin = { settings, usage };
  const al = new AutoLog(plugin);
  const sync = new JournalSync(plugin);

  for (const agent of agents) {
    const sid = `sid-${agent}-arch`;
    usage.meta.set(sid, { sid, agent, state: "wait", archived: true });
    assert.equal(usage.isArchived(sid), true, `${agent}: usage.isArchived true when meta.archived=true`);
    assert.equal(al.archived().has(sid), true, `${agent}: AutoLog.archived includes meta.archived`);
    assert.equal(sync.archived(sid), true, `${agent}: JournalSync.archived includes meta.archived`);
    assert.equal(suggestedStatus(settings, usage, `- DOING 任务\n\t- 🔗 [Agent](obsidian://agent-deck?do=open&agent=${agent}&sid=${sid})`, 0), "DONE", `${agent}: suggestedStatus returns DONE`);

    usage.meta.get(sid).archived = false;
    assert.equal(usage.isArchived(sid), false, `${agent}: usage.isArchived clears when unarchived`);
    assert.equal(al.archived().has(sid), false, `${agent}: AutoLog.archived clears when unarchived`);
    assert.equal(sync.archived(sid), false, `${agent}: JournalSync.archived clears when unarchived`);
    assert.equal(suggestedStatus(settings, usage, `- DONE 任务\n\t- 🔗 [Agent](obsidian://agent-deck?do=open&agent=${agent}&sid=${sid})`, 0), "TOREVIEW", `${agent}: suggestedStatus returns TOREVIEW after unarchive`);
  }
});

test("same-day archived session reactivates in-place (active and idle, repeatable) across all tracked agents", async () => {
  const agents = ["workbuddy", "claude", "codex", "qoder", "cindy", "orca", "t3code", "kimicode", "cursor", "dsh", "hermes", "minimax", "opencode", "antigravity"];
  const cfg = { dayCutoff: 0, autoLog: true, autoLogMinMinutes: 1 };
  const today = dayKeyToday(cfg);
  const dayStart = startOfDay(Date.now(), cfg);
  const journalPath = `日记/${today}.md`;

  for (const agent of agents) {
    for (const activeOnReactivate of [true, false]) {
      const sid = `11111111-2222-4333-8444-${agent.padEnd(12, "0").slice(0, 12)}-${activeOnReactivate ? "1" : "0"}`;
      const t1 = dayStart + 600 * 60000;
      const t2 = dayStart + 660 * 60000;
      const t3 = dayStart + 720 * 60000;
      const meta = {
        [sid]: {
          sid,
          agent,
          state: "wait",
          startedAt: t1,
          lastAt: t1 + 5 * 60000,
          lastText: "完成第一轮",
          rounds: [{ n: 1, at: t1, ask: "第一问", said: "完成第一轮" }],
          archived: false,
        },
      };
      const list = [{ sid, agent, min: 5, segs: [[600, 605]], title: `${agent} 会话` }];
      const p = makeVaultPlugin({
        files: { [journalPath]: "" },
        meta,
        summaryByDay: { [today]: { list } },
        cfg,
      });
      const al = new AutoLog(p);
      al.nowMin = () => 606;
      al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, { label: `${agent} 跟踪任务`, slug: `${agent}-task`, summary: "完成第一轮", matchKey: null, done: false, todos: [], skip: false }]));

      // 1. Initial log
      await al.run({ manual: true });
      assert.ok(p._store[journalPath].includes(`${agent} 跟踪任务`), `${agent}: initial task logged`);

      // 2. Archive -> DONE -> organizeJournal moves to ## 已完成
      p.usage.meta.get(sid).archived = true;
      await al.run({ manual: true });
      assert.ok(p._store[journalPath].includes("- DONE 🤖"), `${agent}: archived marks DONE`);
      const organized = renderJournal(planJournal(p._store[journalPath], { archived: al.archived(), layout: undefined }));
      p._store[journalPath] = organized;
      assert.ok(organized.includes("## 已完成\n- DONE 🤖"), `${agent}: organized into 已完成`);

      // 3. Unarchive + new round -> AutoLog reopens & restores blockId -> organize moves back to ## 正在做
      p.usage.meta.get(sid).archived = false;
      p.usage.meta.get(sid).state = activeOnReactivate ? "run" : "wait";
      p.usage.meta.get(sid).lastAt = t2 + 4 * 60000;
      p.usage.meta.get(sid).lastText = "完成第二轮";
      p.usage.meta.get(sid).rounds.push({ n: 2, at: t2, ask: "继续第二问", said: "完成第二轮" });
      list[0].segs = [[600, 605], [660, 664]];
      list[0].min = 9;
      al.nowMin = () => (activeOnReactivate ? 665 : 690);
      await al.run({ manual: true });

      const afterReactivate = p._store[journalPath];
      const expectedKw = activeOnReactivate ? "DOING" : "PAUSED";
      assert.ok(afterReactivate.includes(`- ${expectedKw} 🤖`), `${agent} (${expectedKw}): reopened from DONE:\n${afterReactivate}`);
      assert.ok(/\^[a-z0-9-]+/m.test(afterReactivate.split("\n").find((l) => l.includes(`${agent} 跟踪任务`)) || ""), `${agent}: restored blockId`);
      if (activeOnReactivate) {
        p.usage.meta.get(sid).state = "wait";
        await al.run({ manual: true });
      }
      assert.ok(p._store[journalPath].includes("完成第二轮"), `${agent}: appended round 2`);

      const reOrganized = renderJournal(planJournal(p._store[journalPath], { archived: al.archived() }));
      p._store[journalPath] = reOrganized;
      assert.ok(reOrganized.includes("## 正在做") && reOrganized.indexOf(`${agent} 跟踪任务`) > reOrganized.indexOf("## 正在做") && reOrganized.indexOf(`${agent} 跟踪任务`) < reOrganized.indexOf("## 已完成"), `${agent}: moved back to active band:\n${reOrganized}`);

      // 4. Second cycle: archive again -> DONE -> unarchive -> reopen again
      p.usage.meta.get(sid).archived = true;
      await al.run({ manual: true });
      assert.ok(p._store[journalPath].includes("- DONE 🤖"), `${agent}: second archive marks DONE`);

      p.usage.meta.get(sid).archived = false;
      p.usage.meta.get(sid).state = "run";
      p.usage.meta.get(sid).lastAt = t3 + 3 * 60000;
      p.usage.meta.get(sid).rounds.push({ n: 3, at: t3, ask: "第三问", said: "完成第三轮" });
      list[0].segs.push([720, 723]);
      list[0].min = 12;
      al.nowMin = () => 724;
      await al.run({ manual: true });
      assert.ok(p._store[journalPath].includes("- DOING 🤖"), `${agent}: second reactivation reopens to DOING`);
      p.usage.meta.get(sid).state = "wait";
      await al.run({ manual: true });
      assert.ok(p._store[journalPath].includes("完成第三轮"), `${agent}: appended round 3`);
    }
  }
});

test("archived block moved out via archiveCompletedTo (rec.gone) logs fresh block on reactivation while deleted active block stays gone", async () => {
  const cfg = { dayCutoff: 0, autoLog: true, autoLogMinMinutes: 1 };
  const today = dayKeyToday(cfg);
  const dayStart = startOfDay(Date.now(), cfg);
  const journalPath = `日记/${today}.md`;
  const archivePath = "Agent Deck/done/已完成.md";
  const sid = "wb-archived-out-1";
  const sidDeleted = "wb-deleted-active-2";

  const meta = {
    [sid]: { sid, agent: "workbuddy", state: "wait", startedAt: dayStart + 600 * 60000, lastAt: dayStart + 605 * 60000, lastText: "初版完成", rounds: [{ n: 1, at: dayStart + 600 * 60000, ask: "做第一版", said: "初版完成" }], archived: false },
    [sidDeleted]: { sid: sidDeleted, agent: "codex", state: "wait", startedAt: dayStart + 600 * 60000, lastAt: dayStart + 605 * 60000, rounds: [{ n: 1, at: dayStart + 600 * 60000, ask: "删掉的", said: "ok" }], archived: false },
  };
  const list = [
    { sid, agent: "workbuddy", min: 5, segs: [[600, 605]], title: "第一版" },
    { sid: sidDeleted, agent: "codex", min: 5, segs: [[600, 605]], title: "被删掉的活跃任务" },
  ];
  const p = makeVaultPlugin({ files: { [journalPath]: "" }, meta, summaryByDay: { [today]: { list } }, cfg });
  const al = new AutoLog(p);
  p.autoLog = al;
  al.nowMin = () => 606;
  al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, { label: x.title, slug: "task", summary: "ok", matchKey: null, done: false, todos: [], skip: false }]));

  await al.run({ manual: true });
  // Delete the active non-done task subtree from the note
  const noteLines = p._store[journalPath].split("\n");
  const delStart = noteLines.findIndex((l) => l.includes("被删掉的活跃任务"));
  let delEnd = delStart + 1;
  while (delEnd < noteLines.length && /^[\t ]/.test(noteLines[delEnd])) delEnd++;
  noteLines.splice(delStart, delEnd - delStart);
  p._store[journalPath] = noteLines.join("\n");
  // Archive wb session -> DONE -> archiveCompletedTo moves it out
  p.usage.meta.get(sid).archived = true;
  await al.run({ manual: true });
  assert.equal(p.settings.autoLogState[today][sidDeleted].gone, true);

  const file = p.app.vault.getAbstractFileByPath(journalPath);
  const plan = planJournal(p._store[journalPath], {
    tracked: new Map([[p.settings.autoLogState[today][sid].blockId, new Set([sid])]]),
    archived: al.archived(),
  });
  await archiveCompletedTo(p, file, p._store[journalPath], plan, { path: archivePath });
  assert.ok(!p._store[journalPath].includes("第一版"));
  assert.ok(p._store[archivePath].includes("第一版"));
  assert.equal(p.settings.autoLogState[today][sid].archivedOut, true);
  assert.equal(p.settings.autoLogState[today][sid].gone, true);

  // Reactivate wb session -> creates new block in today's journal; deleted active codex task stays gone
  p.usage.meta.get(sid).archived = false;
  p.usage.meta.get(sid).state = "run";
  p.usage.meta.get(sid).lastAt = dayStart + 704 * 60000;
  p.usage.meta.get(sid).rounds.push({ n: 2, at: dayStart + 700 * 60000, ask: "继续改", said: "第二版完成" });
  list[0].segs = [[600, 605], [700, 704]];
  list[0].min = 9;
  list[1].segs = [[600, 605], [700, 704]];
  al.nowMin = () => 705;
  al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, { label: "继续第二版", slug: "v2", summary: "第二版完成", matchKey: null, done: false, todos: [], skip: false }]));

  await al.run({ manual: true });
  assert.ok(p._store[journalPath].includes("继续第二版"), `expected reactivated entry in today's journal, got:\n${p._store[journalPath]}`);
  assert.ok(!p._store[journalPath].includes("初版完成"), "must not duplicate round 1 already moved to archive");
  assert.ok(!p._store[journalPath].includes("被删掉的活跃任务"), "user-deleted active task stays ignored");
});

test("cross-day archived/finished sessions reactivate in today's journal while genuine overnight active sessions stay in yesterday's journal", async () => {
  const cfg = { dayCutoff: 0, autoLog: true, autoLogMinMinutes: 1 };
  const todayStart = startOfDay(Date.now(), cfg);
  const today = dayKey(todayStart + 12 * 3600000, cfg);
  const yesterday = dayKey(todayStart - 12 * 3600000, cfg);
  const threeDaysAgo = dayKey(todayStart - 72 * 3600000, cfg);

  const sidDoneState = "cross-done-state";
  const sidDoneNote = "cross-done-note";
  const sidBoundFinish = "cross-bound-finish";
  const sidOldUntracked = "cross-old-untracked";
  const sidOvernight = "cross-overnight-open";

  const yFile = `日记/${yesterday}.md`;
  const tFile = `日记/${today}.md`;
  const yText = [
    `- DONE 🤖 14:00-14:10 **前日状态已完** ^wb-d1`,
    `- DONE 🤖 15:00-15:10 **前日仅笔记完** ^wb-d2`,
    `- DONE 16:10 绑定完成任务`,
    `\t- 🔗 [WorkBuddy：绑定完成任务](workbuddy://chat/${sidBoundFinish})`,
    `- DOING 🤖 23:40-23:55 **跨夜未完任务** ^codex-over`,
  ].join("\n");

  const meta = {
    [sidDoneState]: { sid: sidDoneState, agent: "workbuddy", state: "run", startedAt: todayStart - 10 * 3600000, lastAt: todayStart + 605 * 60000, rounds: [{ n: 1, at: todayStart - 10 * 3600000, ask: "昨天", said: "昨完" }, { n: 2, at: todayStart + 600 * 60000, ask: "今天继续", said: "今天做" }] },
    [sidDoneNote]: { sid: sidDoneNote, agent: "claude", state: "run", startedAt: todayStart - 9 * 3600000, lastAt: todayStart + 615 * 60000, rounds: [{ n: 1, at: todayStart - 9 * 3600000, ask: "昨天2", said: "昨完2" }, { n: 2, at: todayStart + 610 * 60000, ask: "今天继续2", said: "今天做2" }] },
    [sidBoundFinish]: { sid: sidBoundFinish, agent: "workbuddy", state: "run", startedAt: todayStart - 8 * 3600000, lastAt: todayStart + 625 * 60000, rounds: [{ n: 1, at: todayStart - 8 * 3600000, ask: "昨天绑定", said: "昨完3" }, { n: 2, at: todayStart + 620 * 60000, ask: "今天激活", said: "今天做3" }] },
    [sidOldUntracked]: { sid: sidOldUntracked, agent: "qoder", state: "run", startedAt: todayStart - 70 * 3600000, lastAt: todayStart + 635 * 60000, rounds: [{ n: 1, at: todayStart - 70 * 3600000, ask: "三天前", said: "旧" }, { n: 2, at: todayStart + 630 * 60000, ask: "今天再问", said: "新" }] },
    [sidOvernight]: { sid: sidOvernight, agent: "codex", state: "wait", startedAt: todayStart - 20 * 60000, lastAt: todayStart + 10 * 60000, rounds: [{ n: 1, at: todayStart - 20 * 60000, ask: "跨夜", said: "继续中" }] },
  };

  const todayList = [
    { sid: sidDoneState, agent: "workbuddy", min: 5, segs: [[600, 605]], title: "状态已完" },
    { sid: sidDoneNote, agent: "claude", min: 5, segs: [[610, 615]], title: "仅笔记完" },
    { sid: sidBoundFinish, agent: "workbuddy", min: 5, segs: [[620, 625]], title: "绑定激活" },
    { sid: sidOldUntracked, agent: "qoder", min: 5, segs: [[630, 635]], title: "三天前激活" },
    { sid: sidOvernight, agent: "codex", min: 10, segs: [[0, 10]], title: "跨夜未完" },
  ];
  const yList = [
    { sid: sidOvernight, agent: "codex", min: 15, segs: [[1420, 1435]], title: "跨夜未完" },
  ];

  const p = makeVaultPlugin({
    files: { [yFile]: yText, [tFile]: "", [`日记/${threeDaysAgo}.md`]: "- DONE 旧\n" },
    meta,
    summaryByDay: { [today]: { list: todayList }, [yesterday]: { list: yList } },
    cfg: {
      ...cfg,
      autoLogState: {
        [yesterday]: {
          [sidDoneState]: { key: "🤖 前日状态已完", label: "🤖 前日状态已完", blockId: "wb-d1", status: "done", archivedDone: true, doneEndMs: todayStart - 9 * 3600000 },
          [sidDoneNote]: { key: "🤖 前日仅笔记完", label: "🤖 前日仅笔记完", blockId: "wb-d2", status: "doing" },
          [sidBoundFinish]: { key: "绑定完成任务", label: "绑定完成任务", skip: true, bound: true, status: "done", archivedDone: true, doneEndMs: todayStart - 7 * 3600000 },
          [sidOvernight]: { key: "🤖 跨夜未完任务", label: "🤖 跨夜未完任务", blockId: "codex-over", status: "doing" },
        },
      },
    },
  });

  const al = new AutoLog(p);
  al.nowMin = () => 636;
  al.ask = async (items) => new Map(items.map(({ x }) => [x.sid, { label: `今日-${x.title}`, slug: "reactivated", summary: "今天更新", matchKey: null, done: false, todos: [], skip: false }]));

  await al.run({ manual: true });
  const todayOut = p._store[tFile];
  const yOut = p._store[yFile];

  assert.ok(todayOut.includes("今日-状态已完"), `sidDoneState should land in today:\n${todayOut}`);
  assert.ok(todayOut.includes("今日-仅笔记完"), `sidDoneNote should land in today:\n${todayOut}`);
  assert.ok(todayOut.includes("今日-绑定激活"), `sidBoundFinish should land in today:\n${todayOut}`);
  assert.ok(todayOut.includes("今日-三天前激活"), `sidOldUntracked should land in today:\n${todayOut}`);
  assert.ok(!todayOut.includes("今日-跨夜未完") && todayOut.includes(`[[${yesterday}#^codex-over|跨夜未完任务]]`), "genuine overnight session must not duplicate as a new task into today");
  assert.ok(yOut.includes("**跨夜未完任务**") && yOut.includes("⏱ 23:40–00:10"), `overnight session stays in yesterday:\n${yOut}`);
  // Today's reactivated entry should use today's segment clock (10:00-10:05), not yesterday's 14:00
  assert.ok(todayOut.includes("**今日-状态已完**") && todayOut.includes("⏱ 10:00–10:05"), `today's clock expected:\n${todayOut}`);
});

test("JournalSync reopens client-archived DONE tasks on unarchive while respecting manual DONE locks", async () => {
  const cfg = deepMerge(DEFAULTS, {});
  const today = dayKeyToday(cfg);
  const sidArch = "wb-link-arch-1";
  const sidManual = "wb-link-manual-2";
  const notePath = `日记/${today}.md`;

  const initial = [
    `- DOING 绑定工作任务 ^wb-aaaaaaaaaa`,
    `\t- 🔗 [WorkBuddy：绑定工作任务](workbuddy://chat/${sidArch})`,
    `- DOING 手动完成任务 ^wb-bbbbbbbbbb`,
    `\t- 🔗 [WorkBuddy：手动完成任务](workbuddy://chat/${sidManual})`,
  ].join("\n");

  const meta = {
    [sidArch]: { sid: sidArch, agent: "workbuddy", state: "wait", lastAt: Date.now() - 60000, rounds: [{ n: 1, ask: "一", said: "第一轮结果" }], archived: true },
    [sidManual]: { sid: sidManual, agent: "workbuddy", state: "run", lastAt: Date.now(), rounds: [{ n: 1, ask: "手", said: "手动" }], archived: false },
  };
  const p = makeVaultPlugin({ files: { [notePath]: initial }, meta, cfg });
  const sync = new JournalSync(p);

  // 1. Client archive completes sidArch via finish() -> keeps ^wb-aaaaaaaaaa during 10m grace period, cleans after 10m, sets archivedDone
  const t0 = Date.now();
  let text = sync.keywords(initial, null, { now: t0 });
  assert.ok(text.startsWith("- DONE "), `expected DONE after archive:\n${text}`);
  assert.ok(text.includes("^wb-aaaaaaaaaa"), "completed ID preserved during 10m grace window");
  assert.equal(p.settings.autoLogState[today][sidArch].archivedDone, true);
  const expired = sync.keywords(text, null, { now: t0 + 11 * 60 * 1000 });
  assert.ok(!expired.includes("^wb-aaaaaaaaaa"), "completed ID cleaned after 10m grace period");
  text = expired;

  // 2. Manual DONE lock on sidManual
  p._store[notePath] = text;
  await applyStatusChoice(p, { path: notePath, raw: text.split("\n").find((l) => l.includes("手动完成任务")) }, "DONE");
  text = p._store[notePath];
  assert.ok(text.includes("- DONE 手动完成任务"));

  // 3. Unarchive sidArch and resume running with round 2
  p.usage.meta.get(sidArch).archived = false;
  p.usage.meta.get(sidArch).state = "run";
  p.usage.meta.get(sidArch).lastAt = Date.now();
  p.usage.meta.get(sidArch).rounds.push({ n: 2, ask: "二", said: "第二轮结果" });
  p.usage.meta.get(sidArch).state = "wait";
  p.usage.meta.get(sidArch).lastText = "第二轮结果";

  sync._reopenedInPass = false;
  text = sync.keywords(text);
  if (sync._reopenedInPass) text = sync.results(text);

  assert.ok(text.includes("- TOREVIEW "), `expected reopened task:\n${text}`);
  assert.ok(text.includes("^wb-aaaaaaaaaa"), `expected restored blockId:\n${text}`);
  assert.ok(text.includes("第二轮结果"), `expected round 2 written:\n${text}`);
  assert.ok(text.includes("- DONE 手动完成任务"), "manual DONE task must never reopen");
});

test("multi-session linked task and organizeJournal-archived linked task reopen when unarchived", () => {
  const cfg = deepMerge(DEFAULTS, {});
  const today = dayKeyToday(cfg);
  const s1 = "11111111-2222-4333-8444-555555555551";
  const s2 = "wb-multi-session-2";
  const sOrg = "22222222-3333-4444-8555-666666666662";
  const now = Date.now();
  const note = [
    `- DOING 联合任务 ^ad-multi12345`,
    `\t- 🔗 [Codex](codex://threads/${s1})`,
    `\t- 🔗 [WorkBuddy](workbuddy://chat/${s2})`,
    `- DOING 整理归档任务 ^ad-org1234567`,
    `\t- 🔗 [Claude](claude://resume?session=${sOrg})`,
  ].join("\n");

  const meta = {
    [s1]: { sid: s1, agent: "codex", state: "wait", lastAt: now - 120000, rounds: [{ n: 1, ask: "1", said: "r1" }], archived: true },
    [s2]: { sid: s2, agent: "workbuddy", state: "wait", lastAt: now - 60000, rounds: [{ n: 1, ask: "2", said: "r2" }], archived: true },
    [sOrg]: { sid: sOrg, agent: "claude", state: "wait", lastAt: now - 30000, rounds: [{ n: 1, ask: "3", said: "r3" }], archived: true },
  };
  const p = makeVaultPlugin({ files: { [`日记/${today}.md`]: note }, meta, cfg });
  const sync = new JournalSync(p);

  // Finish multi-session task via JournalSync.keywords() -> both s1 and s2 get archivedDone: true
  let out = sync.keywords(note);
  assert.ok(out.includes("- DONE 19:") || out.includes("- DONE "), out);
  assert.equal(p.settings.autoLogState[today][s1].archivedDone, true);
  assert.equal(p.settings.autoLogState[today][s2].archivedDone, true);

  // Unarchive s1 while s2 stays archived -> task reopens
  p.usage.meta.get(s1).archived = false;
  p.usage.meta.get(s1).state = "run";
  out = sync.keywords(out);
  assert.ok(/^- DOING .*联合任务 \^ad-multi12345/m.test(out), `expected multi-session task to reopen when s1 unarchives:\n${out}`);

  // Archive s1 again -> back to DONE (ID retained within 10m grace), then unarchive s2 (bottom link) -> also reopens
  p.usage.meta.get(s1).archived = true;
  p.usage.meta.get(s1).state = "wait";
  out = sync.keywords(out, null, { now });
  assert.ok(/^- DONE .*联合任务 \^ad-multi12345$/m.test(out), `expected DONE (with ID retained during grace) when both archived again:\n${out}`);
  p.usage.meta.get(s2).archived = false;
  p.usage.meta.get(s2).state = "run";
  out = sync.keywords(out, null, { now: now + 1000 });
  assert.ok(/^- DOING .*联合任务 \^ad-multi12345/m.test(out), `expected multi-session task to reopen when s2 unarchives:\n${out}`);

  // Simulate organizeJournal propagating archivedDone onto a 🔗-linked session (even with rec.skip=true)
  const orgNote = [
    `- DOING 整理归档任务 ^ad-org1234567`,
    `\t- 🔗 [Claude](claude://resume?session=${sOrg})`,
  ].join("\n");
  const plan = planJournal(orgNote, {
    tracked: new Map([["ad-org1234567", new Set([sOrg])]]),
    archived: new Set([sOrg]),
  });
  const orgDone = plan.done.find((e) => e.text.includes("整理归档任务"));
  assert.equal(orgDone?.archivedDone, true);
  let orgOut = renderJournal(plan);
  p.settings.autoLogState[today][sOrg] = { skip: true, bound: true, blockId: "ad-org1234567", status: "done", archivedDone: true };

  // Unarchive sOrg -> JournalSync reopens it
  p.usage.meta.get(sOrg).archived = false;
  p.usage.meta.get(sOrg).state = "run";
  orgOut = sync.keywords(orgOut);
  assert.ok(/^- DOING .*整理归档任务 \^ad-org1234567/m.test(orgOut), `expected organizeJournal-archived linked task to reopen:\n${orgOut}`);
});

test("parseAntigravityAnnotation parses top-level title/archived accurately and ignores nested or quoted false positives", () => {
  const real = parseAntigravityAnnotation(
    'title:"无锡高三英语阅读教学讲义"  archived:true  archival_status_timestamp:{seconds:1795929337  nanos:481358000}  plan_execute:true',
  );
  assert.deepEqual(real, { title: "无锡高三英语阅读教学讲义", archived: true });

  const quotedArchived = parseAntigravityAnnotation(
    'title:"Fix archived:true bug" last_user_view_time:{seconds:1795929337}',
  );
  assert.deepEqual(quotedArchived, { title: "Fix archived:true bug", archived: false });

  const nestedIgnored = parseAntigravityAnnotation(
    'title:"Main Title" side_question_titles:{key:"sub-1" value:"Sub Title"} nested:{archived:true title:"Wrong Title"} archived:false',
  );
  assert.deepEqual(nestedIgnored, { title: "Main Title", archived: false });

  const escapesAndConcat = parseAntigravityAnnotation(
    '# comment\ntitle: "Foo \\"Bar\\" \\\\ " "\\344\\270\\255\\346\\226\\207"\narchived: 1\n',
  );
  assert.deepEqual(escapesAndConcat, { title: 'Foo "Bar" \\ 中文', archived: true });
});

test("Antigravity annotations pbtxt drives archive/unarchive, DONE status, hidden(), and clientTitle end-to-end", async () => {
  assert.ok(USAGE_CACHE_VERSION >= 28);
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-agy-ann-"));
  const origHome = process.env.HOME;
  const origUserProfile = process.env.USERPROFILE;
  try {
    process.env.HOME = tmpHome;
    if (process.platform === "win32") process.env.USERPROFILE = tmpHome;

    const sidArch = "8da18642-c5d1-4e40-9b80-376a98caaf1c";
    const sidCli = "cli18642-c5d1-4e40-9b80-376a98caaf1d";
    const sidPlaceholder = "ph018642-c5d1-4e40-9b80-376a98caaf1e";
    const sidNoAnn = "no018642-c5d1-4e40-9b80-376a98caaf1f";

    const writeTranscript = (baseDir, sid, promptText) => {
      const logDir = path.join(baseDir, "brain", sid, ".system_generated", "logs");
      fs.mkdirSync(logDir, { recursive: true });
      const now = Date.now();
      const lines = [
        { type: "USER_INPUT", step_index: 0, created_at: new Date(now - 120000).toISOString(), content: promptText },
        { type: "PLANNER_RESPONSE", step_index: 1, status: "DONE", created_at: new Date(now - 60000).toISOString(), content: "已完成核查。" },
      ];
      fs.writeFileSync(path.join(logDir, "transcript.jsonl"), lines.map((x) => JSON.stringify(x)).join("\n") + "\n");
    };

    const ideDir = path.join(tmpHome, ".gemini", "antigravity");
    const cliDir = path.join(tmpHome, ".gemini", "antigravity-cli");
    fs.mkdirSync(path.join(ideDir, "annotations"), { recursive: true });
    fs.mkdirSync(path.join(cliDir, "annotations"), { recursive: true });

    writeTranscript(ideDir, sidArch, "制作高三高二英语教学套件");
    writeTranscript(cliDir, sidCli, "Run CLI build check");
    writeTranscript(ideDir, sidPlaceholder, "Fallback prompt title for placeholder");
    writeTranscript(ideDir, sidNoAnn, "Fallback prompt title without annotation");

    const archAnnPath = path.join(ideDir, "annotations", `${sidArch}.pbtxt`);
    fs.writeFileSync(archAnnPath, 'title:"无锡高三英语阅读教学讲义"  archived:true  archival_status_timestamp:{seconds:1795929337  nanos:481358000}  plan_execute:true\n');
    fs.writeFileSync(path.join(cliDir, "annotations", `${sidCli}.pbtxt`), 'title:"CLI Task"\n');
    fs.writeFileSync(path.join(ideDir, "annotations", `${sidPlaceholder}.pbtxt`), 'title:"New chat"\n');

    const settings = deepMerge(DEFAULTS, {});
    const usage = new AgentUsage({ cfg: settings, settings });
    await usage.scan({ force: true });

    assert.equal(usage.isArchived(sidArch), true);
    assert.equal(usage.meta.get(sidArch)?.archived, true);
    assert.equal(usage.hidden(sidArch), true);
    assert.equal(usage.meta.get(sidArch)?.title, "无锡高三英语阅读教学讲义");
    assert.equal(usage.hasClientTitle(sidArch), true);

    assert.equal(usage.meta.get(sidCli)?.title, "CLI Task");
    assert.equal(usage.hasClientTitle(sidCli), true);
    assert.equal(usage.isArchived(sidCli), false);

    assert.equal(usage.hasClientTitle(sidPlaceholder), false);
    assert.equal(usage.meta.get(sidPlaceholder)?.title, "Fallback prompt title for placeholder");
    assert.equal(usage.hasClientTitle(sidNoAnn), false);
    assert.equal(usage.meta.get(sidNoAnn)?.title, "Fallback prompt title without annotation");

    const al = new AutoLog({ settings, usage });
    const sync = new JournalSync({ settings, usage });
    assert.equal(al.archived().has(sidArch), true);
    assert.equal(sync.archived(sidArch), true);
    assert.equal(
      suggestedStatus(settings, usage, `- PAUSED 英语教学套件\n\t- 🔗 [Antigravity](antigravity://open) \`${sidArch}\``, 0),
      "DONE",
    );

    const today = dayKeyToday(settings);
    const note = `- PAUSED 01:34-13:07 kami -> 制作高三高二英语教学套件 ^agy-test1234\n\t- 🔗 [Antigravity：制作高三高二英语教学套件](antigravity://open) \`${sidArch}\`\n`;
    const p = makeVaultPlugin({ files: { [`日记/${today}.md`]: note }, cfg: settings });
    p.usage = usage;
    const realSync = new JournalSync(p);
    const syncedOut = realSync.keywords(note);
    assert.match(syncedOut, /^- DONE .*制作高三高二英语教学套件/m);

    // Unarchive and rename in pbtxt -> clears archived state and updates title
    fs.writeFileSync(archAnnPath, 'title:"改名后的讲义"  archived:false\n');
    await usage.readCodexArchived({ force: true });
    assert.equal(usage.isArchived(sidArch), false);
    assert.equal(usage.meta.get(sidArch)?.archived, false);
    assert.equal(usage.hidden(sidArch), false);
    assert.equal(usage.meta.get(sidArch)?.title, "改名后的讲义");
    assert.equal(usage.titles.get(sidArch), "改名后的讲义");

    // Re-archive then delete pbtxt -> deletion clears archived state
    fs.writeFileSync(archAnnPath, 'title:"再次归档"  archived:true\n');
    await usage.readCodexArchived({ force: true });
    assert.equal(usage.isArchived(sidArch), true);
    fs.unlinkSync(archAnnPath);
    await usage.readCodexArchived({ force: true });
    assert.equal(usage.isArchived(sidArch), false);
    assert.equal(usage.meta.get(sidArch)?.archived, false);
  } finally {
    if (origHome === undefined) delete process.env.HOME; else process.env.HOME = origHome;
    if (origUserProfile === undefined) delete process.env.USERPROFILE; else process.env.USERPROFILE = origUserProfile;
    fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test("Desktop SQLite incremental scan (since = now - 60s) detects archive, unarchive, and rename across Orca, Hermes, Qoder, OpenCode, QwenWork, T3 Code, Cindy, and MiniMax", async () => {
  const tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), "ad-desktop-inc-"));
  const envKeys = [
    "HOME", "USERPROFILE", "APPDATA", "XDG_CONFIG_HOME",
    "HERMES_HOME", "MINIMAX_DATA_DIR", "MAVIS_DATA_DIR",
    "T3_DATA_DIR", "T3_STATE_DIR", "QWENWORK_HOME",
    "CINDY_DATA_DIR", "XDT_USER_DATA_DIR", "ORCA_DATA_DIR", "ORCA_USER_DATA_DIR",
  ];
  const savedEnv = Object.fromEntries(envKeys.map((k) => [k, process.env[k]]));
  const sqlite = resolveSqliteBinary();
  const runSql = (db, sql) => {
    fs.mkdirSync(path.dirname(db), { recursive: true });
    execFileSync(sqlite, [db, sql], { stdio: "pipe" });
  };
  try {
    for (const k of envKeys) delete process.env[k];
    process.env.HOME = tmpHome;
    if (process.platform === "win32") {
      process.env.USERPROFILE = tmpHome;
      process.env.APPDATA = path.join(tmpHome, "AppData", "Roaming");
    }
    if (process.platform === "linux") process.env.XDG_CONFIG_HOME = path.join(tmpHome, ".config");

    const now = Date.now();
    const twoHoursAgo = now - 2 * 3600 * 1000;
    const twoHoursAgoSec = Math.floor(twoHoursAgo / 1000);
    const twoHoursIso = new Date(twoHoursAgo).toISOString();

    const userDataBase = process.platform === "darwin"
      ? path.join(tmpHome, "Library", "Application Support")
      : process.platform === "win32"
        ? path.join(tmpHome, "AppData", "Roaming")
        : path.join(tmpHome, ".config");

    // 1. Orca
    const orcaDb = path.join(userDataBase, "orca", "agent-session-domain.db");
    const orcaSid = "orca-inc-1";
    const mkOrcaRec = (name, extra = {}) => JSON.stringify({
      conversationName: name,
      createdAt: twoHoursAgo,
      updatedAt: twoHoursAgo,
      lastTurn: { at: twoHoursAgo, state: "idle", outcome: "success" },
      ...extra,
    }).replace(/'/g, "''");
    runSql(orcaDb, `
      CREATE TABLE agent_session_records (session_id TEXT PRIMARY KEY, record_json TEXT);
      CREATE TABLE journal_items (item_id TEXT, session_id TEXT, epoch TEXT, kind TEXT, message_role TEXT, hidden INTEGER, root INTEGER, subagent_row INTEGER, ordinal INTEGER, sequence INTEGER, sequence_index INTEGER, turn_completed_at INTEGER, live_work INTEGER, lifecycle_state TEXT, payload_json TEXT);
      INSERT INTO agent_session_records VALUES ('${orcaSid}', '${mkOrcaRec("Orca Initial")}');
      INSERT INTO journal_items VALUES ('oi-1', '${orcaSid}', '', 'message', 'user', 0, 1, 0, 1, 1, 1, ${twoHoursAgo}, 0, 'completed', '${JSON.stringify({ observedAt: twoHoursAgo, body: { role: "user", kind: "message", blocks: [{ type: "text", text: "Orca task" }] } }).replace(/'/g, "''")}');
    `);

    // 2. Hermes
    const hermesDb = path.join(tmpHome, ".hermes", "state.db");
    const hermesSid = "hermes-inc-1";
    runSql(hermesDb, `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, cwd TEXT, parent_session_id TEXT, model TEXT, source TEXT, started_at REAL, ended_at REAL, end_reason TEXT, last_activity_at REAL, archived INTEGER, hidden INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER, message_count INTEGER);
      CREATE TABLE messages (id INTEGER PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, tool_calls TEXT, tool_name TEXT, timestamp REAL, finish_reason TEXT, active INTEGER, compacted INTEGER);
      INSERT INTO sessions VALUES ('${hermesSid}', 'Hermes Initial', '${tmpHome.replace(/'/g, "''")}', '', 'hermes-3', 'cli', ${twoHoursAgoSec}, ${twoHoursAgoSec}, 'stop', ${twoHoursAgoSec}, 0, 0, 10, 20, 0, 0, 1);
      INSERT INTO messages VALUES (1, '${hermesSid}', 'user', 'Hermes prompt', NULL, NULL, ${twoHoursAgoSec}, 'stop', 1, 0);
    `);

    // 3. Qoder (both with archived_at and verified compatible)
    const qoderDb = path.join(userDataBase, "com.qoder.app.stable", "main.sqlite");
    const qoderSid = "qoder-inc-1";
    runSql(qoderDb, `
      CREATE TABLE chat_sessions (session_id TEXT PRIMARY KEY, title TEXT, cwd TEXT, owner_session_id TEXT, model TEXT, created_at INTEGER, updated_at INTEGER, archived INTEGER, archived_at INTEGER, deleted_at INTEGER);
      CREATE TABLE chat_session_messages (session_id TEXT, message_id TEXT, sequence INTEGER, status TEXT, payload_json TEXT, created_at INTEGER, updated_at INTEGER);
      INSERT INTO chat_sessions VALUES ('${qoderSid}', 'Qoder Initial', '${tmpHome.replace(/'/g, "''")}', '', 'qoder-1', ${twoHoursAgo}, ${twoHoursAgo}, 0, NULL, NULL);
      INSERT INTO chat_session_messages VALUES ('${qoderSid}', 'qm1', 1, 'completed', '${JSON.stringify({ role: "user", content: "Qoder prompt", createdAt: twoHoursAgo }).replace(/'/g, "''")}', ${twoHoursAgo}, ${twoHoursAgo});
    `);

    // 4. OpenCode + QwenWork (also tests timestamped placeholder title filtering)
    const ocDb = path.join(tmpHome, ".local", "share", "opencode", "opencode.db");
    const ocSid = "oc-inc-1";
    runSql(ocDb, `
      CREATE TABLE session_v2 (id TEXT PRIMARY KEY, title TEXT, directory TEXT, parent_id TEXT, model TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_busy INTEGER, time_idle INTEGER, idle_outcome TEXT);
      CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, type TEXT, seq INTEGER, time_created INTEGER, time_updated INTEGER, data TEXT);
      CREATE TABLE session_part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      INSERT INTO session_v2 VALUES ('${ocSid}', 'OpenCode Initial', '${tmpHome.replace(/'/g, "''")}', '', 'opencode-1', ${twoHoursAgo}, ${twoHoursAgo}, NULL, 0, 0, '');
      INSERT INTO session_message VALUES ('om1', '${ocSid}', 'user', 1, ${twoHoursAgo}, ${twoHoursAgo}, '${JSON.stringify({ role: "user" })}');
      INSERT INTO session_part VALUES ('op1', 'om1', '${ocSid}', 0, 'text', ${twoHoursAgo}, ${twoHoursAgo}, '${JSON.stringify({ type: "text", text: "OpenCode prompt" })}');
    `);

    const qwDb = path.join(tmpHome, ".qwenworkcn", ".harness", "flash-cli", "qwenwork", "qwenwork.db");
    const qwSid = "qw-inc-1";
    runSql(qwDb, `
      CREATE TABLE session (id TEXT PRIMARY KEY, title TEXT, directory TEXT, parent_id TEXT, model TEXT, time_created INTEGER, time_updated INTEGER, time_archived INTEGER, time_busy INTEGER, time_idle INTEGER, idle_outcome TEXT);
      CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, ordinal INTEGER, type TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
      INSERT INTO session VALUES ('${qwSid}', 'New session - 2026-11-18T19:53:00.594Z', '${tmpHome.replace(/'/g, "''")}', '', 'qwen-1', ${twoHoursAgo}, ${twoHoursAgo}, NULL, 0, 0, '');
      INSERT INTO message VALUES ('qm1', '${qwSid}', ${twoHoursAgo}, ${twoHoursAgo}, '${JSON.stringify({ role: "user" })}');
      INSERT INTO part VALUES ('qp1', 'qm1', '${qwSid}', 0, 'text', ${twoHoursAgo}, ${twoHoursAgo}, '${JSON.stringify({ type: "text", text: "QwenWork actual prompt" })}');
    `);

    // 5. T3 Code v2
    const t3Db = path.join(tmpHome, ".t3", "userdata", "statev2.sqlite");
    const t3Sid = "t3-inc-1";
    runSql(t3Db, `
      CREATE TABLE orchestration_v2_projection_threads (thread_id TEXT PRIMARY KEY, project_id TEXT, title TEXT, payload_json TEXT, created_at TEXT, updated_at TEXT, archived_at TEXT, deleted_at TEXT);
      CREATE TABLE projection_projects (project_id TEXT PRIMARY KEY, workspace_root TEXT);
      CREATE TABLE orchestration_v2_projection_provider_turns (provider_turn_id TEXT, thread_id TEXT, run_attempt_id TEXT, ordinal INTEGER, status TEXT, completed_at TEXT, payload_json TEXT);
      CREATE TABLE orchestration_v2_projection_run_attempts (attempt_id TEXT PRIMARY KEY, run_id TEXT);
      CREATE TABLE orchestration_v2_projection_runs (run_id TEXT, thread_id TEXT, ordinal INTEGER, status TEXT, payload_json TEXT, requested_at TEXT, completed_at TEXT);
      CREATE TABLE orchestration_v2_projection_messages (message_id TEXT, thread_id TEXT, run_id TEXT, role TEXT, streaming INTEGER, created_at TEXT, updated_at TEXT, payload_json TEXT, search_text TEXT);
      INSERT INTO orchestration_v2_projection_threads VALUES ('${t3Sid}', 'p1', 'T3 Initial', '${JSON.stringify({ worktreePath: tmpHome }).replace(/'/g, "''")}', '${twoHoursIso}', '${twoHoursIso}', NULL, NULL);
      INSERT INTO orchestration_v2_projection_messages VALUES ('tm1', '${t3Sid}', 'run1', 'user', 0, '${twoHoursIso}', '${twoHoursIso}', '${JSON.stringify({ text: "T3 prompt" }).replace(/'/g, "''")}', 'T3 prompt');
    `);

    // 6. Cindy
    const cindyDb = path.join(userDataBase, "Cindy", "cindy-main.db");
    const cindySid = "cindy-inc-1";
    runSql(cindyDb, `
      CREATE TABLE sessions (id TEXT PRIMARY KEY, title TEXT, working_dir TEXT, project_dir TEXT, worktree_path TEXT, model TEXT, status TEXT, created_at INTEGER, updated_at INTEGER, deleted_at INTEGER, hidden_at INTEGER, last_activity_at INTEGER, active_turn_started_at INTEGER, last_turn_ended_at INTEGER);
      CREATE TABLE messages (id TEXT PRIMARY KEY, session_id TEXT, role TEXT, content TEXT, created_at INTEGER, rewind_at INTEGER);
      INSERT INTO sessions VALUES ('${cindySid}', 'Cindy Initial', '${tmpHome.replace(/'/g, "''")}', '', '', 'cindy-1', 'active', ${twoHoursAgo}, ${twoHoursAgo}, NULL, NULL, ${twoHoursAgo}, 0, ${twoHoursAgo});
      INSERT INTO messages VALUES ('cm1', '${cindySid}', 'user', 'Cindy prompt', ${twoHoursAgo}, NULL);
    `);

    // 7. MiniMax
    const mmDb = path.join(tmpHome, ".minimax", "v2", "sqlite", "runtime-state.sqlite");
    const mmSid = "mm-inc-1";
    runSql(mmDb, `
      CREATE TABLE local_runtime_sessions (session_id TEXT PRIMARY KEY, title TEXT, workspace_dir TEXT, project_workspace_dir TEXT, project_id TEXT, parent_session_id TEXT, runtime TEXT, session_type TEXT, status TEXT, archived INTEGER, visibility TEXT, created_at_ms INTEGER, updated_at_ms INTEGER, error_message TEXT);
      CREATE TABLE local_runtime_projects (project_id TEXT PRIMARY KEY, workspace_dir TEXT);
      CREATE TABLE local_runtime_message_rows (id INTEGER PRIMARY KEY, msg_id TEXT, session_id TEXT, role TEXT, turn_id TEXT, created_at_ms INTEGER, data_json TEXT);
      CREATE TABLE local_runtime_token_usage (id INTEGER PRIMARY KEY, session_id TEXT, turn_id TEXT, model TEXT, ts INTEGER, input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER);
      INSERT INTO local_runtime_sessions VALUES ('${mmSid}', 'MiniMax Initial', '${tmpHome.replace(/'/g, "''")}', '', '', '', 'desktop', 'chat', 'idle', 0, 'visible', ${twoHoursAgo}, ${twoHoursAgo}, '');
      INSERT INTO local_runtime_message_rows VALUES (1, 'mm-m1', '${mmSid}', 'user', 't1', ${twoHoursAgo}, '${JSON.stringify({ role: "user", content: "MiniMax prompt" }).replace(/'/g, "''")}');
    `);

    const settings = deepMerge(DEFAULTS, { fullHistoryDays: 14 });
    const usage = new AgentUsage({ cfg: settings, settings, historyAgents: ["orca", "hermes", "qoder", "opencode", "qwenwork", "t3code", "cindy", "minimax"] });
    await usage.scan({ force: true });

    const allSids = [orcaSid, hermesSid, qoderSid, ocSid, qwSid, t3Sid, cindySid, mmSid];
    for (const sid of allSids) {
      assert.equal(usage.meta.has(sid), true, `${sid} discovered on initial scan`);
      assert.equal(usage.isArchived(sid), false, `${sid} initially unarchived`);
    }
    assert.equal(usage.hasClientTitle(qwSid), false, "QwenWork timestamped 'New session - <ISO>' is filtered as placeholder");
    assert.equal(usage.meta.get(qwSid)?.title, "QwenWork actual prompt");

    // Archive all 8 WITHOUT touching message timestamps, then run incremental readDesktopDatabases(since = now - 60s)
    const archNow = Date.now();
    const archIso = new Date(archNow).toISOString();
    runSql(orcaDb, `UPDATE agent_session_records SET record_json = '${mkOrcaRec("Orca Initial", { archived: true, archivedAt: archNow, updatedAt: archNow })}' WHERE session_id = '${orcaSid}';`);
    runSql(hermesDb, `UPDATE sessions SET archived = 1 WHERE id = '${hermesSid}';`);
    runSql(qoderDb, `UPDATE chat_sessions SET archived = 1, archived_at = ${archNow} WHERE session_id = '${qoderSid}';`);
    runSql(ocDb, `UPDATE session_v2 SET time_archived = ${archNow} WHERE id = '${ocSid}';`);
    runSql(qwDb, `UPDATE session SET time_archived = ${archNow} WHERE id = '${qwSid}';`);
    runSql(t3Db, `UPDATE orchestration_v2_projection_threads SET archived_at = '${archIso}' WHERE thread_id = '${t3Sid}';`);
    runSql(cindyDb, `UPDATE sessions SET status = 'archived' WHERE id = '${cindySid}';`);
    runSql(mmDb, `UPDATE local_runtime_sessions SET archived = 1 WHERE session_id = '${mmSid}';`);

    usage.dirty = false;
    await usage.readDesktopDatabases({ floor: archNow - 60000, onlyAgent: "", strictSince: false, touched: new Set() });
    for (const sid of allSids) {
      assert.equal(usage.isArchived(sid), true, `${sid} archive detected in 60s incremental scan`);
      assert.equal(usage.meta.get(sid)?.archived, true, `${sid} meta.archived updated in 60s incremental scan`);
    }
    assert.equal(usage.dirty, true);

    // Unarchive AND rename all 8 (again without bumping message/updated timestamps) -> incremental scan clears archived & updates title
    runSql(orcaDb, `UPDATE agent_session_records SET record_json = '${mkOrcaRec("Orca Renamed")}' WHERE session_id = '${orcaSid}';`);
    runSql(hermesDb, `UPDATE sessions SET archived = 0, title = 'Hermes Renamed' WHERE id = '${hermesSid}';`);
    runSql(qoderDb, `UPDATE chat_sessions SET archived = 0, archived_at = NULL, title = 'Qoder Renamed' WHERE session_id = '${qoderSid}';`);
    runSql(ocDb, `UPDATE session_v2 SET time_archived = NULL, title = 'OpenCode Renamed' WHERE id = '${ocSid}';`);
    runSql(qwDb, `UPDATE session SET time_archived = NULL, title = 'QwenWork Renamed' WHERE id = '${qwSid}';`);
    runSql(t3Db, `UPDATE orchestration_v2_projection_threads SET archived_at = NULL, title = 'T3 Renamed' WHERE thread_id = '${t3Sid}';`);
    runSql(cindyDb, `UPDATE sessions SET status = 'active', title = 'Cindy Renamed' WHERE id = '${cindySid}';`);
    runSql(mmDb, `UPDATE local_runtime_sessions SET archived = 0, title = 'MiniMax Renamed' WHERE session_id = '${mmSid}';`);

    usage.dirty = false;
    await usage.readDesktopDatabases({ floor: archNow - 60000, onlyAgent: "", strictSince: false, touched: new Set() });
    const expectedTitles = {
      [orcaSid]: "Orca Renamed",
      [hermesSid]: "Hermes Renamed",
      [qoderSid]: "Qoder Renamed",
      [ocSid]: "OpenCode Renamed",
      [qwSid]: "QwenWork Renamed",
      [t3Sid]: "T3 Renamed",
      [cindySid]: "Cindy Renamed",
      [mmSid]: "MiniMax Renamed",
    };
    for (const sid of allSids) {
      assert.equal(usage.isArchived(sid), false, `${sid} unarchive detected in 60s incremental scan`);
      assert.equal(usage.meta.get(sid)?.archived, false, `${sid} meta.archived cleared in 60s incremental scan`);
      assert.equal(usage.meta.get(sid)?.title, expectedTitles[sid], `${sid} rename detected in 60s incremental scan`);
    }
    assert.equal(usage.dirty, true);
  } finally {
    for (const k of envKeys) {
      if (savedEnv[k] === undefined) delete process.env[k];
      else process.env[k] = savedEnv[k];
    }
    fs.rmSync(tmpHome, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});

test("Antigravity subagent transcripts link parentSid from step_index=0 SYSTEM_MESSAGE without misclassifying parent", () => {
  const usage = new AgentUsage({ cfg: deepMerge(DEFAULTS, {}), settings: deepMerge(DEFAULTS, {}) });
  const parentSid = "903ba5d4-c871-4743-9837-ad7c57b16921";
  const childSid = "7dbb283b-f431-43e6-aad9-83ee8ff5d708";
  const nowIso = new Date().toISOString();
  const touched = new Set();

  const parentFc = usage.ensureFile(`/Users/u/.gemini/antigravity/brain/${parentSid}/.system_generated/logs/transcript.jsonl`, "antigravity");
  usage.ingestAntigravity(JSON.stringify({
    step_index: 0,
    type: "USER_INPUT",
    created_at: nowIso,
    content: "<USER_REQUEST>\nReview local changes\n</USER_REQUEST>",
  }), parentFc, touched);
  usage.ingestAntigravity(JSON.stringify({
    step_index: 5,
    type: "SYSTEM_MESSAGE",
    created_at: nowIso,
    content: `<SYSTEM_MESSAGE>\n[Message] timestamp=${nowIso} sender=${childSid} priority=MESSAGE_PRIORITY_HIGH content=Review complete\n</SYSTEM_MESSAGE>`,
  }), parentFc, touched);

  assert.equal(usage.isSubagentSession(parentSid), false, "parent receiving child reply SYSTEM_MESSAGE must not be marked subagent");
  assert.equal(parentFc.parentSid, "");

  const childFc = usage.ensureFile(`/Users/u/.gemini/antigravity/brain/${childSid}/.system_generated/logs/transcript.jsonl`, "antigravity");
  usage.ingestAntigravity(JSON.stringify({
    step_index: 0,
    type: "SYSTEM_MESSAGE",
    created_at: nowIso,
    content: `The following is a <SYSTEM_MESSAGE>\n[Message] timestamp=${nowIso} sender=${parentSid} priority=MESSAGE_PRIORITY_HIGH content=Review uncommitted changes\n</SYSTEM_MESSAGE>`,
  }), childFc, touched);
  usage.ingestAntigravity(JSON.stringify({
    step_index: 1,
    type: "PLANNER_RESPONSE",
    status: "DONE",
    created_at: nowIso,
    content: "All checks passed with 0 findings.",
    output_tokens: 42,
    input_tokens: 100,
  }), childFc, touched);

  assert.equal(childFc.parentSid, parentSid);
  assert.equal(childFc.isSubagent, true);
  assert.equal(usage.isSubagentSession(childSid), true);
  assert.equal(usage.meta.get(childSid)?.parentSid, parentSid);
  assert.equal(usage.meta.get(childSid)?.isSubagent, true);
  assert.equal(usage.meta.get(childSid)?.state, "done");
  assert.equal(usage.meta.get(childSid)?.step, "");
});

test("parent archive propagates across unified session layer for all agents without mutating child direct archive flags", () => {
  const usage = new AgentUsage({ cfg: deepMerge(DEFAULTS, {}), settings: deepMerge(DEFAULTS, {}) });
  const settings = deepMerge(DEFAULTS, {});
  const plugin = { settings, usage };
  const al = new AutoLog(plugin);
  const sync = new JournalSync(plugin);

  // 1. Multi-hop chain (grandparent -> parent -> child) via meta.parentSid
  const gpSid = "aaaa0000-0000-4000-8000-000000000001";
  const pSid = "aaaa0000-0000-4000-8000-000000000002";
  const cSid = "aaaa0000-0000-4000-8000-000000000003";
  usage.meta.set(gpSid, { sid: gpSid, agent: "antigravity", state: "wait", archived: false });
  usage.meta.set(pSid, { sid: pSid, agent: "antigravity", state: "wait", parentSid: gpSid, isSubagent: true, archived: false });
  usage.meta.set(cSid, { sid: cSid, agent: "antigravity", state: "wait", parentSid: pSid, isSubagent: true, archived: false });
  usage.markSubagent(pSid, gpSid, true);
  usage.markSubagent(cSid, pSid, true);

  // 2. Claude desktop deskBySid parent link
  const claudeParent = "claude-parent-1";
  const claudeChild = "claude-child-1";
  usage.deskBySid.set(claudeChild, { sid: claudeChild, parentSid: claudeParent });
  usage.archivedClaude.add(claudeParent);
  assert.equal(usage.isArchived(claudeChild), true, "Claude deskBySid child inherits parent archivedClaude");
  assert.equal(al.archived().has(claudeChild), true);
  assert.equal(sync.archived(claudeChild), true);
  usage.archivedClaude.delete(claudeParent);
  assert.equal(usage.isArchived(claudeChild), false, "unarchiving Claude parent clears child");

  // 3. Cursor cursorParents link
  const curParent = "cursor-parent-1";
  const curChild = "cursor-child-1";
  usage.cursorParents.set(curChild, curParent);
  usage.archived.add(curParent);
  assert.equal(usage.isArchived(curChild), true, "Cursor child inherits parent archived");
  assert.equal(al.archived().has(curChild), true);
  usage.archived.delete(curParent);
  assert.equal(usage.isArchived(curChild), false);

  // 4. Codex / DSH / Trae meta.parentSid link
  for (const agent of ["codex", "dsh", "trae"]) {
    const mp = `${agent}-par-1`;
    const mc = `${agent}-chi-1`;
    usage.meta.set(mp, { sid: mp, agent, state: "wait", archived: true });
    usage.meta.set(mc, { sid: mc, agent, state: "wait", parentSid: mp, isSubagent: true, archived: false });
    assert.equal(usage.isArchived(mc), true, `${agent}: child inherits parent archived`);
    assert.equal(usage.meta.get(mc).archived, false, `${agent}: child direct meta.archived stays unmutated`);
    usage.meta.get(mp).archived = false;
    assert.equal(usage.isArchived(mc), false, `${agent}: unarchiving parent clears child`);
  }

  // 5. Grandparent archive propagates 2 hops and clears cleanly
  usage.archived.add(gpSid);
  assert.equal(usage.isArchived(pSid), true);
  assert.equal(usage.isArchived(cSid), true);
  assert.equal(al.archived().has(cSid), true);
  assert.equal(sync.archived(cSid), true);
  assert.equal(suggestedStatus(settings, usage, `- DOING 子代理任务\n\t- 🔗 Antigravity：子代理 \`${cSid}\``, 0), "DONE");
  usage.archived.delete(gpSid);
  assert.equal(usage.isArchived(cSid), false);

  // 6. Parent cycle safety (A <-> B without stack overflow or infinite loop)
  usage.meta.set("cyc-a", { sid: "cyc-a", agent: "codex", parentSid: "cyc-b", archived: false });
  usage.meta.set("cyc-b", { sid: "cyc-b", agent: "codex", parentSid: "cyc-a", archived: false });
  assert.equal(usage.isArchived("cyc-a"), false);
});

test("AutoLog, JournalSync (🔗 & Claude subs), and organizeJournal settle subagents to DONE when parent is archived", async () => {
  const cfg = { dayCutoff: 0, autoLog: true, autoLogMinMinutes: 1 };
  const today = dayKeyToday(cfg);
  const yesterday = dayKey(Date.now() - 86400000, cfg);
  const todayPath = `日记/${today}.md`;
  const yesterdayPath = `日记/${yesterday}.md`;
  const dayStart = startOfDay(Date.now(), cfg);
  const t1 = dayStart + 600 * 60000;

  const parentToday = "11111111-1111-4111-8111-111111111111";
  const childTodayOpen = "22222222-2222-4222-8222-222222222222";
  const childTodayNew = "33333333-3333-4333-8333-333333333333";
  const parentPast = "44444444-4444-4444-8444-444444444444";
  const childPastOpen = "55555555-5555-4555-8555-555555555555";

  const meta = {
    [parentToday]: { sid: parentToday, agent: "antigravity", state: "wait", lastAt: t1 + 300000, rounds: [{ n: 1, at: t1, ask: "主任务", said: "完成" }], archived: false },
    [childTodayOpen]: { sid: childTodayOpen, agent: "antigravity", state: "wait", parentSid: parentToday, isSubagent: true, lastAt: t1 + 300000, rounds: [{ n: 1, at: t1, ask: "子任务", said: "完成" }], archived: false },
    [childTodayNew]: { sid: childTodayNew, agent: "antigravity", state: "wait", parentSid: parentToday, isSubagent: true, lastAt: t1 + 300000, rounds: [{ n: 1, at: t1, ask: "未建项子代理", said: "完成" }], archived: false },
    [parentPast]: { sid: parentPast, agent: "codex", state: "wait", lastAt: t1 - 86400000, archived: true },
    [childPastOpen]: { sid: childPastOpen, agent: "codex", state: "wait", parentSid: parentPast, isSubagent: true, lastAt: t1 - 86400000, archived: false },
  };

  const p = makeVaultPlugin({
    files: {
      [todayPath]: [
        `- DOING 🤖 **主任务** ^ad-main-1`,
        `- DOING 🤖 **已追踪子任务** ^ad-sub-1`,
      ].join("\n"),
      [yesterdayPath]: `- PAUSED 🤖 **昨日子任务** ^ad-past-sub-1\n\t- ⏱ 10:00–10:15 · 共 15m`,
    },
    meta,
    summaryByDay: {
      [today]: {
        list: [
          { sid: parentToday, agent: "antigravity", min: 5, segs: [[600, 605]], title: "主任务" },
          { sid: childTodayOpen, agent: "antigravity", min: 5, segs: [[600, 605]], title: "已追踪子任务" },
          { sid: childTodayNew, agent: "antigravity", min: 5, segs: [[600, 605]], title: "未建项子代理" },
        ],
      },
      [yesterday]: {
        list: [{ sid: childPastOpen, agent: "codex", min: 15, segs: [[600, 615]], title: "昨日子任务" }],
      },
    },
    cfg: {
      ...cfg,
      autoLogState: {
        [today]: {
          [parentToday]: { key: "🤖 **主任务**", label: "🤖 **主任务**", blockId: "ad-main-1", agent: "antigravity", status: "doing" },
          [childTodayOpen]: { key: "🤖 **已追踪子任务**", label: "🤖 **已追踪子任务**", blockId: "ad-sub-1", agent: "antigravity", status: "doing" },
        },
        [yesterday]: {
          [childPastOpen]: { key: "🤖 **昨日子任务**", label: "🤖 **昨日子任务**", blockId: "ad-past-sub-1", agent: "codex", status: "paused" },
        },
      },
    },
  });

  // Wire full AgentUsage parent-inheritance methods onto mock usage
  const realProto = AgentUsage.prototype;
  p.usage.subagentSids = new Set([childTodayOpen, childTodayNew, childPastOpen]);
  p.usage.parentSidOf = realProto.parentSidOf.bind(p.usage);
  p.usage._isDirectlyArchived = realProto._isDirectlyArchived.bind(p.usage);
  p.usage.isArchived = realProto.isArchived.bind(p.usage);
  p.usage.archivedSids = realProto.archivedSids.bind(p.usage);
  p.usage.isSubagentSession = realProto.isSubagentSession.bind(p.usage);

  // Archive today's parent -> AutoLog closes the existing child, nests the new child, and closes yesterday's child
  p.usage.meta.get(parentToday).archived = true;
  const al = new AutoLog(p);
  al.nowMin = () => 620;
  al.ask = async () => new Map();
  await al.run({ manual: true });

  assert.match(p._store[todayPath], /- DONE 🤖 \*\*主任务\*\*/);
  assert.match(p._store[todayPath], /- DONE 🤖 \*\*已追踪子任务\*\*/);
  assert.match(p._store[todayPath], /^\t\t- 未建项子代理/m, "the new subagent is nested under its parent");
  assert.doesNotMatch(p._store[todayPath], /^- .*未建项子代理/m);
  assert.match(p._store[yesterdayPath], /- DONE 🤖 \*\*昨日子任务\*\*/, "archivePast marks past-day subagent DONE when parent is archived");

  // JournalSync.keywords() flips 🔗-bound subagent to DONE when parent is archived, and reopens on parent unarchive
  const sync = new JournalSync(p);
  const syncedText = sync.keywords([
    `- DOING 手写子代理任务`,
    `\t- 🔗 Antigravity：子代理 \`${childTodayOpen}\``,
  ].join("\n"));
  assert.match(syncedText, /^- DONE 手写子代理任务/m);

  // planJournal (organizeJournal) marks subagent block DONE when parent is archived
  const plan = planJournal(`- DOING 🤖 **看板子任务** ^ad-org-sub`, {
    tracked: new Map([["ad-org-sub", new Set([childTodayOpen])]]),
    archived: al.archived(),
  });
  assert.equal(plan.done.length, 1, "planJournal moves child block to done when parent is archived");

  // Unarchiving parent clears child archive and JournalSync reopens archivedDone entry
  p.usage.meta.get(parentToday).archived = false;
  assert.equal(sync.archived(childTodayOpen), false);
  p.settings.autoLogState[today][childTodayOpen].archivedDone = true;
  const reopenedText = sync.keywords(syncedText);
  assert.match(reopenedText, /^- TOREVIEW 手写子代理任务/m);

  // JournalSync.subsInto() settles open Claude subs child block when parent is archived
  const claudeSid = "66666666-6666-4666-8666-666666666666";
  p.usage.meta.set(claudeSid, { sid: claudeSid, agent: "claude", state: "wait", archived: true });
  p.usage.subs = new Map([[claudeSid, new Map([["abcd1234", { id: "abcd1234", desc: "检查测试", start: Date.now() - 120000, at: Date.now(), state: "run", last: "完成检查", tok: new Map([["out", 250]]) }]])]]);
  p.usage.subsOf = (sid) => [...(p.usage.subs.get(sid)?.values() || [])];
  const subsNote = [
    `- DOING 主会话`,
    `\t- 🔗 [Claude：主会话](claude://resume?session=${claudeSid})`,
    `\t- DOING 检查测试`,
    `\t\t- 🔗 子代理 \`abcd1234\``,
  ].join("\n");
  const settledSubs = sync.subsInto(subsNote, claudeSid);
  assert.match(settledSubs, /\t- DONE 检查测试/);
  assert.match(settledSubs, /子代理 `abcd1234`/);
});

test("non-primary Antigravity cross-day, DSH, and Codex subagents inherit parent archive and revert cleanly", () => {
  assert.ok(USAGE_CACHE_VERSION >= 30);

  // 1. Non-primary Antigravity subagent: step_index 0 SYSTEM_MESSAGE happened yesterday (stale), reply today
  const agUsage = new AgentUsage({ cfg: { dayCutoff: 0 }, settings: { agents: { antigravity: true }, primaryAgents: ["dsh"], hideArchived: true } });
  const agParent = "903ba5d4-c871-4743-9837-ad7c57b16921";
  const agSub = "11111111-2222-4333-8444-555555555555";
  const agNormal = "22222222-3333-4444-8555-666666666666";
  const yestIso = new Date(Date.now() - 86400000).toISOString();
  const nowIso = new Date().toISOString();
  const touched = new Set();

  const fcAgSub = agUsage.ensureFile(`/tmp/.gemini/antigravity/brain/${agSub}/.system_generated/logs/transcript.jsonl`, "antigravity");
  agUsage.ingestAntigravity(JSON.stringify({
    type: "SYSTEM_MESSAGE",
    step_index: 0,
    created_at: yestIso,
    content: `[Message] timestamp=${yestIso} sender=${agParent} priority=HIGH content=subtask`,
  }), fcAgSub, touched);
  agUsage.ingestAntigravity(JSON.stringify({
    type: "PLANNER_RESPONSE",
    step_index: 1,
    created_at: nowIso,
    status: "DONE",
    content: "completed cross-day subtask",
  }), fcAgSub, touched);

  assert.equal(agUsage.parentSidOf(agSub), agParent);
  assert.equal(agUsage.isSubagentSession(agSub), true);
  assert.equal(agUsage.isArchived(agSub), false);
  agUsage.archived.add(agParent);
  assert.equal(agUsage.isArchived(agSub), true);
  assert.equal(agUsage.archivedSids().has(agSub), true);
  agUsage.archived.delete(agParent);
  assert.equal(agUsage.isArchived(agSub), false);

  // Guard: a regular user session with a later step_index SYSTEM_MESSAGE must NOT become a subagent
  const fcAgNormal = agUsage.ensureFile(`/tmp/.gemini/antigravity/brain/${agNormal}/.system_generated/logs/transcript.jsonl`, "antigravity");
  agUsage.ingestAntigravity(JSON.stringify({ type: "USER_INPUT", step_index: 0, created_at: nowIso, content: "<USER_REQUEST>\nhi\n</USER_REQUEST>" }), fcAgNormal, touched);
  agUsage.ingestAntigravity(JSON.stringify({ type: "SYSTEM_MESSAGE", step_index: 2, created_at: yestIso, content: `[Message] sender=${agParent}` }), fcAgNormal, touched);
  assert.equal(agUsage.isSubagentSession(agNormal), false);

  // 2. DeepSeek Harness: parentSession ("session-...") + delegationDepth 1 subagent inherits archive
  const dshUsage = new AgentUsage({ cfg: { dayCutoff: 0 }, settings: { agents: { dsh: true }, primaryAgents: ["dsh"], hideArchived: true } });
  const dshParent = "session-6e350189-7446-4bd9-ad7b-9aee979de7be";
  const dshSub = "086389c3-b0de-4fbf-a7a0-7e2833fd6d25";
  const fcDshSub = dshUsage.ensureFile(`/tmp/.dsh/sessions/proj/${dshSub}/session.v4.jsonl.zstd`, "dsh");
  dshUsage.ingestDsh(JSON.stringify({
    type: "session", version: 4, id: dshSub, createdAt: Date.now() - 86400000, cwd: "/tmp/proj",
    parentSession: dshParent, delegationDepth: 1,
  }), fcDshSub, touched);
  assert.equal(dshUsage.parentSidOf(dshSub), dshParent);
  assert.equal(dshUsage.isSubagentSession(dshSub), true);
  dshUsage.archived.add(dshParent);
  assert.equal(dshUsage.isArchived(dshSub), true);
  dshUsage.archived.delete(dshParent);
  assert.equal(dshUsage.isArchived(dshSub), false);

  // 3. Codex: source.subagent.thread_spawn.parent_thread_id inherits archive and reverts on unarchive
  const cxUsage = new AgentUsage({ cfg: { dayCutoff: 0 }, settings: { agents: { codex: true }, primaryAgents: ["dsh"], hideArchived: true } });
  const cxParent = "019a0000-0000-7000-8000-000000000001";
  const cxSub = "019a0000-0000-7000-8000-000000000002";
  const fcCxSub = cxUsage.ensureFile(`/tmp/.codex/sessions/2026/11/30/rollout-${cxSub}.jsonl`, "codex");
  cxUsage.ingestCodex(JSON.stringify({
    timestamp: yestIso, type: "session_meta",
    payload: { id: cxSub, cwd: "/tmp/proj", originator: "codex_cli_rs", source: { subagent: { thread_spawn: { parent_thread_id: cxParent, depth: 1 } } } },
  }), fcCxSub, touched);
  // A spawned rollout can replay its parent's session_meta after its own header.
  cxUsage.ingestCodex(JSON.stringify({
    timestamp: yestIso, type: "session_meta",
    payload: { id: cxParent, cwd: "/tmp/parent", source: "vscode" },
  }), fcCxSub, touched);
  assert.equal(fcCxSub.sid, cxSub);
  assert.equal(fcCxSub.cwd, "/tmp/proj");
  assert.equal(cxUsage.isSubagentSession(cxParent), false);
  assert.equal(cxUsage.parentSidOf(cxSub), cxParent);
  assert.equal(cxUsage.isSubagentSession(cxSub), true);
  cxUsage.archived.add(cxParent);
  assert.equal(cxUsage.isArchived(cxSub), true);
  cxUsage.archived.delete(cxParent);
  assert.equal(cxUsage.isArchived(cxSub), false);
});

test("unverified historical usage cannot create, update or archive journal tasks before replay", async () => {
  const sid = "55555555-2222-3333-4444-555555555555";
  const day = dayKeyToday({});
  const row = { sid, agent: "codex", min: 3, segs: [[20, 23]], text: "old" };
  const p = makeVaultPlugin({ summaryByDay: { [day]: { list: [row] } }, archived: [sid] });
  const auto = new AutoLog(p);
  p.usage.pendingReplaySids = new Set([sid]);
  p.app.vault.getAbstractFileByPath = () => ({ path: "today.md", extension: "md" });
  p._store["today.md"] = "- TODO hand";
  auto.ask = async () => assert.fail("unverified session sent to model");
  assert.equal((await auto.run()).error, "");
  assert.equal(p._store["today.md"], "- TODO hand");
  const text = "- DOING 🤖 **old** ^codex-old";
  p.settings.autoLogState = { [day]: { [sid]: { key: "**old**", label: "**old**", agent: "codex", blockId: "codex-old", status: "doing" } } };
  const sync = new JournalSync(p);
  assert.equal(sync.keywords(text), text);
  p.usage.pendingReplaySids.clear();
  assert.match(sync.keywords(text), /- DONE/);

  // Only verified sessions contribute status and time. Archiving waits for all siblings.
  const sidOk = "66666666-2222-3333-4444-555555555555";
  const rowOk = { sid: sidOk, agent: "codex", min: 5, segs: [[30, 35]], out: 40, fresh: 10, text: "ok" };
  const pShared = makeVaultPlugin({
    meta: { [sidOk]: { sid: sidOk, agent: "codex", state: "wait", lastAt: Date.now(), out: 40, fresh: 10 } },
    summaryByDay: { [day]: { list: [rowOk, row] } },
    archived: [sid],
  });
  pShared.usage.archivedSids = () => new Set(pShared.usage.archived);
  pShared.usage.pendingReplaySids = new Set([sid]);
  const autoShared = new AutoLog(pShared);
  assert.equal(autoShared.archived().has(sid), false, "collectArchivedSids fast path excludes pending sibling");
  pShared.settings.autoLogState = {
    [day]: {
      [sidOk]: { key: "**shared**", label: "**shared**", agent: "codex", blockId: "codex-shared", status: "doing" },
      [sid]: { key: "**shared**", label: "**shared**", agent: "codex", blockId: "codex-shared", status: "doing" },
    },
  };
  pShared.usage.archived.add(sidOk);
  assert.equal(autoShared.allArchived(pShared.settings.autoLogState[day], sidOk, pShared.settings.autoLogState[day][sidOk], autoShared.archived()), false);

  pShared.usage.archived.delete(sidOk);
  const sharedNote = [
    "- DOING **shared** ^codex-shared",
    `\t- 🔗 [Codex](codex://threads/${sidOk})`,
    `\t- 🔗 [Codex](codex://threads/${sid})`,
  ].join("\n");
  const syncShared = new JournalSync(pShared);
  const notes = [sharedNote, sharedNote.split("\n")[0], sharedNote.split("\n").slice(0, 2).join("\n")];
  const syncNote = note => syncShared.keywords(note, null, { noteDay: day });
  const partial = notes.map(syncNote);
  for (const note of partial) {
    assert.match(note, /^- TOREVIEW .*?\*\*shared\*\*/m);
    assert.match(note, /⏱ 00:30–00:35 · 共 5m/);
  }
  pShared.usage.archived.add(sidOk);
  for (const note of partial) assert.doesNotMatch(syncNote(note), /- DONE/);
  pShared.usage.archived.delete(sidOk);
  pShared.usage.pendingReplaySids.clear();
  pShared.usage.archived.delete(sid);
  pShared.usage.meta.set(sid, { sid, agent: "codex", state: "wait", lastAt: Date.now() - 1000, out: 10, fresh: 5 });
  for (const note of partial) {
    const afterClear = syncNote(note);
    assert.match(afterClear, /⏱ 00:20–00:35 · 共 8m/);
    assert.equal(syncNote(afterClear), afterClear);
  }
  pShared.usage.archived.add(sidOk);
  pShared.usage.archived.add(sid);
  assert.match(syncNote(sharedNote), /^- DONE/m);
});

for (const links of [0, 1, 2]) test(`共享会话重新待核验时重算计时，恢复后只合并一次（${links} 条链接）`, () => {
  const day = dayKeyToday({});
  const rows = ["11111111-2222-4333-8444-555555555555", "66666666-2222-4333-8444-555555555555"]
    .map((sid, i) => ({ sid, agent: "codex", state: "wait", segs: [i ? [10, 13] : [30, 35]] }));
  const [a, b] = rows.map(row => row.sid);
  const rec = { key: "**shared**", blockId: "ad-shared", agent: "codex", status: "doing" };
  const p = makeVaultPlugin({
    meta: { [a]: rows[0], [b]: rows[1] }, summaryByDay: { [day]: { list: rows } },
    cfg: { autoLogState: { [day]: { [a]: { ...rec }, [b]: { ...rec } } } },
  });
  const sync = new JournalSync(p);
  const update = text => sync.keywords(text, null, { noteDay: day });
  const note = ["- DOING 🤖 **shared** ^ad-shared", ...rows.slice(0, links).map(r => `\t- 🔗 [Codex](codex://threads/${r.sid})`)].join("\n");
  const full = update(note);
  assert.match(full, /共 8m/);
  p.usage.archived.add(a);
  p.usage.pendingReplaySids = new Set([b]);
  p.usage.meta.delete(b);
  const partial = update(full);
  assert.match(partial, /^- TOREVIEW/);
  assert.match(partial, /共 5m/);
  assert.equal(update(partial), partial);
  p.usage.pendingReplaySids.add(a);
  assert.equal(update(partial), partial);
  p.usage.pendingReplaySids.clear();
  p.usage.meta.set(b, rows[1]);
  const restored = update(partial);
  assert.match(restored, /共 8m/);
  assert.equal(restored.split("⏱").length, 2);
  assert.equal(update(restored), restored);
  if (links === 1) {
    p.usage.archived = new Set([b]);
    assert.match(update(restored), /共 8m/, "仅自动记录中的已归档会话也贡献计时");
  }
  p.settings.recordRules = { showTimeRange: true };
  p.usage.archived = new Set([a]);
  p.usage.pendingReplaySids.add(b);
  assert.equal(update(note), note, "行首时间模式下不为 DOING 新增计时子行");
});

test("关闭笔记在待核验期间缺失元数据，恢复相同元数据后仍自动同步", async () => {
  const sid = "11111111-2222-4333-8444-555555555555", file = "Notes/closed.md";
  const note = `- DOING 任务 ^ad-closed\n\t- 🔗 [Codex](codex://threads/${sid})`;
  const meta = { sid, agent: "codex", state: "wait", lastAt: Date.now() };
  const p = makeVaultPlugin({ files: { [file]: note }, meta: { [sid]: meta },
    cfg: { taskBindings: { [sid]: { sid, path: file, blockId: "ad-closed" } } } });
  const sync = new JournalSync(p);
  const run = async () => assert.equal((await sync.syncNotes()).error, undefined);
  await run();
  assert.match(p._store[file], /^- TOREVIEW/);
  p.usage.pendingReplaySids = new Set([sid]);
  p.usage.meta.delete(sid);
  p._store[file] = note;
  await run();
  assert.equal(p._store[file], note);
  p.usage.pendingReplaySids.clear();
  p.usage.meta.set(sid, meta);
  await run();
  assert.match(p._store[file], /^- TOREVIEW/);
});

test("共享任务同步跳过代码围栏，围栏外同一会话仍更新状态、结论和计时", async () => {
  const sid = "11111111-2222-4333-8444-555555555555", pending = "66666666-2222-4333-8444-555555555555";
  const file = "Notes/shared.md", day = dayKeyToday({});
  const links = [sid, pending].map(id => `\t- 🔗 [Codex](codex://threads/${id})`).join("\n");
  const example = ["```md", "- DOING 🤖 **示例** ^ad-example", links, "```"].join("\n");
  const row = { sid, agent: "codex", min: 5, segs: [[30, 35]] };
  const p = makeVaultPlugin({
    files: { [file]: `${example}\n- DOING 🤖 **正文** ^ad-live\n${links}` },
    cfg: { taskBindings: { [sid]: { sid, path: file, blockId: "ad-live" } } },
    meta: { [sid]: { ...row, state: "wait", lastText: "同步结果", lastAt: Date.now() } },
    summaryByDay: { [day]: { list: [row] } },
  });
  p.usage.pendingReplaySids = new Set([pending]);
  const sync = new JournalSync(p);
  for (let i = 0; i < 2; i++) {
    assert.equal((await sync.syncNotes({ force: true })).error, undefined);
    assert.equal(p._store[file].slice(0, example.length), example);
    const body = p._store[file].slice(example.length + 1);
    assert.match(body, /^- TOREVIEW/);
    assert.match(body, /同步结果/);
    assert.match(body, /共 5m/);
    assert.equal(body.split("⏱").length, 2);
  }
});

test("同笔记同块绑定的待核验会话阻止归档，其他笔记同块号不干扰", async () => {
  const file = "Notes/shared.md", sid = "11111111-2222-4333-8444-555555555555";
  const blockId = "ad-shared", note = `- DOING 🤖 主任务 ^${blockId}\n\t- 🔗 [Codex](codex://threads/${sid})`;
  const p = makeVaultPlugin({ files: { [file]: note }, archived: [sid, "retry"],
    meta: { [sid]: { agent: "codex", state: "wait" } },
    cfg: { taskBindings: {
      [sid]: { sid, path: file, blockId },
      retry: { sid: "retry", path: file, blockId },
      other: { sid: "other", path: "Notes/other.md", blockId },
    } },
  });
  const sync = new JournalSync(p);
  p.usage.pendingReplaySids = new Set(["retry", "other"]);
  assert.equal((await sync.syncNotes()).error, undefined);
  assert.equal(p._store[file], note);
  p.usage.pendingReplaySids.delete("retry");
  p.usage.meta.set("retry", { agent: "codex", state: "wait" });
  assert.equal((await sync.syncNotes()).error, undefined);
  assert.match(p._store[file], /^- DONE/);
});

test("归档通过 AutoLog 写已有文件时，不给整篇套用日记清理规则", async () => {
  const journal = "日记/2026-12-06.md";
  const archive = "done.md";
  const original = "# 归档\r\n\r\n## 2026-12-06\r\n\r\n- DONE 旧任务 ^ad-old\r\n\r\n\r\n手写说明  \r\n";
  const source = "- DONE 🤖 本次任务 ^ad-this";
  const p = makeVaultPlugin({ files: { [journal]: source, [archive]: original } });
  p.autoLog = new AutoLog(p);
  await archiveCompletedTo(p, p.app.vault.getAbstractFileByPath(journal), source, planJournal(source), { path: archive });
  assert.ok(p._store[archive].startsWith(original), p._store[archive]);
  assert.match(p._store[archive], /本次任务/);
  assert.doesNotMatch(p._store[archive], /\^ad-this/);
});

test("同组会话回放失败时禁止建档和超时归档，核验后历史任务只合并一次", async () => {
  const today = dayKeyToday({}), past = dayKey(Date.now() - 2 * 86400000);
  const file = `日记/${past}.md`, current = `日记/${today}.md`;
  const note = "- DOING 🤖 **shared** ^ad-shared\n\t- 手写内容 [[保留]]";
  const list = [
    { sid: "ready", agent: "grokbot", min: 5, segs: [[20, 25]], title: "ready" },
    { sid: "retry", agent: "codex", min: 3, segs: [[24, 27]], title: "retry" },
  ];
  const p = makeVaultPlugin({
    files: { [file]: note, [current]: "- TODO hand" },
    meta: Object.fromEntries(list.map(x => [x.sid, { ...x, state: "wait" }])),
    summaryByDay: { [past]: { list }, [today]: { list: [list[1]] } },
    cfg: { dayCutoff: 0, autoLog: true },
  });
  const auto = new AutoLog(p), sync = new JournalSync(p);
  p.usage.pendingReplaySids = new Set(["retry"]);
  auto.ask = async () => assert.fail("待核验会话不得建档");
  assert.equal((await auto.run()).error, "");
  assert.equal(p._store[current], "- TODO hand");
  p.settings.autoLogState = { [past]: Object.fromEntries(list.map(x => [x.sid, {
    key: "**shared**", label: "**shared**", status: "doing", agent: x.agent, blockId: "ad-shared",
  }])) };
  const update = text => sync.keywords(text, null, { noteDay: past });
  const partial = update(note);
  assert.match(partial, /TOREVIEW/);
  assert.match(partial, /共 5m/);
  p._store[file] = partial;
  for (let i = 0; i < 2; i++) {
    assert.deepEqual(await auto.archivePast(auto.archived(), today), [], "同块待核验阻止空闲超时");
    assert.equal(p._store[file], partial);
  }
  p.usage.pendingReplaySids.clear();
  p.usage.archived = new Set(["ready", "retry"]);
  p.settings.taskBindings = { bound: { sid: "bound", path: file, blockId: "ad-shared" } };
  p.usage.pendingReplaySids.add("bound");
  assert.deepEqual(await auto.archivePast(auto.archived(), today), [], "同块仅绑定的会话也阻止历史归档");
  assert.equal(p._store[file], partial);
  p.settings.taskBindings.bound.path = current;
  assert.deepEqual(await auto.archivePast(auto.archived(), today), ["**shared**"]);
  const done = p._store[file];
  assert.match(done, /^- DONE/);
  assert.match(done, /手写内容 \[\[保留\]\]/);
  assert.match(done, /共 7m/);
  assert.equal(done.split("⏱").length, 2);
  assert.deepEqual(await auto.archivePast(auto.archived(), today), []);
  assert.equal(p._store[file], done);
});

test("核验状态在模型等待中变化时取消自动建档，恢复时关闭笔记也能重新同步", async () => {
  const day = dayKeyToday({}), file = `日记/${day}.md`;
  const row = { sid: "retry", agent: "codex", min: 3, segs: [[24, 27]], title: "retry" };
  const p = makeVaultPlugin({ files: { [file]: "- TODO hand" }, meta: { retry: { ...row, state: "wait" } },
    cfg: { dayCutoff: 0, autoLog: true }, summaryByDay: { [day]: { list: [row] } } });
  p.usage.pendingReplaySids = new Set();
  const auto = new AutoLog(p), sync = new JournalSync(p);
  const signature = () => sync.closedNoteSignature(["retry"], new Map());
  auto.ask = async () => {
    p.usage.pendingReplaySids.add("retry");
    return new Map([["retry", { label: "重试会话", slug: "retry" }]]);
  };
  assert.equal((await auto.run()).error, "");
  assert.equal(p._store[file], "- TODO hand");
  const pending = signature();
  p.usage.pendingReplaySids.clear();
  assert.notEqual(signature(), pending);
  auto.ask = async () => new Map([["retry", { label: "重试会话", slug: "retry" }]]);
  for (let i = 0; i < 2; i++) assert.equal((await auto.run()).error, "");
  assert.equal(p._store[file].split("重试会话").length, 2);
});

test("当天自动记录不能从旧的合并计时带回待核验时段", async () => {
  const day = dayKeyToday({}), file = `日记/${day}.md`;
  const list = [
    { sid: "ready", agent: "codex", min: 5, segs: [[20, 25]] },
    { sid: "retry", agent: "codex", min: 3, segs: [[24, 27]] },
  ];
  const rec = { key: "🤖 **shared**", label: "**shared**", blockId: "ad-shared", agent: "codex", status: "doing", asked: true };
  const p = makeVaultPlugin({ files: { [file]: "- DOING 🤖 **shared** ^ad-shared" },
    summaryByDay: { [day]: { list } }, cfg: { dayCutoff: 0,
      workLog: { [day]: { [rec.key]: [[20, 27]] } },
      autoLogState: { [day]: { ready: { ...rec }, retry: { ...rec } } },
    } });
  const auto = new AutoLog(p);
  auto.nowMin = () => 600;
  p.usage.pendingReplaySids = new Set(["retry"]);
  assert.equal((await auto.run()).error, "");
  assert.match(p._store[file], /共 5m/);
  p.usage.pendingReplaySids.clear();
  assert.equal((await auto.run()).error, "");
  assert.match(p._store[file], /共 7m/);
});
