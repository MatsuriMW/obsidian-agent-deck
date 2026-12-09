// On-demand, in-memory projection of project tasks. Markdown remains the source of truth.
import { projectFolderEntries } from "./project-folders.js";
import { isPathExcluded, isPrivateFrontmatter } from "./memory-query-core.js";
import { isMarkdownView, readObsidianTasksStatuses } from "./host-bridge.js";
import { normalizeProjectFolder, pathKey } from "./platform.js";
import { parseFrontmatterBlock } from "./outline.js";
import { parseProjectTaskSource, collectProjectTasks } from "./project-task-model.js";
import { applyStatusChoice, locateStatusTask } from "./task-status.js";
import { serializeNote } from "./note-updates.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { KERNEL_EVENTS } from "./kernel/event-bus.js";
import { t } from "./i18n.js";

// Generated copies are not task owners. Planned tasks and done/ archives remain eligible.
const GENERATED_DIRS = ["Agent Deck/派发", "Agent Deck/Answers", "Agent Deck/交接", "Agent Deck/工作日志", "Agent Deck/locales", "Agent Deck/记忆"];
const STATUS_CHOICES = new Set(["TODO", "todo4AI", "DOING", "TOREVIEW", "NEEDOK", "DONE", "PAUSED", "CANCELLED"]);
const unique = (items) => [...new Set(items.filter(Boolean))];
const projectOwnsNote = (project, notePath) => project.notePath === notePath || project.notePaths?.includes(notePath);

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
  const folder = normalizeProjectFolder(cwd);
  if (!folder) return [];
  const key = pathKey(folder);
  const matches = projects.filter((p) => {
    const root = pathKey(p.cwd);
    return root && (key === root || key.startsWith(`${root}/`));
  }).sort((a, b) => b.cwd.length - a.cwd.length);
  if (!matches.length) return [];
  const nearest = matches.filter((project) => pathKey(project.cwd) === pathKey(matches[0].cwd));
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

  sourceEditors(notePath) {
    const editors = new Set();
    const direct = this.ctx.host.sourceViewForPath?.(notePath);
    if (direct?.editor) editors.add(direct.editor);
    this.app?.workspace?.iterateAllLeaves?.((leaf) => {
      const view = leaf?.view;
      if (isMarkdownView(view) && view.file?.path === notePath && (!view.getMode || view.getMode() === "source") && view.editor) editors.add(view.editor);
    });
    return [...editors];
  }

  editorText(notePath) {
    const texts = [...new Set(this.sourceEditors(notePath).map((editor) => editor.getValue()))];
    if (texts.length > 1) throw new Error(t("任务已变化，请重新点击状态关键词"));
    return texts.length ? texts[0] : undefined;
  }

  projects() {
    const metadata = new Map();
    const noteMetadata = (file) => {
      if (!file || !this.accepts(file.path)) return null;
      if (metadata.has(file.path)) return metadata.get(file.path);
      let meta = null;
      try {
        const editing = this.editorText(file.path);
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
      if (candidate && !noteMetadata(candidate)) return [];
      const notePath = candidate?.path || "";
      return [{ id: entry.name, name: entry.name, cwd: entry.path, notePath, notePaths: notePath ? [notePath] : [] }];
    });
    const projects = [...registered];
    for (const file of this.app.vault.getMarkdownFiles()) {
      const meta = noteMetadata(file);
      if (typeof meta?.type !== "string" || meta.type.trim().toLowerCase() !== "project") continue;
      const name = typeof meta["project-name"] === "string" ? meta["project-name"].trim() : "";
      const cwd = normalizeProjectFolder(meta["project-folder"] || meta.cwd || "");
      const byNote = registered.filter((project) => projectOwnsNote(project, file.path));
      const byDirectory = cwd ? registered.filter((project) => pathKey(project.cwd) === pathKey(cwd)) : [];
      const existing = byNote.length === 1 ? byNote[0] : (byDirectory.length === 1 ? byDirectory[0] : null);
      if (existing) {
        if (!existing.notePaths.includes(file.path)) existing.notePaths.push(file.path);
        existing.notePath ||= file.path;
      } else {
        projects.push({ id: `note:${file.path}`, name: name || file.basename, cwd, notePath: file.path, notePaths: [file.path] });
      }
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
    for (const event of ["create", "delete", "rename"]) listen(this.app.vault, event, () => changed());
    listen(this.app.vault, "modify", (file) => changed(file?.path));
    listen(this.app.metadataCache, "changed", (file) => changed(file?.path));
    listen(this.app.metadataCache, "resolved", () => changed());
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

  async read(file) {
    const text = this.editorText(file.path);
    if (text !== undefined) return text;
    return this.ctx.host.readNote ? this.ctx.host.readNote(file.path) : this.app.vault.read(file);
  }

  resolveReference(target, sourcePath) {
    const dest = this.app?.metadataCache?.getFirstLinkpathDest?.(String(target || "").split("#")[0], sourcePath);
    return dest?.extension === "md" && this.accepts(dest.path) ? dest.path : "";
  }

  async snapshot(projectId) {
    let projects = this.projects();
    let revision = this.revision;
    const empty = () => ({ project: projects.find((p) => p.id === projectId) || null, projects, tasks: [], unreadable: 0, stale: true });
    if (this.disposed) return empty();
    const taskStatuses = await readObsidianTasksStatuses(this.app);
    if (this.disposed || revision !== this.revision) return empty();
    const fingerprint = JSON.stringify([projects, this.settings.delegate?.excludedDirs, this.templateFolders(), taskStatuses ? [...taskStatuses] : null]);
    if (fingerprint !== this.fingerprint) { this.invalidate(); this.fingerprint = fingerprint; }
    revision = this.revision;
    const files = this.app.vault.getMarkdownFiles().filter((file) => this.accepts(file.path));
    const alive = new Set(files.map((file) => file.path));
    for (const cachedPath of this.cache.keys()) if (!alive.has(cachedPath)) this.cache.delete(cachedPath);
    const sources = [], privatePaths = new Set();
    let unreadable = 0;
    for (const file of files) {
      if (this.disposed || revision !== this.revision) return empty();
      const metadata = this.app.metadataCache?.getFileCache?.(file)?.frontmatter || {};
      if (metadata.private === true) { privatePaths.add(file.path); this.cache.delete(file.path); continue; }
      try {
        const editing = this.editorText(file.path);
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
          const defaults = own.length ? own : unique([
            ...[meta.project, meta["project-name"], meta["project-note"]].flatMap((value) => (Array.isArray(value) ? value : [value]).flatMap(resolveProject)),
            ...projectForDirectory(meta["project-folder"] || meta.cwd, projects),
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
    const jobs = Object.values(this.ctx.delegation.jobs || {});
    const tasks = collectProjectTasks(sources).map((task) => {
      const owned = jobs.filter((job) => job.path === task.sourcePath && (task.blockId ? job.blockId === task.blockId : job.line === task.line && job.lineText === task.raw));
      const meta = task.sid ? this.ctx.tracking.usage?.meta?.get?.(task.sid) : null;
      // Explicit Markdown association wins; runtime cwd is only a fallback for bound tasks.
      const inferred = task.projects.length ? task.projects : unique([
        ...owned.flatMap((job) => projectForDirectory(job.cwd, projects)),
        ...projectForDirectory(meta?.cwd, projects),
      ]);
      return { ...task, projects: inferred };
    }).filter((task) => project && task.projects.includes(project.id));
    return { project, projects, tasks, unreadable, stale: false };
  }

  async source(task) {
    if (this.disposed || !this.accepts(task?.sourcePath)) throw new Error(t("任务已变化，请重新点击状态关键词"));
    const file = this.app.vault.getAbstractFileByPath(task.sourcePath);
    if (!file || this.app.metadataCache?.getFileCache?.(file)?.frontmatter?.private === true) throw new Error(t("任务已变化，请重新点击状态关键词"));
    const text = await this.read(file);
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
    return { file, line, raw: current.raw, keepIds: new Set(tasks.map((item) => item.blockId).filter(Boolean)) };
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
        keepIds: target.keepIds,
        validate: (text) => {
          if (this.disposed || !this.accepts(task.sourcePath) || isPrivateFrontmatter(text)
            || this.app.metadataCache?.getFileCache?.(target.file)?.frontmatter?.private === true) throw new Error(t("任务已变化，请重新点击状态关键词"));
          this.editorText(task.sourcePath); // Divergent live buffers must not be overwritten.
        },
      });
      this.invalidate(task.sourcePath);
    });
  }
}
