// MiniMax (Mavis) desktop/CLI/ACP SQLite session adapter.
import {
  accumulateTurnUsage,
  desktopQuery,
  desktopTime,
  json,
  modelName,
  quote,
  trackedSqlClause,
} from "./sqlite-session-helpers.js";
import { safeNonNegFinite } from "./transcript-usage-core.js";

function extractMinimaxText(d) {
  if (!d || typeof d !== "object") return "";
  if (typeof d.msg_content === "string") return d.msg_content;
  if (typeof d.text === "string") return d.text;
  if (typeof d.content === "string") return d.content;
  if (Array.isArray(d.content)) {
    return d.content
      .filter((p) => p && (p.type === "text" || p.type === "output_text" || p.type === "input_text") && !p.synthetic && !p.ignored)
      .map((p) => p.text || "")
      .join("\n");
  }
  return "";
}

function extractMinimaxTool(d) {
  if (!d || typeof d !== "object") return "";
  const calls = Array.isArray(d.tool_calls) ? d.tool_calls : [];
  if (calls.length) {
    const last = calls[calls.length - 1];
    return last?.function?.name || last?.name || last?.tool_name || "";
  }
  if (Array.isArray(d.content)) {
    const last = d.content.filter((p) => p && (p.type === "tool_use" || p.type === "tool" || p.name)).at(-1);
    return last?.name || last?.tool || "";
  }
  return "";
}

export async function minimaxSessions(db, sinceMs, tracked) {
  const rows = await desktopQuery(db, `SELECT s.session_id AS sid,
    COALESCE(s.title, '') AS title,
    COALESCE(NULLIF(s.workspace_dir, ''), NULLIF(s.project_workspace_dir, ''), (SELECT p.workspace_dir FROM local_runtime_projects p WHERE p.project_id = s.project_id LIMIT 1), '') AS cwd,
    COALESCE(s.parent_session_id, '') AS parentSid,
    COALESCE((SELECT t.model FROM local_runtime_token_usage t WHERE t.session_id = s.session_id AND COALESCE(t.model, '') <> '' ORDER BY t.ts DESC, t.id DESC LIMIT 1), '') AS model,
    COALESCE(s.runtime, '') AS runtime,
    COALESCE(s.session_type, '') AS sessionType,
    COALESCE(s.status, '') AS status,
    COALESCE(s.archived, 0) AS archived,
    COALESCE(s.created_at_ms, 0) AS startedAt,
    COALESCE(s.updated_at_ms, s.created_at_ms, 0) AS updatedAt,
    COALESCE(s.error_message, '') AS errorMessage,
    COALESCE((SELECT SUM(t.output_tokens) FROM local_runtime_token_usage t WHERE t.session_id = s.session_id), 0) AS outputTokens,
    COALESCE((SELECT SUM(t.input_tokens + t.cache_write_tokens) FROM local_runtime_token_usage t WHERE t.session_id = s.session_id), 0) AS freshTokens,
    COALESCE((SELECT SUM(t.cache_read_tokens) FROM local_runtime_token_usage t WHERE t.session_id = s.session_id), 0) AS cacheReadTokens,
    MAX(
      COALESCE(s.updated_at_ms, 0),
      COALESCE(s.created_at_ms, 0),
      COALESCE((SELECT MAX(m.created_at_ms) FROM local_runtime_message_rows m WHERE m.session_id = s.session_id), 0),
      COALESCE((SELECT MAX(t.ts) FROM local_runtime_token_usage t WHERE t.session_id = s.session_id), 0)
    ) + COALESCE((SELECT COUNT(*) FROM local_runtime_message_rows m WHERE m.session_id = s.session_id), 0)
      + COALESCE((SELECT SUM(t.output_tokens) FROM local_runtime_token_usage t WHERE t.session_id = s.session_id), 0)
      + COALESCE(s.archived, 0) * 1000000 AS revision
    FROM local_runtime_sessions s
    WHERE COALESCE(s.visibility, 'visible') != 'hidden'
      AND (MAX(
        COALESCE(s.updated_at_ms, 0),
        COALESCE(s.created_at_ms, 0),
        COALESCE((SELECT MAX(m.created_at_ms) FROM local_runtime_message_rows m WHERE m.session_id = s.session_id), 0),
        COALESCE((SELECT MAX(t.ts) FROM local_runtime_token_usage t WHERE t.session_id = s.session_id), 0)
      ) >= ${sinceMs}${trackedSqlClause("s.session_id", tracked)})`);
  return rows.map((s) => {
    const startedAt = desktopTime(s.startedAt);
    const updatedAt = desktopTime(s.updatedAt) || startedAt;
    const rt = `${s.runtime || ""} ${s.sessionType || ""}`;
    const status = String(s.status || "");
    const state = /run|busy|stream|working|pending|active/i.test(status)
      ? "run"
      : /error|fail/i.test(status) || s.errorMessage
        ? "error"
        : /cancel|abort/i.test(status)
          ? "cancelled"
          : "";
    return {
      sid: s.sid,
      title: s.title || "",
      cwd: s.cwd || "",
      parentSid: s.parentSid || "",
      model: s.model || "",
      app: /\bacp\b/i.test(rt) ? "acp" : /\bcli\b/i.test(rt) ? "cli" : "desktop",
      startedAt,
      updatedAt,
      revision: Number(s.revision) || updatedAt,
      archived: !!s.archived,
      state,
      out: safeNonNegFinite(s.outputTokens),
      fresh: safeNonNegFinite(s.freshTokens),
      cached: safeNonNegFinite(s.cacheReadTokens),
    };
  });
}

export async function minimaxMessages(db, sid) {
  let rows = await desktopQuery(db, `SELECT id, msg_id AS msgId, role, turn_id AS turnId, created_at_ms AS created, data_json AS data FROM local_runtime_message_rows WHERE session_id=${quote(sid)} ORDER BY id`);
  if (!rows.length) {
    const legacy = await desktopQuery(db, `SELECT display_messages_json AS display FROM local_runtime_messages WHERE session_id=${quote(sid)} LIMIT 1`);
    const arr = legacy.length ? json(legacy[0].display, []) : [];
    if (Array.isArray(arr)) {
      rows = arr.map((item, idx) => ({
        id: item?.msg_id || `legacy-${idx + 1}`,
        msgId: item?.msg_id || `legacy-${idx + 1}`,
        role: item?.role || "",
        turnId: item?.turn_id || item?.turnId || "",
        created: item?.timestamp || item?.created_at || 0,
        data: item,
      }));
    }
  }
  const tokenRows = await desktopQuery(db, `SELECT turn_id AS turnId, model, ts, input_tokens AS inputTokens, output_tokens AS outputTokens, cache_read_tokens AS cacheReadTokens, cache_write_tokens AS cacheWriteTokens FROM local_runtime_token_usage WHERE session_id=${quote(sid)} ORDER BY ts, id`);
  const usageByTurn = new Map();
  for (const t of tokenRows) {
    accumulateTurnUsage(usageByTurn, String(t.turnId || ""), {
      out: safeNonNegFinite(t.outputTokens),
      fresh: safeNonNegFinite(t.inputTokens) + safeNonNegFinite(t.cacheWriteTokens),
      cached: safeNonNegFinite(t.cacheReadTokens),
      model: t.model ? String(t.model) : "",
    });
  }
  const parsed = [];
  const lastAssistantByTurn = new Map();
  for (const row of rows) {
    const d = json(row.data);
    const rawRole = String(row.role || d.role || "").toLowerCase();
    const role = rawRole === "human" ? "user" : rawRole === "model" ? "assistant" : rawRole;
    if (role !== "user" && role !== "assistant") continue;
    const turnId = String(row.turnId || d.turn_id || d.turnId || "");
    const idx = parsed.length;
    parsed.push({ row, d, role, turnId });
    if (role === "assistant" && turnId) lastAssistantByTurn.set(turnId, idx);
  }
  return parsed.map(({ row, d, role, turnId }, idx) => {
    const text = extractMinimaxText(d);
    const tool = extractMinimaxTool(d);
    const finish = String(d.finish_reason || d.finishReason || "");
    const at = desktopTime(d.timestamp || d.created_at || row.created);
    const state = role === "user"
      ? "run"
      : finish === "error" || d.error
        ? "error"
        : finish === "tool_calls" || finish === "toolUse"
          ? "run"
          : "wait";
    const inlineUsage = d.usage && typeof d.usage === "object" ? d.usage : null;
    const turnUsage = role === "assistant" && turnId && lastAssistantByTurn.get(turnId) === idx ? usageByTurn.get(turnId) : null;
    const out = inlineUsage
      ? safeNonNegFinite(inlineUsage.output_tokens ?? inlineUsage.outputTokens)
      : safeNonNegFinite(turnUsage?.out);
    const fresh = inlineUsage
      ? safeNonNegFinite(inlineUsage.input_tokens ?? inlineUsage.inputTokens) + safeNonNegFinite(inlineUsage.cache_write_tokens ?? inlineUsage.cacheWriteTokens)
      : safeNonNegFinite(turnUsage?.fresh);
    const cached = inlineUsage
      ? safeNonNegFinite(inlineUsage.cache_read_tokens ?? inlineUsage.cacheReadTokens)
      : safeNonNegFinite(turnUsage?.cached);
    const model = modelName(d.model || d.modelID) || turnUsage?.model || "";
    const errText = d.error ? (typeof d.error === "string" ? d.error : JSON.stringify(d.error)).slice(0, 200) : "";
    return {
      id: row.msgId || row.id,
      role,
      text,
      at,
      end: state === "wait" ? at : 0,
      updated: at,
      state,
      step: state === "run" ? tool : "",
      error: errText,
      model,
      out,
      fresh,
      cached,
    };
  });
}
