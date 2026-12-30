// Consolidated test suite: organize-journal.test.mjs

// --- merged from organize-journal.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: path } = await import('node:path');
const { default: assert } = await import('node:assert/strict');
const { planJournal, renderJournal, DONE_HEADING, ACTIVE_HEADING, orderMorningSleep } = await import('../src/journal/organize.js');
const { taskLineAt } = await import('../src/journal/index.js');
const { sameFolder } = await import('../src/infra/platform.js');

test("organize journal", async () => {
const sid = '11111111-2222-3333-4444-555555555555';

{
  const meeting = '- 10:00–11:00 上午会议';
  const sleep = '- 02:46–09:42 😴 睡觉 ^sleep-record';
  const child = '  - 原有备注 [[日记链接]]';
  const note = ['---', 'day: 2026-11-30', '---', '## 固定事件', meeting, '', sleep, child, '', '## 备注', '```md', meeting, sleep, '```', ''];
  const plugin = { app: { plugins: { plugins: { 'nautilus-spiral': { api: { parseJournal: text => text.split(/\r?\n/).flatMap((line, i) =>
    line === meeting ? [{ kind: 'event', line: i }] : line === sleep ? [{ kind: 'event', line: i, morningSleep: true }] : [],
  ) } } } } } };
  const original = note.join('\r\n');
  const actual = orderMorningSleep(plugin, original);
  assert.equal(actual, ['---', 'day: 2026-11-30', '---', '## 固定事件', sleep, child, meeting, '', '', '## 备注', '```md', meeting, sleep, '```', ''].join('\r\n'));
  assert.equal(orderMorningSleep(plugin, actual), actual);
  assert.equal(orderMorningSleep({}, original), original);
}
const source = [
  '---', 'journal: 每日', '---',
  '- DONE 09:00 手写完成',
  '- DOING 活动 ^ad-active',
  '  - 💬 回复',
  '  - 手写子项',
  '- TODO 手动任务',
  '- PAUSED 已归档 ^custom',
  `  - 🔗 [Codex](codex://threads/${sid})`,
  '- 手写正文',
  '```md',
  '- DONE 示例 ^ad-code',
  '```',
].join('\n');

const options = { archived: new Set([sid]) };
const plan = planJournal(source, options);

// Only AI blocks are organized; hand-written tasks stay where written.
// An archived session counts as finished even when the keyword says otherwise.
assert.equal(plan.done.length, 1);
const archived = plan.done.find((e) => e.text.includes('已归档'));
assert.ok(archived.text.startsWith('- DONE'), 'archived task is rewritten as DONE');
assert.equal(archived.ai, true, 'archived task is an AI block');

// Only the real AI block is left in the active band.
assert.equal(plan.active.length, 1);
assert.equal(plan.active[0].keyword, 'DOING');
assert.ok(plan.active[0].text.includes('  - 手写子项'));

const out = renderJournal(plan);
assert.ok(out.startsWith('---\njournal: 每日\n---\n\n---\n## 已完成\n- DONE 已归档'), 'front matter stays on top, the region opens with its own rule');
assert.ok(out.includes('\n---\n\n- DONE 09:00 手写完成'), 'hand-written DONE stays in user notes');
assert.ok(out.indexOf(DONE_HEADING) < out.indexOf(ACTIVE_HEADING), 'finished band comes first');
assert.ok(out.includes(`\n---\n${ACTIVE_HEADING}`), 'one rule between the bands');
assert.ok(out.includes('\n---\n\n- DONE 09:00 手写完成\n- TODO 手动任务'), 'second rule before the user notes');
assert.ok(out.includes('```md\n- DONE 示例 ^ad-code\n```'), 'fenced examples are untouched');
assert.ok(out.includes('- 手写正文'));
assert.equal(renderJournal(planJournal(out, options)), out, 'layout is idempotent');

// Legacy generated headings are rebuilt, not duplicated.
const legacy = `${DONE_HEADING}\n\n- DONE 旧 ^ad-old\n\n${ACTIVE_HEADING}\n\n### TODO\n\n- TODO 新的 ^ad-new\n\n## 备注\n\n保留\n`;
const rebuilt = renderJournal(planJournal(legacy));
assert.equal((rebuilt.match(/## 已完成/g) || []).length, 1);
assert.equal((rebuilt.match(/## 进行中/g) || []).length, 1);
assert.ok(!rebuilt.includes('AI · '), 'the old AI · prefix is gone');
assert.ok(rebuilt.includes('## 备注\n\n保留'));

// A rule that opened the note used to survive into the leftover text and stack
// another divider on top of the generated one, so every run added a line.
const stacked = '---\n\n- TODO AI 块 ^ad-s\n\n- TODO 手写\n';
const once = renderJournal(planJournal(stacked));
const twice = renderJournal(planJournal(once));
assert.equal(once, twice, 'a leading rule does not accumulate on repeated runs');
assert.ok(!/\n---\n\n---\n/.test(once), 'the generated rule is not followed by another one');

// Journals written by 1.7.0 carry the old "AI · " headings and are migrated.
const shipped = '## AI · 已完成\n\n- DONE 旧的 ^ad-old\n\n---\n\n## AI · 进行中\n\n- TODO 新的 ^ad-new\n';
const migrated = renderJournal(planJournal(shipped));
assert.ok(!migrated.includes('AI · '), 'legacy headings are rewritten');
assert.ok(migrated.startsWith('---\n## 已完成\n- DONE 旧的'), 'legacy finished block moves under the new heading, inside the region');

// Grouping order and turn sorting inside the active band.
const unsorted = '- PAUSED 暂停 ^ad-p\n- DOING 一轮 ^ad-one\n- TOREVIEW 待看 ^ad-review\n- DOING 十轮 ^ad-ten\n';
const turns = new Map([['ad-one', 1], ['ad-ten', 10]]);
const sorted = renderJournal(planJournal(unsorted, { turns }));
assert.ok(sorted.indexOf('### DOING') < sorted.indexOf('### TOREVIEW'));
assert.ok(sorted.indexOf('### TOREVIEW') < sorted.indexOf('### PAUSED'));
assert.ok(sorted.indexOf('十轮') < sorted.indexOf('一轮'));

// Indented (non-top-level) AI children under any parent stay untouched in place.
const nested = '- 手写父项\n  - TODO AI 子项 ^ad-child\n    - 💬 记录\n  - 手写兄弟\n';
const nestedOut = renderJournal(planJournal(nested));
assert.equal(nestedOut, nested, 'indented AI children under a manual parent are not touched');

// A rule the user wrote under their own text is theirs; only the ones this
// function generates are rebuilt.
const ownRule = '- TODO AI 块 ^ad-rule\n- 手写段落\n\n---\n\n- TODO 手写待办\n';
const ownOut = renderJournal(planJournal(ownRule));
assert.ok(ownOut.includes('- 手写段落\n\n---\n\n- TODO 手写待办'), 'a hand-written rule survives');
// Opening rule, closing rule, and the user's own rule in the notes area.
assert.equal((ownOut.match(/^---$/gm) || []).length, 3, 'region rules plus the hand-written one');

// A note with no AI blocks keeps its own text untouched: no heading, no rule.
assert.equal(renderJournal(planJournal('---\nk: v\n---\n\n- 手写\n')), '---\nk: v\n---\n\n- 手写\n');

// A task-looking line inside a fence is a code sample, not something to edit.
assert.equal(taskLineAt(['```md', '- DONE 示例 ^ad-code', '```', '', '- TODO 真任务'], 1), -1, 'fenced code is not a task');
assert.equal(taskLineAt(['```md', '- DONE 示例 ^ad-code', '```', '', '- TODO 真任务'], 4), 4);

// Nothing moves without AI content.
const plain = '- TODO 只有手写\n- DONE 手写的完成\n';
const plainPlan = planJournal(plain);
assert.equal(plainPlan.active.length, 0);
assert.equal(plainPlan.done.length, 0);
assert.equal(renderJournal(plainPlan), plain);

// The ⌘⇧D command finds the whole block, wherever the cursor sits inside it.
const block = ['- DOING 10:00 干活 ^ad-b', '\t- 💬 记录', '\t\t- 更深'].concat(['- TODO 下一条']);
assert.equal(taskLineAt(block, 0), 0);
assert.equal(taskLineAt(block, 1), 0, 'a child line resolves to its parent task');
assert.equal(taskLineAt(block, 2), 0);
assert.equal(taskLineAt(block, 3), 3);
assert.equal(taskLineAt(['', '- TODO 孤立'], 0), -1, 'a blank line has no block');

// --- the plugin must never eat content it did not write --------------------

{
  // A second run must not delete the user's own "### TODO / ### API" headings
  // that sit below the generated band: only keyword subheads are generated.
  const once = renderJournal(planJournal(source));
  const withNotes = `${once}\n我的笔记：\n\n### TODO\n这里是用户写的\n\n### API\n说明\n`;
  const twice = renderJournal(planJournal(withNotes));
  assert.ok(twice.includes('### TODO\n这里是用户写的'), 'user ### TODO heading survives');
  assert.ok(twice.includes('### API\n说明'), 'user ### API heading survives');
  assert.equal(twice, withNotes, 'second run leaves the note alone');
}

{
  // A code sample that shows the generated headings is content, not a band.
  const sample = '- DONE a ^ad-a\n\n```md\n## 已完成\n- DONE 示例\n\n\n两行空行之后\n```\n\n- 手写正文\n';
  const out = renderJournal(planJournal(sample));
  assert.ok(out.includes('```md\n## 已完成\n- DONE 示例\n\n\n两行空行之后\n```'), 'fenced sample untouched, blank run kept');
  assert.ok(out.startsWith(`---\n${DONE_HEADING}\n- DONE a`), 'the real finished task still moves');
}

{
  // A properties block longer than 80 lines is still front matter.
  const fm = ['---', ...Array.from({ length: 120 }, (_, i) => `k${i}: v${i}`), '---', '', '- TODO 任务 ^ad-fm', '- 手写'].join('\n');
  const out = renderJournal(planJournal(fm));
  assert.ok(out.startsWith('---\nk0: v0'), 'long front matter stays at the top');
  assert.ok(out.includes('k119: v119\n---'), 'the closing rule is still there');
  assert.equal((out.match(/^---$/gm) || []).length, 4, 'no stray rule is left behind');
}

{
  // CRLF notes keep their line endings.
  const crlf = '- DONE x ^ad-x\r\n- DOING y ^ad-y\r\n- 手写\r\n';
  const out = renderJournal(planJournal(crlf));
  assert.ok(out.includes('\r\n'), 'CRLF preserved');
  assert.equal(/[^\r]\n/.test(out), false, 'no bare LF is introduced');
  assert.equal(renderJournal(planJournal(out)), out, 'CRLF output is stable across runs');
}

{
  // The keyword subheads are generated inside the active band only, and a block
  // that leaves the band leaves its heading behind otherwise.
  const sid = '11111111-2222-3333-4444-555555555555';
  const doc = ['## 已完成', '- DONE a ^ad-a', '', '---', '', '## 进行中', '### DOING', '- DOING b', `  - 🔗 [Codex](codex://threads/${sid})`, '', '我的笔记', ''].join('\n');
  const laid = renderJournal(planJournal(doc));
  assert.ok(laid.includes('### DOING\n- DOING b'), 'the active band gets its subhead');
  const archived = renderJournal(planJournal(laid, { archived: new Set([sid]) }));
  assert.equal(/### DOING/.test(archived), false, 'no stale subhead once the block is archived');
  assert.ok(archived.includes('- DONE b'), 'the block itself moved to the finished band');
  assert.ok(archived.includes('我的笔记'), 'user notes stay');

  // Two bands, two subheads: the second one is still generated and stripped.
  const two = ['## 进行中', '### DOING', '- DOING a', '  - 💬 记录', '### PAUSED', '- PAUSED b', '  - 💬 记录', '', '用户笔记', ''].join('\n');
  const once2 = renderJournal(planJournal(two, { tracked: new Map([['', new Set(['x'])]]), turns: new Map([['', 1]]) }));
  assert.equal(renderJournal(planJournal(once2, { tracked: new Map([['', new Set(['x'])]]), turns: new Map([['', 1]]) })), once2, 'multi-band layout is stable');
}

{
  // The region opens with its own rule, and everything above that rule is the
  // user's: it stays where it is and is never pulled into the generated bands.
  const doc = '# 随笔\n\n先写两句自己的想法\n\n## 已完成\n- DONE 旧的 ^ad-old\n\n---\n\n- TODO 手写\n';
  const out = renderJournal(planJournal(doc));
  assert.ok(out.startsWith('# 随笔\n\n先写两句自己的想法\n\n---\n## 已完成'), 'notes above the region stay above it');
  assert.ok(out.includes('- DONE 旧的\n\n---\n\n- TODO 手写'), 'the user text below still follows the closing rule');
  assert.equal(renderJournal(planJournal(out)), out, 'stable with notes above the region');
  assert.equal((out.match(/^---$/gm) || []).length, 2, 'one opening rule, one closing rule');
}

{
  // The region already exists: the opening rule is reused, not stacked.
  const framed = '---\n## 进行中\n### DOING\n- DOING a ^ad-a\n\n---\n\n我的笔记\n';
  const out = renderJournal(planJournal(framed));
  assert.equal(out, framed, 'a framed note is left as it is');
  assert.equal(planJournal(framed).insertAt, 5, 'new records go right after the band, inside the region');
}

{
  // `- ---` 是 done-to-top 的分区线，不是我们能删的旧分割线
  const doc = ['- 记一笔', '- ---', '- TODO 手写', '- ---', '- 又一段'].join('\n');
  const out = renderJournal(planJournal(doc));
  assert.equal((out.match(/^- ---$/gm) || []).length, 2, 'list-form separators survive organize');
}

{
  // 框外由本插件写下的记录块被收进区域一次；框外的手写内容不动
  const doc = [
    '- 手写想法',
    '- DOING 03:00 🤖 跑着的活 ^ad-out',
    '\t- 💬 结论',
    '- 另一段手写',
    '',
    '---',
    '## 进行中',
    '### DOING',
    '- DOING 老记录 ^ad-in',
    '',
    '---',
    '',
    '笔记',
  ].join('\n');
  const out = renderJournal(planJournal(doc));
  assert.ok(out.indexOf('## 进行中') < out.indexOf('跑着的活'), 'stray AI block is adopted into the band');
  assert.ok(out.indexOf('手写想法') < out.indexOf('## 进行中'), 'user text above the rule stays above');
  assert.ok(out.indexOf('另一段手写') < out.indexOf('## 进行中'), 'all user text above the rule stays above');
  assert.equal((out.match(/跑着的活/g) || []).length, 1, 'adopted block is not duplicated');
  assert.equal(renderJournal(planJournal(out)), out, 'adoption happens once');
}

{
  // journal-tidy 的分组容器：没有状态关键词、只标 🤖；子块全 DONE 才整块进已完成
  const allDone = ['- 🤖 Agent 记录 · 2 条', '\t- DONE 甲 ^ad-a', '\t- DONE 乙 ^ad-b'].join('\n');
  const plan1 = planJournal(allDone);
  assert.equal(plan1.done.length, 1, 'all-done container counts as finished');
  assert.equal(plan1.active.length, 0);
  assert.ok(plan1.done[0].text.startsWith('- 🤖 Agent 记录 · 2 条'), 'container keeps its children');
  const mixed = ['- 🤖 Agent 记录 · 2 条', '\t- DONE 甲 ^ad-a', '\t- DOING 乙 ^ad-b'].join('\n');
  const plan2 = planJournal(mixed);
  assert.equal(plan2.done.length, 0, 'mixed container is not finished');
  assert.equal(plan2.active.length, 1, 'a container with unfinished records stays active');
  assert.ok(plan2.active[0].text.includes('DONE 甲') && plan2.active[0].text.includes('DOING 乙'), 'container is not split');
}

{
  // 已完成区按对话轮数降序，同轮数保持原文顺序
  const doc = ['## 已完成', '- DONE 甲 ^ad-a', '\t- ❓ 第2轮：问', '- DONE 乙 ^ad-b', '\t- ❓ 第9轮：问', '- DONE 丙 ^ad-c'].join('\n');
  const out = renderJournal(planJournal(doc));
  const order = ['乙', '甲', '丙'].map((n) => out.indexOf(`DONE ${n}`));
  assert.deepEqual([...order].sort((a, b) => a - b), order, 'finished band sorted by turns, ties keep order');
}

{
  // 用户手动把多个 AI 日志合并/缩进到非 AI 父项下（无论在框内或框外规则上方），整理日志不得拆散或篡改层级
  const grouped = [
    '- [[Agent Deck开发日志]]',
    '\t- TOREVIEW 🤖 21:07-21:21 agent-deck -> 子任务甲 ^ad-g1',
    '\t\t- 💬 第2轮：结论甲',
    '\t- PAUSED 🤖 17:33-18:57 agent-deck -> 子任务乙 ^ad-g2',
    '\t\t- 💬 第16轮：结论乙',
    '\t- DONE 🤖 06:44-07:11 agent-deck -> 已完成子项 ^ad-g3',
    '',
    '---',
    '## 进行中',
    '### DOING',
    '- DOING 独立未分组 ^ad-solo',
    '',
    '---',
    '',
    '- 随手笔记',
  ].join('\n');
  const out = renderJournal(planJournal(grouped));
  assert.ok(
    out.startsWith('- [[Agent Deck开发日志]]\n\t- TOREVIEW 🤖 21:07-21:21 agent-deck -> 子任务甲 ^ad-g1\n\t\t- 💬 第2轮：结论甲\n\t- PAUSED 🤖 17:33-18:57 agent-deck -> 子任务乙 ^ad-g2\n\t\t- 💬 第16轮：结论乙\n\t- DONE 🤖 06:44-07:11 agent-deck -> 已完成子项 ^ad-g3'),
    'manually grouped AI logs above the frame stay intact with original hierarchy',
  );
  assert.equal((out.match(/子任务甲/g) || []).length, 1);
  assert.equal((out.match(/已完成子项/g) || []).length, 1);
  assert.equal(renderJournal(planJournal(out)), out, 'manual group stays untouched across repeated runs');
}

{
  // 把未完成的 AI 日志缩进到另一条已归档 AI 日志下时，保留嵌套层级且不因父会话归档误翻为 DONE
  const archivedSid = '22222222-3333-4444-5555-666666666666';
  const mergedAi = [
    `- PAUSED 🤖 父记录 ^ad-p`,
    `\t- 🔗 [Codex](codex://threads/${archivedSid})`,
    `\t- DOING 🤖 合并进来的子记录 ^ad-c`,
    `\t\t- 💬 还在推进`,
  ].join('\n');
  const out = renderJournal(planJournal(mergedAi, { archived: new Set([archivedSid]) }));
  assert.ok(out.includes('## 进行中'), 'stays active while nested AI child is still open');
  assert.ok(out.includes('\t- DOING 🤖 合并进来的子记录 ^ad-c'), 'nested AI child hierarchy preserved');
}

console.log('PASS journal layout: finished band on top, rule, grouped AI log, rule, user notes; front matter, fences, nesting and idempotence preserved');
});

test("journal can sort by activity both ways and retain undated blocks, ties and child records", () => {
  const input = [
    "- DOING 🤖 **[[Alpha]] -> Early** ^ad-early",
    "  - ⏱ 08:00–08:15 · 共 15m",
    "- PAUSED 🤖 **[[Beta]] -> Recent** ^ad-recent",
    "  - ⏱ 12:00–13:10 · 共 70m",
    "  - 子代理 · 1 <!-- ad-child-group:parent -->",
    "    - Child record ^agy-child",
    "- DOING 🤖 **Same time** ^ad-tie",
    "  - ⏱ 13:00–13:10 · 共 10m",
    "- DOING 🤖 **Undated** ^ad-undated",
    "- DONE 🤖 **[[Alpha]] -> Completed** ^ad-done",
    "  - ⏱ 10:00–10:10 · 共 10m",
  ].join("\n");
  const list = order => planJournal(input, { ordering: { order } }).active.map(e => e.blockId);
  assert.deepEqual(list("newest"), ["ad-recent", "ad-tie", "ad-early", "ad-undated"]);
  assert.deepEqual(list("oldest"), ["ad-early", "ad-recent", "ad-tie", "ad-undated"]);
  assert.deepEqual(list("status"), ["ad-early", "ad-tie", "ad-undated", "ad-recent"]);

  const options = { ordering: { order: "newest", groupByProject: true, ungroupedLabel: "No project" } };
  const output = renderJournal(planJournal(input, options));
  assert.match(output, /### Beta <!-- ad-journal-project -->\n- PAUSED [\s\S]*?Child record \^agy-child/);
  // Custom ordering keeps the same identifier cleanup as the default order.
  assert.match(output, /- DONE 🤖 .*\*\*\[\[Alpha\]\] -> Completed\*\*$/m);
  assert.match(output, /### No project <!-- ad-journal-project -->/);
  assert.equal(renderJournal(planJournal(output, options)), output);
  assert.doesNotMatch(renderJournal(planJournal(output)), /ad-journal-project/);
});

test("daily journal controls are scoped to the configured folder and date format", async () => {
  const { isDailyJournalPath } = await import("../src/constants.js");
  const cfg = { journalFolder: "Journal", journalFormat: "YYYY/MM/YYYY-MM-DD" };
  assert.equal(isDailyJournalPath(null, cfg, "Journal/2026/12/2026-12-10.md"), true);
  assert.equal(isDailyJournalPath(null, cfg, "Journal/project.md"), false);
  assert.equal(isDailyJournalPath(null, cfg, "Other/2026/12/2026-12-10.md"), false);
});

test("journal ordering only reads tracked sessions when a custom order is on", async () => {
  const { buildJournalOrdering } = await import("../src/journal/ordering.js");
  const meta = { [Symbol.iterator]() { throw new Error("status order must not walk sessions"); } };
  const status = buildJournalOrdering({ app: null, settings: { journalTaskOrder: "bogus" }, meta, filePath: "x.md" });
  assert.equal(status.order, "status");
  assert.equal(status.sessions.size, 0);
  const projectRoot = path.resolve("/w/alpha");
  const grouped = buildJournalOrdering({
    app: null, settings: { journalGroupByProject: true, projectFolders: { Alpha: projectRoot } },
    meta: new Map([["11111111-2222-3333-4444-555555555555", { cwd: path.join(projectRoot, "src"), remoteHost: "" }]]), filePath: "x.md",
  });
  assert.equal(grouped.sessions.get("11111111-2222-3333-4444-555555555555").project, "Alpha");
  assert.equal(grouped.projectFromLink("Projects/Alpha"), "Alpha");
});

test("firstJournalLine skips layout markers and HTML/Obsidian comments, and Reading View mounts controls", async () => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { firstJournalLine, renderJournalSortControls } = await loadPluginBundle(
    "export { firstJournalLine, renderJournalSortControls } from './src/ui/editor/journal-sort-controls.js';",
    {
      extraStubs: {
        "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function stateIcon(){};",
        "src/ui/modals/project-folder-modal.js": "export function openAddProjectFolder(){};",
      },
    },
  );

  const layoutFirst = [
    "---",
    "journal: 每日",
    "---",
    "",
    "<!-- agent-deck:layout:start -->",
    "",
    "---",
    "<!-- agent-deck:section:done:heading -->",
    "## 已完成",
  ];
  assert.equal(firstJournalLine(layoutFirst), 6);

  const multiComment = [
    "---",
    "day: 2026-12-15",
    "---",
    "<!--",
    "multi-line comment",
    "-->",
    "%%",
    "obsidian comment",
    "%%",
    "%% single %%",
    "- 第一条正文",
  ];
  assert.equal(firstJournalLine(multiComment), 10);

  const frontmatterOnly = ["---", "day: 2026-12-15", "---", "", "<!-- only comment -->"];
  assert.equal(firstJournalLine(frontmatterOnly), -1);

  const makeEl = (tag = "div", opts = {}) => {
    const attrs = new Map(Object.entries(opts.attr || {}));
    const node = {
      tagName: tag.toUpperCase(),
      className: opts.cls || "",
      textContent: opts.text || "",
      children: [],
      attributes: attrs,
      disabled: false,
      value: "",
      setAttribute(k, v) { attrs.set(k, String(v)); },
      getAttribute(k) { return attrs.get(k) ?? null; },
      createEl(t, o) { const c = makeEl(t, o); node.children.push(c); return c; },
      createDiv(o) { return node.createEl("div", o); },
      createSpan(o) { return node.createEl("span", o); },
      prepend(c) { node.children.unshift(c); },
      after(c) { node.children.push(c); },
      remove() { node.removed = true; },
      empty() { node.children = []; },
      querySelector(sel) {
        const cls = sel.startsWith(".") ? sel.slice(1) : "";
        const walk = (root) => {
          for (const child of root.children) {
            if (cls && String(child.className).split(/\s+/).includes(cls)) return child;
            if (!cls && child.tagName?.toLowerCase() === sel.toLowerCase()) return child;
            const nested = walk(child);
            if (nested) return nested;
          }
          return null;
        };
        return walk(node);
      },
    };
    return node;
  };

  const fullText = layoutFirst.join("\n");
  const file = { path: "日记/2026_12_15.md" };
  const plugin = {
    settings: { journalFolder: "日记", journalFormat: "YYYY_MM_DD", journalTaskOrder: "newest", journalGroupByProject: true },
    store: { days: {} },
    app: { vault: { getAbstractFileByPath: (p) => (p === file.path ? file : null) } },
  };
  const hrEl = makeEl("div");
  const commentEl = makeEl("div");
  renderJournalSortControls(commentEl, plugin, {
    sourcePath: file.path,
    getSectionInfo: () => ({ lineStart: 4, lineEnd: 4, text: fullText }),
  });
  assert.equal(commentEl.querySelector(".ad-journal-sort-controls"), null);

  const cleanup = renderJournalSortControls(hrEl, plugin, {
    sourcePath: file.path,
    getSectionInfo: () => ({ lineStart: 6, lineEnd: 6, text: fullText }),
  });
  const bar = hrEl.querySelector(".ad-journal-sort-controls");
  assert.ok(bar, "mounts on visible --- rule after layout:start");
  const orderBtn = bar.querySelector(".ad-journal-sort__order");
  const groupBtn = bar.querySelector(".ad-journal-sort__group");
  assert.equal(orderBtn?.tagName, "BUTTON");
  assert.equal(groupBtn?.tagName, "BUTTON");
  assert.equal(orderBtn?.querySelector(".ad-journal-sort__label")?.textContent, "排序: 时间倒序");
  assert.equal(groupBtn?.querySelector(".ad-journal-sort__label")?.textContent, "按项目分组");
  orderBtn.onclick?.({ stopPropagation() {} });
  cleanup?.();

  const hiddenEl = makeEl("div");
  plugin.settings.journalTopSortControls = false;
  renderJournalSortControls(hiddenEl, plugin, {
    sourcePath: file.path,
    getSectionInfo: () => ({ lineStart: 6, lineEnd: 6, text: fullText }),
  });
  assert.equal(hiddenEl.querySelector(".ad-journal-sort-controls"), null, "respects journalTopSortControls=false");
});

test("countDoneAiTasks matches planJournal done AI count on bounded and unframed notes", async () => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { countDoneAiTasks } = await loadPluginBundle(
    "export { countDoneAiTasks } from './src/ui/editor/journal-sort-controls.js';",
    {
      extraStubs: {
        "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function stateIcon(){};",
        "src/ui/modals/project-folder-modal.js": "export function openAddProjectFolder(){};",
      },
    },
  );
  const { builtinJournalLayout } = await import("../src/journal/layout.js");
  const layout = builtinJournalLayout("zh-CN");
  const framed = [
    "# 2026-12-24",
    "- DONE 🤖 框外手写 1",
    "- DONE 🤖 框外手写 2",
    "",
    "---",
    "## 正在做",
    "",
    "---",
    "## 还要做",
    "",
    "---",
    "## 已完成",
    "- DONE 🤖 框内完成 1 ^ad-in1",
    "- DONE 🤖 框内完成 2 ^ad-in2",
    "---",
  ].join("\n");
  const expected = planJournal(framed, { layout }).done.filter((e) => e.ai).length;
  assert.equal(expected, 2);
  assert.equal(countDoneAiTasks(framed, { layout }), expected);

  const manualOnly = "- DONE 自己写完的\n- TODO 未完成\n";
  assert.equal(countDoneAiTasks(manualOnly, { layout }), 0);
});

test("archiveCompletedJournal direct mode respects custom doneArchivePath and supports undo", async () => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { archiveCompletedJournal, journalPlan } = await loadPluginBundle(
    "export { archiveCompletedJournal, journalPlan } from './src/journal/actions.js';",
    {
      extraStubs: {
        "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function stateIcon(){};",
        "src/ui/modals/project-folder-modal.js": "export function openAddProjectFolder(){};",
      },
    },
  );
  const initial = [
    "# 2026-12-24",
    "",
    "---",
    "## 正在做",
    "",
    "---",
    "## 还要做",
    "",
    "---",
    "## 已完成",
    "- DONE 🤖 示例归档 ^ad-u1",
    "\t- 🔗 [示例](agent-deck://session/claude/u1)",
    "---",
    "",
  ].join("\n");
  const files = new Map([["日记/2026-12-24.md", initial]]);
  const trashed = [];
  const fileObj = (p) => ({ path: p, basename: p.split("/").pop().replace(/\.md$/, ""), extension: "md" });
  const app = {
    vault: {
      getAbstractFileByPath: (p) => (files.has(p) ? fileObj(p) : null),
      read: async (f) => files.get(f.path) || "",
      modify: async (f, txt) => { files.set(f.path, txt); },
      create: async (p, txt) => { files.set(p, txt); return fileObj(p); },
      createFolder: async () => {},
      trash: async (f) => { trashed.push(f.path); files.delete(f.path); },
    },
    workspace: { getActiveFile: () => fileObj("日记/2026-12-24.md") },
  };
  const plugin = {
    app,
    settings: { doneArchivePath: "Custom/Done.md", archiveOrder: "prepend", autoLogState: {} },
    usage: { meta: new Map() },
    jobs: {},
    readNote: async (p) => files.get(p) || "",
    getJournalPolicy: () => ({ configured: true, mode: "auto" }),
    journalPlan: (f, b, ts) => journalPlan(plugin, f, b, ts),
    autoLog: {
      archived: () => new Set(),
      write: async (f, expected, next) => {
        if (files.get(f.path) !== expected) return false;
        files.set(f.path, next);
        return true;
      },
    },
    journalSync: { todayJournal: () => fileObj("日记/2026-12-24.md") },
    saveSettings: async () => {},
    refreshUI() {},
    notice() {},
  };
  const res = await archiveCompletedJournal(plugin, fileObj("日记/2026-12-24.md"), { direct: true });
  assert.equal(res.target.path, "Custom/Done.md");
  assert.equal(res.moved, 1);
  assert.ok(files.has("Custom/Done.md"));
  assert.ok(!files.get("日记/2026-12-24.md").includes("示例归档"));
  const undone = await res.undo();
  assert.equal(undone, true);
  assert.equal(files.get("日记/2026-12-24.md"), initial);
  assert.deepEqual(trashed, ["Custom/Done.md"]);
});

test("archiveCompletedJournal undo aborts on write failure and preserves unrelated state", async () => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { archiveCompletedJournal, journalPlan } = await loadPluginBundle(
    "export { archiveCompletedJournal, journalPlan } from './src/journal/actions.js';",
    {
      extraStubs: {
        "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function stateIcon(){};",
        "src/ui/modals/project-folder-modal.js": "export function openAddProjectFolder(){};",
      },
    },
  );
  const journalPath = "日记/2026-12-24.md";
  const archivePath = "Custom/Done.md";
  const initial = [
    "# 2026-12-24", "", "---", "## 已完成",
    "- DONE 🤖 示例归档 ^ad-u1", "\t- 🔗 [示例](agent-deck://session/claude/u1)", "---", "",
  ].join("\n");
  const initialArchive = "# 已完成的 AI 任务\n\n## 2026-12-23\n\n- DONE 🤖 昨日任务 ^ad-old\n";
  const files = new Map([[journalPath, initial], [archivePath, initialArchive]]);
  const fileObj = (p) => ({ path: p, basename: p.split("/").pop().replace(/\.md$/, ""), extension: "md" });
  const notices = [];
  let failWritePath = null;
  const plugin = {
    app: {
      vault: {
        getAbstractFileByPath: (p) => (files.has(p) ? fileObj(p) : null),
        read: async (f) => files.get(f.path) || "",
        modify: async (f, txt) => { files.set(f.path, txt); },
        create: async (p, txt) => { files.set(p, txt); return fileObj(p); },
        createFolder: async () => {},
        trash: async () => { throw new Error("should not trash existing archive"); },
      },
      workspace: { getActiveFile: () => fileObj(journalPath) },
    },
    settings: {
      doneArchivePath: archivePath,
      archiveOrder: "prepend",
      autoLogState: {
        "2026-12-24": {
          u1: { blockId: "ad-u1", status: "done" },
          other: { blockId: "ad-other", status: "doing" },
        },
      },
      archiveTaskTurns: { "ad-old": 3 },
    },
    usage: { meta: new Map() },
    jobs: {},
    readNote: async (p) => files.get(p) || "",
    getJournalPolicy: () => ({ configured: true, mode: "auto" }),
    journalPlan: (f, b, ts) => journalPlan(plugin, f, b, ts),
    autoLog: {
      archived: () => new Set(),
      journalPath: (day) => `日记/${day}.md`,
      write: async (f, expected, next) => {
        if (failWritePath === f.path || files.get(f.path) !== expected) return false;
        files.set(f.path, next);
        return true;
      },
    },
    journalSync: { todayJournal: () => fileObj(journalPath) },
    saveSettings: async () => {},
    refreshUI() {},
    notice: (msg) => notices.push(msg),
  };

  // Simulate journal write failure during undo: archive & settings stay intact.
  const res1 = await archiveCompletedJournal(plugin, fileObj(journalPath), { direct: true });
  const afterJournal = files.get(journalPath);
  const afterArchive = files.get(archivePath);
  failWritePath = journalPath;
  assert.equal(await res1.undo(), false);
  assert.equal(files.get(journalPath), afterJournal);
  assert.equal(files.get(archivePath), afterArchive);
  assert.equal(plugin.settings.autoLogState["2026-12-24"].u1.archivedOut, true);
  assert.ok(notices.at(-1)?.includes("日记刚有其他修改"));

  // Simulate archive rollback failure: journal is restored back so tasks are not duplicated.
  failWritePath = archivePath;
  assert.equal(await res1.undo(), false);
  assert.equal(files.get(journalPath), afterJournal);
  assert.equal(files.get(archivePath), afterArchive);
  assert.equal(plugin.settings.autoLogState["2026-12-24"].u1.archivedOut, true);
  assert.ok(notices.at(-1)?.includes("归档文件刚有其他修改"));

  // Concurrent unrelated session state updates survive undo.
  failWritePath = null;
  plugin.settings.autoLogState["2026-12-24"].other.status = "done";
  plugin.settings.autoLogState["2026-12-24"].newcomer = { blockId: "ad-new", status: "doing" };
  plugin.settings.archiveTaskTurns["ad-other"] = 7;
  assert.equal(await res1.undo(), true);
  assert.equal(files.get(journalPath), initial);
  assert.equal(files.get(archivePath), initialArchive);
  assert.equal(plugin.settings.autoLogState["2026-12-24"].u1.archivedOut, undefined);
  assert.equal(plugin.settings.autoLogState["2026-12-24"].other.status, "done");
  assert.equal(plugin.settings.autoLogState["2026-12-24"].newcomer.blockId, "ad-new");
  assert.equal(plugin.settings.archiveTaskTurns["ad-other"], 7);
  assert.equal(plugin.settings.archiveTaskTurns["ad-old"], 3);
  assert.equal(plugin.settings.archiveTaskTurns["ad-u1"], undefined);
});

test("isGripEligibleLine filters code fences and spaced horizontal rules", async () => {
  const { loadPluginBundle } = await import("./helpers/load-plugin.mjs");
  const { isGripEligibleLine } = await loadPluginBundle(
    "export { isGripEligibleLine } from './src/ui/editor/editor.js';",
    {
      extraStubs: {
        "src/ui/icons.js": "export function agentIcon(){};export function setLucide(){};export function stateIcon(){};",
        "src/ui/modals/project-folder-modal.js": "export function openAddProjectFolder(){};",
      },
    },
  );
  assert.equal(isGripEligibleLine("```js"), false);
  assert.equal(isGripEligibleLine("  ~~~md"), false);
  assert.equal(isGripEligibleLine("- - -"), false);
  assert.equal(isGripEligibleLine("* * *"), false);
  assert.equal(isGripEligibleLine("_ _ _"), false);
  assert.equal(isGripEligibleLine("---"), false);
  assert.equal(isGripEligibleLine("- [ ] 正常任务"), true);
  assert.equal(isGripEligibleLine("- 普通列表项"), true);
  assert.equal(isGripEligibleLine("这是一段正文"), true);
});

test("entryOrderData ignores continuation aliases without -> and renderJournal honors keepIds", async () => {
  const { entryOrderData } = await import("../src/journal/ordering.js");
  const contBlock = "- 📎 续聊 [[2026_12_14#^agy-1|同步文件并审计联调交易系统]] · 01:01–02:17 · Antigravity";
  const withoutPrefix = entryOrderData(contBlock, new Set(), { order: "newest", groupByProject: true, cutoffMin: 0 }, "sid1");
  assert.equal(withoutPrefix.project, "");

  const withPrefix = entryOrderData(
    "- 📎 续聊 [[2026_12_14#^agy-2|Alpha -> 同步文件]] · 01:01–02:17 · Antigravity",
    new Set(),
    { order: "newest", groupByProject: true, cutoffMin: 0 },
    "sid2",
  );
  assert.equal(withPrefix.project, "Alpha");

  const withRobotPrefix = entryOrderData(
    "- 📎 续聊 [[2026_12_14#^agy-3|🤖 Alpha -> 同步文件]] · 01:01–02:17 · Antigravity",
    new Set(),
    { order: "newest", groupByProject: true, cutoffMin: 0 },
    "sid3",
  );
  assert.equal(withRobotPrefix.project, "Alpha");

  const doneBlock = [
    "- DONE 🤖 09:00-09:10 **跨天源任务** ^ad-keep01",
    "\t- 💬 第1轮：已保留锚点",
  ].join("\n");
  const rendered = renderJournal(planJournal(doneBlock, { keepIds: new Set(["ad-keep01"]) }));
  assert.ok(rendered.includes("^ad-keep01"), "preserves keepIds on DONE block during re-order");
});

test("登记项目的主目录和关联目录只生成一个日记分组，手写项目链接优先", async () => {
  const { buildJournalOrdering } = await import("../src/journal/ordering.js");
  const { buildVisibleProjectRows } = await import("../src/projects/session-groups.js");
  const primary = path.resolve("/work/primary"), source = path.resolve("/work/secondary");
  const settings = { journalGroupByProject: true, projectFolders: { Alpha: primary, Beta: path.resolve("/work/beta") },
    ui: { sidebarProjects: { journalLinks: [{ source, path: primary, name: "Alpha" }] } } };
  const sessions = [primary, source].map((cwd, i) => ({
    sid: (i + 1) + "1111111-2222-4333-8444-555555555555", cwd, agent: "codex", state: "run", lastAt: Date.now(),
  }));
  const meta = new Map(sessions.map(s => [s.sid, s]));
  const { rows } = buildVisibleProjectRows(sessions, [], { settings });
  assert.equal(rows.find(row => sameFolder(row.folder.cwd, primary)).folder.sessions.length, 2);
  const ordering = buildJournalOrdering({ settings, meta, filePath: "today.md" });
  const render = input => renderJournal(planJournal(input, { ordering }));
  const note = sessions.map((s, i) => `- DOING 🤖 **任务 ${i}** ^ad-task${i}\n  - 🔗 [Codex](codex://threads/${s.sid})`).join("\n");
  const out = render(note);
  assert.deepEqual(out.match(/^### .*ad-journal-project.*$/gm), ["### Alpha <!-- ad-journal-project -->"]);
  assert.equal(render(out), out);
  assert.match(render(note.replace("任务 0", "[[Beta]] -> 任务 0")), /^### Beta .*\n- DOING 🤖 \*\*\[\[Beta\]\]/m);
  assert.deepEqual(sessions.map(s => s.cwd), [primary, source]);
});

test("日记按根目录区分同名项目，保留远端主机身份", async () => {
  const { buildJournalOrdering } = await import("../src/journal/ordering.js");
  const settings = { journalGroupByProject: true };
  const meta = new Map([["one", { cwd: "/work/one/shared" }], ["two", { cwd: "/work/two/shared" }],
    ["remote", { cwd: "/work/one/shared", remoteHost: "server" }]]);
  const ordering = buildJournalOrdering({ settings, meta, filePath: "today.md" });
  const tracked = new Map([...meta.keys()].map(id => ["ad-" + id, new Set([id])]));
  const input = [...meta.keys()].map(id => "- DOING 🤖 **任务** ^ad-" + id).join("\n");
  const out = renderJournal(planJournal(input, { ordering, tracked }));
  assert.match(out, /^### shared \(one\) /m);
  assert.match(out, /^### shared \(two\) /m);
  assert.match(out, /^### server:shared /m);
});

}

// --- merged from journal-organizer.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { planJournal, renderJournal } = await import('../src/journal/organize.js');
const { loadPluginBundle } = await import('./helpers/load-plugin.mjs');

test("journal organizer", async () => {
class Element {
  constructor(options = {}) { this.text = options.text; this.children = []; }
  createEl(tag, options) { const el = new Element(options); el.tag = tag; this.children.push(el); return el; }
  createDiv(options) { return this.createEl('div', options); }
  all() { return [this, ...this.children.flatMap(el => el.all())]; }
}
const notices = [];
class Notice { constructor(fragment) { this.fragment = fragment; notices.push(this); } hide() { this.hidden = true; } }
let day = '2026-11-14';
const { JournalOrganizer, unorganizedRecordKeys } = await loadPluginBundle(
  "export { JournalOrganizer, unorganizedRecordKeys } from './src/journal/organizer.js';",
);
const orgOpts = {
  today: () => day,
  NoticeClass: Notice,
  scheduleTimeout: () => 1,
  createFragment: () => new Element(),
};
const records = n => Array.from({ length: n }, (_, i) => `- DOING Task ${i} ^ad-${i}\n  - ❓ 第1轮：问题\n  - 💬 第1轮：结论`).join('\n') + '\n';
assert.equal(unorganizedRecordKeys(planJournal(records(4))).length, 4);
assert.equal(unorganizedRecordKeys(planJournal(renderJournal(planJournal(records(4))))).length, 0, 'organized records do not count toward the next prompt');
assert.equal(unorganizedRecordKeys(planJournal('- DONE 一\n- DONE 二\n- DONE 三\n- DONE 四\n')).length, 0, 'manual tasks alone never count');
assert.equal(unorganizedRecordKeys(planJournal(records(1) + '  - ❓ 第2轮：问题\n  - 💬 第2轮：结论\n')).length, 1, 'a task and all child records count as one');
const custom = renderJournal(planJournal(records(4), { layout: { order: ['notes', 'active', 'done'], titles: { notes: 'Notes', active: 'Working', done: 'Delivered' } } }));
assert.equal(unorganizedRecordKeys(planJournal(custom)).length, 0, 'custom template sections count as organized');
assert.equal(unorganizedRecordKeys(planJournal('- [[开发日志]]\n\t- TOREVIEW 🤖 A ^ad-a\n\t- PAUSED 🤖 B ^ad-b\n\t- DOING 🤖 C ^ad-c\n\t- DONE 🤖 D ^ad-d\n')).length, 0, 'AI records manually grouped under a non-AI parent do not trigger organize nag');
let current = { path: '日记/2026_11_14.md' }, text = records(3), saves = 0, cleanup;
const writes = [], events = {};
const view = { get file() { return current; }, editor: { cm: { composing: false } } };
const p = {
  settings: { journalOrganizePrompt: { day: '', count: 0, notes: {} } },
  app: { workspace: { on(name, fn) { events[name] = fn; return {}; }, getActiveViewOfType: () => view, getActiveFile: () => current }, vault: { on(name, fn) { events[name] = fn; return {}; } } },
  registerEvent() {},
  register(fn) { cleanup = fn; },
  journalTarget: () => current,
  readNote: async () => text,
  journalPlan: async (_, body) => planJournal(body),
  saveSettings: async () => saves++,
  organizeJournal: async file => writes.push(file.path),
  notice(message) { throw new Error(message); },
};
const organizer = new JournalOrganizer(p, orgOpts);
assert.ok(events['file-open'] && events['editor-change'] && events.modify);
await organizer.check(); assert.equal(notices.length, 0, 'first prompt waits for 4 scattered tasks');
text = records(4); await organizer.check(); assert.equal(notices.length, 1); assert.equal(writes.length, 0, 'detection never modifies the journal');
await notices[0].fragment.all().find(el => el.text === '稍后').onclick(); assert.ok(notices[0].hidden);
text = records(4) + '  - 💬 第2轮：新增回复\n'; await organizer.check(); assert.equal(notices.length, 1, 'new replies in an existing task do not count as new tasks');
text = records(7); await organizer.check(); assert.equal(notices.length, 1, '3 additional tasks are not enough');
text = records(8); await organizer.check(); assert.equal(notices.length, 2, '4 additional tasks trigger the second prompt');
text = records(12); await organizer.check(); assert.equal(notices.length, 2, 'daily limit is 2');
const restarted = new JournalOrganizer(p, orgOpts); await restarted.check(); assert.equal(notices.length, 2, 'limits survive reload');
current = { path: '日记/2026_11_13.md' }; text = records(4); await organizer.check(); assert.equal(notices.length, 2, 'daily limit applies across all journal files');
day = '2026-11-15'; await organizer.check(); assert.equal(notices.length, 3, 'daily prompt allowance resets');
current = { path: '日记/2026_11_14.md' }; text = records(12); await organizer.check(); assert.equal(notices.length, 4, 'pending task counts carry across midnight');
current = { path: '日记/2026_11_16.md' }; text = records(3); day = '2026-11-16'; await organizer.check(); assert.equal(notices.length, 4);
day = '2026-11-17'; await organizer.check(); assert.equal(notices.length, 4, 'midnight does not discard or round up a partial threshold');
text = records(4); p.settings.organizeJournalSuggest = false; await organizer.check(); assert.equal(notices.length, 4, 'prompt can be disabled');
p.settings.organizeJournalSuggest = true; view.editor.cm.composing = true; await organizer.check(); assert.equal(notices.length, 4, 'IME composition is not interrupted'); view.editor.cm.composing = false;
await organizer.check(); assert.equal(notices.length, 5);
const target = current.path; current = { path: '其他笔记.md' };
await notices.at(-1).fragment.all().find(el => el.text === '整理日志').onclick(); assert.deepEqual(writes, [target], 'confirmation organizes the captured journal after a tab switch');
cleanup(); assert.ok(notices.at(-1).hidden); assert.ok(saves >= 5);
console.log('PASS organization nudges: 4 first / 4 new, global daily cap 2, cross-day progress, task identity, organized/custom sections, persistence and explicit confirmation');
});

}

// --- merged from bounded-journal.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { planJournal, renderJournal } = await import('../src/journal/organize.js');
const { builtinJournalLayout, readJournalLayout } = await import('../src/journal/layout.js');

test("bounded journal", async () => {
const options = { layout: builtinJournalLayout('zh') };
const organize = text => renderJournal(planJournal(text, options));
const above = '\n---\ndate: 2026-11-15\n---\n\n个人笔记  \n\n\n- DONE 区外完成 ^ad-outside\n';
const below = '\n\n私人记录  \n- TODO 区外待办\n\n## 已完成\n- DONE 同名标题下也不动 ^ad-outside2\n\n\n';
const body = '---\n## 正在做\n- TODO 待处理 ^ad-todo\n- DOING 正在执行 ^ad-active\n  - 手写子项\n- DONE 已经做完 ^ad-finished\n\n---\n## 还要做\n- TODO 手写待办\n- DOING 手写执行中\n\n---\n## 已完成\n- DONE 原有完成\n\n---';
const first = organize(above + body + below);
assert.deepEqual(readJournalLayout(first).layout.order, ['active', 'todo', 'done']);
assert.ok(first.startsWith(above), 'leading whitespace and outside AI records stay byte for byte');
assert.ok(first.endsWith(below), 'trailing whitespace and same-name headings outside stay byte for byte');
const parsed = readJournalLayout(first);
assert.ok(parsed.sections.active.text.includes('正在执行') && !parsed.sections.active.text.includes('手写执行中'), 'only AI entries move between sections');
assert.ok(parsed.sections.todo.text.includes('待处理') && parsed.sections.todo.text.includes('手写待办') && parsed.sections.todo.text.includes('手写执行中'), 'manual entries stay in their own section untouched');
assert.ok(!parsed.sections.active.text.includes('待处理'));
assert.ok(parsed.sections.done.text.includes('已经做完') && parsed.sections.done.text.includes('原有完成'));
assert.equal((first.slice(above.length, -below.length).match(/^---$/gm) || []).length, 4);
assert.ok(first.includes('<!-- agent-deck:layout:start -->\n\n---') && !first.includes('<!-- agent-deck:layout:start -->\n---'), 'opening marker is separated from --- so Markdown does not parse it as a Setext heading');
assert.equal(organize(first), first, 'repeated organization is a no-op');
assert.ok(first.includes('  - 手写子项'), 'whole task blocks remain intact');

for (const text of ['', '- DONE 未划分的任务 ^ad-keep\n\n个人笔记\n', '---\nk: v\n---\n\n## 进行中\n- DOING 没有结束边界 ^ad-keep\n', '```md\n' + body + '\n```\n']) {
  const result = organize(text);
  assert.ok(result.startsWith(text), 'no bounded region: existing text remains untouched');
  const region = readJournalLayout(result);
  assert.ok(Object.values(region.sections).every(section => !section.text.trim()), 'only empty sections are created');
  assert.equal(organize(result), result);
}
const legacy = above + '---\n## 已完成\n- DONE 旧完成 ^ad-old\n\n---\n## 进行中\n### TODO\n- TODO 旧待办 ^ad-pending\n\n---' + below;
const migrated = organize(legacy);
assert.ok(migrated.startsWith(above) && migrated.endsWith(below), 'legacy bounded sections migrate without touching outside notes');
assert.ok(readJournalLayout(migrated).sections.todo.text.includes('旧待办'));
assert.equal(organize(migrated), migrated);
const crlf = (above + body + below).replace(/\n/g, '\r\n');
const out = organize(crlf);
assert.ok(out.startsWith(above.replace(/\n/g, '\r\n')) && out.endsWith(below.replace(/\n/g, '\r\n')));
assert.equal(/[^\r]\n/.test(out), false);
assert.equal(organize(out), out);

// 用户在「正在做」区里新建父项并把多条 AI 记录缩进合并分组后，整理日志不拆散、不降级，也不触发分散提醒
const groupedTree = [
  '- [[Agent Deck开发日志]]',
  '\t- TOREVIEW 🤖 21:07-21:21 agent-deck -> 使用这个写入并派发之后 ^ad-1',
  '\t\t- 💬 第2轮：任务：完成；结论：通过',
  '\t- PAUSED 🤖 17:33-18:57 agent-deck -> 设计项目级工作台 ^ad-2',
  '\t\t- 💬 第16轮：任务：总结；结论：完成',
  '\t- DONE 🤖 06:44-07:11 agent-deck -> 重构样式表源码 ^ad-3',
].join('\n');
const groupedBody = [
  '<!-- agent-deck:layout:start -->',
  '',
  '---',
  '<!-- agent-deck:section:active:heading -->',
  '## 正在做',
  groupedTree,
  '<!-- agent-deck:section:active:end -->',
  '',
  '---',
  '<!-- agent-deck:section:todo:heading -->',
  '## 还要做',
  '<!-- agent-deck:section:todo:end -->',
  '',
  '---',
  '<!-- agent-deck:section:done:heading -->',
  '## 已完成',
  '<!-- agent-deck:section:done:end -->',
  '',
  '---',
  '<!-- agent-deck:layout:end -->',
  '',
].join('\n');
const groupedPlan = planJournal(groupedBody, options);
assert.equal(groupedPlan.count.total, 0, 'grouped records under a manual parent are not extracted');
assert.equal(organize(groupedBody), groupedBody, 'manually grouped AI logs inside bounded section stay byte-for-byte unchanged');
assert.equal(readJournalLayout(organize(groupedBody)).sections.active.text, groupedTree);

console.log('PASS bounded journal: active/todo/done, exact outside preservation, empty initialization, legacy migration, fences, CRLF and idempotence');
});

}

// --- merged from region-frame.test.mjs ---
{
// The AI region is framed by two rules: everything outside them belongs to the
// user and must survive a organize byte for byte — including blank runs that
// look like layout, code samples, and task lines the answer would otherwise
// hoist into the generated bands.

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { planJournal, renderJournal, ensureTopRule } = await import('../src/journal/organize.js');

test("region frame", async () => {
const above = [
  '# 我的随笔',
  '',
  '先写两句。',
  '',
  '',
  '这里留了两行空行。',
  '',
  '- TODO 我自己还没做的事',
  '- DONE 我自己已经做完的事',
  '',
  '```md',
  '- DONE 代码示例 ^ad-code',
  '',
  '',
  '```',
  '',
  '### TODO 我的小标题',
  '小标题下面的话。',
].join('\n');

const below = [
  '## 晚上回顾',
  '',
  '',
  '下面也留了两行空行。',
  '',
  '- TODO 明天要做的',
  '- DONE 今天已经做掉的',
  '',
  '```md',
  '## 已完成',
  '- DONE 示例 ^ad-code2',
  '```',
].join('\n');

const framed = [
  above,
  '',
  '---',
  '## 已完成',
  '- DONE 旧的 ^ad-old',
  '',
  '---',
  '## 进行中',
  '### DOING',
  '- DOING 写周报 ^ad-weekly',
  '',
  '---',
  '',
  below,
  '',
].join('\n');

const once = renderJournal(planJournal(framed));

assert.ok(once.startsWith(above), 'notes above the region stay byte for byte');
assert.ok(once.trimEnd().endsWith(below), 'notes below the region stay byte for byte');
assert.ok(once.includes('先写两句。\n\n\n这里留了两行空行。'), 'blank runs above are not squeezed');
assert.ok(once.includes('## 晚上回顾\n\n\n下面也留了两行空行。'), 'blank runs below are not squeezed');
assert.ok(once.includes('### TODO 我的小标题\n小标题下面的话。'), 'a heading above is not taken for a generated subhead');

// Task lines outside the region are the user's: they stay where they are and
// never join the generated bands.
assert.ok(once.includes(above) && once.includes(below), 'task lines outside the region are untouched');
assert.equal((once.match(/我自己还没做的事/g) || []).length, 1, 'a TODO above is not duplicated into a band');
assert.equal((once.match(/今天已经做掉的/g) || []).length, 1, 'a DONE below stays below');
assert.equal((once.match(/代码示例/g) || []).length, 1, 'a fenced example is not hoisted');

// The bands themselves are still rebuilt inside the frame.
assert.ok(once.includes('## 已完成\n- DONE 旧的'), 'the finished band is regenerated');
assert.ok(once.includes('## 进行中\n### DOING\n- DOING 写周报 ^ad-weekly'), 'the active band is regenerated');

// Three runs in a row change nothing after the first.
const twice = renderJournal(planJournal(once));
const thrice = renderJournal(planJournal(twice));
assert.equal(twice, once, 'second run is a no-op');
assert.equal(thrice, once, 'third run is a no-op');

// A note with a closing rule but no opening one keeps its text too.
const unframed = `${above}\n\n## 已完成\n- DONE 旧的 ^ad-old\n\n## 进行中\n- DOING 写周报 ^ad-weekly\n\n---\n\n${below}\n`;
const migrated = renderJournal(planJournal(unframed));
assert.ok(migrated.includes(above), 'migration keeps the notes above');
assert.ok(migrated.trimEnd().endsWith(below), 'migration keeps the notes below');

// Writers that do not rebuild the layout (auto logging, write-back) call
// ensureTopRule: a missing opening rule is restored, a framed note is left alone.
assert.equal(ensureTopRule(framed), framed, 'a framed note is not touched');
assert.equal(ensureTopRule('## 已完成\n- DONE a\n'), '---\n## 已完成\n- DONE a\n', 'a missing rule is added');
assert.equal(ensureTopRule('只是笔记\n'), '只是笔记\n', 'a note without a band stays as it is');
assert.equal(
  ensureTopRule('---\ndate: 2026-11-14\n---\n\n## 进行中\n- DOING a\n'),
  '---\ndate: 2026-11-14\n---\n\n---\n## 进行中\n- DOING a\n',
  'front matter does not count as the divider',
);
assert.equal(
  ensureTopRule('我的笔记\n## 进行中\n- DOING a\n'),
  '我的笔记\n\n---\n## 进行中\n- DOING a\n',
  'a rule added right after text keeps a blank line',
);
// Running it twice is a no-op.
for (const doc of [framed, '## 已完成\n- DONE a\n', '---\ndate: x\n---\n\n## 进行中\n- DOING a\n']) {
  assert.equal(ensureTopRule(ensureTopRule(doc)), ensureTopRule(doc), 'ensureTopRule is idempotent');
}

console.log('PASS region frame: notes above and below the two rules survive organize untouched');
});

}

// --- merged from journal-layout.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { planJournal, renderJournal, ensureTopRule, hasBoundedJournalFrame } = await import('../src/journal/organize.js');
const { JOURNAL_LAYOUT_DEFAULT, JOURNAL_LAYOUT_INCOMPLETE, isJournalLayoutIncompleteError, journalLayout, readJournalLayout, repairJournalLayout, stripJournalLayout, healJournalLayout } = await import('../src/journal/layout.js');
const J = await import('../src/journal/index.js');

test("journal layout", async () => {
const source = '# 随笔\n\n保留上面的文字\n\n---\n## 已完成\n- DONE 完成任务 ^ad-done\n  - ❓ 第1轮：问题\n  - 💬 第1轮：结论\n\n---\n## 进行中\n### DOING\n- DOING 正在做 ^ad-active\n  - 手写子项\n\n---\n\n## 手写原题\n\n\n- DONE 手写完成\n```md\n## 已完成\n\n\n- DONE 示例 ^ad-code\n```\n';
const orders = [['done','active','notes'],['active','done','notes'],['notes','done','active'],['notes','active','done'],['done','notes','active'],['active','notes','done']];
for (const order of orders) {
  const layout = journalLayout({order,titles:{done:'交付完成',active:'待跟进',notes:'我的笔记'}});
  const first = renderJournal(planJournal(source,{layout}));
  const parsed = readJournalLayout(first);
  assert.deepEqual(parsed.layout,layout);
  const positions=order.map(key=>first.indexOf(`## ${layout.titles[key]}`));
  assert.deepEqual(positions,[...positions].sort((a,b)=>a-b));
  assert.equal(renderJournal(planJournal(first)),first,'repeated custom organization is a no-op');
  assert.equal(ensureTopRule(first),first,'writers do not add a default rule into custom layouts');
  assert.ok(first.includes('## 手写原题\n\n\n- DONE 手写完成'),'manual headings, tasks and spacing stay intact');
  assert.ok(first.includes('```md\n## 已完成\n\n\n- DONE 示例 ^ad-code\n```'),'code fences stay intact');
  assert.equal((first.match(/完成任务/g)||[]).length,1);
  assert.equal((first.match(/正在做/g)||[]).length,1);
  assert.ok(first.startsWith('# 随笔\n\n保留上面的文字'));
  const changed = {order:[...order].reverse(),titles:{done:'完成归档',active:'进行任务',notes:''}};
  const second = renderJournal(planJournal(first,{layout:changed}));
  assert.ok(!second.includes('## 交付完成')&&!second.includes('## 待跟进')&&!second.includes('## 我的笔记'),'old generated titles do not remain after changing templates');
  assert.ok(second.includes('## 手写原题'),'a user heading is not treated as an old template title');
  assert.equal(renderJournal(planJournal(second)),second);
  const fallback=renderJournal(planJournal(second,{layout:null}));
  assert.equal(fallback,source.replace(' ^ad-done',''),'restoring defaults preserves content with completed identifiers removed');
  const skipped=renderJournal(planJournal(first),{skip:new Set([planJournal(first).done.find(entry=>entry.text.includes('完成任务')).text])});
  assert.ok(!skipped.includes('完成任务')&&skipped.includes('正在做')&&skipped.includes('手写完成'),'archiving removes only the selected AI block');
  const crlf=first.replace(/\n/g,'\r\n');
  assert.equal(renderJournal(planJournal(crlf)),crlf,'CRLF custom journals stay CRLF');
}
const layout=structuredClone(JOURNAL_LAYOUT_DEFAULT);
assert.throws(()=>journalLayout({...layout,order:['done','done','notes']}));
assert.throws(()=>journalLayout({...layout,titles:{...layout.titles,done:'first\nsecond'}}));
const custom=renderJournal(planJournal(source,{layout}));
assert.throws(()=>planJournal(custom.replace('<!-- agent-deck:section:done:end -->','')),'broken markers never cause content to be discarded');
assert.throws(()=>planJournal(custom.replace('<!-- agent-deck:section:done:end -->','<!-- agent-deck:section:done:end -->\n意外写在分区外的文字')),'unowned text is not silently discarded');
assert.equal(readJournalLayout('```md\n<!-- agent-deck:layout:start -->\n```'),null,'markers inside a code fence are examples');
const tail='\n\n# 区域外的文字\n\n\n- DONE 自己的事情\n';
assert.ok(renderJournal(planJournal(custom+tail)).endsWith(tail.trim()+'\n'),'content after the custom region is preserved');
const strayBetween=custom.replace('<!-- agent-deck:section:active:heading -->\n','<!-- agent-deck:section:active:heading -->\n- 测试 \n');
const strayParsed=readJournalLayout(strayBetween);
assert.ok(strayParsed.sections.active.text.includes('- 测试 '),'text typed between heading comment and ## heading stays in that section');
assert.ok(readJournalLayout(renderJournal(planJournal(strayBetween))).sections.active.text.includes('- 测试 '),'organizing preserves manual items typed before the section heading in that section');
const trimmedEnd=strayBetween.replace('<!-- agent-deck:layout:end -->','');
assert.ok(readJournalLayout(trimmedEnd).sections.active.text.includes('- 测试 '),'missing layout:end is recovered when all three sections are intact');
assert.ok(renderJournal(planJournal(trimmedEnd)).includes('<!-- agent-deck:layout:end -->'),'organizing restores the missing layout:end marker cleanly');
const trimmedBoth=strayBetween.replace('<!-- agent-deck:layout:start -->','').replace('<!-- agent-deck:layout:end -->','');
const recoveredBoth=renderJournal(planJournal(trimmedBoth));
assert.ok(recoveredBoth.includes('<!-- agent-deck:layout:start -->')&&recoveredBoth.includes('<!-- agent-deck:layout:end -->'),'missing layout:start and layout:end are both recovered');
assert.ok(recoveredBoth.startsWith('# 随笔\n\n保留上面的文字'),'head notes survive outer marker recovery');
const glued=custom
  .replace('<!-- agent-deck:section:active:heading -->\n## 正在做','  <!-- agent-deck:section:active:heading -->## 正在做  ')
  .replace('<!-- agent-deck:section:active:end -->','- 紧贴末尾<!-- agent-deck:section:active:end -->')
  .replace('<!-- agent-deck:layout:end -->','<!-- agent-deck:layout:end -->尾注');
const gluedPlan=planJournal(glued);
const gluedOut=renderJournal(gluedPlan);
assert.ok(readJournalLayout(glued).sections.active.text.includes('- 紧贴末尾'),'text glued before :end stays inside that section');
assert.ok(gluedOut.includes('- 紧贴末尾')&&gluedOut.includes('## 正在做')&&gluedOut.includes('尾注'),'glued heading, inline text and tail text are all separated cleanly');
const lostHeading=renderJournal(planJournal('- DOING 跑着 ^ad-run\n',{layout:JOURNAL_LAYOUT_DEFAULT})).replace('## 正在做\n','');
const healedHeading=renderJournal(planJournal(lostHeading));
assert.ok(healedHeading.includes('## 正在做')&&healedHeading.includes('- DOING 跑着 ^ad-run'),'deleted ## heading inside intact markers heals without losing items');
console.log('PASS journal templates: six orders, custom headings, template switching, defaults, idempotence, archiving, fences, CRLF and malformed marker protection');

const {configuredJournalLayout,builtinJournalLayout}=await import('../src/journal/layout.js');
const {resetLanguage}=await import('../src/i18n.js');
const oldLanguage=process.env.AGENT_DECK_LANG;
try {
  process.env.AGENT_DECK_LANG='en';resetLanguage();
  const english=renderJournal(planJournal(source,{layout:configuredJournalLayout({journalLayoutLanguage:'auto'})}));
  assert.ok(english.includes('## Completed')&&english.includes('## In progress'),'English UI selects English built-in headings');
  assert.ok(!english.includes('\n## 已完成\n- DONE 完成任务'),'English template does not add a Chinese generated heading');
  assert.deepEqual(configuredJournalLayout({journalLayoutLanguage:'zh'}),builtinJournalLayout('zh'),'Chinese preset overrides English UI');
  assert.deepEqual(configuredJournalLayout({journalLayout:{order:['active','notes','done'],titles:{active:'My work',notes:'Notes',done:'Done'}}}).titles,{active:'My work',todo:'To do',done:'Done'});
  process.env.AGENT_DECK_LANG='zh';resetLanguage();
  assert.deepEqual(configuredJournalLayout({journalLayoutLanguage:'auto'}),builtinJournalLayout('zh'),'Chinese UI keeps the existing Chinese layout');
  assert.deepEqual(configuredJournalLayout({journalLayoutLanguage:'en'}),builtinJournalLayout('en'),'English preset overrides Chinese UI');
} finally {if(oldLanguage===undefined)delete process.env.AGENT_DECK_LANG;else process.env.AGENT_DECK_LANG=oldLanguage;resetLanguage();}
console.log('PASS built-in templates: language detection, Chinese/English overrides and custom titles');

// 分区标记被删掉一半：补最少的标记救回来，正文一个字不动；补不齐返回 null。
{
  const layout = structuredClone(JOURNAL_LAYOUT_DEFAULT);
  const good = renderJournal(planJournal(source, { layout }));
  const broken = good.split('\n').filter((line) => !line.startsWith('<!-- agent-deck:layout:start -->')
    && line.trim() !== '<!-- agent-deck:section:active:heading -->').join('\n');
  assert.throws(() => readJournalLayout(broken), /分区标记不完整/);
  const fixed = repairJournalLayout(broken);
  assert.ok(fixed, 'repair returns text');
  assert.doesNotThrow(() => readJournalLayout(fixed));
  assert.equal(fixed.split('\n').length, broken.split('\n').length + 2, 'only the two missing markers are added');
  assert.equal(repairJournalLayout('没有标记的普通笔记'), null, 'a note without markers is not repaired');
  const missingEnd = broken.replace('<!-- agent-deck:section:done:end -->', '');
  const endFixed = repairJournalLayout(missingEnd);
  assert.ok(endFixed, 'a single missing :end is repairable');
  assert.doesNotThrow(() => readJournalLayout(endFixed));
  // 「- ---」这种被写成列表项的规则还原成单独的分割线
  const bullet = broken.replace('## 正在做', '- ---\n## 正在做');
  const fixedBullet = repairJournalLayout(bullet);
  assert.ok(fixedBullet.includes('\n---\n'), fixedBullet);
  assert.doesNotThrow(() => readJournalLayout(fixedBullet));
}

// 补不回来的那种（标记之间夹着正文）：repair 拒绝，strip 交给整理重建。
{
  const layout = structuredClone(JOURNAL_LAYOUT_DEFAULT);
  const good = renderJournal(planJournal(source, { layout }));
  const mangled = good.replace('<!-- agent-deck:section:done:heading -->', '- DONE 夹在分区外的条目\n<!-- agent-deck:section:done:heading -->');
  assert.equal(repairJournalLayout(mangled), null, 'content outside any section is refused, not guessed');
  const stripped = stripJournalLayout(mangled);
  assert.equal(readJournalLayout(stripped), null, 'stripped note goes back to the classic rebuild path');
  assert.ok(stripped.includes('DONE 夹在分区外的条目'), 'strip keeps every content line');
}

// 1) 英文环境下抛出的标记不完整错误带稳定错误码，不依赖中文正则匹配。
{
  const prev = process.env.AGENT_DECK_LANG;
  try {
    process.env.AGENT_DECK_LANG = 'en';
    resetLanguage();
    const enLayout = builtinJournalLayout('en');
    const good = renderJournal(planJournal(source, { layout: enLayout }));
    const broken = good.replace('<!-- agent-deck:section:done:end -->', '');
    let caught = null;
    try { readJournalLayout(broken); } catch (e) { caught = e; }
    assert.ok(caught, 'broken English journal throws');
    assert.equal(caught.code, JOURNAL_LAYOUT_INCOMPLETE);
    assert.ok(isJournalLayoutIncompleteError(caught), 'English error is recognized by code');
    assert.ok(isJournalLayoutIncompleteError(caught.message), 'English error message fallback is recognized');
  } finally {
    if (prev === undefined) delete process.env.AGENT_DECK_LANG; else process.env.AGENT_DECK_LANG = prev;
    resetLanguage();
  }
}

// 2) 内联粘连、重复外框、代码块保护：repair 与 strip 都只动非代码块标记，绝不丢正文。
{
  const layout = structuredClone(JOURNAL_LAYOUT_DEFAULT);
  const good = renderJournal(planJournal(source, { layout }));
  const gluedBroken = good
    .replace('<!-- agent-deck:section:active:end -->', '- 紧贴末尾的笔记<!-- agent-deck:section:active:end -->')
    .replace('<!-- agent-deck:section:todo:heading -->\n', '')
    .replace('<!-- agent-deck:layout:end -->', '<!-- agent-deck:layout:end -->\n<!-- agent-deck:layout:end -->');
  const fixed = repairJournalLayout(gluedBroken, layout);
  assert.ok(fixed, 'glued inline marker + missing section open + duplicate layout:end is repairable');
  const parsed = readJournalLayout(fixed);
  assert.ok(parsed.sections.active.text.includes('- 紧贴末尾的笔记'), 'inline text beside marker stays intact');

  const withFence = `${gluedBroken}\n\`\`\`md\n<!-- agent-deck:section:done:end -->\n\`\`\`\n`;
  const stripped = stripJournalLayout(withFence);
  assert.equal(readJournalLayout(stripped), null, 'strip removes glued markers outside fences');
  assert.ok(stripped.includes('- 紧贴末尾的笔记'), 'strip keeps inline text');
  assert.ok(stripped.includes('```md\n<!-- agent-deck:section:done:end -->\n```'), 'strip leaves fenced example markers untouched');
}

// 3) 整块分区的起止标记都被删掉：保留了 ## 标题时原地找回，整块空分区被删时按顺序补回。
{
  const layout = structuredClone(JOURNAL_LAYOUT_DEFAULT);
  const good = renderJournal(planJournal(source, { layout }))
    .replace('## 还要做\n', '## 还要做\n- 手写待办\n');
  const noTodoMarkers = good
    .replace('<!-- agent-deck:section:todo:heading -->\n', '')
    .replace('<!-- agent-deck:section:todo:end -->\n', '');
  const healedByHeading = repairJournalLayout(noTodoMarkers, layout);
  assert.ok(healedByHeading, 'missing both markers of a section heals via visible heading');
  assert.ok(readJournalLayout(healedByHeading).sections.todo.text.includes('- 手写待办'), 'manual item under visible heading stays in todo');

  const deletedWholeTodo = good.replace(/\n---\n<!-- agent-deck:section:todo:heading -->[\s\S]*?<!-- agent-deck:section:todo:end -->/, '');
  const healedEmpty = repairJournalLayout(deletedWholeTodo, layout);
  assert.ok(healedEmpty, 'deleting an entire section heals by reinserting the missing empty section');
  const reparsed = readJournalLayout(healedEmpty);
  assert.deepEqual(reparsed.layout.order, ['active', 'todo', 'done']);
  assert.ok(reparsed.sections.active.text.includes('正在做') && reparsed.sections.done.text.includes('完成任务'));
}

// 4) 标记烂掉但可见 ## 标题 + --- 框架完好时，剥离残余标记后可由标题边界无损接管。
{
  const layout = structuredClone(JOURNAL_LAYOUT_DEFAULT);
  const good = renderJournal(planJournal(source, { layout }))
    .replace('## 还要做\n', '## 还要做\n- 保留在还要做的手写项\n');
  // 模拟用户删得只剩一个孤立且串行的 marker，但 --- 与三个 ## 标题都在
  const shattered = stripJournalLayout(good).replace('## 已完成', '<!-- agent-deck:section:done:end -->## 已完成');
  assert.equal(repairJournalLayout(shattered, layout), null, 'single stray marker cannot be minimally repaired');
  const stripped = stripJournalLayout(shattered);
  assert.equal(hasBoundedJournalFrame(stripped, layout), true, 'visible --- + ## headings still form a bounded frame');
  const rebuilt = renderJournal(planJournal(stripped, { layout }));
  const parsed = readJournalLayout(rebuilt);
  assert.ok(parsed.sections.todo.text.includes('- 保留在还要做的手写项'), 'heading-based fallback preserves per-section manual notes');
  assert.ok(parsed.sections.active.text.includes('正在做') && parsed.sections.done.text.includes('完成任务'));
  assert.equal(hasBoundedJournalFrame('# 普通随笔\n\n- 只有一句话\n', layout), false, 'plain notes without section headings do not trigger bounded frame fallback');
}
// 5) 实时预览隐藏 :end 注释时，在空分区下回车把正文打到 section:<key>:end 之后、---/下一分区之前，无损吸纳回当前分区。
{
  const layout = structuredClone(JOURNAL_LAYOUT_DEFAULT);
  const good = renderJournal(planJournal(source, { layout }));
  const spilled = good.replace(
    '<!-- agent-deck:section:todo:end -->',
    '<!-- agent-deck:section:todo:end -->\n- TODO 用户在空白分区下手写的待办\n\t- 补充细节',
  );
  assert.throws(() => readJournalLayout(spilled), /分区标记不完整/);
  const repaired = repairJournalLayout(spilled, layout);
  assert.ok(repaired, 'spilled manual text right after :end before --- is absorbed back cleanly');
  const parsed = readJournalLayout(repaired);
  assert.ok(parsed.sections.todo.text.includes('- TODO 用户在空白分区下手写的待办'));
  assert.ok(parsed.sections.todo.text.includes('\t- 补充细节'));
  // 已有 test case：隔着 --- 在分区之间的 stray text 仍拒绝猜归属
  const mangled = good.replace('<!-- agent-deck:section:done:heading -->', '- DONE 夹在分区外的条目\n<!-- agent-deck:section:done:heading -->');
  assert.equal(repairJournalLayout(mangled, layout), null, 'ambiguous text separated by --- still returns null');

  // healJournalLayout 统一分支：可修复返回 repair，框架完好返回 strip-bounded，否则 null
  assert.equal(healJournalLayout(spilled, layout)?.kind, 'repair');
  const shattered = stripJournalLayout(good).replace('## 已完成', '<!-- agent-deck:section:done:end -->## 已完成');
  assert.equal(healJournalLayout(shattered, layout, { canStripFallback: hasBoundedJournalFrame })?.kind, 'strip-bounded');
  assert.equal(healJournalLayout(mangled, layout), null);
  assert.equal(healJournalLayout('<!-- agent-deck:section:done:end -->\n- 普通随笔\n', layout, { canStripFallback: hasBoundedJournalFrame }), null);

  // mergeTasks 共用顶层 blockSpan
  const merged = J.mergeTasks(
    '- DOING 🤖 自动任务 ^ad-auto1\n  - 🔗 [Claude](claude://x)\n- TODO 手写任务\n  - 子笔记',
    0,
    2,
  );
  assert.ok(!merged.error && merged.text.includes('手写任务') && merged.text.includes('子笔记') && merged.text.includes('🔗 [Claude]'), merged);
}
console.log('PASS marker recovery: English error code, inline glued markers, deleted sections, and heading-frame fallback');
});

}
