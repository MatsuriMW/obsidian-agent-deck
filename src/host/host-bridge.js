// Host and Electron capability adapter with fallback to OS shell/clipboard/dialog primitives.
// Isolates Electron `remote` / `shell` / `clipboard` and Obsidian host metadata (`isDesktopHost`, `configDir`).

import { execFile } from "node:child_process";
import { toFileUrl, toWinNativePath } from "../infra/platform.js";

/**
 * Safely resolve Electron renderer/main module when running inside Obsidian or an Electron host.
 */
export function getElectronModule() {
  if (/** @type {string} */ (process.platform) === "mobile" || (typeof window !== "undefined" && /** @type {any} */ (window).app?.isMobile)) return null;
  try {
    const req = typeof window !== "undefined" && typeof window.require === "function" ? window.require : (typeof require === "function" ? require : null);
    return req?.("electron") || null;
  } catch { return null; }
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

/**
 * Build safe non-quoting PowerShell invocation args/env for opening external URLs on Windows.
 */
export function winOpenExternalSpec(target, baseEnv = process.env) {
  return {
    file: "powershell.exe",
    args: ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", "Start-Process -FilePath $env:AD_OPEN_URL"],
    options: { windowsHide: true, env: { ...baseEnv, AD_OPEN_URL: String(target || "") } },
  };
}

function dispatchOsOpen(target, platform, execFileFn, cb) {
  if (platform === "win32") {
    const spec = winOpenExternalSpec(target);
    return execFileFn(spec.file, spec.args, spec.options, cb);
  }
  if (platform === "darwin") return execFileFn("/usr/bin/open", [target], cb);
  return execFileFn("xdg-open", [target], cb);
}

const isMobileRuntime = (platform) => platform === "mobile" || (typeof window !== "undefined" && Boolean(/** @type {any} */ (window).app?.isMobile));

function openMobileUrl(target) {
  if (!/^https?:\/\//i.test(target) || typeof window === "undefined" || typeof window.open !== "function") return false;
  window.open(target, "_blank", "noopener,noreferrer");
  return true;
}

function copyViaTextarea(value) {
  if (typeof document === "undefined" || !document.body || typeof document.createElement !== "function") return false;
  const ta = document.createElement("textarea");
  ta.value = value;
  ta.readOnly = true;
  Object.assign(ta.style, { position: "fixed", left: "-9999px" });
  document.body.appendChild(ta);
  try {
    ta.select?.();
    ta.setSelectionRange?.(0, value.length);
    return Boolean(document.execCommand?.("copy"));
  } catch { return false; } finally { ta.remove?.(); }
}

/** Open an external URL or custom protocol deep link via host capability, Electron `shell`, or OS launcher. */
export function openExternal(url, { app = null, platform = process.platform, execFileFn = execFile } = {}) {
  const target = String(url || "").trim();
  if (!target) return false;
  if (isMobileRuntime(platform)) return openMobileUrl(target);
  const fallbackOs = () => { try { dispatchOsOpen(target, platform, execFileFn, () => {}); return true; } catch { return false; } };
  try {
    if (typeof app?.hostBridge?.openExternal === "function") {
      Promise.resolve(app.hostBridge.openExternal(target)).then((res) => { if (res === false) fallbackOs(); }, fallbackOs);
      return true;
    }
  } catch { /* fallback */ }
  try {
    const shell = getElectronModule()?.shell;
    if (shell && typeof shell.openExternal === "function") {
      Promise.resolve(shell.openExternal(target)).catch(fallbackOs);
      return true;
    }
  } catch { /* not electron */ }
  return fallbackOs();
}

/** Open an external URL or custom protocol deep link and resolve whether dispatch succeeded. */
export async function openExternalAsync(url, { app = null, platform = process.platform, execFileFn = execFile } = {}) {
  const target = String(url || "").trim();
  if (!target) return false;
  if (isMobileRuntime(platform)) return openMobileUrl(target);
  try {
    if (typeof app?.hostBridge?.openExternal === "function") {
      const res = await app.hostBridge.openExternal(target);
      if (res !== false) return true;
    }
  } catch { /* fallback */ }
  try {
    const shell = getElectronModule()?.shell;
    if (shell && typeof shell.openExternal === "function") {
      await shell.openExternal(target);
      return true;
    }
  } catch { /* fallback */ }
  return new Promise((resolve) => {
    try { dispatchOsOpen(target, platform, execFileFn, (err) => resolve(!err)); } catch { resolve(false); }
  });
}

/**
 * Reveal or open a local file/directory path via host bridge, Electron `shell.openPath`, or `file://` URL.
 */
export function openLocalPath(targetPath, { app = null, platform = process.platform } = {}) {
  const target = toWinNativePath(String(targetPath || "").trim(), platform);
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
  return url ? openExternal(url, { app, platform }) : false;
}

/** Copy plain text to the system clipboard via host bridge, Electron clipboard, Web Clipboard API, or textarea fallback. */
export function writeClipboard(text, { app = null } = {}) {
  const value = String(text ?? "");
  try {
    if (typeof app?.hostBridge?.writeClipboard === "function") { app.hostBridge.writeClipboard(value); return true; }
  } catch { /* fallback */ }
  try {
    const clipboard = getElectronModule()?.clipboard;
    if (clipboard && typeof clipboard.writeText === "function") { clipboard.writeText(value); return true; }
  } catch { /* not electron */ }
  try {
    if (typeof navigator !== "undefined" && navigator?.clipboard?.writeText) {
      Promise.resolve(navigator.clipboard.writeText(value)).catch(() => copyViaTextarea(value));
      return true;
    }
  } catch { /* unavailable */ }
  return copyViaTextarea(value);
}

function canPickNative(bridgeKey, app = null) {
  return typeof app?.hostBridge?.[bridgeKey] === "function"
    || typeof getElectronRemote()?.dialog?.showOpenDialog === "function";
}

async function pickNativeEntry(kind, defaultPath = "", { app = null, normalize = null, exists = null, platform = process.platform } = {}) {
  const normFn = typeof normalize === "function" ? normalize : (p) => String(p || "").trim();
  const existsFn = typeof exists === "function" ? exists : () => true;
  const normDefault = normFn(defaultPath);
  const effectiveDefault = normDefault && existsFn(normDefault) ? toWinNativePath(normDefault, platform) : "";
  const bridgeKey = kind === "file" ? "pickFile" : "pickFolder";

  try {
    if (typeof app?.hostBridge?.[bridgeKey] === "function") {
      const picked = await app.hostBridge[bridgeKey]({ defaultPath: effectiveDefault });
      return normFn(picked || "");
    }
  } catch { return ""; }

  const dlg = getElectronRemote()?.dialog;
  if (typeof dlg?.showOpenDialog !== "function") return "";
  try {
    const res = await dlg.showOpenDialog({
      properties: kind === "file" ? ["openFile"] : ["openDirectory", "createDirectory"],
      ...(effectiveDefault ? { defaultPath: effectiveDefault } : {}),
    });
    if (!res || res.canceled) return "";
    return normFn(res.filePaths?.[0] || "");
  } catch { return ""; }
}

/** Check whether a native folder picker dialog is available in the current host. */
export function canPickNativeFolder({ app = null } = {}) { return canPickNative("pickFolder", app); }

/** Check whether a native file picker dialog is available in the current host. */
export function canPickNativeFile({ app = null } = {}) { return canPickNative("pickFile", app); }

/** Open a native directory picker dialog and return the normalized selected folder path (or `""`). */
export async function pickNativeFolder(defaultPath = "", opts = {}) { return pickNativeEntry("folder", defaultPath, opts); }

/** Open a native file picker dialog and return the normalized selected file path (or `""`). */
export async function pickNativeFile(defaultPath = "", opts = {}) { return pickNativeEntry("file", defaultPath, opts); }

/**
 * Open a native save-file dialog via host bridge or Electron remote dialog.
 */
export async function showSaveDialog(options = {}, { app = null } = {}) {
  try {
    if (typeof app?.hostBridge?.showSaveDialog === "function") return await app.hostBridge.showSaveDialog(options);
  } catch { return null; }
  const remote = getElectronRemote();
  if (typeof remote?.dialog?.showSaveDialog !== "function") return null;
  return remote.dialog.showSaveDialog(remote.getCurrentWindow?.(), options);
}
