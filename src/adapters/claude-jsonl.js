// Claude Code & Qoder CLI / QwenWork JSONL session line ingestor.

import { isPromptText, parseBtwPrompt } from "../core/prompt-text.js";
import { extractClaudeMessageUsage } from "./transcript-usage-core.js";
import {
  applyClientTitle,
  applyTaskTool,
  finishRound,
  finishSideBtw,
  recordMsgUsage,
  recordSideBtw,
  roundsListFor,
  startRound,
  stepText,
  syncSideQuestionState,
  todoOf,
} from "./jsonl-ingestor-core.js";

const CLAUDE_FAST_RE = /"type"\s*:\s*"(?:assistant|user|derived-from|custom-title|ai-title|last-prompt)"/;
const CLAUDE_USER_TYPE_RE = /"type"\s*:\s*"user"/;
const SIDECHAIN_TRUE_RE = /"isSidechain"\s*:\s*true/;
const CLAUDE_CMD_HINT_RE = /(?:<command-name>\s*\\?\/?btw\s*<\/command-name>|<local-command-stdout>)/i;
const LOCAL_CMD_STDOUT_RE = /<local-command-stdout>([\s\S]*?)<\/local-command-stdout>/i;

function noteClaudeFork(usage, fc, d) {
  const sid = d.sessionId || d.session_id || fc.sid;
  if (!sid || fc.sub || d.isSidechain || fc.agent !== "claude") return;
  const derived = d.type === "derived-from";
  const valid = id => typeof id === "string" && id.trim() && id.trim() !== sid;
  const parent = derived
    ? Array.isArray(d.sessions) && d.sessions.find(s => s?.type === "claude_code_session" && s.via === "fork" && valid(s.id))?.id
    : d.forkedFrom?.sessionId;
  if (!valid(parent)) return;
  // A replayed user row can carry an earlier ancestor. The session header wins.
  if (derived || !usage.meta.get(sid)?.continuationOf) usage.noteMeta(fc, sid, { continuationOf: parent.trim() });
}

export function ingestClaudeLine(ctx, line, fc, touched) {
  const usage = ctx.usage;
  // 父会话正忙时，subagent 的结束通知先进排队（queue-operation），再作为附件塞进下一轮，不是 user 行
  if (line.indexOf("<task-notification>") >= 0 && !CLAUDE_USER_TYPE_RE.test(line) && !SIDECHAIN_TRUE_RE.test(line)) {
    let q;
    try { q = JSON.parse(line); } catch { return; }
    if (!q || typeof q !== "object") return;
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
  if (!d || typeof d !== "object") return;
  if (d.type === "derived-from") { noteClaudeFork(usage, fc, d); return; }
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
  if (d.type === "user" && d.forkedFrom) noteClaudeFork(usage, fc, d);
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
  if (d.type === "assistant" && d.message && typeof d.message === "object") {
    const c = d.message.content;
    const texts = [];
    if (d.isSidechain) {
      for (const b of Array.isArray(c) ? c : []) if (b && typeof b === "object" && b.type === "text" && typeof b.text === "string" && b.text) texts.push(b.text);
      if (texts.length) finishSideBtw(fc, ms, texts.join("\n\n"), d.parentUuid || "", d.uuid || "", sid);
      return;
    }
    const model = d.message.model && d.message.model !== "unknown" ? d.message.model : "";
    if (model) v.model = model;
    for (const b of Array.isArray(c) ? c : []) {
      if (!b || typeof b !== "object") continue;
      if (b.type === "tool_use") {
        fc.hasToolCalls = true;
        if (b.name === "TodoWrite" && Array.isArray(b.input && b.input.todos)) {
          v.todo = todoOf(b.input.todos.filter((t) => t && typeof t === "object").map((t) => [t.status, t.activeForm || t.content]));
        } else if (b.name === "TaskCreate" || b.name === "TaskUpdate") {
          const td = applyTaskTool(fc, b.name, b.input, b.id);
          if (td) v.todo = td;
          v.step = stepText(b.name, b.input);
        } else v.step = stepText(b.name, b.input);
      }
      if (b.type === "text" && typeof b.text === "string" && b.text) v.lastText = b.text;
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
    const c = d.message && typeof d.message === "object" ? d.message.content : null;
    const rawText = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b && typeof b === "object" && b.type === "text" && typeof b.text === "string").map((b) => b.text).join("") : "";
    const outM = LOCAL_CMD_STDOUT_RE.exec(rawText);
    if (outM?.[1]?.trim()) finishSideBtw(fc, ms, outM[1], d.parentUuid || "", d.uuid || "", sid);
    const btw = parseBtwPrompt(rawText);
    const text = btw.text;
    if (d.isSidechain) {
      if (!(Array.isArray(c) && c.some((b) => b && typeof b === "object" && b.type === "tool_result")) && btw.isBtw && text) {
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
    if (!(Array.isArray(c) && c.some((b) => b && typeof b === "object" && b.type === "tool_result")) && isPromptText(rawText)) {
      const delegated = fc.agent === "claude" && !fc.sub && d.entrypoint === "opencode" && d.promptSource === "sdk"
        && !roundsListFor(fc, sid).length && /^The user does not interact with this session\. Your parent agent started it\b/.test(rawText.trimStart());
      if (delegated) usage.noteMeta(fc, sid, { isSubagent: true });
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
