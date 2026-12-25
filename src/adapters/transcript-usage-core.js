// Shared JSONL transcript token usage extractors for Claude Code, Codex, and Antigravity.
// Pure helpers shared between main session ingestors and isolated ACP readers (e.g. ChatCut).

import { toEpochMs } from "../infra/platform.js";

const STRICT_DECIMAL_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:e[+-]?\d+)?$/i;

function parseStrictFiniteNumber(v) {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "string") {
    const trimmed = v.trim();
    if (!trimmed || !STRICT_DECIMAL_RE.test(trimmed)) return null;
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** Coerce a numeric token count to a non-negative finite number (0 for non-number/non-numeric-string, negative, NaN, or Infinity). */
export function safeNonNegFinite(v) {
  const n = parseStrictFiniteNumber(v);
  return n !== null && n > 0 ? n : 0;
}

/** Extract message-level token usage & model from a Claude Code assistant JSONL record. */
export function extractClaudeMessageUsage(d) {
  if (
    !d ||
    d.type !== "assistant" ||
    d.isSidechain ||
    !d.message ||
    typeof d.message !== "object" ||
    !d.message.usage ||
    typeof d.message.usage !== "object" ||
    !d.message.id
  ) return null;
  const u = d.message.usage;
  const m = String(d.message.model || "").trim();
  const model = m && m !== "unknown" && m !== "<synthetic>" ? m : "";
  const out = safeNonNegFinite(u.output_tokens);
  const fresh = safeNonNegFinite(safeNonNegFinite(u.input_tokens) + safeNonNegFinite(u.cache_creation_input_tokens));
  const cached = safeNonNegFinite(u.cache_read_input_tokens);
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
  if (!tot || typeof tot !== "object" || Array.isArray(tot)) return null;
  for (const raw of [tot.output_tokens, tot.input_tokens, tot.cached_input_tokens]) {
    if (raw === undefined || raw === null) continue;
    const n = parseStrictFiniteNumber(raw);
    if (n === null || n < 0) return null;
  }
  const out = safeNonNegFinite(tot.output_tokens);
  const input = safeNonNegFinite(tot.input_tokens);
  const cached = safeNonNegFinite(tot.cached_input_tokens);
  return {
    out,
    fresh: Math.max(0, input - cached),
    cached,
  };
}

/** Compute positive per-turn token delta between cumulative Codex token snapshots, or null if zero. */
export function diffCodexTokenUsage(prev, cur) {
  if (!cur || typeof cur !== "object") return null;
  const base = prev && typeof prev === "object" ? prev : { out: 0, fresh: 0, cached: 0 };
  const out = Math.max(0, safeNonNegFinite(cur.out) - safeNonNegFinite(base.out));
  const fresh = Math.max(0, safeNonNegFinite(cur.fresh) - safeNonNegFinite(base.fresh));
  const cached = Math.max(0, safeNonNegFinite(cur.cached) - safeNonNegFinite(base.cached));
  return out || fresh || cached ? { out, fresh, cached } : null;
}

/** Extract step-level token usage & model from an Antigravity `transcript.jsonl` record. */
export function extractAntigravityStepUsage(d) {
  if (!d || typeof d !== "object") return null;
  const model = typeof d.model === "string" ? d.model.trim() : "";
  const out = safeNonNegFinite(d.output_tokens);
  const fresh = safeNonNegFinite(d.input_tokens);
  const cached = safeNonNegFinite(d.cache_read_tokens);
  if (!out && !fresh && !cached) return null;
  return {
    at: toEpochMs(d.created_at),
    model,
    out,
    fresh,
    cached,
  };
}
