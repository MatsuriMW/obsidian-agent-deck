// Pure host capability and cross-realm vault inspection helpers.
// Safe to import across Obsidian, Electron desktop shells (e.g. Outline Journal), and Node tests.

/**
 * Whether Agent Deck is hosted inside an independent desktop shell (e.g. Outline Journal)
 * that owns the native Tray / Menu Bar icon.
 */
export function isDesktopHost(app) {
  return Boolean(app?.isDesktopHost);
}

/** Whether the primary platform modifier key is held (`Cmd` on macOS, `Ctrl`/`Meta` on Windows & Linux). */
export function isPrimaryMod(event, platform = process.platform) {
  if (!event) return false;
  return platform === "darwin" ? Boolean(event.metaKey) : Boolean(event.ctrlKey || event.metaKey);
}

export function hostManagesPluginUpdates(app) {
  return app?.hostBridge?.managesPluginUpdates === true;
}

export const HOST_CAPABILITY_KEYS = Object.freeze([
  "isDesktopHost",
  "managesPluginUpdates",
  "hasOpenExternal",
  "hasOpenPath",
  "hasWriteClipboard",
  "hasPickFolder",
  "hasShowSaveDialog",
  "hasLocalTracking",
  "configDir",
]);

/**
 * Snapshot the active host adapter capabilities for Obsidian, Electron desktop shells (e.g. Outline Journal), or Node tests.
 */
export function createHostCapabilities(app) {
  const bridge = app?.hostBridge;
  return {
    isDesktopHost: isDesktopHost(app),
    managesPluginUpdates: hostManagesPluginUpdates(app),
    hasOpenExternal: typeof bridge?.openExternal === "function",
    hasOpenPath: typeof bridge?.openPath === "function",
    hasWriteClipboard: typeof bridge?.writeClipboard === "function",
    hasPickFolder: typeof bridge?.pickFolder === "function",
    hasShowSaveDialog: typeof bridge?.showSaveDialog === "function",
    hasLocalTracking: typeof app?.localTracking?.isEnabled === "function",
    configDir: vaultConfigDir(app),
  };
}

/**
 * Cross-realm safe MarkdownView check (safe across Obsidian, Electron/Outline Journal shims, and Node test stubs).
 */
export function isMarkdownView(view) {
  if (!view || typeof view !== "object") return false;
  if (typeof view.getViewType === "function") return view.getViewType() === "markdown";
  if (view.constructor?.name === "MarkdownView") return true;
  return Boolean(view.editor && "file" in view);
}

/**
 * Cross-realm safe TFile check without hardcoding `instanceof TFile`.
 */
export function isVaultFile(file) {
  if (!file || typeof file !== "object") return false;
  if (file.constructor?.name === "TFile") return true;
  return typeof file.path === "string" && typeof file.extension === "string" && !Array.isArray(file.children);
}

/**
 * Cross-realm safe TFolder check without hardcoding `instanceof TFolder`.
 */
export function isVaultFolder(folder) {
  if (!folder || typeof folder !== "object") return false;
  if (folder.constructor?.name === "TFolder") return true;
  return typeof folder.path === "string" && Array.isArray(folder.children);
}

export const vaultIgnoresCase = vault => vault?.adapter?.insensitive ?? (process.platform === "win32" || process.platform === "darwin");

export function vaultEntry(vault, path) {
  return vault?.getAbstractFileByPath?.(path) ?? (vaultIgnoresCase(vault) ? vault?.getAbstractFileByPathInsensitive?.(path) : null);
}

/** Resolve the active Vault configuration directory name. */
export function vaultConfigDir(app) {
  return String(app?.vault?.configDir || "").replace(/^\/+|\/+$/g, "") || ".obsidian";
}

// Tasks keeps its status registry private. Read the enabled plugin's saved
// configuration on demand so edits there apply without restarting Agent Deck.
export async function readObsidianTasksStatuses(app) {
  const plugin = app?.plugins?.plugins?.["obsidian-tasks-plugin"];
  if (typeof plugin?.loadData !== "function") return undefined;
  try {
    const settings = (await plugin.loadData())?.statusSettings;
    const statuses = new Map();
    for (const group of [settings?.coreStatuses, settings?.customStatuses]) {
      if (!Array.isArray(group)) continue;
      for (const status of group) {
        if (!status || typeof status.symbol !== "string" || !/^[^\r\n]$/u.test(status.symbol) || statuses.has(status.symbol)) continue;
        statuses.set(status.symbol, status);
      }
    }
    return statuses.size ? statuses : undefined;
  } catch {
    return undefined;
  }
}

/** Resolve the local filesystem root path of the active Vault. */
export function vaultBasePath(app) {
  return app?.vault?.adapter?.getBasePath?.() || app?.vault?.adapter?.basePath || "";
}
