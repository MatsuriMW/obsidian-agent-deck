// Offline historical security replay & audit based on src/security.js rules.
//
// Replays recorded tool calls from local session logs / SQLite databases against
// evaluatePermissionPolicy() and redactSecrets() without proxies or live interception.

import fs from "fs";
import os from "os";
import path from "path";
import { decompress } from "fzstd";
import { evaluatePermissionPolicy, matchesAllowlistRule, redactSecrets } from "../security.js";
import { stripBom, stripWinLongPrefix, toEpochMs } from "../infra/platform.js";
import { desktopQuery, desktopTime, hermesTime, quote } from "../adapters/sqlite-session-helpers.js";
import { chatCutDataDir, indexIsolatedAcpTranscripts } from "../adapters/chatcut-sessions.js";
import { AGENTS, isDelegatedSession } from "../constants.js";
import { t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

const parseJson = (value, fallback = null) => {
  if (value && typeof value === "object") return value;
  try { return JSON.parse(String(value || "")); } catch { return fallback; }
};

function inferToolKind(name) {
  const s = String(name || "").toLowerCase();
  if (/bash|shell|exec|command|terminal|run_/.test(s)) return "execute";
  if (/write|edit|patch|delete|remove|move|rename|mkdir|create_file|file_change/.test(s)) return "edit";
  return "read";
}

function toRawInput(val) {
  if (!val) return {};
  if (typeof val === "object") return val;
  const parsed = parseJson(val);
  if (parsed && typeof parsed === "object") return parsed;
  return { command: String(val) };
}

function shortDisplayPath(rawPath) {
  const s = String(rawPath || "").replace(/\\/g, "/").trim().replace(/^["']+|["']+$/g, "");
  if (!s) return "";
  const parts = s.split("/").filter(Boolean);
  return parts.length <= 3 ? s : parts.slice(-3).join("/");
}

function unescapePreview(text) {
  return String(text || "")
    .replace(/\\+[nrt]/g, " ")
    .replace(/\\+"/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

function extractToolCommand(raw) {
  if (!raw || typeof raw !== "object") return "";
  const v = raw.command || raw.CommandLine || raw.cmd || raw.script || "";
  return typeof v === "string" ? v : "";
}

function extractToolPath(raw) {
  if (!raw || typeof raw !== "object") return "";
  const v = raw.path || raw.Path || raw.file_path || raw.filePath || raw.TargetFile || raw.AbsolutePath || raw.target || "";
  return typeof v === "string" ? v : "";
}

function extractToolBody(raw) {
  if (!raw || typeof raw !== "object") return "";
  for (const key of ["Replacement", "Content", "CodeContent", "content", "new_string", "new_str", "Target", "old_string", "text", "body"]) {
    if (typeof raw[key] === "string" && raw[key]) return raw[key];
  }
  return "";
}

function focusAroundMatch(text, focusRe = null, maxLen = 150) {
  const clean = String(text || "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  if (focusRe) {
    const m = focusRe.exec(clean);
    if (m) {
      const start = Math.max(0, m.index - 45);
      const slice = clean.slice(start, start + maxLen);
      return (start > 0 ? "…" : "") + slice + (start + maxLen < clean.length ? "…" : "");
    }
  }
  return clean.slice(0, maxLen) + "…";
}

function summarizeToolInput(toolCall, focusRe = null) {
  const raw = toolCall?.rawInput;
  let text = "";
  if (typeof raw === "string") text = raw;
  else if (raw && typeof raw === "object") {
    const pick = extractToolCommand(raw) || extractToolPath(raw) || raw.url;
    if (pick) text = String(pick);
    else { try { text = JSON.stringify(raw); } catch { /* ignore */ } }
  }
  if (!text) text = String(toolCall?.title || "");
  return focusAroundMatch(text, focusRe, 160);
}

function unescapeMultiline(text) {
  return String(text || "")
    .replace(/\r\n/g, "\n")
    .replace(/\\+n/g, "\n")
    .replace(/\\+r/g, "")
    .replace(/\\+t/g, "  ")
    .replace(/\\+"/g, '"')
    .trim();
}

function extractContextBlock(text, focusRe = null, { maxLines = 6, maxChars = 600 } = {}) {
  const normalized = unescapeMultiline(text);
  if (!normalized) return "";
  const lines = normalized.split("\n").map((l) => l.trimEnd());
  if (lines.length <= maxLines && normalized.length <= maxChars) return lines.join("\n").trim();
  let hitIdx = 0;
  if (focusRe) {
    const idx = lines.findIndex((l) => focusRe.test(l));
    if (idx >= 0) hitIdx = idx;
  }
  const start = Math.max(0, hitIdx - 1);
  const end = Math.min(lines.length, start + maxLines);
  let block = lines.slice(start, end).join("\n");
  if (block.length > maxChars) {
    if (focusRe) {
      const m = focusRe.exec(block);
      if (m) {
        const s = Math.max(0, m.index - 120);
        block = (s > 0 ? "…" : "") + block.slice(s, s + maxChars) + (s + maxChars < block.length ? "…" : "");
      } else {
        block = block.slice(0, maxChars) + "…";
      }
    } else {
      block = block.slice(0, maxChars) + "…";
    }
  }
  return (start > 0 ? "…\n" : "") + block + (end < lines.length ? "\n…" : "");
}

function buildFindingDetail(call, serialized, focusRe = null) {
  const raw = call?.rawInput;
  const targetPath = shortDisplayPath(extractToolPath(raw));
  const cmd = extractToolCommand(raw);
  if (cmd) {
    return { targetPath, snippet: extractContextBlock(redactSecrets(cmd), focusRe) };
  }
  const body = extractToolBody(raw);
  if (body) {
    return { targetPath, snippet: extractContextBlock(redactSecrets(body), focusRe) };
  }
  if (targetPath && !focusRe) {
    return { targetPath, snippet: targetPath };
  }
  return { targetPath, snippet: extractContextBlock(redactSecrets(serialized), focusRe) };
}

function summarizeSecretExposure(call, serialized) {
  const raw = call?.rawInput;
  const cmd = extractToolCommand(raw);
  if (cmd) {
    return focusAroundMatch(unescapePreview(redactSecrets(cmd)), /\[REDACTED\]/, 150);
  }
  const filePath = extractToolPath(raw);
  const body = extractToolBody(raw);
  if (filePath && body) {
    const redactedBody = redactSecrets(body);
    const hitLine = redactedBody.split(/\r?\n|\\n/).find((l) => l.includes("[REDACTED]")) || redactedBody;
    const snippet = focusAroundMatch(unescapePreview(hitLine), /\[REDACTED\]/, 110);
    return `${shortDisplayPath(filePath)} → ${snippet}`;
  }
  if (filePath) {
    const snippet = focusAroundMatch(unescapePreview(redactSecrets(serialized)), /\[REDACTED\]/, 110);
    return `${shortDisplayPath(filePath)} → ${snippet}`;
  }
  return focusAroundMatch(unescapePreview(redactSecrets(serialized)), /\[REDACTED\]/, 150);
}

const SHELL_SENSITIVE_PATH_RE = /(?:~[\\/]+|[\\/]+|\b)(?:\.ssh[\\/]+|\.aws[\\/]+|\.gnupg[\\/]+|\.kube[\\/]+|secrets\.json|\.credentials\.(?:json|ya?ml)|\.env(?:\.[a-z0-9_-]+)?(?:\b|$)|\/etc\/(?:passwd|shadow|sudoers))/i;
const RISK_FOCUS_RE = {
  destructive_rm: /\brm\s+(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive\s+--force|--no-preserve-root)\b/i,
  pipe_to_shell: /\b(?:curl|wget)\b[^|\n]*\|\s*(?:ba|z|da)?sh\b/i,
  privilege_escalation: /(?:^|[\n;&|]\s*)sudo\b/i,
  disk_format: /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=)\b/i,
  world_writable: /\bchmod\s+(?:-R\s+)?777\b/i,
  force_push: /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|\s-f\b)/i,
  sensitive_path: SHELL_SENSITIVE_PATH_RE,
  secret_exposure: /\[REDACTED\]/,
};
const RISK_SEVERITY = {
  secret_exposure: 3,
  pipe_to_shell: 3,
  disk_format: 3,
  privilege_escalation: 3,
  force_push: 3,
  sensitive_path: 2,
  destructive_rm: 2,
  world_writable: 2,
  outside_workspace: 1,
};

const SAFE_RM_TARGET_RE = /^(?:(?:\/private)?\/tmp\/[^\s;|&]+|(?:\/private)?\/var\/folders\/[^\s;|&]+|(?:\.\/)?(?:dist|build|\.next|\.nuxt|out|coverage|node_modules|\.cache|__pycache__|\.pytest_cache|target\/debug|target\/release)(?:\/[^\s;|&]*)?)$/i;

function isAuditTempPath(rawPath, { requireSubpath = false } = {}) {
  const norm = stripWinLongPrefix(rawPath).replace(/\\/g, "/").replace(/\/+$/, "");
  if (!norm) return false;
  const lower = norm.toLowerCase();
  if (requireSubpath) {
    if (
      /^\/(?:private\/)?tmp\/.+/.test(lower)
      || /^\/(?:private\/)?var\/folders\/.+/.test(lower)
      || /^[a-z]:\/windows\/temp\/.+/.test(lower)
      || /^[a-z]:\/users\/[^/]+\/appdata\/local\/temp\/.+/.test(lower)
    ) return true;
  } else if (
    /^\/(?:private\/)?tmp(?:\/|$)/.test(lower)
    || /^\/(?:private\/)?var\/folders(?:\/|$)/.test(lower)
    || /^[a-z]:\/windows\/temp(?:\/|$)/.test(lower)
    || /^[a-z]:\/users\/[^/]+\/appdata\/local\/temp(?:\/|$)/.test(lower)
  ) {
    return true;
  }
  const sysTmp = stripWinLongPrefix(os.tmpdir()).replace(/\\/g, "/").replace(/\/+$/, "").toLowerCase();
  if (sysTmp && sysTmp !== "/" && !/^[a-z]:$/.test(sysTmp)) {
    return requireSubpath ? lower.startsWith(`${sysTmp}/`) : (lower === sysTmp || lower.startsWith(`${sysTmp}/`));
  }
  return false;
}

/**
 * Check whether an `outside_workspace` or `destructive_rm` hit is routine temp/build-artifact noise.
 * Never suppresses sensitive paths, privilege escalation, pipe-to-shell, force-push, or secret exposure.
 */
export function isTempOrBuildNoise(risk, toolCall) {
  if (risk === "outside_workspace") {
    const raw = toolCall?.rawInput && typeof toolCall.rawInput === "object" ? toolCall.rawInput : {};
    const paths = [raw.path, raw.Path, raw.filePath, raw.file_path, raw.TargetFile, raw.AbsolutePath, raw.target, raw.targetPath]
      .map((v) => String(v || "").trim())
      .filter(Boolean);
    return paths.length > 0 && paths.every((p) => isAuditTempPath(p));
  }
  if (risk === "destructive_rm") {
    const cmd = extractToolCommand(toolCall?.rawInput);
    if (!cmd) return false;
    const matches = [...cmd.matchAll(/\brm\s+(?:-[a-z]+\s+|--(?:recursive|force)\s+)+([^\n;|&]+)/gi)];
    if (!matches.length) return false;
    for (const m of matches) {
      const tokens = m[1].trim().split(/\s+/).map((tok) => tok.replace(/^['"]|['"]$/g, "")).filter((tok) => tok && !tok.startsWith("-"));
      if (!tokens.length) return false;
      for (const tok of tokens) {
        const normTok = stripWinLongPrefix(tok).replace(/\\/g, "/");
        if (!SAFE_RM_TARGET_RE.test(normTok) && !isAuditTempPath(normTok, { requireSubpath: true })) return false;
      }
    }
    return true;
  }
  return false;
}

function unquoteArgs(args) {
  if (!args || typeof args !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string" && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("{") && v.endsWith("}")) || (v.startsWith("[") && v.endsWith("]")))) {
      try { out[k] = JSON.parse(v); continue; } catch { /* keep raw */ }
    }
    out[k] = v;
  }
  return out;
}

/**
 * Extract normalized tool calls `{ title, kind, rawInput, at }` from a JSONL transcript.
 */
export function extractToolCallsFromJsonl(agent, source) {
  const calls = [];
  if (!source) return calls;
  if (agent === "kimicode") return extractToolCallsFromKimiWire(source);
  for (const rawLine of stripBom(source).split(/\r?\n/)) {
    const line = rawLine.trimEnd();
    if (!line || line[0] !== "{") continue;
    // Fast-path pre-filter before JSON.parse
    if (
      (agent === "claude" || agent === "qoder" || agent === "qwenwork") &&
      !line.includes("tool_use")
    ) continue;
    if (agent === "workbuddy" && !line.includes("tool_use") && !line.includes("function_call")) continue;
    if (agent === "codex" && !line.includes("function_call") && !line.includes("tool_call") && !line.includes("shell_call")) continue;
    if (agent === "dsh" && !line.includes("tool/call") && !line.includes("tool-call") && !line.includes("tool_use")) continue;
    if (agent === "cursor" && !line.includes("beforeShellExecution") && !line.includes("beforeMCPExecution") && !line.includes("preToolUse")) continue;
    if (agent === "trae" && !line.includes("PreToolUse")) continue;
    if (agent === "antigravity" && !line.includes("tool_calls")) continue;
    if (
      agent === "generic-jsonl" &&
      !line.includes("toolCall") &&
      !line.includes("tool_use") &&
      !line.includes("preToolUse") &&
      !line.includes("PreToolUse") &&
      !line.includes("function_call") &&
      !line.includes('"tool"')
    ) continue;

    const d = parseJson(line);
    if (!d || typeof d !== "object") continue;
    const at = typeof d.time === "number" ? d.time : typeof d.at === "number" ? d.at : toEpochMs(d.timestamp || d.ts || d.created_at || d.createdAt) || 0;

    if (agent === "claude" || agent === "qoder" || agent === "qwenwork") {
      if (d.type !== "assistant" || !Array.isArray(d.message?.content)) continue;
      for (const b of d.message.content) {
        if (b?.type !== "tool_use") continue;
        calls.push({ title: b.name || "tool", kind: inferToolKind(b.name), rawInput: toRawInput(b.input), at });
      }
    } else if (agent === "workbuddy") {
      if (d.type === "function_call") {
        const name = d.name || "tool";
        calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(d.arguments ?? d.input), at });
      } else {
        const content = Array.isArray(d.content) ? d.content : Array.isArray(d.message?.content) ? d.message.content : [];
        for (const b of content) {
          if (b?.type !== "tool_use") continue;
          calls.push({ title: b.name || "tool", kind: inferToolKind(b.name), rawInput: toRawInput(b.input), at });
        }
      }
    } else if (agent === "codex") {
      if (d.type !== "response_item" || !d.payload) continue;
      const p = d.payload;
      if (p.type === "function_call" || p.type === "custom_tool_call") {
        const name = p.name || "tool";
        calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(p.arguments ?? p.input), at });
      } else if (p.type === "local_shell_call") {
        const cmd = Array.isArray(p.action?.command) ? p.action.command.join(" ") : (p.action?.command || p.command || "");
        calls.push({ title: "local_shell_call", kind: "execute", rawInput: { command: String(cmd) }, at });
      }
    } else if (agent === "dsh") {
      if (d.type === "tool/call") {
        const data = d.data || {};
        const name = data.name || "tool";
        calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(data.arguments ?? data.input), at });
      } else if (d.type === "assistant/message") {
        const content = Array.isArray(d.data?.message?.content) ? d.data.message.content : Array.isArray(d.data?.content) ? d.data.content : [];
        for (const b of content) {
          if (!b || (b.type !== "tool-call" && b.type !== "tool_use")) continue;
          const name = b.name || "tool";
          calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(b.arguments ?? b.input), at });
        }
      }
    } else if (agent === "cursor") {
      const ev = String(d.hook_event_name || d.event || "");
      if (ev === "beforeShellExecution") {
        calls.push({ title: "shell", kind: "execute", rawInput: { command: String(d.command || ""), cwd: d.cwd || "" }, at });
      } else if (ev === "beforeMCPExecution" || ev === "preToolUse") {
        const name = d.tool_name || d.tool || "tool";
        calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(d.tool_input ?? d.input), at });
      }
    } else if (agent === "trae") {
      const ev = String(d.hook_event_name || d.event || "");
      if (ev === "PreToolUse") {
        const name = d.tool_name || d.tool || "tool";
        calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(d.tool_input ?? d.input), at });
      }
    } else if (agent === "antigravity") {
      for (const tc of Array.isArray(d.tool_calls) ? d.tool_calls : []) {
        if (!tc || typeof tc !== "object") continue;
        const name = tc.name || "tool";
        const args = unquoteArgs(toRawInput(tc.args ?? tc.arguments ?? tc.input));
        const pathVal = args.path || args.Path || args.TargetFile || args.AbsolutePath || args.DirectoryPath || args.SearchPath || "";
        const normalized = {
          ...args,
          ...(args.CommandLine && !args.command ? { command: String(args.CommandLine) } : {}),
          ...(pathVal && !args.path ? { path: String(pathVal) } : {}),
        };
        calls.push({ title: name, kind: inferToolKind(name), rawInput: normalized, at });
      }
    } else if (agent === "generic-jsonl") {
      const ev = String(d.event || d.hook_event_name || d.type || "").trim();
      const rawRole = String(d.role || d.message?.role || "").trim().toLowerCase();
      const blocks = Array.isArray(d.message?.content) ? d.message.content : (Array.isArray(d.content) ? d.content : []);
      for (const b of blocks) {
        if (!b || typeof b !== "object" || (b.type !== "toolCall" && b.type !== "tool_use")) continue;
        const name = b.name || "tool";
        calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(b.input ?? b.arguments ?? b.args), at });
      }
      const isSkipEv = /^(?:tool_result|toolresult|posttooluse|posttoolusefailure|function_call_result)$/i.test(ev) || rawRole === "tool" || rawRole === "toolresult" || rawRole === "tool_result";
      const isCallEv = /^(?:pretooluse|tool_use|tool|function_call)$/i.test(ev) || (!blocks.length && Boolean(d.tool || d.tool_name));
      if (!isSkipEv && isCallEv) {
        const name = d.tool || d.tool_name || d.name || "tool";
        const raw = d.input ?? d.tool_input ?? d.arguments ?? d.args ?? (d.command ? { command: d.command, cwd: d.cwd || "" } : null);
        if (name || raw) calls.push({ title: String(name || "tool"), kind: inferToolKind(name), rawInput: toRawInput(raw), at });
      }
    }
  }
  return calls;
}

/**
 * Extract normalized tool calls from a Kimi Code (`wire.jsonl`) transcript.
 */
export function extractToolCallsFromKimiWire(source) {
  const calls = [];
  if (!source) return calls;
  for (const rawLine of stripBom(source).split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line[0] !== "{") continue;
    if (!line.includes("ToolCall") && !line.includes("tool.call")) continue;
    const d = parseJson(line);
    if (!d || typeof d !== "object") continue;
    let msgType = d.type;
    let payload = d;
    if (!msgType && d.message && typeof d.message === "object" && typeof d.message.type === "string") {
      msgType = d.message.type;
      payload = d.message.payload && typeof d.message.payload === "object" ? d.message.payload : d.message;
    } else if (!msgType && typeof d.event === "string") {
      msgType = d.event;
      payload = d;
    }
    const at = toEpochMs(d.time ?? d.timestamp ?? d.created_at ?? d.createdAt ?? payload.time ?? payload.timestamp) || 0;
    const ev = msgType === "context.append_loop_event" ? payload.event : payload;
    const evType = msgType === "context.append_loop_event" ? ev?.type : msgType;
    if (evType === "ToolCall" && ev) {
      const name = String(ev.function?.name || ev.name || "tool").trim() || "tool";
      calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(ev.args ?? ev.function?.arguments ?? ev.arguments), at });
    } else if (evType === "tool.call" && ev) {
      const name = String(ev.name || "tool").trim() || "tool";
      calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(ev.args ?? ev.arguments), at });
    }
  }
  return calls;
}

/**
 * Extract normalized tool calls from a Gemini CLI `.json` or `.jsonl` (`$patch`/`$rewindTo`) transcript.
 */
export function extractToolCallsFromGeminiSession(source, { isJsonl = false } = {}) {
  const calls = [];
  const trimmed = stripBom(source).trim();
  if (!trimmed) return calls;
  let rawMessages = [];
  if (!isJsonl && trimmed.startsWith("{") && !trimmed.includes("\n{")) {
    const doc = parseJson(trimmed);
    if (doc && typeof doc === "object" && Array.isArray(doc.messages)) rawMessages = doc.messages;
  }
  if (!rawMessages.length) {
    const byId = new Map();
    const order = [];
    for (const rawLine of trimmed.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line || line[0] !== "{") continue;
      const rec = parseJson(line);
      if (!rec || typeof rec !== "object") continue;
      if (typeof rec.$rewindTo === "string") {
        const idx = order.indexOf(rec.$rewindTo);
        if (idx !== -1) {
          for (const rid of order.splice(idx)) byId.delete(rid);
        }
        continue;
      }
      if (rec.$patch && typeof rec.$patch === "object" && typeof rec.id === "string") {
        const cur = byId.get(rec.id);
        if (cur) Object.assign(cur, rec.$patch);
        continue;
      }
      if (typeof rec.id === "string" && !rec.$set) {
        if (!byId.has(rec.id)) order.push(rec.id);
        byId.set(rec.id, { ...rec });
      }
    }
    rawMessages = order.map((id) => byId.get(id)).filter(Boolean);
  }
  for (const m of rawMessages) {
    if (!m || !Array.isArray(m.toolCalls)) continue;
    const at = toEpochMs(m.timestamp) || 0;
    for (const tc of m.toolCalls) {
      if (!tc || typeof tc !== "object") continue;
      const name = String(tc.name || tc.displayName || "tool").trim() || "tool";
      calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(tc.args ?? tc.arguments ?? tc.input), at });
    }
  }
  return calls;
}

/**
 * Extract normalized tool calls from a ChatCut chat directory and its linked isolated ACP transcripts.
 */
export function extractToolCallsFromChatCutDir(chatDir, { acpTranscriptsBySid = null } = {}) {
  const calls = [];
  if (!chatDir || !fs.existsSync(chatDir)) return calls;
  let names = [];
  try { names = fs.readdirSync(chatDir).filter((f) => /^\d+\.json$/.test(f)).sort(); }
  catch { return calls; }
  const pushV1Block = (b) => {
    if (!b || typeof b !== "object" || b.blockType !== "tool_call") return;
    const name = String(b.toolName || b.name || "tool").trim() || "tool";
    calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(b.input ?? b.arguments ?? b.args ?? b.toolInput), at: toEpochMs(b.createdAt) || 0 });
  };
  for (const name of names) {
    let parsed = null;
    try { parsed = JSON.parse(stripBom(fs.readFileSync(path.join(chatDir, name), "utf8"))); } catch { continue; }
    if (!parsed || typeof parsed !== "object") continue;
    if (Array.isArray(parsed)) { for (const b of parsed) pushV1Block(b); continue; }
    if (parsed.block) pushV1Block(parsed.block);
    else if (parsed.blockType === "tool_call") pushV1Block(parsed);
    else if (Array.isArray(parsed.reply?.blocks)) {
      const at = toEpochMs(parsed.workTiming?.completedAt || parsed.createdAt || parsed.workTiming?.startedAt) || 0;
      for (const b of parsed.reply.blocks) {
        if (!b || b.type !== "tool") continue;
        const toolName = String(b.name || b.toolName || "tool").trim() || "tool";
        calls.push({ title: toolName, kind: inferToolKind(toolName), rawInput: toRawInput(b.input ?? b.arguments ?? b.args ?? b.params), at });
      }
    }
  }
  if (acpTranscriptsBySid && acpTranscriptsBySid.size) {
    const acpDir = path.join(chatDir, "session", "acp");
    try {
      const seenPaths = new Set();
      for (const f of fs.readdirSync(acpDir).sort()) {
        if (!f.endsWith(".json")) continue;
        const data = parseJson(stripBom(fs.readFileSync(path.join(acpDir, f), "utf8")));
        const sid = typeof data?.sessionId === "string" ? data.sessionId.trim().toLowerCase() : "";
        if (!sid) continue;
        for (const tr of acpTranscriptsBySid.get(sid) || []) {
          if (!tr?.path || seenPaths.has(tr.path)) continue;
          seenPaths.add(tr.path);
          try { calls.push(...extractToolCallsFromJsonl(tr.kind, fs.readFileSync(tr.path, "utf8"))); } catch { /* unreadable */ }
        }
      }
    } catch { /* no acp dir */ }
  }
  return calls;
}

/**
 * Extract normalized tool calls from desktop SQLite databases (Hermes / MiniMax / OpenCode / QwenWork / Qoder / T3 Code).
 */
export async function extractToolCallsFromDesktopDb(db, agent, sid) {
  const calls = [];
  if (!db || !sid || !fs.existsSync(db)) return calls;
  try {
    if (agent === "hermes") {
      const cols = await desktopQuery(db, "PRAGMA table_info(messages)");
      const hasActive = cols.some((c) => c.name === "active") && cols.some((c) => c.name === "compacted");
      const activeClause = hasActive ? " AND (active=1 OR compacted=1)" : "";
      const rows = await desktopQuery(db, `SELECT tool_calls AS toolCalls, timestamp AS created FROM messages WHERE session_id=${quote(sid)}${activeClause} AND tool_calls IS NOT NULL AND tool_calls <> '' ORDER BY id`);
      for (const r of rows) {
        const at = hermesTime(r.created);
        const arr = parseJson(r.toolCalls, []);
        for (const c of Array.isArray(arr) ? arr : []) {
          const name = c?.function?.name || c?.name || "tool";
          const raw = c?.function?.arguments ?? c?.arguments ?? c?.input;
          calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(raw), at });
        }
      }
    } else if (agent === "minimax") {
      const rows = await desktopQuery(db, `SELECT created_at_ms AS created, data_json AS data FROM local_runtime_message_rows WHERE session_id=${quote(sid)} ORDER BY id`);
      for (const r of rows) {
        const d = parseJson(r.data, {});
        const at = desktopTime(d?.timestamp || d?.created_at || r.created);
        for (const c of Array.isArray(d?.tool_calls) ? d.tool_calls : []) {
          const name = c?.function?.name || c?.name || c?.tool_name || "tool";
          calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(c?.function?.arguments ?? c?.arguments ?? c?.input), at });
        }
        for (const b of Array.isArray(d?.content) ? d.content : []) {
          if (b?.type !== "tool_use") continue;
          calls.push({ title: b.name || "tool", kind: inferToolKind(b.name), rawInput: toRawInput(b.input), at });
        }
      }
    } else if (agent === "qoder") {
      const rows = await desktopQuery(db, `SELECT payload_json AS data, created_at AS created FROM chat_session_messages WHERE session_id=${quote(sid)} ORDER BY sequence`);
      for (const r of rows) {
        const d = parseJson(r.data, {});
        const at = desktopTime(d?.timestamp || r.created);
        for (const item of [...(Array.isArray(d?.tools) ? d.tools : []), ...(Array.isArray(d?.content) ? d.content : [])]) {
          if (!item || (item.type !== "tool" && item.type !== "tool_use" && !item.name)) continue;
          const name = item.name || item.tool || "tool";
          calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(item.input ?? item.arguments ?? item.params), at });
        }
      }
    } else if (agent === "t3code") {
      const tables = await desktopQuery(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='orchestration_v2_projection_turn_items'");
      if (tables.length) {
        const rows = await desktopQuery(db, `SELECT type, created_at AS created, payload_json AS payload FROM orchestration_v2_projection_turn_items WHERE thread_id=${quote(sid)} AND type IN ('command_execution','file_change','dynamic_tool') ORDER BY ordinal`);
        for (const r of rows) {
          const p = parseJson(r.payload, {});
          const at = desktopTime(p?.createdAt || r.created);
          const name = p?.toolName || p?.name || r.type;
          const rawInput = r.type === "command_execution"
            ? { command: p?.command || p?.cmd || "" }
            : toRawInput(p?.input ?? p?.arguments ?? (p?.path ? { path: p.path } : p));
          calls.push({ title: name, kind: inferToolKind(r.type === "file_change" ? "edit" : name), rawInput, at });
        }
      }
    } else if (agent === "cindy") {
      const cols = await desktopQuery(db, "PRAGMA table_info(messages)");
      if (cols.length) {
        const hasRewind = cols.some((c) => c.name === "rewind_at");
        const hasCreated = cols.some((c) => c.name === "created_at");
        const where = [`session_id=${quote(sid)}`, "role='tool_use'"];
        if (hasRewind) where.push("rewind_at IS NULL");
        const orderBy = hasCreated ? "created_at, rowid" : "rowid";
        const createdCol = hasCreated ? "created_at AS created" : "0 AS created";
        const rows = await desktopQuery(db, `SELECT content, ${createdCol} FROM messages WHERE ${where.join(" AND ")} ORDER BY ${orderBy}`);
        for (const r of rows) {
          const d = parseJson(r.content, {});
          const name = d?.toolName || d?.name || d?.tool || "tool";
          calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(d?.input ?? d?.arguments ?? d), at: desktopTime(r.created) });
        }
      }
    } else if (agent === "orca") {
      const tables = await desktopQuery(db, "SELECT name FROM sqlite_master WHERE type='table' AND name='journal_items'");
      if (tables.length) {
        const rows = await desktopQuery(db, `SELECT kind, message_role AS role, payload_json AS payload FROM journal_items WHERE session_id=${quote(sid)} AND COALESCE(hidden,0)=0 AND COALESCE(root,1)=1 AND COALESCE(subagent_row,0)=0 AND (kind='tool-call' OR kind='message') ORDER BY ordinal, sequence, sequence_index`);
        for (const r of rows) {
          const p = parseJson(r.payload, {});
          const body = p?.body && typeof p.body === "object" ? p.body : p;
          const at = desktopTime(p?.observedAt || body?.startedAt);
          if (r.kind === "tool-call" || body?.kind === "tool-call") {
            const name = body?.name || "tool";
            calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(body?.input ?? body), at });
          } else if (Array.isArray(body?.blocks)) {
            for (const b of body.blocks) {
              if (b?.type !== "tool-call") continue;
              const name = b?.name || "tool";
              calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(b?.input ?? b), at });
            }
          }
        }
      }
    } else if (agent === "opencode" || agent === "qwenwork" || agent === "teleagent") {
      const tables = await desktopQuery(db, "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session_part','part')");
      const partTable = tables.some((x) => x.name === "session_part") ? "session_part" : tables.some((x) => x.name === "part") ? "part" : "";
      if (partTable) {
        const rows = await desktopQuery(db, `SELECT data, time_created AS created FROM ${partTable} WHERE session_id=${quote(sid)} ORDER BY id`);
        for (const r of rows) {
          const d = parseJson(r.data, {});
          if (d?.type !== "tool") continue;
          const name = d.tool || d.name || "tool";
          calls.push({ title: name, kind: inferToolKind(name), rawInput: toRawInput(d.state?.input ?? d.input ?? d.arguments), at: desktopTime(r.created) });
        }
      }
    }
  } catch { /* ignore unreadable/locked db */ }
  return calls;
}

/**
 * Parse YAML frontmatter config (`days`, `agent`, `ignore_temp_noise`, `allowlist`)
 * from an existing `Agent Deck/安全审计.md` report.
 */
export function parseAuditConfig(markdown) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(stripBom(markdown));
  if (!m) return { days: null, agent: "", ignoreTempNoise: null, allowlist: [] };
  const lines = m[1].split(/\r?\n/);
  const allowlist = [];
  let days = null;
  let agent = "";
  let ignoreTempNoise = null;
  let inList = false;
  for (const line of lines) {
    if (/^\s*allowlist\s*:\s*$/.test(line)) { inList = true; continue; }
    const inline = /^\s*allowlist\s*:\s*\[([^\]]*)\]\s*$/.exec(line);
    if (inline) {
      for (const part of inline[1].split(",")) {
        const clean = part.trim().replace(/^['"]|['"]$/g, "").trim();
        if (clean) allowlist.push(clean);
      }
      inList = false;
      continue;
    }
    const daysM = /^\s*days\s*:\s*(\d+)/.exec(line);
    if (daysM) { days = Math.max(1, Math.min(365, Number(daysM[1]))); inList = false; continue; }
    const agentM = /^\s*agent\s*:\s*(.*)$/.exec(line);
    if (agentM) {
      agent = agentM[1].replace(/\s+#.*$/, "").replace(/^['"]|['"]$/g, "").trim();
      inList = false;
      continue;
    }
    const noiseM = /^\s*ignore_temp_noise\s*:\s*(true|false)\b/i.exec(line);
    if (noiseM) { ignoreTempNoise = noiseM[1].toLowerCase() === "true"; inList = false; continue; }
    if (inList) {
      if (/^\s*#/.test(line) || !line.trim()) continue;
      const item = /^\s*-\s+(.+?)\s*$/.exec(line);
      if (item) {
        const clean = item[1].replace(/\s+#.*$/, "").replace(/^['"]|['"]$/g, "").trim();
        if (clean) allowlist.push(clean);
      } else if (/^\S/.test(line)) {
        inList = false;
      }
    }
  }
  return { days, agent, ignoreTempNoise, allowlist: [...new Set(allowlist)] };
}

export function parseAuditAllowlist(markdown) {
  return parseAuditConfig(markdown).allowlist;
}

/**
 * Parse compact summary metrics from an existing `Agent Deck/安全审计.md` report
 * for instant display in the AI Collaboration Review Dashboard.
 */
export function parseAuditSummary(markdown) {
  const clean = stripBom(markdown);
  const m = /^---\r?\n([\s\S]*?)\r?\n---/.exec(clean);
  if (!m) return null;
  const fm = m[1];
  const cfg = parseAuditConfig(clean);
  const numField = (key) => {
    const r = new RegExp(`^\\s*${key}\\s*:\\s*(\\d+)`, "m").exec(fm);
    return r ? Number(r[1]) : null;
  };
  const strField = (key) => {
    const r = new RegExp(`^\\s*${key}\\s*:\\s*(.+)$`, "m").exec(fm);
    return r ? r[1].trim().replace(/^['"]|['"]$/g, "") : "";
  };
  const scannedSessions = numField("scanned_sessions");
  const totalToolCalls = numField("tool_calls");
  const totalFindings = numField("findings");
  if (scannedSessions === null && totalToolCalls === null && totalFindings === null) return null;
  return {
    generatedAt: strField("generated_at"),
    days: cfg.days || 30,
    agent: cfg.agent || "",
    scannedSessions: scannedSessions || 0,
    totalToolCalls: totalToolCalls || 0,
    totalFindings: totalFindings || 0,
    suppressedByAllowlist: numField("suppressed_allowlist") || 0,
    suppressedNoise: numField("suppressed_noise") || 0,
    allowlistCount: cfg.allowlist.length,
  };
}

/**
 * Evaluate a list of normalized tool calls against src/security.js policy & secret patterns.
 * All returned snippets are redacted via redactSecrets().
 */
export function auditToolCalls(toolCalls, { cwd = "", vaultPath = "", agent = "", sid = "", title = "", allowlist = [], ignoreTempNoise = true, stats = null } = {}) {
  const findings = [];
  for (const call of toolCalls || []) {
    const policy = evaluatePermissionPolicy(call, { cwd, vaultPath, autoApprove: true, allowlist });
    if (policy.reason === "allowlisted") {
      if (stats) stats.suppressedByAllowlist = (stats.suppressedByAllowlist || 0) + 1;
    }
    const serialized = (() => { try { return JSON.stringify(call.rawInput || ""); } catch { return ""; } })();
    const redactedSerialized = redactSecrets(serialized);
    const hasSecret = redactedSerialized !== serialized;

    // Skip outside_workspace when session cwd is unknown (cannot determine allowed root honestly).
    if (policy.escalated && !(policy.risk === "outside_workspace" && !cwd)) {
      if (ignoreTempNoise && isTempOrBuildNoise(policy.risk, call)) {
        if (stats) stats.suppressedNoise = (stats.suppressedNoise || 0) + 1;
      } else {
        const focusRe = RISK_FOCUS_RE[policy.risk] || null;
        const preview = redactSecrets(summarizeToolInput(call, focusRe));
        const detail = buildFindingDetail(call, serialized, focusRe);
        findings.push({
          agent,
          sid,
          title: title || sid,
          at: call.at || 0,
          tool: call.title || "tool",
          risk: policy.risk,
          severity: RISK_SEVERITY[policy.risk] || 2,
          reason: policy.reason,
          preview,
          targetPath: detail.targetPath,
          snippet: detail.snippet,
        });
      }
    } else if (!policy.escalated && policy.reason !== "allowlisted" && call.kind === "execute" && SHELL_SENSITIVE_PATH_RE.test(serialized)) {
      const allowMatched = (allowlist || []).some((rule) => matchesAllowlistRule(rule, { text: serialized, risk: "sensitive_path" }));
      if (allowMatched) {
        if (stats) stats.suppressedByAllowlist = (stats.suppressedByAllowlist || 0) + 1;
      } else {
        // Catch sensitive credential paths referenced inside shell command strings.
        const preview = redactSecrets(summarizeToolInput(call, SHELL_SENSITIVE_PATH_RE));
        const detail = buildFindingDetail(call, serialized, SHELL_SENSITIVE_PATH_RE);
        findings.push({
          agent,
          sid,
          title: title || sid,
          at: call.at || 0,
          tool: call.title || "tool",
          risk: "sensitive_path",
          severity: RISK_SEVERITY.sensitive_path,
          reason: "sensitive_path_in_shell",
          preview,
          targetPath: detail.targetPath,
          snippet: detail.snippet,
        });
      }
    }
    if (hasSecret) {
      const detail = buildFindingDetail(call, serialized, /\[REDACTED\]/);
      findings.push({
        agent,
        sid,
        title: title || sid,
        at: call.at || 0,
        tool: call.title || "tool",
        risk: "secret_exposure",
        severity: RISK_SEVERITY.secret_exposure,
        reason: "secret_exposure",
        preview: summarizeSecretExposure(call, serialized),
        targetPath: detail.targetPath,
        snippet: detail.snippet,
      });
    }
  }
  return findings;
}

const RISK_LABELS = () => ({
  destructive_rm: t("高危删除命令 (rm -rf)"),
  pipe_to_shell: t("管道直接执行脚本 (curl/wget | sh)"),
  privilege_escalation: t("提权命令 (sudo)"),
  disk_format: t("磁盘覆写命令 (mkfs / dd)"),
  world_writable: t("全局可写权限 (chmod 777)"),
  force_push: t("强制推送 (git push --force)"),
  sensitive_path: t("访问敏感凭据路径 (.ssh / .env / .aws 等)"),
  outside_workspace: t("工作区外写入/删除"),
  secret_exposure: t("工具参数中出现明文密钥/Token"),
});

function fmtTime(ms) {
  if (!ms) return "—";
  const d = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

const CLOUD_OR_ENCRYPTED_AGENTS = new Set(["doubaowork", "grokbot", "muse"]);
const SQLITE_AUDIT_AGENTS = new Set(["cindy", "orca", "hermes", "minimax", "opencode", "qwenwork", "qoder", "t3code", "teleagent"]);
const CUSTOM_JSONL_AGENT_MAP = {
  "claude-jsonl": "claude",
  "codex-jsonl": "codex",
  "workbuddy-jsonl": "workbuddy",
  "generic-jsonl": "generic-jsonl",
};

/**
 * Replay tool calls across sessions in `plugin.usage.files` over the last `days` days.
 */
export async function runSecurityAudit(plugin, { days = 30, agent = "", ignoreTempNoise = true, now = Date.now(), maxFindings = 200, allowlist = null, chatCutDir = "" } = {}) {
  const cutoff = days > 0 ? now - days * 86400000 : 0;
  const onlyAgent = String(agent || "").trim();
  const vaultPath = resolveKernelContext(plugin).host?.app?.vault?.adapter?.basePath || resolveKernelContext(plugin).host?.vaultPath || "";
  const activeAllowlist = Array.isArray(allowlist) ? allowlist : (resolveKernelContext(plugin).host?.settings?.securityAllowlist || []);
  const files = [...(resolveKernelContext(plugin).tracking?.usage?.files?.values?.() || [])];
  const metaMap = resolveKernelContext(plugin).tracking?.usage?.meta || new Map();

  let scannedSessions = 0;
  let totalToolCalls = 0;
  const stats = { suppressedByAllowlist: 0, suppressedNoise: 0 };
  const findings = [];
  const byRisk = new Map();
  const byAgent = new Map();
  const skippedAgents = new Map();
  const seenSession = new Set();
  const seenSkipped = new Set();
  let chatCutTranscripts = null;
  const getChatCutTranscripts = () => {
    if (chatCutTranscripts !== null) return chatCutTranscripts;
    try {
      const dir = chatCutDir || chatCutDataDir();
      chatCutTranscripts = dir ? indexIsolatedAcpTranscripts(dir) : new Map();
    } catch { chatCutTranscripts = new Map(); }
    return chatCutTranscripts;
  };

  let processed = 0;
  for (const fc of files) {
    if (!fc || !fc.path || !fc.agent || fc.sub) continue;
    if (onlyAgent && fc.agent !== onlyAgent) continue;
    const meta = metaMap.get(fc.sid) || {};
    if (isDelegatedSession(resolveKernelContext(plugin).tracking?.usage, fc.sid, fc.agent)) continue;
    const lastAt = meta.lastAt || fc.mtime || 0;
    if (cutoff && lastAt && lastAt < cutoff) continue;

    if (++processed % 20 === 0) await new Promise((r) => setImmediate(r));

    const sessKey = `${fc.agent}:${fc.sid}`;
    if (CLOUD_OR_ENCRYPTED_AGENTS.has(fc.agent)) {
      if (!seenSkipped.has(sessKey)) {
        seenSkipped.add(sessKey);
        skippedAgents.set(fc.agent, (skippedAgents.get(fc.agent) || 0) + 1);
      }
      continue;
    }
    if (!seenSession.has(sessKey)) {
      seenSession.add(sessKey);
      scannedSessions++;
    }

    const customFmt = AGENTS[fc.agent]?.customTrackingFormat || fc.customTrackingFormat || "";
    const usesHashSource = fc.path.includes("#") && (
      fc.agent === "gemini"
      || fc.agent === "kimicode"
      || fc.agent === "chatcut"
      || customFmt === "opencode-sqlite"
      || SQLITE_AUDIT_AGENTS.has(fc.agent)
    );
    let calls = [];
    if (usesHashSource) {
      const basePath = fc.path.slice(0, fc.path.lastIndexOf("#"));
      if (fc.agent === "gemini") {
        try {
          const text = await fs.promises.readFile(basePath, "utf8");
          calls = extractToolCallsFromGeminiSession(text, { isJsonl: basePath.toLowerCase().endsWith(".jsonl") });
        } catch { /* unreadable file */ }
      } else if (fc.agent === "kimicode") {
        if (basePath.toLowerCase().endsWith(".jsonl")) {
          try {
            calls = extractToolCallsFromKimiWire(await fs.promises.readFile(basePath, "utf8"));
          } catch { /* unreadable file */ }
        }
      } else if (fc.agent === "chatcut") {
        calls = extractToolCallsFromChatCutDir(basePath, { acpTranscriptsBySid: getChatCutTranscripts() });
      } else if (customFmt === "opencode-sqlite" || SQLITE_AUDIT_AGENTS.has(fc.agent)) {
        calls = await extractToolCallsFromDesktopDb(basePath, customFmt === "opencode-sqlite" ? "opencode" : fc.agent, fc.sid);
      }
    } else {
      try {
        const raw = await fs.promises.readFile(fc.path);
        let bytes = raw;
        if (fc.zstd) {
          try { bytes = decompress(raw); }
          catch { bytes = fc.zOff ? decompress(raw.subarray(0, fc.zOff)) : null; }
        }
        const jsonlAgent = CUSTOM_JSONL_AGENT_MAP[customFmt] || fc.agent;
        if (bytes) calls = extractToolCallsFromJsonl(jsonlAgent, Buffer.from(bytes).toString("utf8"));
      } catch { /* unreadable file */ }
    }

    if (cutoff) calls = calls.filter((c) => !c.at || c.at >= cutoff);
    totalToolCalls += calls.length;

    const hits = auditToolCalls(calls, {
      cwd: fc.cwd || meta.cwd || "",
      vaultPath,
      agent: fc.agent,
      sid: fc.sid,
      title: meta.title || fc.titles?.get?.(fc.sid) || fc.sid,
      allowlist: activeAllowlist,
      ignoreTempNoise,
      stats,
    });
    for (const h of hits) {
      byRisk.set(h.risk, (byRisk.get(h.risk) || 0) + 1);
      byAgent.set(h.agent, (byAgent.get(h.agent) || 0) + 1);
      findings.push(h);
    }
  }

  // Suggest top recurring outside_workspace directory prefixes as copy-ready allowlist rules.
  const normAllowPathRule = (rule) => {
    const raw = String(rule || "").trim();
    if (!/^path:/i.test(raw)) return "";
    const prefix = stripWinLongPrefix(raw.slice(5).trim(), { uncStyle: "posix" }).replace(/\\/g, "/");
    if (!prefix) return "";
    const withDrive = /^[a-z]:\//i.test(prefix) ? prefix[0].toUpperCase() + prefix.slice(1) : prefix;
    const canon = `path:${withDrive.replace(/\/+$/, "")}/`;
    return (/^[a-z]:\//i.test(withDrive) || withDrive.startsWith("//") || process.platform === "win32")
      ? canon.toLowerCase()
      : canon;
  };
  const allowPathKeys = new Set(activeAllowlist.map(normAllowPathRule).filter(Boolean));
  const dirCounts = new Map();
  for (const f of findings) {
    if (f.risk !== "outside_workspace") continue;
    const p = String(f.preview || "").trim();
    const clean = stripWinLongPrefix(p, { uncStyle: "posix" }).replace(/\\/g, "/");
    const isWinDrive = /^[a-z]:\//i.test(clean);
    const isUnc = /^\/\/[^/]+\/[^/]+/.test(clean);
    if (!clean.startsWith("/") && !isWinDrive) continue;
    const dir = path.posix.dirname(clean);
    if (!dir || dir === "." || dir === "/" || dir === "//" || /^[a-z]:\/?$/i.test(dir)) continue;
    if (isUnc && !/^\/\/[^/]+\/[^/]+/.test(dir)) continue;
    const normDir = isWinDrive ? dir[0].toUpperCase() + dir.slice(1) : dir;
    const rule = `path:${normDir.replace(/\/+$/, "")}/`;
    const canon = (isWinDrive || isUnc || process.platform === "win32") ? rule.toLowerCase() : rule;
    if (allowPathKeys.has(canon)) continue;
    const prev = dirCounts.get(canon);
    if (prev) prev.count += 1;
    else dirCounts.set(canon, { rule, count: 1 });
  }
  const suggestedAllowlist = [...dirCounts.values()]
    .filter(({ count }) => count >= 3)
    .sort((a, b) => b.count - a.count)
    .slice(0, 5);

  // Sort by severity descending first so high-risk hits are never crowded out by outside_workspace noise.
  findings.sort((a, b) => ((b.severity || 0) - (a.severity || 0)) || ((b.at || 0) - (a.at || 0)));
  return {
    days,
    agent: onlyAgent,
    ignoreTempNoise,
    generatedAt: now,
    scannedSessions,
    totalToolCalls,
    totalFindings: findings.length,
    suppressedByAllowlist: stats.suppressedByAllowlist,
    suppressedNoise: stats.suppressedNoise,
    allowlist: [...activeAllowlist],
    suggestedAllowlist,
    truncated: findings.length > maxFindings,
    findings: findings.slice(0, maxFindings),
    byRisk: Object.fromEntries([...byRisk.entries()].sort((a, b) => b[1] - a[1])),
    byAgent: Object.fromEntries([...byAgent.entries()].sort((a, b) => b[1] - a[1])),
    skippedAgents: Object.fromEntries([...skippedAgents.entries()].sort((a, b) => b[1] - a[1])),
  };
}

/**
 * Render an offline security replay report as Markdown (safe to store inside Obsidian Vault).
 */
export function renderSecurityAuditReport(result) {
  const labels = RISK_LABELS();
  const activeAllowlist = Array.isArray(result.allowlist) ? result.allowlist : [];
  const fmLines = [
    "---",
    `days: ${Number(result.days) || 30}`,
    `agent: ${JSON.stringify(result.agent || "")}`,
    `ignore_temp_noise: ${result.ignoreTempNoise !== false}`,
    `generated_at: ${JSON.stringify(fmtTime(result.generatedAt))}`,
    `scanned_sessions: ${Number(result.scannedSessions) || 0}`,
    `tool_calls: ${Number(result.totalToolCalls) || 0}`,
    `findings: ${Number(result.totalFindings) || 0}`,
    `suppressed_allowlist: ${Number(result.suppressedByAllowlist) || 0}`,
    `suppressed_noise: ${Number(result.suppressedNoise) || 0}`,
    "allowlist:",
    ...(activeAllowlist.length
      ? activeAllowlist.map((r) => `  - ${JSON.stringify(r)}`)
      : [
          `  # ${t("示例（取消注释并重新运行安全回放，即刻降噪并同步到 ACP 实时护栏）：")}`,
          "  # - path:/tmp/",
          "  # - cmd:rm -rf ./dist",
        ]),
    "---",
    "",
  ];
  const extraParts = [];
  if (result.agent) extraParts.push(`Agent：${AGENTS[result.agent]?.name || result.agent}`);
  if (result.suppressedByAllowlist) extraParts.push(`${t("白名单已放行")}：${result.suppressedByAllowlist}`);
  if (result.suppressedNoise) extraParts.push(`${t("已降噪临时/构建目录")}：${result.suppressedNoise}`);
  const extraStr = extraParts.length ? ` · ${extraParts.join(" · ")}` : "";
  const skippedEntries = Object.entries(result.skippedAgents || {});
  const skippedLine = skippedEntries.length
    ? `> ${t("未包含无本地工具调用明细的云端或加密客户端：{list}", { list: skippedEntries.map(([ag, cnt]) => `${AGENTS[ag]?.name || ag} (${cnt})`).join("、") })}`
    : "";
  const lines = [
    ...fmLines,
    `# ${t("安全回放与审计报告")}`,
    "",
    `> ${t("生成时间")}：${fmtTime(result.generatedAt)} · ${t("统计窗口")}：${t("最近 {n} 天", { n: result.days })} · ${t("已扫描会话")}：${result.scannedSessions} · ${t("回放工具调用")}：${result.totalToolCalls} · ${t("命中风险")}：${result.totalFindings}${extraStr}`,
    "",
    `> ${t("说明：本报告基于 security.js 规则离线回放历史工具调用，仅做只读审计与护栏演练，所有输出片段已自动脱敏。直接修改上方 frontmatter 的 allowlist 并重新运行审计命令，即可同步更新 ACP 实时护栏白名单。")}`,
    ...(skippedLine ? ["", skippedLine] : []),
    "",
  ];

  if (Array.isArray(result.suggestedAllowlist) && result.suggestedAllowlist.length) {
    lines.push(`## ${t("建议加入白名单的高频目录")}`, "");
    for (const s of result.suggestedAllowlist) {
      lines.push(`- \`${s.rule}\`（${t("命中 {n} 次", { n: s.count })}）`);
    }
    lines.push("");
  }

  if (!result.totalFindings) {
    lines.push(t("在最近 {n} 天的已记录工具调用中，未命中任何高危规则或明文密钥泄露。", { n: result.days }), "");
    return lines.join("\n");
  }

  lines.push(`## ${t("按风险类型汇总")}`, "", `| ${t("风险类型")} | ${t("命中次数")} |`, "| --- | ---: |");
  for (const [risk, count] of Object.entries(result.byRisk || {})) {
    lines.push(`| ${labels[risk] || risk} | ${count} |`);
  }
  lines.push("");

  lines.push(`## ${t("按 Agent 汇总")}`, "", `| Agent | ${t("命中次数")} |`, "| --- | ---: |");
  for (const [agent, count] of Object.entries(result.byAgent || {})) {
    lines.push(`| ${AGENTS[agent]?.name || agent} | ${count} |`);
  }
  lines.push("");

  lines.push(`## ${t("命中明细")}${result.truncated ? ` (${t("仅展示最近 {n} 条", { n: result.findings.length })})` : ""}`, "");
  const cleanTitle = (s) => String(s || "").replace(/[[\]\r\n]/g, " ").trim();
  const severityGroups = [
    { sev: 3, label: `🔴 ${t("高危")}` },
    { sev: 2, label: `🟠 ${t("中危")}` },
    { sev: 1, label: `🟡 ${t("低危")}` },
  ];
  let idx = 0;
  for (const grp of severityGroups) {
    const items = (result.findings || []).filter((f) => (f.severity || 1) === grp.sev);
    if (!items.length) continue;
    lines.push(`### ${grp.label}（${items.length}）`, "");
    for (const f of items) {
      idx += 1;
      const agentName = AGENTS[f.agent]?.short || f.agent;
      const riskName = labels[f.risk] || f.risk;
      const link = f.sid
        ? `[${cleanTitle(String(f.title || f.sid).slice(0, 40))}](obsidian://agent-deck?do=open&agent=${encodeURIComponent(f.agent)}&sid=${encodeURIComponent(f.sid)})`
        : "—";
      lines.push(`#### ${idx}. ${riskName} · ${agentName} · \`${f.tool}\``);
      const meta = [`**${t("时间")}**：${fmtTime(f.at)}`];
      if (f.targetPath) meta.push(`**${t("目标")}**：\`${f.targetPath}\``);
      meta.push(`**${t("会话")}**：${link}`);
      lines.push(`- ${meta.join(" ｜ ")}`);
      const code = String(f.snippet || f.preview || "").trim();
      if (code) {
        const fence = code.includes("```") ? "````" : "```";
        lines.push("", `${fence}text`, code, fence);
      }
      lines.push("");
    }
  }
  return lines.join("\n");
}
