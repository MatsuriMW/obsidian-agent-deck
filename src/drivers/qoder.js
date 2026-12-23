// Qoder vertical driver (Desktop SQLite + CLI JSONL).

import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { osUserDataDir } from "../infra/platform.js";
import { qoderDesktopDbPaths } from "../host/session-paths.js";
import {
  desktopQuery,
  normalizeDesktopRows,
  normalizeTrackedSet,
  quote,
  tableColumns,
  trackedSqlClause,
} from "../adapters/sqlite-session-helpers.js";
import { createSqliteDriver } from "./driver-contract.js";
import { parseStandardJsonlConversation } from "./jsonl-helpers.js";

async function qoderSessions(db, since = 0, trackedSids = null) {
  const tracked = trackedSids instanceof Set ? trackedSids : normalizeTrackedSet(trackedSids);
  const floor = Math.max(0, Math.floor(since || 0));
  const qCols = await tableColumns(db, "chat_sessions");
  const hasArchAt = qCols.has("archived_at");
  const actExpr = hasArchAt
    ? "max(updated_at, coalesce(archived_at, 0), coalesce((SELECT max(updated_at) FROM chat_session_messages m WHERE m.session_id=chat_sessions.session_id),0))"
    : "max(updated_at, coalesce((SELECT max(updated_at) FROM chat_session_messages m WHERE m.session_id=chat_sessions.session_id),0))";
  return desktopQuery(
    db,
    `SELECT session_id AS sid,title,cwd,owner_session_id AS parentSid,model,created_at AS startedAt,updated_at AS updatedAt,archived,deleted_at AS deletedAt, (${actExpr} + coalesce(archived, 0) * 1000000) AS revision FROM chat_sessions WHERE (${actExpr} >= ${floor} OR deleted_at IS NOT NULL${trackedSqlClause("session_id", tracked)})`,
  );
}

async function qoderMessages(db, sid) {
  const rows = await desktopQuery(
    db,
    `SELECT message_id AS id,payload_json AS data,status,created_at AS created,updated_at AS updated FROM chat_session_messages WHERE session_id=${quote(sid)} ORDER BY sequence`,
  );
  return normalizeDesktopRows(rows);
}

export const qoderDriver = createSqliteDriver({
  id: "qoder",
  meta: AGENTS.qoder,
  capabilities: getAgentCapability("qoder"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) => ({
      binNames: ["qodercli", "qoder"],
      binPaths: [
        path.join(homeDir, ".qoder", "bin", "qodercli", "qodercli"),
        path.join(homeDir, ".local", "bin", "qodercli"),
        path.join(homeDir, ".local", "bin", "qoder"),
        path.join(homeDir, ".qoder", "entry", "qoder"),
      ],
      apps: platform === "win32" ? ["Qoder/Qoder.exe"] : ["Qoder.app"],
      dataPaths: [
        path.join(homeDir, ".qoder"),
        ...(platform === "darwin" ? [path.join(osUserDataDir({ homeDir, platform, env }), "com.qoder.app.stable")] : []),
        ...(platform === "win32" ? [path.join(osUserDataDir({ homeDir, platform, env }), "Qoder")] : []),
      ],
    }),
  },
  stream: {
    roots: ({ homeDir = os.homedir() } = {}) => [path.join(homeDir, ".qoder", "projects")],
    walkDepth: 5,
    dedupeSqliteSid: true,
  },
  sqlite: {
    dbPaths: qoderDesktopDbPaths,
    sessions: qoderSessions,
    messages: qoderMessages,
  },
  conversation: {
    fromSource: (source) => parseStandardJsonlConversation("qoder", source),
  },
});
