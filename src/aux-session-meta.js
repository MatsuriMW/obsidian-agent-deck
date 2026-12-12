// Auxiliary desktop session metadata, titles, archived state, and side-chat readers.
import fs from "fs";
import path from "path";
import os from "os";
import { execFile } from "child_process";
import { expandHome, normalizeProjectFolder, osLocalAppDataDir, osUserDataDir } from "./platform.js";
import { querySqliteRows, querySqliteRowsStrict } from "./sqlite.js";
import { readCursorDbMeta } from "./adapters/cursor-sessions.js";
import { readAntigravitySessionContext } from "./adapters/antigravity-workspace.js";
import { remoteCodexDirs } from "./remote-ssh-config.js";
import {
  codexStateFiles,
  normCodexTitle,
  parseCodexTimestampMs,
  pickCodexThreadTitle,
} from "./session-paths.js";

const fsp = fs.promises;
const home = () => os.homedir();

// Desktop project membership can move while the thread keeps its original cwd.
export async function refreshCodexMembership(usage, touched, codex = expandHome(process.env.CODEX_HOME || "~/.codex", home())) {
  const db = path.join(codex, ".codex-global-state.sqlite");
  if (!fs.existsSync(db)) return;
  try {
    const stat = (file) => { const s = fs.statSync(file, { throwIfNoEntry: false }); return s ? s.mtimeMs + ":" + s.size : ""; };
    const stamp = stat(db) + "/" + stat(db + "-wal");
    if (stamp !== usage._membershipStamp) {
      const rows = await querySqliteRowsStrict(db, "SELECT key,value FROM settings WHERE key IN ('thread-project-assignments','local-projects')");
      const settings = Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value)]));
      const projects = settings["local-projects"] || {};
      const assignments = new Map();
      for (const [sid, a] of Object.entries(settings["thread-project-assignments"] || {})) {
        const p = a?.projectKind === "local" && projects[a.projectId];
        const root = Array.isArray(p?.rootPaths) && normalizeProjectFolder(p.rootPaths[0]);
        const name = typeof p?.name === "string" && p.name.replace(/[\r\n]+/g, " ").trim();
        if (name && root) assignments.set(sid, { name, root });
      }
      usage._codexMembership = assignments;
      usage._membershipStamp = stamp;
    }
    const changed = new Set();
    for (const [sid, m] of usage.meta) {
      if (m.agent !== "codex" || m.remoteHost) continue;
      const next = usage._codexMembership.get(sid);
      if (next?.name === m.assignedProject?.name && next?.root === m.assignedProject?.root) continue;
      if (next) m.assignedProject = next;
      else delete m.assignedProject;
      changed.add(sid);
    }
    if (changed.size) {
      usage.dirty = true;
      for (const fc of usage.files.values()) if (fc.agent === "codex" && changed.has(fc.sid))
        for (const day of fc.days.keys()) touched.add(day);
    }
  } catch { /* An unavailable desktop database must not interrupt transcript scanning. */ }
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

export async function readCodexTitles(usage, { force = false } = {}) {
  const codex = process.env.CODEX_HOME ? expandHome(process.env.CODEX_HOME, home()) : path.join(home(), ".codex");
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

  const indexPaths = [
    path.join(codex, "session_index.jsonl"),
    ...remoteCodexDirs(usage.settings).map((d) => path.join(d, "session_index.jsonl")),
  ];
  const indexEntries = [];
  for (const ip of indexPaths) {
    try {
      const st = await fsp.stat(ip);
      indexEntries.push({ path: ip, stamp: `${ip}:${st.mtimeMs}:${st.size}` });
    } catch { /* missing */ }
  }
  const combinedStamp = indexEntries.map((e) => e.stamp).join("|");
  if (combinedStamp) {
    if (force || combinedStamp !== usage.codexIndexStamp) {
      usage.codexIndexStamp = combinedStamp;
      const next = new Map();
      for (const { path: ip } of indexEntries) {
        try {
          const text = (await fsp.readFile(ip, "utf8")).replace(/^\uFEFF/, "");
          for (const line of text.split(/\r?\n/)) {
            if (!line.trim()) continue;
            try {
              const d = JSON.parse(line);
              const title = normCodexTitle(d?.thread_name);
              const at = parseCodexTimestampMs(d.updated_at);
              if (!d?.id || !title) continue;
              const sid = String(d.id);
              const prev = next.get(sid);
              if (!prev || at >= prev.at) next.set(sid, { title, at });
            } catch { /* partial line */ }
          }
        } catch { /* unreadable */ }
      }
      usage._codexIndexTitles = next;
    }
  } else if (usage.codexIndexStamp) {
    usage.codexIndexStamp = "";
    usage._codexIndexTitles.clear();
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

export function parseAntigravityParentRefHex(hex, selfSid = "", knownSids = null) {
  const clean = String(hex || "").trim();
  if (!clean) return "";
  let buf;
  try { buf = Buffer.from(clean, "hex"); } catch { return ""; }
  const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  for (let i = 0; i + 38 <= buf.length; i++) {
    if (buf[i] === 0x32 && buf[i + 1] === 0x24) {
      const cand = buf.subarray(i + 2, i + 38).toString("utf8");
      if (uuidRe.test(cand) && cand !== selfSid) return cand;
    }
  }
  const all = buf.toString("utf8").match(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi) || [];
  const filtered = all.filter((id) => id && id !== selfSid);
  if (!filtered.length) return "";
  if (knownSids?.size) {
    const known = filtered.find((id) => knownSids.has(id));
    if (known) return known;
  }
  return filtered[filtered.length - 1];
}

async function readAntigravitySideParents(usage) {
  const sideSids = usage.sideQuestionSids;
  if (!sideSids?.size) return;
  const cache = (usage._agySideParentCache ||= new Map());
  const convDirs = [
    path.join(home(), ".gemini", "antigravity", "conversations"),
    path.join(home(), ".gemini", "antigravity-cli", "conversations"),
  ];
  for (const sid of sideSids) {
    const m = usage.meta.get(sid);
    if (!m || m.agent !== "antigravity" || m.sideParentSid) continue;
    if (cache.has(sid)) {
      const cached = cache.get(sid);
      if (cached) m.sideParentSid = cached;
      continue;
    }
    let parentSid = "";
    for (const dir of convDirs) {
      const dbPath = path.join(dir, `${sid}.db`);
      try {
        await fsp.access(dbPath);
        const rows = await querySqliteRows(dbPath, "SELECT hex(data) AS h FROM parent_references LIMIT 1");
        const found = parseAntigravityParentRefHex(rows?.[0]?.h, sid, usage.meta);
        if (found) { parentSid = found; break; }
      } catch { /* missing db or table */ }
    }
    cache.set(sid, parentSid);
    if (parentSid) m.sideParentSid = parentSid;
  }
}

/**
 * Antigravity's transcript has no cwd, so project attribution has to come from the
 * workspace Antigravity itself recorded per conversation. Runs after the file walk
 * so cached sessions get corrected too, not only newly parsed lines.
 */
export async function readAntigravityWorkspaceRoots(usage, { homeDir = home(), touched, onlyAgent } = {}) {
  if (onlyAgent && onlyAgent !== "antigravity") return 0;
  if (!usage?.enabled?.("antigravity")) return 0;
  return readAntigravitySessionContext(usage, { homeDir, touched });
}

export async function readCodexArchived(usage, { force = false } = {}) {
  const dirArchived = new Set();
  const codex = process.env.CODEX_HOME ? expandHome(process.env.CODEX_HOME, home()) : path.join(home(), ".codex");
  for (const dir of [codex, ...remoteCodexDirs(usage.settings)]) {
    try {
      for (const f of await fsp.readdir(path.join(dir, "archived_sessions"))) {
        const m = /([0-9a-f]{8}-[0-9a-f-]{27})\.jsonl$/.exec(f);
        if (m) dirArchived.add(m[1]);
      }
    } catch { /* none */ }
  }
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
    const agyParentTask = readAntigravitySideParents(usage);
    const [codexRes, wbArch, wbRows, ws, agyRes] = await Promise.all([codexTask, wbArchTask, wbRowsTask, dshTask, agyTask, agyParentTask]);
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
        if (groupTitle && (!m.cwd || /[\\/]WorkBuddy[\\/]\d{4}-\d\d-\d\d/i.test(m.cwd))) m.cwd = groupTitle;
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

export function deskRoots({ homeDir = home(), platform = process.platform, env = process.env } = {}) {
  const roots = [path.join(osUserDataDir({ homeDir, platform, env }), "Claude", "claude-code-sessions")];
  if (platform === "win32") {
    const pkgsDir = path.join(osLocalAppDataDir({ homeDir, platform, env }), "Packages");
    try {
      for (const ent of fs.readdirSync(pkgsDir, { withFileTypes: true })) {
        if ((ent.isDirectory() || ent.isSymbolicLink()) && /^Claude_/i.test(ent.name)) {
          roots.push(path.join(pkgsDir, ent.name, "LocalCache", "Roaming", "Claude", "claude-code-sessions"));
        }
      }
    } catch { /* no MSIX package dir */ }
  }
  return roots;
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
    const finish = (out = new Map()) => {
      usage.sideChats = out;
      resolve(out);
    };
    try {
      execFile("ps", ["-axo", "pid=,etime=,command="], { maxBuffer: 16 << 20, windowsHide: true }, (err, text) => {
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
        finish(out);
      });
    } catch {
      finish(new Map());
    }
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
      if (info.model && (!m.model || m.model === "cursor")) m.model = info.model;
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
      if (info.model && (!fc.model || fc.model === "cursor")) fc.model = info.model;
      if (fc.live) {
        if (info.title && (!fc.live.title || !usage.customTitles.has(sid))) fc.live.title = info.title;
        if (info.cwd && (!fc.live.cwd || fc.live.cwd === "~")) fc.live.cwd = info.cwd;
        if (info.model && (!fc.live.model || fc.live.model === "cursor")) fc.live.model = info.model;
      }
    }
  }
}
