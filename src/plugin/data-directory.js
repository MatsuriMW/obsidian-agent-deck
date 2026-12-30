// Move only Agent Deck outputs. A user-selected parent may also contain unrelated notes.
import { isDemoFile, legacyDataPaths, managedDataPaths, memoryPaths, resolveDataPaths } from "../data-paths.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import { normalizeDataDir, normalizeVaultPath, removeEmptyVaultDir } from "../infra/platform.js";
import { isVaultFolder, vaultBasePath, vaultConfigDir, vaultEntry, vaultIgnoresCase } from "../host/host-bridge.js";
import { ensureVaultFolder } from "../notes/updates.js";
import { t } from "../i18n.js";

const within = (p, dir) => p === dir || p.startsWith(dir + "/");
const parentOf = p => p.slice(0, p.lastIndexOf("/"));

// Obsidian's file index can be case-sensitive even when the disk isn't.
// Compare folded keys, but rename using the actual spelling of existing parents.
function migrationPaths(vault) {
  const insensitive = vaultIgnoresCase(vault);
  const key = path => insensitive ? normalizeVaultPath(path).toLowerCase() : normalizeVaultPath(path);
  const indexed = new Map();
  if (insensitive && !vault.getAbstractFileByPathInsensitive) {
    for (const item of vault.getAllLoadedFiles?.() || vault.getFiles?.() || []) {
      indexed.set(key(item.path), item.path);
    }
  }
  const existing = path => {
    if (!insensitive) return path;
    for (let p = path; p; p = p.includes("/") ? parentOf(p) : "") {
      const actual = indexed.get(key(p)) || vaultEntry(vault, p)?.path;
      if (actual) return actual + path.slice(p.length);
    }
    return path;
  };
  return { key, existing };
}

// Older Bases and user-defined views keep their filters, labels and line endings.
function moveBaseFilters(text, from, to, key) {
  return text.replace(/^([ \t]*-[ \t]+['"]?!?file\.(?:inFolder\(\s*|path\s*[!=]=\s*)")([^"\r\n]+)"/gm,
    (line, prefix, path) => within(key(path), key(from)) ? prefix + to + normalizeVaultPath(path).slice(from.length) + '"' : line);
}

// Persist only references to files that actually moved. Reuse the settings undo list.
function collectMovedReferences(s, jobs, moved, changes, pathKey) {
  const targets = new Map(moved.map(({ from, to }) => [pathKey(from), to]));
  const update = (obj, key) => {
    const path = obj?.[key];
    const target = targets.get(pathKey(path));
    if (target) changes.push([obj, key, path, target]);
  };
  for (const job of Object.values(jobs || {})) {
    update(job, "path");
    update(job, "payloadPath");
    update(job, "backgroundFile");
    for (const answer of Object.values(job.backgroundFiles || {})) update(answer, "path");
  }
  for (const entry of Object.values(s.taskBindings || {})) update(entry, "path");
  for (const i of Object.keys(s.dream.backlinked || [])) update(s.dream.backlinked, i);
  const states = s.dream.states || {};
  const entry = Object.keys(states).find(p => pathKey(p) === pathKey(s.dream.path));
  const target = entry && targets.get(pathKey(entry));
  if (target) {
    const from = states[entry], dest = states[target] || {};
    const merged = {
      ...from, ...dest,
      processed: [...new Set([...(from.processed || []), ...(dest.processed || [])])],
      rejected: [...new Map([...(from.rejected || []), ...(dest.rejected || [])].map(item => [item.id, item])).values()],
      index: { ...from.index, ...dest.index },
    };
    const nextStates = { ...states, [target]: merged };
    delete nextStates[entry];
    changes.push([s.dream, "states", states, nextStates]);
  }
  for (const state of Object.values(states)) {
    for (const item of Object.values(state.index || {})) update(item, "path");
  }
  if (s.taskBoardFiles) {
    const boards = Object.fromEntries(Object.entries(s.taskBoardFiles).map(([p, enabled]) => [targets.get(pathKey(p)) || p, enabled]));
    changes.push([s, "taskBoardFiles", s.taskBoardFiles, boards]);
  }
}

export async function migrateDataDirectory(plugin, value) {
  const { host, memory, delegation } = resolveKernelContext(plugin);
  const { app, settings } = host;
  const { dreaming } = memory;
  const { vault } = app;
  const previous = settings.dataDir;
  const source = resolveDataPaths({ dataDir: previous });
  const { key: pathKey, existing } = migrationPaths(vault);
  const old = existing(source.root), next = existing(normalizeDataDir(value));
  const conflicts = [], moved = [];
  if (!next || within(next.toLowerCase(), vaultConfigDir(app).toLowerCase())) {
    throw new Error(t("请输入有效的库内数据目录"));
  }
  const pending = settings.dataMigration;
  if (pending && (pathKey(pending.to) !== pathKey(next) || pathKey(pending.from) !== pathKey(old))) {
    throw new Error(t("数据迁移未完成，请在记录设置中继续迁移到 {dir}", { dir: pending.to }));
  }
  if (next === old) return { moved: 0, conflicts };
  if (old.toLowerCase() === next.toLowerCase() || dreaming?._suppressWatch || dreaming?.busy) {
    throw new Error(t("请使用不同的目录并等待记忆整理结束"));
  }

  for (let p = next; p; p = p.includes("/") ? parentOf(p) : "") {
    const node = vaultEntry(vault, p);
    if (node && !isVaultFolder(node)) throw new Error(t("请输入有效的库内数据目录"));
  }
  const destination = resolveDataPaths({ dataDir: next });
  const { dirs, files } = managedDataPaths(source);
  const { dream } = settings;
  const changes = [], fixed = [], pins = [];
  // A custom path may coincide with the next default. Remember that ambiguity across reloads.
  for (const [obj, key, field] of [
    [dream, "dir", "memoryDir"], [dream, "path", "overview"],
    [dream.share, "dir", "sharedDir"], [settings, "doneArchivePath", "doneArchive"],
  ]) {
    if (!obj?.[key]) continue;
    const current = pathKey(obj[key]);
    if (current === pathKey(source[field]) && !settings.pinnedDataPaths?.some(p => pathKey(p) === current)) {
      changes.push([obj, key, obj[key], existing(destination[field])]);
    } else {
      if (current === pathKey(destination[field])) pins.push(normalizeVaultPath(obj[key]));
      fixed.push(current);
      if (field === "memoryDir") {
        const { memoryBase, memoryHealth } = memoryPaths(current);
        fixed.push(memoryBase, memoryHealth);
      }
    }
  }
  if (pins.length || settings.pinnedDataPaths) changes.push([settings, "pinnedDataPaths", settings.pinnedDataPaths, pins]);
  const oldKey = pathKey(old), nextKey = pathKey(next);
  const managedFiles = new Set(files.map(pathKey));
  const managedDirs = dirs.map(d => pathKey(d) + "/");
  // Only the explicit resume action reconciles files already moved before exit.
  const resumed = [];
  for (const from of pending?.files || []) {
    if (!pathKey(from).startsWith(oldKey + "/") || from.split("/").includes("..")) continue;
    const to = existing(next + "/" + from.slice(old.length + 1));
    if (vaultEntry(vault, from)) continue;
    const file = vaultEntry(vault, to);
    if (!file || isVaultFolder(file)) throw new Error(t("迁移中断，请检查未能移回的文件：{paths}", { paths: from }));
    resumed.push({ from, to: file.path });
  }
  const plan = [];
  for (const file of vault.getFiles()) {
    const from = file.path;
    const fromKey = pathKey(from);
    if (!fromKey.startsWith(oldKey + "/") || (within(nextKey, oldKey) && within(fromKey, nextKey))) continue;
    const rel = from.slice(old.length + 1);
    if (!managedFiles.has(fromKey) && !isDemoFile(rel) && !managedDirs.some(d => fromKey.startsWith(d))) continue;
    if (fixed.some(p => within(fromKey, p))) continue;
    const to = existing(next + "/" + rel);
    if (vaultEntry(vault, to) || fixed.some(p => within(pathKey(to), p))) conflicts.push(from);
    else plan.push({ from, to });
  }

  const created = new Set();
  const rename = async (from, to, track = null) => {
    const file = vault.getAbstractFileByPath(from);
    if (!file || isVaultFolder(file)) throw new Error(from);
    for (let p = parentOf(to); p.includes("/"); p = parentOf(p)) {
      const existing = vaultEntry(vault, p);
      if (existing && !isVaultFolder(existing)) return false;
    }
    await ensureVaultFolder(app, parentOf(to), null, track);
    if (vaultEntry(vault, to) || await vault.adapter?.exists?.(to)) return false;
    if (app.fileManager?.renameFile) await app.fileManager.renameFile(file, to);
    else await vault.rename(file, to);
    return true;
  };
  const empty = new Set();
  const checkpoint = { from: old, to: next, files: [...resumed, ...plan].map(item => item.from) };
  if (dreaming) dreaming.busy = dreaming._suppressWatch = true;
  let saved = false;
  try {
    settings.dataMigration = checkpoint;
    await host.saveSettings({ strictRuntime: true });
    saved = true;
    for (const item of plan) {
      const { from, to } = item;
      if (!await rename(from, to, created)) { conflicts.push(from); continue; }
      moved.push(item);
      for (let p = parentOf(from); within(pathKey(p), oldKey); p = parentOf(p)) {
        empty.add(p);
        if (pathKey(p) === oldKey) break;
      }
    }
    const completed = [...resumed, ...moved];
    const base = completed.find(item => pathKey(item.from) === pathKey(source.memoryBase));
    if (base) {
      const file = vaultEntry(vault, base.to);
      await vault.process(file, current => {
        const updated = moveBaseFilters(current, source.memoryDir, existing(destination.memoryDir), pathKey);
        if (current !== updated) base.edit = { current, updated };
        return updated;
      });
    }
    collectMovedReferences(settings, delegation.jobs, completed, changes, pathKey);
    const retained = new Set([...(settings.retainedDataFiles || []), ...conflicts]);
    for (const { from } of completed) retained.delete(from);
    changes.push([settings, "retainedDataFiles", settings.retainedDataFiles, [...retained]]);
    delete settings.dataMigration;
    settings.dataDir = next;
    for (const [obj, key, , target] of changes) obj[key] = target;
    await host.saveSettings({ strictRuntime: true });
  } catch (error) {
    settings.dataDir = previous;
    for (const [obj, key, prev] of changes) obj[key] = prev;
    const failed = [];
    for (const { from, to, edit } of moved.reverse()) {
      try {
        if (!await rename(to, from)) { failed.push(to); continue; }
        if (edit) await vault.process(vaultEntry(vault, from), text => text === edit.updated ? edit.current : text);
      } catch { failed.push(to); }
    }
    if (failed.length) settings.dataMigration = checkpoint;
    else if (pending) settings.dataMigration = pending;
    else delete settings.dataMigration;
    // The runtime DB may have committed before the host rejected data.json.
    if (saved) {
      try { await host.saveSettings({ strictRuntime: true }); }
      catch (restoreError) {
        settings.dataMigration = checkpoint;
        throw new Error(t("数据迁移未完成，请在记录设置中继续迁移到 {dir}", { dir: next }) + " · " + error.message + " · " + restoreError.message, { cause: restoreError });
      }
    }
    await cleanEmptyFolders(app, created);
    if (failed.length) throw new Error(t("迁移中断，请检查未能移回的文件：{paths}", { paths: failed.join("、") }), { cause: error });
    throw error;
  } finally {
    if (dreaming) {
      dreaming.busy = dreaming._suppressWatch = false;
      dreaming.invalidateContextCache();
    }
  }
  await cleanEmptyFolders(app, empty);
  return { moved: moved.length + resumed.length, conflicts };
}

// Never recursively remove a directory, even if the host has not indexed hidden files.
async function cleanEmptyFolders(app, empty) {
  const { vault } = app;
  const basePath = vaultBasePath(app);
  for (const dir of [...empty].sort((a, b) => b.length - a.length)) {
    // The filesystem watcher may still list a child folder we just removed.
    if (!basePath && vault.getAbstractFileByPath(dir)?.children?.length !== 0) continue;
    try { await removeEmptyVaultDir(basePath, dir, vault.adapter); } catch { /* non-empty on disk */ }
  }
}

function legacyLayoutMappings(legacy, dest) {
  return [
    { from: legacy.doneDir, to: dest.archiveDir },
    { from: legacy.answersDir, to: dest.answersDir },
    { from: legacy.conversationsDir, to: dest.conversationsDir },
    { from: legacy.worklogDir, to: dest.worklogDir },
    { from: legacy.exportsDir, to: dest.exportsDir },
    { from: legacy.draftsDir, to: dest.draftsDir },
    { from: legacy.tasksDir, to: dest.tasksDir },
    { from: legacy.handoffDir, to: dest.handoffDir },
  ];
}

/** Return true when `settings.dataDir` still holds files or default pointers using pre-3-bucket folders. */
export function hasLegacyDataLayout(app, settings) {
  const vault = app?.vault;
  if (!vault || !settings) return false;
  const dest = resolveDataPaths({ dataDir: settings.dataDir });
  const legacy = legacyDataPaths(dest.root);
  const { key: pathKey } = migrationPaths(vault);
  const curDone = settings.doneArchivePath ? pathKey(settings.doneArchivePath) : "";
  if (curDone === pathKey(legacy.doneArchive)) return true;
  const prefixes = legacyLayoutMappings(legacy, dest).map((m) => pathKey(m.from) + "/");
  return (vault.getFiles?.() || []).some((file) => {
    const fk = pathKey(file.path);
    return prefixes.some((pref) => fk.startsWith(pref));
  });
}

/** Safely reorganize pre-3-bucket folders under `settings.dataDir` into `归档/` · `记忆/` · `流转/`. */
export async function consolidateDataLayout(plugin) {
  const { host, memory, delegation } = resolveKernelContext(plugin);
  const { app, settings } = host;
  const { dreaming } = memory;
  const { vault } = app;
  if (settings.dataMigration || dreaming?._suppressWatch || dreaming?.busy) {
    throw new Error(t("请使用不同的目录并等待记忆整理结束"));
  }
  const { key: pathKey, existing } = migrationPaths(vault);
  const dest = resolveDataPaths({ dataDir: settings.dataDir });
  const legacy = legacyDataPaths(dest.root);
  const mappings = legacyLayoutMappings(legacy, dest);
  const changes = [];
  const fixed = [];
  const conflicts = [];
  const moved = [];
  const plan = [];

  let pendingDoneArchiveUpdate = null;
  if (settings.doneArchivePath) {
    const cur = pathKey(settings.doneArchivePath);
    if (cur === pathKey(legacy.doneArchive)) pendingDoneArchiveUpdate = existing(dest.doneArchive);
    else fixed.push(cur);
  }
  if (settings.dream?.share?.dir) fixed.push(pathKey(settings.dream.share.dir));

  for (const file of vault.getFiles?.() || []) {
    const from = file.path;
    const fromKey = pathKey(from);
    if (fixed.some((p) => within(fromKey, p))) continue;
    const map = mappings.find((m) => fromKey.startsWith(pathKey(m.from) + "/"));
    if (!map) continue;
    const rel = from.slice(map.from.length + 1);
    const to = existing(map.to + "/" + rel);
    if (pathKey(from) === pathKey(to)) continue;
    if (vaultEntry(vault, to) || fixed.some((p) => within(pathKey(to), p))) conflicts.push(from);
    else plan.push({ from, to });
  }

  const created = new Set();
  const empty = new Set(mappings.map((m) => existing(m.from)).filter((d) => vaultEntry(vault, d)));
  const rename = async (from, to, track = null) => {
    const file = vault.getAbstractFileByPath(from);
    if (!file || isVaultFolder(file)) throw new Error(from);
    for (let p = parentOf(to); p.includes("/"); p = parentOf(p)) {
      const node = vaultEntry(vault, p);
      if (node && !isVaultFolder(node)) return false;
    }
    await ensureVaultFolder(app, parentOf(to), null, track);
    if (vaultEntry(vault, to) || await vault.adapter?.exists?.(to)) return false;
    if (app.fileManager?.renameFile) await app.fileManager.renameFile(file, to);
    else await vault.rename(file, to);
    return true;
  };

  if (dreaming) dreaming.busy = dreaming._suppressWatch = true;
  try {
    for (const item of plan) {
      if (!await rename(item.from, item.to, created)) { conflicts.push(item.from); continue; }
      moved.push(item);
      for (let p = parentOf(item.from); within(pathKey(p), pathKey(dest.root)); p = parentOf(p)) {
        if (pathKey(p) === pathKey(dest.root)) break;
        empty.add(p);
      }
    }
    if (pendingDoneArchiveUpdate) {
      const legacyKey = pathKey(legacy.doneArchive);
      const destKey = pathKey(dest.doneArchive);
      const movedDone = moved.some((item) => pathKey(item.from) === legacyKey && pathKey(item.to) === destKey);
      const conflictedDone = conflicts.some((p) => pathKey(p) === legacyKey);
      if (movedDone || (!conflictedDone && !vaultEntry(vault, legacy.doneArchive))) {
        changes.push([settings, "doneArchivePath", settings.doneArchivePath, pendingDoneArchiveUpdate]);
      }
    }
    collectMovedReferences(settings, delegation.jobs, moved, changes, pathKey);
    const retained = new Set([...(settings.retainedDataFiles || []), ...conflicts]);
    for (const { from } of moved) retained.delete(from);
    if (conflicts.length || settings.retainedDataFiles) {
      changes.push([settings, "retainedDataFiles", settings.retainedDataFiles, [...retained]]);
    }
    for (const [obj, key, , target] of changes) obj[key] = target;
    await host.saveSettings({ strictRuntime: true });
  } catch (error) {
    for (const [obj, key, prev] of changes) obj[key] = prev;
    for (const { from, to } of [...moved].reverse()) {
      try { await rename(to, from); } catch { /* leave for manual recovery */ }
    }
    await cleanEmptyFolders(app, created);
    throw error;
  } finally {
    if (dreaming) {
      dreaming.busy = dreaming._suppressWatch = false;
      dreaming.invalidateContextCache();
    }
  }
  await cleanEmptyFolders(app, empty);
  return { moved: moved.length, conflicts };
}
