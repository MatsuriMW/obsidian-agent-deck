// WorkBuddy / CodeBuddy JSONL session line ingestor.

import { isPromptText, parseBtwPrompt } from "../core/prompt-text.js";
import { t } from "../i18n.js";
import {
  applyClientTitle,
  finishRound,
  recordMsgUsage,
  startRound,
  stepText,
  syncSideQuestionState,
} from "./jsonl-ingestor-core.js";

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
