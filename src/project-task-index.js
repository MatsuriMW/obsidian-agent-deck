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
    if (notePath) this.cache.delete(notePath);
    else this.cache.clear();
  }

  start(onChange) {
    if (this.cleanups.length || this.disposed) return;
    const changed = (notePath) => {
      if (notePath && !this.accepts(notePath)) return;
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
      if (oldPath) this.invalidate(oldPath);
      this.invalidate(file?.path);
      onChange?.();
    });
    listen(this.app.vault, "modify", (file) => changed(file?.path));
    listen(this.app.metadataCache, "changed", (file) => changed(file?.path));
    listen(this.app.metadataCache, "resolved", () => { this.revision++; this._snapshotCache.clear(); onChange?.(); });
    listen(this.app.workspace, "editor-change", (_editor, view) => changed(view?.file?.path));
    for (const event of [KERNEL_EVENTS.SETTINGS_CHANGED, KERNEL_EVENTS.DELEGATION_UPDATED, KERNEL_EVENTS.SCAN_COMPLETED]) {
      this.cleanups.push(this.ctx.bus.on(event, () => {
        if (event === KERNEL_EVENTS.SETTINGS_CHANGED) this.invalidate();
        else this._snapshotCache.clear();
        onChange?.();
      }));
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
      const legacyDone = legacyDataPaths(data.root).doneDir + "/";
      const defaultLegacyDone = legacyDataPaths(DEFAULT_PATHS.root).doneDir + "/";
      if (file.path === data.doneArchive || file.path === DEFAULT_PATHS.doneArchive || file.path.startsWith(legacyDone) || file.path.startsWith(defaultLegacyDone)) candidates.add(file.path);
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
      const jRoot = rootKeyOf(job.dispatchRoot);
      const jName = job.projectName || job.project;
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
    if (this.disposed || revision !== this.revision) return empty();
    const dirs = generatedDirs(this.settings), templates = this.templateFolders();
    const accepts = this.pathFilter(dirs, templates);
    projects = (!force && Array.isArray(prefetchedProjects) && prefetchedProjects.length && revision === this.revision)
      ? prefetchedProjects
      : this.projects(accepts);
    const fingerprint = JSON.stringify([projects, dirs, this.settings.doneArchivePath, this.settings.delegate?.excludedDirs, templates, taskStatuses ? [...taskStatuses] : null]);
    if (fingerprint !== this.fingerprint) { this.invalidate(); this.fingerprint = fingerprint; }
    revision = this.revision;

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
          const parsed = parseProjectTaskSource(raw, {
            sourcePath: file.path,
            defaultProjects: defaults,
            resolveProject,
            resolveReference: (target) => this.resolveReference(target, file.path, accepts),
            taskStatuses,
            noteDate: typeof meta.date === "string" ? meta.date : "",
          });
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
    if (this._snapshotCache.size >= MAX_SNAPSHOT_CACHE) {
      const oldest = this._snapshotCache.keys().next().value;
      if (oldest !== undefined) this._snapshotCache.delete(oldest);
    }
    this._snapshotCache.set(cacheKey, { sig: snapSig, snapshot: result });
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
