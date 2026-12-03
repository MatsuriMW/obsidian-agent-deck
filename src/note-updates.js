import * as J from "./journal.js";
import { isMarkdownView } from "./host-bridge.js";

const queues = new WeakMap();

function resolveOpenSourceView(plugin, notePath) {
  if (!notePath) return null;
  const direct = plugin?.viewForPath?.(notePath);
  if (direct) return direct;
  let found = null;
  plugin?.app?.workspace?.iterateAllLeaves?.((leaf) => {
    const v = leaf?.view;
    if (!found && isMarkdownView(v) && v.file && v.file.path === notePath && v.getMode && v.getMode() === "source") {
      found = v;
    }
  });
  return found;
}

/**
 * Optimistically commit `next` only if the note's current content still equals `base`
 * and the editor is not composing IME text. Returns `false` when aborted or conflicted.
 */
export async function commitNoteIfUnchanged(plugin, fileOrPath, base, next, { view: explicitView = null } = {}) {
  if (plugin?._unloaded) return false;
  if (base === next) return true;
  const isFileObj = Boolean(fileOrPath && typeof fileOrPath === "object");
  const notePath = typeof fileOrPath === "string" ? fileOrPath : (fileOrPath?.path || "");
  if (!isFileObj && notePath) {
    const known = typeof plugin.app?.vault?.getAbstractFileByPath === "function"
      ? plugin.app.vault.getAbstractFileByPath(notePath)
      : undefined;
    if (known === null) return false;
  }

  const view = explicitView || resolveOpenSourceView(plugin, notePath);
  if (view && (!view.getMode || view.getMode() === "source")) {
    if (view.editor?.cm?.composing || view.editor?.getValue?.() !== base) return false;
    const change = J.diffLines(base, next);
    if (change) view.editor.transaction({ changes: [change] });
    return true;
  }

  const file = isFileObj
    ? fileOrPath
    : (notePath ? plugin.app?.vault?.getAbstractFileByPath?.(notePath) : null);
  if (file && plugin.app?.vault?.process) {
    let ok = false;
    await plugin.app.vault.process(file, (cur) => {
      ok = cur === base;
      return ok ? next : cur;
    });
    return ok;
  }
  if (notePath && plugin.readNote && plugin.writeNote) {
    const cur = await plugin.readNote(notePath);
    if (cur !== base) return false;
    await plugin.writeNote(notePath, next);
    return true;
  }
  if (file && plugin.app?.vault?.read && plugin.app?.vault?.modify) {
    const cur = await plugin.app.vault.read(file);
    if (cur !== base) return false;
    await plugin.app.vault.modify(file, next);
    return true;
  }
  return false;
}

// Queue the whole read/merge/write transaction, independently for each note.
export function serializeNote(plugin, path, task) {
  let pending = queues.get(plugin);
  if (!pending) queues.set(plugin, pending = new Map());
  const next = (pending.get(path) || Promise.resolve()).catch(() => {}).then(task);
  pending.set(path, next);
  return next.finally(() => { if (pending.get(path) === next) pending.delete(path); });
}

export async function ensureVaultFolder(app, folderPath) {
  const vault = app?.vault;
  if (!vault) return;
  let cur = "";
  for (const part of String(folderPath || "").split("/").filter(Boolean)) {
    cur = cur ? `${cur}/${part}` : part;
    if (!vault.getAbstractFileByPath(cur)) await vault.createFolder(cur);
  }
}

export function updateNote(plugin, path, transform) {
  return serializeNote(plugin, path, async () => {
    // Let Chinese/Japanese IME composition finish before touching the editor.
    while (!plugin._unloaded && plugin.viewForPath?.(path)?.editor.cm?.composing) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    if (plugin._unloaded) return;
    // 笔记已经不在库里（被删/改名）时不要动残留的编辑器：写进一个没有文件的编辑器，
    // 结果是内容跑到别的笔记上（2026-11-18 真机踩过，覆盖掉了一篇交接卡）。
    const known = typeof plugin.app?.vault?.getAbstractFileByPath === "function" ? plugin.app.vault.getAbstractFileByPath(path) : undefined;
    if (known === null) return;
    const view = plugin.viewForPath?.(path);
    if (view && (!view.getMode || view.getMode() === "source")) {
      const before = view.editor.getValue();
      const next = transform(before);
      const change = J.diffLines(before, next);
      if (change) view.editor.transaction({ changes: [change] });
      return;
    }
    const file = plugin.app?.vault?.getAbstractFileByPath(path);
    if (file && plugin.app.vault.process) {
      await plugin.app.vault.process(file, transform);
      return;
    }
    const before = plugin.readNote ? await plugin.readNote(path) : await plugin.app.vault.read(file);
    const next = transform(before);
    if (next !== before) {
      if (plugin.writeNote) await plugin.writeNote(path, next);
      else await plugin.app.vault.modify(file, next);
    }
  });
}
