// Agent-specific delegation runners facade, non-ACP headless/CLI runners, and runner factory.
import path from "path";
import { randomUUID } from "crypto";
import { AGENTS, DEFAULTS, sandboxFor, SANDBOX_ALIAS, MODEL_CATALOG, truncate } from "../constants.js";
import { CodexDesktopRunner } from "../adapters/codex-desktop.js";
import { redactSecrets, spawnCli, execCli } from "../security.js";
import { scrubConflictingAuthEnv } from "./cli-env.js";
import { currentLanguage } from "../i18n.js";
import { sameFolder } from "../projects/folders.js";

function runnerEnv() {
  const env = cleanEnv();
  if (!env.AGENT_DECK_LANG) {
    const lang = currentLanguage();
    if (lang) env.AGENT_DECK_LANG = lang;
  }
  return env;
}
import { expandPath as norm, splitShellArgs } from "../infra/platform.js";
import {
  expandedPathEntries,
  findInPathDirs,
  resetLoginShellPathCache,
  resolveLoginShellPath,
  resetSystemProxyCache,
  parseScutilProxy,
  parseWindowsRegProxy,
  cleanEnv,
  resolveInstalledAgentBinary,
  applyAgyPromptBudget,
  resolveWindowsTerminalCli,
  uninstalledAgentsFor,
  findAgentBinary,
  findHermesCliBinary,
  resolveExecutableWithFallback,
  findDshBinary,
  findAgyBinary,
  findOpenCodeBinary,
  findQoderBinary,
  findWorkbuddyBinary,
  findClaudeBinary,
  findT3Binary,
  findTrustedDir,
  parseCodexTrustedDirs,
  findCodexTrustedDir,
  captureCliProcess,
  parseAgyModelsOutput,
  fetchAgyCliModels,
} from "./agent-binaries.js";
import {
  BaseRunner,
  CliProcessRunner,
  AcpRunner,
  resolveDshModel,
  dshEffort,
  acpModels,
  dshModels,
  isAllowPermissionOption,
  pickPermissionOption,
  acpSpawnArgs,
} from "./acp-runner.js";
import { t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export {
  expandedPathEntries,
  findInPathDirs,
  resetLoginShellPathCache,
  resolveLoginShellPath,
  resetSystemProxyCache,
  parseScutilProxy,
  parseWindowsRegProxy,
  cleanEnv,
  resolveInstalledAgentBinary,
  resolveWindowsTerminalCli,
  uninstalledAgentsFor,
  findAgentBinary,
  findHermesCliBinary,
  resolveExecutableWithFallback,
  findDshBinary,
  findAgyBinary,
  findOpenCodeBinary,
  findQoderBinary,
  findWorkbuddyBinary,
  findClaudeBinary,
  findT3Binary,
  findTrustedDir,
  parseCodexTrustedDirs,
  findCodexTrustedDir,
  resolveDshModel,
  dshEffort,
  acpModels,
  dshModels,
  isAllowPermissionOption,
  pickPermissionOption,
  acpSpawnArgs,
  AcpRunner,
  parseAgyModelsOutput,
  fetchAgyCliModels,
  sandboxFor,
  SANDBOX_ALIAS,
};

// 内置模型在命令行里的名字（opus / sonnet …）；不在目录里的原样传
export function resolveCliModel(plugin, agent, model) {
  if (!model || model === `${agent}-default`) return "";
  const m = resolveKernelContext(plugin).tracking?.modelById?.(model) || MODEL_CATALOG.find((m) => m.agent === agent && m.id === model);
  return m?.cli || m?.value || model;
}

export function codexCliArgs(plugin, opts = {}) {
  const cfg = resolveKernelContext(plugin).host.settings.delegate.codex || DEFAULTS.delegate.codex;
  const rawModel = opts.model !== undefined ? opts.model : (cfg.model !== undefined ? cfg.model : "");
  const model = resolveCliModel(plugin, "codex", rawModel);
  const effort = opts.effort || cfg.effort || "low";
  const sandbox = sandboxFor(opts.permission || opts.sandbox, cfg.sandbox || "workspace-write");
  return [...(model ? ["--model", model] : []), "-c", `model_reasoning_effort=${JSON.stringify(effort)}`, "--sandbox", sandbox];
}

// ----- Claude Code -----
export class ClaudeRunner extends BaseRunner {
  constructor(delegator, job) {
    super(delegator, job);
    this.short = "";
  }

  async start(opts) {
    const d = this.d;
    const cfg = d.settings.delegate.claude;
    const bin = findClaudeBinary(cfg.path || "");
    const isFollowUp = Boolean(opts.sessionId);
    const name = opts.name || "Agent Deck task";
    let cwd = norm(opts.cwd || cfg.cwd || d.vaultPath);
    if (cfg.autoTrustedCwd !== false && !opts.cwd && !cfg.cwd) {
      const trusted = await findTrustedDir(d.vaultPath);
      if (trusted && !sameFolder(trusted, cwd)) {
        cwd = trusted;
        this.job.cwd = cwd;
        if (!d._trustNoticeAt || Date.now() - d._trustNoticeAt > 10 * 60000) {
          d._trustNoticeAt = Date.now();
          d.notice(t("Claude Code 没有信任库目录，改在 {cwd} 里跑；库已经用 --add-dir 加进去了。", { cwd }));
        }
      }
    }
    const rawModel = opts.model !== undefined ? opts.model : (isFollowUp ? "" : (cfg.model !== undefined ? cfg.model : "claude-opus-5-5"));
    const modelCli = rawModel ? resolveCliModel(d.plugin, "claude", rawModel) : "";
    const effort = opts.effort || (isFollowUp ? "" : (cfg.effort || "high"));
    const permission = opts.permission || this.job.permission || cfg.permission || "auto";
    const addVault = cfg.addVault !== false && d.vaultPath && !sameFolder(d.vaultPath, cwd);
    const common = [
      ...(modelCli ? ["--model", modelCli] : []),
      ...(effort ? ["--effort", effort] : []),
      "--permission-mode", permission,
      ...(!isFollowUp ? ["-n", name] : []),
    ];
    if (addVault) common.push("--add-dir", d.vaultPath);
    if (cfg.extraArgs && cfg.extraArgs.trim()) common.push(...splitShellArgs(cfg.extraArgs));
    const prompt = opts.prompt;
    if (!isFollowUp && cfg.useBackground === true && this.job.destination !== "background") {
      const args = ["--bg", ...common, "--", prompt];
      this.job.command = redactSecrets(`${bin} ${args.slice(0, -2).join(" ")} …`);
      this.trace?.recordFrame("claude.bg_spawn", `${path.basename(bin)} --bg`);
      const res = await captureCliProcess(bin, args, { cwd, env: scrubConflictingAuthEnv("claude", runnerEnv()), timeout: 30000, maxStdout: 20000, maxStderr: 10000 });
      if (res.ok) {
        const m = /backgrounded\s*·\s*([0-9a-f]{6,})/i.exec(res.out || "");
        if (m) {
          this.short = m[1];
          this.job.short = this.short;
          this.job.state = "running";
          this.job.startedAt = Date.now();
          this.opts = opts;
          this.watchStart = Date.now();
          this.d.saveJobs();
          this.watchAgents();
          return true;
        }
      }
    }
    return this.startHeadless({ cwd, common, prompt, bin, sessionId: opts.sessionId || "" });
  }

  startHeadless({ cwd, common, prompt, bin, sessionId = "" }) {
    const isFollowUp = Boolean(sessionId);
    const sid = isFollowUp ? sessionId : randomUUID();
    const rawPrompt = String(prompt ?? "");
    const useStdin = (process.platform === "win32" && (/\.(?:cmd|bat)$/i.test(String(bin || "")) || rawPrompt.length > 6000)) || rawPrompt.length > 60000;
    const sessionArgs = isFollowUp ? ["--resume", sid] : ["--session-id", sid];
    const args2 = useStdin
      ? ["-p", ...sessionArgs, ...common]
      : ["-p", ...sessionArgs, ...common, "--", rawPrompt];
    this.job.command = redactSecrets(`${bin} ${(useStdin ? args2 : args2.slice(0, -2)).join(" ")} …`);
    this.trace?.recordFrame("claude.headless_spawn", `${path.basename(bin)} -p${isFollowUp ? " --resume" : ""}`);
    const child = spawnCli(bin, args2, { cwd, env: scrubConflictingAuthEnv("claude", runnerEnv()), stdio: [useStdin ? "pipe" : "ignore", "pipe", "pipe"] });
    if (useStdin && child.stdin) {
      child.stdin.on("error", () => {});
      try { child.stdin.write(rawPrompt); child.stdin.end(); } catch { /* closed */ }
    }
    this.child = child;
    this.fallbackStarted = true;
    this.job.sessionId = sid;
    this.job.state = "running";
    this.job.startedAt = Date.now();
    this.job.short = "";
    this.job.step = isFollowUp ? t("续聊发送中…") : "";
    this.job.agentState = "headless";
    const getErr = this._attachStderr(child);
    const output = [];
    if (isFollowUp) {
      this.job.conversation ||= [];
      this.job.conversation.push({ role: "user", text: prompt, at: Date.now() });
    } else {
      this.job.conversation = [{ role: "user", text: prompt, at: Date.now() }];
    }
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (s) => { output.push(s); this.job.lastText = ((this.job.lastText || "") + s).slice(-2000); });
    child.on("error", (e) => this.fail(String(e && e.message || e)));
    child.on("close", (code) => {
      if (this.finished) return;
      if (code === 0) {
        this.job.result = output.join("");
        this.job.conversation.push({ role: "assistant", text: this.job.result, at: Date.now() });
        this.done();
      } else {
        this.fail(getErr().trim() || t("claude 退出码 {code}", { code }));
      }
    });
    this.d.saveJobs();
    if (!isFollowUp || !this.job.linkWritten) this.d.onSession(this.job, sid);
    if (!isFollowUp && this.d.C.claude.useBackground === true) this.d.notice?.(t("Claude 后台服务没起来，已改用无头会话（答完可以点任务行打开）"));
    return true;
  }

  async watchAgents() {
    if (this.finished) return;
    const bin = findClaudeBinary(this.d.settings.delegate.claude.path || "");
    const res = await captureCliProcess(bin, ["agents", "--json"], { cwd: this.d.vaultPath, env: scrubConflictingAuthEnv("claude", runnerEnv()), timeout: 10000 });
    let found = false;
    if (res.ok) {
      try {
        const list = JSON.parse(res.out || "[]");
        const row = list.find((x) => x.id === this.short || (x.kind === "background" && String(x.name || "") === this.job.name));
        if (row && row.sessionId) {
          found = true;
          this.job.sessionId = row.sessionId;
          this.job.status = row.status;
          this.job.agentState = row.state || row.status;
          if (!this.job.linkWritten) this.d.onSession(this.job, row.sessionId);
          if (row.status === "idle" || row.status === "done" || row.status === "stopped") {
            this.settleStarted = this.settleStarted || Date.now();
            if (Date.now() - this.settleStarted > 5000) return this.done();
          } else this.settleStarted = 0;
        }
      } catch { /* not JSON yet */ }
    }
    if (!found && this.job.short && this.watchStart && Date.now() - this.watchStart > 8000 && !this.fallbackStarted) {
      this.fallbackStarted = true;
      return this.startHeadless({ cwd: this.job.cwd || this.d.vaultPath, common: this.commonArgs(), prompt: this.job.prompt, bin });
    }
    this.pollTimer = setTimeout(() => this.watchAgents(), 1800);
  }

  commonArgs() {
    const cfg = this.d.settings.delegate.claude;
    const rawModel = this.job.model !== undefined ? this.job.model : (cfg.model !== undefined ? cfg.model : "claude-opus-5-5");
    const modelCli = resolveCliModel(this.d.plugin, "claude", rawModel);
    const addVault = cfg.addVault !== false && this.d.vaultPath && !sameFolder(this.d.vaultPath, this.job.cwd || cfg.cwd);
    const out = [...(modelCli ? ["--model", modelCli] : []), "--effort", this.job.effort || cfg.effort || "high", "--permission-mode", this.job.permission || cfg.permission || "auto", "-n", this.job.name];
    if (addVault) out.push("--add-dir", this.d.vaultPath);
    return out;
  }

  onCleanup(reason) {
    if (reason !== "cancel") return;
    if (this.short) {
      const bin = findClaudeBinary(this.d.settings.delegate.claude.path || "");
      execCli(bin, ["stop", this.short], { env: scrubConflictingAuthEnv("claude", runnerEnv()), timeout: 5000 }).catch(() => {});
    }
    this._killChild();
  }
}

// ----- Qoder CLI: one-shot headless execution with Desktop handoff fallback -----
export function qoderPermissionArgs(permission) {
  if (permission === "plan") return ["--work-mode", "spec", "--permission-mode", "default"];
  if (permission === "acceptEdits") return ["--permission-mode", "accept_edits"];
  if (permission === "manual") return ["--permission-mode", "default"];
  return ["--permission-mode", "auto"];
}

export class QoderRunner extends CliProcessRunner {
  async start(opts) {
    const d = this.d;
    const cfg = d.settings.delegate.qoder || DEFAULTS.delegate.qoder;
    const bin = findQoderBinary(cfg.path || "");
    const cwd = norm(opts.cwd || cfg.cwd || d.vaultPath);
    const rawModel = opts.model !== undefined ? opts.model : (cfg.model !== undefined ? cfg.model : "qoder-ultimate");
    const model = resolveCliModel(d.plugin, "qoder", rawModel);
    const effort = opts.effort || cfg.effort || "high";
    const perm = opts.permission || cfg.permission || "auto";
    const sid = opts.sessionId || randomUUID();
    this.sessionId = sid;
    if (opts.sessionId) this.job.sessionId = sid;
    this.job.cwd = cwd;
    this.job.app = "cli";
    const sessionArgs = opts.sessionId ? ["-r", sid] : ["--session-id", sid];
    const args = ["-p", ...sessionArgs, "-w", cwd, ...(model ? ["-m", model] : []), "--reasoning-effort", effort, ...qoderPermissionArgs(perm)];
    if (!opts.sessionId && opts.name) args.push("-n", opts.name);
    if (d.vaultPath && !sameFolder(cwd, d.vaultPath)) args.push("--add-dir", d.vaultPath);
    for (const a of splitShellArgs(cfg.extraArgs || "")) args.push(a);
    args.push("--", opts.prompt);
    this.job.command = redactSecrets([bin, ...args.slice(0, -1), "<prompt>"].join(" "));
    this.trace?.recordFrame("qoder.spawn", path.basename(bin));
    const child = spawnCli(bin, args, { cwd, env: runnerEnv(), stdio: ["ignore", "pipe", "pipe"] });
    this.child = child;
    this.job.state = "running";
    this.job.startedAt = Date.now();
    this.job.conversation ||= [];
    this.job.conversation.push({ role: "user", text: opts.prompt, at: Date.now() });
    this.sessionTimer = setTimeout(() => {
      this.sessionTimer = null;
      if (this.finished) return;
      this.d.onSession(this.job, this.sessionId);
    }, 250);
    let out = "";
    const getErr = this._attachStderr(child);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text) => {
      out += text;
      this.job.lastText = out.slice(-2000);
      this.d.saveJobsSoon();
      this.d.refreshUI();
    });
    child.on("error", (e) => this.fail(String(e && e.message || e)));
    child.on("close", (code) => {
      if (this.finished) return;
      clearTimeout(this.sessionTimer);
      this.sessionTimer = null;
      const combined = `${getErr()}\n${out}`.trim();
      if (code !== 0 && /not logged in|qodercli login/i.test(combined)) {
        if (this.job.destination === "background") this.fail(combined);
        else this.fallbackToDesktop(opts.prompt);
        return;
      }
      if (code === 0) {
        if (!this.job.sessionId) this.d.onSession(this.job, this.sessionId);
        this.done(out);
      } else {
        this.fail(combined || t("qoder 退出码 {code}", { code }));
      }
    });
    this.timer = setTimeout(() => this.fail(t("委派超过 30 分钟没有结束")), 30 * 60000);
    return true;
  }

  fallbackToDesktop(prompt) {
    this.finished = true;
    clearTimeout(this.timer);
    this.trace?.recordFrame("qoder.fallback_desktop", "not logged in");
    this.trace?.finalize("handoff");
    this.job.handoff = true;
    this.job.cli = false;
    this.job.app = "";
    this.job.sessionId = "";
    this.job.state = "starting";
    this.job.step = t("等你在 {agent} 里发出去", { agent: AGENTS.qoder.name });
    this.d.saveJobs();
    this.d.copyText(prompt);
    this.d.openAgentApp("qoder");
    this.d.notice(t("📋 Qoder CLI 尚未登录，已复制任务并打开 Qoder 桌面版（也可在设置里登录 CLI）"), 10000);
    this.d.refreshUI();
  }
}

export class T3CodeRunner extends CliProcessRunner {
  _parseJsonOutput(text) {
    const raw = String(text || "").trim();
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { /* try last JSON line */ }
    const lines = raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    for (let i = lines.length - 1; i >= 0; i--) {
      if (!lines[i].startsWith("{")) continue;
      try { return JSON.parse(lines[i]); } catch { /* next */ }
    }
    return null;
  }

  _runOnce(bin, args, cwd, prompt) {
    return new Promise((resolve) => {
      const child = spawnCli(bin, args, { cwd, env: runnerEnv(), stdio: ["pipe", "pipe", "pipe"] });
      this.child = child;
      let out = "";
      const getErr = this._attachStderr(child);
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk) => {
        out += chunk;
        this.job.lastText = out.slice(-2000);
        this.d.saveJobsSoon();
        this.d.refreshUI();
      });
      child.on("error", (e) => resolve({ code: -1, out, err: String(e && e.message || e), spawnError: true, errCode: /** @type {any} */ (e)?.code || "" }));
      child.on("close", (code) => resolve({ code: code ?? 1, out, err: getErr(), spawnError: false }));
      child.stdin?.on?.("error", () => {});
      try {
        child.stdin.write(prompt);
        child.stdin.end();
      } catch { /* closed early */ }
    });
  }

  async start(opts) {
    const d = this.d;
    const cfg = d.settings.delegate.t3code || DEFAULTS.delegate.t3code || {};
    const rawBin = findT3Binary(cfg.path || "");
    const bin = await resolveExecutableWithFallback(rawBin, path.basename(rawBin));
    const cwd = norm(opts.cwd || cfg.cwd || d.vaultPath);
    const extra = splitShellArgs(cfg.extraArgs || "");
    const isFollowUp = Boolean(opts.sessionId);
    const buildArgs = () => {
      if (isFollowUp) return ["thread", "send", opts.sessionId, "-", "--wait", "--json", ...extra];
      const args = ["thread", "start", cwd, "-", "--wait", "--json"];
      if (opts.name) args.push("--title", String(opts.name).slice(0, 80));
      args.push(...extra);
      return args;
    };

    const args = buildArgs();
    this.job.cwd = cwd;
    this.job.app = "desktop";
    if (opts.sessionId) this.job.sessionId = opts.sessionId;
    this.job.command = redactSecrets([bin, ...args].join(" "));
    this.trace?.recordFrame("t3code.spawn", path.basename(bin));
    this.job.state = "running";
    this.job.startedAt = Date.now();
    this.job.conversation ||= [];
    this.job.conversation.push({ role: "user", text: opts.prompt, at: Date.now() });
    this.timer = setTimeout(() => this.fail(t("委派超过 30 分钟没有结束")), 30 * 60000);

    let res = await this._runOnce(bin, args, cwd, opts.prompt);
    if (this.finished) return true;

    const combinedFirst = `${res.err}\n${res.out}`.trim();
    if (!isFollowUp && !res.spawnError && res.code !== 0 && /no project|project.*not found|not a project/i.test(combinedFirst)) {
      this.trace?.recordFrame("t3code.project_add", cwd);
      const addRes = await captureCliProcess(bin, ["project", "add", cwd], { cwd, env: runnerEnv(), timeout: 10000 });
      if (addRes.ok && !this.finished) {
        res = await this._runOnce(bin, args, cwd, opts.prompt);
        if (this.finished) return true;
      }
    }

    const parsed = this._parseJsonOutput(res.out);
    const threadId = parsed?.threadId || opts.sessionId || "";
    if (threadId && !this.job.sessionId) this.d.onSession(this.job, threadId);

    if (res.code === 0) {
      this.done(parsed?.reply ?? res.out.trim());
    } else if (res.code === 2 || parsed?.status === "waiting") {
      this.done(parsed?.reply || t("T3 Code 正在等待你的回复，请在客户端继续"));
    } else if (res.spawnError && res.errCode === "ENOENT") {
      this.fail(t("找不到 {agent} 可执行文件「{bin}」，请确认已安装或已在设置中填写命令行路径", { agent: AGENTS.t3code.name, bin }));
    } else {
      const combined = parsed?.error || `${res.err}\n${res.out}`.trim();
      if (/ECONNREFUSED|not running|no running server|server.*unavailable/i.test(combined)) {
        this.fail(t("T3 Code 服务未运行，请先打开 T3 Code 桌面版或运行 t3 up"));
      } else {
        this.fail(combined || t("t3 退出码 {code}", { code: res.code }));
      }
    }
    return true;
  }
}

function extractAgyStreamText(val) {
  if (typeof val === "string") return val;
  if (Array.isArray(val)) return val.map((x) => (typeof x === "string" ? x : (x?.text || ""))).join("");
  if (val && typeof val === "object" && typeof val.text === "string") return val.text;
  return "";
}

export class AntigravityRunner extends CliProcessRunner {
  constructor(delegator, job) {
    super(delegator, job);
    this.assistantText = "";
    this.finalResult = null;
    this.buf = "";
  }

  _consumeLine(rawLine) {
    const line = String(rawLine || "").replace(/^\uFEFF/, "").trim();
    if (!line || !line.startsWith("{")) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (!msg || typeof msg !== "object") return;

    const sid = msg.conversation_id || msg.step_update?.conversation_id || msg.result?.conversation_id || "";
    if (sid && !this.sessionId) {
      this.sessionId = sid;
      this.d.onSession(this.job, sid);
    }

    if (msg.event === "step_update" && msg.step_update) {
      const su = msg.step_update;
      if (su.step_type === "tool") {
        const name = su.tool_name || su.tool_info?.name || "tool";
        this.job.step = truncate(name, 40);
        if (su.state === "ACTIVE") this.trace?.recordFrame("agy.tool_call", name);
      } else if (su.step_type === "agent_response") {
        const delta = extractAgyStreamText(su.text_delta ?? su.text ?? su.content);
        if (delta) {
          this.assistantText += delta;
          this.job.lastText = this.assistantText.slice(-2000);
        }
        if (su.state === "DONE" && !this.job.step) this.job.step = t("等待回复…");
      }
      this.d.saveJobsSoon();
      this.d.refreshUI();
      return;
    }

    if (msg.event === "result" && msg.result) {
      this.finalResult = msg.result;
    }
  }

  async start(opts) {
    const d = this.d;
    const cfg = d.settings.delegate.antigravity || DEFAULTS.delegate.antigravity;
    const bin = findAgyBinary(cfg.path || "");
    const cwd = norm(opts.cwd || cfg.cwd || d.vaultPath);
    const rawModel = opts.model !== undefined ? opts.model : (cfg.model !== undefined ? cfg.model : "antigravity-default");
    const model = resolveCliModel(d.plugin, "antigravity", rawModel);
    const effort = opts.effort !== undefined ? opts.effort : (cfg.effort || "");
    const extra = splitShellArgs(cfg.extraArgs || "");
    const budget = applyAgyPromptBudget(String(opts.prompt ?? ""));
    const rawPrompt = budget.prompt;
    if (budget.truncated) {
      this.trace?.recordFrame("agy.prompt_trimmed", `orig=${budget.originalBytes} final=${budget.finalBytes} dropped=${budget.droppedBytes}`);
      if (this.job.contextStats && typeof this.job.contextStats === "object") {
        this.job.contextStats.trimmedPeripheral = true;
      }
      this.d.notice?.(budget.note, 8000);
    }
    const promptBytes = Buffer.byteLength(rawPrompt, "utf8");
    const isWinCmd = process.platform === "win32" && /\.(?:cmd|bat)$/i.test(String(bin || ""));
    const useStdin = isWinCmd || (process.platform === "win32" && promptBytes > 6000) || promptBytes > 60000;

    const args = ["--output-format", "stream-json"];
    if (useStdin) args.push("--input-format", "stream-json");
    if (opts.sessionId) args.push("--resume", opts.sessionId);
    if (model) args.push("--model", model);
    if (effort) args.push("--effort", effort);
    if (d.vaultPath && !sameFolder(cwd, d.vaultPath)) args.push("--add-dir", d.vaultPath);
    if (cfg.autoApprove === true || opts.permission === "bypassPermissions") args.push("--dangerously-skip-permissions");
    if (opts.permission === "plan") args.push("--mode", "plan");
    else if (opts.permission === "acceptEdits") args.push("--mode", "accept-edits");
    for (const a of extra) args.push(a);
    if (!useStdin) args.push(`--print=${rawPrompt}`);

    this.job.cwd = cwd;
    this.job.app = "cli";
    this.job.transport = "cli";
    if (opts.sessionId) this.job.sessionId = opts.sessionId;
    this.job.command = redactSecrets(
      useStdin
        ? [bin, ...args].join(" ")
        : [bin, ...args.slice(0, -1), "--print=<prompt>"].join(" "),
    );
    this.trace?.recordFrame("agy.spawn", path.basename(bin));
    const child = spawnCli(bin, args, { cwd, env: runnerEnv(), stdio: [useStdin ? "pipe" : "ignore", "pipe", "pipe"] });
    if (useStdin && child.stdin) {
      child.stdin.on("error", () => {});
      try {
        child.stdin.end(JSON.stringify({ event: "user", message: { content: rawPrompt } }) + "\n");
      } catch { /* closed */ }
    }
    this.child = child;
    this.job.state = "running";
    this.job.startedAt = Date.now();
    this.job.step = opts.sessionId ? t("续聊发送中…") : t("等待回复…");
    this.job.conversation ||= [];
    this.job.conversation.push({ role: "user", text: rawPrompt, at: Date.now() });
    this.d.saveJobs();
    this.d.refreshUI();

    const getErr = this._attachStderr(child);
    child.stdout?.setEncoding("utf8");
    child.stdout?.on("data", (text) => {
      this.buf = this._drainLines(this.buf + text, (line) => this._consumeLine(line));
    });
    child.on("error", (e) => this.fail(String(e && e.message || e)));
    child.on("close", (code) => {
      if (this.finished) return;
      this.buf = this._drainLines(this.buf, (line) => this._consumeLine(line), true);
      const fr = this.finalResult;
      const errTail = redactSecrets(getErr().trim().slice(-1000));
      if (fr && fr.status && fr.status !== "SUCCESS") {
        this.fail(String(fr.error || errTail || t("agy 退出码 {code}", { code })));
        return;
      }
      if (fr && fr.status === "SUCCESS") {
        const reply = String(fr.response ?? this.assistantText).trim();
        this.done(reply);
        return;
      }
      if (code === 0 && this.assistantText.trim()) {
        this.done(this.assistantText.trim());
        return;
      }
      this.fail(errTail || t("agy 退出码 {code}", { code }));
    });
    this.timer = setTimeout(() => this.fail(t("委派超过 30 分钟没有结束")), 30 * 60000);
    return true;
  }
}

const CUSTOM_RUNNER_CLASSES = new Map();

const BUILTIN_RUNNER_CLASSES = {
  claude: ClaudeRunner,
  codex: CodexDesktopRunner,
  acp: AcpRunner,
  antigravity: AntigravityRunner,
  qoder: QoderRunner,
  t3code: T3CodeRunner,
};

export function registerRunnerClass(kind, RunnerClass) {
  const key = String(kind || "").trim();
  if (!key || typeof RunnerClass !== "function") throw new Error("Runner class requires kind and constructor");
  CUSTOM_RUNNER_CLASSES.set(key, RunnerClass);
  return () => CUSTOM_RUNNER_CLASSES.delete(key);
}

export function getRunnerClasses(overrides = {}) {
  return {
    ...BUILTIN_RUNNER_CLASSES,
    ...Object.fromEntries(CUSTOM_RUNNER_CLASSES),
    ...overrides,
  };
}
