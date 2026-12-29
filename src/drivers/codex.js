// Codex CLI & Desktop vertical driver (JSONL + state SQLite).

import fs from "fs";
import path from "path";
import os from "os";
import { AGENTS } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { expandHome, isPathInsideDir, normalizeProjectFolder, stripBom } from "../infra/platform.js";
import { querySqliteRows, querySqliteRowsStrict } from "../infra/sqlite.js";
import { ingestCodexLine } from "../tracking/agent-ingestors.js";
import { createJsonlDriver } from "./driver-contract.js";
import {
  discoverJsonlFiles,
  discoverJsonlFilesAsync,
  makeJsonlParser,
  parseStandardJsonlConversation,
} from "./jsonl-helpers.js";

const membershipCache = new WeakMap();

function codexHomeDir(homeDir = os.homedir(), env = process.env) {
  return env.CODEX_HOME ? expandHome(env.CODEX_HOME, homeDir) : path.join(homeDir, ".codex");
}

function codexSessionDirs({ homeDir = os.homedir(), env = process.env } = {}) {
  const root = codexHomeDir(homeDir, env);
  return [path.join(root, "sessions"), path.join(root, "archived_sessions")];
}

// Desktop project membership can move while the thread keeps its original cwd.
export async function refreshCodexMembership(usage, touched, codex = codexHomeDir(), { force = false } = {}) {
  const db = path.join(codex, ".codex-global-state.sqlite");
  if (!fs.existsSync(db)) return;
  try {
    const stat = (file) => { const s = fs.statSync(file, { throwIfNoEntry: false }); return s ? s.mtimeMs + ":" + s.size : ""; };
    const stamp = stat(db) + "/" + stat(db + "-wal");
    const cached = membershipCache.get(usage);
    if (!force && cached && cached.codex === codex && cached.stamp === stamp && usage.meta.size === cached.metaSize && (!touched || touched.size === 0)) {
      return;
    }
    let assignments = cached?.assignments;
    if (force || !cached || cached.codex !== codex || cached.stamp !== stamp) {
      const rows = await querySqliteRowsStrict(db, "SELECT key,value FROM settings WHERE key IN ('thread-project-assignments','local-projects')");
      const settings = Object.fromEntries(rows.map(r => [r.key, JSON.parse(r.value)]));
      const projects = settings["local-projects"] || {};
      assignments = new Map();
      for (const [sid, a] of Object.entries(settings["thread-project-assignments"] || {})) {
        const p = a?.projectKind === "local" && projects[a.projectId];
        const roots = Array.isArray(p?.rootPaths) ? p.rootPaths.map(normalizeProjectFolder).filter(Boolean) : [];
        const name = typeof p?.name === "string" ? p.name.replace(/[\r\n]+/g, " ").trim() : "";
        if (name && roots.length) assignments.set(sid, { name, roots });
      }
    }
    const changed = new Set();
    for (const [sid, m] of usage.meta) {
      if (m.agent !== "codex" || m.remoteHost) continue;
      const entry = assignments.get(sid);
      const next = entry ? {
        name: entry.name,
        root: (entry.roots.length > 1 && m.cwd && entry.roots
          .filter((r) => isPathInsideDir(m.cwd, r, { allowSame: true }))
          .sort((a, b) => b.length - a.length)[0]) || entry.roots[0],
      } : null;
      if (next?.name === m.assignedProject?.name && next?.root === m.assignedProject?.root) continue;
      if (next) m.assignedProject = next;
      else delete m.assignedProject;
      changed.add(sid);
    }
    membershipCache.set(usage, { stamp, codex, assignments, metaSize: usage.meta.size });
    if (changed.size) {
      usage.dirty = true;
      for (const fc of usage.files?.values?.() || []) if (fc.agent === "codex" && changed.has(fc.sid))
        for (const day of fc.days.keys()) touched?.add?.(day);
    }
  } catch { /* An unavailable desktop database must not interrupt transcript scanning. */ }
}

/** Discover user-added local projects from Codex Desktop plaintext state. */
export async function discoverCodexProjects({ homeDir = os.homedir(), env = process.env } = {}) {
  const db = path.join(codexHomeDir(homeDir, env), ".codex-global-state.sqlite");
  if (!fs.existsSync(db)) return [];
  try {
    const rows = await querySqliteRows(
      db,
      "SELECT key,value FROM settings WHERE key IN ('local-projects','project-order','electron-saved-workspace-roots')",
    );
    const settings = {};
    for (const r of rows) {
      try { settings[r.key] = JSON.parse(stripBom(r.value)); } catch { /* skip malformed row */ }
    }
    const localProjects = settings["local-projects"] && typeof settings["local-projects"] === "object"
      ? settings["local-projects"]
      : {};
    const projectOrder = Array.isArray(settings["project-order"]) ? settings["project-order"] : null;
    const out = [];
    for (const [id, p] of Object.entries(localProjects)) {
      const name = typeof p?.name === "string" ? p.name.replace(/[\r\n]+/g, " ").trim() : "";
      if (id.startsWith("local-") && name === "New project" && projectOrder?.length && !projectOrder.includes(id)) {
        continue;
      }
      const roots = Array.isArray(p?.rootPaths) ? p.rootPaths : [];
      for (const rootPath of roots) {
        if (typeof rootPath === "string" && rootPath.trim()) {
          out.push({ cwd: rootPath, name, agent: "codex" });
        }
      }
    }
    const savedRoots = settings["electron-saved-workspace-roots"];
    if (Array.isArray(savedRoots)) {
      for (const rootPath of savedRoots) {
        if (typeof rootPath === "string" && rootPath.trim()) {
          out.push({ cwd: rootPath, name: "", agent: "codex" });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

export const codexDriver = createJsonlDriver({
  id: "codex",
  meta: AGENTS.codex,
  capabilities: getAgentCapability("codex"),
  detection: {
    spec: ({ homeDir = os.homedir(), platform = process.platform, env = process.env, appDirs = [] } = {}) => ({
      binNames: ["codex"],
      binPaths: [
        ...appDirs.map((d) => path.join(d, "Codex.app", "Contents", "Resources", "codex")),
        path.join(homeDir, ".local", "bin", "codex"),
        path.join(homeDir, ".npm-global", "bin", "codex"),
        path.join(homeDir, ".bun", "bin", "codex"),
      ],
      apps: platform === "win32" ? ["Codex/Codex.exe", "OpenAI/Codex/Codex.exe"] : ["Codex.app"],
      dataPaths: [codexHomeDir(homeDir, env)],
    }),
  },
  discovery: {
    dataDirs: (opts = {}) => codexSessionDirs(opts),
    discover: (opts = {}) => discoverJsonlFiles(codexSessionDirs(opts), { depth: 5 }),
    discoverAsync: (opts = {}) => discoverJsonlFilesAsync(codexSessionDirs(opts), { depth: 5 }),
  },
  stream: {
    roots: codexSessionDirs,
    walkDepth: 5,
    ignoreFiles: ["session_index.jsonl"],
  },
  parser: {
    parseSession: makeJsonlParser("codex", ingestCodexLine),
  },
  conversation: {
    fromSource: (source) => parseStandardJsonlConversation("codex", source),
  },
  postScan: ({ usage, touched }) => refreshCodexMembership(usage, touched),
  projects: {
    discover: discoverCodexProjects,
  },
});
