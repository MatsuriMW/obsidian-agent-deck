// Antigravity transcript JSONL line ingestor and prompt path extraction.

import { isPromptText, parseBtwPrompt } from "../core/prompt-text.js";
import { extractAntigravityStepUsage } from "./transcript-usage-core.js";
import {
  finishRound,
  recordMsgUsage,
  startRound,
  stepText,
  syncSideQuestionState,
  unquoteArgs,
} from "./jsonl-ingestor-core.js";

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
