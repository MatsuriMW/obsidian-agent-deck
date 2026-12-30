// Shared project-folder attribution, conflict detection, and validation for delegation, handoff, and workbench flows.

import { ancestorLines } from "../core/outline.js";
import {
  folderExists,
  normalizeProjectFolder,
  projectCandidatesFromTask,
  projectFolderEntries,
  projectKey,
  resolveProjectForTask,
  sameFolder,
  suggestProjectForTask,
} from "./folders.js";
import { isGitWorktreeDir } from "../context-core/task-handoff.js";
import { t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export function collectFolderOptions(settings, plugin) {
  const entries = projectFolderEntries(settings);
  const recent = (resolveKernelContext(plugin).delegation?.projectFolderSuggestions?.(8) || [])
    .filter((r) => r?.path && !entries.some((e) => sameFolder(e.path, r.path)));
  return { entries, recent };
}

export function resolveTaskProjectState(plugin, path, lines, block, { preferredCwd = "" } = {}) {
  const contextLines = ancestorLines(lines, block.start);
  const projectHint = resolveKernelContext(plugin).host.settings?.autoProjectFolder === false ? null : resolveProjectForTask({
    settings: resolveKernelContext(plugin).host.settings,
    notePath: path,
    contextLines,
    blockText: block.text,
  });
  const projectSuggest = suggestProjectForTask({
    settings: resolveKernelContext(plugin).host.settings,
    recent: resolveKernelContext(plugin).delegation.projectFolderSuggestions?.(8) || [],
    notePath: path,
    contextLines,
    blockText: block.text,
  });
  // Note path says X, but the task itself names an unregistered recent Y:
  // prefer the task-level signal and let the user confirm.
  const projectConflict = !!(projectHint && projectSuggest && !sameFolder(projectSuggest.path, projectHint.path));
  // A task-level name that is neither registered nor a resolvable note is
  // probably another project; surface it instead of silently using the note path.
  let projectAlt = null;
  if (projectHint && !projectConflict) {
    const registered = new Set(projectFolderEntries(resolveKernelContext(plugin).host.settings).map((e) => projectKey(e.name)));
    const hintKey = projectKey(projectHint.name);
    projectAlt = projectCandidatesFromTask({ blockText: block.text })
      .find((name) => {
        const key = projectKey(name);
        if (!key || key === hintKey || registered.has(key)) return false;
        return !resolveKernelContext(plugin).host.app?.metadataCache?.getFirstLinkpathDest?.(name, path);
      }) || null;
  }
  let cwd = "";
  let customCwd = false;
  let selectedName = "";
  if (preferredCwd) {
    const normPref = normalizeProjectFolder(preferredCwd);
    if (normPref && folderExists(normPref) && !sameFolder(normPref, resolveKernelContext(plugin).host.vaultPath)) {
      cwd = normPref;
      const entries = projectFolderEntries(resolveKernelContext(plugin).host.settings);
      const regHit = entries.find((e) => sameFolder(e.path, normPref));
      if (regHit) {
        selectedName = regHit.name;
      } else {
        customCwd = true;
        const recentHit = (resolveKernelContext(plugin).delegation.projectFolderSuggestions?.(8) || []).find((r) => sameFolder(r.path, normPref));
        const worktreeOwner = isGitWorktreeDir(normPref) ? (projectHint?.name || projectSuggest?.name || "") : "";
        selectedName = worktreeOwner || recentHit?.name || normPref.split("/").pop() || "";
      }
    }
  }
  if (!cwd) {
    cwd = projectConflict ? projectSuggest.path : (projectHint ? projectHint.path : "");
  }
  return { projectHint, projectSuggest, projectConflict, projectAlt, cwd, customCwd, cwdError: "", selectedName };
}

export function projectNameForSelection(plugin, state, cwd = "") {
  return (projectFolderEntries(resolveKernelContext(plugin).host?.settings).find((e) => sameFolder(e.path, cwd))?.name)
    || (state?.projectSuggest && sameFolder(state.projectSuggest.path, cwd) ? state.projectSuggest.name : "")
    || (state?.projectHint && sameFolder(state.projectHint.path, cwd) ? state.projectHint.name : "")
    || (state?.selectedName && state?.cwd && sameFolder(state.cwd, cwd) ? state.selectedName : "");
}

export function validateSelectedProjectState(plugin, state) {
  const raw = String(state?.cwd || "").trim();
  if (!raw) {
    if (state) state.cwdError = "";
    return { ok: true, cwd: "", explicitVault: true, projectName: "" };
  }
  const norm = normalizeProjectFolder(raw);
  if (!norm || !folderExists(norm)) {
    const err = t("工作目录不存在：{cwd}", { cwd: raw });
    if (state) state.cwdError = err;
    return { ok: false, error: err };
  }
  if (state) {
    state.cwd = norm;
    state.cwdError = "";
  }
  const explicitVault = sameFolder(norm, resolveKernelContext(plugin).host?.vaultPath || "");
  return {
    ok: true,
    cwd: norm,
    explicitVault,
    projectName: explicitVault ? "" : projectNameForSelection(plugin, state, norm),
  };
}
