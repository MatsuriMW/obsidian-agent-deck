import * as J from "../journal/index.js";
import { isMarkdownView, vaultEntry } from "../host/host-bridge.js";
import { normalizeEol, restoreEol, transformPreservingEol } from "../infra/platform.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

const queues = new WeakMap();

function resolveOpenSourceView(plugin, notePath) {
  if (!notePath) return null;
  const direct = resolveKernelContext(plugin).host?.viewForPath?.(notePath);
  if (direct) return direct;
  let found = null;
  resolveKernelContext(plugin).host?.app?.workspace?.iterateAllLeaves?.((leaf) => {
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
  if (resolveKernelContext(plugin).host?._unloaded) return false;
  const normBase = normalizeEol(base);
  const normNext = normalizeEol(next);
  if (normBase === normNext) return true;
  const isFileObj = Boolean(fileOrPath && typeof fileOrPath === "object");
  const notePath = typeof fileOrPath === "string" ? fileOrPath : (fileOrPath?.path || "");
  if (!isFileObj && notePath) {
    const known = typeof resolveKernelContext(plugin).host.app?.vault?.getAbstractFileByPath === "function"
      ? resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(notePath)
      : undefined;
    if (known === null) return false;
  }

  const view = explicitView || resolveOpenSourceView(plugin, notePath);
  if (view && (!view.getMode || view.getMode() === "source")) {
    const viewRaw = view.editor?.getValue?.();
    const viewNorm = normalizeEol(viewRaw);
    if (view.editor?.cm?.composing || viewRaw == null || viewNorm !== normBase) return false;
    const change = J.diffLines(viewNorm, normNext);
    if (change) view.editor.transaction({ changes: [change] });
    return true;
  }

  const file = isFileObj
    ? fileOrPath
    : (notePath ? resolveKernelContext(plugin).host.app?.vault?.getAbstractFileByPath?.(notePath) : null);
  if (file && resolveKernelContext(plugin).host.app?.vault?.process) {
    let ok = false;
    await resolveKernelContext(plugin).host.app.vault.process(file, (cur) => {
      ok = normalizeEol(cur) === normBase;
      return ok ? restoreEol(normNext, cur) : cur;
    });
    return ok;
  }
  if (notePath && resolveKernelContext(plugin).host.readNote && resolveKernelContext(plugin).host.writeNote) {
    const cur = await resolveKernelContext(plugin).host.readNote(notePath);
    if (normalizeEol(cur) !== normBase) return false;
    await resolveKernelContext(plugin).host.writeNote(notePath, restoreEol(normNext, cur));
    return true;
  }
  if (file && resolveKernelContext(plugin).host.app?.vault?.read && resolveKernelContext(plugin).host.app?.vault?.modify) {
    const cur = await resolveKernelContext(plugin).host.app.vault.read(file);
    if (cur !== base) return false;
    await resolveKernelContext(plugin).host.app.vault.modify(file, next);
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

export async function ensureVaultFolder(app, folderPath, plugin = null, created = null) {
  const vault = app?.vault;
  if (!vault) return;
  let cur = "";
  for (const part of String(folderPath || "").replace(/\\/g, "/").split("/").filter(Boolean)) {
    cur = cur ? `${cur}/${part}` : part;
    const create = async () => {
      if (vaultEntry(vault, cur)) return;
      await vault.createFolder(cur);
      created?.add(cur);
    };
    if (plugin) await serializeNote(plugin, cur, create);
    else await create();
  }
}

export async function applyNoteUpdate(plugin, path, transform) {
  // Let Chinese/Japanese IME composition finish before touching the editor.
  while (!resolveKernelContext(plugin).host._unloaded && resolveKernelContext(plugin).host.viewForPath?.(path)?.editor.cm?.composing) {
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  if (resolveKernelContext(plugin).host._unloaded) return;
  // 笔记已经不在库里（被删/改名）时不要动残留的编辑器：写进一个没有文件的编辑器，
  // 结果是内容跑到别的笔记上（2026-11-18 真机踩过，覆盖掉了一篇交接卡）。
  const known = typeof resolveKernelContext(plugin).host.app?.vault?.getAbstractFileByPath === "function" ? resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(path) : undefined;
  if (known === null) return;
  const view = resolveKernelContext(plugin).host.viewForPath?.(path);
  if (view && (!view.getMode || view.getMode() === "source")) {
    const before = view.editor.getValue();
    const next = transform(before);
    const change = J.diffLines(before, next);
    if (change) view.editor.transaction({ changes: [change] });
    return;
  }
  const file = resolveKernelContext(plugin).host.app?.vault?.getAbstractFileByPath(path);
  if (file && resolveKernelContext(plugin).host.app.vault.process) {
    await resolveKernelContext(plugin).host.app.vault.process(file, (raw) => transformPreservingEol(raw, transform));
    return;
  }
  const before = resolveKernelContext(plugin).host.readNote ? await resolveKernelContext(plugin).host.readNote(path) : await resolveKernelContext(plugin).host.app.vault.read(file);
  const next = transformPreservingEol(before, transform);
  if (next !== before) {
    if (resolveKernelContext(plugin).host.writeNote) await resolveKernelContext(plugin).host.writeNote(path, next);
    else await resolveKernelContext(plugin).host.app.vault.modify(file, next);
  }
}

export function updateNote(plugin, path, transform) {
  return serializeNote(plugin, path, () => applyNoteUpdate(plugin, path, transform));
}
