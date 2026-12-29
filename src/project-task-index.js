// On-demand, in-memory projection of project tasks. Markdown remains the source of truth.
import { DEFAULT_PATHS, legacyDataPaths, managedDataPaths, resolveDataPaths } from "./data-paths.js";
import { isDelegatedSession } from "./constants.js";
import { listJournalDays } from "./daily-worklog.js";
import { sessionProjectResolver, projectKey, sidebarProjectKey } from "./project-folders.js";
import { ALL_PROJECTS_ID } from "./project-attention-model.js";
import { createPathExclusion, isPrivateFrontmatter } from "./core/memory-query-core.js";
import { isMarkdownView, readObsidianTasksStatuses } from "./host/host-bridge.js";
import { normalizeProjectFolder, pathKey } from "./infra/platform.js";
import { parseFrontmatterBlock } from "./core/outline.js";
import { normalizeProjectRoot } from "./host/session-paths.js";
import {
  buildVisibleProjectRows,
  isSidebarProjectHidden,
  resolveProjectsDays,
  resolveRecentDays,
  resolveSidebarProjectDetail,
} from "./session-groups.js";
import {
  buildExternalSessionCards,
  collectProjectTasks,
  enrichProjectBoardTasks,
  extractDayFromNotePath,
  parseProjectTaskSource,
  resolveProjectLogFolder,
} from "./project-task-model.js";
import {
  addProjectSubtask,
  addProjectTodo,
  bindProjectNote,
  createProject,
  createProjectLog,
  createProjectNote,
  editProjectTaskTitle,
  replyToProjectTask,
  rewriteProjectTaskLine,
  setProjectTaskEstimate,
  setProjectTaskPriority,
  setProjectTaskStatus,
} from "./project-task-actions.js";
import { locateStatusTask } from "./ui/keyword/task-status.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { KERNEL_EVENTS } from "./kernel/event-bus.js";
import { resolveEffectiveDayCutoff } from "./spiral-compat.js";
import { t } from "./i18n.js";

// Generated copies are not task owners. Planned tasks and done archives remain eligible.
function generatedDirs(settings) {
  const current = resolveDataPaths(settings);
  const defaults = resolveDataPaths({ dataDir: current.root });
  const skip = new Set([
    current.tasksDir,
    defaults.tasksDir,
    DEFAULT_PATHS.tasksDir,
    legacyDataPaths(current.root).tasksDir,
    legacyDataPaths(current.root).doneDir,
    legacyDataPaths(DEFAULT_PATHS.root).tasksDir,
    legacyDataPaths(DEFAULT_PATHS.root).doneDir,
  ]);
  const dirs = [DEFAULT_PATHS, defaults].flatMap(paths =>
    managedDataPaths(paths).dirs.filter(dir => !skip.has(dir)));
  return [...new Set([...dirs, current.memoryDir, current.sharedDir])];
}
const MAX_JOURNAL_SCAN = 60;
const MAX_SNAPSHOT_CACHE = 16;
const READ_CONCURRENCY = 8;
const MAX_DIRTY_REPASSES = 2;
const unique = (items) => [...new Set(items.filter(Boolean))];
function quickTextHash(text) {
  const s = String(text ?? "");
  let h = 2166136261;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `${s.length}:${(h >>> 0).toString(36)}`;
}
const projectOwnsNote = (project, notePath) => project.notePath === notePath || project.notePaths?.includes(notePath);
const dirOfNote = (notePath = "") => {
  const s = String(notePath || "").replace(/\\/g, "/");
  const idx = s.lastIndexOf("/");
  return idx > 0 ? s.slice(0, idx) : "";
};
const baseNoExt = (notePath = "") => String(notePath || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");
const fileInDir = (notePath = "", dir = "") => Boolean(dir && String(notePath || "").replace(/\\/g, "/").startsWith(`${dir}/`));
const hasProjectFrontmatter = (fm) => Boolean(fm && (fm.project || fm["project-name"] || fm["project-note"] || fm["project-folder"] || fm.cwd));
function isDoneArchivePath(notePath, settings, data = resolveDataPaths(settings)) {
  const legacyDone = `${legacyDataPaths(data.root).doneDir}/`;
  const defaultLegacyDone = `${legacyDataPaths(DEFAULT_PATHS.root).doneDir}/`;
  return notePath === data.doneArchive || notePath === DEFAULT_PATHS.doneArchive
    || notePath.startsWith(legacyDone) || notePath.startsWith(defaultLegacyDone);
}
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
    this._snapshotCache = new Map();
    this.revision = 0;
    this._structureRevision = 0;
    this._fileGen = new Map();
    this._reading = new Map();
    this._knownProjects = [];
    this._knownProjectNotePaths = new Set();
    this._scopeCandidates = new Map();
    this._activeCandidatePaths = new Set();
    this._lastScopeProjectId = "";
    this._lastJobs = [];
    this._lastResolvedSig = "";
    this._hasScanned = false;
    this._lastSettingsParseKey = "";
    this._lastSettingsSnapKey = "";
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
    this._snapshotCache.clear();
    if (notePath) {
      this.cache.delete(notePath);
      this._fileGen.set(notePath, (this._fileGen.get(notePath) || 0) + 1);
    } else {
      this._structureRevision++;
      this.cache.clear();
      this._fileGen.clear();
      this._reading.clear();
      this._scopeCandidates.clear();
      this._activeCandidatePaths.clear();
      this._lastResolvedSig = "";
    }
  }

  _settingsParseKey() {
    const structural = Object.entries(this.settings.ui?.sidebarProjects?.details || {})
      .filter(([, v]) => v && (v.notePath || v.hidden))
      .map(([k, v]) => [k, v.notePath || "", Boolean(v.hidden)])
      .sort((a, b) => a[0].localeCompare(b[0]));
    return JSON.stringify([
      this.settings.projectFolders || {}, generatedDirs(this.settings),
      this.settings.doneArchivePath || "", this.settings.delegate?.excludedDirs || [],
      this.templateFolders(), structural,
      this.settings.ui?.sidebarProjects?.folders || [], this.settings.ui?.sidebarProjects?.journalLinks || [],
    ]);
  }

  _settingsSnapshotKey() {
    const s = this.settings;
    return JSON.stringify([
      s.ui?.sidebarProjects?.details || {}, s.autoLogState || {}, s.menuBarAutoTitles || {},
      s.journalDir || "", s.journalFolder || "", s.journalFormat || "",
      s.dayCutoff ?? null, s.dayStartHour ?? null, s.recentDays ?? null, s.projectsDays ?? null, s.sidebarProjectsDays ?? null,
    ]);
  }

  _recordScopeCandidates(projectId, files) {
    if (this._scopeCandidates.size >= MAX_SNAPSHOT_CACHE && !this._scopeCandidates.has(projectId)) {
      const oldest = this._scopeCandidates.keys().next().value;
      if (oldest !== undefined) this._scopeCandidates.delete(oldest);
    }
    this._scopeCandidates.set(projectId, new Set(files.map((f) => f.path)));
    this._activeCandidatePaths = new Set([...this._scopeCandidates.values()].flatMap((set) => [...set]));
  }

  _isPathRelevant(notePath, { editorValue = null } = {}) {
    if (!notePath || !this._hasScanned) return true;
    const mc = this.app?.metadataCache;
    const resolvedLinks = mc?.resolvedLinks;
    if (!resolvedLinks || typeof resolvedLinks !== "object") return true;
    if (this.cache.has(notePath) || this._activeCandidatePaths.has(notePath) || this._knownProjectNotePaths.has(notePath)) return true;
    if (isDoneArchivePath(notePath, this.settings)) return true;
    if (this._knownProjects.some((p) => p.projectDirs?.some((dir) => fileInDir(notePath, dir)))) return true;
    const file = this.app?.vault?.getAbstractFileByPath?.(notePath);
    const fm = file ? mc?.getFileCache?.(file)?.frontmatter : null;
    if (fm && (String(fm.type || "").trim().toLowerCase() === "project" || hasProjectFrontmatter(fm))) return true;
    const out = resolvedLinks[notePath];
    if (out && [...this._knownProjectNotePaths].some((ownPath) => Object.prototype.hasOwnProperty.call(out, ownPath))) return true;
    const unresolved = mc?.unresolvedLinks?.[notePath];
    if (unresolved) {
      const names = new Set(this._knownProjects.flatMap((p) => [projectKey(p.name), ...(p.notePaths || []).map((np) => projectKey(baseNoExt(np)))]));
      for (const linkName of Object.keys(unresolved)) {
        const base = String(linkName || "").replace(/\\/g, "/").split("/").pop().replace(/\.md$/i, "");
        if (base && names.has(projectKey(base))) return true;
      }
    }
    if (extractDayFromNotePath(notePath) && listJournalDays(this.app, this.settings).slice(0, MAX_JOURNAL_SCAN).some((j) => j?.path === notePath)) return true;
    if (typeof editorValue === "string" && editorValue) {
      if (/^\s*(?:type\s*:\s*project|project(?:-name|-note|-folder)?\s*:|cwd\s*:)/im.test(editorValue)) return true;
      if (this._knownProjects.some((p) => p.name && editorValue.includes(p.name))) return true;
    }
    return false;
  }

  _computeResolvedTopologySig(projectsInput = null, candidateFilesInput = null, acceptsInput = null) {
    const mc = this.app?.metadataCache;
    if (!mc?.resolvedLinks || typeof mc.resolvedLinks !== "object" || !this._lastScopeProjectId) return "";
    const accepts = acceptsInput || this.pathFilter();
    const projects = projectsInput || this.projects(accepts);
    const projSig = projects.map((p) => `${p.id}:${(p.notePaths || []).join(",")}:${(p.projectDirs || []).join(",")}`).join("|");
    let candidatePaths;
    if (candidateFilesInput) {
      candidatePaths = candidateFilesInput.map((f) => f.path);
    } else {
      const openEditors = this._collectOpenEditors();
      const allFiles = this.app.vault.getMarkdownFiles().filter((file) => accepts(file.path));
      const scope = this._lastScopeProjectId === ALL_PROJECTS_ID ? projects : projects.find((p) => p.id === this._lastScopeProjectId);
      candidatePaths = this._candidateFilesFor(scope, allFiles, openEditors, this._lastJobs, accepts).map((f) => f.path);
    }
    return `${this._lastScopeProjectId}#${projSig}#${candidatePaths.join("\0")}`;
  }

  start(onChange) {
    if (this.cleanups.length || this.disposed) return;
    this._lastSettingsParseKey = this._settingsParseKey();
    this._lastSettingsSnapKey = this._settingsSnapshotKey();
    const changed = (notePath, opts = {}) => {
      if (notePath && !this.accepts(notePath)) return;
      if (!this._isPathRelevant(notePath, opts)) return;
      this.invalidate(notePath);
      onChange?.();
    };
    const listen = (emitter, event, fn) => {
      if (!emitter?.on) return;
      const ref = emitter.on(event, fn);
      this.cleanups.push(() => { if (typeof ref === "function") ref(); else emitter.offref?.(ref); });
    };
    listen(this.app.vault, "create", (file) => changed(file?.path));
    listen(this.app.vault, "delete", (file) => changed(file?.path));
    listen(this.app.vault, "rename", (file, oldPath) => {
      const newAccepted = file?.path && this.accepts(file.path);
      const oldAccepted = oldPath && this.accepts(oldPath);
      if (!newAccepted && !oldAccepted) return;
      const newRel = newAccepted && this._isPathRelevant(file.path);
      const oldRel = oldAccepted && this._isPathRelevant(oldPath);
      if (!newRel && !oldRel) return;
      if (oldPath) this.invalidate(oldPath);
      if (file?.path) this.invalidate(file.path);
      onChange?.();
    });
    listen(this.app.vault, "modify", (file) => changed(file?.path));
    listen(this.app.metadataCache, "changed", (file) => changed(file?.path));
    listen(this.app.metadataCache, "resolved", () => {
      if (this._hasScanned) {
        const nextSig = this._computeResolvedTopologySig();
        if (nextSig && nextSig === this._lastResolvedSig) return;
        this._lastResolvedSig = nextSig;
      }
      this.revision++;
      this._snapshotCache.clear();
      onChange?.();
    });
    listen(this.app.workspace, "editor-change", (editor, view) => {
      let editorValue = null;
      try { editorValue = typeof editor?.getValue === "function" ? editor.getValue() : null; } catch { editorValue = null; }
      changed(view?.file?.path, { editorValue });
    });
    for (const event of [KERNEL_EVENTS.SETTINGS_CHANGED, KERNEL_EVENTS.DELEGATION_UPDATED, KERNEL_EVENTS.SCAN_COMPLETED]) {
      this.cleanups.push(this.ctx.bus.on(event, () => {
        if (event === KERNEL_EVENTS.SETTINGS_CHANGED) {
          const nextParseKey = this._settingsParseKey();
          const nextSnapKey = this._settingsSnapshotKey();
          if (nextParseKey !== this._lastSettingsParseKey) {
            this._lastSettingsParseKey = nextParseKey;
            this._lastSettingsSnapKey = nextSnapKey;
            this.invalidate();
            onChange?.();
          } else if (nextSnapKey !== this._lastSettingsSnapKey) {
            this._lastSettingsSnapKey = nextSnapKey;
            this._snapshotCache.clear();
            onChange?.();
          }
          return;
        }
        this._snapshotCache.clear();
        onChange?.();
      }));
    }
  }

  _readDedupe(file, stamp, structureRevision, fileGen) {
    const key = `${structureRevision}\0${file.path}\0${stamp}\0${fileGen}`;
    const inflight = this._reading.get(key);
    if (inflight) return inflight;
    let promise;
    try {
      promise = Promise.resolve(this.read(file));
    } catch (err) {
      return Promise.reject(err);
    }
    this._reading.set(key, promise);
    const cleanup = () => {
      if (this._reading.get(key) === promise) this._reading.delete(key);
    };
    promise.then(cleanup, cleanup);
    return promise;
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

  _candidateFilesFor(projectOrList, allFiles, openEditors, jobs = [], accepts = this.pathFilter()) {
    const resolvedLinks = this.app?.metadataCache?.resolvedLinks;
    if (!resolvedLinks || typeof resolvedLinks !== "object") return allFiles;
    const targetProjects = Array.isArray(projectOrList)
      ? projectOrList.filter(Boolean)
      : (projectOrList ? [projectOrList] : []);
    if (!targetProjects.length) return [];

    const candidates = new Set();
    const linkedSeeds = new Set();
    const ownSet = new Set();
    const matchNames = new Set();
    const lowerNames = new Set();
    const projRoots = [];
    const projDirs = [];
    for (const p of targetProjects) {
      for (const np of p.notePaths || (p.notePath ? [p.notePath] : [])) {
        ownSet.add(np);
        candidates.add(np);
        matchNames.add(projectKey(baseNoExt(np)));
      }
      if (p.name) {
        matchNames.add(projectKey(p.name));
        lowerNames.add(p.name.toLowerCase());
      }
      const root = rootKeyOf(p.cwd);
      if (root) projRoots.push(root);
      for (const dir of p.projectDirs || []) projDirs.push(dir);
    }
    for (const p of openEditors.keys()) candidates.add(p);

    const fileByPath = new Map(allFiles.map((f) => [f.path, f]));
    const addMirrorTargets = (seedPath, destSet, secondarySet = null) => {
      const targets = resolvedLinks[seedPath];
      if (!targets) return;
      const seedFile = fileByPath.get(seedPath);
      const fc = seedFile ? this.app.metadataCache?.getFileCache?.(seedFile) : null;
      // When Obsidian provides links/embeds arrays, only `#^blockId` refs can mirror tasks.
      const hasLinkArrays = Boolean(fc && (Array.isArray(fc.links) || Array.isArray(fc.embeds) || Array.isArray(fc.frontmatterLinks)));
      if (hasLinkArrays) {
        for (const ref of [...(fc.embeds || []), ...(fc.links || [])]) {
          const link = String(ref?.link || "");
          if (!link.includes("#^")) continue;
          const resolved = this.resolveReference(link, seedPath, accepts);
          if (resolved) {
            destSet.add(resolved);
            secondarySet?.add(resolved);
          }
        }
        return;
      }
      for (const tPath of Object.keys(targets)) {
        destSet.add(tPath);
        secondarySet?.add(tPath);
      }
    };

    // 1. Incoming backlinks pointing to any target project's notes + 2-hop outgoing mirrors from project notes
    const out1 = new Set();
    for (const [src, targets] of Object.entries(resolvedLinks)) {
      if (!targets) continue;
      if (ownSet.has(src)) {
        addMirrorTargets(src, candidates, out1);
      }
      for (const ownPath of ownSet) {
        if (Object.prototype.hasOwnProperty.call(targets, ownPath)) {
          candidates.add(src);
          linkedSeeds.add(src);
          break;
        }
      }
    }
    for (const mid of out1) addMirrorTargets(mid, candidates);

    // 2. Unresolved links mentioning any target project name or note basename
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

    const fmMatchesTarget = (file, fm) => {
      if (!fm) return false;
      for (const rawVal of [fm.project, fm["project-name"], fm["project-note"]]) {
        const list = Array.isArray(rawVal) ? rawVal : [rawVal];
        for (const val of list) {
          if (val == null || typeof val === "object") continue;
          const name = String(val).replace(/^\[\[|\]\]$/g, "").split(/[|#]/)[0].trim();
          if (!name) continue;
          if (lowerNames.has(name.toLowerCase()) || matchNames.has(projectKey(name))) return true;
          const dest = this.resolveReference(name, file.path, accepts);
          if (dest && ownSet.has(dest)) return true;
        }
      }
      const fmCwd = fm["project-folder"] || fm.cwd;
      if (typeof fmCwd === "string" && fmCwd.trim() && projRoots.length) {
        const key = rootKeyOf(fmCwd) || pathKey(normalizeProjectFolder(fmCwd));
        if (key && projRoots.some((root) => key === root || key.startsWith(`${root}/`))) return true;
      }
      return false;
    };

    const data = resolveDataPaths(this.settings);
    // 3. Files whose cached frontmatter matches a target project, live inside an owned dir, or are done archives
    for (const file of allFiles) {
      const fm = this.app.metadataCache?.getFileCache?.(file)?.frontmatter;
      if (hasProjectFrontmatter(fm) && fmMatchesTarget(file, fm)) {
        candidates.add(file.path);
        linkedSeeds.add(file.path);
      }
      if (projDirs.some((dir) => fileInDir(file.path, dir))) {
        candidates.add(file.path);
        linkedSeeds.add(file.path);
      }
      if (isDoneArchivePath(file.path, this.settings, data)) candidates.add(file.path);
    }

    // Expand 1-hop outgoing mirrors from explicitly associated notes (excludes generic recent journals)
    for (const seed of linkedSeeds) addMirrorTargets(seed, candidates);

    // 4. Jobs bound to target projects
    for (const job of jobs) {
      if (!job?.path) continue;
      const jRoot = rootKeyOf(job.dispatchRoot);
      const jName = job.projectName || job.project;
      if ((jRoot && projRoots.some((root) => jRoot === root || jRoot.startsWith(`${root}/`)))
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

  _runtimeSnapshotSig({ fingerprint, openEditors, allFiles, jobs }) {
    const editorParts = [];
    for (const [p, set] of openEditors) {
      const first = [...set][0];
      let val = "";
      try { val = first?.getValue?.() ?? ""; } catch { val = "?"; }
      editorParts.push(`${p}=${quickTextHash(val)}`);
    }
    const fileParts = allFiles.map((f) => `${f.path}:${f.stat?.mtime ?? ""}:${f.stat?.size ?? ""}:${this.app.metadataCache?.getFileCache?.(f)?.frontmatter?.private === true ? 1 : 0}`);
    const trk = this.ctx.tracking;
    const usage = trk?.usage;
    const metaParts = [];
    if (usage?.meta?.entries) {
      for (const [sid, m] of usage.meta.entries()) {
        metaParts.push(`${sid}:${m?.agent || ""}:${m?.lastAt || 0}:${m?.state || ""}:${m?.cwd || ""}:${m?.title || ""}`);
      }
    }
    const jobParts = jobs.map((j) => `${j.id || ""}:${j.sessionId || ""}:${j.status || ""}:${j.path || ""}:${j.line ?? ""}:${j.blockId || ""}:${j.updatedAt || 0}:${j.dispatchRoot || ""}`);
    const autoParts = [];
    for (const [day, entries] of Object.entries(this.settings.autoLogState || {})) {
      for (const [sid, rec] of Object.entries(entries || {})) {
        autoParts.push(`${day}:${sid}:${rec?.blockId || ""}:${rec?.skip ? 1 : 0}:${rec?.gone ? 1 : 0}:${rec?.agent || ""}`);
      }
    }
    return JSON.stringify([
      this.revision,
      fingerprint,
      editorParts,
      fileParts,
      usage?.files?.size || 0,
      metaParts,
      jobParts,
      autoParts,
      this.settings.projectFolders || {},
      this.settings.ui?.sidebarProjects?.details || {},
      this.settings.ui?.sidebarProjects?.folders || [],
      this.settings.ui?.sidebarProjects?.journalLinks || [],
      this.settings.menuBarAutoTitles || {},
    ]);
  }

  async snapshot(projectId, { includeExternalSessions = true, prefetchedProjects = null, force = false } = {}) {
    let projects = [];
    let revision = this.revision;
    let structureRevision = this._structureRevision;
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
    if (force) this._snapshotCache.clear();
    const taskStatuses = await readObsidianTasksStatuses(this.app);
    if (this.disposed) return empty();
    const dirs = generatedDirs(this.settings), templates = this.templateFolders();
    const accepts = this.pathFilter(dirs, templates);
    projects = (!force && Array.isArray(prefetchedProjects) && prefetchedProjects.length && revision === this.revision)
      ? prefetchedProjects
      : this.projects(accepts);
    const fingerprint = JSON.stringify([projects, dirs, this.settings.doneArchivePath, this.settings.delegate?.excludedDirs, templates, taskStatuses ? [...taskStatuses] : null]);
    if (fingerprint !== this.fingerprint) {
      if (this.fingerprint) this.invalidate();
      this.fingerprint = fingerprint;
    }
    revision = this.revision;
    structureRevision = this._structureRevision;
    this._lastSettingsParseKey = this._settingsParseKey();
    this._lastSettingsSnapKey = this._settingsSnapshotKey();
    this._knownProjects = projects;
    this._knownProjectNotePaths = new Set(projects.flatMap((p) => p.notePaths || (p.notePath ? [p.notePath] : [])));

    const openEditors = this._collectOpenEditors();
    const allFiles = this.app.vault.getMarkdownFiles().filter((file) => accepts(file.path));
    const alive = new Set(allFiles.map((file) => file.path));
    for (const cachedPath of this.cache.keys()) if (!alive.has(cachedPath)) this.cache.delete(cachedPath);

    const initialProject = projects.find((p) => p.id === projectId) || null;
    const usageMeta = this.ctx.tracking.usage?.meta;
    const resolve = sessionProjectResolver(this.settings, this.ctx.tracking.usage?.clientProjectFolders?.());
    // Resolve before candidate pruning so closed notes match open editors.
    const jobs = [];
    for (const job of Object.values(this.ctx.delegation.jobs || {})) {
      const meta = usageMeta?.get(job?.sessionId);
      if (!job || job.remoteHost || meta?.remoteHost) continue;
      jobs.push({ ...job, ...resolve(meta?.assignedProject || meta?.cwd ? meta : job) });
    }
    const cacheKey = `${projectId}|${includeExternalSessions ? 1 : 0}`;
    const snapSig = this._runtimeSnapshotSig({ fingerprint, openEditors, allFiles, jobs });
    if (!force) {
      const hit = this._snapshotCache.get(cacheKey);
      if (hit && hit.sig === snapSig) {
        this._snapshotCache.delete(cacheKey);
        this._snapshotCache.set(cacheKey, hit);
        return hit.snapshot;
      }
    }
    const files = this._candidateFilesFor(isAll ? projects : initialProject, allFiles, openEditors, jobs, accepts);
    this._lastScopeProjectId = projectId;
    this._lastJobs = jobs;
    this._recordScopeCandidates(projectId, files);
    this._lastResolvedSig = this._computeResolvedTopologySig(projects, files, accepts);
    this._hasScanned = true;

    const resolveProjectByNote = new Map();
    const resolveProjectByLowerName = new Map();
    for (const p of projects) {
      for (const np of p.notePaths || (p.notePath ? [p.notePath] : [])) {
        if (!resolveProjectByNote.has(np)) resolveProjectByNote.set(np, []);
        resolveProjectByNote.get(np).push(p.id);
      }
      const low = p.name.toLowerCase();
      if (!resolveProjectByLowerName.has(low)) resolveProjectByLowerName.set(low, []);
      resolveProjectByLowerName.get(low).push(p.id);
    }
    const resolveProjectFor = (sourcePath) => (target) => {
      const name = String(target || "").replace(/^\[\[|\]\]$/g, "").split(/[|#]/)[0].trim();
      const dest = this.resolveReference(name, sourcePath, accepts);
      if (dest) return resolveProjectByNote.get(dest) || [];
      // Display names can differ from filenames; ambiguous names never merge projects.
      const matches = resolveProjectByLowerName.get(name.toLowerCase()) || [];
      return matches.length === 1 ? matches : [];
    };

    const results = new Array(files.length);
    const seenGen = new Array(files.length).fill(0);
    const privatePaths = new Set();

    const processFile = async (idx, activeEditors) => {
      const file = files[idx];
      const liveFile = this.app?.vault?.getAbstractFileByPath
        ? this.app.vault.getAbstractFileByPath(file.path)
        : file;
      if (!liveFile) {
        this.cache.delete(file.path);
        privatePaths.delete(file.path);
        results[idx] = null;
        return;
      }
      if (this.disposed || structureRevision !== this._structureRevision) return;
      const genBefore = this._fileGen.get(file.path) || 0;
      seenGen[idx] = genBefore;
      const metadata = this.app.metadataCache?.getFileCache?.(liveFile)?.frontmatter || {};
      if (metadata.private === true) {
        privatePaths.add(file.path);
        this.cache.delete(file.path);
        results[idx] = null;
        return;
      }
      try {
        const editing = this.editorText(file.path, activeEditors);
        const stamp = `${liveFile.stat?.mtime ?? ""}:${liveFile.stat?.size ?? ""}`;
        let entry = this.cache.get(file.path);
        if (!entry || entry.stamp !== stamp || entry.editing !== editing) {
          const raw = editing === undefined
            ? await this._readDedupe(liveFile, stamp, structureRevision, genBefore)
            : editing;
          if (this.disposed || structureRevision !== this._structureRevision) return;
          if (isPrivateFrontmatter(raw)) {
            privatePaths.add(file.path);
            this.cache.delete(file.path);
            results[idx] = null;
            return;
          }
          const resolveProject = resolveProjectFor(file.path);
          const meta = projectMetadata(raw);
          const own = resolveProjectByNote.get(file.path) || [];
          const dirOwners = !own.length && !meta.project && !meta["project-name"] && !meta["project-note"] && !meta["project-folder"] && !meta.cwd
            ? matchDirProject(file.path, projects)
            : [];
          const defaults = own.length ? own : unique([
            ...[meta.project, meta["project-name"], meta["project-note"]].flatMap((value) => (Array.isArray(value) ? value : [value]).flatMap(resolveProject)),
            ...projectForDirectory(meta["project-folder"] || meta.cwd, projects),
            ...dirOwners,
          ]);
          const parsed = parseProjectTaskSource(raw, {
            sourcePath: file.path,
            defaultProjects: defaults,
            resolveProject,
            resolveReference: (target) => this.resolveReference(target, file.path, accepts),
            taskStatuses,
            noteDate: typeof meta.date === "string" ? meta.date : "",
          });
          entry = { stamp, editing, parsed };
          const latestPrivate = this.app.metadataCache?.getFileCache?.(liveFile)?.frontmatter?.private === true;
          if (!this.disposed && structureRevision === this._structureRevision
            && (this._fileGen.get(file.path) || 0) === genBefore && !latestPrivate) {
            this.cache.set(file.path, entry);
          }
        }
        privatePaths.delete(file.path);
        results[idx] = { parsed: entry.parsed };
      } catch {
        this.cache.delete(file.path);
        results[idx] = { unreadable: true };
      }
    };

    const runIndices = async (indices, activeEditors) => {
      if (!indices.length) return;
      let cursor = 0;
      const workerCount = Math.min(READ_CONCURRENCY, indices.length);
      const workers = Array.from({ length: workerCount }, async () => {
        while (cursor < indices.length) {
          if (this.disposed || structureRevision !== this._structureRevision) return;
          const idx = indices[cursor++];
          await processFile(idx, activeEditors);
        }
      });
      await Promise.all(workers);
    };

    // Fast synchronous partition: warm cache hits skip worker scheduling entirely.
    const toProcess = [];
    for (let i = 0; i < files.length; i++) {
      if (this.disposed || structureRevision !== this._structureRevision) return empty();
      const file = files[i];
      seenGen[i] = this._fileGen.get(file.path) || 0;
      const metadata = this.app.metadataCache?.getFileCache?.(file)?.frontmatter || {};
      if (metadata.private === true) {
        privatePaths.add(file.path);
        this.cache.delete(file.path);
        continue;
      }
      try {
        const editing = this.editorText(file.path, openEditors);
        const stamp = `${file.stat?.mtime ?? ""}:${file.stat?.size ?? ""}`;
        const entry = this.cache.get(file.path);
        if (entry && entry.stamp === stamp && entry.editing === editing) {
          results[i] = { parsed: entry.parsed };
          continue;
        }
      } catch {
        this.cache.delete(file.path);
        results[i] = { unreadable: true };
        continue;
      }
      toProcess.push(i);
    }

    await runIndices(toProcess, openEditors);
    if (this.disposed || structureRevision !== this._structureRevision) return empty();

    // Bounded re-read of ONLY files invalidated mid-scan so cold scans never starve.
    for (let pass = 0; pass < MAX_DIRTY_REPASSES; pass++) {
      const dirtyIndices = [];
      for (let i = 0; i < files.length; i++) {
        if ((this._fileGen.get(files[i].path) || 0) !== seenGen[i]) dirtyIndices.push(i);
      }
      if (!dirtyIndices.length) break;
      const freshEditors = this._collectOpenEditors();
      await runIndices(dirtyIndices, freshEditors);
      if (this.disposed || structureRevision !== this._structureRevision) return empty();
    }
    for (let i = 0; i < files.length; i++) {
      if ((this._fileGen.get(files[i].path) || 0) !== seenGen[i]) return empty();
    }

    const sources = [];
    let unreadable = 0;
    for (const r of results) {
      if (r?.parsed) sources.push(r.parsed);
      else if (r?.unreadable) unreadable++;
    }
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
        ...owned.flatMap((job) => projectForDirectory(job.dispatchRoot, projects)),
        ...(meta && !meta.remoteHost ? projectForDirectory(resolve(meta).dispatchRoot, projects) : []),
      ]);
      return { ...task, projects: inferred };
    }).filter((task) => {
      if (!project) return false;
      if (isAll) return task.projects.some((id) => projectById.has(id));
      return task.projects.includes(project.id);
    });

    const sessions = this._allSessions();
    const enrichProj = isAll
      ? { notePaths: projects.flatMap((p) => p.notePaths || (p.notePath ? [p.notePath] : [])) }
      : project;
    const dayCutoffHours = resolveEffectiveDayCutoff(this.app, this.settings, this.ctx.tracking?._standaloneDayCutoff);
    const { tasks: enrichedTasks, seenSids } = enrichProjectBoardTasks({
      tasks: matchedTasks,
      project: enrichProj,
      sessions,
      jobs: this.ctx.delegation?.jobs || {},
      usageMeta,
      dayCutoffHours,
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
            resolve,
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
          resolve,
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

    const result = { project, projects, tasks, externalSessions, logNotes, unreadable, stale: false };
    if (this.revision === revision) {
      if (this._snapshotCache.size >= MAX_SNAPSHOT_CACHE) {
        const oldest = this._snapshotCache.keys().next().value;
        if (oldest !== undefined) this._snapshotCache.delete(oldest);
      }
      this._snapshotCache.set(cacheKey, { sig: snapSig, snapshot: result });
    }
    return result;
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

  setStatus(task, keyword) { return setProjectTaskStatus(this, task, keyword); }
  _rewriteTaskLine(task, transformLine) { return rewriteProjectTaskLine(this, task, transformLine); }
  setPriority(task, level) { return setProjectTaskPriority(this, task, level); }
  setEstimate(task, minutes) { return setProjectTaskEstimate(this, task, minutes); }
  editTitle(task, nextTitle) { return editProjectTaskTitle(this, task, nextTitle); }
  addSubtask(parentTask, rawTitle, opts) { return addProjectSubtask(this, parentTask, rawTitle, opts); }
  replyToTask(task, answer, opts) { return replyToProjectTask(this, task, answer, opts); }
  bindProjectNote(project, rawPath) { return bindProjectNote(this, project, rawPath); }
  createProjectNote(project, opts) { return createProjectNote(this, project, opts); }
  createProject(opts) { return createProject(this, opts); }
  addTodo(project, rawTitle, opts) { return addProjectTodo(this, project, rawTitle, opts); }
  createProjectLog(project, opts) { return createProjectLog(this, project, opts); }
}
