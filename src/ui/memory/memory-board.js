// 记忆看板：直接渲染记忆目录（一个文件一条），按 state 分列，支持筛选与一键确认/拒绝。
// 卡片身份是文件路径 + 块号，状态变更写回该文件的 frontmatter，不经过任何中间副本。
import { ItemView } from "obsidian";
import { MEMORY_KINDS } from "../../memory-store.js";
import { readDroppedBrowserFiles } from "../../memory-import-parser.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export const MEMORY_BOARD_TYPE = "agent-deck-memory-board";
export const MEMORY_STATE_ORDER = ["有效", "已拒绝", "已被替代"];

// 来源角标只读 frontmatter 里的 [[笔记#^块号]]，不写文件、不改记忆正文。
export function sourceRefs(entry) {
  return (entry.sources || [])
    .map((raw) => {
      const m = /^\[\[([^\]|#]+)(?:#\^([^\]|]+))?/.exec(String(raw));
      return m ? { path: m[1], blockId: m[2] || "", raw: String(raw) } : null;
    })
    .filter(Boolean);
}

export function groupMemories(entries = []) {
  const columns = MEMORY_STATE_ORDER.map((state) => ({ state, items: [] }));
  for (const entry of entries) {
    const column = columns.find((c) => c.state === (entry.state || "有效")) || columns[0];
    column.items.push(entry);
  }
  return columns;
}

export class MemoryBoardView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.entries = [];
    this.filterQuery = "";
    this.filterVerified = "all"; // "all" | "pending" | "verified"
    this.filterKind = "all";
    this._boardEl = null;
  }

  getViewType() { return MEMORY_BOARD_TYPE; }
  getDisplayText() { return t("记忆看板"); }
  getIcon() { return "kanban"; }

  async onOpen() {
    this.contentEl.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types?.includes?.("Files")) e.preventDefault();
    });
    this.contentEl.addEventListener("drop", async (e) => {
      if (!e.dataTransfer?.files?.length) return;
      e.preventDefault();
      e.stopPropagation();
      const docs = await readDroppedBrowserFiles(e.dataTransfer.files);
      if (docs.length) resolveKernelContext(this.plugin).memory.openMemoryImport?.(docs, { onImported: () => this.refresh() });
    });
    await this.refresh();
  }

  async refresh() {
    this.entries = (await resolveKernelContext(this.plugin).memory.dreaming.loadEntries()).sort((a, b) => (a.date < b.date ? 1 : -1));
    this.render();
  }

  filteredEntries() {
    const q = this.filterQuery.trim().toLowerCase();
    return this.entries.filter((e) => {
      if (this.filterKind !== "all" && e.kind !== this.filterKind) return false;
      if (this.filterVerified === "pending" && (e.verified || e.state !== "有效")) return false;
      if (this.filterVerified === "verified" && !e.verified) return false;
      if (this.filterVerified === "profile" && !(e.verified && e.alwaysInject && e.state === "有效")) return false;
      if (this.filterVerified === "conflicts" && !(e.conflictsWith?.length)) return false;
      if (q) {
        const hay = `${e.title || e.text} ${e.text || ""} ${e.project || ""} ${e.domain || ""} ${(e.tags || []).join(" ")} ${(e.concepts || []).join(" ")}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  render() {
    const root = this.contentEl;
    root.empty();
    root.addClass("ad-memory-board");

    const head = root.createDiv({ cls: "ad-memory-board__head" });
    const activeCount = this.entries.filter((e) => e.state === "有效").length;
    const pendingCount = this.entries.filter((e) => e.state === "有效" && !e.verified).length;
    head.createSpan({ text: t("共 {n} 条（有效 {active} · 待确认 {pending}）", { n: this.entries.length, active: activeCount, pending: pendingCount }) });

    head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("刷新"), attr: { type: "button" } }).addEventListener("click", () => this.refresh());
    head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("★ 常驻画像"), attr: { type: "button" } }).addEventListener("click", () => resolveKernelContext(this.plugin).memory.openMemoryProfile?.());
    head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("知识图谱"), attr: { type: "button" } }).addEventListener("click", () => resolveKernelContext(this.plugin).memory.openMemoryGraph?.());
    head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("+ 新建"), attr: { type: "button" } }).addEventListener("click", () => resolveKernelContext(this.plugin).memory.openMemoryCreate?.(() => this.refresh()));
    head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("导入…"), attr: { type: "button" } }).addEventListener("click", () => resolveKernelContext(this.plugin).memory.openMemoryImport?.([], { onImported: () => this.refresh() }));
    if (resolveKernelContext(this.plugin).memory?.dreaming?.storeMode) {
      const proposed = this.entries.filter((entry) => entry.status === "proposed").length;
      if (proposed) head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("待审提案 ({n})", { n: proposed }), attr: { type: "button" } })
        .addEventListener("click", () => resolveKernelContext(this.plugin).memory.reviewMemories?.({ proposalsOnly: true }));
      head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("逐条审阅"), attr: { type: "button" } }).addEventListener("click", () => resolveKernelContext(this.plugin).memory.reviewMemories?.());
      const userLogPending = this.entries.filter(
        (e) => e.state === "有效" && !e.verified && (e.provenance === "user-log" || e.provenance === "manual" || e.provenance === "mixed"),
      );
      if (userLogPending.length > 0 && typeof resolveKernelContext(this.plugin).memory.confirmUserLogMemories === "function") {
        head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("批量确认本人日志 ({n})", { n: userLogPending.length }), attr: { type: "button" } }).addEventListener("click", async () => {
          await resolveKernelContext(this.plugin).memory.confirmUserLogMemories(userLogPending);
          await this.refresh();
        });
      }
      head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("立即 Dream"), attr: { type: "button" } }).addEventListener("click", async () => {
        await resolveKernelContext(this.plugin).memory.dreaming.run(true, { drain: true });
        await this.refresh();
      });
      head.createEl("button", { cls: "ad-btn ad-btn--xs", text: t("巩固去重"), attr: { type: "button" } }).addEventListener("click", async () => {
        await resolveKernelContext(this.plugin).memory.consolidateMemories?.();
        await this.refresh();
      });
    } else if (resolveKernelContext(this.plugin).memory?.dreaming) {
      const migrateBtn = head.createEl("button", { cls: "ad-btn ad-btn--xs ad-btn--cta mod-cta", text: t("初始化 / 迁移记忆库"), attr: { type: "button" } });
      migrateBtn.addEventListener("click", async () => {
        await resolveKernelContext(this.plugin).memory.migrateMemoryToFiles?.();
        await this.refresh();
      });
    }
    head.createSpan({ cls: "ad-muted", text: t("可把 .md / .json / .zip 直接拖进看板导入") });

    const filters = root.createDiv({ cls: "ad-memory-board__filters" });
    const searchIn = filters.createEl("input", { cls: "ad-input", attr: { type: "search", placeholder: t("搜索记忆正文、项目或标签…") } });
    searchIn.value = this.filterQuery;
    searchIn.addEventListener("input", () => {
      this.filterQuery = searchIn.value || "";
      this.renderColumns();
    });

    const verSel = filters.createEl("select", { cls: "ad-memory-board__sel" });
    for (const [id, label] of [["all", t("全部审阅状态")], ["pending", t("仅待确认")], ["verified", t("仅已确认")], ["profile", t("仅常驻画像")], ["conflicts", t("仅冲突待裁决")]]) {
      const opt = verSel.createEl("option", { text: label });
      opt.value = id;
      if (this.filterVerified === id) opt.selected = true;
    }
    verSel.addEventListener("change", () => { this.filterVerified = verSel.value; this.renderColumns(); });

    const kindSel = filters.createEl("select", { cls: "ad-memory-board__sel" });
    kindSel.createEl("option", { text: t("全部类型") }).value = "all";
    for (const [id, label] of Object.entries(MEMORY_KINDS)) {
      const opt = kindSel.createEl("option", { text: t(label) });
      opt.value = id;
      if (this.filterKind === id) opt.selected = true;
    }
    kindSel.addEventListener("change", () => { this.filterKind = kindSel.value; this.renderColumns(); });

    this._boardEl = root.createDiv({ cls: "ad-memory-board__cols" });
    this.renderColumns();
  }

  renderColumns() {
    const board = this._boardEl;
    if (!board) return;
    const prevLeft = board.scrollLeft || 0;
    const prevTop = board.scrollTop || 0;
    board.empty();
    for (const column of groupMemories(this.filteredEntries())) {
      const col = board.createDiv({ cls: "ad-memory-board__col" });
      col.createDiv({ cls: "ad-memory-board__colhead", text: `${t(column.state)} · ${column.items.length}` });
      col.addEventListener("dragover", (e) => { e.preventDefault(); col.addClass("is-over"); });
      col.addEventListener("dragleave", () => col.removeClass("is-over"));
      col.addEventListener("drop", async (e) => {
        col.removeClass("is-over");
        if (e.dataTransfer?.files?.length) return;
        e.preventDefault();
        const path = e.dataTransfer?.getData("text/plain");
        if (!path) return;
        await resolveKernelContext(this.plugin).memory.dreaming.setEntryState(path, column.state);
        await this.refresh();
        resolveKernelContext(this.plugin).memory.dreaming.syncOverview().catch(() => {});
      });
      for (const entry of column.items) {
        const card = col.createDiv({ cls: "ad-memory-board__card" });
        card.draggable = true;
        card.addEventListener("dragstart", (e) => e.dataTransfer?.setData("text/plain", entry.path));
        const isProposed = String(entry.status || "").trim().toLowerCase() === "proposed";
        if (entry.project || entry.verified || entry.domain || entry.scope === "shared" || isProposed || entry.conflictsWith?.length) {
          const badges = card.createDiv({ cls: "ad-memory-board__badges" });
          if (entry.verified) badges.createSpan({ cls: "ad-memory-board__ok", text: t("✓ 已确认") });
          else if (isProposed) badges.createSpan({ cls: "ad-memory-board__proposed", text: t("AI提炼·未确认") });
          if (entry.verified && entry.alwaysInject) badges.createSpan({ cls: "ad-memory-board__ok", text: t("★ 常驻") });
          if (entry.scope === "shared") badges.createSpan({ cls: "ad-memory-board__ok", text: t("已共享") });
          if (entry.conflictsWith?.length) badges.createSpan({ cls: "ad-memory-board__conflict", text: t("⚠ 冲突 {n}", { n: entry.conflictsWith.length }) });
          if (entry.project) badges.createSpan({ cls: "ad-memory-board__proj", text: entry.project });
          if (entry.domain) badges.createSpan({ cls: "ad-memory-board__proj", text: t("领域：{name}", { name: entry.domain }) });
        }
        card.createDiv({ cls: "ad-memory-board__title", text: entry.title || entry.text });
        const foot = card.createDiv({ cls: "ad-memory-board__cardfoot" });
        foot.createDiv({ cls: "ad-muted", text: `${entry.type || entry.kind} · ${entry.date || ""}` });
        const act = foot.createDiv({ cls: "ad-memory-board__cardact" });
        if (!isProposed && !entry.scopePending && entry.state === "有效" && typeof resolveKernelContext(this.plugin).memory?.dreaming?.updateEntry === "function") {
          const pinBtn = act.createEl("button", {
            cls: "ad-memory-board__quick",
            text: entry.alwaysInject && entry.verified ? "★" : "☆",
            attr: { "aria-label": entry.alwaysInject ? t("取消常驻画像") : t("设为常驻画像"), type: "button" },
          });
          pinBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            const nextPin = !(entry.alwaysInject && entry.verified);
            await resolveKernelContext(this.plugin).memory.dreaming.updateEntry(entry.path, {
              alwaysInject: nextPin,
              ...(nextPin ? { verified: true } : {}),
            });
            await this.refresh();
            resolveKernelContext(this.plugin).memory.dreaming.syncOverview().catch(() => {});
          });
        }
        if (isProposed) {
          act.createEl("button", { cls: "ad-memory-board__quick", text: t("审阅提案"), attr: { type: "button" } })
            .addEventListener("click", (e) => { e.stopPropagation(); resolveKernelContext(this.plugin).memory.reviewMemories?.({ path: entry.path }); });
        } else if (entry.state === "有效" && !entry.verified) {
          const okBtn = act.createEl("button", { cls: "ad-memory-board__quick", text: "✓", attr: { "aria-label": t("确认这条记忆") } });
          okBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            await resolveKernelContext(this.plugin).memory.dreaming.setEntryState(entry.path, "有效");
            await this.refresh();
            resolveKernelContext(this.plugin).memory.dreaming.syncOverview().catch(() => {});
          });
        }
        if (entry.state !== "已拒绝") {
          const rejBtn = act.createEl("button", { cls: "ad-memory-board__quick", text: "✕", attr: { "aria-label": t("拒绝这条记忆") } });
          rejBtn.addEventListener("click", async (e) => {
            e.stopPropagation();
            await resolveKernelContext(this.plugin).memory.dreaming.setEntryState(entry.path, "已拒绝");
            await this.refresh();
            resolveKernelContext(this.plugin).memory.dreaming.syncOverview().catch(() => {});
          });
        }
        const del = act.createEl("button", { cls: "ad-memory-board__del", text: t("删除"), attr: { "aria-label": t("删除这条记忆") } });
        del.addEventListener("click", async (e) => {
          e.stopPropagation();
          await resolveKernelContext(this.plugin).memory.deleteMemoryFile?.(entry.path);
        });
        const refs = sourceRefs(entry);
        if (refs.length) {
          const badge = card.createSpan({ cls: "ad-memory-board__src", text: t("来源 {n}", { n: refs.length }) });
          badge.addEventListener("click", (e) => {
            e.stopPropagation();
            const ref = refs[0];
            resolveKernelContext(this.plugin).host.app.workspace.openLinkText(`${ref.path}${ref.blockId ? `#^${ref.blockId}` : ""}`, "", false);
          });
        }
        card.addEventListener("click", () => resolveKernelContext(this.plugin).host.app.workspace.openLinkText(entry.path, "", false));
      }
    }
    board.scrollLeft = prevLeft;
    board.scrollTop = prevTop;
  }
}
