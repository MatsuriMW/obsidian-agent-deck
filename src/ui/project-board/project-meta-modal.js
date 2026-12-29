// Project rules modal (AGENTS.md / CLAUDE.md, remark, goals, non-goals, reference notes, local files & folders).
import * as obsidian from "obsidian";
import { t } from "../../i18n.js";
import { setLucide } from "../icons.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { normalizeProjectFolder, pathKey } from "../../infra/platform.js";
import {
  canPickNativeFile,
  canPickNativeFolder,
  ensureSidebarProjects,
  fileExists,
  folderExists,
  patchSidebarProjectDetail,
  pickNativeFile,
  pickNativeFolder,
  projectKey,
  readSidebarProjectDetail,
  sidebarProjectKey,
} from "../../projects/folders.js";
import {
  applyStructuredRuleEdits,
  createProjectRuleFile,
  invalidateProjectRuleCache,
  normalizeProjectRefs,
  parseProjectRuleMarkdown,
  readProjectRuleSnapshot,
  writeProjectRuleFile,
} from "../../projects/rules.js";
import { focusLater, renderModalHead } from "../ui-primitives.js";

const { Modal } = obsidian;
const FuzzyPicker = obsidian.FuzzySuggestModal || Modal;

export class VaultNotePickerModal extends FuzzyPicker {
  constructor(app, projectName, onChoose, { placeholder = "" } = {}) {
    super(app);
    this.projectKey = projectKey(projectName || "");
    this.onChoose = onChoose;
    this.setPlaceholder?.(placeholder || t("搜索库内笔记…"));
  }
  getItems() {
    const files = this.app?.vault?.getMarkdownFiles?.() || [];
    const k = this.projectKey;
    const rank = (f) => {
      const fKey = projectKey(f.basename);
      if (k && fKey === k) return 0;
      return k && fKey && (fKey.includes(k) || k.includes(fKey)) ? 1 : 2;
    };
    return [...files].sort((a, b) => rank(a) - rank(b) || a.path.localeCompare(b.path));
  }
  getItemText(file) { return file.path; }
  onChooseItem(file) { this.onChoose?.(file.path); }
}

class RefVaultFolderPickerModal extends FuzzyPicker {
  constructor(app, onChoose) {
    super(app);
    this.onChoose = onChoose;
    this.setPlaceholder?.(t("搜索库内参考文件夹…"));
  }
  getItems() {
    const files = this.app?.vault?.getAllLoadedFiles?.() || [];
    return files
      .filter((f) => Array.isArray(f?.children) && f.path && f.path !== "/")
      .map((f) => f.path)
      .sort((a, b) => a.localeCompare(b));
  }
  getItemText(p) { return p; }
  onChooseItem(p) { this.onChoose?.(p); }
}

/**
 * Edit project rules (synced two-way with AGENTS.md / CLAUDE.md), local remark, and reference notes/folders.
 */
export class ProjectMetaModal extends Modal {
  constructor(app, plugin, { title, cwd = "", detail = {}, onSave, onProjectRoute = null }) {
    super(app);
    this.plugin = plugin;
    this.cwd = cwd || "";
    this.projectTitle = title || t("项目规则");
    const refs = normalizeProjectRefs(detail);
    this.detail = {
      remark: String(detail.remark || ""),
      goals: String(detail.goals || ""),
      nonGoals: String(detail.nonGoals || ""),
      ...refs,
    };
    this.localGoals = this.detail.goals;
    this.localNonGoals = this.detail.nonGoals;
    this.onSave = onSave;
    this.onProjectRoute = typeof onProjectRoute === "function" ? onProjectRoute : null;
    this._loadRule("");
    this.mode = this.ruleSnap.exists && this.ruleSnap.readable && !this.ruleSnap.parsed.hasGoalsSection && !this.ruleSnap.parsed.hasNonGoalsSection
      ? "raw"
      : "structured";
  }

  _loadRule(preferredFile = "") {
    const snap = readProjectRuleSnapshot(this.cwd, { preferredFile });
    this.ruleSnap = snap;
    this.rawDraft = snap.readable ? snap.raw : "";
    this.baseHash = snap.readable ? snap.hash : "";
    this.conflictMsg = "";
    this.errorMsg = snap.error || "";
    this.initialGoals = snap.readable && snap.parsed.hasGoalsSection ? snap.parsed.goals : this.localGoals;
    this.initialNonGoals = snap.readable && snap.parsed.hasNonGoalsSection ? snap.parsed.nonGoals : this.localNonGoals;
    this.detail.goals = this.initialGoals;
    this.detail.nonGoals = this.initialNonGoals;
  }

  _switchMode(nextMode) {
    if (nextMode === this.mode) return;
    if (nextMode === "raw") {
      if (this.ruleSnap.exists && this.ruleSnap.readable) {
        const goalsDirty = String(this.detail.goals || "").trim() !== String(this.initialGoals || "").trim();
        const nonGoalsDirty = String(this.detail.nonGoals || "").trim() !== String(this.initialNonGoals || "").trim();
        if (goalsDirty || nonGoalsDirty) {
          const edited = applyStructuredRuleEdits(this.rawDraft, {
            goals: this.detail.goals,
            nonGoals: this.detail.nonGoals,
            updateGoals: goalsDirty,
            updateNonGoals: nonGoalsDirty,
          });
          this.rawDraft = edited.content;
          this.initialGoals = this.detail.goals;
          this.initialNonGoals = this.detail.nonGoals;
        }
      }
    } else if (this.ruleSnap.exists && this.ruleSnap.readable) {
      const parsed = parseProjectRuleMarkdown(this.rawDraft);
      if (parsed.hasGoalsSection) {
        this.detail.goals = parsed.goals;
        this.initialGoals = parsed.goals;
      }
      if (parsed.hasNonGoalsSection) {
        this.detail.nonGoals = parsed.nonGoals;
        this.initialNonGoals = parsed.nonGoals;
      }
    }
    this.mode = nextMode;
    this.render();
  }

  _commitSave({ force = false } = {}) {
    const nextRemark = String(this.detail.remark || "").trim();
    let nextGoals = String(this.detail.goals || "").trim();
    let nextNonGoals = String(this.detail.nonGoals || "").trim();

    if (this.ruleSnap.exists && this.ruleSnap.readable) {
      let nextRaw = this.rawDraft;
      let needsWrite = false;
      if (this.mode === "raw") {
        needsWrite = nextRaw !== this.ruleSnap.raw;
        const parsed = parseProjectRuleMarkdown(nextRaw);
        if (parsed.hasGoalsSection) nextGoals = parsed.goals;
        if (parsed.hasNonGoalsSection) nextNonGoals = parsed.nonGoals;
      } else {
        const goalsDirty = nextGoals !== String(this.initialGoals || "").trim();
        const nonGoalsDirty = nextNonGoals !== String(this.initialNonGoals || "").trim();
        if (goalsDirty || nonGoalsDirty) {
          const edited = applyStructuredRuleEdits(this.rawDraft, {
            goals: nextGoals,
            nonGoals: nextNonGoals,
            updateGoals: goalsDirty,
            updateNonGoals: nonGoalsDirty,
          });
          nextRaw = edited.content;
          needsWrite = edited.changed || nextRaw !== this.ruleSnap.raw;
        } else if (nextRaw !== this.ruleSnap.raw) {
          needsWrite = true;
        }
      }
      if (needsWrite) {
        try {
          writeProjectRuleFile(this.ruleSnap.filePath, nextRaw, { expectedHash: this.baseHash, force });
          invalidateProjectRuleCache(this.ruleSnap.filePath);
        } catch (err) {
          if (err?.code === "RULE_CONFLICT") {
            this.conflictMsg = err.message;
            this.render();
            return;
          }
          this.errorMsg = err?.message || String(err);
          this.render();
          return;
        }
      }
    }

    this.onSave?.({
      remark: nextRemark,
      goals: nextGoals,
      nonGoals: nextNonGoals,
      refNotes: [...this.detail.refNotes],
      refFiles: [...this.detail.refFiles],
      refFolders: [...this.detail.refFolders],
    });
    this.close();
  }

  onOpen() {
    this.modalEl?.addClass?.("ad-projmeta-dialog");
    this.render();
  }

  render() {
    const el = this.contentEl;
    el.empty();
    el.addClass("ad-modal", "ad-projmeta-modal");
    renderModalHead(el, { title: this.projectTitle, subtitle: t("项目规则与参考资料") });

    const ruleBar = el.createDiv({ cls: "ad-projrule__bar" });
    if (this.ruleSnap.exists) {
      const filesWrap = ruleBar.createDiv({ cls: "ad-projrule__files" });
      if (this.ruleSnap.files.length > 1) {
        const fileTabs = filesWrap.createDiv({ cls: "ad-seg ad-seg--sm ad-projrule__filetabs", attr: { role: "tablist" } });
        for (const f of this.ruleSnap.files) {
          const active = f.name === this.ruleSnap.activeFile;
          const fileBtn = fileTabs.createEl("button", {
            cls: `ad-seg__btn${active ? " is-on" : ""}`,
            text: f.name,
            attr: { type: "button", role: "tab", "aria-selected": String(active), title: f.filePath },
          });
          fileBtn.onclick = () => {
            this._loadRule(f.name);
            this.mode = this.ruleSnap.exists && this.ruleSnap.readable && !this.ruleSnap.parsed.hasGoalsSection && !this.ruleSnap.parsed.hasNonGoalsSection
              ? "raw"
              : "structured";
            this.render();
          };
        }
      } else {
        const badge = filesWrap.createSpan({ cls: "ad-projrule__filebadge", attr: { title: this.ruleSnap.filePath } });
        setLucide(badge.createSpan({ cls: "ad-projmeta__ico" }), "file-code");
        badge.createSpan({ text: this.ruleSnap.activeFile });
      }
      const reloadBtn = filesWrap.createEl("button", {
        cls: "ad-btn ad-btn--xs",
        text: t("重新加载"),
        attr: { type: "button" },
      });
      reloadBtn.onclick = () => {
        invalidateProjectRuleCache(this.ruleSnap.filePath);
        this._loadRule(this.ruleSnap.activeFile);
        this.render();
      };

      const tabs = ruleBar.createDiv({ cls: "ad-seg ad-seg--sm", attr: { role: "tablist" } });
      for (const [id, label] of [["structured", t("结构化")], ["raw", t("原文")]]) {
        const active = this.mode === id;
        const tabBtn = tabs.createEl("button", {
          cls: `ad-seg__btn${active ? " is-on" : ""}`,
          text: label,
          attr: { type: "button", role: "tab", "aria-selected": String(active) },
        });
        tabBtn.onclick = () => this._switchMode(id);
      }
    } else if (this.ruleSnap.hasLocalDir) {
      ruleBar.createSpan({ cls: "ad-muted", text: t("当前目录暂无规则文件") });
      const createWrap = ruleBar.createDiv({ cls: "ad-projrule__files" });
      for (const name of ["AGENTS.md", "CLAUDE.md"]) {
        const cBtn = createWrap.createEl("button", {
          cls: "ad-btn ad-btn--xs",
          text: `+ ${name}`,
          attr: { type: "button" },
        });
        cBtn.onclick = () => {
          try {
            createProjectRuleFile(this.cwd, name, {
              title: this.projectTitle,
              goals: this.detail.goals,
              nonGoals: this.detail.nonGoals,
            });
            this._loadRule(name);
            this.mode = "structured";
            for (const view of resolveKernelContext(this.plugin).ui?.views || []) view.render?.();
            this.render();
          } catch (err) {
            this.errorMsg = err?.message || String(err);
            this.render();
          }
        };
      }
    } else {
      ruleBar.createSpan({ cls: "ad-muted", text: t("未绑定本地目录，仅保存于插件本地") });
    }

    if (this.conflictMsg) {
      const conflictEl = el.createDiv({ cls: "ad-projrule__conflict", attr: { role: "alert" } });
      conflictEl.createDiv({ cls: "ad-projrule__conflict-msg", text: this.conflictMsg });
      const conflictActs = conflictEl.createDiv({ cls: "ad-projrule__conflict-acts" });
      const reloadDiskBtn = conflictActs.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("重新加载磁盘最新内容"), attr: { type: "button" } });
      reloadDiskBtn.onclick = () => {
        invalidateProjectRuleCache(this.ruleSnap.filePath);
        this._loadRule(this.ruleSnap.activeFile);
        this.render();
      };
      const forceBtn = conflictActs.createEl("button", { cls: "ad-btn ad-btn--xs ad-btn--cta", text: t("仍以当前编辑覆盖"), attr: { type: "button" } });
      forceBtn.onclick = () => this._commitSave({ force: true });
    }

    if (this.errorMsg) {
      el.createDiv({ cls: "ad-projrule__error", text: this.errorMsg, attr: { role: "alert" } });
    }

    const form = el.createDiv({ cls: "ad-form" });
    const inputs = {};
    if (this.mode === "raw" && this.ruleSnap.exists && this.ruleSnap.readable) {
      const wrap = form.createDiv({ cls: "ad-field" });
      const rawTa = wrap.createEl("textarea", {
        cls: "ad-textarea ad-projrule__raw",
        attr: { rows: "15", "aria-label": this.ruleSnap.activeFile },
      });
      rawTa.value = this.rawDraft;
      rawTa.oninput = () => { this.rawDraft = rawTa.value; };
      inputs.raw = rawTa;
      wrap.createDiv({ cls: "ad-projrule__hint", text: t("保存将原子写回 {file}", { file: this.ruleSnap.activeFile }) });
    } else {
      const field = (labelText, key, rows = 2, placeholder = "") => {
        const wrap = form.createDiv({ cls: "ad-field" });
        wrap.createDiv({ cls: "ad-field__label", text: labelText });
        const ta = wrap.createEl("textarea", { cls: "ad-textarea", attr: { rows: String(rows), placeholder } });
        ta.value = this.detail[key];
        ta.oninput = () => { this.detail[key] = ta.value; };
        inputs[key] = ta;
      };

      field(t("目标 (Goals)"), "goals", 3, t("这个阶段要达成的核心目标…"));
      field(t("非目标 (Non-Goals)"), "nonGoals", 3, t("明确不做或延后的范围…"));
      field(t("个人备注（仅本地）"), "remark", 2, t("补充背景、约定或备注…"));

      if (this.ruleSnap.exists && this.ruleSnap.readable) {
        form.createDiv({
          cls: "ad-projrule__hint",
          text: t("Goals / Non-Goals 将同步写回 {file}，备注与参考资料仅保存在本地", { file: this.ruleSnap.activeFile }),
        });
      }

      const refCard = el.createDiv({ cls: "ad-card ad-projmeta__refs" });
      const refHead = refCard.createDiv({ cls: "ad-card__head" });
      refHead.createDiv({ cls: "ad-card__title", text: t("参考资料（笔记、文件与文件夹）") });
      refHead.createDiv({ cls: "ad-card__sub", text: t("关联本项目的库内笔记、本地文件与文件夹，派发与审阅时可快速打开") });
      const chips = refCard.createDiv({ cls: "ad-filters ad-projmeta__chips" });
      const addChip = (label, icon, onRemove, tip = label) => {
        const chip = chips.createSpan({ cls: "ad-chip ad-projmeta__chip" });
        setLucide(chip.createSpan({ cls: "ad-projmeta__ico" }), icon);
        chip.createSpan({ cls: "ad-projmeta__label", text: label, attr: { title: tip } });
        const x = chip.createEl("button", { cls: "ad-projmeta__rm", text: "×", attr: { type: "button", title: t("移除") } });
        x.onclick = () => { onRemove(); this.render(); };
      };
      for (const p of this.detail.refNotes) {
        addChip(p, "file-text", () => { this.detail.refNotes = this.detail.refNotes.filter((x) => x !== p); });
      }
      for (const f of this.detail.refFiles) {
        const base = f.replace(/[/\\]+$/, "").split(/[/\\]/).pop() || f;
        addChip(base, "file", () => { this.detail.refFiles = this.detail.refFiles.filter((x) => x !== f); }, f);
      }
      for (const dir of this.detail.refFolders) {
        addChip(dir, "folder", () => { this.detail.refFolders = this.detail.refFolders.filter((x) => x !== dir); });
      }
      if (!this.detail.refNotes.length && !this.detail.refFiles.length && !this.detail.refFolders.length) {
        chips.createSpan({ cls: "ad-muted", text: t("暂无参考资料") });
      }

      const startDir = this.cwd || resolveKernelContext(this.plugin).host?.vaultPath || "";
      const appendUniquePath = (list, candidate) => {
        const key = pathKey(candidate);
        if (!key || list.some((x) => pathKey(normalizeProjectFolder(x) || x) === key)) return false;
        list.push(candidate);
        return true;
      };
      const addRow = refCard.createDiv({ cls: "ad-toolbar ad-projmeta__adds" });
      const addNoteBtn = addRow.createEl("button", { cls: "ad-btn ad-btn--xs", text: `+ ${t("参考笔记")}`, attr: { type: "button" } });
      addNoteBtn.onclick = () => new VaultNotePickerModal(this.app, this.projectTitle, (p) => {
        if (p && !this.detail.refNotes.includes(p)) this.detail.refNotes.push(p);
        this.render();
      }, { placeholder: t("搜索库内参考笔记…") }).open();

      if (canPickNativeFile({ app: this.app })) {
        const addLocalFileBtn = addRow.createEl("button", { cls: "ad-btn ad-btn--xs", text: `+ ${t("本地文件")}`, attr: { type: "button" } });
        addLocalFileBtn.onclick = async () => {
          const picked = await pickNativeFile(startDir, { app: this.app });
          const norm = normalizeProjectFolder(picked);
          if (norm && fileExists(norm) && appendUniquePath(this.detail.refFiles, norm)) {
            this.render();
          }
        };
      }

      const addVaultDirBtn = addRow.createEl("button", { cls: "ad-btn ad-btn--xs", text: `+ ${t("库内文件夹")}`, attr: { type: "button" } });
      addVaultDirBtn.onclick = () => new RefVaultFolderPickerModal(this.app, (dir) => {
        if (dir && !this.detail.refFolders.includes(dir)) this.detail.refFolders.push(dir);
        this.render();
      }).open();

      if (canPickNativeFolder({ app: this.app })) {
        const addLocalDirBtn = addRow.createEl("button", { cls: "ad-btn ad-btn--xs", text: `+ ${t("本地文件夹")}`, attr: { type: "button" } });
        addLocalDirBtn.onclick = async () => {
          const picked = await pickNativeFolder(startDir, { app: this.app });
          const norm = normalizeProjectFolder(picked);
          if (norm && folderExists(norm) && appendUniquePath(this.detail.refFolders, norm)) {
            this.render();
          }
        };
      }
    }

    if (this.onProjectRoute) {
      const adv = el.createEl("details", { cls: "ad-subdetails ad-projmeta__advanced" });
      adv.createEl("summary", { cls: "ad-subdetails__head", text: t("高级选项") });
      const advBody = adv.createDiv({ cls: "ad-subdetails__body ad-projmeta__advbody" });
      advBody.createDiv({
        cls: "ad-projmeta__advdesc",
        text: t("为当前本地项目创建或解除 AGENTS.local.md 软链接，将绑定的项目笔记自动注入 Codex / DeepSeek Harness 规则上下文。"),
      });
      const routeBtn = advBody.createEl("button", { cls: "ad-btn ad-btn--xs ad-projmeta__advbtn", attr: { type: "button" } });
      setLucide(routeBtn.createSpan({ cls: "ad-projmeta__ico" }), "link-2");
      routeBtn.createSpan({ text: t("项目笔记软链接…") });
      routeBtn.onclick = () => this.onProjectRoute?.();
    }

    const foot = el.createDiv({ cls: "ad-modalfoot" });
    const cancel = foot.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    cancel.onclick = () => this.close();
    const save = foot.createEl("button", { cls: "ad-btn ad-btn--cta", text: t("保存"), attr: { type: "button" } });
    save.onclick = () => {
      if (inputs.raw) this.rawDraft = inputs.raw.value;
      if (inputs.goals) this.detail.goals = inputs.goals.value;
      if (inputs.nonGoals) this.detail.nonGoals = inputs.nonGoals.value;
      if (inputs.remark) this.detail.remark = inputs.remark.value;
      this._commitSave();
    };
    if (!this._didFocus) {
      this._didFocus = true;
      focusLater(inputs.raw || inputs.goals);
    }
  }

  onClose() { this.contentEl.empty(); }
}

/**
 * Open ProjectMetaModal for a workspace project and refresh both sidebar & board on save.
 */
export function openProjectMetaForProject(app, plugin, project, onSaved = null) {
  if (!project || project.isAll) return;
  const key = sidebarProjectKey({ cwd: project.cwd || "", id: project.id, name: project.name });
  const ctx = resolveKernelContext(plugin);
  const sp = ensureSidebarProjects(ctx.host.settings);
  new ProjectMetaModal(app, plugin, {
    title: project.name,
    cwd: project.cwd || "",
    detail: readSidebarProjectDetail(key, project, sp.details) || {},
    onSave: (next) => {
      patchSidebarProjectDetail(sp.details, key, project, next);
      ctx.host.saveSettings?.();
      for (const view of ctx.ui?.views || []) view.render?.();
      onSaved?.();
    },
  }).open();
}
