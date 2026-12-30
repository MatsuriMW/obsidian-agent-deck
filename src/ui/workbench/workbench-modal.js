// Project Workbench Modal: Team presets, Copilot task decomposition, and concurrent multi-agent dispatch.

import fs from "fs";
import { Modal, Notice } from "obsidian";
import { AGENTS, journalPath, truncate } from "../../constants.js";
import { currentLanguage, t } from "../../i18n.js";
import { agentIcon, setLucide } from "../icons.js";
import { blockAt, blockTitle } from "../../delegation/payload.js";
import { ancestorLines } from "../../core/outline.js";
import { uninstalledAgentsFor } from "../../delegation/agent-binaries.js";
import { pickBackgroundDelegateTarget } from "../../delegation/harness-detect.js";
import { collectFolderOptions, resolveTaskProjectState } from "../../projects/task-attribution.js";
import { renderModalHead } from "../ui-primitives.js";
import { patchText, reconcileKeyed } from "../../core/ui-reactive.js";
import { canPickNativeFolder, folderExists, normalizeProjectFolder, pickNativeFolder, projectFolderForName, resolveProjectForTask, sameFolder } from "../../projects/folders.js";
import { mentionTrigger, stripTaskMention } from "../../delegation/task-mentions.js";
import { destinations, defaultDestination } from "../../delegation/workflow.js";
import { JOURNAL_PROVIDERS, detectJournalProviders, resolveJournalProvider, runJournalModel } from "../../llm.js";
import * as J from "../../journal/index.js";
import { defaultProjectGlossaryPath } from "../../context-core/project-glossary.js";
import {
  resolveSessionProject,
  resolveTeamPresets,
  delegableAgents,
  limitAgentsFromSessions,
  assignTeamToRoles,
  resolveStewardConfig,
  buildCopilotPlanPrompt,
  buildCopilotFixPrompt,
  formatWorkbenchMemoryBrief,
  parseCopilotPlanResponse,
  fallbackCopilotPlan,
  detectStageScopeOverlaps,
  staggerConflictingStages,
  isQuotaOrProviderErrorText,
} from "../../projects/workbench.js";
import { resolveKernelContext } from "../../kernel/resolve-context.js";

function extractGoalFromBlock(block, trigger) {
  if (!block) return "";
  const title = blockTitle(block, trigger);
  const rawLines = String(block.text || "").split("\n").slice(1);
  const details = rawLines
    .map((l) => l.trim())
    .filter((l) => l
      && !J.RECORD_LINE_RE.test(l)
      && !J.LINK_RE.test(l)
      && !/^(?:[-*+]\s+)?(?:📄|📝|❓|✍️|⏱|🔗|💬)\s*/.test(l)
      && !J.kwLine(l)?.kw)
    .map((l) => J.stripBlockId(stripTaskMention(l, trigger)).replace(/^(?:[-*+]|\d+[.)])\s+/, "").trim())
    .filter(Boolean)
    .slice(0, 6);
  return details.length ? `${title}\n${details.map((d) => `- ${d}`).join("\n")}` : title;
}

export class ProjectWorkbenchModal extends Modal {
  constructor(app, plugin, opts = {}) {
    super(app);
    this.plugin = plugin;
    this.opts = opts;
    this.projectName = opts.projectName || "";
    this.cwd = opts.cwd || "";
    this.targetPath = opts.path || "";
    this.targetLine = Number.isInteger(opts.line) ? opts.line : -1;
    this.contextLines = [];
    this.goal = opts.goal || "";
    this.presetId = "fullstack";
    this.roleOverrides = {};
    this.stewardEnabled = true;
    this.stewardAgent = "";
    this.stewardAutoContinue = false;
    this.skipConfirmFirst = resolveKernelContext(plugin).host?.settings?.projectTeams?.skipConfirmFirst !== false;
    this.plannerProvider = resolveKernelContext(plugin).host?.settings?.projectTeams?.plannerProvider || "auto-cfg";
    this.plannerOptions = [{ id: "auto-cfg", label: t("跟随整理模型") }];
    this.uninstalledAgents = new Set();
    this.orderedAgents = [];
    this.subtasks = [];
    this.planSource = "";
    this.planning = false;
    this.dispatching = false;
    this._closed = false;
    this._draftEdited = false;
    this._lastAutoProject = this.projectName || "";
    this._subtaskSeq = 0;
    this.advancedOpen = false;
  }

  detectAgentReadiness() {
    const p = this.plugin;
    this.uninstalledAgents = this.opts.uninstalledAgents instanceof Set
      ? new Set(this.opts.uninstalledAgents)
      : uninstalledAgentsFor(p, this.availableAgents);
    this.orderedAgents = [...this.availableAgents].sort((a, b) => {
      const rank = (id) => (this.uninstalledAgents.has(id) ? 2 : (this.limitAgents.has(id) ? 1 : 0));
      return rank(a) - rank(b);
    });
  }

  syncPlannerOptions() {
    const p = this.plugin;
    const cfg = p.settings || {};
    const detected = detectJournalProviders({ cfg });
    const resolvedId = resolveJournalProvider(cfg);
    const resolvedLabel = resolvedId === "api"
      ? (cfg.autoLogModel ? `API (${cfg.autoLogModel})` : "API")
      : (JOURNAL_PROVIDERS[resolvedId]?.label || resolvedId);
    const opts = [{
      id: "auto-cfg",
      label: resolvedLabel ? t("跟随整理模型 ({name})", { name: resolvedLabel }) : t("跟随整理模型"),
    }];
    for (const prov of detected.available || []) {
      opts.push({ id: prov.id, label: prov.label });
    }
    if (cfg.autoLogApiUrl && cfg.autoLogModel) {
      opts.push({ id: "api", label: `API (${cfg.autoLogModel})` });
    }
    this.plannerOptions = opts;
    if (!opts.some((o) => o.id === this.plannerProvider)) this.plannerProvider = "auto-cfg";
  }

  agentOptionLabel(id) {
    const base = AGENTS[id]?.short || id;
    if (this.uninstalledAgents.has(id)) return `${base} (${t("未装 CLI")})`;
    if (this.limitAgents.has(id)) return `${base} (${t("限额")})`;
    return base;
  }

  // 看板一次派多条、无人值守：默认目标只能复制交接时按统一规则换成能后台执行的 Agent。
  backgroundDefault() {
    const ctx = resolveKernelContext(this.plugin);
    return pickBackgroundDelegateTarget(ctx.host.settings, ctx.tracking.defaultTarget?.() || "");
  }

  syncStewardFromSettings() {
    const preferred = this.backgroundDefault();
    const defaultAgent = this.orderedAgents.includes(preferred)
      ? preferred
      : (this.orderedAgents[0] || this.availableAgents[0] || "claude");
    const cfg = resolveStewardConfig(resolveKernelContext(this.plugin).host.settings, {
      presetId: this.presetId,
      projectName: this.projectName,
      availableAgents: this.orderedAgents.length ? this.orderedAgents : this.availableAgents,
      limitAgents: this.limitAgents,
      uninstalledAgents: this.uninstalledAgents,
      defaultAgent,
    });
    this.stewardEnabled = cfg.enabled;
    this.stewardAgent = cfg.agent;
    this.stewardAutoContinue = cfg.autoContinue;
  }

  async onOpen() {
    const { contentEl, modalEl } = this;
    modalEl.addClass("ad-workbench-dialog");
    contentEl.addClass("ad-modal", "ad-workbench");

    const p = this.plugin;
    this.availableAgents = delegableAgents(p);
    this.limitAgents = limitAgentsFromSessions(p.liveSessions?.({ hours: 6 }) || []);
    this.detectAgentReadiness();
    this.syncPlannerOptions();

    let detectedBlock = null;
    let noteLines = [];
    if (this.targetPath && this.targetLine >= 0) {
      try {
        const text = await p.readNote(this.targetPath);
        noteLines = text.split("\n");
        detectedBlock = blockAt(noteLines, this.targetLine);
        if (detectedBlock) {
          this.goal = this.goal || extractGoalFromBlock(detectedBlock, mentionTrigger(p));
          this.contextLines = ancestorLines(noteLines, detectedBlock.start);
        }
      } catch { /* fallback to empty goal */ }
    } else if (!this.targetPath) {
      const active = this.app.workspace.getActiveFile?.();
      if (active?.extension === "md") this.targetPath = active.path;
      else if (p.journalSync?.todayJournal) {
        const today = p.journalSync.todayJournal();
        this.targetPath = today?.path || "";
      }
    }

    if (!this.cwd || !this.projectName) {
      if (this.targetPath && detectedBlock) {
        const ps = resolveTaskProjectState(p, this.targetPath, noteLines, detectedBlock);
        const hint = ps.projectConflict ? ps.projectSuggest : (ps.projectHint || ps.projectSuggest);
        if (!this.projectName && hint?.name) this.projectName = hint.name;
        if (!this.cwd && ps.cwd) this.cwd = ps.cwd;
      } else if (this.targetPath && p.settings?.autoProjectFolder !== false) {
        const hint = resolveProjectForTask({ settings: p.settings, notePath: this.targetPath, contextLines: [], blockText: this.goal });
        if (!this.projectName && hint?.name) this.projectName = hint.name;
        if (!this.cwd && hint?.path) this.cwd = hint.path;
      }
    }
    if (!this.projectName && this.cwd) {
      this.projectName = resolveSessionProject({ cwd: this.cwd });
    }
    if (!this.cwd) this.cwd = p.vaultPath || "";
    const registered = this.projectName ? projectFolderForName(p.settings, this.projectName) : "";
    if (registered && (!this.cwd || sameFolder(this.cwd, p.vaultPath))) this.cwd = registered;
    this._lastAutoProject = this.projectName || "";

    const savedByProj = p.settings?.projectTeams?.byProject || {};
    if (this.projectName && savedByProj[this.projectName]) {
      this.presetId = savedByProj[this.projectName];
    } else {
      const readyCount = this.orderedAgents.filter((id) => !this.uninstalledAgents.has(id)).length;
      if (readyCount <= 2) this.presetId = "duo-general";
    }
    this.syncStewardFromSettings();
    if (!this._closed) this.render();
  }

  currentPreset() {
    const presets = resolveTeamPresets(resolveKernelContext(this.plugin).host.settings);
    return presets.find((x) => x.id === this.presetId) || presets[0];
  }

  teamDestination(agent) {
    const dests = destinations(agent);
    if (dests.some((d) => d.id === "background")) return "background";
    return defaultDestination(this.plugin, agent);
  }

  resolvedRoles() {
    return assignTeamToRoles(this.currentPreset(), {
      availableAgents: this.orderedAgents.length ? this.orderedAgents : this.availableAgents,
      limitAgents: this.limitAgents,
      uninstalledAgents: this.uninstalledAgents,
      overrides: this.roleOverrides,
      defaultDestinationFn: (agent) => this.teamDestination(agent),
    });
  }

  saveTeamPreference() {
    const p = this.plugin;
    const teams = (p.settings.projectTeams ||= { presets: {}, byProject: {}, stewards: {} });
    teams.presets ||= {};
    teams.byProject ||= {};
    teams.stewards ||= {};
    teams.stewards.byPreset ||= {};
    teams.stewards.byProject ||= {};
    teams.plannerProvider = this.plannerProvider || "auto-cfg";
    teams.skipConfirmFirst = this.skipConfirmFirst !== false;
    if (this.projectName) teams.byProject[this.projectName] = this.presetId;
    if (Object.keys(this.roleOverrides).length) {
      teams.presets[this.presetId] = {
        roleAgents: { ...(teams.presets[this.presetId]?.roleAgents || {}), ...this.roleOverrides },
      };
    }
    if (this.stewardAgent) {
      const entry = {
        enabled: this.stewardEnabled !== false,
        agent: this.stewardAgent,
        autoContinue: this.stewardAutoContinue === true,
      };
      teams.stewards.default = entry;
      teams.stewards.byPreset[this.presetId] = entry;
      if (this.projectName) teams.stewards.byProject[this.projectName] = entry;
    }
    p.saveSettings?.();
  }

  applyFallbackPlan() {
    const roles = this.resolvedRoles();
    const pool = this.orderedAgents.length ? this.orderedAgents : this.availableAgents;
    const preferred = this.backgroundDefault();
    const defaultAgent = pool.includes(preferred) && !this.uninstalledAgents.has(preferred)
      ? preferred
      : (pool[0] || "claude");
    const plan = fallbackCopilotPlan({ goal: this.goal, roles, defaultAgent });
    this.planSource = "template";
    this._draftEdited = false;
    this.subtasks = plan.subtasks.map((item) => ({
      ...item,
      stage: item.stage || 1,
      destination: this.teamDestination(item.agent),
    }));
  }

  async runCopilotPlan() {
    if (!this.goal.trim()) {
      new Notice(t("请先输入项目目标或需求描述"));
      return;
    }
    this.planning = true;
    this.render();
    const roles = this.resolvedRoles();
    const pool = this.orderedAgents.length ? this.orderedAgents : this.availableAgents;
    const readyPool = pool.filter((id) => !this.uninstalledAgents.has(id) && !this.limitAgents.has(id));
    const plannerPool = readyPool.length ? readyPool : pool;
    const defaultAgent = roles[0]?.agent || plannerPool[0] || "claude";

    const baseCfg = resolveKernelContext(this.plugin).host.settings || {};
    const minTimeout = Math.max(Number(baseCfg.autoLogTimeout) || 0, 120);
    const planCfg = this.plannerProvider && this.plannerProvider !== "auto-cfg"
      ? {
          ...baseCfg,
          autoLogProvider: this.plannerProvider,
          autoLogTimeout: minTimeout,
          // Never leak another provider's autoLogModel (e.g. gpt-6-luna) when user selects DeepSeek or Antigravity here.
          autoLogModel: this.plannerProvider === "api" ? baseCfg.autoLogModel : "",
          roundPolishModel: "",
        }
      : {
          ...baseCfg,
          autoLogTimeout: minTimeout,
          autoLogFailover: true,
        };

    try {
      let memoryBrief = "";
      try {
        if (typeof resolveKernelContext(this.plugin).memory?.dreaming?.pickContext === "function") {
          const isCodeProject = Boolean(this.cwd && (!resolveKernelContext(this.plugin).host.vaultPath || this.cwd.replace(/\/+$/, "") !== resolveKernelContext(this.plugin).host.vaultPath.replace(/\/+$/, "")));
          const memCtx = await resolveKernelContext(this.plugin).memory.dreaming.pickContext(this.goal, {
            projectName: this.projectName,
            isCodeProject,
            limit: 6,
            maxChars: 1200,
          });
          memoryBrief = [memCtx.glossarySection, formatWorkbenchMemoryBrief({ projectName: this.projectName, ...memCtx, maxChars: 400 })]
            .filter(Boolean).join("\n\n");
        }
      } catch { memoryBrief = ""; }
      const prompt = buildCopilotPlanPrompt({
        goal: this.goal,
        projectName: this.projectName,
        cwd: this.cwd,
        contextLines: this.contextLines,
        roles,
        availableAgents: plannerPool,
        memoryBrief,
      });
      let raw = await runJournalModel(prompt, planCfg, { polish: false });
      if (isQuotaOrProviderErrorText(raw)) {
        throw new Error(truncate(String(raw || "").trim(), 160));
      }
      let parsed = parseCopilotPlanResponse(raw, {
        availableAgents: plannerPool,
        roles,
        defaultAgent,
      });
      if (!parsed?.subtasks?.length) {
        raw = await runJournalModel(
          buildCopilotFixPrompt(raw, { availableAgents: plannerPool, goal: this.goal }),
          planCfg,
          { polish: false },
        );
        if (isQuotaOrProviderErrorText(raw)) {
          throw new Error(truncate(String(raw || "").trim(), 160));
        }
        parsed = parseCopilotPlanResponse(raw, {
          availableAgents: plannerPool,
          roles,
          defaultAgent,
        });
      }
      if (this._closed) return;
      if (parsed?.subtasks?.length) {
        this.planSource = "ai";
        this._draftEdited = false;
        this.subtasks = parsed.subtasks.map((item) => ({
          ...item,
          stage: item.stage || 1,
          destination: this.teamDestination(item.agent),
        }));
      } else {
        this.applyFallbackPlan();
        new Notice(t("模型返回未按结构化格式输出，已按小队角色生成可编辑草案"));
      }
    } catch (e) {
      if (this._closed) return;
      this.applyFallbackPlan();
      new Notice(t("未连上整理模型，已按小队角色生成可编辑草案：{msg}", { msg: e.message || e }), 5000);
    } finally {
      this.planning = false;
      if (!this._closed) this.render();
    }
  }

  updateActionCounts() {
    const active = this.subtasks.filter((s) => s.checked !== false && String(s.title || "").trim());
    const n = active.length;
    if (this._draftCountEl) {
      this._draftCountEl.textContent = t("待派发子任务草案（{n} 条已选）", { n });
    }
    if (this._saveOnlyBtn) {
      this._saveOnlyBtn.disabled = this.dispatching || !n;
    }
    if (this._goBtn) {
      this._goBtn.disabled = this.dispatching || !n;
    }
    if (this._goBtnLabel) {
      this._goBtnLabel.textContent = this.dispatching ? t("正在派发…") : t("写入并并发派发 ({n})", { n });
    }
    if (this._conflictHintEl) {
      const overlaps = detectStageScopeOverlaps(active);
      const stage1Count = active.filter((s) => (Number(s.stage) || 1) === 1).length;
      if (overlaps.length) {
        const files = [...new Set(overlaps.map((o) => o.file))].slice(0, 3).join(", ");
        if (this._conflictTextEl) {
          this._conflictTextEl.textContent = t("⚠️ 第 {stage} 批中有子任务涉及相同文件（{files}），建议错开批次防冲突", {
            stage: overlaps[0].stage,
            files,
          });
        }
        if (this._staggerBtn) this._staggerBtn.hidden = false;
        this._conflictHintEl.hidden = false;
      } else if (stage1Count >= 2) {
        if (this._conflictTextEl) {
          this._conflictTextEl.textContent = t("第 1 批有 {n} 个并行子任务，已注入分工边界防冲突；有先后依赖的可切换为第 2 批", { n: stage1Count });
        }
        if (this._staggerBtn) this._staggerBtn.hidden = true;
        this._conflictHintEl.hidden = false;
      } else {
        if (this._conflictTextEl) this._conflictTextEl.textContent = "";
        if (this._staggerBtn) this._staggerBtn.hidden = true;
        this._conflictHintEl.hidden = true;
      }
    }
    if (this._preflightEl) {
      const pool = this.orderedAgents.length ? this.orderedAgents : this.availableAgents;
      const healthy = pool.filter((id) => !this.uninstalledAgents.has(id) && !this.limitAgents.has(id));
      const badTasks = healthy.length
        ? active.filter((s) => this.uninstalledAgents.has(s.agent) || this.limitAgents.has(s.agent))
        : [];
      const cwdTrimmed = String(this.cwd || "").trim();
      const normCwd = cwdTrimmed ? normalizeProjectFolder(cwdTrimmed) : "";
      const cwdMissing = Boolean(cwdTrimmed && (!normCwd || !folderExists(normCwd)));
      if (cwdMissing) {
        if (this._preflightTextEl) this._preflightTextEl.textContent = t("⚠️ 工作目录不存在：{cwd}", { cwd: cwdTrimmed });
        if (this._swapAgentBtn) this._swapAgentBtn.hidden = true;
        if (this._shell?.advancedEl && !this._shell.advancedEl.open) {
          this.advancedOpen = true;
          this._shell.advancedEl.open = true;
        }
        this._preflightEl.hidden = false;
      } else if (badTasks.length) {
        if (this._preflightTextEl) {
          this._preflightTextEl.textContent = t("⚠️ {n} 条已选子任务指派给了未装 CLI 或限额 Agent", { n: badTasks.length });
        }
        if (this._swapAgentBtn) this._swapAgentBtn.hidden = false;
        this._preflightEl.hidden = false;
      } else {
        if (this._preflightTextEl) this._preflightTextEl.textContent = "";
        if (this._swapAgentBtn) this._swapAgentBtn.hidden = true;
        this._preflightEl.hidden = true;
      }
    }
  }

  async commitTasks({ dispatch = false } = {}) {
    const active = this.subtasks.filter((s) => s.checked !== false && String(s.title || "").trim());
    if (!active.length) {
      new Notice(t("请至少保留一条要写入的子任务"));
      return;
    }
    const cwdTrimmed = String(this.cwd || "").trim();
    if (dispatch && cwdTrimmed && !fs.existsSync(cwdTrimmed)) {
      new Notice(t("工作目录不存在，请先修正路径：{cwd}", { cwd: cwdTrimmed }), 6000);
      return;
    }
    this.dispatching = true;
    this.render();
    try {
      this.saveTeamPreference();
      const parentTitle = this.goal.split(/\r?\n/)[0]?.trim() || this.projectName || t("项目协同任务");
      const saved = await resolveKernelContext(this.plugin).delegation.writeWorkbenchTasks({
        path: this.targetPath,
        line: this.targetLine,
        parentTitle,
        subtasks: active,
        enableBoard: this.targetLine >= 0 || active.length >= 2,
      });
      if (dispatch) {
        await resolveKernelContext(this.plugin).delegation.dispatchWorkbenchTasks({
          path: saved.path,
          lines: saved.lines,
          subtaskLines: saved.subtaskLines,
          cwd: this.cwd.trim(),
          parentTitle,
          parentBlockId: saved.parentBlockId || "",
          projectName: this.projectName,
          goal: this.goal.trim() || parentTitle,
          skipConfirmFirst: this.skipConfirmFirst,
          steward: this.stewardEnabled && this.stewardAgent
            ? {
                enabled: true,
                agent: this.stewardAgent,
                destination: this.teamDestination(this.stewardAgent),
                autoContinue: this.stewardAutoContinue,
              }
            : { enabled: false },
        });
      } else {
        new Notice(t("已将 {n} 条协作子任务写入笔记", { n: active.length }));
      }
      if (!this._closed) this.close();
    } catch (e) {
      this.dispatching = false;
      if (!this._closed) this.render();
      new Notice(String(e.message || e), 6000);
    }
  }

  _ensureShell(contentEl) {
    const attached = this._shell
      && this._shell.root === contentEl
      && (!Array.isArray(contentEl.children) || contentEl.children.includes(this._shell.goalSlot));
    if (attached) return this._shell;
    contentEl.empty();
    renderModalHead(contentEl, {
      title: t("项目协作工作台"),
      subtitle: t("配置 Agent 协作小队，拆解任务并在确认后并发派发，记录自动落盘到 Markdown"),
    });
    const guideEl = contentEl.createDiv({ cls: "ad-hint ad-wb-guide" });
    const goalSlot = contentEl.createDiv({ cls: "ad-slot" });
    const teamSlot = contentEl.createDiv({ cls: "ad-slot" });
    const adv = contentEl.createEl("details", { cls: "ad-wb-advanced" });
    if (this.advancedOpen) adv.open = true;
    adv.ontoggle = () => { this.advancedOpen = Boolean(adv.open); };
    const advancedSum = adv.createEl("summary", { cls: "ad-wb-advanced__sum" });
    const advBody = adv.createDiv({ cls: "ad-wb-advanced__body" });
    this._shell = {
      root: contentEl,
      guideEl,
      goalSlot,
      teamSlot,
      advancedEl: adv,
      advancedSum,
      metaSlot: advBody.createDiv({ cls: "ad-slot" }),
      targetSlot: advBody.createDiv({ cls: "ad-slot" }),
      stewardSlot: advBody.createDiv({ cls: "ad-slot" }),
      plannerSlot: advBody.createDiv({ cls: "ad-slot" }),
      draftSlot: contentEl.createDiv({ cls: "ad-slot" }),
      footerSlot: contentEl.createDiv({ cls: "ad-slot" }),
    };
    this.renderFooterSection(this._shell.footerSlot);
    return this._shell;
  }

  _updateAdvancedSummary() {
    if (!this._shell?.advancedSum) return;
    const proj = this.projectName || t("当前库");
    const targetName = this.targetPath ? this.targetPath.split("/").pop() : t("今日日记");
    const stewardName = this.stewardEnabled && this.stewardAgent
      ? (AGENTS[this.stewardAgent]?.short || this.stewardAgent)
      : t("未启用管家");
    patchText(
      this._shell.advancedSum,
      t("更多配置：{project} · 写入 {target} · 管家 {steward}", {
        project: proj,
        target: targetName,
        steward: stewardName,
      }),
    );
  }

  render() {
    const { contentEl } = this;
    const shell = this._ensureShell(contentEl);
    const presets = resolveTeamPresets(resolveKernelContext(this.plugin).host.settings);
    const roles = this.resolvedRoles();
    const agentPool = this.orderedAgents.length ? this.orderedAgents : this.availableAgents;
    const readyCount = this.orderedAgents.filter((id) => !this.uninstalledAgents.has(id)).length;
    const guideText = readyCount === 0
      ? t("未检测到可后台派发的本机客户端（网页版聊天暂不支持自动读取，请先安装桌面端或 CLI，如 Claude Code / DeepSeek Harness）。")
      : readyCount <= 2
        ? t("日常单个问题直接点笔记行尾纸飞机更快；已默认切换为双人分工，适合把大目标拆步协作。")
        : t("日常单个问题直接点笔记行尾纸飞机更快；这里适合把复杂目标拆成多步交给不同 AI 分工。");
    patchText(shell.guideEl, guideText);

    this.renderGoalSection(shell.goalSlot, roles, agentPool, shell.plannerSlot);
    this.renderTeamSection(shell.teamSlot, presets, roles, agentPool, shell.stewardSlot);
    this.renderMetaSection(shell.metaSlot);
    this.renderTargetSection(shell.targetSlot);
    this.renderDraftSection(shell.draftSlot, agentPool);
    this._updateAdvancedSummary();
    if (shell.footerSlot._skipCb) shell.footerSlot._skipCb.checked = this.skipConfirmFirst !== false;
    this.updateActionCounts();
  }

  renderMetaSection(contentEl) {
    const p = this.plugin;
    const { entries: folderEntries, recent: recentEntries } = collectFolderOptions(p.settings, p);
    const folderSig = `${canPickNativeFolder() ? 1 : 0}|${folderEntries.map((e) => `${e.name}:${e.path}`).join(",")}|${recentEntries.map((r) => `${r.name}:${r.path}`).join(",")}`;
    let st = contentEl._metaState;
    if (!st || st.folderSig !== folderSig) {
      contentEl.empty();
      const metaGrid = contentEl.createDiv({ cls: "ad-wb-grid" });
      const projField = metaGrid.createDiv({ cls: "ad-field" });
      projField.createDiv({ cls: "ad-field__label", text: t("项目名称") });
      const projInput = projField.createEl("input", {
        cls: "ad-input",
        attr: { type: "text", placeholder: t("例如：agent-deck"), value: this.projectName },
      });
      const glossaryBtn = projField.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("打开项目术语表"), attr: { type: "button" } });
      glossaryBtn.onclick = async () => {
        const gPath = resolveKernelContext(this.plugin).memory.dreaming?.projectGlossary?.(this.projectName)?.path || defaultProjectGlossaryPath(this.projectName);
        if (!gPath) return;
        try {
          if (!this.app.vault.getAbstractFileByPath(gPath)) {
            const tpl = currentLanguage() === "en"
              ? "# Project Glossary\n\n<!-- Each H2 heading is one term; optional bullets: Aliases, Definition, Source. -->\n"
              : "# 项目术语表\n\n<!-- 每个二级标题是一条术语，可写「别名」「定义」「来源」三个列表项。 -->\n";
            await p.writeVaultFile(gPath, tpl);
          }
          await this.app.workspace.openLinkText(gPath.replace(/\.md$/i, ""), "", false);
        } catch (error) {
          new Notice(t("无法打开项目术语表：{error}", { error: error.message }));
        }
      };
      const correctBtn = projField.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("更正项目术语"), attr: { type: "button" } });
      correctBtn.onclick = () => p.openGlossaryCorrection?.(this.projectName);
      const graphBtn = projField.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("打开项目记忆图谱"), attr: { type: "button" } });
      graphBtn.onclick = async () => {
        await p.openMemoryGraph?.({ project: this.projectName });
        this.close();
      };
      const cwdField = metaGrid.createDiv({ cls: "ad-field" });
      cwdField.createDiv({ cls: "ad-field__label", text: t("工作目录 (cwd)") });
      let folderSel = null;
      if (folderEntries.length || recentEntries.length) {
        folderSel = cwdField.createEl("select", { cls: "ad-input" });
        folderSel.createEl("option", { value: "", text: t("库根目录（不指定项目）") });
        for (const e of folderEntries) folderSel.createEl("option", { value: e.name, text: `${e.name} · ${e.path}` });
        if (recentEntries.length) {
          const grp = folderSel.createEl("optgroup", { attr: { label: t("最近使用过的工作目录") } });
          recentEntries.forEach((r, idx) => grp.createEl("option", { value: `__recent:${idx}`, text: `${r.name} · ${r.path}` }));
        }
        folderSel.onchange = () => {
          let hit = null;
          if (folderSel.value.startsWith("__recent:")) hit = recentEntries[Number(folderSel.value.slice(9))] || null;
          else hit = folderEntries.find((e) => e.name === folderSel.value) || null;
          this.cwd = hit ? hit.path : (p.vaultPath || "");
          if (hit && (!this.projectName || this.projectName === this._lastAutoProject)) {
            this.projectName = hit.name;
            this._lastAutoProject = hit.name;
            const savedByProj = p.settings?.projectTeams?.byProject || {};
            if (savedByProj[this.projectName]) {
              this.presetId = savedByProj[this.projectName];
              this.roleOverrides = {};
            }
            this.syncStewardFromSettings();
          }
          this.render();
        };
      }
      const cwdRow = cwdField.createDiv({ cls: "ad-wb-task__top" });
      const cwdInput = cwdRow.createEl("input", {
        cls: "ad-input ad-input--wide",
        attr: { type: "text", placeholder: p.vaultPath || "", value: this.cwd },
      });
      cwdInput.style.flex = "1";
      if (canPickNativeFolder()) {
        const browseBtn = cwdRow.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("浏览目录…"), attr: { type: "button" } });
        browseBtn.onclick = async () => {
          const picked = await pickNativeFolder(this.cwd || p.vaultPath || "");
          if (!picked) return;
          this.cwd = picked;
          const reg = folderEntries.find((e) => sameFolder(e.path, picked));
          const rec = recentEntries.find((r) => sameFolder(r.path, picked));
          const name = reg?.name || rec?.name || picked.split("/").pop() || "";
          if (name && (!this.projectName || this.projectName === this._lastAutoProject)) {
            this.projectName = name;
            this._lastAutoProject = name;
          }
          this.render();
        };
      }
      cwdInput.oninput = () => {
        this.cwd = cwdInput.value;
        if (folderSel) {
          const regMatch = folderEntries.find((e) => sameFolder(e.path, this.cwd));
          const recIdx = !regMatch ? recentEntries.findIndex((r) => sameFolder(r.path, this.cwd)) : -1;
          folderSel.value = regMatch ? regMatch.name : (recIdx >= 0 ? `__recent:${recIdx}` : "");
        }
        this.updateActionCounts();
      };
      projInput.oninput = () => {
        correctBtn.disabled = glossaryBtn.disabled = !defaultProjectGlossaryPath(projInput.value);
        this.projectName = projInput.value.trim();
        graphBtn.disabled = !this.projectName;
        const folder = projectFolderForName(p.settings, this.projectName);
        if (folder && (!this.cwd || sameFolder(this.cwd, p.vaultPath))) {
          this.cwd = folder;
          cwdInput.value = folder;
          if (folderSel) folderSel.value = folderEntries.find((e) => sameFolder(e.path, folder))?.name || "";
          this.updateActionCounts();
        }
      };
      st = contentEl._metaState = { folderSig, projInput, cwdInput, folderSel, glossaryBtn, correctBtn, graphBtn };
    }
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    if (activeEl !== st.projInput && st.projInput.value !== this.projectName) st.projInput.value = this.projectName;
    if (activeEl !== st.cwdInput && st.cwdInput.value !== this.cwd) st.cwdInput.value = this.cwd;
    st.glossaryBtn.disabled = st.correctBtn.disabled = !defaultProjectGlossaryPath(this.projectName);
    st.graphBtn.disabled = !this.projectName;
    if (st.folderSel) {
      const regMatch = folderEntries.find((e) => sameFolder(e.path, this.cwd));
      const recIdx = !regMatch ? recentEntries.findIndex((r) => sameFolder(r.path, this.cwd)) : -1;
      st.folderSel.value = regMatch ? regMatch.name : (recIdx >= 0 ? `__recent:${recIdx}` : "");
    }
  }

  renderTargetSection(contentEl) {
    const activeFile = this.app?.workspace?.getActiveFile?.();
    const sig = `${this.targetLine}|${this.targetPath}|${activeFile?.path || ""}`;
    if (contentEl._adSig === sig && contentEl.children?.length) return;
    contentEl._adSig = sig;
    contentEl.empty();
    const p = this.plugin;
    if (this.targetLine >= 0 && this.targetPath) {
      const targetMeta = contentEl.createDiv({ cls: "ad-hint ad-wb-target" });
      targetMeta.textContent = t("写入位置：{path} 第 {line} 行下方（自动启用分形看板）", { path: this.targetPath, line: this.targetLine + 1 });
      return;
    }
    const targetField = contentEl.createDiv({ cls: "ad-field" });
    targetField.createDiv({ cls: "ad-field__label", text: t("写入目标笔记") });
    const targetRow = targetField.createDiv({ cls: "ad-wb-task__top" });
    const targetInput = targetRow.createEl("input", {
      cls: "ad-input ad-wb-task__title",
      attr: { type: "text", placeholder: t("留空则写入今日日记"), value: this.targetPath },
    });
    targetInput.oninput = () => { this.targetPath = targetInput.value.trim(); };
    const todayBtn = targetRow.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("今日日记"), attr: { type: "button" } });
    todayBtn.onclick = () => {
      this.targetPath = journalPath(this.app, p.settings);
      this.render();
    };
    if (activeFile?.extension === "md" && activeFile.path !== this.targetPath) {
      const curBtn = targetRow.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("当前笔记"), attr: { type: "button" } });
      curBtn.onclick = () => {
        this.targetPath = activeFile.path;
        this.render();
      };
    }
  }

  renderTeamSection(contentEl, presets, roles, agentPool, stewardSlot = null) {
    const teamSig = `${this.presetId}|${this.stewardEnabled ? 1 : 0}|${this.stewardAgent}|${this.stewardAutoContinue ? 1 : 0}|${roles.map((r) => `${r.id}:${r.agent}:${r.fallbackFrom || ""}`).join(",")}|${agentPool.join(",")}`;
    if (contentEl._adSig === teamSig && contentEl.children?.length) return;
    contentEl._adSig = teamSig;
    contentEl.empty();
    if (stewardSlot) stewardSlot.empty();
    const teamField = contentEl.createDiv({ cls: "ad-field" });
    teamField.createDiv({ cls: "ad-field__label", text: t("Agent 协作小队预设") });
    const presetRow = teamField.createDiv({ cls: "ad-wb-presets" });
    for (const preset of presets) {
      const btn = presetRow.createEl("button", {
        cls: `ad-chip${preset.id === this.presetId ? " is-on" : ""}`,
        text: preset.name,
        attr: { type: "button", title: preset.desc },
      });
      btn.onclick = () => {
        this.presetId = preset.id;
        this.roleOverrides = {};
        this.syncStewardFromSettings();
        if (this.planSource === "template" && !this._draftEdited && this.subtasks.length) {
          this.applyFallbackPlan();
        }
        this.render();
      };
    }

    const roleList = teamField.createDiv({ cls: "ad-wb-roles" });
    for (const role of roles) {
      const row = roleList.createDiv({ cls: "ad-wb-role" });
      const info = row.createDiv({ cls: "ad-wb-role__info" });
      info.createDiv({ cls: "ad-wb-role__name", text: role.label });
      info.createDiv({ cls: "ad-wb-role__hint", text: role.hint });

      const selWrap = row.createDiv({ cls: "ad-wb-role__pick" });
      agentIcon(selWrap.createSpan({ cls: "ad-glyph" }), role.agent);
      const sel = selWrap.createEl("select", { cls: "ad-input ad-wb-select" });
      for (const id of agentPool) {
        sel.createEl("option", { text: this.agentOptionLabel(id), attr: { value: id } });
      }
      sel.value = role.agent;
      sel.onchange = () => {
        const nextAgent = sel.value;
        this.roleOverrides[role.id] = nextAgent;
        for (const item of this.subtasks) {
          if (item && !item._manualAgent && (item.roleId === role.id || item.role === role.label)) {
            item.agent = nextAgent;
            item.destination = this.teamDestination(nextAgent);
          }
        }
        this.saveTeamPreference();
        this.render();
      };
    }

    if (roles.some((r) => r.fallbackFrom)) {
      const assignedNames = [...new Set(roles.map((r) => AGENTS[r.agent]?.short || r.agent))].join("、");
      teamField.createDiv({
        cls: "ad-hint",
        text: t("已自动分配给当前可用 Agent：{agents}", { agents: assignedNames }),
      });
    }

    const stewardHost = stewardSlot || teamField;
    const stewardBox = stewardHost.createDiv({ cls: "ad-wb-steward" });
    const stewardTop = stewardBox.createDiv({ cls: "ad-wb-steward__top" });
    const stewardToggle = stewardTop.createEl("label", { cls: "ad-wb-steward__check" });
    const stewardCb = stewardToggle.createEl("input", { attr: { type: "checkbox" } });
    stewardCb.checked = this.stewardEnabled !== false;
    stewardCb.onchange = () => {
      this.stewardEnabled = stewardCb.checked;
      this.saveTeamPreference();
      this.render();
    };
    stewardToggle.createSpan({
      cls: "ad-wb-role__name",
      text: t("管家 Agent（队员全部完成后自动汇总并继续推进）"),
    });

    const stewardPick = stewardTop.createDiv({ cls: "ad-wb-role__pick" });
    const activeSteward = agentPool.includes(this.stewardAgent)
      ? this.stewardAgent
      : (agentPool[0] || "claude");
    agentIcon(stewardPick.createSpan({ cls: "ad-glyph" }), activeSteward);
    const stewardSel = stewardPick.createEl("select", { cls: "ad-input ad-wb-select" });
    for (const id of agentPool) {
      stewardSel.createEl("option", { text: this.agentOptionLabel(id), attr: { value: id } });
    }
    stewardSel.value = activeSteward;
    stewardSel.disabled = !this.stewardEnabled;
    stewardSel.onchange = () => {
      this.stewardAgent = stewardSel.value;
      this.saveTeamPreference();
      this.render();
    };

    if (this.stewardEnabled) {
      const stewardSub = stewardBox.createDiv({ cls: "ad-wb-steward__sub" });
      const autoLabel = stewardSub.createEl("label", { cls: "ad-wb-steward__check" });
      const autoCb = autoLabel.createEl("input", { attr: { type: "checkbox" } });
      autoCb.checked = this.stewardAutoContinue === true;
      autoCb.onchange = () => {
        this.stewardAutoContinue = autoCb.checked;
        this.saveTeamPreference();
      };
      autoLabel.createSpan({
        cls: "ad-wb-role__hint",
        text: t("自动续派管家生成的后续 TODO（最多 2 轮）"),
      });
    }
  }

  renderGoalSection(contentEl, roles, agentPool, externalPlannerSlot = null) {
    let st = contentEl._goalState;
    if (!st) {
      contentEl.empty();
      const goalField = contentEl.createDiv({ cls: "ad-field" });
      goalField.createDiv({ cls: "ad-field__label", text: t("项目目标 / 待拆解任务") });
      const goalArea = goalField.createEl("textarea", {
        cls: "ad-textarea",
        attr: { rows: "3", placeholder: t("描述这一阶段要推进的目标，或直接贴入多行要点…") },
      });
      goalArea.oninput = () => { this.goal = goalArea.value; };
      goalArea.addEventListener("keydown", (e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter" && !this.planning && !this.dispatching) {
          e.preventDefault();
          this.runCopilotPlan();
        }
      });

      const planBar = goalField.createDiv({ cls: "ad-wb-planbar" });
      const aiBtn = planBar.createEl("button", {
        cls: "ad-btn ad-btn--cta",
        attr: { type: "button", title: "⌘Enter / Ctrl+Enter" },
      });
      setLucide(aiBtn.createSpan({ cls: "ad-btn__icon" }), "sparkles");
      const aiLabel = aiBtn.createSpan();
      aiBtn.onclick = () => this.runCopilotPlan();

      const quickBtn = planBar.createEl("button", {
        cls: "ad-btn ad-btn--ghost",
        text: t("按小队快速拆分"),
        attr: { type: "button" },
      });
      quickBtn.onclick = () => { this.applyFallbackPlan(); this.render(); };

      const addBtn = planBar.createEl("button", {
        cls: "ad-btn ad-btn--ghost",
        text: t("+ 添加子任务"),
        attr: { type: "button" },
      });
      addBtn.onclick = () => {
        const curRoles = st.roles;
        const curPool = st.agentPool;
        const fallbackAgent = curRoles[0]?.agent || curPool[0] || "claude";
        this.subtasks.push({
          checked: true,
          title: "",
          role: t("新增任务"),
          agent: fallbackAgent,
          stage: 1,
          destination: this.teamDestination(fallbackAgent),
          detail: "",
        });
        this.render();
      };

      const plannerSlot = externalPlannerSlot || planBar.createDiv({ cls: "ad-slot" });
      st = contentEl._goalState = { goalArea, aiBtn, aiLabel, quickBtn, addBtn, plannerSlot, roles, agentPool, plannerSig: "" };
    }
    st.roles = roles;
    st.agentPool = agentPool;
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    if (activeEl !== st.goalArea && st.goalArea.value !== this.goal) st.goalArea.value = this.goal;
    patchText(st.aiLabel, this.planning ? t("正在拆解任务…") : t("AI 副驾拆解并配队"));
    st.aiBtn.disabled = this.planning || this.dispatching;
    st.quickBtn.disabled = this.planning || this.dispatching;
    st.addBtn.disabled = this.dispatching;

    const pSig = `${this.plannerProvider}|${this.planning ? 1 : 0}|${this.dispatching ? 1 : 0}|${this.plannerOptions.map((o) => `${o.id}:${o.label}`).join(",")}`;
    if (st.plannerSig !== pSig) {
      st.plannerSig = pSig;
      st.plannerSlot.empty();
      if (this.plannerOptions.length > 1) {
        const plannerWrap = st.plannerSlot.createDiv({ cls: "ad-wb-planner" });
        plannerWrap.createSpan({ cls: "ad-wb-role__hint", text: t("拆解模型") });
        const planSel = plannerWrap.createEl("select", { cls: "ad-input ad-wb-select" });
        for (const opt of this.plannerOptions) {
          planSel.createEl("option", { text: opt.label, attr: { value: opt.id } });
        }
        planSel.value = this.plannerProvider;
        planSel.disabled = this.planning || this.dispatching;
        planSel.onchange = () => {
          this.plannerProvider = planSel.value;
          this.saveTeamPreference();
        };
      }
    }
  }

  _fillSubtaskRow(row, item, agentPool) {
    row._item = item;
    const fillInner = () => {
      row.empty();
      const curItem = row._item;
      const top = row.createDiv({ cls: "ad-wb-task__top" });

      const cb = top.createEl("input", { attr: { type: "checkbox" } });
      cb.checked = curItem.checked !== false;
      cb.onchange = () => { row._item.checked = cb.checked; this.updateActionCounts(); };

      const titleIn = top.createEl("input", {
        cls: "ad-input ad-wb-task__title",
        attr: { type: "text", placeholder: t("子任务标题"), value: curItem.title || "" },
      });
      titleIn.oninput = () => {
        row._item.title = titleIn.value;
        this._draftEdited = true;
        this.updateActionCounts();
      };

      const delBtn = top.createEl("button", { cls: "ad-linkbtn", text: "×", attr: { type: "button", title: t("移除") } });
      delBtn.onclick = () => {
        this._draftEdited = true;
        const pos = this.subtasks.indexOf(row._item);
        if (pos >= 0) this.subtasks.splice(pos, 1);
        this.render();
      };

      const metaRow = row.createDiv({ cls: "ad-wb-task__meta" });
      const agentSel = metaRow.createEl("select", { cls: "ad-input ad-wb-select" });
      for (const id of agentPool) {
        agentSel.createEl("option", { text: this.agentOptionLabel(id), attr: { value: id } });
      }
      agentSel.value = agentPool.includes(curItem.agent) ? curItem.agent : (agentPool[0] || "claude");
      agentSel.onchange = () => {
        row._item._manualAgent = true;
        this._draftEdited = true;
        row._item.agent = agentSel.value;
        row._item.destination = this.teamDestination(row._item.agent);
        this.render();
      };

      const stageSel = metaRow.createEl("select", { cls: "ad-input ad-wb-select ad-wb-stage" });
      for (const n of [1, 2, 3]) {
        stageSel.createEl("option", { text: t("第 {n} 批", { n }), attr: { value: String(n) } });
      }
      stageSel.value = String(Math.min(3, Math.max(1, Number(curItem.stage) || 1)));
      stageSel.onchange = () => {
        this._draftEdited = true;
        row._item.stage = Number(stageSel.value) || 1;
        this.updateActionCounts();
      };

      const destSel = metaRow.createEl("select", { cls: "ad-input ad-wb-select" });
      const destOpts = destinations(curItem.agent);
      for (const d of destOpts) destSel.createEl("option", { text: d.label, attr: { value: d.id } });
      destSel.value = destOpts.some((d) => d.id === curItem.destination) ? curItem.destination : (destOpts[0]?.id || "background");
      destSel.onchange = () => { row._item.destination = destSel.value; };

      const detailIn = row.createEl("input", {
        cls: "ad-input ad-wb-task__detail",
        attr: { type: "text", placeholder: t("补充要求或验收标准（可选）"), value: curItem.detail || "" },
      });
      detailIn.oninput = () => {
        row._item.detail = detailIn.value;
        this._draftEdited = true;
        this.updateActionCounts();
      };
      row._refs = { cb, titleIn, agentSel, stageSel, destSel, detailIn, poolKey: agentPool.join(",") };
    };

    if (!row._refs || row._refs.poolKey !== agentPool.join(",")) {
      fillInner();
      return;
    }
    const r = row._refs;
    const activeEl = typeof document !== "undefined" ? document.activeElement : null;
    r.cb.checked = item.checked !== false;
    if (activeEl !== r.titleIn && r.titleIn.value !== (item.title || "")) r.titleIn.value = item.title || "";
    if (activeEl !== r.detailIn && r.detailIn.value !== (item.detail || "")) r.detailIn.value = item.detail || "";
    r.agentSel.value = agentPool.includes(item.agent) ? item.agent : (agentPool[0] || "claude");
    r.stageSel.value = String(Math.min(3, Math.max(1, Number(item.stage) || 1)));
    const destOpts = destinations(item.agent);
    const destKey = destOpts.map((d) => `${d.id}:${d.label}`).join(",");
    if (r.destKey !== destKey) {
      r.destKey = destKey;
      r.destSel.empty();
      for (const d of destOpts) r.destSel.createEl("option", { text: d.label, attr: { value: d.id } });
    }
    r.destSel.value = destOpts.some((d) => d.id === item.destination) ? item.destination : (destOpts[0]?.id || "background");
  }

  renderDraftSection(contentEl, agentPool) {
    let st = contentEl._draftState;
    if (!st) {
      contentEl.empty();
      const draftField = contentEl.createDiv({ cls: "ad-field" });
      const draftHead = draftField.createDiv({ cls: "ad-wb-drafthead" });
      this._draftCountEl = draftHead.createDiv({ cls: "ad-field__label" });
      const badgeEl = draftHead.createSpan({ cls: "ad-wb-badge" });
      const emptyHint = draftField.createDiv({ cls: "ad-hint", text: t("输入目标后点击「AI 副驾拆解并配队」或「按小队快速拆分」生成子任务草案。") });
      const list = draftField.createDiv({ cls: "ad-wb-tasks" });

      this._conflictHintEl = draftField.createDiv({ cls: "ad-wb-banner" });
      this._conflictHintEl.hidden = true;
      this._conflictTextEl = this._conflictHintEl.createSpan({ cls: "ad-wb-banner__text" });
      this._staggerBtn = this._conflictHintEl.createEl("button", {
        cls: "ad-btn ad-btn--ghost ad-wb-inlinebtn",
        text: t("一键错峰排批"),
        attr: { type: "button" },
      });
      this._staggerBtn.hidden = true;
      this._staggerBtn.onclick = () => {
        const res = staggerConflictingStages(this.subtasks);
        this.subtasks = res.subtasks;
        if (res.movedCount) {
          this._draftEdited = true;
          new Notice(t("已将 {n} 条同文件冲突子任务自动错开至下一批", { n: res.movedCount }));
        }
        this.render();
      };

      this._preflightEl = draftField.createDiv({ cls: "ad-wb-banner is-warn" });
      this._preflightEl.hidden = true;
      this._preflightTextEl = this._preflightEl.createSpan({ cls: "ad-wb-banner__text" });
      this._swapAgentBtn = this._preflightEl.createEl("button", {
        cls: "ad-btn ad-btn--ghost ad-wb-inlinebtn",
        text: t("一键替换为可用 Agent"),
        attr: { type: "button" },
      });
      this._swapAgentBtn.hidden = true;
      this._swapAgentBtn.onclick = () => {
        const pool = this.orderedAgents.length ? this.orderedAgents : this.availableAgents;
        const healthy = pool.filter((id) => !this.uninstalledAgents.has(id) && !this.limitAgents.has(id));
        if (!healthy.length) return;
        let cursor = 0;
        let swapped = 0;
        for (const item of this.subtasks) {
          if (!item || item.checked === false) continue;
          if (this.uninstalledAgents.has(item.agent) || this.limitAgents.has(item.agent)) {
            const next = healthy[cursor % healthy.length];
            cursor += 1;
            item.agent = next;
            item.destination = this.teamDestination(next);
            swapped += 1;
          }
        }
        if (swapped) {
          this._draftEdited = true;
          new Notice(t("已为 {n} 条子任务切换为可用 Agent", { n: swapped }));
        }
        this.render();
      };
      st = contentEl._draftState = { badgeEl, emptyHint, list };
    }

    st.badgeEl.hidden = !this.planSource;
    if (this.planSource) {
      st.badgeEl.className = `ad-wb-badge is-${this.planSource}`;
      patchText(st.badgeEl, this.planSource === "ai" ? t("AI 拆解") : t("模板拆分"));
    }
    st.emptyHint.hidden = this.subtasks.length > 0;
    reconcileKeyed(st.list, this.subtasks, {
      keyOf: (item) => item._key || (item._key = `st-${++this._subtaskSeq}`),
      create: (item) => {
        const row = st.list.createDiv({ cls: "ad-wb-task" });
        this._fillSubtaskRow(row, item, agentPool);
        return row;
      },
      update: (row, item) => this._fillSubtaskRow(row, item, agentPool),
    });
  }

  renderFooterSection(contentEl) {
    const foot = contentEl.createDiv({ cls: "ad-modalfoot ad-wb-foot" });
    const skipWrap = foot.createEl("label", { cls: "ad-wb-steward__check ad-wb-footopt" });
    const skipCb = skipWrap.createEl("input", { attr: { type: "checkbox" } });
    skipCb.checked = this.skipConfirmFirst !== false;
    contentEl._skipCb = skipCb;
    skipCb.onchange = () => {
      this.skipConfirmFirst = skipCb.checked;
      this.saveTeamPreference();
    };
    skipWrap.createSpan({
      cls: "ad-wb-role__hint",
      text: t("队员直接执行（跳过首轮反问确认，减少多轮中断）"),
    });

    const footBtns = foot.createDiv({ cls: "ad-btnrow" });
    const cancel = footBtns.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("取消"), attr: { type: "button" } });
    cancel.onclick = () => this.close();

    this._saveOnlyBtn = footBtns.createEl("button", { cls: "ad-btn ad-btn--ghost", text: t("仅写入 Markdown"), attr: { type: "button" } });
    this._saveOnlyBtn.onclick = () => this.commitTasks({ dispatch: false });

    this._goBtn = footBtns.createEl("button", { cls: "ad-btn ad-btn--cta", attr: { type: "button" } });
    setLucide(this._goBtn.createSpan({ cls: "ad-btn__icon" }), "send");
    this._goBtnLabel = this._goBtn.createSpan();
    this._goBtn.onclick = () => this.commitTasks({ dispatch: true });
  }

  onClose() {
    this._closed = true;
    this._shell = null;
    this.contentEl.empty();
  }
}
