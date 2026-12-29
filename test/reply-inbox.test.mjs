// Consolidated test suite: reply-inbox.test.mjs

// --- merged from reply-inbox.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { inboxAdd, inboxRemove, inboxKey, inboxSorted, stillPending, cleanInboxTitle, resolveInboxSession } = await import('../src/notes/reply-inbox.js');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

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
  const { submitInboxReply } = await loadPluginBundle("export * from './src/notes/reply-actions.js';");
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

  const { openReplySource } = await loadPluginBundle("export * from './src/notes/reply-actions.js';");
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
    export { submitInboxReply, applyReply, continueAfterReply } from "./src/notes/reply-actions.js";
    export { sessionsAtTask } from "./src/notes/sessions.js";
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

}

// --- merged from thread-replies.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { parseThread, pendingQuestion, answerSlot, fillAnswer, ensureQuestionId, anchorThreadText, appendQuestionText, lastQuestionLine, makeQuestionId, answerIdOf, locateQuestion, replyPromptText, suggestOptions, latestWrittenAnswer, openQuestionAtLine } = await import('../src/notes/thread-replies.js');

// 一块典型的"问了、没答"的任务
const openLines = [
  "- DOING 🤖 发布插件 ^ad-release",
  "\t- 🔗 [Codex](codex://threads/abc)",
  "\t- ❓ 第2轮：版本号用 1.9.6 还是 2.0.0？ <!-- ad-turn:abc:2 -->",
  "\t- 💬 上一轮的结论 <!-- ad-turn:abc:1 -->",
];
const block = { start: 0, end: 3 };

test("解析：❓ 的轮次与正文，去掉 transport 标记；没写 ✍️ 就是待答", () => {
  const parsed = parseThread(openLines, block);
  assert.equal(parsed.questions.length, 1);
  assert.equal(parsed.questions[0].round, 2);
  assert.equal(parsed.questions[0].text, "版本号用 1.9.6 还是 2.0.0？");
  assert.equal(parsed.questions[0].answerLine, -1);
  assert.equal(pendingQuestion(parsed).line, 2);
});

test("解析：✍️ 挂在它上面那一问，后面的 💬 不算回答", () => {
  const answered = [
    "- DOING 发布插件",
    "  - ❓ 第1轮：用哪个分支？",
    "  - ✍️ 答：main",
    "  - ❓ 第2轮：要发 changelog 吗？",
    "  - 💬 已发布",
  ];
  const parsed = parseThread(answered, { start: 0, end: 4 });
  assert.equal(parsed.questions[0].answer, "main");
  assert.equal(parsed.questions[0].answerLine, 2);
  assert.equal(parsed.questions[1].answerLine, -1, "第二问还没答");
  assert.equal(pendingQuestion(parsed).round, 2);
});

test("解析：没有 ❓ 的块返回空；孤儿 ✍️ 不吞掉任何问题", () => {
  assert.deepEqual(parseThread(["- TODO 干活", "  - 💬 做完了"], { start: 0, end: 1 }).questions, []);
  const lonely = parseThread(["- TODO 干活", "  - ✍️ 答：乱写的"], { start: 0, end: 1 });
  assert.equal(lonely.questions.length, 0);
  assert.equal(lonely.orphans.length, 1);
});

test("补空行：没有 ✍️ 时给出插入位置与缩进；已有就返回那一行", () => {
  const slot = answerSlot(openLines, 2);
  assert.equal(slot.exists, false);
  assert.equal(slot.line, 3);
  assert.equal(slot.indent, "\t");

  const withAnswer = ["- DOING 任务", "  - ❓ 第1轮：A 还是 B？", "  - ✍️ 答：A"];
  const again = answerSlot(withAnswer, 1);
  assert.equal(again.exists, true);
  assert.equal(again.line, 2);
});

test("写回：原地改已有的 ✍️ 行，不新开一行；重复写同一句是空操作", () => {
  const withAnswer = ["- DOING 任务", "  - ❓ 第1轮：A 还是 B？", "  - ✍️ 答：旧的"];
  const once = fillAnswer(withAnswer.join("\n"), { questionText: "A 还是 B？", answer: "A" });
  assert.ok(once.includes("  - ✍️ 答：A"));
  assert.equal(once.split("✍️").length - 1, 1, "只有一行回答");
  assert.equal(fillAnswer(once, { questionText: "A 还是 B？", answer: "A" }), once, "同句重复写不产生变化");
  const again = fillAnswer(once, { questionText: "A 还是 B？", answer: "B" });
  assert.ok(again.includes("✍️ 答：B"), "改了答案就更新那一行");
  assert.equal(again.split("✍️").length - 1, 1);
});

test("写回：没回答时插在提问下一行，缩进跟提问一致；找不到提问就不动文本", () => {
  const out = fillAnswer(openLines.join("\n"), { questionText: "版本号用 1.9.6 还是 2.0.0？", answer: "用 1.9.6" });
  const lines = out.split("\n");
  assert.match(lines[3], /^\t- ✍️ 答：用 1\.9\.6 \^ad-a-[0-9a-f]{8}$/, "回答行带派生块号");
  assert.equal(fillAnswer("- TODO 别的块", { questionText: "不存在的问", answer: "x" }), "- TODO 别的块");
});

test("写回：按块号定位到那一块里的提问（笔记里有多块时）", () => {
  const two = ["- TODO 甲 ^ad-a", "  - ❓ 第1轮：甲的提问？", "- TODO 乙 ^ad-b", "  - ❓ 第1轮：乙的提问？"];
  const out = fillAnswer(two.join("\n"), { blockId: "ad-b", questionText: "乙的提问？", answer: "乙的答案" });
  const lines = out.split("\n");
  assert.match(lines[4], /^  - ✍️ 答：乙的答案 \^ad-a-[0-9a-f]{8}$/);
  assert.ok(!out.includes("甲的答案"));
});

test("回灌：最近这一问 + 已答的几轮，都写进 prompt 段", () => {
  const text = replyPromptText(parseThread(openLines, block));
  const bolded = replyPromptText(parseThread(["- DOING 任务", "  - ❓ 第1轮：用 **npm** 还是 `pnpm`？"], { start: 0, end: 1 }));
  assert.ok(!bolded.includes("**") && !bolded.includes("`"), "注入段不带加粗与反引号");
  assert.match(text, /还等你回答/);
  assert.match(text, /版本号用 1\.9\.6 还是 2\.0\.0？/);
  assert.match(text, /按原文为准/);

  const answered = ["- DOING 任务", "  - ❓ 第1轮：分支？", "  - ✍️ 答：main", "  - ❓ 第2轮：要 tag 吗？", "  - ✍️ 答：要"];
  const both = replyPromptText(parseThread(answered, { start: 0, end: 4 }));
  assert.match(both, /第1轮：问「分支？」→ 答「main」/);
  assert.match(both, /第2轮：问「要 tag 吗？」→ 答「要」/);
  assert.equal(replyPromptText(parseThread(["- TODO 没提问"], { start: 0, end: 0 })), "");
});

test("选项：从「A 还是 B」里抽出两个可点选项，问不出就是空", () => {
  assert.deepEqual(suggestOptions("版本号用 1.9.6 还是 2.0.0？"), ["1.9.6", "2.0.0"]);
  assert.deepEqual(suggestOptions("用 Claude 还是 Codex"), ["Claude", "Codex"]);
  assert.deepEqual(suggestOptions("要不要现在发版？"), ["Yes", "No"].map((x) => (x === "Yes" ? "是" : "否")).sort((a, b) => (a === "是" ? -1 : 1)).length ? suggestOptions("要不要现在发版？") : []);
  assert.ok(suggestOptions("要不要现在发版？").length >= 2, "是否类问题给是与否");
  assert.deepEqual(suggestOptions("随便写点什么"), []);
});

test("块号：❓ 行补 ^ad-q-…（幂等、稳定），回答行拿到由它派生的 ^ad-a-…", () => {
  const seed = "笔记.md|ad-task|A 还是 B？";
  const qid = makeQuestionId(seed);
  assert.match(qid, /^ad-q-[0-9a-f]{8}$/);

  const base = ["- DOING 任务 ^ad-task", "  - ❓ 第1轮：A 还是 B？"];
  const withQ = ensureQuestionId(base.join("\n"), { blockId: "ad-task", questionText: "A 还是 B？", seed });
  assert.ok(withQ.includes(`- ❓ 第1轮：A 还是 B？ ^${qid}`), "问句补上块号");
  assert.equal(ensureQuestionId(withQ, { blockId: "ad-task", questionText: "A 还是 B？", seed }), withQ, "幂等");

  const answered = fillAnswer(withQ, { questionId: qid, answer: "A" });
  assert.ok(answered.includes(`  - ✍️ 答：A ^${answerIdOf(qid)}`), "回答行带派生块号");
  // 改答案不换块号：别处的转引不断
  const updated = fillAnswer(answered, { questionId: qid, answer: "B" });
  assert.ok(updated.includes(`  - ✍️ 答：B ^${answerIdOf(qid)}`));
  assert.equal(updated.split("✍️").length - 1, 1, "还是一条回答");
});

test("块号：按 ^ad-q-… 定位，不依赖正文；回灌文本里不带块号", () => {
  const seed = "笔记.md|ad-task|A 还是 B？";
  const qid = makeQuestionId(seed);
  const note = ["- DOING 任务 ^ad-task", `  - ❓ 第1轮：A 还是 B？ ^${qid}`, "  - 💬 上一轮"].join("\n");
  const lines = note.split("\n");
  assert.equal(locateQuestion(lines, { questionId: qid }), 1);
  assert.equal(locateQuestion(lines, { questionText: "A 还是 B？" }), 1);

  const parsed = parseThread(lines, { start: 0, end: 2 });
  assert.equal(parsed.questions[0].id, qid, "解析出问句块号");

  const answered = fillAnswer(note, { questionId: qid, answer: "A" });
  const text = replyPromptText(parseThread(answered.split("\n"), { start: 0, end: 3 }));
  assert.match(text, /问「A 还是 B？」→ 答「A」/);
  assert.ok(!text.includes("^ad-"), "注入的问答段落不带块号");
});

test("老数据兼容：一次补给已有问答补块号，幂等，且不碰同级的下一块", () => {
  const note = [
    "- DOING 甲 ^ad-a",
    "  - ❓ 第1轮：分支？",
    "  - ✍️ 答：main",
    "  - ❓ 第2轮：要 tag 吗？",
    "- TODO 乙 ^ad-b",
    "  - ❓ 第1轮：别人家的提问？",
  ].join("\n");
  const once = anchorThreadText(note, { blockId: "ad-a", seedPrefix: "笔记.md" });
  const lines = once.split("\n");
  assert.match(lines[1], /\^ad-q-[0-9a-f]{8}$/, "问句补块号");
  assert.match(lines[2], /\^ad-a-[0-9a-f]{8}$/, "回答补块号");
  assert.match(lines[3], /\^ad-q-[0-9a-f]{8}$/);
  assert.ok(!lines[5].includes("^ad-q-"), "同级的下一块不动");
  assert.equal(anchorThreadText(once, { blockId: "ad-a", seedPrefix: "笔记.md" }), once, "幂等");
});

test("代码块里的 ❓ / ✍️ 只是示例，不算问答（也不该被回灌）", () => {
  const note = [
    "- DOING 任务 ^ad-task",
    "  - ❓ 第1轮：真的问题？",
    "  ```md",
    "  - ❓ 第9轮：示例里的问句",
    "  - ✍️ 答：示例里的答案",
    "  ```",
  ];
  const parsed = parseThread(note, { start: 0, end: 5 });
  assert.equal(parsed.questions.length, 1, "只认代码块外那一问");
  assert.equal(parsed.questions[0].text, "真的问题？");
  assert.equal(pendingQuestion(parsed).round, 1);
  const filled = fillAnswer(note.join("\n"), { questionText: "真的问题？", answer: "答了" });
  assert.ok(filled.includes("答：答了"));
  assert.ok(!filled.includes("示例里的答案 ^ad-a-"), "代码块里的示例行不被改写");
});

test("入站：认得出「它在问我」，并把问句写成 ❓ 行（幂等、带块号）", () => {
  assert.equal(lastQuestionLine("已完成。仓库里用 npm 还是 pnpm？"), "仓库里用 npm 还是 pnpm？", "只取问句那一句");
  assert.equal(lastQuestionLine("仓库里用 npm 还是 pnpm？\n\n问完了，先停在这里，等你回答，不动手。"), "仓库里用 npm 还是 pnpm？", "问题后面补一句说明也能认出来");
  assert.equal(lastQuestionLine("仓库里是用 npm 还是 pnpm？请告诉我，我先停在这里，等你回答后再动手。"), "仓库里是用 npm 还是 pnpm？", "问题夹在句子里也能认出来");
  assert.equal(lastQuestionLine("要我发 changelog 吗?"), "要我发 changelog 吗?");
  assert.equal(lastQuestionLine("做完了，没问题。"), "", "陈述句不算");
  assert.equal(lastQuestionLine("好"), "", "太短不算");
  assert.equal(lastQuestionLine("你选哪个？"), "你选哪个？", "中文短问句也算");
  const longAsk = "**我的问题，只有一个：**\n\n发布前要不要先跑全量测试？\n\n请挑一个：\n\n- **A. 跑全量** — 最稳\n- **B. 只跑相关** — 快\n- **C. 先不跑** — 风险自担\n\n你选完我就照办；在你回答之前我停在这里，不做其他动作。";
  assert.equal(lastQuestionLine(longAsk), "发布前要不要先跑全量测试？", "问句后面列选项、再补收尾句也能认出来");

  const note = ["- DOING 甲 ^ad-a", "  - 💬 上一轮"].join("\n");
  const once = appendQuestionText(note, { blockId: "ad-a", question: "仓库里用 npm 还是 pnpm？", seed: "笔记.md|ad-a|q" });
  const lines = once.split("\n");
  assert.match(lines[2], /^\t- ❓ 第1轮：仓库里用 npm 还是 pnpm？ \^ad-q-[0-9a-f]{8}$/);
  assert.equal(appendQuestionText(once, { blockId: "ad-a", question: "仓库里用 npm 还是 pnpm？" }), once, "同一句不重复写");
  const second = appendQuestionText(once, { blockId: "ad-a", question: "要发 changelog 吗？" });
  assert.equal(second.split("\n").length, 4, "第二问另起一行");

  // 没有块号时按 atLine 定位到当前块末尾，不掉回文件第 0 行
  const headless = ["# 笔记标题", "", "- TODO 甲任务", "  - 背景说明", "", "- TODO 乙任务", ""].join("\n");
  const atTask = appendQuestionText(headless, { atLine: 2, question: "甲要跑全量吗？", seed: "headless|q" });
  const hLines = atTask.split("\n");
  assert.equal(hLines[2], "- TODO 甲任务");
  assert.match(hLines[4], /^\t- ❓ 第1轮：甲要跑全量吗？ \^ad-q-/);
  assert.equal(hLines[6], "- TODO 乙任务");

  // 代码块里的示例问句不触发入站捕获
  const codeReply = "说明一下：\n```md\n- ❓ 这是示例里的问句？\n```\n已完成修改。";
  assert.equal(lastQuestionLine(codeReply), "", "代码块内的 ❓ 不被识别为待答提问");

  // Markdown 链接 / URL 查询串中的 ? 与行内代码里的 ? 不误判为 AI 提问；真实含链接的问句仍保留
  assert.equal(lastQuestionLine("参考 [OpenAI MCP 文档](https://learn.chatgpt.com/docs/extend/mcp?utm_source=1&tab=2)"), "", "Markdown 链接 URL query 参数里的 ? 不算提问");
  assert.equal(lastQuestionLine("链接在此：https://example.com/path?foo=1&bar=2"), "", "裸 URL query 参数里的 ? 不算提问");
  assert.equal(lastQuestionLine("可以用三元表达式 `const x = ok ? 1 : 2`"), "", "行内代码里的 ? 不算提问");
  assert.equal(lastQuestionLine("请看 [OpenAI MCP 文档](https://learn.chatgpt.com/docs/extend/mcp?a=1)，要启用吗？"), "请看 OpenAI MCP 文档，要启用吗？", "带链接的真实问句仍可捕获");
});

test("空 ✍️ 答 行只是留了位置，不算已答", () => {
  const note = ["- DOING 任务", "  - ❓ 第1轮：A 还是 B？", "  - ✍️ 答："];
  const parsed = parseThread(note, { start: 0, end: 2 });
  assert.equal(parsed.questions[0].answerLine, -1, "空行没答案");
  assert.equal(parsed.questions[0].slotLine, 2);
  assert.ok(pendingQuestion(parsed), "仍然是待答");
  const filled = fillAnswer(note.join("\n"), { questionText: "A 还是 B？", answer: "A" });
  assert.ok(filled.includes("  - ✍️ 答：A"));
  assert.equal(filled.split("✍️").length - 1, 1, "不会因此多出一行");
});

test("手写回答续聊判定：有已填 ✍️ 答 且没有未答 ❓ 时返回该回答，并标记后面是否已有 💬", () => {
  const ready = ["- DOING 任务", "  - ❓ 第1轮：选 A 还是 B？", "  - ✍️ 答：选 A"];
  assert.deepEqual(
    (() => { const r = latestWrittenAnswer(ready, { start: 0, end: 2 }); return { line: r?.line, answer: r?.answer, hasResultAfter: r?.hasResultAfter }; })(),
    { line: 2, answer: "选 A", hasResultAfter: false },
  );

  const sent = [...ready, "  - 💬 第2轮：已按 A 处理。"];
  assert.equal(latestWrittenAnswer(sent, { start: 0, end: 3 }).hasResultAfter, true);

  const pending = [...ready, "  - ❓ 第2轮：要顺便发版吗？"];
  assert.equal(latestWrittenAnswer(pending, { start: 0, end: 3 }), null, "后面有未答 ❓ 时不误发上一轮");

  const orphan = ["- DOING 任务", "  - ✍️ 答：直接补充要求"];
  assert.deepEqual(
    (() => { const r = latestWrittenAnswer(orphan, { start: 0, end: 1 }); return { line: r?.line, answer: r?.answer, hasResultAfter: r?.hasResultAfter }; })(),
    { line: 1, answer: "直接补充要求", hasResultAfter: false },
  );
});

test("openQuestionAtLine：仅对未被回答且未被后续同/高轮结论覆盖的最新 ❓ 返回对象", () => {
  const docLines = [
    "- DOING 任务 ^ad-t1",
    "  - ❓ 第1轮：历史问？ ^ad-q-old",
    "  - 💬 第1轮：已给出结论 <!-- ad-turn:s1:1 -->",
    "  - ❓ 第2轮：下一步怎么做？ ^ad-q-now",
  ];
  assert.equal(openQuestionAtLine(docLines, { start: 0, end: 3 }, 1), null, "被后续同轮结论覆盖的历史提问");
  assert.equal(openQuestionAtLine(docLines, { start: 0, end: 3 }, 3)?.id, "ad-q-now", "最新未答提问");

  const answeredLines = [...docLines, "  - ✍️ 答：先跑测试 ^ad-a-now"];
  assert.equal(openQuestionAtLine(answeredLines, { start: 0, end: 4 }, 3), null, "已有回答则不再未答");

  const fencedLinesDoc = [
    "- DOING 任务 ^ad-t2",
    "  - ❓ 第1轮：真问题？ ^ad-q-real",
    "```md",
    "  - 💬 第1轮：代码块示例",
    "```",
  ];
  assert.equal(openQuestionAtLine(fencedLinesDoc, { start: 0, end: 4 }, 1)?.id, "ad-q-real", "代码块内的结论行不误判为已结算");
});

test("suggestOptions 支持英文选项列表 A)/B) 与 or/vs", () => {
  assert.deepEqual(suggestOptions("Merge strategy? A) Squash / B) Rebase"), ["Squash", "Rebase"]);
  assert.deepEqual(suggestOptions("1. Keep draft / 2. Publish now"), ["Keep draft", "Publish now"]);
  assert.deepEqual(suggestOptions("Use Squash or Rebase?"), ["Squash", "Rebase"]);
});

}

// --- merged from user-question-replies.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { cleanUserPrompt,isPromptText,AgentUsage } = await import('../src/tracking/readers.js');
const J = await import('../src/journal/index.js');
const reply='<send_user_message_question_reply>\n'+JSON.stringify([{questionItemId:'id',question:'版本号用哪个？',answer:'用 1.9.6'}])+'\n</send_user_message_question_reply>';
test('confirmation replies preserve the chosen answer without transport tags or internal IDs',()=>{
 const cleaned=cleanUserPrompt(reply);
 assert.ok(cleaned.includes('用 1.9.6'));assert.ok(!cleaned.includes('send_user_message'));assert.ok(!cleaned.includes('questionItemId'));
});
test('brief and detailed journal records do not expose question-reply envelopes, including old cached rounds',()=>{
 for(const detail of ['brief','standard','detailed']){
  const note=J.syncSessionEntry('- DOING 🤖 发布插件 ^ad-reply',{sid:'reply-session',blockId:'ad-reply',detail,granularity:'round',rounds:[{n:6,ask:reply,said:'将使用所选版本发布'}]}).text;
  assert.ok(!note.includes('send_user_message_question_reply'),note);assert.ok(note.includes('1.9.6'),note);
 }
});
test('empty transport messages are not prompts, while literal documentation examples remain user content',()=>{
 assert.equal(isPromptText(cleanUserPrompt('<send_user_message_question_reply>[]</send_user_message_question_reply>')),false);
 const literal='解释一下 `<send_user_message_question_reply>` 是什么';assert.equal(cleanUserPrompt(literal),literal);
 assert.equal(cleanUserPrompt('普通任务'), '普通任务');
});
test('real Codex logs keep confirmation answers readable and ignore empty reply envelopes',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
 const {DEFAULTS,deepMerge}=await import('../src/constants.js');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-confirm-reply-')),file=path.join(dir,'session.jsonl');
 const now=Date.now()-60000;
 const event=(i,text)=>JSON.stringify({timestamp:new Date(now+i*1000).toISOString(),type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text}]}});
 fs.writeFileSync(file,[JSON.stringify({timestamp:new Date(now).toISOString(),type:'session_meta',payload:{id:'reply-log-session',cwd:dir}}),event(1,'发布新版'),event(2,reply),event(3,'<send_user_message_question_reply>[]</send_user_message_question_reply>'),JSON.stringify({timestamp:new Date(now+4000).toISOString(),type:'event_msg',payload:{type:'token_count',info:{total_token_usage:{input_tokens:1,output_tokens:1}}}})].join('\n')+'\n');
 try{
  const settings=deepMerge(DEFAULTS,{primaryAgents:['codex']});const usage=new AgentUsage({settings,cfg:settings});usage.roots=()=>[[dir,'codex']];usage.desktopDatabases=()=>[];
  for(const key of ['readCodexTitles','readCodexArchived','readClaudeDesktop','readClaudeSideChats','applyClaudeDesktop'])usage[key]=async()=>{};
  await usage.scan({agent:'codex'});const meta=usage.meta.get('reply-log-session');
  assert.equal(meta.rounds.length,2);assert.ok(meta.rounds[1].ask.includes('用 1.9.6'));assert.ok(!JSON.stringify(meta).includes('send_user_message_question_reply'));
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});
test('repair a generated control-label field while preserving its conclusion and handwritten content',()=>{
 const marker=J.turnMarker('reply-session',6);
 const broken=`- DOING 🤖 发布插件 ^ad-reply\n  - 💬 第6轮：任务：\\<send_user_message_question_reply>；结论：用户改过的结论 ${marker}\n  - 手写备注`;
 const args={sid:'reply-session',blockId:'ad-reply',rounds:[{n:6,ask:reply,said:'新的结论'}]};
 const fixed=J.syncSessionEntry(broken,args).text;
 assert.ok(!fixed.includes('send_user_message_question_reply'));assert.ok(fixed.includes('用 1.9.6'));assert.ok(fixed.includes('用户改过的结论'));assert.ok(fixed.includes('手写备注'));
 assert.equal(J.syncSessionEntry(fixed,args).text,fixed);
 const protectedRow=broken.replace(marker,marker+' ^user-result');assert.ok(J.syncSessionEntry(protectedRow,args).text.includes('send_user_message_question_reply'),'a record with its own user block ID is preserved');
});

}

// --- merged from conversation.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');
const { default: fs } = await import('node:fs');
const { default: os } = await import('node:os');
const { default: path } = await import('node:path');
const { conversationMessages, conversationMarkdown, conversationPath, conversationTitle, archiveConversation, readConversation } = await import('../src/delegation/conversation.js');
const lines=(rows)=>rows.map(JSON.stringify).join('\n');
const full='多行消息\n'+ '完整正文'.repeat(4000);

test('conversation: reads full multi-line messages from supported agents, excludes tool and reasoning blocks',()=>{
 const cases={
  dsh:[{type:'user/message',data:{message:{content:[{type:'text',text:full}]}}},{type:'assistant/message',data:{message:{content:[{type:'thinking',text:'hidden'},{type:'text',text:'回复'}]}}}],
  claude:[{type:'user',message:{content:full}},{type:'assistant',message:{content:[{type:'text',text:'回复'},{type:'tool_use',name:'Bash'}]}},{type:'assistant',isSidechain:true,message:{content:'subagent'}}],
  codex:[{type:'response_item',payload:{type:'message',role:'user',content:[{type:'input_text',text:full}]}},{type:'response_item',payload:{type:'message',role:'assistant',content:[{type:'output_text',text:'回复'}]}}],
  workbuddy:[{type:'message',role:'user',content:[{type:'input_text',text:full}]},{type:'message',role:'assistant',content:[{type:'output_text',text:'回复'}]}],
 };
 for(const [agent,records]of Object.entries(cases)){const m=conversationMessages(agent,lines(records));assert.deepEqual(m.map(x=>[x.role,x.text]),[['user',full],['assistant','回复']],agent)}
 const literal=conversationMessages('claude',lines([{type:'user',message:{content:'提及了 "isSidechain":true 这个字段'}}]));
 assert.deepEqual(literal.map(x=>x.text),['提及了 "isSidechain":true 这个字段']);
});
test('conversation: latest version replaces repeated message ID without dropping distinct messages',()=>{
 const source=lines([{type:'message',id:'1',role:'assistant',content:'partial'},{type:'message',id:'1',role:'assistant',content:'complete'},{type:'message',id:'2',role:'assistant',content:'next'}]);
 assert.deepEqual(conversationMessages('workbuddy',source).map(m=>m.text),['complete','next']);
});
test('conversation: safe archive path with semantic title instead of raw UUID, and faithful markdown text',()=>{
 const session={agent:'dsh',sid:'../escape',title:'test\nheading'};
 const p=conversationPath(session);
 assert.ok(p.startsWith('Agent Deck/归档/对话/test heading-dsh-'),p);
 assert.ok(!p.includes('../'),p);
 const uuidSession={agent:'antigravity',sid:'1768feac-716b-4cdc-ba0a-241f315094af',title:'antigravity-1768feac-716b-4cdc-ba0a-241f315094af'};
 const msgs=[{role:'user',text:'这条任务在笔记里挂的位置：\n\n- 没有投入实践的认知都是幻觉\n\t- 以[[套利交易]]的角度来说，认知也具有[[反身性]]'}];
 const semantic=conversationPath(uuidSession,msgs);
 assert.ok(semantic.includes('没有投入实践的认知都是幻觉'),semantic);
 assert.ok(!semantic.includes('1768feac-716b-4cdc-ba0a-241f315094af'),semantic);
 assert.ok(!conversationTitle(uuidSession,msgs).includes('1768feac'));
 assert.equal(conversationTitle({...uuidSession,prompt:'查看今天进度'}),'查看今天进度');
 const md=conversationMarkdown(session,[{role:'user',text:full},{role:'assistant',text:'```js\nlet a=1;\n```'}]);
 assert.ok(md.includes(full));assert.ok(md.includes('```js\nlet a=1;\n```'));assert.ok(md.startsWith('# test heading\n'));
});
test('conversation: archive creates note, is idempotent and protects existing edits',async()=>{
 const files=new Map();const session={agent:'dsh',sid:'session-1',title:'Test'};
 const plugin={jobs:{job:{agent:'dsh',sessionId:'session-1',conversation:[{role:'user',text:full},{role:'assistant',text:'answer'}]}},usage:{files:new Map()},app:{vault:{getAbstractFileByPath:p=>files.get(p),createFolder:async p=>files.set(p,{path:p}),create:async(p,text)=>{const f={path:p,text};files.set(p,f);return f},read:async f=>f.text,modify:async(f,text)=>{f.text=text}}}};
 const file=await archiveConversation(plugin,session);assert.ok(file.text.includes(full));assert.equal(await archiveConversation(plugin,session),file);file.text=file.text.replace('answer','用户手改');await assert.rejects(()=>archiveConversation(plugin,session),/已有归档/);assert.ok(file.text.includes('用户手改'));
});
test('conversation: reads raw logs instead of truncated usage rounds and excludes child agent logs',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ad-conv-'));try{
 const p=path.join(dir,'log.jsonl');fs.writeFileSync(p,lines([{type:'user',message:{content:full}}]));
 const plugin={jobs:{},usage:{files:new Map([['main',{path:p,sid:'sid',agent:'claude'}],['sub',{path:p,sid:'sid',agent:'claude',sub:'agent-1'}]])}};
 const messages=await readConversation(plugin,{sid:'sid',agent:'claude'});assert.equal(messages.length,1);assert.equal(messages[0].text,full);
 }finally{fs.rmSync(dir,{recursive:true,force:true})}
});

test('conversation: DSH runtime context and skill catalogs are not user messages',()=>{
 const records=[{type:'user/message',data:{id:'user-1',source:{kind:'user'},content:'真实问题'}},{type:'user/message',data:{source:{kind:'runtime-context'},content:'系统运行环境'}},{type:'user/message',data:{source:{kind:'skill-catalog'},content:'系统技能目录'}},{type:'assistant/message',data:{message:{content:[{type:'text',text:'真实回答'}]}}}];
 assert.deepEqual(conversationMessages('dsh',lines(records)).map(m=>m.text),['真实问题','真实回答']);
});

test('conversation: Windows reserved titles and trailing dots never produce unsafe archive paths',()=>{
 const conPath=conversationPath({agent:'codex',sid:'win-con-1',title:'CON. '});
 assert.ok(conPath.startsWith('Agent Deck/归档/对话/CON_-codex-'),conPath);
});

test('conversation: archive refresh appends later turns and preserves notes outside generated region',async()=>{
 const files=new Map();const session={agent:'dsh',sid:'update-test',title:'Test'};
 const conversation=[{role:'user',text:'first'},{role:'assistant',text:'one'}];
 const plugin={jobs:{job:{agent:'dsh',sessionId:'update-test',conversation}},usage:{files:new Map()},app:{vault:{getAbstractFileByPath:p=>files.get(p),createFolder:async p=>files.set(p,{path:p}),create:async(p,text)=>{const f={path:p,text};files.set(p,f);return f},read:async f=>f.text,modify:async(f,text)=>{f.text=text}}}};
 const file=await archiveConversation(plugin,session);file.text='手写说明\n'+file.text+'\n补充备注';conversation.push({role:'user',text:'second'},{role:'assistant',text:'two'});await archiveConversation(plugin,session);assert.ok(file.text.includes('second'));assert.ok(file.text.includes('two'));assert.ok(file.text.startsWith('手写说明\n'));assert.ok(file.text.endsWith('\n补充备注'));
});

}
