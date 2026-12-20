import test from "node:test";
import assert from "node:assert/strict";
import { inboxAdd, inboxRemove, inboxKey, inboxSorted, stillPending, cleanInboxTitle, resolveInboxSession } from "../src/reply-inbox.js";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

const item = (path, question, extra = {}) => ({ path, question, blockId: "ad-x", questionId: "ad-q-11111111", ...extra });

test("入箱：同一问只留一条，新的在前；缺 path 或 question 的忽略", () => {
  let list = [];
  list = inboxAdd(list, item("a.md", "A 还是 B？", { at: 1 }));
  list = inboxAdd(list, item("a.md", "A 还是 B？", { at: 2 }));
  assert.equal(list.length, 1, "同一问去重");
  assert.equal(list[0].at, 2, "时间更新");
  list = inboxAdd(list, item("b.md", "要不要发？", { at: 3 }));
  assert.deepEqual(inboxSorted(list).map((x) => x.path), ["b.md", "a.md"], "新的在前");
  assert.equal(inboxAdd(list, { question: "没有 path" }).length, 2);
  assert.equal(inboxAdd(list, { path: "c.md" }).length, 2);
});

test("出箱：按 path + 问题号删，不误删同笔记的其它问题", () => {
  const list = [item("a.md", "Q1", { questionId: "ad-q-1" }), item("a.md", "Q2", { questionId: "ad-q-2" })];
  const left = inboxRemove(list, { path: "a.md", questionId: "ad-q-1", question: "Q1" });
  assert.equal(left.length, 1);
  assert.equal(left[0].question, "Q2");
  assert.equal(inboxKey(left[0]), "a.md#ad-q-2");
});

test("核对：问答还在就留，答过 / 删了就清", () => {
  const note = [
    "- DOING 任务 ^ad-x",
    "  - ❓ 第1轮：用 npm 还是 pnpm？ ^ad-q-11111111",
  ].join("\n");
  assert.equal(stillPending(note, item("a.md", "用 npm 还是 pnpm？")), true);

  const answered = [...note.split("\n"), "  - ✍️ 答：npm ^ad-a-22222222"].join("\n");
  assert.equal(stillPending(answered, item("a.md", "用 npm 还是 pnpm？")), false, "答过了");

  const other = ["- DOING 任务 ^ad-x", "  - ❓ 第1轮：别的问？ ^ad-q-33333333"].join("\n");
  assert.equal(stillPending(other, item("a.md", "用 npm 还是 pnpm？")), false, "问题号对不上");

  assert.equal(stillPending("", item("a.md", "x")), false, "空笔记");
});

test("提交信箱回答：任务行块号被剥掉时可按 questionId 回退定位，Cmd/Ctrl+Enter 触发主发送按钮", async () => {
  const { submitInboxReply } = await loadPluginBundle("export * from './src/reply-actions.js';");
  const notePath = "Projects/QFallback.md";
  const files = new Map([
    [notePath, {
      path: notePath,
      extension: "md",
      text: [
        "- TOREVIEW 确认授权边界",
        "  - 🔗 [Codex](codex://threads/11111111-2222-4333-8444-555555555509)",
        "  - ❓ 第2轮：本阶段授权边界到哪一步？ ^ad-q-deadbeef",
      ].join("\n"),
    }],
  ]);
  const calls = [];
  const plugin = {
    settings: {
      replyInbox: [
        { path: notePath, blockId: "ad-gone", questionId: "ad-q-deadbeef", question: "本阶段授权边界到哪一步？", agent: "codex", sid: "11111111-2222-4333-8444-555555555509" },
      ],
    },
    app: {
      vault: {
        getAbstractFileByPath: (p) => files.get(p) || null,
        process: async (f, fn) => { f.text = fn(f.text); },
      },
      workspace: { iterateAllLeaves: () => {} },
    },
    readNote: async (p) => files.get(p)?.text || "",
    saveSettings: async () => {},
    applyReply: async (path, atLine, opts) => { calls.push({ path, atLine, opts }); return true; },
    refreshReplyInbox: () => {},
    notice: () => {},
  };
  await submitInboxReply(plugin, plugin.settings.replyInbox[0], "只开放只读授权", { continueSession: true });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].atLine, 0);
  assert.equal(calls[0].opts.questionId, "ad-q-deadbeef");
  assert.equal(calls[0].opts.continueSession, true);
  assert.equal(plugin.settings.replyInbox.length, 0);
});

test("信箱领域助手：标题清洗、inboxAdd 自动净化、按 blockId 反查会话、openReplySource 无块号回退", async () => {
  assert.equal(
    cleanInboxTitle("第1轮：任务：本次任务的完整载荷（含上下文与来源）：`/tmp/payload.md`\nFiles mentioned by the user:\n## a.png\n\n梳理授权边界\n第二行"),
    "梳理授权边界",
  );
  const added = inboxAdd([], {
    path: "Projects/Demo.md",
    blockId: "ad-b1",
    questionId: "ad-q-1",
    question: "授权到哪一步？",
    title: "Round 2: Run this task from the approved draft:\n确认发布策略",
    at: 100,
  });
  assert.equal(added[0].title, "确认发布策略");

  const resolvedFromJob = resolveInboxSession(
    { path: "Projects/Demo.md", blockId: "ad-b1", agent: "codex" },
    { jobs: { j1: { path: "Projects/Demo.md", blockId: "ad-b1", agent: "codex", sessionId: "sid-job-1", transport: "app-server" } } },
  );
  assert.equal(resolvedFromJob.sid, "sid-job-1");
  assert.equal(resolvedFromJob.transport, "app-server");

  const resolvedFromBinding = resolveInboxSession(
    { path: "Projects/Demo.md", blockId: "ad-b2", agent: "claude" },
    { taskBindings: { k1: { path: "Projects/Demo.md", blockId: "ad-b2", sid: "sid-bind-2" } } },
  );
  assert.equal(resolvedFromBinding.sid, "sid-bind-2");

  const removed = inboxRemove(
    [{ path: "a.md", blockId: "ad-x", questionId: "ad-q-old", question: "同题不同号？" }],
    { path: "a.md", blockId: "ad-x", questionId: "ad-q-new", question: "同题不同号？" },
  );
  assert.equal(removed.length, 0);

  const { openReplySource } = await loadPluginBundle("export * from './src/reply-actions.js';");
  let cursorLine = -1;
  const notePath = "Projects/NoBlock.md";
  const noteText = [
    "# NoBlock",
    "- TOREVIEW 梳理方案",
    "  - ❓ 第1轮：本阶段授权边界到哪一步？ ^ad-q-open99",
  ].join("\n");
  const plugin = {
    app: {
      vault: { getAbstractFileByPath: (p) => (p === notePath ? { path: notePath, extension: "md" } : null) },
      workspace: { openLinkText: async () => {} },
    },
    readNote: async () => noteText,
    sourceViewForPath: () => ({
      editor: {
        getLine: (n) => noteText.split("\n")[n] || "",
        setCursor: ({ line }) => { cursorLine = line; },
        scrollIntoView: () => {},
      },
    }),
    notice: () => {},
  };
  await openReplySource(plugin, { path: notePath, blockId: "ad-missing", questionId: "ad-q-open99", question: "本阶段授权边界到哪一步？" });
  assert.equal(cursorLine, 2);
});

test("信箱只向原会话或明确选择的会话发送，失败保留待答和草稿", async () => {
  const api = await loadPluginBundle(`
    export { submitInboxReply, applyReply, continueAfterReply } from "./src/reply-actions.js";
    export { sessionsAtTask } from "./src/note-sessions.js";
  `);
  const a = "11111111-2222-4333-8444-555555555509", b = "22222222-2222-4333-8444-555555555509";
  for (const mode of ["multi", "missing", "ambiguous", "choose", "readError", "deleted", "duplicate", "race", "double", "changed", "sample", "fencedLink", "writeError", "sendError"]) {
    const entry = item("task.md", "核对吗？", { agent: "codex", sid: mode === "ambiguous" ? "" : a });
    const question = "  - ❓ 核对吗？ ^" + entry.questionId;
    const text = [...(mode === "sample" ? ["~~~", question, "~~~"] : []), "- TOREVIEW 核对 ^ad-x",
      ...(mode === "fencedLink" ? ["  ~~~", "  - 🔗 [Codex](codex://threads/" + a + ")", "  ~~~"] : []),
      ...(mode === "fencedLink" ? [b] : [a,b]).map(id => "  - 🔗 [Codex](codex://threads/" + id + ")"),
      ...(mode === "deleted" ? ["  - ❓ 其他问题 ^ad-q-22222222"] : [mode === "changed" ? question.replace("核对", "删除") : question]),
      ...(mode === "duplicate" ? [question] : [])].join("\n");
    const file = { path: entry.path, text };
    const sent = [];
    const p = {
      jobs: {}, usage: { meta: new Map() }, settings: { replyInbox: [entry] },
      app: { vault: { getAbstractFileByPath: () => file, process: async (f, fn) => {
        if (mode === "writeError") throw new Error("write failed");
        if (mode === "race") f.text = f.text.replace(question, "");
        f.text = fn(f.text);
      } } },
      readNote: async () => { if (mode === "readError") throw new Error("read failed"); return file.text; },
      sourceViewForPath: () => null, viewForPath: () => null, saveSettings: async () => {},
      refreshReplyInbox() {}, notice() {}, canContinueSession: s => !["missing", "choose"].includes(mode) || s.sid === b,
      delegator: { continueSession: async s => { sent.push(s.sid); if (mode === "sendError") throw new Error("offline"); } },
    };
    for (const key of ["applyReply", "continueAfterReply", "sessionsAtTask"]) p[key] = (...args) => api[key](p, ...args);
    const submit = () => api.submitInboxReply(p, entry, "确认", { continueSession: true,
      ...(mode === "choose" ? { selectedSession: { agent: "codex", sid: b } } : {}) });
    const [result] = mode === "writeError" ? [await assert.rejects(submit, /write failed/)]
      : await Promise.all(mode === "double" ? [submit(), submit()] : [submit()]);
    if (mode === "sample") assert.ok(file.text.startsWith("~~~\n" + question + "\n~~~"));
    if (mode === "sendError") await submit();
    const ok = ["multi", "choose", "double", "sample", "sendError"].includes(mode);
    assert.deepEqual(sent, ok ? [mode === "choose" ? b : a] : [], mode);
    assert.equal((file.text.match(/✍️/g) || []).length, ok ? 1 : 0, mode);
    assert.equal(p.settings.replyInbox.length, ok ? 0 : 1, mode);
    if (!ok) assert.ok(!result?.saved, mode);
  }
});
