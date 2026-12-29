// Shared BaseRunner lifecycle, CliProcessRunner, and local JSON-RPC ACP runner.
import fs from "fs";
import path from "path";
import { AGENTS, MODEL_CATALOG, truncate } from "../constants.js";
import { getAgentCapability } from "../agent-registry.js";
import { parseCustomAcpEnv } from "./custom-acp.js";
import { evaluatePermissionPolicy, redactSecrets, spawnCli, killChildProcess } from "../security.js";
import {
  cleanEnv,
  findAgentBinary,
  resolveExecutableWithFallback,
} from "./agent-binaries.js";
import { expandPath as norm, splitShellArgs } from "../infra/platform.js";
import { currentLanguage, t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export function resolveDshModel(id) {
  const m = MODEL_CATALOG.find((x) => x.agent === "dsh" && x.id === id);
  if (m) return { value: m.value };
  if (String(id || "").startsWith("[")) return { value: id };
  return null;
}

export function dshEffort(e) {
  const map = { off: "off", low: "low", medium: "high", high: "high", xhigh: "max", max: "max" };
  return map[e] || "high";
}

function buildAcpModelEntry(agent, value, name, provider, description) {
  const builtin = MODEL_CATALOG.find((m) => m.agent === agent && m.value === value);
  return {
    id: builtin?.id || `${agent}-acp-${Buffer.from(value).toString("base64url")}`,
    agent,
    name: name || value,
    value,
    provider: provider || AGENTS[agent]?.name || agent,
    context: "—",
    tags: [],
    note: description || t("ACP 服务端返回的模型"),
  };
}

export function acpModels(agent, configOptions = [], modelsState = null) {
  const option = (Array.isArray(configOptions) ? configOptions : []).find((x) => x.category === "model" || x.id === "model");
  const result = [];
  for (const group of option?.options || []) {
    for (const item of group.options || [group]) {
      if (typeof item.value !== "string") continue;
      result.push(buildAcpModelEntry(agent, item.value, item.name, group.options ? group.name : "", item.description));
    }
  }
  if (!result.length && Array.isArray(modelsState?.availableModels)) {
    for (const item of modelsState.availableModels) {
      const value = typeof item?.modelId === "string" ? item.modelId : typeof item?.value === "string" ? item.value : typeof item?.id === "string" ? item.id : "";
      if (value) result.push(buildAcpModelEntry(agent, value, item.name, "", item.description));
    }
  }
  return result;
}

export function dshModels(configOptions) {
  return acpModels("dsh", configOptions);
}

export function isAllowPermissionOption(option) {
  return /^(allow)|(^allow[_-])|\ballow\b|允许/i.test([option?.kind, option?.optionId, option?.name].filter(Boolean).join(" "));
}

export function pickPermissionOption(options = [], allow = true) {
  if (allow) {
    return options.find((o) => /^allow[_-]?once$/i.test(String(o?.kind || "")) || /^allow[_-]?once$/i.test(String(o?.optionId || "")))
      || options.find((o) => /^allow/i.test(String(o?.kind || "")))
      || options.find((o) => /^allow/i.test(String(o?.optionId || "")))
      || options.find((o) => /\ballow\b|允许/i.test(String(o?.name || "")))
      || options.find((o) => isAllowPermissionOption(o));
  }
  return options.find((o) => /^(reject[_-]?once|deny)$/i.test(String(o?.kind || "")) || /^(reject[_-]?once|deny)$/i.test(String(o?.optionId || "")))
    || options.find((o) => /^(reject|deny)/i.test(String(o?.kind || "")))
    || options.find((o) => /^(reject|deny)/i.test(String(o?.optionId || "")))
    || options.find((o) => /\b(reject|deny)\b|拒绝|取消/i.test(String(o?.name || "")));
}

export function acpSpawnArgs(agent, bin, extraArgs = "", cap = getAgentCapability(agent)) {
  const baseName = String(bin || "").replace(/^.*[\\/]/, "").replace(/\.(exe|cmd|bat)$/i, "").toLowerCase();
  let sub = Array.isArray(cap?.acpArgs) ? [...cap.acpArgs] : ["acp"];
  if (!cap?.customAcp) {
    if (agent === "hermes" && baseName === "hermes") sub = ["acp"];
    else if (baseName.endsWith("-acp") && sub[0] === "acp") sub = [];
  }
  return [...sub, ...splitShellArgs(String(extraArgs || ""))];
}

function extractAcpText(content) {
  if (!content) return "";
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.map((b) => extractAcpText(b)).join("");
  if (typeof content === "object") {
    if (typeof content.text === "string") return content.text;
    if (typeof content.content === "string" || Array.isArray(content.content)) return extractAcpText(content.content);
  }
  return "";
}

// ----- Shared runner lifecycle base -----
export class BaseRunner {
  constructor(delegator, job) {
    this.d = delegator;
    this.job = job;
    this.child = null;
    this.finished = false;
    this.cancelOnUnload = false;
    this.timer = null;
    this.sessionTimer = null;
    this.pollTimer = null;
    this.stderrTail = "";
    /** @type {any} */
    this.trace = null;
    /** @type {any} */
    this.permissionModal = null;
    /** @type {Set<any> | null} */
    this.permissionModals = null;
  }

  /** @param {any} _result */
  onDoneCleanup(_result) {}
  onAfterCancel() {}
  onAfterDone() {}
  onAfterFail() {}

  _clearTimers() {
    clearTimeout(this.timer);
    clearTimeout(this.sessionTimer);
    clearTimeout(this.pollTimer);
    this.timer = null;
    this.sessionTimer = null;
    this.pollTimer = null;
  }

  _finish(state, beforeSave) {
    if (this.finished) return false;
    this.finished = true;
    this._clearTimers();
    beforeSave?.();
    this.job.state = state;
    this.job.endedAt = Date.now();
    this.d.saveJobs();
    const usage = (this.job.contextUsed != null || this.job.contextSize != null)
      ? { contextUsed: this.job.contextUsed ?? null, contextSize: this.job.contextSize ?? null }
      : null;
    this.trace?.finalize(state, { error: this.job.error || "", transport: this.job.transport || "", usage });
    return true;
  }

  _attachStderr(child, { maxLen = 4000, storeJobStderr = true } = {}) {
    let err = "";
    child?.stderr?.on("data", (b) => {
      err += b.toString();
      if (maxLen > 0 && err.length > maxLen) err = err.slice(-maxLen);
      this.stderrTail = err;
      if (storeJobStderr) this.job.stderr = redactSecrets(err.slice(-1000));
    });
    return () => err;
  }

  _drainLines(buf, onLine, flushAll = false) {
    let cur = buf;
    let at;
    while ((at = cur.indexOf("\n")) >= 0) {
      const line = cur.slice(0, at);
      cur = cur.slice(at + 1);
      onLine(line);
    }
    if (flushAll && cur.trim()) {
      const tail = cur;
      cur = "";
      onLine(tail);
    }
    return cur;
  }

  _recordAssistantText(text, { updateLastText = false } = {}) {
    if (!text) return;
    this.job.result = text;
    if (updateLastText) this.job.lastText = text.slice(-2000);
    this.job.conversation ||= [];
    this.job.conversation.push({ role: "assistant", text, at: Date.now() });
  }

  _killChild() {
    killChildProcess(this.child, "SIGTERM");
  }

  cancel() {
    if (!this._finish("cancelled", () => this.onCleanup("cancel"))) return;
    this.onAfterCancel?.();
  }

  done(result) {
    if (!this._finish("done", () => this.onDoneCleanup?.(result))) return;
    this.onAfterDone?.();
    this.d.onDone(this.job);
  }

  fail(message) {
    if (!this._finish("error", () => {
      this.onCleanup("fail");
      this.job.error = String(message || "").slice(0, 500);
    })) return;
    this.onAfterFail?.();
    this.d.onError(this.job);
  }

  onCleanup(_reason) {}
}

// Shared lifecycle overrides for one-shot/streaming CLI runners.
export class CliProcessRunner extends BaseRunner {
  constructor(delegator, job) {
    super(delegator, job);
    this.cancelOnUnload = true;
  }

  onCleanup() {
    this._killChild();
  }

  onDoneCleanup(result) {
    this._recordAssistantText(result, { updateLastText: true });
  }

  onAfterCancel() {
    this.d.refreshUI();
  }
}

function singleLineTitle(value, max = 40) {
  return truncate(String(value ?? "").replace(/[\r\n\t]+/g, " ").replace(/\s+/g, " ").trim(), max);
}

function isEmptyToolUpdateHeartbeat(u) {
  const status = u?.status;
  const idleStatus = status === undefined || status === null || status === "" || status === "in_progress";
  if (!idleStatus) return false;
  const hasTitle = Boolean(String(u?.title || u?.toolName || u?.kind || "").trim());
  const hasInput = u?.rawInput !== undefined && u?.rawInput !== null;
  const hasOutput = u?.rawOutput !== undefined && u?.rawOutput !== null;
  const hasContent = Array.isArray(u?.content) ? u.content.length > 0 : Boolean(u?.content);
  const hasLocations = Array.isArray(u?.locations) && u.locations.length > 0;
  return !hasTitle && !hasInput && !hasOutput && !hasContent && !hasLocations;
}

function extractToolNonZeroExit(u) {
  if (u?.status !== "completed") return null;
  const termExit = u?._meta?.terminal_exit;
  const rawCode = u?.rawOutput?.exit_code
    ?? u?.rawOutput?.exitCode
    ?? (typeof termExit === "number" ? termExit : (termExit?.exit_code ?? termExit?.exitCode));
  if (typeof rawCode !== "number" || !Number.isFinite(rawCode) || rawCode === 0) return null;
  const detail = u?.rawOutput?.stderr || u?.rawOutput?.error || u?.rawOutput?.output || extractAcpText(u?.content) || "";
  return { exitCode: rawCode, detail: singleLineTitle(detail, 120) };
}

const ACP_IDLE_TIMEOUT_MS = 5 * 60000;
const ACP_TOOL_IDLE_TIMEOUT_MS = 12 * 60000;
const ACP_MAX_ACTIVE_MS = 30 * 60000;
const ACP_MAX_SLEEP_REARMS = 3;
const ACP_WATCHDOG_TICK_MS = 15000;
const ACP_SLEEP_JUMP_MIN_MS = 30000;

// ----- Local ACP agents: Harness, Antigravity, OpenCode, Cursor, Trae, Hermes, MiniMax, Gemini, KimiCode -----
export class AcpRunner extends BaseRunner {
  constructor(delegator, job) {
    super(delegator, job);
    this.cancelOnUnload = true;
    this.agent = job.agent || "dsh";
    this.label = AGENTS[this.agent]?.name || this.agent;
    this.buf = "";
    this.nextId = 1;
    this.pending = new Map();
    this.permissionSteps = new Map();
    this.assistantText = "";
    this.lastStep = "";
    this.sessionId = "";
    this._closeTimer = null;
    this._closeRequested = false;
    this._watchdogTimer = null;
    this._watchdogActive = false;
    this._watchdogPaused = false;
    this._activeElapsedMs = 0;
    this._idleElapsedMs = 0;
    this._lastTickAt = 0;
    this._expectedDelayMs = 0;
    this._sleepRearms = 0;
    this._activeToolIds = new Set();
    this._watchdogNow = () => Date.now();
    this._watchdogCfg = {
      idleMs: ACP_IDLE_TIMEOUT_MS,
      toolIdleMs: ACP_TOOL_IDLE_TIMEOUT_MS,
      maxActiveMs: ACP_MAX_ACTIVE_MS,
      maxRearms: ACP_MAX_SLEEP_REARMS,
      tickMs: ACP_WATCHDOG_TICK_MS,
      sleepJumpMs: ACP_SLEEP_JUMP_MIN_MS,
    };
  }

  _clearTimers() {
    super._clearTimers();
    if (this._watchdogTimer) clearTimeout(this._watchdogTimer);
    this._watchdogTimer = null;
    this._watchdogActive = false;
    this._watchdogPaused = false;
  }

  _startWatchdog(now = this._watchdogNow()) {
    this._watchdogActive = true;
    this._watchdogPaused = this.permissionSteps.size > 0;
    this._activeElapsedMs = 0;
    this._idleElapsedMs = 0;
    this._lastTickAt = now;
    this._sleepRearms = 0;
    this._activeToolIds.clear();
    if (!this._watchdogPaused) this._scheduleWatchdog(now);
  }

  _accountWatchdog(now = this._watchdogNow()) {
    if (!this._watchdogActive || this.finished) return null;
    if (this._lastTickAt <= 0) {
      this._lastTickAt = now;
      return { ok: true };
    }
    const dt = Math.max(0, now - this._lastTickAt);
    this._lastTickAt = now;
    if (this._watchdogPaused) return { paused: true };
    const cfg = this._watchdogCfg;
    if (this._expectedDelayMs > 0 && dt > this._expectedDelayMs + cfg.sleepJumpMs && this._sleepRearms < cfg.maxRearms) {
      this._sleepRearms += 1;
      this._idleElapsedMs = 0;
      this.trace?.recordFrame("acp.watchdog_rearm", `sleep_jump dt=${Math.round(dt)}ms rearm=${this._sleepRearms}/${cfg.maxRearms}`);
      return { rearmed: true };
    }
    this._activeElapsedMs += dt;
    this._idleElapsedMs += dt;
    if (this._activeElapsedMs >= cfg.maxActiveMs) {
      return { expired: "max_active", reason: t("委派累计活跃时间超过 30 分钟没有结束") };
    }
    const idleLimit = this._activeToolIds.size > 0 ? cfg.toolIdleMs : cfg.idleMs;
    if (this._idleElapsedMs >= idleLimit) {
      return {
        expired: "idle",
        reason: this._activeToolIds.size > 0
          ? t("工具执行超过 12 分钟没有新进展")
          : t("委派超过 5 分钟没有新进展"),
      };
    }
    return { ok: true, remainingMs: Math.min(cfg.maxActiveMs - this._activeElapsedMs, idleLimit - this._idleElapsedMs) };
  }

  _scheduleWatchdog(_now = this._watchdogNow()) {
    if (this._watchdogTimer) {
      clearTimeout(this._watchdogTimer);
      this._watchdogTimer = null;
    }
    if (!this._watchdogActive || this._watchdogPaused || this.finished) return;
    const cfg = this._watchdogCfg;
    const idleLimit = this._activeToolIds.size > 0 ? cfg.toolIdleMs : cfg.idleMs;
    const remaining = Math.max(1, Math.min(cfg.maxActiveMs - this._activeElapsedMs, idleLimit - this._idleElapsedMs));
    const delay = Math.min(remaining, cfg.tickMs);
    this._expectedDelayMs = delay;
    this._watchdogTimer = setTimeout(() => this._onWatchdogTick(), delay);
    if (typeof this._watchdogTimer?.unref === "function") this._watchdogTimer.unref();
  }

  _onWatchdogTick(now = this._watchdogNow()) {
    this._watchdogTimer = null;
    const res = this._accountWatchdog(now);
    if (!res || res.paused || this.finished) return;
    if (res.expired) {
      this.fail(res.reason);
      return;
    }
    this._scheduleWatchdog(now);
  }

  _touchWatchdog(now = this._watchdogNow()) {
    if (!this._watchdogActive || this.finished) return;
    const res = this._accountWatchdog(now);
    if (res?.expired) {
      this.fail(res.reason);
      return;
    }
    if (!res?.paused) {
      this._idleElapsedMs = 0;
      this._scheduleWatchdog(now);
    }
  }

  _syncWatchdogPause(now = this._watchdogNow()) {
    if (!this._watchdogActive || this.finished) return;
    const shouldPause = this.permissionSteps.size > 0;
    if (shouldPause === this._watchdogPaused) return;
    const res = this._accountWatchdog(now);
    if (res?.expired) {
      this.fail(res.reason);
      return;
    }
    this._watchdogPaused = shouldPause;
    if (shouldPause) {
      if (this._watchdogTimer) clearTimeout(this._watchdogTimer);
      this._watchdogTimer = null;
    } else {
      this._idleElapsedMs = 0;
      this._scheduleWatchdog(now);
    }
  }

  async start(opts) {
    const d = this.d;
    const cap = getAgentCapability(this.agent);
    const cfg = d.settings?.delegate?.[this.agent] || {};
    const configuredBin = cfg.path || cap.acpCommand || "";
    let bin = findAgentBinary(this.agent, configuredBin);
    const hasPathSep = bin.includes("/") || bin.includes("\\");
    if (!hasPathSep || !fs.existsSync(bin)) {
      bin = await resolveExecutableWithFallback(bin, path.basename(bin));
    }
    const cwd = norm(opts.cwd || cfg.cwd || d.vaultPath);
    this.cwd = cwd;
    const model = opts.model !== undefined ? opts.model : (cfg.model !== undefined ? cfg.model : (cap.acpDefaultModel || ""));
    const effort = opts.effort || cfg.effort || cap.acpDefaultEffort || "";
    const spawnArgs = acpSpawnArgs(this.agent, bin, cfg.extraArgs || "", cap);
    const customEnv = cap.acpEnvRaw ? parseCustomAcpEnv(cap.acpEnvRaw) : {};
    this.job.command = redactSecrets([bin, ...spawnArgs].join(" "));
    this.trace?.recordFrame("acp.spawn", `${path.basename(bin)} ${spawnArgs.join(" ")}`);
    const acpEnv = cleanEnv(customEnv);
    if (!acpEnv.AGENT_DECK_LANG) {
      const lang = currentLanguage();
      if (lang) acpEnv.AGENT_DECK_LANG = lang;
    }
    const child = spawnCli(bin, spawnArgs, { cwd, env: acpEnv, stdio: ["pipe", "pipe", "pipe"], windowsHide: true });
    child.stdin?.on?.("error", () => {});
    this.child = child;
    this.job.state = "running";
    this.job.startedAt = Date.now();
    const getErr = this._attachStderr(child);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (text) => this.onData(text));
    child.stdin.on("error", (e) => this.fail(e.message));
    child.on("error", (e) => {
      if (/** @type {any} */ (e)?.code === "ENOENT") {
        this.fail(t("找不到 {agent} 可执行文件「{bin}」，请确认已安装或已在设置中填写命令行路径", { agent: this.label, bin }));
      } else {
        this.fail(String(e && e.message || e));
      }
    });
    child.on("close", (code) => {
      const flushed = Boolean(this.buf.trim());
      if (flushed) this.onData("\n");
      const failIfUnfinished = () => {
        if (this.finished) return;
        const detail = redactSecrets(getErr().trim()).slice(-400);
        this.fail(detail || t("{agent} ACP 提前退出（{code}）", { agent: this.label, code }));
      };
      // Wait one microtask when close flushed a buffered frame so resolved RPC handlers can call done().
      if (flushed) Promise.resolve().then(failIfUnfinished);
      else failIfUnfinished();
    });
    try {
      const init = await this.request("initialize", { protocolVersion: 1, clientCapabilities: {} }, 30000);
      this.capabilities = init?.agentCapabilities || {};
      if (opts.sessionId && !this.capabilities.sessionCapabilities?.resume && !this.capabilities.loadSession) {
        throw new Error(t("{agent} 未声明会话恢复能力，请升级后再续聊", { agent: this.label }));
      }
      const method = opts.sessionId ? (this.capabilities.sessionCapabilities?.resume ? "session/resume" : "session/load") : "session/new";
      this.loadingSession = !!opts.sessionId;
      const made = await this.request(method, { cwd, mcpServers: [], ...(opts.sessionId ? { sessionId: opts.sessionId } : {}) }, 60000);
      this.loadingSession = false;
      if (this.finished) return false;
      this.sessionId = opts.sessionId || made?.sessionId || made?.session_id;
      if (!this.sessionId) throw new Error(t("{agent} 没有返回会话号", { agent: this.label }));
      this.job.sessionId = this.sessionId;
      this.job.transport = "acp";
      let configOptions = made?.configOptions || [];
      const modelsState = made?.models || null;
      const available = acpModels(this.agent, configOptions, modelsState);
      if (available.length) {
        const agentCfg = ((d.settings ||= {}).delegate ||= {})[this.agent] ||= {};
        const changed = JSON.stringify(agentCfg.availableModels || []) !== JSON.stringify(available);
        agentCfg.availableModels = available;
        this.job.availableModels = available;
        if (changed && d.plugin) Promise.resolve(resolveKernelContext(d.plugin).host.saveSettings?.()).catch(() => {});
      }
      if (opts.discoverOnly) { this.done({}); return true; }
      this.job.state = "running";
      this.d.saveJobs();
      this.d.onSession(this.job, this.sessionId);
      const isDefault = (!model || model === `${this.agent}-default`) && cap.acpModelOptional;
      const modelOption = configOptions.find((x) => x.category === "model" || x.id === "model");
      const hasSessionModelPicker = Array.isArray(modelsState?.availableModels) && modelsState.availableModels.length > 0;
      if (opts.model && !isDefault && !modelOption && !hasSessionModelPicker) {
        throw new Error(t("{agent} 未提供模型选择", { agent: this.label }));
      }
      if (!isDefault && (!opts.sessionId || opts.model) && (modelOption || hasSessionModelPicker)) {
        const custom = resolveKernelContext(this.d.plugin).tracking?.modelById?.(model);
        const builtin = MODEL_CATALOG.find((x) => x.agent === this.agent && (x.id === model || x.value === model));
        const selected = custom?.value || (this.agent === "dsh" ? resolveDshModel(model)?.value : (builtin?.value || builtin?.cli || model));
        if (!selected) throw new Error(t("无法识别 {agent} 模型：{model}", { agent: this.label, model }));
        if (modelOption) {
          const changed = await this.request("session/set_config_option", { sessionId: this.sessionId, configId: modelOption.id, value: selected }, 15000);
          configOptions = changed?.configOptions || configOptions;
        } else {
          await this.request("session/set_model", { sessionId: this.sessionId, modelId: selected }, 15000);
        }
      }
      const effortOption = configOptions.find((x) => x.category === "thought_level" || x.id === "reasoning_effort" || x.id === "variant");
      if (opts.effort && !effortOption && !cap.acpEffortOptional) throw new Error(t("{agent} 未提供推理强度选择", { agent: this.label }));
      if (effortOption && effort && (!opts.sessionId || opts.effort)) {
        const value = this.agent === "dsh" ? dshEffort(effort) : effort;
        if (!cap.acpAllowUnknownEffort && !effortOption.options?.some((o) => o.value === value)) {
          throw new Error(t("当前模型不支持推理强度 {value}", { value }));
        }
        await this.request("session/set_config_option", { sessionId: this.sessionId, configId: effortOption.id, value }, 15000);
      }
      if (this.finished) return false;
      this.job.conversation ||= [];
      this.job.conversation.push({ role: "user", text: opts.prompt, at: Date.now() });
      this.job.step = t("等待回复…");
      this.d.saveJobsSoon();
      this.d.refreshUI();
      this._startWatchdog();
      this.request("session/prompt", { sessionId: this.sessionId, prompt: [{ type: "text", text: opts.prompt }] }, 0)
        .then((r) => this.done(r))
        .catch((e) => {
          const msg = (e && e.message) || String(e);
          const extra = this.stderrTail.trim();
          const detail = extra && !msg.includes(extra.slice(-60)) ? `${msg} (${redactSecrets(extra).slice(-240)})` : msg;
          this.fail(detail);
        });
    } catch (e) {
      this.fail(e && e.message || String(e));
    }
    return true;
  }

  onData(text) {
    this.buf = this._drainLines(this.buf + text, (rawLine) => {
      const line = rawLine.replace(/^\uFEFF/, "").trim();
      if (!line) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      this.onMessage(msg);
    });
  }

  onMessage(msg) {
    if (msg.id != null && this.pending.has(msg.id)) {
      const p = this.pending.get(msg.id);
      this.pending.delete(msg.id);
      if (p.timer) clearTimeout(p.timer);
      if (msg.error) {
        const errMsg = msg.error.message || JSON.stringify(msg.error);
        this.trace?.recordFrame("acp.rpc_error", errMsg);
        p.reject(new Error(errMsg));
      } else p.resolve(msg.result);
      return;
    }
    if (this.finished) return;
    const method = msg.method;
    if (!method) return;
    const params = msg.params || {};
    if (method === "session/update") {
      const u = params.update || {};
      const kind = u.sessionUpdate;
      if (kind === "agent_message_chunk" && !this.loadingSession) {
        const text = extractAcpText(u.content);
        if (text) {
          this.assistantText += text;
          this.job.lastText = this.assistantText.slice(-2000);
          this._touchWatchdog();
        }
      } else if (kind === "agent_thought_chunk") {
        const text = extractAcpText(u.content);
        if (text) {
          this.job.thought = text.slice(-500);
          if (!this.lastStep && !this.permissionSteps.size) this.job.step = t("思考中…");
          this._touchWatchdog();
        }
      } else if (kind === "tool_call" || kind === "tool_call_update") {
        if (kind === "tool_call_update" && isEmptyToolUpdateHeartbeat(u)) return;
        const toolId = String(u.toolCallId || u.id || "_default");
        if (u.status === "completed" || u.status === "failed" || u.status === "cancelled") {
          this._activeToolIds.delete(toolId);
        } else {
          this._activeToolIds.add(toolId);
        }
        const rawTitle = u.title || u.kind || u.toolName || "";
        const cleanTitle = rawTitle ? singleLineTitle(rawTitle, 40) : "";
        if (kind === "tool_call") {
          const display = cleanTitle || "tool";
          this.lastStep = display;
          if (!this.permissionSteps.size) { this.job.step = display; this.job.state = "running"; }
          this.trace?.recordFrame("acp.tool_call", singleLineTitle(rawTitle || "tool", 120));
        } else if (cleanTitle) {
          this.lastStep = cleanTitle;
          if (!this.permissionSteps.size) { this.job.step = cleanTitle; this.job.state = "running"; }
        }
        const toolErr = extractToolNonZeroExit(u);
        if (toolErr) {
          const label = cleanTitle || this.lastStep || "tool";
          this.trace?.recordFrame("acp.tool_error", `${label} exit=${toolErr.exitCode}${toolErr.detail ? `: ${toolErr.detail}` : ""}`);
        }
        this._touchWatchdog();
      } else if (kind === "usage_update") {
        this.job.contextUsed = u.used;
        this.job.contextSize = u.size;
        this._touchWatchdog();
      }
      this.d.saveJobsSoon();
      this.d.refreshUI();
      return;
    }
    if (method === "session/request_permission") {
      const cfg = this.d.settings?.delegate?.[this.agent] || {};
      const options = params.options || [];
      const policy = evaluatePermissionPolicy(params.toolCall, {
        cwd: this.cwd || cfg.cwd || this.d.vaultPath,
        vaultPath: this.d.vaultPath,
        autoApprove: cfg.autoApprove === true,
        allowlist: this.d.settings?.securityAllowlist || [],
      });
      this.trace?.recordFrame("acp.permission_request", `${params.toolCall?.title || params.toolCall?.kind || "tool"} [${policy.reason}]`);
      if (resolveKernelContext(this.d.plugin).delegation?.requestAcpPermission && !policy.allowAuto) {
        if (this.permissionSteps.has(msg.id)) return;
        const step = policy.escalated
          ? t("高风险操作需确认：{title}", { title: params.toolCall?.title || policy.risk })
          : (params.toolCall?.title || t("等待工具授权"));
        this.permissionSteps.set(msg.id, step);
        this._syncWatchdogPause();
        if (this.finished) {
          this.permissionSteps.delete(msg.id);
          return;
        }
        this.job.state = "needs-approval";
        this.job.step = this.permissionSteps.values().next().value;
        this.d.saveJobs(); this.d.refreshUI();
        const settlePermission = (selected, stepText = "") => {
          if (this.finished || !this.permissionSteps.delete(msg.id)) return;
          this.trace?.recordPermission({
            tool: params.toolCall?.title || params.toolCall?.kind || "tool",
            mode: policy.escalated ? "policy_escalated" : "manual",
            outcome: selected ? "selected" : "cancelled",
            risk: policy.risk,
          });
          this.respond(msg.id, { outcome: selected ? { outcome: "selected", optionId: selected.optionId } : { outcome: "cancelled" } });
          this.job.state = this.permissionSteps.size ? "needs-approval" : "running";
          this.job.step = this.permissionSteps.values().next().value ?? stepText;
          this._syncWatchdogPause();
          this.d.saveJobs(); this.d.refreshUI();
        };
        Promise.resolve().then(() => resolveKernelContext(this.d.plugin).delegation.requestAcpPermission({
          agent: this.agent,
          toolCall: params.toolCall,
          options,
          policyReason: policy.reason,
          escalated: policy.escalated,
        }, this))
          .then((optionId) => settlePermission(options.find((o) => o.optionId === optionId), ""))
          .catch(() => settlePermission(null, t("工具调用已取消")));
        return;
      }
      const auto = policy.allowAuto === true;
      const option = pickPermissionOption(options, auto);
      this.trace?.recordPermission({
        tool: params.toolCall?.title || params.toolCall?.kind || "tool",
        mode: auto ? "auto_policy_ok" : (policy.escalated ? "escalated_headless_deny" : "headless_deny"),
        outcome: option ? "selected" : "cancelled",
        risk: policy.risk,
      });
      if (!auto) {
        this.job.step = t("工具调用已拒绝");
        this.d.notify({ title: t("{agent} 需要你允许", { agent: this.label }), body: t("「{name}」的工具调用已拒绝。可在委派设置中调整权限后重试。", { name: this.job.name }), job: this.job });
      }
      this.respond(msg.id, { outcome: option ? { outcome: "selected", optionId: option.optionId } : { outcome: "cancelled" } });
      this._touchWatchdog();
      return;
    }
    if (method === "elicitation/create" && msg.id != null) {
      this.trace?.recordFrame("acp.elicitation_cancelled", singleLineTitle(params?.message || params?.mode || "elicitation", 120));
      this.respond(msg.id, { action: "cancel" });
      this._touchWatchdog();
      return;
    }
    if (msg.id != null) this.send({ jsonrpc: "2.0", id: msg.id, error: { code: -32601, message: `Unsupported method: ${method}` } });
  }

  respond(id, result) { this.send({ jsonrpc: "2.0", id, result }); }

  send(o) {
    if (!this.child || !this.child.stdin || this.child.stdin.destroyed) return;
    try { this.child.stdin.write(JSON.stringify(o) + "\n"); } catch { /* closed */ }
  }

  request(method, params, timeout = 20000) {
    if (this.finished) return Promise.reject(new Error(t("{agent} 连接已关闭", { agent: this.label })));
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = timeout > 0 ? setTimeout(() => {
        this.pending.delete(id);
        this.trace?.recordFrame("acp.rpc_timeout", `${method} (${timeout}ms)`);
        const base = t("{method} 超时", { method });
        const extra = this.stderrTail?.trim();
        reject(new Error(extra ? `${base}: ${redactSecrets(extra).slice(-240)}` : base));
      }, timeout) : null;
      this.pending.set(id, { resolve, reject, timer });
      this.send({ jsonrpc: "2.0", id, method, params });
    });
  }

  onCleanup(reason) {
    this.permissionModal?.close();
    for (const m of this.permissionModals || []) m.close();
    this.permissionModals?.clear?.();
    this.clearPending();
    if (reason === "cancel") {
      if (this.sessionId) { try { this.send({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId: this.sessionId } }); } catch { /* closed */ } }
      this.close();
    }
  }

  onAfterCancel() {
    this.d.refreshUI();
  }

  onDoneCleanup(result) {
    this.permissionModal?.close();
    for (const m of this.permissionModals || []) m.close();
    this.permissionModals?.clear?.();
    this.clearPending();
    this.job.stopReason = result && result.stopReason || "";
    if (!this.assistantText && result && typeof result === "object") {
      const fallback = extractAcpText(result.content ?? result.output ?? result.text ?? result.reply);
      if (fallback) this.assistantText = fallback;
    }
    this._recordAssistantText(this.assistantText);
  }

  onAfterDone() {
    this.close();
  }

  onAfterFail() {
    this.close();
  }

  clearPending() {
    for (const p of this.pending.values()) { if (p.timer) clearTimeout(p.timer); p.reject(new Error(t("{agent} 连接已结束", { agent: this.label }))); }
    this.pending.clear();
  }

  close() {
    if (this.sessionId && this.capabilities?.sessionCapabilities?.close) { try { this.send({ jsonrpc: "2.0", id: this.nextId++, method: "session/close", params: { sessionId: this.sessionId } }); } catch { /* closed */ } }
    if (this.child && !this._closeRequested) {
      const child = this.child;
      this._closeRequested = true;
      child.stdin?.end?.();
      if (child.exitCode != null || child.signalCode != null) {
        killChildProcess(child, "SIGTERM", { immediate: true });
      } else {
        this._closeTimer = setTimeout(() => {
          this._closeTimer = null;
          killChildProcess(child, "SIGTERM");
        }, 1200);
        child.once?.("close", () => {
          if (this._closeTimer) clearTimeout(this._closeTimer);
          this._closeTimer = null;
        });
        if (typeof this._closeTimer?.unref === "function") this._closeTimer.unref();
      }
    }
    this.d.refreshUI();
  }
}
