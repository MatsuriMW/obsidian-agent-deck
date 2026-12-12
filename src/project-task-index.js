// On-demand, in-memory projection of project tasks. Markdown remains the source of truth.
import { dayKeyToday, isDelegatedSession, journalPath } from "./constants.js";
import { listJournalDays } from "./daily-worklog.js";
import { readJournalLayout } from "./journal-layout.js";
import { projectFolderEntries, projectKey } from "./project-folders.js";
import { isPathExcluded, isPrivateFrontmatter } from "./memory-query-core.js";
import { isMarkdownView, readObsidianTasksStatuses } from "./host-bridge.js";
import { updateNote } from "./note-updates.js";
import { detectEol, normalizeEol, normalizeProjectFolder, pathKey, restoreEol } from "./platform.js";
import { parseFrontmatterBlock } from "./outline.js";
import { normalizeProjectRoot, sessionProjectIdentity, sessionProjectName } from "./session-paths.js";
import { buildProjectFolderTree } from "./session-groups.js";
import {
  appendProjectLogIndexEntry,
  appendProjectTodoToText,
  buildExternalSessionCards,
  buildProjectLogNoteTemplate,
  collectProjectTasks,
  enrichProjectBoardTasks,
  extractDayFromNotePath,
  parseProjectTaskSource,
  resolveProjectLogFolder,
} from "./project-task-model.js";
import { applyStatusChoice, locateStatusTask } from "./task-status.js";
import { serializeNote } from "./note-updates.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { KERNEL_EVENTS } from "./kernel/event-bus.js";
import { t } from "./i18n.js";

// Generated copies are not task owners. Planned tasks and done/ archives remain eligible.
const GENERATED_DIRS = [
  "Agent Deck/派发",
  "Agent Deck/Answers",
  "Agent Deck/交接",
  "Agent Deck/工作日志",
  "Agent Deck/locales",
  "Agent Deck/记忆",
  "Agent Deck/共享记忆",
];
const STATUS_CHOICES = new Set(["TODO", "todo4AI", "DOING", "TOREVIEW", "NEEDOK", "DONE", "PAUSED", "CANCELLED"]);
const MAX_JOURNAL_SCAN = 60;
const unique = (items) => [...new Set(items.filter(Boolean))];
const projectOwnsNote = (project, notePath) => project.notePath === notePath || project.notePaths?.includes(notePath);
const dirOfNote = (notePath = "") => {
  const s = String(notePath || "").replace(/\\/g, "/");
  const idx = s.lastIndexOf("/");
  return idx > 0 ? s.slice(0, idx) : "";
};
const baseNoExt = (notePath = "") => String(notePath || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");
const fileInDir = (notePath = "", dir = "") => Boolean(dir && String(notePath || "").replace(/\\/g, "/").startsWith(`${dir}/`));
function matchDirProject(notePath, projects) {
  let bestLen = 0;
  let owners = [];
  for (const p of projects) {
    for (const dir of p.projectDirs || []) {
      if (!fileInDir(notePath, dir)) continue;
      if (dir.length > bestLen) { bestLen = dir.length; owners = [p.id]; }
      else if (dir.length === bestLen && !owners.includes(p.id)) owners.push(p.id);
    }
  }
  return owners.length === 1 ? owners : [];
}
const rootKeyOf = (dir) => {
  const norm = normalizeProjectFolder(dir);
  if (!norm) return "";
  return pathKey(normalizeProjectRoot(norm) || norm);
};

function projectMetadata(raw) {
  // The shared lightweight YAML parser handles scalars/lists; strip only unquoted comments first.
  const lines = String(raw || "").replace(/\r\n/g, "\n").split("\n").map((line) => {
    let quote = "";
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (quote === '"' && ch === "\\") { i++; continue; }
      if (quote && ch === quote) {
        if (quote === "'" && line[i + 1] === "'") { i++; continue; }
        quote = "";
      } else if (!quote && (ch === "'" || ch === '"')) quote = ch;
      else if (!quote && ch === "#" && (i === 0 || /\s/.test(line[i - 1]))) return line.slice(0, i);
    }
    return line;
  });
  return parseFrontmatterBlock(lines).meta;
}

function projectForDirectory(cwd, projects) {
  const key = rootKeyOf(cwd) || pathKey(normalizeProjectFolder(cwd));
  if (!key) return [];
  const matches = projects.filter((p) => {
    const root = rootKeyOf(p.cwd) || pathKey(p.cwd);
    return root && (key === root || key.startsWith(`${root}/`));
  }).sort((a, b) => b.cwd.length - a.cwd.length);
  if (!matches.length) return [];
  const topRoot = rootKeyOf(matches[0].cwd) || pathKey(matches[0].cwd);
  const nearest = matches.filter((project) => (rootKeyOf(project.cwd) || pathKey(project.cwd)) === topRoot);
  return nearest.length === 1 ? [nearest[0].id] : [];
}

export class ProjectTaskIndex {
  constructor(plugin) {
    this.plugin = plugin;
    this.ctx = resolveKernelContext(plugin);
    this.cache = new Map();
    this.revision = 0;
    this.cleanups = [];
    this.disposed = false;
    this.fingerprint = "";
  }

  get app() { return this.ctx.host.app; }
  get settings() { return this.ctx.host.settings || {}; }

  templateFolders() {
    return [
      this.app?.internalPlugins?.plugins?.templates?.instance?.options?.folder,
      this.app?.plugins?.plugins?.["templater-obsidian"]?.settings?.templates_folder,
    ].filter((folder) => typeof folder === "string" && folder);
  }

  accepts(notePath) {
    if (!notePath || !/\.md$/i.test(notePath) || notePath.split(/[\\/]/).some((part) => part.startsWith("."))) return false;
    return !isPathExcluded(notePath, this.settings.delegate?.excludedDirs)
      && !isPathExcluded(notePath, [...GENERATED_DIRS, ...this.templateFolders()]);
  }

  _collectOpenEditors() {
    const map = new Map();
    this.app?.workspace?.iterateAllLeaves?.((leaf) => {
      const view = leaf?.view;
      if (isMarkdownView(view) && view.file?.path && (!view.getMode || view.getMode() === "source") && view.editor) {
        if (!map.has(view.file.path)) map.set(view.file.path, new Set());
        map.get(view.file.path).add(view.editor);
      }
    });
    return map;
  }

  sourceEditors(notePath, precollected = null) {
    const editors = new Set(precollected?.get(notePath) || []);
    const direct = this.ctx.host.sourceViewForPath?.(notePath);
    if (direct?.editor) editors.add(direct.editor);
    if (!precollected) {
      this.app?.workspace?.iterateAllLeaves?.((leaf) => {
        const view = leaf?.view;
        if (isMarkdownView(view) && view.file?.path === notePath && (!view.getMode || view.getMode() === "source") && view.editor) editors.add(view.editor);
      });
    }
    return [...editors];
  }

  editorText(notePath, precollected = null) {
    const texts = [...new Set(this.sourceEditors(notePath, precollected).map((editor) => editor.getValue()))];
    if (texts.length > 1) throw new Error(t("任务已变化，请重新点击状态关键词"));
    return texts.length ? texts[0] : undefined;
  }

  _allSessions() {
    const trk = this.ctx.tracking;
    const hasLive = typeof trk?.liveSessions === "function" && typeof trk?.usage?.liveSessions === "function";
    const hasRecent = typeof trk?.recentSessions === "function" && typeof trk?.usage?.sessions === "function";
    if (!hasLive && !hasRecent) return [];
    const live = hasLive ? trk.liveSessions({ hours: 24 }) : [];
    const recent = hasRecent ? trk.recentSessions({ days: 120 }) : [];
    const byKey = new Map();
    for (const s of [...recent, ...live]) {
      if (!s?.sid) continue;
      if (isDelegatedSession(trk?.usage, s.sid, s.agent)) continue;
      const key = `${s.agent || ""}:${s.sid}`;
      const prev = byKey.get(key);
      byKey.set(key, prev ? { ...prev, ...s } : s);
    }
    return [...byKey.values()];
  }

  projects() {
    const metadata = new Map();
    const openEditors = this._collectOpenEditors();
    const noteMetadata = (file) => {
      if (!file || !this.accepts(file.path)) return null;
      if (metadata.has(file.path)) return metadata.get(file.path);
      let meta = null;
      try {
        const editing = this.editorText(file.path, openEditors);
        const cached = this.app.metadataCache?.getFileCache?.(file)?.frontmatter || {};
        // Live Markdown controls project identity; privacy remains fail-closed.
        if (cached.private !== true && !isPrivateFrontmatter(editing)) {
          meta = editing === undefined ? cached : projectMetadata(editing);
          if (String(meta.private || "").toLowerCase() === "true") meta = null;
        }
      } catch { /* Conflicting editor buffers cannot identify a project safely. */ }
      metadata.set(file.path, meta);
      return meta;
    };
    const registered = projectFolderEntries(this.settings).flatMap((entry) => {
      const candidate = this.app?.metadataCache?.getFirstLinkpathDest?.(entry.name, "");
      const meta = candidate ? noteMetadata(candidate) : null;
      if (candidate && !meta) return [];
      const notePath = candidate?.path || "";
      const logFolder = typeof meta?.["log-folder"] === "string"
        ? meta["log-folder"].trim()
        : (typeof meta?.logFolder === "string" ? meta.logFolder.trim() : "");
      const projectDirFlag = String(meta?.["project-dir"] || "").toLowerCase() === "true";
      return [{ id: entry.name, name: entry.name, cwd: entry.path, notePath, notePaths: notePath ? [notePath] : [], logFolder, projectDirFlag }];
    });
    const projects = [...registered];
    const mdFiles = this.app.vault.getMarkdownFiles();
    for (const file of mdFiles) {
      const meta = noteMetadata(file);
      if (typeof meta?.type !== "string" || meta.type.trim().toLowerCase() !== "project") continue;
      const name = typeof meta["project-name"] === "string" ? meta["project-name"].trim() : "";
      const cwd = normalizeProjectFolder(meta["project-folder"] || meta.cwd || "");
      const logFolder = typeof meta["log-folder"] === "string"
        ? meta["log-folder"].trim()
        : (typeof meta.logFolder === "string" ? meta.logFolder.trim() : "");
      const projectDirFlag = String(meta["project-dir"] || "").toLowerCase() === "true";
      const cwdRoot = rootKeyOf(cwd);
      const byNote = registered.filter((project) => projectOwnsNote(project, file.path));
      const byDirectory = cwdRoot ? registered.filter((project) => rootKeyOf(project.cwd) === cwdRoot) : [];
      const existing = byNote.length === 1 ? byNote[0] : (byDirectory.length === 1 ? byDirectory[0] : null);
      if (existing) {
        if (!existing.notePaths.includes(file.path)) existing.notePaths.push(file.path);
        existing.notePath ||= file.path;
        existing.logFolder ||= logFolder;
        existing.projectDirFlag ||= projectDirFlag;
      } else {
        projects.push({ id: `note:${file.path}`, name: name || file.basename, cwd, notePath: file.path, notePaths: [file.path], logFolder, projectDirFlag });
      }
    }

    // Merge unregistered session-backed projects (discovered from live/recent sessions) without duplicating existing ones.
    const sessions = this._allSessions();
    if (sessions.length) {
      const agentEnabled = (id) => (typeof this.ctx.tracking?.agentEnabled === "function" ? this.ctx.tracking.agentEnabled(id) : true);
      const sessionTree = buildProjectFolderTree(sessions, [], {
        jobs: this.ctx.delegation?.jobs || {},
        projectFolders: {},
        agentEnabled,
      });
      for (const g of sessionTree) {
        if (g.isStandalone || g.remoteHost) continue;
        const gName = g.rawBaseName || g.name;
        const gRoot = rootKeyOf(g.cwd || g.cwds?.[0] || "");
        const dup = projects.find((p) => (gRoot && rootKeyOf(p.cwd) === gRoot) || projectKey(p.name) === projectKey(gName));
        if (dup) {
          if (!dup.cwd && g.cwd) dup.cwd = g.cwd;
          continue;
        }
        const candidate = this.app?.metadataCache?.getFirstLinkpathDest?.(gName, "");
        const meta = candidate ? noteMetadata(candidate) : null;
        if (candidate && !meta) continue;
        const notePath = candidate?.path || "";
        const logFolder = typeof meta?.["log-folder"] === "string"
          ? meta["log-folder"].trim()
          : (typeof meta?.logFolder === "string" ? meta.logFolder.trim() : "");
        const projectDirFlag = String(meta?.["project-dir"] || "").toLowerCase() === "true";
        projects.push({
          id: notePath ? `note:${notePath}` : g.id,
          name: gName,
          cwd: g.cwd || "",
          notePath,
          notePaths: notePath ? [notePath] : [],
          logFolder,
          projectDirFlag,
        });
      }
    }

    for (const p of projects) {
      const dir = dirOfNote(p.notePath);
      const dirBase = dir ? dir.split("/").pop() : "";
      const hasOtherInside = dir && projects.some((other) => other !== p && (other.notePaths || []).some((np) => dirOfNote(np) === dir || fileInDir(np, dir)));
      const matchesDirName = dir && (
        projectKey(dirBase) === projectKey(p.name)
        || projectKey(dirBase) === projectKey(baseNoExt(p.notePath))
        || p.projectDirFlag
      );
      p.exclusiveDir = !hasOtherInside && matchesDirName ? dir : "";
      const logDir = resolveProjectLogFolder(p);
      const candidateDirs = [];
      if (p.exclusiveDir) candidateDirs.push(p.exclusiveDir);
      if (logDir && (p.logFolder || mdFiles.some((f) => fileInDir(f.path, logDir)))) candidateDirs.push(logDir);
      p.logFolderPath = logDir;
      p.projectDirs = unique(candidateDirs.filter((d) => !projects.some((other) => other !== p && (other.notePaths || []).some((np) => fileInDir(np, d)))));
      delete p.projectDirFlag;
    }

    return projects;
  }

  invalidate(notePath) {
    this.revision++;
    if (notePath) this.cache.delete(notePath);
    else this.cache.clear();
  }

  start(onChange) {
    if (this.cleanups.length || this.disposed) return;
    const changed = (notePath) => { this.invalidate(notePath); onChange?.(); };
    const listen = (emitter, event, fn) => {
      if (!emitter?.on) return;
      const ref = emitter.on(event, fn);
      this.cleanups.push(() => { if (typeof ref === "function") ref(); else emitter.offref?.(ref); });
    };
    listen(this.app.vault, "create", (file) => changed(file?.path));
    listen(this.app.vault, "delete", (file) => changed(file?.path));
    listen(this.app.vault, "rename", (file, oldPath) => {
      if (oldPath) this.invalidate(oldPath);
      changed(file?.path);
    });
    listen(this.app.vault, "modify", (file) => changed(file?.path));
    listen(this.app.metadataCache, "changed", (file) => changed(file?.path));
    listen(this.app.metadataCache, "resolved", () => { this.revision++; onChange?.(); });
    listen(this.app.workspace, "editor-change", (_editor, view) => changed(view?.file?.path));
    for (const event of [KERNEL_EVENTS.SETTINGS_CHANGED, KERNEL_EVENTS.DELEGATION_UPDATED, KERNEL_EVENTS.SCAN_COMPLETED]) {
      this.cleanups.push(this.ctx.bus.on(event, () => { if (event === KERNEL_EVENTS.SETTINGS_CHANGED) this.invalidate(); onChange?.(); }));
    }
  }

  dispose() {
    this.disposed = true;
    this.invalidate();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
  }

  async read(file, { fresh = false } = {}) {
    const text = this.editorText(file.path);
    if (text !== undefined) return text;
    if (Object.prototype.hasOwnProperty.call(this.plugin || {}, "readNote") && typeof this.plugin.readNote === "function") {
      return this.plugin.readNote(file.path);
    }
    if (!fresh && typeof this.app?.vault?.cachedRead === "function") return this.app.vault.cachedRead(file);
    return this.ctx.host.readNote ? this.ctx.host.readNote(file.path) : this.app.vault.read(file);
  }

  resolveReference(target, sourcePath) {
    const dest = this.app?.metadataCache?.getFirstLinkpathDest?.(String(target || "").split("#")[0], sourcePath);
    return dest?.extension === "md" && this.accepts(dest.path) ? dest.path : "";
  }

  _candidateFilesFor(project, allFiles, openEditors, jobs = []) {
    const resolvedLinks = this.app?.metadataCache?.resolvedLinks;
    if (!resolvedLinks || typeof resolvedLinks !== "object") return allFiles;
    if (!project) return [];

    const candidates = new Set();
    const linkedSeeds = new Set();
    const ownSet = new Set(project.notePaths || []);
    for (const p of ownSet) candidates.add(p);
    for (const p of openEditors.keys()) candidates.add(p);

    // 1. Incoming backlinks pointing to any of this project's notes + 2-hop outgoing mirrors from project notes
    const out1 = new Set();
    for (const [src, targets] of Object.entries(resolvedLinks)) {
      if (!targets) continue;
      if (ownSet.has(src)) {
        for (const tPath of Object.keys(targets)) {
          candidates.add(tPath);
          out1.add(tPath);
        }
      }
      for (const ownPath of ownSet) {
        if (Object.prototype.hasOwnProperty.call(targets, ownPath)) {
          candidates.add(src);
          linkedSeeds.add(src);
          break;
        }
      }
    }
    for (const mid of out1) {
      const targets = resolvedLinks[mid];
      if (!targets) continue;
      for (const tPath of Object.keys(targets)) candidates.add(tPath);
    }

    // 2. Unresolved links mentioning the project name or note basename
    const matchNames = new Set([projectKey(project.name)]);
    for (const p of ownSet) matchNames.add(projectKey(p.split("/").pop().replace(/\.md$/i, "")));
    const unresolvedLinks = this.app?.metadataCache?.unresolvedLinks;
    if (unresolvedLinks && typeof unresolvedLinks === "object") {
      for (const [src, targets] of Object.entries(unresolvedLinks)) {
        if (!targets) continue;
        for (const linkName of Object.keys(targets)) {
          const base = String(linkName || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");
          if (base && matchNames.has(projectKey(base))) {
            candidates.add(src);
            linkedSeeds.add(src);
            break;
          }
        }
      }
    }

    // 3. Files whose cached frontmatter declares project/cwd metadata or live inside an owned project/log dir
    for (const file of allFiles) {
      const fm = this.app.metadataCache?.getFileCache?.(file)?.frontmatter;
      if (fm && (fm.project || fm["project-name"] || fm["project-note"] || fm["project-folder"] || fm.cwd)) {
        candidates.add(file.path);
        linkedSeeds.add(file.path);
      }
      if (project.projectDirs?.some((dir) => fileInDir(file.path, dir))) {
        candidates.add(file.path);
        linkedSeeds.add(file.path);
      }
      if (file.path.startsWith("Agent Deck/done/")) candidates.add(file.path);
    }

    // Expand 1-hop outgoing links/mirrors from explicitly associated notes (excludes generic recent journals)
    for (const seed of linkedSeeds) {
      const targets = resolvedLinks[seed];
      if (!targets) continue;
      for (const tPath of Object.keys(targets)) candidates.add(tPath);
    }

    // 4. Jobs bound to this project
    const projRoot = rootKeyOf(project.cwd);
    for (const job of jobs) {
      if (!job?.path) continue;
      const jRoot = rootKeyOf(job.cwd || "");
      const jName = job.project || sessionProjectName(normalizeProjectRoot(job.cwd || "") || "");
      if ((projRoot && jRoot && (jRoot === projRoot || jRoot.startsWith(`${projRoot}/`)))
        || (jName && matchNames.has(projectKey(jName)))) {
        candidates.add(job.path);
      }
    }

    // 5. Recent daily journals (captures Project -> prefix & bound sessions without explicit wikilinks)
    for (const j of listJournalDays(this.app, this.settings).slice(0, MAX_JOURNAL_SCAN)) {
      if (j?.path) candidates.add(j.path);
    }

    return allFiles.filter((file) => candidates.has(file.path));
  }

  async snapshot(projectId, { includeExternalSessions = true } = {}) {
    let projects = this.projects();
    let revision = this.revision;
    const empty = () => ({
      project: projects.find((p) => p.id === projectId) || null,
      projects,
      tasks: [],
      externalSessions: [],
      logNotes: [],
      unreadable: 0,
      stale: true,
    });
    if (this.disposed) return empty();
    const taskStatuses = await readObsidianTasksStatuses(this.app);
    if (this.disposed || revision !== this.revision) return empty();
    const fingerprint = JSON.stringify([projects, this.settings.delegate?.excludedDirs, this.templateFolders(), taskStatuses ? [...taskStatuses] : null]);
    if (fingerprint !== this.fingerprint) { this.invalidate(); this.fingerprint = fingerprint; }
    revision = this.revision;

    const openEditors = this._collectOpenEditors();
    const allFiles = this.app.vault.getMarkdownFiles().filter((file) => this.accepts(file.path));
    const alive = new Set(allFiles.map((file) => file.path));
    for (const cachedPath of this.cache.keys()) if (!alive.has(cachedPath)) this.cache.delete(cachedPath);

    const initialProject = projects.find((p) => p.id === projectId) || null;
    const usageMeta = this.ctx.tracking.usage?.meta;
    const jobs = Object.values(this.ctx.delegation.jobs || {}).map(job => {
      const meta = usageMeta?.get(job?.sessionId);
      if (!meta?.assignedProject) return job;
      const { root, name, assigned } = sessionProjectIdentity(meta);
      return assigned ? { ...job, cwd: root, project: name } : job;
    });
    const files = this._candidateFilesFor(initialProject, allFiles, openEditors, jobs);
    const sources = [], privatePaths = new Set();
    let unreadable = 0;

    for (const file of files) {
      if (this.disposed || revision !== this.revision) return empty();
      const metadata = this.app.metadataCache?.getFileCache?.(file)?.frontmatter || {};
      if (metadata.private === true) { privatePaths.add(file.path); this.cache.delete(file.path); continue; }
      try {
        const editing = this.editorText(file.path, openEditors);
        const stamp = `${file.stat?.mtime ?? ""}:${file.stat?.size ?? ""}`;
        let entry = this.cache.get(file.path);
        if (!entry || entry.stamp !== stamp || entry.editing !== editing) {
          const raw = editing === undefined ? await this.read(file) : editing;
          if (this.disposed || revision !== this.revision) return empty();
          if (isPrivateFrontmatter(raw)) { privatePaths.add(file.path); this.cache.delete(file.path); continue; }
          const resolveProject = (target) => {
            const name = String(target || "").replace(/^\[\[|\]\]$/g, "").split(/[|#]/)[0].trim();
            const dest = this.resolveReference(name, file.path);
            if (dest) return projects.filter((p) => projectOwnsNote(p, dest)).map((p) => p.id);
            // Display names can differ from filenames; ambiguous names never merge projects.
            const matches = projects.filter((p) => p.name.toLowerCase() === name.toLowerCase());
            return matches.length === 1 ? [matches[0].id] : [];
          };
          const meta = projectMetadata(raw);
          const own = projects.filter((p) => projectOwnsNote(p, file.path)).map((p) => p.id);
          const dirOwners = !own.length && !meta.project && !meta["project-name"] && !meta["project-note"] && !meta["project-folder"] && !meta.cwd
            ? matchDirProject(file.path, projects)
            : [];
          const defaults = own.length ? own : unique([
            ...[meta.project, meta["project-name"], meta["project-note"]].flatMap((value) => (Array.isArray(value) ? value : [value]).flatMap(resolveProject)),
            ...projectForDirectory(meta["project-folder"] || meta.cwd, projects),
            ...dirOwners,
          ]);
          const parsed = parseProjectTaskSource(raw, { sourcePath: file.path, defaultProjects: defaults, resolveProject, resolveReference: (target) => this.resolveReference(target, file.path), taskStatuses });
          entry = { stamp, editing, parsed };
          this.cache.set(file.path, entry);
        }
        sources.push(entry.parsed);
      } catch { unreadable++; this.cache.delete(file.path); }
    }
    if (this.disposed || revision !== this.revision) return empty();
    projects = projects.filter((project) => !(project.notePaths || [project.notePath]).some((notePath) => privatePaths.has(notePath)));
    const project = projects.find((p) => p.id === projectId) || null;
    const journalSessions = new Map();
    for (const [day, entries] of Object.entries(this.settings.autoLogState || {})) {
      const journalPath = this.ctx.journal?.autoLog?.journalPath?.(day);
      if (!journalPath) continue;
      for (const [sid, rec] of Object.entries(entries || {})) {
        if (!rec?.blockId || rec.skip || rec.gone || this.ctx.tracking.usage?.isSubagentSession?.(sid)) continue;
        const key = `${journalPath}#${rec.blockId}`;
        const first = journalSessions.has(key);
        journalSessions.set(key, first ? null : { sid, agent: rec.agent || usageMeta?.get(sid)?.agent || "" });
      }
    }
    const matchedTasks = collectProjectTasks(sources).map((row) => {
      const ref = !row.sid && row.blockId ? journalSessions.get(`${row.sourcePath}#${row.blockId}`) : null;
      const task = ref?.agent ? { ...row, ...ref, sids: [ref.sid] } : row;
      const owned = jobs.filter((job) => job.path === task.sourcePath && (task.blockId ? job.blockId === task.blockId : job.line === task.line && job.lineText === task.raw));
      const meta = task.sid ? usageMeta?.get?.(task.sid) : null;
      // Explicit Markdown association wins; runtime cwd is only a fallback for bound tasks.
      const inferred = task.projects.length ? task.projects : unique([
        ...owned.flatMap((job) => projectForDirectory(job.cwd, projects)),
        ...projectForDirectory(sessionProjectIdentity(meta).root || meta?.cwd, projects),
      ]);
      return { ...task, projects: inferred };
    }).filter((task) => project && task.projects.includes(project.id));

    const sessions = this._allSessions();
    const { tasks, seenSids } = enrichProjectBoardTasks({
      tasks: matchedTasks,
      project,
      sessions,
      jobs: this.ctx.delegation?.jobs || {},
      usageMeta,
    });
    const externalSessions = includeExternalSessions && project
      ? buildExternalSessionCards({ project, sessions, seenSids, usageMeta })
      : [];
    const logNotes = project
      ? allFiles
        .filter((f) => !projectOwnsNote(project, f.path)
          && !privatePaths.has(f.path)
          && this.app.metadataCache?.getFileCache?.(f)?.frontmatter?.private !== true
          && (project.projectDirs?.some((dir) => fileInDir(f.path, dir))))
        .map((f) => ({
          path: f.path,
          title: f.basename || baseNoExt(f.path),
          day: extractDayFromNotePath(f.path),
          mtime: Number(f.stat?.mtime) || 0,
        }))
        .sort((a, b) => (b.day || "").localeCompare(a.day || "") || b.mtime - a.mtime)
        .slice(0, 12)
        .map(({ path, title, day }) => ({ path, title, day }))
      : [];

    return { project, projects, tasks, externalSessions, logNotes, unreadable, stale: false };
  }

  async source(task) {
    if (this.disposed || !this.accepts(task?.sourcePath)) throw new Error(t("任务已变化，请重新点击状态关键词"));
    const file = this.app.vault.getAbstractFileByPath(task.sourcePath);
    if (!file || this.app.metadataCache?.getFileCache?.(file)?.frontmatter?.private === true) throw new Error(t("任务已变化，请重新点击状态关键词"));
    const text = await this.read(file, { fresh: true });
    if (isPrivateFrontmatter(text)) throw new Error(t("任务已变化，请重新点击状态关键词"));
    return { file, text };
  }

  async target(task) {
    if (task?.conflict) throw new Error(t("任务已变化，请重新点击状态关键词"));
    const { file, text } = await this.source(task);
    const line = locateStatusTask(text, { raw: task.raw });
    const taskStatuses = await readObsidianTasksStatuses(this.app);
    const tasks = parseProjectTaskSource(text, { sourcePath: file.path, taskStatuses }).tasks;
    const current = tasks.find((item) => item.line === line);
    if (line < 0 || !current) throw new Error(t("任务已变化，请重新点击状态关键词"));
    return { file, line, raw: current.raw, taskStatuses };
  }

  async openSource(task) {
    const { file, text } = await this.source(task);
    const located = locateStatusTask(text, { raw: task.raw });
    // Navigation is read-only: an ambiguous card must still let the user inspect its note.
    const line = located >= 0 ? located : Math.max(0, Math.min(task.line || 0, text.split(/\r?\n/).length - 1));
    const leaf = this.app.workspace.getLeaf("tab");
    await leaf.openFile(file, { eState: { line } });
    return leaf;
  }

  async setStatus(task, keyword) {
    if (!STATUS_CHOICES.has(keyword)) throw new Error(t("任务已变化，请重新点击状态关键词"));
    return serializeNote(this.plugin, task.sourcePath, async () => {
      const target = await this.target(task);
      if (this.sourceEditors(task.sourcePath).some((editor) => editor.cm?.composing)) throw new Error(t("任务已变化，请重新点击状态关键词"));
      await applyStatusChoice(this.plugin, { path: target.file.path, raw: target.raw }, keyword, {
        allowCheckboxOnly: true,
        keepIds: (currentText) => new Set(
          parseProjectTaskSource(currentText, { sourcePath: target.file.path, taskStatuses: target.taskStatuses })
            .tasks.map((item) => item.blockId).filter(Boolean),
        ),
        validate: (text) => {
          if (this.disposed || !this.accepts(task.sourcePath) || isPrivateFrontmatter(text)
            || this.app.metadataCache?.getFileCache?.(target.file)?.frontmatter?.private === true) throw new Error(t("任务已变化，请重新点击状态关键词"));
          this.editorText(task.sourcePath); // Divergent live buffers must not be overwritten.
        },
      });
      this.invalidate(task.sourcePath);
    });
  }

  async addTodo(project, rawTitle) {
    const clean = String(rawTitle || "").trim();
    if (!clean || !project || this.disposed) return false;
    let targetPath = project.notePath || "";
    if (targetPath && this.accepts(targetPath)) {
      const file = this.app.vault.getAbstractFileByPath(targetPath);
      if (!file || this.app.metadataCache?.getFileCache?.(file)?.frontmatter?.private === true) targetPath = "";
    } else {
      targetPath = "";
    }

    if (targetPath) {
      let blocked = false;
      await updateNote(this.plugin, targetPath, (text) => {
        if (isPrivateFrontmatter(text)) { blocked = true; return text; }
        return appendProjectTodoToText(text, clean);
      });
      if (blocked) return false;
      this.invalidate(targetPath);
      return true;
    }

    const todayPath = journalPath(this.app, this.settings, dayKeyToday(this.settings));
    if (this.ctx.journal?.ensureNoteFile) await this.ctx.journal.ensureNoteFile(todayPath, "");
    const tagged = clean.includes(`[[${project.name}]]`) ? clean : `[[${project.name}]] ${clean}`;
    await updateNote(this.plugin, todayPath, (text) => {
      const todoEnd = (() => {
        try { return readJournalLayout(text)?.sections?.todo?.end ?? -1; } catch { return -1; }
      })();
      if (todoEnd >= 0) {
        const eol = detectEol(text);
        const lines = normalizeEol(text).split("\n");
        let at = todoEnd;
        while (at > 0 && !lines[at - 1].trim()) at--;
        lines.splice(at, 0, `- TODO ${tagged}`);
        return restoreEol(lines.join("\n"), eol);
      }
      return appendProjectTodoToText(text, tagged);
    });
    this.invalidate(todayPath);
    return true;
  }

  async createProjectLog(project, { title = "", summary = "" } = {}) {
    if (this.disposed || !project?.notePath || !this.accepts(project.notePath)) {
      throw new Error(t("请先为项目创建并关联顶层项目笔记"));
    }
    const projFile = this.app.vault.getAbstractFileByPath(project.notePath);
    if (!projFile || this.app.metadataCache?.getFileCache?.(projFile)?.frontmatter?.private === true) {
      throw new Error(t("请先为项目创建并关联顶层项目笔记"));
    }
    const projText = await this.read(projFile, { fresh: true });
    if (isPrivateFrontmatter(projText)) throw new Error(t("私密项目笔记禁止自动写入"));

    const folder = resolveProjectLogFolder(project);
    if (!folder) throw new Error(t("无法解析项目日志目录"));
    const day = dayKeyToday(this.settings).replace(/_/g, "-");
    const cleanTitle = String(title || "").replace(/[/\\:*?"<>|\r\n]+/g, "-").trim() || t("梳理");
    const fileName = `${day} ${cleanTitle}.md`;
    const logPath = `${folder}/${fileName}`;
    if (!this.accepts(logPath)) throw new Error(t("日志路径位于排除目录内"));

    let created = false;
    let logFile = this.app.vault.getAbstractFileByPath(logPath);
    if (!logFile) {
      let acc = "";
      for (const seg of folder.split("/").filter(Boolean)) {
        acc = acc ? `${acc}/${seg}` : seg;
        if (!this.app.vault.getAbstractFileByPath(acc)) {
          try { await this.app.vault.createFolder(acc); } catch { /* ignore existing folder */ }
        }
      }
      logFile = await this.app.vault.create(logPath, buildProjectLogNoteTemplate({
        projectName: project.name,
        day,
        title: cleanTitle,
      }));
      created = true;
    }

    await updateNote(this.plugin, project.notePath, (text) => (
      isPrivateFrontmatter(text)
        ? text
        : appendProjectLogIndexEntry(text, {
          logPath,
          label: fileName.replace(/\.md$/i, ""),
          summary,
        }).text
    ));

    this.invalidate(project.notePath);
    this.invalidate(logPath);
    const openTarget = this.app.vault.getAbstractFileByPath(logPath) || logFile;
    if (openTarget && typeof this.app.workspace?.getLeaf === "function") {
      await this.app.workspace.getLeaf("tab").openFile(openTarget);
    }
    return { path: logPath, created };
  }
}
