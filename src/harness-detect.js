// Auto-detect locally installed Harnesses / Agents and synchronize default enablement.
import fs from "fs";
import os from "os";
import path from "path";
import { AGENTS, AGENT_ORDER } from "./constants.js";
import { canDelegateDrop, delegateAgents } from "./agent-registry.js";
import { canRunInBackground } from "./agent-binaries.js";
import { expandedPathEntries } from "./delegation-runners.js";
import { listDrivers } from "./drivers/index.js";
import { expandHome, osLocalAppDataDir, osUserDataDir, readEnvPath, splitEnvPath } from "./infra/platform.js";

// 版本号跟着“探测规则本身”变：v2 补了 TeleAgent 的探测、并剔除了 cursor 里插件自建的目录；v3 新增 Cindy；v4 新增 Orca；v5 新增 Trae；v6 新增 ChatCut；v7 更新 Cursor 改名 Grok Build 探测；v8 扩展 Windows GrokBuild/grok-build 变体路径。
// 启动时只要 data.harnessesDetected.version 落后，就自动按新规则重跑一次，
// 否则老用户会一直停在旧判定上（1.13.4 合并后 TeleAgent 被误关就是这么来的）。
export const HARNESS_DETECTION_VERSION = 8;

const norm = (p, homeDir) => expandHome(p, homeDir);

function defaultAppDirs(homeDir, platform, env) {
  if (platform === "darwin") return ["/Applications", path.join(homeDir, "Applications")];
  if (platform === "win32") {
    const localAppData = osLocalAppDataDir({ homeDir, platform, env });
    const appData = osUserDataDir({ homeDir, platform, env });
    return [
      path.join(localAppData, "Programs"),
      localAppData,
      appData,
      env.ProgramFiles,
      env["ProgramFiles(x86)"],
    ].filter(Boolean);
  }
  return ["/usr/share/applications", path.join(homeDir, ".local", "share", "applications")];
}

function defaultPathEntries(homeDir, platform, env) {
  if (homeDir !== os.homedir() || env !== process.env || platform !== process.platform) {
    const localAppData = osLocalAppDataDir({ homeDir, platform, env });
    const appData = osUserDataDir({ homeDir, platform, env });
    const extra = platform === "win32"
      ? [
          path.join(appData, "npm"),
          path.join(localAppData, "pnpm"),
          path.join(homeDir, "scoop", "shims"),
        ]
      : [
          path.join(homeDir, ".npm-global", "bin"),
          path.join(homeDir, "Library", "pnpm"),
          path.join(homeDir, ".local", "share", "pnpm"),
        ];
    return [...new Set([
      ...splitEnvPath(readEnvPath(env, platform), platform),
      path.join(homeDir, ".local", "bin"),
      path.join(homeDir, ".bun", "bin"),
      ...extra,
    ])];
  }
  return expandedPathEntries(env.PATH || "", homeDir);
}

function fileExists(p) {
  try { return fs.statSync(p).isFile(); } catch { return false; }
}

function pathExists(p) {
  try { return fs.existsSync(p); } catch { return false; }
}

function buildSpecs(ctx) {
  const specs = {};
  for (const driver of listDrivers()) {
    if (typeof driver.detection?.spec === "function") {
      specs[driver.id] = driver.detection.spec(ctx);
    }
  }
  return specs;
}

function findBinHit(spec, configuredPath, { pathEntries, platform, homeDir, isFile }) {
  const exts = platform === "win32" ? [".exe", ".cmd", ".bat", ""] : [""];
  const checkFile = (p) => {
    if (platform === "win32" && /\.(?:exe|cmd|bat|com)$/i.test(p)) return isFile(p) ? p : "";
    for (const ext of exts) {
      const candidate = ext && !p.toLowerCase().endsWith(ext) ? `${p}${ext}` : p;
      if (isFile(candidate)) return candidate;
    }
    return "";
  };

  const custom = String(configuredPath || "").trim();
  if (custom) {
    const resolved = checkFile(norm(custom, homeDir));
    if (resolved) return resolved;
  }
  for (const p of spec.binPaths || []) {
    const resolved = checkFile(p);
    if (resolved) return resolved;
  }
  for (const name of spec.binNames || []) {
    for (const dir of pathEntries) {
      if (!dir) continue;
      const resolved = checkFile(path.join(dir, name));
      if (resolved) return resolved;
    }
  }
  return "";
}

/**
 * Synchronously detect which of the 11 supported Harnesses are installed locally.
 * Checks configured/known CLI binaries, desktop app bundles, and local session/config paths.
 */
export function detectInstalledHarnesses(options = {}) {
  const homeDir = options.homeDir || os.homedir();
  const platform = options.platform || process.platform;
  const env = options.env || process.env;
  const cfg = options.cfg || {};
  const appDirs = options.appDirs || defaultAppDirs(homeDir, platform, env);
  const pathEntries = options.pathEntries || defaultPathEntries(homeDir, platform, env);
  const exists = options.exists || pathExists;
  const isFile = options.isFile || fileExists;

  const specs = buildSpecs({ homeDir, platform, env, appDirs });
  const detected = {};
  const details = {};
  const installed = [];
  const missing = [];

  for (const id of AGENT_ORDER) {
    if (AGENTS[id]?.customAcp || AGENTS[id]?.customTracking) continue;
    const spec = specs[id] || { binNames: [], binPaths: [], apps: [], dataPaths: [] };
    const via = [];

    const binHit = findBinHit(spec, cfg?.delegate?.[id]?.path || "", { pathEntries, platform, homeDir, isFile });
    if (binHit) via.push("cli");

    let appHit = "";
    for (const appName of spec.apps || []) {
      for (const dir of appDirs) {
        const candidate = path.join(dir, appName);
        if (exists(candidate)) { appHit = candidate; break; }
      }
      if (appHit) break;
    }
    if (appHit) via.push("app");

    let dataHit = "";
    for (const dp of spec.dataPaths || []) {
      if (dp && exists(dp)) { dataHit = dp; break; }
    }
    if (dataHit) via.push("data");

    const ok = via.length > 0;
    detected[id] = ok;
    details[id] = { installed: ok, via, bin: binHit, app: appHit, data: dataHit };
    if (ok) installed.push(id);
    else missing.push(id);
  }

  return { detected, details, installed, missing };
}

function firstBackgroundTarget(settings, fallback = "") {
  const agentsMap = settings?.agents || {};
  const enabled = (id) => (settings?.primaryAgents || []).includes(id) || agentsMap[id] !== false;
  const delegable = delegateAgents();
  const background = delegable.filter((id) => canRunInBackground(id, settings?.delegate?.[id]?.path || ""));
  const primaryMatch = (settings?.primaryAgents || []).find((id) => background.includes(id) && enabled(id));
  if (primaryMatch) return primaryMatch;
  const firstEnabled = background.find((id) => enabled(id));
  return firstEnabled || (delegable.includes(fallback) ? fallback : "claude");
}

/**
 * Pick a valid default delegation target.
 * 用户选定的目标只要能接任务就保留（含只能复制交接的 Agent，如 TeleAgent / 没装 CLI 的 WorkBuddy）；
 * 自动挑选时只挑能后台执行的 Agent。
 */
export function pickDefaultDelegateTarget(settings, currentTarget = "") {
  const agentsMap = settings?.agents || {};
  const enabled = (id) => (settings?.primaryAgents || []).includes(id) || agentsMap[id] !== false;
  if (currentTarget && canDelegateDrop(currentTarget) && enabled(currentTarget)) return currentTarget;
  return firstBackgroundTarget(settings, currentTarget);
}

/**
 * 无人值守的消费者（批量派发、看板波次 / 管家）读默认目标都走这里：默认目标能后台执行就用它，
 * 只能复制交接（或没装 CLI）时退回第一个能后台执行的已启用 Agent，不会一次复制交接多条。
 */
export function pickBackgroundDelegateTarget(settings, preferred = "") {
  if (preferred && canRunInBackground(preferred, settings?.delegate?.[preferred]?.path || "")) return preferred;
  return firstBackgroundTarget(settings);
}

/**
 * Apply detected Harness availability to plugin settings.
 * - mode "initial": fresh install — enable installed Harnesses, disable all others.
 * - mode "migrate": first upgrade from pre-detection config — disable uninstalled Harnesses
 *   while preserving manual disable choices for installed Harnesses.
 * - mode "redetect": explicit user re-detect — sync all Harnesses to current detection.
 */
export function applyHarnessDetection(settings, { mode = "initial", detection = null, now = Date.now(), ...detectOpts } = {}) {
  const result = detection || detectInstalledHarnesses({ cfg: settings, ...detectOpts });
  const { detected, installed } = result;

  const agents = (settings.agents ||= {});
  const autoLogAgents = (settings.autoLogAgents ||= {});
  const prevAgents = { ...agents };
  const prevPrimary = Array.isArray(settings.primaryAgents) ? [...settings.primaryAgents] : [];

  if (mode === "migrate") {
    for (const id of AGENT_ORDER) {
      if (AGENTS[id]?.customAcp || AGENTS[id]?.customTracking) continue;
      if (!detected[id]) {
        agents[id] = false;
        autoLogAgents[id] = false;
      } else if (agents[id] === undefined) {
        agents[id] = true;
      }
    }
  } else {
    for (const id of AGENT_ORDER) {
      if (AGENTS[id]?.customAcp || AGENTS[id]?.customTracking) continue;
      agents[id] = Boolean(detected[id]);
      autoLogAgents[id] = Boolean(detected[id]);
    }
  }

  const enabled = (id) => agents[id] !== false;
  if (Array.isArray(settings.primaryAgents)) {
    settings.primaryAgents = settings.primaryAgents.filter((id) => AGENT_ORDER.includes(id) && enabled(id)).slice(0, 3);
    if (mode === "migrate" && prevPrimary.length > 0 && settings.primaryAgents.length === 0) {
      settings.primaryAgentsInitialized = false;
    }
  }

  const delegate = (settings.delegate ||= {});
  delegate.target = pickDefaultDelegateTarget(settings, delegate.target);

  const steward = settings.projectTeams?.stewards?.default;
  if (steward && steward.enabled !== false && steward.agent && !enabled(steward.agent)) {
    settings.projectTeams.stewards.default = { enabled: false };
  }

  settings.harnessesDetected = {
    version: HARNESS_DETECTION_VERSION,
    at: now,
    installed: [...installed],
  };

  const added = AGENT_ORDER.filter((id) => prevAgents[id] === false && agents[id] !== false);
  const removed = AGENT_ORDER.filter((id) => prevAgents[id] !== false && agents[id] === false);
  return {
    detection: result,
    installed,
    added,
    removed,
    changed: added.length > 0 || removed.length > 0,
  };
}
