// Empty state & inspector drawer DOM builders for MemoryGraphView.

import { resolveDataPaths } from "../../data-paths.js";
import { MEMORY_KINDS } from "../../memory-store.js";
import { extractSourceNotes } from "../../memory-graph.js";
import { t } from "../../i18n.js";

function addFocusAction(view, actions, node) {
  if (view.focusRootId === node.id) return;
  actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("查看一跳邻域") })
    .addEventListener("click", () => view.setFocus(node.nodeType === "memory" ? node : { id: node.id }));
}

export function renderMemoryRelations(view, drawer, node) {
  const relations = view.model.relationsById.get(node.id) || [];
  if (relations.length) {
    const section = drawer.createDiv({ cls: "ad-mem-graph__sec" });
    section.createDiv({ cls: "ad-mem-graph__seclabel", text: t("记忆关系") });
    for (const { type, other, outgoing } of relations) {
      const label = type === "conflict" ? t("冲突")
        : type === "extends" ? (outgoing ? t("补充自") : t("补充细节"))
          : (outgoing ? t("替代旧版") : t("被新版替代"));
      const item = section.createEl("button", { cls: "ad-mem-graph__relitem" });
      item.createDiv({ cls: "ad-mem-graph__reltitle", text: other.glossaryTerm || other.title || other.text });
      item.createDiv({ cls: "ad-mem-graph__relmeta", text: label });
      item.addEventListener("click", () => view.setFocus({ path: other.path, project: other.project }));
    }
  }
  const history = view.model.termHistoryById.get(node.id);
  if (!history?.length) return;
  const section = drawer.createDiv({ cls: "ad-mem-graph__sec" });
  section.createDiv({ cls: "ad-mem-graph__seclabel", text: t("术语变更历史 ({n})", { n: history.length }) });
  for (const entry of history) {
    const row = section.createDiv({ cls: "ad-mem-graph__body" });
    const link = extractSourceNotes([...(entry.sources || []), ...(entry.sourceNotes || [])])[0]?.slice(2, -2) || "";
    row.createEl("button", { cls: "ad-mem-graph__chip", text: entry.verifiedAt || entry.date })
      .addEventListener("click", () => view.setFocus({ path: entry.path }));
    row.createDiv({ text: `${entry.glossaryBefore || t("新增术语")} → ${entry.text}` });
    if (link && view.sourceIsVisible(link, entry.path)) {
      row.createEl("button", { cls: "ad-mem-graph__chip", text: t("打开原文") })
        .addEventListener("click", () => view.openSourceNote(link, entry.path));
    }
  }
}

export function renderGraphEmptyState(view) {
  const empty = view._emptyEl;
  if (!empty) return;
  const isFileStore = Boolean(view.plugin?.dreaming?.storeMode);
  if (isFileStore && view.entries.length > 0 && view.model.nodes.length > 0) {
    empty.style.display = "none";
    return;
  }
  empty.empty();
  empty.style.display = "flex";
  const card = empty.createDiv({ cls: "ad-mem-graph__emptycard" });
  if (!isFileStore) {
    card.createDiv({ cls: "ad-mem-graph__emptytitle", text: t("尚未启用一文一条记忆库") });
    card.createDiv({
      cls: "ad-mem-graph__emptydesc",
      text: t("记忆知识图谱读取 {dir} 目录下的一文一条笔记与图谱连线。迁移后即可浏览项目、概念、来源与冲突网络。", { dir: (view.plugin?.dreaming?.dir || resolveDataPaths(view.plugin?.settings).memoryDir) + "/" }),
    });
    const actions = card.createDiv({ cls: "ad-mem-graph__actions" });
    const migrateBtn = actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("初始化 / 迁移记忆库") });
    migrateBtn.addEventListener("click", async () => {
      await view.plugin?.migrateMemoryToFiles?.();
      await view.refresh({ fit: true });
    });
  } else if (view.entries.length > 0 && view.model.nodes.length === 0) {
    card.createDiv({ cls: "ad-mem-graph__emptytitle", text: t("没有匹配的记忆节点") });
    card.createDiv({
      cls: "ad-mem-graph__emptydesc",
      text: t("当前筛选条件或搜索词未命中记忆节点，可以重置筛选查看全部图谱。"),
    });
    const actions = card.createDiv({ cls: "ad-mem-graph__actions" });
    actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("重置筛选") }).addEventListener("click", () => {
      view.filterQuery = "";
      view.filterProject = "all";
      view.onlyPending = view.onlyVerified = view.onlyConflicts = false;
      if (view._searchInput) view._searchInput.value = "";
      if (view._projectSelect) view._projectSelect.value = "all";
      view.updateToolbarStates();
      view.setFocus();
    });
  } else {
    card.createDiv({ cls: "ad-mem-graph__emptytitle", text: t("记忆库暂时为空") });
    card.createDiv({
      cls: "ad-mem-graph__emptydesc",
      text: t("可以先运行一次 Dream 提炼近期会话记忆，或去记忆看板手动新建与导入。"),
    });
    const actions = card.createDiv({ cls: "ad-mem-graph__actions" });
    actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("立即 Dream") }).addEventListener("click", async () => {
      await view.plugin?.dreaming?.run?.(true, { drain: true });
      await view.refresh({ fit: true });
    });
    actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("打开记忆看板") }).addEventListener("click", () => {
      view.plugin?.openMemoryBoard?.();
    });
  }
}

export function renderGraphDrawer(view) {
  const drawer = view._drawerEl;
  if (!drawer) return;
  const node = view.selectedId ? view.model.nodeById.get(view.selectedId) : null;
  if (!node) {
    drawer.style.display = "none";
    drawer.empty();
    return;
  }
  drawer.empty();
  drawer.style.display = "flex";

  const head = drawer.createDiv({ cls: "ad-mem-graph__drawerhead" });
  head.createDiv({ cls: "ad-mem-graph__drawertitle", text: node.label });
  head.createEl("button", { cls: "ad-mem-graph__close", text: "✕", attr: { "aria-label": t("关闭详情") } })
    .addEventListener("click", () => view.selectNode(""));

  const badges = drawer.createDiv({ cls: "ad-mem-graph__badges" });
  if (node.nodeType === "memory") {
    badges.createSpan({ cls: "ad-mem-graph__badge", text: t(MEMORY_KINDS[node.kind] || node.kind) });
    badges.createSpan({ cls: "ad-mem-graph__badge", text: node.entry?.status === "proposed" ? t("待审提案") : node.historical && node.state === "有效" ? t("历史版本") : t(node.state || "有效") });
    badges.createSpan({
      cls: `ad-mem-graph__badge ${node.verified ? "is-ok" : "is-warn"}`,
      text: node.verified ? t("✓ 已确认") : t("待确认"),
    });
    if (node.hasConflict) {
      badges.createSpan({ cls: "ad-mem-graph__badge is-bad", text: t("⚠ 冲突") });
    }
    if (node.date) badges.createSpan({ cls: "ad-mem-graph__badge", text: node.date });
    if (node.hits > 0) badges.createSpan({ cls: "ad-mem-graph__badge", text: t("命中 {n}", { n: node.hits }) });

    const entryText = node.entry?.text || "";
    if (entryText && entryText !== node.label) {
      drawer.createDiv({ cls: "ad-mem-graph__body", text: entryText });
    }
    if (node.entry?.description) {
      drawer.createDiv({ cls: "ad-mem-graph__tooltipmeta", text: node.entry.description });
    }

    const actions = drawer.createDiv({ cls: "ad-mem-graph__actions" });
    if (node.path && node.state === "有效" && (!node.verified || node.hasConflict)) {
      const label = node.entry?.status === "proposed" ? t("审阅提案") : t("审阅记忆");
      actions.createEl("button", { cls: "ad-mem-graph__btn", text: label })
        .addEventListener("click", () => view.plugin?.reviewMemories?.({ path: node.path }));
    } else if (node.state !== "已拒绝") {
      const rejBtn = actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("✕ 拒绝") });
      rejBtn.addEventListener("click", async () => {
        await view.plugin?.dreaming?.setEntryState?.(node.path, "已拒绝");
        view.plugin?.dreaming?.syncOverview?.().catch?.(() => {});
        await view.plugin?.refreshMemoryBoards?.();
        await view.refresh({ fit: false });
      });
    }
    if (node.path) {
      actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("打开笔记") }).addEventListener("click", () => {
        view.plugin?.app?.workspace?.openLinkText?.(node.path, "", false);
      });
    }
    addFocusAction(view, actions, node);
    renderMemoryRelations(view, drawer, node);

    if (node.project || node.concepts?.length) {
      const relSec = drawer.createDiv({ cls: "ad-mem-graph__sec" });
      relSec.createDiv({ cls: "ad-mem-graph__seclabel", text: t("关联项目与概念") });
      const list = relSec.createDiv({ cls: "ad-mem-graph__chiplist" });
      if (node.project) {
        const pId = "proj:" + node.project;
        list.createEl("button", { cls: "ad-mem-graph__chip", text: node.project }).addEventListener("click", () => {
          if (view.model.nodeById.has(pId)) view.selectNode(pId, { panTo: true });
        });
      }
      for (const c of node.concepts || []) {
        const cId = "concept:" + c;
        const cNode = view.model.nodeById.get(cId);
        list.createEl("button", {
          cls: `ad-mem-graph__chip ${cNode?.promotionReady ? "is-ghost" : ""}`.trim(),
          text: cNode?.promotionReady ? `${c} ✦` : c,
        }).addEventListener("click", () => {
          if (cNode) view.selectNode(cId, { panTo: true });
        });
      }
    }

    if (node.parsedSources?.length) {
      const sSec = drawer.createDiv({ cls: "ad-mem-graph__sec" });
      sSec.createDiv({ cls: "ad-mem-graph__seclabel", text: t("来源定位 ({n})", { n: node.parsedSources.length }) });
      for (const src of node.parsedSources) {
        const link = extractSourceNotes([src.raw])[0]?.slice(2, -2) || "";
        const item = sSec.createEl("button", { cls: "ad-mem-graph__relitem" });
        item.createDiv({ cls: "ad-mem-graph__reltitle", text: src.quote || src.target || src.raw });
        item.createDiv({ cls: "ad-mem-graph__relmeta", text: link });
        item.disabled = !link;
        if (link) item.addEventListener("click", () => view.openSourceNote(link, node.path));
      }
    }
    return;
  }

  const hubKind = node.nodeType === "project" ? t("项目枢纽") : node.nodeType === "concept" ? t("概念节点") : t("来源笔记");
  badges.createSpan({ cls: "ad-mem-graph__badge", text: hubKind });
  badges.createSpan({ cls: "ad-mem-graph__badge", text: t("{n} 条关联记忆", { n: node.memoryCount || node.degree || 0 }) });
  if (node.promotionReady) {
    badges.createSpan({ cls: "ad-mem-graph__badge is-warn", text: t("可晋升为概念页") });
  } else if (node.existsInVault) {
    badges.createSpan({ cls: "ad-mem-graph__badge is-ok", text: t("库内已有笔记") });
  }

  const actions = drawer.createDiv({ cls: "ad-mem-graph__actions" });
  if (node.nodeType === "source" && node.path) {
    actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("打开笔记") })
      .addEventListener("click", () => view.openSourceNote(node.path));
  } else if (node.existsInVault) {
    actions.createEl("button", { cls: "ad-mem-graph__btn", text: t("打开笔记") })
      .addEventListener("click", () => view.openWikiTarget(node.label));
  }
  addFocusAction(view, actions, node);

  const connectedIds = [...(view.model.adj.get(node.id) || [])];
  const memNeighbors = connectedIds
    .map((id) => view.model.nodeById.get(id))
    .filter((n) => n && n.nodeType === "memory");
  if (memNeighbors.length) {
    const mSec = drawer.createDiv({ cls: "ad-mem-graph__sec" });
    mSec.createDiv({ cls: "ad-mem-graph__seclabel", text: t("关联记忆") });
    for (const mn of memNeighbors.slice(0, 30)) {
      const item = mSec.createEl("button", { cls: "ad-mem-graph__relitem" });
      item.createDiv({ cls: "ad-mem-graph__reltitle", text: mn.label });
      item.createDiv({
        cls: "ad-mem-graph__relmeta",
        text: `${t(MEMORY_KINDS[mn.kind] || mn.kind)} · ${mn.verified ? t("已确认") : t("待确认")}${mn.date ? ` · ${mn.date}` : ""}`,
      });
      item.addEventListener("click", () => view.selectNode(mn.id, { panTo: true }));
    }
  }
}
