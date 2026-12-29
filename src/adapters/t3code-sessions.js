// T3 Code (orchestration v1/v2) desktop SQLite adapter.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { norm } from "../host/session-paths.js";
import { safeNonNegFinite } from "./transcript-usage-core.js";
import {
  accumulateTurnUsage,
  desktopQuery,
  desktopTime,
  extractDelegatedCandidates,
  extractDelegatedIdsFromObj,
  json,
  quote,
  tableColumns,
} from "./sqlite-session-helpers.js";

export const t3CodeDataDir = () => {
  if (process.env.T3_DATA_DIR) return norm(process.env.T3_DATA_DIR);
  if (process.env.T3_STATE_DIR) return norm(process.env.T3_STATE_DIR);
  return path.join(os.homedir(), ".t3", "userdata");
};

function extractT3TurnUsage(payload) {
  const u = payload?.turnTokenUsage && typeof payload.turnTokenUsage === "object"
    ? payload.turnTokenUsage
    : null;
  if (!u) return { out: 0, fresh: 0, cached: 0 };
  const input = safeNonNegFinite(u.inputTokens);
  const cached = safeNonNegFinite(u.cachedInputTokens);
  const out = safeNonNegFinite(u.outputTokens);
  return { out, fresh: Math.max(0, input - cached), cached };
}

function mapT3RunState(status) {
  const s = String(status || "").toLowerCase();
  if (["queued", "preparing", "starting", "running", "waiting"].includes(s)) return "run";
  if (s === "failed" || s === "error") return "error";
  if (s === "cancelled" || s === "canceled" || s === "interrupted") return "cancelled";
  return "";
}

async function t3CodeHasV2(db) {
  const tables = await desktopQuery(
    db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('orchestration_v2_projection_threads','projection_threads')",
  );
  return {
    hasV2: tables.some((t) => t.name === "orchestration_v2_projection_threads"),
    hasV1: tables.some((t) => t.name === "projection_threads"),
  };
}

// Collect underlying provider session/thread IDs launched by T3 Code so AutoLog
// records the work once under the T3 Code thread instead of duplicating it under
// the delegated provider (e.g. Codex / Claude Code).
export async function t3CodeDelegatedSids(db) {
  const out = new Map();
  if (!fs.existsSync(db)) return out;
  const targetTables = [
    "orchestration_v2_projection_threads",
    "orchestration_v2_projection_provider_threads",
    "orchestration_v2_projection_provider_sessions",
    "orchestration_v2_projection_provider_session_bindings",
    "orchestration_v2_projection_subagents",
    "provider_session_runtime",
    "projection_thread_sessions",
  ];
  const tables = await desktopQuery(
    db,
    `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${targetTables.map(quote).join(",")})`,
  );
  const names = new Set(tables.map((t) => t.name));
  const hasV2Threads = names.has("orchestration_v2_projection_threads");
  const add = (nativeId, threadId) => {
    const v = String(threadId || "").trim();
    if (!v) return;
    for (const k of extractDelegatedCandidates(nativeId)) {
      if (!k || k === v || k.startsWith("thread:") || k.startsWith("turn:")) continue;
      out.set(k, v);
    }
  };
  const collectFromRows = (rows, ownerFn, idKeys, jsonKeys) => {
    for (const r of rows) {
      const owner = ownerFn(r);
      if (!owner) continue;
      for (const k of idKeys) {
        if (r[k]) add(r[k], owner);
      }
      for (const jk of jsonKeys) {
        if (!r[jk]) continue;
        const parsed = json(r[jk], null);
        if (parsed) {
          for (const candidate of extractDelegatedIdsFromObj(parsed)) add(candidate, owner);
        }
      }
    }
  };
  const queryWithThreadFilter = async (table, alias, idCols, jsonCols) => {
    const cols = await tableColumns(db, table);
    const ownerCol = cols.has("thread_id") ? "thread_id" : cols.has("parent_thread_id") ? "parent_thread_id" : "";
    if (!ownerCol) return [];
    const presentIds = idCols.filter((c) => cols.has(c));
    const presentJsons = jsonCols.filter((c) => cols.has(c));
    if (!presentIds.length && !presentJsons.length) return [];
    const selectCols = [
      `${alias}.${ownerCol} AS ownerId`,
      ...(cols.has("thread_id") && ownerCol !== "thread_id" ? [`${alias}.thread_id AS threadId`] : []),
      ...(cols.has("parent_thread_id") && ownerCol !== "parent_thread_id" ? [`${alias}.parent_thread_id AS parentThreadId`] : []),
      ...presentIds.map((c) => `${alias}.${c} AS ${c}`),
      ...presentJsons.map((c) => `${alias}.${c} AS ${c}`),
    ];
    const conds = [`${alias}.${ownerCol} IS NOT NULL`];
    if (cols.has("deleted_at")) conds.push(`${alias}.deleted_at IS NULL`);
    let joinSql = "";
    if (hasV2Threads && cols.has("thread_id")) {
      joinSql = ` LEFT JOIN orchestration_v2_projection_threads t ON t.thread_id = ${alias}.thread_id`;
      conds.push("(t.thread_id IS NULL OR t.deleted_at IS NULL)");
    }
    return desktopQuery(db, `SELECT ${selectCols.join(", ")} FROM ${table} ${alias}${joinSql} WHERE ${conds.join(" AND ")}`);
  };

  const specs = [
    [
      "orchestration_v2_projection_provider_threads", "pt",
      ["provider_thread_id", "provider_session_id", "native_id", "native_thread_id"],
      ["payload_json", "resume_cursor_json", "runtime_payload_json"],
      (r) => r.ownerId,
    ],
    [
      "orchestration_v2_projection_provider_sessions", "ps",
      ["provider_session_id", "provider_thread_id", "native_id", "native_thread_id", "external_session_id"],
      ["payload_json", "resume_cursor_json", "runtime_payload_json"],
      (r) => r.ownerId,
    ],
    [
      "orchestration_v2_projection_provider_session_bindings", "pb",
      ["provider_session_id", "provider_thread_id", "external_session_id", "session_id", "native_id", "native_thread_id"],
      ["payload_json", "metadata_json"],
      (r) => r.ownerId,
    ],
    [
      "orchestration_v2_projection_subagents", "sa",
      ["subagent_thread_id", "provider_thread_id", "provider_session_id", "native_thread_id", "native_id"],
      ["payload_json", "resume_cursor_json"],
      (r) => r.parentThreadId || r.ownerId,
    ],
    [
      "provider_session_runtime", "pr",
      ["provider_session_id", "provider_thread_id"],
      ["resume_cursor_json", "runtime_payload_json", "payload_json"],
      (r) => r.ownerId,
    ],
    [
      "projection_thread_sessions", "pts",
      ["provider_session_id", "provider_thread_id"],
      ["resume_cursor_json", "runtime_payload_json", "payload_json"],
      (r) => r.ownerId,
    ],
  ];
  for (const [table, alias, idCols, jsonCols, ownerFn] of specs) {
    if (!names.has(table)) continue;
    const rows = await queryWithThreadFilter(table, alias, idCols, jsonCols);
    collectFromRows(rows, ownerFn, idCols, jsonCols);
  }
  return out;
}

export async function t3CodeSessions(db, sinceMs, tracked) {
  const { hasV2, hasV1 } = await t3CodeHasV2(db);
  if (hasV2) {
    const rows = await desktopQuery(db, `SELECT t.thread_id AS sid,
      COALESCE(t.title, '') AS title,
      COALESCE(NULLIF(json_extract(t.payload_json, '$.worktreePath'), ''), p.workspace_root, '') AS cwd,
      CASE WHEN json_extract(t.payload_json, '$.lineage.relationshipToParent') = 'subagent'
        THEN COALESCE(json_extract(t.payload_json, '$.lineage.parentThreadId'), '')
        ELSE '' END AS parentSid,
      COALESCE(
        (SELECT json_extract(pt.payload_json, '$.model') FROM orchestration_v2_projection_provider_turns pt
          WHERE pt.thread_id = t.thread_id AND COALESCE(json_extract(pt.payload_json, '$.model'), '') <> ''
          ORDER BY pt.ordinal DESC LIMIT 1),
        (SELECT json_extract(r.payload_json, '$.modelSelection.model') FROM orchestration_v2_projection_runs r
          WHERE r.thread_id = t.thread_id AND COALESCE(json_extract(r.payload_json, '$.modelSelection.model'), '') <> ''
          ORDER BY r.ordinal DESC LIMIT 1),
        json_extract(t.payload_json, '$.modelSelection.model'),
        ''
      ) AS model,
      COALESCE((SELECT r.status FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id ORDER BY r.ordinal DESC LIMIT 1), '') AS runStatus,
      t.created_at AS startedAt,
      t.updated_at AS updatedAt,
      t.archived_at AS archivedAt,
      t.deleted_at AS deletedAt,
      COALESCE((SELECT MAX(m.updated_at) FROM orchestration_v2_projection_messages m WHERE m.thread_id = t.thread_id), '') AS lastMsgAt,
      COALESCE((SELECT MAX(COALESCE(r.completed_at, r.requested_at)) FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id), '') AS lastRunAt,
      COALESCE((SELECT COUNT(*) FROM orchestration_v2_projection_messages m WHERE m.thread_id = t.thread_id), 0) AS msgCount,
      COALESCE((SELECT COUNT(*) FROM orchestration_v2_projection_runs r WHERE r.thread_id = t.thread_id), 0) AS runCount,
      COALESCE((SELECT SUM(COALESCE(json_extract(pt.payload_json, '$.turnTokenUsage.outputTokens'), 0)) FROM orchestration_v2_projection_provider_turns pt WHERE pt.thread_id = t.thread_id), 0) AS outTokens,
      COALESCE((SELECT SUM(MAX(0, COALESCE(json_extract(pt.payload_json, '$.turnTokenUsage.inputTokens'), 0) - COALESCE(json_extract(pt.payload_json, '$.turnTokenUsage.cachedInputTokens'), 0))) FROM orchestration_v2_projection_provider_turns pt WHERE pt.thread_id = t.thread_id), 0) AS freshTokens,
      COALESCE((SELECT SUM(COALESCE(json_extract(pt.payload_json, '$.turnTokenUsage.cachedInputTokens'), 0)) FROM orchestration_v2_projection_provider_turns pt WHERE pt.thread_id = t.thread_id), 0) AS cachedTokens
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id`);
    return rows.reduce((acc, s) => {
      const startedAt = desktopTime(s.startedAt);
      const updatedAt = Math.max(desktopTime(s.updatedAt), desktopTime(s.lastMsgAt), desktopTime(s.lastRunAt), startedAt);
      const archivedAt = desktopTime(s.archivedAt);
      const archived = Boolean(s.archivedAt);
      const deletedAt = s.deletedAt ? desktopTime(s.deletedAt) || 1 : 0;
      if (!deletedAt && Math.max(updatedAt, archivedAt) < sinceMs && !tracked.has(s.sid)) return acc;
      const out = safeNonNegFinite(s.outTokens);
      const fresh = safeNonNegFinite(s.freshTokens);
      const cached = safeNonNegFinite(s.cachedTokens);
      const rawTitle = String(s.title || "").trim();
      acc.push({
        sid: s.sid,
        title: rawTitle === "New thread" ? "" : rawTitle,
        cwd: s.cwd || "",
        parentSid: s.parentSid || "",
        model: String(s.model || ""),
        app: "desktop",
        startedAt,
        updatedAt,
        revision: updatedAt + (Number(s.msgCount) || 0) + (Number(s.runCount) || 0) * 10 + out + (archived ? 1000000 : 0),
        archived,
        deletedAt,
        state: mapT3RunState(s.runStatus),
        out,
        fresh,
        cached,
      });
      return acc;
    }, []);
  }
  if (hasV1) {
    const rows = await desktopQuery(db, `SELECT t.thread_id AS sid,
      COALESCE(t.title, '') AS title,
      COALESCE(NULLIF(t.worktree_path, ''), p.workspace_root, '') AS cwd,
      COALESCE(json_extract(t.model_selection_json, '$.model'), '') AS model,
      COALESCE(s.status, '') AS runStatus,
      t.created_at AS startedAt,
      t.updated_at AS updatedAt,
      t.archived_at AS archivedAt,
      t.deleted_at AS deletedAt,
      COALESCE((SELECT MAX(m.updated_at) FROM projection_thread_messages m WHERE m.thread_id = t.thread_id), '') AS lastMsgAt,
      COALESCE((SELECT COUNT(*) FROM projection_thread_messages m WHERE m.thread_id = t.thread_id), 0) AS msgCount
      FROM projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      LEFT JOIN projection_thread_sessions s ON s.thread_id = t.thread_id`);
    return rows.reduce((acc, s) => {
      const startedAt = desktopTime(s.startedAt);
      const updatedAt = Math.max(desktopTime(s.updatedAt), desktopTime(s.lastMsgAt), startedAt);
      const archivedAt = desktopTime(s.archivedAt);
      const archived = Boolean(s.archivedAt);
      const deletedAt = s.deletedAt ? desktopTime(s.deletedAt) || 1 : 0;
      if (!deletedAt && Math.max(updatedAt, archivedAt) < sinceMs && !tracked.has(s.sid)) return acc;
      const rawTitle = String(s.title || "").trim();
      acc.push({
        sid: s.sid,
        title: rawTitle === "New thread" ? "" : rawTitle,
        cwd: s.cwd || "",
        parentSid: "",
        model: String(s.model || ""),
        app: "desktop",
        startedAt,
        updatedAt,
        revision: updatedAt + (Number(s.msgCount) || 0) + (archived ? 1000000 : 0),
        archived,
        deletedAt,
        state: mapT3RunState(s.runStatus),
        out: 0,
        fresh: 0,
        cached: 0,
      });
      return acc;
    }, []);
  }
  return [];
}

export async function t3CodeMessages(db, sid) {
  const { hasV2, hasV1 } = await t3CodeHasV2(db);
  if (hasV2) {
    const rows = await desktopQuery(db, `SELECT message_id AS id, run_id AS runId, role, streaming, created_at AS created, updated_at AS updated, payload_json AS payload, search_text AS searchText FROM orchestration_v2_projection_messages WHERE thread_id=${quote(sid)} ORDER BY created_at, message_id`);
    const runRows = await desktopQuery(db, `SELECT run_id AS runId, status, completed_at AS completedAt, payload_json AS payload FROM orchestration_v2_projection_runs WHERE thread_id=${quote(sid)} ORDER BY ordinal`);
    const turnRows = await desktopQuery(db, `SELECT pt.provider_turn_id AS turnId, a.run_id AS runId, pt.status, pt.completed_at AS completedAt, pt.payload_json AS payload FROM orchestration_v2_projection_provider_turns pt LEFT JOIN orchestration_v2_projection_run_attempts a ON a.attempt_id = pt.run_attempt_id WHERE pt.thread_id=${quote(sid)} ORDER BY pt.ordinal`);

    const runMeta = new Map();
    for (const r of runRows) {
      const p = json(r.payload);
      runMeta.set(String(r.runId || ""), {
        status: String(r.status || ""),
        model: String(p?.modelSelection?.model || ""),
        completedAt: desktopTime(r.completedAt || p?.completedAt),
      });
    }

    const usageByRun = new Map();
    for (const t of turnRows) {
      const key = String(t.runId || "");
      if (!key) continue;
      const p = json(t.payload);
      const u = extractT3TurnUsage(p);
      accumulateTurnUsage(usageByRun, key, {
        ...u,
        model: p?.model ? String(p.model) : "",
        completedAt: desktopTime(t.completedAt || p?.completedAt),
      });
    }

    const parsed = [];
    const lastAssistantByRun = new Map();
    for (const row of rows) {
      const p = json(row.payload);
      const role = String(row.role || p.role || "").toLowerCase();
      if (role !== "user" && role !== "assistant") continue;
      if (role === "user" && p.createdBy && p.createdBy !== "user") continue;
      const runId = String(row.runId || p.runId || "");
      const idx = parsed.length;
      parsed.push({ row, p, role, runId });
      if (role === "assistant" && runId) lastAssistantByRun.set(runId, idx);
    }

    return parsed.map(({ row, p, role, runId }, idx) => {
      const text = typeof p.text === "string" ? p.text : String(row.searchText || "");
      const at = desktopTime(p.createdAt || row.created);
      const updated = desktopTime(p.updatedAt || row.updated) || at;
      const rInfo = runId ? runMeta.get(runId) : null;
      const tInfo = role === "assistant" && runId && lastAssistantByRun.get(runId) === idx ? usageByRun.get(runId) : null;
      const streaming = Boolean(row.streaming || p.streaming);
      const runState = mapT3RunState(rInfo?.status);
      const state = role === "user"
        ? "run"
        : streaming
          ? "run"
          : runState === "error"
            ? "error"
            : "wait";
      const end = state === "wait" ? (tInfo?.completedAt || rInfo?.completedAt || updated || at) : 0;
      const model = tInfo?.model || rInfo?.model || "";
      return {
        id: row.id,
        role,
        text,
        at,
        end,
        updated,
        state,
        step: "",
        error: state === "error" ? (String(p.error || rInfo?.status || "failed")).slice(0, 200) : "",
        model,
        out: safeNonNegFinite(tInfo?.out),
        fresh: safeNonNegFinite(tInfo?.fresh),
        cached: safeNonNegFinite(tInfo?.cached),
      };
    });
  }
  if (hasV1) {
    const rows = await desktopQuery(db, `SELECT message_id AS id, role, text, is_streaming AS streaming, created_at AS created, updated_at AS updated FROM projection_thread_messages WHERE thread_id=${quote(sid)} ORDER BY created_at, message_id`);
    return rows.flatMap((row) => {
      const role = String(row.role || "").toLowerCase();
      if (role !== "user" && role !== "assistant") return [];
      const at = desktopTime(row.created);
      const updated = desktopTime(row.updated) || at;
      const state = role === "user" || row.streaming ? "run" : "wait";
      return [{
        id: row.id,
        role,
        text: String(row.text || ""),
        at,
        end: state === "wait" ? updated : 0,
        updated,
        state,
        step: "",
        error: "",
        model: "",
        out: 0,
        fresh: 0,
        cached: 0,
      }];
    });
  }
  return [];
}
