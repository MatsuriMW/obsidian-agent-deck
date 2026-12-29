// Generic JSONL event stream adapter, diagnostics, and AI integration prompt
// builder for user-configured Custom Tracking Sources.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { decompress } from "fzstd";
import { agentDeckHomeDir, osLocalAppDataDir, osUserDataDir, pathKey, splitLines, stripBom, toEpochMs } from "../infra/platform.js";
import { querySqliteRows } from "../infra/sqlite.js";
import { safeNonNegFinite } from "./transcript-usage-core.js";
import { isPromptText, parseBtwPrompt } from "../core/prompt-text.js";
import { currentLanguage, t } from "../i18n.js";
import {
  defaultCustomTrackingDir,
  normalizeCustomTrackingId,
  resolveCustomTrackingPath,
} from "../tracking/custom-tracking.js";
import {
  CUSTOM_SKIP_DIRS as SKIP_DIRS,
  SKIP_SQLITE_NAMES,
  hasSqliteMagicHeader,
  hasSqliteMagicHeaderAsync,
  isCandidateSqliteFile,
  isSkippedCustomDir,
  resolveDirEntryAsync,
  resolveDirEntrySync,
} from "./sqlite-session-helpers.js";

export {
  SKIP_DIRS,
  SKIP_SQLITE_NAMES,
  hasSqliteMagicHeader,
  hasSqliteMagicHeaderAsync,
  isSkippedCustomDir,
  resolveDirEntryAsync,
  resolveDirEntrySync,
};

const VALID_STATES = new Set(["run", "wait", "error", "done", "cancelled", "limit"]);
const AUTOLOG_PATH_RE = /(?:^|[\\/])agent-deck-autolog(?:[\\/]|$)/i;

function extractTextContent(val) {
  if (typeof val === "string") return val;
  if (Array.isArray(val)) {
    return val
      .filter((b) => b && (typeof b === "string" || !b.type || ["text", "input_text", "output_text"].includes(b.type)))
      .map((b) => (typeof b === "string" ? b : b.text || ""))
      .join("\n");
  }
  return "";
}

function firstNonEmpty(...vals) {
  for (const v of vals) {
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}

function normalizeGenericRecord(d, { fallbackSid = "", fallbackMs = 0 } = {}) {
  if (!d || typeof d !== "object" || Array.isArray(d)) return null;

  const ev = String(d.event || d.hook_event_name || d.type || "").trim();
  const msg = d.message && typeof d.message === "object" && !Array.isArray(d.message) ? d.message : null;
  const rawRole = String(d.role || msg?.role || "").trim().toLowerCase();
  if (rawRole === "system" || rawRole === "developer") return null;
  const sid = String(
    d.sid
      || d.sessionId
      || d.session_id
      || d.conversation_id
      || (ev === "session" && typeof d.id === "string" ? d.id : "")
      || fallbackSid
      || "",
  ).trim();
  const ms = toEpochMs(
    d.at ?? d.timestamp ?? d.time ?? d.created_at ?? d.createdAt ?? msg?.timestamp ?? d.startTime ?? d.lastUpdated,
  ) || Number(fallbackMs) || 0;
  const cwd = String(
    d.cwd
      || d.working_directory
      || d["working-directory"]
      || (Array.isArray(d.workspace_roots) ? d.workspace_roots[0] : "")
      || "",
  ).trim();
  const title = firstNonEmpty(d.title, d.session_title, d.customTitle, d.aiTitle);
  const parentSid = String(d.parentSid || d.parent_session_id || d.parent_conversation_id || "").trim();
  const isSubagent = Boolean(d.isSubagent || d.is_subagent);
  const archived = typeof d.archived === "boolean" ? d.archived : null;
  const model = firstNonEmpty(d.model, d.model_id, d.modelId, msg?.model);
  const id = String(d.id || d.uuid || d.msgId || msg?.id || "").trim();

  const contentBlocks = Array.isArray(msg?.content) ? msg.content : (Array.isArray(d.content) ? d.content : []);
  const lastToolBlock = contentBlocks
    .filter((b) => b && typeof b === "object" && (b.type === "toolCall" || b.type === "tool_use"))
    .at(-1) || null;
  const toolName = firstNonEmpty(d.tool, d.tool_name, d.name, lastToolBlock?.name);
  const toolInput = d.input ?? d.tool_input ?? d.arguments ?? lastToolBlock?.arguments ?? lastToolBlock?.input ?? null;
  const rawText = firstNonEmpty(
    extractTextContent(d.text),
    extractTextContent(d.content),
    extractTextContent(msg?.content),
    extractTextContent(msg?.parts),
    typeof d.prompt === "string" ? d.prompt : "",
    typeof d.last_assistant_message === "string" ? d.last_assistant_message : "",
  );

  let kind = "";
  if (rawRole === "user" || /^(?:user|user_message|userpromptsubmit|beforesubmitprompt)$/i.test(ev) || (!rawRole && !ev && typeof d.prompt === "string" && d.prompt.trim())) {
    kind = "user";
  } else if (rawRole === "assistant" || rawRole === "model" || /^(?:assistant|assistant_message|model|gemini|stop|afteragentresponse)$/i.test(ev) || (!rawRole && !ev && typeof d.last_assistant_message === "string" && d.last_assistant_message.trim())) {
    kind = "assistant";
  } else if (rawRole === "tool" || rawRole === "toolresult" || rawRole === "tool_result" || /^(?:tool|tool_use|pretooluse|posttooluse|posttoolusefailure)$/i.test(ev) || (!rawRole && Boolean(d.tool || d.tool_name))) {
    kind = "tool";
  } else if (/^(?:sessionend|session_end)$/i.test(ev)) {
    kind = "end";
  } else if (
    /^(?:session|session_meta|sessionstart|title|session_title)$/i.test(ev)
    || (ev === "model_change" && model)
    || (!rawRole && !ev && Boolean(d.sid || d.sessionId || d.session_id || d.conversation_id) && Boolean(d.startTime || d.lastUpdated || d.projectHash || d.kind))
    || title
    || cwd
    || archived !== null
  ) {
    kind = "meta";
  } else {
    return null;
  }

  const u = (d.usage && typeof d.usage === "object")
    ? d.usage
    : ((msg?.usage && typeof msg.usage === "object") ? msg.usage : {});
  const tok = d.tokens && typeof d.tokens === "object" ? d.tokens : {};
  const out = safeNonNegFinite(d.outTok ?? d.output_tokens ?? u.output_tokens ?? u.outputTokens ?? u.output ?? tok.output);
  const inRaw = safeNonNegFinite(d.inTok ?? d.input_tokens ?? u.input_tokens ?? u.inputTokens ?? u.input ?? tok.input);
  const cacheWrite = safeNonNegFinite(
    d.cacheWrite ?? d.cache_write_tokens ?? d.cache_creation_input_tokens ?? u.cache_creation_input_tokens ?? u.cache_write_tokens ?? u.cacheWrite,
  );
  const cached = safeNonNegFinite(
    d.cacheRead ?? d.cache_read_tokens ?? d.cache_read_input_tokens ?? u.cache_read_input_tokens ?? u.cache_read_tokens ?? u.cacheRead ?? tok.cached,
  );
  const fresh = inRaw + cacheWrite;

  const rawState = String(d.state || "").trim().toLowerCase();
  let explicitState = VALID_STATES.has(rawState) ? rawState : "";
  const status = String(d.status || d.stopReason || d.stop_reason || msg?.stopReason || msg?.stop_reason || "").trim().toLowerCase();
  const errorText = firstNonEmpty(d.error, d.error_message, msg?.errorMessage, msg?.error);
  const isFailure = /^(?:posttoolusefailure)$/i.test(ev) || /error|failed/i.test(status) || Boolean(errorText) || Boolean(msg?.isError || d.isError);
  const isToolEnd = /^(?:posttooluse)$/i.test(ev) || rawRole === "toolresult" || rawRole === "tool_result";
  if (kind === "assistant" && !explicitState && /^(?:tooluse|tool_use|tool-calls|tool_calls)$/.test(status)) {
    explicitState = "run";
  }

  return {
    ev,
    kind,
    id,
    sid,
    ms,
    cwd,
    title,
    parentSid,
    isSubagent,
    archived,
    model: model && model !== "unknown" ? model : "",
    text: rawText,
    step: firstNonEmpty(d.step),
    toolName,
    toolInput,
    isToolEnd,
    isFailure,
    errorText,
    explicitState,
    out,
    fresh,
    cached,
  };
}

function shouldUpdateFallbackSid(currentSid, rec) {
  return Boolean(rec?.sid && (!currentSid || rec.kind === "meta" || rec.kind === "user" || rec.kind === "assistant"));
}

export function ingestGenericJsonlLine(ctx, line, fc, touched) {
  const trimmed = String(line || "").trim();
  if (!trimmed) return;
  let d;
  try { d = JSON.parse(trimmed); } catch { return; }

  const rec = normalizeGenericRecord(d, {
    fallbackSid: "",
    fallbackMs: fc.mtime || Date.now(),
  });
  if (!rec) return;

  const { usage, startRound, finishRound, stepText } = ctx;
  const sid = rec.sid || fc.sid;
  if (!sid) return;
  if (rec.cwd && AUTOLOG_PATH_RE.test(rec.cwd)) return;
  const isMulti = Boolean(fc.lives?.size || (fc.live && fc.live.sid && fc.live.sid !== sid));
  const prevLive = isMulti ? fc.lives?.get(sid) : fc.live;
  const effCwd = rec.cwd || prevLive?.cwd || (isMulti ? "" : fc.cwd) || "";
  if (AUTOLOG_PATH_RE.test(String(effCwd || fc.path || ""))) return;
  const hasStreamSid = Boolean(fc._streamSidSet || (fc.sid && fc.id && fc.sid !== fc.id));
  if (rec.sid && shouldUpdateFallbackSid(hasStreamSid ? fc.sid : "", rec)) {
    fc.sid = sid;
    fc._streamSidSet = true;
  } else if (!fc.sid) {
    fc.sid = sid;
  }
  if (!isMulti) {
    if (rec.cwd) fc.cwd = rec.cwd;
    if (rec.model) fc.model = rec.model;
  }
  fc.app = fc.app || "custom";

  if (rec.parentSid && rec.parentSid !== sid) {
    fc.parentSid = rec.parentSid;
    fc.isSubagent = true;
    usage.markSubagent?.(sid, rec.parentSid, true);
  } else if (rec.isSubagent) {
    fc.isSubagent = true;
    usage.markSubagent?.(sid, fc.parentSid, true);
  }

  if (rec.archived !== null) {
    if (rec.archived) usage.archived?.add(sid);
    else usage.archived?.delete(sid);
    const curMeta = usage.meta.get(sid);
    if (curMeta && Boolean(curMeta.archived) !== rec.archived) {
      curMeta.archived = rec.archived;
      usage.dirty = true;
    }
  }

  if (rec.title) {
    if (usage.noteClientTitle) usage.noteClientTitle(sid, rec.title, { fc, custom: Boolean(d.customTitle) });
    else {
      fc.titles.set(sid, rec.title);
      usage.titles?.set(sid, rec.title);
    }
  }

  if (rec.kind === "meta") {
    const existing = usage.meta.get(sid);
    if (rec.ms && usage.stale(fc.agent, rec.ms) && !existing) return;
    usage.noteMeta(fc, sid, {
      ...(rec.title || existing?.title ? { title: rec.title || existing?.title || "" } : {}),
      cwd: effCwd || existing?.cwd || "",
      app: fc.app,
      model: rec.model || prevLive?.model || (isMulti ? "" : fc.model) || existing?.model || "",
      lastAt: Math.max(rec.ms || 0, existing?.lastAt || 0),
      ...(rec.archived !== null ? { archived: rec.archived } : {}),
    });
    return;
  }

  if (!rec.ms || usage.stale(fc.agent, rec.ms)) return;

  const { key, day, s } = usage.touchSess(fc, touched, rec.ms, sid, effCwd, fc.app);
  const v = usage.liveOf(fc, sid, rec.ms);
  v.cwd = effCwd || v.cwd;
  v.app = fc.app;
  v.title = usage.titles?.get(sid) || fc.titles.get(sid) || v.title;
  if (rec.model) v.model = rec.model;

  const roundsForSid = () => (fc.roundsBySid
    ? (fc.roundsBySid.get(sid)?.list || [])
    : (fc.rounds && (!fc.roundsSid || fc.roundsSid === sid) ? fc.rounds.list : []));

  if (rec.kind === "user") {
    const btw = parseBtwPrompt(rec.text);
    const ask = btw.text;
    if (isPromptText(rec.text)) {
      day.prompts++;
      startRound(fc, rec.ms, rec.text, rec.id || String(rec.ms), v, sid, { isBtw: btw.isBtw, btwOrigin: btw.origin });
      v.rounds = roundsForSid();
      v.turns = v.rounds.length;
      const oneLine = ask.replace(/\s+/g, " ").trim();
      if (s.text.length < 300) s.text += (s.text ? " / " : "") + oneLine.slice(0, 300 - s.text.length);
    }
    v.state = rec.explicitState || "run";
    v.err = "";
    v.step = rec.step || "";
  } else if (rec.kind === "tool") {
    fc.hasToolCalls = true;
    if (rec.isFailure) {
      v.state = rec.explicitState || "error";
      v.err = String(rec.errorText || "tool error").slice(0, 120);
      v.step = "";
    } else if (rec.isToolEnd) {
      v.state = rec.explicitState || "run";
      v.step = rec.step || "";
    } else {
      v.state = rec.explicitState || "run";
      v.err = "";
      v.step = rec.step || (rec.toolName ? stepText(rec.toolName, rec.toolInput || {}) : "");
    }
  } else if (rec.kind === "assistant") {
    if (rec.text) v.lastText = rec.text;
    if (rec.isFailure && !rec.explicitState) {
      v.state = "error";
      v.err = String(rec.errorText || "error").slice(0, 120);
    } else {
      v.state = rec.explicitState || "wait";
      v.err = rec.explicitState === "error" ? String(rec.errorText || "").slice(0, 120) : "";
    }
    v.step = v.state === "run" ? (rec.step || (rec.toolName ? stepText(rec.toolName, rec.toolInput || {}) : v.step)) : "";
    finishRound(fc, rec.ms, v.lastText, v.state === "wait" || v.state === "done", sid);
    v.rounds = roundsForSid();
    v.turns = v.rounds.length;
  } else if (rec.kind === "end") {
    v.state = rec.explicitState || "wait";
    v.step = "";
    finishRound(fc, rec.ms, v.lastText, v.state === "wait" || v.state === "done", sid);
    v.rounds = roundsForSid();
    v.turns = v.rounds.length;
  }

  const meta = usage.meta.get(sid) || {};
  const hasUsage = Boolean(rec.out || rec.fresh || rec.cached);
  const fields = {
    title: v.title || meta.title || "",
    text: s.text || meta.text || "",
    cwd: v.cwd || meta.cwd || "",
    app: fc.app,
    model: v.model || meta.model || "",
    lastAt: Math.max(rec.ms, meta.lastAt || 0),
    state: v.state,
    step: v.step,
    err: v.err,
    turns: v.turns,
    rounds: v.rounds,
    lastText: v.lastText,
    ...(rec.archived !== null ? { archived: rec.archived } : {}),
  };

  if (hasUsage) {
    const msgId = rec.id || `${fc.agent}:${sid}:${rec.ms}:${rec.out}:${rec.fresh}:${rec.cached}`;
    const prev = fc.msgs.get(msgId) || { out: 0, fresh: 0, cached: 0 };
    const m = { key, sid, proj: s.proj, model: v.model || "", out: rec.out, fresh: rec.fresh, cached: rec.cached, at: rec.ms };
    fc.msgs.set(msgId, m);
    usage.noteMeta(fc, sid, {
      ...fields,
      out: (meta.out || 0) - prev.out + m.out,
      fresh: (meta.fresh || 0) - prev.fresh + m.fresh,
      cached: (meta.cached || 0) - prev.cached + m.cached,
      calls: (meta.calls || 0) + (prev.out || prev.fresh || prev.cached ? 0 : 1),
    });
  } else {
    usage.noteMeta(fc, sid, fields);
  }
}

export function buildGenericJsonlConversation(source, { sid = "" } = {}) {
  const messages = [];
  const seen = new Map();
  let activeSid = "";
  for (const rawLine of splitLines(stripBom(source))) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    let d;
    try { d = JSON.parse(trimmed); } catch { continue; }
    const rec = normalizeGenericRecord(d, { fallbackSid: activeSid });
    if (!rec) continue;
    if (shouldUpdateFallbackSid(activeSid, rec)) {
      activeSid = rec.sid;
    }
    if ((rec.kind !== "user" && rec.kind !== "assistant") || !rec.text) continue;
    if (sid && rec.sid && rec.sid !== sid) continue;
    const msg = { role: rec.kind, text: rec.text, at: rec.ms || 0 };
    const key = rec.id ? `${rec.kind}:${rec.id}` : "";
    if (key && seen.has(key)) {
      messages[seen.get(key)] = msg;
    } else {
      if (key) seen.set(key, messages.length);
      messages.push(msg);
    }
  }
  return messages;
}

function walkBoundedFiles(targetPath, { maxDepth = 5, maxFiles = 50, exts }) {
  const out = [];
  let truncated = false;
  const visitedReal = new Set();
  try { visitedReal.add(pathKey(fs.realpathSync(targetPath))); } catch { visitedReal.add(pathKey(targetPath)); }
  const walk = (dir, depth) => {
    if (truncated) return;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (truncated) return;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory() || ent.isSymbolicLink()) {
        if (isSkippedCustomDir(ent.name)) continue;
        if (depth > 0 && resolveDirEntrySync(abs, ent, visitedReal)) walk(abs, depth - 1);
      } else if (ent.isFile()) {
        const lower = ent.name.toLowerCase();
        if (exts.some((ext) => lower.endsWith(ext))) {
          if (out.length >= maxFiles) { truncated = true; return; }
          out.push(abs);
        }
      }
    }
  };

  try {
    const st = fs.statSync(targetPath);
    if (st.isFile()) {
      const lower = targetPath.toLowerCase();
      if (exts.some((ext) => lower.endsWith(ext))) out.push(targetPath);
      return { exists: true, files: out, truncated };
    }
    if (st.isDirectory()) {
      walk(targetPath, maxDepth);
      return { exists: true, files: out, truncated };
    }
  } catch {
    return { exists: false, files: out, truncated };
  }
  return { exists: false, files: out, truncated };
}

function hasRecognizedFieldsForFormat(obj, format) {
  if (!obj || typeof obj !== "object") return false;
  if (format === "claude-jsonl") {
    return ["assistant", "user", "custom-title", "ai-title", "last-prompt", "system"].includes(obj.type);
  }
  if (format === "workbuddy-jsonl") {
    return typeof obj.type === "string" || typeof obj.role === "string" || Boolean(obj.sessionId);
  }
  if (format === "codex-jsonl") {
    return ["session_meta", "turn_context", "event_msg", "response_item"].includes(obj.type);
  }
  return Boolean(normalizeGenericRecord(obj));
}

export function diagnoseCustomTrackingSource(entry, usage, { floor = 0, isPrimary = false, homeDir = "", platform = process.platform, env = process.env } = {}) {
  const sessionCount = [...(usage?.meta?.values?.() || [])].filter((m) => m.agent === entry.id).length;
  const resolved = resolveCustomTrackingPath(entry, { homeDir, platform, env });
  if (!resolved) {
    return { status: "missing", fileCount: 0, sessionCount, message: t("路径未配置") };
  }

  const isSqlite = entry.format === "opencode-sqlite";
  const exts = isSqlite ? [".db", ".sqlite", ".sqlite3"] : [".jsonl", ".jsonl.zst", ".jsonl.zstd"];
  const { exists, files, truncated } = walkBoundedFiles(resolved, { maxDepth: isSqlite ? 4 : 8, maxFiles: 50, exts });
  if (!exists) {
    return { status: "missing", fileCount: 0, sessionCount, message: t("路径不存在：{path}", { path: resolved }) };
  }

  const fileCount = files.length;
  const fileLabel = truncated ? `${fileCount}+` : fileCount;
  if (sessionCount > 0) {
    return {
      status: "ok",
      fileCount,
      sessionCount,
      message: t("发现 {files} 个文件 · 已识别 {sessions} 个会话", { files: fileLabel, sessions: sessionCount }),
    };
  }
  if (fileCount === 0) {
    return {
      status: "empty",
      fileCount: 0,
      sessionCount: 0,
      message: isSqlite ? t("目录下暂无 SQLite 数据库文件") : t("目录下暂无 .jsonl 日志文件"),
    };
  }

  if (isSqlite) {
    const resolvedKey = pathKey(resolved, platform);
    const fileKeys = new Set(files.map((f) => pathKey(f, platform)));
    const err = (usage?.errors || []).find((e) => e?.path && (pathKey(e.path, platform) === resolvedKey || fileKeys.has(pathKey(e.path, platform))));
    if (err) {
      return { status: "warn", fileCount, sessionCount: 0, message: t("读取数据库失败：{error}", { error: err.message }) };
    }
    return {
      status: "warn",
      fileCount,
      sessionCount: 0,
      message: t("发现 {files} 个数据库，但未识别到近期 OpenCode/千问办公会话（或表结构不匹配）", { files: fileLabel }),
    };
  }

  let newestFile = "";
  let newestMtime = 0;
  for (const f of files) {
    try {
      const mtime = fs.statSync(f).mtimeMs;
      if (mtime >= newestMtime) { newestMtime = mtime; newestFile = f; }
    } catch { /* ignore */ }
  }
  if (floor && newestMtime > 0 && newestMtime < floor && !isPrimary) {
    return {
      status: "warn",
      fileCount,
      sessionCount: 0,
      message: t("发现 {files} 个文件，但最新修改早于历史窗口（设为「主力」或调大天数后可读取）", { files: fileLabel }),
    };
  }

  if (newestFile && !newestFile.toLowerCase().endsWith(".zst") && !newestFile.toLowerCase().endsWith(".zstd")) {
    const headLines = readHeadLines(newestFile, 65536, 20);
    if (!headLines.length) {
      return { status: "warn", fileCount, sessionCount: 0, message: t("发现 {files} 个文件，但最新文件为空", { files: fileLabel }) };
    }
    const parsedLines = [];
    for (const line of headLines) {
      try {
        const obj = JSON.parse(line);
        if (obj && typeof obj === "object") parsedLines.push(obj);
      } catch { /* ignore non-JSON line */ }
    }
    if (!parsedLines.length) {
      return { status: "warn", fileCount, sessionCount: 0, message: t("发现 {files} 个文件，但第 1 行不是合法 JSON", { files: fileLabel }) };
    }
    if (!parsedLines.some((obj) => hasRecognizedFieldsForFormat(obj, entry.format))) {
      return {
        status: "warn",
        fileCount,
        sessionCount: 0,
        message: t("发现 {files} 个文件，但字段与所选格式「{format}」不匹配", { files: fileLabel, format: entry.format }),
      };
    }
  }

  return {
    status: "warn",
    fileCount,
    sessionCount: 0,
    message: t("发现 {files} 个文件，但未识别到今天或近期的有效对话轮次", { files: fileLabel }),
  };
}

export function buildCustomTrackingPrompt(entry = {}, { homeDir = "" } = {}) {
  const isEn = currentLanguage() === "en";
  const id = String(entry.id || "corp-agent").trim() || "corp-agent";
  const name = String(entry.name || id).trim() || id;
  const format = String(entry.format || "generic-jsonl").trim() || "generic-jsonl";
  const targetPath = resolveCustomTrackingPath({ id, format, path: entry.path || "" }, { homeDir })
    || defaultCustomTrackingDir(id, { homeDir });

  if (format === "generic-jsonl") {
    if (isEn) {
      return [
        `Please help connect "${name}" (Agent ID: ${id}) conversation logs to Obsidian Agent Deck tracking. Only sync local sessions and auto-log journals; do not modify Agent Deck plugin files.`,
        "",
        `1. Output directory: \`${targetPath}\``,
        `2. File naming: one \`<session_id>.jsonl\` per session (UTF-8, one JSON object per line, trailing newline recommended).`,
        "3. Minimal standard format (append one line per message):",
        "```json",
        `{"sid":"sess-001","role":"user","text":"user question","at":1770000000000,"cwd":"/path/to/repo","title":"optional session title"}`,
        `{"sid":"sess-001","role":"assistant","text":"assistant reply","at":1770000015000,"model":"model-name","inTok":1200,"outTok":350}`,
        "```",
        "4. If the client supports Hooks (SessionStart / UserPromptSubmit / PreToolUse / Stop), append Hook stdin JSON directly to `<session_id>.jsonl` (`session_id`, `prompt`, `last_assistant_message`, `tool_name`, `hook_event_name`, `timestamp` are supported natively).",
        "5. Rules: omit `inTok`/`outTok` if real token counts are unavailable (never estimate or fabricate); do not decrypt encrypted local databases.",
        "6. Test with one sample session, then click Settings → Record → Scan now in Agent Deck to confirm the session card appears.",
      ].join("\n");
    }
    return [
      `请帮我把「${name}」（Agent ID: ${id}）的对话记录接入 Obsidian Agent Deck 追踪，只做本地会话同步与自动记日记，不要修改 Agent Deck 插件自身文件。`,
      "",
      `1. 落盘目录：\`${targetPath}\``,
      `2. 文件命名：每个会话一个 \`<session_id>.jsonl\`（UTF-8，每行一条紧凑或普通 JSON，建议末尾带换行符）。`,
      "3. 最小标准格式（每条对话追加一行）：",
      "```json",
      `{"sid":"sess-001","role":"user","text":"用户输入的问题","at":1770000000000,"cwd":"/path/to/repo","title":"可选会话标题"}`,
      `{"sid":"sess-001","role":"assistant","text":"助手最终回复","at":1770000015000,"model":"model-name","inTok":1200,"outTok":350}`,
      "```",
      "4. 若客户端支持 Hook（如 SessionStart / UserPromptSubmit / PreToolUse / Stop），可直接把 Hook 的 stdin JSON 追加写入 `<session_id>.jsonl`（已原生兼容 `session_id`、`prompt`、`last_assistant_message`、`tool_name`、`hook_event_name`、`timestamp`）。",
      "5. 约束：如无真实 token 数据请省略 `inTok`/`outTok`（不要估算或伪造）；禁止破解或解密加密本地数据库。",
      "6. 写完后先用一条测试会话验证写入，再在 Agent Deck「设置 → 记录 → 立即扫描」确认卡片识别到会话。",
    ].join("\n");
  }

  if (isEn) {
    const formatHintsEn = {
      "claude-jsonl": "Claude Code compatible JSONL directory (typically `<configDir>/projects/<project>/*.jsonl` with `type: \"user\"/\"assistant\"` and `message.content`)",
      "opencode-sqlite": "OpenCode / QwenWork compatible SQLite (single `.db`/`.sqlite` or directory containing `session`/`message`/`part` tables)",
      "workbuddy-jsonl": "WorkBuddy compatible JSONL directory (`<configDir>/projects/<project>/*.jsonl` with `type: \"message\"` and `role`)",
      "codex-jsonl": "Codex compatible JSONL directory (`sessions/**/rollout-*.jsonl` with `session_meta` / `event_msg` / `response_item`)",
    };
    return [
      `Please check whether "${name}" (Agent ID: ${id}) local session storage can connect directly to Agent Deck (read-only tracking and auto-logging; do not modify Agent Deck plugin files):`,
      "",
      `- Configured preset format: \`${format}\` — ${formatHintsEn[format] || format}`,
      `- Configured path: \`${targetPath || "<to be set>"}\``,
      "",
      "Please check:",
      "1. What is the client's actual local conversation log directory or SQLite path? Does the path above need adjustment?",
      "2. If it uses SQLite, are the tables named `session` / `message` / `part` (or `session_v2` / `session_message` / `session_part`)?",
      `3. If the client uses a custom schema or encryption, switch the format in Agent Deck to \`generic-jsonl\` and write a lightweight hook or sync script outputting plaintext lines to \`${path.join(defaultCustomTrackingDir(id, { homeDir }), "<session_id>.jsonl")}\`.`,
    ].join("\n");
  }

  const formatHints = {
    "claude-jsonl": "Claude Code 兼容 JSONL 目录（通常为 `<configDir>/projects/<项目名>/*.jsonl`，含 `type: \"user\"/\"assistant\"` 与 `message.content`）",
    "opencode-sqlite": "OpenCode / 千问办公兼容 SQLite（单文件 `.db`/`.sqlite` 或包含 `session`/`message`/`part` 表的目录）",
    "workbuddy-jsonl": "WorkBuddy 兼容 JSONL 目录（`<configDir>/projects/<项目名>/*.jsonl`，含 `type: \"message\"` 与 `role`）",
    "codex-jsonl": "Codex 兼容 JSONL 目录（`sessions/**/rollout-*.jsonl`，含 `session_meta` / `event_msg` / `response_item`）",
  };
  return [
    `请帮我核对「${name}」（Agent ID: ${id}）的本地会话存储路径是否可直接接入 Agent Deck（只读追踪与自动记日记，不要修改 Agent Deck 插件文件）：`,
    "",
    `- 当前配置的预设格式：\`${format}\` — ${formatHints[format] || format}`,
    `- 当前配置路径：\`${targetPath || "<待填写>"}\``,
    "",
    "请检查：",
    "1. 该客户端本机真实的对话日志目录或 SQLite 文件路径是什么？是否需要调整上面的配置路径？",
    "2. 如果是 SQLite 数据库，表名是否为 OpenCode 的 `session` / `message` / `part`（或 `session_v2` / `session_message` / `session_part`）？",
    `3. 如果魔改客户端改了字段结构或启用了加密，请在 Agent Deck 把格式切为 \`generic-jsonl\`，再写一个轻量 Hook 或同步脚本把明文对话逐行输出到 \`${path.join(defaultCustomTrackingDir(id, { homeDir }), "<session_id>.jsonl")}\`。`,
  ].join("\n");
}

const CANDIDATE_COLORS = ["#5b7cfa", "#0d9488", "#d97706", "#7c3aed", "#db2777", "#0284c7"];

const BUILTIN_HOME_DOTDIRS = new Set([
  ".claude", ".codex", ".workbuddy", ".codebuddy", ".dsh", ".gemini", ".qoder",
  ".qwenworkcn", ".hermes", ".minimax", ".mavis", ".cursor", ".trae", ".trae-cn",
  ".kimi", ".kimi-code", ".agent-deck",
]);

const SYSTEM_HOME_DOTDIRS = new Set([
  ".git", ".npm", ".nvm", ".cache", ".cargo", ".rustup", ".ssh", ".gnupg",
  ".vscode", ".vscode-insiders", ".docker", ".kube", ".aws", ".config", ".local",
  ".trash", ".oh-my-zsh", ".volta", ".fnm", ".asdf", ".bun", ".deno", ".ollama",
  ".pyenv", ".rbenv", ".conda", ".m2", ".gradle", ".android", ".cocoapods",
  ".hex", ".mix", ".pub-cache", ".zsh_sessions", ".cups", ".cf",
]);

const SKIP_APP_DIRS = new Set([
  "claude", "codex", "workbuddy", "deepseek", "qoder", "com.qoder.app.stable",
  "qwenwork", "teleagent", "cursor", "trae", "trae cn", "grok bot", "t3 code",
  "t3code", "cindy", "cindyglobal", "xdt-maker", "orca", "conversationcache",
  "doubaowork", "opencode", "hermes", "minimax", "chatcut", "agent deck", "google", "apple",
  "microsoft", "obsidian", "slack", "discord", "wechat", "微信", "lark", "feishu",
  "飞书", "dingtalk", "钉钉", "code", "jetbrains", "adobe", "spotify", "zoom",
  "telegram desktop", "mozilla", "firefox", "bravesoftware", "arc", "docker",
  "raycast", "1password", "crashreporter", "caches", "temp", "tmp",
  "git", "gh", "gcloud", "nvim", "fish", "starship", "karabiner", "kitty",
  "alacritty", "wezterm", "ghostty", "iterm2", "warp", "zed", "helix", "pip",
  "yarn", "pnpm", "npm", "configstore", "systemd", "fontconfig", "gtk-3.0",
  "gtk-4.0", "pulse", "dconf", "keyrings", "applications", "icons",
  // Windows AppData high-noise OS, driver, and runtime folders
  "packages", "programs", "nvidia", "nvidia corporation", "intel", "amd",
  "crashdumps", "d3dscache", "squirreltemp", "elevateddiagnostics", "comms",
  "connecteddevicesplatform", "onedrive", "windows", "windowsapps",
  "microsoftedge", "npm-cache", "uv", "squirrel",
  "application data", "temporary internet files", "history", "cookies", "local settings",
]);

function isUnderExcludedPath(candidatePath, excludedKeys, platform = process.platform) {
  const key = pathKey(candidatePath, platform);
  if (!key) return true;
  for (const ex of excludedKeys) {
    if (!ex) continue;
    if (key === ex || key.startsWith(`${ex}/`) || ex.startsWith(`${key}/`)) return true;
  }
  return false;
}

function humanizeSourceName(rawLabel) {
  const clean = String(rawLabel || "").replace(/^\.+/, "").trim();
  if (!clean) return "Custom Source";
  if (/[\u4e00-\u9fff]/.test(clean)) return clean;
  const words = clean.split(/[-_.\s]+/).filter(Boolean);
  if (!words.length) return clean;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(" ");
}

export function suggestCustomTrackingId(rawLabel, { reservedIds = null } = {}) {
  let base = String(rawLabel || "")
    .trim()
    .toLowerCase()
    .replace(/^\.+/, "")
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^[^a-z0-9]+|[-_]+$/g, "");
  if (base && !/^[a-z]/.test(base)) base = `src-${base}`;
  if (base.length < 2) base = "custom-src";
  base = base.slice(0, 32).replace(/[-_]+$/g, "");
  if (normalizeCustomTrackingId(base, { reservedIds })) return base;
  const stem = base.slice(0, 27).replace(/[-_]+$/g, "") || "custom-src";
  for (let n = 2; n <= 99; n++) {
    const cand = `${stem}-${n}`;
    if (normalizeCustomTrackingId(cand, { reservedIds })) return cand;
  }
  return `custom-src-${Date.now().toString(36).slice(-4)}`;
}

function readHeadLines(filePath, maxBytes = 65536, maxLines = 30) {
  const lower = String(filePath || "").toLowerCase();
  if (lower.endsWith(".zst") || lower.endsWith(".zstd")) {
    try {
      const raw = fs.readFileSync(filePath);
      const bytes = decompress(raw.length > 512 * 1024 ? raw.subarray(0, 512 * 1024) : raw);
      const lines = [];
      for (const line of splitLines(stripBom(Buffer.from(bytes).toString("utf8")))) {
        const s = line.trim();
        if (!s) continue;
        lines.push(s);
        if (lines.length >= maxLines) break;
      }
      return lines;
    } catch {
      return [];
    }
  }
  let fd;
  try {
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(maxBytes);
    const n = fs.readSync(fd, buf, 0, buf.length, 0);
    const lines = [];
    for (const line of splitLines(stripBom(buf.toString("utf8", 0, n)))) {
      const s = line.trim();
      if (!s) continue;
      lines.push(s);
      if (lines.length >= maxLines) break;
    }
    return lines;
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

function detectJsonlFormat(filePath) {
  const lower = String(filePath || "").toLowerCase();
  if (!/\.jsonl(?:\.zstd|\.zst)?$/.test(lower)) return "";
  const lines = readHeadLines(filePath);
  for (const line of lines) {
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (!d || typeof d !== "object" || Array.isArray(d)) continue;
    if ((d.type === "user" || d.type === "assistant") && d.message && typeof d.message === "object" && d.message.content !== undefined) {
      return "claude-jsonl";
    }
    if (d.type === "session_meta" || ((d.type === "response_item" || d.type === "event_msg") && d.payload && typeof d.payload === "object")) {
      return "codex-jsonl";
    }
    if (
      (d.type === "message" && (d.role === "user" || d.role === "assistant") && (Array.isArray(d.content) || Boolean(d.providerData)))
      || d.type === "function_call"
    ) {
      return "workbuddy-jsonl";
    }
    if (d.type === "session" && typeof d.version === "number" && typeof d.id === "string" && d.timestamp) {
      return "generic-jsonl";
    }
    const rec = normalizeGenericRecord(d);
    if ((rec && (rec.kind === "user" || rec.kind === "assistant") && rec.text) || d.hook_event_name) {
      return "generic-jsonl";
    }
  }
  return "";
}

export async function isOpenCodeSqliteDb(dbPath) {
  if (!dbPath || !hasSqliteMagicHeader(dbPath)) return false;
  const rows = await querySqliteRows(
    dbPath,
    "SELECT name FROM sqlite_master WHERE type='table' AND name IN ('session','message','part','session_v2','session_message','session_part')",
    { timeout: process.platform === "win32" ? 1500 : 500 },
  );
  const names = new Set((rows || []).map((r) => String(r?.name || "").trim()));
  return (names.has("session") && names.has("message") && names.has("part"))
    || (names.has("session_v2") && names.has("session_message") && names.has("session_part"));
}

function statMtime(p) {
  try { return fs.statSync(p).mtimeMs || 0; } catch { return 0; }
}

function walkDetectionFiles(targetPath, { maxDepth = 4, maxFilesPerType = 30, maxDirs = 120 } = {}) {
  const jsonlFiles = [];
  const dbFiles = [];
  const isJsonl = (name) => /\.jsonl(?:\.zstd|\.zst)?$/i.test(String(name || ""));
  try {
    const st = fs.statSync(targetPath);
    if (st.isFile()) {
      if (isJsonl(targetPath)) jsonlFiles.push(targetPath);
      else if (isCandidateSqliteFile(targetPath)) dbFiles.push(targetPath);
      return { jsonlFiles, dbFiles };
    }
    if (!st.isDirectory()) return { jsonlFiles, dbFiles };
  } catch {
    return { jsonlFiles, dbFiles };
  }

  let visitedDirs = 0;
  const visitedReal = new Set();
  try { visitedReal.add(pathKey(fs.realpathSync(targetPath))); } catch { visitedReal.add(pathKey(targetPath)); }
  const walk = (dir, depth) => {
    if (visitedDirs >= maxDirs || (jsonlFiles.length >= maxFilesPerType && dbFiles.length >= maxFilesPerType)) return;
    visitedDirs++;
    let ents;
    try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const ent of ents) {
      if (jsonlFiles.length >= maxFilesPerType && dbFiles.length >= maxFilesPerType) return;
      const abs = path.join(dir, ent.name);
      if (ent.isDirectory() || ent.isSymbolicLink()) {
        if (!isSkippedCustomDir(ent.name) && depth > 0 && resolveDirEntrySync(abs, ent, visitedReal)) walk(abs, depth - 1);
      } else if (ent.isFile()) {
        if (isJsonl(ent.name) && jsonlFiles.length < maxFilesPerType) jsonlFiles.push(abs);
        else if (isCandidateSqliteFile(ent.name) && dbFiles.length < maxFilesPerType) dbFiles.push(abs);
      }
    }
  };
  walk(targetPath, maxDepth);
  return { jsonlFiles, dbFiles };
}

export async function detectCustomTrackingFormat(targetPath, { maxDepth = 4 } = {}) {
  const clean = String(targetPath || "").trim();
  if (!clean) return null;
  const { jsonlFiles, dbFiles } = walkDetectionFiles(clean, { maxDepth, maxFilesPerType: 30, maxDirs: 120 });

  let jsonlHit = null;
  if (jsonlFiles.length) {
    const withMtime = jsonlFiles.map((f) => ({ f, mtime: statMtime(f) })).sort((a, b) => b.mtime - a.mtime);
    for (const { f, mtime } of withMtime.slice(0, 3)) {
      const fmt = detectJsonlFormat(f);
      if (fmt) {
        jsonlHit = { format: fmt, path: clean, fileCount: jsonlFiles.length, newestMtime: mtime };
        break;
      }
    }
  }

  let sqliteHit = null;
  if (dbFiles.length) {
    const withMtime = dbFiles.map((db) => ({ db, mtime: statMtime(db) })).sort((a, b) => b.mtime - a.mtime);
    for (const { db, mtime } of withMtime.slice(0, 8)) {
      if (await isOpenCodeSqliteDb(db)) {
        const walMtime = Math.max(mtime, statMtime(`${db}-wal`));
        sqliteHit = { format: "opencode-sqlite", path: clean, fileCount: dbFiles.length, newestMtime: walMtime };
        break;
      }
    }
  }

  if (sqliteHit && jsonlHit) {
    return sqliteHit.newestMtime >= jsonlHit.newestMtime ? sqliteHit : jsonlHit;
  }
  return sqliteHit || jsonlHit || null;
}

async function detectContainerHit(containerDir, jsonlSubdirs) {
  let bestJsonl = null;
  for (const sub of jsonlSubdirs) {
    const subPath = path.join(containerDir, sub);
    if (!fs.existsSync(subPath)) continue;
    const hit = await detectCustomTrackingFormat(subPath, { maxDepth: 3 });
    if (hit && hit.format !== "opencode-sqlite") {
      if (!bestJsonl || hit.newestMtime > bestJsonl.newestMtime) bestJsonl = hit;
    }
  }
  const rootHit = await detectCustomTrackingFormat(containerDir, { maxDepth: 4 });
  if (rootHit && bestJsonl) {
    if (rootHit.format === "opencode-sqlite") {
      return rootHit.newestMtime >= bestJsonl.newestMtime ? rootHit : bestJsonl;
    }
    return bestJsonl.newestMtime >= rootHit.newestMtime ? bestJsonl : rootHit;
  }
  return rootHit || bestJsonl || null;
}

export async function discoverCustomTrackingCandidates({
  homeDir = os.homedir(),
  platform = process.platform,
  env = process.env,
  existingEntries = [],
  customAcpList = [],
  builtinPaths = [],
} = {}) {
  const excludedKeys = new Set();
  for (const p of builtinPaths || []) {
    if (p) excludedKeys.add(pathKey(p, platform));
  }
  for (const e of existingEntries || []) {
    const resolved = resolveCustomTrackingPath(e, { homeDir, platform, env });
    if (resolved) excludedKeys.add(pathKey(resolved, platform));
  }

  const reservedIds = new Set([
    ...(existingEntries || []).map((x) => String(x?.id || "").trim().toLowerCase()).filter(Boolean),
    ...(customAcpList || []).map((x) => String(x?.id || "").trim().toLowerCase()).filter(Boolean),
  ]);
  const candidates = [];
  const seenPaths = new Set();
  const visitedRoots = new Set();

  const pushCandidate = (label, format, targetPath, fileCount) => {
    const key = pathKey(targetPath, platform);
    if (!key || seenPaths.has(key) || isUnderExcludedPath(targetPath, excludedKeys, platform)) return;
    seenPaths.add(key);
    const id = suggestCustomTrackingId(label, { reservedIds });
    reservedIds.add(id);
    candidates.push({
      id,
      name: humanizeSourceName(label),
      format,
      path: targetPath,
      fileCount: Number(fileCount) || 1,
      color: CANDIDATE_COLORS[candidates.length % CANDIDATE_COLORS.length],
    });
  };

  // 1. Generic JSONL drop folders inside ~/.agent-deck/custom-events/<id>
  const customEventsRoot = path.join(agentDeckHomeDir({ homeDir, env }), "custom-events");
  try {
    for (const ent of fs.readdirSync(customEventsRoot, { withFileTypes: true })) {
      const subDir = path.join(customEventsRoot, ent.name);
      if (!resolveDirEntrySync(subDir, ent, visitedRoots, platform)) continue;
      if (isUnderExcludedPath(subDir, excludedKeys, platform)) continue;
      const { jsonlFiles } = walkDetectionFiles(subDir, { maxDepth: 2, maxFilesPerType: 20 });
      if (jsonlFiles.length > 0) pushCandidate(ent.name, "generic-jsonl", subDir, jsonlFiles.length);
    }
  } catch { /* no custom-events dir */ }

  // 2. Hidden dot-dirs in home directory (e.g. ~/.corp-claude, ~/.corp-qwen, ~/.corp-workbuddy)
  let homeEnts = [];
  try { homeEnts = fs.readdirSync(homeDir, { withFileTypes: true }); } catch { homeEnts = []; }
  let dotScanned = 0;
  for (const ent of homeEnts) {
    if (dotScanned >= 300) break;
    if (!ent.name.startsWith(".")) continue;
    const lower = ent.name.toLowerCase();
    if (BUILTIN_HOME_DOTDIRS.has(lower) || SYSTEM_HOME_DOTDIRS.has(lower)) continue;
    const dotDir = path.join(homeDir, ent.name);
    if (!resolveDirEntrySync(dotDir, ent, visitedRoots, platform)) continue;
    dotScanned++;
    if (isUnderExcludedPath(dotDir, excludedKeys, platform)) continue;

    const hit = await detectContainerHit(dotDir, ["projects", "sessions", "chats", "logs"]);
    if (hit) pushCandidate(ent.name, hit.format, hit.path, hit.fileCount);
  }

  // 3. OS User Data / Local App Data + cross-platform XDG (~/.config, ~/.local/share)
  const rawAppRoots = [
    osUserDataDir({ homeDir, platform, env }),
    osLocalAppDataDir({ homeDir, platform, env }),
    path.join(homeDir, ".config"),
    path.join(homeDir, ".local", "share"),
  ].filter(Boolean);
  const appRoots = [];
  const seenAppRootKeys = new Set();
  for (const r of rawAppRoots) {
    const rk = pathKey(r, platform);
    if (!rk || seenAppRootKeys.has(rk)) continue;
    seenAppRootKeys.add(rk);
    appRoots.push(r);
  }
  for (const root of appRoots) {
    let appScanned = 0;
    let ents = [];
    try { ents = fs.readdirSync(root, { withFileTypes: true }); } catch { ents = []; }
    for (const ent of ents) {
      if (appScanned >= 400) break;
      if (ent.name.startsWith(".")) continue;
      const lower = ent.name.toLowerCase();
      if (SKIP_APP_DIRS.has(lower) || lower.startsWith("com.apple.")) continue;
      const appDir = path.join(root, ent.name);
      if (!resolveDirEntrySync(appDir, ent, visitedRoots, platform)) continue;
      appScanned++;
      if (isUnderExcludedPath(appDir, excludedKeys, platform)) continue;

      const hit = await detectContainerHit(appDir, ["projects", "sessions", "chats"]);
      if (hit) pushCandidate(ent.name, hit.format, hit.path, hit.fileCount);
    }
  }

  return candidates;
}
