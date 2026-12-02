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

export function isDelegatedPlaceholder(value) {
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
