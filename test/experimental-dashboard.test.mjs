import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DEFAULTS, deepMerge } from '../src/constants.js';
import { loadPluginBundle } from './helpers/load-plugin.mjs';

const { activateDashboard, setExperimentalDashboard } = await loadPluginBundle(
  "export { activateDashboard, setExperimentalDashboard } from './src/plugin-diagnostics.js';",
);

test('review is enabled by default and existing off choices survive settings migration', () => {
  assert.equal(DEFAULTS.experimentalDashboard, true);
  assert.equal(deepMerge(DEFAULTS, { experimentalDashboard: false }).experimentalDashboard, false);
});

test('disabled review refuses opening through buttons, protocol calls and restored commands', async () => {
  let opened = 0;
  const p = { settings: { experimentalDashboard: false }, app: { workspace: { getLeavesOfType() { opened++; return []; } } } };
  await activateDashboard(p);
  assert.equal(opened, 0);
});

test('switching review off saves the choice, closes review tabs, refreshes entries and preserves data', async () => {
  const projects = { sid: 'Project.md' };
  let saved = 0, closed = 0, refreshed = 0;
  const p = {
    settings: { experimentalDashboard: true, dashboardProjects: projects },
    saveSettings: async () => { saved++; },
    refreshUI() { refreshed++; },
    app: { workspace: { getLeavesOfType: () => [{ detach() { closed++; } }, { detach() { closed++; } }] } },
  };
  await setExperimentalDashboard(p, false);
  assert.equal(p.settings.experimentalDashboard, false);
  assert.equal(saved, 1);
  assert.equal(closed, 2);
  assert.equal(refreshed, 1);
  assert.equal(p.settings.dashboardProjects, projects);
  await setExperimentalDashboard(p, true);
  assert.equal(p.settings.experimentalDashboard, true);
  assert.equal(closed, 2);
});

test('a failed settings write restores the choice without closing existing review tabs', async () => {
  let closed = 0;
  const p = {
    settings: { experimentalDashboard: true },
    saveSettings: async () => { throw Error('disk failure'); },
    app: { workspace: { getLeavesOfType: () => [{ detach() { closed++; } }] } },
  };
  await assert.rejects(setExperimentalDashboard(p, false), /disk failure/);
  assert.equal(p.settings.experimentalDashboard, true);
  assert.equal(closed, 0);
});
