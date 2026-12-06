// Shared read-only SQLite query & record helpers for desktop session adapters.
import { toEpochMs } from "../platform.js";
import { querySqliteRowsStrict, toSqliteUriPath } from "../sqlite.js";

export { toSqliteUriPath };

export const TOOL_LOOP_IDLE_MIN = 10;

export const quote = (value) => "'" + String(value).replaceAll("'", "''") + "'";

export const json = (value, fallback = {}) => {
  try { return typeof value === "string" ? JSON.parse(value) : value || fallback; } catch { return fallback; }
};

export const desktopTime = (value) => (typeof value === "number" ? value : Date.parse(value) || 0);
export const hermesTime = (value) => toEpochMs(value);

export const modelName = (value) => {
  const m = json(value, value);
  return typeof m === "string" ? m : m?.modelID || m?.id || "";
};

export async function desktopQuery(db, sql) {
  return querySqliteRowsStrict(db, sql, { timeout: 10000, maxBuffer: 64 << 20, transaction: true });
}

export async function tableColumns(db, table) {
  const rows = await desktopQuery(db, `PRAGMA table_info(${table})`);
  return new Set(rows.map((r) => String(r.name || "").trim()).filter(Boolean));
}

export function normalizeTrackedSet(trackedSids) {
  if (!trackedSids) return new Set();
  return trackedSids instanceof Set ? trackedSids : new Set(trackedSids);
}

export function trackedSqlClause(col, trackedSet) {
  if (!trackedSet || !trackedSet.size) return "";
  if (trackedSet.size > 500) return " OR 1=1";
  return ` OR ${col} IN (${[...trackedSet].map(quote).join(",")})`;
}

const DELEGATED_ID_KEYS = new Set([
  "threadId", "thread_id",
  "nativeThreadId", "native_thread_id",
  "nativeId", "native_id",
  "sessionId", "session_id",
  "sdkSessionId", "sdk_session_id",
  "providerSessionId", "provider_session_id",
  "providerThreadId", "provider_thread_id",
  "conversationId", "conversation_id",
  "agentSessionId", "agent_session_id",
  "acpSessionId", "acp_session_id",
  "codexThreadId", "claudeSessionId",
]);

export function decodeTail(raw) {
  try { return decodeURIComponent(raw); } catch { return raw; }
}

function isDelegatedPlaceholder(value) {
  const s = String(value || "").trim();
  if (!s || s === "shared") return true;
  if (s.startsWith("provider-session:provider-instance:")) return true;
  const nativeIdx = s.lastIndexOf(":native-thread:");
  const rawTail = nativeIdx >= 0 ? s.slice(nativeIdx + ":native-thread:".length).trim() : s;
  const tail = decodeTail(rawTail).trim();
  return !tail || tail === "shared" || /^pending(?:$|[.:_-])/i.test(tail);
}

export function extractDelegatedCandidates(raw) {
  const s = String(raw || "").trim();
  if (isDelegatedPlaceholder(s)) return [];
  const nativeIdx = s.lastIndexOf(":native-thread:");
  if (nativeIdx >= 0) {
    const decoded = decodeTail(s.slice(nativeIdx + ":native-thread:".length).trim()).trim();
    if (decoded && !isDelegatedPlaceholder(decoded) && decoded !== s) return [decoded, s];
  }
  return [s];
}

export function extractDelegatedIdsFromObj(obj, depth = 0, out = []) {
  if (!obj || typeof obj !== "object" || depth > 5) return out;
  if (Array.isArray(obj)) {
    for (const item of obj) extractDelegatedIdsFromObj(item, depth + 1, out);
    return out;
  }
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "string") {
      if (DELEGATED_ID_KEYS.has(key) && val.trim()) out.push(val.trim());
    } else if (val && typeof val === "object") {
      extractDelegatedIdsFromObj(val, depth + 1, out);
    }
  }
  return out;
}

export function accumulateTurnUsage(byKey, key, { out = 0, fresh = 0, cached = 0, model = "", completedAt = 0 } = {}) {
  if (!key) return;
  const cur = byKey.get(key) || { out: 0, fresh: 0, cached: 0, model: "", completedAt: 0 };
  cur.out += Number(out) || 0;
  cur.fresh += Number(fresh) || 0;
  cur.cached += Number(cached) || 0;
  if (model) cur.model = String(model);
  if (completedAt > cur.completedAt) cur.completedAt = completedAt;
  byKey.set(key, cur);
}

async function openCodeTables(db) {
  const tables = await desktopQuery(db, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session_v2','session_message','session_part','session','message','part')");
  const names = new Set((tables || []).map((t) => t.name));
  if (names.has("session_v2") && names.has("session_message") && names.has("session_part")) {
    return ["session_v2", "session_message", "session_part"];
  }
  if (names.has("session") && names.has("message") && names.has("part")) {
    return ["session", "message", "part"];
  }
  return null;
}

export async function openCodeSqliteSessions(db, since = 0, trackedSids = null) {
  const tracked = trackedSids instanceof Set ? trackedSids : normalizeTrackedSet(trackedSids);
  const tables = await openCodeTables(db);
  if (!tables) return [];
  const [table, message, part] = tables;
  const cols = await tableColumns(db, table);
  const hasTimeArch = cols.has("time_archived");
  const floor = Math.max(0, Math.floor(since || 0));
  const actExpr = hasTimeArch
    ? `max(time_updated, coalesce(time_archived, 0), coalesce((SELECT max(time_updated) FROM ${message} m WHERE m.session_id=${table}.id),0), coalesce((SELECT max(time_updated) FROM ${part} p WHERE p.session_id=${table}.id),0))`
    : `max(time_updated, coalesce((SELECT max(time_updated) FROM ${message} m WHERE m.session_id=${table}.id),0), coalesce((SELECT max(time_updated) FROM ${part} p WHERE p.session_id=${table}.id),0))`;
  const revExpr = hasTimeArch ? `(${actExpr} + CASE WHEN coalesce(time_archived, 0) > 0 THEN 1000000 ELSE 0 END)` : actExpr;
  const rows = await desktopQuery(db, `SELECT *, ${revExpr} AS revision FROM ${table} WHERE (${actExpr} >= ${floor}${trackedSqlClause(`${table}.id`, tracked)})`);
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

export function normalizeDesktopRows(rows, { stripUserText = null } = {}) {
  return rows.flatMap((row) => {
    const d = json(row.data);
    const role = row.role || d.role || d.type;
    if (!["user", "assistant"].includes(role)) return [];
    const parts = json(row.parts, []);
    const content = parts.length ? parts : d.content || [];
    const rawText = typeof d.text === "string"
      ? d.text
      : (Array.isArray(content) ? content : [])
          .filter((p) => p.type === "text" && !p.synthetic && !p.ignored)
          .map((p) => p.text || "")
          .join("\n");
    const text = role === "user" && typeof stripUserText === "function" ? stripUserText(rawText) : rawText;
    const tool = [...(Array.isArray(content) ? content : []), ...(d.tools || [])].filter((p) => p.type === "tool" || p.name).at(-1);
    const tokens = d.tokens;
    const completed = desktopTime(d.completedAt || d.time?.completed);
    // TeleAgent writes `tool_calls` while older OpenCode writes `tool-calls`; check finish before completed.
    const finish = String(d.finish || "").replace(/_/g, "-");
    const lastActivity = Math.max(desktopTime(row.updated), Number(row.partUpdated) || 0, completed || 0);
    const active = Date.now() - lastActivity <= TOOL_LOOP_IDLE_MIN * 60000;
    const state = role === "user"
      ? "run"
      : row.status === "failed" || d.error
        ? "error"
        : row.status === "interrupted"
          ? "wait"
          : finish === "tool-calls"
            ? (active ? "run" : "wait")
            : completed || finish
              ? "wait"
              : active
                ? "run"
                : "wait";
    return [{
      id: row.id,
      role,
      text,
      at: desktopTime(d.timestamp || d.time?.created || row.created),
      end: completed,
      updated: row.updated,
      state,
      step: state === "run" ? tool?.name || tool?.tool || "" : "",
      error: d.error ? JSON.stringify(d.error).slice(0, 200) : "",
      model: modelName(d.model || d.modelID),
      out: Number(tokens?.output) || 0,
      fresh: (Number(tokens?.input) || 0) + (Number(tokens?.cache?.write) || 0),
      cached: Number(tokens?.cache?.read) || 0,
    }];
  });
}

export async function openCodeSqliteMessages(db, sid, { stripUserText = null } = {}) {
  const tables = await openCodeTables(db);
  if (!tables) return [];
  const [, message, part] = tables;
  const v2 = message === "session_message";
  const rows = await desktopQuery(db, `SELECT m.id,m.data,${v2 ? "m.type" : "''"} AS role,m.time_created AS created,m.time_updated AS updated,
    (SELECT json_group_array(json(p.data)) FROM (SELECT data FROM ${part} WHERE message_id=m.id ORDER BY ${v2 ? "ordinal" : "id"}) p) AS parts,
    (SELECT MAX(time_updated) FROM ${part} WHERE message_id=m.id) AS partUpdated
    FROM ${message} m WHERE m.session_id=${quote(sid)} ORDER BY ${v2 ? "m.seq" : "m.time_created,m.id"}`);
  return normalizeDesktopRows(rows, { stripUserText });
}
