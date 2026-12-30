// Per-agent session log ingestors & extensible dispatcher.
//
// Each ingestor transforms one raw log line/record into updates on the shared
// file-state (`fc`) and `AgentUsage` instance (`ctx.usage`). New JSONL/stream
// agents can be registered without modifying `src/readers.js`.

import { AGENTS } from "../constants.js";
import { compactStringDigest } from "../infra/platform.js";
import { ingestCursorEvent } from "../adapters/cursor-sessions.js";
import { ingestTraeEvent } from "../adapters/trae-sessions.js";
import { ingestGenericJsonlLine } from "../adapters/generic-jsonl-sessions.js";
import { ingestClaudeLine } from "../adapters/claude-jsonl.js";
import { ingestCodexLine } from "../adapters/codex-jsonl.js";
import { ingestWorkbuddyLine } from "../adapters/workbuddy-jsonl.js";
import { extractAntigravityPromptPath, ingestAntigravityLine } from "../adapters/antigravity-jsonl.js";
import { ingestDshLine } from "../adapters/dsh-jsonl.js";

export {
  stepText,
  todoOf,
  applyTaskTool,
  roundsListFor,
  startRound,
  recordSideBtw,
  finishSideBtw,
  finishRound,
} from "../adapters/jsonl-ingestor-core.js";
export {
  ingestClaudeLine,
  ingestCodexLine,
  ingestWorkbuddyLine,
  extractAntigravityPromptPath,
  ingestAntigravityLine,
  ingestDshLine,
};

// ---- Codex identity & retirement guards ----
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

const BUILTIN_AGENT_INGESTORS = {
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
