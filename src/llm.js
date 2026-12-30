// Agent Deck — headless model calls used by journaling, semantic IDs, and Dream.
//
// Supports locally logged-in CLIs (Antigravity, Claude, Codex, Qoder, CodeBuddy)
// plus user-configured OpenAI-compatible HTTP endpoints. All CLI modes avoid
// tool execution and skip polluting user history.

import fs from "fs";
import os from "os";
import path from "path";
import http from "http";
import https from "https";
import { t } from "./i18n.js";
import { summarizeAutoTitle, stripTaskKeyword } from "./journal/index.js";
import { resolveSecret, redactSecrets, spawnCli, killChildProcess } from "./security.js";
import { cleanEnv, expandedPathEntries, findInPathDirs, normalizeEnvPath, readPathEnv, scrubConflictingAuthEnv } from "./delegation/cli-env.js";
import { applyAgyPromptBudget, captureCliProcess, fetchAgyCliModels, resolveInstalledAgentBinary } from "./delegation/agent-binaries.js";
import { expandPath, homeDir as home, osLocalAppDataDir, rmTempDirSync, stripBom } from "./infra/platform.js";

const rmTempDir = (dir) => rmTempDirSync(dir);

// 整理类调用共用同一段 system 前缀。过去每家 CLI 的包装层各写一句
// （有的漏掉、有的措辞不同），同一份工作日志提示词在不同客户端会收到不同约束。
export const JOURNAL_SYSTEM_PREFIX = "仅整理下列文字，直接输出要求的结果，不调用任何工具。";

function workDir() {
  const dir = path.join(os.tmpdir(), "agent-deck-autolog");
  try { fs.mkdirSync(dir, { recursive: true }); } catch { /* temp unavailable */ }
  return dir;
}

function buildEnv(env = process.env) {
  if (env === process.env) return cleanEnv();
  return normalizeEnvPath(env, readPathEnv(env));
}

function resolveBin(name, configured = "", homeDir = home(), env = process.env, platform = process.platform) {
  if (name === "agy") {
    return resolveInstalledAgentBinary("antigravity", configured, { homeDir, env, platform });
  }
  const custom = String(configured || "").trim();
  if (custom) return expandPath(custom, homeDir);
  const localAppData = platform === "win32" ? osLocalAppDataDir({ homeDir, platform: "win32", env }) : "";
  const dirs = [
    path.join(homeDir, ".local", "bin"),
    path.join(homeDir, ".qoder", "bin"),
    path.join(homeDir, ".qoder", "bin", "qodercli"),
    ...(platform === "win32" ? [
      path.join(localAppData, "Programs", "Codex", "resources"),
      path.join(localAppData, "Programs", "OpenAI Codex", "resources"),
    ] : []),
    ...expandedPathEntries(readPathEnv(env, platform), homeDir, { env, platform }),
  ];
  return findInPathDirs(name, dirs, { env, platform });
}

function hasClaudeSettingsAuth(homeDir) {
  try {
    const raw = stripBom(fs.readFileSync(path.join(homeDir, ".claude", "settings.json"), "utf8"));
    const env = JSON.parse(raw)?.env;
    return Boolean(env && (String(env.ANTHROPIC_AUTH_TOKEN || "").trim() || String(env.ANTHROPIC_API_KEY || "").trim()));
  } catch {
    return false;
  }
}

const JOURNAL_CLI_ORDER = ["agy", "claude", "codex", "qodercli", "codebuddy", "deepseek"];

export const JOURNAL_PROVIDERS = {
  agy: {
    id: "agy",
    label: "Antigravity (agy)",
    binName: "agy",
    delegateKey: "antigravity",
    defaultModel: "gemini-3.8-flash-low",
    models: ["gemini-3.8-flash-low", "gemini-4-argon-low", "claude-sonnet-5-5-medium", "claude-opus-5-5-low", "gpt-oss-120b-medium"],
    loggedIn: (h) => fs.existsSync(path.join(h, ".gemini", "antigravity")) || fs.existsSync(path.join(h, ".gemini", "antigravity-cli")),
  },
  claude: {
    id: "claude",
    label: "Claude CLI",
    binName: "claude",
    delegateKey: "claude",
    defaultModel: "haiku",
    models: ["haiku", "sonnet", "claude-opus-5-5", "fable"],
    loggedIn: (h, env) => fs.existsSync(path.join(h, ".claude", ".credentials.json")) || fs.existsSync(path.join(h, ".claude.json")) || Boolean(String(env?.ANTHROPIC_API_KEY || env?.ANTHROPIC_AUTH_TOKEN || "").trim()) || hasClaudeSettingsAuth(h),
  },
  codex: {
    id: "codex",
    label: "Codex CLI",
    binName: "codex",
    delegateKey: "codex",
    defaultModel: "gpt-6-luna",
    models: ["gpt-6-luna", "gpt-5.6-luna", "gpt-6.1-sol", "gpt-6-sol", "gpt-5.6-sol"],
    loggedIn: (h, env) => fs.existsSync(path.join(h, ".codex", "auth.json")) || Boolean(env.OPENAI_API_KEY),
  },
  qodercli: {
    id: "qodercli",
    label: "Qoder CLI",
    binName: "qodercli",
    delegateKey: "qoder",
    defaultModel: "auto",
    models: ["auto", "ultimate", "q38max"],
    loggedIn: (h) => fs.existsSync(path.join(h, ".qoder")),
  },
  // 走 deepseek-ds 包装脚本：隔离配置目录 + 从 keychain 取 key，不影响官方 gemini CLI。
  deepseek: {
    id: "deepseek",
    label: "DeepSeek CLI",
    binName: "deepseek-ds",
    delegateKey: "",
    defaultModel: "deepseek-chat",
    models: ["deepseek-chat", "deepseek-reasoner", "deepseek-v4-flash", "deepseek-v4-pro"],
    loggedIn: (h) => fs.existsSync(path.join(h, ".local", "bin", "deepseek-ds")),
  },
  codebuddy: {
    id: "codebuddy",
    label: "CodeBuddy CLI",
    binName: "codebuddy",
    delegateKey: "workbuddy",
    defaultModel: "",
    models: [],
    loggedIn: (h) => fs.existsSync(path.join(h, ".codebuddy")),
  },
};

export const API_PRESETS = [
  { id: "deepseek", label: "DeepSeek", url: "https://api.deepseek.com", model: "deepseek-chat" },
  { id: "openai", label: "OpenAI", url: "https://api.openai.com/v1", model: "gpt-4o-mini" },
  { id: "openrouter", label: "OpenRouter", url: "https://openrouter.ai/api/v1", model: "google/gemini-2.5-flash" },
  { id: "qwen", label: "阿里云百炼 (Qwen)", url: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  { id: "ollama", label: "Ollama (本地)", url: "http://127.0.0.1:11434/v1", model: "qwen2.5:14b" },
];

/** @param {{ homeDir?: string, env?: NodeJS.ProcessEnv, cfg?: Record<string, any>, platform?: NodeJS.Platform }} [opts] */
export function detectJournalProviders({ homeDir = home(), env = process.env, cfg = {}, platform = /** @type {NodeJS.Platform} */ (process.platform) } = {}) {
  const providers = JOURNAL_CLI_ORDER.map((id) => {
    const spec = JOURNAL_PROVIDERS[id];
    const configuredBin = cfg.delegate?.[spec.delegateKey]?.path || "";
    const bin = resolveBin(spec.binName, configuredBin, homeDir, env, platform);
    const found = Boolean(bin);
    let loggedIn = false;
    try { loggedIn = Boolean(spec.loggedIn(homeDir, env)); } catch { loggedIn = false; }
    return {
      id,
      label: spec.label,
      bin,
      found,
      loggedIn,
      available: found && loggedIn,
      defaultModel: spec.defaultModel,
      models: spec.models,
    };
  });
  const available = providers.filter((p) => p.available);
  const recommended = (available[0] || providers.find((p) => p.found) || providers[0]).id;
  return { providers, available, recommended };
}

function inferProviderFromPath(binPath) {
  const base = path.basename(String(binPath || "").trim());
  if (/agy/i.test(base)) return "agy";
  if (/codex/i.test(base)) return "codex";
  if (/qoder/i.test(base)) return "qodercli";
  if (/codebuddy/i.test(base)) return "codebuddy";
  if (/deepseek/i.test(base)) return "deepseek";
  return "claude";
}

export function resolveJournalProvider(cfg = {}, { homeDir = home(), env = process.env, platform = process.platform } = {}) {
  const explicit = cfg.autoLogProvider;
  if (!explicit) return "claude";
  if (explicit === "auto") {
    if (String(cfg.autoLogPath || "").trim()) return inferProviderFromPath(cfg.autoLogPath);
    return detectJournalProviders({ homeDir, env, cfg, platform }).recommended;
  }
  if (explicit === "api" || JOURNAL_PROVIDERS[explicit]) return explicit;
  return "claude";
}

function createAbortError() {
  const err = new Error(t("已取消"));
  err.name = "AbortError";
  return err;
}

function isAbortError(err) {
  return Boolean(err && (err.name === "AbortError" || err.code === "ABORT_ERR"));
}

function awaitWithAbort(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(createAbortError());
  let onAbort = null;
  const abortPromise = new Promise((_, reject) => {
    onAbort = () => reject(createAbortError());
    signal.addEventListener("abort", onAbort, { once: true });
  });
  return Promise.race([promise, abortPromise]).finally(() => {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  });
}

function safeEmitDelta(onDelta, delta, acc) {
  if (typeof onDelta !== "function" || !delta) return;
  try { onDelta(delta, acc); } catch { /* ignore UI callback error */ }
}

function isMobileRuntime() {
  return /** @type {string} */ (process.platform) === "mobile" || (typeof window !== "undefined" && Boolean(/** @type {any} */ (window).app?.isMobile));
}

export function parseOpenAiSseLines(buffer) {
  const norm = String(buffer || "").replace(/\r\n/g, "\n");
  const lines = norm.split("\n");
  const remainder = lines.pop() ?? "";
  const deltas = [];
  let done = false;
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const data = trimmed.slice(5).trim();
    if (!data) continue;
    if (data === "[DONE]") { done = true; continue; }
    try {
      const parsed = JSON.parse(data);
      const chunk = parsed?.choices?.[0]?.delta?.content;
      if (typeof chunk === "string" && chunk) deltas.push(chunk);
      else if (Array.isArray(chunk)) {
        const joined = chunk.map((c) => c?.text || "").join("");
        if (joined) deltas.push(joined);
      }
    } catch { /* ignore partial/non-JSON SSE heartbeat */ }
  }
  return { deltas, remainder, done };
}

export function extractClaudeStreamDelta(line) {
  const trimmed = String(line || "").trim();
  if (!trimmed.startsWith("{")) return { delta: "", fullText: "", result: null, isError: false };
  let parsed = null;
  try { parsed = JSON.parse(trimmed); } catch { return { delta: "", fullText: "", result: null, isError: false }; }
  if (!parsed || typeof parsed !== "object") return { delta: "", fullText: "", result: null, isError: false };
  if (parsed.type === "stream_event" && parsed.event?.delta?.type === "text_delta" && typeof parsed.event.delta.text === "string") {
    return { delta: parsed.event.delta.text, fullText: "", result: null, isError: false };
  }
  if (parsed.type === "assistant" && Array.isArray(parsed.message?.content)) {
    const fullText = parsed.message.content.map((c) => (c?.type === "text" ? c.text : "")).join("");
    return { delta: "", fullText, result: null, isError: false };
  }
  if (parsed.type === "result") {
    return {
      delta: "",
      fullText: "",
      result: typeof parsed.result === "string" ? parsed.result : "",
      isError: Boolean(parsed.is_error),
    };
  }
  return { delta: "", fullText: "", result: null, isError: false };
}

async function runProcess(bin, args, { label, timeout = 120, stdin = null, env = buildEnv(), onStdout = null, signal = null }) {
  const res = await captureCliProcess(bin, args, {
    cwd: workDir(),
    env,
    stdin,
    timeout: timeout * 1000,
    maxStdout: 0,
    maxStderr: 0,
    onStdout,
    signal,
  });
  if (res.aborted) throw createAbortError();
  if (res.timedOut) throw new Error(t("{name} 等了 {n} 秒没回来", { name: label, n: timeout }));
  if (res.spawnError) throw new Error(t("启动 {name} 失败：{msg}", { name: label, msg: res.err }));
  return { code: res.code, out: res.out, err: res.err };
}

// 一问一答：-p 打完就退，不写会话记录（否则它自己也会被追踪成一个会话），
// 保留 user 设置源以读取 ~/.claude/settings.json 的 env 认证，同时屏蔽 MCP 与工具调用
async function runClaude(prompt, { bin = "claude", model = "haiku", timeout = 120, system = "", onDelta = null, signal = null, _disableStreamFallback = false } = {}) {
  if (signal?.aborted) throw createAbortError();
  const wantStream = typeof onDelta === "function" && !_disableStreamFallback;
  if (wantStream) {
    const args = ["-p", "--output-format", "stream-json", "--verbose", "--include-partial-messages", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "user,project", "--tools", "", "--system-prompt", system || JOURNAL_SYSTEM_PREFIX];
    if (model) args.push("--model", model);
    let lineBuf = "";
    let accumulated = "";
    let emittedCount = 0;
    let streamResult = null;
    let streamIsError = false;
    const handleLine = (rawLine) => {
      if (signal?.aborted) return;
      const ev = extractClaudeStreamDelta(rawLine);
      if (ev.delta) {
        accumulated += ev.delta;
        emittedCount += 1;
        safeEmitDelta(onDelta, ev.delta, accumulated);
      } else if (ev.fullText) {
        if (ev.fullText.startsWith(accumulated) && ev.fullText.length > accumulated.length) {
          const diff = ev.fullText.slice(accumulated.length);
          accumulated = ev.fullText;
          emittedCount += 1;
          safeEmitDelta(onDelta, diff, accumulated);
        } else if (!accumulated) {
          accumulated = ev.fullText;
          emittedCount += 1;
          safeEmitDelta(onDelta, ev.fullText, accumulated);
        }
      }
      if (ev.result !== null) {
        streamResult = ev.result;
        streamIsError = ev.isError;
      }
    };
    const { code, out, err } = await runProcess(bin, args, {
      label: "claude",
      timeout,
      stdin: prompt,
      env: scrubConflictingAuthEnv("claude", buildEnv()),
      signal,
      onStdout: (chunk) => {
        if (signal?.aborted) return;
        lineBuf += String(chunk || "").replace(/^\uFEFF/, "");
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? "";
        for (const line of lines) {
          if (signal?.aborted) break;
          handleLine(line);
        }
      },
    });
    if (signal?.aborted) throw createAbortError();
    if (lineBuf.trim()) handleLine(lineBuf);
    if (code !== 0 && emittedCount === 0 && streamResult === null && /unknown option|unrecognized|invalid.*output-format|include-partial-messages/i.test(`${err}\n${out}`)) {
      return runClaude(prompt, { bin, model, timeout, system, onDelta, signal, _disableStreamFallback: true });
    }
    if (streamIsError) throw new Error(String(streamResult || t("claude 返回错误")).slice(0, 300));
    if (code !== 0 && streamResult === null) {
      throw new Error((err || out || t("claude 退出码 {code}", { code })).trim().slice(0, 300));
    }
    const finalText = String(streamResult ?? accumulated);
    if (finalText) {
      if (emittedCount === 0) safeEmitDelta(onDelta, finalText, finalText);
      return finalText;
    }
    throw new Error((err || out || t("claude 退出码 {code}", { code })).trim().slice(0, 300));
  }
  const args = ["-p", "--output-format", "json", "--no-session-persistence", "--strict-mcp-config", "--setting-sources", "user,project", "--tools", "", "--system-prompt", system || JOURNAL_SYSTEM_PREFIX];
  if (model) args.push("--model", model);
  const { code, out, err } = await runProcess(bin, args, { label: "claude", timeout, stdin: prompt, env: scrubConflictingAuthEnv("claude", buildEnv()), signal });
  let d;
  try { d = JSON.parse(out); } catch { throw new Error((err || out || t("claude 退出码 {code}", { code })).trim().slice(0, 300)); }
  if (d.is_error) throw new Error(String(d.result || t("claude 返回错误")).slice(0, 300));
  const resultText = String(d.result || "");
  if (typeof onDelta === "function" && resultText) safeEmitDelta(onDelta, resultText, resultText);
  return resultText;
}

// Codex 只做一次整理，不落会话日志，避免把整理本身再次记进日记。
export async function runCodex(prompt, { bin = "codex", model = "", effort = "low", timeout = 120, system = "", onDelta = null, signal = null } = {}) {
  if (signal?.aborted) throw createAbortError();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "agent-deck-codex-"));
  const output = path.join(dir, "answer.txt");
  try {
    return await new Promise((resolve, reject) => {
      const args = ["exec", "--ephemeral", "--ignore-user-config", "--ignore-rules", "--skip-git-repo-check", "--sandbox", "read-only", "--color", "never", "--disable", "shell_tool", "-c", 'web_search="disabled"', "-c", "features.multi_agent=false", "-c", `model_reasoning_effort=${JSON.stringify(effort)}`, "--output-last-message", output];
      if (model) args.push("--model", model);
      args.push("-");
      let settled = false;
      let timer = null;
      const cleanup = () => {
        if (timer) clearTimeout(timer);
        signal?.removeEventListener?.("abort", onAbort);
      };
      const doneResolve = (val) => {
        if (settled) return;
        settled = true;
        cleanup();
        resolve(val);
      };
      const doneReject = (e) => {
        if (settled) return;
        settled = true;
        cleanup();
        reject(e);
      };
      const child = spawnCli(bin, args, { cwd: dir, env: buildEnv(), stdio: ["pipe", "ignore", "pipe"] });
      const onAbort = () => {
        killChildProcess(child);
        doneReject(createAbortError());
      };
      if (signal) signal.addEventListener("abort", onAbort, { once: true });
      let err = "";
      child.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
      timer = setTimeout(() => { killChildProcess(child); doneReject(new Error(t("codex 等了 {n} 秒没回来", { n: timeout }))); }, timeout * 1000);
      child.on("error", (e) => doneReject(new Error(t("启动 codex 失败：{msg}", { msg: e.message }))));
      child.stdin.on("error", () => {});
      child.on("close", (code) => {
        if (code !== 0) return doneReject(new Error((err || t("codex 退出码 {code}", { code })).trim().slice(-500)));
        try {
          const answer = stripBom(fs.readFileSync(output, "utf8")).trim();
          if (!answer) throw new Error(t("codex 没有返回文字"));
          safeEmitDelta(onDelta, answer, answer);
          doneResolve(answer);
        } catch (e) { doneReject(e); }
      });
      child.stdin.end(`${system || JOURNAL_SYSTEM_PREFIX}\n\n${prompt}`);
    });
  } finally { rmTempDir(dir); }
}

// Windows 上 .cmd/.bat 包装脚本经 cmd.exe 传参，参数里的换行会把后面的内容截断，
// 提示词会被静默截成第一行。这类 bin 把提示词压成单行（换行变空格）；真实 .exe 不受影响。
function flattenForCmd(text, bin) {
  if (process.platform !== "win32" || !/\.(?:cmd|bat)$/i.test(String(bin || ""))) return text;
  return String(text).replace(/\r?\n/g, " ");
}

async function runAgy(prompt, { bin = "agy", model = "gemini-3.8-flash-low", timeout = 120, system = "", onDelta = null, signal = null } = {}) {
  if (signal?.aborted) throw createAbortError();
  const budget = applyAgyPromptBudget(`${system || JOURNAL_SYSTEM_PREFIX}\n\n${prompt}`);
  if (budget.truncated) {
    console.warn(`[agent-deck] agy prompt trimmed: ${budget.note}`);
  }
  const rawPrompt = budget.prompt;
  const promptBytes = Buffer.byteLength(rawPrompt, "utf8");
  const wantStream = typeof onDelta === "function";
  const useStdin = wantStream || (process.platform === "win32" && promptBytes > 6000) || promptBytes > 60000;
  if (useStdin) {
    const args = ["--output-format", "stream-json", "--input-format", "stream-json", "--disable-slash-commands"];
    if (model) args.push("--model", model);
    const stdinPayload = JSON.stringify({ event: "user", message: { content: rawPrompt } }) + "\n";
    let lineBuf = "";
    let result = null;
    let assistantText = "";
    let emittedCount = 0;
    const handleLine = (rawLine) => {
      if (signal?.aborted) return;
      const line = String(rawLine || "").trim();
      if (!line.startsWith("{")) return;
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      if (msg?.event === "step_update" && msg.step_update?.step_type === "agent_response") {
        const delta = msg.step_update.text_delta ?? msg.step_update.text ?? msg.step_update.content;
        if (typeof delta === "string" && delta) {
          assistantText += delta;
          emittedCount += 1;
          safeEmitDelta(onDelta, delta, assistantText);
        }
      } else if (msg?.event === "result" && msg.result) {
        result = msg.result;
      }
    };
    const { code, out, err } = await runProcess(bin, args, {
      label: "agy",
      timeout,
      stdin: stdinPayload,
      signal,
      onStdout: (chunk) => {
        if (signal?.aborted) return;
        lineBuf += String(chunk || "").replace(/^\uFEFF/, "");
        const lines = lineBuf.split(/\r?\n/);
        lineBuf = lines.pop() ?? "";
        for (const line of lines) {
          if (signal?.aborted) break;
          handleLine(line);
        }
      },
    });
    if (signal?.aborted) throw createAbortError();
    if (lineBuf.trim()) handleLine(lineBuf);
    if (result?.status && result.status !== "SUCCESS") {
      throw new Error(String(result.error || err || t("agy 返回错误")).slice(0, 300));
    }
    if (result?.status === "SUCCESS") {
      const finalText = String(result.response ?? assistantText).trim();
      if (finalText && emittedCount === 0) safeEmitDelta(onDelta, finalText, finalText);
      return finalText;
    }
    if (code === 0 && assistantText.trim()) return assistantText.trim();
    throw new Error((err || out || t("agy 退出码 {code}", { code })).trim().slice(0, 300));
  }
  const fullPrompt = flattenForCmd(rawPrompt, bin);
  const args = ["--output-format", "json", "--disable-slash-commands"];
  if (model) args.push("--model", model);
  args.push(`--print=${fullPrompt}`);
  const { code, out, err } = await runProcess(bin, args, { label: "agy", timeout, signal });
  let d;
  try { d = JSON.parse(out); } catch { throw new Error((err || out || t("agy 退出码 {code}", { code })).trim().slice(0, 300)); }
  if (d.status && d.status !== "SUCCESS") throw new Error(String(d.error || err || t("agy 返回错误")).slice(0, 300));
  return String(d.response || "").trim();
}

async function runQoderCli(prompt, { bin = "qodercli", model = "", timeout = 120, system = "", onDelta = null, signal = null } = {}) {
  if (signal?.aborted) throw createAbortError();
  const fullPrompt = flattenForCmd(`${system || JOURNAL_SYSTEM_PREFIX}\n\n${prompt}`, bin);
  const args = ["-p", fullPrompt, "-o", "json", "--no-session-persistence", "--tools", ""];
  if (model) args.push("-m", model);
  const { code, out, err } = await runProcess(bin, args, { label: "qodercli", timeout, signal });
  let d;
  try { d = JSON.parse(out); } catch { throw new Error((err || out || t("qodercli 退出码 {code}", { code })).trim().slice(0, 300)); }
  if (d.is_error) throw new Error(String(d.result || t("qodercli 返回错误")).slice(0, 300));
  const answer = String(d.result || "").trim();
  safeEmitDelta(onDelta, answer, answer);
  return answer;
}

async function runCodeBuddy(prompt, { bin = "codebuddy", model = "", timeout = 120, system = "", onDelta = null, signal = null } = {}) {
  if (signal?.aborted) throw createAbortError();
  const fullPrompt = flattenForCmd(`${system || JOURNAL_SYSTEM_PREFIX}\n\n${prompt}`, bin);
  const args = ["-p", "--output-format", "json", "--tools", ""];
  if (model) args.push("--model", model);
  args.push(fullPrompt);
  const { code, out, err } = await runProcess(bin, args, { label: "codebuddy", timeout, signal });
  let d;
  try { d = JSON.parse(out); } catch { throw new Error((err || out || t("codebuddy 退出码 {code}", { code })).trim().slice(0, 300)); }
  const res = Array.isArray(d) ? d.findLast((x) => x && x.type === "result") : d;
  if (res?.is_error) throw new Error(String(res.result || t("codebuddy 返回错误")).slice(0, 300));
  if (res && typeof res.result === "string") {
    const answer = res.result.trim();
    safeEmitDelta(onDelta, answer, answer);
    return answer;
  }
  const msg = Array.isArray(d) ? d.findLast((x) => x && x.type === "message" && x.role === "assistant") : null;
  const text = (msg?.content || []).map((c) => c?.text || "").join("\n").trim();
  if (!text) throw new Error(t("codebuddy 没有返回文字"));
  safeEmitDelta(onDelta, text, text);
  return text;
}

export function normalizeApiUrl(raw) {
  const trimmed = String(raw || "").trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (/\/chat\/completions$/i.test(trimmed)) return trimmed;
  return `${trimmed}/chat/completions`;
}

let mobileRequestUrl = null;

/** Register Obsidian's native `requestUrl` for mobile WebView CORS-free OpenAI HTTP calls. */
export function setMobileHttpRequest(fn) {
  mobileRequestUrl = typeof fn === "function" ? fn : null;
}

function requestViaFetch(urlStr, headers, body, timeoutMs, { signal = null } = {}) {
  if (signal?.aborted) return Promise.reject(createAbortError());
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  let timer = null;
  let onAbort = null;
  const timeoutPromise = new Promise((_, reject) => {
    timer = setTimeout(() => {
      ctrl?.abort?.();
      reject(new Error(t("API 请求超时（{n} 秒）", { n: Math.round(timeoutMs / 1000) })));
    }, timeoutMs);
  });
  const abortPromise = signal ? new Promise((_, reject) => {
    onAbort = () => {
      ctrl?.abort?.();
      reject(createAbortError());
    };
    signal.addEventListener("abort", onAbort, { once: true });
  }) : null;
  const reqPromise = (async () => {
    if (typeof mobileRequestUrl === "function") {
      const res = await mobileRequestUrl({ url: urlStr, method: "POST", headers, body, throw: false });
      return {
        status: Number(res?.status) || 0,
        text: typeof res?.text === "string" ? res.text : JSON.stringify(res?.json ?? ""),
        streamed: false,
      };
    }
    const res = await globalThis.fetch(urlStr, {
      method: "POST",
      headers,
      body,
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    return { status: res.status || 0, text: await res.text(), streamed: false };
  })();
  const racers = abortPromise ? [reqPromise, timeoutPromise, abortPromise] : [reqPromise, timeoutPromise];
  return Promise.race(racers).finally(() => {
    if (timer) clearTimeout(timer);
    if (signal && onAbort) signal.removeEventListener("abort", onAbort);
  });
}

function defaultRequestJson(urlStr, headers, body, timeoutMs, { onDelta = null, signal = null } = {}) {
  if (isMobileRuntime()) {
    return requestViaFetch(urlStr, headers, body, timeoutMs, { signal });
  }
  if (signal?.aborted) return Promise.reject(createAbortError());
  return new Promise((resolve, reject) => {
    let settled = false;
    let req = null;
    let activeRes = null;
    const onAbort = () => {
      const err = createAbortError();
      doneReject(err);
      activeRes?.destroy?.();
      req?.destroy?.();
    };
    const cleanup = () => {
      signal?.removeEventListener?.("abort", onAbort);
    };
    const doneResolve = (val) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(val);
    };
    const doneReject = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };
    const u = new URL(urlStr);
    const transport = u.protocol === "http:" ? http : https;
    req = transport.request(u, { method: "POST", headers, timeout: timeoutMs }, (res) => {
      activeRes = res;
      const status = res.statusCode || 0;
      const contentType = String(res.headers?.["content-type"] || "").toLowerCase();
      const isSse = typeof onDelta === "function" && status >= 200 && status < 300 && contentType.includes("text/event-stream");
      let data = "";
      let sseBuf = "";
      let accumulated = "";
      res.setEncoding("utf8");
      res.on("data", (chunk) => {
        if (settled || signal?.aborted) return;
        if (isSse) {
          sseBuf += chunk;
          const parsed = parseOpenAiSseLines(sseBuf);
          sseBuf = parsed.remainder;
          for (const d of parsed.deltas) {
            if (settled || signal?.aborted) break;
            accumulated += d;
            safeEmitDelta(onDelta, d, accumulated);
          }
        } else {
          data += chunk;
        }
      });
      res.on("error", (e) => doneReject(e));
      res.on("end", () => {
        if (settled || signal?.aborted) return;
        if (isSse) {
          if (sseBuf.trim()) {
            const parsed = parseOpenAiSseLines(`${sseBuf}\n`);
            for (const d of parsed.deltas) {
              if (settled || signal?.aborted) break;
              accumulated += d;
              safeEmitDelta(onDelta, d, accumulated);
            }
          }
          if (settled || signal?.aborted) return;
          doneResolve({ status, text: accumulated, streamed: true });
        } else {
          doneResolve({ status, text: data, streamed: false });
        }
      });
    });
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    req.on("timeout", () => { req.destroy(new Error(t("API 请求超时（{n} 秒）", { n: Math.round(timeoutMs / 1000) }))); });
    req.on("error", (e) => doneReject(e));
    req.write(body);
    req.end();
  });
}

export async function runOpenAiApi(prompt, { url = "", apiKey = "", model = "", timeout = 60, system = "", requestFn = defaultRequestJson, onDelta = null, signal = null } = {}) {
  if (signal?.aborted) throw createAbortError();
  const endpoint = normalizeApiUrl(url);
  if (!endpoint) throw new Error(t("请先填写 API Base URL"));
  if (!String(model || "").trim()) throw new Error(t("请先填写整理用的模型名称"));
  const wantStream = typeof onDelta === "function" && !isMobileRuntime();
  const messages = [
    { role: "system", content: system || JOURNAL_SYSTEM_PREFIX },
    { role: "user", content: prompt },
  ];
  const headers = { "Content-Type": "application/json" };
  if (wantStream) headers.Accept = "text/event-stream";
  const resolvedKey = resolveSecret(apiKey);
  if (resolvedKey) headers.Authorization = `Bearer ${resolvedKey}`;
  const payload = JSON.stringify({
    model: String(model).trim(),
    messages,
    temperature: 0.2,
    ...(wantStream ? { stream: true } : {}),
  });
  const res = await requestFn(endpoint, headers, payload, Math.max(5, Number(timeout) || 60) * 1000, { onDelta, signal });
  if (res?.streamed) {
    const answer = String(res.text || "").trim();
    if (!answer) throw new Error(t("API 没有返回有效内容"));
    return answer;
  }
  const { status, text } = res || {};
  let parsed = null;
  try { parsed = JSON.parse(text); } catch { /* non-JSON body */ }
  if (status < 200 || status >= 300) {
    const msg = parsed?.error?.message || parsed?.message || text || `HTTP ${status}`;
    const err = new Error(redactSecrets(String(msg)).slice(0, 300));
    /** @type {any} */ (err).status = status;
    throw err;
  }
  const content = parsed?.choices?.[0]?.message?.content;
  const answer = Array.isArray(content) ? content.map((c) => c?.text || "").join("\n").trim() : String(content || "").trim();
  if (!answer) throw new Error(t("API 没有返回有效内容"));
  safeEmitDelta(onDelta, answer, answer);
  return answer;
}

export async function fetchAgyModels(configured = "") {
  const bin = resolveBin("agy", configured) || "agy";
  const models = await fetchAgyCliModels({ binPath: bin, cwd: workDir(), env: buildEnv(), timeout: 10000, throwOnError: false });
  return models.map((m) => m.value);
}

// —— 整理来源的备用链 ——
// 主来源撞限额、超时或起不来时换下一个来源（另一个 CLI 或自填 API），
// 全部问不到才退回本地规则。冷却期内的来源直接跳过，上次成功的来源优先。
export const QUOTA_ERROR_RE = /限额|额度|余额|quota|rate.?limit|too many requests|\b429\b|usage limit|insufficient|overloaded|超频/i;
const CONFIG_ERROR_RE = /请先填写/;
const AUTH_ERROR_RE = /\b(?:401|403)\b|unauthorized|forbidden|authentication required|invalid api key|not logged in|please log in|permission denied|未授权|未登录/i;
const STREAM_TERMINATED_RE = /stream.?terminated|terminated unexpectedly|premature close|unexpected eof|unexpected end of (?:json|stream|input)|ERR_STREAM_PREMATURE_CLOSE|UND_ERR_BODY_TIMEOUT|socket hang up/i;
const UNREACHABLE_ERROR_RE = /ECONNREFUSED|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|ECONNRESET|ETIMEDOUT|fetch failed|network error|connect(?:ion)? (?:refused|reset|failed)|unable to connect|启动 .+ 失败/i;
const TRANSIENT_ERROR_RE = /\b(?:500|502|503|504)\b|bad gateway|service unavailable|gateway timeout|internal server error|temporarily unavailable|try again|没回来|超时|timed? ?out|EBUSY|EAGAIN/i;
const DEFAULT_COOLDOWN_MIN = 30;

/** Classify an LLM error by walking `err.cause` up to 4 levels deep. */
export function classifyLlmError(err) {
  let cur = err;
  const seen = new Set();
  for (let depth = 0; cur != null && depth < 4; depth++) {
    if (typeof cur === "object") {
      if (seen.has(cur)) break;
      seen.add(cur);
    }
    const status = Number(cur?.status ?? cur?.statusCode);
    const code = typeof cur?.code === "string" ? cur.code : "";
    const msg = typeof cur === "string" ? cur : String(cur?.message || "");
    const text = `${code} ${msg}`.trim();
    if (status === 429) return "usage-limit";
    if (status === 401 || status === 403) return "auth";
    if (CONFIG_ERROR_RE.test(text)) return "config";
    if (QUOTA_ERROR_RE.test(text)) return "usage-limit";
    if (AUTH_ERROR_RE.test(text)) return "auth";
    if (code === "ERR_STREAM_PREMATURE_CLOSE" || code === "UND_ERR_BODY_TIMEOUT" || STREAM_TERMINATED_RE.test(text)) {
      return "stream-terminated";
    }
    if (UNREACHABLE_ERROR_RE.test(text)) return "unreachable";
    if ((status >= 500 && status <= 504) || TRANSIENT_ERROR_RE.test(text)) return "transient";
    cur = typeof cur === "object" ? cur.cause : null;
  }
  return "unknown";
}
const coolingUntil = new Map();
let lastGoodProvider = "";

// API 会算钱：自动调用前先问人，同意后 30 分钟内不再问（进程内授权，重启失效）。
const API_GRANT_MS = 30 * 60000;
let apiGrantUntil = 0;
let apiDeniedUntil = 0;
let apiConsentAsker = null;

export function setJournalApiConsent(fn) {
  apiConsentAsker = typeof fn === "function" ? fn : null;
}

export function resetJournalFailoverState() {
  coolingUntil.clear();
  lastGoodProvider = "";
  apiGrantUntil = 0;
  apiDeniedUntil = 0;
}

async function hasApiConsent(cfg = {}, { automatic = false, fallback = false } = {}) {
  if (!automatic || cfg.autoLogApiConfirm === false) return true;
  const now = Date.now();
  if (now < apiGrantUntil) return true;
  // 刚拒绝过就别每轮都再弹一次，同一窗口内继续走本地规则。
  if (now < apiDeniedUntil) return false;
  // 没有地方能问、问不到人、或者没人应答，都按「不花这笔钱」处理。
  if (!apiConsentAsker) return false;
  let ok = false;
  try { ok = await Promise.resolve(apiConsentAsker({ provider: "api", fallback })); } catch { ok = false; }
  if (ok) apiGrantUntil = Date.now() + API_GRANT_MS;
  else apiDeniedUntil = Date.now() + API_GRANT_MS;
  return Boolean(ok);
}

const apiReady = (cfg = {}) => Boolean(String(cfg.autoLogApiUrl || "").trim() && String(cfg.autoLogModel || "").trim());

// 主来源 + 至多一个备用来源；开关关掉时和以前一样只问主来源。
export function journalProviderChain(cfg = {}, { homeDir = home(), env = process.env, platform = process.platform } = {}) {
  const primary = resolveJournalProvider(cfg, { homeDir, env, platform });
  if (!cfg.autoLogFailover) return /** @type {Array<{ id: string, primary?: boolean, model?: string }>} */ ([{ id: primary, primary: true }]);
  /** @type {Array<{ id: string, primary?: boolean, model?: string }>} */
  const chain = [{ id: primary, primary: true }];
  const backup = String(cfg.autoLogBackupProvider || "auto").trim() || "auto";
  const installed = detectJournalProviders({ homeDir, env, cfg, platform }).available.map((x) => x.id).filter((id) => id !== primary);
  let pick = backup === "auto" ? installed[0] || "" : backup;
  if (pick && pick !== primary && pick !== "api" && !installed.includes(pick) && apiReady(cfg)) pick = "api";
  if (pick && pick !== primary) {
    if (pick === "api") { if (apiReady(cfg)) chain.push({ id: "api", model: String(cfg.autoLogModel || "").trim() }); }
    else if (JOURNAL_PROVIDERS[pick]) chain.push({ id: pick, model: JOURNAL_PROVIDERS[pick].defaultModel || "" });
  }
  const now = Date.now();
  const warm = chain.filter((e) => !(coolingUntil.get(e.id) > now));
  const list = warm.length ? warm : chain;
  const good = list.findIndex((e) => e.id === lastGoodProvider);
  if (good > 0) list.unshift(list.splice(good, 1)[0]);
  return list;
}

/** @param {string} provider @param {string} prompt @param {Record<string, any>} [cfg] @param {{ polish?: boolean, env?: NodeJS.ProcessEnv, model?: string, primary?: boolean, onDelta?: any, signal?: any }} [opts] */
function runWithProvider(provider, prompt, cfg = {}, { polish = false, env = process.env, model, primary = false, onDelta = null, signal = null } = {}) {
  const spec = JOURNAL_PROVIDERS[provider];
  const polishModel = polish && String(cfg.roundPolishModel || "").trim();
  const picked = model !== undefined
    ? model
    : polishModel || String(cfg.autoLogModel || "").trim() || (provider === "codex" ? "" : spec?.defaultModel || "");
  const timeout = polish ? Math.max(5, Number(cfg.roundPolishTimeout) || 30) : Math.max(10, Number(cfg.autoLogTimeout) || 120);
  const system = polish ? "你是整理助手，只输出要求的结果，不补充解释。" : "";
  if (provider === "api") {
    return runOpenAiApi(prompt, {
      url: cfg.autoLogApiUrl || "",
      apiKey: cfg.autoLogApiKey || "",
      model: picked,
      timeout,
      system,
      onDelta,
      signal,
    });
  }
  const configured = (primary ? cfg.autoLogPath : "") || (spec ? cfg.delegate?.[spec.delegateKey]?.path : "") || "";
  const bin = resolveBin(spec?.binName || provider, configured, home(), env) || spec?.binName || provider;
  if (provider === "codex") return runCodex(prompt, { bin, model: picked, effort: cfg.autoLogEffort || "low", timeout, system, onDelta, signal });
  if (provider === "agy") return runAgy(prompt, { bin, model: picked || "gemini-3.8-flash-low", timeout, system, onDelta, signal });
  if (provider === "qodercli") return runQoderCli(prompt, { bin, model: picked, timeout, system, onDelta, signal });
  if (provider === "codebuddy") return runCodeBuddy(prompt, { bin, model: picked, timeout, system, onDelta, signal });
  if (provider === "deepseek") return runDeepseekCli(prompt, { bin, model: picked || "deepseek-chat", timeout, system, onDelta, signal });
  return runClaude(prompt, { bin, model: picked || "haiku", timeout, system, onDelta, signal });
}

// DeepSeek CLI：-p 一问一答，--output-format text 只要正文；包装脚本已把 key 和 HOME 准备好。
async function runDeepseekCli(prompt, { bin = "deepseek-ds", model = "deepseek-chat", timeout = 120, system = "", onDelta = null, signal = null } = {}) {
  if (signal?.aborted) throw createAbortError();
  const fullPrompt = flattenForCmd(`${system || JOURNAL_SYSTEM_PREFIX}\n\n${prompt}`, bin);
  const args = ["-p", fullPrompt, "--output-format", "text", "--skip-trust"];
  if (model) args.push("-m", model);
  const { code, out, err } = await runProcess(bin, args, { label: "deepseek", timeout, signal });
  const text = String(out || "").trim();
  if (!text) throw new Error((err || t("deepseek 退出码 {code}", { code })).trim().slice(-400));
  safeEmitDelta(onDelta, text, text);
  return text;
}

export async function runJournalModel(prompt, cfg = {}, { polish = false, env = process.env, automatic = false, onDelta = null, signal = null } = {}) {
  if (signal?.aborted) throw createAbortError();
  const chain = journalProviderChain(cfg, { env });
  const cooldownMs = Math.max(1, Number(cfg.autoLogCooldownMin) || DEFAULT_COOLDOWN_MIN) * 60000;
  let lastError = null;
  for (let i = 0; i < chain.length; i++) {
    const entry = chain[i];
    let emitted = false;
    const trackedOnDelta = typeof onDelta === "function"
      ? (delta, acc) => {
        emitted = true;
        onDelta(delta, acc);
      }
      : null;
    try {
      if (entry.id === "api" && !(await awaitWithAbort(hasApiConsent(cfg, { automatic, fallback: !entry.primary }), signal))) {
        throw new Error(t("没有授权调用 API（会产生费用），这次先用会话标题记"));
      }
      if (signal?.aborted) throw createAbortError();
      const out = await runWithProvider(entry.id, prompt, cfg, {
        polish,
        env,
        model: entry.model,
        primary: entry.primary,
        onDelta: trackedOnDelta,
        signal,
      });
      lastGoodProvider = entry.id;
      return out;
    } catch (e) {
      lastError = e;
      if (signal?.aborted || isAbortError(e) || emitted) throw e;
      const category = classifyLlmError(e);
      // 配置没填全时换一家也没用，直接报出来。
      if (chain.length === 1 || category === "config") throw e;
      if (category === "usage-limit" || category === "auth") {
        coolingUntil.set(entry.id, Date.now() + cooldownMs);
      }
      if (i === chain.length - 1) throw e;
    }
  }
  throw lastError || new Error("no usable journal provider");
}

export async function testJournalModel(cfg = {}) {
  const raw = await runJournalModel("只回复：OK", cfg, { polish: true });
  return String(raw || "").trim();
}

// 模型没装 / 没登录时的兜底名字：从会话标题或用户第一句话里浓缩成简短总结标题
export function safeLabel(s, max = 40) {
  if (max <= 40) return summarizeAutoTitle(s, Math.min(max, 22));
  const t0 = stripTaskKeyword(String(s || "").replace(/[\r\n←`*=~[\]|]/g, " "), { allowBullet: true })
    .replace(/(\d)[:：](\d)/g, "$1.$2")
    .replace(/\s+/g, " ")
    .replace(/[。；;，,\s]+$/, "")
    .trim();
  const chars = [...t0];
  return (chars.length > max ? chars.slice(0, max).join("").trim() + "…" : t0).slice(0, max + 1);
}
