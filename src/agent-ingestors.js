// Per-agent session log ingestors & extensible dispatcher.
//
// Each ingestor transforms one raw log line/record into updates on the shared
// file-state (`fc`) and `AgentUsage` instance (`ctx.usage`). New JSONL/stream
// agents can be registered without modifying `src/readers.js`.

import { AGENTS } from "./constants.js";
import { cleanUserPrompt, isPromptText, normalizeMultiline, parseBtwPrompt } from "./prompt-text.js";
import { ingestCursorEvent } from "./adapters/cursor-sessions.js";
import { ingestTraeEvent } from "./adapters/trae-sessions.js";
import { ingestGenericJsonlLine } from "./adapters/generic-jsonl-sessions.js";
import {
  diffCodexTokenUsage,
  extractAntigravityStepUsage,
  extractClaudeMessageUsage,
  extractCodexTokenSnapshot,
} from "./adapters/transcript-usage-core.js";
import { compactStringDigest, pathBase } from "./platform.js";
import { t } from "./i18n.js";

const CLAUDE_FAST_RE = /"type"\s*:\s*"(?:assistant|user|custom-title|ai-title|last-prompt)"/;
const CLAUDE_USER_TYPE_RE = /"type"\s*:\s*"user"/;
const SIDECHAIN_TRUE_RE = /"isSidechain"\s*:\s*true/;
const CLAUDE_CMD_HINT_RE = /(?:<command-name>\s*\\?\/?btw\s*<\/command-name>|<local-command-stdout>)/i;
const LOCAL_CMD_STDOUT_RE = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/i;

function applyClientTitle(usage, fc, sid, title, { custom = false } = {}) {
  if (!title || !sid) return;
  if (usage.noteClientTitle) {
    usage.noteClientTitle(sid, title, { fc, ...(custom ? { custom: true } : {}) });
    return;
  }
  fc.titles.set(sid, title);
  usage.titles.set(sid, title);
  const m = usage.meta.get(sid);
  if (m) m.title = title;
}

function recordMsgUsage(usage, fc, sid, {
  id = "",
  key = "",
  proj = "",
  msgModel = "",
  out = 0,
  fresh = 0,
  cached = 0,
  ms = 0,
  s,
  v,
  app = "",
  fallbackModel = "",
  includeErr = false,
} = {}) {
  const meta = usage.meta.get(sid) || {};
  const resolvedModel = id ? (msgModel || v.model || "") : (v.model || meta.model || fallbackModel);
  const fields = {
    title: v.title,
    text: s.text,
    cwd: v.cwd,
    app,
    model: resolvedModel,
    lastAt: Math.max(ms, meta.lastAt || 0),
    state: v.state,
    step: v.step,
    ...(includeErr ? { err: v.err } : {}),
    todo: v.todo,
    turns: v.turns,
    rounds: v.rounds,
    lastText: v.lastText,
  };
  if (id) {
    const prev = fc.msgs.get(id) || { out: 0, fresh: 0, cached: 0 };
    const m = { key, sid, proj, model: msgModel || "", out, fresh, cached, at: ms };
    fc.msgs.set(id, m);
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

const DSH_TOUCH = new Set([
  "user/message",
  "assistant/message",
  "tool/call",
  "tool/result",
  "turn/start",
  "turn/end",
  "step/start",
  "step/end",
]);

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

export function stepText(name, input) {
  const i = input || {};
  const n = String(name || "");
  const base = (x) => pathBase(x);
  const cut = (x) => { x = String(x || "").replace(/\s+/g, " ").trim(); return x.length > 34 ? x.slice(0, 33) + "…" : x; };
  if (/^(bash|shell|local_shell_call|exec_command|shell_command|run_command)$/i.test(n)) return cut(i.description || i.toolSummary || (Array.isArray(i.command) ? i.command[i.command.length - 1] : i.command || i.cmd || i.CommandLine) || t("跑命令"));
  if (/^(edit|multiedit|notebookedit|apply_patch|str_replace_editor|edit_file|replace_file_content|multi_replace_file_content)$/i.test(n)) return cut(t("改 {file}", { file: base(i.file_path || i.notebook_path || i.path || i.Path || i.TargetFile) || t("文件") }));
  if (/^(write|create_file|write_file|write_to_file)$/i.test(n)) return cut(t("写 {file}", { file: base(i.file_path || i.path || i.Path || i.TargetFile) }));
  if (/^(read|view|read_file|view_file)$/i.test(n)) return cut(t("读 {file}", { file: base(i.file_path || i.path || i.Path || i.AbsolutePath) }));
  if (/^(grep|glob|search|grep_search|find_by_name)$/i.test(n)) return cut(t("找 {pattern}", { pattern: i.pattern || i.query || i.Query || i.Pattern || "" }));
  if (/^(agent|task|subagent|invoke_subagent)$/i.test(n)) return cut(t("派出去：{what}", { what: i.description || i.Role || i.Prompt || "" }));
  if (/^(websearch|web_search|search_web)$/i.test(n)) return cut(t("搜 {query}", { query: i.query || "" }));
  if (/^(webfetch|web_fetch)$/i.test(n)) return t("读网页");
  if (n === "Skill") return cut(t("用技能 {skill}", { skill: i.skill || "" }));
  if (n === "TaskCreate") return cut(t("建待办：{subject}", { subject: i.subject || i.title || "" }));
  if (n === "TaskUpdate") return cut(`${i.status === "completed" ? t("完成待办 #{id}", { id: i.taskId || i.id || "" }) : i.status === "in_progress" ? t("进行待办 #{id}", { id: i.taskId || i.id || "" }) : t("更新待办 #{id}", { id: i.taskId || i.id || "" })}`);
  if (/^todo/i.test(n)) return t("整理待办");
  return cut(n.startsWith("mcp__") ? n.split("__").pop() : n);
}

export function todoOf(pairs) {
  if (!pairs || !pairs.length) return null;
  const cur = (pairs.find(([st]) => st === "in_progress") || pairs.find(([st]) => st === "pending") || [])[1] || "";
  const done = pairs.filter(([st]) => st === "completed" || st === "done").length;
  const items = pairs.map(([st, text], idx) => ({ id: String(idx + 1), text: String(text || "").replace(/\s+/g, " ").trim(), status: st || "pending" }));
  return { done, total: pairs.length, cur: done >= pairs.length ? "" : String(cur).replace(/\s+/g, " ").slice(0, 36), items };
}

function buildTaskTodo(tk) {
  if (!tk || !tk.map.size) return null;
  const list = [...tk.map.values()].filter((t) => t.status !== "deleted");
  if (!list.length) return null;
  const done = list.filter((t) => t.status === "completed" || t.status === "done").length;
  const active = list.find((t) => t.status === "in_progress");
  const next = list.find((t) => t.status === "pending");
  const rawCur = active ? (active.activeForm || active.subject) : (done < list.length && next ? (next.subject || next.activeForm) : "");
  const items = list.map((t) => ({ id: t.id, text: t.subject || t.activeForm || `#${t.id}`, activeForm: t.activeForm || "", status: t.status }));
  return { done, total: list.length, cur: String(rawCur || "").replace(/\s+/g, " ").slice(0, 36), items };
}

export function applyTaskTool(fc, name, input, callId = "") {
  const inp = input || {};
  if (!fc.tasks) fc.tasks = { seq: 0, seen: new Set(), map: new Map() };
  const tk = fc.tasks;
  if (name === "TaskCreate") {
    if (callId && tk.seen.has(callId)) return buildTaskTodo(tk);
    if (callId) tk.seen.add(callId);
    tk.seq += 1;
    const id = String(inp.taskId || inp.id || tk.seq);
    const subject = String(inp.subject || inp.title || inp.description || `#${id}`).replace(/\s+/g, " ").trim();
    const activeForm = String(inp.activeForm || "").replace(/\s+/g, " ").trim();
    tk.map.set(id, { id, subject, activeForm, status: inp.status || "pending" });
  } else if (name === "TaskUpdate") {
    const id = String(inp.taskId || inp.id || "");
    if (!id) return buildTaskTodo(tk);
    const cur = tk.map.get(id) || { id, subject: `#${id}`, activeForm: "", status: "pending" };
    if (inp.status) cur.status = String(inp.status);
    if (inp.subject || inp.title) cur.subject = String(inp.subject || inp.title).replace(/\s+/g, " ").trim();
    if (inp.activeForm) cur.activeForm = String(inp.activeForm).replace(/\s+/g, " ").trim();
    tk.map.set(id, cur);
  }
  return buildTaskTodo(tk);
}

function roundsBucketFor(fc, sid = "") {
  const cleanSid = String(sid || "").trim();
  if (!cleanSid || (!fc.roundsBySid && (!fc.roundsSid || fc.roundsSid === cleanSid))) {
    if (cleanSid && !fc.roundsSid) fc.roundsSid = cleanSid;
    return (fc.rounds ||= { seen: new Set(), list: [] });
  }
  if (!fc.roundsBySid) {
    fc.roundsBySid = new Map();
    if (fc.roundsSid && fc.rounds) fc.roundsBySid.set(fc.roundsSid, fc.rounds);
  }
  let bucket = fc.roundsBySid.get(cleanSid);
  if (!bucket) fc.roundsBySid.set(cleanSid, bucket = { seen: new Set(), list: [] });
  return bucket;
}

export function roundsListFor(fc, sid = "") {
  const cleanSid = String(sid || "").trim();
  if (fc?.roundsBySid) return cleanSid ? (fc.roundsBySid.get(cleanSid)?.list || []) : [];
  if (!fc?.rounds) return [];
  if (cleanSid && fc.roundsSid && fc.roundsSid !== cleanSid) return [];
  return fc.rounds.list || [];
}

export function startRound(fc, ms, rawAsk, key = "", live = null, sid = live?.sid || "", opts = {}) {
  const bucket = roundsBucketFor(fc, sid);
  if (key && bucket.seen.has(key)) return bucket.list.length;
  if (key) bucket.seen.add(key);
  const btw = parseBtwPrompt(rawAsk);
  const isBtw = Boolean(opts.isBtw || btw.isBtw);
  const btwOrigin = String(opts.btwOrigin || btw.origin || "");
  const ask = normalizeMultiline(btw.isBtw ? btw.text : cleanUserPrompt(rawAsk)).slice(0, 1000);
  if (!ask) return bucket.list.length;
  const last = bucket.list[bucket.list.length - 1];
  if (last && last.ask === ask && Math.abs(ms - last.at) < 2000) return bucket.list.length;
  bucket.list.push({
    n: bucket.list.length + 1,
    at: ms,
    doneAt: 0,
    ask,
    said: "",
    ...(isBtw ? { isBtw: true } : {}),
    ...(btwOrigin ? { btwOrigin } : {}),
  });
  // 新的一轮从空白开始：上一轮最后那句话不能漏进这一轮的结论里。
  if (live) live.lastText = "";
  return bucket.list.length;
}

export function recordSideBtw(fc, ms, rawText, key = "", btwOrigin = "slash-btw", extra = {}) {
  const btw = parseBtwPrompt(rawText);
  if (!btw.isBtw) return;
  const ask = normalizeMultiline(btw.text).slice(0, 1000);
  if (!ask) return;
  const list = (fc.sideBtw ||= []);
  if (key && list.some((x) => x.key === key)) return;
  const last = list[list.length - 1];
  if (last && last.ask === ask && Math.abs(ms - last.at) < 2000) return;
  const item = { at: ms, ask, said: "", isBtw: true, btwOrigin: btw.origin || btwOrigin, ...(key ? { key } : {}) };
  if (extra?.sid) item.sid = String(extra.sid);
  if (extra?.parentSid) item.parentSid = String(extra.parentSid);
  list.push(item);
  if (list.length > 50) list.splice(0, list.length - 50);
}

export function finishSideBtw(fc, ms, rawReply, parentUuid = "", replyKey = "", sid = "") {
  const said = normalizeMultiline(rawReply).slice(0, 1200);
  const list = fc?.sideBtw;
  if (!said || !Array.isArray(list) || !list.length) return false;
  let target = null;
  if (parentUuid) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].key === parentUuid || list[i].replyKey === parentUuid) { target = list[i]; break; }
    }
  }
  if (!target) {
    for (let i = list.length - 1; i >= 0; i--) {
      const x = list[i];
      if ((!sid || !x.sid || x.sid === sid) && !x.said && ms >= x.at - 1000 && ms - x.at <= 5 * 60 * 1000) {
        target = x;
        break;
      }
    }
  }
  if (!target) return false;
  target.said = said;
  if (replyKey) target.replyKey = replyKey;
  return true;
}

function syncSideQuestionState(fc, sid, usage) {
  if (!sid || !usage || fc.sub) return;
  const isMulti = Boolean(fc.lives?.size || (fc.sid && fc.sid !== sid));
  if (isMulti) return;
  const rounds = roundsListFor(fc, sid);
  const isAgyForkSide = fc.agent === "antigravity"
    && typeof fc.firstStepIndex === "number"
    && fc.firstStepIndex > 0
    && !fc.hasToolCalls
    && !fc.isSubagent
    && rounds.length > 0
    && rounds.length <= 3;
  const isPureBtw = rounds.length > 0
    && rounds.every((r) => r.isBtw)
    && !fc.hasToolCalls;
  const next = Boolean(isAgyForkSide || isPureBtw);
  fc.isSideQuestion = next;
  usage.markSideQuestion?.(sid, next);
  const m = usage.meta?.get?.(sid);
  if (m) m.isSideQuestion = next;
}

export function finishRound(fc, ms, said, isWait = false, sid = "") {
  const bucket = roundsBucketFor(fc, sid);
  if (!bucket.list.length) {
    if (!said || !String(said).trim()) return;
    bucket.list.push({ n: 1, at: ms, doneAt: isWait ? ms : 0, ask: "", said: String(said).trim() });
    return;
  }
  const cur = bucket.list[bucket.list.length - 1];
  if (said && String(said).trim()) cur.said = String(said).trim();
  if (isWait && ms >= cur.at) cur.doneAt = ms;
}

// ---- Claude Code & Qoder CLI JSONL ----
export function ingestClaudeLine(ctx, line, fc, touched) {
  const usage = ctx.usage;
  // 父会话正忙时，subagent 的结束通知先进排队（queue-operation），再作为附件塞进下一轮，不是 user 行
  if (line.indexOf("<task-notification>") >= 0 && !CLAUDE_USER_TYPE_RE.test(line) && !SIDECHAIN_TRUE_RE.test(line)) {
    let q;
    try { q = JSON.parse(line); } catch { return; }
    const text = q.type === "queue-operation" && q.operation === "enqueue" ? q.content
      : q.attachment && q.attachment.type === "queued_command" ? q.attachment.prompt : "";
    const qSid = q.sessionId || q.session_id;
    if (typeof text === "string" && text.startsWith("<task-notification>") && qSid) usage.subNotice(qSid, text, Date.parse(q.timestamp) || 0);
    return;
  }
  const hasBtwCmd = CLAUDE_CMD_HINT_RE.test(line);
  if (!CLAUDE_FAST_RE.test(line) && !hasBtwCmd) return;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  if (d.type === "system" && d.subtype === "local_command") {
    const ms = Date.parse(d.timestamp);
    const sid = d.sessionId || d.session_id || fc.sid;
    if (ms && sid && !usage.stale(fc.agent, ms)) {
      if (!fc.sid) fc.sid = sid;
      recordSideBtw(fc, ms, d.content, d.uuid || String(ms), "slash-btw", { sid });
      const outM = LOCAL_CMD_STDOUT_RE.exec(String(d.content || ""));
      if (outM?.[1]?.trim()) finishSideBtw(fc, ms, outM[1], d.parentUuid || d.uuid || "", d.uuid || "", sid);
    }
    return;
  }
  if (d.type === "custom-title" || d.type === "ai-title") {
    const title = d.type === "custom-title" ? d.customTitle : d.aiTitle;
    const sid = d.sessionId || d.session_id || fc.sid;
    applyClientTitle(usage, fc, sid, title, { custom: d.type === "custom-title" });
    fc.sid = sid;
    return;
  }
  if (d.type === "last-prompt") { fc.sid = d.sessionId || d.session_id || fc.sid; return; }
  if (d.type !== "assistant" && d.type !== "user") return;
  const ms = Date.parse(d.timestamp);
  if (!ms || usage.stale(fc.agent, ms)) return;
  const sid = d.sessionId || d.session_id || fc.sid;
  if (!sid) return;
  const isMulti = Boolean(fc.lives?.size || (fc.live && fc.live.sid && fc.live.sid !== sid));
  const prevLive = isMulti ? fc.lives?.get(sid) : fc.live;
  const effCwd = d.cwd || prevLive?.cwd || (isMulti ? "" : fc.cwd) || "";
  const effApp = d.entrypoint || prevLive?.app || (isMulti ? "" : fc.app) || (fc.agent === "qoder" ? "cli" : "");
  fc.sid = sid;
  if (!isMulti) {
    fc.cwd = effCwd;
    fc.app = effApp;
  }
  const { key, day, s } = usage.touchSess(fc, touched, ms, sid, effCwd, effApp);
  const v = usage.liveOf(fc, sid, ms);
  v.title = usage.titles.get(sid) || fc.titles.get(sid) || v.title;
  v.cwd = effCwd; v.app = effApp;
  if (d.type === "assistant" && d.message) {
    const c = d.message.content;
    const texts = [];
    if (d.isSidechain) {
      for (const b of Array.isArray(c) ? c : []) if (b.type === "text" && b.text) texts.push(b.text);
      if (texts.length) finishSideBtw(fc, ms, texts.join("\n\n"), d.parentUuid || "", d.uuid || "", sid);
      return;
    }
    const model = d.message.model && d.message.model !== "unknown" ? d.message.model : "";
    if (model) v.model = model;
    for (const b of Array.isArray(c) ? c : []) {
      if (b.type === "tool_use") {
        fc.hasToolCalls = true;
        if (b.name === "TodoWrite" && Array.isArray(b.input && b.input.todos)) v.todo = todoOf(b.input.todos.map((t) => [t.status, t.activeForm || t.content]));
        else if (b.name === "TaskCreate" || b.name === "TaskUpdate") {
          const td = applyTaskTool(fc, b.name, b.input, b.id);
          if (td) v.todo = td;
          v.step = stepText(b.name, b.input);
        } else v.step = stepText(b.name, b.input);
      }
      if (b.type === "text" && b.text) v.lastText = b.text;
    }
    const stop = d.message.stop_reason;
    v.state = stop === "end_turn" || stop === "stop_sequence" ? "wait" : "run";
    if (v.state === "wait") v.step = "";
    finishRound(fc, ms, v.lastText, v.state === "wait", sid);
    v.rounds = roundsListFor(fc, sid);
    v.turns = v.rounds.length;
    syncSideQuestionState(fc, sid, usage);
    const msgUsage = extractClaudeMessageUsage(d);
    const msgModel = (msgUsage?.model || (d.message.model && d.message.model !== "unknown" ? d.message.model : "")) || v.model || "";
    recordMsgUsage(usage, fc, sid, {
      id: msgUsage ? msgUsage.id : "",
      key,
      proj: s.proj,
      msgModel,
      out: msgUsage ? msgUsage.out : 0,
      fresh: msgUsage ? msgUsage.fresh : 0,
      cached: msgUsage ? msgUsage.cached : 0,
      ms,
      s,
      v,
      app: effApp,
    });
  } else if (d.type === "user") {
    const c = d.message && d.message.content;
    const rawText = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b.type === "text").map((b) => b.text).join("") : "";
    const outM = LOCAL_CMD_STDOUT_RE.exec(rawText);
    if (outM?.[1]?.trim()) finishSideBtw(fc, ms, outM[1], d.parentUuid || "", d.uuid || "", sid);
    const btw = parseBtwPrompt(rawText);
    const text = btw.text;
    if (d.isSidechain) {
      if (!(Array.isArray(c) && c.some((b) => b.type === "tool_result")) && btw.isBtw && text) {
        recordSideBtw(fc, ms, rawText, d.uuid || String(ms), btw.origin || "slash-btw", { sid });
      }
      return;
    }
    if (fc.agent === "claude" && /^\[Request interrupted/.test(text)) {
      const meta = usage.meta.get(sid);
      if (ms >= v.at) { v.state = "wait"; v.step = ""; }
      if (meta && ms >= meta.lastAt) usage.noteMeta(fc, sid, { lastAt: ms, state: "wait", step: "" });
      return;
    }
    if (!(Array.isArray(c) && c.some((b) => b.type === "tool_result")) && isPromptText(rawText)) {
      day.prompts++;
      startRound(fc, ms, rawText, d.uuid || String(ms), v, sid, { isBtw: btw.isBtw, btwOrigin: btw.origin });
      v.rounds = roundsListFor(fc, sid);
      v.turns = v.rounds.length;
      if (s.text.length < 300) s.text += (s.text ? " / " : "") + text.replace(/\s+/g, " ").slice(0, 300 - s.text.length);
      v.state = "run";
      usage.noteMeta(fc, sid, { title: v.title, text: s.text, cwd: effCwd, app: effApp, lastAt: Math.max(ms, usage.meta.get(sid)?.lastAt || 0), state: v.state, todo: v.todo, turns: v.turns, rounds: v.rounds });
      syncSideQuestionState(fc, sid, usage);
    }
  }
}

// ---- Codex ----
export function isCodexLog(agent) {
  return getAgentIngestor(agent) === ingestCodexLine;
}

// The sidebar and worker deltas are keyed by SID, separately from the path cache.
// A second rollout may still own this SID after the original path was reused.
export function retireCodexSession(usage, sid, replaced) {
  if (!sid) return;
  let pending = false;
  for (const file of usage.files.values()) {
    if (file === replaced || !(file.sid === sid || file.live?.sid === sid || file.lives?.has(sid))) continue;
    if (!file.pendingReplay) return;
    pending = true;
  }
  // A missing rollout retains usage, but cannot authorize writes on its own.
  if (pending) usage.pendingReplaySids.add(sid);
  if (!isCodexLog(usage.meta.get(sid)?.agent)) return;
  usage.meta.delete(sid);
  usage.subagentSids.delete(sid);
  usage.sideQuestionSids.delete(sid);
  usage.dirty = true;
}

// A replacement need not shrink. Compare only bytes present on the last read,
// so appending to a short rollout does not change its identity.
export async function codexPrefixChanged(fh, fc, size) {
  if (!isCodexLog(fc.agent)) return false;
  const head = Buffer.alloc(Math.min(512, size));
  await fh.read(head, 0, head.length, 0);
  const old = head.subarray(0, fc.size);
  const changed = fc.codexHeader && (fc.codexPrefix
    ? compactStringDigest(old.toString("hex")) !== fc.codexPrefix
    : !old.includes(JSON.stringify(fc.sid)));
  fc.codexPrefix = compactStringDigest(head.toString("hex"));
  return changed;
}

export function resetCodexHeader(usage, fc) {
  if (!fc.codexHeader) return;
  retireCodexSession(usage, fc.sid, fc);
  fc.codexHeader = false;
  fc.sid = fc.id;
  fc.cwd = fc.app = fc.model = fc.parentSid = "";
  fc.isSubagent = false;
}

export function ingestCodexLine(ctx, line, fc, touched) {
  const usage = ctx.usage;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  if (!d || typeof d !== "object") return;
  const p = d.payload || {};
  if (d.type === "session_meta") {
    // Spawned rollouts may replay ancestor headers. Keep the first explicit
    // session identity across incremental reads and cache restores.
    if (fc.codexHeader && p.id && p.id !== fc.sid) return;
    if (p.id) fc.codexHeader = true;
    fc.sid = p.id || fc.sid;
    fc.cwd = p.cwd || fc.cwd;
    fc.app = p.originator || fc.app || "codex";
    // 子代理：parent_thread_id，或 source.subagent（含 thread_spawn.parent_thread_id / review / compact 等）。
    const subSource = p.source && typeof p.source === "object" ? p.source.subagent : null;
    const spawn = subSource && typeof subSource === "object" ? subSource.thread_spawn : null;
    const parent = p.parent_thread_id || (spawn && spawn.parent_thread_id) || "";
    if (subSource) fc.isSubagent = true;
    if (parent && parent !== fc.sid) fc.parentSid = String(parent);
    if (fc.parentSid || fc.isSubagent) {
      usage.noteMeta(fc, fc.sid, {
        ...(fc.parentSid ? { parentSid: fc.parentSid } : {}),
        ...(fc.isSubagent ? { isSubagent: true } : {}),
      });
    }
    return;
  }
  if (d.type === "turn_context") { if (p.model) fc.model = p.model; return; }
  const ms = Date.parse(d.timestamp);
  if (!ms || (d.type !== "event_msg" && d.type !== "response_item")) return;
  const sid = fc.sid;
  const tokUsage = extractCodexTokenSnapshot(d);
  const isDialogue = d.type === "response_item"
    ? (p.type === "message" || p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call")
    : (d.type === "event_msg" && ["task_started", "user_message", "agent_message", "task_complete", "turn_aborted", "error"].includes(p.type));
  if (usage.stale(fc.agent, ms)) {
    if (tokUsage) fc.tot = tokUsage;
    return;
  }
  if (!isDialogue && !tokUsage) return;
  let tokMsg = null;
  if (tokUsage) {
    tokMsg = diffCodexTokenUsage(fc.tot, tokUsage);
    fc.tot = tokUsage;
    if (!tokMsg) return;
  }
  const { key, day, s } = usage.touchSess(fc, touched, ms, sid, fc.cwd, fc.app);
  const v = usage.liveOf(fc, sid, ms);
  v.cwd = fc.cwd; v.app = fc.app; v.title = usage.titles.get(sid) || v.title;
  if (d.type === "event_msg") {
    if (p.type === "task_complete") v.state = fc.parentSid ? "done" : "wait";
    else if (p.type === "turn_aborted") v.state = "cancelled";
    else if (p.type === "error") { v.state = "error"; v.err = String(p.message || "").replace(/\s+/g, " ").slice(0, 80); }
    else if (p.type === "task_started" || p.type === "user_message") v.state = "run";
    else if (p.type === "agent_message" && p.message) v.lastText = String(p.message);
  }
  if (d.type === "response_item") {
    if (p.type === "message" && p.role === "user") {
      const rawText = (Array.isArray(p.content) ? p.content : []).filter((b) => b && b.type === "input_text").map((b) => b.text || "").join("");
      const btw = parseBtwPrompt(rawText);
      const text = btw.text;
      if (text && isPromptText(rawText)) {
        day.prompts++;
        startRound(fc, ms, rawText, String(ms), v, "", { isBtw: btw.isBtw, btwOrigin: btw.origin });
        v.turns = fc.rounds ? fc.rounds.list.length : 0;
        v.rounds = fc.rounds ? fc.rounds.list : [];
        if (s.text.length < 300) s.text += (s.text ? " / " : "") + text.replace(/\s+/g, " ").slice(0, 300 - s.text.length);
      }
    }
    if (p.type === "message" && p.role === "assistant") {
      const text = (Array.isArray(p.content) ? p.content : []).filter((b) => b && (b.type === "output_text" || b.type === "text")).map((b) => b.text || "").join(" ");
      if (text) v.lastText = text;
    }
    if (p.type === "function_call" || p.type === "custom_tool_call" || p.type === "local_shell_call") {
      fc.hasToolCalls = true;
      let a = {};
      try { a = typeof p.arguments === "string" ? JSON.parse(p.arguments) : p.arguments || p.action || {}; } catch { /* not JSON */ }
      v.step = stepText(p.name || p.type, a);
      v.state = "run";
    }
  }
  if (v.lastText || v.state === "wait" || v.state === "done") {
    finishRound(fc, ms, v.lastText, v.state === "wait" || v.state === "done");
    v.turns = fc.rounds ? fc.rounds.list.length : 0;
    v.rounds = fc.rounds ? fc.rounds.list : [];
  }
  if (tokMsg || isDialogue) {
    recordMsgUsage(usage, fc, sid, {
      id: tokMsg ? `codex:${fc.id}:${fc.msgs.size}` : "",
      key,
      proj: s.proj,
      msgModel: fc.model,
      out: tokMsg?.out || 0,
      fresh: tokMsg?.fresh || 0,
      cached: tokMsg?.cached || 0,
      ms,
      s,
      v,
      app: fc.app,
      includeErr: !tokMsg,
    });
    syncSideQuestionState(fc, sid, usage);
  }
}

// ---- WorkBuddy ----
export function ingestWorkbuddyLine(ctx, line, fc, touched) {
  const usage = ctx.usage;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  if (d.type === "ai-title") {
    applyClientTitle(usage, fc, fc.sid, d.aiTitle);
    return;
  }
  if (!["message", "reasoning", "function_call", "function_call_result"].includes(d.type) || !+d.timestamp) return;
  const ms = +d.timestamp;
  if (usage.stale(fc.agent, ms)) return;
  if (/(?:^|[\\/])agent-deck-autolog(?:[\\/]|$)/.test(String(d.cwd || fc.cwd || fc.path || ""))) return;
  const wbDb = usage.wbMeta.get(fc.sid);
  const rawCwd = d.cwd || fc.cwd || (wbDb && wbDb.cwd) || "";
  const effCwd = (wbDb && wbDb.groupTitle && (!rawCwd || /[\\/]WorkBuddy[\\/]\d{4}-\d\d-\d\d/i.test(rawCwd))) ? wbDb.groupTitle : rawCwd;
  fc.cwd = effCwd || fc.cwd;
  const wbApp = /(?:^|[\\/])\.codebuddy(?:[\\/]|$)/.test(String(fc.path || "")) ? "cli" : (fc.agent === "workbuddy" ? "workbuddy" : "custom");
  const { key, day, s } = usage.touchSess(fc, touched, ms, fc.sid, fc.cwd, wbApp);
  const v = usage.liveOf(fc, fc.sid, ms);
  v.title = usage.titles.get(fc.sid) || fc.titles.get(fc.sid) || (wbDb && wbDb.title) || v.title;
  v.cwd = fc.cwd;
  if (wbDb && wbDb.model && wbDb.model !== "auto" && !v.model) v.model = wbDb.model;
  if (d.type === "message") {
    v.state = d.role === "assistant" ? ((d.status === "failed" || d.status === "error") ? "error" : "wait") : "run";
    if (d.role === "assistant") {
      v.step = "";
      const text = (Array.isArray(d.content) ? d.content : []).filter((b) => b && (b.type === "output_text" || b.type === "text")).map((b) => b.text || "").join(" ").trim();
      if (text) v.lastText = text;
      finishRound(fc, ms, v.lastText, v.state === "wait");
    }
    if (d.role === "user") {
      const raw = (Array.isArray(d.content) ? d.content : []).filter((b) => b && (b.type === "input_text" || b.type === "text")).map((b) => b.text || "").join("\n");
      const btw = parseBtwPrompt(raw);
      const text = btw.text;
      if (isPromptText(raw)) {
        day.prompts++;
        startRound(fc, ms, raw, d.id || String(ms), v, "", { isBtw: btw.isBtw, btwOrigin: btw.origin });
        if (!v.title) {
          const t0 = text.replace(/\s+/g, " ").trim().slice(0, 80);
          if (t0) v.title = t0;
        }
        if (s.text.length < 300) s.text += (s.text ? " / " : "") + text.replace(/\s+/g, " ").slice(0, 300 - s.text.length);
      }
    }
    v.turns = fc.rounds ? fc.rounds.list.length : 0;
    v.rounds = fc.rounds ? fc.rounds.list : [];
  } else if (d.type === "reasoning") {
    v.state = "run";
    if (!v.step) v.step = t("思考中…");
  } else if (d.type === "function_call") {
    fc.hasToolCalls = true;
    v.state = "run";
    let a = {};
    try { a = typeof d.arguments === "string" ? JSON.parse(d.arguments) : d.arguments || {}; } catch { /* not JSON */ }
    v.step = stepText(d.name, a);
  } else if (d.type === "function_call_result") {
    v.state = (d.status === "failed" || d.status === "error") ? "error" : "run";
  }
  const pd = d.providerData || {}, u = pd.usage;
  const mod = pd.requestModelName || pd.model || v.model;
  if (mod) v.model = mod;
  const hasUsage = Boolean(u && pd.messageId);
  const cached = hasUsage ? (u.inputTokensDetails || []).reduce((k, x) => k + ((x && x.cached_tokens) || 0), 0) : 0;
  recordMsgUsage(usage, fc, fc.sid, {
    id: hasUsage ? ("wb:" + pd.messageId) : "",
    key,
    proj: s.proj,
    msgModel: v.model,
    out: hasUsage ? (u.outputTokens || 0) : 0,
    fresh: hasUsage ? Math.max(0, (u.inputTokens || 0) - cached) : 0,
    cached,
    ms,
    s,
    v,
    app: wbApp,
  });
  syncSideQuestionState(fc, fc.sid, usage);
}

// ---- Antigravity ----
const AGY_URI_SCHEME_RE = /^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//;
const AGY_GEMINI_INTERNAL_RE = /\/\.gemini(?:\/|$)/i;
const AGY_MENTION_PATH_RE = /@\[((?:[A-Za-z]:(?:\\|\/(?!\/))|\/)[^\]]+)\]/g;
const AGY_INLINE_PATH_RE = /(?:^|[\s([{"'「（`])((?:\/Users\/|\/home\/|[A-Za-z]:(?:\\|\/(?!\/)))[^\s`"'<>)\]）}」】，。；：！？]+)/g;
const AGY_SERVER_RESTART_RE = /\[Message\][^\n]*?\bsender=system\b[^\n]*?content=\[Notice\][^\n]*?stopped due to server restart\b/i;

function isIgnoredAntigravityPath(p) {
  return !p || AGY_URI_SCHEME_RE.test(p) || AGY_GEMINI_INTERNAL_RE.test(p.replace(/\\/g, "/"));
}

function cleanAntigravityPathCandidate(raw) {
  return String(raw || "").trim().replace(/[.,;:!?]+$/, "");
}

export function extractAntigravityPromptPath(text) {
  const s = String(text || "");
  if (!s) return "";
  for (const re of [AGY_MENTION_PATH_RE, AGY_INLINE_PATH_RE]) {
    re.lastIndex = 0;
    let m;
    while ((m = re.exec(s)) !== null) {
      const cand = cleanAntigravityPathCandidate(m[1]);
      if (!isIgnoredAntigravityPath(cand)) return cand;
    }
  }
  return "";
}

export function ingestAntigravityLine(ctx, line, fc, touched) {
  const usage = ctx.usage;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  const sid = fc.sid;
  if (fc.firstStepIndex == null && typeof d.step_index === "number") fc.firstStepIndex = d.step_index;
  if (d.type === "SYSTEM_MESSAGE") {
    const content = String(d.content || "");
    if (d.step_index === 0 || (d.step_index == null && !fc.seenUserInput)) {
      const mSender = /\[Message\][^\n]*?\bsender=([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\b/i.exec(content);
      if (mSender && mSender[1] !== sid) {
        fc.parentSid = mSender[1];
        fc.isSubagent = true;
        usage.markSubagent?.(sid, fc.parentSid, true);
        const existing = usage.meta.get(sid);
        if (existing) {
          existing.parentSid = fc.parentSid;
          existing.isSubagent = true;
        }
      }
    }
    if (AGY_SERVER_RESTART_RE.test(content)) {
      const prevState = fc.live?.state || usage.meta.get(sid)?.state || (fc._staleRun ? "run" : "");
      if (prevState !== "run") fc.pendingServerRestart = true;
    } else if (fc.pendingServerRestart) {
      fc.pendingServerRestart = false;
    }
    return;
  }
  if (d.type === "GENERIC") {
    fc.hasToolCalls = true;
    syncSideQuestionState(fc, sid, usage);
    return;
  }
  const ms = Date.parse(d.created_at);
  if (!ms) return;
  if (usage.stale("antigravity", ms)) {
    if (d.type === "USER_INPUT") {
      fc.pendingServerRestart = false;
      fc._staleRun = true;
    } else if (d.type === "PLANNER_RESPONSE" || d.status === "ERROR") {
      fc.pendingServerRestart = false;
      const tools = d.type === "PLANNER_RESPONSE" && Array.isArray(d.tool_calls) ? d.tool_calls : [];
      fc._staleRun = Boolean(d.type === "PLANNER_RESPONSE" && (tools.length > 0 || d.status === "RUNNING"));
    }
    return;
  }
  fc._staleRun = false;
  if (d.type === "USER_INPUT") {
    fc.pendingServerRestart = false;
    fc.seenUserInput = true;
    const raw = String(d.content || "");
    const mMod = /Model Selection` from `[^`]*` to `([^`]+)`/.exec(raw);
    if (mMod) fc.model = mMod[1];
    const btw = parseBtwPrompt(raw);
    const text = btw.text;
    if (!fc.cwd || fc.cwd === "~") {
      const promptPath = extractAntigravityPromptPath(text);
      const inferred = promptPath ? ctx.inferWorkspaceRoot(promptPath) : "";
      if (inferred) {
        fc.cwd = inferred;
        fc.cwdFromPrompt = true;
      }
    }
    const { day, s } = usage.touchSess(fc, touched, ms, sid, fc.cwd || "~", "antigravity");
    const v = usage.liveOf(fc, sid, ms);
    v.cwd = fc.cwd || "~"; v.app = "antigravity";
    if (text && isPromptText(raw)) {
      day.prompts++;
      startRound(fc, ms, raw, String(d.step_index ?? ms), v, "", { isBtw: btw.isBtw, btwOrigin: btw.origin });
      v.turns = fc.rounds ? fc.rounds.list.length : 0;
      v.rounds = fc.rounds ? fc.rounds.list : [];
      if (!v.title) {
        const t0 = text.replace(/^@\[[^\]]+\]\s*/, "").replace(/\s+/g, " ").trim().slice(0, 80);
        if (t0) v.title = t0;
      }
      if (s.text.length < 300) s.text += (s.text ? " / " : "") + text.replace(/\s+/g, " ").slice(0, 300 - s.text.length);
    }
    v.title = usage.titles.get(sid) || v.title;
    v.state = "run"; v.step = "";
    usage.noteMeta(fc, sid, { title: v.title, text: s.text, cwd: v.cwd, app: "antigravity", model: fc.model || v.model || "antigravity", lastAt: Math.max(ms, usage.meta.get(sid)?.lastAt || 0), state: v.state, step: v.step, todo: v.todo, turns: v.turns, rounds: v.rounds });
    syncSideQuestionState(fc, sid, usage);
    return;
  }
  if (d.type !== "PLANNER_RESPONSE" && d.status !== "ERROR") return;
  if (fc.pendingServerRestart) {
    fc.pendingServerRestart = false;
    const tools = d.type === "PLANNER_RESPONSE" && Array.isArray(d.tool_calls) ? d.tool_calls : [];
    if (d.type === "PLANNER_RESPONSE" && !tools.length && d.status !== "ERROR" && d.status !== "RUNNING") return;
  }
  const { key, s } = usage.touchSess(fc, touched, ms, sid, fc.cwd || "~", "antigravity");
  const v = usage.liveOf(fc, sid, ms);
  v.title = usage.titles.get(sid) || v.title;
  if (fc.model) v.model = fc.model;
  if (d.type === "PLANNER_RESPONSE") {
    const tools = Array.isArray(d.tool_calls) ? d.tool_calls : [];
    if (tools.length) {
      fc.hasToolCalls = true;
      v.state = "run";
      for (const tc of tools) {
        const inp = unquoteArgs(tc.args);
        const p0 = inp.Path || inp.TargetFile || inp.SearchPath || inp.DirectoryPath || "";
        if (
          p0 && typeof p0 === "string"
          && (p0.startsWith("/") || /^[A-Za-z]:(?:\\|\/(?!\/))/.test(p0))
          && !AGY_URI_SCHEME_RE.test(p0)
          && (!fc.cwd || fc.cwd === "~" || fc.cwdFromPrompt)
          && !/\/\.gemini\//i.test(p0.replace(/\\/g, "/"))
        ) {
          const inferred = ctx.inferWorkspaceRoot(p0);
          if (inferred) {
            fc.cwd = inferred;
            fc.cwdFromPrompt = false;
            s.cwd = fc.cwd; s.proj = ctx.projectName(fc.cwd);
          }
        }
        v.step = stepText(tc.name, inp);
      }
    } else {
      v.state = d.status === "ERROR" ? "error" : d.status === "RUNNING" ? "run" : (fc.parentSid || fc.isSubagent) && d.status === "DONE" ? "done" : "wait";
      if (v.state === "wait" || v.state === "done") v.step = "";
      if (typeof d.content === "string" && d.content.trim()) v.lastText = d.content.trim();
      finishRound(fc, ms, v.lastText, v.state === "wait" || v.state === "done");
      v.turns = fc.rounds ? fc.rounds.list.length : 0;
      v.rounds = fc.rounds ? fc.rounds.list : [];
    }
  } else if (d.status === "ERROR") {
    v.state = "error";
    v.err = String(d.content || "").replace(/\s+/g, " ").slice(0, 120);
  }
  v.cwd = fc.cwd || "~"; v.app = "antigravity";
  const stepUsage = extractAntigravityStepUsage(d);
  recordMsgUsage(usage, fc, sid, {
    id: stepUsage ? `ag:${sid}:${d.step_index ?? fc.msgs.size}` : "",
    key,
    proj: s.proj,
    msgModel: v.model || "antigravity",
    out: stepUsage?.out || 0,
    fresh: stepUsage?.fresh || 0,
    cached: stepUsage?.cached || 0,
    ms,
    s,
    v,
    app: "antigravity",
    fallbackModel: "antigravity",
    includeErr: true,
  });
  syncSideQuestionState(fc, sid, usage);
}

// ---- DeepSeek Harness ----
export function ingestDshLine(ctx, line, fc, touched) {
  if (!line) return;
  const usage = ctx.usage;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  const typ = d.type;
  const ms = +d.time || Date.parse(d.timestamp) || 0;
  if (typ === "session") {
    fc.sid = d.id || fc.sid;
    fc.cwd = d.cwd || fc.cwd;
    fc.app = "dsh";
    fc.createdAt = d.createdAt || fc.createdAt;
    if (d.parentSession) fc.parentSid = String(d.parentSession);   // 子代理（delegationDepth ≥ 1）挂在母会话下面
    if (Number(d.delegationDepth) > 0) fc.isSubagent = true;
    const existing = usage.meta.get(fc.sid);
    usage.noteMeta(fc, fc.sid, { cwd: fc.cwd, app: "dsh", lastAt: existing?.lastAt || ms || d.createdAt || 0, ...(fc.parentSid ? { parentSid: fc.parentSid } : {}), ...(fc.isSubagent ? { isSubagent: true } : {}) });
    return;
  }
  if (!ms) return;
  if (typ === "session/title") {
    applyClientTitle(usage, fc, fc.sid, d.data && d.data.title);
    return;
  }
  if (!DSH_TOUCH.has(typ) || usage.stale("dsh", ms)) return;
  const sid = fc.sid;
  const { key, day, s } = usage.touchSess(fc, touched, ms, sid, fc.cwd, "dsh");
  const v = usage.liveOf(fc, sid, ms);
  v.cwd = fc.cwd;
  v.title = usage.titles.get(sid) || fc.titles.get(sid) || v.title;
  const data = d.data || {};
  if (typ === "user/message") {
    const content = data.message ? data.message.content : data.content;
    const text = Array.isArray(content) ? content.filter((b) => b && b.type === "text").map((b) => b.text || "").join("") : String(content || "");
    // DSH writes its own bookkeeping as user-role messages (time context, skill
    // catalogue, …). Only what the person typed is a prompt.
    const kind = data.source && data.source.kind;
    const btw = parseBtwPrompt(text);
    if (isPromptText(text) && (!kind || kind === "user")) {
      day.prompts++;
      startRound(fc, ms, text, String(d.seq ?? ms), v, "", { isBtw: btw.isBtw, btwOrigin: btw.origin });
      v.turns = fc.rounds ? fc.rounds.list.length : 0;
      v.rounds = fc.rounds ? fc.rounds.list : [];
      if (s.text.length < 300) s.text += (s.text ? " / " : "") + btw.text.replace(/\s+/g, " ").slice(0, 300 - s.text.length);
      v.state = "run";
      usage.noteMeta(fc, sid, { title: v.title, text: s.text, cwd: fc.cwd, app: "dsh", lastAt: Math.max(ms, usage.meta.get(sid)?.lastAt || 0), state: "run", turns: v.turns, rounds: v.rounds });
      syncSideQuestionState(fc, sid, usage);
    }
  } else if (typ === "turn/start") {
    v.state = "run"; v.err = "";
  } else if (typ === "step/start") {
    v.state = "run";
  } else if (typ === "tool/call") {
    fc.hasToolCalls = true;
    v.state = "run";
    let a = {};
    try { a = typeof data.arguments === "string" ? JSON.parse(data.arguments) : data.arguments || {}; } catch { /* not JSON */ }
    v.step = stepText(data.name, a);
    syncSideQuestionState(fc, sid, usage);
  } else if (typ === "assistant/message") {
    v.state = "run";
    const msg = data.message || {};
    const content = msg.content || [];
    for (const b of Array.isArray(content) ? content : []) {
      if (b.type === "text" && b.text) v.lastText = b.text;
      if (b.type === "tool-call" || b.type === "tool_use") {
        fc.hasToolCalls = true;
        v.step = stepText(b.name, b.arguments || b.input);
      }
    }
    finishRound(fc, ms, v.lastText, false);
    v.turns = fc.rounds ? fc.rounds.list.length : 0;
    v.rounds = fc.rounds ? fc.rounds.list : [];
    const src = msg.source || {};
    if (src.model) v.model = src.model;
    const u = data.usage;
    const hasUsage = Boolean(u && (u.outputTokens || u.inputTokens || u.cacheReadTokens));
    recordMsgUsage(usage, fc, sid, {
      id: hasUsage ? (msg.id || `dsh:${sid}:${d.seq ?? fc.msgs.size}`) : "",
      key,
      proj: s.proj,
      msgModel: src.model || v.model,
      out: hasUsage ? (u.outputTokens || 0) : 0,
      fresh: hasUsage ? (u.inputTokens || 0) + (u.cacheWriteTokens || 0) : 0,
      cached: hasUsage ? (u.cacheReadTokens || 0) : 0,
      ms,
      s,
      v,
      app: "dsh",
    });
    syncSideQuestionState(fc, sid, usage);
  } else if (typ === "turn/end") {
    const reason = data.reason || {};
    const isChild = !!(fc.parentSid || fc.isSubagent);
    const errText = String((reason.error && (reason.error.message || reason.error.code)) || "");
    // 额度不够和普通报错不是一回事：前者要落到 HITLIMIT，而不是 ERRORED。
    const quota = reason.kind === "error" && /ACCOUNT_QUOTA|Insufficient Balance|\b402\b|quota|rate.?limit|额度|余额/i.test(`${errText} ${reason.error?.code || ""}`);
    if (reason.kind === "error") { v.state = quota ? "limit" : "error"; v.err = errText.slice(0, 120); }
    else if (reason.kind === "aborted") v.state = "cancelled";
    else v.state = isChild ? "done" : "wait";
    // 这一轮为什么会没有正文：整轮被中断 / 额度断掉，留给日记显式记一句。
    const cur = fc.rounds && fc.rounds.list[fc.rounds.list.length - 1];
    if (cur) {
      if (reason.kind === "aborted") cur.aborted = true;
      if (quota) cur.quota = true;
    }
    v.step = "";
    finishRound(fc, ms, v.lastText, v.state === "wait" || v.state === "done");
    v.turns = fc.rounds ? fc.rounds.list.length : 0;
    v.rounds = fc.rounds ? fc.rounds.list : [];
    const meta = usage.meta.get(sid) || {};
    usage.noteMeta(fc, sid, { title: v.title, text: s.text, cwd: fc.cwd, app: "dsh", model: v.model || meta.model, state: v.state, step: "", err: v.err, turns: v.turns, rounds: v.rounds, lastAt: Math.max(ms, meta.lastAt || 0) });
    syncSideQuestionState(fc, sid, usage);
  }
}

export function ingestCursorLine(ctx, line, fc, touched) {
  let d;
  try { d = JSON.parse(line); } catch { return; }
  ingestCursorEvent(ctx, d, fc, touched);
}

function ingestTraeLine(ctx, line, fc, touched) {
  let d;
  try { d = JSON.parse(line); } catch { return; }
  ingestTraeEvent(ctx, d, fc, touched);
}

const CUSTOM_INGESTORS = new Map();

export const BUILTIN_AGENT_INGESTORS = {
  claude: ingestClaudeLine,
  qoder: ingestClaudeLine,
  qwenwork: ingestClaudeLine,
  codex: ingestCodexLine,
  workbuddy: ingestWorkbuddyLine,
  antigravity: ingestAntigravityLine,
  cursor: ingestCursorLine,
  trae: ingestTraeLine,
  dsh: ingestDshLine,
};

export function registerAgentIngestor(agent, ingestFn) {
  const id = String(agent || "").trim();
  if (!id || typeof ingestFn !== "function") throw new Error("Agent ingestor requires agent id and function");
  CUSTOM_INGESTORS.set(id, ingestFn);
  return () => CUSTOM_INGESTORS.delete(id);
}

const CUSTOM_TRACKING_INGESTORS = {
  "generic-jsonl": ingestGenericJsonlLine,
  "claude-jsonl": ingestClaudeLine,
  "workbuddy-jsonl": ingestWorkbuddyLine,
  "codex-jsonl": ingestCodexLine,
};

export function getAgentIngestor(agent) {
  const custom = CUSTOM_INGESTORS.get(agent) || BUILTIN_AGENT_INGESTORS[agent];
  if (custom) return custom;
  const fmt = AGENTS[agent]?.customTrackingFormat;
  return fmt ? (CUSTOM_TRACKING_INGESTORS[fmt] || null) : null;
}

export function ingestAgentLine(agent, ctx, line, fc, touched) {
  const fn = getAgentIngestor(agent);
  if (fn) return fn(ctx, line, fc, touched);
}
