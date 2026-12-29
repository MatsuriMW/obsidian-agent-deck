// Consolidated test suite: journal-archive.test.mjs
import "./helpers/register-obsidian-stub.mjs";

// --- merged from journal-archive.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { archivePath, archiveDate, mergeArchive, archiveCompletedTo } = await import('../src/journal/archive.js');
const { planJournal } = await import('../src/journal/organize.js');

test("journal archive", async () => {
// --- path rules -------------------------------------------------------------
assert.equal(archivePath('Custom/done.md'), 'Custom/done.md');
for (const value of ['../x.md', '/tmp/x.md', 'x.txt', 'a//x.md', '']) assert.throws(() => archivePath(value));
assert.equal(archiveDate({ basename: '2026_11_13' }), '2026-11-13');
assert.equal(archiveDate({ basename: '2026-11-13' }), '2026-11-13');
assert.equal(archiveDate({ basename: '随便一个名字' }), '随便一个名字');

// --- merge: order, dedupe, conflict, turn sorting ----------------------------
const block = '- DONE 成果 ^ad-finished\n  - 💬 详细记录';
const first = mergeArchive('', { date: '2026-11-13', blocks: [block], prepend: true });
assert.ok(first.startsWith('# 已完成的 AI 任务\n'), 'a new archive gets a title');
assert.ok(first.includes('## 2026-11-13'));
assert.ok(first.includes('- DONE 成果\n  - 💬 详细记录'));
assert.ok(!first.includes('^ad-'));

const next = '- DONE 次日 ^ad-next';
const prepended = mergeArchive(first, { date: '2026-11-14', blocks: [next], prepend: true });
assert.ok(prepended.indexOf('2026-11-14') < prepended.indexOf('2026-11-13'), 'prepend puts the newer date on top');
const appended = mergeArchive(first, { date: '2026-11-14', blocks: [next], prepend: false });
assert.ok(appended.indexOf('2026-11-14') > appended.indexOf('2026-11-13'), 'append puts it at the end');
// An existing date keeps its place either way.
assert.equal(mergeArchive(prepended, { date: '2026-11-13', blocks: [block], prepend: true }), prepended);

assert.equal(mergeArchive(first, { date: '2026-11-13', blocks: [block] }), first, 'same block is not duplicated');
assert.throws(() => mergeArchive(first, { date: '2026-11-13', blocks: [block + '改动'] }), /内容不同/);

const turns = new Map([['ad-low', 1], ['ad-high', 20]]);
const sorted = mergeArchive(
  mergeArchive('', { date: '2026-11-13', blocks: ['- DONE 少轮 ^ad-low'], turns }),
  { date: '2026-11-13', blocks: ['- DONE 多轮 ^ad-high'], turns },
);
assert.ok(sorted.indexOf('多轮') < sorted.indexOf('少轮'));

// --- archive flow against a fake vault --------------------------------------
const SOURCE = [
  '- DONE 09:00 手写完成',
  '- DONE 🤖 AI 完成 ^ad-fin',
  '  - 💬 成果',
  '- TODO 手写待办',
].join('\n');

function fixture() {
  const file = { path: '日记/2026_11_13.md', basename: '2026_11_13' };
  const files = new Map([[file.path, { ...file, text: SOURCE }]]);
  const p = {
    settings: { doneArchivePath: 'Custom/done.md', archiveOrder: 'prepend' },
    app: {
      vault: {
        getAbstractFileByPath: (path) => files.get(path),
        createFolder: async (path) => files.set(path, { path }),
        create: async (path, text) => { const created = { path, text }; files.set(path, created); return created; },
      },
    },
    readNote: async (path) => files.get(path).text,
    autoLog: { write: async (f, before, after) => { if (files.get(f.path).text !== before) return false; files.get(f.path).text = after; return true; } },
    saveSettings: async () => {},
  };
  return { p, file, files };
}

{
  const f = fixture();
  const plan = planJournal(f.files.get(f.file.path).text);
  assert.equal(plan.done.filter((e) => e.ai).length, 1, 'only the AI block is archivable');
  const { target, moved } = await archiveCompletedTo(f.p, f.file, f.files.get(f.file.path).text, plan, { path: 'Custom/done.md' });
  assert.equal(moved, 1);
  assert.ok(f.files.get('Custom/done.md').text.includes('- DONE 🤖 AI 完成'));
  assert.ok(f.files.get('Custom/done.md').text.startsWith('# 已完成的 AI 任务'), 'first run writes the title');
  const journal = f.files.get(f.file.path).text;
  assert.ok(!journal.includes('AI 完成'), 'archived block left the journal');
  assert.ok(journal.includes('- DONE 09:00 手写完成'), 'hand-written DONE stays');
  assert.ok(journal.includes('- TODO 手写待办'), 'open tasks stay');
  assert.equal(f.p.settings.doneArchivePath, 'Custom/done.md');
  assert.equal(target.path, 'Custom/done.md');
  // Nothing left to archive on a second run.
  const again = planJournal(journal);
  await assert.rejects(() => archiveCompletedTo(f.p, f.file, journal, again, { path: 'Custom/done.md' }), /没有可归档/);
}

{
  // The journal changed under us: the archive copy is kept, the source is not lost.
  const f = fixture();
  const base = f.files.get(f.file.path).text;
  const plan = planJournal(base);
  f.files.get(f.file.path).text = `${base}\n- 后来的编辑\n`;
  await assert.rejects(() => archiveCompletedTo(f.p, f.file, base, plan, { path: 'Custom/done.md' }), /原日记保留/);
  assert.ok(f.files.get('Custom/done.md').text.includes('AI 完成'));
  assert.ok(f.files.get(f.file.path).text.includes('AI 完成'), 'source keeps the block');
  // Retrying with the new base never duplicates the archived block.
  const fresh = f.files.get(f.file.path).text;
  await archiveCompletedTo(f.p, f.file, fresh, planJournal(fresh), { path: 'Custom/done.md' });
  assert.equal((f.files.get('Custom/done.md').text.match(/AI 完成/g) || []).length, 1);
}

{
  const f = fixture();
  f.p.settings.doneArchivePath = f.file.path;
  const plan = planJournal(f.files.get(f.file.path).text);
  await assert.rejects(() => archiveCompletedTo(f.p, f.file, f.files.get(f.file.path).text, plan, { path: f.file.path }), /不能与当前日记相同/);
}

{
  // Nothing is written when the target cannot be created.
  const f = fixture();
  f.p.app.vault.create = async () => { throw new Error('disk failure'); };
  const plan = planJournal(f.files.get(f.file.path).text);
  await assert.rejects(() => archiveCompletedTo(f.p, f.file, f.files.get(f.file.path).text, plan, { path: 'Custom/done.md' }), /disk failure/);
  assert.equal(f.files.get(f.file.path).text, SOURCE);
}

{
  // A dated heading inside a code sample is content: the new section goes
  // around the fence, never into it.
  const fenced = ['# 已完成的 AI 任务', '', '```md', '## 2026-01-01', '- DONE 示例', '```', '', '## 2026-01-01', '', '- DONE 旧任务'].join('\n');
  const out = mergeArchive(fenced, { date: '2026-11-14', blocks: ['- DONE 新任务'], prepend: true });
  assert.ok(out.includes('```md\n## 2026-01-01\n- DONE 示例\n```'), 'sample stays intact');
  assert.ok(out.indexOf('## 2026-11-14') > out.indexOf('```\n'), 'new section is outside the fence');
}

{
  // The user's own H2 closes the dated section: their text stays in place and
  // is never sorted with the task blocks.
  const own = ['# 已完成的 AI 任务', '', '## 2026-01-01', '', '- DONE 旧任务', '', '## 我的笔记', '这是我自己写的说明'].join('\n');
  const out = mergeArchive(own, { date: '2026-01-01', blocks: ['- DONE 新任务'], prepend: true });
  assert.ok(out.includes('## 我的笔记\n这是我自己写的说明'), 'user section survives whole');
  assert.ok(out.indexOf('- DONE 新任务') < out.indexOf('## 我的笔记'), 'blocks stay inside the dated section');
}

{
  // CRLF archives keep their line endings.
  const crlf = '# 已完成的 AI 任务\r\n\r\n## 2026-01-01\r\n\r\n- DONE 旧任务\r\n';
  const out = mergeArchive(crlf, { date: '2026-01-01', blocks: ['- DONE 新任务'], prepend: true });
  assert.equal(/[^\r]\n/.test(out), false, 'no bare LF is introduced');
}

console.log('PASS archive: path rules, prepend/append, dated sections, dedupe, conflict, source preservation and single-copy retries');
});

test("归档不改变其他日期的同名任务，同块号也不能跨文件推断", async () => {
  const source = '- DONE 🤖 **核对** ^ad-fin\n  - 💬 成果';
  const file = { path: '日记/2026_12_06.md', basename: '2026_12_06', text: source };
  const first = { key: '**核对**', blockId: 'ad-fin', status: 'done' };
  const other = { ...first, status: 'doing', blockId: 'ad-other' };
  const reused = { ...other, blockId: 'ad-fin' };
  const state = { '2026_12_06': { a: first, d: { ...other } }, '2026_12_07': { a: { ...other }, b: other, c: reused } };
  const untouched = structuredClone(state['2026_12_07']);
  const p = { settings: { autoLogState: state }, app: { vault: {
    getAbstractFileByPath: () => null, create: async (path, text) => ({ path, text }),
  } }, autoLog: { journalPath: day => `日记/${day}.md`, write: async (f, before, after) => { f.text = after; return true; } } };
  await archiveCompletedTo(p, file, source, planJournal(source), { path: 'done.md' });
  assert.equal(first.archivedOut, true);
  assert.equal(state["2026_12_06"].d.status, "doing");
  assert.deepEqual(state['2026_12_07'], untouched);
});

test("归档同日手写说明与代码保持原样，追加重试幂等", () => {
  const manual = ['手写说明  ', '', '```md', '- DONE 样例 ^ad-sample', '', '', '', '保留空行', '```', '', '结束'].join('\r\n');
  const options = { date: '2026-12-06', blocks: ['- DONE 任务 ^ad-new'], turns: new Map([['ad-new', 3]]) };
  const out = mergeArchive('# 归档\r\n\r\n## 2026-12-06\r\n\r\n' + manual + '\r\n', options);
  assert.ok(out.includes(manual), out);
  assert.equal(mergeArchive(out, options), out);
});

}

// --- merged from done-flip.test.mjs ---
{
// ⌘⇧D flips one task line to its finished form. The command itself needs a
// live editor, so the pure part lives in journal.js and is checked here.

const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { flipToDone, kwLine, rewriteTaskLineStatus, splitTask } = await import('../src/journal/index.js');
const { planJournal } = await import('../src/journal/organize.js');

test("done flip", async () => {
// Indentation and bullet survive: the old command ran the whole line through a
// "collapse double spaces" pass, which turned "    - " into " - ".
assert.equal(flipToDone('    - TODO x'), '    - DONE x');
assert.equal(flipToDone('\t- TODO x'), '\t- DONE x');
assert.equal(flipToDone('1. TODO x'), '1. DONE x');

// A checkbox task keeps its checkbox and is marked done, without a second
// keyword: "- [x] x", not "- DONE [x] x".
assert.equal(flipToDone('- [ ] TODO x'), '- [x] x');
assert.equal(flipToDone('- [ ] 没有关键词'), '- [x] 没有关键词');

// Timestamps and the body stay where they were.
assert.equal(flipToDone('- DOING 09:00 x'), '- DONE 09:00 x');
assert.equal(flipToDone('- [ ] DOING 09:00 x'), '- [x] 09:00 x');
assert.equal(flipToDone('- DOING 🤖 09:00-09:45 自动记录 ^ad-123456'), '- DONE 🤖 09:00-09:45 自动记录 ^ad-123456');
assert.equal(flipToDone('- DOING 09:00 🤖 旧自动记录 ^ad-123456'), '- DONE 🤖 09:00-09:00 旧自动记录 ^ad-123456');

// Double spaces inside the body are content, not layout.
assert.equal(flipToDone('- TODO a  b'), '- DONE a  b');

// Anything already finished, and anything that is not a task, is left alone.
for (const line of ['- DONE x', '- [x] x', '- CANCELED x', '- FAILED x', '正文', '', '- [x] DONE 完成', '- done x', '- canceled x']) {
  assert.equal(flipToDone(line), null, line);
}

// Lowercase block-start keywords flip cleanly and normalize in kwLine/splitTask,
// while Title Case and prefix-colliding words remain untouched body text.
assert.equal(flipToDone('- todo x'), '- DONE x');
assert.equal(flipToDone('- doing 09:00 x'), '- DONE 09:00 x');
assert.equal(flipToDone('- [ ] todo x'), '- [x] x');
assert.equal(flipToDone('- nowhere to go'), '- DONE nowhere to go');
assert.equal(flipToDone('- Now check logs'), '- DONE Now check logs');

assert.deepEqual(kwLine('- todo 写文档'), { kw: 'TODO', body: '写文档', blockId: '' });
assert.deepEqual(kwLine('- doing 修 bug ^ad-123'), { kw: 'DOING', body: '修 bug', blockId: 'ad-123' });
assert.deepEqual(kwLine('- done 已完成'), { kw: 'DONE', body: '已完成', blockId: '' });
assert.deepEqual(kwLine('- Now we ship'), { kw: '', body: 'Now we ship', blockId: '' });
assert.deepEqual(kwLine('- nowhere to go'), { kw: '', body: 'nowhere to go', blockId: '' });
assert.deepEqual(kwLine('- todolist 事项'), { kw: '', body: 'todolist 事项', blockId: '' });

assert.equal(splitTask('- todo x')?.kw, 'TODO');
assert.equal(splitTask('- doing 09:00 x')?.kw, 'DOING');
assert.equal(splitTask('- Now check logs')?.kw, null);
assert.equal(splitTask('- nowhere to go')?.kw, null);
assert.equal(splitTask('- todolist 事项')?.kw, null);

const statuses = new Map([
  ['i', { type: 'IN_PROGRESS', nextStatusSymbol: 'v' }],
  ['n', { type: 'NON_TASK', nextStatusSymbol: 'n' }],
  ['v', { type: 'DONE' }],
]);
const tasksLine = '  - [i]  TODO 资料 [[链接]] 📅 2026-12-10 🔁 every week ^abcdef';
assert.equal(splitTask(tasksLine)?.cb, 'i');
assert.equal(splitTask(tasksLine)?.title, 'TODO 资料 [[链接]] 📅 2026-12-10 🔁 every week');
assert.equal(kwLine(tasksLine, statuses)?.kw, 'DOING');
assert.equal(kwLine('- [n] 备忘', statuses)?.kw, '');
assert.equal(kwLine('- [v] 资料', statuses)?.kw, 'DONE');
assert.equal(kwLine('- [I] 资料', statuses)?.kw, '');
assert.equal(kwLine('- [i](网址)', statuses)?.body, '[i](网址)');
assert.equal(flipToDone(tasksLine, statuses), tasksLine.replace('[i]', '[v]'));
assert.equal(flipToDone('- [n] 备忘', statuses), '- [x] 备忘');
assert.equal(flipToDone('- [v] 资料', statuses), null);
assert.equal(flipToDone('- [i] TODO 资料'), '- [x] TODO 资料');
assert.equal(flipToDone('- [x] TODO 资料'), null);
assert.equal(rewriteTaskLineStatus(tasksLine, 'DONE', { taskStatuses: statuses }), tasksLine.replace('[i]', '[v]'));
assert.equal(rewriteTaskLineStatus(tasksLine, 'DOING'), null);
const doNotArchive = planJournal('- [i] 资料 ^ad-tasks', { tracked: new Map([['ad-tasks', ['session']]]), archived: new Set(['session']), taskStatuses: statuses });
assert.equal(doNotArchive.active[0]?.text, '- [i] 资料 ^ad-tasks');
assert.equal(doNotArchive.done.length, 0);
assert.equal(planJournal('- [v] 资料 ^ad-tasks', { taskStatuses: statuses }).done[0]?.text, '- [v] 资料 ^ad-tasks');
assert.equal(planJournal('- [n] 备忘 ^ad-note', { taskStatuses: statuses }).rest, '- [n] 备忘 ^ad-note');

console.log('PASS done flip: indentation, checkbox, timestamp and body survive, finished lines are untouched');
});

}

// --- merged from bind.test.mjs ---
{
// node test/bind.test.mjs —— 拖拽绑定、^xxxxx 块追踪、多轮合并与步骤追踪测试
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const J = await import('../src/journal/index.js');
const { cleanUserPrompt, applyTaskTool, AgentUsage } = await import('../src/tracking/readers.js');

test("bindInto, ^ad-* block tracking, multi-round merging, and step tracking", async () => {
let fail = 0;
const check = (name, ok, out) => { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) { fail++; console.log(out); } };
const sid = "11111111-2222-3333-4444-555555555555";
const S = (o = {}) => ({ sid, agent: "claude", title: "卡片搬迁", state: "run", since: "20:10", ...o });

for (const symbol of ["i", "n"]) {
  const task = `- [${symbol}] 写周报 📅 2026-12-10 ^abcdef`;
  for (const direct of [false, true]) {
    const result = J.bindInto(`${task}\n`, 0, S(), { direct });
    check(`Tasks [${symbol}] preserved on ${direct ? "direct" : "child"} bind`,
      result.kind === (direct ? "bind" : "child") && result.text.split("\n")[0] === task && result.text.includes(sid), result.text);
  }
}

{ // 有序列表里的条目（按住 ⌥ 直接绑定）：原文保留，加 DOING 和 🔗 子块（默认不在母块写对话时间段）
  const t = "- 今天\n\t1. 做完卡片搬迁的功能\n\t2. 别的\n";
  const r = J.bindInto(t, 1, S(), { direct: true });
  check("bind ordered item (direct)", r.text === "- 今天\n\t1. DOING 做完卡片搬迁的功能\n\t\t- 🔗 [Claude：卡片搬迁](claude://resume?session=" + sid + ")\n\t2. 别的\n", r.text);
}
{ // TODO 换成会话状态（direct）；已有子项跟着它的缩进
  const t = "- TODO 写周报\n    - 已有子项\n";
  const r = J.bindInto(t, 0, S({ state: "wait" }), { direct: true });
  check("TODO → TOREVIEW, child indent (direct)", r.text.startsWith("- TOREVIEW 写周报\n    - 🔗 "), r.text);
}
{ // direct bind on manual line preserves its title and keeps session time out of parent line in default child mode
  const r = J.bindInto("- TODO 写  周报\n", 0, S({ until: "20:25", segs: [[1210, 1225]] }), { direct: true });
  check("binding preserves the task title and writes clock child", r.text.startsWith("- DOING 写  周报\n") && r.text.includes("\t- ⏱ 20:10–20:25"), r.text);
  // legacy inline mode (showTimeRange: true) restores HH:MM-HH:MM on direct-bound task line
  const rLegacy = J.bindInto("- TODO 写  周报\n", 0, S({ until: "20:25", segs: [[1210, 1225]] }), { direct: true, rules: { showTimeRange: true } });
  check("legacy inline mode writes HH:MM-HH:MM on direct-bound task line", rLegacy.text.startsWith("- DOING 20:10-20:25 写  周报\n") && !rLegacy.text.includes("\t- ⏱"), rLegacy.text);
}
{ // 用户定的 PAUSED 不动
  const r = J.bindInto("- PAUSED 08:00 另一件\n", 0, S(), { direct: true });
  check("PAUSED untouched (direct)", r.text.startsWith("- PAUSED 08:00 另一件\n\t- 🔗"), r.text);
}
{ // 默认拖拽到日注：挂为非侵入子块，母块原文零改动，支持多会话与重复校验（showTimeRange 默认关）
  const sid2 = "22222222-3333-4444-5555-666666666666";
  const t = "- TODO [#A] 重构鉴权模块 1h\n\t- 已有笔记\n";
  const r1 = J.bindInto(t, 0, S({ until: "20:25", ensureBlockId: true }));
  const L1 = r1.text.split("\n");
  check("default drop attaches as child without modifying parent",
    r1.kind === "child" &&
    r1.parentLine === 0 &&
    L1[0] === "- TODO [#A] 重构鉴权模块 1h" &&
    L1[1] === "\t- 已有笔记" &&
    /^\t- DOING 🤖 卡片搬迁 \^claude-/.test(L1[2]) &&
    L1[3] === `\t\t- 🔗 [Claude：卡片搬迁](claude://resume?session=${sid})`,
    r1.text
  );
  // 同一日注下可继续挂第二个不同会话；同一会话重复拖入被拒绝
  check("duplicate same session under parent refused", !!J.bindInto(r1.text, 0, S()).error);
  const r2 = J.bindInto(r1.text, 0, { sid: sid2, agent: "codex", title: "补全单测", state: "wait", since: "20:30", until: "20:45" });
  check("second session attaches as sibling child under same parent",
    r2.kind === "child" &&
    r2.text.split("\n")[0] === "- TODO [#A] 重构鉴权模块 1h" &&
    r2.text.includes(sid) && r2.text.includes(sid2),
    r2.text
  );
  // 拖到固定事件或普通列表项同样零侵入挂子块
  const evt = J.bindInto("- 14:00-15:00 团队周会\n", 0, S({ until: "14:20" }));
  check("drop on fixed event attaches as child", evt.kind === "child" && evt.text.split("\n")[0] === "- 14:00-15:00 团队周会", evt.text);
  // showTimeRange: false 时写入 - ⏱ 子行且不在子块标题写入时段
  const noRange = J.bindInto("- TODO 写周报\n", 0, S({ segs: [[1210, 1225]], tok: 3200 }), { rules: { showTimeRange: false } });
  check("default child bind honors showTimeRange=false and writes ⏱",
    noRange.kind === "child" &&
    noRange.text.split("\n")[0] === "- TODO 写周报" &&
    noRange.text.includes("\t- DOING 🤖 卡片搬迁") &&
    !noRange.text.includes("**卡片搬迁**") &&
    !noRange.text.includes("20:10-20:10") &&
    noRange.text.includes("\t\t- ⏱ 20:10–20:25 · 共 15m · 3k tok · Claude"),
    noRange.text
  );
}
{ // 默认挂子块时：若该会话已有顶格 🤖 自动记录（含轮次、⏱、手写子备注），整块无损迁移降级到目标日注下
  const bid = J.makeBlockId(sid, "codex", "auth");
  const t = [
    `- DOING 🤖 19:00-19:30 **排查 JWT 刷新竞态** ^${bid}`,
    `\t- 第1轮：**任务**：排查刷新；**结论**：定位到竞态。 <!-- ad-turn:${sid}:1 -->`,
    `\t- 用户手写补充`,
    `\t\t- 二级手写缩进`,
    `\t- ⏱ 19:00–19:30 · 共 30m · Codex`,
    "- TODO [#A] 重构鉴权模块 1h",
  ].join("\n") + "\n";
  const r = J.bindInto(t, 5, S({ agent: "codex", title: "排查 JWT 刷新竞态", state: "wait", since: "19:00", until: "19:30", blockId: bid }));
  check("migrates existing auto block intact under target parent",
    r.kind === "child" &&
    r.blockId === bid &&
    r.text.startsWith("- TODO [#A] 重构鉴权模块 1h\n\t- TOREVIEW 🤖 排查 JWT 刷新竞态 ^" + bid) &&
    r.text.includes("\t\t- 第1轮：**任务**：排查刷新；**结论**：定位到竞态。") &&
    r.text.includes("\t\t- 用户手写补充\n\t\t\t- 二级手写缩进") &&
    r.text.includes("\t\t- ⏱ 19:00–19:30 · 共 30m · Codex") &&
    r.text.includes("\t\t- 🔗 [Codex：排查 JWT 刷新竞态]") &&
    r.text.split("\n").filter((l) => l.includes(bid)).length === 1,
    r.text
  );
}
{ // nestTask：笔记内把一条任务整块挂到另一条下，不改双方原文与 ^blockId
  const t = "- TODO 备选方案 ^ad-src\n\t- 调研笔记\n- TODO [#A] 主线项目\n\t- 已有项\n";
  const r = J.nestTask(t, 0, 2);
  check("nestTask moves block under target preserving text",
    !r.error &&
    r.text === "- TODO [#A] 主线项目\n\t- 已有项\n\t- TODO 备选方案 ^ad-src\n\t\t- 调研笔记\n",
    r.text
  );
  check("nestTask refuses nesting parent into child", !!J.nestTask(r.text, 0, 2).error);
  check("nestTask refuses nesting already direct child", !!J.nestTask(r.text, 2, 0).error);
}
{ // 空行：新建一项，接着上面的有序编号
  const t = "1. 第一件\n2. 第二件\n\n";
  const r = J.bindInto(t, 2, S());
  check("blank → new numbered item", r.text.split("\n")[2] === "3. DOING 🤖 **卡片搬迁**" && /^\t- 🔗/.test(r.text.split("\n")[3]), r.text);
}
{ // 空的列表项：就地写上
  const r = J.bindInto("- \n", 0, S({ state: "wait" }));
  check("empty item filled", r.text.startsWith("- TOREVIEW 🤖 **卡片搬迁**\n\t- 🔗"), r.text);
}
{ // 一对一（⌥ 直接绑定）：别处的 🔗 摘掉，自动记日记替它写的 🤖 项收掉
  const t = `- DOING 19:00 🤖 卡片搬迁\n\t- ⏱ 19:00–19:30 · 共 30m\n\t- 🔗 [Claude：卡片搬迁](claude://resume?session=${sid})\n- 做完卡片搬迁的功能\n`;
  const r = J.bindInto(t, 3, S({ dropKey: "🤖 卡片搬迁" }), { direct: true });
  check("moves binding, drops auto line (direct)", r.text === `- DOING 做完卡片搬迁的功能\n\t- 🔗 [Claude：卡片搬迁](claude://resume?session=${sid})\n`, r.text);
}
{ // 已经绑着别的会话（direct）：不动；默认拖到记号行归属到母块 child
  const t = "- 一件事\n\t- 🔗 [Claude：x](claude://resume?session=99999999-2222-3333-4444-555555555555)\n";
  check("refuse second binding (direct)", !!J.bindInto(t, 0, S(), { direct: true }).error);
  const dk = J.dropKind(t.split("\n"), 1);
  check("drop on marker line attaches to owner", dk.line === 0 && dk.kind === "child", dk);
}
{ // Codex / WorkBuddy 链接认得出来
  const c = J.linkLine("\t", "codex", "x", "01a15933-7242-7a31-b036-38dca1dd898a");
  const w = J.linkLine("\t", "workbuddy", "y", "cda39538-78ec-46a5-a3ac-27d0acca1254");
  check("codex link parses", J.parseLink(c).agent === "codex" && J.parseLink(c).sid === "01a15933-7242-7a31-b036-38dca1dd898a", c);
  check("workbuddy link parses", J.parseLink(w).agent === "workbuddy", w);
  const d = J.linkLine("\t", "dsh", "z", "session-060721ce-1e59-41c4-ab73-181751881562");
  check("dsh link parses", J.parseLink(d) && J.parseLink(d).agent === "dsh" && J.parseLink(d).sid.startsWith("session-"), d);
}
{ // 段落下面新建；标题上不放
  const r = J.bindInto("一段话\n", 0, S());
  check("paragraph → item below", r.text.startsWith("一段话\n- DOING 🤖 **卡片搬迁**\n"), r.text);
  check("heading refused", !!J.bindInto("## 标题\n", 0, S()).error);
}
{ // 时段分钟数从日记分界（8 点）起算：写成钟点要加回来
  J.setDayOffset(8 * 60);
  check("clock adds day cutoff", J.clock(0) === "08:00" && J.clock(17 * 60 + 5) === "01:05", J.clock(0) + " " + J.clock(17 * 60 + 5));
  J.setDayOffset(0);
}
{ // 空行下面是一段文字：新项插在空行前，空行留着
  const r = J.bindInto("1. 第一件\n\n一段话\n", 1, S());
  const L = r.text.split("\n");
  check("blank before paragraph kept", L[1] === "2. DOING 🤖 **卡片搬迁**" && L[3] === "" && L[4] === "一段话", r.text);
}
{ // ⌘ 拖：不绑这一项，在它（连同子项）下面新建一项
  const t = "- 做完卡片搬迁的功能\n\t- 子项\n- 别的\n";
  const r = J.bindInto(t, 0, S(), { below: true });
  const L = r.text.split("\n");
  check("cmd-drop inserts after the block", L[0] === "- 做完卡片搬迁的功能" && L[1] === "\t- 子项" && L[2] === "- DOING 🤖 **卡片搬迁**" && /^\t- 🔗/.test(L[3]) && L[4] === "- 别的", r.text);
  const o = J.bindInto("1. 第一件\n2. 第二件\n", 0, S({ state: "wait" }), { below: true });
  check("cmd-drop numbers on", o.text.split("\n")[1] === "2. TOREVIEW 🤖 **卡片搬迁**", o.text);
}
{ // Antigravity 链接认得出来
  const a = J.linkLine("\t", "antigravity", "更新插件", "6b1017c0-f422-4366-bad2-1e29f1bbc7be");
  check("antigravity link parses", J.parseLink(a) && J.parseLink(a).agent === "antigravity" && J.parseLink(a).sid === "6b1017c0-f422-4366-bad2-1e29f1bbc7be", a);
}
{ // ^xxxxx 块 ID 追踪：哪怕改了任务文字，也能靠 ^ad-xxxxxx 找回同一个条目
  const id = J.makeBlockId(sid);
  const t = `- DOING 10:00 用户改名后的任务描述 ^${id}\n\t- 笔记子项\n`;
  const found = J.findTask(t, "原来的名字", id, sid);
  check("findTask by ^xxxxx blockId after rename", found && found.line === 0 && found.blockId === id, found);
}
{ // 一句话结论提取：去掉代码块和标题，抽出简洁的一句话
  const md = "## 修复报告\n```js\nconst x = 1;\n```\n- 排查了日志路径\n\n已完成 Agent Deck 与螺旋日程的 ^xxxxx 块级多轮追踪和合并支持。";
  const one = J.oneSentenceConclusion(md, 80);
  check("oneSentenceConclusion extracts final sentence", one === "已完成 Agent Deck 与螺旋日程的 ^xxxxx 块级多轮追踪和合并支持。", one);
}
{ // 同一个会话多轮对话（追问 ❓ + 每轮一句话结论 💬 + 待办 📋 + 用户拍板 TODO 🤖）都跟在同一个 ^xxxxx 条目下
  const t0 = "- DOING 14:00 升级 Agent Deck 插件\n";
  const r1 = J.syncSessionEntry(t0, {
    sid,
    key: "升级 Agent Deck 插件",
    detail: "detailed",
    said: "第一轮完成了基础日志解析。",
    rounds: [
      { n: 1, ask: "帮我升级 Agent Deck 插件", said: "第一轮完成了基础日志解析。" },
      { n: 2, ask: "加上 Claude TaskCreate 和对话轮数追踪", said: "已支持 Claude TaskCreate 与其他 Agent 轮数追踪。" },
    ],
    todos: ["确认是否启用混合模式润色"],
    taskTodo: { done: 2, total: 3, cur: "编写单元测试" },
    ensureId: true,
  });
  check("syncSessionEntry assigns ^xxxxx and keeps all turns under one entry",
    r1.blockId === J.makeBlockId(sid) &&
    r1.text.includes("^" + J.makeBlockId(sid)) &&
    r1.text.includes("\t- 📋 第2轮：步骤 2/3 · 编写单元测试") &&
    r1.text.includes("\t- 第1轮：第一轮完成了基础日志解析。") &&
    r1.text.includes("\t- ❓ 第2轮：加上 Claude TaskCreate 和对话轮数追踪") &&
    r1.text.includes("\t- 第2轮：已支持 Claude TaskCreate 与其他 Agent 轮数追踪。") &&
    r1.text.includes("\t- TODO 🤖 确认是否启用混合模式润色") &&
    r1.text.split("\n").filter((l) => /^- /.test(l)).length === 1,
    r1.text
  );
}
{ // 条目合并/混合（J.mergeTasks）：把 🤖 自动记的条目合并到人写的条目下，保留人类标题与 ^xxxxx，搬运 💬/❓/🔗 子项并删掉重复项
  const t = [
    "- TODO 整理马自立库插件",
    "- DOING 15:20 🤖 更新 agent-deck 插件 ^ad-111111",
    "\t- 🔗 [Claude：更新插件](claude://resume?session=" + sid + ")",
    "\t- 💬 第1轮：已完成多轮追踪。",
    "\t- ❓ 第2轮：加上合并功能",
  ].join("\n") + "\n";
  const m = J.mergeTasks(t, 1, 0);
  check("mergeTasks merges auto task into human task",
    !m.error &&
    m.blockId === "ad-111111" &&
    m.text.startsWith("- DOING 整理马自立库插件 ^ad-111111\n") &&
    m.text.includes("\t- 🔗 [Claude：更新插件]") &&
    m.text.includes("\t- 💬 第1轮：已完成多轮追踪。") &&
    m.text.includes("\t- ❓ 第2轮：加上合并功能") &&
    !m.text.includes("🤖 更新 agent-deck 插件"),
    m.text
  );
}
{ // Claude TaskCreate / TaskUpdate 追踪 & WorkBuddy / Antigravity 清洗与轮数统计
  const fc = {};
  applyTaskTool(fc, "TaskCreate", { subject: "支持 ^xxxxx 追踪", activeForm: "正在支持 ^xxxxx 追踪" }, "c1");
  applyTaskTool(fc, "TaskCreate", { subject: "支持 Antigravity", activeForm: "正在支持 Antigravity" }, "c2");
  applyTaskTool(fc, "TaskCreate", { subject: "支持 ^xxxxx 追踪", activeForm: "正在支持 ^xxxxx 追踪" }, "c1"); // duplicate callId ignored
  const td1 = applyTaskTool(fc, "TaskUpdate", { taskId: "1", status: "completed" });
  const td2 = applyTaskTool(fc, "TaskUpdate", { taskId: "2", status: "in_progress" });
  check("Claude TaskCreate/TaskUpdate tracks done/total/cur", td2.done === 1 && td2.total === 2 && td2.cur === "正在支持 Antigravity", td2);

  const wbRaw = '<system-reminder data-role="user-context">cwd: /tmp</system-reminder>\n<user_query>\n帮我优化 WorkBuddy 标题提取\n</user_query>';
  check("cleanUserPrompt extracts WorkBuddy <user_query>", cleanUserPrompt(wbRaw) === "帮我优化 WorkBuddy 标题提取", cleanUserPrompt(wbRaw));

  const agRaw = "<USER_REQUEST>\n帮我支持 Antigravity 会话追踪\n</USER_REQUEST>";
  check("cleanUserPrompt extracts Antigravity <USER_REQUEST>", cleanUserPrompt(agRaw) === "帮我支持 Antigravity 会话追踪", cleanUserPrompt(agRaw));
}

{ // Existing records survive detail changes, including manual notes and nested records.
  const input = "- DOING 整理插件 ^ad-detail\n\t- 手写说明\n\t- 💬 旧结论\n\t- ❓ 第2轮：旧追问\n\t- 💬 第2轮：旧结论\n\t- 📋 步骤 1/2\n\t- TODO 用户子任务\n\t\t- 💬 子任务的手写记录\n";
  const rounds=[{n:1,ask:"原问题",said:"原回答"},{n:2,ask:"第二轮问题",said:"第二轮回答"}];
  for(const detail of ["brief","standard","detailed"]){
    check(`${detail} leaves saved rounds byte-for-byte`,JSON.stringify(J.syncSessionEntry(input,{blockId:"ad-detail",rounds,detail,granularity:"round"}).text.split("\n").sort())===JSON.stringify(input.split("\n").sort()));
  }
  check("missing source rounds do not erase historical prompts",JSON.stringify(J.syncSessionEntry(input,{blockId:"ad-detail"}).text.split("\n").sort())===JSON.stringify(input.split("\n").sort()));
}

{ // 间歇式日记（母块自带时间戳）绑定后不被覆盖时间段；螺旋日程番茄钟 ⏱ 与 Agent Deck ⏱ 和平共存
  const spiralNote = [
    "- TODO **10:30** 调研方案",
    "\t- ⏱ 10:00–10:25 · 共 25m",
  ].join("\n") + "\n";
  const b = J.bindInto(spiralNote, 0, S({ state: "wait", segs: [[640, 655]], until: "10:55" }), { direct: true });
  check("intermittent journal timestamp preserved on direct bind while agent clock appends",
    b.text.includes("- TOREVIEW **10:30** 调研方案\n") &&
    b.text.includes("\t- ⏱ 10:00–10:25 · 共 25m\n") &&
    b.text.includes("\t- ⏱ 10:40–10:55 · 共 15m · Claude <!-- ad-clock:"),
    b.text
  );
  const lines = b.text.split("\n");
  check("upsertClockLine updates Agent Deck clock while keeping Spiral pomodoro clock",
    J.upsertClockLine(lines, 0, [[640, 660]], "Claude", 0) &&
    lines.includes("\t- ⏱ 10:00–10:25 · 共 25m") &&
    lines.some((l) => l.includes("\t- ⏱ 10:40–11:00 · 共 20m · Claude <!-- ad-clock:")),
    lines.join("\n")
  );
  // 与螺旋日程统一：clockLine 对重叠时段先走 unionSegs 去重，不重复计总用时；tsToActiveSegs 按 AI_IDLE=5 切段
  const overlapLine = J.clockLine("\t", [[600, 620], [610, 630]], "Claude", 0, true);
  check("clockLine unions overlapping segments for true net duration", overlapLine.includes("10:00–10:30 · 共 30m"), overlapLine);
  const segs5 = J.tsToActiveSegs([600, 603, 608, 620], 5);
  check("tsToActiveSegs matches AI_IDLE=5 segmentation", JSON.stringify(segs5) === JSON.stringify([[600, 608], [620, 621]]), segs5);
}

assert.equal(fail, 0, `${fail} bind check(s) failed`);
});

}

// --- merged from block-ids.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { adBlockIdRanges, layoutMarkerRanges, redirectHiddenTailTransaction } = await import('../src/journal/ai-records.js');
const { renderJournalLayout, builtinJournalLayout } = await import('../src/journal/layout.js');

test("block ids", async () => {
const text = '- DOING 任务 ^ad-01a1d0\n\t- 手写备注\n- PAUSED 第二件 ^ad-26d277\n- 保留其他插件 ^nw-123456\n```md\n- 文档示例 ^ad-example\n```\n';
const ranges = adBlockIdRanges(text);
assert.deepEqual(ranges.map(({from,to})=>text.slice(from,to)),[' ^ad-01a1d0',' ^ad-26d277']);
assert.equal(text.includes('^ad-01a1d0'),true);
assert.equal(adBlockIdRanges('段落文字 ^ad-abcdef').length,1);
assert.equal(adBlockIdRanges('文字中 ^ad-abcdef 还有正文').length,0);
assert.equal(adBlockIdRanges('- 普通标题').length,0);
console.log('PASS hide real Agent Deck block IDs without changing source, other IDs or code examples');
const uuid = '5031567a-cc11-4b71-a9ec-8a290ee39dc9';
assert.equal(adBlockIdRanges(`- TODO 任务 ^${uuid}`).length,1);
assert.equal(adBlockIdRanges('- DELEGATED 开头大俗，结尾大雅 ^ee0d256c-68d2-41f7-ad35-6e04c56a844b#').length,1);
assert.equal(adBlockIdRanges('- TODO 任务 ^custom',new Set(['custom'])).length,1);
assert.equal(adBlockIdRanges('- TODO 任务 ^custom').length,0);
assert.equal(adBlockIdRanges(`- 示例 \`^${uuid}\``).length,0);
assert.equal(adBlockIdRanges(`~~~md\n- 示例 ^${uuid}\n~~~`).length,0);

assert.equal(adBlockIdRanges(`  - 🔗 [DeepSeek Harness：任务](dsh://open) \`${uuid}\``).length,1);
assert.equal(adBlockIdRanges(`- 手写代码 \`${uuid}\``).length,0);

const lineWithId = '- DELEGATED 开头大俗，结尾大雅 ^ee0d256c-68d2-41f7-ad35-6e04c56a844b';
const visibleEnd = lineWithId.indexOf(' ^ee0d256c');
assert.deepEqual(redirectHiddenTailTransaction(lineWithId, new Set(), {
  change: { from: lineWithId.length, to: lineWithId.length, insert: '#' },
}), {
  change: { from: visibleEnd, to: visibleEnd, insert: '#' },
  head: visibleEnd + 1,
});
assert.deepEqual(redirectHiddenTailTransaction(lineWithId, new Set(), {
  change: { from: visibleEnd, to: visibleEnd, insert: '\n- ' },
}), {
  change: { from: lineWithId.length, to: lineWithId.length, insert: '\n- ' },
  head: lineWithId.length + 3,
});
assert.deepEqual(redirectHiddenTailTransaction(lineWithId, new Set(), {
  prevHead: 0,
  nextHead: lineWithId.length,
  selectionEmpty: true,
}), { head: visibleEnd });

const stripRanges = (src, list) => {
  let out = '', pos = 0;
  for (const r of list) { out += src.slice(pos, r.from); pos = r.to; }
  return out + src.slice(pos);
};
const rendered = renderJournalLayout({
  head: '个人笔记\n\n',
  active: '- DOING 跑着',
  todo: '',
  done: '- DONE 完成',
  tail: '\n\n私人记录\n',
}, builtinJournalLayout('zh'));
const visible = stripRanges(rendered, layoutMarkerRanges(rendered));
assert.equal(visible, '个人笔记\n\n---\n## 正在做\n- DOING 跑着\n\n---\n## 还要做\n\n---\n## 已完成\n- DONE 完成\n\n---\n\n私人记录\n');
const fencedLayout = '```md\n<!-- agent-deck:layout:start -->\n<!-- agent-deck:section:active:heading -->\n```\n';
assert.deepEqual(layoutMarkerRanges(fencedLayout), [], 'fenced layout marker examples stay visible');
});

test("journal project headings keep their Markdown marker hidden and protected in the editor", () => {
  const title = "### 示例项目";
  const marker = " <!-- ad-journal-project -->";
  const line = title + marker;
  const code = `\n\n\`\`\`md\n${line}\n\`\`\`\n`;
  const note = line + code + `\n- 手写说明${marker}`;
  assert.deepEqual(adBlockIdRanges(note), [{ from: title.length, to: line.length }]);
  assert.deepEqual(redirectHiddenTailTransaction(line, new Set(), {
    change: { from: line.length, to: line.length, insert: " A" },
  }), { change: { from: title.length, to: title.length, insert: " A" }, head: title.length + 2 });
});

}

// --- merged from brief-record.test.mjs ---
{
const { default: test } = await import('node:test');
const { default: assert } = await import('node:assert/strict');
const { syncSessionEntry } = await import('../src/journal/index.js');

test("brief record", async () => {
const base = '- DOING 修复缓存 ^ad-brief';
const args = { blockId: 'ad-brief', sid: 'brief-session', detail: 'brief', granularity: 'round', rounds: [{n:1,ask:'修复缓存；保留旧数据',said:'已修复缓存；旧数据保留；发布待验证'}] };
const note = syncSessionEntry(base,args).text;
assert.equal(note.split('\n').length,2,'one paragraph per round');
assert.ok(note.includes('第1轮：**任务**：修复缓存；保留旧数据；**结论**：已修复缓存；旧数据保留；发布待验证'));
assert.ok(!note.includes('💬'),'round records no longer include chat emoji');
assert.ok(!note.includes('❓'),'task and result share the same record');
assert.equal(syncSessionEntry(note,args).text,note,'no rewrite of a saved brief record');
const keywords = syncSessionEntry(base,{...args,rounds:[{n:1,ask:'长任务说明',taskSummary:'缓存、兼容',said:'长结果说明',summary:'修复；验证通过；待发布'}]}).text;
assert.ok(keywords.includes('第1轮：**任务**：缓存、兼容；**结论**：修复；验证通过；待发布'),'model keywords and result status stay intact');
const fallback = syncSessionEntry(base,{...args,rounds:[{n:1,said:'完成'}]}).text;
assert.ok(fallback.includes('第1轮：**任务**：修复缓存；**结论**：完成'),'missing prompt uses task title');
const long = syncSessionEntry(base,{...args,rounds:[{n:1,ask:'要求'.repeat(100),said:'结果'.repeat(200)}]}).text;
assert.ok(long.split('\n')[1].length < 220,'local fallback stays concise without a model call');
console.log('PASS brief record: task and result, keyword summaries, title fallback, single paragraph and preservation');

// Run the real polishing flow against a local fake CLI; no service is contacted.
const { register } = await import('node:module');

const { JournalSync } = await import('../src/journal/sync.js');
const { DEFAULTS, deepMerge } = await import('../src/constants.js');
const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
const { writeMockNodeBin } = await import('./helpers/mock-cli.mjs');
const dir = fs.mkdtempSync(path.join(os.tmpdir(),'ad-brief-'));
let timer;
try {
  const bin = writeMockNodeBin(dir,'polish',`process.stdin.resume();process.stdin.on('end',()=>console.log(JSON.stringify({result:JSON.stringify({task:'缓存、兼容',result:'修复；测试通过；待发布'})})));\n`);
  const plugin = {settings:deepMerge(DEFAULTS,{autoLogPath:bin}),usage:{meta:new Map()}};
  const sync = new JournalSync(plugin);
  const polished = new Promise(resolve=>{sync.run=async()=>resolve();});
  const round = {n:1,ask:'请修复缓存，并保证兼容旧数据',said:'已修复缓存并保留旧数据，测试全部通过，尚未发布，需要在发布环境进一步核对缓存命中率。'};
  sync.queueRefineTurn('brief-session',round,round.said);
  await Promise.race([polished,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('polishing timeout')),3000);})]);
  assert.equal(round.taskSummary,'缓存、兼容');
  assert.equal(round.summary,'修复；测试通过；待发布');
  assert.ok(syncSessionEntry(base,{...args,rounds:[round]}).text.includes('第1轮：**任务**：缓存、兼容；**结论**：修复；测试通过；待发布'));
  console.log('PASS brief polishing extracts task and result keywords through the real CLI flow');

  let capturedPrompt = '';
  const longQaResult = '核心判断：当前总结质量偏低主要是因为标准模式下被固定截断到了六十五字以内，同时长回复只截取末尾而丢失了开头给出的核心结论与因果依据，导致关键判断被直接丢弃。';
  const qaBin = writeMockNodeBin(dir, 'polish-qa', `
    let input = '';
    process.stdin.on('data', d => input += d);
    process.stdin.on('end', () => {
      if (input.includes('TRIGGER_ERR')) { console.error('simulated cli error'); process.exit(1); }
      const fs = require('fs');
      fs.writeFileSync(${JSON.stringify(path.join(dir, 'captured-prompt.txt'))}, input);
      console.log(JSON.stringify({ result: JSON.stringify({ kind: 'qa', result: ${JSON.stringify(longQaResult)} }) }));
    });
  `);
  const pluginStd = {
    settings: deepMerge(DEFAULTS, {
      autoLogPath: qaBin,
      autoLogDetail: 'standard',
      conclusionMaxCode: 110,
      conclusionMaxQA: 220,
      summaryPrompt: '先写核心判断再写依据',
    }),
    usage: { meta: new Map() },
  };
  const syncStd = new JournalSync(pluginStd);
  const stdDone = new Promise((resolve) => { syncStd.run = async () => resolve(); });
  const longReply = '开头结论：之所以出现这个问题，是因为旧逻辑把结论截断在了 65 字以内。' + '补充分析段落。'.repeat(120) + '结尾备注：需要核对长回复头尾采样。';
  const stdRound = { n: 1, ask: '为什么结论这么差？', said: longReply };
  syncStd.queueRefineTurn('std-qa-session', stdRound, stdRound.said);
  await Promise.race([stdDone, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('std polishing timeout')), 3000); })]);
  clearTimeout(timer);
  capturedPrompt = fs.readFileSync(path.join(dir, 'captured-prompt.txt'), 'utf8');
  assert.ok(capturedPrompt.includes('不超过 110 字'), 'prompt uses conclusionMaxCode');
  assert.ok(capturedPrompt.includes('不超过 220 字'), 'prompt uses conclusionMaxQA');
  assert.ok(capturedPrompt.includes('补充要求：先写核心判断再写依据'), 'prompt appends summaryPrompt');
  assert.ok(capturedPrompt.includes('开头结论：之所以出现这个问题') && capturedPrompt.includes('结尾备注：需要核对长回复头尾采样'), 'prompt samples both head and tail');
  assert.equal(stdRound.summary, longQaResult, 'standard mode QA conclusion is not truncated at 65 chars');

  const failDone = new Promise((resolve) => { syncStd.run = async () => resolve(); });
  const failRound = { n: 2, ask: '触发错误', said: 'TRIGGER_ERR ' + 'x'.repeat(60) };
  syncStd.queueRefineTurn('std-qa-session', failRound, failRound.said);
  await Promise.race([failDone, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('fail polishing timeout')), 3000); })]);
  assert.ok(syncStd._lastPolishErr.includes('simulated cli error'), `expected recorded polish error, got: ${syncStd._lastPolishErr}`);
  console.log('PASS standard polishing keeps custom QA cap, samples head+tail, and records errors');
} finally { clearTimeout(timer); fs.rmSync(dir,{recursive:true,force:true}); }
});

}

// --- merged from edited-titles.test.mjs ---
{
const { default: assert } = await import('node:assert/strict');
const { test } = await import('node:test');

const J=await import('../src/journal/index.js');const {AutoLog}=await import('../src/journal/autolog.js');const {JournalSync}=await import('../src/journal/sync.js');const {planJournal,renderJournal}=await import('../src/journal/organize.js');
const sid='title-session',id='ad-edited';
const title='10:30 前检查  [[Agent Deck|甲板]]，**保留  两个空格**与完整的用户标题，后续不能重新概括';
const rec={key:'🤖 自动标题',label:'🤖 自动标题',blockId:id,created:true};
test('auto recording preserves the exact edited title through activity, pause and completion',()=>{
 const al=new AutoLog({settings:{}});
 let text=`- DOING 🤖 09:00-09:30 ${title} ^${id}`;
 for(const status of ['doing','paused','done']){
  text=al.autoLine(text,rec,{sid,segs:[[540,600]]},status).text;assert.ok(text.includes(title),text);
 }
});
test('removing the generated title format does not cause auto recording to restore its old title',()=>{
 const al=new AutoLog({settings:{}});const manual='这是我自己写的  标题';
 const output=al.autoLine(`- DOING ${manual} ^${id}`,{...rec},{sid,segs:[[540,600]]},'paused').text;
 assert.ok(output.includes(manual),output);assert.ok(!output.includes('🤖'),output);
});
test('status sync, DONE and organize preserve edited title text',()=>{
 const p={settings:{},usage:{meta:new Map([[sid,{agent:'qoder',state:'wait'}]]),summary:()=>({list:[]}),archived:new Set()}};
 let note=`- DOING 🤖 09:00-09:30 ${title} ^${id}\n`+J.linkLine('  ','qoder','旧标题',sid);
 note=new JournalSync(p).keywords(note);assert.ok(note.includes(title),note);
 note=renderJournal(planJournal(note));assert.ok(note.includes(title),note);
 const line=note.split('\n').find(l=>l.startsWith('- TOREVIEW'));assert.ok(J.flipToDone(line).includes(title));
 p.usage.archived.add(sid);note=new JournalSync(p).keywords(note);assert.ok(note.includes(title),note);
});

}
