// ChatCut (io.chatcut.desktop) read-only local session & token usage tracker.
//
// Reads plaintext project chats (`project-locations.json`, `projects/*/project.chatcutproject/chats/*`)
// and ChatCut's isolated ACP provider transcripts (`acp-agents/provider-config/{codex,claude,antigravity}-acp`).
// Never reads credential/auth files and never estimates missing tokens or timestamps.

import fs from "fs";
import path from "path";
import os from "os";
import { expandHome, osLocalAppDataDir, osUserDataDir, toEpochMs } from "../platform.js";

const fsp = fs.promises;
const UUID_RE = /([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;
const PLACEHOLDER_TITLES = new Set(["未命名项目", "untitled project", "untitled"]);
const STREAMING_STATUSES = new Set(["running", "streaming", "in_progress", "pending"]);
const ERROR_STATUSES = new Set(["error", "failed"]);

function isPlaceholderTitle(title) {
  const s = String(title || "").trim().toLowerCase();
  return !s || PLACEHOLDER_TITLES.has(s);
}

function chatCutDataDirs(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  if (env?.CHATCUT_DATA_DIR) return [expandHome(env.CHATCUT_DATA_DIR, homeDir)];
  if (platform === "win32") {
    return [
      path.join(osUserDataDir({ homeDir, platform, env }), "ChatCut"),
      path.join(osLocalAppDataDir({ homeDir, platform, env }), "ChatCut"),
    ];
  }
  return [path.join(osUserDataDir({ homeDir, platform, env }), "ChatCut")];
}

export function chatCutDataDir(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const dirs = chatCutDataDirs(homeDir, platform, env);
  for (const d of dirs) {
    try { if (fs.existsSync(d)) return d; } catch { /* next */ }
  }
  return dirs[0] || "";
}

export function chatCutProjectsDir(homeDir = os.homedir(), platform = process.platform, env = process.env) {
  const base = chatCutDataDir(homeDir, platform, env);
  return base ? path.join(base, "projects") : "";
}

function readJsonSyncSafe(filePath) {
  try {
    return JSON.parse(fs.readFileSync(filePath, "utf8"));
  } catch {
    return null;
  }
}

function statSafe(filePath) {
  try {
    const st = fs.statSync(filePath);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

function walkFilesSync(dir, predicate, maxDepth = 5, depth = 0, out = []) {
  if (depth > maxDepth) return out;
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const ent of entries) {
    if (ent.name.startsWith(".") && ent.name !== ".system_generated") continue;
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) walkFilesSync(full, predicate, maxDepth, depth + 1, out);
    else if (ent.isFile() && predicate(full, ent.name)) out.push(full);
  }
  return out;
}

function indexIsolatedAcpTranscripts(dataDir) {
  const bySid = new Map();
  const root = path.join(dataDir, "acp-agents", "provider-config");
  const add = (sid, kind, filePath) => {
    if (!sid) return;
    const st = statSafe(filePath);
    if (!st) return;
    const key = sid.toLowerCase();
    let list = bySid.get(key);
    if (!list) bySid.set(key, list = []);
    if (!list.some((x) => x.path === filePath)) {
      list.push({ kind, sid: key, path: filePath, size: st.size, mtimeMs: st.mtimeMs });
    }
  };

  for (const fp of walkFilesSync(path.join(root, "codex-acp", "codex-home", "sessions"), (_p, n) => n.endsWith(".jsonl"), 5)) {
    const m = UUID_RE.exec(path.basename(fp));
    if (m) add(m[1], "codex", fp);
  }
  for (const fp of walkFilesSync(path.join(root, "claude-acp", "projects"), (_p, n) => n.endsWith(".jsonl") && !n.startsWith("agent-"), 3)) {
    const m = UUID_RE.exec(path.basename(fp, ".jsonl"));
    if (m) add(m[1], "claude", fp);
  }
  for (const fp of walkFilesSync(path.join(root, "antigravity-acp"), (p, n) => n === "transcript.jsonl" && p.includes(`${path.sep}.system_generated${path.sep}logs${path.sep}`), 7)) {
    const brainDir = path.dirname(path.dirname(path.dirname(fp)));
    const m = UUID_RE.exec(path.basename(brainDir));
    if (m) add(m[1], "antigravity", fp);
  }
  return bySid;
}

function loadLegacyProjectSessionMap(dataDir) {
  const byPid = new Map();
  const stateDir = path.join(dataDir, "acp-session-state");
  let files;
  try { files = fs.readdirSync(stateDir); } catch { return byPid; }
  for (const name of files) {
    if (!name.endsWith(".json")) continue;
    const data = readJsonSyncSafe(path.join(stateDir, name));
    const sid = typeof data?.sessionId === "string" ? data.sessionId.trim() : "";
    const ws = typeof data?.workspace === "string" ? data.workspace : "";
    const m = UUID_RE.exec(ws);
    if (!sid || !m) continue;
    const pid = m[1].toLowerCase();
    let list = byPid.get(pid);
    if (!list) byPid.set(pid, list = []);
    if (!list.includes(sid)) list.push(sid);
  }
  return byPid;
}

function discoverProjectRoots(dataDir) {
  const projects = [];
  const seen = new Set();
  const add = (projectId, projectDir, name = "") => {
    const normDir = path.resolve(projectDir);
    if (seen.has(normDir)) return;
    seen.add(normDir);
    projects.push({ projectId: String(projectId || ""), projectDir: normDir, name: String(name || "") });
  };

  const loc = readJsonSyncSafe(path.join(dataDir, "project-locations.json"));
  if (loc?.projects && typeof loc.projects === "object") {
    for (const [pid, info] of Object.entries(loc.projects)) {
      if (info?.path) add(pid, info.path, info.name || "");
    }
  }

  const projectsRoot = path.join(dataDir, "projects");
  try {
    for (const ent of fs.readdirSync(projectsRoot, { withFileTypes: true })) {
      if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
      const bundle = path.join(projectsRoot, ent.name, "project.chatcutproject");
      if (!fs.existsSync(bundle)) continue;
      const pj = readJsonSyncSafe(path.join(bundle, "project.json"));
      add(pj?.projectId || ent.name, bundle, pj?.name || "");
    }
  } catch { /* projects dir missing */ }

  return projects;
}

export function discoverChatCutSessions(opts = {}) {
  const dataDir = opts.dataDir || chatCutDataDir(opts.homeDir, opts.platform, opts.env);
  if (!dataDir || !fs.existsSync(dataDir)) return { dataDir: dataDir || "", sessions: [] };

  const transcriptsBySid = indexIsolatedAcpTranscripts(dataDir);
  const legacyByPid = loadLegacyProjectSessionMap(dataDir);
  const projects = discoverProjectRoots(dataDir);
  const sessions = [];

  for (const proj of projects) {
    const chatsDir = path.join(proj.projectDir, "chats");
    let chatEnts;
    try { chatEnts = fs.readdirSync(chatsDir, { withFileTypes: true }); } catch { continue; }

    const nonEmptyChats = [];
    for (const ent of chatEnts) {
      if (!ent.isDirectory() || ent.name.startsWith(".")) continue;
      const chatDir = path.join(chatsDir, ent.name);
      let entries;
      try { entries = fs.readdirSync(chatDir); } catch { continue; }
      const msgFiles = entries.filter((f) => /^\d+\.json$/.test(f)).sort();
      if (!msgFiles.length) continue;
      nonEmptyChats.push({ id: ent.name, chatDir, msgFiles });
    }

    for (const chat of nonEmptyChats) {
      const acpSessionIds = [];
      const acpFiles = [];
      const acpDir = path.join(chat.chatDir, "session", "acp");
      try {
        for (const f of fs.readdirSync(acpDir).sort()) {
          if (!f.endsWith(".json")) continue;
          const full = path.join(acpDir, f);
          acpFiles.push(full);
          const data = readJsonSyncSafe(full);
          if (typeof data?.sessionId === "string" && data.sessionId.trim()) {
            acpSessionIds.push(data.sessionId.trim());
          }
        }
      } catch { /* no acp dir */ }

      if (!acpSessionIds.length && nonEmptyChats.length === 1 && proj.projectId) {
        const legacy = legacyByPid.get(proj.projectId.toLowerCase()) || [];
        for (const sid of legacy) acpSessionIds.push(sid);
      }

      const acpTranscripts = [];
      const seenPaths = new Set();
      for (const sid of acpSessionIds) {
        for (const tr of transcriptsBySid.get(sid.toLowerCase()) || []) {
          if (!seenPaths.has(tr.path)) {
            seenPaths.add(tr.path);
            acpTranscripts.push(tr);
          }
        }
      }

      let pendingCount = 0;
      try {
        pendingCount = fs.readdirSync(path.join(chat.chatDir, "pending-replies")).filter((f) => !f.startsWith(".")).length;
      } catch { /* no pending dir */ }

      let totalSize = pendingCount;
      let maxMtimeMs = 0;
      const fold = (fp) => {
        const st = statSafe(fp);
        if (!st) return;
        totalSize += st.size;
        if (st.mtimeMs > maxMtimeMs) maxMtimeMs = st.mtimeMs;
      };
      fold(path.join(chat.chatDir, "conversation.json"));
      fold(path.join(chat.chatDir, "settings.json"));
      for (const mf of chat.msgFiles) fold(path.join(chat.chatDir, mf));
      for (const af of acpFiles) fold(af);
      for (const tr of acpTranscripts) {
        totalSize += tr.size;
        if (tr.mtimeMs > maxMtimeMs) maxMtimeMs = tr.mtimeMs;
      }

      sessions.push({
        id: chat.id,
        projectId: proj.projectId,
        projectName: proj.name,
        projectDir: proj.projectDir,
        chatDir: chat.chatDir,
        filePath: chat.chatDir,
        msgFiles: chat.msgFiles,
        pendingCount,
        acpSessionIds,
        acpTranscripts,
        size: totalSize,
        mtimeMs: maxMtimeMs,
      });
    }
  }

  return { dataDir, sessions };
}

export async function discoverChatCutSessionsAsync(opts = {}) {
  return discoverChatCutSessions(opts);
}

function promptTextFromV2(prompt) {
  const text = typeof prompt?.text === "string" ? prompt.text.trim() : "";
  if (text) return text;
  const atts = Array.isArray(prompt?.attachments) ? prompt.attachments : [];
  const names = atts.map((a) => String(a?.name || a?.metadata?.filename || "").trim()).filter(Boolean);
  return names.map((n) => `[${n}]`).join(" ");
}

function parseV2Turn(obj, entries, stateRef) {
  const reqId = String(obj.requestId || `t-${entries.length}`);
  const createdMs = toEpochMs(obj.createdAt) || toEpochMs(obj.workTiming?.startedAt);
  const pText = promptTextFromV2(obj.prompt);
  if (pText) {
    stateRef.lastRole = "user";
    stateRef.lastError = "";
    stateRef.lastStreaming = false;
    entries.push({ id: `${reqId}-u`, role: "user", at: createdMs, text: pText });
    stateRef.touch(createdMs);
  }
  const reply = obj.reply;
  if (!reply || typeof reply !== "object") return;
  const model = typeof reply.model === "string" && reply.model !== "<synthetic>" ? reply.model.trim() : "";
  if (model) stateRef.model = model;
  let completedMs = toEpochMs(obj.workTiming?.completedAt);
  if (!completedMs && createdMs && Number(reply.duration) > 0) {
    completedMs = createdMs + Math.round(Number(reply.duration) / 1000);
  }
  if (!completedMs) completedMs = createdMs;
  stateRef.touch(completedMs);

  const texts = [];
  for (const b of Array.isArray(reply.blocks) ? reply.blocks : []) {
    if (!b || typeof b !== "object") continue;
    if (b.type === "text" && typeof b.text === "string" && b.text.trim()) texts.push(b.text.trim());
    else if (b.type === "tool") {
      const tName = String(b.name || b.toolName || "").trim();
      if (tName) stateRef.lastStep = tName;
    }
  }
  const status = String(reply.status || "").toLowerCase();
  const streaming = STREAMING_STATUSES.has(status);
  const isErr = ERROR_STATUSES.has(status);
  const replyText = texts.join("\n\n").trim();
  if (isErr && !replyText) stateRef.lastError = status;
  else if (replyText || stateRef.lastStep) {
    stateRef.lastRole = "assistant";
    stateRef.lastError = "";
    stateRef.lastStreaming = streaming;
    entries.push({
      id: `${reqId}-a`,
      role: "assistant",
      at: completedMs,
      text: replyText || `[${stateRef.lastStep}]`,
      streaming,
    });
  }
}

function parseV1Block(block, entries, stateRef) {
  if (!block || typeof block !== "object") return;
  const at = toEpochMs(block.createdAt);
  stateRef.touch(at);
  const reqId = String(block.requestId || block.id || "");
  if (block.role === "user" && typeof block.text === "string" && block.text.trim()) {
    stateRef.lastRole = "user";
    stateRef.lastError = "";
    stateRef.lastStreaming = false;
    entries.push({ id: String(block.id || `u-${entries.length}`), role: "user", at, text: block.text.trim() });
    return;
  }
  if (block.role !== "assistant") return;
  if (block.metadata?.kind === "error") {
    const msg = String(block.metadata.userMessage || block.text || "").trim().slice(0, 200);
    if (msg) stateRef.lastError = msg;
    return;
  }
  if (block.blockType === "tool_call") {
    const tName = String(block.toolName || "").trim();
    if (tName) stateRef.lastStep = tName;
    return;
  }
  if (block.blockType === "text" && typeof block.text === "string" && block.text.trim()) {
    const text = block.text.trim();
    stateRef.lastRole = "assistant";
    stateRef.lastError = "";
    stateRef.lastStreaming = false;
    const prev = entries[entries.length - 1];
    if (prev && prev.role === "assistant" && reqId && prev._reqId === reqId) {
      prev.text = `${prev.text}\n\n${text}`;
      if (at) prev.at = at;
    } else {
      entries.push({ id: String(block.id || `a-${entries.length}`), role: "assistant", at, text, _reqId: reqId });
    }
  }
}

function readCodexTranscriptUsages(tr, out) {
  let raw = "";
  try { raw = fs.readFileSync(tr.path, "utf8"); } catch { return ""; }
  let curModel = "";
  let prev = { out: 0, fresh: 0, cached: 0 };
  let idx = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.type === "turn_context" && d.payload?.model) {
      curModel = String(d.payload.model).trim();
      continue;
    }
    const tot = d.type === "event_msg" && d.payload?.type === "token_count" && d.payload.info?.total_token_usage;
    if (!tot) continue;
    const cur = {
      out: Number(tot.output_tokens) || 0,
      fresh: Math.max(0, (Number(tot.input_tokens) || 0) - (Number(tot.cached_input_tokens) || 0)),
      cached: Number(tot.cached_input_tokens) || 0,
    };
    const dOut = Math.max(0, cur.out - prev.out);
    const dFresh = Math.max(0, cur.fresh - prev.fresh);
    const dCached = Math.max(0, cur.cached - prev.cached);
    prev = cur;
    if (!dOut && !dFresh && !dCached) continue;
    out.push({
      id: `codex:${tr.sid}:${idx++}`,
      at: toEpochMs(d.timestamp),
      model: curModel,
      out: dOut,
      fresh: dFresh,
      cached: dCached,
    });
  }
  return curModel;
}

function readClaudeTranscriptUsages(tr, out) {
  let raw = "";
  try { raw = fs.readFileSync(tr.path, "utf8"); } catch { return ""; }
  const dedup = new Map();
  let lastModel = "";
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    if (d.type !== "assistant" || d.isSidechain || !d.message?.usage || !d.message?.id) continue;
    const u = d.message.usage;
    const m = String(d.message.model || "").trim();
    const msgModel = m && m !== "unknown" && m !== "<synthetic>" ? m : "";
    if (msgModel) lastModel = msgModel;
    const dOut = Number(u.output_tokens) || 0;
    const dFresh = (Number(u.input_tokens) || 0) + (Number(u.cache_creation_input_tokens) || 0);
    const dCached = Number(u.cache_read_input_tokens) || 0;
    if (!dOut && !dFresh && !dCached) continue;
    const key = `claude:${tr.sid}:${d.message.id}:${d.requestId || ""}`;
    dedup.set(key, {
      id: key,
      at: toEpochMs(d.timestamp),
      model: msgModel,
      out: dOut,
      fresh: dFresh,
      cached: dCached,
    });
  }
  for (const item of dedup.values()) out.push(item);
  return lastModel;
}

function readAntigravityTranscriptUsages(tr, out) {
  let raw = "";
  try { raw = fs.readFileSync(tr.path, "utf8"); } catch { return ""; }
  let lastModel = "";
  let idx = 0;
  for (const line of raw.split(/\r?\n/)) {
    if (!line.trim()) continue;
    let d;
    try { d = JSON.parse(line); } catch { continue; }
    const model = typeof d.model === "string" ? d.model.trim() : "";
    if (model) lastModel = model;
    const dOut = Number(d.output_tokens) || 0;
    const dFresh = Number(d.input_tokens) || 0;
    const dCached = Number(d.cache_read_tokens) || 0;
    if (!dOut && !dFresh && !dCached) continue;
    out.push({
      id: `agy:${tr.sid}:${d.step_index ?? idx++}`,
      at: toEpochMs(d.created_at),
      model,
      out: dOut,
      fresh: dFresh,
      cached: dCached,
    });
  }
  return lastModel;
}

function readAcpUsages(transcripts = []) {
  const usages = [];
  let model = "";
  for (const tr of transcripts) {
    let m = "";
    if (tr.kind === "codex") m = readCodexTranscriptUsages(tr, usages);
    else if (tr.kind === "claude") m = readClaudeTranscriptUsages(tr, usages);
    else if (tr.kind === "antigravity") m = readAntigravityTranscriptUsages(tr, usages);
    if (m) model = m;
  }
  return { usages, model };
}

export function parseChatCutRaw(rawInput) {
  if (typeof rawInput !== "string" || !rawInput.trim()) return { entries: [], usages: [] };
  let obj;
  try { obj = JSON.parse(rawInput); } catch { return { entries: [], usages: [] }; }
  if (!obj || typeof obj !== "object") return { entries: [], usages: [] };
  const entries = [];
  const stateRef = { model: "", lastStep: "", lastRole: "", lastError: "", lastStreaming: false, touch: () => {} };
  if (obj.block) parseV1Block(obj.block, entries, stateRef);
  else if (obj.prompt || obj.reply) parseV2Turn(obj, entries, stateRef);
  return {
    entries: entries.map(({ _reqId, ...rest }) => rest),
    usages: [],
  };
}

export function parseChatCutChat(sess) {
  if (!sess?.chatDir) return null;
  const conv = readJsonSyncSafe(path.join(sess.chatDir, "conversation.json"));
  const entries = [];
  let startedAt = 0;
  let lastAt = 0;
  const stateRef = {
    model: "",
    lastStep: "",
    lastRole: "",
    lastError: "",
    lastStreaming: false,
    touch(at) {
      if (!at) return;
      if (!startedAt || at < startedAt) startedAt = at;
      if (at > lastAt) lastAt = at;
    },
  };

  for (const name of sess.msgFiles || []) {
    const obj = readJsonSyncSafe(path.join(sess.chatDir, name));
    if (!obj || typeof obj !== "object") continue;
    if (obj.block) parseV1Block(obj.block, entries, stateRef);
    else if (obj.prompt || obj.reply) parseV2Turn(obj, entries, stateRef);
  }

  const { usages, model: acpModel } = readAcpUsages(sess.acpTranscripts || []);
  for (const u of usages) stateRef.touch(u.at);
  if (!stateRef.model && acpModel) stateRef.model = acpModel;
  if (!startedAt && entries.length && sess.mtimeMs) startedAt = sess.mtimeMs;
  if (!lastAt && entries.length && sess.mtimeMs) lastAt = sess.mtimeMs;

  const convTitle = String(conv?.title || "").replace(/\s+/g, " ").trim();
  const projName = String(sess.projectName || "").replace(/\s+/g, " ").trim();
  const rawClientTitle = (!isPlaceholderTitle(convTitle) ? convTitle : "")
    || (!isPlaceholderTitle(projName) ? projName : "");
  const firstUser = entries.find((e) => e.role === "user" && e.text);
  const title = rawClientTitle || (firstUser ? firstUser.text.replace(/\s+/g, " ").trim().slice(0, 48) : "ChatCut");

  let state = "wait";
  if ((sess.pendingCount || 0) > 0 || stateRef.lastStreaming) state = "run";
  else if (stateRef.lastRole === "user" && lastAt && (Date.now() - lastAt) < 10 * 60 * 1000) state = "run";
  else if (stateRef.lastError && stateRef.lastRole !== "assistant") state = "error";

  return {
    id: String(conv?.chatId || sess.id || ""),
    title,
    hasClientTitle: Boolean(rawClientTitle),
    cwd: "",
    model: stateRef.model,
    startedAt,
    lastAt,
    state,
    err: state === "error" ? stateRef.lastError : "",
    lastStep: stateRef.lastStep,
    entries: entries.map(({ _reqId, ...rest }) => rest),
    usages,
  };
}

export async function parseChatCutChatAsync(sess) {
  if (!sess?.chatDir) return null;
  await fsp.access(sess.chatDir).catch(() => null);
  return parseChatCutChat(sess);
}

export function buildChatCutConversation(source) {
  const chatDir = String(source || "").split("#")[0];
  if (!chatDir) return [];
  let msgFiles;
  try {
    msgFiles = fs.readdirSync(chatDir).filter((f) => /^\d+\.json$/.test(f)).sort();
  } catch {
    return [];
  }
  const parsed = parseChatCutChat({ chatDir, msgFiles, acpTranscripts: [] });
  if (!parsed) return [];
  return parsed.entries
    .filter((e) => e.text && e.text.trim())
    .map(({ role, at, text }) => ({ role, at, text }));
}
