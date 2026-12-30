import test from "node:test";
import assert from "node:assert/strict";
import {
  appendProjectLogIndexEntry,
  appendProjectTodoToText,
  buildExternalSessionCards,
  buildProjectLogNoteTemplate,
  classifyProjectBoardColumn,
  collectProjectTasks,
  enrichProjectBoardTasks,
  formatEstimateMinutes,
  parseInlineEstimateMinutes,
  parseProjectTaskSource,
  resolveProjectLogFolder,
  rewriteTaskLineEstimate,
  rewriteTaskLinePriority,
  rewriteTaskLineTitle,
} from "../src/projects/task-model.js";

const projects = { Alpha: ["alpha"], Beta: ["beta"], Both: ["alpha", "beta"] };
const parse = (text, sourcePath, options = {}) => parseProjectTaskSource(text, {
  sourcePath,
  resolveProject: (target) => projects[target] || [],
  resolveReference: (target) => target ? `${target}.md` : "",
  ...options,
});

test("combines historical, current and future daily tasks with project-note tasks", () => {
  const sources = [
    parse("- TODO plan ^project-plan", "Projects/Alpha.md", { defaultProjects: ["alpha"] }),
    parse("- DONE [[Alpha]] old work ^old", "Daily/2020-01-01.md"),
    parse("- DOING [[Alpha]] current work ^now", "Daily/2026-12-09.md"),
    parse("- todo4AI [[Alpha]] future work ^future", "Daily/2030-01-01.md"),
  ];
  const rows = collectProjectTasks(sources);
  assert.equal(rows.length, 4);
  assert.deepEqual(rows.map((row) => row.column), ["todo", "done", "doing", "todo"]);
  assert.ok(rows.every((row) => row.projects.join() === "alpha"));
  assert.equal(rows[2].raw, "- DOING [[Alpha]] current work ^now");
  assert.equal(rows[2].sourcePath, "Daily/2026-12-09.md");
});

test("project inheritance follows headings and parent blocks, with explicit child links taking precedence", () => {
  const text = [
    "- TODO default task", "## [[Alpha]]", "- scope", "  - TODO parent task",
    "    - TODO [[Beta]] explicit child", "    - TODO inherited child", "- TODO sibling",
    "### details", "- TODO heading child", "## unrelated", "- TODO default again",
  ].join("\n");
  const rows = parse(text, "Daily/today.md", { defaultProjects: ["default"] }).tasks;
  assert.deepEqual(rows.map((row) => row.projects), [
    ["default"], ["alpha"], ["beta"], ["alpha"], ["alpha"], ["alpha"], ["default"],
  ]);
  assert.equal(rows[2].parentTitle, "parent task");
  assert.equal(rows[3].parentTitle, "parent task");
  assert.equal(rows[4].parentTitle, "");
});

test("nested real tasks remain distinct and inherit parent project links", () => {
  const rows = parse([
    "- [[Alpha]] release", "  - TODO build ^build", "    - DOING child ^child", "  - TODO test ^test",
  ].join("\n"), "Daily/today.md").tasks;
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.projects), [["alpha"], ["alpha"], ["alpha"]]);
  assert.equal(rows[1].parentTitle, "build");
  assert.equal(rows[2].parentTitle, "");
});

test("indented headings preserve parent task ownership and end with their list scope", () => {
  const rows = parse([
    "## [[Beta]]", "- TODO [[Alpha]] parent ^parent", "  ### Details", "  - TODO child ^child",
    "- TODO heading sibling ^sibling", "- project context [[Alpha]]", "  ## Nested scope",
    "  - TODO context child", "- TODO outer heading again",
  ].join("\n"), "Daily/today.md").tasks;
  assert.deepEqual(rows.map((row) => row.projects), [["alpha"], ["alpha"], ["beta"], ["alpha"], ["beta"]]);
  assert.equal(rows[1].parentTitle, "Alpha parent");
  assert.equal(rows[2].parentTitle, "");
});

test("indented headings cannot let AI record descendants become tasks or leak project scope", () => {
  const rows = parse([
    "## [[Alpha]]", "- 💬 generated summary", "  ### [[Beta]] Suggested plan",
    "  - TODO [[Alpha]] example checklist ^example", "- TODO real sibling ^real",
    "- ❓ generated question", "  ## Suggested follow-up", "  - TODO another example",
    "- TODO another real sibling",
  ].join("\n"), "Daily/today.md").tasks;
  assert.deepEqual(rows.map((row) => row.title), ["real sibling", "another real sibling"]);
  assert.deepEqual(rows.map((row) => row.projects), [["alpha"], ["alpha"]]);
});

test("same titles and identical block ids in different notes do not collapse", () => {
  const rows = collectProjectTasks([
    parse("- TODO identical ^same\n- TODO identical", "one.md", { defaultProjects: ["alpha"] }),
    parse("- TODO identical ^same", "two.md", { defaultProjects: ["alpha"] }),
  ]);
  assert.equal(rows.length, 3);
  assert.equal(new Set(rows.map((row) => row.key)).size, 3);
  assert.ok(rows.every((row) => !row.conflict));
});

test("mirrors and aliases add project ownership to the original without creating duplicate tasks", () => {
  const original = parse("- TODO original ^source", "Daily/old.md");
  const project = parse([
    "- ![[Daily/old#^source|first alias]]", "- [[Daily/old#^source|second alias]] ^mirror",
  ].join("\n"), "Projects/Alpha.md", { defaultProjects: ["alpha"] });
  assert.equal(project.tasks.length, 0);
  assert.equal(project.references.length, 2);
  assert.equal(project.references[1].ownBlockId, "mirror");
  const rows = collectProjectTasks([original, project]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].title, "original");
  assert.equal(rows[0].sourcePath, "Daily/old.md");
  assert.deepEqual(rows[0].projects, ["alpha"]);
  assert.deepEqual(original.tasks[0].projects, [], "collecting does not mutate cached parsed sources");
});

test("standalone embeds and mirror chains propagate ownership to their canonical task", () => {
  const rows = collectProjectTasks([
    parse("- TODO original ^source", "Daily/old.md"),
    parse("- [[Daily/old#^source]] ^middle", "Daily/current.md"),
    parse("![[Daily/current#^middle]] ^project-ref", "Projects/Alpha.md", { defaultProjects: ["alpha"] }),
    parse("- TODO [[Projects/Alpha#^project-ref]]", "Projects/Beta.md", { defaultProjects: ["beta"] }),
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].projects, ["alpha", "beta"]);
});

test("a mirror to another project note inherits the displaying project's ownership", () => {
  const rows = collectProjectTasks([
    parse("- TODO original ^source", "Alpha.md", { defaultProjects: ["alpha"] }),
    parse("- [[Alpha#^source]]", "Beta.md", { defaultProjects: ["beta"] }),
  ]);
  assert.deepEqual(rows[0].projects, ["alpha", "beta"]);
});

test("missing, unresolved and circular mirrors do not fabricate tasks or hang", () => {
  const sources = [
    parse("- [[two#^b]] ^a\n- [[missing#^x]]", "one.md", { defaultProjects: ["alpha"] }),
    parse("- [[one#^a]] ^b", "two.md"),
    parse("- [[unknown#^x]]", "project.md", { defaultProjects: ["beta"], resolveReference: () => "" }),
  ];
  assert.deepEqual(collectProjectTasks(sources), []);
});

test("duplicate ids within one note are conflicts and cannot be a mirror's canonical target", () => {
  const original = parse("- TODO first ^same\n- DONE second ^same", "daily.md");
  const project = parse("- [[daily#^same]]", "project.md", { defaultProjects: ["alpha"] });
  const rows = collectProjectTasks([original, project]);
  assert.equal(rows.length, 2);
  assert.ok(rows.every((row) => row.conflict));
  assert.equal(new Set(rows.map((row) => row.key)).size, 2);
  assert.ok(rows.every((row) => row.projects.length === 0));
});

test("an original and a mirror sharing an id in one source are ambiguous", () => {
  const rows = collectProjectTasks([
    parse("- TODO original ^same\n- [[other#^target]] ^same", "source.md"),
    parse("- TODO target ^target", "other.md"),
    parse("- [[source#^same]]", "project.md", { defaultProjects: ["alpha"] }),
  ]);
  assert.equal(rows[0].conflict, true);
  assert.deepEqual(rows[1].projects, []);
});

test("frontmatter, fences, comments, blockquotes and inline code links are not task/project evidence", () => {
  const rows = parse([
    "---", "example:", "  - TODO metadata", "---", "```md", "- TODO fenced", "```",
    "<!--", "- TODO html comment", "-->", "%%", "- TODO obsidian comment", "%%",
    "> - TODO quoted", "- <!-- TODO commented -->", "- TODO visible <!-- [[Beta]] -->",
    "- TODO `[[Beta]]` example", "- TODO [[Alpha]] actual",
  ].join("\n"), "note.md").tasks;
  assert.deepEqual(rows.map((row) => row.title), ["visible", "Beta example", "Alpha actual"]);
  assert.deepEqual(rows.map((row) => row.projects), [[], [], ["alpha"]]);
});

test("AI conclusions and response subtrees are skipped, while real robot tasks and their children remain", () => {
  const rows = parse([
    "- DOING 🤖 **Real task** ^real", "  - 第1轮：**结论**：example checklist", "    - TODO quoted suggestion",
    "  - ❓ question", "    - TODO question checklist", "  - ✍️ 答：response", "    - TODO response checklist",
    "  - TODO real child ^child", "- DELEGATED 第2轮：accidentally tagged record", "  - TODO nested record",
    "- 🤖 transcript", "  - TODO transcript checklist", "- TODO 🤖 compatibility record", "  - TODO record child",
    "- DONE real completion",
  ].join("\n"), "daily.md", { defaultProjects: ["alpha"] }).tasks;
  assert.deepEqual(rows.map((row) => row.title), ["Real task", "real child", "real completion"]);
  assert.equal(rows[1].parentTitle, "Real task");
});

test("session links bind only to their nearest actual task, not quoted links inside a record", () => {
  const sid = "12345678-1234-1234-1234-123456789abc";
  const rows = parse([
    "- DOING parent ^parent", "  - TODO child ^child",
    `    - 🔗 [Codex：child](codex://threads/${sid})`,
    "  - 第1轮：quoted material", `    - 🔗 [Codex：quoted](codex://threads/${sid})`,
  ].join("\n"), "daily.md").tasks;
  assert.equal(rows[0].sid, "");
  assert.equal(rows[1].sid, sid);
  assert.equal(rows[1].agent, "codex");
});

test("task grammar and columns classify 5 columns for project board (separating paused/failed/cancelled from done)", () => {
  const words = ["TODO", "todo4AI", "DOING", "IN-PROGRESS", "NEEDOK", "TOREVIEW", "DONE", "PAUSED", "QUEUED", "FAILED", "CANCELLED"];
  const rows = parse(words.map((word) => `- ${word} task`).join("\n"), "states.md").tasks;
  assert.equal(rows.length, words.length);
  for (let i = 0; i < words.length; i += 1) {
    assert.equal(rows[i].kw, words[i].toUpperCase());
    assert.equal(rows[i].column, classifyProjectBoardColumn(words[i]));
  }
  assert.deepEqual(
    parse("- [ ] pending\n- [/] running\n- [x] complete\n- [-] cancelled task", "checks.md").tasks.map((row) => row.column),
    ["todo", "doing", "done", "paused"],
  );
  assert.equal(classifyProjectBoardColumn("PAUSED"), "paused");
  assert.equal(classifyProjectBoardColumn("FAILED"), "paused");
});

test("custom checkbox status metadata is honored without treating NON_TASK as a task", () => {
  const taskStatuses = new Map([["i", { type: "IN_PROGRESS" }], ["n", { type: "NON_TASK" }]]);
  const rows = parse("- [i] custom progress\n- [n] ordinary note", "custom.md", { taskStatuses }).tasks;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].kw, "DOING");
});

test("inline code-span comments, 4-space indented code blocks, empty scope headings, and non-task duplicate block IDs behave safely", () => {
  const codeAndIndent = [
    "- note with `<!-- literal` comment",
    "- TODO Visible after inline code ^vis1",
    "",
    "Paragraph ending list scope.",
    "",
    "    - TODO indented code block task",
    "",
    "- scope",
    "  ### [[Beta]]",
    "  - DOING under beta",
    "- TODO After scope",
  ].join("\n");
  const rows = parse(codeAndIndent, "Daily/2026-12-09.md").tasks;
  assert.deepEqual(rows.map((r) => [r.title, r.projects]), [
    ["Visible after inline code", []],
    ["under beta", ["beta"]],
    ["After scope", []],
  ]);

  const nonTaskDup = [
    "- Plain bullet ^dup-id",
    "- TODO Task sharing ID ^dup-id",
  ].join("\n");
  const dupRows = collectProjectTasks([parse(nonTaskDup, "Daily/2026-12-09.md", { defaultProjects: ["alpha"] })]);
  assert.equal(dupRows.length, 1);
  assert.equal(dupRows[0].conflict, true);
});

test("enrichProjectBoardTasks separates live session state, deduplicates seenSids, and buildExternalSessionCards excludes bound sessions", () => {
  const sidBound = "aaaaaaaa-1111-4222-8333-444444444401";
  const sidExt = "bbbbbbbb-1111-4222-8333-444444444402";
  const sidOther = "cccccccc-1111-4222-8333-444444444403";
  const now = Date.now();
  const project = { id: "alpha", name: "Alpha", cwd: "/work/alpha", notePath: "Projects/Alpha.md" };
  const parsed = parse([
    `- TODO Run task ^t1`,
    `  - 🔗 [Codex](codex://threads/${sidBound})`,
    `  - ❓ 第1轮：Need confirm?`,
    `- DONE [[Alpha]] Finished work ^t2`,
  ].join("\n"), "2026-12-09.md", { defaultProjects: ["alpha"] });
  const sessions = [
    { sid: sidBound, agent: "codex", state: "run", cwd: "/work/alpha", title: "Bound", lastAt: now, tokens: 1200, rounds: [{ n: 1 }] },
    { sid: sidExt, agent: "claude", state: "needs-approval", cwd: "/work/alpha", title: "External", lastAt: now - 1000, tokens: 500, rounds: [{ n: 1 }, { n: 2 }] },
    { sid: sidOther, agent: "codex", state: "run", cwd: "/work/beta", title: "Other Proj", lastAt: now },
  ];
  const { tasks, seenSids } = enrichProjectBoardTasks({ tasks: parsed.tasks, project, sessions, now });
  assert.equal(tasks[0].column, "todo");
  assert.equal(tasks[0].runtimeState, "run");
  assert.equal(tasks[0].hasPendingQuestion, true);
  assert.equal(tasks[0].tokens, 1200);
  assert.equal(tasks[1].sourceLabel, "2026-12-09");
  assert.ok(seenSids.has(sidBound));

  const ext = buildExternalSessionCards({ project, sessions, seenSids, now });
  assert.equal(ext.length, 1);
  assert.equal(ext[0].sid, sidExt);
  assert.equal(ext[0].kind, "session");
  assert.equal(ext[0].column, "review");

  const sidNoTitle = "dddddddd-1111-4222-8333-444444444404";
  const sidBlank = "eeeeeeee-1111-4222-8333-444444444405";
  const usageMeta = new Map([
    [sidNoTitle, { rounds: [{ ask: "  排查 hover 截断问题  " }] }],
  ]);
  const extFallback = buildExternalSessionCards({
    project,
    sessions: [
      { sid: sidNoTitle, agent: "antigravity", state: "idle", cwd: "/work/alpha", lastAt: now - 500 },
      { sid: sidBlank, agent: "codex", state: "run", cwd: "/work/alpha", step: "Running unit tests", lastAt: now - 100 },
    ],
    seenSids,
    usageMeta,
    now,
  });
  assert.equal(extFallback[0].title, "排查 hover 截断问题");
  assert.equal(extFallback[1].title, "Running unit tests");
  assert.equal(extFallback.some((c) => /antigravity|codex/i.test(c.title)), false);

  const sidAuto = "ffffffff-1111-4222-8333-444444444406";
  const sidSlug = "99999999-1111-4222-8333-444444444407";
  const sidRevised = "88888888-1111-4222-8333-444444444408";
  const unifiedUsage = {
    titles: new Map([[sidRevised, "客户端修订后的最新名"]]),
    clientTitles: new Set([sidRevised]),
    customTitles: new Set(),
    hasClientTitle: (sid) => sid === sidRevised,
    meta: new Map([[sidRevised, { title: "客户端修订后的最新名", clientTitle: true }]]),
  };
  const extUnified = buildExternalSessionCards({
    project,
    sessions: [
      { sid: sidAuto, agent: "codex", state: "wait", cwd: "/work/alpha", text: "@C:\\Users\\Thinkpad\\Desktop\\tencent-docs-cursor.md 查询文档", lastAt: now - 50 },
      { sid: sidSlug, agent: "cursor", state: "run", cwd: "/work/alpha", text: "C:\\Users\\Thinkpad\\.cursor\\projects\\c-Users-Thinkpad-2026-售前工厂", step: "分析项目结构", lastAt: now - 40 },
      { sid: sidRevised, agent: "workbuddy", state: "wait", cwd: "/work/alpha", title: "早期旧标题", lastAt: now - 30 },
    ],
    seenSids,
    usageMeta: unifiedUsage.meta,
    usage: unifiedUsage,
    autoTitles: { [sidAuto]: { title: "后台模型补齐的标题" }, [sidRevised]: { title: "旧缓存标题" } },
    now,
  });
  assert.equal(extUnified[0].title, "后台模型补齐的标题");
  assert.equal(extUnified[1].title, "分析项目结构");
  assert.equal(extUnified[2].title, "客户端修订后的最新名");
});

test("appendProjectTodoToText inserts under heading when present, supports custom statuses, and binds session links", () => {
  const withHeading = "# Alpha\n\n## 任务看板\n- TODO Existing\n\n## 备忘\n- note\n";
  const res1 = appendProjectTodoToText(withHeading, "New task");
  assert.ok(res1.includes("- TODO Existing\n- TODO New task\n\n## 备忘"));

  const withoutHeading = "# Alpha\n\nSome overview.\n";
  const res2 = appendProjectTodoToText(withoutHeading, "New task");
  assert.ok(res2.endsWith("- TODO New task\n"));

  const promoted = appendProjectTodoToText(withHeading, "Session title", {
    keyword: "PAUSED",
    agent: "codex",
    sid: "11111111-2222-4333-8444-555555555599",
  });
  assert.ok(promoted.includes("- PAUSED Session title\n  - 🔗 [Codex：Session title](codex://threads/11111111-2222-4333-8444-555555555599)\n\n## 备忘"));
});

test("recordLines captures conclusions, Q&A, and handwritten notes while excluding nested tasks and session links", () => {
  const sid = "11111111-2222-4333-8444-555555555501";
  const rows = parse([
    "- DELEGATED Parent task ^p1",
    `  - 🔗 [Codex](codex://threads/${sid})`,
    "  - 第1轮：**任务**：核对；**结论**：Finished check <!-- ad-turn:s1:1 -->",
    "  - ❓ 第1轮：Ready to ship? ^ad-q-1",
    "  - Handwritten note line ^ad-note",
    "  - TODO Child task ^c1",
    "    - Handwritten child note",
  ].join("\n"), "Daily/2026-12-09.md", { defaultProjects: ["alpha"] }).tasks;
  assert.equal(rows[0].hasAiRecord, true);
  assert.deepEqual(rows[0].recordLines, [
    "第1轮：**任务**：核对；**结论**：Finished check",
    "❓ 第1轮：Ready to ship?",
    "Handwritten note line",
  ]);
  assert.equal(rows[1].hasAiRecord, false);
  assert.deepEqual(rows[1].recordLines, ["Handwritten child note"]);

  const sidFallback = "11111111-2222-4333-8444-555555555599";
  const { tasks } = enrichProjectBoardTasks({
    tasks: [parse(`- TODO Bound ^b1\n  - 🔗 [Codex](codex://threads/${sidFallback})`, "2026-12-09.md", { defaultProjects: ["alpha"] }).tasks[0]],
    usageMeta: new Map([[sidFallback, { rounds: [{ n: 1, ask: "Check build", said: "All green" }] }]]),
  });
  assert.equal(tasks[0].hasAiRecord, true);
  assert.deepEqual(tasks[0].recordLines, ["❓ Check build", "💬 All green"]);
});

test("resolveProjectLogFolder, buildProjectLogNoteTemplate, and appendProjectLogIndexEntry handle explicit/exclusive/shared paths idempotently", () => {
  assert.equal(resolveProjectLogFolder({ name: "MemoryOS", notePath: "MemoryOS/MemoryOS.md", exclusiveDir: "MemoryOS" }), "MemoryOS/日志");
  assert.equal(resolveProjectLogFolder({ name: "MemoryOS", notePath: "Projects/MemoryOS.md", logFolder: "logs/memoryos" }), "Projects/logs/memoryos");
  assert.equal(resolveProjectLogFolder({ name: "Alpha", notePath: "Projects/Alpha.md" }), "Projects/Alpha/日志");
  assert.equal(resolveProjectLogFolder({ name: "Bad", notePath: "Projects/Bad.md", logFolder: "../../etc" }), "");

  const tpl = buildProjectLogNoteTemplate({ projectName: "MemoryOS", day: "2026-12-09", title: "梳理" });
  assert.ok(tpl.includes('project: "MemoryOS"') && tpl.includes("date: 2026-12-09") && tpl.includes("# 2026-12-09 梳理"));

  const note = "# MemoryOS\n\n## 日志索引\n- [[MemoryOS/日志/2026-12-08 梳理|2026-12-08 梳理]]\n";
  const r1 = appendProjectLogIndexEntry(note, { logPath: "MemoryOS/日志/2026-12-09 梳理.md", summary: "状态同步" });
  assert.equal(r1.changed, true);
  assert.ok(r1.text.includes("- [[MemoryOS/日志/2026-12-09 梳理|2026-12-09 梳理]]：状态同步"));
  const r2 = appendProjectLogIndexEntry(r1.text, { logPath: "MemoryOS/日志/2026-12-09 梳理.md" });
  assert.equal(r2.changed, false);
});

test("inline estimate parsing and line rewriters preserve block IDs and track parentLine/titleMarkdown", () => {
  assert.equal(parseInlineEstimateMinutes("- TODO Fix bug ~30m ^ad-1"), 30);
  assert.equal(parseInlineEstimateMinutes("- TODO Refactor ~1.5h"), 90);
  assert.equal(parseInlineEstimateMinutes("- TODO Build ~1h20m"), 80);
  assert.equal(parseInlineEstimateMinutes("- TODO 预计 45分钟"), 45);
  assert.equal(parseInlineEstimateMinutes("- TODO Watch `~15m` in code"), null);
  assert.equal(formatEstimateMinutes(30), "30m");
  assert.equal(formatEstimateMinutes(90), "1.5h");
  assert.equal(formatEstimateMinutes(120), "2h");

  assert.equal(rewriteTaskLineEstimate("- TODO Ship release ^b1", 45), "- TODO Ship release ~45m ^b1");
  assert.equal(rewriteTaskLineEstimate("- TODO Ship release ~30m ^b1", 0), "- TODO Ship release ^b1");
  assert.equal(rewriteTaskLinePriority("- TODO Ship release ^b1", "A"), "- TODO [#A] Ship release ^b1");
  assert.equal(rewriteTaskLinePriority("- TODO [#A] Ship release ^b1", ""), "- TODO Ship release ^b1");
  assert.equal(rewriteTaskLineTitle("- TODO [#A] Old title @codex ~30m ^b1", "New title"), "- TODO [#A] New title @codex ~30m ^b1");

  const parsed = parse("- TODO Parent **task** ~1h ^p1\n  - TODO Child item ~20m ^c1\n", "Daily/2026-12-13.md", { defaultProjects: ["alpha"] }).tasks;
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].titleMarkdown, "Parent **task** ~1h");
  assert.equal(parsed[0].estimateMinutes, 60);
  assert.equal(parsed[0].parentLine, -1);
  assert.equal(parsed[1].parentLine, 0);
  assert.equal(parsed[1].estimateMinutes, 20);
});

test("honest 3-tier timestamp policy: inline clock, frontmatter date, and undated project backlog invariant", () => {
  const journalSource = parse([
    "- DONE **09:30** Morning task ^j1",
    "- DOING 🤖 01:15–01:45 Late night session ^j2",
    "- TODO Plain journal item ^j3",
  ].join("\n"), "Daily/2026-12-20.md", { defaultProjects: ["alpha"] });

  const logSource = parse([
    "---",
    "project: Alpha",
    "date: 2026-12-18",
    "---",
    "- TODO Log note task without path date ^l1",
  ].join("\n"), "Projects/Alpha/日志/ArchitectureReview.md", { defaultProjects: ["alpha"] });

  const projectSource = parse([
    "---",
    "type: project",
    "project-name: Alpha",
    "---",
    "- TODO Undated backlog item ^u1",
  ].join("\n"), "Projects/Alpha.md", { defaultProjects: ["alpha"] });

  const { tasks } = enrichProjectBoardTasks({
    tasks: collectProjectTasks([journalSource, logSource, projectSource]),
    project: { id: "alpha", name: "Alpha", notePath: "Projects/Alpha.md", notePaths: ["Projects/Alpha.md"] },
    dayCutoffHours: 8,
  });
  const byId = new Map(tasks.map((x) => [x.blockId, x]));

  // Exact inline clock
  assert.equal(byId.get("j1").tsPrecision, "exact");
  assert.equal(byId.get("j1").tsSource, "inline-clock");
  assert.equal(new Date(byId.get("j1").eventTs).getHours(), 9);
  assert.equal(new Date(byId.get("j1").eventTs).getMinutes(), 30);

  // Early-morning 01:15 rolls over past midnight under dayCutoffHours=8
  assert.equal(byId.get("j2").tsPrecision, "exact");
  assert.equal(new Date(byId.get("j2").eventTs).getDate(), 21);
  assert.equal(new Date(byId.get("j2").eventTs).getHours(), 1);

  // Journal task without inline clock stays day-only
  assert.equal(byId.get("j3").tsPrecision, "day");
  assert.equal(byId.get("j3").tsSource, "journal-day");
  assert.equal(byId.get("j3").day, "2026-12-20");

  // Frontmatter date on non-dated filename gets day precision
  assert.equal(byId.get("l1").tsPrecision, "day");
  assert.equal(byId.get("l1").tsSource, "note-date");
  assert.equal(byId.get("l1").day, "2026-12-18");

  // Shift-Left Invariant 1: undated project-note task NEVER fabricates a timestamp
  assert.equal(byId.get("u1").tsPrecision, "none");
  assert.equal(byId.get("u1").tsSource, "none");
  assert.equal(byId.get("u1").eventTs, 0);
  assert.equal(byId.get("u1").sortTs, 0);
});
