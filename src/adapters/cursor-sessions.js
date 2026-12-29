// Grok Build (formerly Cursor Desktop 3.30.14+) Hook collector and session/conversation normalizer.
//
// Only Hook-discovered sessions (>= 3.30.14 or Grok Build brand) are tracked. Legacy pre-3.30.14
// indexes and historical transcript imports are intentionally out of scope.

import fs from "fs";
import path from "path";
import os from "os";
import { cleanUserPrompt } from "../core/prompt-text.js";
import { isPlaceholderClientTitle } from "../host/session-paths.js";
import { querySqliteRows, querySqliteRowsStrict } from "../infra/sqlite.js";
import { quote as sqlQuote } from "./sqlite-session-helpers.js";
import { agentDeckHomeDir, hasCorruptedWinHookPath, normalizeFsPath, osUserDataDir, quoteHookArg, writeAtomicSync } from "../infra/platform.js";
import { checkProcessRunning } from "../security.js";
import {
  assignHookTokensSrc,
  buildHookConversation,
  findNodeBinary,
  hookScriptPersistSrc,
  hookScriptPreludeSrc,
  ingestHookEvent,
  isHookScriptUpToDate,
  normalizeHookFsPath,
  packHookState,
  readHooksJson,
  uninstallHookFiles,
  unpackHookState,
  writeHooksJson,
} from "./hook-session-core.js";

export { findNodeBinary, readHooksJson, packHookState as packCursorState, unpackHookState as unpackCursorState };

const fsp = fs.promises;

export const CURSOR_MIN_VERSION = "3.30.14";
export const CURSOR_HOOK_MARKER = "agent-deck-cursor-hook";
export const CURSOR_HOOK_VERSION = 4;
export const CURSOR_HOOK_EVENTS = [
  "sessionStart",
  "sessionEnd",
  "beforeSubmitPrompt",
  "preToolUse",
  "postToolUse",
  "postToolUseFailure",
  "afterAgentResponse",
  "afterAgentThought",
  "subagentStart",
  "subagentStop",
  "preCompact",
  "stop",
];

export const cursorEventsDir = (homeDir = "") => path.join(agentDeckHomeDir({ homeDir }), "cursor-events");
const cursorHooksDir = (homeDir = "") => path.join(agentDeckHomeDir({ homeDir }), "hooks");
const cursorHookScriptPath = (homeDir = "") => path.join(cursorHooksDir(homeDir), "cursor-hook.mjs");
export const cursorHooksJsonPath = (homeDir = os.homedir()) => path.join(homeDir, ".cursor", "hooks.json");
export const cursorTrackingDbPath = (homeDir = os.homedir()) => path.join(homeDir, ".cursor", "ai-tracking", "ai-code-tracking.db");

function cursorHooksJsonPaths(homeDir = os.homedir()) {
  const paths = [cursorHooksJsonPath(homeDir)];
  for (const dir of [".grokbuild", ".grok-build"]) {
    if (fs.existsSync(path.join(homeDir, dir))) paths.push(path.join(homeDir, dir, "hooks.json"));
  }
  return [...new Set(paths)];
}

function cursorTrackingDbPaths(homeDir = os.homedir()) {
  return [
    cursorTrackingDbPath(homeDir),
    path.join(homeDir, ".grok", "ai-tracking", "ai-code-tracking.db"),
    path.join(homeDir, ".grokbuild", "ai-tracking", "ai-code-tracking.db"),
    path.join(homeDir, ".grok-build", "ai-tracking", "ai-code-tracking.db"),
  ];
}

export function cursorStateDbPaths(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const base = osUserDataDir({ homeDir, platform, env });
  return [
    path.join(base, "Grok Build", "User", "globalStorage", "state.vscdb"),
    path.join(base, "Cursor", "User", "globalStorage", "state.vscdb"),
    path.join(base, "GrokBuild", "User", "globalStorage", "state.vscdb"),
    path.join(base, "grok-build", "User", "globalStorage", "state.vscdb"),
  ];
}

function allCursorStateDbPaths(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const base = osUserDataDir({ homeDir, platform, env });
  return [...new Set([
    path.join(base, "Grok Build", "User", "globalStorage", "state.vscdb"),
    path.join(base, "GrokBuild", "User", "globalStorage", "state.vscdb"),
    path.join(base, "grok-build", "User", "globalStorage", "state.vscdb"),
    path.join(base, "Cursor", "User", "globalStorage", "state.vscdb"),
  ])];
}

export function cursorStateDbPath(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const candidates = cursorStateDbPaths(homeDir, platform, env);
  return candidates.find((p) => fs.existsSync(p)) || candidates[1];
}

function parseSemver(ver) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(ver || ""));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

function isSupportedCursorVersion(ver) {
  if (!ver) return true;
  const cur = parseSemver(ver);
  const min = parseSemver(CURSOR_MIN_VERSION);
  if (!cur || !min) return true;
  for (let i = 0; i < 3; i++) {
    if (cur[i] !== min[i]) return cur[i] > min[i];
  }
  return true;
}

function cursorHookScript() {
  return `${hookScriptPreludeSrc({
    marker: CURSOR_HOOK_MARKER,
    version: CURSOR_HOOK_VERSION,
    extraSrc: `function parseSemver(v) {
  const m = /(\\d+)\\.(\\d+)\\.(\\d+)/.exec(String(v || ""));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}
function supported(v) {
  if (!v) return true;
  const c = parseSemver(v);
  if (!c) return true;
  const min = [3, 30, 14];
  for (let i = 0; i < 3; i++) if (c[i] !== min[i]) return c[i] > min[i];
  return true;
}`,
  })}
const sid = String(p.parent_conversation_id || p.conversation_id || p.session_id || "");
const cursorVer = String(p.cursor_version || "");
const grokVer = String(p.grok_build_version || p.grok_version || "");
const isGrokBrand = Boolean(grokVer) || /grok/i.test(String(p.app_name || p.client || p.ide || ""));

if (event && sid && (isGrokBrand || supported(cursorVer))) {
  const roots = Array.isArray(p.workspace_roots) ? p.workspace_roots.filter((x) => typeof x === "string" && x).map((x) => normHookFsPath(x)) : [];
  const cwd = normHookFsPath(String(p.cwd || roots[0] || ""));
  const rec = {
    v: ${CURSOR_HOOK_VERSION},
    at: Date.now(),
    event,
    sid,
    gen: String(p.generation_id || ""),
    cwd,
    model: String(p.model || p.model_id || ""),
    version: grokVer || cursorVer,
    transcript: p.transcript_path ? normHookFsPath(String(p.transcript_path)) : "",
  };
  if (isGrokBrand) rec.brand = "grok-build";
  const parentSid = String(p.parent_conversation_id || p.root_conversation_id || "");
  if (parentSid && parentSid !== sid) rec.parentSid = parentSid;
  if (p.is_subagent || (event !== "subagentStart" && event !== "subagentStop" && p.subagent_id)) rec.isSubagent = true;
  if (roots.length) rec.roots = roots;
  if (event === "sessionStart") {
    rec.mode = String(p.composer_mode || "");
    if (p.is_background_agent) rec.bg = true;
  } else if (event === "beforeSubmitPrompt") {
    rec.prompt = String(p.prompt || "");
    rec.mode = String(p.composer_mode || "");
  } else if (event === "preToolUse") {
    rec.tool = String(p.tool_name || "");
    rec.callId = String(p.tool_use_id || "");
    rec.input = capInput(p.tool_input);
    if (p.parent_tool_call_id) rec.parentCallId = String(p.parent_tool_call_id);
  } else if (event === "postToolUse") {
    rec.tool = String(p.tool_name || "");
    rec.callId = String(p.tool_use_id || "");
    rec.input = capInput(p.tool_input);
    const out = capString(p.tool_output, MAX_OUTPUT);
    rec.output = out.text;
    if (out.truncated) { rec.outputTruncated = true; rec.outputLength = out.length; }
    rec.durationMs = num(p.duration_ms ?? p.duration);
    if (p.parent_tool_call_id) rec.parentCallId = String(p.parent_tool_call_id);
  } else if (event === "postToolUseFailure") {
    rec.tool = String(p.tool_name || "");
    rec.callId = String(p.tool_use_id || "");
    rec.input = capInput(p.tool_input);
    rec.error = String(p.error_message || "");
    rec.failureType = String(p.failure_type || "");
    if (p.is_interrupt) rec.isInterrupt = true;
    rec.durationMs = num(p.duration_ms ?? p.duration);
    if (p.parent_tool_call_id) rec.parentCallId = String(p.parent_tool_call_id);
  } else if (event === "afterAgentResponse") {
    rec.text = String(p.text || "");
${assignHookTokensSrc({ inExpr: "p.input_tokens", outExpr: "p.output_tokens", cacheReadExpr: "p.cache_read_tokens", cacheWriteExpr: "p.cache_write_tokens" })}
  } else if (event === "afterAgentThought") {
    rec.durationMs = num(p.duration_ms ?? p.duration);
  } else if (event === "stop") {
    rec.status = String(p.status || "");
    rec.loopCount = num(p.loop_count);
${assignHookTokensSrc({ inExpr: "p.input_tokens", outExpr: "p.output_tokens", cacheReadExpr: "p.cache_read_tokens", cacheWriteExpr: "p.cache_write_tokens" })}
  } else if (event === "subagentStart") {
    rec.subId = String(p.subagent_id || p.tool_call_id || "");
    rec.subType = String(p.subagent_type || "");
    rec.task = String(p.task || "");
    rec.subModel = String(p.subagent_model || "");
    if (p.is_parallel_worker) rec.bg = true;
    if (p.tool_call_id) rec.parentCallId = String(p.tool_call_id);
    if (p.child_conversation_id) rec.childSid = String(p.child_conversation_id);
  } else if (event === "subagentStop") {
    rec.subId = String(p.subagent_id || p.child_conversation_id || "");
    rec.subType = String(p.subagent_type || "");
    rec.status = String(p.status || "");
    rec.durationMs = num(p.duration_ms ?? p.duration);
    rec.summary = String(p.summary || "");
    rec.error = String(p.error_message || "");
    rec.task = String(p.task || p.description || "");
    if (p.child_conversation_id) rec.childSid = String(p.child_conversation_id);
  } else if (event === "preCompact") {
    rec.trigger = String(p.trigger || "");
  }

${hookScriptPersistSrc({ dirEnvVar: "AGENT_DECK_CURSOR_EVENTS_DIR", eventsSubdir: "cursor-events" })}
}

if (event === "sessionStart" || event === "beforeSubmitPrompt") {
  process.stdout.write('{"continue":true}\\n');
} else {
  process.stdout.write("{}\\n");
}
`;
}

const isDeckHookEntry = (entry) => typeof entry?.command === "string" && entry.command.includes("cursor-hook.mjs");

export function cursorHooksStatus({ homeDir = "", platform = process.platform } = {}) {
  const osHome = homeDir || os.homedir();
  const scriptPath = cursorHookScriptPath(homeDir);
  const hooksPath = cursorHooksJsonPath(osHome);
  const activePaths = cursorHooksJsonPaths(osHome);
  const { scriptExists, scriptUpToDate } = isHookScriptUpToDate(scriptPath, CURSOR_HOOK_MARKER, CURSOR_HOOK_VERSION);
  const inspectFile = (p) => {
    let matched = 0;
    let corrupted = false;
    if (fs.existsSync(p)) {
      const cfg = readHooksJson(p);
      const hooks = cfg.hooks && typeof cfg.hooks === "object" ? cfg.hooks : {};
      for (const ev of CURSOR_HOOK_EVENTS) {
        const list = Array.isArray(hooks[ev]) ? hooks[ev] : [];
        const deckEntries = list.filter(isDeckHookEntry);
        if (deckEntries.length) matched++;
        if (deckEntries.some((entry) => hasCorruptedWinHookPath(entry?.command, platform))) corrupted = true;
      }
    }
    return { matched, corrupted };
  };
  const primary = inspectFile(hooksPath);
  const extrasOutdated = activePaths.slice(1).some((p) => {
    const info = inspectFile(p);
    return info.corrupted || info.matched < CURSOR_HOOK_EVENTS.length;
  });
  const matchedEvents = primary.matched;
  const installed = scriptExists && matchedEvents === CURSOR_HOOK_EVENTS.length;
  const outdated = (scriptExists && !scriptUpToDate)
    || primary.corrupted
    || (matchedEvents > 0 && matchedEvents < CURSOR_HOOK_EVENTS.length)
    || (installed && extrasOutdated);
  return { installed, outdated, matchedEvents, totalEvents: CURSOR_HOOK_EVENTS.length, scriptExists, scriptPath, hooksPath };
}

export function installCursorHooks({
  homeDir = "",
  nodePath = "",
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
} = {}) {
  const osHome = homeDir || os.homedir();
  const scriptPath = cursorHookScriptPath(homeDir);
  const hooksPaths = cursorHooksJsonPaths(osHome);
  const hooksPath = hooksPaths[0];
  const eventsDir = cursorEventsDir(homeDir);
  fs.mkdirSync(eventsDir, { recursive: true });
  writeAtomicSync(scriptPath, cursorHookScript(), 0o755);

  const node = nodePath || findNodeBinary(osHome, { platform, env, execPath });
  for (const hp of hooksPaths) {
    writeHooksJson(hp, (hooks) => {
      for (const ev of CURSOR_HOOK_EVENTS) {
        const existing = Array.isArray(hooks[ev]) ? hooks[ev].filter((e) => !isDeckHookEntry(e)) : [];
        existing.push({ command: `${quoteHookArg(node, platform)} ${quoteHookArg(scriptPath, platform)} ${ev}` });
        hooks[ev] = existing;
      }
    });
  }
  return { scriptPath, hooksPath, hooksPaths, eventsDir };
}

export function uninstallCursorHooks({ homeDir = "" } = {}) {
  const scriptPath = cursorHookScriptPath(homeDir);
  const hooksPath = cursorHooksJsonPath(homeDir || os.homedir());
  uninstallHookFiles({
    scriptPath,
    hooksPaths: cursorHooksJsonPaths(homeDir || os.homedir()),
    stripEventList: (list) => list.filter((e) => !isDeckHookEntry(e)),
  });
  return { scriptPath, hooksPath };
}

/** @param {{ platform?: string, exec?: any }} [opts] */
export function isCursorRunning({ platform = process.platform, exec } = {}) {
  return checkProcessRunning({
    platform,
    ...(exec ? { exec } : {}),
    winFilter: "",
    matchWin: (text) => /"(?:cursor|grok[- ]?build|grokbuild)\.exe"/i.test(text),
    matchDarwin: (line) => /(?:^|\/)(?:Cursor|Grok Build)(?: (?:Dev|Nightly|Lab))?\.app\/Contents\/MacOS\/(?:Cursor|Grok Build)$/i.test(line),
    matchLinux: (line) => /(?:^|\/)(?:cursor|grok-?build|grokbuild)(?:-(?:dev|nightly|night|lab))?(?:\.appimage)?$/i.test(line),
  });
}

// ----- DB metadata enrichment for Hook-discovered sessions ONLY -----

function chunkArray(items, size = 100) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

function rowValueText(v) {
  if (typeof v === "string") return v;
  if (Buffer.isBuffer(v) || ArrayBuffer.isView(v)) return Buffer.from(v.buffer, v.byteOffset, v.byteLength).toString("utf8");
  return v;
}

function parseJsonRowValue(v) {
  const raw = rowValueText(v);
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string" || !raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch { return null; }
}

function decodeHexUtf8Json(raw) {
  const textVal = rowValueText(raw);
  const s = String(textVal || "").trim();
  if (!s) return null;
  let text = s;
  if (/^[0-9a-f]+$/i.test(s) && s.length % 2 === 0) {
    try { text = Buffer.from(s, "hex").toString("utf8"); } catch { text = s; }
  }
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

export async function readCursorDbMeta(sids, { homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const list = [...new Set((sids || []).filter(Boolean))];
  const out = new Map();
  if (!list.length) return out;

  const sidChunks = chunkArray(list, 100);
  for (const trackDb of cursorTrackingDbPaths(homeDir)) {
    if (!fs.existsSync(trackDb)) continue;
    for (const chunk of sidChunks) {
      const inClause = chunk.map(sqlQuote).join(",");
      for (const row of await querySqliteRows(trackDb, `SELECT conversationId, coalesce(title,'') AS title, coalesce(model,'') AS model FROM conversation_summaries WHERE conversationId IN (${inClause})`)) {
        const sid = String(row?.conversationId || "");
        if (!sid) continue;
        const entry = out.get(sid) || {};
        const title = String(row.title || "").replace(/\s+/g, " ").trim();
        const model = String(row.model || "").trim();
        if (title && !isPlaceholderClientTitle(title)) entry.title = title.slice(0, 120);
        if (model) entry.model = model;
        out.set(sid, entry);
      }
    }
  }

  const stateDbs = [...new Set([...allCursorStateDbPaths(homeDir, platform, env)].reverse())].filter((p) => fs.existsSync(p));
  const sidSet = new Set(list);

  for (const stateDb of stateDbs) {
    for (const chunk of sidChunks) {
      const inClause = chunk.map(sqlQuote).join(",");
      const kvKeys = chunk.map((id) => sqlQuote(`composerData:${id}`)).join(",");
      let kvRows;
      let kvFromExtract = false;
      try {
        kvRows = await querySqliteRowsStrict(
          stateDb,
          `SELECT key,
            coalesce(json_extract(CAST(value AS TEXT), '$.name'), json_extract(CAST(value AS TEXT), '$.title')) AS name,
            json_extract(CAST(value AS TEXT), '$.isArchived') AS isArchived,
            coalesce(
              json_extract(CAST(value AS TEXT), '$.workspaceIdentifier.uri.fsPath'),
              json_extract(CAST(value AS TEXT), '$.workspaceIdentifier.uri.path'),
              CASE WHEN json_type(CAST(value AS TEXT), '$.workspaceIdentifier.uri') = 'text' THEN json_extract(CAST(value AS TEXT), '$.workspaceIdentifier.uri') ELSE '' END
            ) AS fsPath,
            json_extract(CAST(value AS TEXT), '$.modelConfig.modelName') AS modelName
          FROM cursorDiskKV WHERE key IN (${kvKeys})`,
        );
        kvFromExtract = true;
      } catch (err) {
        kvRows = /no such table/i.test(String(err?.message || err))
          ? []
          : await querySqliteRows(stateDb, `SELECT key, value FROM cursorDiskKV WHERE key IN (${kvKeys})`);
      }

      for (const row of kvRows) {
        const rawKey = String(row?.key || "");
        if (!rawKey) continue;
        const sid = rawKey.replace(/^composerData:/, "");
        let titleRaw = "";
        let isArchived = false;
        let uriRaw = "";
        let modelName = "";
        if (kvFromExtract) {
          titleRaw = row.name ?? "";
          isArchived = row.isArchived === 1 || row.isArchived === true;
          uriRaw = row.fsPath ?? "";
          modelName = row.modelName ?? "";
        } else {
          const d = parseJsonRowValue(row.value);
          if (!d) continue;
          titleRaw = d.name ?? d.title ?? "";
          isArchived = d.isArchived === true;
          uriRaw = d.workspaceIdentifier?.uri?.fsPath || d.workspaceIdentifier?.uri?.path || d.workspaceIdentifier?.uri || "";
          modelName = d.modelConfig?.modelName || "";
        }
        const entry = out.get(sid) || {};
        const title = String(titleRaw || "").replace(/\s+/g, " ").trim();
        if (title && !isPlaceholderClientTitle(title)) entry.title = title.slice(0, 120);
        entry.archived = isArchived;
        const fsPath = normalizeHookFsPath(uriRaw);
        if (fsPath) entry.cwd = fsPath;
        if (modelName) entry.model = String(modelName);
        out.set(sid, entry);
      }

      for (const row of await querySqliteRows(stateDb, `SELECT composerId, isArchived, value FROM composerHeaders WHERE composerId IN (${inClause})`)) {
        const sid = String(row?.composerId || "").trim();
        if (!sid) continue;
        const d = parseJsonRowValue(row.value);
        const entry = out.get(sid) || {};
        const title = String(d?.name || d?.title || "").replace(/\s+/g, " ").trim();
        if (title && !isPlaceholderClientTitle(title)) entry.title = title.slice(0, 120);
        entry.archived = row.isArchived === 1 || d?.isArchived === true;
        const fsPath = normalizeHookFsPath(d?.workspaceIdentifier?.uri?.fsPath || d?.workspaceIdentifier?.uri?.path || d?.workspaceIdentifier?.uri || "");
        if (fsPath) entry.cwd = fsPath;
        const modelName = d?.modelConfig?.modelName || "";
        if (modelName) entry.model = modelName;
        out.set(sid, entry);
      }
    }

    const wsRoot = path.join(path.dirname(path.dirname(stateDb)), "workspaceStorage");
    const wsDirs = await fsp.readdir(wsRoot, { withFileTypes: true }).catch(() => []);
    for (const dir of wsDirs) {
      if (!dir.isDirectory()) continue;
      const wsDb = path.join(wsRoot, dir.name, "state.vscdb");
      if (!fs.existsSync(wsDb)) continue;
      const wsRows = await querySqliteRows(wsDb, "SELECT value FROM ItemTable WHERE key = 'composer.composerData' LIMIT 1");
      const rawVal = wsRows[0]?.value;
      if (!rawVal) continue;
      const parsed = parseJsonRowValue(rawVal);
      if (!parsed) continue;
      const composers = Array.isArray(parsed?.allComposers) ? parsed.allComposers : [];
      let wsFolderCache;
      const resolveWsFolder = () => {
        if (wsFolderCache !== undefined) return wsFolderCache;
        wsFolderCache = "";
        try {
          const wsJson = JSON.parse(fs.readFileSync(path.join(wsRoot, dir.name, "workspace.json"), "utf8"));
          wsFolderCache = normalizeHookFsPath(wsJson?.folder || wsJson?.workspace || "");
        } catch { wsFolderCache = ""; }
        return wsFolderCache;
      };
      for (const c of composers) {
        const sid = String(c?.composerId || "").trim();
        if (!sid || !sidSet.has(sid)) continue;
        const entry = out.get(sid) || {};
        const title = String(c.name || c.title || "").replace(/\s+/g, " ").trim();
        if (!entry.title && title && !isPlaceholderClientTitle(title)) entry.title = title.slice(0, 120);
        if (!entry.cwd) {
          const folder = resolveWsFolder();
          if (folder) entry.cwd = folder;
        }
        if (typeof c.isArchived === "boolean") entry.archived = entry.archived === true || c.isArchived;
        else if (entry.archived === undefined) entry.archived = false;
        out.set(sid, entry);
      }
    }
  }

  for (const sid of list) {
    if (out.get(sid)?.title || /[\\/]/.test(sid) || sid === "." || sid === "..") continue;
    for (const rootDir of [".cursor", ".grok", ".grokbuild", ".grok-build"].map((d) => path.join(homeDir, d, "acp-sessions"))) {
      const storeDb = path.join(rootDir, sid, "store.db");
      if (!fs.existsSync(storeDb)) continue;
      const rows = await querySqliteRows(storeDb, "SELECT value FROM meta WHERE key = '0' LIMIT 1");
      const d = decodeHexUtf8Json(rows[0]?.value);
      const title = String(d?.name || "").replace(/\s+/g, " ").trim();
      if (title && !isPlaceholderClientTitle(title)) {
        const entry = out.get(sid) || {};
        entry.title = title.slice(0, 120);
        out.set(sid, entry);
        break;
      }
    }
  }

  return out;
}

// ----- Event ingestion into AgentUsage -----

function eventDedupKey(d) {
  const ev = d.event || "";
  if (ev === "beforeSubmitPrompt") return `p:${d.gen || d.at}`;
  if (ev === "preToolUse" || ev === "postToolUse" || ev === "postToolUseFailure") {
    return d.callId ? `${ev}:${d.callId}` : `${ev}:${d.gen || ""}:${d.at}:${d.tool || ""}`;
  }
  if (ev === "stop") return `stop:${d.gen || d.at}:${d.loopCount || 0}:${d.status || ""}`;
  if (ev === "afterAgentResponse") return `resp:${d.gen || d.at}:${d.text ? d.text.length : 0}:${d.outTok || 0}`;
  if (ev === "subagentStart" || ev === "subagentStop") return `${ev}:${d.subId || d.parentCallId || d.at}`;
  return `${ev}:${d.gen || ""}:${d.at}`;
}

function linkCursorChild(usage, parentSid, childSid) {
  if (!parentSid || !childSid || parentSid === childSid) return;
  (usage.cursorParents ||= new Map()).set(childSid, parentSid);
  usage.markSubagent?.(childSid, parentSid);
  const childMeta = usage.meta.get(childSid);
  if (childMeta && !childMeta.parentSid) childMeta.parentSid = parentSid;
}

const CURSOR_INGEST_SPEC = {
  agent: "cursor",
  startEvent: "sessionStart",
  endEvent: "sessionEnd",
  ignoreEvents: new Set(["preCompact"]),
  promptEvent: "beforeSubmitPrompt",
  toolStartEvent: "preToolUse",
  toolEndEvents: new Set(["postToolUse", "postToolUseFailure"]),
  stopEvent: "stop",
  includeGenInRound: true,
  includeGenInMsgId: true,
  validateEvent: (d) => d.brand === "grok-build" || Boolean(d.grok_build_version || d.grok_version) || isSupportedCursorVersion(d.version),
  resolveSid: (d) => String(d.sid || d.parent_conversation_id || d.conversation_id || d.session_id || ""),
  dedupKey: eventDedupKey,
  onParentSid: (usage, parentSid, sid) => linkCursorChild(usage, parentSid, sid),
  resolveParentSid: (usage, sid) => usage.cursorParents?.get(sid) || "",
  onOtherEvent: ({ ev, d, ms, fc, usage, v, finishRound, noteTokens }) => {
    const sid = fc.sid;
    if (ev === "afterAgentResponse") {
      if (d.text && String(d.text).trim()) v.lastText = String(d.text);
      finishRound(fc, ms, v.lastText, false);
      v.turns = fc.rounds ? fc.rounds.list.length : 0;
      v.rounds = fc.rounds ? fc.rounds.list : [];
      v.state = "run";
      return noteTokens(v.step);
    }
    if (ev === "afterAgentThought") {
      v.state = "run";
      return false;
    }
    if (ev === "subagentStart") {
      const subId = String(d.subId || d.parentCallId || "");
      if (subId) {
        const r = usage.subOf(sid, subId);
        if (!r.start || ms < r.start) r.start = ms;
        r.at = Math.max(r.at, ms);
        r.desc = String(d.task || r.desc || "");
        r.type = String(d.subType || r.type || "");
        r.bg = !!d.bg;
        if (!r.endAt) r.state = "run";
      }
      linkCursorChild(usage, sid, d.childSid);
    } else if (ev === "subagentStop") {
      const subId = String(d.subId || d.childSid || "");
      if (subId) {
        const r = usage.subOf(sid, subId);
        r.at = Math.max(r.at, ms);
        r.endAt = ms;
        const st = String(d.status || "").toLowerCase();
        r.state = st === "error" || st === "failed" ? "error" : "done";
        r.end = String(d.error || d.summary || d.status || "done");
        r.last = String(d.summary || d.error || "");
        if (d.task && !r.desc) r.desc = String(d.task);
        if (d.subType && !r.type) r.type = String(d.subType);
      }
      linkCursorChild(usage, sid, d.childSid);
    }
    return false;
  },
};

export function ingestCursorEvent(ctx, d, fc, touched) {
  return ingestHookEvent(ctx, d, fc, touched, CURSOR_INGEST_SPEC);
}

// ----- Conversation & Tool Timeline builder -----

function parseTranscriptTurns(transcriptText) {
  const turns = [];
  let cur = null;
  for (const line of String(transcriptText || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.type === "turn_ended") {
      if (cur) { cur.status = d.status || ""; cur.error = d.error || ""; }
      continue;
    }
    const content = Array.isArray(d.message?.content) ? d.message.content : [];
    const texts = content.filter((b) => b?.type === "text" && b.text).map((b) => b.text);
    const toolUses = content.filter((b) => b?.type === "tool_use").map((b) => ({ name: b.name || "", input: b.input }));
    if (d.role === "user") {
      const prompt = cleanUserPrompt(texts.join("\n"));
      cur = { prompt, responses: [], toolUses: [], status: "", error: "" };
      turns.push(cur);
    } else if (d.role === "assistant") {
      if (!cur) { cur = { prompt: "", responses: [], toolUses: [], status: "", error: "" }; turns.push(cur); }
      if (texts.length) cur.responses.push(texts.join("\n"));
      if (toolUses.length) cur.toolUses.push(...toolUses);
    }
  }
  return turns;
}

export function buildCursorConversation(eventsText, transcriptText = "") {
  return buildHookConversation(eventsText, {
    validateEvent: (d) => d.brand === "grok-build" || Boolean(d.grok_build_version || d.grok_version) || isSupportedCursorVersion(d.version),
    dedupKey: eventDedupKey,
    groupByGen: true,
    promptEvent: "beforeSubmitPrompt",
    toolStartEvent: "preToolUse",
    toolEndEvents: new Set(["postToolUse", "postToolUseFailure"]),
    responseEvent: "afterAgentResponse",
    stopEvent: "stop",
    applyToolEnd: (ev, d, tool, ms) => {
      if (ev === "postToolUse") {
        tool.status = "success";
        tool.output = String(d.output || "");
        tool.outputTruncated = !!d.outputTruncated;
        tool.outputLength = Number(d.outputLength) || tool.output.length;
        tool.durationMs = Number(d.durationMs) || (tool.at && ms >= tool.at ? ms - tool.at : 0);
        tool.endAt = ms;
      } else {
        tool.status = d.isInterrupt ? "interrupted" : "error";
        tool.error = String(d.error || d.failureType || "failed");
        tool.failureType = String(d.failureType || "");
        tool.durationMs = Number(d.durationMs) || (tool.at && ms >= tool.at ? ms - tool.at : 0);
        tool.endAt = ms;
      }
    },
    supplementTurns: !transcriptText ? null : (turns) => {
      const tTurns = parseTranscriptTurns(transcriptText);
      const firstPrompt = turns.find((t) => t.prompt)?.prompt || "";
      let offset = 0;
      if (firstPrompt) {
        const matchIdx = tTurns.findIndex((tt) => tt.prompt === firstPrompt);
        if (matchIdx >= 0) offset = matchIdx;
        else offset = Math.max(0, tTurns.length - turns.length);
      }
      for (let i = 0; i < turns.length; i++) {
        const turn = turns[i];
        const tt = tTurns[offset + i];
        if (!tt) continue;
        if (firstPrompt && i === 0 && tt.prompt && tt.prompt !== firstPrompt) continue;
        if (!turn.text && tt.responses.length) turn.text = tt.responses.join("\n\n");
        if (!turn.tools.length && tt.toolUses.length) {
          turn.tools = tt.toolUses.map((tu, idx) => ({
            callId: `tr-${i}-${idx}`,
            name: tu.name,
            status: "missing",
            input: tu.input,
            output: "",
            outputTruncated: false,
            outputLength: 0,
            error: "",
            failureType: "",
            durationMs: 0,
            at: turn.at,
            endAt: 0,
            missingResult: true,
          }));
        }
      }
    },
  });
}

export async function readCursorTranscript(eventsText, fallbackPath = "") {
  let transcriptPath = normalizeHookFsPath(fallbackPath || "");
  for (const line of String(eventsText || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      const d = JSON.parse(line);
      if (d.transcript) transcriptPath = normalizeHookFsPath(d.transcript);
    } catch { /* ignore */ }
  }
  if (!transcriptPath || !fs.existsSync(transcriptPath)) return { path: "", mtime: 0, size: 0, text: "" };
  try {
    const st = await fsp.stat(transcriptPath);
    const text = await fsp.readFile(transcriptPath, "utf8");
    return { path: transcriptPath, mtime: st.mtimeMs, size: st.size, text };
  } catch {
    return { path: transcriptPath, mtime: 0, size: 0, text: "" };
  }
}

/** Discover folders recently opened by the user in Grok Build / Cursor global state. */
export async function discoverCursorProjects({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const out = [];
  for (const dbPath of cursorStateDbPaths(homeDir, platform, env)) {
    if (!fs.existsSync(dbPath)) continue;
    try {
      const rows = await querySqliteRows(dbPath, "SELECT value FROM ItemTable WHERE key = 'history.recentlyOpenedPathsList'");
      for (const row of rows) {
        let parsed;
        try { parsed = JSON.parse(String(row?.value || "")); } catch { continue; }
        for (const entry of Array.isArray(parsed?.entries) ? parsed.entries : []) {
          const uri = String(entry?.folderUri || "").trim();
          if (!/^file:\/\//i.test(uri)) continue;
          const cwd = normalizeFsPath(uri).replace(/[\\/]+$/, "");
          const p = platform === "win32" ? path.win32 : path.posix;
          if (!cwd || p.basename(cwd.replace(/\\/g, "/")) === ".cursor-tutor") continue;
          out.push({ cwd, name: "", agent: "cursor" });
        }
      }
    } catch { /* ignore unreadable state.vscdb */ }
  }
  return out;
}
