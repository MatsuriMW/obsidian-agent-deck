// Desktop app launcher, deep-link opening, CLI session resume, and terminal PowerShell launcher helpers.
import { execFile } from "child_process";
import { AGENTS } from "../constants.js";
import {
  AGENT_APPS,
  getAgentCapability,
  isCliSession,
  isCodexDesktop,
  sessionDeepLink,
} from "../agent-registry.js";
import { openExternal, openExternalAsync, writeClipboard } from "../host/host-bridge.js";
import { openTerminal, focusCliSession } from "./terminals.js";
import { shellQuote, stripWinLongPrefix } from "../infra/platform.js";
import {
  findAgentBinary,
  findHermesCliBinary,
  findQoderBinary,
  findWorkbuddyBinary,
} from "./agent-binaries.js";
import { t } from "../i18n.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";

export { AGENT_APPS, isCliSession, isCodexDesktop, sessionDeepLink, shellQuote };

const cliQuote = (s) => (process.platform === "win32" ? `"${String(s ?? "").replace(/"/g, '\\"')}"` : shellQuote(s));
export const psSingleQuote = (s) => "'" + String(s ?? "").replace(/'/g, "''") + "'";

export function copyText(text) {
  return writeClipboard(text);
}

export function openAgentApp(agent) {
  if (/** @type {string} */ (process.platform) === "mobile") return Promise.resolve(false);
  const app = AGENT_APPS[agent];
  if (!app) return Promise.resolve(false);
  if (process.platform !== "darwin") return Promise.resolve(openExternal(app.url));
  const bundles = [app.bundle, ...(app.fallbackBundles || [])].filter(Boolean);
  return new Promise((resolve) => {
    const tryNext = (idx) => {
      if (idx >= bundles.length) return resolve(openExternal(app.url));
      execFile("/usr/bin/open", ["-b", bundles[idx]], { windowsHide: true }, (err) => {
        if (!err) return resolve(true);
        tryNext(idx + 1);
      });
    };
    tryNext(0);
  });
}

function focusOrResume(plugin, agent, sid, resumeCmd, cwd) {
  focusCliSession(agent, sid).then((how) => {
    if (how === "tab") return;
    if (how === "app") return resolveKernelContext(plugin).host.notice(t("已切到终端"));
    openTerminal(resumeCmd, cwd, resolveKernelContext(plugin).host.settings.cliTerminal || "auto", AGENTS[agent]?.short || "Claude");
  }).catch(() => openTerminal(resumeCmd, cwd, resolveKernelContext(plugin).host.settings.cliTerminal || "auto"));
  return true;
}

const sessionCwd = (plugin, sid, session) => (session && session.cwd) || (resolveKernelContext(plugin).tracking.usage && resolveKernelContext(plugin).tracking.usage.meta.get(sid) || {}).cwd || "";

const CLI_RESUME_SPECS = {
  hermes: (plugin, sid) => `${cliQuote(findHermesCliBinary(resolveKernelContext(plugin).host.settings?.delegate?.hermes?.path || ""))} --resume ${cliQuote(sid)}`,
  gemini: (plugin, sid) => `${cliQuote(findAgentBinary("gemini", resolveKernelContext(plugin).host.settings?.delegate?.gemini?.path || ""))} --resume ${cliQuote(sid)}`,
  qoder: (plugin, sid, app) => (app === "cli" ? `${cliQuote(findQoderBinary(resolveKernelContext(plugin).host.settings?.delegate?.qoder?.path || ""))} -r ${cliQuote(sid)}` : ""),
  minimax: (plugin, sid, app) => (app === "cli" ? `${cliQuote(findAgentBinary("minimax", resolveKernelContext(plugin).host.settings?.delegate?.minimax?.path || ""))} --session ${cliQuote(sid)}` : ""),
};

export function openSession(plugin, agent, sid, app = "", session = null) {
  if (resolveKernelContext(plugin).host.isMobile || /** @type {string} */ (process.platform) === "mobile") {
    resolveKernelContext(plugin).host.notice(t("当前为平板/移动端伴生模式：笔记视图、状态切换、看板与待派发队列可正常使用，本地 AI 扫描与终端派发请在桌面端执行"));
    return false;
  }
  if (!sid) { resolveKernelContext(plugin).host.notice(t("这个会话还没有会话号，稍等一秒再点")); return false; }

  const ctx = resolveKernelContext(plugin);
  const meta = session || (ctx.tracking.usage && ctx.tracking.usage.meta.get(sid)) || {};
  if (session?.remoteHost || meta?.remoteHost) {
    ctx.delegation.openConversation?.({ ...meta, ...session, agent: session?.agent || meta.agent || agent, sid });
    return true;
  }

  const cliSpec = CLI_RESUME_SPECS[agent];
  if (cliSpec) {
    const cmd = cliSpec(plugin, sid, app);
    if (cmd) return focusOrResume(plugin, agent, sid, cmd, sessionCwd(plugin, sid, session));
  }

  const cap = getAgentCapability(agent);

  if (agent === "cindy") {
    copyText(sid);
    openExternalAsync(sessionDeepLink("cindy", sid)).then((ok) => {
      if (ok) return;
      return openAgentApp("cindy").then((opened) => resolveKernelContext(plugin).host.notice(opened ? t("已打开 {agent}；会话号已复制，请在客户端选择会话", { agent: AGENTS[agent].name }) : t("没打开 {agent}：本机好像没装", { agent: AGENTS[agent].name })));
    });
    return true;
  }

  if (agent === "claude") {
    if (app === "cli" && resolveKernelContext(plugin).host.settings.cliOpen !== "desktop") {
      return focusOrResume(plugin, agent, sid, `claude --resume ${cliQuote(sid)}`, sessionCwd(plugin, sid, session));
    }
    openExternal(sessionDeepLink("claude", sid));
    return true;
  }

  if (agent === "workbuddy") {
    if (app === "cli" || meta.app === "cli") {
      return focusOrResume(plugin, agent, sid, `${cliQuote(findWorkbuddyBinary(resolveKernelContext(plugin).host.settings?.delegate?.workbuddy?.path || ""))} -r ${cliQuote(sid)}`, meta.cwd || "");
    }
    openExternal(sessionDeepLink("workbuddy", sid));
    return true;
  }

  if (agent === "codex") {
    if (!isCodexDesktop(app || meta.app) && resolveKernelContext(plugin).host.settings.cliOpen !== "desktop") {
      return focusOrResume(plugin, agent, sid, `codex resume ${sid}`, meta.cwd || "");
    }
    openExternal(sessionDeepLink("codex", sid));
    copyText(`codex resume ${sid}`);
    return true;
  }

  if (agent === "dsh") {
    openExternal("dsh://open");
    writeClipboard(sid, { app: resolveKernelContext(plugin).host.app });
    resolveKernelContext(plugin).host.notice(t("已打开 DeepSeek Harness；会话号已复制"));
    return true;
  }

  if (agent === "antigravity") {
    if ((app === "cli" || session?.transport === "cli") && resolveKernelContext(plugin).host.settings.cliOpen !== "desktop") {
      return focusOrResume(plugin, agent, sid, `agy --resume ${sid}`, meta.cwd || "");
    }
    openAgentApp("antigravity");
    copyText(sid);
    resolveKernelContext(plugin).host.notice(t("已打开 Antigravity；会话号已复制"));
    return true;
  }

  if (cap.desktopApp) {
    copyText(sid);
    openAgentApp(agent).then((ok) => resolveKernelContext(plugin).host.notice(ok ? t("已打开 {agent}；会话号已复制，请在客户端选择会话", { agent: AGENTS[agent].name }) : t("没打开 {agent}：本机好像没装", { agent: AGENTS[agent].name })));
    return true;
  }

  return false;
}

/** @param {{ bin?: string, preArgs?: string[], taskFile?: string, postArgs?: string[] }} [opts] */
export function buildWindowsPowerShellLauncher({ bin, preArgs = [], taskFile = "", postArgs = [] } = {}) {
  const cleanBin = stripWinLongPrefix(bin);
  const cleanFile = stripWinLongPrefix(taskFile);
  const invokeArgs = [
    ...preArgs.map((a) => psSingleQuote(stripWinLongPrefix(a))),
    ...(cleanFile ? ["$taskText"] : []),
    ...postArgs.map((a) => psSingleQuote(stripWinLongPrefix(a))),
  ].join(", ");
  // Windows PowerShell 5.1 reads script source as ANSI unless it sees a Unicode BOM.
  return "\uFEFF" + [
    "$ErrorActionPreference = 'Stop'",
    "[Console]::InputEncoding = [System.Text.UTF8Encoding]::new($false)",
    "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false)",
    cleanFile
      ? `$taskText = [System.IO.File]::ReadAllText(${psSingleQuote(cleanFile)}, [System.Text.UTF8Encoding]::new($false))`
      : "$taskText = ''",
    // ProcessStartInfo avoids PowerShell 5.1's legacy native argument conversion.
    String.raw`function ConvertTo-NativeArgument([string]$value) {
  '"' + (($value -replace '(\\*)"', '$1$1\"') -replace '(\\+)\z', '$1$1') + '"'
}`,
    `$nativeArguments = @(${invokeArgs})`,
    `$start = [Diagnostics.ProcessStartInfo]::new(${psSingleQuote(cleanBin)})`,
    "$start.UseShellExecute = $false",
    "$start.WorkingDirectory = (Get-Location -PSProvider FileSystem).ProviderPath",
    "$start.Arguments = ($nativeArguments | ForEach-Object { ConvertTo-NativeArgument $_ }) -join ' '",
    "$child = [Diagnostics.Process]::Start($start)",
    "try { $child.WaitForExit(); $global:LASTEXITCODE = $child.ExitCode } finally { $child.Dispose() }",
  ].join("\r\n") + "\r\n";
}
