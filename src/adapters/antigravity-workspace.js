// Antigravity workspace attribution.
//
// Antigravity's brain transcript (`transcript.jsonl`) carries no cwd field, so the
// ingestor can only guess from paths typed in the prompt or seen in tool calls.
// That guess is wrong whenever the prompt mentions no local path (the session then
// has no project at all) or mentions a file deep inside a project that has no
// workspace marker (the walk stops at the immediate parent folder).
//
// Antigravity itself records the real workspace per conversation in the plain
// (unencrypted) `conversation_summaries.db`. That table is the authoritative
// source for "which project folder does this session work in"; this adapter reads
// it read-only and maps a conversation id to its workspace folder.

import fs from "fs";
import path from "path";
import os from "os";
import { normalizeFsPath, osUserDataDir } from "../infra/platform.js";
import { querySqliteRows } from "../infra/sqlite.js";
import { projectName } from "../host/session-paths.js";
import { sessionProjectRoot } from "../projects/folders.js";

const OUTSIDE_OF_PROJECT = "outside-of-project";
const SID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Candidate `conversation_summaries.db` locations, newest Antigravity layout first. */
export function antigravitySummaryDbPaths({ homeDir = os.homedir() } = {}) {
  return [
    path.join(homeDir, ".gemini", "antigravity", "conversation_summaries.db"),
    path.join(homeDir, ".gemini", "antigravity-cli", "conversation_summaries.db"),
  ];
}

/** Decode one `workspace_uris` JSON cell into real filesystem folders. */
export function parseWorkspaceUris(raw) {
  const text = String(raw || "").trim();
  if (!text) return [];
  let list;
  try { list = JSON.parse(text); } catch { return []; }
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const entry of list) {
    if (typeof entry !== "string" || !entry.trim()) continue;
    // Only local folders can name a project; remote/other schemes are ignored.
    if (!/^file:\/\//i.test(entry)) continue;
    const folder = normalizeFsPath(entry).replace(/\/+$/, "");
    if (folder && !out.includes(folder)) out.push(folder);
  }
  return out;
}

// Task step output is owned by the parent brain. Require a structured execution
// receipt and a known local session, rather than matching UUIDs in prose.
const RECEIPT = /^- \[agent:self\] [^\r\n]*?: (running|done|error) \(([0-9a-f-]{36})\)(?:[:\s]|$)/gim;
const RECEIPT_MARK = "[agent:self]";
const MAX_RECEIPT_FILE = 8 * 1024 * 1024;

const mergeState = (previous, state) =>
  state === "done" || (state === "error" && previous === "running") ? state : previous;

// Receipts found in one `.system_generated/<dir>` of a parent brain, as [[child, state]].
// Step outputs never change once written and task logs only grow, so each file is
// re-read only when its size or mtime moves (`memo` lives for the plugin session).
async function scanReceiptDir(fc, dir, memo) {
  const root = path.resolve(path.dirname(fc.path), "..");
  if (path.basename(root) !== ".system_generated") return [];
  const states = new Map();
  const entries = await fs.promises.readdir(path.join(root, dir)).catch(() => []);
  for (const name of entries) {
    if (!(dir === "tasks" ? /^task-\d+\.log$/ : /^\d+$/).test(name)) continue;
    const file = path.join(root, dir, name, ...(dir === "steps" ? ["output.txt"] : []));
    const stat = await fs.promises.stat(file).catch(() => null);
    if (!stat?.isFile() || stat.size > MAX_RECEIPT_FILE) continue;
    const sig = `${stat.size}:${stat.mtimeMs}`;
    let hit = memo.get(file);
    if (hit?.sig !== sig) {
      const raw = await fs.promises.readFile(file, "utf8").catch(() => "");
      const found = raw.includes(RECEIPT_MARK)
        ? [...raw.matchAll(RECEIPT)].map(([, state, child]) => [child, state])
        : [];
      hit = { sig, found };
      memo.set(file, hit);
    }
    for (const [child, state] of hit.found) {
      if (child !== fc.sid) states.set(child, states.has(child) ? mergeState(states.get(child), state) : state);
    }
  }
  return [...states];
}

// A receipt first appears inside the parent's own turn, so a parent whose
// transcript has not grown has no new receipts. Only a still-running receipt can
// later change in its task log without the transcript moving. The per-parent
// result rides on the file cache entry (`fc.childReceipts`, persisted with the
// usage cache), so idle parents and restarts cost no directory walk.
async function parentReceipts(usage, fc, memo) {
  const sig = `${fc.size}:${fc.mtime}`;
  const cached = fc.childReceipts;
  const fresh = cached?.sig === sig;
  const running = fresh && [...cached.steps, ...cached.tasks].some(([, state]) => state === "running");
  if (fresh && !running) return cached;
  const next = {
    sig,
    steps: fresh ? cached.steps : await scanReceiptDir(fc, "steps", memo),
    tasks: await scanReceiptDir(fc, "tasks", memo),
  };
  if (!fresh || JSON.stringify(next.tasks) !== JSON.stringify(cached.tasks)) usage.dirty = true;
  fc.childReceipts = next;
  return next;
}

async function readExecutionParents(usage, files) {
  const memo = (usage._agyReceiptFiles ||= new Map());
  const edges = new Map();
  for (const [parent, fc] of files) {
    const { steps, tasks } = await parentReceipts(usage, fc, memo);
    for (const [child, state] of [...tasks, ...steps]) {
      if (child === parent || !files.has(child)) continue;
      const previous = edges.get(child);
      if (!edges.has(child)) edges.set(child, { parent, state });
      else if (previous?.parent !== parent) edges.set(child, null);
      else previous.state = mergeState(previous.state, state);
    }
  }
  return edges;
}

async function dbSignature(dbPath) {
  const stats = await Promise.all([dbPath, `${dbPath}-wal`].map((p) => fs.promises.stat(p).catch(() => null)));
  return stats[0] ? stats.map((st) => (st ? `${st.size}:${st.mtimeMs}` : "-")).join("/") : "";
}

// Re-query only when the database (or its WAL) or the asked session set changes.
async function readSummaries(sids, homeDir, cache = null) {
  const list = [...new Set([...sids].filter((sid) => SID_RE.test(sid)))].sort();
  if (!list.length) return new Map();
  const dbPaths = antigravitySummaryDbPaths({ homeDir });
  const key = [list.join(","), ...(await Promise.all(dbPaths.map(dbSignature)))].join("|");
  if (cache?._agySummaries?.key === key) return cache._agySummaries.rows;
  const out = new Map();
  const where = ` FROM conversation_summaries WHERE conversation_id IN (${list.map((sid) => "'" + sid + "'").join(",")})`;
  const base = "SELECT conversation_id, workspace_uris, project_id";
  for (const dbPath of dbPaths) {
    if (!fs.existsSync(dbPath)) continue;
    const columns = await querySqliteRows(dbPath, "PRAGMA table_info(conversation_summaries)");
    const names = new Set(columns.map((r) => r.name));
    const extra = ["title", "parent_conversation_id", "nesting_depth"].filter((col) => names.has(col));
    for (const row of await querySqliteRows(dbPath, base + extra.map((col) => ", " + col).join("") + where)) {
      if (!out.has(row.conversation_id)) out.set(row.conversation_id, row);
    }
  }
  if (cache) cache._agySummaries = { key, rows: out };
  return out;
}

function workspaceOf(row) {
  if (!row) return undefined;
  const folders = parseWorkspaceUris(row.workspace_uris);
  if (folders.length === 1) return folders[0];
  if (folders.length > 1) return folders.find((f) => {
    try { return fs.statSync(f).isDirectory(); } catch { return false; }
  }) || folders[0];
  return row.project_id === OUTSIDE_OF_PROJECT ? "" : undefined;
}

/** @param {any} sids @param {{ homeDir?: string }} [opts] */
export async function readAntigravityWorkspaces(sids, { homeDir = os.homedir() } = {}) {
  return new Map(/** @type {Array<[string, any]>} */ ([...await readSummaries(sids, homeDir)].map(([sid, row]) => [sid, workspaceOf(row)]).filter(([, folder]) => folder)));
}

export function applyAntigravityWorkspaces(usage, workspaces, touched = new Set()) {
  if (!workspaces?.size) return 0;
  let changed = 0;
  for (const fc of usage.files.values()) {
    if (fc.agent !== "antigravity" || fc.remoteHost || !workspaces.has(fc.sid)) continue;
    const raw = workspaces.get(fc.sid);
    const folder = sessionProjectRoot(usage.settings, { cwd: raw });
    if (fc.cwd !== folder) { changed++; fc.cwd = folder; }
    fc.cwdFromPrompt = false;
    const project = projectName(folder);
    for (const [key, day] of fc.days) {
      const session = day.sess.get(fc.sid);
      if (session && (session.cwd !== folder || session.proj !== project)) {
        session.cwd = folder;
        session.proj = project;
        touched.add(key);
        changed++;
      }
    }
    for (const v of fc.lives?.values() || [fc.live]) if (v?.sid === fc.sid) v.cwd = folder;
    for (const m of fc.msgs.values()) if (m.sid === fc.sid) m.proj = project;
    const meta = usage.meta.get(fc.sid);
    if (meta?.agent === "antigravity" && !meta.remoteHost) meta.cwd = folder;
  }
  if (changed) usage.dirty = true;
  return changed;
}

/** @param {any} usage @param {{ homeDir?: string, touched?: Set<any> }} [opts] */
export async function readAntigravitySessionContext(usage, { homeDir, touched = new Set() } = {}) {
  const files = new Map([...usage.files.values()]
    .filter((fc) => fc.agent === "antigravity" && !fc.remoteHost && SID_RE.test(fc.sid))
    .map((fc) => [fc.sid, fc]));
  if (!files.size) return 0;
  const [rows, receipts] = await Promise.all([readSummaries(files.keys(), homeDir, usage), readExecutionParents(usage, files)]);
  const parents = new Map();
  const workspaces = new Map();
  for (const [sid, fc] of files) {
    const row = rows.get(sid);
    if (row?.title && !usage._agyAnnSids?.has(sid) && typeof usage.noteClientTitle === "function") {
      usage.noteClientTitle(sid, row.title, { fc });
    }
    const native = row?.parent_conversation_id;
    const parent = (SID_RE.test(native || "") && native !== sid ? native : "") || receipts.get(sid)?.parent || fc.parentSid;
    if (parent && parent !== sid) parents.set(sid, parent);
    const folder = workspaceOf(row);
    if (folder !== undefined) workspaces.set(sid, folder);
  }
  for (const [sid, fc] of files) {
    const parentSid = parents.get(sid);
    if (!parentSid && !(rows.get(sid)?.nesting_depth > 0)) continue;
    let root = parentSid;
    const seen = new Set([sid]);
    while (root && !seen.has(root) && parents.has(root)) {
      seen.add(root);
      root = parents.get(root);
    }
    if (seen.has(root)) continue;
    const folder = workspaces.get(root) || files.get(root)?.cwd;
    if (!workspaces.get(sid) && folder && folder !== "~") workspaces.set(sid, folder);
    if (fc.parentSid !== parentSid || !fc.isSubagent) {
      usage.dirty = true;
      for (const day of fc.days.keys()) touched.add(day);
    }
    fc.parentSid = parentSid || "";
    fc.isSubagent = true;
    const receipt = receipts.get(sid);
    usage.noteMeta(fc, sid, {
      parentSid: fc.parentSid, isSubagent: true,
      ...(receipt?.parent === fc.parentSid ? { executionState: receipt.state } : {}),
    });
  }
  return applyAntigravityWorkspaces(usage, workspaces, touched);
}

/**
 * Discover user-opened Antigravity project workspaces from plaintext conversation_summaries.db
 * and Antigravity IDE's recentlyOpenedPathsList (excluding default-cli-project and outside-of-project).
 */
export async function discoverAntigravityProjects({ homeDir = os.homedir(), platform = process.platform, env = process.env } = {}) {
  const out = [];
  for (const dbPath of antigravitySummaryDbPaths({ homeDir })) {
    if (!fs.existsSync(dbPath)) continue;
    try {
      const rows = await querySqliteRows(
        dbPath,
        "SELECT DISTINCT workspace_uris, project_id FROM conversation_summaries WHERE project_id != '' AND project_id != 'outside-of-project' AND project_id != 'default-cli-project' AND workspace_uris != ''",
      );
      for (const row of rows) {
        if (!SID_RE.test(String(row?.project_id || "").trim())) continue;
        for (const cwd of parseWorkspaceUris(row.workspace_uris)) {
          out.push({ cwd, name: "", agent: "antigravity" });
        }
      }
    } catch { /* ignore unreadable summary DB */ }
  }
  const stateDb = path.join(osUserDataDir({ homeDir, platform, env }), "Antigravity", "User", "globalStorage", "state.vscdb");
  if (fs.existsSync(stateDb)) {
    try {
      const rows = await querySqliteRows(stateDb, "SELECT value FROM ItemTable WHERE key = 'history.recentlyOpenedPathsList'");
      for (const row of rows) {
        let parsed;
        try { parsed = JSON.parse(String(row?.value || "")); } catch { continue; }
        for (const entry of Array.isArray(parsed?.entries) ? parsed.entries : []) {
          const uri = String(entry?.folderUri || "").trim();
          if (!/^file:\/\//i.test(uri)) continue;
          const cwd = normalizeFsPath(uri).replace(/\/+$/, "");
          if (cwd) out.push({ cwd, name: "", agent: "antigravity" });
        }
      }
    } catch { /* ignore unreadable state.vscdb */ }
  }
  return out;
}
