// Claude Code subagent metadata, sidechain JSONL, and task-notification adapter.

import fs from "fs";
import { parseBtwPrompt } from "../core/prompt-text.js";
import { finishSideBtw, recordSideBtw, stepText } from "./jsonl-ingestor-core.js";

const fsp = fs.promises;

export async function readClaudeSubagentMeta(usage, p, fc) {
  try {
    const m = JSON.parse(await fsp.readFile(p.replace(/\.jsonl$/, ".meta.json"), "utf8"));
    const r = usage.subOf(fc.parentSid, fc.sub);
    r.desc = String(m.description || "");
    r.type = String(m.agentType || "");
    r.bg = m.requestShape === "background";
  } catch { /* older versions lack meta */ }
}

export function ingestClaudeSubagentLine(usage, fc, line) {
  if (!/"isSidechain"\s*:\s*true/.test(line)) return;
  let d;
  try { d = JSON.parse(line); } catch { return; }
  const ms = Date.parse(d.timestamp);
  if (!ms) return;
  const r = usage.subOf(fc.parentSid, fc.sub);
  if (!r.start || ms < r.start) r.start = ms;
  if (ms < r.at) return;
  r.at = ms;
  if (r.end && ms > r.endAt) r.end = "";
  const c = d.message && d.message.content;
  if (d.type === "user") {
    if (!r.end && !r.handed) r.state = "run";
    const rawText = typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b && b.type === "text").map((b) => b.text || "").join("") : "";
    if (rawText && !(Array.isArray(c) && c.some((b) => b && b.type === "tool_result")) && parseBtwPrompt(rawText).isBtw) {
      recordSideBtw(fc, ms, rawText, d.uuid || String(ms), "sidechain", { sid: fc.sub || fc.sid || "", parentSid: fc.parentSid || "" });
    }
    return;
  }
  const stop = d.message && d.message.stop_reason;
  const tools = (Array.isArray(c) ? c : []).filter((b) => b && b.type === "tool_use");
  if (tools.length) r.handed = tools.some((b) => b.name === "SubagentHandback");
  if (!r.end) r.state = r.handed || stop === "end_turn" || stop === "stop_sequence" ? "done" : "run";
  for (const b of tools) if (b.name !== "SubagentHandback") r.step = stepText(b.name, b.input);
  const hb = tools.find((b) => b.name === "SubagentHandback");
  const said = (Array.isArray(c) ? c : []).filter((b) => b && b.type === "text").map((b) => b.text || "").join("\n").trim();
  if (hb && hb.input) r.last = String(hb.input.message || hb.input.report || hb.input.result || "");
  else if (said && !r.handed) r.last = said;
  if (said && fc.sideBtw?.length) finishSideBtw(fc, ms, said, d.parentUuid || "", d.uuid || "", fc.sub || fc.sid || "");
  const u = d.message && d.message.usage;
  if (u && d.message.id) r.tok.set(d.message.id, (u.output_tokens || 0) + (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0));
}

export function ingestClaudeSubagentNotice(usage, sid, text, ms) {
  const id = (/<task-id>([^<]+)<\/task-id>/.exec(text) || [])[1], st = (/<status>([^<]+)<\/status>/.exec(text) || [])[1];
  if (!id || !st) return;
  const known = usage.subs.get(sid) && usage.subs.get(sid).get(id), sum = /<summary>Agent "([^"]*)"/.exec(text);
  if (!known && !sum) return;
  const r = usage.subOf(sid, id);
  if (!r.desc && sum) r.desc = sum[1];
  if (!r.start) r.start = ms;
  if (ms < r.endAt) return;
  r.end = st; r.endAt = ms; r.at = Math.max(r.at, ms);
  r.state = st === "completed" ? "done" : "fail";
}
