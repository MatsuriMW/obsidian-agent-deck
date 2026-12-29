// Custom agent registry synchronization, CLI binary health checks, permission guard adapter,
// redacted diagnostics export, and offline historical security audit runner.
import { resolveDataPaths } from "../data-paths.js";
import fs from "fs";
import path from "path";
import { AGENTS, STORE_VERSION, MEMORY_QUERY_ASSET_VERSION, MEMORY_MCP_ASSET_VERSION } from "../constants.js";
import { agentDeckHomeDir } from "../infra/platform.js";
import { openLocalPath, vaultConfigDir, writeClipboard } from "../host/host-bridge.js";
import { SUMMARY_VERSION } from "../tracking/usage-store.js";
import { USAGE_CACHE_VERSION } from "../tracking/usage-cache.js";
import { evaluatePermissionPolicy, spawnCli, killChildProcess } from "../security.js";
import { runSecurityAudit, renderSecurityAuditReport, parseAuditConfig } from "./security-audit.js";
import { readRecentTraces, checkExternalAssets, buildDiagnosticReport } from "./trace.js";
import { cleanEnv, findAgentBinary, resolveExecutableWithFallback } from "../delegation/agent-binaries.js";
import { openTerminal } from "../delegation/terminals.js";
import { detectJournalProviders } from "../llm.js";
import { t } from "../i18n.js";
import { getAgentCapability } from "../agent-registry.js";
import { syncCustomAcpRegistry, parseCustomAcpEnv } from "../delegation/custom-acp.js";
import { syncCustomTrackingRegistry, defaultCustomTrackingDir } from "../tracking/custom-tracking.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export * from "./ui-lifecycle.js";

export function syncCustomAcpAgents(plugin) {
  const list = syncCustomAcpRegistry(resolveKernelContext(plugin).host.settings?.customAcpAgents || []) || [];
  const agents = (resolveKernelContext(plugin).host.settings.agents ||= {});
  const delegate = (resolveKernelContext(plugin).host.settings.delegate ||= {});
  for (const entry of list) {
    agents[entry.id] = entry.enabled !== false;
    const cfg = (delegate[entry.id] ||= {});
    cfg.path = entry.command;
    cfg.autoApprove = Boolean(entry.autoApprove);
    if (cfg.cwd === undefined) cfg.cwd = "";
    if (cfg.extraArgs === undefined) cfg.extraArgs = "";
  }
  return list;
}

export function syncCustomTrackingAgents(plugin) {
  const list = syncCustomTrackingRegistry(resolveKernelContext(plugin).host.settings?.customTrackingAgents || []) || [];
  const agents = (resolveKernelContext(plugin).host.settings.agents ||= {});
  for (const entry of list) {
    agents[entry.id] = entry.enabled !== false;
    if (entry.enabled !== false && entry.format === "generic-jsonl" && !entry.path) {
      const dir = defaultCustomTrackingDir(entry.id);
      if (dir) {
        try { fs.mkdirSync(dir, { recursive: true }); } catch { /* best-effort drop dir */ }
      }
    }
  }
  if (resolveKernelContext(plugin).tracking.agentShortNames) {
    resolveKernelContext(plugin).tracking.agentShortNames = Object.fromEntries(Object.entries(AGENTS).map(([id, a]) => [id, a.short || a.name || id]));
  }
  return list;
}

const MOBILE_COMPANION_MSG = "当前为平板/移动端伴生模式：笔记视图、状态切换、看板与待派发队列可正常使用，本地 AI 扫描与终端派发请在桌面端执行";

export async function checkBinary(plugin, kind) {
  if (resolveKernelContext(plugin).host.isMobile) return t(MOBILE_COMPANION_MSG);
  const cap = getAgentCapability(kind);
  let bin = findAgentBinary(kind, resolveKernelContext(plugin).host.settings.delegate?.[kind]?.path || cap.acpCommand || "");
  const hasPathSep = bin.includes("/") || bin.includes("\\");
  if (bin && (!hasPathSep || !fs.existsSync(bin))) {
    bin = await resolveExecutableWithFallback(bin, path.basename(bin));
  }
  const customEnv = cap.acpEnvRaw ? parseCustomAcpEnv(cap.acpEnvRaw) : {};
  return await new Promise((resolve) => {
    let out = "";
    let errOut = "";
    let settled = false;
    let timer = null;
    const done = (msg) => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      resolve(msg);
    };
    let child;
    try {
      child = spawnCli(bin, ["--version"], { env: cleanEnv(customEnv), stdio: ["ignore", "pipe", "pipe"], windowsHide: true });
    } catch (e) {
      done(t("{kind} 没找到或不能运行：{error}", { kind, error: String(e?.message || e) }));
      return;
    }
    timer = setTimeout(() => {
      killChildProcess(child);
      done(t("{kind} 没找到或不能运行：{error}", { kind, error: "timeout" }) + (errOut ? "\n" + errOut.slice(0, 300) : ""));
    }, 10000);
    child.stdout?.on("data", (d) => { out += d.toString(); });
    child.stderr?.on("data", (d) => { errOut += d.toString(); });
    child.on("error", (err) => {
      done(t("{kind} 没找到或不能运行：{error}", { kind, error: String(err?.message || err) }) + (errOut ? "\n" + errOut.slice(0, 300) : ""));
    });
    child.on("close", (code) => {
      if (code === 0) done(`${kind}：${out.trim()}`);
      else done(t("{kind} 没找到或不能运行：{error}", { kind, error: `exit ${code}` }) + (errOut ? "\n" + errOut.slice(0, 300) : ""));
    });
  });
}

export function openTerminalAt(plugin, cwd, cmd) {
  if (resolveKernelContext(plugin).host.isMobile) {
    resolveKernelContext(plugin).host.notice(t(MOBILE_COMPANION_MSG));
    return false;
  }
  return openTerminal(cmd, cwd, resolveKernelContext(plugin).host.settings?.cliTerminal || "auto");
}

export function openPluginDir(plugin) {
  if (resolveKernelContext(plugin).host.isMobile) {
    resolveKernelContext(plugin).host.notice(t(MOBILE_COMPANION_MSG));
    return false;
  }
  openLocalPath(resolveKernelContext(plugin).host.pluginDir, { app: resolveKernelContext(plugin).host.app });
}

export function canAutoApproveToolCall(plugin, toolCall, runner) {
  return evaluatePermissionPolicy(toolCall, {
    cwd: runner?.cwd || runner?.job?.cwd || resolveKernelContext(plugin).host.vaultPath,
    vaultPath: resolveKernelContext(plugin).host.vaultPath,
    autoApprove: true,
    allowlist: resolveKernelContext(plugin).host.settings.securityAllowlist || [],
  }).allowAuto;
}

export async function exportDiagnostics(plugin) {
  const traces = await readRecentTraces({ limit: 40 });
  const assetCheck = checkExternalAssets(resolveKernelContext(plugin).host.vaultPath, {
    expectedMemoryQueryVersion: MEMORY_QUERY_ASSET_VERSION,
    expectedMemoryMcpVersion: MEMORY_MCP_ASSET_VERSION,
    scriptsDir: resolveKernelContext(plugin).memory.resolveMcpPaths().scriptsDir,
    configDir: resolveKernelContext(plugin).host.app?.vault?.configDir || "",
  });
  const circuitBreakers = Object.fromEntries(
    Object.entries(resolveKernelContext(plugin).tracking._faultBreakers || {}).map(([k, b]) => [k, b.snapshot()]),
  );
  let providerSummary = [];
  try {
    providerSummary = detectJournalProviders({ cfg: resolveKernelContext(plugin).host.settings }).providers.map(({ id, found, loggedIn, available }) => ({
      id, found, loggedIn, available,
    }));
  } catch { /* optional */ }
  const report = buildDiagnosticReport({
    version: resolveKernelContext(plugin).host.manifest?.version || "",
    storeVersion: STORE_VERSION,
    summaryVersion: SUMMARY_VERSION,
    usageCacheVersion: USAGE_CACHE_VERSION,
    circuitBreakers,
    traces,
    assetCheck,
    providerSummary,
  });
  const host = resolveKernelContext(plugin).host;
  const payload = JSON.stringify(report, null, 2);
  if (host.isMobile) {
    const baseDir = String(host.manifestDir || `${vaultConfigDir(host.app)}/plugins/${host.manifest?.id || "agent-deck"}`).replace(/\\/g, "/").replace(/\/+$/, "");
    const rel = `${baseDir}/diagnostics-latest.json`;
    try {
      const adapter = host.app?.vault?.adapter;
      if (!adapter || typeof adapter.write !== "function") throw new Error("vault adapter unavailable");
      let dir = "";
      for (const part of baseDir.split("/").filter(Boolean)) {
        dir = dir ? dir + "/" + part : part;
        await adapter.mkdir?.(dir)?.catch?.(() => {});
      }
      await adapter.write(rel, payload + "\n");
      writeClipboard(payload, { app: host.app });
      host.notice(t("已导出脱敏诊断报告：{path}{warn}", { path: rel, warn: "" }), 7000);
    } catch (e) {
      host.notice(t("导出诊断报告失败：{error}", { error: e?.message || String(e) }), 6000);
    }
    return report;
  }
  const outDir = agentDeckHomeDir();
  const outPath = path.join(outDir, "diagnostics-latest.json");
  try {
    await fs.promises.mkdir(outDir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(outPath, payload + "\n", { mode: 0o600 });
    writeClipboard(payload, { app: host.app });
    const driftWarn = assetCheck.ok ? "" : ` (${t("外围脚本版本异常")})`;
    host.notice(t("已导出脱敏诊断报告：{path}{warn}", { path: outPath, warn: driftWarn }), 7000);
  } catch (e) {
    host.notice(t("导出诊断报告失败：{error}", { error: e?.message || String(e) }), 6000);
  }
  return report;
}

export async function runSecurityAuditReport(plugin, { days = 30, agent = "", overrideDays = false } = {}) {
  if (resolveKernelContext(plugin).host.isMobile) {
    resolveKernelContext(plugin).host.notice(t(MOBILE_COMPANION_MSG));
    return null;
  }
  const outPath = resolveDataPaths(resolveKernelContext(plugin).host.settings).audit;
  let allowlist = Array.isArray(resolveKernelContext(plugin).host.settings.securityAllowlist) ? [...resolveKernelContext(plugin).host.settings.securityAllowlist] : [];
  let effectiveDays = days;
  let effectiveAgent = agent;
  let ignoreTempNoise = true;
  const existing = resolveKernelContext(plugin).host.app?.vault?.getAbstractFileByPath?.(outPath);
  if (existing) {
    try {
      const existingMd = await resolveKernelContext(plugin).host.app.vault.read(existing);
      const cfg = parseAuditConfig(existingMd);
      if (!overrideDays && cfg.days) effectiveDays = cfg.days;
      if (!effectiveAgent && cfg.agent) effectiveAgent = cfg.agent;
      if (cfg.ignoreTempNoise !== null) ignoreTempNoise = cfg.ignoreTempNoise;
      if (JSON.stringify(cfg.allowlist) !== JSON.stringify(allowlist)) {
        allowlist = cfg.allowlist;
        resolveKernelContext(plugin).host.settings.securityAllowlist = cfg.allowlist;
        await resolveKernelContext(plugin).host.saveSettings();
      }
    } catch { /* unreadable existing report */ }
  }
  resolveKernelContext(plugin).host.notice(t("正在离线回放最近 {n} 天的历史工具调用…", { n: effectiveDays }), 4000);
  const result = await runSecurityAudit(plugin, { days: effectiveDays, agent: effectiveAgent, ignoreTempNoise, allowlist });
  const md = renderSecurityAuditReport(result);
  const file = await resolveKernelContext(plugin).journal.writeVaultFile(outPath, md);
  if (file && resolveKernelContext(plugin).host.app?.workspace) {
    try {
      let opened = null;
      resolveKernelContext(plugin).host.app.workspace.iterateAllLeaves?.((leaf) => {
        if (!opened && leaf?.view?.file?.path === outPath) opened = leaf;
      });
      if (opened) resolveKernelContext(plugin).host.app.workspace.revealLeaf?.(opened);
      else {
        const leaf = resolveKernelContext(plugin).host.app.workspace.getLeaf?.("tab") || resolveKernelContext(plugin).host.app.workspace.getLeaf?.(false);
        if (leaf?.openFile) await leaf.openFile(file);
      }
    } catch { /* headless */ }
  }
  resolveKernelContext(plugin).host.notice(t("安全回放完成：扫描 {sessions} 个会话、{calls} 次工具调用，命中 {hits} 条风险（已写入 {path}）", {
    sessions: result.scannedSessions,
    calls: result.totalToolCalls,
    hits: result.totalFindings,
    path: outPath,
  }), 8000);
  return result;
}
