import test from "node:test";
import path from "node:path";
import assert from 'node:assert/strict';
import { planJournal, renderJournal, DONE_HEADING, ACTIVE_HEADING, orderMorningSleep } from '../src/organize-journal.js';
import { taskLineAt } from '../src/journal.js';
import { sameFolder } from '../src/platform.js';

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
  const { buildJournalOrdering } = await import("../src/journal-ordering.js");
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

test("entryOrderData ignores continuation aliases without -> and renderJournal honors keepIds", async () => {
  const { entryOrderData } = await import("../src/journal-ordering.js");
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

  const doneBlock = [
    "- DONE 🤖 09:00-09:10 **跨天源任务** ^ad-keep01",
    "\t- 💬 第1轮：已保留锚点",
  ].join("\n");
  const rendered = renderJournal(planJournal(doneBlock, { keepIds: new Set(["ad-keep01"]) }));
  assert.ok(rendered.includes("^ad-keep01"), "preserves keepIds on DONE block during re-order");
});

test("登记项目的主目录和关联目录只生成一个日记分组，手写项目链接优先", async () => {
  const { buildJournalOrdering } = await import("../src/journal-ordering.js");
  const { buildVisibleProjectRows } = await import("../src/session-groups.js");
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
  const { buildJournalOrdering } = await import("../src/journal-ordering.js");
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
