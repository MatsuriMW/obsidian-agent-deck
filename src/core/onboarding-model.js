// Pure L0 onboarding domain model: adaptive track classification, endowed progress
// milestones, real-action state transitions, return-after-miss cues, and quiet nudges.
// Zero imports: must stay strictly dependency-free per scripts/lint-arch.mjs.

export const ONBOARDING_VERSION = 1;

const DAY_MS = 86400e3;
const RESUME_MIN_AGE_MS = 4 * 3600e3;
const RESUME_MAX_AGE_MS = 14 * DAY_MS;
const COMPLETED_CARD_TTL_MS = DAY_MS;
const SECOND_ACTION_DEBOUNCE_MS = 1500;

const FIRST_OUTCOME_KINDS = new Set([
  "logged_journal",
  "captured_task",
  "staged_task",
  "dispatched_task",
  "viewed_conversation",
  "handoff_copied",
]);

const SECOND_ACTION_KINDS = new Set([
  "organize_journal",
  "switch_record_view",
  "follow_up",
  "open_project_board",
  "viewed_conversation",
  "dispatched_task",
  "captured_task",
  "staged_task",
  "logged_journal",
  "enable_menubar",
]);

export function createFreshOnboardingState(now = Date.now()) {
  return {
    version: ONBOARDING_VERSION,
    dismissed: false,
    startedAt: Number.isFinite(Number(now)) ? Number(now) : Date.now(),
    completedAt: 0,
    handoffCopied: false,
    passiveAcknowledged: false,
    firstOutcomeAt: 0,
    firstOutcomeKind: "",
    secondActionAt: 0,
    secondActionKind: "",
    dismissedNudges: [],
  };
}

/**
 * Normalize persisted onboarding state.
 * Returns `null` when absent so upgraded existing users are never treated as fresh installs.
 */
export function normalizeOnboardingState(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const dismissedNudges = Array.isArray(raw.dismissedNudges)
    ? [...new Set(raw.dismissedNudges.filter((x) => typeof x === "string" && x.trim()))]
    : [];
  const num = (v) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : 0);
  return {
    version: Math.max(ONBOARDING_VERSION, Number(raw.version) || ONBOARDING_VERSION),
    dismissed: raw.dismissed === true,
    startedAt: num(raw.startedAt),
    completedAt: num(raw.completedAt),
    handoffCopied: raw.handoffCopied === true,
    passiveAcknowledged: raw.passiveAcknowledged === true,
    firstOutcomeAt: num(raw.firstOutcomeAt),
    firstOutcomeKind: typeof raw.firstOutcomeKind === "string" ? raw.firstOutcomeKind : "",
    secondActionAt: num(raw.secondActionAt),
    secondActionKind: typeof raw.secondActionKind === "string" ? raw.secondActionKind : "",
    dismissedNudges,
  };
}

export function classifyOnboardingTrack({
  state,
  detectedAgents = [],
  recentCount = 0,
  liveCount = 0,
  todayWall = 0,
  isMobile = false,
  isDesktopHost = false,
  now = Date.now(),
} = {}) {
  const norm = normalizeOnboardingState(state);
  if (isMobile || isDesktopHost || !norm || norm.dismissed) return "hidden";
  if (norm.completedAt > 0) {
    return (now - norm.completedAt < COMPLETED_CARD_TTL_MS) ? "completed" : "hidden";
  }
  const detectedLen = Array.isArray(detectedAgents) ? detectedAgents.length : Math.max(0, Number(detectedAgents) || 0);
  if (detectedLen > 0 && (recentCount > 0 || liveCount > 0 || todayWall > 0)) {
    return "with-history";
  }
  if (detectedLen > 0) return "ready-to-try";
  return "web-handoff";
}

export function computeOnboardingMilestones({
  track = "hidden",
  state = null,
  detectedCount = 0,
  todayLoggedCount = 0,
} = {}) {
  const norm = normalizeOnboardingState(state);
  const step1Done = detectedCount > 0 || Boolean(norm?.handoffCopied);
  const step2Done = Boolean(norm?.firstOutcomeAt) || todayLoggedCount > 0;
  const step3Done = Boolean(norm?.secondActionAt) || Boolean(norm?.completedAt);
  const steps = [
    { id: "connect", done: step1Done },
    { id: "first_win", done: step2Done },
    { id: "second_try", done: step3Done },
  ];
  const doneCount = steps.filter((s) => s.done).length;
  return {
    track,
    steps,
    doneCount,
    total: steps.length,
    allDone: doneCount === steps.length,
  };
}

export function recordOnboardingAction(state, kind, now = Date.now()) {
  const norm = normalizeOnboardingState(state);
  if (!norm || norm.dismissed || !kind) return { next: norm, changed: false };
  const ts = Number.isFinite(Number(now)) && Number(now) > 0 ? Number(now) : Date.now();
  const next = { ...norm };
  let changed = false;

  if (kind === "handoff_copied" && !next.handoffCopied) {
    next.handoffCopied = true;
    changed = true;
  }
  if (kind === "passive_ack" && !next.passiveAcknowledged) {
    next.passiveAcknowledged = true;
    changed = true;
  }

  if (!next.firstOutcomeAt && FIRST_OUTCOME_KINDS.has(kind)) {
    next.firstOutcomeAt = ts;
    next.firstOutcomeKind = kind;
    changed = true;
    return { next, changed };
  }

  if (
    next.firstOutcomeAt > 0
    && !next.secondActionAt
    && SECOND_ACTION_KINDS.has(kind)
    && (kind !== next.firstOutcomeKind || ts - next.firstOutcomeAt >= SECOND_ACTION_DEBOUNCE_MS)
  ) {
    next.secondActionAt = ts;
    next.secondActionKind = kind;
    next.completedAt = ts;
    changed = true;
  }

  return { next, changed };
}

export function shouldShowLegacyEmptyOnboarding({
  isCompletelyEmpty = false,
  isMobile = false,
  isDesktopHost = false,
  onboardingTrack = "hidden",
} = {}) {
  return Boolean(isCompletelyEmpty && !isMobile && !isDesktopHost && onboardingTrack === "hidden");
}

function isSameCalendarDay(a, b) {
  const da = new Date(a);
  const db = new Date(b);
  return da.getFullYear() === db.getFullYear()
    && da.getMonth() === db.getMonth()
    && da.getDate() === db.getDate();
}

export function pickResumeHighlight({ todayWall = 0, recentSessions = [], now = Date.now() } = {}) {
  if (Number(todayWall) > 0 || !Array.isArray(recentSessions) || !recentSessions.length) return null;
  const candidates = [];
  for (const s of recentSessions) {
    if (!s || typeof s !== "object") continue;
    const lastAt = Number(s.lastAt || s.at || s.startAt || 0);
    if (!lastAt) continue;
    const age = now - lastAt;
    if (age > RESUME_MAX_AGE_MS) continue;
    if (age < RESUME_MIN_AGE_MS && isSameCalendarDay(lastAt, now)) continue;
    const title = String(s.clientTitle || s.title || s.name || s.first || "").trim();
    if (!title && !s.project) continue;
    candidates.push({ s, lastAt, age, title });
  }
  if (!candidates.length) return null;
  candidates.sort((a, b) => b.lastAt - a.lastAt);
  const top = candidates[0];
  return {
    sid: top.s.sid || top.s.sessionId || top.s.id || "",
    agent: top.s.agent || "",
    title: top.title || top.s.project || "",
    project: String(top.s.project || "").trim(),
    lastAt: top.lastAt,
    ageDays: Math.max(1, Math.round(top.age / DAY_MS)),
    session: top.s,
  };
}

export function computeProgressiveNudges({
  onboardingActive = false,
  projectSessionCounts = {},
  activeDaysCount = 0,
  dismissedNudges = [],
} = {}) {
  if (onboardingActive) return null;
  const dismissed = new Set(Array.isArray(dismissedNudges) ? dismissedNudges : []);
  if (!dismissed.has("project-board") && projectSessionCounts && typeof projectSessionCounts === "object") {
    let bestProject = "";
    let bestCount = 0;
    for (const [proj, rawCount] of Object.entries(projectSessionCounts)) {
      const name = String(proj || "").trim();
      const count = Number(rawCount) || 0;
      if (!name || count < 2) continue;
      if (count > bestCount) {
        bestProject = name;
        bestCount = count;
      }
    }
    if (bestProject) {
      return { id: "project-board", kind: "project-board", project: bestProject, count: bestCount };
    }
  }
  const days = Number(activeDaysCount) || 0;
  if (!dismissed.has("dreaming") && days >= 3) {
    return { id: "dreaming", kind: "dreaming", days };
  }
  return null;
}
