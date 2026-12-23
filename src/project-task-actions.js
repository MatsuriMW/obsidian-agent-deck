// Project task board writeback actions (status, inline fields, subtasks, replies, project notes/logs).
import { dayKeyToday, journalPath } from "./constants.js";
import { readJournalLayout } from "./journal-layout.js";
import {
  ensureProjectFolderOnDisk,
  ensureSidebarProjects,
  folderExists,
  normalizeProjectFolder,
  patchSidebarProjectDetail,
  readSidebarProjectDetail,
  rememberProjectFolder,
  sidebarProjectKey,
} from "./project-folders.js";
import { normalizeProjectRoot } from "./host/session-paths.js";
import { isPrivateFrontmatter } from "./core/memory-query-core.js";
import { applyNoteUpdate, serializeNote, updateNote } from "./note-updates.js";
import { detectEol, normalizeEol, restoreEol, sanitizeFilename } from "./infra/platform.js";
import { vaultEntry } from "./host/host-bridge.js";
import {
  appendProjectLogIndexEntry,
  appendProjectTodoToText,
  buildProjectLogNoteTemplate,
  buildProjectNoteTemplate,
  defaultProjectNotePath,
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
import { t } from "./i18n.js";

const STATUS_CHOICES = new Set([
  "TODO", "LATER", "todo4AI", "DOING", "PAUSED", "TOREVIEW", "NEEDOK", "DONE",
  "CANCELLED", "CANCELED", "FAILED", "SUSPENDED", "WAITING", "WAIT", "QUEUED", "ERRORED", "HITLIMIT", "DELEGATED",
]);

export async function setProjectTaskStatus(index, task, keyword) {
  if (!STATUS_CHOICES.has(keyword)) throw new Error(t("任务已变化，请重新点击状态关键词"));
  return serializeNote(index.plugin, task.sourcePath, async () => {
    const target = await index.target(task);
    if (index.sourceEditors(task.sourcePath).some((editor) => editor.cm?.composing)) throw new Error(t("任务已变化，请重新点击状态关键词"));
    await applyStatusChoice(index.plugin, { path: target.file.path, raw: target.raw }, keyword, {
      allowCheckboxOnly: true,
      keepIds: (currentText) => new Set(
        parseProjectTaskSource(currentText, { sourcePath: target.file.path, taskStatuses: target.taskStatuses })
          .tasks.map((item) => item.blockId).filter(Boolean),
      ),
      validate: (text) => {
        if (index.disposed || !index.accepts(task.sourcePath) || isPrivateFrontmatter(text)
          || index.app.metadataCache?.getFileCache?.(target.file)?.frontmatter?.private === true) throw new Error(t("任务已变化，请重新点击状态关键词"));
        index.editorText(task.sourcePath); // Divergent live buffers must not be overwritten.
      },
    });
    index.invalidate(task.sourcePath);
  });
}

export async function rewriteProjectTaskLine(index, task, transformLine) {
  if (!task || task.kind === "session" || task.conflict || index.disposed) return false;
  return serializeNote(index.plugin, task.sourcePath, async () => {
    const target = await index.target(task);
    if (index.sourceEditors(task.sourcePath).some((editor) => editor.cm?.composing)) throw new Error(t("任务已变化，请重新点击状态关键词"));
    let blocked = false;
    await applyNoteUpdate(index.plugin, target.file.path, (text) => {
      if (isPrivateFrontmatter(text) || index.app.metadataCache?.getFileCache?.(target.file)?.frontmatter?.private === true) {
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
    index.invalidate(task.sourcePath);
    return true;
  });
}

export function setProjectTaskPriority(index, task, level) {
  return rewriteProjectTaskLine(index, task, (line) => rewriteTaskLinePriority(line, level));
}

export function setProjectTaskEstimate(index, task, minutes) {
  return rewriteProjectTaskLine(index, task, (line) => rewriteTaskLineEstimate(line, minutes));
}

export function editProjectTaskTitle(index, task, nextTitle) {
  return rewriteProjectTaskLine(index, task, (line) => rewriteTaskLineTitle(line, nextTitle));
}

export async function addProjectSubtask(index, parentTask, rawTitle, { keyword = "TODO" } = {}) {
  const clean = String(rawTitle || "").trim();
  if (!clean || !parentTask || parentTask.kind === "session" || index.disposed) return false;
  return serializeNote(index.plugin, parentTask.sourcePath, async () => {
    const target = await index.target(parentTask);
    let blocked = false;
    await applyNoteUpdate(index.plugin, target.file.path, (text) => {
      if (isPrivateFrontmatter(text) || index.app.metadataCache?.getFileCache?.(target.file)?.frontmatter?.private === true) {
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
    index.invalidate(parentTask.sourcePath);
    return true;
  });
}

export async function replyToProjectTask(index, task, answer, { continueSession = false } = {}) {
  const clean = String(answer || "").trim();
  if (!task || task.kind === "session" || !clean || index.disposed) return false;
  const apply = index.ctx.delegation?.applyReply;
  if (typeof apply !== "function") throw new Error(t("回复接口不可用"));
  const target = await index.target(task);
  await apply(target.file.path, target.line, {
    questionText: task.pendingQuestion || "",
    questionId: task.pendingQuestionId || "",
    answer: clean,
    continueSession,
  });
  index.invalidate(task.sourcePath);
  return true;
}

export async function bindProjectNote(index, project, rawPath) {
  if (index.disposed || !project) throw new Error(t("请先选择一个项目"));
  const notePath = safeVaultRelPath(rawPath);
  if (!notePath || !index.accepts(notePath)) throw new Error(t("项目笔记路径无效或位于排除目录内"));
  const file = vaultEntry(index.app?.vault, notePath);
  if (!file) throw new Error(t("未找到笔记：{path}", { path: notePath }));
  const boundPath = file.path || notePath;
  const cached = index.app.metadataCache?.getFileCache?.(file)?.frontmatter;
  if (cached?.private === true) throw new Error(t("私密项目笔记禁止自动写入"));
  const text = await index.read(file, { fresh: true });
  if (isPrivateFrontmatter(text)) throw new Error(t("私密项目笔记禁止自动写入"));
  const sp = ensureSidebarProjects(index.settings);
  const key = sidebarProjectKey({ cwd: project.cwd || "", id: project.id, name: project.name });
  patchSidebarProjectDetail(sp.details, key, project, { notePath: boundPath });
  await index.ctx.host?.saveSettings?.();
  for (const view of index.ctx.ui?.views || []) view.render?.();
  index.invalidate(boundPath);
  return { path: boundPath };
}

export async function createProjectNote(index, project, { path = "" } = {}) {
  if (index.disposed || !project) throw new Error(t("请先选择一个项目"));
  const rawClean = safeVaultRelPath(path);
  const notePath = rawClean
    ? (/\.md$/i.test(rawClean) ? rawClean : `${rawClean}.md`)
    : defaultProjectNotePath(project, { defaultFolder: index.app?.fileManager?.getNewFileParent?.("")?.path || "" });
  if (!notePath || !index.accepts(notePath)) throw new Error(t("项目笔记路径无效或位于排除目录内"));

  let created = false;
  let targetNotePath = notePath;
  const existing = vaultEntry(index.app?.vault, notePath);
  if (existing) {
    targetNotePath = existing.path || notePath;
    const cached = index.app.metadataCache?.getFileCache?.(existing)?.frontmatter;
    if (cached?.private === true || isPrivateFrontmatter(await index.read(existing, { fresh: true }))) {
      throw new Error(t("私密项目笔记禁止自动写入"));
    }
  } else {
    if (hasUnsafeWinVaultPath(notePath)) throw new Error(t("项目笔记路径无效或位于排除目录内"));
    const folder = notePath.includes("/") ? notePath.slice(0, notePath.lastIndexOf("/")) : "";
    if (folder) {
      let acc = "";
      for (const seg of folder.split("/").filter(Boolean)) {
        acc = acc ? `${acc}/${seg}` : seg;
        if (!vaultEntry(index.app.vault, acc)) {
          try { await index.app.vault.createFolder(acc); } catch { /* ignore existing folder */ }
        }
      }
    }
    await index.app.vault.create(notePath, buildProjectNoteTemplate({ projectName: project.name, cwd: project.cwd || "" }));
    created = true;
  }

  const bound = await index.bindProjectNote(project, targetNotePath);
  return { path: bound.path, created };
}

/** Create a new project (vault note only, local folder, or both) and refresh sidebar/index. */
export async function createProject(index, {
  name = "",
  notePath = "",
  cwd = "",
  createNote = true,
  createFolder = false,
} = {}) {
  if (index.disposed) throw new Error(t("请先选择一个项目"));
  const cleanName = String(name || "").replace(/[\r\n]+/g, " ").trim();
  if (!cleanName) throw new Error(t("请输入项目名称"));
  const rawCwd = String(cwd || "").trim();
  if (!createNote && !rawCwd) throw new Error(t("请至少选择创建项目笔记或填写本地文件夹"));

  let normCwd = "";
  let folderCreated = false;
  if (rawCwd) {
    normCwd = normalizeProjectFolder(rawCwd);
    if (!normCwd || !normalizeProjectRoot(normCwd)) throw new Error(t("本地文件夹路径无效"));
    if (!folderExists(normCwd)) {
      if (!createFolder) throw new Error(t("找不到这个本地文件夹，请勾选自动创建或重新选择"));
      const ensured = ensureProjectFolderOnDisk(normCwd);
      if (!ensured.ok) {
        if (ensured.error === "MOBILE_UNSUPPORTED") {
          throw new Error(t("移动端暂不支持新建本地文件夹，请留空以创建纯笔记项目"));
        }
        throw new Error(ensured.error === "INVALID_PATH" ? t("本地文件夹路径无效") : ensured.error);
      }
      normCwd = ensured.path;
      folderCreated = Boolean(ensured.created);
    }
    rememberProjectFolder(index.settings, cleanName, normCwd);
    const sp = ensureSidebarProjects(index.settings);
    const spKey = sidebarProjectKey({ cwd: normCwd });
    const existingDetail = readSidebarProjectDetail(spKey, { cwd: normCwd }, sp.details);
    if (existingDetail?.hidden) {
      patchSidebarProjectDetail(sp.details, spKey, { cwd: normCwd }, (prev) => {
        delete prev.hidden;
        return prev;
      });
    }
    await index.ctx.host?.saveSettings?.();
  }

  let finalNotePath = "";
  let noteCreated = false;
  if (createNote) {
    const rawClean = safeVaultRelPath(notePath);
    const resolvedPath = rawClean
      ? (/\.md$/i.test(rawClean) ? rawClean : `${rawClean}.md`)
      : defaultProjectNotePath(
        { name: cleanName, cwd: normCwd },
        { defaultFolder: index.app?.fileManager?.getNewFileParent?.("")?.path || "" },
      );
    if (!resolvedPath || !index.accepts(resolvedPath) || hasUnsafeWinVaultPath(resolvedPath)) {
      throw new Error(t("项目笔记路径无效或位于排除目录内"));
    }
    const targetProject = { id: normCwd ? cleanName : `note:${resolvedPath}`, name: cleanName, cwd: normCwd };
    const noteRes = await createProjectNote(index, targetProject, { path: resolvedPath });
    finalNotePath = noteRes.path;
    noteCreated = Boolean(noteRes.created);
  }

  index.invalidate();
  for (const view of index.ctx.ui?.views || []) view.render?.();
  return {
    id: normCwd ? cleanName : `note:${finalNotePath}`,
    name: cleanName,
    cwd: normCwd,
    notePath: finalNotePath,
    noteCreated,
    folderCreated,
  };
}

export async function addProjectTodo(index, project, rawTitle, { keyword = "TODO", agent = "", sid = "", target = "auto" } = {}) {
  const clean = String(rawTitle || "").trim();
  if (!clean || !project || index.disposed) return false;
  let targetPath = target === "journal" ? "" : (project.notePath || "");
  if (targetPath && index.accepts(targetPath)) {
    const file = vaultEntry(index.app.vault, targetPath);
    if (!file || index.app.metadataCache?.getFileCache?.(file)?.frontmatter?.private === true) targetPath = "";
    else targetPath = file.path || targetPath;
  } else {
    targetPath = "";
  }

  if (target === "project" && !targetPath) return false;

  if (targetPath) {
    let blocked = false;
    await updateNote(index.plugin, targetPath, (text) => {
      if (isPrivateFrontmatter(text)) { blocked = true; return text; }
      return appendProjectTodoToText(text, clean, { keyword, agent, sid, linkTitle: clean });
    });
    if (blocked) return false;
    index.invalidate(targetPath);
    return true;
  }

  const todayPath = journalPath(index.app, index.settings, dayKeyToday(index.settings));
  if (index.ctx.journal?.ensureNoteFile) await index.ctx.journal.ensureNoteFile(todayPath, "");
  const tagged = clean.includes(`[[${project.name}]]`) ? clean : `[[${project.name}]] ${clean}`;
  const todoLines = formatProjectTodoLines(tagged, { keyword, agent, sid, linkTitle: clean });
  await updateNote(index.plugin, todayPath, (text) => {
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
  index.invalidate(todayPath);
  return true;
}

export async function createProjectLog(index, project, { title = "", summary = "" } = {}) {
  if (index.disposed || !project?.notePath || !index.accepts(project.notePath)) {
    throw new Error(t("请先为项目创建并关联顶层项目笔记"));
  }
  const projFile = vaultEntry(index.app.vault, project.notePath);
  if (!projFile || index.app.metadataCache?.getFileCache?.(projFile)?.frontmatter?.private === true) {
    throw new Error(t("请先为项目创建并关联顶层项目笔记"));
  }
  const projPath = projFile.path || project.notePath;
  const projText = await index.read(projFile, { fresh: true });
  if (isPrivateFrontmatter(projText)) throw new Error(t("私密项目笔记禁止自动写入"));

  const folder = resolveProjectLogFolder(project);
  if (!folder || hasUnsafeWinVaultPath(folder)) throw new Error(t("无法解析项目日志目录"));
  const day = dayKeyToday(index.settings).replace(/_/g, "-");
  const cleanTitle = sanitizeFilename(String(title || "").replace(/\r?\n/g, " "), { fallback: t("梳理") });
  const fileName = `${day} ${cleanTitle}.md`;
  const logPath = `${folder}/${fileName}`;
  if (!index.accepts(logPath)) throw new Error(t("日志路径位于排除目录内"));

  let created = false;
  let logFile = vaultEntry(index.app.vault, logPath);
  if (!logFile) {
    let acc = "";
    for (const seg of folder.split("/").filter(Boolean)) {
      acc = acc ? `${acc}/${seg}` : seg;
      if (!vaultEntry(index.app.vault, acc)) {
        try { await index.app.vault.createFolder(acc); } catch { /* ignore existing folder */ }
      }
    }
    logFile = await index.app.vault.create(logPath, buildProjectLogNoteTemplate({
      projectName: project.name,
      day,
      title: cleanTitle,
    }));
    created = true;
  }
  const actualLogPath = logFile?.path || logPath;

  await updateNote(index.plugin, projPath, (text) => (
    isPrivateFrontmatter(text)
      ? text
      : appendProjectLogIndexEntry(text, {
        logPath: actualLogPath,
        label: fileName.replace(/\.md$/i, ""),
        summary,
      }).text
  ));

  index.invalidate(projPath);
  index.invalidate(actualLogPath);
  const openTarget = vaultEntry(index.app.vault, actualLogPath) || logFile;
  if (openTarget && typeof index.app.workspace?.getLeaf === "function") {
    await index.app.workspace.getLeaf("tab").openFile(openTarget);
  }
  return { path: actualLogPath, created };
}
