// Shared JSONL session ingestor primitives (rounds, side questions, usage recording, step labels).

import { cleanUserPrompt, isPromptText, normalizeMultiline, parseBtwPrompt } from "../core/prompt-text.js";
import { pathBase } from "../infra/platform.js";
import { t } from "../i18n.js";
import { safeNonNegFinite } from "./transcript-usage-core.js";

export function applyClientTitle(usage, fc, sid, title, { custom = false } = {}) {
  if (!title || !sid) return;
  if (usage.noteClientTitle) {
    usage.noteClientTitle(sid, title, { fc, ...(custom ? { custom: true } : {}) });
    return;
  }
  fc.titles.set(sid, title);
  usage.titles.set(sid, title);
  const m = usage.meta.get(sid);
  if (m) m.title = title;
}

/** @param {any} usage @param {any} fc @param {string} sid @param {{ id?: string, key?: string, proj?: string, msgModel?: string, out?: number, fresh?: number, cached?: number, ms?: number, s?: any, v?: any, app?: string, fallbackModel?: string, includeErr?: boolean }} [opts] */
export function recordMsgUsage(usage, fc, sid, {
  id = "",
  key = "",
  proj = "",
  msgModel = "",
  out = 0,
  fresh = 0,
  cached = 0,
  ms = 0,
  s,
  v,
  app = "",
  fallbackModel = "",
  includeErr = false,
} = {}) {
  const meta = usage.meta.get(sid) || {};
  const resolvedModel = id ? (msgModel || v.model || "") : (v.model || meta.model || fallbackModel);
  const fields = {
    title: v.title,
    text: s.text,
    cwd: v.cwd,
    app,
    model: resolvedModel,
    lastAt: Math.max(ms, meta.lastAt || 0),
    state: v.state,
    step: v.step,
    ...(includeErr ? { err: v.err } : {}),
    todo: v.todo,
    turns: v.turns,
    rounds: v.rounds,
    lastText: v.lastText,
  };
  if (id) {
    const sOut = safeNonNegFinite(out);
    const sFresh = safeNonNegFinite(fresh);
    const sCached = safeNonNegFinite(cached);
    const prev = fc.msgs.get(id) || { out: 0, fresh: 0, cached: 0 };
    const prevOut = safeNonNegFinite(prev.out);
    const prevFresh = safeNonNegFinite(prev.fresh);
    const prevCached = safeNonNegFinite(prev.cached);
    const m = { key, sid, proj, model: msgModel || "", out: sOut, fresh: sFresh, cached: sCached, at: ms };
    fc.msgs.set(id, m);
    usage.noteMeta(fc, sid, {
      ...fields,
      out: safeNonNegFinite(Math.max(0, safeNonNegFinite(meta.out) - prevOut + sOut)),
      fresh: safeNonNegFinite(Math.max(0, safeNonNegFinite(meta.fresh) - prevFresh + sFresh)),
      cached: safeNonNegFinite(Math.max(0, safeNonNegFinite(meta.cached) - prevCached + sCached)),
      calls: (meta.calls || 0) + (prevOut || prevFresh || prevCached ? 0 : 1),
    });
  } else {
    usage.noteMeta(fc, sid, fields);
  }
}

export function unquoteArgs(args) {
  if (!args || typeof args !== "object") return {};
  const out = {};
  for (const [k, v] of Object.entries(args)) {
    if (typeof v === "string" && ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("{") && v.endsWith("}")) || (v.startsWith("[") && v.endsWith("]")))) {
      try { out[k] = JSON.parse(v); continue; } catch { /* keep raw */ }
    }
    out[k] = v;
  }
  return out;
}

export function stepText(name, input) {
  const i = input || {};
  const n = String(name || "");
  const base = (x) => pathBase(x);
  const cut = (x) => { x = String(x || "").replace(/\s+/g, " ").trim(); return x.length > 34 ? x.slice(0, 33) + "…" : x; };
  if (/^(bash|shell|local_shell_call|exec_command|shell_command|run_command)$/i.test(n)) return cut(i.description || i.toolSummary || (Array.isArray(i.command) ? i.command[i.command.length - 1] : i.command || i.cmd || i.CommandLine) || t("跑命令"));
  if (/^(edit|multiedit|notebookedit|apply_patch|str_replace_editor|edit_file|replace_file_content|multi_replace_file_content)$/i.test(n)) return cut(t("改 {file}", { file: base(i.file_path || i.notebook_path || i.path || i.Path || i.TargetFile) || t("文件") }));
  if (/^(write|create_file|write_file|write_to_file)$/i.test(n)) return cut(t("写 {file}", { file: base(i.file_path || i.path || i.Path || i.TargetFile) }));
  if (/^(read|view|read_file|view_file)$/i.test(n)) return cut(t("读 {file}", { file: base(i.file_path || i.path || i.Path || i.AbsolutePath) }));
  if (/^(grep|glob|search|grep_search|find_by_name)$/i.test(n)) return cut(t("找 {pattern}", { pattern: i.pattern || i.query || i.Query || i.Pattern || "" }));
  if (/^(agent|task|subagent|invoke_subagent)$/i.test(n)) return cut(t("派出去：{what}", { what: i.description || i.Role || i.Prompt || "" }));
  if (/^(websearch|web_search|search_web)$/i.test(n)) return cut(t("搜 {query}", { query: i.query || "" }));
  if (/^(webfetch|web_fetch)$/i.test(n)) return t("读网页");
  if (n === "Skill") return cut(t("用技能 {skill}", { skill: i.skill || "" }));
  if (n === "TaskCreate") return cut(t("建待办：{subject}", { subject: i.subject || i.title || "" }));
  if (n === "TaskUpdate") return cut(`${i.status === "completed" ? t("完成待办 #{id}", { id: i.taskId || i.id || "" }) : i.status === "in_progress" ? t("进行待办 #{id}", { id: i.taskId || i.id || "" }) : t("更新待办 #{id}", { id: i.taskId || i.id || "" })}`);
  if (/^todo/i.test(n)) return t("整理待办");
  return cut(n.startsWith("mcp__") ? n.split("__").pop() : n);
}

export function todoOf(pairs) {
  if (!pairs || !pairs.length) return null;
  const cur = (pairs.find(([st]) => st === "in_progress") || pairs.find(([st]) => st === "pending") || [])[1] || "";
  const done = pairs.filter(([st]) => st === "completed" || st === "done").length;
  const items = pairs.map(([st, text], idx) => ({ id: String(idx + 1), text: String(text || "").replace(/\s+/g, " ").trim(), status: st || "pending" }));
  return { done, total: pairs.length, cur: done >= pairs.length ? "" : String(cur).replace(/\s+/g, " ").slice(0, 36), items };
}

function buildTaskTodo(tk) {
  if (!tk || !tk.map.size) return null;
  const list = [...tk.map.values()].filter((t) => t.status !== "deleted");
  if (!list.length) return null;
  const done = list.filter((t) => t.status === "completed" || t.status === "done").length;
  const active = list.find((t) => t.status === "in_progress");
  const next = list.find((t) => t.status === "pending");
  const rawCur = active ? (active.activeForm || active.subject) : (done < list.length && next ? (next.subject || next.activeForm) : "");
  const items = list.map((t) => ({ id: t.id, text: t.subject || t.activeForm || `#${t.id}`, activeForm: t.activeForm || "", status: t.status }));
  return { done, total: list.length, cur: String(rawCur || "").replace(/\s+/g, " ").slice(0, 36), items };
}

export function applyTaskTool(fc, name, input, callId = "") {
  const inp = input || {};
  if (!fc.tasks) fc.tasks = { seq: 0, seen: new Set(), map: new Map() };
  const tk = fc.tasks;
  if (name === "TaskCreate") {
    if (callId && tk.seen.has(callId)) return buildTaskTodo(tk);
    if (callId) tk.seen.add(callId);
    tk.seq += 1;
    const id = String(inp.taskId || inp.id || tk.seq);
    const subject = String(inp.subject || inp.title || inp.description || `#${id}`).replace(/\s+/g, " ").trim();
    const activeForm = String(inp.activeForm || "").replace(/\s+/g, " ").trim();
    tk.map.set(id, { id, subject, activeForm, status: inp.status || "pending" });
  } else if (name === "TaskUpdate") {
    const id = String(inp.taskId || inp.id || "");
    if (!id) return buildTaskTodo(tk);
    const cur = tk.map.get(id) || { id, subject: `#${id}`, activeForm: "", status: "pending" };
    if (inp.status) cur.status = String(inp.status);
    if (inp.subject || inp.title) cur.subject = String(inp.subject || inp.title).replace(/\s+/g, " ").trim();
    if (inp.activeForm) cur.activeForm = String(inp.activeForm).replace(/\s+/g, " ").trim();
    tk.map.set(id, cur);
  }
  return buildTaskTodo(tk);
}

function roundsBucketFor(fc, sid = "") {
  const cleanSid = String(sid || "").trim();
  if (!cleanSid || (!fc.roundsBySid && (!fc.roundsSid || fc.roundsSid === cleanSid))) {
    if (cleanSid && !fc.roundsSid) fc.roundsSid = cleanSid;
    return (fc.rounds ||= { seen: new Set(), list: [] });
  }
  if (!fc.roundsBySid) {
    fc.roundsBySid = new Map();
    if (fc.roundsSid && fc.rounds) fc.roundsBySid.set(fc.roundsSid, fc.rounds);
  }
  let bucket = fc.roundsBySid.get(cleanSid);
  if (!bucket) fc.roundsBySid.set(cleanSid, bucket = { seen: new Set(), list: [] });
  return bucket;
}

export function roundsListFor(fc, sid = "") {
  const cleanSid = String(sid || "").trim();
  if (fc?.roundsBySid) return cleanSid ? (fc.roundsBySid.get(cleanSid)?.list || []) : [];
  if (!fc?.rounds) return [];
  if (cleanSid && fc.roundsSid && fc.roundsSid !== cleanSid) return [];
  return fc.rounds.list || [];
}

export function startRound(fc, ms, rawAsk, key = "", live = null, sid = live?.sid || "", opts = {}) {
  const bucket = roundsBucketFor(fc, sid);
  if (key && bucket.seen.has(key)) return bucket.list.length;
  if (key) bucket.seen.add(key);
  const btw = parseBtwPrompt(rawAsk);
  const isBtw = Boolean(opts.isBtw || btw.isBtw);
  const btwOrigin = String(opts.btwOrigin || btw.origin || "");
  const ask = normalizeMultiline(btw.isBtw ? btw.text : cleanUserPrompt(rawAsk)).slice(0, 1000);
  if (!ask) return bucket.list.length;
  const last = bucket.list[bucket.list.length - 1];
  if (last && last.ask === ask && Math.abs(ms - last.at) < 2000) return bucket.list.length;
  bucket.list.push({
    n: bucket.list.length + 1,
    at: ms,
    doneAt: 0,
    ask,
    said: "",
    ...(isBtw ? { isBtw: true } : {}),
    ...(btwOrigin ? { btwOrigin } : {}),
  });
  // 新的一轮从空白开始：上一轮最后那句话不能漏进这一轮的结论里。
  if (live) live.lastText = "";
  return bucket.list.length;
}

export function recordSideBtw(fc, ms, rawText, key = "", btwOrigin = "slash-btw", extra = {}) {
  const btw = parseBtwPrompt(rawText);
  if (!btw.isBtw) return;
  const ask = normalizeMultiline(btw.text).slice(0, 1000);
  if (!ask) return;
  const list = (fc.sideBtw ||= []);
  if (key && list.some((x) => x.key === key)) return;
  const last = list[list.length - 1];
  if (last && last.ask === ask && Math.abs(ms - last.at) < 2000) return;
  /** @type {Record<string, any>} */
  const item = { at: ms, ask, said: "", isBtw: true, btwOrigin: btw.origin || btwOrigin, ...(key ? { key } : {}) };
  if (extra?.sid) item.sid = String(extra.sid);
  if (extra?.parentSid) item.parentSid = String(extra.parentSid);
  list.push(item);
  if (list.length > 50) list.splice(0, list.length - 50);
}

export function finishSideBtw(fc, ms, rawReply, parentUuid = "", replyKey = "", sid = "") {
  const said = normalizeMultiline(rawReply).slice(0, 1200);
  const list = fc?.sideBtw;
  if (!said || !Array.isArray(list) || !list.length) return false;
  let target = null;
  if (parentUuid) {
    for (let i = list.length - 1; i >= 0; i--) {
      if (list[i].key === parentUuid || list[i].replyKey === parentUuid) { target = list[i]; break; }
    }
  }
  if (!target) {
    for (let i = list.length - 1; i >= 0; i--) {
      const x = list[i];
      if ((!sid || !x.sid || x.sid === sid) && !x.said && ms >= x.at - 1000 && ms - x.at <= 5 * 60 * 1000) {
        target = x;
        break;
      }
    }
  }
  if (!target) return false;
  target.said = said;
  if (replyKey) target.replyKey = replyKey;
  return true;
}

export function syncSideQuestionState(fc, sid, usage) {
  if (!sid || !usage || fc.sub) return;
  const isMulti = Boolean(fc.lives?.size || (fc.sid && fc.sid !== sid));
  if (isMulti) return;
  const rounds = roundsListFor(fc, sid);
  const isAgyForkSide = fc.agent === "antigravity"
    && typeof fc.firstStepIndex === "number"
    && fc.firstStepIndex > 0
    && !fc.hasToolCalls
    && !fc.isSubagent
    && rounds.length > 0
    && rounds.length <= 3;
  const isPureBtw = rounds.length > 0
    && rounds.every((r) => r.isBtw)
    && !fc.hasToolCalls;
  const next = Boolean(isAgyForkSide || isPureBtw);
  fc.isSideQuestion = next;
  usage.markSideQuestion?.(sid, next);
  const m = usage.meta?.get?.(sid);
  if (m) m.isSideQuestion = next;
}

export function finishRound(fc, ms, said, isWait = false, sid = "") {
  const bucket = roundsBucketFor(fc, sid);
  if (!bucket.list.length) {
    if (!said || !String(said).trim()) return;
    bucket.list.push({ n: 1, at: ms, doneAt: isWait ? ms : 0, ask: "", said: String(said).trim() });
    return;
  }
  const cur = bucket.list[bucket.list.length - 1];
  if (said && String(said).trim()) cur.said = String(said).trim();
  if (isWait && ms >= cur.at) cur.doneAt = ms;
}

export { isPromptText };
