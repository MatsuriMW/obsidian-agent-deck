// Trae Desktop (Trae CN / Trae) Hook collector and session/conversation normalizer.
//
// Trae's local ModularData/ai-agent/database.db is encrypted (SQLCipher) and is
// strictly never decrypted. Instead, Agent Deck observes Trae lifecycle hooks
// configured via ~/.trae-cn/hooks.json / ~/.trae/hooks.json (version 1).

import fs from "fs";
import path from "path";
import os from "os";
import { agentDeckHomeDir, hasCorruptedWinHookPath, osUserDataDir, quoteHookArg, writeAtomicSync } from "../platform.js";
import { checkProcessRunning } from "../security.js";
import {
  HOOK_SCRIPT_HELPERS_SRC,
  buildHookConversation,
  findNodeBinary,
  hookScriptPersistSrc,
  ingestHookEvent,
  packHookState,
  readHooksJson,
  unpackHookState,
} from "./hook-session-core.js";

export { packHookState as packTraeState, unpackHookState as unpackTraeState };

export const TRAE_HOOK_MARKER = "agent-deck-trae-hook";
export const TRAE_HOOK_VERSION = 2;
export const TRAE_HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PreCompact",
  "PostCompact",
  "Stop",
  "Notification",
];
const TOOL_MATCHER_EVENTS = new Set(["PreToolUse", "PostToolUse"]);

export const traeEventsDir = (homeDir = "") => path.join(agentDeckHomeDir({ homeDir }), "trae-events");
const traeHooksDir = (homeDir = "") => path.join(agentDeckHomeDir({ homeDir }), "hooks");
const traeHookScriptPath = (homeDir = "") => path.join(traeHooksDir(homeDir), "trae-hook.mjs");

function traeConfigDirs(homeDir = os.homedir()) {
  const candidates = [path.join(homeDir, ".trae-cn"), path.join(homeDir, ".trae")];
  const existing = candidates.filter((d) => {
    try { return fs.existsSync(d); } catch { return false; }
  });
  return existing.length ? existing : [candidates[0]];
}

function traeHooksJsonPaths(homeDir = os.homedir()) {
  return traeConfigDirs(homeDir).map((d) => path.join(d, "hooks.json"));
}

export function traeDataDirs(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const base = osUserDataDir({ homeDir, platform, env });
  return [path.join(base, "Trae CN"), path.join(base, "Trae")];
}

function traeHookScript() {
  return `// ${TRAE_HOOK_MARKER} v${TRAE_HOOK_VERSION}
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

${HOOK_SCRIPT_HELPERS_SRC}

const eventArg = process.argv[2] || "";
let raw = "";
try { raw = fs.readFileSync(0, "utf8"); } catch {}
let p = {};
try { p = raw ? JSON.parse(raw) : {}; } catch { p = {}; }

const event = String(p.hook_event_name || eventArg || "");
const sid = String(p.session_id || p.conversation_id || p.external_session_id || "");

if (event && sid) {
  const roots = Array.isArray(p.workspace_roots) ? p.workspace_roots.filter((x) => typeof x === "string" && x).map((x) => normHookFsPath(x)) : [];
  const cwd = normHookFsPath(String(p.cwd || p.repo_working_dir || roots[0] || ""));
  const rec = {
    v: ${TRAE_HOOK_VERSION},
    at: Date.now(),
    event,
    sid,
    cwd,
    model: String(p.display_model_name || p.model || p.model_id || ""),
  };
  const title = String(p.title || "").trim();
  if (title) rec.title = title.slice(0, 120);
  const parentSid = String(p.parent_session_id || p.parent_conversation_id || "");
  if (parentSid && parentSid !== sid) rec.parentSid = parentSid;
  if (p.is_subagent) rec.isSubagent = true;
  if (roots.length) rec.roots = roots;

  if (event === "SessionStart") {
    if (p.source) rec.source = String(p.source);
    if (p.chat_mode) rec.mode = String(p.chat_mode);
  } else if (event === "UserPromptSubmit") {
    rec.prompt = String(p.prompt || p.user_prompt || p.text_content || p.message || "");
    if (p.chat_mode) rec.mode = String(p.chat_mode);
  } else if (event === "PreToolUse") {
    rec.tool = String(p.tool_name || p.llm_tool_name || "");
    rec.callId = String(p.tool_use_id || p.toolcall_id || "");
    rec.input = capInput(p.tool_input);
  } else if (event === "PostToolUse") {
    rec.tool = String(p.tool_name || p.llm_tool_name || "");
    rec.callId = String(p.tool_use_id || p.toolcall_id || "");
    rec.input = capInput(p.tool_input);
    const out = capString(p.tool_response ?? p.tool_output, MAX_OUTPUT);
    rec.output = out.text;
    if (out.truncated) { rec.outputTruncated = true; rec.outputLength = out.length; }
    if (typeof p.tool_success === "boolean") rec.toolSuccess = p.tool_success;
    rec.durationMs = num(p.duration_ms ?? p.duration);
  } else if (event === "Stop") {
    rec.text = String(p.last_assistant_message || p.text_content || p.text || "");
    rec.status = String(p.status || "");
    rec.stopReason = String(p.stop_reason || p.reason || "");
    rec.loopCount = num(p.loop_count);
    const inT = num(p.prompt_tokens ?? p.input_tokens);
    const outT = num(p.completion_tokens ?? p.output_tokens);
    const cr = num(p.cache_read_input_tokens ?? p.cache_read_tokens);
    const cw = num(p.cache_creation_input_tokens ?? p.cache_write_tokens);
    if (inT) rec.inTok = inT;
    if (outT) rec.outTok = outT;
    if (cr) rec.cacheRead = cr;
    if (cw) rec.cacheWrite = cw;
  } else if (event === "Notification") {
    rec.notificationType = String(p.notification_type || "");
    rec.text = String(p.text_content || p.message || "");
  } else if (event === "PreCompact" || event === "PostCompact") {
    rec.trigger = String(p.trigger || "");
    if (p.compact_summary) rec.summary = String(p.compact_summary).slice(0, 2000);
  }

${hookScriptPersistSrc({ dirEnvVar: "AGENT_DECK_TRAE_EVENTS_DIR", eventsSubdir: "trae-events" })}
}

process.stdout.write("{}\\n");
`;
}

const isDeckCommand = (cmd) => typeof cmd === "string" && cmd.includes("trae-hook.mjs");

function groupHasDeckHook(entry) {
  if (!entry || typeof entry !== "object") return false;
  if (isDeckCommand(entry.command)) return true;
  if (Array.isArray(entry.hooks)) return entry.hooks.some((h) => isDeckCommand(h?.command));
  return false;
}

function stripDeckHooksFromEvent(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    if (isDeckCommand(entry.command)) continue;
    if (Array.isArray(entry.hooks)) {
      const kept = entry.hooks.filter((h) => !isDeckCommand(h?.command));
      if (!kept.length) continue;
      out.push({ ...entry, hooks: kept });
      continue;
    }
    out.push(entry);
  }
  return out;
}

function groupHasInvalidMatcher(ev, entry) {
  if (!TOOL_MATCHER_EVENTS.has(ev) || !groupHasDeckHook(entry)) return false;
  return entry.matcher === "*";
}

function groupHasCorruptedWinPath(entry, platform) {
  if (!entry || typeof entry !== "object") return false;
  if (isDeckCommand(entry.command) && hasCorruptedWinHookPath(entry.command, platform)) return true;
  return Array.isArray(entry.hooks) && entry.hooks.some((h) => isDeckCommand(h?.command) && hasCorruptedWinHookPath(h?.command, platform));
}

export function traeHooksStatus({ homeDir = "", platform = process.platform } = {}) {
  const osHome = homeDir || os.homedir();
  const scriptPath = traeHookScriptPath(homeDir);
  const hooksPaths = traeHooksJsonPaths(osHome);
  const scriptExists = fs.existsSync(scriptPath);
  let scriptUpToDate = false;
  if (scriptExists) {
    try {
      const content = fs.readFileSync(scriptPath, "utf8");
      scriptUpToDate = content.includes(`${TRAE_HOOK_MARKER} v${TRAE_HOOK_VERSION}`);
    } catch { scriptUpToDate = false; }
  }
  const existingJsonPaths = hooksPaths.filter((p) => fs.existsSync(p));
  let matchedEvents = 0;
  let hasInvalidMatcher = false;
  let hasCorruptedWinPath = false;
  if (existingJsonPaths.length === hooksPaths.length) {
    const configs = existingJsonPaths.map((p) => readHooksJson(p));
    for (const ev of TRAE_HOOK_EVENTS) {
      const allHave = configs.every((cfg) => {
        const list = Array.isArray(cfg.hooks?.[ev]) ? cfg.hooks[ev] : [];
        if (list.some((entry) => groupHasInvalidMatcher(ev, entry))) hasInvalidMatcher = true;
        if (list.some((entry) => groupHasCorruptedWinPath(entry, platform))) hasCorruptedWinPath = true;
        return list.some(groupHasDeckHook);
      });
      if (allHave) matchedEvents++;
    }
  } else if (existingJsonPaths.length > 0) {
    const configs = existingJsonPaths.map((p) => readHooksJson(p));
    for (const ev of TRAE_HOOK_EVENTS) {
      if (configs.some((cfg) => {
        const list = Array.isArray(cfg.hooks?.[ev]) ? cfg.hooks[ev] : [];
        if (list.some((entry) => groupHasInvalidMatcher(ev, entry))) hasInvalidMatcher = true;
        if (list.some((entry) => groupHasCorruptedWinPath(entry, platform))) hasCorruptedWinPath = true;
        return list.some(groupHasDeckHook);
      })) matchedEvents++;
    }
  }
  const installed = scriptExists && existingJsonPaths.length === hooksPaths.length && matchedEvents === TRAE_HOOK_EVENTS.length;
  const outdated = (scriptExists && !scriptUpToDate)
    || hasInvalidMatcher
    || hasCorruptedWinPath
    || (matchedEvents > 0 && (matchedEvents < TRAE_HOOK_EVENTS.length || existingJsonPaths.length < hooksPaths.length));
  return { installed, outdated, matchedEvents, totalEvents: TRAE_HOOK_EVENTS.length, scriptExists, scriptPath, hooksPath: hooksPaths[0], hooksPaths };
}

export function installTraeHooks({
  homeDir = "",
  nodePath = "",
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
} = {}) {
  const osHome = homeDir || os.homedir();
  const scriptPath = traeHookScriptPath(homeDir);
  const hooksPaths = traeHooksJsonPaths(osHome);
  const eventsDir = traeEventsDir(homeDir);
  fs.mkdirSync(eventsDir, { recursive: true });
  writeAtomicSync(scriptPath, traeHookScript(), 0o755);

  const node = nodePath || findNodeBinary(osHome, { platform, env, execPath });
  for (const hooksPath of hooksPaths) {
    const cfg = readHooksJson(hooksPath);
    if (!Number.isFinite(cfg.version) || cfg.version < 1) cfg.version = 1;
    const hooks = cfg.hooks && typeof cfg.hooks === "object" && !Array.isArray(cfg.hooks) ? { ...cfg.hooks } : {};

    for (const ev of TRAE_HOOK_EVENTS) {
      const cleaned = stripDeckHooksFromEvent(hooks[ev]);
      const group = {
        ...(TOOL_MATCHER_EVENTS.has(ev) ? { matcher: ".*" } : {}),
        hooks: [{ type: "command", command: `${quoteHookArg(node, platform)} ${quoteHookArg(scriptPath, platform)} ${ev}` }],
      };
      cleaned.push(group);
      hooks[ev] = cleaned;
    }
    cfg.hooks = hooks;
    writeAtomicSync(hooksPath, JSON.stringify(cfg, null, 2) + "\n");
  }
  return { scriptPath, hooksPath: hooksPaths[0], hooksPaths, eventsDir };
}

export function uninstallTraeHooks({ homeDir = "" } = {}) {
  const osHome = homeDir || os.homedir();
  const scriptPath = traeHookScriptPath(homeDir);
  const allTargets = [...new Set([
    ...traeHooksJsonPaths(osHome),
    path.join(osHome, ".trae-cn", "hooks.json"),
    path.join(osHome, ".trae", "hooks.json"),
  ])];
  const hooksPaths = [];
  for (const hooksPath of allTargets) {
    if (!fs.existsSync(hooksPath)) continue;
    hooksPaths.push(hooksPath);
    const cfg = readHooksJson(hooksPath);
    const hooks = cfg.hooks && typeof cfg.hooks === "object" && !Array.isArray(cfg.hooks) ? { ...cfg.hooks } : {};
    for (const ev of Object.keys(hooks)) {
      if (!Array.isArray(hooks[ev])) continue;
      const kept = stripDeckHooksFromEvent(hooks[ev]);
      if (kept.length) hooks[ev] = kept;
      else delete hooks[ev];
    }
    cfg.hooks = hooks;
    writeAtomicSync(hooksPath, JSON.stringify(cfg, null, 2) + "\n");
  }
  try { if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath); } catch { /* ignore */ }
  return { scriptPath, hooksPath: hooksPaths[0] || allTargets[0], hooksPaths };
}

export function isTraeRunning({ platform = process.platform, exec } = {}) {
  return checkProcessRunning({
    platform,
    ...(exec ? { exec } : {}),
    winFilter: "IMAGENAME eq Trae*",
    matchWin: (text) => /"trae(?: cn)?\.exe"/i.test(text),
    matchDarwin: (line) => /(?:^|\/)Trae(?: CN)?\.app\/Contents\/MacOS\/(?:Electron|Trae(?: CN)?)$/i.test(line),
    matchLinux: (line) => /(?:^|\/)trae(?:-cn)?(?:\.appimage)?$/i.test(line),
  });
}

// ----- Event ingestion into AgentUsage -----

function eventDedupKey(d) {
  const ev = d.event || d.hook_event_name || "";
  if (ev === "UserPromptSubmit") return `p:${d.at}:${(d.prompt || "").length}`;
  if (ev === "PreToolUse" || ev === "PostToolUse") {
    return d.callId ? `${ev}:${d.callId}` : `${ev}:${d.at}:${d.tool || ""}`;
  }
  if (ev === "Stop") return `stop:${d.at}:${d.loopCount || 0}:${d.status || ""}:${(d.text || "").length}`;
  return `${ev}:${d.at}`;
}

const TRAE_INGEST_SPEC = {
  agent: "trae",
  startEvent: "SessionStart",
  ignoreEvents: new Set(["PreCompact", "PostCompact"]),
  promptEvent: "UserPromptSubmit",
  toolStartEvent: "PreToolUse",
  toolEndEvents: new Set(["PostToolUse"]),
  stopEvent: "Stop",
  stopTakesText: true,
  includeSubagentOnStart: true,
  includeSubagentOnStop: true,
  resolveSid: (d) => String(d.sid || d.session_id || d.conversation_id || ""),
  dedupKey: eventDedupKey,
  onOtherEvent: ({ ev, d, v }) => {
    if (ev === "Notification" && /permission|approv|confirm/i.test(String(d.notificationType || ""))) {
      v.state = "needs-approval";
      v.step = "";
    }
    return false;
  },
};

export function ingestTraeEvent(ctx, d, fc, touched) {
  return ingestHookEvent(ctx, d, fc, touched, TRAE_INGEST_SPEC);
}

// ----- Conversation & Tool Timeline builder -----

export function buildTraeConversation(eventsText) {
  return buildHookConversation(eventsText, {
    dedupKey: eventDedupKey,
    groupByGen: false,
    promptEvent: "UserPromptSubmit",
    toolStartEvent: "PreToolUse",
    toolEndEvents: new Set(["PostToolUse"]),
    stopEvent: "Stop",
    stopTakesText: true,
    applyToolEnd: (_ev, d, tool, ms) => {
      tool.status = d.toolSuccess === false ? "error" : "success";
      tool.output = String(d.output || "");
      tool.outputTruncated = !!d.outputTruncated;
      tool.outputLength = Number(d.outputLength) || tool.output.length;
      if (d.toolSuccess === false) tool.error = tool.output.slice(0, 200) || "failed";
      tool.durationMs = Number(d.durationMs) || (tool.at && ms >= tool.at ? ms - tool.at : 0);
      tool.endAt = ms;
    },
  });
}
