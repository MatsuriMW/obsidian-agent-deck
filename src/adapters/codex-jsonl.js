// Codex CLI / Desktop JSONL session line ingestor.

import { isPromptText, parseBtwPrompt } from "../core/prompt-text.js";
import { diffCodexTokenUsage, extractCodexTokenSnapshot } from "./transcript-usage-core.js";
import {
  finishRound,
  recordMsgUsage,
  startRound,
  stepText,
  syncSideQuestionState,
} from "./jsonl-ingestor-core.js";

export function ingestCodexLine(ctx, line, fc, touched) {
  const usage = ctx.usage;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  if (!d || typeof d !== "object") return;
  const p = d.payload && typeof d.payload === "object" ? d.payload : {};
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
