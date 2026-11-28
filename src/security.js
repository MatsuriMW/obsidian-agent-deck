// Local security boundaries: secret resolution/redaction, permission policy guards, and terminal quoting.

import fs from "fs";
import os from "os";
import path from "path";
import { spawn, execFile } from "node:child_process";
import { agentDeckHomeDir, expandHome, stripWinLongPrefix } from "./platform.js";

export const DEFAULT_SECRETS_FILE = () => path.join(agentDeckHomeDir(), "secrets.json");

const SECRET_PATTERNS = [
  /(Bearer\s+)[A-Za-z0-9._~+/-]{8,}=*/gi,
  /\bsk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{12,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{16,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /((?:ANTHROPIC|OPENAI|DEEPSEEK|DASHSCOPE|OPENROUTER|GEMINI)_(?:API_KEY|AUTH_TOKEN)\s*[:=]\s*["']?)[^\s"'`]+/gi,
];

/** Redact API keys, Bearer tokens, and common secret patterns from logs or diagnostics. */
export function redactSecrets(value) {
  let out = String(value ?? "");
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (match, prefix) => (prefix ? `${prefix}[REDACTED]` : "[REDACTED]"));
  }
  return out;
}

function readSecretsMap(secretsFile = DEFAULT_SECRETS_FILE()) {
  try {
    const raw = fs.readFileSync(secretsFile, "utf8");
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Resolve credentials without forcing plaintext keys into synced Vault data.json.
 * Supports `env:VAR_NAME`, `secret:KEY_NAME` (~/.agent-deck/secrets.json), or raw value.
 */
export function resolveSecret(rawValue, { env = process.env, secretsFile = DEFAULT_SECRETS_FILE() } = {}) {
  const val = String(rawValue || "").trim();
  if (!val) return "";
  if (val.startsWith("env:")) {
    const name = val.slice(4).trim();
    return name ? String(env?.[name] || "").trim() : "";
  }
  if (val.startsWith("secret:")) {
    const name = val.slice(7).trim();
    if (!name) return "";
    const map = readSecretsMap(secretsFile);
    return String(map[name] || "").trim();
  }
  return val;
}

/** Persist a named secret outside the Obsidian Vault with owner-only permissions (0600). */
export function saveExternalSecret(name, value, { secretsFile = DEFAULT_SECRETS_FILE() } = {}) {
  const key = String(name || "").trim();
  if (!key) throw new Error("Secret name is required");
  const dir = path.dirname(secretsFile);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const map = readSecretsMap(secretsFile);
  const nextVal = String(value || "").trim();
  if (nextVal) map[key] = nextVal;
  else delete map[key];
  fs.writeFileSync(secretsFile, JSON.stringify(map, null, 2) + "\n", { mode: 0o600 });
  try { fs.chmodSync(secretsFile, 0o600); } catch { /* Windows ignores POSIX mode */ }
  return secretsFile;
}

const HIGH_RISK_SHELL_RE = [
  { id: "destructive_rm", re: /\brm\s+(?:-[a-z]*r[a-z]*f|-[a-z]*f[a-z]*r|--recursive\s+--force|--no-preserve-root)\b/i },
  { id: "pipe_to_shell", re: /\b(?:curl|wget)\b[^|\n]*\|\s*(?:ba|z|da)?sh\b/i },
  { id: "privilege_escalation", re: /(?:^|[\n;&|]\s*)sudo\b/i },
  { id: "disk_format", re: /\b(?:mkfs(?:\.[a-z0-9]+)?|dd\s+if=)\b/i },
  { id: "world_writable", re: /\bchmod\s+(?:-R\s+)?777\b/i },
  { id: "force_push", re: /\bgit\s+push\b[^\n]*(?:--force(?:-with-lease)?|\s-f\b)/i },
];

const SENSITIVE_PATH_RE = /(?:^|[\\/])(?:\.ssh|\.aws|\.gnupg|\.kube|secrets\.json|\.env(?:\.[^\\/\s]+)?)(?:$|[\\/])|^\/etc\/(?:passwd|shadow|sudoers)$/i;

function realResolved(p) {
  const cleaned = stripWinLongPrefix(p, { uncStyle: "posix" });
  const winDrive = /^[a-z]:[\\/]/i.test(cleaned) || cleaned.startsWith("//");
  const abs = (process.platform === "win32" || !winDrive) ? path.resolve(cleaned) : cleaned;
  let real = abs;
  try {
    const fn = fs.realpathSync?.native || fs.realpathSync;
    real = stripWinLongPrefix(fn(abs), { uncStyle: "posix" });
  } catch { /* non-existent target uses cleaned/resolved path */ }
  const slash = real.replace(/\\/g, "/");
  return /^[a-z]:\//i.test(slash) ? slash[0].toUpperCase() + slash.slice(1) : slash;
}

function normalizeRoot(dir) {
  const s = String(dir || "").trim();
  return s ? realResolved(s) : "";
}

function isInsideRoot(targetPath, root) {
  if (!targetPath || !root) return false;
  const real = realResolved(targetPath);
  const isWinPair = process.platform === "win32" || (/^(?:[a-z]:\/|\/\/)/i.test(real) && /^(?:[a-z]:\/|\/\/)/i.test(root));
  if (isWinPair) {
    const rel = path.posix.relative(root.toLowerCase(), real.toLowerCase());
    return rel === "" || (!rel.startsWith("..") && !path.posix.isAbsolute(rel));
  }
  const rel = path.relative(root, real);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

function extractToolPaths(toolCall) {
  const out = [];
  const push = (v) => {
    const s = stripWinLongPrefix(v, { uncStyle: "posix" });
    if (!s) return;
    if (/^~[\\/]/.test(s)) {
      out.push(expandHome(s, os.homedir()));
    } else if (/^[a-z]:[\\/]/i.test(s) || /^\\\\[^\\]+\\[^\\]+/.test(s) || path.isAbsolute(s)) {
      out.push(s);
    }
  };
  const input = toolCall?.rawInput && typeof toolCall.rawInput === "object" ? toolCall.rawInput : {};
  for (const key of ["path", "filePath", "file_path", "target", "targetPath", "cwd", "dir"]) {
    push(input[key]);
  }
  for (const loc of Array.isArray(toolCall?.locations) ? toolCall.locations : []) {
    push(loc?.path);
  }
  return [...new Set(out)];
}

function extractToolText(toolCall) {
  const parts = [toolCall?.title, toolCall?.kind];
  if (typeof toolCall?.rawInput === "string") parts.push(toolCall.rawInput);
  else if (toolCall?.rawInput && typeof toolCall.rawInput === "object") {
    for (const k of ["command", "cmd", "script", "args", "url"]) {
      if (toolCall.rawInput[k]) parts.push(String(toolCall.rawInput[k]));
    }
  }
  return parts.filter(Boolean).join("\n");
}

export function matchesAllowlistRule(rule, { text = "", paths = [], risk = "" } = {}) {
  const raw = String(rule || "").trim();
  if (!raw || raw.startsWith("#")) return false;
  const lowerText = String(text || "").toLowerCase();
  const normPaths = (paths || []).map((p) => String(p || "").replace(/\\/g, "/"));
  if (/^risk:/i.test(raw)) {
    const target = raw.slice(5).trim().toLowerCase();
    return Boolean(target && String(risk || "").toLowerCase() === target);
  }
  if (/^path:/i.test(raw)) {
    let prefix = raw.slice(5).trim();
    if (!prefix) return false;
    if (/^~[\\/]/.test(prefix)) prefix = expandHome(prefix, os.homedir());
    const normPrefix = stripWinLongPrefix(prefix, { uncStyle: "posix" }).replace(/\\/g, "/");
    return normPaths.some((p) => {
      const np = stripWinLongPrefix(p, { uncStyle: "posix" });
      return process.platform === "win32" || /^[a-z]:\//i.test(normPrefix)
        ? np.toLowerCase() === normPrefix.toLowerCase() || np.toLowerCase().startsWith((normPrefix.endsWith("/") ? normPrefix : `${normPrefix}/`).toLowerCase())
        : np === normPrefix || np.startsWith(normPrefix.endsWith("/") ? normPrefix : `${normPrefix}/`) || np.startsWith(normPrefix);
    }) || lowerText.includes(normPrefix.toLowerCase());
  }
  if (/^cmd:/i.test(raw)) {
    const needle = raw.slice(4).trim().toLowerCase();
    return Boolean(needle && lowerText.includes(needle));
  }
  const needle = raw.toLowerCase();
  return lowerText.includes(needle) || normPaths.some((p) => p.toLowerCase().includes(needle));
}

function findMatchingAllowlist(allowlist, ctx) {
  if (!Array.isArray(allowlist) || !allowlist.length) return "";
  for (const rule of allowlist) {
    if (matchesAllowlistRule(rule, ctx)) return String(rule).trim();
  }
  return "";
}

/**
 * Guard autoApprove against lethal-trifecta escalation:
 * even when autoApprove=true, destructive shell commands, sensitive credential paths,
 * and explicit writes/deletes outside allowed workspace roots escalate to manual approval
 * unless explicitly matched by a user-configured allowlist rule.
 */
export function evaluatePermissionPolicy(toolCall, { cwd = "", vaultPath = "", autoApprove = false, allowlist = [] } = {}) {
  if (!autoApprove) {
    return { allowAuto: false, escalated: false, risk: "", reason: "manual" };
  }
  const text = extractToolText(toolCall);
  const paths = extractToolPaths(toolCall);
  const decide = (risk, reason) => {
    const matched = findMatchingAllowlist(allowlist, { text, paths, risk });
    if (matched) return { allowAuto: true, escalated: false, risk: "", reason: "allowlisted", allowlistRule: matched };
    return { allowAuto: false, escalated: true, risk, reason };
  };
  for (const rule of HIGH_RISK_SHELL_RE) {
    if (rule.re.test(text)) {
      return decide(rule.id, `high_risk_command:${rule.id}`);
    }
  }
  for (const p of paths) {
    if (SENSITIVE_PATH_RE.test(p)) {
      return decide("sensitive_path", "sensitive_path");
    }
  }
  const roots = [normalizeRoot(cwd), normalizeRoot(vaultPath)].filter(Boolean);
  const kind = String(toolCall?.kind || "").toLowerCase();
  const isMutating = /edit|write|delete|remove|move|exec|execute|shell/.test(kind) || /\b(?:delete|remove|write|rm)\b/i.test(String(toolCall?.title || ""));
  if (roots.length && isMutating) {
    for (const p of paths) {
      if (!roots.some((r) => isInsideRoot(p, r))) {
        return decide("outside_workspace", "outside_workspace");
      }
    }
  }
  return { allowAuto: true, escalated: false, risk: "", reason: "policy_ok" };
}

/** Escape a string safely for embedding inside an AppleScript double-quoted literal. */
export function appleScriptString(value) {
  const clean = String(value ?? "").replace(/[\r\n\0]+/g, " ");
  return `"${clean.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

/** Generate a collision-free Warp launch configuration stem from a task/session seed. */
export function safeWarpConfigName(seed = "") {
  const slug = String(seed || "")
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24);
  const stamp = Date.now().toString(36);
  return slug ? `agent-deck-${slug}-${stamp}` : `agent-deck-${stamp}`;
}

/** Spawn a CLI binary safely, quoting arguments for Windows .cmd/.bat shims. */
export function spawnCli(bin, args = [], opts = {}) {
  const b = String(bin || "");
  if (process.platform === "win32" && /\.(?:cmd|bat)$/i.test(b)) {
    const q = (s) => {
      const str = String(s ?? "");
      return /[\s"&|<>^()%]/.test(str) || str === "" ? `"${str.replace(/"/g, '\\"')}"` : str;
    };
    return spawn(q(b), args.map(q), { ...opts, shell: true, windowsHide: true });
  }
  if (process.platform === "win32") {
    return spawn(b, args, { windowsHide: true, ...opts });
  }
  return spawn(b, args, opts);
}

/** Terminate a spawned CLI process (and its tree on Windows .cmd shims). */
export function killChildProcess(child, signal = "SIGTERM") {
  if (!child) return;
  if (process.platform === "win32" && child.pid) {
    if (child.exitCode !== null || child.signalCode !== null) return;
    try {
      const killer = execFile(
        "taskkill",
        ["/PID", String(child.pid), "/T", "/F"],
        { windowsHide: true },
        (err) => {
          if (err && child.exitCode === null && child.signalCode === null) {
            try { child.kill(signal); } catch { /* gone */ }
          }
        },
      );
      if (typeof killer?.unref === "function") killer.unref();
      return;
    } catch {
      // Fall back to direct kill if taskkill cannot be spawned.
    }
  }
  try { child.kill(signal); } catch { /* gone */ }
}

/**
 * Execute a short-lived CLI command safely via `spawnCli` with Windows `.cmd`/`.bat` handling,
 * hidden console windows, buffer caps, and timeout tree cleanup.
 */
export function execCli(bin, args = [], { env, cwd, timeout = 0, maxBuffer = 1 << 20 } = {}) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnCli(bin, args, {
        ...(env ? { env } : {}),
        ...(cwd ? { cwd } : {}),
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (err) {
      resolve({ ok: false, code: null, stdout: "", stderr: "", error: err, timedOut: false });
      return;
    }

    const outChunks = [];
    const errChunks = [];
    let outBytes = 0;
    let errBytes = 0;
    let settled = false;
    let timedOut = false;
    let overflowErr = null;
    let timer = null;
    let forceKillTimer = null;

    const finish = (code, err = null) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      const stdout = Buffer.concat(outChunks).toString("utf8");
      const stderr = Buffer.concat(errChunks).toString("utf8");
      const error = err || overflowErr || (timedOut ? Object.assign(new Error("Process timed out"), { code: "ETIMEDOUT" }) : null);
      resolve({
        ok: !error && code === 0,
        code: typeof code === "number" ? code : null,
        stdout,
        stderr,
        error,
        timedOut,
      });
    };

    const escalateTermination = () => {
      killChildProcess(child);
      if (forceKillTimer) return;
      forceKillTimer = setTimeout(() => {
        if (settled) return;
        try { if (process.platform !== "win32") child.kill("SIGKILL"); } catch { /* gone */ }
        try { child.stdout?.destroy(); } catch { /* ignore */ }
        try { child.stderr?.destroy(); } catch { /* ignore */ }
        finish(null);
      }, 500);
      if (typeof forceKillTimer.unref === "function") forceKillTimer.unref();
    };

    if (timeout > 0) {
      timer = setTimeout(() => {
        timedOut = true;
        escalateTermination();
      }, timeout);
      if (typeof timer.unref === "function") timer.unref();
    }

    const pushChunk = (chunks, len, chunk, isOut) => {
      const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
      if (len + buf.length > maxBuffer) {
        if (!overflowErr) {
          overflowErr = new Error(`maxBuffer (${maxBuffer}) exceeded`);
          escalateTermination();
        }
        return len;
      }
      chunks.push(buf);
      if (isOut) outBytes += buf.length;
      else errBytes += buf.length;
      return len + buf.length;
    };

    child.stdout?.on("data", (d) => pushChunk(outChunks, outBytes, d, true));
    child.stderr?.on("data", (d) => pushChunk(errChunks, errBytes, d, false));
    child.on("error", (err) => finish(null, err));
    child.on("close", (code) => finish(code, null));
  });
}

/**
 * Check whether an external desktop application process is running across Windows, macOS, and Linux.
 */
export function checkProcessRunning({
  platform = process.platform,
  exec = execFile,
  winFilter = "",
  matchWin,
  matchDarwin,
  matchLinux,
  timeout = 2000,
  maxBuffer = 1 << 20,
} = {}) {
  const cmd = platform === "win32" ? "tasklist" : platform === "darwin" ? "/bin/ps" : "ps";
  const args = platform === "win32" ? ["/FI", winFilter, "/FO", "CSV", "/NH"] : ["-eo", "comm="];
  return new Promise((resolve) => {
    exec(cmd, args, { timeout, maxBuffer, windowsHide: platform === "win32" }, (err, out) => {
      if (err) return resolve(false);
      const text = String(out || "");
      if (platform === "win32") return resolve(Boolean(matchWin?.(text)));
      const lines = text.split("\n");
      if (platform === "darwin") return resolve(lines.some((line) => Boolean(matchDarwin?.(line.trim()))));
      return resolve(lines.some((line) => Boolean(matchLinux?.(line.trim()))));
    });
  });
}
