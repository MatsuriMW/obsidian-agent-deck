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
} from "../src/journal-policy.js";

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
