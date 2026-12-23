// DeepSeek Harness (DSH) JSONL/Zstd session line ingestor.

import { isPromptText, parseBtwPrompt } from "../core/prompt-text.js";
import {
  applyClientTitle,
  finishRound,
  recordMsgUsage,
  startRound,
  stepText,
  syncSideQuestionState,
} from "./jsonl-ingestor-core.js";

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
