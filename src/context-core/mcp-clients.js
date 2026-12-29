// Pure Node external MCP client auto-detection, surgical install/uninstall, and handshake facade.
// Zero Obsidian / Electron / i18n dependencies. Always backs up existing configs before writing.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { isNodeBinaryFile, osUserDataDir, pathKey, platformBasename, platformIsAbsolute, resolveNodeBinary } from "../infra/platform.js";
import { CONFIG_DIRS } from "./config.js";
import {
  DSH_RECALL_HOOK_ID,
  FORMAT_CODECS,
  MCP_SERVER_NAME,
  buildMcpArgs,
  customConfigDirFlag,
  parseServerArgs,
  readClaudeCodeHooks,
  readDshCordisHook,
  readDshCordisServer,
  readTomlServer,
  removeClaudeCodeHooks,
  removeDshCordisHook,
  removeDshCordisServer,
  removeTomlServer,
  upsertClaudeCodeHooks,
  upsertDshCordisHook,
  upsertDshCordisServer,
  upsertTomlServer,
  writeAtomicWithBackup,
} from "./mcp-formats.js";
import { verifyMcpHandshake } from "./mcp-handshake.js";

export {
  MCP_SERVER_NAME,
  DSH_RECALL_HOOK_ID,
  resolveNodeBinary,
  buildMcpArgs,
  readTomlServer,
  upsertTomlServer,
  removeTomlServer,
  readDshCordisServer,
  upsertDshCordisServer,
  removeDshCordisServer,
  readDshCordisHook,
  upsertDshCordisHook,
  removeDshCordisHook,
  verifyMcpHandshake,
};

function defaultHome(homeDir) {
  return homeDir ? path.resolve(homeDir) : os.homedir();
}

function normPath(p, platform = process.platform) {
  const s = String(p || "").trim();
  if (!s) return "";
  if (platform === "win32" || /^[a-z]:[\\/]|^\/\/\?\//i.test(s) || /^\\\\/.test(s)) return pathKey(s, platform);
  const clean = path.resolve(s).replace(/\\/g, "/").replace(/\/+$/, "");
  return clean;
}

function clientSpecs({ homeDir = "", platform = process.platform, env = process.env, configOverrides = null } = {}) {
  const home = defaultHome(homeDir);
  const codexHome = env?.CODEX_HOME && !homeDir ? path.resolve(env.CODEX_HOME) : path.join(home, ".codex");
  const claudeDesktopPath = path.join(
    osUserDataDir({ homeDir: home, platform, env: homeDir ? {} : env }),
    "Claude",
    "claude_desktop_config.json",
  );
  const openCodeDir = env?.XDG_CONFIG_HOME && !homeDir
    ? path.join(path.resolve(env.XDG_CONFIG_HOME), "opencode")
    : path.join(home, ".config", "opencode");
  const dshHome = env?.DSH_HOME && !homeDir ? path.resolve(env.DSH_HOME) : path.join(home, ".dsh");

  const specs = [
    {
      id: "claude-code",
      label: "Claude Code",
      format: "json",
      configPath: path.join(home, ".claude.json"),
      detectPath: path.join(home, ".claude"),
      restartHint: "重开 Claude Code 会话生效",
      recallHook: {
        format: "claude-code-hooks",
        configPath: path.join(home, ".claude", "settings.json"),
        detectPath: path.join(home, ".claude"),
        restartHint: "重开 Claude Code 会话生效",
      },
    },
    {
      id: "codex",
      label: "Codex",
      format: "toml",
      configPath: path.join(codexHome, "config.toml"),
      detectPath: codexHome,
      restartHint: "重开 Codex 会话生效",
    },
    {
      id: "cursor",
      label: "Grok Build",
      format: "json",
      configPath: path.join(home, ".cursor", "mcp.json"),
      detectPath: path.join(home, ".cursor"),
      restartHint: "重启 Grok Build 或刷新 MCP 生效",
    },
    {
      id: "antigravity",
      label: "Antigravity",
      format: "json",
      configPath: path.join(home, ".gemini", "antigravity", "mcp_config.json"),
      detectPath: path.join(home, ".gemini", "antigravity"),
      restartHint: "刷新 Antigravity MCP 生效",
    },
    {
      id: "claude-desktop",
      label: "Claude Desktop",
      format: "json",
      configPath: claudeDesktopPath,
      detectPath: path.dirname(claudeDesktopPath),
      restartHint: "重启 Claude Desktop 生效",
    },
    {
      id: "gemini-cli",
      label: "Gemini CLI",
      format: "json",
      configPath: path.join(home, ".gemini", "settings.json"),
      detectPath: path.join(home, ".gemini"),
      restartHint: "重开 Gemini CLI 会话生效",
    },
    {
      id: "opencode",
      label: "OpenCode",
      format: "opencode-json",
      configPath: path.join(openCodeDir, "opencode.json"),
      detectPath: openCodeDir,
      altDetectPaths: [path.join(home, ".local", "share", "opencode")],
      restartHint: "重开 OpenCode 会话生效",
    },
    {
      id: "dsh-desktop",
      label: "DeepSeek Harness",
      format: "dsh-cordis-yaml",
      configPath: path.join(dshHome, "profiles", "desktop", "cordis.patch.yml"),
      detectPath: path.join(dshHome, "profiles", "desktop"),
      restartHint: "重启 DeepSeek Harness 生效",
      recallHook: {
        format: "dsh-cordis-yaml",
        configPath: path.join(dshHome, "profiles", "desktop", "cordis.patch.yml"),
        detectPath: path.join(dshHome, "profiles", "desktop"),
        restartHint: "重启 DeepSeek Harness 生效",
      },
    },
    {
      id: "dsh-acp",
      label: "DeepSeek Harness (ACP)",
      format: "dsh-cordis-yaml",
      configPath: path.join(dshHome, "profiles", "acp", "cordis.patch.yml"),
      detectPath: path.join(dshHome, "profiles", "acp"),
      restartHint: "重开 dsh acp 会话生效",
      recallHook: {
        format: "dsh-cordis-yaml",
        configPath: path.join(dshHome, "profiles", "acp", "cordis.patch.yml"),
        detectPath: path.join(dshHome, "profiles", "acp"),
        restartHint: "重开 dsh acp 会话生效",
      },
    },
  ];
  if (configOverrides && typeof configOverrides === "object") {
    for (const spec of specs) {
      if (configOverrides[spec.id]) {
        spec.configPath = path.resolve(configOverrides[spec.id]);
        if (spec.recallHook && spec.recallHook.format === "dsh-cordis-yaml") {
          spec.recallHook.configPath = path.resolve(configOverrides[spec.id]);
        }
      }
      if (configOverrides[`${spec.id}:hook`] && spec.recallHook) {
        spec.recallHook.configPath = path.resolve(configOverrides[`${spec.id}:hook`]);
      }
    }
  }
  return specs;
}

const OBSIDIAN_DEFAULT_CONFIG_DIR = CONFIG_DIRS[1];

const HOOK_CODECS = {
  "dsh-cordis-yaml": {
    defaultRaw: "[]\n",
    read: (raw) => readDshCordisHook(raw),
    upsert: (raw, opts) => upsertDshCordisHook(raw, opts),
    remove: (raw) => removeDshCordisHook(raw),
  },
  "claude-code-hooks": {
    defaultRaw: "{}\n",
    read: (raw, opts) => readClaudeCodeHooks(raw, opts),
    upsert: (raw, opts) => upsertClaudeCodeHooks(raw, opts),
    remove: (raw) => removeClaudeCodeHooks(raw),
  },
};

function normClientCfgDir(dir) {
  const c = customConfigDirFlag(dir);
  return c === OBSIDIAN_DEFAULT_CONFIG_DIR ? "" : c;
}

// Capability-driven Direct Recall Hook listing (DeepSeek Harness Desktop/ACP + Claude Code).
export function listRecallHookClients({
  vaultPath = "",
  queryScript = "",
  configDir = "",
  homeDir = "",
  platform = process.platform,
  env = process.env,
  configOverrides = null,
} = {}) {
  const specs = clientSpecs({ homeDir, platform, env, configOverrides }).filter((s) => Boolean(s.recallHook));
  const p = platform === "win32" ? path.win32 : path.posix;
  const home = defaultHome(homeDir);
  const wantScript = normPath(queryScript, platform);
  const wantVault = normPath(vaultPath, platform);
  const wantCfg = normClientCfgDir(configDir);
  return specs.map((spec) => {
    const hook = spec.recallHook;
    const codec = HOOK_CODECS[hook.format];
    const detected = fs.existsSync(hook.detectPath) || fs.existsSync(hook.configPath);
    let parsed = { exists: false, found: false, nodeCmd: "", name: "", vaultPath: "", configDir: "", outdated: false, error: "" };
    if (fs.existsSync(hook.configPath)) {
      try {
        parsed = { exists: true, ...codec.read(fs.readFileSync(hook.configPath, "utf8"), { platform }) };
      } catch (e) {
        parsed = { exists: true, found: false, nodeCmd: "", name: "", vaultPath: "", configDir: "", outdated: false, error: e?.message || String(e) };
      }
    }
    const baseCmd = p.basename(parsed.nodeCmd || "").toLowerCase();
    const validNodeName = baseCmd === "node" || baseCmd === "node.exe";
    const validNode = hook.format !== "claude-code-hooks"
      || (validNodeName && (!p.isAbsolute(parsed.nodeCmd) || isNodeBinaryFile(parsed.nodeCmd, platform)));
    const matches = parsed.found
      && !parsed.outdated
      && validNode
      && (!wantScript || normPath(parsed.name, platform) === wantScript)
      && (!wantVault || normPath(parsed.vaultPath, platform) === wantVault)
      && normClientCfgDir(parsed.configDir) === wantCfg;
    let status = "not-installed";
    if (parsed.error) status = "error";
    else if (parsed.found) status = matches ? "connected" : "outdated";
    const rawRel = hook.configPath.startsWith(home + p.sep) || hook.configPath === home
      ? `~${hook.configPath.slice(home.length)}`
      : hook.configPath;
    const displayPath = platform === "win32" ? rawRel : rawRel.replace(/\\/g, "/");
    return {
      id: spec.id,
      label: spec.label,
      format: hook.format,
      experimental: true,
      detected,
      installed: parsed.found,
      matches,
      status,
      configPath: hook.configPath,
      displayPath,
      restartHint: hook.restartHint || spec.restartHint,
      error: parsed.error || "",
    };
  });
}

export function installRecallHook(clientId, {
  vaultPath = "",
  queryScript = "",
  configDir = "",
  backup = true,
  homeDir = "",
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
  configOverrides = null,
} = {}) {
  const spec = clientSpecs({ homeDir, platform, env, configOverrides }).find((s) => s.id === clientId && s.recallHook);
  if (!spec) {
    throw new Error(`Direct Recall Hook 当前仅支持 DeepSeek Harness（dsh-desktop / dsh-acp）与 Claude Code（claude-code）：${clientId}`);
  }
  if (!vaultPath || !fs.existsSync(vaultPath)) throw new Error(`找不到 Vault 目录：${vaultPath || "(未指定)"}`);
  if (!queryScript || !fs.existsSync(queryScript)) throw new Error(`找不到 memory-query.mjs 脚本：${queryScript || "(未指定)"}`);
  const hook = spec.recallHook;
  const codec = HOOK_CODECS[hook.format];
  const nodeCmd = resolveNodeBinary({ homeDir, platform, env, execPath }) || "node";
  const raw = fs.existsSync(hook.configPath) ? fs.readFileSync(hook.configPath, "utf8") : codec.defaultRaw;
  const next = codec.upsert(raw, { nodeCmd, queryScript, vaultPath, configDir, configPath: hook.configPath, platform });
  writeAtomicWithBackup(hook.configPath, next, { backup });
  return { ok: true, id: spec.id, label: spec.label, configPath: hook.configPath, restartHint: hook.restartHint || spec.restartHint };
}

export function uninstallRecallHook(clientId, {
  backup = true,
  homeDir = "",
  platform = process.platform,
  env = process.env,
  configOverrides = null,
} = {}) {
  const spec = clientSpecs({ homeDir, platform, env, configOverrides }).find((s) => s.id === clientId && s.recallHook);
  if (!spec) {
    throw new Error(`Direct Recall Hook 当前仅支持 DeepSeek Harness（dsh-desktop / dsh-acp）与 Claude Code（claude-code）：${clientId}`);
  }
  const hook = spec.recallHook;
  const codec = HOOK_CODECS[hook.format];
  if (!fs.existsSync(hook.configPath)) {
    return { ok: true, id: spec.id, removed: false, configPath: hook.configPath };
  }
  const raw = fs.readFileSync(hook.configPath, "utf8");
  const next = codec.remove(raw);
  if (next === raw) return { ok: true, id: spec.id, removed: false, configPath: hook.configPath };
  writeAtomicWithBackup(hook.configPath, next, { backup });
  return { ok: true, id: spec.id, removed: true, configPath: hook.configPath };
}

function readClientEntry(spec) {
  if (!fs.existsSync(spec.configPath)) {
    return { exists: false, found: false, command: "", args: [], error: "" };
  }
  let raw = "";
  try {
    raw = fs.readFileSync(spec.configPath, "utf8");
  } catch (e) {
    return { exists: true, found: false, command: "", args: [], error: e?.message || String(e) };
  }
  const codec = FORMAT_CODECS[spec.format] || FORMAT_CODECS.json;
  return { exists: true, ...codec.read(raw, MCP_SERVER_NAME) };
}

export function listMcpClients({
  vaultPath = "",
  mcpScript = "",
  allowWrite = false,
  configDir = "",
  homeDir = "",
  platform = process.platform,
  env = process.env,
  configOverrides = null,
} = {}) {
  const specs = clientSpecs({ homeDir, platform, env, configOverrides });
  const home = defaultHome(homeDir);
  const wantScript = mcpScript ? normPath(mcpScript, platform) : "";
  const wantVault = vaultPath ? normPath(vaultPath, platform) : "";
  const wantCfgDir = normClientCfgDir(configDir);

  return specs.map((spec) => {
    const detected = fs.existsSync(spec.configPath)
      || fs.existsSync(spec.detectPath)
      || (Array.isArray(spec.altDetectPaths) && spec.altDetectPaths.some((p) => fs.existsSync(p)));
    const cur = readClientEntry(spec);
    const parsed = cur.found ? parseServerArgs(cur.args) : { script: "", vault: "", configDir: "", allowWrite: false };
    let status = "not-installed";
    if (cur.error) status = "error";
    else if (cur.found) {
      const sameScript = !wantScript || normPath(parsed.script, platform) === wantScript;
      const sameVault = !wantVault || normPath(parsed.vault, platform) === wantVault;
      const sameCfg = normClientCfgDir(parsed.configDir) === wantCfgDir;
      const sameMode = parsed.allowWrite === Boolean(allowWrite);
      const baseCmd = platformBasename(cur.command || "", platform).toLowerCase();
      const validNodeName = baseCmd === "node" || baseCmd === "node.exe";
      const sameCmd = validNodeName && (!platformIsAbsolute(cur.command, platform) || isNodeBinaryFile(cur.command, platform));
      status = sameScript && sameVault && sameCfg && sameMode && sameCmd ? "connected" : "outdated";
    }
    const relSep = platform === "win32" || /^(?:[a-zA-Z]:\\|\\\\)/.test(spec.configPath) ? path.win32.sep : path.posix.sep;
    const rawRel = spec.configPath.startsWith(home + relSep) || spec.configPath === home
      ? `~${spec.configPath.slice(home.length)}`
      : spec.configPath;
    const displayPath = platform === "win32" ? rawRel : rawRel.replace(/\\/g, "/");
    return {
      id: spec.id,
      label: spec.label,
      format: spec.format,
      configPath: spec.configPath,
      displayPath,
      restartHint: spec.restartHint,
      detected,
      installed: cur.found,
      status,
      currentVault: parsed.vault,
      currentScript: parsed.script,
      currentConfigDir: parsed.configDir,
      currentAllowWrite: parsed.allowWrite,
      error: cur.error,
    };
  });
}

/**
 * @param {string} clientId
 * @param {{ vaultPath?: string, mcpScript?: string, allowWrite?: boolean, configDir?: string, backup?: boolean, homeDir?: string, platform?: any, env?: any, execPath?: any, configOverrides?: any }} [opts]
 */
export function installMcpClient(clientId, {
  vaultPath,
  mcpScript,
  allowWrite = false,
  configDir = "",
  backup = true,
  homeDir = "",
  platform = process.platform,
  env = process.env,
  execPath = process.execPath,
  configOverrides = null,
} = {}) {
  if (!vaultPath || !fs.existsSync(vaultPath)) throw new Error(`找不到 Vault 目录：${vaultPath || "(未指定)"}`);
  if (!mcpScript || !fs.existsSync(mcpScript)) throw new Error(`找不到 MCP 脚本：${mcpScript || "(未指定)"}`);

  const specs = clientSpecs({ homeDir, platform, env, configOverrides });
  const spec = specs.find((s) => s.id === clientId);
  if (!spec) throw new Error(`不支持的 MCP 客户端：${clientId}`);

  const nodeCmd = resolveNodeBinary({ homeDir, platform, env, execPath }) || "node";
  const args = buildMcpArgs(mcpScript, vaultPath, Boolean(allowWrite), configDir);
  const codec = FORMAT_CODECS[spec.format] || FORMAT_CODECS.json;
  const raw = fs.existsSync(spec.configPath) ? fs.readFileSync(spec.configPath, "utf8") : codec.defaultRaw;
  const next = codec.upsert(raw, MCP_SERVER_NAME, { command: nodeCmd, args, configPath: spec.configPath });
  writeAtomicWithBackup(spec.configPath, next, { backup });

  return { ok: true, id: spec.id, label: spec.label, configPath: spec.configPath, allowWrite: Boolean(allowWrite), restartHint: spec.restartHint };
}

export function uninstallMcpClient(clientId, {
  backup = true,
  homeDir = "",
  platform = process.platform,
  env = process.env,
  configOverrides = null,
} = {}) {
  const specs = clientSpecs({ homeDir, platform, env, configOverrides });
  const spec = specs.find((s) => s.id === clientId);
  if (!spec) throw new Error(`不支持的 MCP 客户端：${clientId}`);
  if (!fs.existsSync(spec.configPath)) {
    return { ok: true, id: spec.id, removed: false, configPath: spec.configPath };
  }

  const codec = FORMAT_CODECS[spec.format] || FORMAT_CODECS.json;
  const raw = fs.readFileSync(spec.configPath, "utf8");
  const next = codec.remove(raw, MCP_SERVER_NAME);
  if (next === raw) return { ok: true, id: spec.id, removed: false, configPath: spec.configPath };
  writeAtomicWithBackup(spec.configPath, next, { backup });
  return { ok: true, id: spec.id, removed: true, configPath: spec.configPath };
}
