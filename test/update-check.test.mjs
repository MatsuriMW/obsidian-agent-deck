import test from "node:test";
import assert from "node:assert/strict";

import {
  normalizeVersion,
  compareVersions,
  isNewerVersion,
  shouldAutoCheckUpdate,
  shouldPromptUpdate,
  getAvailableUpdate,
  checkLatestRelease,
  UPDATE_CHECK_INTERVAL_MS,
  UPDATE_CHECK_POLL_MS,
} from "../src/update-check.js";
import { majorMinorOf, shouldOpenShowcaseForVersion } from "../src/welcome-demo.js";

test("version normalization and comparison", () => {
  assert.equal(normalizeVersion("v1.13.14"), "1.13.14");
  assert.equal(normalizeVersion("1.13.14-beta.1"), "1.13.14");
  assert.equal(compareVersions("1.13.14", "1.13.13"), 1);
  assert.equal(compareVersions("1.14.0", "1.13.99"), 1);
  assert.equal(compareVersions("v1.13.13", "1.13.13"), 0);
  assert.equal(compareVersions("1.13.12", "1.13.13"), -1);
  assert.equal(isNewerVersion("v1.13.14", "1.13.13"), true);
  assert.equal(isNewerVersion("1.13.13", "1.13.13"), false);
});

test("auto-check throttle and skipped-version suppression", () => {
  const now = 1_700_000_000_000;
  assert.equal(shouldAutoCheckUpdate({ updateCheck: false, updateCheckLastAt: 0 }, now), false);
  assert.equal(shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: 0 }, now), true);
  assert.equal(shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: now - 1000 }, now), false);
  assert.equal(shouldAutoCheckUpdate({ updateCheck: true, updateCheckLastAt: now - UPDATE_CHECK_INTERVAL_MS }, now), true);

  assert.equal(shouldPromptUpdate("1.13.14", "1.13.13", { updateSkippedVersion: "1.13.14" }), false);
  assert.equal(shouldPromptUpdate("1.13.14", "1.13.13", { updateSkippedVersion: "1.13.14" }, { manual: true }), true);
  assert.equal(shouldPromptUpdate("1.13.15", "1.13.13", { updateSkippedVersion: "1.13.14" }), true);
  assert.equal(shouldPromptUpdate("1.13.13", "1.13.13", {}), false);

  assert.equal(UPDATE_CHECK_POLL_MS, 60 * 60 * 1000);
  assert.equal(getAvailableUpdate("1.13.43", { updateLatestVersion: "" }), null);
  assert.equal(getAvailableUpdate("1.13.43", { updateLatestVersion: "1.13.43" }), null);
  assert.deepEqual(
    getAvailableUpdate("1.13.43", { updateLatestVersion: "v1.13.44" }),
    {
      currentVersion: "1.13.43",
      latestVersion: "1.13.44",
      url: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/latest",
      skipped: false,
    },
  );
  assert.equal(
    getAvailableUpdate("1.13.43", { updateLatestVersion: "1.13.44", updateSkippedVersion: "1.13.44" }),
    null,
  );
  assert.deepEqual(
    getAvailableUpdate("1.13.43", {
      updateLatestVersion: "1.13.44",
      updateLatestUrl: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44",
      updateSkippedVersion: "1.13.44",
    }, { includeSkipped: true }),
    {
      currentVersion: "1.13.43",
      latestVersion: "1.13.44",
      url: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44",
      skipped: true,
    },
  );
  assert.equal(
    getAvailableUpdate("1.13.43", { updateLatestVersion: "1.13.45", updateSkippedVersion: "1.13.44" })?.latestVersion,
    "1.13.45",
  );
});

test("checkLatestRelease parses GitHub release payload cleanly", async () => {
  const res = await checkLatestRelease({
    currentVersion: "1.13.13",
    fetchJson: async () => ({
      tag_name: "v1.13.14",
      html_url: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/v1.13.14",
      body: "Added custom ACP agents and update check.",
      published_at: "2026-11-22T12:00:00Z",
    }),
  });
  assert.equal(res.latestVersion, "1.13.14");
  assert.equal(res.currentVersion, "1.13.13");
  assert.equal(res.hasUpdate, true);
  assert.equal(res.url, "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/v1.13.14");
});

test("showcase auto-opens once on major/minor upgrade, pre-1.13.29 -> 1.13.29 upgrade, and stays quiet on subsequent patch bumps", () => {
  assert.equal(majorMinorOf("1.13.29"), "1.13");
  assert.equal(majorMinorOf("v2.0.0-beta.1"), "2.0");
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", ""), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", "1.10.0"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", "1.13.13"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", "1.13.28"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.30", "1.12.9"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.30", "1.13.28"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.30", "1.13.29"), false);
  assert.equal(shouldOpenShowcaseForVersion("1.14.0", "1.13.29"), true);
  assert.equal(shouldOpenShowcaseForVersion("2.0.0", "1.13.29"), true);
  assert.equal(shouldOpenShowcaseForVersion("1.13.29", "1.13.29"), false);
});

test("checkForUpdates throttles failed auto-checks and awaits in-flight checks for manual callers", async () => {
  const { loadPluginBundle, DEFAULT_OBSIDIAN_STUB } = await import("./helpers/load-plugin.mjs");
  const notices = [];
  const customObsidian = DEFAULT_OBSIDIAN_STUB
    .replace(
      "export class Notice {\n  constructor(msg, ms) { this.message = msg; this.duration = ms; }\n  hide() {}\n}",
      "export class Notice {\n  constructor(msg, ms) { this.message = msg; this.duration = ms; globalThis.__adTestNotices?.push(msg); }\n  hide() {}\n}",
    )
    .replace(
      'export async function requestUrl() { throw new Error("stub requestUrl"); }',
      "export async function requestUrl(req) { return globalThis.__adTestRequestUrl(req); }",
    );
  const { checkForUpdates, promptUpdate, registerPluginCommands } = await loadPluginBundle(
    "export { checkForUpdates, promptUpdate } from './src/plugin-diagnostics.js';\nexport { registerPluginCommands } from './src/plugin-commands.js';",
    { obsidianStub: customObsidian },
  );

  globalThis.__adTestNotices = notices;
  const origRequestUrl = globalThis.__adTestRequestUrl;
  try {
    // 1. Failed automatic check still stamps updateCheckLastAt so it backs off for 24h.
    let calls = 0;
    globalThis.__adTestRequestUrl = async () => {
      calls++;
      throw new Error("HTTP 500");
    };
    const plugin1 = {
      manifest: { version: "1.13.43" },
      settings: { updateCheck: true, updateCheckLastAt: 0, updateLatestVersion: "", updateLatestUrl: "" },
      saveSettings: async () => {},
      refreshUI: () => {},
      promptUpdate: () => {},
    };
    assert.equal(await checkForUpdates(plugin1, { manual: false }), null);
    assert.equal(calls, 1);
    assert.ok(plugin1.settings.updateCheckLastAt > 0, "failed auto check records attempt timestamp");
    assert.equal(await checkForUpdates(plugin1, { manual: false }), null);
    assert.equal(calls, 1, "subsequent auto check within 24h is throttled after failure");

    // 2. Manual check during an in-flight auto check waits for it instead of being dropped.
    let releaseFirst;
    const gate = new Promise((r) => { releaseFirst = r; });
    let callSeq = 0;
    const prompts = [];
    let refreshed = 0;
    globalThis.__adTestRequestUrl = async () => {
      callSeq++;
      if (callSeq === 1) {
        await gate;
        throw new Error("transient startup failure");
      }
      return {
        json: {
          tag_name: "v1.13.44",
          html_url: "https://github.com/MatsuriMW/obsidian-agent-deck/releases/tag/1.13.44",
          body: "Release notes",
        },
      };
    };
    const plugin2 = {
      manifest: { version: "1.13.43" },
      settings: { updateCheck: true, updateCheckLastAt: 0, updateLatestVersion: "", updateLatestUrl: "" },
      saveSettings: async () => {},
      refreshUI: () => { refreshed++; },
      promptUpdate: (info) => { prompts.push(info.latestVersion); },
    };
    const autoP = checkForUpdates(plugin2, { manual: false });
    const manualP = checkForUpdates(plugin2, { manual: true });
    releaseFirst();
    const [autoRes, manualRes] = await Promise.all([autoP, manualP]);
    assert.equal(autoRes, null);
    assert.equal(manualRes?.latestVersion, "1.13.44");
    assert.equal(plugin2.settings.updateLatestVersion, "1.13.44");
    assert.deepEqual(prompts, ["1.13.44"]);
    assert.equal(refreshed, 1);

    // 3. When host manages plugin updates, checkForUpdates, promptUpdate, and check-update command are suppressed.
    const callsBeforeHost = callSeq;
    const noticesBeforeHost = notices.length;
    const hostPlugin = {
      app: { hostBridge: { managesPluginUpdates: true } },
      manifest: { version: "1.13.43" },
      settings: { updateCheck: true, updateCheckLastAt: 0, updateLatestVersion: "", updateLatestUrl: "" },
      saveSettings: async () => {},
      refreshUI: () => {},
      promptUpdate: () => { throw new Error("should not prompt when host manages updates"); },
    };
    assert.equal(await checkForUpdates(hostPlugin, { manual: false }), null);
    assert.equal(await checkForUpdates(hostPlugin, { manual: true }), null);
    assert.equal(callSeq, callsBeforeHost, "checkForUpdates skips network requests when host manages updates");
    promptUpdate(hostPlugin, { latestVersion: "1.13.44", currentVersion: "1.13.43", url: "https://example.com" });
    assert.equal(notices.length, noticesBeforeHost, "promptUpdate does not display Notice when host manages updates");

    const standaloneCmds = [];
    registerPluginCommands({
      app: {},
      addCommand: (c) => standaloneCmds.push(c.id),
      registerEditorExtension: () => {},
    });
    assert.ok(standaloneCmds.includes("check-update"), "standalone build registers check-update command");

    const hostCmds = [];
    registerPluginCommands({
      app: { hostBridge: { managesPluginUpdates: true } },
      addCommand: (c) => hostCmds.push(c.id),
      registerEditorExtension: () => {},
    });
    assert.ok(!hostCmds.includes("check-update"), "host-managed build omits check-update command");
  } finally {
    delete globalThis.__adTestNotices;
    if (origRequestUrl === undefined) delete globalThis.__adTestRequestUrl;
    else globalThis.__adTestRequestUrl = origRequestUrl;
  }
});
