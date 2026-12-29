// Desktop SQLite databases are read in a read-only transaction; no daemon, model call or database write.
import { AGENTS } from "../constants.js";
import { stripQwenWorkContext } from "../core/prompt-text.js";
import {
  desktopQuery,
  desktopTime,
  extractDelegatedIdsFromObj,
  hermesTime,
  normalizeTrackedSet,
  openCodeSqliteMessages,
  openCodeSqliteSessions,
  toSqliteUriPath,
} from "../adapters/sqlite-session-helpers.js";
import { cindyDelegatedSids } from "../adapters/cindy-sessions.js";
import { orcaDelegatedSids } from "../adapters/orca-sessions.js";
import { t3CodeDelegatedSids } from "../adapters/t3code-sessions.js";
import { getDriver, listDrivers } from "../drivers/index.js";

export {
  toSqliteUriPath,
  desktopTime,
  hermesTime,
  desktopQuery,
  extractDelegatedIdsFromObj,
  cindyDelegatedSids,
  orcaDelegatedSids,
  t3CodeDelegatedSids,
};

function driverSqlite(agent) {
  return getDriver(agent)?.sqlite || null;
}

export const DELEGATING_SQLITE_AGENTS = Object.freeze(
  listDrivers()
    .filter((d) => typeof d.sqlite?.delegatedSids === "function")
    .map((d) => d.id),
);

export async function delegatedSidsFor(agent, db) {
  const fn = driverSqlite(agent)?.delegatedSids;
  return fn ? fn(db) : new Map();
}

export async function desktopSessions(db, agent, since, { trackedSids = null } = {}) {
  const tracked = normalizeTrackedSet(trackedSids);
  const sinceMs = Math.max(0, Math.floor(since || 0));
  const adapter = driverSqlite(agent);
  if (adapter?.sessions) {
    return adapter.sessions(db, sinceMs, tracked);
  }
  return openCodeSqliteSessions(db, sinceMs, tracked);
}

export async function desktopMessages(db, agent, sid) {
  const adapter = driverSqlite(agent);
  if (adapter?.messages) {
    return adapter.messages(db, sid);
  }
  const stripUserText = AGENTS[agent]?.customTrackingFormat === "opencode-sqlite" ? stripQwenWorkContext : null;
  return openCodeSqliteMessages(db, sid, { stripUserText });
}
