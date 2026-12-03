import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import * as obsidianNs from "obsidian";
import { Notice } from "obsidian";
import { AGENTS, STORE_VERSION, MEMORY_QUERY_ASSET_VERSION, MEMORY_MCP_ASSET_VERSION } from "./constants.js";
import { agentDeckHomeDir } from "./platform.js";
import { hostManagesPluginUpdates, isDesktopHost, openExternal as openExternalRaw, openLocalPath, writeClipboard } from "./host-bridge.js";
import { SUMMARY_VERSION, USAGE_CACHE_VERSION } from "./readers.js";
import { evaluatePermissionPolicy, spawnCli, killChildProcess } from "./security.js";
import { runSecurityAudit, renderSecurityAuditReport, parseAuditConfig } from "./security-audit.js";
import { readRecentTraces, checkExternalAssets, buildDiagnosticReport } from "./trace.js";
import { findAgentBinary, openTerminal } from "./delegation.js";
import { cleanEnv, resolveExecutableWithFallback } from "./delegation-runners.js";
import { VIEW_TYPE } from "./view.js";
import { DASHBOARD_TYPE } from "./dashboard.js";
import { askApiConsentInApp } from "./dialog.js";
import { dispatchRefresh } from "./editor.js";
import { detectJournalProviders } from "./llm.js";
import * as J from "./journal.js";
import { MEMORY_BOARD_TYPE } from "./memory-board.js";
import { t, currentLanguage, setLanguage, registerCustomLocales, exportLocaleTemplate } from "./i18n.js";
import { getAgentCapability } from "./agent-registry.js";
import { syncCustomAcpRegistry, parseCustomAcpEnv } from "./custom-acp.js";
import { syncCustomTrackingRegistry, defaultCustomTrackingDir } from "./custom-tracking.js";
import { checkLatestRelease, shouldAutoCheckUpdate, shouldPromptUpdate } from "./update-check.js";
import { REPLY_INBOX_TYPE } from "./reply-inbox-view.js";
import { SHOWCASE_VERSION, showcasePath, applyShowcaseDefaults, buildShowcaseMarkdown, shouldOpenShowcaseForVersion } from "./welcome-demo.js";
import { activeJob } from "./workflow.js";
import { isActiveNowSession } from "./project-workbench.js";
import { countFocusActive, isAmbientSession, resolveWipLimit, shouldNudgeSlotPull } from "./staged-queue.js";

// ---------- setup ----------
export function setupRibbon(plugin) {
  if (plugin.ribbonEl) { plugin.ribbonEl.remove(); plugin.ribbonEl = null; }
  if (plugin.settings.showRibbonIcon === false) return;
  plugin.ribbonEl = plugin.addRibbonIcon("gauge", "Agent Deck", () => plugin.activateView());
}

export function applyUiSettings(plugin) {
  plugin.setupRibbon();
  if (plugin.settings.showMenuBar !== false) plugin.menubar?.start().catch((e) => console.error("[agent-deck] menubar", e));
  else plugin.menubar?.stop();
  plugin.refreshUI();
}

// A new install should not look empty: put the panel in the right sidebar and
// open that sidebar the first time the plugin ever loads. `viewOpened` makes it
// one-shot, and an existing leaf is left alone so a pinned position survives updates.
export function openPanelOnce(plugin) {
  if (plugin.settings.viewOpened) return false;
  plugin.settings.viewOpened = true;
  plugin.saveSettings?.();
  if (plugin.app.workspace.getLeavesOfType(VIEW_TYPE).length) return false;
  const leaf = plugin.app.workspace.getRightLeaf(false);
  if (!leaf) return false;
  leaf.setViewState({ type: VIEW_TYPE, active: false });
  plugin.app.workspace.rightSplit?.expand?.();
  return true;
}

export async function maybeOpenWelcomeShowcase(plugin) {
  if (plugin._unloaded) return false;
  const currentVersion = plugin.manifest?.version || SHOWCASE_VERSION;
  if (!shouldOpenShowcaseForVersion(currentVersion, plugin.settings?.welcomeShowcaseVersion)) return false;
  return Boolean(await plugin.openWelcomeShowcase({ force: true }));
}

export async function openWelcomeShowcase(plugin, { force = false } = {}) {
  if (plugin._unloaded || !plugin.app?.vault?.getAbstractFileByPath || !plugin.app?.vault?.modify) return null;
  const lang = currentLanguage();
  const targetPath = showcasePath(lang);
  const content = buildShowcaseMarkdown(lang);
  const presetChanged = applyShowcaseDefaults(plugin.settings, { force });

  let file = plugin.app.vault.getAbstractFileByPath(targetPath);
  let created = false;
  if (!file) {
    const ensured = await plugin.ensureNoteFile(targetPath);
    file = ensured.file;
    created = true;
  }
  const currentVersion = plugin.manifest?.version || SHOWCASE_VERSION;
  const prevVersion = plugin.settings.welcomeShowcaseVersion;
  if (created || force || prevVersion !== currentVersion) await plugin.app.vault.modify(file, content);

  plugin.settings.welcomeShowcaseVersion = currentVersion;
  if (presetChanged || prevVersion !== currentVersion) await plugin.saveSettings?.();
  plugin.refreshUI?.();
  dispatchRefresh(plugin);

  let opened = null;
  plugin.app.workspace?.iterateAllLeaves?.((leaf) => {
    if (!opened && leaf?.view?.file?.path === targetPath) opened = leaf;
  });
  if (opened) {
    if (opened.getViewState && opened.setViewState) {
      const vs = opened.getViewState();
      await opened.setViewState({ ...vs, state: { ...(vs?.state || {}), mode: "source", source: false } });
    }
    plugin.app.workspace.revealLeaf(opened);
  } else {
    const leaf = plugin.app.workspace?.getLeaf?.("tab") || plugin.app.workspace?.getLeaf?.(false);
    if (leaf?.openFile) await leaf.openFile(file, { active: true, state: { mode: "source", source: false } });
  }
  return targetPath;
}

export async function activateView(plugin) {
  let leaf = plugin.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
  if (!leaf) {
    leaf = plugin.app.workspace.getRightLeaf(false);
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
  }
  plugin.app.workspace.revealLeaf(leaf);
}

export async function setExperimentalDashboard(plugin, enabled) {
  const previous = plugin.settings.experimentalDashboard;
  plugin.settings.experimentalDashboard = enabled;
  try { await plugin.saveSettings(); }
  catch (error) { plugin.settings.experimentalDashboard = previous; throw error; }
  if (!enabled) for (const leaf of plugin.app.workspace.getLeavesOfType(DASHBOARD_TYPE)) leaf.detach();
  plugin.refreshUI();
}

export async function activateDashboard(plugin) {
  if (plugin.settings.experimentalDashboard === false) return;
  let leaf = plugin.app.workspace.getLeavesOfType(DASHBOARD_TYPE)[0];
  if (!leaf) {
    leaf = plugin.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: DASHBOARD_TYPE, active: true });
  }
  if (plugin.settings.experimentalDashboard !== false) plugin.app.workspace.revealLeaf(leaf);
}

export function openSettings(plugin, tab) {
  try {
    if (tab && plugin.settingTab) {
      if (typeof plugin.settingTab.openTab === "function") plugin.settingTab.openTab(tab);
      else plugin.settingTab.tab = tab;
    }
    plugin.app?.setting?.open?.();
    plugin.app?.setting?.openTabById?.(plugin.manifest.id);
    if (tab && plugin.settingTab) setTimeout(() => { try { plugin.settingTab.display(); } catch { /* not open yet */ } }, 120);
  } catch (e) { console.error("[agent-deck] open settings", e); }
}

export function customLocaleDirs(plugin) {
  const dirs = [];
  if (plugin.pluginDir) dirs.push(path.join(plugin.pluginDir, "locales"));
  if (plugin.vaultPath) dirs.push(path.join(plugin.vaultPath, "Agent Deck", "locales"));
  return [...new Set(dirs)];
}

export function reloadLocales(plugin) {
  const byId = new Map();
  for (const dir of plugin.customLocaleDirs()) {
    try {
      if (!fs.existsSync(dir)) continue;
      for (const entry of fs.readdirSync(dir)) {
        if (!entry.endsWith(".json") || entry.toLowerCase() === "template.json") continue;
        const id = entry.slice(0, -5).trim();
        if (!id || id === "auto" || id === "zh" || id === "en") continue;
        const filePath = path.join(dir, entry);
        try {
          const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
          if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
          const strings = {};
          for (const [k, v] of Object.entries(raw)) {
            if (k === "_meta" || typeof v !== "string" || !v.trim()) continue;
            strings[k] = v;
          }
          const name = String(raw._meta?.name || id).trim() || id;
          byId.set(id.toLowerCase(), { id, name, path: filePath, strings });
        } catch (e) {
          console.warn("[agent-deck] skip invalid locale file", filePath, e?.message || e);
        }
      }
    } catch { /* unreadable locale dir */ }
  }
  const list = registerCustomLocales([...byId.values()]);
  setLanguage(plugin.settings?.uiLanguage || "auto");
  return list;
}

export async function setUiLanguage(plugin, lang) {
  plugin.settings.uiLanguage = String(lang || "auto").trim() || "auto";
  await plugin.saveSettings();
  plugin.reloadLocales();
  plugin.refreshUI();
  plugin.menubar?.update?.(true);
  for (const type of [DASHBOARD_TYPE, MEMORY_BOARD_TYPE, REPLY_INBOX_TYPE]) {
    for (const leaf of plugin.app.workspace?.getLeavesOfType?.(type) || []) {
      try { leaf.view?.render?.(); } catch { /* ignore */ }
    }
  }
  try { plugin.settingTab?.display?.(); } catch { /* ignore */ }
  plugin.notice(t("界面语言已切换；命令面板和右键菜单会在重启或重载插件后完全更新"));
}

export async function exportLocaleTemplateFile(plugin) {
  const rel = "Agent Deck/locales/template.json";
  const content = exportLocaleTemplate();
  try {
    if (plugin.vaultPath) {
      const full = path.join(plugin.vaultPath, "Agent Deck", "locales", "template.json");
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    } else {
      await plugin.app.vault.adapter.mkdir("Agent Deck/locales").catch(() => {});
      await plugin.app.vault.adapter.write(rel, content);
    }
    plugin.notice(t("已导出语言模板到 {path}；翻译后改名为如 zh-TW.json 或 ja.json 放回该目录，再点「重新扫描语言包」即可，插件更新不会覆盖。", { path: rel }));
    return rel;
  } catch (e) {
    plugin.notice(t("导出语言模板失败：{error}", { error: e?.message || e }));
    return null;
  }
}

// ---------- ui refresh ----------
// 供外部宿主/测试即时同步重绘编辑器装饰（跳过 120ms 防抖），无需直接触碰内部 _lineMaps。
export function refreshEditorsNow(plugin) {
  if (plugin._unloaded) return;
  plugin._lineMaps = {};
  try { dispatchRefresh(plugin); } catch { /* no editors */ }
}

export function refreshUI(plugin) {
  if (plugin._unloaded) return;
  plugin.checkAttention();
  plugin._timers?.clear?.(plugin._refreshTimer);
  clearTimeout(plugin._refreshTimer);
  const paint = () => {
    for (const view of plugin.views) { try { view.render(); } catch (e) { console.error("[agent-deck] view", e); } }
    try { dispatchRefresh(plugin); } catch { /* no editors */ }
    plugin.menubar?.update();
    plugin.clientBridge?.notify?.();
  };
  plugin._refreshTimer = typeof plugin._timers?.setTimeout === "function" ? plugin._timers.setTimeout(paint, 120) : setTimeout(paint, 120);
}

export function checkAttention(plugin) {
  if (!plugin.attentionTracker) return;
  const sessions = [...Object.values(plugin.jobs).filter(j => j.state !== "bound" && (activeJob(j) || Date.now() - (j.endedAt || j.startedAt || 0) < 86400000)), ...plugin.liveSessions({ hours: 24 })];
  const fresh = plugin.attentionTracker.update(sessions);
  for (const [key, alert] of plugin.attentionAlerts) {
    if (!plugin.attentionTracker.pending.has(key)) { alert.notice?.hide(); alert.system?.close(); plugin.attentionAlerts.delete(key); }
  }
  for (const { key, session, reason } of fresh) {
    const reasonLabel = reason === "需要授权"
      ? (session.permTool ? t("需要授权（{tool}）", { tool: session.permTool }) : t("需要授权"))
      : reason === "需要确认" ? t("需要确认") : reason;
    const title = `Agent Deck · ${reasonLabel}`;
    const body = t("{agent}：{task}", { agent: AGENTS[session.agent]?.name || "Agent", task: session.name || session.title || t("未命名任务") });
    const open = () => {
      const runner = plugin.delegator.runners.get(session.id);
      if (runner?.permissionModal) runner.permissionModal.open();
      else plugin.openSession(session.agent, session.sid || session.sessionId, session.app, session);
    };
    const ambient = isAmbientSession(plugin.settings, session, plugin.jobs);
    if (ambient && reason !== "需要授权") {
      plugin.attentionAlerts.set(key, { open, ambient: true, reason });
      continue;
    }
    const fragment = document.createDocumentFragment();
    fragment.createEl("div", { text: `${title}\n${body}` });
    fragment.createEl("button", { text: t("前往处理") }).onclick = open;
    const alert = { open, ambient, reason, notice: new Notice(fragment, 0) };
    try {
      alert.system = new Notification(title, { body, tag: `agent-deck:${key}` });
      alert.system.onclick = () => { window.focus(); open(); };
      alert.system.onerror = () => console.warn("[agent-deck] 系统通知不可用，请检查 Obsidian 的通知权限");
    } catch (error) { console.warn("[agent-deck] 系统通知不可用", error); }
    plugin.attentionAlerts.set(key, alert);
  }
  const liveNow = (plugin.liveSessions?.({ hours: 6 }) || []).filter((x) => isActiveNowSession(x));
  const nextFocus = countFocusActive(liveNow, plugin.settings, { jobs: plugin.jobs });
  const wipLimit = resolveWipLimit(plugin.settings);
  const stagedCount = (plugin.getStagedQueueItems?.() || []).length;
  const prevFocus = plugin._lastFocusCount;
  plugin._lastFocusCount = nextFocus;
  if (shouldNudgeSlotPull({ prevFocus, nextFocus, wipLimit, stagedCount, lastNudgeAt: plugin._lastSlotNudgeAt || 0 })) {
    plugin._lastSlotNudgeAt = Date.now();
    const frag = document.createDocumentFragment();
    frag.createEl("div", { text: t("主线空出 {free} 个槽位 · 还有 {n} 条待派发任务", { free: wipLimit - nextFocus, n: stagedCount }) });
    const pull = frag.createEl("button", { text: t("发送下一条") });
    const notice = new Notice(frag, 8000);
    pull.onclick = () => {
      notice.hide();
      plugin.dispatchNextStaged?.();
    };
  }
}

// ---------- misc ----------
export function notice(plugin, msg, ms) {
  try { new Notice(msg, ms); } catch { console.log("[agent-deck]", msg); }
}

export async function confirmApiCall(plugin, { fallback = false } = {}) {
  const message = fallback
    ? t("主来源没答上来，Agent Deck 想改用 API 整理会话，会产生费用。允许后 30 分钟内不再问。")
    : t("Agent Deck 想用 API 整理会话，会产生费用。允许后 30 分钟内不再问。");
  if (process.platform === "darwin") {
    const answer = await plugin.systemConfirm(message, t("允许"));
    if (answer !== null) return answer;
  }
  return askApiConsentInApp(plugin.app, message);
}

// 系统级问询：带按钮的原生对话框；osascript 起不来或超时就返回 null，交给应用内兜底。
export function systemConfirm(message, allowLabel, seconds = 60) {
  return new Promise((resolve) => {
    // 默认按钮停在「这次不用」：回车误触不该把钱花掉。
    const script = `display dialog ${JSON.stringify(message)} with title "Agent Deck" buttons {${JSON.stringify(t("这次不用"))}, ${JSON.stringify(allowLabel)}} default button ${JSON.stringify(t("这次不用"))} giving up after ${seconds}`;
    execFile("/usr/bin/osascript", ["-e", script], { timeout: (seconds + 10) * 1000 }, (err, out) => {
      if (err) return resolve(null);
      const text = String(out || "");
      resolve(!/gave up:\s*true/i.test(text) && text.includes(allowLabel));
    });
  });
}

export function openExternal(plugin, url) {
  return openExternalRaw(url, { app: plugin.app });
}

export async function checkForUpdates(plugin, { manual = false } = {}) {
  if (hostManagesPluginUpdates(plugin.app)) return null;
  while (plugin._updateCheckPromise) {
    if (!manual) return null;
    try { await plugin._updateCheckPromise; } catch { /* handled by original caller */ }
    if (plugin._unloaded) return null;
  }
  if (plugin._unloaded) return null;
  if (!manual && !shouldAutoCheckUpdate(plugin.settings)) return null;
  const fetchJson = async (url) => {
    if (typeof obsidianNs.requestUrl === "function") {
      const res = await obsidianNs.requestUrl({ url, headers: { Accept: "application/vnd.github+json", "User-Agent": "obsidian-agent-deck" } });
      return res.json ?? JSON.parse(res.text || "{}");
    }
    const res = await fetch(url, { headers: { Accept: "application/vnd.github+json" } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  };
  const run = (async () => {
    try {
      // Stamp before the request so failed automatic checks also respect the 24h throttle.
      plugin.settings.updateCheckLastAt = Date.now();
      plugin.saveSettings?.()?.catch?.(() => {});
      const info = await checkLatestRelease({ currentVersion: plugin.manifest?.version || "0.0.0", fetchJson });
      plugin.settings.updateLatestVersion = info.hasUpdate ? info.latestVersion : "";
      plugin.settings.updateLatestUrl = info.hasUpdate ? info.url : "";
      plugin.saveSettings?.()?.catch?.(() => {});
      plugin.refreshUI?.();
      if (shouldPromptUpdate(info.latestVersion, info.currentVersion, plugin.settings, { manual })) {
        plugin.promptUpdate(info);
      } else if (manual) {
        new Notice(t("Agent Deck 已是最新版本 v{version}", { version: info.currentVersion || plugin.manifest?.version || "" }), 4000);
      }
      return info;
    } catch (e) {
      if (manual) new Notice(t("检查更新失败：{error}", { error: String(e?.message || e) }), 6000);
      return null;
    } finally {
      if (plugin._updateCheckPromise === run) plugin._updateCheckPromise = null;
    }
  })();
  plugin._updateCheckPromise = run;
  return await run;
}

export function promptUpdate(plugin, info) {
  if (hostManagesPluginUpdates(plugin.app)) return;
  if (typeof document === "undefined") return;
  const frag = document.createDocumentFragment();
  const wrap = document.createElement("div");
  wrap.style.display = "flex";
  wrap.style.flexDirection = "column";
  wrap.style.gap = "8px";
  const msg = document.createElement("div");
  msg.textContent = t("Agent Deck 发布新版本 v{latest}（当前 v{current}），要不要更新？", {
    latest: info.latestVersion,
    current: info.currentVersion,
  });
  wrap.appendChild(msg);
  const bar = document.createElement("div");
  bar.style.display = "flex";
  bar.style.gap = "6px";
  bar.style.flexWrap = "wrap";
  let noticeEl = null;
  const mkBtn = (label, primary, onClick) => {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.className = primary ? "mod-cta" : "";
    btn.style.cursor = "pointer";
    btn.onclick = (e) => {
      e.preventDefault();
      e.stopPropagation();
      onClick();
      noticeEl?.hide?.();
    };
    bar.appendChild(btn);
  };
  mkBtn(t("去更新"), true, () => plugin.openExternal(info.url));
  if (!isDesktopHost(plugin.app) && plugin.app?.setting?.open && plugin.app?.setting?.openTabById) {
    mkBtn(t("社区插件页"), false, () => {
      plugin.app.setting.open();
      plugin.app.setting.openTabById("community-plugins");
    });
  }
  mkBtn(t("跳过此版"), false, () => {
    plugin.settings.updateSkippedVersion = info.latestVersion;
    plugin.saveSettings().catch(() => {});
    plugin.refreshUI?.();
  });
  wrap.appendChild(bar);
  frag.appendChild(wrap);
  noticeEl = new Notice(frag, 20000);
}

export async function readNote(plugin, notePath) {
  const view = plugin.sourceViewForPath(notePath);
  if (view) return view.editor.getValue();
  const file = plugin.app.vault.getAbstractFileByPath(notePath);
  if (!file) throw new Error(t("找不到笔记：{path}", { path: notePath }));
  return await plugin.app.vault.read(file);
}

export async function writeNote(plugin, notePath, text) {
  // 开着的笔记按行改一处，不整篇 setValue：光标、折叠、撤销记录都留着
  const view = plugin.sourceViewForPath(notePath);
  if (view) {
    const change = J.diffLines(view.editor.getValue(), text);
    if (change) view.editor.transaction({ changes: [change] });
    return;
  }
  const file = plugin.app.vault.getAbstractFileByPath(notePath);
  if (!file) throw new Error(t("找不到笔记：{path}", { path: notePath }));
  await plugin.app.vault.process(file, () => text);
}

export function syncCustomAcpAgents(plugin) {
  const list = syncCustomAcpRegistry(plugin.settings?.customAcpAgents || []) || [];
  const agents = (plugin.settings.agents ||= {});
  const delegate = (plugin.settings.delegate ||= {});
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
  const list = syncCustomTrackingRegistry(plugin.settings?.customTrackingAgents || []) || [];
  const agents = (plugin.settings.agents ||= {});
  for (const entry of list) {
    agents[entry.id] = entry.enabled !== false;
    if (entry.enabled !== false && entry.format === "generic-jsonl" && !entry.path) {
      const dir = defaultCustomTrackingDir(entry.id);
      if (dir) {
        try { fs.mkdirSync(dir, { recursive: true }); } catch { /* best-effort drop dir */ }
      }
    }
  }
  if (plugin.agentShortNames) {
    plugin.agentShortNames = Object.fromEntries(Object.entries(AGENTS).map(([id, a]) => [id, a.short || a.name || id]));
  }
  return list;
}

export async function checkBinary(plugin, kind) {
  const cap = getAgentCapability(kind);
  let bin = findAgentBinary(kind, plugin.settings.delegate?.[kind]?.path || cap.acpCommand || "");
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
  return openTerminal(cmd, cwd, plugin.settings?.cliTerminal || "auto");
}

export function openPluginDir(plugin) {
  openLocalPath(plugin.pluginDir, { app: plugin.app });
}

export function canAutoApproveToolCall(plugin, toolCall, runner) {
  return evaluatePermissionPolicy(toolCall, {
    cwd: runner?.cwd || runner?.job?.cwd || plugin.vaultPath,
    vaultPath: plugin.vaultPath,
    autoApprove: true,
    allowlist: plugin.settings.securityAllowlist || [],
  }).allowAuto;
}

export async function exportDiagnostics(plugin) {
  const traces = await readRecentTraces({ limit: 40 });
  const assetCheck = checkExternalAssets(plugin.vaultPath, {
    expectedMemoryQueryVersion: MEMORY_QUERY_ASSET_VERSION,
    expectedMemoryMcpVersion: MEMORY_MCP_ASSET_VERSION,
    scriptsDir: plugin.resolveMcpPaths().scriptsDir,
    configDir: plugin.app?.vault?.configDir || "",
  });
  const circuitBreakers = Object.fromEntries(
    Object.entries(plugin._faultBreakers || {}).map(([k, b]) => [k, b.snapshot()]),
  );
  let providerSummary = [];
  try {
    providerSummary = detectJournalProviders({ cfg: plugin.settings }).providers.map(({ id, found, loggedIn, available }) => ({
      id, found, loggedIn, available,
    }));
  } catch { /* optional */ }
  const report = buildDiagnosticReport({
    version: plugin.manifest?.version || "",
    storeVersion: STORE_VERSION,
    summaryVersion: SUMMARY_VERSION,
    usageCacheVersion: USAGE_CACHE_VERSION,
    circuitBreakers,
    traces,
    assetCheck,
    providerSummary,
  });
  const outDir = agentDeckHomeDir();
  const outPath = path.join(outDir, "diagnostics-latest.json");
  try {
    await fs.promises.mkdir(outDir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(outPath, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
    writeClipboard(JSON.stringify(report, null, 2), { app: plugin.app });
    const driftWarn = assetCheck.ok ? "" : ` (${t("外围脚本版本异常")})`;
    plugin.notice(t("已导出脱敏诊断报告：{path}{warn}", { path: outPath, warn: driftWarn }), 7000);
  } catch (e) {
    plugin.notice(t("导出诊断报告失败：{error}", { error: e?.message || String(e) }), 6000);
  }
  return report;
}

export async function runSecurityAuditReport(plugin, { days = 30, agent = "", overrideDays = false } = {}) {
  const outPath = "Agent Deck/安全审计.md";
  // Sync frontmatter config (`days`, `agent`, `ignore_temp_noise`, `allowlist`) from existing report.
  let allowlist = Array.isArray(plugin.settings.securityAllowlist) ? [...plugin.settings.securityAllowlist] : [];
  let effectiveDays = days;
  let effectiveAgent = agent;
  let ignoreTempNoise = true;
  const existing = plugin.app?.vault?.getAbstractFileByPath?.(outPath);
  if (existing) {
    try {
      const existingMd = await plugin.app.vault.read(existing);
      const cfg = parseAuditConfig(existingMd);
      if (!overrideDays && cfg.days) effectiveDays = cfg.days;
      if (!effectiveAgent && cfg.agent) effectiveAgent = cfg.agent;
      if (cfg.ignoreTempNoise !== null) ignoreTempNoise = cfg.ignoreTempNoise;
      if (JSON.stringify(cfg.allowlist) !== JSON.stringify(allowlist)) {
        allowlist = cfg.allowlist;
        plugin.settings.securityAllowlist = cfg.allowlist;
        await plugin.saveSettings();
      }
    } catch { /* unreadable existing report */ }
  }
  plugin.notice(t("正在离线回放最近 {n} 天的历史工具调用…", { n: effectiveDays }), 4000);
  const result = await runSecurityAudit(plugin, { days: effectiveDays, agent: effectiveAgent, ignoreTempNoise, allowlist });
  const md = renderSecurityAuditReport(result);
  const file = await plugin.writeVaultFile(outPath, md);
  if (file && plugin.app?.workspace) {
    try {
      let opened = null;
      plugin.app.workspace.iterateAllLeaves?.((leaf) => {
        if (!opened && leaf?.view?.file?.path === outPath) opened = leaf;
      });
      if (opened) plugin.app.workspace.revealLeaf?.(opened);
      else {
        const leaf = plugin.app.workspace.getLeaf?.("tab") || plugin.app.workspace.getLeaf?.(false);
        if (leaf?.openFile) await leaf.openFile(file);
      }
    } catch { /* headless */ }
  }
  plugin.notice(t("安全回放完成：扫描 {sessions} 个会话、{calls} 次工具调用，命中 {hits} 条风险（已写入 {path}）", {
    sessions: result.scannedSessions,
    calls: result.totalToolCalls,
    hits: result.totalFindings,
    path: outPath,
  }), 8000);
  return result;
}
