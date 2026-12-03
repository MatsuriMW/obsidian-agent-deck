// Desktop SQLite databases are read in a read-only transaction; no daemon, model call or database write.
import { AGENTS } from "./constants.js";
import { stripQwenWorkContext, stripTeleAgentContext } from "./prompt-text.js";
import {
  TOOL_LOOP_IDLE_MIN,
  desktopQuery,
  desktopTime,
  extractDelegatedIdsFromObj,
  hermesTime,
  json,
  modelName,
  normalizeTrackedSet,
  quote,
  tableColumns,
  toSqliteUriPath,
  trackedSqlClause,
} from "./adapters/sqlite-session-helpers.js";
import { cindyDelegatedSids, cindyMessages, cindySessions } from "./adapters/cindy-sessions.js";
import { orcaDelegatedSids, orcaMessages, orcaSessions } from "./adapters/orca-sessions.js";
import { t3CodeDelegatedSids, t3CodeMessages, t3CodeSessions } from "./adapters/t3code-sessions.js";
import { minimaxMessages, minimaxSessions } from "./adapters/minimax-sessions.js";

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

const SQLITE_ADAPTERS = Object.freeze({
  cindy: { sessions: cindySessions, messages: cindyMessages, delegatedSids: cindyDelegatedSids },
  orca: { sessions: orcaSessions, messages: orcaMessages, delegatedSids: orcaDelegatedSids },
  t3code: { sessions: t3CodeSessions, messages: t3CodeMessages, delegatedSids: t3CodeDelegatedSids },
  minimax: { sessions: minimaxSessions, messages: minimaxMessages },
});

export const DELEGATING_SQLITE_AGENTS = Object.freeze(
  Object.entries(SQLITE_ADAPTERS)
    .filter(([, adapter]) => typeof adapter.delegatedSids === "function")
    .map(([agent]) => agent),
);

export async function delegatedSidsFor(agent, db) {
  const fn = SQLITE_ADAPTERS[agent]?.delegatedSids;
  return fn ? fn(db) : new Map();
}

async function openCodeTables(db) {
  const tables = await desktopQuery(db, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session_v2','session')");
  if (!tables.length) return null;
  const v2 = tables.some((t) => t.name === "session_v2");
  return v2 ? ["session_v2", "session_message", "session_part"] : ["session", "message", "part"];
}

export async function desktopSessions(db, agent, since, { trackedSids = null } = {}) {
  const tracked = normalizeTrackedSet(trackedSids);
  const sinceMs = Math.max(0, Math.floor(since || 0));
  const adapter = SQLITE_ADAPTERS[agent];
  if (adapter?.sessions) {
    return adapter.sessions(db, sinceMs, tracked);
  }
  if (agent === "qoder") {
    const qCols = await tableColumns(db, "chat_sessions");
    const hasArchAt = qCols.has("archived_at");
    const actExpr = hasArchAt
      ? "max(updated_at, coalesce(archived_at, 0), coalesce((SELECT max(updated_at) FROM chat_session_messages m WHERE m.session_id=chat_sessions.session_id),0))"
      : "max(updated_at, coalesce((SELECT max(updated_at) FROM chat_session_messages m WHERE m.session_id=chat_sessions.session_id),0))";
    return desktopQuery(
      db,
      `SELECT session_id AS sid,title,cwd,owner_session_id AS parentSid,model,created_at AS startedAt,updated_at AS updatedAt,archived,deleted_at AS deletedAt, (${actExpr} + coalesce(archived, 0) * 1000000) AS revision FROM chat_sessions WHERE (${actExpr} >= ${Math.floor(since)} OR deleted_at IS NOT NULL${trackedSqlClause("session_id", tracked)})`,
    );
  }
  if (agent === "hermes") {
    const sinceSec = since > 0 ? Math.floor(since / 1000) : 0;
    const rows = await desktopQuery(db, `SELECT s.id AS sid, COALESCE(s.title, '') AS title, COALESCE(s.cwd, '') AS cwd, COALESCE(s.parent_session_id, '') AS parentSid,
      COALESCE(s.model, '') AS model, COALESCE(s.source, '') AS source, s.started_at AS startedAt, s.ended_at AS endedAt, COALESCE(s.end_reason, '') AS endReason,
      s.last_activity_at AS updatedAt, COALESCE(s.archived, 0) AS archived,
      COALESCE(s.input_tokens, 0) AS inputTokens, COALESCE(s.output_tokens, 0) AS outputTokens,
      COALESCE(s.cache_read_tokens, 0) AS cacheReadTokens, COALESCE(s.cache_write_tokens, 0) AS cacheWriteTokens,
      COALESCE((SELECT role FROM messages m WHERE m.session_id=s.id AND (m.active=1 OR m.compacted=1) ORDER BY m.id DESC LIMIT 1), '') AS lastRole,
      COALESCE((SELECT finish_reason FROM messages m WHERE m.session_id=s.id AND (m.active=1 OR m.compacted=1) ORDER BY m.id DESC LIMIT 1), '') AS lastFinish,
      CAST(MAX(COALESCE(s.last_activity_at, 0), COALESCE(s.ended_at, 0), COALESCE(s.started_at, 0)) * 1000 AS INTEGER) + COALESCE(s.message_count, 0) + COALESCE(s.output_tokens, 0) + COALESCE(s.archived, 0) * 1000000 AS revision
      FROM sessions s WHERE COALESCE(s.hidden, 0) = 0 AND (MAX(COALESCE(s.last_activity_at, 0), COALESCE(s.ended_at, 0), COALESCE(s.started_at, 0)) >= ${sinceSec}${trackedSqlClause("s.id", tracked)})`);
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
  const tables = await openCodeTables(db);
  if (!tables) return [];
  const [table, message, part] = tables;
  const ocCols = await tableColumns(db, table);
  const hasTimeArch = ocCols.has("time_archived");
  const actExpr = hasTimeArch
    ? `max(time_updated, coalesce(time_archived, 0), coalesce((SELECT max(time_updated) FROM ${message} m WHERE m.session_id=${table}.id),0), coalesce((SELECT max(time_updated) FROM ${part} p WHERE p.session_id=${table}.id),0))`
    : `max(time_updated, coalesce((SELECT max(time_updated) FROM ${message} m WHERE m.session_id=${table}.id),0), coalesce((SELECT max(time_updated) FROM ${part} p WHERE p.session_id=${table}.id),0))`;
  const revExpr = hasTimeArch ? `(${actExpr} + CASE WHEN coalesce(time_archived, 0) > 0 THEN 1000000 ELSE 0 END)` : actExpr;
  const rows = await desktopQuery(db, `SELECT *, ${revExpr} AS revision FROM ${table} WHERE (${actExpr} >= ${Math.floor(since)}${trackedSqlClause(`${table}.id`, tracked)})`);
  return rows.map((s) => ({
    sid: s.id,
    title: s.title || "",
    cwd: s.directory,
    parentSid: s.parent_id || "",
    model: modelName(s.model),
    startedAt: s.time_created,
    updatedAt: s.time_updated,
    revision: s.revision,
    archived: !!s.time_archived,
    state: s.time_busy > (s.time_idle || 0) ? "run" : s.idle_outcome === "error" ? "error" : "",
  }));
}

export async function desktopMessages(db, agent, sid) {
  const adapter = SQLITE_ADAPTERS[agent];
  if (adapter?.messages) {
    return adapter.messages(db, sid);
  }
  if (agent === "hermes") {
    const rows = await desktopQuery(db, `SELECT id, role, content, tool_calls AS toolCalls, tool_name AS toolName, timestamp AS created, finish_reason AS finishReason FROM messages WHERE session_id=${quote(sid)} AND (active=1 OR compacted=1) ORDER BY id`);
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
  let rows;
  if (agent === "qoder") {
    rows = await desktopQuery(db, `SELECT message_id AS id,payload_json AS data,status,created_at AS created,updated_at AS updated FROM chat_session_messages WHERE session_id=${quote(sid)} ORDER BY sequence`);
  } else {
    const tables = await openCodeTables(db);
    if (!tables) return [];
    const [, message, part] = tables;
    const v2 = message === "session_message";
    rows = await desktopQuery(db, `SELECT m.id,m.data,${v2 ? "m.type" : "''"} AS role,m.time_created AS created,m.time_updated AS updated,
      (SELECT json_group_array(json(p.data)) FROM (SELECT data FROM ${part} WHERE message_id=m.id ORDER BY ${v2 ? "ordinal" : "id"}) p) AS parts,
      (SELECT MAX(time_updated) FROM ${part} WHERE message_id=m.id) AS partUpdated
      FROM ${message} m WHERE m.session_id=${quote(sid)} ORDER BY ${v2 ? "m.seq" : "m.time_created,m.id"}`);
  }
  return rows.flatMap((row) => {
    const d = json(row.data), role = row.role || d.role || d.type;
    if (!["user", "assistant"].includes(role)) return [];
    const parts = json(row.parts, []);
    const content = parts.length ? parts : d.content || [];
    const rawText = typeof d.text === "string" ? d.text : (Array.isArray(content) ? content : []).filter((p) => p.type === "text" && !p.synthetic && !p.ignored).map((p) => p.text || "").join("\n");
    const strip = role === "user"
      ? (agent === "qwenwork" || AGENTS[agent]?.customTrackingFormat === "opencode-sqlite"
        ? stripQwenWorkContext
        : agent === "teleagent" ? stripTeleAgentContext : null)
      : null;
    const text = strip ? strip(rawText) : rawText;
    const tool = [...(Array.isArray(content) ? content : []), ...(d.tools || [])].filter((p) => p.type === "tool" || p.name).at(-1);
    const tokens = d.tokens;
    const completed = desktopTime(d.completedAt || d.time?.completed);
    // TeleAgent 写的是 tool_calls（下划线），老 OpenCode 写 tool-calls（连字符），两种都表示「这一轮还在工具循环里」。
    // time.completed 在两种写法下都会置位，所以必须先看 finish，否则正在干活会被判成「等你」。
    const finish = String(d.finish || "").replace(/_/g, "-");
    // 工具循环里的会话靠 part 的更新维持「在跑」；客户端中途关掉时 part 也不再有更新，
    // 超过 TOOL_LOOP_IDLE_MIN 分钟就当作已停，避免 8 小时前的半截会话一直挂在「在跑」。
    const lastActivity = Math.max(desktopTime(row.updated), Number(row.partUpdated) || 0, completed || 0);
    const toolLoopRunning = finish === "tool-calls" && Date.now() - lastActivity <= TOOL_LOOP_IDLE_MIN * 60000;
    const fresh = Date.now() - lastActivity <= TOOL_LOOP_IDLE_MIN * 60000;
    // 没有 finish 也没有 completed，说明这一轮还在跑；但客户端中途关掉时它永远不会补上，
    // 所以同样要求最近 TOOL_LOOP_IDLE_MIN 分钟内还有动静。
    const state = role === "user" ? "run" : row.status === "failed" || d.error ? "error" : row.status === "interrupted" ? "wait" : finish === "tool-calls" ? (toolLoopRunning ? "run" : "wait") : completed || finish ? "wait" : fresh ? "run" : "wait";
    return [{ id: row.id, role, text, at: desktopTime(d.timestamp || d.time?.created || row.created), end: completed, updated: row.updated, state,
      step: state === "run" ? tool?.name || tool?.tool || "" : "", error: d.error ? JSON.stringify(d.error).slice(0, 200) : "", model: modelName(d.model || d.modelID),
      out: Number(tokens?.output) || 0, fresh: (Number(tokens?.input) || 0) + (Number(tokens?.cache?.write) || 0), cached: Number(tokens?.cache?.read) || 0 }];
  });
}
