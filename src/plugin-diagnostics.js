import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import * as obsidianNs from "obsidian";
import { Notice } from "obsidian";
import { AGENTS, STORE_VERSION, VIEW_TYPE, MEMORY_QUERY_ASSET_VERSION, MEMORY_MCP_ASSET_VERSION } from "./constants.js";
import { agentDeckHomeDir } from "./platform.js";
import { hostManagesPluginUpdates, isDesktopHost, openExternal as openExternalRaw, openLocalPath, writeClipboard } from "./host-bridge.js";
import { SUMMARY_VERSION } from "./usage-store.js";
import { USAGE_CACHE_VERSION } from "./usage-cache.js";
import { evaluatePermissionPolicy, spawnCli, killChildProcess } from "./security.js";
import { runSecurityAudit, renderSecurityAuditReport, parseAuditConfig } from "./security-audit.js";
import { readRecentTraces, checkExternalAssets, buildDiagnosticReport } from "./trace.js";
import { cleanEnv, findAgentBinary, resolveExecutableWithFallback } from "./agent-binaries.js";
import { openTerminal } from "./terminals.js";
import { DASHBOARD_TYPE } from "./dashboard.js";
import { askApiConsentInApp } from "./dialog.js";
import { dispatchRefresh } from "./editor-refresh.js";
import { detectJournalProviders } from "./llm.js";
import * as J from "./journal.js";
import { MEMORY_BOARD_TYPE } from "./memory-board.js";
import { PROJECT_TASK_BOARD_TYPE } from "./project-task-board.js";
import { t, currentLanguage, setLanguage, registerCustomLocales, exportLocaleTemplate } from "./i18n.js";
import { getAgentCapability } from "./agent-registry.js";
import { syncCustomAcpRegistry, parseCustomAcpEnv } from "./custom-acp.js";
import { syncCustomTrackingRegistry, defaultCustomTrackingDir } from "./custom-tracking.js";
import { checkLatestRelease, shouldAutoCheckUpdate, shouldPromptUpdate } from "./update-check.js";
import { REPLY_INBOX_TYPE } from "./reply-inbox-view.js";
import { SHOWCASE_VERSION, showcasePath, applyShowcaseDefaults, buildShowcaseMarkdown, shouldOpenShowcaseForVersion } from "./welcome-demo.js";
import { activeJob } from "./workflow.js";
import { isActiveNowSession } from "./project-workbench.js";
import { KERNEL_EVENTS } from "./kernel/event-bus.js";
import { resolveKernelContext } from "./kernel/resolve-context.js";
import { countFocusActive, isAmbientSession, resolveWipLimit, shouldNudgeSlotPull } from "./staged-queue.js";

// ---------- setup ----------
export function setupRibbon(plugin) {
  if (resolveKernelContext(plugin).ui.ribbonEl) { resolveKernelContext(plugin).ui.ribbonEl.remove(); resolveKernelContext(plugin).ui.ribbonEl = null; }
  if (resolveKernelContext(plugin).host.settings.showRibbonIcon === false) return;
  resolveKernelContext(plugin).ui.ribbonEl = resolveKernelContext(plugin).host.addRibbonIcon("gauge", "Agent Deck", () => resolveKernelContext(plugin).ui.activateView());
}

export function applyUiSettings(plugin) {
  resolveKernelContext(plugin).ui.setupRibbon();
  if (resolveKernelContext(plugin).host.settings.showMenuBar !== false) resolveKernelContext(plugin).ui.menubar?.start().catch((e) => console.error("[agent-deck] menubar", e));
  else resolveKernelContext(plugin).ui.menubar?.stop();
  resolveKernelContext(plugin).ui.refreshUI();
}

// A new install should not look empty: put the panel in the right sidebar and
// open that sidebar the first time the plugin ever loads. `viewOpened` makes it
// one-shot, and an existing leaf is left alone so a pinned position survives updates.
export function openPanelOnce(plugin) {
  if (resolveKernelContext(plugin).host.settings.viewOpened) return false;
  resolveKernelContext(plugin).host.settings.viewOpened = true;
  resolveKernelContext(plugin).host.saveSettings?.();
  if (resolveKernelContext(plugin).host.app.workspace.getLeavesOfType(VIEW_TYPE).length) return false;
  const leaf = resolveKernelContext(plugin).host.app.workspace.getRightLeaf(false);
  if (!leaf) return false;
  leaf.setViewState({ type: VIEW_TYPE, active: false });
  resolveKernelContext(plugin).host.app.workspace.rightSplit?.expand?.();
  return true;
}

export async function maybeOpenWelcomeShowcase(plugin) {
  if (resolveKernelContext(plugin).host._unloaded) return false;
  const currentVersion = resolveKernelContext(plugin).host.manifest?.version || SHOWCASE_VERSION;
  if (!shouldOpenShowcaseForVersion(currentVersion, resolveKernelContext(plugin).host.settings?.welcomeShowcaseVersion)) return false;
  return Boolean(await resolveKernelContext(plugin).ui.openWelcomeShowcase({ force: true }));
}

export async function openWelcomeShowcase(plugin, { force = false } = {}) {
  if (resolveKernelContext(plugin).host._unloaded || !resolveKernelContext(plugin).host.app?.vault?.getAbstractFileByPath || !resolveKernelContext(plugin).host.app?.vault?.modify) return null;
  const lang = currentLanguage();
  const targetPath = showcasePath(lang);
  const content = buildShowcaseMarkdown(lang);
  const presetChanged = applyShowcaseDefaults(resolveKernelContext(plugin).host.settings, { force });

  let file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(targetPath);
  let created = false;
  if (!file) {
    const ensured = await resolveKernelContext(plugin).journal.ensureNoteFile(targetPath);
    file = ensured.file;
    created = true;
  }
  const currentVersion = resolveKernelContext(plugin).host.manifest?.version || SHOWCASE_VERSION;
  const prevVersion = resolveKernelContext(plugin).host.settings.welcomeShowcaseVersion;
  if (created || force || prevVersion !== currentVersion) await resolveKernelContext(plugin).host.app.vault.modify(file, content);

  resolveKernelContext(plugin).host.settings.welcomeShowcaseVersion = currentVersion;
  if (presetChanged || prevVersion !== currentVersion) await resolveKernelContext(plugin).host.saveSettings?.();
  resolveKernelContext(plugin).ui.refreshUI?.();
  dispatchRefresh(plugin);

  let opened = null;
  resolveKernelContext(plugin).host.app.workspace?.iterateAllLeaves?.((leaf) => {
    if (!opened && leaf?.view?.file?.path === targetPath) opened = leaf;
  });
  if (opened) {
    if (opened.getViewState && opened.setViewState) {
      const vs = opened.getViewState();
      await opened.setViewState({ ...vs, state: { ...(vs?.state || {}), mode: "source", source: false } });
    }
    resolveKernelContext(plugin).host.app.workspace.revealLeaf(opened);
  } else {
    const leaf = resolveKernelContext(plugin).host.app.workspace?.getLeaf?.("tab") || resolveKernelContext(plugin).host.app.workspace?.getLeaf?.(false);
    if (leaf?.openFile) await leaf.openFile(file, { active: true, state: { mode: "source", source: false } });
  }
  return targetPath;
}

export async function activateView(plugin) {
  let leaf = resolveKernelContext(plugin).host.app.workspace.getLeavesOfType(VIEW_TYPE)[0];
  if (!leaf) {
    leaf = resolveKernelContext(plugin).host.app.workspace.getRightLeaf(false);
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
  }
  resolveKernelContext(plugin).host.app.workspace.revealLeaf(leaf);
}

export async function setExperimentalDashboard(plugin, enabled) {
  const previous = resolveKernelContext(plugin).host.settings.experimentalDashboard;
  resolveKernelContext(plugin).host.settings.experimentalDashboard = enabled;
  try { await resolveKernelContext(plugin).host.saveSettings(); }
  catch (error) { resolveKernelContext(plugin).host.settings.experimentalDashboard = previous; throw error; }
  if (!enabled) for (const leaf of resolveKernelContext(plugin).host.app.workspace.getLeavesOfType(DASHBOARD_TYPE)) leaf.detach();
  resolveKernelContext(plugin).ui.refreshUI();
}

export async function activateDashboard(plugin) {
  if (resolveKernelContext(plugin).host.settings.experimentalDashboard === false) return;
  let leaf = resolveKernelContext(plugin).host.app.workspace.getLeavesOfType(DASHBOARD_TYPE)[0];
  if (!leaf) {
    leaf = resolveKernelContext(plugin).host.app.workspace.getLeaf("tab");
    await leaf.setViewState({ type: DASHBOARD_TYPE, active: true });
  }
  if (resolveKernelContext(plugin).host.settings.experimentalDashboard !== false) resolveKernelContext(plugin).host.app.workspace.revealLeaf(leaf);
}

export function openSettings(plugin, tab) {
  try {
    if (tab && resolveKernelContext(plugin).ui.settingTab) {
      if (typeof resolveKernelContext(plugin).ui.settingTab.openTab === "function") resolveKernelContext(plugin).ui.settingTab.openTab(tab);
      else resolveKernelContext(plugin).ui.settingTab.tab = tab;
    }
    resolveKernelContext(plugin).host.app?.setting?.open?.();
    resolveKernelContext(plugin).host.app?.setting?.openTabById?.(resolveKernelContext(plugin).host.manifest.id);
    if (tab && resolveKernelContext(plugin).ui.settingTab) setTimeout(() => { try { resolveKernelContext(plugin).ui.settingTab.display(); } catch { /* not open yet */ } }, 120);
  } catch (e) { console.error("[agent-deck] open settings", e); }
}

export function customLocaleDirs(plugin) {
  const dirs = [];
  if (resolveKernelContext(plugin).host.pluginDir) dirs.push(path.join(resolveKernelContext(plugin).host.pluginDir, "locales"));
  if (resolveKernelContext(plugin).host.vaultPath) dirs.push(path.join(resolveKernelContext(plugin).host.vaultPath, "Agent Deck", "locales"));
  return [...new Set(dirs)];
}

export function reloadLocales(plugin) {
  const byId = new Map();
  for (const dir of resolveKernelContext(plugin).ui.customLocaleDirs()) {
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
  setLanguage(resolveKernelContext(plugin).host.settings?.uiLanguage || "auto");
  return list;
}

export async function setUiLanguage(plugin, lang) {
  resolveKernelContext(plugin).host.settings.uiLanguage = String(lang || "auto").trim() || "auto";
  await resolveKernelContext(plugin).host.saveSettings();
  resolveKernelContext(plugin).ui.reloadLocales();
  resolveKernelContext(plugin).ui.refreshUI();
  resolveKernelContext(plugin).ui.menubar?.update?.(true);
  for (const type of [DASHBOARD_TYPE, MEMORY_BOARD_TYPE, PROJECT_TASK_BOARD_TYPE, REPLY_INBOX_TYPE]) {
    for (const leaf of resolveKernelContext(plugin).host.app.workspace?.getLeavesOfType?.(type) || []) {
      try { leaf.view?.render?.(); } catch { /* ignore */ }
    }
  }
  try { resolveKernelContext(plugin).ui.settingTab?.display?.(); } catch { /* ignore */ }
  resolveKernelContext(plugin).host.notice(t("界面语言已切换；命令面板和右键菜单会在重启或重载插件后完全更新"));
}

export async function exportLocaleTemplateFile(plugin) {
  const rel = "Agent Deck/locales/template.json";
  const content = exportLocaleTemplate();
  try {
    if (resolveKernelContext(plugin).host.vaultPath) {
      const full = path.join(resolveKernelContext(plugin).host.vaultPath, "Agent Deck", "locales", "template.json");
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    } else {
      await resolveKernelContext(plugin).host.app.vault.adapter.mkdir("Agent Deck/locales").catch(() => {});
      await resolveKernelContext(plugin).host.app.vault.adapter.write(rel, content);
    }
    resolveKernelContext(plugin).host.notice(t("已导出语言模板到 {path}；翻译后改名为如 zh-TW.json 或 ja.json 放回该目录，再点「重新扫描语言包」即可，插件更新不会覆盖。", { path: rel }));
    return rel;
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("导出语言模板失败：{error}", { error: e?.message || e }));
    return null;
  }
}

// ---------- ui refresh ----------
// 供外部宿主/测试即时同步重绘编辑器装饰（跳过 120ms 防抖），无需直接触碰内部 _lineMaps。
export function refreshEditorsNow(plugin) {
  if (resolveKernelContext(plugin).host._unloaded) return;
  resolveKernelContext(plugin).delegation._lineMaps = {};
  try { dispatchRefresh(plugin); } catch { /* no editors */ }
}

export function refreshUI(plugin) {
  if (resolveKernelContext(plugin).host._unloaded) return;
  resolveKernelContext(plugin).ui.checkAttention();
  resolveKernelContext(plugin).tracking._timers?.clear?.(resolveKernelContext(plugin).ui._refreshTimer);
  clearTimeout(resolveKernelContext(plugin).ui._refreshTimer);
  const paint = () => {
    for (const view of resolveKernelContext(plugin).ui.views) { try { view.render(); } catch (e) { console.error("[agent-deck] view", e); } }
    try { dispatchRefresh(plugin); } catch { /* no editors */ }
    resolveKernelContext(plugin).ui.menubar?.update();
    resolveKernelContext(plugin).ui.clientBridge?.notify?.();
    resolveKernelContext(plugin).bus?.emit(KERNEL_EVENTS.UI_REFRESH, { views: resolveKernelContext(plugin).ui.views?.size || 0 });
  };
  resolveKernelContext(plugin).ui._refreshTimer = typeof resolveKernelContext(plugin).tracking._timers?.setTimeout === "function" ? resolveKernelContext(plugin).tracking._timers.setTimeout(paint, 120) : setTimeout(paint, 120);
}

export function checkAttention(plugin) {
  if (!resolveKernelContext(plugin).tracking.attentionTracker) return;
  const sessions = [...Object.values(resolveKernelContext(plugin).delegation.jobs).filter(j => j.state !== "bound" && (activeJob(j) || Date.now() - (j.endedAt || j.startedAt || 0) < 86400000)), ...resolveKernelContext(plugin).tracking.liveSessions({ hours: 24 })];
  const fresh = resolveKernelContext(plugin).tracking.attentionTracker.update(sessions);
  for (const [key, alert] of resolveKernelContext(plugin).tracking.attentionAlerts) {
    if (!resolveKernelContext(plugin).tracking.attentionTracker.pending.has(key)) { alert.notice?.hide(); alert.system?.close(); resolveKernelContext(plugin).tracking.attentionAlerts.delete(key); }
  }
  for (const { key, session, reason } of fresh) {
    const reasonLabel = reason === "需要授权"
      ? (session.permTool ? t("需要授权（{tool}）", { tool: session.permTool }) : t("需要授权"))
      : reason === "需要确认" ? t("需要确认") : reason;
    const title = `Agent Deck · ${reasonLabel}`;
    const body = t("{agent}：{task}", { agent: AGENTS[session.agent]?.name || "Agent", task: session.name || session.title || t("未命名任务") });
    const open = () => {
      const runner = resolveKernelContext(plugin).delegation.delegator.runners.get(session.id);
      if (runner?.permissionModal) runner.permissionModal.open();
      else resolveKernelContext(plugin).delegation.openSession(session.agent, session.sid || session.sessionId, session.app, session);
    };
    const ambient = isAmbientSession(resolveKernelContext(plugin).host.settings, session, resolveKernelContext(plugin).delegation.jobs);
    if (ambient && reason !== "需要授权") {
      resolveKernelContext(plugin).tracking.attentionAlerts.set(key, { open, ambient: true, reason });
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
    resolveKernelContext(plugin).tracking.attentionAlerts.set(key, alert);
  }
  const liveNow = (resolveKernelContext(plugin).tracking.liveSessions?.({ hours: 6 }) || []).filter((x) => isActiveNowSession(x));
  const nextFocus = countFocusActive(liveNow, resolveKernelContext(plugin).host.settings, { jobs: resolveKernelContext(plugin).delegation.jobs });
  const wipLimit = resolveWipLimit(resolveKernelContext(plugin).host.settings);
  const stagedCount = (resolveKernelContext(plugin).delegation.getStagedQueueItems?.() || []).length;
  const prevFocus = resolveKernelContext(plugin).delegation._lastFocusCount;
  resolveKernelContext(plugin).delegation._lastFocusCount = nextFocus;
  if (shouldNudgeSlotPull({ prevFocus, nextFocus, wipLimit, stagedCount, lastNudgeAt: resolveKernelContext(plugin).delegation._lastSlotNudgeAt || 0 })) {
    resolveKernelContext(plugin).delegation._lastSlotNudgeAt = Date.now();
    const frag = document.createDocumentFragment();
    frag.createEl("div", { text: t("主线空出 {free} 个槽位 · 还有 {n} 条待派发任务", { free: wipLimit - nextFocus, n: stagedCount }) });
    const pull = frag.createEl("button", { text: t("发送下一条") });
    const notice = new Notice(frag, 8000);
    pull.onclick = () => {
      notice.hide();
      resolveKernelContext(plugin).delegation.dispatchNextStaged?.();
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
    const answer = await resolveKernelContext(plugin).ui.systemConfirm(message, t("允许"));
    if (answer !== null) return answer;
  }
  return askApiConsentInApp(resolveKernelContext(plugin).host.app, message);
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
  return openExternalRaw(url, { app: resolveKernelContext(plugin).host.app });
}

export async function checkForUpdates(plugin, { manual = false } = {}) {
  if (hostManagesPluginUpdates(resolveKernelContext(plugin).host.app)) return null;
  while (resolveKernelContext(plugin).ui._updateCheckPromise) {
    if (!manual) return null;
    try { await resolveKernelContext(plugin).ui._updateCheckPromise; } catch { /* handled by original caller */ }
    if (resolveKernelContext(plugin).host._unloaded) return null;
  }
  if (resolveKernelContext(plugin).host._unloaded) return null;
  if (!manual && !shouldAutoCheckUpdate(resolveKernelContext(plugin).host.settings)) return null;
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
      resolveKernelContext(plugin).host.settings.updateCheckLastAt = Date.now();
      resolveKernelContext(plugin).host.saveSettings?.()?.catch?.(() => {});
      const info = await checkLatestRelease({ currentVersion: resolveKernelContext(plugin).host.manifest?.version || "0.0.0", fetchJson });
      resolveKernelContext(plugin).host.settings.updateLatestVersion = info.hasUpdate ? info.latestVersion : "";
      resolveKernelContext(plugin).host.settings.updateLatestUrl = info.hasUpdate ? info.url : "";
      resolveKernelContext(plugin).host.saveSettings?.()?.catch?.(() => {});
      resolveKernelContext(plugin).ui.refreshUI?.();
      if (shouldPromptUpdate(info.latestVersion, info.currentVersion, resolveKernelContext(plugin).host.settings, { manual })) {
        resolveKernelContext(plugin).ui.promptUpdate(info);
      } else if (manual) {
        new Notice(t("Agent Deck 已是最新版本 v{version}", { version: info.currentVersion || resolveKernelContext(plugin).host.manifest?.version || "" }), 4000);
      }
      return info;
    } catch (e) {
      if (manual) new Notice(t("检查更新失败：{error}", { error: String(e?.message || e) }), 6000);
      return null;
    } finally {
      if (resolveKernelContext(plugin).ui._updateCheckPromise === run) resolveKernelContext(plugin).ui._updateCheckPromise = null;
    }
  })();
  resolveKernelContext(plugin).ui._updateCheckPromise = run;
  return await run;
}

export function promptUpdate(plugin, info) {
  if (hostManagesPluginUpdates(resolveKernelContext(plugin).host.app)) return;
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
  mkBtn(t("去更新"), true, () => resolveKernelContext(plugin).ui.openExternal(info.url));
  if (!isDesktopHost(resolveKernelContext(plugin).host.app) && resolveKernelContext(plugin).host.app?.setting?.open && resolveKernelContext(plugin).host.app?.setting?.openTabById) {
    mkBtn(t("社区插件页"), false, () => {
      resolveKernelContext(plugin).host.app.setting.open();
      resolveKernelContext(plugin).host.app.setting.openTabById("community-plugins");
    });
  }
  mkBtn(t("跳过此版"), false, () => {
    resolveKernelContext(plugin).host.settings.updateSkippedVersion = info.latestVersion;
    resolveKernelContext(plugin).host.saveSettings().catch(() => {});
    resolveKernelContext(plugin).ui.refreshUI?.();
  });
  wrap.appendChild(bar);
  frag.appendChild(wrap);
  noticeEl = new Notice(frag, 20000);
}

export async function readNote(plugin, notePath) {
  const view = resolveKernelContext(plugin).host.sourceViewForPath(notePath);
  if (view) return view.editor.getValue();
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(notePath);
  if (!file) throw new Error(t("找不到笔记：{path}", { path: notePath }));
  return await resolveKernelContext(plugin).host.app.vault.read(file);
}

export async function writeNote(plugin, notePath, text) {
  // 开着的笔记按行改一处，不整篇 setValue：光标、折叠、撤销记录都留着
  const view = resolveKernelContext(plugin).host.sourceViewForPath(notePath);
  if (view) {
    const change = J.diffLines(view.editor.getValue(), text);
    if (change) view.editor.transaction({ changes: [change] });
    return;
  }
  const file = resolveKernelContext(plugin).host.app.vault.getAbstractFileByPath(notePath);
  if (!file) throw new Error(t("找不到笔记：{path}", { path: notePath }));
  await resolveKernelContext(plugin).host.app.vault.process(file, () => text);
}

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

export async function checkBinary(plugin, kind) {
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
  return openTerminal(cmd, cwd, resolveKernelContext(plugin).host.settings?.cliTerminal || "auto");
}

export function openPluginDir(plugin) {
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
  const outDir = agentDeckHomeDir();
  const outPath = path.join(outDir, "diagnostics-latest.json");
  try {
    await fs.promises.mkdir(outDir, { recursive: true, mode: 0o700 });
    await fs.promises.writeFile(outPath, JSON.stringify(report, null, 2) + "\n", { mode: 0o600 });
    writeClipboard(JSON.stringify(report, null, 2), { app: resolveKernelContext(plugin).host.app });
    const driftWarn = assetCheck.ok ? "" : ` (${t("外围脚本版本异常")})`;
    resolveKernelContext(plugin).host.notice(t("已导出脱敏诊断报告：{path}{warn}", { path: outPath, warn: driftWarn }), 7000);
  } catch (e) {
    resolveKernelContext(plugin).host.notice(t("导出诊断报告失败：{error}", { error: e?.message || String(e) }), 6000);
  }
  return report;
}

export async function runSecurityAuditReport(plugin, { days = 30, agent = "", overrideDays = false } = {}) {
  const outPath = "Agent Deck/安全审计.md";
  // Sync frontmatter config (`days`, `agent`, `ignore_temp_noise`, `allowlist`) from existing report.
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
