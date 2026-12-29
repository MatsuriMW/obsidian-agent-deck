// Sidebar dashboard shell, banner, host-filter bar, and lazy slot builders.

import { dayKeyToday, journalPath } from "../../constants.js";
import { getAvailableUpdate } from "../../core/update-check.js";
import { hostManagesPluginUpdates, isDesktopHost } from "../../host/host-bridge.js";
import { classifyOnboardingTrack } from "../../core/onboarding-model.js";
import { recordOnboardingMilestone } from "./onboarding-card.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { ALL_PROJECTS_ID } from "../../projects/attention-model.js";
import { collectHostChoices, remoteHostLabel } from "../../remote-ssh/host-labels.js";
import { RECENT_DAY_OPTIONS } from "../../projects/session-groups.js";
import { setBroomIcon, setLucide } from "../icons.js";
import { renderHistorySeedBanner, renderSegControl } from "./staged-queue-ui.js";
import { AgentCardsModal } from "./view-modals.js";
import { renderProjectFolderActions } from "./view-projects.js";

export function ensureSidebarShell(view, root) {
  const attached = view._shell
    && view._shell.root === root
    && view._shell.dash.isConnected !== false
    && (!Array.isArray(root.children) || root.children.includes(view._shell.dash));
  if (attached) return { shell: view._shell, remounted: false };
  view._shell?.cleanupJournalSort?.();

  const p = view.plugin;
  root.empty();
  root.addClass("ad-view");
  const dash = root.createDiv({ cls: "ad-dash" });
  const head = dash.createDiv({ cls: "ad-head" });
  const search = head.createDiv({ cls: "ad-search" });
  setLucide(search.createSpan({ cls: "ad-search__icon" }), "search");
  const input = search.createEl("input", { cls: "ad-search__input", attr: { placeholder: t("搜会话…"), title: t("搜会话：标题、项目、第一步…"), "aria-label": t("搜会话：标题、项目、第一步…"), value: view.search } });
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
    const was = Boolean(view.search.trim());
    view.search = input.value;
    if (was !== Boolean(view.search.trim()) || !view._resultSec) view.render();
    else view.renderSearch(view._resultSec);
  };
  input.addEventListener("compositionstart", () => { view._composing = true; });
  input.addEventListener("compositionend", () => {
    view._composing = false;
    view._pendingRender = false;
    triggerSearchUpdate();
  });
  input.oninput = (e) => {
    if (e?.isComposing || view._composing) return;
    triggerSearchUpdate();
  };
  input.onkeydown = (e) => {
    if (e.key === "Escape" && input.value) {
      e.preventDefault();
      input.value = "";
      view.search = "";
      view.render();
    }
  };

  const modeItems = [["overview", t("总览")], ["projects", t("项目")]];
  const modeWrap = dash.createDiv({ cls: "ad-modebar" });
  const modeBar = renderSegControl(modeWrap, "ad-modebar__seg", "ad-modebar__btn",
    modeItems,
    view.sidebarMode(),
    (id) => {
      if (view.search.trim()) {
        view.search = "";
        input.value = "";
      }
      if (view.sidebarMode() === id) { view.render(); return; }
      (p.settings.ui ||= {}).sidebarMode = id;
      p.saveSettings();
      view.render();
    },
  );

  const bannerSlot = dash.createDiv({ cls: "ad-slot ad-slot--banner" });
  const hostBarSlot = dash.createDiv({ cls: "ad-slot ad-slot--hostbar" });
  const bodySlot = dash.createDiv({ cls: "ad-dash__body" });
  view._shell = {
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
  return { shell: view._shell, remounted: true };
}

export function syncUpdateBanner(view, shell, precomputedTrack = null) {
  const p = view.plugin;
  const availableUpdate = hostManagesPluginUpdates(p.app) ? null : getAvailableUpdate(p.manifest?.version, p.settings);
  const ctx = resolveKernelContext(p);
  const isMobile = ctx.host.isMobile;
  const mobileFlag = isMobile ? 1 : 0;
  const obTrack = precomputedTrack ?? classifyOnboardingTrack({
    state: p.settings?.ui?.onboarding,
    detectedAgents: Object.entries(ctx.tracking.detectedHarnesses?.()?.detected || {}).filter(([, ok]) => ok).map(([id]) => id),
    recentCount: (p.recentSessions?.({ days: view.recentDays?.() || 7, limit: 10 }) || []).length,
    liveCount: (p.liveSessions?.({ hours: 6 }) || []).length,
    todayWall: p.store?.get?.(dayKeyToday(ctx.host.settings))?.wall || 0,
    isMobile,
    isDesktopHost: isDesktopHost(p.app),
  });
  const seedDays = obTrack === "with-history" ? 0 : (p.settings?.ui?.historySeedBanner?.days || 0);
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
  if (seedDays) renderHistorySeedBanner(shell.bannerSlot, p, () => view.render());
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
    Promise.resolve(p.saveSettings?.()).catch(() => {});
    view.render();
  };
}

export function ensureDashSlots(view, shell) {
  if (shell.dashSlots) return shell.dashSlots;
  const p = view.plugin;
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
    try {
      await p.organizeJournal();
      recordOnboardingMilestone(p, "organize_journal");
    } catch (e) { p.notice(e.message); } finally { organize.disabled = false; }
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
  const nudgeSlot = body.createDiv({ cls: "ad-slot ad-slot--nudge" });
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
  const nowHead = view.secHead(nowSec, t("现在"), " ");
  const nowRangeItems = [["project", t("项目")], ["status", t("状态")], ["flat", t("列表")]];
  const nowSeg = renderSegControl(nowHead, "ad-range", "ad-nowgroup__btn",
    nowRangeItems,
    view.nowGroupBy(),
    (id) => {
      if (view.nowGroupBy() === id) return;
      (p.settings.ui ||= {}).nowGroupBy = id;
      p.saveSettings();
      p.menubar?.update?.(true);
      view.render();
    },
  );
  const nowList = nowSec.createDiv({ cls: "ad-nowlist" });
  view.nowReorder(nowList);
  const ambientSlot = nowSec.createDiv({ cls: "ad-slot ad-slot--ambient" });
  const stagedSlot = nowSec.createDiv({ cls: "ad-slot ad-slot--staged" });

  const agentSec = body.createDiv({ cls: "ad-sec ad-sec--agents" });
  view.secHead(agentSec, "Agents", "", () => new AgentCardsModal(view).open());
  const agentGrid = agentSec.createDiv({ cls: "ad-agentgrid ad-agentgrid--grid" });
  view.agentReorder(agentGrid);
  const agentCollapseSlot = agentSec.createDiv({ cls: "ad-slot ad-slot--agent-more" });
  const agentEmptySlot = agentSec.createDiv({ cls: "ad-slot ad-slot--empty" });

  const usageSec = body.createDiv({ cls: "ad-sec ad-sec--usage" });
  view.secHead(usageSec, t("最近 14 天"));
  const usageSlot = usageSec.createDiv({ cls: "ad-slot ad-slot--usage" });

  const recSec = body.createDiv({ cls: "ad-sec ad-sec--recent" });
  const recHead = view.secHead(recSec, t("最近的会话"), " ");
  const recRangeItems = RECENT_DAY_OPTIONS.map((d) => [d, t("{days} 天", { days: d })]);
  const recSeg = renderSegControl(recHead, "ad-range", "ad-range__btn",
    recRangeItems,
    view.recentDays(),
    (d) => {
      if (view.recentDays() === d) return;
      view._bottomSlack = 0;
      (p.settings.ui ||= {}).recentDays = d;
      p.saveSettings();
      view.render();
    },
  );
  const recToolbarSlot = recSec.createDiv({ cls: "ad-slot ad-slot--toolbar" });
  recSec._head = recHead;
  recSec._list = recSec.createDiv({ cls: "ad-sessionlist" });

  shell.dashSlots = {
    hero,
    nudgeSlot,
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

export function syncHostBar(view, shell, allLive = [], recent = []) {
  const p = view.plugin;
  const hostChoices = collectHostChoices(p.settings, [...allLive, ...recent]);
  if (view.hostFilter !== "all" && view.hostFilter !== "local" && !hostChoices.includes(view.hostFilter)) {
    view.hostFilter = "all";
  }
  const hostStatusMap = p.usage?.remoteHostStatus;
  const hostBarSig = hostChoices.length
    ? `${view.hostFilter}|${hostChoices.map((id) => `${id}:${remoteHostLabel(id, p.settings)}:${hostStatusMap?.get?.(id)?.status || ""}`).join(",")}`
    : "";
  if (shell.hostBarSlot._adSig === hostBarSig) return;
  shell.hostBarSlot._adSig = hostBarSig;
  shell.hostBarSlot.empty();
  if (!hostChoices.length) return;
  const bar = shell.hostBarSlot.createDiv({ cls: "ad-toolbar" });
  const sel = bar.createEl("select", {
    cls: "ad-select ad-select--xs" + (view.hostFilter !== "all" ? " is-active" : ""),
    attr: { "aria-label": t("按主机筛选") },
  });
  sel.createEl("option", { value: "all", text: t("全部主机") });
  sel.createEl("option", { value: "local", text: t("本机") });
  for (const id of hostChoices) {
    const st = hostStatusMap?.get?.(id);
    const label = remoteHostLabel(id, p.settings);
    const suffix = st?.status === "offline" ? ` (${t("离线")})` : "";
    const opt = sel.createEl("option", { value: id, text: `${label}${suffix}` });
    if (view.hostFilter === id) opt.selected = true;
  }
  sel.value = view.hostFilter;
  sel.onchange = () => {
    view._bottomSlack = 0;
    view.hostFilter = sel.value || "all";
    view.render();
  };
}

export function ensureProjectsSlots(view, shell) {
  if (shell.projectsSlots) return shell.projectsSlots;
  const p = view.plugin;
  const body = shell.bodySlot;
  const sec = body.createDiv({ cls: "ad-sec ad-sec--projects" });
  const sticky = sec.createDiv({ cls: "ad-projects-sticky" });
  const head = view.secHead(sticky, t("项目文件夹"), " ");
  const rangeItems = RECENT_DAY_OPTIONS.map((d) => [d, t("{days} 天", { days: d })]);
  const actions = head.createDiv({ cls: "ad-projects-actions" });
  const rangeSeg = renderSegControl(actions, "ad-range", "ad-range__btn",
    rangeItems,
    view.projectsDays(),
    (d) => {
      if (view.projectsDays() === d) return;
      (p.settings.ui ||= {}).projectsDays = d;
      p.saveSettings();
      view.render();
    },
  );
  const allBoardBtn = actions.createEl("button", {
    cls: "ad-iconbtn ad-iconbtn--xs",
    attr: { type: "button", title: t("打开全部项目指挥台"), "aria-label": t("打开全部项目指挥台") },
  });
  setLucide(allBoardBtn.createSpan({ cls: "ad-iconbtn__icon" }), "kanban");
  allBoardBtn.onclick = () => resolveKernelContext(p).ui?.openProjectTaskBoard?.({ project: ALL_PROJECTS_ID });
  const restoreButton = renderProjectFolderActions(view, actions);
  const rulerWrap = sticky.createDiv({ cls: "ad-proj-ruler-wrap" });
  rulerWrap.hidden = true;
  const scrollEl = sec.createDiv({ cls: "ad-projects-scroll", attr: { "data-ad-scroll": "y" } });
  scrollEl.addEventListener?.("scroll", () => {
    view._projectsScroll = scrollEl.scrollTop;
  }, { passive: true });
  const pinDock = scrollEl.createDiv({ cls: "ad-pin-dock" });
  pinDock.hidden = true;
  const list = scrollEl.createDiv({ cls: "ad-projlist" });
  shell.projectsSlots = { sec, sticky, head, rangeItems, rangeSeg, restoreButton, rulerWrap, scrollEl, pinDock, cardEls: new Map(), list };
  return shell.projectsSlots;
}
