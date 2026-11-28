// Host and Electron capability adapter with fallback to OS shell/clipboard/dialog primitives.
// Isolates Electron `remote` / `shell` / `clipboard` and Obsidian host metadata (`isDesktopHost`, `configDir`).

import { execFile } from "node:child_process";
import { toFileUrl } from "./platform.js";

/**
 * Safely resolve Electron renderer/main module when running inside Obsidian or an Electron host.
 */
export function getElectronModule() {
  try {
    const req = typeof window !== "undefined" && typeof window.require === "function"
      ? window.require
      : (typeof require === "function" ? require : null);
    return req?.("electron") || null;
  } catch {
    return null;
  }
}

/**
 * Safely resolve `@electron/remote` (or legacy `electron.remote`) when available.
 */
export function getElectronRemote() {
  return getElectronModule()?.remote || null;
}

/**
 * Whether Agent Deck is hosted inside an independent desktop shell (e.g. Outline Journal)
 * that owns the native Tray / Menu Bar icon.
 */
export function isDesktopHost(app) {
  return Boolean(app?.isDesktopHost);
}

export function hostManagesPluginUpdates(app) {
  return app?.hostBridge?.managesPluginUpdates === true;
}

/**
 * Resolve the active Vault configuration directory name (e.g. `.obsidian` or `.outline-journal`).
 */
export function vaultConfigDir(app) {
  return String(app?.vault?.configDir || "").replace(/^\/+|\/+$/g, "") || ".obsidian";
}

/**
 * Resolve the local filesystem root path of the active Vault.
 */
export function vaultBasePath(app) {
  return app?.vault?.adapter?.getBasePath?.() || app?.vault?.adapter?.basePath || "";
}

/**
 * Open an external URL or custom protocol deep link via host capability, Electron shell, or OS launcher.
 */
export function openExternal(url, { app = null, platform = process.platform } = {}) {
  const target = String(url || "").trim();
  if (!target) return false;
  try {
    if (typeof app?.hostBridge?.openExternal === "function") {
      Promise.resolve(app.hostBridge.openExternal(target)).catch(() => {});
      return true;
    }
  } catch { /* fallback */ }
  try {
    const shell = getElectronModule()?.shell;
    if (shell && typeof shell.openExternal === "function") {
      Promise.resolve(shell.openExternal(target)).catch(() => {});
      return true;
    }
  } catch { /* not electron */ }
  try {
    if (platform === "win32") execFile("cmd.exe", ["/c", "start", "", target], { windowsHide: true }, () => {});
    else if (platform === "darwin") execFile("/usr/bin/open", [target], () => {});
    else execFile("xdg-open", [target], () => {});
    return true;
  } catch {
    return false;
  }
}

/**
 * Open an external URL or custom protocol deep link and resolve whether dispatch succeeded.
 */
export function openExternalAsync(url, { app = null, platform = process.platform } = {}) {
  const target = String(url || "").trim();
  if (!target) return Promise.resolve(false);
  try {
    if (typeof app?.hostBridge?.openExternal === "function") {
      return Promise.resolve(app.hostBridge.openExternal(target)).then((res) => res !== false, () => false);
    }
  } catch { /* fallback */ }
  try {
    const shell = getElectronModule()?.shell;
    if (shell && typeof shell.openExternal === "function") {
      return Promise.resolve(shell.openExternal(target)).then(() => true, () => false);
    }
  } catch { /* not electron */ }
  return new Promise((resolve) => {
    try {
      const done = (err) => resolve(!err);
      if (platform === "win32") execFile("cmd.exe", ["/c", "start", "", target], { windowsHide: true }, done);
      else if (platform === "darwin") execFile("/usr/bin/open", [target], done);
      else execFile("xdg-open", [target], done);
    } catch {
      resolve(false);
    }
  });
}

/**
 * Reveal or open a local file/directory path via host bridge, Electron `shell.openPath`, or `file://` URL.
 */
export function openLocalPath(targetPath, { app = null } = {}) {
  const target = String(targetPath || "").trim();
  if (!target) return false;
  try {
    if (typeof app?.hostBridge?.openPath === "function") {
      Promise.resolve(app.hostBridge.openPath(target)).catch(() => {});
      return true;
    }
  } catch { /* fallback */ }
  try {
    const shell = getElectronModule()?.shell;
    if (shell && typeof shell.openPath === "function") {
      return shell.openPath(target);
    }
  } catch { /* fallback */ }
  const url = toFileUrl(target);
  return url ? openExternal(url, { app }) : false;
}

/**
 * Copy plain text to the system clipboard via host bridge, Electron clipboard, or Web Clipboard API.
 */
export function writeClipboard(text, { app = null } = {}) {
  const value = String(text ?? "");
  try {
    if (typeof app?.hostBridge?.writeClipboard === "function") {
      app.hostBridge.writeClipboard(value);
      return true;
    }
  } catch { /* fallback */ }
  try {
    const clipboard = getElectronModule()?.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") {
      clipboard.writeText(value);
      return true;
    }
  } catch { /* not electron */ }
  try {
    if (typeof navigator !== "undefined" && navigator?.clipboard?.writeText) {
      navigator.clipboard.writeText(value);
      return true;
    }
  } catch { /* unavailable */ }
  return false;
}

/**
 * Check whether a native folder picker dialog is available in the current host.
 */
export function canPickNativeFolder({ app = null } = {}) {
  return typeof app?.hostBridge?.pickFolder === "function"
    || typeof getElectronRemote()?.dialog?.showOpenDialog === "function";
}

/**
 * Open a native directory picker dialog and return the normalized selected folder path (or `""`).
 */
export async function pickNativeFolder(defaultPath = "", { app = null, normalize = null, exists = null } = {}) {
  const normFn = typeof normalize === "function" ? normalize : (p) => String(p || "").trim();
  const existsFn = typeof exists === "function" ? exists : () => true;
  const normDefault = normFn(defaultPath);
  const effectiveDefault = normDefault && existsFn(normDefault) ? normDefault : "";

  try {
    if (typeof app?.hostBridge?.pickFolder === "function") {
      const picked = await app.hostBridge.pickFolder({ defaultPath: effectiveDefault });
      return normFn(picked || "");
    }
  } catch {
    return "";
  }

  const dlg = getElectronRemote()?.dialog;
  if (typeof dlg?.showOpenDialog !== "function") return "";
  try {
    const res = await dlg.showOpenDialog({
      properties: ["openDirectory", "createDirectory"],
      ...(effectiveDefault ? { defaultPath: effectiveDefault } : {}),
    });
    if (!res || res.canceled) return "";
    return normFn(res.filePaths?.[0] || "");
  } catch {
    return "";
  }
}

/**
 * Open a native save-file dialog via host bridge or Electron remote dialog.
 */
export async function showSaveDialog(options = {}, { app = null } = {}) {
  try {
    if (typeof app?.hostBridge?.showSaveDialog === "function") {
      return await app.hostBridge.showSaveDialog(options);
    }
  } catch {
    return null;
  }
  const remote = getElectronRemote();
  if (typeof remote?.dialog?.showSaveDialog !== "function") return null;
  return remote.dialog.showSaveDialog(remote.getCurrentWindow?.(), options);
}
