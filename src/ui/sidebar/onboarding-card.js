// Adaptive sidebar onboarding card, Source-Mode rescue, resume-after-miss cue,
// and restrained progressive nudges (max 1 visible at a time, never during onboarding).

import { AGENTS, dayKeyToday, journalPath, truncate } from "../../constants.js";
import {
  classifyOnboardingTrack,
  computeOnboardingMilestones,
  normalizeOnboardingState,
  recordOnboardingAction,
} from "../../core/onboarding-model.js";
import { t } from "../../i18n.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";
import { isDesktopHost, isMarkdownView } from "../../host/host-bridge.js";
import { setLucide } from "../icons.js";
import { QuickCaptureModal } from "./staged-queue-ui.js";

const STEP_LABELS = {
  connect: () => t("接通"),
  first_win: () => t("首条记录"),
  second_try: () => t("独立复验"),
};

function agentDisplayNames(ids = [], max = 2) {
  const names = ids.map((id) => AGENTS[id]?.short || AGENTS[id]?.name || id).filter(Boolean);
  if (!names.length) return "";
  if (names.length <= max) return names.join(" / ");
  return `${names.slice(0, max).join(" / ")} +${names.length - max}`;
}

function isLeafInSourceMode(leaf) {
  const view = leaf?.view;
  if (!view || !isMarkdownView(view)) return false;
  const vs = leaf?.getViewState?.();
  const state = vs?.state && typeof vs.state === "object" ? vs.state : (vs || {});
  const flat = view?.getState?.();
  const mode = state?.mode ?? flat?.mode;
  const source = state?.source ?? flat?.source;
  return mode === "source" && source === true;
}

function findMarkdownLeaf(app) {
  const ws = app?.workspace;
  if (!ws) return null;
  const active = ws.activeLeaf;
  if (active?.view && isMarkdownView(active.view)) return active;
  const recent = ws.getMostRecentLeaf?.();
  if (recent?.view && isMarkdownView(recent.view)) return recent;
  const mdLeaves = ws.getLeavesOfType?.("markdown") || [];
  return mdLeaves.find((leaf) => isLeafInSourceMode(leaf)) || mdLeaves[0] || null;
}

export function isActiveEditorInSourceMode(app) {
  return isLeafInSourceMode(findMarkdownLeaf(app));
}

async function switchActiveEditorToLivePreview(app) {
  const leaf = findMarkdownLeaf(app);
  if (!leaf?.getViewState || !leaf?.setViewState) return false;
  const vs = leaf.getViewState();
  await leaf.setViewState({ ...vs, state: { ...(vs?.state || {}), mode: "source", source: false } });
  return true;
}

export function recordOnboardingMilestone(plugin, kind) {
  if (!plugin) return false;
  const ctx = resolveKernelContext(plugin);
  const settings = ctx.host?.settings;
  const raw = settings?.ui?.onboarding;
  if (!raw || raw.dismissed) return false;
  const { next, changed } = recordOnboardingAction(raw, kind);
  if (!changed || !next) return false;
  (settings.ui ||= {}).onboarding = next;
  ctx.host.saveSettings?.()?.catch?.(() => {});
  ctx.ui?.refreshUI?.();
  return true;
}

function dismissOnboarding(plugin, onRefresh) {
  const ctx = resolveKernelContext(plugin);
  const settings = ctx.host?.settings;
  if (!settings) return;
  const norm = normalizeOnboardingState(settings.ui?.onboarding);
  if (norm) {
    (settings.ui ||= {}).onboarding = { ...norm, dismissed: true };
  }
  if (settings.ui?.historySeedBanner) delete settings.ui.historySeedBanner;
  ctx.host.saveSettings?.()?.catch?.(() => {});
  onRefresh?.();
}

function openQuickCapture(plugin, { placeholder = "" } = {}) {
  const ctx = resolveKernelContext(plugin);
  new QuickCaptureModal(ctx.host.app, plugin, (content, opts) => ctx.delegation.captureToTodayJournal(content, opts), {
    initialText: "",
    placeholder,
  }).open();
}

function renderLegacyEmptyCard(parent, plugin) {
  const ctx = resolveKernelContext(plugin);
  const detectedDelegable = Object.values(ctx.tracking.detectedHarnesses?.()?.detected || {}).some(Boolean);
  const card = parent.createDiv({ cls: "ad-onboard-card" });
  card.createDiv({
    cls: "ad-onboard-card__title",
    text: detectedDelegable ? t("准备好了，试发第一条任务吧") : t("还没有检测到本机 AI 客户端"),
  });
  card.createDiv({
    cls: "ad-onboard-card__desc",
    text: detectedDelegable
      ? t("已检测到本机客户端。照常和 AI 对话会自动记回日记，也可以从这里快速试一条。")
      : t("网页版聊天无法自动追踪。可以把日记里的任务复制成交接包贴到网页版，或安装本机客户端后自动记录。"),
  });
  const acts = card.createDiv({ cls: "ad-onboard-card__actions" });
  const button = (text, cta, onClick) => {
    const btn = acts.createEl("button", { cls: `ad-btn ad-btn--xs ${cta ? "ad-btn--cta" : "ad-btn--ghost"}`, text, attr: { type: "button" } });
    btn.onclick = onClick;
  };
  if (detectedDelegable) {
    button(t("发一条测试任务试试"), true, () => {
      openQuickCapture(plugin, { placeholder: t("写一件今天真想问 AI 的事，或试着描述一个待办…") });
    });
    button(t("3 分钟上手指南"), false, () => ctx.ui.openStarterGuide?.({ force: true }));
  } else {
    button(t("复制交接包给网页版用"), true, () => {
      const workspace = ctx.host.app?.workspace;
      const file = workspace?.getActiveFile?.();
      const editor = workspace?.activeEditor?.editor;
      if (file && editor) ctx.delegation.copyTaskHandoffPack(file.path, editor.getCursor().line, { editor });
      else ctx.host.notice(t("先在日记里写一条任务并把光标放上去，再点这里复制交接包，粘贴到网页版即可"), 6000);
    });
    button(t("查看安装 Claude Code / DeepSeek 指南"), false, () => ctx.ui.openExternal?.("https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Beginner-Guide"));
  }
  return card;
}

export function renderSidebarOnboardingCard(parent, plugin, opts = null) {
  if (!parent) return null;
  if (!opts || !opts.state) {
    return renderLegacyEmptyCard(parent, plugin);
  }
  const ctx = resolveKernelContext(plugin);
  const {
    detectedAgents = [],
    recent = [],
    today = null,
    isSourceMode = false,
    onRefresh = null,
  } = opts;
  const state = normalizeOnboardingState(opts.state);
  const track = opts.track || classifyOnboardingTrack({
    state,
    detectedAgents,
    recentCount: recent.length,
    todayWall: today?.wall || 0,
    isMobile: ctx.host.isMobile,
    isDesktopHost: isDesktopHost(ctx.host.app),
  });
  if (track === "hidden") return null;

  const milestones = computeOnboardingMilestones({
    track,
    state,
    detectedCount: detectedAgents.length,
    todayLoggedCount: today?.wall > 0 && state?.firstOutcomeKind === "logged_journal" ? 1 : 0,
  });

  const card = parent.createDiv({ cls: `ad-onboard-card ad-onboard-card--${track}` });
  const head = card.createDiv({ cls: "ad-onboard-card__head" });
  const titles = {
    "with-history": t("已接住你的 {n} 个 AI 工具", { n: detectedAgents.length }),
    "ready-to-try": t("准备好了，试发第一条任务吧"),
    "web-handoff": t("还没有检测到本机 AI 客户端"),
    completed: t("已就绪，以后自动留痕"),
  };
  head.createDiv({ cls: "ad-onboard-card__title", text: titles[track] || titles["ready-to-try"] });
  const headMeta = head.createDiv({ cls: "ad-onboard-card__meta" });
  if (track !== "completed") {
    headMeta.createSpan({
      cls: "ad-onboard-card__badge",
      text: `${milestones.doneCount}/${milestones.total}`,
    });
  }
  const closeBtn = headMeta.createEl("button", {
    cls: "ad-iconbtn ad-iconbtn--xs ad-iconbtn--ghost ad-onboard-card__close",
    attr: { type: "button", "aria-label": t("关闭提示"), title: t("关闭提示") },
  });
  setLucide(closeBtn.createSpan({ cls: "ad-iconbtn__icon" }), "x");
  closeBtn.onclick = () => dismissOnboarding(plugin, onRefresh);

  const seedDays = ctx.host?.settings?.ui?.historySeedBanner?.days || 0;
  const descEl = card.createDiv({ cls: "ad-onboard-card__desc" });
  if (track === "with-history") {
    if (recent.length > 0) {
      descEl.createSpan({
        text: t("已载入最近 {days} 天 {count} 场对话。", { days: seedDays || 7, count: recent.length }),
      });
      const moreLink = descEl.createEl("button", {
        cls: "ad-onboard-card__link",
        text: t("导入更多历史"),
        attr: { type: "button" },
      });
      moreLink.onclick = () => {
        if (ctx.host.settings?.ui?.historySeedBanner) delete ctx.host.settings.ui.historySeedBanner;
        ctx.host.saveSettings?.()?.catch?.(() => {});
        ctx.tracking.openHistoryScopeModal?.()?.catch?.(() => {});
      };
    } else {
      descEl.createSpan({
        text: t("今日已有 AI 协作记录，可一键记进今日日记。"),
      });
    }
  } else if (track === "ready-to-try") {
    descEl.setText(t("已发现 {agents}。聊满 1 分钟自动记回日记，也可以现在试一条。", {
      agents: agentDisplayNames(detectedAgents),
    }));
  } else if (track === "web-handoff") {
    descEl.setText(t("网页版聊天无法自动追踪。可以把日记任务复制成交接包贴到网页版，或稍后安装本机客户端。"));
  } else {
    descEl.setText(t("下次打开 AI 聊满 1 分钟会自动记进今日日记。"));
  }

  if (track !== "completed") {
    const strip = card.createDiv({ cls: "ad-onboard-steps" });
    for (const step of milestones.steps) {
      const chip = strip.createSpan({ cls: `ad-onboard-step${step.done ? " is-done" : ""}` });
      setLucide(chip.createSpan({ cls: "ad-onboard-step__ico" }), step.done ? "check" : "circle");
      chip.createSpan({ text: STEP_LABELS[step.id]?.() || step.id });
    }
  }

  if (isSourceMode) {
    const rescue = card.createDiv({ cls: "ad-onboard-card__rescue" });
    rescue.createSpan({ text: t("当前为源码模式，切到实时预览即可看折叠表格") });
    const fixBtn = rescue.createEl("button", {
      cls: "ad-btn ad-btn--xs ad-btn--ghost",
      text: t("切换实时预览"),
      attr: { type: "button" },
    });
    fixBtn.onclick = async () => {
      await switchActiveEditorToLivePreview(ctx.host.app);
      onRefresh?.();
    };
  }

  const acts = card.createDiv({ cls: "ad-onboard-card__actions" });
  const addBtn = (text, cta, onClick) => {
    const btn = acts.createEl("button", { cls: `ad-btn ad-btn--xs ${cta ? "ad-btn--cta" : "ad-btn--ghost"}`, text, attr: { type: "button" } });
    btn.onclick = onClick;
    return btn;
  };

  if (track === "with-history") {
    if (today?.wall > 0) {
      addBtn(t("把今天的对话记进今日日记"), true, async () => {
        const prevOb = ctx.host?.settings?.ui?.onboarding;
        const prevFirst = prevOb?.firstOutcomeAt || 0;
        const prevSecond = prevOb?.secondActionAt || 0;
        const res = await ctx.tracking.rescanAndLog?.();
        const target = journalPath(ctx.host.app, ctx.host.settings, dayKeyToday(ctx.host.settings));
        const file = ctx.host.app?.vault?.getAbstractFileByPath?.(target);
        if (file) {
          const leaf = ctx.host.app.workspace.getLeaf(false);
          await leaf.openFile(file, { state: { mode: "source", source: false } });
        }
        const curOb = ctx.host?.settings?.ui?.onboarding;
        const autologRecorded = (curOb?.firstOutcomeAt || 0) !== prevFirst || (curOb?.secondActionAt || 0) !== prevSecond;
        if (file && res?.updated && !autologRecorded) {
          recordOnboardingMilestone(plugin, "logged_journal");
        }
      });
      if (recent.length > 0) {
        addBtn(t("回看最近对话"), false, () => {
          const s = recent[0];
          if (!s) return;
          ctx.delegation.openSession?.(s.agent, s.sid || s.sessionId, s.app, s);
          recordOnboardingMilestone(plugin, "viewed_conversation");
        });
      }
    } else if (recent.length > 0) {
      addBtn(t("回看最近一场对话"), true, () => {
        const s = recent[0];
        ctx.delegation.openSession?.(s.agent, s.sid || s.sessionId, s.app, s);
        recordOnboardingMilestone(plugin, "viewed_conversation");
      });
      addBtn(t("记一条到今日日记"), false, () => {
        openQuickCapture(plugin, { placeholder: t("写一件今天真想问 AI 的事，或试着描述一个待办…") });
      });
    }
  } else if (track === "ready-to-try") {
    addBtn(t("发一条测试任务试试"), true, () => {
      openQuickCapture(plugin, { placeholder: t("写一件今天真想问 AI 的事，或试着描述一个待办…") });
    });
    addBtn(t("3 分钟上手指南"), false, () => ctx.ui.openStarterGuide?.({ force: true }));
  } else if (track === "web-handoff") {
    addBtn(t("复制交接包给网页版用"), true, () => {
      const workspace = ctx.host.app?.workspace;
      const file = workspace?.getActiveFile?.();
      const editor = workspace?.activeEditor?.editor;
      if (file && editor) {
        ctx.delegation.copyTaskHandoffPack(file.path, editor.getCursor().line, { editor });
        recordOnboardingMilestone(plugin, "handoff_copied");
      } else {
        openQuickCapture(plugin, { placeholder: t("先写一条任务记入今日日记，再把光标放上去复制交接包…") });
      }
    });
    addBtn(t("查看安装 Claude Code / DeepSeek 指南"), false, () => ctx.ui.openExternal?.("https://github.com/MatsuriMW/obsidian-agent-deck/wiki/Beginner-Guide"));
  } else if (track === "completed") {
    const canMenuBar = typeof process !== "undefined" && process.platform === "darwin" && ctx.host.settings?.showMenuBar === false;
    if (canMenuBar) {
      addBtn(t("在顶部菜单栏常驻提醒"), true, async () => {
        ctx.host.settings.showMenuBar = true;
        await ctx.host.saveSettings?.();
        ctx.ui.applyUiSettings?.();
        recordOnboardingMilestone(plugin, "enable_menubar");
        dismissOnboarding(plugin, onRefresh);
      });
    }
    addBtn(t("知道了"), !canMenuBar, () => dismissOnboarding(plugin, onRefresh));
  }

  return card;
}

export function renderResumeCue(parent, plugin, highlight) {
  if (!parent || !highlight) return null;
  const ctx = resolveKernelContext(plugin);
  const row = parent.createDiv({ cls: "ad-resume-cue" });
  const textWrap = row.createDiv({ cls: "ad-resume-cue__text" });
  const label = highlight.project
    ? `${highlight.project} · ${truncate(highlight.title, 26)}`
    : truncate(highlight.title, 34);
  textWrap.createSpan({ cls: "ad-resume-cue__kicker", text: t("上次停在") });
  textWrap.createSpan({ cls: "ad-resume-cue__label", text: label });
  const btn = row.createEl("button", {
    cls: "ad-btn ad-btn--xs ad-btn--ghost ad-resume-cue__btn",
    text: t("继续回看"),
    attr: { type: "button" },
  });
  btn.onclick = () => {
    const s = highlight.session;
    ctx.delegation.openSession?.(s.agent, s.sid || s.sessionId, s.app, s);
  };
  return row;
}

export function renderProgressiveNudge(parent, plugin, nudge, onRefresh) {
  if (!parent || !nudge) return null;
  const ctx = resolveKernelContext(plugin);
  const bar = parent.createDiv({ cls: "ad-prog-nudge" });
  const text = bar.createSpan({ cls: "ad-prog-nudge__text" });
  const goBtn = bar.createEl("button", {
    cls: "ad-onboard-card__link ad-prog-nudge__go",
    attr: { type: "button" },
  });
  if (nudge.kind === "project-board") {
    text.setText(t("「{project}」已有 {count} 场记录", { project: nudge.project, count: nudge.count }));
    goBtn.setText(t("打开项目任务看板"));
    goBtn.onclick = () => {
      ctx.ui?.openProjectTaskBoard?.({ project: nudge.project });
      recordOnboardingMilestone(plugin, "open_project_board");
    };
  } else {
    text.setText(t("已积累 {days} 天协作记录，试试提炼个人记忆", { days: nudge.days }));
    goBtn.setText(t("前往 Dreaming"));
    goBtn.onclick = () => ctx.ui?.openSettings?.("dream");
  }
  const dismissBtn = bar.createEl("button", {
    cls: "ad-iconbtn ad-iconbtn--xs ad-iconbtn--ghost ad-prog-nudge__close",
    attr: { type: "button", "aria-label": t("关闭提示"), title: t("关闭提示") },
  });
  setLucide(dismissBtn.createSpan({ cls: "ad-iconbtn__icon" }), "x");
  dismissBtn.onclick = () => {
    const ui = (ctx.host.settings.ui ||= {});
    const cur = normalizeOnboardingState(ui.onboarding);
    if (cur) {
      ui.onboarding = {
        ...cur,
        dismissedNudges: [...new Set([...(cur.dismissedNudges || []), nudge.id])],
      };
    } else {
      const list = Array.isArray(ui.dismissedNudges) ? ui.dismissedNudges : [];
      ui.dismissedNudges = [...new Set([...list, nudge.id])];
    }
    ctx.host.saveSettings?.()?.catch?.(() => {});
    onRefresh?.();
  };
  return bar;
}
