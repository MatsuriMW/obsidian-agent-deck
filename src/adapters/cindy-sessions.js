import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { osUserDataDir, uniqResolved } from "../infra/platform.js";
import { safeNonNegFinite } from "./transcript-usage-core.js";
import {
  TOOL_LOOP_IDLE_MIN,
  desktopQuery,
  desktopTime,
  extractDelegatedCandidates,
  json,
  quote,
  tableColumns,
} from "./sqlite-session-helpers.js";

const DEFAULT_CINDY_APP_DIRS = ["Cindy", "CindyGlobal", "xdt-maker"];
const CINDY_DB_FILE_RE = /^(?:cindy|xdt-maker)-.+\.db$/i;
const CINDY_CITATION_RE = /\uE200cite(?:\uE202[^\uE201]*)?(?:\uE201|$)/g;
const CINDY_STOP_TOKENS_ONLY_RE = /^(?:\s*(?:<\|endoftext\|>|<\|eot_id\|>|<\|im_end\|>|<\|eos\|>))+\s*$/;

/**
 * Locate Electron userData directories used by Cindy (CN, Global, and legacy xdt-maker).
 * When CINDY_DATA_DIR or XDT_USER_DATA_DIR is set, returns only those explicit directories
 * so test suites remain isolated from host state.
 */
export function cindyDataDirs(opts = {}) {
  const env = opts.env ?? process.env;
  const platform = opts.platform ?? process.platform;
  const home = opts.homeDir ?? os.homedir();

  const explicit = [env?.CINDY_DATA_DIR, env?.XDT_USER_DATA_DIR].filter((v) => String(v || "").trim());
  if (explicit.length > 0) return uniqResolved(explicit);

  const baseDir = osUserDataDir({ homeDir: home, platform, env });

  return uniqResolved(DEFAULT_CINDY_APP_DIRS.map((name) => path.join(baseDir, name)));
}

/**
 * Discover Cindy SQLite database files across configured Electron userData directories.
 */
export function cindyDatabases(opts = {}) {
  const out = [];
  const seen = new Set();
  for (const dir of cindyDataDirs(opts)) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    const matched = entries
      .filter((ent) => ent?.isFile?.() && CINDY_DB_FILE_RE.test(ent.name))
      .map((ent) => ent.name)
      .sort();
    for (const name of matched) {
      const fullPath = path.join(dir, name);
      if (seen.has(fullPath)) continue;
      seen.add(fullPath);
      out.push(fullPath);
    }
  }
  return out;
}

/**
 * Clean Cindy message prose by removing internal web citation markers and standalone
 * end-of-sequence stop tokens without altering ordinary prose that mentions them.
 */
export function cleanCindyText(raw) {
  let text = String(raw ?? "");
  if (!text) return "";
  text = text.replace(CINDY_CITATION_RE, "");
  if (CINDY_STOP_TOKENS_ONLY_RE.test(text)) return "";
  return text.trim();
}

function extractCindyRawText(raw) {
  if (raw == null) return { text: "", syntheticTrigger: false };
  let val = raw;
  if (typeof val === "string") {
    const trimmed = val.trim();
    if (!trimmed) return { text: "", syntheticTrigger: false };
    if (trimmed.startsWith("[UI_ACTION_TRIGGER]")) return { text: "", syntheticTrigger: true };
    if (trimmed.startsWith('"') || trimmed.startsWith("[") || trimmed.startsWith("{")) {
      try { val = JSON.parse(trimmed); } catch { return { text: cleanCindyText(raw), syntheticTrigger: false }; }
    } else {
      return { text: cleanCindyText(raw), syntheticTrigger: false };
    }
  }
  const collect = (node) => {
    if (typeof node === "string") return node;
    if (Array.isArray(node)) {
      return node
        .filter((p) => p && (p.type === "text" || p.type === "output_text" || p.type === "input_text") && !p.synthetic && !p.ignored)
        .map((p) => (typeof p.text === "string" ? p.text : ""))
        .join("\n");
    }
    if (node && typeof node === "object") {
      if (typeof node.text === "string") return node.text;
      if (typeof node.message === "string") return node.message;
      if (typeof node.error === "string") return node.error;
      if (typeof node.content === "string") return node.content;
      if (Array.isArray(node.content)) return collect(node.content);
    }
    return "";
  };
  const extracted = collect(val);
  if (extracted.trimStart().startsWith("[UI_ACTION_TRIGGER]")) {
    return { text: "", syntheticTrigger: true };
  }
  return { text: cleanCindyText(extracted), syntheticTrigger: false };
}

function cindyIsInternalCard(meta) {
  return Boolean(
    meta?.autoResume ||
    meta?.goalNotice ||
    meta?.scheduleSkip ||
    meta?.goalCompletion ||
    meta?.cindyMakeCompletion ||
    meta?.reviewRun
  );
}

function readCindyTokenNums(item) {
  return {
    input: safeNonNegFinite(item.inputTokens ?? item.input_tokens),
    output: safeNonNegFinite(item.outputTokens ?? item.output_tokens),
    cacheCreate: safeNonNegFinite(item.cacheCreateTokens ?? item.cacheCreationInputTokens ?? item.cache_creation_input_tokens),
    cacheRead: safeNonNegFinite(item.cacheReadTokens ?? item.cacheReadInputTokens ?? item.cache_read_input_tokens),
  };
}

function extractCindyUsage(obj, { includePerModel = false } = {}) {
  if (!obj || typeof obj !== "object") return { out: 0, fresh: 0, cached: 0, model: "" };
  const model = includePerModel
    ? String(obj.model || (Array.isArray(obj.models) ? obj.models[0] : "") || "").trim()
    : "";
  let { input, output, cacheCreate, cacheRead } = readCindyTokenNums(obj);
  if (includePerModel && input + output + cacheCreate + cacheRead === 0 && obj.perModelTokens && typeof obj.perModelTokens === "object") {
    const entries = Array.isArray(obj.perModelTokens) ? obj.perModelTokens : Object.values(obj.perModelTokens);
    for (const item of entries) {
      if (!item || typeof item !== "object") continue;
      const n = readCindyTokenNums(item);
      input += n.input;
      output += n.output;
      cacheCreate += n.cacheCreate;
      cacheRead += n.cacheRead;
    }
  }
  return { out: output, fresh: input + cacheCreate, cached: cacheRead, model };
}

// Collect underlying native session/thread IDs launched by Cindy so AutoLog
// and all UI surfaces track those sessions only under Cindy.
export async function cindyDelegatedSids(db) {
  const out = new Map();
  if (!fs.existsSync(db)) return out;
  const targetTables = ["sessions", "messages", "subagent_runs", "skill_usage_sources"];
  const tables = await desktopQuery(
    db,
    `SELECT name FROM sqlite_master WHERE type='table' AND name IN (${targetTables.map(quote).join(",")})`,
  );
  const names = new Set(tables.map((t) => t.name));
  if (!names.has("sessions")) return out;

  const sCols = await tableColumns(db, "sessions");
  const validConds = [];
  if (sCols.has("status")) validConds.push("(s.status IS NULL OR s.status != 'deleted')");
  if (sCols.has("deleted_at")) validConds.push("s.deleted_at IS NULL");
  if (sCols.has("hidden_at")) validConds.push("s.hidden_at IS NULL");
  const validWhere = validConds.length ? validConds.join(" AND ") : "1=1";

  const add = (nativeId, ownerSid) => {
    const v = String(ownerSid || "").trim();
    if (!v) return;
    for (const k of extractDelegatedCandidates(nativeId)) {
      if (!k || k === v) continue;
      out.set(k, v);
    }
  };

  if (sCols.has("sdk_session_id")) {
    const rows = await desktopQuery(db, `SELECT s.id AS sid, s.sdk_session_id AS sdkSid FROM sessions s WHERE ${validWhere} AND s.sdk_session_id IS NOT NULL AND s.sdk_session_id != ''`);
    for (const r of rows) add(r.sdkSid, r.sid);
  }

  if (names.has("messages")) {
    const mCols = await tableColumns(db, "messages");
    const mConds = [validWhere];
    if (mCols.has("rewind_at")) mConds.push("m.rewind_at IS NULL");
    const hasMeta = mCols.has("agent_meta");
    const hasRole = mCols.has("role");
    const hasContent = mCols.has("content");
    if (hasMeta || (hasRole && hasContent)) {
      const cols = [
        "m.session_id AS sid",
        hasRole ? "m.role AS role" : "'' AS role",
        hasMeta ? "m.agent_meta AS agentMeta" : "NULL AS agentMeta",
        hasContent ? "m.content AS content" : "NULL AS content",
      ];
      const filterClause = hasMeta && hasRole
        ? "(m.agent_meta IS NOT NULL OR m.role = 'agent_switch')"
        : hasMeta ? "m.agent_meta IS NOT NULL" : "m.role = 'agent_switch'";
      const rows = await desktopQuery(
        db,
        `SELECT ${cols.join(", ")} FROM messages m INNER JOIN sessions s ON s.id = m.session_id WHERE ${mConds.join(" AND ")} AND ${filterClause}`,
      );
      for (const r of rows) {
        if (r.agentMeta) {
          const meta = json(r.agentMeta, null);
          if (meta && typeof meta === "object") {
            add(meta.sdkSessionId, r.sid);
            add(meta.nativeForkAnchor?.sdkSessionId, r.sid);
            add(meta.failedSamplingAttempt?.threadId, r.sid);
          }
        }
        if (r.role === "agent_switch" && r.content) {
          const sw = json(r.content, null);
          if (sw && typeof sw === "object") {
            add(sw.fromSdkSessionId, r.sid);
            add(sw.toSdkSessionId, r.sid);
          }
        }
      }
    }
  }

  if (names.has("subagent_runs")) {
    const srCols = await tableColumns(db, "subagent_runs");
    if (srCols.has("provider_run_ids") && srCols.has("session_id")) {
      const srConds = [validWhere, "sr.provider_run_ids IS NOT NULL"];
      if (srCols.has("rewind_at")) srConds.push("sr.rewind_at IS NULL");
      if (srCols.has("deleted_at")) srConds.push("sr.deleted_at IS NULL");
      const rows = await desktopQuery(
        db,
        `SELECT sr.session_id AS sid, sr.provider_run_ids AS runIds FROM subagent_runs sr INNER JOIN sessions s ON s.id = sr.session_id WHERE ${srConds.join(" AND ")}`,
      );
      for (const r of rows) {
        const ids = json(r.runIds, []);
        if (Array.isArray(ids)) {
          for (const id of ids) add(id, r.sid);
        }
      }
    }
  }

  if (names.has("skill_usage_sources")) {
    const suCols = await tableColumns(db, "skill_usage_sources");
    if (suCols.has("sdk_session_id") && suCols.has("session_id")) {
      const rows = await desktopQuery(
        db,
        `SELECT su.session_id AS sid, su.sdk_session_id AS sdkSid FROM skill_usage_sources su INNER JOIN sessions s ON s.id = su.session_id WHERE ${validWhere} AND su.sdk_session_id IS NOT NULL AND su.sdk_session_id != ''`,
      );
      for (const r of rows) add(r.sdkSid, r.sid);
    }
  }

  return out;
}

export async function cindySessions(db, sinceMs, tracked) {
  const tables = await desktopQuery(
    db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('sessions','messages','orca_workers','orca_teams','bot_delegations')",
  );
  const names = new Set(tables.map((t) => t.name));
  if (!names.has("sessions")) return [];
  const sCols = await tableColumns(db, "sessions");
  const mCols = names.has("messages") ? await tableColumns(db, "messages") : new Set();
  const hasOrca = names.has("orca_workers") && names.has("orca_teams");
  const hasBot = names.has("bot_delegations");
  const colOr = (col, alias, fallback = "NULL") => (sCols.has(col) ? `s.${col} AS ${alias}` : `${fallback} AS ${alias}`);
  const msgFilter = mCols.has("rewind_at") ? "m.rewind_at IS NULL" : "1=1";
  const selectFields = [
    "s.id AS sid",
    colOr("title", "title", "''"),
    colOr("working_dir", "workingDir", "''"),
    colOr("project_dir", "projectDir", "''"),
    colOr("worktree_path", "worktreePath", "''"),
    colOr("model", "model", "''"),
    colOr("status", "status", "'active'"),
    colOr("created_at", "createdAt", "0"),
    colOr("updated_at", "updatedAt", "0"),
    colOr("deleted_at", "deletedAt", "NULL"),
    colOr("hidden_at", "hiddenAt", "NULL"),
    colOr("last_activity_at", "lastActivityAt", "0"),
    colOr("active_turn_started_at", "activeTurnStartedAt", "0"),
    colOr("last_turn_ended_at", "lastTurnEndedAt", "0"),
    names.has("messages")
      ? `(SELECT COUNT(*) FROM messages m WHERE m.session_id = s.id AND ${msgFilter}) AS msgCount`
      : "0 AS msgCount",
    names.has("messages") && mCols.has("created_at")
      ? `(SELECT MAX(m.created_at) FROM messages m WHERE m.session_id = s.id AND ${msgFilter}) AS lastMsgAt`
      : "0 AS lastMsgAt",
    hasOrca
      ? "(SELECT ot.lead_session_id FROM orca_workers ow INNER JOIN orca_teams ot ON ot.id = ow.team_id WHERE ow.session_id = s.id LIMIT 1) AS orcaParentSid"
      : "'' AS orcaParentSid",
    hasBot
      ? "(SELECT bd.parent_session_id FROM bot_delegations bd WHERE bd.child_session_id = s.id LIMIT 1) AS botParentSid"
      : "'' AS botParentSid",
  ];
  const rows = await desktopQuery(db, `SELECT ${selectFields.join(", ")} FROM sessions s`);
  return rows.map((s) => {
    const startedAt = desktopTime(s.createdAt);
    const activeStart = desktopTime(s.activeTurnStartedAt);
    const lastEnd = desktopTime(s.lastTurnEndedAt);
    const lastActivity = Math.max(desktopTime(s.lastActivityAt), desktopTime(s.lastMsgAt));
    const updatedAt = Math.max(desktopTime(s.updatedAt), lastActivity, lastEnd, activeStart, startedAt);
    const rawStatus = String(s.status || "").toLowerCase();
    const archived = rawStatus === "archived";
    const deletedAt = rawStatus === "deleted"
      ? (desktopTime(s.deletedAt) || updatedAt || Date.now())
      : (desktopTime(s.deletedAt) || desktopTime(s.hiddenAt) || 0);
    const rawTitle = String(s.title || "").trim();
    const title = rawTitle === "New Maker" ? "" : rawTitle;
    const cwd = String(s.worktreePath || s.projectDir || s.workingDir || "").trim();
    const rawParent = String(s.orcaParentSid || s.botParentSid || "").trim();
    const parentSid = rawParent && rawParent !== s.sid ? rawParent : "";
    const recentActive = activeStart > 0 && activeStart > lastEnd &&
      (Date.now() - Math.max(activeStart, lastActivity, updatedAt) <= TOOL_LOOP_IDLE_MIN * 60000);
    return {
      sid: s.sid,
      title,
      cwd,
      parentSid,
      model: String(s.model || "").trim(),
      app: "desktop",
      startedAt,
      updatedAt,
      revision: updatedAt + (Number(s.msgCount) || 0) + (archived ? 1000000 : 0) + (activeStart > lastEnd ? 1 : 0),
      archived,
      deletedAt,
      state: recentActive ? "run" : "",
      out: 0,
      fresh: 0,
      cached: 0,
    };
  }).filter((s) => s.deletedAt || s.updatedAt >= sinceMs || tracked.has(s.sid));
}

export async function cindyMessages(db, sid) {
  const tables = await desktopQuery(
    db,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('sessions','messages')",
  );
  const names = new Set(tables.map((t) => t.name));
  if (!names.has("messages")) return [];
  let sessModel = "";
  let sessActiveTurnStarted = 0;
  let sessLastTurnEnded = 0;
  if (names.has("sessions")) {
    const sCols = await tableColumns(db, "sessions");
    const sFields = [
      sCols.has("model") ? "model" : "'' AS model",
      sCols.has("active_turn_started_at") ? "active_turn_started_at AS activeTurnStartedAt" : "0 AS activeTurnStartedAt",
      sCols.has("last_turn_ended_at") ? "last_turn_ended_at AS lastTurnEndedAt" : "0 AS lastTurnEndedAt",
    ];
    const sRows = await desktopQuery(db, `SELECT ${sFields.join(", ")} FROM sessions WHERE id = ${quote(sid)} LIMIT 1`);
    if (sRows[0]) {
      sessModel = String(sRows[0].model || "").trim();
      sessActiveTurnStarted = desktopTime(sRows[0].activeTurnStartedAt);
      sessLastTurnEnded = desktopTime(sRows[0].lastTurnEndedAt);
    }
  }
  const mCols = await tableColumns(db, "messages");
  const mFields = [
    "id",
    mCols.has("role") ? "role" : "'user' AS role",
    mCols.has("content") ? "content" : "'' AS content",
    mCols.has("agent_meta") ? "agent_meta AS agentMeta" : "NULL AS agentMeta",
    mCols.has("created_at") ? "created_at AS created" : "0 AS created",
  ];
  const conds = [`session_id = ${quote(sid)}`];
  if (mCols.has("rewind_at")) conds.push("rewind_at IS NULL");
  const orderBy = mCols.has("created_at") ? "created_at ASC, rowid ASC" : "rowid ASC";
  const rows = await desktopQuery(db, `SELECT ${mFields.join(", ")} FROM messages WHERE ${conds.join(" AND ")} ORDER BY ${orderBy}`);
  if (!rows.length) return [];

  const turns = [];
  const currentTurn = () => {
    if (!turns.length) {
      turns.push({ userMsg: null, assistants: [], lastTool: "", lastToolAt: 0, hasInteractiveWait: false, turnError: null });
    }
    return turns[turns.length - 1];
  };

  for (const row of rows) {
    const meta = json(row.agentMeta, {});
    const at = desktopTime(row.created);
    const role = String(row.role || "").toLowerCase();

    if (role === "user") {
      if (cindyIsInternalCard(meta)) continue;
      const { text, syntheticTrigger } = extractCindyRawText(row.content);
      if (syntheticTrigger || !text) continue;
      turns.push({
        userMsg: {
          id: row.id,
          role: "user",
          text,
          at,
          end: 0,
          updated: at,
          state: "run",
          step: "",
          error: "",
          model: String(meta?.model || sessModel || "").trim(),
          out: 0,
          fresh: 0,
          cached: 0,
        },
        assistants: [],
        lastTool: "",
        lastToolAt: 0,
        hasInteractiveWait: false,
        turnError: null,
      });
      continue;
    }

    const turn = currentTurn();
    if (role === "tool_use") {
      const toolObj = json(row.content, {});
      const toolName = String(toolObj?.toolName || toolObj?.name || toolObj?.tool || "").trim();
      if (toolName) {
        turn.lastTool = toolName;
        turn.lastToolAt = at;
      }
      continue;
    }
    if (role === "ask_user" || role === "plan_review") {
      turn.hasInteractiveWait = true;
      continue;
    }
    if (role === "error") {
      const errObj = json(row.content, row.content);
      if (errObj && typeof errObj === "object" && errObj.dismissed) continue;
      const { text } = extractCindyRawText(row.content);
      const errMsg = text || (typeof row.content === "string" ? row.content : JSON.stringify(row.content || "")).trim();
      if (errMsg) turn.turnError = { text: errMsg.slice(0, 200), at };
      continue;
    }
    if (role !== "assistant") continue;
    if (meta?.parentToolUseId || meta?.parent_tool_use_id || cindyIsInternalCard(meta)) continue;

    const { text, syntheticTrigger } = extractCindyRawText(row.content);
    if (syntheticTrigger) continue;

    turn.assistants.push({
      id: row.id,
      role: "assistant",
      text,
      at,
      meta,
      model: String(meta?.model || sessModel || "").trim(),
      out: 0,
      fresh: 0,
      cached: 0,
    });
  }

  const out = [];
  for (let ti = 0; ti < turns.length; ti++) {
    const turn = turns[ti];
    const isLastTurn = ti === turns.length - 1;
    if (turn.userMsg) {
      if (!turn.assistants.length && isLastTurn && turn.lastTool) {
        turn.userMsg.step = turn.lastTool;
      }
      out.push(turn.userMsg);
    }

    const tuCandidate = [...turn.assistants].reverse().find((a) => a.meta?.turnUsageDetails && typeof a.meta.turnUsageDetails === "object");
    if (tuCandidate) {
      const tuTokens = extractCindyUsage(tuCandidate.meta.turnUsageDetails, { includePerModel: true });
      const target = [...turn.assistants].reverse().find((a) => a.text) || tuCandidate;
      target.out = tuTokens.out;
      target.fresh = tuTokens.fresh;
      target.cached = tuTokens.cached;
      if (tuTokens.model) target.model = tuTokens.model;
    } else {
      const seenReqIdx = new Map();
      turn.assistants.forEach((a, idx) => {
        const reqId = String(a.meta?.requestId || "").trim();
        if (reqId) seenReqIdx.set(reqId, idx);
      });
      turn.assistants.forEach((a, idx) => {
        const reqId = String(a.meta?.requestId || "").trim();
        if (reqId && seenReqIdx.get(reqId) !== idx) return;
        const u = extractCindyUsage(a.meta?.usage);
        a.out = u.out;
        a.fresh = u.fresh;
        a.cached = u.cached;
      });
    }

    const visible = turn.assistants.filter((a, idx) => {
      if (a.text || a.out + a.fresh + a.cached > 0) return true;
      return isLastTurn && idx === turn.assistants.length - 1 && (Boolean(turn.turnError) || Boolean(turn.lastTool) || Boolean(turn.hasInteractiveWait));
    });

    if (!visible.length) {
      if (isLastTurn && turn.turnError) {
        out.push({
          id: turn.userMsg ? `${turn.userMsg.id}-err` : `cindy-err-${turn.turnError.at}`,
          role: "assistant",
          text: "",
          at: turn.turnError.at,
          end: turn.turnError.at,
          updated: turn.turnError.at,
          state: "error",
          step: "",
          error: turn.turnError.text,
          model: sessModel,
          out: 0,
          fresh: 0,
          cached: 0,
        });
      }
      continue;
    }

    for (let ai = 0; ai < visible.length; ai++) {
      const a = visible[ai];
      const isLastAssistant = isLastTurn && ai === visible.length - 1;
      let state = "wait";
      let end = a.at;
      let step = "";
      let error = "";
      if (isLastAssistant) {
        const stopReason = String(a.meta?.stopReason || "").toLowerCase();
        if (turn.turnError) {
          state = "error";
          error = turn.turnError.text;
          end = turn.turnError.at || a.at;
        } else if (turn.hasInteractiveWait || a.meta?.turnCompleted === true) {
          state = "wait";
          end = Math.max(a.at, sessLastTurnEnded) || a.at;
        } else if (stopReason && stopReason !== "tool_use" && stopReason !== "tool_calls") {
          state = "wait";
          end = Math.max(a.at, sessLastTurnEnded) || a.at;
        } else if (sessLastTurnEnded > sessActiveTurnStarted && sessLastTurnEnded >= a.at) {
          state = "wait";
          end = sessLastTurnEnded;
        } else if (
          sessActiveTurnStarted > sessLastTurnEnded ||
          Date.now() - Math.max(a.at, turn.lastToolAt || 0) <= TOOL_LOOP_IDLE_MIN * 60000
        ) {
          state = "run";
          step = turn.lastTool;
          end = 0;
        }
      }
      out.push({
        id: a.id,
        role: "assistant",
        text: a.text,
        at: a.at,
        end,
        updated: end || a.at,
        state,
        step,
        error,
        model: a.model,
        out: a.out,
        fresh: a.fresh,
        cached: a.cached,
      });
    }
  }
  return out;
}
