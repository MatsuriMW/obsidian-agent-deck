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
import { normalizeFsPath } from "../platform.js";
import { querySqliteRows } from "../sqlite.js";
import { projectName } from "../session-paths.js";
import { registeredProjectRoot } from "../project-folders.js";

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

async function readExecutionParents(files) {
  const edges = new Map();
  for (const [parent, fc] of files) {
    const root = path.resolve(path.dirname(fc.path), "..");
    if (path.basename(root) !== ".system_generated") continue;
    for (const dir of ["tasks", "steps"]) {
      const entries = await fs.promises.readdir(path.join(root, dir)).catch(() => []);
      for (const name of entries) {
        if (!(dir === "tasks" ? /^task-\d+\.log$/ : /^\d+$/).test(name)) continue;
        const file = path.join(root, dir, name, ...(dir === "steps" ? ["output.txt"] : []));
        const stat = await fs.promises.stat(file).catch(() => null);
        if (!stat?.isFile() || stat.size > 8 * 1024 * 1024) continue;
        const raw = await fs.promises.readFile(file, "utf8").catch(() => "");
        for (const [, state, child] of raw.matchAll(RECEIPT)) {
          if (child !== parent && files.has(child)) {
            const previous = edges.get(child);
            if (!edges.has(child)) edges.set(child, { parent, state });
            else if (previous?.parent !== parent) edges.set(child, null);
            else if (state === "done" || (state === "error" && previous.state === "running")) previous.state = state;
          }
        }
      }
    }
  }
  return edges;
}

async function readSummaries(sids, homeDir) {
  const out = new Map();
  const list = [...new Set([...sids].filter((sid) => SID_RE.test(sid)))];
  if (!list.length) return out;
  const where = ` FROM conversation_summaries WHERE conversation_id IN (${list.map((sid) => "'" + sid + "'").join(",")})`;
  const base = "SELECT conversation_id, workspace_uris, project_id";
  for (const dbPath of antigravitySummaryDbPaths({ homeDir })) {
    if (!fs.existsSync(dbPath)) continue;
    const columns = await querySqliteRows(dbPath, "PRAGMA table_info(conversation_summaries)");
    const names = new Set(columns.map((r) => r.name));
    const extra = ["parent_conversation_id", "nesting_depth"].filter((key) => names.has(key));
    for (const row of await querySqliteRows(dbPath, base + extra.map((key) => ", " + key).join("") + where)) {
      if (!out.has(row.conversation_id)) out.set(row.conversation_id, row);
    }
  }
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

export async function readAntigravityWorkspaces(sids, { homeDir = os.homedir() } = {}) {
  return new Map([...await readSummaries(sids, homeDir)].map(([sid, row]) => [sid, workspaceOf(row)]).filter(([, folder]) => folder));
}

export function applyAntigravityWorkspaces(usage, workspaces, touched = new Set()) {
  if (!workspaces?.size) return 0;
  let changed = 0;
  for (const fc of usage.files.values()) {
    if (fc.agent !== "antigravity" || fc.remoteHost || !workspaces.has(fc.sid)) continue;
    const raw = workspaces.get(fc.sid);
    const folder = registeredProjectRoot(usage.settings, raw) || raw;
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

export async function readAntigravitySessionContext(usage, { homeDir, touched = new Set() } = {}) {
  const files = new Map([...usage.files.values()]
    .filter((fc) => fc.agent === "antigravity" && !fc.remoteHost && SID_RE.test(fc.sid))
    .map((fc) => [fc.sid, fc]));
  if (!files.size) return 0;
  const [rows, receipts] = await Promise.all([readSummaries(files.keys(), homeDir), readExecutionParents(files)]);
  const parents = new Map();
  const workspaces = new Map();
  for (const [sid, fc] of files) {
    const row = rows.get(sid);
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
