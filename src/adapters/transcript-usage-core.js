// Shared JSONL transcript token usage extractors for Claude Code, Codex, and Antigravity.
// Pure helpers shared between main session ingestors and isolated ACP readers (e.g. ChatCut).

import { toEpochMs } from "../infra/platform.js";

/** Extract message-level token usage & model from a Claude Code assistant JSONL record. */
export function extractClaudeMessageUsage(d) {
  if (!d || d.type !== "assistant" || d.isSidechain || !d.message?.usage || !d.message?.id) return null;
  const u = d.message.usage;
  const m = String(d.message.model || "").trim();
  const model = m && m !== "unknown" && m !== "<synthetic>" ? m : "";
  const out = Number(u.output_tokens) || 0;
  const fresh = (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
  const cached = Number(u.cache_read_input_tokens) || 0;
  return {
    id: `${d.message.id}:${d.requestId || ""}`,
    at: toEpochMs(d.timestamp),
    model,
    out,
    fresh,
    cached,
  };
}

/** Extract cumulative Codex token usage snapshot from a `token_count` event record. */
export function extractCodexTokenSnapshot(d) {
  const tot = d?.type === "event_msg" && d.payload?.type === "token_count" && d.payload.info?.total_token_usage;
  if (!tot) return null;
  return {
    out: Number(tot.output_tokens) || 0,
    fresh: Math.max(0, (Number(tot.input_tokens) || 0) - (Number(tot.cached_input_tokens) || 0)),
    cached: Number(tot.cached_input_tokens) || 0,
  };
}

/** Compute positive per-turn token delta between cumulative Codex token snapshots, or null if zero. */
export function diffCodexTokenUsage(prev, cur) {
  if (!cur) return null;
  const base = prev || { out: 0, fresh: 0, cached: 0 };
  const out = Math.max(0, cur.out - (base.out || 0));
  const fresh = Math.max(0, cur.fresh - (base.fresh || 0));
  const cached = Math.max(0, cur.cached - (base.cached || 0));
  return out || fresh || cached ? { out, fresh, cached } : null;
}

/** Extract step-level token usage & model from an Antigravity `transcript.jsonl` record. */
export function extractAntigravityStepUsage(d) {
  if (!d || typeof d !== "object") return null;
  const model = typeof d.model === "string" ? d.model.trim() : "";
  const out = Number(d.output_tokens) || 0;
  const fresh = Number(d.input_tokens) || 0;
  const cached = Number(d.cache_read_tokens) || 0;
  if (!out && !fresh && !cached) return null;
  return {
    at: toEpochMs(d.created_at),
    model,
    out,
    fresh,
    cached,
  };
}
