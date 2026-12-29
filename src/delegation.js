// Agent Deck — delegation coordinator & runner orchestrator.
import fs from "fs";
import path from "path";
import os from "os";
import { randomUUID } from "crypto";
import { AGENTS, DEFAULTS, truncate, journalPath, defaultModelFor, isDelegatedSession } from "./constants.js";
import * as J from "./journal/index.js";
import { readScheduledClaim } from "./scheduled-delegation.js";
import { setAmbientSession } from "./staged-queue.js";
import { payloadName as buildPayloadName } from "./delegation-payload.js";
import { destinations } from "./workflow.js";
import { folderExists, normalizeProjectFolder, projectFolderForName, resolveDispatchFolder, sameFolder, suggestProjectForTask } from "./projects/folders.js";
import { TERMINAL_REGISTRY, TERMINAL_NAME, getTerminalOptions, pickTerminal, openTerminal, cliProcess, focusCliSession } from "./terminals.js";
import { RunTrace } from "./trace.js";
import { mentionOptions, mentionTrigger } from "./task-mentions.js";
import { hasAgentCapability, getAgentCapability, canContinueInApp, canAgentReadLocalFiles } from "./agent-registry.js";
import { runHandoffDispatch } from "./teleagent-dispatch.js";
import { dispatchTeleagentLinux } from "./teleagent-dispatch-linux.js";
import { openExternal, openExternalAsync } from "./host/host-bridge.js";
import {
  ancestorLines, withContext, freshTaskText, stripInternalIdentifiers,
  buildDelegationPayload, buildPromptFromContext, createDelegationRunner, HarnessPipeline,
} from "./harness.js";
import {
  AGENT_APPS, isCodexDesktop, isCliSession, sessionDeepLink, openAgentApp,
  copyText, openSession, shellQuote, psSingleQuote, buildWindowsPowerShellLauncher,
} from "./session-launcher.js";
import {
  findAgentBinary, resolveInstalledAgentBinary, resolveWindowsTerminalCli, canRunInBackground,
  findDshBinary, findAgyBinary, findOpenCodeBinary, findQoderBinary,
  findWorkbuddyBinary, findHermesCliBinary, findClaudeBinary,
  findTrustedDir, findCodexTrustedDir, findInPathDirs, resolveLoginShellPath, cleanEnv,
} from "./agent-binaries.js";
import { AcpRunner } from "./acp-runner.js";
import {
  resolveCliModel, codexCliArgs, resolveDshModel, dshEffort,
  acpModels, dshModels, qoderPermissionArgs, fetchAgyCliModels, getRunnerClasses, registerRunnerClass,
} from "./delegation-runners.js";
import {
  BULLET_RE, LINK_RE, RESULT_RE, STATUS_RE,
  blockAt, paragraphBlock, delegationText, blockTitle, hasLink, findLink, statusOf, markDelegated, linkLine,
  findDraftLink, detectRepoRuleFiles, validateExplicitCwd, resolveValidatedDispatchTarget,
  renderDelegationSkillPreview, buildMemoryToolHint, enrichDelegationPrompt,
  readDelegationDraft, writeDelegationPayload,
} from "./delegation-payload.js";
import {
  recordDeliveredJobMemories, handleDelegatorSession, writeDelegationLink,
  handleDelegatorDone, handleDelegatorError, removeDelegationLink,
  writeDelegationBackgroundResult, writeDelegationResult, captureDelegationQuestion,
} from "./delegation-writeback.js";
import { t } from "./i18n.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";

export { CONFIRM_FIRST } from "./constants.js";
export {
  BULLET_RE, LINK_RE, RESULT_RE, STATUS_RE,
  blockAt, paragraphBlock, delegationText, blockTitle, hasLink, findLink, statusOf, markDelegated, linkLine,
  findDraftLink, detectRepoRuleFiles,
  openExternal, openExternalAsync,
  TERMINAL_REGISTRY, TERMINAL_NAME, getTerminalOptions, pickTerminal, openTerminal, cliProcess, focusCliSession,
  ancestorLines, withContext, freshTaskText, stripInternalIdentifiers,
  findAgentBinary, findDshBinary, findAgyBinary, findOpenCodeBinary, findQoderBinary,
  findWorkbuddyBinary, findHermesCliBinary, findClaudeBinary, findTrustedDir, findCodexTrustedDir,
  findInPathDirs, resolveLoginShellPath, cleanEnv,
  resolveCliModel, codexCliArgs, resolveDshModel, dshEffort, acpModels, dshModels, qoderPermissionArgs, registerRunnerClass,
  AGENT_APPS, isCodexDesktop, isCliSession, sessionDeepLink, openAgentApp, copyText, openSession, psSingleQuote, buildWindowsPowerShellLauncher,
};

const fsp = fs.promises;

export class Delegator {
  constructor(plugin) {
    this.plugin = plugin;
    this.jobs = resolveKernelContext(plugin).delegation.jobs;
    this.runners = new Map();
    this.harness = new HarnessPipeline();
    this.settings = resolveKernelContext(plugin).host.settings;
    this.vaultPath = resolveKernelContext(plugin).host.vaultPath;
  }

  async resolveBlockContext(opts, missingBlockMsg) {
    const file = opts.file;
    if (!file) throw new Error(t("没有当前笔记"));
    const lines = opts.lines || (await resolveKernelContext(this.plugin).host.readNote(file.path)).split(/\r?\n/);
    const block = opts.block || blockAt(lines, opts.line);
    if (!block) throw new Error(missingBlockMsg);
    if (!opts.newSession && hasLink(lines, block) >= 0) throw new Error(t("这一块下面已经有 🔗 了；要重发先删掉那一行"));
    const title = blockTitle(block, mentionTrigger(this.plugin)) || "Agent Deck task";
    const name = truncate(title, this.C.nameMax || 56);
    const effectiveEntryMap = typeof opts?.entryMapMode === "boolean"
      ? opts.entryMapMode
      : (opts?.agent ? canAgentReadLocalFiles(opts.agent, opts.destination || "") : false);
    const payload = await buildDelegationPayload({
      plugin: this.plugin, file, lines, block, opts: { ...opts, entryMapMode: effectiveEntryMap },
    });
    return { file, lines, block, title, name, opts, ...payload };
  }

  skillCardPreview(resolved, draft = "") { return renderDelegationSkillPreview(this, resolved, draft); }
  memoryToolHint(opts) { return buildMemoryToolHint(this, opts); }
  enrichPrompt(resolved, skillRaw = "", opts = {}) { return enrichDelegationPrompt(this, resolved, skillRaw, opts); }
  async readLinkedDraft({ lines, block }) {
    const p = findDraftLink(lines, block, this.settings, resolveKernelContext(this.plugin).host.app?.vault);
    return p ? await this.readDraft(p, null, { consume: false }) : null;
  }
  async enrichDispatchDraft(resolved, draft) {
    if (!draft) return this.enrichPrompt(resolved);
    resolved.prompt = draft.body;
    return this.enrichPrompt(resolved, draft.raw, { useRawPrompt: true });
  }
  async archiveDispatchDraft(resolved, draft) {
    const sent = await this.readDraft(draft.path, resolved, { expectedRaw: draft.raw, sentBody: resolved.prompt });
    if (!sent) throw new Error(t("派发草稿已变化，请重新确认后发送"));
    return sent;
  }
  async payloadSnapshot(resolved, draft, agent, meta = {}) {
    if (!draft) await this.enrichPrompt(resolved);
    if (draft) return draft;
    const needsSnapshot = Boolean(
      meta.force
      || this.C.saveDispatchSnapshot === true
      || String(resolved?.prompt || "").length > 12000,
    );
    if (!needsSnapshot) return null;
    return await this.writeTaskPayload(resolved, agent, { ...meta, attachLink: Boolean(meta.attachLink) });
  }
  readDraft(draftPath, resolved, opts) { return readDelegationDraft(this, draftPath, resolved, opts); }
  payloadName(opts) { return buildPayloadName(opts); }
  writeTaskPayload(resolved, agent, opts) { return writeDelegationPayload(this, resolved, agent, opts); }

  buildJobBase({ agent, name, opts, lines, block, question, prompt, ...extra }) {
    return {
      id: `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
      agent, name, destination: opts.destination, newSession: !!opts.newSession,
      ...(opts.scheduledAt ? { scheduledAt: opts.scheduledAt } : {}),
      blockId: J.blockIdOf(lines[block.start]), path: opts.file.path, line: block.start, lineText: lines[block.start],
      question, blockText: block.text.slice(0, 6000), prompt: prompt.slice(0, 12000), originalLine: lines[block.start],
      startedAt: Date.now(), state: "starting", sessionId: "", linkWritten: false, resultWritten: false, ...extra,
    };
  }

  refreshSettings() { this.settings = resolveKernelContext(this.plugin).host.settings; this.vaultPath = resolveKernelContext(this.plugin).host.vaultPath; }
  notice(text, ms) { resolveKernelContext(this.plugin).host.notice(text, ms); }
  notify({ title, body }) { resolveKernelContext(this.plugin).host.notice(`${title}\n${body}`, 12000); }
  copyText(text) { return copyText(text); }
  openAgentApp(agent) { return openAgentApp(agent); }
  openTerminal(...args) { return openTerminal(...args); }
  get C() { return this.settings.delegate || DEFAULTS.delegate; }
  defaultModel(agent) { return defaultModelFor(this.settings, agent); }

  async delegate(opts) {
    if (resolveKernelContext(this.plugin).host.isMobile || /** @type {string} */ (process.platform) === "mobile") throw new Error(t("当前为平板/移动端伴生模式：笔记视图、状态切换、看板与待派发队列可正常使用，本地 AI 扫描与终端派发请在桌面端执行"));
    this.refreshSettings();
    opts = mentionOptions(this.plugin, opts);
    if (opts.destination && !destinations(opts.agent).some(o => o.id === opts.destination)) throw new Error(t("此 Agent 不支持所选工作位置"));
    if (opts.destination === "terminal" || (opts.agent === "codex" && !opts.destination && this.C.codex?.transport === "terminal")) return this.handoffCli(opts);
    const wantsDesktopHandoff = opts.destination === "desktop" && (opts.agent === "qoder" || hasAgentCapability(opts.agent, "handoffFallback"));
    if (!hasAgentCapability(opts.agent, "delegate") || wantsDesktopHandoff) return this._performHandoff(opts);
    if (!canRunInBackground(opts.agent, this.C[opts.agent]?.path || "")) {
      if (opts.scheduledAt) throw new Error(t("预约派发需要可用的后台 Agent"));
      return this._performHandoff(opts);
    }
    const agent = opts.agent;
    const validExplicitCwd = validateExplicitCwd(opts.cwd);
    const trace = new RunTrace({ agent, traceDir: opts.traceDir });
    const ctxSpan = trace.startSpan("context.resolve");
    /** @type {any} */
    let resolved = await this.resolveBlockContext(opts, t("光标要放在一个列表项里"));
    trace.endSpan(ctxSpan, "ok", { linkCount: resolved.bundle?.stats?.linkCount || 0 });
    let { target, projectName, cwd, autoProject } = resolveValidatedDispatchTarget(this, { agent, opts, resolved, validExplicitCwd });
    const journalToday = (() => { try { return journalPath(resolveKernelContext(this.plugin).host.app, this.settings); } catch { return ""; } })();
    const noteDispatch = !!resolved.file?.path && resolved.file.path !== journalToday;
    let suggest = null;
    if (!opts.fromDialog && !opts.explicitVault) {
      const seen = (/** @type {any} */ (this)._projectHinted ||= new Set());
      suggest = suggestProjectForTask({
        settings: this.settings, recent: resolveKernelContext(this.plugin).delegation.projectFolderSuggestions?.(8) || [],
        notePath: resolved.file?.path || "", contextLines: ancestorLines(resolved.lines, resolved.block.start), blockText: resolved.block.text,
      });
      if (suggest && seen.has(suggest.name)) suggest = null;
      else if (suggest) seen.add(suggest.name);
    }
    const conflict = !opts.fromDialog && !opts.explicitVault && autoProject && suggest && !sameFolder(suggest.path, cwd);
    if (conflict) {
      cwd = this.vaultPath;
      projectName = "";
      autoProject = null;
      resolved = await this.resolveBlockContext({ ...opts, lines: resolved.lines, block: resolved.block, memoryProjectName: "" }, t("光标要放在一个列表项里"));
    }
    let draft = await this.readLinkedDraft(resolved);
    if (draft?.cwd && !validExplicitCwd && !opts.explicitVault && folderExists(draft.cwd)) {
      cwd = draft.cwd;
      projectName = draft.project || projectName || path.basename(draft.cwd);
    }
    resolved.projectName = projectName;
    resolved.cwd = cwd;
    if (draft) {
      await this.enrichDispatchDraft(resolved, draft);
      draft = await this.archiveDispatchDraft(resolved, draft);
    }
    const snapSpan = trace.startSpan("payload.snapshot");
    const payload = await this.payloadSnapshot(resolved, draft, agent, { cwd, project: projectName });
    trace.endSpan(snapSpan, "ok", { hasPayload: Boolean(payload) });
    if (payload) {
      const source = resolved.prompt;
      const lead = payload.draft
        ? `${t("本次任务按这份已确认的草稿执行：")}\`${payload.abs}\``
        : `${t("本次任务的完整载荷（含上下文与来源）：")}\`${payload.abs}\``;
      resolved.prompt = `${lead}\n${t("下面是被截断的摘要；两者冲突时以文件为准。")}\n\n${source}`;
      if (resolved.bundle?.stats) resolved.bundle.stats.injectedChars = resolved.prompt.length;
    }
    const requestedModel = opts.model !== undefined ? opts.model : this.defaultModel(agent);
    /** @type {Record<string, any>} */
    const job = this.buildJobBase({
      agent, name: resolved.name, opts: { ...opts, file: resolved.file }, lines: resolved.lines, block: resolved.block,
      question: resolved.question, prompt: resolved.prompt,
      model: agent === "codex" ? resolveCliModel(this.plugin, agent, requestedModel) : requestedModel,
      effort: opts.effort || this.C[agent]?.effort,
      permission: opts.permission || (hasAgentCapability(agent, "permissionControl") ? (this.C[agent]?.permission || "auto") : ""),
      cwd, project: projectName, noteDispatch, ...(opts.ambient ? { ambient: true } : {}),
    });
    if (opts.ambient) setAmbientSession(this.settings, job.id, true);
    if (payload) { job.payloadPath = payload.path; job.payloadHash = payload.hash; }
    if (resolved.bundle?.stats) {
      job.contextStats = { ...resolved.bundle.stats };
      if (draft) Object.assign(job.contextStats, { memoryIds: [], memoryCount: 0 });
    }
    job.traceId = trace.traceId;
    trace.jobId = job.id;
    trace.project = projectName;
    trace.contextStats = job.contextStats || null;
    const hookPayload = { opts, resolved, job, prompt: resolved.prompt, name: resolved.name };
    await this.harness.run("beforeDelegate", hookPayload);
    if (opts.scheduledClaim && !await readScheduledClaim(this.plugin, opts.file, opts.scheduledClaim)) return;
    if (requestedModel && requestedModel !== `${agent}-default` && this.settings?.models) {
      const counts = (this.settings.models.callCounts ||= {});
      counts[requestedModel] = (counts[requestedModel] || 0) + 1;
    }
    this.jobs[job.id] = job;
    resolveKernelContext(this.plugin).tracking.saveJobs();
    resolveKernelContext(this.plugin).ui.refreshUI();
    const baseNotice = autoProject
      ? t("🛫 正在委派给 {agent}：{name}（项目 {project}）", { agent: AGENTS[agent]?.name || agent, name: hookPayload.name, project: autoProject.name })
      : t("🛫 正在委派给 {agent}：{name}", { agent: AGENTS[agent]?.name || agent, name: hookPayload.name });
    const hintNotice = conflict
      ? t("任务提到「{name}」，但笔记路径指向「{path}」；这次按库根派发，在委派对话框里选一次即可记住。", { name: suggest.candidate || suggest.name, path: target.auto?.name || "" })
      : suggest
        ? t("这条笔记提到「{name}」，还没登记目录；在委派对话框里选一次即可记住。", { name: suggest.candidate || suggest.name })
        : "";
    resolveKernelContext(this.plugin).host.notice(hintNotice ? baseNotice + "\n" + hintNotice : baseNotice, hintNotice ? 9000 : 4000);
    const runner = createDelegationRunner(
      agent, this, job, getRunnerClasses(),
      () => (job.destination === "background" ? undefined : openSession(this.plugin, "codex", job.sessionId, "vscode")),
    );
    runner.trace = trace;
    this.runners.set(job.id, runner);
    const startOpts = { ...opts, prompt: hookPayload.prompt, name: hookPayload.name };
    if ((cwd && !sameFolder(cwd, this.vaultPath)) || (opts.explicitVault && this.C[agent]?.cwd && this.vaultPath)) {
      startOpts.cwd = cwd;
    }
    try { await runner.start(startOpts); }
    catch (e) { runner.fail && runner.fail(e && e.message || String(e)); }
    return job;
  }

  refreshDshModels() { return this.refreshAcpModels("dsh"); }

  async refreshAcpModels(agent) {
    this.refreshSettings();
    if (agent === "antigravity") {
      const cfg = (this.settings.delegate ||= {}).antigravity ||= {};
      const models = await fetchAgyCliModels({ binPath: cfg.path || "", cwd: this.vaultPath });
      cfg.availableModels = models;
      if (this.plugin) Promise.resolve(resolveKernelContext(this.plugin).host.saveSettings?.()).catch(() => {});
      return models;
    }
    return new Promise((resolve, reject) => {
      const d = { settings: this.settings, vaultPath: this.vaultPath,
        saveJobs() {}, saveJobsSoon() {}, refreshUI() {}, onDone: (job) => { if (this.plugin) Promise.resolve(resolveKernelContext(this.plugin).host.saveSettings?.()).catch(() => {}); resolve(job.availableModels || []); },
        onError: (job) => reject(new Error(job.error)) };
      const runner = new AcpRunner(d, { agent });
      runner.start({ discoverOnly: true }).catch((e) => runner.fail(e.message));
    });
  }

  async continueSession(session, prompt) {
    this.refreshSettings();
    if (!canContinueInApp(session.agent)) throw new Error(t("这个 Agent 不支持在 Obsidian 内续聊"));
    prompt = String(prompt || "").trim();
    if (!prompt) throw new Error(t("请输入追问内容"));
    const sid = session.sid || session.sessionId;
    if (!sid) throw new Error(t("这个会话还没有会话号"));
    const existing = Object.values(this.jobs).find((j) => j.agent === session.agent && j.sessionId === sid);
    if (["starting", "running", "needs-approval"].includes(existing?.state)) throw new Error(t("请等当前这一轮结束后再发送"));
    const cap = getAgentCapability(session.agent);
    const transport = session.transport || existing?.transport || "";
    const canResumeTransport = Array.isArray(cap.continueTransports)
      ? cap.continueTransports.includes(transport)
      : (!cap.continueRequiresAcp || transport === "acp");
    if (!canResumeTransport) {
      throw new Error(t("这是 {agent} 桌面会话，请在客户端继续", { agent: AGENTS[session.agent]?.name || session.agent }));
    }
    let job = existing;
    if (!job) {
      job = { id: `job-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`, agent: session.agent,
        name: session.title || session.name || t("{agent} 会话", { agent: AGENTS[session.agent].name }), sessionId: sid, cwd: session.cwd || "",
        ...(session.path ? { path: session.path } : {}), ...(session.blockId ? { blockId: session.blockId } : {}),
        ...(session.destination ? { destination: session.destination } : {}), ...(session.transport ? { transport: session.transport } : {}),
        linkWritten: true, model: "", effort: "", permission: "", conversation: [] };
      this.jobs[job.id] = job;
    } else {
      if (!job.path && session.path) job.path = session.path;
      if (!job.blockId && session.blockId) job.blockId = session.blockId;
      if (!job.destination && session.destination) job.destination = session.destination;
      if (!job.transport && session.transport) job.transport = session.transport;
    }
    const prevRawCwd = String(job.cwd || "").trim();
    const normJobCwd = normalizeProjectFolder(prevRawCwd);
    if (!normJobCwd || !folderExists(normJobCwd)) {
      const knownProj = job.project || session.project || session.proj || "";
      const byKnownProj = knownProj ? projectFolderForName(this.settings, knownProj) : "";
      let ctxLines = [];
      let blockText = job.blockText || "";
      if (!byKnownProj && job.path && resolveKernelContext(this.plugin).host?.readNote) {
        try {
          const noteLines = (await resolveKernelContext(this.plugin).host.readNote(job.path)).split(/\r?\n/);
          const at = job.blockId ? noteLines.findIndex((l) => J.blockIdOf(l) === job.blockId) : -1;
          if (at >= 0) { ctxLines = ancestorLines(noteLines, at); blockText = blockText || (blockAt(noteLines, at)?.text || noteLines[at]); }
          else if (noteLines.length) ctxLines = noteLines.slice(0, 40);
        } catch { /* note unreadable */ }
      }
      const fallback = (byKnownProj && folderExists(byKnownProj))
        ? { folder: byKnownProj, projectName: knownProj }
        : resolveDispatchFolder({
            settings: this.settings, vaultPath: this.vaultPath, notePath: job.path || "",
            contextLines: ctxLines, blockText, agentCwd: this.C[session.agent]?.cwd || "",
          });
      const resolvedCwd = (fallback.folder && folderExists(fallback.folder)) ? fallback.folder : this.vaultPath;
      if (prevRawCwd && this.vaultPath && !sameFolder(prevRawCwd, this.vaultPath)) {
        resolveKernelContext(this.plugin).host.notice?.(t("原工作目录不存在（{old}），已改用：{next}", { old: prevRawCwd, next: resolvedCwd }), 7000);
      }
      job.cwd = resolvedCwd;
      if (!job.project && fallback.projectName) job.project = fallback.projectName;
    } else {
      job.cwd = normJobCwd;
    }
    if (!job.conversation?.length && !job.roundOffset) {
      let offset = resolveKernelContext(this.plugin).tracking?.usage?.meta?.get(sid)?.rounds?.length || 0;
      if (job.path && resolveKernelContext(this.plugin).host?.readNote) {
        try {
          const note = await resolveKernelContext(this.plugin).host.readNote(job.path);
          while (J.hasRecordedTurn(note, sid, offset + 1)) offset++;
        } catch { /* note unreadable */ }
      }
      if (offset) job.roundOffset = offset;
    }
    Object.assign(job, { state: "starting", startedAt: Date.now(), endedAt: 0, error: "", result: "", lastText: "", step: "", resultWritten: false, awaitingReply: false });
    this.saveJobs(); this.refreshUI();
    const runner = createDelegationRunner(
      session.agent,
      this,
      job,
      getRunnerClasses(),
      session.agent === "codex"
        ? () => (job.destination === "background" ? undefined : openSession(this.plugin, "codex", job.sessionId, job.app || "vscode"))
        : undefined,
    );
    this.runners.set(job.id, runner);
    const defModel = this.defaultModel(session.agent);
    const followDefault = !defModel || defModel === `${session.agent}-default`;
    await runner.start({
      sessionId: sid,
      prompt,
      cwd: job.cwd,
      ...(followDefault ? { model: "" } : (job.model ? { model: job.model } : {})),
      ...(job.effort ? { effort: job.effort } : {}),
    });
    return job;
  }

  nativeActivationHelper() {
    try {
      const base = resolveKernelContext(this.plugin).host?.app?.vault?.adapter?.basePath;
      const dir = resolveKernelContext(this.plugin).host?.manifest?.dir || resolveKernelContext(this.plugin).host?.manifestDir;
      if (!base || !dir) return "";
      const candidate = path.join(base, dir, "bin", "treeland-activate");
      fs.accessSync(candidate, fs.constants.X_OK);
      return candidate;
    } catch { return ""; }
  }

  async handoff(opts) {
    this.refreshSettings();
    opts = mentionOptions(this.plugin, opts);
    if (opts.destination === "terminal") return this.handoffCli(opts);
    const wantsDesktopHandoff = opts.destination === "desktop" && (opts.agent === "qoder" || hasAgentCapability(opts.agent, "handoffFallback"));
    if (hasAgentCapability(opts.agent, "delegate") && !wantsDesktopHandoff) return this.delegate(opts);
    return this._performHandoff(opts);
  }

  async _performHandoff(opts) {
    if (resolveKernelContext(this.plugin).host.isMobile || /** @type {string} */ (process.platform) === "mobile") throw new Error(t("当前为平板/移动端伴生模式：笔记视图、状态切换、看板与待派发队列可正常使用，本地 AI 扫描与终端派发请在桌面端执行"));
    const agent = opts.agent;
    const validExplicitCwd = validateExplicitCwd(opts.cwd);
    /** @type {any} */
    const resolved = await this.resolveBlockContext(
      { ...opts, entryMapMode: typeof opts?.entryMapMode === "boolean" ? opts.entryMapMode : false },
      t("要拖一个列表项"),
    );
    const { projectName, cwd } = resolveValidatedDispatchTarget(this, { agent, opts, resolved, validExplicitCwd });
    resolved.projectName = projectName;
    resolved.cwd = cwd;
    await this.enrichDispatchDraft(resolved, await this.readLinkedDraft(resolved));
    /** @type {Record<string, any>} */
    const job = this.buildJobBase({
      agent, name: resolved.name, opts: { ...opts, file: resolved.file }, lines: resolved.lines, block: resolved.block,
      question: resolved.question, prompt: resolved.prompt, handoff: true,
      step: t("等你在 {agent} 里发出去", { agent: AGENTS[agent]?.name || agent }), cwd, project: projectName,
    });
    this.jobs[job.id] = job;
    resolveKernelContext(this.plugin).tracking.saveJobs();
    this.copyText(resolved.prompt);
    await this.openAgentApp(agent);
    resolveKernelContext(this.plugin).host.notice(t("📋 任务已复制，粘贴到 {agent} 里发出", { agent: AGENTS[agent]?.name || agent }), 10000);
    const dispatched = await runHandoffDispatch({
      agent, autoSend: opts.autoSend, projectName, text: resolved.prompt,
      dispatchLinux: (payload) => dispatchTeleagentLinux(payload, { activationHelper: this.nativeActivationHelper() }),
    });
    if (dispatched.skipped === "no-project") resolveKernelContext(this.plugin).host.notice(t("没有识别到项目名，已退回复制交接"), 8000);
    else if (dispatched.skipped === "platform") resolveKernelContext(this.plugin).host.notice(t("派发只在 Windows/Linux 可用"), 8000);
    else if (dispatched.ok && dispatched.manualSubmit) {
      resolveKernelContext(this.plugin).host.notice(t("已填入任务文本，请在 TeleAgent 里手动点「运行」· {project}", { project: dispatched.project }), 12000);
      if (dispatched.textVerified === false) resolveKernelContext(this.plugin).host.notice(t("未能自动确认输入框内容（没有截图工具），请目视确认后再点「运行」"), 10000);
    } else if (dispatched.ok && dispatched.verified) resolveKernelContext(this.plugin).host.notice(t("已派发并确认落库 · {project}", { project: dispatched.project }), 6000);
    else if (dispatched.ok) resolveKernelContext(this.plugin).host.notice(t("已发送，但本地库里还没查到 · {project}", { project: dispatched.project }), 9000);
    else if (!dispatched.skipped) resolveKernelContext(this.plugin).host.notice(t("派发失败（{stage}）：{error}", { stage: dispatched.stage, error: String(dispatched.error || "").slice(0, 120) }), 12000);
    resolveKernelContext(this.plugin).ui.refreshUI();
    return job;
  }

  async handoffCli(opts) {
    if (resolveKernelContext(this.plugin).host.isMobile || /** @type {string} */ (process.platform) === "mobile") throw new Error(t("当前为平板/移动端伴生模式：笔记视图、状态切换、看板与待派发队列可正常使用，本地 AI 扫描与终端派发请在桌面端执行"));
    this.refreshSettings();
    opts = mentionOptions(this.plugin, opts);
    if (!hasAgentCapability(opts.agent, "terminalHandoff")) return this.delegate(opts);
    const agent = opts.agent;
    const agentName = AGENTS[agent]?.name || agent;
    const configured = this.C[agent]?.path || "";
    const initialBin = agent === "hermes" ? findHermesCliBinary(configured) : findAgentBinary(agent, configured);
    let launchBin = initialBin;
    if (configured || process.platform === "win32") {
      launchBin = resolveInstalledAgentBinary(agent, agent === "hermes" ? initialBin : configured);
      if (!launchBin && process.platform !== "win32") {
        const candidate = String(agent === "hermes" ? initialBin : configured).trim();
        if (candidate && !candidate.includes("/") && !candidate.includes("\\")) {
          const loginPath = await resolveLoginShellPath();
          if (loginPath) launchBin = findInPathDirs(candidate, loginPath.split(":").filter(Boolean));
        }
      }
      if (!launchBin) throw new Error(t("找不到 {agent} CLI，请检查可执行文件路径", { agent: agentName }));
    }
    const validExplicitCwd = validateExplicitCwd(opts.cwd);
    /** @type {any} */
    const resolved = await this.resolveBlockContext(opts, t("要拖一个列表项"));
    const resolvedTarget = resolveValidatedDispatchTarget(this, { agent, opts, resolved, validExplicitCwd });
    const { target, projectName } = resolvedTarget;
    let cwd = resolvedTarget.cwd;
    resolved.projectName = projectName;
    resolved.cwd = cwd;
    const draft = await this.readLinkedDraft(resolved);
    await this.enrichDispatchDraft(resolved, draft);
    const { lines, block, name, question, prompt } = resolved;
    const extraArgs = [];
    if (agent === "claude") {
      const cfg = this.C.claude || {};
      if (cfg.autoTrustedCwd !== false && !validExplicitCwd && !target.auto && !opts.explicitVault && !cfg.cwd) {
        const trusted = await findTrustedDir(this.vaultPath);
        if (trusted) cwd = trusted;
      }
      if (this.vaultPath && !sameFolder(cwd, this.vaultPath)) extraArgs.push("--add-dir", this.vaultPath);
      if (cfg.permission) extraArgs.push("--permission-mode", cfg.permission);
    } else if (agent === "codex") {
      if (!validExplicitCwd && !target.auto && !opts.explicitVault && !this.C.codex?.cwd) cwd = await findCodexTrustedDir(this.vaultPath);
      if (this.vaultPath && !sameFolder(cwd, this.vaultPath)) extraArgs.push("-C", cwd, "--add-dir", this.vaultPath);
    }
    const model = resolveCliModel(this.plugin, agent, opts.model !== undefined ? opts.model : this.defaultModel(agent));
    const effort = opts.effort || this.C[agent]?.effort || "high";
    if (agent === "codex") extraArgs.push(...codexCliArgs(this.plugin, opts));
    else if (agent === "claude") {
      if (model) extraArgs.push("--model", model);
      if (effort) extraArgs.push("--effort", effort);
    }
    const dir = path.join(os.tmpdir(), "agent-deck");
    await fsp.mkdir(dir, { recursive: true });
    const stamp = randomUUID();
    const taskFile = path.join(dir, `task-${stamp}.txt`);
    const ps1File = process.platform === "win32" ? path.join(dir, `run-${stamp}.ps1`) : "";
    /** @type {Record<string, any>} */
    const job = this.buildJobBase({
      agent, name, opts: { ...opts, file: resolved.file }, lines, block, question, prompt, model, effort,
      handoff: true, contextStats: resolved.bundle?.stats, cli: true, app: agent === "codex" ? "codex_cli_rs" : "cli",
      step: t("在终端里开 {agent}", { agent: agentName }), cwd, project: projectName,
    });
    const addDir = this.vaultPath && !sameFolder(cwd, this.vaultPath) ? ["--add-dir", this.vaultPath] : [];
    let preArgs = [];
    let postArgs = [];
    if (agent === "opencode") {
      preArgs = [...(this.C.opencode?.autoApprove ? ["--auto"] : []), "--prompt"];
      postArgs = [cwd];
    } else if (agent === "qoder") {
      const perm = qoderPermissionArgs(opts.permission || this.C.qoder?.permission || "auto");
      preArgs = ["-w", cwd, ...addDir, ...perm, ...(model ? ["-m", model] : []), ...(effort ? ["--reasoning-effort", effort] : []), "-n", name, "--"];
    } else if (agent === "hermes") {
      const m = model && model !== "hermes-default" ? resolveCliModel(this.plugin, "hermes", model) : "";
      preArgs = ["chat", ...(m ? ["-m", m] : []), ...(effort ? ["--reasoning", effort] : []), ...(this.C.hermes?.autoApprove ? ["--yolo"] : []), "-q"];
    } else if (agent === "gemini") {
      const m = model && model !== "gemini-default" ? model : "";
      preArgs = [...(m ? ["-m", m] : []), ...(this.C.gemini?.autoApprove ? ["-y"] : []), "-i"];
    } else if (agent === "antigravity") {
      const m = model && model !== "antigravity-default" ? model : "";
      const eff = this.C.antigravity?.effort || "";
      preArgs = [...addDir, ...(m ? ["--model", m] : []), ...(eff ? ["--effort", eff] : []), ...(this.C.antigravity?.autoApprove ? ["--dangerously-skip-permissions"] : []), ...extraArgs, "-i"];
    } else if (agent === "workbuddy") {
      preArgs = [...addDir, "--"];
    } else {
      preArgs = [...extraArgs, "--"];
    }
    let term;
    try {
      await fsp.writeFile(taskFile, prompt, "utf8");
      let cmd;
      if (ps1File) {
        const windowsCli = resolveWindowsTerminalCli(launchBin);
        if (!windowsCli) throw new Error(t("无法用此批处理文件传递任务，请改用 {agent} 的原生可执行文件或 npm 启动器", { agent: agentName }));
        await fsp.writeFile(ps1File, buildWindowsPowerShellLauncher({ bin: windowsCli.bin, preArgs: [...windowsCli.prefix, ...preArgs], taskFile, postArgs }), "utf8");
        cmd = `powershell.exe -NoExit -ExecutionPolicy Bypass -File "${ps1File}"`;
      } else {
        const quoteArg = (a) => (/^--?[A-Za-z0-9_-]*$/.test(a) ? a : shellQuote(a));
        cmd = [shellQuote(launchBin), ...preArgs.map(quoteArg), `"$(cat ${shellQuote(taskFile)})"`, ...postArgs.map(quoteArg)].join(" ");
      }
      term = await this.openTerminal(cmd, cwd, resolveKernelContext(this.plugin).host.settings.cliTerminal || "auto", truncate(name, 24), { background: true });
      if (!term) throw new Error(t("无法打开终端，请检查主力终端设置"));
    } catch (error) {
      await Promise.allSettled([taskFile, ps1File].filter(Boolean).map(file => fsp.unlink(file)));
      throw error;
    }
    if (draft) {
      try { await this.archiveDispatchDraft(resolved, draft); }
      catch { resolveKernelContext(this.plugin).host.notice(t("已打开终端，草稿已变化，请核对派发载荷"), 8000); }
    }
    this.jobs[job.id] = job;
    resolveKernelContext(this.plugin).tracking.saveJobs();
    resolveKernelContext(this.plugin).host.notice(t("已在 {terminal} 里开 {agent}", { terminal: term === "terminal" ? t("系统终端") : (TERMINAL_NAME[term] || t("终端")), agent: agentName }), 6000);
    resolveKernelContext(this.plugin).ui.refreshUI();
    return job;
  }

  resolveHandoffs(usage) {
    const waiting = Object.values(this.jobs).filter((j) => j.handoff && j.state === "starting" && !j.sessionId);
    if (!waiting.length) return;
    const taken = new Set(Object.values(this.jobs).map((j) => j.sessionId).filter(Boolean));
    const norm = (s) => String(s || "").toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, "");
    for (const job of waiting) {
      if (Date.now() - job.startedAt > 30 * 60000) {
        job.state = "cancelled";
        job.error = t("半小时里没在客户端看到这个任务的新会话");
        job.endedAt = Date.now();
        resolveKernelContext(this.plugin).host.notice?.(job.error);
        this.saveJobs();
        continue;
      }
      const head = norm(job.name).slice(0, 10);
      const promptHead = norm(job.prompt).slice(0, 24);
      let best = null;
      for (const m of usage.meta.values()) {
        if (m.agent !== job.agent || taken.has(m.sid) || (m.lastAt || 0) < job.startedAt - 5000) continue;
        if (usage.isSubagentSession?.(m.sid)) continue;
        if (isDelegatedSession(usage, m.sid, m.agent)) continue;
        if (job.cli && job.agent !== "opencode" && !isCliSession(m.agent, m.app)) continue;
        const text = norm(m.text || m.title);
        if (!text || !(text.includes(head) || text.startsWith(promptHead.slice(0, 16)))) continue;
        if (!best || (m.lastAt || 0) < (best.lastAt || 0)) best = m;
      }
      if (!best) continue;
      taken.add(best.sid);
      job.app = best.app || "";
      this.onSession(job, best.sid);
    }
  }

  buildPrompt(opts) { return buildPromptFromContext(this.plugin, opts); }
  recordDeliveredMemories(job) { return recordDeliveredJobMemories(this, job); }
  onSession(job, sid) { return handleDelegatorSession(this, job, sid); }
  writeLink(job, sid) { return writeDelegationLink(this, job, sid); }
  onDone(job) { return handleDelegatorDone(this, job); }
  onError(job) { return handleDelegatorError(this, job); }
  removeLink(job) { return removeDelegationLink(this, job); }
  retryBackgroundResults() {
    return Promise.all(Object.values(this.jobs).filter(job => job.destination === "background" && job.state === "done" && !job.resultWritten)
      .map(job => this.writeResult(job).catch(error => console.debug("[agent-deck] background result pending", error.message))));
  }
  writeBackgroundResult(job, rounds) { return writeDelegationBackgroundResult(this, job, rounds); }
  writeResult(job, opts) { return writeDelegationResult(this, job, opts); }
  captureQuestion(job, text) { return captureDelegationQuestion(this, job, text); }

  cancel(id) {
    const runner = this.runners.get(id);
    const job = this.jobs[id];
    if (!job) return false;
    if (runner) runner.cancel();
    else { job.state = "cancelled"; job.endedAt = Date.now(); this.saveJobs(); }
    this.harness.run("onCancel", { job }).catch(() => {});
    this.refreshUI();
    return true;
  }

  saveJobsSoon() {
    if (this._saveT) return;
    this._saveT = setTimeout(() => { this._saveT = null; this.saveJobs(); }, 1500);
  }
  saveJobs() {
    clearTimeout(this._saveT);
    this._saveT = null;
    const ctx = resolveKernelContext(this.plugin);
    if (typeof ctx.tracking?.saveJobs === "function") ctx.tracking.saveJobs();
    else if (typeof ctx.tracking?.saveRuntimeState === "function") ctx.tracking.saveRuntimeState(["jobs"]);
    else ctx.host.saveSettings();
  }
  dispose() {
    clearTimeout(this._saveT);
    this._saveT = null;
    for (const runner of this.runners.values()) {
      try { if (runner?.cancelOnUnload) runner.cancel(); } catch { /* already gone */ }
    }
  }
  refreshUI() { resolveKernelContext(this.plugin).ui.refreshUI(); }
}
