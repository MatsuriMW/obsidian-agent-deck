// Cross-view jump-back bar and sidebar project highlight synchronization for Project Task Board.
import { truncate } from "../../constants.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { PROJECT_TASK_BOARD_TYPE } from "../../projects/attention-model.js";
import { sidebarProjectKey } from "../../projects/folders.js";
import { hasVisibleProjectTaskBoard } from "../attention-ruler/attention-ruler.js";

/**
 * Record source jump context and show a compact floating return bar on the opened note leaf.
 */
export function recordBoardJumpBack(plugin, { boardLeaf = null, targetLeaf = null, projectId = "", viewMode = "", cardKey = "", cardTitle = "" } = {}) {
  const ui = resolveKernelContext(plugin).ui;
  if (!ui) return;
  if (ui._jumpBackEl?.remove) {
    try { ui._jumpBackEl.remove(); } catch { /* ignore */ }
    ui._jumpBackEl = null;
  }
  ui._boardJumpBack = { boardLeaf, projectId, viewMode, cardKey, cardTitle };
  const container = targetLeaf?.view?.containerEl;
  if (!container || typeof container.createDiv !== "function") return;
  const bar = container.createDiv({ cls: "ad-ptb-jumpback" });
  const backBtn = bar.createEl("button", {
    cls: "ad-ptb-jumpback__btn",
    text: cardTitle ? t("← 返回看板：{title}", { title: truncate(cardTitle, 22) }) : t("← 返回项目看板"),
    attr: { type: "button" },
  });
  backBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    void jumpBackToBoard(plugin);
  });
  const closeBtn = bar.createEl("button", {
    cls: "ad-ptb-jumpback__close",
    text: "×",
    attr: { type: "button", title: t("关闭"), "aria-label": t("关闭") },
  });
  closeBtn.addEventListener("click", (e) => {
    e?.stopPropagation?.();
    bar.remove?.();
    if (ui._jumpBackEl === bar) ui._jumpBackEl = null;
  });
  ui._jumpBackEl = bar;
}

export async function jumpBackToBoard(plugin) {
  const ctx = resolveKernelContext(plugin);
  const info = ctx.ui?._boardJumpBack;
  const app = ctx.host?.app;
  if (!info || !app?.workspace) return false;
  if (ctx.ui?._jumpBackEl?.remove) {
    try { ctx.ui._jumpBackEl.remove(); } catch { /* ignore */ }
    ctx.ui._jumpBackEl = null;
  }
  const leaves = app.workspace.getLeavesOfType?.(PROJECT_TASK_BOARD_TYPE) || [];
  const leaf = (info.boardLeaf && leaves.includes(info.boardLeaf)) ? info.boardLeaf : leaves[0];
  if (leaf) {
    await app.workspace.revealLeaf?.(leaf);
    if (leaf.view && typeof leaf.view._jumpToCard === "function" && info.cardKey) {
      if (info.viewMode && leaf.view._viewMode !== info.viewMode && typeof leaf.view._setViewMode === "function") {
        leaf.view._setViewMode(info.viewMode);
      }
      leaf.view._jumpToCard(info.cardKey);
    }
    return true;
  }
  if (typeof ctx.ui?.openProjectTaskBoard === "function") {
    await ctx.ui.openProjectTaskBoard({ project: info.projectId || "", viewMode: info.viewMode || "board" });
    return true;
  }
  return false;
}

function boardProjectSig(p) {
  if (!p) return "";
  return `${p.key || ""}|${p.id || ""}|${p.name || ""}|${p.cwd || ""}|${p.notePath || ""}`;
}

export function syncSidebarProjectHighlight(plugin, project, { boardVisible } = {}) {
  const ctx = resolveKernelContext(plugin);
  const ui = ctx.ui;
  if (!ui) return;
  const activeKey = project && !project.isAll
    ? sidebarProjectKey({ cwd: project.cwd || "", id: project.id, name: project.name })
    : "";
  const next = project && !project.isAll
    ? {
      id: project.id,
      name: project.name,
      cwd: project.cwd || "",
      notePath: project.notePath || "",
      key: activeKey,
    }
    : null;
  const nextVisible = typeof boardVisible === "boolean"
    ? boardVisible
    : Boolean(project || hasVisibleProjectTaskBoard(plugin?.app));
  const changed = boardProjectSig(ui.activeBoardProject) !== boardProjectSig(next)
    || Boolean(ui.boardVisible) !== nextVisible;
  ui.activeBoardProject = next;
  ui.boardVisible = nextVisible;
  for (const view of ui.views || []) {
    const els = view?._shell?.projectsSlots?.cardEls || view?.projectsSlots?.cardEls;
    if (els) {
      for (const [key, cardEl] of els.entries()) {
        cardEl?.classList?.toggle?.("is-board-linked", Boolean(activeKey && key === activeKey));
      }
    }
    if (changed) view.render?.();
  }
}
