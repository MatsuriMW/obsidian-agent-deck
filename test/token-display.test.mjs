import assert from 'node:assert/strict';
import { test } from 'node:test';
import * as J from '../src/journal.js';
import { dayKeyToday } from '../src/constants.js';
import { buildLineProgressInfo } from '../src/external-state.js';
import { loadPluginBundle } from './helpers/load-plugin.mjs';

const { nautilusOwnsLine, lineMap } = await loadPluginBundle(
  "export { nautilusOwnsLine, lineMap } from './src/note-sessions.js';",
);
const sid = '11111111-2222-4333-8444-555555555555';

test('editor keeps its token display when the progress provider cannot represent the bound session', () => {
  const n = { settings: { lineProgress: true, showAi: true }, lineStatus: () => null };
  const p = { settings: {}, app: { plugins: { plugins: { 'nautilus-spiral': n } } } };
  const raw = '- DOING 🤖 测试 ^agy-journal-cleanup-0123456789';
  const s = { sid, agent: 'codex', tokens: 1234 };
  assert.equal(nautilusOwnsLine(p, raw, s), false);
  n.lineStatus = () => ({ sid: 'other-session', tok: 1234 });
  assert.equal(nautilusOwnsLine(p, raw, s), false);
  n.lineStatus = () => ({ sid, tok: 0 });
  assert.equal(nautilusOwnsLine(p, raw, s), false);
  assert.equal(nautilusOwnsLine(p, raw, s, false), true, 'background progress yields to the same session even without token data');
  n.lineStatus = () => ({ sid, tok: 1234 });
  assert.equal(nautilusOwnsLine(p, raw, s), true);
});

test('inactive session metadata retains token counts on both linked and automatic task lines', () => {
  const settings = {};
  settings.autoLogState = { [dayKeyToday(settings)]: { [sid]: { blockId: 'agy-journal-cleanup-0123456789' } } };
  const p = {
    settings,
    jobs: {},
    _lineMaps: {},
    usage: { meta: new Map([[sid, { sid, agent: 'codex', state: 'quiet', out: 100, fresh: 200, cached: 1000 }]]), liveSessions: () => [] },
  };
  const auto = { toString: () => '- DOING 🤖 测试 ^agy-journal-cleanup-0123456789' };
  assert.equal(lineMap(p, 'auto.md', auto).sessionByParent.get(0).tokens, 300);
  const linked = { toString: () => '- DOING 🤖 测试\n' + J.linkLine('  ', 'codex', '测试', sid) };
  assert.equal(lineMap(p, 'linked.md', linked).sessionByParent.get(0).tokens, 300);
});

test('an automatic record keeps its conversation link across journal dates and cache rebuilds', () => {
  const settings = { autoLogState: { '2020_01_01': { [sid]: { blockId: 'ad-historic', agent: 'codex' } } } };
  const meta = new Map([[sid, { sid, agent: 'codex', state: 'wait', turns: 4, tokens: 310000 }]]);
  const p = { settings, jobs: {}, _lineMaps: {}, usage: { meta, liveSessions: () => [] } };
  const doc = { toString: () => '- TOREVIEW 🤖 旧日记录 ^ad-historic' };
  const read = () => lineMap(p, 'old.md', doc).sessionByParent.get(0);
  assert.equal(read()?.tokens, 310000);
  meta.clear();
  assert.equal(read()?.sid, sid);
  assert.equal(read()?.agent, 'codex');
  assert.equal(read()?.tokens, 0);
  assert.equal(buildLineProgressInfo(p, doc.toString(), [doc.toString()], 0, read())?.sid, sid, 'the fallback still renders a clickable progress row');
});
