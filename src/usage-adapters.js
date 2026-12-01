// Agent Deck — non-JSONL session source adapters (SQLite, desktop caches, LevelDB, CLI stores).

import fs from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";
import { dayKey, dayKeyToday } from "./constants.js";
import { osUserDataDir } from "./platform.js";
import { querySqliteRows } from "./sqlite.js";
import { desktopSessions, desktopMessages, t3CodeDelegatedSids, cindyDelegatedSids, orcaDelegatedSids } from "./desktop-sessions.js";
import { teleAgentDatabases } from "./adapters/teleagent.js";
import { cindyDatabases } from "./adapters/cindy-sessions.js";
import { orcaDatabases } from "./adapters/orca-sessions.js";
import { startRound, finishRound } from "./agent-ingestors.js";
import { readCursorDbMeta } from "./adapters/cursor-sessions.js";
import { discoverGrokBotStorage, parseGrokBotTranscript } from "./adapters/grok-bot-sessions.js";
import { discoverMuseConversations, parseMuseConversation } from "./adapters/muse-sessions.js";
import { discoverKimiCodeSessions, parseKimiCodeSession } from "./adapters/kimicode-sessions.js";
import { discoverDoubaoWorkConversations } from "./adapters/doubaowork-sessions.js";
import { discoverGeminiCliSessions, parseGeminiCliSession } from "./adapters/gemini-cli-sessions.js";
import {
  codexStateFiles,
  isPlaceholderClientTitle,
  norm,
  normCodexTitle,
  parseCodexTimestampMs,
  pickCodexThreadTitle,
  qoderDesktopDbPaths,
} from "./session-paths.js";

const fsp = fs.promises;
const home = () => os.homedir();

export const qwenWorkHome = () => (process.env.QWENWORK_HOME ? norm(process.env.QWENWORK_HOME) : path.join(home(), ".qwenworkcn"));

export const minimaxHome = () => {
  if (process.env.MINIMAX_DATA_DIR) return norm(process.env.MINIMAX_DATA_DIR);
  if (process.env.MAVIS_DATA_DIR) return norm(process.env.MAVIS_DATA_DIR);
  const def = path.join(home(), ".minimax");
  if (fs.existsSync(def)) return def;
  const legacy = path.join(home(), ".mavis");
  return fs.existsSync(legacy) ? legacy : def;
};

export const t3CodeDataDir = () => {
  if (process.env.T3_DATA_DIR) return norm(process.env.T3_DATA_DIR);
  if (process.env.T3_STATE_DIR) return norm(process.env.T3_STATE_DIR);
  return path.join(home(), ".t3", "userdata");
};

function pruneAgentSessions(usage, agent, keep, touched) {
  for (const [fileKey, fc] of [...usage.files]) {
    if (fc.agent !== agent || keep.has(fc.sid)) continue;
    for (const day of fc.days?.keys() || []) touched.add(day);
    usage.files.delete(fileKey);
    usage.dirty = true;
  }
  for (const [sid, m] of [...usage.meta]) {
    if (m.agent === agent && !keep.has(sid)) {
      usage.meta.delete(sid);
      usage.dirty = true;
    }
  }
}

export function desktopDatabases() {
  const hHome = process.env.HERMES_HOME ? norm(process.env.HERMES_HOME) : path.join(home(), ".hermes");
  const t3Dir = t3CodeDataDir();
  const t3V2 = path.join(t3Dir, "statev2.sqlite");
  const t3V1 = path.join(t3Dir, "state.sqlite");
  const dbs = [
    [path.join(home(), ".local/share/opencode/opencode.db"), "opencode"],
    ...qoderDesktopDbPaths().map((db) => [db, "qoder"]),
    [path.join(hHome, "state.db"), "hermes"],
    [path.join(minimaxHome(), "v2/sqlite/runtime-state.sqlite"), "minimax"],
    [fs.existsSync(t3V2) ? t3V2 : t3V1, "t3code"],
  ];
  try {
    const profilesDir = path.join(hHome, "profiles");
    for (const e of fs.readdirSync(profilesDir, { withFileTypes: true })) {
      if (e.isDirectory()) dbs.push([path.join(profilesDir, e.name, "state.db"), "hermes"]);
    }
  } catch { /* no profiles dir */ }
  const qwenHarness = path.join(qwenWorkHome(), ".harness");
  try {
    for (const e of fs.readdirSync(qwenHarness, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const db = path.join(qwenHarness, e.name, "qwenwork", "qwenwork.db");
      if (fs.existsSync(db)) dbs.push([db, "qwenwork"]);
    }
  } catch { /* older version has no .harness directory */ }
  for (const db of teleAgentDatabases()) dbs.push([db, "teleagent"]);
  for (const db of cindyDatabases()) dbs.push([db, "cindy"]);
  for (const db of orcaDatabases()) dbs.push([db, "orca"]);
  return dbs;
}

export async function readDesktopDatabases(usage, { floor, onlyAgent, strictSince, touched }) {
  const delegatedMaps = new Map();
  const failedDelegators = new Set();
  for (const ownerAgent of ["t3code", "cindy", "orca"]) {
    if ((!onlyAgent || onlyAgent === ownerAgent) && usage.enabled(ownerAgent)) {
      delegatedMaps.set(ownerAgent, new Map());
    }
  }
  for (const [db, agent] of usage.desktopDatabases()) {
    if (!usage.enabled(agent) || (onlyAgent && agent !== onlyAgent) || !fs.existsSync(db)) continue;
    if (agent === "t3code" || agent === "cindy" || agent === "orca") {
      try {
        const delegated = agent === "t3code"
          ? await t3CodeDelegatedSids(db)
          : agent === "cindy"
            ? await cindyDelegatedSids(db)
            : await orcaDelegatedSids(db);
        const bucket = delegatedMaps.get(agent) || new Map();
        for (const [k, v] of delegated) bucket.set(k, v);
        delegatedMaps.set(agent, bucket);
      } catch (e) {
        failedDelegators.add(agent);
        usage.errors.push({ path: db, message: String(e.message || e) });
        usage.errors = usage.errors.slice(-20);
      }
    }
    try {
      const wantFull = usage.settings?.desktopFullHistory === true;
      const dbFloor = !strictSince && wantFull && usage.isPrimary(agent) ? 0 : floor;
      const trackedSids = new Set();
      for (const m of usage.meta.values()) if (m?.agent === agent && m.sid) trackedSids.add(m.sid);
      for (const fc of usage.files.values()) if (fc?.agent === agent && fc.sid) trackedSids.add(fc.sid);
      const sessions = await desktopSessions(db, agent, dbFloor, { trackedSids });
      const scope = usage.isPrimary(agent) ? -1 : Number(dayKeyToday(usage.cfg).replaceAll("-", ""));
      for (const row of sessions) {
        const key = `${db}#${row.sid}`;
        const nextArch = !!(row.archived || row.deletedAt);
        if (nextArch) usage.archived.add(row.sid); else usage.archived.delete(row.sid);
        const meta = usage.meta.get(row.sid);
        if (meta && !!meta.archived !== nextArch) {
          meta.archived = nextArch;
          usage.dirty = true;
        }
        if (row.deletedAt) continue;
        const previous = usage.files.get(key);
        const hasRealRowTitle = Boolean(row.title && !isPlaceholderClientTitle(row.title));
        if (hasRealRowTitle) usage.noteClientTitle(row.sid, row.title, { fc: previous || null });
        if (previous?.size === row.revision && previous.offset === scope) continue;
        const messages = await desktopMessages(db, agent, row.sid);
        const rowApp = row.app || "desktop";
        const fc = { path: key, agent, sid: row.sid, id: row.sid, cwd: row.cwd || "", app: rowApp, model: row.model || "", size: row.revision, offset: scope, mtime: row.updatedAt, days: new Map(), msgs: new Map(), titles: new Map(), live: null };
        for (const day of previous?.days.keys() || []) touched.add(day);
        let out = 0, fresh = 0, cached = 0, calls = 0, firstText = "";
        for (const m of messages) {
          if (!m.at || (usage.stale(agent, m.at) && !previous?.days.has(dayKey(m.at, usage.cfg)))) continue;
          const { key: dayId, day, s } = usage.touchSess(fc, touched, m.at, row.sid, fc.cwd, fc.app);
          const v = usage.liveOf(fc, row.sid, m.end || m.at);
          v.cwd = fc.cwd; v.app = fc.app; v.title = row.title || "";
          v.state = m.state; v.step = m.step; v.err = m.error;
          if (m.model) v.model = m.model;
          if (m.role === "user" && m.text.trim()) {
            day.prompts++; startRound(fc, m.at, m.text, m.id);
            if (!firstText) firstText = m.text.slice(0, 300);
            s.text = firstText;
          } else if (m.role === "assistant") {
            if (m.text.trim()) v.lastText = m.text;
            finishRound(fc, m.end || m.at, m.text, m.state === "wait");
            out += m.out; fresh += m.fresh; cached += m.cached; calls++;
            fc.msgs.set(`${agent}:${m.id}`, { key: dayId, sid: row.sid, proj: s.proj, model: m.model || row.model || "", out: m.out, fresh: m.fresh, cached: m.cached, at: m.at });
          }
          if (m.end) usage.touchSess(fc, touched, m.end, row.sid, fc.cwd, fc.app);
        }
        if (!out && !fresh && !cached && (row.out || row.fresh || row.cached)) {
          const sessAt = fc.live?.at || row.updatedAt || row.startedAt;
          if (sessAt && (!usage.stale(agent, sessAt) || previous?.days.has(dayKey(sessAt, usage.cfg)))) {
            const { key: dayId, s } = usage.touchSess(fc, touched, sessAt, row.sid, fc.cwd, fc.app);
            if (!fc.live) {
              const v = usage.liveOf(fc, row.sid, sessAt);
              v.cwd = fc.cwd; v.app = fc.app; v.title = row.title || ""; v.state = row.state || "wait";
            }
            out = row.out || 0; fresh = row.fresh || 0; cached = row.cached || 0;
            if (!calls) calls = 1;
            fc.msgs.set(`${agent}:${row.sid}:session`, { key: dayId, sid: row.sid, proj: s.proj, model: fc.live?.model || row.model || "", out, fresh, cached, at: sessAt });
          }
        }
        if (fc.live) {
          if (row.state) fc.live.state = row.state;
          fc.live.turns = fc.rounds?.list.length || 0; fc.live.rounds = fc.rounds?.list || [];
          const finalTitle = (hasRealRowTitle ? row.title : "") || firstText;
          if (hasRealRowTitle) usage.noteClientTitle(row.sid, row.title, { fc });
          usage.noteMeta(fc, row.sid, { ...fc.live, title: finalTitle, text: firstText, clientTitle: hasRealRowTitle, cwd: fc.cwd, app: fc.app, model: fc.live.model || row.model || "", lastAt: fc.live.at, startedAt: row.startedAt, parentSid: row.parentSid || "", out, fresh, cached, calls, archived: !!row.archived });
        }
        usage.files.set(key, fc); usage.dirty = true;
      }
    } catch (e) {
      usage.errors.push({ path: db, message: String(e.message || e) });
      usage.errors = usage.errors.slice(-20);
    }
  }
  for (const [ownerAgent, merged] of delegatedMaps) {
    if (failedDelegators.has(ownerAgent)) continue;
    usage.setDelegatedOwners(ownerAgent, merged, touched);
  }
}

export async function readCodexTitles(usage, { force = false } = {}) {
  const codex = process.env.CODEX_HOME || path.join(home(), ".codex");
  const globalPath = path.join(codex, ".codex-global-state.json");
  try {
    const st = await fsp.stat(globalPath);
    const stamp = `${st.mtimeMs}:${st.size}`;
    if (force || stamp !== usage.codexGlobalStamp) {
      usage.codexGlobalStamp = stamp;
      const raw = (await fsp.readFile(globalPath, "utf8")).replace(/^\uFEFF/, "");
      const d = JSON.parse(raw);
      const rawTitles = d?.["thread-titles"]?.titles;
      const next = new Map();
      if (rawTitles && typeof rawTitles === "object" && !Array.isArray(rawTitles)) {
        for (const [sid, title] of Object.entries(rawTitles)) {
          if (typeof title !== "string") continue;
          const clean = normCodexTitle(title);
          if (sid && clean) next.set(sid, clean);
        }
      }
      usage._codexGlobalTitles = next;
    }
  } catch {
    if (usage.codexGlobalStamp) {
      usage.codexGlobalStamp = "";
      usage._codexGlobalTitles.clear();
    }
  }

  const indexPath = path.join(codex, "session_index.jsonl");
  try {
    const st = await fsp.stat(indexPath);
    const stamp = `${st.mtimeMs}:${st.size}`;
    if (force || stamp !== usage.codexIndexStamp) {
      usage.codexIndexStamp = stamp;
      const text = (await fsp.readFile(indexPath, "utf8")).replace(/^\uFEFF/, "");
      const next = new Map();
      for (const line of text.split(/\r?\n/)) {
        if (!line.trim()) continue;
        try {
          const d = JSON.parse(line);
          const title = normCodexTitle(d?.thread_name);
          if (d?.id && title) next.set(String(d.id), { title, at: parseCodexTimestampMs(d.updated_at) });
        } catch { /* partial line */ }
      }
      usage._codexIndexTitles = next;
    }
  } catch {
    if (usage.codexIndexStamp) {
      usage.codexIndexStamp = "";
      usage._codexIndexTitles.clear();
    }
  }
  usage.applyCodexTitles();
}

export function applyCodexTitles(usage) {
  const sids = new Set([
    ...usage._codexGlobalTitles.keys(),
    ...usage._codexGlobalSqliteTitles.keys(),
    ...usage._codexIndexTitles.keys(),
    ...usage._codexDbTitles.keys(),
  ]);
  for (const sid of sids) {
    const idx = usage._codexIndexTitles.get(sid);
    const db = usage._codexDbTitles.get(sid);
    let resolved = "";
    if (idx && db) {
      if (db.source === "legacy-title") resolved = idx.title;
      else if (db.at > idx.at) resolved = db.title;
      else if (idx.at > db.at) resolved = idx.title;
      else resolved = db.source === "name" ? db.title : idx.title;
    } else if (idx) {
      resolved = idx.title;
    } else if (db) {
      resolved = db.title;
    } else {
      resolved = usage._codexGlobalSqliteTitles.get(sid) || usage._codexGlobalTitles.get(sid) || "";
    }
    if (resolved) usage.noteClientTitle(sid, resolved);
  }
}

function decodePbtxtString(src, start) {
  const quote = src[start];
  const bytes = [];
  let i = start + 1;
  while (i < src.length) {
    const ch = src[i];
    if (ch === quote) return { text: Buffer.from(bytes).toString("utf8"), next: i + 1 };
    if (ch === "\\") {
      i++;
      if (i >= src.length) break;
      const esc = src[i];
      if (esc === "a") { bytes.push(0x07); i++; }
      else if (esc === "b") { bytes.push(0x08); i++; }
      else if (esc === "f") { bytes.push(0x0c); i++; }
      else if (esc === "n") { bytes.push(0x0a); i++; }
      else if (esc === "r") { bytes.push(0x0d); i++; }
      else if (esc === "t") { bytes.push(0x09); i++; }
      else if (esc === "v") { bytes.push(0x0b); i++; }
      else if (esc === "\\" || esc === '"' || esc === "'") { bytes.push(esc.charCodeAt(0)); i++; }
      else if (esc >= "0" && esc <= "7") {
        let oct = esc;
        if (i + 1 < src.length && src[i + 1] >= "0" && src[i + 1] <= "7") { oct += src[i + 1]; if (i + 2 < src.length && src[i + 2] >= "0" && src[i + 2] <= "7") oct += src[i + 2]; }
        bytes.push(parseInt(oct, 8) & 0xff);
        i += oct.length;
      } else if (esc === "x" || esc === "X") {
        const hex = /^[0-9a-fA-F]{1,2}/.exec(src.slice(i + 1, i + 3));
        if (hex) { bytes.push(parseInt(hex[0], 16)); i += 1 + hex[0].length; }
        else { bytes.push(esc.charCodeAt(0)); i++; }
      } else if (esc === "u" || esc === "U") {
        const want = esc === "u" ? 4 : 8;
        const hex = src.slice(i + 1, i + 1 + want);
        if (hex.length === want && /^[0-9a-fA-F]+$/.test(hex)) {
          const cp = parseInt(hex, 16);
          if (cp <= 0x10ffff) for (const b of Buffer.from(String.fromCodePoint(cp), "utf8")) bytes.push(b);
          i += 1 + want;
        } else {
          bytes.push(esc.charCodeAt(0));
          i++;
        }
      } else {
        for (const b of Buffer.from(esc, "utf8")) bytes.push(b);
        i++;
      }
      continue;
    }
    const cp = src.codePointAt(i);
    const step = cp > 0xffff ? 2 : 1;
    for (const b of Buffer.from(src.slice(i, i + step), "utf8")) bytes.push(b);
    i += step;
  }
  return { text: Buffer.from(bytes).toString("utf8"), next: i };
}

function skipPbtxtWsAndComments(src, i) {
  while (i < src.length) {
    const ch = src[i];
    if (ch === " " || ch === "\t" || ch === "\r" || ch === "\n") { i++; continue; }
    if (ch === "#") {
      const nl = src.indexOf("\n", i);
      if (nl < 0) return src.length;
      i = nl + 1;
      continue;
    }
    break;
  }
  return i;
}

export function parseAntigravityAnnotation(raw) {
  if (typeof raw !== "string" || !raw) return { title: "", archived: false };
  let title = "";
  let archived = false;
  let depth = 0;
  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    if (ch === "#") {
      const nl = raw.indexOf("\n", i);
      if (nl < 0) break;
      i = nl + 1;
      continue;
    }
    if (ch === '"' || ch === "'") {
      i = decodePbtxtString(raw, i).next;
      continue;
    }
    if (ch === "{" || ch === "<") { depth++; i++; continue; }
    if (ch === "}" || ch === ">") { if (depth > 0) depth--; i++; continue; }
    if (depth === 0 && /[A-Za-z_]/.test(ch)) {
      let j = i + 1;
      while (j < raw.length && /[A-Za-z0-9_]/.test(raw[j])) j++;
      const key = raw.slice(i, j);
      let k = j;
      while (k < raw.length && (raw[k] === " " || raw[k] === "\t")) k++;
      if (raw[k] === ":") {
        let v = skipPbtxtWsAndComments(raw, k + 1);
        if (key === "title" && (raw[v] === '"' || raw[v] === "'")) {
          let combined = "";
          while (v < raw.length && (raw[v] === '"' || raw[v] === "'")) {
            const part = decodePbtxtString(raw, v);
            combined += part.text;
            v = skipPbtxtWsAndComments(raw, part.next);
          }
          title = normCodexTitle(combined).slice(0, 120);
          i = v;
          continue;
        }
        if (key === "archived") {
          const m = /^[A-Za-z0-9_]+/.exec(raw.slice(v));
          if (m) {
            archived = /^(?:true|t|1)$/i.test(m[0]);
            i = v + m[0].length;
            continue;
          }
        }
        i = k + 1;
        continue;
      }
      i = j;
      continue;
    }
    i++;
  }
  return { title, archived };
}

async function readAntigravityAnnotations(usage, { force = false } = {}) {
  const dirs = [
    [path.join(home(), ".gemini", "antigravity-cli", "annotations"), 0],
    [path.join(home(), ".gemini", "antigravity", "annotations"), 1],
  ];
  const cache = (usage._agyAnnCache ||= new Map());
  const seenPaths = new Set();
  const bySid = new Map();
  for (const [dir, priority] of dirs) {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of ents) {
      if (!e.isFile() || !e.name.endsWith(".pbtxt")) continue;
      const sid = e.name.slice(0, -6);
      if (!sid) continue;
      const filePath = path.join(dir, e.name);
      seenPaths.add(filePath);
      let st;
      try { st = await fsp.stat(filePath); } catch { continue; }
      const stamp = `${st.mtimeMs}:${st.size}`;
      let entry = !force ? cache.get(filePath) : null;
      if (!entry || entry.stamp !== stamp) {
        let raw;
        try { raw = await fsp.readFile(filePath, "utf8"); } catch { continue; }
        const parsed = parseAntigravityAnnotation(raw);
        entry = { stamp, sid, mtimeMs: st.mtimeMs, priority, archived: parsed.archived, title: parsed.title };
        cache.set(filePath, entry);
      }
      const prev = bySid.get(sid);
      if (!prev || entry.mtimeMs > prev.mtimeMs || (entry.mtimeMs === prev.mtimeMs && entry.priority > prev.priority)) {
        bySid.set(sid, entry);
      }
    }
  }
  for (const p of cache.keys()) {
    if (!seenPaths.has(p)) cache.delete(p);
  }
  const archived = [];
  const titles = new Map();
  for (const [sid, entry] of bySid) {
    if (entry.archived) archived.push(sid);
    if (entry.title) titles.set(sid, entry.title);
  }
  return { archived, titles };
}

export async function readCodexArchived(usage, { force = false } = {}) {
  const dirArchived = new Set();
  const codex = process.env.CODEX_HOME || path.join(home(), ".codex");
  try {
    for (const f of await fsp.readdir(path.join(codex, "archived_sessions"))) {
      const m = /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/.exec(f);
      if (m) dirArchived.add(m[1]);
    }
  } catch { /* none */ }
  if (force || Date.now() - (usage._dbAt || 0) > 15000 || !usage._dbArchived) {
    usage._dbAt = Date.now();
    const db = new Set();
    const codexTask = (async () => {
      try {
        const states = codexStateFiles(await fsp.readdir(codex).catch(() => []));
        let archived = [];
        const titles = [];
        if (states.length) {
          const st = path.join(codex, states[states.length - 1]);
          const info = await querySqliteRows(st, "PRAGMA table_info(threads)");
          const cols = new Set(info.map((r) => String(r?.name || "")));
          const hasArchived = cols.has("archived");
          const hasName = cols.has("name");
          const hasTitle = cols.has("title");
          const hasFirstUserMsg = cols.has("first_user_message");
          const archPromise = hasArchived
            ? querySqliteRows(st, "SELECT id FROM threads WHERE archived = 1")
            : Promise.resolve([]);
          let titlePromise = Promise.resolve([]);
          if (cols.has("id") && (hasName || hasTitle)) {
            const selectCols = ["id"];
            if (hasName) selectCols.push("name");
            if (hasTitle) selectCols.push("title");
            if (hasFirstUserMsg) selectCols.push("first_user_message");
            if (cols.has("updated_at_ms")) selectCols.push("updated_at_ms");
            if (cols.has("updated_at")) selectCols.push("updated_at");
            const whereParts = [];
            if (hasName) whereParts.push("coalesce(name, '') != ''");
            if (hasTitle) whereParts.push("coalesce(title, '') != ''");
            titlePromise = querySqliteRows(
              st,
              `SELECT ${selectCols.join(", ")} FROM threads WHERE ${whereParts.join(" OR ")}`,
            );
          }
          const [archRows, titleRows] = await Promise.all([archPromise, titlePromise]);
          archived = archRows.map((r) => String(r?.id || "").trim()).filter(Boolean);
          for (const row of titleRows) {
            const id = String(row?.id || "").trim();
            if (!id) continue;
            const picked = pickCodexThreadTitle(row, { hasName, hasTitle, hasFirstUserMsg });
            if (picked) {
              titles.push({
                id,
                ...picked,
                at: parseCodexTimestampMs(row.updated_at_ms || row.updated_at),
              });
            }
          }
        }
        const globalTitles = new Map();
        const globalDb = path.join(codex, ".codex-global-state.sqlite");
        if (fs.existsSync(globalDb)) {
          const gRows = await querySqliteRows(globalDb, "SELECT value FROM settings WHERE key = 'thread-titles' LIMIT 1");
          const rawVal = gRows[0]?.value;
          if (typeof rawVal === "string" && rawVal.trim()) {
            try {
              const parsed = JSON.parse(rawVal);
              const rawTitles = parsed?.titles;
              if (rawTitles && typeof rawTitles === "object" && !Array.isArray(rawTitles)) {
                for (const [sid, title] of Object.entries(rawTitles)) {
                  if (typeof title !== "string") continue;
                  const clean = normCodexTitle(title);
                  if (sid && clean) globalTitles.set(sid, clean);
                }
              }
            } catch { /* ignore invalid JSON */ }
          }
        }
        return { archived, titles, globalTitles };
      } catch { return { archived: [], titles: [], globalTitles: new Map() }; }
    })();
    const wbDb = path.join(home(), ".workbuddy/workbuddy.db");
    const wbArchTask = querySqliteRows(wbDb, "SELECT id FROM sessions WHERE status = 'archived' OR coalesce(deleted_at, 0) > 0");
    const wbRowsTask = querySqliteRows(wbDb, "SELECT id, coalesce(nullif(custom_title,''), title, '') AS title, coalesce(cwd,'') AS cwd, coalesce(model,'') AS model, coalesce(group_title,'') AS groupTitle, coalesce(status,'') AS status, case when coalesce(custom_title,'') != '' then 1 else 0 end AS isCustom FROM sessions");
    const dshTask = fsp.readFile(path.join(home(), ".dsh/storages/workspace.json"), "utf8").then((s) => JSON.parse(s)).catch(() => null);
    const agyTask = readAntigravityAnnotations(usage, { force });
    const [codexRes, wbArch, wbRows, ws, agyRes] = await Promise.all([codexTask, wbArchTask, wbRowsTask, dshTask, agyTask]);
    for (const id of codexRes.archived) db.add(id);
    usage._codexDbTitles = new Map();
    for (const entry of codexRes.titles) {
      if (entry?.id && entry?.title) usage._codexDbTitles.set(entry.id, entry);
    }
    usage._codexGlobalSqliteTitles = codexRes.globalTitles instanceof Map ? codexRes.globalTitles : new Map();
    usage.applyCodexTitles();
    for (const row of wbArch) if (row?.id) db.add(String(row.id));
    for (const row of wbRows) {
      const id = String(row?.id || "");
      if (!id) continue;
      const cleanTitle = normCodexTitle(row.title).slice(0, 120);
      const isCustom = Number(row.isCustom) === 1 || row.isCustom === "1";
      if (cleanTitle) usage.noteClientTitle(id, cleanTitle, { custom: isCustom });
      const cwd = String(row.cwd || "");
      const model = String(row.model || "");
      const groupTitle = String(row.groupTitle || "");
      const status = String(row.status || "");
      usage.wbMeta.set(id, { title: cleanTitle, cwd, model, groupTitle, status });
      const m = usage.meta.get(id);
      if (m) {
        if (!m.model && model && model !== "auto") m.model = model;
        if (groupTitle && (!m.cwd || /\/WorkBuddy\/\d{4}-\d\d-\d\d/.test(m.cwd))) m.cwd = groupTitle;
      }
    }
    for (const id of (ws && ws.global && ws.global.archivedSessionIds) || []) db.add(String(id));
    for (const id of agyRes.archived) db.add(id);
    for (const [id, title] of agyRes.titles) {
      if (title) usage.noteClientTitle(id, title);
    }
    usage._dbArchived = db;
  }
  const nextAux = new Set([...dirArchived, ...(usage._dbArchived || [])]);
  for (const id of usage._auxArchived || []) if (!nextAux.has(id)) usage.archived.delete(id);
  for (const id of nextAux) usage.archived.add(id);
  usage._auxArchived = nextAux;
  for (const m of usage.meta.values()) {
    if (m.agent === "codex" || m.agent === "workbuddy" || m.agent === "dsh" || m.agent === "antigravity") {
      const nextArch = nextAux.has(m.sid);
      if (!!m.archived !== nextArch) {
        m.archived = nextArch;
        usage.dirty = true;
      }
    }
  }
}

export function deskRoots() {
  return [path.join(osUserDataDir(), "Claude", "claude-code-sessions")];
}

export async function readClaudeDesktop(usage) {
  usage.deskBySid.clear();
  usage.deskByLocal.clear();
  usage.archivedClaude.clear();
  if (usage.settings.claudeDesktop === false || !usage.enabled("claude")) return;
  const walk = async (dir, depth) => {
    let ents;
    try { ents = await fsp.readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 3) await walk(p, depth + 1); continue; }
      if (!e.isFile() || !/^local_.*\.json$/.test(e.name)) continue;
      let st;
      try { st = await fsp.stat(p); } catch { continue; }
      let d = usage.desk.get(p);
      if (!d || d.mtime !== st.mtimeMs) {
        let raw;
        try { raw = JSON.parse(await fsp.readFile(p, "utf8")); } catch { continue; }
        d = {
          mtime: st.mtimeMs,
          sid: String(raw.cliSessionId || ""),
          local: String(raw.sessionId || e.name.replace(/\.json$/, "")),
          title: String(raw.title || ""),
          titleSource: String(raw.titleSource || ""),
          parentLocal: String((raw.spawnedFrom && raw.spawnedFrom.sessionId) || ""),
          created: +raw.createdAt || 0,
          active: +raw.lastActivityAt || +raw.createdAt || 0,
          archived: raw.isArchived === true,
          parentSid: "",
          parentTitle: "",
        };
        usage.desk.set(p, d);
      }
      if (!d.sid) continue;
      usage.deskBySid.set(d.sid, d);
      usage.deskByLocal.set(d.local, d);
    }
  };
  for (const root of usage.deskRoots()) await walk(root, 0);
  for (const d of usage.deskBySid.values()) {
    const par = d.parentLocal ? usage.deskByLocal.get(d.parentLocal) : null;
    d.parentSid = par ? par.sid : "";
    d.parentTitle = par ? par.title : "";
    if (d.archived) usage.archivedClaude.add(d.sid);
  }
  for (const [p, d] of usage.desk) if (!usage.deskBySid.has(d.sid)) usage.desk.delete(p);
}

export function readClaudeSideChats(usage) {
  if (usage.settings.claudeDesktop === false || !usage.enabled("claude") || process.platform === "win32") {
    usage.sideChats.clear();
    return Promise.resolve(usage.sideChats);
  }
  if (Date.now() - usage.sideAt < 10000) return Promise.resolve(usage.sideChats);
  usage.sideAt = Date.now();
  return new Promise((resolve) => {
    execFile("ps", ["-axo", "pid=,etime=,command="], { maxBuffer: 16 << 20 }, (err, text) => {
      const out = new Map();
      if (!err) for (const line of String(text).split("\n")) {
        if (!line.includes("--fork-session") || !line.includes("--no-session-persistence")) continue;
        if (line.includes("disclaimer")) continue;
        const m = /--resume[= ]([0-9a-f]{8}-[0-9a-f-]{27})/.exec(line);
        if (!m) continue;
        const [pid, et] = line.trim().split(/\s+/);
        const tm = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(et || "");
        const age = tm ? ((+tm[1] || 0) * 86400 + (+tm[2] || 0) * 3600 + +tm[3] * 60 + +tm[4]) * 1000 : 0;
        if (!out.has(m[1])) out.set(m[1], []);
        out.get(m[1]).push({ pid: +pid, since: Date.now() - age });
      }
      usage.sideChats = out;
      resolve(out);
    });
  });
}

export function applyClaudeDesktop(usage) {
  const prevArch = new Map();
  for (const m of usage.meta.values()) {
    if (m.agent !== "claude") continue;
    prevArch.set(m.sid, !!m.archived);
    m.deskTitle = ""; m.parentSid = ""; m.parentTitle = ""; m.archived = false;
    m.sideChats = 0; m.sideSince = 0;
    if (!m.isSubagent && m.sid) usage.subagentSids?.delete(m.sid);
  }
  for (const d of usage.deskBySid.values()) {
    const m = usage.meta.get(d.sid);
    if (!m) continue;
    m.deskTitle = d.title;
    if (d.title) usage.noteClientTitle(d.sid, d.title, { custom: d.titleSource === "user" });
    m.parentSid = d.parentSid || "";
    m.parentTitle = d.parentTitle || "";
    if (d.parentSid && d.parentSid !== d.sid) usage.markSubagent(d.sid, d.parentSid);
    m.archived = d.archived === true;
    if (d.created && !m.startedAt) m.startedAt = d.created;
  }
  for (const m of usage.meta.values()) {
    if (m.agent === "claude" && !!m.archived !== (prevArch.get(m.sid) || false)) {
      usage.dirty = true;
    }
  }
  for (const [sid, list] of usage.sideChats) {
    const m = usage.meta.get(sid);
    if (!m || !list.length) continue;
    const since = list.map((x) => x.since || 0).filter(Boolean);
    m.sideChats = list.length;
    m.sideSince = since.length ? Math.min(...since) : 0;
  }
}

export async function readCursorMeta(usage, { onlyAgent } = {}) {
  if (onlyAgent && onlyAgent !== "cursor") return;
  if (!usage.enabled("cursor")) return;
  const sidSet = new Set();
  for (const fc of usage.files.values()) {
    if (fc.agent === "cursor" && fc.sid) sidSet.add(fc.sid);
  }
  for (const parentSid of usage.cursorParents?.values?.() || []) {
    if (parentSid) sidSet.add(parentSid);
  }
  const sids = [...sidSet];
  if (!sids.length) return;
  const metaMap = await readCursorDbMeta(sids, { homeDir: home() });
  for (const [sid, info] of metaMap) {
    const m = usage.meta.get(sid);
    if (info.title) usage.noteClientTitle(sid, info.title);
    if (m) {
      if (info.cwd && (!m.cwd || m.cwd === "~")) m.cwd = info.cwd;
      if (info.model && !m.model) m.model = info.model;
      if (typeof info.archived === "boolean" && !!m.archived !== info.archived) {
        m.archived = info.archived;
        usage.dirty = true;
      }
    }
    if (typeof info.archived === "boolean") {
      if (info.archived) usage.archived.add(sid);
      else usage.archived.delete(sid);
    }
    for (const fc of usage.files.values()) {
      if (fc.agent !== "cursor" || fc.sid !== sid) continue;
      if (info.cwd && (!fc.cwd || fc.cwd === "~")) fc.cwd = info.cwd;
      if (info.model && !fc.model) fc.model = info.model;
      if (fc.live) {
        if (info.title && (!fc.live.title || !usage.customTitles.has(sid))) fc.live.title = info.title;
        if (info.cwd && (!fc.live.cwd || fc.live.cwd === "~")) fc.live.cwd = info.cwd;
        if (info.model && !fc.live.model) fc.live.model = info.model;
      }
    }
  }
}

export async function readGrokBotSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "grokbot") return;
  const rawTracked = usage.enabled("grokbot") && Array.isArray(usage.settings.grokBotTrackedBotIds)
    ? usage.settings.grokBotTrackedBotIds.map((x) => String(x || "").trim()).filter(Boolean)
    : [];
  const tracked = new Set(rawTracked);

  if (!tracked.size) {
    pruneAgentSessions(usage, "grokbot", tracked, touched);
    return;
  }

  const storage = discoverGrokBotStorage(
    usage.settings.grokBotPersistenceDir
      ? { persistenceDir: usage.settings.grokBotPersistenceDir }
      : { homeDir: home() },
  );
  const activeTracked = new Set();
  const scope = usage.isPrimary("grokbot") ? -1 : Number(dayKeyToday(usage.cfg).replace(/\D/g, "")) || 0;

  for (const bot of storage.bots) {
    if (!tracked.has(bot.id) || !bot.transcriptPath) continue;
    let st;
    try { st = await fsp.stat(bot.transcriptPath); } catch { continue; }
    activeTracked.add(bot.id);
    const key = `${bot.transcriptPath}#${bot.id}`;
    const previous = usage.files.get(key);
    const awaiting = !!bot.awaitingUserResponse;
    if (
      previous &&
      previous.size === st.size &&
      previous.mtime === st.mtimeMs &&
      previous.offset === scope &&
      previous.metaRead === awaiting &&
      previous.titles?.get(bot.id) === bot.name
    ) {
      continue;
    }

    let rawText;
    try { rawText = await fsp.readFile(bot.transcriptPath, "utf8"); } catch { continue; }
    const parsed = parseGrokBotTranscript(rawText, bot);
    if (!parsed) continue;

    const fc = {
      path: key,
      agent: "grokbot",
      sid: bot.id,
      id: bot.id,
      cwd: "",
      app: "desktop",
      model: "",
      size: st.size,
      offset: scope,
      mtime: st.mtimeMs,
      metaRead: awaiting,
      days: new Map(),
      msgs: new Map(),
      titles: (bot.name && !isPlaceholderClientTitle(bot.name)) ? new Map([[bot.id, bot.name]]) : new Map(),
      live: null,
    };
    for (const day of previous?.days?.keys() || []) touched.add(day);

    let firstText = "";
    let firstEntryAt = 0;
    for (const e of parsed.entries) {
      if (!e.at) continue;
      if (strictSince && e.at < floor) continue;
      if (usage.stale("grokbot", e.at) && !previous?.days.has(dayKey(e.at, usage.cfg))) continue;
      if (!firstEntryAt || e.at < firstEntryAt) firstEntryAt = e.at;
      const { day, s } = usage.touchSess(fc, touched, e.at, bot.id, "", "desktop");
      const v = usage.liveOf(fc, bot.id, e.at);
      v.cwd = "";
      v.app = "desktop";
      v.title = bot.name;
      if (e.role === "user" && e.text.trim()) {
        day.prompts++;
        startRound(fc, e.at, e.text, e.id);
        if (!firstText) firstText = e.text.slice(0, 300);
        s.text = firstText;
        v.state = "run";
      } else if (e.role === "assistant") {
        if (e.isTurnReply && e.summaryText) {
          v.lastText = e.summaryText;
          finishRound(fc, e.at, e.summaryText, !e.isStreaming);
        }
        v.state = e.isStreaming ? "run" : "wait";
      }
    }

    if (fc.live) {
      fc.live.state = parsed.state;
      fc.live.step = parsed.step;
      fc.live.turns = fc.rounds?.list.length || 0;
      fc.live.rounds = fc.rounds?.list || [];
      usage.noteClientTitle(bot.id, bot.name, { fc });
      usage.noteMeta(fc, bot.id, {
        ...fc.live,
        title: bot.name || firstText,
        clientTitle: Boolean(bot.name),
        text: firstText || bot.description || bot.lastPreview || "",
        cwd: "",
        app: "desktop",
        model: "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || fc.live.at,
        out: 0,
        fresh: 0,
        cached: 0,
        calls: 0,
        archived: false,
      });
      usage.files.set(key, fc);
      usage.dirty = true;
    } else if (previous) {
      usage.files.delete(key);
      usage.meta.delete(bot.id);
      usage.dirty = true;
    }
  }

  pruneAgentSessions(usage, "grokbot", activeTracked, touched);
}

export async function readMuseSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "muse") return;
  const maxTracked = Math.max(1, Math.min(20, Number(usage.settings.museMaxTracked) || 5));
  const configuredIds = Array.isArray(usage.settings.museTrackedIds)
    ? usage.settings.museTrackedIds
    : ["hatch-main"];
  const rawTracked = usage.enabled("muse")
    ? [...new Set(configuredIds.map((x) => String(x || "").trim()).filter(Boolean))].slice(0, maxTracked)
    : [];
  const tracked = new Set(rawTracked);

  if (!tracked.size) {
    pruneAgentSessions(usage, "muse", tracked, touched);
    return;
  }

  const storage = discoverMuseConversations(
    usage.settings.museCacheDir
      ? { cacheDir: usage.settings.museCacheDir }
      : { homeDir: home() },
  );
  const activeIds = new Set();
  const trackProactive = usage.settings.museTrackProactive === true;
  const baseScope = usage.isPrimary("muse") ? 0 : Number(dayKeyToday(usage.cfg).replaceAll("-", ""));
  const scope = trackProactive ? -(baseScope + 1) : (baseScope + 1);

  for (const conv of storage.conversations) {
    if (!tracked.has(conv.id)) continue;
    let st;
    try { st = await fsp.stat(conv.filePath); } catch { continue; }
    const sid = conv.id;
    activeIds.add(sid);
    const key = `${conv.filePath}#${sid}`;
    const previous = usage.files.get(key);
    if (
      previous &&
      previous.size === st.size &&
      previous.mtime === st.mtimeMs &&
      previous.offset === scope
    ) {
      continue;
    }

    let rawText;
    try { rawText = await fsp.readFile(conv.filePath, "utf8"); } catch { continue; }
    const parsed = parseMuseConversation(rawText, conv);
    if (!parsed) continue;

    const fc = {
      path: key,
      agent: "muse",
      sid,
      id: sid,
      cwd: "",
      app: "desktop",
      model: "",
      size: st.size,
      offset: scope,
      mtime: st.mtimeMs,
      days: new Map(),
      msgs: new Map(),
      titles: (parsed.title && !isPlaceholderClientTitle(parsed.title)) ? new Map([[sid, parsed.title]]) : new Map(),
      live: null,
    };
    for (const day of previous?.days?.keys() || []) touched.add(day);

    let firstText = "";
    let firstEntryAt = 0;
    for (const e of parsed.entries) {
      if (!e.at) continue;
      if (!trackProactive && e.isProactive) continue;
      if (strictSince && e.at < floor) continue;
      if (usage.stale("muse", e.at) && !previous?.days.has(dayKey(e.at, usage.cfg))) continue;
      if (!firstEntryAt || e.at < firstEntryAt) firstEntryAt = e.at;
      const { day, s } = usage.touchSess(fc, touched, e.at, sid, "", "desktop");
      const v = usage.liveOf(fc, sid, e.at);
      v.cwd = "";
      v.app = "desktop";
      v.title = parsed.title;
      if (e.role === "user" && e.text.trim()) {
        day.prompts++;
        startRound(fc, e.at, e.text, e.id);
        if (!firstText) firstText = e.text.slice(0, 300);
        s.text = firstText;
        v.state = "run";
      } else if (e.role === "assistant") {
        if (e.isTurnReply && e.summaryText) {
          v.lastText = e.summaryText;
          finishRound(fc, e.at, e.summaryText, !e.isStreaming);
        }
        v.state = e.isStreaming ? "run" : "wait";
      }
    }

    if (fc.live) {
      const lastParsed = parsed.entries[parsed.entries.length - 1];
      if (trackProactive || !lastParsed?.isProactive) {
        fc.live.state = parsed.state;
        fc.live.step = parsed.step;
      }
      fc.live.turns = fc.rounds?.list.length || 0;
      fc.live.rounds = fc.rounds?.list || [];
      usage.noteClientTitle(sid, parsed.title, { fc });
      usage.noteMeta(fc, sid, {
        ...fc.live,
        title: parsed.title || firstText,
        clientTitle: Boolean(parsed.title),
        text: firstText || "",
        cwd: "",
        app: "desktop",
        model: "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || fc.live.at,
        out: 0,
        fresh: 0,
        cached: 0,
        calls: 0,
        archived: false,
      });
      usage.files.set(key, fc);
      usage.dirty = true;
    } else if (previous) {
      usage.files.delete(key);
      usage.meta.delete(sid);
      usage.dirty = true;
    }
  }

  pruneAgentSessions(usage, "muse", activeIds, touched);
}

export async function readKimiCodeSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "kimicode") return;
  if (!usage.enabled("kimicode")) {
    pruneAgentSessions(usage, "kimicode", new Set(), touched);
    return;
  }

  const { sessions } = discoverKimiCodeSessions({ homeDir: home() });
  const activeIds = new Set();
  const scope = usage.isPrimary("kimicode") ? -1 : Number(dayKeyToday(usage.cfg).replaceAll("-", ""));

  for (const sess of sessions) {
    const sid = sess.id;
    activeIds.add(sid);
    const isArchived = Boolean(sess.meta?.archived || sess.meta?.archivedAt);
    if (isArchived) usage.archived.add(sid);
    else usage.archived.delete(sid);
    const prevMeta = usage.meta.get(sid);
    if (prevMeta) prevMeta.archived = isArchived;
    const key = `${sess.wirePath || sess.metaPath}#${sid}`;
    const previous = usage.files.get(key);
    if (
      previous &&
      previous.size === sess.size &&
      previous.mtime === sess.mtimeMs &&
      previous.offset === scope
    ) {
      continue;
    }

    let wireText = "";
    if (sess.wirePath) {
      try { wireText = await fsp.readFile(sess.wirePath, "utf8"); } catch { /* empty */ }
    }
    const parsed = parseKimiCodeSession(wireText, sess.meta || {}, sess);
    if (!parsed.lastAt) continue;

    const fc = {
      path: key,
      agent: "kimicode",
      sid,
      id: sid,
      cwd: parsed.cwd || "",
      app: sess.app || "desktop",
      model: parsed.model || "",
      size: sess.size,
      offset: scope,
      mtime: sess.mtimeMs,
      days: new Map(),
      msgs: new Map(),
      titles: parsed.hasClientTitle ? new Map([[sid, parsed.title]]) : new Map(),
      live: null,
    };
    for (const day of previous?.days?.keys() || []) touched.add(day);

    let firstText = "";
    let firstEntryAt = 0;
    for (const e of parsed.entries) {
      const at = e.at || parsed.lastAt;
      if (!at) continue;
      if (strictSince && at < floor) continue;
      if (usage.stale("kimicode", at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;
      if (!firstEntryAt || at < firstEntryAt) firstEntryAt = at;
      const { day, s } = usage.touchSess(fc, touched, at, sid, fc.cwd, fc.app);
      const v = usage.liveOf(fc, sid, at);
      v.cwd = fc.cwd;
      v.app = fc.app;
      v.model = parsed.model || v.model;
      v.title = parsed.title;
      if (e.role === "user" && e.text.trim()) {
        day.prompts++;
        startRound(fc, at, e.text, e.id);
        if (!firstText) firstText = e.text.slice(0, 300);
        s.text = firstText;
        v.state = "run";
      } else if (e.role === "assistant") {
        if (e.text) {
          v.lastText = e.text;
          finishRound(fc, at, e.text, !e.streaming);
        }
        v.state = e.streaming ? "run" : "wait";
      }
    }

    let outSum = 0;
    let freshSum = 0;
    let cachedSum = 0;
    let calls = 0;
    for (const u of parsed.usages) {
      const at = u.at || parsed.lastAt;
      if (!at) continue;
      if (strictSince && at < floor) continue;
      if (usage.stale("kimicode", at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;
      const { key: dayId, s } = usage.touchSess(fc, touched, at, sid, fc.cwd, fc.app);
      const model = u.model || parsed.model || "";
      fc.msgs.set(`kimicode:${u.id}`, { key: dayId, sid, proj: s.proj, model, out: u.out, fresh: u.inp, cached: u.cache, at });
      outSum += u.out;
      freshSum += u.inp;
      cachedSum += u.cache;
      calls += 1;
    }

    if (fc.live) {
      fc.live.state = parsed.state;
      fc.live.step = parsed.lastStep || "";
      fc.live.turns = fc.rounds?.list.length || 0;
      fc.live.rounds = fc.rounds?.list || [];
      if (parsed.archived) usage.archived.add(sid);
      else usage.archived.delete(sid);
      if (parsed.hasClientTitle) usage.noteClientTitle(sid, parsed.title, { fc });
      usage.noteMeta(fc, sid, {
        ...fc.live,
        title: parsed.title || firstText,
        clientTitle: parsed.hasClientTitle,
        text: firstText || "",
        cwd: fc.cwd,
        app: fc.app,
        model: parsed.model || "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || parsed.startedAt || fc.live.at,
        out: outSum,
        fresh: freshSum,
        cached: cachedSum,
        calls,
        archived: parsed.archived,
      });
      usage.files.set(key, fc);
      usage.dirty = true;
    } else if (previous) {
      usage.files.delete(key);
      usage.meta.delete(sid);
      usage.dirty = true;
    }
  }

  pruneAgentSessions(usage, "kimicode", activeIds, touched);
}

export async function readDoubaoWorkSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "doubaowork") return;
  if (!usage.enabled("doubaowork")) {
    pruneAgentSessions(usage, "doubaowork", new Set(), touched);
    return;
  }

  const storage = discoverDoubaoWorkConversations({ homeDir: home() });
  const activeIds = new Set();
  const scope = usage.isPrimary("doubaowork") ? -1 : Number(dayKeyToday(usage.cfg).replaceAll("-", ""));

  for (const conv of storage.conversations) {
    const sid = conv.id;
    const at = conv.lastAt || conv.startedAt;
    if (!at) continue;
    if (strictSince && at < floor) continue;

    const convDir = conv.filePath ? path.dirname(conv.filePath) : storage.indexedDbDir;
    const key = `${convDir}#${sid}`;
    const previous = usage.files.get(key);
    if (usage.stale("doubaowork", at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;

    activeIds.add(sid);
    if (
      previous &&
      previous.size === storage.size &&
      previous.mtime === storage.mtimeMs &&
      previous.offset === scope
    ) {
      continue;
    }

    const fc = {
      path: key,
      agent: "doubaowork",
      sid,
      id: sid,
      cwd: "",
      app: "desktop",
      model: "",
      size: storage.size,
      offset: scope,
      mtime: storage.mtimeMs,
      days: new Map(),
      msgs: new Map(),
      titles: conv.hasClientTitle ? new Map([[sid, conv.title]]) : new Map(),
      live: null,
    };
    for (const day of previous?.days?.keys() || []) touched.add(day);

    const { s } = usage.touchSess(fc, touched, conv.startedAt || at, sid, "", "desktop");
    if (at !== conv.startedAt) usage.touchSess(fc, touched, at, sid, "", "desktop");
    s.text = conv.title;

    const v = usage.liveOf(fc, sid, at);
    v.cwd = "";
    v.app = "desktop";
    v.title = conv.title;
    v.state = "wait";
    v.step = "";
    v.turns = 0;
    v.rounds = [];

    if (conv.hasClientTitle) usage.noteClientTitle(sid, conv.title, { fc });
    usage.noteMeta(fc, sid, {
      ...v,
      title: conv.title,
      clientTitle: conv.hasClientTitle,
      text: conv.title,
      cwd: "",
      app: "desktop",
      model: "",
      lastAt: at,
      startedAt: conv.startedAt || at,
      out: 0,
      fresh: 0,
      cached: 0,
      calls: 0,
      archived: false,
    });
    usage.files.set(key, fc);
    usage.dirty = true;
  }

  pruneAgentSessions(usage, "doubaowork", activeIds, touched);
}

export async function readGeminiCliSessions(usage, { floor = 0, onlyAgent = "", strictSince = false, touched = new Set() } = {}) {
  if (onlyAgent && onlyAgent !== "gemini") return;
  if (!usage.enabled("gemini")) {
    pruneAgentSessions(usage, "gemini", new Set(), touched);
    return;
  }

  const { sessions } = discoverGeminiCliSessions({ homeDir: home() });
  const activeIds = new Set();
  const scope = usage.isPrimary("gemini") ? -1 : Number(dayKeyToday(usage.cfg).replaceAll("-", ""));

  for (const sess of sessions) {
    const quickStale = usage.stale("gemini", sess.mtimeMs);
    const prevByPath = [...usage.files.values()].find((f) => f.agent === "gemini" && f.path.startsWith(`${sess.filePath}#`));
    if (quickStale && !prevByPath) continue;
    if (
      prevByPath &&
      prevByPath.size === sess.size &&
      prevByPath.mtime === sess.mtimeMs &&
      prevByPath.offset === scope
    ) {
      activeIds.add(prevByPath.sid);
      continue;
    }

    let rawText;
    try { rawText = await fsp.readFile(sess.filePath, "utf8"); } catch { continue; }
    const parsed = parseGeminiCliSession(rawText, sess);
    if (!parsed || !parsed.lastAt) continue;

    const sid = parsed.id;
    activeIds.add(sid);
    const key = `${sess.filePath}#${sid}`;
    const previous = usage.files.get(key);

    const fc = {
      path: key,
      agent: "gemini",
      sid,
      id: sid,
      cwd: parsed.cwd || "",
      app: "cli",
      model: parsed.model || "",
      size: sess.size,
      offset: scope,
      mtime: sess.mtimeMs,
      days: new Map(),
      msgs: new Map(),
      titles: parsed.hasClientTitle ? new Map([[sid, parsed.title]]) : new Map(),
      live: null,
    };
    for (const day of previous?.days?.keys() || []) touched.add(day);

    let firstText = "";
    let firstEntryAt = 0;
    for (const e of parsed.entries) {
      const at = e.at || parsed.lastAt;
      if (!at) continue;
      if (strictSince && at < floor) continue;
      if (usage.stale("gemini", at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;
      if (!firstEntryAt || at < firstEntryAt) firstEntryAt = at;
      const { day, s } = usage.touchSess(fc, touched, at, sid, fc.cwd, "cli");
      const v = usage.liveOf(fc, sid, at);
      v.cwd = fc.cwd;
      v.app = "cli";
      v.model = parsed.model || v.model;
      v.title = parsed.title;
      if (e.role === "user" && e.text.trim()) {
        day.prompts++;
        startRound(fc, at, e.text, e.id);
        if (!firstText) firstText = e.text.slice(0, 300);
        s.text = firstText;
        v.state = "run";
      } else if (e.role === "assistant") {
        if (e.text) {
          v.lastText = e.text;
          finishRound(fc, at, e.text, true);
        }
        v.state = "wait";
      }
    }

    let outSum = 0;
    let freshSum = 0;
    let cachedSum = 0;
    let calls = 0;
    for (const u of parsed.usages) {
      const at = u.at || parsed.lastAt;
      if (!at) continue;
      if (strictSince && at < floor) continue;
      if (usage.stale("gemini", at) && !previous?.days.has(dayKey(at, usage.cfg))) continue;
      const { key: dayId, s } = usage.touchSess(fc, touched, at, sid, fc.cwd, "cli");
      const model = u.model || parsed.model || "";
      fc.msgs.set(`gemini:${u.id}`, { key: dayId, sid, proj: s.proj, model, out: u.out, fresh: u.inp, cached: u.cache, at });
      outSum += u.out;
      freshSum += u.inp;
      cachedSum += u.cache;
      calls += 1;
    }

    if (fc.live) {
      fc.live.state = parsed.state;
      fc.live.err = parsed.err || "";
      fc.live.step = parsed.lastStep || "";
      fc.live.turns = fc.rounds?.list.length || 0;
      fc.live.rounds = fc.rounds?.list || [];
      if (parsed.hasClientTitle) usage.noteClientTitle(sid, parsed.title, { fc });
      usage.noteMeta(fc, sid, {
        ...fc.live,
        title: parsed.title || firstText,
        clientTitle: parsed.hasClientTitle,
        text: firstText || "",
        cwd: fc.cwd,
        app: "cli",
        model: parsed.model || "",
        lastAt: fc.live.at,
        startedAt: firstEntryAt || parsed.startedAt || fc.live.at,
        out: outSum,
        fresh: freshSum,
        cached: cachedSum,
        calls,
        archived: false,
      });
      usage.files.set(key, fc);
      usage.dirty = true;
    } else if (previous) {
      usage.files.delete(key);
      usage.meta.delete(sid);
      usage.dirty = true;
    }
  }

  pruneAgentSessions(usage, "gemini", activeIds, touched);
}
