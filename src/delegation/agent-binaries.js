// Agent binary discovery, Windows batch launcher unwrapping, trusted directories, and unified CLI capture.
import fs from "fs";
import path from "path";
import os from "os";
import { getAgentCapability } from "../agent-registry.js";
import { redactSecrets, spawnCli, killChildProcess } from "../security.js";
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
import { expandHome, isTempPath, osLocalAppDataDir, osUserDataDir, platformBasename, resolveNodeBinary, sameFolder, splitShellArgs, stripWinLongPrefix } from "../infra/platform.js";
import { t } from "../i18n.js";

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
    acceptCandidate: (filePath) => isAgyCliCandidate(filePath),
    candidates: ({ homeDir = home(), env = process.env, platform = process.platform } = {}) => platform === "win32"
      ? [
          path.join(osLocalAppDataDir({ homeDir, platform: "win32", env }), "agy", "bin", "agy.exe"),
          path.join(homeDir, ".local", "bin", "agy.exe"),
          path.join(homeDir, ".gemini", "antigravity-cli", "bin", "agy.exe"),
          path.join(osLocalAppDataDir({ homeDir, platform: "win32", env }), "Programs", "antigravity-cli", "agy.exe"),
          path.join(homeDir, ".npm-global", "bin", "agy.cmd"),
        ]
      : [
          path.join(homeDir, ".local/bin/agy"),
          path.join(homeDir, ".npm-global/bin/agy"),
          "/opt/homebrew/bin/agy",
          "/usr/local/bin/agy",
          "/Applications/Antigravity.app/Contents/Resources/bin/agy",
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

const MACHO_MAGICS = new Set([
  0xfeedface, 0xcefaedfe,
  0xfeedfacf, 0xcffaedfe,
  0xcafebabe, 0xbebafeca,
  0xcafebabf, 0xbfbafeca,
]);

/**
 * Accept native Mach-O/PE/ELF agy binaries and clean Homebrew-style `exec <native>` wrappers,
 * while rejecting IDE launchers that reference ELECTRON_RUN_AS_NODE or cli.js.
 */
export function isAgyCliCandidate(filePath, _depth = 0) {
  if (!filePath || _depth > 2) return false;
  let fd = -1;
  try {
    const st = fs.statSync(filePath);
    if (!st.isFile()) return false;
    fd = fs.openSync(filePath, "r");
    const buf = Buffer.alloc(4096);
    const bytesRead = fs.readSync(fd, buf, 0, buf.length, 0);
    if (bytesRead < 2) return false;
    const head = buf.subarray(0, bytesRead);
    if (bytesRead >= 4 && head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return true;
    if (head[0] === 0x4d && head[1] === 0x5a) return true;
    if (bytesRead >= 4 && MACHO_MAGICS.has(head.readUInt32BE(0))) return true;
    const text = head.toString("utf8");
    if (/ELECTRON_RUN_AS_NODE|\bcli\.js\b/i.test(text)) return false;
    if (/\.(?:cmd|bat)$/i.test(filePath)) {
      const unwrapped = resolveWindowsTerminalCli(filePath);
      if (!unwrapped || unwrapped.prefix.length > 0 || unwrapped.bin === filePath) return false;
      return isAgyCliCandidate(unwrapped.bin, _depth + 1);
    }
    if (!/^#!/.test(text)) return false;
    const execLine = /^[ \t]*exec[ \t]+(.+)$/m.exec(text);
    if (!execLine) return false;
    const normLine = execLine[1].replace(/\$\(dirname\s+"?\$0"?\)|\$\{0%\/\*\}/g, path.dirname(filePath));
    const targetMatch = /^(?:"([^"]+)"|'([^']+)'|([^\s;&|]+))/.exec(normLine.trim());
    const resolved = targetMatch ? (targetMatch[1] || targetMatch[2] || targetMatch[3] || "") : "";
    if (!resolved || resolved.includes("$") || !path.isAbsolute(resolved)) return false;
    return isAgyCliCandidate(resolved, _depth + 1);
  } catch {
    return false;
  } finally {
    if (fd >= 0) {
      try { fs.closeSync(fd); } catch { /* ignore */ }
    }
  }
}

export const AGY_MAX_PROMPT_BYTES = 160 * 1024;

function sliceUtf8Tail(text, maxBytes) {
  if (maxBytes <= 0 || !text) return "";
  if (Buffer.byteLength(text, "utf8") <= maxBytes) return text;
  const chars = Array.from(text);
  let used = 0;
  let start = chars.length;
  while (start > 0) {
    const chBytes = Buffer.byteLength(chars[start - 1], "utf8");
    if (used + chBytes > maxBytes) break;
    used += chBytes;
    start -= 1;
  }
  return chars.slice(start).join("");
}

/**
 * Enforce agy's safe UTF-8 prompt budget (160 KB) because agy 1.6.4 stream-json
 * silently truncates tail bytes past ~185-195 KB with exit 0 / status SUCCESS.
 * Keeps a short leading pointer/system paragraph and the trailing core task intact.
 */
export function applyAgyPromptBudget(rawPrompt, maxBytes = AGY_MAX_PROMPT_BYTES) {
  const prompt = String(rawPrompt ?? "");
  const originalBytes = Buffer.byteLength(prompt, "utf8");
  if (originalBytes <= maxBytes) {
    return { prompt, truncated: false, originalBytes, finalBytes: originalBytes, droppedBytes: 0, note: "" };
  }
  const sepIdx = prompt.indexOf("\n\n");
  const candidateLead = sepIdx > 0 ? prompt.slice(0, sepIdx) : "";
  const lead = candidateLead && Buffer.byteLength(candidateLead, "utf8") <= Math.min(1024, Math.floor(maxBytes * 0.1))
    ? candidateLead
    : "";
  const leadBytes = lead ? Buffer.byteLength(lead, "utf8") : 0;
  const makeMarker = (dropped) => {
    const core = t("[上下文已按 agy 160 KB 上限裁剪：原始 {orig} 字节，已省略 {dropped} 字节外围上下文，末尾核心任务已完整保留]", {
      orig: originalBytes,
      dropped,
    });
    return lead ? `\n\n${core}\n\n` : `${core}\n\n`;
  };
  const droppedEstimate = originalBytes - maxBytes;
  let marker = makeMarker(droppedEstimate);
  let markerBytes = Buffer.byteLength(marker, "utf8");
  let tailBudget = Math.max(0, maxBytes - leadBytes - markerBytes);
  let tail = sliceUtf8Tail(prompt.slice(leadBytes ? lead.length + 2 : 0), tailBudget);
  let droppedBytes = Math.max(0, originalBytes - leadBytes - Buffer.byteLength(tail, "utf8"));
  marker = makeMarker(droppedBytes);
  markerBytes = Buffer.byteLength(marker, "utf8");
  if (leadBytes + markerBytes + Buffer.byteLength(tail, "utf8") > maxBytes) {
    tailBudget = Math.max(0, maxBytes - leadBytes - markerBytes);
    tail = sliceUtf8Tail(tail, tailBudget);
    droppedBytes = Math.max(0, originalBytes - leadBytes - Buffer.byteLength(tail, "utf8"));
    marker = makeMarker(droppedBytes);
  }
  const out = `${lead}${marker}${tail}`;
  const finalBytes = Buffer.byteLength(out, "utf8");
  const note = t("提示词超过 agy 160 KB 安全上限（{orig} 字节），已省略 {dropped} 字节外围上下文并保留末尾核心任务。", {
    orig: originalBytes,
    dropped: droppedBytes,
  });
  return { prompt: out, truncated: true, originalBytes, finalBytes, droppedBytes, note };
}

function expandCandidateExts(p, platform = process.platform) {
  if (platform === "win32" && !/\.(?:exe|cmd|bat|com)$/i.test(p)) {
    return [`${p}.exe`, `${p}.cmd`, `${p}.bat`, p];
  }
  return [p];
}

function resolveBinaryInEnv(configured, candidates, names, { homeDir = home(), env = process.env, platform = process.platform, accept = null } = {}) {
  const custom = configured && String(configured).trim();
  if (custom) {
    const p = expandHome(stripWinLongPrefix(custom), homeDir);
    for (const cand of expandCandidateExts(p, platform)) {
      try { if (fs.statSync(cand).isFile()) return cand; } catch { /* next */ }
    }
    return findInPathDirs(custom, expandedPathEntries(undefined, homeDir, { platform, env }), { platform, env });
  }
  for (const p of candidates) {
    for (const cand of expandCandidateExts(p, platform)) {
      try { if (fs.statSync(cand).isFile() && (!accept || accept(cand))) return cand; } catch { /* next */ }
    }
  }
  const dirs = expandedPathEntries(undefined, homeDir, { platform, env });
  for (const name of names) {
    const hit = findInPathDirs(name, dirs, { platform, env, accept });
    if (hit) return hit;
  }
  return "";
}

function findBinary(configured, candidates, fallback, altFallbacks = [], opts = {}) {
  const custom = configured && String(configured).trim();
  if (custom) return norm(custom);
  return resolveBinaryInEnv("", candidates, [fallback, ...altFallbacks], opts) || fallback;
}

export function resolveInstalledAgentBinary(agent, configured = "", { homeDir = home(), env = process.env, platform = process.platform } = {}) {
  const spec = AGENT_BINARY_SPECS[agent];
  const opts = { homeDir, env, platform };
  if (!spec) return resolveBinaryInEnv(configured, [], agent ? [agent] : [], opts);
  return resolveBinaryInEnv(
    configured,
    spec.candidates(opts),
    [spec.fallback, ...(spec.altFallbacks || [])],
    { ...opts, accept: spec.acceptCandidate || null },
  );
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
  return findBinary(configured, spec.candidates(), spec.fallback, spec.altFallbacks || [], { accept: spec.acceptCandidate || null });
}

export function findHermesCliBinary(configured = "", { platform = process.platform } = {}) {
  const custom = configured && String(configured).trim();
  if (custom) {
    const normalized = norm(custom);
    if (platformBasename(normalized, platform).replace(/\.(?:exe|cmd|bat)$/i, "").toLowerCase() === "hermes-acp") {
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
