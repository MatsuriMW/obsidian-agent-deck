// Shared project-folder attribution, validation, and picker UI for delegation and workbench modals.

import { ancestorLines } from "../core/outline.js";
import { canPickNativeFolder, folderExists, normalizeProjectFolder, pickNativeFolder, projectCandidatesFromTask, projectFolderEntries, projectKey, rememberProjectFolder, resolveProjectForTask, sameFolder, suggestProjectForTask } from "../projects/folders.js";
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

export function renderProjectFolderPicker(parent, plugin, state, { compact = false, onRender } = {}) {
  const { entries, recent } = collectFolderOptions(resolveKernelContext(plugin).host.settings, plugin);
  const pf = parent.createDiv({ cls: "ad-field" });
  pf.createDiv({ cls: "ad-field__label", text: t("项目文件夹") });
  const sel = pf.createEl("select", { cls: "ad-input" });
  sel.createEl("option", { value: "", text: t("库根目录（不指定项目）") });
  for (const e of entries) sel.createEl("option", { value: e.name, text: `${e.name} · ${e.path}` });
  const hasSuggestedOption = compact
    && state.projectSuggest
    && !entries.some((e) => sameFolder(e.path, state.projectSuggest.path))
    && !recent.some((r) => sameFolder(r.path, state.projectSuggest.path));
  if (hasSuggestedOption) {
    sel.createEl("option", { value: "__suggested", text: `${state.projectSuggest.name} · ${state.projectSuggest.path}` });
  }
  if (recent.length) {
    const group = typeof sel.createEl === "function"
      ? sel.createEl("optgroup", { attr: { label: t("最近使用过的工作目录") } })
      : null;
    const host = typeof group?.createEl === "function" ? group : sel;
    recent.forEach((r, idx) => {
      host.createEl("option", { value: `__recent:${idx}`, text: `${r.name} · ${r.path}` });
    });
  }
  sel.createEl("option", { value: "__custom", text: t("自定义路径…") });
  const matchedEntry = entries.find((e) => sameFolder(e.path, state.cwd));
  const matchedRecentIdx = !matchedEntry && state.cwd
    ? recent.findIndex((r) => sameFolder(r.path, state.cwd))
    : -1;
  if (state.customCwd) sel.value = "__custom";
  else if (!state.cwd) sel.value = "";
  else if (matchedEntry) sel.value = matchedEntry.name;
  else if (hasSuggestedOption && sameFolder(state.projectSuggest.path, state.cwd)) sel.value = "__suggested";
  else if (matchedRecentIdx >= 0) sel.value = `__recent:${matchedRecentIdx}`;
  else sel.value = "__custom";

  sel.onchange = () => {
    const prevSuggest = state.projectSuggest;
    state.projectHint = null;
    state.projectConflict = false;
    state.projectSuggest = null;
    state.projectAlt = null;
    state.cwdError = "";
    state.selectedName = "";
    if (sel.value === "__custom") {
      state.customCwd = true;
      onRender?.();
      return;
    }
    state.customCwd = false;
    if (sel.value === "__suggested" && prevSuggest) {
      state.cwd = prevSuggest.path;
      state.selectedName = prevSuggest.name;
      onRender?.();
      return;
    }
    if (sel.value.startsWith("__recent:")) {
      const hit = recent[Number(sel.value.slice(9))];
      state.cwd = hit?.path || "";
      state.selectedName = hit?.name || "";
      onRender?.();
      return;
    }
    const entryHit = entries.find((e) => e.name === sel.value);
    state.cwd = entryHit?.path || "";
    state.selectedName = entryHit?.name || "";
    onRender?.();
  };

  const makeBrowseBtn = (host) => {
    const browseBtn = host.createEl("button", { cls: "ad-btn ad-btn--ghost ad-projpick__browse", text: t("浏览目录…"), attr: { type: "button" } });
    browseBtn.onclick = async () => {
      const picked = await pickNativeFolder(state.cwd || resolveKernelContext(plugin).host.vaultPath || "");
      if (!picked) return;
      const reg = entries.find((e) => sameFolder(e.path, picked));
      const rec = recent.find((r) => sameFolder(r.path, picked));
      state.cwd = picked;
      state.cwdError = "";
      state.projectHint = null;
      state.projectConflict = false;
      state.projectSuggest = null;
      state.projectAlt = null;
      state.selectedName = reg?.name || rec?.name || picked.split("/").pop() || "";
      state.customCwd = !reg && !rec;
      onRender?.();
    };
    return browseBtn;
  };

  let inlineErr = null;
  if (compact && (state.customCwd || sel.value === "__custom")) {
    const customRow = pf.createDiv({ cls: "ad-projpick__custom" });
    const input = customRow.createEl("input", { cls: "ad-input ad-projpick__input", attr: { placeholder: resolveKernelContext(plugin).host.vaultPath || "", value: state.cwd || "" } });
    if (canPickNativeFolder()) makeBrowseBtn(customRow);
    inlineErr = pf.createDiv({ cls: "ad-hint", text: state.cwdError || "" });
    if (!state.cwdError) inlineErr.hidden = true;
    input.oninput = () => {
      state.cwd = input.value;
      state.selectedName = "";
      const trimmed = input.value.trim();
      if (!trimmed) {
        state.cwdError = "";
        inlineErr.textContent = "";
        inlineErr.hidden = true;
        return;
      }
      const norm = normalizeProjectFolder(trimmed);
      if (!norm || !folderExists(norm)) {
        state.cwdError = t("工作目录不存在：{cwd}", { cwd: trimmed });
        inlineErr.textContent = state.cwdError;
        inlineErr.hidden = false;
      } else {
        state.cwdError = "";
        inlineErr.textContent = "";
        inlineErr.hidden = true;
      }
    };
    input.onchange = () => {
      if (!state.cwdError) onRender?.();
    };
  } else if (canPickNativeFolder()) {
    const browseRow = pf.createDiv({ cls: "ad-btnrow" });
    makeBrowseBtn(browseRow);
  }
  if (!inlineErr && state.cwdError) {
    pf.createDiv({ cls: "ad-hint", text: state.cwdError });
  }

  if (state.projectConflict) {
    const hint = state.projectSuggest;
    pf.createDiv({
      cls: "ad-hint",
      text: t("笔记路径指向「{note}」（{notePath}），但任务提到「{name}」（{path}）。", {
        note: state.projectHint.name,
        notePath: state.projectHint.path,
        name: hint.candidate || hint.name,
        path: hint.path,
      }),
    });
    const row = pf.createDiv({ cls: "ad-btnrow" });
    const use = row.createEl("button", { cls: "ad-btn ad-btn--soft", text: t("用任务的项目并记住"), attr: { type: "button" } });
    use.onclick = async () => {
      if (rememberProjectFolder(resolveKernelContext(plugin).host.settings, hint.name, hint.path)) await resolveKernelContext(plugin).host.saveSettings?.();
      state.cwd = hint.path;
      state.customCwd = false;
      state.projectHint = null;
      state.projectSuggest = null;
      state.projectConflict = false;
      state.cwdError = "";
      onRender?.();
    };
    const keep = row.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("继续用笔记的项目"), attr: { type: "button" } });
    keep.onclick = () => {
      state.cwd = state.projectHint.path;
      state.customCwd = false;
      state.projectSuggest = null;
      state.projectConflict = false;
      state.cwdError = "";
      onRender?.();
    };
  } else if (state.projectSuggest) {
    const hint = state.projectSuggest;
    pf.createDiv({
      cls: "ad-hint",
      text: t("这条笔记提到「{name}」，但还没登记目录；最近在 {path} 用过。", { name: hint.candidate || hint.name, path: hint.path }),
    });
    const row = pf.createDiv({ cls: "ad-btnrow" });
    const use = row.createEl("button", { cls: "ad-btn ad-btn--soft", text: t("使用并记住"), attr: { type: "button" } });
    use.onclick = async () => {
      if (rememberProjectFolder(resolveKernelContext(plugin).host.settings, hint.name, hint.path)) await resolveKernelContext(plugin).host.saveSettings?.();
      state.cwd = hint.path;
      state.customCwd = false;
      state.projectHint = null;
      state.projectSuggest = null;
      state.cwdError = "";
      onRender?.();
    };
    const other = row.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("选择其他目录…"), attr: { type: "button" } });
    other.onclick = () => { state.cwd = ""; state.customCwd = compact; state.projectSuggest = null; state.cwdError = ""; onRender?.(); };
  } else {
    if (!compact || state.projectHint) {
      pf.createDiv({
        cls: "ad-hint",
        text: state.projectHint
          ? t("已按笔记里的项目选到 {name}；派发后按项目名记住这个目录。", { name: state.projectHint.name })
          : t("选中后按该目录工作；派发一次后自动按项目名记住。"),
      });
    }
    if (state.projectAlt) {
      pf.createDiv({ cls: "ad-hint", text: t("任务里还提到「{name}」，但它不是已登记的项目；如果这是另一个项目，可以在这里换目录。", { name: state.projectAlt }) });
      const row = pf.createDiv({ cls: "ad-btnrow" });
      const pick = row.createEl("button", { cls: "ad-btn ad-btn--soft", text: t("选择目录…"), attr: { type: "button" } });
      pick.onclick = () => { state.cwd = ""; state.customCwd = compact; state.projectAlt = null; state.cwdError = ""; onRender?.(); };
    }
  }
}
