// Agent binary discovery, Windows batch launcher unwrapping, trusted directories, and unified CLI capture.
import fs from "fs";
import path from "path";
import os from "os";
import { getAgentCapability } from "./agent-registry.js";
import { redactSecrets, spawnCli, killChildProcess } from "./security.js";
import {
  expandedPathEntries,
  findInPathDirs,
  resetLoginShellPathCache,
  resolveLoginShellPath,
  resetSystemProxyCache,
  parseScutilProxy,
  parseWindowsRegProxy,
  cleanEnv,
} from "./cli-env.js";
import { expandHome, isTempPath, osLocalAppDataDir, osUserDataDir, resolveNodeBinary, sameFolder, splitShellArgs, stripWinLongPrefix } from "./infra/platform.js";
import { t } from "./i18n.js";

export {
  expandedPathEntries,
  findInPathDirs,
  resetLoginShellPathCache,
  resolveLoginShellPath,
  resetSystemProxyCache,
  parseScutilProxy,
  parseWindowsRegProxy,
  cleanEnv,
  splitShellArgs,
};

const fsp = fs.promises;
const home = () => os.homedir();
const norm = (p) => expandHome(stripWinLongPrefix(p), home());

function hermesBinLocations(name) {
  if (process.platform === "win32") {
    const localAppData = osLocalAppDataDir({ homeDir: home(), platform: "win32" });
    return [
      path.join(home(), ".local", "bin", `${name}.exe`),
      path.join(home(), ".local", "bin", `${name}.cmd`),
      path.join(localAppData, "uv", "tools", "hermes-agent", "Scripts", `${name}.exe`),
      path.join(home(), ".local", "share", "uv", "tools", "hermes-agent", "Scripts", `${name}.exe`),
      path.join(home(), ".local", "share", "uv", "tools", "hermes-agent", "bin", name),
    ];
  }
  return [
    path.join(home(), `.local/bin/${name}`),
    path.join(home(), `.local/share/uv/tools/hermes-agent/bin/${name}`),
    `/opt/homebrew/bin/${name}`,
    `/usr/local/bin/${name}`,
  ];
}

const AGENT_BINARY_SPECS = {
  codex: {
    fallback: "codex",
    candidates: () => [
      "/Applications/Codex.app/Contents/Resources/codex",
      "/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex",
      path.join(home(), "Applications/Codex.app/Contents/Resources/codex"),
      path.join(home(), ".local/bin/codex"),
      path.join(home(), ".npm-global/bin/codex"),
      path.join(home(), ".bun/bin/codex"),
      "/opt/homebrew/bin/codex",
      "/usr/local/bin/codex",
    ],
  },
  dsh: {
    fallback: "dsh",
    candidates: () => [
      "/Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh",
      path.join(home(), "Applications/DeepSeek Harness.app/Contents/Resources/runtime/cli/bin/dsh"),
      path.join(home(), ".local/bin/dsh"),
      path.join(home(), ".npm-global/bin/dsh"),
      "/opt/homebrew/bin/dsh",
      "/usr/local/bin/dsh",
    ],
  },
  antigravity: {
    fallback: "agy",
    candidates: () => process.platform === "win32"
      ? [
          path.join(home(), ".local", "bin", "agy.exe"),
          path.join(home(), ".gemini", "antigravity-cli", "bin", "agy.exe"),
          path.join(osLocalAppDataDir({ homeDir: home(), platform: "win32" }), "Programs", "antigravity-cli", "agy.exe"),
          path.join(home(), ".npm-global", "bin", "agy.cmd"),
        ]
      : [
          path.join(home(), ".local/bin/agy"),
          path.join(home(), ".npm-global/bin/agy"),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          "/Applications/Antigravity.app/Contents/Resources/bin/agy",
          "/Applications/Antigravity.app/Contents/Resources/app/bin/agy",
          path.join(home(), "Applications/Antigravity.app/Contents/Resources/app/bin/agy"),
        ],
  },
  opencode: {
    fallback: "opencode",
    candidates: () => [
      "/Applications/OpenCode.app/Contents/Resources/opencode-cli",
      path.join(home(), "Applications/OpenCode.app/Contents/Resources/opencode-cli"),
      path.join(home(), ".opencode/bin/opencode"),
      path.join(home(), ".local/bin/opencode"),
      path.join(home(), ".npm-global/bin/opencode"),
      path.join(home(), ".bun/bin/opencode"),
      "/opt/homebrew/bin/opencode",
      "/usr/local/bin/opencode",
    ],
  },
  qoder: {
    fallback: "qodercli",
    candidates: () => [
      path.join(home(), ".qoder/bin/qodercli/qodercli"),
      path.join(home(), ".local/bin/qodercli"),
      path.join(home(), ".local/bin/qoder"),
      path.join(home(), ".qoder/entry/qoder"),
      "/opt/homebrew/bin/qodercli",
      "/usr/local/bin/qodercli",
    ],
  },
  workbuddy: {
    fallback: "codebuddy",
    candidates: () => [
      path.join(home(), ".local/bin/codebuddy"),
      path.join(home(), ".npm-global/bin/codebuddy"),
      "/opt/homebrew/bin/codebuddy",
      "/usr/local/bin/codebuddy",
    ],
  },
  hermes: {
    fallback: "hermes-acp",
    candidates: () => [
      ...hermesBinLocations("hermes-acp"),
      ...hermesBinLocations("hermes"),
    ],
  },
  gemini: {
    fallback: "gemini",
    candidates: () => [
      path.join(home(), ".local/bin/gemini"),
      path.join(home(), ".npm-global/bin/gemini"),
      path.join(home(), ".bun/bin/gemini"),
      "/opt/homebrew/bin/gemini",
      "/usr/local/bin/gemini",
    ],
  },
  cursor: {
    fallback: "agent",
    altFallbacks: ["cursor-agent"],
    candidates: () => {
      const h = home();
      const workerBins = ["Grok Build", "GrokBuild", "grok-build", "Cursor"].map((app) => path.join(
        osUserDataDir({ homeDir: h, platform: process.platform }),
        app,
        "User",
        "globalStorage",
        "anysphere.cursor-agent-worker",
        "agent-cli",
        ".local",
        "bin",
      ));
      return process.platform === "win32"
        ? [
            path.join(osLocalAppDataDir({ homeDir: h, platform: "win32" }), "cursor-agent", "agent.cmd"),
            path.join(osLocalAppDataDir({ homeDir: h, platform: "win32" }), "cursor-agent", "agent.exe"),
            path.join(osLocalAppDataDir({ homeDir: h, platform: "win32" }), "grok-build-agent", "agent.cmd"),
            path.join(osLocalAppDataDir({ homeDir: h, platform: "win32" }), "grok-build-agent", "agent.exe"),
            path.join(h, ".local", "bin", "agent.exe"),
            path.join(h, ".local", "bin", "agent.cmd"),
            path.join(h, ".local", "bin", "cursor-agent.exe"),
            path.join(h, ".local", "bin", "cursor-agent.cmd"),
            ...workerBins.flatMap((dir) => ["cursor-agent.exe", "cursor-agent.cmd", "agent.exe", "agent.cmd"].map((bin) => path.join(dir, bin))),
          ]
        : [
            path.join(h, ".local/bin/agent"),
            path.join(h, ".local/bin/cursor-agent"),
            "/opt/homebrew/bin/agent",
            "/usr/local/bin/agent",
            ...workerBins.flatMap((dir) => ["cursor-agent", "agent"].map((bin) => path.join(dir, bin))),
          ];
    },
  },
  trae: {
    fallback: "traecli",
    altFallbacks: ["trae-cli"],
    candidates: () => process.platform === "win32"
      ? [
          path.join(home(), ".local", "bin", "traecli.exe"),
          path.join(home(), ".local", "bin", "traecli.cmd"),
          path.join(home(), ".trae", "bin", "traecli.exe"),
          path.join(home(), ".trae-cn", "bin", "traecli.exe"),
          path.join(osUserDataDir({ homeDir: home(), platform: "win32" }), "npm", "traecli.cmd"),
        ]
      : [
          path.join(home(), ".local/bin/traecli"),
          path.join(home(), ".trae/bin/traecli"),
          path.join(home(), ".trae-cn/bin/traecli"),
          "/opt/homebrew/bin/traecli",
          "/usr/local/bin/traecli",
        ],
  },
  minimax: {
    fallback: "mcode",
    candidates: () => [
      path.join(home(), ".minimax-code/bin/mcode"),
      path.join(home(), ".local/bin/mcode"),
      path.join(home(), ".npm-global/bin/mcode"),
      path.join(home(), ".bun/bin/mcode"),
      "/opt/homebrew/bin/mcode",
      "/usr/local/bin/mcode",
    ],
  },
  t3code: {
    fallback: "t3",
    candidates: () => [
      path.join(home(), ".t3/bin/t3"),
      path.join(home(), ".local/bin/t3"),
      "/opt/homebrew/bin/t3",
      "/usr/local/bin/t3",
    ],
  },
  kimicode: {
    fallback: "kimi",
    altFallbacks: ["kimi-code"],
    candidates: () => process.platform === "win32"
      ? [
          path.join(home(), ".local", "bin", "kimi.exe"),
          path.join(home(), ".local", "bin", "kimi.cmd"),
          path.join(home(), ".local", "bin", "kimi-code.exe"),
          path.join(home(), ".local", "bin", "kimi-code.cmd"),
          path.join(osUserDataDir({ homeDir: home(), platform: "win32" }), "npm", "kimi.cmd"),
        ]
      : [
          path.join(home(), ".local/bin/kimi"),
          path.join(home(), ".local/bin/kimi-code"),
          path.join(home(), ".npm-global/bin/kimi"),
          path.join(home(), ".bun/bin/kimi"),
          "/opt/homebrew/bin/kimi",
          "/usr/local/bin/kimi",
        ],
  },
  claude: {
    fallback: "claude",
    candidates: () => [
      path.join(home(), ".local/bin/claude"),
      path.join(home(), ".npm-global/bin/claude"),
      path.join(home(), ".bun/bin/claude"),
      "/opt/homebrew/bin/claude",
      "/usr/local/bin/claude",
      "/usr/bin/claude",
    ],
  },
};

function expandCandidateExts(p, platform = process.platform) {
  if (platform === "win32" && !/\.(?:exe|cmd|bat|com)$/i.test(p)) {
    return [`${p}.exe`, `${p}.cmd`, `${p}.bat`, p];
  }
  return [p];
}

function resolveBinaryInEnv(configured, candidates, names) {
  const custom = configured && String(configured).trim();
  if (custom) {
    const p = norm(custom);
    for (const cand of expandCandidateExts(p)) {
      try { if (fs.statSync(cand).isFile()) return cand; } catch { /* next */ }
    }
    return findInPathDirs(custom, expandedPathEntries());
  }
  for (const p of candidates) {
    for (const cand of expandCandidateExts(p)) {
      try { if (fs.statSync(cand).isFile()) return cand; } catch { /* next */ }
    }
  }
  const dirs = expandedPathEntries();
  for (const name of names) {
    const hit = findInPathDirs(name, dirs);
    if (hit) return hit;
  }
  return "";
}

function findBinary(configured, candidates, fallback, altFallbacks = []) {
  const custom = configured && String(configured).trim();
  if (custom) return norm(custom);
  return resolveBinaryInEnv("", candidates, [fallback, ...altFallbacks]) || fallback;
}

export function resolveInstalledAgentBinary(agent, configured = "") {
  const spec = AGENT_BINARY_SPECS[agent];
  if (!spec) return resolveBinaryInEnv(configured, [], agent ? [agent] : []);
  return resolveBinaryInEnv(configured, spec.candidates(), [spec.fallback, ...(spec.altFallbacks || [])]);
}

// 能否无人值守地后台执行：要有后台 runner；声明 handoffFallback 的 Agent 还得本机装了 CLI，否则只能复制交接。
export function canRunInBackground(agent, configured = "") {
  const cap = getAgentCapability(agent);
  if (!cap.delegate) return false;
  return !cap.handoffFallback || Boolean(resolveInstalledAgentBinary(agent, configured));
}

export function resolveWindowsTerminalCli(bin, { platform = process.platform, pathDirs = null } = {}) {
  if (!/\.(?:cmd|bat)$/i.test(bin)) return { bin, prefix: [] };
  const useWinPath = platform === "win32" && (/^[a-zA-Z]:[\\/]|^\\\\/.test(bin) || process.platform === "win32");
  const pathImpl = useWinPath ? path.win32 : path;
  const dir = pathImpl.dirname(bin);
  try {
    const source = fs.readFileSync(bin, "utf8").trim();
    const direct = /^@echo off\r?\n\s*"%~dp0\\?([^"\\/%\r\n]+\.exe)" %\*$/i.exec(source);
    if (direct) {
      const executable = pathImpl.join(dir, direct[1]);
      if (fs.statSync(executable).isFile()) return { bin: executable, prefix: [] };
    }
    const npm = /^@ECHO off\r?\n\s*GOTO start\r?\n\s*:find_dp0\r?\n\s*SET dp0=%~dp0\r?\n\s*EXIT \/b\r?\n\s*:start\r?\n\s*SETLOCAL\r?\n\s*CALL :find_dp0\r?\n\s*IF EXIST "%dp0%\\node\.exe" \(\r?\n\s*SET "_prog=%dp0%\\node\.exe"\r?\n\s*\) ELSE \(\r?\n\s*SET "_prog=node"(?:\r?\n\s*SET PATHEXT=%PATHEXT:;\.JS;=;%)?\r?\n\s*\)\r?\n\s*endLocal & goto #_undefined_# 2>NUL \|\| title %COMSPEC% & (?:set PATHEXT=%PATHEXT:;\.JS;=;% & )?"%_prog%"(?:\s+([^"&|<>%!^\r\n]+?))?\s+"%dp0%\\([^"%\r\n]+)" %\*$/i.exec(source);
    if (npm) {
      const nodeArgs = npm[1] ? npm[1].trim().split(/\s+/).filter(Boolean) : [];
      if (nodeArgs.some((arg) => !/^--?[A-Za-z0-9][A-Za-z0-9._=:/-]*$/.test(arg))) return null;
      const relEntry = useWinPath ? npm[2] : npm[2].replace(/\\/g, "/");
      const entry = pathImpl.resolve(dir, relEntry);
      if (!fs.statSync(entry).isFile()) return null;
      const searchDirs = Array.isArray(pathDirs) ? [dir, ...pathDirs] : [dir, ...expandedPathEntries()];
      const node = findInPathDirs("node.exe", searchDirs, { platform: "win32" })
        || (Array.isArray(pathDirs) ? "" : resolveNodeBinary({
          platform: "win32",
          execPath: process.platform === "win32" ? process.execPath : "",
        }));
      if (node) return { bin: node, prefix: [...nodeArgs, entry] };
    }
  } catch { /* unresolved batch entry point */ }
  return null;
}

export function uninstalledAgentsFor(plugin, available = []) {
  const pool = Array.isArray(available) ? available.filter(Boolean) : [];
  if (!pool.length) return new Set();
  const missing = new Set();
  for (const id of pool) {
    const cap = getAgentCapability(id);
    const configured = plugin?.settings?.delegate?.[id]?.path || cap.acpCommand || "";
    if (!resolveInstalledAgentBinary(id, configured)) missing.add(id);
  }
  return missing.size < pool.length ? missing : new Set();
}

export function findAgentBinary(agent, configured = "") {
  const spec = AGENT_BINARY_SPECS[agent];
  if (!spec) {
    const custom = configured && String(configured).trim();
    return custom ? norm(custom) : agent || "";
  }
  return findBinary(configured, spec.candidates(), spec.fallback, spec.altFallbacks || []);
}

export function findHermesCliBinary(configured = "", { platform = process.platform } = {}) {
  const custom = configured && String(configured).trim();
  if (custom) {
    const normalized = norm(custom);
    if (path.basename(normalized).replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase() === "hermes-acp") {
      const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
      for (const ext of exts) {
        const sibling = path.join(path.dirname(normalized), `hermes${ext}`);
        try { if (fs.existsSync(sibling)) return sibling; } catch { /* fallback below */ }
      }
    } else return normalized;
  }
  return findBinary("", hermesBinLocations("hermes"), "hermes");
}

export async function resolveExecutableWithFallback(bin, fallbackName = "") {
  if (!bin) return bin;
  if (bin.includes("/") || bin.includes("\\")) {
    try { if (fs.existsSync(bin)) return bin; } catch { /* try shell fallback if bare name available */ }
  }
  if (process.platform === "win32") {
    const hit = findInPathDirs(fallbackName || path.basename(bin), expandedPathEntries());
    return hit || bin;
  }
  const shellPath = await resolveLoginShellPath();
  if (!shellPath) return bin;
  const hit = findInPathDirs(fallbackName || path.basename(bin), shellPath.split(":").filter(Boolean));
  return hit || bin;
}

export const findDshBinary = (configured = "") => findAgentBinary("dsh", configured);
export const findAgyBinary = (configured = "") => findAgentBinary("antigravity", configured);
export const findOpenCodeBinary = (configured = "") => findAgentBinary("opencode", configured);
export const findQoderBinary = (configured = "") => findAgentBinary("qoder", configured);
export const findWorkbuddyBinary = (configured = "") => findAgentBinary("workbuddy", configured);
export const findClaudeBinary = (configured = "") => findAgentBinary("claude", configured);
export const findT3Binary = (configured = "") => findAgentBinary("t3code", configured);

function pickTrusted(list, vaultPath) {
  const vaultHit = (list || []).find((p) => sameFolder(p, vaultPath));
  if (vaultHit) return vaultHit;
  const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
  const normCmp = (p) => stripWinLongPrefix(p).replace(/\\/g, "/").replace(/\/+$/, "");
  const isAncestor = (parent, child) => {
    const a = normCmp(parent);
    const b = normCmp(child);
    if (!a || !b) return false;
    return (process.platform === "win32" || /^[a-z]:\//i.test(a))
      ? b.toLowerCase().startsWith(a.toLowerCase() + "/")
      : b.startsWith(a + "/");
  };
  const trusted = (list || []).map((p) => stripWinLongPrefix(p)).filter((p) => isDir(p) && !isTempPath(p));
  const notAncestor = trusted.filter((p) => !sameFolder(p, vaultPath) && !isAncestor(p, vaultPath));
  notAncestor.sort((a, b) => a.length - b.length);
  if (notAncestor.length) return notAncestor[0];
  trusted.sort((a, b) => a.length - b.length);
  return trusted[0] || vaultPath;
}

export async function findTrustedDir(vaultPath) {
  try {
    const projects = JSON.parse(await fsp.readFile(path.join(home(), ".claude.json"), "utf8")).projects || {};
    return pickTrusted(Object.keys(projects).filter((p) => projects[p] && projects[p].hasTrustDialogAccepted), vaultPath);
  } catch { return vaultPath; }
}

export function parseCodexTrustedDirs(tomlText = "") {
  const out = [];
  for (const m of String(tomlText || "").matchAll(/^\[projects\."((?:\\.|[^"\\])+)"\]\s*\r?\n\s*trust_level\s*=\s*"trusted"/gm)) {
    out.push(m[1].replace(/\\\\/g, "\\").replace(/\\"/g, '"'));
  }
  for (const m of String(tomlText || "").matchAll(/^\[projects\.'([^']+)'\]\s*\r?\n\s*trust_level\s*=\s*['"]trusted['"]/gm)) {
    out.push(m[1]);
  }
  return out;
}

export async function findCodexTrustedDir(vaultPath) {
  try {
    const codexHome = process.env.CODEX_HOME ? norm(process.env.CODEX_HOME) : path.join(home(), ".codex");
    const toml = await fsp.readFile(path.join(codexHome, "config.toml"), "utf8");
    return pickTrusted(parseCodexTrustedDirs(toml), vaultPath);
  } catch { return vaultPath; }
}

/** @param {string} bin @param {string[]} args @param {{ cwd?: string, env?: any, stdin?: any, timeout?: number, maxStdout?: number, maxStderr?: number, onStdout?: any, signal?: any }} [opts] */
export function captureCliProcess(bin, args, {
  cwd,
  env = cleanEnv(),
  stdin = null,
  timeout = 10000,
  maxStdout = 8 * 1024 * 1024,
  maxStderr = 8 * 1024 * 1024,
  onStdout = null,
  signal = null,
} = {}) {
  return new Promise((resolve) => {
    if (signal?.aborted) {
      return resolve({ ok: false, out: "", err: t("已取消"), spawnError: false, timedOut: false, aborted: true, code: -1 });
    }
    let out = "";
    let err = "";
    let done = false;
    let child;
    let timer = null;
    const stdio = stdin == null ? ["ignore", "pipe", "pipe"] : ["pipe", "pipe", "pipe"];
    const onAbort = () => {
      if (child) killChildProcess(child, "SIGTERM");
      finish({ ok: false, out, err: err || t("已取消"), spawnError: false, timedOut: false, aborted: true, code: -1 });
    };
    const finish = (res) => {
      if (done) return;
      done = true;
      if (timer) clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      resolve(res);
    };
    try {
      child = spawnCli(bin, args, { cwd, env, stdio, windowsHide: true });
    } catch (e) {
      return resolve({ ok: false, out: "", err: String(e && e.message || e), spawnError: true, timedOut: false, aborted: false, code: -1 });
    }
    child.stdout?.setEncoding?.("utf8");
    child.stderr?.setEncoding?.("utf8");
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    timer = setTimeout(() => {
      killChildProcess(child, "SIGTERM");
      finish({ ok: false, out, err: err || t("超时"), spawnError: false, timedOut: true, aborted: false, code: -1 });
    }, timeout);
    child.stdout?.on("data", (b) => {
      if (done || signal?.aborted) return;
      const chunk = typeof b === "string" ? b : b.toString();
      out += chunk;
      if (maxStdout > 0 && out.length > maxStdout) out = out.slice(-maxStdout);
      if (typeof onStdout === "function") {
        try { onStdout(chunk); } catch { /* ignore listener error */ }
      }
    });
    child.stderr?.on("data", (b) => {
      if (done) return;
      const chunk = typeof b === "string" ? b : b.toString();
      err += chunk;
      if (maxStderr > 0 && err.length > maxStderr) err = err.slice(-maxStderr);
    });
    child.on("error", (e) => finish({ ok: false, out, err: String(e && e.message || e), spawnError: true, timedOut: false, aborted: false, code: -1 }));
    child.on("close", (code) => finish({ ok: code === 0, out, err, spawnError: false, timedOut: false, aborted: false, code }));
    if (stdin != null && child.stdin) {
      child.stdin.on("error", () => {});
      try { child.stdin.end(stdin); } catch { /* closed */ }
    }
  });
}

// eslint-disable-next-line no-control-regex -- Strip ANSI CSI/OSC escape sequences
const ANSI_ESCAPE_RE = /\x1b\[[0-9;]*[A-Za-z]|\x1b\][^\x07]*\x07/g;

export function parseAgyModelsOutput(raw) {
  const clean = String(raw || "").replace(ANSI_ESCAPE_RE, "").replace(/\r/g, "\n");
  const seen = new Set();
  const list = [];
  for (const rawLine of clean.split("\n")) {
    const line = rawLine.trim();
    if (!line || /Fetching available models/i.test(line)) continue;
    const m = /^(\S+)(?:\t+|\s{2,})(.+)$/.exec(line);
    const value = (m ? m[1] : line.split(/\s+/)[0]).trim();
    if (!value || seen.has(value) || !/^[a-z0-9][a-z0-9._:-]*$/i.test(value)) continue;
    seen.add(value);
    const label = m ? m[2].trim() : value;
    list.push({
      id: `antigravity-cli-${Buffer.from(value).toString("base64url")}`,
      agent: "antigravity",
      name: label || value,
      value,
      provider: "Antigravity",
      context: "—",
      tags: [],
      note: t("agy CLI 返回的模型"),
    });
  }
  return list;
}

export async function fetchAgyCliModels({ binPath = "", cwd = "", env = cleanEnv(), timeout = 15000, throwOnError = true } = {}) {
  const bin = findAgyBinary(binPath);
  const res = await captureCliProcess(bin, ["models"], { cwd: cwd || process.cwd(), env, timeout, maxStdout: 1 << 20, maxStderr: 1 << 20 });
  const models = parseAgyModelsOutput(res.out);
  if (models.length) return models;
  if (!throwOnError) return [];
  if (!res.ok) throw new Error(redactSecrets((res.err || res.out || t("agy 退出码 {code}", { code: res.code ?? 1 })).trim().slice(0, 300)));
  throw new Error(t("没有读到可用 agy 模型"));
}
