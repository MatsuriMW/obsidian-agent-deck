// Host-layer lazy timeline collector for Project Task Board Time Texture & search projection.
// Collects in-memory /btw side-questions and mtime-fingerprinted confirmed Dream memories
// under fail-closed privacy (private: true / excludedDirs) and status: proposed isolation.

import { resolveDataPaths } from "../data-paths.js";
import { t } from "../i18n.js";
import { sameFolder } from "../infra/platform.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import {
  createPathExclusion,
  isMemoryCurrent,
  isPrivateFrontmatter,
  isProposedMemory,
  memoryProjectKey,
  normalizeProjectKey,
} from "../core/memory-query-core.js";
import { resolveSessionDisplayTitle } from "../core/session-title-core.js";
import { resolveMemoryTimestamp } from "../core/task-timestamp-policy.js";
import { isMemoryEntryFile, parseMemoryFile, projectMemoryRevisions } from "../memory-store.js";
import { projectKey, sessionProjectResolver } from "../projects/folders.js";
import { redactSecrets } from "../security.js";
import { vaultEntry } from "./host-bridge.js";
import { normalizeProjectRoot, sessionProjectName } from "./session-paths.js";

const GENERIC_SECRET_RE = /((?:password|passwd|secret|token|api_?key)\s*[:=]\s*["']?)[A-Za-z0-9._~+/=-]{16,}/gi;
const NOTE_BTW_RE = /^💡\s*(?:旁问|Side Q)[：:]\s*(.+)$/u;

function normKey(text) {
  return String(text || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function scrubLine(text, maxLen = 200) {
  const clean = redactSecrets(String(text || ""))
    .replace(GENERIC_SECRET_RE, "$1[REDACTED]")
    .replace(/\s+/g, " ")
    .trim();
  const chars = [...clean];
  return maxLen > 0 && chars.length > maxLen ? `${chars.slice(0, maxLen - 1).join("").trimEnd()}…` : clean;
}

function stripWikiTarget(raw = "") {
  return String(raw || "")
    .replace(/^\[\[|\]\]$/g, "")
    .split("|")[0]
    .split("#")[0]
    .replace(/\\/g, "/")
    .replace(/\.md$/i, "")
    .trim()
    .toLowerCase();
}

function matchesProjectMeta(project, { dispatchRoot = "", projectName = "", fallbackName = "" } = {}) {
  if (!project) return false;
  if (project.isAll) return true;
  const cwdRoot = normalizeProjectRoot(project.cwd || "");
  const nameKey = projectKey(project.name || "");
  if (dispatchRoot && project.cwd) {
    return sameFolder(dispatchRoot, cwdRoot || project.cwd);
  }
  return Boolean(nameKey && projectKey(projectName || fallbackName) === nameKey);
}

function collectInMemoryBtw(plugin, project, { projects = [], tasks = [] } = {}) {
  const ctx = resolveKernelContext(plugin);
  const settings = ctx.host?.settings || {};
  const trk = ctx.tracking;
  const usage = trk?.usage;
  const autoTitles = settings.menuBarAutoTitles || null;
  const agentOn = (id) => (typeof trk?.agentEnabled === "function" ? trk.agentEnabled(id) : true);
  const resolve = sessionProjectResolver(settings, usage?.clientProjectFolders?.());
  const projectByNameKey = new Map();
  for (const p of projects || []) {
    const k = projectKey(p?.name || "");
    if (k && !projectByNameKey.has(k)) projectByNameKey.set(k, p);
  }

  const out = [];
  const seen = new Set();
  const pushBtw = (item) => {
    const ask = scrubLine(item.ask, 220);
    if (!ask) return;
    const dedupe = `${item.agent || ""}:${item.sid || item.sourcePath || ""}:${normKey(ask)}`;
    if (seen.has(dedupe)) return;
    seen.add(dedupe);
    if (item.parentSid) seen.add(`${item.agent || ""}:${item.parentSid}:${normKey(ask)}`);
    out.push({ ...item, ask, title: ask });
  };

  if (usage?.meta && typeof usage.meta.values === "function") {
    for (const m of usage.meta.values()) {
      if (!m?.sid || m.remoteHost || !agentOn(m.agent)) continue;
      if (usage.delegatedOwnerOf?.(m.sid, m.agent)) continue;
      const isSide = Boolean(usage.isSideQuestionSession?.(m.sid) || m.isSideQuestion);
      if (m.isSubagent && !isSide) continue;
      const rounds = Array.isArray(m.rounds) ? m.rounds : [];
      if (!rounds.length) continue;

      const parentSid = String(m.sideParentSid || m.parentSid || "");
      const parentMeta = parentSid ? usage.meta.get(parentSid) || null : null;
      const resolved = resolve(m.cwd || m.assignedProject ? m : (parentMeta || m));
      const fallbackName = sessionProjectName(m.cwd || parentMeta?.cwd || "");
      if (!matchesProjectMeta(project, { ...resolved, fallbackName })) continue;

      const resolvedName = resolved.projectName || fallbackName || (project && !project.isAll ? project.name : "");
      const matchedProj = (!project?.isAll ? project : projectByNameKey.get(projectKey(resolvedName))) || null;
      const parentTitle = parentMeta
        ? resolveSessionDisplayTitle({ sid: parentSid, ...parentMeta }, { usage, meta: parentMeta, autoTitles, max: 60 })
        : "";
      const sessionTarget = parentMeta
        ? { sid: parentSid, agent: parentMeta.agent || m.agent, cwd: parentMeta.cwd || m.cwd || "", title: parentTitle }
        : { sid: m.sid, agent: m.agent, cwd: m.cwd || "", title: resolveSessionDisplayTitle(m, { usage, meta: m, autoTitles, max: 60 }) };

      for (let i = 0; i < rounds.length; i += 1) {
        const r = rounds[i];
        if (!r?.ask || (!r.isBtw && !isSide)) continue;
        const at = Number(r.at || m.lastAt || 0);
        const said = scrubLine(r.summary || r.said || "", 200);
        pushBtw({
          key: `btw:${m.agent || ""}:${m.sid}:R${Number(r.n) || (i + 1)}`,
          kind: "btw",
          layer: "btw",
          ask: r.ask,
          said,
          detail: said || (parentTitle ? `${t("母会话")}：${parentTitle}` : ""),
          agent: m.agent || "",
          sid: m.sid,
          parentSid,
          parentTitle,
          projectId: matchedProj?.id || "",
          projectName: matchedProj?.name || resolvedName,
          sourcePath: "",
          taskKey: "",
          session: sessionTarget,
          tone: "btw",
          colorTone: "btw",
          stateLabel: "/btw",
          ts: at,
          eventTs: at,
          tsPrecision: at > 0 ? "exact" : "none",
          tsSource: at > 0 ? "btw" : "none",
          day: "",
        });
      }
    }
  }

  for (const fc of usage?.files?.values?.() || []) {
    if (!Array.isArray(fc?.sideBtw) || !fc.sideBtw.length || !agentOn(fc.agent)) continue;
    const fileSid = String(fc.sid || "");
    const fm = fileSid ? usage.meta?.get?.(fileSid) : null;
    for (let i = 0; i < fc.sideBtw.length; i += 1) {
      const sb = fc.sideBtw[i];
      if (!sb?.ask) continue;
      const effSid = String(sb.sid || fileSid);
      const parentSid = String(sb.parentSid || fc.parentSid || fm?.sideParentSid || fm?.parentSid || fileSid);
      const effMeta = (effSid ? usage.meta?.get?.(effSid) : null) || fm;
      const parentMeta = parentSid ? usage.meta?.get?.(parentSid) : null;
      if (effMeta?.remoteHost || parentMeta?.remoteHost) continue;
      const resolved = resolve(effMeta || parentMeta || { cwd: fc.cwd || "" });
      const fallbackName = sessionProjectName(effMeta?.cwd || parentMeta?.cwd || fc.cwd || "");
      if (!matchesProjectMeta(project, { ...resolved, fallbackName })) continue;

      const at = Number(sb.at || effMeta?.lastAt || 0);
      const resolvedName = resolved.projectName || fallbackName || (project && !project.isAll ? project.name : "");
      const matchedProj = (!project?.isAll ? project : projectByNameKey.get(projectKey(resolvedName))) || null;
      const said = scrubLine(sb.said || "", 200);
      const targetSid = parentSid || effSid;
      pushBtw({
        key: `btw:${fc.agent || ""}:${effSid || "side"}:B${i + 1}`,
        kind: "btw",
        layer: "btw",
        ask: sb.ask,
        said,
        detail: said,
        agent: fc.agent || "",
        sid: effSid,
        parentSid,
        parentTitle: "",
        projectId: matchedProj?.id || "",
        projectName: matchedProj?.name || resolvedName,
        sourcePath: "",
        taskKey: "",
        session: targetSid ? { sid: targetSid, agent: fc.agent || "", cwd: effMeta?.cwd || parentMeta?.cwd || fc.cwd || "" } : null,
        tone: "btw",
        colorTone: "btw",
        stateLabel: "/btw",
        ts: at,
        eventTs: at,
        tsPrecision: at > 0 ? "exact" : "none",
        tsSource: at > 0 ? "btw" : "none",
        day: "",
      });
    }
  }

  // Note-recorded `💡 旁问：` lines on tasks (cross-platform, works on mobile too).
  for (const task of tasks || []) {
    if (!Array.isArray(task?.recordLines) || !task.recordLines.length) continue;
    for (let i = 0; i < task.recordLines.length; i += 1) {
      const m = NOTE_BTW_RE.exec(String(task.recordLines[i] || "").trim());
      if (!m || !m[1]) continue;
      const ts = Number(task.eventTs ?? task.sortTs) || 0;
      const precision = task.tsPrecision || (ts > 0 ? "day" : "none");
      pushBtw({
        key: `btw:note:${task.key}:${i}`,
        kind: "btw",
        layer: "btw",
        ask: m[1],
        said: "",
        detail: task.title || "",
        agent: task.agent || "",
        sid: task.sid || "",
        parentSid: "",
        parentTitle: task.title || "",
        projectId: task.projectId || "",
        projectName: task.projectName || (!project?.isAll ? project?.name || "" : ""),
        sourcePath: task.sourcePath || "",
        taskKey: task.key || "",
        session: task.session || null,
        tone: "btw",
        colorTone: "btw",
        stateLabel: "/btw",
        ts: precision === "none" ? 0 : ts,
        eventTs: precision === "none" ? 0 : ts,
        tsPrecision: precision,
        tsSource: task.tsSource || "none",
        day: task.day || "",
      });
    }
  }

  return out;
}

function listMemoryFiles(app, memDir, isExcluded) {
  const vault = app?.vault;
  if (!vault || !memDir) return [];
  const normDir = String(memDir).replace(/\\/g, "/").replace(/^\/+|\/+$/g, "");
  if (!normDir) return [];
  const folder = vaultEntry(vault, normDir);
  let candidates = [];
  if (Array.isArray(folder?.children)) {
    candidates = folder.children;
  } else if (typeof vault.getMarkdownFiles === "function") {
    const prefix = `${normDir}/`;
    candidates = vault.getMarkdownFiles().filter((f) => {
      const p = String(f?.path || "").replace(/\\/g, "/");
      return p.startsWith(prefix) && !p.slice(prefix.length).includes("/");
    });
  }
  const out = [];
  for (const file of candidates) {
    const p = String(file?.path || "").replace(/\\/g, "/");
    if (!p || !isMemoryEntryFile(p)) continue;
    if (isExcluded(p)) continue;
    out.push(file);
  }
  return out.sort((a, b) => String(a.path || "").localeCompare(String(b.path || "")));
}

function memoryMatchesProject(entry, project) {
  if (!project) return false;
  if (project.isAll) return true;
  const targetKey = normalizeProjectKey(project.name || "");
  const entryKey = memoryProjectKey(entry);
  if (entryKey) return Boolean(targetKey && entryKey === targetKey);

  const notePaths = new Set();
  const noteBases = new Set();
  for (const raw of [...(project.notePaths || []), project.notePath].filter(Boolean)) {
    const norm = stripWikiTarget(raw);
    if (!norm) continue;
    notePaths.add(norm);
    const base = norm.split("/").pop();
    if (base) noteBases.add(base);
  }
  if (!notePaths.size) return false;
  for (const rawLink of [...(entry.sourceNotes || []), ...(entry.sources || [])]) {
    const target = stripWikiTarget(rawLink);
    if (!target) continue;
    if (notePaths.has(target) || noteBases.has(target.split("/").pop())) return true;
  }
  return false;
}

/**
 * Stateful collector with mtime+size fingerprint caching for confirmed Dream memories.
 */
export class ProjectTimelineCollector {
  constructor(plugin) {
    this.plugin = plugin;
    this._memoryCache = { sig: "", entries: [] };
  }

  invalidate() {
    this._memoryCache = { sig: "", entries: [] };
  }

  dispose() {
    this.invalidate();
  }

  async _loadConfirmedMemories(nowMs) {
    const ctx = resolveKernelContext(this.plugin);
    const app = ctx.host?.app;
    const settings = ctx.host?.settings || {};
    const vault = app?.vault;
    if (!vault) return [];
    const memDir = ctx.memory?.dreaming?.dir || resolveDataPaths(settings).memoryDir;
    const excludedDirs = settings.delegate?.excludedDirs;
    const isExcluded = createPathExclusion(excludedDirs);
    const files = listMemoryFiles(app, memDir, isExcluded);
    const mc = app?.metadataCache;
    const sigParts = [
      memDir,
      JSON.stringify(excludedDirs || []),
      ...files.map((f) => `${f.path}:${f.stat?.mtime ?? ""}:${f.stat?.size ?? ""}:${mc?.getFileCache?.(f)?.frontmatter?.private === true ? 1 : 0}`),
    ];
    const sig = sigParts.join("|");

    let parsedEntries;
    if (this._memoryCache.sig === sig) {
      parsedEntries = this._memoryCache.entries;
    } else {
      const rawParsed = [];
      for (const file of files) {
        if (mc?.getFileCache?.(file)?.frontmatter?.private === true) continue;
        try {
          const text = typeof vault.cachedRead === "function"
            ? await vault.cachedRead(file)
            : await vault.read?.(file);
          if (typeof text !== "string" || !text.trim()) continue;
          if (isPrivateFrontmatter(text)) continue;
          const parsed = parseMemoryFile(text);
          if (!parsed || parsed.private === true) continue;
          rawParsed.push({ ...parsed, path: file.path });
        } catch { /* skip unreadable memory file */ }
      }
      parsedEntries = projectMemoryRevisions(rawParsed);
      this._memoryCache = { sig, entries: parsedEntries };
    }

    return parsedEntries.filter((entry) => (
      entry
      && entry.private !== true
      && !isExcluded(entry.path)
      && !isProposedMemory(entry)
      && isMemoryCurrent(entry, { includeProposed: false, nowMs })
    ));
  }

  /**
   * Lazily collect `/btw` side-questions and confirmed Dream memories for a project scope.
   * Skips completely when `rulerMode === "status"` and `searchQuery` is blank.
   */
  async collect(project, {
    projects = [],
    tasks = [],
    rulerMode = "status",
    searchQuery = "",
    includeBtw = true,
    includeMemories = true,
    now = Date.now(),
  } = {}) {
    if (!project || (rulerMode === "status" && !String(searchQuery || "").trim())) {
      return { skipped: true, btw: [], memories: [] };
    }
    const btw = includeBtw ? collectInMemoryBtw(this.plugin, project, { projects, tasks }) : [];
    const memories = [];
    if (includeMemories) {
      const confirmed = await this._loadConfirmedMemories(now);
      for (const entry of confirmed) {
        if (!memoryMatchesProject(entry, project)) continue;
        const tsInfo = resolveMemoryTimestamp(entry);
        const title = scrubLine(entry.text || entry.title || entry.path.split("/").pop().replace(/\.md$/i, ""), 180);
        memories.push({
          key: `memory:${entry.id || entry.path}`,
          kind: "memory",
          layer: "memories",
          title,
          text: entry.text || "",
          detail: scrubLine(entry.description || "", 180),
          description: entry.description || "",
          tags: Array.isArray(entry.tags) ? entry.tags : [],
          concepts: Array.isArray(entry.concepts) ? entry.concepts : [],
          memoryKind: entry.kind || "",
          projectId: !project.isAll ? project.id : "",
          projectName: entry.project || (!project.isAll ? project.name : ""),
          sourcePath: entry.path,
          tone: "memory",
          colorTone: "memory",
          stateLabel: t("记忆"),
          ts: tsInfo.eventTs,
          eventTs: tsInfo.eventTs,
          tsPrecision: tsInfo.tsPrecision,
          tsSource: tsInfo.tsSource,
          day: tsInfo.day,
        });
      }
    }
    return { skipped: false, btw, memories };
  }
}
