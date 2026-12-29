// Shared Hook collector utilities, state serialization, event ingestion,
// and tool-timeline conversation builder for Hook-based adapters (Cursor, Trae).

import fs from "fs";
import os from "os";
import { cleanUserPrompt, isPromptText, parseBtwPrompt } from "../core/prompt-text.js";
import { normalizeFsPath, resolveNodeBinary, stripBom, writeAtomicSync } from "../infra/platform.js";
import { safeNonNegFinite } from "./transcript-usage-core.js";

export function findNodeBinary(homeDir = os.homedir(), opts = {}) {
  return resolveNodeBinary({ homeDir, ...opts }) || "node";
}

export function readHooksJson(file) {
  try {
    const raw = stripBom(fs.readFileSync(file, "utf8"));
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : { version: 1, hooks: {} };
  } catch {
    return { version: 1, hooks: {} };
  }
}

export function isHookScriptUpToDate(scriptPath, marker, version) {
  if (!fs.existsSync(scriptPath)) return { scriptExists: false, scriptUpToDate: false };
  try {
    const content = fs.readFileSync(scriptPath, "utf8");
    return { scriptExists: true, scriptUpToDate: content.includes(`${marker} v${version}`) };
  } catch {
    return { scriptExists: true, scriptUpToDate: false };
  }
}

export function writeHooksJson(hooksPath, mutate) {
  const cfg = readHooksJson(hooksPath);
  if (!Number.isFinite(cfg.version) || cfg.version < 1) cfg.version = 1;
  const hooks = cfg.hooks && typeof cfg.hooks === "object" && !Array.isArray(cfg.hooks) ? { ...cfg.hooks } : {};
  mutate(hooks, cfg);
  cfg.hooks = hooks;
  writeAtomicSync(hooksPath, JSON.stringify(cfg, null, 2) + "\n");
}

export function uninstallHookFiles({ scriptPath, hooksPaths, stripEventList }) {
  const updatedPaths = [];
  for (const hooksPath of hooksPaths) {
    if (!fs.existsSync(hooksPath)) continue;
    updatedPaths.push(hooksPath);
    writeHooksJson(hooksPath, (hooks) => {
      for (const ev of Object.keys(hooks)) {
        if (!Array.isArray(hooks[ev])) continue;
        const kept = stripEventList(hooks[ev]);
        if (kept.length) hooks[ev] = kept;
        else delete hooks[ev];
      }
    });
  }
  try { if (fs.existsSync(scriptPath)) fs.unlinkSync(scriptPath); } catch { /* ignore */ }
  return updatedPaths;
}

export function normalizeHookFsPath(raw) {
  return normalizeFsPath(raw, { uncStyle: "native" });
}

const HOOK_SCRIPT_HELPERS_SRC = `const MAX_OUTPUT = 65536;
const MAX_INPUT = 16384;

function normHookFsPath(raw) {
  let s = String(raw || "").trim();
  if (/^file:\\/\\//i.test(s)) {
    try {
      const u = new URL(s);
      s = u.hostname && u.hostname.toLowerCase() !== "localhost"
        ? "//" + u.hostname + decodeURIComponent(u.pathname || "")
        : decodeURIComponent(u.pathname || "");
    } catch { s = s.replace(/^file:\\/\\//i, ""); }
  }
  if (/^\\/[A-Za-z]:(?:[\\\\/]|$)/.test(s)) s = s.slice(1);
  if (/^(?:\\/\\/\\?\\/UNC\\/|\\\\\\\\\\?\\\\UNC\\\\)/i.test(s)) return "\\\\\\\\" + s.slice(8).replace(/\\//g, "\\\\\\\\");
  if (/^(?:\\/\\/\\?\\/|\\\\\\\\\\?\\\\)/.test(s)) s = s.slice(4);
  return s;
}
function capString(val, max) {
  const s = typeof val === "string" ? val : val == null ? "" : JSON.stringify(val);
  if (s.length <= max) return { text: s, truncated: false, length: s.length };
  return { text: s.slice(0, max), truncated: true, length: s.length };
}
function capInput(input) {
  if (input == null) return undefined;
  try {
    const raw = JSON.stringify(input);
    if (raw.length <= MAX_INPUT) return input;
    return { _truncated: true, _length: raw.length, preview: raw.slice(0, MAX_INPUT) };
  } catch { return undefined; }
}
function num(v) { const n = Number(v); return Number.isFinite(n) && n > 0 ? n : 0; }`;

export function hookScriptPreludeSrc({ marker, version, extraSrc = "" }) {
  return `// ${marker} v${version}
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";

${HOOK_SCRIPT_HELPERS_SRC}
${extraSrc ? `\n${extraSrc}\n` : ""}
const eventArg = process.argv[2] || "";
let raw = "";
try { raw = fs.readFileSync(0, "utf8").replace(/^\\uFEFF/, ""); } catch {}
let p = {};
try { p = raw ? JSON.parse(raw) : {}; } catch { p = {}; }

const event = String(p.hook_event_name || eventArg || "");`;
}

export function assignHookTokensSrc({ inExpr, outExpr, cacheReadExpr, cacheWriteExpr }) {
  return `    const inT = num(${inExpr}), outT = num(${outExpr}), cr = num(${cacheReadExpr}), cw = num(${cacheWriteExpr});
    if (inT) rec.inTok = inT;
    if (outT) rec.outTok = outT;
    if (cr) rec.cacheRead = cr;
    if (cw) rec.cacheWrite = cw;`;
}

export function hookScriptPersistSrc({ dirEnvVar, eventsSubdir }) {
  return `  try {
    const adOverride = String(process.env.AGENT_DECK_HOME || "").trim();
    const scriptDir = path.dirname(fileURLToPath(import.meta.url));
    const siblingRoot = path.basename(scriptDir) === "hooks" ? path.resolve(scriptDir, "..") : "";
    const adHome = adOverride
      ? path.resolve(adOverride.replace(/^~(?=[\\\\/]|$)/, os.homedir()))
      : (siblingRoot || path.join(os.homedir(), ".agent-deck"));
    const dir = process.env.${dirEnvVar} || path.join(adHome, "${eventsSubdir}");
    fs.mkdirSync(dir, { recursive: true });
    const safeSid = sid.replace(/[^a-zA-Z0-9._-]/g, "_");
    const targetFile = path.join(dir, safeSid + ".jsonl");
    const line = JSON.stringify(rec) + "\\n";
    for (let attempt = 0; ; attempt++) {
      try {
        fs.appendFileSync(targetFile, line);
        break;
      } catch (e) {
        const code = e && e.code;
        if (attempt >= 4 || (code !== "EPERM" && code !== "EBUSY" && code !== "EACCES")) throw e;
        try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 15 * (attempt + 1)); } catch {}
      }
    }
  } catch {}`;
}

function ensureHookState(fc) {
  if (!fc.hook) fc.hook = { seenEvents: new Set(), openTools: new Map(), closedTools: new Set(), transcript: "" };
  return fc.hook;
}

export function packHookState(h) {
  if (!h) return undefined;
  return {
    se: [...h.seenEvents],
    ot: [...h.openTools],
    ct: [...h.closedTools],
    ...(h.transcript ? { tp: h.transcript } : {}),
  };
}

export function unpackHookState(o) {
  if (!o) return undefined;
  return {
    seenEvents: new Set(o.se || []),
    openTools: new Map(o.ot || []),
    closedTools: new Set(o.ct || []),
    transcript: o.tp || "",
  };
}

function applyHookTokens(agent, fc, sid, key, proj, model, ms, d, { includeGen = false } = {}) {
  const out = safeNonNegFinite(d.outTok);
  const fresh = safeNonNegFinite(d.inTok) + safeNonNegFinite(d.cacheWrite);
  const cached = safeNonNegFinite(d.cacheRead);
  if (!out && !fresh && !cached) return null;
  const msgId = includeGen ? `${agent}:${sid}:${d.gen || ms}` : `${agent}:${sid}:${ms}`;
  const prev = fc.msgs.get(msgId) || { out: 0, fresh: 0, cached: 0 };
  const m = { key, sid, proj, model: model || agent, out, fresh, cached, at: ms };
  fc.msgs.set(msgId, m);
  return { prev, m, isNew: !prev.out && !prev.fresh && !prev.cached };
}

export function ingestHookEvent(ctx, d, fc, touched, spec) {
  if (!d || typeof d !== "object") return;
  if (spec.validateEvent && !spec.validateEvent(d)) return;
  const ev = String(d.event || d.hook_event_name || "");
  const sid = spec.resolveSid(d);
  const ms = Number(d.at) || 0;
  if (!ev || !sid || !ms) return;

  const { usage, startRound, finishRound, stepText } = ctx;
  const hs = ensureHookState(fc);
  const dk = spec.dedupKey(d);
  if (hs.seenEvents.has(dk)) return;
  hs.seenEvents.add(dk);

  fc.sid = sid;
  if (d.parentSid && d.parentSid !== sid) {
    fc.parentSid = d.parentSid;
    if (spec.onParentSid) spec.onParentSid(usage, d.parentSid, sid);
    else usage.markSubagent?.(sid, d.parentSid);
  }
  if (d.isSubagent) fc.isSubagent = true;
  if (d.cwd && (!fc.cwd || fc.cwd === "~")) fc.cwd = d.cwd;
  else if (!fc.cwd && Array.isArray(d.roots) && d.roots[0]) fc.cwd = d.roots[0];
  fc.app = "desktop";
  if (d.model) fc.model = d.model;
  if (d.transcript) hs.transcript = d.transcript;
  if (d.title && fc.live) fc.live.title = d.title;

  if (ev === spec.startEvent) {
    const existing = usage.meta.get(sid);
    usage.noteMeta(fc, sid, {
      ...(d.title || existing?.title ? { title: d.title || existing?.title || "" } : {}),
      cwd: fc.cwd,
      app: "desktop",
      model: fc.model || existing?.model || "",
      lastAt: existing?.lastAt || ms,
      ...(spec.includeSubagentOnStart && fc.parentSid ? { parentSid: fc.parentSid } : {}),
      ...(spec.includeSubagentOnStart && fc.isSubagent ? { isSubagent: true } : {}),
    });
    return;
  }

  if (usage.stale(spec.agent, ms)) return;
  if (spec.ignoreEvents?.has(ev)) return;
  if (spec.endEvent && ev === spec.endEvent) {
    hs.openTools.clear();
    if (fc.live) {
      fc.live.step = "";
      if (fc.live.state === "run") fc.live.state = "wait";
    }
    const meta = usage.meta.get(sid);
    if (meta) {
      usage.noteMeta(fc, sid, {
        state: meta.state === "run" ? "wait" : meta.state,
        step: "",
      });
    }
    return;
  }

  const { key, day, s } = usage.touchSess(fc, touched, ms, sid, fc.cwd, "desktop");
  const v = usage.liveOf(fc, sid, ms);
  v.cwd = fc.cwd;
  v.app = "desktop";
  if (fc.model) v.model = fc.model;
  if (d.title && !v.title) v.title = d.title;

  let wroteTokenMeta = false;
  const noteTokens = (stepVal) => {
    const tokDelta = applyHookTokens(spec.agent, fc, sid, key, s.proj, v.model || fc.model, ms, d, {
      includeGen: spec.includeGenInMsgId,
    });
    if (!tokDelta) return false;
    const meta = usage.meta.get(sid) || {};
    usage.noteMeta(fc, sid, {
      title: v.title || meta.title || "",
      text: s.text || meta.text || "",
      cwd: v.cwd || meta.cwd || "",
      app: "desktop",
      model: tokDelta.m.model,
      lastAt: Math.max(ms, meta.lastAt || 0),
      out: (meta.out || 0) - tokDelta.prev.out + tokDelta.m.out,
      fresh: (meta.fresh || 0) - tokDelta.prev.fresh + tokDelta.m.fresh,
      cached: (meta.cached || 0) - tokDelta.prev.cached + tokDelta.m.cached,
      calls: (meta.calls || 0) + (tokDelta.isNew ? 1 : 0),
      ...(spec.includeSubagentOnStop && fc.parentSid ? { parentSid: fc.parentSid } : {}),
      ...(spec.includeSubagentOnStop && fc.isSubagent ? { isSubagent: true } : {}),
      state: v.state,
      step: stepVal,
      turns: v.turns,
      rounds: v.rounds,
      lastText: v.lastText || "",
      err: v.err || "",
    });
    return true;
  };

  if (ev === spec.promptEvent) {
    hs.openTools.clear();
    const rawPrompt = d.prompt || "";
    const btw = parseBtwPrompt(rawPrompt);
    const ask = btw.text;
    if (isPromptText(rawPrompt)) {
      day.prompts++;
      const roundId = spec.includeGenInRound && d.gen ? `gen:${d.gen}` : String(ms);
      startRound(fc, ms, rawPrompt, roundId, null, "", { isBtw: btw.isBtw, btwOrigin: btw.origin });
      v.turns = fc.rounds ? fc.rounds.list.length : 0;
      v.rounds = fc.rounds ? fc.rounds.list : [];
      const line = ask.replace(/\s+/g, " ").trim();
      if (s.text.length < 300) s.text += (s.text ? " / " : "") + line.slice(0, 300 - s.text.length);
    }
    v.state = "run";
    v.err = "";
    v.step = "";
  } else if (ev === spec.toolStartEvent) {
    fc.hasToolCalls = true;
    const callId = String(d.callId || `t:${ms}:${d.tool || ""}`);
    if (!hs.closedTools.has(callId)) {
      const step = stepText(d.tool, d.input);
      hs.openTools.set(callId, { name: d.tool || "", step, at: ms });
      v.step = step;
    }
    v.state = "run";
  } else if (spec.toolEndEvents.has(ev)) {
    const callId = String(d.callId || "");
    if (callId) {
      hs.openTools.delete(callId);
      hs.closedTools.add(callId);
    }
    const nextOpen = [...hs.openTools.values()].at(-1);
    v.step = nextOpen ? nextOpen.step : "";
    v.state = "run";
  } else if (ev === spec.stopEvent) {
    hs.openTools.clear();
    v.step = "";
    if (spec.stopTakesText && d.text && String(d.text).trim()) v.lastText = String(d.text);
    const status = String(d.status || d.stopReason || "").toLowerCase();
    if (/error|failed/.test(status)) {
      v.state = "error";
      v.err = String(d.error || status).slice(0, 120);
    } else {
      v.state = "wait";
      v.err = "";
    }
    finishRound(fc, ms, v.lastText, v.state === "wait");
    v.turns = fc.rounds ? fc.rounds.list.length : 0;
    v.rounds = fc.rounds ? fc.rounds.list : [];
    wroteTokenMeta = noteTokens("");
  } else if (spec.onOtherEvent) {
    wroteTokenMeta = Boolean(spec.onOtherEvent({ ev, d, ms, fc, hs, usage, v, s, key, finishRound, noteTokens }));
  }

  if (wroteTokenMeta) return;

  const meta = usage.meta.get(sid) || {};
  const parentSid = fc.parentSid || spec.resolveParentSid?.(usage, sid) || meta.parentSid || "";
  const isSubagent = Boolean(fc.isSubagent || meta.isSubagent);
  usage.noteMeta(fc, sid, {
    title: v.title || meta.title || "",
    text: s.text || meta.text || "",
    cwd: v.cwd || meta.cwd || "",
    app: "desktop",
    model: v.model || fc.model || meta.model || "",
    lastAt: Math.max(ms, meta.lastAt || 0),
    parentSid,
    ...(isSubagent ? { isSubagent: true } : {}),
    state: v.state,
    step: v.step,
    turns: v.turns || 0,
    rounds: v.rounds || [],
    lastText: v.lastText || "",
    err: v.err || "",
  });
}

export function buildHookConversation(eventsText, opts) {
  const events = [];
  for (const line of String(eventsText || "").replace(/^\uFEFF/, "").split(/\r?\n/)) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (opts.validateEvent && !opts.validateEvent(d)) continue;
    events.push(d);
  }
  events.sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0));

  const turns = [];
  const byGen = new Map();
  const seenDedup = new Set();

  const newTurn = (at, gen = "", prompt = "") => ({
    gen,
    at,
    prompt,
    text: "",
    texts: [],
    tools: [],
    toolById: new Map(),
    status: "",
    error: "",
    stopped: false,
    endAt: 0,
  });

  const getTurn = (d) => {
    if (opts.groupByGen) {
      const gen = String(d.gen || "");
      if (gen && byGen.has(gen)) return byGen.get(gen);
      let cur = turns[turns.length - 1];
      if (!cur || (gen && cur.gen && cur.gen !== gen)) {
        cur = newTurn(Number(d.at) || 0, gen);
        turns.push(cur);
        if (gen) byGen.set(gen, cur);
      }
      return cur;
    }
    let cur = turns[turns.length - 1];
    if (!cur || cur.stopped) {
      cur = newTurn(Number(d.at) || 0);
      turns.push(cur);
    }
    return cur;
  };

  for (const d of events) {
    const dk = opts.dedupKey(d);
    if (seenDedup.has(dk)) continue;
    seenDedup.add(dk);
    const ev = String(d.event || d.hook_event_name || "");
    const ms = Number(d.at) || 0;

    if (ev === opts.promptEvent) {
      const ask = cleanUserPrompt(d.prompt || "");
      if (opts.groupByGen) {
        const gen = String(d.gen || "");
        let turn = gen && byGen.get(gen);
        if (!turn) {
          turn = newTurn(ms, gen, ask);
          turns.push(turn);
          if (gen) byGen.set(gen, turn);
        } else if (ask) {
          turn.prompt = ask;
          if (!turn.at || ms < turn.at) turn.at = ms;
        }
      } else {
        turns.push(newTurn(ms, "", ask));
      }
      continue;
    }

    if (ev === opts.toolStartEvent || opts.toolEndEvents.has(ev)) {
      const turn = getTurn(d);
      const callId = String(d.callId || "");
      let tool = callId ? turn.toolById.get(callId) : null;
      if (!tool) {
        tool = {
          callId: callId || `t-${turn.tools.length + 1}`,
          name: String(d.tool || ""),
          status: "running",
          input: d.input,
          output: "",
          outputTruncated: false,
          outputLength: 0,
          error: "",
          failureType: "",
          durationMs: 0,
          at: ms,
          endAt: 0,
          missingResult: false,
        };
        turn.tools.push(tool);
        if (callId) turn.toolById.set(callId, tool);
      }
      if (d.tool && !tool.name) tool.name = String(d.tool);
      if (d.input !== undefined && tool.input === undefined) tool.input = d.input;
      if (ev === opts.toolStartEvent) {
        if (!tool.at || ms < tool.at) tool.at = ms;
      } else {
        opts.applyToolEnd(ev, d, tool, ms);
      }
    } else if (opts.responseEvent && ev === opts.responseEvent) {
      const turn = getTurn(d);
      const txt = String(d.text || "").trim();
      if (txt && !turn.texts.includes(txt)) turn.texts.push(txt);
      turn.text = turn.texts.join("\n\n");
      turn.endAt = Math.max(turn.endAt || 0, ms);
    } else if (ev === opts.stopEvent) {
      const turn = getTurn(d);
      turn.stopped = true;
      turn.status = String(d.status || d.stopReason || "");
      turn.error = String(d.error || "");
      if (opts.stopTakesText) {
        const txt = String(d.text || "").trim();
        if (txt && !turn.texts.includes(txt)) turn.texts.push(txt);
        turn.text = turn.texts.join("\n\n");
      }
      turn.endAt = Math.max(turn.endAt || 0, ms);
    }
  }

  if (opts.supplementTurns && turns.length) {
    opts.supplementTurns(turns);
  }

  const messages = [];
  for (const turn of turns) {
    for (const tool of turn.tools) {
      if (tool.status === "running" && (turn.stopped || turn.text)) {
        tool.status = "missing";
        tool.missingResult = true;
      }
    }
    if (turn.prompt) messages.push({ role: "user", text: turn.prompt, at: turn.at });
    const cleanTools = turn.tools.map(({ callId, name, status, input, output, outputTruncated, outputLength, error, failureType, durationMs, at, endAt, missingResult }) => ({
      callId, name, status, input, output, outputTruncated, outputLength, error, failureType, durationMs, at, endAt, missingResult,
    }));
    if (turn.text || cleanTools.length) {
      messages.push({
        role: "assistant",
        text: turn.text || "",
        at: turn.endAt || turn.at,
        ...(cleanTools.length ? { tools: cleanTools } : {}),
      });
    }
  }
  return messages;
}
