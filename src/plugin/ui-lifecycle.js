// UI lifecycle, workspace views, welcome showcase, custom locales, attention alerts,
// update prompts, and live editor/vault note read-write helpers.
import { legacyDataPaths, resolveDataPaths } from "../data-paths.js";
import { ensureVaultFolder } from "../notes/updates.js";
import fs from "fs";
import path from "path";
import { execFile } from "child_process";
import * as obsidianNs from "obsidian";
import { Notice } from "obsidian";
import { AGENTS, VIEW_TYPE } from "../constants.js";
import { hostManagesPluginUpdates, isDesktopHost, openExternal as openExternalRaw, vaultConfigDir, vaultEntry } from "../host/host-bridge.js";
import { DASHBOARD_TYPE } from "../ui/review/review-view.js";
import { askApiConsentInApp } from "../ui/modals/dialog.js";
import { dispatchRefresh } from "../ui/editor/editor-refresh.js";
import * as J from "../journal/index.js";
import { MEMORY_BOARD_TYPE } from "../ui/memory/memory-board.js";
import { PROJECT_TASK_BOARD_TYPE } from "../ui/project-board/project-task-board.js";
import { t, currentLanguage, setLanguage, registerCustomLocales, exportLocaleTemplate, preloadActiveLocale } from "../i18n.js";
import { syncResolvedUiLanguage } from "./persistence.js";
import { checkLatestRelease, shouldAutoCheckUpdate, shouldPromptUpdate } from "../core/update-check.js";
import { REPLY_INBOX_TYPE } from "../ui/reply-inbox/reply-inbox-view.js";
import { IMG_CDN_BASE, LEGACY_IMG_CDN_BASE, SHOWCASE_VERSION, showcasePath, starterPath, applyShowcaseDefaults, applyStarterDefaults, buildShowcaseMarkdown, buildStarterGuideMarkdown, shouldOpenShowcaseForVersion } from "./welcome-demo.js";
import { activeJob } from "../delegation/workflow.js";
import { createFreshOnboardingState } from "../core/onboarding-model.js";
import { isActiveNowSession } from "../projects/workbench.js";
import { KERNEL_EVENTS } from "../kernel/event-bus.js";
import { resolveKernelContext } from "../kernel/resolve-context.js";
import { countFocusActive, isAmbientSession, resolveWipLimit, shouldNudgeSlotPull } from "../delegation/staged-queue.js";

export function setupRibbon(plugin) {
  if (resolveKernelContext(plugin).ui.ribbonEl) { resolveKernelContext(plugin).ui.ribbonEl.remove(); resolveKernelContext(plugin).ui.ribbonEl = null; }
  if (resolveKernelContext(plugin).host.settings.showRibbonIcon === false) return;
  resolveKernelContext(plugin).ui.ribbonEl = resolveKernelContext(plugin).host.addRibbonIcon("gauge", "Agent Deck", () => resolveKernelContext(plugin).ui.activateView());
}

export function applyUiSettings(plugin) {
  const host = resolveKernelContext(plugin).host;
  resolveKernelContext(plugin).ui.setupRibbon();
  if (!host.isMobile && host.settings.showMenuBar !== false) Promise.resolve(resolveKernelContext(plugin).ui.menubar?.start?.()).catch((e) => console.error("[agent-deck] menubar", e));
  else resolveKernelContext(plugin).ui.menubar?.stop();
  resolveKernelContext(plugin).ui.refreshUI();
}

export function openPanelOnce(plugin) {
  const host = resolveKernelContext(plugin).host;
  if (host.settings.viewOpened) return false;
  host.settings.viewOpened = true;
  host.saveSettings?.();
  if (host.app.workspace.getLeavesOfType(VIEW_TYPE).length) return false;
  const leaf = host.app.workspace.getRightLeaf(false);
  if (!leaf) return false;
  leaf.setViewState({ type: VIEW_TYPE, active: false });
  if (!host.isMobile) host.app.workspace.rightSplit?.expand?.();
  return true;
}

async function revealNoteInLivePreview(host, file, targetPath) {
  let opened = null;
  host.app.workspace?.iterateAllLeaves?.((leaf) => {
    if (!opened && leaf?.view?.file?.path === targetPath) opened = leaf;
  });
  if (opened) {
    if (opened.getViewState && opened.setViewState) {
      const vs = opened.getViewState();
      await opened.setViewState({ ...vs, state: { ...(vs?.state || {}), mode: "source", source: false } });
    }
    host.app.workspace.revealLeaf(opened);
  } else {
    const leaf = host.app.workspace?.getLeaf?.("tab") || host.app.workspace?.getLeaf?.(false);
    if (leaf?.openFile) await leaf.openFile(file, { active: true, state: { mode: "source", source: false } });
  }
}

export async function maybeOpenWelcomeShowcase(plugin) {
  const { host, ui } = resolveKernelContext(plugin);
  if (host._unloaded || plugin.settings.dataMigration) return false;
  const currentVersion = host.manifest?.version || SHOWCASE_VERSION;
  const prevSeen = String(host.settings?.welcomeShowcaseVersion || "").trim();
  if (!prevSeen) {
    host.settings.welcomeShowcaseVersion = currentVersion;
    const settingsUi = (host.settings.ui ||= {});
    if (!Object.hasOwn(settingsUi, "deferJournalSetupPrompt")) settingsUi.deferJournalSetupPrompt = true;
    if (!host.isMobile && !isDesktopHost(host.app) && !settingsUi.onboarding) {
      settingsUi.onboarding = createFreshOnboardingState();
    }
    await host.saveSettings?.();
    try { ui.openPanelOnce?.(); } catch { /* ignore */ }
    ui.refreshUI?.();
    return true;
  }
  if (!shouldOpenShowcaseForVersion(currentVersion, prevSeen)) return false;
  host.settings.welcomeShowcaseVersion = currentVersion;
  await host.saveSettings?.();
  return false;
}

export async function openStarterGuide(plugin, { force = false } = {}) {
  const { host, journal } = resolveKernelContext(plugin);
  const vault = host.app?.vault;
  if (host._unloaded || !vault?.getAbstractFileByPath) return null;
  const lang = currentLanguage();
  const targetPath = starterPath(lang, host.settings);
  const content = buildStarterGuideMarkdown(lang, host.settings);
  const presetChanged = applyStarterDefaults(host.settings, { force });
  const currentVersion = host.manifest?.version || SHOWCASE_VERSION;
  const prevVersion = host.settings.welcomeShowcaseVersion;
  let file = vaultEntry(vault, targetPath);
  if (!file) {
    ({ file } = await journal.ensureNoteFile(targetPath, content));
  }
  host.settings.welcomeShowcaseVersion = currentVersion;
  if (presetChanged || prevVersion !== currentVersion) await host.saveSettings?.();
  resolveKernelContext(plugin).ui.refreshUI?.();
  dispatchRefresh(plugin);
  await revealNoteInLivePreview(host, file, targetPath);
  return targetPath;
}

export async function openWelcomeShowcase(plugin, { force = false } = {}) {
  const { host, journal } = resolveKernelContext(plugin);
  const vault = host.app?.vault;
  if (host._unloaded || !vault?.getAbstractFileByPath) return null;
  const lang = currentLanguage();
  const targetPath = showcasePath(lang, host.settings);
  const content = buildShowcaseMarkdown(lang, host.settings);
  const presetChanged = applyShowcaseDefaults(host.settings, { force });
  const currentVersion = host.manifest?.version || SHOWCASE_VERSION;
  const prevVersion = host.settings.welcomeShowcaseVersion;
  let file = vaultEntry(vault, targetPath);
  if (!file) {
    ({ file } = await journal.ensureNoteFile(targetPath, content));
  } else if (vault.process && vault.read) {
    // The showcase doubles as a practice note. Upgrade only an untouched legacy template.
    const legacy = content.replaceAll(IMG_CDN_BASE, LEGACY_IMG_CDN_BASE);
    if (legacy !== content && await vault.read(file) === legacy) {
      await vault.process(file, current => current === legacy ? content : current);
    }
  }

  host.settings.welcomeShowcaseVersion = currentVersion;
  if (presetChanged || prevVersion !== currentVersion) await host.saveSettings?.();
  resolveKernelContext(plugin).ui.refreshUI?.();
  dispatchRefresh(plugin);
  await revealNoteInLivePreview(host, file, targetPath);
  return targetPath;
}

export async function activateView(plugin) {
  const ws = resolveKernelContext(plugin).host.app.workspace;
  let leaf = ws.getLeavesOfType(VIEW_TYPE)[0];
  if (!leaf) {
    leaf = ws.getRightLeaf(false) || ws.getLeaf?.("tab") || ws.getLeaf?.(false);
    if (!leaf) return;
    await leaf.setViewState({ type: VIEW_TYPE, active: true });
  }
  ws.revealLeaf(leaf);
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
  const ws = resolveKernelContext(plugin).host.app.workspace;
  let leaf = ws.getLeavesOfType(DASHBOARD_TYPE)[0];
  if (!leaf) {
    leaf = ws.getLeaf?.("tab") || ws.getLeaf?.(false);
    if (!leaf) return;
    await leaf.setViewState({ type: DASHBOARD_TYPE, active: true });
  }
  if (resolveKernelContext(plugin).host.settings.experimentalDashboard !== false) ws.revealLeaf(leaf);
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
  const ctx = resolveKernelContext(plugin);
  const dirs = [];
  if (ctx.host.pluginDir) dirs.push(path.join(ctx.host.pluginDir, "locales"));
  if (ctx.host.vaultPath) dirs.push(path.join(ctx.host.vaultPath, legacyDataPaths(resolveDataPaths(plugin.settings).root).localesDir));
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
  syncResolvedUiLanguage(plugin, currentLanguage());
  return list;
}

export async function setUiLanguage(plugin, lang) {
  resolveKernelContext(plugin).host.settings.uiLanguage = String(lang || "auto").trim() || "auto";
  await resolveKernelContext(plugin).host.saveSettings();
  resolveKernelContext(plugin).ui.reloadLocales();
  await preloadActiveLocale().catch(() => {});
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
  const ctx = resolveKernelContext(plugin);
  const manifestDir = String(ctx.host.manifestDir || `${vaultConfigDir(ctx.host.app)}/plugins/${ctx.host.manifest?.id || "agent-deck"}`).replace(/\\/g, "/").replace(/\/+$/, "");
  const targetDirRel = `${manifestDir}/locales`;
  const rel = `${targetDirRel}/template.json`;
  const content = exportLocaleTemplate(targetDirRel);
  try {
    if (ctx.host.vaultPath) {
      const full = path.join(ctx.host.pluginDir || path.join(ctx.host.vaultPath, manifestDir), "locales", "template.json");
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, content, "utf8");
    } else {
      await ensureVaultFolder(ctx.host.app, targetDirRel);
      await ctx.host.app.vault.adapter.write(rel, content);
    }
    ctx.host.notice(t("已导出语言模板到 {path}；翻译后改名为如 zh-TW.json 或 ja.json 放回该目录，再点「重新扫描语言包」即可，插件更新不会覆盖。", { path: rel }));
    return rel;
  } catch (e) {
    ctx.host.notice(t("导出语言模板失败：{error}", { error: e?.message || e }));
    return null;
  }
}

export function refreshEditorsNow(plugin) {
  if (resolveKernelContext(plugin).host._unloaded) return;
  resolveKernelContext(plugin).delegation._lineMaps = {};
  try { dispatchRefresh(plugin); } catch { /* no editors */ }
}

export function refreshUI(plugin) {
  if (resolveKernelContext(plugin).host._unloaded) return;
  resolveKernelContext(plugin).tracking._timers?.clear?.(resolveKernelContext(plugin).ui._refreshTimer);
  clearTimeout(resolveKernelContext(plugin).ui._refreshTimer);
  const paint = () => {
    const { host, ui } = resolveKernelContext(plugin);
    if (ui.replyInboxRibbonEl) ui.replyInboxRibbonEl.hidden = !(host.settings?.replyInbox?.length > 0);
    ui.checkAttention();
    for (const view of resolveKernelContext(plugin).ui.views) { try { view.render(); } catch (e) { console.error("[agent-deck] view", e); } }
    try { dispatchRefresh(plugin); } catch { /* no editors */ }
    resolveKernelContext(plugin).ui.menubar?.update();
    resolveKernelContext(plugin).ui.clientBridge?.notify?.();
    resolveKernelContext(plugin).bus?.emit(KERNEL_EVENTS.UI_REFRESH, { views: resolveKernelContext(plugin).ui.views?.size || 0 });
  };
  resolveKernelContext(plugin).ui._refreshTimer = typeof resolveKernelContext(plugin).tracking._timers?.setTimeout === "function" ? resolveKernelContext(plugin).tracking._timers.setTimeout(paint, 120) : setTimeout(paint, 120);
}

export function checkAttention(plugin) {
  if (resolveKernelContext(plugin).host.isMobile || !resolveKernelContext(plugin).tracking.attentionTracker) return;
  const now = Date.now();
  const live24 = resolveKernelContext(plugin).tracking.liveSessions({ hours: 24 }) || [];
  const sessions = [...Object.values(resolveKernelContext(plugin).delegation.jobs).filter(j => j.state !== "bound" && (activeJob(j) || now - (j.endedAt || j.startedAt || 0) < 86400000)), ...live24];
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
  const since6h = now - 6 * 3600e3;
  const liveNow = live24.filter((x) => (x.lastAt || x.at || 0) >= since6h && isActiveNowSession(x));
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

export function notice(plugin, msg, ms) {
  try { new Notice(msg, ms); } catch { console.warn("[agent-deck]", msg); }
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

export function systemConfirm(message, allowLabel, seconds = 60) {
  return new Promise((resolve) => {
    const script = `display dialog ${JSON.stringify(message)} with title "Agent Deck" buttons {${JSON.stringify(t("这次不用"))}, ${JSON.stringify(allowLabel)}} default button ${JSON.stringify(t("这次不用"))} giving up after ${seconds}`;
    execFile("/usr/bin/osascript", ["-e", script], { timeout: (seconds + 10) * 1000, windowsHide: true }, (err, out) => {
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
  wrap.className = "ad-update-notice";
  const msg = document.createElement("div");
  msg.textContent = t("Agent Deck 发布新版本 v{latest}（当前 v{current}），要不要更新？", {
    latest: info.latestVersion,
    current: info.currentVersion,
  });
  wrap.appendChild(msg);
  const bar = document.createElement("div");
  bar.className = "ad-update-notice__actions";
  let noticeEl = null;
  const mkBtn = (label, primary, onClick) => {
    const btn = document.createElement("button");
    btn.textContent = label;
    btn.className = primary ? "ad-update-notice__btn mod-cta" : "ad-update-notice__btn";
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
