// On-demand, in-memory projection of project tasks. Markdown remains the source of truth.
import { DEFAULT_PATHS, managedDataPaths, resolveDataPaths } from "./data-paths.js";
import { dayKeyToday, isDelegatedSession, journalPath } from "./constants.js";
import { listJournalDays } from "./daily-worklog.js";
import { readJournalLayout } from "./journal-layout.js";
import { ensureSidebarProjects, journalFolderResolver, projectKey, sidebarProjectKey } from "./project-folders.js";
import { ALL_PROJECTS_ID } from "./project-attention-model.js";
import { createPathExclusion, isPrivateFrontmatter } from "./memory-query-core.js";
import { isMarkdownView, readObsidianTasksStatuses } from "./host-bridge.js";
import { updateNote } from "./note-updates.js";
import { detectEol, normalizeEol, normalizeProjectFolder, pathKey, restoreEol, sanitizeFilename } from "./platform.js";
import { parseFrontmatterBlock } from "./outline.js";
import { normalizeProjectRoot, sessionProjectIdentity, sessionProjectName } from "./session-paths.js";
import {
  buildVisibleProjectRows,
  isSidebarProjectHidden,
  resolveProjectsDays,
  resolveRecentDays,
  resolveSidebarProjectDetail,
} from "./session-groups.js";
import {
  appendProjectLogIndexEntry,
  appendProjectTodoToText,
  buildExternalSessionCards,
  buildProjectLogNoteTemplate,
  buildProjectNoteTemplate,
  collectProjectTasks,
  defaultProjectNotePath,
  enrichProjectBoardTasks,
  extractDayFromNotePath,
  formatProjectTodoLine,
  formatProjectTodoLines,
  hasUnsafeWinVaultPath,
  parseProjectTaskSource,
  resolveProjectLogFolder,
  rewriteTaskLineEstimate,
  rewriteTaskLinePriority,
  rewriteTaskLineTitle,
  safeVaultRelPath,
} from "./project-task-model.js";
import { applyStatusChoice, locateStatusTask } from "./ui/keyword/task-status.js";
import { serializeNote } from "./note-updates.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { KERNEL_EVENTS } from "./kernel/event-bus.js";
import { t } from "./i18n.js";

// Generated copies are not task owners. Planned tasks and done/ archives remain eligible.
function generatedDirs(settings) {
  const current = resolveDataPaths(settings);
  const defaults = resolveDataPaths({ dataDir: current.root });
  const dirs = [DEFAULT_PATHS, defaults].flatMap(paths =>
    managedDataPaths(paths).dirs.filter(dir => dir !== paths.tasksDir && dir !== paths.doneDir));
  return [...new Set([...dirs, current.memoryDir, current.sharedDir])];
}
const STATUS_CHOICES = new Set([
  "TODO", "LATER", "todo4AI", "DOING", "PAUSED", "TOREVIEW", "NEEDOK", "DONE",
  "CANCELLED", "CANCELED", "FAILED", "SUSPENDED", "WAITING", "WAIT", "QUEUED", "ERRORED", "HITLIMIT", "DELEGATED",
]);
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

  pathFilter(dirs = generatedDirs(this.settings), templates = this.templateFolders()) {
    const excluded = createPathExclusion(this.settings.delegate?.excludedDirs);
    const generated = createPathExclusion([...dirs, ...templates]);
    return path => Boolean(path && /\.md$/i.test(path) && !path.split(/[\\/]/).some(part => part.startsWith("."))
      && !excluded(path) && !generated(path));
  }

  accepts(notePath) { return this.pathFilter()(notePath); }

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

  _allSessions({ hours = 24, days = Math.max(resolveRecentDays(this.settings), 120), limit = 1000 } = {}) {
    const trk = this.ctx.tracking;
    const hasLive = typeof trk?.liveSessions === "function" && typeof trk?.usage?.liveSessions === "function";
    const hasRecent = typeof trk?.recentSessions === "function" && typeof trk?.usage?.sessions === "function";
    if (!hasLive && !hasRecent) return [];
    const live = hasLive ? trk.liveSessions({ hours }) : [];
    const recent = hasRecent ? trk.recentSessions({ days, limit }) : [];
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

  _sidebarSessions() {
    const trk = this.ctx.tracking;
    const hasLive = typeof trk?.liveSessions === "function" && typeof trk?.usage?.liveSessions === "function";
    const hasRecent = typeof trk?.recentSessions === "function" && typeof trk?.usage?.sessions === "function";
    if (!hasLive && !hasRecent) return { live: [], recent: [] };
    const days = resolveProjectsDays(this.settings);
    return {
      live: hasLive ? trk.liveSessions({ hours: 6 }) : [],
      recent: hasRecent ? trk.recentSessions({ days, limit: 1000 }) : [],
    };
  }

  projects(accepts = this.pathFilter()) {
    const metadata = new Map();
    const openEditors = this._collectOpenEditors();
    const noteMetadata = (file) => {
      if (!file || !accepts(file.path)) return null;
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
    const sidebarDetails = this.settings.ui?.sidebarProjects?.details || {};
    const resolveLinkedNote = (entry) => {
      const spKey = sidebarProjectKey({ cwd: entry.cwd ?? entry.path ?? "", id: entry.id, name: entry.name });
      const detail = resolveSidebarProjectDetail(spKey, entry, sidebarDetails);
      const boundPath = String(detail?.notePath || "").replace(/\\/g, "/").trim();
      if (boundPath && accepts(boundPath)) {
        const boundFile = this.app?.vault?.getAbstractFileByPath?.(boundPath) || null;
        if (boundFile) {
          const boundMeta = noteMetadata(boundFile);
          if (!boundMeta) return { blocked: true, file: null, meta: null };
          return { blocked: false, file: boundFile, meta: boundMeta };
        }
      }
      const candidate = entry.name ? (this.app?.metadataCache?.getFirstLinkpathDest?.(entry.name, "") || null) : null;
      const meta = candidate ? noteMetadata(candidate) : null;
      if (candidate && !meta) return { blocked: true, file: null, meta: null };
      return { blocked: false, file: candidate, meta };
    };
    const agentEnabled = (id) => (typeof this.ctx.tracking?.agentEnabled === "function" ? this.ctx.tracking.agentEnabled(id) : true);
    const { live, recent } = this._sidebarSessions();
    const { rows: sidebarRows } = buildVisibleProjectRows(live, recent, {
      settings: this.settings,
      jobs: this.ctx.delegation?.jobs || {},
      agentEnabled,
      clientProjects: this.ctx.tracking?.usage?.clientProjectFolders?.() ?? null,
    });
    const projects = [];
    for (const row of sidebarRows) {
      const folder = row.folder;
      if (folder.isStandalone || folder.remoteHost) continue;
      const lookupName = folder.rawBaseName || folder.name;
      const resolved = resolveLinkedNote({ id: folder.id, name: lookupName, cwd: folder.cwd || "" });
      if (resolved.blocked) continue;
      const notePath = resolved.file?.path || "";
      const meta = resolved.meta;
      const logFolder = typeof meta?.["log-folder"] === "string"
        ? meta["log-folder"].trim()
        : (typeof meta?.logFolder === "string" ? meta.logFolder.trim() : "");
      const projectDirFlag = String(meta?.["project-dir"] || "").toLowerCase() === "true";
      projects.push({
        id: folder.registered ? lookupName : (notePath ? `note:${notePath}` : folder.id),
        name: folder.name,
        cwd: folder.cwd || "",
        notePath,
        notePaths: notePath ? [notePath] : [],
        logFolder,
        projectDirFlag,
      });
    }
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
      const byNote = projects.filter((project) => projectOwnsNote(project, file.path));
      const byDirectory = cwdRoot ? projects.filter((project) => rootKeyOf(project.cwd) === cwdRoot) : [];
      const existing = byNote.length === 1 ? byNote[0] : (byDirectory.length === 1 ? byDirectory[0] : null);
      if (existing) {
        if (!existing.notePaths.includes(file.path)) existing.notePaths.push(file.path);
        existing.notePath ||= file.path;
        existing.logFolder ||= logFolder;
        existing.projectDirFlag ||= projectDirFlag;
      } else {
        const noteProj = { id: `note:${file.path}`, name: name || file.basename, cwd, notePath: file.path, notePaths: [file.path], logFolder, projectDirFlag };
        if (!isSidebarProjectHidden(noteProj, sidebarDetails)) projects.push(noteProj);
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

  resolveReference(target, sourcePath, accepts = this.pathFilter()) {
    const dest = this.app?.metadataCache?.getFirstLinkpathDest?.(String(target || "").split("#")[0], sourcePath);
    return dest?.extension === "md" && accepts(dest.path) ? dest.path : "";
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

    const data = resolveDataPaths(this.settings);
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
      if (file.path.startsWith(data.doneDir + "/") || file.path === data.doneArchive || file.path.startsWith(DEFAULT_PATHS.doneDir + "/")) candidates.add(file.path);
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
    let projects = [];
    let revision = this.revision;
    const isAll = projectId === ALL_PROJECTS_ID;
    const makeAllProject = () => ({ id: ALL_PROJECTS_ID, name: t("全部项目"), isAll: true, notePath: "", cwd: "" });
    const empty = () => ({
      project: isAll ? makeAllProject() : (projects.find((p) => p.id === projectId) || null),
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
    const dirs = generatedDirs(this.settings), templates = this.templateFolders();
    const accepts = this.pathFilter(dirs, templates);
    projects = this.projects(accepts);
    const fingerprint = JSON.stringify([projects, dirs, this.settings.doneArchivePath, this.settings.delegate?.excludedDirs, templates, taskStatuses ? [...taskStatuses] : null]);
    if (fingerprint !== this.fingerprint) { this.invalidate(); this.fingerprint = fingerprint; }
    revision = this.revision;

    const openEditors = this._collectOpenEditors();
    const allFiles = this.app.vault.getMarkdownFiles().filter((file) => accepts(file.path));
    const alive = new Set(allFiles.map((file) => file.path));
    for (const cachedPath of this.cache.keys()) if (!alive.has(cachedPath)) this.cache.delete(cachedPath);

    const initialProject = projects.find((p) => p.id === projectId) || null;
    const usageMeta = this.ctx.tracking.usage?.meta;
    const linked = journalFolderResolver(this.settings);
    const jobs = Object.values(this.ctx.delegation.jobs || {}).map(job => {
      const meta = usageMeta?.get(job?.sessionId);
      // Project the job before candidate pruning so closed notes match open editors.
      const link = !job?.remoteHost && !meta?.remoteHost && linked(meta?.assignedProject ? meta : job);
      if (link) return { ...job, cwd: link.path, project: link.name };
      if (!meta?.assignedProject) return job;
      const { root, name, assigned } = sessionProjectIdentity(meta);
      return assigned ? { ...job, cwd: root, project: name } : job;
    });
    let files;
    if (isAll) {
      const fileSet = new Set();
      for (const p of projects) {
        for (const f of this._candidateFilesFor(p, allFiles, openEditors, jobs)) fileSet.add(f.path);
      }
      files = allFiles.filter((f) => fileSet.has(f.path));
    } else {
      files = this._candidateFilesFor(initialProject, allFiles, openEditors, jobs);
    }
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
            const dest = this.resolveReference(name, file.path, accepts);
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
          const parsed = parseProjectTaskSource(raw, { sourcePath: file.path, defaultProjects: defaults, resolveProject, resolveReference: (target) => this.resolveReference(target, file.path, accepts), taskStatuses });
          entry = { stamp, editing, parsed };
          this.cache.set(file.path, entry);
        }
        sources.push(entry.parsed);
      } catch { unreadable++; this.cache.delete(file.path); }
    }
    if (this.disposed || revision !== this.revision) return empty();
    projects = projects.filter((project) => !(project.notePaths || [project.notePath]).some((notePath) => privatePaths.has(notePath)));
    const project = isAll ? (projects.length ? makeAllProject() : null) : (projects.find((p) => p.id === projectId) || null);
    const projectById = new Map(projects.map((p) => [p.id, p]));
    const details = this.settings.ui?.sidebarProjects?.details || {};
    const priorityOf = (p) => (p ? (resolveSidebarProjectDetail(sidebarProjectKey({ cwd: p.cwd, id: p.id, name: p.name }), p, details)?.priority || "") : "");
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
        ...projectForDirectory(linked(meta)?.path || sessionProjectIdentity(meta).root || meta?.cwd, projects),
      ]);
      return { ...task, projects: inferred };
    }).filter((task) => {
      if (!project) return false;
      if (isAll) return task.projects.some((id) => projectById.has(id));
      return task.projects.includes(project.id);
    });

    const sessions = this._allSessions().map(session => {
      const link = linked(session);
      return link ? { ...session, assignedProject: { root: link.path, name: link.name } } : session;
    });
    const enrichProj = isAll
      ? { notePaths: projects.flatMap((p) => p.notePaths || (p.notePath ? [p.notePath] : [])) }
      : project;
    const { tasks: enrichedTasks, seenSids } = enrichProjectBoardTasks({
      tasks: matchedTasks,
      project: enrichProj,
      sessions,
      jobs: this.ctx.delegation?.jobs || {},
      usageMeta,
    });
    const tasks = enrichedTasks.map((task) => {
      const owner = isAll
        ? (projectById.get((task.projects || []).find((id) => projectById.has(id))) || null)
        : project;
      return {
        ...task,
        projectId: owner?.id || "",
        projectName: owner?.name || "",
        projectNotePath: owner?.notePath || "",
        projectCwd: owner?.cwd || "",
        projectPriority: priorityOf(owner),
      };
    });
    let externalSessions = [];
    if (includeExternalSessions && project) {
      if (isAll) {
        const allSeen = new Set(seenSids);
        for (const p of projects) {
          const cards = buildExternalSessionCards({
            project: p,
            sessions,
            seenSids: allSeen,
            usageMeta,
            usage: this.ctx.tracking.usage,
            autoTitles: this.settings?.menuBarAutoTitles,
          });
          for (const c of cards) {
            if (c.sid) allSeen.add(c.sid);
            externalSessions.push({
              ...c,
              projectId: p.id,
              projectName: p.name,
              projectNotePath: p.notePath || "",
              projectCwd: p.cwd || "",
              projectPriority: priorityOf(p),
            });
          }
        }
      } else {
        externalSessions = buildExternalSessionCards({
          project,
          sessions,
          seenSids,
          usageMeta,
          usage: this.ctx.tracking.usage,
          autoTitles: this.settings?.menuBarAutoTitles,
        }).map((c) => ({
          ...c,
          projectId: project.id,
          projectName: project.name,
          projectNotePath: project.notePath || "",
          projectCwd: project.cwd || "",
          projectPriority: priorityOf(project),
        }));
      }
    }
    const logNotes = !isAll && project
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

  async _rewriteTaskLine(task, transformLine) {
    if (!task || task.kind === "session" || task.conflict || this.disposed) return false;
    return serializeNote(this.plugin, task.sourcePath, async () => {
      const target = await this.target(task);
      if (this.sourceEditors(task.sourcePath).some((editor) => editor.cm?.composing)) throw new Error(t("任务已变化，请重新点击状态关键词"));
      let blocked = false;
      await updateNote(this.plugin, target.file.path, (text) => {
        if (isPrivateFrontmatter(text) || this.app.metadataCache?.getFileCache?.(target.file)?.frontmatter?.private === true) {
          blocked = true;
          return text;
        }
        const eol = detectEol(text);
        const lines = normalizeEol(text).split("\n");
        const line = locateStatusTask(text, { raw: target.raw });
        if (line < 0 || line >= lines.length) throw new Error(t("任务已变化，请重新点击状态关键词"));
        lines[line] = transformLine(lines[line], lines, line);
        return restoreEol(lines.join("\n"), eol);
      });
      if (blocked) return false;
      this.invalidate(task.sourcePath);
      return true;
    });
  }

  setPriority(task, level) {
    return this._rewriteTaskLine(task, (line) => rewriteTaskLinePriority(line, level));
  }

  setEstimate(task, minutes) {
    return this._rewriteTaskLine(task, (line) => rewriteTaskLineEstimate(line, minutes));
  }

  editTitle(task, nextTitle) {
    return this._rewriteTaskLine(task, (line) => rewriteTaskLineTitle(line, nextTitle));
  }

  async addSubtask(parentTask, rawTitle, { keyword = "TODO" } = {}) {
    const clean = String(rawTitle || "").trim();
    if (!clean || !parentTask || parentTask.kind === "session" || this.disposed) return false;
    return serializeNote(this.plugin, parentTask.sourcePath, async () => {
      const target = await this.target(parentTask);
      let blocked = false;
      await updateNote(this.plugin, target.file.path, (text) => {
        if (isPrivateFrontmatter(text) || this.app.metadataCache?.getFileCache?.(target.file)?.frontmatter?.private === true) {
          blocked = true;
          return text;
        }
        const eol = detectEol(text);
        const lines = normalizeEol(text).split("\n");
        const line = locateStatusTask(text, { raw: target.raw });
        if (line < 0 || line >= lines.length) throw new Error(t("任务已变化，请重新点击状态关键词"));
        const baseIndent = (/^([ \t]*)/.exec(lines[line] || "") || ["", ""])[1];
        const entry = `${baseIndent}\t${formatProjectTodoLine(clean, { keyword })}`;
        lines.splice(line + 1, 0, entry);
        return restoreEol(lines.join("\n"), eol);
      });
      if (blocked) return false;
      this.invalidate(parentTask.sourcePath);
      return true;
    });
  }

  async replyToTask(task, answer, { continueSession = false } = {}) {
    const clean = String(answer || "").trim();
    if (!task || task.kind === "session" || !clean || this.disposed) return false;
    const apply = this.ctx.delegation?.applyReply;
    if (typeof apply !== "function") throw new Error(t("回复接口不可用"));
    const target = await this.target(task);
    await apply(target.file.path, target.line, {
      questionText: task.pendingQuestion || "",
      questionId: task.pendingQuestionId || "",
      answer: clean,
      continueSession,
    });
    this.invalidate(task.sourcePath);
    return true;
  }

  async bindProjectNote(project, rawPath) {
    if (this.disposed || !project) throw new Error(t("请先选择一个项目"));
    const notePath = safeVaultRelPath(rawPath);
    if (!notePath || !this.accepts(notePath)) throw new Error(t("项目笔记路径无效或位于排除目录内"));
    const file = this.app?.vault?.getAbstractFileByPath?.(notePath);
    if (!file) throw new Error(t("未找到笔记：{path}", { path: notePath }));
    const cached = this.app.metadataCache?.getFileCache?.(file)?.frontmatter;
    if (cached?.private === true) throw new Error(t("私密项目笔记禁止自动写入"));
    const text = await this.read(file, { fresh: true });
    if (isPrivateFrontmatter(text)) throw new Error(t("私密项目笔记禁止自动写入"));
    const sp = ensureSidebarProjects(this.settings);
    const key = sidebarProjectKey({ cwd: project.cwd || "", id: project.id, name: project.name });
    sp.details[key] = { ...(sp.details[key] || {}), notePath };
    await this.ctx.host?.saveSettings?.();
    for (const view of this.ctx.ui?.views || []) view.render?.();
    this.invalidate(notePath);
    return { path: notePath };
  }

  async createProjectNote(project, { path = "" } = {}) {
    if (this.disposed || !project) throw new Error(t("请先选择一个项目"));
    const rawClean = safeVaultRelPath(path);
    const notePath = rawClean
      ? (/\.md$/i.test(rawClean) ? rawClean : `${rawClean}.md`)
      : defaultProjectNotePath(project, { defaultFolder: this.app?.fileManager?.getNewFileParent?.("")?.path || "" });
    if (!notePath || !this.accepts(notePath)) throw new Error(t("项目笔记路径无效或位于排除目录内"));

    let created = false;
    const existing = this.app?.vault?.getAbstractFileByPath?.(notePath);
    if (existing) {
      const cached = this.app.metadataCache?.getFileCache?.(existing)?.frontmatter;
      if (cached?.private === true || isPrivateFrontmatter(await this.read(existing, { fresh: true }))) {
        throw new Error(t("私密项目笔记禁止自动写入"));
      }
    } else {
      if (hasUnsafeWinVaultPath(notePath)) throw new Error(t("项目笔记路径无效或位于排除目录内"));
      const folder = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
      if (folder) {
        let acc = "";
        for (const seg of folder.split("/").filter(Boolean)) {
          acc = acc ? `${acc}/${seg}` : seg;
          if (!this.app.vault.getAbstractFileByPath(acc)) {
            try { await this.app.vault.createFolder(acc); } catch { /* ignore existing folder */ }
          }
        }
      }
      await this.app.vault.create(notePath, buildProjectNoteTemplate({ projectName: project.name, cwd: project.cwd || "" }));
      created = true;
    }

    const bound = await this.bindProjectNote(project, notePath);
    return { path: bound.path, created };
  }

  async addTodo(project, rawTitle, { keyword = "TODO", agent = "", sid = "", target = "auto" } = {}) {
    const clean = String(rawTitle || "").trim();
    if (!clean || !project || this.disposed) return false;
    let targetPath = target === "journal" ? "" : (project.notePath || "");
    if (targetPath && this.accepts(targetPath)) {
      const file = this.app.vault.getAbstractFileByPath(targetPath);
      if (!file || this.app.metadataCache?.getFileCache?.(file)?.frontmatter?.private === true) targetPath = "";
    } else {
      targetPath = "";
    }

    if (target === "project" && !targetPath) return false;

    if (targetPath) {
      let blocked = false;
      await updateNote(this.plugin, targetPath, (text) => {
        if (isPrivateFrontmatter(text)) { blocked = true; return text; }
        return appendProjectTodoToText(text, clean, { keyword, agent, sid, linkTitle: clean });
      });
      if (blocked) return false;
      this.invalidate(targetPath);
      return true;
    }

    const todayPath = journalPath(this.app, this.settings, dayKeyToday(this.settings));
    if (this.ctx.journal?.ensureNoteFile) await this.ctx.journal.ensureNoteFile(todayPath, "");
    const tagged = clean.includes(`[[${project.name}]]`) ? clean : `[[${project.name}]] ${clean}`;
    const todoLines = formatProjectTodoLines(tagged, { keyword, agent, sid, linkTitle: clean });
    await updateNote(this.plugin, todayPath, (text) => {
      const todoEnd = (() => {
        try { return readJournalLayout(text)?.sections?.todo?.end ?? -1; } catch { return -1; }
      })();
      if (todoEnd >= 0) {
        const eol = detectEol(text);
        const lines = normalizeEol(text).split("\n");
        let at = todoEnd;
        while (at > 0 && !lines[at - 1].trim()) at--;
        lines.splice(at, 0, ...todoLines);
        return restoreEol(lines.join("\n"), eol);
      }
      return appendProjectTodoToText(text, tagged, { keyword, agent, sid, linkTitle: clean });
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
    if (!folder || hasUnsafeWinVaultPath(folder)) throw new Error(t("无法解析项目日志目录"));
    const day = dayKeyToday(this.settings).replace(/_/g, "-");
    const cleanTitle = sanitizeFilename(String(title || "").replace(/\r?\n/g, " "), { fallback: t("梳理") });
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
