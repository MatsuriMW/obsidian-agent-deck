// Per-agent history scope: how far back Agent Deck reads each agent's local logs.
//
// `settings.agentHistory[agent]` is a whole number of days (0 = from today on,
// N = the last N days) or HISTORY_ALL. A missing entry means the user has not
// chosen yet; such agents read today only until they confirm. Every reader asks
// this module instead of deriving history from the "primary" flag.
import fs from "fs";
import { startOfDay, dayKeyToday } from "./constants.js";
import { t } from "./i18n.js";

export const HISTORY_ALL = -1;
/** Choices offered in the onboarding dialog and on agent cards. */
export const HISTORY_CHOICES = [30, 90, HISTORY_ALL, 0];
export const DEFAULT_HISTORY_CHOICE = 30;
const DAY_MS = 86400e3;

export function historyChoiceLabel(days) {
  if (days === HISTORY_ALL) return t("全部历史");
  if (!days) return t("仅从今天起");
  return t("最近 {days} 天", { days });
}

/** Choices for a select, keeping a migrated custom value (e.g. 14 days) visible. */
export function historyChoiceOptions(current) {
  const values = [...HISTORY_CHOICES];
  if (current !== null && current !== undefined && !values.includes(current)) values.splice(2, 0, current);
  return values.map((value) => ({ value, label: historyChoiceLabel(value) }));
}

export function normalizeHistoryDays(value) {
  const n = Number(value);
  if (value === null || value === undefined || value === "" || !Number.isFinite(n)) return null;
  if (n < 0) return HISTORY_ALL;
  return Math.min(Math.round(n), 3650);
}

/** The confirmed scope, or null while the user has not chosen. */
export function historyDays(settings, agent) {
  return normalizeHistoryDays(settings?.agentHistory?.[agent]);
}

export const hasHistoryChoice = (settings, agent) => historyDays(settings, agent) !== null;

/**
 * Scope in effect: the user's choice; without one, today only once the vault is
 * on history scopes (HISTORY_SCOPE_VERSION), else the legacy primary-based rule
 * (settings objects that predate the migration, e.g. before the first scan).
 */
export function effectiveHistoryDays(settings, agent, { primary = false, desktopDb = false } = {}) {
  const chosen = historyDays(settings, agent);
  if (chosen !== null) return chosen;
  return Number(settings?.historyScopeVersion) >= HISTORY_SCOPE_VERSION ? 0 : legacyHistoryDays(settings, agent, { primary, desktopDb });
}

/** Earliest activity time (ms) kept for `agent`; 0 keeps everything. */
export function historyFloorMs(settings, agent, cfg = settings, now = Date.now(), opts = {}) {
  const days = effectiveHistoryDays(settings, agent, opts);
  if (days === HISTORY_ALL) return 0;
  const today = startOfDay(now, cfg || {});
  return days ? today - days * DAY_MS : today;
}

/**
 * Cache scope stamp for adapters that re-read a source when the scope moves:
 * -1 for all history, N for a fixed N-day window, today's YYYYMMDD key while
 * only today is read (so the cache turns over at the day boundary).
 */
export function historyScopeToken(settings, agent, cfg = settings, opts = {}) {
  const days = effectiveHistoryDays(settings, agent, opts);
  if (days === HISTORY_ALL) return -1;
  if (days) return days;
  return Number(dayKeyToday(cfg || {}).replace(/\D+/g, ""));
}

/** Settings copy whose scope for `agent` covers at least the last `days` days (explicit card scans). */
export function withHistoryAtLeast(settings, agent, days, opts = {}) {
  const current = effectiveHistoryDays(settings, agent, opts);
  const wider = current === HISTORY_ALL || (current || 0) >= days ? current : days;
  return { ...settings, agentHistory: { ...(settings?.agentHistory || {}), [agent]: wider } };
}

/**
 * The scope that reproduces the pre-history-scope behaviour for an agent that
 * already has cached logs: primary agents read everything (desktop databases
 * only `fullHistoryDays` unless `desktopFullHistory`), others only today.
 */
export function legacyHistoryDays(settings, agent, { primary = false, desktopDb = false } = {}) {
  if (!primary) return 0;
  if (desktopDb && settings?.desktopFullHistory !== true) {
    return normalizeHistoryDays(settings?.fullHistoryDays) || 14;
  }
  return HISTORY_ALL;
}

/**
 * Give every agent with cached logs, and every configured primary, its legacy
 * scope (a fresh install has neither). Returns the agents changed.
 */
export function migrateHistoryScopes(settings, { cachedAgents = [], primaries = [], desktopDbAgents = [] } = {}) {
  const map = (settings.agentHistory ||= {});
  const changed = [];
  for (const agent of new Set([...cachedAgents, ...primaries])) {
    if (hasHistoryChoice(settings, agent)) continue;
    map[agent] = legacyHistoryDays(settings, agent, {
      primary: primaries.includes(agent),
      desktopDb: desktopDbAgents.includes(agent),
    });
    changed.push(agent);
  }
  return changed;
}

// Bump only if existing vaults must be migrated again.
export const HISTORY_SCOPE_VERSION = 1;

/**
 * Once per vault, before the first scan of this version: agents that already
 * have cached logs or are primaries keep their previous history behaviour
 * instead of being asked.
 * Returns true when settings changed and need saving.
 */
export function ensureHistoryScopes(settings, usage, primaries = []) {
  if (Number(settings.historyScopeVersion) >= HISTORY_SCOPE_VERSION) return false;
  migrateHistoryScopes(settings, {
    cachedAgents: [...(usage?.files?.values?.() || [])].filter((fc) => fc?.agent && !fc.remoteHost).map((fc) => fc.agent),
    primaries,
    desktopDbAgents: (usage?.desktopDatabases?.() || []).map(([, agent]) => agent),
  });
  settings.historyScopeVersion = HISTORY_SCOPE_VERSION;
  return true;
}

/**
 * Cheap size estimate of an agent's local history, without parsing: log files
 * and bytes by age bucket, plus desktop database bytes. `usage` supplies the
 * same roots/walk the scanner uses.
 */
export async function estimateAgentHistory(usage, agent, now = Date.now()) {
  const est = { agent, files: { 30: 0, 90: 0, all: 0 }, bytes: { 30: 0, 90: 0, all: 0 }, dbBytes: 0 };
  const add = (bucket, size) => { est.files[bucket]++; est.bytes[bucket] += size; };
  for (const [root, owner] of usage.roots()) {
    if (owner !== agent) continue;
    for (const file of await usage.walk(root, usage.walkDepth(agent), agent)) {
      const st = await fs.promises.stat(file).catch(() => null);
      if (!st) continue;
      const age = now - st.mtimeMs;
      add("all", st.size);
      if (age <= 90 * DAY_MS) add(90, st.size);
      if (age <= 30 * DAY_MS) add(30, st.size);
    }
  }
  for (const [db, owner] of usage.desktopDatabases()) {
    if (owner !== agent) continue;
    const st = await fs.promises.stat(db).catch(() => null);
    if (st) est.dbBytes += st.size;
  }
  est.hasHistory = est.files.all > 0 || est.dbBytes > 0;
  return est;
}
