// Onboarding redesign contract tests: Two-Phone track divergence, endowed progress,
// upgrade/desktop-host isolation, resume-after-miss, restrained nudges, and journal template auto-adoption.

import test from "node:test";
import assert from "node:assert/strict";
import {
  ONBOARDING_VERSION,
  createFreshOnboardingState,
  normalizeOnboardingState,
  classifyOnboardingTrack,
  computeOnboardingMilestones,
  recordOnboardingAction,
  pickResumeHighlight,
  computeProgressiveNudges,
  shouldShowLegacyEmptyOnboarding,
} from "../src/core/onboarding-model.js";
import {
  templateContainsTemplaterSyntax,
  canAutoAdoptObsidianTemplate,
  getSharedJournalPromptState,
} from "../src/journal/policy.js";
import { loadPluginBundle } from "./helpers/load-plugin.mjs";

function makeFakeEl(tag = "div", opts = {}) {
  const classes = new Set(String(opts.cls || "").split(/\s+/).filter(Boolean));
  const el = {
    tag,
    cls: opts.cls || "",
    text: opts.text || "",
    textContent: opts.text || "",
    attr: { ...(opts.attr || {}) },
    children: [],
    onclick: null,
    classList: {
      add: (...xs) => xs.forEach((x) => classes.add(x)),
      remove: (...xs) => xs.forEach((x) => classes.delete(x)),
      contains: (x) => classes.has(x),
    },
    addClass(...xs) { xs.forEach((x) => classes.add(x)); el.cls = [...classes].join(" "); },
    removeClass(...xs) { xs.forEach((x) => classes.delete(x)); el.cls = [...classes].join(" "); },
    setText(v) { el.text = v; el.textContent = v; },
    setAttribute(k, v) { el.attr[k] = String(v); },
    createEl(t, o = {}) { const c = makeFakeEl(t, o); el.children.push(c); return c; },
    createDiv(o = {}) { return el.createEl("div", o); },
    createSpan(o = {}) { return el.createEl("span", o); },
    empty() { el.children = []; },
    all() { return [el, ...el.children.flatMap((c) => c.all())]; },
  };
  return el;
}

test("Two-Phone Test: onboarding tracks diverge immediately across history, ready, and web-only users", () => {
  const fresh = createFreshOnboardingState(1000);
  assert.equal(fresh.version, ONBOARDING_VERSION);
  assert.equal(fresh.dismissed, false);

  // Phone A: local CLI detected with recent 7-day history
  const trackHistory = classifyOnboardingTrack({
    state: fresh,
    detectedAgents: ["claude", "codex"],
    recentCount: 6,
    liveCount: 0,
    todayWall: 0,
  });
  assert.equal(trackHistory, "with-history");
  const msHistory = computeOnboardingMilestones({ track: trackHistory, state: fresh, detectedCount: 2 });
  assert.equal(msHistory.doneCount, 1, "endowed progress credits step 1 immediately");
  assert.equal(msHistory.steps[0].done, true);

  // Phone B: local CLI detected, zero recent sessions
  const trackReady = classifyOnboardingTrack({
    state: fresh,
    detectedAgents: ["dsh"],
    recentCount: 0,
    liveCount: 0,
    todayWall: 0,
  });
  assert.equal(trackReady, "ready-to-try");

  // Phone C: zero local CLIs (web-only ChatGPT / Claude / DeepSeek user)
  const trackWeb = classifyOnboardingTrack({
    state: fresh,
    detectedAgents: [],
    recentCount: 0,
    liveCount: 0,
    todayWall: 0,
  });
  assert.equal(trackWeb, "web-handoff");
  const msWeb = computeOnboardingMilestones({ track: trackWeb, state: fresh, detectedCount: 0 });
  assert.equal(msWeb.doneCount, 0);
});

test("Desktop host, mobile, and upgraded users (null state) suppress standalone onboarding", () => {
  const fresh = createFreshOnboardingState(1000);
  assert.equal(normalizeOnboardingState(undefined), null);
  assert.equal(normalizeOnboardingState(null), null);
  assert.equal(classifyOnboardingTrack({ state: null, detectedAgents: ["claude"], recentCount: 5 }), "hidden");
  assert.equal(classifyOnboardingTrack({ state: fresh, detectedAgents: ["claude"], isDesktopHost: true }), "hidden");
  assert.equal(classifyOnboardingTrack({ state: fresh, detectedAgents: ["claude"], isMobile: true }), "hidden");
  assert.equal(classifyOnboardingTrack({ state: { ...fresh, dismissed: true }, detectedAgents: ["claude"] }), "hidden");
  assert.equal(shouldShowLegacyEmptyOnboarding({ isCompletelyEmpty: true, isDesktopHost: true, onboardingTrack: "hidden" }), false);
  assert.equal(shouldShowLegacyEmptyOnboarding({ isCompletelyEmpty: true, isMobile: false, isDesktopHost: false, onboardingTrack: "hidden" }), true);
});

test("Self-efficacy progression: real first outcome followed by independent second action completes onboarding", () => {
  const s0 = createFreshOnboardingState(1000);
  const r1 = recordOnboardingAction(s0, "viewed_conversation", 2000);
  assert.equal(r1.changed, true);
  assert.equal(r1.next.firstOutcomeKind, "viewed_conversation");
  assert.equal(r1.next.completedAt, 0);

  // Immediate duplicate action within debounce does not fake step 3
  const dup = recordOnboardingAction(r1.next, "viewed_conversation", 2200);
  assert.equal(dup.changed, false);
  assert.equal(dup.next.completedAt, 0);

  // Distinct second action advances to completed
  const r2 = recordOnboardingAction(r1.next, "organize_journal", 5000);
  assert.equal(r2.changed, true);
  assert.equal(r2.next.secondActionKind, "organize_journal");
  assert.equal(r2.next.completedAt, 5000);

  assert.equal(
    classifyOnboardingTrack({ state: r2.next, detectedAgents: ["claude"], recentCount: 1, now: 5000 + 3600e3 }),
    "completed",
    "compact completion card stays within 24h",
  );
  assert.equal(
    classifyOnboardingTrack({ state: r2.next, detectedAgents: ["claude"], recentCount: 1, now: 5000 + 2 * 86400e3 }),
    "hidden",
    "auto-retires cleanly after 24h",
  );
});

test("Web-only refusal path credits handoff copy as step 1 + first outcome", () => {
  const s0 = createFreshOnboardingState(1000);
  const r1 = recordOnboardingAction(s0, "handoff_copied", 2000);
  assert.equal(r1.next.handoffCopied, true);
  assert.equal(r1.next.firstOutcomeKind, "handoff_copied");
  const ms = computeOnboardingMilestones({ track: "web-handoff", state: r1.next, detectedCount: 0 });
  assert.equal(ms.doneCount, 2);
});

test("Morning after a miss: pickResumeHighlight returns prior session only when today is idle", () => {
  const now = Date.UTC(2026, 11, 27, 10, 0);
  const recent = [
    { sid: "s-old", agent: "claude", title: "Refactor auth", project: "web", lastAt: now - 2 * 86400e3 },
    { sid: "s-fresh", agent: "codex", title: "Ship release notes", project: "agent-deck", lastAt: now - 16 * 3600e3 },
    { sid: "s-too-old", agent: "dsh", title: "Ancient chat", project: "old", lastAt: now - 20 * 86400e3 },
  ];
  assert.equal(pickResumeHighlight({ todayWall: 12, recentSessions: recent, now }), null);
  const hit = pickResumeHighlight({ todayWall: 0, recentSessions: recent, now });
  assert.ok(hit);
  assert.equal(hit.sid, "s-fresh");
  assert.equal(hit.project, "agent-deck");
});

test("Progressive nudges stay silent during onboarding, show max 1, and respect dismissals", () => {
  assert.equal(
    computeProgressiveNudges({ onboardingActive: true, projectSessionCounts: { demo: 4 }, activeDaysCount: 5 }),
    null,
  );
  const n1 = computeProgressiveNudges({ onboardingActive: false, projectSessionCounts: { alpha: 3, beta: 2 }, activeDaysCount: 5 });
  assert.deepEqual(n1, { id: "project-board", kind: "project-board", project: "alpha", count: 3 });

  const n2 = computeProgressiveNudges({
    onboardingActive: false,
    projectSessionCounts: { alpha: 3 },
    activeDaysCount: 4,
    dismissedNudges: ["project-board"],
  });
  assert.deepEqual(n2, { id: "dreaming", kind: "dreaming", days: 4 });

  assert.equal(
    computeProgressiveNudges({
      onboardingActive: false,
      projectSessionCounts: { alpha: 3 },
      activeDaysCount: 4,
      dismissedNudges: ["project-board", "dreaming"],
    }),
    null,
  );
});

test("Plain Obsidian daily template auto-adopts cleanly while Templater syntax still prompts", () => {
  assert.equal(templateContainsTemplaterSyntax("# {{date}}\n## Tasks\n"), false);
  assert.equal(templateContainsTemplaterSyntax("```md\n<% tp.date.now() %>\n```"), false);
  assert.equal(templateContainsTemplaterSyntax("# <% tp.file.title %>\n"), true);

  const mkApp = (plugins = {}) => ({
    internalPlugins: { getPluginById: (id) => (id === "daily-notes" ? { enabled: true, instance: { options: { template: "Templates/Daily.md" } } } : null) },
    plugins: { plugins },
  });
  assert.equal(canAutoAdoptObsidianTemplate(mkApp({}), "# {{date}}\n- TODO "), true);
  assert.equal(canAutoAdoptObsidianTemplate(mkApp({}), "# <% tp.date.now() %>\n"), false);
  assert.equal(canAutoAdoptObsidianTemplate(mkApp({ "templater-obsidian": {} }), "# {{date}}\n"), false);
  assert.equal(canAutoAdoptObsidianTemplate(mkApp({ "nautilus-spiral": {} }), "# {{date}}\n"), false);
});

test("promptJournalPolicyIfNeeded fails closed when template read fails and auto-adopts plain template when read succeeds", async () => {
  const { promptJournalPolicyIfNeeded } = await loadPluginBundle("export { promptJournalPolicyIfNeeded } from './src/journal/actions.js';");
  const tplFile = { path: "Templates/Daily.md", extension: "md" };

  const makePlugin = ({ readImpl, vaultName }) => {
    const saved = [];
    const app = {
      vault: {
        getName: () => vaultName,
        getAbstractFileByPath: (p) => (p === "Templates/Daily.md" ? tplFile : null),
        read: readImpl,
      },
      internalPlugins: {
        getPluginById: (id) => (id === "daily-notes" ? { enabled: true, instance: { options: { template: "Templates/Daily.md", folder: "Journal" } } } : null),
      },
      plugins: { plugins: {} },
    };
    return {
      app,
      settings: { journalPolicy: { configured: false } },
      saved,
      notice() {},
      getJournalPolicy: () => ({ configured: false }),
      updateJournalPolicy: async (next) => { saved.push(next); return next; },
    };
  };

  // Fail-closed path: vault.read rejects -> must NOT auto-adopt, must fall back to setup modal
  let failReadCalls = 0;
  const failPlugin = makePlugin({
    vaultName: "__test_ob_read_fail__",
    readImpl: async () => { failReadCalls += 1; throw new Error("EIO"); },
  });
  const shared = getSharedJournalPromptState(failPlugin.app);
  shared.modalPromise = Promise.resolve({ saved: false, fellBackToModal: true });
  try {
    const res = await promptJournalPolicyIfNeeded(failPlugin, { day: "2026-12-27", targetPath: "Journal/2026-12-27.md", caller: "autolog" });
    assert.equal(failReadCalls, 1, "expected template read attempt");
    assert.equal(failPlugin.saved.length, 0, "must not auto-adopt when template read throws");
    assert.equal(res?.fellBackToModal, true);
  } finally {
    delete globalThis.__obSharedJournalPromptState?.__test_ob_read_fail__;
  }

  // Happy path: plain template reads cleanly -> auto-adopts
  const okPlugin = makePlugin({
    vaultName: "__test_ob_read_ok__",
    readImpl: async () => "# {{date}}\n## Notes\n",
  });
  const okShared = getSharedJournalPromptState(okPlugin.app);
  okShared.modalPromise = Promise.resolve({ saved: false, fellBackToModal: true });
  try {
    const okRes = await promptJournalPolicyIfNeeded(okPlugin, { day: "2026-12-27", targetPath: "Journal/2026-12-27.md", caller: "autolog" });
    assert.equal(okPlugin.saved.length, 1);
    assert.equal(okRes.adoptedTemplate, "Templates/Daily.md");
  } finally {
    delete globalThis.__obSharedJournalPromptState?.__test_ob_read_ok__;
  }
});

test("onboarding card logs journal milestone only on real write without double-counting autolog", async () => {
  const { renderSidebarOnboardingCard } = await loadPluginBundle(
    "export { renderSidebarOnboardingCard } from './src/ui/sidebar/onboarding-card.js';",
  );
  const { dayKeyToday, journalPath } = await loadPluginBundle(
    "export { dayKeyToday, journalPath } from './src/constants.js';",
  );

  const runClick = async ({ rescanImpl, fileExists = true }) => {
    const state = createFreshOnboardingState(1000);
    const settings = { journalFolder: "Journal", ui: { onboarding: { ...state } } };
    const todayPath = journalPath({}, settings, dayKeyToday(settings));
    const plugin = {
      app: {
        vault: { getAbstractFileByPath: (p) => (fileExists && p === todayPath ? { path: todayPath } : null) },
        workspace: { getLeaf: () => ({ openFile: async () => {} }) },
      },
      settings,
      isMobile: false,
      rescanAndLog: rescanImpl,
      saveSettings: async () => {},
      refreshUI() {},
    };
    const parent = makeFakeEl("div");
    renderSidebarOnboardingCard(parent, plugin, {
      track: "with-history",
      state: settings.ui.onboarding,
      detectedAgents: ["claude"],
      recent: [{ sid: "s1", agent: "claude" }],
      today: { wall: 10 },
    });
    const btn = parent.all().find((el) => el.tag === "button" && el.text === "把今天的对话记进今日日记");
    assert.ok(btn, "expected primary log-to-journal button");
    await btn.onclick();
    return settings.ui.onboarding;
  };

  // Case 1: rescanAndLog produced no write -> milestone stays untouched
  const noWrite = await runClick({ rescanImpl: async () => ({ updated: false, changes: 0, error: "" }) });
  assert.equal(noWrite.firstOutcomeAt, 0);
  assert.equal(noWrite.secondActionAt, 0);

  // Case 2: autolog already recorded logged_journal (even after >1500ms) -> no duplicate second action
  const autologDone = await runClick({
    rescanImpl: async function () {
      const ob = recordOnboardingAction(this.settings.ui.onboarding, "logged_journal", 3000);
      this.settings.ui.onboarding = ob.next;
      return { updated: true, changes: 1, error: "" };
    },
  });
  assert.equal(autologDone.firstOutcomeKind, "logged_journal");
  assert.equal(autologDone.firstOutcomeAt, 3000);
  assert.equal(autologDone.secondActionAt, 0);
  assert.equal(autologDone.completedAt, 0);

  // Case 3: rescanAndLog updated journal without autolog recording -> fallback records once
  const fallbackDone = await runClick({
    rescanImpl: async () => ({ updated: true, changes: 0, error: "" }),
  });
  assert.equal(fallbackDone.firstOutcomeKind, "logged_journal");
  assert.ok(fallbackDone.firstOutcomeAt > 0);
  assert.equal(fallbackDone.secondActionAt, 0);
});

test("renderSidebarOnboardingCard suppresses desktop host even when opts.track is omitted", async () => {
  const { renderSidebarOnboardingCard } = await loadPluginBundle(
    "export { renderSidebarOnboardingCard } from './src/ui/sidebar/onboarding-card.js';",
  );
  const parent = makeFakeEl("div");
  const plugin = {
    app: { isDesktopHost: true },
    settings: { ui: { onboarding: createFreshOnboardingState(1000) } },
    isMobile: false,
  };
  const card = renderSidebarOnboardingCard(parent, plugin, {
    state: plugin.settings.ui.onboarding,
    detectedAgents: ["claude"],
    recent: [],
    today: { wall: 0 },
  });
  assert.equal(card, null);
  assert.equal(parent.children.length, 0);
});

test("syncUpdateBanner uses todayWall when falling back and absorbs historySeedBanner on with-history track", async () => {
  const { syncUpdateBanner } = await loadPluginBundle(
    "export { syncUpdateBanner } from './src/ui/sidebar/view-shell.js';",
  );
  const { dayKeyToday } = await loadPluginBundle("export { dayKeyToday } from './src/constants.js';");

  const makeView = () => {
    const todayKey = dayKeyToday({});
    return {
      plugin: {
        app: { hostBridge: { managesPluginUpdates: true } },
        manifest: { version: "1.28.1" },
        settings: { ui: { onboarding: createFreshOnboardingState(1000), historySeedBanner: { days: 7 } } },
        isMobile: false,
        detectedHarnesses: () => ({ detected: { claude: true } }),
        recentSessions: () => [],
        liveSessions: () => [],
        store: { get: (k) => (k === todayKey ? { wall: 15 } : null) },
      },
      recentDays: () => 7,
      render() {},
    };
  };

  // Fallback path (precomputedTrack omitted)
  const shellFallback = { bannerSlot: makeFakeEl("div"), updateKey: null };
  syncUpdateBanner(makeView(), shellFallback);
  assert.equal(shellFallback.bannerSlot.children.length, 0, "historySeedBanner absorbed when todayWall > 0");
  assert.equal(shellFallback.updateKey, "0|0|");

  // Unified precomputedTrack path
  const shellPrecomputed = { bannerSlot: makeFakeEl("div"), updateKey: null };
  syncUpdateBanner(makeView(), shellPrecomputed, "with-history");
  assert.equal(shellPrecomputed.bannerSlot.children.length, 0);
  assert.equal(shellPrecomputed.updateKey, "0|0|");
});

test("isActiveEditorInSourceMode reads nested Obsidian getViewState() even when sidebar is active", async () => {
  const { isActiveEditorInSourceMode, renderSidebarOnboardingCard } = await loadPluginBundle(
    "export { isActiveEditorInSourceMode, renderSidebarOnboardingCard } from './src/ui/sidebar/onboarding-card.js';",
  );
  const { MarkdownView } = await loadPluginBundle("export { MarkdownView } from 'obsidian';");

  let viewState = { type: "markdown", state: { file: "2026-12-27.md", mode: "source", source: true } };
  const mdLeaf = {
    view: Object.assign(Object.create(MarkdownView.prototype), {
      getViewType: () => "markdown",
      getState: () => ({ ...viewState.state }),
    }),
    getViewState: () => viewState,
    setViewState: async (next) => { viewState = next; },
  };
  const sidebarLeaf = {
    view: { getViewType: () => "agent-deck-view" },
    getViewState: () => ({ type: "agent-deck-view", state: {} }),
  };
  const app = {
    workspace: {
      activeLeaf: sidebarLeaf,
      getMostRecentLeaf: () => sidebarLeaf,
      getLeavesOfType: (type) => (type === "markdown" ? [mdLeaf] : []),
    },
  };

  assert.equal(isActiveEditorInSourceMode(app), true, "nested state.mode=source & state.source=true must trigger rescue");

  const parent = makeFakeEl("div");
  const plugin = {
    app,
    settings: { ui: { onboarding: createFreshOnboardingState(1000) } },
    isMobile: false,
  };
  renderSidebarOnboardingCard(parent, plugin, {
    track: "with-history",
    state: plugin.settings.ui.onboarding,
    detectedAgents: ["claude"],
    recent: [{ sid: "s1", agent: "claude" }],
    today: { wall: 5 },
    isSourceMode: true,
  });
  const fixBtn = parent.all().find((el) => el.tag === "button" && el.text === "切换实时预览");
  assert.ok(fixBtn, "expected Live Preview rescue button");
  await fixBtn.onclick();
  assert.equal(viewState.state.source, false);
  assert.equal(viewState.state.mode, "source");
  assert.equal(isActiveEditorInSourceMode(app), false, "source=false (Live Preview) must hide rescue");
});

test("with-history card hides '0 sessions' copy and empty 'Review recent chat' button when recent is empty", async () => {
  const { renderSidebarOnboardingCard } = await loadPluginBundle(
    "export { renderSidebarOnboardingCard } from './src/ui/sidebar/onboarding-card.js';",
  );
  const parent = makeFakeEl("div");
  const plugin = {
    app: {},
    settings: { ui: { onboarding: createFreshOnboardingState(1000) } },
    isMobile: false,
  };
  renderSidebarOnboardingCard(parent, plugin, {
    track: "with-history",
    state: plugin.settings.ui.onboarding,
    detectedAgents: ["claude"],
    recent: [],
    today: { wall: 12 },
  });
  const allText = parent.all().map((el) => el.text).join(" ");
  assert.equal(allText.includes("0 场对话"), false);
  assert.ok(allText.includes("今日已有 AI 协作记录"));
  assert.equal(parent.all().some((el) => el.tag === "button" && el.text === "回看最近对话"), false);
  assert.equal(parent.all().some((el) => el.tag === "button" && el.text === "把今天的对话记进今日日记"), true);
});
