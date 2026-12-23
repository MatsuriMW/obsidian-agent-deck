// 记忆知识图谱（standalone ItemView）：双视觉风格（编辑室莫兰迪纸墨 / 星图观测站）、
// 零外部依赖 Canvas 2D 渲染、力导向 / 项目聚类双布局、一跳邻域聚焦与右侧检验抽屉。
import { ItemView } from "obsidian";
import { isPathExcluded } from "../../core/memory-query-core.js";
import { MEMORY_KINDS } from "../../memory-store.js";
import { normalizeLinkName } from "../../memory-graph.js";
import { buildMemoryGraphModel, graphBounds, seedGraphLayout, stepGraphLayout } from "../../memory-graph-data.js";
import {
  isDarkTheme,
  reducedMotionPreferred,
  themePalette,
  nodeFillColor,
  drawMemoryGraph,
} from "./memory-graph-renderer.js";
import { renderGraphEmptyState, renderGraphDrawer, renderMemoryRelations } from "./memory-graph-drawer.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

export const MEMORY_GRAPH_TYPE = "agent-deck-memory-graph";
export const MEMORY_GRAPH_STYLES = ["editorial", "observatory"];

const VALID_LAYOUTS = new Set(["force", "cluster"]);
const VALID_COLORS = new Set(["kind", "trust", "heat"]);

export class MemoryGraphView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.entries = [];
    this.model = buildMemoryGraphModel([]);
    this.layoutState = seedGraphLayout(this.model);

    const ui = resolveKernelContext(plugin).host?.settings?.ui || {};
    this.visualStyle = MEMORY_GRAPH_STYLES.includes(ui.memoryGraphStyle) ? ui.memoryGraphStyle : "editorial";
    this.layoutMode = VALID_LAYOUTS.has(ui.memoryGraphLayout) ? ui.memoryGraphLayout : "force";
    this.colorBy = VALID_COLORS.has(ui.memoryGraphColorBy) ? ui.memoryGraphColorBy : "kind";

    this.filterQuery = "";
    this.filterProject = "all";
    this.onlyPending = false;
    this.onlyVerified = true;
    this.onlyConflicts = false;
    this.includeSources = false;
    this.includeArchived = false;

    this.selectedId = "";
    this.hoveredId = "";
    this.focusRootId = "";
    this.focusPath = "";

    this.camera = { x: 480, y: 320, scale: 1 };
    this.canvasSize = { width: 960, height: 640 };

    this._rafId = 0;
    this._drawRafId = 0;
    this._simAlpha = 0;
    this._simTicks = 0;
    this._settled = true;
    this._closed = false;
    this._dragState = null;
    this._resizeObserver = null;
    this._canvas = null;
    this._stageEl = null;
    this._drawerEl = null;
    this._hudEl = null;
    this._tooltipEl = null;
    this._emptyEl = null;
    this._projectSelect = null;
    this._renderPending = false;
  }

  getViewType() { return MEMORY_GRAPH_TYPE; }
  getDisplayText() { return t("记忆知识图谱"); }
  getIcon() { return "git-fork"; }

  async onOpen() {
    this._closed = false;
    this.buildShell();
    await this.refresh({ fit: true });
  }

  onResize() {
    if (!this._closed && !this._settled && !this._rafId) this.startLoop();
  }

  async onClose() {
    this._closed = true;
    if (this._rafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._rafId);
      this._rafId = 0;
    }
    if (this._drawRafId && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(this._drawRafId);
      this._drawRafId = 0;
    }
    this._renderPending = false;
    this._resizeObserver?.disconnect?.();
    this._resizeObserver = null;
    this._dragState = null;
  }

  persistUiPref(key, value) {
    const ui = (resolveKernelContext(this.plugin).host?.settings && (resolveKernelContext(this.plugin).host.settings.ui ||= {}));
    if (ui) {
      ui[key] = value;
      resolveKernelContext(this.plugin).host.saveSettings?.().catch?.(() => {});
    }
  }

  setVisualStyle(nextStyle) {
    if (!MEMORY_GRAPH_STYLES.includes(nextStyle) || nextStyle === this.visualStyle) return;
    this.visualStyle = nextStyle;
    this.contentEl?.setAttribute?.("data-style", nextStyle);
    this.persistUiPref("memoryGraphStyle", nextStyle);
    this.updateToolbarStates();
    this.updateLegend();
    this.requestDraw();
  }

  setLayoutMode(nextLayout) {
    if (!VALID_LAYOUTS.has(nextLayout) || nextLayout === this.layoutMode) return;
    this.layoutMode = nextLayout;
    this.persistUiPref("memoryGraphLayout", nextLayout);
    this.updateToolbarStates();
    this.reseedAndSettle(true);
  }

  setColorBy(nextColor) {
    if (!VALID_COLORS.has(nextColor) || nextColor === this.colorBy) return;
    this.colorBy = nextColor;
    this.persistUiPref("memoryGraphColorBy", nextColor);
    this.updateLegend();
    this.requestDraw();
  }

  existingNotesSet() {
    const files = resolveKernelContext(this.plugin).host?.app?.vault?.getFiles?.() || [];
    const out = new Set();
    for (const f of files) {
      const p = String(f?.path || f || "");
      if (!p) continue;
      out.add(p);
      if (f?.basename) out.add(f.basename);
    }
    return out;
  }

  async refresh({ fit = false, scope = null } = {}) {
    this.entries = await (resolveKernelContext(this.plugin).memory?.dreaming?.loadEntries?.() || Promise.resolve([]));
    if (scope) {
      const entry = scope.path ? this.entries.find((e) => !e.private && e.path === scope.path) : null;
      this.filterProject = scope.project || entry?.project || normalizeLinkName(entry?.projectLink || "").split("/").pop() || "all";
      this.filterQuery = "";
      this.onlyVerified = true;
      this.onlyPending = this.onlyConflicts = this.includeArchived = false;
      this.includeSources = Boolean(entry);
      this.focusRootId = this.selectedId = "";
      this.focusPath = entry?.path || "";
      if (this._searchInput) this._searchInput.value = "";
      this.updateToolbarStates();
    }
    this.rebuildModel({ fit });
  }

  setFocus(node = null) {
    this.focusRootId = node?.id || "";
    this.focusPath = node?.path || "";
    if (this.focusPath) this.includeSources = true;
    if (node?.project && this.filterProject !== "all") this.filterProject = node.project;
    if (node) this.selectedId = node.id || "";
    this.updateToolbarStates();
    this.rebuildModel({ fit: true });
  }

  rebuildModel({ fit = false } = {}) {
    const hitStats = resolveKernelContext(this.plugin).memory?.dreaming?.cfg?.hitStats || {};
    this.model = buildMemoryGraphModel(this.entries, {
      includeArchived: this.includeArchived,
      includeSources: this.includeSources,
      onlyPending: this.onlyPending,
      onlyVerified: this.onlyVerified,
      rootId: this.focusRootId,
      rootPath: this.focusPath,
      allowSource: (link, origin) => this.sourceIsVisible(link, origin),
      onlyConflicts: this.onlyConflicts,
      project: this.filterProject,
      query: this.focusRootId || this.focusPath ? "" : this.filterQuery,
      hitStats,
      existingNotes: this.existingNotesSet(),
    });
    this.focusRootId = this.model.rootId;
    if (!this.focusRootId) this.focusPath = "";
    if (!this.model.nodeById.has(this.selectedId)) this.selectedId = this.focusRootId;
    if (this.hoveredId && !this.model.nodeById.has(this.hoveredId)) this.hoveredId = "";

    this.refreshProjectSelect();
    this.reseedAndSettle(fit);
    this.updateLegend();
    this.renderEmptyState();
    this.renderDrawer();
  }

  reseedAndSettle(fit = false) {
    const w = Math.max(360, this.canvasSize.width || 960);
    const h = Math.max(260, this.canvasSize.height || 640);
    this.layoutState = seedGraphLayout(this.model, { layout: this.layoutMode, width: w, height: h });
    this._simAlpha = 1;
    this._simTicks = 0;
    this._settled = false;
    const preWarmSteps = reducedMotionPreferred() ? 100 : 72;
    for (let i = 0; i < preWarmSteps && this.model.nodes.length; i++) {
      stepGraphLayout(this.model, this.layoutState, {
        layout: this.layoutMode,
        alpha: 1 - (i / (preWarmSteps + 28)),
        centerX: w * 0.5,
        centerY: h * 0.5,
      });
    }
    if (reducedMotionPreferred()) this._settled = true;
    if (fit) this.fitCamera();
    this.startLoop();
  }

  fitCamera() {
    const w = Math.max(320, this.canvasSize.width || 960);
    const h = Math.max(240, this.canvasSize.height || 640);
    const b = graphBounds(this.model, this.layoutState.positions);
    if (!b.width && !b.height) {
      this.camera = { x: w * 0.5, y: h * 0.5, scale: 1 };
      this.requestDraw();
      return;
    }
    const pad = 68;
    const scaleX = (w - pad * 2) / Math.max(80, b.width);
    const scaleY = (h - pad * 2) / Math.max(80, b.height);
    this.camera = {
      x: b.cx,
      y: b.cy,
      scale: Math.max(0.28, Math.min(1.15, Math.min(scaleX, scaleY))),
    };
    this.requestDraw();
  }

  zoomBy(factor) {
    this.camera.scale = Math.max(0.22, Math.min(3.6, (this.camera.scale || 1) * factor));
    this.requestDraw();
  }

  buildShell() {
    const root = this.contentEl;
    root.empty();
    root.addClass("ad-mem-graph");
    root.setAttribute?.("data-style", this.visualStyle);
    root.setAttribute?.("tabindex", "-1");
    if (!this._escBound) {
      this._escBound = true;
      root.addEventListener?.("keydown", (e) => {
        if (e.key === "Escape" && (this.focusRootId || this.selectedId)) {
          this.selectNode("");
          this.setFocus();
        }
      });
    }

    const bar = root.createDiv({ cls: "ad-mem-graph__bar" });

    const styleGroup = bar.createDiv({ cls: "ad-mem-graph__seg" });
    this._styleBtns = new Map();
    for (const [id, label] of [["editorial", t("编辑室")], ["observatory", t("星图")]]) {
      const btn = styleGroup.createEl("button", { cls: "ad-mem-graph__segbtn", text: label });
      btn.addEventListener("click", () => this.setVisualStyle(id));
      this._styleBtns.set(id, btn);
    }

    const layoutGroup = bar.createDiv({ cls: "ad-mem-graph__seg" });
    this._layoutBtns = new Map();
    for (const [id, label] of [["force", t("力导向")], ["cluster", t("项目聚类")]]) {
      const btn = layoutGroup.createEl("button", { cls: "ad-mem-graph__segbtn", text: label });
      btn.addEventListener("click", () => this.setLayoutMode(id));
      this._layoutBtns.set(id, btn);
    }

    const colorSel = bar.createEl("select", { cls: "ad-mem-graph__sel", attr: { "aria-label": t("着色维度") } });
    for (const [id, label] of [["kind", t("按类型")], ["trust", t("按可信度")], ["heat", t("按热度")]]) {
      const opt = colorSel.createEl("option", { text: label });
      opt.value = id;
      if (this.colorBy === id) opt.selected = true;
    }
    colorSel.addEventListener("change", () => this.setColorBy(colorSel.value));

    this._projectSelect = bar.createEl("select", { cls: "ad-mem-graph__sel", attr: { "aria-label": t("按项目筛选") } });
    this._projectSelect.addEventListener("change", () => {
      this.filterProject = this._projectSelect.value || "all";
      this.setFocus();
    });

    const searchIn = bar.createEl("input", {
      cls: "ad-mem-graph__search",
      attr: { type: "search", placeholder: t("搜索记忆、概念或项目…") },
    });
    this._searchInput = searchIn;
    searchIn.value = this.filterQuery;
    searchIn.addEventListener("input", () => {
      this.filterQuery = searchIn.value || "";
      this.setFocus();
    });

    const filterGroup = bar.createDiv({ cls: "ad-mem-graph__group" });
    this._filterPills = [];
    const pills = [
      { key: "onlyVerified", label: t("仅已确认") },
      { key: "onlyPending", label: t("待确认") },
      { key: "onlyConflicts", label: t("仅冲突") },
      { key: "includeSources", label: t("显示来源节点") },
      { key: "includeArchived", label: t("含历史与归档") },
    ];
    for (const spec of pills) {
      const pill = filterGroup.createEl("button", { cls: "ad-mem-graph__pill", text: spec.label });
      pill.addEventListener("click", () => {
        this[spec.key] = !this[spec.key];
        if (this[spec.key] && spec.key === "onlyPending") this.onlyVerified = false;
        if (this[spec.key] && spec.key === "onlyVerified") this.onlyPending = false;
        this.updateToolbarStates();
        this.rebuildModel({ fit: true });
      });
      this._filterPills.push({ key: spec.key, el: pill });
    }

    const actGroup = bar.createDiv({ cls: "ad-mem-graph__group" });
    this._clearFocus = actGroup.createEl("button", { cls: "ad-mem-graph__btn", text: t("退出一跳邻域") });
    this._clearFocus.addEventListener("click", () => this.setFocus());
    actGroup.createEl("button", { cls: "ad-mem-graph__btn", text: t("适配视野") }).addEventListener("click", () => this.fitCamera());
    actGroup.createEl("button", { cls: "ad-mem-graph__btn", text: t("刷新") }).addEventListener("click", () => this.refresh({ fit: false }));
    actGroup.createEl("button", { cls: "ad-mem-graph__btn", text: t("看板") }).addEventListener("click", () => resolveKernelContext(this.plugin).memory?.openMemoryBoard?.());

    // Stage
    this._stageEl = root.createDiv({ cls: "ad-mem-graph__stage" });
    this._canvas = this._stageEl.createEl("canvas", { cls: "ad-mem-graph__canvas" });
    this._hudEl = this._stageEl.createDiv({ cls: "ad-mem-graph__hud" });
    this._tooltipEl = this._stageEl.createDiv({ cls: "ad-mem-graph__tooltip" });
    this._tooltipEl.style.display = "none";
    this._drawerEl = this._stageEl.createDiv({ cls: "ad-mem-graph__drawer" });
    this._drawerEl.style.display = "none";
    this._emptyEl = this._stageEl.createDiv({ cls: "ad-mem-graph__empty" });
    this._emptyEl.style.display = "none";
    const zoomBox = this._stageEl.createDiv({ cls: "ad-mem-graph__zoom" });
    zoomBox.createEl("button", { cls: "ad-mem-graph__btn ad-mem-graph__zoombtn", text: "−" })
      .addEventListener("click", () => this.zoomBy(0.8));
    zoomBox.createEl("button", { cls: "ad-mem-graph__btn ad-mem-graph__zoombtn", text: t("适配视野") })
      .addEventListener("click", () => this.fitCamera());
    zoomBox.createEl("button", { cls: "ad-mem-graph__btn ad-mem-graph__zoombtn", text: "+" })
      .addEventListener("click", () => this.zoomBy(1.25));

    this.bindCanvasEvents();
    this.observeResize();
    this.updateToolbarStates();
  }

  refreshProjectSelect() {
    const sel = this._projectSelect;
    if (!sel) return;
    sel.empty();
    sel.createEl("option", { text: t("全部项目") }).value = "all";
    const projects = new Set(this.model.projects);
    if (this.filterProject !== "all") projects.add(this.filterProject);
    for (const pname of projects) sel.createEl("option", { text: pname }).value = pname;
    sel.value = this.filterProject;
    if (this._clearFocus) this._clearFocus.hidden = !this.focusRootId;
  }

  updateToolbarStates() {
    for (const [id, el] of this._styleBtns?.entries?.() || []) {
      el.classList?.toggle?.("is-active", this.visualStyle === id);
    }
    for (const [id, el] of this._layoutBtns?.entries?.() || []) {
      el.classList?.toggle?.("is-active", this.layoutMode === id);
    }
    for (const { key, el } of this._filterPills || []) {
      el.classList?.toggle?.("is-active", Boolean(this[key]));
      el.setAttribute?.("aria-pressed", String(Boolean(this[key])));
    }
  }

  observeResize() {
    const updateSize = () => {
      const rect = this._stageEl?.getBoundingClientRect?.();
      if (rect && rect.width > 0 && rect.height > 0) {
        this.canvasSize = { width: rect.width, height: rect.height };
        this.requestDraw();
      }
    };
    if (typeof ResizeObserver !== "undefined" && this._stageEl) {
      this._resizeObserver = new ResizeObserver(updateSize);
      this._resizeObserver.observe(this._stageEl);
    }
    updateSize();
  }

  screenToWorld(sx, sy) {
    const w = this.canvasSize.width || 960;
    const h = this.canvasSize.height || 640;
    const s = this.camera.scale || 1;
    return {
      x: (sx - w * 0.5) / s + this.camera.x,
      y: (sy - h * 0.5) / s + this.camera.y,
    };
  }

  hitTest(sx, sy) {
    const world = this.screenToWorld(sx, sy);
    const pad = 6 / Math.max(0.3, this.camera.scale || 1);
    let best = null;
    let bestDist = Infinity;
    for (let i = this.model.nodes.length - 1; i >= 0; i--) {
      const n = this.model.nodes[i];
      const p = this.layoutState.positions.get(n.id);
      if (!p) continue;
      const d = Math.hypot(world.x - p.x, world.y - p.y);
      const hitR = (n.radius || 7) + pad;
      if (d <= hitR && d < bestDist) {
        best = n;
        bestDist = d;
      }
    }
    return best;
  }

  bindCanvasEvents() {
    const canvas = this._canvas;
    if (!canvas) return;

    const localXY = (e) => {
      const rect = canvas.getBoundingClientRect?.() || { left: 0, top: 0 };
      return { sx: (e.clientX || 0) - rect.left, sy: (e.clientY || 0) - rect.top };
    };

    canvas.addEventListener("wheel", (e) => {
      e.preventDefault();
      const { sx, sy } = localXY(e);
      const before = this.screenToWorld(sx, sy);
      const factor = Math.exp(-(e.deltaY || 0) * 0.0014);
      const nextScale = Math.max(0.22, Math.min(3.6, (this.camera.scale || 1) * factor));
      const w = this.canvasSize.width || 960;
      const h = this.canvasSize.height || 640;
      this.camera.scale = nextScale;
      this.camera.x = before.x - (sx - w * 0.5) / nextScale;
      this.camera.y = before.y - (sy - h * 0.5) / nextScale;
      this.requestDraw();
    }, { passive: false });

    const activePointers = new Map();
    let pinch = null;
    const releaseDrag = (cancelled) => {
      canvas.classList?.remove?.("is-panning");
      const ds = this._dragState;
      this._dragState = null;
      if (!ds) return;
      if (ds.kind === "node" && ds.pos) {
        ds.pos.fx = null;
        ds.pos.fy = null;
        if (!cancelled && !ds.moved) this.selectNode(ds.nodeId);
      } else if (ds.kind === "pan" && !cancelled && !ds.moved) {
        this.selectNode("");
      }
    };

    canvas.addEventListener("pointerdown", (e) => {
      if (e.pointerType !== "touch" && e.button !== 0) return;
      const { sx, sy } = localXY(e);
      activePointers.set(e.pointerId, { sx, sy });
      canvas.setPointerCapture?.(e.pointerId);
      if (activePointers.size === 2) {
        releaseDrag(true);
        const pts = [...activePointers.values()];
        const midX = (pts[0].sx + pts[1].sx) * 0.5;
        const midY = (pts[0].sy + pts[1].sy) * 0.5;
        pinch = {
          dist: Math.max(1, Math.hypot(pts[1].sx - pts[0].sx, pts[1].sy - pts[0].sy)),
          scale: this.camera.scale || 1,
          worldMid: this.screenToWorld(midX, midY),
        };
        this.updateTooltip(null);
        return;
      }
      if (activePointers.size > 2) return;
      const hit = this.hitTest(sx, sy);
      if (hit) {
        const pos = this.layoutState.positions.get(hit.id);
        this._dragState = {
          kind: "node",
          nodeId: hit.id,
          startX: sx,
          startY: sy,
          moved: false,
          pos,
        };
      } else {
        this._dragState = {
          kind: "pan",
          startX: sx,
          startY: sy,
          camX: this.camera.x,
          camY: this.camera.y,
          moved: false,
        };
        canvas.classList?.add?.("is-panning");
      }
    });

    canvas.addEventListener("pointermove", (e) => {
      const { sx, sy } = localXY(e);
      if (activePointers.has(e.pointerId)) activePointers.set(e.pointerId, { sx, sy });
      if (pinch && activePointers.size >= 2) {
        const pts = [...activePointers.values()];
        const dist = Math.max(1, Math.hypot(pts[1].sx - pts[0].sx, pts[1].sy - pts[0].sy));
        const midX = (pts[0].sx + pts[1].sx) * 0.5;
        const midY = (pts[0].sy + pts[1].sy) * 0.5;
        const nextScale = Math.max(0.22, Math.min(3.6, pinch.scale * (dist / pinch.dist)));
        const w = this.canvasSize.width || 960;
        const h = this.canvasSize.height || 640;
        this.camera.scale = nextScale;
        this.camera.x = pinch.worldMid.x - (midX - w * 0.5) / nextScale;
        this.camera.y = pinch.worldMid.y - (midY - h * 0.5) / nextScale;
        this.requestDraw();
        this.updateTooltip(null);
        return;
      }
      if (this._dragState) {
        const ds = this._dragState;
        const dist = Math.hypot(sx - ds.startX, sy - ds.startY);
        if (dist > 3) ds.moved = true;
        if (ds.kind === "node" && ds.pos && ds.moved) {
          const w = this.screenToWorld(sx, sy);
          ds.pos.fx = w.x;
          ds.pos.fy = w.y;
          ds.pos.x = w.x;
          ds.pos.y = w.y;
          this._simAlpha = Math.max(this._simAlpha, 0.35);
          this._settled = false;
          this.startLoop();
          this.updateTooltip(null);
          return;
        }
        if (ds.kind === "pan") {
          const s = this.camera.scale || 1;
          this.camera.x = ds.camX - (sx - ds.startX) / s;
          this.camera.y = ds.camY - (sy - ds.startY) / s;
          this.requestDraw();
          this.updateTooltip(null);
          return;
        }
      }

      if (e.pointerType === "touch") return;
      const hit = this.hitTest(sx, sy);
      const nextHover = hit ? hit.id : "";
      canvas.classList?.toggle?.("is-hover", Boolean(hit));
      if (nextHover !== this.hoveredId) {
        this.hoveredId = nextHover;
        this.requestDraw();
      }
      this.updateTooltip(hit, sx, sy);
    });

    const endPointer = (cancelled) => (e) => {
      activePointers.delete(e?.pointerId);
      if (activePointers.size < 2) pinch = null;
      releaseDrag(cancelled);
    };
    canvas.addEventListener("pointerup", endPointer(false));
    canvas.addEventListener("pointercancel", endPointer(true));

    canvas.addEventListener("pointerleave", () => {
      if (this.hoveredId) {
        this.hoveredId = "";
        this.requestDraw();
      }
      this.updateTooltip(null);
    });

    canvas.addEventListener("dblclick", (e) => {
      const { sx, sy } = localXY(e);
      const hit = this.hitTest(sx, sy);
      if (!hit) return;
      if (hit.nodeType === "memory" && hit.path) {
        resolveKernelContext(this.plugin).host?.app?.workspace?.openLinkText?.(hit.path, "", false);
      } else if (hit.nodeType === "source" && hit.path) {
        this.openSourceNote(hit.path);
      } else if ((hit.nodeType === "project" || hit.nodeType === "concept") && hit.existsInVault) {
        this.openWikiTarget(hit.label);
      }
    });
  }

  openWikiTarget(rawName) {
    const clean = normalizeLinkName(rawName);
    if (!clean) return;
    const dest = resolveKernelContext(this.plugin).host?.app?.metadataCache?.getFirstLinkpathDest?.(clean, "");
    resolveKernelContext(this.plugin).host?.app?.workspace?.openLinkText?.(dest?.path || clean, "", false);
  }

  sourceIsVisible(link, origin = "") {
    if (!link) return true;
    const app = resolveKernelContext(this.plugin).host?.app;
    const target = link.split("#", 1)[0];
    const file = app?.metadataCache?.getFirstLinkpathDest?.(target, origin);
    const fm = file && app?.metadataCache?.getFileCache?.(file)?.frontmatter;
    return !(String(fm?.private).toLowerCase() === "true"
      || isPathExcluded(file?.path || target, resolveKernelContext(this.plugin).host?.settings?.delegate?.excludedDirs));
  }

  openSourceNote(link, origin = "") {
    if (!this.sourceIsVisible(link, origin)) return;
    const target = link.split("#", 1)[0];
    const app = resolveKernelContext(this.plugin).host?.app;
    const file = app?.metadataCache?.getFirstLinkpathDest?.(target, origin);
    if (!file) return resolveKernelContext(this.plugin).host?.notice?.(t("找不到笔记：{path}", { path: target }));
    return app.workspace?.openLinkText?.(file.path + link.slice(target.length), "", true);
  }

  selectNode(nodeId, { panTo = false } = {}) {
    this.selectedId = nodeId && this.model.nodeById.has(nodeId) ? nodeId : "";
    if (panTo && this.selectedId) {
      const p = this.layoutState.positions.get(this.selectedId);
      if (p) {
        this.camera.x = p.x;
        this.camera.y = p.y;
        this.camera.scale = Math.max(this.camera.scale || 1, 1.05);
      }
    }
    this.renderDrawer();
    this.requestDraw();
  }

  updateTooltip(node, sx = 0, sy = 0) {
    const tip = this._tooltipEl;
    if (!tip) return;
    if (!node) {
      tip.style.display = "none";
      return;
    }
    tip.empty();
    tip.createDiv({ cls: "ad-mem-graph__tooltiptitle", text: node.label });
    let meta = "";
    if (node.nodeType === "memory") {
      const kindLabel = t(MEMORY_KINDS[node.kind] || node.kind);
      const ver = node.verified ? t("已确认") : t("待确认");
      meta = `${kindLabel} · ${ver}${node.hits ? ` · ${t("命中 {n}", { n: node.hits })}` : ""}`;
    } else if (node.nodeType === "project") {
      meta = t("项目枢纽 · {n} 条记忆", { n: node.memoryCount });
    } else if (node.nodeType === "concept") {
      meta = node.promotionReady
        ? t("概念 · {n} 条记忆（可晋升为概念页）", { n: node.memoryCount })
        : t("概念 · {n} 条记忆", { n: node.memoryCount });
    } else if (node.nodeType === "source") {
      meta = t("来源笔记 · {n} 条记忆", { n: node.memoryCount });
    }
    tip.createDiv({ cls: "ad-mem-graph__tooltipmeta", text: meta });
    tip.style.display = "block";
    const left = Math.min(Math.max(8, sx + 14), Math.max(12, (this.canvasSize.width || 600) - 240));
    const top = Math.min(Math.max(8, sy + 14), Math.max(12, (this.canvasSize.height || 400) - 70));
    tip.style.left = `${left}px`;
    tip.style.top = `${top}px`;
  }

  updateLegend() {
    const hud = this._hudEl;
    if (!hud) return;
    hud.empty();
    const s = this.model.stats;
    hud.createDiv({
      cls: "ad-mem-graph__stats",
      text: t("{m} 记忆 · {p} 项目 · {c} 概念 · {e} 连线", {
        m: s.memories,
        p: s.projects,
        c: s.concepts,
        e: s.edges,
      }),
    });

    const pal = themePalette(this.visualStyle, isDarkTheme());
    const lg = hud.createDiv({ cls: "ad-mem-graph__legend" });
    const addSwatch = (label, color, shapeCls = "") => {
      const item = lg.createSpan({ cls: "ad-mem-graph__lgitem" });
      const sw = item.createSpan({ cls: `ad-mem-graph__swatch ${shapeCls}`.trim() });
      sw.style.color = color;
      item.createSpan({ text: label });
    };

    if (this.colorBy === "kind") {
      for (const [k, label] of Object.entries(MEMORY_KINDS)) {
        addSwatch(t(label), pal.kinds[k]);
      }
    } else if (this.colorBy === "trust") {
      addSwatch(t("高可信"), pal.trust.high);
      addSwatch(t("中可信"), pal.trust.medium);
      addSwatch(t("低可信"), pal.trust.low);
      addSwatch(t("有冲突"), pal.trust.disputed);
    } else {
      addSwatch(t("冷门"), pal.heatStops[0]);
      addSwatch(t("常用"), pal.heatStops[1]);
      addSwatch(t("高频"), pal.heatStops[3]);
    }
    addSwatch(t("项目"), pal.project, "is-hex");
    addSwatch(t("概念"), pal.concept, "is-diamond");
    if (s.ghostConcepts > 0) addSwatch(t("候选概念"), pal.ghostConcept, "is-diamond is-ghost");
    for (const [type, label, color] of [
      ["extends", t("补充"), pal.concept], ["supersedes", t("替代"), pal.supersedes],
      ["conflict", t("冲突"), pal.conflict], ["source", t("来源连线"), pal.source],
    ]) {
      if (this.model.edges.some((edge) => edge.edgeType === type)) addSwatch(label, color, `is-line is-${type}`);
    }
  }

  renderEmptyState() {
    renderGraphEmptyState(this);
  }

  renderDrawer() {
    renderGraphDrawer(this);
  }

  renderMemoryRelations(drawer, node) {
    renderMemoryRelations(this, drawer, node);
  }

  startLoop() {
    if (this._closed) return;
    this.requestDraw();
    if (this._settled || this._rafId || typeof requestAnimationFrame !== "function") return;
    if (this.containerEl?.isShown && !this.containerEl.isShown()) return;
    if (typeof document !== "undefined" && document.hidden) return;
    const tick = () => {
      this._rafId = 0;
      if (this._closed) return;
      if (!this.model.nodes.length || this._settled) {
        this.draw();
        return;
      }
      if ((this.containerEl?.isShown && !this.containerEl.isShown()) || (typeof document !== "undefined" && document.hidden)) return;
      const w = Math.max(360, this.canvasSize.width || 960);
      const h = Math.max(260, this.canvasSize.height || 640);
      const disp = stepGraphLayout(this.model, this.layoutState, {
        layout: this.layoutMode,
        alpha: this._simAlpha,
        centerX: w * 0.5,
        centerY: h * 0.5,
      });
      this._simTicks = (this._simTicks || 0) + 1;
      this._simAlpha *= 0.96;
      this.draw();
      if (!this._dragState && (disp < 0.08 || this._simAlpha < 0.015 || this._simTicks >= 240)) {
        this._settled = true;
        return;
      }
      this._rafId = requestAnimationFrame(tick);
    };
    this._rafId = requestAnimationFrame(tick);
  }

  requestDraw() {
    if (this._closed || this._renderPending) return;
    this._renderPending = true;
    if (typeof requestAnimationFrame === "function") {
      this._drawRafId = requestAnimationFrame(() => {
        this._drawRafId = 0;
        this._renderPending = false;
        if (!this._closed) this.draw();
      });
    } else {
      this._renderPending = false;
      this.draw();
    }
  }

  nodeFillColor(node, pal) {
    return nodeFillColor(node, pal, this.colorBy, this.model.maxHits);
  }

  draw() {
    drawMemoryGraph(this._canvas, this);
  }
}
