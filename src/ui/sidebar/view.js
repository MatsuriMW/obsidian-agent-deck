// Agent Deck — the sidebar dashboard.

import { ItemView } from "obsidian";
import { AGENTS, AGENT_ORDER, VIEW_TYPE, fmtMin, fmtTok, dayKey, dayKeyToday, journalPath } from "../../constants.js";
import { setLucide, setBroomIcon } from "../icons.js";
import { renderDayTimeline, renderTopProjects, renderSparkline, renderUsageBars, usageLegendAgentIds } from "./view-charts.js";
import { AgentCardsModal } from "./view-modals.js";
import { t } from "../../i18n.js";
import { resolveSessionDisplayTitle } from "../../core/session-title-core.js";
import {
  createMemoSelector,
  patchClass,
  patchStyleVar,
  patchText,
  reconcileKeyed,
} from "../../core/ui-reactive.js";
import {
  createAgentCard,
  createSessionCard,
  fillNowProjectGroup,
  fillNowStatusGroup,
  fillStackGroup,
  updateAgentCard,
  updateSessionCard,
} from "./view-cards.js";

export { AgentCardsModal };
import { buildProjectGroups, buildNowStatusGroups, planRecentProjectDisplay, isWaitingSession, isActiveNowSession, orderNowSessions } from "../../project-workbench.js";
import { countFocusActive, resolveWipLimit, splitFocusAndAmbient } from "../../staged-queue.js";
import { renderAmbientSection, renderCollapsedAgentsRow, renderHistorySeedBanner, renderRecentToolbar, renderSegControl, renderSidebarOnboardingCard, renderStagedStrip } from "./staged-queue-ui.js";
import { treePlan, treeOrder } from "../../core/session-tree.js";
import { getAvailableUpdate } from "../../core/update-check.js";
import { hostManagesPluginUpdates } from "../../host/host-bridge.js";
import { collectHostChoices, matchesHostFilter, remoteHostLabel } from "../../remote-ssh-config.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { withEffectiveDayCutoff } from "../../spiral-compat.js";
import { renderProjectFolderActions, renderSidebarProjects } from "./view-projects.js";
import { ALL_PROJECTS_ID } from "../../project-attention-model.js";
import { RECENT_DAY_OPTIONS, dismissSidebarSession, resolveProjectsDays, resolveRecentDays } from "../../session-groups.js";

export { VIEW_TYPE, RECENT_DAY_OPTIONS };
export const MAX_RECENT_CARDS = 30;

export { matchesHostFilter };

export function filterRecentRows(rows, filter = "all", now = Date.now(), hostFilter = "all") {
  const scoped = hostFilter && hostFilter !== "all" ? rows.filter((x) => matchesHostFilter(x, hostFilter)) : rows;
  if (filter === "live") return scoped.filter((x) => ["run", "starting", "running", "busy"].includes(x.state));
  if (filter === "wait") return scoped.filter((x) => isWaitingSession(x, now));
  if (AGENTS[filter]) return scoped.filter((x) => x.agent === filter);
  return scoped;
}

export function planRecentDisplay(rows, { filter = "all", expanded = new Set(), maxCards = MAX_RECENT_CARDS } = {}) {
  if (AGENTS[filter]) {
    const cards = rows.slice(0, maxCards);
    return {
      mode: "flat",
      total: rows.length,
      renderedCount: cards.length,
      hiddenCount: Math.max(0, rows.length - cards.length),
      cards,
      groups: [],
    };
  }
  const byAgent = new Map();
  for (const s of rows) {
    const id = s.agent || "claude";
    let g = byAgent.get(id);
    if (!g) byAgent.set(id, g = { agent: id, items: [] });
    g.items.push(s);
  }
  const groups = [...byAgent.values()].slice(0, maxCards);
  let extraBudget = Math.max(0, maxCards - groups.length);
  let renderedCount = 0;
  const planned = groups.map((g) => {
    const isSingle = g.items.length === 1;
    const isExpanded = !isSingle && expanded.has(g.agent);
    const extra = isExpanded ? Math.min(g.items.length - 1, extraBudget) : 0;
    extraBudget -= extra;
    const visibleItems = g.items.slice(0, 1 + extra);
    renderedCount += visibleItems.length;
    return {
      agent: g.agent,
      items: g.items,
      visibleItems,
      expanded: isExpanded,
      stacked: !isSingle && !isExpanded,
      unshownCount: Math.max(0, g.items.length - visibleItems.length),
    };
  });
  return {
    mode: "grouped",
    total: rows.length,
    renderedCount,
    hiddenCount: Math.max(0, rows.length - renderedCount),
    cards: [],
    groups: planned,
  };
}

function patchSegActive(segEl, items, activeId) {
  if (!segEl?.children) return;
  for (let i = 0; i < items.length && i < segEl.children.length; i++) {
    patchClass(segEl.children[i], "is-on", items[i][0] === activeId);
  }
}

export class AgentDeckView extends ItemView {
  constructor(leaf, plugin) {
    super(leaf);
    this.plugin = plugin;
    this.filter = "all";
    this.hostFilter = "all";
    this.search = "";
    this.expandedAgents = new Set();
    this.expandedProjects = new Set();
    this.collapsedNowProjects = new Set();
    this.collapsedNowStatus = new Set();
    this.collapsedProjectFolders = new Set();
    this.projectFolderLimits = new Map();
    this._projectBarHeights = new Map();
    this._selectedProjectBar = "";
    this.stagedExpanded = false;
    this.ambientExpanded = false;
    this.showAllAgents = false;
    this._scroll = 0;
    this._projectsScroll = 0;
    this._bottomSlack = 0;
    this._renderEpoch = 0;
    this._liveFrame = null;
    this._filterRecentMemo = createMemoSelector(
      (rows, filter, _epoch, hostFilter) => filterRecentRows(rows, filter, Date.now(), hostFilter),
      (rows, filter, epoch, hostFilter) => [epoch, filter, hostFilter, rows.length],
    );
  }

  recentDays() {
    return resolveRecentDays(resolveKernelContext(this.plugin).host.settings);
  }

  projectsDays() {
    return resolveProjectsDays(resolveKernelContext(this.plugin).host.settings);
  }

  nowGroupBy() {
    const v = resolveKernelContext(this.plugin).host.settings?.ui?.nowGroupBy;
    return v === "flat" || v === "status" ? v : "project";
  }

  recentGroupBy() {
    return resolveKernelContext(this.plugin).host.settings?.ui?.recentGroupBy === "project" ? "project" : "agent";
  }

  sidebarMode() {
    return resolveKernelContext(this.plugin).host.settings?.ui?.sidebarMode === "projects" ? "projects" : "overview";
  }

  getViewType() { return VIEW_TYPE; }
  getDisplayText() { return "Agent Deck"; }
  getIcon() { return "gauge"; }

  async onOpen() {
    this.contentEl.addClass("ad-view");
    resolveKernelContext(this.plugin).ui.views.add(this);
    const onScroll = () => {
      if (this._reconcilingScroll) return;
      this._scroll = this.contentEl.scrollTop;
      this.reconcileBottomSlack();
    };
    if (typeof this.registerDomEvent === "function") this.registerDomEvent(this.contentEl, "scroll", onScroll, { passive: true });
    else if (this.contentEl.addEventListener) this.contentEl.addEventListener("scroll", onScroll, { passive: true });
    const refreshPending = () => { if (this._pendingRender) this.render(); };
    this.registerEvent(this.app.workspace.on("layout-change", refreshPending));
    this.registerEvent(this.app.workspace.on("active-leaf-change", refreshPending));
    this.render();
  }

  async onClose() {
    this._shell?.cleanupJournalSort?.();
    this._shell = null;
    this._resultSec = null;
    resolveKernelContext(this.plugin).ui.views.delete(this);
  }

  onResize() {
    if (this._pendingRender) this.render();
    else this.reconcileBottomSlack();
  }

  _ensureShell(root) {
    const attached = this._shell
      && this._shell.root === root
      && this._shell.dash.isConnected !== false
      && (!Array.isArray(root.children) || root.children.includes(this._shell.dash));
    if (attached) return { shell: this._shell, remounted: false };
    this._shell?.cleanupJournalSort?.();

    const p = this.plugin;
    root.empty();
    root.addClass("ad-view");
    const dash = root.createDiv({ cls: "ad-dash" });
    const head = dash.createDiv({ cls: "ad-head" });
    const search = head.createDiv({ cls: "ad-search" });
    setLucide(search.createSpan({ cls: "ad-search__icon" }), "search");
    const input = search.createEl("input", { cls: "ad-search__input", attr: { placeholder: t("搜会话…"), title: t("搜会话：标题、项目、第一步…"), "aria-label": t("搜会话：标题、项目、第一步…"), value: this.search } });
    const actions = head.createDiv({ cls: "ad-head__actions" });
    const workbenchBtn = actions.createEl("button", { cls: "ad-iconbtn ad-iconbtn--ghost", attr: { "aria-label": t("打开项目工作台（小队编排与拆解派发）") } });
    setLucide(workbenchBtn.createSpan({ cls: "ad-iconbtn__icon" }), "folder-kanban");
    workbenchBtn.onclick = () => p.openProjectWorkbench?.();
    const scanLabel = t("重新扫描本机会话并整理今天的日记");
    const scan = actions.createEl("button", { cls: "ad-iconbtn ad-iconbtn--ghost", attr: { "aria-label": scanLabel, title: scanLabel } });
    setLucide(scan.createSpan({ cls: "ad-iconbtn__icon" }), "refresh-cw");
    scan.onclick = () => p.rescanAndLog();
    const gear = actions.createEl("button", { cls: "ad-iconbtn ad-iconbtn--ghost", attr: { "aria-label": t("设置") } });
    setLucide(gear.createSpan({ cls: "ad-iconbtn__icon" }), "settings-2");
    gear.onclick = () => p.openSettings();

    const triggerSearchUpdate = () => {
      const was = Boolean(this.search.trim());
      this.search = input.value;
      if (was !== Boolean(this.search.trim()) || !this._resultSec) this.render();
      else this.renderSearch(this._resultSec);
    };
    input.addEventListener("compositionstart", () => { this._composing = true; });
    input.addEventListener("compositionend", () => {
      this._composing = false;
      this._pendingRender = false;
      triggerSearchUpdate();
    });
    input.oninput = (e) => {
      if (e?.isComposing || this._composing) return;
      triggerSearchUpdate();
    };
    input.onkeydown = (e) => {
      if (e.key === "Escape" && input.value) {
        e.preventDefault();
        input.value = "";
        this.search = "";
        this.render();
      }
    };

    const modeItems = [["overview", t("总览")], ["projects", t("项目")]];
    const modeWrap = dash.createDiv({ cls: "ad-modebar" });
    const modeBar = renderSegControl(modeWrap, "ad-modebar__seg", "ad-modebar__btn",
      modeItems,
      this.sidebarMode(),
      (id) => {
        if (this.search.trim()) {
          this.search = "";
          input.value = "";
        }
        if (this.sidebarMode() === id) { this.render(); return; }
        (p.settings.ui ||= {}).sidebarMode = id;
        p.saveSettings();
        this.render();
      },
    );

    const bannerSlot = dash.createDiv({ cls: "ad-slot ad-slot--banner" });
    const hostBarSlot = dash.createDiv({ cls: "ad-slot ad-slot--hostbar" });
    const bodySlot = dash.createDiv({ cls: "ad-dash__body" });
    this._shell = {
      root,
      dash,
      input,
      modeBar,
      modeItems,
      bannerSlot,
      hostBarSlot,
      bodySlot,
      mode: "",
      updateKey: null,
      dashSlots: null,
      projectsSlots: null,
      searchSec: null,
    };
    return { shell: this._shell, remounted: true };
  }

  _syncUpdateBanner(shell) {
    const p = this.plugin;
    const availableUpdate = hostManagesPluginUpdates(p.app) ? null : getAvailableUpdate(p.manifest?.version, p.settings);
    const isMobile = resolveKernelContext(p).host.isMobile;
    const mobileFlag = isMobile ? 1 : 0;
    const seedDays = p.settings?.ui?.historySeedBanner?.days || 0;
    const key = `${mobileFlag}|${seedDays}|${availableUpdate ? `${availableUpdate.latestVersion}|${availableUpdate.url}` : ""}`;
    if (shell.updateKey === key) return;
    shell.updateKey = key;
    shell.bannerSlot.empty();
    if (isMobile) {
      const mBanner = shell.bannerSlot.createDiv({ cls: "ad-update-banner ad-mobile-banner" });
      const mInfo = mBanner.createDiv({ cls: "ad-update-banner__text" });
      setLucide(mInfo.createSpan({ cls: "ad-update-banner__ico" }), "tablet");
      mInfo.createSpan({ text: t("平板/移动端伴生模式 · 笔记视图、状态切换、看板与待派发队列完整可用，本地 AI 扫描与派发由桌面端同步") });
    }
    if (seedDays) renderHistorySeedBanner(shell.bannerSlot, p, () => this.render());
    if (!availableUpdate) return;
    const banner = shell.bannerSlot.createDiv({ cls: "ad-update-banner" });
    const info = banner.createDiv({ cls: "ad-update-banner__text" });
    setLucide(info.createSpan({ cls: "ad-update-banner__ico" }), "arrow-up-circle");
    info.createSpan({ text: t("已有新版本 v{latest}", { latest: availableUpdate.latestVersion }) });
    const updActs = banner.createDiv({ cls: "ad-update-banner__actions" });
    const goBtn = updActs.createEl("button", {
      cls: "ad-update-banner__go",
      text: t("去更新"),
      attr: { type: "button" },
    });
    goBtn.onclick = () => p.openExternal?.(availableUpdate.url);
    const skipBtn = updActs.createEl("button", {
      cls: "ad-update-banner__dismiss",
      attr: { type: "button", "aria-label": t("跳过此版"), title: t("跳过此版") },
    });
    setLucide(skipBtn, "x");
    skipBtn.onclick = () => {
      p.settings.updateSkippedVersion = availableUpdate.latestVersion;
      p.saveSettings?.()?.catch?.(() => {});
      this.render();
    };
  }

  _ensureDashSlots(shell) {
    if (shell.dashSlots) return shell.dashSlots;
    const p = this.plugin;
    const body = shell.bodySlot;

    const journalBar = body.createDiv({ cls: "ad-journal-bar" });
    const organize = journalBar.createEl("button", {
      cls: "ad-btn ad-btn--xs ad-journal-bar__tidy",
      attr: { type: "button", title: `${t("整理日志版面")} (Ctrl+Alt+L)` },
    });
    setBroomIcon(organize.createSpan({ cls: "ad-journal-bar__ico" }));
    organize.createSpan({ text: t("整理日志") });
    organize.onclick = async () => {
      organize.disabled = true;
      try { await p.organizeJournal(); } catch (e) { p.notice(e.message); } finally { organize.disabled = false; }
    };
    const todayBtn = journalBar.createEl("button", {
      cls: "ad-btn ad-btn--xs ad-journal-bar__tidy",
      attr: { type: "button", title: t("打开今日日记") },
    });
    setLucide(todayBtn.createSpan({ cls: "ad-journal-bar__ico" }), "calendar");
    todayBtn.createSpan({ text: t("今日日记") });
    todayBtn.onclick = async () => {
      const ctx = resolveKernelContext(p);
      const target = journalPath(p.app, p.settings);
      let file = p.app?.vault?.getAbstractFileByPath?.(target);
      if (!file) {
        const res = await ctx.journal.promptJournalPolicyIfNeeded?.({ targetPath: target });
        if (res?.policy?.configured && res.policy.mode === "auto") file = await ctx.journal.autoLog?.createJournal?.(dayKeyToday(p.settings));
      }
      if (file) await p.app.workspace.getLeaf(false).openFile(file);
    };
    const more = journalBar.createEl("button", {
      cls: "ad-iconbtn ad-iconbtn--xs ad-iconbtn--ghost ad-journal-bar__more",
      attr: {
        type: "button",
        "aria-label": t("更多日记操作"),
        title: t("更多日记操作"),
        "aria-haspopup": "menu",
      },
    });
    setLucide(more.createSpan({ cls: "ad-iconbtn__icon" }), "ellipsis");
    more.onclick = (event) => resolveKernelContext(p).journal.openJournalMore(event);

    const hero = body.createDiv({ cls: "ad-hero" });
    const quickCap = body.createEl("button", {
      cls: "ad-quickcap",
      attr: { type: "button", title: t("快速记录到今日日记，或添加待派发任务") },
    });
    setLucide(quickCap.createSpan({ cls: "ad-quickcap__icon" }), "send");
    quickCap.createSpan({ cls: "ad-quickcap__label", text: t("快速记一笔 / 派发任务") });
    const quickCapTag = quickCap.createSpan({ cls: "ad-quickcap__tag", text: t("待派发") });
    quickCapTag.hidden = true;
    quickCap.onclick = () => p.openQuickCaptureModal?.();

    const nowSec = body.createDiv({ cls: "ad-sec ad-sec--now" });
    const nowHead = this.secHead(nowSec, t("现在"), " ");
    const nowRangeItems = [["project", t("按项目")], ["status", t("按状态")], ["flat", t("列表")]];
    const nowSeg = renderSegControl(nowHead, "ad-range", "ad-nowgroup__btn",
      nowRangeItems,
      this.nowGroupBy(),
      (id) => {
        if (this.nowGroupBy() === id) return;
        (p.settings.ui ||= {}).nowGroupBy = id;
        p.saveSettings();
        p.menubar?.update?.(true);
        this.render();
      },
    );
    const nowList = nowSec.createDiv({ cls: "ad-nowlist" });
    this.nowReorder(nowList);
    const ambientSlot = nowSec.createDiv({ cls: "ad-slot ad-slot--ambient" });
    const stagedSlot = nowSec.createDiv({ cls: "ad-slot ad-slot--staged" });

    const agentSec = body.createDiv({ cls: "ad-sec ad-sec--agents" });
    this.secHead(agentSec, "Agents", "", () => new AgentCardsModal(this).open());
    const agentGrid = agentSec.createDiv({ cls: "ad-agentgrid ad-agentgrid--grid" });
    this.agentReorder(agentGrid);
    const agentCollapseSlot = agentSec.createDiv({ cls: "ad-slot ad-slot--agent-more" });
    const agentEmptySlot = agentSec.createDiv({ cls: "ad-slot ad-slot--empty" });

    const usageSec = body.createDiv({ cls: "ad-sec ad-sec--usage" });
    this.secHead(usageSec, t("最近 14 天"));
    const usageSlot = usageSec.createDiv({ cls: "ad-slot ad-slot--usage" });

    const recSec = body.createDiv({ cls: "ad-sec ad-sec--recent" });
    const recHead = this.secHead(recSec, t("最近的会话"), " ");
    const recRangeItems = RECENT_DAY_OPTIONS.map((d) => [d, t("{days} 天", { days: d })]);
    const recSeg = renderSegControl(recHead, "ad-range", "ad-range__btn",
      recRangeItems,
      this.recentDays(),
      (d) => {
        if (this.recentDays() === d) return;
        this._bottomSlack = 0;
        (p.settings.ui ||= {}).recentDays = d;
        p.saveSettings();
        this.render();
      },
    );
    const recToolbarSlot = recSec.createDiv({ cls: "ad-slot ad-slot--toolbar" });
    recSec._head = recHead;
    recSec._list = recSec.createDiv({ cls: "ad-sessionlist" });

    shell.dashSlots = {
      hero,
      quickCapTag,
      nowHead,
      nowRangeItems,
      nowSeg,
      nowList,
      ambientSlot,
      stagedSlot,
      agentSec,
      agentGrid,
      agentCollapseSlot,
      agentEmptySlot,
      usageSec,
      usageSlot,
      recSec,
      recHead,
      recRangeItems,
      recSeg,
      recToolbarSlot,
    };
    return shell.dashSlots;
  }

  _syncHostBar(shell, allLive = [], recent = []) {
    const p = this.plugin;
    const hostChoices = collectHostChoices(p.settings, [...allLive, ...recent]);
    if (this.hostFilter !== "all" && this.hostFilter !== "local" && !hostChoices.includes(this.hostFilter)) {
      this.hostFilter = "all";
    }
    const hostStatusMap = p.usage?.remoteHostStatus;
    const hostBarSig = hostChoices.length
      ? `${this.hostFilter}|${hostChoices.map((id) => `${id}:${remoteHostLabel(id, p.settings)}:${hostStatusMap?.get?.(id)?.status || ""}`).join(",")}`
      : "";
    if (shell.hostBarSlot._adSig === hostBarSig) return;
    shell.hostBarSlot._adSig = hostBarSig;
    shell.hostBarSlot.empty();
    if (!hostChoices.length) return;
    const bar = shell.hostBarSlot.createDiv({ cls: "ad-toolbar" });
    const sel = bar.createEl("select", {
      cls: "ad-select ad-select--xs" + (this.hostFilter !== "all" ? " is-active" : ""),
      attr: { "aria-label": t("按主机筛选") },
    });
    sel.createEl("option", { value: "all", text: t("全部主机") });
    sel.createEl("option", { value: "local", text: t("本机") });
    for (const id of hostChoices) {
      const st = hostStatusMap?.get?.(id);
      const label = remoteHostLabel(id, p.settings);
      const suffix = st?.status === "offline" ? ` (${t("离线")})` : "";
      const opt = sel.createEl("option", { value: id, text: `${label}${suffix}` });
      if (this.hostFilter === id) opt.selected = true;
    }
    sel.value = this.hostFilter;
    sel.onchange = () => {
      this._bottomSlack = 0;
      this.hostFilter = sel.value || "all";
      this.render();
    };
  }

  render() {
    if (this.containerEl.isShown && !this.containerEl.isShown()) { this._pendingRender = true; return; }
    // 正在拖「现在」里的卡片排序或编辑器条目：等松手再画
    if (this._dragSid || this._dragAgent) { this._pendingRender = true; return; }
    if (typeof document !== "undefined" && document?.body?.classList?.contains?.("ad-dragging-item")) { this._pendingRender = true; return; }
    this._pendingRender = false;
    this._renderEpoch += 1;

    const root = this.contentEl;
    if (root.children?.length && typeof root.scrollTop === "number" && this._shell?.mode === "dash") {
      this._scroll = root.scrollTop;
    }
    const projScroll = this._shell?.projectsSlots?.scrollEl;
    if (this._shell?.mode === "projects" && projScroll && typeof projScroll.scrollTop === "number") {
      this._projectsScroll = projScroll.scrollTop;
    }

    const { shell, remounted } = this._ensureShell(root);
    const dash = shell.dash;
    if (!this._composing && shell.input.value !== this.search) shell.input.value = this.search;

    this._syncUpdateBanner(shell);

    const p = this.plugin;
    const now = Date.now();
    const mode = this.search.trim() ? "search" : (this.sidebarMode() === "projects" ? "projects" : "dash");
    const days = mode === "projects" ? this.projectsDays() : this.recentDays();
    const allLive = p.liveSessions({ hours: 6 });
    const recent = p.recentSessions({ days, limit: 1000 });
    this._liveFrame = allLive;
    this._syncHostBar(shell, allLive, recent);
    try {
      patchClass(root, "is-projects-mode", mode === "projects");
      patchSegActive(shell.modeBar, shell.modeItems, this.sidebarMode());
      const modeChanged = shell.mode !== mode;
      if (modeChanged) {
        shell.bodySlot.empty();
        shell.dashSlots = null;
        shell.projectsSlots = null;
        shell.searchSec = null;
        this._resultSec = null;
        shell.mode = mode;
      }

      if (mode === "search") {
        this._bottomSlack = 0;
        this._scroll = 0;
        patchStyleVar(dash, "--ad-slack", "0px");
        if (!shell.searchSec) {
          const sec = shell.bodySlot.createDiv({ cls: "ad-sec ad-sec--search" });
          sec._head = this.secHead(sec, t("搜索结果"));
          sec._list = sec.createDiv({ cls: "ad-sessionlist" });
          shell.searchSec = sec;
        }
        this._resultSec = shell.searchSec;
        this.renderSearch(shell.searchSec);
        root.scrollTop = 0;
        return;
      }

      if (mode === "projects") {
        this._bottomSlack = 0;
        patchStyleVar(dash, "--ad-slack", "0px");
        const slots = this._ensureProjectsSlots(shell);
        patchSegActive(slots.rangeSeg, slots.rangeItems, days);
        renderSidebarProjects(this, slots, allLive, recent, days, now);
        if (remounted || modeChanged) {
          root.scrollTop = 0;
          if (slots.scrollEl) slots.scrollEl.scrollTop = this._projectsScroll;
        }
        return;
      }

      patchStyleVar(dash, "--ad-slack", this._bottomSlack > 0 ? `${this._bottomSlack}px` : "0px");
      const slots = this._ensureDashSlots(shell);
      const effCtx = resolveKernelContext(p);
      const effCfg = withEffectiveDayCutoff(effCtx.host?.app, effCtx.host?.settings, effCtx.tracking?._standaloneDayCutoff);
      const todayKey = dayKeyToday(effCfg);
      const today = p.store.get(todayKey);
      const live = this.hostFilter === "all" ? allLive : allLive.filter((x) => matchesHostFilter(x, this.hostFilter));
      const running = live.filter((x) => ["run", "starting", "running"].includes(x.state) || (x.agent && x.state === "busy"));
      const waiting = live.filter((x) => isWaitingSession(x, now));

      const isCompletelyEmpty = !today?.wall && !recent.length && !allLive.length;
      const detectedAny = isCompletelyEmpty
        ? Object.values(effCtx.tracking.detectedHarnesses?.()?.detected || {}).some(Boolean)
        : false;
      const vsWeek = this.vsWeek(today);
      const heroSig = isCompletelyEmpty
        ? `onboard|${todayKey}|${detectedAny ? 1 : 0}`
        : (today
          ? `${todayKey}|${today.wall}|${today.out}|${today.calls}|${today.sessions}|${today.prompts}|${vsWeek}|${Math.floor(now / 60000)}|${Object.entries(today.proj || {}).map(([k, v]) => `${k}:${v.min}`).join(",")}|${Object.entries(today.by || {}).map(([k, v]) => `${k}:${v.wall}:${v.segs?.length || 0}`).join(",")}`
          : `empty|${todayKey}`);
      if (slots.hero._adSig !== heroSig) {
        slots.hero._adSig = heroSig;
        slots.hero.empty();
        if (isCompletelyEmpty) {
          renderSidebarOnboardingCard(slots.hero, p);
        } else {
          const nums = slots.hero.createDiv({ cls: "ad-hero__nums" });
          this.num(nums, fmtMin(today ? today.wall : 0), t("协作时长"), vsWeek);
          this.num(nums, fmtTok(today ? today.out : 0), t("产出 token"), today && today.calls ? t("{n} 次调用", { n: today.calls }) : "");
          this.num(nums, String(today ? today.sessions || 0 : 0), t("会话数"), today && today.prompts ? t("{n} 次提问", { n: today.prompts }) : "");
          if (today && today.wall) {
            this.dayTimeline(slots.hero, today);
            this.topProjects(slots.hero, today);
          } else {
            slots.hero.createDiv({ cls: "ad-hero__hint", text: t("今天还没有会话") });
          }
        }
      }

      const nowGroupBy = this.nowGroupBy();
      const nowActive = live.filter((x) => isActiveNowSession(x, now));
      p.sessionTitles?.maybeQueue?.(nowActive.filter((s) => !s.clientTitle && !s.title));
      const { focus: focusActiveList, ambient: ambientActiveList } = splitFocusAndAmbient(nowActive, p.settings, p.jobs);
      const wipLimit = resolveWipLimit(p.settings);
      const focusCount = countFocusActive(nowActive, p.settings, { jobs: p.jobs });
      if (!p._stagedQueue && p.refreshStagedQueue) p.refreshStagedQueue().catch(() => {});
      const stagedItems = p.getStagedQueueItems?.() || [];
      if (slots.quickCapTag) slots.quickCapTag.hidden = stagedItems.length === 0;
      const showWipRatio = wipLimit > 0 && (focusCount >= wipLimit || stagedItems.length > 0 || ambientActiveList.length > 0);
      const nowSub = showWipRatio
        ? (ambientActiveList.length
          ? t("主线 {focus}/{limit} · {wait} 等你 · 辅助 {ambient}", { focus: focusCount, limit: wipLimit, wait: waiting.length, ambient: ambientActiveList.length })
          : t("主线 {focus}/{limit} · {wait} 等你", { focus: focusCount, limit: wipLimit, wait: waiting.length }))
        : t("{run} 个在跑 · {wait} 个等你", { run: running.length, wait: waiting.length });
      patchText(slots.nowHead._sub, nowSub);
      const simpleNow = focusActiveList.length <= 2 && ambientActiveList.length === 0;
      slots.nowSeg.hidden = simpleNow;
      patchSegActive(slots.nowSeg, slots.nowRangeItems, nowGroupBy);

      const effectiveNowGroupBy = simpleNow ? "flat" : nowGroupBy;
      if (effectiveNowGroupBy === "project") {
        this.renderNowProjects(slots.nowList, focusActiveList, !ambientActiveList.length);
      } else if (effectiveNowGroupBy === "status") {
        this.renderNowStatus(slots.nowList, focusActiveList, now, !ambientActiveList.length);
      } else {
        const nowItems = this.nowOrdered(focusActiveList).slice(0, 6);
        reconcileKeyed(slots.nowList, nowItems, {
          keyOf: (s) => `flat:${s.sid}`,
          create: (s) => this.sessionCard(slots.nowList, s, true),
          update: (card, s) => this._updateSessionCard(card, s, true, 0),
        });
        this._syncEmpty(slots.nowList, !nowItems.length && !ambientActiveList.length, t("现在没有在跑的会话"));
      }

      const ambientSig = `${this.ambientExpanded ? 1 : 0}|${ambientActiveList.map((s) => `${s.sid}:${s.state}:${s.lastAt}:${s.step || ""}:${resolveSessionDisplayTitle(s, { usage: p?.usage, cachedTitle: p?.sessionTitles?.cachedTitle?.(s?.sid) || "", autoTitles: p?.settings?.menuBarAutoTitles })}`).join("|")}`;
      if (slots.ambientSlot._adSig !== ambientSig) {
        slots.ambientSlot._adSig = ambientSig;
        slots.ambientSlot.empty();
        renderAmbientSection(slots.ambientSlot, ambientActiveList, {
          expanded: this.ambientExpanded,
          onToggle: () => { this.ambientExpanded = !this.ambientExpanded; this.render(); },
          renderCard: (el, s, c) => this.sessionCard(el, s, c),
        });
      }

      const stagedSig = `${this.stagedExpanded ? 1 : 0}|${focusCount}|${wipLimit}|${stagedItems.map((x) => `${x.id}:${x.status}:${x.text || ""}:${x.agent || ""}`).join("|")}`;
      if (slots.stagedSlot._adSig !== stagedSig) {
        slots.stagedSlot._adSig = stagedSig;
        slots.stagedSlot.empty();
        renderStagedStrip(slots.stagedSlot, p, {
          items: stagedItems,
          expanded: this.stagedExpanded,
          onToggleExpand: () => { this.stagedExpanded = !this.stagedExpanded; this.render(); },
          focusActive: focusCount,
          wipLimit,
        });
      }

      const recentAgents = new Set(recent.map((x) => x.agent).filter(Boolean));
      this._renderAgentGrid(slots.agentGrid, slots.agentEmptySlot, today, {
        recentAgents,
        collapseIdle: true,
        collapseSlot: slots.agentCollapseSlot,
      });

      const showUsage = p.settings.ui.showUsageBars !== false && today?.wall > 0;
      slots.usageSec.style.display = showUsage ? "" : "none";
      if (showUsage) {
        const legendIds = usageLegendAgentIds(p);
        let usageSig = `${todayKey}|${legendIds.join(",")}`;
        for (let i = 0; i < 14; i++) {
          const d = p.store.get(dayKey(now - i * 864e5, effCfg));
          usageSig += `|${d ? `${d.wall}:${d.out}:${Object.keys(d.by || {}).length}` : ""}`;
        }
        if (slots.usageSlot._adSig !== usageSig) {
          slots.usageSlot._adSig = usageSig;
          slots.usageSlot.empty();
          this.usageBars(slots.usageSlot, legendIds);
        }
      }

      const recentGroupBy = this.recentGroupBy();
      const isEnabled = (id) => (typeof p.agentEnabled === "function" ? p.agentEnabled(id) : true);
      if (AGENTS[this.filter] && !isEnabled(this.filter) && !recentAgents.has(this.filter)) {
        this.filter = "all";
      }
      const filteredRecent = this._filterRecentMemo(recent, this.filter, this._renderEpoch, this.hostFilter);
      patchText(slots.recHead._sub, t("{n} 个 · 最近 {days} 天", { n: filteredRecent.length, days }));
      patchSegActive(slots.recSeg, slots.recRangeItems, days);

      const agentCounts = new Map();
      for (const x of recent) if (x?.agent) agentCounts.set(x.agent, (agentCounts.get(x.agent) || 0) + 1);
      const toolbarSig = `${recentGroupBy}|${this.filter}|${AGENT_ORDER.map((id) => `${id}:${isEnabled(id) ? 1 : 0}:${agentCounts.get(id) || 0}`).join(",")}`;
      if (slots.recToolbarSlot._adSig !== toolbarSig) {
        slots.recToolbarSlot._adSig = toolbarSig;
        slots.recToolbarSlot.empty();
        renderRecentToolbar(slots.recToolbarSlot, {
          recent,
          recentAgents,
          filter: this.filter,
          recentGroupBy,
          isEnabled,
          onGroupChange: (id) => {
            if (this.recentGroupBy() === id) return;
            this._bottomSlack = 0;
            (p.settings.ui ||= {}).recentGroupBy = id;
            p.saveSettings();
            this.render();
          },
          onFilterChange: (id) => {
            this._bottomSlack = 0;
            this.filter = id;
            this.render();
          },
        });
      }
      slots.recSec._rows = filteredRecent;
      this.renderSessions(slots.recSec);

      if (remounted || modeChanged) root.scrollTop = this._scroll;
      this.reconcileBottomSlack(dash);
      this.playFly(dash);
    } finally {
      this._liveFrame = null;
    }
  }

  _syncEmpty(parent, show, title, sub) {
    if (!show) {
      if (parent._adEmptyEl) {
        parent._adEmptyEl.remove?.();
        parent._adEmptyEl = null;
      }
      return;
    }
    if (!parent._adEmptyEl || (parent.contains ? !parent.contains(parent._adEmptyEl) : Array.isArray(parent.children) && !parent.children.includes(parent._adEmptyEl))) {
      parent._adEmptyEl = parent.createDiv({ cls: "ad-empty" });
      parent._adEmptyEl._title = parent._adEmptyEl.createDiv({ cls: "ad-empty__title", text: title });
      if (sub) parent._adEmptyEl._sub = parent._adEmptyEl.createDiv({ cls: "ad-empty__sub", text: sub });
    } else {
      patchText(parent._adEmptyEl._title, title);
      if (sub && parent._adEmptyEl._sub) patchText(parent._adEmptyEl._sub, sub);
    }
  }

  agentSection(parent, today) {
    const sec = parent.createDiv({ cls: "ad-sec" });
    this.secHead(sec, "Agents", "", () => new AgentCardsModal(this).open());
    const grid = sec.createDiv({ cls: "ad-agentgrid ad-agentgrid--grid" });
    const emptySlot = sec.createDiv({ cls: "ad-slot ad-slot--empty" });
    this._renderAgentGrid(grid, emptySlot, today);
    this.agentReorder(grid);
    return grid;
  }

  _renderAgentGrid(grid, emptySlot, today, { recentAgents = null, collapseIdle = false, collapseSlot = null } = {}) {
    const p = this.plugin;
    const live24 = resolveKernelContext(p).tracking.liveSessions?.({ hours: 24 }) || [];
    const hadLiveFrame = Boolean(this._liveFrame);
    if (!hadLiveFrame) this._liveFrame = live24.filter((s) => (s.lastAt || s.at || 0) >= Date.now() - 6 * 3600e3);
    let ids;
    try {
      ids = this.visibleAgentIds();
    } finally {
      if (!hadLiveFrame) this._liveFrame = null;
    }
    const pinnedSet = new Set(this.agentLayout().pinned);
    const liveByAgent = new Map();
    for (const item of live24) {
      if (!item?.agent) continue;
      let arr = liveByAgent.get(item.agent);
      if (!arr) liveByAgent.set(item.agent, arr = []);
      arr.push(item);
    }
    const handoffAgents = new Set(Object.values(p.jobs || {}).filter((j) => j.handoff && j.state === "starting" && !j.sessionId).map((j) => j.agent));
    const shouldCollapse = collapseIdle && ids.length > 5;
    let shownIds = ids;
    let hiddenCount = 0;
    if (shouldCollapse) {
      const activeIds = ids.filter((id) => pinnedSet.has(id) || p.isPrimary?.(id) || (liveByAgent.get(id)?.length > 0) || (today?.by?.[id]?.wall > 0) || recentAgents?.has(id) || handoffAgents.has(id));
      const baseShown = activeIds.length ? activeIds : ids.slice(0, 3);
      hiddenCount = Math.max(0, ids.length - baseShown.length);
      if (!this.showAllAgents && hiddenCount > 0) shownIds = baseShown;
    }
    const mode = shownIds.length <= 3 ? "list" : "grid";
    patchClass(grid, "ad-agentgrid--list", mode === "list");
    patchClass(grid, "ad-agentgrid--grid", mode !== "list");
    grid.dataset.layout = mode;
    const cardCtx = { liveByAgent, pinnedSet };
    reconcileKeyed(grid, shownIds, {
      keyOf: (id) => id,
      create: (id) => this.agentCard(grid, id, today, mode, cardCtx),
      update: (card, id) => this._updateAgentCard(card, id, today, mode, cardCtx),
    });
    if (collapseSlot) {
      renderCollapsedAgentsRow(collapseSlot, {
        hiddenCount: shouldCollapse ? hiddenCount : 0,
        expanded: Boolean(this.showAllAgents),
        onToggle: () => { this.showAllAgents = !this.showAllAgents; this.render(); },
      });
    }
    if (emptySlot) {
      emptySlot.empty();
      if (!ids.length) this.empty(emptySlot, t("还没有检测到本机客户端。网页版聊天暂不支持自动读取，请先安装桌面端或 CLI（如 Claude Code / DeepSeek Harness），或在「管理」中添加。"));
    }
    return grid;
  }

  runningAgents() {
    const live = this._liveFrame || resolveKernelContext(this.plugin).tracking.liveSessions({ hours: 6 });
    return new Set(live.filter((session) => ["run", "starting", "running", "busy"].includes(session.state)).map((session) => session.agent));
  }

  agentPriority(id) {
    return this.agentLayout().pinned.includes(id) ? 0 : this.runningAgents().has(id) ? 1 : 2;
  }

  agentLayout() {
    const saved = resolveKernelContext(this.plugin).host.settings.ui.agentCards || {};
    const valid = (ids) => [...new Set((Array.isArray(ids) ? ids : []).filter((id) => AGENT_ORDER.includes(id)))];
    return { order: valid([...(Array.isArray(saved.order) ? saved.order : []), ...AGENT_ORDER]), hidden: valid(saved.hidden), pinned: valid(saved.pinned) };
  }

  visibleAgentIds() {
    const { order, hidden, pinned } = this.agentLayout();
    const visible = order.filter((id) => !hidden.includes(id) && resolveKernelContext(this.plugin).tracking.agentEnabled(id));
    const running = this.runningAgents();
    const priority = (id) => (pinned.includes(id) ? 0 : running.has(id) ? 1 : 2);
    return visible.sort((a, b) => priority(a) - priority(b));
  }

  async updateAgentCards(change) {
    const layout = this.agentLayout();
    change(layout);
    resolveKernelContext(this.plugin).host.settings.ui.agentCards = layout;
    await resolveKernelContext(this.plugin).host.saveSettings();
    for (const view of resolveKernelContext(this.plugin).ui.views) view.render();
  }

  moveAgentCard(id, target, after = false) {
    const visible = this.visibleAgentIds();
    if (id === target || !visible.includes(id) || !visible.includes(target) || this.agentPriority(id) !== this.agentPriority(target)) return;
    return this.updateAgentCards((layout) => {
      layout.order = layout.order.filter((x) => x !== id);
      layout.order.splice(layout.order.indexOf(target) + (after ? 1 : 0), 0, id);
    });
  }

  agentReorder(grid) {
    if (grid._adReorderBound) return;
    grid._adReorderBound = true;
    grid.addEventListener("dragover", (e) => {
      if (!this._dragAgent) return;
      const target = e.target.closest(".ad-agentcard");
      if (!target || !grid.contains(target)) return;
      if (this.agentPriority(this._dragAgent) !== this.agentPriority(target.dataset.agent)) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
    });
    grid.addEventListener("drop", (e) => {
      const id = this._dragAgent;
      if (!id) return;
      e.preventDefault();
      e.stopPropagation();
      const target = e.target.closest(".ad-agentcard");
      if (!target || !grid.contains(target)) return;
      const rect = target.getBoundingClientRect();
      this._dragAgent = null;
      this.moveAgentCard(id, target.dataset.agent, grid.dataset.layout === "list" ? e.clientY > rect.top + rect.height / 2 : e.clientX > rect.left + rect.width / 2);
      this.render();
    });
  }

  // 「现在」：去掉移除过的，按拖出来的顺序排；没排过的（新来的）放最上面
  nowOrdered(items) {
    return orderNowSessions(items, resolveKernelContext(this.plugin).host.settings);
  }

  nowReorder(list) {
    if (list._adReorderBound) return;
    list._adReorderBound = true;
    list.addEventListener("dragover", (e) => {
      if (this.nowGroupBy() !== "flat") return;
      const dragged = this._dragSid && list.querySelector(`.ad-sess[data-sid="${CSS.escape(this._dragSid)}"]`);
      if (!dragged) return;
      e.preventDefault();
      e.dataTransfer.dropEffect = "move";
      const after = [...list.querySelectorAll(".ad-sess:not(.is-dragging)")].find((el) => {
        const r = el.getBoundingClientRect();
        return e.clientY < r.top + r.height / 2;
      });
      if (after) { if (dragged.nextSibling !== after) list.insertBefore(dragged, after); }
      else if (list.lastChild !== dragged) list.appendChild(dragged);
    });
    list.addEventListener("drop", (e) => {
      if (this.nowGroupBy() !== "flat" || !this._dragSid) return;
      e.preventDefault();
      this._nowDropped = true;
      const sids = [...list.querySelectorAll(".ad-sess")].map((el) => el.dataset.sid);
      const rest = (resolveKernelContext(this.plugin).host.settings.nowOrder || []).filter((x) => !sids.includes(x));
      resolveKernelContext(this.plugin).host.settings.nowOrder = [...sids, ...rest].slice(0, 60);
      resolveKernelContext(this.plugin).host.saveSettings();
    });
  }

  removeFromNow(sid) {
    const host = resolveKernelContext(this.plugin).host;
    if (dismissSidebarSession(host.settings, sid)) host.saveSettings();
    this.render();
  }

  renderNowProjects(nowList, liveRows, allowEmpty = true) {
    const p = this.plugin;
    const hidden = p.settings?.nowHidden || {};
    const visibleRows = this.nowOrdered(liveRows);
    const groups = buildProjectGroups(visibleRows, {
      settings: p.settings,
      clientProjects: p.usage?.clientProjectFolders?.(),
      jobs: p.jobs || {},
      agentEnabled: (id) => p.agentEnabled(id),
    }).map((g) => ({
      ...g,
      sessions: g.sessions.filter((s) => !hidden[s.sid]),
    })).filter((g) => g.sessions.length > 0);
    reconcileKeyed(nowList, groups, {
      keyOf: (g) => `proj:${g.id}`,
      create: (g) => {
        const collapsed = this.collapsedNowProjects.has(g.id);
        const card = nowList.createDiv({ cls: `ad-projgroup ${collapsed ? "is-collapsed" : "is-open"}${g.counts.attention ? " has-attention" : ""}` });
        fillNowProjectGroup(this, card, g, collapsed);
        return card;
      },
      update: (card, g) => fillNowProjectGroup(this, card, g, this.collapsedNowProjects.has(g.id)),
    });
    this._syncEmpty(nowList, !groups.length && allowEmpty, t("现在没有在跑的会话"));
    return groups.length ? nowList : null;
  }

  renderNowStatus(nowList, liveRows, now = Date.now(), allowEmpty = true) {
    const p = this.plugin;
    const hidden = p.settings?.nowHidden || {};
    const groups = buildNowStatusGroups(this.nowOrdered(liveRows), {
      jobs: p.jobs || {},
      agentEnabled: (id) => p.agentEnabled(id),
      now,
    }).map((g) => ({
      ...g,
      sessions: g.sessions.filter((s) => !hidden[s.sid]),
    })).filter((g) => g.sessions.length > 0);
    reconcileKeyed(nowList, groups, {
      keyOf: (g) => `status:${g.id}`,
      create: (g) => {
        const collapsed = this.collapsedNowStatus.has(g.id);
        const card = nowList.createDiv({ cls: `ad-projgroup ${collapsed ? "is-collapsed" : "is-open"}${g.attention ? " has-attention" : ""}` });
        fillNowStatusGroup(this, card, g, collapsed);
        return card;
      },
      update: (card, g) => fillNowStatusGroup(this, card, g, this.collapsedNowStatus.has(g.id)),
    });
    this._syncEmpty(nowList, !groups.length && allowEmpty, t("现在没有在跑的会话"));
    return groups.length ? nowList : null;
  }

  renderSessions(sec) {
    const list = sec._list || sec.querySelector(".ad-sessionlist");
    if (!list) return;
    const p = this.plugin;
    const days = this.recentDays();
    const rows = sec._rows || filterRecentRows(p.recentSessions({ days, limit: 1000 }), this.filter, Date.now(), this.hostFilter);
    sec._rows = rows;
    if (!rows.length) {
      reconcileKeyed(list, [], { keyOf: () => "" });
      this._syncEmpty(list, true, t("没有符合条件的会话"));
      return;
    }
    this._syncEmpty(list, false, "");
    const tree = treePlan(rows);
    const ordered = (items) => treeOrder(items, tree);
    const depthOf = (s) => tree.depth.get(s.sid) || 0;

    if (this.recentGroupBy() === "project" && !AGENTS[this.filter]) {
      const plan = planRecentProjectDisplay(rows, {
        settings: p.settings,
        clientProjects: p.usage?.clientProjectFolders?.(),
        expanded: this.expandedProjects,
        maxCards: MAX_RECENT_CARDS,
        jobs: p.jobs || {},
        agentEnabled: (id) => p.agentEnabled(id),
      });
      reconcileKeyed(list, plan.groups, {
        keyOf: (g) => (g.items.length === 1 ? `single:${g.visibleItems[0].sid}` : `stack:project:${g.id}`),
        create: (g) => {
          if (g.items.length === 1) return this.sessionCard(list, g.visibleItems[0], false, depthOf(g.visibleItems[0]));
          const stack = list.createDiv({ cls: `ad-stack ad-stack--project ${g.stacked ? "is-collapsed" : "is-expanded"}` });
          fillStackGroup(this, stack, sec, g, "project", ordered, depthOf, MAX_RECENT_CARDS);
          return stack;
        },
        update: (node, g) => {
          if (g.items.length === 1) this._updateSessionCard(node, g.visibleItems[0], false, depthOf(g.visibleItems[0]));
          else fillStackGroup(this, node, sec, g, "project", ordered, depthOf, MAX_RECENT_CARDS);
        },
      });
      return;
    }

    const plan = planRecentDisplay(rows, { filter: this.filter, expanded: this.expandedAgents, maxCards: MAX_RECENT_CARDS });
    if (plan.mode === "flat") {
      const items = ordered(plan.cards).map((s) => ({ kind: "card", s }));
      if (plan.hiddenCount > 0) items.push({ kind: "more", renderedCount: plan.renderedCount, total: plan.total });
      reconcileKeyed(list, items, {
        keyOf: (it) => (it.kind === "card" ? `flat:${it.s.sid}` : "__more__"),
        create: (it) => (it.kind === "card"
          ? this.sessionCard(list, it.s, false, depthOf(it.s))
          : list.createDiv({ cls: "ad-recent-more", text: t("已显示最新 {shown} / 共 {total} 张卡片，更多请用顶部搜索", { shown: it.renderedCount, total: it.total }) })),
        update: (node, it) => {
          if (it.kind === "card") this._updateSessionCard(node, it.s, false, depthOf(it.s));
          else patchText(node, t("已显示最新 {shown} / 共 {total} 张卡片，更多请用顶部搜索", { shown: it.renderedCount, total: it.total }));
        },
      });
      return;
    }

    reconcileKeyed(list, plan.groups, {
      keyOf: (g) => (g.items.length === 1 ? `single:${g.visibleItems[0].sid}` : `stack:agent:${g.agent}`),
      create: (g) => {
        if (g.items.length === 1) return this.sessionCard(list, g.visibleItems[0], false, depthOf(g.visibleItems[0]));
        const stack = list.createDiv({ cls: `ad-stack ${g.stacked ? "is-collapsed" : "is-expanded"}` });
        fillStackGroup(this, stack, sec, g, "agent", ordered, depthOf, MAX_RECENT_CARDS);
        return stack;
      },
      update: (node, g) => {
        if (g.items.length === 1) this._updateSessionCard(node, g.visibleItems[0], false, depthOf(g.visibleItems[0]));
        else fillStackGroup(this, node, sec, g, "agent", ordered, depthOf, MAX_RECENT_CARDS);
      },
    });
  }

  // 收起或展开同 Agent/同项目堆叠时锚定该组顶部在视口中的位置，避免高处横条因高度骤减被 scrollTop 夹紧而突然下跳；
  // 留出的底部余量只维持当前位置，并在向上滚动或内容重新撑高时自动收回。
  toggleStackGroup(sec, stack, key, expand, kind = "agent") {
    const root = this.contentEl;
    const dash = root?.querySelector?.(".ad-dash");
    const rootRect = root?.getBoundingClientRect?.();
    const stackRect = stack?.getBoundingClientRect?.();
    const prevRelTop = rootRect && stackRect ? stackRect.top - rootRect.top : null;
    const set = kind === "project" ? this.expandedProjects : this.expandedAgents;
    if (expand) set.add(key);
    else set.delete(key);
    this.renderSessions(sec);
    if (!dash || prevRelTop === null || !root.clientHeight) return;
    const attr = kind === "project" ? "project" : "agent";
    const nextStack = [...(sec._list?.children || [])].find((el) => el.dataset?.[attr] === key);
    const nextRootRect = root.getBoundingClientRect?.();
    const nextStackRect = nextStack?.getBoundingClientRect?.();
    if (!nextRootRect || !nextStackRect) return;
    const nextContentTop = nextStackRect.top - nextRootRect.top + root.scrollTop;
    const targetScrollTop = Math.max(0, Math.round(nextContentTop - prevRelTop));
    this._reconcilingScroll = true;
    try {
      this.syncBottomSlack(dash, targetScrollTop);
      root.scrollTop = targetScrollTop;
      this._scroll = root.scrollTop;
    } finally {
      this._reconcilingScroll = false;
    }
  }

  toggleAgentGroup(sec, stack, agent, expand) {
    return this.toggleStackGroup(sec, stack, agent, expand, "agent");
  }

  syncBottomSlack(dash, targetScrollTop, maxCap = Infinity) {
    const root = this.contentEl;
    if (!root || !dash || !root.clientHeight) return 0;
    dash.style.setProperty("--ad-slack", "0px");
    const naturalHeight = root.scrollHeight;
    const naturalMax = Math.max(0, naturalHeight - root.clientHeight);
    const slack = targetScrollTop > naturalMax
      ? Math.min(maxCap, Math.ceil(targetScrollTop + root.clientHeight - naturalHeight))
      : 0;
    this._bottomSlack = slack;
    dash.style.setProperty("--ad-slack", `${slack}px`);
    return slack;
  }

  reconcileBottomSlack(dash = this.contentEl?.querySelector?.(".ad-dash")) {
    if (!this._bottomSlack || this._reconcilingScroll || !dash) return;
    const root = this.contentEl;
    if (!root || !root.clientHeight) return;
    this._reconcilingScroll = true;
    try {
      const savedScrollTop = root.scrollTop;
      this.syncBottomSlack(dash, savedScrollTop, this._bottomSlack);
      if (root.scrollTop !== savedScrollTop) root.scrollTop = savedScrollTop;
    } finally {
      this._reconcilingScroll = false;
    }
  }

  // 搜索：空格分开的几个词都要命中（不分大小写），查标题、首条消息、项目路径、当前步骤、最近回复、模型、Agent 名和会话号
  renderSearch(sec) {
    const list = sec._list;
    const words = this.search.toLowerCase().split(/\s+/).filter(Boolean);
    const rows = resolveKernelContext(this.plugin).tracking.recentSessions({ days: 3650, limit: 5000 }).filter((x) => {
      if (!matchesHostFilter(x, this.hostFilter)) return false;
      const hostText = x.remoteHost ? remoteHostLabel(x.remoteHost, this.plugin.settings) : "";
      const hay = [x.title, x.text, x.cwd, x.step, x.lastText, x.model, x.parentTitle, x.remoteHost, hostText, AGENTS[x.agent]?.name, x.agent, x.sid].filter(Boolean).join(" ").toLowerCase();
      return words.every((w) => hay.includes(w));
    });
    const sub = sec._head?.querySelector?.(".ad-sechead__sub") || sec._head?._sub;
    if (sub) patchText(sub, rows.length > 100 ? t("{n} 个 · 显示最近 100 个", { n: rows.length }) : t("{n} 个", { n: rows.length }));
    const visible = rows.slice(0, 100);
    reconcileKeyed(list, visible, {
      keyOf: (s) => `${s.agent}:${s.sid}`,
      create: (s) => this.sessionCard(list, s, false),
      update: (card, s) => this._updateSessionCard(card, s, false, 0),
    });
    this._syncEmpty(list, !visible.length, t("没有找到会话"));
  }

  secHead(parent, title, sub, action) {
    const h = parent.createDiv({ cls: "ad-sechead" });
    const titleEl = h.createDiv({ cls: "ad-sechead__title" });
    titleEl.createSpan({ text: title });
    if (sub !== undefined && sub !== "") h._sub = titleEl.createSpan({ cls: "ad-sechead__sub", text: sub });
    if (action) {
      const b = h.createEl("button", { cls: "ad-linkbtn", text: t("管理") });
      b.onclick = action;
    }
    return h;
  }

  num(parent, value, label, sub) {
    const box = parent.createDiv({ cls: "ad-num" });
    box.createDiv({ cls: "ad-num__v", text: value });
    box.createDiv({ cls: "ad-num__l", text: label });
    if (sub) box.createDiv({ cls: "ad-num__sub", text: sub });
  }

  // 今天的协作时长比前 7 天里有用量的日子平均多还是少（有 3 天以上才算）
  vsWeek(today) {
    if (!today || !today.wall) return "";
    const p = this.plugin;
    const ctx = resolveKernelContext(p);
    const effCfg = withEffectiveDayCutoff(ctx.host?.app, ctx.host?.settings, ctx.tracking?._standaloneDayCutoff);
    const prev = [];
    for (let i = 1; i <= 7; i++) { const d = p.store.get(dayKey(Date.now() - i * 864e5, effCfg)); if (d && d.wall) prev.push(d.wall); }
    if (prev.length < 3) return "";
    const pct = Math.round((today.wall / (prev.reduce((a, b) => a + b, 0) / prev.length) - 1) * 100);
    return t("较 7 日均 {pct}", { pct: `${pct >= 0 ? "+" : ""}${pct}%` });
  }

  dayTimeline(parent, today) { renderDayTimeline(this.plugin, parent, today); }
  topProjects(parent, today) { renderTopProjects(parent, today); }
  sparkline(parent, agent) { renderSparkline(this.plugin, parent, agent); }
  usageBars(parent, legendIds) { renderUsageBars(this.plugin, parent, { legendIds }); }

  agentCard(parent, id, today, mode = "grid", ctx = null) { return createAgentCard(this, parent, id, today, mode, ctx); }
  _updateAgentCard(card, id, today, mode = "grid", ctx = null) { return updateAgentCard(this, card, id, today, mode, ctx); }
  sessionCard(parent, s, compact, depth = 0) { return createSessionCard(this, parent, s, compact, depth); }
  _updateSessionCard(card, s, compact, depth = 0) { return updateSessionCard(this, card, s, compact, depth); }

  // 刚委派出去的会话有了会话号：卡片从它的 Agent 卡片飞进「现在」
  playFly(dash) {
    const flying = resolveKernelContext(this.plugin).ui._flying;
    if (flying && Date.now() < flying.until) {
      const t = dash.querySelector(`.ad-nowlist .ad-sess[data-sid="${CSS.escape(flying.sid)}"]`);
      if (t) { t.style.opacity = "0"; flying.target = t; }
    }
    const fly = resolveKernelContext(this.plugin).ui._fly;
    if (!fly) return;
    if (Date.now() - fly.at > 10000) { resolveKernelContext(this.plugin).ui._fly = null; return; }
    const target = dash.querySelector(`.ad-nowlist .ad-sess[data-sid="${CSS.escape(fly.sid)}"]`);
    const from = dash.querySelector(`.ad-agentcard[data-agent="${fly.agent}"]`);
    if (!target || !from) return;
    resolveKernelContext(this.plugin).ui._fly = null;
    if (window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches) { target.addClass("is-landed"); return; }
    requestAnimationFrame(() => {
      const a = from.getBoundingClientRect(), b = target.getBoundingClientRect();
      if (!a.width || !b.width) return;
      const layer = document.body.createDiv({ cls: "ad-view ad-fly-layer" });
      const ghost = target.cloneNode(true);
      ghost.classList.add("ad-fly-ghost");
      Object.assign(ghost.style, { position: "fixed", left: `${b.left}px`, top: `${b.top}px`, width: `${b.width}px`, height: `${b.height}px`, margin: "0", zIndex: "9999", pointerEvents: "none", transformOrigin: "top left" });
      layer.appendChild(ghost);
      target.style.opacity = "0";
      const curFly = resolveKernelContext(this.plugin).ui._flying = { sid: fly.sid, until: Date.now() + 3000, target };
      const sx = a.width / b.width, sy = a.height / b.height;
      const dx = a.left - b.left, dy = a.top - b.top;
      const anim = ghost.animate([
        { transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})`, opacity: 0.35 },
        { transform: `translate(${dx * 0.12}px, ${Math.min(-10, dy * 0.12)}px) scale(1.03)`, opacity: 1, offset: 0.62 },
        { transform: "none", opacity: 1 },
      ], { duration: 760, easing: "cubic-bezier(.22,.9,.24,1)" });
      const done = () => {
        layer.remove();
        const t = curFly.target || target;
        t.style.opacity = "";
        t.addClass("is-landed");
        if (resolveKernelContext(this.plugin).ui._flying === curFly) resolveKernelContext(this.plugin).ui._flying = null;
      };
      anim.onfinish = done;
      anim.oncancel = done;
    });
  }

  _ensureProjectsSlots(shell) {
    if (shell.projectsSlots) return shell.projectsSlots;
    const p = this.plugin;
    const body = shell.bodySlot;
    const sec = body.createDiv({ cls: "ad-sec ad-sec--projects" });
    const sticky = sec.createDiv({ cls: "ad-projects-sticky" });
    const head = this.secHead(sticky, t("项目文件夹"), " ");
    const rangeItems = RECENT_DAY_OPTIONS.map((d) => [d, t("{days} 天", { days: d })]);
    const actions = head.createDiv({ cls: "ad-projects-actions" });
    const rangeSeg = renderSegControl(actions, "ad-range", "ad-range__btn",
      rangeItems,
      this.projectsDays(),
      (d) => {
        if (this.projectsDays() === d) return;
        (p.settings.ui ||= {}).projectsDays = d;
        p.saveSettings();
        this.render();
      },
    );
    const allBoardBtn = actions.createEl("button", {
      cls: "ad-iconbtn ad-iconbtn--xs",
      attr: { type: "button", title: t("打开全部项目指挥台"), "aria-label": t("打开全部项目指挥台") },
    });
    setLucide(allBoardBtn.createSpan({ cls: "ad-iconbtn__icon" }), "kanban");
    allBoardBtn.onclick = () => resolveKernelContext(p).ui?.openProjectTaskBoard?.({ project: ALL_PROJECTS_ID });
    const restoreButton = renderProjectFolderActions(this, actions);
    const rulerWrap = sticky.createDiv({ cls: "ad-proj-ruler-wrap" });
    rulerWrap.hidden = true;
    const scrollEl = sec.createDiv({ cls: "ad-projects-scroll", attr: { "data-ad-scroll": "y" } });
    scrollEl.addEventListener?.("scroll", () => {
      this._projectsScroll = scrollEl.scrollTop;
    }, { passive: true });
    const pinDock = scrollEl.createDiv({ cls: "ad-pin-dock" });
    pinDock.hidden = true;
    const list = scrollEl.createDiv({ cls: "ad-projlist" });
    shell.projectsSlots = { sec, sticky, head, rangeItems, rangeSeg, restoreButton, rulerWrap, scrollEl, pinDock, cardEls: new Map(), list };
    return shell.projectsSlots;
  }

  empty(parent, title, sub) {
    const e = parent.createDiv({ cls: "ad-empty" });
    e.createDiv({ cls: "ad-empty__title", text: title });
    if (sub) e.createDiv({ cls: "ad-empty__sub", text: sub });
  }
}
