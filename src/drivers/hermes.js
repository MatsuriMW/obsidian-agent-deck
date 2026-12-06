// Hermes Agent vertical driver (SQLite + ACP).

import fs from "fs";
import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { expandHome, osLocalAppDataDir } from "../platform.js";
import {
  desktopQuery,
  hermesTime,
  json,
  normalizeTrackedSet,
  quote,
  trackedSqlClause,
} from "../adapters/sqlite-session-helpers.js";
import { createAcpDriver, createSqliteDriver } from "./driver-contract.js";

const fsp = fs.promises;

/** Resolves Hermes home directory ($HERMES_HOME or ~/.hermes). */
function hermesHomeDir(homeDir = os.homedir(), env = process.env) {
  return env?.HERMES_HOME ? expandHome(env.HERMES_HOME, homeDir).trim() : path.join(homeDir, ".hermes");
}

/** Collects root state.db and optional profile state.db paths synchronously. */
export function hermesDbPaths({ homeDir = os.homedir(), env = process.env } = {}) {
  const hHome = hermesHomeDir(homeDir, env);
  const dbs = [path.join(hHome, "state.db")];
  try {
    const profilesDir = path.join(hHome, "profiles");
    for (const e of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (e.isDirectory()) dbs.push(path.join(profilesDir, e.name, "state.db"));
    }
  } catch { /* no profiles dir */ }
  return dbs;
}

/** Async counterpart of hermesDbPaths for non-blocking background scans. */
export async function hermesDbPathsAsync({ homeDir = os.homedir(), env = process.env } = {}) {
  const hHome = hermesHomeDir(homeDir, env);
  const dbs = [path.join(hHome, "state.db")];
  try {
    const profilesDir = path.join(hHome, "profiles");
    for (const e of await fsp.readdir(profilesDir, { withFileTypes: true })) {
      if (e.isDirectory()) dbs.push(path.join(profilesDir, e.name, "state.db"));
    }
  } catch { /* no profiles dir */ }
  return dbs;
}

/** Reads Hermes sessions in read-only SQLite mode, skipping hidden rows. */
async function hermesSessions(db, since = 0, trackedSids = new Set()) {
  const tracked = trackedSids instanceof Set ? trackedSids : normalizeTrackedSet(trackedSids);
  const sinceSec = since > 0 ? Math.floor(since / 1000) : 0;
  const rows = await desktopQuery(
    db,
    `SELECT s.id AS sid, COALESCE(s.title, '') AS title, COALESCE(s.cwd, '') AS cwd, COALESCE(s.parent_session_id, '') AS parentSid,
      COALESCE(s.model, '') AS model, COALESCE(s.source, '') AS source, s.started_at AS startedAt, s.ended_at AS endedAt, COALESCE(s.end_reason, '') AS endReason,
      s.last_activity_at AS updatedAt, COALESCE(s.archived, 0) AS archived,
      COALESCE(s.input_tokens, 0) AS inputTokens, COALESCE(s.output_tokens, 0) AS outputTokens,
      COALESCE(s.cache_read_tokens, 0) AS cacheReadTokens, COALESCE(s.cache_write_tokens, 0) AS cacheWriteTokens,
      COALESCE((SELECT role FROM messages m WHERE m.session_id=s.id AND (m.active=1 OR m.compacted=1) ORDER BY m.id DESC LIMIT 1), '') AS lastRole,
      COALESCE((SELECT finish_reason FROM messages m WHERE m.session_id=s.id AND (m.active=1 OR m.compacted=1) ORDER BY m.id DESC LIMIT 1), '') AS lastFinish,
      CAST(MAX(COALESCE(s.last_activity_at, 0), COALESCE(s.ended_at, 0), COALESCE(s.started_at, 0)) * 1000 AS INTEGER) + COALESCE(s.message_count, 0) + COALESCE(s.output_tokens, 0) + COALESCE(s.archived, 0) * 1000000 AS revision
      FROM sessions s WHERE COALESCE(s.hidden, 0) = 0 AND (MAX(COALESCE(s.last_activity_at, 0), COALESCE(s.ended_at, 0), COALESCE(s.started_at, 0)) >= ${sinceSec}${trackedSqlClause("s.id", tracked)})`,
  );
  return rows.map((s) => {
    const ended = hermesTime(s.endedAt);
    const startedAt = hermesTime(s.startedAt);
    const updatedAt = hermesTime(s.updatedAt) || ended || startedAt;
    const reason = String(s.endReason || "");
    const running = !ended && !reason && (s.lastRole === "user" || s.lastRole === "tool" || s.lastFinish === "tool_calls");
    return {
      sid: s.sid,
      title: s.title || "",
      cwd: s.cwd || "",
      parentSid: s.parentSid || "",
      model: s.model || "",
      app: /^acp$/i.test(String(s.source || "")) ? "acp" : "cli",
      startedAt,
      updatedAt,
      revision: Number(s.revision) || updatedAt,
      archived: !!s.archived,
      state: ended || reason ? (/error|fail|abort/i.test(reason) ? "error" : "wait") : running ? "run" : "wait",
      out: Number(s.outputTokens) || 0,
      fresh: (Number(s.inputTokens) || 0) + (Number(s.cacheWriteTokens) || 0),
      cached: Number(s.cacheReadTokens) || 0,
    };
  });
}

/** Reads active/compacted messages for a Hermes session. */
async function hermesMessages(db, sid) {
  const rows = await desktopQuery(
    db,
    `SELECT id, role, content, tool_calls AS toolCalls, tool_name AS toolName, timestamp AS created, finish_reason AS finishReason FROM messages WHERE session_id=${quote(sid)} AND (active=1 OR compacted=1) ORDER BY id`,
  );
  return rows.flatMap((row) => {
    const role = row.role;
    const calls = json(row.toolCalls, []);
    const lastCall = Array.isArray(calls) && calls.length ? calls[calls.length - 1] : null;
    const tool = lastCall?.function?.name || lastCall?.name || row.toolName || "";
    const at = hermesTime(row.created);
    if (role !== "user" && role !== "assistant") return [];
    const text = typeof row.content === "string" ? row.content : "";
    const state = role === "user" || row.finishReason === "tool_calls" ? "run" : "wait";
    return [{ id: row.id, role, text, at, end: state === "wait" ? at : 0, updated: at, state, step: state === "run" ? tool : "", error: "", model: "", out: 0, fresh: 0, cached: 0 }];
  });
}

const caps = getAgentCapability("hermes");

export const hermesDriver = createAcpDriver(
  createSqliteDriver({
    id: "hermes",
    meta: AGENTS.hermes,
    capabilities: caps,
    detection: {
      spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
        binNames: ["hermes-acp", "hermes"],
        binPaths: [
          path.join(homeDir, ".local", "bin", "hermes-acp"),
          path.join(homeDir, ".local", "bin", "hermes"),
          ...(platform === "win32"
            ? [
                path.join(osLocalAppDataDir({ homeDir, platform, env }), "uv", "tools", "hermes-agent", "Scripts", "hermes-acp.exe"),
                path.join(osLocalAppDataDir({ homeDir, platform, env }), "uv", "tools", "hermes-agent", "Scripts", "hermes.exe"),
                path.join(homeDir, ".local", "share", "uv", "tools", "hermes-agent", "Scripts", "hermes-acp.exe"),
                path.join(homeDir, ".local", "share", "uv", "tools", "hermes-agent", "Scripts", "hermes.exe"),
              ]
            : []),
          path.join(homeDir, ".local", "share", "uv", "tools", "hermes-agent", "bin", "hermes-acp"),
          path.join(homeDir, ".local", "share", "uv", "tools", "hermes-agent", "bin", "hermes"),
        ],
        apps: [],
        dataPaths: [hermesHomeDir(homeDir, env)],
      }),
    },
    sqlite: {
      dbPaths: hermesDbPaths,
      dbPathsAsync: hermesDbPathsAsync,
      sessions: hermesSessions,
      messages: hermesMessages,
    },
  }),
  {
    args: caps.acpArgs || [],
    defaultModel: caps.acpDefaultModel || "hermes-default",
    autoApprove: caps.acpAutoApprove !== false,
    continueInApp: Boolean(caps.continueInApp),
  },
);
